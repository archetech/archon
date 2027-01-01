import type Keymaster from '@didcid/keymaster';
import type { Book } from '../../../../lib/book.js';

// Alice pays Bob by his DID: ecash locked to Bob's key, delivered to his
// DIDComm mailbox.
export default async function cashuToDid({ keymaster, newKeymaster, log }: Book) {
    const alicesWallet = keymaster;
    const alice = await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');
    const carolsWallet = await newKeymaster();
    await carolsWallet.createId('Carol');

    // The recipient needs a DIDComm endpoint, and both need the mint.
    for (const wallet of [alicesWallet, bobsWallet, carolsWallet]) {
        await wallet.publishDidComm();
        await wallet.addCashu();
    }
    await fund(alicesWallet, 50);

    // The token is locked to the key in Bob's DID document, with Alice's key
    // able to take it back after the locktime (three days unless given).
    const sent = await alicesWallet.sendCashuTo(bob, 20, { memo: 'For the seeds' });
    log('Sent:', sent.amount, 'to Bob:', sent.recipient === bob, 'delivered:', sent.delivered);

    // Anyone who copies the token cannot redeem it without Bob's key.
    try {
        await carolsWallet.receiveCashu(sent.token);
    }
    catch (error) {
        log('Carol:', (error as Error).message);
    }

    // Bob's wallet lists the payments waiting in his mailbox, then redeems
    // them. A token message stays in the mailbox until it is redeemed.
    for (const message of await bobsWallet.listCashuMessages()) {
        log('Waiting:', message.amount, message.memo, 'from Alice:', message.sender === alice, 'redeemable:', message.redeemable);
    }
    const accepted = await bobsWallet.receiveCashuMessages();
    log('Redeemed:', accepted.redeemed.map(item => item.amount), 'failed:', accepted.failed.length);
    log('Waiting now:', (await bobsWallet.listCashuMessages()).length);
    log('Bob:', (await bobsWallet.getCashuBalance()).spendable);

    // Alice's wallet learns that the token was redeemed when it checks.
    await alicesWallet.checkCashu();
    const { spendable, outstanding } = await alicesWallet.getCashuBalance();
    log('Alice:', { spendable, outstanding });
}

async function fund(wallet: Keymaster, amount: number) {
    const quote = await wallet.createCashuMintQuote(amount);
    for (let attempt = 1; ; attempt++) {
        try {
            return await wallet.claimCashuMintQuote(quote.quote);
        }
        catch (error) {
            if (!(error as Error).message.startsWith('Cashu quote not paid') || attempt >= 30) {
                throw error;
            }
            await new Promise(resolve => setTimeout(resolve, 2000));
        }
    }
}
