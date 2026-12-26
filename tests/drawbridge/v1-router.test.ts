import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

import { createV1Router } from '../../services/drawbridge/server/src/v1-router.ts';
import { createAuthMiddleware } from '../../services/drawbridge/server/src/middleware/auth.ts';
import type { L402Options } from '../../services/drawbridge/server/src/types.ts';
import defaultConfig from '../../services/drawbridge/server/src/config.ts';
import { labelLimiter, requestLabel } from '../../services/drawbridge/server/src/metrics-path.ts';
import { publicRateLimit } from '../../services/drawbridge/server/src/middleware/public-rate-limit.ts';
import { buildProxyBody } from '../../services/drawbridge/server/src/herald-proxy.ts';
import type { DrawbridgeStore } from '../../services/drawbridge/server/src/types.ts';

type Method = 'GET' | 'POST';

const adminKey = 'test-admin-key';

// A rate-limit store that counts requests in memory.
function countingStore(): DrawbridgeStore {
    const spent = new Map<string, number>();
    const charge = async (key: string, cost: number, max: number, windowSeconds: number) => {
        const used = (spent.get(key) ?? 0) + cost;
        spent.set(key, used);
        return { allowed: used <= max, remaining: Math.max(0, max - used), resetAt: Math.floor(Date.now() / 1000) + windowSeconds };
    };
    return {
        checkAndRecordRequest: (key: string, max: number, windowSeconds: number) => charge(key, 1, max, windowSeconds),
        checkAndRecordCost: charge,
    } as unknown as DrawbridgeStore;
}

function createMockGatekeeper() {
    return {
        isReady: jest.fn<any>().mockResolvedValue(true),
        getStatus: jest.fn<any>().mockResolvedValue({ dids: { total: 1 } }),
        listRegistries: jest.fn<any>().mockResolvedValue(['local']),
        createDID: jest.fn<any>().mockResolvedValue('did:cid:new'),
        generateDID: jest.fn<any>().mockResolvedValue('did:cid:generated'),
        getGenesis: jest.fn<any>().mockResolvedValue({ didDocument: { id: 'did:cid:abc' } }),
        resolveDID: jest.fn<any>().mockResolvedValue({ didDocument: { id: 'did:cid:abc' } }),
        getDIDs: jest.fn<any>().mockResolvedValue(['did:cid:abc']),
        exportDIDs: jest.fn<any>().mockResolvedValue([[{ did: 'did:cid:abc' }]]),
        addJSON: jest.fn<any>().mockResolvedValue('cid-json'),
        getJSON: jest.fn<any>().mockResolvedValue({ hello: 'world' }),
        addText: jest.fn<any>().mockResolvedValue('cid-text'),
        getText: jest.fn<any>().mockResolvedValue('hello'),
        addData: jest.fn<any>().mockResolvedValue('cid-data'),
        getData: jest.fn<any>().mockResolvedValue(Buffer.from('bytes')),
        addDataStream: jest.fn<any>().mockResolvedValue('cid-stream'),
        getDataStream: jest.fn(() => (async function* () { yield 'streamed'; })()),
        streamData: jest.fn(async (_cid: string, asked: { type?: string; filename?: string }) => ({
            status: 200,
            headers: {
                'content-type': asked.type ?? 'application/octet-stream',
                ...(asked.filename ? { 'content-disposition': `attachment; filename="${asked.filename}"` } : {}),
            } as Record<string, string>,
            body: (async function* () { yield 'streamed'; })(),
        })),
        getBlock: jest.fn<any>().mockResolvedValue({ hash: 'abc', height: 7 }),
        searchDocs: jest.fn<any>().mockResolvedValue(['did:cid:abc']),
        queryDocs: jest.fn<any>().mockResolvedValue(['did:cid:abc']),
        listEvents: jest.fn<any>().mockResolvedValue({ total: 1, events: [{ did: 'did:cid:abc' }] }),
        resolveVersions: jest.fn<any>().mockResolvedValue([[{ didDocument: { id: 'did:cid:abc' } }], []]),
        resolveVersionId: jest.fn<any>().mockResolvedValue({ didDocument: { id: 'did:cid:abc' }, didDocumentMetadata: { versionSequence: '2' } }),
        listChanges: jest.fn<any>().mockResolvedValue({ epoch: 'run-1', sequence: 3, changes: [{ did: 'did:cid:abc', sequence: 3 }] }),
        listControlledAssets: jest.fn<any>().mockResolvedValue({ assets: ['did:cid:asset'], next: 'did:cid:asset' }),
    };
}

