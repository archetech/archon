// Runs vectors written by tests/convergence/differential.mjs through ordinary
// TypeScript Gatekeeper ingress and compares every DID with the Lean model's
// result. Skipped unless ARCHON_CONVERGENCE_DIFFERENTIAL names a vector file.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import Gatekeeper from '@didcid/gatekeeper';
import DbJson from '@didcid/gatekeeper/db/json.ts';
import MemoryClient from '@didcid/ipfs/memory';
import type { GatekeeperEvent } from '@didcid/gatekeeper/types';

type Stage = { name: string; orders: number[][]; results: Record<string, unknown> };
type Vector = { seed: number; did: string; controllers: { did: string }[]; events: GatekeeperEvent[]; stages: Stage[];
    blocks: { registry: string; block: { height: number; hash: string; time: number } }[] };
type Mismatch = { seed: number; stages: string[]; order: number; phase: string; did: string; expected: unknown; observed: unknown };

const path = process.env.ARCHON_CONVERGENCE_DIFFERENTIAL;
const vectors: Vector[] = path ? JSON.parse(readFileSync(path, 'utf8')) : [];
const unanchored = (registry: string) => ['local', 'hyperswarm', 'pin'].includes(registry);

async function observe(gatekeeper: Gatekeeper, db: DbJson, did: string) {
    const resolved = await gatekeeper.resolveDID(did, { verify: true });
    const history = await db.getEvents(did);
    const receiptView = [];
    let expected = history[0]?.operation.registration?.registry;
    for (const [index, event] of history.entries()) {
        const matching = event.registry === expected;
        if (index && !matching) break;
        receiptView.push({ operation: event.opid, matching, cutoff: !matching
            ? { kind: 'unconfirmed' } : unanchored(event.registry)
                ? { kind: 'unanchored', registry: event.registry, time: Date.parse(event.time) }
                : { kind: 'chain', registry: event.registry, ordinal: event.ordinal,
                    time: Date.parse(event.time), registration: !!event.registration } });
        expected = event.operation.doc?.didDocumentRegistration?.registry ?? expected;
    }
    const found = resolved.didResolutionMetadata?.error !== 'notFound';
    return JSON.parse(JSON.stringify({
        history: history.map(event => event.opid),
        components: found ? { didDocument: resolved.didDocument, didDocumentData: resolved.didDocumentData,
            didDocumentRegistration: resolved.didDocumentRegistration } : null,
        deactivated: !!resolved.didDocumentMetadata?.deactivated,
        receiptView,
    }));
}

// Each stage alone, and all stages in sequence so later evidence reaches a node
// that has already processed the earlier stage.
const scenarios = vectors.flatMap(vector => [...vector.stages.map(stage => [stage]), ...(vector.stages.length > 1 ? [vector.stages] : [])]
    .map(stages => ({ vector, stages, label: `seed ${vector.seed} ${stages.map(stage => stage.name).join('+')}` })));
const mismatches: Mismatch[] = [];
let checks = 0;

afterAll(() => {
    if (process.env.ARCHON_CONVERGENCE_DIFFERENTIAL_REPORT) {
        writeFileSync(process.env.ARCHON_CONVERGENCE_DIFFERENTIAL_REPORT, JSON.stringify({ checks, mismatches }));
    }
});

const cases = scenarios.length ? it.each(scenarios) : it.skip.each([{ label: 'needs ARCHON_CONVERGENCE_DIFFERENTIAL' }] as typeof scenarios);

cases('matches the Lean protocol model: $label', async ({ vector, stages }) => {
    const found: Mismatch[] = [];
    for (let order = 0; order < stages[0].orders.length; order++) {
        const folder = mkdtempSync(join(tmpdir(), 'archon-differential-'));
        let db = new DbJson('differential', folder);
        const ipfs = new MemoryClient();
        let gatekeeper = new Gatekeeper({ db, ipfs });
        await db.start();
        try {
            for (const { registry, block } of vector.blocks) await gatekeeper.addBlock(registry, block);
            for (const stage of stages) {
                for (const [position, index] of stage.orders[order].entries()) {
                    const event = structuredClone(vector.events[index]);
                    // A relayed copy without chain metadata is refused; deliver it
                    // before or after the complete receipt.
                    const weak = structuredClone(event);
                    delete weak.registration;
                    const copies = event.registration && !unanchored(event.registry)
                        ? ((position + order) % 2 ? [event, weak] : [weak, event]) : [event];
                    for (const copy of copies) {
                        await gatekeeper.importBatch([copy]);
                        await gatekeeper.processEvents();
                    }
                }
                for (const phase of ['initial', 'repeat', 'restart']) {
                    if (phase === 'repeat') {
                        await gatekeeper.importBatch(stage.orders[order].slice().reverse().map(i => structuredClone(vector.events[i])));
                        await gatekeeper.processEvents();
                    }
                    if (phase === 'restart') {
                        await db.stop(); db = new DbJson('differential', folder); await db.start();
                        gatekeeper = new Gatekeeper({ db, ipfs });
                    }
                    for (const did of [vector.did, ...vector.controllers.map(c => c.did)]) {
                        const observed = await observe(gatekeeper, db, did);
                        checks++;
                        if (!isDeepStrictEqual(observed, stage.results[did])) {
                            found.push({ seed: vector.seed, stages: stages.map(s => s.name), order, phase, did, expected: stage.results[did], observed });
                        }
                    }
                }
            }
        } finally { await db.stop(); rmSync(folder, { recursive: true, force: true }); }
    }
    mismatches.push(...found);
    expect(found).toEqual([]);
}, 600000);
