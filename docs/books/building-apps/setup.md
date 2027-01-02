# 2. Setup

*The examples in this book were checked against Archon 0.18.0.*

**At the end of this chapter** you have a Keymaster connected to a node, with a wallet, and an identity in it: either a Keymaster library in your app's own process, or a Keymaster service that your app calls, from TypeScript or Python. You can also test an app against a node that runs in the test's own process.

**It needs** chapter 1, and Node.js 22.13 or later, or Python 3.12 or later for the Python examples. `library.ts` and `testing.ts` make their own node in the process; `library.py` needs a running node, and `service.ts` and `service.py` a running node with a Keymaster service.

**Examples:** `library.ts` and `testing.ts`, run in-process, and `library.py`, `service.ts` and `service.py`, run against a node, all in `examples/setup/`.

## Which node

An app needs a node to create and resolve DIDs. It can use a public node, such as `https://archon.technology`, or run its own.

A public node is the quickest start, and it is enough for an app whose users bring their own wallets. Its operator decides its limits: how many requests it answers from one address, how large a file it stores, and whether it charges for its API with L402 (chapter 9).

An app runs its own node when it needs what a public node does not give it: its own Keymaster service, Herald for names and OpenID Connect sign-in, a Cashu mint, a Memepool site, higher limits, or no dependence on another operator. To try one, the deployment guide's minimal stack (`docker/compose/minimal.yml`, [Trying It Out](../../deployment.md#trying-it-out-the-minimal-stack)) starts six services: IPFS, Redis, the Gatekeeper, a Keymaster service, the Hyperswarm mediator and a CLI container. Chapter 12 covers running a node for real.

## Which Keymaster

The Keymaster holds a wallet and does everything that needs its keys: creating identities, signing operations, encrypting and decrypting. Every example in this book calls Keymaster methods. An app can have one in two ways, and both have the same methods: those of `KeymasterInterface` in `@didcid/clients`, and a few more that both classes have and the interface does not list, such as `rotateKeys`, `revokeDID`, `transferAsset` and `listRegistries`.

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
import type { Book } from '../../../../lib/book.js';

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

*`setup/library.ts`*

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

The same in Python, with `archon-keymaster`. Its `Keymaster` takes the node's client (`GatekeeperClient(url)` from `keymaster.gatekeeper_client`), a wallet store (`JsonWalletStore` from `keymaster.wallet_store`, or a SQLite or Redis store), the passphrase and optionally `default_registry`. Its methods are the TypeScript library's, in snake case and awaited (`create_id`, `resolve_did`, `verify_response`), and their options and results are dictionaries with the same keys as in TypeScript. Chapters 3 to 11, 13 and 14 repeat their main examples in Python, with the same output wherever the two ports report the same thing.

```py
# A Keymaster library in the app's own process, from Python, with its wallet in
# a JSON file. The library is the archon-keymaster package (import keymaster).
import os
import tempfile
from pathlib import Path

from keymaster import Keymaster
from keymaster.wallet_store import JsonWalletStore

from book import Book, run


async def library(book: Book) -> None:
    log = book.log

    # The passphrase encrypts the wallet. The app reads it from its
    # configuration and never writes it into its code.
    passphrase = os.environ.get("ARCHON_PASSPHRASE")
    if not passphrase:
        raise RuntimeError("ARCHON_PASSPHRASE is not set")
    # The registry used when a call names none, hyperswarm unless set.
    registry = os.environ.get("ARCHON_DEFAULT_REGISTRY", "hyperswarm")

    with tempfile.TemporaryDirectory(prefix="app-") as folder:
        def open_wallet() -> Keymaster:
            return Keymaster(book.gatekeeper, JsonWalletStore("wallet.json", folder), passphrase, default_registry=registry)

        keymaster = open_wallet()

        # The first start creates a wallet with a new recovery phrase; every
        # start after it loads the one in the file.
        await keymaster.load_or_create_wallet()
        did = await keymaster.create_id("Example app")
        log("Created", did)
        log("Identities:", await keymaster.list_ids())
        log("Current identity:", await keymaster.get_current_id())

        # The phrase is the key to every identity in the wallet. Show it to
        # whoever owns the wallet, once; never log it.
        phrase = await keymaster.decrypt_mnemonic()
        log("The recovery phrase has", len(phrase.split(" ")), "words")

        # The file holds the wallet encrypted with the passphrase.
        stored = (Path(folder) / "wallet.json").read_text(encoding="utf-8")
        log("The file holds the phrase in clear:", phrase in stored)

        # The app restarts: a new Keymaster opens the same file.
        restarted = open_wallet()
        await restarted.load_or_create_wallet()
        log("After a restart:", await restarted.list_ids())


run(library)
```

