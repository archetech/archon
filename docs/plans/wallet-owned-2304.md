# Wallet size: owned assets, backups and saves (#2304)

## Problem

An identity's `owned` list, every asset DID it controls, is kept in the encrypted wallet with the keys. Everything that handles the wallet as one piece gets slower and larger as the list grows. Past roughly 600–700 owned assets, a wallet can no longer be backed up. #2304 has the measurements.

What the code does today:

- **Backups.** `backupWallet` (`packages/keymaster/src/keymaster.ts`) puts the whole wallet, encrypted, into the `data` of one asset creation, and `backupId` does the same with an identity's `IDInfo`.
  - Both Gatekeepers refuse an operation over 64 KB (`maxOpBytes`).
  - That limit is part of the protocol, and byte limits keep their historical acceptance (AGENTS.md), so the fix has to make backups smaller rather than raise it.
- **The Keymaster API.** The service parses JSON with `express.json()` and its default 100 KB limit (`services/keymaster/server/src/keymaster-api.ts`), so `PUT /wallet` refuses a large wallet before any route sees it. FastAPI sets no limit of its own, so the Python service accepts any size.
- **Saves.** The TypeScript stores do not all save atomically:
  - `WalletJson.saveWallet` (`packages/keymaster/src/db/json.ts`) writes `wallet.json` in place with `writeFileSync`, so a crash or a full disk part way through leaves a truncated file.
  - `WalletSQLite.saveWallet` (`packages/keymaster/src/db/sqlite.ts`) runs `DELETE FROM wallet` and then a separate `INSERT`, outside a transaction, so a crash between them leaves no wallet.
  - Either way the encrypted mnemonic is lost with the wallet.
  - The Python JSON store writes a temporary file and renames it, and Python's `sqlite3` keeps the delete and insert in one transaction until its `commit`.
- **Changes.** `addToOwned` and `removeFromOwned` go through `mutateWallet`, which copies, compares, encrypts and saves the whole wallet to change one entry. That costs 204 ms per asset at 12,000 owned assets and 1.7 s at 100,000.

`owned` is not the only list in `IDInfo` that grows with use. `revoking`, `dmail` (tags for each dmail) and `notices` grow too. `owned` is by far the largest in #2304's measurements.

## Goals

These are #2304's "done when" items.

- An interrupted save leaves the previous wallet intact.
- A wallet with 100,000 owned assets can be backed up and recovered.
- The time to create an asset does not grow with the number already owned.
- Existing wallets and backups still load.
- The TypeScript and Python Keymasters behave the same.

Three steps, each useful without the next. Step 3 depends on step 2's controller index.

## Step 1: atomic saves and a request limit

- **JSON.** `WalletJson.saveWallet` writes the wallet to a temporary file in the same directory, flushes it to disk (`fsync`), and renames it over `wallet.json`. A failed write leaves the previous file in place, and the temporary file is removed.
  - The Python `JsonWalletStore` already renames, but does not flush, so it gains the `fsync` too.
  - In both ports the temporary file is created with mode 0600, so the wallet is never readable by others, even for a moment.
- **SQLite.** `WalletSQLite.saveWallet` runs its delete and insert in one transaction.
- **Request limit.** Both Keymaster services take `ARCHON_KEYMASTER_JSON_LIMIT`, defaulting to 4 MB like `ARCHON_GATEKEEPER_JSON_LIMIT`. The Python service enforces it itself and answers 413 above it, as Express does.
- Tests:
  - a JSON save that fails at the rename, and a SQLite save that fails at the insert, both leave the old wallet readable;
  - both services accept a 1 MB wallet on `PUT /wallet` and refuse one over the limit with 413.

## Step 2: backups without `owned`, rebuilt on recovery

### The controller index

This lands first, in its own pull request.

- **What it holds.** Both Gatekeepers keep a map from a controller to the DIDs it controls.
  - Only assets have a controller: both Gatekeepers refuse an agent that names one. So every entry is an asset.
  - The index leaves out deactivated DIDs and DIDs whose registration has a `validUntil`, which are the rules the wallet keeps for `owned`. `createAsset` never adds an asset with `validUntil`, and `revokeDID` and `fixWallet` remove deactivated ones. The Keymaster can take the answer as it is, without resolving each DID.
  - It is updated wherever the search index is updated on a history write, and built from the replay snapshot at startup, as the search index is.
  - It costs about one DID of memory per DID held.
- **The read.**
  - It is public and paged, ordered by DID, with the last DID of a page as the cursor for the next.
  - Drawbridge forwards it and prices it as a resolution (`resolveDID`) for each page.
  - Both ports run shared vectors, and `docs/services/gatekeeper/README.md` documents it.
