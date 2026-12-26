import fs from 'fs';
import os from 'os';
import path from 'path';
import { readFileSync } from 'fs';
import { mnemonicToSeedSync } from '@scure/bip39';
import { hexToBytes } from '@noble/hashes/utils.js';
// Sets the IndexedDB globals, IDBKeyRange among them, which the store uses.
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import WalletJson from '../../packages/keymaster/src/db/json.ts';
import WalletJsonMemory from '../../packages/keymaster/src/db/json-memory.ts';
import WalletSQLite from '../../packages/keymaster/src/db/sqlite.ts';
import WalletRedis from '../../packages/keymaster/src/db/redis.ts';
import WalletMongo from '../../packages/keymaster/src/db/mongo.ts';
import OwnedLog from '../../packages/keymaster/src/db/owned-log.ts';
import OwnedIndexedDB from '../../packages/keymaster/src/db/owned-indexeddb.ts';
import type { OwnedStore } from '../../packages/keymaster/src/types.ts';
import {
    listOwnedAssets,
    openOwned,
    ownedEntryKey,
    ownedKeys,
    ownedPrefix,
    sealOwned,
} from '../../packages/keymaster/src/owned.ts';

const vectors = JSON.parse(readFileSync(new URL('../fixtures/owned-store-vectors.json', import.meta.url), 'utf-8'));

describe('owned-store keys and entries', () => {
    const seed = hexToBytes(vectors.seed);
    const keys = ownedKeys(seed);

    it('derives the seed of the vectors from their mnemonic', () => {
        expect(Buffer.from(mnemonicToSeedSync(vectors.mnemonic)).toString('hex')).toBe(vectors.seed);
    });

    it('derives the fingerprint, prefixes and entry keys of the vectors', () => {
        expect(keys.fingerprint).toBe(vectors.fingerprint);
        for (const entry of vectors.entries) {
            expect(ownedPrefix(keys, entry.identity)).toBe(entry.prefix);
            expect(ownedEntryKey(keys, entry.identity, entry.asset)).toBe(entry.entry);
        }
    });

    it('opens the values of the vectors, and only under their identity', () => {
        for (const entry of vectors.entries) {
            expect(openOwned(keys, entry.identity, entry.value)).toBe(entry.asset);
            expect(openOwned(keys, `${entry.identity}x`, entry.value)).toBeNull();
        }
        expect(openOwned(ownedKeys(new Uint8Array(64)), vectors.entries[0].identity, vectors.entries[0].value)).toBeNull();
    });

    it('seals an entry that opens, with a fresh nonce each time', () => {
        const { identity, asset } = vectors.entries[0];
        const first = sealOwned(keys, identity, asset);
        const second = sealOwned(keys, identity, asset);

        expect(first.prefix).toBe(vectors.entries[0].prefix);
        expect(first.entry).toBe(vectors.entries[0].entry);
        expect(first.value).not.toBe(second.value);
        expect(openOwned(keys, identity, first.value)).toBe(asset);
    });

    it('ignores a value copied onto another entry key', async () => {
        const store = new WalletJsonMemory().owned;
        const [first, second] = vectors.entries;
        await store.addOwned([first, { prefix: second.prefix, entry: second.entry, value: first.value }]);

        expect(await listOwnedAssets(store, keys, first.identity)).toStrictEqual([first.asset]);
    });

    it('writes no DID into a key or value', () => {
        for (const entry of vectors.entries) {
            const sealed = sealOwned(keys, entry.identity, entry.asset);
            const stored = `${sealed.prefix}${sealed.entry}${sealed.value}`;
            expect(stored).not.toContain('did:');
            expect(stored).not.toContain(entry.asset.slice(8));
        }
    });
});

