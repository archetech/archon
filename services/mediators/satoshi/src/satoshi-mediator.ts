import { adminRequest } from '@didcid/mediator-kit/admin-requests';
import { rescanStart } from '@didcid/mediator-kit/rewind';
import type { ChainBatchMetadata } from '@didcid/clients/gatekeeper-types';
import type BtcClient from 'bitcoin-core';
import type { Block, BlockHeader, MempoolEntry } from 'bitcoin-core';
import type CipherNode from '@didcid/cipher/node';
import type GatekeeperClient from '@didcid/clients/gatekeeper';
import type KeymasterClient from '@didcid/clients/keymaster';
import type { AppConfig } from './config.js';
import { planAnchor } from '@didcid/mediator-kit/batch';
import { bumpFeeRate } from './bump.js';
import { toFeeRate } from '@didcid/mediator-kit/fee';
import { isValidDID } from '@didcid/ipfs/utils';
import { MediatorDb, MediatorDbInterface, DiscoveredItem, BlockVerbosity } from './types.js';
import express from 'express';
import { readFileSync } from 'fs';
import promClient from 'prom-client';
import type { AxiosStatic } from 'axios';
import { createHash } from 'crypto';
import { planScanStart, type ChainReader } from '@didcid/mediator-kit/reorg';
import { waitForWallet } from '@didcid/mediator-kit/wallet-wait';
import { readWalletFunding } from '@didcid/mediator-kit/wallet-funding';
import { redactConsole, redactText, redactUrl } from '@didcid/mediator-kit/url-redaction';

// The mediator's dependencies, set by configure() before main() runs. The
// entry point (index.ts) builds the real ones; tests pass their own.
export interface SatoshiDeps {
    config: AppConfig;
    cipher: CipherNode;
    gatekeeper: GatekeeperClient;
    keymaster: KeymasterClient;
    btcClient: BtcClient;
    fallbackBtcClient?: BtcClient;
    axios: Pick<AxiosStatic, 'get' | 'post'>;
    openPersister: () => Promise<MediatorDbInterface>;
    // The database to use before main() opens one with openPersister.
    persister?: MediatorDbInterface;
}

let config: AppConfig;
let REGISTRY: AppConfig['chain'];
let READ_ONLY: boolean;
let cipher: CipherNode;
let gatekeeper: GatekeeperClient;
let keymaster: KeymasterClient;
let btcClient: BtcClient;
let fallbackBtcClient: BtcClient | undefined;
let axios: SatoshiDeps['axios'];
let openPersister: SatoshiDeps['openPersister'];

function configure(deps: SatoshiDeps): void {
    config = deps.config;
    REGISTRY = config.chain;
    READ_ONLY = config.exportInterval === 0;
    cipher = deps.cipher;
    gatekeeper = deps.gatekeeper;
    keymaster = deps.keymaster;
    btcClient = deps.btcClient;
    fallbackBtcClient = deps.fallbackBtcClient;
    axios = deps.axios;
    openPersister = deps.openPersister;
    if (deps.persister) {
        jsonPersister = deps.persister;
    }
}
const ARCHON_ADMIN_HEADER = 'X-Archon-Admin-Key';

function rpcDescription(): string {
    return config.rpcUrl ? redactUrl(config.rpcUrl) : `${config.host}:${config.port}`;
}

let primaryPruneHeight: number | undefined;

type ChainReadClient = Pick<BtcClient, 'getBlockHash' | 'getBlock' | 'getBlockHeader' | 'getBlockCount'>;

interface BlockchainInfo {
    pruned?: boolean;
    pruneheight?: number;
}

interface ParsedBlockTx {
    txid: string;
    opReturns: string[];
}

class HistoricalBlockDataUnavailableError extends Error {
    constructor(description: string, primaryError: unknown, fallbackError?: unknown) {
        const fallbackMessage = fallbackError
            ? ` Fallback RPC also failed: ${fallbackError}`
            : '';
        super(`${description} unavailable from primary RPC: ${primaryError}.${fallbackMessage}`);
        this.name = 'HistoricalBlockDataUnavailableError';
    }
}

function fallbackRpcDescription(): string | undefined {
    return config.fallbackRpcUrl ? redactUrl(config.fallbackRpcUrl) : undefined;
}

function isUnavailableBlockError(error: any): boolean {
    if (error instanceof HistoricalBlockDataUnavailableError) {
        return true;
    }

    const message = String(error?.message || error || '');
    return message.includes('Block not available')
        || message.includes('pruned data')
        || message.includes('Block not found')
        || message.includes('No such mempool or blockchain transaction');
}

async function withFallback<T>(description: string, operation: (client: ChainReadClient) => Promise<T>): Promise<T> {
    try {
        return await operation(btcClient);
    } catch (error) {
        if (!fallbackBtcClient || !isUnavailableBlockError(error)) {
            throw error;
        }

        console.warn(`${description} unavailable from primary RPC (${error}); retrying fallback RPC ${fallbackRpcDescription()}`);
        try {
            return await operation(fallbackBtcClient);
        } catch (fallbackError) {
            throw new HistoricalBlockDataUnavailableError(description, error, fallbackError);
        }
    }
}

async function getChainBlockCount(): Promise<number> {
    return withFallback('block count', client => client.getBlockCount());
}

async function getChainBlockHash(height: number): Promise<string> {
    return withFallback(`block ${height}`, client => client.getBlockHash(height));
}

async function getChainBlockHeader(hash: string): Promise<BlockHeader> {
    return withFallback(`block header ${hash}`, async (client) => await client.getBlockHeader(hash) as BlockHeader);
}

async function getChainBlockTxids(hash: string): Promise<Block> {
    return withFallback(`block ${hash}`, async (client) => await client.getBlock(hash, BlockVerbosity.JSON) as Block);
}

async function getChainBlockHex(hash: string, height?: number): Promise<string> {
    if (fallbackBtcClient && primaryPruneHeight !== undefined && height !== undefined && height <= primaryPruneHeight) {
        try {
            return await fallbackBtcClient.getBlock(hash, BlockVerbosity.HEX) as string;
        } catch (error) {
            throw new HistoricalBlockDataUnavailableError(`block ${hash}`, `primary RPC skipped because it is pruned through height ${primaryPruneHeight}`, error);
        }
    }

    return withFallback(`block ${hash}`, async (client) => await client.getBlock(hash, BlockVerbosity.HEX) as string);
}

