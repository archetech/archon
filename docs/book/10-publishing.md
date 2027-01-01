# 10. Publishing: Memeplex

**At the end of this chapter** you can publish on Memeplex, Archon's publishing protocol: as yourself, under your own key, and as a client that publishes for its users under grants they give it. You will know when a publication counts, and how to read what counts back from an indexer.

**It needs** chapter 3, and chapter 7 for content stored on the node. Publishing for real needs a node that anchors on one of the chains Memeplex permits, and reading needs a node that runs the Memeplex indexer behind its Drawbridge.

**Examples:** `own-post.ts`, `client-grant.ts` and `status.ts`, all run in-process, in `examples/10-publishing/`. `own-post.py` is `own-post.ts` in Python, run against a node.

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

The examples run on a node in their own process, which has no chain. Each one anchors what it publishes itself with `anchor` from [`node.ts`](../book/examples/10-publishing/node.ts), which puts the operations waiting for `BTC:mainnet` in a new block, as the node's chain mediator does when it finds its batch. On a real node, the mediator does this, and an operation waits for the next batch that the mediator anchors.

## Publishing as yourself

Keymaster's Memeplex commands act as the wallet's current identity, or as the identity named by the `identity` option, which leaves the current identity as it is:

- `memeplexPublish(object, { registry })` publishes an object under the identity's own key, with the identity as the author, on a permitted registry that the node supports. It fills in `v` and `author`, checks the object against the schemas, and returns its DID. The identity itself must not be on `local`, because the assets of a `local` identity are created on `local`.
- `memeplexEdit(did, object)` writes a new version. An edit replaces the whole object, so it states every field; a field it leaves out is removed.
- `memeplexWithdraw(did)` deletes the asset. The publication becomes a tombstone once the deletion is anchored; its earlier versions can still be resolved.

The `body` option carries the text of a post or a paper, in Markdown. Keymaster stores it on the node, exactly as given, and the object's `content` refers to it as `{ cid, type, bytes }`. The same option carries the JSON document of a feed or a collection (see Kinds). For a paper, the `pdf` and `source` options carry the files' bytes in base64; each is stored on the node, and its type is taken from its bytes (`paperFileType` in `@didcid/memeplex`): a PDF, and LaTeX or a gzip archive for the source. What is stored is checked first, so nothing is stored for an object that would be refused, and the node pins what it stores.

<!-- example: 10-publishing/own-post.ts -->

The verifier attributes the longest run of versions, from the creation on, that satisfy its checks. A version that waits for its block leaves it and the versions after it pending; a version that fails a check ends attribution there, and the earlier versions stay attributed. The publication shows its last attributed version.

The verifier is a TypeScript package, so a Python app reads its verdict from the node's indexer, with `memeplex_status` (see Reading, below). The indexer has nothing for an object until its creation is anchored. The example runs against the book's test node, which anchors on request, as `node.ts` does for the TypeScript examples:

<!-- example: 10-publishing/own-post.py -->

## Publishing for users, as a client

A client publishes for a user under a grant: an asset that the user creates and signs, naming the client and what it may publish.

1. **The client asks.** `memeplexRequestGrant(name, { actions, registries })` creates a grant request, an asset the client controls on `hyperswarm`, valid for an hour, and returns `archon://auth?grant=<DID>`, the link a wallet opens. `registries` defaults to the permitted registries the client's node supports; a grant is created on one of them, and the client publishes everything for that user there. `actions` defaults to none listed, which asks for every kind.
2. **The user grants.** The user's wallet shows the request in its Auth tab: who asks, what for, and on which registries, of those the wallet's own node also supports. When the user approves, it creates the grant, `{ memeplexGrant: { v, client, request, actions?, expiresAt? } }`. Keymaster's `createGrant(link)` is what the wallets call.
3. **The client finds it.** The wallet sends nothing back. The client finds the grants that name its request with `findGrants` from `@didcid/memeplex/client`, or a signed-in user's grants with `grantsFrom`. Anyone who saw the link could create a grant that names it, so the client checks whose grant it is before it publishes anything.
4. **The client publishes.** `memeplexPublish(object, { grant })` publishes for the grant's user, on the grant's registry. It refuses a grant that is to another identity, revoked, or not anchored yet, and a kind the grant does not allow.

<!-- example: 10-publishing/client-grant.ts -->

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

Each of these is a claim by whoever publishes it and attributes nothing to anyone else. The full list of fields is in [the reference](../plans/memeplex-reference-1436.md).

## Reading

The Memeplex indexer (the `memeplex` Compose profile) reads every object and grant on its node, runs the verifier over them, and serves what counts: a publication with its versions and responses, timelines, threads, an author's activity, search and tags. It reads every DID when it starts and then follows the node's changes. Drawbridge serves its reads at `/memeplex`. An app reads it with `IndexerClient` from `@didcid/memeplex/client`.

`memeplexStatus(did)` asks the node's indexer, through Drawbridge, what it makes of an object: its `state` (`published`, `withdrawn`, `pending` or `none`), each version with whether it is attributed, the index of the version shown (`current`) and the object as published, and for a publication with continuations its `chain` and `head`. It is `null` until the object's creation is anchored, because the indexer lists nothing before that, and it throws when the node runs no indexer. The Keymaster must be connected to the node's Drawbridge (`DrawbridgeClient`). The example serves the indexer from its own process, with `startIndexer` from `node.ts`.

<!-- example: 10-publishing/status.ts -->

## Running a site

Memepool is a Memeplex client run as a service, with pages for reading and writing (the `memepool` Compose profile). Users sign in with their wallets and grant it the right to publish for them; it publishes under those grants with its own key, kept in a wallet of its own. A Memepool site can run on a node, or on a host of its own with only the Memepool service and an indexer, using a remote node's Drawbridge: `docker/memepool-host` does that, and the remote Drawbridge must not charge for its API (chapter 9). Chapter 13 builds a smaller publishing site from this chapter's code.
