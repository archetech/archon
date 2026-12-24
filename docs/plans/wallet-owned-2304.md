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
  - After the rename, both ports also flush the directory (`fsync` on its descriptor), so that after a power loss the new name survives as well as the new contents.
- **SQLite.** `WalletSQLite.saveWallet` runs its delete and insert in one transaction.
- **Cache.** `WalletCache` keeps its cached copy equal to the wallet on disk.
  - `saveWallet` replaces the copy only after the save underneath succeeds. Today it replaces it first.
  - `updateWallet` (inherited from `AbstractBase`) changes a clone and saves that, so a failed save leaves the cached object as it was. Today it changes the cached object in place before saving.
- **Request limit.** Both Keymaster services take `ARCHON_KEYMASTER_JSON_LIMIT`, defaulting to 4 MB like `ARCHON_GATEKEEPER_JSON_LIMIT`. The Python service enforces it itself and answers 413 above it, as Express does.
- Tests:
  - a JSON save that fails at the rename, and a SQLite save that fails at the insert, both leave the old wallet readable;
  - a failed save, and a failed `updateWallet` or Keymaster mutation, through `WalletCache` leave the cache holding the old wallet;
  - both services accept a 1 MB wallet on `PUT /wallet` and refuse one over the limit with 413.

## Step 2: backups without `owned`, rebuilt on recovery

### The controller index

This lands first, in its own pull request.

- **What it holds.** Both Gatekeepers keep a map from a controller to the DIDs it controls.
  - It lists only DIDs whose registration `type` is `asset`. An agent's resolved document can name the agent itself as `controller` (agents are self-controlled), so a controller alone does not make a DID an asset. The parity vectors include a self-controlled agent that the index leaves out.
  - The index leaves out deactivated DIDs and DIDs whose registration has a `validUntil`, which are the rules the wallet keeps for `owned`.
  - `transferAsset` and `transfer_asset` follow the same rule, as `createAsset` does: today they add a transferred asset to `owned` even when it has a `validUntil`. After this step they do not, so no wallet records an asset the index would drop. Expiring assets already in a wallet's list are removed by `fixWallet` once they are garbage-collected, and a rebuild leaves them out sooner. A regression test transfers an expiring asset. `createAsset` never adds an asset with `validUntil`, and `revokeDID` and `fixWallet` remove deactivated ones. The Keymaster can take the answer as it is, without resolving each DID.
  - It is updated wherever the search index is updated on a history write, and built from the replay snapshot at startup, as the search index is.
  - It costs about one DID of memory per DID held.
- **The read.**
  - It is public and paged, ordered by DID, with the last DID of a page as the cursor for the next.
  - Drawbridge forwards it and prices it as a resolution (`resolveDID`) for each page.
  - Both ports run shared vectors, and `docs/services/gatekeeper/README.md` documents it.
- **What it reveals.** Making it public reveals nothing a caller cannot already find. Every DID document names its controller, a node's DID list (`POST /api/v1/dids/`) and its exports are public, and Hyperswarm gives every peer every operation. The index makes the lookup cheap rather than possible.
- **Why not scan instead.** The alternative was for the Keymaster to list every DID the Gatekeeper holds and resolve each one. That listing is not paged, and through Drawbridge it is behind authorization that charges when L402 is on, so it fails on exactly the large nodes and busy wallets this plan is for.

### Backups

- **A new backup field.** A backup made by this step is stored under a new field in the backup asset's data, `backupV2` in place of `backup`.
  - Released Keymasters read only `backup`, so they refuse such a backup as missing instead of restoring it with an empty list and starting a new one.
  - Keymasters with this step read both: `backup` restores as before, `backupV2` rebuilds `owned` as below.
  - The seed bank's `wallet` and an identity's `backupStore` keep pointing to the newest backup asset, whichever field it uses.
- `backupWallet` and `backupId` leave `owned` out of what they encrypt, and nothing else. They serialize a copy without it and never delete the field from the live wallet or `IDInfo`, which `fetchIdInfo` returns as the cached object. A test checks that making a backup leaves the live wallet unchanged.
- The rest of each `IDInfo` is kept as it is now. Every other field of the wallet and of each `IDInfo` is kept as it is now, including `held`, `revoking`, `cashu`, `cashuInbox`, `lightning`, addresses, Nostr keys, `dmail` tags, `notices` and any custom field. The shared fixtures include those fields.
- `held` stays because its credentials are controlled by their issuers. `revoking` stays because those assets have already left `owned`, `listRevocations` reads them from it, and the index does not list them.
- A backup that still exceeds 64 KB, for example from many dmail tags, fails with an error that names the field that is large, not `Invalid operation: size`.
- `checkWallet` also reports the size a backup would have against the limit, so a user can see it approaching before a backup fails.

