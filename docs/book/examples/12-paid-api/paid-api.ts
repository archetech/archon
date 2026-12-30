import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { PaymentRequest } from '@cashu/cashu-ts';
import type Keymaster from '@didcid/keymaster';
import type { Book } from '../book.js';

// An API that charges for each call in ecash from its node's mint:
//
//   GET  /challenge  a challenge for the caller's wallet to answer
//   POST /session    signs the caller in with the answer; returns a bearer token
//   POST /forecast   402 with a Cashu payment request, or, with a token that
//                    pays it, the answer encrypted to the caller
//
// The API runs on a wallet of its own and names its identity in the
// challenges it creates and checks. Its answer is an asset encrypted to the
// caller, so the node stores it and only the caller and the API can read it.
const NAME = 'Forecast API';
const PRICE = 5;

export async function startApi(keymaster: Keymaster) {
    await keymaster.createId(NAME);
    const { url: mint } = await keymaster.addCashu();

    const asked = new Set<string>();                  // challenges not answered yet
    const sessions = new Map<string, { did: string, expires: number }>(); // bearer token -> caller
    const SESSION_LIFETIME = 60 * 60 * 1000;
    const app = express();
    app.use(express.json());

    app.get('/challenge', async (_req, res) => {
        const challenge = await keymaster.createChallenge({}, { controller: NAME });
        asked.add(challenge);
        res.json({ challenge });
    });

    app.post('/session', async (req, res) => {
        const { response } = req.body ?? {};
        if (typeof response !== 'string' || !response.startsWith('did:')) {
            res.status(400).json({ error: 'expected the DID of a response' });
            return;
        }
        const verified = await keymaster.verifyResponse(response, { identity: NAME, retries: 10 });
        // A challenge of this API, answered once.
        if (!verified.match || !verified.responder || !asked.delete(verified.challenge)) {
            res.status(401).json({ error: 'not an answer to a challenge of this API' });
            return;
        }
        const token = randomBytes(32).toString('base64url');
        sessions.set(token, { did: verified.responder, expires: Date.now() + SESSION_LIFETIME });
        res.json({ token });
    });

    app.post('/forecast', async (req, res) => {
        const bearer = req.headers.authorization?.replace(/^Bearer /, '') ?? '';
        const session = sessions.get(bearer);
        if (!session || session.expires <= Date.now()) {
            sessions.delete(bearer);
            res.status(401).json({ error: 'sign in first' });
            return;
        }

        const payment = req.headers['x-cashu'];
        if (typeof payment !== 'string') {
            // Single use, for the price, from this API's mint only.
            const request = new PaymentRequest(undefined, randomBytes(8).toString('hex'), PRICE, 'sat', [mint], 'One forecast', true);
            res.status(402).json({ request: request.toEncodedCreqA() });
            return;
        }

        // Redeeming the token checks it with the mint, and refuses one from a
        // mint this wallet has not added. Whatever reached the balance has to
        // cover the price; ecash redeemed for a call that is refused is kept.
        let received;
        try {
            received = await keymaster.receiveCashu(payment);
        }
        catch (error) {
            res.status(402).json({ error: `payment refused: ${(error as Error).message}` });
            return;
        }
        if (received.mint !== mint || received.amount < PRICE) {
            res.status(402).json({ error: `received ${received.amount} sats of ${PRICE}` });
            return;
        }

        const answer = { place: req.body?.place, forecast: 'Light rain in the afternoon.' };
        res.json({ answer: await keymaster.encryptJSON(answer, session.did) });
    });

    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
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
        const { challenge } = await (await fetch(`${api.base}/challenge`)).json();
        const response = await callersWallet.createResponse(challenge);
        const { token } = await (await post('/session', { response })).json();
        const auth = { authorization: `Bearer ${token}` };
        log('The same answer again:', (await post('/session', { response })).status);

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
