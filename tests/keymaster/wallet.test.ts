import { jest } from '@jest/globals';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import { WalletEncFile, WalletFile } from '@didcid/keymaster/types';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import { ExpectedExceptionError, WalletNotFoundError } from '@didcid/common/errors';
import MemoryClient from '@didcid/ipfs/memory';
import { DidCidDocument } from "@didcid/gatekeeper/types";
import { TestHelper } from './helper.ts';


let ipfs: MemoryClient;
let gatekeeper: Gatekeeper;
let wallet: WalletJsonMemory;
let cipher: CipherNode;
let keymaster: Keymaster;
let helper: TestHelper;
const PASSPHRASE = 'passphrase';

// These mocks were generated with PBKDF2_ITERATIONS=1 for fast tests
// Regenerate with: PBKDF2_ITERATIONS=1 npm test -- --testPathPattern="generate-mocks"
const MOCK_WALLET_V1: WalletFile = {
    "version": 1,
    "seed": {
        "mnemonicEnc": {
            "salt": "hWNH3lTQAJ5zsfyZO7zKUg==",
            "iv": "CVivp2Eh7L3UwDtY",
            "data": "aFU0bf/yu9hftHYf4cDSt/M+52ZhePLgRyDkR6BihnYj268CvuKCHFCVuUK+SNFGPKFFwHsYpE9Rwk5PyGuJXU2LtoXwtgs8UbFA6Yvp9e0D5L/lJcc="
        },
    },
    "counter": 0,
    "ids": {}
};

const MOCK_WALLET_V1_ENCRYPTED: WalletEncFile = {
    "version": 1,
    "seed": {
        "mnemonicEnc": {
            "salt": "hWNH3lTQAJ5zsfyZO7zKUg==",
            "iv": "CVivp2Eh7L3UwDtY",
            "data": "aFU0bf/yu9hftHYf4cDSt/M+52ZhePLgRyDkR6BihnYj268CvuKCHFCVuUK+SNFGPKFFwHsYpE9Rwk5PyGuJXU2LtoXwtgs8UbFA6Yvp9e0D5L/lJcc="
        }
    },
    "enc": "SUW0qL1l8hF3MiK-M5Yc_LnTvzYM4WqojHnirgsmXj9HyG7sKRrjDwOYExla4UWDdb9EeSwiXSsWMqHoGEs"
}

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
    const db = new DbJsonMemory('test');
    gatekeeper = new Gatekeeper({ db, ipfs, registries: ['local', 'hyperswarm', 'BTC:signet'] });
    wallet = new WalletJsonMemory();
    cipher = new CipherNode();
    keymaster = new Keymaster({ gatekeeper, wallet, cipher, passphrase: PASSPHRASE });
    helper = new TestHelper(keymaster);
});

describe('loadWallet', () => {
    it('should create a wallet on first provision', async () => {
        const wallet = await keymaster.loadOrCreateWallet();

        expect(wallet).toEqual(
            expect.objectContaining({
                version: 2,
                counter: 0,
                seed: expect.objectContaining({
                    mnemonicEnc: {
                        salt: expect.any(String),
                        iv: expect.any(String),
                        data: expect.any(String),
                    },
                }),
                ids: {}
            })
        );
    });

    it('should return the same wallet on second load', async () => {
        const wallet1 = await keymaster.loadOrCreateWallet();
        const wallet2 = await keymaster.loadWallet();

        expect(wallet2).toStrictEqual(wallet1);
    });

    it('should return null when loading non-existing wallet', async () => {
        const check_wallet = await wallet.loadWallet();
        expect(check_wallet).toBe(null);
    });

    it('should throw exception saving an unsupported wallet version', async () => {
        const mockWallet = { version: 0, seed: { mnemonic: "test" } };

        try {
            await keymaster.saveWallet(mockWallet as any);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Keymaster: Unsupported wallet version.');
        }
    });

    it('should load a v1 encrypted wallet', async () => {
        await wallet.saveWallet(MOCK_WALLET_V1_ENCRYPTED);
        const res = await keymaster.loadWallet();
        expect(res).toEqual(
            expect.objectContaining({
                version: 2,
                counter: 0,
                seed: expect.objectContaining({
                    mnemonicEnc: expect.any(Object)
                })
            })
        );
    });

    it('should load a v1 encrypted wallet from cache', async () => {
        await wallet.saveWallet(MOCK_WALLET_V1_ENCRYPTED);
        // prime cache
        await keymaster.loadWallet();
        // load from cache
        const res = await keymaster.loadWallet();
        expect(res).toEqual(
            expect.objectContaining({
                version: 2,
                counter: 0,
                seed: expect.objectContaining({
                    mnemonicEnc: expect.any(Object)
                })
            })
        );
    });

    it('should upgrade legacy wallet names into aliases', async () => {
        const legacyWallet = {
            ...structuredClone(MOCK_WALLET_V1),
            names: {
                bob: 'did:cid:bagaaieraexample',
            },
        };

        await wallet.saveWallet(legacyWallet as any);
        const loaded = await keymaster.loadWallet();

        expect(loaded.version).toBe(2);
        expect((loaded as any).names).toBeUndefined();
        expect(loaded.aliases).toStrictEqual({
            bob: 'did:cid:bagaaieraexample',
        });
    });

    it('should throw on unsupported wallet version', async () => {
        let clone = structuredClone(MOCK_WALLET_V1_ENCRYPTED);
        delete clone.seed.mnemonicEnc;
        await wallet.saveWallet(clone);

        try {
            await keymaster.loadWallet();
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Keymaster: Unsupported wallet version.');
        }
    });
});

