# Building apps on Archon

*The examples in this book were checked against Archon 0.18.0.*

> How to build decentralized apps on Archon: identities, sign-in, credentials, shared data, messaging, payments and publishing, for developers and for AI agents.

This book walks a developer from an empty project to a working app on Archon. Each chapter covers one part of what an app needs, with examples that the book's tests run, so the code shown works with the version of Archon the book was built for. Chapter 11 is written for AI agents, and `llms.txt` lists every chapter for an agent that loads only what it needs.

## Chapters

- [1. What a decentralized app is on Archon](decentralized-apps.md): DIDs as accounts the user owns, nodes and registries, agents and assets, and what an app keeps.
- [2. Setup](setup.md): choosing a node and a Keymaster, wallet storage and the packages.
- [3. Identity](identity.md): creating and resolving identities, names in a wallet, public data, keys, backups and repair.
- [4. Data](pointers.md): a DID as a pointer to data that only its controller can change, and storing, reading, streaming and downloading content by CID.
- [5. Sign-in](sign-in.md): challenges and responses, getting a challenge to a wallet, Herald and sessions.
- [6. Credentials](credentials.md): schemas, issuing, holding, asking for, revoking and verifying credentials.
- [7. Shared data](shared-data.md): groups, vaults, encryption for one DID, polls, files and images.
- [8. Messaging](messaging.md): dmail and DIDComm, and when to use each.
- [9. Payments](payments.md): Lightning, L402 and Cashu.
- [10. Publishing](publishing.md): Memeplex objects, grants, kinds and reading them back.
- [11. Agents](agents.md): an AI agent's own identity, the MCP server and what an agent should not do.
- [12. Running it in production](production.md): nodes, Drawbridge, Compose profiles, backups, monitoring and upgrades.
- [13. Worked examples](worked-examples.md): ten complete apps, among them a credential-gated community, a paid API, a publishing site, a notary and an exchange with an age check, and signing in to an existing app through Herald.
- [14. Security](security.md): what anyone can do on a node, and what an app must get right.

## Reading the examples

An example is a TypeScript module whose default export is an async function. The function is given a Keymaster with a new, empty wallet, a way to make another one on the same node (a second user, or a second device), the node itself, and a `log` function; `book.ts` in `docs/books/lib`, which every book's examples share, describes them. A Python example is a script that prints what it shows. Most pass an async function to `run` from `docs/books/lib/book.py`, which calls it with the same things in snake case, its Keymasters connected to the node at `ARCHON_GATEKEEPER_URL`; `setup/service.py` reads its settings itself. The Python examples run against the test stack, except those that anchor on `BTC:mainnet`, listed in `tests/books/building-apps/chain.json`, which run in the same suite against the book's test node (`tests/books/chain-node.ts`): the in-process node of the TypeScript examples served over HTTP, with a Memeplex indexer at `/memeplex` and `POST /book/anchor` in place of a chain mediator, which `anchor` in `book.py` calls. Under each example is the output it printed when the book was built, with DIDs, content identifiers, times and keys replaced by numbered placeholders such as `did:cid:…1`.

To run the examples from a checkout of the repository, after `npm ci` and `npm run build` (and, for `agents/mcp.ts`, `npm rebuild --ignore-scripts -w @didcid/mcp-server`, which links the MCP server's command once its build exists):

- An example that runs in process, against an in-memory node: `NODE_OPTIONS=--experimental-vm-modules npx jest tests/books/examples.test.ts -t "identity/aliases.ts"`, naming the example's file under `source/examples/`. Without `-t` it runs them all.
- An example listed in `tests/books/building-apps/stack.json`, which needs running services. **Do this in a separate clone, on a machine where no node is running:** `generate_test_env.sh` replaces `.env`, `start-node-ci` stops whatever Compose stack the checkout runs, and the test stack replaces the Keymaster service's wallet. Start the test stack with `(cd tests/cli-tests && ./generate_test_env.sh)`, `./start-node-ci cli typescript typescript` and `tests/books/start-stack.sh typescript typescript`, then run `npm run test:book-stack -- -t "payments/cashu.ts"`. The Python examples in that list need the two Python packages installed for the interpreter that runs them, `python3` or the one named in `BOOK_PYTHON`: `python3 -m pip install ./python/keymaster ./python/keymaster_sdk`, as CI does. The stack uses Docker and this machine's ports, as CI runs it.

## License

The text of this book is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The examples are licensed under the repository's MIT license, so code copied from the book into an app is under the same license as the code it calls.


# 1. What a decentralized app is on Archon

**At the end of this chapter** you know the model the rest of the book relies on: what a DID is, what a node and a registry do, the difference between an agent and an asset, what an app keeps and what it never keeps, and which chapter covers each part an app may need.

**It needs** nothing. The chapter has no code.

## A DID is an account the user owns

On Archon, a user's account is a DID (decentralized identifier), such as `did:cid:bagaaiera…`. The user creates it with their wallet, which holds its private keys. A wallet is a browser extension, an app on a phone, or a web wallet, and most users' keys are in one of those, not on a server. An app never holds them.

The DID's document is public. It holds the identity's public keys, and anyone who reads it can check a signature made with them. Only the holder of the private keys can change the document, and every change is an operation signed with those keys.

So an app does not create accounts or store passwords. It proves who a user is by asking their wallet: the app creates a challenge, the wallet signs an answer with the user's keys, and the app checks it (chapter 5). The user can take the same DID to every other app, and no app can take it away from them.

## Nodes and registries

A node stores DIDs and their operations, and resolves a DID: it returns the document as the DID's history of operations leaves it. Its Gatekeeper service does this, and an app talks to it over HTTP, usually through the node's Drawbridge, which serves the node's public routes. An app can use a public node or run its own (chapter 2).

Each DID names a registry, where its operations are ordered:

- `local` keeps the DID on one node. Nothing is shared with other nodes or anchored.
- `hyperswarm` relays the DID's operations to the other nodes connected over the Hyperswarm network, at no cost, with best-effort delivery.
- A chain registry, such as `BTC:mainnet`, shares the operations the same way and also anchors each one in a transaction on that chain, which gives it a position every node agrees on. It costs a fee and takes as long as the chain takes.

A version of a DID is *confirmed* when it and every version before it arrived from the DID's registry: on `hyperswarm`, when a peer has shared them back; on a chain, when the chain has anchored them. Only a chain registry anchors. Confirmed is not final. A node that later learns of a competing operation chooses between the two by rules every node applies, and its answer can change. [One History, Everywhere](../../presentations/convergence.html) explains how nodes agree.

## Agents and assets

There are two kinds of DID:

- An **agent** has keys of its own and controls itself. A user's identity is an agent, and so is an app's own identity.
- An **asset** has no keys of its own. An agent controls it and signs its changes. A credential, a group, a vault, a poll, a file, an image, a challenge and a Memeplex publication are all assets.

An agent can transfer an asset to another agent, which then controls it.

## What an app keeps

An app may have its own DID and its own wallet, for what it signs itself: issuing credentials (chapter 6), creating sign-in challenges (chapter 5), or publishing for users who granted it permission (chapter 10). That wallet's keys are the app's, and it keeps them as carefully as any secret.

An app does not keep:

- **Users' keys.** They stay in the users' wallets. Anything the app does as a user, it does by asking the user's wallet or under a grant the user made.
- **Copies of what the node already does.** The node stores DIDs, resolves them, keeps their history and serves stored files. An app reads these from the node rather than keeping its own version, which would drift from it.

What an app does keep is its own state: sessions, its users' settings, and whatever else is about the app rather than about the network. Data that users should control can go in a vault on the node, encrypted to the users who may read it (chapter 7).

## Choosing the parts

| An app that needs to | uses | chapter |
| --- | --- | --- |
| keep data under one name that anyone can read, and update it | a DID as a pointer, and content stored by CID | 4 |
| sign users in | challenges and responses, or Herald's OpenID Connect provider | 5 |
| prove facts about a user, or let users prove them | credentials | 6 |
| keep data that a group of users, or one user, may read | groups, vaults and encryption | 7 |
| run a vote | polls | 7 |
| send messages | dmail or DIDComm | 8 |
| take or make payments | Lightning, L402 or Cashu | 9 |
| publish, or publish for its users | Memeplex | 10 |
| give an AI agent an identity, or let one use Archon | an agent's own DID and the MCP server | 11 |

Every app also needs chapter 2, to connect to a node, and chapter 3, to create and read identities.


# 2. Setup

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


# 3. Identity

**At the end of this chapter** you can create an identity, read it back at any version, give DIDs names in a wallet, publish data on an identity, back up a wallet and recover it from its recovery phrase, check that a wallet can still sign for an identity, use an identity on Nostr, and find DIDs by their public data and follow the changes to them on a node.

**It needs** a Keymaster with a wallet, connected to a node. Chapter 2 explains how to get one; the examples here are given one.

**Examples:** `create-and-resolve.ts`, `aliases.ts`, `backup-and-recover.ts`, `repair.ts`, `nostr.ts` and `find-and-follow.ts`, all in `examples/identity/`. `create-and-resolve.py` is `create-and-resolve.ts` in Python, run against a node.

## Creating an identity

An identity is an agent DID: a DID with keys, created by a wallet. `createId(name, { registry })` derives a new key pair from the wallet's recovery phrase, creates the DID on the node, stores it in the wallet under `name`, and makes it the wallet's current identity. It returns the DID.

The registry is where the DID's operations are ordered:

- `local` keeps the DID on this node alone. It is not shared with other nodes and not anchored, which suits tests and data that never leaves one node.
- `hyperswarm` relays the DID's operations to the nodes connected over the Hyperswarm network, usually within seconds, at no cost. Delivery is best effort: a node that was not connected can receive them later from a peer that still has them. Nothing anchors it on a chain.
- A chain registry, such as `BTC:mainnet`, shares the DID in the same way and also anchors each operation in a transaction on that chain. An operation there takes as long as the chain takes to include it, costs the node a fee, and gets a position on the chain that every node agrees on.

Without a registry, `createId` uses the Keymaster's default registry, which is `hyperswarm` unless the Keymaster was created with another one (a Keymaster service reads it from `ARCHON_DEFAULT_REGISTRY`). The node must support the registry; the Keymaster library's `listRegistries()` lists the ones it does.

## Resolving

`resolveDID(did)` returns what the node knows about a DID, in four parts:

- `didDocument`: the W3C DID document, with the identity's public keys under `verificationMethod`. Keymaster signs with the first of them.
- `didDocumentData`: public data stored on the DID.
- `didDocumentRegistration`: the DID's type (`agent` or `asset`), its registry and the version of the method.
- `didDocumentMetadata`: when the DID was created and last updated, the `versionId` and `versionSequence` of the version returned, and whether that version is `confirmed`.

A creation is always confirmed. A later version is confirmed when it and every version before it arrived from the DID's registry, for example when a Hyperswarm peer has shared each one back, or a chain has anchored each one; one unconfirmed version leaves every version after it unconfirmed too. "Confirmed" means received from the registry, which on a chain means anchored, and it is not final: a node can still find out about a competing operation and choose between the two by the rules every node applies.

Every version of the history the node has accepted stays readable. A version that the node replaced with a competing operation is no longer part of that history: asking the Gatekeeper for it by `versionId` returns `notFound`, and Keymaster's `resolveDID` throws an error instead. Each of these options to `resolveDID` selects one version:

- `versionSequence`: the version with that number, counting the creation as 1;
- `versionTime`: the version that was current at that time;
- `versionId`: the version whose operation has that content identifier;
- `confirm: true`: the latest confirmed version.

```ts
import type { Book } from '../../../../lib/book.js';

export default async function createAndResolve({ keymaster, log }: Book) {
    // Without a registry, the identity is created on the Keymaster's default
    // registry, hyperswarm.
    const did = await keymaster.createId('Alice');
    log('Created', did);

    const doc = await keymaster.resolveDID(did);
    log('Document:', doc.didDocument);
    log('Registration:', doc.didDocumentRegistration);
    log('Version', doc.didDocumentMetadata?.versionSequence, 'confirmed:', doc.didDocumentMetadata?.confirmed);

    // Public data is stored on the DID itself. mergeData keeps what is
    // already there and adds the members given.
    await keymaster.mergeData(did, { name: 'Alice', topics: ['gardening'] });

    const updated = await keymaster.resolveDID(did);
    log('Version', updated.didDocumentMetadata?.versionSequence, 'data:', updated.didDocumentData);

    // An earlier version is still there to read.
    const first = await keymaster.resolveDID(did, { versionSequence: 1 });
    log('Version 1 data:', first.didDocumentData);

    // And so is the version that was current at a given time.
    const created = first.didDocumentMetadata!.created!;
    const atCreation = await keymaster.resolveDID(did, { versionTime: created });
    log('At', created, 'the version was', atCreation.didDocumentMetadata?.versionSequence);
}
```

*`identity/create-and-resolve.ts`*

Output:

```text
Created did:cid:…1
Document: {
  "@context": [
    "https://www.w3.org/ns/did/v1"
  ],
  "id": "did:cid:…1",
  "verificationMethod": [
    {
      "id": "#key-1",
      "controller": "did:cid:…1",
      "type": "EcdsaSecp256k1VerificationKey2019",
      "publicKeyJwk": {
        "kty": "EC",
        "crv": "secp256k1",
        "x": "<key 1>",
        "y": "<key 2>"
      }
    }
  ],
  "authentication": [
    "#key-1"
  ],
  "assertionMethod": [
    "#key-1"
  ],
  "capabilityInvocation": [
    "#key-1"
  ]
}
Registration: {
  "version": 1,
  "type": "agent",
  "registry": "hyperswarm"
}
Version 1 confirmed: true
Version 2 data: {
  "name": "Alice",
  "topics": [
    "gardening"
  ]
}
Version 1 data: {}
At <time 1> the version was 1
```

In Python:

```py
from book import Book, run


async def create_and_resolve(book: Book) -> None:
    keymaster, log = book.keymaster, book.log

    # Without a registry, the identity is created on the Keymaster's default
    # registry, which this Keymaster was given as default_registry.
    did = await keymaster.create_id("Alice")
    log("Created", did)

    doc = await keymaster.resolve_did(did)
    log("Document:", doc["didDocument"])
    log("Registration:", doc["didDocumentRegistration"])
    metadata = doc["didDocumentMetadata"]
    log("Version", metadata["versionSequence"], "confirmed:", metadata["confirmed"])

    # Public data is stored on the DID itself. merge_data keeps what is
    # already there and adds the members given.
    await keymaster.merge_data(did, {"name": "Alice", "topics": ["gardening"]})

    updated = await keymaster.resolve_did(did)
    log("Version", updated["didDocumentMetadata"]["versionSequence"], "data:", updated["didDocumentData"])

    # An earlier version is still there to read.
    first = await keymaster.resolve_did(did, {"versionSequence": 1})
    log("Version 1 data:", first["didDocumentData"])

    # And so is the version that was current at a given time.
    created = first["didDocumentMetadata"]["created"]
    at_creation = await keymaster.resolve_did(did, {"versionTime": created})
    log("At", created, "the version was", at_creation["didDocumentMetadata"]["versionSequence"])


run(create_and_resolve)
```

*`identity/create-and-resolve.py`*

Output:

```text
Created did:cid:…1
Document: {
  "@context": [
    "https://www.w3.org/ns/did/v1"
  ],
  "id": "did:cid:…1",
  "verificationMethod": [
    {
      "id": "#key-1",
      "controller": "did:cid:…1",
      "type": "EcdsaSecp256k1VerificationKey2019",
      "publicKeyJwk": {
        "kty": "EC",
        "crv": "secp256k1",
        "x": "<key 1>",
        "y": "<key 2>"
      }
    }
  ],
  "authentication": [
    "#key-1"
  ],
  "assertionMethod": [
    "#key-1"
  ],
  "capabilityInvocation": [
    "#key-1"
  ]
}
Registration: {
  "version": 1,
  "type": "agent",
  "registry": "local"
}
Version 1 confirmed: true
Version 2 data: {
  "name": "Alice",
  "topics": [
    "gardening"
  ]
}
Version 1 data: {}
At <time 1> the version was 1
```

## Public data

`mergeData(did, data)` stores public data on a DID: it adds the members of `data` to the DID's current `didDocumentData`, replaces members it names, and removes a member whose value is `null`. Anyone who resolves the DID can read it, so it suits a display name or a list of topics, never anything private (chapter 7 covers private data). Chapter 4 uses the same calls on assets, DIDs that keep any data an app gives them.

`updateDID(did, { didDocument, didDocumentData })` is the general form. Each part it is given replaces that part of the DID whole, so to change one field, resolve the DID first and pass the part back with the field changed. `mergeData` does this for the data.

An identity can also state an address where it can be found: `publishSite(url)` adds a service entry of type `Site` with that `https` address to the current identity's DID document, and `unpublishSite()` removes it. This is the identity's own claim. Anyone can write any address on their own DID, so a reader must not treat it as proof that the site belongs to that identity without asking the site which DID it serves.

## Names in a wallet

A wallet can give a name to any DID, its own or someone else's, with `addAlias(name, did)`. `listAliases()` lists them, `getAlias(name)` returns the DID for one, and `removeAlias(name)` removes it. Names belong to the wallet: nobody else sees them, and another wallet can use the same name for a different DID. Every Keymaster method that takes a DID also takes a name from the wallet, an alias or an identity's name.

A name is at most 32 characters by default, contains no slash and no unprintable character, and is not `.` or `..`. A Keymaster service puts a name in the path of a request, as in `/did/<name>/check`, so a slash would be read as the start of the next segment and `.` and `..` would be removed from the path before the service saw them.

## Several identities in one wallet

A wallet can hold several identities, for example one for personal use and one for work. Each is created with `createId`, and the newest is the current one. `listIds()` lists them by name, `getCurrentId()` returns the current one, and `setCurrentId(name)` changes it. The current identity is the one that signs and acts when a method is not told which identity to use. A Keymaster service has one wallet, so every caller of the service shares its current identity; chapter 2 comes back to this.

```ts
import type { Book } from '../../../../lib/book.js';

export default async function aliases({ keymaster, newKeymaster, log }: Book) {
    // Bob is another user, with a wallet of his own.
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');

    // In Alice's wallet, a name for Bob's DID. Names are local to the wallet.
    await keymaster.createId('Alice');
    await keymaster.addAlias('bob', bob);
    log('Aliases:', await keymaster.listAliases());

    // A name can be used wherever a DID is accepted.
    const doc = await keymaster.resolveDID('bob');
    log('bob is', doc.didDocument?.id);

    // A name may not contain a slash or be only dots, because a name is used
    // in the path of a request.
    for (const name of ['friends/bob', '..']) {
        try {
            await keymaster.addAlias(name, bob);
        }
        catch (error) {
            log(`${name}:`, (error as Error).message);
        }
    }

    await keymaster.removeAlias('bob');
    log('Aliases:', await keymaster.listAliases());

    // One wallet can hold several identities. The last one created is the
    // current one, which acts when no identity is named.
    await keymaster.createId('Alice at work');
    log('Identities:', await keymaster.listIds(), 'current:', await keymaster.getCurrentId());

    await keymaster.setCurrentId('Alice');
    log('Current:', await keymaster.getCurrentId());
}
```

*`identity/aliases.ts`*

Output:

```text
Aliases: {
  "bob": "did:cid:…1"
}
bob is did:cid:…1
friends/bob: Invalid parameter: alias contains a slash
..: Invalid parameter: alias cannot be only dots
Aliases: {}
Identities: [
  "Alice",
  "Alice at work"
] current: Alice at work
Current: Alice
```

## Backups and recovery

The keys of a wallet's identities are derived from its recovery phrase, which `decryptMnemonic()` returns. A key imported into the wallet, such as a Nostr key given to `importNostr`, is not, and only a backup of the wallet keeps it. Show it to the user once so they can write it down. An app must never log it, store it unencrypted or send it anywhere: anyone with the phrase can sign as every identity in the wallet.

The phrase recovers the keys but not the rest of the wallet: which identities it holds, their names, its aliases. Two kinds of backup store those on the node, encrypted to a key derived from the phrase, so only the phrase can read them:

- `backupWallet()` stores the whole wallet as an asset and records its DID on a DID derived from the phrase. On a new device, `newWallet(phrase, true)` makes a wallet from the phrase alone, and `recoverWallet()` finds that DID and restores the wallet. It throws when it cannot: when the phrase has no backup, when the DID it is given is not a wallet backup, or when the backup was made with another phrase. The DID derived from the phrase also depends on the Keymaster's default registry, so the new Keymaster must use the same default registry as the one that made the backup, and a backup on `local` can be recovered only from the node that holds it.
- `backupId(name)` stores one identity as an asset and records it on the identity's own DID. `recoverId(did)` restores it into a wallet made from the same phrase.

`backupWallet()` refuses a wallet whose backup would be larger than 64 KB, and the error names the wallet's largest field; a wallet with many identities or large imported data is backed up one identity at a time with `backupId`.

A backup reflects the wallet when it was made. Make a new one after creating an identity, adding names the user would want back, or rotating an identity's keys. A backup made before a rotation still works: recovery derives later keys from the phrase until it finds the one the identity's document names, up to 100 rotations ahead.

```ts
import type { Book } from '../../../../lib/book.js';

export default async function backupAndRecover({ keymaster, newKeymaster, log }: Book) {
    await keymaster.createId('Alice');
    await keymaster.createId('Alice at work');

    // The recovery phrase. Show it to the user once, to write down; never
    // log it or send it anywhere.
    const phrase = await keymaster.decryptMnemonic();

    // An encrypted copy of the whole wallet, stored on the node as an asset.
    // The DID derived from the phrase records where it is.
    const backup = await keymaster.backupWallet();
    log('Backup stored at', backup);

    // On a new device: a wallet made from the phrase alone, then the backup
    // that the phrase leads to.
    const device = await newKeymaster();
    await device.newWallet(phrase, true);
    await device.recoverWallet();
    log('Recovered identities:', await device.listIds());

    // One identity can also be backed up on its own DID and recovered by
    // that DID into another wallet made from the same phrase.
    const did = (await keymaster.resolveDID('Alice')).didDocument!.id!;
    await keymaster.backupId('Alice');

    const another = await newKeymaster();
    await another.newWallet(phrase, true);
    log('Recovered', await another.recoverId(did));
}
```

*`identity/backup-and-recover.ts`*

Output:

```text
Backup stored at did:cid:…1
Recovered identities: [
  "Alice",
  "Alice at work"
]
Recovered Alice
```

## Keys

`rotateKeys()` replaces the current identity's signing key with the next key derived from the phrase, and updates the `authentication`, `assertionMethod` and `capabilityInvocation` entries that named the old key. The DID itself does not change, so nothing that refers to it needs updating. Keymaster rotates only an identity whose current version is confirmed.

A DID document can end up in a state where the wallet cannot sign for it, for example when a document edited by hand no longer lists its signing key under `capabilityInvocation`, or when the wallet cannot derive the key the document names (`operation-key-unavailable`). `checkDID(did)` reports such problems as `issues`, says whether the wallet can fix them (`canRepair`) and, if it can, the change it would make (`changes`). `repairDID(did)` makes that change. A healthy identity has no issues. For the wallet as a whole, `checkWallet()` counts the DIDs it holds that no longer resolve or were deleted, and `fixWallet()` removes the deleted ones.

```ts
import type { Book } from '../../../../lib/book.js';

export default async function repair({ keymaster, log }: Book) {
    const did = await keymaster.createId('Alice');

    // Replace the identity's key with the next one derived from the
    // phrase. The DID stays the same.
    await keymaster.rotateKeys();
    const doc = await keymaster.resolveDID(did);
    log('Signing key:', doc.didDocument?.verificationMethod?.[0].id);

    // checkDID reports what would stop the wallet from signing for the DID,
    // and the changes repairDID would make. A healthy identity has no issues.
    const check = await keymaster.checkDID(did);
    log(check);
}
```

*`identity/repair.ts`*

Output:

```text
Signing key: #key-2
{
  "did": "did:cid:…1",
  "type": "agent",
  "versionId": "<cid 1>",
  "confirmed": true,
  "issues": [],
  "changes": null,
  "canRepair": false
}
```

## Nostr

An identity can have a Nostr key, so that the user is the same person on Nostr as on Archon. `addNostr()` derives one from the recovery phrase at the path NIP-06 defines, `m/44'/1237'/<account>'/0/0` with the identity's account, so it is a different key from the one that signs the identity's DID operations, and a Nostr client that derives keys from the same phrase finds the same key for the wallet's first identity. It publishes the public half on the identity's DID as `didDocumentData.nostr` (`{ npub, pubkey }`) and keeps the private key in the wallet. `importNostr(nsec)` uses a key the user already has instead; that key is not derived from the recovery phrase, so only a wallet backup keeps it. `removeNostr()` takes the key off the DID and out of the wallet, and `exportNsec()` returns the private key for a Nostr client, which then holds it too; for an identity with no Nostr key, it throws. An identity that called `addNostr()` before Archon 0.17.0 was given its own signing key as its Nostr key, so exporting it gives the DID's signing key away; `rotateKeys()` gives the identity a new signing key and leaves the Nostr key as it is. Calling `addNostr()` again keeps an identity's existing Nostr key. To replace an imported key, or one given before 0.17.0, with the derived key, call `removeNostr()` and then `addNostr()`; the derived key is a new Nostr identity. A derived key removed and added again comes back the same. Each takes an identity's name; without one it acts on the current identity.

With the key in place, the wallet signs and encrypts as a Nostr client would:

- `signNostrEvent(event)` takes an event's `created_at`, `kind`, `tags` and `content` and returns it with the `id`, `pubkey` and `sig` that NIP-01 defines, signed as the current identity. Keymaster does not send the event anywhere; the app publishes it to the relays it chooses.
- `nip44Encrypt(peer, plaintext)` and `nip44Decrypt(peer, ciphertext)` encrypt and decrypt with NIP-44 between the identity's key and another Nostr key, given as its 64-character hex `pubkey`. The peer's key can come from its DID's `didDocumentData.nostr`, so two Archon identities can exchange NIP-44 messages through Nostr relays without exchanging keys first.

A name registered with Herald (chapter 5) also works as a Nostr address: Herald answers NIP-05 lookups (`/.well-known/nostr.json?name=<name>`) with the key the name's DID publishes, so a Nostr client that checks `name@domain` finds the user's key. Chapter 9 covers paying such a name, including Nostr zaps.

The published key is a claim like any other public data (chapter 14): it says which Nostr key the identity uses, and an event signed by that key was signed by whoever holds it, which after `exportNsec` includes the Nostr client it was given to.

```ts
import CipherNode from '@didcid/cipher/node';
import type { Book } from '../../../../lib/book.js';

// Two identities get Nostr keys, publish them on their DIDs, sign an event
// and exchange a NIP-44 message.
export default async function nostr({ keymaster, newKeymaster, log }: Book) {
    const alice = await keymaster.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');

    // Each derives a Nostr key from its recovery phrase, apart from its
    // identity's signing key, and publishes the public half on its DID.
    const alicesKeys = await keymaster.addNostr();
    const bobsKeys = await bobsWallet.addNostr();
    log('Alice on Nostr:', alicesKeys.npub);

    // Anyone who resolves the DID reads the key there.
    const published = (await bobsWallet.resolveDID(alice)).didDocumentData as { nostr?: unknown };
    log('Published on her DID:', published.nostr);

    // Alice signs a Nostr event (kind 1, a short note) as her current identity.
    const event = await keymaster.signNostrEvent({
        created_at: 1767225600,
        kind: 1,
        tags: [],
        content: 'Hello from an Archon identity',
    });
    log('Signed by her key:', event.pubkey === alicesKeys.pubkey);

    // Any Nostr client checks it the same way: the event's ID is the SHA-256
    // of its serialized fields, signed with BIP-340 Schnorr.
    const cipher = new CipherNode();
    const id = cipher.hashMessage(JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content]));
    log('ID matches:', id === event.id, 'signature valid:', cipher.verifySchnorr(id, event.sig!, event.pubkey!));

    // NIP-44 encrypts between two Nostr keys. Alice encrypts to the key Bob
    // published, and Bob decrypts with hers.
    const bobsKey = ((await keymaster.resolveDID(bob)).didDocumentData as { nostr: { pubkey: string } }).nostr.pubkey;
    const ciphertext = await keymaster.nip44Encrypt(bobsKey, 'Meet at the seed library');
    log('Bob reads:', await bobsWallet.nip44Decrypt(alicesKeys.pubkey, ciphertext));
    log('Bob used the key he published:', bobsKey === bobsKeys.pubkey);
}
```

*`identity/nostr.ts`*

Output:

```text
Alice on Nostr: <key 1>
Published on her DID: {
  "npub": "<key 1>",
  "pubkey": "<key 2>"
}
Signed by her key: true
ID matches: true signature valid: true
Bob reads: Meet at the seed library
Bob used the key he published: true
```

## Finding DIDs and following changes

A wallet knows the DIDs it created and the ones it was given. An app that lists DIDs by what they say, such as every identity that lists gardening among its topics, asks the node. These are methods of the Gatekeeper client the Keymaster was built on, `GatekeeperClient` or `DrawbridgeClient`, and the node's routes are public.

- `queryDocs(where)` (`POST /api/v1/query`) returns the DIDs whose public data matches. `where` has one key, a path into `didDocumentData`, whose value is `{ $in: [...] }`: a DID matches when the value at the path equals one of the values listed. In a path, `a.b` follows members and numeric segments index arrays, `a[*]` takes any element of an array and `a[*].b` the member `b` of any element, and `a.*` takes any key of an object and `a.*.b` the member `b` of any of its values. Only the first key of `where` is read, and `$in` is the only operator.
- `searchDocs(q)` (`GET /api/v1/search?q=`) returns the DIDs whose public data, written as JSON, contains the text `q`. It is a substring test, so it suits a quick lookup rather than an app's queries.

Both read only `didDocumentData`, the current version of each DID, and both return DIDs in the order the node first indexed them. To read what the DIDs say, resolve them.

`resolveVersions(dids)` (`POST /api/v1/dids/versions`) returns every version of each DID, oldest first, each what `resolveDID` returns for that `versionSequence` without its `didResolutionMetadata`, and an empty list for a DID the node cannot resolve. The route takes at most 100 DIDs, each named once; the client takes any number, asks for each distinct DID once in batches of 100, and answers every position of the list it was given. An app that needs a DID's history reads it from here and applies its own rules to the versions, rather than reading the node's events and applying their operations itself, which would repeat what resolution does.

`resolveVersionId(versionId)` (`GET /api/v1/versions/:versionId`) reads a version from its version ID alone, without the DID: the node finds the DID the operation targets and answers what `resolveDID(did, { versionId })` answers. A version ID the DID's history does not contain is `notFound`.

To keep such a view current, an app follows the node's changes. `listChanges({ since, limit })` (`GET /api/v1/changes`) lists the DIDs whose histories changed on the node after the sequence `since`, in the order the node changed them, each DID once at its latest change, at most `limit` (1 to 1000) a page. The answer also has the node's latest `sequence` and an `epoch`. Asked without `since`, it lists nothing and gives only those two, which is where an app starts:

1. Ask without `since`, and keep the epoch and sequence.
2. Find and read what the view needs, with `queryDocs` and `resolveVersions`.
3. Ask with `since` set to the sequence kept, read the DIDs listed again with `resolveVersions`, update the view, and keep the sequence of the last change listed. Ask again while a page comes back full.
4. When the epoch differs from the one kept, the node has rebuilt its histories, at a restart or a reset, and the sequences kept mean nothing: discard the page and start again from step 1.

Sequences and epochs belong to one node and one build of its histories. Never compare them across nodes, and an app that switches to another node starts again from step 1. Follow this feed, not the node's events feed (`listEvents`), which is ordered by the time of each event, so a change that arrives late can sort anywhere in it.

A DID that changed can stop matching, and a DID the app has not seen can start to. The feed lists every DID that changed, so the app tests each against its own rule, as the example does, rather than asking `queryDocs` again for each page.

```ts
import type { Book } from '../../../../lib/book.js';

export default async function findAndFollow({ keymaster, gatekeeper, log }: Book) {
    const alice = await keymaster.createId('Alice');
    await keymaster.mergeData(alice, { name: 'Alice', topics: ['gardening', 'bees'] });

    const bob = await keymaster.createId('Bob');
    await keymaster.mergeData(bob, { name: 'Bob', topics: ['chess'] });

    // The node's query matches public data. `topics[*]` matches any element
    // of the array at didDocumentData.topics.
    const query = { 'topics[*]': { $in: ['gardening'] } };
    log('Gardeners:', await gatekeeper.queryDocs(query));

    // Text search matches anywhere in the JSON of the public data.
    log('Search for "chess":', await gatekeeper.searchDocs('chess'));

    // The view the app keeps: the current data of each gardener.
    const view = new Map<string, unknown>();
    // Public data is any JSON its controller chose, so check its shape.
    const gardens = (data: unknown) => {
        const topics = (data as { topics?: unknown } | undefined)?.topics;
        return Array.isArray(topics) && topics.includes('gardening');
    };
    const apply = async (dids: string[]) => {
        for (const [did, versions] of zip(dids, await gatekeeper.resolveVersions(dids))) {
            // A DID with no history (removed meanwhile) is absent from the view.
            const data = versions.at(-1)?.didDocumentData;
            if (gardens(data)) view.set(did, data);
            else view.delete(did);
        }
    };

    // Reading everything: where the node stands first, then the query, so a
    // DID that changes in between is also in the feed after that sequence.
    // Asked without `since`, the changes feed returns only an epoch and its
    // latest sequence.
    const sync = async () => {
        const start = await gatekeeper.listChanges();
        view.clear();
        await apply(await gatekeeper.queryDocs(query));
        return start;
    };
    let { epoch, sequence } = await sync();
    log('View:', [...view.keys()]);

    // Bob takes up gardening. Alice adds a topic.
    await keymaster.mergeData(bob, { topics: ['chess', 'gardening'] });
    await keymaster.mergeData(alice, { topics: ['gardening', 'bees', 'compost'] });

    // Follow the feed from the sequence held, a page at a time.
    for (;;) {
        const page = await gatekeeper.listChanges({ since: sequence, limit: 1000 });

        if (page.epoch !== epoch) {
            // The node rebuilt its histories, so the sequences held mean
            // nothing now: read everything again and follow from there.
            log('New epoch: reading everything again');
            ({ epoch, sequence } = await sync());
            continue;
        }

        const dids = page.changes.map(change => change.did);
        log('Changed since', sequence, ':', dids.length, 'DIDs');
        await apply(dids);

        if (page.changes.length) sequence = page.changes[page.changes.length - 1].sequence;
        if (page.changes.length < 1000) break;
    }

    log('View:', Object.fromEntries(view));

    // A version ID alone is enough to read that version: the node finds the
    // DID its operation targets.
    const [aliceVersions] = await gatekeeper.resolveVersions([alice]);
    const second = aliceVersions[1].didDocumentMetadata!.versionId!;
    const version = await gatekeeper.resolveVersionId(second);
    log('Version', version.didDocumentMetadata?.versionSequence, 'of', version.didDocument?.id, ':', version.didDocumentData);
}

function zip<A, B>(as: A[], bs: B[]): [A, B][] {
    return as.map((a, index) => [a, bs[index]]);
}
```

*`identity/find-and-follow.ts`*

Output:

```text
Gardeners: [
  "did:cid:…1"
]
Search for "chess": [
  "did:cid:…2"
]
View: [
  "did:cid:…1"
]
Changed since 8 : 2 DIDs
View: {
  "did:cid:…1": {
    "name": "Alice",
    "topics": [
      "gardening",
      "bees",
      "compost"
    ]
  },
  "did:cid:…2": {
    "name": "Bob",
    "topics": [
      "chess",
      "gardening"
    ]
  }
}
Version 2 of did:cid:…1 : {
  "name": "Alice",
  "topics": [
    "gardening",
    "bees"
  ]
}
```


# 4. Data: a DID as a pointer, and content by CID

**At the end of this chapter** you can keep any data under a DID that never changes, update it so that every reader can check who wrote each version, read any version back, store text, bytes and files on a node by CID, read them whole, with a limit or a byte range at a time, and offer a file as a download.

**It needs** chapter 3: creating an identity and resolving a DID. The examples are given a Keymaster with a new wallet, and the node.

**Examples:** `pointer.ts`, `content.ts` and `files.ts`, all in `examples/pointers/`, run in-process. `pointer.py` is `pointer.ts` in Python, run against a node.

## A DID as a pointer

An identity is one kind of DID. An *asset* is the other: a DID with no keys of its own, controlled by an identity, that holds whatever JSON its controller gives it. That makes a DID a pointer an app can use for any data:

- **It never changes.** The DID is fixed when the asset is created. Whatever refers to it (a link, a QR code, another DID's data) keeps working through every change to the data.
- **Only its controller can change it.** Each change is an update signed with the controller's key, and a node accepts an update only with a valid signature over exactly what the update contains. A reader does not have to trust whoever passed the data on: the node checks each signature against the controller's key at the time, and a reader can ask it to check them again (`resolveDID(did, { verify: true })`).
- **Every version is kept.** A change is a new version. A reader asks for the latest, or for an earlier one by number, by time or by version ID, as chapter 3 describes.
- **Anyone with the DID can read it**, from any node that has it. On `hyperswarm`, nodes pass its operations to their peers as they arrive, best effort, so a node can miss one or learn it later from a peer that kept it. On a chain registry, the operations are also anchored in a block, which every node that follows that chain reads. On `local`, only the node that created it has it (chapter 3, "Creating an identity").

`createAsset(data, { registry, controller, alias })` creates one, controlled by the current identity or by the identity `controller` names, and returns its DID. `data` is any JSON value that JavaScript does not read as false (so not `""`, `0`, `false` or `null`), usually an object. `mergeData(did, data)` changes the members of an object it names and keeps the others, and `updateDID(did, { didDocumentData })` replaces the data whole. `resolveAsset(did, options)` returns just the data, or `{}` for a DID that was deleted; `resolveDID` returns the whole document, with the version in its metadata.

`transferAsset(did, identity)` gives the asset to another controller, who signs its updates from then on. `revokeDID(did)` deletes it: it resolves as deactivated and takes no more updates. An asset created with `validUntil` is removed by the node's garbage collection after that time, which suits data that should not outlive its use, such as a challenge.

```ts
import type { Book } from '../../../../lib/book.js';

// A publisher keeps one DID that names its app's latest release. The DID
// never changes; each release is a new version of it, signed by the
// publisher, and anyone who has the DID reads it from any node that has it.
export default async function pointer({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    await keymaster.createId('Publisher');

    // An asset holds whatever JSON its controller gives it.
    const release = await keymaster.createAsset({ version: '1.0.0', notes: 'First release.' }, { alias: 'release' });

    // Each change is an update that the controller signs. mergeData changes
    // the members it names and keeps the others.
    await keymaster.mergeData('release', { version: '1.1.0', notes: 'Faster sync.' });
    const second = await keymaster.resolveDID(release);
    const between = new Date().toISOString();
    await new Promise(resolve => setTimeout(resolve, 10));
    await keymaster.mergeData('release', { version: '1.2.0', notes: 'Offline mode.' });

    // A reader needs only the DID and a node. It reads the latest version,
    // or any earlier one.
    const reader = await newKeymaster();
    const latest = await reader.resolveDID(release);
    log('Latest:', latest.didDocumentData, 'version', latest.didDocumentMetadata?.versionSequence, 'confirmed:', latest.didDocumentMetadata?.confirmed);
    log('First:', (await reader.resolveDID(release, { versionSequence: 1 })).didDocumentData);
    log('Before the third:', (await reader.resolveDID(release, { versionTime: between })).didDocumentData);
    log('By its version ID:', (await reader.resolveDID(release, { versionId: second.didDocumentMetadata?.versionId })).didDocumentData);

    // The whole history, oldest first, as the node resolves each version.
    const [history] = await gatekeeper.resolveVersions([release]);
    log('History:', history.map(version => (version.didDocumentData as { version: string }).version));

    // Only the controller can sign an update. The reader's wallet holds no
    // identity that controls the release, so it cannot sign one.
    try {
        await reader.mergeData(release, { version: '9.9.9' });
    } catch (error) {
        log('The reader changes it:', (error as Error).message);
    }

    // And a node accepts an update only with a valid signature of the
    // controller over exactly what it contains. Here the publisher's last
    // update is altered after it was signed, to follow the latest version
    // with other data, and refused.
    const [events] = await gatekeeper.exportDIDs([release]);
    const signed = events.at(-1)!.operation;
    const altered = { ...signed, previd: latest.didDocumentMetadata?.versionId, doc: { didDocumentData: { version: '9.9.9', notes: 'Not from the publisher.' } } };
    try {
        log('An altered update accepted:', await gatekeeper.updateDID(altered));
    } catch (error) {
        log('An altered update:', (error as Error).message);
    }
    log('Still:', (await reader.resolveDID(release)).didDocumentData);
}
```

*`pointers/pointer.ts`*

Output:

```text
Latest: {
  "version": "1.2.0",
  "notes": "Offline mode."
} version 3 confirmed: true
First: {
  "version": "1.0.0",
  "notes": "First release."
}
Before the third: {
  "version": "1.1.0",
  "notes": "Faster sync."
}
By its version ID: {
  "version": "1.1.0",
  "notes": "Faster sync."
}
History: [
  "1.0.0",
  "1.1.0",
  "1.2.0"
]
The reader changes it: Unknown ID
An altered update accepted: false
Still: {
  "version": "1.2.0",
  "notes": "Offline mode."
}
```

The reader's wallet cannot even sign an update, since it holds no identity that controls the release (`Unknown ID`). The altered operation reaches the node and is refused: its signature does not match what it now contains, so `updateDID` returns false and nothing changes.

In Python:

```py
"""A publisher keeps one DID that names its app's latest release, as
pointer.ts does."""
import asyncio
from datetime import datetime, timezone

from book import Book, run


async def pointer(book: Book) -> None:
    keymaster, log = book.keymaster, book.log
    await keymaster.create_id("Publisher")

    # An asset holds whatever JSON its controller gives it.
    release = await keymaster.create_asset({"version": "1.0.0", "notes": "First release."}, {"alias": "release"})

    # Each change is an update that the controller signs.
    await keymaster.merge_data("release", {"version": "1.1.0", "notes": "Faster sync."})
    second = await keymaster.resolve_did(release)
    between = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    await asyncio.sleep(0.01)
    await keymaster.merge_data("release", {"version": "1.2.0", "notes": "Offline mode."})

    # A reader needs only the DID and a node.
    reader = await book.new_keymaster()
    latest = await reader.resolve_did(release)
    log("Latest:", latest["didDocumentData"], "version", latest["didDocumentMetadata"]["versionSequence"])
    log("First:", (await reader.resolve_did(release, {"versionSequence": 1}))["didDocumentData"])
    log("Before the third:", (await reader.resolve_did(release, {"versionTime": between}))["didDocumentData"])
    log("By its version ID:", (await reader.resolve_did(release, {"versionId": second["didDocumentMetadata"]["versionId"]}))["didDocumentData"])

    # Only the controller can sign an update.
    try:
        await reader.merge_data(release, {"version": "9.9.9"})
    except Exception as error:
        log("The reader changes it:", str(error))
    log("Still:", (await reader.resolve_did(release))["didDocumentData"])


run(pointer)
```

*`pointers/pointer.py`*

Output:

```text
Latest: {
  "version": "1.2.0",
  "notes": "Offline mode."
} version 3
First: {
  "version": "1.0.0",
  "notes": "First release."
}
Before the third: {
  "version": "1.1.0",
  "notes": "Faster sync."
}
By its version ID: {
  "version": "1.1.0",
  "notes": "Faster sync."
}
The reader changes it: Unknown ID
Still: {
  "version": "1.2.0",
  "notes": "Offline mode."
}
```

Two things limit what goes on a DID. It is public: anyone who can reach a node that has it reads every version, so private data goes in a vault or an encrypted asset (chapter 7). And it is small: the data travels in the signed operation, which both Gatekeepers refuse when the whole operation, as compact JSON, is longer than 65,536 UTF-16 code units (a character outside the Basic Multilingual Plane, such as most emoji, counts as two). Anything larger goes on IPFS, and the DID holds its CID.

## Content by CID

Each node runs IPFS. What an app stores there is named by its CID, a content identifier derived from the bytes: the same bytes always get the same CID, and a CID always names the same bytes. So a CID suits content that never changes, such as one version of a document or one release's file, and a DID suits the one name that stays while the content changes, holding the CID of the current content.

These are methods of the node's client, `GatekeeperClient` or `DrawbridgeClient`, and the routes are public:

- `addText(text)` and `addData(buffer)` store text and bytes and return the CID (`POST /api/v1/ipfs/text`, `/api/v1/ipfs/data`). Each takes at most `ARCHON_GATEKEEPER_UPLOAD_LIMIT`, 10 MB by default. Through Drawbridge, `addData` takes at most 10 MB whatever that setting says, because Drawbridge reads the body itself before passing it on.
- `getText(cid, limit)` and `getData(cid, limit)` read them back (`GET /api/v1/ipfs/text/:cid`, `/api/v1/ipfs/data/:cid`). The node reads at most `ARCHON_GATEKEEPER_DOWNLOAD_LIMIT`, 10 MB by default, or `limit` bytes where that is less; for more, it answers `413` with `{ "error": "Content too large", "limit": <bytes> }`, and the client throws. An app that reads content named by someone else, such as a CID in a user's post, gives the limit it can handle rather than reading everything and checking afterwards.
- `addDataStream(stream)` uploads a stream of any size (`POST /api/v1/ipfs/stream`), and `getDataStream(cid)` reads one back as it arrives.

The node that stores content pins it, so its IPFS keeps it. Another node can read it by CID through IPFS while a node that holds it is reachable, but keeps it only if it pins it too, so content an app relies on is stored through a node the app trusts to keep it.

Content on IPFS is as public as data on a DID: anyone who has the CID reads it. Encrypt it first if it is private (chapter 7).

```ts
import type { Book } from '../../../../lib/book.js';

// Content stored on the node's IPFS is named by its CID, which is derived
// from the bytes: the same bytes always have the same CID, and a CID always
// names the same bytes. A DID gives changing content one name that stays.
export default async function content({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    // Text and bytes, stored and read back by CID.
    const text = await gatekeeper.addText('# Release notes\n\nOffline mode.\n');
    log('Text:', JSON.stringify(await gatekeeper.getText(text)));
    log('The same text again has the same CID:', await gatekeeper.addText('# Release notes\n\nOffline mode.\n') === text);

    const bytes = await gatekeeper.addData(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    log('Bytes:', (await gatekeeper.getData(bytes))?.toString('hex'));

    // A reader that takes no more than it can handle says so: content larger
    // than the limit is refused, not cut short.
    try {
        await gatekeeper.getText(text, 10);
    } catch (error) {
        log('Read with a limit of 10 bytes:', (error as Error).message);
    }

    // A document whose text changes: the DID holds the document's title and
    // the CID of its current text, and an edit stores the new text and
    // points the DID at it.
    await keymaster.createId('Author');
    const doc = await keymaster.createAsset({ title: 'Release notes', content: text });
    const edited = await gatekeeper.addText('# Release notes\n\nOffline mode, and faster sync.\n');
    await keymaster.mergeData(doc, { content: edited });

    // A reader resolves the DID, then reads the text it names. An earlier
    // version of the DID still names the earlier text.
    const reader = await newKeymaster();
    const now = await reader.resolveAsset(doc) as { title: string, content: string };
    const then = await reader.resolveAsset(doc, { versionSequence: 1 }) as { content: string };
    log('Now:', JSON.stringify(await gatekeeper.getText(now.content)));
    log('Version 1:', JSON.stringify(await gatekeeper.getText(then.content)));
}
```

*`pointers/content.ts`*

Output:

```text
Text: "# Release notes\n\nOffline mode.\n"
The same text again has the same CID: true
Bytes: 89504e470d0a1a0a
Read with a limit of 10 bytes: Content too large: more than 10 bytes
Now: "# Release notes\n\nOffline mode, and faster sync.\n"
Version 1: "# Release notes\n\nOffline mode.\n"
```

## Files, streams and downloads

A file asset is a DID whose data names a file: `{ file: { cid, filename, type, bytes } }`. `createFile(buffer, { filename })` stores the bytes and creates one, with the type found from the bytes. `createFileStream(stream, { filename, contentType, bytes })` does the same from a stream, without holding the file in memory, with the type it is given (`application/octet-stream` by default) and the size it counts if none is given; `updateFile` and `updateFileStream` point the DID at a new file. `getFile(did)` returns the file asset with its bytes read in, under the node's download limit, so a large file is read by streaming instead. Chapter 7 covers images, which add their dimensions.

`streamData(cid, { range, type, filename, method })` reads a file through `GET /api/v1/ipfs/stream/:cid` and returns the node's status, headers and the body as it arrives, unbuffered:

- **A byte range.** `range: 'bytes=0-15'` (or `bytes=100-`, or `bytes=-100` for the last hundred) answers `206` with `Content-Range: bytes 0-15/<size>` and only those bytes, which is how a player seeks in a recording or a reader opens one page of a PDF. A range that starts at or past the end answers `416` with `Content-Range: bytes */<size>`. A malformed range, or several, is ignored and the whole file is sent. `method: 'HEAD'` returns the headers alone, with the size in `Content-Length`.
- **A type.** The node sends a stored file with the `Content-Type` that `type` asks for only when it is one of a fixed list: `application/octet-stream`, `application/pdf`, `application/json`, `text/plain`, the common image types (PNG, JPEG, GIF, WebP and AVIF) and the common audio and video types. Anything else, such as `text/html`, `image/svg+xml` or `text/csv`, is sent as `application/octet-stream`. Anyone can store bytes on a node, so this keeps a stored file from acting as a page of the node's site. Every answer also has `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox; default-src 'none'`.
- **A download.** `filename` adds a `Content-Disposition: attachment` header with that file name, so a browser that follows the link saves the file under that name. A link to `<node>/api/v1/ipfs/stream/<cid>?filename=<name>` does the same from a page.

An app can link to the stream route directly, since it is public, or pass a read on through its own server; Drawbridge passes the range, the status and the headers on unchanged.

```ts
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Readable } from 'node:stream';
import GatekeeperClient from '@didcid/clients/gatekeeper';
import type { GatekeeperInterface } from '@didcid/clients/gatekeeper-types';
import type Gatekeeper from '@didcid/gatekeeper';
import { createGatekeeperApp } from '../../../../../../services/gatekeeper/server/src/gatekeeper-api.ts';
import config from '../../../../../../services/gatekeeper/server/src/config.js';
import type { Book } from '../../../../lib/book.js';

// A file asset is a DID that names a file stored by CID, with its name, type
// and size. The file is uploaded as a stream, and read back whole or a byte
// range at a time through the node's stream route.
export default async function files({ keymaster, gatekeeper, log }: Book) {
    await keymaster.createId('Publisher');

    // 1,000 rows of a dataset, made one at a time and uploaded as a stream:
    // createFileStream does not hold the whole file in memory.
    async function* rows() {
        for (let i = 0; i < 1000; i++) {
            yield Buffer.from(`${i},${(i * 7) % 100}\n`);
        }
    }
    const dataset = await keymaster.createFileStream(Readable.from(rows()), {
        filename: 'readings.csv',
        contentType: 'text/csv',
    });
    const { filename, type, bytes, cid } = (await keymaster.resolveAsset(dataset) as { file: { filename: string, type: string, bytes: number, cid: string } }).file;
    log('The file asset:', { filename, type, bytes });

    // An app reads the node's routes over HTTP. Here the example serves its
    // in-process node's API itself.
    const node = await serve(gatekeeper);
    try {
        const client = await GatekeeperClient.create({ url: node.url, waitUntilReady: false });

        // A byte range: 206, the range in Content-Range, and only those bytes.
        const part = await client.streamData(cid, { range: 'bytes=0-15' });
        log('Range 0-15:', part.status, part.headers['content-range'], JSON.stringify(await read(part.body)));

        // A range that starts past the end: 416, with the size.
        const past = await client.streamData(cid, { range: `bytes=${bytes}-` });
        log('Past the end:', past.status, past.headers['content-range']);

        // The whole file as a download. The node sends a stored file only as
        // one of a few safe types; text/csv is not one of them, so it is sent
        // as bytes, and the browser saves it under the file name.
        const download = await client.streamData(cid, { type, filename });
        // The file name, whether or not the header quotes it.
        const saveAs = /filename="?([^";]+)"?/.exec(String(download.headers['content-disposition']))?.[1];
        log('Download:', download.status, download.headers['content-type'], 'save as', saveAs, (await read(download.body)).length, 'bytes');
    }
    finally {
        await node.close();
    }
}

async function read(body: AsyncIterable<Uint8Array>): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of body) {
        chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString();
}

async function serve(gatekeeper: GatekeeperInterface): Promise<{ url: string, close(): Promise<void> }> {
    const { app } = createGatekeeperApp({
        gatekeeper: gatekeeper as Gatekeeper,
        config: { ...config, adminApiKey: '', fallbackURL: '', confirmFallbackURL: '' },
        ready: true,
        httpLogging: false,
    });
    const server = await new Promise<Server>(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    return {
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        close: () => new Promise<void>(resolve => server.close(() => resolve())),
    };
}
```

*`pointers/files.ts`*

Output:

```text
The file asset: {
  "filename": "readings.csv",
  "type": "text/csv",
  "bytes": 6790
}
Range 0-15: 206 bytes 0-15/6790 "0,0\n1,7\n2,14\n3,2"
Past the end: 416 bytes */6790
Download: 200 application/octet-stream save as readings.csv 6790 bytes
```


# 5. Sign-in

**At the end of this chapter** you can sign users in to an app with their wallets: create a challenge, hand it to a wallet, check the answer, and keep a session. You can also sign users in through Herald, the node's OpenID Connect provider, from an app that already speaks OpenID Connect.

**It needs** chapter 3, and a Keymaster with an identity of the app's own. The last example needs a node running Herald; the others are given a Keymaster.

**Examples:** `challenge.ts` and `web-login.ts`, run in-process, and `herald-oidc.ts`, run against a node, all in `examples/sign-in/`. `challenge.py` is `challenge.ts` in Python, run against a node.

## Challenge and response

An app proves who a user is by asking their wallet. It never stores a password, and it never holds the user's keys.

1. The app creates a challenge with `createChallenge(challenge, options)`. A challenge is an asset DID controlled by the app's identity. Its contents can name a `callback`, the address where a wallet sends its answer, and the `credentials` the app asks for (chapter 6). It expires after an hour unless `validUntil` says otherwise, and it is created on `hyperswarm`, or on `local` when the app's identity is on `local`.
2. The user's wallet answers with `createResponse(challenge)`. The response is another asset DID, created by the user's identity and encrypted to the app's, so only the app can read it.
3. The app checks the answer with `verifyResponse(response)`. It returns the `challenge` the response answers, `match`, and the `responder`, the user's DID.

`responder` is the identity that created the response, and only while the response is still at its first version. An asset's owner can transfer it to any identity and replace its contents first, and the contents are encrypted with a key made for the purpose, so nothing in a later version shows who wrote it. A response that has been changed has no responder and does not match.

`verifyResponse` does not know which browser or session the challenge was given to, and anyone who sees a challenge can answer it. The app has to check that the challenge in the answer is one it gave to the browser that is signing in. The next section shows how.

```ts
import type { Book } from '../../../../lib/book.js';

export default async function challenge({ keymaster, newKeymaster, log }: Book) {
    // The app has an identity of its own, in its own wallet.
    const app = await keymaster.createId('Example app');

    // Alice's identity is in her wallet: a browser extension, a phone or a web
    // wallet. The app never sees her keys.
    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');

    // 1. The app creates a challenge. It expires after an hour unless
    //    `validUntil` says otherwise.
    const challenge = await keymaster.createChallenge();
    log('Challenge:', challenge);
    log('Challenge controlled by the app:', (await keymaster.resolveDID(challenge)).didDocument?.controller === app);

    // 2. Alice's wallet answers it. The response is a DID too, encrypted to
    //    the app, and created by Alice.
    const response = await alicesWallet.createResponse(challenge);
    log('Response:', response);

    // 3. The app checks the answer.
    const verified = await keymaster.verifyResponse(response);
    log('Answers the challenge:', verified.challenge === challenge);
    log('Match:', verified.match);
    log('Responder is Alice:', verified.responder === alice);

    // Anyone can answer a challenge they have seen. What signs Alice in is
    // her answer to the challenge this app gave to her browser, which the app
    // checks itself: verifyResponse names the challenge, not who it was for.
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');
    const bobsAnswer = await keymaster.verifyResponse(await bobsWallet.createResponse(challenge));
    log('Bob answered the same challenge too:', bobsAnswer.match && bobsAnswer.responder === bob);
}
```

*`sign-in/challenge.ts`*

Output:

```text
Challenge: did:cid:…1
Challenge controlled by the app: true
Response: did:cid:…2
Answers the challenge: true
Match: true
Responder is Alice: true
Bob answered the same challenge too: true
```

In Python:

```py
from book import Book, run


async def challenge(book: Book) -> None:
    keymaster, log = book.keymaster, book.log

    # The app has an identity of its own, in its own wallet.
    app = await keymaster.create_id("Example app")

    # Alice's identity is in her wallet: a browser extension, a phone or a web
    # wallet. The app never sees her keys.
    alices_wallet = await book.new_keymaster()
    alice = await alices_wallet.create_id("Alice")

    # 1. The app creates a challenge. It expires after an hour unless
    #    `validUntil` says otherwise.
    challenge = await keymaster.create_challenge()
    log("Challenge:", challenge)
    controller = (await keymaster.resolve_did(challenge))["didDocument"]["controller"]
    log("Challenge controlled by the app:", controller == app)

    # 2. Alice's wallet answers it. The response is a DID too, encrypted to
    #    the app, and created by Alice.
    response = await alices_wallet.create_response(challenge)
    log("Response:", response)

    # 3. The app checks the answer.
    verified = await keymaster.verify_response(response)
    log("Answers the challenge:", verified["challenge"] == challenge)
    log("Match:", verified["match"])
    log("Responder is Alice:", verified.get("responder") == alice)

    # Anyone can answer a challenge they have seen. What signs Alice in is
    # her answer to the challenge this app gave to her browser, which the app
    # checks itself: verify_response names the challenge, not who it was for.
    bobs_wallet = await book.new_keymaster()
    bob = await bobs_wallet.create_id("Bob")
    bobs_answer = await keymaster.verify_response(await bobs_wallet.create_response(challenge))
    log("Bob answered the same challenge too:", bobs_answer["match"] and bobs_answer.get("responder") == bob)


run(challenge)
```

*`sign-in/challenge.py`*

Output:

```text
Challenge: did:cid:…1
Challenge controlled by the app: true
Response: did:cid:…2
Answers the challenge: true
Match: true
Responder is Alice: true
Bob answered the same challenge too: true
```

`verifyResponse` takes `retries` and `delay` (in milliseconds) to wait for a response that has not reached the app's node yet. A response created on `hyperswarm` on the user's node takes a moment to reach the app's node.

## Getting the challenge to the wallet

The user's wallet is usually not where the app runs, and often not even in the browser that asked: it is a browser extension, a phone, or a web wallet.

- **A link:** `archon://auth?challenge=<DID>`. The browser extension and the Android app open it.
- **A QR code** of the same link, for a phone.
- **A web wallet's address** with `?challenge=<DID>`, for a user whose wallet is a web page.

When the challenge names a `callback`, the wallet posts `{ "response": "<DID>" }` there. The wallet is not the browser that asked, so the callback signs nobody in. It records who answered the challenge, and the browser that asked collects the sign-in afterwards. The app knows which browser that is because it bound the challenge to the browser when it gave the challenge out, with a cookie.

The example below is a whole app in three routes: `GET /challenge` gives the browser a challenge and a cookie that binds it, `POST /callback` takes the wallet's answer, and `POST /login` tells the browser who answered, signs it in once the user confirms that identity is theirs, and uses the challenge up. Anyone who sees a challenge, for example over the user's shoulder, can answer it too, so `/login` refuses a challenge that two identities answered, and signs in only the identity the user confirmed. Its session expires after a day, on the server and in the cookie.

```ts
import express from 'express';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Book } from '../../../../lib/book.js';

// A web app that signs users in with their wallets, in three routes:
//
//   GET  /challenge  a challenge for the browser to show, bound to it by a cookie
//   POST /callback   where a wallet sends its answer; nobody is signed in here
//   POST /login      signs in the browser that asked, once its challenge is answered
//
// The wallet is not the browser that asked: it may be a phone that scanned a
// QR code. So the answer goes to the callback, and the browser collects it.
// A challenge is an asset anyone on the network can read, so anyone can answer
// it: the browser is shown who answered and signs in only once the user
// confirms that identity is theirs, and a challenge two identities answered
// signs nobody in.
//
// The maps below stand in for the app's store; a real app also drops
// challenges nobody answered.
export default async function webLogin({ keymaster, newKeymaster, log }: Book) {
    await keymaster.createId('Example app');

    const asked = new Map<string, string>();        // browser cookie -> challenge
    const answered = new Map<string, Set<string>>(); // challenge -> responders
    const sessions = new Map<string, { did: string, expires: number }>(); // session cookie -> DID
    const SESSION_LIFETIME = 24 * 60 * 60 * 1000;

    const cookie = (req: express.Request, name: string) =>
        req.headers.cookie?.split(';').map(part => part.trim().split('=')).find(([key]) => key === name)?.[1];

    const app = express();
    app.use(express.json());

    app.get('/challenge', async (req, res) => {
        const challenge = await keymaster.createChallenge({ callback: `${base}/callback`, description: 'Sign in to the example app' });
        const mark = randomBytes(32).toString('base64url');
        asked.set(mark, challenge);
        res.cookie('asked', mark, { httpOnly: true, sameSite: 'strict' });
        res.json({ challenge, link: `archon://auth?challenge=${encodeURIComponent(challenge)}` });
    });

    app.post('/callback', async (req, res) => {
        const { response } = req.body ?? {};
        if (typeof response !== 'string' || !response.startsWith('did:')) {
            res.status(400).json({ error: 'expected the DID of a response' });
            return;
        }

        // Waits up to ten seconds for the response to reach this node.
        const verified = await keymaster.verifyResponse(response, { retries: 10 });
        if (!verified.match || !verified.responder || ![...asked.values()].includes(verified.challenge)) {
            res.status(401).json({ error: 'not an answer to a challenge of this app' });
            return;
        }
        const responders = answered.get(verified.challenge) ?? new Set<string>();
        answered.set(verified.challenge, responders.add(verified.responder));
        res.json(true);
    });

    app.post('/login', (req, res) => {
        const mark = cookie(req, 'asked');
        const challenge = mark ? asked.get(mark) : undefined;
        const responders = [...(challenge ? answered.get(challenge) ?? [] : [])];

        if (!mark || !challenge) {
            res.status(401).json({ error: 'no challenge was given to this browser' });
            return;
        }
        if (responders.length === 0) {
            res.status(202).json({ waiting: true });
            return;
        }
        if (responders.length > 1) {
            asked.delete(mark);
            answered.delete(challenge);
            res.status(409).json({ error: 'more than one identity answered this challenge; ask for another' });
            return;
        }
        if (req.body?.confirm !== responders[0]) {
            res.json({ answered: responders[0] });
            return;
        }

        // A challenge is used once.
        asked.delete(mark);
        answered.delete(challenge);

        const token = randomBytes(32).toString('base64url');
        sessions.set(token, { did: responders[0], expires: Date.now() + SESSION_LIFETIME });
        res.clearCookie('asked');
        res.cookie('session', token, { httpOnly: true, sameSite: 'strict', maxAge: SESSION_LIFETIME });
        res.json({ did: responders[0] });
    });

    app.get('/me', (req, res) => {
        const token = cookie(req, 'session') ?? '';
        const session = sessions.get(token);
        if (!session || session.expires <= Date.now()) {
            sessions.delete(token);
            res.status(401).json({ error: 'not signed in' });
            return;
        }
        res.json({ did: session.did });
    });

    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
        // The browser asks for a challenge and keeps the cookie it is given.
        const started = await fetch(`${base}/challenge`);
        const browserCookie = started.headers.get('set-cookie')!.split(';')[0];
        const { challenge, link } = await started.json();
        log('The page shows', link.replace(encodeURIComponent(challenge), '<challenge>'), 'as a link and a QR code');

        const login = async (body: object = {}) => {
            const answer = await fetch(`${base}/login`, {
                method: 'POST',
                headers: { cookie: browserCookie, 'content-type': 'application/json' },
                body: JSON.stringify(body),
            });
            return { status: answer.status, body: await answer.json(), cookies: answer.headers.getSetCookie() };
        };
        log('Before the wallet answers:', (await login()).body);

        // Alice's wallet reads the challenge, answers it, and posts the
        // answer to the challenge's callback.
        const alicesWallet = await newKeymaster();
        const alice = await alicesWallet.createId('Alice');
        const { callback } = (await alicesWallet.resolveAsset(challenge) as { challenge: { callback: string } }).challenge;
        const response = await alicesWallet.createResponse(challenge);
        const posted = await fetch(callback, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ response }),
        });
        log('The callback answers', posted.status);

        // The browser is told who answered, and the user confirms it is them.
        const shown = await login();
        log('The page asks whether this is you:', shown.body.answered === alice);
        const signedIn = await login({ confirm: shown.body.answered });
        log('Signed in as Alice:', signedIn.body.did === alice);

        const session = signedIn.cookies.find(set => set.startsWith('session='))!.split(';')[0];
        const me = await fetch(`${base}/me`, { headers: { cookie: session } });
        log('/me with the session cookie:', me.status);

        // The challenge was used: the same browser cannot sign in with it again.
        log('Again with the same challenge:', (await login()).status);
    }
    finally {
        server.close();
    }
}
```

*`sign-in/web-login.ts`*

Output:

```text
The page shows archon://auth?challenge=<challenge> as a link and a QR code
Before the wallet answers: {
  "waiting": true
}
The callback answers 200
The page asks whether this is you: true
Signed in as Alice: true
/me with the session cookie: 200
Again with the same challenge: 401
```

Those checks cover a stranger answering the user's challenge. They do not cover a challenge relayed to the user. Someone opens the app's `/challenge` in their own browser, which gets the cookie, and sends the link or QR code to Alice. If Alice's wallet answers it, the app records Alice as the responder, and the other browser, which asked, confirms Alice and is signed in as her. The wallet shows the callback, but it is the real app's address, so nothing there gives the relay away. This is a limit of any sign-in that a second device answers, not of this app. Three things reduce it: tell users to answer only a sign-in they started themselves; give the challenge a `description`, which the wallet shows, saying what answering does (the example gives one); and give it a short `validUntil` instead of the default hour, so a relayed challenge has little time to be answered. Keymaster enforces `validUntil` on both sides: `createResponse` refuses a challenge that has expired, and `verifyResponse` reports no match once the challenge has expired, or at the `versionTime` it is given.

A production app adds what the example leaves out for length:

- **HTTPS.** The example runs on `127.0.0.1` over plain HTTP. A real app is served over HTTPS and sets its cookies with `secure`, so the browser never sends the session over an unencrypted connection.

- **Limits.** `/challenge` creates an asset on the node for every request, and `/callback` waits for a response to arrive, so both need a rate limit.
- **Expiry.** Drop the challenges and answers the app keeps once the challenge's `validUntil` has passed. `verifyResponse` already refuses to match them, so this only keeps the store small.
- **A store.** The example keeps challenges and sessions in maps. A real app keeps them where every instance of it can read them, as Memepool does (`services/memepool/src/api.ts`).
- **A callback from another origin.** A web wallet posts from its own origin, so `/callback` answers a CORS preflight and allows any origin, without credentials.
- **Carrying the answer by hand.** A user can also paste the response DID into the page, which posts it to `/login` itself.

## Herald

Herald is a service a node can run (the `herald` Compose profile). Its routes are served by the node's Drawbridge under `/names`. It does three things an app can use:

- **Names.** Users register a name and get an address `name@domain`. `GET /names/.well-known/names/<name>` returns the name's DID, and a Keymaster checks and adds such addresses with `checkAddress` and `addAddress`.
- **Its own sign-in.** Herald's site signs users in with a challenge, as above (`/api/challenge` and `/api/login`).
- **An OpenID Connect provider.** An app that already signs users in with OpenID Connect adds Herald as a provider and gets the user's DID as the ID token's subject, without handling challenges itself.

The OpenID Connect flow is the usual authorization code flow, with PKCE:

1. Herald's operator registers the app with `POST /names/oauth/clients`, which takes the node's admin key and the app's redirect addresses and returns a client ID and secret. This is the operator's step, done once; the app is given only the client ID and secret, never the admin key.
2. The app sends the browser to the authorization endpoint. Herald creates a challenge whose callback is Herald's, and shows it as a QR code and a wallet link.
3. The user's wallet answers it. Herald checks the answer, as `/callback` does above, and its page sends the browser back to the app's redirect address with a code.
4. The app exchanges the code at the token endpoint for an ID token and an access token. The ID token is signed with ES256 by a key that Herald publishes at its `jwks_uri`; its subject is the user's DID. The app refuses the sign-in unless the `state` it gets back is the one it sent, and unless the ID token's signature, issuer, audience and expiry are all valid.

Discovery is at `/names/oauth/.well-known/openid-configuration`.

```ts
import { createHash, randomBytes, webcrypto } from 'node:crypto';
import type { Book } from '../../../../lib/book.js';

// An app that already speaks OpenID Connect signs a user in through the
// node's Herald, which handles the challenge and the wallet's answer and gives
// the app an ID token whose subject is the user's DID.
export default async function heraldOidc({ keymaster, log, stack }: Book) {
    const herald = `${stack!.drawbridge}/names`;

    // Herald's operator registered the app once, with the node's admin key,
    // and gave it only its client ID and secret. The app never holds the
    // admin key.
    const { clientId, clientSecret, redirectUri } = stack!.heraldClient;

    // The app reads where Herald's endpoints are.
    const config = await (await fetch(`${herald}/oauth/.well-known/openid-configuration`)).json();
    log('Issuer:', config.issuer);

    // The app sends the browser to Herald's authorization endpoint, with a
    // state and a PKCE challenge, as for any OpenID Connect provider.
    const state = randomBytes(16).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const authorize = new URL(config.authorization_endpoint);
    authorize.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'openid profile',
        state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
    }).toString();

    // Herald's page shows a challenge as a QR code and a wallet link. Asked
    // for JSON, it returns the challenge itself.
    const page = await (await fetch(authorize, { headers: { accept: 'application/json' } })).json();
    log('Herald asks the wallet to answer', page.challenge);

    // Alice's wallet answers the challenge and posts its answer to the
    // challenge's callback, which is Herald's.
    const alice = await keymaster.createId('Alice');
    const { callback } = (await keymaster.resolveAsset(page.challenge) as { challenge: { callback: string } }).challenge;
    log('Callback:', callback);
    const response = await keymaster.createResponse(page.challenge);
    await fetch(callback, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ response }),
    });

    // Herald's page polls until the answer has arrived, then sends the browser
    // back to the app with a code.
    const poll = await (await fetch(`${herald}/oauth/poll?challenge=${encodeURIComponent(page.challenge)}`)).json();
    const back = new URL(poll.redirect);
    if (back.searchParams.get('state') !== state) {
        throw new Error('the state does not match: this is not the sign-in this browser started');
    }
    log('Back at the app with the same state');

    // The app exchanges the code for tokens.
    const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    const tokens = await (await fetch(config.token_endpoint, {
        method: 'POST',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            authorization: `Basic ${credentials}`,
        },
        body: new URLSearchParams({
            grant_type: 'authorization_code',
            code: back.searchParams.get('code')!,
            redirect_uri: redirectUri,
            code_verifier: verifier,
        }),
    })).json();

    // The app checks the ID token's signature with Herald's published keys,
    // then its issuer, audience and expiry. An OpenID Connect library does
    // all of this; it is written out here to show what is checked.
    const [header, payload, signature] = tokens.id_token.split('.');
    const { kid } = JSON.parse(Buffer.from(header, 'base64url').toString());
    const { keys } = await (await fetch(config.jwks_uri)).json();
    const key = await webcrypto.subtle.importKey('jwk', keys.find((k: { kid: string }) => k.kid === kid), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const valid = await webcrypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' }, key,
        Buffer.from(signature, 'base64url'), Buffer.from(`${header}.${payload}`),
    );
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!valid || claims.iss !== config.issuer || claims.aud !== clientId || !Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now()) {
        throw new Error('the ID token is not valid');
    }
    log('ID token valid: signature, issuer, audience and expiry checked');
    log('Signed in as Alice:', claims.sub === alice);

    // The access token reads the user's profile.
    const profile = await (await fetch(config.userinfo_endpoint, {
        headers: { authorization: `Bearer ${tokens.access_token}` },
    })).json();
    log('userinfo sub is Alice:', profile.sub === alice);
}
```

*`sign-in/herald-oidc.ts`*

Output:

```text
Issuer: http://localhost:4222/names/oauth
Herald asks the wallet to answer did:cid:…1
Callback: http://localhost:4222/names/oauth/callback
Back at the app with the same state
ID token valid: signature, issuer, audience and expiry checked
Signed in as Alice: true
userinfo sub is Alice: true
```

## Sessions

After sign-in the app knows a DID. What it keeps:

- a session, in an `HttpOnly` cookie, that maps to the DID and expires;
- the DID itself, as the user's account identifier, with whatever the app stores about that account.

What it does not keep:

- the user's keys, which never leave the wallet;
- the response DID as a credential: it proves one sign-in and anyone can read its DID on the node.

To sign the user in again, the app asks for a new answer to a new challenge. To check something about the user beyond who they are, such as a membership, the app asks for a credential in the challenge (chapter 6).


# 6. Credentials

**At the end of this chapter** you can issue a credential to a user, hold one in a wallet, ask a user to present credentials and check what they present, update and revoke a credential, check a presentation as of a past time, and change a kind of credential while credentials of the old kind are still held.

**It needs** chapters 3 and 5: a credential is presented by answering a challenge. The examples are given Keymasters on one node, one for each party.

**Examples:** `issue-and-verify.ts`, `revoke.ts`, `past-time.ts` and `schema-versions.ts`, all run in-process, in `examples/credentials/`. `issue-and-verify.py` is `issue-and-verify.ts` in Python, run against a node.

## Three parties

A credential is a statement one identity, the *issuer*, signs about another, the *subject*: "this DID is a gold member of the Garden Club". It follows the W3C Verifiable Credentials data model: `issuer`, `credentialSubject` with the subject's `id` and the claims, `validFrom`, an optional `validUntil`, and a `proof`, the issuer's signature.

The subject keeps the credential in their wallet and is then its *holder*. A *verifier*, such as an app the user signs in to, asks the holder to present credentials and checks what comes back. The three are usually three wallets on three devices; in the examples they are three Keymasters on one node.

## Schemas

A schema is an asset that names a kind of credential. `createSchema(schema)` creates one from a JSON Schema document, `getSchema(did)` reads it and `testSchema(did)` says whether a DID is one. A verifier asks for credentials by schema, so two issuers who issue the same kind of credential can share one.

Keymaster checks only that a schema has `$schema` and `properties`. It does not check a credential's claims against the schema when it issues the credential or when a verifier checks it, so an app that relies on a claim's form checks it itself.

## Issuing

The issuer builds the credential with `bindCredential(subject, { schema, claims, validFrom, validUntil })`, which fills in the issuer (the current identity), the subject and the schema, and signs and stores it with `issueCredential(credential)`. The credential is an asset of the issuer's, and the node holds only ciphertext. When the subject is a `did:cid` DID, it is encrypted to the subject and the issuer. When the subject is a DID of another method, it is encrypted to the issuer alone, so the subject cannot read the asset, and the credential reaches them as a signed DIDComm attachment instead (chapter 8). Its DID is written into the credential as its `id` before the issuer signs it, so a copy of the credential under another DID does not verify.

`issueCredential` returns the credential's DID. The issuer gives it to the holder: `sendCredential(did)` creates a notice to the subject naming it, which the holder's wallet finds when it checks its notices (chapter 8), or the app can hand the DID over itself. `listIssued()` lists what the current identity has issued.

## Holding

The holder's wallet takes the credential with `acceptCredential(did)`, which refuses a credential whose subject is not the current identity. `listCredentials()` lists the credentials the identity holds and `getCredential(did)` decrypts one. `removeCredential(did)` takes one out of the list; the credential itself stays on the node.

A holder can also list a credential on their own DID with `publishCredential(did)`, so that anyone resolving the DID sees it. Without `{ reveal: true }` the claims are left out, but the rest of the credential, including its issuer and schema, is public. That entry keeps the original proof, which was made over the claims, so it no longer verifies: it is a public listing of the subject, issuer and schema, not a credential anyone can check. A verifier who needs proof asks for the credential with a challenge. `unpublishCredential(did)` takes it off again.

```ts
import type { Book } from '../../../../lib/book.js';

// An issuer, a holder and a verifier, each with a wallet of their own.
export default async function issueAndVerify({ keymaster, newKeymaster, log }: Book) {
    const issuer = keymaster;
    const club = await issuer.createId('Garden Club');

    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');

    const verifiersWallet = await newKeymaster();
    await verifiersWallet.createId('Seed Library');

    // The issuer publishes a schema: the kind of credential it issues.
    const schema = await issuer.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { membership: { type: 'string' } },
        required: ['membership'],
    });
    log('Schema', schema);

    // It binds a credential to Alice, with the claims it makes, and issues it.
    const bound = await issuer.bindCredential(alice, { schema, claims: { membership: 'gold' } });
    const credential = await issuer.issueCredential(bound);
    log('Issued', credential);

    // The node holds the credential encrypted to Alice and the issuer.
    const stored = await issuer.resolveDID(credential);
    log('What the node stores:', Object.keys(stored.didDocumentData as object));

    // Alice's wallet accepts it, and it is among the credentials she holds.
    log('Accepted:', await alicesWallet.acceptCredential(credential));
    log('Held:', (await alicesWallet.listCredentials()).includes(credential));
    const vc = await alicesWallet.getCredential(credential);
    log('Claims:', vc!.credentialSubject);

    // The verifier asks for a credential of that schema from that issuer.
    const challenge = await verifiersWallet.createChallenge({
        credentials: [{ schema, issuers: [club] }],
    });

    // Alice's wallet answers with the credential that meets the request.
    const response = await alicesWallet.createResponse(challenge);

    // The verifier checks the answer. Only a match counts.
    const verified = await verifiersWallet.verifyResponse(response);
    log('Match:', verified.match, 'responder is Alice:', verified.responder === alice);
    log('Requested', verified.requested, 'fulfilled', verified.fulfilled);
    if (verified.match) {
        const [presented] = verified.vps as { issuer: string, credentialSubject: Record<string, unknown> }[];
        log('Presented by the issuer asked for:', presented.issuer === club, 'membership:', presented.credentialSubject.membership);
    }

    // A wallet without such a credential answers too, and does not match.
    const bobsWallet = await newKeymaster();
    await bobsWallet.createId('Bob');
    const bobs = await verifiersWallet.verifyResponse(await bobsWallet.createResponse(challenge));
    log('Bob matches:', bobs.match, 'fulfilled', bobs.fulfilled);

    // Alice can list the credential on her own DID. Without `reveal`, the
    // claims are left out and only the subject is shown.
    const listed = await alicesWallet.publishCredential(credential);
    log('Listed on her DID:', (listed as { credentialSubject: unknown }).credentialSubject);
}
```

*`credentials/issue-and-verify.ts`*

Output:

```text
Schema did:cid:…1
Issued did:cid:…2
What the node stores: [
  "encrypted"
]
Accepted: true
Held: true
Claims: {
  "id": "did:cid:…3",
  "membership": "gold"
}
Match: true responder is Alice: true
Requested 1 fulfilled 1
Presented by the issuer asked for: true membership: gold
Bob matches: false fulfilled 0
Listed on her DID: {
  "id": "did:cid:…3"
}
```

In Python:

```py
from book import Book, run


# An issuer, a holder and a verifier, each with a wallet of their own.
async def issue_and_verify(book: Book) -> None:
    issuer, log = book.keymaster, book.log
    club = await issuer.create_id("Garden Club")

    alices_wallet = await book.new_keymaster()
    alice = await alices_wallet.create_id("Alice")

    verifiers_wallet = await book.new_keymaster()
    await verifiers_wallet.create_id("Seed Library")

    # The issuer publishes a schema: the kind of credential it issues.
    schema = await issuer.create_schema({
        "$schema": "http://json-schema.org/draft-07/schema#",
        "type": "object",
        "properties": {"membership": {"type": "string"}},
        "required": ["membership"],
    })
    log("Schema", schema)

    # It binds a credential to Alice, with the claims it makes, and issues it.
    bound = await issuer.bind_credential(alice, {"schema": schema, "claims": {"membership": "gold"}})
    credential = await issuer.issue_credential(bound)
    log("Issued", credential)

    # The node holds the credential encrypted to Alice and the issuer.
    stored = await issuer.resolve_did(credential)
    log("What the node stores:", list(stored["didDocumentData"]))

    # Alice's wallet accepts it, and it is among the credentials she holds.
    log("Accepted:", await alices_wallet.accept_credential(credential))
    log("Held:", credential in await alices_wallet.list_credentials())
    vc = await alices_wallet.get_credential(credential)
    log("Claims:", vc["credentialSubject"])

    # The verifier asks for a credential of that schema from that issuer.
    challenge = await verifiers_wallet.create_challenge({
        "credentials": [{"schema": schema, "issuers": [club]}],
    })

    # Alice's wallet answers with the credential that meets the request.
    response = await alices_wallet.create_response(challenge)

    # The verifier checks the answer. Only a match counts.
    verified = await verifiers_wallet.verify_response(response)
    log("Match:", verified["match"], "responder is Alice:", verified.get("responder") == alice)
    log("Requested", verified["requested"], "fulfilled", verified["fulfilled"])
    if verified["match"]:
        presented = verified["vps"][0]
        log("Presented by the issuer asked for:", presented["issuer"] == club,
            "membership:", presented["credentialSubject"]["membership"])

    # A wallet without such a credential answers too, and does not match.
    bobs_wallet = await book.new_keymaster()
    await bobs_wallet.create_id("Bob")
    bobs = await verifiers_wallet.verify_response(await bobs_wallet.create_response(challenge))
    log("Bob matches:", bobs["match"], "fulfilled", bobs["fulfilled"])

    # Alice can list the credential on her own DID. Without `reveal`, the
    # claims are left out and only the subject is shown.
    listed = await alices_wallet.publish_credential(credential)
    log("Listed on her DID:", listed["credentialSubject"])


run(issue_and_verify)
```

*`credentials/issue-and-verify.py`*

Output:

```text
Schema did:cid:…1
Issued did:cid:…2
What the node stores: [
  "encrypted"
]
Accepted: true
Held: true
Claims: {
  "id": "did:cid:…3",
  "membership": "gold"
}
Match: true responder is Alice: true
Requested 1 fulfilled 1
Presented by the issuer asked for: true membership: gold
Bob matches: false fulfilled 0
Listed on her DID: {
  "id": "did:cid:…3"
}
```

## Asking for credentials

A verifier asks with a challenge that lists what it wants: `createChallenge({ credentials: [{ schema, issuers }] })`. `issuers` is optional; without it, a credential of the schema from any issuer meets the request. The holder's wallet answers with `createResponse(challenge)`, which picks the credentials that meet the requests, and presents each one encrypted to the verifier.

`verifyResponse(response)` decrypts the response and keeps each presented credential only if:

1. the credential's DID and the presentation both resolve and hold encrypted data, so a revoked credential, whose DID was deleted, is dropped;
2. the presentation holds the same content as the credential's DID holds now, by its hash, so a credential the issuer has since changed is dropped;
3. its proof is a valid signature by the issuer it names, with the key the issuer had when it signed;
4. it names the DID it was presented under as its `id`;
5. its subject is the `responder`. A credential vouches only for its subject, and anyone it has been presented to, or who reads a copy its holder published with `reveal`, can present it again, so one presented by anyone else is dropped.

It then assigns the kept credentials to the requests, one each, by schema and issuer, and sets `match` only if every request is met and the response is still at its first version, whose creator is the `responder`. `requested` and `fulfilled` count the requests; only `match` says the response is good. The kept credentials are in `vps`.

What it does not check: a credential's `validFrom` and `validUntil`, and the claims themselves. A verifier that cares reads them from `vps`.

Two things follow. The challenge is created by an identity of the verifier's and the response is encrypted to it, so `verifyResponse` has to decrypt it as that same identity. By default both calls act as the current identity; on a shared Keymaster service, whose current identity every caller shares (chapter 2), a verifier names its identity instead, as `controller` in `createChallenge`'s options and `identity` in `verifyResponse`'s, so that another caller changing the current identity in between does not break the check. Chapter 13's apps do this. And a challenge and a response are created to expire an hour later, after which a node may remove them, so a verifier keeps the result of a check, not the response's DID.

## Updating and revoking

The issuer changes a credential with `updateCredential(did, credential)`, which signs the new content and stores it under the same DID. The holder reads the new claims there. A presentation made before the change no longer verifies, because its content no longer matches the DID's; the holder answers again.

`revokeCredential(did)` deletes the credential's DID. Nobody can read it after that, and a presentation of it no longer verifies. On a chain registry the deletion takes effect once it is anchored, and until then `listRevocations()` lists it as pending.

```ts
import type { Book } from '../../../../lib/book.js';

export default async function revoke({ keymaster, newKeymaster, log }: Book) {
    const issuer = keymaster;
    const club = await issuer.createId('Garden Club');
    const schema = await issuer.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { membership: { type: 'string' } },
    });

    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');
    const verifiersWallet = await newKeymaster();
    await verifiersWallet.createId('Seed Library');

    const credential = await issuer.issueCredential(
        await issuer.bindCredential(alice, { schema, claims: { membership: 'gold' } }),
    );
    await alicesWallet.acceptCredential(credential);

    const check = async () => {
        const challenge = await verifiersWallet.createChallenge({ credentials: [{ schema, issuers: [club] }] });
        const verified = await verifiersWallet.verifyResponse(await alicesWallet.createResponse(challenge));
        return verified.match;
    };
    log('Before:', await check());

    // The issuer changes the claims. The credential keeps its DID, and Alice
    // reads the new claims there.
    const vc = await issuer.getCredential(credential);
    vc!.credentialSubject!.membership = 'silver';
    await issuer.updateCredential(credential, vc!);
    log('Updated claims:', (await alicesWallet.getCredential(credential))!.credentialSubject!.membership);
    log('After the update:', await check());

    // The issuer revokes it: the credential's DID is deleted, and a
    // presentation of it no longer verifies.
    await issuer.revokeCredential(credential);
    log('After revocation:', await check());
    const read = await alicesWallet.getCredential(credential).then(() => 'yes', (error: Error) => `no (${error.message})`);
    log('Alice can still read it:', read);

    // listRevocations lists the deletions on a chain registry that wait to be
    // anchored. On hyperswarm, which anchors nothing, there are none to wait
    // for.
    log('Waiting to be anchored:', await issuer.listRevocations());
}
```

*`credentials/revoke.ts`*

Output:

```text
Before: true
Updated claims: silver
After the update: true
After revocation: false
Alice can still read it: no (Invalid parameter: did not encrypted)
Waiting to be anchored: []
```

## As of a past time

`verifyResponse(response, { versionTime })` resolves the response, the challenge and each credential as they were at that time. An issuer's signature is checked, as always, against the key the issuer had when it signed. A verifier that recorded when it checked a presentation can check it again later and get the same answer, even if the credential has since been revoked. A credential that was valid then is reported as valid then; whether that is what the app wants to know is the app's decision.

```ts
import type { Book } from '../../../../lib/book.js';

const tick = () => new Promise(resolve => setTimeout(resolve, 20));

export default async function pastTime({ keymaster, newKeymaster, log }: Book) {
    const issuer = keymaster;
    const club = await issuer.createId('Garden Club');
    const schema = await issuer.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { membership: { type: 'string' } },
    });

    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');
    const verifiersWallet = await newKeymaster();
    await verifiersWallet.createId('Seed Library');

    const credential = await issuer.issueCredential(
        await issuer.bindCredential(alice, { schema, claims: { membership: 'gold' } }),
    );
    await alicesWallet.acceptCredential(credential);

    const challenge = await verifiersWallet.createChallenge({ credentials: [{ schema, issuers: [club] }] });
    const response = await alicesWallet.createResponse(challenge);
    log('Verified when answered:', (await verifiersWallet.verifyResponse(response)).match);

    // The verifier notes when it checked, and the credential is revoked later.
    await tick();
    const checkedAt = new Date().toISOString();
    await tick();
    await issuer.revokeCredential(credential);

    log('Verified now:', (await verifiersWallet.verifyResponse(response)).match);

    // As of the time it was checked, every DID the check reads is resolved as
    // it was then, and the answer was valid.
    const then = await verifiersWallet.verifyResponse(response, { versionTime: checkedAt });
    log('Verified as of', checkedAt, then.match);
}
```

*`credentials/past-time.ts`*

Output:

```text
Verified when answered: true
Verified now: false
Verified as of <time 1> true
```

## Changing a kind of credential

A credential names its schema by DID, in `credentialSchema.id`, and a request matches a credential by that DID alone. Keymaster never reads the schema again once it has bound a credential, and does not check claims against it (see Schemas above), so what an issuer does to a schema changes how verifiers can tell credentials apart, not whether old ones still verify.

- **A compatible change**, such as a new optional field, can be made to the schema itself with `setSchema(did, schema)`. The schema keeps its DID, so every credential already issued still names it and still meets requests for it. New credentials bound to it get the new fields in their template. A verifier that reads the new field has to accept credentials without it.
- **An incompatible change**, such as a renamed or removed field or a claim whose meaning changes, gets a new schema with a new DID. A verifier then asks for the kind it understands. A request names one schema, and `match` needs every request met, so a verifier that accepts either kind during a change creates a challenge for each, or reads `vps` itself instead of relying on `match`.
- **Moving a credential to the new schema** is an update: the issuer reads it, sets the new `credentialSchema` and claims, and calls `updateCredential`. The credential keeps its DID, the holder's wallet reads the new content there, and presentations made before no longer verify. An issuer that has many holders can instead issue new credentials and revoke the old ones once holders have accepted them.

The same holds for any JSON an app stores, in public data, assets or vault items: whatever reads it later may find versions written by an older app. Put a version number in each stored document, as Memeplex's feed and collection documents start with `"feed": 1` and `"collection": 1` (chapter 10), and have the reader handle every version it can still find, or rewrite old documents when it next writes them.

```ts
import type { Book } from '../../../../lib/book.js';

// An issuer changes the kind of credential it issues: first by adding a field
// to its schema, then by moving to a new schema.
export default async function schemaVersions({ keymaster, newKeymaster, log }: Book) {
    const issuer = keymaster;
    const club = await issuer.createId('Garden Club');

    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');

    const verifiersWallet = await newKeymaster();
    await verifiersWallet.createId('Seed Library');

    const v1 = await issuer.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { membership: { type: 'string' } },
        required: ['membership'],
    });
    const credential = await issuer.issueCredential(
        await issuer.bindCredential(alice, { schema: v1, claims: { membership: 'gold' } }));
    await alicesWallet.acceptCredential(credential);

    const asks = async (schema: string) => {
        const challenge = await verifiersWallet.createChallenge({ credentials: [{ schema, issuers: [club] }] });
        return (await verifiersWallet.verifyResponse(await alicesWallet.createResponse(challenge))).match;
    };
    log('Matches the first schema:', await asks(v1));

    // A compatible change: the schema gains an optional field. The schema
    // keeps its DID, so the credential still names it and still matches.
    await issuer.setSchema(v1, {
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { membership: { type: 'string' }, since: { type: 'string' } },
        required: ['membership'],
    });
    log('After adding a field, still matches:', await asks(v1));
    log('A new template has:', Object.keys(await issuer.createTemplate(v1)));

    // An incompatible change gets a new schema DID, so a verifier can tell
    // the two kinds apart.
    const v2 = await issuer.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { level: { type: 'integer' }, since: { type: 'string' } },
        required: ['level'],
    });

    // The issuer moves Alice's credential to it: same DID, new schema and
    // claims, signed again. Alice's wallet reads the new content there.
    const vc = (await issuer.getCredential(credential))!;
    vc.credentialSchema = { id: v2, type: 'JsonSchema' };
    vc.credentialSubject = { id: alice, level: 3, since: '2026-01-01' };
    await issuer.updateCredential(credential, vc);
    log('Alice holds:', (await alicesWallet.getCredential(credential))!.credentialSubject);

    log('Matches the first schema:', await asks(v1), 'the second:', await asks(v2));
}
```

*`credentials/schema-versions.ts`*

Output:

```text
Matches the first schema: true
After adding a field, still matches: true
A new template has: [
  "membership",
  "since",
  "$schema"
]
Alice holds: {
  "id": "did:cid:…1",
  "level": 3,
  "since": "2026-01-01"
}
Matches the first schema: false the second: true
```

## Over DIDComm

A credential can also be sent as a DIDComm message: `sendCredentialDidComm(did, to)` sends the signed credential itself, which also reaches a holder whose DID is not a `did:cid`. An Archon holder's wallet accepts it with `acceptCredentialDidComm(message)`, which checks that the attached credential is the one its DID holds. Chapter 8 covers DIDComm.


# 7. Shared data: groups, vaults and polls

**At the end of this chapter** you can keep a list of members, share private data with some identities and not others, encrypt data for one identity, run a poll, and store files.

**It needs** chapter 3. The examples are given Keymasters on one node, one for each party.

**Examples:** `members-only.ts`, `poll.ts` and `file.ts`, all run in-process, in `examples/shared-data/`. `members-only.py` is `members-only.ts` in Python, run against a node.

## What is public

Everything on a node can be read by anyone who can reach the node, and by every other node that receives it. What this chapter's assets keep private, they keep private by encryption, and the DIDs that created them, their versions and their sizes stay public. An app decides what goes where with that in mind.

## Groups

A group is an asset that lists DIDs: `createGroup(name)` creates one controlled by the current identity, `addGroupMember(group, member)` and `removeGroupMember(group, member)` change it, and `getGroup(group)` reads it. Only the group's owner can change it, because only the owner can sign an update of the group's DID. The list is public, so a group suits a list that may be read by anyone, such as an access list an app checks.

A member can be a group too. `testGroup(group, member)` says whether a DID is in the group, directly or through groups inside it, and Keymaster refuses to add a group to itself or to make two groups members of each other. `testGroup(did)` with no member says whether a DID is a group, and `listGroups()` lists the current identity's groups.

## Vaults

A vault holds named items that only its owner and its members can read; the owner reads it with its own key and is not listed among the members. `createVault()` creates one controlled by the current identity, `addVaultMember(vault, member)` and `removeVaultMember(vault, member)` change who can read it, and `addVaultItem(vault, name, bytes)`, `removeVaultItem(vault, name)`, `listVaultItems(vault)` and `getVaultItem(vault, name)` manage what it holds. Only the owner can add or remove members and items; a member can only read. A member is an identity: a group cannot be a member, so an app that shares a vault with a group adds the group's members one by one.

A vault has a key pair of its own. Its items are encrypted to the vault's public key, and the vault holds one copy of the vault's private key for each member and the owner, each encrypted to that identity's key. Every item's ciphertext is stored on the node's IPFS, and the vault names its CID; an item up to 8 KB of ciphertext is also stored in the vault's data, so it is read without another request.

What the node, and anyone reading the vault's DID, can see: the vault's public key, a salt, the encrypted items, the number of key copies (one more than the number of members), a hash of the item list, and when each version was made. The copies are filed under a hash of the salt and the member's DID, and the salt is public, so anyone who guesses a DID can check whether it is a member. The list of members is encrypted to the vault's key, so every member can read it; `createVault({ secretMembers: true })` encrypts it to the owner alone.

`removeVaultMember` takes the member off the member list and takes their copy of the key out of the vault's current version. It does not change the vault's key, and earlier versions of the vault still hold the copy, so a former member who reads an earlier version can still decrypt items added afterwards. `rotateVaultKey(vault)` closes that: it gives the vault a new key pair, encrypts every item, the item list and the member list again to the new public key, stores each item's ciphertext again, and gives a copy of the new private key to the owner and each current member, all in one new version of the vault. A former member can then read what the vault held up to the rotation, and nothing added after it. A rotation stores every item again, so an app that removes several members at once rotates once, after the last removal. The wallets rotate after each Remove, and `removePollVoter` rotates the poll's key itself.

```ts
import type { Book } from '../../../../lib/book.js';

// A club keeps a list of its members in a group and shares a vault with them.
export default async function membersOnly({ keymaster, newKeymaster, log }: Book) {
    const club = keymaster;
    await club.createId('Garden Club');

    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');

    // A group is a public list of DIDs, which only its owner changes.
    const members = await club.createGroup('Members');
    await club.addGroupMember(members, alice);
    log('Alice is a member:', await club.testGroup(members, alice));
    log('Bob is a member:', await club.testGroup(members, bob));
    log('Anyone can read the group:', await bobsWallet.getGroup(members));

    // A vault's members are identities, not groups, so the club adds each
    // member of the group.
    const vault = await club.createVault();
    for (const member of (await club.getGroup(members))!.members) {
        await club.addVaultMember(vault, member);
    }
    await club.addVaultItem(vault, 'schedule.txt', Buffer.from('Seed swap on Saturday at ten.'));

    const read = async (wallet: typeof club) => {
        try {
            const item = await wallet.getVaultItem(vault, 'schedule.txt');
            return item ? item.toString() : 'no such item';
        }
        catch (error) {
            return `refused (${(error as Error).message})`;
        }
    };
    log('Alice reads:', await read(alicesWallet));
    log('Bob reads:', await read(bobsWallet));

    // What the node holds is ciphertext, the vault's public key, a salt, and
    // one encrypted copy of the vault's key for each member.
    const stored = (await club.resolveDID(vault)).didDocumentData as { vault: Record<string, unknown> };
    log('What the node stores:', Object.keys(stored.vault).sort());
    log('Member keys:', Object.keys(stored.vault.keys as object).length);

    // Removing Alice takes her copy of the key out of the current version;
    // rotating gives the vault a new key, which only the club and the
    // remaining members receive.
    const before = await club.resolveDID(vault);
    await club.removeGroupMember(members, alice);
    await club.removeVaultMember(vault, alice);
    await club.rotateVaultKey(vault);
    await club.addVaultItem(vault, 'minutes.txt', Buffer.from('Next swap in March.'));
    log('Alice reads after removal:', await read(alicesWallet));

    const after = (await club.resolveDID(vault)).didDocumentData as { vault: Record<string, unknown> };
    const oldVault = (before.didDocumentData as { vault: Record<string, unknown> }).vault;
    log('The vault has a new key:', JSON.stringify(after.vault.publicJwk) !== JSON.stringify(oldVault.publicJwk));

    // An earlier version still holds her copy of the old key, which opens
    // what the vault held then and nothing added since.
    const versionSequence = Number(before.didDocumentMetadata!.versionSequence);
    const items = await alicesWallet.listVaultItems(vault, { versionSequence });
    log('Alice lists the version before her removal:', Object.keys(items));
}
```

*`shared-data/members-only.ts`*

Output:

```text
Alice is a member: true
Bob is a member: false
Anyone can read the group: {
  "name": "Members",
  "members": [
    "did:cid:…1"
  ]
}
Alice reads: Seed swap on Saturday at ten.
Bob reads: refused (Keymaster: No access to vault)
What the node stores: [
  "config",
  "items",
  "keys",
  "members",
  "publicJwk",
  "salt",
  "sha256",
  "version"
]
Member keys: 2
Alice reads after removal: refused (Keymaster: No access to vault)
The vault has a new key: true
Alice lists the version before her removal: [
  "schedule.txt"
]
```

In Python:

```py
import json

from book import Book, run


# A club keeps a list of its members in a group and shares a vault with them.
async def members_only(book: Book) -> None:
    club, log = book.keymaster, book.log
    await club.create_id("Garden Club")

    alices_wallet = await book.new_keymaster()
    alice = await alices_wallet.create_id("Alice")
    bobs_wallet = await book.new_keymaster()
    bob = await bobs_wallet.create_id("Bob")

    # A group is a public list of DIDs, which only its owner changes.
    members = await club.create_group("Members")
    await club.add_group_member(members, alice)
    log("Alice is a member:", await club.test_group(members, alice))
    log("Bob is a member:", await club.test_group(members, bob))
    log("Anyone can read the group:", await bobs_wallet.get_group(members))

    # A vault's members are identities, not groups, so the club adds each
    # member of the group.
    vault = await club.create_vault()
    for member in (await club.get_group(members))["members"]:
        await club.add_vault_member(vault, member)
    await club.add_vault_item(vault, "schedule.txt", b"Seed swap on Saturday at ten.")

    async def read(wallet) -> str:
        try:
            item = await wallet.get_vault_item(vault, "schedule.txt")
            return item.decode() if item else "no such item"
        except Exception as error:
            return f"refused ({error})"

    log("Alice reads:", await read(alices_wallet))
    log("Bob reads:", await read(bobs_wallet))

    # What the node holds is ciphertext, the vault's public key, a salt, and
    # one encrypted copy of the vault's key for each member.
    stored = (await club.resolve_did(vault))["didDocumentData"]["vault"]
    log("What the node stores:", sorted(stored))
    log("Member keys:", len(stored["keys"]))

    # Removing Alice takes her copy of the key out of the current version;
    # rotating gives the vault a new key, which only the club and the
    # remaining members receive.
    before = await club.resolve_did(vault)
    await club.remove_group_member(members, alice)
    await club.remove_vault_member(vault, alice)
    await club.rotate_vault_key(vault)
    await club.add_vault_item(vault, "minutes.txt", b"Next swap in March.")
    log("Alice reads after removal:", await read(alices_wallet))

    after = (await club.resolve_did(vault))["didDocumentData"]["vault"]
    old_vault = before["didDocumentData"]["vault"]
    log("The vault has a new key:", json.dumps(after["publicJwk"]) != json.dumps(old_vault["publicJwk"]))

    # An earlier version still holds her copy of the old key, which opens
    # what the vault held then and nothing added since.
    version_sequence = int(before["didDocumentMetadata"]["versionSequence"])
    items = await alices_wallet.list_vault_items(vault, {"versionSequence": version_sequence})
    log("Alice lists the version before her removal:", list(items))


run(members_only)
```

*`shared-data/members-only.py`*

Output:

```text
Alice is a member: true
Bob is a member: false
Anyone can read the group: {
  "name": "Members",
  "members": [
    "did:cid:…1"
  ]
}
Alice reads: Seed swap on Saturday at ten.
Bob reads: refused (No access to vault)
What the node stores: [
  "config",
  "items",
  "keys",
  "members",
  "publicJwk",
  "salt",
  "sha256",
  "version"
]
Member keys: 2
Alice reads after removal: refused (No access to vault)
The vault has a new key: true
Alice lists the version before her removal: [
  "schedule.txt"
]
```

## Encrypting for one identity

For data meant for one identity, a vault is more than needed. `encryptMessage(text, receiver)` and `encryptJSON(value, receiver)` create an asset holding the data encrypted to the receiver and, unless `{ encryptForSender: false }` is given, to the sender too, and return its DID. The receiver reads it with `decryptMessage(did)` or `decryptJSON(did)`. The node sees that the sender created an encrypted asset, and when, but not what it says.

## Polls

A poll is a vault whose members are its voters. `createPoll(config)` creates one from `{ version: 2, name, description, options, deadline }`, with two to ten options and a deadline in the future; `pollTemplate()` returns a config to start from. `addPollVoter(poll, voter)` and `removePollVoter(poll, voter)` change the voters, and `sendPoll(poll)` sends each voter a notice naming the poll.

A voter votes with `votePoll(poll, vote)`, where `vote` is the option's number counting from 1, or 0 to spoil the ballot. The ballot is an asset of the voter's, encrypted to the poll's owner and the voter, and `sendBallot(ballot, poll)` sends the owner a notice naming it. The owner's wallet records a ballot in the poll with `updatePoll(ballot)`, which checks that the voter may vote and the deadline has not passed; a wallet that checks its notices does this for every ballot it finds (chapter 8). The voter is the identity that created the ballot's asset, not whoever controls it now: an asset's owner can transfer it to anyone, so `updatePoll` refuses a ballot whose controller has ever been anyone other than its creator. The poll records the version of the ballot it was given and counts that version, so a voter who changes or deletes the ballot afterwards changes nothing; to change their vote before the deadline, a voter sends a new ballot.

`viewPoll(poll)` shows the poll to its owner and its voters, the only identities that can decrypt it; anyone else, and any other node, sees only the encrypted record. The owner sees the count, how many have voted, and every ballot with its voter. A poll is final when its deadline has passed or everyone eligible has voted, and the owner is eligible too. Once it is final, `publishPoll(poll)` writes the results into the poll for the voters to read, without who voted how unless `{ reveal: true }` is given; `unpublishPoll(poll)` takes them out.

Who sees what:

- the owner sees every vote and who cast it, so a poll is secret from the other voters, not from its owner;
- a voter sees their own ballot, which voters have voted (the poll's items are filed by voter), and the results once published;
- anyone else sees that the voters created encrypted ballots, and nothing of what they say.

```ts
import type { Book } from '../../../../lib/book.js';

// A poll with three voters. The poll is a vault whose members are its voters.
export default async function poll({ keymaster, newKeymaster, log }: Book) {
    const owner = keymaster;
    await owner.createId('Garden Club');

    const voters = [];
    for (const name of ['Alice', 'Bob', 'Carol']) {
        const wallet = await newKeymaster();
        voters.push({ name, wallet, did: await wallet.createId(name) });
    }

    const deadline = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const pollDid = await owner.createPoll({
        version: 2,
        name: 'plot-assignment',
        description: 'Which plot should the new beds go in?',
        options: ['north', 'south'],
        deadline,
    });
    for (const voter of voters) {
        await owner.addPollVoter(pollDid, voter.did);
    }

    // Each voter's ballot is an asset of the voter's, encrypted to the owner
    // and the voter. sendBallot sends the owner a notice naming it; the
    // owner's wallet records it with updatePoll.
    const votes = [1, 2, 1];
    const ballots = [];
    for (const [index, voter] of voters.entries()) {
        const ballot = await voter.wallet.votePoll(pollDid, votes[index]);
        await voter.wallet.sendBallot(ballot, pollDid);
        ballots.push(ballot);
        await owner.updatePoll(ballot);
    }

    // The owner counts. The owner is eligible too and has not voted, so the
    // poll is not final before its deadline.
    let view = await owner.viewPoll(pollDid);
    log('Tally:', view.results!.tally);
    log('Votes:', view.results!.votes, 'final:', view.results!.final);

    await owner.updatePoll(await owner.votePoll(pollDid, 0));
    view = await owner.viewPoll(pollDid);
    log('After the owner spoils a ballot, final:', view.results!.final);

    // Publishing writes the results into the vault for the voters. Without
    // `reveal`, they leave out who voted how.
    await owner.publishPoll(pollDid);
    const alices = await voters[0].wallet.viewPoll(pollDid);
    log('Alice sees the tally:', alices.results!.tally.map(entry => `${entry.option}: ${entry.count}`).join(', '));
    log('Alice sees who voted how:', alices.results!.ballots !== undefined);

    // A voter cannot read another voter's ballot.
    const bobsBallot = await voters[0].wallet.viewBallot(ballots[1]);
    log("Alice reads Bob's vote:", bobsBallot.vote !== undefined);
}
```

*`shared-data/poll.ts`*

Output:

```text
Tally: [
  {
    "vote": 0,
    "option": "spoil",
    "count": 0
  },
  {
    "vote": 1,
    "option": "north",
    "count": 2
  },
  {
    "vote": 2,
    "option": "south",
    "count": 1
  }
]
Votes: {
  "eligible": 4,
  "received": 3,
  "pending": 1
} final: false
After the owner spoils a ballot, final: true
Alice sees the tally: spoil: 1, north: 2, south: 1
Alice sees who voted how: false
Alice reads Bob's vote: false
```

## Files and images

Chapter 4 covers files stored by CID: file assets (`createFile`, `createFileStream`, `getFile`), reading a file a byte range at a time, offering it as a download, and the size limits of each route. `createImage(bytes)` creates an image asset the same way and also records its width and height, and refuses bytes that are not an image; `getImage(did)` reads it back.

The bytes are stored as they are, not encrypted: anyone with the CID can read them. Encrypt private data before storing it, or keep it in a vault. A Keymaster service accepts a binary upload, such as an image, up to `ARCHON_KEYMASTER_UPLOAD_LIMIT`, 10 MB unless its operator sets it.

```ts
import type { Book } from '../../../../lib/book.js';

export default async function file({ keymaster, log }: Book) {
    await keymaster.createId('Alice');

    // The bytes are stored on the node's IPFS as they are, not encrypted:
    // anyone with the CID can read them. The asset names the file.
    const did = await keymaster.createFile(Buffer.from('name,plot\nAlice,north\n'), { filename: 'plots.csv' });
    log('File', did);

    const stored = await keymaster.getFile(did);
    log('Name:', stored!.filename, 'type:', stored!.type, 'bytes:', stored!.bytes);
    log('Contents:', stored!.data!.toString());

    // A new version replaces the bytes; the DID stays the same, and the
    // earlier version is still there to read.
    await keymaster.updateFile(did, Buffer.from('name,plot\nAlice,south\n'), { filename: 'plots.csv' });
    const now = await keymaster.getFile(did);
    log('Now:', now!.data!.toString());
    const first = await keymaster.resolveAsset(did, { versionSequence: 1 }) as { file: { cid: string } };
    log('Version 1 still names the first bytes:', first.file.cid === stored!.cid && first.file.cid !== now!.cid);

    // A file meant for one identity is encrypted to it instead.
    const bob = await keymaster.createId('Bob');
    await keymaster.setCurrentId('Alice');
    const secret = await keymaster.encryptMessage('The gate code is 4321.', bob);
    await keymaster.setCurrentId('Bob');
    log('Bob decrypts:', await keymaster.decryptMessage(secret));
}
```

*`shared-data/file.ts`*

Output:

```text
File did:cid:…1
Name: plots.csv type: text/plain bytes: 22
Contents: name,plot
Alice,north

Now: name,plot
Alice,south

Version 1 still names the first bytes: true
Bob decrypts: The gate code is 4321.
```


# 8. Messaging: dmail and DIDComm

**At the end of this chapter** you can send private messages between identities: dmail, which is stored on the node, and DIDComm, which is delivered through a relay and reaches software outside Archon. You will know what each keeps private and what it leaves public.

**It needs** chapters 3 and 7: a dmail is a vault. The DIDComm example needs a node that runs the DIDComm relay behind its Drawbridge.

**Examples:** `dmail.ts`, run in-process, and `didcomm.ts`, run against a node, in `examples/messaging/`. `dmail.py` is `dmail.ts` in Python, run against a node.

## Dmail

A dmail is a vault (chapter 7) whose members are its recipients and which holds the message as the item `dmail`, `{ to, cc, subject, body, reference }`, and any attachments as further items. Recipients are identities, named by DID or by a name in the sender's wallet; a group cannot be one. `reference` is optional and names the dmail that a reply answers.

- `createDmail(message)` creates the vault, adds each recipient in `to` and `cc` as a member, stores the message, and files it in the sender's wallet as `draft`. It returns the dmail's DID.
- `addDmailAttachment(did, name, bytes)`, `removeDmailAttachment(did, name)`, `listDmailAttachments(did)` and `getDmailAttachment(did, name)` manage attachments. The name `dmail` is reserved for the message.
- `updateDmail(did, message)` replaces the message, and adds any new recipients. A dmail is a vault the sender controls, so the sender can still change it after sending it; a recipient reads its latest version.
- `sendDmail(did)` creates a notice for the recipients and files the dmail as `sent`.
- `listDmail()` returns every dmail filed in the current identity's wallet, each with its message, sender, date, tags and attachments. The sender is the identity that created the dmail, and only while that identity has controlled every version of it: the owner of an asset can transfer it to any identity without that identity's consent, so the current controller need not have written it. A dmail whose controller has ever been anyone other than its creator is not listed. `getDmailMessage(did)` reads one message.
- `fileDmail(did, tags)` replaces the dmail's tags in the wallet; Keymaster uses `draft`, `sent`, `inbox`, `unread`, `archived` and `deleted`, and an app can add its own. `removeDmail(did)` takes it out of the wallet and leaves the vault on the node.

### Notices

A notice is a public asset `{ notice: { to, dids } }` that tells identities to look at some DIDs. `sendDmail` creates one on `hyperswarm` naming the recipients and the dmail, valid for seven days. Polls, ballots and credentials are sent with notices too (chapters 6 and 7).

A recipient's wallet finds notices with `refreshNotices()`, which searches its node for notices that name the current identity, imports what each names, and drops notices that have expired or been removed. A dmail is filed in the recipient's wallet as `inbox` and `unread`. The wallet does nothing until the app calls `refreshNotices()`, so an app calls it when it starts and from time to time.

A notice reaches the recipient only if the recipient's node has it. A notice on `hyperswarm` is shared between nodes on a best-effort basis, so it can arrive late or not at all, and it expires after seven days. Nothing tells the sender whether a recipient has found or read a dmail.

### What stays private

- The subject, body, attachments, and the list of recipients are encrypted to the vault's key, which only the sender and the recipients hold. Every recipient sees every other recipient, `cc` included; there is no blind copy.
- What is public: the dmail's DID and its controller, which for a dmail `listDmail` shows is its sender; when each version was made; how many identities hold the key; the notice, which names the recipients and the dmail. So anyone who can read the node can see who wrote to whom, and when.

```ts
import type { Book } from '../../../../lib/book.js';

// Alice sends Bob a dmail, Bob finds it through his notices, reads it and
// replies.
export default async function dmail({ keymaster, newKeymaster, log }: Book) {
    const alicesWallet = keymaster;
    await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');
    const carolsWallet = await newKeymaster();
    await carolsWallet.createId('Carol');

    // A dmail is a vault whose members are its recipients. It starts as a
    // draft in the sender's wallet.
    const message = await alicesWallet.createDmail({
        to: [bob],
        subject: 'Seed swap',
        body: 'Are you bringing the tomato seeds on Saturday?',
    });
    await alicesWallet.addDmailAttachment(message, 'list.txt', Buffer.from('tomatoes, beans, kale'));
    log('Alice files it as:', (await alicesWallet.listDmail())[message].tags);

    // Sending creates a notice: a public asset that names the recipients and
    // the dmail, so their wallets can find it.
    const notice = await alicesWallet.sendDmail(message);
    log('Alice files it as:', (await alicesWallet.listDmail())[message].tags);
    log('Anyone can read the notice:', await carolsWallet.resolveAsset(notice!));

    // Bob's wallet looks for notices addressed to him and files what they name.
    await bobsWallet.refreshNotices();
    const inbox = await bobsWallet.listDmail();
    const received = inbox[message];
    log('Bob files it as:', received.tags);
    log('From Alice:', received.sender === (await alicesWallet.resolveDID('Alice')).didDocument!.id);
    log('Bob reads:', received.message.subject, '-', received.message.body);
    log('Attachment:', (await bobsWallet.getDmailAttachment(message, 'list.txt'))!.toString());

    // Only the sender and the recipients can read the message itself.
    try {
        await carolsWallet.getDmailMessage(message);
        log('Carol reads it');
    }
    catch (error) {
        log('Carol cannot read it:', (error as Error).message);
    }

    // Bob marks it read and replies; the reply names the message it answers.
    await bobsWallet.fileDmail(message, ['inbox']);
    const reply = await bobsWallet.createDmail({
        to: [(await alicesWallet.resolveDID('Alice')).didDocument!.id!],
        subject: 'Re: Seed swap',
        body: 'Yes, two packets.',
        reference: message,
    });
    await bobsWallet.sendDmail(reply);

    await alicesWallet.refreshNotices();
    const answer = (await alicesWallet.listDmail())[reply];
    log('Alice files the reply as:', answer.tags);
    log('It answers her message:', answer.message.reference === message);
}
```

*`messaging/dmail.ts`*

Output:

```text
Alice files it as: [
  "draft"
]
Alice files it as: [
  "sent"
]
Anyone can read the notice: {
  "notice": {
    "to": [
      "did:cid:…1"
    ],
    "dids": [
      "did:cid:…2"
    ]
  }
}
Bob files it as: [
  "inbox",
  "unread"
]
From Alice: true
Bob reads: Seed swap - Are you bringing the tomato seeds on Saturday?
Attachment: tomatoes, beans, kale
Carol cannot read it: Keymaster: No access to vault
Alice files the reply as: [
  "inbox",
  "unread"
]
It answers her message: true
```

In Python:

```py
from book import Book, run


# Alice sends Bob a dmail, Bob finds it through his notices, reads it and
# replies.
async def dmail(book: Book) -> None:
    alices_wallet, log = book.keymaster, book.log
    alice = await alices_wallet.create_id("Alice")
    bobs_wallet = await book.new_keymaster()
    bob = await bobs_wallet.create_id("Bob")
    carols_wallet = await book.new_keymaster()
    await carols_wallet.create_id("Carol")

    # A dmail is a vault whose members are its recipients. It starts as a
    # draft in the sender's wallet.
    message = await alices_wallet.create_dmail({
        "to": [bob],
        "subject": "Seed swap",
        "body": "Are you bringing the tomato seeds on Saturday?",
    })
    await alices_wallet.add_dmail_attachment(message, "list.txt", b"tomatoes, beans, kale")
    log("Alice files it as:", (await alices_wallet.list_dmail())[message]["tags"])

    # Sending creates a notice: a public asset that names the recipients and
    # the dmail, so their wallets can find it.
    notice = await alices_wallet.send_dmail(message)
    log("Alice files it as:", (await alices_wallet.list_dmail())[message]["tags"])
    log("Anyone can read the notice:", await carols_wallet.resolve_asset(notice))

    # Bob's wallet looks for notices addressed to him and files what they name.
    await bobs_wallet.refresh_notices()
    received = (await bobs_wallet.list_dmail())[message]
    log("Bob files it as:", received["tags"])
    log("From Alice:", received["sender"] == alice)
    log("Bob reads:", received["message"]["subject"], "-", received["message"]["body"])
    log("Attachment:", (await bobs_wallet.get_dmail_attachment(message, "list.txt")).decode())

    # Only the sender and the recipients can read the message itself.
    try:
        await carols_wallet.get_dmail_message(message)
        log("Carol reads it")
    except Exception as error:
        log("Carol cannot read it:", str(error))

    # Bob marks it read and replies; the reply names the message it answers.
    await bobs_wallet.file_dmail(message, ["inbox"])
    reply = await bobs_wallet.create_dmail({
        "to": [alice],
        "subject": "Re: Seed swap",
        "body": "Yes, two packets.",
        "reference": message,
    })
    await bobs_wallet.send_dmail(reply)

    await alices_wallet.refresh_notices()
    answer = (await alices_wallet.list_dmail())[reply]
    log("Alice files the reply as:", answer["tags"])
    log("It answers her message:", answer["message"].get("reference") == message)


run(dmail)
```

*`messaging/dmail.py`*

Output:

```text
Alice files it as: [
  "draft"
]
Alice files it as: [
  "sent"
]
Anyone can read the notice: {
  "notice": {
    "to": [
      "did:cid:…1"
    ],
    "dids": [
      "did:cid:…2"
    ]
  }
}
Bob files it as: [
  "inbox",
  "unread"
]
From Alice: true
Bob reads: Seed swap - Are you bringing the tomato seeds on Saturday?
Attachment: tomatoes, beans, kale
Carol cannot read it: No access to vault
Alice files the reply as: [
  "inbox",
  "unread"
]
It answers her message: true
```

## DIDComm

DIDComm Messaging v2 is a standard envelope for messages between DIDs. A message is a JSON object with a `type` and a `body`; Keymaster encrypts it to the recipient's key agreement key and, by default, authenticates it as the sender (authcrypt). An identity that publishes a DIDComm endpoint can exchange messages with any DIDComm v2 software that can resolve its DID, and an Archon identity can send to any DID whose document has a key agreement key and a DIDComm endpoint: a `did:key`, `did:peer:2` or `did:peer:4`, whose documents Keymaster builds from the DID itself, or a DID its node can resolve.

### Publishing an endpoint

`publishDidComm(endpoint?)` adds a key agreement key (X25519, derived from the wallet's seed) to the current identity's DID document and, if there is an endpoint, a `DIDCommMessaging` service. With no endpoint given, Keymaster asks the node's Drawbridge for its relay's public address; a node that has none gets only the key. `unpublishDidComm()` takes both out.

### The relay

A node's DIDComm relay keeps a mailbox for each DID. Anyone can deposit an envelope; the relay files it under the recipients named in the envelope. Only the DID's controller can read or empty its mailbox: Keymaster signs a one-time challenge from the relay with the identity's key.

- `sendDidComm(message, to)` packs the message and hands the envelope to the sender's node, which deposits it in its own relay when the recipient's endpoint is that relay, and otherwise delivers it to the recipient's endpoint, through Tor for an `.onion` address. It returns the IDs the relay gave the stored message. Delivery to another node can fail, and a successful deposit says nothing about whether the recipient has read it.
- `receiveDidComm()` fetches the current identity's mailbox from its own node's relay, unpacks each envelope, and removes what it could unpack. With `{ ack: false }` it leaves them, and `ackDidComm(ids)` removes them later, once the app has stored them. A message that carries a Cashu token is always left, since it may be the only copy of the ecash, until `ackDidComm` is called for it. Envelopes it cannot unpack are left in the mailbox. A relay keeps a message for seven days unless its operator sets another time, and limits how much a mailbox holds.
- `packDidComm(message, to)` and `unpackDidComm(envelope)` do the encryption without a relay, for an app that carries envelopes some other way. `{ anoncrypt: true }` leaves the sender out of the envelope, and `{ sign: true }` adds a signature that a third party can check.

`unpackDidComm` reports how the message came: `authenticated` when the envelope proves which DID sent it, with that DID's key in `sender`, and `nonRepudiation` with `signer` when it is signed. When an authenticated message has a `from`, it must be the envelope's sender, or Keymaster refuses the message.

What the relay sees: the key each envelope is for, its size and when it arrived; an authcrypt envelope also names the sender's key in its header. It cannot read the message.

```ts
import type { Book } from '../../../../lib/book.js';

// Alice sends Bob a DIDComm message through the node's relay, and Bob fetches
// it from his mailbox there.
export default async function didcomm({ keymaster, newKeymaster, log }: Book) {
    const alicesWallet = keymaster;
    const alice = await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');

    // Each identity publishes a key agreement key and the node's relay as
    // its DIDComm endpoint, in its DID document.
    await alicesWallet.publishDidComm();
    await bobsWallet.publishDidComm();
    const service = (await alicesWallet.resolveDID(bob)).didDocument!.service!.find(item => item.type === 'DIDCommMessaging');
    log('Bob receives DIDComm at:', service!.serviceEndpoint);

    // A message is a plaintext DIDComm message. Keymaster encrypts it to Bob's
    // key, authenticated as Alice, and hands it to the relay.
    await alicesWallet.sendDidComm({
        type: 'https://didcomm.org/basicmessage/2.0/message',
        body: { content: 'The seed swap starts at ten.' },
    }, bob);

    // Bob proves to the relay that he controls his DID, fetches what waits for
    // him and decrypts it. With ack: false the messages stay in the mailbox
    // until he acknowledges them, which an app does once it has stored them.
    const received = await bobsWallet.receiveDidComm({ ack: false });
    for (const { message, metadata } of received) {
        log('Type:', message.type);
        log('Content:', message.body.content);
        log('Authenticated:', metadata.authenticated);
        log('From Alice:', message.from === alice && metadata.sender === `${alice}#key-agreement-1`);
    }
    log('Removed from the mailbox:', await bobsWallet.ackDidComm(received.map(item => item.id)));
    log('Left in the mailbox:', (await bobsWallet.receiveDidComm()).length);

    // Packing needs no relay: the envelope can travel any way, and only Bob
    // can unpack it.
    const packed = await alicesWallet.packDidComm({
        type: 'https://didcomm.org/basicmessage/2.0/message',
        body: { content: 'Packed by hand.' },
    }, bob);
    const unpacked = await bobsWallet.unpackDidComm(packed);
    log('Unpacked:', unpacked.message.body.content);

    const carolsWallet = await newKeymaster();
    await carolsWallet.createId('Carol');
    await carolsWallet.publishDidComm();
    try {
        await carolsWallet.unpackDidComm(packed);
    }
    catch (error) {
        log('Carol cannot unpack it:', (error as Error).message);
    }
}
```

*`messaging/didcomm.ts`*

Output:

```text
Bob receives DIDComm at: {
  "uri": "https://mint.invalid/didcomm",
  "accept": [
    "didcomm/v2"
  ],
  "routingKeys": []
}
Type: https://didcomm.org/basicmessage/2.0/message
Content: The seed swap starts at ten.
Authenticated: true
From Alice: true
Removed from the mailbox: 1
Left in the mailbox: 0
Unpacked: Packed by hand.
Carol cannot unpack it: Keymaster: Message is not addressed to this identity
```

The test node's public address is `https://mint.invalid`, so that is the endpoint the identities publish.

### Mediators

An identity can receive through a mediator instead of its own node: it publishes the mediator's endpoint and the mediator's key as a routing key (`publishDidComm(endpoint, name, [routingKey])`), or the mediator's DID as its endpoint. A sender then wraps the envelope in a Forward addressed to the mediator. The mediator runs `mediateDidComm()`, which fetches the Forwards in its own mailbox, unwraps each and deposits the inner envelope for the final recipient, without being able to read it.

## Which one to use

- **Dmail** needs nothing but a node: the message is a vault on the node, and the notice tells the recipient's wallet where to look. It suits messages between Archon identities that may be read later and kept, with attachments. Who wrote to whom is public.
- **DIDComm** needs a relay, and a recipient that has published an endpoint. It is a standard envelope, so it reaches DIDComm software outside Archon. The relay keeps the encrypted message in the recipient's mailbox on its node until the recipient acknowledges it (`ackDidComm`) or for seven days, while a dmail stays on the node as a vault for as long as it exists. Cashu payments to a DID travel this way (chapter 9).
- **NIP-44 over Nostr** needs Nostr keys on both identities and relays the app chooses. Keymaster only encrypts and decrypts (chapter 3), and the app sends and receives the events itself. It suits an app whose users are on Nostr already.


# 9. Payments: Lightning, L402 and Cashu

**At the end of this chapter** you can receive and make Lightning payments from an identity, pay a node that charges for its API, charge for your own, and hold, send and receive ecash with Cashu, including to a DID.

**It needs** chapter 3, and chapter 8 for payments to a DID. Every example needs a node with Drawbridge: Lightning needs the node's Lightning service, and Cashu its mint, or another mint.

**Examples:** `cashu.ts` and `cashu-to-did.ts`, run against a node, and `lightning.ts` and `l402.ts`, which run against regtest Lightning in `tests/cashu-regtest` rather than in the book's tests, in `examples/payments/`. `cashu.py` is `cashu.ts` in Python, run against a node.

## Lightning

A node's Drawbridge can offer Lightning wallets, kept by the node's Lightning service. Keymaster reaches them only when its node is a Drawbridge client (`DrawbridgeClient` from `@didcid/clients/drawbridge`).

- `addLightning()` creates a wallet for the current identity on the node, and keeps its keys in the Archon wallet under the node's address: an admin key, which spends, and an invoice key, which creates invoices and checks them. The node holds the funds, so its operator can spend or lose them; keep in such a wallet only what you would leave with that operator.
- `createLightningInvoice(amount, memo)` returns a BOLT11 invoice, `paymentRequest`, and its `paymentHash`.
- `decodeLightningInvoice(invoice)` reads an invoice without paying it: its amount, description, network, creation and expiry times, and payment hash. It gives `expiry` and `expires` only when the invoice states an expiry; one that does not expire an hour after it was created, as BOLT11 says.
- `payLightningInvoice(invoice)` pays any invoice it is given, for whatever amount the invoice names. An app decodes it first and checks it.
- `checkLightningPayment(paymentHash)` says whether a payment completed, with its preimage, which proves it.
- `getLightningBalance()` and `getLightningPayments()` read the wallet. `removeLightning()` deletes an empty, unpublished wallet; with `force` it forgets every wallet the identity holds, whatever they hold.
- `publishLightning()` registers the identity's invoice key with the node, with a proof signed by the DID's key, and adds a `Lightning` service to the DID document, `<public address>/invoice/<DID suffix>`, where anyone can ask for an invoice to pay the identity. `unpublishLightning()` takes both out.
- `zapLightning(recipient, amount, memo)` pays a DID that has published a Lightning service, or a Lightning address (`name@domain`). The node fetches an invoice from the recipient's endpoint and pays it only if it is for exactly the zap's amount and has not expired, and, for a Lightning address, commits to the address's metadata as LUD-06 requires; otherwise the zap fails and nothing is paid.

A name registered with Herald (chapter 5) is a Lightning address: Herald answers LUD-06 requests for `name@domain` with invoices from the Lightning service the name's DID publishes. It also takes Nostr zaps (NIP-57) to the name when the name's DID publishes a Nostr key (chapter 3), its Lightning wallet is on the node, and the node runs the Lightning mediator with an invoice key for Herald. Herald then asks the mediator for an invoice that commits to the sender's zap request, and once it is paid signs the zap receipt with a key of its own and sends it to the relays the request names. Herald watches a zap for payment only until its invoice expires or for 10 minutes, whichever comes first, and keeps the zaps it watches in memory only. A zap paid after that, or after Herald restarts, reaches the wallet but gets no receipt.

```ts
import type { Book } from '../../../../lib/book.js';

// Bob invoices Alice, Alice checks the invoice and pays it, and Bob publishes
// his Lightning endpoint so that anyone can zap his DID.
export default async function lightning({ keymaster, newKeymaster, log }: Book) {
    const alicesWallet = keymaster;
    await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');

    // Each identity gets a wallet on its node's Lightning service. The node
    // holds the funds; the Archon wallet keeps the keys that spend and
    // receive them, which an app never logs or sends anywhere else.
    await alicesWallet.addLightning();
    await bobsWallet.addLightning();

    const invoice = await bobsWallet.createLightningInvoice(500, 'Seeds');

    // An invoice is the payee's claim. Alice's app reads it and checks it
    // against what she expects before asking her to pay.
    const decoded = await alicesWallet.decodeLightningInvoice(invoice.paymentRequest);
    if (decoded.network !== 'bc') {
        throw new Error('Refusing the invoice: not a mainnet invoice');
    }
    if (decoded.amount !== '500 sats') {
        throw new Error(`Refusing the invoice: for ${decoded.amount}, not 500 sats`);
    }
    if (expiresAt(decoded) <= Date.now()) {
        throw new Error('Refusing the invoice: expired');
    }
    log('Pay', decoded.amount, 'for', decoded.description, '?');
    if (!await aliceAgrees(500)) {
        return;
    }
    await alicesWallet.payLightningInvoice(invoice.paymentRequest);

    // Bob checks that his invoice was paid. The status includes the preimage,
    // which proves payment; it is a secret too.
    const { paid } = await bobsWallet.checkLightningPayment(invoice.paymentHash);
    log('Bob was paid:', paid);

    // Publishing adds a Lightning service to Bob's DID document, through
    // which anyone can ask his node for an invoice.
    await bobsWallet.publishLightning();
    // Alice's node asks Bob's endpoint for an invoice, and pays it only if it
    // is for exactly 100 sats and has not expired.
    if (await aliceAgrees(100)) {
        await alicesWallet.zapLightning(bob, 100, 'Thanks for the seeds');
    }
    log('Alice\'s balance:', (await alicesWallet.getLightningBalance()).balance);
}

// When an invoice expires, in milliseconds. An invoice that states no expiry
// expires an hour after it was created (BOLT11), and `expires` is given only
// when the invoice states one.
function expiresAt(decoded: { created?: string, expires?: string }): number {
    if (decoded.expires) {
        return Date.parse(decoded.expires);
    }
    return decoded.created ? Date.parse(decoded.created) + 3600 * 1000 : 0;
}

// In an app, this is where the user confirms the payment.
async function aliceAgrees(amount: number) {
    return amount <= 1000;
}
```

*`payments/lightning.ts`*

This example is not run by the book's tests: the test stack runs no Lightning node. `tests/cashu-regtest/run.sh`, which is not part of CI, runs it against regtest Lightning instead.

## L402

A node's Drawbridge can charge for its API (`ARCHON_DRAWBRIDGE_L402_ENABLED=true`). It then answers a request it charges for with `402 Payment Required`. Reading a DID, an IPFS object or a block (`GET` under `/api/v1/did/`, `/api/v1/ipfs/` and `/api/v1/block/`) is free, and so are `/ready`, `/version`, `/status`, `/capabilities` and the payment routes; creating and updating DIDs, searching, and the rest are charged. A request with the node's admin key is never charged.

The `402` answer names the price, `amountSat`, and the ways it can be paid, `acceptedMethods`:

- **Lightning:** an `invoice` and a `macaroon`, also in the `WWW-Authenticate: L402 macaroon="…", invoice="…"` header. The client pays the invoice, and sends the request again with `Authorization: L402 <macaroon>:<preimage>`. A macaroon bought at the default price is good for the node's default scopes and the request it was bought for, until it expires; one bought for an operation with a price of its own is good for one use. Requests with a macaroon are rate limited per macaroon.
- **Cashu:** a NUT-18 payment request in `cashu`, also in the `X-Cashu` header, payable only at the node's own mint. The client sends the request again with a token for the price in `X-Cashu`. The node redeems the token before it answers, so a token pays for that one request, and one worth less than the price after fees is refused. A node offers Cashu only when its mint is paid by a real Lightning node.

The Keymaster's Gatekeeper client does not pay a `402` itself. An app that pays a node does it around its own requests, as below, and stops at a budget. An `X-DID` header only labels the payment in the node's records; it authenticates nothing.

```ts
import type { Book } from '../../../../lib/book.js';

// Lightning payments not settled yet, by payment hash, with the macaroon each
// one pays for, and the credentials the app has bought and not used: each
// macaroon with the preimage that proves its payment. The node's macaroon for
// a priced request is good for one use, so a credential stays here only until
// a request made with it is answered. A real app keeps these where they
// survive a restart.
const pendingPayments = new Map<string, string>();
const credentials: string[] = [];

// A payment is settled once it has failed, or succeeded with the preimage
// that proves it. The status is optional in the answer, so a payment without
// a preimage that has not failed is still pending.
const pending = (status: { preimage?: string, status?: string }) => !status.preimage && status.status !== 'failed';

// When an invoice expires, in milliseconds. An invoice that states no expiry
// expires an hour after it was created (BOLT11), and `expires` is given only
// when the invoice states one.
function expiresAt(decoded: { created?: string, expires?: string }): number {
    if (decoded.expires) {
        return Date.parse(decoded.expires);
    }
    return decoded.created ? Date.parse(decoded.created) + 3600 * 1000 : 0;
}

// Checks the payments that were still pending, and keeps a credential for
// each that has succeeded since: with its macaroon, the preimage is still a
// credential for the request it paid for. Payments that failed are dropped.
// Returns the Authorization header of every credential the app holds.
export async function settledPayments(wallet: Book['keymaster']): Promise<string[]> {
    for (const [paymentHash, macaroon] of pendingPayments) {
        // A payment that never reached the Lightning wallet is answered with
        // an error; it stays listed, and the others are still checked.
        const status = await wallet.checkLightningPayment(paymentHash).catch(() => undefined);
        if (!status || pending(status)) {
            continue;
        }
        // Kept before the payment leaves the pending list, so that a
        // credential is never lost between the two.
        if (status.preimage) {
            credentials.push(`L402 ${macaroon}:${status.preimage}`);
        }
        pendingPayments.delete(paymentHash);
    }
    return [...credentials];
}

// Alice's app makes a request to a node whose Drawbridge charges for its API,
// and pays the price with Cashu if the node takes it, or with Lightning.
// Alice's wallet has a Lightning wallet and the paid node's mint, added with
// addCashuMint and funded.
export default async function l402({ keymaster, stack, log }: Book) {
    const wallet = keymaster;
    const most = 10;
    const url = `${stack!.drawbridge}/api/v1/query`;
    const request = {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ where: { 'didDocumentData.name': { $in: ['Garden Club'] } } }),
    };

    // A credential bought and not used is tried first, so that a request
    // whose answer was lost is made again without paying again. Once the
    // node answers, the credential is used up: it answers 401 or 402 to a
    // credential it no longer accepts.
    for (const credential of await settledPayments(wallet)) {
        const again = await fetch(url, { ...request, headers: { ...request.headers, authorization: credential } });
        credentials.splice(credentials.indexOf(credential), 1);
        if (again.status !== 401 && again.status !== 402) {
            log('Answer with a credential already bought:', again.status, await again.json());
            return;
        }
    }

    const first = await fetch(url, request);
    if (first.status !== 402) {
        log('No payment needed:', first.status);
        return;
    }
    const challenge = await first.json() as {
        amountSat: number;
        acceptedMethods: string[];
        cashu?: string;
        invoice?: string;
        macaroon?: string;
    };
    log('The node asks for', challenge.amountSat, 'sats by', challenge.acceptedMethods);
    if (challenge.amountSat > most) {
        throw new Error(`The price is more than ${most} sats`);
    }

    let paid: Response;
    const terms = challenge.cashu ? await wallet.decodeCashuRequest(challenge.cashu) : undefined;
    if (terms?.mint) {
        if (terms.amount !== challenge.amountSat) {
            throw new Error('The Cashu request does not match the price');
        }
        // A Cashu token pays for this one request. The node redeems it before
        // it answers. If the request fails, the node may not have redeemed
        // it, so the app takes it back with the operation's ID; reclaiming a
        // token the node did redeem recovers nothing.
        const { token, operationId } = await wallet.payCashuRequest(challenge.cashu!, { max: most });
        try {
            paid = await fetch(url, { ...request, headers: { ...request.headers, 'x-cashu': token } });
        }
        catch (error) {
            await wallet.reclaimCashu(operationId).catch(() => undefined);
            throw error;
        }
        if (paid.status === 402) {
            await wallet.reclaimCashu(operationId).catch(() => undefined);
        }
    }
    else if (challenge.invoice) {
        // The invoice must be for the price, and the price within what Alice
        // allows, before anything is paid.
        const decoded = await wallet.decodeLightningInvoice(challenge.invoice);
        if (decoded.network !== 'bc' || decoded.amount !== `${challenge.amountSat} sats`) {
            throw new Error('The invoice does not match the price');
        }
        if (expiresAt(decoded) <= Date.now()) {
            throw new Error('The invoice has expired');
        }
        // A payment can stay pending while it finds a route, and a pending
        // payment can still succeed, so the app checks until it settles. It
        // keeps the macaroon with the payment hash before paying, so that a
        // payment still pending when it stops checking, or one whose call
        // to pay never returned, can be used later.
        if (!decoded.payment_hash || !challenge.macaroon) {
            throw new Error('The node sent no payment hash or macaroon');
        }
        const paymentHash = decoded.payment_hash;
        pendingPayments.set(paymentHash, challenge.macaroon);
        await wallet.payLightningInvoice(challenge.invoice);
        let status = await wallet.checkLightningPayment(paymentHash);
        for (let check = 1; check < 30 && pending(status); check++) {
            await new Promise(resolve => setTimeout(resolve, 2000));
            status = await wallet.checkLightningPayment(paymentHash);
        }
        if (pending(status)) {
            throw new Error('The payment is still pending; settledPayments checks it again later');
        }
        if (!status.preimage) {
            pendingPayments.delete(paymentHash);
            throw new Error('The payment failed');
        }
        // The macaroon and the preimage together are the credential. The app
        // keeps them before making the request, so a request that gets no
        // answer is made again without paying again, and drops them once it
        // is answered. It never logs them.
        const credential = `L402 ${challenge.macaroon}:${status.preimage}`;
        credentials.push(credential);
        pendingPayments.delete(paymentHash);
        paid = await fetch(url, { ...request, headers: { ...request.headers, authorization: credential } });
        credentials.splice(credentials.indexOf(credential), 1);
    }
    else {
        throw new Error('The node asks for Cashu from a mint this wallet does not use, and offers no invoice');
    }
    log('Answer:', paid.status, await paid.json());
}
```

*`payments/l402.ts`*

This example is not run by the book's tests: the test stack's Drawbridge does not charge for its API. `tests/cashu-regtest/run.sh`, which is not part of CI, runs it against a regtest node whose Drawbridge does, paying once by Lightning and once with Cashu.

The app keeps a Lightning credential, the macaroon with the preimage, before it sends the request, so a request that fails is sent again with it instead of paying again. It keeps the `operationId` of a Cashu payment, and if the request fails or the node refuses the token, takes the token back with `reclaimCashu`; a token the node did redeem gives nothing back.

An app charges for its own API the same way, with its own identity's wallet: for Lightning, it creates an invoice with `createLightningInvoice`, ties it to the request, and serves the request once `checkLightningPayment` says it was paid. For Cashu, it hands out a NUT-18 payment request for a mint it trusts (`PaymentRequest` from `@cashu/cashu-ts`), takes a token with the request, and redeems it with `receiveCashu` before serving it, comparing what `receiveCashu` reports received with the price. Chapter 13's paid API does this.

## Cashu

A Cashu mint issues ecash: tokens worth sats, paid for over Lightning and redeemable at the same mint. The mint signs them blindly, so it cannot tell which token it issued to whom when they come back. A token is a bearer instrument: whoever holds it can redeem it, once.

Holding ecash means trusting its mint. The mint holds the sats behind every token, and it can refuse to redeem them or go away. A node's own mint is run by the node's operator. Keymaster refuses a mint that does not support NUT-07, NUT-08 and NUT-09, and does not spend at a mint whose fees are above one sat per input, or whose fee reserve for paying an invoice is above 5% or 10 sats, whichever is more.

### Mints

- `addCashu()` adds the node's own mint, which Drawbridge serves at `<public address>/cashu`. Keymaster reaches it through the node, as for every other node request.
- `addCashuMint(url)` adds another mint by its address. Keymaster reaches it only over HTTPS to a public address.
- `listCashuMints()` lists the identity's mints. `removeCashuMint(url)` removes one mint, and `removeCashu()` removes every mint from the identity. Both refuse to discard ecash or open operations unless `force` is given, and with `force`, `removeCashu()` discards the ecash at every mint.

Keymaster never contacts a mint the identity has not added: it refuses a token from any other mint before making a request.

### Holding ecash

- `createCashuMintQuote(amount)` asks the mint for an invoice for `amount` sats and checks that it is for that amount. The user pays the invoice from any Lightning wallet. The quote's ID can claim the ecash unless the mint supports NUT-20, in which case Keymaster locks the quote with a key of its own; treat it as a secret in either case.
- `claimCashuMintQuote(quote)` takes the ecash once the invoice is paid, and fails with `Cashu quote not paid` until then.
- `sendCashu(amount)` returns a token, its fee and an `operationId`. Until the token is redeemed, `reclaimCashu(operationId)` takes it back, and `listCashuSends()` lists what is waiting.
- `receiveCashu(token)` redeems a token at its mint and reports the amount received, after the mint's fee and any part already spent.
- `meltCashu(invoice)` pays a Lightning invoice from ecash.
- `getCashuBalance()` reports what is `spendable`, what is `inFlight` in an operation the mint has not finished, and what is `outstanding`: sent and not yet seen redeemed. The wallet learns that a token was redeemed at its next operation at that mint, or from `checkCashu()`, which settles every open operation.
- `restoreCashu()` finds ecash again from the wallet's seed. Ecash is derived from the seed (NUT-13), and the mint answers which of it exists and is unspent (NUT-09), so a wallet recovered from its recovery phrase restores its ecash. That includes a token sent and not yet redeemed.

### Payment requests

A NUT-18 payment request (`creqA…`, or `creqB…`) names an amount and the mints it accepts. `decodeCashuRequest(request)` reports the amount, the mints, and which of them the identity holds, without paying. `payCashuRequest(request, { max })` sends a token for the amount from that mint and returns it for the app to hand over; it refuses a request for more than `max`.

```ts
import { PaymentRequest } from '@cashu/cashu-ts';
import type Keymaster from '@didcid/keymaster';
import type { Book } from '../../../../lib/book.js';

// Alice buys ecash from her node's mint, gives some to Bob, pays Bob's
// payment request, and recovers her ecash from her recovery phrase.
export default async function cashu({ keymaster, newKeymaster, log }: Book) {
    const alicesWallet = keymaster;
    await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    await bobsWallet.createId('Bob');

    // Each wallet joins the mint its node runs. The mint is listed under the
    // node's public address.
    const mint = await alicesWallet.addCashu();
    await bobsWallet.addCashu();
    log('Mint:', mint.url, mint.isNodeMint ? '(the node\'s own)' : '');

    // Minting: the mint gives a Lightning invoice, and once it is paid the
    // wallet claims ecash for it. Keymaster has already checked that the
    // invoice is for the amount asked; the app shows it to the user, who pays
    // it from a Lightning wallet. This test node's mint pays its own invoices.
    const quote = await alicesWallet.createCashuMintQuote(100);
    log('Invoice for:', (await alicesWallet.decodeLightningInvoice(quote.request)).amount);
    const claimed = await claimWhenPaid(alicesWallet, quote.quote);
    log('Claimed:', claimed.amount);

    // A token is a bearer instrument: whoever holds it can redeem it. Send it
    // privately and never log it.
    const sent = await alicesWallet.sendCashu(30);
    log('Sent:', sent.amount, 'fee:', sent.fee);
    log('Alice:', await balance(alicesWallet));
    const received = await bobsWallet.receiveCashu(sent.token);
    log('Bob received:', received.amount);
    try {
        await bobsWallet.receiveCashu(sent.token);
    }
    catch (error) {
        log('Redeeming it again:', (error as Error).message);
    }

    // A payment request (NUT-18) names an amount and the mints it accepts.
    // Bob's app makes one; Alice's reads it, asks her, and pays at most what
    // she agreed to.
    const request = new PaymentRequest(undefined, undefined, 20, 'sat', [mint.url], 'Seeds', true).toEncodedCreqA();
    const terms = await alicesWallet.decodeCashuRequest(request);
    log('The request asks for:', terms);
    if (await aliceAgrees(terms.amount)) {
        const paid = await alicesWallet.payCashuRequest(request, { max: terms.amount });
        log('Bob received:', (await bobsWallet.receiveCashu(paid.token)).amount);
    }
    log('Alice:', await balance(alicesWallet));

    // Ecash is derived from the wallet's seed, so a wallet that lost its
    // record of it finds it again at the mint.
    await alicesWallet.removeCashu(true);
    await alicesWallet.addCashu();
    log('After losing it:', await balance(alicesWallet));
    log('Restored:', (await alicesWallet.restoreCashu()).amount);
    log('Alice:', await balance(alicesWallet));
}

// The mint answers that a quote is not paid until the invoice is settled.
async function claimWhenPaid(wallet: Keymaster, quote: string) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await wallet.claimCashuMintQuote(quote);
        }
        catch (error) {
            if (!(error as Error).message.startsWith('Cashu quote not paid') || attempt >= 30) {
                throw error;
            }
            await new Promise(resolve => setTimeout(resolve, 2000));
        }
    }
}

async function balance(wallet: Keymaster) {
    const { spendable, outstanding } = await wallet.getCashuBalance();
    return { spendable, outstanding };
}

// In an app, this is where the user confirms the payment.
async function aliceAgrees(amount: number) {
    return amount <= 25;
}
```

*`payments/cashu.ts`*

Output:

```text
Mint: https://mint.invalid/cashu (the node's own)
Invoice for: 100 sats
Claimed: 100
Sent: 30 fee: 0
Alice: {
  "spendable": 70,
  "outstanding": 30
}
Bob received: 30
Redeeming it again: Cashu token already spent
The request asks for: {
  "amount": 20,
  "mints": [
    "https://mint.invalid/cashu"
  ],
  "mint": "https://mint.invalid/cashu"
}
Bob received: 20
Alice: {
  "spendable": 50,
  "outstanding": 20
}
After losing it: {
  "spendable": 0,
  "outstanding": 0
}
Restored: 50
Alice: {
  "spendable": 50,
  "outstanding": 0
}
```

In Python, where Keymaster reads payment requests and does not make them, Bob's app encodes the request itself, as CBOR in `creqA` form:

```py
import asyncio
import base64

import cbor2
from keymaster import Keymaster

from book import Book, run


# Alice buys ecash from her node's mint, gives some to Bob, pays Bob's
# payment request, and recovers her ecash from her recovery phrase.
async def cashu(book: Book) -> None:
    alices_wallet, log = book.keymaster, book.log
    await alices_wallet.create_id("Alice")
    bobs_wallet = await book.new_keymaster()
    await bobs_wallet.create_id("Bob")

    # Each wallet joins the mint its node runs. The mint is listed under the
    # node's public address.
    mint = await alices_wallet.add_cashu()
    await bobs_wallet.add_cashu()
    log("Mint:", mint["url"], "(the node's own)" if mint["isNodeMint"] else "")

    # Minting: the mint gives a Lightning invoice, and once it is paid the
    # wallet claims ecash for it. Keymaster has already checked that the
    # invoice is for the amount asked; the app shows it to the user, who pays
    # it from a Lightning wallet. This test node's mint pays its own invoices.
    quote = await alices_wallet.create_cashu_mint_quote(100)
    log("Invoice for:", (await alices_wallet.decode_lightning_invoice(quote["request"]))["amount"])
    claimed = await claim_when_paid(alices_wallet, quote["quote"])
    log("Claimed:", claimed["amount"])

    # A token is a bearer instrument: whoever holds it can redeem it. Send it
    # privately and never log it.
    sent = await alices_wallet.send_cashu(30)
    log("Sent:", sent["amount"], "fee:", sent["fee"])
    log("Alice:", await balance(alices_wallet))
    received = await bobs_wallet.receive_cashu(sent["token"])
    log("Bob received:", received["amount"])
    try:
        await bobs_wallet.receive_cashu(sent["token"])
    except Exception as error:
        log("Redeeming it again:", str(error))

    # A payment request (NUT-18) names an amount and the mints it accepts.
    # Bob's app makes one; Alice's reads it, asks her, and pays at most what
    # she agreed to. Keymaster reads requests and does not make them, so the
    # app encodes this one itself.
    request = payment_request(20, [mint["url"]], "Seeds")
    terms = await alices_wallet.decode_cashu_request(request)
    log("The request asks for:", terms)
    if await alice_agrees(terms["amount"]):
        paid = await alices_wallet.pay_cashu_request(request, {"max": terms["amount"]})
        log("Bob received:", (await bobs_wallet.receive_cashu(paid["token"]))["amount"])
    log("Alice:", await balance(alices_wallet))

    # Ecash is derived from the wallet's seed, so a wallet that lost its
    # record of it finds it again at the mint.
    await alices_wallet.remove_cashu(True)
    await alices_wallet.add_cashu()
    log("After losing it:", await balance(alices_wallet))
    log("Restored:", (await alices_wallet.restore_cashu())["amount"])
    log("Alice:", await balance(alices_wallet))


# A single-use NUT-18 request for an amount in sats, as `creqA` followed by
# the base64url of its CBOR.
def payment_request(amount: int, mints: list[str], description: str) -> str:
    fields = {"a": amount, "u": "sat", "s": True, "m": mints, "d": description}
    return "creqA" + base64.urlsafe_b64encode(cbor2.dumps(fields)).decode()


# The mint answers that a quote is not paid until the invoice is settled.
async def claim_when_paid(wallet: Keymaster, quote: str) -> dict:
    attempt = 1
    while True:
        try:
            return await wallet.claim_cashu_mint_quote(quote)
        except Exception as error:
            if not str(error).startswith("Cashu quote not paid") or attempt >= 30:
                raise
            attempt += 1
            await asyncio.sleep(2)


async def balance(wallet: Keymaster) -> dict:
    totals = await wallet.get_cashu_balance()
    return {"spendable": totals["spendable"], "outstanding": totals["outstanding"]}


# In an app, this is where the user confirms the payment.
async def alice_agrees(amount: int) -> bool:
    return amount <= 25


run(cashu)
```

*`payments/cashu.py`*

Output:

```text
Mint: https://mint.invalid/cashu (the node's own)
Invoice for: 100 sats
Claimed: 100
Sent: 30 fee: 0
Alice: {
  "spendable": 70,
  "outstanding": 30
}
Bob received: 30
Redeeming it again: Cashu token already spent
The request asks for: {
  "amount": 20,
  "mints": [
    "https://mint.invalid/cashu"
  ],
  "mint": "https://mint.invalid/cashu"
}
Bob received: 20
Alice: {
  "spendable": 50,
  "outstanding": 20
}
After losing it: {
  "spendable": 0,
  "outstanding": 0
}
Restored: 50
Alice: {
  "spendable": 50,
  "outstanding": 0
}
```

### Paying a DID

`sendCashuTo(recipient, amount, { memo, locktime })` sends ecash that only the recipient can redeem. The token is locked (NUT-11) to the key in the recipient's confirmed DID document, and the sender can take it back with `reclaimCashu` once the locktime has passed: three days unless given, at most seven, which is how long a relay keeps a message. The token goes to the recipient's DIDComm mailbox in a message, so the recipient must have published a DIDComm endpoint (chapter 8), and the mint must support NUT-11. If the message cannot be delivered, the result says so in `delivered` and `error`, and `checkCashu()` sends it again.

The recipient's `listCashuMessages()` lists the payments in the mailbox, with the sender when the message is authenticated, and whether this identity can redeem each; `receiveCashuMessages()` redeems them. A token message stays in the mailbox until it is redeemed, so `receiveDidComm` leaves it there for these.

```ts
import type Keymaster from '@didcid/keymaster';
import type { Book } from '../../../../lib/book.js';

// Alice pays Bob by his DID: ecash locked to Bob's key, delivered to his
// DIDComm mailbox.
export default async function cashuToDid({ keymaster, newKeymaster, log }: Book) {
    const alicesWallet = keymaster;
    const alice = await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');
    const carolsWallet = await newKeymaster();
    await carolsWallet.createId('Carol');

    // The recipient needs a DIDComm endpoint, and both need the mint.
    for (const wallet of [alicesWallet, bobsWallet, carolsWallet]) {
        await wallet.publishDidComm();
        await wallet.addCashu();
    }
    await fund(alicesWallet, 50);

    // The token is locked to the key in Bob's DID document, with Alice's key
    // able to take it back after the locktime (three days unless given).
    const sent = await alicesWallet.sendCashuTo(bob, 20, { memo: 'For the seeds' });
    log('Sent:', sent.amount, 'to Bob:', sent.recipient === bob, 'delivered:', sent.delivered);

    // Anyone who copies the token cannot redeem it without Bob's key.
    try {
        await carolsWallet.receiveCashu(sent.token);
    }
    catch (error) {
        log('Carol:', (error as Error).message);
    }

    // Bob's wallet lists the payments waiting in his mailbox, then redeems
    // them. A token message stays in the mailbox until it is redeemed.
    for (const message of await bobsWallet.listCashuMessages()) {
        log('Waiting:', message.amount, message.memo, 'from Alice:', message.sender === alice, 'redeemable:', message.redeemable);
    }
    const accepted = await bobsWallet.receiveCashuMessages();
    log('Redeemed:', accepted.redeemed.map(item => item.amount), 'failed:', accepted.failed.length);
    log('Waiting now:', (await bobsWallet.listCashuMessages()).length);
    log('Bob:', (await bobsWallet.getCashuBalance()).spendable);

    // Alice's wallet learns that the token was redeemed when it checks.
    await alicesWallet.checkCashu();
    const { spendable, outstanding } = await alicesWallet.getCashuBalance();
    log('Alice:', { spendable, outstanding });
}

async function fund(wallet: Keymaster, amount: number) {
    const quote = await wallet.createCashuMintQuote(amount);
    for (let attempt = 1; ; attempt++) {
        try {
            return await wallet.claimCashuMintQuote(quote.quote);
        }
        catch (error) {
            if (!(error as Error).message.startsWith('Cashu quote not paid') || attempt >= 30) {
                throw error;
            }
            await new Promise(resolve => setTimeout(resolve, 2000));
        }
    }
}
```

*`payments/cashu-to-did.ts`*

Output:

```text
Sent: 20 to Bob: true delivered: true
Carol: Cashu token locked: locked until <time 1>, and to a key this identity does not hold
Waiting: 20 For the seeds from Alice: true redeemable: true
Redeemed: [
  20
] failed: 0
Waiting now: 0
Bob: 20
Alice: {
  "spendable": 30,
  "outstanding": 0
}
```

## Secrets and money in an app

- Never log or send anywhere a Cashu token, a mint quote's ID, a Lightning admin or invoice key, a preimage, or an L402 macaroon. Each of them is money, or proof of payment, for whoever holds it.
- Ask the user before paying, and show what is paid: the amount and description of an invoice, the amount of a payment request. Check an invoice's amount, network and expiry before paying it, and give `payCashuRequest` a `max`.
- Expect payments to fail and to take time: an invoice can expire, a mint can be unreachable, and a message can wait in a mailbox. `checkCashu()` settles what was left open.


# 10. Publishing: Memeplex

**At the end of this chapter** you can publish on Memeplex, Archon's publishing protocol: as yourself, under your own key, and as a client that publishes for its users under grants they give it. You will know when a publication counts, and how to read what counts back from an indexer.

**It needs** chapter 3, and chapter 4 for content stored on the node. Publishing for real needs a node that anchors on one of the chains Memeplex permits, and reading needs a node that runs the Memeplex indexer behind its Drawbridge.

**Examples:** `own-post.ts`, `client-grant.ts` and `status.ts`, all run in-process, in `examples/publishing/`. `own-post.py` is `own-post.ts` in Python, run against a node.

## The model

A publication is a DID: an asset whose data has a `memeplex` member, the object. The object states its `v` (1), its `kind` and its `author`, the user it is attributed to. Every edit is a new version of the asset, so the publication's history is the asset's history, and a response names the exact version it answers.

Two identities are involved in each object:

- **The author** is the user the object is attributed to.
- **The publisher** is the identity that signs the object and controls the asset. An author can publish under their own key, and is then their own publisher. Or a user grants a client, an app or a service, the right to publish for them: the client is the publisher, and the object names the `grant`.

Memeplex adds no rule to the node. The node accepts any asset its controller signs; whether an object is attributed to its author is decided by a verifier (`attribute` in `@didcid/memeplex`) from the object's versions as the node resolves them, and from the versions of the grant it names. The node's Memeplex indexer runs the same verifier over every object it finds.

An object counts only once a block on its registry anchors it, and only on these registries:

| Registry | Chain |
|---|---|
| `BTC:mainnet` | Bitcoin |
| `ZEC:mainnet` | Zcash |
| `ETH:mainnet` | Ethereum |
| `SOL:mainnet-beta` | Solana |

Anything published on another registry, a testnet, `local`, `hyperswarm` or `pin`, is never attributed. The reason is that attribution compares positions on one chain: an object under a grant counts only where its block comes after the grant's creation and before the grant ended, and a publisher can backdate the time it signs but cannot put an operation in an earlier block. Until its block is found, an object is pending: the node shares it at once, but a reader that follows the rules does not show it as the author's. Do not take `didDocumentMetadata.confirmed` as a sign that an object counts: it is `true` for every creation from the start, anchored or not.

The examples run on a node in their own process, which has no chain. Each one anchors what it publishes itself with `anchor` from [`node.ts`](source/examples/publishing/node.ts), which puts the operations waiting for `BTC:mainnet` in a new block, as the node's chain mediator does when it finds its batch. On a real node, the mediator does this, and an operation waits for the next batch that the mediator anchors.

## Publishing as yourself

Keymaster's Memeplex commands act as the wallet's current identity, or as the identity named by the `identity` option, which leaves the current identity as it is:

- `memeplexPublish(object, { registry })` publishes an object under the identity's own key, with the identity as the author, on a permitted registry that the node supports. It fills in `v` and `author`, checks the object against the schemas, and returns its DID. The identity itself must not be on `local`, because the assets of a `local` identity are created on `local`.
- `memeplexEdit(did, object)` writes a new version. An edit replaces the whole object, so it states every field; a field it leaves out is removed.
- `memeplexWithdraw(did)` deletes the asset. The publication becomes a tombstone once the deletion is anchored; its earlier versions can still be resolved.

The `body` option carries the text of a post or a paper, in Markdown. Keymaster stores it on the node, exactly as given, and the object's `content` refers to it as `{ cid, type, bytes }`. The same option carries the JSON document of a feed or a collection (see Kinds). For a paper, the `pdf` and `source` options carry the files' bytes in base64; each is stored on the node, and its type is taken from its bytes (`paperFileType` in `@didcid/memeplex`): a PDF, and LaTeX or a gzip archive for the source. What is stored is checked first, so nothing is stored for an object that would be refused, and the node pins what it stores.

```ts
import { attribute } from '@didcid/memeplex';
import type { ResolvedVersion } from '@didcid/memeplex';
import type { Book } from '../../../../lib/book.js';
import { REGISTRY, anchor } from './node.js';

// Alice publishes an article under her own key, edits it and withdraws it,
// and checks after each step what the Memeplex verifier makes of it.
export default async function ownPost({ keymaster, gatekeeper, log }: Book) {
    const alice = await keymaster.createId('Alice');

    // The verifier reads every version of the object as the node resolves
    // them. An object published under its author's key names no grant, so
    // there are no grants to read.
    const verdict = async (did: string) => {
        const [versions] = await gatekeeper.resolveVersions([did]);
        const publication = attribute(versions as unknown as ResolvedVersion[], []);
        const outcomes = publication.versions.map(version => `${version.type} ${version.outcome}`);
        return [publication.state, ...outcomes].join(', ');
    };

    // An article is a post with a title. Its Markdown body is stored on the
    // node, and the object refers to it by CID.
    const article = await keymaster.memeplexPublish(
        { kind: 'post', title: 'Notes on anchoring', summary: 'Why a publication waits for its block.' },
        { registry: REGISTRY, body: '# Notes on anchoring\n\nA version counts once its block is found.\n' },
    );
    const { memeplex } = (await keymaster.resolveDID(article)).didDocumentData as { memeplex: Record<string, unknown> };
    log('Published:', memeplex);
    log('Author is Alice:', memeplex.author === alice);
    log('Before its block:', await verdict(article));

    await anchor(gatekeeper);
    log('Anchored:', await verdict(article));

    // An edit replaces every field of the object, so it states them all.
    await keymaster.memeplexEdit(article,
        { kind: 'post', title: 'Notes on anchoring, revised', summary: 'Why a publication waits for its block.' },
        { body: '# Notes on anchoring\n\nA version counts once its block is found, and not before.\n' });
    log('Edited:', await verdict(article));
    await anchor(gatekeeper);
    log('Edit anchored:', await verdict(article));

    // Withdrawing deletes the asset. Earlier versions stay readable, and the
    // publication is a tombstone.
    await keymaster.memeplexWithdraw(article);
    await anchor(gatekeeper);
    log('Withdrawn:', await verdict(article));

    // Only the mainnets Memeplex permits are accepted.
    try {
        await keymaster.memeplexPublish({ kind: 'post', text: 'Hello.' }, { registry: 'hyperswarm' });
    }
    catch (error) {
        log('On hyperswarm:', (error as Error).message);
    }
}
```

*`publishing/own-post.ts`*

Output:

```text
Published: {
  "kind": "post",
  "title": "Notes on anchoring",
  "summary": "Why a publication waits for its block.",
  "content": {
    "cid": "<cid 1>",
    "type": "text/markdown",
    "bytes": 64
  },
  "v": 1,
  "author": "did:cid:…1"
}
Author is Alice: true
Before its block: pending, create pending
Anchored: published, create attributed
Edited: published, create attributed, update pending
Edit anchored: published, create attributed, update attributed
Withdrawn: withdrawn, create attributed, update attributed, delete attributed
On hyperswarm: Invalid parameter: options.registry: hyperswarm is not a registry an object may be published on (BTC:mainnet, ZEC:mainnet, ETH:mainnet, SOL:mainnet-beta)
```

The verifier attributes the longest run of versions, from the creation on, that satisfy its checks. A version that waits for its block leaves it and the versions after it pending; a version that fails a check ends attribution there, and the earlier versions stay attributed. The publication shows its last attributed version.

The verifier is a TypeScript package, so a Python app reads its verdict from the node's indexer, with `memeplex_status` (see Reading, below). The indexer has nothing for an object until its creation is anchored. The example runs against the book's test node, which anchors on request, as `node.ts` does for the TypeScript examples:

```py
from book import Book, anchor, run

# The registry the example publishes on. Memeplex attributes objects only on
# the mainnets it permits.
REGISTRY = "BTC:mainnet"


# Alice publishes an article under her own key, edits it and withdraws it,
# and asks after each step what the node's Memeplex indexer makes of it.
# The Memeplex verifier is a TypeScript package (@didcid/memeplex); a Python
# app reads its verdict from an indexer, through memeplex_status.
async def own_post(book: Book) -> None:
    keymaster, gatekeeper, log = book.keymaster, book.gatekeeper, book.log
    alice = await keymaster.create_id("Alice")

    # The indexer applies the verifier to every version of the object, and
    # has nothing for an object until its creation is anchored.
    async def verdict(did: str) -> str:
        status = await keymaster.memeplex_status(did)
        if status is None:
            return "not in the indexer"
        outcomes = [f"{version['type']} {version['outcome']}" for version in status["versions"]]
        return ", ".join([status["state"], *outcomes])

    # An article is a post with a title. Its Markdown body is stored on the
    # node, and the object refers to it by CID.
    article = await keymaster.memeplex_publish(
        {"kind": "post", "title": "Notes on anchoring", "summary": "Why a publication waits for its block."},
        {"registry": REGISTRY, "body": "# Notes on anchoring\n\nA version counts once its block is found.\n"},
    )
    memeplex = (await keymaster.resolve_did(article))["didDocumentData"]["memeplex"]
    log("Published:", memeplex)
    log("Author is Alice:", memeplex["author"] == alice)
    log("Before its block:", await verdict(article))

    await anchor(gatekeeper)
    log("Anchored:", await verdict(article))

    # An edit replaces every field of the object, so it states them all.
    await keymaster.memeplex_edit(
        article,
        {"kind": "post", "title": "Notes on anchoring, revised", "summary": "Why a publication waits for its block."},
        {"body": "# Notes on anchoring\n\nA version counts once its block is found, and not before.\n"},
    )
    log("Edited:", await verdict(article))
    await anchor(gatekeeper)
    log("Edit anchored:", await verdict(article))

    # Withdrawing deletes the asset. Earlier versions stay readable, and the
    # publication is a tombstone.
    await keymaster.memeplex_withdraw(article)
    await anchor(gatekeeper)
    log("Withdrawn:", await verdict(article))

    # Only the mainnets Memeplex permits are accepted.
    try:
        await keymaster.memeplex_publish({"kind": "post", "text": "Hello."}, {"registry": "hyperswarm"})
    except Exception as error:
        log("On hyperswarm:", str(error))


run(own_post)
```

*`publishing/own-post.py`*

Output:

```text
Published: {
  "kind": "post",
  "title": "Notes on anchoring",
  "summary": "Why a publication waits for its block.",
  "content": {
    "cid": "<cid 1>",
    "type": "text/markdown",
    "bytes": 64
  },
  "v": 1,
  "author": "did:cid:…1"
}
Author is Alice: true
Before its block: not in the indexer
Anchored: published, create attributed
Edited: published, create attributed, update pending
Edit anchored: published, create attributed, update attributed
Withdrawn: withdrawn, create attributed, update attributed, delete attributed
On hyperswarm: Invalid parameter: options.registry: hyperswarm is not a registry an object may be published on (BTC:mainnet, ZEC:mainnet, ETH:mainnet, SOL:mainnet-beta)
```

## Publishing for users, as a client

A client publishes for a user under a grant: an asset that the user creates and signs, naming the client and what it may publish.

1. **The client asks.** `memeplexRequestGrant(name, { actions, registries })` creates a grant request, an asset the client controls on `hyperswarm`, valid for an hour, and returns `archon://auth?grant=<DID>`, the link a wallet opens. `registries` defaults to the permitted registries the client's node supports; a grant is created on one of them, and the client publishes everything for that user there. `actions` defaults to none listed, which asks for every kind.
2. **The user grants.** The user's wallet shows the request in its Auth tab: who asks, what for, and on which registries, of those the wallet's own node also supports. When the user approves, it creates the grant, `{ memeplexGrant: { v, client, request, actions?, expiresAt? } }`. Keymaster's `createGrant(link)` is what the wallets call.
3. **The client finds it.** The wallet sends nothing back. The client finds the grants that name its request with `findGrants` from `@didcid/memeplex/client`, or a signed-in user's grants with `grantsFrom`. Anyone who saw the link could create a grant that names it, so the client checks whose grant it is before it publishes anything.
4. **The client publishes.** `memeplexPublish(object, { grant })` publishes for the grant's user, on the grant's registry. It refuses a grant that is to another identity, revoked, or not anchored yet, and a kind the grant does not allow.

```ts
import { attribute, namedGrants } from '@didcid/memeplex';
import type { ResolvedVersion } from '@didcid/memeplex';
import { MemeplexClient } from '@didcid/memeplex/client';
import type { Book } from '../../../../lib/book.js';
import { anchor } from './node.js';

// A client asks Alice for a grant, publishes a post for her under it, and
// hands the post over to her. Alice then revokes the grant.
export default async function clientGrant({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    const clientsWallet = keymaster;
    const client = await clientsWallet.createId('Example client');
    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');

    const verdict = async (did: string) => {
        const [versions] = await gatekeeper.resolveVersions([did]) as unknown as ResolvedVersion[][];
        const grants = await gatekeeper.resolveVersions(namedGrants(versions)) as unknown as ResolvedVersion[][];
        const publication = attribute(versions, grants);
        const outcomes = publication.versions.map(version => `${version.type} ${version.outcome}`);
        return [publication.state, ...outcomes].join(', ');
    };
    const failure = async (work: () => Promise<unknown>) => {
        try {
            await work();
            return 'done';
        }
        catch (error) {
            return (error as Error).message;
        }
    };

    // The client asks for posts and replies, on the permitted registries its
    // node supports. The request is an asset the client controls; the link
    // names it, and the client shows it to the user as a link or a QR code.
    const asked = await clientsWallet.memeplexRequestGrant('Example client', { actions: ['memeplex:post', 'memeplex:reply'] });
    log('Link:', asked.link);
    log('Request:', asked.request);

    // Alice's wallet shows her the request and creates the grant when she
    // approves it, on a registry the request lists.
    const grant = await alicesWallet.createGrant(asked.link);
    log('Before the grant is anchored:', await failure(() => clientsWallet.memeplexPublish({ kind: 'post', text: 'Too soon.' }, { grant })));
    await anchor(gatekeeper);

    // The wallet sends nothing back: the client finds the grants that name
    // its request. Anyone who saw the link could make one, so the client
    // checks whose it is.
    const found = await new MemeplexClient({ keymaster: clientsWallet, gatekeeper, identity: client }).findGrants(asked.did);
    for (const { did, grant: read } of found) {
        log('Found:', did === grant, read.status, read.status === 'valid' && read.user === alice ? 'from Alice' : 'from someone else');
    }

    // Under the grant, the post is Alice's and the client holds it.
    const post = await clientsWallet.memeplexPublish({ kind: 'post', text: 'Hello from Alice, through a client.' }, { grant });
    await anchor(gatekeeper);
    const { memeplex } = (await alicesWallet.resolveDID(post)).didDocumentData as { memeplex: Record<string, unknown> };
    log('Author is Alice:', memeplex.author === alice, 'grant:', memeplex.grant === grant);
    log('Post:', await verdict(post));

    // The grant allows posts and replies, so a tag is refused before anything
    // is created.
    log('A tag:', await failure(() => clientsWallet.memeplexPublish({ kind: 'tag', target: post, tag: 'hello' }, { grant })));

    // The client hands the post to Alice, who holds it from then on under her
    // own key and edits it herself.
    await clientsWallet.memeplexHandOver(post);
    await anchor(gatekeeper);
    await alicesWallet.memeplexEdit(post, { kind: 'post', text: 'Hello from Alice, now held by Alice.' });
    await anchor(gatekeeper);
    log('After the handover and her edit:', await verdict(post));

    // Revoking the grant ends it once the deletion is anchored.
    await alicesWallet.revokeGrant(grant);
    await anchor(gatekeeper);
    log('After revoking:', await failure(() => clientsWallet.memeplexPublish({ kind: 'post', text: 'Too late.' }, { grant })));
}
```

*`publishing/client-grant.ts`*

Output:

```text
Link: archon://auth?grant=did:cid:…1
Request: {
  "v": 1,
  "name": "Example client",
  "actions": [
    "memeplex:post",
    "memeplex:reply"
  ],
  "registries": [
    "BTC:mainnet"
  ]
}
Before the grant is anchored: Invalid parameter: grant: did:cid:…2 is not anchored on BTC:mainnet yet
Found: true valid from Alice
Author is Alice: true grant: true
Post: published, create attributed
A tag: Invalid parameter: grant: did:cid:…2 does not allow a tag
After the handover and her edit: published, create attributed, update attributed, update attributed
After revoking: Invalid parameter: grant: did:cid:…2 is revoked
```

A grant's actions are `memeplex:post` (posts and papers), `memeplex:reply`, `memeplex:rate`, `memeplex:tag`, `memeplex:feed` and `memeplex:collection`. A grant with none listed allows every kind. The user can narrow it or give it an expiry with `updateGrant`, and ends it with `revokeGrant`. The scope limits what the client creates; permission to create an object includes permission to edit and withdraw it while the grant is in force. Revocation takes effect at the block that anchors it. Expiry is compared with block times, which a chain does not keep strictly in order, so it is approximate. Nothing published before either is affected.

### Handing over and continuing

An object's holder is its controller with the grant it names. Two operations move an object to another holder:

- **A handover**, `memeplexHandOver(did, grant?)`, is signed by the current holder and changes only the holder: to the author, with no grant, or to the client of another grant from the author on the object's registry, which may be a new grant to the same client. The object keeps its DID. A client whose grant has ended uses it to move its objects to a new grant, or to give them back.
- **A continuation**, `memeplexContinue(did, { changes, grant? })`, is a new object that names a version of the original in `continues` and `continuesVersion`, published by the author under their own key or by another client under a grant from the author. It needs nothing from the original's holder, so the author can take a publication back from a client that is gone or will not hand it over. The original and its continuation are one publication, identified by the first DID, and the indexer shows its last object, its head. Of several continuations of one object that count, the one anchored first is its successor; the others publish nothing.

Changing an asset's controller with `transferAsset` is not a handover: it leaves `grant` as it was, and attribution ends there.

## Kinds

| Kind | What it is |
|---|---|
| `post` | Text, inline in `text` or stored as a `content` body. A post with a `title` is an article. A post with a `target` and `targetVersion` is a boost, or with text a quote post. |
| `paper` | Scholarly work: a Markdown body, a `title`, an abstract in `summary`, its `authors`, and an optional `pdf` and `source`. |
| `reply` | An answer to one version of another object. A reply with a `verdict` is a review. |
| `rating` | A score from `min` to `max` on one version of another object. |
| `tag` | A word, or an emoji, applied to one version of another object. |
| `feed` | A way of reading: a `title` and a JSON document of lists, who to follow, who to hide, whose labels count. |
| `collection` | A set of publications read as one work: a `title` and a JSON document of entries, with headings. A book, a periodical's issue or a reading list. |

An object that names one version of another as its `target` and `targetVersion` is a response: every reply, rating and tag, and a post with a target. Keymaster fills in `targetVersion` with the target's latest version when only `target` is given. Every kind has the same rules of attribution.

A feed's and a collection's documents are given to `memeplexPublish` and `memeplexEdit` as `body`. Keymaster checks each with the rules of its kind (`readFeedOrWhy` and `readCollectionOrWhy` in `@didcid/memeplex`) before storing it, and refuses one that breaks a rule, naming the rule, because a reader ignores such a document. A collection's member is shown as published in it only where both sides say so: the collection's document lists it, and the member states a `part-of` relation to the collection.

Some meanings are conventions of readers, not kinds:

- A **reaction** is a tag whose value is a single emoji, or that has an `image`, a custom emoji. Any other tag is a word tag, which readers can use as a label.
- A **pin** is a tag with the value `pinned` that an author puts on a publication of their own, to show it first on their profile.
- **`relations`** state how a post, paper or collection relates to a version of another publication: `translation-of`, `corrects`, `retracts`, `uses` or `part-of`.
- **`mentions`** list the DIDs of the users a post, paper or reply mentions, so that each can be told.
- **`passage`** on a response names the passage of the target version it is about, by byte offsets into the target's text and a quote of it.

Each of these is a claim by whoever publishes it and attributes nothing to anyone else. The full list of fields is in [the reference](../../plans/memeplex-reference-1436.md).

## Reading

The Memeplex indexer (the `memeplex` Compose profile) reads every object and grant on its node, runs the verifier over them, and serves what counts: a publication with its versions and responses, timelines, threads, an author's activity, search and tags. It reads every DID when it starts and then follows the node's changes. Drawbridge serves its reads at `/memeplex`. An app reads it with `IndexerClient` from `@didcid/memeplex/client`.

`memeplexStatus(did)` asks the node's indexer, through Drawbridge, what it makes of an object: its `state` (`published`, `withdrawn`, `pending` or `none`), each version with whether it is attributed, the index of the version shown (`current`) and the object as published, and for a publication with continuations its `chain` and `head`. It is `null` until the object's creation is anchored, because the indexer lists nothing before that, and it throws when the node runs no indexer. The Keymaster must be connected to the node's Drawbridge (`DrawbridgeClient`). The example serves the indexer from its own process, with `startIndexer` from `node.ts`.

```ts
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import { IndexerClient } from '@didcid/memeplex/client';
import type { Book } from '../../../../lib/book.js';
import { REGISTRY, anchor, startIndexer } from './node.js';

// Alice publishes a post and continues it, and reads what counts from the
// node's Memeplex indexer: through Keymaster's memeplexStatus, and through
// the indexer's own reads.
export default async function status({ gatekeeper, log }: Book) {
    const indexer = await startIndexer(gatekeeper);
    try {
        // memeplexStatus reads the indexer through the node's Drawbridge, so
        // this wallet's Keymaster is connected to a node that serves one.
        const alicesWallet = new Keymaster({ gatekeeper: indexer.node, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: 'passphrase' });
        await alicesWallet.loadOrCreateWallet();
        const alice = await alicesWallet.createId('Alice');

        const shown = async (did: string) => {
            const read = await alicesWallet.memeplexStatus(did);
            return read && { state: read.state, current: read.current, text: read.memeplex?.text, chain: read.chain?.length };
        };

        const post = await alicesWallet.memeplexPublish({ kind: 'post', text: 'First thoughts.' }, { registry: REGISTRY });
        await indexer.poll();
        log('Before its block:', await shown(post));

        await anchor(gatekeeper);
        await indexer.poll();
        log('Anchored:', await shown(post));

        // A continuation is a new object that names a version of the post.
        // Alice continues her own post, as she would one that a client holds
        // and will not hand over. The publication keeps the post's DID, and
        // shows the continuation, its head.
        const continuation = await alicesWallet.memeplexContinue(post, { changes: { text: 'Second thoughts.' } });
        await anchor(gatekeeper);
        await indexer.poll();
        log('Continued:', await shown(post));
        const read = await alicesWallet.memeplexStatus(continuation);
        log('Read by the continuation: publication is the post:', read?.did === post, 'head is the continuation:', read?.head === continuation);

        // The indexer's other reads, as a reading app uses them.
        const reader = new IndexerClient(indexer.url);
        const { publications } = await reader.timeline([alice]);
        log('Alice\'s timeline:', publications.map(publication => publication.memeplex?.text));
    }
    finally {
        await indexer.close();
    }
}
```

*`publishing/status.ts`*

Output:

```text
Before its block: null
Anchored: {
  "state": "published",
  "current": 0,
  "text": "First thoughts."
}
Continued: {
  "state": "published",
  "current": 1,
  "text": "Second thoughts.",
  "chain": 2
}
Read by the continuation: publication is the post: true head is the continuation: true
Alice's timeline: [
  "Second thoughts."
]
```

## Running a site

Memepool is a Memeplex client run as a service, with pages for reading and writing (the `memepool` Compose profile). Users sign in with their wallets and grant it the right to publish for them; it publishes under those grants with its own key, kept in a wallet of its own. A Memepool site can run on a node, or on a host of its own with only the Memepool service and an indexer, using a remote node's Drawbridge: `docker/memepool-host` does that, and the remote Drawbridge must not charge for its API (chapter 9). Chapter 13 builds a smaller publishing site from this chapter's code.


# 11. Agents

**At the end of this chapter** you can give an AI agent an identity of its own, show who stands behind it, and connect it to Archon through the MCP server, with the limits that keep it from doing what its user did not ask for.

**It needs** chapters 3 and 6. The MCP example needs a node with Drawbridge; the agent's identity example is given a Keymaster.

**Examples:** `agent-identity.ts`, run in-process, and `mcp.ts`, run against a node, in `examples/agents/`. `agent-identity.py` is `agent-identity.ts` in Python, run against a node.

## An agent's own DID

An agent is given an identity of its own, created in a wallet that the agent uses, on the machine where it runs. It does not use its user's identity:

- **The user's keys stay with the user.** Almost every user's identity lives in a wallet in their browser or on their phone. An agent that held those keys could do anything as the user, and a leak from the agent's machine or from the model's context would give them away for good.
- **What the agent does is the agent's.** Everything the agent signs is signed by its DID, so a reader can tell the agent's work from the user's, and the user's identity carries no history the user did not make.
- **The agent can be stopped.** Its user or operator revokes what was given to it, a credential or a grant, and the agent's own DID can be revoked, without changing the user's identity.

Where the agent acts for a user, the user gives it something it can show, signed by the user's own wallet: a credential to the agent's DID (chapter 6), or a Memeplex grant to publish in the user's name (chapter 10). A wallet can hold several identities; Keymaster's Memeplex commands take an `identity` option to act as one of them without changing the wallet's current identity.

## Who stands behind it

A person or an organization that runs an agent says so in a credential to the agent's DID, as any issuer does. Anyone who needs to know asks the agent for it with a challenge, and the agent answers with its own key. When the operator stops running the agent, it revokes the credential.

```ts
import type { Book } from '../../../../lib/book.js';

// An organization runs an AI agent. The agent has an identity of its own, in
// its own wallet, and a credential from the organization says who operates
// it. A service asks the agent to prove that before it deals with it.
export default async function agentIdentity({ keymaster, newKeymaster, log }: Book) {
    const operatorsWallet = keymaster;
    const operator = await operatorsWallet.createId('Example Labs');

    // The agent's wallet is the one the agent uses, on the machine it runs on.
    // It holds the agent's keys and no one else's.
    const agentsWallet = await newKeymaster();
    const agent = await agentsWallet.createId('Research agent');

    // The operator states, in a credential to the agent's DID, that it
    // operates the agent and what for.
    const schema = await operatorsWallet.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { operatedBy: { type: 'string' }, purpose: { type: 'string' } },
        required: ['operatedBy', 'purpose'],
    });
    const bound = await operatorsWallet.bindCredential(agent, {
        schema,
        claims: { operatedBy: 'Example Labs', purpose: 'Literature search' },
    });
    const credential = await operatorsWallet.issueCredential(bound);
    log('Accepted:', await agentsWallet.acceptCredential(credential));

    // A service that wants to know who stands behind an agent asks for a
    // credential of that schema from that operator.
    const servicesWallet = await newKeymaster();
    await servicesWallet.createId('Example service');
    const challenge = await servicesWallet.createChallenge({
        credentials: [{ schema, issuers: [operator] }],
    });

    // The agent answers with its own key.
    const response = await agentsWallet.createResponse(challenge);
    const verified = await servicesWallet.verifyResponse(response);
    log('Match:', verified.match, 'responder is the agent:', verified.responder === agent);
    if (verified.match) {
        const [presented] = verified.vps as { issuer: string, credentialSubject: Record<string, unknown> }[];
        log('Operated by:', presented.credentialSubject.operatedBy, 'issued by the operator:', presented.issuer === operator);
    }

    // When the operator stops running the agent, it revokes the credential,
    // and the agent can no longer prove it.
    await operatorsWallet.revokeCredential(credential);
    const after = await servicesWallet.verifyResponse(await agentsWallet.createResponse(challenge));
    log('After revoking, match:', after.match);
}
```

*`agents/agent-identity.ts`*

Output:

```text
Accepted: true
Match: true responder is the agent: true
Operated by: Example Labs issued by the operator: true
After revoking, match: false
```

In Python:

```py
from book import Book, run


# An organization runs an AI agent. The agent has an identity of its own, in
# its own wallet, and a credential from the organization says who operates
# it. A service asks the agent to prove that before it deals with it.
async def agent_identity(book: Book) -> None:
    operators_wallet, log = book.keymaster, book.log
    operator = await operators_wallet.create_id("Example Labs")

    # The agent's wallet is the one the agent uses, on the machine it runs on.
    # It holds the agent's keys and no one else's.
    agents_wallet = await book.new_keymaster()
    agent = await agents_wallet.create_id("Research agent")

    # The operator states, in a credential to the agent's DID, that it
    # operates the agent and what for.
    schema = await operators_wallet.create_schema({
        "$schema": "http://json-schema.org/draft-07/schema#",
        "type": "object",
        "properties": {"operatedBy": {"type": "string"}, "purpose": {"type": "string"}},
        "required": ["operatedBy", "purpose"],
    })
    bound = await operators_wallet.bind_credential(agent, {
        "schema": schema,
        "claims": {"operatedBy": "Example Labs", "purpose": "Literature search"},
    })
    credential = await operators_wallet.issue_credential(bound)
    log("Accepted:", await agents_wallet.accept_credential(credential))

    # A service that wants to know who stands behind an agent asks for a
    # credential of that schema from that operator.
    services_wallet = await book.new_keymaster()
    await services_wallet.create_id("Example service")
    challenge = await services_wallet.create_challenge({
        "credentials": [{"schema": schema, "issuers": [operator]}],
    })

    # The agent answers with its own key.
    response = await agents_wallet.create_response(challenge)
    verified = await services_wallet.verify_response(response)
    log("Match:", verified["match"], "responder is the agent:", verified.get("responder") == agent)
    if verified["match"]:
        presented = verified["vps"][0]
        log("Operated by:", presented["credentialSubject"]["operatedBy"],
            "issued by the operator:", presented["issuer"] == operator)

    # When the operator stops running the agent, it revokes the credential,
    # and the agent can no longer prove it.
    await operators_wallet.revoke_credential(credential)
    after = await services_wallet.verify_response(await agents_wallet.create_response(challenge))
    log("After revoking, match:", after["match"])


run(agent_identity)
```

*`agents/agent-identity.py`*

Output:

```text
Accepted: true
Match: true responder is the agent: true
Operated by: Example Labs issued by the operator: true
After revoking, match: false
```

An agent can also have a name, as a user does: an address `name@domain` from a node's Herald (chapter 5), which others look up to find its DID. A name is the domain's statement about the agent; the credential is the operator's.

## The MCP server

`@didcid/mcp-server` connects an agent to Archon through the Model Context Protocol. It runs as a stdio server on the agent's machine, with the agent's wallet file and a node's Drawbridge, so it needs no Keymaster service. An agent host starts it from its configuration:

```json
{
  "mcpServers": {
    "archon": {
      "command": "npx",
      "args": ["-y", "@didcid/mcp-server@0.7.0"],
      "env": {
        "ARCHON_NODE_URL": "https://archon.technology",
        "ARCHON_WALLET_PATH": "/home/agent/.archon/wallet.json",
        "ARCHON_PASSPHRASE": "the agent wallet passphrase"
      }
    }
  }
}
```

The configuration names a version of the package. Without one, `npx` fetches and runs whatever was published last, in a process that is given the wallet and its passphrase; with one, the agent runs the version its operator chose, and an upgrade is a change someone makes on purpose.

It reads these settings:

| Variable | What it sets |
|---|---|
| `ARCHON_NODE_URL` | The node, by its Drawbridge address. Defaults to `https://archon.technology`. |
| `ARCHON_WALLET_PATH` | The wallet file. Defaults to `./wallet.json` when there is one, and otherwise `~/.archon/wallet.json`, the CLI's wallet. |
| `ARCHON_WALLET_TYPE` | `json` (the default) or `sqlite`. |
| `ARCHON_PASSPHRASE` | The wallet's passphrase. Without it, only the tools that report on the node work, `archon_get_version` and `archon_get_status`. |
| `ARCHON_DEFAULT_REGISTRY` | The registry new DIDs are created on. |
| `ARCHON_MCP_READ_ONLY` | `true` leaves out every tool that changes something, signs as the user, or returns key material such as the recovery phrase or the wallet. |

Each Keymaster CLI command is a tool, named `archon_` followed by the command with its hyphens changed to underscores: `archon_create_id`, `archon_resolve_did`, `archon_memeplex_publish`. A tool returns its result as JSON in a text block, and as `structuredContent` too when the result is an object. The server also serves assets as resources, by their DIDs.

Some tools take an argument that must be `true`, and refuse to run without it:

- **`confirm`** on changes that cannot be undone, such as replacing, importing or restoring the wallet, changing its passphrase, removing an identity, rotating keys, revoking a DID, a credential or a grant, changing a DID's registry, withdrawing a Memeplex object, and removing members, items, messages and payment wallets.
- **`reveal`** on tools that return a secret: the recovery phrase, the wallet or its backup, and decrypted data, and on publishing a credential's claims or a poll's ballots.
- **`confirmPayment`** on tools that spend: paying an invoice, zapping, paying an invoice from ecash, sending ecash, paying a payment request, and buying ecash with the identity's Lightning wallet.

These arguments are sent by the model. They keep a model from doing such a thing in passing, but a model that decides to do it sends them too. The user's check is the agent host's approval of each tool call: leave these tools to be approved one call at a time.

```ts
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Book } from '../../../../lib/book.js';

// An agent's MCP client starts Archon's MCP server, as an agent host does from
// its configuration, creates the agent's identity with it, and starts it
// again read-only.
export default async function mcp({ stack, log }: Book) {
    // The agent's own wallet, a file on the machine the agent runs on.
    const directory = await mkdtemp(path.join(os.tmpdir(), 'agent-'));

    // Each server is a child process, spawned as soon as connecting starts,
    // so its transport is kept for cleanup before anything can fail.
    const transports: StdioClientTransport[] = [];
    const start = async (readOnly: boolean) => {
        const client = new Client({ name: 'example-agent', version: '1.0.0' });
        const transport = new StdioClientTransport({
            command: 'npx',
            args: ['--no', 'archon-mcp-server'],
            env: {
                ARCHON_NODE_URL: stack!.drawbridge,
                ARCHON_WALLET_PATH: path.join(directory, 'wallet.json'),
                ARCHON_PASSPHRASE: 'the agent wallet passphrase',
                ARCHON_DEFAULT_REGISTRY: 'local',
                ARCHON_MCP_READ_ONLY: readOnly ? 'true' : 'false',
            },
        });
        transports.push(transport);
        await client.connect(transport);
        return client;
    };

    // A tool's result is JSON in a text block; a refusal sets isError.
    const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
        const result = await client.callTool({ name, arguments: args });
        const [{ text }] = result.content as { type: 'text', text: string }[];
        return result.isError ? `refused: ${text}` : JSON.parse(text);
    };
    const offers = async (client: Client, names: string[]) => {
        const { tools } = await client.listTools();
        return Object.fromEntries(names.map(name => [name, tools.some(tool => tool.name === name)]));
    };

    try {
        const agent = await start(false);
        const shown = ['archon_create_id', 'archon_resolve_id', 'archon_remove_id', 'archon_show_mnemonic'];
        log('Offers:', await offers(agent, shown));

        const did = await call(agent, 'archon_create_id', { name: 'Research agent' });
        log('Created:', did);
        log('Identities:', await call(agent, 'archon_list_ids'));

        // Removing an identity cannot be undone, so the tool requires
        // confirm: true, which the model has to send on purpose.
        log('Removing without confirm:', await call(agent, 'archon_remove_id', { name: 'Research agent' }));
        await agent.close();

        // Read-only, the server offers no tool that changes anything, and none
        // that reveals the wallet's recovery phrase or decrypts data.
        const reader = await start(true);
        log('Read-only offers:', await offers(reader, shown));
        const document = await call(reader, 'archon_resolve_id');
        log('Resolved its own DID:', document.didDocument.id === did);
    }
    finally {
        await Promise.allSettled(transports.map(transport => transport.close()));
        await rm(directory, { recursive: true, force: true });
    }
}
```

*`agents/mcp.ts`*

Output:

```text
Offers: {
  "archon_create_id": true,
  "archon_resolve_id": true,
  "archon_remove_id": true,
  "archon_show_mnemonic": true
}
Created: did:cid:…1
Identities: [
  "Research agent"
]
Removing without confirm: refused: MCP error -32602: Input validation error: Invalid arguments for tool archon_remove_id: Invalid input: expected true at confirm
Read-only offers: {
  "archon_create_id": false,
  "archon_resolve_id": true,
  "archon_remove_id": false,
  "archon_show_mnemonic": false
}
Resolved its own DID: true
```

The example starts the server with `npx --no`, which runs the copy installed with the book's code rather than fetching one. Read-only mode removes every tool that changes something, signs as the user, or returns key material, such as the recovery phrase or the wallet. It keeps the tools that read what the wallet's identities can read, including mail, vault items, credentials and decrypted messages, since reading is what such an agent is usually for. `archon_add_lightning` does not return the new Lightning wallet's admin key, which can spend from it; outside read-only mode, `archon_show_wallet` still returns the whole wallet, that key included. Whatever a tool returns goes into the model's context, which the host may keep, so an agent that never needs a tool should be denied it in the host's settings. The operator backs up the agent's recovery phrase with the CLI (`show-mnemonic`), not through the agent.

## What an agent should not do

- **Hold a user's keys.** Not the user's wallet file, passphrase or recovery phrase, and not a copy of the wallet in the agent's context. The user grants what the agent needs instead.
- **Pay without a limit the user set.** The MCP server sets no budget: only `archon_cashu_pay_request` takes a `max`, and a zap pays for the amount asked, which the node's Lightning mediator checks against the invoice the recipient's endpoint returns (chapter 9), but sets no limit on that amount. Keep in the agent's Lightning and Cashu wallets only what the user is willing to let it spend, and have the host ask before each payment.
- **Share a Keymaster service's current identity.** A Keymaster service has one current identity for everyone who uses it, and changing it and putting it back is not one step. An agent uses a wallet of its own, as the MCP server does, or names its identity in each call where the command takes one.

## Loading this book

The book is built for agents too. `docs/books/building-apps/llms.txt` lists each chapter with one line on what it covers and its address, following the llms.txt convention, so an agent can load only the chapter it needs. `docs/books/building-apps/building-apps.md` is the whole book in one file. Both are on the docs site, and both state the version of Archon the examples were checked against.


# 12. Running it in production

**At the end of this chapter** you can decide between a public node and your own, put a node's Drawbridge in front of the internet with the right limits, choose the services a node runs, and keep it backed up, watched and up to date.

**It needs** chapter 2. Running a node needs a Linux host with Docker Compose and a checkout of the repository.

**Examples:** none. The chapter shows configuration and commands; `tests/books/production.test.ts` checks every setting, profile and file it names against `sample.env` and `docker/compose`.

The [deployment guide](../../deployment.md) is the full reference for running a node. This chapter covers what an app's developer needs to decide.

## A public node or your own

A public node, such as `https://archon.technology`, costs an app nothing to run. Its operator decides what it costs to use: how many requests it answers from one address, how large a file it stores (`ARCHON_GATEKEEPER_UPLOAD_LIMIT` and `ARCHON_GATEKEEPER_DOWNLOAD_LIMIT`, 10 MB in `sample.env`), and whether it charges for its API with L402 (chapter 9). It runs the services its operator chose, and an app can ask which ones at `/api/v1/capabilities`.

Your own node gives an app the services and limits it chooses, a Keymaster service of its own, and no dependence on another operator. In return it needs upkeep:

- **The host:** disk for IPFS and the database, and for a node of each chain it anchors on; the node's data is all under `./data/`.
- **Backups** of the keys and the data that exist nowhere else (below).
- **Funds** for anchoring: each chain mediator pays fees from its own wallet, and stops anchoring when that wallet runs low.
- **Monitoring and upgrades** (below).

The node's users are not tied to it. A user's identity lives in their wallet, and a DID on a shared registry (`hyperswarm` or a chain) resolves on every node that follows that registry, so an app can move to another node without its users doing anything. A DID created on `local` is the exception: `local` is not gossiped or anchored, so it exists only in that node's database.

## Drawbridge, the public front door

Drawbridge (`drawbridge` profile, port 4222, `ARCHON_DRAWBRIDGE_PORT`) is a node's public gateway: the HTTP service that clients and other nodes are meant to reach, with its rate limits and any L402 prices. A node also exposes peer-to-peer ports, such as IPFS's and Lightning's, and the Gatekeeper's and the explorer's HTTP ports when the operator leaves them open (below). It forwards the Gatekeeper's API under `/api/v1`, and each optional service under a path of its own: the DIDComm relay at `/didcomm`, Herald at `/names` and `/.well-known`, the Memeplex indexer at `/memeplex`, Memepool at `/memepool`, the explorer at `/explorer`, the Cashu mint at `/cashu`, Lightning at `/api/v1/lightning`, and standard DID resolution at `/1.0/identifiers`. Drawbridge offers a service when it has an address for it: Compose fills in each address (`ARCHON_DIDCOMM_URL`, `ARCHON_EXPLORER_URL` and the rest) from the profiles listed in `COMPOSE_PROFILES`, and an operator can set one to a service running elsewhere instead. A service with no address answers `501`, and `/api/v1/capabilities` reports it as `false`.

The Keymaster service does not go behind Drawbridge. Apart from `/ready`, `/version` and `/login`, its routes act on the wallet and need the admin key, and Compose publishes its port on the host's loopback only (`ARCHON_KEYMASTER_HOST_BIND=127.0.0.1`). The same goes for the admin interfaces: Grafana (`ARCHON_GRAFANA_BIND`), LNbits, RTL and node-runner listen on loopback by default. Docker publishes ports ahead of the host's firewall, so keep them there and reach them over SSH or a VPN.

Put a reverse proxy with TLS (nginx, Caddy) in front of Drawbridge; `docs/nginx-proxy.conf.example` is a starting point. The proxy must replace `X-Forwarded-For` with the visitor's address, and Drawbridge must be told to believe it from that proxy alone: set `ARCHON_DRAWBRIDGE_TRUST_PROXY` to the address Drawbridge sees the proxy connect from (for a proxy on the same host, the gateway of the node's Docker network), never to `true` or a hop count. Otherwise every visitor appears to Drawbridge as the proxy, and all of them share one rate limit. Leave `ARCHON_BIND_ADDRESS` at `0.0.0.0`: it is the address each service listens on inside its container, where the other services reach it over the Docker network, so `127.0.0.1` there cuts them off from each other. What reaches the host is set per published port. The services with a `*_HOST_BIND` setting (`ARCHON_KEYMASTER_HOST_BIND`, `ARCHON_DIDCOMM_HOST_BIND`, `ARCHON_MEMEPLEX_INDEXER_HOST_BIND`, `ARCHON_MEMEPOOL_HOST_BIND`, `ARCHON_LIGHTNING_MEDIATOR_HOST_BIND`, `ARCHON_NODE_RUNNER_HOST_BIND`) default to loopback. Drawbridge (4222), the Gatekeeper (4224) and the explorer (4000) are published on every interface, and so are the web clients of the `drawbridge` and `herald` profiles: Drawbridge's client (4223) and Herald's (4231). Once a proxy on the same host is in front of Drawbridge, set `ARCHON_DRAWBRIDGE_HOST_BIND=127.0.0.1`, so that visitors cannot reach 4222 directly and go around the proxy's TLS. The Gatekeeper's API is public by design, and leaving its port open is a choice: a request there goes around Drawbridge, and so around its rate limits and any L402 prices. A node that wants every request to go through Drawbridge closes 4224 (and 4000, if the explorer is only to be reached at `/explorer`) at a firewall. Docker's rules come before the host firewall's, so do it in the `DOCKER-USER` chain or at a firewall in front of the host.

### Rate limits

Drawbridge limits each public surface per client address and in total, over a 60-second window (`ARCHON_DRAWBRIDGE_PUBLIC_RATE_LIMIT_WINDOW`). The defaults, per address:

| Routes | Per address | Setting |
| --- | --- | --- |
| `/.well-known/*`, name reads, `/1.0/identifiers`, `/invoice/:did` | 120 | `ARCHON_DRAWBRIDGE_PUBLIC_READ_PER_SOURCE` |
| Name claims and other Herald writes | 10 | `ARCHON_DRAWBRIDGE_NAME_WRITE_PER_SOURCE` |
| `/memeplex` | 1,200 | `ARCHON_DRAWBRIDGE_MEMEPLEX_READ_PER_SOURCE` |
| Memepool's pages | 300 | `ARCHON_DRAWBRIDGE_MEMEPOOL_PAGE_PER_SOURCE` |
| Lightning without the admin key | 120 | `ARCHON_DRAWBRIDGE_LIGHTNING_PER_SOURCE` |
| `/explorer` | 600 | `ARCHON_DRAWBRIDGE_EXPLORER_READ_PER_SOURCE` |

Each has a `_GLOBAL` setting beside it for the total, and the [Drawbridge reference](../../services/drawbridge/README.md#211-rate-limiting-on-the-public-routes) lists the rest. A request over a limit gets `429` with `Retry-After`.

The Gatekeeper's API under `/api/v1` has no limit of its own while L402 is off. With L402 on, a request with a macaroon is limited per macaroon, and a challenge or a Cashu payment per address, to `ARCHON_DRAWBRIDGE_RATE_LIMIT_MAX` requests (100) in `ARCHON_DRAWBRIDGE_RATE_LIMIT_WINDOW` seconds (60). A node open to the public with L402 off relies on its reverse proxy to limit that API.

### The client's address behind a proxy

Behind a reverse proxy, every request reaches Drawbridge from the proxy's address, so every client shares one budget. Set `ARCHON_DRAWBRIDGE_TRUST_PROXY` to the address or subnet the proxy connects from, and Drawbridge takes the client's address from `X-Forwarded-For`, walking back only through the hops it trusts:

```env
ARCHON_DRAWBRIDGE_TRUST_PROXY=172.18.0.1
```

It takes addresses and subnets only. A value such as `true`, which would let any client choose its address by sending the header, stops Drawbridge at startup. The proxy must set the header from the connection it received, as nginx's `proxy_add_x_forwarded_for` does. Requests that arrive through the bundled Tor hidden service carry no client address, so only the global limits apply to them.

### L402

`ARCHON_DRAWBRIDGE_L402_ENABLED=true` makes the node charge for its API (chapter 9 shows a client paying). It needs the `lightning` profile for invoices, and `ARCHON_DRAWBRIDGE_MACAROON_SECRET`, at least 32 characters, to sign the macaroons it issues. Under the bundled Compose, each charged request costs `ARCHON_DRAWBRIDGE_DEFAULT_PRICE_SATS` (10), and a macaroon is good for `ARCHON_DRAWBRIDGE_INVOICE_EXPIRY` seconds (3600).

`ARCHON_DRAWBRIDGE_SUBSCRIPTIONS_ENABLED` is a development stub: it lets any request with an `X-Subscription-DID` header through without paying, and must stay off on a public node.

## Choosing services: Compose profiles

The repository's `docker-compose.yml` starts the core services (IPFS, Redis, the Gatekeeper and the Keymaster service) and every optional service whose profile is listed in `COMPOSE_PROFILES` in `.env`. Drawbridge reads the same list to decide which services it offers.

| Profile | Starts | An app needs it for |
| --- | --- | --- |
| `hyperswarm` | the Hyperswarm mediator | sharing DIDs on `hyperswarm` with other nodes |
| `drawbridge` | Drawbridge | any public access |
| `tor` | a Tor hidden service for Drawbridge | an onion address |
| `herald` | Herald | names and OpenID Connect sign-in (chapter 5) |
| `didcomm` | the DIDComm relay | DIDComm messages (chapter 8) |
| `lightning` | CLN, LNbits and the Lightning mediator | Lightning wallets, zaps and L402 (chapter 9) |
| `cashu` | a Cashu mint, for testing unless set up as below | Cashu (chapter 9) |
| `btc-mainnet`, `zcash-mainnet`, `eth-mainnet`, `sol-mainnet` | a chain's mediator and wallet | anchoring on that chain; Memeplex grants and objects are valid only on these mainnets (chapter 10) |
| `memeplex` | the Memeplex indexer | reading publications back (chapter 10) |
| `memepool` | Memepool | a Memepool site |
| `explorer` | the explorer | a public view of the node's DIDs and events |
| `observability` | Prometheus and Grafana | monitoring |

The `cashu` profile's mint uses the `fakewallet` backend by default, which issues ecash without any payment: it is for testing, its ecash is worth nothing, and Drawbridge does not accept it for priced routes. A mint for real money needs `ARCHON_CASHU_MINT_BACKEND=cln` and `ARCHON_CLN_RPC_SHARE=true` (and the `lightning` profile) set before the mint first starts, because the mint reads its backend only then. A test mint cannot be converted to a real one, because its ecash was issued without payment and would become redeemable for the node's sats: a real mint is a new mint, started with an empty `data/cashu-mint/`, as the [deployment guide](../../deployment.md#cashu-mint-optional-experimental) describes.

A chain's profile needs more than the profile: the Bitcoin profiles connect to a Bitcoin node of your own (`ARCHON_BTC_HOST`), and each chain's wallet needs funds. `sample.env` lists every profile, with the settings each needs.

A node for an app that only creates identities and signs users in needs little more than `hyperswarm,drawbridge,herald`. Herald refuses to start without a session secret, a long random string such as `openssl rand -hex 32` prints. Without the `tor` profile, set Herald's Tor proxy empty, so that it does not try to reach a Tor service that is not there:

```env
COMPOSE_PROFILES=hyperswarm,drawbridge,herald
ARCHON_HERALD_SESSION_SECRET=a long random string
ARCHON_HERALD_TOR_PROXY=
```

To try a node first, the minimal stack (`docker/compose/minimal.yml`, with `minimal-sample.env`) runs the core services with the Hyperswarm mediator and a CLI container. The deployment guide's [Trying It Out](../../deployment.md#trying-it-out-the-minimal-stack) starts it.

node-runner (`./setup-node`) is a web app for running the full stack: it edits `.env`, shows what each change starts, recreates or stops before it runs, and installs updates. It holds the Docker socket, so it listens on loopback only.

## Services that sign as the node

The Keymaster service has one wallet, which holds the node's identity (`ARCHON_NODE_ID`) among others, and that wallet has one current identity, which every caller of the service shares and any caller can change. A service that signs as an identity of its own, and an app that runs one, should not change the shared current identity, because another caller can change it back in between. Memepool keeps its key in a wallet of its own (`data/memepool/wallet.json`) for this reason.

Herald uses the node's Keymaster service by default (`ARCHON_HERALD_KEYMASTER_URL`): its identity, `ARCHON_HERALD_NAME`, is one of the identities in the node's wallet, and Herald names it in every call it makes as that identity, for sign-in challenges, name credentials and the email bridge's dmail, and does not change the current identity while it runs. At startup, if its identity does not exist yet, it creates it, which makes it current, and then puts back the identity that was current before. Herald can have a wallet of its own instead: set the URL empty and give it a passphrase, and it keeps its wallet in `data/herald/wallet.json`:

```env
ARCHON_HERALD_KEYMASTER_URL=
ARCHON_HERALD_WALLET_PASSPHRASE=a long passphrase
```

Switching an existing Herald to a wallet of its own gives it a new identity, and the name credentials it issued before stay issued by the old one. Do not copy the node's wallet to Herald to keep the identity: that wallet holds every identity of the node and their keys. The note in `sample.env` about copying `wallet.json` into `data/herald/` is for a Herald that already ran with a wallet of its own.

## Backups

What a node cannot get back from anywhere else:

- **The node's wallet,** `data/wallet.json`, encrypted with `ARCHON_PASSPHRASE`. Its recovery phrase recovers its keys (`./archon show-mnemonic` shows it), and `./archon backup-wallet-did` stores the rest of the wallet on the node, encrypted to the phrase, as chapter 3 describes. `./archon` runs in the `cli` container, so it needs the `cli` profile in `COMPOSE_PROFILES`. Keep the phrase offline. The same goes for every service with a wallet of its own: Herald's in `data/herald/` and Memepool's in `data/memepool/`.
- **Lightning,** `data/cln-mainnet/`: channels and funds. Losing it loses the funds. Restoring an old copy can lose them too (below).
- **The Cashu mint,** `data/cashu-mint/`: without its seed and database the mint cannot honour the ecash it issued. Restoring an old copy can redeem ecash twice (below).
- **LNbits,** `data/lnbits/`: the balance of every Lightning wallet that `addLightning()` created on the node. The sats themselves are pooled in Core Lightning, so without this database nothing says whose they are, and the balances cannot be rebuilt.
- **Herald's database,** in `data/herald/` (`db.json` by default): registered names and registered sign-in apps. It is not rebuilt from the network.
- **IPFS,** `data/ipfs/`: content that only this node pinned, such as files its users stored through it.
- **`.env`**: the passphrases (`ARCHON_PASSPHRASE` and those of services with wallets of their own), without which the wallets cannot be opened, and the node's other settings.
- **The Tor hidden service keys,** `data/tor-drawbridge/`: without them the node gets a new onion address, and every DID document that names the old one points nowhere.
- **DIDs on `local`,** which only this node has.

The rest can be rebuilt. The Gatekeeper's database comes back from peers for `hyperswarm` and from the chains for anchored DIDs; [Recovery](../../recovery.md) describes the procedure, which needs a node identity the wallet has never used, because the Keymaster service waits until the node's identity resolves. Backing up the rest of `./data/` too is worthwhile, since restoring the Gatekeeper's data is faster than a resync.

Three of these must never be restored from an older copy over a node that has run since, as a shortcut or to undo an upgrade:

- **Lightning's database,** `data/cln-mainnet/bitcoin/lightningd.sqlite3`. Each channel payment revokes the channel's previous state. A node restored from an older database can broadcast a revoked state, and the peer can then claim the whole channel. Core Lightning's [backup guide](https://docs.corelightning.org/docs/backup) discourages snapshots of the database for this reason.
- **The mint's database,** `data/cashu-mint/cdk-mintd.sqlite`. It records which ecash has been spent. An older copy lacks the spends made since, so the mint would redeem that ecash again, paying out from the node's Lightning funds.
- **LNbits' database,** in `data/lnbits/`. An older copy brings back balances that have been spent since, and the node's pooled Lightning funds would then pay them again.

Copy any of them only while its service is stopped (`docker compose stop cln-mainnet-node`, `docker compose stop cashu-mint`, `docker compose stop lnbits`), because a copy taken while it writes can be corrupt; for the Lightning database, check the copy with `echo 'PRAGMA integrity_check;' | sqlite3 <copy>`, which prints `ok`. A copy is a record of that moment, safe to restore only to a node that has done nothing since. For Lightning, also keep `data/cln-mainnet/bitcoin/bitcoin/hsm_secret`, which holds the on-chain funds and does not change, and `data/cln-mainnet/bitcoin/bitcoin/emergency.recover`, which changes whenever a channel is opened. If the database is lost and only an older copy remains, do not start the node with that copy: start it with `hsm_secret` and `emergency.recover` alone and run `lightning-cli emergencyrecover`, which asks each peer to close its channel. The node's container refuses to start with an `hsm_secret` and no database, so that it never starts empty by accident; for a recovery, create an empty database file first, as the deployment guide shows. Core Lightning's [recovery guide](https://docs.corelightning.org/docs/recovery) calls this a last resort, since it depends on the peers. The [deployment guide](../../deployment.md) has the details.

## Monitoring

The `observability` profile runs Prometheus and Grafana. The node's services export Prometheus metrics, and Grafana starts with dashboards for the services, the Hyperswarm mediator and each chain mediator. It listens at `http://127.0.0.1:3000`; set `GRAFANA_ADMIN_USER` and `GRAFANA_ADMIN_PASSWORD` before starting it, since the sample values are `admin`.

Grafana also starts with one alert, **Mediator wallet cannot fund anchoring**, which fires when a chain mediator's wallet has been too low to anchor for five minutes. It shows in Grafana only until email is set up with `ARCHON_ALERT_EMAIL_TO`, `ARCHON_ALERT_SMTP_HOST` and `ARCHON_ALERT_SMTP_FROM` (and `ARCHON_ALERT_SMTP_USER` and `ARCHON_ALERT_SMTP_PASSWORD` where the mail server needs them).

The Gatekeeper, the Keymaster service and Drawbridge answer `/api/v1/ready`, which their Compose health checks ask. Drawbridge's `drawbridge_public_onion_reachable` metric reports whether its onion address can be reached, which readiness does not.

## Upgrades

The node's services share one version, which `GET /api/v1/version` on Drawbridge returns with the commit it was built from. Releases are tagged `v*` on GitHub, with release notes. node-runner's Updates page follows either the latest release or `main`, shows what an update brings, builds the images, and asks before it restarts a service that holds state. From the shell, an update is a checkout of the new tag followed by `docker compose up -d --build`.

The `@didcid/*` packages an app uses carry versions of their own, published with each release. Build an app with the packages of the release its node runs, and read the release notes before upgrading either: a node that an app does not run, such as a public node, upgrades when its operator decides.


# 13. Worked examples

**At the end of this chapter** you have ten complete apps to start from, and an existing app that signs its users in through Herald without code of its own: a community that admits members with a credential, an API that charges in ecash for each call, a site that publishes on Memeplex for its users, a notary that proves a document existed by a given time, a provenance record that passes from hand to hand with an item, a folder of encrypted files shared with chosen identities, a vote that only a club's members can take part in, a messenger with one-to-one and group chats, an exchange that sells some items only to buyers who prove they are adults, an AI agent that pays for an API within its owner's budget, and Grafana.

**Needs:** chapters 5 to 10. The paid API and the paying agent need a node with a Cashu mint, such as the test stack the book's examples run against (see [Reading the examples](README.md#reading-the-examples)).

**Examples:** `community.ts` in `examples/worked-examples/community/`, `site.ts` in `examples/worked-examples/publishing/`, `notary.ts` in `examples/worked-examples/notary/`, `provenance.ts` in `examples/worked-examples/provenance/`, `file-sharing.ts` in `examples/worked-examples/file-sharing/`, `vote.ts` in `examples/worked-examples/vote/`, `messaging.ts` in `examples/worked-examples/messaging/` and `exchange.ts` in `examples/worked-examples/exchange/`, run in-process; `paid-api.ts` in `examples/worked-examples/paid-api/` and `agent.ts` in `examples/worked-examples/agent/`, run against the test stack. `community.py`, `notary.py` and `vote.py` are the community, the notary and the vote in Python, run against a node; the other apps use the same calls under their Python names, which the earlier chapters' Python examples show, except the paid API and the agent, whose server is an Express app, and the publishing site, which uses the TypeScript Memeplex client library. Each file holds the app and, as its default export, a run of it that checks what it does. Grafana needs no file: it is configured with settings, which `tests/books/grafana.test.ts` checks against Herald and against the settings Grafana 10.4 has.

Each app runs on a wallet of its own, so its current identity is its own. It still names that identity wherever Keymaster lets it, as `controller` when it creates an asset (a challenge, a credential, a vault, a dmail) and `identity` or the identity's name when it acts on one (checking an answer, binding a credential, a vault's items, sending dmail, receiving ecash), so that nothing changes if the app later shares a Keymaster service with other callers (chapter 12). Some calls still take no identity and act as the current one, such as `removeVaultMember` and `rotateVaultKey`, which the community uses to expel a member; an app that uses them on a shared service is exposed to another caller changing the current identity, which is why each app here has a wallet of its own.

## A credential-gated community

The community issues each member a credential (chapter 6), keeps a public list of members in a group and shares a vault with them (chapter 7), and sends them announcements by dmail (chapter 8). Members sign in by answering a challenge that asks for the credential (chapter 5). Anyone can answer it; only a member's answer matches, so a visitor signs in and reads nothing.

Two things keep a visitor out, and the app needs both. Signing in gives the user a session token, and the app finds out who a request is from by that token, never from a DID the request names. The app reads the vault only for a signed-in user who is on the list at the moment of the read, and the vault's encryption refuses anyone the community did not add, so a visitor who reads the vault from the node directly gets nothing either.

Ending a membership revokes the credential, so it no longer matches at sign-in, and takes the member off the list, which ends the sessions they already had, since each read checks the list. The community first removes the member from the vault and rotates the vault's key, so the member has no key to what is shared afterwards (chapter 7), and then takes them off the list and revokes the credential. Admitting, sharing and expelling take turns, because each reads the vault and writes a new version of it, and one must not write over another's.

Each challenge comes with a secret, and signing in needs the secret as well as the answer. A response is an asset on the node, so anyone who reads the node can find its DID and submit it before the user does; the secret, which only whoever asked for the challenge holds, is what binds the answer to them. A web app keeps it in the browser as an `HttpOnly` cookie, as chapter 5's web login does, and the other apps below do the same.

Each step of admitting or expelling a member checks that the node accepted it, since Keymaster reports a change it could not make by returning false, and throws if not. A failed expulsion is unfinished: the community shares nothing until `expel` is called again and succeeds, because the member may still hold the vault's key, and it forgets the credential only at the end, so that the retry can still revoke it. A failed admission is finished by calling `admit` again, which keeps the credential already issued. Announcements read the member list in the same queue as expulsions, so they are not sent to someone being expelled.

```ts
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type Keymaster from '@didcid/keymaster';
import type { Book } from '../../../../../lib/book.js';

// A community that admits members with a credential it issues. Members sign
// in with the credential, read the vault the community shares with them, and
// receive its announcements by dmail. Anyone else can sign in too, and reads
// nothing.
//
// The community runs on a wallet of its own, and names its identity in every
// challenge it creates and checks, so nothing depends on which identity the
// wallet has selected.
export class Community {
    private constructor(
        private readonly keymaster: Keymaster,
        private readonly name: string,
        readonly did: string,
        private readonly schema: string,
        private readonly members: string,
        readonly vaultDid: string,
    ) {}

    static async create(keymaster: Keymaster, name: string): Promise<Community> {
        const did = await keymaster.createId(name);
        // The kind of credential the community issues.
        const schema = await keymaster.createSchema({
            $schema: 'http://json-schema.org/draft-07/schema#',
            type: 'object',
            properties: { member: { type: 'string' } },
            required: ['member'],
        }, { controller: name });
        // A public list of members, and a vault only they and the community read.
        const members = await keymaster.createGroup(`${name} members`, { controller: name });
        const vault = await keymaster.createVault({ controller: name });
        return new Community(keymaster, name, did, schema, members, vault);
    }

    // Challenges not answered yet, each with when it expires and the secret
    // given to whoever asked for it; the expired ones are dropped whenever a
    // challenge is added.
    private readonly asked = new Map<string, { expires: number, secret: string }>();

    // Who each session token belongs to, until it expires. A request carries
    // only the token; the community looks up who it is.
    private readonly sessions = new Map<string, { did: string, expires: number }>();

    // The credential issued to each member, which ending the membership revokes.
    private readonly credentials = new Map<string, string>();

    // Admitting, sharing and expelling take turns: each reads the vault and
    // writes a new version of it, and one must not write over another's.
    private turn: Promise<unknown> = Promise.resolve();
    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const next = this.turn.then(work);
        this.turn = next.catch(() => undefined);
        return next;
    }

    // Members whose expulsion is unfinished. Until it succeeds, a removed
    // member may still read what is shared, so sharing waits for it.
    private readonly leaving = new Set<string>();

    // Admits a user: issues them a membership credential, which their wallet
    // accepts, adds them to the list and lets them read the vault. Each step
    // checks that the node accepted it. After a failure, calling admit again
    // continues from where it stopped, with the same credential.
    admit(user: string): Promise<string> {
        return this.inTurn(async () => {
            if (this.leaving.has(user)) {
                throw new Error('an expulsion is unfinished: call expel again first');
            }
            // One credential per member, so revoking it ends the membership.
            let credential = this.credentials.get(user);
            if (!credential) {
                credential = await this.keymaster.issueCredential(
                    await this.keymaster.bindCredential(user, { schema: this.schema, claims: { member: this.name }, identity: this.name }),
                    { controller: this.name },
                );
                this.credentials.set(user, credential);
            }
            if (!await this.keymaster.addGroupMember(this.members, user)) {
                throw new Error('could not add them to the list');
            }
            if (!await this.keymaster.addVaultMember(this.vaultDid, user, this.name)) {
                throw new Error('could not add them to the vault');
            }
            return credential;
        });
    }

    // A challenge that asks for the community's membership credential. A
    // wallet answers it with or without one.
    // It comes with a secret for whoever asked for it, which a web app keeps
    // in the browser as a cookie: the response is an asset on the node, so
    // anyone can read its DID, and only the secret shows that the one signing
    // in is the one who asked.
    async challenge(): Promise<{ challenge: string, secret: string }> {
        const expires = Date.now() + 60 * 60 * 1000;
        const challenge = await this.keymaster.createChallenge(
            { credentials: [{ schema: this.schema, issuers: [this.did] }] },
            { controller: this.name, validUntil: new Date(expires).toISOString() },
        );
        for (const [pending, { expires: until }] of this.asked) {
            if (until <= Date.now()) this.asked.delete(pending);
        }
        const secret = randomBytes(32).toString('base64url');
        this.asked.set(challenge, { expires, secret });
        return { challenge, secret };
    }

    // Signs in whoever answered a challenge of the community's, once, if the
    // request carries the secret given with it, and returns a session token
    // for them. A member is someone who presented the credential and is still
    // on the list; reads check the list again.
    async signIn(response: string, secret: string): Promise<{ token: string, did: string, member: boolean }> {
        const verified = await this.keymaster.verifyResponse(response, { identity: this.name, retries: 10 });
        const pending = this.asked.get(verified.challenge);
        if (!verified.responder || !pending || pending.expires <= Date.now() || !sameSecret(pending.secret, secret) || !this.asked.delete(verified.challenge)) {
            throw new Error('not an answer to a challenge of this community');
        }
        const member = verified.match && await this.keymaster.testGroup(this.members, verified.responder);
        const now = Date.now();
        for (const [token, session] of this.sessions) {
            if (session.expires <= now) this.sessions.delete(token);
        }
        const token = randomBytes(32).toString('base64url');
        this.sessions.set(token, { did: verified.responder, expires: now + 24 * 60 * 60 * 1000 });
        return { token, did: verified.responder, member };
    }

    async share(name: string, text: string): Promise<void> {
        await this.inTurn(async () => {
            if (this.leaving.size > 0) {
                throw new Error('an expulsion is unfinished: call expel again first');
            }
            if (!await this.keymaster.addVaultItem(this.vaultDid, name, Buffer.from(text), this.name)) {
                throw new Error('could not share it');
            }
        });
    }

    // What a signed-in user may read. The community checks the list at each
    // read, so ending a membership also ends the sessions already signed in;
    // the vault's encryption is what keeps everyone else out of the content.
    async read(token: string, name: string): Promise<string> {
        const session = this.sessions.get(token);
        if (!session || session.expires <= Date.now() || !await this.keymaster.testGroup(this.members, session.did)) {
            throw new Error('members only');
        }
        const item = await this.keymaster.getVaultItem(this.vaultDid, name, undefined, this.name);
        return item ? item.toString() : 'no such item';
    }

    // Sends a dmail to every member on the list. It reads the list in turn,
    // so it does not send to someone being expelled.
    async announce(subject: string, body: string): Promise<void> {
        await this.inTurn(async () => {
            const { members } = (await this.keymaster.getGroup(this.members))!;
            const to = members.filter(member => !this.leaving.has(member));
            await this.keymaster.sendDmail(await this.keymaster.createDmail({ to, subject, body }, { controller: this.name }), { identity: this.name });
        });
    }

    // Ends a membership. The community removes the member from the vault and
    // gives the vault a new key, which the member does not get, so they
    // cannot read what is shared afterwards. Then it takes them off the list
    // and revokes their credential. Each step checks that the node accepted
    // it; after a failure the expulsion is unfinished, sharing refuses, and
    // calling expel again repeats the steps, which are safe to repeat. The
    // credential is forgotten last, so a retry can still revoke it.
    expel(user: string): Promise<void> {
        return this.inTurn(async () => {
            const credential = this.credentials.get(user);
            if (!credential) {
                throw new Error('not a member');
            }
            this.leaving.add(user);
            if (!await this.keymaster.removeVaultMember(this.vaultDid, user)) {
                throw new Error('could not remove them from the vault');
            }
            if (!await this.keymaster.rotateVaultKey(this.vaultDid)) {
                throw new Error('could not rotate the vault key');
            }
            if (!await this.keymaster.removeGroupMember(this.members, user)) {
                throw new Error('could not take them off the list');
            }
            if (!await this.keymaster.revokeCredential(credential)) {
                throw new Error('could not revoke the credential');
            }
            this.credentials.delete(user);
            this.leaving.delete(user);
        });
    }
}

// Compares two secrets in a time that does not depend on where they differ.
function sameSecret(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

export default async function community({ keymaster, newKeymaster, log }: Book) {
    const club = await Community.create(keymaster, 'Garden Club');
    await club.share('schedule.txt', 'Seed swap on Saturday at ten.');

    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');

    // Alice joins: the community issues her credential and her wallet accepts it.
    const credential = await club.admit(alice);
    log('Alice accepts her credential:', await alicesWallet.acceptCredential(credential));

    // Each signs in by answering a challenge from their own wallet.
    const signIn = async (wallet: Keymaster) => {
        const { challenge, secret } = await club.challenge();
        return club.signIn(await wallet.createResponse(challenge), secret);
    };
    const aliceIn = await signIn(alicesWallet);
    const bobIn = await signIn(bobsWallet);
    log('Alice signs in:', aliceIn.did === alice, 'member:', aliceIn.member);
    log('Bob signs in:', bobIn.did === bob, 'member:', bobIn.member);

    const read = (user: { token: string }, name = 'schedule.txt') => club.read(user.token, name).catch((error: Error) => `refused (${error.message})`);
    log('Alice reads:', await read(aliceIn));
    log('Bob reads:', await read(bobIn));

    // Bob cannot get round the app by reading the vault from the node either.
    const direct = await bobsWallet.getVaultItem(club.vaultDid, 'schedule.txt').then(() => 'read it', (error: Error) => `refused (${error.message})`);
    log('Bob reads the vault directly:', direct);

    // An answer is used once, and only with the secret given to whoever asked
    // for the challenge. Its DID is public on the node, so a stranger who
    // finds it can submit it, but not the secret.
    const { challenge, secret } = await club.challenge();
    const response = await alicesWallet.createResponse(challenge);
    log('A stranger submits her answer:', await club.signIn(response, 'guessed').then(() => 'signed in', (error: Error) => error.message));
    await club.signIn(response, secret);
    log('The same answer again:', await club.signIn(response, secret).then(() => 'signed in', (error: Error) => error.message));

    // Announcements go to the members by dmail.
    await club.announce('Seed swap', 'Bring your spare seeds on Saturday.');
    for (const [name, wallet] of [['Alice', alicesWallet], ['Bob', bobsWallet]] as const) {
        await wallet.refreshNotices();
        const subjects = Object.values(await wallet.listDmail()).map(item => item.message.subject);
        log(`${name} received:`, subjects);
    }

    // When Alice leaves, her credential is revoked, so it no longer signs her
    // in as a member, and the session she already had reads nothing either.
    await club.expel(alice);
    const after = await signIn(alicesWallet);
    log('Alice after leaving, member:', after.member);
    log('Alice reads in her old session:', await read(aliceIn));

    // What the community shares now is encrypted to the vault's new key,
    // which her wallet does not have.
    await club.share('minutes.txt', 'Next swap in March.');
    const leaked = await alicesWallet.getVaultItem(club.vaultDid, 'minutes.txt').then(() => 'read it', (error: Error) => `refused (${error.message})`);
    log('Alice reads the vault directly:', leaked);
}
```

*`worked-examples/community/community.ts`*

Output:

```text
Alice accepts her credential: true
Alice signs in: true member: true
Bob signs in: true member: false
Alice reads: Seed swap on Saturday at ten.
Bob reads: refused (members only)
Bob reads the vault directly: refused (Keymaster: No access to vault)
A stranger submits her answer: not an answer to a challenge of this community
The same answer again: not an answer to a challenge of this community
Alice received: [
  "Seed swap"
]
Bob received: []
Alice after leaving, member: false
Alice reads in her old session: refused (members only)
Alice reads the vault directly: refused (Keymaster: No access to vault)
```

In Python:

```py
import asyncio
import secrets
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Awaitable, Callable, TypeVar

from keymaster import Keymaster

from book import Book, run

T = TypeVar("T")


# A community that admits members with a credential it issues. Members sign
# in with the credential, read the vault the community shares with them, and
# receive its announcements by dmail. Anyone else can sign in too, and reads
# nothing.
#
# The community runs on a wallet of its own, and names its identity in every
# challenge it creates and checks, so nothing depends on which identity the
# wallet has selected.
class Community:
    def __init__(self, keymaster: Keymaster, name: str, did: str, schema: str, members: str, vault_did: str) -> None:
        self.keymaster = keymaster
        self.name = name
        self.did = did
        self.schema = schema
        self.members = members
        self.vault_did = vault_did
        # Challenges not answered yet, each with when it expires and the
        # secret given to whoever asked for it; the expired ones are dropped
        # whenever a challenge is added.
        self.asked: dict[str, dict[str, Any]] = {}
        # Who each session token belongs to, until it expires. A request
        # carries only the token; the community looks up who it is.
        self.sessions: dict[str, dict[str, Any]] = {}
        # The credential issued to each member, which ending the membership
        # revokes.
        self.credentials: dict[str, str] = {}
        # Members whose expulsion is unfinished. Until it succeeds, a removed
        # member may still read what is shared, so sharing waits for it.
        self.leaving: set[str] = set()
        # Admitting, sharing and expelling take turns: each reads the vault
        # and writes a new version of it, and one must not write over
        # another's.
        self.turn = asyncio.Lock()

    @classmethod
    async def create(cls, keymaster: Keymaster, name: str) -> "Community":
        did = await keymaster.create_id(name)
        # The kind of credential the community issues.
        schema = await keymaster.create_schema({
            "$schema": "http://json-schema.org/draft-07/schema#",
            "type": "object",
            "properties": {"member": {"type": "string"}},
            "required": ["member"],
        }, {"controller": name})
        # A public list of members, and a vault only they and the community read.
        members = await keymaster.create_group(f"{name} members", {"controller": name})
        vault = await keymaster.create_vault({"controller": name})
        return cls(keymaster, name, did, schema, members, vault)

    async def in_turn(self, work: Callable[[], Awaitable[T]]) -> T:
        async with self.turn:
            return await work()

    # Admits a user: issues them a membership credential, which their wallet
    # accepts, adds them to the list and lets them read the vault. Each step
    # checks that the node accepted it. After a failure, calling admit again
    # continues from where it stopped, with the same credential.
    async def admit(self, user: str) -> str:
        async def work() -> str:
            if user in self.leaving:
                raise ValueError("an expulsion is unfinished: call expel again first")
            # One credential per member, so revoking it ends the membership.
            credential = self.credentials.get(user)
            if not credential:
                credential = await self.keymaster.issue_credential(
                    await self.keymaster.bind_credential(user, {"schema": self.schema, "claims": {"member": self.name}, "identity": self.name}),
                    {"controller": self.name},
                )
                self.credentials[user] = credential
            if not await self.keymaster.add_group_member(self.members, user):
                raise RuntimeError("could not add them to the list")
            if not await self.keymaster.add_vault_member(self.vault_did, user, self.name):
                raise RuntimeError("could not add them to the vault")
            return credential
        return await self.in_turn(work)

    # A challenge that asks for the community's membership credential. A
    # wallet answers it with or without one. It comes with a secret for
    # whoever asked for it, which a web app keeps in the browser as a cookie:
    # the response is an asset on the node, so anyone can read its DID, and
    # only the secret shows that the one signing in is the one who asked.
    async def challenge(self) -> dict[str, str]:
        expires = datetime.now(timezone.utc) + timedelta(hours=1)
        challenge = await self.keymaster.create_challenge(
            {"credentials": [{"schema": self.schema, "issuers": [self.did]}]},
            {"controller": self.name, "validUntil": expires.isoformat().replace("+00:00", "Z")},
        )
        now = time.time()
        for pending, asked in list(self.asked.items()):
            if asked["expires"] <= now:
                del self.asked[pending]
        secret = secrets.token_urlsafe(32)
        self.asked[challenge] = {"expires": expires.timestamp(), "secret": secret}
        return {"challenge": challenge, "secret": secret}

    # Signs in whoever answered a challenge of the community's, once, if the
    # request carries the secret given with it, and returns a session token
    # for them. A member is someone who presented the credential and is
    # still on the list; reads check the list again.
    async def sign_in(self, response: str, secret: str) -> dict[str, Any]:
        verified = await self.keymaster.verify_response(response, {"identity": self.name, "retries": 10})
        responder = verified.get("responder")
        pending = self.asked.get(verified["challenge"])
        if not responder or not pending or pending["expires"] <= time.time() or not secrets.compare_digest(pending["secret"], secret):
            raise ValueError("not an answer to a challenge of this community")
        del self.asked[verified["challenge"]]
        member = bool(verified["match"]) and await self.keymaster.test_group(self.members, responder)
        now = time.time()
        for token, session in list(self.sessions.items()):
            if session["expires"] <= now:
                del self.sessions[token]
        token = secrets.token_urlsafe(32)
        self.sessions[token] = {"did": responder, "expires": now + 24 * 60 * 60}
        return {"token": token, "did": responder, "member": member}

    async def share(self, name: str, text: str) -> None:
        async def work() -> None:
            if self.leaving:
                raise ValueError("an expulsion is unfinished: call expel again first")
            if not await self.keymaster.add_vault_item(self.vault_did, name, text.encode(), self.name):
                raise RuntimeError("could not share it")
        await self.in_turn(work)

    # What a signed-in user may read. The community checks the list at each
    # read, so ending a membership also ends the sessions already signed in;
    # the vault's encryption is what keeps everyone else out of the content.
    async def read(self, token: str, name: str) -> str:
        session = self.sessions.get(token)
        if not session or session["expires"] <= time.time() or not await self.keymaster.test_group(self.members, session["did"]):
            raise PermissionError("members only")
        item = await self.keymaster.get_vault_item(self.vault_did, name, None, self.name)
        return item.decode() if item else "no such item"

    # Sends a dmail to every member on the list. It reads the list in turn,
    # so it does not send to someone being expelled.
    async def announce(self, subject: str, body: str) -> None:
        async def work() -> None:
            members = (await self.keymaster.get_group(self.members))["members"]
            to = [member for member in members if member not in self.leaving]
            dmail = await self.keymaster.create_dmail({"to": to, "subject": subject, "body": body}, {"controller": self.name})
            await self.keymaster.send_dmail(dmail, {"identity": self.name})
        await self.in_turn(work)

    # Ends a membership. The community removes the member from the vault and
    # gives the vault a new key, which the member does not get, so they
    # cannot read what is shared afterwards. Then it takes them off the list
    # and revokes their credential. Each step checks that the node accepted
    # it; after a failure the expulsion is unfinished, sharing refuses, and
    # calling expel again repeats the steps, which are safe to repeat. The
    # credential is forgotten last, so a retry can still revoke it.
    async def expel(self, user: str) -> None:
        async def work() -> None:
            credential = self.credentials.get(user)
            if not credential:
                raise ValueError("not a member")
            self.leaving.add(user)
            if not await self.keymaster.remove_vault_member(self.vault_did, user):
                raise RuntimeError("could not remove them from the vault")
            if not await self.keymaster.rotate_vault_key(self.vault_did):
                raise RuntimeError("could not rotate the vault key")
            if not await self.keymaster.remove_group_member(self.members, user):
                raise RuntimeError("could not take them off the list")
            if not await self.keymaster.revoke_credential(credential):
                raise RuntimeError("could not revoke the credential")
            del self.credentials[user]
            self.leaving.discard(user)
        await self.in_turn(work)


async def refused(attempt: Awaitable[Any], success: str = "read it") -> str:
    try:
        await attempt
        return success
    except Exception as error:
        return f"refused ({error})"


async def community(book: Book) -> None:
    log = book.log
    club = await Community.create(book.keymaster, "Garden Club")
    await club.share("schedule.txt", "Seed swap on Saturday at ten.")

    alices_wallet = await book.new_keymaster()
    alice = await alices_wallet.create_id("Alice")
    bobs_wallet = await book.new_keymaster()
    bob = await bobs_wallet.create_id("Bob")

    # Alice joins: the community issues her credential and her wallet accepts it.
    credential = await club.admit(alice)
    log("Alice accepts her credential:", await alices_wallet.accept_credential(credential))

    # Each signs in by answering a challenge from their own wallet.
    async def sign_in(wallet: Keymaster) -> dict[str, Any]:
        asked = await club.challenge()
        return await club.sign_in(await wallet.create_response(asked["challenge"]), asked["secret"])

    alice_in = await sign_in(alices_wallet)
    bob_in = await sign_in(bobs_wallet)
    log("Alice signs in:", alice_in["did"] == alice, "member:", alice_in["member"])
    log("Bob signs in:", bob_in["did"] == bob, "member:", bob_in["member"])

    async def read(user: dict[str, Any], name: str = "schedule.txt") -> str:
        try:
            return await club.read(user["token"], name)
        except Exception as error:
            return f"refused ({error})"

    log("Alice reads:", await read(alice_in))
    log("Bob reads:", await read(bob_in))

    # Bob cannot get round the app by reading the vault from the node either.
    log("Bob reads the vault directly:", await refused(bobs_wallet.get_vault_item(club.vault_did, "schedule.txt")))

    # An answer is used once, and only with the secret given to whoever
    # asked for the challenge. Its DID is public on the node, so a stranger
    # who finds it can submit it, but not the secret.
    asked = await club.challenge()
    response = await alices_wallet.create_response(asked["challenge"])

    async def attempt(secret: str) -> str:
        try:
            await club.sign_in(response, secret)
            return "signed in"
        except Exception as error:
            return str(error)

    log("A stranger submits her answer:", await attempt("guessed"))
    await club.sign_in(response, asked["secret"])
    log("The same answer again:", await attempt(asked["secret"]))

    # Announcements go to the members by dmail.
    await club.announce("Seed swap", "Bring your spare seeds on Saturday.")
    for name, wallet in (("Alice", alices_wallet), ("Bob", bobs_wallet)):
        await wallet.refresh_notices()
        subjects = [item["message"]["subject"] for item in (await wallet.list_dmail()).values()]
        log(f"{name} received:", subjects)

    # When Alice leaves, her credential is revoked, so it no longer signs her
    # in as a member, and the session she already had reads nothing either.
    await club.expel(alice)
    after = await sign_in(alices_wallet)
    log("Alice after leaving, member:", after["member"])
    log("Alice reads in her old session:", await read(alice_in))

    # What the community shares now is encrypted to the vault's new key,
    # which her wallet does not have.
    await club.share("minutes.txt", "Next swap in March.")
    log("Alice reads the vault directly:", await refused(alices_wallet.get_vault_item(club.vault_did, "minutes.txt")))


run(community)
```

*`worked-examples/community/community.py`*

Output:

```text
Alice accepts her credential: true
Alice signs in: true member: true
Bob signs in: true member: false
Alice reads: Seed swap on Saturday at ten.
Bob reads: refused (members only)
Bob reads the vault directly: refused (No access to vault)
A stranger submits her answer: not an answer to a challenge of this community
The same answer again: not an answer to a challenge of this community
Alice received: [
  "Seed swap"
]
Bob received: []
Alice after leaving, member: false
Alice reads in her old session: refused (members only)
Alice reads the vault directly: refused (No access to vault)
```

The example keeps its sessions, its pending challenges and the credential it issued to each member in memory, so a restart signs everyone out and leaves it unable to expel anyone, since it no longer knows which credential to revoke. A community that keeps running stores them, and the vault's DID, where they survive a restart. It also inherits chapter 5's limit on sign-in: a challenge relayed to a member can be answered by them for someone else.

## A paid API

The API signs its caller in once, with a challenge (chapter 5) and the secret that comes with it, as the community does, and gives it a bearer token. Each call without payment is answered `402` with a Cashu payment request (chapter 9) for the price, single use and from the API's mint only. The caller reads the request, pays at most what it agreed to with `payCashuRequest`, and calls again with the token in a header.

The API redeems the token with `receiveCashu` before it answers. Redeeming is the check: the mint refuses a token already spent, and Keymaster refuses one from a mint the API's wallet has not added. What reached the balance must cover the price, after any fee the mint takes for redeeming; ecash redeemed for a call that is then refused stays with the API. The answer goes back as an asset encrypted to the caller (chapter 7), so only the caller and the API can read it. Encrypting creates an asset on the node, which can fail after the token is redeemed, so when that fails the API records that it owes the caller a forecast, and the caller's next request collects it without paying again. The example keeps that record in memory, so a restart forgets it; an API that keeps running stores it. It does not encrypt before redeeming, because then every refused token would leave an asset on the node.

A redemption can also end with its outcome not known, as when the mint's reply is lost. Keymaster records a redemption before it sends it, so the sats may still reach the API's balance once the wallet settles it, and answering such a payment as refused would keep the caller's money without giving them anything. The API tells the caller that the payment has not settled, and settles it before each later request: once the mint says how it ended, a paid one is owed as a forecast and a refused one is forgotten. Keymaster does not say which redemption a settlement finished, so the API works it out from its balance, which only redemptions change: redemptions take turns, the API counts what each one adds, and it takes no new payment while one is unsettled, so whatever the balance holds beyond its count came from that one. A busy API keeps this count per payment with a wallet that reports each redemption's outcome.

```ts
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { PaymentRequest, getTokenMetadata } from '@cashu/cashu-ts';
import type Keymaster from '@didcid/keymaster';
import { CashuUnavailableError } from '@didcid/common/errors';
import type { Challenge } from '@didcid/clients/keymaster-types';
import type { Book } from '../../../../../lib/book.js';

// An API that charges for each call in ecash from its node's mint:
//
//   GET  /challenge  a challenge for the caller's wallet to answer, and a
//                    secret that only the caller that asked for it holds
//   POST /session    signs the caller in with the answer and the secret;
//                    returns a bearer token
//   POST /forecast   402 with a Cashu payment request, or, with a token that
//                    pays it, the answer encrypted to the caller
//
// The API runs on a wallet of its own and names its identity in the
// challenges it creates and checks. Its answer is an asset encrypted to the
// caller, so the node stores it and only the caller and the API can read it.
const NAME = 'Forecast API';
const PRICE = 5;

// An API that serves only callers who hold certain credentials names them in
// `credentials`, and its challenge asks for them.
export async function startApi(keymaster: Keymaster, credentials?: Challenge['credentials']) {
    await keymaster.createId(NAME);
    const { url: mint } = await keymaster.addCashu(NAME);

    // Challenges not answered yet, and bearer tokens, each with when it ends.
    // Both are pruned whenever one is added, so unanswered challenges and
    // expired sessions do not pile up.
    const asked = new Map<string, { expires: number, secret: string }>();
    const sessions = new Map<string, { did: string, expires: number }>();
    const LIFETIME = 60 * 60 * 1000;
    const prune = () => {
        const now = Date.now();
        for (const [challenge, { expires }] of asked) {
            if (expires <= now) asked.delete(challenge);
        }
        for (const [token, session] of sessions) {
            if (session.expires <= now) sessions.delete(token);
        }
    };
    const sameMint = (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');
    const app = express();
    app.use(express.json());

    app.get('/challenge', async (_req, res) => {
        // A challenge is valid for an hour, as long as the API waits for it.
        const challenge = await keymaster.createChallenge(credentials ? { credentials } : {}, { controller: NAME, validUntil: new Date(Date.now() + LIFETIME).toISOString() });
        prune();
        // The response will be an asset on the node, so anyone can read its
        // DID. The secret shows that whoever signs in with it is the caller
        // that asked for the challenge.
        const secret = randomBytes(32).toString('base64url');
        asked.set(challenge, { expires: Date.now() + LIFETIME, secret });
        res.json({ challenge, secret });
    });

    app.post('/session', async (req, res) => {
        const { response, secret } = req.body ?? {};
        if (typeof response !== 'string' || !response.startsWith('did:') || typeof secret !== 'string') {
            res.status(400).json({ error: 'expected the DID of a response and the secret' });
            return;
        }
        const verified = await keymaster.verifyResponse(response, { identity: NAME, retries: 10 });
        // A challenge of this API, answered once, by the caller that asked for
        // it, with the credentials it asks for, if any, valid and not revoked.
        const pending = asked.get(verified.challenge);
        if (!verified.match || !verified.responder || pending === undefined || pending.expires <= Date.now() || !sameSecret(pending.secret, secret) || !asked.delete(verified.challenge)) {
            res.status(401).json({ error: 'not an answer to a challenge of this API' });
            return;
        }
        // verifyResponse counts only credentials issued to the responder, but
        // does not check their dates, so the API checks that each one
        // presented is in force now (chapter 6).
        const now = new Date();
        const presented = (verified.vps ?? []) as { validFrom?: string, validUntil?: string }[];
        const inForce = presented.every(vc =>
            (!vc.validFrom || new Date(vc.validFrom) <= now) &&
            (!vc.validUntil || new Date(vc.validUntil) > now));
        if (credentials && !inForce) {
            res.status(401).json({ error: 'a credential presented is not in force' });
            return;
        }
        const token = randomBytes(32).toString('base64url');
        prune();
        sessions.set(token, { did: verified.responder, expires: Date.now() + LIFETIME });
        res.json({ token });
    });

    // How many forecasts each caller paid for and has not received. Kept in
    // memory, so a restart forgets them; a real API stores them.
    const owed = new Map<string, number>();
    const owe = (did: string, change: number) => {
        const count = (owed.get(did) ?? 0) + change;
        if (count > 0) owed.set(did, count); else owed.delete(did);
    };

    // Redeeming a token can end with its outcome not known, as when the
    // mint's reply is lost: Keymaster records the redemption before sending
    // it, so the sats may still reach the API's balance when the wallet
    // settles it later. The API tells the outcomes apart by its balance,
    // which only redemptions change, since it spends nothing. Redemptions
    // and settling take turns, the API counts what each redemption adds,
    // and it takes no new payment while one is unsettled, so whatever the
    // balance holds beyond that count came from the unsettled one.
    let turn: Promise<unknown> = Promise.resolve();
    const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
        const next = turn.then(work);
        turn = next.catch(() => undefined);
        return next;
    };
    // Starts from what the wallet already holds, so only what redemptions
    // add is counted. A redemption already open, left by an earlier run,
    // would change the balance later and be taken for a caller's payment,
    // so the API does not start until it has settled.
    const { open: left } = await keymaster.checkCashu(mint, NAME);
    if (left > 0) {
        throw new Error('the wallet has a redemption still open; settle it with checkCashu before starting');
    }
    let counted = (await keymaster.getCashuBalance(mint, NAME)).spendable;
    let unsettled: string | undefined;   // the DID of the caller who paid

    // Settles the unsettled redemption, if the mint now says how it ended,
    // and owes that caller a forecast if it paid.
    const settle = () => inTurn(async () => {
        if (!unsettled) return;
        const { open } = await keymaster.checkCashu(mint, NAME);
        if (open > 0) return;
        const { spendable } = await keymaster.getCashuBalance(mint, NAME);
        if (spendable - counted >= PRICE) owe(unsettled, 1);
        counted = spendable;
        unsettled = undefined;
    });

    app.post('/forecast', async (req, res) => {
        const bearer = req.headers.authorization?.replace(/^Bearer /, '') ?? '';
        const session = sessions.get(bearer);
        if (!session || session.expires <= Date.now()) {
            sessions.delete(bearer);
            res.status(401).json({ error: 'sign in first' });
            return;
        }

        // A mint that cannot be reached leaves the redemption unsettled, and
        // the caller who paid asks again later.
        await settle().catch(() => undefined);
        if (unsettled === session.did) {
            res.status(503).json({ error: 'your payment has not settled; ask again later without paying' });
            return;
        }

        // A forecast already paid for and not delivered is answered without
        // another payment.
        const answer = { place: req.body?.place, forecast: 'Light rain in the afternoon.' };
        if (owed.has(session.did)) {
            // Claimed before anything is awaited, so two requests cannot
            // collect the same forecast.
            owe(session.did, -1);
            await answerOrOwe(res, answer, session.did);
            return;
        }

        const payment = req.headers['x-cashu'];
        if (typeof payment !== 'string') {
            // Single use, for the price, from this API's mint only.
            const request = new PaymentRequest(undefined, randomBytes(8).toString('hex'), PRICE, 'sat', [mint], 'One forecast', true);
            res.status(402).json({ request: request.toEncodedCreqA() });
            return;
        }

        // What the token says it is, read before redeeming it, so a token from
        // another mint or for less than the price is refused without taking it.
        let metadata;
        try {
            metadata = getTokenMetadata(payment);
        }
        catch {
            res.status(402).json({ error: 'payment refused: not a Cashu token' });
            return;
        }
        if (!sameMint(metadata.mint, mint) || metadata.unit !== 'sat' || metadata.amount.lessThan(PRICE)) {
            res.status(402).json({ error: `expected ${PRICE} sats from ${mint}` });
            return;
        }

        // Redeeming the token checks with the mint that it is unspent, and
        // what reached the balance has to cover the price.
        const redeemed = await inTurn(async () => {
            if (unsettled) {
                return { busy: true } as const;
            }
            try {
                const received = await keymaster.receiveCashu(payment, NAME);
                counted += received.amount;
                return { received } as const;
            }
            catch (error) {
                if (error instanceof CashuUnavailableError) {
                    unsettled = session.did;
                    return { unknown: true } as const;
                }
                return { refused: (error as Error).message } as const;
            }
        });
        if ('busy' in redeemed) {
            res.status(503).json({ error: 'another payment is settling; try again shortly' });
            return;
        }
        if ('unknown' in redeemed) {
            res.status(503).json({ error: 'the payment has not settled; ask again later without paying' });
            return;
        }
        if ('refused' in redeemed) {
            res.status(402).json({ error: `payment refused: ${redeemed.refused}` });
            return;
        }
        const { received } = redeemed;
        if (!sameMint(received.mint, mint) || received.amount < PRICE) {
            res.status(402).json({ error: `received ${received.amount} sats of ${PRICE}` });
            return;
        }

        await answerOrOwe(res, answer, session.did);
    });

    // The caller has paid. If the answer cannot be made now, the API owes it,
    // and the caller's next request collects it without paying again.
    async function answerOrOwe(res: express.Response, answer: object, did: string) {
        try {
            res.json({ answer: await keymaster.encryptJSON(answer, did, { controller: NAME }) });
        }
        catch {
            owe(did, 1);
            res.status(503).json({ error: 'paid, but the answer could not be made; ask again without paying' });
        }
    }

    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

// Compares two secrets in a time that does not depend on where they differ.
function sameSecret(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

export default async function paidApi({ keymaster, newKeymaster, log }: Book) {
    const api = await startApi(keymaster);
    try {
        // The caller is a program with a wallet of its own, funded from the mint.
        const callersWallet = await newKeymaster();
        await callersWallet.createId('Weather app');
        await callersWallet.addCashu();
        await fund(callersWallet, 20);

        const post = (path: string, body: object, headers: Record<string, string> = {}) => fetch(`${api.base}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify(body),
        });

        // Sign in: answer the API's challenge.
        const { challenge, secret } = await (await fetch(`${api.base}/challenge`)).json();
        const response = await callersWallet.createResponse(challenge);
        const { token } = await (await post('/session', { response, secret })).json();
        const auth = { authorization: `Bearer ${token}` };
        log('The same answer again:', (await post('/session', { response, secret })).status);

        // The first call is answered with a payment request.
        const asked = await post('/forecast', { place: 'Lisbon' }, auth);
        const { request } = await asked.json();
        const terms = await callersWallet.decodeCashuRequest(request);
        log('Call without payment:', asked.status, 'asks for', terms.amount, 'sats');

        // The caller pays at most what it agreed to, and calls again with the token.
        if (terms.amount > 10) {
            throw new Error('more than this app pays for a forecast');
        }
        const paid = await callersWallet.payCashuRequest(request, { max: 10 });
        const answered = await post('/forecast', { place: 'Lisbon' }, { ...auth, 'x-cashu': paid.token });
        const { answer } = await answered.json();
        log('Paid call:', answered.status);
        log('Forecast:', await callersWallet.decryptJSON(answer));

        // A token is spent once.
        const again = await post('/forecast', { place: 'Lisbon' }, { ...auth, 'x-cashu': paid.token });
        log('The same token again:', again.status, (await again.json()).error);

        // Only the caller and the API can read the answer.
        const strangersWallet = await newKeymaster();
        await strangersWallet.createId('Stranger');
        log('A stranger reads it:', await strangersWallet.decryptJSON(answer).then(() => 'yes', () => 'no'));
        log('The caller\'s balance:', (await callersWallet.getCashuBalance()).spendable);
    }
    finally {
        api.close();
    }
}

// The stack's mint pays its own invoices; on a real node the user pays the
// quote's invoice from a Lightning wallet.
export async function fund(wallet: Keymaster, amount: number) {
    const quote = await wallet.createCashuMintQuote(amount);
    for (let attempt = 1; ; attempt++) {
        try {
            return await wallet.claimCashuMintQuote(quote.quote);
        }
        catch (error) {
            if (!(error as Error).message.startsWith('Cashu quote not paid') || attempt >= 30) {
                throw error;
            }
            await new Promise(resolve => setTimeout(resolve, 2000));
        }
    }
}
```

*`worked-examples/paid-api/paid-api.ts`*

Output:

```text
The same answer again: 401
Call without payment: 402 asks for 5 sats
Paid call: 200
Forecast: {
  "place": "Lisbon",
  "forecast": "Light rain in the afternoon."
}
The same token again: 402 payment refused: Cashu token already spent
A stranger reads it: no
The caller's balance: 15
```

A token is a bearer instrument, so it travels only over HTTPS and is never logged. A caller that wants to pay by Lightning instead uses L402 (chapter 9), which Drawbridge applies to the node's own API; this API takes ecash because the app, not the node, sets its price.

## A publishing site

The site is a Memeplex client (chapter 10) with an identity of its own. A user signs in, the site shows them a grant request as a link, and their wallet creates the grant on a registry the request lists. The site finds a signed-in user's grants with `grantsFrom`, keeps those in force that allow posts (`liveGrants`, `allows`), and publishes under the earliest. The user is the author of what the site publishes; the site holds it until it hands it over.

A grant counts from when its creation is anchored, and a post is listed from when its own creation is anchored and the indexer has read it. On a node, the chain mediator anchors and the indexer reads the node's changes every few seconds; the example does both itself with `anchor` and `startIndexer` from [`node.ts`](source/examples/publishing/node.ts).

```ts
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type Keymaster from '@didcid/keymaster';
import { IndexerClient, MemeplexClient, allows, liveGrants } from '@didcid/memeplex/client';
import type { GatekeeperInterface } from '@didcid/clients/gatekeeper-types';
import type { Book } from '../../../../../lib/book.js';
import { anchor, startIndexer } from '../../publishing/node.js';

// A publishing site: a Memeplex client with an identity of its own. Users sign
// in with their wallets and grant the site the right to publish posts for
// them; the site publishes under their grants and lists what they published
// from an indexer.
//
// The site runs on a wallet of its own, and names its identity in each
// challenge, grant request and publication.
export class PublishingSite {
    // Challenges not answered yet, each with when it expires and the secret
    // given to whoever asked for it; the expired ones are dropped whenever a
    // challenge is added.
    private readonly asked = new Map<string, { expires: number, secret: string }>();
    // Who each session token belongs to, until it expires. A request carries
    // only the token; the site looks up who it is.
    private readonly sessions = new Map<string, { did: string, expires: number }>();
    private readonly client: MemeplexClient;
    private readonly reader: IndexerClient;

    constructor(private readonly keymaster: Keymaster, gatekeeper: GatekeeperInterface, indexer: string, private readonly name: string) {
        this.client = new MemeplexClient({ keymaster, gatekeeper, identity: name });
        this.reader = new IndexerClient(indexer);
    }

    // A challenge, and a secret for whoever asked for it, which a web app
    // keeps in the browser as a cookie. The response is an asset on the node,
    // so anyone can read its DID; only the secret shows that the one signing
    // in is the one who asked.
    async challenge(): Promise<{ challenge: string, secret: string }> {
        const expires = Date.now() + 60 * 60 * 1000;
        const challenge = await this.keymaster.createChallenge({}, { controller: this.name, validUntil: new Date(expires).toISOString() });
        for (const [pending, { expires: until }] of this.asked) {
            if (until <= Date.now()) this.asked.delete(pending);
        }
        const secret = randomBytes(32).toString('base64url');
        this.asked.set(challenge, { expires, secret });
        return { challenge, secret };
    }

    // Signs in whoever answered a challenge of the site's, once, if the
    // request carries the secret given with that challenge, and returns a
    // session token for them.
    async signIn(response: string, secret: string): Promise<{ token: string, did: string }> {
        const verified = await this.keymaster.verifyResponse(response, { identity: this.name, retries: 10 });
        const pending = this.asked.get(verified.challenge);
        if (!verified.match || !verified.responder || !pending || pending.expires <= Date.now() || !sameSecret(pending.secret, secret) || !this.asked.delete(verified.challenge)) {
            throw new Error('not an answer to a challenge of this site');
        }
        const now = Date.now();
        for (const [token, session] of this.sessions) {
            if (session.expires <= now) this.sessions.delete(token);
        }
        const token = randomBytes(32).toString('base64url');
        this.sessions.set(token, { did: verified.responder, expires: now + 24 * 60 * 60 * 1000 });
        return { token, did: verified.responder };
    }

    private userOf(token: string): string {
        const session = this.sessions.get(token);
        if (!session || session.expires <= Date.now()) {
            throw new Error('sign in first');
        }
        return session.did;
    }

    private readonly links = new Map<string, Promise<{ link: string, expires: number }>>();

    // A grant request for a signed-in user's wallet, as a link: one for each
    // user, reused until the request expires (an hour after it was made), so
    // a retry or a second page view offers the same request.
    async grantLink(token: string): Promise<string> {
        const user = this.userOf(token);
        let made = this.links.get(user);
        const current = made && await made.catch(() => undefined);
        if (!current || current.expires <= Date.now()) {
            made = (async () => {
                const { did, link } = await this.keymaster.memeplexRequestGrant(this.name, { actions: ['memeplex:post'], identity: this.name });
                const validUntil = (await this.keymaster.resolveDID(did)).didDocumentRegistration?.validUntil;
                return { link, expires: validUntil ? Date.parse(validUntil) : 0 };
            })();
            made.catch(() => this.links.delete(user));
            this.links.set(user, made);
            return (await made).link;
        }
        return current.link;
    }

    // The grant the site publishes a user's post under: the earliest of the
    // user's grants to the site that is in force and allows posts. A grant
    // counts from when its creation is anchored.
    private async grantFor(user: string): Promise<string | undefined> {
        const live = liveGrants(await this.client.grantsFrom(user));
        return live.find(grant => grant.user === user && allows(grant, 'post'))?.did;
    }

    async publish(token: string, text: string): Promise<string> {
        const user = this.userOf(token);
        const grant = await this.grantFor(user);
        if (!grant) {
            throw new Error('no grant from this user is in force');
        }
        return this.keymaster.memeplexPublish({ kind: 'post', text }, { grant, identity: this.name });
    }

    // A user's posts as the indexer lists them: published, newest first.
    async posts(user: string): Promise<string[]> {
        const { publications } = await this.reader.timeline([user]);
        return publications.map(publication => String(publication.memeplex?.text));
    }
}

// Compares two secrets in a time that does not depend on where they differ.
export function sameSecret(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

export default async function site({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    // The node in this process runs no chain mediator or indexer, so the
    // example anchors and serves the indexer itself (chapter 10).
    const indexer = await startIndexer(gatekeeper);
    try {
        await keymaster.createId('Garden Notes');
        const notes = new PublishingSite(keymaster, gatekeeper, indexer.url, 'Garden Notes');

        const alicesWallet = await newKeymaster();
        const alice = await alicesWallet.createId('Alice');
        const bobsWallet = await newKeymaster();
        await bobsWallet.createId('Bob');

        const signIn = async (wallet: Keymaster) => {
            const { challenge, secret } = await notes.challenge();
            return notes.signIn(await wallet.createResponse(challenge), secret);
        };
        const failure = (work: Promise<unknown>) => work.then(() => 'done', (error: Error) => error.message);

        // Alice signs in, and her wallet grants the site the link it shows her.
        const aliceIn = await signIn(alicesWallet);
        log('Alice signs in:', aliceIn.did === alice);
        const link = await notes.grantLink(aliceIn.token);
        log('The site shows:', link);
        log('The same request again:', await notes.grantLink(aliceIn.token) === link);
        await alicesWallet.createGrant(link);
        log('Before her grant is anchored:', await failure(notes.publish(aliceIn.token, 'Too soon.')));
        await anchor(gatekeeper);

        // The site publishes for Alice. Her posts are hers: she is their author.
        await notes.publish(aliceIn.token, 'The tomatoes are in.');
        await notes.publish(aliceIn.token, 'First beans today.');

        // Bob signs in too, and has granted nothing.
        const bobIn = await signIn(bobsWallet);
        log('Bob publishes:', await failure(notes.publish(bobIn.token, 'Hello.')));

        // A response's DID is public, so someone who finds Alice's next
        // response on the node can submit it, but not the secret her browser
        // holds.
        const asked = await notes.challenge();
        const alicesAnswer = await alicesWallet.createResponse(asked.challenge);
        log('A stranger submits her answer:', await failure(notes.signIn(alicesAnswer, 'guessed')));
        log('Alice signs in with it:', (await notes.signIn(alicesAnswer, asked.secret)).did === alice);

        // A post counts once it is anchored and the indexer has read it.
        await indexer.poll();
        log('Before the block:', await notes.posts(alice));
        await anchor(gatekeeper);
        await indexer.poll();
        // Both posts are in one block, which the indexer lists in DID order,
        // so they are sorted here to print the same on every run.
        log('Alice\'s posts:', (await notes.posts(alice)).sort());
    }
    finally {
        await indexer.close();
    }
}
```

*`worked-examples/publishing/site.ts`*

Output:

```text
Alice signs in: true
The site shows: archon://auth?grant=did:cid:…1
The same request again: true
Before her grant is anchored: no grant from this user is in force
Bob publishes: no grant from this user is in force
A stranger submits her answer: not an answer to a challenge of this site
Alice signs in with it: true
Before the block: []
Alice's posts: [
  "First beans today.",
  "The tomatoes are in."
]
```

Signing in takes the answer and the secret that came with the challenge, as in the community above.

A site that keeps running needs what the example leaves out: a store for sessions and challenges, a per-user limit on how often it publishes, since each post is an operation anchored on a chain, and a way for users to see and move what it holds for them. Memepool (`services/memepool`) is such a site, built from these same parts.

## A notary

A DID anchored on a chain gives an app a time that nobody can move earlier, including whoever created the DID. A version's `didDocumentMetadata.timestamp.upperBound` is the block that anchored it (chapter 3), so whatever that version holds existed by that block. The notary uses this to prove that a document existed by a given time without anyone having to trust the notary: the user stamps the document by creating an asset that holds its SHA-256 hash on `BTC:mainnet`, and anyone with the document and the stamp's DID checks it on a node of their own. A node answers what its own stored history says, so a checker who asks someone else's node trusts that node; running one's own node removes that trust, since it reads the anchoring block from the chain.

The check reads the stamp's first version, the creation, with `versionSequence: 1`. The asset's controller can change it later, but every version is kept, so a later change gets a later block and leaves the first version's time as it was. The check does not rely on `confirmed`, because a creation counts as confirmed from the start; a stamp that no block has anchored yet has no upper bound, and proves nothing about time until it has one. The example anchors the stamp itself with `anchor` from [`node.ts`](source/examples/publishing/node.ts); on a node, the chain mediator anchors it in its next batch, which on Bitcoin takes as long as the node takes to fill and confirm a batch.

```ts
import { createHash } from 'node:crypto';
import type Keymaster from '@didcid/keymaster';
import type { GatekeeperInterface } from '@didcid/clients/gatekeeper-types';
import type { Book } from '../../../../../lib/book.js';
import { anchor } from '../../publishing/node.js';

// The chain whose blocks give the time. A version's upper bound is the block
// that anchored it, so the stamp must be created on a chain registry.
const REGISTRY = 'BTC:mainnet';

function sha256(document: Buffer): string {
    return createHash('sha256').update(document).digest('hex');
}

// Stamps a document: creates an asset holding its hash on the chain. The
// document itself stays with the user; only its hash is public.
export async function stamp(keymaster: Keymaster, document: Buffer): Promise<string> {
    return keymaster.createAsset({ notarized: { sha256: sha256(document) } }, { registry: REGISTRY });
}

export interface Block {
    height: number;
    time: string;
}

export interface Existed {
    // The block that anchored the stamp: the document existed by then.
    by: Block;
    // The latest block the stamp's creator said they had seen, if any. This
    // is the creator's choice, so it shows only that the stamp was made after
    // that block at the earliest, and says nothing about the document.
    after?: Block;
}

// Checks a document against a stamp, from the stamp's DID alone, on the
// checker's own node.
// It reads the stamp's first version, the creation, so a later change to the
// asset cannot change the time it reports.
export async function check(gatekeeper: GatekeeperInterface, did: string, document: Buffer): Promise<Existed | null> {
    // `verify` checks the creation's signature again instead of relying on what
    // the node stored.
    const first = await gatekeeper.resolveDID(did, { versionSequence: 1, verify: true });
    const data = first.didDocumentData as { notarized?: { sha256?: unknown } } | undefined;

    if (first.didDocumentRegistration?.type !== 'asset' || first.didDocumentRegistration?.registry !== REGISTRY || data?.notarized?.sha256 !== sha256(document)) {
        return null;
    }

    // A creation counts as confirmed from the start, so `confirmed` does not
    // say it is anchored. Only the upper bound does.
    const { upperBound, lowerBound } = first.didDocumentMetadata?.timestamp ?? {};
    if (!upperBound) {
        return null;
    }

    return {
        by: { height: upperBound.height, time: upperBound.timeISO },
        after: lowerBound && { height: lowerBound.height, time: lowerBound.timeISO },
    };
}

// Prints which blocks a check reports.
const blocks = (existed: Existed | null) => existed && { by: existed.by.height, after: existed.after?.height };

export default async function notary({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    await keymaster.createId('Alice');
    const contract = Buffer.from('Alice agrees to deliver 40 jars of honey by June.');

    // Alice stamps her document. Until a block anchors the stamp, it proves
    // nothing about time.
    const did = await stamp(keymaster, contract);
    log('Before anchoring:', blocks(await check(gatekeeper, did, contract)));

    // On a node, the chain mediator anchors the stamp in its next batch.
    await anchor(gatekeeper, REGISTRY);
    log('After anchoring:', blocks(await check(gatekeeper, did, contract)));

    // Any other document fails, even one differing by a character.
    log('Another document:', blocks(await check(gatekeeper, did, Buffer.from('Alice agrees to deliver 400 jars of honey by June.'))));

    // Alice changes the asset later, and that change is anchored in a later
    // block. The stamp's first version, and the time it reports, stay as
    // they were.
    await keymaster.mergeData(did, { notarized: { sha256: sha256(Buffer.from('a different document')) } });
    await anchor(gatekeeper, REGISTRY);
    const latest = await gatekeeper.resolveDID(did);
    log('Latest version:', latest.didDocumentMetadata?.versionSequence, 'anchored in block', latest.didDocumentMetadata?.timestamp?.upperBound?.height);
    log('Checked again:', blocks(await check(gatekeeper, did, contract)));

    // Anyone with a copy of the document can stamp it too, so a stamp shows
    // that the document's hash existed by its block, not who wrote it, and not
    // that it did not exist earlier.
    const bobsWallet = await newKeymaster();
    await bobsWallet.createId('Bob');
    const copy = await stamp(bobsWallet, contract);
    await anchor(gatekeeper, REGISTRY);
    const bobs = await check(gatekeeper, copy, contract);
    // Bob's stamp was made after block 2, the latest his Keymaster knew of,
    // so it has a lower bound too.
    log('Bob\'s stamp:', blocks(bobs));
    log('Signed by Bob:', (await gatekeeper.resolveDID(copy)).didDocument?.controller === (await bobsWallet.fetchIdInfo()).did);
}
```

*`worked-examples/notary/notary.ts`*

Output:

```text
Before anchoring: null
After anchoring: {
  "by": 1
}
Another document: null
Latest version: 2 anchored in block 2
Checked again: {
  "by": 1
}
Bob's stamp: {
  "by": 3,
  "after": 2
}
Signed by Bob: true
```

In Python, against the book's test node, which anchors on request:

```py
import hashlib

from keymaster import Keymaster
from keymaster.gatekeeper_client import GatekeeperClient

from book import Book, anchor, run

# The chain whose blocks give the time. A version's upper bound is the block
# that anchored it, so the stamp must be created on a chain registry.
REGISTRY = "BTC:mainnet"


def sha256(document: bytes) -> str:
    return hashlib.sha256(document).hexdigest()


# Stamps a document: creates an asset holding its hash on the chain. The
# document itself stays with the user; only its hash is public.
async def stamp(keymaster: Keymaster, document: bytes) -> str:
    return await keymaster.create_asset({"notarized": {"sha256": sha256(document)}}, {"registry": REGISTRY})


# Checks a document against a stamp, from the stamp's DID alone, on the
# checker's own node. Returns the block that anchored the stamp, by which the
# document existed, and the latest block the stamp's creator said they had
# seen, if any, which is the creator's choice and says nothing about the
# document. It reads the stamp's first version, the creation, so a later
# change to the asset cannot change the time it reports.
async def check(gatekeeper: GatekeeperClient, did: str, document: bytes) -> dict | None:
    # `verify` checks the creation's signature again instead of relying on
    # what the node stored.
    first = await gatekeeper.resolve_did(did, {"versionSequence": 1, "verify": True})
    registration = first.get("didDocumentRegistration") or {}
    data = first.get("didDocumentData") or {}
    notarized = data.get("notarized") if isinstance(data, dict) else None

    if registration.get("type") != "asset" or registration.get("registry") != REGISTRY \
            or not isinstance(notarized, dict) or notarized.get("sha256") != sha256(document):
        return None

    # A creation counts as confirmed from the start, so `confirmed` does not
    # say it is anchored. Only the upper bound does.
    timestamp = (first.get("didDocumentMetadata") or {}).get("timestamp") or {}
    upper, lower = timestamp.get("upperBound"), timestamp.get("lowerBound")
    if not upper:
        return None

    existed = {"by": {"height": upper["height"], "time": upper["timeISO"]}}
    if lower:
        existed["after"] = {"height": lower["height"], "time": lower["timeISO"]}
    return existed


# Prints which blocks a check reports.
def blocks(existed: dict | None) -> dict | None:
    if existed is None:
        return None
    shown = {"by": existed["by"]["height"]}
    if "after" in existed:
        shown["after"] = existed["after"]["height"]
    return shown


async def notary(book: Book) -> None:
    keymaster, gatekeeper, log = book.keymaster, book.gatekeeper, book.log
    await keymaster.create_id("Alice")
    contract = b"Alice agrees to deliver 40 jars of honey by June."

    # Alice stamps her document. Until a block anchors the stamp, it proves
    # nothing about time.
    did = await stamp(keymaster, contract)
    log("Before anchoring:", blocks(await check(gatekeeper, did, contract)))

    # On a node, the chain mediator anchors the stamp in its next batch.
    await anchor(gatekeeper)
    log("After anchoring:", blocks(await check(gatekeeper, did, contract)))

    # Any other document fails, even one differing by a character.
    log("Another document:", blocks(await check(gatekeeper, did, b"Alice agrees to deliver 400 jars of honey by June.")))

    # Alice changes the asset later, and that change is anchored in a later
    # block. The stamp's first version, and the time it reports, stay as
    # they were.
    await keymaster.merge_data(did, {"notarized": {"sha256": sha256(b"a different document")}})
    await anchor(gatekeeper)
    metadata = (await gatekeeper.resolve_did(did))["didDocumentMetadata"]
    log("Latest version:", metadata["versionSequence"], "anchored in block", metadata["timestamp"]["upperBound"]["height"])
    log("Checked again:", blocks(await check(gatekeeper, did, contract)))

    # Anyone with a copy of the document can stamp it too, so a stamp shows
    # that the document's hash existed by its block, not who wrote it, and
    # not that it did not exist earlier.
    bobs_wallet = await book.new_keymaster()
    await bobs_wallet.create_id("Bob")
    copy = await stamp(bobs_wallet, contract)
    await anchor(gatekeeper)
    # Bob's stamp was made after block 2, the latest his Keymaster knew of,
    # so it has a lower bound too.
    log("Bob's stamp:", blocks(await check(gatekeeper, copy, contract)))
    controller = (await gatekeeper.resolve_did(copy))["didDocument"]["controller"]
    log("Signed by Bob:", controller == (await bobs_wallet.fetch_id_info())["did"])


run(notary)
```

*`worked-examples/notary/notary.py`*

Output:

```text
Before anchoring: null
After anchoring: {
  "by": 1
}
Another document: null
Latest version: 2 anchored in block 2
Checked again: {
  "by": 1
}
Bob's stamp: {
  "by": 3,
  "after": 2
}
Signed by Bob: true
```

A stamp proves only that the hash existed by the block. It does not show who wrote the document, since anyone with a copy can stamp it, as Bob does in the example, and it does not show that the document did not exist earlier. A version may also have a `lowerBound`: Keymaster names the latest block it knows of when it creates the operation, and nobody can name a block before it exists, so the stamp was made after that block. The creator chooses which block to name, though, so the lower bound limits only how early the stamp could have been made, and says nothing about the document. Only the hash is public, so a document that must stay private stays with the user; a short or guessable document can be found from its hash, and the user adds a random value to such a document before stamping it.

A production notary has no server at all: stamping and checking are a few lines in the user's own wallet or app. What it adds is waiting for the anchor, and keeping the DID with the document, since the stamp cannot be found from the document alone.

## Product provenance

An asset can pass from hand to hand, and every version it has had stays readable, each signed by whoever held it when it was written. A provenance record uses this: each item is an asset that its maker creates, holding a description and a list of records. Each holder adds a record and transfers the asset to the next with `transferAsset`, and anyone with the item's DID reads its whole history and sees who wrote each step.

The history is read with `resolveVersions` (chapter 3, "Finding DIDs and following changes"), which returns every version of the DID. Who wrote a version follows from the node's rule for an asset: its creation is signed by the controller it names, and every later version must be signed by the controller of the version before it, so a transfer is signed by the holder giving the item away, and the next record by the one who received it. The check first resolves the latest version with `verify: true`, which checks the signature of every version up to it again instead of relying on what the node stored, and accepts only an asset. As with the notary, a node answers what its own stored history says, so a checker who asks someone else's node trusts that node.

An update replaces the asset's data as a whole component, and `mergeData` replaces each top-level member it is given, so a holder adding a record reads the list and writes it back with the record added. The same holds for a holder who changes or removes records written before theirs, which nothing prevents, so the history lists every record a version added and marks a version that changed or removed earlier ones.

```ts
import type Keymaster from '@didcid/keymaster';
import type { GatekeeperInterface } from '@didcid/clients/gatekeeper-types';
import type { Book } from '../../../../../lib/book.js';

// One step in an item's life, as the holder at that step wrote it.
export interface Record {
    step: string;
    note?: string;
}

interface Item {
    provenance?: { item?: unknown; records?: unknown };
}

// The maker creates the item: an asset holding its description and the first
// record. The maker is its controller.
export async function make(keymaster: Keymaster, item: string, note: string): Promise<string> {
    return keymaster.createAsset({ provenance: { item, records: [{ step: 'made', note }] } });
}

// The current holder adds a record. An update replaces the asset's data as a
// whole component, and mergeData replaces each top-level member it is given,
// so the holder reads the list and writes it back with the new record added.
export async function record(keymaster: Keymaster, did: string, entry: Record): Promise<void> {
    const data = (await keymaster.resolveDID(did)).didDocumentData as Item | undefined;
    const records = Array.isArray(data?.provenance?.records) ? data.provenance.records : [];
    await keymaster.mergeData(did, { provenance: { ...data?.provenance, records: [...records, entry] } });
}

// What one version of the item says, and who wrote it.
export interface Step {
    version: number;
    // The DID whose key signed this version. A creation is signed by the
    // controller it names; every later version must be signed by the
    // controller of the version before it.
    writtenBy: string;
    // The controller after this version: a transfer changes it.
    heldBy: string;
    // The records this version added after those already there.
    added?: Record[];
    // Whether this version changed or removed records written before it.
    rewritten?: boolean;
}

// Reads an item's whole history from its DID alone, on the checker's own node.
export async function history(gatekeeper: GatekeeperInterface, did: string): Promise<Step[] | null> {
    // `verify` checks every operation's signature again, up to the latest
    // version, instead of relying on what the node stored.
    const latest = await gatekeeper.resolveDID(did, { verify: true });
    if (latest.didDocumentRegistration?.type !== 'asset') {
        return null;
    }

    const [versions] = await gatekeeper.resolveVersions([did]);
    const steps: Step[] = [];
    let before: Record[] = [];
    let previous: string | undefined;

    for (const version of versions) {
        const heldBy = version.didDocument?.controller;
        if (!heldBy) {
            return null;
        }
        const records = (version.didDocumentData as Item | undefined)?.provenance?.records;
        const list = Array.isArray(records) ? records as Record[] : [];
        // The records before this version must still be there, unchanged and
        // in order, for what follows them to count as added.
        const kept = before.length <= list.length && before.every((entry, i) => JSON.stringify(entry) === JSON.stringify(list[i]));
        const added = kept ? list.slice(before.length) : [];
        steps.push({
            version: Number(version.didDocumentMetadata?.versionSequence),
            writtenBy: previous ?? heldBy,
            heldBy,
            ...(added.length > 0 && { added }),
            ...(!kept && { rewritten: true }),
        });
        before = list;
        previous = heldBy;
    }

    return steps;
}

export default async function provenance({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    const maker = keymaster;
    const makerDid = await maker.createId('Maker');
    const shipper = await newKeymaster();
    const shipperDid = await shipper.createId('Shipper');
    const seller = await newKeymaster();
    const sellerDid = await seller.createId('Seller');
    const buyer = await newKeymaster();
    const buyerDid = await buyer.createId('Buyer');
    const names = new Map([[makerDid, 'Maker'], [shipperDid, 'Shipper'], [sellerDid, 'Seller'], [buyerDid, 'Buyer']]);

    // The maker makes a jar of honey and hands it to the shipper.
    const jar = await make(maker, 'Jar of honey, batch 17', 'Harvested in June');
    await maker.transferAsset(jar, shipperDid);

    // The shipper records the journey and hands it to the seller. A record is
    // only what its writer says: "kept cold" is signed, not proved.
    await record(shipper, jar, { step: 'shipped', note: 'Kept cold' });
    await shipper.transferAsset(jar, sellerDid);
    await record(seller, jar, { step: 'received' });

    // Before buying, the buyer reads the history and sees who wrote each step.
    const show = (steps: Step[] | null) => steps?.map(step => ({
        version: step.version,
        writtenBy: names.get(step.writtenBy),
        heldBy: names.get(step.heldBy),
        ...(step.added && { added: step.added.map(entry => entry.step) }),
        ...(step.rewritten && { rewritten: true }),
    }));
    log('History:', show(await history(gatekeeper, jar)));

    // A holder can rewrite the records before theirs, since each version
    // replaces the whole list, but the history shows which version did.
    await seller.mergeData(jar, { provenance: { item: 'Jar of honey, batch 17', records: [{ step: 'made', note: 'Harvested in June' }, { step: 'received' }] } });
    log('After the seller drops the shipper\'s record:', show(await history(gatekeeper, jar))?.at(-1));

    // The seller sells it: the buyer holds it now, and can add records or
    // hand it on in turn. Nobody can add a step under someone else's name.
    await seller.transferAsset(jar, buyerDid);
    log('Held by:', names.get((await gatekeeper.resolveDID(jar)).didDocument?.controller ?? ''));
    try {
        await record(seller, jar, { step: 'recalled' });
    } catch (error) {
        log('The seller adds a record after selling it:', (error as Error).message);
    }
}
```

*`worked-examples/provenance/provenance.ts`*

Output:

```text
History: [
  {
    "version": 1,
    "writtenBy": "Maker",
    "heldBy": "Maker",
    "added": [
      "made"
    ]
  },
  {
    "version": 2,
    "writtenBy": "Maker",
    "heldBy": "Shipper"
  },
  {
    "version": 3,
    "writtenBy": "Shipper",
    "heldBy": "Shipper",
    "added": [
      "shipped"
    ]
  },
  {
    "version": 4,
    "writtenBy": "Shipper",
    "heldBy": "Seller"
  },
  {
    "version": 5,
    "writtenBy": "Seller",
    "heldBy": "Seller",
    "added": [
      "received"
    ]
  }
]
After the seller drops the shipper's record: {
  "version": 6,
  "writtenBy": "Seller",
  "heldBy": "Seller",
  "rewritten": true
}
Held by: Buyer
The seller adds a record after selling it: Unknown ID
```

The history proves who signed each step, not that what they wrote is true: a shipper that writes "kept cold" has signed that claim, nothing more. It shows only what holders chose to write, since a holder can add nothing, and it does not stop a holder from transferring the item to anyone, including someone the next buyer has never heard of. What it rules out is a step written in someone else's name: once the seller has transferred the item, the seller's Keymaster cannot sign an update of it (`Unknown ID`, since the item's controller is no longer in the seller's wallet), and the node refuses an update signed by anyone but the current holder.

A production version knows its parties: the buyer checks that the maker is the maker it expects, for example by a credential the maker holds (chapter 6), since anyone can create an asset that claims to describe a jar of honey. It also ties the item to the physical thing, such as a label carrying the DID, which no record on the node can do.

## Encrypted file sharing

A vault (chapter 7) is a shared folder: its owner adds files and chooses who can read them, and each member reads them from their own wallet, with no server in between. The folder below holds one vault. Every file is encrypted to the vault's key and stored on the node, and the vault's item list, which names each file with its size, type and hash, is encrypted too, so the node sees neither names nor contents. A small file's ciphertext, under 8 KB, is also kept in the vault's own data, so reading it needs no second request.

The folder runs on a wallet of its own, like the community, because `removeVaultMember` and `rotateVaultKey` act as the wallet's current identity. Its changes take turns, since each reads the vault and writes a new version of it.

```ts
import type Keymaster from '@didcid/keymaster';
import type { Book } from '../../../../../lib/book.js';

// A shared folder: a vault that its owner fills with files and shares with
// other identities, who read it from their own wallets. Only the owner adds
// files and changes who can read them; a member only reads.
//
// The folder runs on a wallet of its own. It names its identity where
// Keymaster lets it, but removing a member and rotating the key act as the
// wallet's current identity, so that identity must be the folder's.
export class SharedFolder {
    private constructor(
        private readonly keymaster: Keymaster,
        private readonly owner: string,
        readonly did: string,
    ) {}

    static async create(keymaster: Keymaster, owner: string): Promise<SharedFolder> {
        return new SharedFolder(keymaster, owner, await keymaster.createVault({ controller: owner }));
    }

    // Changes to the vault take turns: each reads the vault and writes a new
    // version of it, and one must not write over another's.
    private turn: Promise<unknown> = Promise.resolve();
    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const next = this.turn.then(work);
        this.turn = next.catch(() => undefined);
        return next;
    }

    // Stores a file. Its bytes are encrypted to the vault's key and stored on
    // the node; the vault's item list, also encrypted, names it.
    put(name: string, bytes: Buffer): Promise<void> {
        return this.inTurn(async () => {
            if (this.unfinished) {
                throw new Error('a removal is unfinished: call unshare again first');
            }
            if (!await this.keymaster.addVaultItem(this.did, name, bytes, this.owner)) {
                throw new Error(`could not store ${name}`);
            }
        });
    }

    share(member: string): Promise<void> {
        return this.inTurn(async () => {
            // False for a change the node did not accept, and for the owner.
            if (!await this.keymaster.addVaultMember(this.did, member, this.owner)) {
                throw new Error(`could not share with ${member}`);
            }
        });
    }

    // Stops sharing with several identities at once. Removing a member takes
    // their copy of the key out of the vault's current version, but earlier
    // versions still hold it, so the vault gets a new key afterwards. The
    // rotation stores every file again, so it runs once, after the last
    // removal. Until it succeeds, a removed member can read anything added;
    // after a failure `put` refuses until this is called again and succeeds.
    // Removing someone already removed throws no error; it only writes the
    // member list again.
    private unfinished = false;
    unshare(members: string[]): Promise<void> {
        return this.inTurn(async () => {
            this.unfinished = true;
            // Each returns false for a change the node did not accept (and a
            // removal of the owner), which leaves the removal unfinished too.
            for (const member of members) {
                if (!await this.keymaster.removeVaultMember(this.did, member)) {
                    throw new Error(`could not remove ${member}`);
                }
            }
            if (!await this.keymaster.rotateVaultKey(this.did)) {
                throw new Error('could not rotate the key');
            }
            this.unfinished = false;
        });
    }
}

// What a member sees: each file's name, size and type.
async function listing(wallet: Keymaster, folder: string, options = {}) {
    const items = await wallet.listVaultItems(folder, options);
    return Object.entries(items).map(([name, item]) => ({ name, bytes: item.bytes, type: item.type }));
}

const tryRead = (wallet: Keymaster, folder: string, name: string, options = {}) =>
    wallet.getVaultItem(folder, name, options).then(
        bytes => bytes ? bytes.toString('utf8').slice(0, 40) : 'not in this version',
        (error: Error) => `refused (${error.message})`,
    );

export default async function fileSharing({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    await keymaster.createId('Dana');
    const folder = await SharedFolder.create(keymaster, 'Dana');

    const users = new Map<string, { wallet: Keymaster, did: string }>();
    for (const name of ['Alice', 'Bob', 'Carol']) {
        const wallet = await newKeymaster();
        users.set(name, { wallet, did: await wallet.createId(name) });
    }
    const alice = users.get('Alice')!;
    const bob = users.get('Bob')!;

    for (const { did } of users.values()) {
        await folder.share(did);
    }

    // A short note and a 2 MB survey file. The vault keeps a small file's
    // ciphertext in its own data; every file's ciphertext is also stored on
    // the node, where the vault names it by CID.
    const survey = Buffer.alloc(2 * 1024 * 1024, 'transect 4, plot 12, 31 bees\n');
    await folder.put('notes.txt', Buffer.from('Survey the east meadow first.'));
    await folder.put('survey.csv', survey);

    log('Alice sees:', await listing(alice.wallet, folder.did));
    const read = await alice.wallet.getVaultItem(folder.did, 'survey.csv');
    log('Alice reads the survey, unchanged:', read?.equals(survey));

    // The version before anyone is removed, which Bob may have read.
    const before = Number((await gatekeeper.resolveDID(folder.did)).didDocumentMetadata?.versionSequence);

    // Dana stops sharing with Bob and Carol, with one rotation, and adds a
    // file afterwards.
    await folder.unshare([bob.did, users.get('Carol')!.did]);
    await folder.put('plan.txt', Buffer.from('Move the hives on Friday.'));

    log('Alice reads the new plan:', await tryRead(alice.wallet, folder.did, 'plan.txt'));
    log('Bob reads the new plan:', await tryRead(bob.wallet, folder.did, 'plan.txt'));

    // Bob keeps what was shared with him: the version he could read still
    // opens with his copy of the old key. The new plan is not in it.
    const old = { versionSequence: before };
    log('Bob reads the notes in the old version:', await tryRead(bob.wallet, folder.did, 'notes.txt', old));
    log('Bob looks for the plan in the old version:', await tryRead(bob.wallet, folder.did, 'plan.txt', old));

    // What anyone reading the vault's DID sees: its public key and salt, the
    // encrypted config, members and items, a hash of the item list, and one
    // key copy for the owner and each member. No file names.
    const vault = ((await gatekeeper.resolveDID(folder.did)).didDocumentData as { vault: Record<string, unknown> }).vault;
    log('The vault on the node:', Object.keys(vault));
    log('Key copies:', Object.keys(vault.keys as object).length);
    log('Names visible in the vault:', ['notes.txt', 'survey.csv', 'plan.txt'].filter(name => JSON.stringify(vault).includes(name)));
}
```

*`worked-examples/file-sharing/file-sharing.ts`*

Output:

```text
Alice sees: [
  {
    "name": "notes.txt",
    "bytes": 29,
    "type": "text/plain"
  },
  {
    "name": "survey.csv",
    "bytes": 2097152,
    "type": "text/plain"
  }
]
Alice reads the survey, unchanged: true
Alice reads the new plan: Move the hives on Friday.
Bob reads the new plan: refused (Keymaster: No access to vault)
Bob reads the notes in the old version: Survey the east meadow first.
Bob looks for the plan in the old version: not in this version
The vault on the node: [
  "version",
  "publicJwk",
  "salt",
  "config",
  "members",
  "keys",
  "items",
  "sha256"
]
Key copies: 2
Names visible in the vault: []
```

Stopping sharing with someone takes two steps. `removeVaultMember` takes their copy of the key out of the vault's current version, but earlier versions keep it, so the folder then calls `rotateVaultKey`, which gives the vault a new key and stores every file again encrypted to it. That costs as much as the folder is large, so the folder removes several members and rotates once. A former member keeps what they could read before: the earlier versions still open with their old key, and anything they downloaded is theirs. What they cannot read is anything added after the rotation. If a removal or the rotation fails, `put` refuses to add anything until `unshare` has been called again and finished (chapter 14).

A file goes through the node's buffered routes, so its size is limited by the node: `ARCHON_GATEKEEPER_UPLOAD_LIMIT` and `ARCHON_GATEKEEPER_DOWNLOAD_LIMIT`, 10 MB by default, apply to the ciphertext, which is base64url text about a third larger than the file, so the largest file is about 7.5 MB. A vault item cannot be streamed or read by byte range: it is encrypted as one AES-GCM message, whose tag covers the whole of it, so a range of the ciphertext cannot be decrypted or checked on its own, and the Keymaster reads and decrypts the whole item. An app that needs larger files, or ranges, splits a file into parts and stores each as its own item, encrypted and checked separately. A file meant for anyone is better stored unencrypted with `createFile` or `createFileStream` (chapter 4), which the node streams with byte ranges.

The node and anyone reading the vault's DID see what chapter 7 lists: the number of key copies, which is the number of members plus one, when each version was made, and the size of the vault's data, which grows with the small files kept in it. Members see each other, since the member list is encrypted to the vault's key; `createVault({ secretMembers: true })` hides it from them. A production folder keeps the DID of each folder's vault, the members it shares with, and whether a removal is unfinished, where it can find them after a restart; the example keeps that last one in memory, so a restart between a removal and its rotation would let it add files under the old key.

## Signing in to an existing app through Herald

An app that already supports OpenID Connect can sign its users in with their wallets with no change to its code: its operator registers it with Herald and configures it with Herald's addresses (chapter 5). Grafana is the example here, version 10.4, the version a node runs in its `observability` profile (chapter 12); any app with a generic OpenID Connect or OAuth 2 login is set up the same way.

The node's operator registers the app once, with `POST /names/oauth/clients` on the node's public address, the header `X-Archon-Admin-Key` set to the node's admin key, and the body `{ "name": "Grafana", "redirect_uris": ["https://grafana.example/login/generic_oauth"] }`. Grafana's redirect address is the address its users open, followed by `/login/generic_oauth`, and Herald accepts a sign-in only for an address registered exactly as Grafana sends it. Herald answers with `client_id` and `client_secret`, which go to Grafana; the admin key does not. Herald keeps the client in its database, so it survives a restart. The secret is shown only in this answer; an operator who loses it removes the client with `DELETE /names/oauth/clients/<client_id>` and registers the app again.

Grafana is then configured with these settings, here as the environment variables of its container; each is the setting of the same name in the `[auth.generic_oauth]` section of its configuration file (or `[server]` for the first):

| Setting | Value |
|---|---|
| `GF_SERVER_ROOT_URL` | The address users open, `https://grafana.example`, from which Grafana builds its redirect address. |
| `GF_AUTH_GENERIC_OAUTH_ENABLED` | `true` |
| `GF_AUTH_GENERIC_OAUTH_NAME` | `Archon`, the name of the sign-in button Grafana shows. |
| `GF_AUTH_GENERIC_OAUTH_CLIENT_ID` | The `client_id` Herald returned. |
| `GF_AUTH_GENERIC_OAUTH_CLIENT_SECRET` | The `client_secret` Herald returned. |
| `GF_AUTH_GENERIC_OAUTH_SCOPES` | `openid profile email` |
| `GF_AUTH_GENERIC_OAUTH_AUTH_URL` | `<node>/names/oauth/authorize` |
| `GF_AUTH_GENERIC_OAUTH_TOKEN_URL` | `<node>/names/oauth/token` |
| `GF_AUTH_GENERIC_OAUTH_API_URL` | `<node>/names/oauth/userinfo` |
| `GF_AUTH_GENERIC_OAUTH_USE_PKCE` | `true` |
| `GF_AUTH_GENERIC_OAUTH_LOGIN_ATTRIBUTE_PATH` | `sub`, so that a user's Grafana login is their DID. |
| `GF_AUTH_GENERIC_OAUTH_EMAIL_ATTRIBUTE_PATH` | `not_null(email, sub)`, so that a user without an email address is still signed in. |
| `GF_AUTH_GENERIC_OAUTH_ROLE_ATTRIBUTE_PATH` | `` contains(`["did:cid:…", "did:cid:…"]`, sub) && 'Viewer' ``, listing the DIDs allowed in. |
| `GF_AUTH_GENERIC_OAUTH_ROLE_ATTRIBUTE_STRICT` | `true` |

`<node>` is the node's public address, `ARCHON_DRAWBRIDGE_PUBLIC_HOST`, which is also where Herald's discovery document (`/names/oauth/.well-known/openid-configuration`) says these endpoints are; Grafana 10.4's generic login does not read discovery, so they are given one by one. Grafana sends PKCE with `S256`, which is the only method Herald accepts, and Herald takes the client secret either in a header or in the body, so Grafana's `auth_style` needs no setting.

A user who presses the button is sent to Herald's page, which shows a challenge as a QR code and a link to the wallet Herald is configured with (`ARCHON_HERALD_WALLET_URL`). Their wallet answers it, Herald's page sends the browser back to Grafana with a code, and Grafana exchanges the code for an ID token whose subject is the user's DID. Grafana takes the login from `sub`, as configured, and the display name from `name`, which is the user's Herald name, or their DID if they have none.

Signing in proves which DID the user controls, not that they may use the app: without the last two settings, Grafana gives every DID that signs in its default role, so anyone with a wallet would be let in. The role expression gives `Viewer` to the DIDs listed and nothing to any other, and `ROLE_ATTRIBUTE_STRICT` refuses a sign-in that gets no role. A role can come from the expression too (`'Admin'` for some DIDs, `'Viewer'` for others), and to admit members of a group or holders of a credential instead of a fixed list, the app needs code of its own, as the community above has. Herald's tokens state an `email` only where Herald delivers mail to that address itself: `<name>@<domain>` for a user with a Herald name, while its email bridge is on. Grafana 10.4 refuses a sign-in that has no email address, so the email setting falls back to the DID, which Grafana then keeps as the user's email; do not configure Grafana to find users by email or send mail to it.


## A members-only vote

A poll (chapter 7) lets a club vote without a server of its own: the members vote from their own wallets, and the club's organiser counts. Here the club keeps its members in a group, and a vote's voters are the members when the vote opens. The organiser is a member who runs the vote on a wallet of their own, because creating a poll, changing its voters, counting and publishing act as the wallet's current identity. Recording a ballot names the organiser, and the poll's changes take turns, since each reads the poll's vault and writes a new version of it.

A member votes with `votePoll`, which makes the ballot an asset of the member's, encrypted to the organiser and the member, and `sendBallot`, which sends the organiser a notice naming it. The organiser records it with `updatePoll`. The example passes each ballot straight to the organiser; a running organiser finds them in its notices instead, since `refreshNotices({ identity })` records every ballot it finds (chapter 8). Anyone who is not a voter is refused twice: their wallet cannot decrypt the poll, so `votePoll` fails before a ballot exists, and `updatePoll` refuses a ballot whose author, the identity that created it, is not a voter, and a ballot that was ever controlled by anyone else, since an asset can be transferred to any identity. A member who votes again replaces their ballot, because the poll files ballots by voter. A member who leaves the club is taken off the poll with `removePollVoter`, which also gives the poll a new key, so they cannot read ballots or results added later, and a ballot they cast no longer counts, since the count covers only current voters; a member who joins after the vote opened is not a voter unless the organiser adds them.

```ts
import type Keymaster from '@didcid/keymaster';
import type { Book } from '../../../../../lib/book.js';

// A club's election: the club keeps its members in a group, and a vote is a
// poll whose voters are the members when it opens. The organiser, a member
// who runs the vote, creates the poll from their wallet, records the ballots
// members send them and publishes the result.
//
// The organiser's wallet is the vote's own: creating a poll, adding and
// removing voters, counting and publishing act as the wallet's current
// identity, which must be the organiser's.
export class ClubVote {
    private constructor(
        private readonly keymaster: Keymaster,
        private readonly organiser: string,
        readonly poll: string,
    ) {}

    // Opens a vote for everyone in the members group at this moment. The
    // organiser is not added: a poll's owner is always one of its voters.
    static async open(keymaster: Keymaster, organiser: string, members: string, question: string, options: string[], deadline: Date): Promise<ClubVote> {
        const self = (await keymaster.fetchIdInfo(organiser)).did;
        // The organiser votes too, so only a member may open the vote.
        const group = await keymaster.getGroup(members);
        if (!group) {
            throw new Error(`no group ${members}`);
        }
        if (!group.members.includes(self)) {
            throw new Error('only a member can open a vote');
        }

        const poll = await keymaster.createPoll({
            version: 2,
            name: 'club-vote',
            description: question,
            options,
            deadline: deadline.toISOString(),
        }, { controller: organiser });

        for (const member of group.members) {
            if (member !== self) {
                await keymaster.addPollVoter(poll, member);
            }
        }

        return new ClubVote(keymaster, organiser, poll);
    }

    // Changes to the poll take turns: each reads the poll's vault and writes
    // a new version of it, and one must not write over another's.
    private turn: Promise<unknown> = Promise.resolve();
    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const next = this.turn.then(work);
        this.turn = next.catch(() => undefined);
        return next;
    }

    // Records a ballot a member sent. updatePoll takes the ballot's voter
    // from the identity that created it, refuses a ballot that was ever
    // controlled by anyone else, from anyone who is not a voter, and any
    // ballot after the deadline, and counts the version it records. A second
    // ballot from the same voter replaces the first.
    // updatePoll records a ballot in the poll the ballot names, so the vote
    // first checks that it is this poll.
    record(ballot: string): Promise<boolean> {
        return this.inTurn(async () => {
            if ((await this.keymaster.viewBallot(ballot)).poll !== this.poll) {
                throw new Error('the ballot is for another poll');
            }
            return this.keymaster.updatePoll(ballot, this.organiser);
        });
    }

    // A member who leaves the club before the vote closes. removePollVoter
    // also gives the poll a new key, so they cannot read ballots or results
    // added afterwards, and a ballot they cast no longer counts.
    leave(member: string): Promise<boolean> {
        return this.inTurn(() => this.keymaster.removePollVoter(this.poll, member));
    }

    // What the organiser can see at any time, before the deadline too.
    running() {
        return this.keymaster.viewPoll(this.poll);
    }

    // Once the vote is final, at the deadline or when every voter and the
    // organiser have voted, writes the count into the poll for the voters,
    // without who voted how.
    publish(): Promise<boolean> {
        return this.inTurn(() => this.keymaster.publishPoll(this.poll));
    }
}

// A member votes from their own wallet: the ballot is an asset of theirs,
// encrypted to the organiser and to them, and a notice tells the organiser
// where it is.
async function vote(wallet: Keymaster, poll: string, choice: number): Promise<string> {
    const ballot = await wallet.votePoll(poll, choice);
    await wallet.sendBallot(ballot, poll);
    return ballot;
}

const refused = (attempt: Promise<unknown>) => attempt.then(() => 'accepted', (error: Error) => `refused (${error.message})`);

export default async function clubVote({ keymaster, newKeymaster, log }: Book) {
    const organiser = 'Erin';
    const erin = await keymaster.createId(organiser);
    const members = await keymaster.createGroup('Garden Club members', { controller: organiser });

    const people = new Map<string, { wallet: Keymaster, did: string }>([['Erin', { wallet: keymaster, did: erin }]]);
    for (const name of ['Alice', 'Bob', 'Carol', 'Mallory']) {
        const wallet = await newKeymaster();
        people.set(name, { wallet, did: await wallet.createId(name) });
    }
    const person = (name: string) => people.get(name)!;
    for (const name of ['Erin', 'Alice', 'Bob', 'Carol']) {
        await keymaster.addGroupMember(members, person(name).did);
    }

    const deadline = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const election = await ClubVote.open(keymaster, organiser, members, 'Who should chair the club next year?', ['Alice', 'Bob'], deadline);

    await election.record(await vote(person('Alice').wallet, election.poll, 1));
    await election.record(await vote(person('Bob').wallet, election.poll, 2));
    await election.record(await vote(person('Carol').wallet, election.poll, 2));
    // Carol changes her mind; her second ballot replaces the first.
    await election.record(await vote(person('Carol').wallet, election.poll, 1));

    // Mallory is not a member: her wallet cannot even read the poll.
    log('Mallory votes:', await refused(vote(person('Mallory').wallet, election.poll, 2)));

    // The organiser sees every ballot with its voter while the vote is open.
    const name = (did: string) => [...people].find(([, p]) => p.did === did)?.[0] ?? did;
    let running = await election.running();
    log('Erin sees, before she has voted:', running.results!.ballots!.map(b => `${name(b.voter)} for ${b.option}`));
    log('Votes:', running.results!.votes, 'final:', running.results!.final);

    // Erin votes too, which makes the vote final before its deadline.
    await election.record(await vote(keymaster, election.poll, 1));
    running = await election.running();
    log('After Erin votes, final:', running.results!.final);

    await election.publish();
    const alices = await person('Alice').wallet.viewPoll(election.poll);
    log('Alice reads the result:', alices.results!.tally.map(entry => `${entry.option}: ${entry.count}`).join(', '));
    log('Alice reads who voted how:', alices.results!.ballots !== undefined);
}
```

*`worked-examples/vote/vote.ts`*

Output:

```text
Mallory votes: refused (Invalid parameter: pollId)
Erin sees, before she has voted: [
  "Alice for Alice",
  "Bob for Bob",
  "Carol for Alice"
]
Votes: {
  "eligible": 4,
  "received": 3,
  "pending": 1
} final: false
After Erin votes, final: true
Alice reads the result: spoil: 0, Alice: 3, Bob: 1
Alice reads who voted how: false
```

In Python:

```py
import asyncio
from datetime import datetime, timedelta, timezone
from typing import Any, Awaitable

from keymaster import Keymaster

from book import Book, run


# A club's election: the club keeps its members in a group, and a vote is a
# poll whose voters are the members when it opens. The organiser, a member
# who runs the vote, creates the poll from their wallet, records the ballots
# members send them and publishes the result.
#
# The organiser's wallet is the vote's own: creating a poll, adding and
# removing voters, counting and publishing act as the wallet's current
# identity, which must be the organiser's.
class ClubVote:
    def __init__(self, keymaster: Keymaster, organiser: str, poll: str) -> None:
        self.keymaster = keymaster
        self.organiser = organiser
        self.poll = poll
        # Changes to the poll take turns: each reads the poll's vault and
        # writes a new version of it, and one must not write over another's.
        self.turn = asyncio.Lock()

    # Opens a vote for everyone in the members group at this moment. The
    # organiser is not added: a poll's owner is always one of its voters.
    @classmethod
    async def open(cls, keymaster: Keymaster, organiser: str, members: str, question: str, options: list[str], deadline: datetime) -> "ClubVote":
        me = (await keymaster.fetch_id_info(organiser))["did"]
        # The organiser votes too, so only a member may open the vote.
        group = await keymaster.get_group(members)
        if not group:
            raise ValueError(f"no group {members}")
        if me not in group["members"]:
            raise ValueError("only a member can open a vote")

        poll = await keymaster.create_poll({
            "version": 2,
            "name": "club-vote",
            "description": question,
            "options": options,
            "deadline": deadline.isoformat().replace("+00:00", "Z"),
        }, {"controller": organiser})

        for member in group["members"]:
            if member != me:
                await keymaster.add_poll_voter(poll, member)

        return cls(keymaster, organiser, poll)

    # Records a ballot a member sent. update_poll takes the ballot's voter
    # from the identity that created it, refuses a ballot that was ever
    # controlled by anyone else, from anyone who is not a voter, and any
    # ballot after the deadline, and counts the version it records. A second
    # ballot from the same voter replaces the first. update_poll records a
    # ballot in the poll the ballot names, so the vote first checks that it
    # is this poll.
    async def record(self, ballot: str) -> bool:
        async with self.turn:
            if (await self.keymaster.view_ballot(ballot))["poll"] != self.poll:
                raise ValueError("the ballot is for another poll")
            return await self.keymaster.update_poll(ballot, self.organiser)

    # A member who leaves the club before the vote closes. remove_poll_voter
    # also gives the poll a new key, so they cannot read ballots or results
    # added afterwards, and a ballot they cast no longer counts.
    async def leave(self, member: str) -> bool:
        async with self.turn:
            return await self.keymaster.remove_poll_voter(self.poll, member)

    # What the organiser can see at any time, before the deadline too.
    async def running(self) -> dict[str, Any]:
        return await self.keymaster.view_poll(self.poll)

    # Once the vote is final, at the deadline or when every voter and the
    # organiser have voted, writes the count into the poll for the voters,
    # without who voted how.
    async def publish(self) -> bool:
        async with self.turn:
            return await self.keymaster.publish_poll(self.poll)


# A member votes from their own wallet: the ballot is an asset of theirs,
# encrypted to the organiser and to them, and a notice tells the organiser
# where it is.
async def vote(wallet: Keymaster, poll: str, choice: int) -> str:
    ballot = await wallet.vote_poll(poll, choice)
    await wallet.send_ballot(ballot, poll)
    return ballot


async def refused(attempt: Awaitable[Any]) -> str:
    try:
        await attempt
        return "accepted"
    except Exception as error:
        return f"refused ({error})"


async def club_vote(book: Book) -> None:
    keymaster, log = book.keymaster, book.log
    organiser = "Erin"
    erin = await keymaster.create_id(organiser)
    members = await keymaster.create_group("Garden Club members", {"controller": organiser})

    people: dict[str, dict[str, Any]] = {"Erin": {"wallet": keymaster, "did": erin}}
    for name in ("Alice", "Bob", "Carol", "Mallory"):
        wallet = await book.new_keymaster()
        people[name] = {"wallet": wallet, "did": await wallet.create_id(name)}
    for name in ("Erin", "Alice", "Bob", "Carol"):
        await keymaster.add_group_member(members, people[name]["did"])

    deadline = datetime.now(timezone.utc) + timedelta(days=7)
    election = await ClubVote.open(keymaster, organiser, members, "Who should chair the club next year?", ["Alice", "Bob"], deadline)

    await election.record(await vote(people["Alice"]["wallet"], election.poll, 1))
    await election.record(await vote(people["Bob"]["wallet"], election.poll, 2))
    await election.record(await vote(people["Carol"]["wallet"], election.poll, 2))
    # Carol changes her mind; her second ballot replaces the first.
    await election.record(await vote(people["Carol"]["wallet"], election.poll, 1))

    # Mallory is not a member: her wallet cannot even read the poll.
    log("Mallory votes:", await refused(vote(people["Mallory"]["wallet"], election.poll, 2)))

    # The organiser sees every ballot with its voter while the vote is open.
    def name_of(did: str) -> str:
        return next((name for name, person in people.items() if person["did"] == did), did)

    running = await election.running()
    log("Erin sees, before she has voted:", [f"{name_of(b['voter'])} for {b['option']}" for b in running["results"]["ballots"]])
    log("Votes:", running["results"]["votes"], "final:", running["results"]["final"])

    # Erin votes too, which makes the vote final before its deadline.
    await election.record(await vote(keymaster, election.poll, 1))
    running = await election.running()
    log("After Erin votes, final:", running["results"]["final"])

    await election.publish()
    alices = await people["Alice"]["wallet"].view_poll(election.poll)
    log("Alice reads the result:", ", ".join(f"{entry['option']}: {entry['count']}" for entry in alices["results"]["tally"]))
    log("Alice reads who voted how:", "ballots" in alices["results"])


run(club_vote)
```

*`worked-examples/vote/vote.py`*

Output:

```text
Mallory votes: refused (Invalid parameter: pollId)
Erin sees, before she has voted: [
  "Alice for Alice",
  "Bob for Bob",
  "Carol for Alice"
]
Votes: {
  "eligible": 4,
  "received": 3,
  "pending": 1
} final: false
After Erin votes, final: true
Alice reads the result: spoil: 0, Alice: 3, Bob: 1
Alice reads who voted how: false
```

A poll's owner is always one of its voters, so the vote is final when every voter and the organiser have voted, or at the deadline, and `publishPoll` refuses before then. The deadline is checked by the voter's Keymaster in `votePoll` and by the organiser's in `updatePoll`, each against its own clock; nothing on the node enforces it.

What the poll keeps private, and from whom, decides what kind of election it can run:

- Other members and other nodes cannot read a ballot. Members can see which voters have voted, because the poll files ballots by voter, and once the result is published they see the count, without who voted how.
- The organiser sees every ballot with its voter, at any time, before the deadline too. A poll is not a secret ballot with respect to its organiser.
- The organiser alone decides which ballots are recorded, and members cannot check the count against the ballots. The published result is the organiser's statement.

So a poll suits a vote where the members trust the organiser with both their votes and the count, such as a club choosing a date or a chair. Where they do not, the organiser can publish with `{ reveal: true }`, so that each voter can check their own vote in the result, at the cost of every member seeing who voted how; an election that needs votes secret from everyone, and a count anyone can check, needs a protocol built for that, which polls are not.

The example keeps the vote in memory. A production organiser stores the poll's DID, records ballots from its notices as they arrive, and publishes once the vote is final.

## A secure messaging app

A messenger built on Archon needs no messaging server. Each user runs the app on their own wallet, on their own device, and the app talks only to a node: a message is a dmail (chapter 8), a vault on the node that only its sender and recipients can read, and a notice tells each recipient's wallet where to find it. The messenger uses dmail rather than DIDComm because dmail needs nothing but a node, while DIDComm needs a relay and a recipient that has published an endpoint; a dmail also waits on the node for a recipient who is offline, which is what a messenger needs most. DIDComm is the choice for an app whose users are reached through DIDComm software outside Archon (chapter 8, "Which one to use").

A contact is a DID saved under a name in the wallet with `addAlias`. A user can give the DID itself, read from a QR code or a link, or an address `name@domain`, which `checkAddress` looks up by asking the domain (chapter 5). The address belongs to the DID only because the domain says so, so the app shows the DID beside the name and keeps the DID, never the address (chapter 14). The example below adds a contact by DID, since an address needs a domain that answers over HTTPS.

A group chat is a group (chapter 7) owned by whoever starts it, whose members are the chat's members. A dmail cannot name a group, so a message to a chat is one dmail to everyone in the group when it is sent, and its subject names the chat. That is also how someone removed from a chat stops receiving it: the chat's owner removes them from the group, and every later message is encrypted to the members left. Each member reads the group from their own node, so a member whose node has not yet received the owner's change still sends to the old list: on `hyperswarm` that takes seconds, and until it arrives the removed member can receive what that member says. Only the owner's own sends are sure to leave the removed member out at once, so a chat that needs that has members pass their messages to the owner, who sends them on. They keep the messages they received before, which are separate dmails they can still read. Anyone can write a chat's DID in a subject, so the app shows a message in the chat only when its author is in the chat now, and otherwise as a message to the user alone. The author is the dmail's controller at its first version, as with a challenge's response (chapter 5), since a dmail can be transferred like any asset.

```ts
import type Keymaster from '@didcid/keymaster';
import type { Book } from '../../../../../lib/book.js';

// A messenger: each user runs it on their own wallet, on their own device,
// and it talks only to a node. There is no messaging server. A message is a
// dmail (chapter 8), a vault on the node encrypted to its sender and its
// recipients, and a notice tells each recipient's wallet where to find it.
export class Messenger {
    private constructor(
        private readonly keymaster: Keymaster,
        private readonly name: string,
        readonly did: string,
    ) {}

    static async create(keymaster: Keymaster, name: string): Promise<Messenger> {
        return new Messenger(keymaster, name, await keymaster.createId(name));
    }

    // Changes to a chat take turns, and so does reading who is in it to send
    // a message: each change reads the group and writes a new version of it,
    // and one must not write over another's or send to a list that is being
    // changed.
    private turn: Promise<unknown> = Promise.resolve();
    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const next = this.turn.then(work);
        this.turn = next.catch(() => undefined);
        return next;
    }

    // Saves a contact under a name in the wallet, from a DID or from an
    // address `name@domain`. An address belongs to a DID only when its domain
    // says so, which checkAddress asks over HTTPS (chapter 5).
    async addContact(name: string, didOrAddress: string): Promise<string> {
        let did = didOrAddress;
        if (!did.startsWith('did:')) {
            const found = await this.keymaster.checkAddress(did);
            if (found.status !== 'claimed' || !found.did) {
                throw new Error(`${didOrAddress} names no DID`);
            }
            did = found.did;
        }
        await this.keymaster.addAlias(name, did);
        return did;
    }

    // Sends a message to one or more identities, named by DID or contact.
    async send(to: string[], subject: string, body: string): Promise<string> {
        const message = await this.keymaster.createDmail({ to, subject, body }, { controller: this.name });
        await this.keymaster.sendDmail(message, { identity: this.name });
        return message;
    }

    // Starts a group chat: a group of this identity's, whose members are the
    // chat's members, its owner included. Only the owner can change it.
    startChat(name: string, members: string[]): Promise<string> {
        return this.inTurn(async () => {
            const chat = await this.keymaster.createGroup(name, { controller: this.name });
            for (const member of [this.did, ...members]) {
                if (!await this.keymaster.addGroupMember(chat, member)) {
                    throw new Error(`could not add ${member} to the chat`);
                }
            }
            return chat;
        });
    }

    removeFromChat(chat: string, member: string): Promise<void> {
        return this.inTurn(async () => {
            if (!await this.keymaster.removeGroupMember(chat, member)) {
                throw new Error(`could not remove ${member} from the chat`);
            }
        });
    }

    // Sends a message to a group chat: one dmail to everyone in the group
    // now, apart from the sender. A dmail cannot name a group, and naming the
    // members at the time of sending is what keeps someone removed from the
    // chat from receiving what is said after.
    say(chat: string, body: string): Promise<string> {
        return this.inTurn(async () => {
            const group = await this.keymaster.getGroup(chat);
            if (!group) {
                throw new Error(`no chat ${chat}`);
            }
            if (!group.members.includes(this.did)) {
                throw new Error('not in the chat');
            }
            return this.send(group.members.filter(member => member !== this.did), `chat ${chat}`, body);
        });
    }

    // Collects what arrived since the last check and returns every message
    // in the inbox, in the order the wallet filed them. A message waits on the node while the
    // recipient is offline, and its notice for seven days.
    async inbox(): Promise<{ did: string, from: string, chat?: string, body: string }[]> {
        await this.keymaster.refreshNotices({ identity: this.name });
        const dmail = await this.keymaster.listDmail({ identity: this.name });
        const received = [];

        for (const [did, item] of Object.entries(dmail)) {
            if (!item.tags.includes('inbox')) {
                continue;
            }
            // The author is whoever created the message: listDmail names the
            // dmail's current controller, which a transfer could change.
            const first = await this.keymaster.resolveDID(did, { versionSequence: 1 });
            const from = first.didDocument?.controller ?? '';
            // Anyone can write a chat's DID in a subject, so a message is
            // shown in a chat only when its author is in the chat now, and
            // otherwise as a message to this user alone.
            const named = /^chat (did:\S+)$/.exec(item.message.subject)?.[1];
            const chat = named && (await this.inChat(named, from)) ? named : undefined;
            received.push({ did, from, chat, body: item.message.body });
        }
        return received;
    }

    private async inChat(chat: string, did: string): Promise<boolean> {
        return !!(await this.keymaster.getGroup(chat))?.members.includes(did);
    }
}

export default async function messaging({ newKeymaster, gatekeeper, log }: Book) {
    const alice = await Messenger.create(await newKeymaster(), 'Alice');
    const bob = await Messenger.create(await newKeymaster(), 'Bob');
    const carolsWallet = await newKeymaster();
    const carol = await Messenger.create(carolsWallet, 'Carol');
    const names = new Map([[alice.did, 'Alice'], [bob.did, 'Bob'], [carol.did, 'Carol']]);
    const show = async (who: Messenger) => (await who.inbox()).map(message =>
        `${names.get(message.from)}${message.chat ? ' in the chat' : ''}: ${message.body}`);

    // Alice saves Bob as a contact by his DID, and writes to him by name.
    await alice.addContact('Bob', bob.did);
    await alice.send(['Bob'], 'Saturday', 'Are you coming to the garden on Saturday?');

    // Bob is offline. Alice starts a chat with Bob and Carol and says
    // something there while he is away.
    const chat = await alice.startChat('garden', [bob.did, carol.did]);
    await alice.say(chat, 'The shed key is under the blue pot.');

    // Bob comes back and finds both messages waiting.
    log('Bob reads:', await show(bob));
    await bob.say(chat, 'Thanks, I will bring the seedlings.');
    log('Carol reads:', await show(carol));

    // Alice removes Carol from the chat. What is said afterwards is sent to
    // the members left, so Carol does not receive it.
    await alice.removeFromChat(chat, carol.did);
    const later = await bob.say(chat, 'Moving the hives on Friday.');
    log('Alice reads:', await show(alice));
    log('Carol reads:', await show(carol));

    // Carol cannot read it either, even knowing its DID.
    try {
        await carolsWallet.getDmailMessage(later);
        log('Carol reads the later message');
    }
    catch (error) {
        log('Carol cannot read the later message:', (error as Error).message);
    }

    // What anyone reading the node sees of a message: its sender, and a
    // notice that names its recipients. The words stay encrypted.
    const doc = await gatekeeper.resolveDID(later);
    log('Sender of the later message is Bob:', doc.didDocument?.controller === bob.did);
    log('The chat\'s members are public:', ((await gatekeeper.resolveDID(chat)).didDocumentData as { group: { members: string[] } }).group.members.map(did => names.get(did)));
}
```

*`worked-examples/messaging/messaging.ts`*

Output:

```text
Bob reads: [
  "Alice: Are you coming to the garden on Saturday?",
  "Alice in the chat: The shed key is under the blue pot."
]
Carol reads: [
  "Alice in the chat: The shed key is under the blue pot.",
  "Bob in the chat: Thanks, I will bring the seedlings."
]
Alice reads: [
  "Bob in the chat: Thanks, I will bring the seedlings.",
  "Bob in the chat: Moving the hives on Friday."
]
Carol reads: [
  "Alice in the chat: The shed key is under the blue pot.",
  "Bob in the chat: Thanks, I will bring the seedlings."
]
Carol cannot read the later message: Keymaster: No access to vault
Sender of the later message is Bob: true
The chat's members are public: [
  "Alice",
  "Bob"
]
```

A recipient who is offline finds their messages when the app next calls `refreshNotices`, which the app does when it starts and then from time to time. The dmail stays on the node for as long as its vault exists, but its notice expires after seven days and is shared between nodes on a best-effort basis, so a production app also lets a user ask a contact to send again, or the sender sends a new notice for a dmail that was not answered. Nothing tells the sender that a message arrived or was read; an app that shows that sends a receipt as another message.

What the messenger keeps private, and from whom:

- There is no app server, so nothing in between holds messages, contacts or keys. The wallet holds the user's keys and contacts, and backs them up as chapter 3 describes.
- The node, and anyone who reads it, cannot read a message: its text and its list of recipients are encrypted to the vault's key, which only the sender and the recipients hold.
- The node, and anyone who reads it, can see who wrote to whom and when: the dmail's creator is the sender, the notice names the recipients, and each version has a time. A group is a public asset, so a chat's members and owner are public too. An app that must hide who talks to whom from anyone reading a node can use DIDComm with `{ anoncrypt: true }` (chapter 8): then only the relay sees envelopes, and an envelope names the recipient's key and not the sender's, so the recipient learns who sent it only from what the message says.
- There is no forward secrecy. A message is encrypted to keys derived from each user's recovery phrase, so anyone who obtains a user's phrase can read every message the user could read, past and future. A messenger that needs forward secrecy, as Signal provides, needs keys that change with each conversation, which dmail does not have.

The example keeps the chat's DID in memory. A production app stores its users' chats and contacts in the wallet, as aliases, so that they survive a restart and travel with the wallet's backup.

## An exchange with an age check

An exchange sells items that users own: each item is an asset, and selling it transfers the asset to the buyer with `transferAsset`, as the provenance record above passes an item from hand to hand. Some items may be bought only by adults, and the buyer proves it with a credential (chapter 6) from an issuer the exchange trusts to check ages.

Only an asset's controller can transfer it: `transferAsset` writes a new version of the asset, which the node accepts only when it is signed by the controller of the version before. So an exchange that is to deliver what it sells has to hold it. Here the seller transfers an item to the exchange, waits for the transfer to be anchored, and then lists it, and the exchange transfers it to the buyer once it has been paid, or back to the seller who withdraws it. The exchange knows who the seller is from the item's history (`resolveVersions`): the controller of the version before the transfer to the exchange signed that transfer. Listing, withdrawing and buying each start with an answer to a challenge of the exchange's (chapter 5), so the exchange knows who is asking, and it lists an item only for the identity that transferred it and returns it only to that identity. Each challenge is for one action on one item, and for listing or buying at one price, which its `description` states so that the user's wallet shows what they agree to; the exchange refuses an answer for anything else, and a buyer's answer for a listing that has changed since. Each comes with a secret, as in the community above.

The items are on a chain registry (`BTC:mainnet` here), and the exchange counts an item as its own only once the transfer to it is anchored. Until then the transfer can still be replaced: a seller who signed a second transfer of the same version can release it, and of two competing successors that neither is anchored, every node keeps the one with the lower operation CID (chapter 1), so the item could go to the seller's accomplice after the sale. `confirmed` is not enough to rule this out on a registry that does not anchor, where an unanchored version can be reported as confirmed; the anchoring block, `timestamp.upperBound`, is. The exchange's own transfers to buyers and back to sellers need no wait, since the exchange signs nothing competing; a buyer who wants the same certainty waits for the transfer to them to be anchored. The example anchors its transfers itself with `anchor` from [`node.ts`](source/examples/publishing/node.ts), as the publishing site does.

The age credential says only `over18: true`, and nothing else about its subject. A holder presents a credential whole, with every claim in it: Keymaster has no way to show some claims of a credential and hide the rest. So the issuer, which checks a birth date, puts only the answer in the credential, and the exchange learns that the issuer found the buyer over 18, never the date. The challenge for an item for adults asks for a credential of that schema from the issuers the exchange trusts, and `verifyResponse` matches only when the buyer presents one that is valid and not revoked. It does not check the credential's dates or what it says, so the exchange checks that the credential is about the buyer, says `over18: true`, and is in force now.

The exchange takes the listing off before it awaits the payment, so two buyers at once cannot both pay for one item, and puts it back if the payment is refused. A payment whose outcome is not known, as after a timeout, keeps the item off sale, so that it cannot be sold twice, until `settle` asks the payment's outcome again by the reference the exchange gave it, and sells or relists the item. An item owed or unsettled cannot be listed again. Listing, withdrawing, buying, settling and delivering take turns, because each reads what the exchange holds and changes it across awaits. Once paid, the item is owed to the buyer, and the exchange transfers it. Payment and transfer are not one step, and either can fail; the order makes the failure safe. A payment refused transfers nothing. A transfer that fails after the payment leaves the item with the exchange, where nobody else can move it now that the transfer to the exchange is anchored, so the exchange tries again; trying again after a transfer that did happen changes nothing, because `transferAsset` returns true when the asset already has that controller. The example is paid from a ledger so that it runs without a mint; a real exchange takes ecash with `receiveCashu` or a Lightning payment (chapter 9), as the paid API above does. A seller who withdraws an item is owed it back in the same way, so a transfer back that fails is tried again too. A real exchange stores what is owed, what is unsettled and what each seller is paid, since a restart would otherwise lose them.

```ts
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type Keymaster from '@didcid/keymaster';
import type { GatekeeperInterface } from '@didcid/clients/gatekeeper-types';
import type { Book } from '../../../../../lib/book.js';
import { anchor } from '../../publishing/node.js';

// How the exchange is paid. A real exchange takes ecash with receiveCashu or
// a Lightning payment (chapter 9), as the paid API does; the example passes
// in a ledger so that it runs without a mint.
export interface Payments {
    // Takes the amount from the buyer, once for each reference. 'refused'
    // means nothing was taken; a throw means the outcome is not known, as
    // after a timeout.
    take(from: string, amount: number, reference: string): Promise<'paid' | 'refused'>;
    // What became of the payment with that reference, or a throw while that
    // is still not known.
    outcome(reference: string): Promise<'paid' | 'refused'>;
}

export interface Listing {
    item: string;
    seller: string;
    price: number;
    adultsOnly: boolean;
}

// What an answer to one of the exchange's challenges is for: one action, on
// one item, and for buying or listing, at one price.
export type Terms =
    | { action: 'offer', item: string, price: number, adultsOnly: boolean }
    | { action: 'buy', item: string, price: number, adultsOnly: boolean }
    | { action: 'withdraw', item: string };

// The chain that items are held on. Until a transfer is anchored, a competing
// transfer signed by the same controller can replace it, so the exchange
// counts an item as its own only once the transfer to it is anchored.
export const REGISTRY = 'BTC:mainnet';

const NAME = 'Exchange';
const LIFETIME = 10 * 60 * 1000;
const AGE_REFUSED = 'this item is for adults: show a credential that you are over 18';

// An exchange that holds what it sells. A seller transfers an item, an asset
// on a chain registry, to the exchange, and lists it once the transfer is
// anchored; the exchange transfers it to whoever buys it, or back to the
// seller who withdraws it. Only an asset's controller can transfer it, so
// holding the items is what lets the exchange deliver one once it has been
// paid, without waiting on the seller.
export class Exchange {
    private readonly listings = new Map<string, Listing>();
    // Challenges this exchange gave out and has not seen answered, each with
    // what it is for, the secret given to whoever asked for it, and for
    // buying, the listing it was given for.
    private readonly asked = new Map<string, { expires: number, secret: string, terms: Terms, listing?: Listing }>();
    // Items owed and not yet transferred: to a buyer who paid, or back to a
    // seller who withdrew.
    private readonly owed = new Map<string, string>();
    // Items whose payment has an unknown outcome, kept off sale until it is
    // settled.
    private readonly unsettled = new Map<string, { listing: Listing, buyer: string, reference: string }>();
    // What the exchange owes each seller for what it sold.
    private readonly payouts = new Map<string, number>();

    private constructor(
        private readonly keymaster: Keymaster,
        private readonly gatekeeper: GatekeeperInterface,
        private readonly payments: Payments,
        // The credential that proves a buyer's age: its schema, and the
        // issuers whose word the exchange takes for it.
        private readonly age: { schema: string, issuers: string[] },
        readonly did: string,
    ) {}

    // Listing, withdrawing, buying, settling and delivering take turns: each
    // reads what the exchange holds and changes it, across awaits, and one
    // must not act on what another is changing. A busy exchange takes turns
    // per item instead, so that a slow payment holds up only its own item.
    private turn: Promise<unknown> = Promise.resolve();
    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const next = this.turn.then(work);
        this.turn = next.catch(() => undefined);
        return next;
    }

    static async create(keymaster: Keymaster, gatekeeper: GatekeeperInterface, payments: Payments, age: { schema: string, issuers: string[] }): Promise<Exchange> {
        return new Exchange(keymaster, gatekeeper, payments, age, await keymaster.createId(NAME));
    }

    // Copies, so that a caller cannot change a listing.
    list(): Listing[] {
        return [...this.listings.values()].map(listing => ({ ...listing }));
    }

    payoutOf(seller: string): number {
        return this.payouts.get(seller) ?? 0;
    }

    owedCount(): number {
        return this.owed.size;
    }

    unsettledCount(): number {
        return this.unsettled.size;
    }

    // A challenge to answer before listing, withdrawing or buying, for that
    // action on that item and at that price alone, which its description
    // states so that the user's wallet shows what they are agreeing to. A
    // challenge to buy is at the item's price now, and one for an item for
    // adults asks for a credential of the age schema from an issuer the
    // exchange trusts. It comes with a secret for whoever asked for it: the
    // response is an asset on the node, so anyone can read its DID, and only
    // the secret shows that the one acting is the one who asked.
    async challenge(request: { action: 'offer', item: string, price: number, adultsOnly?: boolean } | { action: 'buy' | 'withdraw', item: string }): Promise<{ challenge: string, secret: string }> {
        let terms: Terms;
        let listing: Listing | undefined;
        if (request.action === 'offer') {
            if (!Number.isSafeInteger(request.price) || request.price <= 0) {
                throw new Error('a price is a whole number of sats above 0');
            }
            terms = { action: 'offer', item: request.item, price: request.price, adultsOnly: request.adultsOnly ?? false };
        } else if (request.action === 'buy') {
            listing = this.listings.get(request.item);
            if (!listing) {
                throw new Error('not for sale');
            }
            terms = { action: 'buy', item: listing.item, price: listing.price, adultsOnly: listing.adultsOnly };
        } else {
            terms = { action: 'withdraw', item: request.item };
        }
        let description = `Withdraw ${terms.item}`;
        if (terms.action === 'offer') {
            description = `List ${terms.item} for ${terms.price} sats${terms.adultsOnly ? ', for adults only' : ''}`;
        } else if (terms.action === 'buy') {
            description = `Buy ${terms.item} for ${terms.price} sats`;
        }

        const now = Date.now();
        for (const [old, { expires }] of this.asked) {
            if (expires <= now) this.asked.delete(old);
        }
        const expires = now + LIFETIME;
        const ofAge = terms.action === 'buy' && terms.adultsOnly;
        const challenge = await this.keymaster.createChallenge(
            { description, ...(ofAge && { credentials: [{ schema: this.age.schema, issuers: this.age.issuers }] }) },
            { controller: NAME, validUntil: new Date(expires).toISOString() });
        const secret = randomBytes(32).toString('base64url');
        this.asked.set(challenge, { expires, secret, terms, listing });
        return { challenge, secret };
    }

    // Checks an answer to one of this exchange's challenges, once, with the
    // secret given with it, and returns who answered, what the answer is for
    // and the credentials they presented.
    private async answer(response: string, secret: string): Promise<{ responder: string, terms: Terms, listing?: Listing, vps: unknown[] }> {
        const verified = await this.keymaster.verifyResponse(response, { identity: NAME });
        const asked = this.asked.get(verified.challenge);
        if (!verified.responder || !asked || asked.expires <= Date.now() || !sameSecret(asked.secret, secret) || !this.asked.delete(verified.challenge)) {
            throw new Error('not an answer to a challenge of this exchange');
        }
        if (!verified.match) {
            throw new Error(asked.terms.action === 'buy' && asked.terms.adultsOnly ? AGE_REFUSED : 'the answer does not meet the challenge');
        }
        return { responder: verified.responder, terms: asked.terms, listing: asked.listing, vps: verified.vps ?? [] };
    }

    // Who transferred an item to the exchange: the controller of the version
    // before the item's latest, which signed the transfer. Null unless the
    // exchange holds the item and received it in its latest version, on the
    // chain registry. A transfer that no block has anchored yet has no upper
    // bound, and the exchange does not count it, because a competing
    // transfer from the same version could still replace it.
    private async sellerOf(item: string): Promise<string | null> {
        const [versions] = await this.gatekeeper.resolveVersions([item]);
        const latest = versions.at(-1);
        const before = versions.at(-2);
        if (latest?.didDocumentRegistration?.type !== 'asset' || latest.didDocumentRegistration.registry !== REGISTRY || latest.didDocument?.controller !== this.did) {
            return null;
        }
        if (!latest.didDocumentMetadata?.timestamp?.upperBound) {
            throw new Error('the transfer to the exchange is not anchored yet');
        }
        return before?.didDocument?.controller ?? null;
    }

    // The seller has transferred the item to the exchange, the transfer is
    // anchored, and the seller lists it, with an answer that shows they are
    // the one who transferred it and the price they agreed to.
    async offer(response: string, secret: string): Promise<void> {
        const { responder, terms } = await this.answer(response, secret);
        if (terms.action !== 'offer') {
            throw new Error('this answer is not for listing');
        }
        const { item, price, adultsOnly } = terms;
        await this.inTurn(async () => {
            const seller = await this.sellerOf(item);
            if (!seller || seller !== responder) {
                throw new Error('the exchange does not hold this item for you');
            }
            if (this.listings.has(item) || this.owed.has(item) || this.unsettled.has(item)) {
                throw new Error('already listed or sold');
            }
            this.listings.set(item, { item, seller, price, adultsOnly });
        });
    }

    // The seller takes an item back before it is sold.
    async withdraw(response: string, secret: string): Promise<void> {
        const { responder, terms } = await this.answer(response, secret);
        if (terms.action !== 'withdraw') {
            throw new Error('this answer is not for withdrawing');
        }
        const { item } = terms;
        await this.inTurn(async () => {
            const listing = this.listings.get(item);
            if (!listing || listing.seller !== responder) {
                throw new Error('not your listing');
            }
            // The item is owed back to the seller from now on, and transferred
            // as a sold item is, so a transfer that fails is tried again.
            this.listings.delete(item);
            this.owed.set(item, listing.seller);
            await this.transfer(item);
        });
    }

    // Sells an item to whoever answered the challenge, at the price the
    // challenge stated. verifyResponse checks that a credential matches the
    // schema and an issuer asked for and is not revoked, but not its dates or
    // what it says, so the exchange checks those itself (chapter 6).
    async buy(response: string, secret: string): Promise<void> {
        const { responder, terms, listing: askedFor, vps } = await this.answer(response, secret);
        if (terms.action !== 'buy') {
            throw new Error('this answer is not for buying');
        }
        const { item } = terms;
        await this.inTurn(async () => {
            const listing = this.listings.get(item);
            if (!listing) {
                throw new Error('not for sale');
            }
            // The listing must be the one the challenge was given for: an item
            // withdrawn and listed again, even at the same price, is a new
            // listing.
            if (listing !== askedFor) {
                throw new Error('the listing has changed: ask for a new challenge');
            }
            if (listing.adultsOnly && !this.adult(terms.adultsOnly, vps)) {
                throw new Error(AGE_REFUSED);
            }
            // Only a payment refused puts the item back on sale: one whose
            // outcome is not known keeps it off sale until it is settled, so
            // that it is not sold twice.
            this.listings.delete(item);
            const reference = randomUUID();
            let outcome;
            try {
                outcome = await this.payments.take(responder, listing.price, reference);
            } catch (error) {
                this.unsettled.set(item, { listing, buyer: responder, reference });
                throw error;
            }
            this.record(item, listing, responder, outcome);
            await this.transfer(item);
        });
    }

    // Whether the responder showed a credential of the age schema, from an
    // issuer the exchange trusts, that says they are over 18 and is in force
    // now. verifyResponse keeps only credentials issued to the responder.
    private adult(ofAge: boolean, vps: unknown[]): boolean {
        const now = new Date();
        const shown = vps as { validFrom?: string, validUntil?: string, credentialSubject?: { over18?: unknown } }[];
        return ofAge && shown.some(vc => vc.credentialSubject?.over18 === true &&
            (!vc.validFrom || new Date(vc.validFrom) <= now) &&
            (!vc.validUntil || new Date(vc.validUntil) > now));
    }

    // Asks again what became of a payment whose outcome was not known, by its
    // reference, and sells or relists the item accordingly.
    async settle(item: string): Promise<void> {
        await this.inTurn(async () => {
            const pending = this.unsettled.get(item);
            if (!pending) {
                return;
            }
            const outcome = await this.payments.outcome(pending.reference);
            this.unsettled.delete(item);
            this.record(item, pending.listing, pending.buyer, outcome);
            await this.transfer(item);
        });
    }

    // Puts a refused item back on sale, or records a paid one as owed to its
    // buyer and its price as owed to the seller.
    private record(item: string, listing: Listing, buyer: string, outcome: 'paid' | 'refused'): void {
        if (outcome === 'refused') {
            this.listings.set(item, listing);
            throw new Error('payment refused');
        }
        this.owed.set(item, buyer);
        this.payouts.set(listing.seller, (this.payouts.get(listing.seller) ?? 0) + listing.price);
    }

    // Transfers an item that was paid for. The transfer to the exchange was
    // anchored before the item was listed, so nobody else can move it while
    // the exchange holds it. A transfer that fails is tried again, and a
    // second try after a transfer that did happen changes nothing:
    // transferAsset returns true when the asset already has that controller.
    deliver(item: string): Promise<void> {
        return this.inTurn(() => this.transfer(item));
    }

    private async transfer(item: string): Promise<void> {
        const buyer = this.owed.get(item);
        if (buyer && await this.keymaster.transferAsset(item, buyer)) {
            this.owed.delete(item);
        }
    }
}

// Compares two secrets in a time that does not depend on where they differ.
function sameSecret(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

export default async function exchange({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    // An issuer that checks people's age, for example from an identity
    // document, and issues a credential saying only that they are over 18.
    const issuersWallet = await newKeymaster();
    const issuer = await issuersWallet.createId('Age Check');
    const schema = await issuersWallet.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { over18: { type: 'boolean' } },
        required: ['over18'],
    });

    // The exchange is paid from a ledger in this run.
    const balances = new Map<string, number>();
    const outcomes = new Map<string, 'paid' | 'refused'>();
    const payments: Payments = {
        async take(from, amount, reference) {
            const known = outcomes.get(reference);
            if (known) {
                return known;
            }
            const balance = balances.get(from) ?? 0;
            const outcome = balance < amount ? 'refused' : 'paid';
            if (outcome === 'paid') {
                balances.set(from, balance - amount);
            }
            outcomes.set(reference, outcome);
            return outcome;
        },
        async outcome(reference) {
            const known = outcomes.get(reference);
            if (!known) {
                throw new Error('no such payment');
            }
            return known;
        },
    };
    const market = await Exchange.create(keymaster, gatekeeper, payments, { schema, issuers: [issuer] });

    const carolsWallet = await newKeymaster();
    const carol = await carolsWallet.createId('Carol');
    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');
    balances.set(alice, 100);
    balances.set(bob, 100);
    const names = new Map([[carol, 'Carol'], [alice, 'Alice'], [bob, 'Bob'], [market.did, 'Exchange']]);

    // Each action is answered with a challenge for it alone, and the secret
    // that came with the challenge.
    const answer = async (wallet: Keymaster, request: Parameters<Exchange['challenge']>[0]) => {
        const { challenge, secret } = await market.challenge(request);
        return [await wallet.createResponse(challenge), secret] as const;
    };
    const attempt = (action: Promise<unknown>, done = 'done') => action.then(() => done, (error: Error) => error.message);

    // Carol makes two items on the chain and transfers them to the exchange.
    // She can list them only once the transfers are anchored.
    const print = await carolsWallet.createAsset({ item: 'Print of "Harbour at dawn", 1 of 10' }, { controller: 'Carol', registry: REGISTRY });
    const wine = await carolsWallet.createAsset({ item: 'Voucher for a case of wine' }, { controller: 'Carol', registry: REGISTRY });
    await carolsWallet.transferAsset(print, market.did);
    await carolsWallet.transferAsset(wine, market.did);
    log('Carol lists the print before the block:', await attempt(market.offer(...await answer(carolsWallet, { action: 'offer', item: print, price: 40 }))));
    await anchor(gatekeeper);
    await market.offer(...await answer(carolsWallet, { action: 'offer', item: print, price: 40 }));
    await market.offer(...await answer(carolsWallet, { action: 'offer', item: wine, price: 60, adultsOnly: true }));
    log('Listed:', market.list().map(({ price, adultsOnly }) => ({ price, adultsOnly })));

    // Alice asks to buy the print. The challenge states the item and price,
    // which her wallet shows her before she answers.
    const { challenge, secret } = await market.challenge({ action: 'buy', item: print });
    log('Alice is asked:', (await alicesWallet.resolveAsset(challenge) as { challenge: { description: string } }).challenge.description);
    const response = await alicesWallet.createResponse(challenge);

    // Her answer is an asset on the node, so anyone can find it, but only
    // her browser holds the secret.
    log('A stranger uses her answer:', await attempt(market.buy(response, 'guessed')));

    // Alice buys the print. It is hers now, and Carol is owed its price.
    await market.buy(response, secret);
    log('The print is held by:', names.get((await gatekeeper.resolveDID(print)).didDocument?.controller ?? ''));

    // Its history shows each controller: Carol made it, the exchange held
    // it, Alice holds it.
    const [versions] = await gatekeeper.resolveVersions([print]);
    log('Held by, version by version:', versions.map(version => names.get(version.didDocument?.controller ?? '')));

    // Bob has no age credential, so he cannot buy the wine.
    const buyWine = async (wallet: Keymaster) => attempt(market.buy(...await answer(wallet, { action: 'buy', item: wine })), 'bought');
    log('Bob buys the wine:', await buyWine(bobsWallet));

    // The issuer checked Bob's age, but his credential is valid only from
    // next week. verifyResponse matches it; the exchange's own date check
    // refuses it.
    const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    await bobsWallet.acceptCredential(await issuersWallet.issueCredential(
        await issuersWallet.bindCredential(bob, { schema, claims: { over18: true }, validFrom: nextWeek })));
    log('Bob buys the wine with a credential not yet valid:', await buyWine(bobsWallet));

    // Alice holds a credential in force and buys it. The exchange learns only
    // what the credential says: that the issuer found her over 18.
    await alicesWallet.acceptCredential(await issuersWallet.issueCredential(
        await issuersWallet.bindCredential(alice, { schema, claims: { over18: true } })));
    const [held] = await alicesWallet.listCredentials();
    log('What her credential says:', (await alicesWallet.getCredential(held))?.credentialSubject);
    log('Alice buys the wine:', await buyWine(alicesWallet));
    log('The wine is held by:', names.get((await gatekeeper.resolveDID(wine)).didDocument?.controller ?? ''));

    // Alice has spent her 100. A buyer who cannot pay gets nothing, and the
    // item goes back on sale.
    const vase = await carolsWallet.createAsset({ item: 'Glazed vase' }, { controller: 'Carol', registry: REGISTRY });
    await carolsWallet.transferAsset(vase, market.did);
    await anchor(gatekeeper);
    // Someone who did not transfer an item cannot list it.
    log('Bob lists the vase:', await attempt(market.offer(...await answer(bobsWallet, { action: 'offer', item: vase, price: 1 }))));
    await market.offer(...await answer(carolsWallet, { action: 'offer', item: vase, price: 30 }));
    log('Alice buys the vase:', await attempt(market.buy(...await answer(alicesWallet, { action: 'buy', item: vase }))),
        '- still listed:', market.list().some(listing => listing.item === vase));

    // Bob asks to buy the vase at 30, then Carol withdraws it and the
    // exchange gives it back. His answer was for that listing, which is gone.
    const bobsAnswer = await answer(bobsWallet, { action: 'buy', item: vase });
    await market.withdraw(...await answer(carolsWallet, { action: 'withdraw', item: vase }));
    log('The vase is held by:', names.get((await gatekeeper.resolveDID(vase)).didDocument?.controller ?? ''));
    log('Bob buys the vase:', await attempt(market.buy(...bobsAnswer)));

    log('Owed to Carol:', market.payoutOf(carol), 'items owed:', market.owedCount(), 'payments unsettled:', market.unsettledCount());
}
```

*`worked-examples/exchange/exchange.ts`*

Output:

```text
Carol lists the print before the block: the transfer to the exchange is not anchored yet
Listed: [
  {
    "price": 40,
    "adultsOnly": false
  },
  {
    "price": 60,
    "adultsOnly": true
  }
]
Alice is asked: Buy did:cid:…1 for 40 sats
A stranger uses her answer: not an answer to a challenge of this exchange
The print is held by: Alice
Held by, version by version: [
  "Carol",
  "Exchange",
  "Alice"
]
Bob buys the wine: this item is for adults: show a credential that you are over 18
Bob buys the wine with a credential not yet valid: this item is for adults: show a credential that you are over 18
What her credential says: {
  "id": "did:cid:…2",
  "over18": true
}
Alice buys the wine: bought
The wine is held by: Alice
Bob lists the vase: the exchange does not hold this item for you
Alice buys the vase: payment refused - still listed: true
The vase is held by: Carol
Bob buys the vase: not for sale
Owed to Carol: 100 items owed: 0 payments unsettled: 0
```

Holding the items is a choice about whom each side trusts. The buyer trusts the exchange to deliver what it took payment for, and the seller trusts it to pay them and not to give the item away; neither has to trust the other. Without the exchange in the middle, the seller would keep the item and transfer it after being paid, and the buyer would trust the seller to do so. Either way the item's history shows every holder, and anyone can check that the seller held the item before the sale and the buyer holds it after (see Product provenance above). It does not show that the item is what its description says, which only the maker can vouch for.

The buyer's DID is in every credential and every answer, so an exchange can link everything one identity bought, and so can an issuer that sees the credential presented. A buyer who does not want purchases linked to an identity they use elsewhere uses one for buying alone, with its own credential.

A production exchange keeps its listings, the items it owes and what it owes each seller in storage, so that a restart neither forgets a sale nor delivers it twice, and goes through what it owes when it starts. It pays sellers, for example by sending them ecash, and lists items by what their assets say, which the seller wrote and the exchange shows as the seller's description.

## An agent that pays for an API

An AI agent that buys what it needs pays from a wallet of its own, never from its owner's (chapter 11). Here the agent buys forecasts from the paid API above, which serves only agents whose operator it knows: it is started with the credentials it requires, so its challenge asks for a credential of the owner's schema issued by the owner, and `verifyResponse` matches only when the agent presents one that is valid and not revoked. The agent signs in by answering that challenge with its own key, as in chapter 11, and pays each call with `payCashuRequest`. Paying a node's own API by L402 works the same way, through chapter 9's `l402.ts`; the test stack's Drawbridge does not charge, so this example pays an app's API in ecash instead.

The agent checks each payment against its budget before it pays, and counts the payment as spent before anything is awaited, so two payments made at once cannot both fit in what is left. A payment that fails stays counted, because the wallet can fail after setting the ecash aside, and that ecash is not spendable until it is reclaimed. It also refuses a request for more than it pays for one call, and gives `payCashuRequest` that amount as `max`.

```ts
import type Keymaster from '@didcid/keymaster';
import type { Book } from '../../../../../lib/book.js';
import { fund, startApi } from '../paid-api/paid-api.js';

// An AI agent that pays for an API in ecash from a wallet of its own, within
// a budget its owner set. The owner states in a credential that it stands
// behind the agent, and the API serves only agents that present one.
export class PayingAgent {
    private spent = 0;
    // What the agent paid, as the agent records it.
    readonly spends: { for: string, amount: number }[] = [];

    constructor(
        private readonly wallet: Keymaster,
        private readonly budget: number,
        private readonly perCall: number,
    ) {}

    // Pays a Cashu payment request if it fits the budget, and returns the
    // token to hand to whoever asked.
    async pay(request: string, purpose: string): Promise<string> {
        const { amount } = await this.wallet.decodeCashuRequest(request);
        if (amount > this.perCall) {
            throw new Error(`asks for ${amount} sats, more than ${this.perCall} a call`);
        }
        if (this.spent + amount > this.budget) {
            throw new Error(`over budget: spent ${this.spent} of ${this.budget}`);
        }
        // Claimed before anything is awaited, so two payments made at once
        // cannot both fit in what is left of the budget.
        // A payment that fails stays counted: the wallet can fail after it
        // has set the ecash aside, and until it is reclaimed that ecash is
        // not the agent's to spend.
        this.spent += amount;
        const paid = await this.wallet.payCashuRequest(request, { max: amount });
        this.spends.push({ for: purpose, amount });
        return paid.token;
    }
}

export default async function payingAgent({ keymaster, newKeymaster, log }: Book) {
    // The owner, a person or an organization with a wallet of its own.
    const ownersWallet = keymaster;
    const owner = await ownersWallet.createId('Example Labs');
    await ownersWallet.addCashu();

    // The agent's identity and ecash are in the agent's own wallet.
    const agentsWallet = await newKeymaster();
    const agent = await agentsWallet.createId('Shopping agent');
    await agentsWallet.addCashu();

    // The owner says, in a credential to the agent's DID, that it operates
    // the agent.
    const schema = await ownersWallet.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { operatedBy: { type: 'string' } },
        required: ['operatedBy'],
    });
    const credential = await ownersWallet.issueCredential(
        await ownersWallet.bindCredential(agent, { schema, claims: { operatedBy: 'Example Labs' } }),
    );
    await agentsWallet.acceptCredential(credential);

    // The paid API of this chapter, serving only agents whose operator is
    // Example Labs.
    const api = await startApi(await newKeymaster(), [{ schema, issuers: [owner] }]);
    try {
        const post = (path: string, body: object, headers: Record<string, string> = {}) => fetch(`${api.base}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify(body),
        });
        const signIn = async () => {
            const { challenge, secret } = await (await fetch(`${api.base}/challenge`)).json();
            return post('/session', { response: await agentsWallet.createResponse(challenge), secret });
        };

        // The owner gives the agent 12 sats, the most it may lose to the agent,
        // and sets a budget of 10 sats, at most 5 a call, in the agent's
        // configuration.
        await fund(ownersWallet, 12);
        const funding = await ownersWallet.sendCashu(12);
        log('Funded:', (await agentsWallet.receiveCashu(funding.token)).amount);
        const shopper = new PayingAgent(agentsWallet, 10, 5);

        // The agent signs in, presenting the owner's credential.
        const { token } = await (await signIn()).json();
        const auth = { authorization: `Bearer ${token}` };

        // It buys forecasts until its budget stops it.
        for (const place of ['Lisbon', 'Porto', 'Faro']) {
            const asked = await post('/forecast', { place }, auth);
            const { request } = await asked.json();
            try {
                const paid = await post('/forecast', { place }, { ...auth, 'x-cashu': await shopper.pay(request, `forecast for ${place}`) });
                log(`Forecast for ${place}:`, paid.status);
            }
            catch (error) {
                log(`Forecast for ${place}: not bought,`, (error as Error).message);
            }
        }

        // What the owner can read afterwards: the agent's own record, and what
        // is left in its wallet.
        log('The agent\'s record:', shopper.spends);
        log('Left in its wallet:', (await agentsWallet.getCashuBalance()).spendable);

        // The owner stops the agent: it revokes the credential, so the API no
        // longer signs the agent in, and the agent sends back what is left.
        await ownersWallet.revokeCredential(credential);
        log('Signing in after the revocation:', (await signIn()).status);
        const left = await agentsWallet.sendCashu((await agentsWallet.getCashuBalance()).spendable);
        log('Returned to the owner:', (await ownersWallet.receiveCashu(left.token)).amount);
    }
    finally {
        api.close();
    }
}
```

*`worked-examples/agent/agent.ts`*

Output:

```text
Funded: 12
Forecast for Lisbon: 200
Forecast for Porto: 200
Forecast for Faro: not bought, over budget: spent 10 of 10
The agent's record: [
  {
    "for": "forecast for Lisbon",
    "amount": 5
  },
  {
    "for": "forecast for Porto",
    "amount": 5
  }
]
Left in its wallet: 2
Signing in after the revocation: 401
Returned to the owner: 2
```

The budget is in the agent's configuration, and the agent enforces it, so it holds only as far as the agent's own software does what it should. The limit the owner can rely on is the amount it gives the agent: the agent cannot spend ecash it does not hold. So the owner funds the agent with no more than it is willing to lose, and tops it up as needed. A spending limit could also be a claim in the owner's credential, but that is still a statement that only the agent, or a service that chooses to read it, enforces.

What the owner sees afterwards is the agent's word: its record of what it paid for, and what is left in its wallet. The two agree with what the owner gave it, but neither shows that the forecasts were bought; only the API's own records would, and this API keeps none.

To stop the agent, the owner revokes the credential, and the API refuses to sign the agent in again. A session the agent started before the revocation lasts until it expires, an hour in this API, unless the API checks the credential again at each call. The owner cannot take ecash out of the agent's wallet, since it is the agent's; the agent sends back what is left when told to, and what the owner put at risk is only what it gave.

The example keeps the budget and the record in memory, so a restart forgets what was spent. An agent that keeps running stores them, so that a restart does not give it its whole budget again.


# 14. Security

**At the end of this chapter** you know what an app on Archon should assume about the people who use it and the data it reads, and you have a list of what an app must get right, each with the chapter that explains it.

**It needs** chapters 1 to 10. It collects what they say about security in one place and adds no new calls.

**Examples:** `claims.ts`, run in-process, in `examples/security/`. `claims.py` is `claims.ts` in Python, run against a node.

## What anyone can do

A node accepts any operation that is signed correctly, from anyone who can reach it, within the node's rate limits and prices. So an app assumes that anyone can:

- **Create DIDs and write anything on them.** Any name, any public data, any address in a `Site` entry (chapter 3), any `proof.created` time. All of it is that DID's claim about itself.
- **Name anything.** Anyone can create an asset that names any DID: a group that lists it, a notice or a dmail to it (chapter 8), a reply, a tag or a continuation of a publication (chapter 10). Being named in someone else's asset says nothing about the DID named.
- **Answer any challenge they see.** A challenge is a public DID, and `verifyResponse` reports who answered it, not who it was meant for (chapter 5).
- **Transfer an asset to anyone.** The new controller signed nothing, and the old one may have changed the asset's contents first.
- **Repeat what they have seen.** A response DID, a credential DID, a Cashu token, a link or a request can be sent again by anyone who saw it.
- **Read everything public.** Every DID's document and data, every version of it, every file stored on a node, and the DIDs, versions and sizes of encrypted assets (chapter 7).

What nobody can do without the keys:

- sign as another DID, or change a DID they do not control;
- read an asset encrypted to others;
- put an operation in an earlier block than the one that anchored it. A signed time is a claim, but a block on a chain registry is not, which is why Memeplex counts only anchored positions (chapter 10).

A DID's controller can still sign two competing updates. Nodes choose between them by rules they all apply, and the answer can change when a node learns of one later: confirmed is not final (chapter 1).

The example shows three of these. Mallory writes Alice's name on her own DID, lists Alice in a group of hers, and answers an app's challenge and transfers the response to Alice. None of it is Alice's doing, and none of it makes Alice the one who answered.

```ts
import type { Book } from '../../../../lib/book.js';

// What anyone can write to a node, and what it does and does not prove.
export default async function claims({ keymaster, newKeymaster, log }: Book) {
    await keymaster.createId('Example app');

    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');

    const mallorysWallet = await newKeymaster();
    const mallory = await mallorysWallet.createId('Mallory');

    // Mallory writes Alice's name on her own DID. Anyone can write anything
    // on a DID they control, so the name is Mallory's claim about herself.
    await mallorysWallet.mergeData(mallory, { name: 'Alice' });
    const data = (await keymaster.resolveDID(mallory)).didDocumentData as { name?: string };
    log('Name on the DID:', data.name, '| DID is Alice:', mallory === alice);

    // Mallory lists Alice in a group of hers. A group is its owner's list:
    // Alice agreed to nothing.
    const group = await mallorysWallet.createGroup('Friends of Mallory');
    await mallorysWallet.addGroupMember(group, alice);
    log('Alice is in the group:', await keymaster.testGroup(group, alice));

    // Mallory answers the app's challenge and transfers her response to
    // Alice, so that Alice now controls it.
    const challenge = await keymaster.createChallenge();
    const response = await mallorysWallet.createResponse(challenge);
    await mallorysWallet.transferAsset(response, alice);
    log('Response controlled by Alice:', (await keymaster.resolveDID(response)).didDocument?.controller === alice);

    // Controlling an asset says nothing about who made it. The response is no
    // longer at its first version, so it has no responder and does not match.
    const verified = await keymaster.verifyResponse(response);
    log('Match:', verified.match, '| Responder:', verified.responder ?? 'none');
}
```

*`security/claims.ts`*

Output:

```text
Name on the DID: Alice | DID is Alice: false
Alice is in the group: true
Response controlled by Alice: true
Match: false | Responder: none
```

In Python:

```py
from book import Book, run


# What anyone can write to a node, and what it does and does not prove.
async def claims(book: Book) -> None:
    keymaster, log = book.keymaster, book.log
    await keymaster.create_id("Example app")

    alices_wallet = await book.new_keymaster()
    alice = await alices_wallet.create_id("Alice")

    mallorys_wallet = await book.new_keymaster()
    mallory = await mallorys_wallet.create_id("Mallory")

    # Mallory writes Alice's name on her own DID. Anyone can write anything
    # on a DID they control, so the name is Mallory's claim about herself.
    await mallorys_wallet.merge_data(mallory, {"name": "Alice"})
    data = (await keymaster.resolve_did(mallory))["didDocumentData"]
    log("Name on the DID:", data.get("name"), "| DID is Alice:", mallory == alice)

    # Mallory lists Alice in a group of hers. A group is its owner's list:
    # Alice agreed to nothing.
    group = await mallorys_wallet.create_group("Friends of Mallory")
    await mallorys_wallet.add_group_member(group, alice)
    log("Alice is in the group:", await keymaster.test_group(group, alice))

    # Mallory answers the app's challenge and transfers her response to
    # Alice, so that Alice now controls it.
    challenge = await keymaster.create_challenge()
    response = await mallorys_wallet.create_response(challenge)
    await mallorys_wallet.transfer_asset(response, alice)
    controller = (await keymaster.resolve_did(response))["didDocument"]["controller"]
    log("Response controlled by Alice:", controller == alice)

    # Controlling an asset says nothing about who made it. The response is no
    # longer at its first version, so it has no responder and does not match.
    verified = await keymaster.verify_response(response)
    log("Match:", verified["match"], "| Responder:", verified.get("responder") or "none")


run(claims)
```

*`security/claims.py`*

Output:

```text
Name on the DID: Alice | DID is Alice: false
Alice is in the group: true
Response controlled by Alice: true
Match: false | Responder: none
```

## What an app must get right

### Who the user is

- **Take the user from a session, never from the request.** Sign-in ends in a session token in an `HttpOnly` cookie, served over HTTPS with `secure`, that expires. Every later request finds its user by that token. A DID in a request body, a query or a header such as `X-DID` authenticates nothing (chapters 5 and 9).
- **Bind each challenge to the browser that asked for it, use it once, and let it expire.** Refuse a challenge that two identities answered, sign in only the identity the user confirms, and give the challenge a `description` and a short `validUntil`, which Keymaster enforces, because a challenge relayed to a user can still be answered by them for someone else (chapter 5).
- **Take the author of an asset from its first version, not from its controller.** `verifyResponse` reports a responder only for a response still at its first version, for the reason the example shows. Apply the same rule to any asset: the controller now may be whoever it was transferred to (chapters 1 and 5).
- **Never hold users' keys.** Ask the user's wallet, or act under a credential or a grant the user gave (chapters 1, 10 and 11).

### What a claim proves

- **Treat names, addresses and sites as claims until something else confirms them.** Show a DID's `name` as text beside the DID. An address `name@domain` belongs to a DID only when the domain says so, which `checkAddress` asks (chapter 5). A `Site` entry belongs to a DID only when the site says so (chapter 3).
- **Check credentials beyond what `verifyResponse` checks.** It checks the issuer's signature, revocation, that the credential has not changed, the DID it was presented under, and that the credential was issued to the responder, and it assigns credentials to requests by schema and by the `issuers` the challenge lists. It does not check `validFrom`, `validUntil` or the claims against the schema; an app that relies on them reads them from `vps` (chapter 6). Without `issuers`, a credential of the schema from any issuer meets the request, including one Mallory issued herself.
- **Read a timestamp from the block, not the signature.** Only an anchored version has a time nobody can move earlier (chapters 1 and 10).

### The identity an app acts as

- **Name the app's identity in every call that takes one.** A Keymaster service has one current identity for every caller. An app on a shared service passes `controller` when it creates an asset and `identity` when it acts on one, and never calls `setCurrentId`, because another caller can change the current identity between two of its calls. Calls that take no identity, such as `removeVaultMember` and `rotateVaultKey`, act as the current one, so an app that uses them runs on a wallet of its own (chapters 2, 6, 12 and 13).

### Money

- **Claim a payment once, before anything else can run.** A Cashu token is redeemed with `receiveCashu`, which the mint refuses a second time, and the amount received is compared with the price. Any record of a payment, such as what the app owes a caller, is updated before the code waits on anything, so two concurrent requests cannot both use it (chapters 9 and 13).
- **Never answer without payment, and never take payment without an answer.** When the answer fails after the payment was taken, record what the app owes and give it at the next request (chapter 13).
- **Check an invoice before paying it.** `payLightningInvoice` pays whatever invoice it is given. Decode it and check its amount, network and expiry, give `payCashuRequest` a `max`, and ask the user first (chapter 9).
- **Never log or send a token, a quote ID, a wallet key, a preimage or a macaroon.** Each is money or proof of payment for whoever holds it (chapter 9).

### Changes that take several steps

- **Order the steps that withdraw access, and finish them after a failure.** Several Keymaster calls cannot be made one atomic change, so a failure part way leaves some done and some not. Expelling a member removes them from the vault and rotates its key first, then takes them off the list and revokes their credential (chapter 13). If a step fails, the expulsion is not finished: until the rotation succeeds the former member can read anything added to the vault, so an app shares nothing more and runs the expulsion again until it completes. The community's `expel` can be called again for this, because it forgets the member's credential only at the end, and removing someone who is already removed changes nothing.
- **Take turns on anything that is read, changed and written back.** A vault, a group or a document is read and a new version written on top of the latest; two concurrent changes for one user or one asset can write over each other. Queue them (chapter 13).
- **Rotate a vault's key after removing a member.** `removeVaultMember` leaves the old key in earlier versions of the vault, so a former member can read items added later until `rotateVaultKey` runs (chapter 7).

### Content from others

- **Never serve stored bytes as a page of your own origin.** Anyone can store bytes on a node. An app that serves them from its own site never takes the content type from the caller, and sends `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox; default-src 'none'` with them, as the node's own routes do (`STORED_BYTES_HEADERS` in `@didcid/common/utils`). Otherwise a stored HTML file runs as a page of the app, with its cookies.
- **Render text from others without HTML.** Text users write, such as a Markdown post, is rendered to elements, never as HTML; links to other sites are followed only to `https:`, and a link to a DID only within the app, as Memepool opens a mention's author page; and remote images are not loaded, because loading one tells its host who is reading. Memepool's renderer does this (`apps/memepool/src/Markdown.tsx`).
- **Let the node limit what it reads.** `getText(cid, limit)` and `getData(cid, limit)` ask the node to stop reading at a lower limit than its own, and it refuses content larger than that, so content named by someone else cannot make the app read more than it wants (chapter 4).

### Agents

- **Keep secrets out of an agent's reach.** An agent has its own identity and wallet, holds no user's keys, pays only from what its user is willing to let it spend, and has each payment and each tool that reveals a secret approved by its host. `ARCHON_MCP_READ_ONLY` leaves out the tools that change something, sign as the user or return key material, and keeps the ones that read what the agent's identities can read (chapter 11).


*Memeplex edition (v0.17.0): [did:cid:bagaaierajgc7gdvcaxuydrahk5q3z3f5pus5lkj53zot5ggv2i7so73wkmjq](https://4tress.org/memepool/p/did:cid:bagaaierajgc7gdvcaxuydrahk5q3z3f5pus5lkj53zot5ggv2i7so73wkmjq)*
