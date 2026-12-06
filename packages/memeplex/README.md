# @didcid/memeplex

The verifier for [Memeplex](../../docs/plans/memeplex-1436.md), a protocol for publishing on Archon in which every object is a DID.

It is given evidence and returns a verdict. It makes no network requests, so the same code runs in a browser, a command line and an indexer, and the caller chooses which node's evidence to trust.

A second entry, `@didcid/memeplex/client`, is what a client does to ask for a grant and publish under it, or to publish under its own key as the author. It is at the end of this page.

## Validity

```js
import { validateObject, validateGrant, validateGrantRequest } from '@didcid/memeplex';

validateObject(data.memeplex);            // 'valid', or the first thing wrong
validateGrant(data.memeplexGrant);
validateGrantRequest(request);
```

Each returns `'valid'`, `'unsupported'` for a `v` this version does not know, or the reason the value is invalid: `'version'`, `'kind'`, `'schema'`, `'rating-bounds'`, `'paper-authors'` or `'expiry-instant'`.

Validity says nothing about who published an object. That is attribution, below.

## Asking for a grant

A client asks by creating a grant request, an asset whose data is `{ "memeplexGrantRequest": { … } }`, and showing a wallet a link that names it.

```js
import { grantLink, parseGrantLink, readGrantRequest } from '@didcid/memeplex';

grantLink(requestDid);                    // 'archon://auth?grant=did:cid:…'
parseGrantLink(text);                     // the DID a link names, or a DID alone; undefined otherwise

const read = readGrantRequest(resolved);  // the request's DID, as a node resolves it
if (!('error' in read)) {
    read.client;                          // who is asking: the request's controller
    read.request;                         // what is asked: name, registries, actions, expiresAt
}
```

`readGrantRequest` gives `error` for a request that is `not-found`, `deactivated`, `not-an-asset`, `invalid-request` (with `validity`) or `changed`. Who asks is the request's controller, and only at its first version: an asset can be given new contents and transferred to an identity that signed nothing, so a later version does not say who asks.

An Archon wallet does not use these. It reads any app's request with Keymaster's own rules, and what Memeplex makes of the grant is for this verifier.

## Grants

```js
import { readGrant, authorityAt, positionOn } from '@didcid/memeplex';

const grant = readGrant(versions);        // the versions of the grant's DID, as resolved

if (grant.status === 'valid') {
    const position = positionOn(objectVersion, grant.registry);   // undefined until it is anchored there

    if (position) {
        authorityAt(grant, position, 'post');   // 'permitted', or why not
    }
}
```

`readGrant` takes the versions a Gatekeeper returns from `POST /api/v1/dids/versions` for the grant's DID. It returns the grant's user, client and registry, the scope in force from each anchored position, and the positions at which the grant ended, if it has. A grant that confers nothing is `void` with a reason; one whose creation is not anchored is `pending`.

A position is where a version is anchored on a registry: `positionOn(version, registry)` reads it from the version's `didDocumentMetadata.timestamp.upperBound`, with the block's height and time, the receipt's `txidx` and the operation's `opidx`. `precedes(a, b)` compares two positions by the chain ordinal `[height, index, opidx]`, the order the Gatekeepers authorize by. Two positions with equal ordinals are unordered, as are two in one block where either lacks `txidx` or `opidx`.

`authorityAt` says whether a valid grant confers authority at a position on its registry: `'permitted'`, `'before-grant'`, `'after-end'`, `'unordered'`, `'expired'` or `'scope'`. Given a kind, it also checks that the scope in force permits creating that kind.

Neither reads an operation or checks a signature. What each version of a DID is, and where it was anchored, is the Gatekeeper's to say, and the caller chooses which Gatekeeper to trust.

## Attribution

```js
import { attribute } from '@didcid/memeplex';

const publication = attribute(objectVersions, [grantVersions]);

publication.state;       // 'published', 'withdrawn', 'pending', 'none' or 'unsupported'
publication.memeplex;    // the object to show, when there is one
publication.versions;    // each version's outcome, and why one is not attributed
```

