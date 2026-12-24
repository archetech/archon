# Memeplex Indexer

Serves what has been published under [Memeplex](../../plans/memeplex-1436.md): publications, timelines, threads, ratings and tags. It reads a Gatekeeper and nothing else, applies Memeplex's rules to what the Gatekeeper resolves, and holds the result in memory.

The [Memeplex white paper](../../MEMEPLEX-WHITEPAPER.md) explains the protocol the indexer applies.

A client reads publication state from an indexer it runs or chooses, as it reads DIDs from a Gatekeeper it trusts. Anyone can run one over the same Gatekeeper and compare: an index built from nothing equals one that has been kept up to date.

## 1. Running it

It is optional and off by default. Add `memeplex` to `COMPOSE_PROFILES`:

```
COMPOSE_PROFILES=hyperswarm,drawbridge,memeplex
```

With `drawbridge` also listed, the node offers the index publicly at `<node>/memeplex/api/v1/...` and `GET /api/v1/capabilities` reports `memeplex: true`. Without `memeplex`, the capability is `false` and the route answers 501.

The service has no volume and no database. At each start it reads the Memeplex objects and grants the Gatekeeper has and the DIDs they name, then follows the Gatekeeper's changes, and reads every other DID in the background.

| Setting | Default | Meaning |
| --- | --- | --- |
| `ARCHON_MEMEPLEX_INDEXER_PORT` | `4233` | Port the service listens on. |
| `ARCHON_MEMEPLEX_INDEXER_HOST_BIND` | `127.0.0.1` | Host interface the port is published on. Expose the index through Drawbridge, not directly. |
| `ARCHON_MEMEPLEX_INDEXER_POLL_INTERVAL` | `5` | Seconds between polls of the Gatekeeper's changes. |
| `ARCHON_MEMEPLEX_INDEXER_GATEKEEPER_TIMEOUT` | `120` | Seconds a request to the Gatekeeper may take. |
| `ARCHON_MEMEPLEX_BLOCKLISTS` | none | Block lists the site applies, as group DIDs separated by commas. See [Block lists](#5-block-lists). The Memepool service reads the same setting. |
| `ARCHON_GATEKEEPER_URL` | `http://gatekeeper:4224` | The Gatekeeper to read. Set by the compose file. |
| `ARCHON_MEMEPLEX_INDEXER_URL` | *(from the profile)* | Read by Drawbridge. Set it only to offer an indexer on another host. |

## 2. How it follows a Gatekeeper

1. It notes where the Gatekeeper's changes stand (`GET /api/v1/changes`).
2. It asks for the DIDs whose current data is a Memeplex object or a grant (`POST /api/v1/query` with `{ "$.*": { "$in": ["memeplex", "memeplexGrant"] } }`) and reads every version of each (`POST /api/v1/dids/versions`).
3. It reads the DIDs those versions name that it has not read: the grants they are published under, the objects they continue, their targets, the targets of their relations, and their authors, whose names a search of authors reads. It repeats this with the DIDs the new versions name, up to 8 times, until nothing new is named. This finds a withdrawn object or a revoked grant that something read names, although its current data is empty.
4. The index is ready. Every poll, it asks for the DIDs changed since the last one it took in, and reads their versions again.
5. In the background, a scan lists every DID (`POST /api/v1/dids`) and reads every version of each, while polls go on. This finds what step 3 cannot: a withdrawn object or a revoked grant that nothing names, such as a withdrawn reply, or a withdrawn continuation that withdraws a publication held elsewhere. Until the scan finishes, such an object is missing, so a thread has no tombstone for a withdrawn reply, and a publication that was withdrawn by continuing it shows its last version before the continuation. The name of an author who first publishes after the start is also read by the scan, unless the author's DID changes before then. A scan that fails starts again after the next poll.
6. When the Gatekeeper reports a different epoch, which it does after it restarts, the indexer notes where the new run's changes stand, lists every DID and reads every version of each, and then follows the changes from there. The index stays ready and keeps answering from what it holds while it does.

Versions are read in batches of 100 DIDs, 4 requests at a time.

A poll and the scan can read the same DID. A poll's read is always kept: the scan does not hand the index a DID that a poll or a rebuild has written since the scan asked for it, because what the scan read may be older. A poll's own read is never left behind, since whatever changes after the poll listed its changes is in the next poll's changes.

Until step 3 has finished once, `GET /api/v1/ready` is `false` and every view answers 503: an index that is partly filled would report as unpublished what it has not read yet. The container is healthy as soon as it is listening.

What a version of a DID is, and where it was anchored, is the Gatekeeper's to say. The indexer needs a Gatekeeper that has both routes above, in either implementation.

## 3. API

All routes return JSON. They are `GET` routes; the reads that take lists are also offered as `POST` (see [Lists in a request body](#lists-in-a-request-body)). A publication is the result of attribution for one object: its `state` (`published` or `withdrawn`), its `did`, the object as shown (`memeplex`), and the outcome of each of its versions. A published article (a post with a title) or paper whose body has been read also has `preview`, which a list shows in place of the body: `{ excerpt?, image? }`. `excerpt` is up to 280 characters of plain text from the top of the body, with the Markdown taken out (headings, emphasis, links reduced to their words, images, code, HTML and math), a first heading that repeats the title skipped, and a longer text cut at a word boundary and ended with "…". `image` is the first embed in the body that names a version, outside code: `{ did, version, words }` for `![words](<did>?versionId=<version>)` and `{ version, words }` for `![words](v:<version>)`. It is an embed and nothing more: a client checks that it is an image asset before it shows it. There is no `preview` before the body is read, for a body that could not be read, or for a body with neither text nor an embed. Every read that returns an article or paper returns its `preview`. A short post has one only as a member of a collection's `contents` (see [Collections](#collections)). A `GET` and its `POST` return the same previews.

| Path | Returns |
| --- | --- |
| `/api/v1/ready` | `true` once the index has read the Memeplex objects and grants the node has data for, and the DIDs they name. |
| `/api/v1/version` | `{ version, commit }`. |
| `/api/v1/status` | `{ ready, dids, publications, bodies: { referenced, read, failed }, documents: { referenced, read, failed }, lastPoll, lastRebuild, scanning, lastScan }`. `scanning` is whether the scan that reads every DID after a start is running, and `lastScan` when it last finished; `lastRebuild` is when every DID was last read because the Gatekeeper restarted. `documents` counts the documents of published collections, those read that follow the rules, and those that could not be read or used. |
| `/api/v1/publications/:did` | The publication of an object. 404 when it has no attributed version. A publication continued across objects is a chain: the DID of any object in it gives the publication, whose `did` is the chain's first object, `chain` lists its objects, first to head, and `head` is the object that holds the version shown; each version carries the `did` of its object. A continuation that is not part of its original's publication answers 404 with `continuation` saying why (`original`, `version`, `identity`, `registry`, `position` or `not-successor`). With `?versionId=`, the object as it was at that version, which is what a response to it cites: `current` is that version and `memeplex` what it said, with the object's own `state`. For a version of an object in a chain, `state` is that object's own, as it is attributed alone, and `did`, `chain` and `head` name the publication it is part of. A version that is not in the history, is not attributed, or is the deletion answers 404 with `reason: "no-revision"`, and never with another version. With or without `versionId`, `related` lists the relations stated about the publication by published posts, papers and collections of its own author, newest first by when each stating publication's creation was anchored: `[{ relation, did, targetVersion }]`, where `did` is the stating publication and `targetVersion` the version of this publication it names. A relation stated by anyone else is listed by `/api/v1/relations/:did` only. With or without `versionId`, `publishedIn` lists the collections the publication is published in (see [Collections](#collections)). With `?in=` and the DID of a collection, `walk` gives the publication's neighbours when that collection and the collections in it are read depth first, where the walk reaches it; an `in` that is not a DID answers 400. Without `versionId`, a collection whose document has been read and follows the rules has `contents`, and `presentation` where its document has `text`. |
| `/api/v1/timeline?author=<did>&author=…&kind=&titled=&limit=&offset=` | `{ total, publications }`: the posts, papers and replies of up to 1000 authors that are published, newest first. With `kind` parameters, only those kinds among `post`, `paper` and `reply`: an author's posts without the replies, or the replies alone. A boost is a post. With `titled=true`, of the posts only those with a title, which are articles; with `titled=false`, only those without. `limit` is 1 to 500, default 50. |
| `/api/v1/activity?author=<did>&kind=&limit=&offset=` | `{ total, publications }`: what other people did to one author's publications, newest first. That is every published object by someone else whose target is one of the author's objects (replies, boosts, quote posts, tags and ratings), every published paper by someone else that lists the author in `authors`, and every published post, paper and reply by someone else whose version shown lists the author in `mentions`. Each is listed at its creation, except one listed only for a mention that began after its creation, which is listed when the mention began and has `mentionedAt`, that time: when the first was anchored of the attributed versions, up to the version shown, that all mention the author. Withdrawn objects are left out. With `kind` parameters, only those kinds among `post`, `paper`, `reply`, `rating` and `tag`. `limit` is 1 to 500, default 50. |
| `/api/v1/feeds?author=<did>&limit=&offset=` | `{ total, publications }`: the feeds one author has published, newest first. Withdrawn feeds are left out. A feed is in no timeline, activity list or thread, so this is the only list it is in; `/api/v1/publications/:did` serves one like any object. `limit` is 1 to 500, default 50. |
| `/api/v1/collections?author=<did>&limit=&offset=` | `{ total, publications }`: the collections one author has published, newest first. Withdrawn collections are left out. A collection is in no timeline, activity list, thread or search. `limit` is 1 to 500, default 50. |
| `/api/v1/pinned?author=<did>&limit=&offset=` | `{ total, publications }`: the publications one author pinned to their profile, newest pin first by when the tag was anchored. A pin is a published `tag` with the value `pinned` by the author on a publication of theirs that is published: a post, paper, reply, feed or collection. Anyone else's `pinned` tag pins nothing. A pin names a version, as any tag does, and the publication is given as it is now; a pin on any object of a chain pins the chain's publication, and a publication pinned twice is listed once. Each publication has `pin`, `{ did, head, grant, version }`: the tag that pins it, which its author withdraws to unpin it, as `applied` in `/api/v1/tags/:did` gives a tag. A blocked or hidden publication is left out, and so is a blocked pin. `limit` is 1 to 500, default 50. |
| `/api/v1/threads/:did` | The replies to an object and the replies to those, as a flat list in reading order, each with its `depth`. A withdrawn reply stays as a tombstone. A blocked reply, or a reply by an author in `hides`, is left out along with every reply under it. The DID of any object of a chain gives the responses to every object in it, here and in the four routes below. |
| `/api/v1/boosts/:did` | The posts that name the object as their target. |
| `/api/v1/ratings/:did` | `{ ratings, mean }`: the rating that counts for each author, and their mean on the scale from 0 to 1. |
| `/api/v1/tags/:did` | `[{ tag, authors, applied }]`: each tag others have applied, with who applied it. `applied` is each object that applies it, `{ did, head, author, grant, version }`, which is what its author withdraws to take the tag away; `version` is the version of the object it was put on, and `grant` is the grant the tag is held under at the version shown, absent for one its author holds under their own key. `passage` is given only for a tag on a passage, as the tag published it. `head` is given only for a tag continued across objects: `did` is then the chain's first object, and `head` the object that holds the version shown, which is the one to withdraw under `grant`. A boost, rating or any other publication a view returns names its head the same way, as `head` beside `chain`. |
| `/api/v1/responses?did=…` | What was made of each of 1 to 100 objects, for a list that shows them, in one read: `{ <did>: { boosts, tags, replies } }`, with `did` given once for each object. `boosts` and `tags` are as `/boosts/:did` and `/tags/:did` give them, and `replies` is how many published replies the object's thread holds, replies to replies among them. An object with no publication has none of them. |
| `/api/v1/revisions?did=…&versionId=…` | Several objects, each as it was at one version, for the cards of a page, in one read: `did` and `versionId` given once for each, paired in order, 1 to 50 pairs. The answer is an array in the order asked, each entry `{ did, versionId, status, body }`, where `status` and `body` are exactly what `/api/v1/publications/:did?versionId=` with the same lists answers. |
| `/api/v1/relations/:did?relation=&limit=&offset=` | `{ total, publications }`: the published posts, papers and collections, by any author, whose version shown states a relation to the object or to any object of its chain, newest first by when their creation was anchored. Each publication carries `stated`, `[{ relation, targetVersion }]`: the relations it states to this object. With `relation` (`translation-of`, `corrects`, `retracts`, `uses` or `part-of`), only the publications that state that relation, each with only those entries; another value answers 400. `limit` is 1 to 500, default 50. |
| `/api/v1/coauthors/:did` | For a paper, how each listed coauthor stands towards the revision shown: `confirmed`, `confirmed-other` or `listed`. |
| `/api/v1/grants?user=<did>` | `[{ did, grant }]`: every grant one user created, to any client, by DID, each as the verifier reads it (`status`, `client`, `registry`, its scopes and where it `ended`), pending, ended and deleted ones included. A grant's data names its client and not its user, so a search of the node cannot find a user's grants; a client that moves a user's objects to another client of theirs finds that client's grant here. |
| `/api/v1/search?q=&kind=&titled=&limit=&offset=` | `{ total, publications }`: the published posts and papers whose text matches every word of `q`. See [Finding publications and authors](#finding-publications-and-authors). |
| `/api/v1/tagged?tag=&kind=&titled=&limit=&offset=` | `{ total, publications }`: the published posts and papers whose own `tags` include `tag`, and with `labellers`, those to which one of the labellers applied `tag` as a label. |
| `/api/v1/recent?kind=&titled=&limit=&offset=` | `{ total, publications }`: every published post and paper. |
| `/api/v1/authors?q=&limit=&offset=` | `{ total, authors }`: the authors whose name matches every word of `q`, each `{ did, name, publications, latest }`. |
| `/metrics` | Prometheus exposition. Not reachable through Drawbridge. |

An object with no attributed version appears in no view: a claim is not a publication.

`/api/v1/publications/:did` (with or without `versionId`), `/api/v1/revisions`, `/api/v1/timeline`, `/api/v1/activity`, `/api/v1/pinned`, `/api/v1/threads/:did`, `/api/v1/relations/:did`, `/api/v1/search`, `/api/v1/tagged` and `/api/v1/recent` also take `labellers=<did>,<did>,…` and `hideLabels=<label>,<label>,…`. See [Labels](#6-labels).

Those reads, and `/api/v1/boosts/:did`, `/api/v1/ratings/:did`, `/api/v1/tags/:did`, `/api/v1/responses` and `/api/v1/authors`, also take `hides=<did>,<did>,…`: authors whose publications the read leaves out.

- A timeline, activity list, list of pins or boost list does not include them, and their ratings and tags are not counted.
- A relation one of them states is in neither `related` nor `/api/v1/relations/:did`. The same holds for a relation stated by a blocked publication.
- A member of a collection by one of them, or a blocked one, is left out of `contents`, and a collection by one of them, or a blocked one, is in no `publishedIn`.
- A reply by one of them is left out of a thread along with every reply under it, and an object by one of them has no thread.
- `/api/v1/publications/:did` answers 404 for a publication by one of them, with or without `versionId`, as it does for a blocked one.
- Their tags are not labels.
- `/api/v1/authors` does not list them.

The site's block lists are applied first, so `hides` can only narrow what a read returns. Unlike the block lists, `hides` is part of each request and is not kept by the indexer.

`labellers` and `hides` are each up to 1000 DIDs, and `hideLabels` up to 100 labels, in one parameter separated by commas. A value that is empty, has an empty entry, holds something that is not a DID (for `labellers` and `hides`), holds more than its maximum, or is given twice answers 400.

Without `labellers`, `hides` and `hideLabels`, every response is exactly what it was before these parameters existed. `/api/v1/coauthors/:did` takes none of them.

### Lists in a request body

A query is limited by the length of a URL, so the reads that take lists are also offered as `POST` to the same path, with a JSON object as the body (up to 10 MB, the same as Drawbridge's limit). A `POST` gives the same answer as the `GET` with the same parameters.

| Field | Query equivalent |
| --- | --- |
| `authors` | an array of DIDs: the `author` parameters of `/timeline`, or the one of `/activity` or `/pinned` |
| `labellers`, `hides` | arrays of DIDs, of any length |
| `hideLabels` | an array of labels, of any length |
| `kind` | an array of kinds |
| `limit`, `offset` | numbers |
| `titled` | `true` or `false` |
| `versionId` | a string |
| `q`, `tag`, `relation` | strings |
| `dids` | an array of DIDs: the `did` parameters of `/responses`, 1 to 100, or of `/revisions`, 1 to 50 |
| `versions` | an array of version IDs: the `versionId` parameters of `/revisions`, one for each of `dids` |

A body that is not a JSON object, or a field of the wrong type, answers 400; a count is a number in a body, not a string. A request whose content type is not `application/json` answers 415, since its lists would otherwise be dropped unread. Drawbridge's public mount of the indexer answers 405 to a `POST`: these requests are for services on the node's internal network, such as Memepool.

### Finding publications and authors

`/search`, `/tagged` and `/recent` list posts and papers, never replies, ratings, tags or feeds. A boost (a post that names a target and has no text or content of its own) is left out; a quote post is included. Only publications whose state is `published` are listed, so a withdrawn object is not. Each lists newest first by when the creation was anchored, and two anchored at the same time by DID, as `/timeline` does. An edit does not move a publication up. Nothing is ranked, and a claimed `firstPublished` date is never used for ordering. Each takes `kind` (among `post` and `paper`), `titled`, `limit` and `offset` as `/timeline` does, and `labellers`, `hides` and `hideLabels`. Each lists at most 1,000 publications, the newest that match: `total` counts at most 1,000, and where more match the answer has `capped: true`.

Text is matched by words. `q` is normalized (NFKC), lower-cased, and split into words at every character that is not a letter, a mark or a number. It may be at most 200 characters and have 1 to 8 words; anything else answers 400. A publication matches when each query word begins some word of its text, normalized and split the same way: its `title`, `subtitle`, `summary`, `text`, its own `tags`, and for an article (a post with a title) or a paper, its body, at the version it shows. So `anchor` finds `anchoring`, and `art` does not find `party`. Text in a script written without spaces between words (Han, Hiragana, Katakana, Thai, Lao, Khmer, Myanmar) is not split into words, so a query word that contains a character of one of those scripts matches anywhere in the text.

The body of an article or a paper is the text at its `content` CID, which the indexer reads from its Gatekeeper's IPFS text route, asking for at most 256 KB. A body that is larger, or that the node cannot provide, is not searched; the rest of the publication still is, and the body is read again when the publication changes. A paper's `pdf` and `source` files are not read. Bodies are read in the background, a few at a time, after the index is filled and as changes arrive, so `/ready` does not wait for them and a search covers the bodies read so far; `/status` reports how many bodies publications refer to, how many have been read, and how many could not be. Each body is read once for its CID and kept only as its distinct words and the start of its text that `preview` is made from, so an edit that keeps the body reads nothing, and a body no publication refers to any more is dropped.

`/tagged` compares `tag` with each publication's own `tags` exactly as they were published, with no change of case or normalization. `tag` is 1 to 64 characters. With `labellers`, it also lists each publication to which one of those labellers applied `tag` as a label: the same tags that the publication's `labels` report (a word tag on the version shown, published and not withdrawn, from a labeller who is not blocked or in `hides`). A publication is listed once, whichever way it qualifies. A tag object applied by anyone not in `labellers` does not put a publication in this list, since anyone can apply any tag to anything.

What a `/search`, `/tagged` or `/recent` request costs depends on what it matches, not on how many publications the index holds. The indexer keeps an index from each word of the publications' text and bodies to the publications that contain it, and looks up the query word with the fewest publications; each of those is still tested against the whole query, so the index changes no answer. `/tagged` reads an index of own tags and the tag objects of each labeller it is given, and `/recent` reads posts, articles and papers separately. Publications that changed since the index was last updated are tested one by one; once more than 2,000 have changed, they are taken into the index after the change that took the count past that, never during a request. On 100,000 posts of about 150 words each, a search that matches nothing takes well under a millisecond, and one that matches many publications a few milliseconds; the index takes about 70 MB more memory, and filing the posts about twice the CPU time.

`/authors` finds authors by the name an agent gives itself in its DID document's data (`didDocumentData.name`) at its latest version. A name is a claim: anyone can give any name, so a result always comes with the DID. The name has every run of control characters and spaces replaced by one space and is cut to 64 characters, as Memepool shows it. An asset, a deleted agent, an agent with no name, and an agent with no published post, paper or reply are not listed. The indexer reads the history of every object's author when it starts, every agent's history when it scans or rebuilds, and an agent's history whenever its DID is in the changes it polls, so a name it gives follows the agent's document without any extra request. Each result has the number of its author's published posts, papers and replies (boosts are not counted) and `latest`, when the creation of the newest one was anchored, and results are listed newest first by that time. A name matches as a publication's text does. `/authors` takes `hides`, and no `labellers` or `hideLabels`. A blocked author is not listed, and blocked publications are not counted.

### Collections

A collection's object refers to a JSON document that holds its contents, `{ "collection": 1, "entries": [...], "text"?: "..." }`, each entry `{ did?, version?, title?, entries? }` (see the reference's [Collections](../../plans/memeplex-reference-1436.md#collections)). The indexer reads the document of each published collection from its Gatekeeper's IPFS text route, asking for at most 1,000,000 bytes, in the background as it reads bodies, and keeps each by its CID. A document that is larger, that the node cannot provide, that is not JSON, or that breaks a rule (more than 4 deep, more than 2,000 entries, an entry that is neither a member nor a heading with a title and entries under it, a `version` without a `did`, a title longer than 300 characters, a `text` that is not a string) is not used, and the collection has no `contents`. It is read again when the collection changes. Fields the rules do not name are ignored and not returned.

`/api/v1/publications/:did` of a collection, without `versionId`, has `contents`: the entries in the document's order, each `{ did?, version?, title?, publication?, omitted?, confirmed?, entries? }`. `publication` is the member as the entry means it, at `version` where the entry names one and at its version shown otherwise, given only where that is attributed and published. `confirmed` is `true` where the member's version shown states `part-of` any object of the collection's chain. A member that is blocked or by an author in `hides` is left out; its entry stays, as a heading without `did` and `version`, only when entries are under it. With `labellers`, each member has `labels` as the collection does. A member that is a short post (a post with no body to read) has `preview` too, made from its `text` as an article's is made from its body, so that a list of the contents can show the image it embeds; no other read gives a short post a `preview`, since a list of posts shows the text itself. Members are given their publications in reading order until the next would take the members' publications past 8,000,000 bytes of JSON; every later member has `omitted: true` in place of `publication`. A collection of ordinary members, about 2 KB each, fits whole even at 2,000 entries. Where the document has `text`, the response also has `presentation`, that Markdown as written; it changes nothing in `contents`, `publishedIn` or `walk`, which are read from the entries alone.

A publication is published in a collection only where both sides say so: the collection's document lists any object of the publication's chain, and the publication's version shown states `part-of` any object of the collection's chain. `/api/v1/publications/:did` of any publication has `publishedIn`, the collections it is published in, newest first: `[{ did, title, previous?, previousVersion?, previousTitle?, next?, nextVersion?, nextTitle? }]`, where `previous` and `next` are the confirmed members on either side of it in reading order (each entry before the entries under it), `previousVersion` and `nextVersion` the version the neighbour's entry names, where it names one, and `previousTitle` and `nextTitle` the title the neighbour's entry gives, where it gives one. A blocked collection, or one by an author in `hides`, is left out.

A reader can also walk one collection and the collections in it. `/api/v1/publications/:did?in=<collection DID>` (in a POST body, `in`) has `walk`, of the same shape as an entry of `publishedIn`, with `did` and `title` the collection walked, and each neighbour's title from the entry where the walk first reaches it. The walk reads each confirmed member of that collection in reading order, and where a member is itself a published collection, follows it with its own confirmed members, read the same way: the contents of a nested collection are always its current ones, even where its entry names a version. Each publication is taken once, where the walk first reaches it, so collections that list each other end, and no more than 8 collections are entered one inside another, the walked one included. Once 20,000 entries of contents have been read, the walk enters no further collection. There is no `walk` where `in` is not a published collection, or the walk does not reach the publication, and block lists and `hides` leave out a member and everything the walk would have reached through it. A collection is in no timeline, activity list, thread or search; `/api/v1/collections?author=` lists an author's.

### Passages

A response may name the passage of its target it is about, as `passage: { start, end, exact }` (see the reference's [Passages](../../plans/memeplex-reference-1436.md#passages)). Every view returns it as published, in the response's `memeplex` fields, and `/api/v1/tags/:did` gives it on each object that applies a tag. The indexer checks only its shape, as validation does. It does not keep the text of a target and does not check a passage against it, so a passage it returns may name text the target does not have: a reader that shows one checks it first, and treats one that does not hold as a response on the whole version.

## 4. Metrics

- `service_version_info{version, commit}`
- `memeplex_indexer_dids`: DIDs the index holds.
- `memeplex_indexer_publications`: objects with an attributed version.
- `memeplex_indexer_sync_duration_seconds`: time for a poll to bring the index up to date.
- `memeplex_indexer_sync_errors_total`: polls that failed. A poll that fails is tried again at the next interval.

## 5. Block lists

A site can stop its indexer from showing content by applying block lists. A block list is an Archon group, created and edited with the Keymaster group commands (`create-group`, `add-group-member`, `remove-group-member`) from the CLI or a wallet. Its members are author DIDs and object DIDs. Set `ARCHON_MEMEPLEX_BLOCKLISTS` to the group DIDs to apply, separated by commas. A list can be one that someone else maintains.

An object is blocked when its DID or its author's DID is a member of any list. A blocked object is left out of every view:

- it is not in a timeline, activity list, feed list, boost list, coauthor view, search, tag list or recent list, and a blocked tag or rating is not counted;
- a blocked author is not in `/api/v1/authors`;
- `/api/v1/publications/:did` answers 404 for it, with or without `versionId`;
- a blocked reply is left out of a thread along with every reply under it, and a blocked object has no thread.

Responses by other authors to a blocked object are not blocked themselves.

The filter is applied when a view is built. The index still holds every version, so removing a DID from a list restores its content without a rebuild.

The indexer reads each list from the Gatekeeper at start, and again whenever the group's DID appears in the changes it polls. A list that cannot be read, or whose DID is not a group, blocks nothing; the indexer logs it and tries again at every poll. A list that fails to read after an earlier successful read keeps the members of that read. Members that are themselves groups are not expanded.

Blocking does not remove anything from the node: the Gatekeeper still resolves a blocked DID and IPFS still serves its content.

## 6. Labels

A label is a word tag applied by a DID the reader trusts. With `labellers`, every publication a view returns (each reply's publication, in a thread) has a `labels` field: `[{ tag, author, passage?, hides? }]`, the tags those DIDs applied to the version the publication shows (`current`), one entry per tag, author and passage, sorted by tag, then author, then passage, with a label on the whole version first. `passage` is given for a tag on a passage, as the tag published it. Only tags that are published and not withdrawn count, and only words: a tag whose value is a single emoji, or that has an `image` (a custom emoji), is a reaction and is never a label. A publication with no labels has `labels: []`.

With `hideLabels` as well, each label whose tag is one of those labels has `hides: true`, and the other labels have no `hides` field. A label with a `passage` never has `hides`, because hiding labels act on the whole version; a reader shows it on its passage. A reader collapses a publication that has a marked label. The indexer does not know who is reading, so whether to make an exception (for the reader's own publication, or a label the reader applied) is for the reader. Without `hideLabels` no label is marked, and without `labellers` `hideLabels` has no effect.

Without `labellers`, every response is exactly what it is without this feature: no publication has a `labels` field.

Labels are computed when a view is built, from the versions the index holds, like every other view. A labeller that a block list names is blocked like any author, so its tags are not labels either.

Asking with `labellers` tells the indexer whose labels the reader applies, as asking for a timeline tells it whom the reader follows.
