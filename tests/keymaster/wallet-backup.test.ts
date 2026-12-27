import { readFileSync } from 'fs';
import { jest } from '@jest/globals';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import type { DidCidDocument } from '@didcid/gatekeeper/types';
import type { WalletFile } from '@didcid/keymaster/types';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import {
    BACKUP_LIMIT,
    idForBackup,
    rebuildOwned,
    walletForBackup,
} from '../../packages/keymaster/src/backups.ts';

const vectors = JSON.parse(readFileSync(new URL('../fixtures/wallet-backup-vectors.json', import.meta.url), 'utf-8'));

const PASSPHRASE = 'passphrase';

let ipfs: MemoryClient;
let gatekeeper: Gatekeeper;
let cipher: CipherNode;
let keymaster: Keymaster;

beforeAll(async () => {
    ipfs = new MemoryClient();
    await ipfs.start();
});

afterAll(async () => {
    await ipfs.stop();
});

beforeEach(async () => {
    const db = new DbJsonMemory('test');
    gatekeeper = new Gatekeeper({ db, ipfs, registries: ['local', 'hyperswarm', 'BTC:signet'] });
    cipher = new CipherNode();
    keymaster = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher, passphrase: PASSPHRASE });
    await keymaster.loadOrCreateWallet();
});

afterEach(() => {
    jest.restoreAllMocks();
});

async function backupData(did: string): Promise<Record<string, unknown>> {
    return await keymaster.resolveAsset(did) as Record<string, unknown>;
}

async function decrypt(payload: string): Promise<any> {
    const keypair = await keymaster.hdKeyPair();
    return JSON.parse(cipher.decryptMessage(keypair.privateJwk, payload, keypair.publicJwk));
}

// A wallet backup as a Keymaster before backupV2 made it: the whole wallet,
// `owned` lists included, under `backup`.
async function legacyWalletBackup(wallet: WalletFile): Promise<string> {
    const keypair = await keymaster.hdKeyPair();
    const seedBank = await keymaster.resolveSeedBank();
    const controller = seedBank.didDocument!.id!;
    const backup = cipher.encryptMessage(keypair.publicJwk, JSON.stringify(wallet));
    const operation = {
        type: 'create' as const,
        created: new Date().toISOString(),
        registration: { version: 1, type: 'asset' as const, registry: 'hyperswarm' },
        controller,
        data: { backup },
    };
    const proof = (keymaster as any).operationProof(operation, { verificationMethod: `${controller}#key-1`, keypair });
    return gatekeeper.createDID({ ...operation, proof });
}

// An identity backup as a Keymaster before backupV2 made it.
async function legacyIdBackup(name: string): Promise<void> {
    const keypair = await keymaster.hdKeyPair();
    const id = await keymaster.fetchIdInfo(name);
    const backup = cipher.encryptMessage(keypair.publicJwk, JSON.stringify({ name, id }));
    const store = await keymaster.createAsset({ backup }, { controller: name });
    await keymaster.updateDID(name, { didDocumentData: { backupStore: store } });
}

// Pages of two, so a few assets take several pages.
function smallPages() {
    const list = gatekeeper.listControlledAssets.bind(gatekeeper);
    return jest.spyOn(gatekeeper, 'listControlledAssets')
        .mockImplementation((controller, options = {}) => list(controller, { ...options, limit: 2 }));
}

function withoutIndex() {
    return jest.spyOn(gatekeeper, 'listControlledAssets')
        .mockRejectedValue({ error: 'Request failed with status code 404' });
}

describe('wallet backup vectors', () => {
    it('leaves owned out of a wallet backup and keeps every other field', () => {
        const wallet = structuredClone(vectors.wallet);
        expect(walletForBackup(wallet)).toEqual(vectors.backup);
        expect(wallet).toEqual(vectors.wallet);
    });

    it('leaves owned out of an identity backup', () => {
        const id = structuredClone(vectors.wallet.ids.Alice);
        expect(idForBackup('Alice', id)).toEqual(vectors.idBackup);
        expect(id).toEqual(vectors.wallet.ids.Alice);
    });

    for (const c of vectors.rebuild as any[]) {
        it(`rebuilds owned: ${c.description}`, () => {
            expect(rebuildOwned(c.controller, {
                index: c.index ?? undefined,
                lists: c.lists,
                documents: c.documents as Record<string, DidCidDocument | null>,
                revoking: c.revoking,
            })).toStrictEqual(c.owned);
        });
    }
});

