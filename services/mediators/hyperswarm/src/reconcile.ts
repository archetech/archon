// Reconciling heads with a peer, so that only the DIDs whose histories differ are exchanged (#1991).
//
// A node that connects sends `sync` with a summary of its heads: the bucket
// count, the number of DIDs, the root and each bucket's digest. The peer computes
// its own buckets with that count. Equal roots end the exchange with `sync-done`.
// Otherwise the peer lists its `[did, head]` pairs in the buckets that differ, in
// `digests` messages, and the node asks for the DIDs whose heads differ or that it
// lacks with `want`, which the peer answers with ordinary `batch` messages. Neither
// side keeps any state between messages: a peer that goes quiet leaves nothing
// waiting. A `sync` without a usable summary is answered with a full export of
// every operation.
//
// Work goes on two serial queues. The outbound queue answers `sync` and `want`,
// and lists one page of heads at a time, putting the next page back at its end, so
// a `want` that arrives meanwhile is answered before the listing goes on. The
// inbound queue compares each `digests` message with this node's own heads, so it
// never waits behind an outbound listing. What waits on both queues for one
// connection is bounded; past the bound, the connection is closed, and the next
// connection compares again.

import {
    Head,
    Summary,
    bucketOf,
    sentDigest,
    summarize,
    toBase64,
    validBucketCount,
} from './buckets.js';
import { MAX_MESSAGE_LENGTH, WritableConnection, send, sendOperations } from './share.js';

/** What may wait on the queues for one connection before it is closed. */
export const MAX_QUEUED_BYTES = 64 * 1024 * 1024;
/** Heads read from the Gatekeeper at a time; the route answers at most this many. */
export const HEADS_PAGE = 10_000;
/** DIDs asked for in one `want` message. */
export const MAX_WANT = 1000;

export type SyncMode = 'full' | 'reconciled' | 'equal';

export interface ReconcileDeps<Op> {
    /** Whether this node's Gatekeeper is ready. */
    ready(): Promise<boolean>;
    /** A page of this node's heads, after the given DID, in ascending DID order. */
    listHeads(after: string | undefined, limit: number): Promise<{ heads: Head[]; next?: string }>;
    /** This node's heads of these DIDs (at most 10,000), for those that have one. */
    lookupHeads(dids: string[]): Promise<Head[]>;
    /** The operations of these DIDs. */
    exportOperations(dids: string[]): Promise<Op[]>;
    /** Sends the peer every operation, as an old mediator answers `sync`. */
    fullExport(conn: WritableConnection, peer: string): Promise<void>;
    /** A message of this type with these fields, as JSON. */
    message(type: string, fields: Record<string, unknown>): string;
    /** The `batch` message that carries these operations. */
    encodeBatch(operations: Op[]): string;
    /** Called after a `batch` message carrying this many operations was written. */
    onBatch(count: number, length: number): void;
    /** How a peer's `sync` was answered. */
    onSync(mode: SyncMode): void;
    /** This node asked a peer for this many DIDs. */
    onRequested(dids: number): void;
    /** This node answered a peer's request for this many DIDs with this many operations. */
    onAnswered(dids: number, operations: number): void;
    /** A task for a peer failed; it is logged, and the peer's connection is closed. */
    onError?(error: unknown): void;
    log(message: string): void;
}

export interface ReconcileOptions {
    maxQueuedBytes?: number;
    maxMessageLength?: number;
    headsPage?: number;
    timeoutMs?: number;
}

interface Task {
    conn: WritableConnection;
    bytes: number;
    run(): Promise<void>;
}

// One item at a time, in order. The bytes a task stands for count against its
// connection until it starts.
class SerialQueue {
    private tasks: Task[] = [];
    private running = false;
    private idleWaiters: (() => void)[] = [];
    private readonly queued = new Map<WritableConnection, number>();

    constructor(private readonly failed: (error: unknown, conn: WritableConnection) => void) { }

    get length(): number {
        return this.tasks.length;
    }

    /** Bytes of the tasks waiting for this connection. */
    bytes(conn: WritableConnection): number {
        return this.queued.get(conn) ?? 0;
    }

    get busy(): boolean {
        return this.running;
    }

    push(task: Task): void {
        this.queued.set(task.conn, this.bytes(task.conn) + task.bytes);
        this.tasks.push(task);
        void this.next();
    }

    /** Removes the tasks of this connection. */
    drop(conn: WritableConnection): void {
        this.tasks = this.tasks.filter(task => task.conn !== conn);
        this.queued.delete(conn);
    }

    /** Resolves when nothing is queued or running. */
    idle(): Promise<void> {
        if (!this.running && this.tasks.length === 0) return Promise.resolve();
        return new Promise(resolve => this.idleWaiters.push(resolve));
    }

