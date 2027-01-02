# 5. Sign-in

*The examples in this book were checked against Archon 0.18.0.*

**At the end of this chapter** you can sign users in to an app with their wallets: create a challenge, hand it to a wallet, check the answer, and keep a session. You can also sign users in through Herald, the node's OpenID Connect provider, from an app that already speaks OpenID Connect.

**It needs** chapter 3, and a Keymaster with an identity of the app's own. The last example needs a node running Herald; the others are given a Keymaster.

**Examples:** `challenge.ts` and `web-login.ts`, run in-process, and `herald-oidc.ts`, run against a node, all in `examples/sign-in/`. `challenge.py` is `challenge.ts` in Python, run against a node.

## Challenge and response

An app proves who a user is by asking their wallet. It never stores a password, and it never holds the user's keys.

1. The app creates a challenge with `createChallenge(challenge, options)`. A challenge is an asset DID controlled by the app's identity. Its contents can name a `callback`, the address where a wallet sends its answer, and the `credentials` the app asks for (chapter 6). It expires after an hour unless `validUntil` says otherwise, and it is created on `hyperswarm`, or on `local` when the app's identity is on `local`.
2. The user's wallet answers with `createResponse(challenge)`. The response is another asset DID, created by the user's identity and encrypted to the app's, so only the app can read it.
3. The app checks the answer with `verifyResponse(response)`. It returns the `challenge` the response answers, `match`, and the `responder`, the user's DID.

`responder` is the identity that created the response, and only while the response is still at its first version. An asset's owner can transfer it to any identity and replace its contents first, and the contents are encrypted with a key made for the purpose, so nothing in a later version shows who wrote it. A response that has been changed has no responder and does not match.

`verifyResponse` does not know which browser or session the challenge was given to, and anyone who sees a challenge can answer it. The app has to check that the challenge in the answer is one it gave to the browser that is signing in. The next section shows how.

```ts
import type { Book } from '../../../../lib/book.js';

export default async function challenge({ keymaster, newKeymaster, log }: Book) {
    // The app has an identity of its own, in its own wallet.
    const app = await keymaster.createId('Example app');

    // Alice's identity is in her wallet: a browser extension, a phone or a web
    // wallet. The app never sees her keys.
    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');

    // 1. The app creates a challenge. It expires after an hour unless
    //    `validUntil` says otherwise.
    const challenge = await keymaster.createChallenge();
    log('Challenge:', challenge);
    log('Challenge controlled by the app:', (await keymaster.resolveDID(challenge)).didDocument?.controller === app);

    // 2. Alice's wallet answers it. The response is a DID too, encrypted to
    //    the app, and created by Alice.
    const response = await alicesWallet.createResponse(challenge);
    log('Response:', response);

    // 3. The app checks the answer.
    const verified = await keymaster.verifyResponse(response);
    log('Answers the challenge:', verified.challenge === challenge);
    log('Match:', verified.match);
    log('Responder is Alice:', verified.responder === alice);

    // Anyone can answer a challenge they have seen. What signs Alice in is
    // her answer to the challenge this app gave to her browser, which the app
    // checks itself: verifyResponse names the challenge, not who it was for.
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');
    const bobsAnswer = await keymaster.verifyResponse(await bobsWallet.createResponse(challenge));
    log('Bob answered the same challenge too:', bobsAnswer.match && bobsAnswer.responder === bob);
}
```

*`sign-in/challenge.ts`*

Output:

```text
Challenge: did:cid:…1
Challenge controlled by the app: true
Response: did:cid:…2
Answers the challenge: true
Match: true
Responder is Alice: true
Bob answered the same challenge too: true
```

In Python:

