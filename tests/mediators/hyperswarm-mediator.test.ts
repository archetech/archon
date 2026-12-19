import { jest } from '@jest/globals';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import CipherNode from '@didcid/cipher/node';
import type { SelfMergeState, SelfMergeStore } from '../../services/mediators/hyperswarm/src/self-merge.ts';
import { DRAIN_TIMEOUT_MS, MAX_MESSAGE_LENGTH } from '../../services/mediators/hyperswarm/src/share.ts';

// The mediator's own dependencies, resolved as the mediator resolves them:
// express and prom-client are also root dependencies, and the root copies are
// other modules.
const serviceRequire = createRequire(new URL('../../services/mediators/hyperswarm/package.json', import.meta.url));

// The metrics server is the only part of the mediator that opens a socket, so
// express is replaced by an app that records its routes and never listens.
type Handler = (req: unknown, res: any) => Promise<void> | void;
const routes: Record<string, Handler> = {};
const listening: { port?: number; onError?: (error: Error) => void } = {};
const app = {
    get: jest.fn((path: string, handler: Handler) => {
        routes[path] = handler;
    }),
    listen: jest.fn((port: number, onListening: () => void) => {
        listening.port = port;
        onListening();
        return {
            on: jest.fn((_event: string, onError: (error: Error) => void) => {
                listening.onError = onError;
            }),
        };
    }),
};
jest.unstable_mockModule(serviceRequire.resolve('express'), () => ({ default: () => app }));

const promClient: typeof import('prom-client') = (await import(serviceRequire.resolve('prom-client'))).default;

const config = (await import('../../services/mediators/hyperswarm/src/config.js')).default;
config.nodeID = 'archon-node';
config.nodeName = 'test-node';

const mediator = await import('../../services/mediators/hyperswarm/src/hyperswarm-mediator.ts');

const NODE_DID = 'did:cid:node';
const OTHER_DID = 'did:cid:other';
const CREATED = '2026-03-04T05:06:07.000Z';

let serial = 0;

// A create operation, distinct from every other one made in this file, so that
// batches built from them are never taken for batches already seen.
function operation(created = CREATED, proofCreated = created): any {
    serial += 1;
    return {
        type: 'create',
        created,
        registration: { version: 1, type: 'agent', registry: 'hyperswarm' },
        publicJwk: { kty: 'EC', crv: 'secp256k1', x: `x${serial}`, y: `y${serial}` },
        proof: { type: 'EcdsaSecp256k1Signature2019', created: proofCreated, verificationMethod: '#key-1', proofPurpose: 'authentication', proofValue: `sig${serial}` },
    };
}

function operations(count: number): any[] {
    return Array.from({ length: count }, () => operation());
}

// --- Fakes ---

// A Hyperswarm connection: what is written is kept, and `full` makes `write`
// report a full buffer, as a peer that has stopped reading does.
class FakeConnection extends EventEmitter {
    written: string[] = [];
    destroyed = false;
    full = false;

    constructor(public remotePublicKey: Buffer) {
        super();
    }

    write(data: string | Buffer): boolean {
        this.written.push(String(data));
        return !this.full;
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.emit('close');
    }

    messages(): any[] {
        return this.written.map(json => JSON.parse(json));
    }

    ofType(type: string): any[] {
        return this.messages().filter(msg => msg.type === type);
    }
}

let made = 0;

function peerKey(name: string): Buffer {
    return Buffer.from(name.padEnd(32, '.'));
}

function hex(name: string): string {
    return peerKey(name).toString('hex');
}

function shortName(key: string): string {
    return key.slice(0, 4) + '-' + key.slice(-4);
}

class FakeSwarm {
    keyPair: { publicKey: Buffer };
    listener?: (conn: any) => void;
    joined: Buffer[] = [];
    destroyed = false;

    constructor(keyPair: { publicKey: Buffer } | undefined, private failJoin: () => boolean) {
        made += 1;
        this.keyPair = keyPair ?? { publicKey: peerKey(`swarm-${made}`) };
    }

    on(_event: 'connection', listener: (conn: any) => void): void {
        this.listener = listener;
    }

    join(topic: Buffer, _opts: { client: boolean; server: boolean }) {
        this.joined.push(topic);
        return {
            flushed: async () => {
                if (this.failJoin()) throw new Error('DHT unreachable');
            },
        };
    }

    async destroy(): Promise<void> {
        this.destroyed = true;
    }
}

function memoryStore(initial: SelfMergeState = { pending: [] }): SelfMergeStore & { state: SelfMergeState } {
    const store = {
        state: structuredClone(initial),
        load: async () => structuredClone(store.state),
        add: async (held: any[]) => { store.state.pending.push(...structuredClone(held)); },
        remove: async (keys: string[]) => { store.state.pending = store.state.pending.filter(held => !keys.includes(held.key)); },
        markRecovered: async (time: string) => { store.state.recovered = time; },
        compact: async (state: SelfMergeState) => { store.state = structuredClone(state); },
    };
    return store;
}

function fakeGatekeeper() {
    return {
        connect: jest.fn(async (_options: unknown) => {}),
        isReady: jest.fn(async () => true),
        getDIDs: jest.fn(async (): Promise<any[]> => []),
        exportBatch: jest.fn(async (_dids: string[]): Promise<any[]> => []),
        exportDIDs: jest.fn(async (_dids: string[]): Promise<any[]> => []),
        importBatch: jest.fn(async (events: any[]): Promise<any> => ({ queued: events.length, processed: 0, rejected: 0, total: events.length })),
        processEvents: jest.fn(async (): Promise<any> => ({ busy: false, added: 0, merged: 0, rejected: 0, pending: 0 })),
        listHeads: jest.fn(async (_options: unknown): Promise<any> => ({ heads: [] })),
        lookupHeads: jest.fn(async (_dids: string[]): Promise<any> => ({ heads: [] })),
        getQueue: jest.fn(async (_registry: string): Promise<any[]> => []),
        clearQueue: jest.fn(async (_registry: string, _operations: any[]) => true),
        generateDID: jest.fn(async (_operation: unknown) => 'did:cid:generated'),
    };
}

function fakeKeymaster() {
    return {
        connect: jest.fn(async (_options: unknown) => {}),
        isReady: jest.fn(async () => true),
        resolveDID: jest.fn(async (did: string): Promise<any> => {
            if (did === config.nodeID) return { didDocument: { id: NODE_DID } };
            return { didDocument: { id: did }, didDocumentData: { node: { name: 'other-node', ipfs: { id: 'other-ipfs', addresses: ['/ip4/8.8.8.8/tcp/4001'] } } } };
        }),
        mergeData: jest.fn(async (_did: string, _data: unknown) => true),
    };
}

