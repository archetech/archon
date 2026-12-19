// Randomized differential check of both Gatekeepers against the Lean protocol
// model. Each case is a seeded random signed history (random-protocol-vectors.mjs)
// delivered in several orders. The Lean model's result for every DID is the
// expectation; the TypeScript and Rust ports run the same events through
// ordinary ingress, repeat import and restart, and every difference fails.
//
//   node tests/convergence/differential.mjs --seed 1234 --cases 20
//   node tests/convergence/differential.mjs --seconds 600
//   node tests/convergence/differential.mjs --replay failing-case.json
//
// A failing case is shrunk by removing evidence while the same port still
// disagrees, and written to --out with the command that replays it.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { assetGraph, assetScenario } from './asset-model.mjs';
import { randomProtocolVector } from './random-protocol-vectors.mjs';
import { runProtocolModel } from '../../proofs/agent-convergence/run-protocol-model.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const { values: args } = parseArgs({ options: {
    seed: { type: 'string' }, cases: { type: 'string' }, seconds: { type: 'string' },
    batch: { type: 'string', default: '10' }, ports: { type: 'string', default: 'typescript,rust' },
    replay: { type: 'string' }, out: { type: 'string' }, jobs: { type: 'string', default: '4' },
    'no-shrink': { type: 'boolean', default: false }, 'keep-going': { type: 'boolean', default: false },
} });
const ports = args.ports.split(',').filter(Boolean);
const out = resolve(args.out ?? mkdtempSync(join(tmpdir(), 'archon-differential-out-')));
mkdirSync(out, { recursive: true });
const log = message => console.log(`[differential] ${message}`);

// Expectations from the JS mirror are needed only because the bridge generators
// check them; the comparison below uses the Lean result.
function prepare(vector) {
    const graph = assetGraph(vector);
    vector.stages = vector.stages.map(stage => {
        const { expected, components, deactivated } = assetScenario(vector, graph, stage.evidence);
        return { ...stage, expected, components, deactivated };
    });
    return vector;
}

// Fill stage.results from Lean; report any Lean run outside the theorem's
// domain, out of fuel, or disagreeing across delivery orders, and any
// difference from the JS mirror that the signed bridges use.
function leanResults(vectors) {
    const results = runProtocolModel(vectors, { threads: Number(args.jobs) });
    const problems = [];
    vectors.forEach((v, n) => v.stages.forEach((stage, s) => {
        const runs = results[n][s];
        for (const [order, run] of runs.entries()) {
            if (!run.valid) problems.push({ seed: v.seed, party: 'lean', stage: stage.name, order, problem: 'receipts outside the protocol domain' });
            if (!run.dids) problems.push({ seed: v.seed, party: 'lean', stage: stage.name, order, problem: 'reconciliation did not stop' });
            else if (!isDeepStrictEqual(run.dids, runs[0].dids)) problems.push({ seed: v.seed, party: 'lean', stage: stage.name, order, problem: 'delivery orders disagree' });
        }
        stage.results = runs[0].dids;
        const asset = stage.results?.[v.did];
        const mirror = { history: stage.expected.map(i => v.ids[i]), components: stage.components, deactivated: stage.deactivated };
        if (asset && !isDeepStrictEqual({ history: asset.history, components: asset.components, deactivated: asset.deactivated }, mirror)) {
            problems.push({ seed: v.seed, party: 'js-model', stage: stage.name, did: v.did, expected: asset, observed: mirror });
        }
    }));
    return problems;
}