function mount(overrides: {
    config?: Record<string, unknown>;
    didCommEndpoint?: string | null;
    l402Options?: L402Options;
    lightningRateLimit?: express.RequestHandler;
} = {}) {
    const gatekeeper = createMockGatekeeper();
    const config = { ...defaultConfig, adminApiKey: adminKey, ...overrides.config };
    const proxyLightningMediatorRequest = jest.fn<any>(async (_req: any, res: any) => {
        res.json({ proxied: true });
    });

    const app = express();
    // The route label of each finished request, as the server records it.
    const labels: string[] = [];
    const bounded = labelLimiter();
    app.use((req, res, next) => {
        res.on('finish', () => { labels.push(requestLabel(req, res, bounded)); });
        next();
    });
    app.use(express.json());
    // Mirror the parsers the real server installs, so text/binary bodies arrive
    // at the proxy routes the same way they do in production.
    app.use(express.text({ limit: '1mb' }));
    app.use(express.raw({ type: 'application/octet-stream', limit: '1mb' }));
    app.use('/api/v1', createV1Router({
        gatekeeper: gatekeeper as any,
        config: config as any,
        logger: { error: jest.fn(), info: jest.fn() } as any,
        l402Options: overrides.l402Options || {} as any,
        authMiddleware: overrides.l402Options ? createAuthMiddleware(overrides.l402Options) : [],
        getServiceVersion: () => '9.9.9',
        serviceCommit: 'abc1234',
        resolveDidCommEndpoint: async () => ('didCommEndpoint' in overrides
            ? overrides.didCommEndpoint!
            : 'https://drawbridge.test/didcomm'),
        lightningRateLimit: overrides.lightningRateLimit ?? ((_req, _res, next) => next()),
        proxyLightningMediatorRequest,
    }));

    return { app, gatekeeper, proxyLightningMediatorRequest, labels };
}

describe('drawbridge v1 unprotected routes', () => {
    it('reports readiness from the upstream gatekeeper', async () => {
        const { app, gatekeeper } = mount();

        const response = await request(app).get('/api/v1/ready');

        expect(response.status).toBe(200);
        expect(response.body).toBe(true);
        expect(gatekeeper.isReady).toHaveBeenCalled();
    });

    it('answers false rather than erroring when the upstream is unreachable', async () => {
        const { app, gatekeeper } = mount();
        gatekeeper.isReady = jest.fn<any>().mockRejectedValue(new Error('down'));

        const response = await request(app).get('/api/v1/ready');

        expect(response.status).toBe(200);
        expect(response.body).toBe(false);
    });

    it('reports the service version through the lazy getter', async () => {
        const { app } = mount();

        const response = await request(app).get('/api/v1/version');

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ version: '9.9.9', commit: 'abc1234' });
    });

    it('derives capabilities from which downstream URLs are configured', async () => {
        const all = mount({
            config: {
                didcommURL: 'http://didcomm',
                lightningMediatorURL: 'http://ln',
                heraldURL: 'http://herald',
                explorerURL: 'http://explorer',
                cashuMintURL: 'http://cashu-mint:8085',
                memeplexIndexerURL: 'http://memeplex-indexer:4233',
                memepoolURL: 'http://memepool:4237',
            },
        });
        await expect(request(all.app).get('/api/v1/capabilities')).resolves.toMatchObject({
            body: { didcomm: true, lightning: true, names: true, explorer: true, cashu: true, memeplex: true, memepool: true },
        });

        const none = mount({
            config: { didcommURL: '', lightningMediatorURL: '', heraldURL: '', explorerURL: '', cashuMintURL: '', memeplexIndexerURL: '', memepoolURL: '' },
        });
        await expect(request(none.app).get('/api/v1/capabilities')).resolves.toMatchObject({
            body: { didcomm: false, lightning: false, names: false, explorer: false, cashu: false, memeplex: false, memepool: false },
        });
    });

    it('advertises the public mint URL only for a configured mint behind an https public host', async () => {
        const mintUrl = async (config: Record<string, string>) =>
            (await request(mount({ config }).app).get('/api/v1/cashu-mint')).body;

        await expect(mintUrl({ cashuMintURL: 'http://cashu-mint:8085', publicHost: 'https://node.example/' }))
            .resolves.toEqual({ url: 'https://node.example/cashu' });
        // An http:// mint URL is refused by the wallet's https-only fetch, so
        // an http public host or the onion fallback is no mint at all.
        await expect(mintUrl({ cashuMintURL: 'http://cashu-mint:8085', publicHost: 'http://node.example' }))
            .resolves.toEqual({ url: null });
        await expect(mintUrl({ cashuMintURL: 'http://cashu-mint:8085', publicHost: '' }))
            .resolves.toEqual({ url: null });
        await expect(mintUrl({ cashuMintURL: '', publicHost: 'https://node.example' }))
            .resolves.toEqual({ url: null });
    });

    it('advertises the resolved DIDComm endpoint, or null when unresolvable', async () => {
        const resolved = mount();
        await expect(request(resolved.app).get('/api/v1/didcomm-endpoint')).resolves.toMatchObject({
            body: { endpoint: 'https://drawbridge.test/didcomm' },
        });

        const unresolved = mount({ didCommEndpoint: null });
        await expect(request(unresolved.app).get('/api/v1/didcomm-endpoint')).resolves.toMatchObject({
            body: { endpoint: null },
        });
    });

    it('wraps the upstream status and reports upstream failure as 502', async () => {
        const { app } = mount();
        const ok = await request(app).get('/api/v1/status');
        expect(ok.status).toBe(200);
        expect(ok.body).toMatchObject({ service: 'drawbridge', upstream: { dids: { total: 1 } } });

        const failing = mount();
        failing.gatekeeper.getStatus = jest.fn<any>().mockRejectedValue(new Error('down'));
        const bad = await request(failing.app).get('/api/v1/status');
        expect(bad.status).toBe(502);
        expect(bad.body).toEqual({ error: 'Upstream gatekeeper error' });
    });
});