describe('saveWallet', () => {
    it('test saving directly on the unencrypted wallet', async () => {
        const ok = await wallet.saveWallet(MOCK_WALLET_V1);
        expect(ok).toBe(true);
    });

    it('test saving directly on the wallet', async () => {
        const ok = await wallet.saveWallet(MOCK_WALLET_V1);

        expect(ok).toBe(true);
    });

    it('should save a wallet', async () => {
        const ok = await keymaster.saveWallet(MOCK_WALLET_V1);
        const wallet = await keymaster.loadWallet();

        expect(ok).toBe(true);
        expect(wallet).toStrictEqual(MOCK_WALLET_V1);
    });

    it('should ignore overwrite flag if unnecessary', async () => {
        const ok = await keymaster.saveWallet(MOCK_WALLET_V1, false);
        const wallet = await keymaster.loadWallet();

        expect(ok).toBe(true);
        expect(wallet).toStrictEqual(MOCK_WALLET_V1);
    });

    it('should overwrite an existing wallet', async () => {
        const mockWallet = MOCK_WALLET_V1;
        mockWallet.counter = 1;

        await keymaster.saveWallet(MOCK_WALLET_V1);
        const ok = await keymaster.saveWallet(mockWallet);
        const wallet = await keymaster.loadWallet();

        expect(ok).toBe(true);
        expect(wallet).toStrictEqual(mockWallet);
    });

    it('should not overwrite an existing wallet if specified', async () => {
        const mockWallet = MOCK_WALLET_V1;
        mockWallet.counter = 1;

        await keymaster.saveWallet(MOCK_WALLET_V1);
        const ok = await keymaster.saveWallet(mockWallet, false);
        const wallet = await keymaster.loadWallet();

        expect(ok).toBe(false);
        expect(wallet).toStrictEqual(MOCK_WALLET_V1);
    });

    it('should overwrite an existing wallet in a loop', async () => {
        for (let i = 0; i < 10; i++) {
            const mockWallet = MOCK_WALLET_V1;
            mockWallet.counter = i + 1;

            const ok = await keymaster.saveWallet(mockWallet);
            const wallet = await keymaster.loadWallet();

            expect(ok).toBe(true);
            expect(wallet).toStrictEqual(mockWallet);
        }
    });

    it('should not overwrite an existing wallet if specified', async () => {
        const mockWallet = MOCK_WALLET_V1;
        mockWallet.counter = 2;

        await keymaster.saveWallet(MOCK_WALLET_V1);
        const ok = await keymaster.saveWallet(mockWallet, false);
        const walletData = await keymaster.loadWallet();

        expect(ok).toBe(false);
        expect(walletData).toStrictEqual(MOCK_WALLET_V1);
    });

    it('wallet should return unencrypted wallet', async () => {
        const keymaster = new Keymaster({ gatekeeper, wallet, cipher, passphrase: PASSPHRASE });
        await keymaster.loadOrCreateWallet();
        const testWallet = await keymaster.loadWallet();
        const expectedWallet = await keymaster.loadWallet();

        expect(testWallet).toStrictEqual(expectedWallet);
    });

    it('should save augmented wallet', async () => {
        await keymaster.loadOrCreateWallet();
        await keymaster.createId('Bob');
        const wallet = await keymaster.loadWallet();

        wallet.ids['Bob'].icon = 'smiley';
        wallet.metadata = { foo: 'bar' };
        await keymaster.saveWallet(wallet, true);

        const wallet2 = await keymaster.loadWallet();

        expect(wallet).toStrictEqual(wallet2);
    });

    it('should encrypt an unencrypted v1 wallet contents', async () => {
        const ok = await keymaster.saveWallet(MOCK_WALLET_V1);
        expect(ok).toBe(true);

        // Stored as version 3: its owned lists are in the owned store.
        const res = await wallet.loadWallet();
        expect(res).toEqual(
            expect.objectContaining({
                version: 3,
                enc: expect.any(String),
                seed: expect.objectContaining({
                    mnemonicEnc: expect.any(Object),
                }),
            })
        );
    });

    it('should save a v1 encrypted wallet', async () => {
        const ok = await keymaster.saveWallet(MOCK_WALLET_V1_ENCRYPTED, true);
        expect(ok).toBe(true);
    });

    // Regression for #733: restoring the unencrypted WalletFile form (as the
    // MCP surface hands out from create/show) into an instance whose HD-key
    // cache was already warmed by a *different* wallet used to encrypt the
    // restored metadata under the wrong key, bricking the stored wallet while
    // saveWallet still returned true.
    it('should not corrupt when restoring a different wallet into a warm instance', async () => {
        // Warm instance A's HD-key cache with wallet A.
        await keymaster.loadOrCreateWallet();
        await keymaster.createId('Alice');
        await keymaster.loadWallet();

        // Build an independent wallet B and take its decrypted WalletFile form.
        const walletBStore = new WalletJsonMemory();
        const keymasterB = new Keymaster({ gatekeeper, wallet: walletBStore, cipher, passphrase: PASSPHRASE });
        await keymasterB.loadOrCreateWallet();
        await keymasterB.createId('Bob');
        const walletB = await keymasterB.loadWallet();
        expect('enc' in walletB).toBe(false);

        // Restore B into the warmed instance A.
        const ok = await keymaster.saveWallet(walletB, true);
        expect(ok).toBe(true);

        // A fresh instance over the same storage must read B back intact,
        // not throw or surface wallet A's contents.
        const fresh = new Keymaster({ gatekeeper, wallet, cipher, passphrase: PASSPHRASE });
        await fresh.loadOrCreateWallet();
        const restored = await fresh.loadWallet();
        expect(restored.ids['Bob']).toBeDefined();
        expect(restored.ids['Alice']).toBeUndefined();
        expect(restored).toStrictEqual(walletB);
    });

    it('should throw on incorrect passphrase', async () => {
        const wallet = new WalletJsonMemory();
        const keymaster = new Keymaster({ gatekeeper, wallet, cipher, passphrase: 'incorrect' });
        await keymaster.loadOrCreateWallet();

        try {
            await keymaster.saveWallet(MOCK_WALLET_V1_ENCRYPTED, true);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Keymaster: Incorrect passphrase.');
        }
    });

    it('should not mask non-passphrase errors as incorrect passphrase', async () => {
        const corruptWallet: WalletEncFile = {
            version: 1,
            seed: {
                mnemonicEnc: { salt: 'ok', iv: 'ok' } as any, // missing 'data' property
            },
            enc: 'dummy',
        };

        const wallet = new WalletJsonMemory();
        const keymaster = new Keymaster({ gatekeeper, wallet, cipher, passphrase: PASSPHRASE });
        await keymaster.loadOrCreateWallet();

        try {
            await keymaster.saveWallet(corruptWallet, true);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).not.toBe('Keymaster: Incorrect passphrase.');
        }
    });
});

