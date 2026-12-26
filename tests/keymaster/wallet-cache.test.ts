import { jest } from '@jest/globals';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import MemoryClient from '@didcid/ipfs/memory';

import WalletCache from '../../packages/keymaster/src/db/cache.ts';
import type { StoredWallet, WalletBase } from '../../packages/keymaster/src/types.ts';

const wallet = { version: 2, seed: {}, counter: 0, current: 'Alice', ids: {} } as StoredWallet;
const other = { version: 2, seed: {}, counter: 1, current: 'Bob', ids: {} } as StoredWallet;

function baseWallet(stored: StoredWallet | null = null) {
    return {
        saveWallet: jest.fn<any>().mockResolvedValue(true),
        loadWallet: jest.fn<any>().mockResolvedValue(stored),
    } as unknown as WalletBase;
}

describe('WalletCache', () => {
    it('reads through to the base wallet only once', async () => {
        const base = baseWallet(wallet);
        const cache = new WalletCache(base);

        await expect(cache.loadWallet()).resolves.toEqual(wallet);
        await expect(cache.loadWallet()).resolves.toEqual(wallet);

        expect(base.loadWallet).toHaveBeenCalledTimes(1);
    });

    it('keeps asking the base wallet while it has nothing to cache', async () => {
        const base = baseWallet(null);
        const cache = new WalletCache(base);

        await expect(cache.loadWallet()).resolves.toBeNull();
        await expect(cache.loadWallet()).resolves.toBeNull();

        // A null result is not cached, so each call re-reads.
        expect(base.loadWallet).toHaveBeenCalledTimes(2);
    });

    it('writes through and serves the saved wallet from cache', async () => {
        const base = baseWallet(wallet);
        const cache = new WalletCache(base);

        await expect(cache.saveWallet(other)).resolves.toBe(true);
        expect(base.saveWallet).toHaveBeenCalledWith(other, false);

        // The save populated the cache, so no read reaches the base wallet.
        await expect(cache.loadWallet()).resolves.toEqual(other);
        expect(base.loadWallet).not.toHaveBeenCalled();
    });

    it('passes the overwrite flag through', async () => {
        const base = baseWallet();
        const cache = new WalletCache(base);

        await cache.saveWallet(wallet, true);

        expect(base.saveWallet).toHaveBeenCalledWith(wallet, true);
    });

    it('reports a base-wallet save failure', async () => {
        const base = {
            saveWallet: jest.fn<any>().mockResolvedValue(false),
            loadWallet: jest.fn<any>().mockResolvedValue(null),
        } as unknown as WalletBase;
        const cache = new WalletCache(base);

        await expect(cache.saveWallet(wallet)).resolves.toBe(false);
    });

    it('keeps the old wallet when the base wallet refuses the save', async () => {
        const base = baseWallet(wallet);
        (base.saveWallet as any).mockResolvedValue(false);
        const cache = new WalletCache(base);

        await cache.loadWallet();
        await expect(cache.saveWallet(other)).resolves.toBe(false);

        await expect(cache.loadWallet()).resolves.toEqual(wallet);
    });

    it('keeps the old wallet when the base wallet save throws', async () => {
        const base = baseWallet(wallet);
        (base.saveWallet as any).mockRejectedValue(new Error('disk full'));
        const cache = new WalletCache(base);

        await cache.loadWallet();
        await expect(cache.saveWallet(other, true)).rejects.toThrow('disk full');

        await expect(cache.loadWallet()).resolves.toEqual(wallet);
    });

    it('leaves the cached wallet unchanged when updateWallet fails to save', async () => {
        const stored = structuredClone(wallet);
        const base = baseWallet(stored);
        (base.saveWallet as any).mockRejectedValue(new Error('disk full'));
        const cache = new WalletCache(base);

        await expect(cache.updateWallet((w: any) => { w.counter = 99; })).rejects.toThrow('disk full');

        const cached = await cache.loadWallet();
        expect(cached).toBe(stored);
        expect(cached).toEqual(wallet);
    });

    it('leaves the cached wallet unchanged when the mutator throws', async () => {
        const stored = structuredClone(wallet);
        const cache = new WalletCache(baseWallet(stored));

        await expect(cache.updateWallet((w: any) => {
            w.counter = 99;
            throw new Error('mutator failed');
        })).rejects.toThrow('mutator failed');

        await expect(cache.loadWallet()).resolves.toEqual(wallet);
    });

    it('caches the wallet updateWallet saved', async () => {
        const base = baseWallet(structuredClone(wallet));
        const cache = new WalletCache(base);

        await cache.updateWallet((w: any) => { w.counter = 5; });

        await expect(cache.loadWallet()).resolves.toEqual({ ...wallet, counter: 5 });
        expect(base.saveWallet).toHaveBeenCalledWith({ ...wallet, counter: 5 }, true);
    });
});

describe('WalletCache under Keymaster', () => {
    let ipfs: MemoryClient;

    beforeAll(async () => {
        ipfs = new MemoryClient();
        await ipfs.start();
    });

    afterAll(async () => {
        await ipfs.stop();
    });

    it('leaves the cache holding the old wallet when a mutation fails to save', async () => {
        const gatekeeper = new Gatekeeper({ db: new DbJsonMemory('test'), ipfs, registries: ['local', 'hyperswarm'] });
        const store = new WalletJsonMemory();
        const cache = new WalletCache(store);
        const cipher = new CipherNode();
        const keymaster = new Keymaster({ gatekeeper, wallet: cache, cipher, passphrase: 'passphrase' });

        await keymaster.loadOrCreateWallet();
        const before = JSON.stringify(await cache.loadWallet());

        const save = jest.spyOn(store, 'saveWallet').mockRejectedValue(new Error('disk full'));
        await expect(keymaster.addAlias('friend', 'did:cid:friend')).rejects.toThrow('disk full');
        save.mockRestore();

        expect(JSON.stringify(await cache.loadWallet())).toBe(before);

        // Another Keymaster on the same cache reads the wallet as it was.
        const reader = new Keymaster({ gatekeeper, wallet: cache, cipher, passphrase: 'passphrase' });
        await expect(reader.getAlias('friend')).resolves.toBeNull();
    });
});
