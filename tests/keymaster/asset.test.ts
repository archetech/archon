import { jest } from '@jest/globals';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import { ExpectedExceptionError } from '@didcid/common/errors';
import MemoryClient from '@didcid/ipfs/memory';

let ipfs: MemoryClient;
let gatekeeper: Gatekeeper;
let db: DbJsonMemory;
let wallet: WalletJsonMemory;
let cipher: CipherNode;
let keymaster: Keymaster;

beforeAll(async () => {
    ipfs = new MemoryClient();
    await ipfs.start();
});

afterAll(async () => {
    if (ipfs) {
        await ipfs.stop();
    }
});

beforeEach(async () => {
    db = new DbJsonMemory('test');
    gatekeeper = new Gatekeeper({ db, ipfs, registries: ['local', 'hyperswarm', 'BTC:signet'] });
    wallet = new WalletJsonMemory();
    cipher = new CipherNode();
    keymaster = new Keymaster({ gatekeeper, wallet, cipher, passphrase: 'passphrase' });
    await keymaster.loadOrCreateWallet();
});

describe('createAsset', () => {
    it.each([false, true])('keeps batch CID order when the anchor arrives before update: %s', async importBeforeUpdate => {
        await keymaster.createId('batch-owner', { registry: 'hyperswarm' });
        const firstDid = await keymaster.createAsset({ item: 'A' }, { registry: 'BTC:signet' });
        const secondDid = await keymaster.createAsset({ item: 'B' }, { registry: 'BTC:signet' });
        const firstCid = (await db.getEvents(firstDid))[0].opid!;
        const secondCid = (await db.getEvents(secondDid))[0].opid!;
        const original = { batch: { version: 1, ops: [firstCid, secondCid] } };
        const batchDid = await keymaster.createAsset(original, { registry: 'hyperswarm' });
        const metadata = {
            registry: 'BTC:signet', time: new Date().toISOString(), ordinal: [100, 0],
            registration: { height: 100, index: 0, txid: 'tx', batch: batchDid },
        };
        const importGenesis = async () => {
            const doc = await keymaster.resolveDID(batchDid, { versionSequence: 1 });
            const ops = (doc.didDocumentData as typeof original).batch.ops;
            await gatekeeper.importBatchByCids(ops, metadata);
            await gatekeeper.processEvents();
        };
        if (importBeforeUpdate) await importGenesis();
        expect(await keymaster.mergeData(batchDid, { batch: { version: 1, ops: [secondCid, firstCid] } })).toBe(true);

        expect((await keymaster.resolveDID(batchDid)).didDocumentData).toEqual({
            batch: { version: 1, ops: [secondCid, firstCid] },
        });
        expect((await keymaster.resolveDID(batchDid, { versionSequence: 1 })).didDocumentData).toEqual(original);
        expect((await gatekeeper.resolveDID(batchDid, { versionSequence: 1, verify: true })).didDocumentData).toEqual(original);

        await importGenesis();
        gatekeeper = new Gatekeeper({ db, ipfs, registries: ['local', 'hyperswarm', 'BTC:signet'] });
        keymaster = new Keymaster({ gatekeeper, wallet, cipher, passphrase: 'passphrase' });
        await importGenesis();
        const candidates = await db.getCandidates();
        expect(candidates[firstDid].find(event => event.registry === 'BTC:signet')?.registration?.opidx).toBe(0);
        expect(candidates[secondDid].find(event => event.registry === 'BTC:signet')?.registration?.opidx).toBe(1);
    });

    it('should create DID from an object anchor', async () => {
        const ownerDid = await keymaster.createId('Bob');
        const mockAnchor = { name: 'mockAnchor' };
        const dataDid = await keymaster.createAsset(mockAnchor);
        const doc = await keymaster.resolveDID(dataDid);

        expect(doc.didDocument!.id).toBe(dataDid);
        expect(doc.didDocument!.controller).toBe(ownerDid);
        expect(doc.didDocumentData).toStrictEqual(mockAnchor);
    });

    it('should create DID from a string anchor', async () => {
        const ownerDid = await keymaster.createId('Bob');
        const mockAnchor = "mockAnchor";
        const dataDid = await keymaster.createAsset(mockAnchor);
        const doc = await keymaster.resolveDID(dataDid);

        expect(doc.didDocument!.id).toBe(dataDid);
        expect(doc.didDocument!.controller).toBe(ownerDid);
        expect(doc.didDocumentData).toStrictEqual(mockAnchor);
    });

    it('should create DID from a list anchor', async () => {
        const ownerDid = await keymaster.createId('Bob');
        const mockAnchor = [1, 2, 3];
        const dataDid = await keymaster.createAsset(mockAnchor);
        const doc = await keymaster.resolveDID(dataDid);

        expect(doc.didDocument!.id).toBe(dataDid);
        expect(doc.didDocument!.controller).toBe(ownerDid);
        expect(doc.didDocumentData).toStrictEqual(mockAnchor);
    });

    it('should create DID for a different valid ID', async () => {
        const ownerDid = await keymaster.createId('Bob');
        const mockAnchor = "mockAnchor";

        await keymaster.createId('Alice');

        const dataDid = await keymaster.createAsset(mockAnchor, { registry: 'hyperswarm', controller: 'Bob' });
        const doc = await keymaster.resolveDID(dataDid);

        expect(doc.didDocument!.id).toBe(dataDid);
        expect(doc.didDocument!.controller).toBe(ownerDid);
        expect(doc.didDocumentData).toStrictEqual(mockAnchor);
    });

    it('should list an asset under the identity that controls it, not the current one', async () => {
        await keymaster.createId('Bob');
        await keymaster.createId('Alice');

        const dataDid = await keymaster.createAsset({ name: 'mockAnchor' }, { registry: 'hyperswarm', controller: 'Bob' });

        expect(await keymaster.listAssets('Bob')).toStrictEqual([dataDid]);
        expect(await keymaster.listAssets('Alice')).toStrictEqual([]);
    });

    it('should create asset with specified alias', async () => {
        const ownerDid = await keymaster.createId('Bob');
        const mockAnchor = { name: 'mockAnchor' };
        const mockAlias = 'mockAlias'
        const dataDid = await keymaster.createAsset(mockAnchor, { alias: mockAlias });
        const doc = await keymaster.resolveDID(mockAlias);

        expect(doc.didDocument!.id).toBe(dataDid);
        expect(doc.didDocument!.controller).toBe(ownerDid);
        expect(doc.didDocumentData).toStrictEqual(mockAnchor);
    });

    it('should throw an exception if no ID selected', async () => {
        try {
            const mockAnchor = { name: 'mockAnchor' };
            await keymaster.createAsset(mockAnchor);
            throw new ExpectedExceptionError();
        } catch (error: any) {            // eslint-disable-next-line
            expect(error.message).toBe('Keymaster: No current ID');
        }
    });

    it('should throw an exception for an empty string anchor', async () => {
        try {
            await keymaster.createId('Bob');
            await keymaster.createAsset({}, { alias: 'Bob' });
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid parameter: alias already used');
        }
    });

    it('should throw an exception for an invalid name', async () => {
        try {
            await keymaster.createId('Bob');
            await keymaster.createAsset("");
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid parameter: data');
        }
    });
});

