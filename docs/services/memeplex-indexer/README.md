# Memeplex Indexer

Serves what has been published under [Memeplex](../../plans/memeplex-1436.md): publications, timelines, threads, ratings and tags. It reads a Gatekeeper and nothing else, applies Memeplex's rules to what the Gatekeeper resolves, and holds the result in memory.

A client reads publication state from an indexer it runs or chooses, as it reads DIDs from a Gatekeeper it trusts. Anyone can run one over the same Gatekeeper and compare: an index built from nothing equals one that has been kept up to date.

## 1. Running it

It is optional and off by default. Add `memeplex` to `COMPOSE_PROFILES`:

```
COMPOSE_PROFILES=hyperswarm,drawbridge,memeplex
```

With `drawbridge` also listed, the node offers the index publicly at `<node>/memeplex/api/v1/...` and `GET /api/v1/capabilities` reports `memeplex: true`. Without `memeplex`, the capability is `false` and the route answers 501.

The service has no volume and no database. At each start it reads every DID the Gatekeeper has, then follows the Gatekeeper's changes.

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
2. It lists every DID (`POST /api/v1/dids`) and reads every version of each (`POST /api/v1/dids/versions`), keeping those that are Memeplex objects or grants.
3. Every poll, it asks for the DIDs changed since the last one it took in, and reads their versions again.
4. When the Gatekeeper reports a different epoch, which it does after it restarts, the indexer goes back to step 1.

Until step 2 has finished once, `GET /api/v1/ready` is `false` and every view answers 503: an index that is partly filled would report as unpublished what it has not read yet. On a node with many DIDs the first read takes a while, and the container is healthy as soon as it is listening.

What a version of a DID is, and where it was anchored, is the Gatekeeper's to say. The indexer needs a Gatekeeper that has both routes above, in either implementation.

## 3. API

All routes are `GET` and return JSON. A publication is the result of attribution for one object: its `state` (`published` or `withdrawn`), its `did`, the object as shown (`memeplex`), and the outcome of each of its versions.

| Path | Returns |
| --- | --- |
| `/api/v1/ready` | `true` once the index has read every DID the node has. |
| `/api/v1/version` | `{ version, commit }`. |
| `/api/v1/status` | `{ ready, dids, publications, lastPoll, lastRebuild }`. |
| `/api/v1/publications/:did` | The publication of an object. 404 when it has no attributed version. With `?versionId=`, the object as it was at that version, which is what a response to it cites: `current` is that version and `memeplex` what it said, with the object's own `state`. A version that is not in the history, is not attributed, or is the deletion answers 404 with `reason: "no-revision"`, and never with another version. |
| `/api/v1/timeline?author=<did>&author=…&kind=&titled=&limit=&offset=` | `{ total, publications }`: the posts, papers and replies of up to 1000 authors that are published, newest first. With `kind` parameters, only those kinds among `post`, `paper` and `reply`: an author's posts without the replies, or the replies alone. A boost is a post. With `titled=true`, of the posts only those with a title, which are articles; with `titled=false`, only those without. `limit` is 1 to 500, default 50. |
| `/api/v1/activity?author=<did>&kind=&limit=&offset=` | `{ total, publications }`: what other people did to one author's publications, newest first. That is every published object by someone else whose target is one of the author's objects (replies, boosts, quote posts, tags and ratings), and every published paper by someone else that lists the author in `authors`. Withdrawn objects are left out. With `kind` parameters, only those kinds among `post`, `paper`, `reply`, `rating` and `tag`. `limit` is 1 to 500, default 50. |
| `/api/v1/feeds?author=<did>&limit=&offset=` | `{ total, publications }`: the feeds one author has published, newest first. Withdrawn feeds are left out. A feed is in no timeline, activity list or thread, so this is the only list it is in; `/api/v1/publications/:did` serves one like any object. `limit` is 1 to 500, default 50. |
| `/api/v1/threads/:did` | The replies to an object and the replies to those, as a flat list in reading order, each with its `depth`. A withdrawn reply stays as a tombstone. A blocked reply is left out along with every reply under it. |
| `/api/v1/boosts/:did` | The posts that name the object as their target. |
| `/api/v1/ratings/:did` | `{ ratings, mean }`: the rating that counts for each author, and their mean on the scale from 0 to 1. |
| `/api/v1/tags/:did` | `[{ tag, authors, applied }]`: each tag others have applied, with who applied it. `applied` is each object that applies it, `{ did, author, grant, version }`, which is what its author withdraws to take the tag away; `version` is the version of the object it was put on. |
| `/api/v1/coauthors/:did` | For a paper, how each listed coauthor stands towards the revision shown: `confirmed`, `confirmed-other` or `listed`. |
| `/metrics` | Prometheus exposition. Not reachable through Drawbridge. |

