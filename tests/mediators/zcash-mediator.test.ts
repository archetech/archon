import { jest } from '@jest/globals';
import { createHash } from 'node:crypto';
import nock from 'nock';
import { CID } from 'multiformats/cid';
import { create as digestOf } from 'multiformats/hashes/digest';
import promClient from 'prom-client';
import CipherNode from '@didcid/cipher/node';
import AbstractDB from '../../services/mediators/zcash/src/db/abstract-db.ts';
import ZecRpcClient from '../../services/mediators/zcash/src/rpc.ts';
import type { DiscoveredItem, MediatorDb } from '../../services/mediators/zcash/src/types.ts';

// nock patches the http module and the global Headers class, which every test
// file shares. Restoring them lets this file's module graph be collected.
afterAll(() => {
    nock.restore();
});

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

const mediator = await import('../../services/mediators/zcash/src/zcash-mediator.ts');

function didOf(text: string): string {
    return `did:cid:${CID.create(1, 0x0200, digestOf(0x12, createHash('sha256').update(text).digest())).toString()}`;
}

const BATCH = didOf('batch');
const OTHER_BATCH = didOf('other batch');

function hex(text: string): string {
    return Buffer.from(text).toString('hex');
}

// A verbose block as Zebra returns it for getblock with verbosity 2.
function verboseBlock(txs: { txid: string; asm?: (string | undefined)[] }[], time = 1_700_000_000) {
    return {
        time,
        tx: txs.map(tx => ({
            txid: tx.txid,
            vout: (tx.asm ?? []).map(asm => (asm === undefined ? {} : { scriptPubKey: { asm } })),
        })),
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
        chain: 'ZEC:mainnet',
        network: 'mainnet',
        host: 'zebra',
        port: 8232,
        importInterval: 1,
        exportInterval: 10,
        feeConf: 1,
        feeMax: 0.0001,
        feeFallback: 10,
        feeOracleUrl: '',
        rbfEnabled: true,
        startBlock: 100,
        reorgDepth: 6,
        reimport: false,
        db: 'json',
        dbName: 'ZEC-mainnet',
        metricsPort: 4239,
        ...overrides,
    };
}

function fakeGatekeeper() {
    return {
        connect: jest.fn(async () => {}),
        listRegistries: jest.fn(async () => ['hyperswarm', 'ZEC:mainnet']),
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

function fakeZec() {
    return {
        getBlockCount: jest.fn(async () => 900),
        getBlockHash: jest.fn(async (height: number) => `hash${height}`),
        getBlockHeader: jest.fn(async (_hash: string): Promise<any> => ({ time: 1_700_000_000, confirmations: 1, nTx: 1 })),
        getBlock: jest.fn(async (_hash: string, _verbosity?: number): Promise<any> => verboseBlock([{ txid: 'coinbase' }])),
        getNetworkInfo: jest.fn(async (): Promise<{ relayfee?: number }> => ({ relayfee: 0.000001 })),
        getBlockchainInfo: jest.fn(async (): Promise<unknown> => ({ blocks: 900 })),
    };
}

// The wallet service and the fee oracle, as axios sees them.
function fakeHttp() {
    const wallet = {
        balance: 0.01 as number | Error,
        address: 't1funding',
        transactions: {} as Record<string, { confirmations: number } | Error>,
        anchor: (_body: any): any => ({ txid: 'tx1' }),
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
        throw new Error(`unexpected POST ${url}`);
    });

    return { wallet, axios: { get, post } };
}

interface Setup {
    config: any;
    db: MemoryDb;
    gatekeeper: ReturnType<typeof fakeGatekeeper>;
    keymaster: ReturnType<typeof fakeKeymaster>;
    zec: ReturnType<typeof fakeZec>;
    http: ReturnType<typeof fakeHttp>;
    opened: MemoryDb;
    openPersister: jest.Mock<() => Promise<MemoryDb>>;
}

function setup(options: { config?: Record<string, unknown>; db?: Partial<MediatorDb> | null; opened?: Partial<MediatorDb>; zecClient?: unknown } = {}): Setup {
    const config = baseConfig(options.config);
    const db = new MemoryDb(options.db === null ? undefined : (options.db ?? {}));
    // The database main() opens, kept apart from the one preloaded here so a
    // test can tell which of the two main() went on to use.
    const opened = new MemoryDb(options.opened ?? {});
    const gatekeeper = fakeGatekeeper();
    const keymaster = fakeKeymaster();
    const zec = fakeZec();
    const http = fakeHttp();
    const openPersister = jest.fn(async () => opened);

    mediator.configure({
        config,
        zecClient: (options.zecClient ?? zec) as any,
        cipher: new CipherNode(),
        gatekeeper: gatekeeper as any,
        keymaster: keymaster as any,
        axios: http.axios as any,
        openPersister,
        persister: db,
    });

    return { config, db, gatekeeper, keymaster, zec, http, opened, openPersister };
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
    nock.cleanAll();
});

function logged(text: string): boolean {
    return logs.some(line => line.includes(text));
}

