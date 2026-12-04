import { jest } from '@jest/globals';
import CipherNode from '@didcid/cipher/node';
import Gatekeeper from '@didcid/gatekeeper';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory.ts';
import MemoryClient from '@didcid/ipfs/memory';
import TestHelper from './helper.ts';
import { generateCID } from '@didcid/ipfs/utils';
import type { GatekeeperEvent, Operation } from '@didcid/gatekeeper/types';

// A Gatekeeper stores every create, update and delete it accepts in IPFS,
// under the operation's ID, on every registry. The Rust port's
// tests/store_operations.rs checks the same.

const mockConsole = {
    log: (): void => { },
    error: (): void => { },
    time: (): void => { },
    timeEnd: (): void => { },
} as unknown as typeof console;

const cipher = new CipherNode();
const db = new DbJsonMemory('test');
const ipfs = new MemoryClient();
const gatekeeper = new Gatekeeper({ db, ipfs, console: mockConsole, registries: ['local', 'hyperswarm'] });
const helper = new TestHelper(gatekeeper, cipher);

beforeAll(async () => {
    await ipfs.start();
});

afterAll(async () => {
    await ipfs.stop();
});

beforeEach(async () => {
    await gatekeeper.resetDb();
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe('storing accepted operations in IPFS', () => {
    it.each(['local', 'hyperswarm'])('stores a create, an update and a delete on %s under their IDs', async (registry) => {
        const keypair = cipher.generateRandomJwk();
        const create = await helper.createAgentOp(keypair, { registry });
        const did = await gatekeeper.createDID(create);
        const createId = await gatekeeper.generateCID(create);

        expect(did).toBe(`did:cid:${createId}`);
        expect(await ipfs.getJSON(createId)).toEqual(create);

        const update = await helper.createUpdateOp(keypair, did, { didDocumentData: { registry } });
        expect(await gatekeeper.updateDID(update)).toBe(true);
        const updateId = (await gatekeeper.resolveDID(did)).didDocumentMetadata?.versionId;

        expect(updateId).toBe(await gatekeeper.generateCID(update));
        expect(await ipfs.getJSON(updateId!)).toEqual(update);

        const remove = await helper.createDeleteOp(keypair, did);
        expect(await gatekeeper.deleteDID(remove)).toBe(true);
        const deleteId = (await gatekeeper.resolveDID(did)).didDocumentMetadata?.versionId;

        expect(deleteId).toBe(await gatekeeper.generateCID(remove));
        expect(await ipfs.getJSON(deleteId!)).toEqual(remove);
    });

    it('fails a submission whose operation cannot be stored, and accepts a repeated create', async () => {
        const keypair = cipher.generateRandomJwk();
        const create = await helper.createAgentOp(keypair);
        const did = await gatekeeper.createDID(create);

        jest.spyOn(ipfs, 'addJSON').mockRejectedValue(new Error('IPFS unavailable'));

        expect(await gatekeeper.createDID(create)).toBe(did);

        const update = await helper.createUpdateOp(keypair, did, { didDocumentData: { stored: false } });
        await expect(gatekeeper.updateDID(update)).rejects.toThrow('IPFS unavailable');
        expect((await gatekeeper.resolveDID(did)).didDocumentMetadata?.versionSequence).toBe('1');

        const other = await helper.createAgentOp(cipher.generateRandomJwk());
        await expect(gatekeeper.createDID(other)).rejects.toThrow('IPFS unavailable');
        const otherDid = await gatekeeper.generateDID(other);
        expect((await gatekeeper.resolveDID(otherDid)).didResolutionMetadata?.error).toBe('notFound');
    });
});

// A Gatekeeper also stores an operation it receives, when the event does not
// already name the operation by its ID and the candidate journal does not hold
// it. The write happens when the event is processed, before it is authorized,
// so an operation that is then rejected or deferred is stored too.
describe('storing received operations in IPFS', () => {
    const sourceDb = new DbJsonMemory('source');
    const sourceIpfs = new MemoryClient();
    const source = new Gatekeeper({ db: sourceDb, ipfs: sourceIpfs, console: mockConsole, registries: ['local', 'hyperswarm'] });
    const sourceHelper = new TestHelper(source, cipher);

    beforeEach(async () => {
        await source.resetDb();
    });

    async function held(cid: string): Promise<unknown> {
        try {
            return await ipfs.getJSON(cid);
        }
        catch {
            return undefined;
        }
    }

    // An event as the Hyperswarm mediator builds it: no opid.
    function gossiped(operation: Operation, index = 0): GatekeeperEvent {
        return { registry: 'hyperswarm', time: operation.proof!.created, ordinal: [Date.now(), index], operation };
    }

    async function agentWithUpdate(): Promise<{ create: Operation; update: Operation; did: string }> {
        const keypair = cipher.generateRandomJwk();
        const create = await sourceHelper.createAgentOp(keypair, { registry: 'hyperswarm' });
        const did = await source.createDID(create);
        const update = await sourceHelper.createUpdateOp(keypair, did, { didDocumentData: { received: true } });
        await source.updateDID(update);
        return { create, update, did };
    }

    it('stores each gossiped operation it processes under its ID', async () => {
        const { create, update, did } = await agentWithUpdate();

        await gatekeeper.importBatch([gossiped(create, 0), gossiped(update, 1)]);
        expect(await gatekeeper.processEvents()).toMatchObject({ added: 2, pending: 0 });

        expect((await gatekeeper.resolveDID(did)).didDocumentData).toEqual({ received: true });
        expect(await held(await gatekeeper.generateCID(create))).toEqual(create);
        expect(await held(await gatekeeper.generateCID(update))).toEqual(update);
    });

    it('does not store an operation again that the journal already holds', async () => {
        const { create } = await agentWithUpdate();
        await gatekeeper.importBatch([gossiped(create)]);
        await gatekeeper.processEvents();

        const addJSON = jest.spyOn(ipfs, 'addJSON');
        expect(await gatekeeper.importEvent(gossiped(create))).toBe('merged');
        expect(addJSON).not.toHaveBeenCalled();
    });

    it('does not store an operation whose event already names it by its ID', async () => {
        const { did } = await agentWithUpdate();
        const exported = await source.exportDIDs([did]);
        expect(exported[0].every(event => typeof event.opid === 'string')).toBe(true);

        const addJSON = jest.spyOn(ipfs, 'addJSON');
        await gatekeeper.importDIDs(exported);
        expect(await gatekeeper.processEvents()).toMatchObject({ added: 2, pending: 0 });
        expect(addJSON).not.toHaveBeenCalled();
    });

    it('stores the canonical form of an operation fetched by a CID that is not its ID', async () => {
        const { create, did } = await agentWithUpdate();
        const retrieval = await ipfs.addJSON(create);
        const opid = await gatekeeper.generateCID(create);
        expect(retrieval).not.toBe(opid);
        expect(await held(opid)).toBeUndefined();

        await gatekeeper.importBatchByCids([retrieval], { registry: 'hyperswarm', time: create.proof!.created, ordinal: [0] });
        expect(await gatekeeper.processEvents()).toMatchObject({ added: 1, pending: 0 });

        expect((await gatekeeper.resolveDID(did)).didDocumentMetadata?.versionId).toBe(opid);
        expect(await held(opid)).toEqual(create);
    });

    it('stores an operation that is then rejected or deferred', async () => {
        const { create, update } = await agentWithUpdate();
        const forged = await sourceHelper.createUpdateOp(cipher.generateRandomJwk(), update.did!, { didDocumentData: { forged: true } });

        await gatekeeper.importBatch([gossiped(update, 0)]);
        expect(await gatekeeper.processEvents()).toMatchObject({ added: 0, pending: 1 });
        expect(await held(await gatekeeper.generateCID(update))).toEqual(update);

        await gatekeeper.importBatch([gossiped(create, 1), gossiped(forged, 2)]);
        expect(await gatekeeper.processEvents()).toMatchObject({ rejected: 1, pending: 0 });
        expect((await gatekeeper.resolveDID(update.did!)).didDocumentData).toEqual({ received: true });
        expect(await held(await gatekeeper.generateCID(forged))).toEqual(forged);
    });

    it('stops processing and keeps the event queued when IPFS refuses the write', async () => {
        const { create, did } = await agentWithUpdate();
        await gatekeeper.importBatch([gossiped(create)]);

        jest.spyOn(ipfs, 'addJSON').mockRejectedValueOnce(new Error('IPFS unavailable'));
        await expect(gatekeeper.processEvents()).rejects.toThrow('IPFS unavailable');
        expect((await gatekeeper.resolveDID(did)).didResolutionMetadata?.error).toBe('notFound');

        expect(await gatekeeper.processEvents()).toMatchObject({ added: 1, pending: 0 });
        expect(await held(await gatekeeper.generateCID(create))).toEqual(create);
    });

    it('stores an operation that an existing database names by a CID that is not its ID when it first starts', async () => {
        const { create, did } = await agentWithUpdate();
        const legacyDb = new DbJsonMemory('legacy');
        await legacyDb.resetDb();
        const legacyId = await generateCID(create);
        expect(legacyId).not.toBe(await gatekeeper.generateCID(create));
        await legacyDb.addEvent(did, { registry: 'local', time: create.created!, ordinal: [0], operation: create, opid: legacyId });

        const restarted = new Gatekeeper({ db: legacyDb, ipfs, console: mockConsole, registries: ['local', 'hyperswarm'] });
        expect((await restarted.resolveDID(did)).didDocument?.id).toBe(did);
        expect(await held(await gatekeeper.generateCID(create))).toEqual(create);

        const addJSON = jest.spyOn(ipfs, 'addJSON');
        const again = new Gatekeeper({ db: legacyDb, ipfs, console: mockConsole, registries: ['local', 'hyperswarm'] });
        expect((await again.resolveDID(did)).didDocument?.id).toBe(did);
        expect(addJSON).not.toHaveBeenCalled();
    });
});
