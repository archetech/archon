import type { ChainBatchMetadata } from '@didcid/clients/gatekeeper-types';
import type CipherNode from '@didcid/cipher/node';
import type GatekeeperClient from '@didcid/clients/gatekeeper';
import type KeymasterClient from '@didcid/clients/keymaster';
import type { AppConfig } from './config.js';
import { adminRequest } from '@didcid/mediator-kit/admin-requests';
import { planAnchor } from '@didcid/mediator-kit/batch';
import { isValidDID } from '@didcid/ipfs/utils';
import { MediatorDb, MediatorDbInterface, DiscoveredItem } from './types.js';
import { waitForWallet } from '@didcid/mediator-kit/wallet-wait';
import { readWalletFunding } from '@didcid/mediator-kit/wallet-funding';
import { redactConsole, redactText, redactUrl } from '@didcid/mediator-kit/url-redaction';
import express from 'express';
import { readFileSync } from 'fs';
import promClient from 'prom-client';
import type { AxiosStatic } from 'axios';
import { createHash } from 'crypto';
import type {
    Connection,
    Finality,
    ParsedInstruction,
    PartiallyDecodedInstruction,
    PublicKey,
} from '@solana/web3.js';
import bs58 from 'bs58';

// The mediator's dependencies, set by configure() before main() runs. The
// entry point (index.ts) builds the real ones; tests pass their own.
export interface SolanaDeps {
    config: AppConfig;
    connection: Connection;
    registryAddress: PublicKey;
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
let connection: Connection;
let registryAddress: PublicKey;
let cipher: CipherNode;
let gatekeeper: GatekeeperClient;
let keymaster: KeymasterClient;
let axios: SolanaDeps['axios'];
let openPersister: SolanaDeps['openPersister'];

function configure(deps: SolanaDeps): void {
    config = deps.config;
    REGISTRY = config.chain;
    READ_ONLY = config.exportInterval === 0;
    connection = deps.connection;
    registryAddress = deps.registryAddress;
    cipher = deps.cipher;
    gatekeeper = deps.gatekeeper;
    keymaster = deps.keymaster;
    axios = deps.axios;
    openPersister = deps.openPersister;
    if (deps.persister) {
        jsonPersister = deps.persister;
    }
}
const ARCHON_ADMIN_HEADER = 'X-Archon-Admin-Key';
const ARCHON_MEMO_PREFIX = 'ARCHON_BATCH_V1:';
const SLOT_OVERLAP = 64;
const CHECKPOINT_BLOCK_INTERVAL = 100;
const CHECKPOINT_SLOT_CHUNK = 1000;
const CHECKPOINT_SLOT_LOOKBACK = 1000;
const CHECKPOINT_SLOT_CHUNKS_PER_CYCLE = 10;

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
    return redactText(describeError(error), [config?.rpcUrl]);
}

function isRateLimitError(error: unknown): boolean {
    const anyError = error as { code?: unknown; status?: unknown; message?: unknown };
    const message = typeof anyError?.message === 'string' ? anyError.message : formatError(error);
    return anyError?.code === 429 || anyError?.status === 429 || /429|too many requests/i.test(message);
}

function walletHeaders(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.adminApiKey) {
        headers[ARCHON_ADMIN_HEADER] = config.adminApiKey;
    }
    return headers;
}

async function walletGetBalance(): Promise<{ balance: number; balanceLamports: string }> {
    const { data } = await adminRequest('Wallet balance request failed', () => axios.get(`${config.walletURL}/api/v1/wallet/balance`, { headers: walletHeaders() }));
    return data;
}

async function walletGetAddress(): Promise<string> {
    const { data } = await adminRequest('Wallet address request failed', () => axios.get(`${config.walletURL}/api/v1/wallet/address`, { headers: walletHeaders() }));
    return data.address;
}

async function walletAnchor(batchDid: string, batchHash: string, opCount: number): Promise<string> {
    const { data } = await adminRequest('Wallet anchor request failed', () => axios.post(
        `${config.walletURL}/api/v1/wallet/anchor`,
        { batchDid, batchHash, opCount },
        { headers: walletHeaders() }
    ));

    // Announced for the same reason a failure is counted: without it a
    // successful anchor and a cycle that did nothing look identical in the log.
    console.log(`Transaction broadcast with txid: ${data.txid}`);

    return data.txid;
}

