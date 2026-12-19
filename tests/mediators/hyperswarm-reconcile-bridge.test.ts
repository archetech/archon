import { EventEmitter } from 'node:events';
import CipherNode from '@didcid/cipher/node';
import Gatekeeper from '@didcid/gatekeeper';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory.ts';
import MemoryClient from '@didcid/ipfs/memory';
import type { Operation } from '@didcid/gatekeeper/types';
import type { EcdsaJwkPair } from '@didcid/cipher/types';
import TestHelper from '../gatekeeper/helper.ts';
import { createEvents } from '../../services/mediators/hyperswarm/src/events.ts';
import { Reconciler, askFor } from '../../services/mediators/hyperswarm/src/reconcile.ts';
import { runModel, type ModelExchange, type OperationInfo } from './hyperswarm-reconcile-lean.ts';

// Checks the Hyperswarm head reconciliation against the model in `proofs/sync`
// (#2221). Each case splits signed operations at random between two real
// Gatekeepers, imports each node's share through the ordinary importer, and
// runs the mediator's `Reconciler` in both directions over in-process
// connections, one connection after another until the heads agree.
//
// With imports held until both exchanges of a connection have finished (the
// model's static exchange), the DIDs each node asks for and the operations it
// receives must be exactly those that the Lean definitions `Archon.Sync.wants`
// and `Archon.Sync.answer` compute from the same nodes, read from the
// Gatekeepers before the connection (`hyperswarm-reconcile-lean.ts` runs them
// once, on every such connection of the test run), and each node must then hold
// every operation of the other's accepted histories
// (`Archon.Sync.static_round_complete`). With imports
// applied as batches arrive, each node must hold what the other sent
// (`Archon.Sync.answered_held`). In both, two nodes that each hold the other's
// accepted history of a DID must accept the same one (`Archon.Sync.accepted_agree`),
// and the heads must agree within the number of connections
// `Archon.Sync.connections_converge` allows.

const quiet = {
    log: (): void => { },
    error: (): void => { },
    time: (): void => { },
    timeEnd: (): void => { },
} as unknown as typeof console;

const cipher = new CipherNode();