describe('decryptMnemonic', () => {
    beforeEach(async () => {
        await keymaster.loadOrCreateWallet();
    });

    it('should return 12 words', async () => {
        await keymaster.loadWallet();
        const mnemonic = await keymaster.decryptMnemonic();

        // Split the mnemonic into words
        const words = mnemonic.split(' ');
        expect(words.length).toBe(12);
    });
});

describe('changePassphrase', () => {
    beforeEach(async () => {
        await keymaster.loadOrCreateWallet();
    });

    it('waits for a wallet mutation in flight, which keeps its result', async () => {
        await keymaster.loadOrCreateWallet();
        await keymaster.createId('Alice');
        const before = (await keymaster.loadWallet()).ids.Alice.index;
        const update = keymaster.updateDID.bind(keymaster);
        let change: Promise<boolean> | undefined;
        keymaster.updateDID = async (...args: Parameters<typeof update>) => {
            change = keymaster.changePassphrase('rotated');
            await new Promise(resolve => setTimeout(resolve, 20));
            return update(...args);
        };

        await expect(keymaster.rotateKeys()).resolves.toBe(true);
        await expect(change).resolves.toBe(true);

        const fresh = new Keymaster({ gatekeeper, wallet, cipher, passphrase: 'rotated' });
        expect((await fresh.loadWallet()).ids.Alice.index).toBe(before + 1);
    });

    it('encrypts a wallet replaced during the change under the new passphrase', async () => {
        const change = keymaster.changePassphrase('rotated');
        const replaced = keymaster.newWallet(undefined, true);
        await Promise.all([change, replaced]);

        const fresh = new Keymaster({ gatekeeper, wallet, cipher, passphrase: 'rotated' });
        expect(await fresh.decryptMnemonic()).toBe(await keymaster.decryptMnemonic());
        expect((await fresh.loadWallet()).ids).toEqual({});
    });

    it('encrypts a wallet recovered during the change under the new passphrase', async () => {
        await keymaster.createId('Alice');
        const backup = await keymaster.backupWallet();
        await keymaster.createId('Bob');

        // Rotate once recovery has read the backup, and keep the save pending long
        // enough for recovery to reach the passphrase while it is still the old one.
        const resolveAsset = keymaster.resolveAsset.bind(keymaster);
        const save = wallet.saveWallet.bind(wallet);
        let change: Promise<boolean> | undefined;
        keymaster.resolveAsset = async (...args: Parameters<typeof resolveAsset>) => {
            const asset = await resolveAsset(...args);
            wallet.saveWallet = async (...saved: Parameters<typeof save>) => {
                await new Promise(resolve => setTimeout(resolve, 100));
                return save(...saved);
            };
            change = keymaster.changePassphrase('rotated');
            return asset;
        };

        await keymaster.recoverWallet(backup);
        await change;

        const fresh = new Keymaster({ gatekeeper, wallet, cipher, passphrase: 'rotated' });
        expect(await fresh.decryptMnemonic()).toBe(await keymaster.decryptMnemonic());
        expect(Object.keys((await fresh.loadWallet()).ids)).toEqual(['Alice']);
    });

    it('changes nothing when the new passphrase cannot be saved', async () => {
        await keymaster.loadOrCreateWallet();
        await keymaster.createId('Alice');
        const save = wallet.saveWallet.bind(wallet);
        wallet.saveWallet = async () => { throw new Error('disk full'); };

        await expect(keymaster.changePassphrase('rotated')).rejects.toThrow('disk full');
        wallet.saveWallet = save;

        await keymaster.createId('Bob');
        const fresh = new Keymaster({ gatekeeper, wallet, cipher, passphrase: PASSPHRASE });
        expect(Object.keys((await fresh.loadWallet()).ids)).toEqual(['Alice', 'Bob']);
    });

    it('should re-encrypt wallet with new passphrase', async () => {
        const did = await keymaster.createId('Bob');
        const mnemonicBefore = await keymaster.decryptMnemonic();

        const ok = await keymaster.changePassphrase('new-passphrase');
        expect(ok).toBe(true);

        // Wallet still works with the instance (passphrase updated in memory)
        const walletAfter = await keymaster.loadWallet();
        expect(walletAfter.ids['Bob'].did).toBe(did);

        // Mnemonic is unchanged
        const mnemonicAfter = await keymaster.decryptMnemonic();
        expect(mnemonicAfter).toBe(mnemonicBefore);
    });

    // Regression for #1052: rotation stamped the re-encrypted seed's identity
    // onto whichever HD key the cache already held. When that key belonged to
    // another wallet the pair passed the staleness check, and the rotated
    // wallet was written under a key its own seed does not derive.
    it('should not rotate onto the key left by a refused save', async () => {
        await keymaster.createId('Alice');

        // A refused save still derives the key of the wallet it was asked to
        // store, leaving the instance warm for a wallet it never kept.
        const otherStore = new WalletJsonMemory();
        const other = new Keymaster({ gatekeeper, wallet: otherStore, cipher, passphrase: PASSPHRASE });
        const otherWallet = await other.loadOrCreateWallet();

        expect(await keymaster.saveWallet(otherWallet, false)).toBe(false);
        expect(await keymaster.changePassphrase('rotated')).toBe(true);

        const reader = new Keymaster({ gatekeeper, wallet, cipher, passphrase: 'rotated' });
        const reread = await reader.loadWallet();

        expect(reread.ids!['Alice']).toBeDefined();
    });

    it('should load with new passphrase after change', async () => {
        await keymaster.createId('Bob');
        await keymaster.changePassphrase('new-passphrase');

        // Create a fresh keymaster with the new passphrase against the same wallet store
        const km2 = new Keymaster({ gatekeeper, wallet, cipher, passphrase: 'new-passphrase' });
        await km2.loadOrCreateWallet();
        const loaded = await km2.loadWallet();
        expect(loaded.ids).toHaveProperty('Bob');
    });

    it('should fail to load with old passphrase after change', async () => {
        await keymaster.createId('Bob');
        await keymaster.changePassphrase('new-passphrase');

        const km2 = new Keymaster({ gatekeeper, wallet, cipher, passphrase: PASSPHRASE });
        try {
            await km2.loadWallet();
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Keymaster: Incorrect passphrase.');
        }
    });

    it('should throw on empty passphrase', async () => {
        await keymaster.loadWallet();
        try {
            await keymaster.changePassphrase('');
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error).not.toBeInstanceOf(ExpectedExceptionError);
        }
    });
});

