import { jest } from '@jest/globals';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// BIP-39 test mnemonic (DO NOT use for real funds). The address and key at
// m/44'/461'/0'/0/0 were computed with ethers' HDNodeWallet, independently of
// the wallet's own derivation.
const TEST_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const ADDRESS = '0x64e8dbc7ec95c855ed84e7e3e6700f666dc7d23f';
const PRIVATE_KEY = '0xe1808079c6734eff9a187c917455dc1b2c70385e13f1cd6cecc94978e57f7f76';
const OTHER_MNEMONIC = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const ROOT_CID = 'bafyreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy';
const CAR = Buffer.from('a CAR file of the operation');

// What executeUpload returns: the SDK's copies carry bigint IDs.
const copy = (providerId: bigint, role: string) => ({
    providerId, dataSetId: providerId * 10n, pieceId: 7n, role, retrievalUrl: `https://sp${providerId}.test/piece/bafkzcibpiece`, isNewDataSet: false,
});
const stored = (providerId: bigint, role: string) => ({
    providerId: String(providerId), dataSetId: String(providerId * 10n), pieceId: '7', role, retrievalUrl: `https://sp${providerId}.test/piece/bafkzcibpiece`,
});
const uploadResult = (extra: Record<string, unknown> = {}) => ({
    pieceCid: 'bafkzcibpiece', network: 'calibration', ipniValidated: true,
    complete: true, copies: [copy(4n, 'primary'), copy(9n, 'secondary')], failedAttempts: [], ...extra,
});
const bothCopies = [stored(4n, 'primary'), stored(9n, 'secondary')];

// The Filecoin SDK is not a root dependency, so it is replaced as a whole: the
// wallet's own code runs against these stand-ins for Synapse and its helpers.
const mainnet = { id: 314, name: 'mainnet' };
const calibration = { id: 314159, name: 'calibration' };
const initializeSynapse = jest.fn<(config: any, logger: any) => Promise<any>>();
const checkUploadReadiness = jest.fn<(options: any) => Promise<any>>();
const executeUpload = jest.fn<(synapse: any, stream: ReadableStream<Uint8Array>, root: any, options: any) => Promise<any>>();
const getPaymentStatus = jest.fn<(synapse: any) => Promise<any>>();

const sdk: Record<string, () => object> = {
    'filecoin-pin': () => ({ initializeSynapse, checkUploadReadiness, executeUpload }),
    'filecoin-pin/core/synapse': () => ({ mainnet, calibration }),
    'filecoin-pin/core/payments': () => ({ getPaymentStatus }),
};
for (const [name, factory] of Object.entries(sdk)) {
    // Jest 29 looks an ES module's virtual mock up in the CommonJS registry of
    // virtual mocks, so each name is registered there as well.
    jest.mock(name, factory, { virtual: true });
    jest.unstable_mockModule(name, factory, { virtual: true });
}

// A stand-in for Kubo's /api/v0/dag/export.
let ipfs: Server;
let exported: { url: string; method: string }[] = [];
let answer: (req: IncomingMessage, res: ServerResponse) => void;

function exportCar(_req: IncomingMessage, res: ServerResponse) {
    res.writeHead(200, { 'Content-Type': 'application/vnd.ipld.car' });
    res.end(CAR);
}

// Each pin writes its CAR file to os.tmpdir() under the request ID, which the
// test fixes so that it can check that exact file. Jest gives a test its own
// copy of process.env, so TMPDIR cannot point os.tmpdir() elsewhere.
const crypto = await import('node:crypto');
let requestid = '';
jest.unstable_mockModule('node:crypto', () => ({ ...crypto, default: crypto, randomUUID: () => requestid }));

function carPath() {
    return join(tmpdir(), `archon-filecoin-${requestid}.car`);
}

beforeAll(async () => {
    ipfs = createServer((req, res) => {
        exported.push({ url: req.url ?? '', method: req.method ?? '' });
        answer(req, res);
    });
    ipfs.listen(0, '127.0.0.1');
    await new Promise(resolve => ipfs.once('listening', resolve));
});

afterAll(async () => {
    await new Promise(resolve => ipfs.close(resolve));
});

const MODULE = '../../services/mediators/filecoin-wallet/src/filecoin-pin.ts';

