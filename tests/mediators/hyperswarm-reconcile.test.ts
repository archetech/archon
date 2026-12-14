import { createHash } from 'crypto';
import { EventEmitter } from 'node:events';
import { Head } from '../../services/mediators/hyperswarm/src/buckets.ts';
import {
    MAX_WANT,
    ReconcileOptions,
    Reconciler,
    SyncMode,
    parseAsk,
    parseDigests,
    parseWant,
} from '../../services/mediators/hyperswarm/src/reconcile.ts';

// A node in these tests holds, for each DID, a set of operations, and accepts
// every operation it is sent; its head for a DID is a hash of that set. That is
// enough to tell when two nodes hold the same operations, which is all the
// exchange decides.
interface Op { did: string; id: string }

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const did = (n: number) => `did:cid:bagaa${sha("did " + n).slice(0, 40)}`;

// Behaves as a Hyperswarm connection does: every write is queued, `write`
// reports false while the connection is full, and 'drain' follows when it empties.
class Connection extends EventEmitter {
    destroyed = false;
    full = false;
    written: Record<string, unknown>[] = [];
    onWrite?: (data: string) => void;

    write(data: string): boolean {
        this.written.push(JSON.parse(data));
        this.onWrite?.(data);
        return !this.full;
    }

    destroy(): void {
        if (!this.destroyed) {
            this.destroyed = true;
            this.emit('close');
        }
    }

    sent(type: string) {
        return this.written.filter(message => message.type === type);
    }
}

class Node {
    readonly ops = new Map<string, Set<string>>();
    readonly reconciler: Reconciler<Op>;
    readonly synced: SyncMode[] = [];
    requested = 0;
    answered = { dids: 0, operations: 0 };
    headReads = 0;
    maxHeadReads = 0;
    lookups = 0;
    maxLookups = 0;
    exports = 0;
    maxExports = 0;
    headsDelay = 0;
    noHeads = false;
    legacy = false;
    deaf = false;
    listHeadsCalls = 0;
    blockReady?: Promise<void>;

    failLookups = false;
    failExport = false;

    constructor(readonly name: string, options: ReconcileOptions = {}, onError?: (error: unknown) => void) {
        this.reconciler = new Reconciler<Op>({
            ready: async () => { await this.blockReady; return true; },
            listHeads: async (after, limit) => {
                this.listHeadsCalls++;
                this.maxHeadReads = Math.max(this.maxHeadReads, ++this.headReads);
                try {
                    // A request to the Gatekeeper lets other events run.
                    await new Promise(resolve => this.headsDelay ? setTimeout(resolve, this.headsDelay) : setImmediate(resolve));
                    if (this.noHeads) throw new Error('404 Not Found');
                    const heads = this.heads().filter(([d]) => after === undefined || d > after);
                    const page = heads.slice(0, limit);
                    return heads.length > limit ? { heads: page, next: page[page.length - 1][0] } : { heads: page };
                }
                finally {
                    this.headReads--;
                }
            },
            lookupHeads: async dids => {
                if (this.failLookups) throw new Error('Gatekeeper unavailable');
                this.maxLookups = Math.max(this.maxLookups, ++this.lookups);
                await new Promise(resolve => setImmediate(resolve));
                this.lookups--;
                return dids.filter(d => this.ops.has(d)).map(d => [d, this.headOf(d)] as Head);
            },
            exportOperations: async dids => {
                this.maxExports = Math.max(this.maxExports, ++this.exports);
                await new Promise(resolve => setImmediate(resolve));
                this.exports--;
                return dids.flatMap(d => [...this.ops.get(d) ?? []].map(id => ({ did: d, id })));
            },
            fullExport: async conn => {
                if (this.failExport) throw new Error('Gatekeeper unavailable');
                const all = [...this.ops].flatMap(([d, ids]) => [...ids].map(id => ({ did: d, id })));
                if (all.length) conn.write(JSON.stringify({ type: 'batch', data: all }));
            },
            message: (type, fields) => JSON.stringify({ type, ...fields }),
            encodeBatch: operations => JSON.stringify({ type: 'batch', data: operations }),
            onBatch: () => { },
            onSync: mode => this.synced.push(mode),
            onRequested: dids => { this.requested += dids; },
            onAnswered: (dids, operations) => {
                this.answered.dids += dids;
                this.answered.operations += operations;
            },
            onError,
            log: () => { },
        }, options);
    }