describe('exportEncryptedWallet', () => {
    beforeEach(async () => {
        await keymaster.loadOrCreateWallet();
    });

    it('should export the wallet in encrypted form', async () => {
        const res = await keymaster.exportEncryptedWallet();
        expect(res).toEqual(
            expect.objectContaining({
                version: 2,
                seed: expect.objectContaining({
                    mnemonicEnc: expect.any(Object)
                }),
                enc: expect.any(String)
            })
        );
    });
});

describe('updateSeedBank', () => {
    beforeEach(async () => {
        await keymaster.loadOrCreateWallet();
    });

    it('should throw error on missing DID', async () => {
        const doc: DidCidDocument = {};

        try {
            await keymaster.updateSeedBank(doc);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: seed bank missing DID');
        }
    });
});

describe('newWallet', () => {
    it('should overwrite an existing wallet when allowed', async () => {
        const wallet1 = await keymaster.loadOrCreateWallet();
        await keymaster.newWallet(undefined, true);
        const wallet2 = await keymaster.loadWallet();

        expect(wallet1.seed!.mnemonicEnc !== wallet2.seed!.mnemonicEnc).toBe(true);
    });

    it('should not overwrite an existing wallet by default', async () => {
        await keymaster.loadOrCreateWallet();

        try {
            await keymaster.newWallet();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Keymaster: save wallet failed');
        }
    });

    it('should create a wallet from a mnemonic', async () => {
        const mnemonic1 = cipher.generateMnemonic();
        await keymaster.newWallet(mnemonic1);
        const mnemonic2 = await keymaster.decryptMnemonic();

        expect(mnemonic1 === mnemonic2).toBe(true);
    });

    it('should throw exception on invalid mnemonic', async () => {
        try {
            // @ts-expect-error Testing invalid usage, incorrect argument
            await keymaster.newWallet([]);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: mnemonic');
        }
    });

    // Regression for #1052: newWallet set the HD-key cache before the
    // passphrase encryption it awaits and the cache's identity after, so any
    // encryption running in between paired one wallet's identity with another
    // wallet's key. That pair passes the staleness check, so the wallet was
    // encrypted under a key its own seed does not derive and no later read
    // could open it.
    it('should not encrypt another wallet under a wallet being created', async () => {
        await keymaster.loadOrCreateWallet();
        await keymaster.createId('Alice');
        const original = await keymaster.loadWallet();

        // Deliberately not awaited: the export below runs while the second
        // wallet's passphrase encryption is still in flight.
        const pending = keymaster.newWallet(undefined, true);
        const exported = await keymaster.exportEncryptedWallet();
        await pending;

        expect(exported.seed.mnemonicEnc).toStrictEqual(original.seed!.mnemonicEnc);

        // The export carries Alice's seed, so it must open under the key that
        // seed derives, not the key of the wallet created alongside it.
        const store = new WalletJsonMemory();
        await store.saveWallet(exported, true);
        const reader = new Keymaster({ gatekeeper, wallet: store, cipher, passphrase: PASSPHRASE });
        const reread = await reader.loadWallet();

        expect(reread.ids!['Alice']).toBeDefined();
    });

    // The SLIP-0010 keys derive from the BIP39 seed cached beside the HD key.
    // A caller that awaits the cache and then reads the shared field can be
    // handed the seed of whatever wallet arrived in between, and would sign or
    // decrypt under a key its own document never advertised (#1052 again).
    //
    // The window is the caller's own await, one microtask wide, so racing two
    // operations from outside passes whether or not the bug is present. The
    // interleaving is placed exactly where it can bite instead.
    it('should not derive a key from a wallet that lands after the cache lookup', async () => {
        await keymaster.loadOrCreateWallet();
        await keymaster.createId('Alice');
        const alice = await keymaster.fetchDidCommKeyPair('Alice');

        const instance = keymaster as any;
        const foreign = cipher.generateMnemonic();
        const original = instance.getKeysFromCacheOrMnemonic.bind(instance);

        instance.getKeysFromCacheOrMnemonic = async (wallet: any) => {
            const entry = await original(wallet);
            // Another wallet replaces the cache after the lookup resolved and
            // before its caller reads a seed out of it.
            instance._hdkeyCache = {
                hdkey: cipher.generateHDKey(foreign),
                seed: cipher.mnemonicToSeed(foreign),
                id: 'someone-elses-wallet',
            };
            return entry;
        };

        const derived = await instance.fetchDidCommKeyPair('Alice');
        instance.getKeysFromCacheOrMnemonic = original;

        expect(derived.publicJwk.x).toBe(alice.publicJwk.x);
    });
});