function hash256(data: Buffer): Buffer {
    return createHash('sha256').update(createHash('sha256').update(data).digest()).digest();
}

function readVarInt(buffer: Buffer, offset: number): { value: number; offset: number } {
    const first = buffer[offset];
    if (first === undefined) {
        throw new Error('Unexpected end of block while reading varint');
    }

    if (first < 0xfd) {
        return { value: first, offset: offset + 1 };
    }

    if (first === 0xfd) {
        return { value: buffer.readUInt16LE(offset + 1), offset: offset + 3 };
    }

    if (first === 0xfe) {
        return { value: buffer.readUInt32LE(offset + 1), offset: offset + 5 };
    }

    const value = buffer.readBigUInt64LE(offset + 1);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error(`Varint ${value} exceeds safe JavaScript integer range`);
    }

    return { value: Number(value), offset: offset + 9 };
}

function readPushData(script: Buffer, offset: number): { data: Buffer; offset: number } | undefined {
    const opcode = script[offset];
    if (opcode === undefined) {
        return undefined;
    }

    let length: number;
    let dataOffset = offset + 1;

    if (opcode > 0 && opcode <= 0x4b) {
        length = opcode;
    } else if (opcode === 0x4c) {
        length = script.readUInt8(dataOffset);
        dataOffset += 1;
    } else if (opcode === 0x4d) {
        length = script.readUInt16LE(dataOffset);
        dataOffset += 2;
    } else if (opcode === 0x4e) {
        length = script.readUInt32LE(dataOffset);
        dataOffset += 4;
    } else {
        return undefined;
    }

    const nextOffset = dataOffset + length;
    if (nextOffset > script.length) {
        return undefined;
    }

    return { data: script.subarray(dataOffset, nextOffset), offset: nextOffset };
}

function extractOpReturnPushes(script: Buffer): string[] {
    if (script[0] !== 0x6a) {
        return [];
    }

    const pushes: string[] = [];
    let offset = 1;

    while (offset < script.length) {
        const push = readPushData(script, offset);
        if (!push) {
            break;
        }

        pushes.push(push.data.toString('hex'));
        offset = push.offset;
    }

    return pushes;
}

function parseRawTransaction(buffer: Buffer, offset: number): { tx: ParsedBlockTx; offset: number } {
    const txStart = offset;
    const versionEnd = txStart + 4;
    offset = versionEnd;

    const hasWitness = buffer[offset] === 0x00 && (buffer[offset + 1] ?? 0) !== 0x00;
    if (hasWitness) {
        offset += 2;
    }

    const vinStart = offset;
    const vinCount = readVarInt(buffer, offset);
    offset = vinCount.offset;

    for (let input = 0; input < vinCount.value; input++) {
        offset += 36;
        const scriptLength = readVarInt(buffer, offset);
        offset = scriptLength.offset + scriptLength.value + 4;
    }

    const voutCount = readVarInt(buffer, offset);
    offset = voutCount.offset;
    const opReturns: string[] = [];

    for (let output = 0; output < voutCount.value; output++) {
        offset += 8;
        const scriptLength = readVarInt(buffer, offset);
        offset = scriptLength.offset;
        const script = buffer.subarray(offset, offset + scriptLength.value);
        opReturns.push(...extractOpReturnPushes(script));
        offset += scriptLength.value;
    }

    const voutEnd = offset;

    if (hasWitness) {
        for (let input = 0; input < vinCount.value; input++) {
            const itemCount = readVarInt(buffer, offset);
            offset = itemCount.offset;
            for (let item = 0; item < itemCount.value; item++) {
                const itemLength = readVarInt(buffer, offset);
                offset = itemLength.offset + itemLength.value;
            }
        }
    }

    const locktimeStart = offset;
    offset += 4;

    const noWitnessTx = hasWitness
        ? Buffer.concat([
            buffer.subarray(txStart, versionEnd),
            buffer.subarray(vinStart, voutEnd),
            buffer.subarray(locktimeStart, locktimeStart + 4),
        ])
        : buffer.subarray(txStart, offset);
    const txid = Buffer.from(hash256(noWitnessTx)).reverse().toString('hex');

    return { tx: { txid, opReturns }, offset };
}

function parseRawBlockTransactions(hex: string): ParsedBlockTx[] {
    const buffer = Buffer.from(hex, 'hex');
    let offset = 80;
    const txCount = readVarInt(buffer, offset);
    offset = txCount.offset;
    const txs: ParsedBlockTx[] = [];

    for (let index = 0; index < txCount.value; index++) {
        const parsed = parseRawTransaction(buffer, offset);
        txs.push(parsed.tx);
        offset = parsed.offset;
    }

    return txs;
}

// Wallet service API helpers
function walletHeaders(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.adminApiKey) {
        headers[ARCHON_ADMIN_HEADER] = config.adminApiKey;
    }
    return headers;
}

async function walletGetBalance(): Promise<{ balance: number; unconfirmed_balance: number }> {
    const { data } = await adminRequest('Wallet balance request failed', () => axios.get(`${config.walletURL}/api/v1/wallet/balance`, { headers: walletHeaders() }));
    return data;
}

async function walletGetAddress(): Promise<string> {
    const { data } = await adminRequest('Wallet address request failed', () => axios.get(`${config.walletURL}/api/v1/wallet/address`, { headers: walletHeaders() }));
    return data.address;
}

async function walletAnchor(opReturnData: string, feeRate?: number): Promise<string> {
    const { data } = await adminRequest('Wallet anchor request failed', () => axios.post(`${config.walletURL}/api/v1/wallet/anchor`, { data: opReturnData, feeRate }, { headers: walletHeaders() }));
    return data.txid;
}

async function walletBumpFee(txid: string, feeRate?: number): Promise<string> {
    const { data } = await adminRequest('Wallet bump-fee request failed', () => axios.post(`${config.walletURL}/api/v1/wallet/bump-fee`, { txid, feeRate }, { headers: walletHeaders() }));
    return data.txid;
}

