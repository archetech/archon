# Memepool without a node (#2305)

## Problem

A Memepool site runs only as part of an Archon node. #2305 lists what ties it to one:

- The service reads and writes through the node's Gatekeeper (`ARCHON_GATEKEEPER_URL=http://gatekeeper:4224` in `docker/compose/memepool.yml`).
- The service reads the indexer over its internal connection, with `POST` reads that carry a feed's lists in the body. Drawbridge's `/memeplex` mount accepts only `GET` and `HEAD`.
- The pages read `/api/v1/...`, `/memeplex/...` and `/memepool/...` on their own origin, and their Content-Security-Policy allows only `'self'`.
- The session cookie and the metrics labels depend on Drawbridge's `/memepool` mount (`cookiePath`, `MEMEPOOL_ROUTES`).
- Zaps go to the node's Lightning mediator on its internal route.

## Goal

A third party can set up their own Memepool site easily, by running as few containers as possible, the Memepool service and its indexer, and using a public Archon node such as 4tress.org or archon.technology.

That is #2305's "done when": a Memepool site runs on a host with no Archon node and uses a remote node's public Drawbridge for its Gatekeeper and IPFS. The constraints in the issue are either met or documented as limits for operators.

Neither container needs Redis: the service keeps its wallet, sessions and registry choice in files under its data directory, and the indexer keeps its index in memory.

The public nodes, on 2026-12-28:

- **4tress.org** runs 0.17.0 with L402 off, and serves every route this plan needs.
- **archon.technology** runs 0.15.0 with L402 off. It answers 404 for `/changes` and `/dids/versions`, which the indexer needs, so it can back a Memepool site only once it runs a release that has them.

## Design

The pages talk only to the Memepool service. The service talks to an indexer and to a Drawbridge or Gatekeeper, and passes on what they answer. It does the node's work in neither case: it delegates.

- **On a node** nothing about the deployment changes. The service's Gatekeeper is the node's, its indexer is the node's, and Drawbridge's `/memepool` mount stays in front of it.
- **On a Memepool host** the service's `ARCHON_GATEKEEPER_URL` is the remote node's Drawbridge, and an indexer runs beside it with the same Drawbridge as its Gatekeeper. Nothing runs a Gatekeeper, IPFS node, Keymaster or Drawbridge.

The pages make the same requests in both cases, to the service's own origin.

How this meets each item:

- **Internal endpoints.** `GatekeeperClient` already talks to a Drawbridge, which serves the Gatekeeper's `/api/v1` routes through the same client. The service's calls go to the remote Drawbridge: resolution, `POST /did`, `POST /dids`, `/dids/versions`, `/query`, `/ipfs/*` and `/controllers/:did/assets`.
- **The indexer's `POST` reads.** These stay between the service and its own indexer, which is never exposed. `ARCHON_MEMEPLEX_BLOCKLISTS` is one setting that both the service and the indexer read, so what the pages are shown always follows the site's block lists. The remote node does not need to run an indexer.
- **The pages' origin.** The pages read only from the service, so their policy stays `'self'`. The service sets the session cookie for its own paths, which works at a site's root as well as under Drawbridge's mount.
- **Read limits.** No read the pages make reaches the remote node's `/memeplex`, the budget that #2302 exhausted. With L402 off, the remote Drawbridge puts no per-source limit on `/api/v1`, so the Memepool host making all requests as one source is not a problem.

**Decision for review:** #2305's "done when" names the remote Drawbridge for "indexer reads". This plan runs the indexer beside the service, reading the remote Gatekeeper through the remote Drawbridge. Reading the remote node's indexer would mean three changes:

- allowing `POST` through `/memeplex`;
- charging every user's feed read to one source's read budget;
- requiring a remote indexer whose block lists match the site's.

The issue lists each of these as a constraint.

## Step 1: every Memeplex read through the service

