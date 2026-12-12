import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { createV1Router } from '../../services/gatekeeper/server/src/v1-router.ts';
import { checkAdminApiKey, MIN_ADMIN_API_KEY_LENGTH } from '../../services/gatekeeper/server/src/v1-admin.ts';
import defaultConfig from '../../services/gatekeeper/server/src/config.js';
import { sizeOf } from '../../services/gatekeeper/server/src/v1-ipfs-router.ts';
import { ContentTooLargeError, QueueFullError } from '@didcid/common/errors';

const adminKey = 'test-admin-key';
const testConfig = {
    ...defaultConfig,
    adminApiKey: adminKey,
    fallbackURL: '',
    confirmFallbackURL: '',
    jsonLimit: '1mb',
    uploadLimit: '1mb',
    downloadLimit: '1mb',
};

function streamChunks(chunks: Array<Buffer | string>) {
    return (async function* () {
        for (const chunk of chunks) {
            yield chunk;
        }
    })();
}

function createMockGatekeeper() {
    return {
        createDID: jest.fn<any>().mockResolvedValue('did:cid:new'),
        updateDID: jest.fn<any>().mockResolvedValue(true),
        generateDID: jest.fn<any>().mockResolvedValue('did:cid:generated'),
        resolveDID: jest.fn<any>().mockResolvedValue({ didDocument: { id: 'did:cid:abc' }, didResolutionMetadata: {} }),
        getDIDs: jest.fn<any>().mockResolvedValue(['did:cid:abc']),
        removeDIDs: jest.fn<any>().mockResolvedValue(true),
        exportDIDs: jest.fn<any>().mockResolvedValue([[{ did: 'did:cid:abc' }]]),
        importDIDs: jest.fn<any>().mockResolvedValue({ queued: 1, processed: 0, rejected: 0, total: 1 }),
        exportBatch: jest.fn<any>().mockResolvedValue([{ did: 'did:cid:abc' }]),
        importBatch: jest.fn<any>().mockResolvedValue({ queued: 1, processed: 0, rejected: 0, total: 1 }),
        importRelayedBatch: jest.fn<any>().mockResolvedValue({ queued: 1, processed: 0, rejected: 0, total: 1 }),
        importBatchByCids: jest.fn<any>().mockResolvedValue({ queued: 1, processed: 0, rejected: 0, total: 1 }),
        getQueue: jest.fn<any>().mockResolvedValue([{ type: 'create' }]),
        clearQueue: jest.fn<any>().mockResolvedValue([]),
        listRegistries: jest.fn<any>().mockResolvedValue(['local', 'pin']),
        resetDb: jest.fn<any>().mockResolvedValue(undefined),
        verifyDb: jest.fn<any>().mockResolvedValue({ total: 1, verified: 1, expired: 0, invalid: 0 }),
        processEvents: jest.fn<any>().mockResolvedValue({ added: 1, merged: 0, rejected: 0, pending: 0 }),
        addJSON: jest.fn<any>().mockResolvedValue('cid-json'),
        getGenesis: jest.fn<any>().mockResolvedValue({ didDocument: { id: 'did:cid:test' }, didDocumentData: { batch: { version: 1, ops: ['cid'] } } }),
        getJSON: jest.fn<any>().mockResolvedValue({ hello: 'world' }),
        addText: jest.fn<any>().mockResolvedValue('cid-text'),
        getText: jest.fn<any>().mockResolvedValue('hello'),
        addData: jest.fn<any>().mockResolvedValue('cid-data'),
        getData: jest.fn<any>().mockResolvedValue(Buffer.from('bytes')),
        addDataStream: jest.fn<any>().mockResolvedValue('cid-stream'),
        getDataStream: jest.fn<any>().mockReturnValue(streamChunks(['streamed'])),
        rewindRegistry: jest.fn<any>().mockResolvedValue(true),
        getBlock: jest.fn<any>().mockResolvedValue({ hash: 'abc', height: 7, time: 123 }),
        addBlock: jest.fn<any>().mockResolvedValue(true),
        searchDocs: jest.fn<any>().mockResolvedValue(['did:cid:abc']),
        queryDocs: jest.fn<any>().mockResolvedValue(['did:cid:abc']),
        checkDIDs: jest.fn<any>().mockResolvedValue({
            total: 0,
            byType: { agents: 0, assets: 0, confirmed: 0, unconfirmed: 0, ephemeral: 0, invalid: 0 },
            byRegistry: {},
            byVersion: {},
            eventsQueue: [],
        }),
    };
}