function fakeIpfs() {
    return {
        connect: jest.fn(async (_options: unknown) => {}),
        isReady: jest.fn(async () => true),
        resetPeeringPeers: jest.fn(async () => {}),
        getPeerID: jest.fn(async () => 'own-ipfs'),
        getAddresses: jest.fn(async () => ['/ip4/1.2.3.4/tcp/4001']),
        getPeeringPeers: jest.fn(async (): Promise<any[]> => []),
        addPeeringPeer: jest.fn(async (_id: string, _addresses: string[]) => true),
    };
}

// --- Harness ---

let logs: string[] = [];

function logged(text: string): boolean {
    return logs.some(line => line.includes(text));
}

async function settle(): Promise<void> {
    for (let i = 0; i < 50; i++) {
        await new Promise(resolve => setImmediate(resolve));
    }
}

function fakeTimers(): void {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
}

async function metric(name: string, labels: Record<string, string> = {}): Promise<number> {
    const found = promClient.register.getSingleMetric(name);
    const { values } = await found!.get();
    return values
        .filter(value => Object.entries(labels).every(([key, wanted]) => value.labels[key] === wanted))
        .reduce((sum, value) => sum + value.value, 0);
}

function clearCalls(fake: Record<string, unknown>): void {
    for (const fn of Object.values(fake)) {
        (fn as jest.Mock).mockClear?.();
    }
}

interface Options {
    store?: ReturnType<typeof memoryStore>;
    start?: boolean;
    // Changes the fakes before main runs.
    prepare?: (fakes: { gatekeeper: ReturnType<typeof fakeGatekeeper> }) => void;
    limits?: { importTasks?: number; importBytes?: number; batchesSeen?: number; connections?: number; relayBytes?: number };
}

// Configures the mediator with fakes and, unless asked not to, runs main as the
// entry file does, with its loops' timers discarded so that each test drives
// them itself.
async function setup(options: Options = {}) {
    for (const key of Object.keys(mediator.connectionInfo)) {
        delete mediator.connectionInfo[key];
    }

    const gatekeeper = fakeGatekeeper();
    const keymaster = fakeKeymaster();
    const ipfs = fakeIpfs();
    const store = options.store ?? memoryStore();
    const swarms: FakeSwarm[] = [];
    const joins = { fail: false };
    const goodbyes: (() => void)[] = [];
    const exit = jest.fn((code?: number) => {
        throw new Error(`exit ${code}`);
    });

    mediator.configure({
        gatekeeper: gatekeeper as any,
        keymaster: keymaster as any,
        ipfs: ipfs as any,
        cipher: new CipherNode(),
        selfMergeStore: store,
        createHyperswarm: keyPair => {
            const swarm = new FakeSwarm(keyPair, () => joins.fail);
            swarms.push(swarm);
            return swarm as any;
        },
        goodbye: handler => { goodbyes.push(handler); },
        exit: exit as any,
        limits: options.limits,
    });

    options.prepare?.({ gatekeeper });

    if (options.start !== false) {
        fakeTimers();
        await mediator.main();
        jest.clearAllTimers();
        jest.useRealTimers();
        await settle();
        for (const fake of [gatekeeper, keymaster, ipfs]) clearCalls(fake);
    }

    logs = [];

    // A peer connecting, as the swarm announces it.
    const connect = (name: string): FakeConnection => {
        const conn = new FakeConnection(peerKey(name));
        swarms[swarms.length - 1].listener!(conn);
        return conn;
    };

    // A peer connecting, and this node's sync to it written.
    const join = async (name: string): Promise<FakeConnection> => {
        const conn = connect(name);
        await settle();
        return conn;
    };

    return { gatekeeper, keymaster, ipfs, store, swarms, joins, goodbyes, exit, connect, join };
}

beforeEach(() => {
    const record = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
    jest.spyOn(console, 'log').mockImplementation(record);
    jest.spyOn(console, 'error').mockImplementation(record);
    jest.spyOn(console, 'time').mockImplementation(() => {});
    jest.spyOn(console, 'timeEnd').mockImplementation(() => {});
});

afterEach(async () => {
    jest.clearAllTimers();
    jest.useRealTimers();
    await settle();
    jest.restoreAllMocks();
});

// --- Startup ---

describe('main', () => {
    it('connects to its services, announces its node and joins the topic', async () => {
        const { gatekeeper, keymaster, ipfs, swarms } = await setup({ start: false });

        fakeTimers();
        await mediator.main();

        expect(gatekeeper.connect).toHaveBeenCalledWith(expect.objectContaining({ url: config.gatekeeperURL, waitUntilReady: true }));
        expect(keymaster.connect).toHaveBeenCalledWith(expect.objectContaining({ url: config.keymasterURL, waitUntilReady: true }));
        expect(ipfs.connect).toHaveBeenCalledWith(expect.objectContaining({ url: config.ipfsURL }));
        expect(ipfs.resetPeeringPeers).toHaveBeenCalled();
        expect(mediator.nodeInfo).toStrictEqual({ name: 'test-node', ipfs: { id: 'own-ipfs', addresses: ['/ip4/1.2.3.4/tcp/4001'] } });
        expect(keymaster.mergeData).toHaveBeenCalledWith(NODE_DID, { node: mediator.nodeInfo });
        expect(listening.port).toBe(config.metricsPort);
        // With no connections, the connection loop joins the topic.
        expect(swarms).toHaveLength(1);
        expect(swarms[0].joined).toHaveLength(1);
        expect(logged(`Using nodeID: archon-node (${NODE_DID})`)).toBe(true);
    });

    it('reports operations held from before a restart', async () => {
        const store = memoryStore({ pending: [{ key: 'held', operation: operation() }] });
        await setup({ store, start: false });

        fakeTimers();
        await mediator.main();

        expect(logged('self-merge: 1 operations held from before the restart')).toBe(true);
    });

    it('exits when no node ID is configured', async () => {
        const { exit } = await setup({ start: false });
        config.nodeID = '';
        try {
            await expect(mediator.main()).rejects.toThrow('exit 1');
        }
        finally {
            config.nodeID = 'archon-node';
        }
        expect(exit).toHaveBeenCalledWith(1);
    });

    it('exits when the node ID does not resolve to a document', async () => {
        const { keymaster } = await setup({ start: false });
        keymaster.resolveDID.mockResolvedValueOnce({});

        await expect(mediator.main()).rejects.toThrow('exit 1');
        expect(logged('DID document not found for nodeID: archon-node')).toBe(true);
    });

    it('exits when the node document has no ID', async () => {
        const { keymaster } = await setup({ start: false });
        keymaster.resolveDID.mockResolvedValueOnce({ didDocument: {} });

        await expect(mediator.main()).rejects.toThrow('exit 1');
        expect(logged('DID not found in the DID document for nodeID: archon-node')).toBe(true);
    });

    it('logs a metrics server that fails to listen', async () => {
        await setup();

        listening.onError!(new Error('EADDRINUSE'));

        expect(logged('Metrics server failed to start: Error: EADDRINUSE')).toBe(true);
    });
});