async function walletGetTransaction(txid: string): Promise<{ confirmations: number; slot?: number } | undefined> {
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

const register = promClient.register;
promClient.collectDefaultMetrics({ register });

const solanaBlockHeight = new promClient.Gauge({
    name: 'solana_block_height',
    help: 'Deprecated alias for solana_slot_cursor; current scanned Solana slot',
});

const solanaBlockCount = new promClient.Gauge({
    name: 'solana_block_count',
    help: 'Deprecated alias for solana_current_slot; current Solana slot',
});

const solanaBlocksPending = new promClient.Gauge({
    name: 'solana_blocks_pending',
    help: 'Deprecated alias for solana_slot_lag; current slot minus scanned Solana slot cursor',
});

const solanaBlocksScanned = new promClient.Gauge({
    name: 'solana_blocks_scanned',
    help: 'Deprecated alias for solana_slots_scanned; total Solana slots covered by the scan cursor',
});

const solanaSlotCursor = new promClient.Gauge({
    name: 'solana_slot_cursor',
    help: 'Current scanned Solana slot cursor',
});

const solanaCurrentSlot = new promClient.Gauge({
    name: 'solana_current_slot',
    help: 'Current Solana slot reported by the configured RPC commitment',
});

const solanaSlotLag = new promClient.Gauge({
    name: 'solana_slot_lag',
    help: 'Current Solana slot minus scanned slot cursor; can grow between registry memo anchors',
});

const solanaSlotsScanned = new promClient.Gauge({
    name: 'solana_slots_scanned',
    help: 'Total Solana slots covered by the scan cursor',
});

const solanaCheckpointBlockHeight = new promClient.Gauge({
    name: 'solana_checkpoint_block_height',
    help: 'Latest produced Solana block height checkpoint synced to Gatekeeper',
});

const solanaCurrentBlockHeight = new promClient.Gauge({
    name: 'solana_current_block_height',
    help: 'Current produced Solana block height reported by the configured RPC commitment',
});

const solanaTxnsScanned = new promClient.Gauge({
    name: 'solana_txns_scanned',
    help: 'Total Archon memo transactions scanned',
});

const solanaDidsDiscovered = new promClient.Gauge({
    name: 'solana_dids_discovered',
    help: 'Total DIDs found on chain',
});

const solanaDidsRegistered = new promClient.Gauge({
    name: 'solana_dids_registered',
    help: 'Total DIDs anchored to chain',
});

const solanaPendingTxs = new promClient.Gauge({
    name: 'solana_pending_txs',
    help: 'Count of pending broadcast transactions',
});

const solanaImportLoopRunning = new promClient.Gauge({
    name: 'solana_import_loop_running',
    help: '1 if import loop is currently executing',
});

const solanaExportLoopRunning = new promClient.Gauge({
    name: 'solana_export_loop_running',
    help: '1 if export loop is currently executing',
});

const solanaWalletInsufficientFunds = new promClient.Gauge({
    name: 'solana_wallet_insufficient_funds',
    help: '1 if the last balance check found the wallet below the level needed to anchor',
});

const solanaWalletUnreachable = new promClient.Gauge({
    name: 'solana_wallet_unreachable',
    help: '1 if the last balance check could not reach the wallet service',
});

const solanaImportErrors = new promClient.Counter({
    name: 'solana_import_errors_total',
    help: 'Failed import attempts',
});

const solanaAnchorFailures = new promClient.Counter({
    name: 'solana_anchor_failures_total',
    help: 'Anchor attempts that produced no transaction',
});

const solanaBatchesAnchored = new promClient.Counter({
    name: 'solana_batches_anchored_total',
    help: 'Successful batch anchors to blockchain',
});

const solanaImportBatchDuration = new promClient.Histogram({
    name: 'solana_import_batch_duration_seconds',
    help: 'Duration of importBatch operations in seconds',
    buckets: [0.1, 0.5, 1, 2, 5, 10, 30, 60],
});

const solanaAnchorBatchDuration = new promClient.Histogram({
    name: 'solana_anchor_batch_duration_seconds',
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
    solanaBlockHeight.set(db.height);
    solanaBlockCount.set(db.blockCount);
    solanaBlocksPending.set(db.blocksPending);
    solanaBlocksScanned.set(db.blocksScanned);
    solanaSlotCursor.set(db.height);
    solanaCurrentSlot.set(db.blockCount);
    solanaSlotLag.set(db.blocksPending);
    solanaSlotsScanned.set(db.blocksScanned);
    solanaCheckpointBlockHeight.set(db.checkpointHeight ?? 0);
    solanaCurrentBlockHeight.set(db.currentBlockHeight ?? 0);
    solanaTxnsScanned.set(db.txnsScanned);
    solanaDidsDiscovered.set(db.discovered.length);
    solanaDidsRegistered.set(db.registered.length);
    solanaPendingTxs.set(db.pending?.txids?.length ?? 0);
    solanaImportLoopRunning.set(importRunning ? 1 : 0);
    solanaExportLoopRunning.set(exportRunning ? 1 : 0);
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
    const totalSlots = Math.max(1, blockCount + 1);
    const completedSlots = Math.min(totalSlots, Math.max(0, height + 1));

    return (100 * completedSlots / totalSlots).toFixed(2);
}

async function addBlock(height: number, hash: string, time: number): Promise<void> {
    await gatekeeper.addBlock(REGISTRY, { hash, height, time });
}

function rpcNumber(value: bigint | number): number {
    const number = Number(value);
    if (!Number.isSafeInteger(number)) {
        throw new RangeError('Solana RPC integer exceeds the safe number range');
    }
    return number;
}

async function getSlotBlock(slot: number, finality: Finality = 'finalized'): Promise<{ height: number; hash: string; time: number } | undefined> {
    const block = await connection.getBlock(slot, {
        commitment: finality,
        transactionDetails: 'none',
        rewards: false,
    });

    if (!block?.blockhash || block.blockTime === null || block.blockHeight == null) {
        return undefined;
    }

    return {
        height: rpcNumber(block.blockHeight),
        hash: block.blockhash,
        time: rpcNumber(block.blockTime),
    };
}

async function getNearestProducedBlockAtOrBefore(slot: number, finality: Finality): Promise<{ slot: number; height: number } | undefined> {
    const startSlot = Math.max(0, slot - CHECKPOINT_SLOT_LOOKBACK);
    const slots = await connection.getBlocks(startSlot, slot, finality);
    const producedSlot = slots.at(-1);

    if (producedSlot === undefined) {
        return undefined;
    }

    const block = await getSlotBlock(rpcNumber(producedSlot), finality);
    return block ? { slot: rpcNumber(producedSlot), height: block.height } : undefined;
}

async function getBlocksOrPause(startSlot: number, endSlot: number, finality: Finality): Promise<number[] | undefined> {
    try {
        return (await connection.getBlocks(startSlot, endSlot, finality)).map(rpcNumber);
    } catch (error) {
        if (isRateLimitError(error)) {
            console.log(`Pausing ${REGISTRY} checkpoint sync at slot ${startSlot}: Solana RPC rate limit`);
            return undefined;
        }
        throw error;
    }
}

async function getSlotBlockOrPause(slot: number, finality: Finality): Promise<{ height: number; hash: string; time: number } | undefined | 'rate-limited'> {
    try {
        return await getSlotBlock(slot, finality);
    } catch (error) {
        if (isRateLimitError(error)) {
            console.log(`Pausing ${REGISTRY} checkpoint sync at slot ${slot}: Solana RPC rate limit`);
            return 'rate-limited';
        }
        throw error;
    }
}

async function findFirstSlotAtOrAfterBlockHeight(targetHeight: number, currentSlot: number, finality: Finality): Promise<number | undefined> {
    if (targetHeight <= 0) {
        return 0;
    }

    let low = 0;
    let high = currentSlot;
    let result = currentSlot;

    while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        let produced: { slot: number; height: number } | undefined;
        try {
            produced = await getNearestProducedBlockAtOrBefore(mid, finality);
        } catch (error) {
            if (isRateLimitError(error)) {
                console.log(`Pausing ${REGISTRY} checkpoint sync while finding start block ${targetHeight}: Solana RPC rate limit`);
                return undefined;
            }
            throw error;
        }

        if (!produced || produced.height < targetHeight) {
            low = mid + 1;
            continue;
        }

        result = produced.slot;
        high = mid - 1;
    }

    return Math.max(0, result - CHECKPOINT_SLOT_LOOKBACK);
}

async function syncBlockCheckpoints(): Promise<void> {
    const finality: Finality = 'finalized';
    const currentSlot = rpcNumber(await connection.getSlot(finality));
    const currentBlockHeight = rpcNumber(await connection.getBlockHeight(finality));

    if (config.startBlock > currentBlockHeight) {
        console.log(`Skipping ${REGISTRY} checkpoint sync because start block ${config.startBlock} is ahead of finalized block height ${currentBlockHeight}`);
        return;
    }

    const db = await loadDb();
    let startSlot = db.checkpointSlot !== undefined && (db.checkpointHeight ?? 0) >= config.startBlock
        ? Math.max(0, db.checkpointSlot + 1)
        : await findFirstSlotAtOrAfterBlockHeight(config.startBlock, currentSlot, finality);
    if (startSlot === undefined) {
        return;
    }

    let checkpointed = 0;
    let maxCheckpointHeight = db.checkpointHeight ?? 0;
    let chunksProcessed = 0;

    while (startSlot <= currentSlot && chunksProcessed < CHECKPOINT_SLOT_CHUNKS_PER_CYCLE) {
        const endSlot = Math.min(currentSlot, startSlot + CHECKPOINT_SLOT_CHUNK - 1);
        const slots = await getBlocksOrPause(startSlot, endSlot, finality);
        if (!slots) {
            return;
        }
        let processedThroughSlot = endSlot;
        chunksProcessed += 1;

        if (slots.length > 0) {
            let anchorBlock: { height: number; hash: string; time: number } | undefined;
            let anchorIndex = 0;

            for (; anchorIndex < slots.length; anchorIndex++) {
                const block = await getSlotBlockOrPause(slots[anchorIndex], finality);
                if (block === 'rate-limited') {
                    return;
                }
                if (block) {
                    anchorBlock = block;
                    break;
                }
                console.log(`Skipping unavailable ${REGISTRY} checkpoint block at slot ${slots[anchorIndex]}`);
            }

            if (anchorBlock) {
                const firstHeight = anchorBlock.height - anchorIndex;
                const lastHeight = firstHeight + slots.length - 1;
                let processedThroughHeight = lastHeight;

                let checkpointIndex = (CHECKPOINT_BLOCK_INTERVAL - (firstHeight % CHECKPOINT_BLOCK_INTERVAL)) % CHECKPOINT_BLOCK_INTERVAL;
                while (firstHeight + checkpointIndex < config.startBlock) {
                    checkpointIndex += CHECKPOINT_BLOCK_INTERVAL;
                }

                for (let index = checkpointIndex; index < slots.length; index += CHECKPOINT_BLOCK_INTERVAL) {
                    const block = await getSlotBlockOrPause(slots[index], finality);
                    if (block === 'rate-limited') {
                        return;
                    }

                    if (!block) {
                        console.log(`Skipping unavailable ${REGISTRY} checkpoint block at slot ${slots[index]}`);
                        continue;
                    }

                    if (block.height < config.startBlock || block.height % CHECKPOINT_BLOCK_INTERVAL !== 0) {
                        continue;
                    }

                    await addBlock(block.height, block.hash, block.time);
                    checkpointed += 1;
                }

                maxCheckpointHeight = Math.max(maxCheckpointHeight, processedThroughHeight);
            } else {
                console.log(`Skipping ${slots.length} unavailable ${REGISTRY} produced block(s) from slot ${slots[0]} through ${slots.at(-1)}`);
            }
        }

        const checkpointSlot = processedThroughSlot;
        const checkpointHeight = maxCheckpointHeight;

        await jsonPersister.updateDb((db) => {
            db.checkpointSlot = checkpointSlot;
            db.checkpointHeight = Math.max(db.checkpointHeight ?? 0, checkpointHeight);
            db.currentBlockHeight = currentBlockHeight;
        });

        startSlot = processedThroughSlot + 1;

        if (processedThroughSlot < endSlot) {
            break;
        }
    }

    const pending = startSlot <= currentSlot ? `; checkpoint catch-up will resume from slot ${startSlot}` : '';
    console.log(`Synced ${checkpointed} ${REGISTRY} block checkpoint(s) through finalized block height ${currentBlockHeight}${pending}`);
}

function parseArchonMemo(memo: string): { batchDid: string; batchHash: string; opCount: number } | undefined {
    if (!memo.startsWith(ARCHON_MEMO_PREFIX)) {
        return undefined;
    }

    try {
        const payload = JSON.parse(memo.slice(ARCHON_MEMO_PREFIX.length));
        const batchDid = String(payload.batchDid);
        const batchHash = String(payload.batchHash);
        const opCount = Number(payload.opCount ?? 0);

        if (!batchDid.startsWith('did:cid:') || !isValidDID(batchDid)) {
            return undefined;
        }
        if (!/^0x[0-9a-fA-F]{64}$/.test(batchHash)) {
            return undefined;
        }

        return { batchDid, batchHash, opCount };
    } catch {
        return undefined;
    }
}

function memoFromInstruction(instruction: ParsedInstruction | PartiallyDecodedInstruction): string | undefined {
    if (!('programId' in instruction) || instruction.programId.toBase58() !== config.memoProgramId) {
        return undefined;
    }

    if ('parsed' in instruction) {
        return typeof instruction.parsed === 'string' ? instruction.parsed : undefined;
    }

    try {
        return Buffer.from(bs58.decode(instruction.data)).toString('utf8');
    } catch {
        return undefined;
    }
}

async function scanSignatures(): Promise<void> {
    const currentSlot = rpcNumber(await connection.getSlot('finalized'));
    const currentBlockHeight = rpcNumber(await connection.getBlockHeight('finalized'));
    const db = await loadDb();
    const scanFloor = db.height > 0 ? Math.max(0, db.height - SLOT_OVERLAP) : 0;

    console.log(`current slot height: ${currentSlot}, current block height: ${currentBlockHeight}, scan floor: ${scanFloor}, start block: ${config.startBlock}`);

    if (config.startBlock > currentBlockHeight) {
        await jsonPersister.updateDb((db) => {
            db.blockCount = currentSlot;
            db.blocksPending = Math.max(0, currentSlot - db.height);
            db.currentBlockHeight = currentBlockHeight;
        });
        console.log(`Skipping ${REGISTRY} scan because start block ${config.startBlock} is ahead of current block height ${currentBlockHeight}`);
        return;
    }

    const candidates: { signature: string; slot: number }[] = [];
    let before: string | undefined;

    // Pages run newest first. Read them until one reaches below the scan floor
    // or the address has no older signatures, because the cursor moves past
    // everything this scan does not read.
    for (;;) {
        const signatures = await connection.getSignaturesForAddress(registryAddress, {
            limit: config.signaturePageLimit,
            before,
        }, 'finalized');

        if (signatures.length === 0) {
            break;
        }

        for (const signature of signatures) {
            if (signature.slot < scanFloor) {
                break;
            }
            candidates.push({ signature: signature.signature, slot: rpcNumber(signature.slot) });
        }

        if (signatures.some(signature => signature.slot < scanFloor)) {
            break;
        }

        before = signatures.at(-1)?.signature;
    }

    candidates.sort((a, b) => a.slot - b.slot);
    console.log(`Scanning ${candidates.length} Solana memo signature(s)`);

    let maxSlot = db.height;
    let maxSlotTime = db.time;
    let maxSlotHash = db.hash;
    let scanned = 0;

    for (const candidate of candidates) {
        const tx = await connection.getParsedTransaction(candidate.signature, {
            commitment: 'finalized',
            maxSupportedTransactionVersion: 0,
        });

        if (!tx) {
            continue;
        }

        const block = await getSlotBlock(candidate.slot);
        if (!block) {
            continue;
        }

        const blockTime = block.time;
        const blockHash = block.hash;
        const instructions = tx.transaction.message.instructions;

        if (candidate.slot > maxSlot) {
            maxSlot = candidate.slot;
            maxSlotTime = new Date(blockTime * 1000).toISOString();
            maxSlotHash = blockHash;
        }

        if (block.height < config.startBlock) {
            continue;
        }

        for (let index = 0; index < instructions.length; index++) {
            const memo = memoFromInstruction(instructions[index]);
            if (!memo) {
                continue;
            }

            const parsed = parseArchonMemo(memo);
            if (!parsed) {
                continue;
            }

            const item: DiscoveredItem = {
                height: block.height,
                slot: candidate.slot,
                index,
                time: new Date(blockTime * 1000).toISOString(),
                txid: candidate.signature,
                blockHash,
                batchHash: parsed.batchHash,
                did: parsed.batchDid,
                opCount: parsed.opCount,
            };

            await jsonPersister.updateDb((db) => {
                const itemKey = discoveredKey(item);
                if (!db.discovered.some(discovered => discoveredKey(discovered) === itemKey)) {
                    db.discovered.push(item);
                }
            });

            await addBlock(block.height, blockHash, blockTime);
            scanned += 1;
        }
    }

    await jsonPersister.updateDb((db) => {
        db.height = Math.max(db.height, maxSlot);
        db.hash = maxSlotHash;
        db.time = maxSlotTime;
        db.blocksScanned = Math.max(0, db.height + 1);
        db.txnsScanned += scanned;
        db.blockCount = currentSlot;
        db.blocksPending = Math.max(0, currentSlot - db.height);
        db.currentBlockHeight = currentBlockHeight;
    });

    if (maxSlot > 0) {
        console.log(`${maxSlot}/${currentSlot} slots (${formatSyncProgress(maxSlot, currentSlot)}%)`);
    }
}

async function importBatch(item: DiscoveredItem, retry = false) {
    if (item.error && !retry) {
        return;
    }

    if (isFullyProcessed(item) && !retry) {
        return;
    }

    const genesis = await gatekeeper.getGenesis(item.did);
    const batch = (genesis.didDocumentData as { batch?: { version: number; ops: string[] } } | undefined)?.batch;

    if (!batch || batch.version !== 1 || !Array.isArray(batch.ops) || batch.ops.length === 0) {
        return;
    }

    const expectedHash = batchHashForDid(item.did);
    if (item.batchHash.toLowerCase() !== expectedHash.toLowerCase()) {
        const update: DiscoveredItem = { ...item, error: `Batch hash mismatch: expected ${expectedHash}` };
        solanaImportErrors.inc();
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
    const end = solanaImportBatchDuration.startTimer();

    try {
        update.imported = await gatekeeper.importBatchByCids(batch.ops, metadata);
        update.processed = await gatekeeper.processEvents();

        const accounted = update.imported.queued + update.imported.processed + update.imported.rejected;
        if (accounted !== batch.ops.length) {
            update.error = `Incomplete batch: ${accounted}/${batch.ops.length} operation(s) accounted for`;
        }
    } catch (error) {
        solanaImportErrors.inc();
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
            solanaImportErrors.inc();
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
            solanaImportErrors.inc();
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

    const currentSlot = rpcNumber(await connection.getSlot(config.commitment));
    const elapsedSlots = Math.max(0, currentSlot - pending.blockCount);

    if (config.pendingTxTimeoutSlots > 0 && elapsedSlots >= config.pendingTxTimeoutSlots && pending.batchDid && pending.batchHash) {
        try {
            const txid = await walletAnchor(pending.batchDid, pending.batchHash, pending.opCount ?? 0);
            await jsonPersister.updateDb((db) => {
                if (db.pending) {
                    db.pending.txids = [...(db.pending.txids ?? []), txid];
                    db.pending.blockCount = currentSlot;
                }
            });
            console.log(`Re-anchored stale ${REGISTRY} batch ${pending.batchDid}: ${txid}`);
        } catch (error) {
            console.log(`Unable to re-anchor stale ${REGISTRY} batch ${pending.batchDid}: ${formatError(error)}`);
        }
        return true;
    }

    if (txids.length) {
        console.log(`pending txid ${txids.at(-1)} (${elapsedSlots}/${config.pendingTxTimeoutSlots} slots)`);
    }

    return txids.length > 0;
}

function readFunding() {
    return readWalletFunding(walletGetBalance, ({ balanceLamports }) => BigInt(balanceLamports) < config.minSolBalanceLamports, {
        insufficientFunds: solanaWalletInsufficientFunds,
        unreachable: solanaWalletUnreachable,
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

    const end = solanaAnchorBatchDuration.startTimer();

    try {
        try {
            const { wallet: { balance }, belowFloor } = await readFunding();
            if (belowFloor) {
                const address = await walletGetAddress();
                console.log(`Wallet has ${balance} SOL, below gas floor ${config.minSolBalanceLamports} lamports. Send ${config.chain} funds to ${address}`);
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
                const batch = { version: 1, ops: plan.opids };
                anchoredDid = await keymaster.createAsset({ batch }, { registry: await batchDidRegistry(), controller: config.nodeID });
                const created = anchoredDid;
                await jsonPersister.updateDb((data) => {
                    data.pendingBatch = { did: created, opids: plan.opids };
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
            const blockCount = rpcNumber(await connection.getSlot(config.commitment));

            let txid: string | undefined;

            try {
                txid = await walletAnchor(anchoredDid, batchHash, anchoredOpids.length);
            } catch (error: any) {
                // The wallet service answers 500 when it cannot sign or broadcast,
                // so a failure arrives as a thrown request error rather than an
                // absent txid. Both paths have to be counted.
                solanaAnchorFailures.inc();
                console.warn(`Anchor attempt failed for batch ${anchoredDid}: ${error.message}. Retrying it unchanged.`);
                return;
            }

            if (!txid) {
                solanaAnchorFailures.inc();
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

                solanaBatchesAnchored.inc();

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
    let stage = 'syncBlockCheckpoints';

    try {
        await syncBlockCheckpoints();
        stage = 'scanSignatures';
        await scanSignatures();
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
    console.log(`Connecting to ${config.chain} JSON-RPC at ${redactUrl(config.rpcUrl)}`);

    while (true) {
        try {
            const version = await connection.getVersion();
            console.log(`Connected to Solana ${config.network}: ${JSON.stringify(version)}`);
            break;
        } catch (error: any) {
            console.log(`Waiting for ${config.chain} node: ${error.message}`);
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

async function main() {
    console.log(`Starting Solana mediator v${serviceVersion} (${serviceCommit})`);
    redactConsole([config.rpcUrl]);

    if (!READ_ONLY && !config.nodeID) {
        console.log('solana-mediator must have ARCHON_NODE_ID configured');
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
    formatError,
    isRateLimitError,
    walletHeaders,
    walletGetBalance,
    walletGetAddress,
    walletAnchor,
    walletGetTransaction,
    batchDidRegistry,
    updateGauges,
    startMetricsServer,
    loadDb,
    discoveredKey,
    sameItem,
    isFullyProcessed,
    preferDiscoveredItem,
    dedupeDiscovered,
    updateDiscoveredItems,
    batchHashForDid,
    formatSyncProgress,
    addBlock,
    rpcNumber,
    getSlotBlock,
    getNearestProducedBlockAtOrBefore,
    getBlocksOrPause,
    getSlotBlockOrPause,
    findFirstSlotAtOrAfterBlockHeight,
    syncBlockCheckpoints,
    parseArchonMemo,
    memoFromInstruction,
    scanSignatures,
    importBatch,
    importBatches,
    retryFailedImports,
    checkPendingTransactions,
    readFunding,
    checkExportInterval,
    anchorBatch,
    importLoop,
    exportLoop,
    waitForChain,
    main,
};