    private async next(): Promise<void> {
        if (this.running) return;
        this.running = true;

        let task: Task | undefined;
        while ((task = this.tasks.shift())) {
            const left = this.bytes(task.conn) - task.bytes;
            if (left > 0) this.queued.set(task.conn, left);
            else this.queued.delete(task.conn);
            if (task.conn.destroyed) continue;
            try {
                await task.run();
            }
            catch (error) {
                this.failed(error, task.conn);
            }
        }

        this.running = false;
        for (const resolve of this.idleWaiters.splice(0)) resolve();
    }
}

// A canonical base64 encoding of 32 bytes, and of 16.
const ROOT = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;
const DIGEST = /^[A-Za-z0-9+/]{21}[AQgw]==$/;
// A DID as Archon writes one, and a CID string.
const DID = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$/;
const CID = /^[A-Za-z0-9]+$/;
const MAX_DID_LENGTH = 256;
const MAX_CID_LENGTH = 256;

export const isDid = (value: unknown): value is string =>
    typeof value === 'string' && value.length <= MAX_DID_LENGTH && DID.test(value);

const isCid = (value: unknown): value is string =>
    typeof value === 'string' && value.length <= MAX_CID_LENGTH && CID.test(value);

export interface Ask {
    buckets: number;
    count: number;
    root: string;
    digests: string[];
}

/**
 * The summary in a peer's `sync`, or nothing when it has none this node can use:
 * no `reconcile`, no DIDs, a bucket count these rules do not produce, or digests
 * that do not match it. Such a `sync` is answered with a full export.
 */
export function parseAsk(msg: Record<string, unknown>): Ask | undefined {
    const { reconcile, buckets, count, root, digests } = msg;

    if (reconcile !== 1) return undefined;
    if (!Number.isSafeInteger(count) || (count as number) < 1) return undefined;
    if (!validBucketCount(buckets)) return undefined;
    if (typeof root !== 'string' || !ROOT.test(root)) return undefined;
    if (!Array.isArray(digests) || digests.length !== buckets) return undefined;
    if (!digests.every(digest => typeof digest === 'string' && DIGEST.test(digest))) return undefined;

    return { buckets, count: count as number, root, digests: digests as string[] };
}

/** The heads in a peer's `digests` message, or nothing when it is malformed. */
export function parseDigests(msg: Record<string, unknown>): { heads: Head[]; last: boolean } | undefined {
    const { heads, last } = msg;

    if (!Array.isArray(heads)) return undefined;
    if (last !== undefined && typeof last !== 'boolean') return undefined;
    if (!heads.every(entry => Array.isArray(entry) && entry.length === 2 && isDid(entry[0]) && isCid(entry[1]))) return undefined;

    return { heads: heads as Head[], last: last === true };
}

/** The DIDs in a peer's `want` message, or nothing when it is malformed. */
export function parseWant(msg: Record<string, unknown>): string[] | undefined {
    const { dids } = msg;

    if (!Array.isArray(dids) || dids.length === 0 || dids.length > MAX_WANT) return undefined;
    if (!dids.every(isDid)) return undefined;

    return [...new Set(dids as string[])];
}

/** The `sync` fields that carry this summary. */
export function askFor(summary: Summary): Ask & { reconcile: 1 } {
    return {
        reconcile: 1,
        buckets: summary.buckets,
        count: summary.count,
        root: toBase64(summary.root),
        digests: summary.digests.map(sentDigest),
    };
}

export class Reconciler<Op> {
    private readonly outbound: SerialQueue;
    private readonly inbound: SerialQueue;
    private headRead: Promise<void> = Promise.resolve();
    // Connections whose `sync` has been answered or is being answered. A node
    // sends `sync` once per connection, so a second one is ignored; otherwise a
    // peer could start listings that hold state outside the per-connection limit.
    private readonly synced = new WeakSet<WritableConnection>();
    private readonly maxQueuedBytes: number;
    private readonly maxMessageLength: number;
    private readonly headsPage: number;
    private readonly timeoutMs?: number;

    constructor(private readonly deps: ReconcileDeps<Op>, options: ReconcileOptions = {}) {
        this.maxQueuedBytes = options.maxQueuedBytes ?? MAX_QUEUED_BYTES;
        this.maxMessageLength = options.maxMessageLength ?? MAX_MESSAGE_LENGTH;
        this.headsPage = options.headsPage ?? HEADS_PAGE;
        this.timeoutMs = options.timeoutMs;

        // A failed exchange cannot resume, since `sync` is sent only when a
        // connection opens. Closing the connection lets the peers reconnect and
        // start a new one.
        const failed = (error: unknown, conn: WritableConnection) => {
            deps.onError?.(error);
            deps.log(`reconcile error, closing the connection: ${error}`);
            this.drop(conn);
            conn.destroy();
        };
        this.outbound = new SerialQueue(failed);
        this.inbound = new SerialQueue(failed);
    }