describe('configure', () => {
    it('leaves the topic when the process is asked to stop', async () => {
        const { goodbyes, swarms } = await setup();

        expect(goodbyes).toHaveLength(1);
        goodbyes[0]();
        await settle();

        expect(swarms[0].destroyed).toBe(true);
    });
});

// --- The metrics server ---

function response() {
    const res: any = { headers: {} as Record<string, string> };
    res.json = jest.fn((body: unknown) => { res.body = body; return res; });
    res.set = jest.fn((name: string, value: string) => { res.headers[name] = value; return res; });
    res.status = jest.fn((code: number) => { res.statusCode = code; return res; });
    res.end = jest.fn((body: unknown) => { res.body = body; return res; });
    return res;
}

describe('metrics server', () => {
    it('answers health and version', async () => {
        await setup();

        const health = response();
        await routes['/health']({}, health);
        expect(health.body).toStrictEqual({ ok: true });

        const version = response();
        await routes['/version']({}, version);
        expect(version.body).toStrictEqual({ version: expect.any(String), commit: expect.any(String) });
    });

    it('is ready only when every service it uses is', async () => {
        const { keymaster } = await setup();

        const ready = response();
        await routes['/ready']({}, ready);
        expect(ready.body).toStrictEqual({ ready: true });

        keymaster.isReady.mockResolvedValueOnce(false);
        const notReady = response();
        await routes['/ready']({}, notReady);
        expect(notReady.body).toStrictEqual({ ready: false });

        keymaster.isReady.mockRejectedValueOnce(new Error('down'));
        const failed = response();
        await routes['/ready']({}, failed);
        expect(failed.body).toStrictEqual({ ready: false });
    });

    it('serves its metrics with the gauges brought up to date', async () => {
        const { join } = await setup();
        await join('metrics-peer');

        const res = response();
        await routes['/metrics']({}, res);

        expect(res.headers['Content-Type']).toBe(promClient.register.contentType);
        expect(res.body).toContain('mediator_active_connections 1');
        expect(res.body).toContain('mediator_known_nodes 1');
    });

    it('answers 500 when the metrics cannot be read', async () => {
        await setup();
        jest.spyOn(promClient.register, 'metrics').mockRejectedValueOnce(new Error('broken'));

        const res = response();
        await routes['/metrics']({}, res);

        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.body).toBe('Internal Server Error');
    });
});

// --- Joining the topic ---

describe('createSwarm', () => {
    it('keeps its key when rejoining without ever having had a peer', async () => {
        const { swarms } = await setup();

        await mediator.createSwarm();

        expect(swarms).toHaveLength(2);
        expect(swarms[1].keyPair).toBe(swarms[0].keyPair);
        expect(swarms[0].destroyed).toBe(true);
    });

    it('comes back as a new peer after having had one', async () => {
        const { swarms, join } = await setup();
        await join('first-peer');

        await mediator.createSwarm();

        expect(swarms[1].keyPair).not.toBe(swarms[0].keyPair);
    });

    it('still joins as a new peer after a failed join', async () => {
        const { swarms, join, joins } = await setup();
        await join('first-peer');

        joins.fail = true;
        await expect(mediator.createSwarm()).rejects.toThrow('DHT unreachable');
        joins.fail = false;
        await mediator.createSwarm();

        // The failed swarm took a new key, and the retry was a new peer again.
        expect(swarms).toHaveLength(3);
        expect(swarms[2].keyPair).not.toBe(swarms[1].keyPair);
    });
});

// --- Connections ---

describe('connections', () => {
    it('records a peer and asks it for a full export before receipts are restored', async () => {
        // Recovery stops at startup, and the node holds DIDs it could summarize.
        const { join, gatekeeper } = await setup({
            prepare: ({ gatekeeper }) => gatekeeper.getDIDs.mockRejectedValueOnce(new Error('gatekeeper down')),
        });
        gatekeeper.listHeads.mockResolvedValue({ heads: [['did:cid:a', 'heada'], ['did:cid:b', 'headb']] });
        expect(mediator.selfMerge.recovered).toBe(false);

        const conn = await join('alpha');
        await settle();

        const key = hex('alpha');
        expect(mediator.connectionInfo[key]).toMatchObject({ key, peerName: shortName(key), nodeName: 'anon' });
        const [sync] = conn.ofType('sync');
        expect(sync).toMatchObject({ type: 'sync', node: 'test-node', relays: [] });
        expect(sync.reconcile).toBeUndefined();
    });

    it('offers a summary of its heads once receipts are restored', async () => {
        const store = memoryStore({ pending: [], recovered: '2026-01-01T00:00:00.000Z' });
        const { join, gatekeeper } = await setup({ store });
        gatekeeper.listHeads.mockResolvedValue({ heads: [['did:cid:a', 'heada'], ['did:cid:b', 'headb']] });

        const conn = await join('beta');
        await settle();

        const [sync] = conn.ofType('sync');
        expect(sync).toMatchObject({ reconcile: 1, count: 2 });
    });

    it('waits for the import queue to empty before asking a peer to sync', async () => {
        const { connect, gatekeeper } = await setup();
        let release!: () => void;
        gatekeeper.isReady.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(true); }));

        fakeTimers();
        // The peer sends two batches before this node asks it to sync.
        const conn = connect('importer');
        conn.emit('data', JSON.stringify({ type: 'batch', node: 'importer', relays: [], data: [operation()] }));
        conn.emit('data', JSON.stringify({ type: 'batch', node: 'importer', relays: [], data: [operation()] }));
        await settle();
        expect(conn.ofType('sync')).toHaveLength(0);
        expect(logged('sync waiting 10s for importQueue to empty. Current length: 2')).toBe(true);

        release();
        await settle();
        await jest.advanceTimersByTimeAsync(10_000);
        await settle();
        expect(conn.ofType('sync')).toHaveLength(1);
    });

    it('drops the sync of a connection that closes while it waits', async () => {
        const { connect, gatekeeper } = await setup();
        let release!: () => void;
        gatekeeper.isReady.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(true); }));

        fakeTimers();
        const first = connect('waiting');
        first.emit('data', JSON.stringify({ type: 'batch', node: 'waiting', relays: [], data: [operation()] }));
        const second = connect('leaving');
        await settle();
        second.emit('close');
        await settle();

        release();
        await settle();
        await jest.advanceTimersByTimeAsync(10_000);
        await settle();
        expect(first.ofType('sync')).toHaveLength(1);
        expect(second.ofType('sync')).toHaveLength(0);
    });

    it('counts a failed sync and goes on', async () => {
        const store = memoryStore({ pending: [], recovered: '2026-01-01T00:00:00.000Z' });
        const { connect } = await setup({ store });
        const before = await metric('mediator_errors_total', { operation: 'sync' });

        // The sync is written once the summary of heads is read.
        const conn = connect('gamma');
        conn.write = () => { throw new Error('socket gone'); };
        await settle();

        expect(await metric('mediator_errors_total', { operation: 'sync' })).toBe(before + 1);
        expect(logged('sync error:')).toBe(true);
    });

    it('survives a connection error and forgets the peer when it closes', async () => {
        const { join } = await setup();
        const conn = await join('delta');
        await settle();
        const errors = await metric('mediator_errors_total', { operation: 'connection' });
        const closed = await metric('mediator_connections_total', { event: 'closed' });

        conn.emit('error', new Error('ECONNRESET'));
        conn.destroy();

        expect(await metric('mediator_errors_total', { operation: 'connection' })).toBe(errors + 1);
        expect(await metric('mediator_connections_total', { event: 'closed' })).toBe(closed + 1);
        expect(mediator.connectionInfo[hex('delta')]).toBeUndefined();
        expect(logged('connection error with:')).toBe(true);
    });
});