describe('cloneAsset', () => {
    it('should clone an asset DID', async () => {
        const ownerDid = await keymaster.createId('Bob');
        const mockData = { name: 'mockData' };
        const assetDid = await keymaster.createAsset(mockData);
        const cloneDid = await keymaster.cloneAsset(assetDid);
        const doc = await keymaster.resolveDID(cloneDid);

        expect(assetDid).not.toBe(cloneDid);
        expect(doc.didDocument!.controller).toBe(ownerDid);

        const expectedData = {
            ...mockData,
            cloned: assetDid,
        };

        expect(doc.didDocumentData).toStrictEqual(expectedData);
    });

    it('should clone an asset name', async () => {
        await keymaster.createId('Bob');
        const mockData = { name: 'mockData' };
        const assetDid = await keymaster.createAsset(mockData);
        await keymaster.addAlias('asset', assetDid);
        const cloneDid = await keymaster.cloneAsset('asset');
        const doc = await keymaster.resolveDID(cloneDid);

        const expectedData = {
            ...mockData,
            cloned: assetDid,
        };

        expect(doc.didDocumentData).toStrictEqual(expectedData);
    });

    it('should clone an empty asset', async () => {
        await keymaster.createId('Bob');
        const assetDid = await keymaster.createAsset({});
        await keymaster.addAlias('asset', assetDid);
        const cloneDid = await keymaster.cloneAsset('asset');
        const doc = await keymaster.resolveDID(cloneDid);

        const expectedData = {
            cloned: assetDid,
        };

        expect(doc.didDocumentData).toStrictEqual(expectedData);
    });

    it('should clone a clone', async () => {
        await keymaster.createId('Bob');
        const mockData = { name: 'mockData' };
        const assetDid = await keymaster.createAsset(mockData);
        const cloneDid1 = await keymaster.cloneAsset(assetDid);
        const cloneDid2 = await keymaster.cloneAsset(cloneDid1);
        const doc = await keymaster.resolveDID(cloneDid2);

        const expectedData = {
            ...mockData,
            cloned: cloneDid1,
        };

        expect(doc.didDocumentData).toStrictEqual(expectedData);
    });

    it('should throw an exception if invalid asset provided', async () => {
        try {
            const bob = await keymaster.createId('Bob');
            await keymaster.cloneAsset(bob);
            throw new ExpectedExceptionError();
        } catch (error: any) {            // eslint-disable-next-line
            expect(error.message).toBe('Invalid parameter: id');
        }
    });
});

