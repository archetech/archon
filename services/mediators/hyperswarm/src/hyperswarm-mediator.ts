import type { HyperswarmConnection } from 'hyperswarm';
import b4a from 'b4a';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import asyncLib from 'async';
import { EventEmitter } from 'events';
import express from 'express';
import { readFileSync } from 'fs';
import promClient from 'prom-client';

import type GatekeeperClient from '@didcid/clients/gatekeeper';
import type KeymasterClient from '@didcid/clients/keymaster';
import type KuboClient from '@didcid/ipfs/kubo';
import { Operation } from '@didcid/gatekeeper/types';
import type CipherNode from '@didcid/cipher/node';
import config from './config.js';
import { createEvents } from './events.js';
import { ExportDeps, flushQueue } from './export.js';
import { NodeInfo, PeerTracker } from './peers.js';
import { TopicSwarm, TopicSwarmDeps } from './swarm.js';
import { MAX_MESSAGE_LENGTH, WritableConnection, shareDb } from './share.js';
import { MAX_RELAY_BACKLOG_BYTES, Outbox } from './outbox.js';
import { Reconciler } from './reconcile.js';
import { dropStale, trackConnection } from './connections.js';
import { SelfMerge, SelfMergeStore } from './self-merge.js';
import { MAX_BATCHES_SEEN, MAX_CONNECTIONS, MAX_IMPORT_BYTES, MAX_IMPORT_TASKS, QueueBudget, SeenSet } from './limits.js';
import { exit as processExit } from 'process';

interface HyperMessage {
    type: 'batch' | 'queue' | 'sync' | 'ping' | 'digests' | 'want' | 'sync-done';
    time: string;
    node: string;
    relays: string[];
}

interface PingMessage extends HyperMessage {
    peers: string[];
}

interface BatchMessage extends HyperMessage {
    data: Operation[];
}

interface ImportQueueTask {
    name: string;
    msg: BatchMessage;
    // The message's length, counted against the import queue's byte limit.
    bytes: number;
}

interface ConnectionInfo {
    connection: HyperswarmConnection;
    key: string;
    peerName: string;
    nodeName: string;
    did: string;
    lastSeen: number;
    // What is relayed to the peer, written in order (see Outbox).
    outbox: Outbox;
}

// Set by configure, which the entry file calls with the real clients and a
// test calls with its own.
let gatekeeper: GatekeeperClient;
let keymaster: KeymasterClient;
let ipfs: KuboClient;
let cipher: CipherNode;
let exit: typeof processExit = processExit;

EventEmitter.defaultMaxListeners = 100;

const REGISTRY = 'hyperswarm';
const BATCH_SIZE = 100;

const connectionInfo: Record<string, ConnectionInfo> = {};
let peers: PeerTracker | undefined;

let nodeKey = '';
let nodeInfo: NodeInfo;

// --- Prometheus metrics setup ---
const register = promClient.register;
promClient.collectDefaultMetrics({ register });

const mediatorActiveConnections = new promClient.Gauge({
    name: 'mediator_active_connections',
    help: 'Number of currently active hyperswarm peer connections',
});

const mediatorImportQueueDepth = new promClient.Gauge({
    name: 'mediator_import_queue_depth',
    help: 'Number of tasks in the import queue',
});

const mediatorExportQueueDepth = new promClient.Gauge({
    name: 'mediator_export_queue_depth',
    help: 'Number of tasks in the export queue',
});

const mediatorSyncQueueDepth = new promClient.Gauge({
    name: 'mediator_sync_queue_depth',
    help: 'Number of tasks in the sync queue',
});

const mediatorInboundQueueDepth = new promClient.Gauge({
    name: 'mediator_inbound_queue_depth',
    help: 'Number of digests messages waiting to be compared with this node\'s heads',
});

const mediatorSyncTotal = new promClient.Counter({
    name: 'mediator_sync_total',
    help: 'Peer sync requests answered, by how: a full export, a reconciliation of differing heads, or equal heads',
    labelNames: ['mode'],
});

const mediatorSyncDidsRequested = new promClient.Counter({
    name: 'mediator_sync_dids_requested_total',
    help: 'DIDs this node asked peers for because their heads differed or were missing here',
});