// The same contract for every backend with a store.
function storeContract(name: string, open: () => Promise<{ store: OwnedStore, close?: () => Promise<void> }>, enabled = true) {
    const run = enabled ? describe : describe.skip;

    run(`${name} owned store`, () => {
        let store: OwnedStore;
        let close: (() => Promise<void>) | undefined;

        beforeEach(async () => {
            ({ store, close } = await open());
        });

        afterEach(async () => {
            await close?.();
        });

        it('starts with no state and no entries', async () => {
            expect(await store.getOwnedState()).toBeNull();
            expect(await store.listOwnedPrefixes()).toStrictEqual([]);
            expect(await store.listOwned('aa')).toStrictEqual([]);
        });

        it('keeps the state', async () => {
            await store.setOwnedState({ fingerprint: 'f1', complete: false });
            expect(await store.getOwnedState()).toStrictEqual({ fingerprint: 'f1', complete: false });
            await store.setOwnedState({ fingerprint: 'f1', complete: true });
            expect(await store.getOwnedState()).toStrictEqual({ fingerprint: 'f1', complete: true });
        });

        it('adds an entry only when its key is not there', async () => {
            await store.addOwned([{ prefix: 'aa', entry: 'e1', value: 'v1' }, { prefix: 'aa', entry: 'e2', value: 'v2' }]);
            await store.addOwned([{ prefix: 'aa', entry: 'e1', value: 'other' }, { prefix: 'bb', entry: 'e1', value: 'v3' }]);

            const listed = (await store.listOwned('aa')).sort((a, b) => a.entry.localeCompare(b.entry));
            expect(listed).toStrictEqual([{ prefix: 'aa', entry: 'e1', value: 'v1' }, { prefix: 'aa', entry: 'e2', value: 'v2' }]);
            expect((await store.listOwnedPrefixes()).sort()).toStrictEqual(['aa', 'bb']);
        });

        it('removes entries, and a whole prefix', async () => {
            await store.addOwned([
                { prefix: 'aa', entry: 'e1', value: 'v1' },
                { prefix: 'aa', entry: 'e2', value: 'v2' },
                { prefix: 'bb', entry: 'e1', value: 'v3' },
            ]);
            await store.removeOwned('aa', ['e1', 'missing']);
            expect(await store.listOwned('aa')).toStrictEqual([{ prefix: 'aa', entry: 'e2', value: 'v2' }]);

            await store.removeOwnedPrefix('bb');
            expect(await store.listOwned('bb')).toStrictEqual([]);
            expect(await store.listOwnedPrefixes()).toStrictEqual(['aa']);
        });

        it('clears every entry and records the state given', async () => {
            await store.setOwnedState({ fingerprint: 'f1', complete: true });
            await store.addOwned([{ prefix: 'aa', entry: 'e1', value: 'v1' }]);
            await store.clearOwned({ fingerprint: 'f2', complete: false });

            expect(await store.listOwnedPrefixes()).toStrictEqual([]);
            expect(await store.getOwnedState()).toStrictEqual({ fingerprint: 'f2', complete: false });
        });

        it('lists the assets of the vectors in DID order', async () => {
            const keys = ownedKeys(hexToBytes(vectors.seed));
            await store.addOwned([...vectors.entries].reverse());
            const alice = vectors.entries[0].identity;

            expect(await listOwnedAssets(store, keys, alice)).toStrictEqual(vectors.log.owned[alice]);
        });
    });
}

function tempDir(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'owned-store-'));
}

storeContract('In-memory JSON', async () => ({ store: new WalletJsonMemory().owned }));

storeContract('JSON log', async () => {
    const dir = tempDir();
    return {
        store: new WalletJson('wallet.json', dir).owned,
        close: async () => fs.rmSync(dir, { recursive: true, force: true }),
    };
});

storeContract('SQLite', async () => {
    const dir = tempDir();
    const wallet = await WalletSQLite.create('wallet.db', dir);
    return {
        store: wallet.owned,
        close: async () => {
            await wallet.disconnect();
            fs.rmSync(dir, { recursive: true, force: true });
        },
    };
});

storeContract('IndexedDB', async () => {
    const store = new OwnedIndexedDB('wallet.owned', new IDBFactory());
    return { store, close: () => store.close() };
});

// Live servers only when one is named, as the other live store tests do.
const REDIS_URL = process.env.ARCHON_TEST_REDIS_URL;
storeContract('Redis', async () => {
    const saved = process.env.ARCHON_REDIS_URL;
    process.env.ARCHON_REDIS_URL = REDIS_URL;
    const wallet = new WalletRedis(`test-owned-${process.pid}-${Date.now()}-[x]`);
    await wallet.connect();
    process.env.ARCHON_REDIS_URL = saved;
    return {
        store: wallet.owned,
        close: async () => {
            await wallet.clearOwned({ fingerprint: '', complete: false });
            await (wallet as any).redis.del(`${(wallet as any).walletKey}:owned-state`);
            await wallet.disconnect();
        },
    };
}, !!REDIS_URL);

const MONGODB_URL = process.env.ARCHON_TEST_MONGODB_URL;
storeContract('MongoDB', async () => {
    const saved = process.env.ARCHON_MONGODB_URL;
    process.env.ARCHON_MONGODB_URL = MONGODB_URL;
    const wallet = new WalletMongo(`test-owned-${process.pid}-${Date.now()}`);
    await wallet.connect();
    process.env.ARCHON_MONGODB_URL = saved;
    return {
        store: wallet.owned,
        close: async () => {
            await (wallet as any).ownedCollection.drop().catch(() => undefined);
            await wallet.disconnect();
        },
    };
}, !!MONGODB_URL);