// Imports a fresh copy of the wallet module, which reads its configuration
// from the environment when it is loaded.
async function load(env: Record<string, string | undefined> = {}) {
    const { port } = ipfs.address() as AddressInfo;
    const saved = { ...process.env };
    Object.assign(process.env, {
        ARCHON_FIL_NETWORK: 'calibration',
        ARCHON_FIL_RPC_URL: '',
        ARCHON_IPFS_API_URL: `http://127.0.0.1:${port}/api/v0`,
        ARCHON_WALLET_FIL_DERIVATION_PATH: "m/44'/461'/0'/0/0",
        LOG_LEVEL: 'silent',
    });
    for (const [key, value] of Object.entries(env)) {
        if (value === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = value;
        }
    }
    jest.resetModules();
    try {
        return await import(MODULE);
    } finally {
        process.env = saved;
    }
}

function synapse(transaction?: object) {
    return {
        storage: {
            prepare: jest.fn(async (_options: { dataSize: bigint }) => (transaction ? { transaction } : {})),
        },
    };
}



beforeEach(() => {
    requestid = crypto.randomUUID();
    exported = [];
    answer = exportCar;
    initializeSynapse.mockReset();
    checkUploadReadiness.mockReset().mockResolvedValue({ status: 'ready', validation: {} });
    executeUpload.mockReset().mockResolvedValue(uploadResult());
    getPaymentStatus.mockReset();
});

describe('filecoin wallet keys', () => {
    it('refuses to report an address before it is configured', async () => {
        const wallet = await load();
        expect(() => wallet.getWalletAddress()).toThrow('Filecoin wallet not configured');
    });

    it('derives the known address and signs with the known key', async () => {
        const wallet = await load();
        initializeSynapse.mockResolvedValue(synapse());

        expect(wallet.configureWallet(TEST_MNEMONIC)).toBe(ADDRESS);
        expect(wallet.getWalletAddress()).toBe(ADDRESS);

        getPaymentStatus.mockResolvedValue({});
        await wallet.getPaymentInfo();
        expect(initializeSynapse).toHaveBeenCalledWith({ privateKey: PRIVATE_KEY, chain: calibration }, expect.anything());
    });

    it('uses the configured derivation path', async () => {
        const wallet = await load({ ARCHON_WALLET_FIL_DERIVATION_PATH: "m/44'/461'/0'/0/1" });
        expect(wallet.configureWallet(TEST_MNEMONIC)).not.toBe(ADDRESS);
    });
});

describe('filecoin wallet Synapse client', () => {
    it('is not created before a wallet is configured', async () => {
        const wallet = await load();

        await expect(wallet.getPaymentInfo()).rejects.toThrow('Filecoin wallet not configured');
        expect(initializeSynapse).not.toHaveBeenCalled();
    });

    it('is created once on the configured chain and RPC, and again after the wallet changes', async () => {
        const wallet = await load({ ARCHON_FIL_NETWORK: 'mainnet', ARCHON_FIL_RPC_URL: 'https://rpc.example/v1' });
        initializeSynapse.mockImplementation(async () => synapse());
        getPaymentStatus.mockResolvedValue({});

        wallet.configureWallet(TEST_MNEMONIC);
        await wallet.getPaymentInfo();
        await wallet.getPaymentInfo();
        expect(initializeSynapse).toHaveBeenCalledTimes(1);
        expect(initializeSynapse).toHaveBeenCalledWith({ privateKey: PRIVATE_KEY, chain: mainnet, rpcUrl: 'https://rpc.example/v1' }, expect.anything());

        wallet.configureWallet(OTHER_MNEMONIC);
        await wallet.getPaymentInfo();
        expect(initializeSynapse).toHaveBeenCalledTimes(2);
        expect(initializeSynapse.mock.calls[1][0].privateKey).not.toBe(PRIVATE_KEY);
    });

    it('passes on a failure to create the client', async () => {
        const wallet = await load();
        initializeSynapse.mockRejectedValue(new Error('RPC unreachable'));
        wallet.configureWallet(TEST_MNEMONIC);

        await expect(wallet.getPaymentInfo()).rejects.toThrow('RPC unreachable');
    });
});

