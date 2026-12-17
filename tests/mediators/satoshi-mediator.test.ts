import { jest } from '@jest/globals';
import { createHash } from 'node:crypto';
import { CID } from 'multiformats/cid';
import { create as digestOf } from 'multiformats/hashes/digest';
import promClient from 'prom-client';
import CipherNode from '@didcid/cipher/node';
import AbstractDB from '../../services/mediators/satoshi/src/db/abstract-db.ts';
import type { MediatorDb } from '../../services/mediators/satoshi/src/types.ts';

// The metrics server is the only part of the mediator that opens a socket, so
// express is replaced by an app that records its routes and never listens.
const routes: Record<string, (req: unknown, res: any) => Promise<void> | void> = {};
const app = {
    get: jest.fn((path: string, handler: (req: unknown, res: any) => Promise<void> | void) => {
        routes[path] = handler;
    }),
    listen: jest.fn((_port: number, onListening: () => void) => {
        onListening();
        return { on: jest.fn() };
    }),
};
jest.unstable_mockModule('express', () => ({ default: () => app }));

const mediator = await import('../../services/mediators/satoshi/src/satoshi-mediator.ts');

// --- Raw Bitcoin transactions and blocks ---

function le32(value: number): Buffer {
    const buffer = Buffer.alloc(4);
    buffer.writeUInt32LE(value);
    return buffer;
}

function varint(value: number): Buffer {
    if (value < 0xfd) {
        return Buffer.from([value]);
    }
    const buffer = Buffer.alloc(3);
    buffer[0] = 0xfd;
    buffer.writeUInt16LE(value, 1);
    return buffer;
}

function push(data: Buffer): Buffer {
    if (data.length <= 0x4b) {
        return Buffer.concat([Buffer.from([data.length]), data]);
    }
    if (data.length <= 0xff) {
        return Buffer.concat([Buffer.from([0x4c, data.length]), data]);
    }
    const length = Buffer.alloc(2);
    length.writeUInt16LE(data.length);
    return Buffer.concat([Buffer.from([0x4d]), length, data]);
}

function opReturn(...data: (string | Buffer)[]): Buffer {
    return Buffer.concat([Buffer.from([0x6a]), ...data.map(item => push(Buffer.isBuffer(item) ? item : Buffer.from(item)))]);
}

const P2WPKH = Buffer.concat([Buffer.from([0x00, 0x14]), Buffer.alloc(20, 7)]);

function sha256d(data: Buffer): Buffer {
    return createHash('sha256').update(createHash('sha256').update(data).digest()).digest();
}

// A transaction with one input and the given output scripts; with a witness,
// in the segwit serialization, whose txid still hashes the form without it.
function transaction(outputs: Buffer[], witness?: Buffer[]): { raw: Buffer; txid: string } {
    const version = le32(2);
    const vin = Buffer.concat([varint(1), Buffer.alloc(32, 1), le32(0), varint(0), le32(0xffffffff)]);
    const vout = Buffer.concat([
        varint(outputs.length),
        ...outputs.map(script => Buffer.concat([Buffer.alloc(8), varint(script.length), script])),
    ]);
    const locktime = le32(0);
    const base = Buffer.concat([version, vin, vout, locktime]);
    const txid = Buffer.from(sha256d(base)).reverse().toString('hex');

    if (!witness) {
        return { raw: base, txid };
    }

    const stack = Buffer.concat([varint(witness.length), ...witness.map(item => Buffer.concat([varint(item.length), item]))]);
    return { raw: Buffer.concat([version, Buffer.from([0x00, 0x01]), vin, vout, stack, locktime]), txid };
}

function block(txs: Buffer[], count: Buffer = varint(txs.length)): string {
    return Buffer.concat([Buffer.alloc(80), count, ...txs]).toString('hex');
}

function didOf(text: string): string {
    return `did:cid:${CID.create(1, 0x0200, digestOf(0x12, createHash('sha256').update(text).digest())).toString()}`;
}

const BATCH = didOf('batch');
const OTHER_BATCH = didOf('other batch');

// --- Fakes ---

class MemoryDb extends AbstractDB {
    stored: MediatorDb | null;

    constructor(initial?: Partial<MediatorDb>) {
        super();
        this.stored = initial ? JSON.parse(JSON.stringify({ ...this.defaultDb(), ...initial })) : null;
    }

    async loadDb(): Promise<MediatorDb | null> {
        return this.stored ? JSON.parse(JSON.stringify(this.stored)) : null;
    }

    async saveDb(db: MediatorDb): Promise<boolean> {
        this.stored = JSON.parse(JSON.stringify(db));
        return true;
    }

    get db(): MediatorDb {
        return this.stored!;
    }
}

function baseConfig(overrides: Record<string, unknown> = {}): any {
    return {
        nodeID: 'node',
        adminApiKey: 'admin-key',
        gatekeeperURL: 'http://gatekeeper:4224',
        keymasterURL: 'http://keymaster:4226',
        walletURL: 'http://wallet:4240',
        chain: 'BTC:mainnet',
        network: 'bitcoin',
        host: 'bitcoind',
        port: 8332,
        importInterval: 1,
        exportInterval: 10,
        feeConf: 1,
        feeMax: 0.00002,
        feeFallback: 10,
        feeOracleUrl: '',
        rbfEnabled: true,
        startBlock: 100,
        reorgDepth: 6,
        reimport: false,
        db: 'json',
        dbName: 'BTC-mainnet',
        metricsPort: 4234,
        ...overrides,
    };
}

function fakeGatekeeper() {
    return {
        connect: jest.fn(async () => {}),
        listRegistries: jest.fn(async () => ['hyperswarm', 'BTC:mainnet']),
        getQueue: jest.fn(async (_registry: string): Promise<unknown[]> => []),
        addJSON: jest.fn(async (op: unknown) => `cid-${JSON.stringify(op)}`),
        clearQueue: jest.fn(async (_registry: string, _operations: unknown[]) => true),
        getGenesis: jest.fn(async (_did: string): Promise<any> => ({ didDocumentData: { batch: { version: 1, ops: ['cid1', 'cid2'] } } })),
        importBatchByCids: jest.fn(async (_cids: string[], _metadata: unknown): Promise<any> => ({ queued: 1, processed: 1, rejected: 0, total: 1 })),
        processEvents: jest.fn(async (): Promise<any> => ({ busy: false, added: 1, merged: 0, rejected: 0, pending: 0 })),
        getBlock: jest.fn(async (_registry: string, _height?: number): Promise<any> => null),
        addBlock: jest.fn(async (_registry: string, _block: unknown) => true),
        rewindRegistry: jest.fn(async (_registry: string, _from: number) => true),
    };
}

function fakeKeymaster() {
    return {
        connect: jest.fn(async () => {}),
        createAsset: jest.fn(async (_data: unknown, _options: unknown) => BATCH),
    };
}

