# A book about building apps on Archon (#2324)

> **Layout since #2421.** The book moved from `docs/book/` to `docs/books/building-apps/`, to leave room for more books. Its source (`book.json`, the README, the chapters and `examples/`) is in `source/`, with chapters and example folders named by subject instead of `NN-`; the built book (chapters, `README.md`, `building-apps.md` in place of `archon-book.md`, and `llms.txt`) is the folder itself, in place of `built/`. The shared harness is `docs/books/lib/book.ts` and `book.py`, the tests are in `tests/books/`, and the lists are in `tests/books/building-apps/`. The paths and chapter numbers below are those of the time they were written.

## Problem

The documentation explains each part of Archon on its own: 14 animated walkthroughs, two white papers, the scheme, design documents, the Gatekeeper and Keymaster API references, and operations guides (`docs/index.md`). Nothing walks a developer from an empty project to a working app. Nothing says which parts an app needs, how to combine them, or how to choose between them: a Keymaster library in the app or a Keymaster service, which registry, what goes in a vault and what is published on Memeplex.

Agents have the same gap, and it costs more. An agent reads what it is given literally and cannot ask which of three similar documents is current; #1582 showed this for the deployment guide.

## Goal

A book about building decentralized apps on Archon, for two readers:

- human developers building an app on DIDs, credentials, vaults, dmail, DIDComm, Lightning, Cashu or Memeplex;
- AI agents that build such apps, or that use Archon themselves through the MCP server (`packages/mcp-server`).

It covers the outline in #2324: what a decentralized app is on Archon, setup, identity, sign-in, credentials, shared data, messaging, payments, publishing, agents, production, and worked examples. It is published in three places: as Markdown in this repository, on the docs site, and on Memeplex as a collection. Every example that CI can run is run there, so a change to an API that breaks one fails a check. An example that CI cannot run is listed with the reason, in a list that CI checks.

## Design

### Source

The book lives in `docs/book/`, one Markdown file per chapter (`01-decentralized-apps.md` and so on), and a `README.md` with the table of contents. A chapter changes in the same pull request as the code it describes. It follows the plain technical English rule in `AGENTS.md`.

Each chapter starts with a short header:

- what the reader will have at the end of it;
- what it needs: earlier chapters, a node, a service;
- which examples it runs, by file name.

The Archon version a chapter was checked against is not written by hand. Every build of the book runs every example that CI can run, so the build states the version in the root `package.json` as the version those examples were checked against. A chapter with an example on the not-run list says so beside that example.

### Examples

Code in the book is never typed into the Markdown. Each example is a file in `docs/book/examples/<chapter>/`, and a chapter includes it with a marker:

```markdown
<!-- example: 03-identity/create-and-resolve.ts -->
```

`scripts/book.mjs` copies each example into the chapter at build time, with the output the test recorded under it. The Markdown in the repository therefore holds only prose and markers, and an example cannot differ from the code that runs.

Examples run in two ways, depending on what they need:

- **In-process.** An example that needs only a Keymaster and a Gatekeeper runs against an in-memory Gatekeeper, an in-memory IPFS and an in-memory wallet, as `tests/keymaster/*` do today. This covers identity, credentials, groups, vaults, polls, dmail, names that need no Herald, and Memeplex objects written with the Keymaster commands. A Jest suite, `tests/book/examples.test.ts`, runs these with the unit tests.
- **Against the test stack.** An example that needs a service runs against the Docker stack that `start-node-ci` starts for the CLI tests in `docker-build-test.yml`, as a new Jest config run after them. That stack runs the Gatekeeper, Keymaster, Drawbridge, the DIDComm relay and a Cashu mint. It does not run Herald, so the book's job also starts Herald, for sign-in and addresses. The MCP server is not a Compose service: an example that uses it starts the server over stdio against the stack's Keymaster, as `tests/mcp-server/stdio.test.ts` does.

