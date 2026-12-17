import { jest } from '@jest/globals';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CID } from 'multiformats/cid';
import { create as digestOf } from 'multiformats/hashes/digest';
import { keccak_256 } from '@noble/hashes/sha3.js';
import CipherNode from '@didcid/cipher/node';
import AbstractDB from '../../services/mediators/ethereum/src/db/abstract-db.ts';
import type { MediatorDb } from '../../services/mediators/ethereum/src/types.ts';

// The mediator's own dependencies (unit-test.yml installs them), resolved as
// the mediator resolves them: express and prom-client are also root
// dependencies, and the root copies are other modules.
const serviceRequire = createRequire(new URL('../../services/mediators/ethereum/package.json', import.meta.url));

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
jest.unstable_mockModule(serviceRequire.resolve('express'), () => ({ default: () => app }));

const promClient: typeof import('prom-client') = (await import(serviceRequire.resolve('prom-client'))).default;

const mediator = await import('../../services/mediators/ethereum/src/ethereum-mediator.ts');

// --- ArchonBatch logs, encoded as the registry contract emits them ---

const CONTRACT = '0x1111111111111111111111111111111111111111';
const SENDER = '0x2222222222222222222222222222222222222222';
const TOPIC = `0x${Buffer.from(keccak_256(new TextEncoder().encode('ArchonBatch(address,bytes32,string,uint256)'))).toString('hex')}`;

function word(value: bigint | number): string {
    return BigInt(value).toString(16).padStart(64, '0');
}

function didOf(text: string): string {
    return `did:cid:${CID.create(1, 0x0200, digestOf(0x12, createHash('sha256').update(text).digest())).toString()}`;
}

function hashOf(did: string): string {
    return `0x${createHash('sha256').update(did).digest('hex')}`;
}

function blockHash(height: number): string {
    return `0x${word(height)}`;
}

const BATCH = didOf('batch');
const OTHER_BATCH = didOf('other batch');

// An ArchonBatch log in block `height`, as the provider returns it: the sender
// and batch hash are indexed topics, the DID and operation count are the data.
function archonLog(height: number, index: number, did: string, options: { opCount?: number; batchHash?: string; blockHash?: string } = {}): any {
    const text = Buffer.from(did);
    const padded = Buffer.concat([text, Buffer.alloc((32 - (text.length % 32)) % 32)]);
    const data = `0x${word(0x40)}${word(options.opCount ?? 2)}${word(text.length)}${padded.toString('hex')}`;

    return {
        blockNumber: height,
        index,
        transactionHash: `0xtx${height}-${index}`,
        blockHash: options.blockHash ?? blockHash(height),
        topics: [TOPIC, `0x${'0'.repeat(24)}${SENDER.slice(2)}`, options.batchHash ?? hashOf(did)],
        data,
    };
}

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
        walletURL: 'http://wallet:4241',
        chain: 'ETH:mainnet',
        network: 'mainnet',
        chainId: 1,
        rpcUrl: 'http://geth:8545',
        contractAddress: CONTRACT,
        importInterval: 1,
        exportInterval: 10,
        confirmations: 2,
        logChunkSize: 100,
        pendingTxTimeoutBlocks: 120,
        minGasBalanceWei: 1_000_000_000_000_000n,
        startBlock: 100,
        reimport: false,
        db: 'json',
        dbName: 'ETH-mainnet',
        metricsPort: 4239,
        ...overrides,
    };
}

// A chain whose head is block 202, so the import ceiling is block 200.
function fakeProvider() {
    return {
        getBlockNumber: jest.fn(async (): Promise<any> => 202),
        getBlock: jest.fn(async (height: number): Promise<any> => ({ number: height, hash: blockHash(height), timestamp: 1_700_000_000 + height })),
        getLogs: jest.fn(async (_filter: any): Promise<any[]> => []),
        getNetwork: jest.fn(async (): Promise<any> => ({ chainId: 1n })),
    };
}

