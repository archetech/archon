import express from 'express';
import request from 'supertest';
import CipherNode from '@didcid/cipher/node';
import Gatekeeper from '@didcid/gatekeeper';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory.ts';
import MemoryClient from '@didcid/ipfs/memory';
import { generateCID } from '@didcid/ipfs/utils';
import { copyJSON } from '@didcid/common/utils';
import type { DidCidDocument } from '@didcid/gatekeeper/types';
import TestHelper from './helper.ts';
import { createV1Router } from '../../services/gatekeeper/server/src/v1-router.ts';
import defaultConfig from '../../services/gatekeeper/server/src/config.js';

// `resolveVersionId` and `GET /api/v1/versions/:versionId` resolve a version from
// its version ID alone (#1962). The answer is what resolving the DID the
// operation targets with that versionId returns.

const mockConsole = {
    log: (): void => { },
    error: (): void => { },
    time: (): void => { },
    timeEnd: (): void => { },
} as unknown as typeof console;

const cipher = new CipherNode();
const ipfs = new MemoryClient();
let db: DbJsonMemory;
let gatekeeper: Gatekeeper;
let helper: TestHelper;

beforeAll(async () => {
    await ipfs.start();
});

afterAll(async () => {
    await ipfs.stop();
});

beforeEach(async () => {
    db = new DbJsonMemory('test');
    gatekeeper = new Gatekeeper({ db, ipfs, console: mockConsole, registries: ['local', 'hyperswarm'] });
    helper = new TestHelper(gatekeeper, cipher);
    await gatekeeper.resetDb();
});

type Keypair = ReturnType<typeof cipher.generateRandomJwk>;

async function createAgent(prefix?: string) {
    const keypair = cipher.generateRandomJwk();
    const did = await gatekeeper.createDID(await helper.createAgentOp(keypair, { prefix }));
    return { did, keypair };
}

async function update(did: string, keypair: Keypair, data: unknown) {
    const doc = await gatekeeper.resolveDID(did);
    doc.didDocumentData = data as never;
    await gatekeeper.updateDID(await helper.createUpdateOp(keypair, did, doc));
}

async function versionIds(did: string): Promise<string[]> {
    const [versions] = await gatekeeper.resolveVersions([did]);
    return versions.map(version => version.didDocumentMetadata!.versionId!);
}

// A resolution without the time it was made, which is all two reads of the
// same version can differ in.
function stripRetrieved(doc: DidCidDocument): DidCidDocument {
    const copy = copyJSON(doc);
    delete copy.didResolutionMetadata?.retrieved;
    return copy;
}

const NOT_FOUND = { didResolutionMetadata: { error: 'notFound' }, didDocument: {}, didDocumentMetadata: {} };

// An agent with three versions, whose update the preferred sibling displaced.
// The displaced update stays in the operation store.
async function agentWithDisplacedUpdate() {
    const { did, keypair } = await createAgent();
    const genesis = await gatekeeper.resolveDID(did);
    const siblings = [];

    for (let i = 0; i < 2; i++) {
        const doc = copyJSON(genesis);
        doc.didDocumentData = { sibling: i };
        const operation = await helper.createUpdateOp(keypair, did, doc);
        siblings.push({ operation, cid: await gatekeeper.generateCID(operation) });
    }
    // The larger CID arrives first and is accepted; the smaller one replaces it.
    siblings.sort((a, b) => (a.cid < b.cid ? 1 : -1));

    for (const [i, { operation }] of siblings.entries()) {
        await gatekeeper.importBatch([{ registry: 'local', operation, ordinal: [i], time: new Date().toISOString() }]);
        await gatekeeper.processEvents();
    }

    return { did, displaced: siblings[0].cid, accepted: siblings[1].cid };
}

