# Building apps on Archon

*The examples in this book were checked against Archon 0.17.0.*

> How to build decentralized apps on Archon: identities, sign-in, credentials, shared data, messaging, payments and publishing, for developers and for AI agents.

This book walks a developer from an empty project to a working app on Archon. Each chapter covers one part of what an app needs, with examples that the book's tests run, so the code shown works with the version of Archon the book was built for. Chapter 10 is written for AI agents, and `llms.txt` lists every chapter for an agent that loads only what it needs.

## Chapters

- [1. What a decentralized app is on Archon](01-decentralized-apps.md): DIDs as accounts the user owns, nodes and registries, agents and assets, and what an app keeps.
- [2. Setup](02-setup.md): choosing a node and a Keymaster, wallet storage and the packages.
- [3. Identity](03-identity.md): creating and resolving identities, names in a wallet, public data, keys, backups and repair.
- [4. Sign-in](04-sign-in.md): challenges and responses, getting a challenge to a wallet, Herald and sessions.
- [5. Credentials](05-credentials.md): schemas, issuing, holding, asking for, revoking and verifying credentials.
- [6. Shared data](06-shared-data.md): groups, vaults, encryption for one DID, polls, files and images.
- [7. Messaging](07-messaging.md): dmail and DIDComm, and when to use each.
- [8. Payments](08-payments.md): Lightning, L402 and Cashu.
- [9. Publishing](09-publishing.md): Memeplex objects, grants, kinds and reading them back.
- [10. Agents](10-agents.md): an AI agent's own identity, the MCP server and what an agent should not do.
- [11. Running it in production](11-production.md): nodes, Drawbridge, Compose profiles, backups, monitoring and upgrades.
- [12. Worked examples](12-worked-examples.md): a credential-gated community, a paid API and a publishing site.

## Reading the examples

An example is a TypeScript module whose default export is an async function. The function is given a Keymaster with a new, empty wallet, a way to make another one on the same node (a second user, or a second device), the node itself, and a `log` function; `examples/book.ts` describes them. A Python example is a script that reads its settings from the environment and prints what it shows. Under each example is the output it printed when the book was built, with DIDs, content identifiers, times and keys replaced by numbered placeholders such as `did:cid:…1`.

## License

The text of this book is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The examples are licensed under the repository's MIT license, so code copied from the book into an app is under the same license as the code it calls.


# 1. What a decentralized app is on Archon

**At the end of this chapter** you know the model the rest of the book relies on: what a DID is, what a node and a registry do, the difference between an agent and an asset, what an app keeps and what it never keeps, and which chapter covers each part an app may need.

**It needs** nothing. The chapter has no code.

## A DID is an account the user owns

On Archon, a user's account is a DID (decentralized identifier), such as `did:cid:bagaaiera…`. The user creates it with their wallet, which holds its private keys. A wallet is a browser extension, an app on a phone, or a web wallet, and most users' keys are in one of those, not on a server. An app never holds them.

The DID's document is public. It holds the identity's public keys, and anyone who reads it can check a signature made with them. Only the holder of the private keys can change the document, and every change is an operation signed with those keys.

So an app does not create accounts or store passwords. It proves who a user is by asking their wallet: the app creates a challenge, the wallet signs an answer with the user's keys, and the app checks it (chapter 4). The user can take the same DID to every other app, and no app can take it away from them.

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

An app may have its own DID and its own wallet, for what it signs itself: issuing credentials (chapter 5), creating sign-in challenges (chapter 4), or publishing for users who granted it permission (chapter 9). That wallet's keys are the app's, and it keeps them as carefully as any secret.

An app does not keep:

- **Users' keys.** They stay in the users' wallets. Anything the app does as a user, it does by asking the user's wallet or under a grant the user made.
- **Copies of what the node already does.** The node stores DIDs, resolves them, keeps their history and serves stored files. An app reads these from the node rather than keeping its own version, which would drift from it.

What an app does keep is its own state: sessions, its users' settings, and whatever else is about the app rather than about the network. Data that users should control can go in a vault on the node, encrypted to the users who may read it (chapter 6).

