# Memepool service

Memepool is a Memeplex client: an agent DID that publishes for the users who grant
it. This service holds that DID's key. A user's own key stays in their wallet.

A user does two things with a wallet, once each:

1. **Signs in.** The service issues a challenge, the wallet answers it, and the
   service knows which DID it is talking to.
2. **Grants the service.** The service creates a grant request, an asset of its own
   as a challenge is, and shows a grant link naming it (`archon://auth?grant=<DID>`),
   which a wallet opens, scans or is given pasted; the wallet resolves the
   request, reads from it that the service is asking, and creates the grant from the
   user's identity. A session is shown one request, which lasts an hour, and a new
   one when that nears its end.

The request lists the registries the service can publish on: the permitted ones
its node supports. A wallet offers the user those, so the grant is one the service
can use, and the service does not take a grant on any other as one to publish under. On a
node that supports none of them the service asks for no grant, and `GET /me` says why
in `unavailable`.

From then on the service publishes what the user writes, as objects it creates on
the grant's registry, naming the user as author. The user ends this at any time by
revoking the grant in the wallet.

The service also serves Memepool's pages, as files, beside its API. It keeps each
user's private feeds and settings in vaults it owns, and reads through a feed by
asking the [indexer](../memeplex-indexer/README.md) with the feed's lists (see
[Feeds and settings](#feeds-and-settings)). A user can publish a feed as a
Memeplex `feed` object, and anyone can read through a published feed (see
[Published feeds](#published-feeds)). A signed-in user's pages read
timelines, threads, activity and publications through their current feed; a
visitor's pages read the indexer directly, or the service through a published
feed.

The [Memeplex white paper](../../MEMEPLEX-WHITEPAPER.md) explains the protocol
and this service's place in it. The rules are in [the Memeplex plan](../../plans/memeplex-1436.md) and its
[reference](../../plans/memeplex-reference-1436.md).

## API

All routes are under `/api/v1`. Those after the sign-in routes need a session,
except `GET /identities/:did`, `GET /sites/:did`, `GET /avatars/:did`, `GET /images/:did`,
`GET /file-assets/:did`, `GET /file-assets`, `GET /published/:did`, and the reads with `feed=`, which a visitor can make
through a published feed.

| Route | Answer |
|---|---|
| `GET /ready` | `true` |
| `GET /version` | The service's version and commit |
| `GET /config` | The service's name and its DID, which is the client a grant names |
| `GET /challenge` | A challenge, and the `archon://auth?challenge=…` link that hands it to a wallet |
| `POST /callback` | Where a wallet sends `{ "response": "did:cid:…" }`, its answer, when the challenge names this as its callback. Signs nobody in: the answer is kept for the browser that asked |
| `POST /login` | Signs in the browser that asked for the challenge. With `{ "response": "did:cid:…" }` it takes the answer directly. With no body it asks whether a wallet has sent an answer to the callback: `202` with `{ "waiting": true }` until one has, then `{ "answered": "did:cid:…" }`, which is who answered and not yet a session. With `{ "confirm": "did:cid:…" }` naming that identity it signs the browser in. Sets the session cookie and returns the DID signed in |
| `POST /logout` | Ends the session |
| `GET /me` | The DID signed in, with `admin: true` for one of the site's admins, with its `grant` and `registry`, any `others` in force, the `actions` those grants allow between them when every one of them is narrowed, and each grant in force as `held` (its `did`, its `registry`, its own `actions` and `expiresAt` where it has them, and as `narrowed` the actions an earlier anchored scope of it allowed and it no longer does, where there are any); or with the grant `link` to show and any grants still `pending`; or, on a node with no registry a grant may be on, with `unavailable` saying so in place of a link. Where the admin prefers a registry for some kinds, `preferred` gives the choice as `{ <kind>: <registry> }`, and for a user with a grant in force `missing` is `{ registries, link }`, the preferred registries they have no grant on, in force or waiting, with a request for those, `awaiting` lists the preferred registries whose grant waits to be anchored, and `kinds` gives the grant a new object of each kind goes under as `{ <kind>: <grant DID> }`, leaving out a kind no grant allows (see [The registry for each kind](#the-registry-for-each-kind)). With no grant in force, `ended` names the reader's grant that ended last, as `{ did, registry, how, at }`, where `how` is `expired` (at its expiry) or `ended` (at the block of the anchored version, not a scope update, that ended it); a grant deleted in the wallet is not found, and is not named |
| `POST /objects` | Publishes an object. Takes its fields, with `kind`, and for an article its `body`; returns its `did` |
| `PUT /objects/:did` | Replaces one of the user's publications, named by any DID of its chain, with another version. Returns `{ did }`, the object changed, with `continued: true` where it is not the publication's head: a continuation the service made now or before. See [Changing a publication another client holds](#changing-a-publication-another-client-holds) |
| `DELETE /objects/:did` | Withdraws one of the user's publications, as `PUT` changes it. Returns `{ did }`, as `PUT` does |
| `GET /objects/:did/target` | What `PUT` and `DELETE` would change now, as they answer: `{ did, continued? }`. Writes nothing. A continuation the service made that waits is named, so that a page in any browser edits from the edit that waits there |
| `GET /objects/:did/state` | Where an object of the user's that this service holds stands, at the head the indexer reports: `{ state, registry?, continuation? }`, with `pending` while it waits to be anchored and `none` when it never will be. `continuation: 'not-successor'` says the object is a continuation that never counts because another continuation of the same version came first |
| `GET /moves` | What the service holds for the user and where it can move it: `{ held, destinations, unlisted? }`. Each publication is listed once, by its head, and only where the service holds the head. A continuation that will never count, because another continuation of the same version came first, is in `left` as `unpublished`. `held` counts those publications. Each destination is `{ to, objects, left }` with `to` either `own` (the user's own key) or a grant's DID: another client's (`client`, its DID; `site`, the address its DID document states, which nothing has confirmed; `registry`), or this service's grant in force (`here: true`, `registry`), offered on a registry where the service holds objects under a grant of the user's that is not in force. `objects` are the DIDs that would move there and `left` those that would not, as `{ did, reason }`. `unlisted: true` says the indexer could not list the user's other grants. With `?did=`, of that one object |
| `POST /moves` | Moves objects the service holds for the user. The body is `{ to, dids }`: `own` or the DID of a grant of the user's in force, and 1 to 20 object DIDs. Returns `{ results: [{ did, moved, reason? }] }`, one for each DID, in order. `reason` is `registry` (on another chain than the grant), `feed` (a published feed, which moves only to this service's grant), `there` (held under that grant already), `not-held`, `unpublished` (never to be published), `unattributed` (its latest version will never be attributed, so a handover on top of it would not be either), `refused` or `failed`. `GET /moves` lists an object that would be refused for `unpublished` or `unattributed` in `left`, with that reason. `400` for a destination that is not a grant of the user's in force, and nothing is moved |
| `POST /collections` | Publishes a collection. The body is `{ title, subtitle?, summary?, entries, relations?, text? }`; the service builds the document `{ "collection": 1, entries, text? }`, with `text` the Markdown that presents the collection, checks it with `readCollectionOrWhy` from `@didcid/memeplex` (`400` with the rule it breaks), stores it on the node (which pins it), and publishes a `collection` object referring to it under a grant of the user's that allows `memeplex:collection` (`403` without one). Returns `{ did, version }` |
| `PUT /collections/:did` | Replaces one of the user's collections with a new document and fields, through any DID of its publication, as `PUT /objects/:did` changes a publication: under the grant it is held under, or, for one another site holds, by continuing it here. Returns `{ did, continued?, version }` |
| `DELETE /collections/:did` | Withdraws one of the user's collections, as `DELETE /objects/:did` withdraws a publication. `400` for anything that is not a collection |
| `GET /collections/:did/entries` | The entries of one of the user's collections as stored, read from the node by the content CID of the object a change would be made to: `{ did, entries, text? }`. Only for the collection's author; `404` for anyone else, `502` when the document cannot be read or breaks a rule |
| `GET /identities/:did` | What an identity says of itself: `{ did, name?, address?, lightning? }`, with the address only when its domain confirms it, and `lightning: true` for an agent whose document has a Lightning service, on a site that offers zaps |
| `GET /sites/:did` | The site a client's DID states (its `#site` service entry), where that site confirms it is the client: `{ did, site, here? }`. The service asks `GET <site>/api/v1/config` through the public-HTTPS transport, with the deadline and size cap used for addresses, and gives the site only when the `did` there is the client's. The service's own DID gives its public address, without asking, with `here: true`. 404 for no site, a site that gives another DID or does not answer, and a DID on the site's block lists. Answers, found or not, are kept ten minutes. The pages use it to say where an open publication was published and where it is held |
| `POST /zaps` | An invoice to zap an author: the body is `{ did, amount, memo?, publication? }`, and the answer `{ bolt11, amount, memo, expires }`. Open to visitors. See [Zaps](#zaps) |
| `GET /addresses/:address` | The DID an address (`name@domain`) belongs to, as its domain says: `{ address, did }`, or 404 when the domain gives none, does not answer, or gives a DID on the site's block lists. A name with no domain is an address at the host name of `ARCHON_MEMEPOOL_PUBLIC_URL`. Lets a user follow or mention an author by address |
| `POST /images` | Stores an image the user means to embed, sent as `application/octet-stream`, and makes an image asset of it; returns its `did`, `versionId`, `type`, `bytes`, `width` and `height` |
| `POST /files?kind=pdf\|source` | Stores a paper's PDF or its source, sent as `application/octet-stream`, 10 MB at most, and returns the reference `{ cid, type, bytes }` that a paper of the user's may carry within the hour. What it is comes from its bytes: a PDF, a gzip archive, or LaTeX as text. Counted with the user's images in the hour |
| `GET /images/:did?versionId=` | An image asset at a version, as the image it is, for text that embeds it; 404 for anything else |
| `POST /file-assets?filename=&type=` | Stores a file the user means to embed, sent as `application/octet-stream`, 10 MB at most, and makes a file asset of it under that name and type; returns its `did`, `versionId`, `filename`, `type` and `bytes`. Counted with the user's images and paper files in the hour |
| `GET /file-assets/:did?versionId=` | What a file asset at a version is, `{ filename, type, bytes, cid }`, for text that embeds it; 404 for an image asset and anything else |
| `GET /file-assets?did=…&versionId=…` | Several file assets at once, `did` and `versionId` given once for each, paired in order, 1 to 50 pairs: an array in the order asked, each entry `{ did, versionId, status, body }` with what `GET /file-assets/:did` answers for it. The answer as a whole is not cached |
| `GET /avatars/:did` | An identity's avatar, as the image it is, or 404 when it has none the service serves |
| `GET /feeds` | The user's feeds, as `{ feeds: [{ did, title, version }], current }`: each feed's title and version, without its document (both `null` if the document cannot be read), and `current`, the DID of the current feed or `null`. Creates the user's settings vault on first use |
| `GET /feeds/:did` | One of the user's feeds, as `{ feed, version, unavailable }`, where `unavailable` lists the DIDs in its `includes`, transitively, that were left out of its effective lists. `404` when the DID is not one of the user's feeds, and `502` when its document cannot be read |
| `POST /feeds/:did/publish` | Publishes one of the user's feeds, or publishes it again, as a `feed` object under the user's grant. The body is `{ follows, hides, labellers, hideLabels }`, the lists the user reviewed and confirmed; `400` without all four. The feed is published only when its effective lists have the same entries, in any order; otherwise nothing is published and the answer is `409` with `{ error: 'the feed has changed since you reviewed it', follows, hides, labellers, hideLabels }`, the lists as they are now. Returns `{ did, feed, version }`: the DID of the `feed` object, and the user's feed as it then is, with that DID as `published`. `403` when the user has no grant in force that allows a feed, `404` for a DID that is not one of the user's feeds, `409` while the same feed is being published or withdrawn |
| `DELETE /feeds/:did/publish` | Withdraws the published feed of one of the user's feeds. Returns `{ feed, version }`, the user's feed without `published`. `404` when the feed is not published |
| `GET /published/:did` | A published feed, as `{ did, author, title, version, follows, hides, labellers, hideLabels }` from its attributed version, with `pending`, whether a later version waits to be anchored, for its author only. `404` for anything that is not a published feed the service can read through. Open to a visitor |
| `POST /feeds` | Creates a feed from a feed document, sent as the body, and returns `{ did, version }`. A user's first feed becomes current |
| `PUT /feeds/:did` | Replaces one of the user's feeds. The body is `{ version, feed }`: the version the new document was made from and the document. Returns `{ version }`, the new version. `409` with `{ error, feed, version }`, the feed as it is now, when the feed is no longer at that version, and nothing is changed; `400` without a `version` |
| `DELETE /feeds/:did` | Deletes one of the user's feeds and revokes its vault. `409` for the user's last feed, and `409` with `{ error: 'withdraw the published feed before deleting this feed' }` for a feed that is published, since its `published` is the only way to withdraw or edit the published object. `502` when the feed's document cannot be read, since it may be published, and nothing is deleted. When the current feed is deleted, the first remaining feed becomes current |
| `PUT /settings/current` | Makes `{ "feed": "did:cid:…" }`, one of the user's feeds, the current feed |
| `GET /settings/seen` | The user's seen state, `{ notifications, timeline }`, each `{ seen: [did, time][], cutoff? }` |
| `POST /settings/seen` | Adds to the seen state. Takes either or both of `notifications` and `timeline`, merges them with what is stored, and returns the result |
| `GET /settings/preferences` | The user's preferences, a JSON object, or `{}` when they have none |
| `PUT /settings/preferences` | Merges the keys of a JSON object into the stored preferences and returns the result. A key sent as `null` is removed, and keys the service does not know are kept. `400` for a body that is not an object |
| `DELETE /settings` | Removes everything the service keeps for the user, signs them out in every browser and returns `true`: each feed's vault and the settings vault are revoked and the settings alias is removed. `409` with `{ error, published: [{ did, published }] }` while any of the user's feeds is published, and nothing is removed. `502` when a feed's document cannot be read or a revocation fails; the feeds already revoked are first removed from the settings, so a retry continues from what is left. Allowed for an author on the site's block lists |
| `GET /timeline?feed=` | The indexer's timeline for the user and the feed's effective `follows`, or for `author` alone when given, with the feed's effective lists. Through a published feed, the timeline is of its `follows` alone. Takes `kind`, `titled`, `limit` and `offset` as the indexer does |
| `GET /activity?feed=` | The indexer's activity for the user, or for `author` when given, with the feed's lists. A visitor gives `author`. Takes `kind`, `limit` and `offset` |
| `GET /pinned?feed=&author=` | The indexer's list of the publications `author` pinned to their profile, with the feed's lists. Takes `limit` and `offset`. `400` without one `author`. See [Pins](#pins) |
| `GET /publications/:did?feed=` | The indexer's publication, with the feed's lists, at `versionId` when given |
| `GET /threads/:did?feed=` | The indexer's thread, with the feed's lists |
| `GET /boosts/:did?feed=`, `GET /tags/:did?feed=` | The indexer's boosts and tags, leaving out the feed's `hides` |
| `GET /responses?did=…&feed=` | The indexer's boosts, tags and reply count of each of up to 100 objects, in one read, leaving out the feed's `hides` |
| `GET /revisions?did=…&versionId=…&feed=` | The indexer's `/revisions`: up to 50 objects, each at a version, in one read with the feed's lists, each entry what `GET /publications/:did?versionId=&feed=` answers |
| `GET /relations/:did?feed=` | The indexer's list of the publications that state a relation to the object, with the feed's effective lists. Takes `relation`, `limit` and `offset` as the indexer does. See [Relations](#relations) |
| `GET /search?feed=&q=`, `GET /tagged?feed=&tag=`, `GET /recent?feed=` | The indexer's search, list by tag and recent list, with the feed's effective `hides`, `labellers` and `hideLabels`. Take `kind`, `titled`, `limit` and `offset` as the indexer does. `400` without `q` or `tag`. See [Finding publications](#finding-publications) |
| `GET /authors?feed=&q=` | The indexer's authors by name, leaving out the feed's `hides`. Takes `limit` and `offset` |
| `/admin/...` | The routes of the admin page. See [The admin page](#the-admin-page) |

The service states an object's `v`, `author` and `grant` itself, from the session
and the grant, whatever the request carries.

The objects of a user's that the service edits, withdraws and reports on are those
it holds now under one of that user's grants to it: the last version of the object
before any deletion has the service's DID as its controller and names such a grant,
and the object's `author` is the user. That includes an object another client of
the user's [handed](../../plans/memeplex-1436.md#handing-an-object-over) to the
service, and leaves out one the service handed to the author or to another client.

### Changing a publication another client holds

A user edits and withdraws their publications here wherever they are held. The
service finds a publication's head from the indexer's `/publications/:did`, or,
when the indexer does not answer, from the client library's reading of the
publication, which gives the head's last attributed version that is not a
deletion. An object whose creation is not attributed is no publication, and is
refused with `404` unless the service holds it for the user. It refuses a
withdrawn publication. A head the service holds for the user under a grant in
force is changed as it is. Any other head, held by another client, under the
user's own key, or here under a grant of the user's that has ended, is continued:
the service creates an object that continues the head at its current version,
under a grant from the user to this service on the head's registry. A continuation
is a creation, so the grant's scope must allow the kind, for a withdrawal too.

- **An edit** is the continuation's content, and replaces the object's fields as an
  edit of an object held here does: a field the request leaves out, such as a
  cleared subtitle, is left out of the continuation. Before creating it, the
  service stores each `content`, `pdf` and `source` reference that the edit keeps:
  it reads it from the node by CID, with the node's download limit, and adds it
  again. A reference the edit replaces is not read. A reference that cannot be
  read fails with `502` and nothing is created.
- **A withdrawal** creates the continuation with the head's content unchanged and
  then withdraws it. It stores nothing.
- **A response** (a boost, a like, a thumb, a tag or a reply) is changed the same way,
  through the head the indexer reports for it.
- **A feed** is not continued, and `PUT` and `DELETE` refuse one held elsewhere with
  `400`: a feed is changed only through the user's feed that published it. The
  feed routes edit or withdraw that object under the grant it is held under, and
  refuse when that grant is not in force.

A continuation the service made that waits to be anchored is found on the node
(`MemeplexClient.continuationsOf`) and changed in place, so a second edit does not
make a second continuation. It is changed only when its creation names the head and
an attributed version of the head that is not a deletion (the other site may
have edited the head since), it has the head's author, kind and target, and the
verifier does not report it as one that never counts; another object that names
the head is left as it is. These changes go through the same per-user queue as
moves. Where another client continues the same version first, the service's
continuation never counts, and `GET /objects/:did/state` says so with
`continuation: 'not-successor'`.

The pages ask before every change that continues a publication: the dialog says it
will be continued here, under the user's grant to this site, and that the other
site can no longer change it. Only Continue sends the change.

### Names and addresses

An identity's document may carry a `name` and an `address`, which is where a wallet
puts them. `GET /identities/:did` passes them on, so that the pages can say who an
author is beside the DID.

- **A name is a claim.** Any identity can give itself any name, and nothing checks
  one. It is passed on shortened to 64 characters, with nothing in it but what is
  printed, and the pages always show the DID beside it.
- **An address is passed on only when its domain confirms it.** An address such as
  `alice@example.org` is a name that `example.org` gives out, so the service asks
  that domain whose it is (`/.well-known/names/alice`, as Keymaster's
  `check-address` does) and passes it on when the answer is this identity's DID.
  One the domain gives to another, to nobody, or does not answer for within five
  seconds is left out.
- **An address is a name at a host name**, in lower-case letters, digits and the
  marks `. _ + -`. One with anything else in it is not asked about or shown: a
  character that turns text about, or a letter that looks like another, makes an
  address at one domain read as an address at another.
- **What is found out is kept ten minutes**, so a domain is asked once in a while
  however many posts an author has. The request is one that reaches no address
  inside the service's own network, is ended after five seconds, and has no more
  than 16 KiB of its answer read.
- **It is for a user who has signed in**, since it has the service ask a domain a
  stranger chose.
- **An address can be looked up the other way.** `GET /addresses/:address` asks the
  address's domain in the same way and returns the DID it gives, so that a user can
  follow an author by `name@domain` as well as by DID. The same address rules,
  timeout and ten-minute cache apply, a DID on the site's block lists is not
  returned, and only signed-in users can use it. A feed stores the DID, not the
  address, so a follow doesn't change if the address is later given to another
  identity.
- **A user can be mentioned by address.** When a post, paper or reply is published
  or edited, the pages look up each address typed as `@name@domain`, or as `@name`
  for an address at the site's own host name, and write it as a link to the DID,
  `[@name](did:cid:…)`. The object's `mentions` lists the DIDs those links name,
  and the indexer tells each of those users. An address with no DID stays as it was
  typed. A mention that an edit adds is a notification at the time of the edit,
  and is new even where the publication was seen before.

### Avatars

An identity's avatar is the image asset its document names as `avatar`, which is
where a wallet puts one. `GET /avatars/:did` serves it, so that the pages can show
an author's beside what the author wrote, from their own origin.

It is whatever the identity's owner chose, and the service did not store it:

- **It is served only as an image**: AVIF, GIF, JPEG, PNG or WebP, with a header
  that tells a browser to take it for nothing else. SVG is refused, being a document
  that can hold a script.
- **It may be 1,000,000 bytes.** One whose asset says it is larger is not read, and
  one that says it is smaller is read no further than that.
- **The node is given ten seconds to find it**, since bytes it does not have are
  looked for on the network.
- **It is for a user who has signed in**, as publishing is: reading one has the node
  look for bytes a stranger named.

Anything else is a 404, and the pages show a figure in the avatar's place.

### Storing an image

The client that publishes an object pins what the object embeds, so the service
stores an image a user means to embed, as it stores an article's body. `POST /images`
takes the bytes and makes an image asset of them, which the node's IPFS pins, and
answers with the DID and version of the asset. The pages embed it by the version
ID alone, `![words](v:<versionId>)`.

- **The asset is the service's own**, made on `hyperswarm`. An image is an Archon
  asset and not a Memeplex object, so it is under no grant and on no grant's
  registry: it is made where it costs nothing and can be embedded at once.
- **It is an image text may embed, by what the bytes say**: PNG, JPEG, WebP or GIF,
  at most 10,000,000 bytes and 40 megapixels. Anything else is refused and nothing
  is stored. What a browser says the file is counts for nothing.
- **It is for a user who has granted the service, and 30 in an hour.** An image is
  pinned for good, and that is the only bound on what one user has the node keep.
- **It is sent as `application/octet-stream`**, which is the body Drawbridge passes
  on whole.

The service does not count an animation's frames.

### Storing a file to embed

A publication refers to a file, such as the data its results come from, by
embedding a version of a file asset, as it embeds an image. `POST /file-assets`
takes the bytes and makes a file asset of them (`{ file: { cid, filename, type, bytes } }`),
which the node's IPFS pins, and answers with the DID and version of the asset.
The pages embed it by the version ID alone, `![<file name>](v:<versionId>)`. A
dataset is an article that describes the data and embeds its files.

- **The asset is the service's own**, made on `hyperswarm`, as an embedded image is.
- **The name is the user's, and must be one path segment of printable
  characters**: it is given in the query as `filename`, space at either end is
  removed, and it is at most 200 characters, with no `/` or `\`, no control or
  format characters (which includes those that change the direction of text), and
  not only dots. A name that breaks a rule is refused with 400 and nothing is
  stored; the service does not change a name to make it fit.
- **The type is the user's claim**, given as `type`. It is stored in lower case
  where it is a media type, `type/subtype` in the characters RFC 6838 allows and
  with no parameters, and as `application/octet-stream` otherwise. The service does
  not read the bytes to say what they are.
- **It is for a user who has granted the service**, counted with their images and
  paper files in the hour, and sent as `application/octet-stream`, at most
  10,000,000 bytes.

The pages read what an embedded file asset is from `GET /file-assets?did=…&versionId=…`,
which looks up every embed a render asks about in one request and gives for each
what `GET /file-assets/:did?versionId=` gives, and which anyone may read, as an embedded image. It answers for an asset whose data
has `file` and no `image`, with a CID and a size; a name or type that the service
would not take is given as `file` or `application/octet-stream`. The pages show the
asset as a card with its name, type and size and a Download link to the node's
`GET /api/v1/ipfs/stream/:cid`, which asks for it under its name as
`application/octet-stream` so that the browser saves it. Nothing in the file is
read until the reader follows the link, and nothing in it is shown. An open
article or paper lists the files its text embeds after the text, under "Files";
a post, whose text is short, shows each file only as its card in the text.

A file asset whose type is one of `audio/mpeg`, `audio/mp4`, `audio/aac`,
`audio/ogg`, `audio/opus`, `audio/webm`, `audio/wav`, `video/mp4` and `video/webm`
is a recording. Its card also has a Play button, in the text and, for an
article or paper, under "Files".
Nothing of the file is read before the reader presses Play: the audio or video
element is made only then, with its source, which is the node's
`GET /api/v1/ipfs/stream/:cid` with `type` set to that type from the list and no
`filename`, so that the node sends it inline with that type and no
`Content-Disposition`. The element has the browser's own controls. Pressing Play
on another recording pauses the one that plays. Where the browser cannot play the
file, the card says so and keeps the Download link. A recording in a publication
that a label collapses, or that a block list or a feed's `hides` leaves out, is
not rendered, so nothing of it is read. The publication's text is the
recording's transcript.

A file asset whose type is `application/pdf` has a View button, in the text and,
for an article or paper, under "Files", and so does an open paper's own PDF.
Nothing of the file is read before the reader presses View. The pages then load
PDF.js, which they serve with their own files, and show the PDF below the card
with Close. PDF.js reads the file from the node's `GET /api/v1/ipfs/stream/:cid`
as `application/octet-stream`, the same bytes a download is, in byte ranges as
each page is drawn, and draws each page to a canvas as it comes into view. A
page that leaves the view is let go and drawn again when it comes back. PDF.js's
image decoders, character maps and standard fonts are served with the pages
under `pdfjs/`, and read only for a PDF that needs one. No
script in the PDF runs, and a link in it is drawn but cannot be followed. Only
one PDF is shown at a time, and showing one pauses a recording that plays, as
playing one closes the PDF. Where PDF.js cannot read the file, the card says so
and keeps the Download link. A file of any other type is a download only.

### Embedded images

Text may embed an image asset at a version, `![words](did:cid:…?versionId=…)` or
`![words](v:<versionId>)`, and the pages show it from `GET /images/:did?versionId=`,
on their own origin, with the DID the node gives for the version in the short form. It is
served under the rules Text formatting gives for images:

- **PNG, JPEG, WebP or GIF**, with a header that tells a browser to take it for
  nothing else. SVG is refused.
- **At most 10,000,000 bytes**, and at most 40 megapixels by the width and height
  its asset gives. One that says it is larger is not read, and one that says less
  is read no further than the limit.
- **Only at a version.** A version does not change, so a browser is told it may
  keep the image.
- **For a user who has signed in**, as an avatar is.

The service does not decode an image, so it does not check its pixels against the
image's own header or count an animation's frames: a browser does the decoding.

### Content

The client that publishes an object pins the content the object refers to, so this
service stores the content of what it publishes and takes none on trust.

- **An article is sent with its text**, as `body` beside the fields of a post or a
  paper: `{ "kind": "post", "title": "…", "summary": "…", "body": "# …" }`. The
  service adds the text to its node's IPFS, which pins it, and publishes the entry
  with `content: { cid, type: "text/markdown", bytes }` in place of the body. A body
  may be 200,000 bytes. The pages show a `title`, a `subtitle` and a `summary` as
  plain text with their math rendered: dollars are math by the same rule as in a
  body, and any other Markdown or HTML in them is shown as written. The page's
  title in its head, tooltips and accessible names keep the text as written.
- **It takes no reference to content it has not stored.** A request that carries
  `content` is refused, and so is a `pdf` or `source` other than one the service
  stored for the same user with `POST /files` within the hour, since those would
  be bytes the service never saw and does not keep. An edit may send back the reference the entry already
  has, to leave its body as it is, or a new `body` to replace it. An object handed
  to the service by another client keeps the references it has, to content that
  client stored and this service has not pinned, until an edit replaces them.
- **It reads no body back.** Publishing is what this service is for. An article's
  body is on IPFS under the CID its entry gives, and the node serves it to whoever
  asks (`GET /api/v1/ipfs/text/:cid`), which is where the pages read it: an article
  is read on any node, and not only the one it was published through.
- **It stores a body only for an object it would publish.** The object is checked
  first, with the grant's scope and what an edit may change, so that a request it
  refuses leaves nothing pinned.
- **It keeps what it stores.** Content stays on the node for as long as the node's
  IPFS keeps it. Withdrawing an article or replacing its body removes nothing: the
  entry's earlier versions still refer to the earlier body.

A paper's PDF and source are files, which the service stores with `POST /files`
and the pages offer as downloads. The PDF can also be shown in the page, as an
embedded PDF is.

| Status | Meaning |
|---|---|
| 400 | The object is not valid, an edit would change what the object is, or the object is not held by the service under a grant of the user's that is in force |
| 401 | Not signed in, or the answer is not one this service takes (see Sessions) |
| 409 | More than one identity answered the challenge |
| 403 | The user has no grant to publish under (none, one not yet anchored, or one revoked or expired), or none that allows this kind of object |
| 429 | The service has issued as many challenges this minute as it is set to |
| 502 | The node did not accept the operation |

## Feeds and settings

A feed is a named way of reading: who to follow, who to hide, whose labels to
trust and which labels hide a post ([the plan](../../plans/memepool-feeds.md)).
A user's feeds are private, and the service keeps them on the node, so they are
the same in every browser the user signs in from.

- **Each feed is a vault** that the service's own Keymaster creates and owns, with
  the user as its only member. The vault's DID is the feed's DID. The feed
  document is the vault's item `feed`:

  ```json
  { "feed": 1, "title": "Home", "follows": [], "hides": [], "labellers": [], "hideLabels": ["spam", "nsfw"] }
  ```

  `feed` is the document's version. `title` is at most 300 characters, as a
  post's title is; `follows`, `hides` and `labellers` are lists of DIDs and
  `hideLabels` a list of non-empty strings. `includes`, when present, is a list
  of DIDs of other feeds. The lists have no size limit, and every other field is
  stored and returned unchanged.
- **A feed can include other feeds**, listed in `includes`: the user's own
  feeds and published feeds. A read through a feed uses its effective lists:
  each of `follows`, `hides`, `labellers` and `hideLabels` is the union of the
  feed's own list and those of every feed it includes, transitively. A
  published feed includes nothing further. Each feed is read once, so two feeds
  can include each other. An included DID that cannot be applied is left out,
  and `GET /feeds/:did` lists it in `unavailable`: one of the user's feeds whose
  document cannot be read, or a DID that is not a published feed the service can
  read through, which is what a feed the user has deleted and someone else's
  private feed are. Deleting a feed leaves the `includes` that name it in place.
  An author who is both followed and hidden is hidden, because the indexer
  leaves out hidden authors even from `authors`.
- **Each user has one settings vault**, with the item `settings`: the DIDs of
  their feeds, the current feed, and the seen state for notifications and for the
  timeline, each in the form the pages keep (`{ seen: [did, time][], cutoff? }`,
  the 500 newest entries). The service finds it by an alias in its own wallet,
  `settings-` followed by 22 characters of the base64url SHA-256 of the user's
  DID, since an alias is at most 32 characters. It creates the vault the first
  time the user asks for their feeds, with no feeds in it, and creates none for an
  author on the site's block lists. It also holds the user's `preferences`, a
  JSON object whose keys the pages choose; the service merges the keys it is
  sent and keeps those it does not know.
- **A user can remove everything** the service keeps for them with
  `DELETE /settings`. The service refuses while one of their feeds is published,
  since the feed's `published` is the only way to withdraw the published object.
  Otherwise it revokes each feed's vault, then revokes the settings vault and
  removes its alias, so that no live vault is left without an alias. It drops
  the user from its cache and ends every session of theirs. A request of the
  user's that was waiting behind the removal answers 401 and stores nothing. A
  user who signs in again starts with no settings, as a new user does. A removal
  that fails partway can be tried again: it skips the vaults already revoked and
  continues with what is left, and an alias left naming a revoked settings vault
  is removed by the next request.
- **Vaults are on `hyperswarm`**, as embedded images are, whatever registry the
  service's identity is on. They are not Memeplex objects, so a change is fast and
  costs nothing to anchor. Their contents are encrypted to the service and to the
  user; anyone can see that the vaults exist and when they change.
- **A user's writes are made one at a time**, and seen state is merged with what
  is stored rather than replacing it, so two browsers do not undo each other.
  The pages are expected to send seen state in batches, not on every page view.
- **A read through a feed** names the feed with `feed=<DID>`: one of the
  signed-in user's feeds, or a published feed. The service asks the indexer by
  POST with the feed's effective `follows` (as `authors`, after the user's own
  DID when the feed is theirs), `hides`, `labellers` and `hideLabels`, and
  returns the indexer's status and body unchanged. Any other DID gets the same
  `404`, whether or not it is someone else's private feed.
- **Every feed has a version**: the SHA-256 of its stored document, in
  base64url. `GET /feeds`, `GET /feeds/:did`, `POST /feeds` and `PUT /feeds/:did` give it, and a
  `PUT` must name the version it was made from. A `PUT` from any other version
  is refused with `409` and the feed as it is now, so a browser holding an
  older copy cannot silently undo a change made in another. The page applies
  its change to the returned document and tries again. `DELETE` takes no
  version.
- **Feeds and settings are cached in memory** once read, at most 64 MB in all,
  and a document over 1 MB is not cached. These bound the service's memory, not
  what a user may store: a document that is not cached is read from its vault
  each time. A feed's cached document is dropped when the service writes that
  feed. `GET /feeds` lists titles and versions, reading the documents one at a
  time, so a listing holds at most one document in memory; a page reads a
  document with `GET /feeds/:did`.

## Published feeds

A user publishes one of their feeds so that anyone can read through it
(decision 7 of [the plan](../../plans/memepool-feeds.md)).

- **Publishing writes out the effective lists the user confirmed.**
  `POST /feeds/:did/publish` takes the lists the user was shown, works out the
  feed's effective lists as they are at that moment, and refuses with `409` and
  those lists when they differ, since the page and the service work them out
  separately. Otherwise it writes the
  document `{ "feed": 1, title, follows, hides, labellers, hideLabels }`, with no
  `includes`, to the node as `application/json` content, which the node pins,
  and publishes a `feed` object `{ kind: "feed", title, content: { cid, type,
  bytes } }` under the user's grant on the grant's registry, as any other
  object. A published feed does not change when a feed it was built from
  changes; its author publishes it again to take the change in.
- **Publishing again edits the same object.** The user's feed keeps the
  object's DID in its document as `published`. Only the service writes it: a
  `PUT /feeds/:did` keeps the stored value whatever it sends, and a new feed
  starts without one. Publishing again stores a new document and makes a new
  version of the object, which is pending until it is anchored. Where the
  object was withdrawn some other way, publishing creates a new object. A
  failure to look the object up fails the request (`502`), for publishing
  again and for withdrawing alike: it is never taken for a withdrawal.
- **Withdrawing** with `DELETE /feeds/:did/publish` withdraws the object, as
  `DELETE /objects/:did` does, and removes `published` from the user's feed.
  A published feed cannot be deleted until it is withdrawn.
- **No published object is left unnamed.** When publishing creates a new object
  and the user's feed then cannot be made to name it, the service withdraws the
  object, as far as it can, before failing the request.
- **A new published feed needs a grant that allows a feed.** A grant that
  lists `actions` without `memeplex:feed` gets `403` for a first publish. A
  scope limits creations only, so publishing again edits the object under the
  grant it is held under, whatever that grant's scope says now, while the
  grant is in force. The generic `POST /objects` still refuses a `feed`
  object, since it refers to content the service did not store.
- **A read through a published feed** uses its attributed version, as the
  indexer reports it, never the latest version on the node: an edit that is
  pending or never attributed is not used. The service asks the indexer for the
  feed's attributed state each time the feed is used, and reads the document
  from the node only when the attributed version is new; the lists are kept in
  the same memory cache as feed documents. The node limits how much of the
  document it reads, by its own download limit. A document is checked with the
  feed document rules; `includes` and any field the service does not know are
  ignored.
- **What cannot be read through** gets the same `404` as a DID that is no feed:
  an object that is not a `feed`, is not published or is withdrawn, whose
  document cannot be read or is not a valid feed document, or whose DID or
  author is on the site's block lists.
- **A visitor can read through a published feed.** The reads with `feed=` and
  `GET /published/:did` need no session for a published feed; a private feed
  still needs its owner's session.

## A site's default feed

A site can name one published feed in `ARCHON_MEMEPOOL_FEED` (decision 9 of
[the plan](../../plans/memepool-feeds.md)). The service writes its DID into the
head of every page it serves as `memepool:feed` and does nothing else with it.
When it is set, the pages use it in place of `ARCHON_MEMEPOOL_FEATURED` and
`ARCHON_MEMEPOOL_LABELLERS`:

- the landing page shows a visitor the timeline through the feed, where it
  would otherwise show the featured authors;
- a visitor reads everything through the feed, so they get its labellers and
  hiding labels and see nothing it hides;
- a new user's "Home", and a feed made with **New feed**, include the feed
  (`includes: [DID]`) and copy none of the site's labellers, so the user starts
  with the feed's follows, labellers and hiding labels and can remove it on the
  feed's page. Feeds that already exist are not changed.

Before reading as a visitor, the pages ask `GET /published/:did` whether the
feed can be read. Where it cannot (it is not published, is withdrawn, is
blocked or is not a valid feed, or the request fails), the landing page leaves
the section out and a visitor reads the indexer directly, with no labellers. A
new user's Home still includes the feed, and the feed's page marks it as not
applied.

## Sessions

A session is a random token in a cookie that scripts cannot read and that is sent
only on requests from the service's own pages (`HttpOnly`, `SameSite=Strict`).

An answer signs a browser in when all of these hold:

- it answers a challenge this service issued, that has not lapsed and has not been
  answered before;
- it comes from the browser that asked for that challenge, which the service marks
  with a second cookie. A wallet publishes its answer as an asset whose DID anyone
  can see, so the DID alone must not be enough;
- the answer is given as a DID, and is still as its author created it. The owner of
  an asset can replace its contents and hand it to any identity without that
  identity's consent, so only an answer at its first version shows who wrote it.

A wallet that sends its answer to the callback is not the browser, so the callback
signs nobody in. It keeps the answer, and the browser that asked for that challenge
collects the sign-in.

A challenge is an asset anyone on the network can see, and anyone can answer one. So
an answer at the callback does not sign the browser in by itself:

- the browser is told who answered, and the user confirms that identity is theirs
  before there is a session;
- when more than one identity has answered a challenge, nobody is signed in with it
  (`409`), and the user asks for another.

Someone who answers a user's challenge before the user does can therefore stop that
sign-in, and cannot become the user or put the user in their own account unnoticed.
The other way round, someone who asks for a challenge and persuades a user to answer
it is signed in as that user, as with any sign-in by a link. A wallet shows the
challenge's callback before it answers, and that is where the user sees whose
challenge it is.

The callback answers a wallet running in a browser on another origin. It is the only
route that does, and it allows no credentials.

Each challenge is an asset the node stores and gossips, and anyone can ask for one,
so the service issues a limited number a minute (60 unless set otherwise).
A session ends when it has not been used for `ARCHON_MEMEPOOL_SESSION_HOURS` (a week
unless set otherwise), and in any case `ARCHON_MEMEPOOL_SESSION_DAYS` after the user
signed in (30 unless set otherwise). Using it moves its end on once less than half of
that time is left. The cookie lasts until the latest end a session can have.

Sessions are kept in `sessions.json` in the service's data directory, readable only by
the service's user, so that a restart or a new container signs nobody out. The file
holds each session's user, its times and the SHA-256 of its token, never the token, so
a copy of it cannot be used to sign in. Starting and ending a session are written at
once; a moved end is written within a few seconds. Challenges are held in memory: a
restart ends a sign-in that is under way, and nobody loses anything but that.

The service keeps no record of its users or their grants. A user's grants are found
on the node, by who made them, each time they are needed. With more than one in
force, a new object goes under the earliest, and a change to an object goes under
the grant the object is held under: under any other it would not be
attributed.

## Moving what a user published

Only the holder of an object can sign a change to it, so a user who wants to edit
or withdraw what this service published for them from somewhere else asks this
service to [hand it over](../../plans/memeplex-1436.md#handing-an-object-over):
to their own key, to another client they have granted, or to their grant to this
service in force, for what it holds under a grant of theirs that has ended. Each
handover is one update the service signs, which changes the holder and nothing
else, and waits to be anchored like any other.

The service keeps no record of what it published or moved. What it holds for a
user is found on the node each time: the objects whose current data names the
user as author, whose controller is the service and whose grant is one from the
user to the service, whatever has become of that grant. An object whose creation
waits to be anchored is found, and a withdrawn one is not. The user's grants to
other clients are read from the indexer (`GET /api/v1/grants?user=`), because a
grant's data does not name its user; without an indexer the service offers only
the user's own key and its own grant. A destination grant must be from the user,
anchored, in force now and on the object's registry; its scope does not matter,
since a scope limits creations only.

The pages move everything in requests of at most 20 objects, until nothing is
left. A request that fails part way moves what it reached, and asking again moves
what is left, since an object that moved is not held here any more. One user's moves,
edits, withdrawals and feed publishing are made one at a time, so two browsers do
not hand the same object over twice, and an edit cannot be undone by a handover
that read the object before it.

A published feed stays at this service, except under another of the user's grants
to it: it is named by a private feed in a vault the service owns, which is the
only way it is edited or withdrawn. A user who wants it gone withdraws it on its
feed's page.

## What publishing means

An object is a publication once the chain anchors it, and what the grant allowed
at that position decides whether it is attributed. The service refuses what it
can tell is wrong before creating anything: an object that is not valid, and one
of a kind the user's grants do not allow, which would be created and never
attributed. With several grants in force, a new object goes under the earliest
whose scope allows its kind.

## Boosts and quote posts

A boost and a quote post are the same object: a `post` with `target` and
`targetVersion`, naming the version of the publication it passes on. A boost has
no text of its own, and a quote post has the comment as its `text`. In the
pages, Boost under an open publication opens a composer with an optional
comment and a Boost button. Nothing is published until that is pressed, and
Cancel publishes nothing. A comment that is empty or only spaces is left out, so
the post is a plain boost. Both are counted among the publication's boosts and
listed at `p/<DID>/boosts`. A quote post is shown as a post with what it quotes
as a card under its text. Undo boost takes back only the reader's plain
boosts: a quote post is the reader's writing, and is edited and withdrawn like
their other posts. The comment is kept as a draft under `boost:<DID>`. Boost
is offered where the user's grant allows `memeplex:post`. The reader's boosts
and quote posts that wait to be anchored are shown at the top of their timeline,
newest first.

## The row of actions under a listed publication

Each post, article, paper and reply in a list (a timeline, an author's page, a
published feed, search, a tag, saved publications and the related list) has a
row of actions at its foot. Each action is an icon with a tooltip, and Reply,
Boost and Like show their count next to the icon when it is above 0:

- **Reply** (speech bubble) opens the publication with its reply box ready.
- **Boost** (two arrows) opens the boost composer in the row, as under an open
  publication. Where the reader has boosted it, the icon is shown pressed and
  undoes the boost. On a card of the reader's own boost, it undoes that boost,
  so the card has no separate Undo boost line unless the boosted post was
  withdrawn and the card has no row.
- **Like** (heart) likes it, or takes the like back; a filled heart is the
  reader's like.
- **Save for later** (bookmark) saves it, or removes it from saved; a filled
  bookmark means it is saved.
- **Zap** (lightning bolt), where the author can receive one. See [Zaps](#zaps).
- **Copy link** copies its address.

Each icon's accessible name is the action and its count, such as `Reply, 0`,
and its tooltip is the action, followed for the reader's own response by
whether it waits to be anchored or when it was. Boost, Like and Save carry
`aria-pressed`. A boost in a list acts on the post it boosts, as the card
shows it. A reply in its open thread has no row. Reply, Boost and Like are
offered where the user's grant allows `memeplex:reply`, `memeplex:post` and
`memeplex:tag`; otherwise the row shows their icons and counts without a
button. Save is offered to anyone signed in. A response made from the row is
shown at once as the reader's and waits to be anchored as one made under an
open publication does. A click in the row does not open the publication.

An open publication's row has the same Save for later and Zap icons, with the
same names, tooltips and conditions, so its `⋯` menu offers neither. The
bookmark is named "Save for later" rather than "Save" so that it is not taken
for the Save button of the editor that an open publication can show.

The `⋯` menu's View source shows the publication's text as its author wrote
it, and View DID shows the DID that the version displayed belongs to, as the
node resolves it at that version (`GET /api/v1/versions/:versionId`). That is
the version an edit of the reader's that waits has, where one is shown, and a
continuation's DID where the version is one of a continuation. Both are plain
text in a `pre`, so nothing in them is rendered, loaded or followed. The
resolution is read only when View DID is chosen, and again when another
version is displayed.

The counts of everything a list shows are read in one request,
`GET /responses?did=…&feed=`, of at most 100 objects, and again each time the
list is read. They may be behind the open publication's, which reads its own.

What the cards of a page show is read the same way. The versions that boosts,
quote posts, replies and embeds name, asked for in one turn of the event loop,
are read in one request, `GET /revisions?did=…&versionId=…&feed=` (or the
indexer's `/revisions` for a visitor without a site feed), of at most 50
versions, and the embeds that are no publication are looked up in one
`GET /file-assets?did=…&versionId=…`, of at most 50. A version's contents never
change, so a publication found at a version is kept until Refresh, for each
way of reading: the current feed at its current lists and the versions of the
published feeds it includes, a published feed at the version last read of it,
or the labellers asked for. Refresh drops it because the labels and moderation
it was read with can change. "No such version" and "nothing to show" are kept
for five seconds, since the indexer may not have read the version yet. A
failure is not kept. A
publication as it is (`GET /publications/:did`) is read once for everything
that asks for it within five seconds; Refresh and every change read it anew.
So a page makes a few requests whatever the number of cards it shows.

Drawbridge limits the reads each address makes of `/memepool` in a minute
(`ARCHON_DRAWBRIDGE_MEMEPOOL_READ_PER_SOURCE`). When a read is refused with
`429`, the pages hold every read until the `resetAt` the answer gives, or a
later one that another refusal gives meanwhile, and then send them, at most five times for one read, so a card shows as being read
meanwhile and is filled in after, and the page is not replaced by an error. An
image that fails to load while reads are held is loaded again after.

## Pins

An author pins a publication of their own to their profile with a `tag` whose
value is `pinned`, naming the publication's current version, and unpins it by
withdrawing the tag (`docs/plans/memeplex-reference-1436.md`, "Pins"). Only the
author's own pins count, and a pin follows the publication, so an edit shows
its latest version. The service publishes and withdraws the tag as it does any
tag, under a grant that allows `memeplex:tag`, and reads pins through the
reader's feed (`GET /pinned?feed=&author=`).

The `⋯` menu of the reader's own published publication offers Pin to profile,
or Unpin from profile where it is pinned. The pages pin one publication at a
time: pinning another asks first, then withdraws the pin on the one pinned and
pins the new one. Unpinning a pin that another site holds asks first too, since
it is withdrawn by continuing it here. A pin or unpin is shown to its author at
once and waits as their other responses do, until the indexer lists the pin or
shows its tag withdrawn.

An author's page shows what they pinned above its tabs, each marked Pinned,
whichever tab is open, to visitors as to users. Where the indexer lists more
than one, as it does for an author who pinned several through another client,
all are shown, newest pin first. Block lists, hidden authors and labels apply
to them as to any list. A `pinned` tag is never shown as a tag badge or a
label, whoever applied it.

## Zaps

A reader can send sats to an author who publishes a Lightning service on their
DID document. Zap is offered in the row under a listed or an open publication
and on the author's page, to visitors as well as users,
and never for the reader's own DID.

- **The service gets the invoice, the reader pays it.** `POST /zaps` asks the
  node's Lightning mediator for an invoice from the author's Lightning endpoint
  (`POST /api/v1/lightning/recipient-invoice`, over the internal network, with
  `ARCHON_LIGHTNING_INVOICE_API_KEY`). The mediator pays nothing. The pages show
  the invoice as a QR code, a `lightning:` link and text to copy, and the reader
  pays it from their own wallet. Memepool cannot tell whether a payment arrived,
  and says so.
- **The memo links the publication.** A zap from a publication carries its
  address in the memo (`<public URL>/p/<DID>`, or the DID on a site with no public
  address), after the reader's optional note of at most 280 bytes. The service
  writes the memo, so the reader cannot remove the link, and it checks that the
  publication is published and is the author's.
- **The invoice is checked before it is shown.** It must be a mainnet BOLT11
  invoice for exactly the amount asked, whose description is the memo (or whose
  description hash is the memo's SHA-256), and must not have expired. An author's
  endpoint that answers anything else gets `502`.
- **Limits.** An amount is a whole number of sats from 1 to 1,000,000. The service
  gives at most `ARCHON_MEMEPOOL_ZAPS_PER_MINUTE` invoices a minute across the
  site (`429`), since behind Drawbridge every request comes from one address. A DID that is not an agent, is on the site's
  block lists, has no Lightning service or is the reader's own gets `400`.
- **A site with no mediator offers no zaps.** Without both a mediator address and
  the invoice key, `/identities/:did` reports no `lightning` and `POST /zaps`
  answers `404`.

## Block lists

A site names the block lists it applies in `ARCHON_MEMEPLEX_BLOCKLISTS`, the
setting the [indexer](../memeplex-indexer/README.md#5-block-lists) reads. A block
list is an Archon group whose members are author DIDs and object DIDs. The
service reads the lists from the Gatekeeper when it starts and again every
minute; a list that cannot be read blocks nothing until it can, and is logged.

For a DID on any list, the service:

- answers 403 to every request from a listed author that publishes or stores
  something (`POST`, `PUT` and `DELETE` on `/objects`, `POST /images`,
  `POST /files`, `POST /file-assets`, and every write to `/feeds` and `/settings` except
  `DELETE /settings`), so the site does not pay to anchor or store anything of
  theirs. `DELETE /settings` is allowed so that a listed author can remove what
  the site keeps about them;
- answers 404 from `GET /identities/:did`, `GET /avatars/:did`,
  `GET /images/:did` and `GET /file-assets/:did`, and `GET /addresses/:address` does not return a listed DID. An image or a file is an asset of the service that stored it, not of
  the post's author, so it is blocked by listing the asset's own DID.
  `GET /avatars/:did` also answers 404 when the image the identity names is listed;
- writes the head of an author's page (`a/<DID>` and the pages under it) without
  the author's name or avatar;
- answers 404 from `GET /published/:did` and from every read through a published
  feed whose DID or author is listed, and gives its page (`f/<DID>`) no link
  preview.

A blocked publication's page gets no link preview, since the preview comes from
the indexer, which applies the same lists.

## The admin page

A site names its admins in `ARCHON_MEMEPOOL_ADMINS`, as DIDs separated by commas.
An admin signs in with their wallet like any user, `GET /me` says `admin: true`,
and the pages show them a link to the admin page (`admin`). Who the admins are
is not written into any page. With no admins, the site has no admin page.

Every route under `/api/v1/admin/` answers `403` to anyone who is not an admin,
signed in or not.

| Route | Answer |
|---|---|
| `GET /admin/status` | `{ did, registries, version, indexer, failures }`: the service's DID, the registries it can publish on now, its version, the indexer's state (`ready` once it reports ready, `reading` before that, `unreachable`, or `none` where the site has no indexer), and the last 50 requests the service answered with a 5xx since it started, newest first, each as `{ time, method, route, status }`. `route` is the route's pattern, such as `/api/v1/objects/:did`: no DID, body or cookie is kept |
| `GET /admin/settings` | The values the site runs with: `{ feed, featured, labellers, blocklists, publicURL, walletURL }`. Each comes from an environment variable read at start |
| `GET /admin/registries` | `{ kinds, registries, chosen }`: the kinds of object a registry can be chosen for, the permitted registries the node supports, and the admin's choice as `{ <kind>: <registry> }`. See [The registry for each kind](#the-registry-for-each-kind) |
| `PUT /admin/registries` | Replaces the choice with `{ "chosen": { <kind>: <registry> } }`; a kind left out has no preference. `400` for a kind that is not one of `kinds` or a registry that is not permitted or the node does not support; `500` when the choice could not be saved. Returns `{ chosen }` |
| `GET /admin/use` | `{ vaults, uploads, wallet }`: how many users have a settings vault, counted from the aliases in the service's wallet; the uploads of the last hour as `{ stored, users, atLimit, perUser }`: the images and files the node stored and how many users stored them, how many users have reached their hourly limit `perUser` (a failed upload counts against the limit and is not counted as stored; there is no limit for the site as a whole), all kept in memory since the service started; and the size of the service's wallet as `{ bytes, aliases }`, where `bytes` is the size of the encrypted wallet as its Keymaster exports it |
| `GET /admin/sessions` | The sessions the service holds, most recently used first, each as `{ id, did, started, used, current }`. `id` names the session and is not its cookie; `current` marks the admin's own |
| `DELETE /admin/sessions/:id` | Ends a session. Returns `{ self }`, which is `true` when it was the admin's own, whose cookie is then cleared. `404` for no such session |
| `GET /admin/blocklists` | `{ site, others }`. `site` is this site's own block list, `{ did, applied, members }`, or `null`; each member is `{ did, kind }`, where `kind` is `agent`, `asset` or `unknown`. `others` are the other configured lists, each as `{ did, owner, members }` with a member count, or with `error` where it cannot be read or is not a group |
| `POST /admin/blocklist` | Creates this site's block list, a group the service owns on `hyperswarm`, and returns `{ did, applied }`. `409` when the site already has one. Creation and member changes run one at a time, so of two requests made at once, one creates the list and the other gets `409` |
| `POST /admin/blocklist/members` | Adds `{ "did": "did:cid:…" }` to this site's block list. `400` for what is not a DID, a DID the node does not know, or the list itself; `404` when the site has no list of its own |
| `DELETE /admin/blocklist/members/:did` | Removes a DID from this site's block list |

Changing a group takes its owner's key, so the service changes only a list that
its own identity owns. This site's block list is the first list in
`ARCHON_MEMEPLEX_BLOCKLISTS` whose controller is the service's DID. Where none
is, an admin can create one: the service creates a group and keeps it under the
alias `blocklist` in its wallet. That list is not applied until an operator adds
its DID to `ARCHON_MEMEPLEX_BLOCKLISTS`, which the indexer reads too, and
restarts both; until then it can be changed and blocks nothing. The service
never applies a list that the indexer does not.

A change to the list takes effect as any change to a block list does: the
service reads its lists every minute, and the indexer reads a list again when
the group's DID is in the changes it polls.

### The registry for each kind

The admin chooses a registry for each kind of object (`post`, `paper`, `reply`,
`rating`, `tag`, `feed`, `collection`) from the permitted registries the node
supports, or none. The service keeps the choice in `registries.json` in its data
directory, beside its wallet, and a change applies to the next request: no other
service reads it. Without the file nothing is preferred. A file that cannot be
read as a choice stops the service at start.

A new object goes under the user's earliest grant in force on its kind's
registry whose scope allows the kind, and otherwise under their earliest grant
that allows the kind. A user with one grant still publishes everything it
allows. Edits, withdrawals, handovers and continuations are not affected: an
object is changed under the grant it is held under, and continued on its own
registry.

`GET /me` reports the choice as `preferred`, leaving out a registry the node
does not support. For a user with a grant in force it also reports, as
`missing`, the preferred registries on which they have no grant in force or
waiting to be anchored, with a `link` to a request for grants on those alone, and
as `awaiting` the preferred registries whose grant is waiting to be anchored.
`kinds` gives, as `{ <kind>: <grant DID> }`, the grant a new object of each kind
goes under now, by the rule above, and leaves out a kind none of their grants
allows.

The admin page shows the choice as a table, one row per kind, each with "No
preference" and the registries the node supports, and a registry chosen earlier
that the node no longer supports marked as such. For a user with several
grants, or on a site that prefers a registry for some kind, the settings page
lists under "New publications go under" the registry and grant each kind goes
under (`kinds`), marks the site's choice, says why a kind goes elsewhere (no
grant on the preferred registry, one waiting to be anchored, or one whose scope
does not allow the kind) or that no grant allows it, and shows the request for
the missing registries as a QR code and a link to open in the wallet.

## Finding publications

The pages find publications and authors through the
[indexer's views](../memeplex-indexer/README.md#finding-publications-and-authors):
by words, by a publication's own tag, everything recently published, and
authors by name. The service adds only the reader's feed: `/search`, `/tagged`,
`/recent` and `/authors` take `feed=` like `/timeline`, are open to a visitor
through a published feed, answer `404` for a DID that is neither one of the
user's feeds nor a published feed, and pass on the indexer's status and body,
including its `400` for a query it does not accept.

The pages:

- have a search box in the header. It opens `search?q=<words>`, which lists the
  publications that match every word and, beside them, the authors whose
  name does. Without words, `search` lists what was published most recently.
  Each list is newest first by creation, as a timeline is, so an edit does not
  move a publication up, and loads more on request;
- show an author found by name with their avatar, their name as text and their
  shortened DID, linked to their page, with a note that a name is only what an
  author calls themselves. Following is done from the author's page, not from
  the result;
- list the publications whose own tags include a tag at `t/<tag>`, and those
  to which one of the labellers read with applied the tag as a label, and link
  each tag a publication's author gave it there;
- read through the user's current feed, so that the feed's hidden authors are
  left out and its labels collapse what they mark, as on the timeline. A
  visitor reads through the site's feed where it names one, and otherwise the
  indexer with the site's labellers.

The service serves `search` and `t/<tag>` with a fixed title and description.
Neither the words searched for nor the tag is written into the page's head.

The indexer does not read the body of an article or a paper, list publications
by tags that others applied to them, or rank anything.

## Relations

A post or a paper may state its
[relation](../../plans/memeplex-1436.md#relations) to one version of another
publication: a translation of it, a correction, a retraction, one that uses it, or
part of it. `POST /objects` and `PUT /objects/:did` publish and edit `relations`
as any other field, and an edit without them removes them. `/relations/:did?feed=`
lists everyone's, through the reader's feed like `/boosts/:did`, and the service
serves `p/<DID>/related` with the publication's details, as it serves
`p/<DID>/boosts`.

The pages:

- show each relation a publication states in plain words with a link to what it
  names, such as "Translation of" or "Corrects" and the target's title: one line for
  each where the publication is open, and all on one line where it is listed or
  in a card. Where the version named is not the one the target shows now, it is
  "an earlier version of" the title, and the link opens that version. A
  "Part of" line is the exception: it names the collection and opens it as it
  is now, whichever of its versions the relation names, because membership
  follows the collection. On an open publication it is left out for a
  collection already shown under "In …";
- show on an open publication what its own author stated about it in other
  publications (the indexer's `related`): "Translations: …" and "Corrected in …",
  each linked, and a notice at the top, "The author retracted this", with a link
  to the retraction. The publication stays readable. Uses and parts are not shown
  there;
- count, under an open publication, what everyone states about it, and link the
  count to `p/<DID>/related`, which lists those publications newest first under a
  card of the publication, collapsed by hiding labels as anywhere else;
- offer in the menu of the user's own open publication, where they may publish
  posts, "Retract", which opens the post composer with a `retracts` relation to
  the version shown; the retraction's text is its reason. Other relations are
  added in the composer;
- list in the composer and the editor the relations what is written states, each
  with Remove, and add one from a link to a publication (`p/<DID>` on any site),
  a DID or an embed (`v:<versionId>`), with the relation chosen. A link or a DID
  names the version the indexer shows now; an embed names its own. A publication
  states 16 relations at most.

## Collections

A [collection](../../plans/memeplex-1436.md#collections) is a title, an optional
subtitle and summary, and a document of entries: members by DID (at their latest
version or fixed at one) and headings with entries under them. The service builds
and stores the document, as it does a published feed's, so a collection is
published, edited and withdrawn only through `/collections`; `POST /objects` and
`PUT /objects/:did` refuse one with `400`. A collection held by another site is
edited by continuing it, as any publication is. The reads through a feed pass on
the indexer's `contents`, `publishedIn` and, with `in`, `walk` with the feed's
moderation applied. An
author's collections are read from the indexer's `/collections?author=`, and a
collection is served at `p/<DID>` with its title and summary in the page's head.

A member counts as published in a collection only when the collection lists it
and the member states that it is `part-of` the collection.

The pages:

- show an open collection's title, subtitle, summary and author, and its contents
  as a tree: headings that fold what is under them and say how many members that
  is (all open in a collection of up to 100 members, and only the first heading on
  the way to the first member in a larger one), and members as unnumbered lines,
  in the order the collection gives. Each line leads with a date: the day the
  member's author gives for its first publication (`firstPublished`), said as
  theirs, beside the day it was anchored, or the day it was anchored alone. Then
  comes a link by the entry's title or the member's (or its short DID), the
  member's author where that is not the collection's, and under it the member's
  summary, or the excerpt and image the indexer gives for an article or paper. A
  member fixed at a version is opened at that version, one whose author has not
  marked it part of the collection is marked as not confirmed, and one that is not
  published is a short line. Responses work as on any publication;
- show, where the collection's document has `text`, that Markdown in place of the
  tree, rendered as an article's text is, with "All N entries" under it opening
  the tree. An embed of a member is shown as that member's line, from the
  contents the indexer gave, so it costs no read and is shown beyond the 20
  embeds a text otherwise shows; an embed of anything else is read as any embed
  is. What the collection holds, "In …", Previous and Next and the walk come from
  the entries alone;
- show on an open publication, in every version shown, each collection it is in
  as "In <title>", with Previous and Next where it has neighbours;
- open each member of an open collection's contents at `p/<DID>/in/<collection DID>`,
  as part of that collection, where the collection lists another collection, or as
  part of the collection the reader is walking where the collection itself was
  opened in a walk. A member of a collection that lists only publications opens at
  `p/<DID>`, because its "In" line already gives the same Previous and Next as a
  walk would. In a walk a publication shows "Reading
  <title>" above its collections, with Previous and Next from the indexer's
  `walk`: the walk goes into a collection listed in the one walked and out at its
  end, and both links keep to it. The collection walked is not listed again
  under "In";
- list an author's collections on their Collections tab, `a/<DID>/collections`;
- offer the user, where their grant allows `memeplex:collection`, "New collection"
  on their own Collections tab, and Edit and Withdraw on their own collection. The
  editor takes a title, subtitle, summary and relations, and entries: a member
  added by a link, a DID or an embed, and headings; each can be renamed, removed,
  moved up and down, indented and outdented within the depth limit, and a member
  follows its latest version or is fixed at the version the indexer shows. An
  optional Presentation field takes the Markdown `text`, with "Start from the
  default view", which writes it from the entries (a heading for each heading,
  at its depth, and an embed of each member at the version its entry fixes or the
  one the indexer shows), and warnings, which do not stop a save, naming members
  it does not embed and embeds that are not members. Every other edit of a
  collection, marking a member collection and "Add to collection…", keeps its
  `text`. The document's limits are checked before anything is sent;
- offer, for each of the user's own publications added in the editor, "Also mark
  it as part of this collection", which edits that publication with a `part-of`
  relation once the collection is saved, and say of anyone else's that it shows as
  published in the collection only once its author marks it part of it;
- offer "Add to collection…" in the menu of the user's own open publication, which
  adds it to the end of a collection of theirs and marks it part of it.

## Labels

A label is a word tag ("spam", "nsfw", "misleading") applied by a DID the user
trusts: a labeller. Any author can be one, with nothing more than a grant to a
client that publishes tags.

A site names its default labellers in `ARCHON_MEMEPOOL_LABELLERS`, which the
service writes into the head of every page it serves as `memepool:labellers`.
The service does nothing else with them. The pages:

- apply, for a signed-in user, the labellers and hiding labels of their current
  feed, which starts with the site's labellers and `spam` and `nsfw`. A visitor
  gets the site's list. A site that names a default feed (see
  [A site's default feed](#a-sites-default-feed)) uses its labellers instead,
  and the pages ignore `memepool:labellers`;
- ask the [indexer](../memeplex-indexer/README.md#6-labels) for the labels of
  those labellers on every read of publications (through the feed for a
  signed-in user), and read again when the list changes;
- collapse a publication with one of the hiding labels (`spam` or `nsfw` for a
  visitor) to one line that names the
  label and who applied it, with a Show button, wherever it is shown: in a list,
  in a thread, inside a boost or quote, and when it is opened by its link. A
  label the user applied, or one on the user's own publication, does not collapse
  it. Show is not remembered;
- show every other label next to the publication, with who applied it. It hides
  nothing. A label on a passage (see [Passages](#passages)) never collapses a
  publication: it is listed apart from the labels on the whole version, and in
  an open post it is shown at its passage;
- offer "Use their labels" and "Stop using their labels" on another author's
  page, which change the current feed, and list the feed's labellers on the
  feed's page, each with Remove and a note when it comes from the site.

## Passages

A reply, tag or rating can be about one passage of the version it responds to,
as `passage: { start, end, exact }` (the reference's "Passages"). The service
publishes the field as it is given and checks only its shape, as it checks any
object. The pages:

- check each passage against the target's source text, the body read from the
  node as bytes for an article or a paper and the `text` otherwise. A passage
  that does not hold is ignored, and its quote is never shown. Lists and
  notifications, which do not have the target's text, show nothing of a
  passage;
- show a reply whose passage holds with the quoted words above its text, as
  plain text, linked to its place in the post, and mark each passage that holds
  in the open post's rendered text. Clicking a mark outlines the replies on it
  and lists the tags and labels on it;
- place a response made on another version of the post where its quote occurs
  exactly once in the version shown, unless "Only responses to this version" is
  checked;
- offer "Reply to this", "Tag this" and, on a paper, "Review this" for text
  selected in the open post, by a user whose grant allows a reply or a tag, in a
  bar just under the last line of the selection. A selection that starts or
  ends in math, code or an embed takes in all of it.

## The indexer's and the node's reads

The pages read only from the service. Besides its own API, the service passes
two kinds of read on for them, under its own path, and passes each answer back
as it arrives:

- **`/memeplex/api/v1/...`** goes to the service's indexer
  (`ARCHON_MEMEPLEX_INDEXER_URL`): any `GET` or `HEAD` under its `/api/v1`, with
  the query. Nothing else of the indexer can be reached, and without an indexer
  the mount answers `501`.
- **`/node/api/v1/...`** goes to the service's Gatekeeper (`ARCHON_GATEKEEPER_URL`,
  a node's Gatekeeper or a remote Drawbridge), and only for the five reads the
  pages make: `ipfs/stream/:cid`, `ipfs/text/:cid`, `ipfs/data/:cid`,
  `versions/:versionId` and `did/:did`, with the query parameters `limit`,
  `type` and `filename`. Every other path answers `404`. These serve stored bytes
  on the site's origin, so every answer, errors included, has the stored-bytes
  headers (`X-Content-Type-Options: nosniff` and
  `Content-Security-Policy: sandbox; default-src 'none'`), and its type is one a
  stored byte may be served as, whatever the node sends.

Both are open to visitors, as the indexer's and the node's reads are. Only
`Range`, `If-Range` and `Accept` are sent on, so the session cookie and any
`Authorization` header stay with the service, and the upstream is asked for
`Accept-Encoding: identity`. Only `Content-Type`, `Content-Length`,
`Content-Range`, `Accept-Ranges`, `Content-Disposition`, `Cache-Control`, `ETag`
and `Last-Modified` come back; a `Content-Length` is dropped where the upstream
encoded the body anyway. A byte range is answered as the upstream answers it. A
write to either mount answers `405`, and an upstream that cannot be reached
`502`.

The pages find all three under the path they are served from: `<path>/api/v1`,
`<path>/memeplex/api/v1` and `<path>/node/api/v1`, where `<path>` is `/memepool`
behind a node's Drawbridge. So one build of the pages works wherever the service
serves them.

## Running it

Add `memepool` to `COMPOSE_PROFILES`, and `memeplex` for the indexer its readers
use, and set `ARCHON_MEMEPOOL_WALLET_PASSPHRASE`. The service listens on port 4237,
on the host's loopback address unless `ARCHON_MEMEPOOL_HOST_BIND` says otherwise.

| Setting | Default | Meaning |
|---|---|---|
| `ARCHON_MEMEPOOL_WALLET_PASSPHRASE` | none | Encrypts the service's wallet. The service does not start without it |
| `ARCHON_MEMEPOOL_PUBLIC_URL` | none | Where users reach the service, such as `https://node.example/memepool`. With it, a challenge names the service's callback and a wallet sends its answer straight back. Without it, a user copies the answer from the wallet to the page. At each start the service states this address on its own DID document as its site (the service entry `<did>#site` of type `Site`), which the wallets show where a grant to the service is shown; when the variable is empty, or is not an `https` address with a host name, the service removes the entry. Nothing is written when the document already says the same, and a write that fails is logged and does not stop the service |
| `ARCHON_MEMEPOOL_WALLET_URL` | none | The web wallet the site sends its users to, such as `https://wallet.example`. The service names it in the head of every page it serves, and the pages list it among the kinds of wallet on their page on getting one (`wallet`, beside the pages' own address) and offer a challenge and a grant request at it as `?challenge=` and `?grant=`. An `http` or `https` address: the service does not start with another. Without it, the pages name no wallet |
| `ARCHON_MEMEPOOL_FEATURED` | none | The authors whose posts the landing page shows, as DIDs separated by commas, such as `did:cid:…,did:cid:…`: the site's front page, which is its operator's choice. The service names them in the head of every page it serves, and the pages show those authors' posts, articles and papers to a visitor at the landing address, read from the indexer as any timeline is. At most 1000, which is what the indexer's timeline takes: the service does not start with more, with an entry that is no DID, or with one DID twice. Without it, the landing page shows no publications |
| `ARCHON_MEMEPOOL_LABELLERS` | none | The site's default labellers, as DIDs separated by commas. The service names them in the head of every page it serves, and the pages apply them along with each user's own changes. See [Labels](#labels). At most 1000, which is what the indexer takes: the service does not start with more, with an entry that is no DID, or with one DID twice |
| `ARCHON_MEMEPOOL_FEED` | none | The site's default feed, the DID of a published feed. The service names it in the head of every page it serves. The landing page shows the timeline through it, a visitor reads through it, and a new user's first feed includes it. When it is set, the pages ignore `ARCHON_MEMEPOOL_FEATURED` and `ARCHON_MEMEPOOL_LABELLERS`. See [A site's default feed](#a-sites-default-feed). The service does not start with a value that is not one DID |
| `ARCHON_MEMEPLEX_BLOCKLISTS` | none | Block lists the site applies, as group DIDs separated by commas. See [Block lists](#block-lists). The indexer reads the same setting |
| `ARCHON_MEMEPOOL_ADMINS` | none | The site's admins, as DIDs separated by commas. See [The admin page](#the-admin-page). The service does not start with an entry that is not a DID, or with one DID twice |
| `ARCHON_MEMEPLEX_INDEXER_URL` | *(from the profile)* | The node's Memeplex indexer, which the pages read through the service (see [The indexer's and the node's reads](#the-indexers-and-the-nodes-reads)). With it, the page at the address of a publication, a published feed (`f/<DID>`: its title and author) or an author says what is there, for whatever shows a link to it. The page names its own address and an image only where `ARCHON_MEMEPOOL_PUBLIC_URL` is set. The image is the first image asset the text embeds, in either form: for `v:<versionId>` the service asks the node for the DID with `resolveVersionId` |
| `ARCHON_MEMEPOOL_LIGHTNING_URL` | *(from the profile)* | The node's Lightning mediator, `http://lightning-mediator:4235` when the `lightning` profile is on. With it and `ARCHON_LIGHTNING_INVOICE_API_KEY`, readers can zap authors. See [Zaps](#zaps) |
| `ARCHON_LIGHTNING_INVOICE_API_KEY` | none | The key the mediator takes on its invoice route, shared with the mediator. Without it the site offers no zaps |
| `ARCHON_MEMEPOOL_ZAPS_PER_MINUTE` | `60` | Zap invoices given in a minute |
| `ARCHON_MEMEPOOL_PAGES_DIR` | `public` | The built [pages](../../../apps/memepool/README.md), which the service serves beside its API. The image carries them. Empty serves none |
| `ARCHON_MEMEPOOL_NAME` | `memepool` | The name of the service's identity, and the name it gives in a grant request |
| `ARCHON_MEMEPOOL_REGISTRY` | `hyperswarm` | The registry the service's own identity is created on. Not `local`: the service does not start with that setting, or with a wallet whose identity is on `local`, since such an identity can publish only on `local` |
| `ARCHON_MEMEPOOL_PORT` | `4237` | The host port |
| `ARCHON_MEMEPOOL_HOST_BIND` | `127.0.0.1` | The host address the port is bound to |
| `ARCHON_MEMEPOOL_CHALLENGES_PER_MINUTE` | `60` | Challenges issued in a minute |
| `ARCHON_MEMEPOOL_SESSION_HOURS` | `168` | How long a session lasts without being used. Each use moves its end on, up to `ARCHON_MEMEPOOL_SESSION_DAYS` |
| `ARCHON_MEMEPOOL_SESSION_DAYS` | `30` | How long a session lasts at most, however much it is used, and how long the session cookie lasts |
| `ARCHON_MEMEPOOL_TRUSTED_PROXIES` | `0` | Proxies in front of the service. With one or more, cookies are marked for HTTPS only when the last proxy says the request arrived over HTTPS |

### The service's key

The service is the DID in its wallet, `data/memepool/wallet.json`. The repository carries `data/memepool`, so that the directory belongs to whoever checked it out and the service, which runs as that user, can write to it. If it is missing when the container starts, Docker creates it as root and the service cannot make its wallet: create it first, owned by `ARCHON_UID`. Every grant a
user has made names that DID. On a first start the service makes the wallet and the
identity, and says so in its log.

**Back the wallet up, with its passphrase.** A service started without them is a new
client, with a new DID, that nobody has granted: what it published before stays
attributed, and every user has to grant it again before it can publish for them.

### Through Drawbridge

With the `memepool` profile, Drawbridge offers the service at `<node>/memepool`:
its pages are at `<node>/memepool/` and its API at `<node>/memepool/api/v1`. Drawbridge sets the service's cookies for
`/memepool`, so a browser sends them to Memepool and to nothing else on the node's
host, and it limits how often one source reads and writes (see the
[Drawbridge](../drawbridge/README.md) rate limits).

When the node is served over HTTPS, by a proxy that ends TLS in front of
Drawbridge and sends `X-Forwarded-Proto`, set `ARCHON_MEMEPOOL_TRUSTED_PROXIES=1`.
The service then marks its cookies `Secure`, so that a browser never sends them
over plain HTTP.


## Running Memepool without a node

A Memepool site does not need an Archon node of its own. It can run just the
Memepool service and its Memeplex indexer, and use a remote node's Drawbridge,
such as `https://4tress.org`, for everything else. The service keeps its key in
its own wallet, so no Keymaster runs on the host either.

[`docker/memepool-host/docker-compose.yml`](../../../docker/memepool-host/docker-compose.yml)
runs the two containers from the published images. On the host:

```sh
mkdir memepool && cd memepool
# copy docker-compose.yml and sample.env from docker/memepool-host
cp sample.env .env    # set the first three settings
mkdir -p data/memepool
docker compose up -d
```

Create `data/memepool` before the first start, as the user `ARCHON_UID` and
`ARCHON_GID` name (1000 by default). Otherwise Docker creates it owned by root,
and the service cannot write its wallet there.

- **`ARCHON_REMOTE_DRAWBRIDGE_URL`**: the remote node's Drawbridge, as an
  `https` address. Both containers use it as their Gatekeeper.
- **`ARCHON_MEMEPOOL_WALLET_PASSPHRASE`**: encrypts the service's wallet.
- **`ARCHON_MEMEPOOL_PUBLIC_URL`**: where users reach the site.

Compose refuses to start without the first two. The other Memepool settings are
the same as on a node. `ARCHON_MEMEPOOL_IMAGE_TAG` picks the release (`latest`
by default). The images must be from a release that includes the service's
reads of the indexer and the node (see
[The indexer's and the node's reads](#the-indexers-and-the-nodes-reads)).

The service listens on `127.0.0.1:4237`. The indexer publishes no port: only
the service reads it, on the Compose network.

### Limits for operators

- **L402.** The remote node's Drawbridge must run with L402 disabled
  (`ARCHON_DRAWBRIDGE_L402_ENABLED` unset or `false`, the default). With it
  enabled, most of the routes the two services call are paid, and neither
  service pays.
- **TLS and rate limits.** On a node, Drawbridge ends TLS in front of the
  service and limits how often each address reads and writes. A Memepool host
  has no Drawbridge, so put the service behind a reverse proxy of your own, for
  TLS and any limits. `ARCHON_MEMEPOOL_TRUSTED_PROXIES` is the number of proxies
  in front of the service (`1` by default on a host), so that its cookies are
  marked for HTTPS only.
- **The service's wallet.** The service creates its wallet and identity in
  `data/memepool` beside the Compose file at its first start. Every user's grant
  names that identity's DID, so back up `data/memepool/wallet.json` and the
  passphrase together: if either is lost, the site gets a new DID and every user
  has to grant it again. The key never leaves the host.
- **Content.** What the service stores (article bodies, images, files, feed
  documents and vaults) is added and pinned on the remote node, and stays there.
  The remote node's upload and download limits apply (10 MB by default).
- **Writes.** Every write is an operation on the remote node. When the node's
  queue for a registry is full, it answers `503`, which the service passes on.
- **Indexer start.** The indexer builds its index at each start, by reading
  every Memeplex DID, its versions and its article bodies from the remote node
  over the network. The site's views answer only once it has read them.
- **Bandwidth.** The pages' reads of bodies, images, recordings and PDFs pass
  through the service on their way from the remote node.
- **Versions.** The remote node must serve every route the two services use,
  including `/changes`, `/dids/versions` and `/versions/:versionId`. A node
  running the same release as the images, or a later one, does.
- **Zaps.** Zaps need a Lightning mediator's invoice route, which only a node's
  own mediator offers, so a site on a host without a node offers no zaps. The
  service logs this at start.
- **Block lists.** The site's block lists (`ARCHON_MEMEPLEX_BLOCKLISTS`) apply
  to what the site shows and publishes. The remote node's do not.
