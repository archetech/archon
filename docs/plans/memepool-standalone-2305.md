# Memepool without a node (#2305)

## Problem

A Memepool site runs only as part of an Archon node. #2305 lists what ties it to one:

- The service reads and writes through the node's Gatekeeper (`ARCHON_GATEKEEPER_URL=http://gatekeeper:4224` in `docker/compose/memepool.yml`).
- The service reads the indexer over its internal connection, with `POST` reads that carry a feed's lists in the body. Drawbridge's `/memeplex` mount accepts only `GET` and `HEAD`.
- The pages read `/api/v1/ipfs/...`, `/api/v1/versions/...`, `/memeplex/...` and `/memepool/...` on their own origin, and their Content-Security-Policy allows only `'self'`.
- The session cookie and the metrics labels depend on Drawbridge's `/memepool` mount (`cookiePath`, `MEMEPOOL_ROUTES`).
- Zaps go to the node's Lightning mediator on its internal route.

## Goal

#2305's "done when": a Memepool site runs on a host with no Archon node and uses a remote node's public Drawbridge for its Gatekeeper and IPFS. The constraints in the issue are either met or documented as limits for operators.

## Design

Each item on that list depends on Drawbridge, not on the Gatekeeper, IPFS or Keymaster behind it. A Memepool host can run its own Drawbridge with a remote Drawbridge as its upstream:

- **Drawbridge** (with Redis) has the remote node's Drawbridge as `ARCHON_GATEKEEPER_URL`. It serves the pages, `/memepool` and `/memeplex` as it does on a node, and forwards `/api/v1` to the remote node.
- **The indexer** runs on the Memepool host. Its `ARCHON_GATEKEEPER_URL` is the remote Drawbridge.
- **The Memepool service** also uses the remote Drawbridge as its `ARCHON_GATEKEEPER_URL`. Its indexer is the local one.

Nothing runs a Gatekeeper, IPFS node, Keymaster or chain mediator. `GatekeeperClient` already talks to a Drawbridge, because Drawbridge serves the Gatekeeper's `/api/v1` routes through the same client.

How this meets each item:

- **Internal endpoints.** The service's Gatekeeper calls go to the remote Drawbridge: resolution, `POST /did`, `POST /dids`, `/dids/versions`, `/query`, `/ipfs/*` and `/controllers/:did/assets`.
- **The indexer's `POST` reads.** These stay internal, on the Memepool host. `ARCHON_MEMEPLEX_BLOCKLISTS` is one setting that both the service and the indexer read, so they cannot drift apart. The remote node does not need to run an indexer.
- **The pages' origin.** The pages are served by the local Drawbridge, so `/api/v1`, `/memeplex` and `/memepool` are still on the pages' own origin. The pages, their policy, `cookiePath` and `MEMEPOOL_ROUTES` do not change.
- **Read limits.** The pages' reads count against the local Drawbridge's limits, which the Memepool operator sets. With L402 off, the remote Drawbridge puts no per-source limit on `/api/v1`, so the Memepool host making all requests as one source is not a problem. The remote's `/memeplex` budget, which #2302 exhausted, is never used.

**Decision for review:** #2305's "done when" names the remote Drawbridge for "indexer reads". This plan runs the indexer on the Memepool host instead, reading the remote Gatekeeper through the remote Drawbridge. Reading the remote node's indexer would mean three changes:

- allowing `POST` through `/memeplex`;
- charging every user's feed read to one source's read budget;
- requiring a remote indexer whose block lists match the site's.

The issue lists each of these as a constraint.

## Step 1: the services against a Drawbridge

Tests that put Drawbridge's v1 router in front of a test Gatekeeper (`createGatekeeperApp`), then:

- **Memepool.** Run the service's start-up against it: wallet, identity, `publishSite`, block lists. Then publish, edit, withdraw and hand over through `MemeplexClient`. Create a feed vault, an image, a file asset and a paper file.
- **The indexer.** Run a rebuild, a changes poll and a body read with `?limit=` against it.
- **Answers.** Check that what each service sees is what the Gatekeeper answered:
  - 413 with `limit`;
  - the 503 for a full queue (`GatekeeperQueueFullError`);
  - `invalidOptions`;
  - `notFound` for a version;
  - a byte range on `/ipfs/stream`.

Fix whatever does not pass through. Every one of these goes through `GatekeeperClient`, so a failure is a Drawbridge route that drops or changes something. Fix that in Drawbridge, not in the services.

## Step 2: Drawbridge with a Drawbridge upstream