// mulberry32: a small seeded generator, so that each case is reproducible.
function random(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6D2B79F5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function shuffle<T>(items: T[], next: () => number): T[] {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
}

interface Node {
    name: string;
    db: DbJsonMemory;
    gatekeeper: Gatekeeper;
    reconciler: Reconciler<Operation>;
    imports: Promise<unknown>;
    // Batches held back in a static exchange, in the order they arrived.
    held: Operation[][];
    // The bucket count of this node's last `sync` summary, if it sent one.
    buckets?: number;
    // What this node asked its peer for, and what it was sent.
    wanted: string[];
    received: Operation[];
    // What this node sent in answer to its peer's `want` messages.
    answered: Operation[];
}

const ipfs = new MemoryClient();
let counter = 0;

function node(name: string): Node {
    const db = new DbJsonMemory(`reconcile-bridge-${name}-${counter++}`);
    const gatekeeper = new Gatekeeper({ db, ipfs, console: quiet, registries: ['local', 'hyperswarm'] });
    const self: Node = {
        name, db, gatekeeper, imports: Promise.resolve(), held: [], wanted: [], received: [], answered: [],
        reconciler: undefined as unknown as Reconciler<Operation>,
    };
    self.reconciler = new Reconciler<Operation>({
        ready: async () => true,
        listHeads: (after, limit) => gatekeeper.listHeads({ after, limit }),
        lookupHeads: async dids => (await gatekeeper.lookupHeads(dids)).heads,
        exportOperations: async dids => {
            const operations = (await gatekeeper.exportBatch(dids)).map(event => event.operation);
            self.answered.push(...operations);
            return operations;
        },
        fullExport: async conn => {
            const operations = (await gatekeeper.exportBatch()).map(event => event.operation);
            self.answered.push(...operations);
            if (operations.length) conn.write(JSON.stringify({ type: 'batch', data: operations }));
        },
        message: (type, fields) => JSON.stringify({ type, ...fields }),
        encodeBatch: operations => JSON.stringify({ type: 'batch', data: operations }),
        onBatch: () => { },
        onSync: () => { },
        onRequested: () => { },
        onAnswered: () => { },
        log: () => { },
    });
    return self;
}

// What the mediator does with a `batch`: wrap each operation in a new
// `hyperswarm` event, import them, and process.
function importOperations(to: Node, operations: Operation[]): Promise<unknown> {
    to.imports = to.imports.then(async () => {
        await to.gatekeeper.importBatch(createEvents(operations));
        await to.gatekeeper.processEvents();
    });
    return to.imports;
}

class Connection extends EventEmitter {
    destroyed = false;
    onWrite?: (data: string) => void;

    write(data: string): boolean {
        this.onWrite?.(data);
        return true;
    }

    destroy(): void {
        this.destroyed = true;
        this.emit('close');
    }
}

let inFlight = 0;

function link(a: Node, b: Node, hold: boolean): { ab: Connection; ba: Connection } {
    const ab = new Connection();
    const ba = new Connection();
    const deliver = (to: Node, reply: Connection, from: string) => (data: string) => {
        inFlight++;
        setImmediate(() => {
            inFlight--;
            const msg = JSON.parse(data);
            if (msg.type === 'batch') {
                to.received.push(...msg.data);
                if (hold) to.held.push(msg.data);
                else void importOperations(to, msg.data);
            }
            else to.reconciler.receive(reply, from, msg, data.length);
        });
    };
    ab.onWrite = data => {
        const msg = JSON.parse(data);
        if (msg.type === 'want') a.wanted.push(...msg.dids);
        deliver(b, ba, a.name)(data);
    };
    ba.onWrite = data => {
        const msg = JSON.parse(data);
        if (msg.type === 'want') b.wanted.push(...msg.dids);
        deliver(a, ab, b.name)(data);
    };
    return { ab, ba };
}

async function settle(...nodes: Node[]): Promise<void> {
    for (let still = 0; still < 3;) {
        await new Promise(resolve => setImmediate(resolve));
        await Promise.all(nodes.flatMap(each => [each.reconciler.idle(), each.imports]));
        still = inFlight === 0 ? still + 1 : 0;
    }
}

async function syncMessage(from: Node): Promise<string> {
    const summary = await from.reconciler.summary();
    from.buckets = summary && summary.count > 0 ? summary.buckets : undefined;
    return JSON.stringify(summary && summary.count > 0 ? { type: 'sync', ...askFor(summary) } : { type: 'sync' });
}

// One connection: each node sends `sync`, and both exchanges run to the end.
// With `hold`, batches are imported only after both exchanges have finished.
async function round(a: Node, b: Node, hold: boolean): Promise<void> {
    for (const each of [a, b]) {
        each.held = [];
        each.wanted = [];
        each.received = [];
        each.answered = [];
    }
    const { ab, ba } = link(a, b, hold);
    const [fromA, fromB] = [await syncMessage(a), await syncMessage(b)];
    ab.write(fromA);
    ba.write(fromB);
    await settle(a, b);
    if (hold) {
        for (const each of [a, b]) {
            for (const batch of each.held) await importOperations(each, batch);
        }
        await settle(a, b);
    }
}

const cids = new Map<string, string>();
// The DID and predecessor of every operation a node has held, by CID.
const info = new Map<string, OperationInfo>();

async function cidOf(operation: Operation): Promise<string> {
    const key = JSON.stringify(operation);
    let cid = cids.get(key);
    if (!cid) {
        cid = await source.generateCID(operation);
        cids.set(key, cid);
    }
    return cid;
}

async function noted(did: string, operation: Operation): Promise<string> {
    const cid = await cidOf(operation);
    info.set(cid, { did, previd: operation.previd });
    return cid;
}

interface State {
    heads: Map<string, string>;
    // The CIDs of each DID's accepted history, oldest first.
    histories: Map<string, string[]>;
    // Every operation the node holds as evidence: its candidate journal.
    evidence: Set<string>;
}

async function stateOf(of: Node): Promise<State> {
    const heads = new Map<string, string>();
    let after: string | undefined;
    do {
        const page = await of.gatekeeper.listHeads({ after });
        for (const [did, head] of page.heads) heads.set(did, head);
        after = page.next;
    } while (after);

    const dids = [...heads.keys()];
    const events = await of.gatekeeper.exportDIDs(dids);
    const histories = new Map<string, string[]>();
    for (const [i, did] of dids.entries()) {
        histories.set(did, await Promise.all(events[i].map(event => noted(did, event.operation))));
    }

    const evidence = new Set<string>();
    for (const [did, candidates] of Object.entries(await of.db.getCandidates())) {
        for (const event of candidates) evidence.add(await noted(did, event.operation));
    }
    return { heads, histories, evidence };
}

// What the reconciler did in one static exchange, to be compared with the Lean
// definitions once every exchange of the run has been recorded.
interface Observation {
    // The DIDs asked for, without repeats, and how many were asked for in all.
    wanted: string[];
    wantedCount: number;
    // The CIDs of the operations received, without repeats.
    received: string[];
}

const exchanges: ModelExchange[] = [];
const observations = new Map<string, Observation>();

// Records a connection between `a` and `b`, which held `before` when it opened.
async function observe(label: string, a: Node, b: Node, before: State[]): Promise<void> {
    const side = (state: State, of: Node) => ({
        node: { dids: [...state.heads.keys()], histories: state.histories, evidence: state.evidence },
        buckets: of.buckets,
    });
    exchanges.push({ label, a: side(before[0], a), b: side(before[1], b) });
    for (const [me, key] of [[a, 'a'], [b, 'b']] as const) {
        observations.set(`${label}/${key}`, {
            wanted: [...new Set(me.wanted)].sort(),
            wantedCount: me.wanted.length,
            received: [...new Set(await Promise.all(me.received.map(cidOf)))].sort(),
        });
    }
}

const accepted = (state: State) => new Set([...state.histories.values()].flat());

// Two nodes that each hold every operation of the other's accepted history of a
// DID accept the same history of it (`Archon.Sync.accepted_agree`).
function expectAgreement(x: State, y: State): void {
    for (const did of new Set([...x.heads.keys(), ...y.heads.keys()])) {
        const mine = x.histories.get(did) ?? [];
        const theirs = y.histories.get(did) ?? [];
        if (theirs.every(cid => x.evidence.has(cid)) && mine.every(cid => y.evidence.has(cid))) {
            expect(x.heads.get(did)).toBe(y.heads.get(did));
        }
    }
}

// The number of connections after which `Archon.Sync.connections_converge`
// says the heads agree: twice the operations the two nodes hold.
const bound = (x: State, y: State) => 2 * (x.evidence.size + y.evidence.size);
const missing = (from: Set<string>, held: Set<string>) => [...from].filter(cid => !held.has(cid)).sort();
const sameHeads = (x: State, y: State) =>
    x.heads.size === y.heads.size && [...x.heads].every(([did, head]) => y.heads.get(did) === head);

let source: Gatekeeper;
let helper: TestHelper;

beforeAll(async () => {
    await ipfs.start();
    source = new Gatekeeper({ db: new DbJsonMemory('reconcile-bridge-source'), ipfs, console: quiet, registries: ['local', 'hyperswarm'] });
    helper = new TestHelper(source, cipher);
});

afterAll(async () => {
    await ipfs.stop();
});

interface Pool {
    operations: Operation[];
    // The CID of each operation's predecessor, by the operation's CID.
    parent: Map<string, string | undefined>;
}

// Agents whose updates form random trees: linear chains, competing siblings,
// and children of either. Every operation is validly signed by its agent.
async function pool(next: () => number, agents: number): Promise<Pool> {
    const operations: Operation[] = [];
    const parent = new Map<string, string | undefined>();

    for (let n = 0; n < agents; n++) {
        const keypair: EcdsaJwkPair = cipher.generateRandomJwk();
        const create = await helper.createAgentOp(keypair, { registry: 'hyperswarm' });
        const did = await source.createDID(create);
        const genesis = await source.resolveDID(did);
        const root = await cidOf(create);
        operations.push(create);
        parent.set(root, undefined);

        let frontier = [root];
        for (let depth = 0; depth < 3 && frontier.length; depth++) {
            const children: string[] = [];
            for (const previd of frontier) {
                const count = next() < 0.25 ? 0 : next() < 0.6 ? 1 : 2;
                for (let k = 0; k < count; k++) {
                    const doc = { ...genesis, didDocumentData: { branch: `${n}-${depth}-${k}-${previd.slice(-6)}` } };
                    const op = await helper.createUpdateOp(keypair, did, doc, { mockPrevid: previd });
                    const cid = await cidOf(op);
                    operations.push(op);
                    parent.set(cid, previd);
                    children.push(cid);
                }
            }
            frontier = children;
        }
    }
    return { operations, parent };
}

// Gives each operation to A, to B, to both or to neither, and imports each
// node's share in a random order, in a few batches, through the ordinary importer.
async function split(next: () => number, operations: Operation[], a: Node, b: Node): Promise<void> {
    const shares: [Operation[], Operation[]] = [[], []];
    for (const operation of operations) {
        const r = next();
        if (r < 0.35) shares[0].push(operation);
        else if (r < 0.7) shares[1].push(operation);
        else if (r < 0.9) { shares[0].push(operation); shares[1].push(operation); }
    }
    for (const [i, to] of [a, b].entries()) {
        const order = shuffle(shares[i], next);
        for (let start = 0; start < order.length; start += 4) {
            await importOperations(to, order.slice(start, start + 4));
        }
    }
}

const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144, 233];