async function walletGetTransaction(txid: string): Promise<{ confirmations: number; blockhash?: string } | undefined> {
    try {
        const { data } = await axios.get(`${config.walletURL}/api/v1/wallet/transaction/${txid}`, { headers: walletHeaders() });
        return data;
    } catch {
        return undefined;
    }
}

async function batchDidRegistry(): Promise<string> {
    const registries = await gatekeeper.listRegistries();
    return registries.includes('pin') ? 'pin' : 'hyperswarm';
}

let jsonPersister: MediatorDbInterface;
let importRunning = false;
let exportRunning = false;

function describeError(error: unknown): string {
    if (error instanceof Error) {
        return error.stack || error.message;
    }

    if (typeof error === 'string') {
        return error;
    }

    try {
        // JSON.stringify gives undefined for undefined, such as a rejection without a reason.
        return JSON.stringify(error, (_key, value) => (
            typeof value === 'bigint' ? value.toString() : value
        )) ?? String(error);
    } catch {
        return String(error);
    }
}

// Errors are logged and stored in discovered items; an RPC client's error can
// carry the request URL, with its key, in its message and stack.
function formatError(error: unknown): string {
    return redactText(describeError(error), [config?.rpcUrl, config?.fallbackRpcUrl]);
}

// --- Prometheus metrics setup ---
const register = promClient.register;
promClient.collectDefaultMetrics({ register });

// Gauges — updated on each /metrics scrape from db state
const satoshiBlockHeight = new promClient.Gauge({
    name: 'satoshi_block_height',
    help: 'Current scanned block height',
});

const satoshiBlockCount = new promClient.Gauge({
    name: 'satoshi_block_count',
    help: 'Total blockchain height',
});

const satoshiBlocksPending = new promClient.Gauge({
    name: 'satoshi_blocks_pending',
    help: 'Remaining blocks to scan',
});

const satoshiBlocksScanned = new promClient.Gauge({
    name: 'satoshi_blocks_scanned',
    help: 'Total blocks scanned',
});

const satoshiTxnsScanned = new promClient.Gauge({
    name: 'satoshi_txns_scanned',
    help: 'Total transactions scanned',
});

const satoshiDidsDiscovered = new promClient.Gauge({
    name: 'satoshi_dids_discovered',
    help: 'Total DIDs found on chain',
});

const satoshiDidsRegistered = new promClient.Gauge({
    name: 'satoshi_dids_registered',
    help: 'Total DIDs anchored to chain',
});

const satoshiPendingTxs = new promClient.Gauge({
    name: 'satoshi_pending_txs',
    help: 'Count of pending broadcast transactions',
});

const satoshiImportLoopRunning = new promClient.Gauge({
    name: 'satoshi_import_loop_running',
    help: '1 if import loop is currently executing',
});

const satoshiExportLoopRunning = new promClient.Gauge({
    name: 'satoshi_export_loop_running',
    help: '1 if export loop is currently executing',
});

const satoshiWalletInsufficientFunds = new promClient.Gauge({
    name: 'satoshi_wallet_insufficient_funds',
    help: '1 if the last balance check found the wallet below the level needed to anchor',
});

const satoshiWalletUnreachable = new promClient.Gauge({
    name: 'satoshi_wallet_unreachable',
    help: '1 if the last balance check could not reach the wallet service',
});

// Counters
const satoshiImportErrors = new promClient.Counter({
    name: 'satoshi_import_errors_total',
    help: 'Failed import attempts',
});

const satoshiReorgs = new promClient.Counter({
    name: 'satoshi_reorgs_total',
    help: 'Chain reorganization events detected',
});

const satoshiBatchesAnchored = new promClient.Counter({
    name: 'satoshi_batches_anchored_total',
    help: 'Successful batch anchors to blockchain',
});

const satoshiAnchorFailures = new promClient.Counter({
    name: 'satoshi_anchor_failures_total',
    help: 'Anchor attempts that produced no transaction',
});

const satoshiRbfBumps = new promClient.Counter({
    name: 'satoshi_rbf_bumps_total',
    help: 'Replace-by-fee fee bumps',
});

// Histograms
const satoshiImportBatchDuration = new promClient.Histogram({
    name: 'satoshi_import_batch_duration_seconds',
    help: 'Duration of importBatch operations in seconds',
    buckets: [0.1, 0.5, 1, 2, 5, 10, 30, 60],
});

const satoshiAnchorBatchDuration = new promClient.Histogram({
    name: 'satoshi_anchor_batch_duration_seconds',
    help: 'Duration of anchorBatch operations in seconds',
    buckets: [0.5, 1, 2, 5, 10, 30, 60, 120],
});

const serviceVersionInfo = new promClient.Gauge({
    name: 'service_version_info',
    help: 'Service version information',
    labelNames: ['version', 'commit'],
});

let serviceVersion = 'unknown';
const serviceCommit = (process.env.GIT_COMMIT || 'unknown').slice(0, 7);

// Read synchronously so that the version is known before main() logs it.
try {
    serviceVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8')).version;
} catch {
    serviceVersion = 'unknown';
}
serviceVersionInfo.set({ version: serviceVersion, commit: serviceCommit }, 1);

async function updateGauges(): Promise<void> {
    const db = await loadDb();
    satoshiBlockHeight.set(db.height);
    satoshiBlockCount.set(db.blockCount);
    satoshiBlocksPending.set(db.blocksPending);
    satoshiBlocksScanned.set(db.blocksScanned);
    satoshiTxnsScanned.set(db.txnsScanned);
    satoshiDidsDiscovered.set(db.discovered.length);
    satoshiDidsRegistered.set(db.registered.length);
    satoshiPendingTxs.set(db.pending?.txids?.length ?? 0);
    satoshiImportLoopRunning.set(importRunning ? 1 : 0);
    satoshiExportLoopRunning.set(exportRunning ? 1 : 0);
}

