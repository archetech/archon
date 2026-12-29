# Memepool pages

The pages of Memepool, the first Memeplex client. A reader signs in with an Archon
wallet, grants the [Memepool service](../../docs/services/memepool/README.md) once,
and then reads the authors they follow and publishes posts and replies.

The pages hold no key. Everything they publish goes to the Memepool service, which
publishes for the user under their grant. Everything they read comes from the
[Memeplex indexer](../../docs/services/memeplex-indexer/README.md).

## What a reader sees

1. **Sign in.** The page shows a challenge as a QR code and a link. The wallet
   answers it, the page says which identity answered, and the reader confirms it is
   theirs. Anyone can answer a challenge, which is why the page asks. A wallet that
   cannot send its answer back gives the reader a response to paste.
2. **Grant.** With no grant, the page shows the grant link for the wallet to approve.
   With a grant made and not yet anchored on its chain, it says so.
3. **Timeline.** The reader's own posts and those of the authors they follow. Each post
   has a button that copies its DID, which is its address: what a wallet or another
   node resolves it by.
4. **Post and reply.** What the reader publishes is shown as waiting until its chain
   anchors it and the indexer has it: it is not a publication before then.
   **An article** is a post with a title, a subtitle if the writer gives one, and a
   body. A writer is asked for no summary: that is a paper's, its abstract. The body is sent to
   the service, which stores it; a list shows the title and subtitle, the summary
   if there is one and otherwise an excerpt from the top of the body, and the first
   image the body embeds, all as the indexer gives them, and the body is read when
   the article is opened, from the node, by the CID its entry gives. A writer who brings an article or a paper here from somewhere else may
   say when it was first published and where the original is. Both are shown as the
   author's claim, under the title, apart from the time the version was anchored.

A boost is shown as what it passes on: the post it is of, as that post is shown
anywhere, under a line saying who boosted it and when. A boost is of one version of
a post, and that version is what is shown, read from the indexer by the version the
boost names: an edit to the post changes nothing in the boost. A post its author has
since withdrawn is still shown, and said to have been withdrawn. Where the version
boosted is no longer in the post's history, which a replay can bring about, no other
version is shown in its place. Opening a boost opens the post as it is, and the
reader who made a boost can undo it, which withdraws the boost and leaves the post.

What a reader publishes is not a publication until its chain anchors it, which can
be minutes or an hour. Until the indexer shows it, the pages show it themselves, as
the reader's post with a mark saying it waits and the chain it waits on. It is kept
in the browser, for each reader, so it is still there when the page is read anew.
The pages ask the Memepool service where each such object stands: one that is
published is put away for the indexer to show, and one that will never be, made
under a grant that ended before it was anchored, says so and is the reader's to
dismiss.

A reader's timeline is what the reader and those they follow publish, on three
tabs, each read from the indexer on its own: **Posts** (posts without a title,
including boosts and quote posts), **Articles** (posts with a title) and **Papers**.
Posts is at the pages' own address, and the other two at `articles` and `papers`.
The heading counts what is new on the tab shown, and the label of each other tab
counts what is new there, so an article or paper by someone the reader follows is
noticed without opening its tab. A visitor's landing page and a published feed's
page (`f/<DID>`, `f/<DID>/articles`, `f/<DID>/papers`) have the same tabs. The
timeline holds no replies: a reply is part of a conversation, and is read in the
thread of what it answers.

An author, wherever one is shown, is the way to that author's own posts: a list of
what the author published and nothing else, read from the indexer a page at a time,
with the way to follow or unfollow the author and a step back to the reader's
timeline. The author's view has two lists, **Posts** and **Replies**. A reply there
is shown with what it answers above it, as that was at the version answered, since
it is read apart from its thread. A reader's own replies are found the same way, by
going to themselves.

An author is shown by the name the identity gives itself and by its address, where
it has them, with the DID always beside them: a name is a claim anyone can make, and
the service passes on an address only when the address's domain confirms it.

An author's avatar is shown beside each post, beside the reader's own DID and
beside each author followed. It is asked of the Memepool service, which serves the
image an identity names as its avatar; where there is none, the place holds a figure
of a colour worked out from the DID, so that two authors without avatars are still
told apart.

