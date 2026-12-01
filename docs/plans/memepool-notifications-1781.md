# Memepool: notifications (#1781)

Status: proposed.

Nothing in Memepool reaches a reader. They learn that someone replied to them,
boosted or liked what they published, or listed them as a coauthor only by
opening the page it happened on. This plan says what a reader is told, where it
comes from and in what order to build it.

## What is there now

- The indexer (`services/memeplex-indexer`) answers for one object at a time:
  its thread, its boosts, its tags, and for a paper how its coauthors stand. It
  answers for authors with `GET /timeline`, which is what they published. It has
  no view of what others made of an author's publications taken together, and
  none of the papers that list an author.
- It files every object it holds by its author and by its target
  (`MemeplexIndex` in `packages/memeplex/src/index-core.ts`), and every view is
  derived from the versions it holds, so an index filled in any order, or built
  again from nothing, answers the same.
- Drawbridge offers the indexer at `/memeplex`, for reads under `/api/v1`, and
  names its routes in `MEMEPLEX_ROUTES` (`metrics-path.ts`).
- The pages (`apps/memepool`) keep what is the reader's own in the browser: the
  authors they follow, and what of theirs waits to be anchored. They read again
  when the reader returns to the tab.
- The pages show no ratings and make none; a thumb is a tag.

## Constraints

- Memepool publishes, and keeps no record of users. What a reader has and has
  not seen is the reader's, kept in their browser.
- A view asked with an author's DID tells the node that serves it who is asked
  after, as a timeline does.
- Sending anything outside the pages needs an address and a subscription kept
  somewhere, which the service does not keep.
- What is shown is strangers' text, and is rendered as a post's is, through
  `Markdown.tsx`.
- A response is of a version, and one that was withdrawn is no longer one.
- The indexer's views hold what is attributed, which is what is anchored. A
  response that still waits is in none of them.

## Decisions

### 1. The indexer says what was made of an author's publications

A new view, `GET /activity?author=<DID>`, with `limit`, `offset` and `kind` as
`/timeline` has them. It answers with publications, as the other views do,
newest first by the time of the block that anchored each one's creation:

- every published object, by someone other than the author, whose target is an
  object attributed to the author: replies, among them reviews; posts that name
  it, which are boosts and quote posts; tags, among them likes, thumbs and a
  coauthor's confirmation; ratings;
- every published paper by someone else that lists the author among its
  `authors`.

What it is that happened is read from the publication itself: its kind, its
target and the version of it, its tag. Nothing is added to say so.

An object that was withdrawn is left out. An edit makes no entry of its own: the
order is by creation.

It is built from what the index already files, by author and by target, with one
thing added: the coauthors each paper lists, filed as an object's author and
target are, when the object is derived. So it stays a function of the versions
held, and the test that a rebuilt index matches a running one covers it.

`IndexerClient` in `@didcid/memeplex/client` gets a method for it, and Drawbridge
names the route in `MEMEPLEX_ROUTES`. Its path carries no DID.

### 2. The pages list it

A list of the reader's own, at an address of its own, `notifications`, which the
service answers with the page as it does `wallet`. It is for a signed-in reader;
a visitor there is asked to sign in.

- **A reply, a review, a quote post and being listed as a coauthor are each an
  entry**: who, what they wrote where they wrote something, of which of the
  reader's publications, and when. An entry opens what it is about: the thread,
  the post, the paper, where a listed coauthor confirms.
- **Reactions are grouped.** The likes, thumbs, other tags and plain boosts of
  one of the reader's publications are one entry for each: "Alice and three
  others liked …". They are grouped among the entries the page has read, and the
  group stands where its newest stands.
- **A coauthor's confirmation of the reader's paper is an entry**, though it is
  a tag: it is an answer to something the reader asked for.
- The pages ask for no ratings, since they show none.

### 3. What is new is counted

The header says how many entries are new, beside a link to the list.

What the reader has seen is kept in the browser under their DID: the entries
they have been shown on the list's first page, added to each time they open it.
New is what is on the first page now and is not among them. So at most a page is
counted, and the count says "50+" where the whole page is new.

The record is added to and not replaced, or an entry already seen would count as
new again: pushed off the first page by a later one, it comes back when the
later one is withdrawn. It holds the 500 newest it was given. Only where it has
dropped some does age stand in for them: an entry no newer than the newest it
dropped counts as seen. Until then an entry counts as seen only if it is held,
so one that arrives late with an early time is still new.

A single time of last looking would be simpler and would miss entries. The order
is by the time of the block, chains anchor at different delays, and so an entry
anchored on a slow chain can arrive with an earlier time than one the reader has
already seen.

The count is read when the pages load, when the reader returns to the tab, and
every two minutes while the tab is in view.

### 4. An entry appears once it is anchored

Not before: a response that is not anchored may never be published, and the
indexer does not list it. On a fast chain that is about a minute after it was
made; on Bitcoin, ten or more.

### 5. New posts by the authors a reader follows are counted the same way

The timeline's heading says how many of its first page the reader has not been
shown, by the same record kept in the browser.

## Order of work

Each is one pull request.

1. The view (decision 1): `MemeplexIndex`, the indexer's route and its README,
   `IndexerClient`, Drawbridge's route name. Nothing a reader sees.
2. The list and the count (decisions 2 to 4): the pages, the address in the
   service and in Drawbridge's `MEMEPOOL_ROUTES`.
3. The count on the timeline (decision 5).

How the list and the count look is checked in a browser at steps 2 and 3, as the
pages' other layout is.

## Not in this plan

- **Email, push, or anything sent outside the pages.** It needs an address and a
  subscription kept by the service.
- **What a reader has seen, shared between their browsers.** It is kept in one,
  as their follows are (#1728).
- **A post that embeds the reader's.** A quote post names what it quotes as its
  target and is listed. An embed is an address in a post's text, which the
  indexer does not read; listing embeds means reading the text of every post.
- **Muting or blocking.** That is the roadmap's moderation, which is not built.
  Until it is, the list shows whatever is attributed. What limits that is that a
  response costs its sender a fee on the chain their grant is on.
- **A count in the tab's title, or reading while the tab is hidden.**
- **Ratings.** The view gives them to a client that asks; these pages do not.
