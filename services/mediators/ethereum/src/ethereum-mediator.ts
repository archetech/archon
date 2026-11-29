import { rescanStart } from './rewind.js';
import type { ChainBatchMetadata } from '@didcid/clients/gatekeeper-types';
import CipherNode from '@didcid/cipher/node';
import GatekeeperClient from '@didcid/clients/gatekeeper';
import KeymasterClient from '@didcid/clients/keymaster';
import JsonFile from './db/jsonfile.js';
import JsonRedis from './db/redis.js';
import JsonMongo from './db/mongo.js';
import JsonSQLite from './db/sqlite.js';
import config from './config.js';
import { planAnchor } from './batch.js';
import { isValidDID } from '@didcid/ipfs/utils';
import { MediatorDb, MediatorDbInterface, DiscoveredItem } from './types.js';
import { waitForWallet } from './wallet-wait.js';
import { readWalletFunding } from './wallet-funding.js';
import express from 'express';
import { readFile } from 'fs/promises';
import promClient from 'prom-client';
import axios from 'axios';
import { createHash } from 'crypto';
import { Interface, JsonRpcProvider, Log, isAddress } from 'ethers';

const REGISTRY = config.chain;
const READ_ONLY = config.exportInterval === 0;
const ARCHON_ADMIN_HEADER = 'X-Archon-Admin-Key';
const CHECKPOINT_BLOCK_INTERVAL = 10;

const ARCHON_REGISTRY_ABI = [
    'event ArchonBatch(address indexed sender, bytes32 indexed batchHash, string batchDid, uint256 opCount)',
];

const registryInterface = new Interface(ARCHON_REGISTRY_ABI);
const provider = new JsonRpcProvider(config.rpcUrl, config.chainId);
const cipher = new CipherNode();
const gatekeeper = new GatekeeperClient();
const keymaster = new KeymasterClient();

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

function walletHeaders(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.adminApiKey) {
        headers[ARCHON_ADMIN_HEADER] = config.adminApiKey;
    }
    return headers;
}

async function walletGetBalance(): Promise<{ balance: number; balanceWei: string }> {
    const { data } = await axios.get(`${config.walletURL}/api/v1/wallet/balance`, { headers: walletHeaders() });
    return data;
}

async function walletGetAddress(): Promise<string> {
    const { data } = await axios.get(`${config.walletURL}/api/v1/wallet/address`, { headers: walletHeaders() });
    return data.address;
}

