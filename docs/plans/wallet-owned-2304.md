# Wallet size: owned assets, backups and saves (#2304)

## Problem

An identity's `owned` list, every asset DID it controls, is kept in the encrypted wallet with the keys. Everything that handles the wallet as one piece gets slower and larger as the list grows. Past roughly 600–700 owned assets, a wallet can no longer be backed up. #2304 has the measurements.

What the code does today:

- **Backups.** `backupWallet` (`packages/keymaster/src/keymaster.ts`) puts the whole wallet, encrypted, into the `data` of one asset creation. `backupId` does the same with an identity's `IDInfo`. Both Gatekeepers refuse an operation over 64 KB (`maxOpBytes`). That limit is part of the protocol, and byte limits keep their historical acceptance (AGENTS.md), so the fix has to make backups smaller rather than raise it.
- **The Keymaster API.** The service parses JSON with `express.json()` and its default 100 KB limit (`services/keymaster/server/src/keymaster-api.ts`), so `PUT /wallet` refuses a large wallet before any route sees it.
- **Saves.** `WalletJson.saveWallet` (`packages/keymaster/src/db/json.ts`) writes `wallet.json` in place with `writeFileSync`. A crash or a full disk part way through leaves a truncated file, and that file holds the encrypted mnemonic. The Python `JsonWalletStore` (`python/keymaster/src/keymaster/wallet_store.py`) already writes a temporary file and renames it, and the SQLite, Redis and MongoDB stores write atomically.
- **Changes.** `addToOwned` and `removeFromOwned` go through `mutateWallet`, which copies, compares, encrypts and saves the whole wallet to change one entry. That costs 204 ms per asset at 12,000 owned assets and 1.7 s at 100,000.

`owned` is not the only list in `IDInfo` that grows with use. `revoking`, `dmail` (tags for each dmail) and `notices` grow too. `owned` is the largest by far in #2304's measurements, and the backup size has to account for the others.

## Goals

These are #2304's "done when" items.

- A wallet with 100,000 owned assets can be backed up and recovered.
- The time to create an asset does not grow with the number already owned.
- An interrupted save leaves the previous wallet intact.
- Existing wallets and backups still load.
- The TypeScript and Python Keymasters behave the same.

## Plan

Three pull requests, each useful without the next.

### 1. Atomic saves and a larger request limit

- `WalletJson.saveWallet` writes the wallet to a temporary file in the same directory, flushes it to disk (`fsync`), and renames it over `wallet.json`, as the Python store does. A failed write leaves the previous file in place. The temporary file is removed on failure.
- Both Keymaster services take `ARCHON_KEYMASTER_JSON_LIMIT`, defaulting to 4 MB like `ARCHON_GATEKEEPER_JSON_LIMIT`. FastAPI sets no body limit of its own, so the Python service enforces the same limit itself and answers 413 above it, as Express does.
- Tests:
  - a save interrupted between writing and renaming (simulated by failing the rename) leaves the old wallet readable;
  - both services accept a 1 MB wallet on `PUT /wallet` and refuse one over the limit with 413.

### 2. Backups without what can be rebuilt