    add(d: string, ...ids: string[]): this {
        const set = this.ops.get(d) ?? new Set<string>();
        ids.forEach(id => set.add(id));
        this.ops.set(d, set);
        return this;
    }

    headOf(d: string): string {
        return sha([...this.ops.get(d)!].sort().join(',')).slice(0, 46);
    }

    heads(): Head[] {
        return [...this.ops.keys()].sort().map(d => [d, this.headOf(d)] as Head);
    }

    // What this node does with a message from a peer, as the mediator does.
    receive(conn: Connection, from: string, data: string): void {
        const msg = JSON.parse(data);
        if (this.deaf) return;
        if (msg.type === 'batch') {
            for (const op of msg.data as Op[]) this.add(op.did, op.id);
            return;
        }
        if (this.legacy) {
            if (msg.type === 'sync') void this.reconciler['deps'].fullExport(conn, from);
            return;
        }
        this.reconciler.receive(conn, from, msg, data.length);
    }

    // The `sync` this node sends when it connects.
    async syncMessage(): Promise<string> {
        if (this.legacy) return JSON.stringify({ type: 'sync' });
        return JSON.stringify({ type: 'sync', ...await this.reconciler.offer(true) });
    }
}

let inFlight = 0;

// Connects two nodes: what each writes is delivered to the other on a later turn.
function link(a: Node, b: Node): { ab: Connection; ba: Connection } {
    const ab = new Connection();
    const ba = new Connection();
    const deliver = (to: Node, reply: Connection, from: string) => (data: string) => {
        inFlight++;
        setImmediate(() => {
            inFlight--;
            to.receive(reply, from, data);
        });
    };
    ab.onWrite = deliver(b, ba, a.name);
    ba.onWrite = deliver(a, ab, b.name);
    return { ab, ba };
}

async function settle(...nodes: Node[]): Promise<void> {
    for (let quiet = 0; quiet < 3;) {
        await new Promise(resolve => setImmediate(resolve));
        await Promise.all(nodes.map(node => node.reconciler.idle()));
        quiet = inFlight === 0 ? quiet + 1 : 0;
    }
}

// Both nodes send their `sync` when they connect, and the exchange runs to its end.
async function exchange(a: Node, b: Node) {
    const conns = link(a, b);
    conns.ab.write(await a.syncMessage());
    conns.ba.write(await b.syncMessage());
    await settle(a, b);
    return conns;
}

const same = (a: Node, b: Node) => expect(a.heads()).toStrictEqual(b.heads());

function common(count: number, ...nodes: Node[]) {
    for (let n = 0; n < count; n++) {
        for (const node of nodes) node.add(did(n), `create ${n}`);
    }
}

beforeEach(() => {
    inFlight = 0;
});

