# Memepool: feeds

Status: plan; partly implemented.

Steps 1 to 4 are implemented. Steps 2 and 3 are implemented in the Memepool
service (`services/memepool/src/feeds.ts`) and in the pages. A private feed can
include the user's other private feeds; including a published feed waits for
step 5.

A feed is a named way of reading Memepool: who to show, who to hide, whose
labels to trust, and which labels hide a post. A user can keep several feeds
and switch between them. A feed is private until its owner publishes it, which
lets anyone read through it.

"Timeline" keeps its meaning: the list of posts a reader is shown. A feed
decides what is in the timeline, and also what is hidden in threads and
notifications.

## Current state

A user has one implicit feed, spread over four places:

| Part | Where it is today |
| --- | --- |
| Follows | `localStorage`, `memepool.follows`, one list for the whole browser |
| Muted authors | `localStorage`, `memepool.muted.<user DID>` |
| Trusted labellers | the site's `memepool:labellers`, adjusted per user in `memepool.labellers.<user DID>` |
| Labels that hide a post | hard-coded: `spam` and `nsfw` |

A user's other state is in the browser too: which notifications and which
timeline posts they have seen, and their pending actions.

None of it is published or stored on the node, so none of it can be shared, and
none of it follows the user to another device (#1728). It is not secret from the
site, though: the pages send the follows and the labellers to the indexer with
every timeline request.

The pages read timelines, threads and notifications from the indexer, through
Drawbridge. The Memepool service talks to the indexer directly, on the internal
network, for link previews.

A site has its own fixed choices: featured authors on the landing page
(`ARCHON_MEMEPOOL_FEATURED`), default labellers (`ARCHON_MEMEPOOL_LABELLERS`),
and block lists (`ARCHON_MEMEPLEX_BLOCKLISTS`).

## What the design already provides

- **Follows are private, and may be kept in a vault.** The reference says
  follows are never published, and are kept "on the device, or in a vault the
  user owns so that several clients share them" (`memeplex-reference-1436.md`,
  Follows).
- **Version 1 of Memeplex is not fixed yet.** The reference says a version's
  rules never change, and its roadmap says when that starts: "publication fixes
  the schemas of `v: 1`". The version 1 schemas are not published, and they
  have been changed in place four times, most recently to add a post's
  `firstPublished` and `original`. A kind can still be added to version 1.
- **A grant with no `actions` permits every core kind.** That is the grant
  Memepool asks for. A grant that lists `actions` permits only the kinds those
  actions name.
- **The Memepool service holds a key and the user's session.** It creates and
  controls every object published through the site, under the user's grant. It
  can own a vault in the same way, and it knows who is signed in.
- **Large content is stored by reference.** An operation is at most 64 KB, so
  an object refers to anything larger by `content: { cid, type, bytes }`, as an
  article does for its body. The client that publishes the object stores and
  pins the content. A vault's items are stored the same way.

## Constraints

- A site's block lists are what the site refuses to serve. A feed is what a
  reader chooses to see. A feed must not be able to show what the site blocks.
- A feed written by someone else is untrusted: its lists are data to check,
  and its title is untrusted text.
- The indexer has no key and does not know who is asking.
- An object published through one Memepool site can be edited only through
  that site, under the grant it was published with. Another site can read it.

## Decisions

### 1. What a feed contains

| Field | Meaning |
| --- | --- |
| `title` | the feed's name, with the rules of a post's title |
| `follows` | the authors whose publications make up the timeline |
| `hides` | authors whose content is hidden in this feed |
| `labellers` | the DIDs whose labels count in this feed |
| `hideLabels` | the labels that collapse a post; default `spam`, `nsfw` |
| `includes` | in a private feed only: other feeds, by DID, whose lists are added to this one's |

The lists have no limits of their own. A feed's lists are stored as content,
not inside an operation, so the only bounds are the ones the node already
applies to any stored content.

**A private feed can include other feeds:** the user's own private feeds, and
published feeds. Its effective lists are its own plus those of every feed it
includes, and of the feeds those include:

