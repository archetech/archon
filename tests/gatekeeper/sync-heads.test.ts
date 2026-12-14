import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import CipherNode from '@didcid/cipher/node';
import Gatekeeper from '@didcid/gatekeeper';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory.ts';
import MemoryClient from '@didcid/ipfs/memory';
import { copyJSON } from '@didcid/common/utils';
import type { EcdsaJwkPair } from '@didcid/cipher/types';
import type { GatekeeperEvent, Operation } from '@didcid/gatekeeper/types';
import TestHelper, { anchorEvent } from './helper.ts';
import { createV1Router } from '../../services/gatekeeper/server/src/v1-router.ts';
import defaultConfig from '../../services/gatekeeper/server/src/config.js';

// Each exportable DID's head is the canonical CID of the last operation in its
// accepted history, which resolution reports as `versionId` (#1991).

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

function createGatekeeper(): Gatekeeper {
    return new Gatekeeper({ db, ipfs, console: mockConsole, registries: ['local', 'hyperswarm', 'BTC:signet'] });
}

beforeAll(async () => {
    await ipfs.start();
});

afterAll(async () => {
    await ipfs.stop();
});

beforeEach(async () => {
    db = new DbJsonMemory('test');
    gatekeeper = createGatekeeper();
    helper = new TestHelper(gatekeeper, cipher);
    await gatekeeper.resetDb();
});

async function createAgent(registry = 'hyperswarm') {
    const keypair = cipher.generateRandomJwk();
    const did = await gatekeeper.createDID(await helper.createAgentOp(keypair, { registry }));
    return { did, keypair };
}

async function updateOp(keypair: EcdsaJwkPair, did: string, data: unknown): Promise<Operation> {
    const doc = await gatekeeper.resolveDID(did);
    doc.didDocumentData = data as never;
    return helper.createUpdateOp(keypair, did, doc);
}

async function update(keypair: EcdsaJwkPair, did: string, data: unknown) {
    await gatekeeper.updateDID(await updateOp(keypair, did, data));
}

// Every page, followed from the start as the mediator reads it.
async function allHeads(limit?: number): Promise<[string, string][]> {
    const heads: [string, string][] = [];
    let after: string | undefined;

    for (;;) {
        const page = await gatekeeper.listHeads({ after, limit });
        heads.push(...page.heads);
        if (!page.next) return heads;
        after = page.next;
    }
}

// The heads are exactly the exportable DIDs, each with resolution's versionId.
async function expectHeadsMatchResolution(): Promise<[string, string][]> {
    const heads = await allHeads();
    const exportable: string[] = [];

    for (const did of await gatekeeper.getDIDs() as string[]) {
        if ((await gatekeeper.exportBatch([did])).length) exportable.push(did);
    }
    expect(heads.map(([did]) => did)).toStrictEqual([...exportable].sort());

    for (const [did, head] of heads) {
        const doc = await gatekeeper.resolveDID(did);
        expect([did, head]).toStrictEqual([did, doc.didDocumentMetadata!.versionId]);
    }
    return heads;
}

function headOf(heads: [string, string][], did: string): string | undefined {
    return heads.find(([each]) => each === did)?.[1];
}

