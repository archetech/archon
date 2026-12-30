# 2. Setup

*The examples in this book were checked against Archon 0.17.0.*

**At the end of this chapter** you have a Keymaster connected to a node, with a wallet, and an identity in it: either a Keymaster library in your app's own process, or a Keymaster service that your app calls, from TypeScript or Python.

**It needs** chapter 1, and Node.js 22.13 or later, or Python for the Python examples. The first example is given a node; the others need a running node with a Keymaster service.

**Examples:** `library.ts`, run in-process, and `service.ts` and `service.py`, run against a node, all in `examples/02-setup/`.

## Which node

An app needs a node to create and resolve DIDs. It can use a public node, such as `https://archon.technology`, or run its own.

A public node is the quickest start, and it is enough for an app whose users bring their own wallets. Its operator decides its limits: how many requests it answers from one address, how large a file it stores, and whether it charges for its API with L402 (chapter 8).

An app runs its own node when it needs what a public node does not give it: its own Keymaster service, Herald for names and OpenID Connect sign-in, a Cashu mint, a Memepool site, higher limits, or no dependence on another operator. To try one, the deployment guide's minimal stack (`docker/compose/minimal.yml`, [Trying It Out](../../deployment.md#trying-it-out-the-minimal-stack)) starts six services: IPFS, Redis, the Gatekeeper, a Keymaster service, the Hyperswarm mediator and a CLI container. Chapter 11 covers running a node for real.

## Which Keymaster

The Keymaster holds a wallet and does everything that needs its keys: creating identities, signing operations, encrypting and decrypting. Every example in this book calls Keymaster methods. An app can have one in two ways, and both have the same methods, those of `KeymasterInterface` in `@didcid/clients`.

**A Keymaster library**, in the app's own process. The app constructs it with:

- `gatekeeper`: a client of its node, `GatekeeperClient.create({ url })` from `@didcid/clients/gatekeeper`;
- `wallet`: a wallet store (below);
- `cipher`: `CipherNode` from `@didcid/cipher/node` in Node.js, or `CipherWeb` from `@didcid/cipher/web` in a browser;
- `passphrase`: the passphrase that encrypts the wallet;
- optionally `defaultRegistry`, the registry used when a call names none (`hyperswarm` unless set).

`loadOrCreateWallet()` loads the wallet in the store, or creates a new one, with a new recovery phrase, when the store is empty. `newWallet(phrase)` creates one from a phrase the app was given.

```ts
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Keymaster from '@didcid/keymaster';
import WalletJson from '@didcid/keymaster/wallet/json';
import CipherNode from '@didcid/cipher/node';
import type { Book } from '../book.js';

// A Keymaster library in the app's own process, with its wallet in a JSON file.
export default async function library({ gatekeeper, log }: Book) {
    // The passphrase encrypts the wallet. The app reads it from its
    // configuration and never writes it into its code.
    const passphrase = process.env.ARCHON_PASSPHRASE;
    if (!passphrase) {
        throw new Error('ARCHON_PASSPHRASE is not set');
    }

    const folder = mkdtempSync(path.join(tmpdir(), 'app-'));
    try {
        const open = () => new Keymaster({
            gatekeeper,
            wallet: new WalletJson('wallet.json', folder),
            cipher: new CipherNode(),
            passphrase,
        });
        const keymaster = open();

        // The first start creates a wallet with a new recovery phrase; every
        // start after it loads the one in the file.
        await keymaster.loadOrCreateWallet();
        const did = await keymaster.createId('Example app');
        log('Created', did);
        log('Identities:', await keymaster.listIds());
        log('Current identity:', await keymaster.getCurrentId());

        // The phrase is the key to every identity in the wallet. Show it to
        // whoever owns the wallet, once; never log it.
        const phrase = await keymaster.decryptMnemonic();
        log('The recovery phrase has', phrase.split(' ').length, 'words');

        // The file holds the wallet encrypted with the passphrase.
        const file = readFileSync(path.join(folder, 'wallet.json'), 'utf-8');
        log('The file holds the phrase in clear:', file.includes(phrase));

        // The app restarts: a new Keymaster opens the same file.
        const restarted = open();
        await restarted.loadOrCreateWallet();
        log('After a restart:', await restarted.listIds());
    }
    finally {
        rmSync(folder, { recursive: true, force: true });
    }
}
```

*`02-setup/library.ts`*

Output:

```text
Created did:cid:…1
Identities: [
  "Example app"
]
Current identity: Example app
The recovery phrase has 12 words
The file holds the phrase in clear: false
After a restart: [
  "Example app"
]
```

**A Keymaster service**, which the app calls over HTTP with `KeymasterClient` from `@didcid/clients/keymaster`, or with `keymaster_sdk` from Python. The service holds the wallet, and the app authenticates with the service's admin key (`ARCHON_ADMIN_API_KEY`), sent as `X-Archon-Admin-Key`. That key gives full control of the wallet, so the service is only for the app that runs beside it: a node's Compose file binds the service's port to localhost, and the admin key stays in the app's configuration, never in a browser or in code.

