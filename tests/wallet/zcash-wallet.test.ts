import { jest } from '@jest/globals';
import path from 'path';
import {
    anchorData,
    bumpTransactionFee,
    estimateZip317TransparentFeeZats,
    estimateFee,
    getBalance,
    getReceiveAddress,
    getTransaction,
    getTransactions,
    getUtxos,
    getWalletStatus,
    sendZec,
    setupTransparentWallet,
    validateOpReturnData,
    zecToZats,
} from '../../services/mediators/zcash-wallet/src/zcash-wallet.ts';
import { deriveAccountKey, deriveChildKey, deriveTransparentAddress } from '../../services/mediators/zcash-wallet/src/derivation.ts';
import type { RpcClient } from '../../services/mediators/zcash-wallet/src/zcash-rpc.ts';
import {
    WALLET_DIR,
    fixtureUtxo,
    parseTransaction,
    resignInput,
    spendProblem,
    utxolib,
    walletRequire,
    type FixtureUtxo,
} from './zcash-spends.ts';

const TEST_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const ACCOUNT = deriveAccountKey(TEST_MNEMONIC, 'mainnet');
const FIRST_ADDRESS = deriveTransparentAddress(ACCOUNT, 'mainnet', 0, 0);

function createRpcMock(overrides?: Partial<Record<string, any>>): RpcClient & { command: jest.Mock<any> } {
    const command = jest.fn(async (method: string, params?: any[]) => {
        if (overrides && method in overrides) {
            const override = overrides[method];
            if (override instanceof Error) {
                throw override;
            }
            if (typeof override === 'function') {
                return override(params);
            }
            return override;
        }

        switch (method) {
        case 'getblockcount':
            return 3_339_235;
        case 'getaddressutxos':
            return [];
        case 'getaddresstxids':
            return [];
        case 'getaddressbalance':
            return { balance: 0, received: 0 };
        case 'getnetworkinfo':
            return { relayfee: 0.000001 };
        case 'getblockchaininfo':
            // Signing reads the branch from here rather than a pinned constant,
            // so a stub without it makes the whole anchor path unreachable.
            return { consensus: { chaintip: '37a5165b', nextblock: '37a5165b' } };
        case 'sendrawtransaction':
            return 'broadcast-txid';
        default:
            throw new Error(`Unexpected RPC method ${method}`);
        }
    });

    return { command } as RpcClient & { command: jest.Mock<any> };
}

