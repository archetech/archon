// Runs the Lean definitions of `proofs/sync` (`Archon.Sync.wants`,
// `Archon.Sync.answer`) on nodes read from real Gatekeepers, for the bridge
// test. Every exchange of a test run goes into one generated Lean file that
// imports `SyncRunner` and is run with `lake env lean --run`; it prints, for
// each exchange, the DIDs the requester asks for and the CIDs the answerer
// sends, which the test compares with what the mediator's `Reconciler` did.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bucketOf } from '../../services/mediators/hyperswarm/src/buckets.ts';

const PROJECT = fileURLToPath(new URL('../../proofs/sync/', import.meta.url));

/** An operation as the model sees it: the DID it belongs to and its predecessor's CID. */
export interface OperationInfo {
    did: string;
    previd?: string;
}

/** A node as read from its Gatekeeper. */
export interface ModelNode {
    /** The DIDs that have a head. */
    dids: string[];
    /** The CIDs of each DID's accepted history, oldest first. */
    histories: Map<string, string[]>;
    /** The CIDs of every operation in the candidate journal. */
    evidence: Iterable<string>;
}

export interface ModelSide {
    node: ModelNode;
    /** The bucket count of this node's `sync` summary, or undefined when its `sync` carried none. */
    buckets?: number;
}

/** One connection: `a` and `b` each send `sync`, and each answers the other's. */
export interface ModelExchange {
    label: string;
    a: ModelSide;
    b: ModelSide;
}

export interface ModelResult {
    /** Both nodes satisfy `Archon.Sync.WellFormed`. */
    valid: boolean;
    /** The DIDs the requester asks for, as `wants` computes them. */
    requested: string[];
    /** The CIDs the answerer sends, as `answer` computes them. */
    transferred: string[];
}

// The bucket count of a `sync` without a summary does not affect the result.
const UNUSED_BUCKETS = 256;

function source(exchanges: ModelExchange[], info: Map<string, OperationInfo>): { code: string; tables: Map<string, { dids: string[]; cids: string[] }> } {
    const lines = ['import SyncRunner', 'open Archon.Sync Archon.Sync.Run', ''];
    const cases: string[] = [];
    const tables = new Map<string, { dids: string[]; cids: string[] }>();

    exchanges.forEach((exchange, n) => {
        const nodes = [exchange.a.node, exchange.b.node];
        const cidSet = new Set<string>();
        const didSet = new Set<string>();
        for (const node of nodes) {
            for (const did of node.dids) didSet.add(did);
            for (const [did, history] of node.histories) {
                didSet.add(did);
                for (const cid of history) cidSet.add(cid);
            }
            for (const cid of node.evidence) cidSet.add(cid);
        }
        for (const cid of [...cidSet]) {
            const op = info.get(cid);
            if (!op) throw new Error(`no operation info for ${cid}`);
            didSet.add(op.did);
            if (op.previd) cidSet.add(op.previd);
        }
        const dids = [...didSet].sort();
        const cids = [...cidSet].sort();
        const didIndex = new Map(dids.map((did, i) => [did, i]));
        const cidIndex = new Map(cids.map((cid, i) => [cid, i]));
        tables.set(exchange.label, { dids, cids });

        const op = (cid: string): string => {
            const { did, previd } = info.get(cid)!;
            const predecessor = previd ? 'some ' + cidIndex.get(previd) : 'none';
            return `⟨${cidIndex.get(cid)}, ${didIndex.get(did)}, ${predecessor}⟩`;
        };
        const list = (items: string[]) => `[${items.join(', ')}]`;
        nodes.forEach((node, k) => {
            const histories = dids.map(did => list([...(node.histories.get(did) ?? [])].reverse().map(op)));
            lines.push(
                `def n${n}_${k} : NodeInput where`,
                `  dids := ${list(node.dids.map(did => String(didIndex.get(did))))}`,
                `  histories := ${list(histories)}`,
                `  evidence := ${list([...node.evidence].map(op))}`,
                '',
            );
        });
        const sides = [exchange.a, exchange.b];
        sides.forEach((side, k) => {
            const buckets = side.buckets ?? UNUSED_BUCKETS;
            const label = exchange.label + (k === 0 ? '/a' : '/b');
            lines.push(
                `def c${n}_${k} : Case where`,
                `  label := ${JSON.stringify(label)}`,
                `  dids := ${dids.length}`,
                `  cids := ${cids.length}`,
                `  buckets := ${buckets}`,
                `  bucketOf := ${list(dids.map(did => String(bucketOf(did, buckets))))}`,
                `  summary := ${side.buckets !== undefined}`,
                `  requester := n${n}_${k}`,
                `  answerer := n${n}_${1 - k}`,
                '',
            );
            cases.push(`c${n}_${k}`);
        });
    });
    lines.push(`def main : IO Unit := run [${cases.join(', ')}]`, '');
    return { code: lines.join('\n'), tables };
}

/**
 * Runs the Lean definitions on every exchange, and returns each result by
 * `<label>/a` (`a` asks `b`) and `<label>/b` (`b` asks `a`).
 */
export function runModel(exchanges: ModelExchange[], info: Map<string, OperationInfo>): Map<string, ModelResult> {
    const { code, tables } = source(exchanges, info);
    const directory = mkdtempSync(join(tmpdir(), 'archon-sync-run-'));
    try {
        const path = join(directory, 'SyncRun.lean');
        writeFileSync(path, code);
        const run = spawnSync('lake', ['env', 'lean', '--run', path], {
            cwd: PROJECT,
            encoding: 'utf8',
            maxBuffer: 64 * 1024 * 1024,
            env: { ...process.env, LEAN_NUM_THREADS: '4' },
        });
        if (run.error) throw run.error;
        if (run.status !== 0) {
            throw new Error(`Lean run failed:\n${run.stdout.slice(0, 4000)}\n${run.stderr.slice(0, 4000)}`);
        }
        const results = new Map<string, ModelResult>();
        for (const line of run.stdout.split('\n').filter(Boolean)) {
            const match = /^(\S+) (true|false) (\[[\d,]*\]) (\[[\d,]*\])$/.exec(line);
            if (!match) throw new Error(`unexpected Lean output: ${line.slice(0, 200)}`);
            const [, label, valid, requested, transferred] = match;
            const table = tables.get(label.replace(/\/[ab]$/, ''))!;
            results.set(label, {
                valid: valid === 'true',
                requested: (JSON.parse(requested) as number[]).map(i => table.dids[i]),
                transferred: (JSON.parse(transferred) as number[]).map(i => table.cids[i]),
            });
        }
        return results;
    }
    finally {
        rmSync(directory, { recursive: true, force: true });
    }
}
