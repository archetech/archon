import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { jest } from '@jest/globals';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import type { StoredWallet, WalletBase } from '@didcid/keymaster/types';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import WalletJsonMemory from '../../packages/keymaster/src/db/json-memory.ts';
import WalletWeb from '../../packages/keymaster/src/db/web.ts';
import WalletChrome from '../../packages/keymaster/src/db/chrome.ts';
import OwnedIndexedDB from '../../packages/keymaster/src/db/owned-indexeddb.ts';

const PASSPHRASE = 'passphrase';

let ipfs: MemoryClient;
let gatekeeper: Gatekeeper;
let cipher: CipherNode;

// localStorage and chrome.storage.local, each a map of strings.
let local: Map<string, string>;
let chromeLocal: Map<string, unknown>;

beforeAll(async () => {
    ipfs = new MemoryClient();
    await ipfs.start();
});

afterAll(async () => {
    await ipfs.stop();
    delete (globalThis as any).window;
    delete (globalThis as any).chrome;
});

beforeEach(() => {
    gatekeeper = new Gatekeeper({ db: new DbJsonMemory('test'), ipfs, registries: ['local', 'hyperswarm', 'BTC:signet'] });
    cipher = new CipherNode();
    // A fresh IndexedDB for each test.
    globalThis.indexedDB = new IDBFactory();

    local = new Map();
    (globalThis as any).window = {
        localStorage: {
            getItem: (key: string) => local.get(key) ?? null,
            setItem: (key: string, value: string) => { local.set(key, String(value)); },
            removeItem: (key: string) => { local.delete(key); },
        },
    };

    chromeLocal = new Map();
    (globalThis as any).chrome = {
        storage: {
            local: {
                get: async (keys: string[]) => Object.fromEntries(keys.filter(key => chromeLocal.has(key)).map(key => [key, chromeLocal.get(key)])),
                set: async (items: Record<string, unknown>) => {
                    for (const [key, value] of Object.entries(items)) {
                        chromeLocal.set(key, value);
                    }
                },
            },
        },
    };
});

afterEach(() => {
    jest.restoreAllMocks();
});

function keymasterOn(wallet: WalletBase): Keymaster {
    return new Keymaster({ gatekeeper, wallet, cipher, passphrase: PASSPHRASE });
}

// The version 2 export of a wallet with two identities that own assets.
async function versionTwoWallet() {
    const db = new WalletJsonMemory();
    (db as any).owned = undefined;
    const keymaster = keymasterOn(db);
    await keymaster.newWallet();
    await keymaster.createId('Alice');
    const a1 = await keymaster.createAsset({ n: 1 });
    const a2 = await keymaster.createAsset({ n: 2 });
    await keymaster.createId('Bob');
    const b1 = await keymaster.createAsset({ n: 3 });
    const exported = await keymaster.exportEncryptedWallet();
    expect(exported.version).toBe(2);
    return { a1, a2, b1, exported };
}

// The wallet as the backend keeps it, read from its usual place.
function storedIn(kind: 'web' | 'chrome', name: string): StoredWallet | null {
    const raw = kind === 'web' ? local.get(name) : chromeLocal.get(name);
    return typeof raw === 'string' ? JSON.parse(raw) : null;
}

const backends = [
    { kind: 'web' as const, label: 'WalletWeb', make: (name?: string) => new WalletWeb(name) },
    { kind: 'chrome' as const, label: 'WalletChrome', make: (name?: string) => new WalletChrome(name) },
];

