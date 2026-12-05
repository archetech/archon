# Memeplex: Publishing That Belongs to Its Authors

## A Manifesto and White Paper, v2.0

**Abstract**

Publishing should belong to the people who do it. A published work should carry its own evidence of who wrote it, when, and every revision since, and it should stay readable and citable whatever becomes of the site where it first appeared. Memeplex is an open publishing protocol, built on the [Archon](WHITEPAPER.md) decentralized identity system, that aims to make this true for every kind of published work and every kind of author. Today it publishes posts, articles, papers, replies, reviews, ratings, tags and feeds. Each one is an Archon asset with its own DID and its own signed history, anchored on a public chain. An author publishes under their own key, or through an application that holds a public, scoped and revocable grant and never holds the author's key. One public rule decides what each author has published, so anyone can rebuild the record from evidence that any Archon node holds, while each site and each reader chooses what to show. Memepool is the first application. Part I of this paper states the vision. Part II describes exactly what exists today. Part III describes what we intend to build and have not built.

---

## Table of Contents

**[Part I: The Vision](#part-i-the-vision)**

1. [What Publishing Should Be](#1-what-publishing-should-be)
2. [Four Convictions](#2-four-convictions)
3. [One Graph for Every Kind of Work](#3-one-graph-for-every-kind-of-work)

**[Part II: How It Works Today](#part-ii-how-it-works-today)**

4. [The Model](#4-the-model)
5. [Object Kinds](#5-object-kinds)
6. [A Graph Anyone Can Reconstruct](#6-a-graph-anyone-can-reconstruct)
7. [Revocation and Its Limits](#7-revocation-and-its-limits)
8. [Moderation Without a Central Authority](#8-moderation-without-a-central-authority)
9. [Anchoring](#9-anchoring)
10. [Memepool, the Reference Client](#10-memepool-the-reference-client)
11. [Keymaster and Other Clients](#11-keymaster-and-other-clients)
12. [Security Considerations](#12-security-considerations)
13. [Comparison with Other Open Social Protocols](#13-comparison-with-other-open-social-protocols)

**[Part III: What Comes Next](#part-iii-what-comes-next)**

14. [Directions](#14-directions)
15. [Open Questions](#15-open-questions)

---

## Part I: The Vision

This part says what we want publishing to be. The vision is ahead of the software. Part II says exactly what exists today, and Part III lists what we intend to build and have not. Wherever this part names a capability that does not exist, it says so with the words "not built yet" and points to Part III.

## 1. What Publishing Should Be

To publish is to put a work before the public under your name, so that others can read it and answer it. That act should leave a record that belongs to the author and that anyone can check. Today it usually leaves a row in someone else's database.

On a platform, the account, the work and the list of readers are the platform's records. The platform says who wrote a post. It keeps whatever history of the post it chooses, and it can change the post or remove it. When an author leaves, the readers who followed them stay behind, because they followed an account on that platform. When the platform closes, the work closes with it. An application that posts for an author holds either the author's key, with which it can sign anything as the author, or a token to the platform's server, whose records alone show what the application did with it. Federation spreads this power across many servers. An account still belongs to the server that hosts it.

Each kind of work also lives apart from the others. Papers sit in journals and preprint archives, articles on their sites, conversation on social networks, data in repositories, books with their publishers. They refer to each other by addresses that break, and to text that can change after it is cited. A review cannot show a reader which draft of a paper it reviewed. A correction does not travel with the work it corrects. The links between kinds of work are the weakest part of the record, and they are where scholarship and public argument meet.

Memeplex is our answer. Every publication is a DID: a permanent identifier with a signed history of versions, in which each version is named by a hash of its content and dated by the public chain that anchored it. An author signs for themselves, or authorizes an application with a public grant that the application cannot exceed. One deterministic rule, applied to evidence that any Archon node holds, decides what each author has published. No platform stands between an author and the record of their work.

The design rests on four convictions. Each one has a cost, and we state the costs with the convictions.

## 2. Four Convictions

### 2.1 Authors own their work

An author's identity, publications and audience belong to the author. Applications and sites are tools the author chooses. Any of them can be replaced, and an author who leaves one should be able to take everything with them.

The identity is an Archon DID whose key stays in the author's own wallet. No site holds it, so no site can lose it or sign with it. Each publication is a DID that records its author, and it stays attributed to that author whichever site the author uses next. An application publishes for an author only under a grant, which is a public statement signed by the author: this application may publish these kinds of work for me, until this date or until I revoke it. The application signs with its own key. A reader who follows an author follows the author's DID. When a reader follows `name@domain`, the address is looked up once and the DID is what is kept, so the follow survives the author's move to another site, and survives the domain giving the name to someone else.

An object published through one application can be handed to the author's own key, or to another application the author has granted. The protocol and the command-line tools do this today. Memepool's pages do not offer it to their users yet (not built yet, §14.8).

Holding this conviction has costs. Authority given by a grant is public, and it begins and ends at a block on a chain. A revocation takes effect when it is anchored, not when the author presses a button. An application keeps control of what it published: revoking its grant stops it from publishing more, and no one can make it delete what it published before. An author who holds their own key must also keep it safe. An Archon wallet is backed by a recovery phrase and a leaked key can be rotated, but an author who loses both the key and the phrase loses the identity.

### 2.2 A verifiable public record

Anyone should be able to check who published what, when it was published, and every revision since, without trusting a server.

Every version of a publication is named by the content identifier of the operation that made it, so a version cannot be altered without changing its name. Every version is signed. Every version is anchored in a block of a public chain, and the publisher cannot place a version in an earlier block than the one it reached. A response names the exact version it answers. Together these make publishing a permanent, citable record: a citation of a version points to fixed words and a fixed signer, and the history of a work shows each change and when it was made.

This conviction has costs. A publication counts only after a chain anchors it. On Solana with default settings that takes a minute or two; on Bitcoin it takes ten minutes or more. Someone pays a fee for every batch of operations anchored, and today that is the operator of the node that anchors them. Nothing can be erased. Withdrawing a work adds a final version that withdraws it. The earlier versions remain in its history, and copies remain wherever they were copied to. An author who regrets a sentence can withdraw it and cannot unpublish it. The same property is what lets a reader trust a citation. Finally, a content identifier proves that bytes are the right ones and does not keep them available. A work stays readable while some node keeps a copy.

### 2.3 Every kind of publishing

Posts, articles, papers, books, periodicals, reviews, data and media should form one graph, so that scholarship, journalism and conversation can cite each other and respond to each other.

Each kind of work has its own conventions: a paper has coauthors and an abstract, and a review has a verdict. All kinds share one identity scheme, one history of versions, one rule of attribution and one way of citing. A rating of an article and a review of a paper are the same kind of evidence, read the same way by every client.

Today Memeplex has six kinds: posts (which include articles, boosts and quote posts), papers, replies (which include reviews), ratings, tags and feeds. Books and periodicals, audio and video, the data and code behind a work, responses to one passage of a text, and stated relations such as a translation or a correction are not built yet (§14.1 to §14.5).

Authors come in more than one kind too. A person publishes. A software agent publishes the same way, under its own DID or as an application a person has granted, and a reader can see which. An agent's output then carries the same evidence as anyone else's. A group of people publishing as one author is not built yet: an author today is an identity that signs with its own key (§14.1).

This conviction has costs. Every object of every kind is a DID that every node stores, replays and indexes, so the graph grows with everything anyone publishes. A node has held a million objects, and how far that goes is an open question (§15). The rules for a version of the protocol never change once published, so each new kind or field is a new version of the protocol, implemented in every verifier, wallet library, indexer and client. The format grows slowly. In return, a record means the same thing to every reader, and keeps meaning it.

### 2.4 Moderation is the reader's choice

No central authority should decide what exists or how it ranks. Each site and each reader chooses their own filters, and nothing is deleted from the network.

The protocol has no moderator and defines no ranking. Every object that passes the publication rule is a publication. A site applies block lists to the views it serves, and can use lists that others maintain. A reader chooses labellers, which are authors whose tags the reader trusts, and chooses which labels hide a work. A reader's way of reading can be published as a feed, which others can read through, subscribe to or copy. Labels are signed publications like any other, so anyone can see who labelled what, and a reader can see whose judgment hid a work.

This conviction has costs. Nothing is deleted from the network. A site can refuse to show a work, and the work still resolves on any node that holds it. Each site does work that a platform would otherwise do for everyone, and a site's defaults are its own editorial choice, which it answers for. A chain fee is a cost and is not a limit on spam, so sites and services set their own limits. A view of everything published, which is where spam arrives first, is not built yet (§14.6).

## 3. One Graph for Every Kind of Work

"Universal" means two things: every kind of published work, and every kind of author, in one graph.

In that graph a review cites the exact revision of the paper it reviewed. A paper names the exact version of the dataset its results come from. A post quotes a chapter of a book. A correction names the article it corrects, and a translation names the wording it follows. Each of these is signed by its author, dated by a chain, readable from any Archon node, and attached to a version of its target that cannot change underneath it. The first of these works today. The others are not built yet: datasets (§14.4), books (§14.1) and stated relations (§14.5).

A graph like this makes several things possible that separate platforms cannot offer.

**Citations that hold.** A reference to a version is a reference to fixed bytes and a fixed signer. When a work is revised, the version that was cited remains in its history, and a client can show exactly what changed since.

**Responses that cross kinds.** A reply to a paper with a verdict is a review. A rating can assess an article, and a tag can label any publication. A paper's reviews, the replies to them and the posts that boost or quote the paper all name it, so every client can gather them around it in the same way.

**A record that follows the author.** An author's body of work is the histories of their publications, not a profile on a site. Any client can show it, and it does not depend on any one site continuing to exist.

**Agents held to the same evidence.** An agent that publishes under its own DID, or under a grant from a person, leaves the same signed record as a person, and the grant says publicly what the person allowed.

**Moderation that can be inspected.** Labels are publications. A reader can see who labelled a work and why it was hidden, and can choose different labellers.

The graph is open. Any client can publish into it, and any indexer can read it. Two indexers over the same evidence agree on what was published and by whom, so clients can differ in how they present the graph, and readers can compare what each one shows. The rule, the formats and the schemas are public, and so is all the software described in Part II.

---

## Part II: How It Works Today

This part describes Memeplex as implemented in the Archon repository: the verifier (`@didcid/memeplex`), the indexer service, the Memepool service and pages, and the Keymaster commands. Everything in it exists. The normative detail is in the [design](plans/memeplex-1436.md), its [reference](plans/memeplex-reference-1436.md) and the JSON Schemas in [`share/schema/memeplex/v1`](../share/schema/memeplex/v1).

## 4. The Model

### 4.1 Parties and keys

```mermaid
flowchart LR
    U["User"] -->|"holds key in"| W["Wallet"]
    W -->|"signs grant"| G["Grant (asset of the user)"]
    C["Client (agent DID with its own key)"] -->|"signs"| O["Object (asset of the client)"]
    O -->|"names"| G
    G -->|"names"| C
    N["Archon node (Gatekeeper)"] -->|"stores histories, gossips"| O
    N -->|"queues for anchoring"| B["Chain (BTC, ZEC, ETH, SOL)"]
    I["Indexer"] -->|"reads versions"| N
    R["Reader"] -->|"reads views"| I
```

- The **user** has an Archon agent DID whose private key is in their wallet.
- A **client** is an application with an agent DID and a key of its own. It publishes for users who have granted it.
- The **author** of an object is the user to whom it is attributed. The **publisher** is the DID that signs and controls the object: a client under a grant, or the author under their own key.
- An Archon **node** runs a Gatekeeper, which validates operations, stores DID histories, gossips them to other nodes and queues them for anchoring.
- An **indexer** reads histories from a node and computes publications from them. A **reader** chooses an indexer and a client, and applies their own view.

Memeplex adds no rule to what an Archon node accepts. It is an interpretation of accepted histories: which versions count as an author's publications.

### 4.2 Objects

An **object** is an Archon asset whose data holds a `memeplex` member. Every object states `v` (the rules it follows, `1`), `kind` and `author`, and names the `grant` it is held under unless its author publishes it under their own key:

```json
{
  "memeplex": {
    "v": 1,
    "kind": "post",
    "author": "did:cid:example-alice",
    "grant": "did:cid:example-alice-grant",
    "text": "Every post here is a DID.",
    "tags": ["archon", "memeplex"]
  }
}
```

An object's `author` is only a claim. Anyone can write any DID there; the rule in §4.5 decides whether the claim is attributed. Each change to an object is a new version of its DID, named by its `versionId`, the canonical CID of the operation that made it. Deleting the DID (Archon's `revokeDID`) adds a final version that **withdraws** the object.

### 4.3 Grants

A **grant** is an asset that the user creates and signs, whose data is the authorization:

```json
{
  "memeplexGrant": {
    "v": 1,
    "client": "did:cid:example-memepool",
    "actions": ["memeplex:post", "memeplex:reply", "memeplex:tag"],
    "expiresAt": "2027-06-30T00:00:00Z"
  }
}
```

- `client` names the client's DID. It must differ from the user, who needs no grant to sign their own objects (§4.6).
- `actions` limits which kinds the client may create (`memeplex:post` permits posts and papers, and `memeplex:reply`, `memeplex:rate`, `memeplex:tag` and `memeplex:feed` permit replies, ratings, tags and feeds). A grant without `actions` permits every core kind. A single-purpose client asks for fewer, so that a compromised client can do less in the user's name.
- `expiresAt` ends the grant's authority at a block time. `request` (not shown) names the grant request the grant answers and carries no authority.

A grant is **valid** when its data matches the grant schema, its creation was signed by the user who controls it, it names a client other than that user, it carries no Archon `validUntil` (which would let nodes delete its history), and it was created on one of four **permitted registries**: `BTC:mainnet`, `ZEC:mainnet`, `ETH:mainnet` or `SOL:mainnet-beta`. A grant on any other registry, including Archon's free `hyperswarm` registry and every testnet, is void, and adding a registry is a protocol revision. A grant created by someone else and transferred to the user confers nothing, because the grant's user is whoever created it.

The user changes `actions` or `expiresAt` with a **scope update**, an update that changes nothing else. Any other kind of update ends the grant: normally a deletion, but also a change of client, a transfer or a change of registry.

### 4.4 Authority is an interval

A grant and every object published under it are on the same chain. Each anchored version has a **position**: the block that anchored it. Positions are compared by block height only, because finer positions within a block are not stable evidence across chains and nodes, so two versions anchored in the same block are unordered.

A valid grant permits an operation at position `P` when:

```text
the grant's creation is in a lower block than P
and P is in a lower block than every anchored version that ended the grant
and no anchored scope update shares P's block
and P's block time is before the expiresAt of the scope in force at P, if it has one
```

The **scope in force** at `P` is the latest of the creation and the anchored scope updates before `P`. When an object is created, the scope in force must also permit its kind. A version that is not anchored yet has no effect: an object created before its grant is anchored stays pending, and a revocation submitted but not anchored has not ended anything.

Blocks are compared because a publisher chooses the timestamp in its own signature and could backdate it, but cannot place an operation in an earlier block. Expiry uses block time, which the chain sets. Block times are not strictly increasing, so expiry is approximate: a block mined just after the deadline can carry a time just before it. Revocation, which is a position, is exact.

### 4.5 One rule for publication

The verifier reads an object's history in order and attributes its longest prefix of versions that pass every check:

| Check | Creation | Each later version |
|---|---|---|
| Shape | Valid under its kind's schema and the checks the schema cannot express | The same; a deletion has no data to check |
| Author and publisher | The grant's user is `author`, and the creation's controller is the grant's client | The controller is the same client, unless the version is a handover (§4.7) |
| Scope | The scope in force permits `kind` | Covered by the creation's permission |
| Identity | Fixes `author`, `kind`, `target`, `grant`, controller and registry; no `validUntil` | Keeps them; only a handover changes the controller or `grant` |
| Position | Anchored on the grant's registry, inside the grant's authority interval | The same, under the grant the object is held under at that version |

A version that is not anchored yet leaves it and every version after it **pending**. A version that fails a check ends attribution for it and every version after it. Neither erases the versions already attributed, and a creation that fails can never become a publication through a later edit.

**The publication is the last attributed version.**

| Result | Publication state |
|---|---|
| Creation pending | `pending`: not shown as verified authorship |
| Creation fails | `none`: no publication |
| Last attributed version is a creation or an edit | `published`: shown and counted |
| Last attributed version is a deletion | `withdrawn`: a tombstone, no longer counted |

The same state applies everywhere an object is counted: timelines, threads, ratings, labels and coauthor confirmations. For example, a rating created at block 20 and edited at block 30, whose grant is revoked at block 40 and which the client then deletes at block 50, remains the rating from block 30: the deletion came after the grant ended and is not attributed. Had the deletion been anchored at block 35, the rating would be withdrawn.

A version whose `v` the verifier does not support is neither attributed nor rejected. When it is the creation, the object's state is `unsupported`. When it is a later version, attribution stops before it, and the publication stays the last attributed version. This lets a later version of the rules add fields without older verifiers misreading them.

### 4.6 Publishing under the author's own key

An author can publish without any client. Such an object names no `grant`, and its controller, at every version, is its `author`. There is no scope, so any kind is permitted, and there is no expiry or revocation, because the author signs every version. The object is created on a permitted registry and carries no `validUntil`, for the same reasons as a grant, and each version counts once it is anchored there, in whatever block. Withdrawal is a deletion, as for any object.

### 4.7 Handing an object over

Only an asset's controller can change it. Without a way to pass that control on, the end of a grant or the shutdown of a client would leave its objects with no one who could edit or withdraw them. A **handover** passes it on.

An object's **holder** is its controller together with the grant it names: a client with one of the author's grants, or the author with no grant. A handover is an update, signed by the outgoing holder, that changes the holder (the controller, the `grant` or both) and nothing else. The new holder is either the author with no `grant`, or a client of the author's with a grant from the author, on the object's registry, that permits an operation at the handover's position. That can be another client, or the same client under a newer grant.

```mermaid
flowchart LR
    A["Held by client A under grant 1"] -->|"handover signed by A"| U["Held by the author, no grant"]
    A -->|"handover signed by A"| B["Held by client B under grant 2"]
    A -->|"handover signed by A"| A2["Held by client A under grant 3"]
    U -->|"handover signed by the author"| B
```

A handover is attributed when the version before it is attributed and the handover is anchored on the object's registry. It needs no authority from the outgoing holder's grant, so a client whose grant has expired, been narrowed or been revoked can still hand its objects on. The new grant's scope is not consulted, because a scope limits creations and the object already exists. After a handover, each later version is checked against the new holder as if it had created the object, and an object can be handed over any number of times.

An update that changes the holder and anything else is not attributed, and neither is one whose controller does not match the grant it names. Archon's general asset transfer (`transferAsset`) changes the controller and not `grant`, so it is not a handover and ends attribution. An author cannot take an object from a client: only the client can sign the handover.

### 4.8 Reading the evidence

A verifier needs every version of an object's DID and of each grant those versions name. An Archon Gatekeeper returns them from `POST /api/v1/dids/versions`, each with its document, data, registration, `versionId` and the block that anchored it. The Gatekeeper decides what each version is and where it was anchored; the verifier never reads or applies an operation. A reader who does not trust a particular node can run their own, or compare the results of several.

### 4.9 Asking for a grant

A client asks for a grant with a **grant request**: an asset the client creates on `hyperswarm`, whose data is a `memeplexGrantRequest` with the client's display name, the actions it asks for, an optional expiry, and the `registries` it can publish on. The client shows it as a link a wallet opens (`archon://auth?grant=<DID>`), a QR code or a DID to paste.

The wallet reads the client's DID from the request's controller at its first version only, because an asset's owner can change its contents and transfer it to an identity that signed nothing. It shows the client's DID, the name (as the client's own claim) and the requested scope. The user approves that scope or a narrower one and chooses a registry among those the request lists that the wallet's node supports. Nothing is created until the user approves, and the wallet sends nothing back: the client finds the grant on the node by querying for grants that name it.

### 4.10 A client's stated address

A grant names its client by DID. A client can also state where it can be found, as a service entry on its own DID document with the id `#site`, the type `Site` and an `https` address as its endpoint. The Keymaster commands `publish-site <url>` and `unpublish-site` write and remove it (and the MCP tools `archon_publish_site` and `archon_unpublish_site`), accepting only an `https` address whose host is a domain name, with no user name or password. A Memepool service states its own at each start, from `ARCHON_MEMEPOOL_PUBLIC_URL`, and removes the entry when that is unset or is not an address it accepts. The wallets show it under a grant's client, both when reviewing a request and in the list of grants, worded as the client's own statement ("Says it is at ..."), and fetch nothing from it.

The entry proves nothing about the site. Only the holder of the DID can write it, so it says where the client says it is, but anyone can write any address on their own DID. A reader who relies on it has to confirm that the site at that address names the same DID; a Memepool reports its DID at `GET /api/v1/config`. The Memepool pages do not show which client published a work.

## 5. Object Kinds

Six core kinds describe what an author is doing. A **response** is an object that names one version of another object as its `target` and `targetVersion`. It is a role, not a kind.

| Kind | Meaning | Variations |
|---|---|---|
| `post` | Say or share something | A `title` makes it an article. A `target` makes it a boost, or a quote post if it also has a body. |
| `paper` | Publish scholarly work | A Markdown body, `title`, `summary` (the abstract) and `authors`; optional PDF and source downloads |
| `reply` | Answer another object | A `verdict` makes it a review |
| `rating` | Assess another object | A score with the author's own `min` and `max` |
| `tag` | Describe another object | A word is a label; a single emoji, or an `image` (a custom emoji), is a reaction |
| `feed` | Publish a way of reading | A `title` and a JSON document of lists (§8.3) |

A reply to a paper might look like this:

```json
{
  "memeplex": {
    "v": 1,
    "kind": "reply",
    "author": "did:cid:example-carol",
    "grant": "did:cid:example-carol-grant",
    "target": "did:cid:example-paper",
    "targetVersion": "bagaaierafqax4buhcduf5oqzscbmhneomb2ewnf3z5j6rdxiomxidboz7vea",
    "verdict": "minor revisions",
    "text": "The convergence argument holds, but section 4 assumes a single chain."
  }
}
```

Text is GitHub Flavored Markdown, inline in `text` (up to 10,000 characters) or on IPFS, referred to by CID in `content`. Raw HTML is never rendered, links are followed only to `https:` and `did:`, and remote images are not loaded, because loading them tells their host who is reading. Text embeds a version of an object or an image asset with Markdown image syntax, `![alt](did:cid:…?versionId=…)` or `![alt](v:<versionId>)`. A paper lists its coauthors in `authors`, but only the publishing author is attributed; a listed coauthor confirms a revision with a `coauthor` tag on it. A rating states its own scale. Claimed dates (`firstPublished`, `original`) are the author's claim; the only established time is the block that anchored the version.

Every kind has a JSON Schema (draft 2020-12), and the [reference](plans/memeplex-reference-1436.md#object-format) gives every field, rule and example. The rules for a given `v` never change: any change to what is valid, including a new optional field, comes with a new `v`. The current verifier recognizes only the six core kinds (§14.10).

## 6. A Graph Anyone Can Reconstruct

### 6.1 References remember what was read

A response names its target by DID and by the `versionId` it was made on, so a review of the second draft of a paper stays a review of the second draft when the paper is edited. If that revision is ever displaced from the target's history, a client says so and never shows a different revision. A CID guarantees that the bytes it names are the right ones, not that anyone still has them (§12).

### 6.2 Indexers follow a Gatekeeper

The Memeplex indexer (`services/memeplex-indexer`) reads an Archon Gatekeeper and nothing else. It reads every version of every DID the node holds, keeps Memeplex objects and grants, and then follows the Gatekeeper's change log (`GET /api/v1/changes`) to read again each DID whose history changed. A change to a grant's history causes every object under that grant to be attributed again. The index is held in memory, rebuilt at each start, and serves no views until the first full read is done. Every view is derived from the versions held, so an index built from nothing gives the same answers as one kept up to date, and two indexers over the same evidence can be compared publication by publication.

Its views include one publication (optionally at a version), the timeline of up to 1,000 authors, an author's activity, a thread, the responses to an object, an author's published feeds, and a paper's coauthor status. Only attributed objects appear in any view. Because it reads complete histories, it also finds objects whose latest version is an unauthorized edit or deletion, which a query over current data would miss.

A client reads publications from an indexer it runs or chooses, and that trust can be checked because the rule is public and deterministic. Clients can present the graph differently while agreeing on what was published by whom.

## 7. Revocation and Its Limits

Revocation and expiry end a client's future authority and keep its past. When a grant ends:

- New objects that the client creates under it are not attributed.
- Edits and deletions that the client makes to objects it holds under the grant are not attributed, and the objects are frozen at their last attributed versions. This includes a deletion: an object the client deletes after its grant ended stays published at its last attributed version, although its DID resolves as deactivated.
- Everything the client published while the grant was in force stays attributed. Revocation needs no list of what the client published.
- The client can still hand each object to the author, to another of the author's clients, or to a new grant the author gives the same client (§4.7). This works only while the object's last version is attributed. Once the client has made an edit or a deletion that is not attributed, attribution has ended for every later version, a handover included, and the publication stays at its last attributed version for good.

The consequences should be understood before relying on the system:

- **A user cannot force a client to delete anything.** A compromised client keeps control of what it published. Revoking the grant stops it from publishing more, and the user can publish replies or labels of their own, but the earlier objects remain attributed.
- **A client that disappears leaves its objects readable and uneditable.** If it never handed them over, no one can edit or withdraw them.
- **Revocation takes effect at a block, not at a button.** Until the deletion of the grant is anchored, the client can still publish under it. How long that takes depends on the node's mediator, its funding and the chain; there is no fixed upper bound. The wallets show a revocation as requested, submitted and then effective, and warn that the client can still act until it is effective.
- **To withdraw work before revoking,** the client must delete it and the deletion must be anchored in an earlier block than the revocation. Submission order is not enough. If containment matters more, revoke at once and accept that pending withdrawals may not count.
- **Revocation is not erasure.** Earlier versions remain in the history, and copies already fetched remain wherever they were fetched to.

An object the author holds under their own key has no grant to end. It stays the author's to edit, withdraw or hand to a client, and anyone who holds the author's key can do the same.

## 8. Moderation Without a Central Authority

The protocol has no moderator and no ranking. Every object that passes the publication rule is a publication. Moderation is a choice of view, made by sites and readers, and none of it deletes anything from the network.

```mermaid
flowchart LR
    H["Histories on an Archon node"] --> A["Publication rule"]
    A --> P["Every publication"]
    P --> S["Site block lists"]
    S --> F["Reader's feed: follows and hidden authors"]
    F --> L["Labels from the reader's labellers"]
    L --> V["What the reader sees"]
```

Each step only narrows or annotates what the step before it produced.

### 8.1 Block lists, for a site

A **block list** is an ordinary Archon group of author DIDs and object DIDs. A site applies lists, its own or others', by naming their group DIDs in `ARCHON_MEMEPLEX_BLOCKLISTS`. A blocked object, or any object by a blocked author, is left out of every view the site's indexer builds, and a blocked reply takes every reply under it out of its thread. Responses by other authors to a blocked object are not blocked themselves. Lists are applied when a view is built, so removing a DID restores its content without a rebuild. The Gatekeeper still resolves a blocked DID and IPFS still serves its content: a block list affects one site's view.

### 8.2 Labels, for a reader

A **label** is a word tag published by a DID the reader trusts, called a **labeller**. Any author can be a labeller; there is no report button. A reader names their labellers and the labels that hide a publication (for example `spam` and `nsfw`). The indexer returns with each publication the word tags those labellers applied to the version shown, marking those the reader hides by, and the client collapses a marked publication to one line naming the label and who applied it, with a way to show it anyway.

### 8.3 Feeds, the reader's own lists

A **feed** is a way of reading: the authors to follow and to hide, the labellers to trust and the labels that hide. Follows are private unless the reader publishes a feed: the protocol publishes no follow graph. A published feed is a `feed` object whose `content` refers to a JSON document of its lists, and anyone can read through it or build on it. A hosted indexer still learns the authors and labellers it is asked about; a reader who wants to keep that from every service runs their own node and indexer.

## 9. Anchoring

Archon nodes gossip operations as soon as they are submitted. A mediator records a batch of queued operations in one chain transaction, and every node that follows the chain imports the batch with its block position (§7.3 of the [Archon white paper](WHITEPAPER.md#73-blockchain-registries)). Memeplex uses this unchanged on the four permitted registries:

| Registry | Chain | Anchor |
|---|---|---|
| `BTC:mainnet` | Bitcoin | `OP_RETURN` output |
| `ZEC:mainnet` | Zcash | Transparent `OP_RETURN` transaction |
| `ETH:mainnet` | Ethereum | Event from the canonical `ArchonRegistry` contract |
| `SOL:mainnet-beta` | Solana | Memo-program instruction |

The life of a publication, from grant to attributed version:

```mermaid
sequenceDiagram
    participant W as Wallet (user key)
    participant C as Client (client key)
    participant N as Archon node
    participant B as Chain
    participant I as Indexer
    C->>N: Create a grant request (hyperswarm, one hour)
    C-->>W: Grant link or QR code
    W->>N: Create the grant on a chosen registry
    N->>B: Anchor the grant in a batch
    C->>N: Find the grant and wait until it is anchored
    C->>N: Create the object on the grant's registry
    N->>B: Anchor the object in a later batch
    I->>N: Read changes and versions
    I->>I: Attribute: the object is published
```

**Before an object is anchored, it is not a publication.** The indexer does not show a pending creation in any view. A pending edit leaves the previous attributed version shown, and a pending withdrawal leaves the object published. Memepool shows authors their own pending actions as done, with a note that they wait to be anchored, and shows them to no one else. How long anchoring takes depends on the chain's block time and on how often the node's mediator submits a batch, and the first publication under a new grant also waits for the grant to be anchored in an earlier block.

**Anchoring costs money.** Each batch is a chain transaction whose fee is paid by the operator of the node whose mediator submits it. A batch spreads that fee over every operation in it, but it is not a rate limit: services and indexers apply their own limits against spam.

## 10. Memepool, the Reference Client

Memepool is a Memeplex client run as a service (`services/memepool`), with web pages (`apps/memepool`) that the service serves. It runs in production at one site, and a node offers it through Drawbridge at `/memepool`. The [service README](services/memepool/README.md) describes it in full.

**Sign-in and grants.** A user signs in by answering an Archon challenge with their wallet, so the service knows which DID it is talking to without holding any secret of the user's. The user then grants the service from the wallet, through a grant request that lists the permitted registries the service's node supports. The service keeps no record of grants: it finds a signed-in user's grants on the node each time it needs them. A new object goes under the earliest grant in force whose scope allows its kind, and an edit under the grant the object is held under. Before creating anything, the service refuses what it can tell would never be attributed, such as an invalid object or a kind the user's grants do not allow.

**Content.** The client that publishes an object pins the content it refers to. Memepool stores an article's or paper's Markdown body on its node's IPFS, which pins it, and refuses a reference to content it did not store. The exception is an object that another client handed to it: an edit there may keep the references the object already has, to content the other client stored and Memepool has not pinned. Memepool also stores the images users embed (as Archon image assets on `hyperswarm`, owned by the service) and a paper's PDF and source files. The pages read an article's body from the node by CID, so an article published through one Memepool site can be read through any Archon node that can fetch the content.

**Feeds and following.** A user's feeds and settings are Archon vaults that the service creates and owns, with the user as the only member, so only the service's key and the user's key can read them. A feed can include other feeds, and a user can publish one for anyone to read through, subscribe to or copy. A user follows an author by DID or by `name@domain`; the service asks the domain for the DID at `/.well-known/names/<name>`, and the feed stores the DID. An author's name is shown as their own claim beside their DID, and an address only when its domain confirms it.

**Administration.** A site names its admins by DID. An admin can see the service's status and maintain the site's own block list, a group the service owns. Labellers, featured authors and a default feed are configuration.

| Memepool holds | Memepool never holds |
|---|---|
| Its own agent DID and key, in its own wallet | Any user's DID key |
| Sessions, in memory | A list of users or grants |
| Users' feeds and settings, in vaults it owns with each user as a member | Users' follows in public form, unless a user publishes a feed |
| The content it stored for what it published, pinned on its node | Content it did not store |

Because the objects are controlled by the service's key, a Memepool site that loses its wallet becomes a new client that nobody has granted. What it published stays attributed, but no one can edit or withdraw those objects unless they were handed over first. The Memepool service and pages do not offer handovers (§14.8).

## 11. Keymaster and Other Clients

### 11.1 Keymaster, the CLI and the MCP server

Archon's Keymaster has generic grant commands (`create-grant`, `list-grants`, `update-grant`, `revoke-grant`), which answer any application's grant request and name no application, and Memeplex commands, which act as the wallet's current identity:

| Command | What it does |
|---|---|
| `memeplex-request-grant <name>` | Creates a grant request and prints its `archon://auth?grant=` link |
| `memeplex-publish <file>` | Publishes an object from a JSON file of its fields, under a grant (`--grant`) or under the identity's own key on a registry (`--registry`); `--body` stores a Markdown body on the node |
| `memeplex-edit <id> <file>` | Replaces an object the identity holds with a new version |
| `memeplex-withdraw <id>` | Withdraws an object the identity holds |
| `memeplex-hand-over <id> [grant]` | Hands an object to its author, or to the client of a grant from its author |
| `memeplex-status <id>` | Shows what the node's indexer reports for an object |

`publish-site <url>` and `unpublish-site` state and remove a client's address (§4.10). The commands are in the TypeScript and Python Keymaster command lines, and as MCP tools (`archon_memeplex_publish` and the rest), so an AI agent can publish under its own DID or act as a client a person has granted. The commands refuse what would never be attributed, such as an invalid object or a kind the grant does not allow, but they do not verify attribution: a command can succeed for an object that is never attributed, for example under a grant that has expired. `memeplex-status` reports what the indexer attributes. The commands do not publish feeds, whose document has to be built and stored first.

### 11.2 Writing a client and running an indexer

A client needs an Archon agent DID, a Keymaster that holds its key and a Gatekeeper on a node that supports at least one permitted registry. The client library `@didcid/memeplex/client` implements the flow (`MemeplexClient`) and reads an indexer's views (`IndexerClient`); the caller passes in the Keymaster and Gatekeeper, so the same code runs in a service, a command line or a browser. A client is responsible for pinning the content it publishes and for keeping its own key, which is what lets it edit, withdraw and hand over what it published.

An indexer is an optional service of an Archon node (the `memeplex` Compose profile), with no database; it rebuilds from the Gatekeeper at each start, which takes longer as the node holds more DIDs. With Drawbridge, the node offers it publicly, read-only, at `/memeplex/api/v1` ([indexer README](services/memeplex-indexer/README.md)).

## 12. Security Considerations

- **Spoofed authorship.** An object's `author` is a claim until its history passes the publication rule. Data queries and caches confer no authority.
- **Forged grants.** A grant's user is the DID that created and signed it. A grant transferred to a user confers nothing, and a grant naming its own creator as client is void.
- **Backdating.** Authority compares block positions on one chain, never signature timestamps, and expiry uses block time.
- **Over-broad or forgotten grants.** Single-purpose clients ask for listed actions. The wallets show each grant's actions, registry and expiry, list grants for revocation, and can narrow a grant's actions in place.
- **Transferred objects.** Ownership cannot create authorship. A transfer ends attribution unless it is a handover to the author or to a client the author granted, and a handover changes only who can edit and withdraw the object.
- **The author's own key.** An object published under it has no grant to revoke. Whoever holds the author's key can edit or withdraw it, as they can act as the author anywhere else. Archon's key rotation (§8.8 of the Archon white paper) applies to that key.
- **A client's stated address.** The `#site` entry on a client's DID is the client's own claim. It is shown as such, and a reader confirms it only by asking the site which DID it is.
- **Sign-in.** Anyone can see and answer a challenge, so Memepool signs a browser in only with an answer at its first version, from the browser that asked, and asks the user to confirm the identity that answered.
- **Untrusted rendering.** Every object is untrusted input. Clients render Markdown to elements, never to raw HTML, follow only `https:` and `did:` links, load no remote images, render math with trusted commands disabled, and bound the bytes and the number of embeds they fetch before rendering. Memepool also refuses an image whose asset states more pixels than its limit; that figure is the asset's own statement, not a measurement of the decoded image.
- **Spam.** Anchoring has a cost but is not a rate limit. Services limit what they publish and store, and readers choose labellers and block lists.
- **Unavailable content.** A CID names content; it does not keep it. Content stays available only while some node pins it. The client that published it pins it, so it lasts as long as that client keeps it, and anyone who needs it to last longer can pin it too.
- **Evidence can change.** Attribution is computed from the evidence a node holds. Late evidence of an earlier anchor or a chain reorganization can change a history, and indexers then compute the publications again. Archon's own rules decide which history a node accepts.
- **Privacy of reading.** A hosted indexer learns which authors and labellers a reader asks about, and a node that resolves embeds learns which versions are read.

## 13. Comparison with Other Open Social Protocols

ActivityPub, the AT Protocol and Nostr each address parts of the problem described in §1, and each is ahead of Memeplex in important ways: they have large networks of users, mature applications and moderation tools, and private messaging. Publishing on each is also free of any chain fee, and that difference is real: someone pays to anchor every Memeplex publication. The delay before a publication counts matters less for publishing than it first appears. On Solana with default settings a Memeplex publication reaches other readers in a minute or two, and on Bitcoin in ten minutes or more. That matters for live conversation, and little for articles, papers or books. The table compares the designs, as each system's own documentation describes them, rather than their adoption.

| | Memeplex | ActivityPub (Mastodon) | AT Protocol (Bluesky) | Nostr |
|---|---|---|---|---|
| Identity | An Archon DID; the key is in the user's wallet | An account on a server, such as `@name@server` | A DID (`did:plc` or `did:web`) with a domain name as handle | A secp256k1 key pair |
| Who signs posts | The client's own key under a user's grant, or the user's key | The server signs deliveries with a key pair it holds for each account | The user's data server (PDS) holds the signing key; the user can hold separate rotation keys | The user's key, or a remote signer that holds it |
| Apps posting for a user | A scoped, expiring, revocable grant on a chain; the app has its own key | OAuth tokens to the user's server, with scopes | OAuth to the user's PDS with requested scopes | The app holds the user's key, or asks a remote signer (NIP-46) |
| Where content lives | DID histories on Archon nodes; bodies on IPFS | The author's server, with copies on servers that receive it | A signed repository on the user's PDS, aggregated by relays and app views | Relays the author publishes to; relays are not required to keep events |
| What a third party can verify | Authorship, authorization at the time, and every version, from public histories and chain anchors | Delivery between servers is signed per request; posts generally carry no lasting author signature | Each repository commit is signed by the account's signing key | Each event is signed by its author |
| Edits and history | Every version is kept and citable; responses name the version they answer | Posts can be edited; the server keeps the edit history | Records can be updated or deleted; the repository holds current contents, and a deletion leaves no trace | Events are immutable; some kinds are replaceable; deletion is a request (NIP-09) |
| Moving to another provider | Grant a new client; existing objects can be handed over; the identity belongs to no site | Followers move to a new account; posts do not | An account can move to a new PDS with its data, without the old server's help when the user holds a rotation key | The key works on any relay; there is no standard key rotation |
| Moderation | Site block lists (groups), reader-chosen labellers and feeds | Server moderators: account limits and suspensions, domain blocks, shared blocklists; user blocks and mutes | Bluesky's moderation in its app, plus labelers that users subscribe to; blocks are public, mutes private | Relay policies; client-side mute lists (NIP-51), reports (NIP-56) and labels (NIP-32) |
| Private messages | None in version 1 | Posts with restricted visibility | Bluesky offers direct messages | Encrypted direct messages (NIP-17) |
| Speed and cost to publish | Counts once a chain anchors it: a minute or two on Solana with default settings, ten minutes or more on Bitcoin; the node operator pays a fee per batch | Immediate; the server operator bears hosting | Immediate; the PDS host bears hosting | Immediate; relays set their own terms |

**ActivityPub and Mastodon.** ActivityPub is a W3C Recommendation, and Mastodon is a server that implements it. A community can run its own server with its own rules, and the network of servers is large and established. Moderation is done by each server's moderators, with mature tools for limiting accounts, suspending them and blocking whole servers. The cost of this design is that an account and its posts belong to the server: moving to another server takes followers along but not posts, and the server holds the key that signs for each account.

**AT Protocol and Bluesky.** The AT Protocol separates identity (a DID), hosting (the PDS) and views (relays and app views). Repositories are signed, so data can be verified independently of the server that serves it, and an account can move between PDSs with its data. Its labeler system lets users subscribe to independent moderation services, which is the closest relative of Memeplex labels. Applications act through OAuth with scopes rather than by holding the user's key. The PDS holds the account's signing key, and a repository keeps the current records rather than every version of them.

**Nostr.** In Nostr a key pair is an identity, every event is signed by its author, and any relay can carry it. That makes authorship verifiable everywhere and moving between relays trivial. Remote signers (NIP-46) let applications request signatures without holding the user's key. The protocol has no standard way to rotate a key, so an identity cannot survive the loss or leak of its key, and delegating limited authority to an application (NIP-26) is marked unrecommended. Moderation is done by relays and clients, with shared mute lists, reports and labels.

**Memeplex** shares Nostr's property that authorship is verifiable from signatures, and the AT Protocol's separation of identity from hosting and views. Publishing under one's own key needs an Archon identity and a node, and nothing else. What Memeplex adds is a public record of delegation: a grant that says which application may publish what for whom, and a chain position for every publication that shows whether the grant was in force when it was made. Keys can rotate, as Archon DIDs allow, and every version of every object stays citable. The costs are that someone pays to anchor every publication, that it counts only once anchored, and that version 1 has no private publishing. Memeplex is also new, with far fewer users and applications than any of the three.

---

## Part III: What Comes Next

None of the directions in this part exists yet; where a section mentions something that is built, it points to Part II. Each section says what a direction is for and why, and none of them has a date. Most are open issues in the Archon repository, which state the problem and its constraints in more detail. Any change to what an object may contain is a new version of the protocol, implemented in the reference, the schemas, the verifier, both Keymasters, the indexer and the pages.

## 14. Directions

### 14.1 Works made of several publications

A book, a periodical, an anthology, a series and a reading list are each a set of publications in an order that is one work. Memeplex has no way to say so. An author can publish one article per chapter and a contents article that embeds them, but nothing identifies the book, a chapter has no next chapter, and a contents can only pin versions. A book under continuous revision, a living book, needs its contents to mean each chapter's latest version, while an edition needs to stay fixed and citable. A periodical adds an editor who includes other people's articles, at fixed versions, with both sides agreeing to the inclusion, and readers who follow the title rather than its contributors. The same issue raises authorship by a group: today an author is an identity that signs with its own key, and a group cannot be one. ([#2006](https://github.com/archetech/archon/issues/2006))

### 14.2 Responses to a passage

A response today is about a whole version of its target. A reviewer cannot point at the sentence they mean, a reader cannot see comments where they apply, and a label cannot mark one claim as disputed. Because a version's text never changes, a reference to a passage of a version would stay correct, which a comment on a changing web page does not. It has to fail safely to a response on the whole version, since it is written by an untrusted party. ([#2007](https://github.com/archetech/archon/issues/2007))

### 14.3 Audio and video

A talk, an interview, a podcast episode or a clip cannot be published as something a reader can play. A link to a recording elsewhere has no version and can change or vanish while the post that points to it stays attributed. A recording also needs a transcript or captions, which are text its author may revise. Storage is the main cost, and a page must not fetch a recording before the reader asks to play it. ([#2008](https://github.com/archetech/archon/issues/2008))

### 14.4 The data and code behind a publication

A paper's data and code should be publications of their own: citable at a version, open to replies, ratings and labels, and named by the papers that use them. Today data can only be hidden in a paper's source archive. Data too large for a node to hold can still be named by a hash of its bytes, which keeps it verifiable and does not keep it available, and a reader has to be told which case applies. ([#2009](https://github.com/archetech/archon/issues/2009))

### 14.5 Stated relations between publications

A translation, a correction, a retraction, a new edition, the use of a dataset and membership in a book are relations between publications at versions, and today each is prose that no client can read. A relation is a claim by whoever states it, so what a reader is shown on the original has to depend on who made the claim. A retraction must leave the original readable and citable, which a withdrawal does not do. ([#2011](https://github.com/archetech/archon/issues/2011))

### 14.6 Finding publications and authors

Everything a reader sees starts from a DID they already have. There is no search, no listing by tag, and no view of everything published, so a new author with no followers appears nowhere. Any such view is where spam arrives first, so it has to be built with the site's block lists and the reader's labellers, and its order is the site's editorial choice. Search results are a view and need not agree between sites, while two indexers still agree on what was published. ([#2010](https://github.com/archetech/archon/issues/2010))

### 14.7 Long-form work apart from short posts

Memepool's timeline lists posts, articles and papers together, so publishing a book's chapters fills every follower's timeline, and short posts and long-form work compete for one list. Long-form work needs a place of its own that followers can still find easily. ([#2005](https://github.com/archetech/archon/issues/2005))

### 14.8 Leaving a site with everything

The protocol and the Keymaster commands can hand an object to its author or to another of the author's clients (§4.7). Memepool's service and pages offer no way to do it, so a user cannot yet move their posts, replies and tags to another site or to their own key, or bring them under a renewed grant to the same site. A move is one anchored update per object, signed by the site being left, which has to be running. Private feeds and settings are vaults the site owns and are not covered by a handover. ([#2000](https://github.com/archetech/archon/issues/2000))

A site that wants to send a user to the site that holds their posts needs that site's address. A client can state its address on its own DID (§4.10), and the wallets show it. Using it to link a user from one site to another, and showing readers where a work was published, are not built. ([#2001](https://github.com/archetech/archon/issues/2001))

### 14.9 Private and paid publishing

Version 1 publishes public plaintext only. There are no private circles, no audience restrictions and no way to sell access to a work. There is also no payment rail: Lightning payments to an author for something they published are intended and not designed.

### 14.10 Extension kinds and published schemas

The design reserves a way to add kinds without a central registry: an extension kind is named by the version-pinned DID URL of its schema, and a grant permits one only by listing that URL. The current verifier recognizes only the six core kinds. The version 1 schemas are in the repository and mirrored in [archetech/schemas](https://github.com/archetech/schemas); publishing them as Archon schema assets, with their DIDs pinned in the protocol, is still to be done.

### 14.11 What is deliberately left out

Some things are absent by design and are not directions. The protocol defines no central ranking and no mandatory moderation authority. It publishes no follow graph and no follower counts: follows are private reader state unless a reader publishes a feed. A client cannot delegate its grant to another client.

## 15. Open Questions

- **Scale.** Every object, of every kind, is a DID that every node gossips, replays and indexes. A first sizing run loaded up to 300,000 objects on one node. After the fixes it led to, the Rust Gatekeeper held a million objects in 2.8 GB of memory and was ready 373 seconds after a restart. Import is the current limit: about 2.3 ms for each operation in the Rust Gatekeeper and about 8 ms in the TypeScript one, so a node takes in a few hundred objects a second at most. The planned benchmark at 1, 5 and 10 million objects, including the cost of attribution, has not been run. The results are in [`tests/scale/memeplex`](../tests/scale/memeplex/README.md) and the reference's [Scale](plans/memeplex-reference-1436.md#scale) section.
- **Indexers at scale.** The reference indexer holds its index in memory and rebuilds at start. How far that approach scales has not been measured, and any index that persists or is partial must still agree with a full rebuild on the same evidence.
- **Latency.** An object waits for its chain. Readers and authors see different states during that time, and a client has to present pending work clearly.
- **Who pays to anchor.** Today the operator of the node whose mediator anchors a batch pays its fee, and a site's operator pays for what its users publish. How that is funded as use grows is open.
- **Content availability.** Pinning is the publishing client's responsibility. A client that stops pinning takes its content off the network unless someone else pins it.

---

## References

1. Memeplex design. [docs/plans/memeplex-1436.md](plans/memeplex-1436.md)
2. Memeplex reference: formats and implementation. [docs/plans/memeplex-reference-1436.md](plans/memeplex-reference-1436.md)
3. Memeplex JSON Schemas, version 1. [share/schema/memeplex/v1](../share/schema/memeplex/v1)
4. Memeplex indexer. [docs/services/memeplex-indexer/README.md](services/memeplex-indexer/README.md)
5. Memepool service. [docs/services/memepool/README.md](services/memepool/README.md)
6. Archon white paper. [docs/WHITEPAPER.md](WHITEPAPER.md)
7. W3C ActivityPub. https://www.w3.org/TR/activitypub/
8. Mastodon documentation: moving accounts, security, moderation. https://docs.joinmastodon.org/
9. AT Protocol overview. https://atproto.com/guides/overview
10. Bluesky's stackable approach to moderation. https://bsky.social/about/blog/03-12-2024-stackable-moderation
11. Nostr Implementation Possibilities (NIPs). https://github.com/nostr-protocol/nips
12. GitHub Flavored Markdown specification. https://github.github.com/gfm/

---

*Copyright 2026 Archetech. Released under MIT License.*