describe('drawbridge v1 admin gating', () => {
    const adminRoutes: Array<[Method, string]> = [
        ['GET', '/api/v1/l402/status'],
        ['POST', '/api/v1/l402/revoke'],
        ['GET', '/api/v1/l402/payments/did:cid:abc'],
    ];

    it('rejects admin routes with no key, and answers 403 when none is configured', async () => {
        const configured = mount();
        for (const [method, path] of adminRoutes) {
            const call = method === 'GET'
                ? request(configured.app).get(path)
                : request(configured.app).post(path).send({});
            const response = await call;
            expect([path, response.status]).toEqual([path, 401]);
        }

        const unconfigured = mount({ config: { adminApiKey: '' } });
        const response = await request(unconfigured.app).get('/api/v1/l402/status');
        expect(response.status).toBe(403);
        expect(response.body).toEqual({ error: 'Admin API key not configured' });
    });

    it('passes a correct admin key through to the handler', async () => {
        // l402Options is a bare stub, so the handler beyond the gate fails — the
        // point here is that requireAdminKey called next() rather than 401ing.
        // The other L402 routes are deliberately not driven with a valid key:
        // their handlers are one-line delegations already covered at 100% by
        // l402-auth.test.ts, and calling them with a stub options object leaves
        // some of them never responding, which hangs Jest.
        const { app } = mount();

        const response = await request(app)
            .get('/api/v1/l402/status')
            .set('X-Archon-Admin-Key', adminKey);

        expect(response.status).not.toBe(401);
        expect(response.status).not.toBe(403);
    });

    it('rejects a wrong admin key without leaking length via timing', async () => {
        const { app } = mount();

        const short = await request(app).get('/api/v1/l402/status').set('X-Archon-Admin-Key', 'x');
        expect(short.status).toBe(401);
        expect(short.body).toEqual({ error: 'Invalid admin API key' });

        const sameLength = await request(app)
            .get('/api/v1/l402/status')
            .set('X-Archon-Admin-Key', 'x'.repeat(adminKey.length));
        expect(sameLength.status).toBe(401);
    });
});