describe('transferAsset', () => {
    it('should transfer an asset DID to an agent DID', async () => {
        const alice = await keymaster.createId('Alice');
        await keymaster.createId('Bob');
        const mockAnchor = { name: 'mockAnchor' };
        const dataDid = await keymaster.createAsset(mockAnchor);

        const ok = await keymaster.transferAsset(dataDid, alice);
        const doc = await keymaster.resolveDID(dataDid);

        expect(ok).toBe(true);
        expect(doc.didDocument!.controller).toBe(alice);

        const assetsAlice = await keymaster.listAssets('Alice');
        const assetsBob = await keymaster.listAssets('Bob');

        expect(assetsAlice).toStrictEqual([dataDid]);
        expect(assetsBob).toStrictEqual([]);
    });

    it('should transfer an asset name to an agent name', async () => {
        const alice = await keymaster.createId('Alice');
        await keymaster.createId('Bob');
        const mockAnchor = { name: 'mockAnchor' };
        const dataDid = await keymaster.createAsset(mockAnchor);
        await keymaster.addAlias('asset', dataDid);

        const ok = await keymaster.transferAsset('asset', 'Alice');
        const doc = await keymaster.resolveDID(dataDid);

        expect(ok).toBe(true);
        expect(doc.didDocument!.controller).toBe(alice);

        const assetsAlice = await keymaster.listAssets('Alice');
        const assetsBob = await keymaster.listAssets('Bob');

        expect(assetsAlice).toStrictEqual([dataDid]);
        expect(assetsBob).toStrictEqual([]);
    });

    it('should not add an asset with validUntil to the new controller\'s assets', async () => {
        const alice = await keymaster.createId('Alice');
        await keymaster.createId('Bob');
        const validUntil = new Date(Date.now() + 60 * 60 * 1000).toISOString();
        const dataDid = await keymaster.createAsset({ name: 'mockAnchor' }, { validUntil });

        const ok = await keymaster.transferAsset(dataDid, alice);
        const doc = await keymaster.resolveDID(dataDid);

        expect(ok).toBe(true);
        expect(doc.didDocument!.controller).toBe(alice);
        expect(await keymaster.listAssets('Alice')).toStrictEqual([]);
        expect(await keymaster.listAssets('Bob')).toStrictEqual([]);
    });

    it('should not update if controller does not change', async () => {
        const bob = await keymaster.createId('Bob');
        const mockAnchor = { name: 'mockAnchor' };
        const dataDid = await keymaster.createAsset(mockAnchor);

        const ok = await keymaster.transferAsset(dataDid, bob);
        const doc = await keymaster.resolveDID(dataDid);

        expect(ok).toBe(true);
        expect(doc.didDocument!.controller).toBe(bob);
        expect(doc.didDocumentMetadata!.versionSequence).toBe("1");
    });

    it('should throw an exception on invalid did', async () => {
        const bob = await keymaster.createId('Bob');

        try {
            await keymaster.transferAsset('mockDID', bob);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            // eslint-disable-next-line
            expect(error.message).toBe('Unknown ID');
        }
    });

    it('should throw if did is an agent', async () => {
        const bob = await keymaster.createId('Bob');

        try {
            await keymaster.transferAsset(bob, bob);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid parameter: id');
        }
    });

    it('should throw an exception on invalid controller', async () => {
        await keymaster.createId('Bob');
        const mockAnchor = { name: 'mockAnchor' };
        const dataDid = await keymaster.createAsset(mockAnchor);

        try {
            await keymaster.transferAsset(dataDid, dataDid);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid parameter: controller');
        }
    });

    it('should throw an exception if asset not owned by this wallet', async () => {
        const alice = await keymaster.createId('Alice');
        const bob = await keymaster.createId('Bob');
        const mockAnchor = { name: 'mockAnchor' };
        const dataDid = await keymaster.createAsset(mockAnchor);

        try {
            await keymaster.removeId(bob);
            await keymaster.transferAsset(dataDid, alice);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Unknown ID');
        }
    });
});

