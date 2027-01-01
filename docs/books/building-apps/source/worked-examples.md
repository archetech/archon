# Worked examples

**At the end of this chapter** you have ten complete apps to start from, and an existing app that signs its users in through Herald without code of its own: a community that admits members with a credential, an API that charges in ecash for each call, a site that publishes on Memeplex for its users, a notary that proves a document existed by a given time, a provenance record that passes from hand to hand with an item, a folder of encrypted files shared with chosen identities, a vote that only a club's members can take part in, a messenger with one-to-one and group chats, an exchange that sells some items only to buyers who prove they are adults, an AI agent that pays for an API within its owner's budget, and Grafana.

**Needs:** chapters 5 to 10. The paid API and the paying agent need a node with a Cashu mint, such as the test stack the book's examples run against (see [Reading the examples](README.md#reading-the-examples)).

**Examples:** `community.ts` in `examples/worked-examples/community/`, `site.ts` in `examples/worked-examples/publishing/`, `notary.ts` in `examples/worked-examples/notary/`, `provenance.ts` in `examples/worked-examples/provenance/`, `file-sharing.ts` in `examples/worked-examples/file-sharing/`, `vote.ts` in `examples/worked-examples/vote/`, `messaging.ts` in `examples/worked-examples/messaging/` and `exchange.ts` in `examples/worked-examples/exchange/`, run in-process; `paid-api.ts` in `examples/worked-examples/paid-api/` and `agent.ts` in `examples/worked-examples/agent/`, run against the test stack. `community.py`, `notary.py` and `vote.py` are the community, the notary and the vote in Python, run against a node; the other apps use the same calls under their Python names, which the earlier chapters' Python examples show, except the paid API and the agent, whose server is an Express app, and the publishing site, which uses the TypeScript Memeplex client library. Each file holds the app and, as its default export, a run of it that checks what it does. Grafana needs no file: it is configured with settings, which `tests/books/grafana.test.ts` checks against Herald and against the settings Grafana 10.4 has.

Each app runs on a wallet of its own, so its current identity is its own. It still names that identity wherever Keymaster lets it, as `controller` when it creates an asset (a challenge, a credential, a vault, a dmail) and `identity` or the identity's name when it acts on one (checking an answer, binding a credential, a vault's items, sending dmail, receiving ecash), so that nothing changes if the app later shares a Keymaster service with other callers (chapter 12). Some calls still take no identity and act as the current one, such as `removeVaultMember` and `rotateVaultKey`, which the community uses to expel a member; an app that uses them on a shared service is exposed to another caller changing the current identity, which is why each app here has a wallet of its own.

## A credential-gated community

The community issues each member a credential (chapter 6), keeps a public list of members in a group and shares a vault with them (chapter 7), and sends them announcements by dmail (chapter 8). Members sign in by answering a challenge that asks for the credential (chapter 5). Anyone can answer it; only a member's answer matches, so a visitor signs in and reads nothing.

Two things keep a visitor out, and the app needs both. Signing in gives the user a session token, and the app finds out who a request is from by that token, never from a DID the request names. The app reads the vault only for a signed-in user who is on the list at the moment of the read, and the vault's encryption refuses anyone the community did not add, so a visitor who reads the vault from the node directly gets nothing either.

Ending a membership revokes the credential, so it no longer matches at sign-in, and takes the member off the list, which ends the sessions they already had, since each read checks the list. The community first removes the member from the vault and rotates the vault's key, so the member has no key to what is shared afterwards (chapter 7), and then takes them off the list and revokes the credential. Admitting, sharing and expelling take turns, because each reads the vault and writes a new version of it, and one must not write over another's.

Each challenge comes with a secret, and signing in needs the secret as well as the answer. A response is an asset on the node, so anyone who reads the node can find its DID and submit it before the user does; the secret, which only whoever asked for the challenge holds, is what binds the answer to them. A web app keeps it in the browser as an `HttpOnly` cookie, as chapter 5's web login does, and the other apps below do the same.