describe('backupWallet', () => {
    it('stores the backup under backupV2 without owned lists', async () => {
        await keymaster.createId('Bob');
        const asset = await keymaster.createAsset({ name: 'thing' });
        const did = await keymaster.backupWallet();

        const data = await backupData(did);
        // A Keymaster that reads only `backup` finds no backup here.
        expect(data.backup).toBeUndefined();
        expect(typeof data.backupV2).toBe('string');

        const wallet = await keymaster.loadWallet();
        expect(wallet.ids.Bob.owned).toStrictEqual([asset]);
        expect(await decrypt(data.backupV2 as string)).toStrictEqual(walletForBackup(wallet));
    });

    it('leaves the live wallet and the cached identity unchanged', async () => {
        await keymaster.createId('Bob');
        const asset = await keymaster.createAsset({ name: 'thing' });
        const before = structuredClone(await keymaster.loadWallet());
        const cached = structuredClone(await keymaster.fetchIdInfo('Bob'));

        await keymaster.backupWallet();
        await keymaster.backupId('Bob');

        expect(before.ids.Bob.owned).toStrictEqual([asset]);
        // The wallet keeps its lists in the owned store, not in IDInfo.
        expect(cached.owned).toBeUndefined();
        const after = await keymaster.loadWallet();
        // backupId creates the backup store, an asset Bob owns.
        expect(after.ids.Bob.owned).toContain(asset);
        expect(after.ids.Bob.owned).toHaveLength(2);
    });

    it('backs up a wallet with 100,000 owned assets within the limit', async () => {
        await keymaster.createId('Bob');
        const wallet = structuredClone(await keymaster.loadWallet());
        wallet.ids.Bob.owned = Array.from({ length: 100_000 }, (_, i) => `did:cid:bagaaiera${String(i).padStart(52, '0')}`);
        await keymaster.saveWallet(wallet, true);

        const did = await keymaster.backupWallet();
        const doc = await keymaster.resolveDID(did);
        expect(JSON.stringify(doc.didDocumentData).length).toBeLessThan(BACKUP_LIMIT);

        const data = await backupData(did);
        expect(data.backup).toBeUndefined();
        expect((await decrypt(data.backupV2 as string)).ids.Bob.owned).toBeUndefined();
        expect((await keymaster.loadWallet()).ids.Bob.owned).toHaveLength(100_000);
    }, 60_000);

    it('names the large field when a backup is over the limit', async () => {
        await keymaster.createId('Bob');
        const wallet = structuredClone(await keymaster.loadWallet());
        wallet.ids.Bob.dmail = Object.fromEntries(Array.from({ length: 1500 }, (_, i) => [`did:cid:bagaaieradmail${i}`, { tags: ['inbox'] }]));
        await keymaster.saveWallet(wallet, true);

        await expect(keymaster.backupWallet()).rejects.toThrow(/over the 65536-byte limit; its largest field is ids\.Bob\.dmail/);
        await expect(keymaster.backupId('Bob')).rejects.toThrow(/Backup of Bob is \d+ bytes, over the 65536-byte limit; its largest field is dmail/);

        const check = await keymaster.checkWallet();
        expect(check.backupLimit).toBe(BACKUP_LIMIT);
        expect(check.backupSize).toBeGreaterThan(BACKUP_LIMIT);
    });

    it('reports the size of a backup in checkWallet', async () => {
        await keymaster.createId('Bob');
        const check = await keymaster.checkWallet();
        expect(check.backupSize).toBeGreaterThan(0);
        expect(check.backupSize).toBeLessThan(BACKUP_LIMIT);

        // The size reported is the size of the backup operation itself.
        const create = jest.spyOn(gatekeeper, 'createDID');
        await keymaster.backupWallet();
        const operation = create.mock.calls.find(([op]) => (op.data as any)?.backupV2)![0];
        expect(Math.abs(JSON.stringify(operation).length - check.backupSize)).toBeLessThan(8);
    });
});