### Recovery

`recoverWallet` keeps the current seed, as it does today: it re-encrypts the current mnemonic into the recovered wallet. `recoverId` restores one identity. Both then rebuild `owned` for each identity they restore:

- The Keymaster reads the controller index for the identity, page by page, using the Gatekeeper it is configured with, normally the node's own. Asking links this client to the identity for that operator. That happens once, at recovery, and the documentation says so.
- **The current list.** In this step `owned` is still in the wallet, and recovery replaces the wallet with the backup, which has none. For each identity the backup restores, matched by `IDInfo.did`, the current wallet's list is kept as a source, under the same rules as an old backup's list. An identity's list therefore never shrinks because the index could not be read during recovery.
- An old backup that includes `owned` keeps what it can still vouch for:
  - each DID in its list that the node can resolve must pass the index's rules: still controlled by the identity, not deactivated, no `validUntil`;
  - a DID the node cannot resolve yet is kept, so assets the node has not synced are not lost.
- The rebuilt list is the union of the three, without any DID in the identity's `revoking` list, for the same reason as in `fixWallet` below.
- **Order and failure.**
  - Recovery restores everything else first: keys, names, Cashu and Lightning state.
  - If the index cannot be read (the Gatekeeper lacks the route, or a page fails), recovery still restores the wallet and keeps what the backup's list provides.
  - It records each such identity's DID in the wallet's `ownedIncomplete` list, which `fixWallet` empties once it has read the whole index for that identity. In step 3 this list stays in the wallet as the record of which identities are incomplete. The store's own flag only says whether the store belongs to the wallet and holds its lists. Exports carry `ownedIncomplete`.
  - **How it is reported:**
    - `recoverWallet` and `recoverId` keep their return values;
    - their HTTP routes add `ownedIncomplete` to the response;
    - the CLI's recovery commands print a warning naming the identities;
    - `checkWallet` reports the list;
    - the same in the Python Keymaster and service.
  - Today the TypeScript `recoverWallet` catches every error and returns the current wallet unchanged. A failed rebuild must not take that path, or recovery would appear to succeed while doing nothing.
- **Concurrent changes.** An asset created or transferred to the identity while recovery pages through can be missed. `fixWallet` finds it later.

### `fixWallet`

- Today `fixWallet` only removes, and it treats any resolution error as a reason to:
  - remove an identity, unless it holds Cashu state or Lightning keys;
  - remove a held DID or an alias;
  - remove an owned DID.
  - With a Gatekeeper that refuses connections, an identity, its held DID and its alias are all removed and stay gone. The plan makes `fixWallet` the way to finish an incomplete recovery, so users will run it exactly when DIDs do not resolve.
- After this step, in both ports, `fixWallet` removes an identity, a held DID or an alias only if it resolves as deactivated. One that fails to resolve is kept and reported.
- After this step:
  - it also reads the controller index for each identity and adds assets missing from `owned`, except those in `revoking`: an asset whose deletion waits to be anchored is still live, so the index still lists it;
  - it drops a DID that is deactivated or now controlled by another identity;
  - it keeps one that fails to resolve, because after a recovery that usually means the node has not synced it yet.
- If the index cannot be read, `fixWallet` adds nothing, does the rest, and reports that `owned` may be incomplete.
- It reads the index once per run. A failed rebuild is retried by the next `fixWallet`, not in a loop.
- `checkWallet` counts owned DIDs that fail to resolve apart from invalid ones, since `fixWallet` now keeps them.

### Python

The Python Keymaster makes the same changes in the same pull request, with shared fixtures for what a backup contains and what recovery rebuilds.

### Tests