// Runs one port on a vector file and returns its report. The ports run at the
// same time; each is single-threaded.
async function runPort(port, vectors) {
    const directory = mkdtempSync(join(tmpdir(), 'archon-differential-'));
    const input = join(directory, 'vectors.json'), report = join(directory, 'report.json');
    writeFileSync(input, JSON.stringify(vectors));
    const env = { ...process.env, ARCHON_CONVERGENCE_DIFFERENTIAL: input, ARCHON_CONVERGENCE_DIFFERENTIAL_REPORT: report };
    const [command, commandArgs] = port === 'typescript'
        ? [process.execPath, ['--no-compilation-cache', '--experimental-vm-modules', 'node_modules/.bin/jest', '--runInBand', '--forceExit',
            '--coverage=false', '--silent', 'tests/gatekeeper/convergence-differential.test.ts']]
        : ['cargo', [...(process.env.ARCHON_DIFFERENTIAL_TOOLCHAIN === '' ? [] : [process.env.ARCHON_DIFFERENTIAL_TOOLCHAIN ?? '+1.90.0']),
            'test', '--locked', '-j', args.jobs, '--manifest-path', 'rust/services/gatekeeper/Cargo.toml', '--lib',
            'convergence::differential::', '--', '--test-threads', '1']];
    try {
        const child = spawn(command, commandArgs, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
        let output = '';
        child.stdout.on('data', chunk => { output = (output + chunk).slice(-8000); });
        child.stderr.on('data', chunk => { output = (output + chunk).slice(-8000); });
        const status = await new Promise((done, failed) => { child.on('error', failed); child.on('close', done); });
        let parsed;
        try { parsed = JSON.parse(readFileSync(report, 'utf8')); } catch {
            throw new Error(`${port} produced no report (exit ${status}):\n${output}`);
        }
        if (status !== 0 && !parsed.mismatches.length) throw new Error(`${port} failed without a mismatch (exit ${status}):\n${output}`);
        return { checks: parsed.checks, mismatches: parsed.mismatches.map(m => ({ ...m, party: port })) };
    } finally { rmSync(directory, { recursive: true, force: true }); }
}

// Every party's disagreements for a batch of prepared vectors.
async function check(vectors, only = ports) {
    const problems = leanResults(vectors);
    const results = await Promise.all(only.map(port => runPort(port, vectors)));
    for (const result of results) problems.push(...result.mismatches);
    return { problems, checks: results.reduce((sum, result) => sum + result.checks, 0) };
}

function withEvidence(vector, keep) {
    const v = structuredClone(vector);
    v.stages = v.stages.map(stage => {
        const evidence = stage.evidence.filter(keep);
        return { ...stage, evidence, orders: stage.orders.map(order => order.filter(keep)) };
    }).filter(stage => stage.evidence.length);
    return v;
}

// Candidate reductions of a failing vector, smallest first: fewer stages, one
// delivery order, then evidence removed in halves, quarters, ... single events.
function reductions(vector) {
    const candidates = [];
    if (vector.stages.length > 1) for (const stage of vector.stages) candidates.push({ ...structuredClone(vector), stages: [structuredClone(stage)] });
    const orders = vector.stages[0].orders.length;
    if (orders > 1) for (let k = 0; k < orders; k++) {
        const v = structuredClone(vector);
        v.stages = v.stages.map(stage => ({ ...stage, orders: [stage.orders[k]] }));
        candidates.push(v);
    }
    const evidence = [...new Set(vector.stages.flatMap(stage => stage.evidence))];
    for (let size = Math.ceil(evidence.length / 2); size >= 1; size = size === 1 ? 0 : Math.ceil(size / 2)) {
        for (let start = 0; start < evidence.length; start += size) {
            const removed = new Set(evidence.slice(start, start + size));
            const v = withEvidence(vector, i => !removed.has(i));
            if (v.stages.length) candidates.push(v);
        }
    }
    return candidates;
}

// Ports and Lean report problems by seed; map each to its vector's position.
function tag(problems, vectors) {
    for (const p of problems) if (p.vector === undefined) p.vector = vectors.findIndex(v => v.seed === p.seed);
    return problems;
}

function summarize(problem) {
    const { expected, observed, ...rest } = problem;
    if (expected && observed) rest.fields = Object.keys({ ...expected, ...observed }).filter(key => !isDeepStrictEqual(expected[key], observed[key]));
    return JSON.stringify(rest) + (expected !== undefined ? `\n  expected: ${JSON.stringify(expected)}\n  observed: ${JSON.stringify(observed)}` : '');
}

function report(vector, problems, label) {
    const first = problems[0];
    const file = join(out, `differential-seed-${vector.seed}-${label}.json`);
    writeFileSync(file, JSON.stringify([vector], null, 2) + '\n');
    log(`${problems.length} disagreement(s) for seed ${vector.seed}; first:\n${summarize(first)}`);
    log(`${label} case written to ${file}`);
    log(`reproduce: node tests/convergence/differential.mjs --replay ${file}   (or --seed ${vector.seed} --cases 1)`);
}

if (args.replay) {
    const vectors = JSON.parse(readFileSync(args.replay, 'utf8')).map(prepare);
    const { problems, checks } = await check(vectors);
    for (const p of problems) log(summarize(p));
    log(`${vectors.length} case(s), ${checks} port checks, ${problems.length} disagreement(s)`);
    process.exit(problems.length ? 1 : 0);
}

const firstSeed = args.seed === undefined ? Math.floor(Math.random() * 2 ** 31) : Number(args.seed);
assert(Number.isSafeInteger(firstSeed), '--seed must be an integer');
const caseLimit = args.cases === undefined ? (args.seconds === undefined ? 20 : Infinity) : Number(args.cases);
const deadline = args.seconds === undefined ? Infinity : Date.now() + Number(args.seconds) * 1000;
const budget = [caseLimit === Infinity ? 'no case limit' : caseLimit + ' cases', ...(deadline === Infinity ? [] : [args.seconds + ' s'])];
log(`seed ${firstSeed}, ports ${ports.join(', ') || 'none'}, ${budget.join(', ')}`);
const started = Date.now();
let done = 0, checks = 0, failures = 0;
while (done < caseLimit && Date.now() < deadline) {
    const count = Math.min(Number(args.batch), caseLimit - done);
    const vectors = [];
    for (let i = 0; i < count; i++) vectors.push(prepare(await randomProtocolVector(firstSeed + done + i)));
    const result = await check(vectors).catch(error => {
        log(`seeds ${vectors[0].seed}..${vectors.at(-1).seed} could not be checked`);
        throw error;
    });
    const problems = tag(result.problems, vectors);
    checks += result.checks;
    done += count;
    if (problems.length && args['keep-going']) {
        for (const index of new Set(problems.map(p => p.vector))) {
            failures++;
            const first = problems.find(p => p.vector === index);
            const parties = [...new Set(problems.filter(p => p.vector === index).map(p => p.party))];
            log(`seed ${vectors[index].seed}: ${problems.filter(p => p.vector === index).length} disagreement(s) (${parties.join(', ')}); first:\n${summarize(first)}`);
        }
    } else if (problems.length) {
        const failing = vectors[problems[0].vector];
        const party = problems[0].party;
        report(failing, problems.filter(p => p.vector === problems[0].vector), 'original');
        if (!args['no-shrink']) {
            log(`shrinking seed ${failing.seed} for ${party}`);
            const shrunk = await shrinkCase(failing, party);
            const final = tag((await check([shrunk])).problems, [shrunk]);
            report(shrunk, final.length ? final : problems, 'shrunk');
        }
        process.exit(1);
    }
    log(`${done} cases, ${checks} port checks, ${((Date.now() - started) / 1000).toFixed(1)} s`);
}
if (failures) {
    log(`${failures} of ${done} cases disagree (seeds ${firstSeed}..${firstSeed + done - 1})`);
    process.exit(1);
}
log(`passed: ${done} cases (seeds ${firstSeed}..${firstSeed + done - 1}), ${checks} port checks, ${((Date.now() - started) / done / 1000).toFixed(2)} s per case`);

async function shrinkCase(vector, party) {
    let current = vector, rounds = 0;
    for (;;) {
        const candidates = reductions(current).map(prepare);
        let next;
        for (let start = 0; start < candidates.length && !next; start += Number(args.batch)) {
            // Candidates share a seed, so each gets a distinct label for the reports.
            const batch = candidates.slice(start, start + Number(args.batch)).map((v, i) => ({ ...v, seed: vector.seed * 1000 + start + i }));
            const problems = tag((await check(batch, party === 'lean' || party === 'js-model' ? [] : [party])).problems, batch);
            const failing = batch.findIndex((_, i) => problems.some(p => p.party === party && p.vector === i));
            if (failing >= 0) next = { ...batch[failing], seed: vector.seed };
        }
        if (!next) return current;
        current = next;
        log(`shrink round ${++rounds}: ${current.stages.length} stage(s), ${current.stages[0].orders.length} order(s), ${new Set(current.stages.flatMap(s => s.evidence)).size} events`);
    }
}
