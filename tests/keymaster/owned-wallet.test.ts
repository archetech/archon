import { jest } from '@jest/globals';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import type { StoredWallet, WalletFile } from '@didcid/keymaster/types';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '../../packages/keymaster/src/db/json-memory.ts';
import MemoryClient from '@didcid/ipfs/memory';

const PASSPHRASE = 'passphrase';

let ipfs: MemoryClient;
let gatekeeper: Gatekeeper;
let cipher: CipherNode;

beforeAll(async () => {
    ipfs = new MemoryClient();
    await ipfs.start();
});

afterAll(async () => {
    await ipfs.stop();
});

beforeEach(() => {
    gatekeeper = new Gatekeeper({ db: new DbJsonMemory('test'), ipfs, registries: ['local', 'hyperswarm', 'BTC:signet'] });
    cipher = new CipherNode();
});

afterEach(() => {
    jest.restoreAllMocks();
});

function keymasterOn(wallet: WalletJsonMemory, passphrase = PASSPHRASE): Keymaster {
    return new Keymaster({ gatekeeper, wallet, cipher, passphrase });
}

// A backend that keeps owned lists inside the wallet, as a browser backend does where IndexedDB is missing.
function withoutStore(): WalletJsonMemory {
    const wallet = new WalletJsonMemory();
    (wallet as any).owned = undefined;
    return wallet;
}

async function storedVersion(wallet: WalletJsonMemory): Promise<number | undefined> {
    return ((await wallet.loadWallet()) as { version?: number } | null)?.version;
}

async function settled(keymaster: Keymaster): Promise<void> {
    await (keymaster as any)._ownedRebuild;
}

// A Keymaster with two identities, each owning assets, on a backend without a
// store, and the version 2 export of its wallet.
async function versionTwoWallet() {
    const db = withoutStore();
    const keymaster = keymasterOn(db);
    await keymaster.newWallet();
    const alice = await keymaster.createId('Alice');
    const a1 = await keymaster.createAsset({ n: 1 });
    const a2 = await keymaster.createAsset({ n: 2 });
    const bob = await keymaster.createId('Bob');
    const b1 = await keymaster.createAsset({ n: 3 });
    const exported = await keymaster.exportEncryptedWallet();
    return { keymaster, db, alice, bob, a1, a2, b1, exported };
}