- **What it reveals.** Making it public reveals nothing a caller cannot already find. Every DID document names its controller, a node's DID list (`POST /api/v1/dids/`) and its exports are public, and Hyperswarm gives every peer every operation. The index makes the lookup cheap rather than possible.
- **Why not scan instead.** The alternative was for the Keymaster to list every DID the Gatekeeper holds and resolve each one. That listing is not paged, and through Drawbridge it is behind authorization that charges when L402 is on, so it fails on exactly the large nodes and busy wallets this plan is for.

### Backups

- `backupWallet` and `backupId` leave `owned` out of what they encrypt, and nothing else. Every other field of the wallet and of each `IDInfo` is kept as it is now, including `held`, `revoking`, `cashu`, `cashuInbox`, `lightning`, addresses, Nostr keys, `dmail` tags, `notices` and any custom field. The shared fixtures include those fields.
- `held` stays because its credentials are controlled by their issuers. `revoking` stays because those assets have already left `owned`, `listRevocations` reads them from it, and the index does not list them.
- A backup that still exceeds 64 KB, for example from many dmail tags, fails with an error that names the field that is large, not `Invalid operation: size`.
- `checkWallet` also reports the size a backup would have against the limit, so a user can see it approaching before a backup fails.

### Recovery

`recoverWallet` keeps the current seed, as it does today: it re-encrypts the current mnemonic into the recovered wallet. `recoverId` restores one identity. Both then rebuild `owned` for each identity they restore:

- The Keymaster reads the controller index for the identity, page by page, using the Gatekeeper it is configured with, normally the node's own. Asking links this client to the identity for that operator. That happens once, at recovery, and the documentation says so.
- An old backup that includes `owned` keeps what it can still vouch for:
  - each DID in its list that the node can resolve must pass the index's rules: still controlled by the identity, not deactivated, no `validUntil`;
  - a DID the node cannot resolve yet is kept, so assets the node has not synced are not lost.
- The rebuilt list is the union of the two.
- **Order and failure.**
  - Recovery restores everything else first: keys, names, Cashu and Lightning state.
  - If the index cannot be read (the Gatekeeper lacks the route, or a page fails), recovery still restores the wallet, keeps what the backup's list provides, and reports that `owned` is incomplete.
  - Today the TypeScript `recoverWallet` catches every error and returns the current wallet unchanged. A failed rebuild must not take that path, or recovery would appear to succeed while doing nothing.
- **Concurrent changes.** An asset created or transferred to the identity while recovery pages through can be missed. `fixWallet` finds it later.

### `fixWallet`

- Today `fixWallet` only removes: it drops any owned DID that is deactivated, and any that fails to resolve.
- After this step:
  - it also reads the controller index for each identity and adds assets missing from `owned`;
  - it drops a DID that is deactivated or now controlled by another identity;
  - it keeps one that fails to resolve, because after a recovery that usually means the node has not synced it yet.
- If the index cannot be read, `fixWallet` adds nothing, does the rest, and reports that `owned` may be incomplete.
- `checkWallet` counts owned DIDs that fail to resolve apart from invalid ones, since `fixWallet` now keeps them.

### Python

The Python Keymaster makes the same changes in the same pull request, with shared fixtures for what a backup contains and what recovery rebuilds.

### Tests

- A wallet with 100,000 owned assets backs up within 64 KB.
- Recovery rebuilds `owned` from the index over several pages, without deactivated or expiring assets.
- An old backup's DID that was transferred away is not restored, and one the node cannot resolve is kept.
- Recovery against a Gatekeeper without the index restores the wallet and reports `owned` as incomplete.
- A backup over the limit names the cause, and `checkWallet` reports the size.
- `fixWallet` adds a missing asset, drops one transferred away and keeps one that does not resolve.
- In both services, the index answers with several pages, the cursor order is stable, and the parity vectors match.

## Step 3: `owned` outside the wallet

`owned` moves out of the wallet into a store of its own, so adding or removing one asset writes one entry, not the whole wallet. `addToOwned` and `removeFromOwned` stop going through `mutateWallet`.

### The rule: the list follows the wallet

The store belongs to the wallet beside it and is replaced whenever the wallet is replaced. Whenever a wallet arrives with `owned` lists in it, it is first saved as it is, lists included. The store then takes the lists by the same migration that converts an existing wallet (below). So there is one write path, and its crash behaviour is tested once.

- **Migration.** A wallet that holds `owned` lists, whether an existing wallet on first load or one just saved with its lists, is migrated:
  - every entry is written to the store, then the wallet is saved without its lists, as version 3;
  - writing an entry that already exists changes nothing, so a migration that stops part way is simply repeated on the next load: the wallet still holds its lists until the store has them all;
  - both Keymasters refuse any wallet version other than 2 today, so an older Keymaster refuses a version 3 wallet with "Unsupported wallet version" instead of opening it and starting a new list beside the store. The release notes say so.
