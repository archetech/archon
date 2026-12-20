# Rust Gatekeeper

This service is a native Rust implementation of Gatekeeper.

The goal is strict:

- zero Node runtime dependency
- zero TypeScript runtime dependency
- same public container contract
- same public HTTP contract

Implemented natively:

- startup and config loading
- HTTP routing
- Prometheus `/metrics`
- `/api/v1/ready`
- `/api/v1/version`
- `/api/v1/status`
- `/api/v1/registries`
- `/api/v1/did/generate`
- `/api/v1/did`
- `/api/v1/did/:did`
- `/api/v1/dids`
- `/api/v1/dids/`
- `/api/v1/dids/export`
- `/api/v1/dids/import`
- `/api/v1/dids/remove`
- `/api/v1/batch/export`
- `/api/v1/batch/import`
- `/api/v1/batch/import/cids`
- `/api/v1/queue/:registry`
- `/api/v1/queue/:registry/clear`
- `/api/v1/events/process`
- `/api/v1/db/reset`
- `/api/v1/db/verify`
- `/api/v1/block/:registry`
- `/api/v1/block/:registry/latest`
- `/api/v1/block/:registry/:blockId`
- `/api/v1/dids/versions`
- `/api/v1/versions/:versionId`
- `/api/v1/events`
- `/api/v1/changes`
- `/api/v1/search`
- `/api/v1/query`
- `/api/v1/ipfs/json`
- `/api/v1/ipfs/text`
- `/api/v1/ipfs/data`
- `/api/v1/ipfs/stream`
- native create, update, delete, import, queue, block, and search behavior
- native signature and proof verification
- native JSON, SQLite, Redis, and Mongo-backed persistence
- fallback DID resolution when local resolution misses

Cutover validation completed on 2026-04-11:

- side-by-side parity fixtures pass against the TypeScript implementation, including asset, ephemeral, hyperswarm, IPFS, and fallback-resolution flows
- the default `docker-compose.yml` Gatekeeper service now builds from `docker/Dockerfile.gatekeeper-rust`
- the final image runs with zero Node or TypeScript runtime
- dependent services can start against the Rust Gatekeeper unchanged in compose validation

## Runtime

The service reads the same core Gatekeeper env vars:

- `ARCHON_GATEKEEPER_PORT`
- `ARCHON_BIND_ADDRESS`
- `ARCHON_GATEKEEPER_DB`
- `ARCHON_IPFS_URL`
- `ARCHON_GATEKEEPER_DID_PREFIX`
- `ARCHON_GATEKEEPER_REGISTRIES`
- `ARCHON_GATEKEEPER_JSON_LIMIT`
- `ARCHON_GATEKEEPER_UPLOAD_LIMIT`
- `ARCHON_GATEKEEPER_DOWNLOAD_LIMIT`
- `ARCHON_GATEKEEPER_GC_INTERVAL`
- `ARCHON_GATEKEEPER_STATUS_INTERVAL`
- `ARCHON_ADMIN_API_KEY`
- `ARCHON_GATEKEEPER_FALLBACK_URL`
- `ARCHON_GATEKEEPER_FALLBACK_TIMEOUT`
- `ARCHON_DATA_DIR`

It also reads `ARCHON_GATEKEEPER_IPFS_TIMEOUT` (milliseconds, default `120000`):
the most time a request to IPFS may take. For a read streamed to a caller
(`GET /ipfs/stream/:cid`), it is the most time IPFS may take to send its
response headers or each part of the body, and the read as a whole has no
deadline.

Backend-specific runtime knobs:

- `ARCHON_REDIS_URL` for `ARCHON_GATEKEEPER_DB=redis`
- `ARCHON_MONGODB_URL` for `ARCHON_GATEKEEPER_DB=mongodb`

## Docker

Use `docker/Dockerfile.gatekeeper-rust` to build the native Rust Gatekeeper image.
