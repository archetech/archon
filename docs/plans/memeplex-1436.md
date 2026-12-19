# Memeplex: an open publishing graph (#1436)

Status: implemented; the [Memeplex white paper](../MEMEPLEX-WHITEPAPER.md) gives an
account of it for readers outside the project. This core defines grants, attribution and
publication state; the [reference](memeplex-reference-1436.md) defines formats and
implementation detail.

**Memeplex lets a person publish through an application without giving it their
identity keys, or under those keys directly. Every publication has its own
identity, history and place in a shared graph.** Memepool is the first client; any
client can publish into the same graph or build a different view of it.

A grant authorizes a client, or the author signs for themselves. A signed history
records the work. The last attributed version is the publication.

## The model

There are two asset shapes and one relationship:

| Element | Meaning |
|---|---|
| **Grant** | A user authorizes one client to publish particular kinds of objects. |
| **Object** | A client publishes a versioned work under that grant, or the author publishes it under their own key. |
| **Target** | An object responds to a particular revision of another object. |

```mermaid
flowchart LR
    U[User / wallet] -->|creates| G[Grant]
    G -->|authorizes| A[Client / publisher]
    A -->|creates and edits| O[Object]
    O -->|names| G
    O -->|target + targetVersion| T[Another object's revision]
```

The **author** is the user to whom a publication is attributed. The **publisher**
is the agent that signs and controls it. Under a grant, the publisher is a separate
client agent: keeping those roles distinct is what lets the wallet authorize an
application without becoming that application. An author can also be their own
publisher, signing and controlling the object with the identity it is attributed
to and naming no grant (see
[Publishing under the author's own key](#publishing-under-the-authors-own-key)).

Archon supplies asset identity, signatures, accepted histories, storage references
and chain receipts. Memeplex interprets those histories as publications. It adds
no Gatekeeper authorization rule. Indexers compute the graph; readers choose its
presentation, ranking and moderation.

## A small vocabulary

Every object carries `didDocumentData.memeplex`, including `v: 1`, `kind` and
`author`, and `grant` unless its author publishes it under their own key. Seven
kinds describe what the author is doing:

| Kind | Meaning | Variations |
|---|---|---|
| `post` | Say or share something | A title makes an article; a target makes a boost or quote post. |
| `paper` | Publish scholarly work | Markdown body, authors and abstract; optional PDF and source downloads. |
| `reply` | Answer another object | A verdict makes a review. |
| `rating` | Assess another object | A score on the author's declared scale. |
| `tag` | Describe another object | A word makes a label; an emoji makes a reaction. |
| `feed` | Publish a way of reading | A title and a document of lists: who to show, who to hide, whose labels count. |
| `collection` | Publish a set of publications as one work | A title and a document of contents: a book, a periodical and its issues, an anthology, a reading list. |

A **response** is an object that names one version of another object as its
`target` and `targetVersion`. It is a role, not a kind: a reply, a rating and a
tag are always responses, and a post is one when it has a target, which makes it
a boost or a quote post. Replies, ratings and tags require `target` and
`targetVersion`. Posts may carry both; papers, feeds and collections carry neither. A plain
boost is a post with a target and no body.
`kind` determines thread membership, so boosts and reactions need no special
thread mechanism. The graph has no independently maintained thread-root field.

Text is inline or referenced by IPFS CID. The object carries no separate creation
clock: its operation history already supplies one. Long essays and one-line posts
share the same identity, revision and attribution rules.

The [reference](memeplex-reference-1436.md#object-format) defines the complete
fields, schemas, kind semantics and examples. Those definitions are part of the
protocol; they do not create additional attribution paths.

## One grant, one client, one chain

A grant is an ordinary asset created and signed by its user. Its data is the
authorization:

```jsonc
{
  "memeplexGrant": {
    "v": 1,
    "client": "did:cid:…client",
    "request": "did:cid:…request",
    "actions": ["memeplex:post", "memeplex:reply", "memeplex:tag"]
  }
}
```

The named client must differ from the user. A grant created by someone else and
later transferred to the user confers no authority. The grant's schema applies;
`request` is the DID of the grant request it answers, when it answers one, and
carries no authority.

| Action | Kinds it permits |
|---|---|
| `memeplex:post` | `post`, `paper` |
| `memeplex:reply` | `reply` |
| `memeplex:rate` | `rating` |
| `memeplex:tag` | `tag` |
| `memeplex:feed` | `feed` |
| `memeplex:collection` | `collection` |
| An extension's pinned schema DID URL | That extension kind |

`actions` is optional. A grant without it permits every core kind, which is what a
full client such as Memepool asks for; single-purpose clients (a reaction widget, a
posting bot, a labelling service) ask for less, so that a compromised client can do
less under the user's name. Extension kinds are never implied: a grant permits one
only by listing its schema DID URL, because a user cannot have reviewed a kind defined
after the grant. The field exists in v1 even though most grants omit it, because
adding it later would need a new `v` (see the reference's Evolution rule), and
verifiers that predate that `v` could not read restricted grants at all.

A permitted creation includes permission to edit and delete that object while
the grant is live, even if its actions later narrow. An object handed to the client
under the grant (see [Handing an object over](#handing-an-object-over)) is edited
and deleted on the same terms. There is no re-delegation in v1.

A grant may carry `expiresAt`, an ISO 8601 UTC date-time. Operations anchored in a
block whose time is at or after it are outside the grant. Expiry publishes and
deletes nothing: the grant's history stays, so earlier work stays attributed. A
grant must not use Archon's `validUntil`, which lets nodes delete a DID's history.

The grant and its objects are created on the same chain registry and stay there.
Only these mainnets are permitted:

| Registry | Chain |
|---|---|
| `BTC:mainnet` | Bitcoin |
| `ZEC:mainnet` | Zcash |
| `ETH:mainnet` | Ethereum |
| `SOL:mainnet-beta` | Solana |

A grant on any other registry, testnets and `local`, `hyperswarm` and `pin`
included, is void. Adding a registry is a protocol revision. Objects gossip before
anchoring, but attribution waits for chain evidence.

The user changes `actions` or `expiresAt` in place with a **scope update**: an
update, signed by the user, that changes nothing else and still satisfies the grant
schema. The grant's **active history** is its creation followed by scope updates,
up to the first operation that is anything else. That operation ends the grant:
normally a deletion (`revokeDID`), but also a change of client or other data, a
transfer or a registry change. The client cannot change in place, because its
objects are controlled by it.

### Authority is an interval

For user `U`, a **valid grant** is an asset whose accepted history establishes all
of the following:

1. Its creation data satisfies the grant schema.
2. Its create operation names `U` as controller and is signed by `U`.
3. It was created on a permitted registry `R`, without `validUntil`, and its creation
   has an accepted chain receipt on `R`.
4. Its creation data names a client agent `A` different from `U`.

`X ≺ Y` means receipt `X` on the grant's registry comes before receipt `Y`.
Positions are compared by the chain ordinal that Archon gives every anchored
operation, `[height, index, opidx]`, in that order, which is the order the
Gatekeepers authorize by. Two receipts with equal ordinals are unordered, and so
are two in one block where either lacks `index` or `opidx`. The
[reference](memeplex-reference-1436.md#positions-on-each-chain) says what `index`
is on each chain.

A valid grant permits an operation at position `P` when:

```text
grant creation ≺ P
and
P ≺ every anchored operation after the active history
and
each anchored scope update ≺ P or P ≺ it
and
time(P) < expiresAt of the version in force at P, if it has one
```

The **version in force** at `P` is the latest of the creation and the anchored scope
updates before `P`, and of two that are unordered with each other, the later in the
history; the client always comes from the creation. A pending operation
has no effect until it is anchored, and a pending creation leaves the grant's
authority pending. `time(P)` is the time of the block that anchors `P`, set by the
chain rather than the publisher. Block times are not strictly increasing, so expiry
is approximate: a block shortly after the deadline can still pass (up to about an
hour on Bitcoin). Revocation is the exact cutoff.

Publishers choose `proof.created`, so they can backdate a signature, but they cannot
anchor an operation in an earlier block. That is why attribution compares positions
on one chain, and uses no clock but block time, for expiry.

## One rule for publication

Read an object's accepted history in predecessor order. Attribute its longest
prefix whose versions satisfy the following checks. These are the checks for an
object published under a grant; one that its author publishes under their own key
is checked as [below](#publishing-under-the-authors-own-key).

| Check | Creation | Each later version |
|---|---|---|
| Shape | Valid kind schema and semantic rules | Same validation; deletion uses its predecessor's identity and needs no data body |
| Author and publisher | Grant creator is `author`; creation controller is the grant's client | Predecessor controller is that same client, unless the version is a handover |
| Scope | The version in force at the creation permits `kind` | Creation's permission continues to cover edits and deletion |
| Identity | Establish `author`, `kind`, `grant`, `target`, controller and registry; no `validUntil` | Updates preserve them; `targetVersion` may change. Only a handover changes the controller or `grant`. Deletion takes identity from its predecessor. |
| Position | Receipt is on the grant's registry, inside its authority interval | Same condition, for the grant the object is held under at that version |

Object data comes from the version being checked, not the current document.
An asset transfer cannot manufacture authorship: Archon requires the previous
controller's signature, not the recipient's agreement. `proofs/memeplex` proves
that, on histories the Gatekeeper accepts, every attributed version was signed by
a holder the author authorized at its position (the author under their own key,
or the client of a grant the author created, on the object's registry, in force
there), or is a handover signed by the previous holder that changes nothing but
the holder, and checks the model against the verifier on the signed vectors.

A missing anchor leaves that version and its successors pending. A failed check
ends attribution for that version and its successors. Neither case erases the
already-attributed prefix. A creation that fails cannot be repaired into a
publication by a later edit. These decisions are relative to the current accepted
histories and receipts; reconsider them when that evidence changes.

**Publication state is the last version in that attributed prefix.**

| Prefix result | Publication state |
|---|---|
| No attributed creation; creation pending | Pending, never presented as verified authorship |
| No attributed creation; creation fails | No publication |
| Last attributed version is a creation or update | Show and count that version |
| Last attributed version is a deletion | A tombstone; no longer counted |

Apply this same state to timelines, threads, ratings, labels and coauthor
confirmations. An unauthorized deletion, invalid edit or removed `memeplex`
member changes none of them. Clients may expose the later history separately.

For example, if a rating is created at block 20, edited at 30, its grant revoked
at 40, and the client deletes the rating at 50, the publication remains the rating
from block 30. If its deletion was instead attributed at 35, it is withdrawn.
No special rule for ratings or revocation is needed.

### Publishing under the author's own key

An object can also be published with no grant. Such an object has no `grant`
field, and its controller is its `author`. The checks above apply to it with these
substitutions:

| Check | Creation | Each later version |
|---|---|---|
| Author and publisher | Creation controller is `author` | Predecessor controller is `author` |
| Scope | None: any kind | None |
| Identity | Establish `author`, `kind`, `target`, controller and registry, and that there is no `grant`; no `validUntil` | Updates preserve them, so `grant` stays absent |
| Position | Created on a permitted registry; receipt is on that registry | Receipt is on the same registry |

The permitted registries are the ones a grant may be on (see
[One grant, one client, one chain](#one-grant-one-client-one-chain)). No position
is compared with another: a version counts once it is anchored on the object's
registry, in whatever block. There is no expiry or revocation, because the author
signs each version themselves; withdrawal is a deletion, as for any object.

An object moves between the two ways of publishing only by a
[handover](#handing-an-object-over). Any other update that adds, removes or changes
`grant`, or changes the controller, is not attributed. An object that names a
grant is judged by the grant rules alone, even when its controller is its author; a
grant's client is never its user, so such an object is not attributed. An object
that names no grant and whose controller is not its author is not attributed
either. A grant that names its own creator as its client is still void: an author
who wants to publish under their own key names no grant.

### Handing an object over

An object's **holder** is its controller together with the `grant` it names: a
grant's client with that grant, or the author with no grant. A **handover** is an
update that changes the holder, that is the controller, `grant` or both, and
nothing else in the object. The holder before it signs it, as Archon requires of
any update of an asset. Its new holder is one of these:

| New holder | Controller | `grant` |
|---|---|---|
| The author | `author` | Absent |
| A client of the author's, which may be the client that holds the object, under another grant | The grant's client | A grant whose user is `author`, on the object's registry, that permits an operation at the handover's position |

A handover is attributed when the version before it is attributed and it is
anchored on the object's registry; until it is anchored, it and the versions after
it are pending. It needs no authority from the holder before it: a handover to the
author is attributed whether that holder's grant is live, expired, revoked or
narrowed, and so is a handover to a client, so that the end of a grant does not
leave what was published under it with no one who can edit it. A client whose
grant has ended and that holds a new grant from the same author moves its objects
to the new grant this way. A handover to a client needs the new grant to permit an operation at the handover's
position, as [Authority is an interval](#authority-is-an-interval) defines it: the
grant was created before it, has not ended, and has not expired. Its scope is
not consulted, because a scope limits creations. A handover attributes nothing new:
the object is unchanged, and the new holder is the author or one the author
authorized.

From the handover on, each later version is checked against the new holder exactly
as if that holder had created the object: it keeps that controller and that
`grant`, or no `grant`, and its position must be inside that grant's authority, or
anywhere on the object's registry for the author's own key. An object can be handed
over any number of times, by the same rule each time, in any direction: from a
client to the author, from one client to another, from one grant of a client to
another, and from the author to a client.

`author`, `kind`, `target`, the registry and the absence of `validUntil` stay as
they were across a handover, as across any edit, and `targetVersion` and the
content change only in an edit, not in a handover. These are not attributed, and
end attribution for the versions after them:

- an update that changes the controller or `grant` and also changes anything else
  in the object;
- an update whose controller is neither the author with no `grant` nor the client
  of the grant the update names, such as one that changes the controller and leaves
  `grant` as it was, or names another client's grant and leaves the controller as
  it was;
- a handover to a grant that is void, from another user, on another registry, or
  that does not permit an operation at the handover's position; one whose creation
  is not anchored leaves the handover pending.

Only an asset's controller can transfer it, so a handover happens only while the
holder can still sign. An author who needs to change an object that a client holds
and will not hand over [continues](#continuing-a-publication) it instead.

A handover and a continuation both move a publication to another holder. A handover
keeps the object's DID and needs the holder's signature. A continuation needs
nothing from the holder and adds a DID to the publication. A client that can hand an
object over should; a continuation is for when it cannot or will not.

### Continuing a publication

An author can continue a publication from a client that does not hold it, by
creating a new object that names the original. The original and the continuation
are then one publication. This is needed because a handover needs the holder:

- the client that holds the object may be gone, with its key, or may refuse;
- editing from another site then needs no request from one site to another, no
  address for the holder, and no question of what authorizes the holder to act;
- an object published under a grant that was made with a stolen key is withdrawn by
  the author continuing it under their own key and withdrawing the continuation;
- the content of a publication whose client closes is kept by the client that
  continues it, which stores the content it copies.

**Fields.** An object of any kind may carry `continues`, a DID, and
`continuesVersion`, a `versionId` of that DID, both or neither. They are separate
from `target` and `targetVersion`, which a response keeps for what it is about. An
object with `continues` is a **continuation** of the object it names, its
**original**.

**A continuation counts** when all of these hold:

1. Its creation is attributed by the [publication rule](#one-rule-for-publication)
   in its own right: under a grant from its author that is in force and whose scope
   allows its kind, or under the author's own key. It needs nothing else.
2. The version of the original it names is in the original's attributed prefix,
   and is a creation or an update, not a deletion.
3. It has the same `author`, `kind` and `target` as the original. Its
   `targetVersion` may differ, as an edit's may.
4. It is on the original's registry, and its creation's position comes after that
   version's (`≺`).

A continuation's `continues` and `continuesVersion` are part of its identity: a
later version that changes or removes them is not attributed, and ends its
attribution as any other change of identity does.

**One successor.** Of the continuations of an object that count, its **successor**
is the one whose creation comes first by `≺`. Of two or more that no other comes
before (equal ordinals, or ordinals in one block of which one lacks a part), the one
with the lowest DID is the successor. Only the creations decide this: a successor
that is later withdrawn, or whose later versions are not attributed, stays the
successor, and no other continuation takes its place.

The successor is chosen from the continuations a verifier holds. The choice is
final once the verifier holds every continuation that counts and whose creation is
not anchored after the successor's creation. A continuation anchored after it never
changes the choice, and neither does one that does not count. A continuation that
counts and is anchored before the successor's creation, or in its block without an
order to it, can change the choice when it reaches a verifier that did not have it:
an indexer that catches up or restarts can then report a different head than it did
before. This is why a verifier reads every continuation of each object of a chain
([Reading the evidence](#reading-the-evidence)). `proofs/memeplex` proves these
properties of the rule and checks them against the verifier.

A continuation that counts but is not its original's successor publishes nothing.
Neither does a continuation whose creation is attributed but that does not count,
nor one whose original is not part of a publication. Each is reported with the
reason, so that it is never shown as a copy of the publication.

**A chain.** A successor can have a successor of its own, so a publication is a
**chain** of objects `X0 → X1 → … → Xn`, each the successor of the one before.
`X0` names no object it continues; `Xn`, the **head**, has no successor. The
publication:

- is identified by `X0`'s DID, and found by the DID of any object in the chain;
- has as its history the attributed versions of `X0` before `X1`'s creation, then
  those of `X1` before `X2`'s creation, and so on, then the head's attributed
  versions;
- shows the head's last attributed version, and is withdrawn when that is a
  deletion;
- was created when `X0` was created, which is the time every list and count uses.

A version of an object that has a successor counts only if its position comes
before the successor's creation (`≺`). One at the same position or unordered with
it does not count, and neither do the attributed versions after it, so that two
objects never both count at one position. A continuation may name any attributed
version of its original, not only the latest; the versions of the original between
that version and the continuation's creation stay in the history. Its first version
may say anything its kind allows, and is the publication's next version.

A response to any object of the chain is a response to the publication, and keeps
the version it names. A new response names the head and its version. A block list or a reader's hidden list that names any object
of the chain covers the publication.

**Recovery.** An author can always take a publication back from a client: revoke
the client's grant, which ends the attribution of the head's later versions, then
continue the head's last attributed version under the author's own key or under a
grant to another client. If that client continued the publication first, the
author continues its continuation the same way.

A continuation asks nothing of the original's holder, so the holder cannot prevent
it, and it attributes nothing the author did not sign or grant: a continuation is
attributed only as one of the author's own publications is.

### Reading the evidence

Read every version of a DID from the Gatekeeper (`POST /api/v1/dids/versions`):
an object's, and those of every grant its versions name. For a publication that
can be a chain, also read the versions of each object that continues one of its
objects, and of the grants they name: a successor is chosen from every
continuation that counts, so one left out could be the earliest.
Each version is the document, data and registration as the Gatekeeper resolves
them at that point of the accepted history, with the version's identity
(`versionId`, the canonical CID of its operation) and where it was anchored. What
a version is belongs to the Gatekeeper to say: a verifier applies the rules above
to the versions and does not read operations or apply them itself. Keep all
comparisons on the same accepted history, and read the versions again when that
history changes.

The controller of a version is the one its document names. A verifier relying on
its trusted Gatekeeper does not repeat signature verification.

A position is the block that anchored the version on the object's registry,
which is its grant's registry, or the one it was created on when it names no
grant (`didDocumentMetadata.timestamp.upperBound`, when `timestamp.chain` is that
registry), with that block's height and time and the rest of the operation's
chain ordinal: the receipt's `index` (reported as `txidx`) and the operation's
place in its batch (`opidx`). A version without one is not anchored there yet.

## References remember what was read

An object DID names a work. A `versionId` names one revision in its accepted
history. [Responses](#a-small-vocabulary) carry the pair `target` and
`targetVersion`; inline embeds use `did:cid:…?versionId=…`, or `v:<versionId>`,
which names the same version by its version ID alone, since a version ID
determines its DID. A client resolves a `v:` embed when it shows it. `v:` is
for a text only: a response still names its `target` by DID beside its
`targetVersion`, and no field takes the short form. An embed is a reference in
a text and does not make the object that holds it a response. An embed may name
a version of an image asset, of a file asset or of a Memeplex object. An
embedded asset attributes nothing: its owner is not an author of the
publication, and the publication that embeds it is what is attributed. A
dataset is therefore an article that describes the data and embeds its files,
and a paper that uses the data states `uses` to the version of that article it
used. A response
continues to mean the revision it assessed when the target changes. Reviews and ratings prominently identify older revisions.

Sequence numbers and times are not substitutes for content identity. If replay
displaces the cited revision, resolution may return `notFound`; show "revision no
longer in the history", never a different revision. Anchoring gives a version
priority over later-position siblings, but previously withheld evidence of an
earlier anchor can still displace it. Chain reorganizations and authorization
replay also remain Archon's responsibility. Attribution is a view of accepted
evidence, not a promise that evidence can never change.

Content identity does not guarantee availability. A reviewer who needs the
assessed bytes to survive keeps and pins their content CID. The [reference's
content rules](memeplex-reference-1436.md#content-availability) cover this separately
from attribution.

## Passages

A response can name the passage of its target that it is about, with `passage`:
the byte offsets `start` and `end` of the passage in the target version's source
text, and `exact`, the text between them. The source text is the version's body
where it has one, and its `text` otherwise, as its author wrote it. A version's
text never changes, so a passage of it stays correct, and the quote keeps the
response readable without the target and lets a reader find the passage again
in a later version, where the quote occurs exactly once.

A passage is written by whoever wrote the response and may name text the target
does not have. It plays no part in attribution, and validation checks only its
shape. A reader uses it only where it holds: where the bytes it names are valid
UTF-8 equal to `exact`. Otherwise the response is one on the whole version, as
it is for a reader that ignores the field. A label on a passage marks that
passage and does not hide the publication. The reference's
[Passages](memeplex-reference-1436.md#passages) gives the rule.

## Relations

A post or a paper can state how it relates to one version of another object, in
`relations`: it is a translation of it (`translation-of`), corrects it (`corrects`),
retracts it (`retracts`), uses it (`uses`) or is part of it (`part-of`). Each
entry names the target as a response does, by DID and `versionId`, so a
translation says which wording it follows and a correction which revision it
corrects. A retraction leaves the retracted version readable and citable; only a
withdrawal removes an object. There is no relation that replaces another
publication: an author replaces their own publication by
[continuing](#continuing-a-publication) it.

A relation is data of the version that states it, so an edit can add or remove
one. It is the claim of whoever states it, as a paper's list of authors is, and
it attributes nothing to either object: whether each is published is decided by
its own history alone. Nothing asks the target's author to confirm it.

What a reader is shown depends on who made the claim. A relation that the
target's own author stated, in a publication of theirs, is shown on the target.
Anyone else's is listed under the target, as a reply is, through the reader's
feed and its moderation: the site's block lists, the authors the reader hides,
and the reader's labellers. A relation is filed under the target's publication,
so a relation to any object of a chain is a relation to the publication.

## Mentions

A post, a paper or a reply can mention users, so that each one is told:
`mentions` lists them by DID, at most 16. A user is named in the text by a link
to their DID whose words begin with `@`, such as `[@alice](did:cid:…)`, and the
field is what makes the name a mention; a reader that does not know the field
still shows the link. A client writes the field from those links, and may let
its users type an address, `@alice@example.org`, writing it as a link to the DID
the address's domain gives for it when the object is published, so that the
text names the DID the address had then and every reader sees the same link.

A mention is data of the version that states it, so an edit can add or remove
one. It is the claim of whoever writes it: it attributes nothing to the user
named and asks nothing of them. Anyone can name anyone, so a mention reaches
users who do not follow its author. An indexer lists a publication that
mentions a user in that user's activity, with the responses to their
publications, through the same block lists and hidden authors as the rest of
it; the author's own mention of themselves is not listed. Activity is listed
in the order things happened, and a mention happens when the version that makes
it is anchored: a mention made by an edit is listed at the edit, not at the
publication's creation, so that it is new to the user named. A mention an edit
removes is no longer listed, and one a later edit makes again happens again.

## Collections

A book whose chapters are separate publications, a periodical, an anthology, a
series and a reading list are each a set of publications that is one work. A
`collection` publishes such a set. Like a feed, its object holds a title and a
reference to a JSON document, and the document holds the contents: a tree of
entries, each naming a member by DID, or a heading with entries under it. The
verifier does not read the document, and the object's schema does not change
when the document grows.

An entry without a version means the member's latest attributed version, so a
book under continuous revision needs no new version of its contents for each
revision of a chapter. An entry with a version means that version, so an issue
of a periodical or an edition of a book stays as it was published, whatever the
member's holder publishes later. A periodical is a collection whose entries
are its issues, and each issue is a collection that states it is
[`part-of`](#relations) the periodical.

Anyone can list anyone's publication in a collection, and anyone can state
that their publication is part of anyone's collection. So a reader shows a
publication as published in a collection only where both sides say so: the
collection's contents list it, and its own version shown states that it is
part of the collection. Neither side alone counts. A paper's coauthors work the
same way: the publisher lists them, and each confirms. Being listed attributes
nothing in either direction: each member is published, or not, by its own
history.

A collection is in no timeline, thread or search result, as a feed is in none;
its members are ordinary publications and stay in every list they are in. An
indexer lists an author's collections, gives a collection's contents with each
member's publication, and gives each publication the collections it is
published in, with the members before and after it in reading order. The
reference's [Collections](memeplex-reference-1436.md#collections) defines the
document.

## A graph anyone can reconstruct

An indexer discovers objects from the histories a Gatekeeper holds, including
objects already deleted or edited out of their original shape. It then derives
publication state from those histories. A fresh rebuild and a continuously
running index must agree on the same evidence.

It reads the DIDs whose current data is a Memeplex object or a grant, and the DIDs
they name, and answers from those; it then reads every DID once in the background,
which finds withdrawn objects that nothing names. It follows `GET /api/v1/changes`, which lists the DIDs
whose accepted histories have changed in the order the node changed them: late
evidence, a displaced branch and a removed history are each a change like any
other. It does not follow `GET /api/v1/events`, which is ordered by event time,
not arrival, so that what is new can sort anywhere in it. The Gatekeeper counts
its changes from when it started, so after it restarts the indexer reads every
DID again. Recheck dependent publications when their histories, grant histories
or compared receipts change, and recheck a chain when the history of any object in
it, or of any object that continues one, changes. A continuation can arrive before
its original; it is part of no publication until the original arrives. Indexer
caches confer no authority.

A client reads publication state from an indexer it runs or chooses, as it reads
histories from a Gatekeeper it trusts; it does not attribute every object itself.
What makes that trust checkable is the rule above: anyone can build an index from
the same evidence and compare. A client uses the verifier directly for two things
only: to check an object is valid before publishing it, and to check the grant it
publishes under.

Gatekeeper's data queries are useful discovery shortcuts. They match current
data, so they cannot find every publication preserved behind an unauthorized edit
or deletion. Complete timelines and threads require historical discovery. Both
paths use the same publication rule; neither trusts an object's claimed `author`.

## What revocation means

Revocation and expiry end future authority and preserve the attributed past.
Neither needs an inventory of the client's work, and neither can disown what a
compromised client anchored while its grant was live.

When a grant ends, it **freezes existing objects** its client holds under it: no
later edit or deletion of them by that client is attributed. Extending or rescoping
a grant is a scope update, so its objects stay editable. A new grant permits new
publications; republishing does not withdraw an old rating or coauthor confirmation.
The client can still [hand](#handing-an-object-over) each object to the author, to
another client of the author's whose grant is in force, or to a new grant the author
makes to the same client, and the object is then editable again by its new holder.
If the client cannot or will not, the author [continues](#continuing-a-publication)
the publication from their own key or another client. An object the author holds under their own key has
no grant to end, and stays the author's to edit, withdraw or hand to a client.

To withdraw work first, have the client delete it and confirm that its anchor
precedes revocation under `≺`. Submission order alone is insufficient. If immediate
containment matters more, revoke at once and accept that pending withdrawals may
fail. A user cannot force a compromised client to delete work it controls.

The wallet distinguishes requested, submitted and effective revocation. Authority
ends at the chain position, not at the button press. Pending transactions, funding,
mediator availability and chain inclusion determine the delay; there is no fixed
upper bound. This is the same for every operation on a chain registry: anchoring
is the responsibility of the node the deletion is submitted to and its mediator, and
Memeplex adds no recovery mechanism of its own.

## Security considerations

- **Spoofed authorship:** an object's `author` is a claim until its history passes
  the [publication rule](#one-rule-for-publication).
- **Forged grants:** require the user's signature and control at creation, not a
  later transfer to the user; see [grant validity](#authority-is-an-interval).
- **Backdating:** compare receipts on one chain, not publisher-selected clocks;
  [revocation](#what-revocation-means) remains pending until anchored.
- **Over-broad or forgotten grants:** single-purpose clients request listed
  actions, and the [wallet](memeplex-reference-1436.md#wallet) shows each grant's
  scope and lists grants for revocation.
- **Transferred objects:** ownership cannot confer authorship; the
  [attributed prefix](#one-rule-for-publication) ends at a transfer, unless it is a
  [handover](#handing-an-object-over) to the author or to a client the author has
  granted. A handover attributes no new content, and changes only who can edit and
  withdraw the object from then on.
- **A holder that will not let go:** the author
  [continues](#continuing-a-publication) the publication. A continuation counts only
  when it is attributed as the author's own, on the original's registry, after the
  version it names, so no one but the author or a client they granted can continue a
  publication, and only one continuation of an object counts.
- **An author's own key:** an object published under it has no grant to revoke.
  Whoever holds the author's key can edit or withdraw it, as they can act as the
  author anywhere else, and can continue any of the author's publications.
- **Untrusted rendering:** enforce safe formats and resource budgets before
  rendering; see [text formatting](memeplex-reference-1436.md#text-formatting).
- **Spam:** batch anchoring alone is not a rate limit; services and indexers need
  their own [controls](memeplex-reference-1436.md#design-choices).
- **Unavailable content:** operation pinning does not preserve referenced bytes.
  The client that publishes an object [pins its content](memeplex-reference-1436.md#content-availability),
  so the bytes last as long as that client keeps them.

## Scope and decisions still open

V1 publishes public plaintext. It defines no private circles, public follow graph,
central ranking, mandatory moderation authority or payment rail. Memepool keeps
follows as private reader state unless a reader publishes a feed, and uses ordinary
tags for opt-in moderation.
Clients can differ in their views while agreeing about the underlying publications.

The [companion reference](memeplex-reference-1436.md) contains field-level rules,
examples, rendering requirements, the grant request flow, discovery queries,
Memepool choices and the implementation/benchmark plan. Its rendering budgets
limit automatic presentation; they do not decide authorship.

The schemas and signed fixtures are written (`share/schema/memeplex/v1`,
`tests/fixtures/memeplex-v1-vectors.json`). They are published, and their DIDs
pinned, once the verifier has exercised them: publication fixes `v: 1`.