- each of the four lists is the union;
- an author who ends up both followed and hidden is hidden;
- a feed can only add. It cannot follow someone an included feed hides, or
  remove a labeller an included feed trusts.

Including a feed is how feeds are combined. It is used for three things that
would otherwise each need a mechanism of their own:

- **Blocking someone everywhere.** A user has a private feed, "My blocks", that
  their other feeds include. There is no separate mute list.
- **Subscribing to a published feed.** The user makes a feed of their own that
  includes it. They get its changes, and can add their own follows and blocks
  on top.
- **A site's defaults.** A new user's first feed includes the site's default
  feed (decision 9).

**A published feed is flat.** It has the four lists and no `includes`.
Publishing a feed writes out its effective lists as they are at that moment,
including what came from the feeds it includes. So a published feed is one
document to read, and reading through one never expands anything. A published
feed that was built from someone else's does not pick up their later changes;
its author publishes it again to take them in.

A feed does not point at a group.

**Room to change a feed later.** More may be added to a feed, such as a way to
use ratings. Four rules now keep that cheap:

- **A feed's contents are one document with a version number.** The four lists,
  and `includes` in a private feed, are stored together as a JSON document that
  starts with `"feed": 1`. This is the same for a private feed, in its vault,
  and a published one.
- **A reader ignores what it does not know.** A site reading a feed uses the
  fields it understands and skips the rest, so an older site can still read
  through a newer feed.
- **Anything new goes in that document, not in the published object.** A
  published feed's object holds only a title and a reference to the document
  (decision 7), so its schema never has to change. This matters because the
  schemas of version 1 are fixed once they are published: after that, a change
  to the object would need a new version of the protocol, and a change to the
  document needs nothing.
- **A new field says how it combines.** Everything in a feed today is a list,
  and including a feed merges lists. A field that is not a list, such as a
  rating threshold, cannot be merged that way, so it has to come with its own
  rule for what happens when feeds are included.

### 2. The indexer takes lists and knows nothing about feeds

The indexer's interface is the four lists. Its list endpoints and
`/publications/:did` accept `authors`, `hides`, `labellers` and `hideLabels`
with a request, and apply them. `authors` is the indexer's existing name for
the list a feed calls `follows`.

- `/timeline` returns the publications of `authors`;
- every endpoint leaves out the publications of `hides`, and in a thread
  leaves out a hidden author's reply with the replies under it, as a block list
  does. That includes a publication's boosts and tags: a hidden author's boost
  is not listed and their tag is not counted;
- each publication carries the labels applied by `labellers`, each marked when
  it is in `hideLabels`. The pages collapse a publication that has a marked
  label and no longer hard-code `spam` and `nsfw`. The indexer does not know
  who is reading, so the two exceptions stay in the pages, as today: a user's
  own publication is not collapsed, and a label the user applied themself does
  not collapse anything.

The indexer does not know whether the lists came from a private feed or a
published one, or that feeds exist. It needs no key, reads no vault, and does
not fetch a feed's content.

`authors` and `labellers` exist today as query parameters, limited to 1,000
entries each by the length of a URL. The same reads are also offered as POST
requests that take the lists in the body, which has no such limit. Drawbridge's
proxy to the indexer stays read-only and is not changed: the POST comes from
the Memepool service on the internal network.

The site's block lists are applied first. The lists can only narrow what the
site serves.

### 3. The Memepool service turns a feed into lists

The page names a feed by its DID, and the Memepool service does the rest. The
service offers the indexer's reads with a `feed=<DID>` parameter: the
timeline, a thread, activity, one publication, and a publication's boosts and
tags. Boosts and tags are included so that a hidden author does not show up in
a boost list or a reaction badge.

1. It resolves the feed to its effective lists: a private feed from its
   vault, a published feed from the attributed version of the feed object and
   that version's content on the node, and then each feed it includes, in the
   same way.
2. It asks the indexer, on the internal connection it already has, with those
   lists attached.
3. It returns the indexer's answer.

- The page has one way to read through a feed, private or published.
- The service knows who is signed in, so it resolves a private feed only for
  its owner. A published feed needs no sign-in, so a visitor can read through
  one.
