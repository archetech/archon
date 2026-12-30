import { createHash, randomBytes, webcrypto } from 'node:crypto';
import type { Book } from '../book.js';

// An app that already speaks OpenID Connect signs a user in through the
// node's Herald, which handles the challenge and the wallet's answer and gives
// the app an ID token whose subject is the user's DID.
export default async function heraldOidc({ keymaster, log, stack }: Book) {
    const herald = `${stack!.drawbridge}/names`;
    const redirectUri = 'https://app.example/signed-in';

    // Herald's operator registers the app once, with the node's admin key,
    // and gives the app only the client ID and secret. The app never holds
    // the admin key.
    const client = await registerApp(herald, stack!.adminKey, redirectUri);

    // The app reads where Herald's endpoints are.
    const config = await (await fetch(`${herald}/oauth/.well-known/openid-configuration`)).json();
    log('Issuer:', config.issuer);

    // The app sends the browser to Herald's authorization endpoint, with a
    // state and a PKCE challenge, as for any OpenID Connect provider.
    const state = randomBytes(16).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const authorize = new URL(config.authorization_endpoint);
    authorize.search = new URLSearchParams({
        client_id: client.client_id,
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
    const credentials = Buffer.from(`${client.client_id}:${client.client_secret}`).toString('base64');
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
    if (!valid || claims.iss !== config.issuer || claims.aud !== client.client_id || claims.exp * 1000 <= Date.now()) {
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

// The operator's step, run once and apart from the app.
async function registerApp(herald: string, adminKey: string, redirectUri: string) {
    const registered = await fetch(`${herald}/oauth/clients`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-archon-admin-key': adminKey },
        body: JSON.stringify({ name: 'Example app', redirect_uris: [redirectUri] }),
    });
    return await registered.json() as { client_id: string, client_secret: string };
}