function mount(configOverrides: Record<string, unknown> = {}) {
    const gatekeeper = createMockGatekeeper();
    const config = { ...testConfig, ...configOverrides };
    const app = express();
    app.use(express.json({ limit: config.jsonLimit }));
    app.use('/api/v1', createV1Router({
        gatekeeper: gatekeeper as any,
        config: config as any,
        logger: { error: jest.fn() } as any,
        isReady: () => true,
        getStatus: async () => ({
            uptimeSeconds: 0,
            dids: {
                total: 0,
                byType: { agents: 0, assets: 0, confirmed: 0, unconfirmed: 0, ephemeral: 0, invalid: 0 },
                byRegistry: {},
                byVersion: {},
                eventsQueue: [],
            },
            memoryUsage: {},
        }),
        didOperationsTotal: { inc: jest.fn() } as any,
    }));

    return { app, gatekeeper };
}

const boom = () => jest.fn<() => Promise<never>>().mockRejectedValue(new Error('boom'));

describe('/api/v1 route handlers', () => {
    it('serves health, version, status, and registry routes without bootstrapping the service', async () => {
        const { app, gatekeeper } = mount();

        await expect(request(app).get('/api/v1/ready')).resolves.toMatchObject({ status: 200, body: true });

        const version = await request(app).get('/api/v1/version');
        expect(version.status).toBe(200);
        expect(version.body.version).toEqual(expect.any(String));
        expect(version.body.commit).toEqual(expect.any(String));

        const status = await request(app).get('/api/v1/status');
        expect(status.status).toBe(200);
        expect(status.body.dids.total).toBe(0);

        const registries = await request(app).get('/api/v1/registries');
        expect(registries.status).toBe(200);
        expect(registries.body).toEqual(['local', 'pin']);
        expect(gatekeeper.listRegistries).toHaveBeenCalled();
    });

    it('routes DID creation, generation, listing, and resolution through the injected gatekeeper', async () => {
        const { app, gatekeeper } = mount();
        const op = { type: 'create', registration: { registry: 'local' } };

        const create = await request(app).post('/api/v1/did').send(op);
        expect(create.status).toBe(200);
        expect(create.body).toBe('did:cid:new');
        expect(gatekeeper.createDID).toHaveBeenCalledWith(op);

        const generate = await request(app).post('/api/v1/did/generate').send(op);
        expect(generate.status).toBe(200);
        expect(generate.body).toBe('did:cid:generated');
        expect(gatekeeper.generateDID).toHaveBeenCalledWith(op);

        const resolved = await request(app).get('/api/v1/did/did:cid:abc?versionSequence=2&confirm=true&verify=true');
        expect(resolved.status).toBe(200);
        expect(gatekeeper.resolveDID).toHaveBeenCalledWith('did:cid:abc', {
            versionSequence: 2,
            confirm: true,
            verify: true,
        });

        const dids = await request(app).post('/api/v1/dids').send({ resolve: true });
        expect(dids.status).toBe(200);
        expect(dids.body).toEqual(['did:cid:abc']);
        expect(gatekeeper.getDIDs).toHaveBeenCalledWith({ resolve: true });
    });

    it('enforces the admin key on protected routes and passes through when authorized', async () => {
        const { app, gatekeeper } = mount();

        const rejected = await request(app).get('/api/v1/queue/local');
        expect(rejected.status).toBe(401);
        expect(gatekeeper.getQueue).not.toHaveBeenCalled();

        const accepted = await request(app)
            .get('/api/v1/queue/local')
            .set('X-Archon-Admin-Key', adminKey);
        expect(accepted.status).toBe(200);
        expect(accepted.body).toEqual([{ type: 'create' }]);
        expect(gatekeeper.getQueue).toHaveBeenCalledWith('local');

        const processed = await request(app)
            .post('/api/v1/events/process')
            .set('X-Archon-Admin-Key', adminKey);
        expect(processed.status).toBe(200);
        expect(gatekeeper.processEvents).toHaveBeenCalled();
    });

    it('retrieves genesis publicly without resolving or importing it', async () => {
        const { app, gatekeeper } = mount();
        const response = await request(app).get('/api/v1/did/did:cid:test/genesis');
        expect(response.status).toBe(200);
        expect(response.body.didDocument.id).toBe('did:cid:test');
        expect(gatekeeper.getGenesis).toHaveBeenCalledWith('did:cid:test');
        expect(gatekeeper.resolveDID).not.toHaveBeenCalled();
        expect(gatekeeper.importBatch).not.toHaveBeenCalled();
        gatekeeper.getGenesis.mockRejectedValueOnce(new Error('Genesis unavailable'));
        expect((await request(app).get('/api/v1/did/did:cid:test/genesis')).status).toBe(500);
    });

    it('exercises IPFS body parsing and retrieval routes', async () => {
        const { app, gatekeeper } = mount();

        const json = await request(app).post('/api/v1/ipfs/json').send({ hello: 'world' });
        expect(json.status).toBe(200);
        expect(json.text).toBe('cid-json');
        expect(gatekeeper.addJSON).toHaveBeenCalledWith({ hello: 'world' });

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

        const streamed = await request(app).get('/api/v1/ipfs/stream/cid-stream?type=text/plain&filename=test.txt');
        expect(streamed.status).toBe(200);
        expect(streamed.text).toBe('streamed');
        expect(streamed.headers['content-disposition']).toContain('test.txt');
    });

    it('routes block, search, and structured query endpoints', async () => {
        const { app, gatekeeper } = mount();

        const latest = await request(app).get('/api/v1/block/local/latest');
        expect(latest.status).toBe(200);
        expect(gatekeeper.getBlock).toHaveBeenCalledWith('local');

        const byHeight = await request(app).get('/api/v1/block/local/7');
        expect(byHeight.status).toBe(200);
        expect(gatekeeper.getBlock).toHaveBeenCalledWith('local', 7);

        const search = await request(app).get('/api/v1/search?q=hello');
        expect(search.status).toBe(200);
        expect(gatekeeper.searchDocs).toHaveBeenCalledWith('hello');

        const badQuery = await request(app).post('/api/v1/query').send({});
        expect(badQuery.status).toBe(400);

        const query = await request(app).post('/api/v1/query').send({ where: { type: 'notice' } });
        expect(query.status).toBe(200);
        expect(gatekeeper.queryDocs).toHaveBeenCalledWith({ type: 'notice' });
    });
});