describe('migration into the owned store', () => {
    it('writes the lists to the store, marks it complete, and then saves version 3', async () => {
        const { alice, a1, a2, b1, exported } = await versionTwoWallet();
        expect(exported.version).toBe(2);

        const db = new WalletJsonMemory();
        await db.saveWallet(exported, true);
        const keymaster = keymasterOn(db);

        expect(await keymaster.listAssets('Alice')).toStrictEqual([a1, a2].sort());
        expect(await keymaster.listAssets('Bob')).toStrictEqual([b1]);
        expect(await storedVersion(db)).toBe(3);
        expect((await db.owned.getOwnedState())?.complete).toBe(true);
        expect(await db.owned.listOwnedPrefixes()).toHaveLength(2);

        // Handed out as version 2, with the lists.
        const wallet = await keymaster.loadWallet();
        expect(wallet.version).toBe(2);
        expect(wallet.ids.Alice.owned).toStrictEqual([a1, a2].sort());
        expect(wallet.ids.Alice.did).toBe(alice);
        expect(wallet.ownedIncomplete).toBeUndefined();
        expect((await keymaster.exportEncryptedWallet()).version).toBe(2);

        // The stored wallet holds no list.
        const stored = (keymaster as any)._walletCache as WalletFile;
        expect(stored.version).toBe(3);
        expect(stored.ids.Alice.owned).toBeUndefined();
    });

    it('leaves a usable version 2 wallet when the store cannot be written, and tries again at the next load', async () => {
        const { a1, a2, exported } = await versionTwoWallet();
        const db = new WalletJsonMemory();
        await db.saveWallet(exported, true);
        jest.spyOn(db.owned, 'addOwned').mockRejectedValue(new Error('ENOSPC: no space left on device'));
        jest.spyOn(console, 'error').mockImplementation(() => undefined);

        const keymaster = keymasterOn(db);
        expect(await keymaster.listAssets('Alice')).toStrictEqual([a1, a2].sort());
        expect(await storedVersion(db)).toBe(2);
        expect((await keymaster.checkWallet()).ownedMigrationError).toContain('ENOSPC');

        jest.restoreAllMocks();
        const later = keymasterOn(db);
        expect(await later.listAssets('Alice')).toStrictEqual([a1, a2].sort());
        expect(await storedVersion(db)).toBe(3);
        expect((await later.checkWallet()).ownedMigrationError).toBeUndefined();
    });

    it('leaves a usable version 2 wallet when saving version 3 fails, and writes no entry twice later', async () => {
        const { a1, a2, b1, exported } = await versionTwoWallet();
        const db = new WalletJsonMemory();
        await db.saveWallet(exported, true);
        const save = db.saveWallet.bind(db);
        jest.spyOn(db, 'saveWallet').mockImplementation(async (wallet: StoredWallet, overwrite?: boolean) => {
            if ((wallet as { version?: number }).version === 3) {
                throw new Error('disk full');
            }
            return save(wallet, overwrite);
        });
        jest.spyOn(console, 'error').mockImplementation(() => undefined);

        const keymaster = keymasterOn(db);
        expect(await keymaster.listAssets('Alice')).toStrictEqual([a1, a2].sort());
        expect(await storedVersion(db)).toBe(2);

        jest.restoreAllMocks();
        const later = keymasterOn(db);
        expect(await later.listAssets('Bob')).toStrictEqual([b1]);
        expect(await storedVersion(db)).toBe(3);
        const prefixes = await db.owned.listOwnedPrefixes();
        const counts = await Promise.all(prefixes.map(async prefix => (await db.owned.listOwned(prefix)).length));
        expect(counts.sort()).toStrictEqual([1, 2]);
    });

    it('migrates once when saveWallet races the first load', async () => {
        const { a1, a2, exported } = await versionTwoWallet();
        const db = new WalletJsonMemory();
        await db.saveWallet(exported, true);
        const keymaster = keymasterOn(db);

        const [listed, saved] = await Promise.all([keymaster.listAssets('Alice'), keymaster.saveWallet(exported, true)]);

        expect(listed).toStrictEqual([a1, a2].sort());
        expect(saved).toBe(true);
        expect(await keymaster.listAssets('Alice')).toStrictEqual([a1, a2].sort());
        expect(await storedVersion(db)).toBe(3);
    });

    it('refuses to save a version 3 wallet on a backend without a store', async () => {
        const db = new WalletJsonMemory();
        const keymaster = keymasterOn(db);
        await keymaster.newWallet();
        await keymaster.createId('Alice');
        await keymaster.createAsset({ n: 1 });
        const stored = (await db.loadWallet())!;
        expect(await storedVersion(db)).toBe(3);

        const other = withoutStore();
        const target = keymasterOn(other);
        await target.newWallet();
        const before = await other.loadWallet();

        await expect(target.saveWallet(stored, true)).rejects.toThrow('export the wallet as version 2');
        expect(await other.loadWallet()).toStrictEqual(before);
        expect(await target.listIds()).toStrictEqual([]);
    });

    it('keeps version 2 on a backend without a store', async () => {
        const { keymaster, db, a1, a2 } = await versionTwoWallet();

        expect(await storedVersion(db)).toBe(2);
        expect(await keymaster.listAssets('Alice')).toStrictEqual([a1, a2].sort());
        expect((await keymaster.checkWallet()).ownedStoreIncomplete).toBe(false);
    });
});