*`setup/library.py`*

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
import type { Book } from '../../../../lib/book.js';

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

*`setup/service.ts`*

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

*`setup/service.py`*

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
- A service is shared. It has one wallet with **one current identity, which every caller shares**: when one caller creates an identity or calls `setCurrentId`, the identity changes for every other caller too, including other apps on the same node, such as Herald. An app on a shared service names the identity it acts as where a method takes one, and does not change the current identity. Changing it and putting it back, as the examples above do, is two requests, and another caller can act in between, so it is safe only on a service that nothing else is using at the time. Apps that each need their own current identity each use a service of their own, or the library.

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

`WalletCache` (`@didcid/keymaster/wallet/cache`) wraps another store and keeps the wallet in memory between reads. A Keymaster service chooses its store with `ARCHON_KEYMASTER_DB`: the TypeScript service takes `json`, `redis`, `sqlite` or `mongodb`, and the Python service only `json` or `redis`.

Every identity's keys are derived from the wallet's recovery phrase, which `decryptMnemonic()` returns. Anyone with the phrase can sign as every identity in the wallet, so show it once to whoever owns the wallet, and never log it or store it unencrypted. The passphrase decrypts the stored wallet; without it, the wallet cannot be opened, and changing the configured passphrase does not re-encrypt a stored wallet (`changePassphrase` does). Chapter 3 covers backups and recovery.

## Testing an app

An app's tests do not need a running node, Docker or a chain. A Gatekeeper can run in the test's own process with its database and IPFS in memory, and each user is a Keymaster with a wallet in memory, all from the published packages:

| Part | Class | Import |
| --- | --- | --- |
| The node | `Gatekeeper` | `@didcid/gatekeeper` |
| Its database | `DbJsonMemory` | `@didcid/gatekeeper/db/json-memory` |
| Its IPFS | `MemoryClient` | `@didcid/ipfs/memory` |
| A user's wallet | `WalletJsonMemory` | `@didcid/keymaster/wallet/json-memory` |
| The cryptography | `CipherNode` | `@didcid/cipher/node` |

Each test makes a new node, so tests do not see each other's DIDs, and a second user, or a second device of one user, is another Keymaster on the same node.

One thing a node does needs doing in the test. An update on `hyperswarm`, the default registry, is pending until the node's Hyperswarm mediator has shared it and merged it back, which a running node does within seconds; a test node has no mediator. The example's node merges each update back as soon as it is made, so a test reads its own updates as confirmed, as an app does on a running node a few seconds later. The book's own examples run on such a node (`tests/books/examples.test.ts`).

