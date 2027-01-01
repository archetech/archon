import { readFileSync } from 'fs';
import { jest } from '@jest/globals';
import express from 'express';
import KeymasterClient from '@didcid/clients/keymaster';
import request from 'supertest';
import { InvalidParameterError, LightningNotConfiguredError, LightningStateError, MemeplexUnavailableError, UnknownIDError } from '@didcid/common/errors';

import { createAddressRouter } from '../../services/keymaster/server/src/keymaster-address-router.ts';
import { createAgentRouter } from '../../services/keymaster/server/src/keymaster-agent-router.ts';
import { createAssetRouter } from '../../services/keymaster/server/src/keymaster-asset-router.ts';
import { createCashuRouter } from '../../services/keymaster/server/src/keymaster-cashu-router.ts';
import { createChallengeRouter } from '../../services/keymaster/server/src/keymaster-challenge-router.ts';
import { createCoreRouter } from '../../services/keymaster/server/src/keymaster-core-router.ts';
import { createCredentialRouter } from '../../services/keymaster/server/src/keymaster-credential-router.ts';
import { createDidCommRouter } from '../../services/keymaster/server/src/keymaster-didcomm-router.ts';
import { createDmailRouter } from '../../services/keymaster/server/src/keymaster-dmail-router.ts';
import { createFileRouter } from '../../services/keymaster/server/src/keymaster-file-router.ts';
import { createGroupRouter } from '../../services/keymaster/server/src/keymaster-group-router.ts';
import { createIdentityRouter } from '../../services/keymaster/server/src/keymaster-identity-router.ts';
import { createImageRouter } from '../../services/keymaster/server/src/keymaster-image-router.ts';
import { createKeyRouter } from '../../services/keymaster/server/src/keymaster-key-router.ts';
import { createLightningRouter } from '../../services/keymaster/server/src/keymaster-lightning-router.ts';
import { createMemeplexRouter } from '../../services/keymaster/server/src/keymaster-memeplex-router.ts';
import { createNostrRouter } from '../../services/keymaster/server/src/keymaster-nostr-router.ts';
import { createNoticeRouter } from '../../services/keymaster/server/src/keymaster-notice-router.ts';
import { createPollRouter } from '../../services/keymaster/server/src/keymaster-poll-router.ts';
import { createPublicRouter } from '../../services/keymaster/server/src/keymaster-public-router.ts';
import { createResponseRouter } from '../../services/keymaster/server/src/keymaster-response-router.ts';
import { createSchemaRouter } from '../../services/keymaster/server/src/keymaster-schema-router.ts';
import { createSchemaTemplateRouter } from '../../services/keymaster/server/src/keymaster-schema-template-router.ts';
import { createVaultRouter } from '../../services/keymaster/server/src/keymaster-vault-router.ts';
import { isMemeplexObjectWrite, jsonBodyParser, memeplexLimit, sizeOf, walletBodyParser } from '../../services/keymaster/server/src/keymaster-body-limit.ts';
import { checkAdminApiKey, checkPassphrase, createRequireAdminKey, MIN_ADMIN_API_KEY_LENGTH } from '../../services/keymaster/server/src/keymaster-admin.ts';
import defaultConfig from '../../services/keymaster/server/src/config.js';

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

const adminKey = 'test-admin-key';

const baseConfig = {
    ...defaultConfig,
    adminApiKey: adminKey,
    keymasterPassphrase: '',
};

// Every Keymaster method is a jest.fn created on first access, so the routers can
// call anything without the test having to enumerate ~150 method names. `mode`
// flips the whole surface between resolving and rejecting.
function createMockKeymaster(mode: { reject: boolean }) {
    const methods = new Map<string, any>();
    return new Proxy({} as any, {
        get(_target, prop: string) {
            if (!methods.has(prop)) {
                methods.set(prop, jest.fn(() => mode.reject
                    ? Promise.reject(new InvalidParameterError(`boom:${prop}`))
                    : Promise.resolve({ ok: true, name: prop })));
            }
            return methods.get(prop);
        },
        has: () => true,
    });
}

function mount(configOverrides: Record<string, unknown> = {}) {
    const mode = { reject: false };
    const keymaster = createMockKeymaster(mode);
    const gatekeeper = createMockKeymaster(mode);
    const config = { ...baseConfig, ...configOverrides };

    const options = {
        getKeymaster: () => keymaster,
        getGatekeeper: () => gatekeeper,
        config: config as any,
        walletOperationsTotal: { inc: jest.fn() } as any,
        didNotFound: { error: 'DID not found' },
        isReady: () => true,
        getServiceVersion: () => '9.9.9',
        serviceCommit: 'abc1234',
    };

    const app = express();
    app.use(express.json());
    for (const create of [
        createPublicRouter, createCoreRouter, createIdentityRouter, createAddressRouter,
        createDidCommRouter, createNostrRouter, createLightningRouter, createCashuRouter, createMemeplexRouter, createChallengeRouter,
        createResponseRouter, createGroupRouter, createSchemaRouter, createSchemaTemplateRouter,
        createAgentRouter, createCredentialRouter, createKeyRouter, createAssetRouter,
        createPollRouter, createImageRouter, createFileRouter, createVaultRouter,
        createDmailRouter, createNoticeRouter,
    ]) {
        app.use(create(options as any));
    }

    return { app, keymaster, gatekeeper, mode };
}

function send(app: express.Express, method: Method, path: string) {
    const agent = request(app);
    const call = method === 'GET' ? agent.get(path)
        : method === 'POST' ? agent.post(path)
            : method === 'PUT' ? agent.put(path)
                : agent.delete(path);
    // Express 5 leaves req.body undefined without a parsed body, which would make
    // handlers that destructure it throw before reaching the code under test.
    return method === 'GET' ? call : call.send({});
}

