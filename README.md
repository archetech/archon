[![unit-test](https://github.com/archetech/archon/actions/workflows/unit-test.yml/badge.svg)](https://github.com/archetech/archon/actions/workflows/unit-test.yml) [![Coverage Status](https://coveralls.io/repos/github/archetech/archon/badge.svg?branch=main)](https://coveralls.io/github/archetech/archon?branch=main) [![DIF Recommended](https://img.shields.io/badge/DIF-recommended%20DID%20method-5b4b8a)](https://github.com/decentralized-identity/did-methods/blob/main/dif-recommended/findings-did-cid.md)

# Archon

Archon is a peer-to-peer decentralized identity platform built on the W3C **DID (Decentralized Identifier)** standard, and the reference implementation of `did:cid`, a [**DIF-recommended** DID method](https://github.com/decentralized-identity/did-methods/tree/main/dif-recommended). It lets anyone create, control, and resolve self-sovereign identities without a central authority — and without paying per-operation fees for routine use.

The protocol separates **DID creation** from **DID updates**: creation is instant and free, since a DID is derived from the content-address (CID) of its initial document in IPFS; updates are anchored to one or more pluggable registries (Hyperswarm for gossip-based propagation, Bitcoin mainnet/signet/testnet4 for blockchain-anchored consensus, with room for more). This split gives Archon the unusual combination of zero-cost identity creation with cryptographically verifiable, consensus-driven history.

An Archon node is a small constellation of interoperating microservices that you can run yourself in Docker:

- **Gatekeeper** — maintains the integrity of the local DID database and serves the resolution API. Available in TypeScript (default) or native Rust; see the [Gatekeeper flavor](#gatekeeper-implementation-flavor) section below.
- **Keymaster** — holds private keys, signs DID operations, and manages wallets, IDs, credentials, assets, groups, vaults, schemas, and polls. Available as a TypeScript service (default) or a Python service; see the [Keymaster flavor](#keymaster-implementation-flavor) section below.
- **Mediators** — connect the Gatekeeper to networks: a [Hyperswarm](services/mediators/hyperswarm) mediator for peer gossip, a [Satoshi](services/mediators/satoshi) mediator for Bitcoin-anchored registries, and optional Zcash/Ethereum/Solana blockchain mediators.
- **IPFS** — content-addressable storage layer underpinning `did:cid`.
- **Client apps** — a React wallet, a browser extension, a Gatekeeper admin UI, and a standalone Keymaster client UI, plus the `archon` and `admin` CLIs.

On top of the identity primitive, Archon ships higher-level building blocks: [verifiable credentials](docs/services/keymaster/README.md) (issue, bind, publish, reveal, revoke), encrypted messaging between DIDs, group membership, cryptographic vaults for arbitrary files, JSON-schema-backed assets, and DID-authenticated polls. Everything is wallet-centric and portable — wallets can be encrypted, backed up to a file, or sealed into a DID-anchored recovery blob.

Archon is designed to run either as a **full trustless node** (your own Gatekeeper + mediators + registries), as a **lightweight client** pointed at someone else's node, or anywhere in between. It is actively developed; the on-disk wallet and DID document formats, the HTTP APIs of Gatekeeper and Keymaster, and a growing Python SDK are all parity-tested across implementations.

For protocol internals and rationale, see the [white paper](docs/WHITEPAPER.md). For service-level documentation visit [archetech.github.io/archon](https://archetech.github.io/archon) or the per-service READMEs linked throughout this file.

## Governance

Archon is governed by the [Archonomicon](https://github.com/archetech/archonomicon). The `did:cid` protocol is defined by the [did:cid Method Specification](https://archetech.com/didcid-specs/), which every implementation here must follow, and protocol changes are made there first. See [GOVERNANCE.md](GOVERNANCE.md).

## Quick start

Recommended system requirements:

- GNU/Linux OS with [docker](https://www.docker.com/) for containerized operation
- node 22.23.4 and npm 10.9.2 for manual and local operation
- minimum of 8Gb RAM if operating a full trustless node

```
$ git clone https://github.com/archetech/archon
$ cd archon
$ cp sample.env .env
$ chmod 600 .env
$ for name in ARCHON_ADMIN_API_KEY ARCHON_PASSPHRASE; do sed -i "/^$name=/d" .env && printf '%s=%s\n' "$name" "$(openssl rand -hex 32)" >> .env; done
$ ./start-node
```

The services refuse to start while `ARCHON_ADMIN_API_KEY` is still the
`CHANGE_ME` placeholder from the sample, so the lines after `cp` make `.env`
readable only by you and replace the admin key and the wallet passphrase with
generated values. Keep `.env`, or at least `ARCHON_PASSPHRASE`: it encrypts the
wallet, and the wallet cannot be opened without it.

To run only the core services -- a gatekeeper, a keymaster and the hyperswarm
mediator that publishes DIDs to peers -- use the minimal compose file and its
own env sample, which carries just the variables that stack reads:

```bash
$ cp minimal-sample.env .env
$ chmod 600 .env
$ for name in ARCHON_ADMIN_API_KEY ARCHON_PASSPHRASE; do sed -i "/^$name=/d" .env && printf '%s=%s\n' "$name" "$(openssl rand -hex 32)" >> .env; done
$ docker compose --env-file .env -f docker/compose/minimal.yml up
```

The default `docker-compose.yml` keeps optional fragments included, but gates
their services with Docker Compose profiles. Set `COMPOSE_PROFILES` in `.env`
to enable the optional parts of the stack you want, such as `pinning` for the
generic IPFS Pinning Service API mediator.

### Keymaster Onboarding

For a local Keymaster wallet and identity without running a full node, use the hosted installer:

```bash
curl -fsSL https://archon.technology/install | bash
```

The installer:

- checks for Node.js and npm before prompting
- installs `@didcid/keymaster` if needed
- prompts for an ID name
- prompts for a Keymaster passphrase with no default
- prompts for a Node URL with default `https://archon.technology`
- uses `ARCHON_PASSPHRASE` and `ARCHON_NODE_URL` during setup
- runs `keymaster create-id`

After setup it prints optional `.bashrc` and `.zshrc` snippets so users can persist the Node URL and, if they choose, the passphrase for future shells.

Back up the wallet before putting anything in it. The wallet file holds the only
copy of your keys, and every identity in it is derived from one recovery phrase:

```bash
keymaster show-mnemonic          # the 12 words that restore this wallet
keymaster backup-wallet-file backup.json
```

`keymaster import-wallet "<phrase>"` restores a wallet from those words on
another machine, and `restore-wallet-file` from the file.

### Local Development (for developers)

If you're developing or working on Archon follow these additional steps after cloning.

```bash
npm install
npm run build
```

## Overview

An Archon node includes several interoperating microservices. If you follow the dependency arrows on the diagram below, you will end up at the central core service, the [Gatekeeper service](https://github.com/archetech/archon/blob/main/services/gatekeeper/server/README.md) responsible for maintaining the integrity of the local DID database. The mediators are responsible for connecting the Gatekeeper to various networks such as [Hyperswarm](https://github.com/archetech/archon/blob/main/services/mediators/hyperswarm/README.md). The BTC:testnet4 (Bitcoin testnet) and BTC:signet (another Bitcoin testnet) mediators are both instances of the [Satoshi mediator](https://github.com/archetech/archon/blob/main/services/mediators/satoshi/README.md) since they are derived from Bitcoin core (they differ only in how they are configured). Optional chain mediators also support Zcash, Ethereum, and Solana anchoring on mainnet and test networks. [Keymaster](https://github.com/archetech/archon/blob/main/packages/keymaster/README.md) is the Archon client responsible for holding the private keys and signing DID operations (create, update, delete) sent to Gatekeeper. The [Gatekeeper client app](https://github.com/archetech/archon/blob/main/apps/gatekeeper-client), [browser extension](https://github.com/archetech/archon/blob/main/apps/browser-extension/README.md), [React wallet](https://github.com/archetech/archon/blob/main/apps/react-wallet/README.md), and [Keymaster service](https://github.com/archetech/archon/blob/main/services/keymaster/server/README.md) all use the [Keymaster library](https://github.com/archetech/archon/blob/main/packages/keymaster/README.md). The [Keymaster client app](https://github.com/archetech/archon/blob/main/apps/keymaster-client) is configured to talk to the Keymaster service instead of hosting its own wallet. It uses the same [KeymasterClient](https://github.com/archetech/archon/blob/main/packages/clients/src/keymaster-client.ts) as the Archon CLI. There are two CLI (command line interface) components: [archon](scripts/archon-cli.js) for talking to the Keymaster service, and [admin](scripts/admin-cli.js) for talking to the Gatekeeper service. The admin script uses the same [GatekeeperClient](https://github.com/archetech/archon/blob/main/packages/gatekeeper/README.md) as the Keymaster service and the mediators.


![alt text](archon-node.png)

## Node configuration

Customize your node in the archon/.env file. Environment variables are documented for each service in the READMEs linked in the Overview above.

```
ARCHON_UID=1000                                        # Docker host UID
ARCHON_GID=1002                                        # Docker host GID
ARCHON_NODE_NAME=anon                                  # Hyperswarm node name
ARCHON_NODE_ID=anon                                    # Node Keymaster DID name
ARCHON_GATEKEEPER_REGISTRIES=hyperswarm,BTC:testnet4,BTC:signet      # Supported DID Registries
...
{adjust registry details for advanced users only}
```

### Gatekeeper implementation flavor

Archon ships two interchangeable Gatekeeper service implementations that speak the same HTTP API. Pick one via `ARCHON_GATEKEEPER_FLAVOR` in your `.env`:

- `ts` (default) — the Node/TypeScript service under [services/gatekeeper/server](services/gatekeeper/server).
- `rust` — the native Rust service under [rust/services/gatekeeper](rust/services/gatekeeper).

`docker-compose.yml` uses the flavor value to pull in the corresponding `docker/compose/gatekeeper-${ARCHON_GATEKEEPER_FLAVOR}.yml` via `include:`, so no other config changes are required to switch.

### Keymaster implementation flavor

Archon ships two interchangeable Keymaster service implementations that speak the same HTTP API. Pick one via `ARCHON_KEYMASTER_FLAVOR` in your `.env`:

- `ts` (default) — the Node/TypeScript service under [services/keymaster/server](services/keymaster/server).
- `py` — the Python service under [python/keymaster_service](python/keymaster_service), built on the [python/keymaster](python/keymaster) library. The Python Keymaster library also exposes the `keymaster` command.

`docker-compose.yml` uses the flavor value to pull in the corresponding `docker/compose/keymaster-${ARCHON_KEYMASTER_FLAVOR}.yml` via `include:`, so no other config changes are required to switch.

Once your node is operational (start-node), you can setup local dependencies and manage your server using local CLI wallet and other command line tools:

```
$ npm ci                                     # Installs all node package dependencies
$ ./archon -h                                # Displays archon CLI help
$ ./archon create-id anon BTC:testnet4               # Creates Node Keymaster DID name (set as ARCHON_NODE_ID in .env)
$ ./scripts/btc-testnet4-cli createwallet archon             # Creates Archon wallet for Bitcoin Testnet registry
$ ./scripts/btc-testnet4-cli getnewaddress                   # Get a new address to fund Bitcoin Testnet wallet
$ ./scripts/btc-testnet4-cli getwalletinfo                   # Get a general status of confirmed and incoming funds
```

## Command line interface wallet

Use the CLI `./archon` or the Keymaster client at `http://localhost:4226` to access the server-side wallet.
Use the Gatekeeper client at `http://localhost:4224` to access the local Gatekeeper API.
Use the React wallet at `http://localhost:4228` for the client-side browser wallet.

```
$ ./archon
Usage: archon-cli [options] [command]

Archon CLI tool

Options:
  -V, --version                         output the version number
  -h, --help                            display help for command

Commands:
  accept-credential [options] <did>     Save verifiable credential for current
                                        ID
  add-alias <alias> <did>               Add an alias for a DID
  add-group-member <group> <member>     Add a member to a group
  add-nostr [id]                        Derive and add nostr keys to an agent
                                        DID
  add-vault-item <id> <file>            Add an item (file) to a vault
  add-vault-member <id> <member>        Add a member to a vault
  backup-id                             Backup the current ID to its registry
  backup-wallet-did                     Backup wallet to encrypted DID and seed
                                        bank
  backup-wallet-file <file>             Backup wallet to file
  bind-credential <schema> <subject>    Create bound credential for a user
  change-passphrase <new-passphrase>    Re-encrypt wallet with a new passphrase
  change-registry <did> <registry>      Changes the registry for an existing
                                        DID
  check-wallet                          Validate DIDs in wallet
  clone-asset [options] <id>            Clone an asset
  create-asset [options]                Create an empty asset
  create-asset-file [options] <file>    Create an asset from a file
  create-asset-image [options] <file>   Create an asset from an image file
  create-asset-json [options] <file>    Create an asset from a JSON file
  create-challenge [options] [file]     Create a challenge (optionally from a
                                        file)
  create-challenge-cc [options] <did>   Create a challenge from a credential
                                        DID
  create-group [options] <groupName>    Create a new group
  create-id [options] <name>            Create a new decentralized ID
  create-poll [options] <file>          Create a poll
  create-poll-template                  Create a poll template
  create-response <challenge>           Create a response to a challenge
  create-schema [options] <file>        Create a schema from a file
  create-schema-template <schema>       Create a template from a schema
  create-vault [options]                Create a vault
  create-wallet                         Create a new wallet (or show existing
                                        wallet)
  decrypt-did <did>                     Decrypt an encrypted message DID
  decrypt-json <did>                    Decrypt an encrypted JSON DID
  encrypt-file <file> <did>             Encrypt a file for a DID
  encrypt-message <message> <did>       Encrypt a message for a DID
  fix-wallet                            Remove deactivated DIDs from the wallet
  get-alias <alias>                     Get DID assigned to alias
  get-asset <id>                        Get asset by name or DID
  get-asset-file <id> [file]            Save a file asset to a file
  get-asset-image <id> [file]           Save an image asset to a file
  get-asset-json <id> <file>            Save a JSON asset to a file
  get-credential <did>                  Get credential by DID
  get-group <did>                       Get group by DID
  get-property <id> <key>               Get a property value from a DID
  get-schema <did>                      Get schema by DID
  get-vault-item <id> <item> <file>     Save an item from a vault to a file
  help [command]                        display help for command
  import-wallet <recovery-phrase>       Create new wallet from a recovery
                                        phrase
  issue-credential [options] <file>     Sign and encrypt a bound credential
                                        file
  list-aliases                          List DID aliases
  list-assets                           List assets owned by current ID
  list-credentials                      List credentials by current ID
  list-groups                           List groups owned by current ID
  list-ids                              List IDs and show current ID
  list-issued                           List issued credentials
  list-registries                       List supported registries
  list-schemas                          List schemas owned by current ID
  list-vault-items <id>                 List items in the vault
  list-vault-members <id>               List members of a vault
  new-wallet                            Create a new wallet
  perf-test [N]                         Performance test to create N
                                        credentials
  publish-credential <did>              Publish the existence of a credential
                                        to the current user manifest
  publish-poll <poll>                   Publish results to poll, hiding ballots
  recover-id <did>                      Recovers the ID from the DID
  recover-wallet-did [did]              Recover wallet from seed bank or
                                        encrypted DID
  remove-alias <alias>                  Removes an alias for a DID
  remove-group-member <group> <member>  Remove a member from a group
  remove-id <name>                      Deletes named ID
  remove-nostr [id]                     Remove nostr keys from an agent DID
  remove-vault-item <id> <item>         Remove an item from a vault
  remove-vault-member <id> <member>     Remove a member from a vault
  rename-id <oldName> <newName>         Renames the ID
  resolve-did <did> [confirm]           Return document associated with DID
  resolve-did-version <did> <version>   Return specified version of document
                                        associated with DID
  resolve-id                            Resolves the current ID
  restore-wallet-file <file>            Restore wallet from backup file
  reveal-credential <did>               Reveal a credential to the current user
                                        manifest
  reveal-poll <poll>                    Publish results to poll, revealing
                                        ballots
  revoke-credential <did>               Revokes a verifiable credential
  revoke-did <did>                      Permanently revoke a DID
  rotate-keys                           Generates new set of keys for current
                                        ID
  set-property <id> <key> [value]       Assign a key-value pair to a DID
  show-mnemonic                         Show recovery phrase for wallet
  show-wallet                           Show wallet
  sign-file <file>                      Sign a JSON file
  test-group <group> [member]           Determine if a member is in a group
  transfer-asset <id> <controller>      Transfer asset to a new controller
  unpublish-credential <did>            Remove a credential from the current
                                        user manifest
  unpublish-poll <poll>                 Remove results from poll
  update-asset-file <id> <file>         Update an asset from a file
  update-asset-image <id> <file>        Update an asset from an image file
  update-asset-json <id> <file>         Update an asset from a JSON file
  update-poll <ballot>                  Add a ballot to the poll
  use-id <name>                         Set the current ID
  verify-file <file>                    Verify the proof in a JSON file
  verify-response <response>            Decrypt and validate a response to a
                                        challenge
  view-credential <did>                 Decrypt and display a credential in
                                        human-readable format
  view-poll <poll>                      View poll details
  vote-poll <poll> <vote>               Vote in a poll (0 to spoil)
```

## admin-cli

Use the admin CLI to manage and view status of your server's DID registry operations.

```
$ ./admin
Usage: admin-cli [options] [command]

Admin CLI tool

Options:
  -V, --version                                                output the version number
  -h, --help                                                   display help for command

Commands:
  export-batch                                                 Export all events in a batch
  export-did <did>                                             Export DID to file
  export-dids                                                  Export all DIDs
  get-block <registry> [blockHeightOrHash]                     Get block info for registry
  get-dids [updatedAfter] [updatedBefore] [confirm] [resolve]  Fetch all DIDs
  get-status                                                   Report gatekeeper status
  hash-dids <file>                                             Compute hash of batch
  help [command]                                               display help for command
  import-batch-file <file> [registry]                          Import batch of events
  import-did <file>                                            Import DID from file
  import-dids <file>                                           Import DIDs from file
  ipfs-add-file <file>                                         Add a file to IPFS
  ipfs-add-json <file>                                         Add JSON file to IPFS
  ipfs-add-text <text>                                         Add text to IPFS
  ipfs-get-file <cid> <file>                                   Get a file from IPFS
  ipfs-get-json <cid>                                          Get JSON from IPFS
  ipfs-get-text <cid>                                          Get text from IPFS
  list-registries                                              List supported registries
  perf-test [full]                                             DID resolution performance test
  process-events                                               Process events queue
  reset-db                                                     Reset the database to empty
  resolve-did <did> [confirm]                                  Return document associated with DID
  show-queue <registry>                                        Show queue for a registry
  verify-db                                                    Verify all the DIDs in the db
  verify-did <did>                                             Return verified document associated with DID
```

## Upgrade

To upgrade to the latest version:

```
$ ./stop-node
$ git pull
$ ./start-node
```

`./start-node` builds every image from the checkout, with the node stopped.
To run the images published for a release instead, check out that release and
start with `--pull`. The images are pulled while the node is still running,
and the node is then restarted on them without building:

```
$ git fetch --tags
$ git checkout v0.16.0
$ ./start-node --pull
```

The compose files name the images without a tag, so `--pull` fetches the
latest release's images. Use it from a checkout of that release: the compose
files and `sample.env` of a newer checkout may expect what those images do not
have yet. Code you changed yourself needs a build.

If you are running only the core services, keep `COMPOSE_PROFILES` empty when
restarting:

```
$ COMPOSE_PROFILES= docker compose --env-file .env down
$ git pull
$ COMPOSE_PROFILES= docker compose --env-file .env up
```