describe('drawbridge v1 gatekeeper proxy routes', () => {
    it('forwards each call to the upstream gatekeeper', async () => {
        const { app, gatekeeper } = mount();

        await expect(request(app).get('/api/v1/registries')).resolves.toMatchObject({
            status: 200, body: ['local'],
        });

        const created = await request(app).post('/api/v1/did').send({ type: 'create' });
        expect(created.body).toBe('did:cid:new');
        expect(gatekeeper.createDID).toHaveBeenCalledWith({ type: 'create' });

        const genesis = await request(app).get('/api/v1/did/did:cid:abc/genesis');
        expect(genesis.body).toEqual({ didDocument: { id: 'did:cid:abc' } });
        expect(gatekeeper.getGenesis).toHaveBeenCalledWith('did:cid:abc');

        const generated = await request(app).post('/api/v1/did/generate').send({ type: 'create' });
        expect(generated.body).toBe('did:cid:generated');

        const dids = await request(app).post('/api/v1/dids').send({ resolve: true });
        expect(gatekeeper.getDIDs).toHaveBeenCalledWith({ resolve: true });
        expect(dids.status).toBe(200);

        const exported = await request(app).post('/api/v1/dids/export').send({ dids: ['did:cid:abc'] });
        expect(gatekeeper.exportDIDs).toHaveBeenCalledWith(['did:cid:abc']);
        expect(exported.status).toBe(200);
    });

    it('passes resolve options through only when present', async () => {
        const { app, gatekeeper } = mount();

        await request(app).get('/api/v1/did/did:cid:abc');
        expect(gatekeeper.resolveDID).toHaveBeenCalledWith('did:cid:abc', undefined);

        await request(app).get('/api/v1/did/did:cid:abc?confirm=true&verify=false&versionSequence=2');
        expect(gatekeeper.resolveDID).toHaveBeenLastCalledWith('did:cid:abc', {
            versionSequence: 2,
            confirm: true,
            verify: false,
        });
    });

    it('serves IPFS reads and writes', async () => {
        const { app, gatekeeper } = mount();

        await expect(request(app).post('/api/v1/ipfs/json').send({ a: 1 })).resolves.toMatchObject({ status: 200 });
        await expect(request(app).get('/api/v1/ipfs/json/cid')).resolves.toMatchObject({
            body: { hello: 'world' },
        });
        await expect(request(app).get('/api/v1/ipfs/text/cid')).resolves.toMatchObject({ text: 'hello' });

        const data = await request(app).get('/api/v1/ipfs/data/cid');
        expect(data.headers['content-type']).toContain('application/octet-stream');

        const streamed = await request(app).get('/api/v1/ipfs/stream/cid?filename=x.txt&type=text/plain');
        expect(streamed.headers['content-disposition']).toContain('x.txt');
        expect(streamed.text).toBe('streamed');

        expect(gatekeeper.addJSON).toHaveBeenCalled();
    });

    it('passes on the most a caller would have read of a CID, and the Gatekeeper\'s refusal of more', async () => {
        const { app, gatekeeper } = mount();

        await request(app).get('/api/v1/ipfs/text/cid').query({ limit: 500 });
        expect(gatekeeper.getText).toHaveBeenLastCalledWith('cid', 500);
        await request(app).get('/api/v1/ipfs/data/cid').query({ limit: 500 });
        expect(gatekeeper.getData).toHaveBeenLastCalledWith('cid', 500);
        // With none asked for, the Gatekeeper's own limit holds.
        await request(app).get('/api/v1/ipfs/text/cid');
        expect(gatekeeper.getText).toHaveBeenLastCalledWith('cid', undefined);

        // What the Gatekeeper refuses for its size is the caller's to know.
        gatekeeper.getText.mockRejectedValue({ error: 'Content too large', limit: 500 });
        gatekeeper.getData.mockRejectedValue({ error: 'Content too large', limit: 500 });
        for (const path of ['/api/v1/ipfs/text/cid', '/api/v1/ipfs/data/cid']) {
            const refused = await request(app).get(path).query({ limit: 500 });

            expect(refused.status).toBe(413);
            expect(refused.body).toStrictEqual({ error: 'Content too large', limit: 500 });
        }

        // Any other failure is the node's, as before.
        gatekeeper.getText.mockRejectedValue(new Error('boom'));
        expect((await request(app).get('/api/v1/ipfs/text/cid')).status).toBe(502);
    });

    it('refuses a limit that is no number of bytes, and asks the Gatekeeper nothing', async () => {
        const { app, gatekeeper } = mount();

        for (const limit of ['-1', '1mb', 'ten', '']) {
            expect((await request(app).get('/api/v1/ipfs/text/cid').query({ limit })).status).toBe(400);
            expect((await request(app).get('/api/v1/ipfs/data/cid').query({ limit })).status).toBe(400);
        }
        expect(gatekeeper.getText).not.toHaveBeenCalled();
        expect(gatekeeper.getData).not.toHaveBeenCalled();
    });

    // Gatekeeper answers with the bare CID. A client reading the body as text, as the
    // Python Keymaster does, would otherwise store the quotes as part of the CID.
    it('answers IPFS writes with the bare CID, as Gatekeeper does', async () => {
        const { app } = mount();

        const json = await request(app).post('/api/v1/ipfs/json').send({ a: 1 });
        expect(json.text).toBe('cid-json');

        const text = await request(app).post('/api/v1/ipfs/text').set('Content-Type', 'text/plain').send('hello');
        expect(text.text).toBe('cid-text');

        const data = await request(app).post('/api/v1/ipfs/data').set('Content-Type', 'application/octet-stream').send(Buffer.from('bytes'));
        expect(data.text).toBe('cid-data');
    });

    it('writes text, binary, and streamed payloads upstream', async () => {
        const { app, gatekeeper } = mount();

        const text = await request(app)
            .post('/api/v1/ipfs/text')
            .set('Content-Type', 'text/plain')
            .send('hello');
        expect(text.status).toBe(200);
        expect(gatekeeper.addText).toHaveBeenCalledWith('hello');

        const data = await request(app)
            .post('/api/v1/ipfs/data')
            .set('Content-Type', 'application/octet-stream')
            .send(Buffer.from('bytes'));
        expect(data.status).toBe(200);
        expect(gatekeeper.addData).toHaveBeenCalledWith(Buffer.from('bytes'));

        const streamed = await request(app)
            .post('/api/v1/ipfs/stream')
            .set('Content-Type', 'application/octet-stream')
            .send(Buffer.from('bytes'));
        expect(streamed.status).toBe(200);
        expect(streamed.text).toBe('cid-stream');
        expect(gatekeeper.addDataStream).toHaveBeenCalled();
    });

    it('reports a mid-stream read failure as 502', async () => {
        const { app, gatekeeper } = mount();
        gatekeeper.streamData = jest.fn(async () => ({
            status: 200,
            headers: { 'content-type': 'application/octet-stream' },
            body: (async function* () {
                throw new Error('stream died');
                // eslint-disable-next-line no-unreachable
                yield 'never';
            })(),
        })) as any;

        const response = await request(app).get('/api/v1/ipfs/stream/cid');

        expect(response.status).toBe(502);
    });

    it('answers 404 when IPFS data is missing', async () => {
        const { app, gatekeeper } = mount();
        gatekeeper.getData = jest.fn<any>().mockResolvedValue(null);

        const response = await request(app).get('/api/v1/ipfs/data/cid');

        expect(response.status).toBe(404);
    });

    it('parses a numeric blockId but passes a hash through unchanged', async () => {
        const { app, gatekeeper } = mount();

        await request(app).get('/api/v1/block/local/latest');
        expect(gatekeeper.getBlock).toHaveBeenCalledWith('local');

        await request(app).get('/api/v1/block/local/42');
        expect(gatekeeper.getBlock).toHaveBeenLastCalledWith('local', 42);

        await request(app).get('/api/v1/block/local/abc123');
        expect(gatekeeper.getBlock).toHaveBeenLastCalledWith('local', 'abc123');
    });

    it('serves search and structured query', async () => {
        const { app, gatekeeper } = mount();

        await request(app).get('/api/v1/search?q=hello');
        expect(gatekeeper.searchDocs).toHaveBeenCalledWith('hello');

        await request(app).post('/api/v1/query').send({ where: { type: 'notice' } });
        expect(gatekeeper.queryDocs).toHaveBeenCalledWith({ type: 'notice' });

        // Without a `where` wrapper the whole body is treated as the query.
        await request(app).post('/api/v1/query').send({ type: 'notice' });
        expect(gatekeeper.queryDocs).toHaveBeenLastCalledWith({ type: 'notice' });
    });

    it('lists events, passing parameters through and upstream 400s back', async () => {
        const { app, gatekeeper } = mount();

        const listed = await request(app).get('/api/v1/events?registry=local&limit=10&offset=20&after=2026-01-01T00:00:00Z');
        expect(listed.status).toBe(200);
        expect(listed.body).toStrictEqual({ total: 1, events: [{ did: 'did:cid:abc' }] });
        expect(gatekeeper.listEvents).toHaveBeenLastCalledWith({
            after: '2026-01-01T00:00:00Z', before: undefined, registry: 'local', limit: 10, offset: 20,
        });

        // Repeated or non-digit values stay invalid for the gatekeeper to reject.
        await request(app).get('/api/v1/events?registry=a&registry=b&limit=1e1');
        expect(gatekeeper.listEvents).toHaveBeenLastCalledWith({
            after: undefined, before: undefined, registry: '', limit: NaN, offset: undefined,
        });

        gatekeeper.listEvents.mockRejectedValueOnce({ error: 'Invalid parameter: limit' });
        const rejected = await request(app).get('/api/v1/events?limit=0');
        expect(rejected.status).toBe(400);
        expect(rejected.body).toStrictEqual({ error: 'Invalid parameter: limit' });

        gatekeeper.listEvents.mockRejectedValueOnce('connect ECONNREFUSED');
        expect((await request(app).get('/api/v1/events')).status).toBe(502);
    });

    it('resolves versions, passing the DIDs through and upstream 400s back', async () => {
        const { app, gatekeeper } = mount();

        const resolved = await request(app).post('/api/v1/dids/versions').send({ dids: ['did:cid:abc', 'did:cid:mock'] });
        expect(resolved.status).toBe(200);
        expect(resolved.body).toStrictEqual([[{ didDocument: { id: 'did:cid:abc' } }], []]);
        expect(gatekeeper.resolveVersions).toHaveBeenLastCalledWith(['did:cid:abc', 'did:cid:mock']);

        gatekeeper.resolveVersions.mockRejectedValueOnce({ error: 'Invalid parameter: dids' });
        const rejected = await request(app).post('/api/v1/dids/versions').send({});
        expect(rejected.status).toBe(400);
        expect(rejected.body).toStrictEqual({ error: 'Invalid parameter: dids' });

        // The client would send a longer list in batches, so Drawbridge refuses it.
        gatekeeper.resolveVersions.mockClear();
        const tooMany = await request(app).post('/api/v1/dids/versions')
            .send({ dids: Array.from({ length: 101 }, (_, i) => `did:cid:d${i}`) });
        expect([tooMany.status, tooMany.body]).toStrictEqual([400, { error: 'Invalid parameter: dids' }]);
        expect(gatekeeper.resolveVersions).not.toHaveBeenCalled();

        // The client would ask for a repeated DID once, so Drawbridge refuses it.
        const repeated = await request(app).post('/api/v1/dids/versions')
            .send({ dids: ['did:cid:d0', 'did:cid:d1', 'did:cid:d0'] });
        expect([repeated.status, repeated.body]).toStrictEqual([400, { error: 'Invalid parameter: dids' }]);
        expect(gatekeeper.resolveVersions).not.toHaveBeenCalled();

        const atLimit = Array.from({ length: 100 }, (_, i) => `did:cid:d${i}`);
        await request(app).post('/api/v1/dids/versions').send({ dids: atLimit });
        expect(gatekeeper.resolveVersions).toHaveBeenLastCalledWith(atLimit);

        gatekeeper.resolveVersions.mockRejectedValueOnce('connect ECONNREFUSED');
        expect((await request(app).post('/api/v1/dids/versions').send({ dids: [] })).status).toBe(502);
    });

    it('resolves a version by its version ID, and refuses resolution options as the gatekeeper does', async () => {
        const { app, gatekeeper } = mount();

        const resolved = await request(app).get('/api/v1/versions/bagaaieraversion');
        expect(resolved.status).toBe(200);
        expect(resolved.body).toStrictEqual({ didDocument: { id: 'did:cid:abc' }, didDocumentMetadata: { versionSequence: '2' } });
        expect(gatekeeper.resolveVersionId).toHaveBeenLastCalledWith('bagaaieraversion');

        // Decoded once, and passed on as one value.
        await request(app).get('/api/v1/versions/a%2F..%2Fb');
        expect(gatekeeper.resolveVersionId).toHaveBeenLastCalledWith('a/../b');

        gatekeeper.resolveVersionId.mockClear();
        for (const query of ['versionSequence=1', 'versionTime=2026-01-01T00:00:00Z', 'versionId=x', 'confirm=true', 'verify=true']) {
            const refused = await request(app).get(`/api/v1/versions/bagaaieraversion?${query}`);
            expect([query, refused.status, refused.body]).toStrictEqual([
                query, 200, { didResolutionMetadata: { error: 'invalidOptions' }, didDocument: {}, didDocumentMetadata: {} },
            ]);
        }
        expect(gatekeeper.resolveVersionId).not.toHaveBeenCalled();
    });

    it('labels a version read by its route, not by the version ID', async () => {
        const { app, labels } = mount();

        await request(app).get('/api/v1/versions/bagaaierasomeversion');
        await request(app).get('/api/v1/versions/bagaaieraanotherversion?confirm=true');

        expect(labels).toStrictEqual(['/api/v1/versions/:versionId', '/api/v1/versions/:versionId']);
    });

    it('lists changes, passing parameters through and upstream 400s back', async () => {
        const { app, gatekeeper } = mount();

        const listed = await request(app).get('/api/v1/changes?since=2&limit=10');
        expect(listed.status).toBe(200);
        expect(listed.body).toStrictEqual({ epoch: 'run-1', sequence: 3, changes: [{ did: 'did:cid:abc', sequence: 3 }] });
        expect(gatekeeper.listChanges).toHaveBeenLastCalledWith({ since: 2, limit: 10 });

        // With no sequence the gatekeeper is asked for none, not for zero.
        await request(app).get('/api/v1/changes');
        expect(gatekeeper.listChanges).toHaveBeenLastCalledWith({ since: undefined, limit: undefined });

        // Repeated or non-digit values stay invalid for the gatekeeper to reject.
        await request(app).get('/api/v1/changes?since=1&since=2&limit=1e1');
        expect(gatekeeper.listChanges).toHaveBeenLastCalledWith({ since: NaN, limit: NaN });

        gatekeeper.listChanges.mockRejectedValueOnce({ error: 'Invalid parameter: since' });
        const rejected = await request(app).get('/api/v1/changes?since=-1');
        expect(rejected.status).toBe(400);
        expect(rejected.body).toStrictEqual({ error: 'Invalid parameter: since' });

        gatekeeper.listChanges.mockRejectedValueOnce('connect ECONNREFUSED');
        expect((await request(app).get('/api/v1/changes')).status).toBe(502);
    });

    it('lists the assets of a controller, passing the page on for the gatekeeper to check', async () => {
        const { app, gatekeeper, labels } = mount();

        const listed = await request(app).get('/api/v1/controllers/did:cid:owner/assets?after=did:cid:a&limit=10');
        expect(listed.status).toBe(200);
        expect(listed.body).toStrictEqual({ assets: ['did:cid:asset'], next: 'did:cid:asset' });
        expect(gatekeeper.listControlledAssets).toHaveBeenLastCalledWith('did:cid:owner', { after: 'did:cid:a', limit: 10 });

        await request(app).get('/api/v1/controllers/did:cid:owner/assets');
        expect(gatekeeper.listControlledAssets).toHaveBeenLastCalledWith('did:cid:owner', {});

        // Repeated or non-digit values stay invalid for the gatekeeper to reject.
        await request(app).get('/api/v1/controllers/did:cid:owner/assets?after=a&after=b&limit=1e1');
        expect(gatekeeper.listControlledAssets).toHaveBeenLastCalledWith('did:cid:owner', { after: '', limit: NaN });

        gatekeeper.listControlledAssets.mockRejectedValueOnce({ error: 'Invalid parameter: limit' });
        const rejected = await request(app).get('/api/v1/controllers/did:cid:owner/assets?limit=0');
        expect(rejected.status).toBe(400);
        expect(rejected.body).toStrictEqual({ error: 'Invalid parameter: limit' });

        gatekeeper.listControlledAssets.mockRejectedValueOnce('connect ECONNREFUSED');
        expect((await request(app).get('/api/v1/controllers/did:cid:owner/assets')).status).toBe(502);

        expect(new Set(labels)).toStrictEqual(new Set(['/api/v1/controllers/:did/assets']));
    });

    it('reports any upstream gatekeeper failure as 502', async () => {
        const { app, gatekeeper } = mount();
        for (const method of Object.keys(gatekeeper) as Array<keyof typeof gatekeeper>) {
            if (method === 'isReady') continue; // /ready deliberately swallows failures
            (gatekeeper as any)[method] = jest.fn<any>().mockRejectedValue(new Error('upstream down'));
        }

        const calls: Array<[string, () => request.Test]> = [
            ['registries', () => request(app).get('/api/v1/registries')],
            ['did', () => request(app).post('/api/v1/did').send({})],
            ['did/generate', () => request(app).post('/api/v1/did/generate').send({})],
            ['did/:did', () => request(app).get('/api/v1/did/did:cid:abc')],
            ['dids', () => request(app).post('/api/v1/dids').send({})],
            ['dids/export', () => request(app).post('/api/v1/dids/export').send({})],
            ['dids/versions', () => request(app).post('/api/v1/dids/versions').send({ dids: [] })],
            ['versions/:versionId', () => request(app).get('/api/v1/versions/bagaaieraversion')],
            ['controllers/:did/assets', () => request(app).get('/api/v1/controllers/did:cid:abc/assets')],
            ['ipfs/json', () => request(app).post('/api/v1/ipfs/json').send({})],
            ['ipfs/json/:cid', () => request(app).get('/api/v1/ipfs/json/cid')],
            ['ipfs/text', () => request(app).post('/api/v1/ipfs/text').send({})],
            ['ipfs/text/:cid', () => request(app).get('/api/v1/ipfs/text/cid')],
            ['ipfs/data', () => request(app).post('/api/v1/ipfs/data').send({})],
            ['ipfs/data/:cid', () => request(app).get('/api/v1/ipfs/data/cid')],
            ['ipfs/stream', () => request(app).post('/api/v1/ipfs/stream').send({})],
            ['block latest', () => request(app).get('/api/v1/block/local/latest')],
            ['block by id', () => request(app).get('/api/v1/block/local/7')],
            ['search', () => request(app).get('/api/v1/search?q=x')],
            ['query', () => request(app).post('/api/v1/query').send({})],
            ['status', () => request(app).get('/api/v1/status')],
        ];

        for (const [label, call] of calls) {
            const response = await call();
            expect([label, response.status]).toEqual([label, 502]);
        }
    });
});