// --- Messages from peers ---

describe('receiveMsg', () => {
    it('ignores a peer it no longer tracks', async () => {
        await setup();

        await mediator.receiveMsg('unknown-key', '{"type":"ping"}');

        expect(logs).toStrictEqual([]);
    });

    it('counts a message that is not JSON and shortens it in the log', async () => {
        const { join } = await setup();
        await join('epsilon');
        const before = await metric('mediator_errors_total', { operation: 'parse' });

        await mediator.receiveMsg(hex('epsilon'), 'x'.repeat(100));

        expect(await metric('mediator_errors_total', { operation: 'parse' })).toBe(before + 1);
        expect(logged(`JSON: ${'x'.repeat(40)}...${'x'.repeat(40)}`)).toBe(true);
    });

    it('labels a type it does not know as unknown', async () => {
        const { join } = await setup();
        await join('zeta');
        const before = await metric('mediator_messages_received_total', { type: 'unknown' });

        await mediator.receiveMsg(hex('zeta'), JSON.stringify({ type: 'surprise', relays: [] }));

        expect(await metric('mediator_messages_received_total', { type: 'unknown' })).toBe(before + 1);
        expect(logged('unknown message type: surprise')).toBe(true);
    });

    it('imports a batch as hyperswarm receipts timed by each proof, once', async () => {
        const { join, gatekeeper } = await setup();
        await join('eta');
        // Each operation was created earlier than its proof was signed.
        const batch = [
            operation('2024-06-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z'),
            operation('2024-07-01T00:00:00.000Z', '2025-02-02T00:00:00.000Z'),
        ];
        const duplicates = await metric('mediator_duplicate_batches_total');

        const json = JSON.stringify({ type: 'batch', node: 'eta-node', relays: [], data: batch });
        await mediator.receiveMsg(hex('eta'), json);
        await mediator.receiveMsg(hex('eta'), json);
        await settle();

        expect(gatekeeper.importBatch).toHaveBeenCalledTimes(1);
        const events = gatekeeper.importBatch.mock.calls[0][0];
        expect(events.map((event: any) => [event.registry, event.time, event.ordinal[1]])).toStrictEqual([
            ['hyperswarm', '2025-01-01T00:00:00.000Z', 0],
            ['hyperswarm', '2025-02-02T00:00:00.000Z', 1],
        ]);
        expect(gatekeeper.processEvents).toHaveBeenCalledTimes(1);
        expect(await metric('mediator_duplicate_batches_total')).toBe(duplicates + 1);
        expect(logged(`merging batch (2 events) from: ${shortName(hex('eta'))} (eta-node)`)).toBe(true);
    });

    it('relays a queue to every peer but the one it came from, and imports it', async () => {
        const { join, gatekeeper } = await setup();
        const origin = await join('origin');
        const other = await join('other');
        await settle();
        const batch = [operation()];

        const json = JSON.stringify({ type: 'queue', node: 'origin-node', relays: [], data: batch });
        await mediator.receiveMsg(hex('origin'), json);
        await mediator.receiveMsg(hex('origin'), json);
        await settle();

        expect(origin.ofType('queue')).toHaveLength(0);
        const relayed = other.ofType('queue');
        expect(relayed).toHaveLength(1);
        expect(relayed[0].relays).toStrictEqual([hex('origin')]);
        expect(gatekeeper.importBatch).toHaveBeenCalledTimes(1);
        expect(logged(`skipping relay to: ${shortName(hex('origin'))}`)).toBe(true);
    });

    it('skips an empty batch and a batch while the Gatekeeper is not ready', async () => {
        const { join, gatekeeper } = await setup();
        await join('theta');

        await mediator.receiveMsg(hex('theta'), JSON.stringify({ type: 'batch', relays: [], data: [] }));
        gatekeeper.isReady.mockResolvedValueOnce(false);
        await mediator.receiveMsg(hex('theta'), JSON.stringify({ type: 'batch', relays: [], data: [operation()] }));
        await settle();

        expect(gatekeeper.importBatch).not.toHaveBeenCalled();
    });

    it('counts a batch whose merge fails and goes on', async () => {
        const { join, gatekeeper } = await setup();
        await join('iota');
        gatekeeper.processEvents.mockRejectedValueOnce(new Error('busy'));
        const before = await metric('mediator_errors_total', { operation: 'import' });

        await mediator.receiveMsg(hex('iota'), JSON.stringify({ type: 'batch', relays: [], data: [operation()] }));
        await settle();

        expect(await metric('mediator_errors_total', { operation: 'import' })).toBe(before + 1);
        expect(logged('mergeBatch error:')).toBe(true);
    });

    it('imports a batch it skipped while the Gatekeeper was not ready when it arrives again', async () => {
        const { join, gatekeeper } = await setup();
        await join('kappa');
        const json = JSON.stringify({ type: 'batch', relays: [], data: [operation()] });

        gatekeeper.isReady.mockResolvedValueOnce(false);
        await mediator.receiveMsg(hex('kappa'), json);
        await settle();
        expect(gatekeeper.importBatch).not.toHaveBeenCalled();

        await mediator.receiveMsg(hex('kappa'), json);
        await settle();
        expect(gatekeeper.importBatch).toHaveBeenCalledTimes(1);
    });

    it('imports a batch whose merge failed when it arrives again', async () => {
        const { join, gatekeeper } = await setup();
        await join('lambda');
        const json = JSON.stringify({ type: 'batch', relays: [], data: [operation()] });

        gatekeeper.processEvents.mockRejectedValueOnce(new Error('busy'));
        await mediator.receiveMsg(hex('lambda'), json);
        await settle();

        await mediator.receiveMsg(hex('lambda'), json);
        await settle();
        expect(gatekeeper.importBatch).toHaveBeenCalledTimes(2);
        expect(gatekeeper.processEvents).toHaveBeenCalledTimes(2);
    });

    it('takes a peer\'s node name from its ping and tries the peers it lists', async () => {
        const { join, ipfs } = await setup();
        await join('kappa');

        await mediator.receiveMsg(hex('kappa'), JSON.stringify({ type: 'ping', node: 'kappa-node', relays: [], peers: [NODE_DID, OTHER_DID] }));
        await settle();

        expect(mediator.connectionInfo[hex('kappa')].nodeName).toBe('kappa-node');
        expect(ipfs.addPeeringPeer).toHaveBeenCalledWith('other-ipfs', ['/ip4/8.8.8.8/tcp/4001']);
        expect(Object.keys(mediator.peers!.nodes())).toStrictEqual([NODE_DID, OTHER_DID]);
    });

    it('counts a peer it cannot add', async () => {
        const { join, keymaster } = await setup();
        await join('lambda');
        keymaster.resolveDID.mockRejectedValueOnce(new Error('not found'));
        const before = await metric('mediator_errors_total', { operation: 'peer' });

        await mediator.receiveMsg(hex('lambda'), JSON.stringify({ type: 'ping', relays: [], peers: ['did:cid:unreachable'] }));
        await settle();

        expect(await metric('mediator_errors_total', { operation: 'peer' })).toBe(before + 1);
        expect(logged('Error adding IPFS peer: did:cid:unreachable')).toBe(true);
    });
});

