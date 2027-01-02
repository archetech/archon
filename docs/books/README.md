# Books

Books about building on Archon. Each book is a folder here: its finished chapters are in the folder itself, each with its examples' code and the output the book's tests recorded, and what the chapters are written from is in its `source/` folder.

- [Building apps on Archon](building-apps/README.md): from an empty project to a working app, with identities, sign-in, credentials, shared data, messaging, payments and publishing, for developers and for AI agents. [The whole book in one file](building-apps/building-apps.md), and [llms.txt](building-apps/llms.txt) for an AI agent that loads only what it needs.

## How a book is made

A book's `source/` holds `book.json`, with its title and the order of its chapters; `README.md`, its title page and contents; one Markdown file per chapter, named for its subject; and `examples/`, one folder per chapter. A chapter never contains code: a line `<!-- example: identity/aliases.ts -->` names a file in `examples/`. `node scripts/book.mjs` writes the finished book from the source, numbering the chapters in the order of `book.json`, and `node scripts/book.mjs --check` fails when what is committed is out of date.

Every book's examples share `lib/book.ts` and `lib/book.py`, which give an example its wallets and its node. The tests in `tests/books` run them: `examples.test.ts` in process, and `stack.test.ts` the examples listed in `tests/books/<book>/stack.json` against the test stack. `tests/books/<book>/not-run.json` lists the examples that cannot run, with the reason the book shows instead.

## Publishing a book on Memeplex

After a release, `node scripts/publish-book.mjs building-apps v0.17.0` publishes the book as that release has it, or brings its publication up to that release: one article for each chapter and one for the title page, and a collection that lists them. It uses the Keymaster at `ARCHON_KEYMASTER_URL` with `ARCHON_ADMIN_API_KEY`, whose wallet must hold the author's identity, and it anchors every object on `BTC:mainnet`. `--dry-run` shows what it would do. The DIDs are in the book's `source/published.json`. Commit that file after a run. A new release keeps the DIDs; if the run published a new chapter, also run `node scripts/book.mjs`, which ends each page with the DID of its Memeplex edition, and commit what it writes.
