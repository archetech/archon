import { jest } from '@jest/globals';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import cors from 'cors';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

// config.ts reads the environment at module-evaluation time, and oauth/index.ts
// (imported transitively) would otherwise write its signing key to /app/server/data.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'herald-routes-'));
process.env.ARCHON_HERALD_JWT_KEY_PATH = path.join(tmpDir, 'oauth-signing-key.json');
process.env.ARCHON_HERALD_DOMAIN = 'archon.test';
process.env.ARCHON_HERALD_NAME = 'name-service';
process.env.ARCHON_HERALD_OWNER_DID = 'did:cid:owner';
process.env.ARCHON_DRAWBRIDGE_PUBLIC_HOST = 'https://archon.test';

let createHeraldRoutes: any;
let logSpy: any;
let warnSpy: any;
let errorSpy: any;

beforeAll(async () => {
    ({ createHeraldRoutes } = await import('../../services/herald/server/src/routes.ts'));
});

beforeEach(() => {
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    logSpy.mockRestore();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
});

afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
});

function createDb(users: Record<string, any> = {}) {
    return {
        getUser: jest.fn<any>(async (did: string) => users[did] ?? null),
        setUser: jest.fn<any>(async (did: string, user: any) => { users[did] = user; }),
        deleteUser: jest.fn<any>(async (did: string) => {
            if (!users[did]) return false;
            delete users[did];
            return true;
        }),
        listUsers: jest.fn<any>(async () => users),
        findDidByName: jest.fn<any>(async (name: string) =>
            Object.entries(users).find(([, u]: any) => u.name === name)?.[0] ?? null),
        setReplyToken: jest.fn<any>(), getReplyToken: jest.fn<any>(),
        deleteExpiredReplyTokens: jest.fn<any>(async () => 0),
        setEmailMapping: jest.fn<any>(), getEmailMapping: jest.fn<any>(),
    };
}

function mount(overrides: { db?: any; keymaster?: any; session?: any } = {}) {
    const db = overrides.db ?? createDb();
    const ctx: any = {
        keymaster: overrides.keymaster ?? {},
        db,
        emailBridge: null,
        serviceDID: 'did:cid:service',
    };

    const app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: true }));
    // Stand in for express-session, which the bootstrap installs.
    app.use((req: any, _res, next) => {
        req.session = { ...(overrides.session ?? {}), destroy: (cb: any) => cb?.() };
        next();
    });
    const { router, startDmailPollLoop } = createHeraldRoutes(ctx);
    app.use(router);

    return { app, ctx, db, startDmailPollLoop };
}

describe('herald public endpoints', () => {
    it('serves no Personal Agent Protocol endpoints unless enabled', async () => {
        const { app } = mount({ session: { user: { did: 'did:cid:alice' } } });

        expect((await request(app).get('/.well-known/poppy.json')).status).toBe(404);
        expect((await request(app).post('/poppy/token')).status).toBe(404);
        expect((await request(app).get('/api/poppy/connections')).status).toBe(404);
        expect((await request(app).delete('/api/poppy/connections/agt_1')).body)
            .toEqual({ error: 'Personal Agent Protocol is not enabled' });
    });

    it('reports service configuration', async () => {
        const { app } = mount();

        const response = await request(app).get('/api/config');

        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({
            serviceName: 'name-service',
            serviceDID: 'did:cid:service',
            serviceDomain: 'archon.test',
        });
    });

    it('advertises PKCE S256 in the root OIDC discovery document', async () => {
        const { app } = mount();

        const response = await request(app).get('/.well-known/openid-configuration');

        expect(response.status).toBe(200);
        expect(response.body.code_challenge_methods_supported).toEqual(['S256']);
    });

    it('advertises an explorer the visitor can actually reach', async () => {
        const { app } = mount();

        const response = await request(app).get('/api/config');

        // The client renders this as a link in the visitor's browser, so a
        // loopback default would resolve to the visitor's own machine.
        expect(response.body.explorerUrl).toBeDefined();
        expect(response.body.explorerUrl).not.toMatch(/localhost|127\.0\.0\.1/);
    });

    it('builds the name registry from users that have a name', async () => {
        const db = createDb({
            'did:cid:alice': { name: 'alice' },
            'did:cid:bob': { name: 'bob' },
            'did:cid:anon': { logins: 3 },
        });
        const { app } = mount({ db });

        const response = await request(app).get('/api/registry');

        expect(response.status).toBe(200);
        expect(response.body.names).toEqual({ alice: 'did:cid:alice', bob: 'did:cid:bob' });
        expect(response.body.version).toBe(1);
    });

    it('resolves a name to its DID, and 404s an unknown one', async () => {
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const { app } = mount({ db });

        const found = await request(app).get('/api/name/alice');
        expect(found.status).toBe(200);
        expect(found.body).toMatchObject({ name: 'alice', did: 'did:cid:alice' });

        const missing = await request(app).get('/api/name/nobody');
        expect(missing.status).toBe(404);
    });

    it('serves the directory document', async () => {
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const { app } = mount({ db });

        const response = await request(app).get('/directory.json');

        expect(response.status).toBe(200);
        expect(response.body.names).toEqual({ alice: 'did:cid:alice' });
    });

    it('serves the well-known names list and lookup', async () => {
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const { app } = mount({ db });

        const list = await request(app).get('/.well-known/names');
        expect(list.status).toBe(200);

        const one = await request(app).get('/.well-known/names/alice');
        expect(one.status).toBe(200);

        const missing = await request(app).get('/.well-known/names/nobody');
        expect(missing.status).toBe(404);
    });
});

describe('herald authentication gates', () => {
    it('rejects unauthenticated access to protected routes', async () => {
        const { app } = mount();

        for (const path of ['/api/users', '/api/credential']) {
            const response = await request(app).get(path);
            expect([path, response.status]).toEqual([path, 401]);
        }
    });

    it('rejects a non-owner from owner-only routes', async () => {
        const { app } = mount({ session: { user: { did: 'did:cid:notowner' } } });

        const response = await request(app).get('/api/admin');

        expect(response.status).toBe(403);
    });

    it('admits the configured owner', async () => {
        const db = createDb({ 'did:cid:owner': { name: 'owner' } });
        const { app } = mount({ db, session: { user: { did: 'did:cid:owner' } } });

        const response = await request(app).get('/api/admin');

        expect(response.status).toBe(200);
    });

    it('lists users for an authenticated caller', async () => {
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const { app } = mount({ db, session: { user: { did: 'did:cid:alice' } } });

        const response = await request(app).get('/api/users');

        expect(response.status).toBe(200);
        expect(response.body).toContain('did:cid:alice');
    });
});

describe('herald name validation', () => {
    const cases: Array<[string, any, number]> = [
        ['missing', undefined, 400],
        ['too short', 'ab', 400],
        ['too long', 'a'.repeat(33), 400],
        ['illegal characters', 'bad name!', 400],
        ['non-string', 12345, 400],
    ];

    it.each(cases)('rejects a %s name', async (_label, name, expected) => {
        // The route authenticates before it validates, so a valid bearer token is
        // needed to reach the name checks at all.
        const keymaster = {
            verifyResponse: jest.fn<any>().mockResolvedValue({ match: true, responder: 'did:cid:alice' }),
        };
        const { app } = mount({ keymaster, session: { user: { did: 'did:cid:alice' } } });

        const response = await request(app)
            .put('/api/name')
            .set('Authorization', 'Bearer valid-response')
            .send({ name });

        expect(response.status).toBe(expected);
        // Herald verifies the response as itself, whatever identity is current.
        expect(keymaster.verifyResponse).toHaveBeenCalledWith('valid-response', { identity: 'name-service', retries: 10 });
    });

    it('rejects a name already taken by someone else', async () => {
        const db = createDb({
            'did:cid:alice': { name: 'taken' },
            'did:cid:bob': {},
        });
        const keymaster = {
            verifyResponse: jest.fn<any>().mockResolvedValue({ match: true, responder: 'did:cid:bob' }),
        };
        const { app } = mount({ db, keymaster, session: { user: { did: 'did:cid:bob' } } });

        const response = await request(app)
            .put('/api/name')
            .set('Authorization', 'Bearer some-response')
            .send({ name: 'taken' });

        expect([400, 409]).toContain(response.status);
    });
});

describe('herald bearer token handling', () => {
    it('rejects a request with no bearer token', async () => {
        const { app } = mount();

        const response = await request(app).put('/api/name').send({ name: 'alice' });

        expect(response.status).toBe(401);
    });

    it('rejects a bearer token that does not verify', async () => {
        const keymaster = {
            verifyResponse: jest.fn<any>().mockResolvedValue({ match: false }),
        };
        const { app } = mount({ keymaster });

        const response = await request(app)
            .put('/api/name')
            .set('Authorization', 'Bearer bad-response')
            .send({ name: 'alice' });

        expect(response.status).toBe(401);
    });
});

describe('herald avatar content type', () => {
    it('404s an avatar for an unknown name', async () => {
        const { app } = mount();

        const response = await request(app).get('/api/name/nobody/avatar');

        expect(response.status).toBe(404);
    });
});

describe('herald webfinger', () => {
    it('requires a resource parameter in acct: form', async () => {
        const { app } = mount();

        const missing = await request(app).get('/.well-known/webfinger');
        expect(missing.status).toBe(400);
        expect(missing.body.error).toMatch(/resource/i);

        const malformed = await request(app).get('/.well-known/webfinger?resource=not-an-acct');
        expect(malformed.status).toBe(400);
        expect(malformed.body.error).toMatch(/acct:name@domain/);
    });

    it('rejects a domain that is not this service', async () => {
        const { app } = mount();

        const response = await request(app).get('/.well-known/webfinger?resource=acct:alice@elsewhere.test');

        expect(response.status).toBe(404);
        expect(response.body).toEqual({ error: 'Unknown domain' });
    });

    it('404s a name this service does not host', async () => {
        const { app } = mount();

        const response = await request(app).get('/.well-known/webfinger?resource=acct:nobody@archon.test');

        expect(response.status).toBe(404);
        expect(response.body).toEqual({ error: 'Name not found' });
    });

    it('returns a JRD document for a known name', async () => {
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const { app } = mount({ db });

        const response = await request(app).get('/.well-known/webfinger?resource=acct:alice@archon.test');

        expect(response.status).toBe(200);
        expect(response.headers['content-type']).toContain('application/jrd+json');
        expect(response.body.subject).toBe('acct:alice@archon.test');
        expect(response.body.aliases).toEqual(['did:cid:alice']);

        const rels = response.body.links.map((l: any) => l.rel);
        expect(rels).toEqual(expect.arrayContaining([
            'self',
            'http://webfinger.net/rel/profile-page',
            'https://w3id.org/did',
            'http://webfinger.net/rel/avatar',
        ]));
        expect(response.body.links[0].href).toContain('/api/name/alice');
    });

    it('points profile-page at a route the client serves', async () => {
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const { app } = mount({ db });

        const response = await request(app).get('/.well-known/webfinger?resource=acct:alice@archon.test');

        const profilePage = response.body.links.find(
            (link: any) => link.rel === 'http://webfinger.net/rel/profile-page');

        // Regression guard: this used to be `/name/alice`, which the client has no
        // route for — following it landed on the home page instead of the profile.
        expect(profilePage.href).toContain('/id/alice');
        expect(profilePage.href).not.toContain('/name/alice');
    });
});