Each step of admitting or expelling a member checks that the node accepted it, since Keymaster reports a change it could not make by returning false, and throws if not. A failed expulsion is unfinished: the community shares nothing until `expel` is called again and succeeds, because the member may still hold the vault's key, and it forgets the credential only at the end, so that the retry can still revoke it. A failed admission is finished by calling `admit` again, which keeps the credential already issued. Announcements read the member list in the same queue as expulsions, so they are not sent to someone being expelled.

<!-- example: worked-examples/community/community.ts -->

In Python:

<!-- example: worked-examples/community/community.py -->

The example keeps its sessions, its pending challenges and the credential it issued to each member in memory, so a restart signs everyone out and leaves it unable to expel anyone, since it no longer knows which credential to revoke. A community that keeps running stores them, and the vault's DID, where they survive a restart. It also inherits chapter 5's limit on sign-in: a challenge relayed to a member can be answered by them for someone else.

## A paid API

The API signs its caller in once, with a challenge (chapter 5) and the secret that comes with it, as the community does, and gives it a bearer token. Each call without payment is answered `402` with a Cashu payment request (chapter 9) for the price, single use and from the API's mint only. The caller reads the request, pays at most what it agreed to with `payCashuRequest`, and calls again with the token in a header.

The API redeems the token with `receiveCashu` before it answers. Redeeming is the check: the mint refuses a token already spent, and Keymaster refuses one from a mint the API's wallet has not added. What reached the balance must cover the price, after any fee the mint takes for redeeming; ecash redeemed for a call that is then refused stays with the API. The answer goes back as an asset encrypted to the caller (chapter 7), so only the caller and the API can read it. Encrypting creates an asset on the node, which can fail after the token is redeemed, so when that fails the API records that it owes the caller a forecast, and the caller's next request collects it without paying again. The example keeps that record in memory, so a restart forgets it; an API that keeps running stores it. It does not encrypt before redeeming, because then every refused token would leave an asset on the node.

A redemption can also end with its outcome not known, as when the mint's reply is lost. Keymaster records a redemption before it sends it, so the sats may still reach the API's balance once the wallet settles it, and answering such a payment as refused would keep the caller's money without giving them anything. The API tells the caller that the payment has not settled, and settles it before each later request: once the mint says how it ended, a paid one is owed as a forecast and a refused one is forgotten. Keymaster does not say which redemption a settlement finished, so the API works it out from its balance, which only redemptions change: redemptions take turns, the API counts what each one adds, and it takes no new payment while one is unsettled, so whatever the balance holds beyond its count came from that one. A busy API keeps this count per payment with a wallet that reports each redemption's outcome.

<!-- example: worked-examples/paid-api/paid-api.ts -->

A token is a bearer instrument, so it travels only over HTTPS and is never logged. A caller that wants to pay by Lightning instead uses L402 (chapter 9), which Drawbridge applies to the node's own API; this API takes ecash because the app, not the node, sets its price.

## A publishing site

The site is a Memeplex client (chapter 10) with an identity of its own. A user signs in, the site shows them a grant request as a link, and their wallet creates the grant on a registry the request lists. The site finds a signed-in user's grants with `grantsFrom`, keeps those in force that allow posts (`liveGrants`, `allows`), and publishes under the earliest. The user is the author of what the site publishes; the site holds it until it hands it over.

A grant counts from when its creation is anchored, and a post is listed from when its own creation is anchored and the indexer has read it. On a node, the chain mediator anchors and the indexer reads the node's changes every few seconds; the example does both itself with `anchor` and `startIndexer` from [`node.ts`](examples/publishing/node.ts).

<!-- example: worked-examples/publishing/site.ts -->

Signing in takes the answer and the secret that came with the challenge, as in the community above.

A site that keeps running needs what the example leaves out: a store for sessions and challenges, a per-user limit on how often it publishes, since each post is an operation anchored on a chain, and a way for users to see and move what it holds for them. Memepool (`services/memepool`) is such a site, built from these same parts.

## A notary

