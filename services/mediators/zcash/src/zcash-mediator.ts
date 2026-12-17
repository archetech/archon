import { adminRequest } from '@didcid/mediator-kit/admin-requests';
import { rescanStart } from '@didcid/mediator-kit/rewind';
import type { ChainBatchMetadata } from '@didcid/clients/gatekeeper-types';
import type ZecRpcClient from './rpc.js';
import type { Block, BlockVerbose, BlockHeader } from 'bitcoin-core';
import type CipherNode from '@didcid/cipher/node';
import type GatekeeperClient from '@didcid/clients/gatekeeper';
import type KeymasterClient from '@didcid/clients/keymaster';
import type { AppConfig } from './config.js';
import { planAnchor } from '@didcid/mediator-kit/batch';
import { isValidDID } from '@didcid/ipfs/utils';
import { MediatorDb, MediatorDbInterface, DiscoveredItem, BlockVerbosity } from './types.js';
import express from 'express';
import { readFileSync } from 'fs';
import promClient from 'prom-client';
import type { AxiosStatic } from 'axios';
import { planScanStart, type ChainReader } from '@didcid/mediator-kit/reorg';
import { waitForWallet } from '@didcid/mediator-kit/wallet-wait';
import { readWalletFunding } from '@didcid/mediator-kit/wallet-funding';

// The mediator's dependencies, set by configure() before main() runs. The
// entry point (index.ts) builds the real ones; tests pass their own.
export interface ZcashDeps {
    config: AppConfig;
    zecClient: Pick<ZecRpcClient, 'getBlock' | 'getBlockHeader' | 'getBlockHash' | 'getBlockCount' | 'getNetworkInfo' | 'getBlockchainInfo'>;
    cipher: CipherNode;
    gatekeeper: GatekeeperClient;
    keymaster: KeymasterClient;
    axios: Pick<AxiosStatic, 'get' | 'post'>;
    openPersister: () => Promise<MediatorDbInterface>;
    // The database to use before main() opens one with openPersister.
    persister?: MediatorDbInterface;
}

let config: AppConfig;
let REGISTRY: AppConfig['chain'];
let READ_ONLY: boolean;
const ARCHON_ADMIN_HEADER = 'X-Archon-Admin-Key';

let cipher: CipherNode;
let gatekeeper: GatekeeperClient;
let keymaster: KeymasterClient;
let axios: ZcashDeps['axios'];
let openPersister: ZcashDeps['openPersister'];

let zecClient: ZcashDeps['zecClient'];

