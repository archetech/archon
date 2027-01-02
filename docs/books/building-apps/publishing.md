# 10. Publishing: Memeplex

*The examples in this book were checked against Archon 0.18.0.*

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

*Memeplex edition (v0.17.0): [did:cid:bagaaierafldinhx6pe3azfedowcqv6pfzc5zwyqr2jkmss7f6hu5ppvdzgia](https://4tress.org/memepool/p/did:cid:bagaaierafldinhx6pe3azfedowcqv6pfzc5zwyqr2jkmss7f6hu5ppvdzgia)*
