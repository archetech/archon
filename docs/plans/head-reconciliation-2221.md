# What Hyperswarm head reconciliation guarantees (#2221)

The convergence theorem (`Archon.protocol_convergence`) says that nodes holding
the same retained evidence derive the same accepted histories. It says nothing
about whether connected nodes come to hold the same evidence. This document
states what the Hyperswarm head reconciliation (#1991, #2151–#2153) gives two
peers, under which assumptions, and what it does not give. The Lean model is in
`proofs/sync`, and the bridge to the code is
`tests/mediators/hyperswarm-reconcile-bridge.test.ts`. None of this changes the
A1–C3 claim in `protocol-convergence-completion.md`.

## How reconciliation works

When a connection opens, each node sends `sync` with a summary of its heads: the
canonical CID of the last operation of each DID's accepted history, grouped into
buckets with a digest per bucket and a root. The peer compares the summary with
its own heads. Equal roots end the exchange. Otherwise the peer lists its
`[did, head]` pairs in the buckets whose digests differ, the node asks (`want`)
for every listed DID whose head differs from its own or that it lacks, and the
peer answers with the operations of its accepted history of each. A `sync`
without a usable summary is answered with a full export of every accepted
history. Both directions run, one exchange started by each node. Reconciliation
runs only when a connection opens; a connection that stays open does not
reconcile again.

## The model

A node is its list of DIDs with heads, the accepted history of each (newest
first) and its evidence: every operation it holds, accepted or not, which is the
Gatekeeper's candidate journal. Hashing is abstract: a bucket function, a bucket
digest, the 16-byte truncation that `sync` carries, and a root
(`Archon.Sync.Hashing`). The answer to a `sync` is a function of the requester,
the answering node as it listed its heads, and the answering node as it stood
when it read the histories it sent (`Archon.Sync.answer`). A connection that
drops, a write that does not drain within `DRAIN_TIMEOUT_MS`, or a queue past
`MAX_QUEUED_BYTES` delivers part of the answer, possibly none of it.

For repeated connections, `proofs/sync/SyncRounds.lean` models one DID whose
accepted history is chosen from the operations held: from the creation, the
preferred valid successor at each step, by a priority shared by both nodes. For
unanchored successors that priority is the canonical CID; where both nodes hold
the same chain receipts it is the anchor position, then the CID.

## What is proved

`proofs/sync` builds in about 5 seconds and uses only `propext` and
`Quot.sound` (`SyncAxiomAudit.lean`).

- **Heads identify histories.** Two accepted histories with the same head are
  the same history (`Archon.Sync.chain_head_determines`,
  `Archon.Sync.same_head_same_history`), because each operation names its
  predecessor's CID inside its signed bytes.
- **The node asks for exactly the DIDs that differ.** A DID is in `want` if and
  only if the peer has a head for it that the node does not have
  (`Archon.Sync.wants_exact`). Equal roots mean equal heads
  (`Archon.Sync.root_equal_heads`), and nodes with equal heads send each other
  nothing (`Archon.Sync.equal_heads_nothing_sent`).
- **One complete exchange.** When nothing changes during the exchange and every
  message arrives, the requester ends holding every operation of every accepted
  history the peer held, whether through the full export, through `want`, or
  because it already had the same history (`Archon.Sync.exchange_complete`).
- **One connection.** With both exchanges complete and nothing changing until
  both have finished, each node holds every operation of every accepted history
  the other held (`Archon.Sync.static_round_complete`). Each direction uses its
  requester's bucket count.
- **Changes during the exchange.** When histories change while the exchange
  runs, the requester still holds, for each DID it asked for, the accepted
  history the peer held when it answered (`Archon.Sync.answered_held`).
- **Partial delivery.** Whatever arrives, nothing held is lost
  (`Archon.Sync.exchange_monotone`), and only operations of the peer's accepted
  histories arrive (`Archon.Sync.exchange_only_accepted`).
- **Holding each other's history is enough.** Two nodes that each hold every
  operation of the other's accepted history of a DID accept the same history of
  it (`Archon.Sync.accepted_agree`).
- **Repeated connections converge.** A connection that starts with different
  accepted histories gives some node an operation it lacked
  (`Archon.Sync.round_progress`), so after at most twice as many connections as
  the operations the two nodes hold for the DID, they accept the same history,
  and later connections change nothing (`Archon.Sync.connections_converge`,
  `Archon.Sync.rounds_fixed`).
- **One connection is not always enough.** B holds an update `d` of `ca` without
  holding `ca`; A holds `ca`, which is preferred to B's `cb`. After one
  connection each node holds the other's accepted history, yet A accepts
  `g, ca` and B accepts `g, ca, d`. The second connection sends `d`
  (`Archon.Sync.one_round_heads_differ`, `Archon.Sync.second_round_heads_agree`).

## Assumptions

- **Hashes.** CIDs do not collide on the operations involved
  (`Archon.Sync.CidInjective`), and the bucket digests, truncated to 128 bits in
  `sync`, and the 256-bit root do not collide on the two nodes' buckets
  (`Archon.Sync.NoCollision`). A peer that reports false digests can only make
  the requester miss that peer's own operations.
- **Well-formed nodes.** Each accepted history is a chain from a creation that
  the node holds, and a DID without a head has no history
  (`Archon.Sync.WellFormed`).
- **Delivery.** Every message written on an open connection arrives, in order,
  which a Hyperswarm stream provides. The connection does not close: no drain
  timeout, no queue past its limit, no Gatekeeper error during the exchange
  (the reconciler closes the connection on one), and no stale-peer removal.
- **Both Gatekeepers are ready** when the `sync` arrives. A `sync` that arrives
  while the answering Gatekeeper is not ready is not answered, and a repeated
  `sync` on the same connection is ignored.
- **The receiving node keeps what arrives.** It imports every operation it is
  sent, which requires the same validation limits on both nodes (an operation
  larger than the receiver's `maxOpBytes` is rejected before it is journaled),
  no operation too large for one 8 MB message (`sendOperations` skips one), and
  every DID matching the pattern `parseDigests` accepts (a `digests` message with
  one malformed entry is ignored whole).
- **For convergence across connections,** the DID's history depends only on the
  operations held for it, with a priority both nodes share, and no new operation
  arrives in between.

## What is not guaranteed

- **One connection does not make heads agree,** and a connection that stays
  open never reconciles again. Gossip relays only operations submitted to a
  node or relayed to it, not operations a node newly accepts after an import,
  so the second exchange needs a new connection: a reconnection, a restart or a
  stale-connection drop. In the bridge, every randomized case with imports held
  until a connection ended needed 2 or 3 connections.
- **Evidence a node does not accept is never sent**: deferred operations whose
  predecessor it lacks, losing siblings and rejected candidates. So two nodes
  whose heads agree can still hold different evidence. For an agent this does
  not change the accepted history (`accepted_agree`), but reconciliation does
  not establish the convergence theorem's premise of the same retained evidence.
- **Receipts are never sent.** A node wraps each received operation in its own
  `hyperswarm` receipt; chain receipts come only from a node's own chain
  mediators, which can skip content they cannot fetch.
- **Assets.** An asset's validity depends on its controller's history, so the
  convergence across connections is not proved for assets. The transfer
  guarantees above hold for every DID.
- **Restarts and partitions** are not modelled. Reconciliation keeps no state
  between connections, the head index is rebuilt from replay at each Gatekeeper
  start and the candidate journal is durable, so a restart or a healed partition
  starts a new exchange from whatever each node holds. That is a description of
  the design, not a theorem.
- **Garbage collection** is not modelled. `verifyDb` removes invalid and expired
  DIDs, candidates included, on each node at its own time, and clears the
  deferred-event queue. Clearing the queue keeps the journaled candidates, so a
  deferred operation is still accepted when its predecessor arrives (the bridge
  checks this); the removal of a DID on one node and not the other is outside
  the model.
- **A batch the mediator failed to import is not retried on that process.** The
  mediator marks a received batch as seen (`newBatch`, by the hash of its
  operations) before importing it, and the import queue drops a batch while the
  Gatekeeper is not ready and logs a failed import. A later reconnection that
  sends the same operations in the same order produces the same hash and is
  skipped, until the mediator restarts. One case where this happens without an
  injected failure is a Gatekeeper restart while the mediator keeps its
  connections. The bridge drives the reconciler and the importer directly and
  does not cover this path, and it is not changed here.

## The bridge

`tests/mediators/hyperswarm-reconcile-bridge.test.ts` runs the mediator's
`Reconciler` between two real Gatekeepers over in-process connections. For each
of 12 seeds, it creates 6 agents whose signed updates form random trees
(chains, competing siblings and their children), gives each operation to one
node, the other, both or neither, and imports each node's share in a random
order through the ordinary importer, which leaves some updates deferred for a
missing predecessor. It then runs connections until the heads agree:

- with imports held until both exchanges of a connection finish, it reads each
  node's heads, accepted histories and candidate journal before the
  connection, and checks that the DIDs each node asks for and the operations it
  receives are exactly what the Lean definitions `Archon.Sync.wants` and
  `Archon.Sync.answer` compute from those nodes, that each node then holds
  every operation of the peer's accepted histories, and that it loses nothing;
- with imports applied as batches arrive, it checks that each node holds
  everything the peer sent, and that any operation of the peer's starting
  accepted histories it lacks is one the peer no longer accepts;
- in both, after each connection, two nodes that each hold the other's accepted
  history of a DID report the same head (`accepted_agree`), and the number of
  connections stays within the bound of `connections_converge`.

It also runs the minimal case of `one_round_heads_differ` with signed
operations, and the garbage-collection case above, and compares each of their
connections with the Lean definitions too. The bridge uses the TypeScript
Gatekeeper; the parity flows check that the Rust Gatekeeper reports the same
heads.

The comparison runs the proved definitions themselves, not a copy of them:
`tests/mediators/hyperswarm-reconcile-lean.ts` writes every compared connection
of a test run, about 34 connections and 68 exchanges, into one generated Lean
file that imports `proofs/sync/SyncRunner.lean`, and runs it once with
`lake env lean --run`. The Lean run also checks that both nodes satisfy
`WellFormed`. A change to `wants` or `answer` fails the bridge whenever it
changes the result of any compared exchange.

What the comparison does not cover is the refinement boundary:

- **Bucket digests.** The Lean run assigns DIDs to buckets as the mediator does,
  under the requester's bucket count, but uses exact encodings of the buckets'
  contents for the digests and the root, so `NoCollision` holds by
  construction. The code's SHA-256 digests, their truncation to 128 bits and
  the root are not compared; that they do not collide is an assumption.
- **Paging.** The code lists heads in pages and asks for at most 1,000 DIDs per
  `want` message; the comparison takes the union of what was asked for and
  sent over the whole exchange.
- **Transport.** The connections are in-process and deliver every message in
  order. Drain timeouts, the 64 MB queue bound, the 8 MB message limit and
  dropped connections are outside the comparison.
- **Interleaved imports.** Connections whose imports are applied as batches
  arrive are checked against `answered_held` and the other properties above,
  not against `answer`, because the answering node changes during the
  exchange.
