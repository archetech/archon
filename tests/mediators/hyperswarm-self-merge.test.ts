import { appendFile, mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import CipherNode from '@didcid/cipher/node';
import Gatekeeper from '@didcid/gatekeeper';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory.ts';
import MemoryClient from '@didcid/ipfs/memory';
import { generateCID } from '@didcid/ipfs/utils';
import type { Operation } from '@didcid/gatekeeper/types';
import type { EcdsaJwkPair } from '@didcid/cipher/types';
import TestHelper, { anchorEvent } from '../gatekeeper/helper.ts';
import { createEvents } from '../../services/mediators/hyperswarm/src/events.ts';
import {
    MERGE_BYTES,
    SelfMerge,
    SelfMergeDeps,
    SelfMergeState,
    expectedRegistries,
    fileStore,
} from '../../services/mediators/hyperswarm/src/self-merge.ts';

const quiet = {
    log: (): void => { },
    error: (): void => { },
    time: (): void => { },
    timeEnd: (): void => { },
} as unknown as typeof console;

const cipher = new CipherNode();
const ipfs = new MemoryClient();
const gatekeeper = new Gatekeeper({
    db: new DbJsonMemory('self-merge'),
    ipfs,
    console: quiet,
    registries: ['local', 'hyperswarm', 'BTC:signet'],
});
const helper = new TestHelper(gatekeeper, cipher);

let dir: string;

beforeAll(async () => {
    await ipfs.start();
});

afterAll(async () => {
    await ipfs.stop();
});

beforeEach(async () => {
    await gatekeeper.resetDb();
    dir = await mkdtemp(join(tmpdir(), 'self-merge-'));
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

function deps(overrides: Partial<SelfMergeDeps> = {}): SelfMergeDeps {
    return {
        importOperations: operations => gatekeeper.importBatch(createEvents(operations)),
        processEvents: () => gatekeeper.processEvents(),
        exportDIDs: dids => gatekeeper.exportDIDs(dids),
        getDIDs: async () => await gatekeeper.getDIDs() as string[],
        generateDID: operation => gatekeeper.generateDID(operation),
        key: operation => cipher.hashJSON(operation),
        wait: async () => { },
        ...overrides,
    };
}

async function selfMerge(overrides: Partial<SelfMergeDeps> = {}): Promise<SelfMerge> {
    const merge = new SelfMerge(fileStore(join(dir, 'self-merge.json')), deps(overrides));
    await merge.load();
    return merge;
}

function stored(): Promise<SelfMergeState> {
    return fileStore(join(dir, 'self-merge.json')).load();
}

const receipts = async (did: string) => (await gatekeeper.exportDID(did)).map(event => event.registry);

// What the mediator does with the Gatekeeper's queue: record it, then clear it.
async function relay(merge: SelfMerge): Promise<Operation[]> {
    const queue = await gatekeeper.getQueue('hyperswarm');
    await merge.hold(queue);
    await gatekeeper.clearQueue('hyperswarm', queue);
    return queue;
}

async function agent(registry = 'hyperswarm'): Promise<{ did: string; keypair: EcdsaJwkPair }> {
    const keypair = cipher.generateRandomJwk();
    const did = await gatekeeper.createDID(await helper.createAgentOp(keypair, { registry }));
    return { did, keypair };
}

async function update(did: string, keypair: EcdsaJwkPair, change: (doc: any) => void = () => { }): Promise<Operation> {
    const doc = await gatekeeper.resolveDID(did);
    change(doc);
    const operation = await helper.createUpdateOp(keypair, did, doc);
    expect(await gatekeeper.updateDID(operation)).toBe(true);
    return operation;
}

describe('expectedRegistries', () => {
    it('confirms a migration on the registry it leaves and its successors on the new one', async () => {
        const { did, keypair } = await agent('hyperswarm');
        await update(did, keypair, doc => { doc.didDocumentRegistration.registry = 'BTC:signet'; });
        await update(did, keypair);

        expect(expectedRegistries(await gatekeeper.exportDID(did))).toEqual(['hyperswarm', 'hyperswarm', 'BTC:signet']);
    });
});

describe('SelfMerge', () => {
    it('gives a relayed operation its hyperswarm receipt and then lets it go', async () => {
        const { did } = await agent();
        const merge = await selfMerge();
        await relay(merge);

        expect(merge.pending).toBe(1);
        expect((await stored()).pending).toHaveLength(1);

        expect(await merge.retry()).toEqual({ busy: false, completed: 1, pending: 0 });
        expect(await receipts(did)).toEqual(['hyperswarm']);
        expect((await stored()).pending).toEqual([]);
    });

    it('merges at the next start what a mediator stopped between relaying and merging', async () => {
        const { did } = await agent();
        await relay(await selfMerge());
        expect(await receipts(did)).toEqual(['local']);

        const restarted = await selfMerge();
        expect(restarted.pending).toBe(1);
        await restarted.retry();

        expect(await receipts(did)).toEqual(['hyperswarm']);
        expect(restarted.pending).toBe(0);
    });

    it('keeps everything when an import fails, and merges it on the next try', async () => {
        const { did } = await agent();
        let fail = true;
        const merge = await selfMerge({
            importOperations: async operations => {
                if (fail) throw new Error('Gatekeeper unavailable');
                return gatekeeper.importBatch(createEvents(operations));
            },
        });
        await relay(merge);

        await expect(merge.retry()).rejects.toThrow('Gatekeeper unavailable');
        expect(merge.pending).toBe(1);
        expect((await stored()).pending).toHaveLength(1);

        fail = false;
        await merge.retry();
        expect(merge.pending).toBe(0);
        expect(await receipts(did)).toEqual(['hyperswarm']);
    });

    it('keeps everything while the Gatekeeper is busy processing', async () => {
        const { did } = await agent();
        let busy = true;
        const merge = await selfMerge({
            processEvents: async () => busy ? { busy: true } : gatekeeper.processEvents(),
        });
        await relay(merge);

        expect(await merge.retry()).toEqual({ busy: true, completed: 0, pending: 1 });
        expect(await receipts(did)).toEqual(['local']);

        busy = false;
        expect(await merge.retry()).toEqual({ busy: false, completed: 1, pending: 0 });
        expect(await receipts(did)).toEqual(['hyperswarm']);
    });

    it('keeps an operation whose receipt is still waiting to be processed', async () => {
        const { did } = await agent();
        let process = false;
        const merge = await selfMerge({
            processEvents: async () => process ? gatekeeper.processEvents() : { added: 0, merged: 0, rejected: 0, pending: 1 },
        });
        await relay(merge);

        expect(await merge.retry()).toEqual({ busy: false, completed: 0, pending: 1 });

        process = true;
        expect(await merge.retry()).toEqual({ busy: false, completed: 1, pending: 0 });
        expect(await receipts(did)).toEqual(['hyperswarm']);
    });

    it('lets a chain operation go once its history holds it, keeping its chain receipt', async () => {
        const { did } = await agent('BTC:signet');
        const [event] = await gatekeeper.exportDID(did);
        anchorEvent(event, 'BTC:signet', 100);
        await gatekeeper.importBatch([event]);
        await gatekeeper.processEvents();

        const merge = await selfMerge();
        await relay(merge);

        expect(await merge.retry()).toEqual({ busy: false, completed: 1, pending: 0 });
        expect(await receipts(did)).toEqual(['BTC:signet']);
    });

    it('lets an operation go once a preferred sibling has displaced it', async () => {
        const { did, keypair } = await agent();
        const doc = await gatekeeper.resolveDID(did);
        const first = await helper.createUpdateOp(keypair, did, { ...doc, didDocumentData: { n: 1 } });
        const second = await helper.createUpdateOp(keypair, did, { ...doc, didDocumentData: { n: 2 } });
        const cid = (operation: Operation) => generateCID(operation, { canonical: true });
        const [preferred, displaced] = (await cid(first)) < (await cid(second)) ? [first, second] : [second, first];

        expect(await gatekeeper.updateDID(displaced)).toBe(true);
        const merge = await selfMerge();
        const relayed = await relay(merge);
        expect(relayed.map(operation => cipher.hashJSON(operation))).toContain(cipher.hashJSON(displaced));

        await gatekeeper.importBatch(createEvents([preferred]));
        await gatekeeper.processEvents();
        const history = (await gatekeeper.exportDID(did)).map(event => cipher.hashJSON(event.operation));
        expect(history).toContain(cipher.hashJSON(preferred));
        expect(history).not.toContain(cipher.hashJSON(displaced));

        await merge.retry();
        expect(merge.pending).toBe(0);
    });

    it('lets an operation go that the Gatekeeper rejects on import', async () => {
        const { did } = await agent();
        const merge = await selfMerge();
        const [valid] = await relay(merge);
        const malformed = { ...valid, proof: undefined } as Operation;
        await merge.hold([malformed]);

        expect(await merge.retry()).toEqual({ busy: false, completed: 2, pending: 0 });
        expect(await receipts(did)).toEqual(['hyperswarm']);
    });
});

describe('SelfMerge storage and imports', () => {
    it('splits an import by size as well as by count', async () => {
        const sizes: number[] = [];
        const big = (n: number) => ({ type: 'create', created: '2026-01-01T00:00:00Z', data: `${n}`.padEnd(64 * 1024, 'x') } as unknown as Operation);
        const merge = await selfMerge({
            importOperations: async operations => {
                sizes.push(Buffer.byteLength(JSON.stringify(operations)));
                return { queued: operations.length, processed: 0, rejected: 0, total: 0 };
            },
            processEvents: async () => ({ busy: true }),
        });
        await merge.hold(Array.from({ length: 100 }, (_, n) => big(n)));

        await merge.retry();
        expect(sizes.length).toBeGreaterThan(1);
        expect(Math.max(...sizes)).toBeLessThanOrEqual(MERGE_BYTES);
    });

    it('appends what it holds and completes, and reads it back after a restart', async () => {
        const store = fileStore(join(dir, 'self-merge.json'));
        await store.add([{ key: 'a', operation: { type: 'create' } as Operation }]);
        await store.add([{ key: 'b', operation: { type: 'create' } as Operation }]);
        await store.remove(['a']);
        // A line cut short by a crash.
        await appendFile(join(dir, 'self-merge.json'), '{"add":[{"key":"c"');

        expect((await store.load()).pending.map(held => held.key)).toEqual(['b']);
        const merge = await selfMerge();
        expect(merge.pending).toBe(1);
    });

    it('asks the Gatekeeper for the DID of a relayed create once, and never for one read from a history', async () => {
        const { did } = await agent();
        await gatekeeper.clearQueue('hyperswarm', await gatekeeper.getQueue('hyperswarm'));
        let asked = 0;
        const merge = await selfMerge({
            generateDID: operation => { asked++; return gatekeeper.generateDID(operation); },
        });
        await merge.recover();
        expect(asked).toBe(0);
        expect(await receipts(did)).toEqual(['hyperswarm']);

        await agent();
        let busy = true;
        const relayed = await selfMerge({
            generateDID: operation => { asked++; return gatekeeper.generateDID(operation); },
            processEvents: async () => busy ? { added: 0, merged: 0, rejected: 0, pending: 1 } : gatekeeper.processEvents(),
        });
        await relay(relayed);
        await relayed.retry();
        busy = false;
        await relayed.retry();
        expect(asked).toBe(1);
        expect(relayed.pending).toBe(0);
    });
});

describe('SelfMerge with updates and a long-held operation', () => {
    it('keeps an update whose receipt is still waiting, looked up by the DID it names', async () => {
        const { did, keypair } = await agent();
        await gatekeeper.clearQueue('hyperswarm', await gatekeeper.getQueue('hyperswarm'));
        await update(did, keypair);
        let process = false;
        let asked = 0;
        const merge = await selfMerge({
            processEvents: async () => process ? gatekeeper.processEvents() : { added: 0, merged: 0, rejected: 0, pending: 1 },
            generateDID: operation => { asked++; return gatekeeper.generateDID(operation); },
        });
        await relay(merge);

        expect(await merge.retry()).toEqual({ busy: false, completed: 0, pending: 1 });
        expect(asked).toBe(0);

        process = true;
        expect(await merge.retry()).toEqual({ busy: false, completed: 1, pending: 0 });
        expect(await receipts(did)).toEqual(['local', 'hyperswarm']);
    });

    it('rewrites the journal while an operation stays held, so it does not grow with the traffic', async () => {
        const path = join(dir, 'self-merge.json');
        const store = fileStore(path);
        let compactions = 0;
        let removals = 0;
        const counted = { ...store, compact: (state: SelfMergeState) => { compactions++; return store.compact(state); }, remove: (keys: string[]) => { removals++; return store.remove(keys); } };
        const op = (n: number) => ({ type: 'create', created: `${n}` } as unknown as Operation);
        const stuck = op(-1);
        const merge = new SelfMerge(counted, deps({
            importOperations: async operations => ({ queued: operations.length, processed: 0, rejected: 0, total: 0 }),
            processEvents: async () => ({ added: 0, merged: 0, rejected: 0, pending: 0 }),
            generateDID: async () => 'did:cid:x',
            // The stuck operation is in the history awaiting its receipt; the
            // others are displaced, so they complete.
            exportDIDs: async dids => dids.map(() => [{ registry: 'local', time: '', ordinal: [0], operation: { ...stuck, registration: { registry: 'hyperswarm' } } as Operation }]),
            key: operation => JSON.stringify(operation),
        }));
        await merge.load();
        compactions = 0;
        await merge.hold([{ ...stuck, registration: { registry: 'hyperswarm' } } as Operation]);

        for (let n = 0; n < 1500; n++) {
            await merge.hold([op(n)]);
            await merge.retry();
        }

        expect(merge.pending).toBe(1);
        expect(removals).toBeGreaterThan(0);
        expect(compactions).toBeGreaterThan(0);
        expect(compactions).toBeLessThan(10);
        expect((await store.load()).pending).toHaveLength(1);
    }, 30_000);
});

describe('SelfMerge.recover', () => {
    it('restores a lost hyperswarm receipt once, and remembers that it did through a restart', async () => {
        const { did, keypair } = await agent();
        await update(did, keypair);
        // Relayed, but never merged: the receipts a failed merge lost.
        await gatekeeper.clearQueue('hyperswarm', await gatekeeper.getQueue('hyperswarm'));
        expect(await receipts(did)).toEqual(['local', 'local']);

        const merge = await selfMerge();
        expect(await merge.recover()).toBe(true);
        expect(await receipts(did)).toEqual(['hyperswarm', 'hyperswarm']);
        expect(merge.pending).toBe(0);
        expect(typeof (await stored()).recovered).toBe('string');

        const imports: Operation[][] = [];
        const restarted = await selfMerge({
            importOperations: async operations => { imports.push(operations); return gatekeeper.importBatch(createEvents(operations)); },
        });
        expect(restarted.recovered).toBe(true);
        expect(await restarted.recover()).toBe(false);
        expect(imports).toEqual([]);
    });

    it('imports nothing for an operation that already has its hyperswarm receipt', async () => {
        await agent();
        const merge = await selfMerge();
        await relay(merge);
        await merge.retry();

        const imports: Operation[][] = [];
        const second = new SelfMerge(fileStore(join(dir, 'other.json')), deps({
            importOperations: async operations => { imports.push(operations); return gatekeeper.importBatch(createEvents(operations)); },
        }));
        await second.load();
        expect(await second.recover()).toBe(true);
        expect(imports).toEqual([]);
    });

    it('runs again at the next start after a pass is interrupted', async () => {
        const { did } = await agent();
        await gatekeeper.clearQueue('hyperswarm', await gatekeeper.getQueue('hyperswarm'));

        const interrupted = await selfMerge({
            exportDIDs: async () => { throw new Error('connection reset'); },
        });
        await expect(interrupted.recover()).rejects.toThrow('connection reset');
        expect(interrupted.recovered).toBe(false);

        const restarted = await selfMerge();
        expect(restarted.recovered).toBe(false);
        expect(await restarted.recover()).toBe(true);
        expect(await receipts(did)).toEqual(['hyperswarm']);
    });

    it('waits for a busy Gatekeeper, and finishes with what is still held', async () => {
        const { did } = await agent();
        await gatekeeper.clearQueue('hyperswarm', await gatekeeper.getQueue('hyperswarm'));

        let busy = 3;
        const waits: number[] = [];
        const merge = await selfMerge({
            processEvents: async () => busy-- > 0 ? { busy: true } : gatekeeper.processEvents(),
            wait: async ms => { waits.push(ms); },
        });
        expect(await merge.recover()).toBe(true);
        expect(waits).toHaveLength(3);
        expect(await receipts(did)).toEqual(['hyperswarm']);

        await gatekeeper.resetDb();
        const { did: other } = await agent();
        await gatekeeper.clearQueue('hyperswarm', await gatekeeper.getQueue('hyperswarm'));
        const stuck = new SelfMerge(fileStore(join(dir, 'stuck.json')), deps({
            processEvents: async () => ({ busy: true }),
        }));
        await stuck.load();
        expect(await stuck.recover()).toBe(true);
        expect(stuck.recovered).toBe(true);
        expect(stuck.pending).toBe(1);
        expect(await receipts(other)).toEqual(['local']);
    });

    it('selects operations by the registry each is confirmed on, across migrations', async () => {
        // Into hyperswarm: the migration is confirmed on BTC:signet, what follows on hyperswarm.
        const into = await agent('BTC:signet');
        await update(into.did, into.keypair, doc => { doc.didDocumentRegistration.registry = 'hyperswarm'; });
        await update(into.did, into.keypair);
        // Out of hyperswarm: the migration is confirmed on hyperswarm, what follows on BTC:signet.
        const out = await agent('hyperswarm');
        await update(out.did, out.keypair, doc => { doc.didDocumentRegistration.registry = 'BTC:signet'; });
        await update(out.did, out.keypair);
        await gatekeeper.clearQueue('hyperswarm', await gatekeeper.getQueue('hyperswarm'));

        const merge = await selfMerge();
        expect(await merge.recover()).toBe(true);

        expect(await receipts(into.did)).toEqual(['local', 'local', 'hyperswarm']);
        expect(await receipts(out.did)).toEqual(['hyperswarm', 'hyperswarm', 'local']);
        expect(merge.pending).toBe(0);
    });
});