describe('a version 3 wallet', () => {
    let db: WalletJsonMemory;
    let keymaster: Keymaster;

    beforeEach(async () => {
        db = new WalletJsonMemory();
        keymaster = keymasterOn(db);
        await keymaster.newWallet();
    });

    it('lists the assets of two identities, each sorted by DID', async () => {
        await keymaster.createId('Alice');
        const assets = [await keymaster.createAsset({ n: 1 }), await keymaster.createAsset({ n: 2 }), await keymaster.createAsset({ n: 3 })];
        await keymaster.createId('Bob');
        const bobs = [await keymaster.createAsset({ n: 4 }), await keymaster.createAsset({ n: 5 })];

        expect(await keymaster.listAssets('Alice')).toStrictEqual([...assets].sort());
        expect(await keymaster.listAssets('Bob')).toStrictEqual([...bobs].sort());
    });

    it('writes one entry for a new asset and reads no other entry', async () => {
        await keymaster.createId('Alice');
        for (let i = 0; i < 20; i++) {
            await keymaster.addToOwned(`did:cid:bagaaieraexisting${i}`);
        }
        const add = jest.spyOn(db.owned, 'addOwned');
        const list = jest.spyOn(db.owned, 'listOwned');
        const prefixes = jest.spyOn(db.owned, 'listOwnedPrefixes');

        const asset = await keymaster.createAsset({ n: 1 });

        expect(add).toHaveBeenCalledTimes(1);
        expect(add.mock.calls[0][0]).toHaveLength(1);
        expect(list).not.toHaveBeenCalled();
        expect(prefixes).not.toHaveBeenCalled();
        expect(await keymaster.listAssets()).toContain(asset);
    });

    it('stores no DID in a key or value', async () => {
        const alice = await keymaster.createId('Alice');
        const asset = await keymaster.createAsset({ n: 1 });

        const prefixes = await db.owned.listOwnedPrefixes();
        const entries = (await Promise.all(prefixes.map(prefix => db.owned.listOwned(prefix)))).flat();
        const stored = JSON.stringify(entries);
        expect(entries).toHaveLength(1);
        expect(stored).not.toContain(asset.slice(8));
        expect(stored).not.toContain(alice.slice(8));
        expect(stored).not.toContain('did:');
    });

    it('keeps its fingerprint and entries when the passphrase changes', async () => {
        await keymaster.createId('Alice');
        const asset = await keymaster.createAsset({ n: 1 });
        const before = await db.owned.getOwnedState();

        await keymaster.changePassphrase('another passphrase');

        expect(await db.owned.getOwnedState()).toStrictEqual(before);
        const reopened = keymasterOn(db, 'another passphrase');
        expect(await reopened.listAssets('Alice')).toStrictEqual([asset]);
    });

    it('is stored as version 3 and exported as version 2, which a backend without a store opens', async () => {
        await keymaster.createId('Alice');
        const asset = await keymaster.createAsset({ n: 1 });

        // A released Keymaster accepts versions 1 and 2 only.
        expect(await storedVersion(db)).toBe(3);
        const exported = await keymaster.exportEncryptedWallet();
        expect(exported.version).toBe(2);

        const other = withoutStore();
        await other.saveWallet(exported, true);
        expect(await keymasterOn(other).listAssets('Alice')).toStrictEqual([asset]);
    });

    it('removes an identity from the wallet, then its entries', async () => {
        await keymaster.createId('Alice');
        await keymaster.createAsset({ n: 1 });
        await keymaster.createId('Bob');
        await keymaster.createAsset({ n: 2 });
        expect(await db.owned.listOwnedPrefixes()).toHaveLength(2);

        await keymaster.removeId('Alice');
        expect(await db.owned.listOwnedPrefixes()).toHaveLength(1);
    });

    it('removes at the next load the entries of an identity whose removal stopped', async () => {
        await keymaster.createId('Alice');
        await keymaster.createAsset({ n: 1 });
        await keymaster.createId('Bob');
        const bobs = await keymaster.createAsset({ n: 2 });
        jest.spyOn(db.owned, 'removeOwnedPrefix').mockRejectedValueOnce(new Error('stopped'));

        await expect(keymaster.removeId('Alice')).rejects.toThrow('stopped');
        expect(await db.owned.listOwnedPrefixes()).toHaveLength(2);

        const later = keymasterOn(db);
        expect(await later.listIds()).toStrictEqual(['Bob']);
        expect(await db.owned.listOwnedPrefixes()).toHaveLength(1);
        expect(await later.listAssets('Bob')).toStrictEqual([bobs]);
    });

    it('adds a displaced asset back before it leaves revoking', async () => {
        await keymaster.createId('Alice');
        const asset = await keymaster.createAsset({ n: 1 });
        await keymaster.removeFromOwned(asset, 'Alice');
        const wallet = await keymaster.loadWallet();
        wallet.ids.Alice.revoking = [asset];
        await keymaster.saveWallet(wallet, true);
        jest.spyOn(db, 'saveWallet').mockRejectedValueOnce(new Error('stopped'));

        await expect(keymaster.listRevocations('Alice')).rejects.toThrow('stopped');

        const later = keymasterOn(db);
        expect(await later.listAssets('Alice')).toStrictEqual([asset]);
        expect((await later.fetchIdInfo('Alice')).revoking).toStrictEqual([asset]);

        expect(await later.listRevocations('Alice')).toStrictEqual([{ did: asset, registry: 'hyperswarm', status: 'displaced' }]);
        expect((await later.fetchIdInfo('Alice')).revoking).toBeUndefined();
        expect(await later.listAssets('Alice')).toStrictEqual([asset]);
    });

    it('keeps an asset created while saveWallet replaces the wallet with one of the same seed', async () => {
        await keymaster.createId('Alice');
        const first = await keymaster.createAsset({ n: 1 });
        const wallet = await keymaster.loadWallet();

        const [created] = await Promise.all([keymaster.createAsset({ n: 2 }), keymaster.saveWallet(wallet, true)]);

        expect(await keymaster.listAssets('Alice')).toStrictEqual([first, created].sort());
    });
});