`attribute` takes the versions of the object's DID and the versions of each grant its versions name, which `namedGrants(objectVersions)` lists. An object that names no grant is one its author publishes under their own key; pass no grant versions for it (`attribute(objectVersions, [])`). It is attributed while its controller is its `author` and its versions are anchored on the permitted registry it was created on, and it has no scope, expiry or revocation. A version that changes the holder, that is the controller, `grant` or both, and nothing else is a handover: it gives the object to the author, with no grant, or to the client of a grant from the author that is in force there, which can be another grant to the same client, and the versions after it are held to that holder (see the plan's [Handing an object over](../../docs/plans/memeplex-1436.md#handing-an-object-over)). It attributes the longest prefix of versions that pass every check of the plan's rule for publication, and the publication is the last version of that prefix:

| State | Meaning |
|---|---|
| `published` | The last attributed version is a creation or an edit. Show and count `memeplex`. |
| `withdrawn` | The last attributed version is a deletion. A tombstone. |
| `pending` | Nothing is attributed yet, and the creation or its grant is not anchored. Not verified authorship. |
| `none` | The creation is not attributed. No later edit makes it a publication. |
| `unsupported` | The creation states a `v` this version does not know. |

A version that fails a check ends attribution for it and every version after it, and erases nothing before it: an unauthorized deletion or an invalid edit leaves the publication as it was. Each version says why it is not attributed, for example `authority` with `after-end` for one anchored at or after the block that revoked its grant.

The result is a reading of the versions handed over. When either DID changes, attribute again.

## Chains

An object can continue another: its creation names the original in `continues` and one of its versions in `continuesVersion`, and the two are then one publication (the plan's [Continuing a publication](../../docs/plans/memeplex-1436.md#continuing-a-publication)). A publication is a chain of objects, each the successor of the one before.

```js
import { attribute, chains, successor, continuesOf } from '@didcid/memeplex';

const objects = dids.map(did => ({ versions: versionsOf(did), publication: attribute(versionsOf(did), grantVersionsOf(did)) }));
const found = chains(objects);            // the publication of each object given, by its DID

found.get(did).did;                       // the chain's first object, which identifies the publication
found.get(did).chain;                     // every object of the chain, first to head; absent for one object
found.get(did).head;                      // the object that holds the version shown
found.get(did).continuation;              // for one that publishes nothing: why it is not part of its original's publication
successor(original, continuations);       // the DID of the continuation that counts, or undefined
continuesOf(versions);                    // { did, version } an object's creation names, or undefined
```

`chains` takes each object's versions and the publication `attribute` gives it. Give it every object of a chain and every object that names one of them: a continuation left out cannot be found to be the earliest. Its answer does not depend on the order of the objects.

- An object of a chain of more than one gets the chain's publication: the versions of each object before its successor's creation, each with the `did` of its object, then the head's. A version of an object anchored at or after its successor's creation, or unordered with it, is not attributed, with reason `continued`, and neither is any attributed version after it.
- A continuation whose creation is attributed but that is not part of its original's publication is `none`, with `continuation` saying why: `original` (the original is not given, or is part of no publication), `version` (the version named is not an attributed creation or update of it), `identity` (another `author`, `kind` or `target`), `registry`, `position` (not created after the version named), or `not-successor` (it counts, but an earlier continuation is the successor).
- An object whose creation is not attributed gets the publication `attribute` gave it, and one that is part of no chain gets exactly that publication.

A continuation's `continues` and `continuesVersion` are part of its identity, so `attribute` alone ends its attribution at a version that changes them.

## Ratings and coauthors

Two readings over publications that independent indexers have to agree on:

```js
import { currentRatings, ratingValue, coauthors } from '@didcid/memeplex';

currentRatings(publications);            // the rating that counts for each author and target
ratingValue(publication.memeplex);       // from 0 (worst) to 1 (best)
coauthors(paper, tagPublications);       // each listed coauthor: confirmed, confirmed-other or listed
```

- `currentRatings` keeps, for each author and target, the published rating whose shown version was anchored latest by block time; of two anchored at the same time, the one with the smaller version identity. A withdrawn rating does not count.
- `coauthors` says how each coauthor a paper lists stands towards the revision it shows: `confirmed` when an attributed `coauthor` tag of theirs pins that revision, `confirmed-other` with the revisions their tags do pin, and `listed` when there is only the publisher's claim.

## The schemas

`schemas` holds the seven JSON Schemas of `v: 1`. They and the compiled validators in `src` are generated from `share/schema/memeplex/v1`:

```sh
npm run generate -w @didcid/memeplex
```

The validators are compiled when the package is built, not when it is used, so the package runs under a content security policy that forbids building code from strings, and depends on nothing at run time.

## An index

```js
import { MemeplexIndex } from '@didcid/memeplex';

const index = new MemeplexIndex();

index.put(did, versions);           // every version of a DID, as resolved; again whenever it changes

index.holds(did);                   // whether the DID's versions are held; index.dids() lists them
index.publication(did);             // published or withdrawn, or undefined when nothing is attributed
index.timeline([author, ...]);      // posts, papers and replies, newest first
index.thread(target);               // replies and their replies, as a flat list with each one's depth
index.boosts(target);
index.ratings(target);              // the ratings that count, and their mean
index.tags(target);                 // each value with the authors who applied it
index.applied(target);              // the tag objects themselves, which their authors withdraw
index.coauthors(paper);
index.unchained(did);               // why a continuation is not part of its original's publication
```

`MemeplexIndex` holds the versions of each object and grant it is handed, and derives every answer from those. It fetches nothing: whoever runs it asks a Gatekeeper which DIDs changed and hands over the versions of each. An object is attributed again when the history of any grant its versions name arrives or changes.

Because every view is a function of the versions held, an index filled in any order, or filled again from nothing, answers the same as one kept up to date. `snapshot()` returns every publication by DID, for comparing two indexes.

A chain is one publication in every view, filed under its first object's DID and listed once, at that object's creation. `publication(did)` gives it for the DID of any object in it, and the views of responses (`thread`, `boosts`, `ratings`, `tags`, `applied`, labels and coauthors) take the responses to every object in it as its own. A block list or a reader's hidden list that names any object of a chain covers the publication. A continuation that arrives before its original is part of no publication until the original arrives.

## A client

```js
import { MemeplexClient, IndexerClient, usable, allows } from '@didcid/memeplex/client';

const client = new MemeplexClient({ keymaster, gatekeeper, identity: 'memepool' });

const { did, link } = await client.requestGrant({ name: 'Memepool', registries: ['BTC:mainnet'] });
// show `link` to the user's wallet, then:
const grant = usable(await client.findGrants(did));     // undefined until one grant answers and is anchored

if (grant && allows(grant, 'post')) {
    const post = await client.publish(grant, { kind: 'post', text: 'Hello.' });
    await client.edit(post, grant, { kind: 'post', text: 'Hello, world.' });
    await client.withdraw(post, grant);
}
```

`MemeplexClient` acts through a Keymaster that holds the client's identity and a Gatekeeper it reads from, both handed to it, so this entry adds no dependency. `requestGrant` creates the request, on `hyperswarm` and valid for an hour unless told otherwise. `findGrants` returns each grant that answers a request, as the verifier reads it; `grantsFrom(user)` returns a known user's grants, whatever request they answer. A client checks a kind against the grant's scope with `allows` before it creates anything: an object outside the scope is accepted by the node and never attributed.

A client whose identity is the author publishes with no grant: `publishOwn(registry, object)` creates the object on a permitted registry with the client's identity as author and controller, and `editOwn(did, object)` and `withdrawOwn(did)` change only an object held that way under the same identity. `publication(did)` reads any object with the versions of every grant it names.

What a client may change is decided by who holds an object now, read from its latest version: `edit` and `withdraw` change an object the client controls under the grant given, and `editOwn` and `withdrawOwn` one the identity controls with no grant. Whether the verifier attributes the object is not consulted, so the holder of an object that is never attributed can still change it, and the change counts for nothing; `publication` says so. `check` and `checkOwn` refuse what publishing or editing would refuse and write nothing, for a client that has work to do first, such as storing a body. `handOver(did)` gives an object the client holds to its author, and `handOver(did, grant)` gives it to the client of `grant`, a grant in force from the same author on the object's registry, which can be another grant to the same client; either is one update that changes the controller, the grant or both. `handOverTo(did, grant)` writes the same update for a grant the caller has read itself, and checks only that it is from the object's author and on its registry. `holderOf(versions)` says who holds an object, from its versions.

The client that publishes an object [pins the content](../../docs/plans/memeplex-reference-1436.md#content-availability) the object references. `publish` and `edit` take a reference as given and do not pin it.

`continue(did, grant, changes)` continues the publication `did` is part of under a grant in force to this client from the publication's author, on the publication's registry, whose scope allows its kind; `continueOwn(did, changes)` does the same under the client's own identity, which must be the author. Either creates an object that names the head of the chain and its last attributed version that is not a deletion, holding that version's fields with `changes` applied (a field given as `undefined` is removed). It needs nothing from the head's holder, and pins nothing.

`continueAt(did, { version, grant }, changes)` creates the same object for the object `did` at the version named (by default its latest that is not a deletion), without finding the head: it reads only the versions of `did` and does not depend on the attribution rules. The grant, if given, is one the caller has read (its user, client, registry and actions) and checked is in force; `continueAt` checks that it is to this client, from the object's author, on the object's registry and allows its kind. A continuation of an object that is not the head, or of a version that is not attributed, is created and does not count. `checkContinuation` refuses what `continueAt` refuses and writes nothing. `continue` and `continueOwn` call `continueAt` once they have found the head. The Keymasters' `memeplex-continue` uses it.

`edit`, `editOwn`, `withdraw`, `withdrawOwn`, `handOver`, `handOverTo`, `check` and `checkOwn` act on the object they are given and read only its versions, so they do not depend on the attribution rules. An edit keeps what the object's creation says it continues, and refuses a change to it. What a chain shows is changed through its head: a caller that changes a publication through any DID of its chain finds the head first, from the indexer (`publication.head`) where it has one, or with `head(did)`. `head` reads the chain from the node: back from `did` through what each creation says it continues, then on from each object of the chain to the objects the node's search (`queryDocs` on `memeplex.continues`) finds naming it. The search matches current data, so it does not find a continuation that is withdrawn; the walk back finds it only when `did` is that continuation or one after it, so a caller that has an indexer passes the head it reports. `publication(did)` reads the publication the same way.

`IndexerClient` reads an indexer over HTTP: whether it is `ready`, a `publication` (at a `versionId` when given), a `timeline`, `activity`, a `thread`, an object's `boosts` and `tags`, and an author's `feeds` and `collections`. A `publication` has `publishedIn`, and a collection's has its `contents` once the indexer has read its document (`readCollection` gives the rules). With `{ post: true }` it sends each read's lists in a POST body, which has no limit from the length of a URL. An answer that is not a success throws an `IndexerError` carrying the indexer's `status` and `body`; a `publication` with no attributed version is `undefined`.

## Publishing with the CLI

The Keymaster CLIs and the MCP server publish objects with this client (`memeplex-publish`, `memeplex-edit`, `memeplex-withdraw`, `memeplex-hand-over`, `memeplex-continue`, `memeplex-status`; [packages/keymaster/README.md](../keymaster/README.md#memeplex)). An object's fields are a JSON file. Keymaster states `v` and `author`, and `grant` when the object is published under one.

A post:

```json
{ "kind": "post", "text": "Every post is a DID." }
```

A reply. Keymaster adds the target's latest `versionId` as `targetVersion` when the file names none:

```json
{ "kind": "reply", "target": "did:cid:…post", "text": "And so is every reply." }
```

An article is a post with a title. Its text is a Markdown file given with `--body`, which Keymaster stores on the node and refers to as `content`; a post has `text` or `content`, not both:

```json
{ "kind": "post", "title": "On publishing", "summary": "Why every post is a DID." }
```

```bash
keymaster memeplex-publish post.json -r BTC:mainnet
keymaster memeplex-publish reply.json --grant did:cid:…grant
keymaster memeplex-publish article.json -r BTC:mainnet --body article.md
keymaster memeplex-status did:cid:…post
```
