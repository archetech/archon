import { jest } from '@jest/globals';
import express from 'express';
import { createRequire } from 'module';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import config from '../../services/mediators/satoshi-wallet/src/config.ts';
import type { AppConfig } from '../../services/mediators/satoshi-wallet/src/config.ts';
import {
    buildDescriptors,
    deriveAddress,
    deriveKeys,
} from '../../services/mediators/satoshi-wallet/src/derivation.ts';
import type { BtcKeys } from '../../services/mediators/satoshi-wallet/src/derivation.ts';

// btc-wallet.ts and alchemy-wallet.ts import `bitcoin-core`, whose types come
// from the service's own declarations through its tsconfig `paths`. The root
// typecheck would read the package's incomplete types instead, so the modules
// are imported by a specifier it does not follow; Jest resolves them as usual.
const walletModule = (name: string): string => `../../services/mediators/satoshi-wallet/src/${name}.ts`;
const {
    anchorData,
    bumpTransactionFee,
    createBtcClient,
    estimateFee,
    getBalance,
    getReceiveAddress,
    getTransaction,
    getTransactions,
    getUtxos,
    getWalletStatus,
    sendBtc,
    setupWatchOnlyWallet,
} = await import(walletModule('btc-wallet'));
const { getAlchemyWalletStatus } = await import(walletModule('alchemy-wallet'));

// The wallet's own bitcoinjs-lib 6 and tiny-secp256k1, which the service
// installs and the root does not: transactions are built and checked with the
// same libraries that sign them.
const serviceRequire = createRequire(path.resolve('services/mediators/satoshi-wallet/package.json'));
const bitcoin = serviceRequire('bitcoinjs-lib');
const ecc = serviceRequire('tiny-secp256k1');

// BIP-39 test mnemonic (DO NOT use for real funds)
const TEST_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER_MNEMONIC = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const FUNDING_TXID = 'aa'.repeat(32);

const signetKeys = deriveKeys(TEST_MNEMONIC, 'signet');
// Keys are cached by identity, so each test gets an object of its own.
const freshKeys = (): BtcKeys => ({ ...signetKeys });
const recipient = deriveAddress(signetKeys, 'signet', 0, 5).address;

const saved: Partial<AppConfig> = {};
const KEYS: Array<keyof AppConfig> = ['backend', 'network', 'walletName', 'gapLimit', 'feeTarget', 'statePath', 'utxoUrl', 'refreshTtlMs', 'btcRpcUrl', 'btcHost', 'btcPort', 'btcUser', 'btcPass'];

beforeAll(() => {
    for (const key of KEYS) (saved as any)[key] = config[key];
});

afterEach(() => {
    for (const key of KEYS) (config as any)[key] = saved[key];
});

function fingerprintOf(keys: BtcKeys): Buffer {
    const buf = Buffer.alloc(4);
    buf.writeUInt32BE(keys.root.fingerprint);
    return buf;
}

// A PSBT as walletcreatefundedpsbt returns one for a watch-only wallet: each
// input carries its witness UTXO and BIP-32 derivation, and nothing is signed.
function fundedPsbt(inputs: Array<{ chain: 0 | 1; index: number; value: number; derivation?: boolean }>, outputs: Array<{ address?: string; script?: Buffer; value: number }>) {
    const psbt = new bitcoin.Psbt({ network: bitcoin.networks.testnet });
    inputs.forEach((input, n) => {
        const owned = deriveAddress(signetKeys, 'signet', input.chain, input.index);
        psbt.addInput({
            hash: FUNDING_TXID,
            index: n,
            sequence: 0xfffffffd,
            witnessUtxo: { script: owned.output, value: input.value },
            ...(input.derivation === false ? {} : {
                bip32Derivation: [{ masterFingerprint: fingerprintOf(signetKeys), path: owned.path, pubkey: owned.publicKey }],
            }),
        });
    });
    for (const output of outputs) psbt.addOutput(output);
    return psbt.toBase64();
}

// Parses a broadcast transaction and checks that each input's witness is a
// valid signature, by the expected key, over that input's BIP-143 digest.
function verifySigned(hex: string, spent: Array<{ chain: 0 | 1; index: number; value: number }>) {
    const tx = bitcoin.Transaction.fromHex(hex);
    expect(tx.ins).toHaveLength(spent.length);
    tx.ins.forEach((input: any, n: number) => {
        const owned = deriveAddress(signetKeys, 'signet', spent[n].chain, spent[n].index);
        const [der, pubkey] = input.witness;
        expect(Buffer.compare(pubkey, owned.publicKey)).toBe(0);
        const { signature, hashType } = bitcoin.script.signature.decode(der);
        expect(hashType).toBe(bitcoin.Transaction.SIGHASH_ALL);
        const scriptCode = bitcoin.payments.p2pkh({ pubkey }).output;
        const digest = tx.hashForWitnessV0(n, scriptCode, spent[n].value, hashType);
        expect(ecc.verify(digest, pubkey, signature)).toBe(true);
    });
    return tx;
}

function outputsOf(tx: any) {
    return tx.outs.map((out: any) => {
        try {
            return { address: bitcoin.address.fromOutputScript(out.script, bitcoin.networks.testnet), value: out.value };
        } catch {
            return { data: bitcoin.payments.embed({ output: out.script }).data[0].toString('utf8'), value: out.value };
        }
    });
}

function fakeCore() {
    return {
        command: jest.fn<(method: string, ...args: any[]) => Promise<any>>(),
        listDescriptors: jest.fn<(priv: boolean) => Promise<any>>(),
        getDescriptorInfo: jest.fn<(desc: string) => Promise<any>>(async desc => ({ descriptor: `${desc}#checksum` })),
        importDescriptors: jest.fn<(requests: any[]) => Promise<any>>(async requests => requests.map(() => ({ success: true }))),
        getWalletInfo: jest.fn<() => Promise<any>>(),
        getNewAddress: jest.fn<(label: string, type: string) => Promise<string>>(),
        listUnspent: jest.fn<(minconf: number) => Promise<any>>(),
        estimateSmartFee: jest.fn<(blocks: number, mode: string) => Promise<any>>(),
        walletCreateFundedPsbt: jest.fn<(...args: any[]) => Promise<any>>(),
        sendRawTransaction: jest.fn<(hex: string) => Promise<string>>(async () => 'b'.repeat(64)),
    };
}

