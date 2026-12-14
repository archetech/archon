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

### Head CIDs in buckets (chosen)

Each node takes, for each DID, the canonical CID of the head of its accepted
history, and groups DIDs into buckets with a digest of each bucket. Two nodes
compare bucket digests, then the heads in buckets that differ, and send the
operations of DIDs whose heads differ. It is a two-level hash tree specialised
to how operations group.

- It works for any pair, divergent sets and new pairs, and keeps no state
  between connections.
- A reconnection after a few minutes costs one summary message and a few small
  ones.
- A new node falls back to the full export, which it needs anyway.
- A DID's head is already known wherever its accepted history is written, so
  each Gatekeeper keeps one CID per DID. The buckets are computed by the
  mediator, so the bucket rules exist in one place.

## Design

### What is compared

- **DID digest: the head CID.** For a DID that `exportBatch` would export (one
  with at least one non-`local` operation), the canonical CID of the last
  operation in its accepted history. This is the `versionId` that resolution
  with no options returns. Where the stored `opid` is not the canonical CID, the
  CID is computed from the operation, as resolution computes it. A DID with no
  exportable history has no digest.
- **Encoding:** every string hashed is its UTF-8 bytes, a head CID is its
  canonical base32 string, and every digest is the full 32-byte SHA-256.
- **Bucket count:** the requester's number of DIDs with a head divided by 64,
  rounded up to a power of two, and kept between 256 and 65,536. It is 1,024 at
  65,000 DIDs and 65,536 at 4 million. The requester sends it in `sync`, and the
  other side uses it.
- **Bucket:** the first 4 bytes, big-endian, of SHA-256 of the DID string, as an
  unsigned integer, modulo the bucket count.
- **Bucket digest:** SHA-256 of the bucket's entries, each `did` + `\n` + head
  CID, sorted in ASCII order and joined with `\n`. An XOR of entry hashes would
  update in constant time, but a peer that crafts a few hundred entries in one
  bucket can find two different subsets with the same XOR, so it is not used.
- **Root:** SHA-256 of the 32-byte bucket digests concatenated in bucket order,
  followed by the number of DIDs with a head as an unsigned 64-bit big-endian
  integer. The mediator vectors include it.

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
  from that operation (`gatekeeper.ts:1524`, `:1696-1697`). Rust sets it from the
  event's `opid`, which startup repair makes canonical, or else from the computed
  CID (`rust/services/gatekeeper/src/resolver.rs:203-206`,
  `rust/services/gatekeeper/src/history_view.rs:77-80`, `:97-100`).

Receipt metadata (registry, time, ordinal) is not part of the head, so a
restamped operation is the same operation. When one node's head is an ancestor of
the other's, the heads still differ and the DID is exchanged. The narrowing step
only needs to find which DIDs differ; the full history of each such DID is sent,
as today's export sends it.

The bucket rules live only in the mediator, which has unit tests and its own
vector file (`tests/mediators/hyperswarm-buckets-vectors.json`) giving sets of
DIDs and head CIDs and the bucket count, buckets and root they produce. Head
CIDs need no vectors: they are the `versionId`s both Gatekeeper ports already
agree on, and the parity flows compare them.

A peer that reports false digests can only make the requester miss that peer's
own operations. It could withhold them anyway, so the digests need no trust.

### Gatekeeper: the head index and one route

Both ports keep each exportable DID's head CID in their event index
(`packages/gatekeeper/src/event-index.ts:33`, `rust/services/gatekeeper/src/event_index.rs`),
which every accepted-history write already goes through (`set`, `add`,
`delete`), built from the accepted replay snapshot at startup along with the
other views. A write updates the entry only when the head changes. At 65,000
DIDs the index holds about 7 MB.

A new route, protected with the admin key like `/batch/export`
(`services/gatekeeper/server/src/v1-sync-router.ts:79`):

- `GET /api/v1/sync/heads?after=<did>&limit=<n>` returns
  `{ heads: [[did, head], ...], next }`, ordered by DID in ASCII order, with
  `next` the DID to pass as `after` for the following page and absent on the
  last page. `head` is the canonical CID. `limit` defaults to 10,000, and a
  larger value is answered with at most 10,000.