describe('/api/v1 sync routes', () => {
    const admin = (req: request.Test) => req.set('X-Archon-Admin-Key', adminKey);

    it('routes batch export, import, and import-by-cids through the gatekeeper', async () => {
        const { app, gatekeeper } = mount();

        const exported = await admin(request(app).post('/api/v1/batch/export')).send({ dids: ['did:cid:abc'] });
        expect(exported.status).toBe(200);
        expect(exported.body).toEqual([{ did: 'did:cid:abc' }]);
        expect(gatekeeper.exportBatch).toHaveBeenCalledWith(['did:cid:abc']);

        const imported = await admin(request(app).post('/api/v1/batch/import')).send([{ did: 'did:cid:abc' }]);
        expect(imported.status).toBe(200);
        expect(imported.body).toMatchObject({ queued: 1, total: 1 });
        expect(gatekeeper.importRelayedBatch).toHaveBeenCalledWith([{ did: 'did:cid:abc' }]);

        const byCids = await admin(request(app).post('/api/v1/batch/import/cids'))
            .send({ cids: ['cid-1'], metadata: { source: 'test' } });
        expect(byCids.status).toBe(200);
        expect(gatekeeper.importBatchByCids).toHaveBeenCalledWith(['cid-1'], { source: 'test' });
    });

    it('clears the queue and runs db maintenance routes', async () => {
        const { app, gatekeeper } = mount();

        const cleared = await admin(request(app).post('/api/v1/queue/local/clear')).send([{ type: 'create' }]);
        expect(cleared.status).toBe(200);
        expect(gatekeeper.clearQueue).toHaveBeenCalledWith('local', [{ type: 'create' }]);

        const reset = await admin(request(app).get('/api/v1/db/reset'));
        expect(reset.status).toBe(200);
        expect(gatekeeper.resetDb).toHaveBeenCalled();

        const verified = await admin(request(app).get('/api/v1/db/verify'));
        expect(verified.status).toBe(200);
        expect(verified.body).toMatchObject({ total: 1, verified: 1 });
    });

    it('refuses to reset the database in production', async () => {
        const { app, gatekeeper } = mount();
        const previous = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';

        try {
            const reset = await admin(request(app).get('/api/v1/db/reset'));
            expect(reset.status).toBe(403);
            expect(gatekeeper.resetDb).not.toHaveBeenCalled();
        } finally {
            process.env.NODE_ENV = previous;
        }
    });

    it('reports gatekeeper failures on sync routes as 500', async () => {
        const { app, gatekeeper } = mount();
        for (const method of [
            'exportBatch', 'importRelayedBatch', 'importBatchByCids', 'getQueue',
            'clearQueue', 'listRegistries', 'resetDb', 'verifyDb', 'processEvents',
        ] as const) {
            (gatekeeper as any)[method] = boom();
        }

        // Build each request lazily: supertest's Test binds a server on construction,
        // so eagerly created requests that never run would leak handles and hang Jest.
        const calls: Array<[string, () => request.Test]> = [
            ['batch/export', () => admin(request(app).post('/api/v1/batch/export')).send({ dids: [] })],
            ['batch/import', () => admin(request(app).post('/api/v1/batch/import')).send([])],
            ['batch/import/cids', () => admin(request(app).post('/api/v1/batch/import/cids')).send({ cids: [] })],
            ['queue', () => admin(request(app).get('/api/v1/queue/local'))],
            ['queue/clear', () => admin(request(app).post('/api/v1/queue/local/clear')).send([])],
            ['registries', () => request(app).get('/api/v1/registries')],
            ['db/reset', () => admin(request(app).get('/api/v1/db/reset'))],
            ['db/verify', () => admin(request(app).get('/api/v1/db/verify'))],
            ['events/process', () => admin(request(app).post('/api/v1/events/process'))],
        ];

        for (const [label, call] of calls) {
            const response = await call();
            expect([label, response.status]).toEqual([label, 500]);
        }
    });
});