describe('zcash-wallet RPC-backed behavior', () => {
    it('calculates ZIP-317 transparent fees from logical actions', () => {
        expect(estimateZip317TransparentFeeZats([150], [34], undefined, 0)).toBe(10_000);
        expect(estimateZip317TransparentFeeZats([150], [82, 34], undefined, 0)).toBe(20_000);
        expect(estimateZip317TransparentFeeZats([150], [92, 34], undefined, 0)).toBe(20_000);
        expect(estimateZip317TransparentFeeZats([150], [92, 34], 100, 0)).toBe(35_600);
    });

    it('sets up idempotently when Zebra address-index RPCs are available', async () => {
        const rpc = createRpcMock();
        const result = await setupTransparentWallet(rpc, ACCOUNT, 'mainnet');

        expect(result.walletName).toMatch(/^archon-zec-/);
        expect(result.descriptors[0]).toContain("transparent-p2pkh:m/44'/133'/0'/0/");
        expect(rpc.command).toHaveBeenCalledWith('getaddressutxos', [{ addresses: ['t1awxNksxJqtHYcG3b8uJ5jvvjPpXkHdvSB'] }]);
    });

    it('fails setup clearly when Zebra address-index RPCs are missing', async () => {
        const rpc = createRpcMock({ getaddressutxos: new Error('Method not found') });

        await expect(setupTransparentWallet(rpc, ACCOUNT, 'mainnet')).rejects.toThrow('Method not found');
    });

    it('returns the first unused receive address', async () => {
        const rpc = createRpcMock();

        await expect(getReceiveAddress(rpc, ACCOUNT, 'mainnet')).resolves.toBe(FIRST_ADDRESS);
    });

    it('falls back to the last receive address when the gap range is used', async () => {
        const rpc = createRpcMock({
            getaddresstxids: ['used-txid'],
        });

        await expect(getReceiveAddress(rpc, ACCOUNT, 'mainnet')).resolves.toBe(
            deriveTransparentAddress(ACCOUNT, 'mainnet', 0, 19)
        );
    });

    it('reports balance in ZEC from address-index zats', async () => {
        const rpc = createRpcMock({
            getaddressbalance: { balance: 123_456_789, received: 123_466_789 },
        });

        await expect(getBalance(rpc, ACCOUNT, 'mainnet')).resolves.toEqual({
            balance: 1.23456789,
            unconfirmed_balance: 0,
        });
    });

    it('uses a fee-rate fallback when Zebra relay fee is unavailable', async () => {
        const rpc = createRpcMock({
            getnetworkinfo: {},
        });

        await expect(estimateFee(rpc, 3)).resolves.toEqual({
            feerate: 0.0001,
            blocks: 3,
        });
    });

    it('reports wallet status from required Zebra address-index RPCs', async () => {
        const readyRpc = createRpcMock();
        const missingRpc = createRpcMock({ getaddressbalance: new Error('Method not found') });

        await expect(getWalletStatus(readyRpc, ACCOUNT, 'mainnet')).resolves.toMatchObject({
            network: 'mainnet',
            ready: true,
            descriptorCount: 2,
            addressCount: 40,
        });
        await expect(getWalletStatus(missingRpc, ACCOUNT, 'mainnet')).resolves.toMatchObject({
            network: 'mainnet',
            ready: false,
            descriptorCount: 0,
            addressCount: 0,
        });
    });

    it('maps raw transactions and filters failed transaction lookups', async () => {
        const rpc = createRpcMock({
            getaddresstxids: ['tx-a', 'tx-b', 'tx-a'],
            getrawtransaction: (params?: any[]) => {
                const txid = params?.[0];
                if (txid === 'tx-b') {
                    throw new Error('missing transaction');
                }
                return {
                    txid,
                    confirmations: 2,
                    blockhash: 'block-hash',
                    blocktime: 1_700_000_000,
                    time: 1_700_000_001,
                    fee: -0.00001,
                    vout: [{
                        n: 0,
                        value: 0.25,
                        scriptPubKey: { addresses: [FIRST_ADDRESS] },
                    }],
                };
            },
        });

        await expect(getTransaction(rpc, 'tx-a')).resolves.toStrictEqual({
            txid: 'tx-a',
            confirmations: 2,
            blockhash: 'block-hash',
            blocktime: 1_700_000_000,
            time: 1_700_000_001,
            fee: -0.00001,
            details: [{
                address: FIRST_ADDRESS,
                category: 'receive',
                amount: 0.25,
                vout: 0,
            }],
        });
        await expect(getTransactions(rpc, ACCOUNT, 'mainnet', 2, 0)).resolves.toHaveLength(1);
    });

    it('normalizes UTXOs and confirmations', async () => {
        const rpc = createRpcMock({
            getaddressutxos: [{
                address: FIRST_ADDRESS,
                txid: '01'.repeat(32),
                outputIndex: 0,
                script: '76a914000000000000000000000000000000000000000088ac',
                satoshis: 50_000,
                height: 3_339_230,
            }],
        });

        const utxos = await getUtxos(rpc, ACCOUNT, 'mainnet', 1);

        expect(utxos).toMatchObject([{
            txid: '01'.repeat(32),
            vout: 0,
            address: FIRST_ADDRESS,
            amount: 0.0005,
            confirmations: 6,
        }]);
    });

    it('builds and broadcasts an anchor transaction from confirmed transparent UTXOs', async () => {
        const rpc = createRpcMock({
            getaddressutxos: [{
                address: FIRST_ADDRESS,
                txid: '01'.repeat(32),
                outputIndex: 0,
                script: '76a914000000000000000000000000000000000000000088ac',
                satoshis: 50_000,
                height: 3_339_230,
            }],
            sendrawtransaction: (params?: any[]) => {
                expect(params?.[0]).toMatch(/^0400008085202f89/);
                return 'broadcast-txid';
            },
        });

        await expect(anchorData(rpc, ACCOUNT, 'mainnet', `did:cid:${'a'.repeat(54)}`)).resolves.toEqual({
            txid: 'broadcast-txid',
            fee: 0.0002,
        });
    });

    it('validates send and anchor request inputs before broadcasting', async () => {
        const rpc = createRpcMock();

        expect(validateOpReturnData('hello')).toStrictEqual(Buffer.from('hello'));
        await expect(anchorData(rpc, ACCOUNT, 'mainnet', 'x'.repeat(81))).rejects.toThrow('OP_RETURN data exceeds 80 byte limit');
        await expect(sendZec(rpc, ACCOUNT, 'mainnet', 'not-an-address', 1)).rejects.toThrow('Invalid address for mainnet');
        expect(() => zecToZats(Number.POSITIVE_INFINITY)).toThrow('Amount must be a finite number');
        await expect(bumpTransactionFee()).rejects.toThrow('not supported');
    });
});

