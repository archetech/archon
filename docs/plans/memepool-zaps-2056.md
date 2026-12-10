# Memepool: zap an author (#2056)

Status: proposed.

A reader of Memepool cannot send sats to the author of what they are reading,
and nothing says whether the author can receive them. This plan says how a
reader zaps an author from the pages, what the service and the node each do,
and in what order to build it.

## What is there now

- A DID can receive a zap once its owner publishes Lightning
  (`publishLightning`). That adds a service `{ id: "<did>#lightning", type:
  "Lightning", serviceEndpoint }` to the DID document, where the endpoint is
  `<public host>/invoice/<DID suffix>` on the owner's node. The public host may be an
  `https:` address or an `http:` onion address.
- Drawbridge's public `GET /invoice/:did?amount=&memo=` passes to the Lightning
  mediator, which creates a BOLT11 invoice with the invoice key the owner
  published, on the node's LNbits. It answers only for DIDs published on that
  node, and anyone can call it.
- `zapLightning` in Keymaster sends `POST /api/v1/lightning/zap` to the
  mediator with the sender's LNbits admin key. The mediator resolves the
  recipient, takes its `Lightning` service, requires `https:` (or `http:` for an
  onion host, through Tor), refuses redirects, fetches an invoice from the
  endpoint and pays it from the sender's wallet. Fetching the invoice and paying
  it are one step; nothing returns the invoice alone.
- The mediator's `/api/v1` requires the node's admin key.
- The Memepool service reads an author's document for `/identities/:did` (name,
  avatar, confirmed address) and reports nothing about Lightning.