function fakeBtc() {
    return {
        getBlockCount: jest.fn(async () => 900),
        getBlockHash: jest.fn(async (height: number) => `hash${height}`),
        getBlockHeader: jest.fn(async (_hash: string): Promise<any> => ({ time: 1_700_000_000, confirmations: 1, nTx: 1 })),
        getBlock: jest.fn(async (_hash: string, _verbosity?: number): Promise<any> => block([transaction([P2WPKH]).raw])),
        estimateSmartFee: jest.fn(async (_target: number, _mode?: string): Promise<any> => ({ feerate: 0.00003614, blocks: 1 })),
        getMempoolEntry: jest.fn(async (_txid: string): Promise<any> => undefined),
        getMempoolInfo: jest.fn(async () => ({ incrementalrelayfee: 0.00001, minrelaytxfee: 0.00001, mempoolminfee: 0.00001 })),
        getBlockchainInfo: jest.fn(async (): Promise<unknown> => ({ blocks: 900 })),
    };
}

// The wallet service and the fee oracle, as axios sees them.
function fakeHttp() {
    const wallet = {
        balance: 0.001 as number | Error,
        address: 'bc1qfunding',
        transactions: {} as Record<string, { confirmations: number } | Error>,
        anchor: (_body: any): any => ({ txid: 'tx1' }),
        bumpFee: (_body: any): any => ({ txid: 'tx2' }),
        oracle: { fastestFee: 20, halfHourFee: 12, hourFee: 6 } as Record<string, number> | Error,
    };

    const get = jest.fn(async (url: string, _options?: unknown): Promise<any> => {
        if (url.endsWith('/api/v1/wallet/balance')) {
            if (wallet.balance instanceof Error) throw wallet.balance;
            return { data: { balance: wallet.balance, unconfirmed_balance: 0 } };
        }
        if (url.endsWith('/api/v1/wallet/address')) {
            return { data: { address: wallet.address } };
        }
        const tx = url.match(/\/api\/v1\/wallet\/transaction\/(.+)$/);
        if (tx) {
            const found = wallet.transactions[tx[1]];
            if (!found || found instanceof Error) throw found ?? new Error('Request failed with status code 404');
            return { data: found };
        }
        if (url === 'https://oracle.example/fees') {
            if (wallet.oracle instanceof Error) throw wallet.oracle;
            return { data: wallet.oracle };
        }
        throw new Error(`unexpected GET ${url}`);
    });

    const post = jest.fn(async (url: string, body: any, _options?: unknown): Promise<any> => {
        if (url.endsWith('/api/v1/wallet/anchor')) {
            return { data: wallet.anchor(body) };
        }
        if (url.endsWith('/api/v1/wallet/bump-fee')) {
            return { data: wallet.bumpFee(body) };
        }
        throw new Error(`unexpected POST ${url}`);
    });

    return { wallet, axios: { get, post } };
}

interface Setup {
    config: any;
    db: MemoryDb;
    gatekeeper: ReturnType<typeof fakeGatekeeper>;
    keymaster: ReturnType<typeof fakeKeymaster>;
    btc: ReturnType<typeof fakeBtc>;
    fallback?: ReturnType<typeof fakeBtc>;
    http: ReturnType<typeof fakeHttp>;
    openPersister: jest.Mock<() => Promise<MemoryDb>>;
}

function setup(options: { config?: Record<string, unknown>; db?: Partial<MediatorDb> | null; fallback?: boolean } = {}): Setup {
    const config = baseConfig(options.config);
    const db = new MemoryDb(options.db === null ? undefined : (options.db ?? {}));
    const gatekeeper = fakeGatekeeper();
    const keymaster = fakeKeymaster();
    const btc = fakeBtc();
    const fallback = options.fallback ? fakeBtc() : undefined;
    const http = fakeHttp();
    const openPersister = jest.fn(async () => db);

    mediator.configure({
        config,
        cipher: new CipherNode(),
        gatekeeper: gatekeeper as any,
        keymaster: keymaster as any,
        btcClient: btc as any,
        fallbackBtcClient: fallback as any,
        axios: http.axios as any,
        openPersister,
        persister: db,
    });

    return { config, db, gatekeeper, keymaster, btc, fallback, http, openPersister };
}

async function metric(name: string): Promise<number> {
    const found = promClient.register.getSingleMetric(name);
    const { values } = await found!.get();
    return values.reduce((sum, value) => sum + value.value, 0);
}

let logs: string[];

beforeEach(() => {
    logs = [];
    const record = (...args: unknown[]) => {
        logs.push(args.map(arg => (typeof arg === 'string' ? arg : String(arg))).join(' '));
    };
    jest.spyOn(console, 'log').mockImplementation(record);
    jest.spyOn(console, 'warn').mockImplementation(record);
    jest.spyOn(console, 'error').mockImplementation(record);
});

afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllTimers();
    jest.useRealTimers();
});

function logged(text: string): boolean {
    return logs.some(line => line.includes(text));
}

describe('parseRawBlockTransactions', () => {
    it('reads each transaction id and its OP_RETURN pushes', () => {
        const legacy = transaction([P2WPKH, opReturn(BATCH)]);
        const segwit = transaction([opReturn(Buffer.alloc(80, 0xab))], [Buffer.alloc(72, 1), Buffer.alloc(33, 2)]);
        const large = transaction([opReturn(Buffer.alloc(300, 0xcd))]);

        const txs = mediator.parseRawBlockTransactions(block([legacy.raw, segwit.raw, large.raw]));

        expect(txs).toEqual([
            { txid: legacy.txid, opReturns: [Buffer.from(BATCH).toString('hex')] },
            { txid: segwit.txid, opReturns: ['ab'.repeat(80)] },
            { txid: large.txid, opReturns: ['cd'.repeat(300)] },
        ]);
    });

    it('stops reading an OP_RETURN at an opcode that pushes nothing or a push that overruns the script', () => {
        const opcode = transaction([Buffer.from([0x6a, 0x02, 0x61, 0x62, 0x51, 0x01, 0x63])]);
        const overrun = transaction([Buffer.from([0x6a, 0x02, 0x61, 0x62, 0x05, 0x63])]);

        expect(mediator.parseRawBlockTransactions(block([opcode.raw, overrun.raw])).map(tx => tx.opReturns))
            .toEqual([['6162'], ['6162']]);
    });

    it('reads the transaction count in each varint width', () => {
        const tx = transaction([opReturn('x')]).raw;
        const four = Buffer.from([0xfe, 1, 0, 0, 0]);
        const eight = Buffer.from([0xff, 1, 0, 0, 0, 0, 0, 0, 0]);

        expect(mediator.parseRawBlockTransactions(block([tx], four))).toHaveLength(1);
        expect(mediator.parseRawBlockTransactions(block([tx], eight))).toHaveLength(1);
    });

    it('refuses a count it cannot represent and a block that ends early', () => {
        const huge = Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);

        expect(() => mediator.parseRawBlockTransactions(block([], huge))).toThrow('exceeds safe JavaScript integer range');
        expect(() => mediator.parseRawBlockTransactions(Buffer.alloc(80).toString('hex'))).toThrow('Unexpected end of block');
    });
});

