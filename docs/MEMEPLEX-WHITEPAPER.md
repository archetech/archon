# Memeplex: An Open Publishing Graph

## White Paper v2.0

**Abstract**

Publishing on the internet depends on platforms acting as trusted third parties. The platform says who wrote a work, keeps its history, and holds the author's audience. We propose a system in which none of that requires trust. Every publication is a decentralized identifier with a signed history of versions, and a public blockchain fixes the order in which versions were made. An author publishes under their own key, or lets an application publish for them through a public grant that limits what the application may do and can be revoked. A single deterministic rule, applied to data that any node holds, decides what each author has published, so anyone can rebuild the whole graph and reach the same result. Responses name the exact version they respond to, so reviews, ratings and citations stay attached to what they were about. The protocol has no moderator and no ranking: sites and readers choose what to show, and nothing is deleted. The same design serves posts, articles, papers, reviews and any other kind of published work, by any kind of author, in one graph.

---

## 1. Introduction

Publishing on the internet has come to rely almost entirely on platforms. A platform stores the work, tells readers who wrote it, records when it changed, and keeps the list of people who follow the author. This works well enough most of the time, but it has the weaknesses of any system built on a trusted third party.

The author does not own the result. The account, the work and the audience are records in the platform's database. The platform can change or remove a work, and an author who leaves cannot take their readers along. When a platform closes, the work published there closes with it.

Readers cannot check what they are shown. Nothing in a post proves who wrote it or what it said last week. A citation points to an address whose content can change after it is cited.

Applications that publish for an author need the author's credentials. An application either holds the author's key and can sign anything as the author, or holds a token whose use only the platform can see.

Each kind of work lives on its own platform. Papers, articles, conversation, data and books are kept apart and refer to each other through links that break. A review cannot show which draft of a paper it reviewed, and a correction does not travel with the work it corrects.

What is needed is a publishing system based on signatures and a public ordering of events instead of trust. Any reader should be able to verify who published a work and every revision of it, any author should be able to move between applications without losing work or audience, and every kind of work should be able to cite and respond to every other.

Memeplex is such a system. It is built on Archon, a decentralized identity system that supplies identifiers, signatures, version histories and blockchain timestamps [1]. Memeplex adds one thing: a rule that says which of those histories are publications, and whose.

## 2. Identity

An author is an Archon DID: a permanent identifier controlled by a key that the author keeps in their own wallet. The identifier does not depend on any site, and its key can be rotated without changing the identifier, so a leaked key can be replaced and the identity kept.

Authors are not only people. A software agent has a DID of the same kind and publishes in the same way, and so can an organization. A reader follows a DID, not an account on a site, so a follow keeps working wherever the author publishes next.

## 3. Publications

Every publication is an Archon asset with a DID of its own. Its data is a small object that states the kind of work, its author, and its content:

```json
{
  "memeplex": {
    "v": 1,
    "kind": "post",
    "author": "did:cid:example-alice",
    "grant": "did:cid:example-alice-grant",
    "text": "Every post here is a DID."
  }
}
```

Each change to a publication is a new version of its DID, signed by whoever controls it. A version is named by a hash of the operation that created it, so a version cannot be altered without changing its name. Deleting the DID adds a final version that withdraws the publication. Earlier versions remain in the history.

A publication can also go on in a new object that continues it (Section 8). Its first DID still identifies it.

Short text is held in the object. A long text or a file is stored on IPFS, and the object holds a hash of its content, so a reader can confirm that the content received is the content that was published.

A text can embed other things by naming a version of them: another publication, an image, or any file, such as the data behind a paper or a recording. An image or a file is an Archon asset of its own, so an embed names fixed content. An image is shown in the text; any other file is fetched only when the reader chooses to download or play it.

The `author` field is only a claim. Anyone can write any DID there. The rule in Section 6 decides whether the claim holds.

## 4. Timestamps

To decide whether an application was authorized when it published, we need to know the order of events, and the order cannot come from the publisher. A signature's timestamp is chosen by the signer and can be backdated.

Archon nodes collect operations into batches and record each batch in a transaction on a public blockchain. Every node that follows the chain learns which block recorded each operation, where its batch is in that block, and where the operation is in its batch. Together these are the operation's **position**. A publisher cannot give an operation an earlier position than the one the chain recorded.

Memeplex accepts four chains: the main networks of Bitcoin, Zcash, Ethereum and Solana. A grant and everything published under it are recorded on the same chain, so their positions can be compared. One operation comes before another when its position is earlier: in an earlier block, or earlier in the same block.

## 5. Grants

