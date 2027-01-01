import type { Book } from '../../../../lib/book.js';

// Lightning payments not settled yet, by payment hash, with the macaroon each
// one pays for, and the credentials the app has bought and not used: each
// macaroon with the preimage that proves its payment. The node's macaroon for
// a priced request is good for one use, so a credential stays here only until
// a request made with it is answered. A real app keeps these where they
// survive a restart.
const pendingPayments = new Map<string, string>();
const credentials: string[] = [];

// A payment is settled once it has failed, or succeeded with the preimage
// that proves it. The status is optional in the answer, so a payment without
// a preimage that has not failed is still pending.
const pending = (status: { preimage?: string, status?: string }) => !status.preimage && status.status !== 'failed';

// When an invoice expires, in milliseconds. An invoice that states no expiry
// expires an hour after it was created (BOLT11), and `expires` is given only
// when the invoice states one.
function expiresAt(decoded: { created?: string, expires?: string }): number {
    if (decoded.expires) {
        return Date.parse(decoded.expires);
    }
    return decoded.created ? Date.parse(decoded.created) + 3600 * 1000 : 0;
}

// Checks the payments that were still pending, and keeps a credential for
// each that has succeeded since: with its macaroon, the preimage is still a
// credential for the request it paid for. Payments that failed are dropped.
// Returns the Authorization header of every credential the app holds.
export async function settledPayments(wallet: Book['keymaster']): Promise<string[]> {
    for (const [paymentHash, macaroon] of pendingPayments) {
        // A payment that never reached the Lightning wallet is answered with
        // an error; it stays listed, and the others are still checked.
        const status = await wallet.checkLightningPayment(paymentHash).catch(() => undefined);
        if (!status || pending(status)) {
            continue;
        }
        // Kept before the payment leaves the pending list, so that a
        // credential is never lost between the two.
        if (status.preimage) {
            credentials.push(`L402 ${macaroon}:${status.preimage}`);
        }
        pendingPayments.delete(paymentHash);
    }
    return [...credentials];
}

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

    // A credential bought and not used is tried first, so that a request
    // whose answer was lost is made again without paying again. Once the
    // node answers, the credential is used up: it answers 401 or 402 to a
    // credential it no longer accepts.
    for (const credential of await settledPayments(wallet)) {
        const again = await fetch(url, { ...request, headers: { ...request.headers, authorization: credential } });
        credentials.splice(credentials.indexOf(credential), 1);
        if (again.status !== 401 && again.status !== 402) {
            log('Answer with a credential already bought:', again.status, await again.json());
            return;
        }
    }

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
        // it answers. If the request fails, the node may not have redeemed
        // it, so the app takes it back with the operation's ID; reclaiming a
        // token the node did redeem recovers nothing.
        const { token, operationId } = await wallet.payCashuRequest(challenge.cashu!, { max: most });
        try {
            paid = await fetch(url, { ...request, headers: { ...request.headers, 'x-cashu': token } });
        }
        catch (error) {
            await wallet.reclaimCashu(operationId).catch(() => undefined);
            throw error;
        }
        if (paid.status === 402) {
            await wallet.reclaimCashu(operationId).catch(() => undefined);
        }
    }
    else if (challenge.invoice) {
        // The invoice must be for the price, and the price within what Alice
        // allows, before anything is paid.
        const decoded = await wallet.decodeLightningInvoice(challenge.invoice);
        if (decoded.network !== 'bc' || decoded.amount !== `${challenge.amountSat} sats`) {
            throw new Error('The invoice does not match the price');
        }
        if (expiresAt(decoded) <= Date.now()) {
            throw new Error('The invoice has expired');
        }
        // A payment can stay pending while it finds a route, and a pending
        // payment can still succeed, so the app checks until it settles. It
        // keeps the macaroon with the payment hash before paying, so that a
        // payment still pending when it stops checking, or one whose call
        // to pay never returned, can be used later.
        if (!decoded.payment_hash || !challenge.macaroon) {
            throw new Error('The node sent no payment hash or macaroon');
        }
        const paymentHash = decoded.payment_hash;
        pendingPayments.set(paymentHash, challenge.macaroon);
        await wallet.payLightningInvoice(challenge.invoice);
        let status = await wallet.checkLightningPayment(paymentHash);
        for (let check = 1; check < 30 && pending(status); check++) {
            await new Promise(resolve => setTimeout(resolve, 2000));
            status = await wallet.checkLightningPayment(paymentHash);
        }
        if (pending(status)) {
            throw new Error('The payment is still pending; settledPayments checks it again later');
        }
        if (!status.preimage) {
            pendingPayments.delete(paymentHash);
            throw new Error('The payment failed');
        }
        // The macaroon and the preimage together are the credential. The app
        // keeps them before making the request, so a request that gets no
        // answer is made again without paying again, and drops them once it
        // is answered. It never logs them.
        const credential = `L402 ${challenge.macaroon}:${status.preimage}`;
        credentials.push(credential);
        pendingPayments.delete(paymentHash);
        paid = await fetch(url, { ...request, headers: { ...request.headers, authorization: credential } });
        credentials.splice(credentials.indexOf(credential), 1);
    }
    else {
        throw new Error('The node asks for Cashu from a mint this wallet does not use, and offers no invoice');
    }
    log('Answer:', paid.status, await paid.json());
}