describe('scanning blocks', () => {
    it('records each DID anchored in a block and the scan position', async () => {
        const { db, btc, gatekeeper } = setup({ db: null });
        const anchor = transaction([P2WPKH, opReturn(BATCH)]);
        const blocks: Record<string, string> = {
            hash100: block([transaction([P2WPKH]).raw, anchor.raw]),
            hash101: block([transaction([opReturn('did:cid:not-a-cid'), opReturn('hello')]).raw]),
        };
        btc.getBlockCount.mockResolvedValue(101);
        btc.getBlock.mockImplementation(async (hash: unknown) => blocks[hash as string]);

        await mediator.scanBlocks();

        expect(db.db.discovered).toEqual([
            { height: 100, index: 1, time: new Date(1_700_000_000 * 1000).toISOString(), txid: anchor.txid, did: BATCH },
        ]);
        expect(db.db).toMatchObject({ height: 101, hash: 'hash101', blocksScanned: 2, txnsScanned: 3, blockCount: 101, blocksPending: 0 });
        expect(gatekeeper.addBlock.mock.calls).toEqual([
            ['BTC:mainnet', { hash: 'hash100', height: 100, time: 1_700_000_000 }],
            ['BTC:mainnet', { hash: 'hash101', height: 101, time: 1_700_000_000 }],
        ]);
        expect(logged('100/101 blocks (50.00%)')).toBe(true);

        // Reading the same block again adds nothing twice.
        await mediator.fetchBlock(100, 101);
        expect(db.db.discovered).toHaveLength(1);
    });

    it('resumes after the stored height', async () => {
        const { btc } = setup({ db: { height: 150, hash: 'hash150', txnsScanned: 10 } });
        btc.getBlockCount.mockResolvedValue(151);

        await mediator.scanBlocks();

        expect(btc.getBlockHash.mock.calls.map(call => call[0])).toEqual([151]);
    });

    it('holds its position when the stored block cannot be checked', async () => {
        const { btc, db } = setup({ db: { height: 150, hash: 'hash150', txnsScanned: 10 } });
        btc.getBlockCount.mockResolvedValue(160);
        btc.getBlockHeader.mockRejectedValue(new Error('ECONNREFUSED'));

        await mediator.scanBlocks();

        expect(logged('Could not read block hash150 at height 150')).toBe(true);
        expect(btc.getBlock).not.toHaveBeenCalled();
        expect(db.db.height).toBe(150);
    });

    it('rewinds past a reorg and drops the batches found above it', async () => {
        const stale = { height: 150, index: 0, time: '', txid: 'orphaned', did: OTHER_BATCH };
        const kept = { height: 120, index: 0, time: '', txid: 'kept', did: BATCH };
        const { btc, db, gatekeeper } = setup({ db: { height: 150, hash: 'orphan150', txnsScanned: 10, discovered: [kept, stale] } });
        const reorgs = await metric('satoshi_reorgs_total');
        btc.getBlockCount.mockResolvedValue(150);
        btc.getBlockHeader.mockImplementation(async (hash: unknown) => (hash === 'orphan150' ? { confirmations: -1 } : { time: 1_700_000_000, confirmations: 1, nTx: 2 }));
        gatekeeper.getBlock.mockImplementation(async (...args: unknown[]) => ({ hash: `hash${args[1]}`, time: 1_700_000_000 }));
        const scanned: number[] = [];
        btc.getBlock.mockImplementation(async (hash: unknown, verbosity: unknown) => {
            if (verbosity === 0) scanned.push(Number(String(hash).slice(4)));
            return block([transaction([P2WPKH]).raw]);
        });

        await mediator.scanBlocks();

        expect(gatekeeper.rewindRegistry).toHaveBeenCalledWith('BTC:mainnet', 145);
        expect(await metric('satoshi_reorgs_total')).toBe(reorgs + 1);
        expect(logged('Reorg detected at height 150; rewinding 6 block(s) to 144')).toBe(true);
        expect(scanned).toEqual([145, 146, 147, 148, 149, 150]);
        expect(db.db.discovered).toEqual([kept]);
        expect(db.db.hash).toBe('hash150');
    });

    it('refuses to rewind when the Gatekeeper does not', async () => {
        const { btc, db, gatekeeper } = setup({ db: { height: 150, hash: 'orphan150', txnsScanned: 10 } });
        btc.getBlockCount.mockResolvedValue(150);
        btc.getBlockHeader.mockImplementation(async (hash: unknown) => (hash === 'orphan150' ? { confirmations: -1 } : { time: 1, confirmations: 1, nTx: 1 }));
        gatekeeper.getBlock.mockImplementation(async (...args: unknown[]) => ({ hash: `hash${args[1]}`, time: 1 }));
        gatekeeper.rewindRegistry.mockResolvedValue(false);

        await expect(mediator.scanBlocks()).rejects.toThrow('Gatekeeper rewind failed');
        expect(db.db.height).toBe(150);
    });

    it('refuses to rewind to a checkpoint the Gatekeeper no longer has', async () => {
        const { btc, gatekeeper } = setup({ db: { height: 150, hash: 'orphan150', txnsScanned: 10 } });
        btc.getBlockCount.mockResolvedValue(150);
        btc.getBlockHeader.mockImplementation(async (hash: unknown) => (hash === 'orphan150' ? { confirmations: -1 } : { time: 1, confirmations: 1, nTx: 1 }));
        // Found while the rewind looks for a surviving checkpoint, gone when it is read.
        const read = new Set<unknown>();
        gatekeeper.getBlock.mockImplementation(async (...args: unknown[]) => {
            if (read.has(args[1])) return null;
            read.add(args[1]);
            return { hash: `hash${args[1]}`, time: 1 };
        });

        await expect(mediator.scanBlocks()).rejects.toThrow('Rewind checkpoint unavailable');
        expect(gatekeeper.rewindRegistry).not.toHaveBeenCalled();
    });

    it('rescans from the start block when no checkpoint survives the reorg', async () => {
        const { btc, db, gatekeeper } = setup({ db: { height: 150, hash: 'orphan150', txnsScanned: 10, discovered: [{ height: 100, index: 0, time: '', txid: 'gone', did: BATCH }] } });
        btc.getBlockCount.mockResolvedValue(150);
        btc.getBlockHeader.mockImplementation(async (hash: unknown) => (hash === 'orphan150' ? { confirmations: -1 } : { time: 1, confirmations: 1, nTx: 1 }));
        gatekeeper.getBlock.mockResolvedValue({ hash: 'some other fork', time: 1 });

        await mediator.scanBlocks();

        expect(logged('extended rescan to 100')).toBe(true);
        expect(gatekeeper.rewindRegistry).toHaveBeenCalledWith('BTC:mainnet', 100);
        expect(db.db.discovered).toEqual([]);
        expect(db.db.height).toBe(150);
    });

    it('says which setting is missing when a historical block is unavailable', async () => {
        const { btc } = setup();
        btc.getBlock.mockRejectedValue(new Error('Block not available (pruned data)'));

        await expect(mediator.fetchBlock(100, 900)).rejects.toThrow('primary RPC is missing historical block data and ARCHON_SAT_FALLBACK_RPC_URL is unset');

        btc.getBlockHash.mockRejectedValue(new Error('ECONNRESET'));
        await expect(mediator.fetchBlock(100, 900)).rejects.toThrow('Cannot fetch block 100: Error: ECONNRESET');
    });

    it('reads a block the primary RPC no longer has from the fallback RPC', async () => {
        const { btc, fallback, db } = setup({ db: null, fallback: true });
        btc.getBlock.mockRejectedValue(new Error('Block not found on disk'));
        fallback!.getBlock.mockResolvedValue(block([transaction([opReturn(BATCH)]).raw]));

        await mediator.fetchBlock(100, 900);

        expect(db.db.discovered.map(item => item.did)).toEqual([BATCH]);
        expect(logged('retrying fallback RPC')).toBe(true);

        fallback!.getBlock.mockRejectedValue(new Error('Block not found'));
        await expect(mediator.fetchBlock(100, 900)).rejects.toThrow('fallback RPC could not provide it');
    });

    it('passes on an error that does not mean the block is missing without asking the fallback', async () => {
        const { btc, fallback } = setup({ fallback: true });
        btc.getBlock.mockRejectedValue(new Error('ETIMEDOUT'));

        await expect(mediator.getChainBlockHex('hash100', 100)).rejects.toThrow('ETIMEDOUT');
        expect(fallback!.getBlock).not.toHaveBeenCalled();
    });

    it('reads blocks below a pruned primary RPC from the fallback directly', async () => {
        const { btc, fallback } = setup({ config: { exportInterval: 0 }, fallback: true });
        btc.getBlockchainInfo.mockResolvedValue({ pruned: true, pruneheight: 150 });
        await mediator.waitForChain();
        fallback!.getBlock.mockResolvedValue('beef');

        expect(await mediator.getChainBlockHex('hash120', 120)).toBe('beef');
        expect(btc.getBlock).not.toHaveBeenCalled();

        fallback!.getBlock.mockRejectedValue(new Error('down'));
        await expect(mediator.getChainBlockHex('hash120', 120)).rejects.toThrow('primary RPC skipped because it is pruned through height 150');

        // Above the prune height the primary is asked first.
        btc.getBlock.mockResolvedValue('cafe');
        expect(await mediator.getChainBlockHex('hash151', 151)).toBe('cafe');
    });

    it('classifies the errors that mean a block is missing', () => {
        expect(mediator.isUnavailableBlockError(new Error('No such mempool or blockchain transaction'))).toBe(true);
        expect(mediator.isUnavailableBlockError('Block not available')).toBe(true);
        expect(mediator.isUnavailableBlockError(new Error('socket hang up'))).toBe(false);
        expect(mediator.isUnavailableBlockError(undefined)).toBe(false);
    });
});