describe('listHeads', () => {
    it('is empty on an empty node', async () => {
        expect(await gatekeeper.listHeads()).toStrictEqual({ heads: [] });
    });

    it('gives each exportable DID the versionId of its last operation after creates and updates', async () => {
        const first = await createAgent();
        const second = await createAgent();
        await update(first.keypair, first.did, { n: 1 });
        await update(first.keypair, first.did, { n: 2 });

        const heads = await expectHeadsMatchResolution();

        expect(heads).toHaveLength(2);
        expect(headOf(heads, second.did)).toBe((await gatekeeper.resolveDID(second.did)).didDocumentMetadata!.versionId);
    });

    it('leaves out a DID whose operations are all local, and adds it once an update leaves local', async () => {
        const local = await createAgent('local');
        const shared = await createAgent();

        expect((await gatekeeper.listHeads()).heads.map(([did]) => did)).toStrictEqual([shared.did]);
        expect(await gatekeeper.lookupHeads([local.did])).toStrictEqual({ heads: [] });

        const doc = await gatekeeper.resolveDID(local.did);
        doc.didDocumentRegistration!.registry = 'hyperswarm';
        await gatekeeper.updateDID(await helper.createUpdateOp(local.keypair, local.did, doc));

        const heads = await expectHeadsMatchResolution();
        expect(heads.map(([did]) => did)).toContain(local.did);
    });

    it('follows the preferred sibling among competing successors', async () => {
        const { did, keypair } = await createAgent();
        const genesis = await gatekeeper.resolveDID(did);
        const operations: Operation[] = [];

        for (let i = 0; i < 3; i++) {
            const doc = copyJSON(genesis);
            doc.didDocumentData = { sibling: i };
            operations.push(await helper.createUpdateOp(keypair, did, doc));
        }

        // Delivered with the least preferred first, so the head is replaced.
        const ids = await Promise.all(operations.map(operation => gatekeeper.generateCID(operation)));
        const order = operations.map((operation, i) => ({ operation, id: ids[i] })).sort((a, b) => (a.id < b.id ? 1 : -1));
        for (const [i, { operation }] of order.entries()) {
            await gatekeeper.importBatch([{ registry: 'hyperswarm', operation, ordinal: [i], time: operation.proof!.created! }]);
            await gatekeeper.processEvents();
        }

        const heads = await expectHeadsMatchResolution();
        expect(headOf(heads, did)).toBe([...ids].sort()[0]);
    });

    it('is rebuilt at restart from the replayed histories, and follows a replay of a late predecessor', async () => {
        const { did, keypair } = await createAgent();
        await update(keypair, did, { n: 1 });

        const peerDb = new DbJsonMemory('peer');
        const peer = new Gatekeeper({ db: peerDb, ipfs, console: mockConsole, registries: ['local', 'hyperswarm', 'BTC:signet'] });
        await peer.resetDb();

        // The update arrives before the create it follows.
        const events = await gatekeeper.exportBatch([did]);
        await peer.importBatch([events[1]]);
        await peer.processEvents();
        expect(await peer.listHeads()).toStrictEqual({ heads: [] });
        await peer.importBatch([events[0]]);
        await peer.processEvents();

        const expected = await expectHeadsMatchResolution();
        expect(await peer.listHeads()).toStrictEqual({ heads: expected });

        gatekeeper = createGatekeeper();
        expect(await gatekeeper.listHeads()).toStrictEqual({ heads: expected });
    });

    it('drops a deleted DID\'s head to the deletion, and a removed DID\'s head entirely', async () => {
        const deleted = await createAgent();
        const removed = await createAgent();

        await gatekeeper.deleteDID(await helper.createDeleteOp(deleted.keypair, deleted.did));
        await gatekeeper.removeDIDs([removed.did]);

        const heads = await expectHeadsMatchResolution();
        expect(heads.map(([did]) => did)).toStrictEqual([deleted.did]);
        expect((await gatekeeper.resolveDID(deleted.did)).didDocumentMetadata!.deactivated).toBe(true);
    });

    it('drops the head of a DID removed by garbage collection', async () => {
        const { did, keypair } = await createAgent();
        const expiring = await gatekeeper.createDID(await helper.createAssetOp(did, keypair, { registry: 'hyperswarm', validUntil: new Date().toISOString() }));

        expect((await gatekeeper.listHeads()).heads.map(([each]) => each)).toContain(expiring);

        const { expired } = await gatekeeper.verifyDb({ chatty: false });

        expect(expired).toBe(1);
        const heads = await expectHeadsMatchResolution();
        expect(heads.map(([each]) => each)).toStrictEqual([did]);
    });

    it('does not change a head for a restamped receipt or a chain anchor of the same operation', async () => {
        const { did, keypair } = await createAgent('BTC:signet');
        await update(keypair, did, { n: 1 });
        const before = await allHeads();
        const sequence = (await gatekeeper.listChanges()).sequence;

        const events: GatekeeperEvent[] = await gatekeeper.exportBatch([did]);
        await gatekeeper.importBatch(events.map((event, i) => ({ registry: 'hyperswarm', operation: event.operation, ordinal: [100 + i], time: event.operation.proof!.created! })));
        await gatekeeper.processEvents();
        for (const [i, event] of events.entries()) anchorEvent(event, 'BTC:signet', 10, i);
        await gatekeeper.importBatch(events);
        await gatekeeper.processEvents();

        // The anchor did change the history; the head stayed.
        expect((await gatekeeper.listChanges()).sequence).toBeGreaterThan(sequence);
        expect(await allHeads()).toStrictEqual(before);
        await expectHeadsMatchResolution();
    });

    it('pages through every DID once, in ascending order', async () => {
        const dids: string[] = [];
        for (let n = 0; n < 7; n++) dids.push((await createAgent()).did);
        dids.sort();

        for (const limit of [1, 2, 3, 7, 8]) {
            const heads = await allHeads(limit);
            expect([limit, heads.map(([did]) => did)]).toStrictEqual([limit, dids]);
        }

        const first = await gatekeeper.listHeads({ limit: 3 });
        expect(first.next).toBe(dids[2]);
        expect((await gatekeeper.listHeads({ after: dids[2] })).heads.map(([did]) => did)).toStrictEqual(dids.slice(3));
        // A DID between two listed ones, or past the last, starts at the next one.
        expect((await gatekeeper.listHeads({ after: `${dids[2]}0` })).heads.map(([did]) => did)).toStrictEqual(dids.slice(3));
        expect(await gatekeeper.listHeads({ after: `${dids[6]}0` })).toStrictEqual({ heads: [] });
        // A cursor with another prefix comes before or after every DID listed.
        expect((await gatekeeper.listHeads({ after: 'did:a:zzz' })).heads.map(([did]) => did)).toStrictEqual(dids);
        expect(await gatekeeper.listHeads({ after: 'did:other:aaa' })).toStrictEqual({ heads: [] });
        expect((await gatekeeper.listHeads({ limit: 7 })).next).toBeUndefined();
    });

    it('answers a limit above 10,000 with at most 10,000 heads, and rejects invalid parameters', async () => {
        await createAgent();
        expect((await gatekeeper.listHeads({ limit: 1_000_000 })).heads).toHaveLength(1);

        for (const [options, field] of [
            [{ limit: 0 }, 'limit'],
            [{ limit: 1.5 }, 'limit'],
            [{ limit: NaN }, 'limit'],
            [{ after: '' }, 'after'],
        ] as const) {
            await expect(gatekeeper.listHeads(options)).rejects.toThrow(`Invalid parameter: ${field}`);
        }
    });

    it('returns at most 10,000 heads in a page', async () => {
        const index = (gatekeeper as unknown as { eventIndex: { headsAfter: (after: string | undefined, limit: number) => unknown } }).eventIndex;
        const spy = jest.spyOn(index, 'headsAfter');

        await gatekeeper.listHeads({ limit: 20_000 });

        expect(spy).toHaveBeenCalledWith(undefined, 10_000);
    });
});