- `POST /api/v1/sync/heads` with `{ dids: [...] }` (at most 10,000) returns
  `{ heads: [[did, head], ...] }` for those DIDs that have one, so a lookup
  costs what it is asked for, not a scan of every head.

Operations are still read through `POST /batch/export` with a list of DIDs.

Both ports implement the route, and the parity flows compare its answers after
importing the same fixtures.

### Mediator: the buckets

For each exchange, the mediator reads every head from its Gatekeeper through
`/sync/heads` and computes the bucket count, buckets, digests and root from that
read. At 65,000 DIDs that is about 8 MB read locally and tens of milliseconds of
hashing per exchange. The cost grows with the number of DIDs; at about a million
DIDs, computing the buckets in the Gatekeeper instead is worth reconsidering,
and that would not change the messages.

### Mediator: the messages

The capability travels in the existing `sync` message. Old mediators ignore
fields they do not know, and answer with a full export as today.

1. **A sends `sync`** with its summary: `reconcile: 1`, `buckets` (the bucket
   count), `root`, `count` and the bucket digests, each sent as base64 of its first 16 bytes:
   about 24 KB at 1,024 buckets (65,000 DIDs), and about 1.5 MB at 65,536
   buckets (4 million DIDs). B compares the root in full and each bucket by those
   16 bytes.
2. **B receives it.**
   - Without `reconcile`, or if B's Gatekeeper lacks the heads route: a full
     export, as today.
   - A's `count` is 0 (a new node, or one with no index): a full export.
   - A's `buckets` is not a power of two from 256 to 65,536, or the number of
     digests is not `buckets`: a full export, as for an old peer.
   - Otherwise B reads its own heads page by page, computes its buckets with
     A's bucket count, and compares. An incoming `sync` goes on the outbound
     queue (see "Queues" below). Roots equal: B sends `sync-done` and nothing
     else.
   - Roots different: B keeps only the numbers of the buckets that differ (at
     most 65,536) and discards the head read. It then pages through its heads a
     second time and sends `digests`, its `[did, head]` pairs in those buckets,
     one page at a time in messages under `MAX_MESSAGE_LENGTH`; the cursor for
     the next page is all a listing in progress holds. The last message carries
     `last: true`.
3. **A compares** each listed DID's head with its own, and sends `want` with the
   DIDs whose head differs or that it does not hold, at most 1,000 to a
   message. A handles each `digests` message on its own: it looks up its own
   heads for just the DIDs listed (`POST /api/v1/sync/heads`, in chunks of
   10,000) and answers with `want`, so the work is proportional to what the
   peer listed. `digests` messages go on the inbound queue (see "Queues"
   below), so they are handled while this node's own listing is still being
   sent. So neither side keeps
   any state between messages, a peer that goes quiet leaves nothing waiting, and
   `last: true` only marks the end of the exchange for logs and metrics. A DID
   that A holds and B lacks is fetched by B in B's own exchange.
4. **B answers each `want`** with ordinary `batch` messages for those DIDs.
   Each `want` goes on the outbound queue before any operations are
   fetched, and is answered through `sendOperations` with the same drain
   handling as `shareDb`, so a burst of `want` messages holds at most one batch
   in memory at a time. A imports them through the path it uses today.

**Queues.** Receive handlers are not awaited (`connections.ts:48`), so the
mediator puts the work into two serial queues, each handling one item at a
time:

- **Outbound** (the existing export queue): answering a `sync` (a full head
  read for the summary, then the listing as a second paged read, or a full
  export) and answering a `want`. One head read
  or export runs at a time however many peers connect. A listing is not one
  item: after each `digests` message is written and drained, the next page is
  put back at the end of the queue as its cursor, so a `want` that arrived meanwhile is
  answered before the listing continues. Requests therefore wait behind at most
  one listing message, not the whole listing.
- **Inbound:** handling a `digests` message, which is a lookup of the DIDs it
  lists and a small `want`. It never waits behind an outbound listing, so when
  two peers send each other long listings at the same time (about 500 MB in
  some 60 messages each if every bucket differs at four million DIDs), each
  still compares what it receives and sends `want` while its own listing goes
  out.