describe('recoverWallet', () => {
    it('rebuilds owned from the controller index over several pages', async () => {
        await keymaster.createId('Bob');
        const assets = [];
        for (let i = 0; i < 5; i++) {
            assets.push(await keymaster.createAsset({ i }));
        }
        const revoked = await keymaster.createAsset({ revoked: true });
        await keymaster.revokeDID(revoked);
        await keymaster.createAsset({ expiring: true }, { validUntil: new Date(Date.now() + 3600_000).toISOString() });
        await keymaster.backupWallet();

        const mnemonic = await keymaster.decryptMnemonic();
        await keymaster.newWallet(mnemonic, true);
        const pages = smallPages();
        const recovered = await keymaster.recoverWallet();

        expect(pages.mock.calls.length).toBeGreaterThanOrEqual(3);
        expect([...recovered.ids.Bob.owned!].sort()).toStrictEqual([...assets].sort());
        expect(recovered.ownedIncomplete).toBeUndefined();
    });

    it('keeps a deletion started since the backup', async () => {
        await keymaster.createId('Bob');
        const asset = await keymaster.createAsset({ name: 'thing' });
        await keymaster.backupWallet();

        // A deletion that waits to be anchored: the index still lists the asset.
        const wallet = structuredClone(await keymaster.loadWallet());
        wallet.ids.Bob.owned = (wallet.ids.Bob.owned ?? []).filter(did => did !== asset);
        wallet.ids.Bob.revoking = [asset];
        await keymaster.saveWallet(wallet, true);

        const recovered = await keymaster.recoverWallet();
        expect(recovered.ids.Bob.owned ?? []).not.toContain(asset);
        expect(recovered.ids.Bob.revoking).toStrictEqual([asset]);
    });

    it('restores an old backup, keeping only what it can still vouch for', async () => {
        const bob = await keymaster.createId('Bob');
        await keymaster.createId('Carol');
        await keymaster.setCurrentId('Bob');
        const kept = await keymaster.createAsset({ kept: true });
        const moved = await keymaster.createAsset({ moved: true });
        const unsynced = 'did:cid:bagaaierazzzzunsynced';
        await keymaster.addToOwned(unsynced);
        const legacy = await legacyWalletBackup(await keymaster.loadWallet());

        await keymaster.transferAsset(moved, 'Carol');

        const mnemonic = await keymaster.decryptMnemonic();
        await keymaster.newWallet(mnemonic, true);
        const recovered = await keymaster.recoverWallet(legacy);

        expect(recovered.ids.Bob.did).toBe(bob);
        expect(recovered.ids.Bob.owned).toStrictEqual([kept, unsynced].sort());
        expect(recovered.ids.Carol.owned).toStrictEqual([moved]);
    });

    it('restores without the index, keeps the current list and reports the identity', async () => {
        const bob = await keymaster.createId('Bob');
        await keymaster.backupWallet();
        const later = await keymaster.createAsset({ later: true });

        withoutIndex();
        const recovered = await keymaster.recoverWallet();
        expect(recovered.ids.Bob.owned).toStrictEqual([later]);
        expect(recovered.ownedIncomplete).toStrictEqual([bob]);
        expect((await keymaster.checkWallet()).ownedIncomplete).toStrictEqual([bob]);

        // Exports carry the list.
        const keypair = await keymaster.hdKeyPair();
        const exported = await keymaster.exportEncryptedWallet();
        expect(JSON.parse(cipher.decryptMessage(keypair.privateJwk, exported.enc, keypair.publicJwk)).ownedIncomplete).toStrictEqual([bob]);

        jest.restoreAllMocks();
        const fix = await keymaster.fixWallet();
        expect(fix.ownedIncomplete).toBeUndefined();
        expect((await keymaster.loadWallet()).ownedIncomplete).toBeUndefined();
        expect((await keymaster.checkWallet()).ownedIncomplete).toStrictEqual([]);
    });

    it('does not return the current wallet unchanged when the rebuild fails', async () => {
        await keymaster.createId('Bob');
        await keymaster.backupWallet();
        await keymaster.createId('Alice');

        withoutIndex();
        const recovered = await keymaster.recoverWallet();
        expect(Object.keys(recovered.ids)).toStrictEqual(['Bob']);
    });
});

describe('recoverId', () => {
    it('rebuilds owned from the controller index', async () => {
        const bob = await keymaster.createId('Bob');
        const asset = await keymaster.createAsset({ name: 'thing' });
        await keymaster.backupId('Bob');
        const store = ((await keymaster.resolveDID(bob)).didDocumentData as { backupStore: string }).backupStore;
        expect((await backupData(store)).backup).toBeUndefined();

        await keymaster.removeId('Bob');
        expect(await keymaster.recoverId(bob)).toBe('Bob');
        expect(await keymaster.listAssets('Bob')).toStrictEqual([asset, store].sort());
    });

    it('restores an old backup', async () => {
        const bob = await keymaster.createId('Bob');
        const asset = await keymaster.createAsset({ name: 'thing' });
        await legacyIdBackup('Bob');
        await keymaster.removeId('Bob');

        expect(await keymaster.recoverId(bob)).toBe('Bob');
        expect(await keymaster.listAssets('Bob')).toContain(asset);
    });

    it('restores without the index and reports the identity', async () => {
        const bob = await keymaster.createId('Bob');
        await keymaster.backupId('Bob');
        await keymaster.removeId('Bob');

        withoutIndex();
        expect(await keymaster.recoverId(bob)).toBe('Bob');
        expect((await keymaster.loadWallet()).ownedIncomplete).toStrictEqual([bob]);
    });
});

