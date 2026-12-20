# 🔒 Archon Security Audit Report — August 2026

**Date:** August 8, 2026
**Scope:** Full repository — `archetech/archon`, branch `main` @ `daf2c2accee5640bd49fe64ca74b28cf6c8b1db2` (2026-08-05)
**Auditor:** Morningstar (automated + manual review)
**Supersedes:** February 2026 audit (branch `release-0.2`; retained in git history) — 569 commits since
**Distribution:** Public — filed in-repo, superseding the previous in-repo report. Unfixed findings below (H-01, H-02, H-03) describe default-configuration weaknesses that are already evident from the shipped `sample.env` and compose files; they are disclosed here so operators can harden their deployments. Report anything new privately per [`SECURITY.md`](SECURITY.md) rather than in a public issue.

---

## Status on `main` — December 17, 2026

The sections below describe the audited commit, `daf2c2ac`, and their file and line citations refer to that commit. This section records what has changed since, as verified against `main` @ `f7bb557a`. Code added since the audit was reviewed separately; see [Review of code added since the audit](#review-of-code-added-since-the-audit--december-17-2026).

| ID | Status on `main` | Changed by |
|----|------------------|------------|
| C-01 | ✅ Fixed | #866 |
| H-01 | ✅ Fixed: both Keymaster ports fail closed, refuse to start without a key, and compare it in constant time | #1048 |
| H-02 | ✅ Key disclosure fixed in both ports: `/login` answers 403 when no passphrase is configured, and both services refuse to start without one. Both ports compare the passphrase in constant time. ✅ No rate limit on `/login`, accepted: in the default Compose setup Keymaster's host port is bound to `127.0.0.1` (`ARCHON_KEYMASTER_HOST_BIND`), so it is not exposed on the host's network, and no public route forwards a request to its `/login` or `/metrics`: public services call it only through their own requests (Herald, behind Drawbridge's `/names`, to create challenges and verify responses; Drawbridge to redeem Cashu payments); it remains reachable from the host and from other containers on the Compose network. An operator who binds it to a public address takes on these risks | #1048, #2207 |
| H-03 | ✅ Accepted: CORS still allows every origin on these services, but every route that reads or changes private data now requires `X-Archon-Admin-Key` (H-01 fix), which a page on another origin does not have. None of them authenticates with cookies, so a browser sends no credentials of its own. The exception is Herald: Drawbridge serves `/names` and `/.well-known` with CORS that allows credentials for any origin, and Herald's session is a cookie. That cookie has no `Domain` attribute, so it goes only to the node's own host (on any port), and it is `SameSite=Lax`, so a fetch or other subresource request carries it only when the page making the request is on the same site as the node (the same registrable domain, any port or subdomain). Lax also sends it on a top-level navigation from another site, but such a navigation gives the other site no access to the response. A page on another site therefore cannot make a credentialed request whose answer it can read; this is accepted, since using it needs a page on the node's own registrable domain. See the finding | #868, #1048 |
| H-04 | ✅ Fixed: `sqlite3`, and the `node-gyp`/`tar` chain under it, are gone from the runtime tree (`node:sqlite`); `@hono/node-server` is now 2.x; `ip` is no longer a dependency, and the IPFS peering guard uses `isPrivateHostname` from `@didcid/common/net` | #963, #1674 |
| M-01 | ✅ Fixed in #2268 for Drawbridge's rate limits: no limiter keys on `X-DID` (paid requests are limited per macaroon, challenges and Cashu payments per address), and `ARCHON_DRAWBRIDGE_TRUST_PROXY` sets `trust proxy` to a list of proxy addresses. Fixed in #2274 for the `did` caveat: new macaroons carry none, one in an earlier macaroon is treated as satisfied, and `X-DID` is only a label on payment records | #2268, #2274 |
| M-02 | ✅ Fixed in #2267: the store compares and increments a macaroon's use count in one Redis script before the request is served, and a 402 challenge is recorded against the rate limit when it is checked | #2267 |
| M-03 | ✅ Fixed in #2275 where it mattered: the TypeScript Gatekeeper sent error text as `text/html`, and some errors repeat what the caller sent, so an address such as `/api/v1/block/<markup>/latest` ran script on the Gatekeeper's origin. It now sends error text as `text/plain` with `nosniff`, as the Rust port already did. The error text itself is accepted: it can include deployment details such as backend error messages, Compose hostnames, file paths and versions, which help a caller map the node but give no access, and it carries no key or passphrase. See the finding | #1111, #2275 |
| M-04 | ✅ Fixed: Herald does not start with SendGrid configured and no webhook secret, compares the secret in constant time, and Herald and Drawbridge log the webhook URL with the secret replaced. The secret stays a query parameter of the Inbound Parse URL configured at SendGrid | #2265 |
| M-05 | ⚠️ Partially fixed: `sample.env` ships `CHANGE_ME` placeholders for `ARCHON_ADMIN_API_KEY` and `ARCHON_PASSPHRASE`. Both Gatekeepers, both Keymasters, Drawbridge and Herald refuse to start with the placeholder admin key; both Keymasters only warn about the placeholder passphrase, because a wallet already encrypted with it is re-encrypted through a running Keymaster. The `bitcoin.conf` test-network credentials are unchanged | #1017, #1070, #2209 |
| M-06 | ✅ Fixed: both Keymasters encrypt with at least 100,000 PBKDF2 iterations; `PBKDF2_ITERATIONS` can lower the count only when `NODE_ENV=test` | #2269 |
| M-07 | ✅ Fixed: the consent page escapes `client.name` and every other value it shows, and draws its QR code on the server, so it loads no third-party script | #2208 |
| L-01 | ✅ Fixed: the background answers the passphrase, state and Nostr approval actions only for the extension's own pages, and refuses them from the content script | #2264 |
| L-02–L-03 | ✅ Accepted: the extension needs both. It answers NIP-07 requests and Archon links on whatever site the user opens, and its crypto libraries compile WebAssembly. See the findings | — |
| L-04 | ✅ Fixed in #2273: Drawbridge and both Gatekeeper ports require the admin key (`X-Archon-Admin-Key`) for `/metrics`, and the bundled Prometheus sends it. Keymaster's `/metrics` (TypeScript and Python) is served without the key, accepted: in the default Compose setup Keymaster's host port is bound to `127.0.0.1` (`ARCHON_KEYMASTER_HOST_BIND`), so it is not exposed on the host's network, and no public route forwards a request to its `/login` or `/metrics`: public services call it only through their own requests (Herald, behind Drawbridge's `/names`, to create challenges and verify responses; Drawbridge to redeem Cashu payments); it remains reachable from the host and from other containers on the Compose network. An operator who binds it to a public address takes on these risks | #2273 |
| L-05 | ✅ Fixed: `/invoice/:did` is rate-limited | #1046 |
| L-06 | ✅ Fixed for the admin key in both Keymaster ports. The TS `/login` passphrase comparison (H-02) is constant-time since #2207; Herald's webhook secret comparison (M-04) is constant-time since #2265 | #1048, #2207 |
| L-07 | ✅ Not a defect: the content script posts to its own page's window, which only that page receives, and the script does not survive a navigation to another document, so the answer cannot reach another origin. See the finding | — |
| L-08 | ⚠️ Corrected: `.npmrc` already set `minimum-release-age` and Dependabot already had a cooldown at the audited commit, and `@capacitor/core` was `^7.4.4`, not an alpha; all services have since moved to Express 5 (#1024). `@noble/ciphers` is still 0.x | #1024 |

Report anything new privately per [`SECURITY.md`](SECURITY.md).

---

## Review of code added since the audit — December 17, 2026

**Scope:** code added or substantially changed after the audited commit, reviewed at `main` @ `dc26d012`, with the fixes below verified at `f7bb557a`: the Memepool service and pages, the Memeplex indexer and verifier, grants and the Memeplex commands in both Keymaster ports and the wallets, the Cashu wallet in both ports with the node's mint and Drawbridge's Cashu proxy, the chain wallet services, chain mediators, the Lightning mediator and node-runner, and Drawbridge's newer routes, the public HTTPS transport, the Gatekeepers' newer endpoints, DIDComm, Herald's Poppy provider and the Hyperswarm mediator.
**Method:** manual review of each area against the attacks that apply to it, with each finding traced to the code and, where marked, reproduced. Severity is for a node running the shipped compose files.

### Findings

| ID | Severity | Finding | Status |
|----|----------|---------|--------|
| D-01 | 🟠 High | Drawbridge's public `/api/v1/lightning` proxy adds the node's admin key to every request, and the Lightning mediator's publish and unpublish routes did not check that the caller controls the DID. Anyone could replace or remove the invoice key published for any DID, so that DID's invoices, zaps included, paid another wallet. Reproduced. | ✅ Fixed in #2210: publish and unpublish carry an authentication proof by the DID's current key over the action, the DID and the invoice key, made within five minutes, which the mediator verifies; Drawbridge rate-limits the mount |
| D-02 | 🟠 High | `POST /api/v1/dids/versions` (both Gatekeepers, public through Drawbridge) took a list of DIDs of any length, repeats included, and resolved all of them under one global history lock. One request could stall every read and import for minutes and exhaust memory. Reproduced: a 144 KB request held the lock for 11.7 s and used 476 MB. | ✅ Fixed in #2211: at most 100 distinct DIDs per request, a repeated DID refused, the lock taken per DID |
| D-03 | 🟡 Medium | Drawbridge accepted Cashu (NUT-24) payment from the node's mint whatever its backend, and the default backend, `fakewallet`, marks every quote paid without receiving sats. With L402 and Cashu enabled on the defaults, priced routes cost nothing. | ✅ Fixed in #2212: Cashu payment is offered only for a `cln` mint, and the mint refuses to start under that setting if it was set up with another backend |
| D-04 | 🟡 Medium | The chain wallet services logged a failed Keymaster request as the whole axios error, whose request headers include the admin key; pino-http's own error serializer did the same for request logs. Reproduced. | ✅ Fixed in #2213: failures are rethrown without the request, and every wallet logger redacts the key |
| D-05 | 🟡 Medium | KaTeX caps only positive sizes, so author math with negative `\raisebox`, `\kern`, `\hspace` or `\rule` could paint over other posts and the page header in the Memepool pages. Reproduced in a browser. | ✅ Fixed in #2214: each formula's boxes clip their contents |
| D-06 | 🟡 Medium | A Hyperswarm peer can grow the mediator's import queue, its set of seen batches and its peer table without limit (each queued message up to about 8 MB), and the peers a node is told about become IPFS peering entries. | ✅ Fixed in #2248: the import queue holds at most 10,000 batches and 256 MB, and refuses the rest without marking them seen; the set of seen batches keeps the 50,000 most recent; the mediator holds at most 64 connections; at most 1,024 announced DIDs are tracked, 256 from one peer, and at most 100 IPFS nodes are written to the peering list |
| D-07 | 🟡 Medium | The Lightning mediator's Lightning Address path (`/lightning/zap` with an address) reads the remote LNURL answers with no size limit or deadline; the DID path has both. | ✅ Fixed in #2249: each read has a 30-second deadline covering redirects and the body, and reads at most 64 KB of the LNURL-pay answer and 16 KB of the invoice answer |
| D-08 | 🟡 Medium | Memepool service resource limits: assets that name the service as a grant's client are read on each signed-in request; a signed-in user with no grant can store unlimited feed and settings data; a feed's `includes` can turn one read into many indexer requests; a user with a grant has no publishing quota. | ✅ Fixed in #2250: a user's grants are read at most once every 10 seconds; a feed document and the settings item are limited to 1 MiB each and a user to 100 feeds; one read follows at most 32 included feeds; a user can create, change or withdraw at most 600 objects an hour |
| D-09 | 🟡 Medium | The Memeplex indexer serializes each member of a collection in full, and a collection may list one publication up to 2,000 times, so one public read can produce a response of tens of megabytes. Search and large timelines cost time proportional to the index. | ✅ Fixed in #2251: a read of a collection gives members' publications up to 8 MB of JSON and marks the rest `omitted`; a walk enters no further collection after 20,000 entries; search, tag and recent lists stop at 1,000 matches and say `capped` |
| D-10 | 🔵 Low | The TypeScript Gatekeeper's `/ipfs/stream/:cid` reads an unknown CID with no deadline once the size lookup fails. | ✅ Fixed in #2254: when the size cannot be found, the read is aborted if no bytes arrive within 10 seconds |
| D-11 | 🔵 Low | The node's Keymaster reaches its own mint through Drawbridge without the admin key, so it shares the public `/cashu` rate limit; a mint the user added is trusted for its fees and response sizes. | ✅ Fixed in #2255: both Keymaster ports send the node mint the configured upstream key and no other mint, read at most 1 MiB of a mint's answer, and refuse input fees above 1000 ppk and melt fee reserves above 5% or 10 sats, whichever is more |
| D-12 | 🔵 Low | The Lightning mediator's port is published on all interfaces, unlike the other mediators. | ✅ Fixed in #2256: compose publishes it on `ARCHON_LIGHTNING_MEDIATOR_HOST_BIND`, default `127.0.0.1` |
| D-13 | 🔵 Low | The Python Keymaster's schema reader checks `uniqueItems` before `items`, so a grant whose `actions` list holds thousands of entries takes tens of seconds to validate; a grant request with a very large integer `v` gives 500 instead of 400. | ✅ Fixed in #2257: uniqueItems is checked last and in linear time, and an integer too large for a double is refused as not a number |
| D-14 | 🔵 Low | In an anonymously encrypted (ECDH-ES) message that is signed, `from` is not compared with the signer, so the message can claim another sender while it reports `nonRepudiation`. Authenticated (ECDH-1PU) messages are compared with the envelope sender, and the wallets show that sender, not `from`. | ✅ Fixed in #2258: both Keymasters reject a signed message whose `from` is not the signer, or whose signer is not the authenticated sender. |
| D-15 | 🔵 Low | node-runner counts failed logins globally, so repeated failures delay the operator's own login. Its port is bound to localhost by default. | ✅ Fixed in #2259: failures are counted per client address, and one client's delay does not hold back another. |
| D-16 | 🔵 Low | Mint quote IDs appear in Drawbridge's request logs; a third-party wallet that does not use NUT-20 could have its paid quote claimed by someone who reads the logs. | ✅ Fixed in #2260: Drawbridge's request and error logs record the quote route as `/cashu/v1/mint/quote/<method>/:quote`, without the ID |
| D-17 | ℹ️ Hardening | The Memepool pages send no `Content-Security-Policy` or `frame-ancestors`; `/avatars` and `/images` do not send the `sandbox` policy that other routes serving stored bytes send. | ✅ Fixed in #2261: the pages are served with a Content-Security-Policy that allows only their own origin and `frame-ancestors 'none'`, and both image routes send the sandbox policy on every answer |

### Areas checked and found sound

- **Memepool service:** sign-in binds a challenge response to the browser that asked; session cookies are `HttpOnly` and `SameSite=Strict`; feed, settings, edit, move and continuation routes act only on the signed-in user's data and grants; uploads check their type and size; outbound requests use the public HTTPS transport; page heads escape what they include.
- **Memepool pages:** Markdown renders no raw HTML, follows only `https:` links, loads no remote image, and KaTeX runs with `trust` off; embedded files and PDFs are fetched only on request from the node's stream route, which sends `nosniff` and a sandbox policy.
- **Grants and attribution:** the requester is read from a request's first version; the wallet creates only what it showed; a grant goes to the request's controller; creations are bounded by the grant's position, registry, scope and expiry; handovers and continuations cannot take attribution from another client.
- **Cashu:** no path to theft, double counting or lost proofs was found: operations are journaled before requests, recovery covers lost responses, DLEQ proofs are checked, and a token or message cannot point Keymaster at an unknown mint.
- **Public surfaces:** the private-address guard and public HTTPS transport check every connection and redirect; Drawbridge's proxies keep requests under their mounts; stored bytes are served only with the listed types and sandbox headers; Poppy's client assertions, DPoP, PKCE and redirect checks hold; DIDComm accepts only ECDH-ES and ECDH-1PU and authenticates the sender.
- **Wallet services:** every route requires the admin key, compared in constant time, except `/wallet/version` on the Satoshi, Zcash, Ethereum and Solana wallets; no route returns key material; their ports are bound to localhost.

---

## Methodology & Tools (all outputs verified)

| Tool | Version | Coverage | Result |
|------|---------|----------|--------|
| gitleaks | 8.24.3 | Full git history (1,992 commits, 25.35 MB) | 13 findings — **all verified false positives** |
| npm audit | npm 11.8.0 | Root workspace lockfile | 30 vulns: 1 critical, 17 high, 5 moderate, 7 low |
| semgrep | latest (uv) | `p/owasp-top-ten` + `p/security-audit`, excl. node_modules/tests | 38 findings — triaged below |
| Manual review | — | Auth middleware, L402/macaroon, OAuth, extension messaging, cipher, docker | See findings |

---

## Executive Summary

Archon has grown substantially since the Feb 2026 audit: Drawbridge (L402 Lightning paywall gateway), Herald (DID-based OAuth/email service), DIDComm relay, vault/dmail/nostr/lightning Keymaster routers, plus Rust and Python service ports. **569 commits** landed since the prior audit baseline.

The most serious new finding was a **complete L402 paywall bypass** in Drawbridge: a stub subscription-auth middleware accepted any `X-Subscription-DID` header as authenticated, skipping all payment verification. **Fixed in PR #866 (merged 2026-08-08).**

The fail-open admin-auth pattern flagged in Feb was present in **all four** server implementations (TS Gatekeeper, TS Keymaster, Python Keymaster, Rust Gatekeeper): with `ARCHON_ADMIN_API_KEY` unset, every administrative endpoint — including wallet mnemonic export and DB reset — is unauthenticated. **PR #868 (merged 2026-08-08) closed both Gatekeeper ports**, which now refuse to start without a key and fail closed with a constant-time comparison; the two Keymaster ports remain, gated on a decision about their router-wide middleware mount. Reach differs by service: default compose publishes Gatekeeper on all interfaces (by design — it serves public DID resolution), while Keymaster is loopback-bound (though still reachable from the victim's own browser via H-03). Drawbridge and Herald were already fail-closed. A new variant appears in the Python Keymaster: `POST /api/v1/login` returns the admin API key to anyone when the wallet passphrase is unset. The TS Keymaster shares the source but not the exposure — its Keymaster constructor rejects an empty passphrase and the process dies, leaving only a startup window (H-02).

Positive: secrets hygiene is clean (zero real secrets in 1,992 commits), Drawbridge's macaroon/L402 crypto is well implemented (timing-safe, fail-closed, refuses to boot without a 32+ char secret), Herald enforces session secrets fail-closed with timing-safe admin comparison, the Feb NoSQL-injection finding is fixed (only `$in` supported now), and compose files now bind Mongo/Redis/Keymaster/signet-RPC to localhost with healthchecks.

| Severity | Count |
|----------|-------|
| 🔴 Critical | 1 (fixed — PR #866) |
| 🟠 High | 4 (H-01 fixed — #868, #1048; H-02 key disclosure fixed — #1048) |
| 🟡 Medium | 7 |
| 🔵 Low | 8 |
| ✅ Positive/Fixed | 9 |

---

## 1. Critical Findings

### C-01: L402 paywall bypass via stub subscription-auth middleware — **fixed**

**Severity:** 🔴 Critical (when `ARCHON_DRAWBRIDGE_L402_ENABLED=true`)
**Status:** ✅ Fixed on `main` — [PR #866](https://github.com/archetech/archon/pull/866), merged 2026-08-08. Vulnerable on the audited commit `daf2c2ac` and on every release up to that point.
**Location:** `services/drawbridge/server/src/middleware/subscription-auth.ts`, `middleware/auth.ts`, `middleware/l402-auth.ts:71-74`

The subscription-auth middleware marked any request carrying an `X-Subscription-DID` header as authenticated — with **no credential verification**:

```ts
// For now, if the header is present, mark as subscription-authed and pass through.
if (subscriptionDid) {
    (req as any).subscriptionAuth = { credentialDid: subscriptionDid };
}
```

The L402 middleware then skipped all payment enforcement:

```ts
// If subscription auth already passed, skip L402
if ((req as any).subscriptionAuth) {
    next();
    return;
}
```

The middleware chain (`createAuthMiddleware`) ran subscription-auth first on every protected route. The file self-documents as a stub (`TODO (#121)`), introduced in commit `20584529` (2026-02-25).

**Impact:** `curl -H "X-Subscription-DID: did:example:anything" https://<drawbridge>/api/v1/<any-paid-route>` bypassed the entire Lightning paywall. Any node relying on L402 for revenue or abuse-deterrence had neither.

**Fix (PR #866):** `createAuthMiddleware` now builds an L402-only chain by default; the stub is included only when `ARCHON_DRAWBRIDGE_SUBSCRIPTIONS_ENABLED=true` is explicitly set (documented in `sample.env` as an insecure dev toggle pending #121), with a startup warning when combined with L402.

---

## 2. High Severity Findings

### H-01: Admin auth fails open by default — Gatekeeper fixed, Keymaster outstanding

**Severity:** 🟠 High (remaining: TS Keymaster, Python Keymaster)
**Status:** ✅ Fixed on `main`. [PR #868](https://github.com/archetech/archon/pull/868), merged 2026-08-08, closed both Gatekeeper ports; [PR #1048](https://github.com/archetech/archon/pull/1048), merged 2026-09-04, closed both Keymaster ports. The router-wide mount was kept and made fail-closed. The text below describes the audited commit.

**Still fail-open:**
- `services/keymaster/server/src/keymaster-admin.ts:11-16`
- `python/keymaster_service/src/keymaster_service/app.py:125-132`

**Fixed in #868:**
- `services/gatekeeper/server/src/v1-admin.ts` — now returns 403 when no key is configured, compares with `crypto.timingSafeEqual`, and `main()` refuses to start without `ARCHON_ADMIN_API_KEY` (warning below 32 characters).
- `rust/services/gatekeeper/src/api.rs` — same 403, `constant_time_eq`, and `run()` exits non-zero without the key.

Identical pattern in each: `if (!config.adminApiKey) { next(); return; }`. With `sample.env` shipping `ARCHON_ADMIN_API_KEY=` empty, every administrative endpoint on the affected services — mnemonic export (`/api/v1/wallet/mnemonic`), wallet overwrite, key rotation — is unauthenticated. The Feb audit called this "mitigated" — the mitigation was opt-in and unchanged in effect until #868.

**Why Keymaster was not fixed in the same pass:** Gatekeeper attaches the middleware per-route, so failing closed affects roughly a dozen admin routes plus the mediators, which already send the key. Keymaster mounts it router-wide at `keymaster-api.ts:177` — only `/ready`, `/version`, and `/login` sit above it — so the *entire* wallet API is gated. Failing closed there rejects every client that does not send a key, which is a much larger compatibility surface and needs its own change.

How far that reaches depends on the service's host binding, which differs:

- **Gatekeeper (now fixed).** `docker/compose/gatekeeper-ts.yml:33` publishes `${ARCHON_GATEKEEPER_PORT}:4224` on all interfaces. That is **by design** — Gatekeeper serves the public DID-resolution surface (`/1.0/identifiers`, `GET /did/:did`), and `docs/deployment.md:648` documents the port as "public for DID resolution, localhost if behind proxy", in deliberate contrast to Keymaster's fixed loopback bind.
  The defect was not the open port; it was that the *same* public port also carried the admin routes — `db/reset`, `dids/remove`, `batch/import`, queue management — behind fail-open auth. That made the finding worse rather than better: because the port is legitimately public, an operator **could not** mitigate by binding it to localhost without giving up DID resolution. Requiring the admin key was the only available fix, which is what #868 did.
- **Keymaster is not**, by default: `docker/compose/keymaster-ts.yml:30` publishes `${ARCHON_KEYMASTER_HOST_BIND:-127.0.0.1}:...:4226`, so mnemonic export is loopback-only unless the operator overrides `ARCHON_KEYMASTER_HOST_BIND` (or runs Keymaster outside compose, where `ARCHON_BIND_ADDRESS=0.0.0.0` from `sample.env` applies directly). Note this is *not* a defence against H-03: a malicious web page can still reach loopback Keymaster from the victim's own browser.

**Fail-closed reference implementations already in this repo:** Drawbridge's `services/drawbridge/server/src/v1-admin.ts` returns 403 `{"error":"Admin API key not configured"}` when the key is empty and compares with `crypto.timingSafeEqual` — it is the same Express `RequestHandler` shape and header as the affected TS services, so it is a near-verbatim copy-paste template. Herald (`services/herald/server/src/oauth/index.ts:189`) is fail-closed and timing-safe too, and since #868 both Gatekeeper ports are a third and fourth example. The two Keymaster ports compared keys with `!==` / Python `!=` at the audited commit; both have compared them in constant time since #1048 — see L-06.

**Remediation (remaining):** Apply the #868 pattern to TS and Python Keymaster — fail closed, refuse to start without a key, timing-safe comparison — after deciding what non-admin clients (CLI, react-wallet, extension) are expected to send, given the router-wide mount.

### H-02: `/api/v1/login` discloses the admin API key when passphrase is unset

**Severity:** 🟠 High on the Python service (fresh deployments); 🔵 Low (startup window only) on the TS service — see "Reachability" below
**Status:** ✅ Key disclosure fixed on `main` by [PR #1048](https://github.com/archetech/archon/pull/1048): `/login` answers 403 when no passphrase is configured, and both services refuse to start without one, which also closes the TS startup window. Both ports compare the passphrase in constant time since [PR #2207](https://github.com/archetech/archon/pull/2207). ✅ The missing rate limit is accepted: in the default Compose setup Keymaster's host port is bound to `127.0.0.1` (`ARCHON_KEYMASTER_HOST_BIND`), so it is not exposed on the host's network, and no public route forwards a request to its `/login` or `/metrics`: public services call it only through their own requests (Herald, behind Drawbridge's `/names`, to create challenges and verify responses; Drawbridge to redeem Cashu payments); it remains reachable from the host and from other containers on the Compose network. An operator who binds it to a public address takes on these risks. The text below describes the audited commit.
**Locations:** `python/keymaster_service/src/keymaster_service/app.py:148-157`; same source shape in `services/keymaster/server/src/keymaster-public-router.ts:100-115`

```ts
if (!config.keymasterPassphrase) {
    // No passphrase configured — return key directly (dev mode)
    res.json({ adminApiKey: config.adminApiKey || '' });
    return;
}
```

An operator who sets `ARCHON_ADMIN_API_KEY` but leaves `ARCHON_ENCRYPTED_PASSPHRASE` empty (its documented default in `sample.env`) gets no protection from the key: POST `/api/v1/login` with an empty body returns it. The config that looks most secure is silently the bypass.

**Reachability differs sharply between the two ports, and the original draft of this
finding did not distinguish them:**

- **Python — live on a fresh deployment.** The finding is in the FastAPI service (`python/keymaster_service`, image `ghcr.io/archetech/keymaster-python`, selected with `ARCHON_KEYMASTER_FLAVOR=py`), not the `python/keymaster` library. `Keymaster.__init__` (`python/keymaster/src/keymaster/core.py:126`) assigns `self.passphrase = passphrase` with no validation, so nothing rejects an empty one at construction.
  Whether the service then survives startup depends on wallet state, because `startup()` calls `load_wallet()`:
  - **No wallet yet → runs indefinitely.** `load_wallet` falls through to `new_wallet()`, which encrypts the mnemonic with `encrypt_with_passphrase(mnemonic, "")` (`core.py:197`). PBKDF2 over an empty string is valid, so the wallet saves and round-trips through `decrypt_wallet` without complaint. The service comes up and serves the dev-mode `/login` branch for as long as it runs. **This is the exposed case.**
  - **Existing wallet encrypted under a real passphrase → fails safe by accident.** `decrypt_wallet` raises `KeymasterError("Incorrect passphrase.")` (`core.py:219`), so clearing `ARCHON_ENCRYPTED_PASSPHRASE` on an already-initialised node stops the service rather than opening `/login`.
- **TypeScript — effectively unreachable in steady state.** `config.keymasterPassphrase` feeds both `/login` and the `Keymaster` constructor at `keymaster-api.ts:290`, and that constructor rejects an empty passphrase (`packages/keymaster/src/keymaster.ts:223`, asserted by `tests/keymaster/utils.test.ts:109`). An empty passphrase therefore throws inside the `app.listen` callback; the rejection is unhandled and Node terminates the process. The two reachable states are "passphrase set, login authenticates properly" and "service dead".
  The residual TS exposure is a **startup window**: the callback runs after `listen`, and `gatekeeper.connect({ waitUntilReady: true })` on line 276 can block for a long time when Gatekeeper is not yet up. During that window the server is listening and `/login` returns the key. A crash-looping container reopens the window on every restart.

Additionally, on both ports: passphrase comparison is non-constant-time (`!==` / `!=`, a timing oracle), and there is no rate limit or lockout — the passphrase is online-brute-forceable, and it also protects wallet encryption.

**Remediation:** Never return the admin key from an unauthenticated endpoint; require the passphrase unconditionally when an admin key is configured; add rate limiting; use timing-safe comparison. Fix Python first. For TS, also consider validating the passphrase *before* `app.listen` so the process fails to start rather than dying mid-callback with a live socket.

### H-03: CORS allows all origins on Gatekeeper and Keymaster

**Severity:** 🟠 High
**Locations:** `services/keymaster/server/src/keymaster-api.ts:133-134`, `services/gatekeeper/server/src/gatekeeper-api.ts:116-117`

`app.use(cors())` + `app.options('*', cors())`. Any website can drive a victim's browser against a Keymaster on localhost or a LAN address (`http://localhost:4226/api/v1/...`). With H-01 in a default config, a malicious page can exfiltrate the wallet mnemonic cross-origin — the loopback binding is no defence when the request originates in the victim's own browser. (Carried over from Feb H-04; still present.)

**Remediation:** Default-deny origin list; allow only configured wallet origins.

✅ Accepted, not changed. The attack above needed H-01: protected routes that answered without a key. Since #868 (Gatekeeper) and #1048 (Keymaster), every protected route requires `X-Archon-Admin-Key`, and the wallet APIs of the chain mediators require it on every route that reads or spends from the wallet (`requireAdminKey`). A page on another origin can send requests but does not know the key, and none of these services uses cookies, so the browser adds no credentials. The exception is Herald: Drawbridge serves `/names` and `/.well-known` with CORS that allows credentials for any origin, and Herald's session is a cookie. That cookie has no `Domain` attribute, so it goes only to the node's own host (on any port), and it is `SameSite=Lax`, so a fetch or other subresource request carries it only when the page making the request is on the same site as the node (the same registrable domain, any port or subdomain). Lax also sends it on a top-level navigation from another site, but such a navigation gives the other site no access to the response. A page on another site therefore cannot make a credentialed request whose answer it can read; this is accepted, since using it needs a page on the node's own registrable domain. The routes left open (DID resolution, `/ready`, `/version`, Keymaster's `/login`, which needs the passphrase) are public by design. An origin list would also have to name the standalone clients, which call Keymaster and the Gatekeeper from their own origin.

### H-04: Vulnerable dependencies in runtime paths

**Severity:** 🟠 High
**Status:** ✅ Fixed on `main`: the `tar` chain came in through `sqlite3`, which [#963](https://github.com/archetech/archon/pull/963) removed in favour of `node:sqlite`, and `@hono/node-server` is now 2.x. [#1674](https://github.com/archetech/archon/pull/1674) removed `ip`; the IPFS peering guard uses `isPrivateHostname` from `@didcid/common/net`.
**Source:** `npm audit` (30 total: 1 critical / 17 high / 5 moderate / 7 low)

Runtime-relevant (selection):
- **`tar` (CRITICAL)** — arbitrary file creation/overwrite; reached via `sqlite3` → `node-gyp` → `cacache`/`make-fetch-happen` (WalletSQLite build chain)
- ~~**`@libp2p/kad-dht` (HIGH)** — unvalidated PUT_VALUE records allow unbounded storage; reached via `helia` (packages/ipfs — Gatekeeper's IPFS layer)~~ ✅ Resolved (#1078): the Helia backend was only ever used by tests and is gone, so `@didcid/ipfs` no longer pulls the affected `@libp2p/kad-dht`. Helia still reaches `services/mediators/filecoin-wallet` through `filecoin-pin`, at `@libp2p/kad-dht` 16.3.0 — above the 16.2.6 the advisory fixes.
- ~~**`ip` (HIGH)** — SSRF improper categorization in `isPublic`; no fix available~~ ✅ Resolved (#1674): `ip` is no longer a dependency.
- **`@hono/node-server` (MODERATE)** — path traversal in `serve-static`; reached via `@modelcontextprotocol/sdk` (packages/mcp-server)
- **`nanoid`, `image-size`, `brace-expansion`, `js-yaml` (HIGH)** — DoS classes; mostly dev/build chains (metro/react-native/lerna)

**Remediation:** `npm audit fix` where non-breaking; override `tar` to ≥ patched version; evaluate replacing `sqlite3` with `better-sqlite3` (prebuilt, no node-gyp); pin/override `@hono/node-server` in mcp-server; track the `ip` SSRF for any user-controlled URL validation usage.

---

## 3. Medium Severity Findings

### M-01: Macaroon `did` caveat and rate-limiting keyed on self-asserted `X-DID` header

**Location:** `services/drawbridge/server/src/middleware/l402-auth.ts:133,169`

The `did` caveat is verified against `req.headers['x-did']` — client-controlled, never authenticated. The caveat therefore binds the token to nothing (any holder restates any DID). Rate limits are likewise keyed on `did || ip`, so rotating fake `X-DID` values evades per-identity limits. `req.ip` is used without `trust proxy` configuration (`grep -rn "trust proxy" services/ --include=*.ts` returns nothing), so behavior behind the documented nginx proxy will either collapse all clients to one IP or trust spoofed X-Forwarded-For, depending on deployment.

**Status:** ✅ Fixed in #2268 for the rate limits. A paid request is limited per macaroon and a challenge or Cashu payment per client address; no limiter keys on `X-DID`. `ARCHON_DRAWBRIDGE_TRUST_PROXY` lists the proxies whose `X-Forwarded-For` names the client; unset, the header is ignored. Fixed in #2274 for the `did` caveat: new macaroons carry none, a `did` caveat in a macaroon already issued is treated as satisfied, and `X-DID` is recorded only as an unauthenticated label on macaroon and payment records. The admin route that lists payments by that label stays behind the admin key.

### M-02: `max_uses` race allows single-use token replay

**Location:** `services/drawbridge/server/src/middleware/l402-auth.ts:180-185`

Usage increments are deferred to `res.once('finish')`. N concurrent requests with the same priced (single-use) macaroon all read `currentUses = 0` before any increment lands and all pass. Check-and-increment must be atomic in the store (Redis `INCR` + compare in a Lua script, or conditional at verification time).

**Status:** ✅ Fixed in #2267. `reserveUsage` compares and increments the use count in one Redis Lua script before the request proceeds, and a use is given back only when the upstream answers with a server error.

### M-03: Error messages leak internals to clients — 182 sites

**Locations:** all `services/*/server/src/*.ts` — 182 occurrences of `error.toString()`, via `grep -ro "error\.toString()" services/*/server/src/ | wc -l` on `daf2c2ac`. Raw-error passthrough in other forms (e.g. `error.message`, Python `str(exc)`) is additional.

e.g. `res.status(500).json({ error: error.toString() })` in `v1-search-router.ts:87`, `v1-did-router.ts` (5 sites), and the Python service's global handler returns `str(exc)`. Stack paths, Redis/Mongo errors, and internal hostnames leak to unauthenticated callers on public routers. (Feb M-02 — still widespread.)

✅ Re-assessed in December 2026. The text in these errors is accepted: a Redis or MongoDB message, a Compose hostname, a file path or a version tells a caller about this deployment and helps them map it, but gives no access, and no error includes the admin key or the passphrase. The risk was the content type. The TypeScript Gatekeeper sent error text with `res.send`, which Express labels `text/html`, and some errors repeat what the caller sent: a registry name or CID in the path (`/api/v1/block/<registry>/latest`, `/api/v1/ipfs/json/<cid>`) or a field of a submitted operation. Opening such an address ran the markup as a page of the Gatekeeper's origin. [PR #2275](https://github.com/archetech/archon/pull/2275) sends all such answers as `text/plain` with `nosniff`; the Rust port already sent `text/plain`, Drawbridge answers these routes with a generic JSON error, and DIDComm sends its errors as JSON. In the default Compose setup, Keymaster's error text is not exposed on the host's network.

### M-04: Herald inbound-email webhook fails open

**Location:** `services/herald/server/src/routes.ts:374-376`

`if (WEBHOOK_SECRET && req.query.secret !== WEBHOOK_SECRET)` — when `ARCHON_HERALD_WEBHOOK_SECRET` is unset (default `''` in config), the SendGrid inbound-parse webhook accepts forged email from anyone. The secret is also passed as a **query parameter**, which lands in access logs and proxy histories. Use a header and fail closed.

✅ Fixed in #2265: Herald refuses to start when `ARCHON_HERALD_SENDGRID_API_KEY` is set and `ARCHON_HERALD_WEBHOOK_SECRET` is not (`webhookSecretProblem` in `services/herald/server/src/config.ts`), compares the secret with `timingSafeEqual`, and Herald's and Drawbridge's request logs replace the `secret` query value with `[redacted]`. The secret stays in the query, since the Inbound Parse URL configured at SendGrid is what carries it.

### M-05: Insecure defaults committed in `sample.env` and `data/btc-*/bitcoin.conf`

- `sample.env`: empty `ARCHON_ADMIN_API_KEY` and empty passphrases — copy-paste deployments inherit the weakest configuration (feeds H-01/H-02). Note `ARCHON_BIND_ADDRESS=0.0.0.0` is **not** part of this finding: it is the in-container listen address, which must be `0.0.0.0` for the service to be reachable at all under compose. Host exposure is controlled by the compose port mapping, not by this variable. It matters only when a service is run directly on a host.
- `data/btc-signet/bitcoin.conf` and `data/btc-testnet4/bitcoin.conf`: committed `rpcuser=signet / rpcpassword=signet` (and `testnet4/testnet4`) with `rpcbind=0.0.0.0` + `rpcallowip=0.0.0.0/0`. Compose now binds host ports to `127.0.0.1` (verified in `docker/compose/btc-signet.yml`), so exposure is limited to the docker network — but any container compromise reaches the RPC with trivial credentials. Test networks only (no mainnet funds at risk), hence Medium.

### M-06: PBKDF2 iteration count env-overridable without a floor

**Location:** `packages/cipher/src/passphrase.ts:10-18`

`PBKDF2_ITERATIONS` accepts any value > 0, silently weakening wallet-at-rest encryption below the 100k default (e.g. `PBKDF2_ITERATIONS=1`). Enforce a minimum (e.g. 100,000) and warn on override. (Feb M-12 — still present.)

✅ Fixed in #2269: both Keymasters encrypt with at least 100,000 iterations (`MIN_ITERATIONS` in `packages/cipher/src/passphrase.ts` and `python/keymaster/src/keymaster/crypto.py`). `PBKDF2_ITERATIONS` can raise the count; a lower value is used only when `NODE_ENV=test`, and is otherwise ignored with a warning. The count is not stored with the ciphertext, so decryption also tries the configured count, and a wallet encrypted with a lower count stays readable until its passphrase is changed, which re-encrypts it with 100,000 iterations.

### M-07: Stored-XSS-capable OAuth client name + third-party CDN script without SRI

**Location:** `services/herald/server/src/oauth/index.ts:274,323`

The consent page interpolates `client.name` unescaped into HTML. Client registration (`POST /oauth/clients`) is admin-gated and fail-closed (verified), so exploitation requires a compromised/malicious admin — Medium-Low. The page also loads `qrcode.min.js` from jsdelivr without an integrity hash; a CDN compromise yields JS execution in the auth flow. Positive: `redirect_uri` is strictly validated against the registered list (verified at lines 222-228), and challenges are server-generated.

---

## 4. Low Severity Findings

| ID | Finding | Location |
|----|---------|----------|
| L-01 | Extension `GET_PASSPHRASE` (and state handlers) have no `sender` validation — any extension context (incl. content scripts on `<all_urls>`) can read the session passphrase. Current content scripts don't relay it, but one careless relay addition exposes it to every web page. ✅ Fixed in #2264: every action except the content script's handoffs and NIP-07 requests is answered only for an extension page (`apps/browser-extension/src/utils/sender.ts`). | `apps/browser-extension/src/background/background.ts:179-180` |
| L-02 | `<all_urls>` content script + host permissions persist (Feb H-07). Partially mitigated: handoff messages now validate (`isDidLike`, action allowlist) and NIP-07 has per-origin consent with auto-approve list. ✅ Accepted: NIP-07 and Archon links have to work on any site the user opens, and since #2264 the content script can reach only the handoff and NIP-07 actions. | `apps/browser-extension/src/static/manifest.json` |
| L-03 | `wasm-unsafe-eval` in extension CSP (Feb M-11) — required by crypto deps; document and scope tightly. ✅ Accepted: it allows compiling WebAssembly, which the crypto libraries need, and does not allow `eval` of JavaScript. | manifest.json |
| L-04 | `/metrics` publicly mounted before auth middleware on TS services. ⚠️ Partially fixed in #2273: Drawbridge, the TypeScript Gatekeeper and the Rust Gatekeeper require the admin key for `/metrics`. Keymaster's `/metrics` stays open, accepted: in the default Compose setup Keymaster's host port is bound to `127.0.0.1` (`ARCHON_KEYMASTER_HOST_BIND`), so it is not exposed on the host's network, and no public route forwards a request to its `/login` or `/metrics`: public services call it only through their own requests (Herald, behind Drawbridge's `/names`, to create challenges and verify responses; Drawbridge to redeem Cashu payments); it remains reachable from the host and from other containers on the Compose network. An operator who binds it to a public address takes on these risks. | keymaster-api.ts:150, gatekeeper-api.ts:161 |
| L-05 | Public `GET /invoice/:did` on Drawbridge creates invoices via the Lightning mediator with no auth — resource-abuse/spam vector (rate limiting not applied on this path). ✅ Fixed in #1046: the route is now rate-limited. | drawbridge-api.ts:397 |
| L-06 | Admin-key comparison not timing-safe in TS Keymaster (`!==`) or the Python service (plain `!=`; `hmac.compare_digest` is used nowhere under `python/keymaster_service/src/`). ✅ Both Gatekeeper ports fixed in #868 (`timingSafeEqual` / `constant_time_eq`), and both Keymaster ports in #1048 (`timingSafeEqual` / `hmac.compare_digest`); Drawbridge and Herald were already constant-time for the admin key. The TS Keymaster compares with `timingSafeEqual` in `services/keymaster/server/src/keymaster-admin.ts`, and the Python service with `hmac.compare_digest` in `_secret_matches` in `python/keymaster_service/src/keymaster_service/app.py`. | `keymaster-admin.ts`, `keymaster_service/app.py:131` |
| L-07 | `window.postMessage(..., "*")` for NIP-07 responses (semgrep `wildcard-postmessage-configuration`); low impact since responses target the requesting page, but `messageTargetOrigin` is available and unused there. ✅ Not a defect: `window.postMessage` delivers only to that window, and the content script is destroyed when the page navigates to another document, so its answer cannot reach another origin. Naming the origin would also fail on pages whose origin is opaque. | contentScript.ts:28-40 |
| L-08 | Dev-chain dependency hygiene: `dependabot-missing-cooldown`, `.npmrc` missing `minimum-release-age`, Express 4.x maintenance mode, `@noble/ciphers` 0.x, alpha `@capacitor/core` (carried from Feb). ⚠️ Correction: at the audited commit `.npmrc` already set `minimum-release-age`, the main npm Dependabot block already had a cooldown, and `@capacitor/core` was `^7.4.4`, not an alpha. All services have since moved to Express 5 (#1024). `@noble/ciphers` is still 0.x. | assorted |

---

## 5. Semgrep triage notes (38 raw findings)

- `run-shell-injection` in `.github/workflows/npm-package-publish.yml` — **not exploitable**: `workflow_dispatch` only, and all interpolated inputs (`package`, `version`, `preid`) are `type: choice` with fixed option lists. Consider env-var indirection anyway as hardening.
- `crypto-mode-without-authentication` in `python/keymaster/src/keymaster/didcomm_crypto.py:192` — **false positive**: A256CBC-HS512 implements encrypt-then-MAC with HMAC-SHA-512/32 and `compare_digest` verified before decryption (lines 180-216). Correct JWE construction.
- `direct-response-write` (9×, drawbridge v1-router) — reviewed, JSON responses of internal data; no injection sink.
- `missing-user` in `services/herald/Dockerfile` — consistent with Feb H-05 (containers run as root); compose-level `user:` directives exist on some services but not uniformly.

---

## 6. Positive / Verified-Fixed Findings

1. **Secrets hygiene: clean.** gitleaks over full history (1,992 commits): 13 hits, all verified false positives — W3C DIDComm spec vectors, cross-implementation test envelopes with `did:test` keys, the BIP32 documentation example xprv/xpub in `packages/browser-hdkey/README.md`, and a dummy hex macaroon secret in tests.
2. **Drawbridge macaroon implementation is solid** (`macaroon.ts`): `timingSafeEqual` for payment-hash/preimage, strict hex format validation, fail-closed on unknown caveats, and the service **refuses to start** without a 32+ char `MACAROON_SECRET` (drawbridge-api.ts:336-339). Payment completion checks mediator-side settlement, deletes pending invoices after redemption, and expires them (410). Drawbridge's admin auth (`v1-admin.ts`) is also **fail-closed** (403 when no key is configured) and timing-safe — unlike the services in H-01.
3. **Herald hardening:** fail-closed session secret with placeholder rejection, timing-safe admin comparison, admin-gated client registration, strict `redirect_uri` validation.
4. **Feb M-03 (NoSQL injection via `queryDocs`) fixed:** `packages/gatekeeper/src/search-index.ts` implements a custom matcher supporting only `{$in: [...]}` — no operator passthrough to Mongo.
5. **Compose posture improved:** Mongo/Redis/IPFS-API/Keymaster/signet-RPC all bind `127.0.0.1`; healthchecks present (Feb M-06); node containers take `user:` directives.
6. **Extension improvements since Feb:** passphrase moved from offscreen-document memory to `chrome.storage.session` (memory-only, cleared with the session); NIP-07 per-origin consent flow; validated handoff message allowlist.
7. **`SECURITY.md` published** (vulnerability disclosure policy) — added this cycle.
8. **No code-injection sinks:** no `eval`/`new Function`/`child_process.exec` with user input found in service code (semgrep + manual grep).
9. **CI publish workflow** constrained to maintainer-dispatched choice inputs.

---

## 7. Prior Audit Findings — Status on `main`

Complete mapping: every finding in the February report has a row here. This
report replaces that document in the tree, so anything left open below has no
other tracking surface.

| Feb ID | Finding | Status Aug 2026 |
|--------|---------|-----------------|
| C-01..C-03 | Unauthenticated admin endpoints | ✅ Fixed — Gatekeeper (TS + Rust) fails closed as of #868, TS and Python Keymaster as of #1048 (see H-01) |
| C-04 | Wallet in git | ✅ Resolved — verified no wallet files tracked |
| H-01 | No TLS | ℹ️ Unchanged by design (reverse proxy terminates TLS; nginx example provided) |
| H-02 | No security headers | ⚠️ Still absent on TS services |
| H-03 | No rate limiting | ⚠️ Proxy-level only; Drawbridge has app-level limiting (with M-01 caveats); Keymaster/Gatekeeper none |
| H-04 | CORS-all | ✅ Accepted (H-03 this report): protected routes require the admin key header |
| H-05 | Root containers | ⚠️ Partial (compose `user:` on some services; Dockerfiles unchanged — herald flagged by semgrep) |
| H-06 | `.gitignore` missing data exclusions | ✅ Resolved — `data/.gitignore` excludes `*.json`, `*.db`, and each service/chain data dir |
| H-07 | `<all_urls>` extension | ⚠️ Present, partially mitigated (L-02) |
| H-08 | Plaintext passphrase in offscreen | ✅ Improved — `chrome.storage.session` |
| H-09 | Signet RPC exposed | ✅ Mitigated — localhost-bound in compose |
| M-01 | No input-validation library/schema | ❌ Still present — no schema-validation dependency in any `services/*/server/package.json` |
| M-02 | Error message leaks | ✅ Re-assessed (M-03 this report): error text is accepted; the TypeScript Gatekeeper sends it as `text/plain` since #2275 |
| M-03 | NoSQL injection | ✅ Fixed — `$in`-only custom matcher |
| M-04 | Empty passphrase fallback in Keymaster | ✅ Fixed — both Keymaster services refuse to start without a passphrase (#1048) |
| M-05 | Default creds in sample.env | ⚠️ Partially fixed — `CHANGE_ME` placeholders for the admin key and passphrase (#1017, #1070); the services refuse the placeholder admin key and warn on the placeholder passphrase (#2209); `bitcoin.conf` test credentials unchanged (M-05) |
| M-06 | No container health checks | ✅ Fixed — healthchecks on core and Drawbridge-stack services |
| M-07 | No resource limits | ❌ Still present — no `mem_limit` / `cpus` / `deploy.resources` in any compose file |
| M-08 | No network segmentation | ❌ Still present — flat default network, no `networks:` definitions |
| M-09 | Broad volume mounts | ✅ Improved — services now bind per-service subdirectories (`data/herald`, `data/drawbridge`, …) rather than all of `data/` |
| M-10 | Untrusted page→extension messaging | ✅ Improved — validated allowlist |
| M-11 | `wasm-unsafe-eval` in extension CSP | ⚠️ Present, accepted — required by crypto deps (L-03 this report) |
| M-12 | PBKDF2 env override | ✅ Fixed in #2269 (M-06) |
| L-01 | `mongo:8.0` not patch-pinned | ❌ Still present — `docker/compose/core.yml:3` |
| L-02 | Build tools in final image | ✅ Fixed — `docker/Dockerfile.hyperswarm` is now two-stage (#995), and the toolchain install was dropped (#1047) |
| L-03 | CLI container idles on `tail -f` | ❌ Still present — `docker/Dockerfile.cli:21`; accepted (interactive `docker compose exec` container) |
| L-04 | No `security_opt` / capability dropping | ❌ Still present — neither appears in any compose file |
| L-05 | No restart policies | ⚠️ Mostly absent — only `docker/compose/lightning.yml` sets `restart:` |
| L-06 | `@noble/ciphers` on 0.x | ❌ Still present (folded into L-08 this report) |
| L-07 | `@capacitor/core` alpha | ✅ Not applicable — `@capacitor/core` was already `^7.4.4` at the audited commit (see L-08) |
| L-08 | Express 4.x maintenance mode | ✅ Fixed — all services on Express 5 (#1024) |
| L-09 | `/metrics` public | ✅ Fixed in #2273 for Drawbridge and both Gatekeeper ports; Keymaster's `/metrics` stays open, accepted because Keymaster is not exposed on the host's network by default (L-04 this report) |
| L-10 | Redis unauthenticated | ⚠️ Unchanged, accepted — no `requirepass`, but bound `127.0.0.1:6379` and docker-network-isolated |
| L-11 | Bitcoin RPC hardcoded creds | ⚠️ Unchanged, accepted — test networks only; host ports localhost-bound (carried into M-05) |
| L-12 | MongoDB unauthenticated | ⚠️ Unchanged, accepted — no auth, but bound `127.0.0.1:27017` and docker-network-isolated |

---

## 8. Remediation Priorities

1. **C-01** — ✅ Done: PR #866, merged 2026-08-08. Any L402 deployment running a build older than that merge is still bypassable and should be updated.
2. **H-02** — ✅ Key disclosure done: #1048; constant-time passphrase comparison: #2207. The missing `/login` rate limit is accepted: Keymaster is not exposed on the host's network by default.
3. **H-01** — ✅ Done: Gatekeeper in #868, Keymaster in #1048. Do **not** "fix" this by host-binding Gatekeeper's compose port — that port is public by design for DID resolution; the admin key is the control.
4. **H-03** — ✅ Accepted: every protected route requires the admin key header, so allowing every origin exposes nothing a page could not already request without credentials. Herald's credentialed CORS behind Drawbridge is accepted because its session cookie is `SameSite=Lax`.
5. **H-04** — ✅ Done: `sqlite3` removed (#963), `ip` removed (#1674), `@hono/node-server` on 2.x. The vulnerable `@libp2p/kad-dht` no longer ships: `@didcid/ipfs` dropped Helia (#1078), and the copy `filecoin-pin` brings to the Filecoin wallet is 16.3.0 (#1078).
6. **M-01/M-02** — ✅ Done: no limit or caveat trusts `X-DID` (#2268, #2274); macaroon uses are checked and counted in one step (#2267).
7. **M-03** — ✅ Done where it mattered: the TypeScript Gatekeeper sends error text as `text/plain` (#2275). The text itself is accepted.
8. **M-05** — ⚠️ Partly done: the services refuse the placeholder admin key (#2209). Remaining: the `bitcoin.conf` test credentials.
9. **M-07** — ✅ Done: #2208.
10. The open findings of the [December review](#review-of-code-added-since-the-audit--december-17-2026), all resource limits or hardening.

---

*Evidence basis: every finding above cites a file/line read directly from the working tree @ `daf2c2ac`, or quoted tool output (gitleaks 8.24.3, npm audit, semgrep). No finding rests on assumption.*