describe('head reconciliation against the model', () => {
    const rounds: number[] = [];

    it.each(SEEDS)('static exchange, seed %i: every accepted operation held', async seed => {
        const next = random(seed);
        const { operations } = await pool(next, 6);
        const a = node(`a${seed}`);
        const b = node(`b${seed}`);
        await split(next, operations, a, b);

        let before = [await stateOf(a), await stateOf(b)];
        const limit = bound(before[0], before[1]);
        let count = 0;

        // A connection at a time, until the heads agree.
        while (!sameHeads(before[0], before[1])) {
            expect(++count).toBeLessThanOrEqual(limit);
            await round(a, b, true);
            await observe(`static-${seed}-${count}`, a, b, before);
            const after = [await stateOf(a), await stateOf(b)];

            for (const [me, peer, i] of [[a, b, 0], [b, a, 1]] as const) {
                const mine = before[i];
                const theirs = before[1 - i];
                const received = new Set(await Promise.all(me.received.map(cidOf)));
                expect(new Set(await Promise.all(peer.answered.map(cidOf)))).toStrictEqual(received);

                // Every operation of the peer's accepted histories is now held.
                expect(missing(accepted(theirs), after[i].evidence)).toStrictEqual([]);
                // Nothing held before is lost.
                expect(missing(mine.evidence, after[i].evidence)).toStrictEqual([]);
            }
            expectAgreement(after[0], after[1]);
            before = after;
        }
        rounds.push(count);
    });

    afterAll(() => {
        // Every case ended with equal heads, and some needed more than one
        // connection (`Archon.Sync.one_round_heads_differ`).
        expect(rounds).toHaveLength(SEEDS.length);
        expect(Math.max(...rounds)).toBeGreaterThan(1);
    });

    it.each(SEEDS)('interleaved exchange, seed %i: each node holds what the other sent', async seed => {
        const next = random(seed * 7919);
        const { operations } = await pool(next, 6);
        const a = node(`ia${seed}`);
        const b = node(`ib${seed}`);
        await split(next, operations, a, b);

        let before = [await stateOf(a), await stateOf(b)];
        const limit = bound(before[0], before[1]);
        let count = 0;

        while (!sameHeads(before[0], before[1])) {
            expect(++count).toBeLessThanOrEqual(limit);
            await round(a, b, false);
            const after = [await stateOf(a), await stateOf(b)];

            for (const [peer, i] of [[b, 0], [a, 1]] as const) {
                // Everything the peer sent is held.
                const answered = new Set(await Promise.all(peer.answered.map(cidOf)));
                expect(missing(answered, after[i].evidence)).toStrictEqual([]);
                // An operation of the peer's starting accepted histories that is
                // not held here is one the peer itself no longer accepts.
                const peerAccepts = accepted(after[1 - i]);
                for (const cid of missing(accepted(before[1 - i]), after[i].evidence)) {
                    expect(after[1 - i].evidence.has(cid)).toBe(true);
                    expect(peerAccepts.has(cid)).toBe(false);
                }
                expect(missing(before[i].evidence, after[i].evidence)).toStrictEqual([]);
            }
            expectAgreement(after[0], after[1]);
            before = after;
        }
    });
});