- Drawbridge starts and reports ready when its upstream is another Drawbridge and no Keymaster, IPFS, Tor, Herald, explorer, Lightning mediator or Cashu mint is configured. Any of these that is unset answers as it does on a node without it (501 or 404), and does not stop Drawbridge from starting.
- Drawbridge sends its upstream no credential of its own (AGENTS.md: no admin key forwarded to a configurable remote address).
- A test runs one Drawbridge behind another and checks the routes in step 1 through both.

## Step 3: a Compose file for a Memepool host

- The root `docker-compose.yml` always runs a Gatekeeper, so a Memepool host gets a top-level Compose file of its own, `docker/memepool-host/docker-compose.yml`. It holds `redis`, `drawbridge`, `memeplex-indexer` and `memepool`.
- The services use the published images (`image:` with no `build:`), so a host needs only this file and an `.env`.
- One setting names the remote node: `ARCHON_REMOTE_DRAWBRIDGE_URL`, an `https` address. It becomes `ARCHON_GATEKEEPER_URL` for all three services.
- The file sets `ARCHON_MEMEPLEX_INDEXER_URL=http://memeplex-indexer:4233` for both Drawbridge and the service, and `ARCHON_MEMEPOOL_URL=http://memepool:4237` for Drawbridge. These explicit addresses are what connect the mounts: without them, both services look for the containers through `COMPOSE_PROFILES`, which this file does not set.
- Drawbridge keeps its required secrets (`ARCHON_ADMIN_API_KEY`, `ARCHON_DRAWBRIDGE_MACAROON_SECRET`) and runs with L402 off.
- The Memepool settings (`ARCHON_MEMEPOOL_*`, `ARCHON_MEMEPLEX_BLOCKLISTS`) are the same as on a node. `ARCHON_MEMEPOOL_PUBLIC_URL` is the Memepool host's address.
- A `sample.env` beside the file lists what must be set.
- Data: `data/memepool` (the service's wallet, sessions and registry choice) and Redis. The indexer keeps nothing.
- The Compose tests in `tests/ci` (host ports, unset variables, URL defaults) cover this file as well as the root one.

## Step 4: zaps

- Zaps need a Lightning mediator's internal `recipient-invoice` route and its invoice key. A remote node's Drawbridge does not expose that route, so a Memepool host offers no zaps.
- With no Lightning URL, the service already reports `lightning: false` and the pages offer no Zap. At start-up the service logs that zaps are off and why.

## Step 5: documentation

A section in `docs/services/memepool/README.md`, "Running Memepool without a node", covers the setup and the limits below, and the Compose file links to it.

### Limits for operators

- **L402.** The remote Drawbridge must run with `ARCHON_DRAWBRIDGE_L402_ENABLED` off. With L402 on, the routes the service and the indexer need are paid: `POST /did`, `POST /dids`, `/dids/versions`, `/query`, `/changes`, `/versions/:versionId` and `/registries`. Neither service pays. The only way past the paywall is the remote node's admin key, and an operator should not hand that out.
- **Content.** What the service stores is added and pinned on the remote node: article bodies, images, files, feed documents and vaults. It is subject to the remote node's 10 MB upload limit and its download limit, and it stays on that node.
- **Writes.** Every write is an operation on the remote node's Gatekeeper and queues. A full queue answers 503, which the service passes on as it does on a node.
- **Indexer start.** The indexer rebuilds its index at each start, reading every Memeplex DID, their versions and their article bodies from the remote node over the network. The step 6 check measures this time.
- **Bandwidth.** The pages' IPFS reads (bodies, images, recordings, PDFs) pass through the Memepool host's Drawbridge on their way from the remote node.
- **Versions.** The remote node must serve every route the services use: `/changes`, `/dids/versions` and `/versions/:versionId`. A release of the same version or later does.
- **Block lists.** The site's block lists apply to what the site shows and publishes. The remote node's block lists, if any, do not.

## Step 6: end-to-end check

Run the step 3 Compose file on this machine against the local node's Drawbridge (a test node, with L402 off), then:

- sign in with a wallet and grant the service;
- publish a post, an article with an image, and a reply;
- read them as a visitor and through a feed;
- move an object to the user's own key;
- check the session cookie, the page policy and the rate limits in a browser.

Record how long the indexer took to become ready.

## Pull requests

1. Steps 1 and 2: Drawbridge fixes, if any, with the tests.
2. Steps 3 to 5: the Compose file, the start-up log for zaps, and the documentation, with step 6 recorded in the PR.