// [method, path, status the handler's catch block returns]
const ROUTES: Array<[Method, string, number]> = [
    // address
    ['GET', '/addresses', 400],
    ['GET', '/addresses/example.com', 400],
    ['POST', '/addresses/import', 400],
    ['GET', '/addresses/check/addr1', 400],
    ['POST', '/addresses', 400],
    ['POST', '/addresses/publish', 400],
    ['DELETE', '/addresses/publish', 400],
    ['DELETE', '/addresses/addr1', 400],
    // agent
    ['POST', '/agents/test-id/test', 400],
    // asset
    ['POST', '/assets', 400],
    ['GET', '/assets', 400],
    ['GET', '/revocations', 400],
    ['POST', '/grants', 400],
    ['GET', '/grants', 400],
    ['PUT', '/grants/test-id', 400],
    ['DELETE', '/grants/test-id', 400],
    ['POST', '/site', 400],
    ['DELETE', '/site', 400],
    ['GET', '/assets/test-id', 404],
    ['PUT', '/assets/test-id', 400],
    ['POST', '/assets/test-id/transfer', 400],
    ['POST', '/assets/test-id/clone', 400],
    // challenge
    ['GET', '/challenge', 400],
    ['POST', '/challenge', 400],
    // core
    ['GET', '/registries', 400],
    ['GET', '/capabilities', 400],
    ['GET', '/wallet', 400],
    ['PUT', '/wallet', 400],
    ['POST', '/wallet/new', 400],
    ['POST', '/wallet/backup', 400],
    ['POST', '/wallet/recover', 400],
    ['POST', '/wallet/check', 400],
    ['POST', '/wallet/fix', 400],
    ['GET', '/wallet/mnemonic', 400],
    ['POST', '/wallet/passphrase', 400],
    ['GET', '/export/wallet/encrypted', 400],
    // credential
    ['POST', '/credentials/bind', 400],
    ['GET', '/credentials/held', 400],
    ['POST', '/credentials/held', 400],
    ['GET', '/credentials/held/didcid1:abc', 400],
    ['DELETE', '/credentials/held/didcid1:abc', 400],
    ['POST', '/credentials/held/didcid1:abc/publish', 400],
    ['POST', '/credentials/held/didcid1:abc/unpublish', 400],
    ['GET', '/credentials/issued', 400],
    ['POST', '/credentials/issued', 400],
    ['GET', '/credentials/issued/didcid1:abc', 400],
    ['POST', '/credentials/issued/didcid1:abc/send', 400],
    ['POST', '/credentials/issued/didcid1:abc', 400],
    ['DELETE', '/credentials/issued/didcid1:abc', 400],
    // didcomm
    ['POST', '/didcomm/publish', 400],
    ['DELETE', '/didcomm/publish', 400],
    ['POST', '/didcomm/pack', 400],
    ['POST', '/didcomm/unpack', 400],
    ['POST', '/didcomm/send', 400],
    ['POST', '/didcomm/receive', 400],
    ['POST', '/didcomm/ack', 400],
    ['POST', '/didcomm/mediate', 400],
    ['POST', '/didcomm/credential/send', 400],
    ['POST', '/didcomm/credential/accept', 400],
    // dmail
    ['GET', '/dmail', 400],
    ['POST', '/dmail', 400],
    ['POST', '/dmail/import', 400],
    ['GET', '/dmail/test-id', 404],
    ['PUT', '/dmail/test-id', 400],
    ['DELETE', '/dmail/test-id', 400],
    ['POST', '/dmail/test-id/send', 400],
    ['POST', '/dmail/test-id/file', 400],
    ['GET', '/dmail/test-id/attachments', 400],
    ['POST', '/dmail/test-id/attachments', 400],
    ['DELETE', '/dmail/test-id/attachments/item', 400],
    ['GET', '/dmail/test-id/attachments/item', 400],
    // file
    ['POST', '/files', 400],
    ['PUT', '/files/test-id', 400],
    ['GET', '/files/test-id', 400],
    ['POST', '/files/test-id/test', 400],
    ['GET', '/ipfs/data/cid1', 400],
    // group
    ['GET', '/groups', 400],
    ['POST', '/groups', 400],
    ['GET', '/groups/item', 404],
    ['POST', '/groups/item/add', 400],
    ['POST', '/groups/item/remove', 400],
    ['POST', '/groups/item/test', 400],
    // identity
    ['GET', '/did/test-id/check', 400],
    ['POST', '/did/test-id/repair', 400],
    ['GET', '/did/test-id', 404],
    ['DELETE', '/did/test-id', 400],
    ['PUT', '/did/test-id', 400],
    ['GET', '/ids/current', 400],
    ['PUT', '/ids/current', 400],
    ['GET', '/ids', 400],
    ['POST', '/ids', 400],
    ['GET', '/ids/test-id', 404],
    ['DELETE', '/ids/test-id', 400],
    ['POST', '/ids/test-id/rename', 400],
    ['POST', '/ids/test-id/change-registry', 400],
    ['POST', '/ids/test-id/backup', 400],
    ['POST', '/ids/test-id/recover', 400],
    ['GET', '/aliases', 400],
    ['POST', '/aliases', 400],
    ['GET', '/aliases/ally', 404],
    ['DELETE', '/aliases/ally', 400],
    // image
    ['POST', '/images', 400],
    ['PUT', '/images/test-id', 400],
    ['GET', '/images/test-id', 400],
    ['POST', '/images/test-id/test', 400],
    // key
    ['POST', '/keys/rotate', 400],
    ['POST', '/keys/assertion', 400],
    ['DELETE', '/keys/assertion', 400],
    ['POST', '/keys/encrypt/message', 400],
    ['POST', '/keys/decrypt/message', 400],
    ['POST', '/keys/encrypt/json', 400],
    ['POST', '/keys/decrypt/json', 400],
    ['POST', '/keys/sign', 500],
    ['POST', '/keys/verify', 400],
    // cashu
    ['POST', '/cashu', 400],
    ['POST', '/cashu/send-to', 400],
    ['POST', '/cashu/pay-request', 400],
    ['POST', '/cashu/decode-request', 400],
    ['POST', '/cashu/messages', 400],
    ['POST', '/cashu/accept', 400],
    ['DELETE', '/cashu', 400],
    ['POST', '/cashu/mints', 400],
    ['DELETE', '/cashu/mints', 400],
    ['POST', '/cashu/mints/list', 400],
    ['POST', '/cashu/balance', 400],
    ['POST', '/cashu/quote', 400],
    ['POST', '/cashu/claim', 400],
    ['POST', '/cashu/quotes', 400],
    ['POST', '/cashu/melt', 400],
    ['POST', '/cashu/send', 400],
    ['POST', '/cashu/receive', 400],
    ['POST', '/cashu/check', 400],
    ['POST', '/cashu/restore', 400],
    ['POST', '/cashu/sends', 400],
    ['POST', '/cashu/reclaim', 400],
    // lightning
    ['POST', '/lightning', 400],
    ['DELETE', '/lightning', 400],
    ['POST', '/lightning/balance', 400],
    ['POST', '/lightning/invoice', 400],
    ['POST', '/lightning/pay', 400],
    ['POST', '/lightning/payment', 400],
    ['POST', '/lightning/decode', 400],
    ['POST', '/lightning/publish', 400],
    ['POST', '/lightning/unpublish', 400],
    ['POST', '/lightning/zap', 400],
    ['POST', '/lightning/payments', 400],
    // memeplex
    ['POST', '/memeplex/grant-requests', 400],
    ['POST', '/memeplex/objects', 400],
    ['PUT', '/memeplex/objects/did:cid:object', 400],
    ['DELETE', '/memeplex/objects/did:cid:object', 400],
    ['POST', '/memeplex/objects/did:cid:object/hand-over', 400],
    ['POST', '/memeplex/objects/did:cid:object/continue', 400],
    ['GET', '/memeplex/objects/did:cid:object/status', 400],
    // nostr
    ['POST', '/nostr', 400],
    ['DELETE', '/nostr', 400],
    ['POST', '/nostr/import', 400],
    ['POST', '/nostr/nsec', 400],
    ['POST', '/nostr/nip44/encrypt', 400],
    ['POST', '/nostr/nip44/decrypt', 400],
    ['POST', '/nostr/sign', 400],
    // notice
    ['POST', '/notices', 400],
    ['PUT', '/notices/test-id', 400],
    ['POST', '/notices/refresh', 400],
    // poll
    ['GET', '/templates/poll', 400],
    ['GET', '/polls', 400],
    ['POST', '/polls', 400],
    ['POST', '/polls/ballot/send', 400],
    ['GET', '/polls/ballot/didcid1:abc', 400],
    ['GET', '/polls/poll-1', 400],
    ['GET', '/polls/poll-1/test', 400],
    ['GET', '/polls/poll-1/view', 400],
    ['POST', '/polls/poll-1/send', 400],
    ['POST', '/polls/poll-1/vote', 400],
    ['PUT', '/polls/update', 400],
    ['POST', '/polls/poll-1/publish', 400],
    ['POST', '/polls/poll-1/unpublish', 400],
    ['POST', '/polls/poll-1/voters', 400],
    ['DELETE', '/polls/poll-1/voters/did:cid:voter', 400],
    ['GET', '/polls/poll-1/voters', 400],
    // public — /ready and /version are covered separately; they never call Keymaster
    // response
    ['POST', '/response', 400],
    ['POST', '/response/verify', 400],
    // schema
    ['GET', '/schemas', 400],
    ['POST', '/schemas', 400],
    ['GET', '/schemas/test-id', 404],
    ['PUT', '/schemas/test-id', 400],
    ['POST', '/schemas/test-id/test', 400],
    // schema-template
    ['POST', '/schemas/test-id/template', 400],
    // vault
    ['POST', '/vaults', 400],
    ['GET', '/vaults/test-id', 400],
    ['POST', '/vaults/test-id/test', 400],
    ['POST', '/vaults/test-id/members', 400],
    ['DELETE', '/vaults/test-id/members/did:cid:member', 400],
    ['GET', '/vaults/test-id/members', 400],
    ['POST', '/vaults/test-id/key', 400],
    ['POST', '/vaults/test-id/items', 400],
    ['DELETE', '/vaults/test-id/items/item', 400],
    ['GET', '/vaults/test-id/items', 400],
    ['GET', '/vaults/test-id/items/item', 400],
];

