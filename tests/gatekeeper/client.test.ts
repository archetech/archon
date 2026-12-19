import nock from 'nock';
import GatekeeperClient from '@didcid/clients/gatekeeper';
import { ExpectedExceptionError } from '@didcid/common/errors';

// nock patches the http module and the global Headers class, which every test
// file shares. Restoring them lets this file's module graph be collected.
afterAll(() => {
    nock.restore();
});

// The stream APIs declare AsyncIterable<Uint8Array>; a Buffer is not one, even
// though the consumer happens to tolerate it. Passing what the signature asks
// for exercises the declared contract instead of relying on that leniency.
async function* streamOf(data: Buffer): AsyncIterable<Uint8Array> {
    yield new Uint8Array(data);
}


const GatekeeperURL = 'http://gatekeeper.org';
const ServerError = { message: 'Server error' };
const MockDID = 'did:mock:1234';
const Endpoints = {
    ready: '/api/v1/ready',
    version: '/api/v1/version',
    status: '/api/v1/status',
    did: '/api/v1/did',
    didGenerate: '/api/v1/did/generate',
    db: {
        reset: '/api/v1/db/reset',
        verify: '/api/v1/db/verify',
    },
    dids: {
        list: '/api/v1/dids',
        export: '/api/v1/dids/export',
        import: '/api/v1/dids/import',
        remove: '/api/v1/dids/remove',
    },
    batch: {
        export: '/api/v1/batch/export',
        import: '/api/v1/batch/import',
        importCids: '/api/v1/batch/import/cids',
    },
    registries: '/api/v1/registries',
    queue: '/api/v1/queue',
    events: {
        process: '/api/v1/events/process',
    },
    ipfs: {
        json: '/api/v1/ipfs/json',
        text: '/api/v1/ipfs/text',
        data: '/api/v1/ipfs/data',
        stream: '/api/v1/ipfs/stream',
    },
    block: '/api/v1/block',
    search: '/api/v1/search',
    query: '/api/v1/query',
};

const mockConsole = {
    log: () => { },
    error: () => { },
    time: () => { },
    timeEnd: () => { },
} as unknown as typeof console;

describe('isReady', () => {
    it('should return ready flag', async () => {
        nock(GatekeeperURL)
            .get(Endpoints.ready)
            .reply(200, 'true');

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const isReady = await gatekeeper.isReady();

        expect(isReady).toBe(true);
    });

    it('should return false on server error', async () => {
        nock(GatekeeperURL)
            .get(Endpoints.ready)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const isReady = await gatekeeper.isReady();

        expect(isReady).toBe(false);
    });

    it('should wait until ready', async () => {
        nock(GatekeeperURL)
            .get(Endpoints.ready)
            .reply(200, 'true');

        const gatekeeper = await GatekeeperClient.create({
            url: GatekeeperURL,
            waitUntilReady: true,
            chatty: true,
            console: mockConsole
        });

        expect(gatekeeper != null).toBe(true);
    });

    it('reports readiness on stderr, leaving stdout to the CLI', async () => {
        nock(GatekeeperURL)
            .get(Endpoints.ready)
            .reply(200, 'true');
        const lines = { log: [] as unknown[], error: [] as unknown[] };

        await GatekeeperClient.create({
            url: GatekeeperURL,
            waitUntilReady: true,
            chatty: true,
            console: { ...mockConsole, log: (line: unknown) => lines.log.push(line), error: (line: unknown) => lines.error.push(line) },
        });

        expect(lines.log).toEqual([]);
        expect(lines.error).toHaveLength(2);
    });

    it('should timeout if not ready', async () => {
        nock(GatekeeperURL)
            .get(Endpoints.ready)
            .times(3)
            .reply(200, 'false');

        const gatekeeper = await GatekeeperClient.create({
            url: GatekeeperURL,
            waitUntilReady: true,
            intervalSeconds: 0.1,
            maxRetries: 2,
            becomeChattyAfter: 1,
            console: mockConsole
        });

        expect(gatekeeper != null).toBe(true);
    });
});