describe('the wallet service', () => {
    it('sends the admin key with each request, and no key when none is set', async () => {
        const { http } = setup();

        expect(await mediator.walletGetBalance()).toEqual({ balance: 0.01, unconfirmed_balance: 0 });
        expect(await mediator.walletGetAddress()).toBe('t1funding');
        expect(http.axios.get).toHaveBeenCalledWith('http://wallet:4241/api/v1/wallet/balance',
            { headers: { 'Content-Type': 'application/json', 'X-Archon-Admin-Key': 'admin-key' } });

        const bare = setup({ config: { adminApiKey: undefined } });
        await mediator.walletGetAddress();
        expect(bare.http.axios.get).toHaveBeenCalledWith('http://wallet:4241/api/v1/wallet/address',
            { headers: { 'Content-Type': 'application/json' } });
    });

    it('anchors through the wallet and reads a transaction it may not know', async () => {
        const { http } = setup();
        http.wallet.transactions.tx1 = { confirmations: 3 };

        expect(await mediator.walletAnchor('data', 12)).toBe('tx1');
        expect(http.axios.post).toHaveBeenCalledWith('http://wallet:4241/api/v1/wallet/anchor', { data: 'data', feeRate: 12 }, expect.anything());
        expect(await mediator.walletGetTransaction('tx1')).toEqual({ confirmations: 3 });
        expect(await mediator.walletGetTransaction('unknown')).toBeUndefined();
    });

    it('creates batch assets on pin where the node has it, and on hyperswarm otherwise', async () => {
        const { gatekeeper } = setup();

        expect(await mediator.batchDidRegistry()).toBe('hyperswarm');
        gatekeeper.listRegistries.mockResolvedValue(['pin', 'hyperswarm']);
        expect(await mediator.batchDidRegistry()).toBe('pin');
    });
});

describe('reading blocks', () => {
    it('counts transactions from the header, or from the block where the header has no count', async () => {
        const { zec } = setup();

        expect(await mediator.getBlockTxCount('h', { nTx: 4 } as any)).toBe(4);
        zec.getBlock.mockResolvedValueOnce(verboseBlock([{ txid: 'a' }, { txid: 'b' }]));
        expect(await mediator.getBlockTxCount('h')).toBe(2);
        expect(zec.getBlock).toHaveBeenLastCalledWith('h', 1);
        zec.getBlock.mockResolvedValueOnce({ tx: undefined });
        expect(await mediator.getBlockTxCount('h')).toBe(0);
    });

    it('records each DID anchored in an OP_RETURN and the scan position, and adds the block checkpoint', async () => {
        const { db, zec, gatekeeper } = setup({ db: { height: 120, hash: 'hash120', txnsScanned: 5 } });
        zec.getBlock.mockResolvedValue(verboseBlock([
            { txid: 'coinbase', asm: [undefined, 'OP_DUP OP_HASH160'] },
            { txid: 'anchor', asm: [`OP_RETURN ${hex(BATCH)}`] },
            { txid: 'empty', asm: ['OP_RETURN'] },
            { txid: 'text', asm: [`OP_RETURN ${hex('hello')}`, `OP_RETURN ${hex('did:cid:not-a-did')}`] },
        ]));

        await mediator.fetchBlock(121, 130);

        expect(zec.getBlockHash).toHaveBeenCalledWith(121);
        expect(zec.getBlock).toHaveBeenCalledWith('hash121', 2);
        expect(db.db.discovered).toEqual([{ height: 121, index: 1, time: '2023-11-14T22:13:20.000Z', txid: 'anchor', did: BATCH }]);
        expect(db.db).toMatchObject({ height: 121, hash: 'hash121', blocksScanned: 22, txnsScanned: 9, blockCount: 130, blocksPending: 9 });
        expect(gatekeeper.addBlock).toHaveBeenCalledWith('ZEC:mainnet', { hash: 'hash121', height: 121, time: 1_700_000_000 });

        // Reading the same block again finds nothing new.
        await mediator.fetchBlock(121, 130);
        expect(db.db.discovered).toHaveLength(1);
    });

    it('logs a discovery it could not record and carries on with the block', async () => {
        const { db, zec } = setup();
        zec.getBlock.mockResolvedValue(verboseBlock([{ txid: 'anchor', asm: [`OP_RETURN ${hex(BATCH)}`] }]));
        const update = db.updateDb.bind(db);
        jest.spyOn(db, 'updateDb').mockImplementationOnce(async () => { throw new Error('disk'); }).mockImplementation(update);

        await mediator.fetchBlock(101, 101);

        expect(logged('Error decoding OP_RETURN or updating DB:')).toBe(true);
        expect(db.db).toMatchObject({ height: 101, discovered: [] });
    });

    it('stores a new tip and leaves an unchanged one alone', async () => {
        const { db, zec } = setup({ db: { height: 890 } });
        const updated = jest.spyOn(db, 'updateDb');

        expect(await mediator.observeChainTip()).toBe(900);
        expect(db.db).toMatchObject({ blockCount: 900, blocksPending: 10 });
        expect(updated).toHaveBeenCalledTimes(1);

        expect(await mediator.observeChainTip(900)).toBe(900);
        expect(updated).toHaveBeenCalledTimes(1);

        zec.getBlockCount.mockResolvedValue(880);
        await mediator.observeChainTip(900);
        expect(db.db.blocksPending).toBe(0);
    });
});