describe('keymaster server routers', () => {
    it('mounts every route and reaches its handler', async () => {
        const { app } = mount();
        const notFound: string[] = [];

        for (const [method, path] of ROUTES) {
            const response = await send(app, method, path);
            if (response.status === 404 && typeof response.text === 'string'
                && response.text.includes('Cannot')) {
                notFound.push(`${method} ${path}`);
            }
        }

        expect(notFound).toEqual([]);
    });

    // The ROUTES table is hand-maintained, so a new endpoint is silently
    // untested if nobody remembers to add it. Walk what is actually mounted and
    // insist every route is represented.
    it('has a ROUTES entry for every mounted route', async () => {
        const { app } = mount();
        const root = (app as any).router ?? (app as any)._router;
        const mounted: string[] = [];

        for (const layer of root.stack) {
            for (const sub of layer.handle?.stack || []) {
                if (!sub.route) {
                    continue;
                }
                for (const method of Object.keys(sub.route.methods)) {
                    mounted.push(`${method.toUpperCase()} ${sub.route.path}`);
                }
            }
        }

        // The public router is not Keymaster-backed, so the "failing Keymaster
        // maps to this status" table does not apply to it. Those routes have
        // their own tests in the 'keymaster public router' block below.
        const publicRoutes = ['GET /ready', 'GET /version', 'POST /login'];

        const covered = (entry: string) => {
            if (publicRoutes.includes(entry)) {
                return true;
            }

            const [method, pattern] = entry.split(' ');
            const regex = new RegExp(`^${pattern.replace(/:[^/]+/g, '[^/]+')}$`);
            return ROUTES.some(([m, p]) => m === method && regex.test(p));
        };

        expect(mounted.length).toBeGreaterThan(0);
        expect(mounted.filter(entry => !covered(entry))).toEqual([]);
    });

    it('maps a failing Keymaster to each route documented error status', async () => {
        const { app, mode } = mount();
        mode.reject = true;
        const mismatches: string[] = [];

        for (const [method, path, expected] of ROUTES) {
            const response = await send(app, method, path);
            if (response.status !== expected) {
                mismatches.push(`${method} ${path} -> ${response.status}, expected ${expected}`);
            }
        }

        expect(mismatches).toEqual([]);
    });

    // The documented-status test rejects everything with one type; this proves a
    // route passes the *actual* thrown error to the classifier rather than
    // hardcoding a status. POST /ids (createId) is an ordinary error-catch route.
    it('maps the thrown error type through the classifier, not a fixed status', async () => {
        const { app, keymaster } = mount();

        keymaster.createId.mockRejectedValueOnce(new UnknownIDError('nope'));
        expect((await send(app, 'POST', '/ids')).status).toBe(404);

        keymaster.createId.mockRejectedValueOnce(new InvalidParameterError('bad'));
        expect((await send(app, 'POST', '/ids')).status).toBe(400);

        keymaster.createId.mockRejectedValueOnce(new Error('boom'));
        expect((await send(app, 'POST', '/ids')).status).toBe(500);
    });

    // A browser client sees only this body, and the Lightning panel offers wallet
    // setup when it names the type.
    it('names the type in a Lightning not configured reply', async () => {
        const { app, keymaster } = mount();

        keymaster.getLightningBalance.mockRejectedValueOnce(new LightningNotConfiguredError('No Lightning wallet configured for did:cid:bob'));
        const response = await send(app, 'POST', '/lightning/balance');

        expect(response.status).toBe(400);
        expect(response.body.error).toContain('Lightning not configured');
    });
});

describe('keymaster lightning removal route', () => {
    it('passes the identity and force, and answers a refusal with 400', async () => {
        const { app, keymaster } = mount();

        await request(app).delete('/lightning').send({ id: 'Bob', force: true }).expect(200);
        expect(keymaster.removeLightning).toHaveBeenCalledWith('Bob', true);

        keymaster.removeLightning.mockRejectedValueOnce(new LightningStateError('the wallet holds 5 sats'));
        const refused = await request(app).delete('/lightning').send({ id: 'Bob' }).expect(400);
        expect(refused.body.error).toContain('Lightning state present');
    });
});