// A node holds evidence it does not accept: B holds an update `d` whose
// predecessor `ca` it lacks. A holds `ca`. One complete round gives each node
// every operation of the other's accepted histories, and still leaves B
// accepting `g, ca, d` while A accepts `g, ca` and lacks `d`, because `d` was
// not in B's accepted history when B answered. The next connection sends it
// (`Archon.Sync.one_round_heads_differ`, `Archon.Sync.second_round_heads_agree`).
it('one round does not make the heads agree when a node holds an operation it does not accept', async () => {
    const keypair = cipher.generateRandomJwk();
    const create = await helper.createAgentOp(keypair, { registry: 'hyperswarm' });
    const did = await source.createDID(create);
    const genesis = await source.resolveDID(did);
    const g = await cidOf(create);

    // Two competing updates of the creation; `ca` is the one with the smaller CID.
    const first = await helper.createUpdateOp(keypair, did, { ...genesis, didDocumentData: { n: 1 } }, { mockPrevid: g });
    const second = await helper.createUpdateOp(keypair, did, { ...genesis, didDocumentData: { n: 2 } }, { mockPrevid: g });
    const [ca, cb] = (await cidOf(first)) < (await cidOf(second)) ? [first, second] : [second, first];
    const d = await helper.createUpdateOp(keypair, did, { ...genesis, didDocumentData: { n: 3 } }, { mockPrevid: await cidOf(ca) });

    const a = node('minimal-a');
    const b = node('minimal-b');
    await importOperations(a, [create, ca]);
    await importOperations(b, [create, cb, d]);

    const before = [await stateOf(a), await stateOf(b)];
    expect(before[1].histories.get(did)).toStrictEqual([g, await cidOf(cb)]);
    expect(before[1].evidence.has(await cidOf(d))).toBe(true);

    await round(a, b, true);
    await observe('minimal-1', a, b, before);
    const after = [await stateOf(a), await stateOf(b)];
    expect(missing(accepted(before[1]), after[0].evidence)).toStrictEqual([]);
    expect(missing(accepted(before[0]), after[1].evidence)).toStrictEqual([]);
    expect(after[0].histories.get(did)).toStrictEqual([g, await cidOf(ca)]);
    expect(after[1].histories.get(did)).toStrictEqual([g, await cidOf(ca), await cidOf(d)]);
    expect(after[0].evidence.has(await cidOf(d))).toBe(false);

    await round(a, b, true);
    await observe('minimal-2', a, b, after);
    const again = [await stateOf(a), await stateOf(b)];
    expect(sameHeads(again[0], again[1])).toBe(true);
    expect(again[0].histories.get(did)).toStrictEqual([g, await cidOf(ca), await cidOf(d)]);
});