describe('filecoin wallet payment status', () => {
    it('reports FIL and USDFC balances with every bigint as a string', async () => {
        const wallet = await load();
        const client = synapse();
        initializeSynapse.mockResolvedValue(client);
        getPaymentStatus.mockResolvedValue({
            network: 'calibration',
            chainId: 314159,
            address: ADDRESS,
            filBalance: 5_000_000_000_000_000_000n,
            walletUsdfcBalance: 7_000_000_000_000_000_000n,
            filecoinPayBalance: 0n,
            currentAllowances: { rateAllowance: 10n, lockupAllowance: 20n, isApproved: true, history: [1n, 2n] },
            note: null,
        });
        wallet.configureWallet(TEST_MNEMONIC);

        await expect(wallet.getPaymentInfo()).resolves.toEqual({
            network: 'calibration',
            chainId: 314159,
            address: ADDRESS,
            filBalance: '5000000000000000000',
            walletUsdfcBalance: '7000000000000000000',
            filecoinPayBalance: '0',
            currentAllowances: { rateAllowance: '10', lockupAllowance: '20', isApproved: true, history: ['1', '2'] },
            note: null,
            derivationPath: "m/44'/461'/0'/0/0",
        });
        expect(getPaymentStatus).toHaveBeenCalledWith(client);
    });

    it('passes on a failure to read the payment status', async () => {
        const wallet = await load();
        initializeSynapse.mockResolvedValue(synapse());
        getPaymentStatus.mockRejectedValue(new Error('USDFC contract call failed'));
        wallet.configureWallet(TEST_MNEMONIC);

        await expect(wallet.getPaymentInfo()).rejects.toThrow('USDFC contract call failed');
    });
});