const NODE_BRANCH = 0x37a5165b;

// Parses a broadcast transaction with the wallet's own library and checks that
// it spends exactly `spent`, each input signed for the branch the stand-in node
// reports, so a transaction that would be refused at consensus fails here.
function verifiedTransaction(hex: string, spent: FixtureUtxo[]) {
    expect(spendProblem(hex, spent, 'mainnet', NODE_BRANCH)).toBeUndefined();

    return parseTransaction(hex, 'mainnet');
}

function utxoAt(chain: 0 | 1, index: number, zats: number, height = 3_339_230, txByte = '01') {
    return fixtureUtxo(deriveTransparentAddress(ACCOUNT, 'mainnet', chain, index), 'mainnet', {
        zats,
        txid: txByte.repeat(32),
        outputIndex: index,
        height,
    });
}

function broadcastingRpc(utxos: object[], more: Partial<Record<string, any>> = {}) {
    const sent: string[] = [];
    const rpc = createRpcMock({
        getaddressutxos: utxos,
        sendrawtransaction: (params?: any[]) => {
            sent.push(params?.[0]);
            return 'broadcast-txid';
        },
        ...more,
    });
    return { rpc, sent };
}

function outputsOf(tx: any) {
    return tx.outs.map((output: any) => {
        try {
            return { address: utxolib.address.fromOutputScript(output.script, utxolib.networks.zcash), value: Number(output.value) };
        } catch {
            return { script: output.script.toString('hex'), value: Number(output.value) };
        }
    });
}