describe('importing batches', () => {
    const at = (height: number, did = BATCH) => ({ height, index: 0, time: '2026-01-01T00:00:00.000Z', txid: `tx${height}`, did });

    it('imports each discovered batch with its chain position', async () => {
        const { db, gatekeeper } = setup({ db: { discovered: [at(100)] } });

        await mediator.importBatches();

        expect(gatekeeper.getGenesis).toHaveBeenCalledWith(BATCH);
        expect(gatekeeper.importBatchByCids).toHaveBeenCalledWith(['cid1', 'cid2'], {
            registry: 'BTC:mainnet',
            time: '2026-01-01T00:00:00.000Z',
            ordinal: [100, 0],
            registration: { height: 100, index: 0, txid: 'tx100', batch: BATCH },
        });
        expect(db.db.discovered[0]).toMatchObject({ imported: { queued: 1 }, processed: { pending: 0 } });
        expect(db.db.discovered[0].error).toBeUndefined();
        expect(logged('"batchComplete": true')).toBe(true);

        // Nothing left to do for it on the next pass.
        await mediator.importBatches();
        expect(gatekeeper.getGenesis).toHaveBeenCalledTimes(1);
    });

    it('records a batch whose operations were not all accounted for', async () => {
        const { db, gatekeeper } = setup({ db: { discovered: [at(100)] } });
        gatekeeper.importBatchByCids.mockResolvedValue({ queued: 1, processed: 0, rejected: 0, total: 1 });

        await mediator.importBatches();

        expect(db.db.discovered[0].error).toBe('Incomplete batch: 1/2 operation(s) accounted for');
    });

    it('ignores a batch asset in a form it does not read', async () => {
        const { db, gatekeeper } = setup({ db: { discovered: [at(100)] } });
        gatekeeper.getGenesis.mockResolvedValue({ didDocumentData: { batch: { version: 2, ops: ['cid1'] } } });

        await mediator.importBatches();

        expect(gatekeeper.importBatchByCids).not.toHaveBeenCalled();
        expect(db.db.discovered[0]).toEqual(at(100));
    });

    it('records a failed import and carries on with the next batch', async () => {
        const { db, gatekeeper } = setup({ db: { discovered: [at(100), at(101, OTHER_BATCH)] } });
        const errors = await metric('satoshi_import_errors_total');
        // The Gatekeeper client throws the body of an error response.
        gatekeeper.getGenesis.mockResolvedValue({ didDocumentData: { batch: { version: 1, ops: ['cid3'] } } });
        gatekeeper.getGenesis.mockRejectedValueOnce({ error: 'DID not found' });
        gatekeeper.importBatchByCids.mockResolvedValue({ queued: 1, processed: 0, rejected: 0, total: 1 });

        await mediator.importBatches();

        expect(db.db.discovered[0].error).toBe('DID not found');
        expect(db.db.discovered[1].error).toBeUndefined();
        expect(logged(`Skipping batch ${BATCH} at block 100: DID not found`)).toBe(true);
        expect(await metric('satoshi_import_errors_total')).toBe(errors + 1);
    });

    it('records a Gatekeeper that refuses the import', async () => {
        const { db, gatekeeper } = setup({ db: { discovered: [at(100)] } });
        const errors = await metric('satoshi_import_errors_total');
        gatekeeper.processEvents.mockRejectedValue({ error: 'busy' });

        await mediator.importBatches();

        expect(db.db.discovered[0].error).toBe('{"error":"busy"}');
        expect(await metric('satoshi_import_errors_total')).toBe(errors + 1);
    });

    it('records the message of an Error thrown by the Gatekeeper client', async () => {
        const { db, gatekeeper } = setup({ db: { discovered: [at(100)] } });
        gatekeeper.importBatchByCids.mockRejectedValue(new Error('Gatekeeper did not respond: timeout of 30000ms exceeded'));

        await mediator.importBatches();

        expect(db.db.discovered[0].error).toContain('Gatekeeper did not respond: timeout of 30000ms exceeded');
    });

    it('imports again a batch the Gatekeeper still has pending', async () => {
        const { gatekeeper } = setup({ db: { discovered: [at(100)] } });
        gatekeeper.processEvents.mockResolvedValue({ busy: false, added: 0, merged: 0, rejected: 0, pending: 2, pendingBatches: [BATCH] });

        await mediator.importBatches();
        await mediator.importBatches();
        expect(gatekeeper.importBatchByCids).toHaveBeenCalledTimes(2);

        // Pending events of other batches do not hold this one.
        gatekeeper.processEvents.mockResolvedValue({ busy: false, added: 0, merged: 0, rejected: 0, pending: 2, pendingBatches: [OTHER_BATCH] });
        await mediator.importBatches();
        await mediator.importBatches();
        expect(gatekeeper.importBatchByCids).toHaveBeenCalledTimes(3);
    });

    it('retries the failed imports and clears the error of one that succeeds', async () => {
        const failed = { ...at(100), error: 'DID not found' };
        const stillFailing = { ...at(101, OTHER_BATCH), error: 'DID not found' };
        const { db, gatekeeper } = setup({ db: { discovered: [failed, stillFailing] } });
        gatekeeper.getGenesis.mockImplementation(async (did: unknown) => {
            if (did === OTHER_BATCH) throw new Error('still missing');
            return { didDocumentData: { batch: { version: 1, ops: ['cid1', 'cid2'] } } };
        });

        // A normal pass leaves them alone.
        await mediator.importBatches();
        expect(gatekeeper.getGenesis).not.toHaveBeenCalled();

        await mediator.retryFailedImports();

        expect(logged('Retrying 2 failed import(s)...')).toBe(true);
        expect(db.db.discovered[0].error).toBeUndefined();
        expect(db.db.discovered[0].imported).toBeDefined();
        expect(db.db.discovered[1].error).toBe('still missing');
        expect(logged(`Retry failed for ${OTHER_BATCH}: still missing`)).toBe(true);
    });

    it('does nothing to retry when no import failed', async () => {
        const { gatekeeper } = setup({ db: { discovered: [at(100)] } });

        await mediator.retryFailedImports();

        expect(gatekeeper.getGenesis).not.toHaveBeenCalled();
    });

    it('removes duplicate discoveries, keeping the most complete', async () => {
        const plain = at(100);
        const done = { ...at(100), imported: { queued: 2, processed: 0, rejected: 0, total: 2 }, processed: { busy: false, added: 2, merged: 0, rejected: 0, pending: 0 } };
        const failed = { ...at(101, OTHER_BATCH), error: 'x' };
        const failedAgain = { ...at(101, OTHER_BATCH), error: 'x', imported: { queued: 1, processed: 0, rejected: 0, total: 1 } };
        const { db } = setup({ db: { discovered: [plain, done, at(102), failed, failedAgain, at(100)] } });

        await mediator.dedupeDiscovered();

        expect(db.db.discovered).toEqual([done, at(102), failedAgain]);
        expect(logged('Removed 3 duplicate discovered item(s)')).toBe(true);

        await mediator.dedupeDiscovered();
        expect(logs.filter(line => line.includes('duplicate'))).toHaveLength(1);
    });
});

