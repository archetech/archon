import express from 'express';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Book } from '../../../../lib/book.js';

// A web app that signs users in with their wallets, in three routes:
//
//   GET  /challenge  a challenge for the browser to show, bound to it by a cookie
//   POST /callback   where a wallet sends its answer; nobody is signed in here
//   POST /login      signs in the browser that asked, once its challenge is answered
//
// The wallet is not the browser that asked: it may be a phone that scanned a
// QR code. So the answer goes to the callback, and the browser collects it.
// A challenge is an asset anyone on the network can read, so anyone can answer
// it: the browser is shown who answered and signs in only once the user
// confirms that identity is theirs, and a challenge two identities answered
// signs nobody in.
//
// The maps below stand in for the app's store; a real app also drops
// challenges nobody answered.
export default async function webLogin({ keymaster, newKeymaster, log }: Book) {
    await keymaster.createId('Example app');

    const asked = new Map<string, string>();        // browser cookie -> challenge
    const answered = new Map<string, Set<string>>(); // challenge -> responders
    const sessions = new Map<string, { did: string, expires: number }>(); // session cookie -> DID
    const SESSION_LIFETIME = 24 * 60 * 60 * 1000;

    const cookie = (req: express.Request, name: string) =>
        req.headers.cookie?.split(';').map(part => part.trim().split('=')).find(([key]) => key === name)?.[1];

    const app = express();
    app.use(express.json());

    app.get('/challenge', async (req, res) => {
        const challenge = await keymaster.createChallenge({ callback: `${base}/callback`, description: 'Sign in to the example app' });
        const mark = randomBytes(32).toString('base64url');
        asked.set(mark, challenge);
        res.cookie('asked', mark, { httpOnly: true, sameSite: 'strict' });
        res.json({ challenge, link: `archon://auth?challenge=${encodeURIComponent(challenge)}` });
    });

    app.post('/callback', async (req, res) => {
        const { response } = req.body ?? {};
        if (typeof response !== 'string' || !response.startsWith('did:')) {
            res.status(400).json({ error: 'expected the DID of a response' });
            return;
        }

        // Waits up to ten seconds for the response to reach this node.
        const verified = await keymaster.verifyResponse(response, { retries: 10 });
        if (!verified.match || !verified.responder || ![...asked.values()].includes(verified.challenge)) {
            res.status(401).json({ error: 'not an answer to a challenge of this app' });
            return;
        }
        const responders = answered.get(verified.challenge) ?? new Set<string>();
        answered.set(verified.challenge, responders.add(verified.responder));
        res.json(true);
    });

    app.post('/login', (req, res) => {
        const mark = cookie(req, 'asked');
        const challenge = mark ? asked.get(mark) : undefined;
        const responders = [...(challenge ? answered.get(challenge) ?? [] : [])];

        if (!mark || !challenge) {
            res.status(401).json({ error: 'no challenge was given to this browser' });
            return;
        }
        if (responders.length === 0) {
            res.status(202).json({ waiting: true });
            return;
        }
        if (responders.length > 1) {
            asked.delete(mark);
            answered.delete(challenge);
            res.status(409).json({ error: 'more than one identity answered this challenge; ask for another' });
            return;
        }
        if (req.body?.confirm !== responders[0]) {
            res.json({ answered: responders[0] });
            return;
        }

        // A challenge is used once.
        asked.delete(mark);
        answered.delete(challenge);

        const token = randomBytes(32).toString('base64url');
        sessions.set(token, { did: responders[0], expires: Date.now() + SESSION_LIFETIME });
        res.clearCookie('asked');
        res.cookie('session', token, { httpOnly: true, sameSite: 'strict', maxAge: SESSION_LIFETIME });
        res.json({ did: responders[0] });
    });

    app.get('/me', (req, res) => {
        const token = cookie(req, 'session') ?? '';
        const session = sessions.get(token);
        if (!session || session.expires <= Date.now()) {
            sessions.delete(token);
            res.status(401).json({ error: 'not signed in' });
            return;
        }
        res.json({ did: session.did });
    });

    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
        // The browser asks for a challenge and keeps the cookie it is given.
        const started = await fetch(`${base}/challenge`);
        const browserCookie = started.headers.get('set-cookie')!.split(';')[0];
        const { challenge, link } = await started.json();
        log('The page shows', link.replace(encodeURIComponent(challenge), '<challenge>'), 'as a link and a QR code');

        const login = async (body: object = {}) => {
            const answer = await fetch(`${base}/login`, {
                method: 'POST',
                headers: { cookie: browserCookie, 'content-type': 'application/json' },
                body: JSON.stringify(body),
            });
            return { status: answer.status, body: await answer.json(), cookies: answer.headers.getSetCookie() };
        };
        log('Before the wallet answers:', (await login()).body);

        // Alice's wallet reads the challenge, answers it, and posts the
        // answer to the challenge's callback.
        const alicesWallet = await newKeymaster();
        const alice = await alicesWallet.createId('Alice');
        const { callback } = (await alicesWallet.resolveAsset(challenge) as { challenge: { callback: string } }).challenge;
        const response = await alicesWallet.createResponse(challenge);
        const posted = await fetch(callback, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ response }),
        });
        log('The callback answers', posted.status);

        // The browser is told who answered, and the user confirms it is them.
        const shown = await login();
        log('The page asks whether this is you:', shown.body.answered === alice);
        const signedIn = await login({ confirm: shown.body.answered });
        log('Signed in as Alice:', signedIn.body.did === alice);

        const session = signedIn.cookies.find(set => set.startsWith('session='))!.split(';')[0];
        const me = await fetch(`${base}/me`, { headers: { cookie: session } });
        log('/me with the session cookie:', me.status);

        // The challenge was used: the same browser cannot sign in with it again.
        log('Again with the same challenge:', (await login()).status);
    }
    finally {
        server.close();
    }
}