describe('listAssets', () => {
    it('should return empty list when no assets', async () => {
        await keymaster.createId('Bob');
        const assets = await keymaster.listAssets();

        expect(assets).toStrictEqual([]);
    });

    it('should return assets owned by current ID', async () => {
        await keymaster.createId('Bob');
        const mockAnchor = { name: 'mockAnchor' };
        const dataDid = await keymaster.createAsset(mockAnchor);
        const assets = await keymaster.listAssets();

        expect(assets).toStrictEqual([dataDid]);
    });

    it('should return assets owned by specified ID', async () => {
        await keymaster.createId('Alice');
        const mockAnchor = { name: 'mockAnchor' };
        const dataDid = await keymaster.createAsset(mockAnchor);

        await keymaster.createId('Bob');
        const assetsBob = await keymaster.listAssets();
        const assetsAlice = await keymaster.listAssets('Alice');

        expect(assetsBob).toStrictEqual([]);
        expect(assetsAlice).toStrictEqual([dataDid]);
    });

    it('should not include ephemeral assets', async () => {
        await keymaster.createId('Bob');
        const mockAnchor = { name: 'mockAnchor' };
        const validUntil = new Date();
        validUntil.setMinutes(validUntil.getMinutes() + 1);
        await keymaster.createAsset(mockAnchor, { validUntil: validUntil.toISOString() });
        const assets = await keymaster.listAssets();

        expect(assets).toStrictEqual([]);
    });
});

describe('resolveAsset', () => {
    it('should resolve a new asset', async () => {
        await keymaster.createId('Bob');
        const mockAsset = { name: 'mockAnchor' };
        const did = await keymaster.createAsset(mockAsset);
        const asset = await keymaster.resolveAsset(did);

        expect(asset).toStrictEqual(mockAsset);
    });

    it('should return empty asset on invalid DID', async () => {
        const agentDID = await keymaster.createId('Bob');
        const asset = await keymaster.resolveAsset(agentDID);

        expect(asset).toStrictEqual({});
    });

    it('should return empty asset when revoked', async () => {
        await keymaster.createId('Bob');
        const mockAsset = { name: 'mockAnchor' };
        const did = await keymaster.createAsset(mockAsset);
        await keymaster.revokeDID(did);

        const asset = await keymaster.resolveAsset(did);

        expect(asset).toStrictEqual({});
    });
});