describe('fee rates', () => {
    it('converts the node estimate to sat/vB with at most three decimals', async () => {
        setup();

        expect(await mediator.getHybridFeeRateSatPerVb()).toBe(3.614);
    });

    it('falls back to the configured rate when the node has no estimate', async () => {
        const { btc } = setup();
        btc.estimateSmartFee.mockResolvedValueOnce({ blocks: 1, errors: ['Insufficient data'] });
        expect(await mediator.getHybridFeeRateSatPerVb()).toBe(10);

        btc.estimateSmartFee.mockRejectedValueOnce(new Error('timeout'));
        expect(await mediator.getHybridFeeRateSatPerVb()).toBe(10);
        expect(logged('estimateSmartFee failed, using fallback: timeout')).toBe(true);
    });

    it.each([[1, 20], [3, 12], [6, 6]])('takes the oracle rate for a target of %i block(s) when it is higher', async (feeConf, expected) => {
        const { btc } = setup({ config: { feeOracleUrl: 'https://oracle.example/fees', feeConf } });
        btc.estimateSmartFee.mockResolvedValue({ feerate: 0.00001, blocks: feeConf });

        expect(await mediator.getHybridFeeRateSatPerVb()).toBe(expected);
    });

    it('keeps the node estimate when the oracle is lower or cannot be read', async () => {
        const { btc, http } = setup({ config: { feeOracleUrl: 'https://oracle.example/fees' } });
        btc.estimateSmartFee.mockResolvedValue({ feerate: 0.0005, blocks: 1 });
        expect(await mediator.getHybridFeeRateSatPerVb()).toBe(50);

        http.wallet.oracle = new Error('ENOTFOUND');
        expect(await mediator.getHybridFeeRateSatPerVb()).toBe(50);
        expect(logged('Fee oracle unavailable: ENOTFOUND')).toBe(true);
    });
});

