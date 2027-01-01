import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { PaymentRequest, getTokenMetadata } from '@cashu/cashu-ts';
import type Keymaster from '@didcid/keymaster';
import { CashuUnavailableError } from '@didcid/common/errors';
import type { Challenge } from '@didcid/clients/keymaster-types';
import type { Book } from '../../../../../lib/book.js';

// An API that charges for each call in ecash from its node's mint:
//
//   GET  /challenge  a challenge for the caller's wallet to answer, and a
//                    secret that only the caller that asked for it holds
//   POST /session    signs the caller in with the answer and the secret;
//                    returns a bearer token
//   POST /forecast   402 with a Cashu payment request, or, with a token that
//                    pays it, the answer encrypted to the caller
//
// The API runs on a wallet of its own and names its identity in the
// challenges it creates and checks. Its answer is an asset encrypted to the
// caller, so the node stores it and only the caller and the API can read it.
const NAME = 'Forecast API';
const PRICE = 5;

// An API that serves only callers who hold certain credentials names them in
// `credentials`, and its challenge asks for them.
export async function startApi(keymaster: Keymaster, credentials?: Challenge['credentials']) {
    await keymaster.createId(NAME);
    const { url: mint } = await keymaster.addCashu(NAME);

    // Challenges not answered yet, and bearer tokens, each with when it ends.
    // Both are pruned whenever one is added, so unanswered challenges and
    // expired sessions do not pile up.
    const asked = new Map<string, { expires: number, secret: string }>();
    const sessions = new Map<string, { did: string, expires: number }>();
    const LIFETIME = 60 * 60 * 1000;
    const prune = () => {
        const now = Date.now();
        for (const [challenge, { expires }] of asked) {
            if (expires <= now) asked.delete(challenge);
        }
        for (const [token, session] of sessions) {
            if (session.expires <= now) sessions.delete(token);
        }
    };
    const sameMint = (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');
    const app = express();
    app.use(express.json());

    app.get('/challenge', async (_req, res) => {
        // A challenge is valid for an hour, as long as the API waits for it.
        const challenge = await keymaster.createChallenge(credentials ? { credentials } : {}, { controller: NAME, validUntil: new Date(Date.now() + LIFETIME).toISOString() });
        prune();
        // The response will be an asset on the node, so anyone can read its
        // DID. The secret shows that whoever signs in with it is the caller
        // that asked for the challenge.
        const secret = randomBytes(32).toString('base64url');
        asked.set(challenge, { expires: Date.now() + LIFETIME, secret });
        res.json({ challenge, secret });
    });

    app.post('/session', async (req, res) => {
        const { response, secret } = req.body ?? {};
        if (typeof response !== 'string' || !response.startsWith('did:') || typeof secret !== 'string') {
            res.status(400).json({ error: 'expected the DID of a response and the secret' });
            return;
        }
        const verified = await keymaster.verifyResponse(response, { identity: NAME, retries: 10 });
        // A challenge of this API, answered once, by the caller that asked for
        // it, with the credentials it asks for, if any, valid and not revoked.
        const pending = asked.get(verified.challenge);
        if (!verified.match || !verified.responder || pending === undefined || pending.expires <= Date.now() || !sameSecret(pending.secret, secret) || !asked.delete(verified.challenge)) {
            res.status(401).json({ error: 'not an answer to a challenge of this API' });
            return;
        }
        // verifyResponse counts only credentials issued to the responder, but
        // does not check their dates, so the API checks that each one
        // presented is in force now (chapter 6).
        const now = new Date();
        const presented = (verified.vps ?? []) as { validFrom?: string, validUntil?: string }[];
        const inForce = presented.every(vc =>
            (!vc.validFrom || new Date(vc.validFrom) <= now) &&
            (!vc.validUntil || new Date(vc.validUntil) > now));
        if (credentials && !inForce) {
            res.status(401).json({ error: 'a credential presented is not in force' });
            return;
        }
        const token = randomBytes(32).toString('base64url');
        prune();
        sessions.set(token, { did: verified.responder, expires: Date.now() + LIFETIME });
        res.json({ token });
    });

    // How many forecasts each caller paid for and has not received. Kept in
    // memory, so a restart forgets them; a real API stores them.
    const owed = new Map<string, number>();
    const owe = (did: string, change: number) => {
        const count = (owed.get(did) ?? 0) + change;
        if (count > 0) owed.set(did, count); else owed.delete(did);
    };

    // Redeeming a token can end with its outcome not known, as when the
    // mint's reply is lost: Keymaster records the redemption before sending
    // it, so the sats may still reach the API's balance when the wallet
    // settles it later. The API tells the outcomes apart by its balance,
    // which only redemptions change, since it spends nothing. Redemptions
    // and settling take turns, the API counts what each redemption adds,
    // and it takes no new payment while one is unsettled, so whatever the
    // balance holds beyond that count came from the unsettled one.
    let turn: Promise<unknown> = Promise.resolve();
    const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
        const next = turn.then(work);
        turn = next.catch(() => undefined);
        return next;
    };
    // Starts from what the wallet already holds, so only what redemptions
    // add is counted. A redemption already open, left by an earlier run,
    // would change the balance later and be taken for a caller's payment,
    // so the API does not start until it has settled.
    const { open: left } = await keymaster.checkCashu(mint, NAME);
    if (left > 0) {
        throw new Error('the wallet has a redemption still open; settle it with checkCashu before starting');
    }
    let counted = (await keymaster.getCashuBalance(mint, NAME)).spendable;
    let unsettled: string | undefined;   // the DID of the caller who paid

    // Settles the unsettled redemption, if the mint now says how it ended,
    // and owes that caller a forecast if it paid.
    const settle = () => inTurn(async () => {
        if (!unsettled) return;
        const { open } = await keymaster.checkCashu(mint, NAME);
        if (open > 0) return;
        const { spendable } = await keymaster.getCashuBalance(mint, NAME);
        if (spendable - counted >= PRICE) owe(unsettled, 1);
        counted = spendable;
        unsettled = undefined;
    });

    app.post('/forecast', async (req, res) => {
        const bearer = req.headers.authorization?.replace(/^Bearer /, '') ?? '';
        const session = sessions.get(bearer);
        if (!session || session.expires <= Date.now()) {
            sessions.delete(bearer);
            res.status(401).json({ error: 'sign in first' });
            return;
        }

        // A mint that cannot be reached leaves the redemption unsettled, and
        // the caller who paid asks again later.
        await settle().catch(() => undefined);
        if (unsettled === session.did) {
            res.status(503).json({ error: 'your payment has not settled; ask again later without paying' });
            return;
        }

        // A forecast already paid for and not delivered is answered without
        // another payment.
        const answer = { place: req.body?.place, forecast: 'Light rain in the afternoon.' };
        if (owed.has(session.did)) {
            // Claimed before anything is awaited, so two requests cannot
            // collect the same forecast.
            owe(session.did, -1);
            await answerOrOwe(res, answer, session.did);
            return;
        }

        const payment = req.headers['x-cashu'];
        if (typeof payment !== 'string') {
            // Single use, for the price, from this API's mint only.
            const request = new PaymentRequest(undefined, randomBytes(8).toString('hex'), PRICE, 'sat', [mint], 'One forecast', true);
            res.status(402).json({ request: request.toEncodedCreqA() });
            return;
        }

        // What the token says it is, read before redeeming it, so a token from
        // another mint or for less than the price is refused without taking it.
        let metadata;
        try {
            metadata = getTokenMetadata(payment);
        }
        catch {
            res.status(402).json({ error: 'payment refused: not a Cashu token' });
            return;
        }
        if (!sameMint(metadata.mint, mint) || metadata.unit !== 'sat' || metadata.amount.lessThan(PRICE)) {
            res.status(402).json({ error: `expected ${PRICE} sats from ${mint}` });
            return;
        }

        // Redeeming the token checks with the mint that it is unspent, and
        // what reached the balance has to cover the price.
        const redeemed = await inTurn(async () => {
            if (unsettled) {
                return { busy: true } as const;
            }
            try {
                const received = await keymaster.receiveCashu(payment, NAME);
                counted += received.amount;
                return { received } as const;
            }
            catch (error) {
                if (error instanceof CashuUnavailableError) {
                    unsettled = session.did;
                    return { unknown: true } as const;
                }
                return { refused: (error as Error).message } as const;
            }
        });
        if ('busy' in redeemed) {
            res.status(503).json({ error: 'another payment is settling; try again shortly' });
            return;
        }
        if ('unknown' in redeemed) {
            res.status(503).json({ error: 'the payment has not settled; ask again later without paying' });
            return;
        }
        if ('refused' in redeemed) {
            res.status(402).json({ error: `payment refused: ${redeemed.refused}` });
            return;
        }
        const { received } = redeemed;
        if (!sameMint(received.mint, mint) || received.amount < PRICE) {
            res.status(402).json({ error: `received ${received.amount} sats of ${PRICE}` });
            return;
        }

        await answerOrOwe(res, answer, session.did);
    });

    // The caller has paid. If the answer cannot be made now, the API owes it,
    // and the caller's next request collects it without paying again.
    async function answerOrOwe(res: express.Response, answer: object, did: string) {
        try {
            res.json({ answer: await keymaster.encryptJSON(answer, did, { controller: NAME }) });
        }
        catch {
            owe(did, 1);
            res.status(503).json({ error: 'paid, but the answer could not be made; ask again without paying' });
        }
    }

    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

// Compares two secrets in a time that does not depend on where they differ.
function sameSecret(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

export default async function paidApi({ keymaster, newKeymaster, log }: Book) {
    const api = await startApi(keymaster);
    try {
        // The caller is a program with a wallet of its own, funded from the mint.
        const callersWallet = await newKeymaster();
        await callersWallet.createId('Weather app');
        await callersWallet.addCashu();
        await fund(callersWallet, 20);

        const post = (path: string, body: object, headers: Record<string, string> = {}) => fetch(`${api.base}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify(body),
        });

        // Sign in: answer the API's challenge.
        const { challenge, secret } = await (await fetch(`${api.base}/challenge`)).json();
        const response = await callersWallet.createResponse(challenge);
        const { token } = await (await post('/session', { response, secret })).json();
        const auth = { authorization: `Bearer ${token}` };
        log('The same answer again:', (await post('/session', { response, secret })).status);

        // The first call is answered with a payment request.
        const asked = await post('/forecast', { place: 'Lisbon' }, auth);
        const { request } = await asked.json();
        const terms = await callersWallet.decodeCashuRequest(request);
        log('Call without payment:', asked.status, 'asks for', terms.amount, 'sats');

        // The caller pays at most what it agreed to, and calls again with the token.
        if (terms.amount > 10) {
            throw new Error('more than this app pays for a forecast');
        }
        const paid = await callersWallet.payCashuRequest(request, { max: 10 });
        const answered = await post('/forecast', { place: 'Lisbon' }, { ...auth, 'x-cashu': paid.token });
        const { answer } = await answered.json();
        log('Paid call:', answered.status);
        log('Forecast:', await callersWallet.decryptJSON(answer));

        // A token is spent once.
        const again = await post('/forecast', { place: 'Lisbon' }, { ...auth, 'x-cashu': paid.token });
        log('The same token again:', again.status, (await again.json()).error);

        // Only the caller and the API can read the answer.
        const strangersWallet = await newKeymaster();
        await strangersWallet.createId('Stranger');
        log('A stranger reads it:', await strangersWallet.decryptJSON(answer).then(() => 'yes', () => 'no'));
        log('The caller\'s balance:', (await callersWallet.getCashuBalance()).spendable);
    }
    finally {
        api.close();
    }
}

// The stack's mint pays its own invoices; on a real node the user pays the
// quote's invoice from a Lightning wallet.
export async function fund(wallet: Keymaster, amount: number) {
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