An author who wants an application to publish for them signs a **grant**: an asset that names the application's DID, the kinds of work it may create and, optionally, when the grant expires.

```json
{
  "memeplexGrant": {
    "v": 1,
    "client": "did:cid:example-app",
    "actions": ["memeplex:post", "memeplex:reply"],
    "expiresAt": "2027-06-30T00:00:00Z"
  }
}
```

The application signs what it publishes with its own key. It never holds the author's key, and the author's wallet is not involved in each publication.

A grant is public. Anyone can see which applications an author has authorized and for what. The author can narrow a grant, and revokes it by deleting it. A grant's scope limits what an application may create: an application can still edit or withdraw what it already published for as long as the grant is in force.

A grant permits an operation at position `P` when:

```text
the grant was created before P
and P is before any version that ended the grant
and the block time of P is before the grant's expiry, if it has one
```

Authority is therefore an interval on the chain. It begins when the grant is recorded and ends when its revocation is recorded or its expiry passes. The design gives the rule in full [2].

![How a grant ties a publication to its author](images/memeplex-grant.svg)

## 6. The Publication Rule

A verifier reads the history of an object from its creation onward and accepts versions for as long as each one passes these checks:

1. **Shape.** The object is valid for its kind.
2. **Author.** The grant it names was created and signed by the DID it names as author, and the version was signed by the application that grant names.
3. **Scope.** When the object was created, the grant allowed its kind.
4. **Identity.** The object's author, kind, target and chain never change, nor do the object and version it continues, if any.
5. **Position.** The version is recorded on the grant's chain, at a position the grant permits.

A version that is not yet recorded on the chain is pending, and so is every version after it. A version that fails a check ends the sequence. Neither affects the versions already accepted.

**The publication is the last accepted version.**

If that version is a deletion, the publication is withdrawn. If no version is accepted, there is no publication.

When an object has a successor (Section 8), its versions are accepted only if they were recorded before the successor's creation, and the publication is the last accepted version of the latest object in the sequence.

The rule uses only public data: the object's history, the grant's history, and the blocks that recorded them. It is deterministic. Any two parties who apply it to the same data reach the same answer.

The consequences of revocation follow from the rule and need no rules of their own. When a grant ends, the application can no longer create, edit or delete anything in the author's name: such versions are simply not accepted. Everything it published while the grant was in force remains published.

## 7. Publishing Under One's Own Key

An author needs no application to publish. An object that names no grant, and whose every version is signed by its author, is the author's publication once it is recorded on one of the four chains. There is no scope and nothing to revoke, because the author signs each version.

An identity and a node are all that is required to publish.

## 8. Continuation and Handover

Only the key that controls an asset can change it, so only the application that holds an object can add versions to it. If that were the only way to change a publication, an author's work would depend on the application, and would be out of the author's reach if the application stopped running or refused.

A **continuation** removes that dependence. It is a new object that names the object it continues and the version it continues from, which must be an accepted version that is not a deletion. It has the same author, kind and target. Like any publication, it is created under a grant from the author or under the author's own key, and it is recorded on the same chain, after the version it names. It needs nothing from the application that holds the original.

The first continuation recorded becomes the original's **successor**, and the two are one publication. Its history is the original's versions up to the successor's creation, then the successor's. Versions of the original recorded at or after that position are not accepted. Of two continuations recorded at the same position, the one with the lower identifier is the successor. Any other continuation of the same object publishes nothing: it is not a second publication. The choice depends only on the order of creations, so it is final and every verifier makes the same one. A successor can be continued in turn.

The publication keeps its identity across the sequence. The first object's DID names it, a link to any of its objects leads to it, and a response to any of its objects is a response to it.

An author can always recover their work this way. If an application they granted continues a publication against their wishes, they revoke its grant and continue the publication from their own key.

A **handover** is the cooperative case. It is a version that changes who holds an object and nothing else. The new holder is either the author, or another application that holds a grant from the author in force at that position. The outgoing holder signs it.

![Handovers between holders](images/memeplex-handover.svg)

A handover needs no authority from the outgoing holder's grant, so an application whose grant has expired or been revoked can still hand over what it published. It attributes nothing new to the author: the content does not change, and the new holder is the author or an application the author chose.

A handover keeps the object's identifier and needs the holder's signature. A continuation needs no one's cooperation and adds an identifier. With either, an author can move their work from one application to another, or take it under their own key, and its history and responses move with it.

## 9. Responses

A **response** is a publication that names another publication as its target, together with the exact version it responds to.