The pages already read through the service whenever they have a feed (`Api.through`, the service's reads with `feed=`). They read the indexer directly in the other cases (`apps/memepool/src/api.ts`):

- a visitor where the site names no feed (`reader = feed ? bases.memepool : bases.memeplex`, with the site's labellers);
- `/coauthors/:did`, `/feeds?author=` and `/collections?author=`, for everyone.

The service gains the same reads without `feed=`, which it sends to its indexer with the site's labellers and `DEFAULT_HIDE_LABELS`, and passes on the indexer's status and body unchanged, as it does for a read through a feed. It also passes on the three listing reads. The pages then send every Memeplex read to the service and drop `bases.memeplex`.

- The batched routes (`/revisions`, `/responses`) and the find views keep the sizes they have now.
- Drawbridge's `/memeplex` mount stays for other clients.
- New service routes go in `MEMEPOOL_ROUTES`, with their reads rate limited like the service's other reads.

## Step 2: the node's reads through the service

The pages read five things from the node (`bases.node`):

- `GET /api/v1/ipfs/stream/:cid`: downloads, recordings and PDFs, with byte ranges;
- `GET /api/v1/ipfs/text/:cid` and `/ipfs/data/:cid`: bodies, with `?limit=`;
- `GET /api/v1/versions/:versionId`: `v:` embeds and View DID;
- `GET /api/v1/did/:did`: an author's pending edit.

The service gains the same five routes under its own `/api/v1/node/`. Each one calls the matching `GatekeeperClient` method (`streamData`, `getText`, `getData`, `resolveVersionId`, `resolveDID`) and passes on the status, headers and body, as Drawbridge does through the same client:

- the `Range`, `If-Range`, `206`, `416`, `Content-Range` and `413` answers are the node's;
- the stored-bytes headers (`nosniff`, `sandbox`) are the node's, and `STORED_BYTES_HEADERS` is set on every answer, as Drawbridge sets it, so a node that omits them is covered;
- a stream is piped, not buffered;
- the service adds no limit, type list or size check of its own.

The pages' `bases.node` becomes the service's `/api/v1/node`.

## Step 3: a Compose file for a Memepool host

- The root `docker-compose.yml` always runs a Gatekeeper, so a Memepool host gets a top-level Compose file of its own, `docker/memepool-host/docker-compose.yml`. It holds `memeplex-indexer` and `memepool`.
- The services use the published images (`image:` with no `build:`), so a host needs only this file and an `.env`.
- One setting names the remote node: `ARCHON_REMOTE_DRAWBRIDGE_URL`, an `https` address. It becomes `ARCHON_GATEKEEPER_URL` for both services.
- The file sets `ARCHON_MEMEPLEX_INDEXER_URL=http://memeplex-indexer:4233` for the service. On a node the service finds the indexer through `COMPOSE_PROFILES`, which this file does not set.
- The Memepool settings (`ARCHON_MEMEPOOL_*`, `ARCHON_MEMEPLEX_BLOCKLISTS`) are the same as on a node. `ARCHON_MEMEPOOL_PUBLIC_URL` is the Memepool host's address.
- A `sample.env` beside the file lists what must be set.
- Data: `data/memepool` (the service's wallet, sessions and registry choice). The indexer keeps nothing.
- The Compose tests in `tests/ci` (host ports, unset variables, URL defaults) cover this file as well as the root one.

## Step 4: zaps

- Zaps need a Lightning mediator's internal `recipient-invoice` route and its invoice key. A remote node's Drawbridge does not expose that route, so a Memepool host offers no zaps.
- With no Lightning URL, the service already reports `lightning: false` and the pages offer no Zap. At start-up the service logs that zaps are off and why.

## Step 5: documentation

A section in `docs/services/memepool/README.md`, "Running Memepool without a node", covers the setup and the limits below, and the Compose file links to it. AGENTS.md's Memepool section changes where it says the pages call the indexer and the node on their own origin.

### Limits for operators

- **L402.** The remote Drawbridge must run with `ARCHON_DRAWBRIDGE_L402_ENABLED` off. With L402 on, the routes the service and the indexer need are paid: `POST /did`, `POST /dids`, `/dids/versions`, `/query`, `/changes`, `/versions/:versionId` and `/registries`. Neither service pays. The only way past the paywall is the remote node's admin key, and an operator should not hand that out.
- **Rate limits and TLS.** On a node, Drawbridge limits reads per address and terminates TLS. A Memepool host has no Drawbridge, so the operator puts the service behind a reverse proxy of their own for TLS and any limits, and sets `ARCHON_MEMEPOOL_TRUSTED_PROXIES` for it.
- **The service's wallet.** The service keeps its key in its own wallet, `data/memepool/wallet.json`, encrypted with `ARCHON_MEMEPOOL_WALLET_PASSPHRASE`, and creates it with its identity on first start. No Keymaster container is needed, and the key never leaves the Memepool host. Every user's grant names the service's DID, so the operator backs up the wallet and the passphrase: if either is lost, the site gets a new DID and every user has to grant it again.
- **Content.** What the service stores is added and pinned on the remote node: article bodies, images, files, feed documents and vaults. It is subject to the remote node's 10 MB upload limit and its download limit, and it stays on that node.
- **Writes.** Every write is an operation on the remote node's Gatekeeper and queues. A full queue answers 503, which the service passes on as it does on a node.
- **Indexer start.** The indexer rebuilds its index at each start, reading every Memeplex DID, their versions and their article bodies from the remote node over the network. The step 6 check measures this time.
- **Bandwidth.** The pages' reads of bodies, images, recordings and PDFs pass through the service on their way from the remote node.
- **Versions.** The remote node must serve every route the services use: `/changes`, `/dids/versions` and `/versions/:versionId`. A release of the same version or later does.
- **Block lists.** The site's block lists apply to what the site shows and publishes. The remote node's block lists, if any, do not.

## Step 6: end-to-end check

Run the step 3 Compose file on this machine against the local node's Drawbridge (a test node, with L402 off), then:

- sign in with a wallet and grant the service;
- publish a post, an article with an image, a paper with a PDF, and a reply with a recording;
- read them as a visitor and through a feed, and play the recording and open the PDF, which use byte ranges;
- move an object to the user's own key;
- check the session cookie and the page policy in a browser.

Run the same checks on the node's own Memepool after steps 1 and 2, which change how its pages read. Record how long the Memepool host's indexer took to become ready.

## Pull requests

1. Steps 1 and 2: the service's read routes and the pages reading only from the service, on a node as well.
2. Steps 3 to 5: the Compose file, the start-up log for zaps, and the documentation, with step 6 recorded in the PR.
