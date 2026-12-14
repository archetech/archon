# Hyperswarm sync without exchanging the whole database (#1991)

Status: plan for review. Nothing here is built.

## Problem

When two Hyperswarm mediators connect, each sends `sync` and the other answers
with every operation in its database. This happens on every connection,
including a reconnection to a peer that was in step a minute earlier.

On a node holding about 65,000 DIDs with four peers, a restart exchanges about
262,000 operations in each direction across the four peers, about 65,500 with
each (the whole database), nearly all of which both sides already have. The exchange peaks at about 755 MB resident, with the JS heap at about
475 MB while the incoming operations are imported; the steady state afterwards
is about 245 MB. Every received operation is sent, parsed and has its
signature verified by the Gatekeeper, which then finds it already has it;
after a restart, each is also queued and checked against the candidate journal. The cost grows with the size of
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
  calls `processEvents`. The Gatekeeper verifies every event's signature before
  deduplicating it (`gatekeeper.ts:2628-2660`). A `hyperswarm` event carries no
  registration metadata, so its queue key is the registry and operation CID
  alone (`event-policy.ts:58-61`), and a duplicate that the process has already
  seen is dropped at import, after verification. One it has not seen since its
  last start, or since a reset or reorganization cleared the seen set
  (`gatekeeper.ts:644`, `:2822`), is queued and found to be known against the
  candidate journal when it is processed.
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

- A Bloom filter of 65,500 CIDs at a 1% false-positive rate is about 80 KB.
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

