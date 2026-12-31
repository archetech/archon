# 12. Worked examples

**At the end of this chapter** you have three complete apps to start from: a community that admits members with a credential, an API that charges in ecash for each call, and a site that publishes on Memeplex for its users.

**Needs:** chapters 4 to 9. The paid API needs a node with a Cashu mint, such as the test stack the book's examples run against (see [Reading the examples](README.md#reading-the-examples)).

**Examples:** `community.ts` in `examples/12-community/` and `site.ts` in `examples/12-publishing/`, run in-process; `paid-api.ts` in `examples/12-paid-api/`, run against the test stack. Each file holds the app and, as its default export, a run of it that checks what it does.

Each app runs on a wallet of its own, so its current identity is its own. It still names that identity wherever Keymaster lets it, as `controller` when it creates an asset (a challenge, a credential, a vault, a dmail) and `identity` or the identity's name when it acts on one (checking an answer, binding a credential, a vault's items, sending dmail, receiving ecash), so that nothing changes if the app later shares a Keymaster service with other callers (chapter 11). Some calls still take no identity and act as the current one, such as `removeVaultMember` and `rotateVaultKey`, which the community uses to expel a member; an app that uses them on a shared service is exposed to another caller changing the current identity, which is why each app here has a wallet of its own.

## A credential-gated community

The community issues each member a credential (chapter 5), keeps a public list of members in a group and shares a vault with them (chapter 6), and sends them announcements by dmail (chapter 7). Members sign in by answering a challenge that asks for the credential (chapter 4). Anyone can answer it; only a member's answer matches, so a visitor signs in and reads nothing.

Two things keep a visitor out, and the app needs both. Signing in gives the user a session token, and the app finds out who a request is from by that token, never from a DID the request names. The app reads the vault only for a signed-in user who is on the list at the moment of the read, and the vault's encryption refuses anyone the community did not add, so a visitor who reads the vault from the node directly gets nothing either.

Ending a membership revokes the credential, so it no longer matches at sign-in, and takes the member off the list, which ends the sessions they already had, since each read checks the list. The community first removes the member from the vault and rotates the vault's key, so the member has no key to what is shared afterwards (chapter 6), and then takes them off the list and revokes the credential. Admitting, sharing and expelling take turns, because each reads the vault and writes a new version of it, and one must not write over another's.

<!-- example: 12-community/community.ts -->

The example keeps its sessions, its pending challenges and the credential it issued to each member in memory, so a restart signs everyone out and leaves it unable to expel anyone, since it no longer knows which credential to revoke. A community that keeps running stores them, and the vault's DID, where they survive a restart. It also inherits chapter 4's limit on sign-in: a challenge relayed to a member can be answered by them for someone else.

## A paid API

The API signs its caller in once, with a challenge (chapter 4), and gives it a bearer token. Each call without payment is answered `402` with a Cashu payment request (chapter 8) for the price, single use and from the API's mint only. The caller reads the request, pays at most what it agreed to with `payCashuRequest`, and calls again with the token in a header.

The API redeems the token with `receiveCashu` before it answers. Redeeming is the check: the mint refuses a token already spent, and Keymaster refuses one from a mint the API's wallet has not added. What reached the balance must cover the price, after any fee the mint takes for redeeming; ecash redeemed for a call that is then refused stays with the API. The answer goes back as an asset encrypted to the caller (chapter 6), so only the caller and the API can read it. Encrypting creates an asset on the node, which can fail after the token is redeemed, so when that fails the API records that it owes the caller a forecast, and the caller's next request collects it without paying again. The example keeps that record in memory, so a restart forgets it; an API that keeps running stores it. It does not encrypt before redeeming, because then every refused token would leave an asset on the node.

<!-- example: 12-paid-api/paid-api.ts -->

A token is a bearer instrument, so it travels only over HTTPS and is never logged. A caller that wants to pay by Lightning instead uses L402 (chapter 8), which Drawbridge applies to the node's own API; this API takes ecash because the app, not the node, sets its price.

## A publishing site

The site is a Memeplex client (chapter 9) with an identity of its own. A user signs in, the site shows them a grant request as a link, and their wallet creates the grant on a registry the request lists. The site finds a signed-in user's grants with `grantsFrom`, keeps those in force that allow posts (`liveGrants`, `allows`), and publishes under the earliest. The user is the author of what the site publishes; the site holds it until it hands it over.

A grant counts from when its creation is anchored, and a post is listed from when its own creation is anchored and the indexer has read it. On a node, the chain mediator anchors and the indexer reads the node's changes every few seconds; the example does both itself with `anchor` and `startIndexer` from [`node.ts`](../book/examples/09-publishing/node.ts).

<!-- example: 12-publishing/site.ts -->

A site that keeps running needs what the example leaves out: a store for sessions and challenges, a per-user limit on how often it publishes, since each post is an operation anchored on a chain, and a way for users to see and move what it holds for them. Memepool (`services/memepool`) is such a site, built from these same parts.