describe('resolveSeedBank', () => {
    beforeEach(async () => {
        await keymaster.loadOrCreateWallet();
    });

    it('should create a deterministic seed bank ID', async () => {
        const bank1 = await keymaster.resolveSeedBank();
        const bank2 = await keymaster.resolveSeedBank();

        // Update the retrieved timestamp to match any value
        bank1.didResolutionMetadata!.retrieved = expect.any(String);

        expect(bank1).toStrictEqual(bank2);
    });
});

describe('backupWallet', () => {
    beforeEach(async () => {
        await keymaster.loadOrCreateWallet();
    });

    it('should return a valid DID', async () => {
        await keymaster.createId('Bob');
        const did = await keymaster.backupWallet();
        const doc = await keymaster.resolveDID(did);

        expect(did === doc.didDocument!.id).toBe(true);
    });

    it('should store backup in seed bank', async () => {
        await keymaster.createId('Bob');
        const did = await keymaster.backupWallet();
        const bank = await keymaster.resolveSeedBank();

        expect(did === (bank.didDocumentData! as { wallet: string }).wallet).toBe(true);
    });
});

describe('recoverWallet', () => {
    beforeEach(async () => {
        await keymaster.loadOrCreateWallet();
    });

    it('should recover wallet from seed bank', async () => {
        await keymaster.createId('Bob');
        const wallet = await keymaster.loadWallet();
        const mnemonic = await keymaster.decryptMnemonic();
        await keymaster.backupWallet();

        // Recover wallet from mnemonic
        await keymaster.newWallet(mnemonic, true);
        const recovered = await keymaster.recoverWallet();

        expect(recovered).toEqual(
            expect.objectContaining({
                counter: wallet.counter,
                version: wallet.version,
                seed: {
                    mnemonicEnc: expect.any(Object),
                },
                current: wallet.current,
                ids: wallet.ids
            })
        );
    });

    it('should recover over existing wallet', async () => {
        await keymaster.createId('Bob');
        await keymaster.loadWallet();
        await keymaster.backupWallet();
        await keymaster.createId('Alice');

        // Recover over existing wallet
        const recovered = await keymaster.recoverWallet();

        expect(recovered).toEqual(
            expect.objectContaining({
                version: 2,
                counter: 1,
                current: "Bob",
                seed: expect.objectContaining({
                    mnemonicEnc: expect.any(Object),
                }),
                ids: expect.objectContaining({
                    Bob: expect.objectContaining({
                        account: 0,
                        did: expect.any(String),
                        index: 0
                    }),
                })
            })
        );
    });

    it('should recover augmented wallet from seed bank', async () => {
        await keymaster.createId('Bob');
        const wallet = await keymaster.loadWallet();
        const mnemonic = await keymaster.decryptMnemonic();

        wallet.ids['Bob'].icon = 'smiley';
        wallet.metadata = { foo: 'bar' };
        await keymaster.saveWallet(wallet, true);
        await keymaster.backupWallet();

        // Recover wallet from mnemonic
        await keymaster.newWallet(mnemonic, true);
        const recovered = await keymaster.recoverWallet();

        expect(recovered).toEqual(
            expect.objectContaining({
                counter: wallet.counter,
                version: wallet.version,
                seed: {
                    mnemonicEnc: expect.any(Object),
                },
                current: wallet.current,
                ids: wallet.ids
            })
        );
    });

    it('should recover wallet from backup DID', async () => {
        await keymaster.createId('Bob');
        const wallet = await keymaster.loadWallet();
        const mnemonic = await keymaster.decryptMnemonic();
        const did = await keymaster.backupWallet();

        // Recover wallet from mnemonic and recovery DID
        await keymaster.newWallet(mnemonic, true);
        const recovered = await keymaster.recoverWallet(did);

        expect(recovered).toEqual(
            expect.objectContaining({
                counter: wallet.counter,
                version: wallet.version,
                seed: {
                    mnemonicEnc: expect.any(Object),
                },
                current: wallet.current,
                ids: wallet.ids
            })
        );
    });

    it('throws when the wallet was not backed up', async () => {
        await keymaster.createId('Bob');
        const mnemonic = await keymaster.decryptMnemonic();

        await keymaster.newWallet(mnemonic, true);

        await expect(keymaster.recoverWallet()).rejects.toThrow('Invalid parameter: no wallet backup found');
        expect((await keymaster.loadWallet()).ids).toStrictEqual({});
    });

    it('throws when the DID is not a wallet backup', async () => {
        const agentDID = await keymaster.createId('Bob');
        const mnemonic = await keymaster.decryptMnemonic();

        await keymaster.newWallet(mnemonic, true);

        await expect(keymaster.recoverWallet(agentDID)).rejects.toThrow('Invalid parameter: not a wallet backup');
    });

    it('throws when the backup was made with another recovery phrase', async () => {
        await keymaster.createId('Bob');
        const did = await keymaster.backupWallet();

        await keymaster.newWallet(undefined, true);

        await expect(keymaster.recoverWallet(did)).rejects.toThrow('Invalid parameter: wallet backup cannot be decrypted');
    });

    it('finds a key rotated after the backup was made', async () => {
        const did = await keymaster.createId('Bob', { registry: 'local' });
        const mnemonic = await keymaster.decryptMnemonic();
        await keymaster.backupWallet();
        await keymaster.rotateKeys();
        await keymaster.rotateKeys();

        await keymaster.newWallet(mnemonic, true);
        const recovered = await keymaster.recoverWallet();

        expect(recovered.ids['Bob'].index).toBe(2);
        expect((await keymaster.checkDID(did)).issues).toStrictEqual([]);
        const signed = await keymaster.addProof({ hello: 'world' });
        expect(await keymaster.verifyProof(signed)).toBe(true);
        expect(await keymaster.rotateKeys()).toBe(true);
        expect((await keymaster.loadWallet()).ids['Bob'].index).toBe(3);
    });

    it('signs with a rotated key in a wallet restored without catching up its index', async () => {
        await keymaster.createId('Bob', { registry: 'local' });
        const before = await keymaster.loadWallet();
        await keymaster.rotateKeys();
        await keymaster.saveWallet(before, true);

        const signed = await keymaster.addProof({ hello: 'world' });
        expect(await keymaster.verifyProof(signed)).toBe(true);
    });

    it('decrypts with a rotated key in a wallet restored without catching up its index', async () => {
        const did = await keymaster.createId('Bob', { registry: 'local' });
        const before = await keymaster.loadWallet();
        await keymaster.rotateKeys();
        await keymaster.saveWallet(before, true);

        const message = await keymaster.encryptMessage('hello', did, { registry: 'local' });
        expect(await keymaster.decryptMessage(message)).toBe('hello');
    });

    it('refuses to rotate when the wallet cannot derive the current key', async () => {
        await keymaster.createId('Bob', { registry: 'local' });
        const wallet = await keymaster.loadWallet();
        wallet.ids['Bob'].account = 7;
        await keymaster.saveWallet(wallet, true);

        await expect(keymaster.rotateKeys()).rejects.toThrow('Cannot rotate keys: the wallet cannot derive the current key');
    });

    it('reports an identity whose current key the wallet cannot derive', async () => {
        const did = await keymaster.createId('Bob');
        const wallet = await keymaster.loadWallet();
        wallet.ids['Bob'].account = 7;
        await keymaster.saveWallet(wallet, true);

        const check = await keymaster.checkDID(did);
        expect(check.issues.map(issue => issue.code)).toStrictEqual(['operation-key-unavailable']);
        expect(check.canRepair).toBe(false);
        expect(check.reason).toBe('The wallet cannot sign with the current operation key.');
    });
});