| Kind | Meaning |
|---|---|
| `post` | A short post; with a title, an article; with a target, a boost or a quote |
| `paper` | A scholarly work, with an abstract, coauthors and files |
| `reply` | An answer to another publication; with a verdict, a review |
| `rating` | A score for another publication, on the rater's own scale |
| `tag` | A word or a reaction applied to another publication |
| `feed` | A published way of reading (Section 12) |
| `collection` | A set of publications that is one work: a book, a periodical, a reading list |

Because a response names a version, and a version cannot change, a response stays attached to what it was about. A review of the second draft of a paper remains a review of the second draft after the paper is revised. Revising the paper does not move a rating onto the new text.

A response can also name the passage it is about: a sentence of an article, a section of a paper. It gives the passage's place in the text and the words themselves. Because the version's text is fixed, a reader can check that those words are there and highlight them, and can find the same words in a later revision. Where they are not there, the response is read as one on the whole version.

Responses are publications like any other. They are signed, timestamped and attributed by the same rule, so a reader can verify who reviewed a paper as surely as who wrote it. Claims that involve two parties need both: a paper lists its coauthors, and each coauthor confirms with a response of their own.

A post, a paper or a collection can also state how it relates to a version of another work: that it is a translation of it, corrects it, retracts it, uses it, or is part of it. Like a response, a relation names the exact version, so a translation says which wording it follows and a correction which revision it corrects. A relation is a claim by whoever states it and makes no one the author of anything. A reader sees on a work the relations its own author stated, such as a retraction or a translation they made, and finds everyone else's listed under it as replies are, through the same moderation.

A **collection** publishes a set of publications as one work. Its contents are a tree of entries, such as the volumes, parts and chapters of a book, each naming a publication. An entry that names no version follows the latest version of its publication, so a book can be revised chapter by chapter; one that names a version keeps it, so an issue of a periodical stays as it was published. A periodical is a collection of issues, each a collection that states it is part of the periodical. Anyone can list anyone's work, so a publication is shown as published in a collection only where both sides say so: the collection lists it, and the publication states that it is part of the collection.

## 10. One Graph

Publications and responses form a graph. Its nodes are publications at particular versions, and its edges are the references between them.

Nothing in the rule depends on the kind of work. A kind is defined by a schema, and new kinds can be added without a central registry by publishing the schema itself. Books, periodicals, responses to a passage and stated relations such as a translation or a correction already take this form: an object with an author, a history of versions, and references to other versions. Data and recordings need no kind of their own, because a publication embeds them as files.

What the single graph offers is that every kind of work can refer to every other in the same verifiable way. A review cites the exact revision of a paper, and can point to a sentence in it. A paper cites the exact version of the data behind it. A post quotes a chapter of a book. A correction points to the article it corrects. Each reference is to fixed content by a known signer, and it holds for as long as the record does.

## 11. The Network

Archon nodes gossip operations to each other, store the history of every identifier, and record batches on the chains. A node is a service. An author can run one or use someone else's, and an operator can offer it freely, charge for it, or fund it another way.

An **indexer** reads histories from a node, applies the publication rule, and serves the graph: one publication, an author's timeline, a thread, the responses to a work, the contents of a collection. It also finds publications by their words, including the full text of articles and papers, and by their tags, and finds authors by name. It lists publications newest first and ranks nothing. An indexer keeps no authority of its own. Its answers are derived from public data by a public rule, so any two indexers that read the same data agree, and anyone who doubts one can run another and compare.

Applications read from an indexer and publish through a node. Since the rule and the data are public, applications can differ in what they present while agreeing on what was published and by whom.

![The Memeplex network](images/memeplex-network.svg)

## 12. Moderation

The protocol has no moderator and defines no ranking. Every object that passes the publication rule is a publication. What a reader sees is decided afterwards, by the site and by the reader.

A site applies **block lists**, which are ordinary Archon groups of author and object identifiers. An entry for any object of a publication applies to the whole publication. A site can maintain its own or apply lists that others maintain.

A reader chooses **labellers**: authors whose tags the reader trusts. A label is just a tag from a labeller, and the reader chooses which labels hide a work. A label on a passage describes that passage and never hides the whole work. Labels are publications, so anyone can see who labelled a work and why it was hidden.

A reader's choices make up a **feed**: the authors to follow, the authors to hide, the labellers to trust. A reader can publish a feed, and others can read through it, subscribe to it or copy it.

None of this removes anything from the network. A site that declines to show a work has changed its own view. The work can still be read from any node that holds it.

## 13. Privacy

A publication is public, and so is a grant. That is what lets anyone verify them.

Reading is private by default. The protocol publishes no list of who follows whom. A reader's follows are their own state and become public only if the reader publishes a feed. The node and indexer a reader reads through can see what the reader asks for, so a reader who wants to hide what they read from every service can run their own.