describe('lookupHeads', () => {
    it('returns only the DIDs asked for that have a head, once each', async () => {
        const first = await createAgent();
        const second = await createAgent();
        const local = await createAgent('local');
        const heads = await allHeads();

        expect(await gatekeeper.lookupHeads([second.did, local.did, 'did:cid:missing', second.did])).toStrictEqual({
            heads: [[second.did, headOf(heads, second.did)]],
        });
        expect(await gatekeeper.lookupHeads([first.did, second.did])).toStrictEqual({
            heads: [[first.did, headOf(heads, first.did)], [second.did, headOf(heads, second.did)]],
        });
        expect(await gatekeeper.lookupHeads([])).toStrictEqual({ heads: [] });
        // Only the DID as this node names it, not another prefix with the same suffix.
        expect(await gatekeeper.lookupHeads([first.did.replace('did:cid:', 'did:other:')])).toStrictEqual({ heads: [] });
    });

    it('rejects a list that is not of strings or has more than 10,000 DIDs', async () => {
        for (const dids of [undefined, 'did:cid:x', [1], new Array(10_001).fill('did:cid:x')]) {
            await expect(gatekeeper.lookupHeads(dids as never)).rejects.toThrow('Invalid parameter: dids');
        }
        expect(await gatekeeper.lookupHeads(new Array(10_000).fill('did:cid:x'))).toStrictEqual({ heads: [] });
    });
});

describe('/api/v1/sync/heads', () => {
    function app() {
        const server = express();
        server.use(express.json({ limit: '10mb' }));
        server.use('/api/v1', createV1Router({
            gatekeeper,
            config: { ...defaultConfig, adminApiKey: 'test-admin-key', fallbackURL: '', confirmFallbackURL: '' } as any,
            logger: { error: () => { } } as any,
            isReady: () => true,
            getStatus: async () => ({}),
        } as any));
        return server;
    }

    it('requires the admin key', async () => {
        expect((await request(app()).get('/api/v1/sync/heads')).status).toBe(401);
        expect((await request(app()).post('/api/v1/sync/heads').send({ dids: [] })).status).toBe(401);
    });

    it('lists pages and looks up DIDs', async () => {
        const dids = [(await createAgent()).did, (await createAgent()).did].sort();
        const heads = await allHeads();
        const server = app();

        const first = await request(server).get('/api/v1/sync/heads?limit=1').set('X-Archon-Admin-Key', 'test-admin-key');
        expect(first.status).toBe(200);
        expect(first.body).toStrictEqual({ heads: [heads[0]], next: dids[0] });

        const rest = await request(server).get(`/api/v1/sync/heads?after=${encodeURIComponent(first.body.next)}`).set('X-Archon-Admin-Key', 'test-admin-key');
        expect(rest.body).toStrictEqual({ heads: [heads[1]] });

        const lookup = await request(server).post('/api/v1/sync/heads').set('X-Archon-Admin-Key', 'test-admin-key').send({ dids: [dids[1]] });
        expect(lookup.status).toBe(200);
        expect(lookup.body).toStrictEqual({ heads: [heads[1]] });
    });

    it('answers 400 for an invalid parameter or list', async () => {
        const server = app();

        for (const query of ['limit=0', 'limit=1e1', 'limit=ten', 'limit=1&limit=2', 'after=', 'after=a&after=b']) {
            const response = await request(server).get(`/api/v1/sync/heads?${query}`).set('X-Archon-Admin-Key', 'test-admin-key');
            expect([query, response.status]).toStrictEqual([query, 400]);
            expect(response.body.error).toMatch(/^Invalid parameter: (after|limit)$/);
        }
        for (const body of [{}, { dids: 'did:cid:x' }, { dids: [1] }]) {
            const response = await request(server).post('/api/v1/sync/heads').set('X-Archon-Admin-Key', 'test-admin-key').send(body);
            expect(response.status).toBe(400);
            expect(response.body.error).toBe('Invalid parameter: dids');
        }
    });
});