describe('zcash-wallet signing and broadcast', () => {
    const DESTINATION = deriveTransparentAddress(deriveAccountKey(
        'legal winner thank year wave sausage worth useful legal winner thank yellow', 'mainnet'), 'mainnet', 0, 0);

    it('signs a v4 transaction for the branch the node reports, with an expiry 40 blocks ahead', async () => {
        const utxo = utxoAt(0, 0, 50_000);
        const { rpc, sent } = broadcastingRpc([utxo]);

        await anchorData(rpc, ACCOUNT, 'mainnet', `did:cid:${'a'.repeat(54)}`);

        const tx = verifiedTransaction(sent[0], [utxo]);
        expect(tx.version).toBe(4);
        expect(tx.expiryHeight).toBe(3_339_235 + 40);
    });

    // The node reports the branch of the tip and of the next block; at an
    // upgrade the two differ, and the transaction must be signed for the next.
    it.each([
        ['matches the tip', '37a5165b', 0x5437f330],
        ['differs from the tip', '5437f330', 0x37a5165b],
    ])('signs for consensus.nextblock when it %s', async (_name, nextblock, other) => {
        const utxo = utxoAt(0, 0, 50_000);
        const { rpc, sent } = broadcastingRpc([utxo], {
            getblockchaininfo: { consensus: { chaintip: '37a5165b', nextblock } },
        });

        await anchorData(rpc, ACCOUNT, 'mainnet', 'hello');

        expect(spendProblem(sent[0], [utxo], 'mainnet', parseInt(nextblock, 16))).toBeUndefined();
        expect(spendProblem(sent[0], [utxo], 'mainnet', other)).toBe('input 0 has a signature that does not verify');
    });

    it('anchors the data in an OP_RETURN and returns the change to the first unused change address', async () => {
        const utxo = utxoAt(0, 0, 50_000);
        const { rpc, sent } = broadcastingRpc([utxo]);

        await expect(anchorData(rpc, ACCOUNT, 'mainnet', 'hello')).resolves.toEqual({ txid: 'broadcast-txid', fee: 0.0001 });

        const outputs = outputsOf(verifiedTransaction(sent[0], [utxo]));
        expect(outputs).toEqual([
            { script: `6a05${Buffer.from('hello').toString('hex')}`, value: 0 },
            { address: deriveTransparentAddress(ACCOUNT, 'mainnet', 1, 0), value: 40_000 },
        ]);
    });

    it('skips change addresses that have been used', async () => {
        const usedChange = deriveTransparentAddress(ACCOUNT, 'mainnet', 1, 0);
        const utxo = utxoAt(0, 0, 50_000);
        const { rpc, sent } = broadcastingRpc([utxo], {
            getaddresstxids: (params?: any[]) => (params?.[0]?.addresses?.[0] === usedChange ? ['spent'] : []),
        });

        await anchorData(rpc, ACCOUNT, 'mainnet', 'hello');

        expect(outputsOf(verifiedTransaction(sent[0], [utxo]))[1].address).toBe(deriveTransparentAddress(ACCOUNT, 'mainnet', 1, 1));
    });

    it('uses the last change address when every one in the gap range has been used', async () => {
        const utxo = utxoAt(0, 0, 50_000);
        const { rpc, sent } = broadcastingRpc([utxo], { getaddresstxids: ['spent'] });

        await anchorData(rpc, ACCOUNT, 'mainnet', 'hello');

        expect(outputsOf(verifiedTransaction(sent[0], [utxo]))[1].address).toBe(deriveTransparentAddress(ACCOUNT, 'mainnet', 1, 19));
    });

    it('sends to an address, choosing the largest confirmed UTXOs first and adding inputs until the amount and fee are covered', async () => {
        const utxos = [
            utxoAt(0, 0, 30_000, 3_339_230, '01'),
            utxoAt(0, 1, 80_000, 3_339_230, '02'),
            utxoAt(1, 2, 50_000, 3_339_230, '03'),
            // Unconfirmed: never spent.
            utxoAt(0, 3, 900_000, 0, '04'),
        ];
        const { rpc, sent } = broadcastingRpc(utxos);

        await expect(sendZec(rpc, ACCOUNT, 'mainnet', DESTINATION, 0.001)).resolves.toEqual({ txid: 'broadcast-txid', fee: 0.0001 });

        const tx = verifiedTransaction(sent[0], [utxos[1], utxos[2]]);
        expect(tx.ins.map((input: any) => Buffer.from(input.hash).reverse().toString('hex'))).toEqual(['02'.repeat(32), '03'.repeat(32)]);
        expect(outputsOf(tx)).toEqual([
            { address: DESTINATION, value: 100_000 },
            { address: deriveTransparentAddress(ACCOUNT, 'mainnet', 1, 0), value: 20_000 },
        ]);
    });

    it('pays the ZIP-317 fee for the logical actions the transaction has', async () => {
        const utxos = Array.from({ length: 4 }, (_, index) => utxoAt(0, index, 30_000, 3_339_230, `1${index}`));
        const { rpc, sent } = broadcastingRpc(utxos);

        // Four inputs make four logical actions: 20,000 zats at 5,000 each.
        await expect(sendZec(rpc, ACCOUNT, 'mainnet', DESTINATION, 0.0009)).resolves.toEqual({ txid: 'broadcast-txid', fee: 0.0002 });

        const tx = verifiedTransaction(sent[0], utxos);
        expect(outputsOf(tx).reduce((total: number, output: any) => total + output.value, 0)).toBe(120_000 - 20_000);
    });

    it('charges a fee rate above the conventional fee when the caller asks for one', async () => {
        const utxo = utxoAt(0, 0, 500_000);
        const { rpc, sent } = broadcastingRpc([utxo]);

        // 80 + 150 + 34 + 34 bytes at 100 zats each.
        await expect(sendZec(rpc, ACCOUNT, 'mainnet', DESTINATION, 0.001, 100)).resolves.toEqual({ txid: 'broadcast-txid', fee: 0.000298 });
        verifiedTransaction(sent[0], [utxo]);
    });

    it('adds change below the dust limit to the fee instead of creating an output', async () => {
        const utxo = utxoAt(0, 0, 110_500);
        const { rpc, sent } = broadcastingRpc([utxo]);

        await expect(sendZec(rpc, ACCOUNT, 'mainnet', DESTINATION, 0.001)).resolves.toEqual({ txid: 'broadcast-txid', fee: 0.000105 });

        expect(outputsOf(verifiedTransaction(sent[0], [utxo]))).toEqual([{ address: DESTINATION, value: 100_000 }]);
    });

    it('takes the fee out of the amount when asked to', async () => {
        const utxo = utxoAt(0, 0, 100_000);
        const { rpc, sent } = broadcastingRpc([utxo]);

        await expect(sendZec(rpc, ACCOUNT, 'mainnet', DESTINATION, 0.001, undefined, true)).resolves.toEqual({ txid: 'broadcast-txid', fee: 0.0001 });

        expect(outputsOf(verifiedTransaction(sent[0], [utxo]))).toEqual([{ address: DESTINATION, value: 90_000 }]);
    });

    it('refuses when the confirmed UTXOs do not cover the amount and fee', async () => {
        const { rpc, sent } = broadcastingRpc([utxoAt(0, 0, 50_000), utxoAt(0, 1, 50_000, 3_339_230, '02')]);

        await expect(sendZec(rpc, ACCOUNT, 'mainnet', DESTINATION, 0.001)).rejects.toThrow('Insufficient confirmed transparent Zcash funds');
        expect(sent).toEqual([]);
    });

    it('refuses to take a fee larger than the amount out of it', async () => {
        const { rpc, sent } = broadcastingRpc([utxoAt(0, 0, 5_000)]);

        await expect(sendZec(rpc, ACCOUNT, 'mainnet', DESTINATION, 0.00005, undefined, true)).rejects.toThrow('Insufficient confirmed transparent Zcash funds');
        expect(sent).toEqual([]);
    });

    it('refuses when there are no confirmed UTXOs', async () => {
        const { rpc, sent } = broadcastingRpc([utxoAt(0, 0, 900_000, 0)]);

        await expect(anchorData(rpc, ACCOUNT, 'mainnet', 'hello')).rejects.toThrow('No confirmed transparent Zcash UTXOs available');
        expect(sent).toEqual([]);
    });

    it('refuses to spend a UTXO at an address outside the tracked range', async () => {
        const outside = fixtureUtxo(DESTINATION, 'mainnet', { zats: 50_000, txid: '01'.repeat(32), outputIndex: 0, height: 3_339_230 });
        const { rpc, sent } = broadcastingRpc([outside]);

        await expect(anchorData(rpc, ACCOUNT, 'mainnet', 'hello')).rejects.toThrow(`UTXO address ${DESTINATION} is not in the tracked wallet range`);
        expect(sent).toEqual([]);
    });

    it('refuses an amount that rounds to zero zats', async () => {
        const { rpc } = broadcastingRpc([utxoAt(0, 0, 50_000)]);

        await expect(sendZec(rpc, ACCOUNT, 'mainnet', DESTINATION, 0.000000001)).rejects.toThrow('Amount must be greater than zero');
    });

    it('reads UTXO values from valueZat and zatoshis as well as satoshis', async () => {
        const { satoshis: _a, ...first } = utxoAt(0, 0, 0);
        const { satoshis: _b, ...second } = utxoAt(0, 1, 0, 3_339_230, '02');
        const { rpc } = broadcastingRpc([{ ...first, valueZat: 7 }, { ...second, zatoshis: 9 }]);

        await expect(getUtxos(rpc, ACCOUNT, 'mainnet', 1)).resolves.toMatchObject([{ zats: 7 }, { zats: 9 }]);
    });

    it('passes the node\'s refusal of a broadcast on unchanged', async () => {
        const { rpc } = broadcastingRpc([utxoAt(0, 0, 50_000)], {
            sendrawtransaction: new Error('16: bad-txns-inputs-missingorspent'),
        });

        await expect(anchorData(rpc, ACCOUNT, 'mainnet', 'hello')).rejects.toThrow('16: bad-txns-inputs-missingorspent');
    });

    describe('the spend check', () => {
        async function anchored() {
            const utxo = utxoAt(0, 0, 50_000);
            const { rpc, sent } = broadcastingRpc([utxo]);
            await anchorData(rpc, ACCOUNT, 'mainnet', 'hello');
            expect(spendProblem(sent[0], [utxo], 'mainnet', NODE_BRANCH)).toBeUndefined();
            return { utxo, tx: parseTransaction(sent[0], 'mainnet') };
        }

        it('fails an input signed by another child key of the wallet', async () => {
            const { utxo, tx } = await anchored();
            const wrong = deriveChildKey(ACCOUNT, 0, 1);

            resignInput(tx, 0, utxo, NODE_BRANCH, wrong.privateKey!, wrong.publicKey!);

            expect(spendProblem(tx, [utxo], 'mainnet', NODE_BRANCH))
                .toBe(`input 0 is signed by a key that does not match ${utxo.address}`);
        });

        it('fails an input whose signature was made by another key than the one it gives', async () => {
            const { utxo, tx } = await anchored();
            const right = deriveChildKey(ACCOUNT, 0, 0);
            const wrong = deriveChildKey(ACCOUNT, 0, 1);

            resignInput(tx, 0, utxo, NODE_BRANCH, wrong.privateKey!, right.publicKey!);

            expect(spendProblem(tx, [utxo], 'mainnet', NODE_BRANCH)).toBe('input 0 has a signature that does not verify');
        });

        it('fails a transaction with fewer inputs than expected, or none', async () => {
            const { utxo, tx } = await anchored();
            const other = utxoAt(0, 1, 50_000, 3_339_230, '02');

            expect(spendProblem(tx, [utxo, other], 'mainnet', NODE_BRANCH)).toBe('1 inputs, expected 2');
            tx.ins = [];
            expect(spendProblem(tx, [], 'mainnet', NODE_BRANCH)).toBeUndefined();
            expect(spendProblem(tx, [utxo], 'mainnet', NODE_BRANCH)).toBe('0 inputs, expected 1');
        });

        it('fails an input that spends an outpoint other than the expected UTXO', async () => {
            const { tx } = await anchored();
            const elsewhere = utxoAt(0, 0, 50_000, 3_339_230, '09');

            expect(spendProblem(tx, [elsewhere], 'mainnet', NODE_BRANCH))
                .toBe(`input 0 spends ${'01'.repeat(32)}:0, which is not an expected UTXO`);
        });

        it('checks with the wallet\'s own @bitgo/utxo-lib and @scure/bip32', () => {
            const own = path.join(WALLET_DIR, 'node_modules') + path.sep;

            expect(walletRequire.resolve('@bitgo/utxo-lib').startsWith(own)).toBe(true);
            expect(walletRequire.resolve('@scure/bip32').startsWith(own)).toBe(true);
        });
    });

    it('signs a testnet transaction for the testnet network', async () => {
        const account = deriveAccountKey(TEST_MNEMONIC, 'testnet');
        const utxo = fixtureUtxo(deriveTransparentAddress(account, 'testnet', 0, 0), 'testnet', {
            zats: 50_000,
            txid: '01'.repeat(32),
            outputIndex: 0,
            height: 3_339_230,
        });
        const sent: string[] = [];
        const rpc = createRpcMock({
            getaddressutxos: [utxo],
            sendrawtransaction: (params?: any[]) => {
                sent.push(params?.[0]);
                return 'testnet-txid';
            },
        });

        await expect(anchorData(rpc, account, 'testnet', 'hello')).resolves.toEqual({ txid: 'testnet-txid', fee: 0.0001 });

        expect(spendProblem(sent[0], [utxo], 'testnet', NODE_BRANCH)).toBeUndefined();
        const tx = parseTransaction(sent[0], 'testnet');
        expect(utxolib.address.fromOutputScript(tx.outs[1].script, utxolib.networks.zcashTest))
            .toBe(deriveTransparentAddress(account, 'testnet', 1, 0));
    });
});