A DID anchored on a chain gives an app a time that nobody can move earlier, including whoever created the DID. A version's `didDocumentMetadata.timestamp.upperBound` is the block that anchored it (chapter 3), so whatever that version holds existed by that block. The notary uses this to prove that a document existed by a given time without anyone having to trust the notary: the user stamps the document by creating an asset that holds its SHA-256 hash on `BTC:mainnet`, and anyone with the document and the stamp's DID checks it on a node of their own. A node answers what its own stored history says, so a checker who asks someone else's node trusts that node; running one's own node removes that trust, since it reads the anchoring block from the chain.

The check reads the stamp's first version, the creation, with `versionSequence: 1`. The asset's controller can change it later, but every version is kept, so a later change gets a later block and leaves the first version's time as it was. The check does not rely on `confirmed`, because a creation counts as confirmed from the start; a stamp that no block has anchored yet has no upper bound, and proves nothing about time until it has one. The example anchors the stamp itself with `anchor` from [`node.ts`](examples/publishing/node.ts); on a node, the chain mediator anchors it in its next batch, which on Bitcoin takes as long as the node takes to fill and confirm a batch.

<!-- example: worked-examples/notary/notary.ts -->

In Python, against the book's test node, which anchors on request:

<!-- example: worked-examples/notary/notary.py -->

A stamp proves only that the hash existed by the block. It does not show who wrote the document, since anyone with a copy can stamp it, as Bob does in the example, and it does not show that the document did not exist earlier. A version may also have a `lowerBound`: Keymaster names the latest block it knows of when it creates the operation, and nobody can name a block before it exists, so the stamp was made after that block. The creator chooses which block to name, though, so the lower bound limits only how early the stamp could have been made, and says nothing about the document. Only the hash is public, so a document that must stay private stays with the user; a short or guessable document can be found from its hash, and the user adds a random value to such a document before stamping it.

A production notary has no server at all: stamping and checking are a few lines in the user's own wallet or app. What it adds is waiting for the anchor, and keeping the DID with the document, since the stamp cannot be found from the document alone.

## Product provenance

An asset can pass from hand to hand, and every version it has had stays readable, each signed by whoever held it when it was written. A provenance record uses this: each item is an asset that its maker creates, holding a description and a list of records. Each holder adds a record and transfers the asset to the next with `transferAsset`, and anyone with the item's DID reads its whole history and sees who wrote each step.

The history is read with `resolveVersions` (chapter 3, "Finding DIDs and following changes"), which returns every version of the DID. Who wrote a version follows from the node's rule for an asset: its creation is signed by the controller it names, and every later version must be signed by the controller of the version before it, so a transfer is signed by the holder giving the item away, and the next record by the one who received it. The check first resolves the latest version with `verify: true`, which checks the signature of every version up to it again instead of relying on what the node stored, and accepts only an asset. As with the notary, a node answers what its own stored history says, so a checker who asks someone else's node trusts that node.

An update replaces the asset's data as a whole component, and `mergeData` replaces each top-level member it is given, so a holder adding a record reads the list and writes it back with the record added. The same holds for a holder who changes or removes records written before theirs, which nothing prevents, so the history lists every record a version added and marks a version that changed or removed earlier ones.

<!-- example: worked-examples/provenance/provenance.ts -->

The history proves who signed each step, not that what they wrote is true: a shipper that writes "kept cold" has signed that claim, nothing more. It shows only what holders chose to write, since a holder can add nothing, and it does not stop a holder from transferring the item to anyone, including someone the next buyer has never heard of. What it rules out is a step written in someone else's name: once the seller has transferred the item, the seller's Keymaster cannot sign an update of it (`Unknown ID`, since the item's controller is no longer in the seller's wallet), and the node refuses an update signed by anyone but the current holder.

A production version knows its parties: the buyer checks that the maker is the maker it expects, for example by a credential the maker holds (chapter 6), since anyone can create an asset that claims to describe a jar of honey. It also ties the item to the physical thing, such as a label carrying the DID, which no record on the node can do.

## Encrypted file sharing

