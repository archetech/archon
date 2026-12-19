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
- `SyncAxiomAudit.lean`: every listed theorem may depend only on `propext` and
  `Quot.sound`.

There is no `sorry`, every module sets `warningAsError`, and the axiom audit
rejects `Classical.choice`.

The bridge to the code is `tests/mediators/hyperswarm-reconcile-bridge.test.ts`,
which runs the mediator's `Reconciler` between two real Gatekeepers on seeded,
randomized splits of signed operations and checks the predictions of
`wants_exact`, `static_round_complete`, `answered_held`, `accepted_agree` and
`connections_converge`; the model's predictions it compares with are in
`tests/mediators/hyperswarm-reconcile-model.ts`.

## Reproduce

```sh
cd proofs/sync
lake build
lake env lean SyncAxiomAudit.lean
cd ../..
node --experimental-vm-modules node_modules/.bin/jest --runInBand \
  tests/mediators/hyperswarm-reconcile-bridge.test.ts
```

A clean build takes about 5 seconds and under 800 MB. CI runs both in
`.github/workflows/head-reconciliation-proof.yml` on changes to the mediator,
the Gatekeeper and the proofs, and nightly.