// Garbage collection clears the deferred queue, but `d` stays in B's candidate
// journal, so it is accepted once `ca` arrives, as without collection.
it('keeps a journaled operation that garbage collection removed from the deferred queue', async () => {
    const keypair = cipher.generateRandomJwk();
    const create = await helper.createAgentOp(keypair, { registry: 'hyperswarm' });
    const did = await source.createDID(create);
    const genesis = await source.resolveDID(did);
    const g = await cidOf(create);
    const ca = await helper.createUpdateOp(keypair, did, { ...genesis, didDocumentData: { n: 1 } }, { mockPrevid: g });
    const d = await helper.createUpdateOp(keypair, did, { ...genesis, didDocumentData: { n: 2 } }, { mockPrevid: await cidOf(ca) });

    const a = node('collected-a');
    const b = node('collected-b');
    await importOperations(a, [create, ca]);
    await importOperations(b, [create, d]);
    expect((await b.gatekeeper.processEvents()).pending).toBe(1);
    await b.gatekeeper.verifyDb({ chatty: false });
    expect((await b.gatekeeper.processEvents()).pending).toBe(0);
    expect((await stateOf(b)).evidence.has(await cidOf(d))).toBe(true);

    const before = [await stateOf(a), await stateOf(b)];
    await round(a, b, true);
    await observe('collected-1', a, b, before);
    expect((await stateOf(b)).histories.get(did)).toStrictEqual([g, await cidOf(ca), await cidOf(d)]);
});

// Every static exchange recorded above, against the Lean definitions run once on
// the nodes as they stood when each connection opened: the DIDs each node asked
// for are `Archon.Sync.wants` (none without a summary or with equal roots), and
// the operations it received are `Archon.Sync.answer`. It needs the Lean
// toolchain, so it runs where ARCHON_SYNC_LEAN is set, as in the head
// reconciliation proof workflow.
const withLean = process.env.ARCHON_SYNC_LEAN ? it : it.skip;
withLean('asks for and sends exactly what the Lean definitions compute', () => {
    // At least one connection for each seed, two for the minimal case and one
    // for the garbage-collection case.
    expect(exchanges.length).toBeGreaterThanOrEqual(SEEDS.length + 3);
    const results = runModel(exchanges, info);
    expect(results.size).toBe(observations.size);
    for (const [label, observed] of observations) {
        const result = results.get(label);
        expect({ label, result: result && { valid: result.valid, requested: result.requested.length } })
            .toStrictEqual({ label, result: { valid: true, requested: observed.wantedCount } });
        expect({ label, wanted: observed.wanted }).toStrictEqual({ label, wanted: [...result!.requested].sort() });
        expect({ label, received: observed.received }).toStrictEqual({ label, received: [...new Set(result!.transferred)].sort() });
    }
}, 120_000);
