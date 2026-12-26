# Archon Drawbridge — Service Specification

Language-agnostic contract for **Drawbridge** — the public-facing API
gateway that fronts the [Gatekeeper](../gatekeeper/README.md), the
[Lightning mediator](../mediators/lightning/README.md), the
[Herald](../herald/README.md) name service, and the
[DIDComm relay](../didcomm/README.md). It enforces an
[L402](https://docs.lightning.engineering/the-lightning-network/l402)
("Lightning HTTP 402") paywall and a subscription-credential
alternative on every protected route, then proxies the request upstream.

The canonical implementation is
[services/drawbridge/server/](../../../services/drawbridge/server/).

> **Related specs.** Drawbridge is a thin proxy. The behaviour of every
> protected endpoint is the same as the corresponding Gatekeeper /
> Lightning-mediator / Herald endpoint — read those specs for the
> downstream contract. This document covers only what Drawbridge adds
> on top: the L402 challenge/response, subscription auth, per-operation
> pricing, rate limiting, and the route prefix layout.

---

## 1. Service responsibilities

The Drawbridge sits on the public network edge of an Archon node. It
has three jobs:

1. **Gate access.** Every read/write request to the gatekeeper and
   lightning-mediator is challenged with one of two mutually-exclusive
   auth schemes:
   - **L402** — clients pay a small Lightning invoice, receive a
     macaroon-bearer-token pair, and present it on subsequent calls.
   - **Subscription** — clients present a `X-Subscription-DID` header
     proving they hold a valid subscription credential issued by this
     deployment's owner; no payment per request.
2. **Proxy upstream.** Authenticated calls to gatekeeper-shaped routes
   (`/api/v1/did`, `/dids`, `/ipfs/*`, `/block/*`, `/search`, `/query`)
   are forwarded to the local Gatekeeper. Lightning routes are
   forwarded to the local Lightning mediator. Herald routes
   (`/.well-known/*`, `/names/*`) are forwarded to the local Herald. The
   DIDComm relay is fronted at `/didcomm` and `/didcomm/*` (not paywalled — DIDComm has
   its own signed-challenge auth).
3. **Public surface for the Lightning + name layers.** A few unprotected
   endpoints exist for clients that need to learn about the node before
   authenticating: `/ready`, `/version`, `/status`, `/capabilities`,
   `/didcomm-endpoint`, `/invoice/:did`, the Herald well-known endpoints.

### Optional services

DIDComm, Lightning, Herald name resolution, the explorer and the Cashu
mint are **optional** — a node may not deploy them. Each is "offered" iff
its downstream URL resolves to a non-empty value (see
[§8.2](#82-environment-variables)). Under the bundled Compose that follows
the service's profile in `COMPOSE_PROFILES`; outside Compose an operator
opts a service *out* by setting its URL **empty** (e.g. `ARCHON_DIDCOMM_URL=`).
When a service is off:

- `GET /api/v1/capabilities` reports it `false`, and
- its proxy mount (`/didcomm`, `/api/v1/lightning`, `/invoice/:did`,
  `/names`) returns **HTTP 501** `{ "error": "<service> is not enabled
  on this node" }` rather than proxying to an absent upstream.

Clients (e.g. keymaster) read the manifest once and fail fast with a
clear message instead of discovering absence via a transport error.

It carries no key material. The macaroon root secret
(`ARCHON_DRAWBRIDGE_MACAROON_SECRET`) is the only sensitive material on
disk; it MUST be ≥ 32 characters and is used only to sign + verify the
service's own macaroons (HMAC-SHA-256 internal to macaroons.js).

---

## 2. HTTP API contract

Binds to `${ARCHON_BIND_ADDRESS}:${ARCHON_DRAWBRIDGE_PORT}` (default
`0.0.0.0:4222`).

### 2.1 Public routes (no auth)

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/v1/ready` | Returns `<bool>` — proxies upstream Gatekeeper readiness. `false` on connect failure. |
| `GET` | `/api/v1/version` | `{ version, commit }` (commit is `GIT_COMMIT` sliced to 7 chars; the sentinel string `"unknown"` is returned when `GIT_COMMIT` is unset). |
| `GET` | `/api/v1/capabilities` | `{ didcomm, lightning, names, explorer, cashu, memeplex, memepool }` — which optional services this node offers (each `true` iff its downstream URL is configured). Reflects node *intent* (config), not live health. See [Optional services](#optional-services). |
| `GET` | `/api/v1/status` | `{ service: "drawbridge", upstream: GatekeeperStatus, uptime: <seconds>, memoryUsage: <node memUsage> }`. HTTP 502 if Gatekeeper is unreachable. |
| `GET` | `/api/v1/didcomm-endpoint` | `{ endpoint: <string\|null> }` — this node's public DIDComm relay endpoint for `publish-didcomm` auto-discovery: `<ARCHON_DRAWBRIDGE_PUBLIC_HOST>/didcomm`, else the Tor onion only when a SOCKS connection to its hidden service succeeds, else `null`. |
| `POST` | `/api/v1/l402/pay` | Final step of L402 flow. Body: `{ paymentHash }`. Marks the matching macaroon as paid + returns the bearer credential. See [§4.4](#44-payment-completion). |
| `GET` | `/invoice/:did` | Forwarded to lightning-mediator's `/invoice/:did`. Returns `{ paymentRequest, paymentHash, ... }`. Used by external zappers to pay any DID that has published a Lightning service. **501** if Lightning is disabled. |
| `*` | `/didcomm/**` | Forwarded to the local DIDComm relay (path prefix `/didcomm` stripped). Carries the relay's own routes (mailbox `messages/*`, signed-`challenge`, egress `deliver`). Not paywalled — DIDComm authenticates with its own signed challenge. **501** if DIDComm is disabled. `application/didcomm-encrypted+json` bodies are captured as text and forwarded verbatim. |
| `GET` | `/.well-known/*` | Forwarded to Herald (e.g. `lnurlp/<name>`, `webfinger`, `names`). |
| `GET\|POST\|PUT\|DELETE` | `/names/*` | Forwarded to Herald (`/api/*`). **501** if name resolution is disabled. |
| `GET` | `/explorer/**` | Forwarded to the node's own DID explorer. **501** if the explorer is disabled. Unlike the routes above, the `/explorer` prefix is **not** stripped: the explorer's bundle is built with `base=/explorer/` and the app is mounted there, so the prefix has to survive the hop or its asset URLs point somewhere the upstream no longer answers. |
| `GET` | `/memeplex/**` | Forwarded to the node's [Memeplex indexer](../memeplex-indexer/README.md) (path prefix `/memeplex` stripped). Only the indexer's `/api/v1` is reachable; any other path is 400, and any method but `GET` or `HEAD` is 405. **501** if the node runs no indexer. |
| `GET`, `POST`, `PUT`, `DELETE` | `/memepool/**` | Forwarded to the node's [Memepool service](../memepool/README.md) (path prefix `/memepool` stripped). Under `/memepool/api` only the service's `/api/v1` is reachable, by these methods; another path there is 400. Anything else under the mount is one of the service's pages or their files, and is only read: another method is 405 (a preflight is answered by the node's CORS handling, as on every mount). `/memepool` redirects to `/memepool/`. Cookies the service sets are set for `/memepool`, so a browser sends them to Memepool and to nothing else on the host. **501** if the node runs no Memepool. |
| `*` | `/1.0/identifiers/**` | Forwarded verbatim to the Gatekeeper's standards-conformant DID resolution / dereferencing surface (`/1.0/identifiers/:did`, `/:did/data`, `/:did/registration`; see [Gatekeeper spec §2.6](../gatekeeper/README.md)). **Not paywalled** — public DID resolution for interop with universal resolvers, which do not speak L402. Proxied unchanged (no prefix stripped), so the Gatekeeper's resolution triple, raw dereferenced resources, and status/error shapes pass through intact. |
| `GET` | `/metrics` | Prometheus exposition. Requires the admin key in `X-Archon-Admin-Key`; see [§9](#9-prometheus-metrics-contract). |

When using the bundled Tor onion, Drawbridge probes a SOCKS connection to
its published hidden service every 60 seconds. The
`drawbridge_public_onion_reachable` gauge is `1` when reachable, `0` when the
hostname file exists but the onion cannot be reached, and `-1` when no hostname
is published (or an explicit public host is configured). Changes between these
states are logged. A `0` means DIDComm and Lightning endpoints already present
in DID documents may be unreachable; restarting Tor with its existing keys
restores the same onion. Check that `tor` is in `COMPOSE_PROFILES` and the Tor
container is running. DIDComm endpoint discovery reuses a result for at most
30 seconds so public requests cannot trigger an unbounded number of Tor circuits.
The probe has a five-second timeout. Tor can keep reusing a circuit that no
longer works while the onion is still reachable, so a failed probe is repeated
once on a new circuit, with a 20-second timeout, before the onion counts as
unreachable. The periodic check keeps the metric current between discovery
requests. It does not alter
`/ready` or the config-only `/capabilities` response.

### 2.1.1 Rate limiting on the public routes

The proxy routes above are unauthenticated by design — a universal resolver
does not speak L402, a DIDComm sender must reach a stranger's mailbox, and a
name claim proves DID control rather than presenting a macaroon. The paid
path's limiter keys on the macaroon's DID and so cannot apply to any of them,
which leaves the upstream's own limits as the only bound. Herald has none.

Each surface therefore carries a bucket of its own, on the same middleware
`/didcomm` uses:

| Routes | Setting | Default | Budget |
| --- | --- | --- | --- |
| `/didcomm/**` | see [DIDComm spec §5.2.1](../didcomm/README.md#521-rate-limiting-at-the-edge) | | requests + bytes |
| `/.well-known/*`, `GET /names/*`, `/1.0/identifiers/**`, `/invoice/:did` | `ARCHON_DRAWBRIDGE_PUBLIC_READ_PER_SOURCE` | 120 | requests, per source |
| | `ARCHON_DRAWBRIDGE_PUBLIC_READ_GLOBAL` | 1200 | requests, whole bucket |
| `/explorer/**` | `ARCHON_DRAWBRIDGE_EXPLORER_READ_PER_SOURCE` | 600 | requests, per source |
| | `ARCHON_DRAWBRIDGE_EXPLORER_READ_GLOBAL` | 6000 | requests, whole bucket |
| `/memeplex/**` | `ARCHON_DRAWBRIDGE_MEMEPLEX_READ_PER_SOURCE` | 1200 | requests, per source |
| | `ARCHON_DRAWBRIDGE_MEMEPLEX_READ_GLOBAL` | 30000 | requests, whole bucket |
| `/memepool/api/**`, reads | `ARCHON_DRAWBRIDGE_MEMEPOOL_READ_PER_SOURCE` | 1200 | requests, per source |
| | `ARCHON_DRAWBRIDGE_MEMEPOOL_READ_GLOBAL` | 30000 | requests, whole bucket |
| `/memepool/**` page addresses, reads | `ARCHON_DRAWBRIDGE_MEMEPOOL_PAGE_PER_SOURCE` | 300 | requests, per source |
| | `ARCHON_DRAWBRIDGE_MEMEPOOL_PAGE_GLOBAL` | 30000 | requests, whole bucket |
| `/memepool/**`, writes | `ARCHON_DRAWBRIDGE_MEMEPOOL_WRITE_PER_SOURCE` | 30 | requests, per source |
| | `ARCHON_DRAWBRIDGE_MEMEPOOL_WRITE_GLOBAL` | 600 | requests, whole bucket |
| `POST /names/poppy/*` except `/names/poppy/api/*` | `ARCHON_DRAWBRIDGE_POPPY_AUTH_PER_SOURCE` | 120 | requests, per source |
| | `ARCHON_DRAWBRIDGE_POPPY_AUTH_GLOBAL` | 1200 | requests, whole bucket |
| other `POST\|PUT\|DELETE /names/*` | `ARCHON_DRAWBRIDGE_NAME_WRITE_PER_SOURCE` | 10 | requests, per source |
| | `ARCHON_DRAWBRIDGE_NAME_WRITE_GLOBAL` | 60 | requests, whole bucket |
| `/api/v1/lightning/**` without the admin key | `ARCHON_DRAWBRIDGE_LIGHTNING_PER_SOURCE` | 120 | requests, per source |
| | `ARCHON_DRAWBRIDGE_LIGHTNING_GLOBAL` | 1200 | requests, whole bucket |
| all of the above | `ARCHON_DRAWBRIDGE_PUBLIC_RATE_LIMIT_WINDOW` | 60s | window |

**Memepool's API, page addresses and files are limited apart.** A page that draws many cards spends the API's read budget (`/memepool/api/**`, matched without regard to case, as the service matches its routes). The page must still load when that budget is spent, so page addresses such as `/memepool/p/<did>` have a bucket of their own. The service reads the indexer for each of them to describe the publication in the page's head, so they are counted. The files it sends from disk are not counted: `/memepool/assets/**`, `/memepool/pdfjs/**` and files at the top level such as an icon. Each global bucket is a backstop sized for many readers at once, since it alone bounds requests whose source does not identify a client (Tor, an untrusted proxy).

**The explorer is separate because it is chatty.** One page load is dozens of
asset requests; sharing a budget with DID resolution would let a single visitor
exhaust it.

**Herald's writes are separate because they are expensive.** `PUT /names/api/name`
makes Herald issue a verifiable credential and takes a name out of a global
namespace that never refills. Control of a DID is free to obtain, so the write
budget is deliberately small — 10 claims a minute clears any human.

**Herald's Personal Agent Protocol sign-in has its own budget.** Token requests,
device polling every five seconds, sign-in pages and wallet responses are POSTs, but
not name writes; on the write budget, a device sign-in that follows the advertised
polling interval would be refused. Account writes through Poppy's API
(`/names/poppy/api/*`) stay on the write budget. The bucket is chosen from the path Herald
receives after dot-segment removal. Its 429 carries `Retry-After` and an empty JSON
body: Poppy defines no error code for a rate limit.

**Per-source keying applies only when the source identifies a client**, exactly
as on `/didcomm`: behind the bundled Tor container, or a reverse proxy that is
not trusted, every request arrives from one private address and only the global
bucket binds. See [Client address](#client-address-behind-a-reverse-proxy). See [DIDComm spec §5.2.1](../didcomm/README.md#521-rate-limiting-at-the-edge)
for why keying on it anyway would be worse than not keying at all.

A request refused by its per-source bucket is not charged to the global one:
it never reaches the upstream, and charging it anyway would let a single source
drain the shared budget while already being refused.

Exceeding a budget returns `429` with `Retry-After` and `{ error, resetAt }`.
If the limiter's own store is unreachable the check fails open — it protects
availability and must not become the outage it prevents.

### 2.2 L402 admin routes

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/v1/l402/status` | Returns service-level L402 status: `{ enabled, lightning, pricing: [<operationKey>, ...] }`. |
| `POST` | `/api/v1/l402/revoke` | Body: `{ macaroonId: <macaroonId> }`. Revokes the macaroon (subsequent verifications return invalid). |
| `GET` | `/api/v1/l402/payments/:did` | List of `PaymentRecord` recorded with this DID label: payments whose client sent it as `X-DID`. The header is not authenticated, so a record shows which DID the payer claimed, not who paid. |

All admin routes require the `X-Archon-Admin-Key` header. When the
server `ARCHON_ADMIN_API_KEY` is unconfigured (empty), admin routes
return HTTP 403 `{ "error": "Admin API key not configured" }`. When
configured, a missing or mismatched client header returns HTTP 401.
Constant-time comparison is used.

### 2.3 Authenticated proxy routes

When L402 is enabled, protected routes require a matching admin key, a valid
L402 bearer, a Cashu payment ([§4.5](#45-cashu-payment-nut-24)), or the
explicitly enabled subscription stub. Public read exceptions are listed in
[§3.2](#32-bypass-routes). On 402 challenge, the response is HTTP 402 with a
`WWW-Authenticate: L402 macaroon="<base64>", invoice="<bolt11>"` header, an
`X-Cashu` header when Cashu payment is offered, and a JSON body with the same
fields.

Each route is a 1:1 forward to the upstream Gatekeeper after auth
passes; the response shape is identical to the Gatekeeper's. See the
[Gatekeeper spec §2](../gatekeeper/README.md#2-http-api-contract) for
each route's contract.

| Method | Path |
| --- | --- |
| `GET` | `/api/v1/registries` |
| `POST` | `/api/v1/did` |
| `POST` | `/api/v1/did/generate` |
| `GET` | `/api/v1/did/:did` (forwards `versionTime`/`versionSequence`/`confirm`/`verify` query params) |
| `GET` | `/api/v1/did/:did/genesis` (immutable genesis DID document; no publisher authorization claim) |
| `POST` | `/api/v1/dids` |
| `POST` | `/api/v1/dids/export` |
| `GET` | `/api/v1/versions/:versionId` (refuses resolution query params with `invalidOptions`, as the Gatekeeper does) |
| `GET` | `/api/v1/controllers/:did/assets` (passes `after` and `limit` on for the Gatekeeper to check) |
| `POST/GET` | `/api/v1/ipfs/json[/:cid]` (every answer of the GET has `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox; default-src 'none'`) |
| `POST/GET` | `/api/v1/ipfs/text[/:cid]` (the GET sends `text/plain; charset=utf-8`, and the same two headers on every answer) |
| `POST/GET` | `/api/v1/ipfs/data[/:cid]` (the same two headers on every answer of the GET) |
| `POST/GET` | `/api/v1/ipfs/stream[/:cid]` (true streaming both directions; no body buffering). The GET passes `Range`, `If-Range`, `type` and `filename` to the Gatekeeper and passes back its status (`200`, `206` or `416`) and its `Accept-Ranges`, `Content-Range`, `Content-Length` and `Content-Disposition` unchanged. Drawbridge applies the Gatekeeper's type rule itself, whatever Gatekeeper it is in front of: it forwards `type` as the Gatekeeper's list maps it, sends the Gatekeeper's `Content-Type` only where it is on that list and `application/octet-stream` otherwise, and sends `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox; default-src 'none'` on every answer; `HEAD` is passed on as `HEAD`, and the Gatekeeper answers it with the whole file's headers. |
| `GET` | `/api/v1/block/:registry/latest` |
| `GET` | `/api/v1/block/:registry/:blockId` |
| `GET` | `/api/v1/search?q=` |
| `POST` | `/api/v1/query` |

Plus a wildcard mount of all Lightning routes, forwarded to the
Lightning mediator:

| Method | Path |
| --- | --- |
| `*` | `/api/v1/lightning/**` |

The path tail is appended onto the upstream URL untouched. See the
[Lightning mediator spec](../mediators/lightning/README.md).

### 2.4 Body limits

Global Express limits (`json`, `urlencoded`, `text`, `raw` for
`application/octet-stream`): **10 MB** each. A dedicated `text` parser
for `application/didcomm-encrypted+json` (also 10 MB) captures DIDComm
envelopes so they survive proxying to the relay byte-for-byte. The IPFS
stream POST (`/api/v1/ipfs/stream`) explicitly bypasses the raw parser
so the upstream Kubo client can stream the request body directly.

### 2.5 CORS

- Default routes: `cors()` with permissive defaults (any origin, no
  credentials). It exposes the 402 challenge headers `WWW-Authenticate`,
  `X-Cashu`, `X-L402-Price` and `X-L402-Operation`, so a browser client can
  read the payment requests from the headers and not only from the body.
- Herald-bound routes (`/.well-known/*`, `/names/*`): `cors({ origin:
  true, credentials: true })` — required for browser flows that depend
  on session cookies (Herald login, OAuth/OIDC).

### 2.6 Error envelope

All error responses are `application/json` `{ "error": "<message>" }`
unless a downstream proxy returned its own body verbatim. Standard
status codes:

- `401` — auth header malformed or admin key wrong
- `402` — L402 challenge (with `WWW-Authenticate` header)
- `403` — admin not configured / scope insufficient
- `429` — rate-limited
- `501` — the requested optional service (DIDComm / Lightning / names) is not enabled on this node
- `502` — upstream Gatekeeper / Lightning / Herald / DIDComm unreachable
- `503` — Lightning service unavailable (L402 invoice creation failed)
- `400` — an `X-Cashu` token that cannot pay the request or that the node refused
- `503` — Cashu payment could not be redeemed, or no payment method is available

### 2.7 Route-normalization for metrics

The `route` label is the request path with dynamic segments collapsed:

```
/did/<did>                 -> /did/:did
/invoice/<did>             -> /invoice/:did
/ipfs/json/<cid>           -> /ipfs/json/:cid
/ipfs/text/<cid>           -> /ipfs/text/:cid
/ipfs/data/<cid>           -> /ipfs/data/:cid
/ipfs/stream/<cid>         -> /ipfs/stream/:cid
/queue/<registry>          -> /queue/:registry
/block/<registry>/latest   -> /block/:registry/latest
/block/<registry>/<id>     -> /block/:registry/:blockId
/payments/<did>            -> /payments/:did
```

The label is the full path, with its mount: `/api/v1/did/:did`,
`/names/poppy/api/names/:name`.

A path is a caller's to choose, and a label is a series the node keeps for as
long as it runs, so a caller cannot make labels at will:

- **A request that matches a declared route** is labelled by that route's own
  pattern under its mount, whatever stands in its parameters. These are a fixed
  set, and nothing below takes from them.
- **A request that a proxy mount forwards** (`/names`, `/.well-known`,
  `/explorer`, `/didcomm`, `/cashu`, `/memeplex`, `/memepool`,
  `/1.0/identifiers`,
  `/api/v1/lightning`) is labelled by its path with the segments above
  collapsed. The paths under a mount cannot be listed, so a node keeps at most
  500 distinct labels of this kind, and a request whose label would be one more
  is recorded as `/:other`.
- **A request that no route or mount takes** is labelled `/:unrouted`, whatever
  its path. Its answer is a 404.

---

## 3. Authentication

Protected routes first accept a nonempty `X-Archon-Admin-Key` matching
Drawbridge’s `ARCHON_ADMIN_API_KEY`, using the same constant-time comparison
as its admin routes. This exemption grants no new administrative capability:
holders of this key already administer the paywall. Exempt requests create no
invoice and consume no paid quota. They increment
`drawbridge_l402_admin_bypasses_total`; public bypass routes do not.

Both Keymaster service runtimes can send an explicitly configured upstream
credential. To combine server-side DIDComm and L402 with the bundled Compose:

```dotenv
ARCHON_KEYMASTER_GATEKEEPER_URL=http://drawbridge:4222
ARCHON_KEYMASTER_GATEKEEPER_API_KEY=${ARCHON_ADMIN_API_KEY}
```

Compose maps the latter to `ARCHON_GATEKEEPER_API_KEY` inside Keymaster. Outside
Compose, set `ARCHON_GATEKEEPER_URL` and `ARCHON_GATEKEEPER_API_KEY` directly.
The upstream key defaults to empty; Keymaster never automatically forwards its
own admin key to a potentially remote upstream. Configure this credential only
for a trusted endpoint. Browser wallets do not receive the exemption automatically.

An empty server key never enables exemption. A missing or incorrect header
continues through the ordinary payment flow, including accepting a valid L402
bearer; it does not cause an admin-auth rejection on proxy routes.

For other requests, the L402 middleware looks for an `Authorization: L402 <macaroon>:<preimage>`
header. If valid, the request proceeds. Without one, an `X-Cashu` token pays
for the request when Cashu payment is offered ([§4.5](#45-cashu-payment-nut-24)).
Otherwise it issues a 402 challenge.

If `ARCHON_DRAWBRIDGE_L402_ENABLED=false`, the auth middleware chain
is empty and all proxy routes are open. This is intentional for
private / single-tenant deployments.

### 3.1 Subscription auth (insecure dev stub, off by default)

Setting `ARCHON_DRAWBRIDGE_SUBSCRIPTIONS_ENABLED=true` prepends a
subscription-auth middleware ahead of L402. **The current middleware is
a stub and performs no verification whatsoever**: any request carrying
an `X-Subscription-DID` header — any value, no credential resolution, no
signature, no expiry or revocation check — is marked
subscription-authenticated, and the L402 middleware then skips payment
verification for it. Enabling this flag therefore lets any caller bypass
the paywall with a single header. It exists only so the dual-auth flow
can be exercised before the subscription system is built.

Real credential verification is tracked in #121. Until that lands, leave
this flag `false` in any deployment that is not a throwaway dev instance.

### 3.2 Bypass routes

The L402 middleware (mounted on the `/api/v1` router) has a hard-coded
bypass list for paths that should never be paywalled. Paths are matched
against the request path with the `/api/v1` prefix stripped:

- Exact matches (any method): `/ready`, `/version`, `/status`, `/metrics`, `/capabilities`, `/didcomm-endpoint`
- Prefix matches (any method): anything under `/l402/`
- GET and HEAD prefix matches: anything under `/did/`, `/ipfs/` or `/block/`.
  Express answers a HEAD request from the GET route, so it is free as the GET
  is. Block reads are free because every create operation names a recent block,
  so pricing them would make creating a DID cost two payments; adding a
  block (`POST /block/:registry`) stays paid. A range read of
  `/ipfs/stream/:cid` is a read like any other, so it is free too.

(Auth is also applied per-route — only the protected proxy routes spread
the auth middleware into their handler chain — so the public routes
above carry no auth regardless; the bypass list is belt-and-suspenders.)

All other routes are handled outside this router and so are not subject
to the L402 middleware at all (e.g. `/invoice/:did`, `/didcomm/*`,
`/.well-known/*`, `/names/*`).

Implementations MUST honor this list — clients depend on at least
`/ready`, `/version`, and the GET DID, IPFS and block read paths being free.

---

## 4. L402 protocol

The L402 protocol is a Lightning-paid HTTP authentication scheme. The
Drawbridge implements a slight variant compatible with
[macaroons.js](https://github.com/nitram509/macaroons.js):

### 4.1 Challenge

When auth fails on a protected route, Drawbridge:

1. Determines the operation key (e.g. `resolveDID`, `getDIDs`) by
   matching the route's full path, `/api/v1/...`, to the pricing config
   (see [§5](#5-pricing)).
2. Looks up the price (in sats) for that operation, falling back to
   `ARCHON_DRAWBRIDGE_DEFAULT_PRICE_SATS` (default 10).
3. Asks the Lightning mediator's `POST /api/v1/l402/invoice` to create
   a CLN invoice for that amount. The mediator gets 10 seconds; past that,
   Lightning counts as unavailable, and a challenge can offer Cashu alone
   ([§4.5](#45-cashu-payment-nut-24)).
4. Generates a fresh macaroon ID (16 random bytes hex) and builds a
   macaroon with these caveats:
   - `scope =` the operation key for a priced operation, with one use. A
     default-priced pass covers the default scopes (`resolveDID`,
     `getDIDs`, `listRegistries`, `searchDIDs`) and always the operation
     it was bought for, with no use limit until expiry.
   - `expiry = <now + ARCHON_DRAWBRIDGE_INVOICE_EXPIRY seconds>` (default 3600)
   - `payment_hash = <invoice payment hash>`
5. Persists the pending macaroon record via `POST /api/v1/l402/pending`
   on the Lightning mediator (the mediator owns the key-value store
   for invoice → macaroon lookup).
6. Returns:
   - HTTP 402
   - `WWW-Authenticate: L402 macaroon="<base64>", invoice="<bolt11>"`
   - JSON body `{ macaroon, invoice }` for clients that don't parse
     the header.

### 4.2 Macaroon format

Macaroons are built with [macaroons.js](https://github.com/nitram509/macaroons.js)
and serialized with the library's default (binary, base64-wrapped).
Caveats are encoded as plain text strings of the form `<key> = <value>`:

```
scope = resolveDID
expiry = 1726700000
max_uses = 100
payment_hash = abc123...
```

Implementations SHOULD use a macaroons.js-compatible library
(macaroons.py, libmacaroons, macaroon-rs, etc.). A minimal
custom implementation MUST:

- Use HMAC-SHA-256 with `rootSecret = ARCHON_DRAWBRIDGE_MACAROON_SECRET`
  as the keyed-MAC primitive.
- Serialize per [the macaroons protocol v1](https://research.google/pubs/macaroons-cookies-with-contextual-caveats-for-decentralized-authorization-in-the-cloud/).
- Include the location string `http://localhost:<port>` (yes, even on
  remote servers — the location is informational, not a routing hint).

No caveat names a DID. A client may send an `X-DID` header with a challenge
or a payment, but nothing authenticates it: Drawbridge records it only as a
label on the macaroon and payment records (`did`, or `anonymous` when absent)
and counts whether it was sent in `drawbridge_l402_challenges_total`. It
grants nothing and restricts nothing. Macaroons issued by earlier versions
may carry a `did = <DID>` caveat; verification treats it as satisfied, with
or without the header, because any holder could read it from the macaroon
and send it back.

### 4.3 Token redemption

Clients pay the invoice, retrieve the preimage from their Lightning
wallet, and resubmit:

```
Authorization: L402 <base64-macaroon>:<hex-preimage>
```

Drawbridge's L402 middleware:

1. Splits on `:`.
2. Verifies `sha256(preimage) == payment_hash` from the macaroon
   caveats.
3. Verifies the macaroon signature against `rootSecret`.
4. Checks each caveat is satisfied:
   - `did`, found only in macaroons from earlier versions, is always
     satisfied.
   - `scope` matches the operation key for the requested route.
   - `expiry > now`.
   - `currentUses < maxUses`.
   - `payment_hash` matches the now-verified preimage.
5. Looks up the persisted macaroon record; rejects if revoked.
6. Counts the use before the request proceeds: the store compares
   `currentUses` with `maxUses` and increments it in one step, and
   rejects the request when no use is left. Concurrent requests with
   a single-use macaroon therefore admit exactly one. If the upstream
   answers with a status `>= 500`, the use is given back when the
   response finishes.

On any failure: HTTP 401 with a fresh 402 challenge.

### 4.4 Payment completion

`POST /api/v1/l402/pay` exists for a polling flow where the client wants
Drawbridge to confirm the payment server-side rather than presenting
the credential immediately:

1. Body: `{ paymentHash }`. (Any `preimage` in the body is IGNORED.)
2. Drawbridge fetches the pending macaroon record via the Lightning
   mediator (`GET /api/v1/l402/pending/:paymentHash`).
3. Fetches the preimage server-side from the Lightning mediator
   (`/api/v1/l402/check`) and verifies it matches the payment hash.
4. Persists the macaroon record (now no longer "pending").
5. Records the payment in the store.
6. Deletes the pending entry on the Lightning mediator.
7. Returns `{ macaroonId, macaroon, paymentHash, method, amountSat, preimage }`.

---

### 4.5 Cashu payment (NUT-24)

[NUT-24](https://github.com/cashubtc/nuts/blob/main/24.md) is a second way to
pay the same price (#1596). The 402 challenge carries `X-Cashu: creqA…`, a
NUT-18 payment request for one call:

- `a`: the price in sats;
- `u`: `sat`;
- `m`: the node mint's public URL, `<ARCHON_DRAWBRIDGE_PUBLIC_HOST>/cashu`.

The body lists `acceptedMethods` and repeats the request as `cashu`. The client
retries with `X-Cashu: cashuB…`. A Keymaster wallet that has the node mint makes
that token from the request:

```sh
keymaster cashu-decode-request "$request"    # the amount, and the mint it would be paid from
token=$(keymaster cashu-pay-request "$request" --max 10)
curl -H "X-Cashu: $token" …
```

`--max` refuses a request asking for more sats than the caller expects. Before
serving, Drawbridge:

1. counts the attempt against the caller's source address, not `X-DID`, which is
   unauthenticated and only labels the payment record;
2. checks the token without contacting the mint, and answers `400` if it is from
   another mint, of another unit, for less than the price, or carries spending
   conditions;
3. redeems it through the node's own Keymaster (`POST /cashu/receive`) into the
   identity `ARCHON_NODE_ID`, so the payment lands in the node's Cashu wallet and
   Drawbridge holds no funds. Drawbridge follows Keymaster's own
   classification, the HTTP status `KeymasterClient` carries on its errors.
   - A `400` means the token is at fault: malformed or not covering its fee,
     already spent, locked to another key, or refused by the mint, for example
     for duplicate inputs or an invalid signature. Drawbridge answers `400`.
   - The exception is a node identity missing the mint, which is a setup
     problem.
   - That exception and every other failure are the node's, so they get `503`
     and a logged warning. That includes a Keymaster or mint that cannot be
     reached, and a Keymaster server error;
4. requires what the node received to cover the price. The price is net of the
   mint's fees and of any proofs already spent, as NUT-18 defines a requested
   amount; a token that brings in less gets `400`, and what it brought in stays
   received;
5. records a payment with `method: "cashu"`, then serves the request.

`X-Cashu` is redacted from request logs: a token refused before redemption is
still spendable.

A Cashu payment covers only the request it comes with, and no macaroon is
issued. The token is redeemed before the request is served, so a request that
then fails is still paid.

Cashu is offered only while all of these hold:

- the node has a mint (the `cashu` profile) and an https
  `ARCHON_DRAWBRIDGE_PUBLIC_HOST`;
- `ARCHON_CASHU_MINT_BACKEND` is `cln`. A `fakewallet` mint marks every
  quote paid without receiving sats, so its tokens cost nothing to mint and
  cannot pay for a request. With any other value, or none, Drawbridge logs at
  startup that Cashu payment is off and offers Lightning only;
- Drawbridge is configured with `ARCHON_DRAWBRIDGE_KEYMASTER_URL`,
  `ARCHON_DRAWBRIDGE_KEYMASTER_ADMIN_KEY` and `ARCHON_NODE_ID`. The bundled
  Compose sets these for the node's own Keymaster;
- the identity `ARCHON_NODE_ID` on that Keymaster has added the node mint
  (`archon add-cashu <node ID>`).

Drawbridge checks the last at most once a minute, gives up on a lookup after 5
seconds so a stalled Keymaster cannot hold up a Lightning challenge, and logs a
warning while it fails. Lightning and Cashu are each offered when they can work. If invoice
creation fails while Cashu is ready, the challenge offers Cashu alone; with
neither available, the answer is `503`.

Metric: `drawbridge_cashu_payments_total`.

## 5. Pricing

Per-operation prices are loaded at startup. Only two individual
operations have dedicated environment-variable overrides:

- `ARCHON_DRAWBRIDGE_PRICE_CREATE_DID` — sats for `createDID`
  (accepts `>= 0`).
- `ARCHON_DRAWBRIDGE_PRICE_RESOLVE_DID` — sats for `resolveDID`
  (must be `> 0`).

For any other operation, set the JSON override
`ARCHON_DRAWBRIDGE_PRICING` (see [§8.2](#82-environment-variables)).
The full set of operation keys (used by the route-to-scope mapper):

| Key | Routes |
| --- | --- |
| `resolveDID` | `GET /did/:did`, `GET /versions/:versionId`, each page of `GET /controllers/:did/assets` |
| `createDID` | `POST /did` |
| `generateDID` | `POST /did/generate` |
| `getDIDs` | `POST /dids` |
| `exportDIDs` | `POST /dids/export` |
| `importDIDs` | `POST /dids/import` |
| `removeDIDs` | `POST /dids/remove` |
| `exportBatch` | `POST /batch/export` |
| `importBatch` | `POST /batch/import` |
| `importBatchByCids` | `POST /batch/import/cids` |
| `getQueue` | `GET /queue/:registry` |
| `clearQueue` | `POST /queue/:registry/clear` |
| `processEvents` | `POST /events/process` |
| `listRegistries` | `GET /registries` |
| `searchDIDs` | `GET /search` |
| `queryDIDs` | `POST /query` |
| `getBlock` | `GET /block/:registry/:blockId` and `/latest` |
| `addBlock` | `POST /block/:registry` |
| `addJSON` | `POST /ipfs/json` |
| `getJSON` | `GET /ipfs/json/:cid` |
| `addText` | `POST /ipfs/text` |
| `getText` | `GET /ipfs/text/:cid` |
| `addData` | `POST /ipfs/data` |
| `getData` | `GET /ipfs/data/:cid` |

The IPFS streaming routes (`/ipfs/stream`, `/ipfs/stream/:cid`) have no
explicit scope entry and so fall through to the default price.

Any operation without an explicit price uses
`ARCHON_DRAWBRIDGE_DEFAULT_PRICE_SATS`. `createDID` accepts a value of
`0` (free); `resolveDID` requires `> 0`. Other free operations must be
configured via the `ARCHON_DRAWBRIDGE_PRICING` JSON override or by
disabling L402 entirely.

---

## 6. Rate limiting

Sliding window stored in Redis. Request ledger key:
`drawbridge:ratelimit:<bucket>` (a sorted set of per-request members
scored by timestamp, TTL = `rateLimitWindow` seconds). Each
authenticated request adds an entry; if more than `rateLimitMax`
entries fall in the last `rateLimitWindow` seconds, the request is
rejected with HTTP
429 `{ "error": "Rate limit exceeded", "resetAt": <unix> }`.
The check and the entry are made in one Redis script, so a burst of
concurrent requests cannot pass the check before any of them is
counted. A 402 challenge is counted the same way when it is checked;
if no challenge can be issued (no payment method is available), its
entry is removed.

Defaults: 100 requests / 60 seconds. Configured via:

- `ARCHON_DRAWBRIDGE_RATE_LIMIT_MAX`
- `ARCHON_DRAWBRIDGE_RATE_LIMIT_WINDOW`

A request with a macaroon is limited per macaroon
(`drawbridge:ratelimit:macaroon:<id>`). Challenges and Cashu payments are
limited per client address (`drawbridge:ratelimit:ip:<address>`). `X-DID`
picks no bucket: it is an unauthenticated hint, and a caller could change it
on every request for a fresh budget.

### Client address behind a reverse proxy

The client address is Express's `req.ip`. By default it is the connection's
own address and `X-Forwarded-For` is ignored, so behind a reverse proxy every
client has the proxy's address and shares one bucket. Set
`ARCHON_DRAWBRIDGE_TRUST_PROXY` to the address or subnet the proxy connects
from (comma separated for several; Express's `trust proxy` list form, which
also accepts `loopback`, `linklocal` and `uniquelocal`). Drawbridge then takes
the client from `X-Forwarded-For`, walking back from the connection through
the trusted hops, so an address a client puts in the header itself is not
used. The list holds addresses only: an entry such as `true`, which would
trust any `X-Forwarded-For`, stops Drawbridge at startup. The proxy must set the header from the connection
it received, as nginx's `proxy_add_x_forwarded_for` does. The bundled Tor
container sends no `X-Forwarded-For`, so listing it gains nothing.

---

## 7. Storage contract (Redis)

Namespace: `drawbridge:`. All values are JSON strings unless noted.

| Key | Type | TTL | Contents |
| --- | --- | --- | --- |
| `drawbridge:macaroon:<id>` | STRING | none | `MacaroonRecord` |
| `drawbridge:payment:<id>` | STRING | none | `PaymentRecord` |
| `drawbridge:payments:did:<did>` | SORTED SET | none | Payment IDs recorded with that DID label (the unauthenticated `X-DID`), scored by `createdAt` |
| `drawbridge:ratelimit:<bucket>` | SORTED SET | `windowSeconds` | Sliding-window members scored by request timestamp |

`MacaroonRecord`:

```jsonc
{
  "id":           "<hex>",
  "did":          "<X-DID label or anonymous>",
  "scope":        ["resolveDID", ...],
  "createdAt":    <unix ms>,
  "expiresAt":    <unix ms>,
  "maxUses":      <int>,
  "currentUses":  <int>,
  "paymentHash":  "<hex>",
  "revoked":      <bool>
}
```

`PaymentRecord` — same shape as in the
[Lightning mediator spec §5](../mediators/lightning/README.md#5-redis-key-schema).

A new implementation MUST use this schema if the Redis instance is
shared with the reference TypeScript service.

---

## 8. Lifecycle and configuration

### 8.1 Startup

1. Read env. **Validate `ARCHON_DRAWBRIDGE_MACAROON_SECRET` is ≥ 32
   chars** — exit 1 on failure.
2. Connect to Gatekeeper (`waitUntilReady=true`, retry-with-backoff).
   Exit on persistent failure.
3. Initialize the Redis store.
4. Load the pricing config from env.
5. Build the auth middleware chain (subscription + L402, or empty if
   L402 disabled).
6. Register routes and start the HTTP listener.

### 8.2 Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `ARCHON_DRAWBRIDGE_PORT` | `4222` | HTTP listen port. |
| `ARCHON_BIND_ADDRESS` | `0.0.0.0` | |
| `ARCHON_GATEKEEPER_URL` | `http://localhost:4224` | Upstream Gatekeeper. |
| `ARCHON_COMPOSE_PROFILES` | unset | The node's `COMPOSE_PROFILES`, passed by the bundled Compose. When present, an empty upstream URL below resolves to its container if the service's profile is listed, and stays off otherwise. |
| `ARCHON_HERALD_URL` | `http://localhost:4230` | Upstream Herald (for `/.well-known/*` and `/names/*`); container `http://herald:4230`, profile `herald`. Off: capability `names:false`, `/names` → 501. |
| `ARCHON_LIGHTNING_MEDIATOR_URL` | `http://localhost:4235` | Upstream for Lightning routes + L402 invoice/pending storage; container `http://lightning-mediator:4235`, profile `lightning`. Off: capability `lightning:false`, `/lightning` + `/invoice/:did` → 501. |
| `ARCHON_EXPLORER_URL` | `http://localhost:4000` | Upstream DID explorer proxied at `/explorer`; container `http://explorer:4000`, profile `explorer`. Off: capability `explorer:false`, `/explorer` → 501. |
| `ARCHON_DIDCOMM_URL` | `http://localhost:4236` | Upstream DIDComm relay proxied at `/didcomm`; container `http://didcomm:4236`, profile `didcomm`. Off: capability `didcomm:false`, `/didcomm` → 501. |
| `ARCHON_CASHU_MINT_URL` | empty | Upstream Cashu mint proxied at `/cashu`; container `http://cashu-mint:8085`, profile `cashu`. Off: capability `cashu:false`, `/cashu` → 501. |
| `ARCHON_DRAWBRIDGE_PUBLIC_HOST` | empty | Public base URL this node is reachable at (clearnet host or Tor onion). Used by `/didcomm-endpoint` to advertise `<host>/didcomm`. |
| `ARCHON_CASHU_MINT_BACKEND` | empty (Compose: `fakewallet`) | The node mint's backend. Cashu payment ([§4.5](#45-cashu-payment-nut-24)) is accepted only when it is `cln`. |
| `ARCHON_DRAWBRIDGE_KEYMASTER_URL` | empty | The node's Keymaster, which redeems Cashu payments ([§4.5](#45-cashu-payment-nut-24)). The bundled Compose fixes it to `http://keymaster:4226`. |
| `ARCHON_DRAWBRIDGE_KEYMASTER_ADMIN_KEY` | empty | Admin key for that Keymaster. Given explicitly, not taken from `ARCHON_ADMIN_API_KEY`; the bundled Compose passes the node's admin key. |
| `ARCHON_NODE_ID` | empty | The node identity whose Cashu wallet receives payments. |
| `ARCHON_DRAWBRIDGE_TOR_HOSTNAME_FILE` | `/data/tor/hostname` | When `PUBLIC_HOST` is empty, `/didcomm-endpoint` falls back to the Tor onion read from this shared hidden-service hostname file. |
| `ARCHON_DRAWBRIDGE_TOR_PROXY` | `tor:9050` | SOCKS5 proxy used to check that the published hidden service is reachable. Set to the Docker network address for bundled Tor. |
| `ARCHON_REDIS_URL` | `redis://localhost:6379` | Macaroon/payment/rate-limit store. |
| `ARCHON_ADMIN_API_KEY` | empty | Required for L402 admin routes. Empty → admin routes 403. Drawbridge refuses to start with the sample value `CHANGE_ME`. |
| `ARCHON_DRAWBRIDGE_L402_ENABLED` | `false` | When `false`, all proxy routes open. |
| `ARCHON_DRAWBRIDGE_SUBSCRIPTIONS_ENABLED` | `false` | **Insecure dev stub (#121).** When `true`, any request carrying an `X-Subscription-DID` header bypasses L402 payment verification with no credential check. See [§3.1](#31-subscription-auth-insecure-dev-stub-off-by-default). |
| `ARCHON_DRAWBRIDGE_MACAROON_SECRET` | empty (**required**) | HMAC root secret. ≥ 32 chars. |
| `ARCHON_DRAWBRIDGE_DEFAULT_PRICE_SATS` | `10` | Per-request price for unmapped operations. |
| `ARCHON_DRAWBRIDGE_INVOICE_EXPIRY` | `3600` | Macaroon expiry, seconds. |
| `ARCHON_DRAWBRIDGE_RATE_LIMIT_MAX` | `100` | |
| `ARCHON_DRAWBRIDGE_RATE_LIMIT_WINDOW` | `60` | Seconds. |
| `ARCHON_DRAWBRIDGE_PRICE_CREATE_DID` | unset | Sats price for `createDID` (accepts `>= 0`). |
| `ARCHON_DRAWBRIDGE_PRICE_RESOLVE_DID` | unset | Sats price for `resolveDID` (must be `> 0`). |
| `ARCHON_DRAWBRIDGE_PRICING` | unset | JSON pricing override; `{ "operations": { "<scope>": { "amountSat": <n>, "description": "..." } } }`. Merged on top of the per-operation env vars. |
| `GIT_COMMIT` | `unknown` | Build commit. |

> **How an upstream URL resolves** (`upstreams.ts`). A non-empty value is
> used as given, whether or not its profile runs. Otherwise, when
> `ARCHON_COMPOSE_PROFILES` is present (the bundled Compose always passes
> it), the URL is the service's container if its profile is listed and
> empty (off) if not. Without `ARCHON_COMPOSE_PROFILES`, an **unset** URL
> falls back to the localhost default and an **explicitly empty** one
> turns the service off. The result drives `/capabilities` and the 501
> gating. Profiles given with `docker compose --profile` instead of
> `COMPOSE_PROFILES` are not visible here; set the URL for those.

### 8.3 Shutdown

SIGTERM/SIGINT → close HTTP listener → disconnect Redis → exit 0.

---

## 9. Prometheus metrics contract

Exposed at `GET /metrics` on the public port. It requires `ARCHON_ADMIN_API_KEY`
in the `X-Archon-Admin-Key` header, checked as on the admin routes: a missing
or wrong key gets 401, and with no key configured the route answers 403. The
bundled Prometheus sends the key (see `observability/prometheus/prometheus.yml`);
any other scraper must send it too.

| Metric | Type | Labels |
| --- | --- | --- |
| `drawbridge_http_requests_total` | counter | `method`, `route`, `status` |
| `drawbridge_http_request_duration_seconds` | histogram (buckets: `0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 2, 5`) | `method`, `route` |
| `drawbridge_l402_admin_bypasses_total` | counter | none |
| `drawbridge_l402_challenges_total` | counter | `did_known` (`"true"`/`"false"`) |
| `drawbridge_l402_verifications_total` | counter | `result` (`"success"`/`"failure"`) |
| `drawbridge_version_info` | gauge | `version`, `commit` |

Plus the standard Prometheus process metrics. Route normalization rules
in [§2.7](#27-route-normalization-for-metrics).

---

## 10. Logging conventions

`pino` at `LOG_LEVEL` (default `info`); HTTP via `pino-http` in
production or `morgan('dev')` otherwise. Errors logged as structured
`{ err }` objects with the upstream URL when a proxy call fails.

The `pino-http` request log redacts headers that carry bearer secrets:
`authorization`, `dpop`, `cookie` and `x-archon-admin-key` on requests, and
`set-cookie` and `location` (which can carry authorization codes) on responses.

No log lines are contractual for downstream consumers.

---

## 11. Reference implementation and tests

- Source: [services/drawbridge/server/](../../../services/drawbridge/server/)
- Macaroon helpers: [src/macaroon.ts](../../../services/drawbridge/server/src/macaroon.ts)
- Auth middleware: [src/middleware/auth.ts](../../../services/drawbridge/server/src/middleware/auth.ts), [src/middleware/l402-auth.ts](../../../services/drawbridge/server/src/middleware/l402-auth.ts), [src/middleware/subscription-auth.ts](../../../services/drawbridge/server/src/middleware/subscription-auth.ts)
- Pricing: [src/pricing.ts](../../../services/drawbridge/server/src/pricing.ts)
- Rate limiter: [src/rate-limiter.ts](../../../services/drawbridge/server/src/rate-limiter.ts)
- Redis store: [src/store.ts](../../../services/drawbridge/server/src/store.ts)
- Image: `ghcr.io/archetech/drawbridge`
- Compose: [docker/compose/drawbridge.yml](../../../docker/compose/drawbridge.yml)

Unit and router tests live in `tests/drawbridge/`, including internal admin-key
exemption, payment fallback, and admin-route rejection. Additional validation:

- The CLI test suite (which exercises a Drawbridge in front of the
  Gatekeeper container during PR builds).
- Manual L402 round-trips against a signet/regtest CLN node.

A conformant third implementation MUST:

- Honor the route table in [§2](#2-http-api-contract) including the
  bypass list in [§3.2](#32-bypass-routes), the body limits, and the
  Herald-CORS exception.
- Serve `GET /api/v1/capabilities` and apply the optional-service
  off-switch + 501 gating ([§1 Optional services](#optional-services)):
  a service whose downstream URL is empty reports `false` and its proxy
  mount returns 501.
- Validate the macaroon secret length and exit on failure.
- Implement the L402 challenge wire format exactly: HTTP 402,
  `WWW-Authenticate: L402 macaroon="...", invoice="..."`, JSON body
  with the same fields.
- Use a macaroons-protocol-v1-compatible serializer for tokens.
- Verify `sha256(preimage) == payment_hash` constant-time.
- Use the Redis key schema in [§7](#7-storage-contract-redis) if
  sharing a Redis instance with the reference service.
- Forward each upstream call with the admin header injected when
  `ARCHON_ADMIN_API_KEY` is configured (so the upstream services accept
  the proxy request).
- Expose the metrics in [§9](#9-prometheus-metrics-contract).