function startMetricsServer(): void {
    const app = express();

    app.get('/version', (_req, res) => {
        res.json({ version: serviceVersion, commit: serviceCommit });
    });

    app.get('/metrics', async (_req, res) => {
        try {
            await updateGauges();
            res.set('Content-Type', register.contentType);
            res.end(await register.metrics());
        } catch (error: any) {
            console.error('Metrics endpoint error:', error);
            res.status(500).end('Internal Server Error');
        }
    });

    app.listen(config.metricsPort, () => {
        console.log(`Metrics server listening on port ${config.metricsPort}`);
    }).on('error', (err) => {
        console.error('Metrics server failed to start:', err);
    });
}

async function loadDb(): Promise<MediatorDb> {
    const newDb: MediatorDb = {
        height: 0,
        time: "",
        blockCount: 0,
        blocksScanned: 0,
        blocksPending: 0,
        txnsScanned: 0,
        registered: [],
        discovered: [],
    };

    const db = await jsonPersister.loadDb();

    return db || newDb;
}

async function getBlockTxCount(hash: string, header?: BlockHeader): Promise<number> {
    if (typeof header?.nTx === 'number') {
        return header.nTx;
    }

    const block = await getChainBlockTxids(hash);
    return Array.isArray(block.tx) ? block.tx.length : 0;
}

const chain: ChainReader = {
    header: (hash) => getChainBlockHeader(hash),
    hashAt: (height) => getChainBlockHash(height),
    txCount: (hash) => getBlockTxCount(hash),
};

async function resolveScanStart(blockCount: number): Promise<number | null> {
    const db = await loadDb();
    const decision = await planScanStart(db, config, chain, blockCount);

    if (!decision.scan) {
        console.warn(decision.warn);
        return null;
    }

    if ('commit' in decision) {
        const from = await rescanStart(decision.from, config.startBlock,
            height => gatekeeper.getBlock(REGISTRY, height), height => chain.hashAt(height));
        const height = from - 1;
        const checkpoint = height >= config.startBlock ? await gatekeeper.getBlock(REGISTRY, height) : null;
        if (height >= config.startBlock && !checkpoint) throw new Error('Rewind checkpoint unavailable');
        if (from !== decision.from) {
            decision.commit.txnsScanned = 0;
            decision.log += `; extended rescan to ${from}`;
        }
        decision.from = from;
        // Retain the hash we verified, so another fork during recovery is detected next pass.
        Object.assign(decision.commit, { height, hash: checkpoint?.hash || '',
            time: checkpoint?.time ? new Date(checkpoint.time * 1000).toISOString() : '',
            blocksScanned: Math.max(0, from - config.startBlock), blocksPending: blockCount - height });
        if (!await gatekeeper.rewindRegistry(REGISTRY, decision.from)) throw new Error('Gatekeeper rewind failed');
        satoshiReorgs.inc();
        console.log(decision.log);
        await jsonPersister.updateDb((data) => {
            Object.assign(data, decision.commit);
            data.discovered = data.discovered.filter(item => item.height < decision.from);
        });
    }

    return decision.from;
}

function discoveredKey(item: Pick<DiscoveredItem, 'height' | 'index' | 'txid' | 'did'>): string {
    return `${item.height}:${item.index}:${item.txid}:${item.did}`;
}

function isFullyProcessed(item: DiscoveredItem): boolean {
    // Older Gatekeepers omit pendingBatches; keep their conservative retry behavior.
    return !item.error && !!item.imported && !!item.processed && !item.processed.busy
        && ((item.processed.pending ?? 0) === 0
            || (Array.isArray(item.processed.pendingBatches) && !item.processed.pendingBatches.includes(item.did)));
}

function preferDiscoveredItem(current: DiscoveredItem, candidate: DiscoveredItem): DiscoveredItem {
    const currentDone = isFullyProcessed(current);
    const candidateDone = isFullyProcessed(candidate);

    if (candidateDone !== currentDone) {
        return candidateDone ? candidate : current;
    }

    const currentState = Number(!!current.imported) + Number(!!current.processed) + Number(!!current.error);
    const candidateState = Number(!!candidate.imported) + Number(!!candidate.processed) + Number(!!candidate.error);

    return candidateState > currentState ? candidate : current;
}

async function dedupeDiscovered(): Promise<void> {
    let removed = 0;

    await jsonPersister.updateDb((db) => {
        db.discovered ??= [];

        const discovered = db.discovered;
        const byKey = new Map<string, DiscoveredItem>();
        const keys: string[] = [];

        for (const item of discovered) {
            const key = discoveredKey(item);
            const current = byKey.get(key);

            if (!current) {
                byKey.set(key, item);
                keys.push(key);
                continue;
            }

            removed += 1;
            byKey.set(key, preferDiscoveredItem(current, item));
        }

        if (removed > 0) {
            db.discovered = keys.map(key => byKey.get(key)!);
        }
    });

    if (removed > 0) {
        console.log(`Removed ${removed} duplicate discovered item(s)`);
    }
}

function updateDiscoveredItems(db: MediatorDb, update: DiscoveredItem): void {
    const list = db.discovered ?? [];

    for (let idx = 0; idx < list.length; idx++) {
        if (sameItem(list[idx], update)) {
            list[idx] = update;
        }
    }
}

async function fetchBlock(height: number, blockCount: number): Promise<void> {
    try {
        const blockHash = await getChainBlockHash(height);
        const header = await getChainBlockHeader(blockHash);
        const blockHex = await getChainBlockHex(blockHash, height);
        const transactions = parseRawBlockTransactions(blockHex);
        const blockTime = header.time ?? 0;
        const timestamp = new Date(blockTime * 1000).toISOString();

        for (let index = 0; index < transactions.length; index++) {
            const tx = transactions[index];

            for (const opReturn of tx.opReturns) {
                try {
                    const textString = Buffer.from(opReturn, 'hex').toString('utf8');
                    if (textString.startsWith('did:cid:') && isValidDID(textString)) {
                        await jsonPersister.updateDb((db) => {
                            const item = { height, index, time: timestamp, txid: tx.txid, did: textString };
                            const itemKey = discoveredKey(item);

                            if (!db.discovered.some(discovered => discoveredKey(discovered) === itemKey)) {
                                db.discovered.push(item);
                            }
                        });
                    }
                } catch (error: any) {
                    console.error('Error decoding OP_RETURN or updating DB:', error);
                }
            }
        }

        await jsonPersister.updateDb((db) => {
            db.height = height;
            db.hash = blockHash;
            db.time = timestamp;
            db.blocksScanned = height - config.startBlock + 1;
            db.txnsScanned += transactions.length;
            db.blockCount = blockCount;
            db.blocksPending = blockCount - height;
        });
        await addBlock(height, blockHash, blockTime);

    } catch (error) {
        if (isUnavailableBlockError(error)) {
            throw new Error(`Cannot fetch block ${height}; primary RPC is missing historical block data${fallbackBtcClient ? ' and fallback RPC could not provide it' : ' and ARCHON_SAT_FALLBACK_RPC_URL is unset'}: ${error}`);
        }
        throw new Error(`Cannot fetch block ${height}: ${error}`);
    }
}