- The items would be the database's 65,500 or so operations, so each side needs the sorted list
  of every operation CID, either in the mediator (read from the Gatekeeper each
  time, which is much of today's cost) or as a range-fingerprint index in both
  Gatekeeper ports.
- Several rounds, and a fingerprint scheme both ports must compute identically.

It is the general answer, but operations already group by DID, which allows
something simpler.

### Head CIDs in buckets (recommended)

Each node takes, for each DID, the canonical CID of the head of its accepted
history, and groups DIDs into a fixed number of buckets with a digest of each
bucket. Two nodes compare bucket digests, then the heads in buckets that differ,
and send the operations of DIDs whose heads differ. It is a two-level hash tree
specialised to how operations group.

- It works for any pair, divergent sets and new pairs, and keeps no state
  between connections.
- A reconnection after a few minutes costs one summary message and a few small
  ones.
- A new node falls back to the full export, which it needs anyway.
- A DID's head is already known wherever its accepted history is written, so the
  index costs one CID per DID, and a head change costs recomputing one bucket.

## Recommended design

### What is compared

- **DID digest: the head CID.** For a DID that `exportBatch` would export (one
  with at least one non-`local` operation), the canonical CID of the last
  operation in its accepted history. This is the `versionId` that resolution
  with no options returns. Where the stored `opid` is not the canonical CID, the
  CID is computed from the operation, as resolution computes it. A DID with no
  exportable history has no digest.
- **Encoding:** every string hashed is its UTF-8 bytes, a head CID is its
  canonical base32 string, and every digest is the full 32-byte SHA-256.
- **Bucket:** the first 4 bytes, big-endian, of SHA-256 of the DID string, as an unsigned
  integer, modulo the bucket count. The count is a power of two that the
  requester chooses (default 1024, at most 65,536).
- **Bucket digest:** SHA-256 of the bucket's entries, each `did` + `\n` + head
  CID, sorted in ASCII order and joined with `\n`. An XOR of entry hashes would
  update in constant time, but a peer that crafts a few hundred entries in one
  bucket can find two different subsets with the same XOR, so it is not used.
- **Root:** SHA-256 of the 32-byte bucket digests concatenated in bucket order,
  and the number of DIDs with a head.

**Why the head is enough.** Every update and delete names its predecessor's CID
in `previd`, inside the signed operation, and an accepted history is one chain
from the create in which each operation's `previd` names the one before it. So
the head's CID commits to the whole history: two nodes with the same head hold
the same accepted operations. A `previd` written in an older CID encoding is
still a hash of the predecessor inside the signed bytes, so the argument holds
for those too. In the code:

- **The chain.** Both ports add an update only by finding its predecessor in
  the accepted history: TypeScript `packages/gatekeeper/src/gatekeeper.ts:2357-2364`,
  Rust `rust/services/gatekeeper/src/events.rs:886-891`, with a
  missing predecessor deferred. They then either append it after the head
  (`gatekeeper.ts:2376-2379`, `events.rs:961-985`) or replace everything after
  the predecessor with it (`gatekeeper.ts:2384-2390`, `events.rs:990-996`). A
  receipt of an operation already in the history replaces that event in place
  (`gatekeeper.ts:2341-2345`), which leaves the operation unchanged. Direct
  submissions are checked against the head's `versionId` the same way
  (`gatekeeper.ts:742-748`, `rust/services/gatekeeper/src/store.rs:1014-1027`).
- **The head is `versionId`.** TypeScript resolution walks the whole history,
  keeps the last operation it applies, and sets `versionId` to the CID computed
  from that operation (`gatekeeper.ts:1524`, `:1696-1697`). Rust sets it from the event's `opid`, which
  startup repair makes canonical, or else from the computed CID
  (`rust/services/gatekeeper/src/resolver.rs:203-206`,
  `rust/services/gatekeeper/src/history_view.rs:77-80`, `:97-100`).

Receipt metadata (registry, time, ordinal) is not part of the head, so a
restamped operation is the same operation. When one node's head is an ancestor of
the other's, the heads still differ and the DID is exchanged. The narrowing step
only needs to find which DIDs differ; the full history of each such DID is sent,
as today's export sends it.

The bucket rules are the only new definition. A TypeScript node and a Rust node
must agree on the bucket digests and the root, and both run one vector file
(`tests/gatekeeper/sync-bucket-vectors.json`) that gives sets of DIDs and head
CIDs and the buckets and root they produce. Head CIDs need no vectors: they are
the `versionId`s both ports already agree on, and the parity flows already
compare them.

A peer that reports false digests can only make the requester miss that peer's
own operations. It could withhold them anyway, so the digests need no trust.

### Gatekeeper: the head index and two endpoints

Both ports keep each exportable DID's head CID in their event index
(`packages/gatekeeper/src/event-index.ts:33`, `rust/services/gatekeeper/src/event_index.rs`),
which every accepted-history write already goes through (`set`, `add`,
`delete`), built from the accepted replay snapshot at startup along with the
other views. At 65,000 DIDs the index holds about 7 MB.

The index also keeps, for the bucket count in use, which DIDs are in each bucket
and each bucket's digest. A head change marks only its own bucket dirty, and the
next summary recomputes the dirty buckets, each about 64 entries at 65,000 DIDs
and 1,024 buckets. A request for another bucket count builds that layout once
and keeps it too; at most four layouts are kept, and the least recently used is
dropped beyond that.

New routes, protected with the admin key like `/batch/export`
(`services/gatekeeper/server/src/v1-sync-router.ts:79`):

- `GET /api/v1/sync/summary?buckets=1024` returns
  `{ root, count, buckets: [<hex>...] }`, with each digest as 64 lowercase hex
  characters.
- `POST /api/v1/sync/digests` with `{ buckets: 1024, ids: [...] }` returns, for
  each listed bucket, its `[did, head]` pairs.

Operations are still read through `POST /batch/export` with a list of DIDs.

Both ports implement the routes, and the parity harness compares their answers
after importing the same fixtures.

### Mediator: the messages

The capability travels in the existing `sync` message. Old mediators ignore
fields they do not know, and answer with a full export as today.

1. **A sends `sync`** with `reconcile: 1`, `buckets`, `root`, `count` and the
   bucket digests, each sent as base64 of its first 16 bytes: about 24 KB for
   1024 buckets. B compares the root in full and each bucket by those 16 bytes.
2. **B receives it.**
   - Without `reconcile`, or if B's Gatekeeper lacks the summary route: a full
     export, as today.
   - Roots equal: B sends `sync-done` and nothing else.
   - A's `count` is 0 (a new node, or one with no index): a full export.
   - Otherwise B sends `digests`: its `[did, head]` pairs for the buckets that
     differ, split into messages under `MAX_MESSAGE_LENGTH`. The last of them
     carries `last: true`.
3. **A compares** each listed DID's head with its own, and sends `want` with the
   DIDs whose head differs or that it does not hold, at most 1,000 to a
   message. A handles each `digests` message on its own: it reads its own
   heads for the DIDs listed (`POST /api/v1/sync/digests` for those buckets) and
   answers with `want`. So neither side keeps any state between messages, a
   peer that goes quiet leaves nothing waiting, and `last: true` only marks the
   end of the exchange for logs and metrics. A DID that A holds and B lacks is
   fetched by B in B's own exchange.
4. **B answers each `want`** with ordinary `batch` messages for those DIDs.
   Receive handlers are not awaited (`connections.ts:48`), so each `want` goes on
   the existing serial export queue, the one `sync` uses, before any operations
   are fetched, and is answered through `sendOperations` with the same drain
   handling as `shareDb`. A burst of `want` messages therefore holds at most one
   batch in memory at a time. A imports them through the path it uses today.

Reconciling is used whenever both sides support it and A has an index, however
many buckets differ. Listing a differing bucket costs about 64 × (DID + CID)
bytes, roughly 8 KB, so listing all 1,024 buckets is about 8 MB, against a full
export of every operation at about 945 bytes each (about 62 MB at 65,500
operations, per peer). Changes scattered across the DIDs touch many buckets quickly
(1,000 changed DIDs touch about 640 of 1,024 buckets), so a threshold on the
share of differing buckets would fall back to the full export after a small
backlog.

Each node runs its own exchange when it connects, so A and B each fetch what they
lack. `digests`, `want` and `sync-done` go to one peer and are never relayed. A
new mediator whose own Gatekeeper lacks the summary route sends a plain `sync`.

A DID whose head on A is a descendant of its head on B is sent anyway, because
the heads show only that the two differ. The redundant transfer is bounded by the
number of DIDs that differ.

**DIDs whose histories stay different.** When one Gatekeeper rejects or defers
operations that the other accepted, for example while it lacks a controller's
history, the two heads of that DID stay different, and its operations are
exchanged again on every reconnection. The same happens when two nodes hold
different accepted branches. The cost is bounded by the number of such DIDs,
which is small, and it is what a full export does for those DIDs today. The
receiving Gatekeeper still decides what to accept. Nothing is added to track or
suppress these DIDs.

### What it costs

| Case | Today | With this design |
|---|---|---|
| Reconnection, nothing changed | every operation (about 65,500 per peer, 62 MB) | one summary each way, about 24 KB, and `sync-done` |
| Reconnection, k DIDs changed | every operation | the summary, the listed buckets (about 64 DIDs each at 65,000 DIDs and 1024 buckets), and k DIDs' operations |
| New node | every operation | every operation (the full-export fallback) |
| Reconnection after a scattered backlog (1,000 DIDs changed) | every operation | the summary, about 640 listed buckets (about 5 MB of heads), and 1,000 DIDs' operations |
| DIDs whose histories stay different | every operation | those DIDs' operations, on every reconnection |

The mediator holds a `digests` message's pairs only while it handles that
message. The Gatekeeper's index and its bucket
layouts last for the life of the process and are shared by every connection;
nothing is kept per peer.

### Failures

- **A connection that drops mid-exchange** leaves nothing to clean up. The next
  connection starts again from the summary.
- **A peer that never answers,** or answers with a legacy full export, leaves
  nothing to clean up, since no state waits for a reply. Gossip carries new operations, and the next connection compares again.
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

0. **Retry a failed self-merge.** A node gets its own `hyperswarm` receipt for an
   operation by merging what it relays (`export.ts:56-70`): the queue is cleared,
   the operations are relayed, and then merged. If that merge fails, the receipt
   is lost, and today only a later full export from a peer happens to supply it.
   Reconciliation compares operations, not receipts, so it will not. The mediator
   writes the operations it is about to relay to a durable pending-merge list
   before it clears them from the Gatekeeper's queue, removes them only after
   they are merged and processed, and retries what is left at startup and on
   the next pass. `importBatch` must also pass on a failed chunk import
   (`hyperswarm-mediator.ts:434-437` logs and continues), so that `mergeBatch`
   cannot report success for a chunk that was not imported. Tests cover a
   mediator stopped between relay and merge, and a chunk import that fails and
   then succeeds on retry. This is needed whether or not the rest of the plan
   lands.
1. **Bucket rules and the TypeScript index.** The bucket and root definition,
   the vector file, the head index in `EventIndex`, and both routes. Tests check
   that each head equals the `versionId` resolution returns after imports,
   preferred-sibling replacement, replay, deletion and garbage collection, and
   that a restamped receipt changes no head.
2. **The Rust index and routes,** run against the same vectors, plus parity
   flows comparing `summary` and `digests` after the same imports.
3. **The mediator exchange.** The `reconcile` fields, the three new messages, and
   the fallbacks. Unit tests with fake connections cover: equal roots; a few
   differing DIDs; divergent branches; a new node; a peer that sends a plain
   `sync`; a peer that ignores `reconcile` and answers with a full export; a peer that
   goes quiet after `sync`; a Gatekeeper without the routes;
   and a dropped connection; several `want` messages against a blocked
   connection. A signed-fixture test checks that two nodes reach the same
   accepted histories as through a full export, including restamped receipts.
4. **Metrics,** in the same PR: `mediator_sync_total{mode="full|reconciled|equal"}`,
   and the DIDs and operations each exchange requested and sent.
5. **Measurement on the scale rig** (`docs/plans/scale-testing-1627.md`,
   experiments C and D). With a preloaded history of about 65,000 DIDs across
   five nodes, before and after:
   - operations and bytes sent per reconnection (`mediator_operations_exported_total`
     and the new metrics), with nothing changed and after a scattered backlog of
     about 1,000 changed DIDs;
   - peak resident memory of the mediator and the Gatekeeper on restart;
   - time for a new node to reach every operation, which should not change;
   - time until every node agrees after restarting one node, then a quarter of them.

## Open questions

- **Receipts lost before step 0.** Step 0 stops new losses, but a node may
  already lack its own `hyperswarm` receipt for an operation from an earlier
  failed merge. Today a full export from a peer repairs that; once every peer
  reconciles, nothing will. Is one full export per node after the upgrade worth
  it, or are such receipts rare enough to leave? They affect only `confirm: true`
  resolution of those versions on that node.
- **Where the buckets are computed.** This plan computes them in both
  Gatekeepers. Since the digest is the head CID, the mediator could compute them
  instead from a bulk read of heads. No such read exists today:
  `getDIDs({ resolve: true })` resolves and returns every document
  (`gatekeeper.ts:1795-1838`), which is much heavier than the heads alone. A
  paged `GET /api/v1/sync/heads` returning `[did, head]` would be a small route
  in each port, served from the event index. The mediator would then read about
  8 MB and hash 65,000 entries per exchange, tens of milliseconds, and the bucket
  rules would exist only in the mediator, so the cross-port bucket vectors would
  not be needed. The cost per exchange grows with the number of DIDs, where the
  Gatekeeper option answers from a cache. At today's sizes the heads route looks
  like the simpler choice.
- **Periodic comparison on open connections.** With a cheap summary, peers could
  compare roots every few minutes and fill gaps left by missed gossip, which
  today are filled only at the next connection. Include it in step 3, or leave
  it for later?
- **Bucket count.** 1024 by default, chosen by the requester. Should it grow with
  the number of DIDs instead, so that each bucket holds about 64?