- A wallet with 100,000 owned assets backs up within 64 KB, under `backupV2`. A released Keymaster refuses that backup, and an old `backup` still restores.
- Recovery rebuilds `owned` from the index over several pages, without deactivated or expiring assets.
- An old backup's DID that was transferred away is not restored, and one the node cannot resolve is kept.
- Recovery against a Gatekeeper without the index restores the wallet and reports `owned` as incomplete.
- A backup over the limit names the cause, and `checkWallet` reports the size.
- `fixWallet` adds a missing asset, drops one transferred away, keeps one that does not resolve, and does not re-add one whose deletion waits to be anchored.
- With an unreachable Gatekeeper, and with a node that has not synced the DIDs, `fixWallet` removes no identity, held DID or alias, and reports them.
- A recovery without the index lists the identity in `ownedIncomplete` in each surface, keeps the identity's current list, and `fixWallet` clears it after a full read.
- Making a backup leaves the live wallet's `owned` lists unchanged.
- The index leaves out a self-controlled agent.
- In both services, the index answers with several pages, the cursor order is stable, and the parity vectors match.

## Step 3: `owned` outside the wallet

`owned` moves out of the wallet into a store of its own, so adding or removing one asset writes one entry, not the whole wallet.

### Two forms of a wallet

- **Version 3** has no `owned` lists: they are in the store. Every load inside the Keymaster reads this form and never reads the store as a whole. That includes `fetchIdInfo`, and with it `createAsset` and nearly every other operation, plus the CLI's passphrase check and the service's startup. What `WalletCache` holds is this form, so a later `mutateWallet` never writes the lists back into the wallet.
- **Version 2** holds every identity's `owned` list. It is built only when a wallet is handed out: public `loadWallet` (which `GET /wallet` returns), `exportEncryptedWallet` and downloads in the wallets and standalone clients.
- **Two methods.** The internal form gets a method of its own, `loadStoredWallet` (private in both ports), which `fetchIdInfo`, `mutateWallet`, `changePassphrase`, `createAsset` and the other internal paths call instead of `loadWallet`.
  - Public `loadWallet` calls it and then adds every identity's list from the store.
  - So only a caller that hands a wallet out reads the whole store, and no internal mutation ever sees or saves the lists.
  - So version 2 always means "lists inside" and version 3 always means "lists in the store".
  - An export still opens in an older Keymaster, which gives users a way back.
- **Released Keymasters** accept versions 1 and 2 and refuse anything above. One of them therefore refuses a version 3 wallet with "Unsupported wallet version" instead of opening it and starting a list of its own. The release notes say so.
- **Keymasters with this step**, TypeScript and Python, accept versions 1 to 3 and refuse anything above 3. Version 3 is accepted wherever versions are checked, including `typeGuards.ts`, which the wallet UIs use, and the MCP server's wallet schema.

### One write path, in the queue

- **Migration.** A version 2 wallet, whether an existing one on first load or one just saved through `saveWallet`, is migrated:
  - every entry is written to the store, the store is marked complete, and then the wallet is saved without its lists, as version 3. A store that already held entries of the same seed, as in the merge below, is marked complete only if the wallet's `ownedIncomplete` list is empty;
  - writing an entry that already exists changes nothing, so a migration that stops part way is repeated on the next load, and the wallet keeps its lists until the store has them all;
  - a migration that fails, for example for lack of space, leaves the version 2 wallet in place and usable, reports the failure, and is tried again on the next load.
  - Until it succeeds, assets are read from and changed in the version 2 wallet's lists.
  - A removal there first removes any entry the failed migration already wrote to the store, then saves the wallet without the DID.
    - If the process stops between the two writes, the removal has not taken effect: the wallet still lists the DID, and the next migration writes it back. The operation reported no success, so it is repeated like any interrupted one.
    - A removal that completed is never undone, because the store no longer holds the DID and the wallet no longer lists it.
  - A test interrupts between the two writes and checks both outcomes.
- **Turns.** Migration, replacing the store, and every entry write take a turn in the wallet queue (`enqueue`; `_lock` in Python), as `saveWallet`, `newWallet`, `changePassphrase` and `mutateWallet` already do.
  - A migration on first load therefore cannot overwrite a `saveWallet` that runs meanwhile, and an asset creation cannot write an old seed's entry into a store just emptied for a new one.
  - `mutateWallet` already loads the wallet inside its turn, so it uses a load that does not queue again.
- **Which wallet a store belongs to.** The store records a fingerprint of the wallet's seed, and whether it is complete.
  - The fingerprint is a keyed hash under a key derived from the decrypted mnemonic's seed, never from `seed.mnemonicEnc`, whose salt, nonce and ciphertext change on every `changePassphrase`. A passphrase change therefore keeps the same fingerprint and the same store.
  - A finished migration, or a new wallet with no identities, marks it complete.
  - When a version 3 wallet loads and the store's fingerprint is another seed's, or the store has none, the store does not belong to it. Examples: `wallet.json` copied without its log, only the wallet key restored in Redis, or two wallet files swapped. The store is then emptied, given the wallet's fingerprint, and marked incomplete.
  - The Keymaster rebuilds an incomplete store from the step 2 index, trying once when the wallet loads. Retries are left to `fixWallet`. Each page is written in its own turn in the queue, and that turn checks `revoking` before it adds an entry. The store stays incomplete until every page of every identity has been read.
  - The wallet opens either way. `checkWallet` reports an incomplete store, and `fixWallet` retries the rebuild.