async function scanBlocks(): Promise<void> {
    let blockCount = await getChainBlockCount();

    console.log(`current block height: ${blockCount}`);

    const start = await resolveScanStart(blockCount);

    if (start === null) {
        return;
    }

    for (let height = start; height <= blockCount; height++) {
        console.log(`${height}/${blockCount} blocks (${formatSyncProgress(height, blockCount)}%)`);
        await fetchBlock(height, blockCount);
        blockCount = await getChainBlockCount();
    }
}

async function importBatch(item: DiscoveredItem, retry: boolean = false) {
    // Skip items with errors unless this is a retry
    if (item.error && !retry) {
        return;
    }

    // Skip fully processed items (unless retrying)
    if (isFullyProcessed(item) && !retry) {
        return;
    }

    const genesis = await gatekeeper.getGenesis(item.did);
    const batch = (genesis.didDocumentData as { batch?: { version: number; ops: string[] } } | undefined)?.batch;

    // Skip badly formatted batches
    if (!batch || batch.version !== 1 || !Array.isArray(batch.ops) || batch.ops.length === 0) {
        return;
    }

    const cids = batch.ops;

    const metadata: ChainBatchMetadata = {
        registry: REGISTRY,
        time: item.time,
        ordinal: [item.height, item.index],
        registration: {
            height: item.height,
            index: item.index,
            txid: item.txid,
            batch: item.did,
        },
    };

    let update: DiscoveredItem = { ...item };
    delete update.error;
    delete update.processed;
    const end = satoshiImportBatchDuration.startTimer();

    try {
        update.imported = await gatekeeper.importBatchByCids(cids, metadata);
        update.processed = await gatekeeper.processEvents();

        const accounted = update.imported.queued + update.imported.processed + update.imported.rejected;
        if (accounted !== batch.ops.length) {
            update.error = `Incomplete batch: ${accounted}/${batch.ops.length} operation(s) accounted for`;
        }
    } catch (error) {
        satoshiImportErrors.inc();
        update.error = formatError(error);
    } finally {
        end();
    }

    const { imported, processed, ...itemFields } = update;
    console.log(JSON.stringify({
        ...itemFields,
        batchComplete: isFullyProcessed(update),
        ...(imported && {
            batchImport: { queued: imported.queued, alreadySeen: imported.processed, rejected: imported.rejected },
            gatekeeperQueueAfterImport: imported.total,
        }),
        ...(processed && { gatekeeperProcessing: processed }),
    }, null, 4));
    return update;
}

function sameItem(a: DiscoveredItem, b: DiscoveredItem) {
    return a.height === b.height && a.index === b.index && a.txid === b.txid && a.did === b.did;
}

// An unavailable batch is indistinguishable from a nonexistent reference.
// Record the failure and continue; it is not evidence of complete history.
// Failed entries survive restart and are retried after new batches (#1151).
async function importBatches(): Promise<boolean> {
    const db = await loadDb();

    for (const item of db.discovered) {
        let update: DiscoveredItem | undefined;
        try {
            update = await importBatch(item);
        }
        catch (error: any) {
            satoshiImportErrors.inc();
            const importError = String(error?.error ?? error?.message ?? error);
            console.warn(`Skipping batch ${item.did} at block ${item.height}: ${importError}`);
            update = { ...item, error: importError };
        }

        if (update) {
            const done = update;
            await jsonPersister.updateDb((db) => {
                updateDiscoveredItems(db, done);
            });
        }
    }

    return true;
}

async function retryFailedImports(): Promise<void> {
    const db = await loadDb();
    // A failure after importBatchByCids succeeded still needs processEvents.
    // Retrying only entries without `imported` strands those partial imports.
    const failed = db.discovered.filter(item => item.error);

    if (failed.length === 0) {
        return;
    }

    console.log(`Retrying ${failed.length} failed import(s)...`);

    for (const item of failed) {
        let update: DiscoveredItem | undefined;
        try {
            update = await importBatch(item, true);
        }
        catch (error: any) {
            satoshiImportErrors.inc();
            const importError = String(error?.error ?? error?.message ?? error);
            console.warn(`Retry failed for ${item.did}: ${importError}`);
            update = { ...item, error: importError };
        }

        if (update) {
            const done = update;
            await jsonPersister.updateDb((db) => {
                updateDiscoveredItems(db, done);
            });
        }
    }
}

export async function createOpReturnTxn(opReturnData: string): Promise<string | undefined> {
    const feeRate = await getHybridFeeRateSatPerVb();
    console.log(`Anchoring with fee rate: ${feeRate} sat/vB`);
    const txid = await walletAnchor(opReturnData, feeRate);
    console.log(`Transaction broadcast with txid: ${txid}`);
    return txid;
}

async function checkPendingTransactions(txids: string[]): Promise<boolean> {
    const isMined = async (txid: string) => {
        const tx = await walletGetTransaction(txid);
        return !!(tx && tx.confirmations > 0);
    };

    const checkPendingTxs = async (txids: string[]): Promise<number> => {
        for (let i = 0; i < txids.length; i++) {
            if (await isMined(txids[i])) {
                return i;
            }
        }
        return -1;
    }

    if (txids.length) {
        const mined = await checkPendingTxs(txids);
        if (mined >= 0) {
            await jsonPersister.updateDb((db) => { db.pending = undefined; });
            return false;
        } else {
            console.log('pending txid', txids.at(-1));
        }
    }

    return true;
}

