# Archon Hyperswarm Mediator — Service Specification

Language-agnostic contract for the **Hyperswarm mediator** — the service
that carries Archon DID operations between nodes over the public
[hyperswarm](https://github.com/holepunchto/hyperswarm) P2P network.

The canonical implementation is
[services/mediators/hyperswarm/](../../../../services/mediators/hyperswarm/).
Any implementation that honors this spec is drop-in compatible: other nodes
on the hyperswarm topic will exchange operations with it without modification.

> **Related specs.** Reads from / writes to the
> [Gatekeeper](../../gatekeeper/README.md) via HTTP, resolves its own node DID
> through the [Keymaster](../../keymaster/README.md), and advertises an IPFS
> peer identity via Kubo. Read those specs first.

---

## 1. Service responsibilities

The hyperswarm mediator is a relay. The only state it keeps is the list of
operations it relayed whose own receipts are not yet processed (§4.5). On
startup it:

1. Reads its own node DID from `ARCHON_NODE_ID` (must already exist in the
   associated Keymaster).
2. Joins a single public hyperswarm topic derived from `ARCHON_PROTOCOL`.
3. Announces its own IPFS peer ID and multiaddrs on that DID document
   (`didDocumentData.node`), so other nodes can peer with it directly.
4. Runs three concurrent loops:
   - **Export loop** — periodically flushes the Gatekeeper's `hyperswarm`
     registry queue to all connected peers, then clears the queue.
   - **Connection loop** — announces itself with `ping` and walks known
     peer DIDs to maintain IPFS peering.
   - **Sync queue** — on every new peer connection, once the import queue
     is idle, sends the peer `sync` with a summary of this node's heads, so
     that the two can exchange only the DIDs whose histories differ (§3.4).
5. Accepts inbound messages (`batch`, `queue`, `sync`, `ping`, `digests`,
   `want`, `sync-done`) from peers and feeds operations into the import
   queue → Gatekeeper `importBatch` / `processEvents`.

It is **not** responsible for:

- DID storage or resolution (Gatekeeper does that)
- wallet or key management (Keymaster)
- anchoring to any blockchain (satoshi-mediator)
- Lightning / zaps (lightning-mediator)

The mediator carries **no private key material**. Its only trust surface
is the admin API key it uses to call Gatekeeper and Keymaster on the
local node.

---

## 2. Hyperswarm topic and peering

### 2.1 Topic derivation

```
topic = sha256(ARCHON_PROTOCOL)         // 32 bytes, used as the hyperswarm discovery key
```

`ARCHON_PROTOCOL` is set in `services/mediators/hyperswarm/src/config.js`. It
names the wire format rather than the release, so it stays put across releases
that do not change what nodes exchange. All nodes that want to peer
MUST share the same protocol string.

Each mediator joins the topic as both **client** and **server** (`{client:
true, server: true}`) so peers can dial either direction.

A mediator does not connect to every peer on the topic. It opens connections until it
holds `ARCHON_HYPR_MAX_PEERS` (default `8`), choosing from the peers a lookup returns,
which the DHT draws at random. It goes on accepting connections after that, so it can
hold more than the limit, up to 64 connections in all (or `ARCHON_HYPR_MAX_PEERS` if
that is larger). A connection from another peer beyond that is closed
(`mediator_refused_connections_total`); a peer that connects again replaces its own
connection and is never refused. Every operation is sent to every peer, so the limit sets how
many messages the network carries for one operation; a node reaches the rest of the
network through its peers' peers.

### 2.2 Peer identification

Three layers of identity are in play:

| Layer | What | Lives where |
| --- | --- | --- |
| Transport | hyperswarm peer keypair (ed25519) | generated per process, printed as `shortName(key)` in logs |
| Application | `ARCHON_NODE_NAME` free-form label | exchanged in every message's `node` field |
| Protocol | node DID (`ARCHON_NODE_ID`) | resolved via Keymaster, published in `ping.peers[]` |

The DID is the stable identity across restarts. The hyperswarm keypair is
regenerated every process lifetime (the connection is ephemeral; identity
comes from the DID document contents).

### 2.3 IPFS peering

On startup, the mediator:

1. Resets the local IPFS peering list (`ipfs peering rm --all`).
2. Publishes its own IPFS peer ID + multiaddrs to its node DID document
   via `keymaster.mergeData(nodeDID, { node: { name, ipfs: { id, addresses } } })`.
3. On receiving `ping` messages with `peers[]`, resolves each peer DID,
   extracts `didDocumentData.node.ipfs`, and calls `ipfs peering add`.

A peer is tracked by DID suffix, so aliases collapse to one entry. An attempt
fails when the DID cannot be resolved, its document has no `node.ipfs`, or none
of its addresses can be dialed; each can be transient (a busy Gatekeeper, a DID
not yet imported, a briefly unreachable node). A failed peer is retried after
1 minute, doubling to at most 30 minutes, until it succeeds. Pings and the
60-second connection loop both trigger retries that are due; one pass runs at a
time. Every DID that resolved to IPFS node info is announced in this node's
`ping.peers[]`, including one it cannot dial yet: other nodes may reach it. A DID
that resolves to this node's own IPFS node is ignored and not retried.

A peer's `addresses` are whatever its DID document says, so they are not dialed
as given. Only a multiaddr that begins with a public IP address written out in
full (`/ip4/…` or `/ip6/…`) is tried, and at most sixteen for one peer. A name
(`/dns4/…`), a private, loopback or link-local address, and anything that is not
a multiaddr are skipped without a connection being opened. A node advertises
only public IP addresses of its own, so this drops nothing an honest peer sends.
When an entry for the same IPFS node is already on the peering list, the
addresses just dialed come first and the entry keeps at most sixteen.

The DIDs a peer announces are its claim, so the mediator bounds what they can
make it hold, resolve and dial. A network has a few dozen nodes, and a ping
lists every node its sender knows, so none of these bounds is reached by real
announcements:

| Bound | Value | When reached |
| --- | --- | --- |
| DIDs tracked | 1,024 | A new DID replaces the tracked DID that has failed most often; with none that has failed, it is not added. A real peer that was removed is offered again by the next ping that lists it. |
| DIDs one peer's pings may add | 256 | Further DIDs from that peer are not added. |
| IPFS nodes on the peering list | 100 | Kubo keeps a connection open to each entry. Another node is not written; its DID is retried with the usual backoff and is still announced. A further DID of a node already on the list is peered. |

A `peers` value that is not an array, and entries that are not strings of at
most 256 characters starting with `did:`, are ignored.

The goal is convergent IPFS peering across the hyperswarm: every node
discovers every other node's IPFS endpoint and pins peering with it.

---

## 3. Wire protocol

Every message is a single UTF-8 JSON object per hyperswarm `conn.write`
call. There is no length framing — the receiver uses `JSON.parse` on the
entire `data` event buffer. **Messages MUST fit within one write-buffer
boundary (8 MB in the reference implementation).** Senders that build
larger batches split them recursively before sending.

> **Note.** The reference implementation computes the limit as
> `8 * 1024 * 1014` (note `1014`, not `1024`), so the actual cap is
> 8,118,272 bytes (~7.74 MB). This is almost certainly a typo, but
> documents the current behavior.

### 3.1 Envelope

Every message shares:

```jsonc
{
  "type":   "batch" | "queue" | "sync" | "ping" | "digests" | "want" | "sync-done",
  "time":   "<RFC 3339>",                // producer clock; informational
  "node":   "<free-form node name>",      // e.g. "gondor" — matches ARCHON_NODE_NAME
  "relays": ["<hexkey>", ...]             // peer keys this message has already passed through
}
```

The `relays` field prevents infinite forwarding loops. A relayer appends
its own peer key before forwarding.

### 3.2 `batch` message

Carries an array of DID `Operation`s pulled from the sender's Gatekeeper
DID chains.

```jsonc
{
  "type": "batch",
  "time": "...",
  "node": "...",
  "relays": [],
  "data": [Operation, ...]                // bare operations, not GatekeeperEvents
}
```

On receipt: the receiver wraps each operation in a `GatekeeperEvent`
(registry `"hyperswarm"`, ordinal `[producerTime, index]`, time = now)
and submits via `gatekeeper.importBatch(events)`. See
[§4.2](#42-mergebatch).

### 3.3 `queue` message

Same payload as `batch`, but the sender is **relaying operations from
its local outbound queue** (the Gatekeeper's `hyperswarm` registry
queue) rather than from its DB. The receiver MUST:

1. `importBatch` the payload (as with `batch`).
2. Append the sender's peer key to `relays`.
3. Forward the message to every other peer not already in `relays`, without
   waiting for any of them to read it (§4.4).

### 3.4 `sync` message

Sent once on each new connection. Senders SHOULD wait until their own import
queue is idle before emitting `sync` to avoid echoing in-flight batches back.

A `sync` that carries a summary of the sender's heads asks the receiver to
reconcile (#1991):

```jsonc
{
  "type": "sync",
  "time": "...",
  "node": "...",
  "relays": [],
  "reconcile": 1,
  "buckets": 1024,                        // the bucket count (§3.11)
  "count": 65000,                         // DIDs with a head
  "root": "<base64 of 32 bytes>",         // §3.11
  "digests": ["<base64 of 16 bytes>", ...] // each bucket digest's first 16 bytes, in bucket order
}
```

A node sends a summary only after its one-time receipt recovery (§4.5) has
finished, and only when its Gatekeeper serves `/api/v1/sync/heads` and it holds
at least one DID. Otherwise it sends a plain `sync` with none of these fields.

The receiver answers with a full export (below) when the `sync` has no
`reconcile: 1`, when `count` is 0, when `buckets` is not a power of two from 256
to 65,536, when `digests` does not hold exactly `buckets` entries of the shape
shown, when `root` is not base64 of 32 bytes, or when its own Gatekeeper cannot
list heads. Otherwise it reads its own heads, computes its buckets with the
sender's bucket count, and compares:

- **Roots equal:** it sends `sync-done` and nothing else.
- **Roots differ:** it keeps only the numbers of the buckets whose digests
  differ, then pages through its heads again and sends `digests` messages
  listing its `[did, head]` pairs in those buckets, one page of heads at a time.
  The last message carries `last: true`.

The full export streams `batch` messages that together cover the receiver's
entire Gatekeeper DB, as every `sync` was answered before reconciliation:

```
for did_batch in chunks(getDIDs(), 1000):
    events = gatekeeper.exportBatch(did_batch)         // non-local events only
    operations = events.map(e => e.operation)
    send_batch(conn, operations)                        // splits if > 8 MB
    wait until conn has drained                         // see §4.3
```

Each node runs its own exchange when it connects, so each fetches what it
lacks. A mediator that does not know `reconcile` ignores the extra fields and
answers with a full export.

### 3.5 `ping` message

Liveness + peer announcement.

```jsonc
{
  "type": "ping",
  "time": "...",
  "node": "...",
  "relays": [],
  "peers": ["<DID>", ...]                 // DIDs of peers the sender knows
}
```

The receiver updates `connectionInfo[peerKey].nodeName` and walks
`peers[]` to add new IPFS peerings (see 2.3 for retries).

### 3.6 Batch size limit

Sender, for a `batch` message: 8 MB per single `conn.write`. If a batch
exceeds the limit, recursively split in half and send each half. If a single
operation exceeds the limit, log an error and drop it.

Sender, for a `queue` message: at most 1,000 operations and 1 MB of
serialized operations (§4.1).

Receiver: a message larger than three times the sender's limit in bytes (a
sender counts UTF-16 code units, at most three bytes each) is refused before it
is parsed. Garbage messages fail JSON parse and are logged + counted. The import queue holds at most 10,000 batches
and 256 MB of messages. A full export of a database of 65,000 operations is
about 60 MB of messages and a `queue` message is at most 1 MB, so this leaves
room for several full exports at once. A `batch` or `queue` message that would
pass either bound is refused: it is not imported, a refused `queue` is not
relayed, and it is not recorded as seen (§3.7), so a later copy of it is
imported. The `mediator_refused_batches_total` counter tracks these, and
`mediator_import_queue_bytes` reports what waits. Operations in a refused batch
reach the node again from the next reconciliation with a peer that holds them.

### 3.7 Deduplication

A sender's retransmits (e.g. via `queue` → relay) may reach the same
receiver multiple times. The receiver MUST hash each incoming batch
(`cipher.hashJSON(operations)`) and drop duplicates:

```
batchesSeen.add(hash(data))         // in-memory, ephemeral
```

The `mediator_duplicate_batches_total` counter tracks these drops. The set
keeps the 50,000 hashes most recently added or seen, which covers hours of
gossip, while a relayed copy arrives seconds after the first. A forgotten hash
only means that a later copy is imported again, which the Gatekeeper treats as a
repeat. A batch that is refused (§3.6) or not imported, because the Gatekeeper
was not ready or the import failed, is removed from the set so that its next
copy is imported.

### 3.8 `digests` message

A page of the sender's heads in the buckets that differ, in answer to a `sync`
with a summary.

```jsonc
{
  "type": "digests",
  "time": "...",
  "node": "...",
  "relays": [],
  "heads": [["<DID>", "<head CID>"], ...],
  "last": true                            // only on the last message of the listing
}
```

The receiver looks up its own heads of the listed DIDs
(`POST /api/v1/sync/heads`) and sends `want` for each DID whose head differs or
that it does not hold. A message whose `heads` is not a list of
`[DID, CID]` string pairs is ignored. `last` only marks the end of the listing for
logs; nothing waits for it.

### 3.9 `want` message

Asks for the operations of up to 1,000 DIDs.

```jsonc
{
  "type": "want",
  "time": "...",
  "node": "...",
  "relays": [],
  "dids": ["<DID>", ...]
}
```

The receiver answers with ordinary `batch` messages carrying those DIDs'
operations (`exportBatch`), with the same splitting and drain handling as a full
export. A `want` with no DIDs, more than 1,000, or anything that is not a DID is
ignored.

### 3.10 `sync-done` message

Sent in answer to a `sync` with a summary whose root equals the receiver's. It
carries only the envelope.

`digests`, `want` and `sync-done` go to one peer and are never relayed.

### 3.11 Heads and buckets

The bucket rules are in `services/mediators/hyperswarm/src/buckets.ts`, with
vectors in `tests/mediators/hyperswarm-buckets-vectors.json`.

- **Head:** for each DID that `exportBatch` would export, the canonical CID of
  the last operation in its accepted history, as `GET /api/v1/sync/heads` lists
  it. It equals the `versionId` resolution returns.
- **Bucket count:** the number of DIDs with a head divided by 64, rounded up to a
  power of two, and kept between 256 and 65,536. The sender of `sync` sets it,
  and the receiver uses the sender's.
- **Bucket:** the first 4 bytes, big-endian, of SHA-256 of the DID's UTF-8 bytes,
  as an unsigned integer, modulo the bucket count.
- **Bucket digest:** SHA-256 of the bucket's entries, each `did` + `\n` + head,
  sorted in ASCII order and joined with `\n`. An empty bucket's digest is
  SHA-256 of the empty string.
- **Root:** SHA-256 of the 32-byte bucket digests concatenated in bucket order,
  followed by the number of DIDs with a head as an unsigned 64-bit big-endian
  integer.

Two nodes with the same root hold the same accepted operations, since a head's
CID commits to its whole history through each operation's `previd`. Receipt
metadata is not part of a head, so an operation received again with a new receipt
is the same operation.

---

## 4. Gatekeeper interaction

### 4.1 Export loop (outbound)

Interval: `ARCHON_HYPR_EXPORT_INTERVAL` seconds (default `2`). On each tick:

1. `queue = gatekeeper.getQueue("hyperswarm")` — grab the outbound queue.
2. Split it, in order, into parts of at most 1,000 operations and 1 MB of
   serialized operations; an operation larger than that is a part by itself.
   For each part in turn:
   a. Add the part to the held list (§4.5), then
      `gatekeeper.clearQueue("hyperswarm", part)` — remove those operations
      from the server queue. A part that cannot be added is not cleared.
   b. Build a `queue` message (`{ type: "queue", data: part, ... }`) and relay
      it to every connected peer (`relays: []`). The next part waits until every
      peer has been written the part and has drained, or has been closed for
      not reading (§4.4).
   If a part cannot be cleared the tick stops there: that part and the ones
   after it stay queued for the next tick.
   c. Merge what is held (§4.5). On a tick that sent nothing, held operations
      are merged again at most once a minute.
3. If the import queue is non-empty, re-schedule 60s later; otherwise
   schedule at `exportInterval`.

Skipping 3 when the import queue is idle prevents the export loop from
running faster than the importer can drain.

A part is bounded because both of its uses are: `clearQueue` is one request,
which a Gatekeeper refuses above its upload limit (10 MB by default), and a
`queue` message is one write. A queue cleared whole could outgrow a request,
after which no tick could clear it and the queue only grew (#1644).

### 4.2 `mergeBatch(batch)`

```
for chunk in chunks(batch, BATCH_SIZE):          # BATCH_SIZE = 100
    events = wrap_as_gatekeeper_events(chunk, registry="hyperswarm",
                                              ordinal=[producerTime, i])
    gatekeeper.importBatch(events)                # queued in gatekeeper
gatekeeper.processEvents()                        # drain the queue
```

`mergeBatch` is called after every received `batch`/`queue` message. A chunk
whose import fails does not stop the others, and the failure is reported once
they have all been tried.

### 4.3 `shareDb(conn)`

Walks every DID in `gatekeeper.getDIDs()` in 1000-DID chunks, calls
`gatekeeper.exportBatch(chunk)`, extracts `event.operation` from each
result, and sends via `batch` messages (split to fit the 8 MB write
limit).

A connection queues everything written to it; `write` only returns false once
its buffer is past its high-water mark (16 KB), and the connection emits `drain`
when the buffer has been handed on. `shareDb` waits for `drain` after each such
write before it reads the next DIDs from the Gatekeeper, so at most about one
message is queued for the peer. Without the wait, the whole database is queued in
memory for each peer that sent `sync`, for as long as that peer takes to read it.

The export to a peer stops when its connection closes or fails, or does not drain
within 60 seconds. In the last case the mediator also destroys the connection,
since what was written to it stays queued while it is open. A peer that stops
reading therefore holds up the export queue, which runs one export at a time, for
at most a minute. The peer can connect again, and a new connection is synced from
the start.

The mediator's `shareDb` does no filtering of its own — it simply maps
`exports.map(event => event.operation)`. It relies on Gatekeeper's
`exportBatch` to exclude `local`-registry events. Implementations
SHOULD verify this assumption against the Gatekeeper spec rather than
relying on mediator-side filtering.

### 4.4 Concurrency

Four serial queues, each handling one task at a time:

| Queue | Task | Gate |
| --- | --- | --- |
| `syncQueue` | Send `sync` to a new connection | Waits for `importQueue` to drain (10s polling) before sending |
| `importQueue` | Call `mergeBatch` for inbound `batch` / `queue` | Gated on `gatekeeper.isReady()` |
| Outbound (`Reconciler`) | Answer `sync` (full export, `sync-done`, or the start of a listing), answer `want`, and send one page of a listing | Answering `sync` is gated on `gatekeeper.isReady()` |
| Inbound (`Reconciler`) | Compare a `digests` message with this node's heads and send `want` | (none) |

A listing does not hold the outbound queue: after each page is written and
drained, the next page is put back at the end of the queue, so a `want` that
arrived meanwhile is answered first. A `digests` message never waits behind an
outbound listing, so two peers listing to each other at once both make progress.
One read of heads from the Gatekeeper runs at a time, whether for a summary or a
page of a listing.

What waits on the outbound and inbound queues for one connection is bounded at
64 MB of messages. Past that, the connection is destroyed, as a write blocked past
the drain timeout is (§4.3), and what was queued for it is dropped. Nothing is
lost, since neither side keeps state between messages: the next connection
compares again. Memory therefore grows with the number of connected peers, up to
that bound each.

Relays (a `queue` received from one peer and forwarded to the others, the parts
of this node's own outbound queue, and `ping`) go through an outbox per
connection. While a connection takes what it is written, a relay is written at
once. Once it reports its buffer full, further relays wait in its outbox, in
order, and are written one at a time as it drains. A relay to one slow peer
therefore delays no other peer and does not hold up the processing of further
messages. What waits for one connection, together with the message written and
not yet drained, is bounded at 16 MB, sixteen gossiped parts (§4.1), which a peer
reading at 20 Mbit/s takes in under seven seconds. A relay that would take the
outbox past that, or a write that does not drain within the drain timeout
(§4.3), destroys the connection and drops what waited for it
(`mediator_relay_backlog_closes_total` counts the former). Nothing is lost: the
peer connects again and reconciles (§3.4), which finds the operations it missed.
Every relay goes to every peer but the one it came from, so the messages waiting
in different outboxes are mostly the same strings and are held once.

The stale check (§6.2) cannot catch such a peer, because it
counts from the last message the peer sent, and a peer that pings but never
reads keeps sending.

A task that fails (a Gatekeeper error while reading heads or exporting) also
closes its connection, since an exchange cannot resume without a new `sync`, and
the peers start a new exchange when they reconnect. Only the first `sync` on a
connection is answered; a repeated one is ignored.

Implementations MAY use any concurrency primitive; the contract is that
no two `mergeBatch` or `shareDb` calls overlap, and that `sync` messages
don't go out while the mediator is still draining its own inbox.

---

### 4.5 Held operations

A node gets its own `hyperswarm` receipt for an operation by importing what it
relays, as in `mergeBatch`. The operation has already been removed from the
Gatekeeper's queue by then, so the mediator keeps it in
`<ARCHON_HYPR_DATA_DIR>/self-merge.json` from before `clearQueue` until the
import has been processed, and merges what is left at startup and on later
ticks. An operation leaves the list when:

- its import is rejected; or
- `processEvents` answers without `busy`, and the DID's accepted history
  (`exportDIDs`) holds the operation with a `hyperswarm` receipt where its
  expected registry is `hyperswarm`, or with any receipt otherwise (every
  operation is queued for `hyperswarm`, and a chain operation keeps its chain
  receipt); or
- the accepted history no longer holds it. A node accepts an operation before
  it relays it, so it is missing only where a preferred sibling of it, or of an
  operation before it, displaced it.

The expected registry is a create's own registry, and for an update or delete
the registry of the state it follows: a migration is confirmed on the registry
it leaves.

Once, before anything else relies on receipts, the mediator imports every
accepted operation whose expected registry is `hyperswarm` and whose receipt is
not a `hyperswarm` one, through the same list, so that a receipt lost before the
list existed is restored. When every such operation has completed or is held, it
writes `recovered` to the same file; an interrupted pass runs again at the next
start.

## 5. HTTP API contract

The mediator exposes a tiny HTTP surface for health/metrics only —
there are no admin or client routes.

Binds to `${ARCHON_HYPR_METRICS_PORT}` (default `4232`).

| Method | Path | Body |
| --- | --- | --- |
| `GET` | `/health` | `{ "ok": true }` (always) |
| `GET` | `/ready` | `{ "ready": <all-deps-ready> }` — `true` iff Gatekeeper, Keymaster, and IPFS are healthy and own node info has been initialized |
| `GET` | `/version` | `{ "version": string, "commit": string }` |
| `GET` | `/metrics` | Prometheus exposition (see [§7](#7-prometheus-metrics-contract)) |

No CORS, no admin auth, no rate limiting. The port is intended to be
scraped by Prometheus on a private network only.

---

## 6. Lifecycle and configuration

### 6.1 Startup

1. Read config from env.
2. Connect to Gatekeeper (`waitUntilReady=true`, 5s poll).
3. Connect to Keymaster (`waitUntilReady=true`, 5s poll).
4. `ARCHON_NODE_ID` MUST be set; resolve it via Keymaster; if it doesn't
   resolve, exit.
5. Connect to IPFS (`waitUntilReady=true`, 5s poll) and
   `resetPeeringPeers()`.
6. Read own IPFS peer ID + addresses.
7. Start the metrics HTTP server.
8. Start the export loop (`exportLoop()`).
9. Publish `{ node: { name, ipfs: { id, addresses } } }` onto the node
   DID document via `keymaster.mergeData(nodeDID, ...)`.
10. Start the connection loop (`connectionLoop()`). The swarm itself is
    created lazily inside `connectionLoop → checkConnections →
    createSwarm()` on the first tick when there are no active
    connections — it is not a separate startup step.

### 6.2 Connection loop

Interval: 60 seconds.

1. If no active connections, call `createSwarm()`, which destroys the
   existing swarm (if any) and creates a new one. The first
   `connectionLoop` tick is what creates the initial swarm.
2. Prune `connectionInfo` entries that haven't produced data in > 3
   minutes.
3. Build a `ping` message listing all known peer DIDs and relay it to
   every connection.
4. Log the current set of IPFS peerings.

### 6.3 Shutdown

`graceful-goodbye` handler calls `swarm.destroy()`. No explicit
Gatekeeper / Keymaster cleanup — those are HTTP clients.

### 6.4 Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `ARCHON_NODE_ID` | unset, **required** | Name of this node's agent ID in the Keymaster wallet. |
| `ARCHON_NODE_NAME` | `anon` | Free-form label used in message `node` field. |
| `ARCHON_PROTOCOL` | set in code | Hyperswarm topic seed. Must match peers you want to talk to. Changes only when the wire format does. |
| `ARCHON_GATEKEEPER_URL` | `http://localhost:4224` | |
| `ARCHON_KEYMASTER_URL` | `http://localhost:4226` | |
| `ARCHON_IPFS_URL` | `http://localhost:5001/api/v0` | Kubo HTTP API. |
| `ARCHON_ADMIN_API_KEY` | empty | Used for both Gatekeeper and Keymaster admin calls. |
| `ARCHON_HYPR_EXPORT_INTERVAL` | `2` | Export loop interval, seconds. |
| `ARCHON_HYPR_MAX_PEERS` | `8` | The mediator opens no more connections once it holds this many peers. It still accepts them, up to 64 connections or this many, whichever is larger (§2.1). |
| `ARCHON_HYPR_METRICS_PORT` | `4232` | Metrics HTTP port. |
| `ARCHON_HYPR_DATA_DIR` | `data` | Directory of `self-merge.json` (§4.5). Compose mounts `data/hyperswarm` there; it must be writable by `ARCHON_UID`, or the mediator relays nothing. |
| `ARCHON_DEBUG` | `false` | Reserved; currently ignored. |
| `GIT_COMMIT` | `unknown` | Build commit (truncated to 7 chars). |

---

## 7. Prometheus metrics contract

### 7.1 Custom metrics

| Metric | Type | Labels |
| --- | --- | --- |
| `mediator_active_connections` | gauge | (none) |
| `mediator_import_queue_depth` | gauge | (none) |
| `mediator_import_queue_bytes` | gauge | (none) — length of the messages waiting to be imported |
| `mediator_export_queue_depth` | gauge | (none) — tasks waiting on the outbound queue |
| `mediator_inbound_queue_depth` | gauge | (none) — `digests` messages waiting to be compared |
| `mediator_sync_queue_depth` | gauge | (none) |
| `mediator_known_nodes` | gauge | (none) — DIDs with resolved `node.ipfs` info |
| `mediator_known_peers` | gauge | (none) — distinct IPFS peer IDs |
| `mediator_peer_candidates` | gauge | `state` (`pending`/`peered`/`retry`/`ignored`) — announced node DIDs by peering state |
| `mediator_messages_received_total` | counter | `type` (`batch`/`queue`/`sync`/`ping`/`digests`/`want`/`sync-done`, or `unknown`) |
| `mediator_messages_relayed_total` | counter | (none) |
| `mediator_operations_imported_total` | counter | (none) |
| `mediator_operations_exported_total` | counter | (none) |
| `mediator_connections_total` | counter | `event` (`established`/`closed`) |
| `mediator_duplicate_batches_total` | counter | (none) |
| `mediator_refused_batches_total` | counter | (none) — batches refused because the import queue was full |
| `mediator_refused_connections_total` | counter | (none) — connections closed beyond the most the mediator holds |
| `mediator_relay_backlog_closes_total` | counter | (none) — connections closed because what waited to be relayed to the peer passed 16 MB |
| `mediator_sync_total` | counter | `mode` (`full`/`reconciled`/`equal`) — how peers' `sync` was answered |
| `mediator_sync_dids_requested_total` | counter | (none) — DIDs asked for with `want` |
| `mediator_sync_dids_answered_total` | counter | (none) — DIDs peers asked for |
| `mediator_sync_operations_answered_total` | counter | (none) — operations sent in answer to `want` |
| `mediator_errors_total` | counter | `operation` (`sync`/`import`/`export`/`peer`/`parse`) |
| `mediator_import_batch_duration_seconds` | histogram | buckets: `[0.01, 0.05, 0.1, 0.5, 1, 2, 5, 10, 30, 60]` |
| `mediator_export_db_duration_seconds` | histogram | buckets: `[0.1, 0.5, 1, 2, 5, 10, 30, 60, 120]` |
| `service_version_info` | gauge | `version`, `commit` |

Gauges are refreshed on every `/metrics` scrape via `updateGauges()`.
Plus the standard Prometheus process and Node.js metrics, and
`nodejs_array_buffers_bytes` (gauge): `process.memoryUsage().arrayBuffers`, the
memory held by `Buffer`s and `ArrayBuffer`s, including what is queued on peer
connections.

### 7.2 No route labels

This service only has the health/version/metrics routes, all of which
have trivial paths. Implementations MAY but need not add an
`http_requests_total{method,route,status}` counter; the existing Grafana
dashboards don't depend on one.

---

## 8. Logging conventions

Plain stdout via `console.log`. Notable recurring lines:

- `new hyperswarm peer id: <shortId> (<nodeName>) joined topic: <shortTopic> using protocol: <protocol>`
- `received connection from: <shortPeer>`
- `--- N nodes connected, detected nodes: <names...>`
- `received <type> from: <shortPeer> (<nodeName>)`
- `* merging batch (N events) from: <shortPeer> (<nodeName>) *`
- `importBatch: <shortHash> merging N events...`
- `mergeBatch: {added, merged, rejected, pending}`
- `export loop waiting Ns for import queue to clear: N...`
- `export loop waiting Ns...`

New implementations SHOULD keep the shapes of these messages stable if
dashboards/log aggregators are parsing them.

---

## 9. Reference implementation and tests

- Source: [services/mediators/hyperswarm/](../../../../services/mediators/hyperswarm/)
- Image: `ghcr.io/archetech/hyperswarm-mediator`
- Grafana dashboard:
  [observability/grafana/provisioning/dashboards/hyperswarm-mediator.json](../../../../observability/grafana/provisioning/dashboards/hyperswarm-mediator.json)
- Tests in `tests/mediators/hyperswarm-*.test.ts`; the bucket vectors in
  `tests/mediators/hyperswarm-buckets-vectors.json`. Validation beyond them is
  end-to-end via the CLI test suite and real peers on the hyperswarm.

A conformant third implementation MUST:

- Exchange `batch` / `queue` / `sync` / `ping` / `digests` / `want` /
  `sync-done` messages byte-compatible with the reference above, and compute
  heads and buckets by §3.11.
- Join the same topic derived from the same `ARCHON_PROTOCOL`.
- Call Gatekeeper's `importBatch` / `processEvents` / `getQueue` /
  `clearQueue` / `exportBatch` endpoints (all documented in
  the [Gatekeeper spec](../../gatekeeper/README.md)).
- Call Keymaster's `resolveDID` and `mergeData` (Keymaster spec §7).
- Publish its own IPFS peer info on its node DID and honor inbound peer
  announcements.