    /** Tasks waiting on the outbound and inbound queues. */
    get waiting(): { outbound: number; inbound: number } {
        return { outbound: this.outbound.length, inbound: this.inbound.length };
    }

    /** Bytes waiting on the queues for this connection. */
    queuedBytes(conn: WritableConnection): { outbound: number; inbound: number } {
        return { outbound: this.outbound.bytes(conn), inbound: this.inbound.bytes(conn) };
    }

    /** Resolves when both queues are empty and idle. */
    async idle(): Promise<void> {
        while (this.outbound.busy || this.outbound.length || this.inbound.busy || this.inbound.length) {
            await Promise.all([this.outbound.idle(), this.inbound.idle()]);
        }
    }

    /** Forgets what waits for a connection that has closed. */
    drop(conn: WritableConnection): void {
        this.outbound.drop(conn);
        this.inbound.drop(conn);
    }

    /**
     * This node's summary, for its own `sync`, or nothing when its Gatekeeper
     * cannot list heads. A `sync` without one asks for a full export.
     */
    async summary(): Promise<Summary | undefined> {
        try {
            return summarize(await this.allHeads());
        }
        catch (error) {
            this.deps.log(`reconcile: heads not available, asking for a full export: ${error}`);
            return undefined;
        }
    }

    /**
     * The fields this node's `sync` carries: a summary of its heads, or none, which
     * asks the peer for a full export. A node offers a summary only once the
     * receipts it lost before it kept its self-merges durably are restored
     * (`recovered`), since reconciling compares operations and not receipts, and
     * only when it holds any DID.
     */
    async offer(recovered: boolean): Promise<Partial<Ask & { reconcile: 1 }>> {
        if (!recovered) return {};
        const summary = await this.summary();
        return summary && summary.count > 0 ? askFor(summary) : {};
    }

    /**
     * Handles a `sync`, `digests`, `want` or `sync-done` message from a peer, and
     * returns false for any other type. `bytes` is the message's length.
     */
    receive(conn: WritableConnection, peer: string, msg: Record<string, unknown>, bytes: number): boolean {
        switch (msg.type) {
        case 'sync':
            if (this.synced.has(conn)) {
                this.deps.log(`reconcile: ignoring a repeated sync from ${peer}`);
                return true;
            }
            this.synced.add(conn);
            this.enqueue(this.outbound, { conn, bytes, run: () => this.answerSync(conn, peer, msg) });
            return true;

        case 'digests': {
            const digests = parseDigests(msg);
            if (!digests) {
                this.deps.log(`reconcile: ignoring a malformed digests message from ${peer}`);
                return true;
            }
            this.enqueue(this.inbound, { conn, bytes, run: () => this.compare(conn, peer, digests.heads, digests.last) });
            return true;
        }

        case 'want': {
            const dids = parseWant(msg);
            if (!dids) {
                this.deps.log(`reconcile: ignoring a malformed want message from ${peer}`);
                return true;
            }
            this.enqueue(this.outbound, { conn, bytes, run: () => this.answerWant(conn, peer, dids) });
            return true;
        }

        case 'sync-done':
            this.deps.log(`reconcile: ${peer} holds the same heads`);
            return true;

        default:
            return false;
        }
    }

    private enqueue(queue: SerialQueue, task: Task): void {
        if (task.conn.destroyed) return;

        const { outbound, inbound } = this.queuedBytes(task.conn);

        if (outbound + inbound + task.bytes > this.maxQueuedBytes) {
            this.deps.log(`reconcile: more than ${this.maxQueuedBytes} bytes wait for one peer, closing the connection`);
            this.drop(task.conn);
            task.conn.destroy();
            return;
        }

        queue.push(task);
    }

    // One read of heads runs at a time, whatever it is for.
    private withHeadRead<T>(read: () => Promise<T>): Promise<T> {
        const result = this.headRead.then(read);
        // The barrier holds no result, so a summary's heads are not kept while idle.
        this.headRead = result.then(() => undefined, () => undefined);
        return result;
    }

    private headsPageAfter(after: string | undefined): Promise<{ heads: Head[]; next?: string }> {
        return this.withHeadRead(() => this.deps.listHeads(after, this.headsPage));
    }