describe('limits', () => {
    // An import the Gatekeeper holds until it is let go, so that the batch stays
    // in the import queue.
    function holdImports(gatekeeper: ReturnType<typeof fakeGatekeeper>): () => void {
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        gatekeeper.importBatch.mockImplementationOnce(async (events: any[]) => {
            await held;
            return { queued: events.length, processed: 0, rejected: 0, total: events.length };
        });
        return release;
    }

    it('refuses a batch while the import queue holds as many batches as it keeps, and imports it when it arrives again', async () => {
        const { join, gatekeeper } = await setup({ limits: { importTasks: 1 } });
        await join('mu');
        const release = holdImports(gatekeeper);
        const refused = await metric('mediator_refused_batches_total');
        const first = JSON.stringify({ type: 'batch', relays: [], data: [operation()] });
        const second = JSON.stringify({ type: 'batch', relays: [], data: [operation()] });

        await mediator.receiveMsg(hex('mu'), first);
        await settle();
        await mediator.receiveMsg(hex('mu'), second);
        await settle();

        expect(await metric('mediator_refused_batches_total')).toBe(refused + 1);
        expect(logged(`refusing batch from: ${shortName(hex('mu'))}, the import queue is full`)).toBe(true);
        expect(gatekeeper.importBatch).toHaveBeenCalledTimes(1);

        release();
        await settle();
        await mediator.receiveMsg(hex('mu'), second);
        await settle();

        expect(gatekeeper.importBatch).toHaveBeenCalledTimes(2);
        expect(await metric('mediator_refused_batches_total')).toBe(refused + 1);
    });

    it('refuses a batch that would take the import queue past its byte limit', async () => {
        const first = JSON.stringify({ type: 'batch', relays: [], data: [operation()] });
        const second = JSON.stringify({ type: 'batch', relays: [], data: [operation()] });
        const { join, gatekeeper } = await setup({ limits: { importBytes: first.length + second.length - 1 } });
        await join('nu');
        const release = holdImports(gatekeeper);
        const refused = await metric('mediator_refused_batches_total');

        await mediator.receiveMsg(hex('nu'), first);
        await settle();
        await mediator.receiveMsg(hex('nu'), second);
        await settle();

        expect(await metric('mediator_refused_batches_total')).toBe(refused + 1);
        release();
        await settle();
        expect(gatekeeper.importBatch).toHaveBeenCalledTimes(1);
    });

    it('neither imports nor relays a queue it refuses', async () => {
        const { join, gatekeeper } = await setup({ limits: { importTasks: 1 } });
        await join('xi');
        const other = await join('omicron');
        const release = holdImports(gatekeeper);

        await mediator.receiveMsg(hex('xi'), JSON.stringify({ type: 'batch', relays: [], data: [operation()] }));
        await settle();
        await mediator.receiveMsg(hex('xi'), JSON.stringify({ type: 'queue', relays: [], data: [operation()] }));
        await settle();

        expect(other.ofType('queue')).toHaveLength(0);
        expect(logged(`refusing queue from: ${shortName(hex('xi'))}`)).toBe(true);
        release();
        await settle();
        expect(gatekeeper.importBatch).toHaveBeenCalledTimes(1);
    });

    it('imports many batches in a row while the queue has room', async () => {
        const { join, gatekeeper } = await setup({ limits: { importTasks: 3 } });
        await join('pi');
        const refused = await metric('mediator_refused_batches_total');

        for (let i = 0; i < 10; i++) {
            await mediator.receiveMsg(hex('pi'), JSON.stringify({ type: 'batch', relays: [], data: [operation()] }));
            await settle();
        }

        expect(gatekeeper.importBatch).toHaveBeenCalledTimes(10);
        expect(await metric('mediator_refused_batches_total')).toBe(refused);
    });

    it('forgets the oldest batch seen once it has seen as many as it keeps', async () => {
        const { join, gatekeeper } = await setup({ limits: { batchesSeen: 2 } });
        await join('rho');
        const batches = [1, 2, 3].map(() => JSON.stringify({ type: 'batch', relays: [], data: [operation()] }));

        for (const json of batches) {
            await mediator.receiveMsg(hex('rho'), json);
            await settle();
        }
        expect(gatekeeper.importBatch).toHaveBeenCalledTimes(3);

        // The last two are still seen; the first is imported again.
        await mediator.receiveMsg(hex('rho'), batches[2]);
        await mediator.receiveMsg(hex('rho'), batches[1]);
        await settle();
        expect(gatekeeper.importBatch).toHaveBeenCalledTimes(3);

        await mediator.receiveMsg(hex('rho'), batches[0]);
        await settle();
        expect(gatekeeper.importBatch).toHaveBeenCalledTimes(4);
    });

    it('goes on importing after an empty batch', async () => {
        const { join, gatekeeper } = await setup({ limits: { importTasks: 1 } });
        await join('chi');

        await mediator.receiveMsg(hex('chi'), JSON.stringify({ type: 'batch', relays: [], data: [] }));
        await settle();
        await mediator.receiveMsg(hex('chi'), JSON.stringify({ type: 'batch', relays: [], data: [operation()] }));
        await settle();

        expect(gatekeeper.importBatch).toHaveBeenCalledTimes(1);
    });

    it('keeps the batches it has seen when it refuses one because the import queue is full', async () => {
        const { join, gatekeeper } = await setup({ limits: { batchesSeen: 1, importTasks: 1 } });
        await join('upsilon');
        const release = holdImports(gatekeeper);
        const first = JSON.stringify({ type: 'batch', relays: [], data: [operation()] });
        const second = JSON.stringify({ type: 'batch', relays: [], data: [operation()] });

        await mediator.receiveMsg(hex('upsilon'), first);
        await settle();
        await mediator.receiveMsg(hex('upsilon'), second);
        await settle();
        release();
        await settle();

        // The refused batch did not push the first out of the seen set.
        await mediator.receiveMsg(hex('upsilon'), first);
        await settle();
        expect(gatekeeper.importBatch).toHaveBeenCalledTimes(1);
    });

    it('refuses a message larger than any sender writes before parsing it', async () => {
        const { join, gatekeeper } = await setup();
        await join('phi');
        const parse = jest.spyOn(JSON, 'parse');
        const huge = JSON.stringify({ type: 'batch', relays: [], data: [operation()], pad: 'x'.repeat(3 * MAX_MESSAGE_LENGTH) });
        parse.mockClear();

        await mediator.receiveMsg(hex('phi'), huge);
        await settle();

        expect(parse).not.toHaveBeenCalledWith(huge);
        expect(gatekeeper.importBatch).not.toHaveBeenCalled();
        expect(logged(`refusing a message of ${huge.length} bytes from:`)).toBe(true);
        parse.mockRestore();
    });

    it('closes a connection beyond the most it holds, and accepts the same peer connecting again', async () => {
        const { join, connect } = await setup({ limits: { connections: 2 } });
        await join('sigma');
        await join('tau');
        const refused = await metric('mediator_refused_connections_total');

        const extra = connect('upsilon');
        expect(extra.destroyed).toBe(true);
        expect(extra.listenerCount('error')).toBeGreaterThan(0);
        expect(mediator.connectionInfo[hex('upsilon')]).toBeUndefined();
        expect(await metric('mediator_refused_connections_total')).toBe(refused + 1);

        const again = connect('tau');
        expect(again.destroyed).toBe(false);
        expect(mediator.connectionInfo[hex('tau')].connection).toBe(again);
    });
});