const mediatorSyncDidsAnswered = new promClient.Counter({
    name: 'mediator_sync_dids_answered_total',
    help: 'DIDs peers asked this node for',
});

const mediatorSyncOperationsAnswered = new promClient.Counter({
    name: 'mediator_sync_operations_answered_total',
    help: 'Operations sent to peers in answer to their requests for DIDs',
});

const mediatorKnownNodes = new promClient.Gauge({
    name: 'mediator_known_nodes',
    help: 'Number of known DID nodes',
});

const mediatorKnownPeers = new promClient.Gauge({
    name: 'mediator_known_peers',
    help: 'Number of known IPFS peers',
});

const mediatorPeerCandidates = new promClient.Gauge({
    name: 'mediator_peer_candidates',
    help: 'Announced node DIDs by IPFS peering state',
    labelNames: ['state'],
});

const mediatorMessagesReceived = new promClient.Counter({
    name: 'mediator_messages_received_total',
    help: 'Total messages received from peers',
    labelNames: ['type'],
});

const mediatorMessagesRelayed = new promClient.Counter({
    name: 'mediator_messages_relayed_total',
    help: 'Total messages relayed to peers',
});

const mediatorOperationsImported = new promClient.Counter({
    name: 'mediator_operations_imported_total',
    help: 'Total operations imported from peers',
});

const mediatorOperationsExported = new promClient.Counter({
    name: 'mediator_operations_exported_total',
    help: 'Total operations exported to peers',
});

const mediatorConnectionsTotal = new promClient.Counter({
    name: 'mediator_connections_total',
    help: 'Total connection events',
    labelNames: ['event'],
});

const mediatorDuplicateBatches = new promClient.Counter({
    name: 'mediator_duplicate_batches_total',
    help: 'Total duplicate batches detected and skipped',
});

const mediatorRefusedBatches = new promClient.Counter({
    name: 'mediator_refused_batches_total',
    help: 'Batches from peers refused because the import queue was full',
});

const mediatorImportQueueBytes = new promClient.Gauge({
    name: 'mediator_import_queue_bytes',
    help: 'Length of the messages waiting in the import queue',
});

const mediatorRelayBacklogCloses = new promClient.Counter({
    name: 'mediator_relay_backlog_closes_total',
    help: 'Connections closed because what waited to be relayed to the peer passed the limit',
});

const mediatorRefusedConnections = new promClient.Counter({
    name: 'mediator_refused_connections_total',
    help: 'Connections closed because the mediator already held as many as it keeps',
});

const mediatorErrors = new promClient.Counter({
    name: 'mediator_errors_total',
    help: 'Total errors encountered',
    labelNames: ['operation'],
});

const mediatorImportBatchDuration = new promClient.Histogram({
    name: 'mediator_import_batch_duration_seconds',
    help: 'Duration of importBatch operations in seconds',
    buckets: [0.01, 0.05, 0.1, 0.5, 1, 2, 5, 10, 30, 60],
});

const mediatorExportDbDuration = new promClient.Histogram({
    name: 'mediator_export_db_duration_seconds',
    help: 'Duration of shareDb (export) operations in seconds',
    buckets: [0.1, 0.5, 1, 2, 5, 10, 30, 60, 120],
});