describe('checkWallet with the controller index', () => {
    it('counts an asset the owned list lacks, and Fix adds it', async () => {
        await keymaster.createId('Bob');
        const asset = await keymaster.createAsset({ name: 'thing' });
        await keymaster.createAsset({ name: 'listed' });
        await keymaster.removeFromOwned(asset, 'Bob');

        expect(await keymaster.checkWallet()).toMatchObject({ ownedMissing: 1, ownedUnchecked: [] });
        expect((await keymaster.fixWallet()).ownedAdded).toBe(1);
        expect((await keymaster.checkWallet()).ownedMissing).toBe(0);
    });

    it('counts a DID the index lists twice once', async () => {
        await keymaster.createId('Bob');
        const asset = await keymaster.createAsset({ name: 'thing' });
        await keymaster.removeFromOwned(asset, 'Bob');
        jest.spyOn(gatekeeper, 'listControlledAssets').mockResolvedValue({ assets: [asset, asset] });

        expect((await keymaster.checkWallet()).ownedMissing).toBe(1);
        expect((await keymaster.fixWallet()).ownedAdded).toBe(1);
    });

    it('does not count the assets of an identity that Fix removes', async () => {
        const bob = await keymaster.createId('Bob');
        const asset = await keymaster.createAsset({ name: 'thing' });
        await keymaster.removeFromOwned(asset, 'Bob');
        await keymaster.createId('Carol');
        await keymaster.revokeDID(bob);

        const check = await keymaster.checkWallet();
        const fix = await keymaster.fixWallet();
        expect(fix.idsRemoved).toBe(1);
        expect(check.ownedMissing).toBe(fix.ownedAdded);
        expect(check.ownedMissing).toBe(0);
    });

    it('counts the assets of a deactivated identity that Fix keeps', async () => {
        const bob = await keymaster.createId('Bob');
        const asset = await keymaster.createAsset({ name: 'thing' });
        await keymaster.removeFromOwned(asset, 'Bob');
        const wallet = structuredClone(await keymaster.loadWallet());
        wallet.ids.Bob.lightning = { walletId: 'w', adminKey: 'a', invoiceKey: 'i' } as any;
        await keymaster.saveWallet(wallet, true);
        await keymaster.revokeDID(bob);

        const check = await keymaster.checkWallet();
        const fix = await keymaster.fixWallet();
        expect(fix).toMatchObject({ idsKept: ['Bob'], ownedAdded: 1 });
        expect(check.ownedMissing).toBe(1);
    });

    it('does not count an asset whose deletion waits to be anchored', async () => {
        await keymaster.createId('Bob');
        const asset = await keymaster.createAsset({ name: 'thing' });
        const wallet = structuredClone(await keymaster.loadWallet());
        wallet.ids.Bob.revoking = [asset];
        await keymaster.saveWallet(wallet, true);
        await keymaster.removeFromOwned(asset, 'Bob');

        expect((await keymaster.checkWallet()).ownedMissing).toBe(0);
    });

    it('reports an identity whose index cannot be read, and checks the others', async () => {
        const bob = await keymaster.createId('Bob');
        await keymaster.createId('Carol');
        const asset = await keymaster.createAsset({ name: 'thing' });
        await keymaster.removeFromOwned(asset, 'Carol');
        const list = gatekeeper.listControlledAssets.bind(gatekeeper);
        jest.spyOn(gatekeeper, 'listControlledAssets').mockImplementation(async (controller, options) => {
            if (controller === bob) {
                throw new Error('Request failed with status code 404');
            }
            return list(controller, options);
        });

        expect(await keymaster.checkWallet()).toMatchObject({ ownedMissing: 1, ownedUnchecked: [bob] });
    });
});

