# Memepool: moderation

Status: implemented. Steps 1, 2 and 3 are done.

This is milestone 8 of `memeplex-reference-1436.md` ("block lists and labels").
Memepool has no moderation today. A user cannot hide an author who bothers
them, and a site operator cannot stop their own site from showing something.
This plan covers what each of them gets, where the data lives, and the order to
build it in.

## What the design already says

`memeplex-reference-1436.md` (Memepool: Moderation) sets the rules this plan
follows:

- There is no central moderator. Nothing can be removed from the protocol:
  objects are DIDs on a public registry, and any node can read them.
- Moderation is each viewer's choice of whose judgments to apply.
- A label is an ordinary `tag` object. It counts for a reader only if the reader
  trusts the DID that applied it.
- Block lists are published by whoever maintains them, and are opt-in.

## Current state

- A user's timeline only contains authors they follow, so it is already opt-in.
- Content from strangers reaches a user in four places: replies in a thread,
  notifications, boosts and quotes by people they follow, and the tags on a
  post.
- A site shows more than its users see. Anyone can open `p/<DID>` or `a/<DID>`
  for any publication or author, and the service writes a link preview for it.
  The landing page shows the operator's featured authors.
- The pages read everything from the indexer, through Drawbridge. The Memepool
  service only publishes. It also serves images, avatars and identity details
  for any DID (`/images/:did`, `/avatars/:did`, `/identities/:did`).
- The service pays to anchor what its users publish.
- Per-user state (follows, pending actions, seen notifications) is in
  `localStorage`. It does not sync between browsers (#1728).
- Keymaster has groups: an asset that lists member DIDs, which its owner edits
  from the CLI or a wallet.

## Who needs what

- **A user** needs to stop seeing an author.
- **A site operator** needs their site to stop showing an author or a
  publication, and to stop publishing for an author. This is the operator's
  legal and practical exposure: the content is served from their domain.
- **Both** may want to act on judgments made by someone they trust (labels),
  without making every judgment themselves.

## Decisions

### 1. Mute, for a user

A user can mute an author. It is private and takes effect at once.

This step was replaced by blocking through feeds (`memepool-feeds.md`, decision
4): the muted list became the user's "My blocks" feed, and the pages no longer
collapse a muted author's content. What follows describes Mute as it was built.

- The muted list is stored in `localStorage` under `memepool.muted.<user DID>`,
  as a list of author DIDs. Nothing is published and the service is not told.
- "Mute" and "Unmute" are on the author's page, and in the menu of an open post.
- A muted author's content is hidden in:
  - threads: their reply is replaced by one line, "Reply from an author you
    muted", with a "Show" button. Replies under it stay where they are;
  - notifications: their entries are left out, and are not counted as unread;
  - the timeline: a muted author's own posts are left out, including when the
    user follows them. A boost or quote of a muted author's post, made by
    someone the user follows, shows the quoted post collapsed in the same way.
- Tag and boost counts are not changed. They are totals from the indexer, and a
  muted author's like is not what the user is trying to avoid.
- Muting an author the user follows is allowed. It hides them without
  unfollowing.
- The user's own page lists who they have muted, with "Unmute".
- Like follows, the list does not sync between browsers. #1728 covers both.

Nothing changes in the indexer or the service.

### 2. Block lists, for a site

An operator can stop their site from showing or publishing for listed DIDs.

- **A block list is an Archon group.** Its members are author DIDs and object
  DIDs. The operator creates and edits it with the existing group commands, from
  the CLI or a wallet. No new object kind or schema is needed.
- **A site names the lists it applies** in `ARCHON_MEMEPLEX_BLOCKLISTS`, a
  comma-separated list of group DIDs. Because a list is a DID, a site can apply
  a list that someone else maintains, alongside its own.
- **The indexer leaves blocked content out of every view.** An object is blocked
  if its DID is listed or its author is listed. A blocked object is left out:
  - it is not in a timeline, activity list, boost list or coauthor view;
  - a blocked tag or rating is not counted. Tags and ratings are objects, so
    listing an author leaves out all of theirs, and listing one post leaves out
    only that post;
  - `/publications/:did` returns 404 for it;
  - in a thread, a blocked reply is left out along with every reply under it,
    and a blocked object has no thread.
- **The filter is applied when a view is built, not when an object is indexed.**
  The index still stores every version, so removing a DID from a list restores
  its content without a rebuild, and a rebuilt index still matches a running one
  for the same lists.
- **The indexer reads each list from the Gatekeeper,** and reads it again when
  the group's DID appears in the changes feed it already follows. A list that
  cannot be resolved blocks nothing, and the indexer logs it and tries again at
  each poll until the read succeeds.
- **The Memepool service reads the same setting.** It:
  - returns 403 when a listed author tries to publish, so the site does not pay
    to anchor their objects;
  - returns 404 from `/images/:did`, `/avatars/:did` and `/identities/:did` for a
    listed DID. An image is an asset of the service that stored it, not of the
    post's author, so an operator blocks an image by listing the image's DID.
    `/avatars/:did` serves the image an identity's document names, so it checks
    that image's DID as well as the identity's.
- A publication's link preview comes from the indexer, so a blocked publication
  gets none. An author page's preview does not: the service reads the author's
  name itself. For a listed author it writes the page head without the name, as
  it does for an author it cannot resolve.

What this does not do, by design:

- It does not remove anything from the node. The Gatekeeper still resolves a
  blocked DID, and IPFS still serves its content, to anyone who asks the node
  directly. Filtering what a node stores or serves is a node-level question and
  is not part of this plan.
- It does not affect other sites. Each site applies its own lists.
- It does not tell the blocked author. Their content stays published and is
  visible on any site that does not apply the list.

The reference says block lists "remain credentials issued by those
communities". A group does the same job with what Archon already has: it is a
signed, versioned list of DIDs with a known owner. When this step is built, the
reference is updated to say so.

### 3. Labels from trusted labellers

A label is a word tag ("spam", "nsfw", "misleading") applied by a DID the
reader trusts. Tags from everyone else stay what they are today: badges on the
open post.

- **Who is trusted.** A site lists default labellers in
  `ARCHON_MEMEPOOL_LABELLERS`, which the service writes into the head of every
  page (`memepool:labellers`), as it does the featured authors. A user can add
  or remove labellers for themselves; their list is stored in `localStorage`
  under `memepool.labellers.<user DID>`.
- **Where labels come from.** The indexer's list views (`/timeline`,
  `/threads/:did`, `/activity`) and `/publications/:did`, with or without a
  `versionId`, accept `labellers=<DIDs>`. The pages pass it on every one of
  these reads, so a post opened by its link is labelled like one in a list. For each publication
  they return, they add the word tags those DIDs applied to the version shown,
  as `labels: [{ tag, author }]`. Without the parameter, responses are
  unchanged.
