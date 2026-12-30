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

An example is a TypeScript module whose default export is an async function. The function is given a Keymaster with a new, empty wallet, a way to make another one on the same node (a second user, or a second device), and a `log` function; `examples/book.ts` describes them. Under each example is the output it printed when the book was built, with DIDs, content identifiers, times and keys replaced by numbered placeholders such as `did:cid:…1`.

## License

The text of this book is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The examples are licensed under the repository's MIT license, so code copied from the book into an app is under the same license as the code it calls.


# 1. What a decentralized app is on Archon

This chapter has not been written yet.


# 2. Setup

This chapter has not been written yet.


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

A creation is always confirmed. A later version is confirmed when it and every version before it arrived from the DID's registry, for example when a Hyperswarm peer has shared each one back, or a chain has anchored each one; one unconfirmed version leaves every version after it unconfirmed too. "Confirmed" means anchored on the registry, not final: a node can still find out about a competing operation and choose between the two by the rules every node applies.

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

This chapter has not been written yet.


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