describe('scanning', () => {
    it('starts at the start block and reads up to the tip', async () => {
        const { db, zec } = setup();
        zec.getBlockCount.mockResolvedValue(102);

        await mediator.scanBlocks();

        expect(zec.getBlockHash.mock.calls.map(call => call[0])).toEqual([100, 101, 102]);
        expect(db.db).toMatchObject({ height: 102, hash: 'hash102', blockCount: 102, blocksPending: 0, blocksScanned: 3 });
    });

    it('resumes after a stored block that is still on the chain', async () => {
        const { db, zec } = setup({ db: { height: 899, hash: 'hash899' } });

        await mediator.scanBlocks();

        expect(zec.getBlockHeader).toHaveBeenCalledWith('hash899');
        expect(zec.getBlockHash.mock.calls.map(call => call[0])).toEqual([900]);
        expect(db.db.height).toBe(900);
    });

    it('follows a tip that grows during the pass', async () => {
        const { db, zec } = setup({ db: { height: 898, hash: 'hash898' } });
        zec.getBlockCount.mockResolvedValueOnce(899).mockResolvedValueOnce(900).mockResolvedValue(900);

        await mediator.scanBlocks();

        expect(zec.getBlockHash.mock.calls.map(call => call[0])).toEqual([899, 900]);
        expect(db.db).toMatchObject({ height: 900, blockCount: 900, blocksPending: 0 });
    });

    it('keeps a new tip it saw when the next block cannot be read', async () => {
        const { db, zec } = setup({ db: { height: 898, hash: 'hash898' } });
        zec.getBlockCount.mockResolvedValueOnce(899).mockResolvedValue(901);
        zec.getBlock.mockImplementation(async (hash: string) => {
            if (hash === 'hash900') throw new Error('not yet');
            return verboseBlock([{ txid: 'coinbase' }]);
        });
        const errors = await metric('zcash_scan_errors_total');

        await mediator.scanBlocks();
        await mediator.updateGauges();

        expect(db.db).toMatchObject({ height: 899, blockCount: 901, blocksPending: 2 });
        expect(await metric('zcash_block_count')).toBe(901);
        expect(await metric('zcash_blocks_pending')).toBe(2);
        expect(await metric('zcash_scan_errors_total')).toBe(errors + 1);
        expect(logged('Error scanning blocks: Error: not yet')).toBe(true);
    });

    it('holds its position when the stored block cannot be checked', async () => {
        const { db, zec } = setup({ db: { height: 899, hash: 'hash899' } });
        // A transport failure, injected at the client rather than the socket.
        zec.getBlockHeader.mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
        const errors = await metric('zcash_scan_errors_total');

        await mediator.scanBlocks();

        expect(db.db).toMatchObject({ height: 899, hash: 'hash899' });
        expect(zec.getBlockHash).not.toHaveBeenCalled();
        expect(await metric('zcash_scan_errors_total')).toBe(errors + 1);
        expect(logged('Could not read block hash899 at height 899, skipping this pass')).toBe(true);
    });
});

describe('recovering from a reorg', () => {
    const tip = 130;
    const orphanHeight = 128;

    // Zebra over HTTP, through the real RPC client: an orphaned block is an
    // HTTP-200 answer whose body carries a JSON-RPC error with code -5.
    function zebra(reply: (method: string, params: unknown[]) => unknown) {
        return nock('http://zebra.test:8232').persist().post('/').reply(200, (_uri, body) => {
            const { method, params } = body as unknown as { method: string; params: unknown[] };
            return reply(method, params);
        });
    }

    function canonical(method: string, params: unknown[]): unknown {
        switch (method) {
        case 'getblockcount': return { result: tip };
        case 'getblockhash': return { result: `canonical-${params[0]}` };
        case 'getblockheader': return { result: { confirmations: 1, time: 1_789_482_502, nTx: 1 } };
        case 'getblock': return { result: verboseBlock([{ txid: `tx-${params[0]}`, asm: [`OP_RETURN ${hex(BATCH)}`] }], 1_789_482_502) };
        default: throw new Error(`Unexpected RPC ${method}`);
        }
    }

    function orphaned(method: string, params: unknown[]): unknown {
        return method === 'getblockheader' && params[0] === 'orphan'
            ? { error: { code: -5, message: 'block height not in best chain' } }
            : canonical(method, params);
    }

    function stored(): Partial<MediatorDb> {
        return {
            height: orphanHeight, hash: 'orphan', blockCount: orphanHeight, blocksScanned: 29, txnsScanned: 100,
            discovered: [
                { height: 120, index: 0, time: '', txid: 'kept', did: OTHER_BATCH },
                { height: 125, index: 0, time: '', txid: 'orphaned', did: BATCH },
            ],
        };
    }

    function client() {
        return new ZecRpcClient({ host: 'zebra.test', port: 8232 });
    }

    it('rewinds the Gatekeeper and the scan to a checkpoint that survived, then reads forward', async () => {
        zebra(orphaned);
        const { db, gatekeeper } = setup({ db: stored(), zecClient: client() });
        gatekeeper.getBlock.mockImplementation(async (_registry: string, height?: number) => ({ hash: `canonical-${height}`, time: 1_789_482_000 }));
        const reorgs = await metric('zcash_reorgs_total');

        await mediator.scanBlocks();

        expect(gatekeeper.rewindRegistry).toHaveBeenCalledWith('ZEC:mainnet', 123);
        expect(await metric('zcash_reorgs_total')).toBe(reorgs + 1);
        expect(logged('Reorg detected at height 128; rewinding 6 block(s) to 122')).toBe(true);
        expect(db.db).toMatchObject({ height: tip, hash: `canonical-${tip}`, blockCount: tip, blocksPending: 0 });
        // The discovery above the rewind point was dropped and found again on the canonical chain.
        expect(db.db.discovered.map(item => item.txid)).toEqual(['kept', ...[123, 124, 125, 126, 127, 128, 129, 130].map(height => `tx-canonical-${height}`)]);
        expect(gatekeeper.addBlock.mock.calls.map(call => (call[1] as { height: number }).height)).toEqual([123, 124, 125, 126, 127, 128, 129, 130]);
    });

    it('rewinds further when the proposed checkpoint is not the one the Gatekeeper has', async () => {
        zebra(orphaned);
        const { db, gatekeeper } = setup({ db: stored(), zecClient: client() });
        gatekeeper.getBlock.mockImplementation(async (_registry: string, height?: number) => (height! <= 119 ? { hash: `canonical-${height}` } : { hash: `old-${height}` }));

        await mediator.scanBlocks();

        expect(gatekeeper.rewindRegistry).toHaveBeenCalledWith('ZEC:mainnet', 120);
        expect(logged('extended rescan to 120')).toBe(true);
        expect(db.db.discovered[0].txid).toBe('tx-canonical-120');
    });

    it('refuses to rewind when the Gatekeeper does not', async () => {
        zebra(orphaned);
        const { db, gatekeeper } = setup({ db: stored(), zecClient: client() });
        gatekeeper.getBlock.mockImplementation(async (_registry: string, height?: number) => ({ hash: `canonical-${height}` }));
        gatekeeper.rewindRegistry.mockResolvedValue(false);

        await mediator.scanBlocks();

        expect(logged('Error scanning blocks: Error: Gatekeeper rewind failed')).toBe(true);
        expect(db.db).toMatchObject({ height: orphanHeight, hash: 'orphan' });
    });

    it('refuses to rewind to a checkpoint the Gatekeeper no longer has', async () => {
        zebra(orphaned);
        const { db, gatekeeper } = setup({ db: stored(), zecClient: client() });
        // The checkpoint survives when the rewind looks for one, and is gone
        // when it is read again to record it.
        let reads = 0;
        gatekeeper.getBlock.mockImplementation(async (_registry: string, height?: number) => {
            if (height === 122 && reads++ === 0) return { hash: 'canonical-122' };
            return null;
        });

        await mediator.scanBlocks();

        expect(logged('Error scanning blocks: Error: Rewind checkpoint unavailable')).toBe(true);
        expect(gatekeeper.rewindRegistry).not.toHaveBeenCalled();
        expect(db.db.hash).toBe('orphan');
    });
});

