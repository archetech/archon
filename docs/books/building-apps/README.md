# Building apps on Archon

*The examples in this book were checked against Archon 0.18.0.*

> How to build decentralized apps on Archon: identities, sign-in, credentials, shared data, messaging, payments and publishing, for developers and for AI agents.

This book walks a developer from an empty project to a working app on Archon. Each chapter covers one part of what an app needs, with examples that the book's tests run, so the code shown works with the version of Archon the book was built for. Chapter 11 is written for AI agents, and `llms.txt` lists every chapter for an agent that loads only what it needs.

## Chapters

- [1. What a decentralized app is on Archon](decentralized-apps.md): DIDs as accounts the user owns, nodes and registries, agents and assets, and what an app keeps.
- [2. Setup](setup.md): choosing a node and a Keymaster, wallet storage and the packages.
- [3. Identity](identity.md): creating and resolving identities, names in a wallet, public data, keys, backups and repair.
- [4. Data](pointers.md): a DID as a pointer to data that only its controller can change, and storing, reading, streaming and downloading content by CID.
- [5. Sign-in](sign-in.md): challenges and responses, getting a challenge to a wallet, Herald and sessions.
- [6. Credentials](credentials.md): schemas, issuing, holding, asking for, revoking and verifying credentials.
- [7. Shared data](shared-data.md): groups, vaults, encryption for one DID, polls, files and images.
- [8. Messaging](messaging.md): dmail and DIDComm, and when to use each.
- [9. Payments](payments.md): Lightning, L402 and Cashu.
- [10. Publishing](publishing.md): Memeplex objects, grants, kinds and reading them back.
- [11. Agents](agents.md): an AI agent's own identity, the MCP server and what an agent should not do.
- [12. Running it in production](production.md): nodes, Drawbridge, Compose profiles, backups, monitoring and upgrades.
- [13. Worked examples](worked-examples.md): ten complete apps, among them a credential-gated community, a paid API, a publishing site, a notary and an exchange with an age check, and signing in to an existing app through Herald.
- [14. Security](security.md): what anyone can do on a node, and what an app must get right.

## Reading the examples

An example is a TypeScript module whose default export is an async function. The function is given a Keymaster with a new, empty wallet, a way to make another one on the same node (a second user, or a second device), the node itself, and a `log` function; `book.ts` in `docs/books/lib`, which every book's examples share, describes them. A Python example is a script that prints what it shows. Most pass an async function to `run` from `docs/books/lib/book.py`, which calls it with the same things in snake case, its Keymasters connected to the node at `ARCHON_GATEKEEPER_URL`; `setup/service.py` reads its settings itself. The Python examples run against the test stack, except those that anchor on `BTC:mainnet`, listed in `tests/books/building-apps/chain.json`, which run in the same suite against the book's test node (`tests/books/chain-node.ts`): the in-process node of the TypeScript examples served over HTTP, with a Memeplex indexer at `/memeplex` and `POST /book/anchor` in place of a chain mediator, which `anchor` in `book.py` calls. Under each example is the output it printed when the book was built, with DIDs, content identifiers, times and keys replaced by numbered placeholders such as `did:cid:…1`.

To run the examples from a checkout of the repository, after `npm ci` and `npm run build` (and, for `agents/mcp.ts`, `npm rebuild --ignore-scripts -w @didcid/mcp-server`, which links the MCP server's command once its build exists):

- An example that runs in process, against an in-memory node: `NODE_OPTIONS=--experimental-vm-modules npx jest tests/books/examples.test.ts -t "identity/aliases.ts"`, naming the example's file under `source/examples/`. Without `-t` it runs them all.
- An example listed in `tests/books/building-apps/stack.json`, which needs running services. **Do this in a separate clone, on a machine where no node is running:** `generate_test_env.sh` replaces `.env`, `start-node-ci` stops whatever Compose stack the checkout runs, and the test stack replaces the Keymaster service's wallet. Start the test stack with `(cd tests/cli-tests && ./generate_test_env.sh)`, `./start-node-ci cli typescript typescript` and `tests/books/start-stack.sh typescript typescript`, then run `npm run test:book-stack -- -t "payments/cashu.ts"`. The Python examples in that list need the two Python packages installed for the interpreter that runs them, `python3` or the one named in `BOOK_PYTHON`: `python3 -m pip install ./python/keymaster ./python/keymaster_sdk`, as CI does. The stack uses Docker and this machine's ports, as CI runs it.

## License

The text of this book is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The examples are licensed under the repository's MIT license, so code copied from the book into an app is under the same license as the code it calls.

*Memeplex edition (v0.17.0): [did:cid:bagaaierajgc7gdvcaxuydrahk5q3z3f5pus5lkj53zot5ggv2i7so73wkmjq](https://4tress.org/memepool/p/did:cid:bagaaierajgc7gdvcaxuydrahk5q3z3f5pus5lkj53zot5ggv2i7so73wkmjq)*