describe('drawbridge v1 lightning proxy', () => {
    it('answers 501 when no lightning mediator is configured', async () => {
        const { app, proxyLightningMediatorRequest } = mount({ config: { lightningMediatorURL: '' } });

        const response = await request(app).get('/api/v1/lightning/balance');

        expect(response.status).toBe(501);
        expect(response.body).toEqual({ error: 'Lightning is not enabled on this node' });
        expect(proxyLightningMediatorRequest).not.toHaveBeenCalled();
    });

    it('delegates to the mediator proxy when configured', async () => {
        const { app, proxyLightningMediatorRequest } = mount({
            config: { lightningMediatorURL: 'http://lightning-mediator:4224' },
        });

        const response = await request(app).get('/api/v1/lightning/balance');

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ proxied: true });
        expect(proxyLightningMediatorRequest).toHaveBeenCalled();
    });

    // The mediator reads the proof of control of the DID from the body of an
    // unpublish, so a DELETE has to carry its JSON body upstream.
    it('passes on the body of an unpublish request', async () => {
        const { app, proxyLightningMediatorRequest } = mount({
            config: { lightningMediatorURL: 'http://lightning-mediator:4224' },
        });
        const proof = { type: 'DataIntegrityProof', proofValue: 'signature' };

        const response = await request(app).delete('/api/v1/lightning/publish/bagaaierasuffix').send({ proof });

        expect(response.status).toBe(200);
        const [req] = proxyLightningMediatorRequest.mock.calls[0] as [express.Request];
        expect(req.method).toBe('DELETE');
        expect(JSON.parse(buildProxyBody(req) as string)).toEqual({ proof });
    });

    it('refuses requests over the rate limit before they reach the mediator', async () => {
        const { app, proxyLightningMediatorRequest } = mount({
            config: { lightningMediatorURL: 'http://lightning-mediator:4224' },
            lightningRateLimit: publicRateLimit({
                store: countingStore(),
                name: 'lightning',
                readPerSourceMax: 2,
                readGlobalMax: 2,
                windowSeconds: 60,
            }),
        });
        const publish = () => request(app).post('/api/v1/lightning/publish').send({ did: 'did:cid:alice', invoiceKey: 'k' });

        expect((await publish()).status).toBe(200);
        expect((await publish()).status).toBe(200);
        const refused = await publish();

        expect(refused.status).toBe(429);
        expect(refused.headers['retry-after']).toBeDefined();
        expect(proxyLightningMediatorRequest).toHaveBeenCalledTimes(2);
    });

    it('does not limit requests that carry the admin key, and limits a wrong key', async () => {
        const { app, proxyLightningMediatorRequest } = mount({
            config: { lightningMediatorURL: 'http://lightning-mediator:4224' },
            lightningRateLimit: publicRateLimit({
                store: countingStore(),
                name: 'lightning',
                readPerSourceMax: 1,
                readGlobalMax: 1,
                windowSeconds: 60,
            }),
        });
        const balance = (key: string) => request(app).get('/api/v1/lightning/balance').set('x-archon-admin-key', key);

        for (let i = 0; i < 3; i++) {
            expect((await balance(adminKey)).status).toBe(200);
        }
        expect((await balance('wrong-key')).status).toBe(200);
        expect((await balance('wrong-key')).status).toBe(429);
        expect(proxyLightningMediatorRequest).toHaveBeenCalledTimes(4);
    });

    it('reports a proxy failure as 502', async () => {
        const { app, proxyLightningMediatorRequest } = mount({
            config: { lightningMediatorURL: 'http://lightning-mediator:4224' },
        });
        proxyLightningMediatorRequest.mockRejectedValue(new Error('mediator down'));

        const response = await request(app).get('/api/v1/lightning/balance');

        expect(response.status).toBe(502);
        expect(response.body).toEqual({ error: 'Upstream lightning mediator error' });
    });
});