An example whose service is not in that stack, such as paying a Lightning invoice, is listed in `tests/book/not-run.json` with the reason. The list is checked: an example on it that the stack can run, or a marker that names neither a run example nor a listed one, fails the suite. This works the same way as the allowlists in `tests/wallet/ui-capability-parity.test.ts`, which make a gap a written decision instead of one nobody noticed.

Recorded output is compared after DIDs, CIDs, keys and times are replaced with stable placeholders (`did:cid:…1`), so an example's output in the book reads like a real run and does not change on every run.

### Machine-readable forms

`scripts/book.mjs` writes three outputs to `docs/book/built/`:

- one Markdown file per chapter with its examples and outputs included, which the docs site serves;
- `archon-book.md`, the whole book as one file;
- `llms.txt`, an index listing each chapter's title, one line on what it covers, and its address, following the llms.txt convention, so that an agent can load the whole book or only the chapter it needs.

The outputs are committed, and CI checks that they match what the script writes (`node scripts/book.mjs --check`), as the Memeplex validators are checked against their schemas. Committing them means the docs site needs no build step of its own.

`scripts/ci-affected.sh` decides which jobs a change runs. It treats a change to any `.md` file as documentation only and skips the unit tests, except for `docs/scheme.md` and the Memeplex reference, and it runs the jobs against the test stack (`e2e`) only for changes to the images or to the tests that drive them, such as `tests/cli/`. A change to `docs/book/` or `tests/book/` sets both `unit` and `e2e`, so a change to a chapter or an example runs both example suites and the `--check`. `tests/ci/ci-affected.test.ts` gets cases for both.

### Docs site

The docs site is GitHub Pages from `docs/`, which renders Markdown. `docs/index.md` gets a "Building on Archon" section that links the book's table of contents, `archon-book.md` and `llms.txt`.

### On Memeplex