describe('replacing a version 3 wallet', () => {
    it('empties the store for a wallet of another seed, and fills it from that wallet', async () => {
        const db = new WalletJsonMemory();
        const keymaster = keymasterOn(db);
        await keymaster.newWallet();
        await keymaster.createId('Alice');
        await keymaster.createAsset({ n: 1 });
        const before = await db.owned.getOwnedState();

        const { b1, exported } = await versionTwoWallet();
        expect(await keymaster.saveWallet(exported, true)).toBe(true);

        expect(await keymaster.listIds()).toStrictEqual(['Alice', 'Bob']);
        expect(await keymaster.listAssets('Bob')).toStrictEqual([b1]);
        expect((await db.owned.getOwnedState())?.fingerprint).not.toBe(before?.fingerprint);
        expect(await db.owned.listOwnedPrefixes()).toHaveLength(2);
    });

    it('merges a wallet of the same seed by identity DID, and removes the entries of identities it omits', async () => {
        const db = new WalletJsonMemory();
        const keymaster = keymasterOn(db);
        await keymaster.newWallet();
        await keymaster.createId('Alice');
        const a1 = await keymaster.createAsset({ n: 1 });
        await keymaster.createId('Bob');
        await keymaster.createAsset({ n: 2 });

        const wallet = await keymaster.loadWallet();
        delete wallet.ids.Bob;
        // Renamed: the entries follow the DID, not the name.
        wallet.ids.Carol = wallet.ids.Alice;
        delete wallet.ids.Alice;
        wallet.current = 'Carol';
        wallet.ids.Carol.owned = ['did:cid:bagaaierafromthesavedwallet'];
        await keymaster.saveWallet(wallet, true);

        expect(await keymaster.listIds()).toStrictEqual(['Carol']);
        expect(await keymaster.listAssets('Carol')).toStrictEqual([a1, 'did:cid:bagaaierafromthesavedwallet'].sort());
        expect(await db.owned.listOwnedPrefixes()).toHaveLength(1);
    });

    it('leaves the old wallet and its store when the save fails', async () => {
        const db = new WalletJsonMemory();
        const keymaster = keymasterOn(db);
        await keymaster.newWallet();
        await keymaster.createId('Alice');
        const asset = await keymaster.createAsset({ n: 1 });
        const state = await db.owned.getOwnedState();
        const { exported } = await versionTwoWallet();
        jest.spyOn(db, 'saveWallet').mockResolvedValueOnce(false);

        expect(await keymaster.saveWallet(exported, true)).toBe(false);

        expect(await keymaster.listIds()).toStrictEqual(['Alice']);
        expect(await keymaster.listAssets('Alice')).toStrictEqual([asset]);
        expect(await db.owned.getOwnedState()).toStrictEqual(state);
    });

    it('empties the store for newWallet with another mnemonic', async () => {
        const db = new WalletJsonMemory();
        const keymaster = keymasterOn(db);
        await keymaster.newWallet();
        await keymaster.createId('Alice');
        await keymaster.createAsset({ n: 1 });

        await keymaster.newWallet(undefined, true);

        expect(await db.owned.listOwnedPrefixes()).toStrictEqual([]);
        expect(await storedVersion(db)).toBe(3);
    });
});