describe('the exchange', () => {
    it('ends with sync-done when the roots are equal', async () => {
        const a = new Node('a');
        const b = new Node('b');
        common(500, a, b);

        const { ab, ba } = await exchange(a, b);

        expect(a.synced).toStrictEqual(['equal']);
        expect(b.synced).toStrictEqual(['equal']);
        for (const conn of [ab, ba]) {
            expect(conn.written.map(message => message.type)).toStrictEqual(['sync', 'sync-done']);
        }
    });

    it('sends only the DIDs whose heads differ', async () => {
        const a = new Node('a');
        const b = new Node('b');
        common(500, a, b);
        b.add(did(3), 'update 3').add(did(40), 'update 40').add(did(41), 'update 41');

        const { ba } = await exchange(a, b);

        same(a, b);
        expect(b.synced).toStrictEqual(['reconciled']);
        expect(a.requested).toBe(3);
        expect(b.answered).toStrictEqual({ dids: 3, operations: 6 });
        expect(ba.sent('batch').flatMap(message => message.data as Op[])).toHaveLength(6);
        // The heads show only that the two differ, so B asks for A's three too.
        expect(b.requested).toBe(3);
    });

    it('fetches a scattered backlog without exporting everything', async () => {
        const a = new Node('a');
        const b = new Node('b');
        common(3000, a, b);
        for (let n = 0; n < 3000; n += 10) b.add(did(n), `update ${n}`);

        await exchange(a, b);

        same(a, b);
        expect(a.requested).toBe(300);
        expect(b.answered.operations).toBe(600);
    });

    it('exchanges divergent branches of one DID both ways', async () => {
        const a = new Node('a');
        const b = new Node('b');
        common(300, a, b);
        a.add(did(7), 'from a');
        b.add(did(7), 'from b');
        a.add(did(9999), 'only on a');

        await exchange(a, b);

        same(a, b);
        expect([...a.ops.get(did(7))!].sort()).toStrictEqual(['create 7', 'from a', 'from b']);
        expect(a.requested).toBe(1);
        expect(b.requested).toBe(2);
    });

    it('gives a new node a full export', async () => {
        const a = new Node('a');
        const b = new Node('b');
        common(200, b);

        const { ab } = await exchange(a, b);

        expect(ab.written[0]).toStrictEqual({ type: 'sync' });
        expect(b.synced).toStrictEqual(['full']);
        same(a, b);
    });

    it('answers a plain sync with a full export', async () => {
        const a = new Node('a');
        const b = new Node('b');
        common(50, b);
        const { ab } = link(a, b);

        ab.write(JSON.stringify({ type: 'sync' }));
        await settle(a, b);

        expect(b.synced).toStrictEqual(['full']);
        same(a, b);
    });

    it('takes a full export from a peer that ignores reconcile', async () => {
        const a = new Node('a');
        const b = new Node('b');
        b.legacy = true;
        common(100, a, b);
        b.add(did(5), 'update 5');

        const { ab } = await exchange(a, b);

        expect(ab.written[0]).toMatchObject({ type: 'sync', reconcile: 1 });
        same(a, b);
    });

    it('holds nothing for a peer that goes quiet after its sync', async () => {
        const a = new Node('a', { headsPage: 20 });
        const b = new Node('b', { headsPage: 20 });
        common(200, a, b);
        for (let n = 0; n < 200; n += 3) b.add(did(n), `update ${n}`);
        const { ab, ba } = link(a, b);
        a.deaf = true;

        ab.write(await a.syncMessage());
        await settle(a, b);

        const listed = ba.sent('digests');
        expect(listed.length).toBeGreaterThan(1);
        expect(listed[listed.length - 1].last).toBe(true);
        expect(listed.slice(0, -1).every(message => message.last === undefined)).toBe(true);
        expect(b.reconciler.waiting).toStrictEqual({ outbound: 0, inbound: 0 });
        expect(b.reconciler.queuedBytes(ba)).toStrictEqual({ outbound: 0, inbound: 0 });
    });

    it.each([
        ['a bucket count that is not a power of two', (ask: Record<string, unknown>) => ({ ...ask, buckets: 300 })],
        ['too few buckets', (ask: Record<string, unknown>) => ({ ...ask, buckets: 128, digests: (ask.digests as string[]).slice(0, 128) })],
        ['the wrong number of digests', (ask: Record<string, unknown>) => ({ ...ask, digests: (ask.digests as string[]).slice(1) })],
        ['a malformed digest', (ask: Record<string, unknown>) => ({ ...ask, digests: ['not base64!', ...(ask.digests as string[]).slice(1)] })],
        ['a malformed root', (ask: Record<string, unknown>) => ({ ...ask, root: 'AAAA' })],
        ['no DIDs', (ask: Record<string, unknown>) => ({ ...ask, count: 0 })],
    ])('answers a sync with %s with a full export', async (_name, spoil) => {
        const a = new Node('a');
        const b = new Node('b');
        common(50, a, b);
        b.add(did(1), 'update 1');
        const { ab } = link(a, b);

        ab.write(JSON.stringify(spoil(JSON.parse(await a.syncMessage()))));
        await settle(a, b);

        expect(b.synced).toStrictEqual(['full']);
        same(a, b);
    });

    it('falls back to a full export where the Gatekeeper has no heads route', async () => {
        const a = new Node('a');
        const b = new Node('b');
        common(40, a, b);
        b.add(did(2), 'update 2');
        a.noHeads = true;

        const { ab } = await exchange(a, b);

        // A cannot summarize, so it asks for a full export, and answers B's
        // summary with one too.
        expect(ab.written[0]).toStrictEqual({ type: 'sync' });
        expect(b.synced).toStrictEqual(['full']);
        expect(a.synced).toStrictEqual(['full']);
    });

    it('stops listing when the connection drops', async () => {
        const a = new Node('a', { headsPage: 10 });
        const b = new Node('b', { headsPage: 10 });
        common(300, a, b);
        for (let n = 0; n < 300; n++) b.add(did(n), `update ${n}`);
        const { ab, ba } = link(a, b);
        a.deaf = true;
        let listed = 0;
        const deliver = ba.onWrite!;
        ba.onWrite = data => {
            deliver(data);
            if (JSON.parse(data).type === 'digests' && ++listed === 2) ba.destroy();
        };

        ab.write(await a.syncMessage());
        await settle(a, b);

        // The summary's reads, then two pages before the drop.
        expect(b.listHeadsCalls).toBe(30 + 2);
        expect(ba.sent('digests')).toHaveLength(2);
        expect(b.reconciler.waiting).toStrictEqual({ outbound: 0, inbound: 0 });
    });

    it('answers want messages one at a time, and stops when a peer does not read', async () => {
        const b = new Node('b', { timeoutMs: 50 });
        common(10, b);
        const conn = new Connection();
        conn.full = true;

        for (let n = 0; n < 5; n++) {
            b.reconciler.receive(conn, 'a', { type: 'want', dids: [did(n * 2), did(n * 2 + 1)] }, 100);
        }
        await b.reconciler.idle();

        expect(b.maxExports).toBe(1);
        expect(conn.destroyed).toBe(true);
        // The first answer was written and never taken; the rest were dropped.
        expect(conn.sent('batch')).toHaveLength(1);
        expect(b.answered.dids).toBe(2);
    });

    it('compares a listing split over many digests messages one at a time', async () => {
        const a = new Node('a', { headsPage: 10 });
        const b = new Node('b', { headsPage: 10 });
        common(400, a, b);
        for (let n = 0; n < 400; n += 2) b.add(did(n), `update ${n}`);

        const { ba } = await exchange(a, b);

        expect(ba.sent('digests').length).toBeGreaterThan(10);
        expect(a.maxLookups).toBe(1);
        expect(a.requested).toBe(200);
        same(a, b);
    });

    it('runs one read of heads at a time under a burst of sync and digests messages', async () => {
        const b = new Node('b', { headsPage: 25 });
        b.headsDelay = 5;
        common(100, b);
        const summary = new Node('a').add(did(0), 'other');
        const ask = await summary.syncMessage();
        const conns = Array.from({ length: 4 }, () => new Connection());

        const own = b.reconciler.summary();
        for (const conn of conns) {
            b.reconciler.receive(conn, 'peer', JSON.parse(ask), ask.length);
            b.reconciler.receive(conn, 'peer', { type: 'digests', heads: [[did(1), 'abc']] }, 50);
        }
        await own;
        await b.reconciler.idle();

        expect(b.maxHeadReads).toBe(1);
        for (const conn of conns) {
            expect(conn.sent('digests').at(-1)?.last).toBe(true);
            expect(conn.sent('want')).toHaveLength(1);
        }
    });

    it('closes a connection whose queued messages pass the limit, and holds nothing more for it', async () => {
        const b = new Node('b', { maxQueuedBytes: 1000 });
        common(10, b);
        let release = () => { };
        b.blockReady = new Promise(resolve => { release = resolve; });
        const conn = new Connection();
        const other = new Connection();

        // The first sync waits for the Gatekeeper; what follows waits behind it.
        b.reconciler.receive(other, 'other', { type: 'sync' }, 10);
        for (let n = 0; n < 5; n++) {
            b.reconciler.receive(conn, 'a', { type: 'want', dids: [did(n)] }, 300);
        }

        expect(conn.destroyed).toBe(true);
        expect(b.reconciler.queuedBytes(conn)).toStrictEqual({ outbound: 0, inbound: 0 });
        expect(b.reconciler.waiting.outbound).toBe(0);

        release();
        await b.reconciler.idle();
        expect(conn.written).toHaveLength(0);
        expect(b.synced).toStrictEqual(['full']);
    });

    it('lets two peers list every head to each other at once, answering wants between pages', async () => {
        // Each listing is about 100 KB, larger than the per-connection limit.
        const options = { headsPage: 50, maxMessageLength: 4096, maxQueuedBytes: 16 * 1024 };
        const a = new Node('a', options);
        const b = new Node('b', options);
        for (let n = 0; n < 1000; n++) {
            a.add(did(n), `a ${n}`);
            b.add(did(n), `b ${n}`);
        }
        let most = 0;
        const conns = link(a, b);
        // What A writes reaches B, where it waits under B's connection to A.
        const watch = (conn: Connection, node: Node, reply: Connection) => {
            const deliver = conn.onWrite!;
            conn.onWrite = data => {
                deliver(data);
                setImmediate(() => { most = Math.max(most, node.reconciler.queuedBytes(reply).outbound); });
            };
        };
        watch(conns.ab, b, conns.ba);
        watch(conns.ba, a, conns.ab);

        conns.ab.write(await a.syncMessage());
        conns.ba.write(await b.syncMessage());
        await settle(a, b);

        same(a, b);
        expect(conns.ab.destroyed || conns.ba.destroyed).toBe(false);
        expect(a.requested).toBe(1000);
        expect(b.requested).toBe(1000);
        // The listing is about 100 KB each way. A want waits behind at most one
        // page of it, so what waits is the wants for the page just sent and for
        // the one being read: two pages' worth (100 DIDs, about 6 KB), whatever
        // the length of the listing.
        const page = 50 * (did(0).length + 3) + 100;
        expect(most).toBeGreaterThan(0);
        expect(most).toBeLessThan(2 * page);
    });

    it('serves several peers listings with one read of heads at a time', async () => {
        const b = new Node('b', { headsPage: 20 });
        common(300, b);
        for (let n = 0; n < 300; n++) b.add(did(n), `update ${n}`);
        const peers = Array.from({ length: 4 }, (_, i) => new Node(`a${i}`, { headsPage: 20 }));
        for (const peer of peers) {
            common(300, peer);
            peer.deaf = true;
        }

        const links = await Promise.all(peers.map(async peer => {
            const conns = link(peer, b);
            conns.ab.write(await peer.syncMessage());
            return conns;
        }));
        await settle(b, ...peers);

        expect(b.maxHeadReads).toBe(1);
        for (const { ba } of links) {
            expect(ba.sent('digests').at(-1)?.last).toBe(true);
            expect(ba.sent('digests').flatMap(message => message.heads as Head[])).toHaveLength(300);
        }
    });
});