## Choosing the parts

| An app that needs to | uses | chapter |
| --- | --- | --- |
| sign users in | challenges and responses, or Herald's OpenID Connect provider | 4 |
| prove facts about a user, or let users prove them | credentials | 5 |
| keep data that a group of users, or one user, may read | groups, vaults and encryption | 6 |
| run a vote | polls | 6 |
| send messages | dmail or DIDComm | 7 |
| take or make payments | Lightning, L402 or Cashu | 8 |
| publish, or publish for its users | Memeplex | 9 |
| give an AI agent an identity, or let one use Archon | an agent's own DID and the MCP server | 10 |

Every app also needs chapter 2, to connect to a node, and chapter 3, to create and read identities.


# 2. Setup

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


# 3. Identity

**At the end of this chapter** you can create an identity, read it back at any version, give DIDs names in a wallet, publish data on an identity, back up a wallet and recover it from its recovery phrase, and check that a wallet can still sign for an identity.

**It needs** a Keymaster with a wallet, connected to a node. Chapter 2 explains how to get one; the examples here are given one.

**Examples:** `create-and-resolve.ts`, `aliases.ts`, `backup-and-recover.ts` and `repair.ts`, all in `examples/03-identity/`.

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

Every version of the history the node has accepted stays readable. A version that the node replaced with a competing operation is no longer part of that history, and asking for it by `versionId` returns `notFound`. Each of these options to `resolveDID` selects one version:

- `versionSequence`: the version with that number, counting the creation as 1;
- `versionTime`: the version that was current at that time;
- `versionId`: the version whose operation has that content identifier;
- `confirm: true`: the latest confirmed version.

```ts
import type { Book } from '../book.js';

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

*`03-identity/create-and-resolve.ts`*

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

## Public data

`mergeData(did, data)` stores public data on a DID: it adds the members of `data` to the DID's current `didDocumentData`, replaces members it names, and removes a member whose value is `null`. Anyone who resolves the DID can read it, so it suits a display name or a list of topics, never anything private (chapter 6 covers private data).

`updateDID(did, { didDocument, didDocumentData })` is the general form. Each part it is given replaces that part of the DID whole, so to change one field, resolve the DID first and pass the part back with the field changed. `mergeData` does this for the data.

An identity can also state an address where it can be found: `publishSite(url)` adds a service entry of type `Site` with that `https` address to the current identity's DID document, and `unpublishSite()` removes it. This is the identity's own claim. Anyone can write any address on their own DID, so a reader must not treat it as proof that the site belongs to that identity without asking the site which DID it serves.

## Names in a wallet

A wallet can give a name to any DID, its own or someone else's, with `addAlias(name, did)`. `listAliases()` lists them, `getAlias(name)` returns the DID for one, and `removeAlias(name)` removes it. Names belong to the wallet: nobody else sees them, and another wallet can use the same name for a different DID. Every Keymaster method that takes a DID also takes a name from the wallet, an alias or an identity's name.

A name is at most 32 characters by default, contains no slash and no unprintable character, and is not `.` or `..`. A Keymaster service puts a name in the path of a request, as in `/did/<name>/check`, so a slash would be read as the start of the next segment and `.` and `..` would be removed from the path before the service saw them.

## Several identities in one wallet

A wallet can hold several identities, for example one for personal use and one for work. Each is created with `createId`, and the newest is the current one. `listIds()` lists them by name, `getCurrentId()` returns the current one, and `setCurrentId(name)` changes it. The current identity is the one that signs and acts when a method is not told which identity to use. A Keymaster service has one wallet, so every caller of the service shares its current identity; chapter 2 comes back to this.

```ts
import type { Book } from '../book.js';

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

*`03-identity/aliases.ts`*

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

- `backupWallet()` stores the whole wallet as an asset and records its DID on a DID derived from the phrase. On a new device, `newWallet(phrase, true)` makes a wallet from the phrase alone, and `recoverWallet()` finds that DID and restores the wallet.
- `backupId(name)` stores one identity as an asset and records it on the identity's own DID. `recoverId(did)` restores it into a wallet made from the same phrase.