const core = (client: ReturnType<typeof fakeCore>) => client as never;

function rpcError(code: number, message: string) {
    return Object.assign(new Error(message), { code });
}

describe('key derivation', () => {
    it('derives the BIP-84 test vector address', () => {
        const keys = deriveKeys(TEST_MNEMONIC, 'mainnet');
        expect(deriveAddress(keys, 'mainnet', 0, 0).address).toBe('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
    });

    it('derives signet addresses on coin type 1', () => {
        const address = deriveAddress(signetKeys, 'signet', 0, 0);
        expect(address.path).toBe("m/84'/1'/0'/0/0");
        expect(address.address).toMatch(/^tb1q/);
    });
});

describe('createBtcClient', () => {
    it('builds a client for the configured host or RPC URL', () => {
        config.btcRpcUrl = undefined;
        expect(createBtcClient()).toBeDefined();
        config.btcRpcUrl = 'https://user:pass@rpc.example.com/btc';
        config.backend = 'alchemy';
        expect(createBtcClient()).toBeDefined();
    });
});

describe('Bitcoin Core backend', () => {
    beforeEach(() => {
        config.backend = 'core';
        config.network = 'signet';
        config.walletName = 'archon-watch-test';
        config.gapLimit = 20;
        config.feeTarget = 6;
    });

    describe('setupWatchOnlyWallet', () => {
        it('creates a blank watch-only wallet and imports both descriptors', async () => {
            const client = fakeCore();
            client.command.mockResolvedValue({});
            client.listDescriptors.mockResolvedValue({ descriptors: [] });

            const result = await setupWatchOnlyWallet(core(client), signetKeys, 'signet');

            const expected = buildDescriptors(signetKeys, 'signet');
            expect(client.command).toHaveBeenCalledWith('createwallet', 'archon-watch-test', true, true, '', false, true);
            expect(client.importDescriptors).toHaveBeenCalledWith([
                { desc: `${expected.external}#checksum`, timestamp: 'now', active: true, range: [0, 20], internal: false },
                { desc: `${expected.internal}#checksum`, timestamp: 'now', active: true, range: [0, 20], internal: true },
            ]);
            expect(result).toEqual({ walletName: 'archon-watch-test', descriptors: [`${expected.external}#checksum`, `${expected.internal}#checksum`] });
        });

        it('loads a wallet that already exists', async () => {
            const client = fakeCore();
            client.command
                .mockRejectedValueOnce(new Error('Database already exists'))
                .mockResolvedValueOnce({});
            client.listDescriptors.mockResolvedValue({ descriptors: [] });

            await setupWatchOnlyWallet(core(client), signetKeys, 'signet');

            expect(client.command).toHaveBeenLastCalledWith('loadwallet', 'archon-watch-test');
        });

        it('accepts a wallet that is already loaded', async () => {
            const client = fakeCore();
            client.command
                .mockRejectedValueOnce(new Error('Database already exists'))
                .mockRejectedValueOnce(new Error('Wallet file verification failed. already loaded'));
            client.listDescriptors.mockResolvedValue({ descriptors: [] });

            await expect(setupWatchOnlyWallet(core(client), signetKeys, 'signet')).resolves.toBeDefined();
        });

        it('fails when the existing wallet cannot be loaded', async () => {
            const client = fakeCore();
            client.command
                .mockRejectedValueOnce(new Error('Database already exists'))
                .mockRejectedValueOnce(new Error('Wallet file not found'));

            await expect(setupWatchOnlyWallet(core(client), signetKeys, 'signet')).rejects.toThrow('Wallet file not found');
        });

        it('fails when the wallet cannot be created', async () => {
            const client = fakeCore();
            client.command.mockRejectedValueOnce(new Error('compiled without sqlite support'));

            await expect(setupWatchOnlyWallet(core(client), signetKeys, 'signet')).rejects.toThrow('sqlite');
        });

        it('imports nothing when both descriptors are present', async () => {
            const client = fakeCore();
            const expected = buildDescriptors(signetKeys, 'signet');
            client.command.mockResolvedValue({});
            client.listDescriptors.mockResolvedValue({
                descriptors: [
                    { desc: `${expected.external}#a`, active: true, range: [0, 20], next: 3 },
                    { desc: `${expected.internal}#b`, active: true, range: [0, 20], next: 1 },
                ],
            });

            const result = await setupWatchOnlyWallet(core(client), signetKeys, 'signet');

            expect(client.importDescriptors).not.toHaveBeenCalled();
            expect(result.descriptors).toEqual([`${expected.external}#a`, `${expected.internal}#b`]);
        });

        it('extends a descriptor whose next index has passed its range', async () => {
            const client = fakeCore();
            const expected = buildDescriptors(signetKeys, 'signet');
            client.command.mockResolvedValue({});
            client.listDescriptors.mockResolvedValue({
                descriptors: [
                    { desc: `${expected.external}#a`, active: true, range: [0, 20], next: 21 },
                    { desc: `${expected.internal}#b`, active: true, range: [0, 20], next: 25 },
                ],
            });

            await setupWatchOnlyWallet(core(client), signetKeys, 'signet');

            expect(client.importDescriptors).toHaveBeenCalledWith([
                { desc: `${expected.external}#checksum`, timestamp: 'now', active: true, range: [0, 41], next_index: 21, internal: false },
                { desc: `${expected.internal}#checksum`, timestamp: 'now', active: true, range: [0, 45], next_index: 25, internal: true },
            ]);
        });

        it('imports only the missing change descriptor', async () => {
            const client = fakeCore();
            const expected = buildDescriptors(signetKeys, 'signet');
            client.command.mockResolvedValue({});
            client.listDescriptors.mockResolvedValue({ descriptors: [{ desc: `${expected.external}#a`, active: true, range: [0, 20], next: 0 }] });

            await setupWatchOnlyWallet(core(client), signetKeys, 'signet');

            expect(client.importDescriptors.mock.calls[0][0]).toEqual([
                expect.objectContaining({ desc: `${expected.internal}#checksum`, internal: true }),
            ]);
        });

        it('refuses a wallet built from another seed', async () => {
            const client = fakeCore();
            const other = buildDescriptors(deriveKeys(OTHER_MNEMONIC, 'signet'), 'signet');
            client.command.mockResolvedValue({});
            client.listDescriptors.mockResolvedValue({ descriptors: [{ desc: `${other.external}#a` }, { desc: `${other.internal}#b` }] });

            await expect(setupWatchOnlyWallet(core(client), signetKeys, 'signet')).rejects.toMatchObject({ name: 'DescriptorMismatchError' });
            expect(client.importDescriptors).not.toHaveBeenCalled();
        });

        it('fails when Core refuses a descriptor', async () => {
            const client = fakeCore();
            client.command.mockResolvedValue({});
            client.listDescriptors.mockResolvedValue({ descriptors: [] });
            client.importDescriptors.mockResolvedValue([{ success: true }, { success: false, error: { message: 'Rescan aborted' } }]);

            await expect(setupWatchOnlyWallet(core(client), signetKeys, 'signet')).rejects.toThrow('Failed to import descriptor: Rescan aborted');
        });
    });

    describe('reads', () => {
        it('reports the wallet balance', async () => {
            const client = fakeCore();
            client.getWalletInfo.mockResolvedValue({ balance: 0.5, unconfirmed_balance: 0.01, txcount: 3 });
            await expect(getBalance(core(client))).resolves.toEqual({ balance: 0.5, unconfirmed_balance: 0.01 });
        });

        it('lists transactions including watch-only ones', async () => {
            const client = fakeCore();
            client.command.mockResolvedValue([{ txid: 't' }]);
            await expect(getTransactions(core(client), 5, 10)).resolves.toEqual([{ txid: 't' }]);
            expect(client.command).toHaveBeenCalledWith('listtransactions', '*', 5, 10, true);
            await getTransactions(core(client));
            expect(client.command).toHaveBeenLastCalledWith('listtransactions', '*', 10, 0, true);
        });

        it('lists unspent outputs', async () => {
            const client = fakeCore();
            client.listUnspent.mockResolvedValue([{ txid: 'u' }]);
            await expect(getUtxos(core(client), 0)).resolves.toEqual([{ txid: 'u' }]);
            expect(client.listUnspent).toHaveBeenCalledWith(0);
            await getUtxos(core(client));
            expect(client.listUnspent).toHaveBeenLastCalledWith(1);
        });

        it('estimates an economical fee for the target or the configured default', async () => {
            const client = fakeCore();
            client.estimateSmartFee.mockResolvedValue({ feerate: 0.0001, blocks: 2 });
            await expect(estimateFee(core(client), 2)).resolves.toEqual({ feerate: 0.0001, blocks: 2 });
            expect(client.estimateSmartFee).toHaveBeenCalledWith(2, 'ECONOMICAL');
            await estimateFee(core(client));
            expect(client.estimateSmartFee).toHaveBeenLastCalledWith(6, 'ECONOMICAL');
        });

        it('reports a wallet transaction', async () => {
            const client = fakeCore();
            client.command.mockResolvedValue({ txid: 't1', confirmations: 2, blockhash: 'bh', fee: -0.0001, hex: '00' });
            await expect(getTransaction(core(client), 't1')).resolves.toEqual({ txid: 't1', confirmations: 2, blockhash: 'bh', fee: -0.0001 });
            expect(client.command).toHaveBeenCalledWith('gettransaction', 't1', true);
        });

        it('keeps handing out a receive address until it receives funds', async () => {
            const client = fakeCore();
            client.getNewAddress.mockResolvedValueOnce('tb1qfirst').mockResolvedValueOnce('tb1qsecond');
            client.command.mockResolvedValueOnce(0).mockResolvedValueOnce(0.001);

            await expect(getReceiveAddress(core(client))).resolves.toBe('tb1qfirst');
            await expect(getReceiveAddress(core(client))).resolves.toBe('tb1qfirst');
            await expect(getReceiveAddress(core(client))).resolves.toBe('tb1qsecond');
            expect(client.getNewAddress).toHaveBeenCalledWith('receive', 'bech32');
            expect(client.command).toHaveBeenCalledWith('getreceivedbyaddress', 'tb1qfirst', 0);
        });
    });

    describe('getWalletStatus', () => {
        const expected = buildDescriptors(signetKeys, 'signet');

        it('is ready with both descriptors from this seed', async () => {
            const client = fakeCore();
            client.listDescriptors.mockResolvedValue({ descriptors: [{ desc: `${expected.external}#a` }, { desc: `${expected.internal}#b` }] });
            await expect(getWalletStatus(core(client), signetKeys)).resolves.toEqual({
                network: 'signet', walletName: 'archon-watch-test', ready: true, descriptorCount: 2,
            });
        });

        it('is not ready without the change descriptor', async () => {
            const client = fakeCore();
            client.listDescriptors.mockResolvedValue({ descriptors: [{ desc: `${expected.external}#a` }] });
            await expect(getWalletStatus(core(client))).resolves.toEqual({
                network: 'signet', walletName: 'archon-watch-test', ready: false, descriptorCount: 1,
                error: 'Wallet is missing a receive or change descriptor',
            });
        });

        it('is not ready with descriptors from another seed', async () => {
            const client = fakeCore();
            const other = buildDescriptors(deriveKeys(OTHER_MNEMONIC, 'signet'), 'signet');
            client.listDescriptors.mockResolvedValue({ descriptors: [{ desc: `${other.external}#a` }, { desc: `${other.internal}#b` }] });
            const status = await getWalletStatus(core(client), signetKeys);
            expect(status).toMatchObject({ ready: false, descriptorCount: 2 });
            expect(status.error).toMatch(/different seed/);
        });

        it('passes on an unloaded wallet', async () => {
            const client = fakeCore();
            client.listDescriptors.mockRejectedValue(rpcError(-18, 'Requested wallet does not exist or is not loaded'));
            await expect(getWalletStatus(core(client), signetKeys)).rejects.toMatchObject({ code: -18 });
        });

        it('reports any other failure as not ready', async () => {
            const client = fakeCore();
            client.listDescriptors.mockRejectedValue(new Error('ECONNREFUSED'));
            await expect(getWalletStatus(core(client), signetKeys)).resolves.toEqual({
                network: 'signet', walletName: 'archon-watch-test', ready: false, descriptorCount: 0,
            });
        });
    });

    describe('sendBtc', () => {
        it('funds through Core, signs every input and broadcasts', async () => {
            const client = fakeCore();
            const change = deriveAddress(signetKeys, 'signet', 1, 0).address;
            client.walletCreateFundedPsbt.mockResolvedValue({
                psbt: fundedPsbt(
                    [{ chain: 0, index: 0, value: 60_000 }, { chain: 1, index: 2, value: 40_000 }],
                    [{ address: recipient, value: 70_000 }, { address: change, value: 29_700 }],
                ),
                fee: 0.000003,
                changepos: 1,
            });

            const result = await sendBtc(core(client), signetKeys, 'signet', recipient, 0.0007, 3.6140000000000003, true);

            expect(result).toEqual({ txid: 'b'.repeat(64), fee: 0.000003 });
            const [inputs, outputs, locktime, options, bip32derivs] = client.walletCreateFundedPsbt.mock.calls[0];
            expect(inputs).toEqual([]);
            expect(outputs).toEqual([{ [recipient]: 0.0007 }]);
            expect(locktime).toBe(0);
            expect(options).toEqual({
                includeWatching: true,
                fee_rate: 3.614,
                conf_target: undefined,
                replaceable: true,
                subtractFeeFromOutputs: [0],
                add_inputs: true,
            });
            expect(bip32derivs).toBe(true);

            const tx = verifySigned(client.sendRawTransaction.mock.calls[0][0], [
                { chain: 0, index: 0, value: 60_000 },
                { chain: 1, index: 2, value: 40_000 },
            ]);
            expect(outputsOf(tx)).toEqual([{ address: recipient, value: 70_000 }, { address: change, value: 29_700 }]);
            expect(tx.ins.every((input: any) => input.sequence < 0xfffffffe)).toBe(true);
        });

        it('lets Core pick the fee for the configured target when none is given', async () => {
            const client = fakeCore();
            client.walletCreateFundedPsbt.mockResolvedValue({
                psbt: fundedPsbt([{ chain: 0, index: 0, value: 60_000 }], [{ address: recipient, value: 50_000 }]),
                fee: 0.0001,
            });

            await sendBtc(core(client), signetKeys, 'signet', recipient, 0.0005);

            expect(client.walletCreateFundedPsbt.mock.calls[0][3]).toMatchObject({ fee_rate: undefined, conf_target: 6, subtractFeeFromOutputs: [] });
        });

        it('refuses an address for another network before asking Core', async () => {
            const client = fakeCore();
            await expect(sendBtc(core(client), signetKeys, 'signet', 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', 0.001))
                .rejects.toThrow('Invalid address for signet: bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
            expect(client.walletCreateFundedPsbt).not.toHaveBeenCalled();
        });

        it('passes on a wallet with too little to fund the send', async () => {
            const client = fakeCore();
            client.walletCreateFundedPsbt.mockRejectedValue(rpcError(-4, 'Insufficient funds'));
            await expect(sendBtc(core(client), signetKeys, 'signet', recipient, 1)).rejects.toThrow('Insufficient funds');
            expect(client.sendRawTransaction).not.toHaveBeenCalled();
        });

        it('passes on a wallet that Core has unloaded', async () => {
            const client = fakeCore();
            client.walletCreateFundedPsbt.mockRejectedValue(rpcError(-18, 'Requested wallet does not exist or is not loaded'));
            await expect(sendBtc(core(client), signetKeys, 'signet', recipient, 0.001)).rejects.toMatchObject({ code: -18 });
        });

        it('refuses an input without derivation info', async () => {
            const client = fakeCore();
            client.walletCreateFundedPsbt.mockResolvedValue({
                psbt: fundedPsbt([{ chain: 0, index: 0, value: 60_000, derivation: false }], [{ address: recipient, value: 50_000 }]),
                fee: 0.0001,
            });

            await expect(sendBtc(core(client), signetKeys, 'signet', recipient, 0.0005)).rejects.toThrow('Input 0: missing BIP-32 derivation info');
            expect(client.sendRawTransaction).not.toHaveBeenCalled();
        });

        it('cannot sign an input that belongs to another seed', async () => {
            const client = fakeCore();
            client.walletCreateFundedPsbt.mockResolvedValue({
                psbt: fundedPsbt([{ chain: 0, index: 0, value: 60_000 }], [{ address: recipient, value: 50_000 }]),
                fee: 0.0001,
            });

            await expect(sendBtc(core(client), deriveKeys(OTHER_MNEMONIC, 'signet'), 'signet', recipient, 0.0005)).rejects.toThrow();
            expect(client.sendRawTransaction).not.toHaveBeenCalled();
        });

        it('passes on a broadcast that the node refuses', async () => {
            const client = fakeCore();
            client.walletCreateFundedPsbt.mockResolvedValue({
                psbt: fundedPsbt([{ chain: 0, index: 0, value: 60_000 }], [{ address: recipient, value: 50_000 }]),
                fee: 0.0001,
            });
            client.sendRawTransaction.mockRejectedValue(rpcError(-26, 'min relay fee not met'));

            await expect(sendBtc(core(client), signetKeys, 'signet', recipient, 0.0005)).rejects.toThrow('min relay fee not met');
        });
    });

    describe('anchorData', () => {
        it('funds an OP_RETURN output with change after it, signs and broadcasts', async () => {
            const client = fakeCore();
            const change = deriveAddress(signetKeys, 'signet', 1, 0).address;
            const data = 'bagaaierabatchcid';
            client.walletCreateFundedPsbt.mockResolvedValue({
                psbt: fundedPsbt(
                    [{ chain: 0, index: 1, value: 20_000 }],
                    [{ script: bitcoin.payments.embed({ data: [Buffer.from(data)] }).output, value: 0 }, { address: change, value: 19_000 }],
                ),
                fee: 0.00001,
            });

            const result = await anchorData(core(client), signetKeys, 'signet', data, 2);

            expect(result).toEqual({ txid: 'b'.repeat(64), fee: 0.00001 });
            const [, outputs, , options] = client.walletCreateFundedPsbt.mock.calls[0];
            expect(outputs).toEqual([{ data: Buffer.from(data).toString('hex') }]);
            expect(options).toEqual({
                includeWatching: true,
                fee_rate: 2,
                conf_target: undefined,
                replaceable: true,
                add_inputs: true,
                changePosition: 1,
            });
            const tx = verifySigned(client.sendRawTransaction.mock.calls[0][0], [{ chain: 0, index: 1, value: 20_000 }]);
            expect(outputsOf(tx)).toEqual([{ data, value: 0 }, { address: change, value: 19_000 }]);
        });

        it('uses the fee target when no rate is given', async () => {
            const client = fakeCore();
            client.walletCreateFundedPsbt.mockRejectedValue(rpcError(-4, 'Insufficient funds'));
            await expect(anchorData(core(client), signetKeys, 'signet', 'x')).rejects.toThrow('Insufficient funds');
            expect(client.walletCreateFundedPsbt.mock.calls[0][3]).toMatchObject({ fee_rate: undefined, conf_target: 6 });
        });
    });

    describe('bumpTransactionFee', () => {
        it('signs the replacement PSBT from psbtbumpfee and broadcasts it', async () => {
            const client = fakeCore();
            client.command.mockResolvedValue({
                psbt: fundedPsbt([{ chain: 0, index: 0, value: 60_000 }], [{ address: recipient, value: 59_000 }]),
                origfee: 0.000005,
                fee: 0.00001,
            });

            const result = await bumpTransactionFee(core(client), signetKeys, 'signet', 'c'.repeat(64), 12.5);

            expect(client.command).toHaveBeenCalledWith('psbtbumpfee', 'c'.repeat(64), { fee_rate: 12.5 });
            expect(result).toEqual({ txid: 'b'.repeat(64), fee: 0.00001 });
            verifySigned(client.sendRawTransaction.mock.calls[0][0], [{ chain: 0, index: 0, value: 60_000 }]);
        });

        it('lets Core choose the new rate when none is given', async () => {
            const client = fakeCore();
            client.command.mockResolvedValue({
                psbt: fundedPsbt([{ chain: 0, index: 0, value: 60_000 }], [{ address: recipient, value: 59_000 }]),
                fee: 0.00001,
            });

            await bumpTransactionFee(core(client), signetKeys, 'signet', 'c'.repeat(64));

            expect(client.command).toHaveBeenCalledWith('psbtbumpfee', 'c'.repeat(64), {});
        });

        it('refuses an input without derivation info', async () => {
            const client = fakeCore();
            client.command.mockResolvedValue({
                psbt: fundedPsbt([{ chain: 0, index: 0, value: 60_000, derivation: false }], [{ address: recipient, value: 59_000 }]),
                fee: 0.00001,
            });

            await expect(bumpTransactionFee(core(client), signetKeys, 'signet', 'c'.repeat(64))).rejects.toThrow('Input 0: missing BIP-32 derivation info');
        });

        it('passes on a transaction that cannot be bumped', async () => {
            const client = fakeCore();
            client.command.mockRejectedValue(rpcError(-8, 'Transaction has descendants in the wallet'));
            await expect(bumpTransactionFee(core(client), signetKeys, 'signet', 'c'.repeat(64))).rejects.toThrow('descendants');
            expect(client.sendRawTransaction).not.toHaveBeenCalled();
        });
    });
});

describe('Alchemy backend', () => {
    let server: Server;
    let base: string;
    let stateDir: string;
    // Hosted UTXOs by address, and how the fake API answers.
    const utxos = new Map<string, unknown[]>();
    const hits: string[] = [];
    let mode: 'ok' | 'second-path' | 'unauthorized' | 'error' | 'echo' = 'ok';
    const txs = new Map<string, unknown>();
    // Transactions only the second path knows.
    const elsewhere = new Map<string, unknown>();

    beforeAll(async () => {
        // Mounted under /v2/<key>, as Alchemy's address carries the API key.
        const api = express.Router();
        api.get('/api/v2/utxo/:address', (req, res) => {
            hits.push(req.path);
            if (mode === 'unauthorized') return void res.status(401).json({ message: 'invalid key' });
            if (mode === 'error') return void res.status(500).send('upstream down');
            if (mode === 'second-path') return void res.status(404).json({ error: 'not here' });
            res.json(utxos.get(req.params.address) ?? []);
        });
        api.get('/api/v2/address/:address/utxo', (req, res) => {
            hits.push(req.path);
            res.json({ utxos: utxos.get(req.params.address) ?? [] });
        });
        api.get('/api/v2/tx/:txid', (req, res) => {
            hits.push(req.path);
            if (mode === 'error') return void res.status(500).json({ error: 'upstream down' });
            // Alchemy's 404 page names the whole request path, key included.
            if (mode === 'echo') return void res.status(404).send(`Cannot GET ${req.originalUrl}`);
            const tx = txs.get(req.params.txid);
            if (!tx) return void res.status(404).json({ error: 'not found' });
            res.json(tx);
        });
        api.get('/api/v2/transaction/:txid', (req, res) => {
            hits.push(req.path);
            if (mode === 'echo') return void res.status(404).send(`Cannot GET ${req.originalUrl}`);
            const tx = elsewhere.get(req.params.txid);
            if (!tx) return void res.status(404).json({ error: 'not found' });
            res.json(tx);
        });
        const app = express();
        app.use('/v2/test-api-key', api);
        server = await new Promise<Server>(resolve => {
            const started = app.listen(0, '127.0.0.1', () => resolve(started));
        });
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v2/test-api-key/api/v2`;
    });

    afterAll(async () => {
        await new Promise<void>(resolve => server.close(() => resolve()));
    });

    beforeEach(async () => {
        stateDir = await mkdtemp(path.join(tmpdir(), 'satoshi-wallet-'));
        config.backend = 'alchemy';
        config.network = 'signet';
        config.walletName = 'archon-alchemy-test';
        config.gapLimit = 2;
        config.feeTarget = 6;
        config.statePath = path.join(stateDir, 'state', 'wallet.json');
        config.utxoUrl = `${base}/`;
        config.refreshTtlMs = 60_000;
        utxos.clear();
        txs.clear();
        elsewhere.clear();
        hits.length = 0;
        mode = 'ok';
    });

    afterEach(async () => {
        await rm(stateDir, { recursive: true, force: true });
    });

    const at = (chain: 0 | 1, index: number) => deriveAddress(signetKeys, 'signet', chain, index).address;
    const fund = (chain: 0 | 1, index: number, ...entries: Array<{ txid: string; vout: number; value: number; confirmations: number }>) => {
        utxos.set(at(chain, index), entries);
    };
    const savedState = async () => JSON.parse(await readFile(config.statePath, 'utf8'));

    describe('scanning', () => {
        it('scans the gap limit on both chains and stores what it found', async () => {
            const keys = freshKeys();
            const result = await setupWatchOnlyWallet(core(fakeCore()), keys, 'signet');

            expect(result.walletName).toBe('archon-alchemy-test');
            expect(result.descriptors).toEqual([
                "m/84'/1'/0'/0/0", "m/84'/1'/0'/0/1", "m/84'/1'/0'/0/2",
                "m/84'/1'/0'/1/0", "m/84'/1'/0'/1/1", "m/84'/1'/0'/1/2",
            ]);
            expect(hits).toHaveLength(6);
            const state = await savedState();
            expect(state).toMatchObject({ externalNext: 0, internalNext: 0, utxos: [] });
            expect(state.addresses).toHaveLength(6);
            await expect(getAlchemyWalletStatus()).resolves.toEqual({
                network: 'signet', walletName: 'archon-alchemy-test', ready: true, descriptorCount: 6,
            });
        });

        it('reports balances, outputs and transactions from the hosted UTXOs', async () => {
            const keys = freshKeys();
            fund(0, 0, { txid: 'f1'.repeat(32), vout: 0, value: 100_000, confirmations: 3 });
            fund(1, 1, { txid: 'f2'.repeat(32), vout: 1, value: 2_500, confirmations: 0 });

            await expect(getBalance(core(fakeCore()), keys)).resolves.toEqual({ balance: 0.001, unconfirmed_balance: 0.000025 });
            await expect(getUtxos(core(fakeCore()), 1, keys)).resolves.toEqual([
                expect.objectContaining({ txid: 'f1'.repeat(32), vout: 0, amount: 0.001, valueSats: 100_000, path: "m/84'/1'/0'/0/0", address: at(0, 0) }),
            ]);
            await expect(getUtxos(core(fakeCore()), 0, keys)).resolves.toHaveLength(2);
            await expect(getTransactions(core(fakeCore()), 10, 0, keys)).resolves.toEqual([
                expect.objectContaining({ txid: 'f1'.repeat(32), category: 'receive', amount: 0.001 }),
                expect.objectContaining({ txid: 'f2'.repeat(32), amount: 0.000025 }),
            ]);
            await expect(getTransactions(core(fakeCore()), 1, 1, keys)).resolves.toEqual([expect.objectContaining({ txid: 'f2'.repeat(32) })]);

            // A refresh of the same keys within the TTL reads nothing new.
            expect(hits).toHaveLength(6);
            const state = await savedState();
            expect(state.externalNext).toBe(1);
            expect(state.internalNext).toBe(2);
        });

        it('scans further once addresses are used', async () => {
            fund(0, 0, { txid: 'f1'.repeat(32), vout: 0, value: 100_000, confirmations: 3 });
            await getBalance(core(fakeCore()), freshKeys());
            hits.length = 0;

            await getBalance(core(fakeCore()), freshKeys());

            // externalNext is 1, so the external chain is scanned to index 3.
            expect(hits).toHaveLength(7);
        });

        it('shares one refresh between concurrent reads', async () => {
            const keys = freshKeys();
            await Promise.all([getBalance(core(fakeCore()), keys), getBalance(core(fakeCore()), keys)]);
            expect(hits).toHaveLength(6);
        });

        it('reads the stored state when it has no keys', async () => {
            await expect(getBalance(core(fakeCore()))).resolves.toEqual({ balance: 0, unconfirmed_balance: 0 });
            expect(hits).toHaveLength(0);
            await expect(getAlchemyWalletStatus()).resolves.toMatchObject({ ready: false, descriptorCount: 0 });
        });

        it('hands out the next unused external address', async () => {
            fund(0, 0, { txid: 'f1'.repeat(32), vout: 0, value: 100_000, confirmations: 3 });
            await expect(getReceiveAddress(core(fakeCore()), freshKeys(), 'signet')).resolves.toBe(at(0, 1));
        });

        it('derives the receive address when the scan did not reach it', async () => {
            config.gapLimit = 0;
            fund(0, 0, { txid: 'f1'.repeat(32), vout: 0, value: 100_000, confirmations: 3 });
            await expect(getReceiveAddress(core(fakeCore()), freshKeys(), 'signet')).resolves.toBe(at(0, 1));
        });

        it('needs the keys to hand out an address', async () => {
            await expect(getReceiveAddress(core(fakeCore()), undefined, 'signet')).rejects.toThrow('Mnemonic is required for ARCHON_WALLET_BACKEND=alchemy');
        });

        it('tries the next UTXO path when the first is not found', async () => {
            mode = 'second-path';
            fund(0, 2, { txid: 'f1'.repeat(32), vout: 0, value: 5_000, confirmations: 1 });

            await expect(getBalance(core(fakeCore()), freshKeys())).resolves.toEqual({ balance: 0.00005, unconfirmed_balance: 0 });
            expect(hits.filter(hit => hit.includes('/address/'))).toHaveLength(6);
        });

        it('reports an unauthorized API key without the URL credentials', async () => {
            mode = 'unauthorized';
            config.utxoUrl = base.replace('http://', 'http://user:secret@');

            const failure = getBalance(core(fakeCore()), freshKeys());

            await expect(failure).rejects.toThrow(/^Alchemy UTXO request unauthorized at .*Check that the API key is valid/);
            await expect(failure).rejects.not.toThrow(/secret|test-api-key/);
        });

        it('reports another failed status', async () => {
            mode = 'error';
            await expect(getBalance(core(fakeCore()), freshKeys())).rejects.toThrow(/^Alchemy UTXO request failed with status 500 at .* upstream down$/);
        });

        it('reports an API it cannot reach', async () => {
            config.utxoUrl = 'http://127.0.0.1:1/api/v2';
            await expect(getBalance(core(fakeCore()), freshKeys())).rejects.toThrow(/^Alchemy UTXO request failed at http:\/\/127\.0\.0\.1:1/);
        });

        it('needs a UTXO API address', async () => {
            config.utxoUrl = undefined;
            await expect(getBalance(core(fakeCore()), freshKeys())).rejects.toThrow('ARCHON_WALLET_UTXO_URL is required for ARCHON_WALLET_BACKEND=alchemy');
        });
    });

    describe('fees and transactions', () => {
        it('takes the estimate from the node', async () => {
            const client = fakeCore();
            client.estimateSmartFee.mockResolvedValue({ feerate: 0.00002, blocks: 3 });
            await expect(estimateFee(core(client), 3)).resolves.toEqual({ feerate: 0.00002, blocks: 3 });
            expect(client.estimateSmartFee).toHaveBeenCalledWith(3, 'ECONOMICAL');
        });

        it('falls back to 10 sat/vB when the node cannot estimate', async () => {
            const client = fakeCore();
            client.estimateSmartFee.mockRejectedValue(new Error('Method not found'));
            await expect(estimateFee(core(client))).resolves.toEqual({ feerate: 0.0001, blocks: 6 });
        });

        it('reports a confirmed transaction from the API', async () => {
            txs.set('t1', { txid: 't1', status: { confirmed: true, block_hash: 'bh' }, fee: 1_234 });
            await expect(getTransaction(core(fakeCore()), 't1')).resolves.toEqual({ txid: 't1', confirmations: 1, blockhash: 'bh', fee: 0.00001234 });
        });

        it('tries the second transaction path, and reports an unconfirmed one', async () => {
            elsewhere.set('t2', { hash: 'h2', confirmed: false, fee: '0.0001' });
            await expect(getTransaction(core(fakeCore()), 't2')).resolves.toEqual({ txid: 'h2', confirmations: 0, blockhash: undefined, fee: '0.0001' });
            expect(hits).toEqual(['/api/v2/tx/t2', '/api/v2/transaction/t2']);
        });

        it('falls back to the second path for a transaction the first does not know', async () => {
            const failure = getTransaction(core(fakeCore()), 'missing');
            await expect(failure).rejects.toThrow(/^Alchemy UTXO request failed with status 404 at http:\/\/127\.0\.0\.1:\d+\/…\. not found$/);
            expect(hits).toEqual(['/api/v2/tx/missing', '/api/v2/transaction/missing']);
        });

        it('removes the key from an error page that echoes the request path', async () => {
            mode = 'echo';
            const failure = getTransaction(core(fakeCore()), 't1');
            await expect(failure).rejects.toThrow(/^Alchemy UTXO request failed with status 404 at http:\/\/127\.0\.0\.1:\d+\/…\. Cannot GET \/…\/transaction\/t1$/);
            await expect(failure).rejects.not.toThrow(/test-api-key/);
        });

        it('stops at a failure that is not a missing path', async () => {
            mode = 'error';
            await expect(getTransaction(core(fakeCore()), 't1')).rejects.toThrow(/status 500/);
            expect(hits).toEqual(['/api/v2/tx/t1']);
        });

        it('does not bump fees', async () => {
            await expect(bumpTransactionFee(core(fakeCore()), signetKeys, 'signet', 't1')).rejects.toThrow('RBF fee bumping is not supported by ARCHON_WALLET_BACKEND=alchemy');
        });
    });

    describe('sendBtc', () => {
        const funded = { txid: 'f1'.repeat(32), vout: 0, value: 100_000, confirmations: 3 };

        it('selects the output, pays change to the next change address, signs and broadcasts', async () => {
            fund(0, 0, funded);
            const client = fakeCore();

            const result = await sendBtc(core(client), freshKeys(), 'signet', recipient, 0.0005, 2);

            // 1 input, 2 outputs: (10 + 68 + 62) vB at 2 sat/vB
            expect(result).toEqual({ txid: 'b'.repeat(64), fee: 0.0000028 });
            const tx = verifySigned(client.sendRawTransaction.mock.calls[0][0], [{ chain: 0, index: 0, value: 100_000 }]);
            expect(outputsOf(tx)).toEqual([{ address: recipient, value: 50_000 }, { address: at(1, 0), value: 49_720 }]);
            expect(tx.ins[0].hash.reverse().toString('hex')).toBe('f1'.repeat(32));

            const state = await savedState();
            expect(state.utxos).toEqual([]);
            expect(state.internalNext).toBe(1);
            expect(state.addresses.find((a: any) => a.chain === 1 && a.index === 0).used).toBe(true);
        });

        it('adds the change address when the scan did not reach it', async () => {
            config.gapLimit = 0;
            fund(0, 0, funded);
            const client = fakeCore();

            await sendBtc(core(client), freshKeys(), 'signet', recipient, 0.0005, 1);

            const state = await savedState();
            expect(state.addresses.some((a: any) => a.chain === 1 && a.index === 0 && a.used)).toBe(true);
        });

        it('uses 10 sat/vB when no rate is given', async () => {
            fund(0, 0, funded);
            const result = await sendBtc(core(fakeCore()), freshKeys(), 'signet', recipient, 0.0005);
            expect(result.fee).toBe(0.000014);
        });

        it('spends the most confirmed outputs first and adds more until the send is covered', async () => {
            fund(0, 0, { txid: 'a1'.repeat(32), vout: 0, value: 30_000, confirmations: 1 });
            fund(0, 1, { txid: 'a2'.repeat(32), vout: 1, value: 40_000, confirmations: 9 });
            const client = fakeCore();

            await sendBtc(core(client), freshKeys(), 'signet', recipient, 0.0006, 1);

            const tx = verifySigned(client.sendRawTransaction.mock.calls[0][0], [
                { chain: 0, index: 1, value: 40_000 },
                { chain: 0, index: 0, value: 30_000 },
            ]);
            // 2 inputs, 2 outputs: 208 vB at 1 sat/vB
            expect(outputsOf(tx)).toEqual([{ address: recipient, value: 60_000 }, { address: at(1, 0), value: 9_792 }]);
        });

        it('leaves change below dust to the fee', async () => {
            fund(0, 0, funded);
            const client = fakeCore();

            const result = await sendBtc(core(client), freshKeys(), 'signet', recipient, 0.000995, 1);

            const tx = verifySigned(client.sendRawTransaction.mock.calls[0][0], [{ chain: 0, index: 0, value: 100_000 }]);
            expect(outputsOf(tx)).toEqual([{ address: recipient, value: 99_500 }]);
            expect(result.fee).toBe(0.000005);
        });

        it('takes the fee from the amount when asked', async () => {
            fund(0, 0, funded);
            const client = fakeCore();

            const result = await sendBtc(core(client), freshKeys(), 'signet', recipient, 0.001, 2, true);

            // 1 input, 1 output: 109 vB at 2 sat/vB
            const tx = verifySigned(client.sendRawTransaction.mock.calls[0][0], [{ chain: 0, index: 0, value: 100_000 }]);
            expect(outputsOf(tx)).toEqual([{ address: recipient, value: 99_782 }]);
            expect(result.fee).toBe(0.00000218);
        });

        it('takes the fee from the amount and returns the rest as change', async () => {
            fund(0, 0, funded);
            const client = fakeCore();

            const result = await sendBtc(core(client), freshKeys(), 'signet', recipient, 0.0004, 2, true);

            const tx = verifySigned(client.sendRawTransaction.mock.calls[0][0], [{ chain: 0, index: 0, value: 100_000 }]);
            expect(outputsOf(tx)).toEqual([{ address: recipient, value: 39_720 }, { address: at(1, 0), value: 60_000 }]);
            expect(result.fee).toBe(0.0000028);
        });

        it('refuses a send the outputs cannot cover', async () => {
            fund(0, 0, funded);
            const client = fakeCore();
            await expect(sendBtc(core(client), freshKeys(), 'signet', recipient, 0.002, 1)).rejects.toThrow('Insufficient funds for transaction');
            await expect(sendBtc(core(client), freshKeys(), 'signet', recipient, 0.002, 1, true)).rejects.toThrow('Insufficient funds for transaction');
            expect(client.sendRawTransaction).not.toHaveBeenCalled();
        });

        it('refuses a send from an empty wallet', async () => {
            await expect(sendBtc(core(fakeCore()), freshKeys(), 'signet', recipient, 0.0001, 1)).rejects.toThrow('Insufficient funds for transaction');
        });

        it('refuses an address for another network', async () => {
            fund(0, 0, funded);
            await expect(sendBtc(core(fakeCore()), freshKeys(), 'signet', 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', 0.0001, 1)).rejects.toThrow();
        });

        it('keeps the outputs when the broadcast is refused', async () => {
            fund(0, 0, funded);
            const client = fakeCore();
            client.sendRawTransaction.mockRejectedValue(rpcError(-26, 'min relay fee not met'));

            await expect(sendBtc(core(client), freshKeys(), 'signet', recipient, 0.0005, 2)).rejects.toThrow('min relay fee not met');

            const state = await savedState();
            expect(state.utxos).toHaveLength(1);
        });
    });

    describe('anchorData', () => {
        it('anchors the data with change, signs and broadcasts', async () => {
            fund(0, 0, { txid: 'f1'.repeat(32), vout: 0, value: 20_000, confirmations: 3 });
            const client = fakeCore();
            const data = 'bagaaierabatchcid';

            const result = await anchorData(core(client), freshKeys(), 'signet', data, 2);

            // 1 input, 1 change output, OP_RETURN of 17 bytes: 135 vB at 2 sat/vB
            expect(result).toEqual({ txid: 'b'.repeat(64), fee: 0.0000027 });
            const tx = verifySigned(client.sendRawTransaction.mock.calls[0][0], [{ chain: 0, index: 0, value: 20_000 }]);
            expect(outputsOf(tx)).toEqual([{ data, value: 0 }, { address: at(1, 0), value: 19_730 }]);
        });

        it('gives an output too small for change to the fee', async () => {
            fund(0, 0, { txid: 'f1'.repeat(32), vout: 0, value: 600, confirmations: 3 });
            const client = fakeCore();

            const result = await anchorData(core(client), freshKeys(), 'signet', 'x'.repeat(10), 1);

            const tx = verifySigned(client.sendRawTransaction.mock.calls[0][0], [{ chain: 0, index: 0, value: 600 }]);
            expect(outputsOf(tx)).toEqual([{ data: 'x'.repeat(10), value: 0 }]);
            expect(result.fee).toBe(0.000006);
        });

        it('refuses when the outputs cannot pay the fee', async () => {
            fund(0, 0, { txid: 'f1'.repeat(32), vout: 0, value: 50, confirmations: 3 });
            await expect(anchorData(core(fakeCore()), freshKeys(), 'signet', 'x', 1)).rejects.toThrow('Insufficient funds for anchor transaction fee');
        });

        it('refuses data over 80 bytes', async () => {
            await expect(anchorData(core(fakeCore()), freshKeys(), 'signet', '€'.repeat(27), 1)).rejects.toThrow('OP_RETURN data must be 80 bytes or less');
            expect(hits).toHaveLength(0);
        });
    });
});