- The lists never go to the browser and back.
- The service keeps a feed's lists in memory. It changes a user's private
  feeds itself, so it knows when one changes. For a published feed, which
  someone else may edit through another site, it asks the indexer each time
  the feed is used for the feed's attributed state, and reads the lists again
  when the attributed version is new. It uses the indexer and not the latest
  version on the node, because the latest version may be a pending edit or one
  that is never attributed. A feed the indexer reports as withdrawn is treated
  as unavailable.
- Only a private feed has includes to resolve, and only its owner can read
  through it. Two of a user's own feeds can include each other; the service
  follows each feed once and goes no further.
- An included feed that cannot be read, is withdrawn, is blocked by the site,
  or is someone else's private feed is left out, and the answer names it so
  that the page can say so.

Reads that use no feed go from the page to the indexer through Drawbridge, as
they do today.

### 4. Blocking is one thing, with two scopes

A user blocks an author either in the current feed or everywhere:

- **In this feed** adds the author to the feed's `hides`.
- **Everywhere** adds the author to the `hides` of the user's "My blocks" feed,
  which their other feeds include.

Both behave the same way: the indexer leaves the author's publications out, as
it does for any hidden author.

A blocked author's own page shows none of their publications either. It says
which of the user's feeds block them, with a button to unblock in each.

This replaces the Mute added in #1920, which kept a separate list in the
browser and collapsed a muted author's content behind a Show button in the
pages. The existing mute list becomes the user's "My blocks" feed, the buttons
are renamed, and the pages' own collapsing of muted authors is removed.

### 5. Private feeds live in vaults

Each private feed is an Archon vault of its own, shared between the user and
the Memepool service and nobody else: the service creates and owns it, and the
user is its only member. The vault's DID is the feed's DID.

- A user also has one more vault, their **settings**. It holds everything the
  site keeps for that user that is not a feed:
  - the DIDs of their feeds, and which one is current;
  - which notifications they have seen (`memepool.seen.<user DID>` today);
  - which timeline posts they have seen (`memepool.seen-timeline.<user DID>`
    today);
  - any later per-user setting, which then needs no new place to be kept.
- A write to a vault is work for the node, so settings that change on every
  page view, such as what has been seen, are written in batches and not once
  per page view.
- A user can be signed in from two browsers at once. The service makes one
  user's writes one at a time, and adds to what has been seen instead of
  replacing it, so that neither browser undoes the other.
- A user's pending actions (a post or reaction that has not been anchored yet)
  stay in the browser. They are short-lived and clear themselves when the
  indexer catches up.
- Vaults are created on `hyperswarm`, as embedded images are, whatever registry
  the service's own identity is on. They are not Memeplex objects and are not
  anchored on a mainnet, so a change is fast and costs nothing.
- The service reads and writes these vaults for a signed-in user. Their
  contents are encrypted to the service and to the user, so nobody else can
  read them.
- The page names a feed by its DID with every read. The only time the service
  has to look anything up is when a user signs in from a browser that does not
  know their feeds yet. For that it keeps a name for each user's settings vault
  in its own wallet, which already holds the key that owns the vault. Nothing
  in a user's feeds or settings can be read by anyone else. The vaults are
  assets on the node like any other, so that they exist and when they change
  can be seen. Whose they are can be worked out too: a vault records each
  member as a hash of its public salt and the member's DID, so someone who
  already knows a user's DID can test whether a vault is theirs. What is
  private is the contents, not the fact that a user keeps feeds at a site.
- Because the vaults are on the node, the user's feeds are the same in every
  browser they sign in from on that site. This fixes #1728 on one site, for
  follows, blocked authors and labellers, and makes the unread counts the same
  in every browser. A different Memepool site has its own service and its own
  vaults, so private feeds do not carry over to it; a published feed does.
- On first use, the follows and labeller choices in the browser's
  `localStorage` become the user's first feed, "Home", and their seen state
  moves into their settings. `localStorage` is not used for them after that.
  The mute list moves later, when blocking is built (decision 4): it becomes
  "My blocks", which the user's feeds then include.