// Exercise the production router and auth chain; successful internal requests
// must not need a Lightning mediator or Redis payment store.
describe('Drawbridge internal L402 exemption', () => {
    it.each([
        ['post', '/api/v1/did', 'createDID', { type: 'create' }, 'did:cid:new'],
        ['post', '/api/v1/ipfs/json', 'addJSON', { hello: 'world' }, 'cid-json'],
        ['get', '/api/v1/registries', 'listRegistries', undefined, ['local']],
    ] as const)('allows an authenticated internal %s %s', async (method, path, upstream, body, expected) => {
        const onAdminBypass = jest.fn();
        const { app, gatekeeper } = mount({ l402Options: {
            adminApiKey: adminKey, hooks: { onAdminBypass },
            rootSecret: 'test-secret', location: 'http://drawbridge.test',
            lightningMediatorUrl: 'http://unavailable.test',
            defaults: { amountSat: 10, expirySeconds: 3600, scopes: [] },
            rateLimitRequests: 100, rateLimitWindowSeconds: 60,
            store: {} as L402Options['store'],
        } });
        const call = request(app)[method](path).set('X-Archon-Admin-Key', adminKey);
        const response = await (body ? call.send(body) : call);
        expect(response.status).toBe(200);
        expect(path.includes('/ipfs/') ? response.text : response.body).toEqual(expected);
        expect(gatekeeper[upstream]).toHaveBeenCalledTimes(1);
        expect(onAdminBypass).toHaveBeenCalledTimes(1);
    });
});