describe('listRevocations', () => {
    const block = { height: 100, timeISO: '2026-11-01T00:00:00.000Z' };

    // What the node resolves for one DID, with the metadata a test adds to it.
    function resolving(did: string, more: (doc: any) => any) {
        const resolve = gatekeeper.resolveDID.bind(gatekeeper);

        return jest.spyOn(gatekeeper, 'resolveDID').mockImplementation(async (id, options) => {
            const doc = await resolve(id, options);
            return id === did ? more(doc) : doc;
        });
    }

    async function revokedOn(registry: string) {
        await keymaster.createId('Bob', { registry: 'hyperswarm' });
        const did = await keymaster.createAsset({ name: 'mockAnchor' }, { registry });
        await keymaster.revokeDID(did);
        return did;
    }

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('should list nothing for a wallet with no record of revocations', async () => {
        await keymaster.createId('Bob');

        expect(await keymaster.listRevocations()).toStrictEqual([]);
        expect((await keymaster.fetchIdInfo('Bob')).revoking).toBeUndefined();
    });

    it('should list a revoked asset on a chain registry as pending, and not among the assets', async () => {
        const did = await revokedOn('BTC:signet');

        expect(await keymaster.listAssets()).toStrictEqual([]);
        expect(await keymaster.listRevocations()).toStrictEqual([{ did, registry: 'BTC:signet', status: 'pending' }]);
        expect(await keymaster.listRevocations('Bob')).toStrictEqual([{ did, registry: 'BTC:signet', status: 'pending' }]);
        expect((await keymaster.fetchIdInfo('Bob')).revoking).toStrictEqual([did]);
    });

    it.each(['local', 'hyperswarm'])('should not track a revocation on %s', async registry => {
        await revokedOn(registry);

        expect(await keymaster.listAssets()).toStrictEqual([]);
        expect(await keymaster.listRevocations()).toStrictEqual([]);
        expect((await keymaster.fetchIdInfo('Bob')).revoking).toBeUndefined();
    });

    it('should not track the deletion of an agent that names itself as its controller', async () => {
        const did = await keymaster.createId('Bob', { registry: 'BTC:signet' });
        const live = await gatekeeper.resolveDID(did);
        const spy = resolving(did, doc => ({ ...doc, didDocument: { ...doc.didDocument, controller: did } }));

        expect(await keymaster.revokeDID(did)).toBe(true);
        spy.mockRestore();

        expect((await keymaster.fetchIdInfo('Bob')).revoking).toBeUndefined();
        expect(await keymaster.listRevocations('Bob')).toStrictEqual([]);
        expect(live.didDocumentRegistration?.type).toBe('agent');
    });

    it('should not list a displaced DID that is not an asset', async () => {
        const did = await revokedOn('BTC:signet');
        const live = await gatekeeper.resolveDID(did, { versionSequence: 1 });

        resolving(did, () => ({ ...live, didDocumentRegistration: { ...live.didDocumentRegistration, type: 'agent' } }));
        expect(await keymaster.listRevocations()).toStrictEqual([{ did, registry: 'BTC:signet', status: 'displaced' }]);
        expect(await keymaster.listAssets()).toStrictEqual([]);
    });

    it('should list the revocations of the identity that owned the asset', async () => {
        const did = await revokedOn('BTC:signet');
        await keymaster.createId('Carol');

        expect(await keymaster.listRevocations()).toStrictEqual([]);
        expect(await keymaster.listRevocations('Bob')).toStrictEqual([{ did, registry: 'BTC:signet', status: 'pending' }]);
    });

    it('should keep a revocation that is confirmed, or anchored on another chain', async () => {
        const did = await revokedOn('BTC:signet');
        const pending = [{ did, registry: 'BTC:signet', status: 'pending' }];

        const spy = resolving(did, doc => ({ ...doc, didDocumentMetadata: { ...doc.didDocumentMetadata, confirmed: true } }));
        expect(await keymaster.listRevocations()).toStrictEqual(pending);
        spy.mockRestore();

        resolving(did, doc => ({
            ...doc,
            didDocumentMetadata: { ...doc.didDocumentMetadata, confirmed: true, timestamp: { chain: 'ZEC:mainnet', upperBound: block } },
        }));
        expect(await keymaster.listRevocations()).toStrictEqual(pending);

        jest.restoreAllMocks();
        resolving(did, doc => ({
            ...doc,
            didDocumentMetadata: { ...doc.didDocumentMetadata, timestamp: { chain: 'BTC:signet', lowerBound: block } },
        }));
        expect(await keymaster.listRevocations()).toStrictEqual(pending);
        expect((await keymaster.fetchIdInfo('Bob')).revoking).toStrictEqual([did]);
    });

    it('should drop a revocation once it is anchored on the asset\'s registry', async () => {
        const did = await revokedOn('BTC:signet');

        resolving(did, doc => ({
            ...doc,
            didDocumentMetadata: { ...doc.didDocumentMetadata, timestamp: { chain: 'BTC:signet', upperBound: block } },
        }));
        expect(await keymaster.listRevocations()).toStrictEqual([]);

        jest.restoreAllMocks();
        expect(await keymaster.listRevocations()).toStrictEqual([]);
        expect((await keymaster.fetchIdInfo('Bob')).revoking).toBeUndefined();
        expect(await keymaster.listAssets()).toStrictEqual([]);
    });

    it('should report a displaced revocation once, and list the asset again', async () => {
        await keymaster.createId('Bob', { registry: 'hyperswarm' });
        const did = await keymaster.createAsset({ name: 'mockAnchor' }, { registry: 'BTC:signet' });
        const live = await gatekeeper.resolveDID(did);
        await keymaster.revokeDID(did);

        resolving(did, () => live);
        expect(await keymaster.listRevocations()).toStrictEqual([{ did, registry: 'BTC:signet', status: 'displaced' }]);
        expect(await keymaster.listRevocations()).toStrictEqual([]);
        expect(await keymaster.listAssets()).toStrictEqual([did]);
        expect((await keymaster.fetchIdInfo('Bob')).revoking).toBeUndefined();
    });

    it('should not list a displaced asset that another identity controls', async () => {
        const did = await revokedOn('BTC:signet');
        const live = await gatekeeper.resolveDID(did, { versionSequence: 1 });

        resolving(did, () => ({ ...live, didDocument: { ...live.didDocument, controller: 'did:cid:someone-else' } }));
        expect(await keymaster.listRevocations()).toStrictEqual([{ did, registry: 'BTC:signet', status: 'displaced' }]);
        expect(await keymaster.listAssets()).toStrictEqual([]);
    });

    it('should keep a revocation the node cannot resolve', async () => {
        const did = await revokedOn('BTC:signet');

        const spy = jest.spyOn(gatekeeper, 'resolveDID').mockRejectedValue(new Error('unreachable'));
        expect(await keymaster.listRevocations()).toStrictEqual([{ did, status: 'unresolved' }]);
        spy.mockRestore();

        expect(await keymaster.listRevocations()).toStrictEqual([{ did, registry: 'BTC:signet', status: 'pending' }]);
    });

    it('should keep the record across a reload of the wallet', async () => {
        const did = await revokedOn('BTC:signet');
        const reloaded = new Keymaster({ gatekeeper, wallet, cipher, passphrase: 'passphrase' });

        expect(await reloaded.listRevocations()).toStrictEqual([{ did, registry: 'BTC:signet', status: 'pending' }]);
    });
});

