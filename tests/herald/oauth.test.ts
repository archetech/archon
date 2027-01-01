import { jest } from '@jest/globals';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import request from 'supertest';

import { DbJson } from '../../services/herald/server/src/db/json.ts';

// The module reads ARCHON_HERALD_JWT_KEY_PATH at evaluation time and defaults it
// to /app/server/data, so the env has to be set before the dynamic import below.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'herald-oauth-'));
process.env.ARCHON_HERALD_JWT_KEY_PATH = path.join(tmpDir, 'oauth-signing-key.json');
process.env.ARCHON_ADMIN_API_KEY = 'test-admin-key';
// The one client an operator can configure; Herald registers no other.
process.env.ARCHON_HERALD_OAUTH_CLIENT_ID = 'demo-client';
process.env.ARCHON_HERALD_OAUTH_CLIENT_SECRET = 'demo-secret';
process.env.ARCHON_HERALD_OAUTH_CLIENT_NAME = 'Demo Application';
process.env.ARCHON_HERALD_OAUTH_REDIRECT_URIS = 'http://localhost:3001/callback, http://localhost:4000/callback';
process.env.ARCHON_HERALD_DOMAIN = 'archon.test';
delete process.env.ARCHON_HERALD_SENDGRID_API_KEY;

const adminKey = 'test-admin-key';

// Registered clients are kept in a real JSON database, which a test can open
// again as Herald does after a restart.
const dbPath = path.join(tmpDir, 'db.json');
const store = new DbJson(dbPath);

let app: express.Express;
let logSpy: any;

// createOAuthRoutes registers onto a module-scope Router and can only be called
// once per module instance, so the dependencies are mutable holders that each
// test can point at — the factory reads them lazily on every request.
let keymasterImpl: Record<string, any> = {};
let memberImpl: (did: string) => any = (_did: string) => null;

beforeAll(async () => {
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const { createOAuthRoutes } = await import('../../services/herald/server/src/oauth/index.ts');

    const router = createOAuthRoutes(
        () => keymasterImpl,
        (did: string) => memberImpl(did),
        store,
    );

    app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: true }));
    app.use('/oauth', router);
});

beforeEach(() => {
    keymasterImpl = {};
    memberImpl = (_did: string) => null;
});

afterAll(() => {
    logSpy?.mockRestore();
    fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('OIDC discovery', () => {
    const saved = process.env.ARCHON_DRAWBRIDGE_PUBLIC_HOST;

    afterEach(() => {
        if (saved === undefined) delete process.env.ARCHON_DRAWBRIDGE_PUBLIC_HOST;
        else process.env.ARCHON_DRAWBRIDGE_PUBLIC_HOST = saved;
    });

    it('advertises endpoints under the configured public host', async () => {
        process.env.ARCHON_DRAWBRIDGE_PUBLIC_HOST = 'https://archon.test';

        const response = await request(app).get('/oauth/.well-known/openid-configuration');

        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({
            issuer: 'https://archon.test/names/oauth',
            authorization_endpoint: 'https://archon.test/names/oauth/authorize',
            token_endpoint: 'https://archon.test/names/oauth/token',
            userinfo_endpoint: 'https://archon.test/names/oauth/userinfo',
            jwks_uri: 'https://archon.test/names/oauth/.well-known/jwks.json',
            response_types_supported: ['code'],
            id_token_signing_alg_values_supported: ['ES256'],
        });
    });

    it('strips a trailing slash from the public host', async () => {
        process.env.ARCHON_DRAWBRIDGE_PUBLIC_HOST = 'https://archon.test/';

        const response = await request(app).get('/oauth/.well-known/openid-configuration');

        expect(response.body.issuer).toBe('https://archon.test/names/oauth');
    });

    it('falls back to a localhost host when none is configured', async () => {
        delete process.env.ARCHON_DRAWBRIDGE_PUBLIC_HOST;

        const response = await request(app).get('/oauth/.well-known/openid-configuration');

        expect(response.body.issuer).toMatch(/^http:\/\/localhost:\d+\/names\/oauth$/);
    });
});

describe('JWKS endpoint', () => {
    it('publishes an ES256 public key and never the private component', async () => {
        const response = await request(app).get('/oauth/.well-known/jwks.json');

        expect(response.status).toBe(200);
        expect(response.body.keys).toHaveLength(1);

        const [key] = response.body.keys;
        expect(key).toMatchObject({ kty: 'EC', crv: 'P-256', alg: 'ES256', use: 'sig' });
        expect(key.kid).toBeTruthy();
        expect(key.d).toBeUndefined();
    });

    it('persists the signing key so it survives a restart', async () => {
        await request(app).get('/oauth/.well-known/jwks.json');

        const keyFile = process.env.ARCHON_HERALD_JWT_KEY_PATH!;
        expect(fs.existsSync(keyFile)).toBe(true);

        const persisted = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
        expect(persisted.kid).toBeTruthy();
        expect(persisted.privateJwk).toBeTruthy();
    });

    it('returns a stable key across repeated requests', async () => {
        const first = await request(app).get('/oauth/.well-known/jwks.json');
        const second = await request(app).get('/oauth/.well-known/jwks.json');

        expect(first.body.keys[0].kid).toBe(second.body.keys[0].kid);
        expect(first.body.keys[0].x).toBe(second.body.keys[0].x);
    });
});

describe('token endpoint', () => {
    const basic = (id: string, secret: string) => {
        const encoded = Buffer.from(`${id}:${secret}`).toString('base64');
        return `Basic ${encoded}`;
    };

    it('rejects an unsupported grant type', async () => {
        const response = await request(app)
            .post('/oauth/token')
            .send({ grant_type: 'client_credentials', client_id: 'demo-client', client_secret: 'demo-secret' });

        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: 'unsupported_grant_type' });
    });

    it('rejects a Basic header with no colon separator', async () => {
        const response = await request(app)
            .post('/oauth/token')
            .set('Authorization', `Basic ${Buffer.from('no-separator').toString('base64')}`)
            .send({ grant_type: 'authorization_code', code: 'x' });

        expect(response.status).toBe(401);
        expect(response.body).toEqual({ error: 'invalid_client' });
    });

    it('rejects an unknown client or a wrong secret', async () => {
        const unknown = await request(app)
            .post('/oauth/token')
            .send({ grant_type: 'authorization_code', code: 'x', client_id: 'nope', client_secret: 'nope' });
        expect(unknown.status).toBe(401);
        expect(unknown.body).toEqual({ error: 'invalid_client' });

        const wrongSecret = await request(app)
            .post('/oauth/token')
            .send({ grant_type: 'authorization_code', code: 'x', client_id: 'demo-client', client_secret: 'wrong' });
        expect(wrongSecret.status).toBe(401);
    });

    it('accepts client credentials via the Basic header as well as the body', async () => {
        // Correct credentials get past client auth and fail at the code check instead.
        const response = await request(app)
            .post('/oauth/token')
            .set('Authorization', basic('demo-client', 'demo-secret'))
            .send({ grant_type: 'authorization_code', code: 'not-a-real-code' });

        expect(response.status).toBe(400);
        expect(response.body).toMatchObject({ error: 'invalid_grant' });
    });

    it('rejects an unknown authorization code', async () => {
        const response = await request(app)
            .post('/oauth/token')
            .send({
                grant_type: 'authorization_code',
                code: 'never-issued',
                client_id: 'demo-client',
                client_secret: 'demo-secret',
            });

        expect(response.status).toBe(400);
        expect(response.body).toMatchObject({
            error: 'invalid_grant',
            error_description: 'Invalid or expired code',
        });
    });
});