A backup reflects the wallet when it was made. Make a new one after creating an identity or adding names the user would want back.

```ts
import type { Book } from '../book.js';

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

*`03-identity/backup-and-recover.ts`*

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

A DID document can end up in a state where the wallet cannot sign for it, for example when a document edited by hand no longer lists its signing key under `capabilityInvocation`. `checkDID(did)` reports such problems as `issues`, says whether the wallet can fix them (`canRepair`) and, if it can, the change it would make (`changes`). `repairDID(did)` makes that change. A healthy identity has no issues. For the wallet as a whole, `checkWallet()` counts the DIDs it holds that no longer resolve or were deleted, and `fixWallet()` removes the deleted ones.

```ts
import type { Book } from '../book.js';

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

*`03-identity/repair.ts`*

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


# 4. Sign-in

**At the end of this chapter** you can sign users in to an app with their wallets: create a challenge, hand it to a wallet, check the answer, and keep a session. You can also sign users in through Herald, the node's OpenID Connect provider, from an app that already speaks OpenID Connect.

**It needs** chapter 3, and a Keymaster with an identity of the app's own. The last example needs a node running Herald; the others are given a Keymaster.

**Examples:** `challenge.ts` and `web-login.ts`, run in-process, and `herald-oidc.ts`, run against a node, all in `examples/04-sign-in/`.

## Challenge and response

An app proves who a user is by asking their wallet. It never stores a password, and it never holds the user's keys.

1. The app creates a challenge with `createChallenge(challenge, options)`. A challenge is an asset DID controlled by the app's identity. Its contents can name a `callback`, the address where a wallet sends its answer, and the `credentials` the app asks for (chapter 5). It expires after an hour unless `validUntil` says otherwise, and it is created on `hyperswarm`, or on `local` when the app's identity is on `local`.
2. The user's wallet answers with `createResponse(challenge)`. The response is another asset DID, created by the user's identity and encrypted to the app's, so only the app can read it.
3. The app checks the answer with `verifyResponse(response)`. It returns the `challenge` the response answers, `match`, and the `responder`, the user's DID.

`responder` is the identity that created the response, and only while the response is still at its first version. An asset's owner can transfer it to any identity and replace its contents first, and the contents are encrypted with a key made for the purpose, so nothing in a later version shows who wrote it. A response that has been changed has no responder and does not match.

`verifyResponse` does not know which browser or session the challenge was given to, and anyone who sees a challenge can answer it. The app has to check that the challenge in the answer is one it gave to the browser that is signing in. The next section shows how.

```ts
import type { Book } from '../book.js';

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

*`04-sign-in/challenge.ts`*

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
import type { Book } from '../book.js';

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
        const challenge = await keymaster.createChallenge({ callback: `${base}/callback` });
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

*`04-sign-in/web-login.ts`*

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

A production app adds what the example leaves out for length:

- **Limits.** `/challenge` creates an asset on the node for every request, and `/callback` waits for a response to arrive, so both need a rate limit.
- **Expiry.** Drop challenges and answers that are older than the challenge's `validUntil`.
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
import type { Book } from '../book.js';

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

*`04-sign-in/herald-oidc.ts`*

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

To sign the user in again, the app asks for a new answer to a new challenge. To check something about the user beyond who they are, such as a membership, the app asks for a credential in the challenge (chapter 5).


# 5. Credentials

This chapter has not been written yet.


# 6. Shared data: groups, vaults and polls

This chapter has not been written yet.


# 7. Messaging: dmail and DIDComm

This chapter has not been written yet.


# 8. Payments: Lightning, L402 and Cashu

This chapter has not been written yet.


# 9. Publishing: Memeplex

This chapter has not been written yet.


# 10. Agents

This chapter has not been written yet.


# 11. Running it in production

This chapter has not been written yet.


# 12. Worked examples

This chapter has not been written yet.