describe('a store of another seed', () => {
    async function walletWithForeignStore() {
        const db = new WalletJsonMemory();
        const keymaster = keymasterOn(db);
        await keymaster.newWallet();
        const alice = await keymaster.createId('Alice');
        const asset = await keymaster.createAsset({ n: 1 });
        await db.owned.clearOwned({ fingerprint: 'another seed', complete: true });
        await db.owned.addOwned([{ prefix: 'stray', entry: 'stray', value: 'stray' }]);
        return { db, alice, asset };
    }

    it('is emptied and rebuilt from the controller index', async () => {
        const { db, asset } = await walletWithForeignStore();
        const keymaster = keymasterOn(db);

        expect(await keymaster.listIds()).toStrictEqual(['Alice']);
        await settled(keymaster);

        expect(await keymaster.listAssets('Alice')).toStrictEqual([asset]);
        expect(await db.owned.listOwnedPrefixes()).not.toContain('stray');
        expect((await keymaster.checkWallet()).ownedStoreIncomplete).toBe(false);
    });

    it('stays incomplete when an identity is added while the rebuild reads the index', async () => {
        const { db } = await walletWithForeignStore();
        const keymaster = keymasterOn(db);
        const list = gatekeeper.listControlledAssets.bind(gatekeeper);
        let added = false;
        jest.spyOn(gatekeeper, 'listControlledAssets').mockImplementation(async (controller, options) => {
            if (!added) {
                added = true;
                // Between the rebuild's reads, outside any turn.
                await keymaster.createId('Late');
            }
            return list(controller, options);
        });

        expect(await keymaster.listIds()).toStrictEqual(['Alice']);
        await settled(keymaster);

        expect(await keymaster.listIds()).toStrictEqual(['Alice', 'Late']);
        expect((await keymaster.checkWallet()).ownedStoreIncomplete).toBe(true);

        jest.restoreAllMocks();
        await keymaster.fixWallet();
        expect((await keymaster.checkWallet()).ownedStoreIncomplete).toBe(false);
    });

    it('stays incomplete when a page of the rebuild could not be written', async () => {
        const { db } = await walletWithForeignStore();
        const keymaster = keymasterOn(db);
        const list = gatekeeper.listControlledAssets.bind(gatekeeper);
        // Alice's page is written while the wallet in memory is version 2,
        // and Bob's after it is version 3 again.
        jest.spyOn(gatekeeper, 'listControlledAssets').mockImplementation(async (controller, options) => {
            const cache = (keymaster as any)._walletCache as WalletFile;
            cache.version = cache.ids.Alice.did === controller ? 2 : 3;
            return list(controller, options);
        });
        const loading = keymasterOn(db);
        await loading.createId('Bob');

        expect(await keymaster.listIds()).toStrictEqual(['Alice', 'Bob']);
        await settled(keymaster);

        expect((keymaster as any)._walletCache.version).toBe(3);
        expect((await keymaster.checkWallet()).ownedStoreIncomplete).toBe(true);
    });

    it('is reported incomplete while the index cannot be read, and fixWallet completes it', async () => {
        const { db, alice, asset } = await walletWithForeignStore();
        const index = jest.spyOn(gatekeeper, 'listControlledAssets').mockRejectedValue(new Error('no index'));
        const keymaster = keymasterOn(db);

        expect(await keymaster.listIds()).toStrictEqual(['Alice']);
        await settled(keymaster);
        expect(await keymaster.listAssets('Alice')).toStrictEqual([]);
        expect((await keymaster.checkWallet()).ownedStoreIncomplete).toBe(true);
        // A copy handed out may lack assets, so it says so.
        expect((await keymaster.loadWallet()).ownedIncomplete).toStrictEqual([alice]);

        expect((await keymaster.checkWallet()).ownedUnchecked).toStrictEqual([alice]);

        index.mockRestore();
        expect((await keymaster.checkWallet()).ownedMissing).toBe(1);
        const fixed = await keymaster.fixWallet();
        expect(fixed.ownedAdded).toBe(1);
        expect(await keymaster.listAssets('Alice')).toStrictEqual([asset]);
        expect(await keymaster.checkWallet()).toMatchObject({ ownedStoreIncomplete: false, ownedMissing: 0 });
        expect((await keymaster.loadWallet()).ownedIncomplete).toBeUndefined();
    });
});