The service can read every user's private feeds. That is the trust a user
already gives it to publish in their name, and its indexer already sees their
follows.

### 6. A sixth kind in Memeplex: `feed`

A published feed is a Memeplex object of a new core kind, `feed`, added to
version 1 beside `post`, `paper`, `reply`, `rating` and `tag`.

- It is added the way the last change to version 1 was: the reference's schema
  text first, then the schema file in `share/schema/memeplex/v1` and its mirror
  in `archetech/schemas`, then the generated validators and the signed vectors.
- The verifier validates a feed against its schema and attributes it by the
  same rules as every other kind.
- A new grant action, `memeplex:feed`, permits it. A grant with no `actions`
  already permits every core kind, so the users of a full client such as
  Memepool have nothing to change in their wallet.
- The indexer indexes feeds and lists an author's. A feed is not part of any
  timeline or thread.
- A node on an older build rejects a `feed` object as an unknown kind until it
  is updated.
- This has to be done before the version 1 schemas are published. After that,
  adding a kind needs version 2.

Not chosen: an extension kind, named by its own schema's DID. It keeps feeds
out of the core protocol, but a grant never implies an extension kind, so every
user would have to update their grant before publishing a feed, and the
verifier would need a rule for kinds whose schema it does not have. Also not
chosen: an ordinary asset owned by the service, which shows nothing about whose
feed it is.

### 7. Published feeds

To let anyone read through a feed, the user publishes it, as a `feed` object
under their grant:

```jsonc
{ "memeplex": { "v": 1, "kind": "feed",
                "author": "did:cid:…alice", "grant": "did:cid:…alice-grant",
                "title": "Bitcoin researchers",
                "content": { "cid": "bafy…", "type": "application/json", "bytes": 5120 } } }
```

- The lists (`follows`, `hides`, `labellers`, `hideLabels`) are a JSON document
  that the object refers to by `content`, the way an article refers to its
  body. The service stores and pins it, as it does an article's body.
- The object holds nothing else about the feed. The feed's schema covers the
  object only, and the service checks the document when it resolves the feed.
- It is attributed to its author by the same rules as every other object, so
  "whose feed is this" has a verifiable answer. The indexer indexes it like any
  other object, which is what lets an author's feeds be listed.
- A user whose grant lists `actions` without `memeplex:feed` cannot publish a
  feed until they update it. The pages do not offer publishing to them, as for
  any action a grant does not allow.
- Editing a published feed is an edit of the object: anchored on the grant's
  registry, and pending until then. It can be edited only through the site that
  published it. On another site it can be read, subscribed to and copied.

Publishing a feed makes its follow and hide lists public. The pages list both
before the user confirms.

### 8. Using feeds in the pages

- The header has a feed switcher listing the user's feeds. All of them are the
  user's own; some include other people's published feeds.
- Follow, Block, the labeller buttons and the choice of hiding labels act on
  the current feed. A feed can be created, renamed, copied and deleted. The
  last feed cannot be deleted.
- A feed has a page of its own that lists everything in it: who it follows, who
  it blocks, its labellers, its hiding labels and the feeds it includes. Each
  entry of the user's own feed can be removed there. An entry that comes from
  an included feed is shown with the feed it comes from, and is removed by
  removing that feed.
- A published feed has an address, `f/<DID>`. Opening it shows the timeline
  through that feed. A visitor can do this without signing in.
- From a published feed, a signed-in user can **subscribe**, which makes a feed
  of their own that includes it and their "My blocks", or **copy** it, which
  makes a feed of their own with the same lists and no link to the original.
- A feed shows which of its included feeds could not be applied.
- Publishing a feed publishes all of its effective lists, including what its
  included feeds contribute, such as the user's "My blocks". The pages show
  those lists before the user confirms.
- An author's published feeds are listed on their page, at `a/<DID>/feeds`.
- The service answers `f/<DID>` with the page and a link preview: the feed's
  title and its author.

### 9. A site's default feed

A site can name one published feed in `ARCHON_MEMEPOOL_FEED`. The landing page
shows a visitor the timeline through it, and a new user's "Home" feed includes
it, so they start with its follows, labellers and hiding labels and can remove
it.

