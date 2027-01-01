# Archon Keymaster — Service Specification

This document is the language-agnostic contract that any Keymaster
implementation must satisfy. It is what the canonical TypeScript service at
[services/keymaster/server/](../../../services/keymaster/server/) — backed by
the [packages/keymaster/](../../../packages/keymaster/) SDK and the
[packages/cipher/](../../../packages/cipher/) primitives — already
implements, and what a third implementation in Go, Python, Java, etc. would
need to honor to be a drop-in replacement.

Implementation tracking for the current Python effort lives in
[drop-in-parity-checklist.md](drop-in-parity-checklist.md).

The TypeScript implementation is the **source of truth**. Any divergence
between this document and the TypeScript code is a bug in this document; file
an issue. A new implementation is conformant when it can be swapped into
`docker-compose.yml` and the rest of the Archon stack — the CLI, the React
wallet, Drawbridge, mediators, the Herald name service — keeps working.

> **Conventions.** All wire formats are JSON over HTTP. Field names are
> camelCase. Timestamps are RFC 3339 / ISO 8601 in UTC unless otherwise
> noted. DIDs follow the `did:cid:<cid>` form and are resolved through the
> Gatekeeper service. Cryptographic primitives use **secp256k1** for ECDSA
> and ECDH-ES, **SHA-256** for hashing, **AES-256-GCM** for symmetric
> encryption. "MUST", "SHOULD", "MAY" follow RFC 2119.

> **Related specs.** This document references the
> [Gatekeeper service spec](../gatekeeper/README.md) for DID resolution,
> registries, IPFS interaction, and the `Operation` / `DidCidDocument`
> types. Read the Gatekeeper spec first.

---

## Table of contents