Inbound work is a local lookup and drains quickly. What waits on either queue is
bounded per connection at 64 MB of messages; past that, the connection is
destroyed, as a write blocked past the drain timeout is today, and the next
connection compares again. Nothing is lost, since the exchange keeps no state.
This is bounded buffering with disconnect and retry on overflow: a mediator
that keeps up with its peers never reaches the limit, but one that is slower
than its senders for long enough can reach it without stalling, and then
makes progress one connection at a time. The scale rig measures that case
(step 5).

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
new mediator whose own Gatekeeper lacks the heads route sends a plain `sync`.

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

Roots are compared only when peers connect. A gap left by missed gossip between
reconnections is filled at the next connection, as today.

### What it costs

Per peer, at 65,000 DIDs and 1,024 buckets unless stated:

| Case | Today | With this design |
|---|---|---|
| Reconnection, nothing changed | every operation (about 65,500, 62 MB) | one summary each way, about 24 KB, and `sync-done` |
| Reconnection, k DIDs changed | every operation | the summary, the listed buckets (about 64 DIDs each), and k DIDs' operations |
| Reconnection after a scattered backlog (1,000 DIDs changed) | every operation | the summary, about 640 listed buckets (about 5 MB of heads), and 1,000 DIDs' operations |
| Reconnection at 4 million DIDs, nothing changed | every operation | one summary each way, about 1.5 MB at 65,536 buckets, and `sync-done` |
| New node | every operation | every operation (the full-export fallback) |
| DIDs whose histories stay different | every operation | those DIDs' operations, on every reconnection |

Each exchange also costs each side one local read of every head (about 8 MB at
65,000 DIDs) and the hashing of the buckets, for the summary only. Each
`digests` message costs A a lookup of just the DIDs it lists. A listing costs B a second paged read of its heads. The mediator
holds a full head read only while it builds a summary, one at a time on the
outbound queue, and otherwise one page of heads (about 1.3 MB at 10,000 heads)
and one `digests` message at a time. So memory does not grow with the size of
a listing. It still grows with the number of connected peers, each of which
can have up to 64 MB of messages waiting before it is disconnected. The Gatekeeper's head index lasts for the
life of the process and is shared by every connection; nothing is kept per peer.

### Failures

- **A connection that drops mid-exchange** leaves nothing to clean up. The next
  connection starts again from the summary.
- **A peer that never answers,** or answers with a legacy full export, leaves
  nothing to clean up, since no state waits for a reply. Gossip carries new
  operations, and the next connection compares again.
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
   the next pass. An HTTP success is not completion: `processEvents` can answer
   `{ busy: true }`, or leave events pending, without throwing, and
   `mergeBatch` today only logs the answer. An operation leaves the list when
   its import rejected it, or when, after `processEvents` answers without
   `busy`, the mediator reads the DID's events from its Gatekeeper
   (`exportDIDs`) and finds that operation in the accepted history: with a
   `hyperswarm` receipt where its expected registry is `hyperswarm`, and with
   any receipt otherwise, since every operation is queued for Hyperswarm
   (`gatekeeper.ts:1147`) and a chain-confirmed one keeps its chain receipt
   after the merge. It also leaves the list when the accepted history no longer
   holds it: a node accepts what it relays, so it is missing only where a
   preferred sibling of it, or of an operation before it, displaced it, and its
   evidence is kept with the candidates. A busy
   answer, or an operation still pending, leaves it on the list for the next
   pass, so unrelated pending imports delay nothing but their own operations.
   `importBatch` must also pass on a failed chunk import
   (`hyperswarm-mediator.ts:434-437` logs and continues), so that `mergeBatch`
   cannot report success for a chunk that was not imported. Tests cover a
   mediator stopped between relay and merge, a chunk import that fails and
   then succeeds on retry, a `busy` answer, an operation left pending, a
   chain-confirmed operation that leaves the list after its merge, an
   operation displaced by a preferred sibling, and a
   restart with operations on the list. This is needed whether or not the rest of the plan
   lands.

   **One-time recovery of receipts already lost.** Before a mediator first
   advertises `reconcile`, it merges once every operation whose expected
   registry is `hyperswarm`, chosen operation by operation: the creation's own
   registry for a creation, and for an update or delete the registry of the
   state it follows. A DID can migrate, so a whole history is never selected or
   skipped by its current registry: the old registry confirms a migration, and
   the new one governs what follows it. The operations are read from its own
   Gatekeeper with `exportBatch` as `shareDb` reads them today, exactly as it
   merges what it relays, through the pending-merge list and with the same
   rule for completion. A receipt the node already holds is found known and
   changes nothing; one lost to an earlier failed merge is restored. It costs one
   local pass, about what one peer's full export costs today, once. A durable
   marker is written once every selected operation has completed or is on the
   pending-merge list, and an interrupted pass runs again at the next start, so
   `reconcile` is never advertised before the pass completes, while an
   operation that stays pending is retried from the list instead of holding the
   marker back. Tests cover a node with an equal head but a missing
   `hyperswarm` receipt through the upgrade and a restart, a pass interrupted
   part way, a `busy` answer during the pass, and DIDs that migrated into and
   out of `hyperswarm` with receipts missing before each migration.