describe('importing batches', () => {
    const item: DiscoveredItem = { height: 120, index: 2, time: '2026-01-01T00:00:00.000Z', txid: 'tx', did: BATCH };

    it('imports each discovered batch with its chain position', async () => {
        const { db, gatekeeper } = setup({ db: { discovered: [item] } });

        await mediator.importBatches();

        expect(gatekeeper.importBatchByCids).toHaveBeenCalledWith(['cid1', 'cid2'], {
            registry: 'ZEC:mainnet',
            time: item.time,
            ordinal: [120, 2],
            registration: { height: 120, index: 2, txid: 'tx', batch: BATCH },
        });
        expect(db.db.discovered[0]).toMatchObject({ imported: { queued: 2 }, processed: { pending: 0 } });
        expect(db.db.discovered[0].error).toBeUndefined();
    });

    it('records a batch whose operations were not all accounted for', async () => {
        const { db, gatekeeper } = setup({ db: { discovered: [item] } });
        gatekeeper.importBatchByCids.mockResolvedValue({ queued: 1, processed: 0, rejected: 0, total: 1 });

        await mediator.importBatches();

        expect(db.db.discovered[0].error).toBe('Incomplete batch: 1/2 operation(s) accounted for');
    });

    it.each([
        ['no batch', {}],
        ['another version', { batch: { version: 2, ops: ['cid1'] } }],
        ['no operations', { batch: { version: 1, ops: [] } }],
    ])('leaves a batch asset with %s untouched', async (_case, data) => {
        const { db, gatekeeper } = setup({ db: { discovered: [item] } });
        gatekeeper.getGenesis.mockResolvedValue({ didDocumentData: data });

        await mediator.importBatches();

        expect(gatekeeper.importBatchByCids).not.toHaveBeenCalled();
        expect(db.db.discovered[0]).toEqual(item);
    });

    it('skips a batch that failed before, or is done, unless it is retried', async () => {
        const done = { ...item, imported: { queued: 2, processed: 0, rejected: 0, total: 2 }, processed: { busy: false, added: 2, merged: 0, rejected: 0, pending: 0 } };
        setup();

        expect(await mediator.importBatch({ ...item, error: 'x' })).toBeUndefined();
        expect(await mediator.importBatch(done as any)).toBeUndefined();
        expect(await mediator.importBatch({ ...item, error: 'x' }, true)).toMatchObject({ imported: { queued: 2 } });
    });

    it('imports again a batch the Gatekeeper still has pending, unless an answer names other batches only', async () => {
        const pending = { ...item, imported: { queued: 2, processed: 0, rejected: 0, total: 2 }, processed: { busy: false, added: 0, merged: 0, rejected: 0, pending: 3 } };
        const elsewhere = { ...pending, processed: { ...pending.processed, pendingBatches: [OTHER_BATCH] } };
        const { gatekeeper } = setup();

        await mediator.importBatch(pending as any);
        expect(gatekeeper.importBatchByCids).toHaveBeenCalledTimes(1);

        expect(await mediator.importBatch(elsewhere as any)).toBeUndefined();
        expect(gatekeeper.importBatchByCids).toHaveBeenCalledTimes(1);
    });

    it('records a Gatekeeper that refuses the import', async () => {
        const { db, gatekeeper } = setup({ db: { discovered: [item] } });
        gatekeeper.importBatchByCids.mockRejectedValue({ error: 'refused' });
        const errors = await metric('zcash_import_errors_total');

        await mediator.importBatches();

        expect(db.db.discovered[0].error).toBe('{"error":"refused"}');
        expect(await metric('zcash_import_errors_total')).toBe(errors + 1);
    });

    it('records the message of an Error thrown by the Gatekeeper client', async () => {
        const { db, gatekeeper } = setup({ db: { discovered: [item] } });
        gatekeeper.importBatchByCids.mockRejectedValue(new Error('Gatekeeper did not respond: timeout of 30000ms exceeded'));

        await mediator.importBatches();

        expect(db.db.discovered[0].error).toContain('Gatekeeper did not respond: timeout of 30000ms exceeded');
    });

    it('records a batch whose asset cannot be read and carries on with the next', async () => {
        const next = { ...item, index: 3, did: OTHER_BATCH };
        const { db, gatekeeper } = setup({ db: { discovered: [item, next] } });
        gatekeeper.getGenesis.mockImplementation(async (did: string) => {
            if (did === BATCH) throw new Error('unavailable');
            return { didDocumentData: { batch: { version: 1, ops: ['cid1', 'cid2'] } } };
        });

        await mediator.importBatches();

        expect(logged(`Skipping batch ${BATCH} at block 120: unavailable`)).toBe(true);
        expect(db.db.discovered[0].error).toBe('unavailable');
        expect(db.db.discovered[1]).toMatchObject({ imported: { queued: 2 } });
    });

    it('retries the failed imports and clears the error of one that succeeds', async () => {
        const failed = { ...item, error: 'old' };
        const stuck = { ...item, index: 3, did: OTHER_BATCH, error: 'old' };
        const { db, gatekeeper } = setup({ db: { discovered: [failed, stuck] } });
        gatekeeper.getGenesis.mockImplementation(async (did: string) => {
            if (did === OTHER_BATCH) return Promise.reject({ error: 'still unavailable' });
            return { didDocumentData: { batch: { version: 1, ops: ['cid1', 'cid2'] } } };
        });

        await mediator.retryFailedImports();

        expect(logged('Retrying 2 failed import(s)...')).toBe(true);
        expect(db.db.discovered[0].error).toBeUndefined();
        expect(db.db.discovered[1].error).toBe('still unavailable');
        expect(logged(`Retry failed for ${OTHER_BATCH}: still unavailable`)).toBe(true);
    });

    it('does nothing to retry when no import failed', async () => {
        const { gatekeeper } = setup({ db: { discovered: [item] } });

        await mediator.retryFailedImports();

        expect(gatekeeper.getGenesis).not.toHaveBeenCalled();
    });

    it('removes duplicate discoveries, keeping the most complete', async () => {
        const imported = { ...item, imported: { queued: 2, processed: 0, rejected: 0, total: 2 } };
        const done = { ...imported, processed: { busy: false, added: 2, merged: 0, rejected: 0, pending: 0 } };
        const other = { ...item, index: 9 };
        const { db } = setup({ db: { discovered: [item, imported, other, done, item] } });

        await mediator.dedupeDiscovered();

        expect(db.db.discovered).toEqual([done, other]);
        expect(logged('Removed 3 duplicate discovered item(s)')).toBe(true);
    });

    it('keeps the more advanced of two unfinished copies, and starts a list where there is none', async () => {
        const imported = { ...item, imported: { queued: 2, processed: 0, rejected: 0, total: 2 } };
        const first = setup({ db: { discovered: [imported, item] } });

        await mediator.dedupeDiscovered();
        expect(first.db.db.discovered).toEqual([imported]);

        const empty = setup({ db: { discovered: undefined as any } });
        await mediator.dedupeDiscovered();
        expect(empty.db.db.discovered).toEqual([]);
    });
});