describe('filecoin wallet pinning', () => {
    async function configured(transaction?: object) {
        const wallet = await load();
        const client = synapse(transaction);
        initializeSynapse.mockResolvedValue(client);
        wallet.configureWallet(TEST_MNEMONIC);
        return { wallet, client };
    }

    it('exports the CID as a CAR and uploads it with its fingerprint and registry', async () => {
        const { wallet, client } = await configured();
        let uploaded = Buffer.alloc(0);
        let written = false;
        executeUpload.mockImplementation(async (_synapse, stream) => {
            written = existsSync(carPath());
            for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
                uploaded = Buffer.concat([uploaded, Buffer.from(chunk)]);
            }
            return uploadResult();
        });

        const result = await wallet.pinCid(ROOT_CID, 'fingerprint-1', 'pin');

        expect(exported).toEqual([{ method: 'POST', url: `/api/v0/dag/export?arg=${ROOT_CID}` }]);
        expect(client.storage.prepare).toHaveBeenCalledWith({ dataSize: BigInt(CAR.length) });
        expect(checkUploadReadiness).toHaveBeenCalledWith({ synapse: client, fileSize: CAR.length });
        expect(uploaded).toEqual(CAR);

        const [, , root, options] = executeUpload.mock.calls[0];
        expect(root.toString()).toBe(ROOT_CID);
        expect(options).toEqual({
            logger: expect.anything(),
            contextId: result.requestid,
            pieceMetadata: { archonCid: ROOT_CID, archonFingerprint: 'fingerprint-1', archonRegistry: 'pin' },
        });
        expect(result).toEqual({
            requestid: expect.stringMatching(/^[0-9a-f-]{36}$/),
            status: 'pinned',
            cid: ROOT_CID,
            fingerprint: 'fingerprint-1',
            registry: 'pin',
            filecoin: { pieceCid: 'bafkzcibpiece', network: 'calibration', ipniValidated: true, complete: true, copies: bothCopies },
        });
        expect(result.requestid).toBe(requestid);
        expect(written).toBe(true);
        expect(existsSync(carPath())).toBe(false);
    });

    it('leaves the fingerprint and registry out of the piece metadata when there are none', async () => {
        const { wallet } = await configured();
        executeUpload.mockResolvedValue(uploadResult({ ipniValidated: undefined }));

        const result = await wallet.pinCid(ROOT_CID);

        expect(executeUpload.mock.calls[0][3].pieceMetadata).toEqual({ archonCid: ROOT_CID });
        expect(result.filecoin).toEqual({ pieceCid: 'bafkzcibpiece', network: 'calibration', ipniValidated: false, complete: true, copies: bothCopies });
        expect(result.fingerprint).toBeUndefined();
        expect(result.registry).toBeUndefined();
    });

    it('reports an upload that stored fewer copies than requested, with the copies that failed', async () => {
        const { wallet } = await configured();
        executeUpload.mockResolvedValue(uploadResult({
            complete: false,
            copies: [copy(4n, 'primary')],
            failedAttempts: [{ providerId: 9n, role: 'secondary', error: 'commit timed out', explicit: false }],
        }));

        const result = await wallet.pinCid(ROOT_CID, 'fingerprint-2');

        expect(result.status).toBe('pinned');
        expect(result.filecoin).toEqual({
            pieceCid: 'bafkzcibpiece',
            network: 'calibration',
            ipniValidated: true,
            complete: false,
            copies: [stored(4n, 'primary')],
            failed: [{ providerId: '9', role: 'secondary', error: 'commit timed out' }],
        });
        expect(JSON.parse(JSON.stringify(result))).toEqual(result);
    });

    it('reports a failed attempt that another provider replaced in a complete upload', async () => {
        const { wallet } = await configured();
        executeUpload.mockResolvedValue(uploadResult({
            failedAttempts: [{ providerId: 7n, role: 'secondary', error: 'provider unreachable', explicit: false }],
        }));

        const result = await wallet.pinCid(ROOT_CID);

        expect(result.filecoin.complete).toBe(true);
        expect(result.filecoin.copies).toEqual(bothCopies);
        expect(result.filecoin.failed).toEqual([{ providerId: '7', role: 'secondary', error: 'provider unreachable' }]);
    });

    it('funds Filecoin Pay first when the upload needs a deposit, and reports the submitted transaction', async () => {
        const execute = jest.fn(async ({ onHash }: { onHash: (hash: string) => void }) => {
            onHash('0xsubmitted');
            return { hash: '0xreturned' };
        });
        const { wallet } = await configured({ execute, depositAmount: 1_000n, includesApproval: true });

        const result = await wallet.pinCid(ROOT_CID);

        expect(execute).toHaveBeenCalledTimes(1);
        expect(result.filecoin.depositTx).toBe('0xsubmitted');
    });

    it('reports the returned transaction when no hash was announced', async () => {
        const execute = jest.fn(async () => ({ hash: '0xreturned' }));
        const { wallet } = await configured({ execute, depositAmount: 1_000n, includesApproval: false });

        const result = await wallet.pinCid(ROOT_CID);

        expect(result.filecoin.depositTx).toBe('0xreturned');
    });

    it('refuses to upload when the payment is not ready, and removes the CAR file', async () => {
        const { wallet } = await configured();
        checkUploadReadiness.mockResolvedValue({ status: 'blocked', validation: { errorMessage: 'insufficient USDFC deposit' } });
        await expect(wallet.pinCid(ROOT_CID)).rejects.toThrow('Filecoin payment not ready: insufficient USDFC deposit');

        expect(executeUpload).not.toHaveBeenCalled();
        expect(existsSync(carPath())).toBe(false);
    });

    it('says the balance is insufficient when a blocked upload gives no reason', async () => {
        const { wallet } = await configured();
        checkUploadReadiness.mockResolvedValue({ status: 'blocked', validation: {} });

        await expect(wallet.pinCid(ROOT_CID)).rejects.toThrow('Filecoin payment not ready: insufficient balance');
    });

    it('passes on a failed CAR export without writing a file', async () => {
        const { wallet } = await configured();
        answer = (_req, res) => {
            res.writeHead(500);
            res.end('dag export failed');
        };
        await expect(wallet.pinCid(ROOT_CID)).rejects.toThrow('Request failed with status code 500');

        expect(initializeSynapse).not.toHaveBeenCalled();
        expect(existsSync(carPath())).toBe(false);
    });

    it('encodes the CID in the export request', async () => {
        const { wallet } = await configured();

        await expect(wallet.pinCid('not a cid/../x')).rejects.toThrow();

        expect(exported[0].url).toBe('/api/v0/dag/export?arg=not%20a%20cid%2F..%2Fx');
    });

    it('removes the CAR file when the CID cannot be parsed', async () => {
        const { wallet } = await configured();
        await expect(wallet.pinCid('not-a-cid')).rejects.toThrow();

        expect(executeUpload).not.toHaveBeenCalled();
        expect(existsSync(carPath())).toBe(false);
    });

    it('removes the CAR file when the upload fails', async () => {
        const { wallet } = await configured();
        executeUpload.mockRejectedValue(new Error('storage provider refused the piece'));
        await expect(wallet.pinCid(ROOT_CID)).rejects.toThrow('storage provider refused the piece');

        expect(existsSync(carPath())).toBe(false);
    });

    it('refuses to pin before a wallet is configured', async () => {
        const wallet = await load();

        await expect(wallet.pinCid(ROOT_CID)).rejects.toThrow('Filecoin wallet not configured');
    });
});
