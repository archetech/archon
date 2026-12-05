# Memeplex: An Open Publishing Graph on Archon

## White Paper v1.0

**Abstract**

Memeplex is a protocol for publishing on [Archon](WHITEPAPER.md), a decentralized identity system. Every post, reply, article, paper, rating, tag and feed is an Archon asset with its own DID, its own signed version history and a place in one shared graph. A user can publish through an application without giving it their identity keys: the user signs a public, scoped and revocable **grant**, and the application publishes under it with a key of its own. A user can also publish under their own key, with no application in between. Whether a version of an object is attributed to its author is decided by one rule over evidence that any Archon node holds: the object's history, the history of the grant it names, and the blocks that anchored both on a public chain. Anyone can rebuild the graph from that evidence and arrive at the same publications, while each site and each reader chooses what to show. Memepool is the first application built on Memeplex.

---

## Table of Contents

1. [Introduction](#1-introduction)
2. [Problem Statement](#2-problem-statement)
3. [The Model](#3-the-model)
4. [Object Kinds](#4-object-kinds)
5. [A Graph Anyone Can Reconstruct](#5-a-graph-anyone-can-reconstruct)
6. [Revocation and Its Limits](#6-revocation-and-its-limits)
7. [Moderation Without a Central Authority](#7-moderation-without-a-central-authority)
8. [Anchoring](#8-anchoring)
9. [Memepool, the Reference Client](#9-memepool-the-reference-client)
10. [Other Clients and Tools](#10-other-clients-and-tools)
11. [Security Considerations](#11-security-considerations)
12. [Comparison with Other Open Social Protocols](#12-comparison-with-other-open-social-protocols)
13. [Scope and Open Questions](#13-scope-and-open-questions)

---

## 1. Introduction

On most publishing platforms the account, the content and the list of who follows whom are rows in the platform's database. A post's author is whoever the platform says it is, and its history is whatever the platform keeps. An application that posts for a user holds a credential issued by the platform, and only the platform's records show what the application did with it.

Memeplex takes a different approach, built on three properties of Archon:

- **Every publication is a DID.** An Archon asset has a permanent identifier, a controller that signs every change to it, and a history of versions in which each version is named by the content identifier (CID) of the operation that made it. Memeplex stores each object as such an asset, so an object can be cited by DID, and one revision of it by DID and version.
- **Authority is delegated by a signed, public grant.** A user who wants an application to publish for them signs a grant naming that application's DID, the kinds of object it may create and, optionally, when the grant expires. The application signs what it publishes with its own key. The user's key never leaves the user's wallet.
- **Order comes from a chain.** A grant and the objects published under it are anchored on one public blockchain. Whether an object was published while its grant was in force is decided by comparing block positions, which the publisher cannot choose, not by timestamps, which it can.

The result is a graph in which every publication carries the evidence of who published it. An indexer reads that evidence from an Archon node and applies the publication rule; another indexer reading the same evidence arrives at the same publications. Sites and readers then choose their own views of the graph: which authors to follow, whose labels to trust, and what to leave out.

This paper describes the protocol as implemented in the Archon repository: the verifier (`@didcid/memeplex`), the indexer service, the Memepool service and pages, and the Keymaster commands. The normative detail is in the [design](plans/memeplex-1436.md), its [reference](plans/memeplex-reference-1436.md) and the JSON Schemas in [`share/schema/memeplex/v1`](../share/schema/memeplex/v1).

---

## 2. Problem Statement

### 2.1 The platform owns the account

On a hosted platform the operator decides who an account belongs to, what it published and who can see it. If the operator closes the account or shuts down, the account's history and its connections go with it. Federated networks spread this power across many servers, but each account still belongs to the server that hosts it.

### 2.2 Applications that post for you hold your keys

Third-party applications are useful: a client with a better editor, a bot that posts announcements, a service that labels spam. To act for a user, such an application commonly receives a credential that lets it act as the user. When that credential is a signing key, the application can sign anything the user can, and revoking it means replacing the user's identity. When it is an access token to a server, the server alone records what the application did and on whose behalf.

### 2.3 Authorship that third parties cannot check

A reader generally cannot check, without trusting a server, that a post was written by the account shown, that it has not been changed since it was cited, or that an application was authorized to publish it at the time it did. Edits, deletions and revoked access are visible only through whatever the hosting server chooses to report.

Memeplex is designed so that each of these questions has an answer that any reader can compute from public evidence.

---

## 3. The Model

### 3.1 Parties and keys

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
- An **indexer** reads histories from a node and computes publications from them.
- A **reader** chooses an indexer and a client, and applies their own view.

Archon supplies identity, signatures, version histories, content storage references and chain receipts. Memeplex adds no rule to what an Archon node accepts. It is an interpretation of accepted histories: which versions count as an author's publications.

### 3.2 Objects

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

An object's `author` is only a claim. Anyone can write any DID there. The rule in §3.5 decides whether the claim is attributed.

Each change to an object is a new version of its DID. A version is named by its `versionId`, the canonical CID of the operation that made it, so a version cannot be altered without changing its name. Deleting the DID (Archon's `revokeDID`) adds a final version that **withdraws** the object.

### 3.3 Grants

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

- `client` names the client's DID. It must differ from the user: a user who wants to sign their own objects needs no grant (§3.6).
- `actions` limits which kinds the client may create: `memeplex:post` permits posts and papers, `memeplex:reply` replies, `memeplex:rate` ratings, `memeplex:tag` tags and `memeplex:feed` feeds. A grant without `actions` permits every core kind. A single-purpose client, such as a reaction widget or a labelling service, asks for fewer actions, so that a compromised client can do less in the user's name.
- `expiresAt` ends the grant's authority at a block time.
- `request` (not shown) names the grant request the grant answers (§3.9). It carries no authority.

A grant is **valid** when its data matches the grant schema, its creation was signed by the user who controls it, it names a client other than that user, and it was created on one of four **permitted registries**: `BTC:mainnet`, `ZEC:mainnet`, `ETH:mainnet` or `SOL:mainnet-beta`. A grant on any other registry, including Archon's free `hyperswarm` registry and every testnet, is void. Adding a registry is a protocol revision. A grant must also not carry Archon's `validUntil`, which lets nodes delete a DID's history once it passes.

A grant created by someone else and later transferred to the user confers nothing, because the grant's user is whoever created it.

The user changes `actions` or `expiresAt` with a **scope update**, an update that changes nothing else. Any other kind of update ends the grant: normally a deletion, but also a change of client, a transfer or a change of registry. The client cannot change in place, because the objects published under the grant are controlled by that client.

### 3.4 Authority is an interval

A grant and every object published under it are on the same chain. Each version that a chain anchors has a **position**: the block that anchored it. Positions are compared by block height only, because finer positions within a block are not stable evidence across chains and nodes. Two versions anchored in the same block are unordered.

A valid grant permits an operation at position `P` when:

```text
the grant's creation is in a lower block than P
and P is in a lower block than every anchored version that ended the grant
and no anchored scope update shares P's block
and P's block time is before the expiresAt of the scope in force at P, if it has one
```

The **scope in force** at `P` is the latest of the creation and the anchored scope updates before `P`. When an object is created, the scope in force must also permit its kind. A version that is not anchored yet has no effect: an object created before its grant is anchored stays pending, and a revocation submitted but not anchored has not ended anything.

The reason for comparing blocks is that a publisher chooses the timestamp in its own signature and could backdate it, but it cannot place an operation in an earlier block. Expiry uses block time, which the chain sets. Block times on these chains are not strictly increasing, so expiry is approximate: a block mined just after the deadline can carry a time just before it. Revocation, which is a position, is exact.

### 3.5 One rule for publication

The verifier reads an object's history in order and attributes its longest prefix of versions that pass every check:

| Check | Creation | Each later version |
|---|---|---|
| Shape | Valid under its kind's schema and the checks the schema cannot express | The same; a deletion has no data to check |
| Author and publisher | The grant's user is `author`, and the creation's controller is the grant's client | The controller is the same client, unless the version is a handover (§3.7) |
| Scope | The scope in force permits `kind` | Covered by the creation's permission |
| Identity | Fixes `author`, `kind`, `target`, `grant`, controller and registry; no `validUntil` | Keeps them; only a handover changes the controller or `grant` |
| Position | Anchored on the grant's registry, inside the grant's authority interval | The same, under the grant the object is held under at that version |

A version that is not anchored yet leaves it and every version after it **pending**. A version that fails a check ends attribution for it and every version after it. Neither erases the versions already attributed. A creation that fails can never become a publication through a later edit.

**The publication is the last attributed version.**

| Result | Publication state |
|---|---|
| Creation pending | `pending`: not shown as verified authorship |
| Creation fails | `none`: no publication |
| Last attributed version is a creation or an edit | `published`: shown and counted |
| Last attributed version is a deletion | `withdrawn`: a tombstone, no longer counted |

The same state applies everywhere an object is counted: timelines, threads, ratings, labels and coauthor confirmations. For example, a rating created at block 20 and edited at block 30, whose grant is revoked at block 40 and which the client then deletes at block 50, remains the rating from block 30: the deletion came after the grant ended and is not attributed. Had the deletion been anchored at block 35, the rating would be withdrawn. No special rule for ratings or revocation is needed.

A version whose `v` the verifier does not support is neither attributed nor rejected. When it is the creation, the object's state is `unsupported`. When it is a later version, attribution stops before it, and the publication stays the last attributed version. This lets a later version of the rules add fields without older verifiers misreading them.

### 3.6 Publishing under the author's own key

An author can publish without any client. Such an object names no `grant`, and its controller is its author. The checks change as follows:

- The creation's controller, and the controller of every later version, is `author`.
- There is no scope: any kind is permitted.
- The object is created on a permitted registry, and each version counts once it is anchored there, in whatever block. No position is compared with another.
- There is no expiry or revocation, because the author signs every version. Withdrawal is a deletion, as for any object.

The author's own signature on each version is the most direct evidence of authorship there is, so nothing more is required. The object still keeps to one permitted registry and carries no `validUntil`, for the same reasons as a grant.

### 3.7 Handing an object over

Only an asset's controller can change it, so whoever publishes an object is the only one who can edit or withdraw it. If that were permanent, the end of a grant or the shutdown of a client would leave its objects with no one who could change them. A **handover** solves this.

An object's **holder** is its controller together with the grant it names: a client with one of the author's grants, or the author with no grant. A handover is an update that changes the holder (the controller, the `grant` or both) and nothing else in the object. As with any update of an asset, the outgoing holder signs it. The new holder is one of:

- **the author**, with no `grant`;
- **a client of the author's**, with a grant from the author on the object's registry that permits an operation at the handover's position. This can be another client, or the same client under a newer grant.

```mermaid
flowchart LR
    A["Held by client A under grant 1"] -->|"handover signed by A"| U["Held by the author, no grant"]
    A -->|"handover signed by A"| B["Held by client B under grant 2"]
    A -->|"handover signed by A"| A2["Held by client A under grant 3"]
    U -->|"handover signed by the author"| B
```

A handover is attributed when the version before it is attributed and the handover is anchored on the object's registry. It needs no authority from the outgoing holder's grant: a client whose grant has expired, been narrowed or been revoked can still hand its objects to the author or to a client the author has granted. A handover to a client needs the new grant to be in force at the handover's position; that grant's scope is not consulted, because a scope limits creations, and the object already exists.

After a handover, each later version is checked against the new holder as if it had created the object. An object can be handed over any number of times, in any direction. A handover attributes nothing new to the author: the object's content does not change, and the new holder is the author or a client the author authorized.

An update that changes the holder and also changes anything else is not attributed, and neither is one whose controller does not match the grant it names. Archon's general asset transfer (`transferAsset`) changes the controller but not `grant`, so it is not a handover and ends attribution. An author cannot take an object from a client: only the client can sign the handover.

### 3.8 Reading the evidence

A verifier needs every version of an object's DID and of each grant those versions name. An Archon Gatekeeper returns these from `POST /api/v1/dids/versions`: for each version, the document, data and registration as of that version, its `versionId`, and the block that anchored it (`didDocumentMetadata.timestamp.upperBound`, when the timestamp's chain is the object's registry).

The Gatekeeper decides what each version is and where it was anchored. The verifier does not read or apply operations, and a verifier that trusts its Gatekeeper does not repeat signature verification. A reader who does not trust a particular node can run their own node, or compare the results of several.

### 3.9 Asking for a grant

A client asks a user for a grant with a **grant request**: an asset the client creates, whose data is a `memeplexGrantRequest` with the client's display name, the actions it asks for, an optional expiry, and the `registries` it can publish on. The request is made on `hyperswarm` and, in the reference client, expires after an hour. The client shows it as a link a wallet opens, a QR code or a DID to paste:

```text
archon://auth?grant=<DID of the request>
```

The wallet reads the client's DID from the request's controller, and only from its first version, because an asset's owner can change its contents and transfer it to an identity that signed nothing. It shows the client's DID, the name (as the client's own claim) and the requested scope. The user can approve the request or a narrower scope, and chooses a registry among those the request lists that the wallet's own node supports. Nothing is created until the user approves. The wallet sends nothing back: the client finds the grant on the node by querying for grants that name it.

---

## 4. Object Kinds

Six core kinds describe what an author is doing. A **response** is an object that names one version of another object as its `target` and `targetVersion`. It is a role, not a kind.

| Kind | Meaning | Variations |
|---|---|---|
| `post` | Say or share something | A `title` makes it an article. A `target` makes it a boost, or a quote post if it also has a body. |
| `paper` | Publish scholarly work | A Markdown body, `title`, `summary` (the abstract) and `authors`; optional PDF and source downloads |
| `reply` | Answer another object | A `verdict` makes it a review |
| `rating` | Assess another object | A score with the author's own `min` and `max` |
| `tag` | Describe another object | A word is a label; a single emoji, or an `image` (a custom emoji), is a reaction |
| `feed` | Publish a way of reading | A `title` and a JSON document of lists (§7.3) |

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

Some properties of the kinds:

- **Text** is GitHub Flavored Markdown, inline in `text` (up to 10,000 characters) or on IPFS, referred to by CID in `content`. Raw HTML is never rendered, links are followed only to `https:` and `did:`, and math uses the dollar convention shared with Pandoc.
- **Embeds** use Markdown image syntax with a version-pinned DID URL, `![alt](did:cid:…?versionId=…)`, or the version ID alone, `![alt](v:<versionId>)`. An embedded image asset is shown as the image; an embedded object is shown as a card of that version. Images from `https:` addresses are not loaded, because loading them tells their host who is reading.
- **Papers** list their coauthors in `authors`. Only the publishing author is attributed. A listed coauthor confirms a revision by putting a `coauthor` tag on it, and is shown as confirmed only for the revision that tag names.
- **Ratings** state their own scale, so a rating of 3 on a scale of 1 to 5 and 50 on a scale of 0 to 100 are comparable (both 0.5). An author has one current rating per target.
- **Claimed dates** (`firstPublished`, `original`) record where and when work first appeared elsewhere. They are the author's claim; the only established time is the block that anchored the version.

Every kind has a JSON Schema (draft 2020-12) in [`share/schema/memeplex/v1`](../share/schema/memeplex/v1), and the [reference](plans/memeplex-reference-1436.md#object-format) gives every field, rule and example. The design reserves a way to add kinds without a central registry: an extension kind is named by the version-pinned DID URL of its schema, and a grant permits one only by listing that URL. The current verifier recognizes only the six core kinds, so it attributes no object of an extension kind. The rules for a given `v` never change. Any change to what is valid, including a new optional field, comes with a new `v`.

---

## 5. A Graph Anyone Can Reconstruct

### 5.1 References remember what was read

A response names its target by DID and by the `versionId` it was made on. When the target is edited, the response still means the revision it assessed: a review of the second draft of a paper stays a review of the second draft. If that revision is ever displaced from the target's history, a client shows that the revision is no longer in the history, never a different revision. A rating, a confirmation or a quote therefore cannot be silently moved onto content its author never saw.

Content identity is not availability. A CID guarantees that the bytes it names are the right ones, not that anyone still has them (§11).

### 5.2 Indexers follow a Gatekeeper

The Memeplex indexer (`services/memeplex-indexer`) reads an Archon Gatekeeper and nothing else:

1. It notes where the Gatekeeper's change log stands (`GET /api/v1/changes`).
2. It lists every DID the node holds and reads every version of each, keeping Memeplex objects and grants.
3. It then polls the change log for DIDs whose histories changed, and reads those again. A change to a grant's history causes every object under that grant to be attributed again.
4. When the Gatekeeper restarts, its change log starts a new epoch, and the indexer reads every DID again.

The index is held in memory and rebuilt at each start, and it serves no views until the first full read is done. It derives every view from the versions it holds, so an index filled in any order, or rebuilt from nothing, gives the same answers as one kept up to date. Two indexers over the same evidence can be compared publication by publication.

Its views are what a client needs: one publication (optionally at a version), the timeline of up to 1,000 authors, an author's activity (what others did to their publications), a thread, the boosts, ratings and tags of an object, an author's published feeds, and a paper's coauthor status. Only attributed objects appear in any view: a claim is not a publication.

The indexer discovers objects from complete histories, including objects whose latest version is an unauthorized edit or deletion. A Gatekeeper's data query, which matches current data only, would miss those.

### 5.3 Clients choose their views

A client reads publications from an indexer it runs or chooses, as it reads histories from a Gatekeeper it trusts. What makes that trust checkable is that the rule is public and deterministic: anyone can run an indexer over the same evidence and compare. Clients use the verifier directly for two things: to check that an object is valid before publishing it, and to check the grant they publish under.

Clients can present the graph differently (ranking, layout, which kinds they show) while agreeing on what was published by whom. The protocol defines no ranking.

---

## 6. Revocation and Its Limits

Revocation and expiry end a client's future authority and keep its past. When a grant ends:

- New objects that the client creates under it are not attributed.
- Edits and deletions that the client makes to objects it holds under the grant are not attributed. The objects are frozen at their last attributed versions. This includes a deletion: an object the client deletes after its grant ended stays published at its last attributed version, although its DID resolves as deactivated.
- Everything the client published while the grant was in force stays attributed. Revocation does not remove or hide earlier publications, and needs no list of what the client published.
- The client can still hand each object to the author, to another of the author's clients, or to a new grant the author gives the same client (§3.7). The new holder can then edit or withdraw it. This works only while the object's last version is attributed. Once the client has made an edit or a deletion that is not attributed, attribution has ended for every later version, a handover included, and the publication stays at its last attributed version for good.

Some consequences follow directly and should be understood before relying on the system:

- **A user cannot force a client to delete anything.** A compromised client keeps control of what it published. Revoking the grant stops it from publishing more, and the user can publish replies or labels of their own, but the earlier objects remain attributed.
- **A client that disappears leaves its objects readable and uneditable.** If it never handed them over, no one can edit or withdraw them.
- **Revocation takes effect at a block, not at a button.** Until the deletion of the grant is anchored, the client can still publish under it. How long that takes depends on the node's mediator, its funding and the chain; there is no fixed upper bound. The wallets show a revocation as requested, submitted and then effective, and warn the user that the client can still act until it is effective.
- **To withdraw work before revoking,** the client must delete it and the deletion must be anchored in an earlier block than the revocation. Submission order is not enough. If containment matters more, revoke at once and accept that pending withdrawals may not count.
- **Revocation is not erasure.** As for any Archon DID, earlier versions remain in the history, and copies already fetched remain wherever they were fetched to.

An object the author holds under their own key has no grant to end. It stays the author's to edit, withdraw or hand to a client, and anyone who holds the author's key can do the same.

---

## 7. Moderation Without a Central Authority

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

Each step only narrows or annotates what the step before it produced. Two readers with different lists see different views of the same publications.

### 7.1 Block lists, for a site

A **block list** is an ordinary Archon group whose members are author DIDs and object DIDs. A site applies lists by naming their group DIDs in its configuration (`ARCHON_MEMEPLEX_BLOCKLISTS`), and the list can be one that someone else maintains. An object is blocked when its own DID or its author's DID is on a list. A blocked object is left out of every view the site's indexer builds; a blocked reply is left out of its thread with every reply under it. Responses by other authors to a blocked object are not blocked themselves.

The indexer applies lists when it builds a view, not when it indexes, so removing a DID from a list restores its content without a rebuild. The Gatekeeper still resolves a blocked DID and IPFS still serves its content: a block list affects one site's view.

### 7.2 Labels, for a reader

A **label** is a word tag published by a DID the reader trusts, called a **labeller**. Any author can be a labeller; there is no separate mechanism or report button. A reader names their labellers and the labels that should hide a publication (for example `spam` and `nsfw`). The indexer returns, with each publication, the word tags those labellers applied to the version shown, and marks those that the reader asked to hide by. The client collapses a marked publication to one line naming the label and who applied it, with a way to show it anyway.

Labels are signed, attributed objects like any other. Their weight is the reader's trust in whoever applied them, and that trust is visible: anyone can see who labelled what.

### 7.3 Feeds: the reader's own lists

A **feed** is a way of reading: the authors to follow, the authors to hide, the labellers to trust and the labels that hide. Follows are the reader's private state. The protocol publishes no follow graph, so the network does not learn whom a reader follows unless the reader publishes it.

A reader can choose to publish a feed as a `feed` object, whose `content` refers to a JSON document of its lists. Anyone can then read through it, or build on it. A published feed is a publication like any other, attributed by the same rule.

A hosted indexer still learns the set of authors and labellers it is asked about, as any server that builds a reader's timeline does. A reader who wants to keep that from every service runs their own node and indexer.

---

## 8. Anchoring

Archon nodes gossip operations on chain registries as soon as they are submitted, and each node's Gatekeeper queues them for its mediators. A mediator collects the queued operations into a batch, records the batch in one transaction on the chain, and every node that follows the chain imports the batch with its block position (see §7.3 of the [Archon white paper](WHITEPAPER.md#73-blockchain-registries)). Memeplex uses this unchanged on the four permitted registries:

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

**Before an object is anchored, it is not a publication.** The indexer does not show a pending creation in any view. A pending edit leaves the previous attributed version shown, and a pending withdrawal leaves the object published. Memepool shows authors their own pending actions as done, with a note that they wait to be anchored, and shows them to no one else.

How long anchoring takes depends on the chain's block time and on how often the node's mediator submits a batch. A creation also has to come after its grant in a strictly later block, so the first publication under a new grant waits for the grant to be anchored.

**Anchoring costs money.** Each batch is a chain transaction whose fee is paid by the operator of the node whose mediator submits it. A batch spreads that fee over every operation in it, but the cost is real, and it is not a rate limit: services and indexers apply their own limits against spam.

---

## 9. Memepool, the Reference Client

Memepool is a Memeplex client run as a service (`services/memepool`), with web pages (`apps/memepool`) that the service serves. It runs in production at one site. A node offers it through Drawbridge at `/memepool`.

### 9.1 Sign-in and grants

A user signs in by answering an Archon challenge with their wallet, so the service knows which DID it is talking to without holding any secret of the user's. The service then shows a grant request it created, whose controller is the service's DID, and the user grants it from the wallet. The request lists the permitted registries the service's node supports, so the wallet offers only a registry the service can publish on.

The service keeps no record of grants. It finds a signed-in user's grants on the node by who created them, each time it needs them. A new object goes under the earliest grant in force whose scope allows the object's kind; an edit goes under the grant the object is held under. Before creating anything, the service refuses what it can tell would never be attributed: an invalid object, or a kind the user's grants do not allow. It states each object's `v`, `author` and `grant` itself.

### 9.2 Publishing and content

The client that publishes an object pins the content it refers to. Memepool stores an article's or paper's Markdown body on its node's IPFS, which pins it, and refuses a reference to content it did not store. The one exception is an object that another client handed to it: an edit there may keep the references the object already has, to content the other client stored and Memepool has not pinned. It also stores images that users embed (as Archon image assets on `hyperswarm`, owned by the service), and a paper's PDF and source files. The pages read an article's body from the node by CID, so an article published through one Memepool site can be read through any Archon node that can fetch the content.

### 9.3 Feeds and published feeds

A user's feeds and settings are Archon vaults that the service creates and owns, with the user as the only member, so they are readable only with the service's key or the user's. Each feed lists follows, hidden authors, labellers and hiding labels, and can include other feeds, whose lists are added to its own. A signed-in user reads timelines, threads and activity through their current feed; the service passes the feed's lists to the indexer with each read.

A user can publish a feed. The service writes the feed's lists, as the user confirmed them, as a JSON document, and publishes a `feed` object referring to it under the user's grant. Anyone can then read through the published feed at its address, subscribe to it (a feed of their own that includes it) or copy its lists. A site can name one published feed as its default, which visitors read through and new users' first feed includes.

### 9.4 Following by DID or by address

A user can follow an author by DID or by an address of the form `name@domain`. The service asks the domain which DID the name belongs to, at `/.well-known/names/<name>`, and the feed stores the DID, not the address, so a follow does not change if the domain later gives the name to someone else. An author's name and address are shown beside their DID; an address is shown only when its domain confirms it, and a name is always presented as the author's own claim.

### 9.5 Site administration

A site names its admins by DID. An admin signs in like any user and can see the service's status and sessions and maintain the site's own block list, a group that the service owns. The site's labellers, featured authors and default feed are configuration, written into every page the service serves.

### 9.6 What the service holds

| Memepool holds | Memepool never holds |
|---|---|
| Its own agent DID and key, in its own wallet | Any user's DID key |
| Sessions, in memory | A list of users or grants |
| Users' feeds and settings, in vaults it owns with each user as a member | Users' follows in public form, unless a user publishes a feed |
| The content it stored for what it published, pinned on its node | Content it did not store |

Because the objects are controlled by the service's key, a Memepool site that loses its wallet becomes a new client that nobody has granted. What it published stays attributed, but no one can edit or withdraw those objects unless they were handed over first (§3.7). The Memepool service and pages do not offer handovers.

---

## 10. Other Clients and Tools

### 10.1 Keymaster, the CLI and the MCP server

Archon's Keymaster, the wallet library and service, has generic grant support and Memeplex commands. The grant commands (`create-grant`, `list-grants`, `update-grant`, `revoke-grant`) answer any application's grant request; they name no application. The Memeplex commands act as the wallet's current identity:

| Command | What it does |
|---|---|
| `memeplex-request-grant <name>` | Creates a grant request and prints its `archon://auth?grant=` link |
| `memeplex-publish <file>` | Publishes an object from a JSON file of its fields, under a grant (`--grant`) or under the identity's own key on a registry (`--registry`); `--body` stores a Markdown body on the node |
| `memeplex-edit <id> <file>` | Replaces an object the identity holds with a new version |
| `memeplex-withdraw <id>` | Withdraws an object the identity holds |
| `memeplex-hand-over <id> [grant]` | Hands an object to its author, or to the client of a grant from its author |
| `memeplex-status <id>` | Shows what the node's indexer reports for an object |

The same commands are in the TypeScript and Python Keymaster command lines, and as MCP tools (`archon_memeplex_publish` and the rest) for AI agents. An agent can therefore publish under its own DID, or act as a client that a person has granted. The commands refuse what would never be attributed, such as an invalid object or a kind the grant does not allow. These checks are not the publication rule: a command can succeed for an object that is never attributed, for example under a grant that has expired. `memeplex-status` reports what the indexer attributes. They do not publish feeds, whose document has to be built and stored first.

### 10.2 Writing a client

A client needs an Archon agent DID, a Keymaster that holds its key and a Gatekeeper on a node that supports at least one permitted registry. The client library `@didcid/memeplex/client` implements the flow: `MemeplexClient` requests a grant, finds it, checks an object and publishes, edits, withdraws and hands over; `IndexerClient` reads an indexer's views. `MemeplexClient` makes no network requests of its own: the caller passes in the Keymaster and Gatekeeper, so the same code runs in a service, a command line or a browser. The verifier in `@didcid/memeplex` is the reference for validity and attribution.

A client is responsible for pinning the content it publishes, and for keeping its own key: the key is what lets it edit, withdraw and hand over what it published.

### 10.3 Running an indexer

An indexer is an optional service of an Archon node (the `memeplex` Compose profile). It has no database or volume; it rebuilds from the node's Gatekeeper at each start, which takes longer as the node holds more DIDs. With Drawbridge, the node offers the index publicly, read-only, at `/memeplex/api/v1`. Its views also accept a reader's lists (labellers, hidden authors, hiding labels) as query parameters, or in a request body for services on the node's own network.

---

## 11. Security Considerations

- **Spoofed authorship.** An object's `author` is a claim until its history passes the publication rule. Data queries and caches confer no authority.
- **Forged grants.** A grant's user is the DID that created and signed it. A grant transferred to a user confers nothing, and a grant naming its own creator as client is void.
- **Backdating.** Authority compares block positions on one chain, never signature timestamps, and expiry uses block time.
- **Over-broad or forgotten grants.** Single-purpose clients ask for listed actions. The wallets show each grant's actions, registry and expiry, list grants for revocation, and can narrow a grant's actions in place.
- **Transferred objects.** Ownership cannot create authorship. A transfer ends attribution unless it is a handover to the author or to a client the author granted, and a handover changes only who can edit and withdraw the object.
- **The author's own key.** An object published under it has no grant to revoke. Whoever holds the author's key can edit or withdraw it, as they can act as the author anywhere else. Archon's key rotation (§8.8 of the Archon white paper) applies to that key.
- **Sign-in.** Anyone can see and answer a challenge, so Memepool signs a browser in only with an answer at its first version, from the browser that asked, and asks the user to confirm the identity that answered.
- **Untrusted rendering.** Every object is untrusted input. Clients render Markdown to elements, never to raw HTML, follow only `https:` and `did:` links, load no remote images, render math with trusted commands disabled, and bound the bytes and the number of embeds they fetch before rendering. Memepool also refuses an image whose asset states more pixels than its limit; that figure is the asset's own statement, not a measurement of the decoded image.
- **Spam.** Anchoring has a cost but is not a rate limit. Services limit what they publish and store, and readers choose labellers and block lists.
- **Unavailable content.** A CID names content; it does not keep it. Content stays available only while some node pins it. The client that published it pins it, so it lasts as long as that client keeps it, and anyone who needs it to last longer can pin it too.
- **Evidence can change.** Attribution is computed from the evidence a node holds. Late evidence of an earlier anchor or a chain reorganization can change a history, and indexers then compute the publications again. Archon's own rules decide which history a node accepts.
- **Privacy of reading.** A hosted indexer learns which authors and labellers a reader asks about, and a node that resolves embeds learns which versions are read.

---

## 12. Comparison with Other Open Social Protocols

ActivityPub, the AT Protocol and Nostr each address parts of the problem in §2, and each is ahead of Memeplex in important ways: they have large networks of users, mature applications and moderation tools, publishing that is immediate and needs no chain fee, and private messaging. The table compares the designs, as each system's own documentation describes them, rather than their adoption.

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
| Speed and cost to publish | Counts once a chain anchors it; the node operator pays a fee per batch | Immediate; the server operator bears hosting | Immediate; the PDS host bears hosting | Immediate; relays set their own terms |

**ActivityPub and Mastodon.** ActivityPub is a W3C Recommendation, and Mastodon is a server that implements it. A community can run its own server with its own rules, and the network of servers is large and established. Moderation is done by each server's moderators, with mature tools for limiting accounts, suspending them and blocking whole servers. The cost of this design is that an account and its posts belong to the server: moving to another server takes followers along but not posts, and the server holds the key that signs for each account.

**AT Protocol and Bluesky.** The AT Protocol separates identity (a DID), hosting (the PDS) and views (relays and app views). Repositories are signed, so data can be verified independently of the server that serves it, and an account can move between PDSs with its data. Its labeler system lets users subscribe to independent moderation services, which is the closest relative of Memeplex labels. Applications act through OAuth with scopes rather than by holding the user's key. The PDS holds the account's signing key, and a repository keeps the current records rather than every version of them.

**Nostr.** Nostr is the simplest of the three: a key pair is an identity, every event is signed by its author, and any relay can carry it. That makes authorship verifiable everywhere and moving between relays trivial. Remote signers (NIP-46) let applications request signatures without holding the user's key. The protocol has no standard way to rotate a key, so an identity cannot survive the loss or leak of its key, and delegating limited authority to an application (NIP-26) is marked unrecommended. Moderation is done by relays and clients, with shared mute lists, reports and labels.

**Memeplex** shares Nostr's property that authorship is verifiable from signatures and the AT Protocol's separation of identity from hosting and views. What it adds is a public record of delegation: a grant that says which application may publish what for whom, and a chain position for every publication that shows whether the grant was in force when it was made. Keys can rotate, as Archon DIDs allow, and every version of every object stays citable. The cost is that a publication counts only after a chain anchors it, that someone pays to anchor it, and that version 1 has no private publishing. Memeplex is also new, with far fewer users and applications than any of the three.

---

## 13. Scope and Open Questions

### 13.1 Not in version 1

- **Private publishing.** All content is public plaintext. There are no private circles or audience restrictions.
- **A public follow graph.** Follows are private reader state, unless a reader publishes a feed. There are no follower counts.
- **Central ranking or mandatory moderation.** Neither is defined, by design.
- **Payments.** There is no payment rail. Lightning payments to an author for something they published are planned and not designed.
- **Re-delegation.** A client cannot delegate its grant to another client.

### 13.2 Open questions

- **Scale.** Every object, of every kind, is a DID that every node gossips, replays and indexes. A first sizing run loaded up to 300,000 objects on one node, and after the fixes it led to, a node has held a million objects. Import is the current limit: a node takes in a few hundred objects a second at most. The planned benchmark at 1, 5 and 10 million objects, including the cost of attribution, has not been run. The results are in [`tests/scale/memeplex`](../tests/scale/memeplex/README.md) and the reference's Scale section.
- **Schema publication.** The version 1 schemas are in the repository and mirrored in [archetech/schemas](https://github.com/archetech/schemas). Publishing them as Archon schema assets, with their DIDs pinned in the protocol, is still to be done.
- **Latency.** An object waits for its chain. Readers and authors see different states during that time, and a client has to present pending work clearly.
- **Content availability.** Pinning is the publishing client's responsibility. A client that stops pinning takes its content off the network unless someone else pins it.
- **Indexers at scale.** The reference indexer holds its index in memory and rebuilds at start. How far that approach scales has not been measured; any index that persists or is partial must still agree with a full rebuild on the same evidence.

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