describe('herald NIP-05', () => {
    const pubkey = '12b92818' + 'a'.repeat(52) + '4dac';

    function mountWithKey(data: any) {
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const keymaster = { resolveDID: jest.fn<any>().mockResolvedValue({ didDocument: { id: 'did:cid:alice' }, didDocumentData: data }) };
        return mount({ db, keymaster });
    }

    it('returns the Nostr key the name\'s DID publishes', async () => {
        const { app } = mountWithKey({ nostr: { pubkey, npub: 'npub1x' } });

        const response = await request(app).get('/.well-known/nostr.json?name=Alice').set('Origin', 'https://client.example');

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ names: { alice: pubkey } });
        expect(response.headers['access-control-allow-origin']).toBe('*');
        expect(response.headers['access-control-allow-credentials']).toBeUndefined();
    });

    it('returns an empty list for a DID without a key, an unknown name and no name', async () => {
        const { app } = mountWithKey({});

        for (const path of ['/.well-known/nostr.json?name=alice', '/.well-known/nostr.json?name=nobody', '/.well-known/nostr.json']) {
            const response = await request(app).get(path);
            expect(response.status).toBe(200);
            expect(response.body).toEqual({ names: {} });
            expect(response.headers['access-control-allow-origin']).toBe('*');
        }
    });

    it('answers through Drawbridge without allowing credentials', async () => {
        const { proxyHeraldRequest } = await import('../../services/drawbridge/server/src/herald-proxy.ts');
        const { app } = mountWithKey({ nostr: { pubkey } });
        const herald: Server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => herald.once('listening', resolve));
        const heraldURL = `http://127.0.0.1:${(herald.address() as AddressInfo).port}`;

        // Drawbridge's Herald CORS and /.well-known mount, as in drawbridge-api.ts.
        const drawbridge = express();
        drawbridge.use(cors({ origin: true, credentials: true }));
        drawbridge.use('/.well-known', (req, res) => { void proxyHeraldRequest(req, res, heraldURL, '', '/.well-known'); });

        try {
            const nip05 = await request(drawbridge).get('/.well-known/nostr.json?name=alice').set('Origin', 'https://client.example');
            expect(nip05.body).toEqual({ names: { alice: pubkey } });
            expect(nip05.headers['access-control-allow-origin']).toBe('*');
            expect(nip05.headers['access-control-allow-credentials']).toBeUndefined();

            // Herald's other routes still allow credentials through Drawbridge.
            const names = await request(drawbridge).get('/.well-known/names/alice').set('Origin', 'https://client.example');
            expect(names.headers['access-control-allow-origin']).toBe('https://client.example');
            expect(names.headers['access-control-allow-credentials']).toBe('true');
        }
        finally {
            await new Promise(resolve => herald.close(resolve));
        }
    });

    it('does not return a key that is not 64 hex characters', async () => {
        for (const bad of ['abc', pubkey.toUpperCase(), pubkey + '0', 42]) {
            const { app } = mountWithKey({ nostr: { pubkey: bad } });
            const response = await request(app).get('/.well-known/nostr.json?name=alice');
            expect(response.body).toEqual({ names: {} });
        }
    });
});

describe('herald session login', () => {
    function keymasterVerifying(result: any) {
        return { verifyResponse: jest.fn<any>().mockResolvedValue(result) };
    }

    it('rejects a GET login with no response parameter', async () => {
        const { app } = mount();

        const response = await request(app).get('/api/login');

        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: 'Missing or invalid response param' });
    });

    it('reports not authenticated when the response carries no challenge', async () => {
        const keymaster = keymasterVerifying({ match: false });
        const { app } = mount({ keymaster });

        const get = await request(app).get('/api/login?response=abc');
        expect(get.status).toBe(200);
        expect(get.body).toEqual({ authenticated: false });

        const post = await request(app).post('/api/login').send({ response: 'abc' });
        expect(post.body).toEqual({ authenticated: false });
    });

    it('reports not authenticated, and records no login, for a response that names a responder and does not match', async () => {
        const db = createDb();
        const keymaster = keymasterVerifying({ match: false, challenge: 'did:cid:challenge', responder: 'did:cid:alice' });
        const { app } = mount({ db, keymaster });

        expect((await request(app).get('/api/login?response=abc')).body).toEqual({ authenticated: false });
        expect((await request(app).post('/api/login').send({ response: 'abc' })).body).toEqual({ authenticated: false });
        expect(await db.getUser('did:cid:alice')).toBeFalsy();
    });

    it('authenticates a verified response and records the login', async () => {
        const db = createDb();
        const keymaster = keymasterVerifying({
            match: true,
            challenge: 'did:cid:challenge',
            responder: 'did:cid:alice',
        });
        const { app } = mount({ db, keymaster });

        const response = await request(app).get('/api/login?response=abc');

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ authenticated: true });
        expect(db.setUser).toHaveBeenCalledWith('did:cid:alice', expect.objectContaining({ logins: 1 }));
    });

    it('increments the login count for a returning user', async () => {
        const db = createDb({ 'did:cid:alice': { logins: 4, firstLogin: 'earlier' } });
        const keymaster = keymasterVerifying({
            match: true,
            challenge: 'did:cid:challenge2',
            responder: 'did:cid:alice',
        });
        const { app } = mount({ db, keymaster });

        await request(app).post('/api/login').send({ response: 'abc' });

        expect(db.setUser).toHaveBeenCalledWith('did:cid:alice', expect.objectContaining({ logins: 5 }));
    });

    it('reports a login failure as 500', async () => {
        const keymaster = { verifyResponse: jest.fn<any>().mockRejectedValue(new Error('gatekeeper down')) };
        const { app } = mount({ keymaster });

        const response = await request(app).get('/api/login?response=abc');

        expect(response.status).toBe(500);
    });

    it('destroys the session on logout', async () => {
        const { app } = mount({ session: { user: { did: 'did:cid:alice' } } });

        const response = await request(app).post('/api/logout');

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ ok: true });
    });
});

describe('herald check-auth', () => {
    it('reports an anonymous caller', async () => {
        const { app } = mount();

        const response = await request(app).get('/api/check-auth');

        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({ isAuthenticated: false, userDID: null, isOwner: false });
    });

    it('reports an authenticated non-owner with their profile', async () => {
        const db = createDb({ 'did:cid:alice': { name: 'alice', logins: 2 } });
        const { app } = mount({ db, session: { user: { did: 'did:cid:alice' } } });

        const response = await request(app).get('/api/check-auth');

        expect(response.body).toMatchObject({
            isAuthenticated: true,
            userDID: 'did:cid:alice',
            isOwner: false,
            profile: { name: 'alice' },
        });
    });

    it('flags the configured owner', async () => {
        const db = createDb({ 'did:cid:owner': { name: 'owner' } });
        const { app } = mount({ db, session: { user: { did: 'did:cid:owner' } } });

        const response = await request(app).get('/api/check-auth');

        expect(response.body.isOwner).toBe(true);
    });
});

describe('herald profile', () => {
    it('404s an unknown profile', async () => {
        const { app } = mount({ session: { user: { did: 'did:cid:alice' } } });

        const response = await request(app).get('/api/profile/did:cid:nobody');

        expect(response.status).toBe(404);
    });

    it('marks the caller own profile', async () => {
        const db = createDb({
            'did:cid:alice': { name: 'alice' },
            'did:cid:bob': { name: 'bob' },
        });
        const { app } = mount({ db, session: { user: { did: 'did:cid:alice' } } });

        const own = await request(app).get('/api/profile/did:cid:alice');
        expect(own.status).toBe(200);
        expect(own.body).toMatchObject({ did: 'did:cid:alice', isUser: true });

        const other = await request(app).get('/api/profile/did:cid:bob');
        expect(other.body).toMatchObject({ did: 'did:cid:bob', isUser: false });
    });
});

describe('herald credential', () => {
    it('404s when the authenticated user has no record', async () => {
        const { app } = mount({ session: { user: { did: 'did:cid:ghost' } } });

        const response = await request(app).get('/api/credential');

        expect(response.status).toBe(404);
        expect(response.body).toEqual({ error: 'User not found' });
    });

    it('reports no credential issued yet', async () => {
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const { app } = mount({ db, session: { user: { did: 'did:cid:alice' } } });

        const response = await request(app).get('/api/credential');

        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({ hasCredential: false, name: 'alice' });
    });

    it('returns the issued credential', async () => {
        const db = createDb({
            'did:cid:alice': { name: 'alice', credentialDid: 'did:cid:cred', credentialIssuedAt: 'then' },
        });
        const keymaster = { getCredential: jest.fn<any>().mockResolvedValue({ id: 'vc-1' }) };
        const { app } = mount({ db, keymaster, session: { user: { did: 'did:cid:alice' } } });

        const response = await request(app).get('/api/credential');

        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({
            hasCredential: true,
            credentialDid: 'did:cid:cred',
            credential: { id: 'vc-1' },
        });
    });

    it('reports a credential fetch failure as 500 with a message', async () => {
        const db = createDb({ 'did:cid:alice': { credentialDid: 'did:cid:cred' } });
        const keymaster = { getCredential: jest.fn<any>().mockRejectedValue(new Error('resolver down')) };
        const { app } = mount({ db, keymaster, session: { user: { did: 'did:cid:alice' } } });

        const response = await request(app).get('/api/credential');

        expect(response.status).toBe(500);
        expect(response.body.error).toBe('resolver down');
    });
});

describe('herald stateless name assignment', () => {
    function keymasterFor(responder: string, extra: Record<string, any> = {}) {
        return {
            verifyResponse: jest.fn<any>().mockResolvedValue({ match: true, responder }),
            setCurrentId: jest.fn<any>().mockResolvedValue(undefined),
            bindCredential: jest.fn<any>().mockResolvedValue({ bound: true }),
            issueCredential: jest.fn<any>().mockResolvedValue('did:cid:newcred'),
            getCredential: jest.fn<any>().mockResolvedValue({ id: 'vc-1', credentialSubject: {} }),
            updateCredential: jest.fn<any>().mockResolvedValue(true),
            revokeCredential: jest.fn<any>().mockResolvedValue(true),
            ...extra,
        };
    }

    it('assigns a name and issues a membership credential', async () => {
        const db = createDb({ 'did:cid:alice': {} });
        const keymaster = keymasterFor('did:cid:alice');
        const { app } = mount({ db, keymaster });

        const response = await request(app)
            .put('/api/name')
            .set('Authorization', 'Bearer valid')
            .send({ name: 'Alice' });

        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({ ok: true, name: 'alice', did: 'did:cid:alice' });
        // The name is normalized to lower case before storage.
        expect(db.setUser).toHaveBeenCalledWith('did:cid:alice', expect.objectContaining({ name: 'alice' }));
        expect(keymaster.issueCredential).toHaveBeenCalled();
        expect(response.body.credentialDid).toBe('did:cid:newcred');
    });

    it('updates an existing credential instead of issuing a second one', async () => {
        const db = createDb({ 'did:cid:alice': { name: 'old', credentialDid: 'did:cid:cred' } });
        const keymaster = keymasterFor('did:cid:alice');
        const { app } = mount({ db, keymaster });

        const response = await request(app)
            .put('/api/name')
            .set('Authorization', 'Bearer valid')
            .send({ name: 'newname' });

        expect(response.status).toBe(200);
        expect(keymaster.updateCredential).toHaveBeenCalledWith('did:cid:cred', expect.anything(), { identity: 'name-service' });
        expect(keymaster.getCredential).toHaveBeenCalledWith('did:cid:cred', { identity: 'name-service' });
        expect(keymaster.setCurrentId).not.toHaveBeenCalled();
        expect(keymaster.issueCredential).not.toHaveBeenCalled();
    });

    it('deletes a name and revokes its credential', async () => {
        const db = createDb({ 'did:cid:alice': { name: 'alice', credentialDid: 'did:cid:cred' } });
        const keymaster = keymasterFor('did:cid:alice');
        const { app } = mount({ db, keymaster });

        const response = await request(app)
            .delete('/api/name')
            .set('Authorization', 'Bearer valid');

        expect(response.status).toBe(200);
        expect(response.body.ok).toBe(true);
        expect(keymaster.revokeCredential).toHaveBeenCalledWith('did:cid:cred');
        expect(db.setUser).toHaveBeenCalledWith('did:cid:alice', expect.not.objectContaining({ name: 'alice' }));
    });

    it('rejects a delete with no bearer token, unknown user, or no name', async () => {
        const noToken = mount();
        await expect(request(noToken.app).delete('/api/name')).resolves.toMatchObject({ status: 401 });

        const ghost = mount({ keymaster: keymasterFor('did:cid:ghost') });
        const missing = await request(ghost.app).delete('/api/name').set('Authorization', 'Bearer valid');
        expect(missing.status).toBe(404);

        const noName = mount({
            db: createDb({ 'did:cid:alice': { logins: 1 } }),
            keymaster: keymasterFor('did:cid:alice'),
        });
        const nameless = await request(noName.app).delete('/api/name').set('Authorization', 'Bearer valid');
        expect(nameless.status).toBe(404);
        expect(nameless.body.message).toMatch(/No name to delete/);
    });

    it('reports a keymaster failure during assignment as 500', async () => {
        const db = createDb({ 'did:cid:alice': {} });
        const keymaster = keymasterFor('did:cid:alice', {
            issueCredential: jest.fn<any>().mockRejectedValue(new Error('issuer down')),
        });
        const { app } = mount({ db, keymaster });

        const response = await request(app)
            .put('/api/name')
            .set('Authorization', 'Bearer valid')
            .send({ name: 'alice' });

        expect(response.status).toBe(500);
    });
});