describe('JSON owned log', () => {
    let dir: string;
    let logName: string;

    beforeEach(() => {
        dir = tempDir();
        logName = path.join(dir, 'wallet.json.owned');
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('is named after the wallet file, so two wallets in one folder keep separate stores', async () => {
        const first = new WalletJson('first.json', dir).owned;
        const second = new WalletJson('second.json', dir).owned;

        await first.addOwned([{ prefix: 'aa', entry: 'e1', value: 'v1' }]);

        expect(fs.existsSync(path.join(dir, 'first.json.owned'))).toBe(true);
        expect(await second.listOwnedPrefixes()).toStrictEqual([]);
    });

    it('reads the log of the vectors, ignoring a last record cut short', async () => {
        fs.writeFileSync(logName, vectors.log.lines.join('\n') + '\n' + vectors.log.cutShort);
        const log = new OwnedLog(logName);
        const keys = ownedKeys(hexToBytes(vectors.seed));

        expect(await log.getOwnedState()).toStrictEqual(vectors.log.state);
        expect(await log.listOwnedPrefixes()).toStrictEqual(vectors.log.prefixes);
        for (const [identity, owned] of Object.entries(vectors.log.owned)) {
            expect(await listOwnedAssets(log, keys, identity)).toStrictEqual(owned);
        }
    });

    it('truncates a record cut short before it appends', async () => {
        fs.writeFileSync(logName, '{"add":["aa","e1","v1"]}\n{"add":["aa","e2"');
        const log = new OwnedLog(logName);

        await log.addOwned([{ prefix: 'bb', entry: 'e3', value: 'v3' }]);

        expect(fs.readFileSync(logName, 'utf-8')).toBe('{"add":["aa","e1","v1"]}\n{"add":["bb","e3","v3"]}\n');
        expect((await new OwnedLog(logName).listOwnedPrefixes()).sort()).toStrictEqual(['aa', 'bb']);
    });

    it('sees what another writer appended', async () => {
        const one = new OwnedLog(logName);
        const two = new OwnedLog(logName);

        await one.addOwned([{ prefix: 'aa', entry: 'e1', value: 'v1' }]);
        expect(await two.listOwned('aa')).toHaveLength(1);
        await two.removeOwned('aa', ['e1']);
        expect(await one.listOwned('aa')).toStrictEqual([]);
    });

    it('rewrites the log once removed records outnumber live entries', async () => {
        const log = new OwnedLog(logName);
        await log.setOwnedState({ fingerprint: 'f', complete: true });
        await log.addOwned([{ prefix: 'aa', entry: 'keep', value: 'v' }]);
        for (let i = 0; i < 5; i++) {
            await log.addOwned([{ prefix: 'aa', entry: `e${i}`, value: 'v' }]);
            await log.removeOwned('aa', [`e${i}`]);
        }

        const lines = fs.readFileSync(logName, 'utf-8').trim().split('\n');
        // Never more dead records than live ones, after the state line.
        expect(lines.length - 1).toBeLessThanOrEqual(3);
        expect(await new OwnedLog(logName).getOwnedState()).toStrictEqual({ fingerprint: 'f', complete: true });
        expect(await new OwnedLog(logName).listOwned('aa')).toStrictEqual([{ prefix: 'aa', entry: 'keep', value: 'v' }]);
        expect(fs.readdirSync(dir).filter(name => name.endsWith('.tmp'))).toStrictEqual([]);
    });

    it('waits for the lock another writer holds, and takes over a stale one', async () => {
        const log = new OwnedLog(logName);
        const lock = `${logName}.lock`;
        fs.writeFileSync(lock, '');

        let done = false;
        const writing = log.addOwned([{ prefix: 'aa', entry: 'e1', value: 'v1' }]).then(() => { done = true; });
        await new Promise(resolve => setTimeout(resolve, 100));
        expect(done).toBe(false);

        fs.rmSync(lock);
        await writing;
        expect(await log.listOwned('aa')).toHaveLength(1);

        fs.writeFileSync(lock, '');
        const old = new Date(Date.now() - 60_000);
        fs.utimesSync(lock, old, old);
        await log.addOwned([{ prefix: 'aa', entry: 'e2', value: 'v2' }]);
        expect(await log.listOwned('aa')).toHaveLength(2);
        expect(fs.existsSync(lock)).toBe(false);
    });

    it('refreshes the lock it holds through an append and a rewrite, so another writer does not take it', async () => {
        const other = new OwnedLog(logName);
        const observed: boolean[] = [];
        class SlowLog extends OwnedLog {
            protected refreshLock(): void {
                // As if the work so far had taken a minute.
                const old = new Date(Date.now() - 60_000);
                fs.utimesSync(`${logName}.lock`, old, old);
                super.refreshLock();
                observed.push(other.lockIsStale());
            }
        }
        const log = new SlowLog(logName);

        await log.addOwned([{ prefix: 'aa', entry: 'e1', value: 'v1' }]);
        expect(observed.length).toBeGreaterThan(0);
        expect(observed).not.toContain(true);

        observed.length = 0;
        await log.clearOwned({ fingerprint: 'f', complete: false });
        expect(observed.length).toBeGreaterThan(0);
        expect(observed).not.toContain(true);
    });

    it('keeps the file readable only by its owner', async () => {
        const log = new OwnedLog(logName);
        await log.addOwned([{ prefix: 'aa', entry: 'e1', value: 'v1' }]);
        expect(fs.statSync(logName).mode & 0o777).toBe(0o600);
    });
});
