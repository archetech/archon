# Rust Gatekeeper Compatibility Contract

This document freezes the current Gatekeeper compatibility target for the Rust
port in terms of the TypeScript service at
[services/gatekeeper/server/src/gatekeeper-api.ts](/home/david/archetech/archon/services/gatekeeper/server/src/gatekeeper-api.ts)
and
[services/gatekeeper/server/src/config.js](/home/david/archetech/archon/services/gatekeeper/server/src/config.js).

## Public routes

The TypeScript service exposes these public routes under `/api/v1`:

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/ready` | Returns a JSON boolean. |
| `GET` | `/version` | Returns `{ version, commit }`. |
| `GET` | `/status` | Returns `{ uptimeSeconds, dids, memoryUsage }`. |
| `POST` | `/did` | Create/update/delete entrypoint. Stores each accepted operation in IPFS under its CID, on every registry, and fails when IPFS refuses the write; a repeated create stores nothing. Answers 503 with `Error: Queue full: …` when the registry's queue is full, until its mediator takes the queue. |
| `POST` | `/did/generate` | Deterministic DID generation without persistence. |
| `GET` | `/did/:did` | Local resolution with optional fallback resolver. |
| `POST` | `/dids` | Alias of `/dids/` in Rust for compatibility. |
| `POST` | `/dids/` | DID listing and optional resolution/filtering. |
| `POST` | `/dids/remove` | Admin protected. |
| `POST` | `/dids/export` | Export one or more DID event chains. |
| `POST` | `/dids/versions` | Every version of one or more DIDs, each as resolution returns it for that `versionSequence`. |
| `GET` | `/versions/:versionId` | What `GET /did/:did?versionId=` returns for the DID the stored operation with that CID targets; `notFound` when there is none or it is not in the accepted history. |
| `POST` | `/dids/import` | Admin protected. |
| `POST` | `/batch/export` | Admin protected. |
| `POST` | `/batch/import` | Admin protected. |
| `POST` | `/batch/import/cids` | Admin protected. |
| `GET` | `/queue/:registry` | Admin protected. |
| `POST` | `/queue/:registry/clear` | Admin protected. |
| `GET` | `/registries` | Returns the active supported registries. |
| `GET` | `/db/reset` | Admin protected and forbidden in production. |
| `GET` | `/db/verify` | Admin protected. |
| `POST` | `/events/process` | Admin protected. Stores each operation it processes in IPFS under its CID, before authorization, unless the event's `opid` is already that CID or the candidate journal holds it; an IPFS error leaves the event queued (Rust defers it; TypeScript fails the request). |
| `POST` | `/ipfs/json` | Add JSON and return a CID string. |
| `GET` | `/ipfs/json/:cid` | Return JSON payload. Every answer has `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox; default-src 'none'`, as do those of the other reads of stored bytes below. |
| `POST` | `/ipfs/text` | Add text and return a CID string. |
| `GET` | `/ipfs/text/:cid` | Return plain text payload as `text/plain; charset=utf-8`. |
| `POST` | `/ipfs/data` | Add binary data and return a CID string. |
| `GET` | `/ipfs/data/:cid` | Return binary payload. |
| `POST` | `/ipfs/stream` | Add stream and return a CID string. |
| `GET` | `/ipfs/stream/:cid` | Return streamed content; `filename` is honored, and `type` is sent in lower case only where it is exactly one of the listed types, otherwise `application/octet-stream` (`SERVED_TYPES`, `tests/gatekeeper/stream-type-vectors.json`). A single byte range is served with `206` or refused with `416`; a malformed or multiple `Range` is ignored (`tests/gatekeeper/byte-range-vectors.json`). |
| `GET` | `/block/:registry/latest` | Latest known block for the registry. |
| `GET` | `/block/:registry/:blockId` | Block lookup by hash or height. |
| `POST` | `/block/:registry` | Admin protected. |
| `GET` | `/events` | Page through accepted events across DIDs, newest first. |
| `GET` | `/changes` | DIDs whose accepted histories changed after a sequence, oldest first. Sequences and the epoch are the node's own and are not compared across ports. |
| `GET` | `/search` | Full-text DID search. |
| `POST` | `/query` | Structured query with `where`. |

Additional top-level routes:

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/metrics` | Prometheus exposition endpoint. |
| `ANY` | `/api/*` | Unhandled API routes return `404` with `{ "message": "Endpoint not found" }`. |

## Admin auth contract

- Header name: `X-Archon-Admin-Key`
- Missing or invalid key response:
  - status: `401`
  - body: `{ "error": "Unauthorized — send a valid admin API key in the X-Archon-Admin-Key header" }`
- The key comparison must be constant-time.
- When `ARCHON_ADMIN_API_KEY` is unset, admin routes **fail closed**:
  - status: `403`
  - body: `{ "error": "Admin API key not configured" }`