- **Every way a wallet is replaced**, `saveWallet` (`PUT /wallet`, `restore-wallet-file`, uploads), `newWallet(mnemonic, overwrite)` and `recoverWallet`, goes through these rules.
  - **Order.** The incoming wallet is saved first, as it arrives. The store is changed only afterwards, when that wallet is loaded and migrated. A failed save therefore leaves the old wallet and its untouched store.
  - **In the same process.** `saveWallet` and `newWallet` run that load and migration in the same turn of the queue, after the save and before the new wallet goes into the in-memory cache. The fingerprint check and migration happen there, not only at the next start, so a running Keymaster never pairs a new wallet with the old seed's entries or skips a rebuild. A test replaces the wallet in a running Keymaster and lists its assets at once.
  - **Another seed.** A wallet from another seed empties the store by the fingerprint, at that load.
  - **The same seed.** A version 2 wallet with the same seed is migrated into the existing store:
    - entries of identities the incoming wallet does not have are removed, so `newWallet(mnemonic, overwrite)` with an empty wallet leaves no entries. Identities are matched by `IDInfo.did`, never by name, so an identity renamed in an export keeps its entries;
    - for the identities it has, the lists are merged: an asset created after the export is real and is kept;
    - if an asset moved between two of the wallet's identities since the export, it appears under both until `fixWallet` settles it by the index.
  - A replaced wallet takes its list with it, as it does today. Whoever wants the old wallet back keeps an export of it.

### Never delete on an incomplete list

Recovery, rebuilding and `fixWallet` share one rule: an incomplete list is recorded as incomplete, and never used as a reason to remove an entry.

- **Recovery.** `recoverWallet` keeps the seed, so it keeps the store. For each identity it restores, and in `recoverId`, the list has three sources:
  - the index's answer (step 2);
  - what an old backup's `owned` can still vouch for;
  - the entries already in the store.
  - It adds what the index finds, except DIDs in `revoking`. An existing entry or an old backup's DID is removed only if it resolves as deactivated, as having a `validUntil`, or as controlled by someone else. Only entries the index did not list need resolving.
  - If the index could not be read, it removes nothing and marks the store incomplete.
- **`fixWallet`** applies the same rule.

### Callers

Everything that reads or changes `owned` uses the store, in both Keymasters:

- `listAssets`, `listIssued`, `checkWallet`, `fixWallet`, asset transfer and grant revocation.
- `revokeDID` keeps its order: it adds the asset to `revoking`, then removes it from the store.
- `listRevocations`, when a deletion is displaced, adds the asset back to the store first and then removes it from `revoking`, so a crash leaves it in at least one.
- `removeId`, and `fixWallet` when it drops an identity, save the wallet without the identity first, then remove that identity's entries.
  - If the save fails, nothing has changed.
  - If the process stops between the two writes, the identity's entries are left behind. Every load removes entries under any identity prefix that matches none of the wallet's identity DIDs, the same rule as a same-seed replacement.
  - A test interrupts between the two writes and checks that the next load removes the leftover entries.
- **Order.** `listAssets` returns assets in one order on every backend and in both ports: sorted by DID. Today it is insertion order, which hashed keys cannot keep.

### Entries and encryption

- **Keys** are all derived from the wallet's seed, with a separate label for each use. They are not derived from the passphrase, so `changePassphrase` needs no change and re-encrypts nothing.
- **An entry's key** is a keyed hash of the identity's DID followed by a keyed hash of the identity and asset DIDs together.
- **Its value** is the asset DID, encrypted with authentication, with the identity's DID as associated data. The identity is bound to the entry without being stored again.
- **Listing** an identity's assets reads the entries under its prefix.
- **What the backend shows:** neither DID, only how many entries each anonymous identity has.

### Backends