Wherever the reader writes text (a post, a reply, an article's body, an edit) there
are two views, **Write** and **Preview**. The preview is made by what shows a
published entry, so it is what readers will see, an article with its title and
summary above its body.

Text is shown as the protocol says a client shows it: a post, a reply and an
article's body are GitHub Flavored Markdown. It is written by strangers, so HTML in
it is shown as text and never made into elements, a link is followed only to an
`https:` address, and no image is loaded from elsewhere: one at an `https:` address
is a link the reader may follow, since fetching it would tell its host who is
reading.

Math is written between dollars, as in Pandoc, Jupyter and GitHub: single dollars
for math in a line, double dollars for math set apart, and a fenced block marked
`math` for longer equations. It is LaTeX, rendered by KaTeX, whose styles and fonts
the pages carry themselves.

- **A dollar is math only where the protocol says so.** An opening dollar has
  something other than a space straight after it, and a closing one has something
  other than a space straight before it and no digit after it, so a sentence that
  names two prices stays text.
- **It is a stranger's LaTeX.** The commands that make a link, load an image or set a
  class or an attribute are turned off, a macro may expand only so far, and math
  longer than 4,000 characters is not rendered.
- **Math that cannot be rendered is shown as it was written.**

What is between two dollars that are not math is the Markdown it otherwise is, with
its own emphasis and links, and math that comes after a dollar that is not math is
still math.

An embed is an image whose address is a DID and a version of it,
`![words](did:cid:…?versionId=…)`, or a version ID alone after `v:`,
`![words](v:<versionId>)`. For the short form the pages ask the node which DID the
version belongs to (`GET /api/v1/versions/:versionId`) and keep the answer while the
page is open; a version the node does not have, or a node that cannot be asked, is
shown as an embed that cannot be shown, and is asked again when what holds it is read
again. What an embed shows depends on what the DID is:

- **An object** is shown as a card: who wrote it, when, and what it said at that
  version, whatever it says since, with the way to open it as it is. This is how one
  post quotes another. A card's own embeds are shown by their words, so that no card
  is inside another.
- **An image asset** is shown as the image, which the Memepool service serves.
- **Anything else**, a DID with no version, `v:` followed by anything but a version
  ID, and an embed in a heading, a table, the words of a link or inside emphasis, is
  shown by its words. So is every embed past the twentieth in one text.

Wherever a reader who has granted the service writes text there is **Add image**:
the service stores the image chosen, makes an asset of it, and the pages put its
embed, `![<file name>](v:<versionId>)`, where the reader was writing, named by the
file for the reader to change to what the image shows.

A version that is no longer in an object's history is said to be, and no other is
shown in its place. Each post has **Copy embed**, which gives the Markdown that
embeds the version shown, `![<words>](v:<versionId>)`; pasted into a post, the
preview shows the card.

Follows, labellers and the labels that hide a post are kept in the user's feeds,
which the Memepool service keeps for them in vaults on the node, private until
the user publishes one. A user can have several feeds and switch between them in the header;
each has a page at `feeds/<DID>` that lists what is in it. Which notifications and
timeline posts the user has seen is kept there too, so all of this is the same in
every browser the user signs in from. The indexer does see which authors a
timeline is asked for.

A user blocks an author in the current feed, which adds them to its hidden
authors. A blocked author's publications are left out of everything read through
the feed, and the author's page says which feeds block them, with a way to
unblock in each. A feed can include the user's other feeds and published feeds,
whose lists are added to its own. The feed's page lists each included feed, and
marks one that the service could not apply.

A user whose grant allows `memeplex:feed` can publish a feed from its page. A
confirmation first lists who the feed follows and blocks, including what the
feeds it includes add, since publishing makes these lists public. A published
feed's page shows its public address, whether the last publish is waiting to be
anchored, and whether the feed has changed since, with **Publish again** and
**Withdraw**. A change to the feed is not published until the user publishes it
again.

A published feed has an address, `f/<DID>`, which shows its title, its author and
the timeline through it, to anyone. A publication opened from that timeline is
read through the same feed. A signed-in user can **Subscribe**, which makes a feed
of their own that includes the published one and follows its changes, or
**Copy**, which makes one with the same lists that does not. Each author's page
lists their published feeds on its Feeds tab, at `a/<DID>/feeds`.

A site can name one published feed as its default. A visitor then reads
through it: the landing page shows the timeline through it, and everything a
visitor opens is read through it. A new user's first feed, "Home", and a feed
made with **New feed** include it, so the user starts with its follows,
labellers and hiding labels and can remove it from the feed's page. Where the
site's feed cannot be read, a visitor reads without it and the landing page
shows no publications.

## Settings

A signed-in user's settings are at `settings`, linked from the header. The page has
these sections:

- **You**: the user's identity as the site shows it, their DID with a copy button,
  and **Sign out**. The name, picture and address are changed in the wallet.
- **Your grant**: what each grant in force allows, its registry and its expiry.
  Nothing about a grant in force is shown outside this section. A user with no
  usable grant is asked for one on every page.
- **Your feeds**: each feed, linked to its page, with the current one marked and
  a link to the public address of a published one, and **New feed**.
- **Reading**: the theme (System, Light or Dark) and whether an opened post starts
  with only the responses to the version shown. An earlier version opened from
  the version list always starts with only its own responses.
- **Notifications**: which kinds of activity count toward the unread count in the
  header. A kind that is switched off is still listed on the Notifications page.
- **Kept in this browser**: what the pages keep in `localStorage` while it waits to
  be anchored (posts, replies, responses, boosts and withdrawals), with **Stop
  showing** for each and for all. This only stops the pages showing it; nothing is
  withdrawn.
- **Remove what this site keeps about you**: removes the user's feeds, settings
  and seen state at the service, after a confirmation that lists them. What the
  user published and their grant are not touched. It is not offered while any
  feed is published; the page lists those feeds instead. Afterwards the user is
  signed out and the keys this browser kept for them are removed.

Preferences are kept by the Memepool service in the user's settings, so they
follow the user between browsers. The pages send only the key that changed. A
copy of the theme is kept in `localStorage` under `memepool.theme`, and a script
in `index.html` applies it before the page is first painted.

## The admin page

A site's admins, named in `ARCHON_MEMEPOOL_ADMINS`, see an Admin link in the
header. It opens the admin page, at `admin`, with five sections:

- **Status**: whether the indexer has read every DID once, the service's DID,
  the registries it can publish on, its version, and the requests it answered
  with a server error since it started.
- **Blocked on this site**: with Refresh, the members of the site's own block list, each
  author as an identity and each object as a link to it, with Unblock, and a
  field to block a DID. Where none of the configured lists belongs to the
  service, the page offers to create one, and says it is not applied until its
  DID is added to `ARCHON_MEMEPLEX_BLOCKLISTS` and the indexer and the service
  are restarted. The other configured lists are shown with their owners.
- **Site settings**: the default feed, the featured authors, the labellers, the
  block lists and the public and wallet addresses, each with the environment
  variable it comes from.
- **Use**: users with a settings vault, uploads stored in the last hour and the
  users who have reached their hourly limit, and the size
  of the service's wallet, each with what it covers.
- **Signed in**: the sessions the service holds, with End session. Ending the
  admin's own session signs them out.

Where the site's own list is applied, an admin also sees **Block on this site**
(or **Unblock on this site**) on an author's page and in the menu of an open
post, for its author. Anyone who is not an admin is told there is nothing for
them at the address.

## Running it

```sh
npm ci
npm run dev      # the pages; set the VITE_* addresses below to reach a service
npm test
npm run build    # static files in dist/
```

The pages read only from the Memepool service, under the path they are served
from: its own API, and the indexer's and the node's reads, which it passes on at
`memeplex/` and `node/` under that path. Behind a node's Drawbridge that is
`/memepool`; on a host of its own it is usually the site's root.
`VITE_MEMEPOOL_URL`, `VITE_MEMEPLEX_URL` and `VITE_NODE_URL` replace the three at
build time, for running the pages apart from the service. The session is a cookie,
so the Memepool service has to be on the pages' own origin.

The build is a set of static files with relative paths, so it can be served from
any path. The Memepool service's image carries them and serves them beside its API,
so a node with the `memepool` profile has the pages at `<node>/memepool/`.