async function getHybridFeeRateSatPerVb(): Promise<number> {
    let localSatPerVb = config.feeFallback;
    try {
        const estimate = await btcClient.estimateSmartFee(config.feeConf, 'ECONOMICAL');
        if (estimate.feerate) {
            // BTC/kvB to sat/vB. The division and multiplication do not cancel in
            // binary floating point -- 0.00003614 becomes 3.6140000000000003 --
            // and Bitcoin Core rejects a fee_rate carrying more than three
            // decimals as "Invalid amount", failing every anchor.
            localSatPerVb = toFeeRate((estimate.feerate / 1000) * 1e8);
        }
    } catch (err: any) {
        console.warn(`estimateSmartFee failed, using fallback: ${err.message}`);
    }

    let oracleSatPerVb: number | undefined;
    if (config.feeOracleUrl) {
        try {
            const response = await axios.get<{ fastestFee: number; halfHourFee: number; hourFee: number }>(
                config.feeOracleUrl,
                { timeout: 5000 }
            );
            const { fastestFee, halfHourFee, hourFee } = response.data;
            if (config.feeConf <= 1) {
                oracleSatPerVb = fastestFee;
            } else if (config.feeConf <= 3) {
                oracleSatPerVb = halfHourFee;
            } else {
                oracleSatPerVb = hourFee;
            }
            if (oracleSatPerVb !== localSatPerVb) {
                console.log(`Fee oracle: ${oracleSatPerVb} sat/vB (local estimate: ${localSatPerVb.toFixed(1)} sat/vB)`);
            }
        } catch (err: any) {
            console.warn(`Fee oracle unavailable: ${err.message}`);
        }
    }

    return toFeeRate(Math.max(localSatPerVb, oracleSatPerVb ?? 0));
}

async function getEntryFromMempool(txids: string[]): Promise<{ entry: MempoolEntry, txid: string }> {
    if (!txids.length) {
        throw new Error('RBF: empty array');
    }

    for (let i = txids.length - 1; i >= 0; i--) {
        const txid = txids[i];
        const entry = await btcClient.getMempoolEntry(txid).catch(() => undefined);
        if (entry) {
            if (entry.fees.modified >= config.feeMax) {
                throw new Error('RBF: Pending reveal transaction already at max fee');
            }
            return { entry, txid };
        }
    }

    throw new Error('RBF: Cannot find pending reveal transaction in mempool');
}


async function replaceByFee(): Promise<boolean> {
    const db = await loadDb();

    if (!db.pending?.txids || !(await checkPendingTransactions(db.pending.txids))) {
        return false;
    }

    if (!config.rbfEnabled) {
        return true;
    }

    const blockCount = await btcClient.getBlockCount();
    if (db.pending.blockCount + config.feeConf > blockCount) {
        return true;
    }

    const { entry, txid } = await getEntryFromMempool(db.pending.txids);

    // Check if already at max fee
    if (entry.fees.modified >= config.feeMax) {
        console.log('RBF: Pending transaction already at max fee');
        return true;
    }

    // Get recommended fee rate and compare with current tx fee rate
    const currentSatPerVb = (entry.fees.base * 1e8) / entry.vsize;
    const targetSatPerVb = await getHybridFeeRateSatPerVb();

    if (currentSatPerVb >= targetSatPerVb) {
        console.log(`RBF: Current fee ${currentSatPerVb.toFixed(1)} sat/vB >= estimate ${targetSatPerVb.toFixed(1)} sat/vB, skipping bump`);
        return true;
    }

    const { incrementalrelayfee } = await btcClient.getMempoolInfo();
    const bumpSatPerVb = bumpFeeRate({
        replacedFeeSat: Math.round(entry.fees.descendant * 1e8),
        vsize: entry.vsize,
        estimateSatPerVb: targetSatPerVb,
        // BTC/kvB to sat/kvB.
        incrementalSatPerKvb: Math.round(incrementalrelayfee * 1e8),
    });

    // The replacement's fee at the transaction's size must stay within the cap.
    const bumpFeeSat = Math.ceil(bumpSatPerVb * entry.vsize);
    const feeMaxSat = Math.round(config.feeMax * 1e8);

    if (bumpFeeSat > feeMaxSat) {
        console.log(`RBF: A replacement at ${bumpSatPerVb} sat/vB would pay ${bumpFeeSat} sats, above the maximum of ${feeMaxSat}, skipping bump`);
        return true;
    }

    console.log(`RBF: Bumping fee from ${currentSatPerVb.toFixed(1)} sat/vB to ${bumpSatPerVb} sat/vB (estimate: ${targetSatPerVb.toFixed(1)} sat/vB)`);
    const newTxid = await walletBumpFee(txid, bumpSatPerVb);

    if (newTxid) {
        satoshiRbfBumps.inc();
        console.log(`RBF: Transaction broadcast with txid: ${newTxid}`);
        await jsonPersister.updateDb((db) => {
            if (db.pending?.txids) {
                db.pending.txids.push(newTxid);
            }
            // RBF just superseded `txid`. Re-point the registered anchor at the live txid so
            // registered[] stays ground truth and doesn't retain orphaned RBF-dropped txids.
            const registeredEntry = db.registered?.find((r) => r.txid === txid);
            if (registeredEntry) {
                registeredEntry.txid = newTxid;
            }
        });
    }

    return true;
}

function readFunding() {
    return readWalletFunding(walletGetBalance, ({ balance }) => balance < config.feeMax, {
        insufficientFunds: satoshiWalletInsufficientFunds,
        unreachable: satoshiWalletUnreachable,
    });
}

async function checkExportInterval(): Promise<boolean> {
    const db = await loadDb();

    if (!db.lastExport) {
        await jsonPersister.updateDb((data) => {
            if (!data.lastExport) {
                data.lastExport = new Date().toISOString();
            }
        });
        return true;
    }

    const lastExport = new Date(db.lastExport).getTime();
    const now = Date.now();
    const elapsedMinutes = (now - lastExport) / (60 * 1000);

    return (elapsedMinutes < config.exportInterval);
}