A vault (chapter 7) is a shared folder: its owner adds files and chooses who can read them, and each member reads them from their own wallet, with no server in between. The folder below holds one vault. Every file is encrypted to the vault's key and stored on the node, and the vault's item list, which names each file with its size, type and hash, is encrypted too, so the node sees neither names nor contents. A small file's ciphertext, under 8 KB, is also kept in the vault's own data, so reading it needs no second request.

The folder runs on a wallet of its own, like the community, because `removeVaultMember` and `rotateVaultKey` act as the wallet's current identity. Its changes take turns, since each reads the vault and writes a new version of it.

<!-- example: worked-examples/file-sharing/file-sharing.ts -->

Stopping sharing with someone takes two steps. `removeVaultMember` takes their copy of the key out of the vault's current version, but earlier versions keep it, so the folder then calls `rotateVaultKey`, which gives the vault a new key and stores every file again encrypted to it. That costs as much as the folder is large, so the folder removes several members and rotates once. A former member keeps what they could read before: the earlier versions still open with their old key, and anything they downloaded is theirs. What they cannot read is anything added after the rotation. If a removal or the rotation fails, `put` refuses to add anything until `unshare` has been called again and finished (chapter 14).

A file goes through the node's buffered routes, so its size is limited by the node: `ARCHON_GATEKEEPER_UPLOAD_LIMIT` and `ARCHON_GATEKEEPER_DOWNLOAD_LIMIT`, 10 MB by default, apply to the ciphertext, which is base64url text about a third larger than the file, so the largest file is about 7.5 MB. A vault item cannot be streamed or read by byte range: it is encrypted as one AES-GCM message, whose tag covers the whole of it, so a range of the ciphertext cannot be decrypted or checked on its own, and the Keymaster reads and decrypts the whole item. An app that needs larger files, or ranges, splits a file into parts and stores each as its own item, encrypted and checked separately. A file meant for anyone is better stored unencrypted with `createFile` or `createFileStream` (chapter 4), which the node streams with byte ranges.

The node and anyone reading the vault's DID see what chapter 7 lists: the number of key copies, which is the number of members plus one, when each version was made, and the size of the vault's data, which grows with the small files kept in it. Members see each other, since the member list is encrypted to the vault's key; `createVault({ secretMembers: true })` hides it from them. A production folder keeps the DID of each folder's vault, the members it shares with, and whether a removal is unfinished, where it can find them after a restart; the example keeps that last one in memory, so a restart between a removal and its rotation would let it add files under the old key.

## Signing in to an existing app through Herald

An app that already supports OpenID Connect can sign its users in with their wallets with no change to its code: its operator registers it with Herald and configures it with Herald's addresses (chapter 5). Grafana is the example here, version 10.4, the version a node runs in its `observability` profile (chapter 12); any app with a generic OpenID Connect or OAuth 2 login is set up the same way.

The node's operator registers the app once, with `POST /names/oauth/clients` on the node's public address, the header `X-Archon-Admin-Key` set to the node's admin key, and the body `{ "name": "Grafana", "redirect_uris": ["https://grafana.example/login/generic_oauth"] }`. Grafana's redirect address is the address its users open, followed by `/login/generic_oauth`, and Herald accepts a sign-in only for an address registered exactly as Grafana sends it. Herald answers with `client_id` and `client_secret`, which go to Grafana; the admin key does not. Herald keeps the client in its database, so it survives a restart. The secret is shown only in this answer; an operator who loses it removes the client with `DELETE /names/oauth/clients/<client_id>` and registers the app again.

Grafana is then configured with these settings, here as the environment variables of its container; each is the setting of the same name in the `[auth.generic_oauth]` section of its configuration file (or `[server]` for the first):

