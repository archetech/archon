# Memepool: a registry for each kind of object (#1882)

Status: proposed.

A Memepool site publishes everything a user writes on one registry, the one
their grant happens to be on, though the registries differ a great deal in how
fast an anchor is recognised and how hard it is to rewrite. This plan lets a
site choose a registry for each kind of object, and lets a user give the site
grants on every registry it uses with a single approval.

## What is there now

- A grant is an asset on one registry, and an object published under it is
  attributed only when it is anchored on that registry: the verifier compares
  positions with `precedes`, which orders positions on one chain.
- A grant names the request it answers (`request`), and `listGrants` returns
  it. Nothing in the verifier or the service assumes one grant per request.
- The service's request lists every permitted registry its node supports
  (`asking` in `services/memepool/src/api.ts`). The wallet's review
  (`GrantsView` in `packages/wallet-ui`) offers the registries the request lists
  and the user's node supports, the user picks one, and `createGrant` makes one
  grant on it.
- The service finds a user's grants by who created them. A new object goes
  under the first live grant whose scope allows its kind (`grantFor`). An edit
  goes under the grant the object is held under, and a continuation under a
  grant on the registry of the object it continues.
- `/me` already reports every grant in force (`held`), and the settings page
  (`Granted`) lists them with their registries.

## Constraints

- The choice of registry belongs to the site's configuration. The attribution
  rules and the grant schema do not change.
- It is by kind, not by action: `memeplex:post` covers both `post` and `paper`.
- It is a preference. A user who has no grant on the registry the site prefers
  for a kind still publishes under any grant that allows the kind.
- Each grant is created, anchored, renewed and revoked on its own chain, and the
  user's node must support each registry it is created on.

## Decisions

### 1. A site sets a registry for each kind

`ARCHON_MEMEPOOL_REGISTRIES` maps kinds to registries, for example
`paper=BTC:mainnet,post=ZEC:mainnet,reply=SOL:mainnet-beta,rating=SOL:mainnet-beta,tag=SOL:mainnet-beta`.
The kinds are those of `ACTIONS` (`post`, `paper`, `reply`, `rating`, `tag`,
`feed`, `collection`), and a kind left out has no preference. The service
refuses to start with a kind it does not know or a registry that is not in
`PERMITTED_REGISTRIES`, and logs a warning, once, for a registry its node does
not support. Empty, the default, means no preference, which is how sites work
today.

### 2. A new object goes on the kind's registry where the user has a grant there

`grantFor` takes, for a new object, the earliest live grant on the kind's
preferred registry whose scope allows the kind, and otherwise the earliest live
grant that allows it, as now. Edits, withdrawals, handovers and continuations do
not change: they go under the grant the object is held under, or on the
registry of the object continued.

The other way would be to refuse a kind on the wrong registry, which breaks the
constraint that a user with one grant can still publish everything it allows.

### 3. One request, a grant on each registry

The wallet's review offers every registry the request lists and the node
supports, each with a checkbox, all checked by default, and makes one grant on
each that stays checked when the user approves. They share the actions and
expiry the user chose. The review says how many grants it will create and that
each is an operation anchored on its own chain. A local identity still gets one
grant, on `local`.

`createGrant` stays one grant per call, with `options.registry`; the wallet
calls it once for each registry. Keymaster gets no new operation, so the CLI,
the MCP tools and the Python port are unchanged: a CLI user runs
`create-grant` once per registry. If one creation fails, the review reports
which registries have a grant and which do not, and approving again creates
only the missing ones.

Scopes are the same on every grant of a request. Per-registry scopes would
repeat the site's routing inside the grants, and still could not tell a paper
from a post.

### 4. The wallet treats grants that answer one request as one

`GrantsView` groups the grants it lists by `request`, and shows a group as one
entry with a line for each registry and its status. Renewing or changing the
scope applies `updateGrant` to each grant in the group; revoking applies
`revokeGrant` to each. Each registry's line can also be revoked on its own. A
grant that names no request, or the only one naming its request, is shown as it
is now.

Both wallets and the standalone clients get this through the one `GrantsView`.

### 5. The service asks for the registries a user does not have

The request the service makes lists every permitted registry its node
supports, as now. For a user who already has a grant in force, `/me` also
reports `missing`: the registries the site prefers for some kind that the
service's node supports and on which the user has neither a live grant nor one
waiting to be anchored, and a `link` to a request that lists only those. A
preferred registry the node does not support is left out, since `grantFor`
could not use a grant on it. A grant waiting for its first anchor is reported
in `pending`, as now, and the settings page shows its registry as waiting
rather than offering another request for it. The
settings page shows them under the user's grant ("Papers are published on
Bitcoin here; you have no grant there") with the link. Nothing elsewhere
prompts for them, since the user can already publish everything their grants
allow.

The request for missing registries is made the same way as the first, kept per
session and keyed by its registries (`asking`).

### 6. The pages say where a kind is published

The settings page lists the site's registry for each kind beside the user's
grants. The composer says nothing new: the "Waiting to be anchored" tooltip and
the anchored time already say what happened.

## Order of work

1. Wallet: multi-registry review and grouped grants (3, 4), with tests in
   `packages/wallet-ui`. This is useful alone: a site with no preference still
   publishes under whichever grant comes first.
2. Service: `ARCHON_MEMEPOOL_REGISTRIES`, `grantFor`'s preference, `missing` on
   `/me` (1, 2, 5), with `sample.env`, the compose file and the service tests.
3. Pages: the settings page (5, 6).
4. Docs: `docs/services/memepool/README.md` and the Grants section of the wallet
   docs; AGENTS.md where the grant review and `grantFor` are described.
