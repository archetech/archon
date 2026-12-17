import { jest } from '@jest/globals';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { CID } from 'multiformats/cid';
import { create as digestOf } from 'multiformats/hashes/digest';
import CipherNode from '@didcid/cipher/node';
import AbstractDB from '../../services/mediators/solana/src/db/abstract-db.ts';
import type { MediatorDb } from '../../services/mediators/solana/src/types.ts';

// The mediator's own dependencies (unit-test.yml installs them), resolved as
// the mediator resolves them: express and prom-client are also root
// dependencies, and the root copies are other modules.
const serviceRequire = createRequire(new URL('../../services/mediators/solana/package.json', import.meta.url));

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
// serviceRequire resolves bs58 to its CommonJS build, whose exports hold the
// codec as `default`.
const bs58Module = (await import(serviceRequire.resolve('bs58'))).default;
const bs58: { encode(bytes: Uint8Array): string } = bs58Module.default ?? bs58Module;

const mediator = await import('../../services/mediators/solana/src/solana-mediator.ts');

const MEMO = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const REGISTRY_ADDRESS = '95hRcJGhvVEKDDmbT4oizWLJkjfHdAmdFVLzWtE9wKys';
const SYSTEM = '11111111111111111111111111111111';

function didOf(text: string): string {
    return `did:cid:${CID.create(1, 0x0200, digestOf(0x12, createHash('sha256').update(text).digest())).toString()}`;
}

function hashOf(did: string): string {
    return `0x${createHash('sha256').update(did).digest('hex')}`;
}

const BATCH = didOf('batch');
const OTHER_BATCH = didOf('other batch');
const THIRD_BATCH = didOf('third batch');

function memoText(did: string, options: { batchHash?: string; opCount?: number } = {}): string {
    return `ARCHON_BATCH_V1:${JSON.stringify({ batchDid: did, batchHash: options.batchHash ?? hashOf(did), opCount: options.opCount ?? 2 })}`;
}

function programId(id: string) {
    return { toBase58: () => id };
}

// A Memo instruction as getParsedTransaction returns it: parsed when the RPC
// node knows the program, partially decoded (base58 data) otherwise.
function parsedMemo(text: unknown, program = MEMO): any {
    return { programId: programId(program), program: 'spl-memo', parsed: text };
}

function encodedMemo(text: string, program = MEMO): any {
    return { programId: programId(program), data: bs58.encode(Buffer.from(text)), accounts: [] };
}

function transfer(): any {
    return { programId: programId(SYSTEM), program: 'system', parsed: { type: 'transfer' } };
}

// --- A Solana chain ---

// Slots 0 through `slots`, of which those in `skipped` produced no block.
// Produced blocks have consecutive heights, starting at 0.
class FakeChain {
    readonly currentSlot: number;
    readonly produced: number[] = [];
    readonly heights = new Map<number, number>();
    unavailable = new Set<number>();
    signatures: { signature: string; slot: number }[] = [];
    transactions: Record<string, any> = {};

    constructor(slots: number, skipped: (slot: number) => boolean = () => false) {
        this.currentSlot = slots;
        for (let slot = 0; slot <= slots; slot++) {
            if (!skipped(slot)) {
                this.heights.set(slot, this.produced.length);
                this.produced.push(slot);
            }
        }
    }

    get currentHeight(): number {
        return this.produced.length - 1;
    }

    // The produced slot at a block height.
    slotAt(height: number): number {
        return this.produced[height];
    }

    hashOf(slot: number): string {
        return `hash${slot}`;
    }

    timeOf(slot: number): number {
        return 1_700_000_000 + slot;
    }

    // A transaction in `slot` that carries `instructions`, listed under the
    // registry address.
    addTransaction(signature: string, slot: number, instructions: any[]): void {
        this.signatures.push({ signature, slot });
        this.signatures.sort((a, b) => b.slot - a.slot);
        this.transactions[signature] = { transaction: { message: { instructions } } };
    }
}

function fakeConnection(chain: FakeChain) {
    return {
        getSlot: jest.fn(async (_finality?: string): Promise<any> => BigInt(chain.currentSlot)),
        getBlockHeight: jest.fn(async (_finality?: string): Promise<any> => BigInt(chain.currentHeight)),
        getBlocks: jest.fn(async (start: number, end: number, _finality?: string): Promise<any[]> => (
            chain.produced.filter(slot => slot >= start && slot <= end).map(slot => BigInt(slot))
        )),
        getBlock: jest.fn(async (slot: number, _options?: unknown): Promise<any> => {
            if (!chain.heights.has(slot) || chain.unavailable.has(slot)) {
                return null;
            }
            return { blockhash: chain.hashOf(slot), blockTime: BigInt(chain.timeOf(slot)), blockHeight: BigInt(chain.heights.get(slot)!) };
        }),
        getSignaturesForAddress: jest.fn(async (_address: unknown, options: { limit: number; before?: string }, _finality?: string): Promise<any[]> => {
            const start = options.before ? chain.signatures.findIndex(entry => entry.signature === options.before) + 1 : 0;
            return chain.signatures.slice(start, start + options.limit);
        }),
        getParsedTransaction: jest.fn(async (signature: string, _options?: unknown): Promise<any> => chain.transactions[signature] ?? null),
        getVersion: jest.fn(async (): Promise<any> => ({ 'solana-core': '3.0.0' })),
    };
}

// --- Other fakes ---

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
        walletURL: 'http://wallet:4263',
        chain: 'SOL:mainnet-beta',
        network: 'mainnet-beta',
        rpcUrl: 'http://solana:8899',
        commitment: 'confirmed',
        memoProgramId: MEMO,
        registryAddress: REGISTRY_ADDRESS,
        importInterval: 1,
        exportInterval: 10,
        signaturePageLimit: 100,
        pendingTxTimeoutSlots: 150,
        startBlock: 0,
        minSolBalanceLamports: 10_000_000n,
        reimport: false,
        db: 'json',
        dbName: 'SOL-mainnet-beta',
        metricsPort: 4249,
        ...overrides,
    };
}

