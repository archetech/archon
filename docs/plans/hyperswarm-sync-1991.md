# Hyperswarm sync without exchanging the whole database (#1991)

Status: plan for review. Nothing here is built.

## Problem

When two Hyperswarm mediators connect, each sends `sync` and the other answers
with every operation in its database. This happens on every connection,
including a reconnection to a peer that was in step a minute earlier.

On a node holding about 65,000 DIDs with four peers, a restart exchanges about
262,000 operations in each direction, nearly all of which both sides already
have. The exchange peaks at about 755 MB resident, with the JS heap at about
475 MB while the incoming operations are imported; the steady state afterwards
is about 245 MB. Every received operation is verified and queued by the
Gatekeeper, which then finds it already has it. The cost grows with the size of
the database and the number of peers, not with what has changed, and a
connection that drops and comes back pays it again.

## How sync works today

- **On connecting,** a node queues a `sync` message to the peer
  (`services/mediators/hyperswarm/src/hyperswarm-mediator.ts:279-301`, pushed
  from `addConnection` at `:304-309`). It waits for its own import queue to be
  empty first.
- **On receiving `sync`,** the peer puts the connection on the export queue
  (`:571-574`), which serves one peer at a time, and runs `shareDb`
  (`share.ts:140`). That reads every DID from the Gatekeeper (`getDIDs`), then
  `exportBatch` for 1,000 DIDs at a time (`share.ts:32`, `hyperswarm-mediator.ts:349`),
  and writes the operations as `batch` messages of at most 8 MB (`share.ts:29`),
  waiting for the connection to drain between writes (#1972).
- **`exportBatch`** (`packages/gatekeeper/src/gatekeeper.ts:2722`) returns the
  accepted events of every DID that has at least one non-`local` operation. The
  mediator sends only the operations, not the events.
- **On receiving `batch`,** the mediator wraps each operation in a new
  `hyperswarm` event with `time` set to `proof.created` and a fresh receipt
  ordinal (`events.ts:247-254`), imports them through `POST /batch/import`, and
  calls `processEvents`. The Gatekeeper verifies every event before
  deduplicating it (`gatekeeper.ts:2628-2660`); the queue key includes the
  ordinal, so a restamped duplicate is only found to be known when it is
  processed against the candidate journal.
- **Message types** are `batch`, `queue`, `sync` and `ping`
  (`hyperswarm-mediator.ts:27-32`). An unknown type is logged and ignored
  (`:587`), and so is an unknown field.

Ongoing changes travel separately, as `queue` messages flooded to every peer
(`export.ts`, `relayMsg`). Sync only fills in what a node missed while it was
not connected to that peer.

## Constraints

- **A new or long-absent node must still get everything it lacks,** from
  whichever peer has it.
- **Peers hold different sets.** What one node has seen is not a prefix of what
  another has seen, operations arrive in different orders, and two nodes can
  hold different accepted branches of the same DID.
- **Old mediators stay on the network.** They send a plain `sync` and expect a
  full export, and answer any `sync` with one.
- **Sequence numbers are local.** `GET /api/v1/changes` numbers belong to one
  node and one build of its histories. The epoch resets whenever the histories
  are rebuilt, including at every Gatekeeper start
  (`packages/gatekeeper/src/change-log.ts:26-37`).
- **Restamped receipts.** Each transfer gives an operation a new receipt ordinal.
  A sync optimization must recognise a restamped operation as the same
  operation, keep the first observation per canonical operation and registry,
  and keep distinct blockchain anchors eligible for authorization replay
  (AGENTS.md). Hyperswarm carries no chain receipts, so the last point is
  unaffected as long as sync changes only which operations are sent.
- **The receiving Gatekeeper decides what is valid.** Sync reduces redundant
  transfer. It must not change which operations a node ends up holding, or how it
  imports them.

## Options considered

### Per-peer cursors

The sender remembers, for each peer, where its own changes feed stood at the end
of the last complete export to that peer, and next time sends only the DIDs that
changed since.

- It works only between the same pair, within one Gatekeeper epoch. The epoch
  resets at every Gatekeeper start, so a restart of either side's Gatekeeper
  means a full export again.
- A pair that has never connected exchanges everything. Hyperswarm picks peers
  from the whole topic, up to 64, so in a growing network most pairs are new.
- The peer key is not stable: a node that loses every peer rejoins as a new peer
  (`TopicSwarm`). The cursor would have to be keyed by node DID from `ping`,
  which arrives after `sync`.
- The cursor must be persisted by the mediator, and a peer that lost its data
  would have to say so, or it would never be sent what it lost.

Cheap when it applies, but it does not apply to the cases that cost most.

### Bloom filter or IBLT of operation CIDs

The receiver sends a filter of the CIDs it holds, and the sender sends the
operations not in it.

- A Bloom filter of 262,000 CIDs at a 1% false-positive rate is about 315 KB.
  About 1% of what the receiver lacks would be skipped, with nothing to show
  which. Completeness would need a second pass with another salt, and still
  would not be certain.
- An IBLT decodes exactly but must be sized to the difference, which is not
  known in advance. Estimating it (strata estimators) adds a round trip and a
  structure that both ports would have to implement identically.

Rejected: neither gives completeness simply.

### Range-based reconciliation (Negentropy-style) over operation CIDs

Both sides sort their items and exchange fingerprints of ranges, splitting
ranges that differ until the differing items are found. It handles any two sets
in a number of rounds that grows with the logarithm of the set size, and keeps
no state between connections.

- The items would be the 262,000 operations, so each side needs the sorted list
  of every operation CID, either in the mediator (read from the Gatekeeper each
  time, which is much of today's cost) or as a range-fingerprint index in both
  Gatekeeper ports.
- Several rounds, and a fingerprint scheme both ports must compute identically.

It is the general answer, but operations already group by DID, which allows
something simpler.

### Per-DID digests in buckets (recommended)

Each node keeps a digest of each DID's accepted operation CIDs, and groups DIDs
into a fixed number of buckets with a digest of each bucket. Two nodes compare
bucket digests, then the DID digests in buckets that differ, and send the
operations of DIDs that differ. It is a two-level hash tree specialised to how
operations group.

- It works for any pair, divergent sets and new pairs, and keeps no state
  between connections.
- A reconnection after a few minutes costs one summary message and a few small
  ones.
- A new node falls back to the full export, which it needs anyway.
- The index lives where every history write already goes (the event index of
  each Gatekeeper port), and costs a hash per write.

## Recommended design

### What is compared

- **DID digest:** for a DID that `exportBatch` would export (one with at least
  one non-`local` operation), SHA-256 of the canonical CIDs of the operations in
  its accepted history, sorted in ASCII order and joined with `\n`. The CID is
  the event's `opid` where it is the canonical CID, and otherwise the CID
  computed from the operation, as import computes it. Receipt metadata (registry,
  time, ordinal) is not part of the digest, so a restamped operation is the same
  operation. A DID with no exportable history has no digest.
- **Bucket:** the first 4 bytes of SHA-256 of the DID string, as an unsigned
  integer, modulo the bucket count. The count is a power of two that the
  requester chooses (default 1024, at most 65,536).
- **Bucket digest:** the XOR of SHA-256(`did` + `\n` + DID digest) over the DIDs
  in the bucket. XOR lets a write update its bucket without reading the others.
  Each DID appears once, so entries cannot cancel.
- **Root:** SHA-256 of the bucket digests in bucket order, and the number of DIDs
  with a digest.

The definition is exact and shared: a TypeScript node and a Rust node must agree
on every digest. Both ports run one vector file
(`tests/gatekeeper/sync-digest-vectors.json`).

A peer that reports false digests can only make the requester miss that peer's
own operations. It could withhold them anyway, so the digests need no trust.

### Gatekeeper: the digest index and two endpoints

Both ports keep the DID digests in their event index
(`packages/gatekeeper/src/event-index.ts:33`, `rust/services/gatekeeper/src/event_index.rs`),
which every accepted-history write already goes through (`set`, `add`,
`delete`), built from the accepted replay snapshot at startup along with the
other views. For each bucket count asked for, bucket digests are computed from
the DID digests on demand, and cached until the next write. At 65,000 DIDs the
index holds about 7 MB, and a write costs one hash of that DID's operation CIDs
plus one bucket update.

New routes, protected with the admin key like `/batch/export`
(`services/gatekeeper/server/src/v1-sync-router.ts:79`):

- `GET /api/v1/sync/summary?buckets=1024` returns
  `{ root, count, buckets: [<hex>...] }`.
- `POST /api/v1/sync/digests` with `{ buckets: 1024, ids: [...] }` returns, for
  each listed bucket, its `[did, digest]` pairs.

Operations are still read through `POST /batch/export` with a list of DIDs.

Both ports implement the routes, and the parity harness compares their answers
after importing the same fixtures.

### Mediator: the messages

The capability travels in the existing `sync` message. Old mediators ignore
fields they do not know, and answer with a full export as today.

1. **A sends `sync`** with `reconcile: 1`, `buckets`, `root`, `count` and the
   bucket digests: about 24 KB for 1024 buckets as base64 of 16-byte truncated
   digests.
2. **B receives it.**
   - Without `reconcile`, or if B's Gatekeeper lacks the summary route: a full
     export, as today.
   - Roots equal: B sends `sync-done` and nothing else.
   - A's `count` is 0, or more than half the buckets differ: a full export,
     which costs less than listing every DID.
   - Otherwise B sends `digests`: its `[did, digest]` pairs for the buckets that
     differ, split into messages under `MAX_MESSAGE_LENGTH`.
3. **A compares** each listed DID with its own digest, and sends `want` with the
   DIDs whose digest differs or that it does not hold, at most 1,000 to a
   message.
4. **B answers each `want`** with ordinary `batch` messages for those DIDs,
   through the same `sendOperations` and drain handling as `shareDb`. A imports
   them through the path it uses today.

Each node runs its own exchange when it connects, so A and B each fetch what they
lack. `digests`, `want` and `sync-done` go to one peer and are never relayed. A
new mediator whose own Gatekeeper lacks the summary route sends a plain `sync`.

A DID that A holds more of than B is sent anyway, because the digests show only
that the two differ. The redundant transfer is bounded by the number of DIDs that
differ. Two nodes that hold different accepted branches of a DID resend that
DID's operations on every reconnection; that is bounded the same way, and needs
no special handling.

### What it costs

| Case | Today | With this design |
|---|---|---|
| Reconnection, nothing changed | every operation (about 262,000) | one summary each way, about 24 KB, and `sync-done` |
| Reconnection, k DIDs changed | every operation | the summary, the listed buckets (about 64 DIDs each at 65,000 DIDs and 1024 buckets), and k DIDs' operations |
| New node | every operation | every operation (the full-export fallback) |

The mediator holds, for one exchange, the summary and the listed buckets' pairs.
The Gatekeeper holds the index described above. Neither keeps anything between
connections.

### Failures

- **A connection that drops mid-exchange** leaves nothing to clean up. The next
  connection starts again from the summary.
- **A peer that never answers** costs nothing beyond today's drain timeout on
  writes. Gossip carries new operations, and the next connection compares again.
- **State that changes during the exchange** can make A fetch a DID it no longer
  needs, or miss one that changed after B listed its bucket. Gossip carries the
  change, as it does today for anything written after a full export has passed
  that DID.
- **Malformed `digests` or `want`** messages are ignored, as unparsable messages
  are today.

The mediator keeps waiting for its import queue to empty before it sends `sync`
(`hyperswarm-mediator.ts:282-285`), so the summary reflects what it has already
received.

## Rollout

Each step is its own PR.

1. **Digest definition and the TypeScript index.** The definition, the vector
   file, the index in `EventIndex`, and both routes, with tests that the digests
   follow imports, replay, deletion and garbage collection, and that a restamped
   receipt changes no digest.
2. **The Rust index and routes,** run against the same vectors, plus parity
   flows comparing `summary` and `digests` after the same imports.
3. **The mediator exchange.** The `reconcile` fields, the three new messages, and
   the fallbacks. Unit tests with fake connections cover: equal roots; a few
   differing DIDs; divergent branches; a new node; a peer that sends a plain
   `sync`; a peer that ignores `reconcile`; a Gatekeeper without the routes;
   and a dropped connection. A signed-fixture test checks that two nodes reach
   the same accepted histories through the exchange as through a full export,
   including restamped receipts.
4. **Metrics,** in the same PR: `mediator_sync_total{mode="full|reconciled|equal"}`,
   and the DIDs and operations each exchange requested and sent.
5. **Measurement on the scale rig** (`docs/plans/scale-testing-1627.md`,
   experiments C and D). With a preloaded history of about 65,000 DIDs across
   five nodes, before and after:
   - operations and bytes sent per reconnection (`mediator_operations_exported_total`
     and the new metrics);
   - peak resident memory of the mediator and the Gatekeeper on restart;
   - time for a new node to reach every operation, which should not change;
   - time until every node agrees after restarting one node, then a quarter of them.

## Open questions

- **Where the index lives.** This plan puts it in both Gatekeepers. The mediator
  could instead compute digests from `exportBatch`, which needs no Gatekeeper
  change but still reads every event at each connection, which is much of
  today's CPU and memory cost, minus the network transfer.
- **Periodic comparison on open connections.** With a cheap summary, peers could
  compare roots every few minutes and fill gaps left by missed gossip, which
  today are filled only at the next connection. Include it in step 3, or leave
  it for later?
- **Bucket count.** 1024 by default, chosen by the requester. Should it grow with
  the number of DIDs instead, so that each bucket holds about 64?
