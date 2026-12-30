# A book about building apps on Archon (#2324)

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

The Archon version a chapter was checked against is not written by hand. Every build of the book runs every example, so the build states the version in the root `package.json` as the version it was checked against.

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

The book is published as a Memeplex collection: each chapter is an article (a `post` with a title, whose body is the chapter's built Markdown), and the collection lists the chapters, with headings for its parts. Entries name chapters without a `version`, so the collection follows each chapter's latest version. Each chapter states `part-of` the collection, so the indexer shows each chapter as published in the book, with Previous and Next.

`scripts/publish-book.mjs` does this with a Keymaster, as the author:

1. it publishes each chapter that has no DID yet as an article with Keymaster's `memeplexPublish`, under the author's own key and with no grant, on a permitted registry; this stores the chapter's Markdown as the article's body;
2. it builds the collection document from `docs/book/README.md`'s table of contents and the chapters' DIDs, checks it with `readCollectionOrWhy` from `@didcid/memeplex` and stops on any problem it reports, because the client library checks only the collection object and the indexer ignores a document that breaks a rule; it stores the document on the node and publishes or edits the collection with `publishOwn` and `editOwn` from `@didcid/memeplex/client`, with `content` set to the reference `{ cid, type: "application/json", bytes }` of the stored document; neither Keymaster publishes a collection yet (#2350), and once one does, this step uses `memeplexPublish` too;
3. it edits each chapter with `memeplexEdit`, giving all its fields, its Markdown as the body and a `part-of` relation to the collection's current version, since an edit replaces every field of the object; a chapter that has not changed and already states `part-of` is left alone.

It keeps the DIDs it published in `docs/book/published.json`, so a later run edits the same objects instead of creating new ones. It runs by hand for a release, not in CI, because publishing anchors operations on a chain and is signed with the author's key.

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
- **Who is named as the author: a person, or a group DID?** This decides whose key signs the Memeplex publication in step 9. It is not needed before then.
- **Under an open license, and which?** Recommended: the text under CC BY 4.0, and the examples under the repository's MIT license, so that code copied from the book into an app carries the same license as the code it calls.

## Limits

- An example that needs a service outside the test stack, such as a Lightning payment, is in the book but not run in CI, and `not-run.json` says why.
- The Memeplex publication follows the repository only when someone runs `scripts/publish-book.mjs`.
