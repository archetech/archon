import type { Book } from '../book.js';

// Bob invoices Alice, Alice checks the invoice and pays it, and Bob publishes
// his Lightning endpoint so that anyone can zap his DID.
export default async function lightning({ keymaster, newKeymaster, log }: Book) {
    const alicesWallet = keymaster;
    await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');

    // Each identity gets a wallet on its node's Lightning service. The node
    // holds the funds; the Archon wallet keeps the keys that spend and
    // receive them, which an app never logs or sends anywhere else.
    await alicesWallet.addLightning();
    await bobsWallet.addLightning();

    const invoice = await bobsWallet.createLightningInvoice(500, 'Seeds');

    // An invoice is the payee's claim. Alice's app reads it and checks it
    // against what she expects before asking her to pay.
    const decoded = await alicesWallet.decodeLightningInvoice(invoice.paymentRequest);
    if (decoded.network !== 'bc') {
        throw new Error('Refusing the invoice: not a mainnet invoice');
    }
    if (decoded.amount !== '500 sats') {
        throw new Error(`Refusing the invoice: for ${decoded.amount}, not 500 sats`);
    }
    if (!decoded.expires || Date.parse(decoded.expires) <= Date.now()) {
        throw new Error('Refusing the invoice: expired, or no expiry');
    }
    log('Pay', decoded.amount, 'for', decoded.description, '?');
    if (!await aliceAgrees(500)) {
        return;
    }
    await alicesWallet.payLightningInvoice(invoice.paymentRequest);

    // Bob checks that his invoice was paid. The status includes the preimage,
    // which proves payment; it is a secret too.
    const { paid } = await bobsWallet.checkLightningPayment(invoice.paymentHash);
    log('Bob was paid:', paid);

    // Publishing adds a Lightning service to Bob's DID document, through
    // which anyone can ask his node for an invoice.
    await bobsWallet.publishLightning();
    // A zap is not capped at its amount: the node pays whatever invoice Bob's
    // endpoint returns. Alice agrees to zap Bob because she trusts him, not
    // because of the 100.
    if (await aliceTrusts(bob)) {
        await alicesWallet.zapLightning(bob, 100, 'Thanks for the seeds');
    }
    log('Alice\'s balance:', (await alicesWallet.getLightningBalance()).balance);
}

// In an app, this is where the user confirms the payment.
async function aliceAgrees(amount: number) {
    return amount <= 1000;
}

// In an app, this is where the user confirms that they trust the recipient
// with their wallet, since the recipient decides what a zap pays.
async function aliceTrusts(recipient: string) {
    return recipient.startsWith('did:cid:');
}