describe('herald inbound email webhook', () => {
    function bridge(overrides: Record<string, any> = {}) {
        return {
            isConfigured: jest.fn<any>().mockReturnValue(true),
            parseInboundEmail: jest.fn<any>((body: any) =>
                body.from && body.to ? { ...body, subject: body.subject ?? '(no subject)', text: body.text ?? '' } : null),
            extractReplyToken: jest.fn<any>().mockReturnValue(null),
            extractEmailAddress: jest.fn<any>((v: string) => v),
            extractRecipientName: jest.fn<any>().mockReturnValue(null),
            lookupToken: jest.fn<any>().mockResolvedValue(null),
            storeEmailMapping: jest.fn<any>().mockResolvedValue(undefined),
            ...overrides,
        };
    }

    function mountBridge(emailBridge: any, over: { db?: any; keymaster?: any } = {}) {
        const m = mount(over);
        m.ctx.emailBridge = emailBridge;
        return m;
    }

    it('404s when no email bridge is configured', async () => {
        const { app } = mount();

        const response = await request(app).post('/api/inbound-email').send({ from: 'a@b.com', to: 'c@d.com' });

        expect(response.status).toBe(404);
        expect(response.body).toEqual({ error: 'Email bridge not configured' });
    });

    it('400s an email missing from or to', async () => {
        const { app } = mountBridge(bridge());

        const response = await request(app).post('/api/inbound-email').send({ subject: 'orphan' });

        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: 'Missing from or to fields' });
    });

    it('drops spam above the score threshold without delivering', async () => {
        const { app, ctx } = mountBridge(bridge());
        ctx.keymaster = { setCurrentId: jest.fn<any>(), createDmail: jest.fn<any>(), sendDmail: jest.fn<any>() };

        const response = await request(app)
            .post('/api/inbound-email')
            .send({ from: 'spam@bad.test', to: 'alice@archon.test', spam_score: '9.5' });

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ ok: true, action: 'spam-rejected' });
        expect(ctx.keymaster.createDmail).not.toHaveBeenCalled();
    });

    it('ignores an expired reply token', async () => {
        const eb = bridge({ extractReplyToken: jest.fn<any>().mockReturnValue('tok') });
        const { app } = mountBridge(eb);

        const response = await request(app)
            .post('/api/inbound-email')
            .send({ from: 'a@b.com', to: 'reply+tok@parse.archon.test' });

        expect(response.body).toEqual({ ok: true, action: 'token-expired' });
    });

    it('delivers a reply as a dmail referencing the original', async () => {
        const eb = bridge({
            extractReplyToken: jest.fn<any>().mockReturnValue('tok'),
            lookupToken: jest.fn<any>().mockResolvedValue({
                senderDid: 'did:cid:alice',
                originalDmailDid: 'did:cid:orig',
            }),
        });
        const keymaster = {
            setCurrentId: jest.fn<any>().mockResolvedValue(undefined),
            createDmail: jest.fn<any>().mockResolvedValue('did:cid:dmail'),
            sendDmail: jest.fn<any>().mockResolvedValue('did:cid:notice'),
        };
        const { app } = mountBridge(eb, { keymaster });

        const response = await request(app)
            .post('/api/inbound-email')
            .send({ from: 'bob@ext.test', to: 'reply+tok@parse.archon.test', subject: 'Re: hi', text: 'body' });

        expect(response.body).toMatchObject({ ok: true, action: 'delivered', dmailDid: 'did:cid:dmail' });
        expect(keymaster.createDmail).toHaveBeenCalledWith(
            expect.objectContaining({
                to: ['did:cid:alice'],
                reference: 'did:cid:orig',
                subject: expect.stringContaining('bob@ext.test'),
            }),
            { registry: 'hyperswarm', controller: 'name-service' },
        );
        expect(eb.storeEmailMapping).toHaveBeenCalled();
    });

    it('ignores mail with no recognizable recipient', async () => {
        const { app } = mountBridge(bridge());

        const response = await request(app)
            .post('/api/inbound-email')
            .send({ from: 'a@b.com', to: 'postmaster@archon.test' });

        expect(response.body).toEqual({ ok: true, action: 'no-recipient-ignored' });
    });

    it('ignores mail addressed to an unknown herald name', async () => {
        const eb = bridge({ extractRecipientName: jest.fn<any>().mockReturnValue('nobody') });
        const { app } = mountBridge(eb);

        const response = await request(app)
            .post('/api/inbound-email')
            .send({ from: 'a@b.com', to: 'nobody@archon.test' });

        expect(response.body).toEqual({ ok: true, action: 'unknown-name-ignored' });
    });

    it('delivers unsolicited mail to a known herald name', async () => {
        const eb = bridge({ extractRecipientName: jest.fn<any>().mockReturnValue('alice') });
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const keymaster = {
            setCurrentId: jest.fn<any>().mockResolvedValue(undefined),
            createDmail: jest.fn<any>().mockResolvedValue('did:cid:dmail'),
            sendDmail: jest.fn<any>().mockResolvedValue('did:cid:notice'),
        };
        const { app } = mountBridge(eb, { db, keymaster });

        const response = await request(app)
            .post('/api/inbound-email')
            .send({ from: 'bob@ext.test', to: 'alice@archon.test', subject: 'hello' });

        expect(response.body).toMatchObject({ ok: true, action: 'delivered' });
        expect(keymaster.createDmail).toHaveBeenCalledWith(
            expect.objectContaining({ to: ['did:cid:alice'] }),
            { registry: 'hyperswarm', controller: 'name-service' },
        );
    });

    it('swallows a processing failure as a 200 so the provider does not retry', async () => {
        const eb = bridge({
            extractRecipientName: jest.fn<any>().mockReturnValue('alice'),
        });
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const keymaster = { setCurrentId: jest.fn<any>().mockRejectedValue(new Error('keymaster down')) };
        const { app } = mountBridge(eb, { db, keymaster });

        const response = await request(app)
            .post('/api/inbound-email')
            .send({ from: 'bob@ext.test', to: 'alice@archon.test' });

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ ok: true, action: 'error' });
    });
});

describe('herald outbound email', () => {
    function configuredBridge() {
        return {
            isConfigured: jest.fn<any>().mockReturnValue(true),
            sendEmail: jest.fn<any>().mockResolvedValue({ token: 'tok123' }),
        };
    }

    it('404s when the bridge is not configured', async () => {
        const { app } = mount();

        const response = await request(app).post('/api/send-email').send({});

        expect(response.status).toBe(404);
    });

    it('requires a bearer token and a herald name', async () => {
        const noAuth = mount();
        noAuth.ctx.emailBridge = configuredBridge();
        await expect(request(noAuth.app).post('/api/send-email').send({}))
            .resolves.toMatchObject({ status: 401 });

        const nameless = mount({
            db: createDb({ 'did:cid:alice': { logins: 1 } }),
            keymaster: { verifyResponse: jest.fn<any>().mockResolvedValue({ match: true, responder: 'did:cid:alice' }) },
        });
        nameless.ctx.emailBridge = configuredBridge();
        const response = await request(nameless.app)
            .post('/api/send-email')
            .set('Authorization', 'Bearer valid')
            .send({});
        expect(response.status).toBe(403);
        expect(response.body).toEqual({ error: 'Herald name required to send email' });
    });

    it('validates the required body fields', async () => {
        const m = mount({
            db: createDb({ 'did:cid:alice': { name: 'alice' } }),
            keymaster: { verifyResponse: jest.fn<any>().mockResolvedValue({ match: true, responder: 'did:cid:alice' }) },
        });
        m.ctx.emailBridge = configuredBridge();

        const response = await request(m.app)
            .post('/api/send-email')
            .set('Authorization', 'Bearer valid')
            .send({ to: 'x@y.com', subject: 'hi' });

        expect(response.status).toBe(400);
        expect(response.body.error).toMatch(/Missing required fields/);
    });

    it('sends and returns the reply token', async () => {
        const eb = configuredBridge();
        const m = mount({
            db: createDb({ 'did:cid:alice': { name: 'alice' } }),
            keymaster: { verifyResponse: jest.fn<any>().mockResolvedValue({ match: true, responder: 'did:cid:alice' }) },
        });
        m.ctx.emailBridge = eb;

        const response = await request(m.app)
            .post('/api/send-email')
            .set('Authorization', 'Bearer valid')
            .send({ to: 'x@y.com', subject: 'hi', body: 'text', dmailDid: 'did:cid:dmail' });

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ ok: true, token: 'tok123' });
        expect(eb.sendEmail).toHaveBeenCalledWith(expect.objectContaining({
            senderName: 'alice',
            senderDid: 'did:cid:alice',
            dmailDid: 'did:cid:dmail',
        }));
    });

    it('reports a send failure as 500', async () => {
        const m = mount({
            db: createDb({ 'did:cid:alice': { name: 'alice' } }),
            keymaster: { verifyResponse: jest.fn<any>().mockResolvedValue({ match: true, responder: 'did:cid:alice' }) },
        });
        m.ctx.emailBridge = {
            isConfigured: jest.fn<any>().mockReturnValue(true),
            sendEmail: jest.fn<any>().mockRejectedValue(new Error('sendgrid down')),
        };

        const response = await request(m.app)
            .post('/api/send-email')
            .set('Authorization', 'Bearer valid')
            .send({ to: 'x@y.com', subject: 'hi', body: 'b', dmailDid: 'did:cid:d' });

        expect(response.status).toBe(500);
        expect(response.body).toEqual({ error: 'Failed to send email' });
    });
});

describe('herald registry publication', () => {
    const originalFetch = global.fetch;

    afterEach(() => { global.fetch = originalFetch; });

    function ownerApp() {
        const db = createDb({ 'did:cid:owner': { name: 'owner' }, 'did:cid:alice': { name: 'alice' } });
        return mount({ db, session: { user: { did: 'did:cid:owner' } } });
    }

    it('pins the registry to IPFS and publishes it to IPNS', async () => {
        const { app } = ownerApp();
        global.fetch = jest.fn<any>()
            .mockResolvedValueOnce({ ok: true, json: async () => ({ Hash: 'bafycid' }) })
            .mockResolvedValueOnce({ ok: true, json: async () => ({ Name: 'k51ipns' }) });

        const response = await request(app).post('/api/admin/publish');

        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({ ok: true, cid: 'bafycid', ipns: 'k51ipns' });
        expect(response.body.registry.names).toEqual({ owner: 'did:cid:owner', alice: 'did:cid:alice' });

        const [addUrl] = (global.fetch as any).mock.calls[0];
        expect(String(addUrl)).toContain('/add?pin=true');
        const [pubUrl] = (global.fetch as any).mock.calls[1];
        expect(String(pubUrl)).toContain('/name/publish?arg=/ipfs/bafycid');
    });

    it('reports an IPFS add failure', async () => {
        const { app } = ownerApp();
        global.fetch = jest.fn<any>().mockResolvedValue({ ok: false, statusText: 'Service Unavailable' });

        const response = await request(app).post('/api/admin/publish');

        expect(response.status).toBe(500);
        expect(response.body.error).toMatch(/IPFS add failed/);
    });

    it('reports an IPNS publish failure', async () => {
        const { app } = ownerApp();
        global.fetch = jest.fn<any>()
            .mockResolvedValueOnce({ ok: true, json: async () => ({ Hash: 'bafycid' }) })
            .mockResolvedValueOnce({ ok: false, statusText: 'Gateway Timeout' });

        const response = await request(app).post('/api/admin/publish');

        expect(response.status).toBe(500);
        expect(response.body.error).toMatch(/IPNS publish failed/);
    });

    it('is owner-only', async () => {
        const { app } = mount({ session: { user: { did: 'did:cid:alice' } } });

        await expect(request(app).post('/api/admin/publish')).resolves.toMatchObject({ status: 403 });
    });
});