// --- Sync and reconcile ---

describe('sync', () => {
    it('answers a sync with no summary with a full export', async () => {
        const { join, gatekeeper } = await setup();
        const ops = operations(3);
        gatekeeper.getDIDs.mockResolvedValue(['did:cid:a', 'did:cid:b']);
        gatekeeper.exportBatch.mockResolvedValue(ops.map(op => ({ registry: 'local', time: CREATED, operation: op })));
        const conn = await join('mu');
        const full = await metric('mediator_sync_total', { mode: 'full' });
        const exported = await metric('mediator_operations_exported_total');

        await mediator.receiveMsg(hex('mu'), JSON.stringify({ type: 'sync', node: 'mu-node', relays: [] }));
        await settle();

        const [batch] = conn.ofType('batch');
        expect(batch).toMatchObject({ node: 'test-node', relays: [], data: ops });
        expect(gatekeeper.exportBatch).toHaveBeenCalledWith(['did:cid:a', 'did:cid:b']);
        expect(await metric('mediator_sync_total', { mode: 'full' })).toBe(full + 1);
        expect(await metric('mediator_operations_exported_total')).toBe(exported + 3);
        expect(logged(`* sharing db with: ${shortName(hex('mu'))} *`)).toBe(true);
    });

    it('closes a full export to a peer that stops reading', async () => {
        const { join, gatekeeper } = await setup();
        gatekeeper.getDIDs.mockResolvedValue(['did:cid:a']);
        gatekeeper.exportBatch.mockResolvedValue([{ registry: 'local', time: CREATED, operation: operation() }]);
        const conn = await join('nu');
        await settle();
        conn.full = true;
        const before = await metric('mediator_errors_total', { operation: 'export' });

        fakeTimers();
        await mediator.receiveMsg(hex('nu'), JSON.stringify({ type: 'sync', relays: [] }));
        await settle();
        await jest.advanceTimersByTimeAsync(DRAIN_TIMEOUT_MS);
        await settle();

        expect(conn.destroyed).toBe(true);
        expect(await metric('mediator_errors_total', { operation: 'export' })).toBe(before + 1);
        expect(logged(`export to ${shortName(hex('nu'))} stopped after 1 operations: the connection closed or stopped reading`)).toBe(true);
    });

    it('answers a summary equal to its own with sync-done', async () => {
        const heads = { heads: [['did:cid:a', 'heada'], ['did:cid:b', 'headb']] };
        const store = memoryStore({ pending: [], recovered: '2026-01-01T00:00:00.000Z' });
        const { join, gatekeeper } = await setup({ store });
        gatekeeper.listHeads.mockResolvedValue(heads);
        const conn = await join('xi');
        await settle();
        const [offer] = conn.ofType('sync');
        const equal = await metric('mediator_sync_total', { mode: 'equal' });

        // The peer holds the same heads, so its summary is this node's own.
        await mediator.receiveMsg(hex('xi'), JSON.stringify({ ...offer, node: 'xi-node' }));
        await settle();

        expect(conn.ofType('sync-done')).toHaveLength(1);
        expect(await metric('mediator_sync_total', { mode: 'equal' })).toBe(equal + 1);
    });

    it('answers a want with the operations of the DIDs asked for', async () => {
        const { join, gatekeeper } = await setup();
        const ops = operations(2);
        gatekeeper.exportBatch.mockResolvedValue(ops.map(op => ({ registry: 'local', time: CREATED, operation: op })));
        const conn = await join('omicron');
        const answered = await metric('mediator_sync_dids_answered_total');

        await mediator.receiveMsg(hex('omicron'), JSON.stringify({ type: 'want', relays: [], dids: ['did:cid:a', 'did:cid:b'] }));
        await settle();

        expect(gatekeeper.exportBatch).toHaveBeenCalledWith(['did:cid:a', 'did:cid:b']);
        expect(conn.ofType('batch')[0].data).toStrictEqual(ops);
        expect(await metric('mediator_sync_dids_answered_total')).toBe(answered + 2);
    });

    it('asks for the DIDs whose heads differ from a peer\'s digests', async () => {
        const { join, gatekeeper } = await setup();
        gatekeeper.lookupHeads.mockResolvedValue({ heads: [['did:cid:a', 'heada']] });
        const conn = await join('pi');
        const requested = await metric('mediator_sync_dids_requested_total');

        await mediator.receiveMsg(hex('pi'), JSON.stringify({ type: 'digests', relays: [], heads: [['did:cid:a', 'headx'], ['did:cid:b', 'headb']], last: true }));
        await settle();

        expect(gatekeeper.lookupHeads).toHaveBeenCalledWith(['did:cid:a', 'did:cid:b']);
        const [want] = conn.ofType('want');
        expect(want.dids.sort()).toStrictEqual(['did:cid:a', 'did:cid:b']);
        expect(await metric('mediator_sync_dids_requested_total')).toBe(requested + 2);
    });

    it('counts a want that cannot be answered as an export error', async () => {
        const { join, gatekeeper } = await setup();
        gatekeeper.exportBatch.mockRejectedValue(new Error('gatekeeper down'));
        await join('rho');
        const before = await metric('mediator_errors_total', { operation: 'export' });

        await mediator.receiveMsg(hex('rho'), JSON.stringify({ type: 'want', relays: [], dids: ['did:cid:a'] }));
        await settle();

        expect(await metric('mediator_errors_total', { operation: 'export' })).toBe(before + 1);
    });
});