- **SQLite and Redis** keep entries as rows or keys beside the wallet and write one at a time.
- **MongoDB** keeps entries in a collection of their own. `WalletMongo` finds the wallet with `findOne({})`, so an entry in the wallet's collection could be read or replaced as the wallet.
- **The JSON backend** keeps the wallet in one file, rewritten whole. Its entries go to a log beside it, named after the wallet file (`wallet.json` → `wallet.json.owned`), because several wallets can share a folder (`ARCHON_WALLET_PATH`).
  - Each addition or removal appends one encrypted record and flushes it.
  - A last record cut short by a crash is ignored when reading, and the file is truncated to the last whole record before the next append, so that append is not joined onto it.
  - When removed and superseded records (an asset added again appends a record) outnumber live ones, the file is rewritten without them, through a temporary file and a rename as in step 1.
  - Appends and rewrites hold a file lock, since a CLI beside a service can append while a rewrite runs.
- **`WalletWeb` and the browser extension** keep the wallet where it is today (`localStorage` and `chrome.storage.local`), and the store's entries in IndexedDB, which they do not use yet.
  - IndexedDB's quota is a share of the disk, far above either limit below.
  - Migration writes the entries to IndexedDB, then saves the version 3 wallet in its usual place. If IndexedDB is unavailable or refuses a write, the version 2 wallet stays as it is and usable, as on every backend. `localStorage` holds about 5 million characters per origin, so a wallet with more than about 11,000 assets would run out of space while migrating. The extension's `chrome.storage.local` allows about 10 MB, and the repository requests no `unlimitedStorage`.
- **In-memory JSON** keeps entries in memory.
- **The cache backend** passes entries through to the backend it wraps.
- **Python** has the same stores in `wallet_store.py`. Both ports read each other's stores, as they read each other's wallets today, and shared fixtures check it.

### Wallets too large for the request limit

An export holds every list, and #2304 measured 9.6 MB at 100,000 owned assets, more than step 1's 4 MB default. `PUT /wallet` takes its own limit, `ARCHON_KEYMASTER_WALLET_LIMIT`, 32 MB by default, in both services. Other routes keep the 4 MB limit.
- In the TypeScript service, `express.json()` is mounted for every route before the routers. The global parser therefore skips `PUT /wallet`, and that route mounts its own parser with the larger limit. Otherwise the 4 MB parser would refuse the body first.
- The Python service checks the size per route in the same way.
- A test sends a 9.6 MB export to `PUT /wallet` and a 5 MB body to another route in both services.

### Tests

- Creating an asset takes the same time with 100 and 100,000 owned, and reads no entry but its own.
- Migration moves the lists and leaves a version 3 wallet. A migration whose wallet save fails, or that runs out of space, leaves a usable version 2 wallet and completes on a later load.
- `saveWallet` while a first-load migration runs keeps the saved wallet, and `createAsset` alongside `saveWallet` writes no entry into the wrong store.
- An older version check refuses a version 3 wallet, and an export (version 2) opens in it.
- A version 3 wallet that loads with another seed's store, or none, opens, empties the store, rebuilds from the index and reports it incomplete until the rebuild finishes.
- `saveWallet` and `newWallet` with another seed empty the store, and a failed save leaves the old wallet and store untouched. With the same seed, entries of omitted identities are removed and the lists of kept identities merge, and an identity renamed in the export keeps its entries.
- Recovery against a Gatekeeper without the index removes no entry, and recovery with the index removes only entries that resolve as gone.
- An export includes each identity's `owned` and restores elsewhere with it, at 100,000 assets, through both services.
- `listRevocations` and `revokeDID` leave an asset in at least one list when interrupted. `removeId` removes the identity's entries.
- In a wallet with two identities, each lists, transfers and revokes only its own assets, sorted by DID.
- After `changePassphrase`, the fingerprint is unchanged, the store is not emptied and the list still reads. No stored key or value contains an asset DID.
- The JSON log ignores and truncates a cut-short record, is rewritten when removed and superseded records outnumber live ones, and two wallets in one folder keep separate logs.
- Every backend passes the same store tests in both ports, and each port reads the other's stores.

## Not in this plan

- Raising `maxOpBytes`, or splitting a backup across several operations.
- Keeping a backup's content in IPFS with only its CID in the operation. A backup is for when the node that held the wallet is lost, and IPFS content is held only where it is pinned, which is usually that node. The operation is gossiped to other nodes; its IPFS content is not.
- Listing assets from the Gatekeeper instead of keeping a local list. Every listing would tell a remote Gatekeeper's operator which identity is asking. With the local list, only recovery, a rebuild and `fixWallet` ask, and only when the list is incomplete or being checked.