describe('keymaster cashu routes', () => {
    it.each([
        ['DELETE', '/cashu', { force: true, id: 'Bob' }, 'removeCashu', [true, 'Bob']],
        ['POST', '/cashu/mints', { url: 'https://m', id: 'Bob' }, 'addCashuMint', ['https://m', 'Bob']],
        ['DELETE', '/cashu/mints', { url: 'https://m', force: true, id: 'Bob' }, 'removeCashuMint', ['https://m', true, 'Bob']],
        ['POST', '/cashu/balance', { mint: 'https://m', id: 'Bob' }, 'getCashuBalance', ['https://m', 'Bob']],
        ['POST', '/cashu/quote', { amount: 5, mint: 'https://m', id: 'Bob' }, 'createCashuMintQuote', [5, 'https://m', 'Bob']],
        ['POST', '/cashu/claim', { quote: 'q', mint: 'https://m', id: 'Bob' }, 'claimCashuMintQuote', ['q', 'https://m', 'Bob']],
        ['POST', '/cashu/melt', { bolt11: 'ln', mint: 'https://m', id: 'Bob' }, 'meltCashu', ['ln', 'https://m', 'Bob']],
        ['POST', '/cashu/send', { amount: 5, mint: 'https://m', id: 'Bob' }, 'sendCashu', [5, 'https://m', 'Bob']],
        ['POST', '/cashu/receive', { token: 't', id: 'Bob' }, 'receiveCashu', ['t', 'Bob']],
        ['POST', '/cashu/reclaim', { operationId: 'o', id: 'Bob' }, 'reclaimCashu', ['o', 'Bob']],
        ['POST', '/cashu/send-to', { recipient: 'Carol', amount: 5, memo: 'm', locktime: 60, mint: 'https://m', id: 'Bob' }, 'sendCashuTo', ['Carol', 5, { memo: 'm', locktime: 60, mint: 'https://m', name: 'Bob' }]],
        ['POST', '/cashu/decode-request', { request: 'creqA', id: 'Bob' }, 'decodeCashuRequest', ['creqA', 'Bob']],
        ['POST', '/cashu/pay-request', { request: 'creqA', max: 9, id: 'Bob' }, 'payCashuRequest', ['creqA', { max: 9, name: 'Bob' }]],
        ['POST', '/cashu/messages', { id: 'Bob' }, 'listCashuMessages', ['Bob']],
        ['POST', '/cashu/accept', { id: 'Bob' }, 'receiveCashuMessages', ['Bob']],
    ])('%s %s passes its body in the method\'s argument order', async (method, path, body, name, args) => {
        const { app, keymaster } = mount();
        const agent = request(app);

        await (method === 'POST' ? agent.post(path as string) : agent.delete(path as string)).send(body as object).expect(200);

        expect(keymaster[name as string]).toHaveBeenCalledWith(...(args as unknown[]));
    });

    it.each([
        ['POST', '/cashu', 'addCashu'],
        ['DELETE', '/cashu', 'removeCashu'],
        ['POST', '/cashu/balance', 'getCashuBalance'],
        ['POST', '/cashu/check', 'checkCashu'],
    ])('%s %s accepts a request with no body', async (method, path, name) => {
        const { app, keymaster } = mount();
        const agent = request(app);

        await (method === 'POST' ? agent.post(path) : agent.delete(path)).expect(200);

        expect(keymaster[name]).toHaveBeenCalled();
    });

    it('wraps the lists and the removals', async () => {
        const { app } = mount();

        const listed = await request(app).post('/cashu/sends').send({});
        expect(listed.body).toEqual({ sends: { ok: true, name: 'listCashuSends' } });
        const removed = await request(app).delete('/cashu').send({});
        expect(removed.body).toHaveProperty('ok');
    });
});

describe('keymaster lightning routes', () => {
    it.each([
        ['POST', '/lightning', 'addLightning'],
        ['DELETE', '/lightning', 'removeLightning'],
        ['POST', '/lightning/balance', 'getLightningBalance'],
        ['POST', '/lightning/publish', 'publishLightning'],
        ['POST', '/lightning/unpublish', 'unpublishLightning'],
        ['POST', '/lightning/payments', 'getLightningPayments'],
    ])('%s %s accepts a request with no body', async (method, path, name) => {
        const { app, keymaster } = mount();
        const agent = request(app);

        await (method === 'POST' ? agent.post(path) : agent.delete(path)).expect(200);

        // removeLightning also takes force, absent here like the identity.
        expect(keymaster[name].mock.calls[0].every((arg: unknown) => arg === undefined)).toBe(true);
        expect(keymaster[name]).toHaveBeenCalledTimes(1);
    });
});

describe('keymaster memeplex routes', () => {
    it.each([
        ['POST', '/memeplex/grant-requests', { name: 'Agent', options: { actions: ['memeplex:post'] } }, 'memeplexRequestGrant', ['Agent', { actions: ['memeplex:post'] }]],
        ['POST', '/memeplex/objects', { object: { kind: 'post', text: 'Hi.' }, options: { registry: 'BTC:mainnet' } }, 'memeplexPublish', [{ kind: 'post', text: 'Hi.' }, { registry: 'BTC:mainnet' }]],
        ['PUT', '/memeplex/objects/did:cid:object', { object: { kind: 'post', text: 'Edited.' }, options: { body: '# Text' } }, 'memeplexEdit', ['did:cid:object', { kind: 'post', text: 'Edited.' }, { body: '# Text' }]],
        ['DELETE', '/memeplex/objects/did:cid:object', {}, 'memeplexWithdraw', ['did:cid:object', {}]],
        ['DELETE', '/memeplex/objects/did:cid:object?identity=second', {}, 'memeplexWithdraw', ['did:cid:object', { identity: 'second' }]],
        ['DELETE', '/memeplex/objects/did:cid:object?identity=a&identity=b', {}, 'memeplexWithdraw', ['did:cid:object', { identity: ['a', 'b'] }]],
        ['POST', '/memeplex/objects/did:cid:object/hand-over', { grant: 'did:cid:grant' }, 'memeplexHandOver', ['did:cid:object', 'did:cid:grant', {}]],
        ['POST', '/memeplex/objects/did:cid:object/hand-over', { identity: 'second' }, 'memeplexHandOver', ['did:cid:object', undefined, { identity: 'second' }]],
        ['POST', '/memeplex/objects/did:cid:object/hand-over', {}, 'memeplexHandOver', ['did:cid:object', undefined, {}]],
        ['POST', '/memeplex/objects/did:cid:object/continue', { options: { grant: 'did:cid:grant', versionId: 'bagaaieraversion', changes: { text: 'Continued.' } } }, 'memeplexContinue', ['did:cid:object', { grant: 'did:cid:grant', versionId: 'bagaaieraversion', changes: { text: 'Continued.' } }]],
        ['POST', '/memeplex/objects/did:cid:object/continue', {}, 'memeplexContinue', ['did:cid:object', undefined]],
        ['GET', '/memeplex/objects/did:cid:object/status', undefined, 'memeplexStatus', ['did:cid:object']],
    ])('%s %s passes its path and body in the method\'s argument order', async (method, path, body, name, args) => {
        const { app, keymaster } = mount();
        const agent = request(app);
        const call = method === 'GET' ? agent.get(path as string)
            : method === 'POST' ? agent.post(path as string).send(body as object)
                : method === 'PUT' ? agent.put(path as string).send(body as object)
                    : agent.delete(path as string);

        await call.expect(200);

        expect(keymaster[name as string]).toHaveBeenCalledWith(...(args as unknown[]));
    });

    it('wraps each answer as the client reads it', async () => {
        const { app, keymaster } = mount();

        keymaster.memeplexPublish.mockResolvedValueOnce('did:cid:object');
        expect((await request(app).post('/memeplex/objects').send({ object: { kind: 'post' } })).body).toEqual({ did: 'did:cid:object' });
        keymaster.memeplexWithdraw.mockResolvedValueOnce(false);
        expect((await request(app).delete('/memeplex/objects/did:cid:object')).body).toEqual({ ok: false });
        keymaster.memeplexStatus.mockResolvedValueOnce(null);
        expect((await request(app).get('/memeplex/objects/did:cid:object/status')).body).toEqual({ publication: null });
    });

    it('answers 503 when the node cannot say whether an object counts', async () => {
        const { app, keymaster } = mount();

        keymaster.memeplexStatus.mockRejectedValueOnce(new MemeplexUnavailableError('this node runs no Memeplex indexer'));
        const response = await request(app).get('/memeplex/objects/did:cid:object/status');

        expect(response.status).toBe(503);
        expect(response.body.error).toContain('Memeplex indexer unavailable: this node runs no Memeplex indexer');
    });
});