describe('anchoring', () => {
    const due = () => new Date(Date.now() - 60 * 60 * 1000).toISOString();

    it('waits a full interval after its first start before anchoring', async () => {
        const { db, gatekeeper } = setup();

        await mediator.anchorBatch();

        expect(db.db.lastExport).toBeDefined();
        expect(gatekeeper.getQueue).not.toHaveBeenCalled();

        await mediator.anchorBatch();
        expect(gatekeeper.getQueue).not.toHaveBeenCalled();
    });

    it('says so when the queue is empty', async () => {
        const { gatekeeper } = setup({ db: { lastExport: due() } });

        await mediator.anchorBatch();

        expect(gatekeeper.getQueue).toHaveBeenCalledWith('BTC:mainnet');
        expect(logged('empty BTC:mainnet queue')).toBe(true);
    });

    it('creates a batch of the queued operations, anchors it and clears them', async () => {
        const { db, gatekeeper, keymaster, http } = setup({ db: { lastExport: due() } });
        const anchored = await metric('satoshi_batches_anchored_total');
        const operations = [{ b: 2, a: 1 }, { c: 3 }];
        gatekeeper.getQueue.mockResolvedValue(operations);
        gatekeeper.listRegistries.mockResolvedValue(['hyperswarm', 'pin']);

        await mediator.anchorBatch();

        // Each operation is stored in canonical form.
        expect(gatekeeper.addJSON.mock.calls.map(call => JSON.stringify(call[0]))).toEqual(['{"a":1,"b":2}', '{"c":3}']);
        const cids = ['cid-{"a":1,"b":2}', 'cid-{"c":3}'];
        expect(keymaster.createAsset).toHaveBeenCalledWith({ batch: { version: 1, ops: cids } }, { registry: 'pin', controller: 'node' });
        expect(http.axios.post).toHaveBeenCalledWith('http://wallet:4240/api/v1/wallet/anchor', { data: BATCH, feeRate: 3.614 },
            { headers: { 'Content-Type': 'application/json', 'X-Archon-Admin-Key': 'admin-key' } });
        expect(gatekeeper.clearQueue).toHaveBeenCalledWith('BTC:mainnet', operations);
        expect(db.db.registered).toEqual([{ did: BATCH, txid: 'tx1' }]);
        expect(db.db.pending).toEqual({ txids: ['tx1'], blockCount: 900 });
        expect(db.db.pendingBatch).toBeUndefined();
        expect(await metric('satoshi_batches_anchored_total')).toBe(anchored + 1);
        expect(logged('Transaction broadcast with txid: tx1')).toBe(true);
    });

    it('creates the batch on hyperswarm where the node has no pin registry', async () => {
        const { gatekeeper, keymaster } = setup({ db: { lastExport: due() }, config: { adminApiKey: undefined } });
        gatekeeper.getQueue.mockResolvedValue([{ a: 1 }]);

        await mediator.anchorBatch();

        expect(keymaster.createAsset).toHaveBeenCalledWith(expect.anything(), { registry: 'hyperswarm', controller: 'node' });
    });

    it('keeps the batch after a failed broadcast and anchors the same one next time', async () => {
        const { db, gatekeeper, keymaster, http } = setup({ db: { lastExport: due() } });
        const failures = await metric('satoshi_anchor_failures_total');
        gatekeeper.getQueue.mockResolvedValue([{ a: 1 }]);
        http.wallet.anchor = () => { throw new Error('Request failed with status code 500'); };

        await mediator.anchorBatch();

        expect(await metric('satoshi_anchor_failures_total')).toBe(failures + 1);
        expect(logged(`Anchor attempt failed for batch ${BATCH}: Wallet anchor request failed: Request failed with status code 500. Retrying it unchanged.`)).toBe(true);
        expect(db.db.pendingBatch).toEqual({ did: BATCH, opids: ['cid-{"a":1}'] });
        expect(db.db.registered).toEqual([]);
        expect(gatekeeper.clearQueue).not.toHaveBeenCalled();

        http.wallet.anchor = () => ({ txid: 'tx1' });
        await mediator.anchorBatch();

        expect(keymaster.createAsset).toHaveBeenCalledTimes(1);
        expect(logged(`Reusing batch ${BATCH} from the previous attempt (1 operation(s))`)).toBe(true);
        expect(db.db.registered).toEqual([{ did: BATCH, txid: 'tx1' }]);
    });

    it('counts a broadcast that returned no transaction', async () => {
        const { db, gatekeeper, http } = setup({ db: { lastExport: due() } });
        const failures = await metric('satoshi_anchor_failures_total');
        gatekeeper.getQueue.mockResolvedValue([{ a: 1 }]);
        http.wallet.anchor = () => ({});

        await mediator.anchorBatch();

        expect(await metric('satoshi_anchor_failures_total')).toBe(failures + 1);
        expect(logged('produced no transaction')).toBe(true);
        expect(db.db.pendingBatch?.txid).toBeUndefined();
    });

    it('retries only the clear when the queue was not cleared after an anchor', async () => {
        const { db, gatekeeper, http } = setup({ db: { lastExport: due() } });
        const operations = [{ a: 1 }];
        gatekeeper.getQueue.mockResolvedValue(operations);
        gatekeeper.clearQueue.mockResolvedValueOnce(false);

        await mediator.anchorBatch();

        expect(logged(`Anchored batch ${BATCH} but could not clear 1 operation(s) from the BTC:mainnet queue`)).toBe(true);
        expect(db.db.pendingBatch).toEqual({ did: BATCH, opids: ['cid-{"a":1}'], txid: 'tx1' });

        // The anchor confirms; the next pass clears the queue and sends nothing.
        http.wallet.transactions.tx1 = { confirmations: 1 };
        db.stored!.lastExport = due();
        await mediator.anchorBatch();

        expect(logged(`Batch ${BATCH} is anchored; retrying the queue clear`)).toBe(true);
        expect(http.axios.post).toHaveBeenCalledTimes(1);
        expect(gatekeeper.clearQueue).toHaveBeenCalledTimes(2);
        expect(db.db.pendingBatch).toBeUndefined();
        expect(db.db.pending).toBeUndefined();
    });

    it('discards a batch none of whose operations are still queued', async () => {
        const { db, gatekeeper, keymaster } = setup({ db: { lastExport: due(), pendingBatch: { did: OTHER_BATCH, opids: ['gone'] } } });
        gatekeeper.getQueue.mockResolvedValue([{ a: 1 }]);

        await mediator.anchorBatch();

        expect(logged(`Discarding batch ${OTHER_BATCH}: none of its operations remain queued`)).toBe(true);
        expect(keymaster.createAsset).toHaveBeenCalledTimes(1);
        expect(db.db.registered).toEqual([{ did: BATCH, txid: 'tx1' }]);
    });

    it('asks for funds instead of anchoring when the wallet is below the maximum fee', async () => {
        const { gatekeeper, http } = setup({ db: { lastExport: due() } });
        http.wallet.balance = 0.00001;

        await mediator.anchorBatch();

        expect(logged('Wallet has insufficient funds (0.00001). Send BTC:mainnet to bc1qfunding')).toBe(true);
        expect(gatekeeper.getQueue).not.toHaveBeenCalled();
        expect(await metric('satoshi_wallet_insufficient_funds')).toBe(1);
    });

    it('does nothing when the wallet service cannot be reached', async () => {
        const { gatekeeper, http } = setup({ db: { lastExport: due() } });
        http.wallet.balance = new Error('ECONNREFUSED');

        await mediator.anchorBatch();

        expect(logged('BTC:mainnet wallet service not accessible')).toBe(true);
        expect(gatekeeper.getQueue).not.toHaveBeenCalled();
        expect(await metric('satoshi_wallet_unreachable')).toBe(1);
    });

    it('waits for a pending anchor instead of sending another', async () => {
        const { gatekeeper, http } = setup({ db: { lastExport: due(), pending: { txids: ['tx1'], blockCount: 900 } }, config: { rbfEnabled: false } });
        http.wallet.transactions.tx1 = { confirmations: 0 };

        await mediator.anchorBatch();

        expect(logged('pending txid tx1')).toBe(true);
        expect(gatekeeper.getQueue).not.toHaveBeenCalled();
    });
});