```py
from book import Book, run


async def challenge(book: Book) -> None:
    keymaster, log = book.keymaster, book.log

    # The app has an identity of its own, in its own wallet.
    app = await keymaster.create_id("Example app")

    # Alice's identity is in her wallet: a browser extension, a phone or a web
    # wallet. The app never sees her keys.
    alices_wallet = await book.new_keymaster()
    alice = await alices_wallet.create_id("Alice")

    # 1. The app creates a challenge. It expires after an hour unless
    #    `validUntil` says otherwise.
    challenge = await keymaster.create_challenge()
    log("Challenge:", challenge)
    controller = (await keymaster.resolve_did(challenge))["didDocument"]["controller"]
    log("Challenge controlled by the app:", controller == app)

    # 2. Alice's wallet answers it. The response is a DID too, encrypted to
    #    the app, and created by Alice.
    response = await alices_wallet.create_response(challenge)
    log("Response:", response)

    # 3. The app checks the answer.
    verified = await keymaster.verify_response(response)
    log("Answers the challenge:", verified["challenge"] == challenge)
    log("Match:", verified["match"])
    log("Responder is Alice:", verified.get("responder") == alice)

    # Anyone can answer a challenge they have seen. What signs Alice in is
    # her answer to the challenge this app gave to her browser, which the app
    # checks itself: verify_response names the challenge, not who it was for.
    bobs_wallet = await book.new_keymaster()
    bob = await bobs_wallet.create_id("Bob")
    bobs_answer = await keymaster.verify_response(await bobs_wallet.create_response(challenge))
    log("Bob answered the same challenge too:", bobs_answer["match"] and bobs_answer.get("responder") == bob)


run(challenge)
```

*`sign-in/challenge.py`*

Output:

```text
Challenge: did:cid:…1
Challenge controlled by the app: true
Response: did:cid:…2
Answers the challenge: true
Match: true
Responder is Alice: true
Bob answered the same challenge too: true
```

`verifyResponse` takes `retries` and `delay` (in milliseconds) to wait for a response that has not reached the app's node yet. A response created on `hyperswarm` on the user's node takes a moment to reach the app's node.

## Getting the challenge to the wallet

The user's wallet is usually not where the app runs, and often not even in the browser that asked: it is a browser extension, a phone, or a web wallet.

- **A link:** `archon://auth?challenge=<DID>`. The browser extension and the Android app open it.
- **A QR code** of the same link, for a phone.
- **A web wallet's address** with `?challenge=<DID>`, for a user whose wallet is a web page.

When the challenge names a `callback`, the wallet posts `{ "response": "<DID>" }` there. The wallet is not the browser that asked, so the callback signs nobody in. It records who answered the challenge, and the browser that asked collects the sign-in afterwards. The app knows which browser that is because it bound the challenge to the browser when it gave the challenge out, with a cookie.

The example below is a whole app in three routes: `GET /challenge` gives the browser a challenge and a cookie that binds it, `POST /callback` takes the wallet's answer, and `POST /login` tells the browser who answered, signs it in once the user confirms that identity is theirs, and uses the challenge up. Anyone who sees a challenge, for example over the user's shoulder, can answer it too, so `/login` refuses a challenge that two identities answered, and signs in only the identity the user confirmed. Its session expires after a day, on the server and in the cookie.

```ts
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
```

*`sign-in/web-login.ts`*

Output:

```text
The page shows archon://auth?challenge=<challenge> as a link and a QR code
Before the wallet answers: {
  "waiting": true
}
The callback answers 200
The page asks whether this is you: true
Signed in as Alice: true
/me with the session cookie: 200
Again with the same challenge: 401
```

Those checks cover a stranger answering the user's challenge. They do not cover a challenge relayed to the user. Someone opens the app's `/challenge` in their own browser, which gets the cookie, and sends the link or QR code to Alice. If Alice's wallet answers it, the app records Alice as the responder, and the other browser, which asked, confirms Alice and is signed in as her. The wallet shows the callback, but it is the real app's address, so nothing there gives the relay away. This is a limit of any sign-in that a second device answers, not of this app. Three things reduce it: tell users to answer only a sign-in they started themselves; give the challenge a `description`, which the wallet shows, saying what answering does (the example gives one); and give it a short `validUntil` instead of the default hour, so a relayed challenge has little time to be answered. Keymaster enforces `validUntil` on both sides: `createResponse` refuses a challenge that has expired, and `verifyResponse` reports no match once the challenge has expired, or at the `versionTime` it is given.