describe('fee rates', () => {
    it('converts the node relay fee to zat/vB, or uses the fallback', async () => {
        const { zec } = setup();

        expect(await mediator.getHybridFeeRateZatPerVb()).toBeCloseTo(0.1);

        zec.getNetworkInfo.mockResolvedValueOnce({});
        expect(await mediator.getHybridFeeRateZatPerVb()).toBe(10);

        zec.getNetworkInfo.mockRejectedValueOnce(new Error('down'));
        expect(await mediator.getHybridFeeRateZatPerVb()).toBe(10);
        expect(logged('getnetworkinfo failed, using fallback: down')).toBe(true);
    });

    it.each([[1, 20], [3, 12], [6, 6]])('takes the oracle rate for a target of %i blocks when it is higher', async (feeConf, expected) => {
        const { http } = setup({ config: { feeOracleUrl: 'https://oracle.example/fees', feeConf } });

        expect(await mediator.getHybridFeeRateZatPerVb()).toBe(expected);
        expect(http.axios.get).toHaveBeenCalledWith('https://oracle.example/fees', { timeout: 5000 });
        expect(logged(`Fee oracle: ${expected} zat/vB`)).toBe(true);
    });

    it('keeps the local rate when the oracle is lower or cannot be read', async () => {
        const { http, zec } = setup({ config: { feeOracleUrl: 'https://oracle.example/fees' } });
        zec.getNetworkInfo.mockResolvedValue({ relayfee: 0.0003 });

        expect(await mediator.getHybridFeeRateZatPerVb()).toBeCloseTo(30);

        http.wallet.oracle = new Error('timeout');
        expect(await mediator.getHybridFeeRateZatPerVb()).toBeCloseTo(30);
        expect(logged('Fee oracle unavailable: timeout')).toBe(true);
    });
});

describe('pending anchors', () => {
    it('forgets a pending transaction once any of them is mined', async () => {
        const { db, http } = setup({ db: { pending: { txids: ['a', 'b'], blockCount: 900 } } });
        http.wallet.transactions.a = { confirmations: 0 };
        http.wallet.transactions.b = { confirmations: 1 };

        expect(await mediator.checkPendingTransactions(['a', 'b'])).toBe(false);
        expect(db.db.pending).toBeUndefined();
    });

    it('waits for a transaction that is not mined or that the wallet does not know', async () => {
        const { db } = setup({ db: { pending: { txids: ['a'], blockCount: 900 } } });

        expect(await mediator.checkPendingTransactions(['a'])).toBe(true);
        expect(logged('pending txid a')).toBe(true);
        expect(db.db.pending).toEqual({ txids: ['a'], blockCount: 900 });
        expect(await mediator.checkPendingTransactions([])).toBe(true);
    });

    it('waits for a pending anchor instead of bumping its fee', async () => {
        setup({ db: { pending: { txids: ['a'], blockCount: 900 } } });

        expect(await mediator.replaceByFee()).toBe(true);
        expect(logged('Zcash transparent fee bumping is not supported')).toBe(true);
    });

    it('waits without a note when replace-by-fee is off, and has nothing to wait for without a pending anchor', async () => {
        setup({ config: { rbfEnabled: false }, db: { pending: { txids: ['a'], blockCount: 900 } } });

        expect(await mediator.replaceByFee()).toBe(true);
        expect(logged('fee bumping is not supported')).toBe(false);

        setup();
        expect(await mediator.replaceByFee()).toBe(false);
    });
});