describe('checkWallet', () => {
    beforeEach(async () => {
        await keymaster.loadOrCreateWallet();
    });

    it('should report no problems with empty wallet', async () => {
        const { checked, unresolved, deleted } = await keymaster.checkWallet();

        expect(checked).toBe(0);
        expect(unresolved).toBe(0);
        expect(deleted).toBe(0);
    });

    it('should report no problems with wallet with only one ID', async () => {
        await keymaster.createId('Alice');

        const { checked, unresolved, deleted } = await keymaster.checkWallet();

        expect(checked).toBe(1);
        expect(unresolved).toBe(0);
        expect(deleted).toBe(0);
    });

    it('should detect revoked ID', async () => {
        const agentDID = await keymaster.createId('Alice');
        await keymaster.revokeDID(agentDID);

        const { checked, unresolved, deleted } = await keymaster.checkWallet();

        expect(checked).toBe(1);
        expect(unresolved).toBe(0);
        expect(deleted).toBe(1);
    });

    it('should count removed DIDs as unresolved', async () => {
        const agentDID = await keymaster.createId('Alice');
        const schemaDID = await keymaster.createSchema();
        await keymaster.addAlias('schema', schemaDID);
        await gatekeeper.removeDIDs([agentDID, schemaDID]);

        const { checked, unresolved, deleted } = await keymaster.checkWallet();

        expect(checked).toBe(3);
        expect(unresolved).toBe(3);
        expect(deleted).toBe(0);
    });

    it('should count unknown DIDs as unresolved', async () => {
        await keymaster.createId('Alice');
        await keymaster.addToOwned('did:cid:mock1');
        await keymaster.addToHeld('did:cid:mock2');

        const { checked, unresolved, deleted } = await keymaster.checkWallet();

        expect(checked).toBe(3);
        expect(unresolved).toBe(2);
        expect(deleted).toBe(0);
    });

    it('should count every DID as unresolved when the Gatekeeper is unreachable', async () => {
        await keymaster.createId('Alice');
        const asset = await keymaster.createAsset({ name: 'thing' });
        await keymaster.addAlias('thing', asset);

        const refused = new Error('connect ECONNREFUSED 127.0.0.1:4224');
        const create = jest.spyOn(gatekeeper, 'createDID').mockRejectedValue(refused);
        const resolve = jest.spyOn(gatekeeper, 'resolveDID').mockRejectedValue(refused);
        try {
            // The seed bank, the identity, the owned asset and the alias.
            expect(await keymaster.checkWallet()).toMatchObject({ checked: 4, unresolved: 4, deleted: 0, ownedElsewhere: 0, ownedIncomplete: [] });
        }
        finally {
            create.mockRestore();
            resolve.mockRestore();
        }
    });

    it('should still raise an error reading the wallet keys', async () => {
        await keymaster.createId('Alice');
        const keys = jest.spyOn(keymaster, 'hdKeyPair').mockRejectedValue(new Error('cannot decrypt mnemonic'));
        try {
            await expect(keymaster.checkWallet()).rejects.toThrow('cannot decrypt mnemonic');
        }
        finally {
            keys.mockRestore();
        }
    });

    it('should detect revoked credentials in wallet', async () => {
        const credentials = await helper.setupCredentials();
        await keymaster.addAlias('credential-0', credentials[0]);
        await keymaster.addAlias('credential-2', credentials[2]);
        await keymaster.revokeCredential(credentials[0]);
        await keymaster.revokeCredential(credentials[2]);

        const { checked, unresolved, deleted } = await keymaster.checkWallet();

        expect(checked).toBe(16);
        expect(unresolved).toBe(0);
        expect(deleted).toBe(4); // 2 credentials mentioned both in held and name lists
    });
});