A production app adds what the example leaves out for length:

- **HTTPS.** The example runs on `127.0.0.1` over plain HTTP. A real app is served over HTTPS and sets its cookies with `secure`, so the browser never sends the session over an unencrypted connection.

- **Limits.** `/challenge` creates an asset on the node for every request, and `/callback` waits for a response to arrive, so both need a rate limit.
- **Expiry.** Drop the challenges and answers the app keeps once the challenge's `validUntil` has passed. `verifyResponse` already refuses to match them, so this only keeps the store small.
- **A store.** The example keeps challenges and sessions in maps. A real app keeps them where every instance of it can read them, as Memepool does (`services/memepool/src/api.ts`).
- **A callback from another origin.** A web wallet posts from its own origin, so `/callback` answers a CORS preflight and allows any origin, without credentials.
- **Carrying the answer by hand.** A user can also paste the response DID into the page, which posts it to `/login` itself.

## Herald

Herald is a service a node can run (the `herald` Compose profile). Its routes are served by the node's Drawbridge under `/names`. It does three things an app can use:

- **Names.** Users register a name and get an address `name@domain`. `GET /names/.well-known/names/<name>` returns the name's DID, and a Keymaster checks and adds such addresses with `checkAddress` and `addAddress`.
- **Its own sign-in.** Herald's site signs users in with a challenge, as above (`/api/challenge` and `/api/login`).
- **An OpenID Connect provider.** An app that already signs users in with OpenID Connect adds Herald as a provider and gets the user's DID as the ID token's subject, without handling challenges itself.

The OpenID Connect flow is the usual authorization code flow, with PKCE:

1. Herald's operator registers the app with `POST /names/oauth/clients`, which takes the node's admin key and the app's redirect addresses and returns a client ID and secret. This is the operator's step, done once; the app is given only the client ID and secret, never the admin key.
2. The app sends the browser to the authorization endpoint. Herald creates a challenge whose callback is Herald's, and shows it as a QR code and a wallet link.
3. The user's wallet answers it. Herald checks the answer, as `/callback` does above, and its page sends the browser back to the app's redirect address with a code.
4. The app exchanges the code at the token endpoint for an ID token and an access token. The ID token is signed with ES256 by a key that Herald publishes at its `jwks_uri`; its subject is the user's DID. The app refuses the sign-in unless the `state` it gets back is the one it sent, and unless the ID token's signature, issuer, audience and expiry are all valid.

Discovery is at `/names/oauth/.well-known/openid-configuration`.