- **What the pages do with a label.**
  - `spam` and `nsfw` collapse the publication to one line that names the label
    and who applied it, with a "Show" button.
  - Any other label is shown next to the publication, with who applied it. It
    does not hide anything.
- A labeller is an ordinary Memeplex author with a grant to a client that
  publishes tags. Nothing new is needed to become one.
- There is no "Report" button. A user can already tag a post `spam`; it counts
  for whoever trusts that user as a labeller.

Asking the indexer with `labellers=` tells the indexer's node whose labels the
user applies. The timeline already tells it who the user follows.

## Order of work

Three PRs, each usable without the next:

1. **Mute.** Pages only.
2. **Block lists.** Indexer, service, Drawbridge's metrics labels if a route is
   added (none is planned), `sample.env`, and the operator documentation.
3. **Labels.** Indexer, `IndexerClient`, service (the head tag), pages.

Steps 1 and 2 solve problems that exist today. Step 3 is only useful once there
is a labeller that some site or user trusts, so it can wait until one exists.

## Tests

- Mute: page tests for each place content is hidden, for "Show", for the unread
  count, and for the list surviving a reload.
- Block lists: index tests that a blocked author or object is absent from every
  view, that a blocked reply is left out of a thread with the replies under it, that removing a DID from the list restores its content,
  and that a rebuilt index matches a running one with lists applied. Service
  tests for the 403 and the 404s, including a listed image named as an avatar,
  and for the head of a listed author's page and its sub-pages.
  A sync test that a failed read of a list is retried. A sync test that a change to the group is
  picked up.
- Labels: index tests that only the named labellers' word tags are returned, on
  the right version, for list views and for a single publication, and that the
  response is unchanged without the parameter.
  Page tests for collapsing and for the user's own labeller list.

## Not in this plan

- Filtering what a node stores, resolves or serves.
- Rate limits and other spam controls on publishing. The service already limits
  uploads; anything more is a separate question.
- Syncing a user's muted and labeller lists between browsers (#1728).
- Ranking, or hiding content by reputation.