    private allHeads(): Promise<Head[]> {
        return this.withHeadRead(async () => {
            const heads: Head[] = [];
            let after: string | undefined;
            do {
                const page = await this.deps.listHeads(after, this.headsPage);
                heads.push(...page.heads);
                after = page.next;
            } while (after);
            return heads;
        });
    }

    private async answerSync(conn: WritableConnection, peer: string, msg: Record<string, unknown>): Promise<void> {
        if (!(await this.deps.ready())) return;

        const ask = parseAsk(msg);
        let mine: Summary | undefined;

        if (ask) {
            try {
                mine = summarize(await this.allHeads(), ask.buckets);
            }
            catch (error) {
                this.deps.log(`reconcile: heads not available, sending ${peer} a full export: ${error}`);
            }
        }

        if (!ask || !mine) {
            this.deps.onSync('full');
            await this.deps.fullExport(conn, peer);
            return;
        }

        if (toBase64(mine.root) === ask.root) {
            this.deps.onSync('equal');
            await send(conn, this.deps.message('sync-done', {}), this.timeoutMs);
            return;
        }

        // Only the numbers of the buckets that differ are kept, not the heads.
        const differing = new Set<number>();
        mine.digests.forEach((digest, bucket) => {
            if (sentDigest(digest) !== ask.digests[bucket]) differing.add(bucket);
        });
        mine = undefined;

        this.deps.onSync('reconciled');
        this.deps.log(`reconcile: ${differing.size} of ${ask.buckets} buckets differ from ${peer}`);
        this.enqueue(this.outbound, { conn, bytes: 0, run: () => this.list(conn, peer, ask.buckets, differing, undefined) });
    }

    // Lists one page of heads in the differing buckets, then puts the next page
    // back at the end of the queue.
    private async list(conn: WritableConnection, peer: string, buckets: number, differing: Set<number>, after: string | undefined): Promise<void> {
        const page = await this.headsPageAfter(after);
        const heads = page.heads.filter(([did]) => differing.has(bucketOf(did, buckets)));
        const last = !page.next;

        if (!(await this.sendDigests(conn, heads, last)) || last) return;

        // Only the cursor waits on the queue, not the page.
        const next = page.next;
        this.enqueue(this.outbound, { conn, bytes: 0, run: () => this.list(conn, peer, buckets, differing, next) });
    }

    private async sendDigests(conn: WritableConnection, heads: Head[], last: boolean): Promise<boolean> {
        if (heads.length === 0 && !last) return true;

        const limit = this.maxMessageLength - 1024;
        let part: Head[] = [];
        let length = 0;

        for (const head of heads) {
            const size = head[0].length + head[1].length + 8;
            if (part.length && length + size > limit) {
                if (!(await send(conn, this.deps.message('digests', { heads: part }), this.timeoutMs))) return false;
                part = [];
                length = 0;
            }
            part.push(head);
            length += size;
        }

        return send(conn, this.deps.message('digests', last ? { heads: part, last: true } : { heads: part }), this.timeoutMs);
    }

    // Asks the peer for the listed DIDs whose heads differ here or that this node
    // does not hold.
    private async compare(conn: WritableConnection, peer: string, heads: Head[], last: boolean): Promise<void> {
        const mine = new Map<string, string>();
        const dids = [...new Set(heads.map(([did]) => did))];

        for (let i = 0; i < dids.length; i += HEADS_PAGE) {
            for (const [did, head] of await this.deps.lookupHeads(dids.slice(i, i + HEADS_PAGE))) {
                mine.set(did, head);
            }
        }

        const wanted = [...new Set(heads.filter(([did, head]) => mine.get(did) !== head).map(([did]) => did))];

        for (let i = 0; i < wanted.length; i += MAX_WANT) {
            const part = wanted.slice(i, i + MAX_WANT);
            if (!(await send(conn, this.deps.message('want', { dids: part }), this.timeoutMs))) return;
            this.deps.onRequested(part.length);
        }

        if (last) this.deps.log(`reconcile: ${peer} finished listing its heads`);
    }

    private async answerWant(conn: WritableConnection, peer: string, dids: string[]): Promise<void> {
        const operations = await this.deps.exportOperations(dids);
        let sent = 0;

        if (operations.length) {
            const result = await sendOperations(conn, operations, {
                getDIDs: async () => [],
                exportOperations: async () => [],
                encode: ops => this.deps.encodeBatch(ops),
                onSent: (count, length) => this.deps.onBatch(count, length),
                log: message => this.deps.log(message),
                timeoutMs: this.timeoutMs,
            });
            sent = result.sent;
        }

        this.deps.onAnswered(dids.length, sent);
        this.deps.log(`reconcile: sent ${peer} ${sent} operations of ${dids.length} DIDs`);
    }
}

