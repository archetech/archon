import { jest } from '@jest/globals';
import CipherNode from '@didcid/cipher/node';
import Gatekeeper from '@didcid/gatekeeper';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory.ts';
import MemoryClient from '@didcid/ipfs/memory';
import TestHelper from './helper.ts';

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