// --- Importing ---

describe('mergeBatch', () => {
    it('does nothing without a batch', async () => {
        const { gatekeeper } = await setup();

        await mediator.mergeBatch(undefined as any);

        expect(gatekeeper.processEvents).not.toHaveBeenCalled();
    });

    it('imports in chunks of 100 and processes once', async () => {
        const { gatekeeper } = await setup();
        const imported = await metric('mediator_operations_imported_total');

        await mediator.mergeBatch(operations(250));

        expect(gatekeeper.importBatch.mock.calls.map(call => call[0].length)).toStrictEqual([100, 100, 50]);
        expect(gatekeeper.processEvents).toHaveBeenCalledTimes(1);
        expect(await metric('mediator_operations_imported_total')).toBe(imported + 250);
    });

    it('tries every chunk and processes before reporting the first failure', async () => {
        const { gatekeeper } = await setup();
        gatekeeper.importBatch
            .mockRejectedValueOnce(new Error('first'))
            .mockRejectedValueOnce(new Error('second'));
        const before = await metric('mediator_errors_total', { operation: 'import' });

        await expect(mediator.mergeBatch(operations(201))).rejects.toThrow('first');

        expect(gatekeeper.importBatch).toHaveBeenCalledTimes(3);
        expect(gatekeeper.processEvents).toHaveBeenCalledTimes(1);
        expect(await metric('mediator_errors_total', { operation: 'import' })).toBe(before + 2);
        expect(logged('importBatch error: Error: first')).toBe(true);
    });
});

// --- Relaying ---

describe('relayMsg', () => {
    it('with wait, resolves once a full peer has drained', async () => {
        const { join } = await setup();
        const conn = await join('sigma');
        await settle();
        conn.full = true;

        let done = false;
        const relayed = mediator.relayMsg({ type: 'ping', time: CREATED, node: 'test-node', relays: [] } as any, { wait: true })
            .then(() => { done = true; });
        await settle();
        expect(done).toBe(false);

        conn.emit('drain');
        await relayed;
        expect(conn.ofType('ping')).toHaveLength(1);
    });

    // A queue message from `origin`, as receiveMsg is given it.
    function gossip(): string {
        return JSON.stringify({ type: 'queue', node: 'origin-node', relays: [], data: [operation()] });
    }

    // The length of the message relayed for it, which adds the origin to `relays`.
    function relayedBytes(json: string): number {
        const msg = JSON.parse(json);
        msg.relays.push(hex('origin'));
        return Buffer.byteLength(JSON.stringify(msg));
    }

    it('holds a bounded backlog for a peer that stops reading and closes it, while other peers keep receiving', async () => {
        const messages = Array.from({ length: 6 }, gossip);
        const size = relayedBytes(messages[0]);
        // Room for the message being written and two more.
        const { join } = await setup({ limits: { relayBytes: 3 * size + 10 } });
        await join('origin');
        const slow = await join('slow');
        const healthy = await join('healthy');
        await settle();
        slow.full = true;
        const closes = await metric('mediator_relay_backlog_closes_total');

        for (const json of messages.slice(0, 3)) {
            // Returns although the slow peer has not drained.
            await mediator.receiveMsg(hex('origin'), json);
        }
        await settle();

        // One message is written to the slow peer; the rest wait.
        expect(slow.ofType('queue')).toHaveLength(1);
        expect(slow.destroyed).toBe(false);
        expect(healthy.ofType('queue')).toHaveLength(3);

        await mediator.receiveMsg(hex('origin'), messages[3]);
        await settle();

        expect(slow.destroyed).toBe(true);
        expect(slow.ofType('queue')).toHaveLength(1);
        expect(await metric('mediator_relay_backlog_closes_total')).toBe(closes + 1);
        expect(logged(`closing connection with: ${shortName(hex('slow'))}`)).toBe(true);
        expect(Object.keys(mediator.connectionInfo)).not.toContain(hex('slow'));

        for (const json of messages.slice(4)) {
            await mediator.receiveMsg(hex('origin'), json);
        }
        await settle();

        expect(healthy.destroyed).toBe(false);
        expect(healthy.ofType('queue').map(msg => msg.data)).toStrictEqual(messages.map(json => JSON.parse(json).data));
    });

    it('writes to a slow peer in order, the ping behind the relays, as it drains', async () => {
        const { join } = await setup();
        await join('origin');
        const slow = await join('slow');
        await settle();
        slow.full = true;
        const messages = Array.from({ length: 3 }, gossip);
        const before = slow.written.length;

        for (const json of messages) {
            await mediator.receiveMsg(hex('origin'), json);
        }
        await mediator.relayMsg({ type: 'ping', time: CREATED, node: 'test-node', relays: [], peers: [] } as any);
        await settle();
        expect(slow.written.length - before).toBe(1);

        for (let i = 0; i < 3; i++) {
            slow.emit('drain');
            await settle();
        }

        const relayed = slow.messages().slice(-4);
        expect(relayed.map(msg => msg.type)).toStrictEqual(['queue', 'queue', 'queue', 'ping']);
        expect(relayed.slice(0, 3).map(msg => msg.data)).toStrictEqual(messages.map(json => JSON.parse(json).data));
        expect(slow.destroyed).toBe(false);

        // The last write also found the buffer full; drain it so that no wait outlives the test.
        slow.full = false;
        slow.emit('drain');
        await settle();
    });

    it('closes a slow peer that does not drain within the timeout', async () => {
        const { join } = await setup();
        await join('origin');
        const slow = await join('slow');
        await settle();
        slow.full = true;

        fakeTimers();
        await mediator.receiveMsg(hex('origin'), gossip());
        await settle();
        expect(slow.destroyed).toBe(false);

        await jest.advanceTimersByTimeAsync(DRAIN_TIMEOUT_MS);
        await settle();
        expect(slow.destroyed).toBe(true);
    });
});

// --- The outbound queue ---