`ARCHON_MEMEPOOL_FEATURED` and `ARCHON_MEMEPOOL_LABELLERS` keep working. When
`ARCHON_MEMEPOOL_FEED` is set, it is used in their place.

## Order of work

1. **The indexer's lists.** `hides` and `hideLabels` on its reads, the lists in
   a request body as well as the query, and the mark on a hiding label. The
   pages use the mark in place of the hard-coded `spam` and `nsfw`. Nothing else
   changes for a user.
2. **Private feeds.** Service: the vaults, listing and changing a user's feeds,
   and reading through one. Pages: the "Home" migration, the switcher, the page
   of a feed's lists, per-feed hiding labels, reading through the service, and
   the user's settings vault with their seen state in it. Mute is not touched
   in this step and works as it does today. This fixes #1728 for one site,
   except for the mute list.
3. **Including feeds, and blocking.** The service resolves a feed with the
   feeds it includes. The mute list becomes "My blocks"; blocking in a feed or
   everywhere replaces the Mute from #1920; a feed's page lists the feeds it
   includes.
4. **The `feed` kind in Memeplex** (decision 6): the reference, the schema, the
   verifier, the indexer, and the grant action.
5. **Published feeds.** Publishing and editing through the
   service; the service resolving a published feed; `f/<DID>`, subscribe, copy
   and `a/<DID>/feeds` in the pages; Drawbridge's route labels.
6. **A site's default feed.**

Steps 1 to 3 need nothing published and no change to Memeplex.

## Tests

- The indexer: each list applied on each endpoint; the lists in a POST body
  giving the same result as in the query; a list of several thousand follows; a hidden
  author's reply and its replies left out of a thread; a hidden author's boost
  and tag left out of a publication's boosts and tags; the mark on a hiding
  label, and the pages not collapsing the user's own publication or for the
  user's own label; the
  site's block lists applying first; responses unchanged when no list is given.
- Private feeds: creating a user's vault on first use, and listing their feeds
  from a browser that has none stored; the migration from `localStorage`;
  switching (timeline, hidden authors, labellers, collapsing labels); create,
  rename, copy and delete; the page of a feed's lists, and removing an entry
  there; a second browser seeing the same feeds and the same unread counts;
  seen state written in batches; two browsers recording what was seen at the
  same time, with neither losing the other's; the service refusing to resolve
  one user's private feed for another.
- Including feeds: the union of each list; an author both followed and hidden
  being hidden; "My blocks" applying in every feed that includes it; a blocked
  author's page saying which feeds block them, and unblocking there; two feeds
  that include each other; an included feed that is unavailable being left out
  and named; someone else's private feed not being resolved.
- The `feed` kind: signed vectors for a valid feed and for each way one can be
  invalid; attribution under a grant with no `actions`, and under one that
  lists `memeplex:feed`; no attribution under a grant that lists other actions
  only; a feed left out of timelines and threads; an author's feeds listed; a
  rebuilt index matching a running one.
- Published feeds: reading through a published feed giving the same result as
  the same lists in a private feed; a visitor reading through one; a pending
  edit not being used until it is attributed; an edit that is never attributed
  being ignored; subscribe following an attributed edit made through another
  site, and copy not following it; publishing a feed that includes others
  writing out its effective lists, and not changing when an included feed
  changes later; a withdrawn feed; a feed whose content cannot be read or is
  not a valid feed; a feed document with a field the reader does not know, read
  with that field ignored; `f/<DID>` and its page head.

## Not in this plan

- Using ratings in a feed. The format leaves room for it (decision 1).
- Subtracting from an included feed: following someone it hides, or dropping a
  labeller it trusts.
- A published feed that stays in step with another published feed.
- Publishing only selected parts of a feed. For now a feed is published whole.
- A feed that points at a group.
- Discovering feeds: search, popularity, or recommendations.
- Ranking. A feed chooses what is shown, not its order.
- Editing a published feed from a site other than the one that published it.
- Sharing a private feed with chosen people. A feed is shared by publishing
  it.