function configure(deps: ZcashDeps): void {
    config = deps.config;
    REGISTRY = config.chain;
    READ_ONLY = config.exportInterval === 0;
    zecClient = deps.zecClient;
    cipher = deps.cipher;
    gatekeeper = deps.gatekeeper;
    keymaster = deps.keymaster;
    axios = deps.axios;
    openPersister = deps.openPersister;
    if (deps.persister) {
        jsonPersister = deps.persister;
    }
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

function formatError(error: unknown): string {
    if (error instanceof Error) {
        return error.stack || error.message;
    }

    if (typeof error === 'string') {
        return error;
    }

    try {
        return JSON.stringify(error, (_key, value) => (
            typeof value === 'bigint' ? value.toString() : value
        ));
    } catch {
        return String(error);
    }
}

// --- Prometheus metrics setup ---
const register = promClient.register;
promClient.collectDefaultMetrics({ register });

// Gauges — updated on each /metrics scrape from db state
const zcashBlockHeight = new promClient.Gauge({
    name: 'zcash_block_height',
    help: 'Current scanned block height',
});

const zcashBlockCount = new promClient.Gauge({
    name: 'zcash_block_count',
    help: 'Total blockchain height',
});

const zcashBlocksPending = new promClient.Gauge({
    name: 'zcash_blocks_pending',
    help: 'Remaining blocks to scan',
});

const zcashBlocksScanned = new promClient.Gauge({
    name: 'zcash_blocks_scanned',
    help: 'Total blocks scanned',
});

const zcashTxnsScanned = new promClient.Gauge({
    name: 'zcash_txns_scanned',
    help: 'Total transactions scanned',
});

const zcashDidsDiscovered = new promClient.Gauge({
    name: 'zcash_dids_discovered',
    help: 'Total DIDs found on chain',
});

const zcashDidsRegistered = new promClient.Gauge({
    name: 'zcash_dids_registered',
    help: 'Total DIDs anchored to chain',
});

const zcashPendingTxs = new promClient.Gauge({
    name: 'zcash_pending_txs',
    help: 'Count of pending broadcast transactions',
});

const zcashImportLoopRunning = new promClient.Gauge({
    name: 'zcash_import_loop_running',
    help: '1 if import loop is currently executing',
});

const zcashExportLoopRunning = new promClient.Gauge({
    name: 'zcash_export_loop_running',
    help: '1 if export loop is currently executing',
});

const zcashWalletInsufficientFunds = new promClient.Gauge({
    name: 'zcash_wallet_insufficient_funds',
    help: '1 if the last balance check found the wallet below the level needed to anchor',
});

const zcashWalletUnreachable = new promClient.Gauge({
    name: 'zcash_wallet_unreachable',
    help: '1 if the last balance check could not reach the wallet service',
});

// Counters
const zcashScanErrors = new promClient.Counter({
    name: 'zcash_scan_errors_total',
    help: 'Failed chain scan attempts, including skipped checkpoint validation',
});

const zcashImportErrors = new promClient.Counter({
    name: 'zcash_import_errors_total',
    help: 'Failed import attempts',
});

const zcashReorgs = new promClient.Counter({
    name: 'zcash_reorgs_total',
    help: 'Chain reorganization events detected',
});

const zcashAnchorFailures = new promClient.Counter({
    name: 'zcash_anchor_failures_total',
    help: 'Anchor attempts that produced no transaction',
});

const zcashBatchesAnchored = new promClient.Counter({
    name: 'zcash_batches_anchored_total',
    help: 'Successful batch anchors to blockchain',
});

// Histograms
const zcashImportBatchDuration = new promClient.Histogram({
    name: 'zcash_import_batch_duration_seconds',
    help: 'Duration of importBatch operations in seconds',
    buckets: [0.1, 0.5, 1, 2, 5, 10, 30, 60],
});

const zcashAnchorBatchDuration = new promClient.Histogram({
    name: 'zcash_anchor_batch_duration_seconds',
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
    zcashBlockHeight.set(db.height);
    zcashBlockCount.set(db.blockCount);
    zcashBlocksPending.set(db.blocksPending);
    zcashBlocksScanned.set(db.blocksScanned);
    zcashTxnsScanned.set(db.txnsScanned);
    zcashDidsDiscovered.set(db.discovered.length);
    zcashDidsRegistered.set(db.registered.length);
    zcashPendingTxs.set(db.pending?.txids?.length ?? 0);
    zcashImportLoopRunning.set(importRunning ? 1 : 0);
    zcashExportLoopRunning.set(exportRunning ? 1 : 0);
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

    const block = await zecClient.getBlock(hash, BlockVerbosity.JSON) as Block;
    return Array.isArray(block.tx) ? block.tx.length : 0;
}

const chain: ChainReader = {
    header: (hash) => zecClient.getBlockHeader(hash),
    hashAt: (height) => zecClient.getBlockHash(height),
    txCount: (hash) => getBlockTxCount(hash),
};

async function resolveScanStart(blockCount: number): Promise<number | null> {
    const db = await loadDb();
    const decision = await planScanStart(db, config, chain, blockCount);

    if (!decision.scan) {
        zcashScanErrors.inc();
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
        zcashReorgs.inc();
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
    const blockHash = await zecClient.getBlockHash(height);
    const block = await zecClient.getBlock(blockHash, BlockVerbosity.JSON_TX_DATA) as BlockVerbose;
    const timestamp = new Date(block.time * 1000).toISOString();

    for (let i = 0; i < block.tx.length; i++) {
        const tx = block.tx[i];
        const txid = tx.txid;

        console.log(height, String(i).padStart(4), txid);

        for (const vout of tx.vout ?? []) {
            const asm = vout.scriptPubKey?.asm;
            if (!asm) {
                continue;
            }

            const parts = asm.split(' ');
            if (parts[0] !== 'OP_RETURN' || !parts[1]) {
                continue;
            }

            try {
                const textString = Buffer.from(parts[1], 'hex').toString('utf8');
                if (textString.startsWith('did:cid:') && isValidDID(textString)) {
                    await jsonPersister.updateDb((db) => {
                        const item = { height, index: i, time: timestamp, txid, did: textString };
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
        db.txnsScanned += block.tx.length;
        db.blockCount = blockCount;
        db.blocksPending = blockCount - height;
    });
    await addBlock(height, blockHash, block.time);
}

// Persist newly observed tips before any subsequent block read can fail.
async function observeChainTip(previousTip?: number): Promise<number> {
    const blockCount = await zecClient.getBlockCount();
    if (blockCount !== previousTip) {
        await jsonPersister.updateDb((db) => {
            db.blockCount = blockCount;
            db.blocksPending = Math.max(0, blockCount - db.height);
        });
    }
    return blockCount;
}

async function scanBlocks(): Promise<void> {
    try {
        let blockCount = await observeChainTip();
        console.log(`current block height: ${blockCount}`);

        const start = await resolveScanStart(blockCount);
        if (start === null) return;

        for (let height = start; height <= blockCount; height++) {
            console.log(`${height}/${blockCount} blocks (${formatSyncProgress(height, blockCount)}%)`);
            // Retry a failed block next pass instead of advancing past its operations.
            await fetchBlock(height, blockCount);
            blockCount = await observeChainTip(blockCount);
        }
    } catch (error) {
        zcashScanErrors.inc();
        console.error(`Error scanning blocks: ${error}`);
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
    const end = zcashImportBatchDuration.startTimer();

    try {
        update.imported = await gatekeeper.importBatchByCids(cids, metadata);
        update.processed = await gatekeeper.processEvents();

        const accounted = update.imported.queued + update.imported.processed + update.imported.rejected;
        if (accounted !== batch.ops.length) {
            update.error = `Incomplete batch: ${accounted}/${batch.ops.length} operation(s) accounted for`;
        }
    } catch (error) {
        zcashImportErrors.inc();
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
            zcashImportErrors.inc();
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
            zcashImportErrors.inc();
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
    const feeRate = await getHybridFeeRateZatPerVb();
    console.log(`Anchoring with fee rate: ${feeRate.toFixed(1)} zat/vB`);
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

async function getHybridFeeRateZatPerVb(): Promise<number> {
    let localZatPerVb = config.feeFallback;
    try {
        const networkInfo = await zecClient.getNetworkInfo();
        if (networkInfo.relayfee) {
            localZatPerVb = (networkInfo.relayfee / 1000) * 1e8;
        }
    } catch (err: any) {
        console.warn(`getnetworkinfo failed, using fallback: ${err.message}`);
    }

    let oracleZatPerVb: number | undefined;
    if (config.feeOracleUrl) {
        try {
            const response = await axios.get<{ fastestFee: number; halfHourFee: number; hourFee: number }>(
                config.feeOracleUrl,
                { timeout: 5000 }
            );
            const { fastestFee, halfHourFee, hourFee } = response.data;
            if (config.feeConf <= 1) {
                oracleZatPerVb = fastestFee;
            } else if (config.feeConf <= 3) {
                oracleZatPerVb = halfHourFee;
            } else {
                oracleZatPerVb = hourFee;
            }
            if (oracleZatPerVb !== localZatPerVb) {
                console.log(`Fee oracle: ${oracleZatPerVb} zat/vB (local estimate: ${localZatPerVb.toFixed(1)} zat/vB)`);
            }
        } catch (err: any) {
            console.warn(`Fee oracle unavailable: ${err.message}`);
        }
    }

    return Math.max(localZatPerVb, oracleZatPerVb ?? 0);
}


async function replaceByFee(): Promise<boolean> {
    const db = await loadDb();

    if (!db.pending?.txids || !(await checkPendingTransactions(db.pending.txids))) {
        return false;
    }

    if (!config.rbfEnabled) {
        return true;
    }

    console.log('Zcash transparent fee bumping is not supported; waiting for pending transaction confirmation');
    return true;
}

function readFunding() {
    return readWalletFunding(walletGetBalance, ({ balance }) => balance < config.feeMax, {
        insufficientFunds: zcashWalletInsufficientFunds,
        unreachable: zcashWalletUnreachable,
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

    const end = zcashAnchorBatchDuration.startTimer();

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

            let anchoredDid: string;

            if (plan.action === 'reuse') {
                anchoredDid = plan.did;
                console.log(`Reusing batch ${anchoredDid} from the previous attempt (${covered.length} operation(s))`);
            } else {
                const batch = { version: 1, ops: plan.opids };
                anchoredDid = await keymaster.createAsset({ batch }, { registry: await batchDidRegistry(), controller: config.nodeID });
                const created = anchoredDid;
                await jsonPersister.updateDb((data) => {
                    data.pendingBatch = { did: created, opids: plan.opids };
                });
            }

            // The batch certifies a fixed op-set. Stamping it with the current
            // queue instead would let a retry clear operations this anchor never
            // covered, dropping them without ever writing them to a chain.
            const anchoredOpids = plan.opids;

            // Read before broadcasting. Anything fallible between the broadcast and
            // the record risks losing a transaction already paid for, which is what
            // has the next cycle anchor the same batch again.
            const blockCount = await zecClient.getBlockCount();

            let txid: string | undefined;

            try {
                txid = await createOpReturnTxn(anchoredDid);
            } catch (error: any) {
                // The wallet service answers 500 when it cannot sign or broadcast,
                // so a failure arrives as a thrown request error rather than an
                // absent txid. Both paths have to be counted.
                zcashAnchorFailures.inc();
                console.warn(`Anchor attempt failed for batch ${anchoredDid}: ${error.message}. Retrying it unchanged.`);
                return;
            }

            if (!txid) {
                zcashAnchorFailures.inc();
                console.warn(`Anchor attempt for batch ${anchoredDid} produced no transaction. Retrying it unchanged.`);
            }

            if (txid) {
                // Recorded before the queue is touched. The transaction is already
                // on the network and its fee already spent, so losing it here would
                // have the next cycle broadcast a second one for the same batch.
                const anchoredTxid = txid;

                await jsonPersister.updateDb(async (data) => {
                    (data.registered ??= []).push({
                        did: anchoredDid,
                        txid: anchoredTxid
                    });
                    data.pending = {
                        txids: [anchoredTxid],
                        blockCount
                    };
                    data.lastExport = new Date().toISOString();
                    // Kept until the clear succeeds, stamped so a retry knows the
                    // transaction has already been sent.
                    data.pendingBatch = { did: anchoredDid, opids: anchoredOpids, txid: anchoredTxid };
                });

                zcashBatchesAnchored.inc();

                const ok = await gatekeeper.clearQueue(REGISTRY, covered);

                if (ok) {
                    await jsonPersister.updateDb((data) => {
                        delete data.pendingBatch;
                    });
                } else {
                    console.warn(`Anchored batch ${anchoredDid} but could not clear ${covered.length} operation(s) from the ${REGISTRY} queue`);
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

    console.log(`Connecting to ${config.chain} node on ${config.host}:${config.port}`);

    while (!isReady) {
        try {
            const blockchainInfo = await zecClient.getBlockchainInfo();
            console.log("Blockchain Info:", JSON.stringify(blockchainInfo, null, 4));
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
        const blockCount = await zecClient.getBlockCount();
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
            const blockHash = await zecClient.getBlockHash(height);
            const header = await zecClient.getBlockHeader(blockHash) as BlockHeader;
            console.log(`${height}/${blockCount} blocks (${formatSyncProgress(height, blockCount)}%)`);
            await addBlock(height, blockHash, header.time!);
        }
    } catch (error) {
        console.error(`Error syncing blocks:`, error);
    }
}

async function main() {
    console.log(`Starting Zcash mediator v${serviceVersion} (${serviceCommit})`);

    if (!READ_ONLY && !config.nodeID) {
        console.log('zcash-mediator must have a ARCHON_NODE_ID configured');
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
    walletGetBalance,
    walletGetAddress,
    walletAnchor,
    walletGetTransaction,
    batchDidRegistry,
    updateGauges,
    startMetricsServer,
    loadDb,
    getBlockTxCount,
    resolveScanStart,
    dedupeDiscovered,
    fetchBlock,
    observeChainTip,
    scanBlocks,
    importBatch,
    importBatches,
    retryFailedImports,
    checkPendingTransactions,
    getHybridFeeRateZatPerVb,
    replaceByFee,
    checkExportInterval,
    anchorBatch,
    importLoop,
    exportLoop,
    waitForChain,
    syncBlocks,
};