describe('exportLoop', () => {
    it('sends the queue to every peer, holds it until merged, and clears it', async () => {
        const { join, gatekeeper, store } = await setup();
        const conn = await join('tau');
        await settle();
        const queue = operations(2);
        gatekeeper.getQueue.mockResolvedValueOnce(queue);
        // The Gatekeeper's history holds both as hyperswarm receipts once merged.
        gatekeeper.exportDIDs.mockResolvedValue([queue.map(op => ({ registry: 'hyperswarm', time: CREATED, operation: op }))]);
        const order: string[] = [];
        const add = store.add;
        store.add = async held => {
            order.push(`add ${held.length}`);
            await add(held);
        };
        gatekeeper.clearQueue.mockImplementation(async () => {
            order.push('clear');
            return true;
        });

        fakeTimers();
        await mediator.exportLoop();

        expect(gatekeeper.getQueue).toHaveBeenCalledWith('hyperswarm');
        expect(conn.ofType('queue')[0]).toMatchObject({ node: 'test-node', relays: [], data: queue });
        expect(gatekeeper.clearQueue).toHaveBeenCalledWith('hyperswarm', queue);
        // The relayed operations are merged here as this node's own receipts.
        expect(gatekeeper.importBatch).toHaveBeenCalledTimes(1);
        expect(gatekeeper.importBatch.mock.calls[0][0].map((event: any) => event.operation)).toStrictEqual(queue);
        // Both were stored before the queue was cleared, and released once merged.
        expect(order).toStrictEqual(['add 2', 'clear']);
        expect(store.state.pending).toStrictEqual([]);
        expect(mediator.selfMerge.pending).toBe(0);
        expect(logged('hyperswarm queue: sent 2 operations')).toBe(true);
        expect(logged(`export loop waiting ${config.exportInterval}s...`)).toBe(true);

        gatekeeper.getQueue.mockClear();
        await jest.advanceTimersByTimeAsync(config.exportInterval * 1000);
        expect(gatekeeper.getQueue).toHaveBeenCalledTimes(1);
    });

    it('retries held operations at most once a minute when nothing is sent', async () => {
        const { gatekeeper, join } = await setup();
        await join('chi');
        // Processing is busy, so the operation sent stays held after its merge.
        gatekeeper.processEvents.mockResolvedValue({ busy: true, added: 0, merged: 0, rejected: 0, pending: 1 });
        gatekeeper.getQueue.mockResolvedValueOnce([operation()]);

        fakeTimers();
        await mediator.exportLoop();
        expect(gatekeeper.importBatch).toHaveBeenCalledTimes(1);
        expect(mediator.selfMerge.pending).toBe(1);
        gatekeeper.importBatch.mockClear();

        await mediator.exportLoop();
        expect(gatekeeper.importBatch).not.toHaveBeenCalled();

        jest.setSystemTime(Date.now() + 60_000);
        await mediator.exportLoop();
        expect(gatekeeper.importBatch).toHaveBeenCalledTimes(1);
        expect(logged('self-merge:')).toBe(true);
    });

    it('counts an error and keeps running', async () => {
        const { gatekeeper } = await setup();
        gatekeeper.getQueue.mockRejectedValueOnce(new Error('queue unavailable'));
        const before = await metric('mediator_errors_total', { operation: 'export' });

        fakeTimers();
        await mediator.exportLoop();

        expect(await metric('mediator_errors_total', { operation: 'export' })).toBe(before + 1);
        expect(logged('Error in exportLoop: Error: queue unavailable')).toBe(true);
        expect(jest.getTimerCount()).toBe(1);
    });

    it('waits a minute while the import queue is not empty', async () => {
        const { join, gatekeeper } = await setup();
        let release!: () => void;
        gatekeeper.isReady.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(true); }));
        await join('upsilon');
        await mediator.receiveMsg(hex('upsilon'), JSON.stringify({ type: 'batch', relays: [], data: [operation()] }));
        await mediator.receiveMsg(hex('upsilon'), JSON.stringify({ type: 'batch', relays: [], data: [operation()] }));

        fakeTimers();
        await mediator.exportLoop();

        expect(logged('export loop waiting 60s for import queue to clear: 1...')).toBe(true);
        release();
        await settle();
    });
});

describe('recoverReceipts', () => {
    it('restores receipts once', async () => {
        const { gatekeeper } = await setup();
        // main has run the recovery, which found no DIDs.
        expect(mediator.selfMerge.recovered).toBe(true);

        await mediator.recoverReceipts();

        expect(gatekeeper.getDIDs).not.toHaveBeenCalled();
    });

    it('counts a recovery that fails, to run again at the next start', async () => {
        const { gatekeeper } = await setup({ start: false });
        await mediator.selfMerge.load();
        gatekeeper.getDIDs.mockRejectedValueOnce(new Error('gatekeeper down'));
        const before = await metric('mediator_errors_total', { operation: 'recover' });

        await mediator.recoverReceipts();

        expect(mediator.selfMerge.recovered).toBe(false);
        expect(await metric('mediator_errors_total', { operation: 'recover' })).toBe(before + 1);
        expect(logged('self-merge recovery stopped, it runs again at the next start')).toBe(true);
    });
});

// --- The connection loop ---

describe('connectionLoop', () => {
    it('pings its peers with the nodes it knows and lists its IPFS peers', async () => {
        const { join, ipfs } = await setup();
        const conn = await join('phi');
        await settle();
        ipfs.getPeeringPeers.mockResolvedValueOnce([{ ID: 'own-ipfs' }]);

        fakeTimers();
        await mediator.connectionLoop();

        const [ping] = conn.ofType('ping');
        expect(ping).toMatchObject({ node: 'test-node', relays: [], peers: [NODE_DID] });
        expect(logged('IPFS peers: 1')).toBe(true);
        expect(logged('* peer own-ipfs')).toBe(true);
        expect(jest.getTimerCount()).toBe(1);
    });

    it('drops a peer not heard from in three minutes', async () => {
        const { join } = await setup();
        fakeTimers();
        const stale = await join('stale');
        jest.setSystemTime(Date.now() + 3 * 60 * 1000 + 1);
        const fresh = await join('fresh');

        await mediator.checkConnections();

        expect(stale.destroyed).toBe(true);
        expect(fresh.destroyed).toBe(false);
        expect(Object.keys(mediator.connectionInfo)).toStrictEqual([hex('fresh')]);
        expect(logged(`Removing stale connection for: ${shortName(hex('stale'))}`)).toBe(true);
    });

    it('rejoins the topic with no connections', async () => {
        const { swarms } = await setup();

        await mediator.checkConnections();

        expect(swarms).toHaveLength(2);
        expect(logged('No active connections, rejoining the topic...')).toBe(true);
    });

    it('logs an error and runs again in a minute', async () => {
        const { ipfs } = await setup();
        ipfs.getPeeringPeers.mockRejectedValueOnce(new Error('kubo down'));

        fakeTimers();
        await mediator.connectionLoop();

        expect(logged('Error in pingLoop: Error: kubo down')).toBe(true);
        ipfs.getPeeringPeers.mockClear();
        await jest.advanceTimersByTimeAsync(60_000);
        expect(ipfs.getPeeringPeers).toHaveBeenCalledTimes(1);
    });
});