describe('the export interval', () => {
    it('starts the interval on the first pass', async () => {
        const { db } = setup();

        expect(await mediator.checkExportInterval()).toBe(true);
        expect(db.db.lastExport).toEqual(expect.any(String));
    });

    it('waits until the interval has passed since the last export', async () => {
        setup({ db: { lastExport: new Date(Date.now() - 5 * 60 * 1000).toISOString() } });
        expect(await mediator.checkExportInterval()).toBe(true);

        setup({ db: { lastExport: new Date(Date.now() - 11 * 60 * 1000).toISOString() } });
        expect(await mediator.checkExportInterval()).toBe(false);
    });
});

describe('anchoring', () => {
    const due = () => ({ lastExport: new Date(0).toISOString() });
    // Keys in canonical order, as the mediator canonicalizes each operation before adding it.
    const op = (n: number) => ({ did: `did:example:${n}`, type: 'update' });

    it('waits a full interval after its first start before anchoring', async () => {
        const { gatekeeper } = setup();

        await mediator.anchorBatch();

        expect(gatekeeper.getQueue).not.toHaveBeenCalled();
    });

    it('waits while an earlier anchor is unconfirmed', async () => {
        const { gatekeeper } = setup({ db: { ...due(), pending: { txids: ['a'], blockCount: 900 } } });

        await mediator.anchorBatch();

        expect(gatekeeper.getQueue).not.toHaveBeenCalled();
    });

    it('says so when the queue is empty', async () => {
        const { keymaster } = setup({ db: due() });

        await mediator.anchorBatch();

        expect(logged('empty ZEC:mainnet queue')).toBe(true);
        expect(keymaster.createAsset).not.toHaveBeenCalled();
    });

    it('creates a batch of the queued operations, anchors it and clears them', async () => {
        const { db, gatekeeper, keymaster, http } = setup({ db: due() });
        gatekeeper.getQueue.mockResolvedValue([op(1), op(2)]);
        const anchored = await metric('zcash_batches_anchored_total');

        await mediator.anchorBatch();

        const cids = [op(1), op(2)].map(item => `cid-${JSON.stringify(item)}`);
        expect(keymaster.createAsset).toHaveBeenCalledWith({ batch: { version: 1, ops: cids } }, { registry: 'hyperswarm', controller: 'node' });
        expect(http.axios.post).toHaveBeenCalledWith('http://wallet:4241/api/v1/wallet/anchor', { data: BATCH, feeRate: expect.any(Number) }, expect.anything());
        expect(db.db.registered).toEqual([{ did: BATCH, txid: 'tx1' }]);
        expect(db.db.pending).toEqual({ txids: ['tx1'], blockCount: 900 });
        expect(db.db.pendingBatch).toBeUndefined();
        expect(gatekeeper.clearQueue).toHaveBeenCalledWith('ZEC:mainnet', [op(1), op(2)]);
        expect(await metric('zcash_batches_anchored_total')).toBe(anchored + 1);
        expect(logged('Transaction broadcast with txid: tx1')).toBe(true);
    });

    it('keeps the anchored batch when the queue could not be cleared, and retries only the clear', async () => {
        const { db, gatekeeper, http } = setup({ db: due() });
        gatekeeper.getQueue.mockResolvedValue([op(1)]);
        gatekeeper.clearQueue.mockResolvedValueOnce(false);

        await mediator.anchorBatch();

        expect(logged('Anchored batch')).toBe(true);
        expect(db.db.pendingBatch).toMatchObject({ did: BATCH, txid: 'tx1' });

        // Mined since, so the next pass reaches the queue again.
        http.wallet.transactions.tx1 = { confirmations: 1 };
        await db.updateDb(data => { data.lastExport = new Date(0).toISOString(); });
        await mediator.anchorBatch();

        expect(logged(`Batch ${BATCH} is anchored; retrying the queue clear`)).toBe(true);
        expect(http.axios.post).toHaveBeenCalledTimes(1);
        expect(db.db.pendingBatch).toBeUndefined();
    });

    it('keeps the pending batch while the clear keeps failing', async () => {
        const { db, gatekeeper } = setup({ db: { ...due(), pendingBatch: { did: BATCH, opids: ['gone'], txid: 'tx0' } } });
        gatekeeper.getQueue.mockResolvedValue([op(1)]);
        gatekeeper.clearQueue.mockResolvedValue(false);

        await mediator.anchorBatch();

        // None of its operations are still queued, so there is nothing to clear.
        expect(gatekeeper.clearQueue).not.toHaveBeenCalled();
        expect(db.db.pendingBatch).toBeUndefined();

        const covered = `cid-${JSON.stringify(op(1))}`;
        await db.updateDb(data => { data.pendingBatch = { did: BATCH, opids: [covered], txid: 'tx0' }; });
        await mediator.anchorBatch();
        expect(gatekeeper.clearQueue).toHaveBeenCalledWith('ZEC:mainnet', [op(1)]);
        expect(db.db.pendingBatch).toMatchObject({ txid: 'tx0' });
    });

    it('keeps the batch after a failed broadcast and anchors the same one next time', async () => {
        const { db, gatekeeper, keymaster, http } = setup({ db: due() });
        gatekeeper.getQueue.mockResolvedValue([op(1)]);
        http.wallet.anchor = () => { throw new Error('Request failed with status code 500'); };
        const failures = await metric('zcash_anchor_failures_total');

        await mediator.anchorBatch();

        expect(logged(`Anchor attempt failed for batch ${BATCH}: Wallet anchor request failed: Request failed with status code 500. Retrying it unchanged.`)).toBe(true);
        expect(await metric('zcash_anchor_failures_total')).toBe(failures + 1);
        expect(db.db.pendingBatch).toMatchObject({ did: BATCH });
        expect(db.db.registered).toEqual([]);

        http.wallet.anchor = () => ({ txid: 'tx2' });
        await mediator.anchorBatch();

        expect(logged(`Reusing batch ${BATCH} from the previous attempt (1 operation(s))`)).toBe(true);
        expect(keymaster.createAsset).toHaveBeenCalledTimes(1);
        expect(db.db.registered).toEqual([{ did: BATCH, txid: 'tx2' }]);
    });

    it('counts a broadcast that returned no transaction', async () => {
        const { db, gatekeeper, http } = setup({ db: due() });
        gatekeeper.getQueue.mockResolvedValue([op(1)]);
        http.wallet.anchor = () => ({});
        const failures = await metric('zcash_anchor_failures_total');

        await mediator.anchorBatch();

        expect(logged(`Anchor attempt for batch ${BATCH} produced no transaction. Retrying it unchanged.`)).toBe(true);
        expect(await metric('zcash_anchor_failures_total')).toBe(failures + 1);
        expect(gatekeeper.clearQueue).not.toHaveBeenCalled();
        expect(db.db.pendingBatch).toMatchObject({ did: BATCH });
    });

    it('discards a batch none of whose operations are still queued', async () => {
        const { db, gatekeeper, keymaster } = setup({ db: { ...due(), pendingBatch: { did: OTHER_BATCH, opids: ['gone'] } } });
        gatekeeper.getQueue.mockResolvedValue([op(1)]);

        await mediator.anchorBatch();

        expect(logged(`Discarding batch ${OTHER_BATCH}: none of its operations remain queued`)).toBe(true);
        expect(keymaster.createAsset).toHaveBeenCalled();
        expect(db.db.registered).toEqual([{ did: BATCH, txid: 'tx1' }]);
    });

    it('asks for funds instead of anchoring when the wallet is below the maximum fee', async () => {
        const { gatekeeper, http } = setup({ db: due() });
        http.wallet.balance = 0.00001;

        await mediator.anchorBatch();

        expect(logged('Wallet has insufficient funds (0.00001). Send ZEC:mainnet to t1funding')).toBe(true);
        expect(await metric('zcash_wallet_insufficient_funds')).toBe(1);
        expect(gatekeeper.getQueue).not.toHaveBeenCalled();
    });

    it('does nothing when the wallet service cannot be reached', async () => {
        const { gatekeeper, http } = setup({ db: due() });
        http.wallet.balance = new Error('ECONNREFUSED');

        await mediator.anchorBatch();

        expect(logged('ZEC:mainnet wallet service not accessible')).toBe(true);
        expect(await metric('zcash_wallet_unreachable')).toBe(1);
        expect(gatekeeper.getQueue).not.toHaveBeenCalled();
    });
});