describe.each(backends)('$label', ({ kind, make }) => {
    it('moves a version 2 wallet\'s lists to IndexedDB, then keeps version 3 in its usual place', async () => {
        const { a1, a2, b1, exported } = await versionTwoWallet();
        const db = make();
        expect(db.owned).toBeInstanceOf(OwnedIndexedDB);
        await db.saveWallet(exported, true);

        const keymaster = keymasterOn(db);
        expect(await keymaster.listAssets('Alice')).toStrictEqual([a1, a2].sort());
        expect(await keymaster.listAssets('Bob')).toStrictEqual([b1]);
        expect(storedIn(kind, 'archon-keymaster')?.version).toBe(3);

        // The entries are in the database named after the wallet.
        const store = new OwnedIndexedDB('archon-keymaster.owned');
        expect(await store.listOwnedPrefixes()).toHaveLength(2);
        expect((await store.getOwnedState())?.complete).toBe(true);
        await store.close();

        // Another page opens the version 3 wallet and finds its lists.
        const later = keymasterOn(make());
        expect(await later.listAssets('Alice')).toStrictEqual([a1, a2].sort());
        const a3 = await later.createAsset({ n: 4 }, { controller: 'Bob' });
        expect(await keymasterOn(make()).listAssets('Bob')).toStrictEqual([b1, a3].sort());
        expect((await later.exportEncryptedWallet()).version).toBe(2);
    });

    it('keeps the entries of two wallet names apart', async () => {
        const first = await versionTwoWallet();
        const second = await versionTwoWallet();
        const one = make('wallet-one');
        const two = make('wallet-two');
        await one.saveWallet(first.exported, true);
        await two.saveWallet(second.exported, true);

        expect(await keymasterOn(one).listAssets('Alice')).toStrictEqual([first.a1, first.a2].sort());
        expect(await keymasterOn(two).listAssets('Alice')).toStrictEqual([second.a1, second.a2].sort());
        expect(storedIn(kind, 'wallet-one')?.version).toBe(3);
        expect(storedIn(kind, 'wallet-two')?.version).toBe(3);
        expect(await keymasterOn(make('wallet-one')).listAssets('Bob')).toStrictEqual([first.b1]);
        expect(await keymasterOn(make('wallet-two')).listAssets('Bob')).toStrictEqual([second.b1]);
    });

    it('leaves a usable version 2 wallet when IndexedDB refuses a write, and moves it at the next load', async () => {
        const { a1, a2, exported } = await versionTwoWallet();
        const db = make();
        await db.saveWallet(exported, true);
        jest.spyOn(globalThis.IDBObjectStore.prototype, 'add').mockImplementation(() => {
            throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
        });
        jest.spyOn(console, 'error').mockImplementation(() => undefined);

        const keymaster = keymasterOn(db);
        expect(await keymaster.listAssets('Alice')).toStrictEqual([a1, a2].sort());
        const a3 = await keymaster.createAsset({ n: 4 }, { controller: 'Alice' });
        expect(await keymaster.listAssets('Alice')).toStrictEqual([a1, a2, a3].sort());
        expect(storedIn(kind, 'archon-keymaster')?.version).toBe(2);
        expect((await keymaster.checkWallet()).ownedMigrationError).toContain('quota');

        jest.restoreAllMocks();
        const later = keymasterOn(make());
        expect(await later.listAssets('Alice')).toStrictEqual([a1, a2, a3].sort());
        expect(storedIn(kind, 'archon-keymaster')?.version).toBe(3);
        expect((await later.checkWallet()).ownedMigrationError).toBeUndefined();
    });

    it('leaves a usable version 2 wallet when IndexedDB refuses to open', async () => {
        const { a1, a2, exported } = await versionTwoWallet();
        const db = make();
        await db.saveWallet(exported, true);
        jest.spyOn(globalThis.indexedDB, 'open').mockImplementation(() => {
            throw new DOMException('The operation is insecure.', 'SecurityError');
        });
        jest.spyOn(console, 'error').mockImplementation(() => undefined);

        const keymaster = keymasterOn(db);
        expect(await keymaster.listAssets('Alice')).toStrictEqual([a1, a2].sort());
        const a3 = await keymaster.createAsset({ n: 4 }, { controller: 'Alice' });
        expect(await keymaster.listAssets('Alice')).toStrictEqual([a1, a2, a3].sort());
        expect(storedIn(kind, 'archon-keymaster')?.version).toBe(2);
        expect((await keymaster.checkWallet()).ownedMigrationError).toContain('insecure');
    });

    it('keeps version 2 where IndexedDB is missing', async () => {
        const { a1, a2, exported } = await versionTwoWallet();
        const saved = globalThis.indexedDB;
        delete (globalThis as any).indexedDB;
        try {
            const db = make();
            expect(db.owned).toBeUndefined();
            await db.saveWallet(exported, true);

            const keymaster = keymasterOn(db);
            expect(await keymaster.listAssets('Alice')).toStrictEqual([a1, a2].sort());
            await keymaster.createAsset({ n: 4 }, { controller: 'Alice' });
            expect(storedIn(kind, 'archon-keymaster')?.version).toBe(2);
            expect((await keymaster.checkWallet()).ownedMigrationError).toBeUndefined();
        }
        finally {
            globalThis.indexedDB = saved;
        }
    });
});
