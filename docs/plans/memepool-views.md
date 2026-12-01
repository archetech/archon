# Memepool: views

Status: plan; not implemented.

A view is a named way of reading Memepool: who to show, who to hide, whose
labels to trust, and which labels hide a post. A user can keep several views
and switch between them, and can publish one so that other people can read
through it.

## Current state

A user has one implicit view, spread over four places:

| Part | Where it is today |
| --- | --- |
| Follows | `localStorage`, `memepool.follows`, one list for the whole browser |
| Muted authors | `localStorage`, `memepool.muted.<user DID>` |
| Trusted labellers | the site's `memepool:labellers`, adjusted per user in `memepool.labellers.<user DID>` |
| Labels that hide a post | hard-coded: `spam` and `nsfw` |

None of it leaves the browser, so none of it can be shared, and none of it
follows the user to another device (#1728).

A site has its own fixed choices: featured authors on the landing page
(`ARCHON_MEMEPOOL_FEATURED`), default labellers (`ARCHON_MEMEPOOL_LABELLERS`),
and block lists (`ARCHON_MEMEPLEX_BLOCKLISTS`).

## Constraints

- The reference says follows are private and never published
  (`memeplex-reference-1436.md`, Follows). A view the user has not published
  must stay in the browser.
- The pages hold no key, and the Memepool service only publishes under a user's
  grant. Anything published as the user's has to be a Memeplex object.
- Grants are valid only on the mainnets, so every edit of a published object is
  anchored there, at the site's cost, and takes minutes to appear.
- A site's block lists are what the site refuses to serve. A view is what a
  reader chooses to see. A view must not be able to show what the site blocks.
- A published view is written by a stranger. Its lists need size limits, and its
  title is untrusted text.
- The indexer accepts at most 1,000 authors in a timeline request and 1,000
  labellers.

## Decisions

### 1. What a view contains

- a name;
- `follows`: the authors whose publications make up the timeline;
- `hides`: authors whose content is hidden in this view;
- `labellers`: the DIDs whose labels count in this view;
- `hideLabels`: the labels that collapse a post in this view. The default is
  `spam` and `nsfw`.

Each list holds at most 1,000 entries.

A view does not include another view or point at a group. Combining views is
left out on purpose: it is where this gets complicated, and nothing needs it
yet.

### 2. Mute stays personal

The existing mute list stays as it is: private, per user, and applied on top of
whichever view is in use. Muting someone who bothers you should not depend on
the view, and it must still work while reading through someone else's view,
which cannot be edited.

A view's `hides` list is separate. It is part of the view's curation and is
published with it.

### 3. Private views, in the browser

A user's views are stored in `localStorage` under `memepool.views.<user DID>`,
as the list of views and which one is current.

- On first use, the user's existing follows and labeller choices become their
  first view, "Home". The browser-wide `memepool.follows` list is read once for
  this and not used again.
- The header has a view switcher. Switching changes the timeline, the hidden
  authors, the labellers asked for, and which labels collapse a post.
- Follow, the labeller buttons and the choice of hiding labels act on the
  current view. A view can be created, renamed, copied and deleted. The last
  view cannot be deleted.
- The site's default labellers are in every new view and can be removed from
  it, as now.

Private views do not sync between browsers. This plan does not fix #1728.

### 4. Published views

To share a view, the user publishes it. A published view is a new kind of
Memeplex object, `view`, published under the user's grant like a post:

```jsonc
{ "memeplex": { "v": 1, "kind": "view", "author": "did:cid:…alice",
                "grant": "did:cid:…alice-grant",
                "title": "Bitcoin researchers",
                "content": "<CID of the lists>" } }
```

- The lists (`follows`, `hides`, `labellers`, `hideLabels`) are a JSON document
  stored as content, the way an article's body is, because a thousand DIDs do
  not fit comfortably in one operation. The service stores and pins it.
- It is attributed to its author by the same rules as every other object, so
  "whose view is this" has a verifiable answer.
- It needs a new grant action, `memeplex:view`. A user whose grant does not
  include it updates the grant in their wallet before they can publish a view.
- Editing a published view is an edit of the object: anchored, and pending
  until then, like an edit of a post.
- A view is not part of any timeline. An author's views are listed on their
  page, at `a/<DID>/views`.

This is a change to the Memeplex protocol: a new kind, a new schema in
`share/schema/memeplex/v1` and `archetech/schemas`, a new section in the
reference, and support in the verifier and the indexer.

Publishing a view publishes who it follows and who it hides. The pages say so,
and list both, before the user confirms.

The alternative considered was an ordinary asset created by the Memepool
service, as embedded images are. It needs no protocol change and no anchoring.
It was rejected because such an asset belongs to the service, so nothing shows
whose view it is, and a view is something people will choose to trust.

### 5. Reading through a published view

- A published view has an address, `v/<DID>`. Opening it shows the timeline
  through that view. A visitor can do this without signing in.
- A signed-in user can **subscribe** to it or **copy** it.
  - Subscribing adds it to their switcher by its DID. They always get its
    latest attributed version, and cannot edit it.
  - Copying makes a private view of their own with the same contents.
- A user's own published view is in their switcher as an editable view. That
  also makes it available on their other devices.
- The user's personal mute list and the site's block lists apply on top of any
  view.
- A view that cannot be read, is withdrawn, or is blocked by the site is shown
  as unavailable in the switcher, and the user is moved to another of their
  views.
- The service answers `v/<DID>` with the page and a link preview: the view's
  title and its author.

### 6. A site's default view

A site can name one published view in `ARCHON_MEMEPOOL_VIEW`. The landing page
shows a visitor the timeline through it, and a new user's "Home" view starts
with its labellers and hiding labels.

`ARCHON_MEMEPOOL_FEATURED` and `ARCHON_MEMEPOOL_LABELLERS` keep working. When
`ARCHON_MEMEPOOL_VIEW` is set, it is used in their place.

## Order of work

1. **Private views.** Pages only: the stored views, the "Home" migration, the
   switcher, per-view hiding labels. Usable without anything after it.
2. **The `view` kind.** The reference, the schema, the verifier, the indexer
   (reading a view, listing an author's views), the client's `allows`, and the
   grant action.
3. **Publishing and reading.** Service: store the lists, publish and edit a
   view, answer `v/<DID>`. Pages: publish, the address, subscribe, copy, the
   author's list of views. Drawbridge: the route labels.
4. **A site's default view.**

Step 1 shows whether switching views is useful before the protocol changes.

## Tests

- Private views: the migration from today's lists, switching (timeline, hidden
  authors, labellers asked for, collapsing labels), create, rename, copy and
  delete, bad stored data, and the personal mute list applying in every view.
- The `view` kind: schema vectors, attribution with and without the grant
  action, list size limits, and the index (an author's views, a withdrawn view,
  a blocked view, a rebuilt index matching a running one).
- Publishing and reading: the confirmation listing what will be published, a
  pending edit, `v/<DID>` for a visitor, subscribe following an edit, copy not
  following it, an unavailable view, and the service's page head.

## Not in this plan

- Syncing private views between a user's devices (#1728).
- A view that combines other views or groups.
- Discovering views: search, popularity, or recommendations.
- Ranking. A view chooses what is shown, not its order.
