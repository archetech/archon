# Memepool: notifications (#1781)

Status: implemented.

Memepool has no notifications. A user only finds out that someone replied to
them, boosted or liked their post, or listed them as a coauthor by opening the
page where it happened. This plan covers what users get notified about, where
the data comes from, and the order to build it in.

## Current state

- The indexer (`services/memeplex-indexer`) answers questions about one object
  at a time: its thread, boosts and tags, and for a paper, the status of its
  coauthors. `GET /timeline` returns what a set of authors published. There is
  no endpoint for "everything other people did to this author's posts", and none
  for "papers that list this author as a coauthor".
- The index (`MemeplexIndex` in `packages/memeplex/src/index-core.ts`) keys
  every object by author and by target. Every view is derived from the stored
  versions, so the result doesn't depend on the order objects arrive in, and a
  rebuilt index matches a running one.
- Drawbridge proxies the indexer at `/memeplex`, read-only, under `/api/v1`. Its
  metrics labels come from an allowlist of routes, `MEMEPLEX_ROUTES` in
  `metrics-path.ts`.
- The pages (`apps/memepool`) keep per-user state in `localStorage`: follows and
  pending actions. They refetch when the user returns to the tab.
- The pages don't create or display ratings. A thumbs up or down is a tag.

## Constraints

- The Memepool service only publishes. It stores nothing about users, so
  read/unread state has to live in the browser.
- A query by author DID tells the indexer's node who is being asked about. The
  timeline already has this property.
- Email or push would need the service to store an address and a subscription.
  It doesn't.
- Notification text is written by strangers. It has to go through `Markdown.tsx`,
  like post text.
- A response targets a specific version of an object. A withdrawn response no
  longer counts.
- The indexer only lists attributed objects, which means anchored ones. Pending
  responses don't show up in any view.

## Decisions

### 1. New indexer endpoint: `GET /activity?author=<DID>`

It takes `limit`, `offset` and `kind`, like `/timeline`. It returns
publications, like the other views, newest first by the block time of each
object's creation:

- every published object by someone else whose target is one of the author's
  attributed objects. That covers replies (including reviews), boosts and quote
  posts (posts with a target), tags (likes, thumbs, coauthor confirmations) and
  ratings;
- every published paper by someone else that lists the author in `authors`.

The response has no "type" field. A client can tell what happened from the
publication itself: its kind, target, target version and tag.

Withdrawn objects are excluded. Edits don't create new entries; ordering is by
creation time.

Implementation: the existing author and target indexes cover everything except
coauthor listings. Add one index, from each listed coauthor to the papers that
list them, maintained in `derive()` the same way as the other two. The view
stays a pure function of the stored versions. The "a rebuilt index" test in
`tests/memeplex/index.test.ts` compares a fixed list of views between a rebuilt
index and one filled in a random order; `activity` has to be added to that list,
or the new index is not covered.

Also add a method to `IndexerClient` (`@didcid/memeplex/client`) and add the
route to Drawbridge's `MEMEPLEX_ROUTES`. The path has no DID in it, so it needs
no label normalization.

### 2. Notifications page

A new page at `notifications` under the pages' root, served by the Memepool
service the same way as `wallet`. It is for signed-in users; a visitor is
prompted to sign in.

- **Shown individually:** replies, reviews, quote posts, and being listed as a
  coauthor. Each entry shows who did it, their text if there is any, which of
  the user's publications it's about, and when. Clicking it opens the relevant
  thread, post or paper. A listed coauthor confirms on the paper's page.
- **Grouped:** likes, thumbs, other tags and plain boosts. One entry per
  publication per reaction, for example "Alice and 3 others liked …". Grouping
  is done client-side over the entries loaded so far, and a group is positioned
  at its newest member.
- **Coauthor confirmations** of the user's paper are shown individually even
  though they are tags, because the user asked for them.
- The pages don't request ratings, since they don't display them.

### 3. Unread count

The header shows an unread count next to a link to the notifications page.

Seen state is stored in `localStorage` under `memepool.seen.<user DID>`, as
`{ seen: [did, time][], cutoff?: string }`: the DIDs of entries the user has
been shown, each with the block time the entry is ordered by. Each time the
notifications page shows entries (the first page, or an older page), they are
added to the set. The count is the number of items on the first page, after
grouping, that contain at least one unseen entry. The count is capped at one
page. If the first page is full (50 entries) and all of them are unread, it
shows "50+". Otherwise it shows the exact number.

- **Why a set and not a "last seen" timestamp.** Entries are ordered by block
  time, and chains anchor at different speeds. A reply anchored on Bitcoin can
  show up with an earlier block time than a Solana reply the user has already
  seen. A timestamp would mark it as read.
- **Why the set is added to, not replaced.** If a new entry pushes a seen entry
  off the first page and is later withdrawn, the old entry comes back. If the
  set had been replaced, it would count as unread again.
- **Size limit.** The set keeps the 500 entries with the newest block times.
  When it evicts entries, it records the block time of the newest one evicted
  as `cutoff` (keeping an existing later cutoff), and anything at or before
  that time counts as seen. The cutoff only applies after an eviction. Before
  that, an entry is seen only if it is in the set, so a late-arriving entry with
  an early block time still counts as unread.

The count is fetched on page load, when the user returns to the tab, and every
two minutes while the tab is visible.

### 4. Notifications appear after anchoring

A response isn't listed until it is anchored. The indexer doesn't list
unanchored objects, and an unanchored response might never be published. On a
fast chain that takes about a minute. On Bitcoin it takes ten minutes or more.

### 5. Unread count on the timeline

The Timeline heading shows how many posts on its first page the user hasn't
seen, for example "Timeline (3 new)", and those posts are marked "New". It
uses the same seen-set mechanism as the notifications count, with its own set
under `memepool.seen-timeline.<user DID>`.

The count is worked out when the user's own timeline is loaded or refreshed,
from the first page that is fetched anyway; there is no background fetch. The
user's own posts don't count, and posts waiting to be anchored are not in the
indexer's page, so they don't either. If the first page is full (50) and every
post on it by someone else is unseen, it shows "50+ new". After the count is
worked out, every post on the page is added to the set; posts loaded with
"Older" are added too. A page fetched while another page is shown over the
timeline (a post, the notifications page) is counted and added when the user
comes back to the timeline. On the first visit in
a browser, when no set is stored yet, nothing is marked new and the set is
just filled. Author pages and the visitor's featured list have no count.

## Order of work

One pull request each:

1. The endpoint (decision 1): `MemeplexIndex`, the indexer route and its README,
   `IndexerClient`, and Drawbridge's route allowlist. No user-visible change.
   Done.
2. The notifications page and unread count (decisions 2 to 4): the pages, plus
   the new address in the service and in Drawbridge's `MEMEPOOL_ROUTES`.
   Done.
3. The timeline unread count (decision 5).
   Done.

Steps 2 and 3 are checked in a real browser, like other layout changes to the
pages.

## Out of scope

- **Email and push notifications.** They need the service to store an address
  and a subscription.
- **Syncing seen state across browsers.** It is per browser, like follows
  (#1728).
- **Embeds.** A quote post has the quoted post as its target, so it is covered.
  An embed is only a link in a post's text, and the indexer doesn't parse post
  text. Supporting embeds would mean parsing every post.
- **Muting and blocking.** That is the moderation milestone on the roadmap,
  which isn't built yet. Until then the page shows every attributed response.
  The only limit on spam is that each response costs its sender a chain fee.
- **Unread count in the tab title, and polling while the tab is hidden.**
- **Ratings.** The endpoint returns them to a client that asks. These pages
  don't.