describe('herald session-based profile name', () => {
    function keymasterFull() {
        return {
            setCurrentId: jest.fn<any>().mockResolvedValue(undefined),
            bindCredential: jest.fn<any>().mockResolvedValue({}),
            issueCredential: jest.fn<any>().mockResolvedValue('did:cid:cred'),
            getCredential: jest.fn<any>().mockResolvedValue({ credentialSubject: {} }),
            updateCredential: jest.fn<any>().mockResolvedValue(true),
            revokeCredential: jest.fn<any>().mockResolvedValue(true),
        };
    }

    it('reads back the current name', async () => {
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const { app } = mount({ db, session: { user: { did: 'did:cid:alice' } } });

        const found = await request(app).get('/api/profile/did:cid:alice/name');
        expect(found.body).toEqual({ name: 'alice' });

        const missing = await request(app).get('/api/profile/did:cid:ghost/name');
        expect(missing.status).toBe(404);
    });

    it('forbids editing another user name', async () => {
        const { app } = mount({ session: { user: { did: 'did:cid:alice' } } });

        const put = await request(app).put('/api/profile/did:cid:bob/name').send({ name: 'stolen' });
        expect(put.status).toBe(403);

        const del = await request(app).delete('/api/profile/did:cid:bob/name');
        expect(del.status).toBe(403);
    });

    it('rejects an invalid name and a name already taken', async () => {
        const db = createDb({ 'did:cid:alice': {}, 'did:cid:bob': { name: 'taken' } });
        const { app } = mount({ db, keymaster: keymasterFull(), session: { user: { did: 'did:cid:alice' } } });

        const invalid = await request(app).put('/api/profile/did:cid:alice/name').send({ name: 'no' });
        expect(invalid.status).toBe(400);

        const taken = await request(app).put('/api/profile/did:cid:alice/name').send({ name: 'taken' });
        expect(taken.status).toBe(409);
        expect(taken.body).toMatchObject({ ok: false, message: 'Name already taken' });
    });

    it('sets a name and issues a credential', async () => {
        const db = createDb({ 'did:cid:alice': {} });
        const keymaster = keymasterFull();
        const { app } = mount({ db, keymaster, session: { user: { did: 'did:cid:alice' } } });

        const response = await request(app).put('/api/profile/did:cid:alice/name').send({ name: 'Alice' });

        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({ ok: true });
        expect(db.setUser).toHaveBeenCalledWith('did:cid:alice', expect.objectContaining({ name: 'alice' }));
        expect(keymaster.issueCredential).toHaveBeenCalled();
    });

    it('deletes a name and revokes the credential', async () => {
        const db = createDb({ 'did:cid:alice': { name: 'alice', credentialDid: 'did:cid:cred' } });
        const keymaster = keymasterFull();
        const { app } = mount({ db, keymaster, session: { user: { did: 'did:cid:alice' } } });

        const response = await request(app).delete('/api/profile/did:cid:alice/name');

        expect(response.status).toBe(200);
        expect(keymaster.revokeCredential).toHaveBeenCalledWith('did:cid:cred');
    });

    // A credential left live on the ledger must stay on record, or Herald can
    // never revoke it.
    describe('when revocation fails', () => {
        const failingKeymaster = () => ({
            ...keymasterFull(),
            verifyResponse: jest.fn<any>().mockResolvedValue({ match: true, responder: 'did:cid:alice' }),
            revokeCredential: jest.fn<any>().mockRejectedValue(new Error('gatekeeper down')),
        });

        it('keeps the name and credential of a session delete', async () => {
            const db = createDb({ 'did:cid:alice': { name: 'alice', credentialDid: 'did:cid:cred' } });
            const { app } = mount({ db, keymaster: failingKeymaster(), session: { user: { did: 'did:cid:alice' } } });

            const response = await request(app).delete('/api/profile/did:cid:alice/name');

            expect(response.status).toBe(500);
            expect(await db.getUser('did:cid:alice')).toMatchObject({ name: 'alice', credentialDid: 'did:cid:cred' });
        });

        it('keeps the name and credential of a bearer-token delete', async () => {
            const db = createDb({ 'did:cid:alice': { name: 'alice', credentialDid: 'did:cid:cred' } });
            const { app } = mount({ db, keymaster: failingKeymaster() });

            const response = await request(app).delete('/api/name').set('Authorization', 'Bearer valid');

            expect(response.status).toBe(500);
            expect(await db.getUser('did:cid:alice')).toMatchObject({ name: 'alice', credentialDid: 'did:cid:cred' });
        });
    });

    it('404s a delete for a user with no record', async () => {
        const { app } = mount({ session: { user: { did: 'did:cid:ghost' } } });

        const response = await request(app).delete('/api/profile/did:cid:ghost/name');

        expect(response.status).toBe(404);
    });
});

describe('herald admin user deletion', () => {
    it('deletes a user', async () => {
        const db = createDb({ 'did:cid:owner': {}, 'did:cid:alice': { name: 'alice' } });
        const { app } = mount({ db, session: { user: { did: 'did:cid:owner' } } });

        const response = await request(app).delete('/api/admin/user/did%3Acid%3Aalice');

        expect(response.status).toBe(200);
        expect(response.body.ok).toBe(true);
        expect(db.deleteUser).toHaveBeenCalledWith('did:cid:alice');
    });

    it('refuses to delete the owner account', async () => {
        const db = createDb({ 'did:cid:owner': { name: 'owner' } });
        const { app } = mount({ db, session: { user: { did: 'did:cid:owner' } } });

        const response = await request(app).delete('/api/admin/user/did%3Acid%3Aowner');

        expect(response.status).toBe(403);
        expect(response.body).toEqual({ error: 'Cannot delete the owner account' });
    });

    it('404s an unknown user', async () => {
        const db = createDb({ 'did:cid:owner': {} });
        const { app } = mount({ db, session: { user: { did: 'did:cid:owner' } } });

        const response = await request(app).delete('/api/admin/user/did%3Acid%3Aghost');

        expect(response.status).toBe(404);
    });
});

describe('herald member lookup', () => {
    it('resolves a member DID document', async () => {
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const keymaster = { resolveDID: jest.fn<any>().mockResolvedValue({ didDocument: { id: 'did:cid:alice' } }) };
        const { app } = mount({ db, keymaster });

        const response = await request(app).get('/api/member/Alice');

        expect(response.status).toBe(200);
        expect(response.body.didDocument.id).toBe('did:cid:alice');
        // The name is normalized before lookup.
        expect(db.findDidByName).toHaveBeenCalledWith('alice');
    });

    // The manifest holds whatever its subject published, and the public profile
    // renders it under a "Credentials" heading. Verifying before display is the
    // whole point of these (#945).
    describe('verifies published credentials', () => {
        const ALICE = 'did:cid:alice';

        const manifestOf = (manifest: any) => ({
            didDocument: { id: ALICE },
            didDocumentData: { manifest },
        });

        // A credential as issued: subject is the profile owner, claims intact,
        // and the proof names the issuer.
        const issued = (overrides: any = {}) => ({
            issuer: 'did:cid:issuer',
            credentialSubject: { id: ALICE, member: true },
            proof: { verificationMethod: 'did:cid:issuer#key-1' },
            ...overrides,
        });

        function mountWith(vc: any, { verifyProof = true, deactivated = false } = {}) {
            const db = createDb({ [ALICE]: { name: 'alice' } });
            const keymaster = {
                resolveDID: jest.fn<any>().mockImplementation(async (did: string) =>
                    did === 'did:cid:vc'
                        ? { didDocumentMetadata: { deactivated } }
                        : manifestOf({ 'did:cid:vc': vc })),
                verifyProof: jest.fn<any>().mockResolvedValue(verifyProof),
            };
            return mount({ db, keymaster });
        }

        const statusOf = async (app: any) =>
            (await request(app).get('/api/member/alice')).body.credentialStatus['did:cid:vc'];

        it('marks a properly signed credential verified', async () => {
            expect(await statusOf(mountWith(issued()).app)).toStrictEqual({ status: 'verified' });
        });

        // Each check races a timeout; one left running after the check settles
        // keeps the process alive for its full length.
        it('leaves no timer running once a credential is checked', async () => {
            jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
            try {
                expect(await statusOf(mountWith(issued()).app)).toStrictEqual({ status: 'verified' });
                expect(jest.getTimerCount()).toBe(0);
            } finally {
                jest.useRealTimers();
            }
        });

        // A credential carries a set once its issuer publishes a key whose
        // cryptosuite an outside verifier reads. Reading `proof` as one object
        // yields undefined for the set, so every published credential in a
        // profile would render unverified.
        it('marks a credential carrying a proof set verified', async () => {
            const set = issued({
                proof: [
                    { verificationMethod: 'did:cid:issuer#key-1' },
                    { verificationMethod: 'did:cid:issuer#key-assertion-1' },
                ],
            });

            expect(await statusOf(mountWith(set).app)).toStrictEqual({ status: 'verified' });
        });

        // verifyProof returns true when any single proof verifies, so checking
        // only one signer would let an attacker attach their own valid proof
        // beside the issuer's and have the pair accepted.
        it('reports a set whose proofs disagree about the signer', async () => {
            const mixed = issued({
                proof: [
                    { verificationMethod: 'did:cid:issuer#key-1' },
                    { verificationMethod: 'did:cid:attacker#key-1' },
                ],
            });

            expect(await statusOf(mountWith(mixed).app)).toStrictEqual({
                status: 'unverified',
                reason: 'issuer does not match the signing key',
            });
        });

        it('reports an empty proof set as having no proof', async () => {
            expect(await statusOf(mountWith(issued({ proof: [] })).app)).toStrictEqual({
                status: 'unverified',
                reason: 'no proof',
            });
        });

        // publishCredential defaults reveal to false and strips the claim
        // values after the issuer signed, so the signature cannot match. That
        // is the ordinary publication path -- calling it a bad signature would
        // put a warning on most honest credentials.
        it('reports a redacted publication as unverified, not as a bad signature', async () => {
            const redacted = issued({ credentialSubject: { id: ALICE } });
            const { app } = mountWith(redacted, { verifyProof: false });

            expect(await statusOf(app)).toStrictEqual({
                status: 'unverified',
                reason: 'published without its claims, so the signature cannot be checked',
            });
        });

        // The forgery this check exists for. verifyProof validates against
        // whoever the proof names, so a credential claiming a reputable issuer
        // while signed with the subject's own key verifies happily.
        it('reports a credential whose issuer is not the signer', async () => {
            const { app } = mountWith(issued({ issuer: 'did:cid:bank' }));

            expect(await statusOf(app)).toStrictEqual({
                status: 'unverified',
                reason: 'issuer does not match the signing key',
            });
        });

        // publishCredential refuses to publish someone else's credential, but
        // writing didDocumentData directly does not go through it.
        it('reports a credential issued to somebody else', async () => {
            const { app } = mountWith(issued({ credentialSubject: { id: 'did:cid:bob', member: true } }));

            expect(await statusOf(app)).toStrictEqual({
                status: 'unverified',
                reason: 'issued to a different subject',
            });
        });

        it('reports a credential with no proof', async () => {
            const { app } = mountWith({ issuer: 'did:cid:issuer', credentialSubject: { id: ALICE, member: true } });

            expect(await statusOf(app)).toStrictEqual({ status: 'unverified', reason: 'no proof' });
        });

        it('reports a credential whose signature fails', async () => {
            const { app } = mountWith(issued(), { verifyProof: false });

            expect(await statusOf(app)).toStrictEqual({
                status: 'unverified',
                reason: 'signature does not verify',
            });
        });

        // The manifest keeps its own copy, so revoking the asset leaves that
        // copy looking healthy.
        it('reports a revoked credential', async () => {
            const { app } = mountWith(issued(), { deactivated: true });

            expect(await statusOf(app)).toStrictEqual({ status: 'unverified', reason: 'revoked by the issuer' });
        });

        it('reports rather than throws when the issuer cannot be resolved', async () => {
            const db = createDb({ [ALICE]: { name: 'alice' } });
            const keymaster = {
                resolveDID: jest.fn<any>().mockResolvedValue(manifestOf({ 'did:cid:vc': issued() })),
                verifyProof: jest.fn<any>().mockRejectedValue(new Error('unknown DID')),
            };
            const { app } = mount({ db, keymaster });

            const response = await request(app).get('/api/member/alice');

            expect(response.status).toBe(200);
            expect(response.body.credentialStatus['did:cid:vc']).toStrictEqual({
                status: 'unverified',
                reason: 'issuer could not be resolved',
            });
        });

        // A credential issued since #108 names the asset holding it, under the
        // issuer's signature, so the manifest key can be checked against it.
        // Without that the key is unsigned controller data and a revoked
        // credential can be re-keyed under a fresh, active asset.
        describe('binding the entry to the asset it names', () => {
            it('accepts a credential filed under the asset it names', async () => {
                const { app } = mountWith(issued({ id: 'did:cid:vc' }));

                expect(await statusOf(app)).toStrictEqual({ status: 'verified' });
            });

            it('refuses one filed under an asset it does not name', async () => {
                // The credential is genuine and verifies; only the key lies.
                const { app } = mountWith(issued({ id: 'did:cid:somewhere-else' }));

                expect(await statusOf(app)).toStrictEqual({
                    status: 'unverified',
                    reason: 'filed under an asset it does not name',
                });
            });

            it('makes the revocation lookup meaningful for a bound credential', async () => {
                const { app } = mountWith(issued({ id: 'did:cid:vc' }), { deactivated: true });

                expect(await statusOf(app)).toStrictEqual({ status: 'unverified', reason: 'revoked by the issuer' });
            });

            // Credentials issued before #108 carry no id. Absence means unbound,
            // not invalid -- marking every older credential down for its age
            // would be the same mistake as calling a redacted one a forgery.
            it('still checks an unbound credential, best effort', async () => {
                const { app } = mountWith(issued());

                expect(await statusOf(app)).toStrictEqual({ status: 'verified' });
            });
        });

        // A redacted credential gets no revocation answer, and that is the
        // honest one. Its `id` survives redaction textually, but the proof
        // covers the whole credential except `proof` itself, so a copy that can
        // never verify has no field the issuer stands behind -- `id` included.
        //
        // Reading revocation first looked like an improvement. It is not: a
        // holder can re-key a revoked redacted credential to a fresh active
        // asset, rewrite the matching `id`, and have it agree with itself. The
        // verdict would still be unverified, but the reason would say
        // unreadable when the truth is revoked.
        it('makes no revocation claim about a credential it cannot verify', async () => {
            const redacted = issued({ id: 'did:cid:vc', credentialSubject: { id: ALICE } });
            const { app } = mountWith(redacted, { verifyProof: false, deactivated: true });

            expect(await statusOf(app)).toStrictEqual({
                status: 'unverified',
                reason: 'published without its claims, so the signature cannot be checked',
            });
        });

        // The same order protects the binding check. A tampered `id` fails on
        // the signature, which is the stronger statement -- reporting it as
        // misfiled would imply the rest of the credential was sound.
        it('catches a tampered id at the signature, not at the binding', async () => {
            const { app } = mountWith(issued({ id: 'did:cid:vc' }), { verifyProof: false });

            expect(await statusOf(app)).toStrictEqual({
                status: 'unverified',
                reason: 'signature does not verify',
            });
        });

        // The endpoint is public and the manifest is written by the profile's
        // owner, so the work per request cannot be left to them.
        it('checks at most fifty entries however long the manifest is', async () => {
            const manifest: Record<string, any> = {};
            for (let i = 0; i < 200; i++) {
                manifest[`did:cid:vc${i}`] = issued();
            }

            const db = createDb({ [ALICE]: { name: 'alice' } });
            const keymaster = {
                resolveDID: jest.fn<any>().mockImplementation(async (did: string) =>
                    did === ALICE ? manifestOf(manifest) : { didDocumentMetadata: {} }),
                verifyProof: jest.fn<any>().mockResolvedValue(true),
            };
            const { app } = mount({ db, keymaster });

            const response = await request(app).get('/api/member/alice');

            expect(Object.keys(response.body.credentialStatus)).toHaveLength(50);
            // All 200 are still rendered by the page; only the checking is capped.
            expect(Object.keys(response.body.didDocumentData.manifest)).toHaveLength(200);
        });

        it('leaves the resolved document untouched', async () => {
            // Annotating a resolved DID document with fields of our own is the
            // conformance mistake #676 removed, so the status is a sibling.
            const vc = issued();
            const { app } = mountWith(vc);

            const response = await request(app).get('/api/member/alice');

            expect(response.body.didDocumentData.manifest['did:cid:vc']).toStrictEqual(vc);
            expect(response.body.didDocument).toStrictEqual({ id: ALICE });
        });
    });

    it('404s an unknown member and 500s a resolver failure', async () => {
        const unknown = mount();
        await expect(request(unknown.app).get('/api/member/nobody')).resolves.toMatchObject({ status: 404 });

        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const failing = mount({
            db,
            keymaster: { resolveDID: jest.fn<any>().mockRejectedValue(new Error('resolver down')) },
        });
        const response = await request(failing.app).get('/api/member/alice');
        expect(response.status).toBe(500);
        expect(response.body.error).toBe('resolver down');
    });
});