1. **The TypeScript head index and route.** The head index in `EventIndex` and
   both `/api/v1/sync/heads` routes (paged listing and lookup by DID). Tests check that each head equals the `versionId`
   resolution returns after imports, preferred-sibling replacement, replay,
   deletion and garbage collection, that a restamped receipt changes no head,
   that `local`-only DIDs are left out, and that paging returns every DID once, and that a lookup returns only the DIDs asked for.
2. **The Rust head index and route,** with the same tests, plus parity flows
   comparing `/sync/heads` after the same imports.
3. **The mediator exchange.** The bucket rules with their unit tests and vector
   file, the `reconcile` fields, the three new messages, and the fallbacks. Unit
   tests with fake connections cover: equal roots; a few differing DIDs; a
   scattered backlog; divergent branches; a new node; a peer that sends a plain
   `sync`; a peer that ignores `reconcile` and answers with a full export; a peer
   that goes quiet after `sync`; a `sync` with an invalid bucket count or the
   wrong number of digests; a Gatekeeper without the heads route; a dropped
   connection; several `want` messages against a blocked connection; and a
   listing split over many `digests` messages, handled one at a time; and a burst
   of `sync` and `digests` messages against a delayed heads route, checking that
   one head read runs at a time, and a stalled queue that reaches the per-connection
   limit, checking that the connection is closed and nothing more is held; and two
   peers sending each other listings with every head different and larger than
   the limit at the same time, checking that both finish and that queued `want`
   bytes stay within two listing messages' worth of requests (the wants for the
   page just sent can still wait while the next page is read); and several peers
   receiving listings at once, checking that the mediator holds one head read
   or one page at a time besides what waits on each connection. A
   signed-fixture test checks that two nodes reach the same accepted histories
   as through a full export, including restamped receipts.
4. **Metrics,** in the same PR: `mediator_sync_total{mode="full|reconciled|equal"}`,
   where `reconciled` counts the exchanges whose roots differed at reconnection,
   and the DIDs and operations each exchange requested and sent.
5. **Measurement on the scale rig** (`docs/plans/scale-testing-1627.md`,
   experiments C and D). With a preloaded history of about 65,000 DIDs across
   five nodes, before and after:
   - operations and bytes sent per reconnection (`mediator_operations_exported_total`
     and the new metrics), with nothing changed and after a scattered backlog of
     about 1,000 changed DIDs;
   - peak resident memory of the mediator and the Gatekeeper on restart, and the
     time the mediator spends reading heads and hashing buckets per exchange;
   - time for a new node to reach every operation, which should not change;
   - time until every node agrees after restarting one node, then a quarter of them;
   - progress when one node is held slower than its peers (an iptables `limit`
     rule) for a sustained period: how often it reaches the 64 MB limit, and
     that it still reaches every operation.

## Decisions

- **The mediator computes the buckets** from a paged heads read: one simple
  route in each Gatekeeper, and the bucket rules in one place.
- **The bucket count grows with the number of DIDs** (DIDs ÷ 64, a power of two
  from 256 to 65,536): each bucket listing stays about 64 entries as the network
  grows.
- **No periodic root checks for now:** gaps between reconnections are filled at
  the next connection, as today; revisit if the metrics or the scale rig show
  drift.
- **Receipts lost before step 0 are restored once** by a local merge of every
  `hyperswarm` operation before reconciliation is first advertised: a mixed
  network only gives repair a chance, and one local pass costs no more than one
  of today's full exports.