The book is published as a Memeplex collection: each chapter is an article (a `post` with a title, whose body is the chapter's built Markdown), and the collection lists the chapters in the book's order. The book has no parts, so the list has no headings. Entries name chapters without a `version`, so the collection follows each chapter's latest version. Each chapter states `part-of` the collection, so the indexer shows each chapter as published in the book, with Previous and Next.

`scripts/publish-book.mjs <book> <release tag>` does this through a Keymaster service, with `memeplexPublish` and `memeplexEdit`. It reads the built book from the release's tag, so the version the book says it was checked against is a released one, and it makes each link to a file outside the book absolute: to the docs site for an HTML page, and otherwise to that tag on GitHub.

1. It publishes each chapter that has no DID yet, under the author's own key and with no grant, on `BTC:mainnet`. The chapter's heading is the article's title, its line in the contents is the summary, and the rest is the body. What the title page says about the book (how to read the examples, and the license) is an article before the first chapter, "About this book"; as the collection's `text` it would be shown in place of the contents. Each article's `original` is its page on the docs site.
2. It publishes the collection, or edits it if it has changed: the line under the book's title is its summary, and the articles' DIDs are its entries.
3. It edits each chapter to state `part-of` the collection's current version. An object that is already as it should be is left alone.

Each page of the built book ends with a line naming the DID of its Memeplex edition and the release that edition is from, since the page may be ahead of it. The line is not published. The page and the article so name each other, which shows a reader that they belong together.

It keeps the author and the DIDs in `docs/books/<book>/source/published.json`, so a later run edits the same objects instead of creating new ones, and one that stopped part way can be run again. If it stopped while an object was being published, the next run asks for that object's DID instead of publishing it twice. It runs by hand for a release, not in CI, because publishing anchors operations on a chain and is signed with the author's key.

## Chapters

A chapter on the DID as a pointer and on storing content by CID was added later as chapter 4 (#2384), so chapters 4 to 13 below are chapters 5 to 14 of the book, and their example folders are numbered to match.

Each chapter below lists what it covers, in order, and its examples. An example is marked **in-process**, **stack** or **not run**, as described under Examples. The Keymaster methods named are those of `KeymasterInterface` in `packages/clients/src/keymaster-types.ts`, which the library, `KeymasterClient` and the Python SDK all provide.

### 1. What a decentralized app is on Archon

No code. The reader learns the model the rest of the book relies on.

- **A DID is an account the user owns.** It is created and controlled with keys in the user's wallet, a browser extension, a phone or a web wallet, and an app never holds those keys. An app proves who a user is by asking their wallet, never by storing a password.
- **Nodes and registries.** A node stores and resolves DIDs; a registry is where a DID's operations are ordered: `local`, `hyperswarm`, or a chain such as `BTC:mainnet`. What "confirmed" means, and that it means anchored, not final. One paragraph and a link to [One History, Everywhere](../presentations/convergence.html) for how nodes agree.
- **Agents and assets.** An agent DID has keys; an asset DID (a credential, a group, a vault, a file, a Memeplex post) is controlled by an agent.
- **What an app keeps and what it never keeps.** An app may have its own DID and wallet for what it signs itself, such as issuing credentials or publishing for users under a grant. It does not keep users' keys, and it does not copy what a node already does.
- **Choosing the parts.** A table from need to chapter: sign-in (4), proving facts about a user (5), shared or private data (6), messages (7), payments (8), publishing (9), an AI agent (10).

### 2. Setup

- **Which node.** A public node, or a local one: the minimal stack from the deployment guide (`docker/compose/minimal.yml`), what it runs, and when an app needs its own.
- **Which Keymaster.** The Keymaster library in the app's own process, with a `GatekeeperClient` pointed at a node, a wallet store and a passphrase; or a Keymaster service called with `KeymasterClient` (TypeScript) or `keymaster_sdk` (Python), with the admin key. The trade-off: the library keeps the wallet in the app; the service is shared, has one current identity, and every caller sees it.
- **Wallet storage.** The wallet stores (a JSON file, SQLite, Redis, MongoDB, and the browser's stores), encryption with the passphrase, and the recovery phrase (`decryptMnemonic`).
- **Packages.** `@didcid/keymaster`, `@didcid/clients`, `@didcid/memeplex`, and the Python `archon-keymaster` and `keymaster_sdk`, with what each depends on.

Examples:
- `02-setup/library.ts`: a Keymaster library with a JSON wallet, `newWallet`, `createId`, `listIds`. In-process.
- `02-setup/service.ts` and `02-setup/service.py`: the same through a Keymaster service. Stack.

### 3. Identity

- **Creating an identity:** `createId` with a registry, and what the registry choice costs and gives: `hyperswarm` is fast and free, a chain is slower, costs a fee and orders operations for good.
- **Resolving:** `resolveDID`, the document, its data and its metadata, `confirm`, `versionTime`, `versionSequence` and `versionId`.
- **Names in the wallet:** `addAlias`, `listAliases`, and the rules that a name contains no slash and does not consist only of dots, because a name is used in a path and a path's `.` and `..` segments are removed.
- **Public data on the DID:** `mergeData` and `updateDID`, and publishing a site (`publishSite`) as the identity's own claim.
- **Keys:** what rotating a key does, `backupId` and `recoverId`, `backupWallet` and `recoverWallet`, and `checkDID` and `repairDID`.
- **Several identities in one wallet:** `setCurrentId`, and passing an identity to the commands that take one.

Examples:
- `03-identity/create-and-resolve.ts`: create, resolve, resolve at an earlier version. In-process.
- `03-identity/aliases.ts`. In-process.
- `03-identity/backup-and-recover.ts`: back up a wallet to its DID, recover it from the phrase into an empty wallet. In-process.
- `03-identity/repair.ts`: `checkDID` on a healthy identity. In-process.

### 4. Sign-in

- **Challenge and response:** the app creates a challenge (`createChallenge`), the user's wallet answers (`createResponse`), and the app checks the answer (`verifyResponse`). Who responded is the response's creator at its first version.
- **Getting the challenge to the wallet:** an `archon://auth?challenge=<DID>` link, a QR code, and a web wallet's `?challenge=` address; the wallet posts its response to the challenge's `callback`, which is not the browser that asked, so the browser collects the sign-in afterwards (the pattern Memepool uses).
- **Herald:** names (`name@domain`), its login, and its OAuth 2.0 / OpenID Connect provider, so an app that already speaks OpenID Connect can sign users in with a DID without handling challenges itself.
- **Sessions:** what the app keeps after sign-in and what it must not.

Examples:
- `04-sign-in/challenge.ts`: two wallets, one creating a challenge and the other answering it. In-process.
- `04-sign-in/web-login.ts`: a small Express app with `/challenge`, `/callback` and `/login`, signed in by a second wallet. In-process.
- `04-sign-in/herald-oidc.ts`: an OpenID Connect sign-in through Herald. Stack.

### 5. Credentials

- **Schemas:** `createSchema`, `getSchema`, `testSchema`.
- **Issuing:** `bindCredential`, `issueCredential`, `sendCredential`, and what an issuer publishes.
- **Holding:** `acceptCredential`, `listCredentials`, `publishCredential` and `unpublishCredential`.
- **Asking for credentials:** a challenge that names the credentials it wants, and a response that presents them; the five checks `verifyResponse` makes.
- **Updating and revoking:** `updateCredential`, `revokeCredential`, `listRevocations`.
- **Verifying as of a past time.**
- **Sending a credential over DIDComm:** `sendCredentialDidComm`, `acceptCredentialDidComm`, linked to chapter 7.

Examples:
- `05-credentials/issue-and-verify.ts`: an issuer, a holder and a verifier. In-process.
- `05-credentials/revoke.ts`. In-process.
- `05-credentials/past-time.ts`. In-process.

### 6. Shared data: groups, vaults and polls

- **Groups:** `createGroup`, `addGroupMember`, `testGroup`, nested groups, and using a group as an access list.
- **Vaults:** `createVault`, `addVaultMember`, `addVaultItem`, `getVaultItem`; each member has their own key to the vault; what a node can and cannot see.
- **Encrypting for one DID:** `encryptMessage`, `encryptJSON` and their counterparts, for data that is not shared.
- **Polls:** `createPoll`, `addPollVoter`, `votePoll`, `sendBallot`, `viewPoll`, `publishPoll`, and who can see which ballot.
- **Files and images:** `createFile`, `createFileStream`, `createImage`, and the size limit a node sets.

Examples:
- `06-shared-data/members-only.ts`: a group, a vault shared with it, a member reading an item and a non-member refused. In-process.
- `06-shared-data/poll.ts`: a poll with three voters. In-process.
- `06-shared-data/file.ts`. In-process.

### 7. Messaging: dmail and DIDComm

- **dmail:** `createDmail`, `sendDmail`, `listDmail`, `fileDmail`, attachments, and notices (`refreshNotices`), with what stays public and what stays private.
- **DIDComm:** `publishDidComm`, `packDidComm` and `unpackDidComm`, `sendDidComm`, `receiveDidComm` and `ackDidComm`, the relay, and mediators (`mediateDidComm`).
- **Which one to use:** dmail lives on the node in a vault and needs no relay; DIDComm is a standard envelope delivered through a relay, and reaches software outside Archon.

Examples:
- `07-messaging/dmail.ts`: send, list and reply. In-process.
- `07-messaging/didcomm.ts`: two identities exchanging a message through the relay. Stack.

### 8. Payments: Lightning, L402 and Cashu

- **Lightning:** `addLightning`, `createLightningInvoice`, `payLightningInvoice`, `checkLightningPayment`, `publishLightning`, and zaps to a DID or a `name@domain` (`zapLightning`).
- **L402:** how a node's Drawbridge charges for its API with a Lightning invoice or a Cashu token, and how a client pays it; and how an app charges for its own API with invoices or Cashu payment requests instead.
- **Cashu:** what a mint is and what trusting one means, `addCashuMint`, minting (`createCashuMintQuote`, `claimCashuMintQuote`), `sendCashu` and `receiveCashu`, payments locked to a DID over DIDComm (`sendCashuTo`, `receiveCashuMessages`), payment requests (`decodeCashuRequest`, `payCashuRequest`), and recovery (`restoreCashu`).
- **Secrets and money in an app:** never log a token or an invoice preimage, and ask before paying.

Examples:
- `08-payments/cashu.ts`: mint from the stack's mint (its Lightning backend is fake), send and receive. Stack.
- `08-payments/cashu-to-did.ts`: send ecash locked to a DID over DIDComm. Stack.
- `08-payments/lightning.ts`: create and pay an invoice, and zap a DID. Not run: the test stack has no Lightning node.
- `08-payments/l402.ts`: pay a Drawbridge with L402 enabled. Not run: it needs Lightning.

### 9. Publishing: Memeplex

- **The model:** a publication is a DID whose data is a Memeplex object; who publishes it, the author, and the registries Memeplex permits; attribution, and why an object counts only once its registry anchors it.
- **Publishing as yourself:** `memeplexPublish` with a registry, `memeplexEdit`, `memeplexWithdraw`, and a body stored on the node.
- **Publishing for users, as a client:** grant requests (`memeplexRequestGrant`), the user's wallet creating the grant, publishing under it, and handing an object over (`memeplexHandOver`) and continuing one (`memeplexContinue`).
- **Object kinds:** `post` (an article is a post with a title; a boost or quote is a post with a target), `paper`, `reply`, `rating`, `tag`, `feed` and `collection`.
- **Conventions and fields:** a reaction is a tag whose value is a single emoji or that has an image (a custom emoji), and a pin is a tag whose value is `pinned`; `relations`, `mentions` and `passage` are fields of an object.
- **Reading:** an indexer, its reads, and `memeplexStatus`.
- **Running a site:** Memepool on a node, or on a host of its own with `docker/memepool-host`.

Examples:
- `09-publishing/own-post.ts`: publish, edit and withdraw an article under one's own key, anchored by the example itself, as `tests/memeplex/client.test.ts` anchors. In-process.
- `09-publishing/client-grant.ts`: a client requesting a grant, a user granting it, the client publishing for the user. In-process.
- `09-publishing/status.ts`: `memeplexStatus` read from an indexer started in the example's own process, as `tests/keymaster/memeplex.test.ts` does. In-process.

Memeplex permits only mainnet registries, and the test stack anchors on none, so no Memeplex example runs against the stack. The in-process examples anchor what they publish themselves. A test registry that would make grants valid elsewhere is not added.

### 10. Agents

- **An agent's own DID:** an identity for an AI agent, kept in a wallet the agent uses, and why it is not the user's identity.
- **Who stands behind it:** a credential from a person or an organization to the agent's DID, and a Herald name for the agent.
- **The MCP server:** configuring `packages/mcp-server` for an agent, the tools, read-only mode (`ARCHON_MCP_READ_ONLY`), and the confirmations it requires: `confirm` for changes to the wallet that cannot be undone, such as replacing it or removing an identity, `reveal` for showing a secret such as the recovery phrase, and `confirmPayment` for paying.
- **What an agent should not do:** hold a user's keys, or pay without a limit the user set.
- **Loading this book:** `llms.txt` and `archon-book.md`.

Examples:
- `10-agents/agent-identity.ts`: an agent identity with a credential from its operator. In-process.
- `10-agents/mcp.ts`: start the MCP server over stdio, list its tools and call one. Stack.

### 11. Running it in production

- **Node or public node,** and what each costs: a public node's limits and rate limits, a node's upkeep.
- **Drawbridge as the public front door:** what it exposes, its rate limits per address, `ARCHON_DRAWBRIDGE_TRUST_PROXY`, and L402.
- **Compose profiles** for the optional services, and the minimal stack.
- **Backups:** the wallet, its phrase and its backup on its DID, and what a node needs backed up.
- **Monitoring:** the observability profile, the dashboards and the alerts.
- **Upgrades:** releases, and following a node's version.

No examples run here: the chapter shows configuration and commands, each checked against `docker/compose` and `sample.env` by a test like those in `tests/ci`.

### 12. Worked examples

Three complete apps, each built from earlier chapters' code, each a directory under `docs/book/examples/12-*/` with its own test.

- **A credential-gated community** (`12-community/`): sign-in with a DID (chapter 4), a membership credential issued by the community (5), a group of members and a vault they share (6), and dmail to members (7). Its test signs in a member and a non-member and checks what each can read. In-process.
- **A paid API** (`12-paid-api/`): sign-in with a DID, a Cashu payment request for each call, received and checked by the app (8), and the answer encrypted to the caller (6). Its test pays from a second wallet with the stack's mint. Stack.
- **A publishing site** (`12-publishing/`): a small Memeplex client with its own DID that requests grants, publishes for its users and lists their publications from an indexer (9). Its test grants it from a second wallet, publishes, anchors what it published, and reads it back from an indexer in the same process. In-process.

### 13. Security

Added after the plan's steps (#2382). What an app should assume anyone can do on a node, and a list of what an app must get right, each pointing to the chapter that explains it. One in-process example, `13-security/claims.ts`: a name, a group membership and a transferred response, none of which is the named identity's doing.

## Steps

Each step is one pull request.

1. **The structure.** `docs/book/` with the table of contents and empty chapter files, `scripts/book.mjs` with its markers, outputs and `--check`, the in-process example suite with `not-run.json`, the `ci-affected.sh` exception, and one complete chapter to prove the path: chapter 3, Identity. The "Building on Archon" section in `docs/index.md`.
2. **Examples against the test stack.** The Jest config, the workflow step after the CLI tests, Herald in that job's stack, and starting the MCP server over stdio, proved with chapter 4, Sign-in.
3. **Chapters 1 and 2:** what a decentralized app is, and setup.
4. **Chapters 5 and 6:** credentials, and groups, vaults and polls.
5. **Chapters 7 and 8:** messaging, and payments.
6. **Chapters 9 and 10:** publishing, and agents.
7. **Chapter 11:** production.
8. **Chapter 12:** the worked examples. Each is a complete app in `docs/book/examples/12-*/` with its own test, built from earlier chapters' code: a credential-gated community, a paid API and a publishing site.
9. **Publishing on Memeplex:** `scripts/publish-book.mjs` and the first publication.

Steps 3 to 7 can be done in any order after step 2.

## Decisions for review

The four open questions in #2324, with a recommendation for each:

- **TypeScript only, or TypeScript and Python side by side?** Recommended: TypeScript in every chapter, and Python next to it where the Python SDK (`python/keymaster_sdk`) does the same. The Python SDK is a client of a Keymaster service, so its examples run only against the test stack. Showing both doubles every example, but it shows that the two Keymasters are drop-in replacements for each other.
- **One book, or a short guide for agents and a longer book for humans?** Recommended: one book. Chapter 10 is for agents, and `llms.txt` lets an agent load only what it needs. Two texts that cover the same ground drift apart, and an agent cannot tell which one is current.
- **Who is named as the author: a person, or a group DID?** Decided: Archetech's DID, which also publishes the Memeplex schemas. Its key signs the Memeplex publication in step 9.
- **Under an open license, and which?** Recommended: the text under CC BY 4.0, and the examples under the repository's MIT license, so that code copied from the book into an app carries the same license as the code it calls.

## Limits

- An example that needs a service outside the test stack, such as a Lightning payment, is in the book but not run in CI, and `not-run.json` says why.
- The Memeplex publication follows the repository only when someone runs `scripts/publish-book.mjs`.