describe('authorize endpoint', () => {
    const validQuery = '?client_id=demo-client&redirect_uri=http://localhost:3001/callback&response_type=code';

    it('rejects requests missing required parameters', async () => {
        for (const query of [
            '?redirect_uri=http://localhost:3001/callback&response_type=code',
            '?client_id=demo-client&response_type=code',
            '?client_id=demo-client&redirect_uri=http://localhost:3001/callback&response_type=token',
        ]) {
            const response = await request(app).get(`/oauth/authorize${query}`);
            expect([query, response.status]).toEqual([query, 400]);
            expect(response.body.error).toBe('invalid_request');
        }
    });

    it('rejects an unknown client', async () => {
        const response = await request(app)
            .get('/oauth/authorize?client_id=nope&redirect_uri=http://localhost:3001/callback&response_type=code');

        expect(response.status).toBe(400);
        expect(response.body).toMatchObject({ error: 'invalid_client' });
    });

    it('rejects a redirect_uri the client did not register', async () => {
        const response = await request(app)
            .get('/oauth/authorize?client_id=demo-client&redirect_uri=https://evil.test/cb&response_type=code');

        expect(response.status).toBe(400);
        expect(response.body).toMatchObject({
            error: 'invalid_request',
            error_description: 'Invalid redirect_uri',
        });
    });

    it('returns the challenge as JSON when the client asks for it', async () => {
        keymasterImpl = { createChallenge: jest.fn<any>().mockResolvedValue('did:cid:challenge') };

        const response = await request(app)
            .get(`/oauth/authorize${validQuery}&scope=openid&state=xyz`)
            .set('Accept', 'application/json');

        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({
            challenge: 'did:cid:challenge',
            client_name: 'Demo Application',
            scope: 'openid',
        });
        expect(response.body.challengeURL).toContain('challenge=did:cid:challenge');
        // The challenge is gossiped, so it carries none of the client's parameters.
        const [contents, options] = keymasterImpl.createChallenge.mock.calls[0];
        expect(Object.keys(contents)).toEqual(['callback']);
        expect(JSON.stringify(contents)).not.toContain('xyz');
        expect(Date.parse(options.validUntil) - Date.now()).toBeLessThanOrEqual(10 * 60 * 1000);
        // Herald creates the challenge as itself, whatever identity is current.
        expect(options.controller).toBe(process.env.ARCHON_HERALD_NAME || 'herald');
    });

    it('refuses a state longer than 1024 characters without creating a challenge', async () => {
        keymasterImpl = { createChallenge: jest.fn<any>().mockResolvedValue('did:cid:challenge') };

        const response = await request(app)
            .get(`/oauth/authorize${validQuery}&state=${'s'.repeat(1025)}`)
            .set('Accept', 'application/json');

        expect(response.status).toBe(400);
        expect(response.body.error).toBe('invalid_request');
        expect(keymasterImpl.createChallenge).not.toHaveBeenCalled();
    });

    it('refuses a repeated state parameter', async () => {
        keymasterImpl = { createChallenge: jest.fn<any>().mockResolvedValue('did:cid:challenge') };

        const response = await request(app)
            .get(`/oauth/authorize${validQuery}&state=a&state=b`)
            .set('Accept', 'application/json');

        expect(response.status).toBe(400);
        expect(keymasterImpl.createChallenge).not.toHaveBeenCalled();
    });

    it('serves an HTML consent page by default', async () => {
        keymasterImpl = { createChallenge: jest.fn<any>().mockResolvedValue('did:cid:challenge-html') };

        const response = await request(app).get(`/oauth/authorize${validQuery}`);

        expect(response.status).toBe(200);
        expect(response.text).toContain('<!DOCTYPE html>');
        // The QR code is drawn on the server; the page loads no third-party script.
        expect(response.text).toContain('<svg');
        expect(response.text).not.toMatch(/<script[^>]*\ssrc=/);
        // Relative to the page, so it also works under Drawbridge's /names mount.
        expect(response.text).toContain(`fetch("poll" + '?challenge='`);
        expect(response.text).not.toContain("fetch('/oauth/poll");
    });

    it('polls from one level up when the consent page has a trailing slash', async () => {
        keymasterImpl = { createChallenge: jest.fn<any>().mockResolvedValue('did:cid:challenge-slash') };

        const response = await request(app).get(`/oauth/authorize/${validQuery}`);

        expect(response.status).toBe(200);
        expect(response.text).toContain(`fetch("../poll" + '?challenge='`);
    });

    it('follows the redirect only to an http or https address', async () => {
        keymasterImpl = { createChallenge: jest.fn<any>().mockResolvedValue('did:cid:challenge-scheme') };

        const response = await request(app).get(`/oauth/authorize${validQuery}`);

        expect(response.text).toContain("target.protocol === 'http:' || target.protocol === 'https:'");
    });

    it('escapes the client name on the consent page', async () => {
        keymasterImpl = { createChallenge: jest.fn<any>().mockResolvedValue('did:cid:challenge-escape') };
        const registered = await request(app)
            .post('/oauth/clients')
            .set('X-Archon-Admin-Key', adminKey)
            .send({ name: '<img src=x onerror=alert(1)>', redirect_uris: ['https://app.test/cb'] });
        expect(registered.status).toBe(200);

        const response = await request(app).get(
            `/oauth/authorize?client_id=${registered.body.client_id}&redirect_uri=https://app.test/cb&response_type=code`,
        );

        expect(response.status).toBe(200);
        expect(response.text).toContain('<strong>&lt;img src=x onerror=alert(1)&gt;</strong>');
        expect(response.text).not.toContain('<img src=x');
    });

    it('reports a challenge-creation failure as a server error', async () => {
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        keymasterImpl = { createChallenge: jest.fn<any>().mockRejectedValue(new Error('keymaster down')) };

        try {
            const response = await request(app).get(`${'/oauth/authorize'}${validQuery}`);
            expect(response.status).toBe(500);
        } finally {
            errorSpy.mockRestore();
        }
    });
});