```ts
import assert from 'node:assert/strict';
import Gatekeeper from '@didcid/gatekeeper';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import Keymaster from '@didcid/keymaster';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import CipherNode from '@didcid/cipher/node';
import type { GatekeeperEvent, Operation } from '@didcid/clients/gatekeeper-types';
import type { Book } from '../../../../lib/book.js';

// The code under test: an app function that gives an identity a display name,
// and one that reads another identity's name from its DID.
async function setName(keymaster: Keymaster, name: string): Promise<void> {
    await keymaster.mergeData((await keymaster.fetchIdInfo()).did, { name });
}

async function nameOf(keymaster: Keymaster, did: string): Promise<string | undefined> {
    const data = (await keymaster.resolveDID(did)).didDocumentData as { name?: string } | undefined;
    return data?.name;
}

// A node in this process, with nothing behind it but memory. On a running
// node, the Hyperswarm mediator shares each update and merges it back within
// seconds, which makes it confirmed; this node does that at once, so a test
// reads its own updates as confirmed.
class TestNode extends Gatekeeper {
    async updateDID(operation: Operation): Promise<boolean> {
        const ok = await super.updateDID(operation);
        await this.merge();
        return ok;
    }

    async deleteDID(operation: Operation): Promise<boolean> {
        const ok = await super.deleteDID(operation);
        await this.merge();
        return ok;
    }

    private async merge(): Promise<void> {
        const queue = await this.getQueue('hyperswarm');
        if (queue.length) {
            await this.clearQueue('hyperswarm', queue);
            await this.importBatch(queue.map((operation, index): GatekeeperEvent => ({
                registry: 'hyperswarm',
                time: operation.proof?.created ?? '',
                ordinal: [Date.now(), index],
                operation,
            })));
            await this.processEvents();
        }
    }
}

export default async function testing({ log }: Book) {
    const ipfs = new MemoryClient();
    await ipfs.start();
    const node = new TestNode({ db: new DbJsonMemory('test'), ipfs, registries: ['local', 'hyperswarm'] });

    // Each user is a Keymaster with a wallet that lives only in memory.
    const newUser = async () => {
        const keymaster = new Keymaster({ gatekeeper: node, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: 'test' });
        await keymaster.loadOrCreateWallet();
        return keymaster;
    };

    try {
        const alicesWallet = await newUser();
        const bobsWallet = await newUser();
        const alice = await alicesWallet.createId('Alice');
        await bobsWallet.createId('Bob');

        await setName(alicesWallet, 'Alice Liddell');
        assert.equal(await nameOf(bobsWallet, alice), 'Alice Liddell');
        log('Bob reads the name Alice set:', await nameOf(bobsWallet, alice));

        await setName(alicesWallet, 'Alice');
        assert.equal(await nameOf(bobsWallet, alice), 'Alice');
        log('And her change to it:', await nameOf(bobsWallet, alice));
    }
    finally {
        await ipfs.stop();
    }
}
```

*`setup/testing.ts`*

Output:

```text
Bob reads the name Alice set: Alice Liddell
And her change to it: Alice
```

The example checks its results with `node:assert`, which throws on a failure, so the same checks work inside any test runner: call the function from a test, as the book's own tests call each example's default export.

Anchoring is the other thing a test does itself. A test node has no chain mediator, so nothing on a chain registry is ever anchored unless the test anchors it, by adding a block and importing the operations waiting for the registry as that block's receipts. Memeplex needs this, because it attributes objects only on the mainnets it permits and a grant is valid only there: add `BTC:mainnet` to the node's `registries` and anchor what the test publishes. Chapter 10's examples do so with `anchor` in `examples/publishing/node.ts`. Do not add a test registry to make a grant valid elsewhere; the verifier would not accept it.

An app that talks to a Keymaster service or a Drawbridge over HTTP is tested against the test stack instead, as the book's stack examples are; the book's README says how to start it.

## Packages

- `@didcid/keymaster`: the Keymaster library and its wallet stores, and the `keymaster` command line tool.
- `@didcid/clients`: HTTP clients for a node's Gatekeeper (`/gatekeeper`), Drawbridge (`/drawbridge`) and a Keymaster service (`/keymaster`), and the types they share. It does not depend on the other packages, so a browser app that only reads from a node needs only this one.
- `@didcid/cipher`: the cryptography a Keymaster library uses, for Node.js (`/node`) and browsers (`/web`).
- `@didcid/gatekeeper` and `@didcid/ipfs`: a Gatekeeper and its IPFS clients, which a test runs in its own process as the node (above).
- `@didcid/memeplex`: the Memeplex verifier and client (chapter 10), with no runtime dependencies.

For Python:

- `archon-keymaster` (import `keymaster`): the Keymaster library, a port of the TypeScript one that runs the same shared test vectors.
- `keymaster-sdk` (import `keymaster_sdk`): a client of a Keymaster service. It keeps one connection for the whole process, configured with `connect` or with `ARCHON_KEYMASTER_URL` and `ARCHON_ADMIN_API_KEY`.

A Keymaster service runs as either port, the TypeScript one or the Python one, and an app cannot tell them apart.

*Memeplex edition (v0.17.0): [did:cid:bagaaieraziqg7ayvvkp6g7j5lzq3ho6pk3fgk7yvj6bbdnvp34oktqiy2qma](https://4tress.org/memepool/p/did:cid:bagaaieraziqg7ayvvkp6g7j5lzq3ho6pk3fgk7yvj6bbdnvp34oktqiy2qma)*