describe('replace-by-fee', () => {
    const entry = (fees: { base: number; modified: number; descendant: number }, vsize = 200) => ({ fees, vsize });

    it('has nothing to replace without a pending transaction', async () => {
        setup();

        expect(await mediator.replaceByFee()).toBe(false);
    });

    it('forgets a pending transaction once it is mined', async () => {
        const { db, http } = setup({ db: { pending: { txids: ['tx1', 'tx2'], blockCount: 900 } } });
        http.wallet.transactions.tx2 = { confirmations: 3 };

        expect(await mediator.replaceByFee()).toBe(false);
        expect(db.db.pending).toBeUndefined();
    });

    it('waits for the fee target before bumping', async () => {
        const { btc } = setup({ db: { pending: { txids: ['tx1'], blockCount: 900 } }, config: { feeConf: 2 } });
        btc.getBlockCount.mockResolvedValue(901);

        expect(await mediator.replaceByFee()).toBe(true);
        expect(btc.getMempoolEntry).not.toHaveBeenCalled();
    });

    it('refuses to bump a transaction it cannot find in the mempool', async () => {
        setup({ db: { pending: { txids: ['tx1'], blockCount: 800 } } });

        await expect(mediator.replaceByFee()).rejects.toThrow('RBF: Cannot find pending reveal transaction in mempool');
    });

    it('refuses to bump an empty list of transactions', async () => {
        setup({ db: { pending: { txids: [], blockCount: 800 } } });

        await expect(mediator.replaceByFee()).rejects.toThrow('RBF: empty array');
    });

    it('refuses to bump a transaction already at the maximum fee', async () => {
        const { btc } = setup({ db: { pending: { txids: ['tx1'], blockCount: 800 } } });
        btc.getMempoolEntry.mockResolvedValue(entry({ base: 0.00002, modified: 0.00002, descendant: 0.00002 }));

        await expect(mediator.replaceByFee()).rejects.toThrow('RBF: Pending reveal transaction already at max fee');
    });

    it('leaves a transaction that already pays the estimate', async () => {
        const { btc, http } = setup({ db: { pending: { txids: ['tx1'], blockCount: 800 } } });
        btc.getMempoolEntry.mockResolvedValue(entry({ base: 0.00001, modified: 0.00001, descendant: 0.00001 }));

        expect(await mediator.replaceByFee()).toBe(true);
        expect(logged('RBF: Current fee 5.0 sat/vB >= estimate 3.6 sat/vB, skipping bump')).toBe(true);
        expect(http.axios.post).not.toHaveBeenCalled();
    });

    it('bumps the latest transaction it finds and points the registered anchor at the replacement', async () => {
        const { db, btc, http } = setup({
            db: { pending: { txids: ['tx0', 'tx1'], blockCount: 800 }, registered: [{ did: BATCH, txid: 'tx1' }] },
        });
        const bumps = await metric('satoshi_rbf_bumps_total');
        btc.getMempoolEntry.mockImplementation(async (txid: unknown) => (txid === 'tx1' ? entry({ base: 0.000002, modified: 0.000002, descendant: 0.000002 }) : undefined));

        expect(await mediator.replaceByFee()).toBe(true);

        expect(http.axios.post).toHaveBeenCalledWith('http://wallet:4240/api/v1/wallet/bump-fee', { txid: 'tx1', feeRate: 3.614 }, expect.anything());
        expect(db.db.pending?.txids).toEqual(['tx0', 'tx1', 'tx2']);
        expect(db.db.registered).toEqual([{ did: BATCH, txid: 'tx2' }]);
        expect(await metric('satoshi_rbf_bumps_total')).toBe(bumps + 1);
        expect(logged('RBF: Bumping fee from 1.0 sat/vB to 3.614 sat/vB (estimate: 3.6 sat/vB)')).toBe(true);
    });

    it('does not bump past the maximum fee', async () => {
        const { btc, http } = setup({ db: { pending: { txids: ['tx1'], blockCount: 800 } } });
        btc.getMempoolEntry.mockResolvedValue(entry({ base: 0.000002, modified: 0.000002, descendant: 0.000002 }));
        btc.estimateSmartFee.mockResolvedValue({ feerate: 0.002, blocks: 1 });

        expect(await mediator.replaceByFee()).toBe(true);

        expect(logged('RBF: A replacement at 200 sat/vB would pay 40000 sats, above the maximum of 2000, skipping bump')).toBe(true);
        expect(http.axios.post).not.toHaveBeenCalled();
    });

    it('does not bump when replace-by-fee is off', async () => {
        const { btc } = setup({ db: { pending: { txids: ['tx1'], blockCount: 800 } }, config: { rbfEnabled: false } });

        expect(await mediator.replaceByFee()).toBe(true);
        expect(btc.getBlockCount).not.toHaveBeenCalled();
    });

    it('treats a transaction the wallet does not know as not yet mined', async () => {
        const { db } = setup({ db: { pending: { txids: ['tx1'], blockCount: 900 } }, config: { rbfEnabled: false } });

        expect(await mediator.checkPendingTransactions(['tx1'])).toBe(true);
        expect(db.db.pending).toEqual({ txids: ['tx1'], blockCount: 900 });
    });
});

describe('connecting to the chain and the wallet', () => {
    it('waits for the node and, when only reading, does not ask for a wallet', async () => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
        const { btc, http } = setup({ config: { exportInterval: 0, rpcUrl: 'https://user:secret@rpc.example/v2/apikey?token=t' } });
        btc.getBlockchainInfo.mockRejectedValueOnce(new Error('ECONNREFUSED'));

        const ready = mediator.waitForChain();
        await jest.advanceTimersByTimeAsync(2000);

        expect(await ready).toBe(true);
        expect(logged('Waiting for BTC:mainnet node...')).toBe(true);
        expect(logged('Connecting to BTC:mainnet node on https://rpc.example/…')).toBe(true);
        expect(logs.join('\n')).not.toContain('secret');
        expect(http.axios.get).not.toHaveBeenCalled();
    });

    it('warns when a pruned node cannot serve the start block and no fallback is set', async () => {
        const { btc } = setup({ config: { exportInterval: 0 } });
        btc.getBlockchainInfo.mockResolvedValue({ pruned: true, pruneheight: 500 });

        await mediator.waitForChain();

        expect(logged('BTC:mainnet primary RPC is pruned at height 500, but start block is 100 and ARCHON_SAT_FALLBACK_RPC_URL is unset')).toBe(true);
    });

    it('needs a wallet service to anchor', async () => {
        setup({ config: { walletURL: undefined } });

        expect(await mediator.waitForChain()).toBe(false);
        expect(logged('ARCHON_WALLET_URL is required for export mode')).toBe(true);
    });

    it('reads the wallet funding at startup', async () => {
        const { http } = setup({ db: { lastExport: new Date().toISOString() } });
        http.wallet.balance = 0.000001;

        expect(await mediator.waitForChain()).toBe(true);

        expect(logged('Wallet balance: 0.000001, funding address: bc1qfunding')).toBe(true);
        expect(await metric('satoshi_wallet_insufficient_funds')).toBe(1);
    });

    it('does not read the funding at startup while an anchor is unconfirmed', async () => {
        const { http } = setup({ db: { pending: { txids: ['tx1'], blockCount: 900 } } });
        http.wallet.transactions.tx1 = { confirmations: 0 };

        await mediator.waitForChain();

        const balanceReads = http.axios.get.mock.calls.filter(call => String(call[0]).endsWith('/balance'));
        expect(balanceReads).toHaveLength(1);
    });

    it('starts anyway when the funding cannot be read', async () => {
        const { db } = setup();
        jest.spyOn(db, 'loadDb').mockRejectedValue(new Error('disk'));

        expect(await mediator.waitForChain()).toBe(true);
        expect(logged('BTC:mainnet wallet funding could not be read at startup')).toBe(true);
    });
});