describe('callback endpoint', () => {
    let errorSpy: any;

    beforeEach(() => {
        errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        errorSpy.mockRestore();
    });

    it('requires a response body', async () => {
        const response = await request(app).post('/oauth/callback').send({});

        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: 'missing_response' });
    });

    it('rejects a response that does not verify', async () => {
        keymasterImpl = { verifyResponse: jest.fn<any>().mockResolvedValue({ match: false }) };

        const response = await request(app).post('/oauth/callback').send({ response: 'did:cid:response' });

        expect(response.status).toBe(401);
        expect(response.body).toEqual({ error: 'invalid_response' });
    });

    it('rejects a challenge that was never issued', async () => {
        keymasterImpl = {
            verifyResponse: jest.fn<any>().mockResolvedValue({
                match: true,
                challenge: 'did:cid:never-issued',
                responder: 'did:cid:user',
            }),
        };

        const response = await request(app).post('/oauth/callback').send({ response: 'did:cid:response' });

        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: 'unknown_challenge' });
    });

    it('reports a verification failure as a server error', async () => {
        keymasterImpl = { verifyResponse: jest.fn<any>().mockRejectedValue(new Error('verify blew up')) };

        const response = await request(app).post('/oauth/callback').send({ response: 'did:cid:response' });

        expect(response.status).toBe(500);
        expect(response.body).toMatchObject({ error: 'server_error' });
    });
});

describe('registered clients', () => {
    async function freshRouter(env: Record<string, string | undefined>) {
        const saved = { ...process.env };
        for (const [key, value] of Object.entries(env)) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
        jest.resetModules();
        const { createOAuthRoutes } = await import('../../services/herald/server/src/oauth/index.ts');
        process.env = saved;
        const fresh = express();
        fresh.use('/oauth', createOAuthRoutes(() => ({ createChallenge: async () => 'did:cid:c' }), () => null, store));
        return fresh;
    }

    const authorize = (target: express.Express, clientId: string) => request(target)
        .get(`/oauth/authorize?client_id=${clientId}&redirect_uri=http://localhost:3001/callback&response_type=code`)
        .set('Accept', 'application/json');

    it.each(['demo-client', 'grafana-dashboard'])('knows no built-in client %s', async clientId => {
        const fresh = await freshRouter({
            ARCHON_HERALD_OAUTH_CLIENT_ID: undefined,
            ARCHON_HERALD_OAUTH_CLIENT_SECRET: undefined,
            ARCHON_HERALD_OAUTH_REDIRECT_URIS: undefined,
        });
        const response = await authorize(fresh, clientId);
        expect(response.status).toBe(400);
        expect(response.body.error).toBe('invalid_client');
    });

    it('registers the configured client only when its secret is set', async () => {
        const fresh = await freshRouter({ ARCHON_HERALD_OAUTH_CLIENT_SECRET: undefined });
        expect((await authorize(fresh, 'demo-client')).body.error).toBe('invalid_client');
        keymasterImpl = { createChallenge: async () => 'did:cid:c' };
        expect((await authorize(app, 'demo-client')).status).toBe(200);
    });
});

