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

// Two nodes reconciling their heads end with the same accepted histories as two
// nodes exchanging full exports, receipts included: an operation a node already
// held keeps the receipt it was first given.

const quiet = {
    log: (): void => { },
    error: (): void => { },
    time: (): void => { },
    timeEnd: (): void => { },
} as unknown as typeof console;

const cipher = new CipherNode();

interface Node {
    name: string;
    ipfs: MemoryClient;
    gatekeeper: Gatekeeper;
    reconciler: Reconciler<Operation>;
    imports: Promise<unknown>;
}

function node(name: string): Node {
    const ipfs = new MemoryClient();
    const gatekeeper = new Gatekeeper({
        db: new DbJsonMemory(name),
        ipfs,
        console: quiet,
        registries: ['local', 'hyperswarm'],
    });
    const self: Node = { name, ipfs, gatekeeper, imports: Promise.resolve(), reconciler: undefined as unknown as Reconciler<Operation> };
    self.reconciler = new Reconciler<Operation>({
        ready: async () => true,
        listHeads: (after, limit) => gatekeeper.listHeads({ after, limit }),
        lookupHeads: async dids => (await gatekeeper.lookupHeads(dids)).heads,
        exportOperations: async dids => (await gatekeeper.exportBatch(dids)).map(event => event.operation),
        fullExport: async conn => {
            const operations = (await gatekeeper.exportBatch()).map(event => event.operation);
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

function link(a: Node, b: Node): { ab: Connection; ba: Connection } {
    const ab = new Connection();
    const ba = new Connection();
    const deliver = (to: Node, reply: Connection, from: string) => (data: string) => {
        inFlight++;
        setImmediate(() => {
            inFlight--;
            const msg = JSON.parse(data);
            if (msg.type === 'batch') void importOperations(to, msg.data);
            else to.reconciler.receive(reply, from, msg, data.length);
        });
    };
    ab.onWrite = deliver(b, ba, a.name);
    ba.onWrite = deliver(a, ab, b.name);
    return { ab, ba };
}

async function settle(...nodes: Node[]): Promise<void> {
    for (let quiet = 0; quiet < 3;) {
        await new Promise(resolve => setImmediate(resolve));
        await Promise.all(nodes.flatMap(each => [each.reconciler.idle(), each.imports]));
        quiet = inFlight === 0 ? quiet + 1 : 0;
    }
}

async function syncMessage(from: Node, reconcile: boolean): Promise<string> {
    const summary = reconcile ? await from.reconciler.summary() : undefined;
    return JSON.stringify(summary && summary.count > 0 ? { type: 'sync', ...askFor(summary) } : { type: 'sync' });
}

async function exchange(a: Node, b: Node, reconcile: boolean): Promise<void> {
    const { ab, ba } = link(a, b);
    ab.write(await syncMessage(a, reconcile));
    ba.write(await syncMessage(b, reconcile));
    await settle(a, b);
}

// Each DID's accepted events, without the receipt ordinal, which each import
// stamps afresh.
async function histories(of: Node) {
    const dids = (await of.gatekeeper.getDIDs() as string[]).sort();
    const events = await of.gatekeeper.exportDIDs(dids);
    return dids.map((did, i) => [did, events[i].map(({ ordinal: _ordinal, ...event }) => event)]);
}

async function ordinals(of: Node, did: string) {
    return (await of.gatekeeper.exportDID(did)).map(event => event.ordinal);
}

const nodes: Node[] = [];

beforeAll(async () => {
    for (const name of ['reconciled', 'peer', 'exported']) {
        const each = node(`reconcile-signed-${name}`);
        await each.ipfs.start();
        nodes.push(each);
    }
});

afterAll(async () => {
    for (const each of nodes) await each.ipfs.stop();
});

it('reaches the same accepted histories as a full export, keeping the receipts a node already held', async () => {
    const [a, b, c] = nodes;
    const helper = new TestHelper(b.gatekeeper, cipher);

    // B creates agents and updates some of them.
    const agents: { did: string; keypair: EcdsaJwkPair; ops: Operation[] }[] = [];
    for (let n = 0; n < 12; n++) {
        const keypair = cipher.generateRandomJwk();
        const create = await helper.createAgentOp(keypair, { registry: 'hyperswarm' });
        const did = await b.gatekeeper.createDID(create);
        agents.push({ did, keypair, ops: [create] });
    }
    const update = async (agent: typeof agents[number]) => {
        const doc = await b.gatekeeper.resolveDID(agent.did);
        const op = await helper.createUpdateOp(agent.keypair, agent.did, doc);
        expect(await b.gatekeeper.updateDID(op)).toBe(true);
        agent.ops.push(op);
    };
    for (const agent of agents.slice(0, 8)) await update(agent);

    // A and C already hold the first eight agents as they were before those
    // updates, received earlier, and two agents that B does not hold.
    const earlier = agents.slice(0, 8).map(agent => agent.ops[0]);
    const unknown = [
        await helper.createAgentOp(cipher.generateRandomJwk(), { registry: 'hyperswarm' }),
        await helper.createAgentOp(cipher.generateRandomJwk(), { registry: 'hyperswarm' }),
    ];
    for (const holder of [a, c]) await importOperations(holder, [...earlier, ...unknown]);
    for (const agent of agents.slice(4, 8)) await update(agent);
    const before = await ordinals(a, agents[0].did);

    await exchange(a, b, true);
    await exchange(c, b, false);

    const reconciled = await histories(a);
    expect(reconciled).toHaveLength(14);
    expect(reconciled).toStrictEqual(await histories(c));
    // B submitted its own operations, so its receipts are its own; it holds the
    // same operations.
    const operations = (held: Awaited<ReturnType<typeof histories>>) =>
        held.map(([did, events]) => [did, (events as { operation: Operation }[]).map(event => event.operation)]);
    expect(operations(reconciled)).toStrictEqual(operations(await histories(b)));
    // The creation A already held keeps its first receipt.
    expect((await ordinals(a, agents[0].did))[0]).toStrictEqual(before[0]);
    // Equal heads now: a second exchange ends at once.
    const summaries = await Promise.all([a, b].map(each => each.reconciler.summary()));
    expect(Buffer.from(summaries[0]!.root)).toStrictEqual(Buffer.from(summaries[1]!.root));
});