- The service must refuse to start when `ARCHON_ADMIN_API_KEY` is unset,
  exiting non-zero with a message naming the variable. The 403 above is
  therefore reachable only when the router is built programmatically (in
  tests) without a key.

## Env/runtime contract

These values are part of the TypeScript Gatekeeper contract and the Rust service
must continue to honor them:

| Env var | TypeScript default | Contract |
| --- | --- | --- |
| `ARCHON_GATEKEEPER_PORT` | `4224` | HTTP listen port. |
| `ARCHON_BIND_ADDRESS` | `0.0.0.0` | HTTP bind address. |
| `ARCHON_GATEKEEPER_DB` | `redis` | Storage/backend selector. |
| `ARCHON_IPFS_URL` | `http://localhost:5001/api/v0` | Kubo API base URL. |
| `ARCHON_GATEKEEPER_DID_PREFIX` | `did:cid` | DID prefix used for local generation. |
| `ARCHON_GATEKEEPER_REGISTRIES` | unset | Optional comma-separated registry allowlist. |
| `ARCHON_GATEKEEPER_JSON_LIMIT` | `4mb` | JSON request-body size limit. |
| `ARCHON_GATEKEEPER_UPLOAD_LIMIT` | `10mb` | Binary/text upload body limit. |
| `ARCHON_GATEKEEPER_DOWNLOAD_LIMIT` | `10mb` | The most bytes read for a CID's text or data. |
| `ARCHON_GATEKEEPER_GC_INTERVAL` | `60` | DID verification/GC interval in minutes. |
| `ARCHON_GATEKEEPER_STATUS_INTERVAL` | `1` | Periodic DID status refresh interval in minutes. |
| `ARCHON_ADMIN_API_KEY` | empty string (**required**) | Admin API protection. Both services refuse to start without it. |
| `ARCHON_GATEKEEPER_FALLBACK_URL` | `https://dev.uniresolver.io` | Universal resolver fallback base URL. |
| `ARCHON_GATEKEEPER_FALLBACK_TIMEOUT` | `5000` | Fallback resolver timeout in milliseconds. |
| `GIT_COMMIT` | `unknown` | Commit label for `/version` and `service_version_info`. |

## Domain type freeze

The TypeScript source of truth is
[packages/gatekeeper/src/types.ts](/home/david/archetech/archon/packages/gatekeeper/src/types.ts).
The Rust service must preserve these JSON field names and optionality:

- `Operation`
- `Proof`
- `GatekeeperEvent`
- `DidCidDocument`
- `ResolveDIDOptions`
- `ImportBatchResult`
- `ImportEventsResult`
- `ProcessEventsResult`
- `VerifyDbResult`
- `CheckDIDsResult`
- `BlockInfo`

The Rust port now includes a storage trait equivalent in spirit to
`GatekeeperDb` so backend implementations can converge on the same contract
without reworking the HTTP layer.

For the JSON family of backends, the Rust port treats the native JSON store as
the canonical file-backed implementation and uses the same DID suffix keying
scheme as TypeScript storage: the final segment after the last `:` is the
persistent key.

## Docker/container contract

The Rust image is intended to be a drop-in replacement for the TypeScript
Gatekeeper container:

- same container port: `4224` by default
- same mounted data root expectation: `ARCHON_DATA_DIR`, defaulting to `data`
- same admin header contract
- same `/metrics`, `/api/v1/ready`, and `/api/v1/version` endpoints
- same `GIT_COMMIT` injection pattern

The Rust-only image intentionally contains no Node.js or TypeScript runtime.

## Metrics contract

The gatekeeper-specific Prometheus metrics that must remain stable are:

- `http_requests_total{method,route,status}`
- `http_request_duration_seconds{method,route,status}`
- `did_operations_total{operation,registry,status}`
- `events_queue_size{registry}`
- `gatekeeper_dids_total`
- `gatekeeper_dids_by_type{type}`
- `gatekeeper_dids_by_registry{registry}`
- `service_version_info{version,commit}`

The `route` label is the route a request matched, never the path it was sent
to, in both ports (Gatekeeper spec §13.1):

- a matched route is labelled by its pattern with its prefix, for example
  `/api/v1/did/:did`, `/api/v1/block/:registry/:blockId` and
  `/1.0/identifiers/:did/data`;
- every route under `/api/v1/dids/` is `/api/v1/dids/:prefix`, and
  `/api/v1/events/process` is `/api/v1/events/:registry`;
- a request that matched no route is `/:unrouted`.

## Memory usage compatibility

The TypeScript service returns Node/V8 memory statistics in `/status`.
The Rust port preserves the same response shape and reports:

- `rss`
  - native resident memory when `/proc/self/status` is available
- `heapTotal`
- `heapUsed`
- `external`
- `arrayBuffers`

The V8-specific fields remain zero-filled in Rust because there is no JS heap
to report; keeping the keys stable is the compatibility requirement.