| Setting | Value |
|---|---|
| `GF_SERVER_ROOT_URL` | The address users open, `https://grafana.example`, from which Grafana builds its redirect address. |
| `GF_AUTH_GENERIC_OAUTH_ENABLED` | `true` |
| `GF_AUTH_GENERIC_OAUTH_NAME` | `Archon`, the name of the sign-in button Grafana shows. |
| `GF_AUTH_GENERIC_OAUTH_CLIENT_ID` | The `client_id` Herald returned. |
| `GF_AUTH_GENERIC_OAUTH_CLIENT_SECRET` | The `client_secret` Herald returned. |
| `GF_AUTH_GENERIC_OAUTH_SCOPES` | `openid profile email` |
| `GF_AUTH_GENERIC_OAUTH_AUTH_URL` | `<node>/names/oauth/authorize` |
| `GF_AUTH_GENERIC_OAUTH_TOKEN_URL` | `<node>/names/oauth/token` |
| `GF_AUTH_GENERIC_OAUTH_API_URL` | `<node>/names/oauth/userinfo` |
| `GF_AUTH_GENERIC_OAUTH_USE_PKCE` | `true` |
| `GF_AUTH_GENERIC_OAUTH_LOGIN_ATTRIBUTE_PATH` | `sub`, so that a user's Grafana login is their DID. |
| `GF_AUTH_GENERIC_OAUTH_EMAIL_ATTRIBUTE_PATH` | `not_null(email, sub)`, so that a user without an email address is still signed in. |
| `GF_AUTH_GENERIC_OAUTH_ROLE_ATTRIBUTE_PATH` | `` contains(`["did:cid:…", "did:cid:…"]`, sub) && 'Viewer' ``, listing the DIDs allowed in. |
| `GF_AUTH_GENERIC_OAUTH_ROLE_ATTRIBUTE_STRICT` | `true` |

`<node>` is the node's public address, `ARCHON_DRAWBRIDGE_PUBLIC_HOST`, which is also where Herald's discovery document (`/names/oauth/.well-known/openid-configuration`) says these endpoints are; Grafana 10.4's generic login does not read discovery, so they are given one by one. Grafana sends PKCE with `S256`, which is the only method Herald accepts, and Herald takes the client secret either in a header or in the body, so Grafana's `auth_style` needs no setting.

A user who presses the button is sent to Herald's page, which shows a challenge as a QR code and a link to the wallet Herald is configured with (`ARCHON_HERALD_WALLET_URL`). Their wallet answers it, Herald's page sends the browser back to Grafana with a code, and Grafana exchanges the code for an ID token whose subject is the user's DID. Grafana takes the login from `sub`, as configured, and the display name from `name`, which is the user's Herald name, or their DID if they have none.

Signing in proves which DID the user controls, not that they may use the app: without the last two settings, Grafana gives every DID that signs in its default role, so anyone with a wallet would be let in. The role expression gives `Viewer` to the DIDs listed and nothing to any other, and `ROLE_ATTRIBUTE_STRICT` refuses a sign-in that gets no role. A role can come from the expression too (`'Admin'` for some DIDs, `'Viewer'` for others), and to admit members of a group or holders of a credential instead of a fixed list, the app needs code of its own, as the community above has. Herald's tokens state an `email` only where Herald delivers mail to that address itself: `<name>@<domain>` for a user with a Herald name, while its email bridge is on. Grafana 10.4 refuses a sign-in that has no email address, so the email setting falls back to the DID, which Grafana then keeps as the user's email; do not configure Grafana to find users by email or send mail to it.


## A members-only vote

A poll (chapter 7) lets a club vote without a server of its own: the members vote from their own wallets, and the club's organiser counts. Here the club keeps its members in a group, and a vote's voters are the members when the vote opens. The organiser is a member who runs the vote on a wallet of their own, because creating a poll, changing its voters, counting and publishing act as the wallet's current identity. Recording a ballot names the organiser, and the poll's changes take turns, since each reads the poll's vault and writes a new version of it.

A member votes with `votePoll`, which makes the ballot an asset of the member's, encrypted to the organiser and the member, and `sendBallot`, which sends the organiser a notice naming it. The organiser records it with `updatePoll`. The example passes each ballot straight to the organiser; a running organiser finds them in its notices instead, since `refreshNotices({ identity })` records every ballot it finds (chapter 8). Anyone who is not a voter is refused twice: their wallet cannot decrypt the poll, so `votePoll` fails before a ballot exists, and `updatePoll` refuses a ballot whose author, the identity that created it, is not a voter, and a ballot that was ever controlled by anyone else, since an asset can be transferred to any identity. A member who votes again replaces their ballot, because the poll files ballots by voter. A member who leaves the club is taken off the poll with `removePollVoter`, which also gives the poll a new key, so they cannot read ballots or results added later, and a ballot they cast no longer counts, since the count covers only current voters; a member who joins after the vote opened is not a voter unless the organiser adds them.