describe('a members-only client', () => {
    let membersApp: express.Express;

    beforeAll(async () => {
        const saved = { ...process.env };
        process.env.ARCHON_HERALD_OAUTH_CLIENT_ID = 'dashboard';
        process.env.ARCHON_HERALD_OAUTH_REDIRECT_URIS = 'http://localhost:4180/oauth2/callback';
        process.env.ARCHON_HERALD_OAUTH_MEMBERS_ONLY = 'true';
        jest.resetModules();
        const { createOAuthRoutes } = await import('../../services/herald/server/src/oauth/index.ts');
        process.env = saved;
        membersApp = express();
        membersApp.use(express.json());
        membersApp.use('/oauth', createOAuthRoutes(() => keymasterImpl, (did: string) => memberImpl(did), store));
    });

    async function authorizeThenCallback(member: any) {
        keymasterImpl = { createChallenge: jest.fn<any>().mockResolvedValue('did:cid:grafana-challenge') };
        await request(membersApp)
            .get('/oauth/authorize?client_id=dashboard&redirect_uri=http://localhost:4180/oauth2/callback&response_type=code')
            .set('Accept', 'application/json');

        keymasterImpl = {
            verifyResponse: jest.fn<any>().mockResolvedValue({
                match: true,
                challenge: 'did:cid:grafana-challenge',
                responder: 'did:cid:user',
            }),
        };
        memberImpl = (_did: string) => member;

        return request(membersApp).post('/oauth/callback').send({ response: 'did:cid:response' });
    }

    it('denies a non-member', async () => {
        const response = await authorizeThenCallback(null);

        expect(response.status).toBe(403);
        expect(response.body).toMatchObject({ error: 'access_denied' });
    });

    it('denies a member without a credential', async () => {
        const response = await authorizeThenCallback({ name: 'Alice' });

        expect(response.status).toBe(403);
    });

    it('admits a member holding a credential', async () => {
        const response = await authorizeThenCallback({ name: 'Alice', credentialDid: 'did:cid:cred' });

        expect(response.status).toBe(200);
        expect(response.body.success).toBe(true);
    });
});

describe('unfinished authorizations', () => {
    const query = '?client_id=demo-client&redirect_uri=http://localhost:3001/callback&response_type=code';

    function answer(challenge: string) {
        keymasterImpl = {
            verifyResponse: jest.fn<any>().mockResolvedValue({ match: true, challenge, responder: 'did:cid:someone' }),
        };
        return request(app).post('/oauth/callback').send({ response: 'did:cid:response' });
    }

    it('expire ten minutes after they start', async () => {
        const now = Date.now();
        const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
        try {
            keymasterImpl = { createChallenge: jest.fn<any>().mockResolvedValue('did:cid:late') };
            await request(app).get(`/oauth/authorize${query}`).set('Accept', 'application/json').expect(200);

            clock.mockReturnValue(now + 10 * 60 * 1000 + 1);
            const late = await answer('did:cid:late');
            expect(late.status).toBe(400);
            expect(late.body.error).toBe('unknown_challenge');
        } finally {
            clock.mockRestore();
        }
    });

    it('can still be completed within ten minutes', async () => {
        const now = Date.now();
        const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
        try {
            keymasterImpl = { createChallenge: jest.fn<any>().mockResolvedValue('did:cid:in-time') };
            await request(app).get(`/oauth/authorize${query}`).set('Accept', 'application/json').expect(200);

            clock.mockReturnValue(now + 10 * 60 * 1000);
            expect((await answer('did:cid:in-time')).status).toBe(200);
        } finally {
            clock.mockRestore();
        }
    });

    it('send the state back encoded, so it cannot add to the query', async () => {
        const state = 'a&code=forged#frag ment';
        keymasterImpl = { createChallenge: jest.fn<any>().mockResolvedValue('did:cid:encoded') };
        await request(app)
            .get(`/oauth/authorize${query}&state=${encodeURIComponent(state)}`)
            .set('Accept', 'application/json')
            .expect(200);

        const callback = await answer('did:cid:encoded');
        expect(callback.status).toBe(200);
        const redirect = new URL(callback.body.redirect);
        expect(redirect.searchParams.getAll('code')).toHaveLength(1);
        expect(redirect.searchParams.get('code')).toMatch(/^[0-9a-f]{64}$/);
        expect(redirect.searchParams.get('state')).toBe(state);
        expect(redirect.hash).toBe('');
    });

    it('send an empty state back when the client sent one', async () => {
        keymasterImpl = { createChallenge: jest.fn<any>().mockResolvedValue('did:cid:empty-state') };
        await request(app).get(`/oauth/authorize${query}&state=`).set('Accept', 'application/json').expect(200);

        const callback = await answer('did:cid:empty-state');
        expect(new URL(callback.body.redirect).searchParams.get('state')).toBe('');
    });

    it('send no state back when the client sent none', async () => {
        keymasterImpl = { createChallenge: jest.fn<any>().mockResolvedValue('did:cid:stateless') };
        await request(app).get(`/oauth/authorize${query}`).set('Accept', 'application/json').expect(200);

        const callback = await answer('did:cid:stateless');
        expect(new URL(callback.body.redirect).searchParams.has('state')).toBe(false);
    });
});

