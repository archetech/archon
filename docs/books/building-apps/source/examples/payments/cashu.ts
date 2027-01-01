import { PaymentRequest } from '@cashu/cashu-ts';
import type Keymaster from '@didcid/keymaster';
import type { Book } from '../../../../lib/book.js';

// Alice buys ecash from her node's mint, gives some to Bob, pays Bob's
// payment request, and recovers her ecash from her recovery phrase.
export default async function cashu({ keymaster, newKeymaster, log }: Book) {
    const alicesWallet = keymaster;
    await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    await bobsWallet.createId('Bob');

    // Each wallet joins the mint its node runs. The mint is listed under the
    // node's public address.
    const mint = await alicesWallet.addCashu();
    await bobsWallet.addCashu();
    log('Mint:', mint.url, mint.isNodeMint ? '(the node\'s own)' : '');

    // Minting: the mint gives a Lightning invoice, and once it is paid the
    // wallet claims ecash for it. Keymaster has already checked that the
    // invoice is for the amount asked; the app shows it to the user, who pays
    // it from a Lightning wallet. This test node's mint pays its own invoices.
    const quote = await alicesWallet.createCashuMintQuote(100);
    log('Invoice for:', (await alicesWallet.decodeLightningInvoice(quote.request)).amount);
    const claimed = await claimWhenPaid(alicesWallet, quote.quote);
    log('Claimed:', claimed.amount);

    // A token is a bearer instrument: whoever holds it can redeem it. Send it
    // privately and never log it.
    const sent = await alicesWallet.sendCashu(30);
    log('Sent:', sent.amount, 'fee:', sent.fee);
    log('Alice:', await balance(alicesWallet));
    const received = await bobsWallet.receiveCashu(sent.token);
    log('Bob received:', received.amount);
    try {
        await bobsWallet.receiveCashu(sent.token);
    }
    catch (error) {
        log('Redeeming it again:', (error as Error).message);
    }

    // A payment request (NUT-18) names an amount and the mints it accepts.
    // Bob's app makes one; Alice's reads it, asks her, and pays at most what
    // she agreed to.
    const request = new PaymentRequest(undefined, undefined, 20, 'sat', [mint.url], 'Seeds', true).toEncodedCreqA();
    const terms = await alicesWallet.decodeCashuRequest(request);
    log('The request asks for:', terms);
    if (await aliceAgrees(terms.amount)) {
        const paid = await alicesWallet.payCashuRequest(request, { max: terms.amount });
        log('Bob received:', (await bobsWallet.receiveCashu(paid.token)).amount);
    }
    log('Alice:', await balance(alicesWallet));

    // Ecash is derived from the wallet's seed, so a wallet that lost its
    // record of it finds it again at the mint.
    await alicesWallet.removeCashu(true);
    await alicesWallet.addCashu();
    log('After losing it:', await balance(alicesWallet));
    log('Restored:', (await alicesWallet.restoreCashu()).amount);
    log('Alice:', await balance(alicesWallet));
}

// The mint answers that a quote is not paid until the invoice is settled.
async function claimWhenPaid(wallet: Keymaster, quote: string) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await wallet.claimCashuMintQuote(quote);
        }
        catch (error) {
            if (!(error as Error).message.startsWith('Cashu quote not paid') || attempt >= 30) {
                throw error;
            }
            await new Promise(resolve => setTimeout(resolve, 2000));
        }
    }
}

async function balance(wallet: Keymaster) {
    const { spendable, outstanding } = await wallet.getCashuBalance();
    return { spendable, outstanding };
}

// In an app, this is where the user confirms the payment.
async function aliceAgrees(amount: number) {
    return amount <= 25;
}
