# Archon Lightning Mediator — Service Specification

Language-agnostic contract for the **Lightning mediator** — the service
that bridges Archon DIDs to the Lightning Network via LNbits and
Core Lightning (CLN). It backs the wallet-side Lightning features
(balance/invoice/pay/zap) and the L402 paywall invoices that Drawbridge
issues on inbound API calls.

The canonical implementation is
[services/mediators/lightning/](../../../../services/mediators/lightning/).

> **Related specs.** The Lightning mediator is the HTTP backend that the
> [Keymaster's](../../keymaster/README.md#12-nostr-and-lightning-passthrough)
> `/api/v1/lightning/*` routes forward to, and that Drawbridge uses for
> L402 invoice creation. It talks to [LNbits](https://lnbits.com/) for
> user-wallet operations and to CLN's REST plugin for L402. It resolves
> recipient DIDs through the [Gatekeeper](../../gatekeeper/README.md).

---

## 1. Service responsibilities

Thin HTTP wrapper over two external systems:

- **LNbits** — per-user Lightning wallets: create, get balance, create
  invoice, pay invoice, check payment, list payments. One wallet per
  Archon identity.
- **CLN** (via the `clnrest` plugin) — the node's own Lightning wallet,
  used for L402 paywall invoices that monetize Drawbridge API access.

Plus three pieces of state in Redis:

- **Published-Lightning directory** — mapping `DID → invoiceKey` so third
  parties can pay a DID at `/invoice/:did` without knowing the LNbits
  `invoiceKey` directly.
- **L402 pending-invoice store** — short-lived records of outstanding
  invoices issued to paywalled API calls, keyed by `paymentHash`.
- **L402 payment records** — long-lived receipts of served paywalls.

The service carries no key material and is not authoritative over any
balance — all actual Lightning state lives in LNbits and CLN.

---

## 2. HTTP API contract

The service binds to `${ARCHON_BIND_ADDRESS}:${ARCHON_LIGHTNING_MEDIATOR_PORT}`
(default `0.0.0.0:4235`). In Docker, compose publishes the port on
`${ARCHON_LIGHTNING_MEDIATOR_HOST_BIND:-127.0.0.1}`; Drawbridge reaches the
mediator at `http://lightning-mediator:4235` on the compose network. Routes live under `/api/v1` with three
unversioned routes (`/ready`, `/version`, `/metrics`) plus a single
public endpoint (`/invoice/:did`).

### 2.1 Routes

| Method | Path | Admin? | Notes |
| --- | --- | :---: | --- |
| `GET` | `/ready` | no | `{ ready, dependencies: { redis, clnConfigured, lnbitsConfigured } }`. HTTP 503 if `redis` is unreachable. |
| `GET` | `/version` | no | `{ version, commit }` (commit 7 chars). |
| `GET` | `/metrics` | no | Prometheus. |
| `GET` | `/api/v1/lightning/supported` | no | `{ supported: true, mediator: "lightning-mediator", clnConfigured, lnbitsConfigured }`. Used by clients to probe capabilities before committing to Lightning operations. Note the asymmetry: `clnConfigured` requires BOTH `clnRune` and `clnRestUrl` to be set, while `lnbitsConfigured` requires only the LNbits URL. |
| `POST` | `/api/v1/lightning/wallet` | yes | `{ name? }` → new LNbits wallet. Returns `LnbitsWallet = { walletId, adminKey, invoiceKey }`. |
| `POST` | `/api/v1/lightning/balance` | yes | `{ invoiceKey }` → `{ balance: <sats> }`. |
| `POST` | `/api/v1/lightning/invoice` | yes | `{ invoiceKey, amount, memo }` → `{ paymentRequest, paymentHash }` (LNbits path; the full `LightningInvoice` shape is only returned by `/l402/invoice` via CLN). |
| `POST` | `/api/v1/lightning/pay` | yes | `{ adminKey, bolt11 }` → `{ paymentHash }`. |
| `POST` | `/api/v1/lightning/payment` | yes | `{ invoiceKey, paymentHash }` → `LightningPaymentStatus & { paymentHash }`. |
| `POST` | `/api/v1/lightning/payments` | yes | `{ adminKey }` → `{ payments: LnbitsPayment[] }`. |
| `POST` | `/api/v1/lightning/publish` | yes, and a proof | `{ did, invoiceKey, proof }` — checks `proof` ([§2.1.1](#211-proof-of-control-of-the-did)), then stores the mapping via `store.savePublishedLightning(did, invoiceKey)`. Returns `{ ok: true, publicHost }`. Does NOT modify the DID document (the DID-document service entry is added client-side by Keymaster). Returns HTTP 503 if `publicHost` is unavailable, including when its persisted Tor hostname cannot be reached through the SOCKS proxy. |
| `DELETE` | `/api/v1/lightning/publish/:did` | yes, and a proof | Body `{ proof }`, or `{ deactivated: "<full DID>" }` for a deactivated DID. Checks it, then removes the mapping. |
| `POST` | `/api/v1/lightning/zap` | yes | `{ adminKey, did, amount, memo? }`. Resolves recipient (DID or LUD-16 address), requests an invoice, and pays it via LNbits. See [§4](#4-zap-flow). |
| `POST` | `/api/v1/lightning/recipient-invoice` | invoice key | `{ did, amount, memo? }` → `{ paymentRequest }`. Fetches an invoice from the DID's Lightning service as a zap does ([§4.2](#42-did-didcid)), and pays nothing. For internal clients such as Memepool; see below. |
| `POST` | `/api/v1/lightning/recipient` | invoice key | `{ did }` → `{ published }`: whether the DID has published Lightning on this node, so that `/invoice/:did` creates its invoices here and `/lightning/recipient-payment` can report their payments. 503 when LNbits is not configured. |
| `POST` | `/api/v1/lightning/recipient-payment` | invoice key | `{ did, paymentHash }` → `{ paid: true, preimage }` or `{ paid: false }`. Checks an invoice that `/invoice/:did` created, with the DID's own LNbits key. `paymentHash` is 64 hexadecimal characters. 404 when the DID has not published Lightning on this node, or its wallet holds no payment with that hash; 503 when LNbits is not configured; 502 when LNbits fails. `preimage` is given only when LNbits reports one. |
| `POST` | `/api/v1/l402/invoice` | yes | `{ amountSat, memo? }` — creates a CLN invoice for L402. Returns the full `LightningInvoice` shape `{ paymentRequest, paymentHash, amountSat, expiry, label }`. |
| `POST` | `/api/v1/l402/check` | yes | `{ paymentHash }` → CLN `listinvoices` response (paid / pending / expired). |
| `POST` | `/api/v1/l402/pending` | yes | Body: `PendingInvoiceData`. Persists the record for later redemption. Returns HTTP 201 `{ ok: true, paymentHash }`. |
| `GET` | `/api/v1/l402/pending/:paymentHash` | yes | Returns the stored `PendingInvoiceData` or HTTP 404. |
| `DELETE` | `/api/v1/l402/pending/:paymentHash` | yes | Removes the record. Returns `{ ok: true, paymentHash }`. |
| `GET` | `/invoice/:did` | no (public) | Query: `amount` (required sats), `memo` (optional), `description` (optional, at most 4 KB of UTF-8). With `description`, the invoice commits to it by its SHA-256 hash (the BOLT11 `h` field) and carries no memo; `memo` is then ignored. A repeated, empty or longer `description` is refused with 400. Herald passes LUD-06 metadata or a NIP-57 zap request here. Looks up the DID's `invoiceKey` via `/api/v1/lightning/publish` storage, asks LNbits to create an invoice, returns `{ paymentRequest, paymentHash, ... }`. Used by external zappers and the Archon HTTP zap flow. |

The mediator checks the fallback onion only while publishing a new Lightning
endpoint. When paying an invoice, it may read the hostname file to recognize
its own onion and route internally; that routing check does not probe Tor.
Drawbridge separately monitors the shared public ingress and checks it before
returning a DIDComm endpoint. Neither service waits on the other to check Tor.

All routes under `/api/v1/*` (except `/lightning/supported`,
`/lightning/recipient-invoice`, `/lightning/recipient` and
`/lightning/recipient-payment`) require the admin API key:

- Header: `X-Archon-Admin-Key`
- Wrong key: HTTP 401 `{ "error": "Invalid admin API key" }`
- Missing key: HTTP 401 `{ "error": "Admin API key required" }`
- `ARCHON_ADMIN_API_KEY` **MUST** be set for production — when empty,
  all admin calls 403 with `{ "error": "Admin API key not configured" }`
  (different from Gatekeeper/Keymaster behavior, where empty = open).

CORS: none by default. The Lightning mediator is typically reached only
from the Keymaster / Drawbridge on the same private network.

Body limit: `1mb` global (enforced via Express `json({ limit: '1mb' })`).

Constant-time admin-key comparison is used (`crypto.timingSafeEqual`).

`/lightning/recipient-invoice`, `/lightning/recipient` and
`/lightning/recipient-payment` take the invoice key, `ARCHON_LIGHTNING_INVOICE_API_KEY`,
in the header `X-Archon-Invoice-Key`, and never the admin key. Drawbridge passes
every public request under `/api/v1/lightning` on to the mediator with the admin
key added, and forwards no other key, so a route that took the admin key would be
public. With the invoice key empty, these routes refuse every request with 401.

#### 2.1.1 Proof of control of the DID

The admin key does not show who is asking: Drawbridge adds it to every public
request under `/api/v1/lightning`. Publishing stores the invoice key that the
DID's invoices are made with, so whoever publishes a DID receives its payments.
The publish and unpublish routes therefore also require a proof that the caller
controls the DID.

The proof is a Data Integrity proof made by the Keymaster
(`addProof(document, did, 'authentication')`), with the cryptosuite
`archon-ecdsa-secp256k1-jcs-2026` and the purpose `authentication`, over

```json
{ "service": "Lightning", "action": "publish", "did": "<full DID>", "invoiceKey": "<invoiceKey>" }
{ "service": "Lightning", "action": "unpublish", "did": "<full DID>" }
```

Only the proof is sent. The mediator rebuilds the document from the route and
the request, so a proof made for one action, DID or invoice key does not verify
for another. It accepts the proof when:

- its `verificationMethod` names a key of a DID whose full form or suffix is the
  request's `did` (the Keymaster publishes under the suffix);
- `created` is within 5 minutes of the mediator's clock, either way;
- the DID's confirmed document, resolved through the mediator's Gatekeeper, is
  not deactivated and lists that key under `authentication`, as a secp256k1 JWK;
- the signature verifies over the proof configuration and the rebuilt document,
  as for any proof of this cryptosuite.

A deactivated DID has no key to sign with, and nobody can publish for it, so
anyone may remove its entry. An unpublish with no proof and the body
`{ "deactivated": "<full DID>" }`, whose full form or suffix is the route's
`:did`, is accepted when the DID's confirmed document is deactivated; so is an
unpublish with a well-formed proof by such a DID. A publish for a deactivated DID
is refused. The Keymaster sends `deactivated` when its own resolution of the DID
is deactivated.

The mediator checks everything that does not need the DID's document (that a
proof is present, its shape, its DID, its date and the form of its signature)
before it asks the Gatekeeper, so such a request is refused at once. A missing
proof is refused with 401, as is a `deactivated` unpublish for a DID that is not
deactivated, and any other failure with 403, each with an `error` naming the
reason. A DID that the Gatekeeper does not find or that is invalid is a 403. A
Gatekeeper that cannot be reached or does not answer within 5 seconds is the
node's failure: the request gets 500 and the error is logged. The mediator does
not wait for the Gatekeeper to be ready. `tests/fixtures/lightning-publication-vectors.json`
holds signed examples that the mediator and both Keymaster ports are tested
against. Entries published before the mediator checked proofs stay as they are;
there is no way to check them now.

### 2.2 Error shape

Every 4xx / 5xx response: `application/json` `{ "error": "<message>" }`.
502 is used for upstream-LNbits/CLN errors; 400 for
`LightningPaymentError` (validation-class failures from LNbits). The
`/l402/*` routes do not pre-check CLN configuration at startup; a
missing rune surfaces at call time as a `LightningUnavailableError`
which the handler returns as HTTP 502 (not 503).

---

## 3. Dependencies and readiness

### 3.1 Readiness

`/ready` checks only **Redis** reachability (ping/pong). LNbits and CLN
are tested for "configured" (non-empty URL / rune) but not probed —
they're allowed to be up-and-down independently without cycling the
mediator's readiness.

HTTP status: `200` when Redis is up, `503` when not.

### 3.2 LNbits

- Base URL: `ARCHON_LIGHTNING_MEDIATOR_LNBITS_URL`
  (default `http://lnbits:5000`, matching the bundled compose service
  name).
- Required for everything under `/api/v1/lightning/*` and for
  `/invoice/:did`. Each admin-gated LNbits route returns HTTP 503
  `{ "error": "Lightning (LNBits) not configured" }` when the URL is
  empty.
- Wallet creation uses the LNbits admin API key implicit in the URL
  (LNbits' "Service Admin API Key" — *not* the per-user keys returned by
  `/lightning/wallet`).

### 3.3 CLN

- Base URL: `ARCHON_LIGHTNING_MEDIATOR_CLN_REST_URL`
  (default `https://cln:3001`).
- Rune: `ARCHON_LIGHTNING_MEDIATOR_CLN_RUNE` (issued by the CLN node
  operator; grants the `invoice` and `listinvoices` permissions).
- Required for all `/api/v1/l402/*` routes. There is no startup
  pre-check: `/l402/invoice` and `/l402/check` always call CLN, and a
  missing rune throws `LightningUnavailableError` which the handler
  returns as HTTP 502 (never 503).
- Accepts self-signed TLS (it's the local CLN node's REST plugin).

### 3.4 Redis

- URL: `ARCHON_LIGHTNING_MEDIATOR_REDIS_URL` or falls back to
  `ARCHON_REDIS_URL` or `redis://localhost:6379`.
- Only key family: `lightning-mediator:*` (see [§5](#5-redis-key-schema)).

---

## 4. Zap flow

`POST /api/v1/lightning/zap` is the sole non-trivial handler. It
accepts a recipient in one of two forms:

### 4.1 LUD-16 (`name@domain`)

Detected by `did.includes('@') && !did.startsWith('did:')`. Flow:

1. Parse `<name>@<domain>`, construct
   `https://<domain>/.well-known/lnurlp/<urlencode(name)>`.
2. Fetch the LNURL-pay endpoint JSON. Each hop must be public `https:`, at most
   5 redirects. Literal private addresses and DNS answers containing any private
   IPv4/IPv6 destination are rejected. DNS validation runs in the socket lookup,
   so the connection uses those validated answers without a second resolution;
   the original hostname remains the TLS and Host identity. Reject if
   `status === "ERROR"` or missing `callback`.
3. Validate the callback URL is `https:`. It comes from the remote response,
   so it is attacker-influenced; the same per-hop rule applies when fetching
   it.
4. Enforce `amountMsats = amount * 1000` against `minSendable` /
   `maxSendable` from the LNURL response.
5. Append `?amount=<msats>&comment=<memo>` to the callback if it has no
   existing query string, otherwise append `&amount=<msats>&comment=<memo>`
   (comment only if memo is non-empty) and fetch it.
6. The response's `pr` field is the BOLT11 invoice.

Each of the two requests is aborted after 30 seconds, redirects and body
included (`504`). At most 64 KB of the LNURL-pay answer is read, since its
`metadata` may carry an image, and at most 16 KB of the invoice answer
(`502` past either). An answer that is not a JSON object answers `502`.

### 4.2 DID (`did:cid:...`)

1. Resolve the DID through the Gatekeeper; look for a service entry
   where `service.type === "Lightning"`.
2. If none: HTTP 404 `{ "error": "Recipient DID has no Lightning service
   endpoint" }`.
3. Validate the endpoint URL:
   - `.onion` hosts MUST use `http:`.
   - Non-`.onion` MUST use `https:`.
4. Build `<serviceEndpoint>?amount=<sats>&memo=<memo>`.
5. If the mediator has a `publicHost` (see [§6.3](#63-public-host-resolution))
   and the endpoint's hostname matches, shortcut through the internal
   Drawbridge port (`http://drawbridge:<drawbridgePort>`) to avoid
   looping back through our own onion. Only the path
   `/invoice/<recipient's DID suffix>` is accepted there, and the internal
   address is built from that suffix; any other path answers `400`.
6. Fetch the invoice URL:
   - A `.onion` endpoint goes through the Tor SOCKS proxy at
     `ARCHON_LIGHTNING_MEDIATOR_TOR_PROXY`.
   - Any other endpoint must be at a public address: a private address
     literal answers `400`, and the request goes through
     `fetchPublicHttpsOnce`, which refuses a name that resolves to a private
     address when it connects.
   - Redirects are **not followed**: this hop may legitimately be
     onion-`http:` or the internal loopback shortcut, so there is no single
     scheme rule to re-apply, and an invoice endpoint has no reason to
     redirect. A 3xx answers `502`.
   - The request is aborted after 30 seconds (`504`), and at most 16 KB of
     the answer is read (`502` past that).
7. Extract `paymentRequest` from the response.

`POST /api/v1/lightning/recipient-invoice` runs the same steps and returns the
invoice instead of paying it.

### 4.3 Payment

Either path produces a BOLT11 string; the mediator hands it to
`lnbits.payInvoice(lnbitsUrl, adminKey, paymentRequest)` and returns
the LNbits response (`{ paymentHash }`).

---

## 5. Redis key schema

Namespace: `lightning-mediator:`. Value encoding varies by key (see
Type column).

| Key | Type | TTL | Contents |
| --- | --- | --- | --- |
| `lightning-mediator:published:<DID>` | STRING | none | `invoiceKey` for the DID |
| `lightning-mediator:pending:<paymentHash>` | HASH | ~ `expiresAt - now` (seconds) | `PendingInvoiceData` (stored via `hmset`) |
| `lightning-mediator:payment:<id>` | HASH | none | `LightningPaymentRecord` (stored via `hmset`) |
| `lightning-mediator:payments:did:<label>` | SORTED SET | none | Payment IDs recorded with that `did` label (written via `zadd`, read via `zrange`; used by `getPaymentsByDid`) |

`PendingInvoiceData`:

```jsonc
{
  "paymentHash": "<hex>",
  "macaroonId":  "<opaque id>",
  "serializedMacaroon": "<base64>",
  "did":         "<X-DID label or anonymous>",
  "scope":       ["<cap>", ...],
  "amountSat":   <int>,
  "expiresAt":   <unix seconds>,
  "createdAt":   <unix seconds>
}
```

`LightningPaymentRecord`:

```jsonc
{
  "id":            "<uuid>",
  "did":           "<X-DID label or anonymous>",
  "method":        "lightning",
  "paymentHash":   "<hex>",
  "amountSat":     <int>,
  "createdAt":     <unix seconds>,
  "macaroonId":    "<opaque id>",
  "scope":         ["<cap>", ...]
}
```

The `did` field of both records is the `X-DID` header Drawbridge received with the L402 challenge, or `anonymous`. Any caller can send any value there, so it labels a payment and does not show who paid.

`LnbitsPayment` (returned by `/api/v1/lightning/payments`):

```jsonc
{
  "paymentHash": "<hex>",
  "amount":      <int>,
  "fee":         <int>,
  "memo":        "<string>",
  "time":        <unix seconds>,
  "pending":     <bool>,
  "status":      "<string>",
  "expiry":      <unix seconds>   // optional
}
```

A new implementation MUST use this namespace and key structure if the
Redis instance is shared with the reference TypeScript service.

---

## 6. Lifecycle and configuration

### 6.1 Startup

1. Read config from env.
2. Construct the Redis store (lazy-connect).
3. Register routes and start the HTTP listener.
4. No blocking dependency probes — Gatekeeper, LNbits, and CLN are
   assumed reachable on demand.

### 6.2 Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `ARCHON_LIGHTNING_MEDIATOR_PORT` | `4235` | HTTP listen port. |
| `ARCHON_BIND_ADDRESS` | `0.0.0.0` | |
| `ARCHON_LIGHTNING_MEDIATOR_HOST_BIND` | `127.0.0.1` | Compose only: the host interface the port is published on. |
| `ARCHON_ADMIN_API_KEY` | empty | **Required**; empty → all admin routes 403. |
| `ARCHON_LIGHTNING_INVOICE_API_KEY` | empty | The key internal clients such as Memepool and Herald send to `/api/v1/lightning/recipient-invoice`, `/api/v1/lightning/recipient` and `/api/v1/lightning/recipient-payment`. Empty → those routes refuse every request. |
| `ARCHON_LIGHTNING_MEDIATOR_REDIS_URL` | `${ARCHON_REDIS_URL:-redis://localhost:6379}` | |
| `ARCHON_GATEKEEPER_URL` | `http://localhost:4224` | Used to resolve recipient DIDs in zaps. |
| `ARCHON_LIGHTNING_MEDIATOR_CLN_REST_URL` | `https://cln:3001` | |
| `ARCHON_LIGHTNING_MEDIATOR_CLN_RUNE` | empty | CLN authorization rune. |
| `ARCHON_LIGHTNING_MEDIATOR_LNBITS_URL` | `http://lnbits:5000` | |
| `ARCHON_LIGHTNING_MEDIATOR_PUBLIC_HOST` | empty | External URL the mediator advertises (overrides onion discovery). |
| `ARCHON_DRAWBRIDGE_PUBLIC_HOST` | empty | Preferred over `PUBLIC_HOST` if set. |
| `ARCHON_DRAWBRIDGE_PORT` | `4222` | Used for internal shortcut in zap. |
| `ARCHON_LIGHTNING_MEDIATOR_TOR_PROXY` | empty | SOCKS5 proxy for `.onion` lookups and for verifying the fallback public onion before a new Lightning publication. Expected form: `host:port`. Bundled compose sets `tor:9050`. |
| `GIT_COMMIT` | `unknown` | Build commit. |

### 6.3 Public host resolution

When a public host is needed, the mediator checks these sources in order:

1. `ARCHON_DRAWBRIDGE_PUBLIC_HOST` env var
2. `ARCHON_LIGHTNING_MEDIATOR_PUBLIC_HOST` env var
3. Contents of `/data/tor/hostname` (the Tor onion hostname volume)

Configured hosts from steps 1 and 2 are cached. The hostname file is reread
when needed so a restarted Tor service can publish a changed onion. A fallback
onion is probed through SOCKS before a new Lightning publication; local invoice
routing uses its hostname without probing Tor.

---

## 7. Prometheus metrics contract

| Metric | Type | Labels |
| --- | --- | --- |
| `lightning_mediator_http_requests_total` | counter | `method`, `route`, `status` |
| `lightning_mediator_version_info` | gauge | `version`, `commit` |

Plus the standard Prometheus process metrics (`process_*`). The
`route` label collapses dynamic segments — but only DID-shaped
segments are normalised (`normalizePath` matches the
`/lightning/publish/` regex against DID-shaped values); non-DID
dynamic segments (e.g. payment hashes) stay as-is in the label:

```
/lightning/publish/<DID>  -> /lightning/publish/:did
/invoice/<DID>             -> /invoice/:did
/l402/pending/<hash>       -> /l402/pending/<hash>   (NOT normalised)
```

Route labels do **not** include the `/api/v1` prefix (they come from
`req.path` under the already-mounted v1 router).

---

## 8. Logging conventions

`pino` at `LOG_LEVEL` (default `info`) + `morgan('dev')` for HTTP
requests. Errors logged as structured `{ err }` objects.

No fixed log lines expected from downstream consumers.

---

## 9. Reference implementation and tests

- Source: [services/mediators/lightning/](../../../../services/mediators/lightning/)
- LNbits client: [services/mediators/lightning/src/lnbits.ts](../../../../services/mediators/lightning/src/lnbits.ts)
- CLN client: [services/mediators/lightning/src/lightning.ts](../../../../services/mediators/lightning/src/lightning.ts)
- Redis store: [services/mediators/lightning/src/store.ts](../../../../services/mediators/lightning/src/store.ts)
- Image: `ghcr.io/archetech/lightning-mediator`

No dedicated conformance tests; validated end-to-end through the zap
flow in the CLI test suite and by Drawbridge integration tests.

A conformant third implementation MUST:

- Accept the same request shapes on the routes in [§2.1](#21-routes) and
  return the listed response envelopes.
- Use the Redis key schema in [§5](#5-redis-key-schema) if sharing a
  Redis namespace with the reference service.
- Enforce the LUD-16 / DID validation rules in [§4](#4-zap-flow)
  (https-only clearnet including across redirects, .onion-only http, etc.).
- Use constant-time admin-key comparison.
- Preserve the `/invoice/:did` public endpoint's shape so external
  zappers can pay published DIDs unchanged.