describe('full authorization code flow', () => {
    afterEach(() => {
        delete process.env.ARCHON_HERALD_SENDGRID_API_KEY;
    });

    it('runs authorize -> callback -> poll -> token -> userinfo', async () => {
        // With the email bridge on, Herald delivers mail for <name>@<domain>.
        process.env.ARCHON_HERALD_SENDGRID_API_KEY = 'sendgrid-key';
        const challenge = 'did:cid:flow-challenge';
        const userDid = 'did:cid:flowuser';

        // 1. Authorize — mints a challenge and records the pending authorization.
        keymasterImpl = { createChallenge: jest.fn<any>().mockResolvedValue(challenge) };
        const authorize = await request(app)
            .get('/oauth/authorize?client_id=demo-client&redirect_uri=http://localhost:3001/callback&response_type=code&state=st8&scope=openid%20profile')
            .set('Accept', 'application/json');
        expect(authorize.status).toBe(200);

        // 2. Callback — the wallet's verified response yields an authorization code.
        keymasterImpl = {
            verifyResponse: jest.fn<any>().mockResolvedValue({
                match: true,
                challenge,
                responder: userDid,
            }),
        };
        memberImpl = (_did: string) => ({ name: 'Flow User', handle: 'flow', avatar: 'https://img.test/a.png' });

        const callback = await request(app).post('/oauth/callback').send({ response: 'did:cid:response' });
        expect(callback.status).toBe(200);
        expect(callback.body.redirect).toContain('state=st8');

        const code = new URL(callback.body.redirect).searchParams.get('code')!;
        expect(code).toMatch(/^[0-9a-f]{64}$/);

        // 3. Poll — returns the stored redirect once, then goes back to pending.
        const polled = await request(app).get(`/oauth/poll?challenge=${challenge}`);
        expect(polled.body.redirect).toBe(callback.body.redirect);
        const polledAgain = await request(app).get(`/oauth/poll?challenge=${challenge}`);
        expect(polledAgain.body).toEqual({ pending: true });

        // 4. Token — exchanges the code for an access token and a signed id_token.
        const token = await request(app).post('/oauth/token').send({
            grant_type: 'authorization_code',
            code,
            redirect_uri: 'http://localhost:3001/callback',
            client_id: 'demo-client',
            client_secret: 'demo-secret',
        });
        expect(token.status).toBe(200);
        expect(token.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600 });

        const [header, payload] = token.body.id_token
            .split('.')
            .slice(0, 2)
            .map((part: string) => JSON.parse(Buffer.from(part, 'base64url').toString()));
        expect(header).toMatchObject({ alg: 'ES256', typ: 'JWT' });
        expect(payload).toMatchObject({
            sub: userDid,
            aud: 'demo-client',
            name: 'Flow User',
            preferred_username: 'flow',
            email: 'flow@archon.test',
            email_verified: true,
            did: userDid,
        });

        // 5. The code is single-use.
        const replay = await request(app).post('/oauth/token').send({
            grant_type: 'authorization_code',
            code,
            redirect_uri: 'http://localhost:3001/callback',
            client_id: 'demo-client',
            client_secret: 'demo-secret',
        });
        expect(replay.status).toBe(400);
        expect(replay.body).toMatchObject({ error: 'invalid_grant' });

        // 6. Userinfo — the access token resolves to the same subject.
        const userinfo = await request(app)
            .get('/oauth/userinfo')
            .set('Authorization', `Bearer ${token.body.access_token}`);
        expect(userinfo.status).toBe(200);
        expect(userinfo.body).toMatchObject({
            sub: userDid,
            name: 'Flow User',
            preferred_username: 'flow',
            email: 'flow@archon.test',
            email_verified: true,
        });
    });

    it('rejects a code issued to a different redirect_uri', async () => {
        const challenge = 'did:cid:mismatch-challenge';
        keymasterImpl = { createChallenge: jest.fn<any>().mockResolvedValue(challenge) };
        await request(app)
            .get('/oauth/authorize?client_id=demo-client&redirect_uri=http://localhost:3001/callback&response_type=code')
            .set('Accept', 'application/json');

        keymasterImpl = {
            verifyResponse: jest.fn<any>().mockResolvedValue({
                match: true, challenge, responder: 'did:cid:user',
            }),
        };
        const callback = await request(app).post('/oauth/callback').send({ response: 'did:cid:response' });
        const code = new URL(callback.body.redirect).searchParams.get('code')!;

        const token = await request(app).post('/oauth/token').send({
            grant_type: 'authorization_code',
            code,
            redirect_uri: 'http://localhost:4000/callback',
            client_id: 'demo-client',
            client_secret: 'demo-secret',
        });

        expect(token.status).toBe(400);
        expect(token.body).toMatchObject({
            error: 'invalid_grant',
            error_description: 'Code was issued to different client/redirect',
        });
    });

    // Signs a user in through the configured client and returns the id_token's
    // claims and the userinfo answer.
    async function signIn(userDid: string, member: any) {
        const challenge = `did:cid:${crypto.randomUUID()}`;
        keymasterImpl = { createChallenge: jest.fn<any>().mockResolvedValue(challenge) };
        await request(app)
            .get('/oauth/authorize?client_id=demo-client&redirect_uri=http://localhost:3001/callback&response_type=code')
            .set('Accept', 'application/json');
        keymasterImpl = {
            verifyResponse: jest.fn<any>().mockResolvedValue({ match: true, challenge, responder: userDid }),
        };
        memberImpl = (_did: string) => member;
        const callback = await request(app).post('/oauth/callback').send({ response: 'did:cid:response' });
        const code = new URL(callback.body.redirect).searchParams.get('code')!;
        const token = await request(app).post('/oauth/token').send({
            grant_type: 'authorization_code',
            code,
            redirect_uri: 'http://localhost:3001/callback',
            client_id: 'demo-client',
            client_secret: 'demo-secret',
        });
        const claims = JSON.parse(Buffer.from(token.body.id_token.split('.')[1], 'base64url').toString());
        const userinfo = await request(app)
            .get('/oauth/userinfo')
            .set('Authorization', `Bearer ${token.body.access_token}`);
        return { claims, userinfo: userinfo.body };
    }

    it('states no email address for a user without a Herald name', async () => {
        process.env.ARCHON_HERALD_SENDGRID_API_KEY = 'sendgrid-key';
        const userDid = 'did:cid:abcdefghijklmnopqrstuvwxyz';
        const { claims, userinfo } = await signIn(userDid, null);

        expect(userinfo.sub).toBe(userDid);
        expect(userinfo.name).toBe(userDid);
        for (const answer of [claims, userinfo]) {
            expect(answer).not.toHaveProperty('email');
            expect(answer).not.toHaveProperty('email_verified');
        }
    });

    it('states no email address while the email bridge is off', async () => {
        const { claims, userinfo } = await signIn('did:cid:named', { name: 'Named', handle: 'named' });

        expect(claims.preferred_username).toBe('named');
        for (const answer of [claims, userinfo]) {
            expect(answer).not.toHaveProperty('email');
            expect(answer).not.toHaveProperty('email_verified');
        }
    });
});