describe('a version 2 wallet beside a store', () => {
    it('removes the entry a failed migration wrote before saving without the asset', async () => {
        const { a1, a2, exported } = await versionTwoWallet();
        const db = new WalletJsonMemory();
        await db.saveWallet(exported, true);
        const save = db.saveWallet.bind(db);
        const refuseVersion3 = async (wallet: StoredWallet, overwrite?: boolean) => {
            if ((wallet as { version?: number }).version === 3) {
                throw new Error('disk full');
            }
            return save(wallet, overwrite);
        };
        jest.spyOn(db, 'saveWallet').mockImplementation(refuseVersion3);
        jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const keymaster = keymasterOn(db);
        expect(await keymaster.listAssets('Alice')).toStrictEqual([a1, a2].sort());

        expect(await keymaster.removeFromOwned(a1, 'Alice')).toBe(true);
        expect(await keymaster.listAssets('Alice')).toStrictEqual([a2]);

        jest.restoreAllMocks();
        const later = keymasterOn(db);
        expect(await later.listAssets('Alice')).toStrictEqual([a2]);
        expect(await storedVersion(db)).toBe(3);
    });

    it('still lists the asset when the save after removing its entry stops', async () => {
        const { a1, a2, exported } = await versionTwoWallet();
        const db = new WalletJsonMemory();
        await db.saveWallet(exported, true);
        jest.spyOn(db, 'saveWallet').mockRejectedValue(new Error('stopped'));
        jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const keymaster = keymasterOn(db);
        expect(await keymaster.listAssets('Alice')).toStrictEqual([a1, a2].sort());

        await expect(keymaster.removeFromOwned(a1, 'Alice')).rejects.toThrow('stopped');

        jest.restoreAllMocks();
        // The removal did not take effect: the wallet still lists the asset.
        expect(await keymasterOn(db).listAssets('Alice')).toStrictEqual([a1, a2].sort());
    });
});

describe('recovery into a version 3 wallet', () => {
    it('marks an incomplete store complete when every index was read', async () => {
        const db = new WalletJsonMemory();
        const keymaster = keymasterOn(db);
        await keymaster.newWallet();
        await keymaster.createId('Alice');
        const asset = await keymaster.createAsset({ n: 1 });
        await keymaster.backupWallet();
        const state = (await db.owned.getOwnedState())!;
        await db.owned.setOwnedState({ ...state, complete: false });
        expect((await keymaster.checkWallet()).ownedStoreIncomplete).toBe(true);

        await keymaster.recoverWallet();

        expect((await keymaster.checkWallet()).ownedStoreIncomplete).toBe(false);
        expect(await keymaster.listAssets('Alice')).toStrictEqual([asset]);
    });

    it('leaves the store incomplete when it stops after saving the restored wallet', async () => {
        const db = new WalletJsonMemory();
        const keymaster = keymasterOn(db);
        await keymaster.newWallet();
        await keymaster.createId('Alice');
        const asset = await keymaster.createAsset({ n: 1 });
        await keymaster.backupWallet();
        expect((await db.owned.getOwnedState())?.complete).toBe(true);
        // writeRestoredEntries reads the prefixes after the wallet is saved.
        jest.spyOn(db.owned, 'listOwnedPrefixes').mockRejectedValueOnce(new Error('stopped'));

        await expect(keymaster.recoverWallet()).rejects.toThrow('stopped');

        expect((await db.owned.getOwnedState())?.complete).toBe(false);
        jest.restoreAllMocks();
        const later = keymasterOn(db);
        expect(await later.listIds()).toStrictEqual(['Alice']);
        await settled(later);
        expect(await later.listAssets('Alice')).toStrictEqual([asset]);
        expect((await later.checkWallet()).ownedStoreIncomplete).toBe(false);
    });

    it('removes nothing without the index, and with it only what the identity no longer controls', async () => {
        const db = new WalletJsonMemory();
        const keymaster = keymasterOn(db);
        await keymaster.newWallet();
        await keymaster.createId('Alice');
        const carol = await keymaster.createId('Carol');
        await keymaster.setCurrentId('Alice');
        const kept = await keymaster.createAsset({ n: 1 });
        const moved = await keymaster.createAsset({ n: 2 });
        await keymaster.backupWallet();
        await keymaster.transferAsset(moved, carol);
        // Moved by another wallet, so this one still lists it under Alice.
        await keymaster.addToOwned(moved, 'Alice');
        await keymaster.removeFromOwned(moved, 'Carol');

        const index = jest.spyOn(gatekeeper, 'listControlledAssets').mockRejectedValue(new Error('no index'));
        await keymaster.recoverWallet();
        expect(await keymaster.listAssets('Alice')).toStrictEqual([kept, moved].sort());
        expect((await keymaster.checkWallet()).ownedStoreIncomplete).toBe(true);

        index.mockRestore();
        await keymaster.recoverWallet();
        expect(await keymaster.listAssets('Alice')).toStrictEqual([kept]);
        expect(await keymaster.listAssets('Carol')).toContain(moved);
    });
});
