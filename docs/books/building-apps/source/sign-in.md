# Sign-in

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

<!-- example: sign-in/challenge.ts -->

In Python:

<!-- example: sign-in/challenge.py -->

`verifyResponse` takes `retries` and `delay` (in milliseconds) to wait for a response that has not reached the app's node yet. A response created on `hyperswarm` on the user's node takes a moment to reach the app's node.

## Getting the challenge to the wallet

The user's wallet is usually not where the app runs, and often not even in the browser that asked: it is a browser extension, a phone, or a web wallet.

- **A link:** `archon://auth?challenge=<DID>`. The browser extension and the Android app open it.
- **A QR code** of the same link, for a phone.
- **A web wallet's address** with `?challenge=<DID>`, for a user whose wallet is a web page.

When the challenge names a `callback`, the wallet posts `{ "response": "<DID>" }` there. The wallet is not the browser that asked, so the callback signs nobody in. It records who answered the challenge, and the browser that asked collects the sign-in afterwards. The app knows which browser that is because it bound the challenge to the browser when it gave the challenge out, with a cookie.

The example below is a whole app in three routes: `GET /challenge` gives the browser a challenge and a cookie that binds it, `POST /callback` takes the wallet's answer, and `POST /login` tells the browser who answered, signs it in once the user confirms that identity is theirs, and uses the challenge up. Anyone who sees a challenge, for example over the user's shoulder, can answer it too, so `/login` refuses a challenge that two identities answered, and signs in only the identity the user confirmed. Its session expires after a day, on the server and in the cookie.

<!-- example: sign-in/web-login.ts -->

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

<!-- example: sign-in/herald-oidc.ts -->

## Sessions

After sign-in the app knows a DID. What it keeps:

- a session, in an `HttpOnly` cookie, that maps to the DID and expires;
- the DID itself, as the user's account identifier, with whatever the app stores about that account.

What it does not keep:

- the user's keys, which never leave the wallet;
- the response DID as a credential: it proves one sign-in and anyone can read its DID on the node.

To sign the user in again, the app asks for a new answer to a new challenge. To check something about the user beyond who they are, such as a membership, the app asks for a credential in the challenge (chapter 6).