async function walletAnchor(batchDid: string, batchHash: string, opCount: number): Promise<string> {
    const { data } = await axios.post(
        `${config.walletURL}/api/v1/wallet/anchor`,
        { contract: config.contractAddress, batchDid, batchHash, opCount },
        { headers: walletHeaders() }
    );

    // Announced for the same reason a failure is counted: without it a
    // successful anchor and a cycle that did nothing look identical in the log.
    console.log(`Transaction broadcast with txid: ${data.txid}`);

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

async function walletBumpFee(txid: string): Promise<{ txid?: string; confirmations?: number }> {
    const { data } = await axios.post(
        `${config.walletURL}/api/v1/wallet/bump-fee`,
        { txid },
        { headers: walletHeaders() }
    );
    return data;
}

async function batchDidRegistry(): Promise<string> {
    const registries = await gatekeeper.listRegistries();
    return registries.includes('pin') ? 'pin' : 'hyperswarm';
}

const register = promClient.register;
promClient.collectDefaultMetrics({ register });

const ethereumBlockHeight = new promClient.Gauge({
    name: 'ethereum_block_height',
    help: 'Persisted scan cursor block height',
});

const ethereumBlockCount = new promClient.Gauge({
    name: 'ethereum_block_count',
    help: 'Persisted scan ceiling block height: the head less the confirmation depth',
});

const ethereumBlocksPending = new promClient.Gauge({
    name: 'ethereum_blocks_pending',
    help: 'Persisted blocks remaining to scan below the ceiling',
});

const ethereumBlocksScanned = new promClient.Gauge({
    name: 'ethereum_blocks_scanned',
    help: 'Total blocks scanned',
});

const ethereumTxnsScanned = new promClient.Gauge({
    name: 'ethereum_txns_scanned',
    help: 'Total Archon logs scanned',
});

const ethereumDidsDiscovered = new promClient.Gauge({
    name: 'ethereum_dids_discovered',
    help: 'Total DIDs found on chain',
});

const ethereumDidsRegistered = new promClient.Gauge({
    name: 'ethereum_dids_registered',
    help: 'Total DIDs anchored to chain',
});

const ethereumPendingTxs = new promClient.Gauge({
    name: 'ethereum_pending_txs',
    help: 'Count of pending broadcast transactions',
});

const ethereumImportLoopRunning = new promClient.Gauge({
    name: 'ethereum_import_loop_running',
    help: '1 if import loop is currently executing',
});

const ethereumExportLoopRunning = new promClient.Gauge({
    name: 'ethereum_export_loop_running',
    help: '1 if export loop is currently executing',
});

const ethereumWalletInsufficientFunds = new promClient.Gauge({
    name: 'ethereum_wallet_insufficient_funds',
    help: '1 if the last balance check found the wallet below the level needed to anchor',
});

const ethereumWalletUnreachable = new promClient.Gauge({
    name: 'ethereum_wallet_unreachable',
    help: '1 if the last balance check could not reach the wallet service',
});

const ethereumImportErrors = new promClient.Counter({
    name: 'ethereum_import_errors_total',
    help: 'Failed import attempts',
});

const ethereumReorgs = new promClient.Counter({
    name: 'ethereum_reorgs_total',
    help: 'Chain reorganization events detected',
});

const ethereumAnchorFailures = new promClient.Counter({
    name: 'ethereum_anchor_failures_total',
    help: 'Anchor attempts that produced no transaction',
});

const ethereumBatchesAnchored = new promClient.Counter({
    name: 'ethereum_batches_anchored_total',
    help: 'Successful batch anchors to blockchain',
});

const ethereumImportBatchDuration = new promClient.Histogram({
    name: 'ethereum_import_batch_duration_seconds',
    help: 'Duration of importBatch operations in seconds',
    buckets: [0.1, 0.5, 1, 2, 5, 10, 30, 60],
});

const ethereumAnchorBatchDuration = new promClient.Histogram({
    name: 'ethereum_anchor_batch_duration_seconds',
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

readFile(new URL('../package.json', import.meta.url), 'utf-8').then(data => {
    const pkg = JSON.parse(data);
    serviceVersion = pkg.version;
    serviceVersionInfo.set({ version: serviceVersion, commit: serviceCommit }, 1);
}).catch(() => {
    serviceVersionInfo.set({ version: 'unknown', commit: serviceCommit }, 1);
});

async function updateGauges(): Promise<void> {
    const db = await loadDb();
    ethereumBlockHeight.set(db.height);
    ethereumBlockCount.set(db.blockCount);
    ethereumBlocksPending.set(db.blocksPending);
    ethereumBlocksScanned.set(db.blocksScanned);
    ethereumTxnsScanned.set(db.txnsScanned);
    ethereumDidsDiscovered.set(db.discovered.length);
    ethereumDidsRegistered.set(db.registered.length);
    ethereumPendingTxs.set(db.pending?.txids?.length ?? 0);
    ethereumImportLoopRunning.set(importRunning ? 1 : 0);
    ethereumExportLoopRunning.set(exportRunning ? 1 : 0);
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
        time: '',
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

function discoveredKey(item: Pick<DiscoveredItem, 'height' | 'index' | 'txid' | 'did'>): string {
    return `${item.height}:${item.index}:${item.txid}:${item.did}`;
}

function sameItem(a: DiscoveredItem, b: DiscoveredItem): boolean {
    return a.height === b.height && a.index === b.index && a.txid === b.txid && a.did === b.did;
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

        const byKey = new Map<string, DiscoveredItem>();
        const keys: string[] = [];

        for (const item of db.discovered) {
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

function batchHashForDid(batchDid: string): string {
    return `0x${createHash('sha256').update(batchDid).digest('hex')}`;
}

function formatSyncProgress(height: number, blockCount: number): string {
    const totalBlocks = Math.max(1, blockCount - config.startBlock + 1);
    const completedBlocks = Math.min(totalBlocks, Math.max(0, height - config.startBlock + 1));

    return (100 * completedBlocks / totalBlocks).toFixed(2);
}

async function addBlock(height: number, hash: string, time: number): Promise<void> {
    await gatekeeper.addBlock(REGISTRY, { hash, height, time });
}

function shouldRecordBlockCheckpoint(height: number): boolean {
    return height === config.startBlock || height % CHECKPOINT_BLOCK_INTERVAL === 0;
}

// The highest block an anchor is imported from: the head less the confirmation
// depth. A block that deep is not final, so the scan recovers from a reorg.
async function getImportCeiling(): Promise<number> {
    const head = await provider.getBlockNumber();
    if (!Number.isSafeInteger(head) || head < 0) {
        throw new Error('Ethereum block height unavailable');
    }
    return Math.max(0, head - config.confirmations);
}

async function resolveScanStart(blockCount: number): Promise<number> {
    let db = await loadDb();

    if (db.hash) {
        const block = await provider.getBlock(db.height);
        if (!block?.hash) throw new Error(`Stored checkpoint unavailable: ${db.height}`);
        if (block.hash !== db.hash) {
            // The block the scan stopped at is no longer on the chain: rewind to
            // a checkpoint that still is, and have the Gatekeeper withdraw what
            // was imported above it.
            ethereumReorgs.inc();
            console.log(`Reorg detected at height ${db.height}`);
            const from = await rescanStart(db.height, config.startBlock,
                height => gatekeeper.getBlock(REGISTRY, height), async height => {
                    const block = await provider.getBlock(height);
                    if (!block?.hash) throw new Error(`Canonical block unavailable: ${height}`);
                    return block.hash;
                });
            const rewindHeight = from - 1;
            const rewindBlock = rewindHeight >= config.startBlock
                ? await gatekeeper.getBlock(REGISTRY, rewindHeight) : null;
            if (rewindHeight >= config.startBlock && !rewindBlock) throw new Error('Rewind checkpoint unavailable');
            if (!await gatekeeper.rewindRegistry(REGISTRY, from)) throw new Error('Gatekeeper rewind failed');
            await jsonPersister.updateDb(data => {
                data.discovered = data.discovered.filter(item => item.height < from);
                data.height = rewindHeight;
                data.hash = rewindBlock?.hash || '';
                data.time = rewindBlock ? new Date(rewindBlock.time * 1000).toISOString() : '';
                data.blocksScanned = Math.max(0, rewindHeight - config.startBlock + 1);
            });
            db = await loadDb();
        }
    }

    // The ceiling seen is kept before any block is read, so that a scan that
    // then fails still reports how far behind it is; it is not written again
    // while it is unchanged.
    const blocksPending = Math.max(0, blockCount - Math.max(db.height, config.startBlock - 1));
    if (db.blockCount !== blockCount || db.blocksPending !== blocksPending) {
        await jsonPersister.updateDb(data => {
            data.blockCount = blockCount;
            data.blocksPending = blocksPending;
        });
    }
    return db.hash || db.height ? Math.max(config.startBlock, db.height + 1) : config.startBlock;
}

function parseArchonLog(log: Log, timestamp: string): DiscoveredItem | undefined {
    const parsed = registryInterface.parseLog(log);
    if (!parsed || parsed.name !== 'ArchonBatch') {
        return undefined;
    }

    const batchDid = String(parsed.args.batchDid);
    if (!batchDid.startsWith('did:cid:') || !isValidDID(batchDid)) {
        return undefined;
    }

    return {
        height: log.blockNumber,
        index: log.index,
        time: timestamp,
        txid: log.transactionHash,
        blockHash: log.blockHash,
        batchHash: String(parsed.args.batchHash),
        did: batchDid,
        sender: String(parsed.args.sender),
        opCount: Number(parsed.args.opCount),
    };
}

async function scanBlocks(): Promise<void> {
    const blockCount = await getImportCeiling();

    console.log(`scan ceiling: ${blockCount}`);

    let start = await resolveScanStart(blockCount);

    if (config.startBlock > blockCount) {
        console.log(`Skipping ${REGISTRY} scan because start block ${config.startBlock} is ahead of the scan ceiling ${blockCount}`);
        return;
    }

    // The hash of the block the scan last stopped at, which the first block of
    // each range has to follow.
    const cursor = await loadDb();
    let cursorHash = cursor.hash && cursor.height === start - 1 ? cursor.hash : '';

    while (start <= blockCount) {
        const end = Math.min(blockCount, start + config.logChunkSize - 1);
        console.log(`${start}-${end}/${blockCount} blocks (${formatSyncProgress(end, blockCount)}%)`);

        const blockCache = new Map<number, { hash: string; parentHash: string; timestamp: number }>();
        const getCachedBlock = async (height: number): Promise<{ hash: string; parentHash: string; timestamp: number }> => {
            const cached = blockCache.get(height);
            if (cached) {
                return cached;
            }
            const block = await provider.getBlock(height);
            if (!block?.hash) throw new Error(`Block unavailable: ${height}`);
            const value = { hash: block.hash, parentHash: block.parentHash, timestamp: block.timestamp };
            blockCache.set(height, value);
            return value;
        };

        // The range's last block is read before its logs and again after them.
        // A reorg anywhere in the range changes that block, so one that happens
        // while the range is read is seen whatever the logs say.
        const lastBlock = await getCachedBlock(end);

        // The range has to follow the block the scan last stopped at. Where
        // that block was replaced since it was checked, what was found below
        // it is of another fork: the range is left, and the next cycle sees
        // the changed cursor and recovers.
        if (cursorHash && (await getCachedBlock(start)).parentHash !== cursorHash) {
            throw new Error(`Block ${start - 1} changed after it was scanned`);
        }

        const logs = await provider.getLogs({
            address: config.contractAddress,
            fromBlock: start,
            toBlock: end,
            topics: [registryInterface.getEvent('ArchonBatch')!.topicHash],
        });

        // Nothing of a range is written until all of it has been read and
        // checked, so that a range that fails leaves nothing of itself behind.
        const found: DiscoveredItem[] = [];
        const eventBlockNumbers = new Set<number>();

        for (const log of logs) {
            const block = await getCachedBlock(log.blockNumber);
            // A reorg between the two reads would pair one fork's logs with the
            // other's block.
            if (log.blockHash !== block.hash) {
                throw new Error(`Block ${log.blockNumber} changed while it was scanned`);
            }
            eventBlockNumbers.add(log.blockNumber);
            const item = parseArchonLog(log, new Date(block.timestamp * 1000).toISOString());
            if (item) {
                found.push(item);
            }
        }

        const checkpoints: { height: number; hash: string; timestamp: number }[] = [];

        for (let height = start; height <= end; height++) {
            if (shouldRecordBlockCheckpoint(height) || eventBlockNumbers.has(height)) {
                checkpoints.push({ height, ...await getCachedBlock(height) });
            }
        }

        if ((await provider.getBlock(end))?.hash !== lastBlock.hash) {
            throw new Error(`Block ${end} changed while its range was scanned`);
        }

        for (const { height, hash, timestamp } of checkpoints) {
            await addBlock(height, hash, timestamp);
        }

        // What was found is saved with the cursor that says it was looked for.
        await jsonPersister.updateDb((db) => {
            for (const item of found) {
                const itemKey = discoveredKey(item);
                if (!db.discovered.some(discovered => discoveredKey(discovered) === itemKey)) {
                    db.discovered.push(item);
                }
            }
            db.height = end;
            db.hash = lastBlock.hash;
            db.time = new Date(lastBlock.timestamp * 1000).toISOString();
            db.blocksScanned = end - config.startBlock + 1;
            db.txnsScanned += logs.length;
            db.blockCount = blockCount;
            db.blocksPending = blockCount - end;
        });
        cursorHash = lastBlock.hash;

        start = end + 1;
    }
}

async function importBatch(item: DiscoveredItem, retry = false) {
    if (item.error && !retry) {
        return;
    }

    if (isFullyProcessed(item) && !retry) {
        return;
    }

    if (item.height > await getImportCeiling()) return;

    const genesis = await gatekeeper.getGenesis(item.did);
    const batch = (genesis.didDocumentData as { batch?: { version: number; ops: string[] } } | undefined)?.batch;

    if (!batch || batch.version !== 1 || !Array.isArray(batch.ops) || batch.ops.length === 0) {
        return;
    }

    const expectedHash = batchHashForDid(item.did);
    if (item.batchHash.toLowerCase() !== expectedHash.toLowerCase()) {
        const update: DiscoveredItem = { ...item, error: `Batch hash mismatch: expected ${expectedHash}` };
        ethereumImportErrors.inc();
        return update;
    }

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

    const update: DiscoveredItem = { ...item };
    delete update.error;
    delete update.processed;
    const end = ethereumImportBatchDuration.startTimer();

    try {
        update.imported = await gatekeeper.importBatchByCids(batch.ops, metadata);
        update.processed = await gatekeeper.processEvents();

        const accounted = update.imported.queued + update.imported.processed + update.imported.rejected;
        if (accounted !== batch.ops.length) {
            update.error = `Incomplete batch: ${accounted}/${batch.ops.length} operation(s) accounted for`;
        }
    } catch (error) {
        ethereumImportErrors.inc();
        update.error = JSON.stringify(error);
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
            ethereumImportErrors.inc();
            const importError = formatError(error?.error ?? error);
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
            ethereumImportErrors.inc();
            const importError = formatError(error?.error ?? error);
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

async function checkPendingTransactions(pending: NonNullable<MediatorDb['pending']>): Promise<boolean> {
    const txids = pending.txids ?? [];

    for (const txid of txids) {
        const tx = await walletGetTransaction(txid);
        if (tx && tx.confirmations > 0) {
            await jsonPersister.updateDb((db) => { db.pending = undefined; });
            return false;
        }
    }

    const currentBlock = await provider.getBlockNumber();
    const elapsedBlocks = Math.max(0, currentBlock - pending.blockCount);

    if (config.pendingTxTimeoutBlocks > 0 && elapsedBlocks >= config.pendingTxTimeoutBlocks) {
        const lastTxid = txids.at(-1);

        if (lastTxid) {
            try {
                const replacement = await walletBumpFee(lastTxid);
                if ((replacement.confirmations ?? 0) > 0) {
                    await jsonPersister.updateDb((db) => { db.pending = undefined; });
                    return false;
                }
                if (replacement.txid) {
                    await jsonPersister.updateDb((db) => {
                        if (db.pending) {
                            db.pending.txids = [...(db.pending.txids ?? []), replacement.txid!];
                            db.pending.blockCount = currentBlock;
                        }
                    });
                    console.log(`Bumped pending ${REGISTRY} anchor tx ${lastTxid}: ${replacement.txid}`);
                    return true;
                }
            } catch (error) {
                console.log(`Unable to bump pending ${REGISTRY} anchor tx ${lastTxid}: ${formatError(error)}`);
            }
        }

        if (pending.batchDid && pending.batchHash) {
            try {
                const txid = await walletAnchor(pending.batchDid, pending.batchHash, pending.opCount ?? 0);
                await jsonPersister.updateDb((db) => {
                    if (db.pending) {
                        db.pending.txids = [...(db.pending.txids ?? []), txid];
                        db.pending.blockCount = currentBlock;
                    }
                });
                console.log(`Re-anchored stale ${REGISTRY} batch ${pending.batchDid}: ${txid}`);
            } catch (error) {
                console.log(`Unable to re-anchor stale ${REGISTRY} batch ${pending.batchDid}: ${formatError(error)}`);
            }
            return true;
        }

        await jsonPersister.updateDb((db) => { db.pending = undefined; });
        console.log(`Cleared stale ${REGISTRY} pending anchor after ${elapsedBlocks} block(s)`);
        return false;
    }

    if (txids.length) {
        console.log(`pending txid ${txids.at(-1)} (${elapsedBlocks}/${config.pendingTxTimeoutBlocks} blocks)`);
    }

    return txids.length > 0;
}

function readFunding() {
    return readWalletFunding(walletGetBalance, ({ balanceWei }) => BigInt(balanceWei) < config.minGasBalanceWei, {
        insufficientFunds: ethereumWalletInsufficientFunds,
        unreachable: ethereumWalletUnreachable,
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

    const end = ethereumAnchorBatchDuration.startTimer();

    try {
        try {
            const { wallet: { balance }, belowFloor } = await readFunding();
            if (belowFloor) {
                const address = await walletGetAddress();
                console.log(`Wallet has ${balance} ETH, below gas floor ${config.minGasBalanceWei} wei. Send ${config.chain} gas funds to ${address}`);
                return;
            }
        } catch {
            console.log(`${config.chain} wallet service not accessible`);
            return;
        }

        const db = await loadDb();
        if (db.pending?.txids && await checkPendingTransactions(db.pending)) {
            return;
        }

        const operations = await gatekeeper.getQueue(REGISTRY);

        if (operations.length > 0) {
            console.log(JSON.stringify(operations, null, 4));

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
                const batch = { version: 1, ops: cids };
                anchoredDid = await keymaster.createAsset({ batch }, { registry: await batchDidRegistry(), controller: config.nodeID });
                const created = anchoredDid;
                await jsonPersister.updateDb((data) => {
                    data.pendingBatch = { did: created, opids: cids };
                });
            }

            const batchHash = batchHashForDid(anchoredDid);

            // The batch encodes a fixed op-set, and the count goes on chain with
            // it. Reusing a batch while the queue has moved must not describe it
            // by the queue's current size.
            const anchoredOpids = plan.opids;

            // Read before broadcasting. Anything fallible between the broadcast and
            // the record risks losing a transaction already paid for, which is what
            // has the next cycle anchor the same batch again.
            const blockCount = await provider.getBlockNumber();

            let txid: string | undefined;

            try {
                txid = await walletAnchor(anchoredDid, batchHash, anchoredOpids.length);
            } catch (error: any) {
                // The wallet service answers 500 when it cannot sign or broadcast,
                // so a failure arrives as a thrown request error rather than an
                // absent txid. Both paths have to be counted.
                ethereumAnchorFailures.inc();
                console.warn(`Anchor attempt failed for batch ${anchoredDid}: ${error.message}. Retrying it unchanged.`);
                return;
            }

            if (!txid) {
                ethereumAnchorFailures.inc();
                console.warn(`Anchor attempt for batch ${anchoredDid} produced no transaction. Retrying it unchanged.`);
            }

            if (txid) {
                // Recorded before the queue is touched. The transaction is already
                // on the network and its fee already spent, so losing it here would
                // have the next cycle broadcast a second one for the same batch.
                const anchoredTxid = txid;

                await jsonPersister.updateDb((data) => {
                    (data.registered ??= []).push({ did: anchoredDid, txid: anchoredTxid, batchHash });
                    data.pending = { txids: [anchoredTxid], blockCount, batchDid: anchoredDid, batchHash, opCount: anchoredOpids.length };
                    data.lastExport = new Date().toISOString();
                    // Kept until the clear succeeds, stamped so a retry knows the
                    // transaction has already been sent.
                    data.pendingBatch = { did: anchoredDid, opids: anchoredOpids, txid: anchoredTxid };
                });

                ethereumBatchesAnchored.inc();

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
    let stage = 'scanBlocks';

    try {
        await scanBlocks();
        stage = 'importBatches';
        await importBatches();
        stage = 'retryFailedImports';
        await retryFailedImports();
    } catch (error: any) {
        console.error(`Error in importLoop during ${stage}: ${formatError(error?.error ?? error)}`);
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
        console.error(`Error in exportLoop: ${formatError(error)}`);
    } finally {
        exportRunning = false;
        console.log(`export loop waiting ${config.exportInterval} minute(s)...`);
        setTimeout(exportLoop, config.exportInterval * 60 * 1000);
    }
}

async function waitForChain() {
    let isReady = false;

    if (!isAddress(config.contractAddress)) {
        console.error('ARCHON_ETH_CONTRACT must be configured with the canonical Archon registry contract address');
        return false;
    }

    console.log(`Connecting to ${config.chain} JSON-RPC at ${config.rpcUrl}`);

    while (!isReady) {
        try {
            const network = await provider.getNetwork();
            if (Number(network.chainId) !== config.chainId) {
                throw new Error(`RPC chain ID ${network.chainId} does not match configured chain ID ${config.chainId}`);
            }
            console.log(`Connected to chain ID ${network.chainId}`);
            isReady = true;
        } catch (error: any) {
            console.log(`Waiting for ${config.chain} node: ${error.message}`);
        }

        if (!isReady) {
            await new Promise(resolve => setTimeout(resolve, 2000));
        }
    }

    if (READ_ONLY) {
        return true;
    }

    if (!config.walletURL) {
        console.error('ARCHON_WALLET_URL is required for export mode');
        return false;
    }

    console.log(`Connecting to wallet service at ${config.walletURL}`);
    const { balance, address } = await waitForWallet(
        walletGetBalance,
        walletGetAddress,
        () => console.log('Waiting for wallet service...'),
        ms => new Promise(resolve => setTimeout(resolve, ms)),
    );

    console.log(`Wallet balance: ${balance}, funding address: ${address}`);

    // Metrics are served after this returns, so without a reading here a restart
    // would report the wallet as funded until the first export pass.
    try {
        await readFunding();
    } catch {
        console.log(`${config.chain} wallet funding could not be read at startup`);
    }

    return true;
}

async function syncBlocks(): Promise<void> {
    try {
        const blockCount = await getImportCeiling();
        await resolveScanStart(blockCount);
        let latest = await gatekeeper.getBlock(REGISTRY);

        // The sync goes on from the last checkpoint the Gatekeeper holds. With
        // no scan cursor to have caught it, as where importing is off, one
        // that is no longer on the chain is withdrawn with what follows it.
        if (latest) {
            const canonical = await provider.getBlock(latest.height);
            if (!canonical?.hash) throw new Error(`Block unavailable: ${latest.height}`);
            if (canonical.hash !== latest.hash) {
                ethereumReorgs.inc();
                console.log(`Reorg detected at checkpoint ${latest.height}`);
                const from = await rescanStart(latest.height, config.startBlock,
                    height => gatekeeper.getBlock(REGISTRY, height), async height => {
                        const block = await provider.getBlock(height);
                        if (!block?.hash) throw new Error(`Canonical block unavailable: ${height}`);
                        return block.hash;
                    });
                if (!await gatekeeper.rewindRegistry(REGISTRY, from)) throw new Error('Gatekeeper rewind failed');
                latest = await gatekeeper.getBlock(REGISTRY);
            }
        }

        console.log(`sync ceiling: ${blockCount}`);

        if (config.startBlock > blockCount) {
            console.log(`Skipping ${REGISTRY} sync because start block ${config.startBlock} is ahead of the sync ceiling ${blockCount}`);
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
            if (!shouldRecordBlockCheckpoint(height)) {
                continue;
            }
            const block = await provider.getBlock(height);
            if (!block?.hash) throw new Error(`Block unavailable: ${height}`);
            console.log(`${height}/${blockCount} blocks (${formatSyncProgress(height, blockCount)}%)`);
            await addBlock(height, block.hash, block.timestamp);
        }
    } catch (error) {
        console.error('Error syncing blocks:', error);
    }
}

async function main() {
    console.log(`Starting Ethereum mediator v${serviceVersion} (${serviceCommit})`);

    if (!READ_ONLY && !config.nodeID) {
        console.log('ethereum-mediator must have ARCHON_NODE_ID configured');
        return;
    }

    const jsonFile = new JsonFile(config.dbName);

    if (config.db === 'redis') {
        jsonPersister = await JsonRedis.create(config.dbName);
    }
    else if (config.db === 'mongodb') {
        jsonPersister = await JsonMongo.create(config.dbName);
    }
    else if (config.db === 'sqlite') {
        jsonPersister = await JsonSQLite.create(config.dbName);
    }
    else {
        jsonPersister = jsonFile;
    }

    if (config.db !== 'json') {
        const jsonDb = await jsonPersister.loadDb();
        const fileDb = await jsonFile.loadDb();

        if (!jsonDb && fileDb) {
            await jsonPersister.saveDb(fileDb);
            console.log(`Database upgraded to ${config.db}`);
        }
        else {
            console.log(`Persisting to ${config.db}`);
        }
    }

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

main();