describe('keymaster binary asset downloads', () => {
    const octet = 'application/octet-stream';

    it('streams image bytes with metadata headers when octet-stream is requested', async () => {
        const { app, keymaster } = mount();
        keymaster.getImage.mockResolvedValue({
            file: { data: Buffer.from('png-bytes'), type: 'image/png', bytes: 9 },
            image: { width: 1, height: 2 },
        });

        const binary = await request(app).get('/images/test-id').set('Accept', octet);
        expect(binary.status).toBe(200);
        expect(binary.headers['content-type']).toContain(octet);
        expect(JSON.parse(binary.headers['x-metadata'])).toEqual({
            file: { type: 'image/png', bytes: 9 },
            image: { width: 1, height: 2 },
        });

        // The default (JSON) branch returns the whole asset instead.
        const json = await request(app).get('/images/test-id');
        expect(json.status).toBe(200);
        expect(json.body.image).toEqual({ width: 1, height: 2 });
    });

    it('answers 404 for an image with no byte payload', async () => {
        const { app, keymaster } = mount();
        keymaster.getImage.mockResolvedValue({ image: { width: 1 } });

        const response = await request(app).get('/images/test-id').set('Accept', octet);
        expect(response.status).toBe(404);
        expect(response.body).toEqual({ error: 'Image not found' });
    });

    it('streams file bytes with metadata headers when octet-stream is requested', async () => {
        const { app, keymaster } = mount();
        keymaster.getFile.mockResolvedValue({
            data: Buffer.from('raw-bytes'),
            type: 'text/plain',
            bytes: 9,
        });

        const binary = await request(app).get('/files/test-id').set('Accept', octet);
        expect(binary.status).toBe(200);
        expect(JSON.parse(binary.headers['x-metadata'])).toEqual({ type: 'text/plain', bytes: 9 });

        const json = await request(app).get('/files/test-id');
        expect(json.status).toBe(200);
        expect(json.body.file.type).toBe('text/plain');
    });

    it('answers 404 for a file with no byte payload', async () => {
        const { app, keymaster } = mount();
        keymaster.getFile.mockResolvedValue({ type: 'text/plain' });

        const response = await request(app).get('/files/test-id').set('Accept', octet);
        expect(response.status).toBe(404);
        expect(response.body).toEqual({ error: 'File not found' });
    });
});

describe('keymaster key signing', () => {
    it('parses the request contents before adding a proof', async () => {
        const { app, keymaster } = mount();
        keymaster.addProof.mockResolvedValue({ proof: 'sig' });

        const response = await request(app)
            .post('/keys/sign')
            .send({ contents: JSON.stringify({ hello: 'world' }) });
        expect(response.status).toBe(200);
        expect(response.body).toEqual({ signed: { proof: 'sig' } });
        expect(keymaster.addProof).toHaveBeenCalledWith({ hello: 'world' });
    });

    it('reports unparsable contents as 500', async () => {
        const { app } = mount();

        const response = await request(app).post('/keys/sign').send({ contents: 'not-json' });
        expect(response.status).toBe(500);
    });
});

describe('keymaster identity recovery', () => {
    it('answers 404 only when recovery fails with a DID-not-found error', async () => {
        const { app, keymaster } = mount();

        keymaster.recoverId.mockRejectedValue({ error: 'DID not found' });
        const missing = await request(app).post('/ids/test-id/recover').send({});
        expect(missing.status).toBe(404);

        keymaster.recoverId.mockRejectedValue(new Error('something else'));
        const other = await request(app).post('/ids/test-id/recover').send({});
        expect(other.status).toBe(500);

        keymaster.recoverId.mockResolvedValue('did:cid:recovered');
        const ok = await request(app).post('/ids/test-id/recover').send({});
        expect(ok.status).toBe(200);
        expect(ok.body).toEqual({ recovered: 'did:cid:recovered', ownedIncomplete: [] });
    });

    it('reports the identities whose owned lists could not be rebuilt', async () => {
        const { app, keymaster } = mount();

        keymaster.recoverId.mockResolvedValue('Bob');
        keymaster.loadWallet.mockResolvedValue({ ids: {}, ownedIncomplete: ['did:cid:bob'] });
        const id = await request(app).post('/ids/test-id/recover').send({});
        expect(id.status).toBe(200);
        expect(id.body).toEqual({ recovered: 'Bob', ownedIncomplete: ['did:cid:bob'] });

        const wallet = { ids: {}, ownedIncomplete: ['did:cid:bob'] };
        keymaster.recoverWallet.mockResolvedValue(wallet);
        const recovered = await request(app).post('/wallet/recover').send({});
        expect(recovered.status).toBe(200);
        expect(recovered.body).toEqual({ wallet, ownedIncomplete: ['did:cid:bob'] });

        keymaster.recoverWallet.mockResolvedValue({ ids: {} });
        const complete = await request(app).post('/wallet/recover').send({});
        expect(complete.body.ownedIncomplete).toEqual([]);
    });
});

describe('keymaster public router', () => {
    it('reports the service version and commit', async () => {
        const { app } = mount();

        const response = await request(app).get('/version');
        expect(response.status).toBe(200);
        expect(response.body).toEqual({ version: '9.9.9', commit: 'abc1234' });
    });

    // #1018: this used to return the admin key to any unauthenticated caller.
    // /login is mounted ahead of the admin guard because it is how a client
    // obtains the key, so a blank passphrase disclosed it to anyone.
    it('refuses to return the admin key when no passphrase is configured', async () => {
        const { app } = mount();

        const response = await request(app).post('/login').send({});
        expect(response.status).toBe(403);
        expect(response.body).toEqual({ error: 'Passphrase not configured' });
    });

    it('requires a matching passphrase when one is configured', async () => {
        const { app } = mount({ keymasterPassphrase: 's3cret' });

        const wrong = await request(app).post('/login').send({ passphrase: 'nope' });
        expect(wrong.status).toBe(401);
        expect(wrong.body).toEqual({ error: 'Incorrect passphrase' });

        const right = await request(app).post('/login').send({ passphrase: 's3cret' });
        expect(right.status).toBe(200);
        expect(right.body).toEqual({ adminApiKey: adminKey });
    });

    it('rejects a login passphrase that is not a string', async () => {
        const { app } = mount({ keymasterPassphrase: 's3cret' });

        for (const passphrase of [['s3cret'], { s3cret: true }, 123, null]) {
            const response = await request(app).post('/login').send({ passphrase });
            expect(response.status).toBe(401);
            expect(response.body).toEqual({ error: 'Incorrect passphrase' });
        }
    });

    it('reports readiness from the injected probe', async () => {
        const { app } = mount();

        const response = await request(app).get('/ready');
        expect(response.status).toBe(200);
        expect(response.body).toEqual({ ready: true });
    });

    it('reports a failing readiness probe as 500', async () => {
        const app = express();
        app.use(express.json());
        app.use(createPublicRouter({
            config: baseConfig as any,
            isReady: () => { throw new Error('probe failed'); },
            getServiceVersion: () => '9.9.9',
            serviceCommit: 'abc1234',
        } as any));

        const response = await request(app).get('/ready');
        expect(response.status).toBe(500);
    });
});