describe('offer', () => {
    it('offers a summary only after the receipts are restored, and only with DIDs', async () => {
        const empty = new Node('a');
        const held = new Node('b');
        common(10, held);

        expect(await held.reconciler.offer(false)).toStrictEqual({});
        expect(await empty.reconciler.offer(true)).toStrictEqual({});
        expect(await held.reconciler.offer(true)).toMatchObject({ reconcile: 1, buckets: 256, count: 10 });

        held.noHeads = true;
        expect(await held.reconciler.offer(true)).toStrictEqual({});
    });
});

describe('parsing peer messages', () => {
    it('reads a want of up to 1,000 DIDs and refuses anything else', () => {
        expect(parseWant({ dids: [did(1), did(1), did(2)] })).toStrictEqual([did(1), did(2)]);
        expect(parseWant({ dids: Array.from({ length: MAX_WANT }, (_, n) => did(n)) })).toHaveLength(MAX_WANT);
        for (const dids of [undefined, [], 'did:cid:x', Array.from({ length: MAX_WANT + 1 }, (_, n) => did(n)), ['not a did'], [42], [`did:cid:${'x'.repeat(300)}`], ['did:cid:a b']]) {
            expect(parseWant({ dids })).toBeUndefined();
        }
    });

    it('reads digests of [did, head] pairs and refuses anything else', () => {
        expect(parseDigests({ heads: [[did(1), 'bafy1']], last: true })).toStrictEqual({ heads: [[did(1), 'bafy1']], last: true });
        expect(parseDigests({ heads: [] })).toStrictEqual({ heads: [], last: false });
        for (const msg of [{}, { heads: 'x' }, { heads: [[did(1)]] }, { heads: [[did(1), 'bad cid']] }, { heads: [['x', 'bafy']] }, { heads: [], last: 'yes' }, { heads: [[did(1), 'b', 'c']] }]) {
            expect(parseDigests(msg)).toBeUndefined();
        }
    });

    it('reads a summary only with every field in its shape', async () => {
        const node = new Node('a');
        common(10, node);
        const ask = JSON.parse(await node.syncMessage());

        expect(parseAsk(ask)).toMatchObject({ buckets: 256, count: 10 });
        expect(parseAsk({ ...ask, reconcile: 2 })).toBeUndefined();
        expect(parseAsk({ ...ask, count: -1 })).toBeUndefined();
        expect(parseAsk({ ...ask, count: 1.5 })).toBeUndefined();
        expect(parseAsk({ ...ask, digests: 'x' })).toBeUndefined();
        expect(parseAsk({ ...ask, digests: [...ask.digests.slice(1), 42] })).toBeUndefined();
    });

    it('closes the connection of a failed task, and goes on with other peers', async () => {
        const errors: unknown[] = [];
        const b = new Node('b', {}, error => errors.push(error));
        common(10, b);
        b.failLookups = true;
        const failing = new Connection();
        const other = new Connection();

        b.reconciler.receive(failing, 'a', { type: 'digests', heads: [[did(1), 'abc']] }, 50);
        b.reconciler.receive(failing, 'a', { type: 'want', dids: [did(2)] }, 50);
        b.reconciler.receive(other, 'c', { type: 'want', dids: [did(3)] }, 50);
        await b.reconciler.idle();

        expect(errors).toHaveLength(1);
        expect(failing.destroyed).toBe(true);
        expect(failing.written).toHaveLength(0);
        expect(b.reconciler.queuedBytes(failing)).toStrictEqual({ outbound: 0, inbound: 0 });
        expect(other.destroyed).toBe(false);
        expect(other.sent('batch')).toHaveLength(1);
    });

    it('closes the connection when a full export fails', async () => {
        const errors: unknown[] = [];
        const b = new Node('b', {}, error => errors.push(error));
        common(10, b);
        b.failExport = true;
        const conn = new Connection();

        b.reconciler.receive(conn, 'a', { type: 'sync' }, 10);
        b.reconciler.receive(conn, 'a', { type: 'want', dids: [did(1)] }, 50);
        await b.reconciler.idle();

        expect(b.synced).toStrictEqual(['full']);
        expect(errors).toHaveLength(1);
        expect(conn.destroyed).toBe(true);
        expect(conn.written).toHaveLength(0);
    });

    it('answers one sync per connection', async () => {
        const a = new Node('a', { headsPage: 10 });
        const b = new Node('b', { headsPage: 10 });
        common(100, a, b);
        for (let n = 0; n < 100; n++) b.add(did(n), `update ${n}`);
        const ask = await a.syncMessage();
        const conn = new Connection();

        for (let n = 0; n < 5; n++) b.reconciler.receive(conn, 'a', JSON.parse(ask), ask.length);
        await b.reconciler.idle();

        expect(b.synced).toStrictEqual(['reconciled']);
        expect(conn.sent('digests').filter(message => message.last)).toHaveLength(1);
        expect(conn.sent('digests').flatMap(message => message.heads as Head[])).toHaveLength(100);

        // A new connection from the same peer is answered again.
        const again = new Connection();
        b.reconciler.receive(again, 'a', JSON.parse(ask), ask.length);
        await b.reconciler.idle();
        expect(b.synced).toStrictEqual(['reconciled', 'reconciled']);
    });

    it('keeps no heads once a read of them has finished', async () => {
        const b = new Node('b');
        common(10, b);

        expect((await b.reconciler.summary())?.count).toBe(10);

        await expect((b.reconciler as unknown as { headRead: Promise<unknown> }).headRead).resolves.toBeUndefined();
    });

    it('ignores a malformed digests or want message without failing', async () => {
        const b = new Node('b');
        const conn = new Connection();

        expect(b.reconciler.receive(conn, 'a', { type: 'digests', heads: [['x']] }, 10)).toBe(true);
        expect(b.reconciler.receive(conn, 'a', { type: 'want', dids: 'all' }, 10)).toBe(true);
        expect(b.reconciler.receive(conn, 'a', { type: 'ping' }, 10)).toBe(false);
        await b.reconciler.idle();

        expect(conn.written).toHaveLength(0);
        expect(b.reconciler.waiting).toStrictEqual({ outbound: 0, inbound: 0 });
    });
});
