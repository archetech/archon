# Memepool: a landing page a newcomer can use (#1887)

Status: implemented.

Someone who opens a Memepool site's address, has not signed in, and does not
already use Archon is shown a heading, one sentence and a button that says
"Sign in with your wallet". Nothing says what Memepool is, what a wallet is or
where to get one, and there is nothing to read. This plan says what the landing
page should show instead and in what order to build it.

## What is there now

- The pages (`apps/memepool`) show a visitor with no address the sign-in form
  and nothing else (`nowhere` in `App.tsx`). At an address that names a
  publication or an author, a visitor reads it as a reader does.
- The sign-in form's link, "Open in your wallet", is an `archon://` address. On
  a device with no wallet installed, nothing opens it and nothing says why.
- The service writes what a publication or an author is into the head of the
  page it answers with (`services/memepool/src/pages.ts`). The landing address
  gets the build's own head: a title, "Memepool", and no description.
- The indexer's timeline (`GET /timeline`) is of named authors, 1 to its
  maximum. It has no view of everything published.
- Herald already has a setting for where its users' wallet is
  (`ARCHON_HERALD_WALLET_URL`), which defaults to a public web wallet.

## Constraints

- A visitor is never offered anything that publishes.
- The pages hold no key and make no account. An identity is made in a wallet,
  and Memepool cannot make one for a visitor.
- What a visitor is shown of what is published comes from the indexer, as it
  does for a reader, and is shown through `Markdown.tsx` as everything is.
- Memepool publishes and does nothing else: no reads are added to the service
  for this.
- A site is its operator's. What a site says of itself and puts on its front
  page is the operator's to set, and the pages name no one site.

## Decisions

### 1. The landing page says what this is

Above the sign-in form, where a visitor has no address: the site's name and a
few plain sentences. What Memepool is (posts, articles and papers, each
published under its author's own identity and anchored on a public chain);
that reading needs nothing; that publishing needs an Archon wallet, which holds
the author's key, and that the site never holds it.

The text is the pages' own and the same on every site. The site's name comes
from `ARCHON_MEMEPOOL_NAME`, as it does in a grant request.

### 2. It says what the two steps are

Beside the sign-in form, three short lines: get a wallet and make an identity
in it; sign in, which proves the identity is yours; approve a grant, which
lets the site publish in your name until it expires or you change or revoke
it. The
grant prompt a signed-in reader sees already says the last of these; the
landing page says all three before the visitor starts.

### 3. It says where to get a wallet

A new setting, `ARCHON_MEMEPOOL_WALLET_URL`: the address of the web wallet the
site sends its users to, as `ARCHON_HERALD_WALLET_URL` is for Herald. Unset, the
pages name no web wallet.

- Where to get a wallet is a page of the pages' own, at `wallet` beside
  `p/<DID>` and `a/<DID>`, which the service answers as it does those. It lists
  the kinds of wallet and where to get each: the web wallet where the site names
  one, the browser extension and the Android app from the project's
  latest release, how each is installed, and what to do once one is.
- The landing page links to that page: "Get a wallet", whether or not the site
  names a web wallet.
- The sign-in form and the grant prompt, under "Open in your wallet", say what
  to do when nothing opens: that no wallet on this device took the link, with a
  link to the same page in a tab of its own. A page cannot tell whether a
  wallet is installed, so this is said to everyone, quietly.
- The service gives the pages the setting by writing it into every page it
  serves, as `<meta name="memepool:wallet">`, and the pages use it only where it
  is an `http` or `https` address. The only route added is the page's.

The web wallet takes a challenge and a grant request at its own address, as
`?challenge=<DID>` and `?grant=<DID>` (`apps/react-wallet/src/main.tsx`), and
Herald already sends its users there so. Where a wallet is set, the sign-in form
and the grant prompt offer "Open in the web wallet" beside "Open in your
wallet", with the DID taken from the `archon://` link, so a visitor with no
wallet installed can sign in without installing anything. A link to a wallet,
or to the page on getting one from where a wallet link is shown, opens a tab of
its own, since the page that asked goes on waiting for the wallet's answer.

### 4. It has something to read

Where a site names featured authors, the landing page shows their timeline
under the introduction, read from the indexer as any timeline is. A new
setting, `ARCHON_MEMEPOOL_FEATURED`: a list of DIDs, no more than the indexer's
timeline takes. Unset, the landing page shows no publications.

This is the operator's choice of front page and not a feed of everything, for
two reasons. A view of everything published is a new view in the indexer, and
it puts whatever anyone publishes on every site's front page, which a site's
operator then has to moderate. A list the operator sets needs nothing new in
the indexer and is theirs to answer for.

The service gives the pages the list as it gives them the wallet's address.

### 5. A link to the landing page says what it is

The service writes a description into the head of the landing address, as it
does for a publication: the site's name and one line of what it is. The page's
own address and image are given where `ARCHON_MEMEPOOL_PUBLIC_URL` is set, as
now.

## Order of work

Each is one pull request, and each is useful without the ones after it.

1. The introduction and the three steps (decisions 1 and 2), and the
   description in the head (decision 5). Pages and `pages.ts`; no setting.
   Done.
2. The wallet's address (decision 3): the setting, `sample.env`, the service's
   README, the compose file, the links, the page on getting a wallet, and the
   answer to the open question above. Done.
3. Featured authors (decision 4): the setting and the timeline on the landing
   page. Done.

How the landing page looks is checked in a browser at each step: a built page
served through `pageRoutes` under a mount, as the pages' other layout is.

## Not in this plan

- Making an identity or holding a key for a visitor.
- A feed of everything published, a search, or a list of authors.
- Words that differ from site to site beyond the name: an operator's own
  introduction, logo or theme.