describe('fixWallet', () => {
    beforeEach(async () => {
        await keymaster.loadOrCreateWallet();
    });

    it('should report no problems with empty wallet', async () => {
        const { idsRemoved, ownedRemoved, heldRemoved, aliasesRemoved } = await keymaster.fixWallet();

        expect(idsRemoved).toBe(0);
        expect(ownedRemoved).toBe(0);
        expect(heldRemoved).toBe(0);
        expect(aliasesRemoved).toBe(0);
    });

    it('should report no problems with wallet with only one ID', async () => {
        await keymaster.createId('Alice');
        const { idsRemoved, ownedRemoved, heldRemoved, aliasesRemoved } = await keymaster.fixWallet();

        expect(idsRemoved).toBe(0);
        expect(ownedRemoved).toBe(0);
        expect(heldRemoved).toBe(0);
        expect(aliasesRemoved).toBe(0);
    });

    it('should remove revoked ID', async () => {
        const agentDID = await keymaster.createId('Alice');
        await keymaster.revokeDID(agentDID);

        const { idsRemoved, ownedRemoved, heldRemoved, aliasesRemoved } = await keymaster.fixWallet();

        expect(idsRemoved).toBe(1);
        expect(ownedRemoved).toBe(0);
        expect(heldRemoved).toBe(0);
        expect(aliasesRemoved).toBe(0);
    });

    it('should keep DIDs the Gatekeeper does not know', async () => {
        const agentDID = await keymaster.createId('Alice');
        const schemaDID = await keymaster.createSchema();
        await keymaster.addAlias('schema', schemaDID);
        await gatekeeper.removeDIDs([agentDID, schemaDID]);

        const fix = await keymaster.fixWallet();

        expect(fix).toStrictEqual({
            idsRemoved: 0,
            ownedRemoved: 0,
            heldRemoved: 0,
            aliasesRemoved: 0,
            idsUnresolved: 1,
            ownedUnresolved: 1,
            heldUnresolved: 0,
            aliasesUnresolved: 1,
            ownedElsewhere: 0,
            ownedAdded: 0,
        });

        const after = await keymaster.loadWallet();
        expect(after.ids['Alice'].did).toBe(agentDID);
        expect(after.ids['Alice'].owned).toStrictEqual([schemaDID]);
        expect(after.aliases).toStrictEqual({ schema: schemaDID });
    });

    it('should keep unknown owned and held DIDs', async () => {
        await keymaster.createId('Alice');
        await keymaster.addToOwned('did:cid:mock1');
        await keymaster.addToHeld('did:cid:mock2');

        const fix = await keymaster.fixWallet();

        expect(fix).toMatchObject({
            idsRemoved: 0,
            ownedRemoved: 0,
            heldRemoved: 0,
            aliasesRemoved: 0,
            idsUnresolved: 0,
            ownedUnresolved: 1,
            heldUnresolved: 1,
            aliasesUnresolved: 0,
        });

        const after = await keymaster.loadWallet();
        expect(after.ids['Alice'].owned).toStrictEqual(['did:cid:mock1']);
        expect(after.ids['Alice'].held).toStrictEqual(['did:cid:mock2']);
    });

    it('should keep every entry when the Gatekeeper is unreachable', async () => {
        const bob = await keymaster.createId('Bob');
        const asset = await keymaster.createAsset({ name: 'thing' });
        await keymaster.addToHeld(asset);
        await keymaster.addAlias('thing', asset);
        const before = await keymaster.loadWallet();

        const refused = new Error('connect ECONNREFUSED 127.0.0.1:4224');
        const resolve = jest.spyOn(gatekeeper, 'resolveDID').mockRejectedValue(refused);
        const index = jest.spyOn(gatekeeper, 'listControlledAssets').mockRejectedValue(refused);
        let fix;
        try {
            fix = await keymaster.fixWallet();
        }
        finally {
            resolve.mockRestore();
            index.mockRestore();
        }

        expect(fix).toStrictEqual({
            idsRemoved: 0,
            ownedRemoved: 0,
            heldRemoved: 0,
            aliasesRemoved: 0,
            idsUnresolved: 1,
            ownedUnresolved: 1,
            heldUnresolved: 1,
            aliasesUnresolved: 1,
            ownedElsewhere: 0,
            ownedAdded: 0,
            ownedIncomplete: [bob],
        });

        const after = await keymaster.loadWallet();
        expect(after).toStrictEqual(before);
        expect(after.ids['Bob'].did).toBe(bob);
        expect(after.ids['Bob'].held).toStrictEqual([asset]);
        expect(after.aliases).toStrictEqual({ thing: asset });
    });

    it('should keep an entry whose resolution returns an error', async () => {
        await keymaster.createId('Alice');
        const asset = await keymaster.createAsset({ name: 'thing' });
        await keymaster.addAlias('thing', asset);
        const resolveDID = gatekeeper.resolveDID.bind(gatekeeper);

        const resolve = jest.spyOn(gatekeeper, 'resolveDID').mockImplementation(async (did, options) => {
            if (did === asset) {
                return { didResolutionMetadata: { error: 'internalError' } } as DidCidDocument;
            }
            return resolveDID(did, options);
        });
        let fix;
        try {
            fix = await keymaster.fixWallet();
        }
        finally {
            resolve.mockRestore();
        }

        expect(fix).toMatchObject({ ownedRemoved: 0, aliasesRemoved: 0, ownedUnresolved: 1, aliasesUnresolved: 1 });
        expect((await keymaster.loadWallet()).aliases).toStrictEqual({ thing: asset });
    });

    it('should remove deactivated entries and keep unresolved ones in the same wallet', async () => {
        await keymaster.createId('Alice');
        const revoked = await keymaster.createAsset({ name: 'revoked' });
        const kept = await keymaster.createAsset({ name: 'kept' });
        await keymaster.addAlias('revoked', revoked);
        await keymaster.addAlias('kept', kept);
        await keymaster.revokeDID(revoked);
        // revokeDID drops the asset from the owned list; list it again, as a
        // copy of the wallet that did not revoke it would.
        await keymaster.addToOwned(revoked);
        await gatekeeper.removeDIDs([kept]);

        const fix = await keymaster.fixWallet();

        expect(fix).toMatchObject({
            ownedRemoved: 1,
            aliasesRemoved: 1,
            ownedUnresolved: 1,
            aliasesUnresolved: 1,
        });

        const after = await keymaster.loadWallet();
        expect(after.ids['Alice'].owned).toStrictEqual([kept]);
        expect(after.aliases).toStrictEqual({ kept });
    });

    it('should remove revoked credentials', async () => {
        const credentials = await helper.setupCredentials();
        await keymaster.addAlias('credential-0', credentials[0]);
        await keymaster.addAlias('credential-2', credentials[2]);
        await keymaster.revokeCredential(credentials[0]);
        await keymaster.revokeCredential(credentials[2]);

        const { idsRemoved, ownedRemoved, heldRemoved, aliasesRemoved } = await keymaster.fixWallet();

        expect(idsRemoved).toBe(0);
        expect(ownedRemoved).toBe(0);
        expect(heldRemoved).toBe(2);
        expect(aliasesRemoved).toBe(2);
    });
});