describe('herald LNURLp', () => {
    function withLightning(endpoint: string) {
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const keymaster = {
            resolveDID: jest.fn<any>().mockResolvedValue({
                didDocument: { service: [{ type: 'Lightning', serviceEndpoint: endpoint }] },
            }),
        };
        return mount({ db, keymaster });
    }

    it('reports an error for a name with no Lightning service', async () => {
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const { app } = mount({
            db,
            keymaster: { resolveDID: jest.fn<any>().mockResolvedValue({ didDocument: {} }) },
        });

        const response = await request(app).get('/.well-known/lnurlp/alice');

        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({ status: 'ERROR' });
    });

    it('returns a payRequest document for a name with Lightning', async () => {
        const { app } = withLightning('https://ln.test/invoice');

        const response = await request(app).get('/.well-known/lnurlp/Alice');

        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({ tag: 'payRequest' });
        expect(response.body.callback).toContain('/api/lnurlp/alice/callback');
        expect(JSON.parse(response.body.metadata)[1][1]).toBe('alice@archon.test');
    });

    it('rejects a callback amount outside the sendable range', async () => {
        const { app } = withLightning('https://ln.test/invoice');

        for (const amount of ['0', '1', '999999999999']) {
            const response = await request(app).get(`/api/lnurlp/alice/callback?amount=${amount}`);
            expect([amount, response.body.status]).toEqual([amount, 'ERROR']);
        }
    });

    it('errors when the name has no Lightning endpoint', async () => {
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const { app } = mount({
            db,
            keymaster: { resolveDID: jest.fn<any>().mockResolvedValue({ didDocument: {} }) },
        });

        const response = await request(app).get('/api/lnurlp/alice/callback?amount=100000');

        expect(response.body).toMatchObject({ status: 'ERROR' });
    });
});

describe('herald login challenge', () => {
    it('mints a challenge and returns its wallet URL', async () => {
        const keymaster = {
            createChallenge: jest.fn<any>().mockResolvedValue('did:cid:challenge'),
            resolveDID: jest.fn<any>().mockResolvedValue({ didDocument: {} }),
        };
        const { app } = mount({ keymaster });

        const response = await request(app).get('/api/challenge');

        expect(response.status).toBe(200);
        expect(response.body.challenge).toBe('did:cid:challenge');
        expect(response.body.challengeURL).toContain('challenge=did:cid:challenge');
        // Herald creates the challenge as itself, whatever identity is current.
        expect(keymaster.createChallenge).toHaveBeenCalledWith(
            expect.objectContaining({ callback: expect.stringContaining('/api/login') }),
            { controller: 'name-service' },
        );
    });

    it('reports a challenge failure as 500', async () => {
        const keymaster = { createChallenge: jest.fn<any>().mockRejectedValue(new Error('keymaster down')) };
        const { app } = mount({ keymaster });

        const response = await request(app).get('/api/challenge');

        expect(response.status).toBe(500);
    });
});

describe('herald avatar serving', () => {
    function withAvatar(image: any, avatarDid: string | undefined = 'did:cid:avatar') {
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const keymaster = {
            resolveDID: jest.fn<any>().mockResolvedValue({ didDocumentData: { avatar: avatarDid } }),
            getImage: jest.fn<any>().mockResolvedValue(image),
        };
        return mount({ db, keymaster });
    }

    it('serves the image bytes with a safe content type', async () => {
        const { app } = withAvatar({
            file: { data: Buffer.from('png-bytes'), type: 'image/png', filename: 'me.png' },
            image: { width: 1, height: 1 },
        });

        const response = await request(app).get('/api/name/Alice/avatar');

        expect(response.status).toBe(200);
        expect(response.headers['content-type']).toContain('image/png');
        expect(response.headers['x-content-type-options']).toBe('nosniff');
        expect(response.headers['content-disposition']).toContain('me.png');
    });

    it('falls back to octet-stream for a content type that is not an allowed image', async () => {
        const { app } = withAvatar({
            file: { data: Buffer.from('<svg/>'), type: 'image/svg+xml' },
            image: { width: 1 },
        });

        const response = await request(app).get('/api/name/alice/avatar');

        expect(response.status).toBe(200);
        expect(response.headers['content-type']).toContain('application/octet-stream');
    });

    it('404s when the member has no avatar or the image has no bytes', async () => {
        const noAvatar = withAvatar(null, '');
        await expect(request(noAvatar.app).get('/api/name/alice/avatar'))
            .resolves.toMatchObject({ status: 404 });

        const noBytes = withAvatar({ file: { type: 'image/png' }, image: {} });
        await expect(request(noBytes.app).get('/api/name/alice/avatar'))
            .resolves.toMatchObject({ status: 404 });
    });
});

describe('herald LNURLp callback invoice fetch', () => {
    const originalFetch = global.fetch;
    afterEach(() => { global.fetch = originalFetch; });

    function withLightning() {
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const keymaster = {
            resolveDID: jest.fn<any>().mockResolvedValue({
                didDocument: { service: [{ type: 'Lightning', serviceEndpoint: 'https://ln.test/invoice' }] },
            }),
        };
        return mount({ db, keymaster });
    }

    it('converts msats to sats and normalizes the invoice response', async () => {
        const { app } = withLightning();
        global.fetch = jest.fn<any>().mockResolvedValue({
            ok: true,
            json: async () => ({ pr: 'lnbc1...', routes: [] }),
        });

        const response = await request(app).get('/api/lnurlp/alice/callback?amount=150000');

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ pr: 'lnbc1...', routes: [] });
        // 150000 msat -> 150 sat
        expect(String((global.fetch as any).mock.calls[0][0])).toContain('amount=150');
    });

    it('accepts the paymentRequest spelling from the endpoint', async () => {
        const { app } = withLightning();
        global.fetch = jest.fn<any>().mockResolvedValue({
            ok: true,
            json: async () => ({ paymentRequest: 'lnbc2...' }),
        });

        const response = await request(app).get('/api/lnurlp/alice/callback?amount=100000');

        expect(response.body).toMatchObject({ pr: 'lnbc2...', routes: [] });
    });

    it('reports an error when the lightning endpoint fails or throws', async () => {
        const notOk = withLightning();
        global.fetch = jest.fn<any>().mockResolvedValue({ ok: false });
        const first = await request(notOk.app).get('/api/lnurlp/alice/callback?amount=100000');
        expect(first.body).toMatchObject({ status: 'ERROR' });

        const threw = withLightning();
        global.fetch = jest.fn<any>().mockRejectedValue(new Error('network down'));
        const second = await request(threw.app).get('/api/lnurlp/alice/callback?amount=100000');
        expect(second.body).toMatchObject({ status: 'ERROR', reason: 'network down' });
    });
});

// --- dmail poll loop --------------------------------------------------------
// Deferred from #820/#821: startDmailPollLoop installs a setTimeout and then a
// 60s setInterval, and a live timer keeps Jest alive (CI has no --forceExit).
// Fake timers make it safe — the timers never reach the real event loop, and
// clearAllTimers in afterEach disposes of them.