describe('syncing block checkpoints', () => {
    it('adds every block from the start block when the Gatekeeper has none', async () => {
        const { btc, gatekeeper } = setup();
        btc.getBlockCount.mockResolvedValue(102);

        await mediator.syncBlocks();

        expect(logged('No BTC:mainnet blocks found in gatekeeper; syncing from configured start block 100')).toBe(true);
        expect(gatekeeper.addBlock.mock.calls.map(call => (call[1] as { height: number }).height)).toEqual([100, 101, 102]);
    });

    it('continues after the latest block the Gatekeeper has', async () => {
        const { btc, gatekeeper } = setup();
        btc.getBlockCount.mockResolvedValue(102);
        gatekeeper.getBlock.mockImplementation(async (...args: unknown[]) => (args[1] === undefined ? { height: 101 } : { height: args[1] }));

        await mediator.syncBlocks();

        expect(gatekeeper.addBlock.mock.calls.map(call => (call[1] as { height: number }).height)).toEqual([102]);

        btc.getBlockCount.mockResolvedValue(101);
        await mediator.syncBlocks();
        expect(logged('Gatekeeper BTC:mainnet blocks are already synced through height 101')).toBe(true);
    });

    it('starts again from the start block when the Gatekeeper lacks it', async () => {
        const { btc, gatekeeper } = setup();
        btc.getBlockCount.mockResolvedValue(100);
        gatekeeper.getBlock.mockImplementation(async (...args: unknown[]) => (args[1] === undefined ? { height: 300 } : null));

        await mediator.syncBlocks();

        expect(logged('Gatekeeper BTC:mainnet is missing configured start block 100; resyncing from configured start block')).toBe(true);
        expect(gatekeeper.addBlock).toHaveBeenCalledTimes(1);
    });

    it('skips a start block above the chain and logs a failure', async () => {
        const { btc, gatekeeper } = setup({ config: { startBlock: 1000 } });

        await mediator.syncBlocks();
        expect(logged('Skipping BTC:mainnet sync because start block 1000 is ahead of current chain height 900')).toBe(true);

        btc.getBlockCount.mockRejectedValue(new Error('down'));
        await mediator.syncBlocks();
        expect(logged('Error syncing blocks:')).toBe(true);
        expect(gatekeeper.addBlock).not.toHaveBeenCalled();
    });
});

describe('the loops', () => {
    beforeEach(() => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    });

    it('scans, imports and retries, then waits for the next pass', async () => {
        const { btc, gatekeeper } = setup({ db: { height: 900, hash: 'hash900', txnsScanned: 0, discovered: [{ height: 120, index: 0, time: '', txid: 't', did: BATCH, error: 'old' }] } });

        await mediator.importLoop();

        expect(btc.getBlockCount).toHaveBeenCalled();
        expect(gatekeeper.getGenesis).toHaveBeenCalledWith(BATCH);
        expect(logged('import loop waiting 1 minute(s)...')).toBe(true);
        expect(jest.getTimerCount()).toBe(1);
    });

    it('logs a failed pass and still schedules the next', async () => {
        const { btc } = setup();
        btc.getBlockCount.mockRejectedValue({ error: 'RPC down' });

        await mediator.importLoop();

        expect(logged('Error in importLoop: RPC down')).toBe(true);
        expect(jest.getTimerCount()).toBe(1);
    });

    it('logs the message of an Error that ends a pass', async () => {
        const { btc } = setup();
        btc.getBlockCount.mockRejectedValue(new Error('RPC down'));

        await mediator.importLoop();

        expect(logged('Error in importLoop: Error: RPC down')).toBe(true);
    });

    it('does not run a second pass while one is running', async () => {
        const { btc } = setup({ db: { height: 900, hash: 'hash900', txnsScanned: 0 } });
        let release!: () => void;
        btc.getBlockCount.mockImplementationOnce(() => new Promise<number>(resolve => { release = () => resolve(900); }));

        const first = mediator.importLoop();
        await mediator.importLoop();
        expect(logged('import loop busy, waiting 1 minute(s)...')).toBe(true);

        release();
        await first;
    });

    it('anchors and waits for the next export', async () => {
        const { gatekeeper } = setup({ db: { lastExport: new Date(0).toISOString() } });

        await mediator.exportLoop();

        expect(gatekeeper.getQueue).toHaveBeenCalled();
        expect(logged('export loop waiting 10 minute(s)...')).toBe(true);
        expect(jest.getTimerCount()).toBe(1);
    });

    it('logs a failed export and does not run two at once', async () => {
        const { db, gatekeeper } = setup({ db: { lastExport: new Date(0).toISOString() } });
        let release!: () => void;
        gatekeeper.getQueue.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve([]); }));

        const first = mediator.exportLoop();
        await jest.advanceTimersByTimeAsync(0);
        await mediator.exportLoop();
        expect(logged('Export loop busy, waiting 10 minute(s)...')).toBe(true);
        release();
        await first;

        jest.spyOn(db, 'loadDb').mockRejectedValue(new Error('disk'));
        await mediator.exportLoop();
        expect(logged('Error in exportLoop: Error: disk')).toBe(true);
    });
});

describe('main', () => {
    beforeEach(() => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    });

    it('needs a node ID to anchor', async () => {
        const { openPersister } = setup({ config: { nodeID: undefined } });

        await mediator.main();

        expect(logged('satoshi-mediator must have a ARCHON_NODE_ID configured')).toBe(true);
        expect(openPersister).not.toHaveBeenCalled();
    });

    it('opens the database, connects, serves metrics and schedules both loops', async () => {
        const duplicate = { height: 120, index: 0, time: '', txid: 't', did: BATCH, error: 'x', imported: { queued: 1, processed: 0, rejected: 0, total: 1 } };
        const { db: preloaded, gatekeeper, keymaster, openPersister } = setup({ config: { reimport: true, startBlock: 899 } });
        // The database the opener returns, not the one configure() was given.
        const db = new MemoryDb({ discovered: [duplicate, duplicate], registered: [{ did: BATCH, txid: 'tx1' }] });
        openPersister.mockResolvedValue(db);
        const before = JSON.stringify(preloaded.db);

        await mediator.main();

        expect(openPersister).toHaveBeenCalled();
        expect(db.db.discovered).toEqual([{ height: 120, index: 0, time: '', txid: 't', did: BATCH }]);
        expect(JSON.stringify(preloaded.db)).toBe(before);
        const connection = { apiKey: 'admin-key', waitUntilReady: true, intervalSeconds: 5, chatty: true };
        expect(gatekeeper.connect).toHaveBeenCalledWith({ url: 'http://gatekeeper:4224', ...connection });
        expect(keymaster.connect).toHaveBeenCalledWith({ url: 'http://keymaster:4226', ...connection });
        expect(app.listen).toHaveBeenCalledWith(4234, expect.any(Function));
        expect(logged('Importing operations every 1 minute(s)')).toBe(true);
        expect(logged('Exporting operations every 10 minute(s)')).toBe(true);
        expect(jest.getTimerCount()).toBe(2);

        const res = { set: jest.fn(), end: jest.fn(), json: jest.fn(), status: jest.fn(() => res) };
        await routes['/metrics']({}, res);
        expect(res.end).toHaveBeenCalledWith(expect.stringContaining('satoshi_dids_registered 1'));

        await routes['/version']({}, res);
        expect(res.json).toHaveBeenCalledWith({ version: expect.any(String), commit: expect.any(String) });

        jest.spyOn(db, 'loadDb').mockRejectedValue(new Error('disk'));
        await routes['/metrics']({}, res);
        expect(res.status).toHaveBeenCalledWith(500);
    });

    it('stops before connecting when the chain check fails', async () => {
        const { gatekeeper } = setup({ config: { walletURL: undefined } });

        await mediator.main();

        expect(gatekeeper.connect).not.toHaveBeenCalled();
    });

    it('schedules nothing to export when only reading', async () => {
        setup({ config: { exportInterval: 0, importInterval: 0, startBlock: 900 } });

        await mediator.main();

        expect(jest.getTimerCount()).toBe(0);
    });
});