describe('keymaster admin key middleware', () => {
    function run(config: Record<string, unknown>, header?: string | string[]) {
        const app = express();
        app.use(express.json());
        app.get('/protected', createRequireAdminKey({ ...baseConfig, ...config } as any), (_req, res) => {
            res.json({ ok: true });
        });
        const call = request(app).get('/protected');
        return header === undefined ? call : call.set('X-Archon-Admin-Key', header as string);
    }

    // #1018: this used to call next(). The guard covers the entire v1 router,
    // so passing through left wallet, identity, credential and Lightning
    // operations open to anyone who could reach the port.
    it('refuses when no admin key is configured', async () => {
        await expect(run({ adminApiKey: '' })).resolves.toMatchObject({ status: 403 });
        await expect(run({ adminApiKey: '' }, adminKey)).resolves.toMatchObject({ status: 403 });
    });

    it('rejects a missing or wrong key', async () => {
        await expect(run({})).resolves.toMatchObject({ status: 401 });
        await expect(run({}, 'wrong')).resolves.toMatchObject({ status: 401 });
    });

    it('accepts the configured key', async () => {
        await expect(run({}, adminKey)).resolves.toMatchObject({ status: 200 });
    });

    // A prefix of the configured key must not be accepted: timingSafeEqual
    // throws on a length mismatch, so the comparison has to check length first.
    it('rejects a key that is a prefix of the configured one', async () => {
        await expect(run({}, adminKey.slice(0, -1))).resolves.toMatchObject({ status: 401 });
    });
});

// Mirrors gatekeeper's checkAdminApiKey, so the two services refuse and warn on
// the same configurations.
describe('keymaster admin key startup check', () => {
    it('is fatal when the key is unset', () => {
        const result = checkAdminApiKey('');

        expect(result.fatal).toContain('ARCHON_ADMIN_API_KEY must be set');
        expect(result.fatal).toContain('openssl rand -hex 32');
        expect(result.warning).toBeUndefined();
    });

    it('is fatal when the admin key is the sample.env placeholder', () => {
        const result = checkAdminApiKey('CHANGE_ME');

        expect(result.fatal).toContain('sample placeholder CHANGE_ME');
        expect(result.fatal).toContain('openssl rand -hex 32');
        expect(result.warning).toBeUndefined();
    });

    it('warns but does not block startup for a short key', () => {
        const result = checkAdminApiKey('short-key');

        expect(result.fatal).toBeUndefined();
        expect(result.warning).toContain(`shorter than ${MIN_ADMIN_API_KEY_LENGTH}`);
    });

    it('accepts a key at the minimum length with no warning', () => {
        const result = checkAdminApiKey('a'.repeat(MIN_ADMIN_API_KEY_LENGTH));

        expect(result.fatal).toBeUndefined();
        expect(result.warning).toBeUndefined();
    });

    // A blank passphrase made POST /login return the admin key to any caller,
    // and /login is public by design because it is how a client obtains the key.
    it('is fatal when the passphrase is unset', () => {
        const { fatal } = checkPassphrase('');

        expect(fatal).toContain('ARCHON_PASSPHRASE must be set');
        // Someone reading this may have the value under the older name.
        expect(fatal).toContain('ARCHON_ENCRYPTED_PASSPHRASE');
    });

    it('accepts any non-empty passphrase', () => {
        expect(checkPassphrase('correct horse battery staple').fatal).toBeUndefined();
    });

    // Compose resolves ${ARCHON_PASSPHRASE} from an exported shell variable in
    // preference to the same name in .env, so a leftover export displaces a
    // correct file with nothing in either file changed. The wallet then refuses
    // to decrypt and the operator has no trace to follow (#1121).
    it('flags two names holding different values', () => {
        const { fatal, warning } = checkPassphrase('from the shell', false, true);

        expect(fatal).toBeUndefined();
        expect(warning).toContain('different values');
        expect(warning).toContain('exported in the shell');
        // Commands belong in the README, where they are read in context. A
        // service's stderr is the wrong place to maintain them, and the obvious
        // one -- docker compose config -- prints the secret into scrollback.
        expect(warning).not.toContain('docker compose');
    });

    // A wallet encrypted with the placeholder is re-encrypted through a running
    // Keymaster, so the placeholder is reported rather than refused.
    it('warns but does not block startup for the sample.env passphrase', () => {
        const { fatal, warning } = checkPassphrase('CHANGE_ME');

        expect(fatal).toBeUndefined();
        expect(warning).toContain('sample placeholder CHANGE_ME');
        expect(warning).toContain('change-passphrase');
    });

    it('reports both the mismatch and the placeholder when both apply', () => {
        const { fatal, warning } = checkPassphrase('CHANGE_ME', false, true);

        expect(fatal).toBeUndefined();
        expect(warning).toContain('hold different values');
        expect(warning).toContain('sample placeholder CHANGE_ME');
    });

    it('says nothing when the two names agree', () => {
        expect(checkPassphrase('correct horse battery staple', false, false).warning).toBeUndefined();
    });

    // The old name still works, so the only thing to say is which name to
    // move to -- and it has to start, not stop the service (#1020).
    it('says which name supersedes the old one, without refusing to start', () => {
        const { fatal, warning } = checkPassphrase('correct horse battery staple', true);

        expect(fatal).toBeUndefined();
        expect(warning).toContain('ARCHON_ENCRYPTED_PASSPHRASE');
        expect(warning).toContain('ARCHON_PASSPHRASE');
    });

    it('says nothing when the passphrase came from the current name', () => {
        expect(checkPassphrase('correct horse battery staple', false).warning).toBeUndefined();
    });
});



test.each(['Alice / backup', 'Alice/check', 'Alice/repair', 'did:cid:alice'])(
    'DID repair routes preserve encoded identifier %s', async identifier => {
        const { app, keymaster } = mount();
        const path = `/did/${encodeURIComponent(identifier)}`;
        expect((await request(app).get(`${path}/check`)).status).toBe(200);
        expect((await request(app).post(`${path}/repair`)).status).toBe(200);
        expect(keymaster.checkDID).toHaveBeenCalledWith(identifier);
        expect(keymaster.repairDID).toHaveBeenCalledWith(identifier);
    },
);

test.each(['clients/example', 'Alice / grant', 'did:cid:grant'])(
    'grant routes preserve encoded identifier %s', async identifier => {
        const { app, keymaster } = mount();
        const path = `/grants/${encodeURIComponent(identifier)}`;
        const changes = { actions: null, expiresAt: '2028-01-01T00:00:00Z' };

        expect((await request(app).put(path).send({ changes })).status).toBe(200);
        expect((await request(app).delete(path)).status).toBe(200);
        expect(keymaster.updateGrant).toHaveBeenCalledWith(identifier, changes);
        expect(keymaster.revokeGrant).toHaveBeenCalledWith(identifier);
    },
);

test('site routes state and remove the current ID\'s site', async () => {
    const { app, keymaster } = mount();

    expect((await request(app).post('/site').send({ url: 'https://example.org/memepool' })).status).toBe(200);
    expect((await request(app).delete('/site')).status).toBe(200);
    expect(keymaster.publishSite).toHaveBeenCalledWith('https://example.org/memepool');
    expect(keymaster.unpublishSite).toHaveBeenCalledWith();
});