1. [Service responsibilities](#1-service-responsibilities)
2. [HTTP API contract](#2-http-api-contract)
3. [Wallet model](#3-wallet-model)
4. [Cryptographic primitives](#4-cryptographic-primitives)
5. [Identity (ID) lifecycle](#5-identity-id-lifecycle)
6. [Aliases and addresses](#6-aliases-and-addresses)
7. [Asset lifecycle](#7-asset-lifecycle)
8. [Encryption envelope](#8-encryption-envelope)
9. [Credentials and challenges](#9-credentials-and-challenges)
10. [Groups, schemas, polls, vaults](#10-groups-schemas-polls-vaults)
11. [Files, images, dmail, notices](#11-files-images-dmail-notices)
12. [Nostr and Lightning passthrough](#12-nostr-and-lightning-passthrough)
13. [Storage backends](#13-storage-backends)
14. [Prometheus metrics contract](#14-prometheus-metrics-contract)
15. [Container and runtime contract](#15-container-and-runtime-contract)
16. [Error responses and logging](#16-error-responses-and-logging)
17. [Test fixtures and reference implementation](#17-test-fixtures-and-reference-implementation)

---

## 1. Service responsibilities

The Keymaster is the **wallet service** — the only Archon component that
holds private key material. It is responsible for:

- managing a single passphrase-encrypted **wallet** containing a BIP39
  mnemonic and a hierarchy of derived identities ("IDs")
- creating, resolving, updating, deleting **DIDs** by signing operations
  with the appropriate private key and submitting them to the Gatekeeper
- creating **assets** owned by an ID (encrypted messages, credentials,
  groups, schemas, polls, vaults, files, dmail, notices, etc.)
- issuing and verifying **W3C-compliant Verifiable Credentials**
- providing an **alias** namespace so callers can refer to DIDs by short
  human names
- providing an **address book** of LUD-16-style external addresses
- relaying **Nostr** signatures and **Lightning** zap/invoice/balance
  operations through the Drawbridge service
- exposing **encrypt / decrypt / sign / verify** primitives over HTTP for
  clients that don't want to reimplement secp256k1 / JWE

It is **not** responsible for:

- DID storage or block anchoring (Gatekeeper)
- Lightning node operation, LNbits, BOLT11 generation (Drawbridge / CLN)
- network synchronization between nodes (mediators)

A Keymaster server holds a single wallet file. The wallet file in turn
contains many IDs. Multi-tenancy is achieved by running multiple Keymaster
processes (one wallet per process), not by sharing one process.

---

## 2. HTTP API contract

The service binds to `${ARCHON_BIND_ADDRESS}:${ARCHON_KEYMASTER_PORT}`
(default `0.0.0.0:4226`). All API routes live under `/api/v1`. Two
non-versioned routes exist: `/metrics` (Prometheus) and an `/api/*`
catch-all for unhandled paths.

### 2.1 Response envelope

Most successful JSON responses are **objects whose top-level keys are part of
the contract**. In practice, the exact key is route-specific and clients rely
on the current `KeymasterClient` behavior. Examples:

| Endpoint | Response shape |
| --- | --- |
| `GET /api/v1/wallet` | `{ "wallet": WalletFile }` |
| `GET /api/v1/ids` | `{ "ids": string[] }` |
| `POST /api/v1/ids` | `{ "did": string }` |
| `PUT /api/v1/wallet` | `{ "ok": boolean }` |
| `GET /api/v1/registries` | `{ "registries": string[] }` |
| `POST /api/v1/login` | `{ "adminApiKey": string }` |
| `GET /api/v1/wallet/mnemonic` | `{ "mnemonic": string }` |
| `GET /api/v1/addresses/check/:address` | `AddressCheckResult` (flat object) |
| `POST /api/v1/lightning/invoice` | `LightningInvoice` (flat object) |

Many status-style operations use `{ "ok": boolean }`, and many create-style
operations return `{ "did": "..." }`, but there are shipped exceptions.
For example, `POST /api/v1/wallet/backup` currently returns the backup DID in
`ok`, and several Nostr / Lightning / address-check routes return flat
objects rather than a single nested payload key.

A new implementation MUST honor every key the existing
[`KeymasterClient`](../../../packages/clients/src/keymaster-client.ts)
parses (search the file for `response.data.<key>` to enumerate). The full
key inventory, including routes that return unwrapped objects, is the
contract.

### 2.1.1 Wallet provisioning

An empty wallet store and a lost one are the same read: every backend returns
null for "no wallet here", and none can distinguish a store that never held one
from a store that used to. So a node cannot tell a genuine first run from a
volume that failed to mount, a wiped database, or a changed
`ARCHON_KEYMASTER_DB`.

Implementations MUST NOT create a wallet as a side effect of loading one.
Provisioning MUST be a distinct operation, performed once at startup, and it
MUST be observable: log a warning naming the store, and increment
`keymaster_wallets_created_total`. A node mints a wallet once in its life, so a
non-zero counter on a node that has been running is the signal that its store
went missing.

Loading MUST NOT create. Provisioning is a separate call — `loadOrCreateWallet`
in the TypeScript library, `load_or_create_wallet` in the Python one, or
`newWallet` after a `WalletNotFoundError` — so it is visible at the call site
rather than governed by configuration read somewhere else. The surfaces that
provision are: the CLIs, in the `create-wallet` and `create-id` handlers (the
only two on their allowlist of commands that may run before a wallet exists
whose handlers assume one); the MCP server, in `archon_create_wallet` and
`archon_create_id`; the browser wallets, in their first-run setup flow only;
and the services, once at startup, where a `WalletNotFoundError` from
`loadWallet` is answered with a warning, `newWallet`, and the counter. Every
other caller reaching an empty store has lost one, and gets a
`WalletNotFoundError`.

There is currently no way to make an empty store fatal instead; that is #1051.

### 2.2 Authentication

- `POST /api/v1/login` accepts `{ "passphrase": string }` and returns
  `{ "adminApiKey": string }`.
  - `ARCHON_PASSPHRASE` MUST be set. `/login` is reachable without
    the admin key, because it is how a client obtains that key, so an unset
    passphrase would disclose it to any caller. Implementations MUST refuse to
    start, as for `ARCHON_ADMIN_API_KEY` below.
  - The request passphrase MUST equal it; otherwise return HTTP 401
    `{ "error": "Incorrect passphrase" }`.
  - An implementation whose app object can be constructed programmatically
    without a passphrase MUST answer HTTP 403
    `{ "error": "Passphrase not configured" }`.
- All routes other than `/ready`, `/version`, `/login`, and `/metrics`
  require the `X-Archon-Admin-Key` header to match `ARCHON_ADMIN_API_KEY`.
- Header missing/wrong → HTTP 401 `{ "error": "Unauthorized — valid admin
  API key required" }` (note the em dash; matches the Gatekeeper wording).
- `ARCHON_ADMIN_API_KEY` MUST be set. The header guard covers the whole v1
  router rather than an admin subset, so an empty key would leave wallet,
  identity, credential and Lightning operations reachable by anyone who can
  open the port. Implementations MUST refuse to start, before binding the
  port, and MUST exit non-zero. This matches Gatekeeper, which refuses on the
  same variable in both its TypeScript and Rust ports.
- An implementation whose app object can be constructed programmatically
  without a key MUST refuse those requests with HTTP 403
  `{ "error": "Admin API key not configured" }` rather than serving them.

- Clients MUST send the key in `X-Archon-Admin-Key` and MUST NOT send it as
  `Authorization: Bearer <key>`. The TS service ignores `Authorization`
  entirely, and `docs/deployment.md` reserves that header for
  user/session/OAuth-style flows. The Python service also accepts a bearer
  token, but relying on that is non-portable and would collide with any future
  user auth on `Authorization`.

The "admin key" is the only auth boundary. There is no per-user
authentication — the wallet itself is the identity vault, and possession
of the admin key implies full access to everything in it.

### 2.3 CORS

The service MUST emit permissive CORS (`Access-Control-Allow-Origin: *`,
`-Methods: *`, `-Headers: *`) and respond to preflight `OPTIONS`. This is
required for the React wallet, Explorer, and any browser-based tooling.

### 2.4 Body-size limits

JSON bodies are bounded by `ARCHON_KEYMASTER_JSON_LIMIT` (default `4mb`,
the same default as `ARCHON_GATEKEEPER_JSON_LIMIT`); a larger body is
refused with `413` before any route runs. The Python service applies the
limit itself to every body that is not `application/octet-stream`, since
FastAPI sets no limit of its own. Binary endpoints (`/files`, `/images`,
IPFS attachments) are bounded by `ARCHON_KEYMASTER_UPLOAD_LIMIT` (default
`10mb`). `PUT /wallet` is bounded by `ARCHON_KEYMASTER_WALLET_LIMIT` (default
`32mb`) instead of the JSON limit, because an exported wallet holds every
owned list: 100,000 owned assets make an export of about 9.6 MB. The
TypeScript service parses that route's body after the admin key check.
Limit string format is the same as Gatekeeper's:
`<digits>(b|kb|mb)?`, case-insensitive.

### 2.5 Route inventory

There are **148 routes** under `/api/v1`. Rather than list them all here,
they are grouped into the functional sections below; complete and
authoritative inventory:

```bash
grep -E "v1router\.(get|post|put|delete)\(" \
  services/keymaster/server/src/keymaster-api.ts
```

Each section below describes the contract for a route family
(method/path/body/response semantics). The OpenAPI export at
[docs/keymaster-api.json](../../keymaster-api.json) lists every route with
its swagger annotations.

---

## 3. Wallet model

The wallet is a **single passphrase-encrypted JSON document** stored in
the configured backend. Its in-memory (decrypted) shape, as `loadWallet` and
`GET /wallet` return it and exports contain it, is version 2 below. A
backend with an owned store keeps a version 3 wallet instead, whose `owned`
lists are in that store (§3.7):

```jsonc
{
  "version": 2,
  "seed": {
    "mnemonicEnc": {                           // the BIP39 mnemonic encrypted with the passphrase
      "salt": "<base64(16 bytes)>",
      "iv":   "<base64(12 bytes)>",
      "data": "<base64(ciphertext + AES-GCM tag)>"
    }
  },
  "counter": <int>,                            // monotonically incremented per createId
  "current": "<id name>" | undefined,          // currently selected ID
  "ids": {
    "<id name>": IDInfo,
    ...
  },
  "aliases": { "<alias>": "<DID>", ... },
  "ownedIncomplete": ["<identity DID>", ...]   // optional; see §3.5
}
```

`IDInfo`:

```jsonc
{
  "did": "did:cid:...",
  "account": <int>,                            // BIP44-style account index
  "index": <int>,                              // key index inside the account
  "owned":   ["<did>", ...],                   // assets this ID controls
  "held":    ["<did>", ...],                   // credentials accepted by this ID
  "revoking": ["<did>", ...],                  // assets whose deletion waits to be anchored
  "addresses": { "<address>": StoredAddressInfo, ... },
  "nostr":     { "nsec": "<nsec...>", ... } | undefined,
  "dmail":     { ... } | undefined,
  "notices":   { ... } | undefined
}
```

### 3.1 At-rest encryption

The on-disk wallet is `WalletEncFile`:

```jsonc
{
  "version": <int>,
  "seed": { "mnemonicEnc": {...} },            // same as decrypted form
  "enc":  "<JWE Compact string of the rest of the wallet>"
}
```

The `enc` field is built by:

1. Decrypt `seed.mnemonicEnc` with the passphrase to get the BIP39 mnemonic.
2. Derive the BIP32 root HDKey from the mnemonic.
3. Generate a secp256k1 JWK pair from `hdkey.privateKey`.
4. Take everything in the wallet **except** `version` and `seed`, JSON-encode
   it, and call `cipher.encryptMessage(publicJwk, plaintext)` (see
   [§4.5](#45-jwe-envelope-encryption)).

To decrypt: derive the same JWK pair, JWE-decrypt `enc`, and merge the
result back with `version` and `seed`.

### 3.2 Passphrase encryption

`encryptWithPassphrase(plaintext, pass)` and the matching decrypt produce
`{ salt, iv, data }`:

- Random 16-byte salt
- Random 12-byte IV
- Key: `PBKDF2(SHA-512, passphrase, salt, c=100000, dkLen=32)`
  - `PBKDF2_ITERATIONS` can raise `c` above 100000. A lower value is used
    only when `NODE_ENV=test`; otherwise encryption uses 100000 and logs a
    warning. `c` is not stored with the ciphertext, so decryption tries the
    encryption count first and then the configured count, if different
  - **Implementations MUST use `c=100000` as the default** to interop with
    existing wallets
- Cipher: AES-256-GCM with the derived key and the random IV
- `data` is `ciphertext || tag` (16-byte tag appended, the AES-GCM
  default), base64-encoded (standard, with padding)
- All three fields encoded with **base64 standard alphabet, with `=`
  padding** (NOT base64url)

Implementation reference:
[packages/cipher/src/passphrase.ts](../../../packages/cipher/src/passphrase.ts).

### 3.3 Key derivation (BIP32 / BIP44-ish)

Each ID derives a private key from the wallet root using a derivation path
that the TypeScript implementation defines. New implementations MUST
match the path so that a wallet created by one can be loaded by another.

The current scheme:

- `account` = `IDInfo.account` (assigned to each ID at create time)
- `index` = `IDInfo.index`
- Derivation: BIP32 path `m/44'/0'/<account>'/0/<index>`
- Private key bytes feed `cipher.generateJwk(privateKey)` to produce the
  `{ publicJwk, privateJwk }` pair

The `counter` field on the wallet records how many IDs have been created
overall and supplies the next `account` value. Removing an ID does NOT
decrement the counter — account numbers are never reused.

### 3.4 Wallet operations

| Route | Behavior |
| --- | --- |
| `GET /api/v1/wallet` | Returns the **decrypted** wallet object. Requires server to hold the passphrase (via `ARCHON_PASSPHRASE`). |
| `PUT /api/v1/wallet` | Body: `{ "wallet": WalletFile }`. Validates passphrase by decrypting or re-encrypting the submitted wallet and saves it. Returns `{ "ok": boolean }`. |
| `POST /api/v1/wallet/new` | Body: `{ "mnemonic"?: string, "overwrite"?: boolean }`. Generates a new mnemonic if not supplied. Returns `{ "wallet": WalletFile }`. |
| `POST /api/v1/wallet/backup` | Encrypts the wallet, without the identities' `owned` lists, to a new backup asset DID, records that DID on the seed bank document (see §3.5), and returns `{ "ok": "<backup DID>" }`. A backup over 64 KB is refused with an error that names its largest field. |
| `POST /api/v1/wallet/recover` | Restores the wallet from the seed bank using the current passphrase and rebuilds each identity's `owned` list (see §3.5). Returns `{ "wallet": WalletFile, "ownedIncomplete": string[] }`, where `ownedIncomplete` is the wallet's list of identities whose controller index could not be read. |
| `POST /api/v1/wallet/check` | Resolves every identity, owned DID, held DID and alias, and reads the controller index once for each identity. Returns `{ "check": { checked, unresolved, deleted, ownedElsewhere, ownedMissing, ownedUnchecked, ownedIncomplete, ownedStoreIncomplete, ownedMigrationError?, backupSize, backupLimit } }`: `deleted` counts DIDs that resolve as deactivated, and owned assets with `validUntil`, `unresolved` counts DIDs that did not resolve, which may only mean the Gatekeeper is unreachable or has not synced, `ownedElsewhere` counts owned DIDs now controlled by another DID, `ownedMissing` counts the assets the index lists for an identity that its `owned` list lacks, except those in `revoking` (the fix adds them), `ownedUnchecked` lists the DIDs of identities whose index could not be read, whose missing assets are not counted, `ownedIncomplete` is the wallet's list, `ownedStoreIncomplete` is true while the owned store (§3.7) is being rebuilt or could not read every controller index, `ownedMigrationError` gives the reason the last move of the lists into the store failed, and `backupSize` is the size of the operation a wallet backup would make, against `backupLimit` (65,536). |
| `POST /api/v1/wallet/fix` | Removes the entries whose DIDs resolve as deactivated, owned assets with `validUntil`, and owned DIDs now controlled by another DID, and keeps those whose DIDs do not resolve. Reads the controller index once for each identity and adds the assets it lists that `owned` lacks, except those in `revoking`. Returns `{ "fix": { idsRemoved, ownedRemoved, heldRemoved, aliasesRemoved, idsUnresolved, ownedUnresolved, heldUnresolved, aliasesUnresolved, ownedElsewhere, ownedAdded, idsKept?, ownedIncomplete? } }`; the `*Unresolved` fields count the entries kept because they did not resolve, `ownedElsewhere` counts the owned DIDs removed because another DID controls them (also counted in `ownedRemoved`), `ownedAdded` counts the assets added from the index, `idsKept` names deactivated identities kept because they hold Cashu state or Lightning keys, and `ownedIncomplete` lists the DIDs of identities whose index could not be read in this run. |
| `GET /api/v1/wallet/mnemonic` | Returns the decrypted BIP39 mnemonic as `{ "mnemonic": string }`. |
| `POST /api/v1/wallet/passphrase` | Body: `{ "passphrase": "<new>" }`. Re-encrypts `mnemonicEnc` and the wallet body with a new passphrase. Returns `{ "ok": boolean }`. |
| `GET /api/v1/export/wallet/encrypted` | Returns the on-disk `WalletEncFile` (no decryption). Useful for manual backup. |

### 3.5 Seed bank

The "seed bank" is a special DID that the wallet creates on first use to
back itself up. Operations:

- `wallet.backup` creates a **new** asset DID controlled by the seed-bank
  DID, containing the encrypted wallet body, then updates the seed-bank DID
  document data to point at that backup DID.
- `wallet.recover` uses the explicit `did` argument when provided; otherwise
  it resolves the seed-bank DID, reads the `wallet` pointer from that DID
  document's data, then decrypts the referenced backup asset.
  It fails, and leaves the wallet unchanged, with `Invalid parameter: no
  wallet backup found`, `Invalid parameter: not a wallet backup` or `Invalid
  parameter: wallet backup cannot be decrypted`; an error reading the node is
  passed on. A failure to store the restored wallet's owned index is reported
  after the wallet has been restored. After restoring, each identity whose confirmed document names a
  key derived at a later index, up to 100 past the stored one (a backup made
  before a key rotation), takes that index. Signing and `checkDID` look that
  far ahead too, and `checkDID` reports `operation-key-unavailable` for an
  identity of the wallet whose current key it cannot derive.
- The seed-bank DID is derived from the wallet root key material and resolved
  on demand by the TypeScript implementation; it is not persisted as a
  separate field in the wallet JSON.

A new implementation MUST use the same anchor algorithm so a wallet
backed up by the TS implementation can be recovered by the new one.

#### Backups without `owned`

A wallet backup, and an identity backup (§5), encrypts a copy of the wallet
or identity with each `owned` list left out. Every other field is kept,
including `held`, `revoking`, Cashu and Lightning state, addresses, Nostr
keys, `dmail`, `notices`, `ownedIncomplete` and any custom field. The live
wallet is not changed. An `owned` list grows with every asset an identity
creates, and a backup is a single operation, which a Gatekeeper refuses above
64 KB.

- The encrypted backup is stored in the asset's data as `backupV2`.
  Keymasters before this change read only `backup`, so they find no backup in
  such an asset and refuse it, instead of restoring identities with empty
  `owned` lists. Current Keymasters read both: a `backup` field restores as
  before, with its lists checked as below.
- A backup that is still over 64 KB, for example from many dmail tags, fails
  with an error that names the largest field, such as `ids.Alice.dmail`.
  `wallet.check` reports `backupSize` and `backupLimit`, so a user can see a
  backup approaching the limit.

#### Rebuilding `owned` on recovery

`wallet.recover` and `ids.recover` first restore everything else, then
rebuild `owned` for each identity they restore. The rebuilt list is the
union of:

1. every asset the Gatekeeper's controller index lists for the identity
   (`GET /api/v1/controllers/:did/assets`), read page by page;
2. the current wallet's `owned` list for the identity with the same DID;
3. an old `backup`'s `owned` list.

The DIDs of the second and third lists that resolve must still be controlled
by the identity, not deactivated and without `validUntil`; a DID that does
not resolve is kept, because the node may not have synced it yet. When the
index cannot be read, the list is incomplete and nothing is removed from the
other two lists. Any DID in the identity's `revoking` list is left out.

Reading the index asks the configured Gatekeeper, normally the node's own,
which assets the identity controls, so its operator can link this client to
the identity. Recovery asks once for each identity it restores, and
`wallet.fix` asks again each time it runs.

If the index cannot be read (the Gatekeeper lacks the route, or a page
fails), the recovery still succeeds and keeps what the other two lists
provide, and the identity's DID is added to the wallet's `ownedIncomplete`
list. The recovery routes return the list as `ownedIncomplete`, the CLI's
`recover-wallet-did` and `recover-id` print a warning naming the identities,
and `wallet.check` reports it. `wallet.fix` removes an identity's DID once it
has read the identity's whole index. Exports carry the list. The return values
of `recoverWallet` and `recoverId` are unchanged.

### 3.6 Concurrency

All wallet writes MUST be serialized. The TypeScript reference uses an
async-promise lock (`AbstractBase.updateWallet`) to ensure a load-mutate-
save cycle is atomic. Implementations MAY use any equivalent mechanism
(file lock, mutex, optimistic concurrency with retry). Writes to the owned
store (§3.7), migration and wallet replacement take a turn in the same queue
(`enqueue` in TypeScript, `_lock` in Python).

### 3.7 The owned store (wallet version 3)

An `owned` list grows with every asset an identity creates, and with it every
save of the wallet. Every backend (JSON, SQLite, Redis, MongoDB, in-memory
JSON, and the browser backends `WalletWeb` and `WalletChrome`) therefore keeps
owned assets in a store of their own, and the wallet it keeps is version 3,
the same document without any `owned` list. A browser backend where IndexedDB
is missing has no store and keeps a version 2 wallet. Keymasters released before version 3 refuse a
version 3 wallet with `Unsupported wallet version.`; exports and `GET /wallet`
stay version 2, with every list, so they open in any Keymaster.

**Migration.** A version 2 wallet loaded from a backend with a store has its
lists written to the store first; the store is marked complete, and only then
is the wallet saved without its lists as version 3. A migration that fails
(for example, out of space, or a browser that refuses IndexedDB) leaves the version 2 wallet usable, is reported
by `wallet.check` as `ownedMigrationError`, and runs again at the next load.
Entries written by a failed attempt are found again and not written twice.

**Keys.** Every key is derived from the BIP39 seed of the wallet's mnemonic
with HKDF-SHA256 (no salt, 32 bytes, info `archon-keymaster-owned/<use>`),
so changing the passphrase changes none of them.

| Use | Value |
| --- | --- |
| fingerprint | the first 16 bytes of HMAC-SHA256(key `fingerprint`, `wallet`), as hex |
| prefix of an identity | the first 16 bytes of HMAC-SHA256(key `identity`, identity DID), as hex |
| entry key | the first 16 bytes of HMAC-SHA256(key `entry`, `<identity DID> <asset DID>`), as hex |
| entry value | base64url of a random 12-byte nonce followed by ChaCha20-Poly1305(key `value`, nonce, associated data = identity DID, asset DID) |

No stored key or value contains a DID. The store's state is
`{ "fingerprint": "<hex>", "complete": <bool> }`. A store whose fingerprint is
not the wallet's (another seed's entries, or none) is emptied, marked
incomplete and rebuilt from the controller index, one page per turn in the
wallet queue; `wallet.check` reports `ownedStoreIncomplete` until the rebuild
or `wallet.fix` has read every identity's whole index.

**Layouts.** Both Keymasters read each other's stores.

| Backend | Layout |
| --- | --- |
| JSON | `<wallet file>.owned`, one JSON record per line: `{"state":{...}}`, `{"add":[prefix,entry,value]}`, `{"remove":[prefix,entry]}`, `{"drop":prefix}`. Each change is appended and flushed. A last line without its line feed was cut short and is ignored, and truncated before the next append. When removed and superseded records outnumber live entries, the log is rewritten through a temporary file and a rename. Writers hold `<log>.lock`, created exclusively. |
| SQLite | tables `wallet_owned (prefix, entry, value, PRIMARY KEY (prefix, entry))` and `wallet_owned_state (id = 1, data)` beside `wallet` |
| Redis | a hash per identity at `<wallet key>:owned:<prefix>` (entry to value), and the state as JSON at `<wallet key>:owned-state` |
| MongoDB (TypeScript only) | collection `<wallet key>-owned`, documents `{ _id: prefix + entry, prefix, entry, value }` and `{ _id: "state", ... }` |
| Browser (`WalletWeb`, `WalletChrome`; TypeScript only) | the wallet stays in `localStorage` or `chrome.storage.local` under its name; the entries are in the IndexedDB database `<wallet name>.owned` (`archon-keymaster.owned` by default), object store `entries` with records `{ prefix, entry, value }` keyed by `[prefix, entry]`, and object store `state` with the state under the key `state`. Writes use strict durability where the browser supports it. |

**Replacing a wallet.** `saveWallet`, `newWallet(mnemonic, overwrite)` and
`recoverWallet` save the new wallet first and then pair it with the store in
the same turn, so a failed save leaves the old wallet and its store. A wallet
of another seed empties the store. A wallet of the same seed is merged by
identity DID: its lists are added, and the entries of identities it does not
have are removed. Entries are never removed on the strength of a list that may
be incomplete.

**Removal order.** Removing an identity saves the wallet without it before
removing its entries; entries under a prefix that matches no identity are
removed at the next load. `listRevocations` adds a displaced asset back to the
store before removing it from `revoking`. On a version 2 wallet,
`removeFromOwned` removes any entry a failed migration wrote before saving the
wallet without the DID. `listAssets` returns assets sorted by DID.

---

## 4. Cryptographic primitives

The Keymaster's cryptographic surface lives in
[packages/cipher/src/](../../../packages/cipher/src/). Reference
implementations:

- [cipher-base.ts](../../../packages/cipher/src/cipher-base.ts) — abstract
- [cipher-node.ts](../../../packages/cipher/src/cipher-node.ts) — Node
- [jwe.ts](../../../packages/cipher/src/jwe.ts) — JWE Compact
- [passphrase.ts](../../../packages/cipher/src/passphrase.ts) — wallet at-rest
- [concat-kdf.ts](../../../packages/cipher/src/concat-kdf.ts) — RFC 7518

### 4.1 BIP39 / BIP32

- Mnemonics: **BIP39** word lists, default English, 12 words minimum.
- Seed: BIP39 PBKDF2 → BIP32 root HDKey.
- Per-ID derivation as in [§3.3](#33-key-derivation-bip32--bip44-ish).

### 4.2 secp256k1 JWK

Per the [Gatekeeper spec §3.4](../gatekeeper/README.md#34-ecdsajwkpublic):

```jsonc
{ "kty": "EC", "crv": "secp256k1",
  "x": "<base64url(32-byte X)>",
  "y": "<base64url(32-byte Y)>",
  "d": "<base64url(32-byte private)>"          // only on private JWKs
}
```

Convert JWK → SEC1-compressed (33 bytes): prefix is `0x02` if the last
byte of Y is even, else `0x03`, followed by the 32-byte X.

### 4.3 Signing and verification

- ECDSA over SHA-256, fixed 64-byte (`r||s`) signature form, hex-encoded
  for over-the-wire transport in the legacy `signHash` API; base64url-
  encoded inside `Proof.proofValue` (see Gatekeeper spec §5).
- Schnorr (BIP340) is supported for **Nostr signing only** (`signSchnorr`,
  `signNostrEvent`). Output: 64-byte signature, hex-encoded.
- Verification follows the same encoding.

### 4.4 Canonical JSON

The Keymaster uses the same canonical-JSON algorithm as the Gatekeeper —
RFC 8785 JCS-equivalent. The TS implementation depends on the
[`canonicalize`](https://www.npmjs.com/package/canonicalize) npm package.
DID generation, `hashJSON`, and `Proof.proofValue` signing all share this
serialization. See [Gatekeeper spec §4.1](../gatekeeper/README.md#41-canonical-json).

### 4.5 JWE envelope encryption

Encrypted messages use **JWE Compact Serialization** with **ECDH-ES** key
agreement and **A256GCM** content encryption. Reference:
[packages/cipher/src/jwe.ts](../../../packages/cipher/src/jwe.ts).

To encrypt for `recipientPubKey`:

1. Generate ephemeral secp256k1 keypair.
2. Build header `{ alg: "ECDH-ES", enc: "A256GCM", epk: { kty, crv, x, y } }`,
   JSON-encode, base64url (the **protected header** `headerB64`).
3. Compute `sharedSecret = ECDH(ephemeral_priv, recipientPubKey)`.
4. Derive content encryption key (CEK):
   `cek = ConcatKDF(sharedSecret[1..], 256, "A256GCM")`
   (per RFC 7518 §4.6.2; for ECDH-ES direct, `algorithmId == enc`).
5. Generate random 96-bit IV.
6. AEAD-encrypt plaintext with AES-256-GCM, key=cek, iv=iv,
   AAD=`ascii(headerB64)`. Output is `ciphertext || tag` (16-byte tag).
7. Assemble JWE Compact:
   `headerB64 . "" . base64url(iv) . base64url(ciphertext) . base64url(tag)`
   — the encrypted-key segment is empty for ECDH-ES direct.

Decryption: parse the five segments, derive CEK from `epk` + recipient
private key + ConcatKDF, AEAD-decrypt with `cipher_text || tag` and AAD
= ASCII bytes of the protected header.

A legacy XChaCha20-Poly1305 path exists (`decryptMessageLegacy`) for
ciphertexts produced before the JWE migration. A conformant
implementation MAY skip this path if it doesn't need to read pre-JWE
messages from existing wallets.

### 4.6 Proof of work

`cipher.addProofOfWork(obj, difficulty)` finds a nonce such that
`sha256(canonical_json(obj_with_nonce))` has at least `difficulty` leading
zero bits. Used by some asset types (notably credentials) to deter spam.
Difficulty is 0–256 inclusive; 0 is a no-op.

---

## 5. Identity (ID) lifecycle

An "ID" is a named, BIP32-derived `agent` DID. The wallet keeps a
namespace of IDs; the `current` field selects which one is the "active"
identity for asset-creating operations that don't take an explicit owner.

| Route | Behavior |
| --- | --- |
| `GET /api/v1/ids` | `{ "ids": string[] }` — list of names, alphabetically. |
| `POST /api/v1/ids` | Body: `{ "name": string, "options"?: { "registry"?: string } }`. Derives a new keypair, creates an `agent` DID via Gatekeeper, stores `IDInfo`. Returns `{ "did": string }`. Increments `counter`. Sets `current` if the wallet had none. |
| `GET /api/v1/ids/:id` | Resolves the supplied ID name or DID through the same lookup path as `GET /api/v1/did/:id` and returns `{ "docs": DidCidDocument }`. |
| `DELETE /api/v1/ids/:id` | Removes the ID from the wallet (does NOT deactivate the DID on the gatekeeper). Refused (400) while the ID holds ecash, open Cashu operations or Lightning keys; remove those first. Returns `{ "ok": boolean }`. |
| `POST /api/v1/ids/:id/rename` | Body: `{ "name": string }`. Returns `{ "ok": boolean }`. |
| `POST /api/v1/ids/:id/change-registry` | Body: `{ "registry": string }`. Submits an `update` op moving the DID to the new registry. Returns `{ "ok": boolean }`. |
| `POST /api/v1/ids/:id/backup` | Encrypts the ID's `IDInfo`, without `owned`, to a new asset under `backupV2` and records it as `backupStore` in the ID's DID document data (see §3.5). Returns `{ "ok": boolean }`. |
| `POST /api/v1/ids/:id/recover` | No body. The path `:id` is the ID's DID. Decrypts and re-imports the ID backup its document names, then rebuilds its `owned` list (see §3.5). Returns `{ "recovered": string, "ownedIncomplete": string[] }`: the ID name, and the wallet's list of identities whose controller index could not be read. |
| `GET /api/v1/ids/current` | `{ "current": string | undefined }` |
| `PUT /api/v1/ids/current` | Body: `{ "name": string }`. Sets the active ID. Returns `{ "ok": boolean }`. |

DID resolution and document operations:

| Route | Behavior |
| --- | --- |
| `GET /api/v1/did/:id` | Body-less; query params match Gatekeeper's `/did/:did` (`versionTime`, `versionSequence`, `confirm`, `verify`). Accepts a DID **or** a wallet alias / ID name; resolves the alias first, then forwards to Gatekeeper. Returns `{ "docs": DidCidDocument }`. |
| `GET /api/v1/did/:id/check` | Read-only inspection. Returns `{ "report": CheckDIDResult }`. |
| `POST /api/v1/did/:id/repair` | Explicitly submit a supported repair. Returns `{ "report": RepairDIDResult }`. |
| `PUT /api/v1/did/:id` | Body: `{ "doc": DidCidDocument }`. Submits an `update` operation signing it with the ID's key. Returns `{ "ok": boolean }`. |
| `DELETE /api/v1/did/:id` | Submits a `delete` operation. Returns `{ "ok": boolean }`. |
| `POST /api/v1/agents/:id/test` | Tests whether the given DID resolves to a valid agent. Returns `{ "test": boolean }`. |

The `:id` parameter accepts (in this lookup order): wallet alias name, ID
name, raw DID. Implementations MUST resolve aliases/names BEFORE
calling the Gatekeeper.

### 5.1 Operation signing

For every DID write (`createId`, asset create, asset update, asset
delete), the Keymaster:

1. Builds the unsigned `Operation` (per Gatekeeper spec §3.1).
2. Removes any existing `proof` field (defensive).
3. Builds the proof configuration (Gatekeeper spec §3.2), which is the proof
   without its `proofValue`:
   - `type = "DataIntegrityProof"`
   - `cryptosuite = "archon-ecdsa-secp256k1-jcs-2026"`
   - `created = now() in RFC 3339`
   - `verificationMethod` per Gatekeeper §5.3 (relative `#key-1` for agent
     create, otherwise `<signerDid>#key-1`)
   - `proofPurpose = "capabilityInvocation"` for the DID and asset write paths
     (`create`, `update`, `delete`), naming the relationship that authorizes a
     change to a DID document rather than one that proves who the signer is
4. Computes
   `msgHash = sha256( sha256(canonicalize(config)) ‖ sha256(canonicalize(op_without_proof)) )`,
   which is what puts `created` and `proofPurpose` inside the signature.
5. Signs with the ID's private key: `sig = ECDSA(secp256k1, priv, msgHash)`, and
   sets `proofValue = base64url(sig)`.
6. Submits via `gatekeeper.createDID(op)` / `updateDID(op)`.

The seed bank's **create** operation is the one exception: it keeps the legacy
`EcdsaSecp256k1Signature2019` proof and the `sha256(canonicalize(op))` payload,
because its DID is the CID of that operation including the proof. Its updates,
and the wallet backup asset, use the suite above like everything else.

---

### 5.2 Checking and repairing DID documents

All three CLIs expose `check-did <did>` and `repair-did <did>`. The argument
can also be a wallet identity name or alias. For example:

```sh
keymaster check-did Alice
keymaster repair-did Alice
# Service-backed CLI:
./scripts/archon-cli.js check-did Alice
./scripts/archon-cli.js repair-did Alice
```

`check-did` performs no document writes. Direct DID inspection works without
owning that DID or having a wallet; names and aliases need the wallet that
holds them. Both TypeScript and Python Keymaster expose the same feature
(`checkDID`/`repairDID`, `check_did`/`repair_did`).

Wallets expose **Repair...** in the identity actions menu and in the
DID viewer. In the standalone clients, use the button under **Identities**,
or enter any agent/asset DID or alias under **Aliases** and choose
**Repair...**. All surfaces use the same dialog:

1. Opening it checks the latest document without submitting an operation.
2. Review the findings and proposed component replacements. Healthy documents
   need no repair; unavailable repairs include an explanation.
3. For an asset with a controller problem, **Check controller DID** inspects
   that agent separately. It does not repair either DID automatically.
4. **Repair DID** explicitly submits the supported repair. The result separates
   acceptance from confirmation; an anchored-registry update may still await
   confirmation. Use **Check DID** again to refresh the status.

Changing the target clears its old report and requires a fresh check before
repair. A failed submission also requires another check. The dialog always
inspects the latest state even if the underlying viewer displays an older
version.

The report contains `did`, `type`, `versionId`, `confirmed`, `issues`,
`changes`, and `canRepair`, with a `reason` when signing authority or
confirmation prevents repair. `issues` entries contain `code`, `message`,
and optionally `relatedDid`. `changes` is the proposed component replacement,
or `null` when there is no applicable repair this wallet can submit.
Unresolvable DIDs return an error; deactivated DIDs report that repair is
unavailable. An empty issues list means **no known applicable problems**.

The first supported repair handles agent operation permissions: missing
`capabilityInvocation` membership for Keymaster's operation-signing method
and dangling references to unpublished methods. Keymaster currently signs
operations with the first verification method. A repair requires the wallet's
usable signing key to match that method and the current document to be
confirmed. It preserves valid permissions, other methods and relationships,
data and registration. It does not grant every published key operation
authority. Only `#fragment` references expand against the document DID;
other method IDs remain distinct, matching Gatekeeper. A non-fragment relative
operation-signing method is reported as unsupported rather than repairable.
Both wallets search their derived keys for the confirmed operation key,
including older keys still retained by the wallet.
Rotation retitles existing operation permissions along with authentication
and assertion references; it does not silently repair omitted permissions.

Assets do not gain signing permissions from their published methods. If an
asset's controller has a problem, the report identifies that agent as
`relatedDid`. It recommends a separate repair only when this wallet can
perform it; otherwise `controller-repair-unavailable` explains why, including
deactivation or unavailable signing authority. No operation is submitted for
an asset with no applicable repair.

`repair-did` is the explicit mutation action. It checks again and signs an
ordinary update against the inspected version. If that version changes while
repair is being prepared or signed, Gatekeeper rejects the stale predecessor;
check the latest document and retry. Its report adds `submitted`:
`false` for a no-op and `true` when Gatekeeper accepts the update. Check
`confirmed` separately: an accepted chain-registry update can still be
pending anchoring. Repeating repair after the changes are present is a no-op.
Unavailable repairs return an error. These wallet tools do not change
Gatekeeper acceptance or enable relationship enforcement under #1156.


## 6. Aliases and addresses

### 6.1 Aliases

An alias is a wallet-local short name for a DID. Aliases are not visible
to the Gatekeeper or to other peers.

| Route | Behavior |
| --- | --- |
| `GET /api/v1/aliases` | `{ "aliases": { "<alias>": "<DID>", ... } }` |
| `POST /api/v1/aliases` | Body: `{ "alias": string, "did": string }`. Returns `{ "ok": boolean }`. |
| `GET /api/v1/aliases/:alias` | `{ "did": string }` or 404. |
| `DELETE /api/v1/aliases/:alias` | `{ "ok": boolean }`. |

Alias names: max length `maxAliasLength` (default 32 chars). Character set
not enforced; clients SHOULD use ASCII identifiers.

### 6.2 Addresses (LUD-16)

An "address" is an external `name@domain` Lightning address (LUD-16) that
the wallet has chosen to track for sending zaps.

Remote names, address discovery, and name-service API requests require public
HTTPS destinations on every redirect hop. The `@didcid/common/net` package export
automatically selects the DNS-protected transport in Node, including third-party
Keymaster embeddings, without constructor configuration. DNS answers are
validated inside the socket lookup, preserving the original Host and TLS
hostname. Browser builds select the portable URL/hostname checks; browser
JavaScript cannot validate or pin DNS/socket destinations.

Python validates all resolved IPv4/IPv6 answers, connects directly to a validated
IP, and keeps the original Host header and TLS certificate hostname. Mixed
public/private or empty DNS answers fail closed. Each redirect is resolved and
validated again; Python's guarded requests ignore environment proxies so a
proxy cannot independently resolve the destination. TLS verification stays on.

| Route | Behavior |
| --- | --- |
| `GET /api/v1/addresses` | `{ "addresses": { "<address>": StoredAddressInfo, ... } }` |
| `GET /api/v1/addresses/:domain` | Returns the **locally stored** current-ID address record for the supplied domain, or `{ "address": null }` if none is stored. It does not resolve LNURL or remote DID anchors. |
| `POST /api/v1/addresses/import` | Fetches `https://<domain>/.well-known/names`, imports any names that already point at the current ID's DID, and returns `{ "addresses": Record<string, AddressInfo> }`. |
| `GET /api/v1/addresses/check/:address` | Probes whether the address is `claimed`/`available`/`unsupported`/`unreachable`. Returns a flat `AddressCheckResult` object: `{ "address": string, "status": ..., "available": boolean, "did": string | null }`. |
| `POST /api/v1/addresses` | Body: `{ "address": string }`. Adds the address to the current ID. |
| `POST /api/v1/addresses/publish` | Body: `{ "address": string, "name"?: string }`. Publishes the address to the identity's DID document. |
| `DELETE /api/v1/addresses/publish` | Body: `{ "name"?: string }`. Removes the published address from the identity's DID document. |
| `DELETE /api/v1/addresses/:address` | Removes the address. |

---

## 7. Asset lifecycle

An "asset" is any DID owned by an agent that is not an agent itself. The
DID type is `asset`, the controller is the owner agent, and the body of
the DID document carries the asset payload.

| Route | Behavior |
| --- | --- |
| `POST /api/v1/assets` | Body: `{ "data": <any JSON>, "options"?: CreateAssetOptions }`. Creates an asset DID owned by the current ID. Returns `{ "did": string }`. |
| `GET /api/v1/assets` | `{ "assets": string[] }` — DIDs the current ID owns. |
| `GET /api/v1/assets/:id` | Resolves the asset; returns `{ "asset": <didDocumentData> }`. |
| `PUT /api/v1/assets/:id` | Body: `{ "data": <JSON> }`. Submits an `update` op replacing the asset data. |
| `POST /api/v1/assets/:id/transfer` | Body: `{ "controller": "<DID>" }`. Reassigns ownership; the previous owner can no longer mutate the asset. |
| `POST /api/v1/assets/:id/clone` | Creates a new asset DID with the same data, owned by the current ID. |

`CreateAssetOptions`:

```jsonc
{
  "registry": "local" | "hyperswarm" | "BTC:..." | undefined,  // see 7.2 Registry selection
  "controller": "<DID>" | undefined,                            // defaults to current ID
  "validUntil": "<RFC 3339>" | undefined,                       // ephemeral expiry
  "alias": string | undefined                                   // also add this alias
}
```

Asset data MUST be valid JSON. `createAsset` itself does not enforce a
size limit; the `maxDataLength` constant (8 KB) only gates inline storage
of encrypted vault-item data.

### 7.1 Owned-list bookkeeping

When an ID creates an asset, its `IDInfo.owned[]` array is appended with
the new DID. When an asset is transferred, the previous owner's `owned[]`
loses the DID and the new owner's `owned[]` gains it (only for IDs in
this wallet — transfers to external DIDs leave the local list shrunk).

`wallet.check` and `wallet.fix` rebuild this bookkeeping by walking every
DID in `owned` and verifying it still resolves with the right controller.

### 7.2 Registry selection

An asset's registry is chosen in this order:

1. `CreateAssetOptions.registry`, when the caller supplies one.
2. The **ephemeral registry** (`hyperswarm`) for short-lived assets the
   Keymaster creates on the caller's behalf — challenges, challenge
   responses, credential offers, poll and ballot notices, and dmail
   notices. Keymaster never *selects* a chain registry for these, but the
   choice is only a default: a caller who supplies `registry` overrides it
   per (1).
3. Otherwise the wallet's default registry (`ARCHON_DEFAULT_REGISTRY`,
   `hyperswarm` when unset).

Any asset carrying `validUntil` — every ephemeral asset, plus any the
caller marks that way — is omitted from `IDInfo.owned[]`, since it will be
garbage-collected when it expires.

Implementations MUST then apply this invariant:

> If the controlling agent is registered on the `local` registry, the
> asset operation MUST also be `local`.

The check is one-directional — a non-`local` agent may own assets on any
registry, including `local` — and applies to asset **creation** only;
Gatekeeper does not re-check the controller's registry on `update` or
`delete`. It exists because Gatekeeper refuses an asset `create` whose
controller resolves to a `local` registration when the operation itself is
not `local` (`Invalid operation: non-local registry=<registry>`; see
Gatekeeper spec [§7.1](../gatekeeper/README.md#71-create), step 4).
Without it, a local-only deployment cannot author challenges or
credentials at all, since its agents can never author the ephemeral assets
those flows depend on.

Implementations MUST enforce this **before signing**, by downgrading the
registry to `local` — including when the caller asked for something else,
because Gatekeeper would refuse that operation outright. Gatekeeper MUST
NOT rewrite the registry itself: `registration.registry` is covered by the
operation proof and by the CID the DID is derived from, so mutating it
server-side would both invalidate the signature and change the DID.

Resolve the controller with `confirm: true`, as Gatekeeper does, so a
pending `change-registry` update cannot let a mismatch through.

Because the controlling agent's registry is what matters — not the
wallet-wide default — this MUST be evaluated per operation against the
agent that signs it. Deriving it from the default registry alone is
insufficient: it misses a `local` agent under a non-`local` default, and
wrongly downgrades a non-`local` agent under a `local` default.

Challenges additionally default to a `validUntil` one hour in the future
when the caller does not supply one.

---

## 8. Encryption envelope

The Keymaster's encrypt/decrypt routes are thin wrappers around JWE
([§4.5](#45-jwe-envelope-encryption)) that store the ciphertext as an
asset DID owned by the sender:

| Route | Behavior |
| --- | --- |
| `POST /api/v1/keys/encrypt/message` | Body: `{ "msg": string, "receiver": "<DID>", "options"?: EncryptOptions }`. Resolves the receiver, JWE-encrypts the UTF-8 message bytes to the receiver's `verificationMethod[0].publicKeyJwk`, creates an asset DID containing the ciphertext envelope, returns `{ "did": string }`. |
| `POST /api/v1/keys/decrypt/message` | Body: `{ "did": string }`. Resolves the asset, locates the receiver's private key in the wallet, decrypts the JWE, returns `{ "message": string }`. |
| `POST /api/v1/keys/encrypt/json` | Same as `encrypt/message` but `JSON.stringify`s the input first. |
| `POST /api/v1/keys/decrypt/json` | Same as `decrypt/message` but `JSON.parse`s the result. |
| `POST /api/v1/keys/sign` | Body: `{ "contents": "<JSON string>" }`. The server parses `contents`, canonicalizes the resulting JSON value, signs it with the current ID's key, and returns `{ "signed": <input with .proof> }`. |
| `POST /api/v1/keys/verify` | Body: `{ "json": <signed JSON> }`. Verifies `json.proof.proofValue`. Returns `{ "ok": boolean }`. |
| `POST /api/v1/keys/rotate` | Generates a new keypair for the current ID, submits an `update` op replacing the verification method. |

`EncryptOptions` extends `CreateAssetOptions`:

```jsonc
{
  // CreateAssetOptions fields plus:
  "encryptForSender": true | false | undefined,   // encrypt twice so sender can re-read later
  "includeHash":      true | false | undefined    // record sha256(plaintext) on the envelope
}
```

The on-asset envelope shape (`didDocumentData`):

```jsonc
{
  "encrypted": {
    "sender":          "<DID>",
    "created":         "<RFC 3339>",
    "cipher_hash":     "<hex>" | null,            // present iff includeHash
    "cipher_sender":   "<JWE>" | null,            // present iff encryptForSender
    "cipher_receiver": "<JWE>"
  }
}
```

`decryptMessage` chooses the ciphertext by sender identity: if the current
ID is the sender and `cipher_sender` is present, it uses `cipher_sender`
(sender re-reading own message); otherwise it uses `cipher_receiver`
(current ID is receiver).

---

## 9. Credentials and challenges

W3C-compliant verifiable credentials, encoded as W3C VC v2 JSON.

```jsonc
VerifiableCredential = {
  "@context": ["https://www.w3.org/ns/credentials/v2", ...],
  "type": ["VerifiableCredential", ...],
  "issuer": "<DID>",
  "validFrom":  "<RFC 3339>",
  "validUntil": "<RFC 3339>" | undefined,
  "credentialSchema": { "id": "<schema DID>", "type": "JsonSchema" },
  "credentialSubject": { "id": "<DID>", ...claims },
  "proof": Proof
}
```

### 9.1 Issuing flow

1. `POST /api/v1/credentials/bind` — `{ "subject": DID, "options"?: { schema, validFrom, validUntil, claims, types } }` → returns the `{ "credential": <unsigned VC> }`.
2. `POST /api/v1/credentials/issued` — `{ "credential": <VC>, "options"?: IssueCredentialsOptions }` → signs (via the issuer ID's key into `proof`), encrypts to the subject (JWE), creates an asset DID, returns `{ "did": string }`.
3. `POST /api/v1/credentials/issued/:did/send` — emits a notice to the subject (see [§11](#11-files-images-dmail-notices)).
4. Subject calls `POST /api/v1/credentials/held` to "accept" — decrypts the JWE, stores DID in `IDInfo.held[]`.

### 9.2 Held / Issued endpoints

| Route | Behavior |
| --- | --- |
| `GET /api/v1/credentials/held` | `{ "held": string[] }` of accepted credential DIDs. |
| `POST /api/v1/credentials/held` | Body: `{ "did": string }`. Accepts/imports a credential. |
| `GET /api/v1/credentials/held/:did` | `{ "credential": VerifiableCredential }`. |
| `DELETE /api/v1/credentials/held/:did` | Removes from `held[]` (does not revoke). |
| `POST /api/v1/credentials/held/:did/publish` | Body: `{ "options"?: { reveal?: boolean } }`. Anchors a stripped (or full, if `reveal=true`) credential onto the holder's DID document. |
| `POST /api/v1/credentials/held/:did/unpublish` | Removes a published credential from the holder's DID document. |
| `GET /api/v1/credentials/issued` | `{ "issued": string[] }` of credentials the current ID has issued. |
| `POST /api/v1/credentials/issued` | Issue (see above). |
| `GET /api/v1/credentials/issued/:did` | `{ "credential": VerifiableCredential }`. |
| `POST /api/v1/credentials/issued/:did` | Body: `{ "credential": VC }`. Update an in-flight issued credential (e.g. rotate claims). |
| `POST /api/v1/credentials/issued/:did/send` | Send/notify the subject. |
| `DELETE /api/v1/credentials/issued/:did` | Revoke (deactivates the asset DID). |

### 9.3 Challenges and responses

A "challenge" is a JSON spec from a verifier asking the holder to present
specific credentials (by schema and optionally by issuer). The
verifier-prover protocol:

| Route | Behavior |
| --- | --- |
| `GET /api/v1/challenge` | Creates a challenge asset using default parameters and returns `{ "did": string }`. There is no separate template-returning HTTP route in the current TS server. |
| `POST /api/v1/challenge` | Body: `{ "challenge"?: Challenge, "options"?: { registry?, validUntil? } }`. Persists the challenge as an asset DID and returns `{ "did": string }`. |
| `POST /api/v1/response` | Body: `{ "challenge": string, "options"?: CreateResponseOptions }`. Holder gathers matching held credentials, builds a `ChallengeResponse`, encrypts to the challenger, and creates a response asset. Returns `{ "did": string }`. |
| `POST /api/v1/response/verify` | Body: `{ "response": string, "options"?: { retries?, delay?, versionTime?, versionSequence? } }`. Verifier decrypts, validates each presented VC's signature against its issuer's key, and returns `{ "verify": ChallengeResponse }`. See [§9.4](#94-historical-response-verification) for the version selectors. |

`Challenge`:

```jsonc
{
  "credentials": [
    { "schema": "<schema DID>", "issuers"?: ["<DID>", ...] }
  ]
}
```

`ChallengeResponse`:

```jsonc
{
  "challenge": "<challenge DID>",
  "credentials": [{ "vc": "<DID of the VC>", "vp": "<DID of the VP envelope>" }],
  "requested": <int>,
  "fulfilled": <int>,
  "match":     <bool>,
  "vps":       <unknown[]>,                     // verified-presentation payloads
  "responder": "<DID>"
}
```

Each presentation (`vp`) is a separate asset that re-encrypts the credential's
exact plaintext to the challenger with `includeHash`, so its `cipher_hash`
equals the credential's. Verification counts a presented credential only when:

1. the credential and presentation both resolve to live encrypted assets
   (a revoked credential or presentation is not counted);
2. both carry a `cipher_hash` and the two are equal, binding the presentation
   to the credential DID's current content;
3. the decrypted presentation has a `type` array and a valid proof by its
   `issuer` — a proof by any other key does not count;
4. the credential lives at the DID presented for it: its signed `id` equals
   that DID, or, for credentials issued before they carried an `id` (#948),
   the issuer controls the credential asset. A holder therefore cannot copy a
   revoked credential to a fresh asset;
5. its `credentialSubject.id` is the responder. Anyone the holder presented a
   credential to, or who read a copy published with `reveal`, could otherwise
   present it as their own;
6. it meets a challenge request: its `credentialSchema` is the request's
   schema and, when the request lists `issuers`, its issuer is among them.

Requests and credentials are paired one to one: each request is met by at
most one credential, and each credential DID meets at most one request. Both
the holder choosing what to present and the verifier checking it find a
pairing that meets as many requests as possible (a maximum bipartite
matching), so the result does not depend on the order credentials are held or
presented. `vps` holds the credentials in that pairing, and `match` is whether
every request is met. `requested` and `fulfilled` are the responder's own
counts, returned as sent.

A challenge can be answered until its `validUntil` (an hour by default).
`createResponse` refuses a challenge that has expired, and `verifyResponse`
reports no match once the challenge has expired at the time of verification:
now, or the `versionTime` given. The response's own creation time is not used,
because its author sets it.

An entry whose `vc` or `vp` is not a DID string is not counted. Python
keymasters before #1300 embedded the credential itself as `vp`; nothing binds
that copy to the credential DID, so such responses do not verify. Responses
default to a one-hour `validUntil`, so these do not persist.

Both ports create and verify this format. `tests/fixtures/response-interop.json`
holds responses each port created and the other verified against a real
Gatekeeper; each unit suite re-verifies the other port's responses from it
(regenerate with `tests/keymaster/generate-response-interop-vectors.mjs`).

### 9.4 Historical response verification

By default `verifyResponse` checks the current state of every DID involved, so
a response that verified before its credential was revoked fails afterward.
The `versionTime` and `versionSequence` options verify the response as it
stood at an earlier point instead, using Gatekeeper's existing historical
resolution.

| Option | Meaning |
| --- | --- |
| `versionTime` | RFC 3339 date-time with an offset (for example `2026-09-01T00:15:00Z`) that sets the verification context. Other date formats, times without an offset, and impossible dates are rejected. The response, its challenge, and each credential and presentation DID — including the documents decrypted during verification — are resolved as of this time. |
| `versionSequence` | Version of the **response** DID to verify. It requires `versionTime`: a response version says nothing about when its references were checked, so `versionTime` still selects the context of the challenge, credential and presentation DIDs, and must not precede the selected response version. |

Historical reads never fall back to current state. A DID created after
`versionTime`, a response version later than `versionTime`, or a
`versionSequence` the response does not have is an `Invalid parameter` error.
Gatekeeper reports `created`, `updated` and `deleted` to the second, and
Keymaster's own checks — whether a DID existed by `versionTime`, and whether the
selected response version precedes it — compare those reported times. A
cutoff inside the same second as a creation or the selected response version
is therefore treated as including it. Gatekeeper applies `versionTime` to each
DID's later updates at full precision.

Proof-key selection is unchanged: each credential signature is still checked
against the issuer's key at the proof's `created` time, and each encrypted
document against its sender's key at the document's creation. Selecting a
credential-status cutoff does not move those.

For chain-registered DIDs, each update's time is its anchoring block's time
once the anchor is imported, so a revocation takes effect at the block that
recorded it. Before the anchor arrives, the revocation's own signed time bounds
it.

A caller-selected `versionTime` describes the verification context. It is not
by itself evidence that an external action — an access grant, a login — happened
then; establishing that timing, and having the relevant chain history
available, remains the caller's responsibility.

```bash
# Current state
keymaster verify-response did:cid:bagaaiera...
# As of a past time
keymaster verify-response did:cid:bagaaiera... --version-time 2026-09-01T00:15:00Z
# Response version 1, with references as of that time
keymaster verify-response did:cid:bagaaiera... -t 2026-09-01T00:15:00Z -s 1
```

```ts
await keymaster.verifyResponse(responseDid, { versionTime: '2026-09-01T00:15:00Z' });
```

```python
keymaster.verify_response(response_did, {"versionTime": "2026-09-01T00:15:00Z"})
```

---

## 10. Groups, schemas, polls, vaults

Each of these is a typed asset whose `didDocumentData` follows a specific
shape.

### 10.1 Groups

```jsonc
{ "version": 2, "members": ["<DID>", ...] }
```

| Route | Behavior |
| --- | --- |
| `POST /api/v1/groups` | `{ "name": string, "options"?: CreateAssetOptions }` → `{ "did": string }`. |
| `GET /api/v1/groups` | `{ "groups": string[] }`. |
| `GET /api/v1/groups/:name` | `{ "group": Group }`. |
| `POST /api/v1/groups/:name/add` | `{ "member": string }` → `{ "ok": boolean }`. |
| `POST /api/v1/groups/:name/remove` | `{ "member": string }` → `{ "ok": boolean }`. |
| `POST /api/v1/groups/:name/test` | `{ "member"?: string }`. Returns `{ "test": boolean }` indicating membership (or whether it is a valid group). |

### 10.2 Schemas

A schema is a JSON Schema document used as a credential template.

| Route | Behavior |
| --- | --- |
| `POST /api/v1/schemas` | `{ "schema"?: <JSON>, "options"?: CreateAssetOptions }` → `{ "did": string }`. |
| `GET /api/v1/schemas` | `{ "schemas": string[] }`. |
| `GET /api/v1/schemas/:id` | `{ "schema": <JSON> }`. |
| `PUT /api/v1/schemas/:id` | `{ "schema": <JSON> }` → `{ "ok": boolean }`. |
| `POST /api/v1/schemas/:id/test` | Returns `{ "test": boolean }`. |
| `POST /api/v1/schemas/:id/template` | Returns `{ "template": <JSON> }` — an empty instance matching the schema. |

### 10.3 Polls

```jsonc
PollConfig = {
  "version": 2,
  "name":        string,
  "description": string,
  "options":     string[],      // 2 to 10 choices
  "deadline":    "<RFC 3339>"   // must be in the future at creation
}
```

A poll is a [vault](#104-vaults) (§10.4); the poll DID is the vault DID and
its owner is the poll owner. It has no separate voter group, ballot list or
poll asset data. Everything lives in the vault's items:

| Vault item | Content |
| --- | --- |
| `poll` | The `PollConfig`, as UTF-8 JSON. A vault is a poll exactly when this item exists. |
| `<ballot key>` | One per voter: the voter's ballot DID, as UTF-8 text. |
| `results` | The published `PollResults`, as UTF-8 JSON. Present only after `publishPoll`. |

- **Voters** are the vault's members: `addPollVoter` / `removePollVoter` /
  `listPollVoters` are `addVaultMember` / `removeVaultMember` /
  `listVaultMembers`, except that `removePollVoter` also calls
  `rotateVaultKey`, so a removed voter cannot read ballots or results added
  later. The owner cannot be a vault member, but may always vote and counts
  as an eligible voter.
- **Ballots.** `votePoll` checks eligibility (the caller is the owner or can
  decrypt the vault), the deadline, and that `vote` is an integer from `0`
  (spoil) to the number of options. It returns the DID of an encrypted asset
  holding `{ "poll": "<poll DID>", "vote": <int> }`, readable by the owner
  and the voter. `sendBallot` delivers the ballot DID to the owner as a
  notice.
- **Filing.** Only the owner files a ballot: `updatePoll` decrypts it,
  checks that the ballot's controller is a voter (or the owner), the
  deadline and the vote range, and stores the ballot DID under the voter's
  ballot key. The ballot key is the vault member ID truncated to
  `maxAliasLength` (default 32) hex characters: SHA-256 of the vault `salt`
  concatenated with the voter DID's method-specific ID (with the whole DID
  for an unversioned vault). A voter who votes again replaces their earlier
  ballot.
- **Results.** The owner's `viewPoll` computes `PollResults` from the filed
  ballots; other voters see the published `results` item, if any.
  `publishPoll` requires the results to be final (deadline passed or every
  eligible voter has voted). By default it removes the per-voter `ballots`
  list before storing the results; `{ "reveal": true }` keeps it.
  `unpublishPoll` deletes the `results` item.

```jsonc
PollResults = {
  "tally":   [{ "vote": int, "option": string, "count": int }],   // vote 0 is "spoil"
  "ballots"?: [{ "voter": "<DID>", "vote": int, "option": string, "received": "<RFC 3339>" }],
  "votes"?:  { "eligible": int, "received": int, "pending": int },
  "final"?:  boolean
}
```

| Route | Behavior |
| --- | --- |
| `GET /api/v1/templates/poll` | `{ "template": PollConfig }` — an example config. |
| `GET /api/v1/polls` | `?owner=<DID>` optional. `{ "polls": string[] }`. |
| `POST /api/v1/polls` | `{ "poll": PollConfig, "options"?: VaultOptions }` → `{ "did": string }`. |
| `GET /api/v1/polls/:poll` | `{ "poll": PollConfig }`. |
| `GET /api/v1/polls/:poll/test` | `{ "test": boolean }`. |
| `GET /api/v1/polls/:poll/view` | `{ "poll": ViewPollResult }`. |
| `POST /api/v1/polls/:poll/send` | Notifies the vault members (not the owner) of the poll. `{ "did": string }` (the notice). |
| `POST /api/v1/polls/:poll/vote` | `{ "vote": int, "options"?: { "registry"?, "validUntil"? } }` → `{ "did": string }` (the ballot). |
| `POST /api/v1/polls/ballot/send` | `{ "ballot": string, "poll": string }` → `{ "did": string }` (the notice). |
| `GET /api/v1/polls/ballot/:did` | `{ "ballot": ViewBallotResult }`. |
| `PUT /api/v1/polls/update` | Owner only. `{ "ballot": string }` → `{ "ok": boolean }`. |
| `POST /api/v1/polls/:poll/publish` | Owner only. `{ "options"?: { "reveal"?: boolean } }` → `{ "ok": boolean }`. |
| `POST /api/v1/polls/:poll/unpublish` | Owner only. `{ "ok": boolean }`. |
| `POST /api/v1/polls/:poll/voters` | `{ "memberId": string }` → `{ "ok": boolean }`. |
| `DELETE /api/v1/polls/:poll/voters/:voter` | `{ "ok": boolean }`. |
| `GET /api/v1/polls/:poll/voters` | `{ "voters": Record<string, …> }`. |

See the
[KeymasterInterface](../../../packages/clients/src/keymaster-types.ts) for
exact method signatures.

### 10.4 Vaults

A vault is an end-to-end-encrypted shared key-value store with multi-member
access. Access control uses per-member ECDH-ES key wrapping.

```jsonc
Vault = {
  "version": <int>,
  "publicJwk": EcdsaJwkPublic,                   // vault's owning public key
  "salt":      "<base64>",
  "config":    "<JWE>",                          // encrypted metadata
  "members":   "<JWE>",                          // encrypted member list
  "keys":      { "<memberDid>": "<JWE-wrapped CEK>" },
  "items":     "<JWE>",                          // encrypted item map
  "sha256":    "<hex>"                           // tamper detection
}
```

| Route | Behavior |
| --- | --- |
| `POST /api/v1/vaults` | `{ "options"?: VaultOptions }` → `{ "did": string }`. |
| `GET /api/v1/vaults/:id` | `{ "vault": Vault }`. |
| `POST /api/v1/vaults/:id/test` | Membership / sanity test. |
| `POST /api/v1/vaults/:id/members` | Add member. |
| `DELETE /api/v1/vaults/:id/members/:member` | Remove member. The member can still read items added later, from an earlier version of the vault, until the key is rotated. |
| `POST /api/v1/vaults/:id/key` | Rotate the vault key (owner only): re-encrypt every item, the item list and the member list to a new key pair, and give the new key to the owner and current members. |
| `GET /api/v1/vaults/:id/members` | `{ "members": string[] }`. |
| `POST /api/v1/vaults/:id/items` | Body: raw `application/octet-stream` bytes. The item name is supplied via the `X-Options` header (JSON, e.g. `{"name":"..."}`). |
| `DELETE /api/v1/vaults/:id/items/:name` | |
| `GET /api/v1/vaults/:id/items` | `{ "items": Record<string, ...> }`. |
| `GET /api/v1/vaults/:id/items/:name` | Returns the binary item (decrypted). |

---

## 11. Files, images, dmail, notices

### 11.1 Files

Binary blobs stored on IPFS via the Gatekeeper, with metadata wrapped as
an asset DID.

| Route | Behavior |
| --- | --- |
| `POST /api/v1/files` | Body: `application/octet-stream` (up to `ARCHON_KEYMASTER_UPLOAD_LIMIT`). Options (`filename`, `contentType`, `bytes`, etc.) are supplied as a JSON string in the `X-Options` header; `bytes` is inferred from `Content-Length` when not provided. Pushes bytes to Gatekeeper `/ipfs/data`, creates asset, returns `{ "did": string }`. |
| `PUT /api/v1/files/:id` | Replace the file under the same DID. |
| `GET /api/v1/files/:id` | `{ "file": FileAsset }` (metadata + base64 of bytes). |
| `POST /api/v1/files/:id/test` | Sanity check. |

### 11.2 Images

Same as files but with image-specific metadata (`width`, `height`).

### 11.3 IPFS passthrough

| Route | Behavior |
| --- | --- |
| `GET /api/v1/ipfs/data/:cid` | Streams the raw bytes from Gatekeeper's IPFS proxy. The Keymaster does NOT expose JSON / text / stream IPFS endpoints — only this byte-level read for clients that already have a CID. |

### 11.4 Dmail (decentralized mail)

Encrypted DM with optional file attachments.

| Route | Behavior |
| --- | --- |
| `POST /api/v1/dmail` | `{ "message": DmailMessage, "options"?: CreateAssetOptions }` → `{ "did": string }`. Creates the asset; does NOT send (no notice yet). |
| `PUT /api/v1/dmail/:id` | Update message content. |
| `DELETE /api/v1/dmail/:id` | Remove from local index. |
| `POST /api/v1/dmail/:id/send` | Notifies recipients (creates notice asset DIDs). |
| `POST /api/v1/dmail/:id/file` | File the message under tags. Body: `{ "tags": string[] }`. |
| `POST /api/v1/dmail/import` | `{ "did": string }` — import a dmail received via notice. |
| `GET /api/v1/dmail` | `{ "dmail": Record<DID, DmailItem> }`. |
| `GET /api/v1/dmail/:id` | `{ "message": DmailMessage }`. |
| `GET /api/v1/dmail/:id/attachments` | `{ "attachments": Record<string, ...> }`. |
| `POST /api/v1/dmail/:id/attachments` | Add an attachment. Body: raw `application/octet-stream` bytes. The attachment name is supplied via the `X-Options` header (JSON, e.g. `{"name":"..."}`). |
| `DELETE /api/v1/dmail/:id/attachments/:name` | |
| `GET /api/v1/dmail/:id/attachments/:name` | Returns the binary attachment. |

### 11.5 Notices

A notice is a small asset DID created by one ID and delivered to one or
more recipients. It points at a payload DID (a credential, dmail, etc.).

```jsonc
NoticeMessage = { "to": ["<DID>", ...], "dids": ["<DID>", ...] }
```

| Route | Behavior |
| --- | --- |
| `POST /api/v1/notices` | `{ "message": NoticeMessage, "options": CreateAssetOptions }` → `{ "did": string }`. |
| `PUT /api/v1/notices/:id` | Update notice content. |
| `POST /api/v1/notices/refresh` | Walk each ID's address book and discover/import any new notices addressed to it. Returns `{ "ok": boolean }`. |

---

## 12. Nostr and Lightning passthrough

### 12.1 Nostr

Each identity can have its own Nostr key. Keymaster uses the stored Nostr key
when one is present, including a key you imported. Otherwise it uses the
identity’s secp256k1 key for signing and NIP-44 encryption.

| Route | Behavior |
| --- | --- |
| `POST /api/v1/nostr` | Body: `{ "id"?: string }`. Derives a Nostr key for the named ID (or current) at the NIP-06 path `m/44'/1237'/<account>'/0/0`, apart from the ID's signing key. Returns `NostrKeys` (flat object: `{ npub, pubkey }`). |
| `DELETE /api/v1/nostr` | Removes Nostr keys from the ID. |
| `POST /api/v1/nostr/import` | Body: `{ "nsec": string, "id"?: string }`. Imports an externally-generated nsec. |
| `POST /api/v1/nostr/nsec` | Body: `{ "id"?: string }`. Returns `{ "nsec": string }` (export). Refused when the ID has no Nostr key. |
| `POST /api/v1/nostr/sign` | Body: `{ "event": NostrEvent, "id"?: string }`. Signs the event (Schnorr / BIP340) and returns the signed `NostrEvent` (flat object) with `id`/`pubkey`/`sig` populated. |
| `POST /api/v1/nostr/nip44/encrypt` | Send `peer`, `plaintext` and optionally `id`. Returns the base64 ciphertext in `result`. |
| `POST /api/v1/nostr/nip44/decrypt` | Send `peer`, `ciphertext` and optionally `id`. Returns the plaintext in `result`. |

`NostrKeys = { npub: <bech32>, pubkey: <hex> }`.
`nsec` is a `bech32`-encoded 32-byte private key with prefix `nsec`.

For [NIP-44 v2](https://github.com/nostr-protocol/nips/blob/master/44.md),
call `nip44Encrypt(peer, plaintext, name?)` or `nip44Decrypt(peer, ciphertext, name?)`
on Keymaster or its TypeScript client. Python uses `nip44_encrypt` and
`nip44_decrypt` with the same argument order. Use the recipient’s public key
to encrypt and the sender’s public key to decrypt. Supply it as 64 lowercase
hex characters. This implementation accepts 1 to 65,535 bytes of UTF-8 text.

Omit the last argument to use the current identity. To select another identity
without switching the current one, pass its local name or DID. The HTTP routes
take that value in the JSON field `id` and require the usual Keymaster admin
credential. Keep the service private. An admin can select any wallet identity.

Verify the event signature and sender before decrypting. These methods only
process the message content. They do not verify or publish events. Keep
plaintext out of request logs and traces.

### 12.2 Lightning

Lightning routes are passthrough: the Keymaster forwards them to the
Drawbridge service, which holds the actual LNbits credentials. The
Drawbridge URL is implicit in the gatekeeper client (it is implemented
as an extension of the gatekeeper client); a compliant Keymaster MUST
reach Lightning functionality via the same `DrawbridgeClient`.

| Route | Behavior |
| --- | --- |
| `POST /api/v1/lightning` | `{ "id"?: string }`. Provisions an LNbits wallet for the ID, stores `LightningConfig` in `IDInfo`. |
| `DELETE /api/v1/lightning` | `{ "id"?: string, "force"?: boolean }`. Without `force`, removes the wallet on this node once its balance reads zero and it has been unpublished (as `POST /lightning/unpublish`); otherwise 400 `Lightning state present`, keeping the keys, including when the balance can't be read or the unpublish fails. `force: true` discards every Lightning wallet the identity holds and tries to unpublish, so it works with the node unreachable; if that attempt fails the service stays published until `POST /lightning/unpublish` is retried. |
| `POST /api/v1/lightning/balance` | Returns `LightningBalance` (flat object). |
| `POST /api/v1/lightning/invoice` | `{ "amount": number, "memo"?: string, "id"?: string }` → `LightningInvoice` (flat object). |
| `POST /api/v1/lightning/pay` | `{ "bolt11": string, "id"?: string }` → `LightningPayment` (flat object). |
| `POST /api/v1/lightning/payment` | `{ "paymentHash": string, "id"?: string }` → `LightningPaymentStatus` (flat object). |
| `POST /api/v1/lightning/decode` | `{ "bolt11": string }` → `DecodedLightningInvoice` (flat object). |
| `POST /api/v1/lightning/publish` | Publishes the ID's invoice key to its DID document (so others can zap by DID). |
| `POST /api/v1/lightning/unpublish` | |
| `POST /api/v1/lightning/zap` | `{ "did": string, "amount": number, "memo"?: string, "id"?: string }` where `did` is the recipient (DID, alias, or LUD-16) and `id` is the optional sender identity. Resolves recipient and pays. |
| `POST /api/v1/lightning/payments` | `{ "payments": LightningPaymentRecord[] }`. |

### 12.3 Cashu

Unlike Lightning, Cashu is not a passthrough: the Keymaster holds the identity's
proofs in the wallet and talks to mints itself, with a journal that lets an
interrupted operation be finished rather than lost. `mint` selects a mint by URL;
it defaults to the node's mint when the identity has it, else to its only mint.
See `docs/plans/cashu-1058.md`.

The node's mint is reached at `<Gatekeeper URL>/cashu`, with the
`ARCHON_GATEKEEPER_API_KEY` credential when one is set, so that Drawbridge does not
count the Keymaster against the public Cashu rate limit. An outside mint is never
sent it. The Keymaster reads at most 1 MiB of a mint's answer, refuses to spend at
a mint with a keyset that charges more than 1000 ppk per input (NUT-02), and
refuses a melt whose fee reserve is more than 5% of the invoice or 10 sats,
whichever is more.

Tokens sent with `/cashu/send-to` follow the
[DID-locked ecash protocol](https://archetech.com/didcomm/cashu/1.0). The general
inbox does not consume them: `POST /didcomm/receive` returns a token message but
leaves it out of what it acknowledges, so only `/cashu/accept` or an explicit ack
removes it.

| Route | Behavior |
| --- | --- |
| `POST /api/v1/cashu` | `{ "id"?: string }`. Adds the node's mint → `CashuMintInfo`. 503 if the node has none. |
| `DELETE /api/v1/cashu` | `{ "force"?: boolean, "id"?: string }`. Removes every mint; refused while holding proofs or open operations unless forced. |
| `POST /api/v1/cashu/mints` | `{ "url": string, "id"?: string }`. Adds an outside mint → `CashuMintInfo`. |
| `DELETE /api/v1/cashu/mints` | `{ "url": string, "force"?: boolean, "id"?: string }`. Removes one mint, with the same refusal. |
| `POST /api/v1/cashu/mints/list` | `{ "mints": CashuMintInfo[] }`. |
| `POST /api/v1/cashu/balance` | `{ "mint"?: string, "id"?: string }` → `CashuBalance`. Contacts no mint. |
| `POST /api/v1/cashu/quote` | `{ "amount": number, "mint"?: string, "id"?: string }` → `CashuMintQuote`, with the BOLT11 invoice to pay. |
| `POST /api/v1/cashu/claim` | `{ "quote": string, "mint"?: string, "id"?: string }` → `CashuClaimResult`. |
| `POST /api/v1/cashu/quotes` | `{ "quotes": CashuQuoteRecord[] }`. Contacts no mint. |
| `POST /api/v1/cashu/melt` | `{ "bolt11": string, "mint"?: string, "id"?: string }` → `CashuMeltResult`. |
| `POST /api/v1/cashu/send` | `{ "amount": number, "mint"?: string, "id"?: string }` → `CashuSendResult`, a `cashuB` token. |
| `POST /api/v1/cashu/receive` | `{ "token": string, "id"?: string }` → `CashuReceiveResult`. The token's mint must already be added. If someone else already spent part of the token, the rest is swapped and `spent` says how much was gone. |
| `POST /api/v1/cashu/check` | `{ "mint"?: string, "id"?: string }` → `CashuCheckResult`, after settling open operations, dropping proofs the mint reports spent, and moving proofs off inactive keysets. |
| `POST /api/v1/cashu/restore` | `{ "mint"?: string, "id"?: string }` → `CashuRestoreResult`, recovering proofs from the mnemonic. |
| `POST /api/v1/cashu/sends` | `{ "sends": CashuSendRecord[] }`. Contacts no mint. |
| `POST /api/v1/cashu/reclaim` | `{ "operationId": string, "id"?: string }` → `CashuReclaimResult`, taking back one unredeemed send: `{ amount, mint }`, plus `redeemed` and `pending` if the recipient redeemed part of it. A refused reclaim leaves the send outstanding. |
| `POST /api/v1/cashu/send-to` | `{ "recipient": string, "amount": number, "memo"?: string, "locktime"?: number, "mint"?: string, "id"?: string }` → `CashuSendToResult`, locking the value to the recipient's key (NUT-11) and delivering it over DIDComm. `recipient` is a DID or alias; `locktime` is in seconds, three days by default and at most seven. Without `mint`, it uses the default mint, as the other Cashu routes do; the recipient adds that mint to claim the token. It refuses before moving any value if the mint lacks NUT-11 or there is no DIDComm route. `delivered: false` with `error` means the token is locked and outstanding but not yet delivered; `POST /cashu/check` sends it again. |
| `POST /api/v1/cashu/messages` | `{ "id"?: string }` → `{ "messages": CashuMessage[] }`: token messages waiting in the DIDComm inbox, and whether each can be redeemed. Contacts no mint. |
| `POST /api/v1/cashu/accept` | `{ "id"?: string }` → `CashuAcceptResult`, redeeming the token messages in the inbox. A message that cannot be redeemed stays in the inbox and is reported in `failed`, unless its token is already spent. |

A mint's refusal and the other Cashu errors are 400. `CashuUnavailableError`, when
a mint cannot be reached, is 503.

---

## 13. Storage backends

Reference implementations: **JSON file** (default), **SQLite**, **Redis**,
**MongoDB**. Selector: `ARCHON_KEYMASTER_DB ∈ { json, sqlite, redis, mongodb }`.

A storage backend implements:

```ts
interface WalletBase {
  saveWallet(wallet: StoredWallet, overwrite?: boolean): Promise<boolean>;
  loadWallet(): Promise<StoredWallet | null>;
  updateWallet(mutator: (wallet: StoredWallet) => void): Promise<void>;
}
```

`updateWallet` MUST be atomic and serialize concurrent callers.
Implementations MAY also wrap the chosen backend in a write-through
in-memory `WalletCache` (enabled via `ARCHON_WALLET_CACHE=true`) to avoid
re-reading the entire wallet on every request.

A save that fails MUST leave the previous wallet readable:

- The JSON backend writes the wallet to a temporary file in the same
  directory, created with mode `0600`, flushes it (`fsync`), renames it over
  `wallet.json`, and then flushes the directory. A failed save removes the
  temporary file.
- The SQLite backend deletes the old row and inserts the new one in one
  transaction.
- `WalletCache` replaces its cached copy only after the save underneath
  succeeds, and its `updateWallet` changes a copy, so a failed save leaves
  the cached wallet unchanged.

### 13.1 Filesystem layout

| Backend | Path |
| --- | --- |
| `json` | `${dataFolder}/wallet.json` (default `data/wallet.json`) |
| `sqlite` | `${dataFolder}/wallet.db` |

The container mounts `./data` at `/app/keymaster/data`.

### 13.2 Wire shape

The stored payload is **always** the JSON-serialized `WalletEncFile`
(see [§3.1](#31-at-rest-encryption)). Backends that store rows/documents
use the wallet's `version` as a discriminator; everything else is opaque
JSON to the storage layer.

---

## 14. Prometheus metrics contract

Exposed at `GET /metrics`.

| Metric | Type | Labels |
| --- | --- | --- |
| `http_requests_total` | counter | `method`, `route`, `status` |
| `http_request_duration_seconds` | histogram (buckets: 0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 2, 5) | `method`, `route`, `status` |
| `wallet_operations_total` | counter | `operation`, `status` |
| `keymaster_wallets_created_total` | counter | — |
| `service_version_info` | gauge | `version`, `commit` |

Plus Prometheus default process metrics (`process_resident_memory_bytes`,
`process_start_time_seconds`, etc.) — implementations SHOULD emit them so
the existing Grafana dashboards keep working.

### 14.1 Route normalization

The `route` label collapses dynamic segments. Required:

```
/did/<id>          -> /did/:id
/ids/<id>          -> /ids/:id
/aliases/<alias>   -> /aliases/:alias
/addresses/check/<x>     -> /addresses/check/:address
/addresses/<x>     -> /addresses/:address
/groups/<name>     -> /groups/:name
/schemas/<id>      -> /schemas/:id
/agents/<id>       -> /agents/:id
/credentials/held/<did>   -> /credentials/held/:did
/credentials/issued/<did> -> /credentials/issued/:did
/assets/<id>       -> /assets/:id
/polls/<p>/voters/<v>     -> /polls/:poll/voters/:voter
/polls/ballot/<did>       -> /polls/ballot/:did
/polls/<p>         -> /polls/:poll
/images/<id>       -> /images/:id
/files/<id>        -> /files/:id
/ipfs/data/<cid>   -> /ipfs/data/:cid
/vaults/<id>/members/<m>  -> /vaults/:id/members/:member
/vaults/<id>/items/<n>    -> /vaults/:id/items/:name
/vaults/<id>       -> /vaults/:id
/dmail/<id>/attachments/<n>  -> /dmail/:id/attachments/:name
/dmail/<id>        -> /dmail/:id
/notices/<id>      -> /notices/:id
```

Unlike the Gatekeeper, the Keymaster TS implementation passes
**`req.path`** to the metric label, which **does not** include the
`/api/v1` prefix in the current version. A new implementation SHOULD
match this for backward compatibility with existing dashboards. (If you
add the `/api/v1` prefix, audit dashboard queries first.)

### 14.2 `wallet_operations_total`

Incremented by the implementation on key wallet-mutation paths
(`createId`, `removeId`, etc.) with `status: "success" | "error"`. The TS
implementation increments this on `createId` only at present; new
implementations MAY cover more operations but MUST NOT remove existing
labels.

---

## 15. Container and runtime contract

### 15.1 Image

- Container exposes port `4226` by default.
- Mounts `./data` at `/app/keymaster/data` (set `ARCHON_DATA_DIR` to
  override).
- `GIT_COMMIT` build arg / env populates the `service_version_info` commit
  label and `/version`. Truncated to 7 chars.

### 15.2 Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `ARCHON_KEYMASTER_PORT` | `4226` | HTTP listen port. |
| `ARCHON_BIND_ADDRESS` | `0.0.0.0` | HTTP bind address. |
| `ARCHON_GATEKEEPER_API_KEY` | unset | Optional `X-Archon-Admin-Key` sent to the configured trusted upstream, including the node's mint at its `/cashu`; a matching Drawbridge key bypasses L402 and the public Cashu and Lightning rate limits. Never defaults to the local admin key. |
| `ARCHON_KEYMASTER_GATEKEEPER_API_KEY` | unset | Compose-only mapping to `ARCHON_GATEKEEPER_API_KEY`; set to `${ARCHON_ADMIN_API_KEY}` only when the upstream is your trusted Drawbridge. |
| `ARCHON_GATEKEEPER_URL` | `http://localhost:4224` | Gatekeeper base URL. |
| `ARCHON_KEYMASTER_GATEKEEPER_URL` | unset | Compose-only override for Keymaster's internal `ARCHON_GATEKEEPER_URL`; set to `http://drawbridge:4222` when server-side DIDComm should use Drawbridge's `/didcomm` gateway. |
| `ARCHON_NODE_ID` | empty | Required. Name of the canonical agent ID this server provisions on startup. |
| `ARCHON_KEYMASTER_DB` | `json` | Storage backend (`json`, `sqlite`, `redis`, `mongodb`). |
| `ARCHON_PASSPHRASE` | empty | Wallet passphrase, and the credential `/login` checks. The same value the CLIs, the lightning scripts and the MCP server read. **Required** — the service refuses to start without it. |
| `ARCHON_ENCRYPTED_PASSPHRASE` | empty | Older name for `ARCHON_PASSPHRASE`, still read. Set only one; the newer name wins. Both set to different values is warned about at startup — see below. |
| `ARCHON_WALLET_CACHE` | `false` | Enables the in-memory write-through cache. |
| `ARCHON_DEFAULT_REGISTRY` | unset (uses `hyperswarm` in code) | Default registry for created DIDs. |
| `ARCHON_KEYMASTER_JSON_LIMIT` | `4mb` | JSON request-body size cap for every route except `PUT /wallet`. Larger bodies get `413`. |
| `ARCHON_KEYMASTER_WALLET_LIMIT` | `32mb` | Body size cap for `PUT /wallet`. Larger bodies get `413`. |
| `ARCHON_KEYMASTER_UPLOAD_LIMIT` | `10mb` | Body cap for `/files`, `/images`, dmail attachments. |
| `ARCHON_ADMIN_API_KEY` | empty | Admin auth header value. |
| `GIT_COMMIT` | `unknown` | Build commit. |
| `PBKDF2_ITERATIONS` | `100000` | PBKDF2 cost for `encryptWithPassphrase`. Values below `100000` are ignored unless `NODE_ENV=test`. **Implementations MUST keep `100000` as the default and the minimum to interop with existing wallets.** |

### 15.3 Startup sequence

> **Where the value comes from.** Under Docker Compose, a variable exported in
> the shell is substituted in preference to the same name in `.env`, so a stale
> `export ARCHON_PASSPHRASE=<old value>` left in a shell profile displaces the
> value in the file with nothing in either file changed — and the wallet then
> refuses to decrypt. An *empty* export does not do this: the reader treats it
> as unset and falls back to `ARCHON_ENCRYPTED_PASSPHRASE`, or startup refuses
> a missing passphrase outright. The same applies to an export of
> `ARCHON_ENCRYPTED_PASSPHRASE` on a deployment that uses the older name.
>
> The service warns at startup when both names hold different values. To find
> out whether this shell is the source, and to ignore the export for one run:
>
> ```
> env | grep -c '^ARCHON_PASSPHRASE='            # 1 means this shell exports it
> env -u ARCHON_PASSPHRASE docker compose up -d  # start without the export
> ```
>
> Substitute `ARCHON_ENCRYPTED_PASSPHRASE` on a deployment using the older name.
> Neither command prints the secret; `docker compose config` would.

1. Validate `ARCHON_ADMIN_API_KEY` and `ARCHON_PASSPHRASE`; exit
   non-zero if either is unset (§2.2).
2. Bind HTTP listener.
3. Connect to Gatekeeper (`waitUntilReady=true`, polling every 5s).
4. Initialize the wallet backend and construct the in-process Keymaster with
   it, the Gatekeeper client, and the cipher implementation.
5. Load the wallet. If the store is empty, provision one: log the warning and
   increment `keymaster_wallets_created_total` (§2.1.1). Any other failure to
   load — an unreadable store, a wrong passphrase — ends the process with a
   non-zero exit rather than leaving a listener with no Keymaster behind it.
6. Run `waitForNodeId()`:
   - `ARCHON_NODE_ID` MUST be set.
   - If the wallet doesn't have an ID with that name, create one
     (`keymaster.createId(ARCHON_NODE_ID)`).
   - Loop until the new ID resolves on the Gatekeeper (10s between polls).
7. Mark `serverReady = true`.

`/api/v1/ready` returns `{ "ready": serverReady }` and MUST return
`{ "ready": false }` until the node ID resolves.

### 15.4 Healthcheck

```
test "$(wget -qO- http://127.0.0.1:4226/api/v1/ready | jq -r .ready)" = "true"
```

(The TS implementation lets the `/ready` body be `{ "ready": true }`
JSON. A simple `grep` for `"ready":true` is also acceptable.)

### 15.5 Graceful shutdown

On `SIGTERM` / `SIGINT`, stop accepting connections, drain in-flight
requests, close the wallet backend, exit. The TS reference uses
`server.close()` then `process.exit(0)`.

---

## 16. Error responses and logging

### 16.1 Error envelope

- 4xx/5xx caught errors return JSON `{ "error": "<message>" }` with the
  appropriate status code. Some legacy paths return `text/plain`
  `Error: <message>` — new implementations SHOULD prefer JSON but MUST
  accept either when consuming responses.
- The unhandled-route fallback (`/api/*`) returns HTTP 404
  `{ "message": "Endpoint not found" }`.

### 16.2 Common errors

| Status | Error string | Meaning |
| --- | --- | --- |
| 401 | `Incorrect passphrase` | `/login` body's passphrase didn't match. |
| 401 | `Unauthorized — send a valid admin API key in the X-Archon-Admin-Key header` | Missing/wrong `X-Archon-Admin-Key`. |
| 404 | `DID not found` | Resolution miss. |
| 500 | `Incorrect passphrase.` | `decryptWalletFromStorage` couldn't decrypt with the configured passphrase. (Note: trailing period; Keymaster wraps the cipher error.) |
| 500 | `<thrown error toString>` | Unhandled exception. |

### 16.3 Status classification

Error status is assigned by the *kind* of failure, not per route:

| Failure | Status |
| --- | --- |
| Bad or invalid input (`InvalidParameterError`, `InvalidDIDError`, `InvalidOperationError`, `KeymasterError`) | 400 |
| Not found — an unknown ID (`UnknownIDError`) or an empty wallet store (`WalletNotFoundError`) | 404 |
| Missing/incorrect passphrase or admin key | 401 / 403 |
| An unavailable upstream service (`LightningUnavailableError`), or a Gatekeeper that cannot be reached (`GatekeeperUnavailableError`) | 503 |
| Gatekeeper did not respond within 30 seconds (`GatekeeperTimeoutError`) | 504 |
| Unexpected fault — IPFS unreachable, any unhandled exception | 500 |

Both services give their Gatekeeper client the same 30-second request timeout,
and both clients raise `GatekeeperTimeoutError` or `GatekeeperUnavailableError`
when no response arrives, so a Gatekeeper outage is reported as such rather than
as an unexplained 500 or a request that never returns.

Both services classify this way: the Python service as of #1107, the TypeScript
service as of #1108. Before #1108 the TypeScript routes hardcoded a status in
each `catch` block, inconsistently — 57 answered 400, 79 answered 500, 22
answered 404 for the same class of error — and a shared `sendError` helper
(`keymaster-error-status.ts`) now replaces those with the classification above.

Two deliberate exceptions to this classification remain:

1. **Resolve-style GETs answer 404.** In the TypeScript service, where the
   not-found semantics are the point of the route, `GET /did/{id}`, `/ids/{id}`,
   `/assets/{id}`, `/groups/{name}`, `/schemas/{id}` and `/dmail/{id}` collapse a
   resolution failure to 404. A Gatekeeper timeout or outage is not collapsed: it
   keeps its 504 or 503, since it is no evidence that the ID is unknown.
   `/aliases/{alias}` answers 404 unconditionally, because it reads only the
   wallet and never calls Gatekeeper. The Python service applies the table above
   to these routes as well, so, for example, an invalid DID there answers 400.
2. **A malformed request body answers 500.** A body that fails JSON parsing
   before reaching the keymaster (e.g. `POST /keys/sign`) surfaces as 500, since
   the parse error is not an Archon error.

One nuance in the not-found row: resolving an explicit `did:` that the gatekeeper
cannot find raises the base `KeymasterError` (→ 400) rather than `UnknownIDError`
(→ 404) at the library level — only an unresolved *name* raises `UnknownIDError`.
The resolve-style routes above paper over this by returning 404 for any
resolution failure; making the library itself distinguish them is future work.

### 16.4 Logging

- One line per HTTP request: morgan's "dev" format
  (`METHOD path status duration-ms - content-length`).
- Errors during wallet save / passphrase decrypt SHOULD log `console.error`
  before the response is sent.
- Startup banner: `Keymaster server v<version> (<commit>) running on
  <addr>:<port>`, `Keymaster server persisting to <db>`, plus the admin-key
  warning if unset.

---

## 17. Test fixtures and reference implementation

### 17.1 Reference

- TypeScript service: [services/keymaster/server/](../../../services/keymaster/server/)
- TypeScript SDK: [packages/keymaster/](../../../packages/keymaster/)
- Cipher primitives: [packages/cipher/](../../../packages/cipher/)
- Image: `ghcr.io/archetech/keymaster`
- HTTP client (any language can mirror this surface):
  [packages/clients/src/keymaster-client.ts](../../../packages/clients/src/keymaster-client.ts)
- Python SDK (parity-tested): [python/keymaster_sdk/](../../../python/keymaster_sdk/)

### 17.2 Conformance tests

| Suite | What it covers |
| --- | --- |
| [tests/keymaster/](../../../tests/keymaster/) | Jest unit tests of the in-process Keymaster class. Many of them mock the Gatekeeper client with `nock` and exercise the full wallet/DID flows. |
| [tests/cli/](../../../tests/cli/) | End-to-end CLI tests that shell into a running CLI container and round-trip through Keymaster → Gatekeeper. Run on every PR by [`docker-build-test.yml`](../../../.github/workflows/docker-build-test.yml). |
| [python/keymaster_sdk/tests/](../../../python/keymaster_sdk/tests/) | Python SDK integration tests against a running Keymaster (via [`python-sdk-tests.yml`](../../../.github/workflows/python-sdk-tests.yml)). A new HTTP-compatible Keymaster MUST pass these. |

### 17.3 Adding a third implementation

Recommended order:

1. **Wallet at-rest format first.** Implement `encryptWithPassphrase`
   and the JWE envelope (§3.1, §3.2, §4.5) and prove you can read a
   `WalletEncFile` produced by the TS implementation.
2. **Crypto primitives next.** Build secp256k1 sign / verify, JWK
   conversion, BIP39, and BIP32 derivation. Verify against the
   `tests/keymaster/` fixtures and the
   [`tests/gatekeeper/proof-vectors.json`](../../../tests/gatekeeper/proof-vectors.json)
   shared with the Gatekeeper.
3. **Wallet backend.** Implement at least the JSON file backend; SQLite,
   Redis, Mongo are optional.
4. **HTTP routes.** Stand up an HTTP server with the
   [§2 contract](#2-http-api-contract) and the route-by-route semantics
   in §5–§12. Use the OpenAPI export at
   [docs/keymaster-api.json](../../keymaster-api.json) as a checklist.
5. **CI.** Add a docker compose flavor and a matrix entry in
   [`docker-build-test.yml`](../../../.github/workflows/docker-build-test.yml)
   so the 27-test CLI suite runs against your image on every PR. (Same
   pattern the Rust Gatekeeper port uses; see
   [docs/services/gatekeeper/README.md §17](../gatekeeper/README.md#17-reference-implementations).)

A new implementation is considered drop-in when it can be substituted into
`docker-compose.yml` and the CLI test suite passes against it.