async function anchorBatch(): Promise<void> {

    if (await checkExportInterval()) {
        return;
    }

    if (await replaceByFee()) {
        return;
    }

    const end = satoshiAnchorBatchDuration.startTimer();

    try {
        try {
            const { wallet: { balance }, belowFloor } = await readFunding();

            if (belowFloor) {
                const address = await walletGetAddress();
                console.log(`Wallet has insufficient funds (${balance}). Send ${config.chain} to ${address}`);
                return;
            }
        }
        catch {
            console.log(`${config.chain} wallet service not accessible`);
            return;
        }

        const operations = await gatekeeper.getQueue(REGISTRY);

        if (operations.length > 0) {
            console.log(JSON.stringify(operations, null, 4));

            // Save each operation to IPFS and collect CIDs (canonicalize for deterministic CIDs)
            const cids = await Promise.all(operations.map(op => {
                const canonical = JSON.parse(cipher.canonicalizeJSON(op));
                return gatekeeper.addJSON(canonical);
            }));
            // A batch that has been created is authoritative until it anchors. It
            // certifies one specific op-set, so re-cutting it whenever the queue
            // moves would publish an asset nothing ever anchors or clears --
            // operations queued during an outage go into the next batch instead.
            const db = await loadDb();
            const plan = planAnchor(db.pendingBatch, operations, cids);
            const covered = plan.covered;

            // Anchored on an earlier cycle, but its operations were not cleared.
            // The transaction is on the network already, so this retries only the
            // clear -- re-broadcasting would anchor the same batch twice.
            if (plan.action === 'clear') {
                console.log(`Batch ${plan.did} is anchored; retrying the queue clear`);

                if (covered.length === 0 || await gatekeeper.clearQueue(REGISTRY, covered)) {
                    await jsonPersister.updateDb((data) => {
                        delete data.pendingBatch;
                    });
                }

                return;
            }

            if (plan.discarded) {
                console.warn(`Discarding batch ${plan.discarded}: none of its operations remain queued`);
            }

            let did: string;

            if (plan.action === 'reuse') {
                did = plan.did;
                console.log(`Reusing batch ${did} from the previous attempt (${covered.length} operation(s))`);
            } else {
                const batch = { version: 1, ops: plan.opids };
                did = await keymaster.createAsset({ batch }, { registry: await batchDidRegistry(), controller: config.nodeID });
                const created = did;
                await jsonPersister.updateDb((data) => {
                    data.pendingBatch = { did: created, opids: plan.opids };
                });
            }

            const anchoredOpids = plan.opids;

            // Read before broadcasting. Anything fallible between the broadcast
            // and the record risks losing a transaction already paid for, which
            // is what has the next cycle anchor the same batch again.
            const blockCount = await getChainBlockCount();

            let txid: string | undefined;

            try {
                txid = await createOpReturnTxn(did);
            } catch (error: any) {
                // The wallet service answers 500 when it cannot sign or broadcast,
                // so a failure arrives as a thrown request error rather than an
                // absent txid. Both paths have to be counted.
                satoshiAnchorFailures.inc();
                console.warn(`Anchor attempt failed for batch ${did}: ${error.message}. Retrying it unchanged.`);
                return;
            }

            if (!txid) {
                satoshiAnchorFailures.inc();
                console.warn(`Anchor attempt for batch ${did} produced no transaction. Retrying it unchanged.`);
            }

            if (txid) {
                // Recorded before the queue is touched. The transaction is already
                // on the network and its fee already spent, so losing it here would
                // have the next cycle broadcast a second one for the same batch.
                await jsonPersister.updateDb(async (db) => {
                    (db.registered ??= []).push({
                        did,
                        txid: txid!
                    });
                    db.pending = {
                        txids: [txid!],
                        blockCount
                    };
                    db.lastExport = new Date().toISOString();
                    // Kept until the clear succeeds, stamped so a retry knows the
                    // transaction has already been sent.
                    db.pendingBatch = { did: did!, opids: anchoredOpids, txid: txid! };
                });

                satoshiBatchesAnchored.inc();

                const ok = await gatekeeper.clearQueue(REGISTRY, covered);

                if (ok) {
                    await jsonPersister.updateDb((data) => {
                        delete data.pendingBatch;
                    });
                } else {
                    console.warn(`Anchored batch ${did} but could not clear ${covered.length} operation(s) from the ${REGISTRY} queue`);
                }
            }
        }
        else {
            console.log(`empty ${REGISTRY} queue`);
        }
    } finally {
        end();
    }
}

async function importLoop(): Promise<void> {
    if (importRunning) {
        setTimeout(importLoop, config.importInterval * 60 * 1000);
        console.log(`import loop busy, waiting ${config.importInterval} minute(s)...`);
        return;
    }

    importRunning = true;

    try {
        await scanBlocks();
        await importBatches();
        await retryFailedImports();
    } catch (error: any) {
        console.error(`Error in importLoop: ${formatError(error?.error ?? error)}`);
    } finally {
        importRunning = false;
        console.log(`import loop waiting ${config.importInterval} minute(s)...`);
        setTimeout(importLoop, config.importInterval * 60 * 1000);
    }
}

async function exportLoop(): Promise<void> {
    if (exportRunning) {
        setTimeout(exportLoop, config.exportInterval * 60 * 1000);
        console.log(`Export loop busy, waiting ${config.exportInterval} minute(s)...`);
        return;
    }

    exportRunning = true;

    try {
        await anchorBatch();
    } catch (error) {
        console.error(`Error in exportLoop: ${error}`);
    } finally {
        exportRunning = false;
        console.log(`export loop waiting ${config.exportInterval} minute(s)...`);
        setTimeout(exportLoop, config.exportInterval * 60 * 1000);
    }
}