// The default metrics report the resident set and V8's external memory, which
// counts array buffers together with other memory held outside the heap.
new promClient.Gauge({
    name: 'nodejs_array_buffers_bytes',
    help: 'Memory allocated for ArrayBuffers and Buffers, from process.memoryUsage()',
    collect() {
        this.set(process.memoryUsage().arrayBuffers);
    },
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

function updateGauges(): void {
    mediatorActiveConnections.set(Object.keys(connectionInfo).length);
    mediatorImportQueueDepth.set(importQueue.length());
    mediatorImportQueueBytes.set(importBudget.bytes);
    mediatorExportQueueDepth.set(reconciler.waiting.outbound);
    mediatorInboundQueueDepth.set(reconciler.waiting.inbound);
    mediatorSyncQueueDepth.set(syncQueue.length());
    if (peers) {
        const counts = peers.counts();
        mediatorKnownNodes.set(Object.keys(peers.nodes()).length);
        mediatorKnownPeers.set(peers.ipfsPeerCount());
        for (const [state, count] of Object.entries(counts)) {
            mediatorPeerCandidates.set({ state }, count);
        }
    }
}

function startMetricsServer(): void {
    const app = express();

    app.get('/health', (_req, res) => {
        res.json({ ok: true });
    });

    app.get('/ready', async (_req, res) => {
        try {
            const [gatekeeperReady, keymasterReady, ipfsReady] = await Promise.all([
                gatekeeper.isReady(),
                keymaster.isReady(),
                ipfs.isReady(),
            ]);

            res.json({ ready: gatekeeperReady && keymasterReady && ipfsReady && Boolean(nodeInfo) });
        } catch {
            res.json({ ready: false });
        }
    });

    app.get('/version', (_req, res) => {
        res.json({ version: serviceVersion, commit: serviceCommit });
    });

    app.get('/metrics', async (_req, res) => {
        try {
            updateGauges();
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

// Whether a peer has connected since the node last joined its topic.
let hadPeers = false;

async function createSwarm(): Promise<void> {
    // Joining again without ever having had a peer, the node stays the peer it
    // was. Joining again after losing every peer, it comes back as a new one: see
    // TopicSwarm.
    //
    // Peers connect while the join is still finding them, so the flag is cleared
    // before the join and not after it, which would lose those.
    const asNewPeer = hadPeers;
    hadPeers = false;

    try {
        nodeKey = b4a.toString(await topicSwarm.join({ asNewPeer }), 'hex');
    }
    catch (error) {
        hadPeers = hadPeers || asNewPeer;
        throw error;
    }

    const shortTopic = shortName(b4a.toString(topic, 'hex'));
    console.log(`hyperswarm peer id: ${shortName(nodeKey)} (${config.nodeName}) joined topic: ${shortTopic} using protocol: ${config.protocol}`);
}

let syncQueue = asyncLib.queue<HyperswarmConnection, asyncLib.ErrorCallback>(
    async function (conn, callback) {
        try {
            // Wait until the importQueue is empty
            while (importQueue.length() > 0) {
                console.log(`* sync waiting 10s for importQueue to empty. Current length: ${importQueue.length()}`);
                await new Promise(resolve => setTimeout(resolve, 10000));
            }

            const msg: HyperMessage = {
                type: 'sync',
                time: new Date().toISOString(),
                node: nodeInfo.name,
                relays: [],
            };

            // A summary of this node's heads asks the peer to reconcile; without
            // one the peer answers with a full export.
            const json = JSON.stringify({ ...msg, ...await reconciler.offer(selfMerge.recovered) });
            conn.write(json);
        }
        catch (error) {
            mediatorErrors.inc({ operation: 'sync' });
            console.log('sync error:', error);
        }
        callback();
    }, 1); // concurrency is 1

function addConnection(conn: HyperswarmConnection): void {
    const peerKey = b4a.toString(conn.remotePublicKey, 'hex');
    const peerName = shortName(peerKey);

    // A peer connecting again replaces its entry, so it is never refused.
    if (!connectionInfo[peerKey] && Object.keys(connectionInfo).length >= maxConnections) {
        mediatorRefusedConnections.inc();
        console.log(`refusing connection from: ${peerName}, already holding ${maxConnections} connections`);
        // See trackConnection: a stream with no error listener throws as it closes.
        conn.on('error', () => {});
        conn.destroy();
        return;
    }

    console.log(`received connection from: ${peerName}`);
    hadPeers = true;

    // Push the connection to the syncQueue instead of writing directly
    syncQueue.push(conn);

    trackConnection(connectionInfo, peerKey, {
        connection: conn,
        key: peerKey,
        peerName: peerName,
        nodeName: 'anon',
        did: '',
        lastSeen: new Date().getTime(),
        outbox: new Outbox(conn, {
            maxBytes: maxRelayBytes,
            onOverflow: bytes => {
                mediatorRelayBacklogCloses.inc();
                console.log(`closing connection with: ${peerName}, ${bytes} bytes waiting to be relayed to it`);
            },
        }),
    }, {
        onData: data => receiveMsg(peerKey, data),
        onError: (error, info) => {
            mediatorErrors.inc({ operation: 'connection' });
            console.log(`connection error with: ${info.peerName} (${info.nodeName}): ${error}`);
        },
        onClose: info => {
            info.outbox.close();
            reconciler.drop(info.connection);
            // A closed connection's sync is dropped, so the queue holds only
            // connections that are open, which the connection limit bounds.
            syncQueue.remove(({ data }) => data === info.connection);
            console.log(`* connection closed with: ${info.peerName} (${info.nodeName}) *`);
            mediatorConnectionsTotal.inc({ event: 'closed' });
        },
    });
    mediatorConnectionsTotal.inc({ event: 'established' });

    const peerNames = Object.values(connectionInfo).map(info => info.peerName);
    console.log(`--- ${peerNames.length} nodes connected, detected nodes: ${peerNames.join(', ')}`);
}

function shortName(peerKey: string): string {
    return peerKey.slice(0, 4) + '-' + peerKey.slice(-4);
}

async function shareDbWith(conn: WritableConnection, peerName: string): Promise<void> {
    const end = mediatorExportDbDuration.startTimer();
    console.time('shareDb');
    try {
        const result = await shareDb<Operation>(conn, {
            getDIDs: () => gatekeeper.getDIDs(),
            // hyperswarm distributes only operations
            exportOperations: async dids => (await gatekeeper.exportBatch(dids)).map(event => event.operation),
            encode: operations => {
                const msg: BatchMessage = {
                    type: 'batch',
                    time: new Date().toISOString(),
                    node: nodeInfo.name,
                    relays: [],
                    data: operations,
                };
                return JSON.stringify(msg);
            },
            onSent: (count, length) => {
                mediatorOperationsExported.inc(count);
                console.log(` * sent ${count} ops in ${length} bytes`);
            },
            log: message => console.log(message),
        });

        if (!result.complete) {
            mediatorErrors.inc({ operation: 'export' });
            console.log(`export to ${peerName} stopped after ${result.sent} operations: the connection closed or stopped reading`);
        }
    }
    finally {
        // A Gatekeeper error goes to the reconciler, which counts it and closes
        // the connection so that the peer gets a new exchange when it reconnects.
        end();
        console.timeEnd('shareDb');
    }
}

// Appends the message to the outbox of every peer it has not come from. Without
// `wait`, returns once it is appended. With `wait`, which a caller sending many
// messages in a row uses, resolves once every peer has been written the message
// and has drained, or has been closed for not reading (see Outbox).
async function relayMsg(msg: HyperMessage, { wait = false } = {}): Promise<void> {
    const json = JSON.stringify(msg);
    const bytes = Buffer.byteLength(json);
    const writes: Promise<boolean>[] = [];

    const connectionsCount = Object.keys(connectionInfo).length;
    console.log(`Connected nodes: ${connectionsCount}`);
    console.log(`* sending ${msg.type} from: ${shortName(nodeKey)} (${config.nodeName}) *`);

    for (const peerKey in connectionInfo) {
        const conn = connectionInfo[peerKey];
        const last = new Date(conn.lastSeen);
        const now = Date.now();
        const minutesSinceLastSeen = Math.floor((now - last.getTime()) / 1000 / 60);
        const lastSeen = `last seen ${minutesSinceLastSeen} minutes ago ${last.toISOString()}`;

        if (!msg.relays.includes(peerKey)) {
            const written = conn.outbox.push(json, bytes);
            if (wait) {
                writes.push(written);
            }
            mediatorMessagesRelayed.inc();
            console.log(`* relaying to: ${conn.peerName} (${conn.nodeName}) ${lastSeen} *`);
        }
        else {
            console.log(`* skipping relay to: ${conn.peerName} (${conn.nodeName}) ${lastSeen} *`);
        }
    }

    await Promise.all(writes);
}

// Throws when the Gatekeeper does not take the batch.
async function importBatch(batch: Operation[]): Promise<void> {
    // The batch we receive from other hyperswarm nodes includes just operations.
    // We have to wrap the operations in new events before submitting to our gatekeeper for importing
    const end = mediatorImportBatchDuration.startTimer();
    try {
        const hash = cipher.hashJSON(batch);
        const events = createEvents(batch);

        console.log(`importBatch: ${shortName(hash)} merging ${events.length} events...`);
        console.time('importBatch');
        const response = await gatekeeper.importBatch(events);
        console.timeEnd('importBatch');
        console.log(`* ${JSON.stringify(response)}`);
        mediatorOperationsImported.inc(batch.length);
    }
    catch (error) {
        mediatorErrors.inc({ operation: 'import' });
        console.error(`importBatch error: ${error}`);
        throw error;
    }
    finally {
        end();
    }
}

async function mergeBatch(batch: Operation[]): Promise<void> {

    if (!batch) {
        return;
    }

    // A chunk that fails does not stop the others; the failure is reported
    // once they have all been tried.
    let failed: unknown;
    const tryImport = async (chunk: Operation[]) => {
        try {
            await importBatch(chunk);
        }
        catch (error) {
            failed = failed ?? error;
        }
    };

    let chunk = [];
    for (const operation of batch) {
        chunk.push(operation);

        if (chunk.length >= BATCH_SIZE) {
            await tryImport(chunk);
            chunk = [];
        }
    }

    if (chunk.length > 0) {
        await tryImport(chunk);
    }

    console.time('processEvents');
    const response = await gatekeeper.processEvents();
    console.timeEnd('processEvents');
    console.log(`mergeBatch: ${JSON.stringify(response)}`);

    if (failed !== undefined) {
        throw failed;
    }
}

// What this node relays, kept until its own `hyperswarm` receipts are processed.
let selfMerge: SelfMerge;

// Held operations are tried again on each pass that sent something, and
// otherwise at most this often.
const SELF_MERGE_RETRY_MS = 60 * 1000;
let lastSelfMerge = 0;

async function mergeHeld(): Promise<void> {
    lastSelfMerge = Date.now();
    const result = await selfMerge.retry();
    if (result.completed || result.pending || result.busy) {
        console.log(`self-merge: ${JSON.stringify(result)}`);
    }
}

async function recoverReceipts(): Promise<void> {
    try {
        if (selfMerge.recovered) return;
        console.log('self-merge: restoring hyperswarm receipts...');
        console.time('recoverReceipts');
        await selfMerge.recover();
        console.timeEnd('recoverReceipts');
        console.log(`self-merge: receipts restored, ${selfMerge.pending} operations held`);
    }
    catch (error) {
        mediatorErrors.inc({ operation: 'recover' });
        console.error(`self-merge recovery stopped, it runs again at the next start: ${error}`);
    }
}

let importQueue = asyncLib.queue<ImportQueueTask, asyncLib.ErrorCallback>(
    async function (task, callback) {
        const { name, msg } = task;
        try {
            const ready = await gatekeeper.isReady();

            if (ready) {
                const batch = msg.data || [];

                if (batch.length === 0) {
                    return;
                }

                const nodeName = msg.node || 'anon';
                console.log(`* merging batch (${batch.length} events) from: ${shortName(name)} (${nodeName}) *`);
                await mergeBatch(batch);
            }
            else {
                forgetBatch(msg.data);
            }
        }
        catch (error) {
            mediatorErrors.inc({ operation: 'import' });
            console.log('mergeBatch error:', error);
            forgetBatch(msg.data);
        }
        finally {
            importBudget.release(task.bytes);
        }
        callback();
    }, 1); // concurrency is 1

function message(type: HyperMessage['type'], fields: Record<string, unknown> = {}): string {
    return JSON.stringify({ type, time: new Date().toISOString(), node: nodeInfo.name, relays: [], ...fields });
}

// Answers peers' `sync` and `want`, and compares their `digests`.
const reconciler = new Reconciler<Operation>({
    ready: () => gatekeeper.isReady(),
    listHeads: (after, limit) => gatekeeper.listHeads({ after, limit }),
    lookupHeads: async dids => (await gatekeeper.lookupHeads(dids)).heads,
    // hyperswarm distributes only operations
    exportOperations: async dids => (await gatekeeper.exportBatch(dids)).map(event => event.operation),
    fullExport: async (conn, peer) => {
        console.log(`* sharing db with: ${peer} *`);
        await shareDbWith(conn, peer);
    },
    message: (type, fields) => message(type as HyperMessage['type'], fields),
    encodeBatch: operations => message('batch', { data: operations }),
    onBatch: (count, length) => {
        mediatorOperationsExported.inc(count);
        console.log(` * sent ${count} ops in ${length} bytes`);
    },
    onSync: mode => mediatorSyncTotal.inc({ mode }),
    onRequested: dids => mediatorSyncDidsRequested.inc(dids),
    onAnswered: (dids, operations) => {
        mediatorSyncDidsAnswered.inc(dids);
        mediatorSyncOperationsAnswered.inc(operations);
    },
    onError: () => mediatorErrors.inc({ operation: 'export' }),
    log: line => console.log(line),
});

const MESSAGE_TYPES = new Set(['batch', 'queue', 'sync', 'ping', 'digests', 'want', 'sync-done']);

// Batches received, by the hash of their operations, so that a copy relayed by
// another peer is neither imported nor relayed again.
let batchesSeen = new SeenSet(MAX_BATCHES_SEEN);

// What waits in the import queue. Set again by configure.
let importBudget = new QueueBudget(MAX_IMPORT_TASKS, MAX_IMPORT_BYTES);

let maxConnections = Math.max(MAX_CONNECTIONS, config.maxPeers);

let maxRelayBytes = MAX_RELAY_BACKLOG_BYTES;

// A batch that was not imported, because the import queue was full, the
// Gatekeeper was not ready or the import failed, is forgotten, so that the next
// copy of it is imported.
function forgetBatch(batch: Operation[] | undefined): void {
    if (batch) {
        batchesSeen.delete(cipher.hashJSON(batch));
    }
}

// Queues a batch that has not been seen before, unless the queue is full.
// Returns whether it was queued. A refused batch is not recorded as seen, so
// that it neither evicts another hash nor stops a later copy being imported.
function queueBatch(peerKey: string, msg: BatchMessage, bytes: number): boolean {
    const hash = cipher.hashJSON(msg.data);
    if (batchesSeen.has(hash)) {
        batchesSeen.add(hash);
        mediatorDuplicateBatches.inc();
        return false;
    }

    if (!importBudget.admit(bytes)) {
        mediatorRefusedBatches.inc();
        console.log(`refusing ${msg.type} from: ${shortName(peerKey)}, the import queue is full (${importBudget.tasks} batches, ${importBudget.bytes} bytes)`);
        return false;
    }

    batchesSeen.add(hash);
    importQueue.push({ name: peerKey, msg, bytes });
    return true;
}

async function receiveMsg(peerKey: string, json: string): Promise<void> {
    const conn = connectionInfo[peerKey];
    let msg;

    // A connection that has been dropped as stale can still deliver what it had.
    if (!conn) {
        return;
    }

    // Senders keep a message under MAX_MESSAGE_LENGTH UTF-16 code units, which
    // is at most three times as many bytes; anything larger is refused before
    // it is parsed.
    const bytes = Buffer.byteLength(json);
    if (bytes > 3 * MAX_MESSAGE_LENGTH) {
        mediatorErrors.inc({ operation: 'parse' });
        console.log(`refusing a message of ${bytes} bytes from: ${conn.peerName}`);
        return;
    }

    try {
        msg = JSON.parse(json);
    }
    catch (error) {
        mediatorErrors.inc({ operation: 'parse' });
        const jsonPreview = json.length > 80 ? `${json.slice(0, 40)}...${json.slice(-40)}` : json;
        console.log(`received invalid message from: ${conn.peerName}, JSON: ${jsonPreview}`);
        return;
    }

    const nodeName = msg.node || 'anon';
    // The type is the peer's to choose, so only known types become labels.
    mediatorMessagesReceived.inc({ type: MESSAGE_TYPES.has(msg.type) ? msg.type : 'unknown' });

    console.log(`received ${msg.type} from: ${shortName(peerKey)} (${nodeName})`);
    connectionInfo[peerKey].lastSeen = new Date().getTime();

    if (msg.type === 'batch') {
        queueBatch(peerKey, msg, bytes);
        return;
    }

    // A queue that is refused is not relayed either, so that the node does not
    // pass on what it cannot keep up with.
    if (msg.type === 'queue') {
        if (queueBatch(peerKey, msg, bytes)) {
            msg.relays.push(peerKey);
            await relayMsg(msg);
        }
        return;
    }

    if (reconciler.receive(conn.connection, shortName(peerKey), msg, bytes)) {
        return;
    }

    if (msg.type === 'ping') {
        connectionInfo[peerKey].nodeName = nodeName;

        if (msg.peers && peers) {
            peers.offer(msg.peers, peerKey);
            void peers.reconcile();
        }

        return;
    }

    console.log(`unknown message type: ${msg.type}`);
}

const exportDeps: ExportDeps<Operation> = {
    getQueue: () => gatekeeper.getQueue(REGISTRY),
    clearQueue: operations => gatekeeper.clearQueue(REGISTRY, operations),
    relay: operations => {
        const msg: BatchMessage = {
            type: 'queue',
            time: new Date().toISOString(),
            node: nodeInfo.name,
            relays: [],
            data: operations,
        };
        return relayMsg(msg, { wait: true });
    },
    hold: operations => selfMerge.hold(operations),
    merge: mergeHeld,
};

async function exportLoop(): Promise<void> {
    try {
        const sent = await flushQueue(exportDeps);
        if (sent) console.log(`${REGISTRY} queue: sent ${sent} operations`);
        else if (selfMerge.pending && Date.now() - lastSelfMerge >= SELF_MERGE_RETRY_MS) await mergeHeld();
    } catch (error) {
        mediatorErrors.inc({ operation: 'export' });
        console.error(`Error in exportLoop: ${error}`);
    }

    const importQueueLength = importQueue.length();

    if (importQueueLength > 0) {
        const delay = 60;
        console.log(`export loop waiting ${delay}s for import queue to clear: ${importQueueLength}...`);
        setTimeout(exportLoop, delay * 1000);
    }
    else {
        console.log(`export loop waiting ${config.exportInterval}s...`);
        setTimeout(exportLoop, config.exportInterval * 1000);
    }
}

async function checkConnections(): Promise<void> {
    if (Object.keys(connectionInfo).length === 0) {
        console.log("No active connections, rejoining the topic...");
        await createSwarm();
        return;
    }

    const expireLimit = 3 * 60 * 1000; // 3 minutes in milliseconds
    const now = Date.now();

    for (const conn of dropStale(connectionInfo, now, expireLimit)) {
        console.log(`Removing stale connection for: ${conn.peerName} (${conn.nodeName}), last seen ${(now - conn.lastSeen) / 1000}s ago`);
    }
}

async function connectionLoop(): Promise<void> {
    try {
        console.log(`Node info: ${JSON.stringify(nodeInfo, null, 4)}`);
        console.log(`Connected to hyperswarm protocol: ${config.protocol}`);

        await checkConnections();

        const msg: PingMessage = {
            type: 'ping',
            time: new Date().toISOString(),
            node: nodeInfo.name,
            relays: [],
            peers: Object.keys(peers?.nodes() ?? {}),
        };

        await relayMsg(msg);

        // Retries peers whose earlier attempts failed once their backoff expires.
        void peers?.reconcile();

        const peeringPeers = await ipfs.getPeeringPeers();
        console.log(`IPFS peers: ${peeringPeers.length}`);
        for (const peer of peeringPeers) {
            console.log(`* peer ${peer.ID} (${peers?.peerName(peer.ID)})`);
        }

        console.log('connection loop waiting 60s...');
    } catch (error) {
        console.error(`Error in pingLoop: ${error}`);
    }
    setTimeout(connectionLoop, 60 * 1000);
}

// Join a common topic
const hash = sha256(utf8ToBytes(config.protocol));
const networkID = Buffer.from(hash).toString('hex');
const topic = Buffer.from(b4a.from(networkID, 'hex'));
let topicSwarm: TopicSwarm<HyperswarmConnection>;

export interface MediatorOptions {
    gatekeeper: GatekeeperClient;
    keymaster: KeymasterClient;
    ipfs: KuboClient;
    cipher: CipherNode;
    // Where the operations this node relays are kept (see SelfMerge).
    selfMergeStore: SelfMergeStore;
    // Makes the swarm that joins the topic, with the key pair it is given.
    createHyperswarm: TopicSwarmDeps<HyperswarmConnection>['create'];
    // Registers what to do when the process is asked to stop.
    goodbye: (handler: () => void) => void;
    exit?: typeof processExit;
    // Replace the limits in limits.ts, for tests.
    limits?: {
        importTasks?: number;
        importBytes?: number;
        batchesSeen?: number;
        connections?: number;
        relayBytes?: number;
    };
}

function configure(options: MediatorOptions): void {
    gatekeeper = options.gatekeeper;
    keymaster = options.keymaster;
    ipfs = options.ipfs;
    cipher = options.cipher;
    exit = options.exit ?? processExit;

    const limits = options.limits ?? {};
    batchesSeen = new SeenSet(limits.batchesSeen ?? MAX_BATCHES_SEEN);
    importBudget = new QueueBudget(limits.importTasks ?? MAX_IMPORT_TASKS, limits.importBytes ?? MAX_IMPORT_BYTES);
    maxConnections = limits.connections ?? Math.max(MAX_CONNECTIONS, config.maxPeers);
    maxRelayBytes = limits.relayBytes ?? MAX_RELAY_BACKLOG_BYTES;

    selfMerge = new SelfMerge(options.selfMergeStore, {
        importOperations: async operations => {
            const response = await gatekeeper.importBatch(createEvents(operations));
            mediatorOperationsImported.inc(operations.length);
            return response;
        },
        processEvents: () => gatekeeper.processEvents(),
        exportDIDs: dids => gatekeeper.exportDIDs(dids),
        getDIDs: async () => await gatekeeper.getDIDs() as string[],
        generateDID: operation => gatekeeper.generateDID(operation),
        key: operation => cipher.hashJSON(operation),
    });

    topicSwarm = new TopicSwarm<HyperswarmConnection>({
        create: options.createHyperswarm,
        topic,
        onConnection: conn => addConnection(conn),
    });

    options.goodbye(() => topicSwarm.destroy());
}

async function main(): Promise<void> {
    console.log(`Starting Hyperswarm mediator v${serviceVersion} (${serviceCommit})`);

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

    if (!config.nodeID) {
        console.log('nodeID is not set. Please set the nodeID in the config file.');
        exit(1);
    }

    const { didDocument } = await keymaster.resolveDID(config.nodeID);

    if (!didDocument) {
        console.error(`DID document not found for nodeID: ${config.nodeID}`);
        exit(1);
    }

    const nodeDID = didDocument.id;

    if (!nodeDID) {
        console.error(`DID not found in the DID document for nodeID: ${config.nodeID}`);
        exit(1);
    }

    console.log(`Using nodeID: ${config.nodeID} (${nodeDID})`);

    await ipfs.connect({
        url: config.ipfsURL,
        waitUntilReady: true,
        intervalSeconds: 5,
        chatty: true,
    });
    await ipfs.resetPeeringPeers();

    const ipfsID = await ipfs.getPeerID();
    const ipfsAddresses = await ipfs.getAddresses();
    console.log(`Using IPFS nodeID: ${JSON.stringify(ipfsID, null, 4)}`);

    nodeInfo = {
        name: config.nodeName,
        ipfs: {
            id: ipfsID,
            addresses: ipfsAddresses,
        },
    };

    peers = new PeerTracker({
        resolveNode: async did => {
            const docs = await keymaster.resolveDID(did);
            return (docs.didDocumentData as { node?: NodeInfo } | undefined)?.node;
        },
        addPeeringPeer: (id, addresses) => ipfs.addPeeringPeer(id, addresses),
        onPeered: (did, node) => {
            console.log(`Added IPFS peer: ${did} ${JSON.stringify(node, null, 4)}`);
        },
        onFailure: (did, reason, retryInMs) => {
            mediatorErrors.inc({ operation: 'peer' });
            console.error(`Error adding IPFS peer: ${did}: ${reason}; retrying in ${Math.round(retryInMs / 1000)}s`);
        },
    }, nodeDID, nodeInfo);

    startMetricsServer();

    await selfMerge.load();
    if (selfMerge.pending) {
        console.log(`self-merge: ${selfMerge.pending} operations held from before the restart`);
    }
    await exportLoop();
    void recoverReceipts();
    await keymaster.mergeData(nodeDID, { node: nodeInfo });
    await connectionLoop();
}

export {
    configure,
    main,
    receiveMsg,
    relayMsg,
    mergeBatch,
    recoverReceipts,
    exportLoop,
    checkConnections,
    connectionLoop,
    createSwarm,
    connectionInfo,
    selfMerge,
    nodeInfo,
    peers,
};
