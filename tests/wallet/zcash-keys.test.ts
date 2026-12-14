import { jest } from '@jest/globals';
import { createRequire } from 'node:module';

// Count the BIP-39 seed derivations, which stretch the mnemonic with PBKDF2.
const walletRequire = createRequire(new URL('../../services/mediators/zcash-wallet/package.json', import.meta.url));
const bip39Path = walletRequire.resolve('bip39');
const bip39 = walletRequire('bip39');
let seeds = 0;
jest.unstable_mockModule(bip39Path, () => ({
    ...bip39,
    mnemonicToSeedSync: (...args: Parameters<typeof bip39.mnemonicToSeedSync>) => {
        seeds++;
        return bip39.mnemonicToSeedSync(...args);
    },
}));

const { deriveAccountKey } = await import('../../services/mediators/zcash-wallet/src/derivation.ts');
const { getBalance, getReceiveAddress } = await import('../../services/mediators/zcash-wallet/src/zcash-wallet.ts');

const TEST_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

it('derives the seed once, however many addresses are derived from it', async () => {
    const rpc = {
        command: jest.fn(async (method: string) => {
            if (method === 'getaddressbalance') {
                return { balance: 0, received: 0 };
            }
            if (method === 'getaddresstxids') {
                return ['used'];
            }
            throw new Error(`Unexpected RPC method: ${method}`);
        }),
    };

    const account = deriveAccountKey(TEST_MNEMONIC, 'mainnet');
    await getBalance(rpc as any, account, 'mainnet');
    await getReceiveAddress(rpc as any, account, 'mainnet');

    expect(seeds).toBe(1);
    expect(rpc.command).toHaveBeenCalledWith('getaddressbalance', expect.anything());
});