```ts
import { createHash, randomBytes, webcrypto } from 'node:crypto';
import type { Book } from '../../../../lib/book.js';

// An app that already speaks OpenID Connect signs a user in through the
// node's Herald, which handles the challenge and the wallet's answer and gives
// the app an ID token whose subject is the user's DID.
export default async function heraldOidc({ keymaster, log, stack }: Book) {
    const herald = `${stack!.drawbridge}/names`;

    // Herald's operator registered the app once, with the node's admin key,
    // and gave it only its client ID and secret. The app never holds the
    // admin key.
    const { clientId, clientSecret, redirectUri } = stack!.heraldClient;

    // The app reads where Herald's endpoints are.
    const config = await (await fetch(`${herald}/oauth/.well-known/openid-configuration`)).json();
    log('Issuer:', config.issuer);

    // The app sends the browser to Herald's authorization endpoint, with a
    // state and a PKCE challenge, as for any OpenID Connect provider.
    const state = randomBytes(16).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const authorize = new URL(config.authorization_endpoint);
    authorize.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'openid profile',
        state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
    }).toString();

    // Herald's page shows a challenge as a QR code and a wallet link. Asked
    // for JSON, it returns the challenge itself.
    const page = await (await fetch(authorize, { headers: { accept: 'application/json' } })).json();
    log('Herald asks the wallet to answer', page.challenge);

    // Alice's wallet answers the challenge and posts its answer to the
    // challenge's callback, which is Herald's.
    const alice = await keymaster.createId('Alice');
    const { callback } = (await keymaster.resolveAsset(page.challenge) as { challenge: { callback: string } }).challenge;
    log('Callback:', callback);
    const response = await keymaster.createResponse(page.challenge);
    await fetch(callback, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ response }),
    });

    // Herald's page polls until the answer has arrived, then sends the browser
    // back to the app with a code.
    const poll = await (await fetch(`${herald}/oauth/poll?challenge=${encodeURIComponent(page.challenge)}`)).json();
    const back = new URL(poll.redirect);
    if (back.searchParams.get('state') !== state) {
        throw new Error('the state does not match: this is not the sign-in this browser started');
    }
    log('Back at the app with the same state');

    // The app exchanges the code for tokens.
    const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    const tokens = await (await fetch(config.token_endpoint, {
        method: 'POST',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            authorization: `Basic ${credentials}`,
        },
        body: new URLSearchParams({
            grant_type: 'authorization_code',
            code: back.searchParams.get('code')!,
            redirect_uri: redirectUri,
            code_verifier: verifier,
        }),
    })).json();

    // The app checks the ID token's signature with Herald's published keys,
    // then its issuer, audience and expiry. An OpenID Connect library does
    // all of this; it is written out here to show what is checked.
    const [header, payload, signature] = tokens.id_token.split('.');
    const { kid } = JSON.parse(Buffer.from(header, 'base64url').toString());
    const { keys } = await (await fetch(config.jwks_uri)).json();
    const key = await webcrypto.subtle.importKey('jwk', keys.find((k: { kid: string }) => k.kid === kid), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const valid = await webcrypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' }, key,
        Buffer.from(signature, 'base64url'), Buffer.from(`${header}.${payload}`),
    );
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!valid || claims.iss !== config.issuer || claims.aud !== clientId || !Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now()) {
        throw new Error('the ID token is not valid');
    }
    log('ID token valid: signature, issuer, audience and expiry checked');
    log('Signed in as Alice:', claims.sub === alice);

    // The access token reads the user's profile.
    const profile = await (await fetch(config.userinfo_endpoint, {
        headers: { authorization: `Bearer ${tokens.access_token}` },
    })).json();
    log('userinfo sub is Alice:', profile.sub === alice);
}
```

*`sign-in/herald-oidc.ts`*

Output:

```text
Issuer: http://localhost:4222/names/oauth
Herald asks the wallet to answer did:cid:…1
Callback: http://localhost:4222/names/oauth/callback
Back at the app with the same state
ID token valid: signature, issuer, audience and expiry checked
Signed in as Alice: true
userinfo sub is Alice: true
```

## Sessions

After sign-in the app knows a DID. What it keeps:

- a session, in an `HttpOnly` cookie, that maps to the DID and expires;
- the DID itself, as the user's account identifier, with whatever the app stores about that account.

What it does not keep:

- the user's keys, which never leave the wallet;
- the response DID as a credential: it proves one sign-in and anyone can read its DID on the node.

To sign the user in again, the app asks for a new answer to a new challenge. To check something about the user beyond who they are, such as a membership, the app asks for a credential in the challenge (chapter 6).

*Memeplex edition (v0.17.0): [did:cid:bagaaierayz5a6xq3z6q2qrsqpsh3oq4r4wrvetleozc37s7zo4bwhtn2t7sq](https://4tress.org/memepool/p/did:cid:bagaaierayz5a6xq3z6q2qrsqpsh3oq4r4wrvetleozc37s7zo4bwhtn2t7sq)*
