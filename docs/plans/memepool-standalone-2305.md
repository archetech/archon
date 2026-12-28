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
- **On a Memepool host** the service's `ARCHON_GATEKEEPER_URL` is the remote node's Drawbridge, and an indexer runs beside it with the same Drawbridge as its Gatekeeper. No Gatekeeper, IPFS node, Drawbridge or Keymaster service runs there: the service uses the Keymaster library in its own process, with its own wallet.

The pages make the same requests in both cases, to the service's own origin.

How this meets each item:

- **Internal endpoints.** `GatekeeperClient` already talks to a Drawbridge, which serves the Gatekeeper's `/api/v1` routes through the same client. The service, its embedded Keymaster and the indexer call these routes, all of which a Drawbridge serves:

- `GET /ready` (`connect`) and `GET /registries` (`listRegistries`, at start-up and for the registry choice);
- `POST /did` (`createDID`, `updateDID`, `deleteDID`), and `GET /block/:registry/latest` and `/block/:registry/:blockId` (`getBlock`), which Keymaster reads before it signs a create or an update;
- `GET /did/:did` (`resolveDID`), `GET /versions/:versionId` (`resolveVersionId`), `POST /dids/versions` (`resolveVersions`) and `GET /controllers/:did/assets` (`listControlledAssets`);
- `POST /dids` (`getDIDs`), `POST /query` (`queryDocs`), `GET /search` (`search`) and `GET /changes` (`listChanges`);
- `GET` and `POST /ipfs/text` and `/ipfs/data` (`getText`, `addText`, `getData`, `addData`), and `POST /ipfs/stream` (`addDataStream`).
- **The indexer's `POST` reads.** These stay between the service and its own indexer, which the pages reach only through the service's read-only mount (step 1). `ARCHON_MEMEPLEX_BLOCKLISTS` is one setting that both the service and the indexer read, so what the pages are shown always follows the site's block lists. The remote node does not need to run an indexer.
- **The pages' origin.** The pages read only from the service, so their policy stays `'self'`. The service sets the session cookie for its own paths, which works at a site's root as well as under Drawbridge's mount.
- **Read limits.** No read the pages make reaches the remote node's `/memeplex`, the budget that #2302 exhausted. With L402 off, the remote Drawbridge puts no per-source limit on `/api/v1`, so the Memepool host making all requests as one source is not a problem.

**Decision for review:** #2305's "done when" names the remote Drawbridge for "indexer reads". This plan runs the indexer beside the service, reading the remote Gatekeeper through the remote Drawbridge. Reading the remote node's indexer would mean three changes:

- allowing `POST` through `/memeplex`;
- charging every user's feed read to one source's read budget;
- requiring a remote indexer whose block lists match the site's.

The issue lists each of these as a constraint.

## Step 1: the service passes on the indexer's and the node's reads

The pages read from three bases (`apps/memepool/src/main.tsx`), and add `/api/v1` and the route themselves (`call` and the node methods in `apps/memepool/src/api.ts`):

- `memepool`, the service: its own routes, and every read through a feed;
- `memeplex`, the indexer: a visitor's reads where the site names no feed, and `/coauthors/:did`, `/feeds?author=` and `/collections?author=` for everyone;
- `node`, the node: `GET /api/v1/ipfs/stream/:cid` (downloads, recordings and PDFs, with byte ranges), `/ipfs/text/:cid` and `/ipfs/data/:cid` (bodies, with `?limit=`), `/versions/:versionId` (`v:` embeds and View DID) and `/did/:did` (an author's pending edit).

The service gains two read-only mounts that pass these on, next to its own `/api/v1`, so the paths the pages build stay as they are:

- **`/memeplex/api/v1/...`** passes `GET` and `HEAD` requests on to its indexer's `/api/v1`, as Drawbridge's `memeplex-proxy.ts` does, with the same request and response header allowlists as `/node` (with `Content-Type` passed as the indexer sends it): the mount's prefix is stripped, dot segments are resolved, what is left has to stay under `/api/v1`, and the indexer's status, headers and body come back unchanged. The indexer is the service's own, so it applies the site's block lists, and its `/metrics` stays unreachable. These paths do not collide with the service's own routes, such as `GET /api/v1/feeds` for a user's private feeds, because they are under `/memeplex`.
- **`/node/api/v1/...`** passes `GET` and `HEAD` requests on to the service's Gatekeeper (a node's Gatekeeper, or a remote Drawbridge) for the five routes above, and refuses every other path. It matches the route, takes the one parameter, and builds the upstream path with `segment` (AGENTS.md), so no other path can be reached. It forwards the query (`limit`, `type`, `filename`) and only the request headers on an allowlist: `Range`, `If-Range` and `Accept`. That keeps the site's session cookie and any `Authorization` header from reaching the remote node, and keeps out the browser's `Accept-Encoding` (AGENTS.md, Drawbridge proxies). The mount asks the upstream for `Accept-Encoding: identity`, as `GatekeeperClient.streamData` does, so that the body it pipes is the one `Content-Length` and `Content-Range` describe. If an answer comes back with a `Content-Encoding` anyway, the mount passes on neither `Content-Encoding` nor `Content-Length`, and the response frames itself. The node's status comes back with only the response headers on an allowlist (`Content-Type` as below, `Content-Length`, `Content-Range`, `Accept-Ranges`, `Content-Disposition`, `Cache-Control`, `ETag`, `Last-Modified`), so an upstream's `Set-Cookie` never reaches the site's origin. Its body is piped to the browser as it arrives, never buffered, so a recording's byte ranges reach the player as the node sends them. The existing `GatekeeperClient` methods decode or throw and return no status or headers (only `streamData` does), and Drawbridge's `proxyRequest` reads the whole body before sending it. So this mount is a streaming pass-through of its own, not a set of client calls or that helper. Tests check the header allowlist (a request with a cookie and an `Authorization` header reaches the upstream without either) and a byte range through it.