- **Which wallet a store belongs to.** The store records a fingerprint of the wallet's seed, a keyed hash under a key derived from the seed.
  - When a wallet loads and the store's fingerprint is another seed's, or the store has none, the store is stale: it is emptied and given the wallet's fingerprint before anything is migrated into it.
  - Entries written for another seed are never read.
- **Every way a wallet is replaced** goes through this rule:
  - `saveWallet` (`PUT /wallet`, `restore-wallet-file`, uploads in the wallets and standalone clients);
  - `newWallet(mnemonic, overwrite)`;
  - `recoverWallet`.
  - A wallet from another seed empties the store by the fingerprint check. The same seed keeps it.
  - A replaced wallet takes its list with it, as it does today, where the list is inside the wallet. Whoever wants the old wallet back keeps an export of it.
- **Exports carry the list.** Everything that hands out a wallet adds each identity's `owned` from the store to the copy it gives out: `loadWallet` (which `GET /wallet` returns), `exportEncryptedWallet`, and downloads in the wallets and standalone clients. An export restores elsewhere with its list, through `saveWallet` and migration as above. Backups still leave `owned` out (step 2).
- **Recovery.**
  - `recoverWallet` keeps the seed, so it keeps the store.
  - For each identity it restores, and in `recoverId`, it adds the rebuilt list (step 2) to the store, saves the wallet, and then removes that identity's entries that are not in the rebuilt list.
  - An interruption leaves extra entries at most, and `fixWallet` drops them.

### Entries and encryption

The list links assets to an identity, and the wallet's encryption protects it today. The store protects it the same way.

- **Keys.** All keys are derived from the wallet's seed, with a separate label for each use. They are not derived from the passphrase, so `changePassphrase` needs no change and re-encrypts nothing.
- **Entries.** Each entry belongs to one identity, since a wallet can hold several. Its key is a keyed hash of the identity's DID followed by a keyed hash of the identity and asset DIDs together. Its value is the two DIDs, encrypted with authentication.
- **Listing.** Listing an identity's assets reads the entries under its prefix.
- **What the backend shows.** Neither DID, only how many entries each anonymous identity has.

### Backends

- **SQLite, Redis and MongoDB** keep entries as rows or keys beside the wallet and write one at a time.
- **The JSON backend** keeps the wallet in one file, which is rewritten whole. Its entries go to a second file beside it, `wallet-owned.log`:
  - each addition or removal appends one encrypted record and flushes it;
  - when removed records outnumber live ones, the file is rewritten without them, through a temporary file and a rename as in step 1;
  - a record cut short by a crash is ignored when the file is read;
  - so a change costs one append, and a rewrite happens only when the file has doubled in size.
- **In-memory JSON, `WalletWeb` and Chrome extension storage** (`localStorage` and `chrome.storage`, used by the standalone clients and the browser extension) keep entries under one key each, beside the wallet's key.
- **The cache backend** passes entries through to the backend it wraps.
- **Python** has the same stores in `wallet_store.py`. Both ports read each other's stores, as they read each other's wallets today, and shared fixtures check it.

### Callers

Everything that reads or changes `owned` uses the store, in both Keymasters: `listAssets`, `listIssued`, `checkWallet`, `fixWallet`, asset transfer and grant revocation.

### Tests

- Creating an asset takes the same time with 100 and 100,000 owned.
- Migration moves the lists and leaves a version 3 wallet. A migration whose wallet save fails loads as version 2 and completes on the next load.
- An older version check refuses a version 3 wallet.
- `saveWallet` and `newWallet` with another seed empty the store, and with the same seed keep it. A store with another seed's fingerprint is emptied on load.
- An export includes each identity's `owned`, and restores elsewhere with it.
- In a wallet with two identities, each lists, transfers and revokes only its own assets.
- After `changePassphrase`, the list still reads.
- No stored key or value contains an asset DID.
- The JSON log ignores a truncated last record and is rewritten when removals outnumber entries.
- Every backend passes the same store tests in both ports, and each port reads the other's stores.

## Not in this plan

- Raising `maxOpBytes`, or splitting a backup across several operations.
- Keeping a backup's content in IPFS with only its CID in the operation. A backup is for when the node that held the wallet is lost, and IPFS content is held only where it is pinned, which is usually that node. The operation is gossiped to other nodes; its IPFS content is not.
- Listing assets from the Gatekeeper instead of keeping a local list. Every listing would tell a remote Gatekeeper's operator which identity is asking, where the local list never does and recovery does so once.