describe('resolveVersionId', () => {
    it('returns each version of a DID as resolveDID returns it for that versionId', async () => {
        const { did, keypair } = await createAgent();
        await update(did, keypair, { n: 1 });
        await update(did, keypair, { n: 2 });
        const ids = await versionIds(did);
        expect(ids).toHaveLength(3);

        for (const [index, versionId] of ids.entries()) {
            const doc = await gatekeeper.resolveVersionId(versionId);

            expect(doc.didDocument!.id).toBe(did);
            expect(doc.didDocumentMetadata!.versionId).toBe(versionId);
            expect(doc.didDocumentMetadata!.versionSequence).toBe(String(index + 1));
            expect(stripRetrieved(doc)).toStrictEqual(stripRetrieved(await gatekeeper.resolveDID(did, { versionId })));
        }
    });

    it('finds the DID of a creation whose registration sets a prefix', async () => {
        const { did } = await createAgent('did:custom');
        const [versionId] = await versionIds(did);

        expect(did.startsWith('did:custom:')).toBe(true);
        const doc = await gatekeeper.resolveVersionId(versionId);
        expect(doc.didDocument!.id).toBe(did);
        expect(stripRetrieved(doc)).toStrictEqual(stripRetrieved(await gatekeeper.resolveDID(did, { versionId })));
    });

    it('returns every version of a deleted DID, the last one deactivated', async () => {
        const { did, keypair } = await createAgent();
        await update(did, keypair, { n: 1 });
        await gatekeeper.deleteDID(await helper.createDeleteOp(keypair, did));
        const ids = await versionIds(did);
        expect(ids).toHaveLength(3);

        for (const versionId of ids) {
            const doc = await gatekeeper.resolveVersionId(versionId);
            expect(stripRetrieved(doc)).toStrictEqual(stripRetrieved(await gatekeeper.resolveDID(did, { versionId })));
        }
        expect((await gatekeeper.resolveVersionId(ids[2])).didDocumentMetadata!.deactivated).toBe(true);
        expect((await gatekeeper.resolveVersionId(ids[1])).didDocumentMetadata!.deactivated).toBeUndefined();
    });

    it('returns notFound for a CID that names no stored operation', async () => {
        const { did } = await createAgent();
        const unknown = await generateCID({ not: 'an operation' }, { canonical: true });

        expect(await gatekeeper.resolveVersionId(unknown)).toStrictEqual(NOT_FOUND);
        expect(await gatekeeper.resolveDID(did, { versionId: unknown })).toStrictEqual(NOT_FOUND);
    });

    it('returns notFound for a stored operation that its DID\'s history did not accept', async () => {
        const { did, displaced, accepted } = await agentWithDisplacedUpdate();

        expect(await db.getOperation(displaced)).not.toBeNull();
        expect(await gatekeeper.resolveVersionId(displaced)).toStrictEqual(NOT_FOUND);
        expect(await gatekeeper.resolveDID(did, { versionId: displaced })).toStrictEqual(NOT_FOUND);
        expect((await gatekeeper.resolveVersionId(accepted)).didDocumentMetadata!.versionSequence).toBe('2');
    });

    it('returns notFound, not the latest version, for a value that is not a CID', async () => {
        const { did, keypair } = await createAgent();
        await update(did, keypair, { n: 1 });

        for (const value of ['not-a-cid', 'bafkreinosuchoperation', '__proto__', 'constructor', '', did]) {
            expect([value, await gatekeeper.resolveVersionId(value)]).toStrictEqual([value, NOT_FOUND]);
        }
    });

    it('changes nothing it reads', async () => {
        const { did, displaced } = await agentWithDisplacedUpdate();
        const ids = await versionIds(did);
        const exported = await gatekeeper.exportDIDs();
        const changes = await gatekeeper.listChanges({});
        const queue = await gatekeeper.getQueue('local');

        for (const versionId of [...ids, displaced, 'not-a-cid']) {
            await gatekeeper.resolveVersionId(versionId);
        }

        expect(await gatekeeper.exportDIDs()).toStrictEqual(exported);
        expect(await gatekeeper.listChanges({})).toStrictEqual(changes);
        expect(await gatekeeper.getQueue('local')).toStrictEqual(queue);
    });
});

describe('GET /api/v1/versions/:versionId', () => {
    function createApp() {
        const app = express();
        app.use(express.json());
        app.use('/api/v1', createV1Router({
            gatekeeper,
            config: { ...defaultConfig, adminApiKey: 'test-admin-key', fallbackURL: '', confirmFallbackURL: '' } as any,
            logger: { error: () => { } } as any,
            isReady: () => true,
            getStatus: async () => ({}),
        } as any));
        return app;
    }

    // The two reads of one version, which must agree in status, headers and body.
    async function bothReads(app: express.Express, did: string, versionId: string) {
        const byId = await request(app).get(`/api/v1/versions/${encodeURIComponent(versionId)}`);
        const byDid = await request(app).get(`/api/v1/did/${did}?versionId=${encodeURIComponent(versionId)}`);

        expect(byId.status).toBe(byDid.status);
        expect(byId.headers['content-type']).toBe(byDid.headers['content-type']);
        expect(stripRetrieved(byId.body)).toStrictEqual(stripRetrieved(byDid.body));
        return byId;
    }

    it('answers as GET /did/<DID>?versionId= does, for every version of a deleted DID', async () => {
        const app = createApp();
        const { did, keypair } = await createAgent();
        await update(did, keypair, { n: 1 });
        await gatekeeper.deleteDID(await helper.createDeleteOp(keypair, did));

        for (const [index, versionId] of (await versionIds(did)).entries()) {
            const response = await bothReads(app, did, versionId);
            expect(response.status).toBe(200);
            expect(response.body.didDocument.id).toBe(did);
            expect(response.body.didDocumentMetadata.versionSequence).toBe(String(index + 1));
        }
    });

    it('answers notFound as GET /did/<DID>?versionId= does, for an unknown CID and a displaced update', async () => {
        const app = createApp();
        const { did, displaced } = await agentWithDisplacedUpdate();
        const unknown = await generateCID({ not: 'an operation' }, { canonical: true });

        for (const versionId of [unknown, displaced]) {
            const response = await bothReads(app, did, versionId);
            expect(response.status).toBe(200);
            expect(response.body).toStrictEqual(NOT_FOUND);
        }
    });

    it('answers notFound for a value that is not a CID, including one that holds a slash', async () => {
        const app = createApp();
        await createAgent();

        for (const value of ['not-a-cid', 'bafkreinosuchoperation', '__proto__', 'a/../b']) {
            const response = await request(app).get(`/api/v1/versions/${encodeURIComponent(value)}`);
            expect([value, response.status, response.body]).toStrictEqual([value, 200, NOT_FOUND]);
        }
    });

    it('refuses any other resolution option as invalidOptions', async () => {
        const app = createApp();
        const { did, keypair } = await createAgent();
        await update(did, keypair, { n: 1 });
        const [first] = await versionIds(did);

        for (const query of [
            'versionTime=2026-01-01T00:00:00Z', 'versionSequence=1', `versionId=${first}`,
            'confirm=true', 'confirm=false', 'verify=true', 'versionSequence=',
        ]) {
            const response = await request(app).get(`/api/v1/versions/${first}?${query}`);
            expect([query, response.status, response.body]).toStrictEqual([
                query, 200, { didResolutionMetadata: { error: 'invalidOptions' }, didDocument: {}, didDocumentMetadata: {} },
            ]);
        }
    });
});