describe('mergeData', () => {
    it('should update an asset', async () => {
        await keymaster.createId('Bob');
        const mockAsset1 = { name: 'original' };
        const mockAsset2 = { name: 'updated' };
        const did = await keymaster.createAsset(mockAsset1);
        const ok = await keymaster.mergeData(did, mockAsset2);
        const asset = await keymaster.resolveAsset(did);

        expect(ok).toBe(true);
        expect(asset).toStrictEqual(mockAsset2);
    });

    it('should update an asset with merged data', async () => {
        await keymaster.createId('Bob');
        const mockAsset1 = { key1: 'val1' };
        const mockAsset2 = { key2: 'val2' };
        const did = await keymaster.createAsset(mockAsset1);
        const ok = await keymaster.mergeData(did, mockAsset2);
        const asset = await keymaster.resolveAsset(did);

        expect(ok).toBe(true);
        expect(asset).toStrictEqual({ key1: 'val1', key2: 'val2' });
    });

    it('should remove a property when set to null', async () => {
        await keymaster.createId('Bob');
        const mockAsset1 = { key1: 'val1', key2: 'val2' };
        const mockAsset2 = { key2: null };
        const did = await keymaster.createAsset(mockAsset1);
        const ok = await keymaster.mergeData(did, mockAsset2);
        const asset = await keymaster.resolveAsset(did);

        expect(ok).toBe(true);
        expect(asset).toStrictEqual({ key1: 'val1' });
    });
});

describe('changeRegistry', () => {
    it('should change the registry for an asset DID', async () => {
        await keymaster.createId('Bob');
        const assetDid = await keymaster.createAsset({ data: 'test' }, { registry: 'local' });

        const ok = await keymaster.changeRegistry(assetDid, 'hyperswarm');
        const doc = await keymaster.resolveDID(assetDid);

        expect(ok).toBe(true);
        expect(doc.didDocumentRegistration!.registry).toBe('hyperswarm');
    });
});