function fakeGatekeeper() {
    return {
        connect: jest.fn(async () => {}),
        listRegistries: jest.fn(async () => ['hyperswarm', 'ETH:mainnet']),
        getQueue: jest.fn(async (_registry: string): Promise<unknown[]> => []),
        addJSON: jest.fn(async (op: unknown) => `cid-${JSON.stringify(op)}`),
        clearQueue: jest.fn(async (_registry: string, _operations: unknown[]) => true),
        getGenesis: jest.fn(async (_did: string): Promise<any> => ({ didDocumentData: { batch: { version: 1, ops: ['cid1', 'cid2'] } } })),
        importBatchByCids: jest.fn(async (_cids: string[], _metadata: unknown): Promise<any> => ({ queued: 2, processed: 0, rejected: 0, total: 2 })),
        processEvents: jest.fn(async (): Promise<any> => ({ busy: false, added: 2, merged: 0, rejected: 0, pending: 0 })),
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

// The wallet service, as axios sees it.
function fakeHttp() {
    const wallet = {
        balanceWei: '5000000000000000' as string | Error,
        address: '0xfunding',
        transactions: {} as Record<string, { confirmations: number } | Error>,
        anchor: (_body: any): any => ({ txid: '0xanchor1' }),
        bumpFee: (_body: any): any => ({ txid: '0xbumped' }),
    };

    const get = jest.fn(async (url: string, _options?: unknown): Promise<any> => {
        if (url.endsWith('/api/v1/wallet/balance')) {
            if (wallet.balanceWei instanceof Error) throw wallet.balanceWei;
            return { data: { balance: Number(wallet.balanceWei) / 1e18, balanceWei: wallet.balanceWei } };
        }
        if (url.endsWith('/api/v1/wallet/address')) {
            return { data: { address: wallet.address } };
        }
        const txid = url.split('/api/v1/wallet/transaction/')[1];
        if (txid !== undefined) {
            const tx = wallet.transactions[txid];
            if (tx instanceof Error || tx === undefined) throw tx ?? new Error('404');
            return { data: tx };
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
    provider: ReturnType<typeof fakeProvider>;
    gatekeeper: ReturnType<typeof fakeGatekeeper>;
    keymaster: ReturnType<typeof fakeKeymaster>;
    http: ReturnType<typeof fakeHttp>;
    openPersister: jest.Mock<() => Promise<MemoryDb>>;
}

function setup(options: { config?: Record<string, unknown>; db?: Partial<MediatorDb> | null; provider?: unknown } = {}): Setup {
    const config = baseConfig(options.config);
    const db = new MemoryDb(options.db === null ? undefined : (options.db ?? {}));
    const provider = fakeProvider();
    const gatekeeper = fakeGatekeeper();
    const keymaster = fakeKeymaster();
    const http = fakeHttp();
    const openPersister = jest.fn(async () => db);

    mediator.configure({
        config,
        provider: (options.provider ?? provider) as any,
        cipher: new CipherNode(),
        gatekeeper: gatekeeper as any,
        keymaster: keymaster as any,
        axios: http.axios as any,
        openPersister,
        persister: db,
    });

    return { config, db, provider, gatekeeper, keymaster, http, openPersister };
}

async function metric(name: string): Promise<number> {
    const found = promClient.register.getSingleMetric(name);
    const { values } = await found!.get();
    return values.reduce((sum, value) => sum + value.value, 0);
}

function discovered(height: number, index: number, did: string, more: Record<string, unknown> = {}): any {
    return {
        height,
        index,
        time: new Date((1_700_000_000 + height) * 1000).toISOString(),
        txid: `0xtx${height}-${index}`,
        blockHash: blockHash(height),
        batchHash: hashOf(did),
        did,
        ...more,
    };
}

const DONE = {
    imported: { queued: 2, processed: 0, rejected: 0, total: 2 },
    processed: { busy: false, added: 2, merged: 0, rejected: 0, pending: 0 },
};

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

function addedHeights(gatekeeper: ReturnType<typeof fakeGatekeeper>): number[] {
    return gatekeeper.addBlock.mock.calls.map(call => (call[1] as { height: number }).height);
}

describe('formatError', () => {
    it('describes errors, strings, objects with big integers and values it cannot serialize', () => {
        expect(mediator.formatError(new Error('boom'))).toContain('boom');
        expect(mediator.formatError('plain')).toBe('plain');
        expect(mediator.formatError({ code: 5, wei: 10n })).toBe('{"code":5,"wei":"10"}');

        const circular: any = {};
        circular.self = circular;
        expect(mediator.formatError(circular)).toBe('[object Object]');
    });
});

describe('scanning blocks', () => {
    it('reads the contract logs up to the import ceiling and records each batch', async () => {
        const { db, provider } = setup({ db: null });
        provider.getLogs.mockResolvedValueOnce([archonLog(105, 3, BATCH, { opCount: 7 })]);

        await mediator.scanBlocks();

        expect(provider.getLogs).toHaveBeenCalledWith({ address: CONTRACT, fromBlock: 100, toBlock: 199, topics: [TOPIC] });
        expect(provider.getLogs).toHaveBeenCalledWith({ address: CONTRACT, fromBlock: 200, toBlock: 200, topics: [TOPIC] });
        expect(db.db.discovered).toEqual([{
            ...discovered(105, 3, BATCH),
            sender: SENDER,
            opCount: 7,
        }]);
        expect(db.db).toMatchObject({
            height: 200,
            hash: blockHash(200),
            time: new Date((1_700_000_000 + 200) * 1000).toISOString(),
            blocksScanned: 101,
            txnsScanned: 1,
            blockCount: 200,
            blocksPending: 0,
        });
        expect(logged('scan ceiling: 200')).toBe(true);
        expect(logged('100-199/200 blocks (99.01%)')).toBe(true);
    });

    it('records the start block, every tenth block and each block with an ArchonBatch event', async () => {
        const { provider, gatekeeper } = setup({ config: { startBlock: 101 }, db: null });
        provider.getBlockNumber.mockResolvedValue(127);
        provider.getLogs.mockResolvedValueOnce([archonLog(113, 0, BATCH)]);

        await mediator.scanBlocks();

        expect(addedHeights(gatekeeper)).toEqual([101, 110, 113, 120]);
        expect(gatekeeper.addBlock).toHaveBeenCalledWith('ETH:mainnet', { hash: blockHash(113), height: 113, time: 1_700_000_113 });
    });

    it('records the block of a log whose DID is not valid, without discovering it', async () => {
        const { db, provider, gatekeeper } = setup({ db: null });
        provider.getBlockNumber.mockResolvedValue(107);
        provider.getLogs.mockResolvedValueOnce([archonLog(103, 0, 'did:cid:nonsense'), archonLog(104, 0, 'did:web:example.com')]);

        await mediator.scanBlocks();

        expect(db.db.discovered).toEqual([]);
        expect(addedHeights(gatekeeper)).toEqual([100, 103, 104]);
        expect(db.db.txnsScanned).toBe(2);
    });

    it('does not discover the same log twice', async () => {
        const { db, provider } = setup({ db: { discovered: [discovered(105, 3, BATCH)] } });
        provider.getBlockNumber.mockResolvedValue(107);
        provider.getLogs.mockResolvedValueOnce([archonLog(105, 3, BATCH)]);

        await mediator.scanBlocks();

        expect(db.db.discovered).toHaveLength(1);
    });

    it('reads each block once per range', async () => {
        const { provider } = setup({ db: null });
        provider.getBlockNumber.mockResolvedValue(107);
        provider.getLogs.mockResolvedValueOnce([archonLog(100, 0, BATCH), archonLog(100, 1, OTHER_BATCH)]);

        await mediator.scanBlocks();

        expect(provider.getBlock.mock.calls.filter(call => call[0] === 100)).toHaveLength(1);
    });

    it('stops with its cursor where it was when a block changes while it is scanned', async () => {
        const { db, provider } = setup({ db: null });
        provider.getBlockNumber.mockResolvedValue(107);
        provider.getLogs.mockResolvedValueOnce([archonLog(101, 0, BATCH), archonLog(103, 0, OTHER_BATCH, { blockHash: '0xother' })]);

        await expect(mediator.scanBlocks()).rejects.toThrow('Block 103 changed while it was scanned');

        expect(db.db.discovered.map(item => item.did)).toEqual([BATCH]);
        expect(db.db.height).toBe(0);
    });

    it('fails when a block cannot be read', async () => {
        const { provider } = setup({ db: null });
        provider.getBlockNumber.mockResolvedValue(107);
        provider.getBlock.mockResolvedValue(null);

        await expect(mediator.scanBlocks()).rejects.toThrow('Block unavailable: 100');
    });

    it('skips the scan while the start block is above the ceiling', async () => {
        const { provider } = setup({ config: { startBlock: 500 }, db: null });

        await mediator.scanBlocks();

        expect(logged('Skipping ETH:mainnet scan because start block 500 is ahead of the scan ceiling 200')).toBe(true);
        expect(provider.getLogs).not.toHaveBeenCalled();
    });

    it('continues after the stored block when it is still on the chain', async () => {
        const { provider } = setup({ db: { height: 150, hash: blockHash(150) } });

        await mediator.scanBlocks();

        expect(provider.getLogs).toHaveBeenCalledTimes(1);
        expect(provider.getLogs.mock.calls[0][0]).toMatchObject({ fromBlock: 151, toBlock: 200 });
    });
});

describe('the import ceiling', () => {
    it('is the head less the confirmation depth, and never below zero', async () => {
        const { provider } = setup();

        expect(await mediator.getImportCeiling()).toBe(200);

        provider.getBlockNumber.mockResolvedValue(1);
        expect(await mediator.getImportCeiling()).toBe(0);
    });

    it('fails when the head is not a block height', async () => {
        const { provider } = setup();
        provider.getBlockNumber.mockResolvedValue(null);

        await expect(mediator.getImportCeiling()).rejects.toThrow('Ethereum block height unavailable');

        provider.getBlockNumber.mockResolvedValue(-1);
        await expect(mediator.getImportCeiling()).rejects.toThrow('Ethereum block height unavailable');
    });
});

describe('reorganizations', () => {
    it('rewinds to the last checkpoint still on the chain and drops what was found above it', async () => {
        const { db, provider, gatekeeper } = setup({
            db: {
                height: 150,
                hash: '0xstale150',
                discovered: [discovered(115, 0, BATCH), discovered(135, 0, OTHER_BATCH)],
            },
        });
        // The Gatekeeper's checkpoints at 140 and 130 are on the old fork; 120 is still canonical.
        gatekeeper.getBlock.mockImplementation(async (_registry: string, height?: number) => {
            if (height === 120) return { height: 120, hash: blockHash(120), time: 1_700_000_120 };
            if (height === undefined) return null;
            return { height, hash: `0xold${height}`, time: 1 };
        });
        const reorgs = await metric('ethereum_reorgs_total');

        const start = await mediator.resolveScanStart(200);

        expect(logged('Reorg detected at height 150')).toBe(true);
        expect(await metric('ethereum_reorgs_total')).toBe(reorgs + 1);
        expect(gatekeeper.rewindRegistry).toHaveBeenCalledWith('ETH:mainnet', 121);
        expect(db.db.discovered.map(item => item.did)).toEqual([BATCH]);
        expect(db.db).toMatchObject({
            height: 120,
            hash: blockHash(120),
            time: new Date(1_700_000_120 * 1000).toISOString(),
            blocksScanned: 21,
            blockCount: 200,
            blocksPending: 80,
        });
        expect(start).toBe(121);
        expect(provider.getBlock).toHaveBeenCalledWith(150);
    });

    it('rewinds to the start block when no checkpoint is still on the chain', async () => {
        const { db, gatekeeper } = setup({ db: { height: 103, hash: '0xstale', discovered: [discovered(101, 0, BATCH)] } });

        expect(await mediator.resolveScanStart(200)).toBe(100);

        expect(gatekeeper.rewindRegistry).toHaveBeenCalledWith('ETH:mainnet', 100);
        expect(db.db).toMatchObject({ height: 99, hash: '', time: '', blocksScanned: 0, discovered: [] });
    });

    it('fails without changing anything when the checkpoint or the rewind is unavailable', async () => {
        const stale = { height: 150, hash: '0xstale150' };

        const first = setup({ db: stale });
        first.provider.getBlock.mockResolvedValueOnce(null);
        await expect(mediator.resolveScanStart(200)).rejects.toThrow('Stored checkpoint unavailable: 150');

        // The checkpoint at 140 matches the chain, then is gone when it is read again.
        const second = setup({ db: stale });
        let reads140 = 0;
        second.gatekeeper.getBlock.mockImplementation(async (_registry: string, height?: number) =>
            (height === 140 && ++reads140 === 1 ? { height: 140, hash: blockHash(140), time: 1 } : null));
        await expect(mediator.resolveScanStart(200)).rejects.toThrow('Rewind checkpoint unavailable');

        const third = setup({ db: stale });
        third.gatekeeper.rewindRegistry.mockResolvedValue(false);
        await expect(mediator.resolveScanStart(200)).rejects.toThrow('Gatekeeper rewind failed');
        expect(third.db.db.height).toBe(150);

        const fourth = setup({ db: { height: 150, hash: '0xstale150' } });
        fourth.gatekeeper.getBlock.mockResolvedValue({ height: 149, hash: blockHash(149), time: 1 });
        fourth.provider.getBlock.mockImplementation(async (height: number) => (height === 150
            ? { number: 150, hash: blockHash(150), timestamp: 1 }
            : null));
        await expect(mediator.resolveScanStart(200)).rejects.toThrow('Canonical block unavailable: 149');
    });

    it('writes the ceiling only when it changes', async () => {
        const { db } = setup({ db: { height: 150, hash: blockHash(150), blockCount: 200, blocksPending: 50 } });
        const save = jest.spyOn(db, 'saveDb');

        await mediator.resolveScanStart(200);
        expect(save).not.toHaveBeenCalled();

        await mediator.resolveScanStart(201);
        expect(db.db).toMatchObject({ blockCount: 201, blocksPending: 51 });
    });
});

describe('importing batches', () => {
    it('imports a discovered batch with its chain position', async () => {
        const { db, gatekeeper } = setup({ db: { discovered: [discovered(150, 4, BATCH)] } });

        await mediator.importBatches();

        expect(gatekeeper.importBatchByCids).toHaveBeenCalledWith(['cid1', 'cid2'], {
            registry: 'ETH:mainnet',
            time: new Date((1_700_000_000 + 150) * 1000).toISOString(),
            ordinal: [150, 4],
            registration: { height: 150, index: 4, txid: '0xtx150-4', batch: BATCH },
        });
        expect(db.db.discovered[0]).toMatchObject(DONE);
        expect(db.db.discovered[0].error).toBeUndefined();
        expect(logged('"batchComplete": true')).toBe(true);
        expect(logged('"alreadySeen": 0')).toBe(true);
    });

    it('leaves a batch above the import ceiling, a failed one and a finished one alone', async () => {
        const { gatekeeper } = setup({
            db: {
                discovered: [
                    discovered(201, 0, BATCH),
                    discovered(150, 0, BATCH, { error: 'earlier' }),
                    discovered(151, 0, OTHER_BATCH, DONE),
                ],
            },
        });

        await mediator.importBatches();

        expect(gatekeeper.getGenesis).not.toHaveBeenCalled();
    });

    it('imports a batch again while the Gatekeeper still has its events pending', async () => {
        const waiting = { ...DONE, processed: { ...DONE.processed, pending: 3, pendingBatches: [BATCH] } };
        const elsewhere = { ...DONE, processed: { ...DONE.processed, pending: 3, pendingBatches: [OTHER_BATCH] } };
        const olderGatekeeper = { ...DONE, processed: { ...DONE.processed, pending: 3 } };
        const { gatekeeper } = setup({
            db: {
                discovered: [
                    discovered(150, 0, BATCH, waiting),
                    discovered(151, 0, BATCH, elsewhere),
                    discovered(152, 0, BATCH, olderGatekeeper),
                ],
            },
        });

        await mediator.importBatches();

        expect(gatekeeper.importBatchByCids).toHaveBeenCalledTimes(2);
    });

    it('ignores a DID that holds no version 1 batch', async () => {
        for (const didDocumentData of [{}, { batch: { version: 2, ops: ['cid1'] } }, { batch: { version: 1, ops: [] } }, { batch: { version: 1 } }]) {
            const { db, gatekeeper } = setup({ db: { discovered: [discovered(150, 0, BATCH)] } });
            gatekeeper.getGenesis.mockResolvedValue({ didDocumentData });

            await mediator.importBatches();

            expect(gatekeeper.importBatchByCids).not.toHaveBeenCalled();
            expect(db.db.discovered[0].error).toBeUndefined();
        }
    });

    it('refuses a batch whose anchored hash is not the hash of its DID', async () => {
        const { db, gatekeeper } = setup({ db: { discovered: [discovered(150, 0, BATCH, { batchHash: hashOf(OTHER_BATCH) })] } });
        const errors = await metric('ethereum_import_errors_total');

        await mediator.importBatches();

        expect(gatekeeper.importBatchByCids).not.toHaveBeenCalled();
        expect(db.db.discovered[0].error).toBe(`Batch hash mismatch: expected ${hashOf(BATCH)}`);
        expect(await metric('ethereum_import_errors_total')).toBe(errors + 1);
    });

    it('accepts the anchored hash in either case', async () => {
        const { gatekeeper } = setup({ db: { discovered: [discovered(150, 0, BATCH, { batchHash: hashOf(BATCH).toUpperCase().replace('0X', '0x') })] } });

        await mediator.importBatches();

        expect(gatekeeper.importBatchByCids).toHaveBeenCalled();
    });

    it('marks a batch whose operations were not all accounted for', async () => {
        const { db, gatekeeper } = setup({ db: { discovered: [discovered(150, 0, BATCH)] } });
        gatekeeper.importBatchByCids.mockResolvedValue({ queued: 1, processed: 0, rejected: 0, total: 1 });

        await mediator.importBatches();

        expect(db.db.discovered[0].error).toBe('Incomplete batch: 1/2 operation(s) accounted for');
    });

    it('records a failed import and keeps what the Gatekeeper accepted', async () => {
        const { db, gatekeeper } = setup({ db: { discovered: [discovered(150, 0, BATCH)] } });
        gatekeeper.processEvents.mockRejectedValue({ error: 'busy' });

        await mediator.importBatches();

        expect(db.db.discovered[0].error).toBe('{"error":"busy"}');
        expect(db.db.discovered[0].imported).toEqual(DONE.imported);
    });

    it('records the message of an Error thrown by the Gatekeeper client', async () => {
        const { db, gatekeeper } = setup({ db: { discovered: [discovered(150, 0, BATCH)] } });
        gatekeeper.importBatchByCids.mockRejectedValue(new Error('Gatekeeper did not respond: timeout of 30000ms exceeded'));

        await mediator.importBatches();

        expect(db.db.discovered[0].error).toContain('Gatekeeper did not respond: timeout of 30000ms exceeded');
    });

    it('skips a batch it cannot read and goes on to the next', async () => {
        const { db, gatekeeper } = setup({ db: { discovered: [discovered(150, 0, BATCH), discovered(151, 0, OTHER_BATCH)] } });
        gatekeeper.getGenesis.mockRejectedValueOnce({ error: 'not found' });

        await mediator.importBatches();

        expect(logged(`Skipping batch ${BATCH} at block 150: not found`)).toBe(true);
        expect(db.db.discovered[0].error).toBe('not found');
        expect(db.db.discovered[1]).toMatchObject(DONE);
    });

    it('retries each failed import, including one the Gatekeeper already accepted', async () => {
        const { db, gatekeeper } = setup({
            db: {
                discovered: [
                    discovered(150, 0, BATCH, { error: 'earlier', imported: DONE.imported }),
                    discovered(151, 0, OTHER_BATCH, { error: 'earlier' }),
                    discovered(152, 0, OTHER_BATCH, DONE),
                ],
            },
        });
        gatekeeper.getGenesis.mockImplementation(async (did: string) => {
            if (did === OTHER_BATCH) throw new Error('unreachable');
            return { didDocumentData: { batch: { version: 1, ops: ['cid1', 'cid2'] } } };
        });

        await mediator.retryFailedImports();

        expect(logged('Retrying 2 failed import(s)...')).toBe(true);
        expect(db.db.discovered[0]).toMatchObject(DONE);
        expect(db.db.discovered[0].error).toBeUndefined();
        expect(logged(`Retry failed for ${OTHER_BATCH}:`)).toBe(true);
        expect(db.db.discovered[1].error).toContain('unreachable');
    });

    it('retries nothing when nothing failed', async () => {
        const { gatekeeper } = setup({ db: { discovered: [discovered(150, 0, BATCH, DONE)] } });

        await mediator.retryFailedImports();

        expect(gatekeeper.getGenesis).not.toHaveBeenCalled();
        expect(logged('Retrying')).toBe(false);
    });

    it('removes duplicate discoveries, keeping the most complete', async () => {
        const plain = discovered(150, 0, BATCH);
        const failed = discovered(150, 0, BATCH, { error: 'x', imported: DONE.imported });
        const done = discovered(150, 0, BATCH, DONE);
        const other = discovered(151, 0, OTHER_BATCH);
        const { db } = setup({ db: { discovered: [plain, failed, done, other, other] } });

        await mediator.dedupeDiscovered();

        expect(db.db.discovered).toEqual([done, other]);
        expect(logged('Removed 3 duplicate discovered item(s)')).toBe(true);

        const second = setup({ db: { discovered: [plain, failed] } });
        await mediator.dedupeDiscovered();
        expect(second.db.db.discovered).toEqual([failed]);
    });

    it('leaves a list without duplicates as it is', async () => {
        const { db } = setup({ db: { discovered: [discovered(150, 0, BATCH)] } });
        const save = jest.spyOn(db, 'saveDb');

        await mediator.dedupeDiscovered();

        expect(logged('Removed')).toBe(false);
        expect(save).toHaveBeenCalledTimes(1);
        expect(db.db.discovered).toHaveLength(1);
    });
});

describe('anchoring', () => {
    const LONG_AGO = new Date(0).toISOString();

    function queued(gatekeeper: ReturnType<typeof fakeGatekeeper>, ...ops: unknown[]) {
        gatekeeper.getQueue.mockResolvedValue(ops);
    }

    it('waits for the export interval, starting it on the first pass', async () => {
        const { db, gatekeeper } = setup({ db: {} });

        await mediator.anchorBatch();
        expect(db.db.lastExport).toBeDefined();

        await mediator.anchorBatch();
        expect(gatekeeper.getQueue).not.toHaveBeenCalled();
    });

    it('does nothing while the wallet holds less than the gas floor', async () => {
        const { http, gatekeeper } = setup({ db: { lastExport: LONG_AGO } });
        http.wallet.balanceWei = '999';

        await mediator.anchorBatch();

        expect(logged('below gas floor 1000000000000000 wei. Send ETH:mainnet gas funds to 0xfunding')).toBe(true);
        expect(await metric('ethereum_wallet_insufficient_funds')).toBe(1);
        expect(gatekeeper.getQueue).not.toHaveBeenCalled();
    });

    it('does nothing while the wallet cannot be reached', async () => {
        const { http, gatekeeper } = setup({ db: { lastExport: LONG_AGO } });
        http.wallet.balanceWei = new Error('ECONNREFUSED');

        await mediator.anchorBatch();

        expect(logged('ETH:mainnet wallet service not accessible')).toBe(true);
        expect(await metric('ethereum_wallet_unreachable')).toBe(1);
        expect(gatekeeper.getQueue).not.toHaveBeenCalled();
    });

    it('reports an empty queue', async () => {
        setup({ db: { lastExport: LONG_AGO } });

        await mediator.anchorBatch();

        expect(logged('empty ETH:mainnet queue')).toBe(true);
    });

    it('creates a batch, anchors it and clears the queue', async () => {
        const { db, gatekeeper, keymaster, http } = setup({ db: { lastExport: LONG_AGO } });
        queued(gatekeeper, { op: 1 }, { op: 2 });
        const anchored = await metric('ethereum_batches_anchored_total');

        await mediator.anchorBatch();

        const opids = ['cid-{"op":1}', 'cid-{"op":2}'];
        expect(keymaster.createAsset).toHaveBeenCalledWith({ batch: { version: 1, ops: opids } }, { registry: 'hyperswarm', controller: 'node' });
        expect(http.axios.post).toHaveBeenCalledWith(
            'http://wallet:4241/api/v1/wallet/anchor',
            { contract: CONTRACT, batchDid: BATCH, batchHash: hashOf(BATCH), opCount: 2 },
            { headers: { 'Content-Type': 'application/json', 'X-Archon-Admin-Key': 'admin-key' } },
        );
        expect(logged('Transaction broadcast with txid: 0xanchor1')).toBe(true);
        expect(gatekeeper.clearQueue).toHaveBeenCalledWith('ETH:mainnet', [{ op: 1 }, { op: 2 }]);
        expect(db.db.registered).toEqual([{ did: BATCH, txid: '0xanchor1', batchHash: hashOf(BATCH) }]);
        expect(db.db.pending).toEqual({ txids: ['0xanchor1'], blockCount: 202, batchDid: BATCH, batchHash: hashOf(BATCH), opCount: 2 });
        expect(db.db.pendingBatch).toBeUndefined();
        expect(db.db.lastExport).not.toBe(LONG_AGO);
        expect(await metric('ethereum_batches_anchored_total')).toBe(anchored + 1);
    });

    it('creates the batch on pin when the node supports it, and sends no admin key it does not have', async () => {
        const { gatekeeper, keymaster, http } = setup({ config: { adminApiKey: undefined }, db: { lastExport: LONG_AGO } });
        gatekeeper.listRegistries.mockResolvedValue(['hyperswarm', 'pin', 'ETH:mainnet']);
        queued(gatekeeper, { op: 1 });

        await mediator.anchorBatch();

        expect(keymaster.createAsset.mock.calls[0][1]).toEqual({ registry: 'pin', controller: 'node' });
        expect(http.axios.post.mock.calls[0][2]).toEqual({ headers: { 'Content-Type': 'application/json' } });
    });

    it('keeps a batch whose anchor failed and anchors the same batch next time', async () => {
        const { db, gatekeeper, keymaster, http } = setup({ db: { lastExport: LONG_AGO } });
        queued(gatekeeper, { op: 1 });
        http.wallet.anchor = () => { throw new Error('insufficient funds for gas'); };
        const failures = await metric('ethereum_anchor_failures_total');

        await mediator.anchorBatch();

        expect(logged(`Anchor attempt failed for batch ${BATCH}: Wallet anchor request failed: insufficient funds for gas. Retrying it unchanged.`)).toBe(true);
        expect(await metric('ethereum_anchor_failures_total')).toBe(failures + 1);
        expect(db.db.pendingBatch).toEqual({ did: BATCH, opids: ['cid-{"op":1}'] });
        expect(gatekeeper.clearQueue).not.toHaveBeenCalled();

        http.wallet.anchor = () => ({ txid: '0xanchor2' });
        await mediator.anchorBatch();

        expect(keymaster.createAsset).toHaveBeenCalledTimes(1);
        expect(logged(`Reusing batch ${BATCH} from the previous attempt (1 operation(s))`)).toBe(true);
        expect(db.db.registered).toEqual([{ did: BATCH, txid: '0xanchor2', batchHash: hashOf(BATCH) }]);
    });

    it('counts an anchor that produced no transaction', async () => {
        const { db, gatekeeper, http } = setup({ db: { lastExport: LONG_AGO } });
        queued(gatekeeper, { op: 1 });
        http.wallet.anchor = () => ({});

        await mediator.anchorBatch();

        expect(logged(`Anchor attempt for batch ${BATCH} produced no transaction. Retrying it unchanged.`)).toBe(true);
        expect(db.db.registered).toEqual([]);
        expect(gatekeeper.clearQueue).not.toHaveBeenCalled();
    });

    it('retries only the clear for a batch that is anchored', async () => {
        const { db, gatekeeper, http } = setup({ db: { lastExport: LONG_AGO } });
        queued(gatekeeper, { op: 1 });
        gatekeeper.clearQueue.mockResolvedValueOnce(false);

        await mediator.anchorBatch();

        expect(logged(`Anchored batch ${BATCH} but could not clear 1 operation(s) from the ETH:mainnet queue`)).toBe(true);
        expect(db.db.pendingBatch).toEqual({ did: BATCH, opids: ['cid-{"op":1}'], txid: '0xanchor1' });

        await db.updateDb(data => { data.pending = undefined; data.lastExport = LONG_AGO; });
        await mediator.anchorBatch();

        expect(logged(`Batch ${BATCH} is anchored; retrying the queue clear`)).toBe(true);
        expect(http.axios.post).toHaveBeenCalledTimes(1);
        expect(db.db.pendingBatch).toBeUndefined();
    });

    it('keeps an anchored batch while its clear still fails, and drops it once nothing it covers is queued', async () => {
        const pendingBatch = { did: BATCH, opids: ['cid-{"op":1}'], txid: '0xanchor1' };
        const { db, gatekeeper } = setup({ db: { lastExport: LONG_AGO, pendingBatch } });
        queued(gatekeeper, { op: 1 });
        gatekeeper.clearQueue.mockResolvedValue(false);

        await mediator.anchorBatch();
        expect(db.db.pendingBatch).toEqual(pendingBatch);

        queued(gatekeeper, { op: 9 });
        await mediator.anchorBatch();
        expect(db.db.pendingBatch).toBeUndefined();
        expect(gatekeeper.clearQueue).toHaveBeenCalledTimes(1);
    });

    it('discards a batch none of whose operations are queued any longer', async () => {
        const { db, gatekeeper, keymaster } = setup({ db: { lastExport: LONG_AGO, pendingBatch: { did: OTHER_BATCH, opids: ['cid-gone'] } } });
        queued(gatekeeper, { op: 1 });

        await mediator.anchorBatch();

        expect(logged(`Discarding batch ${OTHER_BATCH}: none of its operations remain queued`)).toBe(true);
        expect(keymaster.createAsset).toHaveBeenCalled();
        expect(db.db.pendingBatch).toBeUndefined();
    });

    describe('an anchor waiting to be confirmed', () => {
        const pending = { txids: ['0xanchor1'], blockCount: 200, batchDid: BATCH, batchHash: hashOf(BATCH), opCount: 2 };

        it('stops waiting once it is confirmed and anchors what is queued', async () => {
            const { db, http, gatekeeper } = setup({ db: { lastExport: LONG_AGO, pending } });
            http.wallet.transactions['0xanchor1'] = { confirmations: 3 };

            await mediator.anchorBatch();

            expect(db.db.pending).toBeUndefined();
            expect(gatekeeper.getQueue).toHaveBeenCalled();
        });

        it('waits while it is within the timeout, also when the wallet cannot say', async () => {
            const { http, gatekeeper } = setup({ db: { lastExport: LONG_AGO, pending } });
            http.wallet.transactions['0xanchor1'] = { confirmations: 0 };

            await mediator.anchorBatch();

            expect(logged('pending txid 0xanchor1 (2/120 blocks)')).toBe(true);
            expect(gatekeeper.getQueue).not.toHaveBeenCalled();

            http.wallet.transactions['0xanchor1'] = new Error('500');
            await mediator.anchorBatch();
            expect(gatekeeper.getQueue).not.toHaveBeenCalled();
        });

        it('bumps the fee of a stale anchor', async () => {
            const { db, http, provider } = setup({ db: { lastExport: LONG_AGO, pending } });
            http.wallet.transactions['0xanchor1'] = { confirmations: 0 };
            provider.getBlockNumber.mockResolvedValue(320);

            await mediator.anchorBatch();

            expect(http.axios.post).toHaveBeenCalledWith('http://wallet:4241/api/v1/wallet/bump-fee', { txid: '0xanchor1' }, expect.anything());
            expect(db.db.pending).toEqual({ ...pending, txids: ['0xanchor1', '0xbumped'], blockCount: 320 });
            expect(logged('Bumped pending ETH:mainnet anchor tx 0xanchor1: 0xbumped')).toBe(true);
        });

        it('stops waiting when the bump finds the anchor confirmed', async () => {
            const { db, http, provider, gatekeeper } = setup({ db: { lastExport: LONG_AGO, pending } });
            provider.getBlockNumber.mockResolvedValue(320);
            http.wallet.bumpFee = () => ({ confirmations: 1 });

            await mediator.anchorBatch();

            expect(db.db.pending).toBeUndefined();
            expect(gatekeeper.getQueue).toHaveBeenCalled();
        });

        it('anchors the batch again when the fee cannot be bumped', async () => {
            const { db, http, provider } = setup({ db: { lastExport: LONG_AGO, pending } });
            provider.getBlockNumber.mockResolvedValue(320);
            http.wallet.bumpFee = () => { throw new Error('replacement underpriced'); };
            http.wallet.anchor = () => ({ txid: '0xanchor2' });

            await mediator.anchorBatch();

            expect(logged('Unable to bump pending ETH:mainnet anchor tx 0xanchor1:')).toBe(true);
            expect(logged(`Re-anchored stale ETH:mainnet batch ${BATCH}: 0xanchor2`)).toBe(true);
            expect(db.db.pending).toEqual({ ...pending, txids: ['0xanchor1', '0xanchor2'], blockCount: 320 });
            expect(http.axios.post.mock.calls[1][1]).toEqual({ contract: CONTRACT, batchDid: BATCH, batchHash: hashOf(BATCH), opCount: 2 });
        });

        it('keeps waiting when it cannot anchor the batch again either', async () => {
            const { db, http, provider, gatekeeper } = setup({ db: { lastExport: LONG_AGO, pending: { ...pending, opCount: undefined } } });
            provider.getBlockNumber.mockResolvedValue(320);
            http.wallet.bumpFee = () => ({});
            http.wallet.anchor = (body: any) => { throw new Error(`no gas for ${body.opCount}`); };

            await mediator.anchorBatch();

            expect(logged(`Unable to re-anchor stale ETH:mainnet batch ${BATCH}: RequestFailedError: Wallet anchor request failed: no gas for 0`)).toBe(true);
            expect(db.db.pending!.txids).toEqual(['0xanchor1']);
            expect(gatekeeper.getQueue).not.toHaveBeenCalled();
        });

        it('forgets a stale anchor it has no batch for', async () => {
            const { db, http, provider, gatekeeper } = setup({ db: { lastExport: LONG_AGO, pending: { txids: [], blockCount: 100 } } });
            provider.getBlockNumber.mockResolvedValue(320);

            await mediator.anchorBatch();

            expect(http.axios.post).not.toHaveBeenCalledWith(expect.stringContaining('bump-fee'), expect.anything(), expect.anything());
            expect(logged('Cleared stale ETH:mainnet pending anchor after 220 block(s)')).toBe(true);
            expect(db.db.pending).toBeUndefined();
            expect(gatekeeper.getQueue).toHaveBeenCalled();
        });

        it('never times out when the timeout is zero', async () => {
            const { http, provider } = setup({ config: { pendingTxTimeoutBlocks: 0 }, db: { lastExport: LONG_AGO, pending } });
            provider.getBlockNumber.mockResolvedValue(10_000);

            await mediator.anchorBatch();

            expect(http.axios.post).not.toHaveBeenCalled();
            expect(logged('pending txid 0xanchor1 (9800/0 blocks)')).toBe(true);
        });
    });
});

describe('connecting to the chain and the wallet', () => {
    it('needs the registry contract address', async () => {
        const { provider } = setup({ config: { contractAddress: 'not an address' } });

        expect(await mediator.waitForChain()).toBe(false);
        expect(logged('ARCHON_ETH_CONTRACT must be configured with the canonical Archon registry contract address')).toBe(true);
        expect(provider.getNetwork).not.toHaveBeenCalled();
    });

    it('waits for a node on the configured chain and, when only reading, does not ask for a wallet', async () => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
        const { provider, http } = setup({ config: { exportInterval: 0 } });
        provider.getNetwork.mockRejectedValueOnce(new Error('ECONNREFUSED'));
        provider.getNetwork.mockResolvedValueOnce({ chainId: 11155111n });

        const ready = mediator.waitForChain();
        await jest.advanceTimersByTimeAsync(4000);

        expect(await ready).toBe(true);
        expect(logged('Connecting to ETH:mainnet JSON-RPC at http://geth:8545')).toBe(true);
        expect(logged('Waiting for ETH:mainnet node: ECONNREFUSED')).toBe(true);
        expect(logged('Waiting for ETH:mainnet node: RPC chain ID 11155111 does not match configured chain ID 1')).toBe(true);
        expect(logged('Connected to chain ID 1')).toBe(true);
        expect(http.axios.get).not.toHaveBeenCalled();
    });

    it('needs a wallet service to anchor', async () => {
        setup({ config: { walletURL: undefined } });

        expect(await mediator.waitForChain()).toBe(false);
        expect(logged('ARCHON_WALLET_URL is required for export mode')).toBe(true);
    });

    it('waits for the wallet and reads its funding at startup', async () => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
        const { http } = setup();
        http.wallet.balanceWei = '999';
        http.axios.get.mockRejectedValueOnce(new Error('ECONNREFUSED'));

        const ready = mediator.waitForChain();
        await jest.advanceTimersByTimeAsync(5000);

        expect(await ready).toBe(true);
        expect(logged('Waiting for wallet service...')).toBe(true);
        expect(logged('Wallet balance: 9.99e-16, funding address: 0xfunding')).toBe(true);
        expect(await metric('ethereum_wallet_insufficient_funds')).toBe(1);
    });

    it('starts anyway when the funding cannot be read', async () => {
        const { http } = setup();
        const get = http.axios.get.getMockImplementation()!;
        let balanceReads = 0;
        http.axios.get.mockImplementation(async (url: string, options?: unknown) => {
            if (url.endsWith('/balance') && ++balanceReads > 1) throw new Error('gone');
            return get(url, options);
        });

        expect(await mediator.waitForChain()).toBe(true);
        expect(logged('ETH:mainnet wallet funding could not be read at startup')).toBe(true);
    });
});

describe('syncing block checkpoints', () => {
    it('adds the start block and every tenth block when the Gatekeeper has none', async () => {
        const { provider, gatekeeper } = setup({ config: { startBlock: 95 } });
        provider.getBlockNumber.mockResolvedValue(122);

        await mediator.syncBlocks();

        expect(logged('No ETH:mainnet blocks found in gatekeeper; syncing from configured start block 95')).toBe(true);
        expect(addedHeights(gatekeeper)).toEqual([95, 100, 110, 120]);
        expect(logged('sync ceiling: 120')).toBe(true);
    });

    it('continues after the latest block the Gatekeeper has', async () => {
        const { gatekeeper } = setup();
        gatekeeper.getBlock.mockImplementation(async (_registry: string, height?: number) => (height === undefined ? { height: 175 } : { height }));

        await mediator.syncBlocks();

        expect(addedHeights(gatekeeper)).toEqual([180, 190, 200]);
    });

    it('reports when it is already synced', async () => {
        const { gatekeeper } = setup();
        gatekeeper.getBlock.mockImplementation(async (_registry: string, height?: number) => (height === undefined ? { height: 200 } : { height }));

        await mediator.syncBlocks();

        expect(logged('Gatekeeper ETH:mainnet blocks are already synced through height 200')).toBe(true);
        expect(gatekeeper.addBlock).not.toHaveBeenCalled();
    });

    it('starts again from the start block when the Gatekeeper lacks it', async () => {
        const { provider, gatekeeper } = setup();
        provider.getBlockNumber.mockResolvedValue(112);
        gatekeeper.getBlock.mockImplementation(async (_registry: string, height?: number) => (height === undefined ? { height: 300 } : null));

        await mediator.syncBlocks();

        expect(logged('Gatekeeper ETH:mainnet is missing configured start block 100; resyncing from configured start block')).toBe(true);
        expect(addedHeights(gatekeeper)).toEqual([100, 110]);
    });

    it('skips a start block above the ceiling and logs a failure', async () => {
        const { provider, gatekeeper } = setup({ config: { startBlock: 500 } });

        await mediator.syncBlocks();
        expect(logged('Skipping ETH:mainnet sync because start block 500 is ahead of the sync ceiling 200')).toBe(true);

        provider.getBlockNumber.mockRejectedValue(new Error('down'));
        await mediator.syncBlocks();
        expect(logged('Error syncing blocks:')).toBe(true);

        const second = setup();
        second.provider.getBlock.mockResolvedValue(null);
        await mediator.syncBlocks();
        expect(gatekeeper.addBlock).not.toHaveBeenCalled();
        expect(second.gatekeeper.addBlock).not.toHaveBeenCalled();
    });
});

describe('the loops', () => {
    beforeEach(() => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    });

    it('scans, imports and retries, then waits for the next pass', async () => {
        const { gatekeeper, db } = setup({ db: { height: 200, hash: blockHash(200), discovered: [discovered(150, 0, BATCH, { error: 'old' })] } });

        await mediator.importLoop();

        expect(gatekeeper.getGenesis).toHaveBeenCalledWith(BATCH);
        expect(db.db.discovered[0].error).toBeUndefined();
        expect(logged('import loop waiting 1 minute(s)...')).toBe(true);
        expect(jest.getTimerCount()).toBe(1);
    });

    it('names the stage that failed and still schedules the next pass', async () => {
        const { provider, db, config } = setup();
        provider.getBlockNumber.mockRejectedValue({ error: 'RPC down' });

        await mediator.importLoop();
        expect(logged('Error in importLoop during scanBlocks: RPC down')).toBe(true);
        expect(jest.getTimerCount()).toBe(1);

        // A scan that has nothing to read loads the database once; the import
        // loads it next.
        provider.getBlockNumber.mockResolvedValue(202);
        await db.updateDb(data => { data.blockCount = 200; data.blocksPending = 0; });
        config.startBlock = 500;
        const load = db.loadDb.bind(db);
        let loads = 0;
        jest.spyOn(db, 'loadDb').mockImplementation(async () => {
            loads += 1;
            if (loads === 2) throw new Error('disk');
            return load();
        });
        await mediator.importLoop();
        expect(logged('Error in importLoop during importBatches: Error: disk')).toBe(true);
    });

    it('does not run a second pass while one is running', async () => {
        const { provider } = setup({ db: { height: 200, hash: blockHash(200) } });
        let release!: () => void;
        provider.getBlockNumber.mockImplementationOnce(() => new Promise<number>(resolve => { release = () => resolve(202); }));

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

        expect(logged('ethereum-mediator must have ARCHON_NODE_ID configured')).toBe(true);
        expect(openPersister).not.toHaveBeenCalled();
    });

    it('opens the database, connects, serves metrics and schedules both loops', async () => {
        const duplicate = discovered(150, 0, BATCH, { error: 'x', ...DONE });
        const preloaded = { discovered: [discovered(160, 0, OTHER_BATCH, DONE)] };
        const { db: before, gatekeeper, keymaster, openPersister } = setup({ config: { reimport: true }, db: preloaded });
        const untouched = JSON.parse(JSON.stringify(before.db));
        // The database main() opens is not the one configured before it ran.
        const db = new MemoryDb({ discovered: [duplicate, duplicate], registered: [{ did: BATCH, txid: '0xanchor1', batchHash: hashOf(BATCH) }] });
        openPersister.mockResolvedValue(db);

        await mediator.main();

        expect(openPersister).toHaveBeenCalled();
        expect(db.db.discovered).toEqual([discovered(150, 0, BATCH)]);
        expect(before.db).toEqual(untouched);
        const connection = { apiKey: 'admin-key', waitUntilReady: true, intervalSeconds: 5, chatty: true };
        expect(gatekeeper.connect).toHaveBeenCalledWith({ url: 'http://gatekeeper:4224', ...connection });
        expect(keymaster.connect).toHaveBeenCalledWith({ url: 'http://keymaster:4226', ...connection });
        expect(app.listen).toHaveBeenCalledWith(4239, expect.any(Function));
        expect(gatekeeper.addBlock).toHaveBeenCalled();
        expect(logged('Importing operations every 1 minute(s)')).toBe(true);
        expect(logged('Exporting operations every 10 minute(s)')).toBe(true);
        expect(logged('Wallet service: http://wallet:4241')).toBe(true);
        expect(jest.getTimerCount()).toBe(2);

        const res: any = { set: jest.fn(), end: jest.fn(), json: jest.fn(), status: jest.fn(() => res) };
        await routes['/metrics']({}, res);
        expect(res.end).toHaveBeenCalledWith(expect.stringContaining('ethereum_dids_registered 1'));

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

    it('schedules nothing when it only reads and imports nothing', async () => {
        setup({ config: { exportInterval: 0, importInterval: 0, nodeID: undefined } });

        await mediator.main();

        expect(logged('Importing operations')).toBe(false);
        expect(logged('Exporting operations')).toBe(false);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('logs the RPC URL without its key', async () => {
        setup({ config: { rpcUrl: 'https://eth-mainnet.g.alchemy.com/v2/SECRETKEY123' } });

        await mediator.main();

        expect(logged('Connecting to ETH:mainnet JSON-RPC at https://eth-mainnet.g.alchemy.com/…')).toBe(true);
        expect(logs.join('\n')).not.toContain('SECRETKEY123');
    });

    it('logs an RPC error without the key in its request URL', async () => {
        // An RPC provider that refuses the key, as Alchemy does. ethers puts the
        // request URL in the message and stack of the error it throws.
        const server = createServer((_req, res) => {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Must be authenticated!' }));
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const rpcUrl = `${origin}/v2/SECRETKEY123`;
        const { JsonRpcProvider } = await import(serviceRequire.resolve('ethers'));
        const provider = new JsonRpcProvider(rpcUrl, 1);

        try {
            // The deadline below is read from the real clock.
            jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'hrtime'] });
            setup({ config: { rpcUrl }, provider });

            // main() keeps waiting for the node; the first failure is enough.
            void mediator.main();
            const deadline = process.hrtime.bigint() + 5_000_000_000n;
            while (!logged('Waiting for ETH:mainnet node') && process.hrtime.bigint() < deadline) {
                await new Promise(resolve => setImmediate(resolve));
            }

            expect(logged(`Waiting for ETH:mainnet node: server response 401 Unauthorized`)).toBe(true);
            expect(logged(`"requestUrl": "${origin}/…"`)).toBe(true);
            expect(logs.join('\n')).not.toContain('SECRETKEY123');
        } finally {
            provider.destroy();
            await new Promise(resolve => server.close(resolve));
        }
    });
});

describe('an RPC failure during import', () => {
    it('stores and logs the error without the key in its request URL', async () => {
        const server = createServer((_req, res) => {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Must be authenticated!' }));
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const rpcUrl = `${origin}/v2/SECRETKEY123`;
        const { JsonRpcProvider } = await import(serviceRequire.resolve('ethers'));
        const provider = new JsonRpcProvider(rpcUrl, 1);

        try {
            // getImportCeiling() asks the node for its height before each batch.
            const { db } = setup({ config: { rpcUrl }, provider, db: { discovered: [discovered(150, 0, BATCH)] } });

            await mediator.importBatches();
            await mediator.retryFailedImports();

            const [item] = db.db.discovered;
            expect(item.error).toContain('server response 401 Unauthorized');
            expect(item.error).toContain(`"requestUrl": "${origin}/…"`);
            expect(JSON.stringify(db.db)).not.toContain('SECRETKEY123');
            expect(logs.join('\n')).not.toContain('SECRETKEY123');
        } finally {
            provider.destroy();
            await new Promise(resolve => server.close(resolve));
        }
    });

    it('stores a rejection without a reason as a string', async () => {
        const { db, gatekeeper } = setup({ db: { discovered: [discovered(150, 0, BATCH)] } });
        gatekeeper.getGenesis.mockImplementation(() => Promise.reject(undefined));

        await expect(mediator.importBatches()).resolves.toBe(true);
        expect(db.db.discovered[0].error).toBe('undefined');

        await expect(mediator.retryFailedImports()).resolves.toBeUndefined();
        expect(db.db.discovered[0].error).toBe('undefined');
    });
});