<!-- example: worked-examples/vote/vote.ts -->

In Python:

<!-- example: worked-examples/vote/vote.py -->

A poll's owner is always one of its voters, so the vote is final when every voter and the organiser have voted, or at the deadline, and `publishPoll` refuses before then. The deadline is checked by the voter's Keymaster in `votePoll` and by the organiser's in `updatePoll`, each against its own clock; nothing on the node enforces it.

What the poll keeps private, and from whom, decides what kind of election it can run:

- Other members and other nodes cannot read a ballot. Members can see which voters have voted, because the poll files ballots by voter, and once the result is published they see the count, without who voted how.
- The organiser sees every ballot with its voter, at any time, before the deadline too. A poll is not a secret ballot with respect to its organiser.
- The organiser alone decides which ballots are recorded, and members cannot check the count against the ballots. The published result is the organiser's statement.

So a poll suits a vote where the members trust the organiser with both their votes and the count, such as a club choosing a date or a chair. Where they do not, the organiser can publish with `{ reveal: true }`, so that each voter can check their own vote in the result, at the cost of every member seeing who voted how; an election that needs votes secret from everyone, and a count anyone can check, needs a protocol built for that, which polls are not.

The example keeps the vote in memory. A production organiser stores the poll's DID, records ballots from its notices as they arrive, and publishes once the vote is final.

## A secure messaging app

A messenger built on Archon needs no messaging server. Each user runs the app on their own wallet, on their own device, and the app talks only to a node: a message is a dmail (chapter 8), a vault on the node that only its sender and recipients can read, and a notice tells each recipient's wallet where to find it. The messenger uses dmail rather than DIDComm because dmail needs nothing but a node, while DIDComm needs a relay and a recipient that has published an endpoint; a dmail also waits on the node for a recipient who is offline, which is what a messenger needs most. DIDComm is the choice for an app whose users are reached through DIDComm software outside Archon (chapter 8, "Which one to use").

A contact is a DID saved under a name in the wallet with `addAlias`. A user can give the DID itself, read from a QR code or a link, or an address `name@domain`, which `checkAddress` looks up by asking the domain (chapter 5). The address belongs to the DID only because the domain says so, so the app shows the DID beside the name and keeps the DID, never the address (chapter 14). The example below adds a contact by DID, since an address needs a domain that answers over HTTPS.

A group chat is a group (chapter 7) owned by whoever starts it, whose members are the chat's members. A dmail cannot name a group, so a message to a chat is one dmail to everyone in the group when it is sent, and its subject names the chat. That is also how someone removed from a chat stops receiving it: the chat's owner removes them from the group, and every later message is encrypted to the members left. Each member reads the group from their own node, so a member whose node has not yet received the owner's change still sends to the old list: on `hyperswarm` that takes seconds, and until it arrives the removed member can receive what that member says. Only the owner's own sends are sure to leave the removed member out at once, so a chat that needs that has members pass their messages to the owner, who sends them on. They keep the messages they received before, which are separate dmails they can still read. Anyone can write a chat's DID in a subject, so the app shows a message in the chat only when its author is in the chat now, and otherwise as a message to the user alone. The author is the dmail's controller at its first version, as with a challenge's response (chapter 5), since a dmail can be transferred like any asset.

<!-- example: worked-examples/messaging/messaging.ts -->

A recipient who is offline finds their messages when the app next calls `refreshNotices`, which the app does when it starts and then from time to time. The dmail stays on the node for as long as its vault exists, but its notice expires after seven days and is shared between nodes on a best-effort basis, so a production app also lets a user ask a contact to send again, or the sender sends a new notice for a dmail that was not answered. Nothing tells the sender that a message arrived or was read; an app that shows that sends a receipt as another message.