describe('dmail poll loop', () => {
    const dmailItem = (over: Record<string, any> = {}) => ({
        tags: ['unread'],
        sender: 'did:cid:sender',
        message: { subject: 'hello', body: 'body text', to: [], cc: [] },
        ...over,
    });

    function pollBridge(over: Record<string, any> = {}) {
        return {
            isConfigured: jest.fn<any>().mockReturnValue(true),
            lookupEmailMapping: jest.fn<any>().mockResolvedValue(null),
            sendEmail: jest.fn<any>().mockResolvedValue({ token: 'tok' }),
            ...over,
        };
    }

    function pollKeymaster(dmails: Record<string, any>) {
        return {
            setCurrentId: jest.fn<any>().mockResolvedValue(undefined),
            refreshNotices: jest.fn<any>().mockResolvedValue(undefined),
            listDmail: jest.fn<any>().mockResolvedValue(dmails),
            fileDmail: jest.fn<any>().mockResolvedValue(true),
        };
    }

    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.clearAllTimers();
        jest.useRealTimers();
    });

    // Drive the initial 5s delay, then let the poll's promise chain settle.
    async function runFirstPoll(start: () => void) {
        start();
        await jest.advanceTimersByTimeAsync(5000);
    }

    it('does nothing when the email bridge is not configured', async () => {
        const m = mount({ keymaster: pollKeymaster({}) });
        m.ctx.emailBridge = pollBridge({ isConfigured: jest.fn<any>().mockReturnValue(false) });

        await runFirstPoll(m.startDmailPollLoop);

        expect(m.ctx.keymaster.listDmail).not.toHaveBeenCalled();
    });

    it('asks Keymaster for unread Dmail only', async () => {
        const keymaster = pollKeymaster({});
        const m = mount({ keymaster });
        m.ctx.emailBridge = pollBridge();

        await runFirstPoll(m.startDmailPollLoop);

        expect(keymaster.listDmail).toHaveBeenCalledWith({ identity: 'name-service', tag: 'unread' });
    });

    it('forwards a reply to the bridged email address', async () => {
        const keymaster = pollKeymaster({
            'did:cid:d1': dmailItem({ message: { subject: 'Re: hi', body: 'b', to: [], cc: [], reference: 'did:cid:orig' } }),
        });
        const db = createDb({ 'did:cid:sender': { name: 'alice' } });
        const m = mount({ keymaster, db });
        m.ctx.emailBridge = pollBridge({
            lookupEmailMapping: jest.fn<any>().mockResolvedValue({
                emailAddress: 'bob@ext.test',
                recipientDid: 'did:cid:bob',
            }),
        });

        await runFirstPoll(m.startDmailPollLoop);

        expect(m.ctx.emailBridge.sendEmail).toHaveBeenCalledWith(expect.objectContaining({
            to: 'bob@ext.test',
            senderName: 'alice',
            fromEmail: 'alice@archon.test',
            dmailDid: 'did:cid:d1',
        }));
        expect(keymaster.fileDmail).toHaveBeenCalledWith('did:cid:d1', ['inbox'], { identity: 'name-service' });
        expect(keymaster.refreshNotices).toHaveBeenCalledWith({ identity: 'name-service' });
        expect(keymaster.listDmail).toHaveBeenCalledWith({ identity: 'name-service', tag: 'unread' });
        expect(keymaster.setCurrentId).not.toHaveBeenCalled();
    });

    it('falls back to a generic sender when the DID has no named user', async () => {
        const keymaster = pollKeymaster({
            'did:cid:d1': dmailItem({ message: { subject: 'Re: hi', body: 'b', to: [], cc: [], reference: 'did:cid:orig' } }),
        });
        const m = mount({ keymaster, db: createDb({}) });
        m.ctx.emailBridge = pollBridge({
            lookupEmailMapping: jest.fn<any>().mockResolvedValue({
                emailAddress: 'bob@ext.test',
                recipientDid: 'did:cid:bob',
            }),
        });

        await runFirstPoll(m.startDmailPollLoop);

        expect(m.ctx.emailBridge.sendEmail).toHaveBeenCalledWith(expect.objectContaining({
            senderName: 'dmail-user',
        }));
    });

    it('uses a non-DID sender verbatim, and Unknown for a non-string one', async () => {
        const keymaster = pollKeymaster({
            'did:cid:d1': dmailItem({
                sender: 'alice',
                message: { subject: 'Re: hi', body: 'b', to: [], cc: [], reference: 'did:cid:orig' },
            }),
            'did:cid:d2': dmailItem({
                sender: { not: 'a string' },
                message: { subject: 'Re: hi', body: 'b', to: [], cc: [], reference: 'did:cid:orig' },
            }),
        });
        const m = mount({ keymaster });
        m.ctx.emailBridge = pollBridge({
            lookupEmailMapping: jest.fn<any>().mockResolvedValue({
                emailAddress: 'bob@ext.test',
                recipientDid: 'did:cid:bob',
            }),
        });

        await runFirstPoll(m.startDmailPollLoop);

        const senders = (m.ctx.emailBridge.sendEmail as any).mock.calls.map((c: any) => c[0].senderName);
        expect(senders).toContain('alice');
        expect(senders).toContain('Unknown');
    });

    it('files a reply with no email mapping without sending it', async () => {
        const keymaster = pollKeymaster({
            'did:cid:d1': dmailItem({ message: { subject: 'Re: hi', body: 'b', to: [], cc: [], reference: 'did:cid:orig' } }),
        });
        const m = mount({ keymaster });
        m.ctx.emailBridge = pollBridge({ lookupEmailMapping: jest.fn<any>().mockResolvedValue(null) });

        await runFirstPoll(m.startDmailPollLoop);

        expect(m.ctx.emailBridge.sendEmail).not.toHaveBeenCalled();
        expect(keymaster.fileDmail).toHaveBeenCalledWith('did:cid:d1', ['inbox'], { identity: 'name-service' });
    });

    it('leaves a Dmail unread when sending its email fails', async () => {
        const keymaster = pollKeymaster({
            'did:cid:d1': dmailItem({ message: { subject: 'Re: hi', body: 'b', to: [], cc: [], reference: 'did:cid:orig' } }),
        });
        const m = mount({ keymaster });
        m.ctx.emailBridge = pollBridge({
            lookupEmailMapping: jest.fn<any>().mockResolvedValue({ emailAddress: 'bob@ext.test', recipientDid: 'did:cid:bob' }),
            sendEmail: jest.fn<any>().mockRejectedValue(new Error('smtp down')),
        });
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});

        await runFirstPoll(m.startDmailPollLoop);

        expect(keymaster.fileDmail).not.toHaveBeenCalled();
        error.mockRestore();
    });

    it('composes a new email from the "[email to addr]" subject convention', async () => {
        const keymaster = pollKeymaster({
            'did:cid:d1': dmailItem({
                message: {
                    subject: '[email to bob@ext.test] Real subject',
                    body: 'b',
                    to: ['did:cid:service'],
                    cc: [],
                },
            }),
        });
        const m = mount({ keymaster });
        m.ctx.emailBridge = pollBridge();

        await runFirstPoll(m.startDmailPollLoop);

        expect(m.ctx.emailBridge.sendEmail).toHaveBeenCalledWith(expect.objectContaining({
            to: 'bob@ext.test',
            subject: 'Real subject',
        }));
    });

    it('defaults an empty composed subject', async () => {
        const keymaster = pollKeymaster({
            'did:cid:d1': dmailItem({
                message: { subject: '[email to bob@ext.test]', body: 'b', to: [], cc: ['did:cid:service'] },
            }),
        });
        const m = mount({ keymaster });
        m.ctx.emailBridge = pollBridge();

        await runFirstPoll(m.startDmailPollLoop);

        expect(m.ctx.emailBridge.sendEmail).toHaveBeenCalledWith(expect.objectContaining({
            subject: '(no subject)',
        }));
    });

    it('files a dmail addressed to the service whose subject does not match, without sending it', async () => {
        const keymaster = pollKeymaster({
            'did:cid:d1': dmailItem({
                message: { subject: 'just a normal subject', body: 'b', to: ['did:cid:service'], cc: [] },
            }),
        });
        const m = mount({ keymaster });
        m.ctx.emailBridge = pollBridge();

        await runFirstPoll(m.startDmailPollLoop);

        expect(m.ctx.emailBridge.sendEmail).not.toHaveBeenCalled();
        expect(keymaster.fileDmail).toHaveBeenCalledWith('did:cid:d1', ['inbox'], { identity: 'name-service' });
    });

    it('ignores a composed email when the service DID is not a recipient', async () => {
        const keymaster = pollKeymaster({
            'did:cid:d1': dmailItem({
                message: { subject: '[email to bob@ext.test] hi', body: 'b', to: ['did:cid:someone'], cc: [] },
            }),
        });
        const m = mount({ keymaster });
        m.ctx.emailBridge = pollBridge();

        await runFirstPoll(m.startDmailPollLoop);

        expect(m.ctx.emailBridge.sendEmail).not.toHaveBeenCalled();
    });

    it('logs a poll failure instead of throwing', async () => {
        const keymaster = pollKeymaster({});
        keymaster.listDmail = jest.fn<any>().mockRejectedValue(new Error('keymaster down'));
        const m = mount({ keymaster });
        m.ctx.emailBridge = pollBridge();

        await runFirstPoll(m.startDmailPollLoop);

        expect(errorSpy).toHaveBeenCalledWith('Dmail poll error:', expect.anything());
    });

    it('polls again on the interval and skips a run already in flight', async () => {
        const keymaster = pollKeymaster({});
        const m = mount({ keymaster });
        m.ctx.emailBridge = pollBridge();

        await runFirstPoll(m.startDmailPollLoop);
        expect(keymaster.listDmail).toHaveBeenCalledTimes(1);

        // The 60s interval fires a second poll.
        await jest.advanceTimersByTimeAsync(60_000);
        expect(keymaster.listDmail).toHaveBeenCalledTimes(2);
    });
});

// --- remaining guard branches ----------------------------------------------

describe('credential issuance guards', () => {
    function keymasterWith(over: Record<string, any> = {}) {
        return {
            setCurrentId: jest.fn<any>().mockResolvedValue(undefined),
            bindCredential: jest.fn<any>().mockResolvedValue({}),
            issueCredential: jest.fn<any>().mockResolvedValue('did:cid:cred'),
            getCredential: jest.fn<any>().mockResolvedValue({ credentialSubject: {} }),
            updateCredential: jest.fn<any>().mockResolvedValue(true),
            revokeCredential: jest.fn<any>().mockResolvedValue(true),
            verifyResponse: jest.fn<any>().mockResolvedValue({ match: true, responder: 'did:cid:alice' }),
            ...over,
        };
    }

    it('surfaces a failed credential fetch during an update', async () => {
        const db = createDb({ 'did:cid:alice': { name: 'old', credentialDid: 'did:cid:cred' } });
        const { app } = mount({
            db,
            keymaster: keymasterWith({ getCredential: jest.fn<any>().mockResolvedValue(null) }),
        });

        const response = await request(app)
            .put('/api/name')
            .set('Authorization', 'Bearer valid')
            .send({ name: 'newname' });

        expect(response.status).toBe(500);
    });

    it('surfaces a failed credential update', async () => {
        const db = createDb({ 'did:cid:alice': { name: 'old', credentialDid: 'did:cid:cred' } });
        const { app } = mount({
            db,
            keymaster: keymasterWith({ updateCredential: jest.fn<any>().mockResolvedValue(false) }),
        });

        const response = await request(app)
            .put('/api/name')
            .set('Authorization', 'Bearer valid')
            .send({ name: 'newname' });

        expect(response.status).toBe(500);
    });
});

describe('credential endpoint fallbacks', () => {
    it('reports a null name when the user has none', async () => {
        const db = createDb({ 'did:cid:alice': { logins: 1 } });
        const { app } = mount({ db, session: { user: { did: 'did:cid:alice' } } });

        const response = await request(app).get('/api/credential');

        expect(response.body).toMatchObject({ hasCredential: false, name: null });
    });

    it('falls back through message, error, then stringified value', async () => {
        const db = createDb({ 'did:cid:alice': { credentialDid: 'did:cid:cred' } });

        // An object carrying `error` rather than `message`.
        const withError = mount({
            db,
            keymaster: { getCredential: jest.fn<any>().mockRejectedValue({ error: 'upstream said no' }) },
            session: { user: { did: 'did:cid:alice' } },
        });
        const first = await request(withError.app).get('/api/credential');
        expect(first.body.error).toBe('upstream said no');

        // A bare string rejection.
        const withString = mount({
            db,
            keymaster: { getCredential: jest.fn<any>().mockRejectedValue('plain failure') },
            session: { user: { did: 'did:cid:alice' } },
        });
        const second = await request(withString.app).get('/api/credential');
        expect(second.body.error).toBe('plain failure');
    });
});