An object with no attributed version appears in no view: a claim is not a publication.

`/api/v1/publications/:did` (with or without `versionId`), `/api/v1/timeline`, `/api/v1/activity` and `/api/v1/threads/:did` also take `labellers=<did>,<did>,…`: up to 1000 DIDs in one parameter, separated by commas. A value that is empty, holds something that is not a DID, holds more than 1000, or is given twice answers 400. See [Labels](#6-labels).

## 4. Metrics

- `service_version_info{version, commit}`
- `memeplex_indexer_dids`: DIDs the index holds.
- `memeplex_indexer_publications`: objects with an attributed version.
- `memeplex_indexer_sync_duration_seconds`: time for a poll to bring the index up to date.
- `memeplex_indexer_sync_errors_total`: polls that failed. A poll that fails is tried again at the next interval.

## 5. Block lists

A site can stop its indexer from showing content by applying block lists. A block list is an Archon group, created and edited with the Keymaster group commands (`create-group`, `add-group-member`, `remove-group-member`) from the CLI or a wallet. Its members are author DIDs and object DIDs. Set `ARCHON_MEMEPLEX_BLOCKLISTS` to the group DIDs to apply, separated by commas. A list can be one that someone else maintains.

An object is blocked when its DID or its author's DID is a member of any list. A blocked object is left out of every view:

- it is not in a timeline, activity list, feed list, boost list or coauthor view, and a blocked tag or rating is not counted;
- `/api/v1/publications/:did` answers 404 for it, with or without `versionId`;
- a blocked reply is left out of a thread along with every reply under it, and a blocked object has no thread.

Responses by other authors to a blocked object are not blocked themselves.

The filter is applied when a view is built. The index still holds every version, so removing a DID from a list restores its content without a rebuild.

The indexer reads each list from the Gatekeeper at start, and again whenever the group's DID appears in the changes it polls. A list that cannot be read, or whose DID is not a group, blocks nothing; the indexer logs it and tries again at every poll. A list that fails to read after an earlier successful read keeps the members of that read. Members that are themselves groups are not expanded.

Blocking does not remove anything from the node: the Gatekeeper still resolves a blocked DID and IPFS still serves its content.

## 6. Labels

A label is a word tag applied by a DID the reader trusts. With `labellers`, every publication a view returns (each reply's publication, in a thread) has a `labels` field: `[{ tag, author }]`, the tags those DIDs applied to the version the publication shows (`current`), one entry per tag and author, sorted by tag and then author. Only tags that are published and not withdrawn count, and only words: a tag whose value is a single emoji, or that has an `image` (a custom emoji), is a reaction and is never a label. A publication with no labels has `labels: []`.

Without `labellers`, every response is exactly what it is without this feature: no publication has a `labels` field.

Labels are computed when a view is built, from the versions the index holds, like every other view. A labeller that a block list names is blocked like any author, so its tags are not labels either.

Asking with `labellers` tells the indexer whose labels the reader applies, as asking for a timeline tells it whom the reader follows.