What the messenger keeps private, and from whom:

- There is no app server, so nothing in between holds messages, contacts or keys. The wallet holds the user's keys and contacts, and backs them up as chapter 3 describes.
- The node, and anyone who reads it, cannot read a message: its text and its list of recipients are encrypted to the vault's key, which only the sender and the recipients hold.
- The node, and anyone who reads it, can see who wrote to whom and when: the dmail's creator is the sender, the notice names the recipients, and each version has a time. A group is a public asset, so a chat's members and owner are public too. An app that must hide who talks to whom from anyone reading a node can use DIDComm with `{ anoncrypt: true }` (chapter 8): then only the relay sees envelopes, and an envelope names the recipient's key and not the sender's, so the recipient learns who sent it only from what the message says.
- There is no forward secrecy. A message is encrypted to keys derived from each user's recovery phrase, so anyone who obtains a user's phrase can read every message the user could read, past and future. A messenger that needs forward secrecy, as Signal provides, needs keys that change with each conversation, which dmail does not have.

The example keeps the chat's DID in memory. A production app stores its users' chats and contacts in the wallet, as aliases, so that they survive a restart and travel with the wallet's backup.

## An exchange with an age check

An exchange sells items that users own: each item is an asset, and selling it transfers the asset to the buyer with `transferAsset`, as the provenance record above passes an item from hand to hand. Some items may be bought only by adults, and the buyer proves it with a credential (chapter 6) from an issuer the exchange trusts to check ages.

Only an asset's controller can transfer it: `transferAsset` writes a new version of the asset, which the node accepts only when it is signed by the controller of the version before. So an exchange that is to deliver what it sells has to hold it. Here the seller transfers an item to the exchange, waits for the transfer to be anchored, and then lists it, and the exchange transfers it to the buyer once it has been paid, or back to the seller who withdraws it. The exchange knows who the seller is from the item's history (`resolveVersions`): the controller of the version before the transfer to the exchange signed that transfer. Listing, withdrawing and buying each start with an answer to a challenge of the exchange's (chapter 5), so the exchange knows who is asking, and it lists an item only for the identity that transferred it and returns it only to that identity. Each challenge is for one action on one item, and for listing or buying at one price, which its `description` states so that the user's wallet shows what they agree to; the exchange refuses an answer for anything else, and a buyer's answer for a listing that has changed since. Each comes with a secret, as in the community above.

The items are on a chain registry (`BTC:mainnet` here), and the exchange counts an item as its own only once the transfer to it is anchored. Until then the transfer can still be replaced: a seller who signed a second transfer of the same version can release it, and of two competing successors that neither is anchored, every node keeps the one with the lower operation CID (chapter 1), so the item could go to the seller's accomplice after the sale. `confirmed` is not enough to rule this out on a registry that does not anchor, where an unanchored version can be reported as confirmed; the anchoring block, `timestamp.upperBound`, is. The exchange's own transfers to buyers and back to sellers need no wait, since the exchange signs nothing competing; a buyer who wants the same certainty waits for the transfer to them to be anchored. The example anchors its transfers itself with `anchor` from [`node.ts`](examples/publishing/node.ts), as the publishing site does.

The age credential says only `over18: true`, and nothing else about its subject. A holder presents a credential whole, with every claim in it: Keymaster has no way to show some claims of a credential and hide the rest. So the issuer, which checks a birth date, puts only the answer in the credential, and the exchange learns that the issuer found the buyer over 18, never the date. The challenge for an item for adults asks for a credential of that schema from the issuers the exchange trusts, and `verifyResponse` matches only when the buyer presents one that is valid and not revoked. It does not check the credential's dates or what it says, so the exchange checks that the credential is about the buyer, says `over18: true`, and is in force now.