- The row of actions under each listed publication (#2077) is where a reader
  responds to a publication, and an author's page has Follow and Block.

## Constraints

- The reader pays from their own Lightning wallet. The pages hold no key, and
  the service holds only its own. Memepool never holds, forwards or receives
  funds.
- A zap goes to a DID, not to a publication, and nothing records which
  publication it was for. The memo is free text written by the sender.
- The `#lightning` service is written by the author on their own document. It
  is where the author says payments to them should go, so unlike a site entry
  there is nothing to confirm: an invoice from that endpoint is an invoice the
  author asked for.
- The endpoint is chosen by the author, so fetching it is a request to an
  address an untrusted party chose. It needs `https:` only on the clearnet, no
  redirects, a deadline that ends the request, a cap on how much of the answer
  is read, and no private addresses, checked on the connection itself.
- A reader cannot be shown that a payment arrived. The invoice was created on
  the author's node with the author's key, and only that node can say whether
  it was paid.

## Decisions

### 1. The reader pays a BOLT11 invoice with any Lightning wallet

Zap opens a dialog with an amount and a memo. The pages ask the service for an
invoice, and show it as a QR code, a `lightning:` link and a Copy button. The
reader pays it from whatever Lightning wallet they use.

The alternative is a deep link (`archon://zap?did=&amount=`) that hands the zap
to the reader's Archon wallet, which pays with `zapLightning`. That works only
for readers whose Archon wallet has LNbits set up, and needs a new link in all
three wallets. A BOLT11 invoice works for every Lightning wallet, including an
Archon wallet that can pay an invoice it is given. Teaching the wallets to open
`lightning:` links can follow separately.

### 2. The node fetches the invoice; the service asks it

Fetching an invoice for a DID, with its Tor and SSRF rules, is the mediator's
zap path with the payment left out. Memepool must not repeat it. The plan
splits that path in the mediator into `invoiceFor(did, amount, memo)` and the
payment, and exposes `invoiceFor` to Memepool.

The zap path today has only some of those rules. It requires `https:` (or
`http:` on an onion host) and refuses redirects, but it fetches a clearnet
endpoint with a plain `fetch`, which has no private-address check, no deadline
and no size cap. The sender is the only one who can trigger that fetch today.
After this change any visitor can, so `invoiceFor` is hardened first, and
zapping gains the same protection:

- A clearnet endpoint is fetched with `fetchPublicHttpsOnce` from
  `@didcid/common/net-node`, which checks the address it connects to and follows no
  redirect. An onion endpoint goes through Tor, where private addresses cannot
  be reached.
- An endpoint on the node's own public host goes to the internal Drawbridge
  route, but only when its path is exactly `/invoice/<DID suffix>` for the
  recipient, and the internal address is built from the fixed Drawbridge origin
  and that suffix, never from the endpoint's path. The shortcut today resolves
  the endpoint's path against the internal origin, so a path such as
  `//127.0.0.1:8080/private` on the node's own host reaches
  `http://127.0.0.1:8080/private`. Any other path on the node's own host is
  refused.
- Every fetch has a deadline that aborts it, and reads at most a few kilobytes
  of the answer.
- Tests cover a private address, a redirect, a slow answer, an oversized
  answer and a same-host path that is not the recipient's invoice route, each
  refused without an invoice.

Memepool could reach it in two ways:

- **(a) A public Drawbridge route**, `GET /lightning/invoice?did=&amount=&memo=`,
  rate limited like `/invoice/:did`. Memepool calls it like any client. This
  makes every node a public relay that fetches from addresses others choose, so
  it needs its own rate limit and could be turned off by a setting.
- **(b) A mediator route Memepool calls internally**, with a credential that
  allows that one route rather than the node's admin key.

Decided: (b). It adds no public surface, and Memepool is already an
internal client of the node (it calls the Gatekeeper and indexer directly). The
service is given the mediator's address in `ARCHON_MEMEPOOL_LIGHTNING_URL`; when
it is empty, or the node has no Lightning profile, Memepool offers no zaps.

### 3. The service checks the invoice

`POST /api/v1/zaps` takes `{ did, amount, memo?, publication? }`. The service
checks the DID is an agent not on the site's block lists, the amount is a whole
number of sats from 1 to `ZAP_MAX`, and the memo is at most `ZAP_MEMO_LIMIT`
characters. It writes the memo (decision 6), asks the mediator for an invoice
with it, decodes the invoice (`light-bolt11-decoder`, which Keymaster already
uses), and answers `{ bolt11, amount, expires }` only when the invoice is for
exactly that amount on mainnet, has not expired, and its description is the
memo the service wrote: its `d` field equals the memo, or its `h` field is the
SHA-256 of the memo. An endpoint can ignore the memo it is sent, so without this
check a zap for a publication could carry no link. Anything else is 502,
because the author's node answered wrongly. Tests include an invoice with the
right amount and a different description, which is refused.

The service keeps no record of zaps. It logs failures by route, as it does
others, with no DID.

### 4. Visitors can zap

Paying needs no identity, and a visitor can read everything, so a visitor is
offered Zap too. `POST /zaps` is the one write route open to visitors. It is
rate limited per source and globally, as challenges are
(`ARCHON_MEMEPOOL_ZAPS_PER_MINUTE`), because each call makes the author's node
create an invoice.

### 5. Whether an author can receive is part of their identity

`GET /identities/:did` adds `lightning: true` when the author's document has a
`Lightning` service whose endpoint is `https:`, or `http:` on an onion host. It
says nothing about whether the endpoint answers; a failed invoice is reported
when the reader asks for one. The pages already read identities for every
author they show, so this costs no extra request. On a site that offers no zaps
(`ARCHON_MEMEPOOL_LIGHTNING_URL` empty), the service never reports `lightning`,
so the pages show no Zap anywhere.

### 6. Where Zap is offered, and what the memo says

- In the row of actions under a publication, and in the menu of an open
  publication, when its author has `lightning: true`. It zaps the publication's
  author. On a boost card it zaps the author of the boosted publication, as the
  row acts on that publication.
- On an author's page, next to Follow.
- Never for the reader's own DID.

When the zap is for a publication, its memo always links the publication, so
the author can tell what it was for. The pages send the publication's DID as
`publication` in `POST /zaps`, and the service writes the memo: the reader's
note, if any, followed by the publication's address, `p/<DID>` under
`ARCHON_MEMEPOOL_PUBLIC_URL`, or the DID itself on a site with no public
address. The reader can add a note but cannot remove the link. The service
checks with the indexer that the publication is published and that its author
is the DID being zapped, and answers 400 otherwise, so a memo never names a
publication that the zap was not for. A zap from an author's page has no
publication, and its memo is the reader's note alone. `ZAP_MEMO_LIMIT` applies
to the note, and leaves room for the link within what an invoice description
can hold.

The dialog offers a few amounts (21, 100, 1,000 sats) and a field for any other.
After showing the invoice it says that the payment is made in the reader's
wallet and that Memepool cannot tell whether it arrived. It offers Done, not a
confirmation.

## Not in this plan

- Notifying an author that a zap arrived (#158). The author's node knows; a
  notification belongs there, not in Memepool.
- Zap counts or totals on a publication. Nothing records which publication a
  zap was for, and a count Memepool cannot check would be the payer's claim.
- Lightning Addresses (`name@domain`) on an author's document. The author's DID
  is what Memepool knows them by.

## Steps

1. Mediator: split `invoiceFor` out of the zap route, harden its fetch as
   decision 2 describes, and add the internal invoice route and its credential.
   Tests show that zapping still pays, that the new route pays nothing, and
   that each unsafe endpoint is refused.
2. Service: `lightning` in `/identities/:did`; `POST /zaps` with its checks and
   rate limit; `ARCHON_MEMEPOOL_LIGHTNING_URL` in the compose file and
   `sample.env`; the route in Drawbridge's `MEMEPOOL_ROUTES`.
3. Pages: the Zap dialog, offered in the row, the open publication's menu and
   the author page; QR code, `lightning:` link and Copy.
4. Docs: the Memepool README section on zaps, and the AGENTS.md entry.