describe('updateWallet', () => {
    it('should throw when no wallet has been created', async () => {
        const test = new WalletJsonMemory();
        try {
            await test.updateWallet(() => { });
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('updateWallet: no wallet found to update');
        }
    });
});

// Reading never creates: an empty store is refused, and provisioning is the
// separate loadOrCreateWallet call (#1037).
describe('wallet provisioning', () => {
    function build() {
        return new Keymaster({ gatekeeper, wallet, cipher, passphrase: PASSPHRASE });
    }

    it('refuses to load from an empty store', async () => {
        await expect(build().loadWallet()).rejects.toThrow('Wallet not found');
    });

    // The failure has to be distinguishable, because callers turn it into a
    // startup refusal rather than a generic error.
    it('throws WalletNotFoundError, not a bare Error', async () => {
        await expect(build().loadWallet()).rejects.toBeInstanceOf(WalletNotFoundError);
    });

    it('loadOrCreateWallet provisions an empty store', async () => {
        const created = await build().loadOrCreateWallet();

        expect(created.seed).toBeDefined();
        expect(await wallet.loadWallet()).not.toBeNull();
    });

    it('loadOrCreateWallet returns the stored wallet rather than replacing it', async () => {
        const first = await build().loadOrCreateWallet();
        const again = await build().loadOrCreateWallet();

        expect(again.seed).toEqual(first.seed);
    });

    // Provisioning is the only way in, so a caller that forgets it gets an
    // error rather than a silently different identity.
    it('leaves the store untouched when loadWallet refuses', async () => {
        await expect(build().loadWallet()).rejects.toThrow();

        expect(await wallet.loadWallet()).toBeNull();
    });

    // recoverId's catch converts unexpected errors to InvalidDIDError. A missing
    // wallet is not an invalid DID, and callers turn WalletNotFoundError into a
    // remedy; it has to survive the catch.
    it('recoverId surfaces WalletNotFoundError rather than InvalidDIDError', async () => {
        await expect(build().recoverId('did:cid:bagaaieranotreal')).rejects.toBeInstanceOf(WalletNotFoundError);
    });

    // A warm instance keeps the wallet it loaded even if the store is emptied
    // underneath it: that is the lost-store case, and provisioning there would
    // replace the identity the process is already using.
    it('loadOrCreateWallet honours the cache over an emptied store', async () => {
        const km = build();
        const loaded = await km.loadOrCreateWallet();
        wallet.walletCache = null;

        expect(await km.loadOrCreateWallet()).toStrictEqual(loaded);
    });
});