The exchange takes the listing off before it awaits the payment, so two buyers at once cannot both pay for one item, and puts it back if the payment is refused. A payment whose outcome is not known, as after a timeout, keeps the item off sale, so that it cannot be sold twice, until `settle` asks the payment's outcome again by the reference the exchange gave it, and sells or relists the item. An item owed or unsettled cannot be listed again. Listing, withdrawing, buying, settling and delivering take turns, because each reads what the exchange holds and changes it across awaits. Once paid, the item is owed to the buyer, and the exchange transfers it. Payment and transfer are not one step, and either can fail; the order makes the failure safe. A payment refused transfers nothing. A transfer that fails after the payment leaves the item with the exchange, where nobody else can move it now that the transfer to the exchange is anchored, so the exchange tries again; trying again after a transfer that did happen changes nothing, because `transferAsset` returns true when the asset already has that controller. The example is paid from a ledger so that it runs without a mint; a real exchange takes ecash with `receiveCashu` or a Lightning payment (chapter 9), as the paid API above does. A seller who withdraws an item is owed it back in the same way, so a transfer back that fails is tried again too. A real exchange stores what is owed, what is unsettled and what each seller is paid, since a restart would otherwise lose them.

<!-- example: worked-examples/exchange/exchange.ts -->

Holding the items is a choice about whom each side trusts. The buyer trusts the exchange to deliver what it took payment for, and the seller trusts it to pay them and not to give the item away; neither has to trust the other. Without the exchange in the middle, the seller would keep the item and transfer it after being paid, and the buyer would trust the seller to do so. Either way the item's history shows every holder, and anyone can check that the seller held the item before the sale and the buyer holds it after (see Product provenance above). It does not show that the item is what its description says, which only the maker can vouch for.

The buyer's DID is in every credential and every answer, so an exchange can link everything one identity bought, and so can an issuer that sees the credential presented. A buyer who does not want purchases linked to an identity they use elsewhere uses one for buying alone, with its own credential.

A production exchange keeps its listings, the items it owes and what it owes each seller in storage, so that a restart neither forgets a sale nor delivers it twice, and goes through what it owes when it starts. It pays sellers, for example by sending them ecash, and lists items by what their assets say, which the seller wrote and the exchange shows as the seller's description.

## An agent that pays for an API

An AI agent that buys what it needs pays from a wallet of its own, never from its owner's (chapter 11). Here the agent buys forecasts from the paid API above, which serves only agents whose operator it knows: it is started with the credentials it requires, so its challenge asks for a credential of the owner's schema issued by the owner, and `verifyResponse` matches only when the agent presents one that is valid and not revoked. The agent signs in by answering that challenge with its own key, as in chapter 11, and pays each call with `payCashuRequest`. Paying a node's own API by L402 works the same way, through chapter 9's `l402.ts`; the test stack's Drawbridge does not charge, so this example pays an app's API in ecash instead.

The agent checks each payment against its budget before it pays, and counts the payment as spent before anything is awaited, so two payments made at once cannot both fit in what is left. A payment that fails stays counted, because the wallet can fail after setting the ecash aside, and that ecash is not spendable until it is reclaimed. It also refuses a request for more than it pays for one call, and gives `payCashuRequest` that amount as `max`.

<!-- example: worked-examples/agent/agent.ts -->

The budget is in the agent's configuration, and the agent enforces it, so it holds only as far as the agent's own software does what it should. The limit the owner can rely on is the amount it gives the agent: the agent cannot spend ecash it does not hold. So the owner funds the agent with no more than it is willing to lose, and tops it up as needed. A spending limit could also be a claim in the owner's credential, but that is still a statement that only the agent, or a service that chooses to read it, enforces.

What the owner sees afterwards is the agent's word: its record of what it paid for, and what is left in its wallet. The two agree with what the owner gave it, but neither shows that the forecasts were bought; only the API's own records would, and this API keeps none.

To stop the agent, the owner revokes the credential, and the API refuses to sign the agent in again. A session the agent started before the revocation lasts until it expires, an hour in this API, unless the API checks the credential again at each call. The owner cannot take ecash out of the agent's wallet, since it is the agent's; the agent sends back what is left when told to, and what the owner put at risk is only what it gave.

The example keeps the budget and the record in memory, so a restart forgets what was spent. An agent that keeps running stores them, so that a restart does not give it its whole budget again.
