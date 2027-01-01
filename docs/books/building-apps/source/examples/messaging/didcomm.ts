import type { Book } from '../../../../lib/book.js';

// Alice sends Bob a DIDComm message through the node's relay, and Bob fetches
// it from his mailbox there.
export default async function didcomm({ keymaster, newKeymaster, log }: Book) {
    const alicesWallet = keymaster;
    const alice = await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');

    // Each identity publishes a key agreement key and the node's relay as
    // its DIDComm endpoint, in its DID document.
    await alicesWallet.publishDidComm();
    await bobsWallet.publishDidComm();
    const service = (await alicesWallet.resolveDID(bob)).didDocument!.service!.find(item => item.type === 'DIDCommMessaging');
    log('Bob receives DIDComm at:', service!.serviceEndpoint);

    // A message is a plaintext DIDComm message. Keymaster encrypts it to Bob's
    // key, authenticated as Alice, and hands it to the relay.
    await alicesWallet.sendDidComm({
        type: 'https://didcomm.org/basicmessage/2.0/message',
        body: { content: 'The seed swap starts at ten.' },
    }, bob);

    // Bob proves to the relay that he controls his DID, fetches what waits for
    // him and decrypts it. With ack: false the messages stay in the mailbox
    // until he acknowledges them, which an app does once it has stored them.
    const received = await bobsWallet.receiveDidComm({ ack: false });
    for (const { message, metadata } of received) {
        log('Type:', message.type);
        log('Content:', message.body.content);
        log('Authenticated:', metadata.authenticated);
        log('From Alice:', message.from === alice && metadata.sender === `${alice}#key-agreement-1`);
    }
    log('Removed from the mailbox:', await bobsWallet.ackDidComm(received.map(item => item.id)));
    log('Left in the mailbox:', (await bobsWallet.receiveDidComm()).length);

    // Packing needs no relay: the envelope can travel any way, and only Bob
    // can unpack it.
    const packed = await alicesWallet.packDidComm({
        type: 'https://didcomm.org/basicmessage/2.0/message',
        body: { content: 'Packed by hand.' },
    }, bob);
    const unpacked = await bobsWallet.unpackDidComm(packed);
    log('Unpacked:', unpacked.message.body.content);

    const carolsWallet = await newKeymaster();
    await carolsWallet.createId('Carol');
    await carolsWallet.publishDidComm();
    try {
        await carolsWallet.unpackDidComm(packed);
    }
    catch (error) {
        log('Carol cannot unpack it:', (error as Error).message);
    }
}
