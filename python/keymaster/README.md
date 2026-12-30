# Python Keymaster Library

Reusable Python implementation of the Archon Keymaster business logic.

This package is intended to hold the core wallet, DID, crypto, and asset
behaviors independent of any specific HTTP service runtime. It also exposes
the Python `keymaster` CLI, which mirrors the TypeScript Keymaster CLI command
surface while using this library in-process against a Gatekeeper HTTP endpoint
and local wallet file.

## Install

```bash
pip install archon-keymaster
```

For local development from a repo checkout:

```bash
pip install -e python/keymaster
```

## CLI usage

Configuration comes from the environment, or from a `.env` in the directory you
run from, as with the JS CLI. A variable already exported wins over the file.

```bash
cat > .env <<'ENV'
ARCHON_PASSPHRASE=your-passphrase
ARCHON_GATEKEEPER_URL=http://localhost:4224
ARCHON_WALLET_PATH=./wallet.json
ENV

keymaster --help
keymaster create-wallet
keymaster create-id alice
keymaster list-ids
```

## Exit status

A command exits with status 0 when it did what it was asked and 1 when it did
not, as the TypeScript CLI does. A write the node refuses is a failure: the
command prints `Update failed` on standard error, prints no `OK`, and exits 1.

## Memeplex

The `memeplex-*` commands publish [Memeplex](../../docs/plans/memeplex-reference-1436.md)
objects as the current ID, under its own key (`-r <registry>`) or under a grant
to it (`--grant <id>`), with the same arguments, checks and output as the
TypeScript CLI ([packages/keymaster/README.md](../../packages/keymaster/README.md#memeplex)).
Each command except `memeplex-status` takes `--identity <name or DID>` to act
as another identity of the wallet without changing the current ID:

| Command | Description |
|---|---|
| `memeplex-request-grant <name> [--registries <a,b>] [--actions <a,b>]` | Ask a user for a Memeplex grant to the current ID, with a link a wallet opens |
| `memeplex-publish <file> (--grant <id> \| -r <registry>) [--body <file>] [--pdf <file>] [--source <file>]` | Publish a Memeplex object from a JSON file of its fields |
| `memeplex-edit <id> <file> [--body <file>] [--pdf <file>] [--source <file>]` | Replace a Memeplex object the current ID holds |
| `memeplex-withdraw <id>` | Withdraw a Memeplex object the current ID holds |
| `memeplex-hand-over <id> [grant]` | Hand an object to its author, or to the client of a grant from its author |
| `memeplex-continue <id> [file] [--grant <id>] [--version-id <versionId>] [--body <file>] [--pdf <file>] [--source <file>]` | Continue a publication the current ID does not hold, with a new object |
| `memeplex-status <id>` | Show what the node's Memeplex indexer reports for an object |

The library validates objects against the Memeplex schemas, which the package
carries as a copy of `share/schema/memeplex/v1`. `memeplex-status` reads the
node's indexer through Drawbridge's `/memeplex` mount, so `ARCHON_NODE_URL`
has to be a Drawbridge with the indexer (the `memeplex` profile).

## CLI environment variables

| Variable | Default | Description |
|---|---|---|
| `ARCHON_NODE_URL` / `ARCHON_GATEKEEPER_URL` | `http://localhost:4224` | Gatekeeper HTTP endpoint |
| `ARCHON_WALLET_PATH` | `~/.archon/wallet.json` (`wallet.db` for sqlite), or `./wallet.json` if one is already there | Path to wallet file. The default follows you between directories |
| `ARCHON_WALLET_TYPE` | `json` | Wallet backend: `json` or `sqlite`. The same file the TypeScript CLI opens |
| `ARCHON_PASSPHRASE` | *(asked for)* | Wallet passphrase. For automation; the environment is a poor place for a secret |
| `ARCHON_PASSPHRASE_FILE` | `~/.archon/passphrase` | File holding the passphrase. Read if it exists, so answering the CLI's offer to save ends the asking |
| `ARCHON_DEFAULT_REGISTRY` | `hyperswarm` | Default registry for new DIDs |