describe('admin user deletion fallbacks', () => {
    it('names a user by DID when they have no name', async () => {
        const db = createDb({ 'did:cid:owner': {}, 'did:cid:anon': { logins: 2 } });
        const { app } = mount({ db, session: { user: { did: 'did:cid:owner' } } });

        const response = await request(app).delete('/api/admin/user/did%3Acid%3Aanon');

        expect(response.status).toBe(200);
        expect(response.body.message).toContain('did:cid:anon');
    });

    it('reports a delete failure as 500', async () => {
        const db = createDb({ 'did:cid:owner': {}, 'did:cid:alice': { name: 'alice' } });
        (db as any).deleteUser = jest.fn<any>().mockRejectedValue(new Error('db down'));
        const { app } = mount({ db, session: { user: { did: 'did:cid:owner' } } });

        const response = await request(app).delete('/api/admin/user/did%3Acid%3Aalice');

        expect(response.status).toBe(500);
        expect(response.body.error).toBe('db down');
    });
});

describe('lightning endpoint resolution', () => {
    function withService(service: any) {
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        return mount({
            db,
            keymaster: { resolveDID: jest.fn<any>().mockResolvedValue({ didDocument: { service } }) },
        });
    }

    it('accepts a service identified by a #lightning fragment rather than by type', async () => {
        const { app } = withService([{ id: 'did:cid:alice#lightning', serviceEndpoint: 'https://ln.test/i' }]);

        const response = await request(app).get('/.well-known/lnurlp/alice');

        expect(response.body.tag).toBe('payRequest');
    });

    it('reports an error when the matching service has no endpoint', async () => {
        const { app } = withService([{ type: 'Lightning' }]);

        const response = await request(app).get('/.well-known/lnurlp/alice');

        expect(response.body).toMatchObject({ status: 'ERROR' });
    });

    it('reports an error when resolution itself fails', async () => {
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const { app } = mount({
            db,
            keymaster: { resolveDID: jest.fn<any>().mockRejectedValue(new Error('resolver down')) },
        });

        const response = await request(app).get('/.well-known/lnurlp/alice');

        expect(response.body).toMatchObject({ status: 'ERROR', reason: 'resolver down' });
    });
});

describe('inbound email fallbacks', () => {
    function bridge(over: Record<string, any> = {}) {
        return {
            isConfigured: jest.fn<any>().mockReturnValue(true),
            parseInboundEmail: jest.fn<any>((body: any) =>
                body.from && body.to
                    ? { ...body, subject: body.subject ?? '(no subject)', text: body.text ?? '' }
                    : null),
            extractReplyToken: jest.fn<any>().mockReturnValue(null),
            // Returning null forces the `|| email.from` fallback below.
            extractEmailAddress: jest.fn<any>().mockReturnValue(null),
            extractRecipientName: jest.fn<any>().mockReturnValue('alice'),
            lookupToken: jest.fn<any>().mockResolvedValue(null),
            storeEmailMapping: jest.fn<any>().mockResolvedValue(undefined),
            ...over,
        };
    }

    function keymaster() {
        return {
            setCurrentId: jest.fn<any>().mockResolvedValue(undefined),
            createDmail: jest.fn<any>().mockResolvedValue('did:cid:dmail'),
            sendDmail: jest.fn<any>().mockResolvedValue('did:cid:notice'),
        };
    }

    it('falls back to the raw From header when no address can be extracted', async () => {
        const km = keymaster();
        const m = mount({ db: createDb({ 'did:cid:alice': { name: 'alice' } }), keymaster: km });
        m.ctx.emailBridge = bridge();

        await request(m.app)
            .post('/api/inbound-email')
            .send({ from: 'Weird Header <<>>', to: 'alice@archon.test', subject: 'hi', text: 'body' });

        expect(km.createDmail).toHaveBeenCalledWith(
            expect.objectContaining({ subject: expect.stringContaining('Weird Header') }),
            { registry: 'hyperswarm', controller: 'name-service' },
        );
    });

    it('substitutes placeholder text for an empty body', async () => {
        const km = keymaster();
        const m = mount({ db: createDb({ 'did:cid:alice': { name: 'alice' } }), keymaster: km });
        m.ctx.emailBridge = bridge();

        await request(m.app)
            .post('/api/inbound-email')
            .send({ from: 'bob@ext.test', to: 'alice@archon.test', subject: 'hi' });

        expect(km.createDmail).toHaveBeenCalledWith(
            expect.objectContaining({ body: '(no text content)' }),
            { registry: 'hyperswarm', controller: 'name-service' },
        );
    });

    it('applies the same fallbacks on the reply path', async () => {
        const km = keymaster();
        const m = mount({ db: createDb(), keymaster: km });
        m.ctx.emailBridge = bridge({
            extractReplyToken: jest.fn<any>().mockReturnValue('tok'),
            lookupToken: jest.fn<any>().mockResolvedValue({
                senderDid: 'did:cid:alice',
                originalDmailDid: 'did:cid:orig',
            }),
        });

        await request(m.app)
            .post('/api/inbound-email')
            .send({ from: 'Unparseable', to: 'reply+tok@parse.archon.test' });

        expect(km.createDmail).toHaveBeenCalledWith(
            expect.objectContaining({
                subject: expect.stringContaining('Unparseable'),
                body: '(no text content)',
                reference: 'did:cid:orig',
            }),
            { registry: 'hyperswarm', controller: 'name-service' },
        );
    });
});

describe('herald cross-device login', () => {
    // The browser mints the challenge and keeps it in its session; the wallet
    // answers it from another device, in a session of its own. The browser is
    // signed in once the answer arrives.
    function mountBrowser() {
        const db = createDb();
        const keymaster = {
            verifyResponse: jest.fn<any>().mockResolvedValue({
                match: true,
                challenge: 'did:cid:challenge',
                responder: 'did:cid:alice',
            }),
        };
        return mount({ db, keymaster, session: { challenge: 'did:cid:challenge' } });
    }

    it('signs the browser in once the wallet answers its challenge', async () => {
        const { app } = mountBrowser();

        const before = await request(app).get('/api/check-auth');
        expect(before.body).toMatchObject({ isAuthenticated: false, userDID: null });

        await request(app).get('/api/login?response=wallet-response').expect(200);

        const after = await request(app).get('/api/check-auth');
        expect(after.body).toMatchObject({ isAuthenticated: true, userDID: 'did:cid:alice', profile: { logins: 1 } });
    });

    it('admits the browser to authenticated routes on the strength of the answered challenge', async () => {
        const { app } = mountBrowser();

        expect((await request(app).get('/api/users')).status).toBe(401);

        await request(app).get('/api/login?response=wallet-response').expect(200);

        const users = await request(app).get('/api/users');
        expect(users.status).toBe(200);
        expect(users.body).toEqual(['did:cid:alice']);
    });
});

describe('herald session login failures', () => {
    it('reports a POST login failure as 500', async () => {
        const keymaster = { verifyResponse: jest.fn<any>().mockRejectedValue(new Error('gatekeeper down')) };
        const { app } = mount({ keymaster });

        const response = await request(app).post('/api/login').send({ response: 'abc' });

        expect(response.status).toBe(500);
        expect(response.text).toBe('Error: gatekeeper down');
    });

    it('still reports logout when the session store fails to destroy the session', async () => {
        const app = express();
        app.use((req: any, _res, next) => {
            req.session = { user: { did: 'did:cid:alice' }, destroy: (cb: any) => cb(new Error('store down')) };
            next();
        });
        app.use(createHeraldRoutes({ keymaster: {}, db: createDb(), emailBridge: null, serviceDID: 'did:cid:service' }).router);

        const response = await request(app).post('/api/logout');

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ ok: true });
        expect(logSpy).toHaveBeenCalledWith(expect.objectContaining({ message: 'store down' }));
    });
});

describe('herald version', () => {
    it('reports API version 1', async () => {
        const { app } = mount();

        const response = await request(app).get('/api/version');

        expect(response.status).toBe(200);
        expect(response.body).toBe(1);
    });
});

describe('herald backing store failures', () => {
    // Every database method rejects, as when Redis or Mongo is unreachable.
    function failingDb() {
        const down = () => Promise.reject(new Error('db down'));
        return {
            ...createDb(),
            getUser: jest.fn<any>(down),
            setUser: jest.fn<any>(down),
            deleteUser: jest.fn<any>(down),
            listUsers: jest.fn<any>(down),
            findDidByName: jest.fn<any>(down),
        };
    }

    const ALICE = 'did:cid:alice';
    const cases: Array<[string, 'get' | 'put' | 'delete', string, any]> = [
        ['check-auth', 'get', '/api/check-auth', { user: { did: ALICE } }],
        ['the user list', 'get', '/api/users', { user: { did: ALICE } }],
        ['the admin view', 'get', '/api/admin', { user: { did: 'did:cid:owner' } }],
        ['a profile', 'get', `/api/profile/${ALICE}`, { user: { did: ALICE } }],
        ['a profile name', 'get', `/api/profile/${ALICE}/name`, { user: { did: ALICE } }],
        ['setting a profile name', 'put', `/api/profile/${ALICE}/name`, { user: { did: ALICE } }],
        ['deleting a profile name', 'delete', `/api/profile/${ALICE}/name`, { user: { did: ALICE } }],
        ['the registry', 'get', '/api/registry', {}],
        ['a name lookup', 'get', '/api/name/alice', {}],
        ['the directory document', 'get', '/directory.json', {}],
        ['the well-known names list', 'get', '/.well-known/names', {}],
        ['a well-known name lookup', 'get', '/.well-known/names/alice', {}],
        ['a webfinger lookup', 'get', '/.well-known/webfinger?resource=acct:alice@archon.test', {}],
    ];

    it.each(cases)('reports a store failure in %s as 500', async (_label, method, url, session) => {
        const { app } = mount({ db: failingDb(), session });

        const response = await request(app)[method](url).send({ name: 'alice' });

        expect(response.status).toBe(500);
        expect(response.text).toBe('Error: db down');
    });

    it('reports a failure during a bearer-token name delete as 500', async () => {
        const keymaster = { verifyResponse: jest.fn<any>().mockResolvedValue({ match: true, responder: ALICE }) };
        const { app } = mount({ db: failingDb(), keymaster });

        const response = await request(app).delete('/api/name').set('Authorization', 'Bearer valid');

        expect(response.status).toBe(500);
        expect(response.text).toBe('Error: db down');
    });

    it('404s setting a profile name for a signed-in DID with no record', async () => {
        const { app } = mount({ session: { user: { did: 'did:cid:ghost' } } });

        const response = await request(app).put('/api/profile/did:cid:ghost/name').send({ name: 'ghost' });

        expect(response.status).toBe(404);
    });
});

describe('herald avatar failures', () => {
    it('reports an image fetch failure as 500 with its message', async () => {
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const keymaster = {
            resolveDID: jest.fn<any>().mockResolvedValue({ didDocumentData: { avatar: 'did:cid:avatar' } }),
            getImage: jest.fn<any>().mockRejectedValue(new Error('ipfs unavailable')),
        };
        const { app } = mount({ db, keymaster });

        const response = await request(app).get('/api/name/alice/avatar');

        expect(response.status).toBe(500);
        expect(response.body).toEqual({ error: 'ipfs unavailable' });
    });
});

describe('herald LNURLp for an unknown name', () => {
    it('reports that no Lightning service exists without resolving anything', async () => {
        const keymaster = { resolveDID: jest.fn<any>() };
        const { app } = mount({ keymaster });

        const response = await request(app).get('/.well-known/lnurlp/nobody');

        expect(response.body).toEqual({ status: 'ERROR', reason: 'No Lightning service found for this name' });
        expect(keymaster.resolveDID).not.toHaveBeenCalled();
    });
});

