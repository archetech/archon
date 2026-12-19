# Hyperswarm head reconciliation

A Lean model of what the Hyperswarm head reconciliation (#1991) gives two peers,
for #2221. The guarantee, its assumptions and what it does not cover are stated
in [head-reconciliation-2221.md](../../docs/plans/head-reconciliation-2221.md).
This project is separate from `proofs/agent-convergence` and from the A1–C3
claim.

- `SyncHeads.lean`: operations, accepted histories as chains, and
  `Archon.Sync.chain_head_determines` (equal heads, equal histories).
- `SyncExchange.lean`: nodes, the bucket rules as abstract hashes, the listing,
  `want` and answer of one exchange, and the theorems about one exchange and one
  connection: `wants_exact`, `root_equal_heads`, `equal_heads_nothing_sent`,
  `exchange_complete`, `exchange_monotone`, `exchange_only_accepted`,
  `answered_held` and `static_round_complete`.
- `SyncRounds.lean`: one DID's accepted history chosen from the operations held
  by a shared priority, and repeated connections: `accepted_agree`,
  `round_progress`, `connections_converge`, and the two-connection example
  `one_round_heads_differ` / `second_round_heads_agree`.
- `SyncRunner.lean`: runs `wants` and `answer` on concrete nodes and prints the
  result as JSON, for the bridge test. It contains no theorem.
- `SyncAxiomAudit.lean`: every listed theorem may depend only on `propext` and
  `Quot.sound`.

There is no `sorry`, every module sets `warningAsError`, and the axiom audit
rejects `Classical.choice`.

The bridge to the code is `tests/mediators/hyperswarm-reconcile-bridge.test.ts`,
which runs the mediator's `Reconciler` between two real Gatekeepers on seeded,
randomized splits of signed operations. For every connection whose imports are
held until both exchanges finish, it reads each node's heads, accepted histories
and candidate journal before the connection, and compares the DIDs each node
asked for and the operations it received with what the Lean definitions `wants`
and `answer` compute from those nodes. `tests/mediators/hyperswarm-reconcile-lean.ts`
writes every such connection of a test run into one generated Lean file that
imports `SyncRunner` and runs it once with `lake env lean --run`, which takes
about 3 seconds; the whole test takes about 20 seconds. The generated file
needs `SyncHeads`, `SyncExchange` and `SyncRunner` built. The test also checks
the predictions of `static_round_complete`, `answered_held`, `accepted_agree`
and `connections_converge` on the runtime state.

The Lean run uses the DIDs' buckets as the mediator assigns them under the
requester's bucket count, but its digests and root are exact encodings of the
buckets' contents rather than SHA-256, so it shows what the code does when no
digest collides; it does not check the code's digests, its 128-bit truncation,
how it pages the listing of heads and the `want` messages, or the transport and
its limits. Connections whose imports are applied as batches arrive are checked
only against the properties above, not against `answer`, because the answering
node changes during the exchange.

## Reproduce

```sh
cd proofs/sync
lake build
lake env lean SyncAxiomAudit.lean
cd ../..
# lake must be on PATH: the bridge runs the Lean definitions through it. Without
# ARCHON_SYNC_LEAN the Lean comparison is skipped, as in the main unit-test job.
ARCHON_SYNC_LEAN=1 node --experimental-vm-modules node_modules/.bin/jest --runInBand \
  tests/mediators/hyperswarm-reconcile-bridge.test.ts
```

A clean build takes about 5 seconds and under 800 MB. CI runs both in
`.github/workflows/head-reconciliation-proof.yml` on changes to the mediator,
the Gatekeeper and the proofs, and nightly.
