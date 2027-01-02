# 3. Identity

*The examples in this book were checked against Archon 0.18.0.*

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

*Memeplex edition (v0.17.0): [did:cid:bagaaieras4c725usi6tgeqgpuvrfxm6wv5rmtjga7yaa5dheoeyemmgck6ea](https://4tress.org/memepool/p/did:cid:bagaaieras4c725usi6tgeqgpuvrfxm6wv5rmtjga7yaa5dheoeyemmgck6ea)*