async function waitForChain() {
    let isReady = false;

    console.log(`Connecting to ${config.chain} node on ${rpcDescription()}`);

    while (!isReady) {
        try {
            const blockchainInfo = await btcClient.getBlockchainInfo();
            console.log("Blockchain Info:", JSON.stringify(blockchainInfo, null, 4));
            const info = blockchainInfo as BlockchainInfo;
            primaryPruneHeight = info.pruned && typeof info.pruneheight === 'number' ? info.pruneheight : undefined;
            if (primaryPruneHeight !== undefined && config.startBlock <= primaryPruneHeight && !fallbackBtcClient) {
                console.warn(`${config.chain} primary RPC is pruned at height ${primaryPruneHeight}, but start block is ${config.startBlock} and ARCHON_SAT_FALLBACK_RPC_URL is unset. Missing historical blocks will not be recoverable from this node.`);
            }
            isReady = true;
        } catch (error) {
            console.log(`Waiting for ${config.chain} node...`);
        }

        if (!isReady) {
            await new Promise(resolve => setTimeout(resolve, 2000));
        }
    }

    if (READ_ONLY) {
        return true;
    }

    // Verify wallet service is accessible
    if (!config.walletURL) {
        console.error('ARCHON_WALLET_URL is required for export mode');
        return false;
    }

    console.log(`Connecting to wallet service at ${config.walletURL}`);
    const { balance, address } = await waitForWallet(
        walletGetBalance,
        walletGetAddress,
        () => console.log(`Waiting for wallet service...`),
        ms => new Promise(resolve => setTimeout(resolve, ms)),
    );

    console.log(`Wallet balance: ${balance}, funding address: ${address}`);

    // Metrics are served after this returns, so without a reading here a restart
    // would report the wallet as funded until the first export pass. Skipped while
    // an anchor is unconfirmed: its change is not yet in the confirmed balance, and
    // the export pass does not read the balance again until it confirms. One saved
    // as pending may have confirmed while the mediator was down, so that is checked.
    try {
        const db = await loadDb();

        if (!db.pending?.txids || !(await checkPendingTransactions(db.pending.txids))) {
            await readFunding();
        }
    } catch {
        console.log(`${config.chain} wallet funding could not be read at startup`);
    }

    return true;
}

async function addBlock(height: number, hash: string, time: number): Promise<void> {
    await gatekeeper.addBlock(REGISTRY, { hash, height, time });
}

function formatSyncProgress(height: number, blockCount: number): string {
    const totalBlocks = Math.max(1, blockCount - config.startBlock + 1);
    const completedBlocks = Math.min(totalBlocks, Math.max(0, height - config.startBlock + 1));

    return (100 * completedBlocks / totalBlocks).toFixed(2);
}

async function syncBlocks(): Promise<void> {
    try {
        const blockCount = await getChainBlockCount();
        const latest = await gatekeeper.getBlock(REGISTRY);

        console.log(`current block height: ${blockCount}`);

        if (config.startBlock > blockCount) {
            console.log(`Skipping ${REGISTRY} sync because start block ${config.startBlock} is ahead of current chain height ${blockCount}`);
            return;
        }

        const startBlock = latest
            ? await gatekeeper.getBlock(REGISTRY, config.startBlock)
            : null;

        let startHeight = config.startBlock;

        if (!latest) {
            console.log(`No ${REGISTRY} blocks found in gatekeeper; syncing from configured start block ${config.startBlock}`);
        } else if (!startBlock) {
            console.log(`Gatekeeper ${REGISTRY} is missing configured start block ${config.startBlock}; resyncing from configured start block`);
        } else {
            startHeight = Math.max(latest.height + 1, config.startBlock);
        }

        if (startHeight > blockCount) {
            console.log(`Gatekeeper ${REGISTRY} blocks are already synced through height ${latest!.height}`);
            return;
        }

        for (let height = startHeight; height <= blockCount; height++) {
            const blockHash = await getChainBlockHash(height);
            const header = await getChainBlockHeader(blockHash);
            console.log(`${height}/${blockCount} blocks (${formatSyncProgress(height, blockCount)}%)`);
            await addBlock(height, blockHash, header.time!);
        }
    } catch (error) {
        console.error(`Error syncing blocks:`, error);
    }
}

async function main() {
    console.log(`Starting Satoshi mediator v${serviceVersion} (${serviceCommit})`);
    redactConsole([config.rpcUrl, config.fallbackRpcUrl]);

    if (!READ_ONLY && !config.nodeID) {
        console.log('satoshi-mediator must have a ARCHON_NODE_ID configured');
        return;
    }

    jsonPersister = await openPersister();

    await dedupeDiscovered();

    if (config.reimport) {
        const db = await loadDb();
        for (const item of db.discovered) {
            delete item.imported;
            delete item.processed;
            delete item.error;
        }
        await jsonPersister.saveDb(db);
    }

    const ok = await waitForChain();

    if (!ok) {
        return;
    }

    await gatekeeper.connect({
        url: config.gatekeeperURL,
        apiKey: config.adminApiKey,
        waitUntilReady: true,
        intervalSeconds: 5,
        chatty: true,
    });

    await keymaster.connect({
        url: config.keymasterURL,
        apiKey: config.adminApiKey,
        waitUntilReady: true,
        intervalSeconds: 5,
        chatty: true,
    });

    startMetricsServer();

    await syncBlocks();

    if (config.importInterval > 0) {
        console.log(`Importing operations every ${config.importInterval} minute(s)`);
        setTimeout(importLoop, config.importInterval * 60 * 1000);
    }

    if (!READ_ONLY) {
        console.log(`Exporting operations every ${config.exportInterval} minute(s)`);
        console.log(`Wallet service: ${config.walletURL}`);
        setTimeout(exportLoop, config.exportInterval * 60 * 1000);
    }
}

export {
    configure,
    main,
    isUnavailableBlockError,
    getChainBlockHex,
    parseRawBlockTransactions,
    loadDb,
    updateGauges,
    resolveScanStart,
    dedupeDiscovered,
    fetchBlock,
    scanBlocks,
    importBatch,
    importBatches,
    retryFailedImports,
    checkPendingTransactions,
    getHybridFeeRateSatPerVb,
    replaceByFee,
    anchorBatch,
    importLoop,
    exportLoop,
    waitForChain,
    syncBlocks,
};
