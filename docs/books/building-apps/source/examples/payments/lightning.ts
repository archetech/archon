import type { Book } from '../../../../lib/book.js';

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
    if (expiresAt(decoded) <= Date.now()) {
        throw new Error('Refusing the invoice: expired');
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
    // Alice's node asks Bob's endpoint for an invoice, and pays it only if it
    // is for exactly 100 sats and has not expired.
    if (await aliceAgrees(100)) {
        await alicesWallet.zapLightning(bob, 100, 'Thanks for the seeds');
    }
    log('Alice\'s balance:', (await alicesWallet.getLightningBalance()).balance);
}

// When an invoice expires, in milliseconds. An invoice that states no expiry
// expires an hour after it was created (BOLT11), and `expires` is given only
// when the invoice states one.
function expiresAt(decoded: { created?: string, expires?: string }): number {
    if (decoded.expires) {
        return Date.parse(decoded.expires);
    }
    return decoded.created ? Date.parse(decoded.created) + 3600 * 1000 : 0;
}

// In an app, this is where the user confirms the payment.
async function aliceAgrees(amount: number) {
    return amount <= 1000;
}
