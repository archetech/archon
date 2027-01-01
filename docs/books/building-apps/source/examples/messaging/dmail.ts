import type { Book } from '../../../../lib/book.js';

// Alice sends Bob a dmail, Bob finds it through his notices, reads it and
// replies.
export default async function dmail({ keymaster, newKeymaster, log }: Book) {
    const alicesWallet = keymaster;
    await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');
    const carolsWallet = await newKeymaster();
    await carolsWallet.createId('Carol');

    // A dmail is a vault whose members are its recipients. It starts as a
    // draft in the sender's wallet.
    const message = await alicesWallet.createDmail({
        to: [bob],
        subject: 'Seed swap',
        body: 'Are you bringing the tomato seeds on Saturday?',
    });
    await alicesWallet.addDmailAttachment(message, 'list.txt', Buffer.from('tomatoes, beans, kale'));
    log('Alice files it as:', (await alicesWallet.listDmail())[message].tags);

    // Sending creates a notice: a public asset that names the recipients and
    // the dmail, so their wallets can find it.
    const notice = await alicesWallet.sendDmail(message);
    log('Alice files it as:', (await alicesWallet.listDmail())[message].tags);
    log('Anyone can read the notice:', await carolsWallet.resolveAsset(notice!));

    // Bob's wallet looks for notices addressed to him and files what they name.
    await bobsWallet.refreshNotices();
    const inbox = await bobsWallet.listDmail();
    const received = inbox[message];
    log('Bob files it as:', received.tags);
    log('From Alice:', received.sender === (await alicesWallet.resolveDID('Alice')).didDocument!.id);
    log('Bob reads:', received.message.subject, '-', received.message.body);
    log('Attachment:', (await bobsWallet.getDmailAttachment(message, 'list.txt'))!.toString());

    // Only the sender and the recipients can read the message itself.
    try {
        await carolsWallet.getDmailMessage(message);
        log('Carol reads it');
    }
    catch (error) {
        log('Carol cannot read it:', (error as Error).message);
    }

    // Bob marks it read and replies; the reply names the message it answers.
    await bobsWallet.fileDmail(message, ['inbox']);
    const reply = await bobsWallet.createDmail({
        to: [(await alicesWallet.resolveDID('Alice')).didDocument!.id!],
        subject: 'Re: Seed swap',
        body: 'Yes, two packets.',
        reference: message,
    });
    await bobsWallet.sendDmail(reply);

    await alicesWallet.refreshNotices();
    const answer = (await alicesWallet.listDmail())[reply];
    log('Alice files the reply as:', answer.tags);
    log('It answers her message:', answer.message.reference === message);
}