- `backupWallet` and `backupId` leave `owned` out of what they encrypt, and nothing else. Every other field of the wallet and of each `IDInfo` is kept as it is now, including `held`, `revoking`, `cashu`, `cashuInbox`, `lightning`, addresses, Nostr keys, `dmail` tags, `notices` and any custom field, so recovery loses no balance, pending transfer or credential. The shared fixtures include those fields.
- `revoking` stays. It lists assets whose deletion a node has accepted and a chain has not yet anchored. They are no longer in `owned`, and `listRevocations` reports their state from this list, so no controller query can find them. It is small: it holds only deletions waiting to be anchored.
- `held` stays. Its credentials are controlled by their issuers, so a node cannot find them by controller.
- **Recovery rebuilds `owned`.** After `recoverWallet` or `recoverId`, each identity's `owned` is filled with what the Gatekeeper finds that the identity controls, using the rules the wallet keeps for `owned` today:
  - only DIDs whose registration `type` is `asset`; agents that name the identity as controller are not assets;
  - none with a `validUntil`, since those are garbage-collected and `createAsset` never adds them;
  - none that are deactivated, since `revokeDID` removes them and `fixWallet` drops them;
  - none in the recovered `revoking` list, since a deletion waiting to be anchored has already left `owned`. This needs a way to ask the Gatekeeper for them:
  - **Chosen:** both Gatekeepers index each DID's `didDocument.controller` beside the search index, and answer a query for the DIDs a controller controls. Today the search index covers only `didDocumentData`. The answer is paged, with a limit and a cursor: one controller can have 100,000 assets, which would not fit in one response under the JSON limit. Recovery reads the pages one at a time and adds each to the list. Parity tests cover several pages. A controller is public in every DID document, so the index reveals nothing new. Both ports change together, with parity vectors and documentation in `docs/services/gatekeeper/README.md`.
    - The index is a map from controller to the DIDs it controls. It is updated wherever the search index is updated on a history write, and built from the replay snapshot at startup, as the search index is. It costs about one DID of memory per DID held.
    - The read is public and paged, ordered by DID, with the last DID of a page as the cursor for the next. An asset created or transferred to the identity while recovery pages through may be missed. `fixWallet` adds it later, as it already adds assets the node had not synced. Recovery does not need a snapshot of the index.
    - Making it public reveals nothing a caller cannot already find. Every DID document names its controller, a node's DID list (`POST /api/v1/dids/`) and its exports are public, and Hyperswarm gives every peer every operation. The index makes the lookup cheap rather than possible. Through Drawbridge it is priced and rate-limited like the other reads, and the Keymaster's recovery uses no credential for it. Drawbridge forwards it. Both ports run shared vectors, and `docs/services/gatekeeper/README.md` documents it. It lands in its own pull request before step 2.
    - Other uses: `checkWallet` and `fixWallet` can check `owned` against it, and Memepool can find what it holds without searching by author (`heldFor`).
  - **Rejected:** the Keymaster lists every DID the Gatekeeper holds (`POST /api/v1/dids/`) and resolves each one.
    - That listing is not paged, so a node with about 250,000 DIDs returns all of them in one response, and the Keymaster then resolves each to find the few it controls.
    - Through Drawbridge the listing is behind its authorization middleware, which charges when L402 is on. So a Keymaster using another node's Drawbridge would pay to download the whole node.
    - It fails on exactly the large nodes and busy wallets this plan is for. It is acceptable only as a one-time recovery.
  - Either way, a node lists only assets it holds. Recovery on a node that has not yet synced the assets finds fewer, and `fixWallet` can fill in the rest later.
  - **Privacy.** Asking a Gatekeeper which DIDs an identity controls tells its operator which identity is recovering. Controllers are public in every DID document, so the answer reveals nothing new, but the question links this client to that identity. Recovery therefore asks the Gatekeeper the Keymaster is configured with, normally the node's own. The documentation says that recovering through another operator's Gatekeeper discloses this once, at recovery. That is unlike listing assets from a remote Gatekeeper, which would disclose it every time (see below).
- **Backups that are still too large.** A backup that still exceeds 64 KB, for example from many dmail tags, fails with an error that says which part is large, not `Invalid operation: size`. #2304 says nothing warns a user as the limit approaches, and this fixes that.
- **Old backups.** A backup that includes `owned` keeps what it can still vouch for. Each DID in its list that the node can resolve passes the same rules as the Gatekeeper's answer: it must still be controlled by the identity, be an asset, have no `validUntil` and not be deactivated. So an asset transferred away after the backup is not brought back. A DID the node cannot resolve yet is kept, so assets the node has not synced are not lost.
- **Python.** The Python Keymaster changes in the same pull request, with shared fixtures for what a backup contains.
- Tests:
  - a wallet with 100,000 owned assets backs up within 64 KB;
  - recovery rebuilds `owned` from the Gatekeeper over several pages, without deactivated, expiring or revoking assets;
  - an old backup that includes `owned` still restores;
  - a backup over the limit names the cause.

### 3. Owned assets outside the wallet