Serving stored bytes on the service's origin brings the origin rule with it (AGENTS.md, "a route that serves stored bytes"), whatever the upstream sends. Every answer of `/node`, errors included, has `STORED_BYTES_HEADERS`. Every `Content-Type` it sends goes through `servedType` (`SERVED_TYPES`): the type a stream request asks for, and the type the upstream answers with. That is what Drawbridge's own stream route does in front of a Gatekeeper that might not (`v1-router.ts`). The pages read the two resolution routes with `response.json()`, which does not depend on the type. This keeps the service's origin safe. It is not a limit of the service's own.

Both mounts are open to visitors, as the indexer and the node's reads are now. They are registered in `createMemepoolApp` before the catch-all for `/api` and the pages' routes, outside the service's `/api/v1` router and its sign-in check (the `open` list in `services/memepool/src/api.ts`), and a test checks that a visitor's read through each reaches the upstream.

On a node, Drawbridge's `/memepool` mount sits in front of both, and three things there change:

- `memepoolRequestKind` (`memepool-proxy.ts`) counts `/memeplex/api/...` and `/node/api/...` as `api`, so they draw on the service's read budget, not the page budget. `isMemepoolApiPath` stays as it is: the proxy forwards a path it accepts only under `/api/v1`, and these two mounts are forwarded as reads like the pages' other paths, `GET` and `HEAD` only.
- `proxyRequest` (`proxy.ts`) reads the whole upstream body before sending it, so the mount would buffer every recording and PDF. It changes to pipe the body as it arrives, which serves Drawbridge's other proxies as well.
- Both go in `MEMEPOOL_ROUTES` for their metrics labels. Drawbridge's own `/memeplex` mount stays for other clients.

## Step 2: the pages find their bases from where they are served

The published image builds the pages once, with the defaults `/memepool`, `/memeplex` and an empty node base. Those are Drawbridge's mounts, which a Memepool host does not have. The pages already find their root from the address of their own script (`setRoot` in `main.tsx`), and the service serves the pages and its API under the same root. So all three bases come from that root, which `setRoot` gives with a trailing slash. The bases are built from the root without it, because the pages add `/api/v1` to a base:

- `memepool`: the root without its trailing slash (`/memepool` on a node, the empty string at a site's root);
- `memeplex`: that followed by `/memeplex`;
- `node`: that followed by `/node`.

A test checks the addresses built under both roots, so that neither has a doubled or missing slash.

The `VITE_*` overrides stay for development. The same image then works on a node, behind Drawbridge's `/memepool` mount, and at the root of a Memepool host, with no build-time setting. The node's own Memepool changes too: its pages read the indexer and the node through the service instead of Drawbridge's `/memeplex` and `/api/v1`.

## Step 3: a Compose file for a Memepool host

- The root `docker-compose.yml` always runs a Gatekeeper, so a Memepool host gets a top-level Compose file of its own, `docker/memepool-host/docker-compose.yml`. It holds `memeplex-indexer` and `memepool`.
- The services use the published images (`image:` with no `build:`), so a host needs only this file and an `.env`.
- One setting names the remote node: `ARCHON_REMOTE_DRAWBRIDGE_URL`, an `https` address. It becomes `ARCHON_GATEKEEPER_URL` for both services.
- The file sets `ARCHON_MEMEPLEX_INDEXER_URL=http://memeplex-indexer:4233` for the service. On a node the service finds the indexer through `COMPOSE_PROFILES`, which this file does not set.
- The Memepool settings (`ARCHON_MEMEPOOL_*`, `ARCHON_MEMEPLEX_BLOCKLISTS`) are the same as on a node. `ARCHON_MEMEPOOL_PUBLIC_URL` is the Memepool host's address.
- A `sample.env` beside the file lists what must be set.
- Data: `data/memepool` (the service's wallet, sessions and registry choice). The indexer keeps nothing.
- The Compose tests in `tests/ci` (host ports, unset variables, URL defaults) read only `docker/compose`, so they are extended to read this file too.

## Step 4: zaps

- Zaps need a Lightning mediator's internal `recipient-invoice` route and its invoice key. A remote node's Drawbridge does not expose that route, so a Memepool host offers no zaps.
- With no Lightning URL, the service already reports `lightning: false` and the pages offer no Zap. At start-up the service logs that zaps are off and why.

## Step 5: documentation

A section in `docs/services/memepool/README.md`, "Running Memepool without a node", covers the setup and the limits below, and the Compose file links to it. AGENTS.md's Memepool section changes where it says the pages call the indexer and the node on their own origin.

### Limits for operators

- **L402.** The remote Drawbridge must run with `ARCHON_DRAWBRIDGE_L402_ENABLED` off. With L402 on, every `/api/v1` route is paid except a few status routes and `GET` reads under `/did/`, `/ipfs/` and `/block/` (`isProtectedRoute` in Drawbridge's `l402-auth.ts`). Of the routes listed under "Internal endpoints", only `GET /ready` and the `GET` reads under `/did/`, `/ipfs/` and `/block/` are free, and the service and the indexer need all the others. Drawbridge takes payment by L402 (a Lightning invoice and macaroon) or by a Cashu token (NUT-24), but neither service can pay: `GatekeeperClient` implements neither. The only other way past the paywall is the remote node's admin key, which an operator should not hand out. Paying per request is out of scope for this plan.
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

1. Steps 1 and 2: the service's two read-only mounts, Drawbridge's request kinds and streaming proxy, and the pages finding their bases from their root, on a node as well.
2. Steps 3 to 5: the Compose file, the start-up log for zaps, and the documentation, with step 6 recorded in the PR.