describe('getVersion', () => {
    it('should return version', async () => {
        nock(GatekeeperURL)
            .get(Endpoints.version)
            .reply(200, '1');

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const version = await gatekeeper.getVersion();

        expect(version).toBe(1);
    });

    it('should throw exception on getVersion server error', async () => {
        nock(GatekeeperURL)
            .get(Endpoints.version)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.getVersion();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('resetDb', () => {
    it('should return reset status', async () => {
        nock(GatekeeperURL)
            .get(Endpoints.db.reset)
            .reply(200, 'true');

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const ok = await gatekeeper.resetDb();

        expect(ok).toBe(true);
    });

    it('should throw exception on resetDb server error', async () => {
        nock(GatekeeperURL)
            .get(Endpoints.db.reset)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.resetDb();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('verifyDb', () => {
    it('should return verify status', async () => {
        nock(GatekeeperURL)
            .get(Endpoints.db.verify)
            .reply(200, 'true');

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const ok = await gatekeeper.verifyDb();

        expect(ok).toBe(true);
    });

    it('should throw exception on verifyDb server error', async () => {
        nock(GatekeeperURL)
            .get(Endpoints.db.verify)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.verifyDb();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getStatus', () => {
    it('should return server status', async () => {
        nock(GatekeeperURL)
            .get(Endpoints.status)
            .reply(200, { uptimeSeconds: 1234 });

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const status = await gatekeeper.getStatus();

        expect(status.uptimeSeconds).toBe(1234);
    });

    it('should throw exception on getStatus server error', async () => {
        nock(GatekeeperURL)
            .get(Endpoints.status)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.getStatus();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('listRegistries', () => {
    it('should return list of default valid registries', async () => {
        nock(GatekeeperURL)
            .get('/api/v1/registries')
            .reply(200, ['local', 'hyperswarm']);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const registries = await gatekeeper.listRegistries();

        expect(registries).toStrictEqual(['local', 'hyperswarm']);
    });

    it('should throw exception on listRegistries server error', async () => {
        nock(GatekeeperURL)
            .get(Endpoints.registries)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.listRegistries();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('createDID', () => {
    it('should return a DID', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.did)
            .reply(200, 'did:mock:4321');

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const did = await gatekeeper.createDID({ type: 'create' });

        expect(did).toBe('did:mock:4321');
    });

    it('should throw exception on createDID server error', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.did)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.createDID({ type: 'create' });
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('resolveDID', () => {
    const mockDocs = { id: MockDID };

    it('should return DID documents', async () => {
        nock(GatekeeperURL)
            .get(`${Endpoints.did}/${MockDID}`)
            .reply(200, mockDocs);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const docs = await gatekeeper.resolveDID(MockDID);

        expect(docs).toStrictEqual(mockDocs);
    });

    it('should return specified DID documents', async () => {
        nock(GatekeeperURL)
            .get(`${Endpoints.did}/${MockDID}?version=1&confirm=true`)
            .reply(200, mockDocs);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const docs = await gatekeeper.resolveDID(MockDID, { version: 1, confirm: true } as any);

        expect(docs).toStrictEqual(mockDocs);
    });

    it('should throw exception when DID not found', async () => {
        nock(GatekeeperURL)
            .get(`${Endpoints.did}/${MockDID}`)
            .reply(404, { message: 'DID not found' });

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.resolveDID(MockDID);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('DID not found');
        }
    });
});

describe('updateDID', () => {
    it('should return update status', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.did)
            .reply(200, 'true');

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const ok = await gatekeeper.updateDID({ type: 'update', did: MockDID });

        expect(ok).toBe(true);
    });

    it('should throw exception on updateDID server error', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.did)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.updateDID({ type: 'update', did: MockDID });
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('deleteDID', () => {
    it('should return delete status', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.did)
            .reply(200, 'true');

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const ok = await gatekeeper.deleteDID({ type: 'delete', did: MockDID });

        expect(ok).toBe(true);
    });

    it('should throw exception on getDIDs server error', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.did)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.deleteDID({ type: 'delete', did: MockDID });
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getDIDs', () => {
    it('should return DID list', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.dids.list)
            .reply(200, []);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const dids = await gatekeeper.getDIDs();

        expect(dids).toStrictEqual([]);
    });

    it('should throw exception on getDIDs server error', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.dids.list)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.getDIDs();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('removeDIDs', () => {
    it('should return remove status', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.dids.remove)
            .reply(200, 'true');

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        // @ts-expect-error Testing without arguments
        const ok = await gatekeeper.removeDIDs();

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on removeDIDs server error', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.dids.remove)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            // @ts-expect-error Testing without arguments
            await gatekeeper.removeDIDs();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('exportDIDs', () => {
    it('should return exported DID list', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.dids.export)
            .reply(200, []);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const ops = await gatekeeper.exportDIDs();

        expect(ops).toStrictEqual([]);
    });

    it('should throw exception on exportDIDs server error', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.dids.export)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.exportDIDs();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('listEvents', () => {
    it('should send the options as query parameters and return the page', async () => {
        const page = { total: 3, events: [{ did: 'did:cid:abc', registry: 'local', time: '2026-01-01T00:00:00Z' }] };
        nock(GatekeeperURL)
            .get('/api/v1/events')
            .query({ registry: 'local', limit: '1', offset: '2', after: '2025-12-31T00:00:00Z' })
            .reply(200, page);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const result = await gatekeeper.listEvents({ registry: 'local', limit: 1, offset: 2, after: '2025-12-31T00:00:00Z' });

        expect(result).toStrictEqual(page);
    });

    it('should throw exception on listEvents server error', async () => {
        nock(GatekeeperURL)
            .get('/api/v1/events')
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.listEvents();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('resolveVersions', () => {
    it('should post the DIDs and return their versions', async () => {
        const versions = [[{ didDocument: { id: 'did:cid:abc' }, didDocumentMetadata: { versionSequence: '1' } }], []];
        nock(GatekeeperURL)
            .post('/api/v1/dids/versions', { dids: ['did:cid:abc', 'did:cid:mock'] })
            .reply(200, versions);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        expect(await gatekeeper.resolveVersions(['did:cid:abc', 'did:cid:mock'])).toStrictEqual(versions);
    });

    it('should send more than 100 DIDs in batches, and join the answers in order', async () => {
        const dids = Array.from({ length: 250 }, (_, i) => `did:cid:d${i}`);
        const sent: string[][] = [];
        nock(GatekeeperURL)
            .post('/api/v1/dids/versions')
            .times(3)
            .reply(200, (_uri, body: any) => {
                sent.push(body.dids);
                return body.dids.map((did: string) => [{ didDocument: { id: did } }]);
            });

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const result = await gatekeeper.resolveVersions(dids);

        expect(sent.map(batch => batch.length)).toStrictEqual([100, 100, 50]);
        expect(sent.flat()).toStrictEqual(dids);
        expect(result).toStrictEqual(dids.map(did => [{ didDocument: { id: did } }]));
    });

    it('should ask for each distinct DID once across batches, and answer every position', async () => {
        const distinct = Array.from({ length: 150 }, (_, i) => `did:cid:d${i}`);
        // Repeats within what would be one batch and across batches.
        const dids = [...distinct, distinct[0], distinct[120], distinct[0], distinct[5]];
        const sent: string[][] = [];
        nock(GatekeeperURL)
            .post('/api/v1/dids/versions')
            .times(2)
            .reply(200, (_uri, body: any) => {
                sent.push(body.dids);
                return body.dids.map((did: string) => [{ didDocument: { id: did } }]);
            });

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const result = await gatekeeper.resolveVersions(dids);

        expect(sent.map(batch => batch.length)).toStrictEqual([100, 50]);
        expect(sent.flat()).toStrictEqual(distinct);
        expect(result).toStrictEqual(dids.map(did => [{ didDocument: { id: did } }]));
        expect(result[150]).toBe(result[0]);
        expect(result[151]).toBe(result[120]);
    });

    it('should send nothing for an empty list', async () => {
        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        expect(await gatekeeper.resolveVersions([])).toStrictEqual([]);
    });

    it('should throw exception on resolveVersions server error', async () => {
        nock(GatekeeperURL)
            .post('/api/v1/dids/versions')
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.resolveVersions(['did:cid:abc']);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('resolveVersionId', () => {
    it('should get the version and return the resolved document', async () => {
        const doc = { didDocument: { id: 'did:cid:abc' }, didDocumentMetadata: { versionId: 'bagaaieraversion', versionSequence: '2' } };
        nock(GatekeeperURL)
            .get('/api/v1/versions/bagaaieraversion')
            .reply(200, doc);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        expect(await gatekeeper.resolveVersionId('bagaaieraversion')).toStrictEqual(doc);
    });

    it('should throw exception on resolveVersionId server error', async () => {
        nock(GatekeeperURL)
            .get('/api/v1/versions/bagaaieraversion')
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.resolveVersionId('bagaaieraversion');
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('listChanges', () => {
    it('should send the options as query parameters and return the page', async () => {
        const page = { epoch: 'run-1', sequence: 9, changes: [{ did: 'did:cid:abc', sequence: 8 }] };
        nock(GatekeeperURL)
            .get('/api/v1/changes')
            .query({ since: '7', limit: '10' })
            .reply(200, page);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const result = await gatekeeper.listChanges({ since: 7, limit: 10 });

        expect(result).toStrictEqual(page);
    });

    it('should ask with no parameters for where the node stands', async () => {
        const head = { epoch: 'run-1', sequence: 9, changes: [] };
        nock(GatekeeperURL)
            .get('/api/v1/changes')
            .query(actual => Object.keys(actual).length === 0)
            .reply(200, head);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        expect(await gatekeeper.listChanges()).toStrictEqual(head);
    });

    it('should throw exception on listChanges server error', async () => {
        nock(GatekeeperURL)
            .get('/api/v1/changes')
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.listChanges();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('importDIDs', () => {
    it('should return imported DID results', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.dids.import)
            .reply(200, { queued: 0, processed: 0 });

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        // @ts-expect-error Testing without arguments
        const results = await gatekeeper.importDIDs();

        expect(results).toStrictEqual({ queued: 0, processed: 0 });
    });

    it('should throw exception on importDIDs server error', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.dids.import)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            // @ts-expect-error Testing without arguments
            await gatekeeper.importDIDs();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('exportBatch', () => {
    it('should return exported batch', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.batch.export)
            .reply(200, []);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const ops = await gatekeeper.exportBatch();

        expect(ops).toStrictEqual([]);
    });

    it('should throw exception on exportBatch server error', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.batch.export)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.exportBatch();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('importBatch', () => {
    it('should return imported batch results', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.batch.import)
            .reply(200, { queued: 0, processed: 0 });

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        // @ts-expect-error Testing without arguments
        const results = await gatekeeper.importBatch();

        expect(results).toStrictEqual({ queued: 0, processed: 0 });
    });

    it('should throw exception on importBatch server error', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.batch.import)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            // @ts-expect-error Testing without arguments
            await gatekeeper.importBatch();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('importBatchByCids', () => {
    const mockCids = ['cid1', 'cid2'];
    const mockMetadata = {
        registry: 'hyperswarm',
        time: '2024-01-01T00:00:00.000Z',
        ordinal: [100, 0],
    };

    it('should return imported batch results', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.batch.importCids)
            .reply(200, { added: 2, merged: 0, rejected: 0 });

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const results = await gatekeeper.importBatchByCids(mockCids, mockMetadata);

        expect(results).toStrictEqual({ added: 2, merged: 0, rejected: 0 });
    });

    it('should throw exception on importBatchByCids server error', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.batch.importCids)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.importBatchByCids(mockCids, mockMetadata);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getQueue', () => {
    const mockRegistry = 'local';

    it('should return queue', async () => {
        nock(GatekeeperURL)
            .get(`${Endpoints.queue}/${mockRegistry}`)
            .reply(200, []);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const queue = await gatekeeper.getQueue(mockRegistry);

        expect(queue).toStrictEqual([]);
    });

    it('should throw exception on getQueue server error', async () => {
        const mockRegistry = 'local';

        nock(GatekeeperURL)
            .get(`/api/v1/queue/${mockRegistry}`)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.getQueue(mockRegistry);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('clearQueue', () => {
    const mockRegistry = 'local';

    it('should return clear status', async () => {
        nock(GatekeeperURL)
            .post(`${Endpoints.queue}/${mockRegistry}/clear`)
            .reply(200, 'true');

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        // @ts-expect-error Testing missing argument
        const ok = await gatekeeper.clearQueue(mockRegistry);

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on clearQueue server error', async () => {
        const mockRegistry = 'local';

        nock(GatekeeperURL)
            .post(`${Endpoints.queue}/${mockRegistry}/clear`)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            // @ts-expect-error Testing missing argument
            await gatekeeper.clearQueue(mockRegistry);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('processEvents', () => {
    it('should return process status', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.events.process)
            .reply(200, { added: 0, merged: 0, pending: 0 });

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const status = await gatekeeper.processEvents();

        expect(status).toStrictEqual({ added: 0, merged: 0, pending: 0 });
    });

    it('should throw exception on processEvents server error', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.events.process)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.processEvents();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('addJSON', () => {
    const mockJSON = { mockData: 'mockData' };
    const mockCID = 'mockCID';

    it('should return a CID for JSON', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.ipfs.json)
            .reply(200, mockCID);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const cid = await gatekeeper.addJSON(mockJSON);

        expect(cid).toStrictEqual(mockCID);
    });

    it('should throw exception on addJSON server error', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.ipfs.json)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.addJSON(mockJSON);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getJSON', () => {
    const mockJSON = { mockData: 'mockData' };
    const mockCID = 'mockCID';

    it('should return JSON', async () => {
        nock(GatekeeperURL)
            .get(`${Endpoints.ipfs.json}/${mockCID}`)
            .reply(200, mockJSON);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const json = await gatekeeper.getJSON(mockCID);

        expect(json).toStrictEqual(mockJSON);
    });

    it('should throw exception on getJSON server error', async () => {
        nock(GatekeeperURL)
            .get(`${Endpoints.ipfs.json}/${mockCID}`)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.getJSON(mockCID);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('addText', () => {
    const mockText = 'mockText';
    const mockCID = 'mockCID';

    it('should return a CID for text', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.ipfs.text)
            .reply(200, mockCID);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const cid = await gatekeeper.addText(mockText);

        expect(cid).toStrictEqual(mockCID);
    });

    it('should throw exception on addText server error', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.ipfs.text)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.addText(mockText);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getText', () => {
    const mockText = 'mockText';
    const mockCID = 'mockCID';

    it('should return text', async () => {
        nock(GatekeeperURL)
            .get(`${Endpoints.ipfs.text}/${mockCID}`)
            .reply(200, mockText);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const json = await gatekeeper.getText(mockCID);

        expect(json).toStrictEqual(mockText);
    });

    it.each([
        ['a number', '123'],
        ['an object', '{"a":1}'],
        ['a quoted string', '"quoted"'],
        ['true', 'true'],
        ['nothing', ''],
    ])('should return text that reads as JSON, %s, as the text it is', async (_name, text) => {
        nock(GatekeeperURL)
            .get(`${Endpoints.ipfs.text}/${mockCID}`)
            .reply(200, text, { 'Content-Type': 'text/plain' });

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        expect(await gatekeeper.getText(mockCID)).toBe(text);
    });

    it('should throw exception on getText server error', async () => {
        nock(GatekeeperURL)
            .get(`${Endpoints.ipfs.text}/${mockCID}`)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.getText(mockCID);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('addData', () => {
    const mockData = Buffer.from('mockData');
    const mockCID = 'mockCID';

    it('should return a CID for data', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.ipfs.data)
            .reply(200, mockCID);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const cid = await gatekeeper.addData(mockData);

        expect(cid).toStrictEqual(mockCID);
    });

    it('should throw exception on addData server error', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.ipfs.data)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.addData(mockData);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getData', () => {
    const mockData = Buffer.from('mockData');
    const mockCID = 'mockCID';

    it('asks the node to read no more than a limit, and throws its refusal of more', async () => {
        nock(GatekeeperURL)
            .get(`${Endpoints.ipfs.data}/${mockCID}`)
            .query({ limit: 8 })
            .reply(200, mockData);
        nock(GatekeeperURL)
            .get(`${Endpoints.ipfs.data}/${mockCID}`)
            .query({ limit: 7 })
            .reply(413, { error: 'Content too large', limit: 7 });
        nock(GatekeeperURL)
            .get(`${Endpoints.ipfs.text}/${mockCID}`)
            .query({ limit: 7 })
            .reply(413, { error: 'Content too large', limit: 7 });

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        expect(await gatekeeper.getData(mockCID, 8)).toStrictEqual(mockData);
        await expect(gatekeeper.getData(mockCID, 7)).rejects.toStrictEqual({ error: 'Content too large', limit: 7 });
        await expect(gatekeeper.getText(mockCID, 7)).rejects.toStrictEqual({ error: 'Content too large', limit: 7 });
    });

    it('should return text', async () => {
        nock(GatekeeperURL)
            .get(`${Endpoints.ipfs.data}/${mockCID}`)
            .reply(200, mockData);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const json = await gatekeeper.getData(mockCID);

        expect(json).toStrictEqual(mockData);
    });

    it('should throw exception on getData server error', async () => {
        nock(GatekeeperURL)
            .get(`${Endpoints.ipfs.data}/${mockCID}`)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.getData(mockCID);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('addDataStream', () => {
    const mockCID = 'mockStreamCID';

    it('should return a CID for streamed data', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.ipfs.stream, 'stream data')
            .reply(200, mockCID);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const cid = await gatekeeper.addDataStream(streamOf(Buffer.from('stream data')));

        expect(cid).toStrictEqual(mockCID);
    });

    it('should throw exception on addDataStream server error', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.ipfs.stream)
            .reply(500, 'Server error');

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.addDataStream(streamOf(Buffer.from('stream data')));
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error).toContain('Server error');
        }
    });
});

describe('getDataStream', () => {
    const mockCID = 'mockStreamCID';
    const mockData = Buffer.from('streamed content');

    it('should yield streamed data', async () => {
        nock(GatekeeperURL)
            .get(`${Endpoints.ipfs.stream}/${mockCID}`)
            .reply(200, mockData);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const chunks: Uint8Array[] = [];
        for await (const chunk of gatekeeper.getDataStream(mockCID)) {
            chunks.push(chunk);
        }

        expect(Buffer.concat(chunks).toString()).toBe('streamed content');
    });

    it('should throw on getDataStream server error', async () => {
        nock(GatekeeperURL)
            .get(`${Endpoints.ipfs.stream}/${mockCID}`)
            .reply(500, 'Server error');

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        await expect(async () => {
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            for await (const _chunk of gatekeeper.getDataStream(mockCID)) {
                // consume stream
            }
        }).rejects.toThrow();
    });
});

describe('addBlock', () => {
    const mockBlock = { hash: 'mockHash', height: 1, time: 1234 };
    const mockRegistry = 'local';

    it('should add a block', async () => {
        nock(GatekeeperURL)
            .post(`${Endpoints.block}/${mockRegistry}`)
            .reply(200, 'true');

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const ok = await gatekeeper.addBlock(mockRegistry, mockBlock);

        expect(ok).toBe(true);
    });

    it('should throw exception on addBlock server error', async () => {
        nock(GatekeeperURL)
            .post(`${Endpoints.block}/${mockRegistry}`)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.addBlock(mockRegistry, mockBlock);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getBlock', () => {
    const mockBlock = { hash: 'mockHash', height: 1, time: 1234 };
    const mockRegistry = 'local';

    it('should return the latest block', async () => {
        nock(GatekeeperURL)
            .get(`${Endpoints.block}/${mockRegistry}/latest`)
            .reply(200, mockBlock);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const block = await gatekeeper.getBlock(mockRegistry);

        expect(block).toStrictEqual(mockBlock);
    });

    it('should return the block by hash', async () => {
        nock(GatekeeperURL)
            .get(`${Endpoints.block}/${mockRegistry}/${mockBlock.hash}`)
            .reply(200, mockBlock);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const block = await gatekeeper.getBlock(mockRegistry, mockBlock.hash);

        expect(block).toStrictEqual(mockBlock);
    });

    it('should return the block by height', async () => {
        nock(GatekeeperURL)
            .get(`${Endpoints.block}/${mockRegistry}/${mockBlock.height}`)
            .reply(200, mockBlock);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const block = await gatekeeper.getBlock(mockRegistry, mockBlock.height);

        expect(block).toStrictEqual(mockBlock);
    });

    it('routes numeric height zero to the genesis block', async () => {
        const genesis = { ...mockBlock, height: 0 };
        nock(GatekeeperURL).get(`${Endpoints.block}/${mockRegistry}/0`).reply(200, genesis);
        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        expect(await gatekeeper.getBlock(mockRegistry, 0)).toStrictEqual(genesis);
    });

    it('should throw exception on getBlock server error', async () => {
        nock(GatekeeperURL)
            .get(`${Endpoints.block}/${mockRegistry}/latest`)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.getBlock(mockRegistry);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

const CustomHeader = 'X-Custom-Header';
const CustomHeaderValue = 'CustomHeaderValue';

describe('addCustomHeader', () => {
    it('should add a custom header', async () => {
        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        gatekeeper.addCustomHeader(CustomHeader, CustomHeaderValue);

        // Use nock to intercept and inspect the header
        const scope = nock(GatekeeperURL)
            .get(Endpoints.registries)
            .matchHeader(CustomHeader, CustomHeaderValue)
            .reply(200, ['local', 'hyperswarm']);

        await gatekeeper.listRegistries();
        expect(scope.isDone()).toBe(true);
    });
});

describe('removeCustomHeader', () => {
    it('should remove a custom header', async () => {
        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        gatekeeper.addCustomHeader(CustomHeader, CustomHeaderValue);
        gatekeeper.removeCustomHeader(CustomHeader);

        // Use nock to intercept and ensure the header is not present
        const scope = nock(GatekeeperURL)
            .get(Endpoints.registries)
            .matchHeader(CustomHeader, (val) => val === undefined)
            .reply(200, ['local', 'hyperswarm']);

        await gatekeeper.listRegistries();
        expect(scope.isDone()).toBe(true);
    });
});

describe('generateDID', () => {
    const op: any = {
        type: 'create',
        created: new Date().toISOString(),
        registration: { version: 1, type: 'agent', registry: 'local' },
    };

    it('should return a generated DID', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.didGenerate, op)
            .reply(200, `"${MockDID}"`, { 'Content-Type': 'application/json' });

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const did = await gatekeeper.generateDID(op);

        expect(did).toBe(MockDID);
    });

    it('should throw exception on generateDID server error', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.didGenerate)
            .reply(400, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.generateDID(op);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('searchDocs', () => {
    it('should return matching DIDs', async () => {
        const mockResults = ['did:cid:abc123', 'did:cid:def456'];

        nock(GatekeeperURL)
            .get(Endpoints.search)
            .query({ q: 'test' })
            .reply(200, mockResults);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const results = await gatekeeper.searchDocs('test');

        expect(results).toStrictEqual(mockResults);
    });

    it('should return empty array when no matches', async () => {
        nock(GatekeeperURL)
            .get(Endpoints.search)
            .query({ q: 'nonexistent' })
            .reply(200, []);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const results = await gatekeeper.searchDocs('nonexistent');

        expect(results).toStrictEqual([]);
    });

    it('should throw exception on searchDocs server error', async () => {
        nock(GatekeeperURL)
            .get(Endpoints.search)
            .query({ q: 'test' })
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.searchDocs('test');
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('queryDocs', () => {
    const mockWhere = { 'notice.to[*]': { $in: ['did:cid:abc123'] } };

    it('should return matching DIDs', async () => {
        const mockResults = ['did:cid:xyz789'];

        nock(GatekeeperURL)
            .post(Endpoints.query, { where: mockWhere })
            .reply(200, mockResults);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const results = await gatekeeper.queryDocs(mockWhere);

        expect(results).toStrictEqual(mockResults);
    });

    it('should return empty array when no matches', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.query, { where: mockWhere })
            .reply(200, []);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        const results = await gatekeeper.queryDocs(mockWhere);

        expect(results).toStrictEqual([]);
    });

    it('should throw exception on queryDocs server error', async () => {
        nock(GatekeeperURL)
            .post(Endpoints.query)
            .reply(500, ServerError);

        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });

        try {
            await gatekeeper.queryDocs(mockWhere);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

it('sends a registry rewind through the authenticated client transport', async () => {
    const scope = nock(GatekeeperURL, { reqheaders: { 'X-Archon-Admin-Key': 'admin-test' } })
        .post('/api/v1/block/BTC:signet/rewind', { fromHeight: 100 }).reply(200, 'true');
    const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL, apiKey: 'admin-test' });
    await expect(gatekeeper.rewindRegistry('BTC:signet', 100)).resolves.toBe(true);
    expect(scope.isDone()).toBe(true);
});

it('names the credential it sends to its upstream', async () => {
    const keyed = await GatekeeperClient.create({ url: GatekeeperURL, apiKey: 'admin-test' });
    const plain = await GatekeeperClient.create({ url: GatekeeperURL });

    expect(keyed.upstreamHeaders()).toEqual({ 'X-Archon-Admin-Key': 'admin-test' });
    expect(plain.upstreamHeaders()).toEqual({});
});

it('propagates registry rewind failures for mediator retry', async () => {
    nock(GatekeeperURL).post('/api/v1/block/BTC:signet/rewind').reply(500, ServerError);
    const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
    await expect(gatekeeper.rewindRegistry('BTC:signet', 100)).rejects.toMatchObject(ServerError);
});

describe('getGenesis', () => {
    it('retrieves the genesis document from the explicit genesis endpoint', async () => {
        const operation = { didDocument: { id: 'did:cid:test' }, didDocumentData: { batch: { version: 1, ops: ['cid'] } } };
        nock(GatekeeperURL).get('/api/v1/did/did:cid:test/genesis').reply(200, operation);
        const gatekeeper = await GatekeeperClient.create({ url: GatekeeperURL });
        expect(await gatekeeper.getGenesis('did:cid:test')).toEqual(operation);
    });
});