describe('herald member lookup timeouts', () => {
    afterEach(() => {
        jest.useRealTimers();
    });

    // A resolution that never returns would otherwise hold the whole response open.
    it('reports a credential whose check never finishes as timed out', async () => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
        const ALICE = 'did:cid:alice';
        let checking!: () => void;
        const checkStarted = new Promise<void>(resolve => { checking = resolve; });
        const db = createDb({ [ALICE]: { name: 'alice' } });
        const keymaster = {
            resolveDID: jest.fn<any>().mockResolvedValue({
                didDocument: { id: ALICE },
                didDocumentData: {
                    manifest: {
                        'did:cid:vc': {
                            issuer: 'did:cid:issuer',
                            credentialSubject: { id: ALICE, member: true },
                            proof: { verificationMethod: 'did:cid:issuer#key-1' },
                        },
                    },
                },
            }),
            verifyProof: jest.fn<any>(() => {
                checking();
                return new Promise(() => {});
            }),
        };
        const { app } = mount({ db, keymaster });

        const pending = request(app).get('/api/member/alice').then(response => response);
        await checkStarted;
        await jest.advanceTimersByTimeAsync(5000);
        const response = await pending;

        expect(response.status).toBe(200);
        expect(response.body.credentialStatus['did:cid:vc']).toStrictEqual({
            status: 'unverified',
            reason: 'verification timed out',
        });
    });
});

describe('herald Nostr zaps (NIP-57)', () => {
    const originalFetch = global.fetch;
    afterEach(() => { global.fetch = originalFetch; });

    let helpers: any;
    let zapsModule: any;
    beforeAll(async () => {
        helpers = await import('./zap-helpers.ts');
        zapsModule = await import('../../services/herald/server/src/zaps.ts');
    });

    // An invoice committed to its description, as the mediator makes it.
    function invoiceFor(description: string, count: number, options: { commit?: boolean; answerHash?: string | null } = {}) {
        const paymentHash = count.toString(16).padStart(64, '0');
        const answer: any = {
            paymentRequest: helpers.bolt11({
                paymentHash,
                descriptionHash: helpers.sha256(options.commit === false ? 'other' : description),
                timestamp: Math.floor(Date.now() / 1000),
            }),
        };
        if (options.answerHash !== null) {
            answer.paymentHash = options.answerHash ?? paymentHash;
        }
        return answer;
    }

    function setup(options: {
        nostr?: unknown;
        published?: boolean | Error;
        zaps?: boolean;
        maxPending?: number;
        endpoint?: string;
        commit?: boolean;
        answerHash?: string | null;
    } = {}) {
        const recipient = helpers.randomSigner();
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const keymaster = {
            resolveDID: jest.fn<any>().mockResolvedValue({
                didDocument: { service: [{ type: 'Lightning', serviceEndpoint: options.endpoint ?? 'https://ln.test/invoice/did:cid:alice' }] },
                didDocumentData: { nostr: { pubkey: 'nostr' in options ? options.nostr : recipient.pubkey } },
            }),
        };
        const mounted = mount({ db, keymaster });
        const signer = helpers.randomSigner();
        let count = 0;
        const mediator = {
            published: jest.fn<any>(async () => {
                if (options.published instanceof Error) throw options.published;
                return options.published ?? true;
            }),
            payment: jest.fn<any>(async () => ({ paid: false })),
            invoice: jest.fn<any>(async (_did: string, _sats: number, description: string) =>
                invoiceFor(description, ++count, options)),
        };
        const watcher = new zapsModule.ZapWatcher({ mediator, signer, publish: async () => [], maxPending: options.maxPending });
        if (options.zaps !== false) {
            mounted.ctx.zaps = { signer, mediator, watcher };
        }
        return { ...mounted, recipient, signer, mediator, watcher };
    }

    // The DID's own invoice endpoint, which plain payments use.
    function invoiceEndpoint() {
        let count = 0;
        global.fetch = jest.fn<any>(async (url: string) => ({
            ok: true,
            json: async () => invoiceFor(new URL(url).searchParams.get('description') ?? '', ++count),
        }));
        return global.fetch as any;
    }

    function zapTags(recipient: string, amount = '21000') {
        return [['relays', 'wss://relay.example.com'], ['amount', amount], ['p', recipient]];
    }

    function callback(app: any, nostr: string, amount: number | string = 21000) {
        return request(app).get(`/api/lnurlp/alice/callback?amount=${amount}&nostr=${encodeURIComponent(nostr)}`);
    }

    describe('metadata answer', () => {
        it('advertises zaps with Herald\'s key when every condition holds', async () => {
            const { app, signer, mediator } = setup();

            const response = await request(app).get('/.well-known/lnurlp/alice');

            expect(response.body).toMatchObject({ tag: 'payRequest', allowsNostr: true, nostrPubkey: signer.pubkey });
            expect(mediator.published).toHaveBeenCalledWith('did:cid:alice');
        });

        it.each([
            ['zaps are not configured', { zaps: false }],
            ['the DID publishes no Nostr key', { nostr: undefined }],
            ['the DID publishes an invalid Nostr key', { nostr: 'AB'.repeat(32) }],
            ['the Lightning wallet is not on this node', { published: false }],
            ['the mediator cannot be asked', { published: new Error('down') }],
        ])('does not advertise zaps when %s', async (_, options) => {
            const { app } = setup(options as any);

            const response = await request(app).get('/.well-known/lnurlp/alice');

            expect(response.body.tag).toBe('payRequest');
            expect(response.body).not.toHaveProperty('allowsNostr');
            expect(response.body).not.toHaveProperty('nostrPubkey');
        });
    });

    it('commits a plain payment\'s invoice to the metadata the name serves', async () => {
        const { app, mediator } = setup();
        const fetchMock = invoiceEndpoint();

        const metadata = (await request(app).get('/.well-known/lnurlp/alice')).body.metadata;
        const response = await request(app).get('/api/lnurlp/alice/callback?amount=21000');

        expect(response.body.pr).toMatch(/^lnbc/);
        const url = new URL(fetchMock.mock.calls[0][0]);
        expect(url.origin + url.pathname).toBe('https://ln.test/invoice/did:cid:alice');
        expect(url.searchParams.get('amount')).toBe('21');
        expect(url.searchParams.get('description')).toBe(metadata);
        expect(mediator.invoice).not.toHaveBeenCalled();
    });

    it('asks this node\'s mediator for an invoice committed to the zap request exactly as sent, and watches its payment hash', async () => {
        const { app, recipient, watcher, mediator } = setup();
        const fetchMock = invoiceEndpoint();
        const sender = helpers.randomSigner();
        // Spacing that a re-serialization would change.
        const raw = JSON.stringify(helpers.zapRequest(sender, zapTags(recipient.pubkey)), null, 1);

        const response = await callback(app, raw);

        expect(response.body).toEqual({ pr: expect.stringMatching(/^lnbc/), routes: [] });
        expect(mediator.invoice).toHaveBeenCalledWith('did:cid:alice', 21, raw);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(watcher.has('1'.padStart(64, '0'))).toBe(true);
    });

    it('takes a zap\'s invoice from this node\'s mediator when the DID\'s endpoint points elsewhere', async () => {
        const { app, recipient, watcher, mediator } = setup({ endpoint: 'https://elsewhere.example/invoice/did:cid:alice' });
        const fetchMock = invoiceEndpoint();

        const response = await callback(app, JSON.stringify(helpers.zapRequest(helpers.randomSigner(), zapTags(recipient.pubkey))));

        expect(response.body.pr).toMatch(/^lnbc/);
        expect(mediator.invoice).toHaveBeenCalledTimes(1);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(watcher.size).toBe(1);
    });

    it.each([
        ['does not commit to the zap request', { commit: false }],
        ['comes with a payment hash other than its own', { answerHash: 'ff'.repeat(32) }],
    ])('refuses a zap whose invoice %s', async (_, options) => {
        const { app, recipient, watcher } = setup(options as any);

        const response = await callback(app, JSON.stringify(helpers.zapRequest(helpers.randomSigner(), zapTags(recipient.pubkey))));

        expect(response.body).toMatchObject({ status: 'ERROR' });
        expect(watcher.size).toBe(0);
    });

    it('watches the invoice\'s payment hash when the answer gives none', async () => {
        const { app, recipient, watcher } = setup({ answerHash: null });

        const response = await callback(app, JSON.stringify(helpers.zapRequest(helpers.randomSigner(), zapTags(recipient.pubkey))));

        expect(response.body.pr).toMatch(/^lnbc/);
        expect(watcher.has('1'.padStart(64, '0'))).toBe(true);
    });

    it('refuses a zap to a name that does not advertise zaps', async () => {
        for (const options of [{ zaps: false }, { nostr: undefined }, { published: false }]) {
            const { app, recipient, mediator } = setup(options as any);
            const fetchMock = invoiceEndpoint();

            const response = await callback(app, JSON.stringify(helpers.zapRequest(helpers.randomSigner(), zapTags(recipient.pubkey))));

            expect(response.body).toEqual({ status: 'ERROR', reason: 'This name does not accept zaps' });
            expect(fetchMock).not.toHaveBeenCalled();
            expect(mediator.invoice).not.toHaveBeenCalled();
        }
    });

    it('refuses zap requests that fail NIP-57 Appendix D', async () => {
        const { app, recipient, watcher, mediator } = setup();
        const sender = helpers.randomSigner();
        const p = recipient.pubkey;
        const good = helpers.zapRequest(sender, zapTags(p));
        const cases: [string, string, (number | string)?][] = [
            ['bad signature', JSON.stringify({ ...good, sig: (good.sig[0] === '0' ? '1' : '0') + good.sig.slice(1) })],
            ['wrong kind', JSON.stringify(sender.sign({ kind: 1, created_at: 1, content: '', tags: zapTags(p) }))],
            ['no p tag', JSON.stringify(helpers.zapRequest(sender, zapTags(p).filter((tag: string[]) => tag[0] !== 'p')))],
            ['two p tags', JSON.stringify(helpers.zapRequest(sender, [...zapTags(p), ['p', p]]))],
            ['wrong p tag', JSON.stringify(helpers.zapRequest(sender, zapTags(sender.pubkey)))],
            ['two e tags', JSON.stringify(helpers.zapRequest(sender, [...zapTags(p), ['e', 'ab'.repeat(32)], ['e', 'cd'.repeat(32)]]))],
            ['P tag not the receipt key', JSON.stringify(helpers.zapRequest(sender, [...zapTags(p), ['P', sender.pubkey]]))],
            ['amount mismatch', JSON.stringify(helpers.zapRequest(sender, zapTags(p, '22000')))],
            ['no relays tag', JSON.stringify(helpers.zapRequest(sender, zapTags(p).filter((tag: string[]) => tag[0] !== 'relays')))],
            ['non-whole-sat amount', JSON.stringify(helpers.zapRequest(sender, zapTags(p, '21500'))), 21500],
            ['too long', JSON.stringify(sender.sign({ kind: 9734, created_at: 1, content: 'x'.repeat(4096), tags: zapTags(p) }))],
            ['not JSON', '{'],
            ['amount not written as a whole number', JSON.stringify(helpers.zapRequest(sender, zapTags(p))), '21000.5'],
        ];

        for (const [label, nostr, amount] of cases) {
            const response = await callback(app, nostr, amount);
            expect([label, response.body.status]).toEqual([label, 'ERROR']);
        }
        const repeated = await request(app).get(`/api/lnurlp/alice/callback?amount=21000&nostr=${encodeURIComponent(JSON.stringify(good))}&nostr=x`);
        expect(repeated.body.status).toBe('ERROR');

        expect(mediator.invoice).not.toHaveBeenCalled();
        expect(watcher.size).toBe(0);
    });

    it('refuses a zap when too many are waiting for payment', async () => {
        const { app, recipient, watcher, mediator } = setup({ maxPending: 1 });
        const sender = helpers.randomSigner();

        const first = await callback(app, JSON.stringify(helpers.zapRequest(sender, zapTags(recipient.pubkey))));
        const second = await callback(app, JSON.stringify(helpers.zapRequest(sender, [...zapTags(recipient.pubkey), ['e', 'ab'.repeat(32)]])));

        expect(first.body.pr).toMatch(/^lnbc/);
        expect(second.body).toMatchObject({ status: 'ERROR' });
        expect(mediator.invoice).toHaveBeenCalledTimes(1);
        expect(watcher.size).toBe(1);
    });
});