describe('userinfo endpoint', () => {
    it('requires a Bearer token', async () => {
        await expect(request(app).get('/oauth/userinfo')).resolves.toMatchObject({ status: 401 });
        await expect(
            request(app).get('/oauth/userinfo').set('Authorization', 'Basic abc'),
        ).resolves.toMatchObject({ status: 401 });
    });

    it('rejects an unknown token', async () => {
        const response = await request(app)
            .get('/oauth/userinfo')
            .set('Authorization', 'Bearer not-a-real-token');

        expect(response.status).toBe(401);
        expect(response.body).toEqual({ error: 'invalid_token' });
    });
});

describe('poll endpoint', () => {
    it('reports pending when no redirect has been recorded', async () => {
        const response = await request(app).get('/oauth/poll?challenge=did:cid:unknown');

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ pending: true });
    });
});

describe('client registration', () => {
    it('requires the admin key', async () => {
        const response = await request(app)
            .post('/oauth/clients')
            .send({ name: 'App', redirect_uris: ['https://app.test/cb'] });

        expect(response.status).toBe(401);
    });

    it('rejects a wrong admin key', async () => {
        const response = await request(app)
            .post('/oauth/clients')
            .set('X-Archon-Admin-Key', 'wrong')
            .send({ name: 'App', redirect_uris: ['https://app.test/cb'] });

        expect(response.status).toBe(401);
    });

    it('rejects a redirect URI that is not an http or https address', async () => {
        for (const redirect_uris of [[['javascript', 'alert(1)'].join(':')], ['data:text/html,x'], ['not a url'], [], 'https://app.test/cb', [42]]) {
            const response = await request(app)
                .post('/oauth/clients')
                .set('X-Archon-Admin-Key', adminKey)
                .send({ name: 'App', redirect_uris });

            expect(response.status).toBe(400);
            expect(response.body).toEqual({ error: 'redirect_uris must be a non-empty list of http or https URLs' });
        }
    });

    it('registers a members-only client, and refuses members_only that is not a boolean', async () => {
        const members = await request(app)
            .post('/oauth/clients')
            .set('X-Archon-Admin-Key', adminKey)
            .send({ name: 'App', redirect_uris: ['https://app.test/cb'], members_only: true });
        expect(members.status).toBe(200);
        expect(members.body.members_only).toBe(true);

        const bad = await request(app)
            .post('/oauth/clients')
            .set('X-Archon-Admin-Key', adminKey)
            .send({ name: 'App', redirect_uris: ['https://app.test/cb'], members_only: 'yes' });
        expect(bad.status).toBe(400);
        expect(bad.body).toEqual({ error: 'members_only must be true or false' });
    });

    it('issues credentials for a new client when authorized', async () => {
        const response = await request(app)
            .post('/oauth/clients')
            .set('X-Archon-Admin-Key', adminKey)
            .send({ name: 'App', redirect_uris: ['https://app.test/cb'] });

        expect(response.status).toBe(200);
        expect(response.body.client_id).toMatch(/^[0-9a-f]{32}$/);
        expect(response.body.client_secret).toMatch(/^[0-9a-f]{64}$/);
        expect(response.body).toMatchObject({ name: 'App', redirect_uris: ['https://app.test/cb'], members_only: false });
    });

    it('accepts a token request from a freshly registered client', async () => {
        const registered = await request(app)
            .post('/oauth/clients')
            .set('X-Archon-Admin-Key', adminKey)
            .send({ name: 'Another', redirect_uris: ['https://other.test/cb'] });

        const response = await request(app)
            .post('/oauth/token')
            .send({
                grant_type: 'authorization_code',
                code: 'no-such-code',
                client_id: registered.body.client_id,
                client_secret: registered.body.client_secret,
            });

        // Past client auth (would be 401 otherwise), failing on the code instead.
        expect(response.status).toBe(400);
        expect(response.body).toMatchObject({ error: 'invalid_grant' });
    });

    it('keeps only a hash of the secret, and refuses a wrong secret', async () => {
        const registered = await request(app)
            .post('/oauth/clients')
            .set('X-Archon-Admin-Key', adminKey)
            .send({ name: 'Hashed', redirect_uris: ['https://hashed.test/cb'] });

        const stored = await store.getOAuthClient(registered.body.client_id);
        expect(stored).toMatchObject({ client_id: registered.body.client_id, name: 'Hashed', members_only: false });
        expect(stored!.secret_hash).toBe(crypto.createHash('sha256').update(registered.body.client_secret).digest('hex'));
        expect(fs.readFileSync(dbPath, 'utf8')).not.toContain(registered.body.client_secret);

        const response = await request(app)
            .post('/oauth/token')
            .send({
                grant_type: 'authorization_code',
                code: 'no-such-code',
                client_id: registered.body.client_id,
                client_secret: 'f'.repeat(64),
            });
        expect(response.status).toBe(401);
        expect(response.body).toEqual({ error: 'invalid_client' });
    });

    it('lists the clients without their secrets, the configured one first', async () => {
        const registered = await request(app)
            .post('/oauth/clients')
            .set('X-Archon-Admin-Key', adminKey)
            .send({ name: 'Listed', redirect_uris: ['https://listed.test/cb'], members_only: true });

        expect((await request(app).get('/oauth/clients')).status).toBe(401);
        const response = await request(app).get('/oauth/clients').set('X-Archon-Admin-Key', adminKey);
        expect(response.status).toBe(200);
        expect(response.body.clients[0]).toEqual({
            client_id: 'demo-client',
            name: 'Demo Application',
            redirect_uris: ['http://localhost:3001/callback', 'http://localhost:4000/callback'],
            members_only: false,
            configured: true,
        });
        expect(response.body.clients).toContainEqual({
            client_id: registered.body.client_id,
            name: 'Listed',
            redirect_uris: ['https://listed.test/cb'],
            members_only: true,
            created_at: expect.any(String),
        });
        expect(JSON.stringify(response.body)).not.toMatch(/secret/);
    });

    it('removes a registered client, and not the configured one', async () => {
        const registered = await request(app)
            .post('/oauth/clients')
            .set('X-Archon-Admin-Key', adminKey)
            .send({ name: 'Removed', redirect_uris: ['https://removed.test/cb'] });
        const id = registered.body.client_id;

        expect((await request(app).delete(`/oauth/clients/${id}`)).status).toBe(401);
        const removed = await request(app).delete(`/oauth/clients/${id}`).set('X-Archon-Admin-Key', adminKey);
        expect(removed.status).toBe(200);
        expect(removed.body).toEqual({ ok: true });
        expect(await store.getOAuthClient(id)).toBeNull();

        const again = await request(app).delete(`/oauth/clients/${id}`).set('X-Archon-Admin-Key', adminKey);
        expect(again.status).toBe(404);

        const authorize = await request(app)
            .get(`/oauth/authorize?client_id=${id}&redirect_uri=https://removed.test/cb&response_type=code`)
            .set('Accept', 'application/json');
        expect(authorize.status).toBe(400);
        expect(authorize.body.error).toBe('invalid_client');

        const configured = await request(app).delete('/oauth/clients/demo-client').set('X-Archon-Admin-Key', adminKey);
        expect(configured.status).toBe(409);
    });

    it('gives no code when the client was removed after the authorization started', async () => {
        const registered = await request(app)
            .post('/oauth/clients')
            .set('X-Archon-Admin-Key', adminKey)
            .send({ name: 'Gone', redirect_uris: ['https://gone.test/cb'] });
        keymasterImpl = {
            createChallenge: jest.fn<any>().mockResolvedValue('did:cid:gone-challenge'),
            verifyResponse: jest.fn<any>().mockResolvedValue({ match: true, challenge: 'did:cid:gone-challenge', responder: 'did:cid:alice' }),
        };
        await request(app)
            .get(`/oauth/authorize?client_id=${registered.body.client_id}&redirect_uri=https://gone.test/cb&response_type=code`)
            .set('Accept', 'application/json')
            .expect(200);
        await request(app).delete(`/oauth/clients/${registered.body.client_id}`).set('X-Archon-Admin-Key', adminKey).expect(200);

        const callback = await request(app).post('/oauth/callback').send({ response: 'did:cid:gone-response' });
        expect(callback.status).toBe(400);
        expect(callback.body).toEqual({ error: 'invalid_client' });
    });

    it('knows a registered client after a restart with the same database', async () => {
        const registered = await request(app)
            .post('/oauth/clients')
            .set('X-Archon-Admin-Key', adminKey)
            .send({ name: 'Survivor', redirect_uris: ['https://survivor.test/cb'] });

        jest.resetModules();
        const { createOAuthRoutes } = await import('../../services/herald/server/src/oauth/index.ts');
        const { DbJson: ReopenedDb } = await import('../../services/herald/server/src/db/json.ts');
        const restarted = express();
        restarted.use(express.json());
        restarted.use('/oauth', createOAuthRoutes(
            () => ({ createChallenge: async () => 'did:cid:restart-challenge' }),
            () => null,
            new ReopenedDb(dbPath),
        ));

        const authorize = await request(restarted)
            .get(`/oauth/authorize?client_id=${registered.body.client_id}&redirect_uri=https://survivor.test/cb&response_type=code`)
            .set('Accept', 'application/json');
        expect(authorize.status).toBe(200);

        const token = await request(restarted)
            .post('/oauth/token')
            .send({
                grant_type: 'authorization_code',
                code: 'no-such-code',
                client_id: registered.body.client_id,
                client_secret: registered.body.client_secret,
            });
        expect(token.status).toBe(400);
        expect(token.body).toMatchObject({ error: 'invalid_grant' });
    });
});