- `owned` moves to a store of its own beside the wallet, in each wallet backend (JSON, in-memory JSON, SQLite, Redis, MongoDB, the browser's `localStorage` used by the standalone clients (`WalletWeb`), Chrome extension storage, cache). Adding or removing one DID writes one entry, not the whole wallet, so `addToOwned` and `removeFromOwned` stop going through `mutateWallet`.
- **The list stays encrypted.** It links assets to an identity, and the wallet's own encryption protects it today. A wallet can hold several identities, so each entry belongs to one:
  - its key is a keyed hash of the identity's DID followed by a keyed hash of the identity and asset DIDs together;
  - its value is the identity and asset DIDs, encrypted with authentication.
  - The keys come from the wallet's seed. Listing one identity's assets reads the entries under its prefix.
  - The backend shows neither the DIDs nor which identity owns them, only how many entries each anonymous identity has. The keys come from the seed, not the passphrase, so `changePassphrase` keeps working unchanged in both Keymasters and needs no re-encryption of the store.
- **Migration.** On first load, a wallet that still holds `owned` lists moves them to the new store and saves the wallet without them, as version 3.
  - The store is written first, every entry, and the wallet is saved only after that succeeds.
  - Writing an entry that already exists changes nothing, so the move can be repeated. If the store write fails, the wallet is unchanged. If the process stops after the store write and before the wallet save, the wallet is still version 2 with its lists, and the next load moves them again.
  - A version 3 wallet is therefore never saved before its entries are in the store.
  - Both Keymasters refuse any wallet version other than 2 today, so an older Keymaster refuses a migrated wallet with "Unsupported wallet version" instead of opening it and starting a new `owned` list beside the store. The release notes must say this.
- **The store has one namespace per seed.** Every entry key starts with a keyed hash derived from the wallet's seed. A wallet reads and writes only its own namespace, so entries written under another seed are never mixed in, and the saved wallet decides which namespace is live.
- **Recovery.**
  - `recoverWallet` with a different seed writes the rebuilt lists (the Gatekeeper's answer plus what an old backup can still vouch for) into the recovered seed's namespace, then saves the recovered wallet, then removes the old namespace.
    - If it stops before the wallet is saved, the old wallet still reads its own untouched namespace, and the half-written one is unused.
    - If it stops after, the old namespace is left over. On every load the store lists the namespaces it holds (each backend can list its keys by prefix) and removes every one but the wallet's own, so the leftover goes then. No step leaves a wallet without its list.
  - `recoverWallet` with the same seed uses the wallet's own namespace and handles each identity as `recoverId` does. It removes no namespace.
  - `recoverId` keeps the seed. It adds the rebuilt entries for that identity, saves the wallet, and then removes the identity's entries that are not in the rebuilt list. An interruption leaves extra entries at most, which `fixWallet` drops.
- **Callers.** Everything that reads or changes `owned` uses the store: `listAssets`, `listIssued`, `checkWallet`, `fixWallet`, asset transfer and grant revocation, in both Keymasters, plus the Python `wallet_store.py` backends.
- Tests:
  - creating an asset takes the same time with 100 and 100,000 owned;
  - migration moves the lists and leaves a wallet without them, and a migration interrupted after the store write (the wallet save fails) loads as version 2 and completes on the next load;
  - in a wallet with two identities, each lists, transfers and revokes only its own assets;
  - every backend passes the same store tests in both ports;
  - after `changePassphrase`, the owned list still reads;
  - an older wallet version check refuses a version 3 wallet;
  - `recoverWallet` with a different seed, interrupted before and after the wallet save, leaves a wallet that reads a complete list, and stale namespaces are removed on the next load;
  - `recoverWallet` with the same seed keeps its namespace and its entries;
  - an old backup's DID that was transferred away is not restored, and one the node cannot resolve is kept;
  - the backend's stored keys and values contain no asset DID.

## Not in this plan

- Raising `maxOpBytes`, or splitting a backup across several operations.
- Keeping a backup's content in IPFS with only its CID in the operation. A backup is for when the node that held the wallet is lost, and IPFS content is held only where it is pinned, which is usually that node. The operation is gossiped to other nodes; its IPFS content is not.
- Listing assets from the Gatekeeper instead of keeping a local list. Every listing would tell a remote Gatekeeper's operator which identity is asking, where the local list never does and recovery does so once.