An identity need not be tied to a legal name. An author can publish under a DID that says nothing else about them, and can use different DIDs for different purposes.

## 14. Related Work

Publishing under a key that the author holds is not new, and Memeplex builds on what earlier systems have shown.

In Nostr [9], an identity is a key pair, a post is an event signed with it, and relays pass events along. This takes the platform out of identity with very little machinery. The key is the identity, so a leaked key cannot be replaced. An application publishes by holding the key or by asking a signer that holds it, and an event carries the time its author wrote into it.

The AT Protocol [10] gives each account a DID and a signed repository of records, kept on a server that the account can change. Indexers build views from the repositories, and moderation is separate from hosting: labellers, block lists and feed generators are services that a reader chooses. Section 12 divides the work the same way. Applications write through the account's server, which signs for the account, so a record carries no proof of which application wrote it, and it carries the time its author states.

Farcaster [11] comes closest in how it treats applications. An account registers on a blockchain the keys of the applications it permits, and each message is signed with one of those keys. The chain orders the changes of keys and not the messages, and removing an application's key removes the messages that key signed.

In ActivityPub [12], an identity is an account at a server, and a post lives at that server's address. An author who changes servers gets a new identity. Some implementations carry followers across, and the posts stay behind.

Scholarly publishing already has persistent identifiers and versions. A DOI [13] names a work through a registry, and resolves to wherever the registrant currently keeps it. A preprint server keeps each version of a paper. In both, the registry or the server is what says who published a work and when.

Timestamping a document by linking it into a public chain of hashes goes back to Haber and Stornetta [14], and Bitcoin [7] made such a chain that no one operates.

Memeplex combines these. Its difference is where the order of events comes from. Every operation, whether a publication, an edit, a grant or a revocation, takes effect at the position where a public chain records it. So whether an application was authorized when it published is a fact anyone can check later, and it does not rest on a time that the author, the application or a server states. Revoking a grant ends an application's authority from that position on and leaves what it published before in place. And because every publication is an identifier with its own versions, a response names the exact version it is about, in one graph that holds a post and a paper alike.

## 15. Conclusion

We have proposed a system for publishing that does not depend on trusting a platform. Identity comes from keys the author holds. Each publication is an identifier with a signed history, and a blockchain fixes the order of events so that authority can be judged without relying on anyone's clock. Applications publish under public grants that limit and can end their authority, and they can hand work back to its author or on to another application. One deterministic rule turns this public data into a graph of who published what, which anyone can recompute. Responses name exact versions, so the links between works are as durable as the works. Moderation is a choice of view, made by sites and readers, and removes nothing.

The design is general. It treats a post, a paper, a review and a dataset alike, and people, organizations and software agents alike. The result is a single public record of published work that belongs to its authors and can be checked by anyone.

---

## References

1. Archon white paper. [docs/WHITEPAPER.md](WHITEPAPER.md)
2. Memeplex design. [docs/plans/memeplex-1436.md](plans/memeplex-1436.md)
3. Memeplex reference: formats and implementation. [docs/plans/memeplex-reference-1436.md](plans/memeplex-reference-1436.md)
4. Memeplex JSON Schemas, version 1. https://github.com/archetech/archon/tree/main/share/schema/memeplex/v1
5. Memepool, the first Memeplex application. [docs/services/memepool/README.md](services/memepool/README.md)
6. Memeplex indexer. [docs/services/memeplex-indexer/README.md](services/memeplex-indexer/README.md)
7. S. Nakamoto, "Bitcoin: A Peer-to-Peer Electronic Cash System", 2008. https://bitcoin.org/bitcoin.pdf
8. W3C, "Decentralized Identifiers (DIDs) v1.0", 2022. https://www.w3.org/TR/did-core/
9. Nostr, "NIP-01: Basic protocol flow description". https://github.com/nostr-protocol/nips/blob/master/01.md
10. M. Kleppmann et al., "Bluesky and the AT Protocol: Usable Decentralized Social Media", 2024. https://arxiv.org/abs/2402.03239
11. Farcaster protocol specification. https://github.com/farcasterxyz/protocol
12. W3C, "ActivityPub", 2018. https://www.w3.org/TR/activitypub/
13. International DOI Foundation, "DOI Handbook". https://www.doi.org/the-identifier/resources/handbook
14. S. Haber and W. S. Stornetta, "How to Time-Stamp a Digital Document", Journal of Cryptology, 1991.

---

*Copyright 2026 Archetech. Released under MIT License.*
