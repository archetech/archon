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
`author`, and `grant` unless its author publishes it under their own key. Six
kinds describe what the author is doing:

| Kind | Meaning | Variations |
|---|---|---|
| `post` | Say or share something | A title makes an article; a target makes a boost or quote post. |
| `paper` | Publish scholarly work | Markdown body, authors and abstract; optional PDF and source downloads. |
| `reply` | Answer another object | A verdict makes a review. |
| `rating` | Assess another object | A score on the author's declared scale. |
| `tag` | Describe another object | A word makes a label; an emoji makes a reaction. |
| `feed` | Publish a way of reading | A title and a document of lists: who to show, who to hide, whose labels count. |

A **response** is an object that names one version of another object as its
`target` and `targetVersion`. It is a role, not a kind: a reply, a rating and a
tag are always responses, and a post is one when it has a target, which makes it
a boost or a quote post. Replies, ratings and tags require `target` and
`targetVersion`. Posts may carry both; papers and feeds carry neither. A plain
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

`X ≺ Y` means receipt `X` on the grant's registry comes before receipt `Y` on that
chain:

1. A receipt in a lower block comes first.
2. In the same block, the chain's own order of the two receipts decides, where the
   chain gives them one. Two receipts at different places are in the order of those
   places on a chain whose receipts record a place in the block (Bitcoin, Zcash,
   Ethereum), and on any chain when both are in one transaction. Two operations at
   the same place, in one transaction and one batch, are in the batch's order.
3. Any other two receipts in the same block are unordered: neither comes before the
   other. So are two receipts at the same position, and two where either lacks a
   field the comparison needs.

The [reference](memeplex-reference-1436.md#positions-on-each-chain) lists what a
receipt records on each permitted chain.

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
controller's signature, not the recipient's agreement.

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
holder can still sign: an author cannot take an object from a client.

### Reading the evidence

Read every version of a DID from the Gatekeeper (`POST /api/v1/dids/versions`):
an object's, and those of every grant its versions name.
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
registry), with that block's height and time and the receipt within the block:
its transaction (`txid`), its place (`txidx`), its batch (`batchid`) and the
operation's place in the batch (`opidx`). A version without one is not anchored
there yet.

## References remember what was read

An object DID names a work. A `versionId` names one revision in its accepted
history. [Responses](#a-small-vocabulary) carry the pair `target` and
`targetVersion`; inline embeds use `did:cid:…?versionId=…`, or `v:<versionId>`,
which names the same version by its version ID alone, since a version ID
determines its DID. A client resolves a `v:` embed when it shows it. `v:` is
for a text only: a response still names its `target` by DID beside its
`targetVersion`, and no field takes the short form. An embed is a reference in
a text and does not make the object that holds it a response. A response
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

## A graph anyone can reconstruct

An indexer discovers objects from the histories a Gatekeeper holds, including
objects already deleted or edited out of their original shape. It then derives
publication state from those histories. A fresh rebuild and a continuously
running index must agree on the same evidence.

It reads every DID once, then follows `GET /api/v1/changes`, which lists the DIDs
whose accepted histories have changed in the order the node changed them: late
evidence, a displaced branch and a removed history are each a change like any
other. It does not follow `GET /api/v1/events`, which is ordered by event time,
not arrival, so that what is new can sort anywhere in it. The Gatekeeper counts
its changes from when it started, so after it restarts the indexer reads every
DID again. Recheck dependent publications when their histories, grant histories
or compared receipts change. Indexer caches confer no authority.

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
makes to the same client, and the object is then editable again by its new holder. An object the author holds under their own key has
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
- **An author's own key:** an object published under it has no grant to revoke.
  Whoever holds the author's key can edit or withdraw it, as they can act as the
  author anywhere else.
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