describe('fixWallet with the controller index', () => {
    it('adds a missing asset, drops one transferred away and keeps one that does not resolve', async () => {
        await keymaster.createId('Bob');
        const carol = await keymaster.createId('Carol');
        await keymaster.setCurrentId('Bob');
        const missing = await keymaster.createAsset({ missing: true });
        const moved = await keymaster.createAsset({ moved: true });
        const unknown = 'did:cid:bagaaierazzzzunknown';

        await keymaster.removeFromOwned(missing, 'Bob');
        await keymaster.addToOwned(unknown, 'Bob');
        // Moved by another wallet, so this one still lists it under Bob.
        const doc = await keymaster.resolveDID(moved);
        await keymaster.updateDID(moved, { didDocument: { ...doc.didDocument!, controller: carol } });
        await keymaster.removeFromOwned(moved, 'Carol');

        const check = await keymaster.checkWallet();
        expect(check).toMatchObject({ ownedElsewhere: 1, ownedMissing: 2 });

        const fix = await keymaster.fixWallet();
        expect(fix).toMatchObject({ ownedAdded: 2, ownedElsewhere: 1, ownedRemoved: 1, ownedUnresolved: 1 });

        const wallet = await keymaster.loadWallet();
        expect(wallet.ids.Bob.owned).toStrictEqual([unknown, missing].sort());
        expect(wallet.ids.Carol.owned).toStrictEqual([moved]);
    });

    it('drops an asset with validUntil', async () => {
        await keymaster.createId('Bob');
        const expiring = await keymaster.createAsset({ name: 'expiring' }, { validUntil: new Date(Date.now() + 86_400_000).toISOString() });
        await keymaster.addToOwned(expiring, 'Bob');

        const fix = await keymaster.fixWallet();
        expect(fix.ownedRemoved).toBe(1);
        expect((await keymaster.loadWallet()).ids.Bob.owned ?? []).not.toContain(expiring);
    });

    it('does not add back from the index an asset it removes', async () => {
        await keymaster.createId('Bob');
        const asset = await keymaster.createAsset({ name: 'thing' });
        // The index lists the asset under Bob, but it resolves as deactivated.
        jest.spyOn(gatekeeper, 'listControlledAssets').mockResolvedValue({ assets: [asset] });
        const resolve = keymaster.resolveDID.bind(keymaster);
        jest.spyOn(keymaster, 'resolveDID').mockImplementation(async (did, options) => {
            const doc = await resolve(did, options);
            return did === asset ? { ...doc, didDocumentMetadata: { ...doc.didDocumentMetadata, deactivated: true } } : doc;
        });

        const fix = await keymaster.fixWallet();
        expect(fix).toMatchObject({ ownedRemoved: 1, ownedAdded: 0 });
        expect((await keymaster.loadWallet()).ids.Bob.owned ?? []).not.toContain(asset);
    });

    it('does not re-add an asset whose deletion waits to be anchored', async () => {
        await keymaster.createId('Bob');
        const asset = await keymaster.createAsset({ name: 'thing' });
        const wallet = structuredClone(await keymaster.loadWallet());
        wallet.ids.Bob.revoking = [asset];
        await keymaster.saveWallet(wallet, true);
        await keymaster.removeFromOwned(asset, 'Bob');

        const fix = await keymaster.fixWallet();
        expect(fix.ownedAdded).toBe(0);
        expect(await keymaster.listAssets('Bob')).toStrictEqual([]);
    });

    it('adds nothing and reports the identity when the index cannot be read', async () => {
        const bob = await keymaster.createId('Bob');
        const asset = await keymaster.createAsset({ name: 'thing' });
        await keymaster.removeFromOwned(asset, 'Bob');

        withoutIndex();
        const fix = await keymaster.fixWallet();
        expect(fix).toMatchObject({ ownedAdded: 0, ownedIncomplete: [bob] });
        expect(await keymaster.listAssets('Bob')).toStrictEqual([]);
    });

    it('removes no identity, held DID or alias on a node that has not synced them', async () => {
        await keymaster.createId('Bob');
        const asset = await keymaster.createAsset({ name: 'thing' });
        await keymaster.addToHeld(asset);
        await keymaster.addAlias('thing', asset);
        const before = await keymaster.loadWallet();
        const stored = await keymaster.exportEncryptedWallet();

        // Another node that knows none of the wallet's DIDs.
        const fresh = new Gatekeeper({ db: new DbJsonMemory('fresh'), ipfs, registries: ['local', 'hyperswarm'] });
        const store = new WalletJsonMemory();
        await store.saveWallet(stored, true);
        const other = new Keymaster({ gatekeeper: fresh, wallet: store, cipher, passphrase: PASSPHRASE });

        const fix = await other.fixWallet();
        expect(fix).toMatchObject({
            idsRemoved: 0, heldRemoved: 0, aliasesRemoved: 0, ownedRemoved: 0,
            idsUnresolved: 1, heldUnresolved: 1, aliasesUnresolved: 1, ownedUnresolved: 1,
        });
        expect(await other.loadWallet()).toStrictEqual(before);
    });
});