describe('/api/v1 DID routes', () => {
    const admin = (req: request.Test) => req.set('X-Archon-Admin-Key', adminKey);
    const originalFetch = global.fetch;

    afterEach(() => {
        global.fetch = originalFetch;
    });

    // Resolution refuses the option; a route that dropped it would return the
    // latest version instead.
    it('passes versionTime through, and an unparsable versionSequence on to be refused', async () => {
        const { app, gatekeeper } = mount();

        await request(app).get('/api/v1/did/did:cid:abc?versionTime=2026-01-01T00:00:00Z&versionSequence=nope');
        expect(gatekeeper.resolveDID).toHaveBeenCalledWith('did:cid:abc', {
            versionTime: '2026-01-01T00:00:00Z',
            versionSequence: NaN,
        });
    });

    it('passes versionId through', async () => {
        const { app, gatekeeper } = mount();

        await request(app).get('/api/v1/did/did:cid:abc?versionId=bafkreiop&confirm=true');
        expect(gatekeeper.resolveDID).toHaveBeenCalledWith('did:cid:abc', {
            versionId: 'bafkreiop',
            confirm: true,
        });
    });

    it('answers 404 when the gatekeeper throws while resolving', async () => {
        const { app, gatekeeper } = mount();
        gatekeeper.resolveDID = boom();

        const response = await request(app).get('/api/v1/did/did:cid:missing');
        expect(response.status).toBe(404);
        expect(response.body).toEqual({ error: 'DID not found' });
    });

    // The universal resolver is only consulted for FOREIGN methods, so these use
    // did:web rather than this node's own method (see the did:cid case below).
    it('falls back to the universal resolver when resolution returns an error', async () => {
        const { app, gatekeeper } = mount({ fallbackURL: 'https://resolver.test/' });
        gatekeeper.resolveDID = jest.fn<any>().mockResolvedValue({
            didDocument: {},
            didResolutionMetadata: { error: 'notFound' },
        });
        const upstream = { didDocument: { id: 'did:web:example.com' } };
        global.fetch = jest.fn<any>().mockResolvedValue({ ok: true, json: async () => upstream });

        const response = await request(app).get('/api/v1/did/did:web:example.com');
        expect(response.status).toBe(200);
        expect(response.body).toEqual(upstream);
        expect(global.fetch).toHaveBeenCalledWith(
            'https://resolver.test/1.0/identifiers/did%3Aweb%3Aexample.com',
            expect.objectContaining({ signal: expect.anything() }),
        );
    });

    it('returns the original document when the universal resolver rejects or errors', async () => {
        const errorDoc = { didDocument: {}, didResolutionMetadata: { error: 'notFound' } };

        const notOk = mount({ fallbackURL: 'https://resolver.test' });
        notOk.gatekeeper.resolveDID = jest.fn<any>().mockResolvedValue(errorDoc);
        global.fetch = jest.fn<any>().mockResolvedValue({ ok: false });
        const first = await request(notOk.app).get('/api/v1/did/did:web:example.com');
        expect(first.status).toBe(200);
        expect(first.body).toEqual(errorDoc);

        const threw = mount({ fallbackURL: 'https://resolver.test' });
        threw.gatekeeper.resolveDID = jest.fn<any>().mockResolvedValue(errorDoc);
        global.fetch = jest.fn<any>().mockRejectedValue(new Error('network down'));
        const second = await request(threw.app).get('/api/v1/did/did:web:example.com');
        expect(second.status).toBe(200);
        expect(second.body).toEqual(errorDoc);
    });

    it('skips the universal resolver for DIDs of its own method', async () => {
        // A universal resolver has no driver for this node's own method, so asking
        // it about our DIDs only burns fallbackTimeout. The node is the authority.
        const { app, gatekeeper } = mount({ fallbackURL: 'https://resolver.test' });
        const errorDoc = { didDocument: {}, didResolutionMetadata: { error: 'notFound' } };
        gatekeeper.resolveDID = jest.fn<any>().mockResolvedValue(errorDoc);
        global.fetch = jest.fn<any>();

        const response = await request(app).get('/api/v1/did/did:cid:abc');
        expect(response.status).toBe(200);
        expect(response.body).toEqual(errorDoc);
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it('still consults the universal resolver for foreign methods when a prefix is set', async () => {
        // Guards against the skip being too broad: only our own prefix is exempt.
        const { app, gatekeeper } = mount({
            fallbackURL: 'https://resolver.test',
            didPrefix: 'did:cid',
        });
        gatekeeper.resolveDID = jest.fn<any>().mockResolvedValue({
            didDocument: {},
            didResolutionMetadata: { error: 'notFound' },
        });
        const upstream = { didDocument: { id: 'did:ethr:0xabc' } };
        global.fetch = jest.fn<any>().mockResolvedValue({ ok: true, json: async () => upstream });

        const response = await request(app).get('/api/v1/did/did:ethr:0xabc');
        expect(response.status).toBe(200);
        expect(response.body).toEqual(upstream);
        expect(global.fetch).toHaveBeenCalled();
    });

    it('sends non-create operations to updateDID', async () => {
        const { app, gatekeeper } = mount();
        const op = { type: 'update', registration: { registry: 'local' } };

        const updated = await request(app).post('/api/v1/did').send(op);
        expect(updated.status).toBe(200);
        expect(gatekeeper.updateDID).toHaveBeenCalledWith(op);
        expect(gatekeeper.createDID).not.toHaveBeenCalled();
    });

    it('rejects a generate request with no operation body', async () => {
        const { app, gatekeeper } = mount();

        // express.json() ignores a non-JSON content type, so req.body stays undefined
        // (Express 5) and the handler's own "missing operation" guard is what answers.
        const response = await request(app)
            .post('/api/v1/did/generate')
            .set('Content-Type', 'text/plain')
            .send('');
        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: 'missing operation' });
        expect(gatekeeper.generateDID).not.toHaveBeenCalled();
    });

    it('skips the universal resolver when no fallback URL is configured', async () => {
        const { app, gatekeeper } = mount();
        const errorDoc = { didDocument: {}, didResolutionMetadata: { error: 'notFound' } };
        gatekeeper.resolveDID = jest.fn<any>().mockResolvedValue(errorDoc);
        global.fetch = jest.fn<any>();

        // Foreign method, so the missing fallbackURL is the only reason to skip.
        const response = await request(app).get('/api/v1/did/did:web:example.com');
        expect(response.status).toBe(200);
        expect(response.body).toEqual(errorDoc);
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it('serves a confirmed document from the confirm fallback', async () => {
        const { app, gatekeeper } = mount({ confirmFallbackURL: 'https://confirm.test' });
        gatekeeper.resolveDID = jest.fn<any>().mockResolvedValue({
            didDocument: { id: 'did:cid:abc' },
            didResolutionMetadata: {},
            didDocumentMetadata: { confirmed: false },
        });
        const confirmed = { didDocument: { id: 'did:cid:abc' }, didDocumentMetadata: { confirmed: true, versionSequence: '1' } };
        global.fetch = jest.fn<any>().mockResolvedValue({ ok: true, json: async () => confirmed });

        const response = await request(app).get('/api/v1/did/did:cid:abc?confirm=true');
        expect(response.status).toBe(200);
        expect(response.body).toEqual(confirmed);
    });

    it('falls through to the local document when the confirm fallback throws', async () => {
        const { app, gatekeeper } = mount({ confirmFallbackURL: 'https://confirm.test' });
        const local = {
            didDocument: { id: 'did:cid:abc' },
            didResolutionMetadata: {},
            didDocumentMetadata: { confirmed: false },
        };
        gatekeeper.resolveDID = jest.fn<any>().mockResolvedValue(local);
        global.fetch = jest.fn<any>().mockRejectedValue(new Error('fallback down'));

        const response = await request(app).get('/api/v1/did/did:cid:abc?confirm=true');
        expect(response.status).toBe(200);
        expect(response.body).toEqual(local);
    });

    it('routes DID removal, export, and import, and reports failures as 500', async () => {
        const { app, gatekeeper } = mount();

        const removed = await admin(request(app).post('/api/v1/dids/remove')).send(['did:cid:abc']);
        expect(removed.status).toBe(200);
        expect(gatekeeper.removeDIDs).toHaveBeenCalledWith(['did:cid:abc']);

        const exported = await request(app).post('/api/v1/dids/export').send({ dids: ['did:cid:abc'] });
        expect(exported.status).toBe(200);
        expect(gatekeeper.exportDIDs).toHaveBeenCalledWith(['did:cid:abc']);

        const imported = await admin(request(app).post('/api/v1/dids/import')).send([[{ did: 'did:cid:abc' }]]);
        expect(imported.status).toBe(200);
        expect(gatekeeper.importDIDs).toHaveBeenCalledWith([[{ did: 'did:cid:abc' }]]);

        const failing = mount();
        for (const method of ['createDID', 'generateDID', 'getDIDs', 'removeDIDs', 'exportDIDs', 'importDIDs'] as const) {
            (failing.gatekeeper as any)[method] = boom();
        }

        // `/did/generate` answers 400 (not 500) on failure — its catch returns the error body.
        const calls: Array<[string, number, () => request.Test]> = [
            ['did', 500, () => request(failing.app).post('/api/v1/did').send({ type: 'create' })],
            ['did/generate', 400, () => request(failing.app).post('/api/v1/did/generate').send({ type: 'create' })],
            ['dids', 500, () => request(failing.app).post('/api/v1/dids/').send({})],
            ['dids/remove', 500, () => admin(request(failing.app).post('/api/v1/dids/remove')).send([])],
            ['dids/export', 500, () => request(failing.app).post('/api/v1/dids/export').send({ dids: [] })],
            ['dids/import', 500, () => admin(request(failing.app).post('/api/v1/dids/import')).send([])],
        ];

        for (const [label, expected, call] of calls) {
            const response = await call();
            expect([label, response.status]).toEqual([label, expected]);
        }
    });
});

describe('POST /api/v1/did with a full queue', () => {
    it('answers 503 with the error, for a create and for an update', async () => {
        const { app, gatekeeper } = mount();
        const full = () => Promise.reject(new QueueFullError('BTC:mainnet', 100));
        (gatekeeper as any).createDID = full;
        (gatekeeper as any).updateDID = full;

        for (const type of ['create', 'update']) {
            const response = await request(app).post('/api/v1/did').send({ type });

            expect(response.status).toBe(503);
            expect(response.text).toBe('Error: Queue full: registry BTC:mainnet has 100 operations waiting to be anchored; retry once they are');
        }
    });
});

describe('/api/v1 block, search, health, and admin behaviour', () => {
    const admin = (req: request.Test) => req.set('X-Archon-Admin-Key', adminKey);

    it('adds a block and returns an empty result for a blank search', async () => {
        const { app, gatekeeper } = mount();

        const added = await admin(request(app).post('/api/v1/block/local')).send({ hash: 'abc', height: 8 });
        expect(added.status).toBe(200);
        expect(gatekeeper.addBlock).toHaveBeenCalledWith('local', { hash: 'abc', height: 8 });

        const blank = await request(app).get('/api/v1/search?q=');
        expect(blank.status).toBe(200);
        expect(blank.body).toEqual([]);
        expect(gatekeeper.searchDocs).not.toHaveBeenCalled();
    });

    it('reports block, search, and query failures as 500', async () => {
        const { app, gatekeeper } = mount();
        gatekeeper.getBlock = boom();
        gatekeeper.addBlock = boom();
        gatekeeper.searchDocs = boom();
        gatekeeper.queryDocs = boom();

        const calls: Array<[string, () => request.Test]> = [
            ['block latest', () => request(app).get('/api/v1/block/local/latest')],
            ['block by id', () => request(app).get('/api/v1/block/local/7')],
            ['add block', () => admin(request(app).post('/api/v1/block/local')).send({})],
            ['search', () => request(app).get('/api/v1/search?q=hello')],
            ['query', () => request(app).post('/api/v1/query').send({ where: { type: 'notice' } })],
        ];

        for (const [label, call] of calls) {
            const response = await call();
            expect([label, response.status]).toEqual([label, 500]);
        }
    });

    it('reports health route failures as 500', async () => {
        const gatekeeper = createMockGatekeeper();
        const app = express();
        app.use(express.json());
        app.use('/api/v1', createV1Router({
            gatekeeper: gatekeeper as any,
            config: testConfig as any,
            logger: { error: jest.fn() } as any,
            isReady: () => { throw new Error('not ready'); },
            getStatus: async () => { throw new Error('no status'); },
            didOperationsTotal: { inc: jest.fn() } as any,
        }));

        await expect(request(app).get('/api/v1/ready')).resolves.toMatchObject({ status: 500 });
        await expect(request(app).get('/api/v1/status')).resolves.toMatchObject({ status: 500 });
    });

    it('refuses admin routes when no admin key is configured', async () => {
        const { app, gatekeeper } = mount({ adminApiKey: '' });

        const response = await request(app).get('/api/v1/queue/local');
        expect(response.status).toBe(403);
        expect(response.body).toEqual({ error: 'Admin API key not configured' });
        expect(gatekeeper.getQueue).not.toHaveBeenCalled();
    });

    it('rejects an admin key of the wrong length without throwing', async () => {
        const { app, gatekeeper } = mount();

        const response = await request(app)
            .get('/api/v1/queue/local')
            .set('X-Archon-Admin-Key', `${adminKey}-longer`);
        expect(response.status).toBe(401);
        expect(gatekeeper.getQueue).not.toHaveBeenCalled();
    });
});

describe('/api/v1 IPFS routes', () => {
    it('retrieves json, text, and binary payloads by cid', async () => {
        const { app, gatekeeper } = mount();

        const json = await request(app).get('/api/v1/ipfs/json/cid-json');
        expect(json.status).toBe(200);
        expect(json.body).toEqual({ hello: 'world' });
        expect(gatekeeper.getJSON).toHaveBeenCalledWith('cid-json');

        const text = await request(app).get('/api/v1/ipfs/text/cid-text');
        expect(text.status).toBe(200);
        expect(gatekeeper.getText).toHaveBeenCalledWith('cid-text', 1024 * 1024);

        const data = await request(app).get('/api/v1/ipfs/data/cid-data');
        expect(data.status).toBe(200);
        expect(gatekeeper.getData).toHaveBeenCalledWith('cid-data', 1024 * 1024);

        const streamed = await request(app).post('/api/v1/ipfs/stream').send(Buffer.from('bytes'));
        expect(streamed.status).toBe(200);
        expect(gatekeeper.addDataStream).toHaveBeenCalled();
    });

    // What a CID names may be any size, and is whatever whoever made it chose.
    it('reads no more of a CID\'s content than the node\'s limit, or than the caller asks for where that is less', async () => {
        const { app, gatekeeper } = mount();

        for (const path of ['/api/v1/ipfs/text/cid', '/api/v1/ipfs/data/cid']) {
            const read = path.includes('text') ? gatekeeper.getText : gatekeeper.getData;

            await request(app).get(path).query({ limit: 500 });
            expect(read).toHaveBeenLastCalledWith('cid', 500);
            // A caller may ask for less than the node reads, and never for more.
            await request(app).get(path).query({ limit: 5 * 1024 * 1024 });
            expect(read).toHaveBeenLastCalledWith('cid', 1024 * 1024);
            await request(app).get(path).query({ limit: 0 });
            expect(read).toHaveBeenLastCalledWith('cid', 0);
        }
    });

    it('answers 413 for content past the limit, which is not content the node does not have', async () => {
        const { app, gatekeeper } = mount();
        gatekeeper.getText = jest.fn<any>().mockRejectedValue(new ContentTooLargeError(500));
        gatekeeper.getData = jest.fn<any>().mockRejectedValue(new ContentTooLargeError(500));

        for (const path of ['/api/v1/ipfs/text/cid', '/api/v1/ipfs/data/cid']) {
            const response = await request(app).get(path).query({ limit: 500 });

            expect(response.status).toBe(413);
            expect(response.body).toStrictEqual({ error: 'Content too large', limit: 500 });
        }
    });

    it('refuses a limit that is no number of bytes, and reads nothing for it', async () => {
        const { app, gatekeeper } = mount();

        for (const limit of ['-1', '1.5', '1mb', 'ten', '', '1e3', '9999999999999999']) {
            for (const path of ['/api/v1/ipfs/text/cid', '/api/v1/ipfs/data/cid']) {
                expect([limit, (await request(app).get(path).query({ limit })).status]).toStrictEqual([limit, 400]);
            }
        }
        expect((await request(app).get('/api/v1/ipfs/text/cid?limit=1&limit=2')).status).toBe(400);
        expect(gatekeeper.getText).not.toHaveBeenCalled();
        expect(gatekeeper.getData).not.toHaveBeenCalled();
    });

    it('reads a size as it is written for the limits', () => {
        expect(sizeOf('10mb')).toBe(10 * 1024 * 1024);
        expect(sizeOf('64KB')).toBe(64 * 1024);
        expect(sizeOf('512b')).toBe(512);
        expect(sizeOf(' 2048 ')).toBe(2048);
        expect(() => sizeOf('lots')).toThrow('invalid size');
        expect(() => sizeOf('1gb')).toThrow('invalid size');
    });

    it('reports gatekeeper failures on IPFS routes as 500', async () => {
        const { app, gatekeeper } = mount();
        for (const method of ['addJSON', 'getJSON', 'addText', 'getText', 'addData', 'getData', 'addDataStream'] as const) {
            (gatekeeper as any)[method] = boom();
        }
        gatekeeper.getDataStream = jest.fn(() => { throw new Error('boom'); }) as any;

        const calls: Array<[string, () => request.Test]> = [
            ['post json', () => request(app).post('/api/v1/ipfs/json').send({ a: 1 })],
            ['get json', () => request(app).get('/api/v1/ipfs/json/cid')],
            ['post text', () => request(app).post('/api/v1/ipfs/text').set('Content-Type', 'text/plain').send('hi')],
            ['get text', () => request(app).get('/api/v1/ipfs/text/cid')],
            ['post data', () => request(app).post('/api/v1/ipfs/data').set('Content-Type', 'application/octet-stream').send(Buffer.from('x'))],
            ['get data', () => request(app).get('/api/v1/ipfs/data/cid')],
            ['post stream', () => request(app).post('/api/v1/ipfs/stream').send(Buffer.from('x'))],
            ['get stream', () => request(app).get('/api/v1/ipfs/stream/cid')],
        ];

        for (const [label, call] of calls) {
            const response = await call();
            expect([label, response.status]).toEqual([label, 500]);
        }
    });
});

describe('startup admin key validation', () => {
    // main() exits non-zero on a fatal result; these cover the rule itself,
    // since a route test constructs the app directly and never reaches main().
    it('is fatal when no admin key is configured', () => {
        const result = checkAdminApiKey('');

        expect(result.fatal).toBeDefined();
        expect(result.fatal).toContain('ARCHON_ADMIN_API_KEY must be set');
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

    it('accepts a generated 64-character key', () => {
        const result = checkAdminApiKey('0'.repeat(64));

        expect(result.fatal).toBeUndefined();
        expect(result.warning).toBeUndefined();
    });
});

it('requires admin authorization for chain rewind and propagates failure', async () => {
    const { app, gatekeeper } = mount();
    const path = '/api/v1/block/BTC:signet/rewind';
    expect((await request(app).post(path).send({ fromHeight: 100 })).status).toBe(401);
    expect(gatekeeper.rewindRegistry).not.toHaveBeenCalled();
    expect((await request(app).post(path).set('X-Archon-Admin-Key', adminKey).send({ fromHeight: 100 })).body).toBe(true);
    expect(gatekeeper.rewindRegistry).toHaveBeenCalledWith('BTC:signet', 100);
    gatekeeper.rewindRegistry.mockRejectedValue(new Error('storage failure'));
    expect((await request(app).post(path).set('X-Archon-Admin-Key', adminKey).send({ fromHeight: 100 })).status).toBe(500);
});