describe('connecting to the chain and the wallet', () => {
    beforeEach(() => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    });

    it('waits for the node and, when only reading, does not ask for a wallet', async () => {
        const { zec, http } = setup({ config: { exportInterval: 0 } });
        zec.getBlockchainInfo.mockRejectedValueOnce(new Error('starting'));

        const ready = mediator.waitForChain();
        await jest.advanceTimersByTimeAsync(2000);

        expect(await ready).toBe(true);
        expect(logged('Waiting for ZEC:mainnet node...')).toBe(true);
        expect(zec.getBlockchainInfo).toHaveBeenCalledTimes(2);
        expect(http.axios.get).not.toHaveBeenCalled();
    });

    it('needs a wallet service to anchor', async () => {
        setup({ config: { walletURL: undefined } });

        expect(await mediator.waitForChain()).toBe(false);
        expect(logged('ARCHON_WALLET_URL is required for export mode')).toBe(true);
    });

    it('waits for the wallet, then reads its funding', async () => {
        const { http } = setup();
        http.wallet.balance = new Error('not ready');

        const ready = mediator.waitForChain();
        await jest.advanceTimersByTimeAsync(0);
        expect(logged('Waiting for wallet service...')).toBe(true);
        http.wallet.balance = 0.00001;
        await jest.advanceTimersByTimeAsync(5000);

        expect(await ready).toBe(true);
        expect(logged('Wallet balance: 0.00001, funding address: t1funding')).toBe(true);
        expect(await metric('zcash_wallet_insufficient_funds')).toBe(1);
    });

    it('does not read the funding at startup while an anchor is unconfirmed', async () => {
        const { http } = setup({ db: { pending: { txids: ['a'], blockCount: 900 } } });

        expect(await mediator.waitForChain()).toBe(true);

        // The balance read for the wait, and no second read for the funding.
        expect(http.axios.get.mock.calls.filter(call => String(call[0]).endsWith('/balance'))).toHaveLength(1);
    });

    it('starts anyway when the funding cannot be read', async () => {
        const { db } = setup();
        jest.spyOn(db, 'loadDb').mockRejectedValue(new Error('disk'));

        expect(await mediator.waitForChain()).toBe(true);
        expect(logged('ZEC:mainnet wallet funding could not be read at startup')).toBe(true);
    });
});

