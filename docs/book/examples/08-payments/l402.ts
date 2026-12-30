import type { Book } from '../book.js';

// Alice's app makes a request to a node whose Drawbridge charges for its API,
// and pays the price with Cashu if the node takes it, or with Lightning.
// Alice's wallet has a Lightning wallet and the paid node's mint, added with
// addCashuMint and funded.
export default async function l402({ keymaster, stack, log }: Book) {
    const wallet = keymaster;
    const most = 10;
    const url = `${stack!.drawbridge}/api/v1/query`;
    const request = {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ where: { 'didDocumentData.name': { $in: ['Garden Club'] } } }),
    };

    const first = await fetch(url, request);
    if (first.status !== 402) {
        log('No payment needed:', first.status);
        return;
    }
    const challenge = await first.json() as {
        amountSat: number;
        acceptedMethods: string[];
        cashu?: string;
        invoice?: string;
        macaroon?: string;
    };
    log('The node asks for', challenge.amountSat, 'sats by', challenge.acceptedMethods);
    if (challenge.amountSat > most) {
        throw new Error(`The price is more than ${most} sats`);
    }

    let paid: Response;
    const terms = challenge.cashu ? await wallet.decodeCashuRequest(challenge.cashu) : undefined;
    if (terms?.mint) {
        if (terms.amount !== challenge.amountSat) {
            throw new Error('The Cashu request does not match the price');
        }
        // A Cashu token pays for this one request. The node redeems it before
        // it answers.
        const { token } = await wallet.payCashuRequest(challenge.cashu!, { max: most });
        paid = await fetch(url, { ...request, headers: { ...request.headers, 'x-cashu': token } });
    }
    else if (challenge.invoice) {
        // The invoice must be for the price, and the price within what Alice
        // allows, before anything is paid.
        const decoded = await wallet.decodeLightningInvoice(challenge.invoice);
        if (decoded.network !== 'bc' || decoded.amount !== `${challenge.amountSat} sats`) {
            throw new Error('The invoice does not match the price');
        }
        if (!decoded.expires || Date.parse(decoded.expires) <= Date.now()) {
            throw new Error('The invoice has expired or states no expiry');
        }
        const { paymentHash } = await wallet.payLightningInvoice(challenge.invoice);
        const status = await wallet.checkLightningPayment(paymentHash);
        if (!status.paid || !status.preimage) {
            throw new Error('The payment did not complete');
        }
        // The macaroon and the preimage together are the credential. The app
        // keeps them to reuse until the macaroon expires, and never logs them.
        paid = await fetch(url, {
            ...request,
            headers: { ...request.headers, authorization: `L402 ${challenge.macaroon}:${status.preimage}` },
        });
    }
    else {
        throw new Error('The node asks for Cashu from a mint this wallet does not use, and offers no invoice');
    }
    log('Answer:', paid.status, await paid.json());
}