```ts
import KeymasterClient from '@didcid/clients/keymaster';
import type { Book } from '../book.js';

// The same through a Keymaster service. The service holds the wallet; the app
// calls it with the service's admin key, which it reads from its
// configuration. Only the app reaches the service: it is not on the public
// internet, and its port is bound to localhost unless the operator says
// otherwise.
export default async function service({ log }: Book) {
    const url = process.env.ARCHON_KEYMASTER_URL;
    const apiKey = process.env.ARCHON_ADMIN_API_KEY;
    if (!url || !apiKey) {
        throw new Error('ARCHON_KEYMASTER_URL and ARCHON_ADMIN_API_KEY must be set');
    }

    const keymaster = await KeymasterClient.create({ url, apiKey, waitUntilReady: true, intervalSeconds: 1, maxRetries: 30 });
    log('Registries:', await keymaster.listRegistries());

    // The service has one wallet and one current identity, which every caller
    // shares: creating an identity makes it current for all of them. Putting
    // the old one back afterwards is not atomic: another caller can act in
    // between. So this runs only on a service nothing else is using at the
    // time, such as one of the app's own while it is set up.
    const before = await keymaster.getCurrentId();
    const did = await keymaster.createId('Example app');
    log('Created', did);
    log('Listed:', (await keymaster.listIds()).includes('Example app'));
    log('Current identity:', await keymaster.getCurrentId());

    if (before) {
        await keymaster.setCurrentId(before);
    }
    await keymaster.removeId('Example app');
    log('Current identity put back:', await keymaster.getCurrentId() === before);
}
```

*`02-setup/service.ts`*

Output:

```text
Registries: [
  "local"
]
Created did:cid:…1
Listed: true
Current identity: Example app
Current identity put back: true
```

```py
# The same through a Keymaster service, from Python. keymaster_sdk is a client
# of the service, configured once for the whole process.
import os

import keymaster_sdk as keymaster

keymaster.connect({
    "url": os.environ["ARCHON_KEYMASTER_URL"],
    "apiKey": os.environ["ARCHON_ADMIN_API_KEY"],
    "waitUntilReady": True,
    "intervalSeconds": 1,
    "maxRetries": 30,
})
print("Registries:", keymaster.list_registries())

# One wallet and one current identity, shared by every caller of the service.
# Putting the old one back is not atomic, so this runs only on a service
# nothing else is using at the time.
before = keymaster.get_current_id()
did = keymaster.create_id("Example app")
print("Created", did)
print("Listed:", "Example app" in keymaster.list_ids())
print("Current identity:", keymaster.get_current_id())

if before:
    keymaster.set_current_id(before)
keymaster.remove_id("Example app")
print("Current identity put back:", keymaster.get_current_id() == before)
```

*`02-setup/service.py`*

Output:

```text
Registries: ['local']
Created did:cid:…1
Listed: True
Current identity: Example app
Current identity put back: True
```

The trade-off:

- A library keeps the wallet in the app. The app has the wallet to itself, chooses where it is stored, and needs no service beside it. It must keep the wallet file and the passphrase safe.
- A service is shared. It has one wallet with **one current identity, which every caller shares**: when one caller creates an identity or calls `setCurrentId`, the identity changes for every other caller too, including other apps on the same node, such as Herald, which signs its sign-in challenges as the current identity. An app on a shared service names the identity it acts as where a method takes one, and does not change the current identity. Changing it and putting it back, as the examples below do, is two requests, and another caller can act in between, so it is safe only on a service that nothing else is using at the time. Apps that each need their own current identity each use a service of their own, or the library.

A user's wallet in a browser or a phone is a Keymaster library too, with a browser store. That is where users' keys live; an app's Keymaster holds only the app's own.

## Wallet storage

A wallet store keeps the wallet, which the Keymaster encrypts with the passphrase before it is stored. The stores in `@didcid/keymaster`:

| Store | Import | Keeps the wallet in |
| --- | --- | --- |
| `WalletJson` | `@didcid/keymaster/wallet/json` | a JSON file, `data/wallet.json` by default |
| `WalletSQLite` | `@didcid/keymaster/wallet/sqlite` | an SQLite file |
| `WalletRedis` | `@didcid/keymaster/wallet/redis` | Redis, at `ARCHON_REDIS_URL` |
| `WalletMongo` | `@didcid/keymaster/wallet/mongo` | MongoDB, at `ARCHON_MONGODB_URL` |
| `WalletWeb` | `@didcid/keymaster/wallet/web` | a browser's `localStorage` |
| `WalletChrome` | `@didcid/keymaster/wallet/chrome` | a browser extension's `chrome.storage.local` |
| `WalletJsonMemory` | `@didcid/keymaster/wallet/json-memory` | memory only, for tests |

`WalletCache` (`@didcid/keymaster/wallet/cache`) wraps another store and keeps the wallet in memory between reads. A Keymaster service chooses its store with `ARCHON_KEYMASTER_DB`.

Every identity's keys are derived from the wallet's recovery phrase, which `decryptMnemonic()` returns. Anyone with the phrase can sign as every identity in the wallet, so show it once to whoever owns the wallet, and never log it or store it unencrypted. The passphrase decrypts the stored wallet; without it, the wallet cannot be opened, and changing the configured passphrase does not re-encrypt a stored wallet (`changePassphrase` does). Chapter 3 covers backups and recovery.

## Packages

- `@didcid/keymaster`: the Keymaster library and its wallet stores, and the `keymaster` command line tool.
- `@didcid/clients`: HTTP clients for a node's Gatekeeper (`/gatekeeper`), Drawbridge (`/drawbridge`) and a Keymaster service (`/keymaster`), and the types they share. It does not depend on the other packages, so a browser app that only reads from a node needs only this one.
- `@didcid/cipher`: the cryptography a Keymaster library uses, for Node.js (`/node`) and browsers (`/web`).
- `@didcid/memeplex`: the Memeplex verifier and client (chapter 9), with no runtime dependencies.

For Python:

- `archon-keymaster` (import `keymaster`): the Keymaster library, a port of the TypeScript one that runs the same shared test vectors.
- `keymaster-sdk` (import `keymaster_sdk`): a client of a Keymaster service. It keeps one connection for the whole process, configured with `connect` or with `ARCHON_KEYMASTER_URL` and `ARCHON_ADMIN_API_KEY`.

A Keymaster service runs as either port, the TypeScript one or the Python one, and an app cannot tell them apart.