describe('syncing block checkpoints', () => {
    it('adds every block from the start block when the Gatekeeper has none', async () => {
        const { zec, gatekeeper } = setup();
        zec.getBlockCount.mockResolvedValue(102);

        await mediator.syncBlocks();

        expect(logged('No ZEC:mainnet blocks found in gatekeeper; syncing from configured start block 100')).toBe(true);
        expect(gatekeeper.addBlock.mock.calls.map(call => call[1])).toEqual([100, 101, 102].map(height => ({ hash: `hash${height}`, height, time: 1_700_000_000 })));
    });

    it('continues after the latest block the Gatekeeper has, and stops when it is synced', async () => {
        const { zec, gatekeeper } = setup();
        zec.getBlockCount.mockResolvedValue(102);
        gatekeeper.getBlock.mockImplementation(async (_registry: string, height?: number) => (height === undefined ? { height: 101 } : { height }));

        await mediator.syncBlocks();
        expect(gatekeeper.addBlock.mock.calls.map(call => (call[1] as { height: number }).height)).toEqual([102]);

        zec.getBlockCount.mockResolvedValue(101);
        await mediator.syncBlocks();
        expect(logged('Gatekeeper ZEC:mainnet blocks are already synced through height 101')).toBe(true);
    });

    it('starts again from the start block when the Gatekeeper lacks it', async () => {
        const { zec, gatekeeper } = setup();
        zec.getBlockCount.mockResolvedValue(100);
        gatekeeper.getBlock.mockImplementation(async (_registry: string, height?: number) => (height === undefined ? { height: 300 } : null));

        await mediator.syncBlocks();

        expect(logged('Gatekeeper ZEC:mainnet is missing configured start block 100; resyncing from configured start block')).toBe(true);
        expect(gatekeeper.addBlock).toHaveBeenCalledTimes(1);
    });

    it('skips a start block above the chain and logs a failure', async () => {
        const { zec, gatekeeper } = setup({ config: { startBlock: 1000 } });

        await mediator.syncBlocks();
        expect(logged('Skipping ZEC:mainnet sync because start block 1000 is ahead of current chain height 900')).toBe(true);

        zec.getBlockCount.mockRejectedValue(new Error('down'));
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
        const { zec, gatekeeper } = setup({ db: { height: 900, hash: 'hash900', discovered: [{ height: 120, index: 0, time: '', txid: 't', did: BATCH, error: 'old' }] } });

        await mediator.importLoop();

        expect(zec.getBlockCount).toHaveBeenCalled();
        expect(gatekeeper.getGenesis).toHaveBeenCalledWith(BATCH);
        expect(logged('import loop waiting 1 minute(s)...')).toBe(true);
        expect(jest.getTimerCount()).toBe(1);
    });

    it('logs a failed pass and still schedules the next', async () => {
        const { db } = setup({ db: { height: 900, hash: 'hash900' } });
        const load = db.loadDb.bind(db);
        jest.spyOn(db, 'loadDb').mockImplementation(async () => {
            if (logs.some(line => line.includes('current block height'))) return Promise.reject({ error: 'disk' });
            return load();
        });

        await mediator.importLoop();

        expect(logged('Error in importLoop: disk')).toBe(true);
        expect(jest.getTimerCount()).toBe(1);
    });

    it('logs the message of an Error that ends a pass', async () => {
        const { db } = setup({ db: { height: 900, hash: 'hash900' } });
        const load = db.loadDb.bind(db);
        jest.spyOn(db, 'loadDb').mockImplementation(async () => {
            if (logs.some(line => line.includes('current block height'))) throw new Error('disk');
            return load();
        });

        await mediator.importLoop();

        expect(logged('Error in importLoop: Error: disk')).toBe(true);
    });

    it('does not run a second pass while one is running', async () => {
        const { zec } = setup({ db: { height: 900, hash: 'hash900' } });
        let release!: () => void;
        zec.getBlockCount.mockImplementationOnce(() => new Promise<number>(resolve => { release = () => resolve(900); }));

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

        expect(logged('zcash-mediator must have a ARCHON_NODE_ID configured')).toBe(true);
        expect(openPersister).not.toHaveBeenCalled();
    });

    it('uses the database it opens, connects, serves metrics and schedules both loops', async () => {
        const duplicate = { height: 120, index: 0, time: '', txid: 't', did: BATCH, error: 'x', imported: { queued: 1, processed: 0, rejected: 0, total: 1 } };
        const preloaded = { discovered: [], registered: [] };
        const { db, opened, gatekeeper, keymaster, openPersister } = setup({
            config: { reimport: true, startBlock: 899 },
            db: preloaded,
            opened: { discovered: [duplicate, duplicate], registered: [{ did: BATCH, txid: 'tx1' }] },
        });
        const before = JSON.stringify(db.db);

        await mediator.main();

        expect(openPersister).toHaveBeenCalled();
        expect(opened.db.discovered).toEqual([{ height: 120, index: 0, time: '', txid: 't', did: BATCH }]);
        expect(JSON.stringify(db.db)).toBe(before);
        const connection = { apiKey: 'admin-key', waitUntilReady: true, intervalSeconds: 5, chatty: true };
        expect(gatekeeper.connect).toHaveBeenCalledWith({ url: 'http://gatekeeper:4224', ...connection });
        expect(keymaster.connect).toHaveBeenCalledWith({ url: 'http://keymaster:4226', ...connection });
        expect(app.listen).toHaveBeenCalledWith(4239, expect.any(Function));
        expect(logged('Importing operations every 1 minute(s)')).toBe(true);
        expect(logged('Exporting operations every 10 minute(s)')).toBe(true);
        expect(jest.getTimerCount()).toBe(2);

        const res = { set: jest.fn(), end: jest.fn(), json: jest.fn(), status: jest.fn(() => res) };
        await routes['/metrics']({}, res);
        expect(res.end).toHaveBeenCalledWith(expect.stringContaining('zcash_dids_registered 1'));

        await routes['/version']({}, res);
        expect(res.json).toHaveBeenCalledWith({ version: expect.any(String), commit: expect.any(String) });

        jest.spyOn(opened, 'loadDb').mockRejectedValue(new Error('disk'));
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