function fakeGatekeeper() {
    return {
        connect: jest.fn(async () => {}),
        listRegistries: jest.fn(async () => ['hyperswarm', 'SOL:mainnet-beta']),
        getQueue: jest.fn(async (_registry: string): Promise<unknown[]> => []),
        addJSON: jest.fn(async (op: any) => `cid-${op.n}`),
        clearQueue: jest.fn(async (_registry: string, _operations: unknown[]) => true),
        getGenesis: jest.fn(async (_did: string): Promise<any> => ({ didDocumentData: { batch: { version: 1, ops: ['cid1', 'cid2'] } } })),
        importBatchByCids: jest.fn(async (_cids: string[], _metadata: unknown): Promise<any> => ({ queued: 2, processed: 0, rejected: 0, total: 2 })),
        processEvents: jest.fn(async (): Promise<any> => ({ busy: false, added: 2, merged: 0, rejected: 0, pending: 0 })),
        addBlock: jest.fn(async (_registry: string, _block: unknown) => true),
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
        balanceLamports: '50000000' as string | Error,
        address: 'FundingAddress1111111111111111111111111111111',
        transactions: {} as Record<string, { confirmations: number; slot?: number }>,
        anchor: (_body: any): any => ({ txid: 'anchorsig1' }),
    };

    const get = jest.fn(async (url: string, _options?: unknown): Promise<any> => {
        if (url.endsWith('/api/v1/wallet/balance')) {
            if (wallet.balanceLamports instanceof Error) throw wallet.balanceLamports;
            return { data: { balance: Number(wallet.balanceLamports) / 1e9, balanceLamports: wallet.balanceLamports } };
        }
        if (url.endsWith('/api/v1/wallet/address')) {
            return { data: { address: wallet.address } };
        }
        const txid = url.split('/api/v1/wallet/transaction/')[1];
        if (txid !== undefined) {
            const tx = wallet.transactions[txid];
            if (tx === undefined) throw new Error('404');
            return { data: tx };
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
    chain: FakeChain;
    connection: ReturnType<typeof fakeConnection>;
    db: MemoryDb;
    gatekeeper: ReturnType<typeof fakeGatekeeper>;
    keymaster: ReturnType<typeof fakeKeymaster>;
    http: ReturnType<typeof fakeHttp>;
    openPersister: jest.Mock<() => Promise<MemoryDb>>;
}

function setup(options: { config?: Record<string, unknown>; db?: Partial<MediatorDb> | null; chain?: FakeChain } = {}): Setup {
    const config = baseConfig(options.config);
    const chain = options.chain ?? new FakeChain(300);
    const connection = fakeConnection(chain);
    const db = new MemoryDb(options.db === null ? undefined : (options.db ?? {}));
    const gatekeeper = fakeGatekeeper();
    const keymaster = fakeKeymaster();
    const http = fakeHttp();
    const openPersister = jest.fn(async () => db);

    mediator.configure({
        config,
        connection: connection as any,
        registryAddress: programId(REGISTRY_ADDRESS) as any,
        cipher: new CipherNode(),
        gatekeeper: gatekeeper as any,
        keymaster: keymaster as any,
        axios: http.axios as any,
        openPersister,
        persister: db,
    });

    return { config, chain, connection, db, gatekeeper, keymaster, http, openPersister };
}

async function metric(name: string): Promise<number> {
    const found = promClient.register.getSingleMetric(name);
    const { values } = await found!.get();
    return values.reduce((sum, value) => sum + value.value, 0);
}

function discovered(height: number, index: number, did: string, more: Record<string, unknown> = {}): any {
    return {
        height,
        slot: height,
        index,
        time: new Date((1_700_000_000 + height) * 1000).toISOString(),
        txid: `sig${height}-${index}`,
        blockHash: `hash${height}`,
        batchHash: hashOf(did),
        did,
        opCount: 2,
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

describe('helpers', () => {
    it('describes errors, strings, objects with big integers and values it cannot serialize', () => {
        expect(mediator.formatError(new Error('boom'))).toContain('boom');
        const bare = new Error('bare');
        bare.stack = undefined;
        expect(mediator.formatError(bare)).toBe('bare');
        expect(mediator.formatError('plain')).toBe('plain');
        expect(mediator.formatError({ code: 1n })).toBe('{"code":"1"}');
        const circular: any = {};
        circular.self = circular;
        expect(mediator.formatError(circular)).toBe('[object Object]');
    });

    it('recognizes a rate limit by its code, its status or its message', () => {
        expect(mediator.isRateLimitError({ code: 429 })).toBe(true);
        expect(mediator.isRateLimitError({ status: 429 })).toBe(true);
        expect(mediator.isRateLimitError(new Error('Server responded with 429 Too Many Requests'))).toBe(true);
        expect(mediator.isRateLimitError('too many requests')).toBe(true);
        expect(mediator.isRateLimitError(new Error('fetch failed'))).toBe(false);
    });

    it('takes RPC integers as numbers and refuses one that is not safe', () => {
        expect(mediator.rpcNumber(12n)).toBe(12);
        expect(mediator.rpcNumber(12)).toBe(12);
        expect(() => mediator.rpcNumber(BigInt(Number.MAX_SAFE_INTEGER) + 1n)).toThrow('Solana RPC integer exceeds the safe number range');
    });

    it('reports sync progress as the share of slots scanned', () => {
        expect(mediator.formatSyncProgress(99, 199)).toBe('50.00');
        expect(mediator.formatSyncProgress(-5, 0)).toBe('0.00');
        expect(mediator.formatSyncProgress(500, 199)).toBe('100.00');
    });

    it('hashes a batch DID as the memo states it', () => {
        expect(mediator.batchHashForDid(BATCH)).toBe(hashOf(BATCH));
    });

    it('sends the admin key to the wallet service only when one is configured', () => {
        setup();
        expect(mediator.walletHeaders()).toEqual({ 'Content-Type': 'application/json', 'X-Archon-Admin-Key': 'admin-key' });
        setup({ config: { adminApiKey: undefined } });
        expect(mediator.walletHeaders()).toEqual({ 'Content-Type': 'application/json' });
    });

    it('creates batch assets on pin when the node pins, and otherwise on hyperswarm', async () => {
        const { gatekeeper } = setup();
        expect(await mediator.batchDidRegistry()).toBe('hyperswarm');
        gatekeeper.listRegistries.mockResolvedValue(['hyperswarm', 'pin']);
        expect(await mediator.batchDidRegistry()).toBe('pin');
    });

    it('starts from an empty database when nothing is stored', async () => {
        setup({ db: null });
        expect(await mediator.loadDb()).toEqual({
            height: 0, time: '', blockCount: 0, blocksScanned: 0, blocksPending: 0, txnsScanned: 0, registered: [], discovered: [],
        });
    });
});

describe('reading memos', () => {
    it('reads an Archon memo and refuses anything else', () => {
        expect(mediator.parseArchonMemo(memoText(BATCH, { opCount: 7 }))).toEqual({ batchDid: BATCH, batchHash: hashOf(BATCH), opCount: 7 });
        expect(mediator.parseArchonMemo(`ARCHON_BATCH_V1:${JSON.stringify({ batchDid: BATCH, batchHash: hashOf(BATCH) })}`))
            .toEqual({ batchDid: BATCH, batchHash: hashOf(BATCH), opCount: 0 });

        for (const memo of [
            'hello',
            `OTHER_PREFIX:${JSON.stringify({ batchDid: BATCH, batchHash: hashOf(BATCH) })}`,
            'ARCHON_BATCH_V1:{not json',
            memoText('did:web:example.com'),
            memoText('did:cid:not-a-cid'),
            memoText(BATCH, { batchHash: 'abc' }),
            memoText(BATCH, { batchHash: `0x${'z'.repeat(64)}` }),
        ]) {
            expect(mediator.parseArchonMemo(memo)).toBeUndefined();
        }
    });

    it('takes the memo of the configured Memo program, parsed or encoded', () => {
        setup();
        expect(mediator.memoFromInstruction(parsedMemo('text'))).toBe('text');
        expect(mediator.memoFromInstruction(encodedMemo('encoded'))).toBe('encoded');
        expect(mediator.memoFromInstruction(parsedMemo({ not: 'a string' }))).toBeUndefined();
        expect(mediator.memoFromInstruction({ programId: programId(MEMO), data: '0OIl', accounts: [] } as any)).toBeUndefined();
        expect(mediator.memoFromInstruction(parsedMemo('text', SYSTEM))).toBeUndefined();
        expect(mediator.memoFromInstruction({ data: 'abc' } as any)).toBeUndefined();
    });
});

describe('scanning the registry address', () => {
    it('records each Archon memo with its block height, slot and instruction index, and checkpoints its block', async () => {
        const chain = new FakeChain(300, slot => slot % 10 === 5);
        chain.addTransaction('sig-a', 120, [transfer(), parsedMemo(memoText(BATCH, { opCount: 3 }))]);
        chain.addTransaction('sig-b', 200, [encodedMemo(memoText(OTHER_BATCH)), parsedMemo('not archon')]);
        const { connection, db, gatekeeper } = setup({ chain });

        await mediator.scanSignatures();

        expect(connection.getSignaturesForAddress).toHaveBeenCalledWith(expect.objectContaining({ toBase58: expect.any(Function) }), { limit: 100, before: undefined }, 'finalized');
        expect(connection.getParsedTransaction).toHaveBeenCalledWith('sig-a', { commitment: 'finalized', maxSupportedTransactionVersion: 0 });
        expect(db.db.discovered).toEqual([
            {
                height: chain.heights.get(120), slot: 120, index: 1, time: new Date(chain.timeOf(120) * 1000).toISOString(),
                txid: 'sig-a', blockHash: 'hash120', batchHash: hashOf(BATCH), did: BATCH, opCount: 3,
            },
            {
                height: chain.heights.get(200), slot: 200, index: 0, time: new Date(chain.timeOf(200) * 1000).toISOString(),
                txid: 'sig-b', blockHash: 'hash200', batchHash: hashOf(OTHER_BATCH), did: OTHER_BATCH, opCount: 2,
            },
        ]);
        // The Gatekeeper is told block heights, never slots.
        expect(gatekeeper.addBlock.mock.calls).toEqual([
            ['SOL:mainnet-beta', { hash: 'hash120', height: chain.heights.get(120), time: chain.timeOf(120) }],
            ['SOL:mainnet-beta', { hash: 'hash200', height: chain.heights.get(200), time: chain.timeOf(200) }],
        ]);
        // The cursor is a slot.
        expect(db.db).toMatchObject({
            height: 200, hash: 'hash200', time: new Date(chain.timeOf(200) * 1000).toISOString(),
            blocksScanned: 201, txnsScanned: 2, blockCount: 300, blocksPending: 100, currentBlockHeight: chain.currentHeight,
        });
        expect(logged('Scanning 2 Solana memo signature(s)')).toBe(true);
        expect(logged(`200/300 slots (${mediator.formatSyncProgress(200, 300)}%)`)).toBe(true);
    });

    it('pages back through signatures until it reaches the slots it has already scanned', async () => {
        const chain = new FakeChain(1000);
        for (const slot of [100, 400, 700, 800, 900, 950]) {
            chain.addTransaction(`sig${slot}`, slot, [parsedMemo(memoText(didOf(`batch ${slot}`)))]);
        }
        // Scanned through slot 800; the scan goes back 64 slots, to 736.
        const { connection, db } = setup({ chain, config: { signaturePageLimit: 2 }, db: { height: 800, hash: 'hash800', time: 'then' } });

        await mediator.scanSignatures();

        expect(connection.getSignaturesForAddress.mock.calls.map(call => (call[1] as { before?: string }).before)).toEqual([undefined, 'sig900']);
        // Oldest first, and slot 800 again because of the overlap.
        expect(db.db.discovered.map(item => item.slot)).toEqual([800, 900, 950]);
        expect(db.db.height).toBe(950);
    });

    it('reads every page down to the scan floor', async () => {
        const chain = new FakeChain(1000);
        for (const slot of [500, 600, 700]) {
            chain.addTransaction(`sig${slot}`, slot, [parsedMemo(memoText(didOf(`batch ${slot}`)))]);
        }
        const { connection, db } = setup({ chain, config: { signaturePageLimit: 1 } });

        await mediator.scanSignatures();

        expect(db.db.discovered.map(item => item.slot)).toEqual([500, 600, 700]);
        // One page per signature, then an empty page.
        expect(connection.getSignaturesForAddress).toHaveBeenCalledTimes(4);
    });

    it('does not record the same memo twice when it scans its slot again', async () => {
        const chain = new FakeChain(300);
        chain.addTransaction('sig-a', 250, [parsedMemo(memoText(BATCH))]);
        const { db } = setup({ chain });

        await mediator.scanSignatures();
        await mediator.scanSignatures();

        expect(db.db.discovered).toHaveLength(1);
        expect(db.db.txnsScanned).toBe(2);
    });

    it('skips a transaction or block the node cannot return, and memos below the start block', async () => {
        const chain = new FakeChain(300);
        chain.addTransaction('gone', 150, [parsedMemo(memoText(BATCH))]);
        delete chain.transactions.gone;
        chain.addTransaction('no-block', 160, [parsedMemo(memoText(BATCH))]);
        chain.unavailable.add(160);
        chain.addTransaction('early', 90, [parsedMemo(memoText(OTHER_BATCH))]);
        chain.addTransaction('late', 250, [parsedMemo(memoText(THIRD_BATCH))]);
        const { db, gatekeeper } = setup({ chain, config: { startBlock: 100 } });

        await mediator.scanSignatures();

        expect(db.db.discovered.map(item => item.txid)).toEqual(['late']);
        expect(addedHeights(gatekeeper)).toEqual([250]);
        expect(db.db.height).toBe(250);
    });

    it('records the chain position and scans nothing while the start block is ahead', async () => {
        const chain = new FakeChain(300);
        chain.addTransaction('sig', 200, [parsedMemo(memoText(BATCH))]);
        const { connection, db } = setup({ chain, config: { startBlock: 5000 }, db: { height: 100 } });

        await mediator.scanSignatures();

        expect(connection.getSignaturesForAddress).not.toHaveBeenCalled();
        expect(db.db).toMatchObject({ height: 100, blockCount: 300, blocksPending: 200, currentBlockHeight: 300, discovered: [] });
        expect(logged('Skipping SOL:mainnet-beta scan because start block 5000 is ahead of current block height 300')).toBe(true);
    });

    it('reads the chain at finalized whatever commitment it anchors at', async () => {
        const chain = new FakeChain(300);
        chain.addTransaction('sig', 200, [parsedMemo(memoText(BATCH))]);
        const { connection } = setup({ chain, config: { commitment: 'processed' } });

        await mediator.scanSignatures();

        expect(connection.getSlot).toHaveBeenCalledWith('finalized');
        expect(connection.getBlockHeight).toHaveBeenCalledWith('finalized');
        expect(connection.getBlock).toHaveBeenCalledWith(200, { commitment: 'finalized', transactionDetails: 'none', rewards: false });
    });
});

describe('syncing block checkpoints', () => {
    // Every height from the start block that is a multiple of 100.
    function expectedCheckpoints(chain: FakeChain, startBlock: number): number[] {
        const heights: number[] = [];
        for (let height = 0; height <= chain.currentHeight; height++) {
            if (height >= startBlock && height % 100 === 0) {
                heights.push(height);
            }
        }
        return heights;
    }

    it('adds every hundredth block height from the start block, across skipped slots', async () => {
        const chain = new FakeChain(2600, slot => slot % 7 === 3);
        const { db, gatekeeper } = setup({ chain, config: { startBlock: 250 } });

        await mediator.syncBlockCheckpoints();

        const heights = addedHeights(gatekeeper);
        expect(heights).toEqual(expectedCheckpoints(chain, 250));
        expect(heights[0]).toBe(300);
        for (const call of gatekeeper.addBlock.mock.calls) {
            const block = call[1] as { height: number; hash: string; time: number };
            const slot = chain.slotAt(block.height);
            expect(block).toEqual({ height: block.height, hash: chain.hashOf(slot), time: chain.timeOf(slot) });
        }
        expect(db.db).toMatchObject({ checkpointSlot: 2600, checkpointHeight: chain.currentHeight, currentBlockHeight: chain.currentHeight });
        expect(logged(`Synced ${heights.length} SOL:mainnet-beta block checkpoint(s) through finalized block height ${chain.currentHeight}`)).toBe(true);
    });

    it('starts at block 0 when the start block is 0', async () => {
        const chain = new FakeChain(250);
        const { connection, gatekeeper } = setup({ chain });

        await mediator.syncBlockCheckpoints();

        expect(addedHeights(gatekeeper)).toEqual([0, 100, 200]);
        expect(connection.getBlocks.mock.calls[0].slice(0, 2)).toEqual([0, 250]);
    });

    it('resumes after the last checkpointed slot and adds nothing twice', async () => {
        const chain = new FakeChain(1500);
        const { db, gatekeeper } = setup({ chain });

        await mediator.syncBlockCheckpoints();
        const first = addedHeights(gatekeeper);
        gatekeeper.addBlock.mockClear();

        await mediator.syncBlockCheckpoints();

        expect(first).toEqual(expectedCheckpoints(chain, 0));
        expect(addedHeights(gatekeeper)).toEqual([]);
        expect(db.db.checkpointSlot).toBe(1500);
    });

    it('works through at most ten thousand slots in one pass and says where it will resume', async () => {
        const chain = new FakeChain(12_500);
        const { db, gatekeeper } = setup({ chain });

        await mediator.syncBlockCheckpoints();

        expect(db.db.checkpointSlot).toBe(9999);
        expect(addedHeights(gatekeeper).at(-1)).toBe(9900);
        expect(logged('checkpoint catch-up will resume from slot 10000')).toBe(true);

        gatekeeper.addBlock.mockClear();
        await mediator.syncBlockCheckpoints();

        expect(addedHeights(gatekeeper)).toEqual(expectedCheckpoints(chain, 10_000));
        expect(db.db.checkpointSlot).toBe(12_500);
    });

    it('looks for the start again when the stored checkpoint is below the start block', async () => {
        const chain = new FakeChain(3000);
        const { connection, gatekeeper } = setup({ chain, config: { startBlock: 2000 }, db: { checkpointSlot: 900, checkpointHeight: 900 } });

        await mediator.syncBlockCheckpoints();

        expect(addedHeights(gatekeeper)).toEqual(expectedCheckpoints(chain, 2000));
        // The search for the start block's slot reads produced slots in
        // windows of 1000 that end at the slot it tries.
        expect(connection.getBlocks.mock.calls.some(call => call[1] === 1500)).toBe(true);
    });

    it('does nothing while the start block is ahead of the finalized chain', async () => {
        const chain = new FakeChain(300);
        const { connection, db } = setup({ chain, config: { startBlock: 5000 } });

        await mediator.syncBlockCheckpoints();

        expect(connection.getBlocks).not.toHaveBeenCalled();
        expect(db.db.checkpointSlot).toBeUndefined();
        expect(logged('Skipping SOL:mainnet-beta checkpoint sync because start block 5000 is ahead of finalized block height 300')).toBe(true);
    });

    it('finds the anchor of a range past blocks the node cannot return, and skips an unavailable checkpoint', async () => {
        const chain = new FakeChain(450);
        chain.unavailable = new Set([0, 1, 200]);
        const { gatekeeper } = setup({ chain });

        await mediator.syncBlockCheckpoints();

        expect(addedHeights(gatekeeper)).toEqual([100, 300, 400]);
        expect(logged('Skipping unavailable SOL:mainnet-beta checkpoint block at slot 0')).toBe(true);
        expect(logged('Skipping unavailable SOL:mainnet-beta checkpoint block at slot 200')).toBe(true);
    });

    it('adds only a block whose own height is a checkpoint height', async () => {
        const chain = new FakeChain(300);
        const { connection, gatekeeper } = setup({ chain });
        const getBlock = connection.getBlock.getMockImplementation()!;
        connection.getBlock.mockImplementation(async (slot: number, options?: unknown) => {
            const block = await getBlock(slot, options);
            return slot === 200 ? { ...block, blockHeight: 201n } : block;
        });

        await mediator.syncBlockCheckpoints();

        expect(addedHeights(gatekeeper)).toEqual([0, 100, 300]);
    });

    it('moves past a range in which no block can be read', async () => {
        const chain = new FakeChain(300);
        chain.unavailable = new Set(chain.produced);
        const { db, gatekeeper } = setup({ chain });

        await mediator.syncBlockCheckpoints();

        expect(gatekeeper.addBlock).not.toHaveBeenCalled();
        expect(db.db.checkpointSlot).toBe(300);
        expect(logged('Skipping 301 unavailable SOL:mainnet-beta produced block(s) from slot 0 through 300')).toBe(true);
    });

    it('moves past a range with no produced blocks', async () => {
        const chain = new FakeChain(2500, slot => slot >= 1000 && slot < 2000);
        const { db, gatekeeper } = setup({ chain });

        await mediator.syncBlockCheckpoints();

        expect(addedHeights(gatekeeper)).toEqual(expectedCheckpoints(chain, 0));
        expect(db.db.checkpointSlot).toBe(2500);
    });

    it('pauses at a rate limit and keeps what it had checkpointed', async () => {
        const rateLimited = Object.assign(new Error('429 Too Many Requests'), { code: 429 });

        // While listing produced slots.
        let chain = new FakeChain(2500);
        let { connection, db, gatekeeper } = setup({ chain });
        connection.getBlocks.mockImplementation(async (start: number, end: number) => {
            if (start >= 1000) throw rateLimited;
            return chain.produced.filter(slot => slot >= start && slot <= end).map(slot => BigInt(slot));
        });
        await mediator.syncBlockCheckpoints();
        expect(db.db.checkpointSlot).toBe(999);
        expect(addedHeights(gatekeeper)).toEqual(expectedCheckpoints(chain, 0).filter(height => height < 1000));
        expect(logged('Pausing SOL:mainnet-beta checkpoint sync at slot 1000: Solana RPC rate limit')).toBe(true);

        // While reading the block that anchors a range.
        chain = new FakeChain(300);
        ({ connection, db, gatekeeper } = setup({ chain }));
        connection.getBlock.mockRejectedValue(rateLimited);
        await mediator.syncBlockCheckpoints();
        expect(gatekeeper.addBlock).not.toHaveBeenCalled();
        expect(db.db.checkpointSlot).toBeUndefined();
        expect(logged('Pausing SOL:mainnet-beta checkpoint sync at slot 0: Solana RPC rate limit')).toBe(true);

        // While reading a checkpoint block.
        ({ connection, db, gatekeeper } = setup({ chain }));
        const getBlock = connection.getBlock.getMockImplementation()!;
        connection.getBlock.mockImplementation(async (slot: number, options?: unknown) => {
            if (slot === 100) throw rateLimited;
            return getBlock(slot, options);
        });
        await mediator.syncBlockCheckpoints();
        expect(addedHeights(gatekeeper)).toEqual([0]);
        expect(db.db.checkpointSlot).toBeUndefined();

        // While looking for the start block.
        ({ connection, db } = setup({ chain, config: { startBlock: 200 } }));
        connection.getBlocks.mockRejectedValue(rateLimited);
        await mediator.syncBlockCheckpoints();
        expect(logged('Pausing SOL:mainnet-beta checkpoint sync while finding start block 200: Solana RPC rate limit')).toBe(true);
        expect(db.db.checkpointSlot).toBeUndefined();
    });

    it('passes on any other RPC failure', async () => {
        const chain = new FakeChain(300);
        let { connection } = setup({ chain });
        connection.getBlocks.mockRejectedValue(new Error('fetch failed'));
        await expect(mediator.syncBlockCheckpoints()).rejects.toThrow('fetch failed');

        ({ connection } = setup({ chain }));
        connection.getBlock.mockRejectedValue(new Error('fetch failed'));
        await expect(mediator.syncBlockCheckpoints()).rejects.toThrow('fetch failed');

        ({ connection } = setup({ chain, config: { startBlock: 200 } }));
        connection.getBlocks.mockRejectedValue(new Error('fetch failed'));
        await expect(mediator.syncBlockCheckpoints()).rejects.toThrow('fetch failed');
    });

    it('finds the first produced slot at a block height, less the lookback', async () => {
        const chain = new FakeChain(5000, slot => slot % 4 === 1);
        setup({ chain });

        // Height 3000 is first produced at this slot.
        const slot = chain.slotAt(3000);
        expect(await mediator.findFirstSlotAtOrAfterBlockHeight(3000, chain.currentSlot, 'finalized')).toBe(slot - 1000);
        expect(await mediator.findFirstSlotAtOrAfterBlockHeight(0, chain.currentSlot, 'finalized')).toBe(0);
        // A height the chain has not reached falls back to the current slot.
        expect(await mediator.findFirstSlotAtOrAfterBlockHeight(99_999, chain.currentSlot, 'finalized')).toBe(chain.currentSlot - 1000);
    });

    it('treats a window with no produced slot, or no readable block, as below the height sought', async () => {
        const chain = new FakeChain(100);
        const { connection } = setup({ chain });

        connection.getBlocks.mockResolvedValueOnce([]);
        expect(await mediator.getNearestProducedBlockAtOrBefore(50, 'finalized')).toBeUndefined();

        chain.unavailable.add(50);
        expect(await mediator.getNearestProducedBlockAtOrBefore(50, 'finalized')).toBeUndefined();
        expect(await mediator.getNearestProducedBlockAtOrBefore(60, 'finalized')).toEqual({ slot: 60, height: 60 });
    });
});

describe('importing batches', () => {
    it('imports a batch with its chain position and records the result', async () => {
        const { db, gatekeeper } = setup({ db: { discovered: [discovered(150, 1, BATCH)] } });

        await mediator.importBatches();

        expect(gatekeeper.getGenesis).toHaveBeenCalledWith(BATCH);
        expect(gatekeeper.importBatchByCids).toHaveBeenCalledWith(['cid1', 'cid2'], {
            registry: 'SOL:mainnet-beta',
            time: discovered(150, 1, BATCH).time,
            ordinal: [150, 1],
            registration: { height: 150, index: 1, txid: 'sig150-1', batch: BATCH },
        });
        expect(db.db.discovered[0]).toEqual({ ...discovered(150, 1, BATCH), ...DONE });
        expect(logs.some(line => line.includes('"batchComplete": true'))).toBe(true);
    });

    it('skips a batch already imported or already refused, unless it is retrying', async () => {
        const { gatekeeper } = setup();

        expect(await mediator.importBatch({ ...discovered(150, 0, BATCH), ...DONE })).toBeUndefined();
        expect(await mediator.importBatch(discovered(150, 0, BATCH, { error: 'earlier' }))).toBeUndefined();
        expect(gatekeeper.getGenesis).not.toHaveBeenCalled();

        expect(await mediator.importBatch({ ...discovered(150, 0, BATCH), ...DONE }, true)).toEqual({ ...discovered(150, 0, BATCH), ...DONE });
    });

    it('leaves a batch whose asset is not a version 1 batch with operations', async () => {
        const { gatekeeper } = setup();

        for (const data of [undefined, {}, { batch: { version: 2, ops: ['cid1'] } }, { batch: { version: 1, ops: 'cid1' } }, { batch: { version: 1, ops: [] } }]) {
            gatekeeper.getGenesis.mockResolvedValueOnce({ didDocumentData: data });
            expect(await mediator.importBatch(discovered(150, 0, BATCH))).toBeUndefined();
        }
        expect(gatekeeper.importBatchByCids).not.toHaveBeenCalled();
    });

    it('refuses a batch whose memo states another hash', async () => {
        const { gatekeeper } = setup();
        const before = await metric('solana_import_errors_total');

        const update = await mediator.importBatch(discovered(150, 0, BATCH, { batchHash: hashOf(OTHER_BATCH) }));

        expect(update!.error).toBe(`Batch hash mismatch: expected ${hashOf(BATCH)}`);
        expect(gatekeeper.importBatchByCids).not.toHaveBeenCalled();
        expect(await metric('solana_import_errors_total')).toBe(before + 1);
    });

    it('accepts a memo hash written in upper case', async () => {
        const { gatekeeper } = setup();

        const update = await mediator.importBatch(discovered(150, 0, BATCH, { batchHash: `0x${hashOf(BATCH).slice(2).toUpperCase()}` }));

        expect(update!.error).toBeUndefined();
        expect(gatekeeper.importBatchByCids).toHaveBeenCalled();
    });

    it('records a batch the Gatekeeper did not account for in full', async () => {
        const { gatekeeper } = setup();
        gatekeeper.importBatchByCids.mockResolvedValue({ queued: 1, processed: 0, rejected: 0, total: 1 });

        const update = await mediator.importBatch(discovered(150, 0, BATCH));

        expect(update!.error).toBe('Incomplete batch: 1/2 operation(s) accounted for');
    });

    it('records a failed import and keeps whatever was imported', async () => {
        const { gatekeeper } = setup();
        gatekeeper.processEvents.mockRejectedValue(new Error('Gatekeeper busy'));

        const update = await mediator.importBatch(discovered(150, 0, BATCH, { error: 'old', processed: DONE.processed }), true);

        expect(update!.imported).toEqual(DONE.imported);
        expect(update!.processed).toBeUndefined();
        expect(update!.error).toContain('Gatekeeper busy');
    });

    it('records a batch it cannot read and goes on to the next', async () => {
        const { db, gatekeeper } = setup({ db: { discovered: [discovered(150, 0, BATCH), discovered(160, 0, OTHER_BATCH)] } });
        gatekeeper.getGenesis.mockRejectedValueOnce({ error: 'Not found' });

        await mediator.importBatches();

        expect(db.db.discovered[0].error).toBe('Not found');
        expect(db.db.discovered[1]).toEqual({ ...discovered(160, 0, OTHER_BATCH), ...DONE });
        expect(logged(`Skipping batch ${BATCH} at block 150: Not found`)).toBe(true);
    });

    it('retries failed imports, including one that was imported but not processed', async () => {
        const { db, gatekeeper } = setup({
            db: {
                discovered: [
                    discovered(150, 0, BATCH, { error: 'Gatekeeper busy', imported: DONE.imported }),
                    discovered(160, 0, OTHER_BATCH, { error: 'Not found' }),
                    { ...discovered(170, 0, THIRD_BATCH), ...DONE },
                ],
            },
        });
        gatekeeper.getGenesis.mockImplementation(async (did: string) => {
            if (did === OTHER_BATCH) throw new Error('still not found');
            return { didDocumentData: { batch: { version: 1, ops: ['cid1', 'cid2'] } } };
        });

        await mediator.retryFailedImports();

        expect(logged('Retrying 2 failed import(s)...')).toBe(true);
        expect(db.db.discovered[0]).toEqual({ ...discovered(150, 0, BATCH), ...DONE });
        expect(db.db.discovered[1].error).toContain('still not found');
        expect(logged(`Retry failed for ${OTHER_BATCH}`)).toBe(true);
        expect(gatekeeper.getGenesis).not.toHaveBeenCalledWith(THIRD_BATCH);
    });

    it('does nothing when no import has failed', async () => {
        const { gatekeeper } = setup({ db: { discovered: [{ ...discovered(150, 0, BATCH), ...DONE }] } });

        await mediator.retryFailedImports();

        expect(gatekeeper.getGenesis).not.toHaveBeenCalled();
        expect(logged('Retrying')).toBe(false);
    });

    it('counts a batch as done only when the Gatekeeper has no events of it pending', () => {
        const item = { ...discovered(150, 0, BATCH), ...DONE };

        expect(mediator.isFullyProcessed(item)).toBe(true);
        expect(mediator.isFullyProcessed({ ...item, processed: { ...DONE.processed, busy: true } })).toBe(false);
        expect(mediator.isFullyProcessed({ ...item, processed: { ...DONE.processed, pending: 3 } })).toBe(false);
        expect(mediator.isFullyProcessed({ ...item, processed: { ...DONE.processed, pending: 3, pendingBatches: [OTHER_BATCH] } })).toBe(true);
        expect(mediator.isFullyProcessed({ ...item, processed: { ...DONE.processed, pending: 3, pendingBatches: [BATCH] } })).toBe(false);
        expect(mediator.isFullyProcessed({ ...item, error: 'x' })).toBe(false);
    });

    it('removes duplicate discoveries, keeping the most complete', async () => {
        const plain = discovered(150, 0, BATCH);
        const failed = discovered(150, 0, BATCH, { error: 'x' });
        const done = { ...discovered(150, 0, BATCH), ...DONE };
        const other = discovered(160, 0, OTHER_BATCH);
        const { db } = setup({ db: { discovered: [plain, failed, other, done, plain] } });

        await mediator.dedupeDiscovered();

        expect(db.db.discovered).toEqual([done, other]);
        expect(logged('Removed 3 duplicate discovered item(s)')).toBe(true);

        expect(mediator.preferDiscoveredItem(failed, plain)).toBe(failed);
        expect(mediator.preferDiscoveredItem(plain, failed)).toBe(failed);
    });

    it('leaves a database without duplicates as it is', async () => {
        const { db } = setup({ db: { discovered: [discovered(150, 0, BATCH)] } });
        delete (db.stored as any).discovered;

        await mediator.dedupeDiscovered();

        expect(db.db.discovered).toEqual([]);
        expect(logged('duplicate')).toBe(false);
    });
});

describe('anchoring', () => {
    const OPS = [{ n: 1 }, { n: 2 }];
    const due = { lastExport: new Date(0).toISOString() };

    function queued(gatekeeper: ReturnType<typeof fakeGatekeeper>, ops: unknown[] = OPS) {
        gatekeeper.getQueue.mockResolvedValue(ops);
    }

    it('waits for the export interval, and starts counting it on the first pass', async () => {
        const { db, gatekeeper } = setup();

        await mediator.anchorBatch();
        expect(db.db.lastExport).toBeDefined();
        expect(gatekeeper.getQueue).not.toHaveBeenCalled();

        await mediator.anchorBatch();
        expect(gatekeeper.getQueue).not.toHaveBeenCalled();
    });

    it('anchors a new batch, records it before clearing the queue, then clears it', async () => {
        const { chain, db, gatekeeper, keymaster, http } = setup({ db: due });
        queued(gatekeeper);
        let recorded: MediatorDb | undefined;
        gatekeeper.clearQueue.mockImplementation(async () => {
            recorded = JSON.parse(JSON.stringify(db.db));
            return true;
        });
        const before = await metric('solana_batches_anchored_total');

        await mediator.anchorBatch();

        expect(keymaster.createAsset).toHaveBeenCalledWith({ batch: { version: 1, ops: ['cid-1', 'cid-2'] } }, { registry: 'hyperswarm', controller: 'node' });
        expect(http.axios.post).toHaveBeenCalledWith(
            'http://wallet:4263/api/v1/wallet/anchor',
            { batchDid: BATCH, batchHash: hashOf(BATCH), opCount: 2 },
            { headers: { 'Content-Type': 'application/json', 'X-Archon-Admin-Key': 'admin-key' } },
        );
        expect(recorded).toMatchObject({
            registered: [{ did: BATCH, txid: 'anchorsig1', batchHash: hashOf(BATCH) }],
            pending: { txids: ['anchorsig1'], blockCount: chain.currentSlot, batchDid: BATCH, batchHash: hashOf(BATCH), opCount: 2 },
            pendingBatch: { did: BATCH, opids: ['cid-1', 'cid-2'], txid: 'anchorsig1' },
        });
        expect(gatekeeper.clearQueue).toHaveBeenCalledWith('SOL:mainnet-beta', OPS);
        expect(db.db.pendingBatch).toBeUndefined();
        expect(db.db.lastExport).not.toBe(due.lastExport);
        expect(logged('Transaction broadcast with txid: anchorsig1')).toBe(true);
        expect(await metric('solana_batches_anchored_total')).toBe(before + 1);
    });

    it('reads the slot at the configured commitment before it broadcasts', async () => {
        const { connection, gatekeeper, http } = setup({ db: due, config: { commitment: 'processed' } });
        queued(gatekeeper);
        const order: string[] = [];
        connection.getSlot.mockImplementation(async (finality?: string) => {
            order.push(`slot:${finality}`);
            return 300n;
        });
        http.wallet.anchor = () => {
            order.push('anchor');
            return { txid: 'anchorsig1' };
        };

        await mediator.anchorBatch();

        expect(order).toEqual(['slot:processed', 'anchor']);
    });

    it('keeps the batch when the queue cannot be cleared, and on the next pass only clears it', async () => {
        const { db, gatekeeper, keymaster, http } = setup({ db: due });
        queued(gatekeeper);
        gatekeeper.clearQueue.mockResolvedValueOnce(false);

        await mediator.anchorBatch();

        expect(db.db.pendingBatch).toEqual({ did: BATCH, opids: ['cid-1', 'cid-2'], txid: 'anchorsig1' });
        expect(logged(`Anchored batch ${BATCH} but could not clear 2 operation(s) from the SOL:mainnet-beta queue`)).toBe(true);

        // The anchor is confirmed, the export is due again.
        http.wallet.transactions.anchorsig1 = { confirmations: 1 };
        await db.updateDb(data => { data.lastExport = due.lastExport; });
        keymaster.createAsset.mockClear();
        http.axios.post.mockClear();

        await mediator.anchorBatch();

        expect(logged(`Batch ${BATCH} is anchored; retrying the queue clear`)).toBe(true);
        expect(keymaster.createAsset).not.toHaveBeenCalled();
        expect(http.axios.post).not.toHaveBeenCalled();
        expect(db.db.pendingBatch).toBeUndefined();
        expect(db.db.pending).toBeUndefined();
    });

    it('keeps the batch while the clear keeps failing, and drops it once nothing it covers is queued', async () => {
        const pendingBatch = { did: BATCH, opids: ['cid-1', 'cid-2'], txid: 'anchorsig1' };
        let { db, gatekeeper } = setup({ db: { ...due, pendingBatch } });
        queued(gatekeeper);
        gatekeeper.clearQueue.mockResolvedValue(false);
        await mediator.anchorBatch();
        expect(db.db.pendingBatch).toEqual(pendingBatch);

        ({ db, gatekeeper } = setup({ db: { ...due, pendingBatch } }));
        queued(gatekeeper, [{ n: 3 }]);
        await mediator.anchorBatch();
        expect(gatekeeper.clearQueue).not.toHaveBeenCalled();
        expect(db.db.pendingBatch).toBeUndefined();
    });

    it('anchors the same batch again after a failed attempt, describing it by its own operations', async () => {
        const { db, gatekeeper, keymaster, http } = setup({ db: due });
        queued(gatekeeper);
        http.wallet.anchor = () => {
            throw new Error('Request failed with status code 500');
        };
        const failures = await metric('solana_anchor_failures_total');

        await mediator.anchorBatch();

        expect(logged(`Anchor attempt failed for batch ${BATCH}: Wallet anchor request failed: Request failed with status code 500. Retrying it unchanged.`)).toBe(true);
        expect(await metric('solana_anchor_failures_total')).toBe(failures + 1);
        expect(db.db.pendingBatch).toEqual({ did: BATCH, opids: ['cid-1', 'cid-2'] });
        expect(gatekeeper.clearQueue).not.toHaveBeenCalled();

        // A third operation has been queued since.
        queued(gatekeeper, [...OPS, { n: 3 }]);
        http.wallet.anchor = () => ({ txid: 'anchorsig2' });
        keymaster.createAsset.mockClear();

        await mediator.anchorBatch();

        expect(logged(`Reusing batch ${BATCH} from the previous attempt (2 operation(s))`)).toBe(true);
        expect(keymaster.createAsset).not.toHaveBeenCalled();
        expect(http.axios.post).toHaveBeenLastCalledWith(expect.any(String), { batchDid: BATCH, batchHash: hashOf(BATCH), opCount: 2 }, expect.anything());
        expect(gatekeeper.clearQueue).toHaveBeenCalledWith('SOL:mainnet-beta', OPS);
    });

    it('counts an anchor that returns no transaction as failed', async () => {
        const { db, gatekeeper, http } = setup({ db: due });
        queued(gatekeeper);
        http.wallet.anchor = () => ({});
        const failures = await metric('solana_anchor_failures_total');

        await mediator.anchorBatch();

        expect(logged(`Anchor attempt for batch ${BATCH} produced no transaction. Retrying it unchanged.`)).toBe(true);
        expect(await metric('solana_anchor_failures_total')).toBe(failures + 1);
        expect(db.db.registered).toEqual([]);
        expect(gatekeeper.clearQueue).not.toHaveBeenCalled();
    });

    it('discards a batch none of whose operations are still queued', async () => {
        const { db, gatekeeper, keymaster } = setup({ db: { ...due, pendingBatch: { did: OTHER_BATCH, opids: ['cid-9'] } } });
        queued(gatekeeper);

        await mediator.anchorBatch();

        expect(logged(`Discarding batch ${OTHER_BATCH}: none of its operations remain queued`)).toBe(true);
        expect(keymaster.createAsset).toHaveBeenCalled();
        expect(db.db.registered.map(item => item.did)).toEqual([BATCH]);
    });

    it('creates the batch asset on pin when the node pins', async () => {
        const { gatekeeper, keymaster } = setup({ db: due });
        queued(gatekeeper);
        gatekeeper.listRegistries.mockResolvedValue(['pin', 'SOL:mainnet-beta']);

        await mediator.anchorBatch();

        expect(keymaster.createAsset).toHaveBeenCalledWith(expect.anything(), { registry: 'pin', controller: 'node' });
    });

    it('says so when the queue is empty', async () => {
        const { keymaster } = setup({ db: due });

        await mediator.anchorBatch();

        expect(logged('empty SOL:mainnet-beta queue')).toBe(true);
        expect(keymaster.createAsset).not.toHaveBeenCalled();
    });

    it('does not anchor below the funding floor, and says where to send funds', async () => {
        const { gatekeeper, http } = setup({ db: due });
        http.wallet.balanceLamports = '9999999';

        await mediator.anchorBatch();

        expect(logged('Wallet has 0.009999999 SOL, below gas floor 10000000 lamports. Send SOL:mainnet-beta funds to FundingAddress1111111111111111111111111111111')).toBe(true);
        expect(gatekeeper.getQueue).not.toHaveBeenCalled();
        expect(await metric('solana_wallet_insufficient_funds')).toBe(1);
        expect(await metric('solana_wallet_unreachable')).toBe(0);
    });

    it('does not anchor while the wallet service cannot be reached', async () => {
        const { gatekeeper, http } = setup({ db: due });
        http.wallet.balanceLamports = new Error('ECONNREFUSED');

        await mediator.anchorBatch();

        expect(logged('SOL:mainnet-beta wallet service not accessible')).toBe(true);
        expect(gatekeeper.getQueue).not.toHaveBeenCalled();
        expect(await metric('solana_wallet_unreachable')).toBe(1);
    });

    describe('an anchor waiting to be confirmed', () => {
        const pending = { txids: ['anchorsig1'], blockCount: 250, batchDid: BATCH, batchHash: hashOf(BATCH), opCount: 2 };

        it('waits for it and anchors nothing new', async () => {
            const { gatekeeper } = setup({ db: { ...due, pending } });

            await mediator.anchorBatch();

            expect(logged('pending txid anchorsig1 (50/150 slots)')).toBe(true);
            expect(gatekeeper.getQueue).not.toHaveBeenCalled();
        });

        it('goes on once any of its transactions is confirmed', async () => {
            const { db, gatekeeper, http } = setup({ db: { ...due, pending: { ...pending, txids: ['anchorsig0', 'anchorsig1'] } } });
            http.wallet.transactions.anchorsig0 = { confirmations: 0 };
            http.wallet.transactions.anchorsig1 = { confirmations: 3, slot: 260 };

            await mediator.anchorBatch();

            expect(db.db.pending).toBeUndefined();
            expect(gatekeeper.getQueue).toHaveBeenCalled();
        });

        it('anchors the batch again once it has waited the configured number of slots', async () => {
            const { db, gatekeeper, http } = setup({ db: { ...due, pending: { ...pending, blockCount: 100 } } });
            http.wallet.anchor = () => ({ txid: 'anchorsig2' });

            await mediator.anchorBatch();

            expect(http.axios.post).toHaveBeenCalledWith(expect.any(String), { batchDid: BATCH, batchHash: hashOf(BATCH), opCount: 2 }, expect.anything());
            expect(db.db.pending).toEqual({ ...pending, txids: ['anchorsig1', 'anchorsig2'], blockCount: 300 });
            expect(logged(`Re-anchored stale SOL:mainnet-beta batch ${BATCH}: anchorsig2`)).toBe(true);
            expect(gatekeeper.getQueue).not.toHaveBeenCalled();
        });

        it('keeps waiting when that anchor fails', async () => {
            const { db, http } = setup({ db: { ...due, pending: { ...pending, blockCount: 100 } } });
            http.wallet.anchor = () => {
                throw new Error('insufficient funds');
            };

            await mediator.anchorBatch();

            expect(logged(`Unable to re-anchor stale SOL:mainnet-beta batch ${BATCH}`)).toBe(true);
            expect(db.db.pending).toEqual({ ...pending, blockCount: 100 });
        });

        it('never anchors again when the timeout is 0, or without the batch it is waiting for', async () => {
            let { http } = setup({ db: { ...due, pending: { ...pending, blockCount: 0 } }, config: { pendingTxTimeoutSlots: 0 } });
            await mediator.anchorBatch();
            expect(http.axios.post).not.toHaveBeenCalled();

            ({ http } = setup({ db: { ...due, pending: { txids: ['anchorsig1'], blockCount: 0 } } }));
            await mediator.anchorBatch();
            expect(http.axios.post).not.toHaveBeenCalled();
        });

        it('anchors as usual once it has no transactions left to wait for', async () => {
            const { gatekeeper } = setup({ db: { ...due, pending: { txids: [], blockCount: 250 } } });

            await mediator.anchorBatch();

            expect(gatekeeper.getQueue).toHaveBeenCalled();
        });
    });
});

describe('connecting to the chain and the wallet', () => {
    it('waits for the Solana node and, when only reading, does not ask for a wallet', async () => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
        const { connection, http } = setup({ config: { exportInterval: 0 } });
        connection.getVersion.mockRejectedValueOnce(new Error('fetch failed'));

        const ready = mediator.waitForChain();
        await jest.advanceTimersByTimeAsync(2000);

        expect(await ready).toBe(true);
        expect(logged('Connecting to SOL:mainnet-beta JSON-RPC at http://solana:8899')).toBe(true);
        expect(logged('Waiting for SOL:mainnet-beta node: fetch failed')).toBe(true);
        expect(logged('Connected to Solana mainnet-beta: {"solana-core":"3.0.0"}')).toBe(true);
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
        http.wallet.balanceLamports = '999';
        http.axios.get.mockRejectedValueOnce(new Error('ECONNREFUSED'));

        const ready = mediator.waitForChain();
        await jest.advanceTimersByTimeAsync(5000);

        expect(await ready).toBe(true);
        expect(logged('Waiting for wallet service...')).toBe(true);
        expect(logged('Wallet balance: 9.99e-7, funding address: FundingAddress1111111111111111111111111111111')).toBe(true);
        expect(await metric('solana_wallet_insufficient_funds')).toBe(1);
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
        expect(logged('SOL:mainnet-beta wallet funding could not be read at startup')).toBe(true);
    });

    it('takes a transaction the wallet cannot find as unconfirmed', async () => {
        setup();

        expect(await mediator.walletGetTransaction('unknown')).toBeUndefined();
    });
});

describe('the loops', () => {
    beforeEach(() => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    });

    it('checkpoints, scans, imports and retries, then waits for the next pass', async () => {
        const chain = new FakeChain(300);
        chain.addTransaction('sig', 250, [parsedMemo(memoText(BATCH))]);
        const { db, gatekeeper } = setup({ chain, db: { discovered: [discovered(150, 0, OTHER_BATCH, { error: 'old' })] } });

        await mediator.importLoop();

        expect(addedHeights(gatekeeper)).toEqual(expect.arrayContaining([0, 100, 200, 300, 250]));
        expect(db.db.discovered.map(item => [item.did, item.error])).toEqual([[OTHER_BATCH, undefined], [BATCH, undefined]]);
        expect(logged('import loop waiting 1 minute(s)...')).toBe(true);
        expect(jest.getTimerCount()).toBe(1);
    });

    it('names the stage that failed and still schedules the next pass', async () => {
        const { connection, db } = setup();
        connection.getSlot.mockRejectedValueOnce({ error: 'RPC down' });

        await mediator.importLoop();
        expect(logged('Error in importLoop during syncBlockCheckpoints: RPC down')).toBe(true);
        expect(jest.getTimerCount()).toBe(1);

        connection.getSignaturesForAddress.mockRejectedValueOnce(new Error('RPC gone'));
        await mediator.importLoop();
        expect(logged('Error in importLoop during scanSignatures: Error: RPC gone')).toBe(true);

        const load = db.loadDb.bind(db);
        let loads = 0;
        jest.spyOn(db, 'loadDb').mockImplementation(async () => {
            loads += 1;
            // The checkpoint sync, with nothing left to checkpoint, loads it
            // once; the scan loads it and updates it; the import loads it next.
            if (loads === 4) throw new Error('disk');
            return load();
        });
        await mediator.importLoop();
        expect(logged('Error in importLoop during importBatches: Error: disk')).toBe(true);
    });

    it('does not run a second pass while one is running', async () => {
        const { connection } = setup();
        let release!: () => void;
        connection.getSlot.mockImplementationOnce(() => new Promise<any>(resolve => { release = () => resolve(300n); }));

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

        expect(logged('solana-mediator must have ARCHON_NODE_ID configured')).toBe(true);
        expect(openPersister).not.toHaveBeenCalled();
    });

    it('opens the database, connects, serves metrics and schedules both loops', async () => {
        const duplicate = discovered(150, 0, BATCH, { error: 'x', ...DONE });
        const { db: preloaded, gatekeeper, keymaster, openPersister } = setup({ config: { reimport: true } });
        // The database the opener returns, not the one configure() was given.
        const db = new MemoryDb({ discovered: [duplicate, duplicate], registered: [{ did: BATCH, txid: 'anchorsig1', batchHash: hashOf(BATCH) }] });
        openPersister.mockResolvedValue(db);
        const before = JSON.stringify(preloaded.db);

        await mediator.main();

        expect(openPersister).toHaveBeenCalled();
        expect(db.db.discovered).toEqual([discovered(150, 0, BATCH)]);
        expect(JSON.stringify(preloaded.db)).toBe(before);
        const connection = { apiKey: 'admin-key', waitUntilReady: true, intervalSeconds: 5, chatty: true };
        expect(gatekeeper.connect).toHaveBeenCalledWith({ url: 'http://gatekeeper:4224', ...connection });
        expect(keymaster.connect).toHaveBeenCalledWith({ url: 'http://keymaster:4226', ...connection });
        expect(app.listen).toHaveBeenCalledWith(4249, expect.any(Function));
        expect(logged('Importing operations every 1 minute(s)')).toBe(true);
        expect(logged('Exporting operations every 10 minute(s)')).toBe(true);
        expect(logged('Wallet service: http://wallet:4263')).toBe(true);
        expect(jest.getTimerCount()).toBe(2);

        const res: any = { set: jest.fn(), end: jest.fn(), json: jest.fn(), status: jest.fn(() => res) };
        await routes['/metrics']({}, res);
        expect(res.end).toHaveBeenCalledWith(expect.stringContaining('solana_dids_registered 1'));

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
        setup({ config: { rpcUrl: 'https://solana-mainnet.g.alchemy.com/v2/SECRETKEY123' } });

        await mediator.main();

        expect(logged('JSON-RPC at https://solana-mainnet.g.alchemy.com/…')).toBe(true);
        expect(logs.join('\n')).not.toContain('SECRETKEY123');
    });
});