describe('PKCE', () => {
    const redirect = 'http://localhost:3001/callback';
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    // RFC 7636 appendix B: BASE64URL(SHA256(verifier)).
    const challengeFor = (v: string) => crypto.createHash('sha256').update(v).digest('base64url');

    async function issueCode(query = '') {
        const challengeDid = `did:cid:pkce-${Math.random().toString(36).slice(2)}`;
        keymasterImpl = { createChallenge: jest.fn<any>().mockResolvedValue(challengeDid) };
        const authorize = await request(app)
            .get(`/oauth/authorize?client_id=demo-client&redirect_uri=${redirect}&response_type=code${query}`)
            .set('Accept', 'application/json');
        expect(authorize.status).toBe(200);
        keymasterImpl = {
            verifyResponse: jest.fn<any>().mockResolvedValue({ match: true, challenge: challengeDid, responder: 'did:cid:pkceuser' }),
        };
        const callback = await request(app).post('/oauth/callback').send({ response: 'did:cid:response' });
        return new URL(callback.body.redirect).searchParams.get('code')!;
    }

    function exchange(code: string, extra: Record<string, string> = {}) {
        return request(app).post('/oauth/token').send({
            grant_type: 'authorization_code', code, redirect_uri: redirect,
            client_id: 'demo-client', client_secret: 'demo-secret', ...extra,
        });
    }

    it('matches the RFC 7636 S256 example', () => {
        expect(challengeFor(verifier)).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    });

    it('advertises S256 in the discovery document', async () => {
        const discovery = await request(app).get('/oauth/.well-known/openid-configuration');
        expect(discovery.body.code_challenge_methods_supported).toEqual(['S256']);
    });

    it('issues tokens for the verifier that matches the challenge', async () => {
        const code = await issueCode(`&code_challenge=${challengeFor(verifier)}&code_challenge_method=S256`);
        const token = await exchange(code, { code_verifier: verifier });
        expect(token.status).toBe(200);
        expect(token.body.id_token).toBeDefined();
    });

    it('rejects a code whose challenge is answered by the wrong verifier, and burns the code', async () => {
        const code = await issueCode(`&code_challenge=${challengeFor(verifier)}&code_challenge_method=S256`);
        const wrong = await exchange(code, { code_verifier: 'x'.repeat(43) });
        expect(wrong.status).toBe(400);
        expect(wrong.body).toMatchObject({ error: 'invalid_grant' });

        const retry = await exchange(code, { code_verifier: verifier });
        expect(retry.status).toBe(400);
        expect(retry.body).toMatchObject({ error: 'invalid_grant' });
    });

    it('rejects a code issued with a challenge when no verifier is sent', async () => {
        const code = await issueCode(`&code_challenge=${challengeFor(verifier)}&code_challenge_method=S256`);
        const token = await exchange(code);
        expect(token.status).toBe(400);
        expect(token.body).toMatchObject({ error: 'invalid_grant' });
    });

    it('rejects a verifier for a code issued without a challenge', async () => {
        // A verifier the server never asked for means the challenge was stripped
        // in transit (RFC 9700 §2.1.1); honouring it would hide the downgrade.
        const code = await issueCode();
        const token = await exchange(code, { code_verifier: verifier });
        expect(token.status).toBe(400);
        expect(token.body).toMatchObject({ error: 'invalid_grant' });
    });

    it('still serves clients that do not use PKCE', async () => {
        const token = await exchange(await issueCode());
        expect(token.status).toBe(200);
    });

    it.each([
        ['a plain challenge', `&code_challenge=${verifier}&code_challenge_method=plain`],
        ['a challenge without a method', `&code_challenge=${challengeFor(verifier)}`],
        ['a method without a challenge', '&code_challenge_method=S256'],
        ['a malformed challenge', '&code_challenge=short&code_challenge_method=S256'],
    ])('rejects an authorization request with %s', async (_label, query) => {
        keymasterImpl = { createChallenge: jest.fn<any>().mockResolvedValue('did:cid:unused') };
        const authorize = await request(app)
            .get(`/oauth/authorize?client_id=demo-client&redirect_uri=${redirect}&response_type=code${query}`)
            .set('Accept', 'application/json');
        expect(authorize.status).toBe(400);
        expect(authorize.body).toMatchObject({ error: 'invalid_request' });
        expect(keymasterImpl.createChallenge).not.toHaveBeenCalled();
    });
});