// The rules of the service's metric labels, as its source states them.
function metricLabel(path: string): string {
    const source = readFileSync('services/keymaster/server/src/keymaster-api.ts', 'utf-8');
    const body = source.slice(source.indexOf('function normalizePath'), source.indexOf('const app = express()'));
    const rules = [...body.matchAll(/\.replace\(\/(.+)\/g, '([^']+)'\)/g)];

    expect(rules.length).toBeGreaterThan(20);
    return rules.reduce((label, [, pattern, replacement]) => label.replace(new RegExp(pattern, 'g'), replacement), path.split('?')[0]);
}

test('metric labels give every asset, and every grant, one label', () => {
    expect(metricLabel('/api/v1/assets/did:cid:abcdef')).toBe('/api/v1/assets/:id');
    expect(metricLabel('/api/v1/grants')).toBe('/api/v1/grants');
    expect(metricLabel('/api/v1/grants?owner=Alice')).toBe('/api/v1/grants');
    expect(metricLabel('/api/v1/grants/did:cid:abcdef')).toBe('/api/v1/grants/:id');
    expect(metricLabel(`/api/v1/grants/${encodeURIComponent('clients/example')}`)).toBe('/api/v1/grants/:id');
});

test('metric labels give every Memeplex object one label', () => {
    expect(metricLabel('/api/v1/memeplex/objects')).toBe('/api/v1/memeplex/objects');
    expect(metricLabel('/api/v1/memeplex/objects/did:cid:abcdef')).toBe('/api/v1/memeplex/objects/:id');
    expect(metricLabel('/api/v1/memeplex/objects/did:cid:abcdef/status')).toBe('/api/v1/memeplex/objects/:id/status');
    expect(metricLabel('/api/v1/memeplex/objects/did:cid:abcdef/hand-over')).toBe('/api/v1/memeplex/objects/:id/hand-over');
    expect(metricLabel('/api/v1/memeplex/objects/did:cid:abcdef/continue')).toBe('/api/v1/memeplex/objects/:id/continue');
});

test('the assets route lists the assets of the owner asked for, and of the current ID when none is', async () => {
    const { app, keymaster } = mount();

    expect((await request(app).get('/assets')).status).toBe(200);
    expect((await request(app).get('/assets').query({ owner: 'Alice' })).status).toBe(200);
    expect(keymaster.listAssets).toHaveBeenNthCalledWith(1, undefined);
    expect(keymaster.listAssets).toHaveBeenNthCalledWith(2, 'Alice');
});

test('grant routes pass the request, its options and the owner', async () => {
    const { app, keymaster } = mount();
    const named = 'archon://auth?grant=did:cid:request';
    const options = { registry: 'ETH:mainnet', actions: ['example:read'], expiresAt: null };

    expect((await request(app).post('/grants').send({ request: named, options })).status).toBe(200);
    expect((await request(app).get('/grants')).status).toBe(200);
    expect((await request(app).get('/grants').query({ owner: 'Alice' })).status).toBe(200);
    expect(keymaster.createGrant).toHaveBeenCalledWith(named, options);
    expect(keymaster.listGrants).toHaveBeenNthCalledWith(1, undefined);
    expect(keymaster.listGrants).toHaveBeenNthCalledWith(2, 'Alice');
});

describe('keymaster JSON body limit', () => {
    function mountWallet(config: { jsonLimit: string, walletLimit?: string }) {
        const keymaster = createMockKeymaster({ reject: false });
        const app = express();
        app.use(jsonBodyParser(config, '/wallet'));
        app.put('/wallet', walletBodyParser(config));
        app.use(createCoreRouter({ getKeymaster: () => keymaster } as any));
        return { app, keymaster };
    }

    function walletOfSize(bytes: number) {
        return { wallet: { version: 2, padding: 'x'.repeat(bytes) } };
    }

    it('defaults to 4 MB, and 32 MB for PUT /wallet', () => {
        expect(defaultConfig.jsonLimit).toBe('4mb');
        expect(defaultConfig.walletLimit).toBe('32mb');
    });

    it('accepts a 9.6 MB wallet on PUT /wallet', async () => {
        const { app, keymaster } = mountWallet(defaultConfig);

        const response = await request(app).put('/wallet').send(walletOfSize(9.6 * 1024 * 1024));

        expect(response.status).toBe(200);
        expect(keymaster.saveWallet).toHaveBeenCalledTimes(1);
    });

    it('refuses a 5 MB body on another route with 413', async () => {
        const { app, keymaster } = mountWallet(defaultConfig);

        const response = await request(app).post('/wallet/new').send({ mnemonic: 'x'.repeat(5 * 1024 * 1024) });

        expect(response.status).toBe(413);
        expect(keymaster.newWallet).not.toHaveBeenCalled();
    });

    it('refuses a wallet over the wallet limit with 413', async () => {
        const { app, keymaster } = mountWallet(defaultConfig);

        const response = await request(app).put('/wallet').send(walletOfSize(32 * 1024 * 1024 + 1));

        expect(response.status).toBe(413);
        expect(keymaster.saveWallet).not.toHaveBeenCalled();
    });

    it('takes the limits from the configuration', async () => {
        const { app } = mountWallet({ jsonLimit: '1kb', walletLimit: '4kb' });

        expect((await request(app).put('/wallet').send(walletOfSize(2048))).status).toBe(200);
        expect((await request(app).put('/wallet').send(walletOfSize(8192))).status).toBe(413);
        expect((await request(app).post('/wallet/new').send({ mnemonic: 'x'.repeat(2048) })).status).toBe(413);
    });
});

describe('NIP-44 admin boundary', () => {
    it('requires admin auth, disables caching and preserves the error classification', async () => {
        const { createRequireAdminKey } = await import('../../services/keymaster/server/src/keymaster-admin.ts');
        const app = express();
        const nip44Decrypt = jest.fn(async () => 'result');
        app.use(express.json(), createRequireAdminKey({ adminApiKey: 'test' } as any),
            createNostrRouter({ getKeymaster: () => ({ nip44Decrypt }) } as any));
        const path = '/nostr/nip44/decrypt';
        await request(app).post(path).send({}).expect(401);
        expect(nip44Decrypt).not.toHaveBeenCalled();
        const call = () => request(app).post(path).set('X-Archon-Admin-Key', 'test')
            .send({ peer: 'a', ciphertext: 'payload', id: 'bob' });
        await call().expect('Cache-Control', 'no-store').expect(200, { result: 'result' });
        expect(nip44Decrypt).toHaveBeenCalledWith('a', 'payload', 'bob');
        nip44Decrypt.mockRejectedValueOnce(new InvalidParameterError('ciphertext'));
        await call().expect(400);
        nip44Decrypt.mockRejectedValueOnce(new UnknownIDError('bob'));
        await call().expect(404);
        nip44Decrypt.mockRejectedValueOnce(new Error('storage unavailable'));
        await call().expect(500);
    });
});

describe('the JSON limit of the Memeplex object routes', () => {
    function mount() {
        const app = express();
        app.use(jsonBodyParser(defaultConfig));
        app.all('/api/v1/{*rest}', (req, res) => { res.json({ size: JSON.stringify(req.body ?? null).length }); });
        return app;
    }

    function bodyOfSize(bytes: number) {
        return { object: { kind: 'paper' }, options: { pdf: 'A'.repeat(bytes) } };
    }

    it('reads sizes as the settings write them', () => {
        expect(sizeOf('4mb')).toBe(4 * 1024 * 1024);
        expect(sizeOf(' 10 MB ')).toBe(10 * 1024 * 1024);
        expect(sizeOf('512kb')).toBe(512 * 1024);
        expect(sizeOf('100')).toBe(100);
        expect(() => sizeOf('1.5mb')).toThrow('invalid size');
    });

    it('is the JSON limit plus two files of the upload limit in base64', () => {
        expect(memeplexLimit({ jsonLimit: '4mb', uploadLimit: '10mb' })).toBe(4 * 1024 * 1024 + 2 * Math.ceil(10 * 1024 * 1024 / 3) * 4);
        expect(memeplexLimit({ jsonLimit: '1kb', uploadLimit: '3b' })).toBe(1024 + 8);
    });

    it.each([
        ['POST', '/api/v1/memeplex/objects', true],
        ['PUT', '/api/v1/memeplex/objects/did:cid:x', true],
        ['POST', '/api/v1/memeplex/objects/did:cid:x/continue', true],
        ['PUT', '/api/v1/memeplex/objects', false],
        ['POST', '/api/v1/memeplex/objects/did:cid:x', false],
        ['POST', '/api/v1/memeplex/objects/did:cid:x/hand-over', false],
        ['PUT', '/api/v1/memeplex/objects/did:cid:x/continue', false],
        ['POST', '/api/v1/memeplex/grant-requests', false],
    ])('%s %s is a Memeplex object write: %s', (method, path, expected) => {
        expect(isMemeplexObjectWrite(method, path)).toBe(expected);
    });

    it('accepts a 20 MB body on the object routes', async () => {
        const app = mount();

        for (const [method, path] of [['post', '/api/v1/memeplex/objects'], ['put', '/api/v1/memeplex/objects/did:cid:x'], ['post', '/api/v1/memeplex/objects/did:cid:x/continue']] as const) {
            const response = await request(app)[method](path).send(bodyOfSize(20 * 1024 * 1024));

            expect(response.status).toBe(200);
        }
    });

    it('keeps the JSON limit on every other route', async () => {
        const app = mount();

        expect((await request(app).post('/api/v1/memeplex/objects/did:cid:x/hand-over').send(bodyOfSize(5 * 1024 * 1024))).status).toBe(413);
        expect((await request(app).post('/api/v1/memeplex/grant-requests').send(bodyOfSize(5 * 1024 * 1024))).status).toBe(413);
    });

    it('refuses a body past the object routes\' limit', async () => {
        const response = await request(mount()).post('/api/v1/memeplex/objects').send(bodyOfSize(memeplexLimit(defaultConfig)));

        expect(response.status).toBe(413);
    });
});

// The client's requests go through the real routers to the Keymaster method,
// so this shows what is actually sent, not what a mock of the client expects.
describe('keymaster routes for an identity named in place of the current one', () => {
    let server: import('http').Server;
    let client: KeymasterClient;
    let keymaster: any;

    beforeAll(async () => {
        const mounted = mount();
        keymaster = mounted.keymaster;
        const outer = express();
        outer.use('/api/v1', mounted.app);
        server = outer.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        const { port } = server.address() as import('net').AddressInfo;
        client = await KeymasterClient.create({ url: `http://127.0.0.1:${port}` });
    });

    afterAll(async () => {
        await new Promise(resolve => server.close(resolve));
    });

    const vc = { credentialSubject: { id: 'did:cid:subject' } } as any;

    it.each([
        ['bindCredential', () => client.bindCredential('did:cid:subject', { claims: { a: 1 }, identity: 'Herald' }), ['did:cid:subject', { claims: { a: 1 }, identity: 'Herald' }]],
        ['issueCredential', () => client.issueCredential(vc, { controller: 'Herald' }), [vc, { controller: 'Herald' }]],
        ['getCredential', () => client.getCredential('did:cid:cred', { identity: 'Herald' }), ['did:cid:cred', { identity: 'Herald' }]],
        ['getCredential', () => client.getCredential('did:cid:cred'), ['did:cid:cred', {}]],
        ['updateCredential', () => client.updateCredential('did:cid:cred', vc, { identity: 'Herald' }), ['did:cid:cred', vc, { identity: 'Herald' }]],
        ['updateCredential', () => client.updateCredential('did:cid:cred', vc), ['did:cid:cred', vc, {}]],
        ['createDmail', () => client.createDmail({ to: ['did:cid:bob'], cc: [], subject: 's', body: 'b' }, { registry: 'hyperswarm', controller: 'Herald' }), [{ to: ['did:cid:bob'], cc: [], subject: 's', body: 'b' }, { registry: 'hyperswarm', controller: 'Herald' }]],
        ['addDmailAttachment', () => client.addDmailAttachment('did:cid:dmail', 'a.txt', Buffer.from('a'), { identity: 'Herald' }), ['did:cid:dmail', 'a.txt', Buffer.from('a'), { identity: 'Herald' }]],
        ['addDmailAttachment', () => client.addDmailAttachment('did:cid:dmail', 'a.txt', Buffer.from('a')), ['did:cid:dmail', 'a.txt', Buffer.from('a'), {}]],
        ['sendDmail', () => client.sendDmail('did:cid:dmail', { identity: 'Herald' }), ['did:cid:dmail', { identity: 'Herald' }]],
        ['sendDmail', () => client.sendDmail('did:cid:dmail'), ['did:cid:dmail', {}]],
        ['listDmail', () => client.listDmail({ identity: 'Herald' }), [{ identity: 'Herald' }]],
        ['listDmail', () => client.listDmail(), [{}]],
        ['listDmail', () => client.listDmail({ identity: 'Herald', tag: 'unread' }), [{ identity: 'Herald', tag: 'unread' }]],
        ['fileDmail', () => client.fileDmail('did:cid:dmail', ['inbox'], { identity: 'Herald' }), ['did:cid:dmail', ['inbox'], { identity: 'Herald' }]],
        ['fileDmail', () => client.fileDmail('did:cid:dmail', ['inbox']), ['did:cid:dmail', ['inbox'], {}]],
        ['refreshNotices', () => client.refreshNotices({ identity: 'Herald' }), [{ identity: 'Herald' }]],
        ['refreshNotices', () => client.refreshNotices(), [{}]],
    ] as Array<[string, () => Promise<unknown>, unknown[]]>)('%s passes the identity it is given', async (name, call, args) => {
        keymaster[name].mockClear();
        await call();
        expect(keymaster[name]).toHaveBeenCalledWith(...args);
    });

    it('passes a repeated identity in a query on, so that it is refused', async () => {
        const { app, keymaster: km } = mount();
        await request(app).get('/dmail?identity=a&identity=b').expect(200);
        expect(km.listDmail).toHaveBeenCalledWith({ identity: ['a', 'b'] });
        await request(app).get('/dmail?tag=a&tag=b').expect(200);
        expect(km.listDmail).toHaveBeenCalledWith({ tag: ['a', 'b'] });
        await request(app).get('/credentials/held/did:cid:cred?identity=a&identity=b').expect(200);
        expect(km.getCredential).toHaveBeenCalledWith('did:cid:cred', { identity: ['a', 'b'] });
    });
});
