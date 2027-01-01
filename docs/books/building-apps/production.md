# 12. Running it in production

*The examples in this book were checked against Archon 0.18.0.*

**At the end of this chapter** you can decide between a public node and your own, put a node's Drawbridge in front of the internet with the right limits, choose the services a node runs, and keep it backed up, watched and up to date.

**It needs** chapter 2. Running a node needs a Linux host with Docker Compose and a checkout of the repository.

**Examples:** none. The chapter shows configuration and commands; `tests/books/production.test.ts` checks every setting, profile and file it names against `sample.env` and `docker/compose`.

The [deployment guide](../../deployment.md) is the full reference for running a node. This chapter covers what an app's developer needs to decide.

## A public node or your own

A public node, such as `https://archon.technology`, costs an app nothing to run. Its operator decides what it costs to use: how many requests it answers from one address, how large a file it stores (`ARCHON_GATEKEEPER_UPLOAD_LIMIT` and `ARCHON_GATEKEEPER_DOWNLOAD_LIMIT`, 10 MB in `sample.env`), and whether it charges for its API with L402 (chapter 9). It runs the services its operator chose, and an app can ask which ones at `/api/v1/capabilities`.

Your own node gives an app the services and limits it chooses, a Keymaster service of its own, and no dependence on another operator. In return it needs upkeep:

- **The host:** disk for IPFS and the database, and for a node of each chain it anchors on; the node's data is all under `./data/`.
- **Backups** of the keys and the data that exist nowhere else (below).
- **Funds** for anchoring: each chain mediator pays fees from its own wallet, and stops anchoring when that wallet runs low.
- **Monitoring and upgrades** (below).

The node's users are not tied to it. A user's identity lives in their wallet, and a DID on a shared registry (`hyperswarm` or a chain) resolves on every node that follows that registry, so an app can move to another node without its users doing anything. A DID created on `local` is the exception: `local` is not gossiped or anchored, so it exists only in that node's database.

## Drawbridge, the public front door

Drawbridge (`drawbridge` profile, port 4222, `ARCHON_DRAWBRIDGE_PORT`) is a node's public gateway: the HTTP service that clients and other nodes are meant to reach, with its rate limits and any L402 prices. A node also exposes peer-to-peer ports, such as IPFS's and Lightning's, and the Gatekeeper's and the explorer's HTTP ports when the operator leaves them open (below). It forwards the Gatekeeper's API under `/api/v1`, and each optional service under a path of its own: the DIDComm relay at `/didcomm`, Herald at `/names` and `/.well-known`, the Memeplex indexer at `/memeplex`, Memepool at `/memepool`, the explorer at `/explorer`, the Cashu mint at `/cashu`, Lightning at `/api/v1/lightning`, and standard DID resolution at `/1.0/identifiers`. Drawbridge offers a service when it has an address for it: Compose fills in each address (`ARCHON_DIDCOMM_URL`, `ARCHON_EXPLORER_URL` and the rest) from the profiles listed in `COMPOSE_PROFILES`, and an operator can set one to a service running elsewhere instead. A service with no address answers `501`, and `/api/v1/capabilities` reports it as `false`.

The Keymaster service does not go behind Drawbridge. Apart from `/ready`, `/version` and `/login`, its routes act on the wallet and need the admin key, and Compose publishes its port on the host's loopback only (`ARCHON_KEYMASTER_HOST_BIND=127.0.0.1`). The same goes for the admin interfaces: Grafana (`ARCHON_GRAFANA_BIND`), LNbits, RTL and node-runner listen on loopback by default. Docker publishes ports ahead of the host's firewall, so keep them there and reach them over SSH or a VPN.

Put a reverse proxy with TLS (nginx, Caddy) in front of Drawbridge; `docs/nginx-proxy.conf.example` is a starting point. The proxy must replace `X-Forwarded-For` with the visitor's address, and Drawbridge must be told to believe it from that proxy alone: set `ARCHON_DRAWBRIDGE_TRUST_PROXY` to the address Drawbridge sees the proxy connect from (for a proxy on the same host, the gateway of the node's Docker network), never to `true` or a hop count. Otherwise every visitor appears to Drawbridge as the proxy, and all of them share one rate limit. Leave `ARCHON_BIND_ADDRESS` at `0.0.0.0`: it is the address each service listens on inside its container, where the other services reach it over the Docker network, so `127.0.0.1` there cuts them off from each other. What reaches the host is set per published port. The services with a `*_HOST_BIND` setting (`ARCHON_KEYMASTER_HOST_BIND`, `ARCHON_DIDCOMM_HOST_BIND`, `ARCHON_MEMEPLEX_INDEXER_HOST_BIND`, `ARCHON_MEMEPOOL_HOST_BIND`, `ARCHON_LIGHTNING_MEDIATOR_HOST_BIND`, `ARCHON_NODE_RUNNER_HOST_BIND`) default to loopback. Drawbridge (4222), the Gatekeeper (4224) and the explorer (4000) are published on every interface, and so are the web clients of the `drawbridge` and `herald` profiles: Drawbridge's client (4223) and Herald's (4231). Once a proxy on the same host is in front of Drawbridge, set `ARCHON_DRAWBRIDGE_HOST_BIND=127.0.0.1`, so that visitors cannot reach 4222 directly and go around the proxy's TLS. The Gatekeeper's API is public by design, and leaving its port open is a choice: a request there goes around Drawbridge, and so around its rate limits and any L402 prices. A node that wants every request to go through Drawbridge closes 4224 (and 4000, if the explorer is only to be reached at `/explorer`) at a firewall. Docker's rules come before the host firewall's, so do it in the `DOCKER-USER` chain or at a firewall in front of the host.

### Rate limits

Drawbridge limits each public surface per client address and in total, over a 60-second window (`ARCHON_DRAWBRIDGE_PUBLIC_RATE_LIMIT_WINDOW`). The defaults, per address:

| Routes | Per address | Setting |
| --- | --- | --- |
| `/.well-known/*`, name reads, `/1.0/identifiers`, `/invoice/:did` | 120 | `ARCHON_DRAWBRIDGE_PUBLIC_READ_PER_SOURCE` |
| Name claims and other Herald writes | 10 | `ARCHON_DRAWBRIDGE_NAME_WRITE_PER_SOURCE` |
| `/memeplex` | 1,200 | `ARCHON_DRAWBRIDGE_MEMEPLEX_READ_PER_SOURCE` |
| Memepool's pages | 300 | `ARCHON_DRAWBRIDGE_MEMEPOOL_PAGE_PER_SOURCE` |
| Lightning without the admin key | 120 | `ARCHON_DRAWBRIDGE_LIGHTNING_PER_SOURCE` |
| `/explorer` | 600 | `ARCHON_DRAWBRIDGE_EXPLORER_READ_PER_SOURCE` |

Each has a `_GLOBAL` setting beside it for the total, and the [Drawbridge reference](../../services/drawbridge/README.md#211-rate-limiting-on-the-public-routes) lists the rest. A request over a limit gets `429` with `Retry-After`.

The Gatekeeper's API under `/api/v1` has no limit of its own while L402 is off. With L402 on, a request with a macaroon is limited per macaroon, and a challenge or a Cashu payment per address, to `ARCHON_DRAWBRIDGE_RATE_LIMIT_MAX` requests (100) in `ARCHON_DRAWBRIDGE_RATE_LIMIT_WINDOW` seconds (60). A node open to the public with L402 off relies on its reverse proxy to limit that API.

### The client's address behind a proxy

Behind a reverse proxy, every request reaches Drawbridge from the proxy's address, so every client shares one budget. Set `ARCHON_DRAWBRIDGE_TRUST_PROXY` to the address or subnet the proxy connects from, and Drawbridge takes the client's address from `X-Forwarded-For`, walking back only through the hops it trusts:

```env
ARCHON_DRAWBRIDGE_TRUST_PROXY=172.18.0.1
```

It takes addresses and subnets only. A value such as `true`, which would let any client choose its address by sending the header, stops Drawbridge at startup. The proxy must set the header from the connection it received, as nginx's `proxy_add_x_forwarded_for` does. Requests that arrive through the bundled Tor hidden service carry no client address, so only the global limits apply to them.

### L402

`ARCHON_DRAWBRIDGE_L402_ENABLED=true` makes the node charge for its API (chapter 9 shows a client paying). It needs the `lightning` profile for invoices, and `ARCHON_DRAWBRIDGE_MACAROON_SECRET`, at least 32 characters, to sign the macaroons it issues. Under the bundled Compose, each charged request costs `ARCHON_DRAWBRIDGE_DEFAULT_PRICE_SATS` (10), and a macaroon is good for `ARCHON_DRAWBRIDGE_INVOICE_EXPIRY` seconds (3600).

`ARCHON_DRAWBRIDGE_SUBSCRIPTIONS_ENABLED` is a development stub: it lets any request with an `X-Subscription-DID` header through without paying, and must stay off on a public node.

## Choosing services: Compose profiles

The repository's `docker-compose.yml` starts the core services (IPFS, Redis, the Gatekeeper and the Keymaster service) and every optional service whose profile is listed in `COMPOSE_PROFILES` in `.env`. Drawbridge reads the same list to decide which services it offers.

| Profile | Starts | An app needs it for |
| --- | --- | --- |
| `hyperswarm` | the Hyperswarm mediator | sharing DIDs on `hyperswarm` with other nodes |
| `drawbridge` | Drawbridge | any public access |
| `tor` | a Tor hidden service for Drawbridge | an onion address |
| `herald` | Herald | names and OpenID Connect sign-in (chapter 5) |
| `didcomm` | the DIDComm relay | DIDComm messages (chapter 8) |
| `lightning` | CLN, LNbits and the Lightning mediator | Lightning wallets, zaps and L402 (chapter 9) |
| `cashu` | a Cashu mint, for testing unless set up as below | Cashu (chapter 9) |
| `btc-mainnet`, `zcash-mainnet`, `eth-mainnet`, `sol-mainnet` | a chain's mediator and wallet | anchoring on that chain; Memeplex grants and objects are valid only on these mainnets (chapter 10) |
| `memeplex` | the Memeplex indexer | reading publications back (chapter 10) |
| `memepool` | Memepool | a Memepool site |
| `explorer` | the explorer | a public view of the node's DIDs and events |
| `observability` | Prometheus and Grafana | monitoring |

The `cashu` profile's mint uses the `fakewallet` backend by default, which issues ecash without any payment: it is for testing, its ecash is worth nothing, and Drawbridge does not accept it for priced routes. A mint for real money needs `ARCHON_CASHU_MINT_BACKEND=cln` and `ARCHON_CLN_RPC_SHARE=true` (and the `lightning` profile) set before the mint first starts, because the mint reads its backend only then. A test mint cannot be converted to a real one, because its ecash was issued without payment and would become redeemable for the node's sats: a real mint is a new mint, started with an empty `data/cashu-mint/`, as the [deployment guide](../../deployment.md#cashu-mint-optional-experimental) describes.

A chain's profile needs more than the profile: the Bitcoin profiles connect to a Bitcoin node of your own (`ARCHON_BTC_HOST`), and each chain's wallet needs funds. `sample.env` lists every profile, with the settings each needs.

A node for an app that only creates identities and signs users in needs little more than `hyperswarm,drawbridge,herald`. Herald refuses to start without a session secret, a long random string such as `openssl rand -hex 32` prints. Without the `tor` profile, set Herald's Tor proxy empty, so that it does not try to reach a Tor service that is not there:

```env
COMPOSE_PROFILES=hyperswarm,drawbridge,herald
ARCHON_HERALD_SESSION_SECRET=a long random string
ARCHON_HERALD_TOR_PROXY=
```

To try a node first, the minimal stack (`docker/compose/minimal.yml`, with `minimal-sample.env`) runs the core services with the Hyperswarm mediator and a CLI container. The deployment guide's [Trying It Out](../../deployment.md#trying-it-out-the-minimal-stack) starts it.

node-runner (`./setup-node`) is a web app for running the full stack: it edits `.env`, shows what each change starts, recreates or stops before it runs, and installs updates. It holds the Docker socket, so it listens on loopback only.

## Services that sign as the node

The Keymaster service has one wallet, which holds the node's identity (`ARCHON_NODE_ID`) among others, and that wallet has one current identity, which every caller of the service shares and any caller can change. A service that signs as an identity of its own, and an app that runs one, should not change the shared current identity, because another caller can change it back in between. Memepool keeps its key in a wallet of its own (`data/memepool/wallet.json`) for this reason.

Herald uses the node's Keymaster service by default (`ARCHON_HERALD_KEYMASTER_URL`): its identity, `ARCHON_HERALD_NAME`, is one of the identities in the node's wallet, and Herald names it in every call it makes as that identity, for sign-in challenges, name credentials and the email bridge's dmail, and does not change the current identity while it runs. At startup, if its identity does not exist yet, it creates it, which makes it current, and then puts back the identity that was current before. Herald can have a wallet of its own instead: set the URL empty and give it a passphrase, and it keeps its wallet in `data/herald/wallet.json`:

```env
ARCHON_HERALD_KEYMASTER_URL=
ARCHON_HERALD_WALLET_PASSPHRASE=a long passphrase
```

Switching an existing Herald to a wallet of its own gives it a new identity, and the name credentials it issued before stay issued by the old one. Do not copy the node's wallet to Herald to keep the identity: that wallet holds every identity of the node and their keys. The note in `sample.env` about copying `wallet.json` into `data/herald/` is for a Herald that already ran with a wallet of its own.

## Backups

What a node cannot get back from anywhere else:

- **The node's wallet,** `data/wallet.json`, encrypted with `ARCHON_PASSPHRASE`. Its recovery phrase recovers its keys (`./archon show-mnemonic` shows it), and `./archon backup-wallet-did` stores the rest of the wallet on the node, encrypted to the phrase, as chapter 3 describes. `./archon` runs in the `cli` container, so it needs the `cli` profile in `COMPOSE_PROFILES`. Keep the phrase offline. The same goes for every service with a wallet of its own: Herald's in `data/herald/` and Memepool's in `data/memepool/`.
- **Lightning,** `data/cln-mainnet/`: channels and funds. Losing it loses the funds. Restoring an old copy can lose them too (below).
- **The Cashu mint,** `data/cashu-mint/`: without its seed and database the mint cannot honour the ecash it issued. Restoring an old copy can redeem ecash twice (below).
- **LNbits,** `data/lnbits/`: the balance of every Lightning wallet that `addLightning()` created on the node. The sats themselves are pooled in Core Lightning, so without this database nothing says whose they are, and the balances cannot be rebuilt.
- **Herald's database,** in `data/herald/` (`db.json` by default): registered names and registered sign-in apps. It is not rebuilt from the network.
- **IPFS,** `data/ipfs/`: content that only this node pinned, such as files its users stored through it.
- **`.env`**: the passphrases (`ARCHON_PASSPHRASE` and those of services with wallets of their own), without which the wallets cannot be opened, and the node's other settings.
- **The Tor hidden service keys,** `data/tor-drawbridge/`: without them the node gets a new onion address, and every DID document that names the old one points nowhere.
- **DIDs on `local`,** which only this node has.

The rest can be rebuilt. The Gatekeeper's database comes back from peers for `hyperswarm` and from the chains for anchored DIDs; [Recovery](../../recovery.md) describes the procedure, which needs a node identity the wallet has never used, because the Keymaster service waits until the node's identity resolves. Backing up the rest of `./data/` too is worthwhile, since restoring the Gatekeeper's data is faster than a resync.

Three of these must never be restored from an older copy over a node that has run since, as a shortcut or to undo an upgrade:

- **Lightning's database,** `data/cln-mainnet/bitcoin/lightningd.sqlite3`. Each channel payment revokes the channel's previous state. A node restored from an older database can broadcast a revoked state, and the peer can then claim the whole channel. Core Lightning's [backup guide](https://docs.corelightning.org/docs/backup) discourages snapshots of the database for this reason.
- **The mint's database,** `data/cashu-mint/cdk-mintd.sqlite`. It records which ecash has been spent. An older copy lacks the spends made since, so the mint would redeem that ecash again, paying out from the node's Lightning funds.
- **LNbits' database,** in `data/lnbits/`. An older copy brings back balances that have been spent since, and the node's pooled Lightning funds would then pay them again.

Copy any of them only while its service is stopped (`docker compose stop cln-mainnet-node`, `docker compose stop cashu-mint`, `docker compose stop lnbits`), because a copy taken while it writes can be corrupt; for the Lightning database, check the copy with `echo 'PRAGMA integrity_check;' | sqlite3 <copy>`, which prints `ok`. A copy is a record of that moment, safe to restore only to a node that has done nothing since. For Lightning, also keep `data/cln-mainnet/bitcoin/bitcoin/hsm_secret`, which holds the on-chain funds and does not change, and `data/cln-mainnet/bitcoin/bitcoin/emergency.recover`, which changes whenever a channel is opened. If the database is lost and only an older copy remains, do not start the node with that copy: start it with `hsm_secret` and `emergency.recover` alone and run `lightning-cli emergencyrecover`, which asks each peer to close its channel. The node's container refuses to start with an `hsm_secret` and no database, so that it never starts empty by accident; for a recovery, create an empty database file first, as the deployment guide shows. Core Lightning's [recovery guide](https://docs.corelightning.org/docs/recovery) calls this a last resort, since it depends on the peers. The [deployment guide](../../deployment.md) has the details.

## Monitoring

The `observability` profile runs Prometheus and Grafana. The node's services export Prometheus metrics, and Grafana starts with dashboards for the services, the Hyperswarm mediator and each chain mediator. It listens at `http://127.0.0.1:3000`; set `GRAFANA_ADMIN_USER` and `GRAFANA_ADMIN_PASSWORD` before starting it, since the sample values are `admin`.

Grafana also starts with one alert, **Mediator wallet cannot fund anchoring**, which fires when a chain mediator's wallet has been too low to anchor for five minutes. It shows in Grafana only until email is set up with `ARCHON_ALERT_EMAIL_TO`, `ARCHON_ALERT_SMTP_HOST` and `ARCHON_ALERT_SMTP_FROM` (and `ARCHON_ALERT_SMTP_USER` and `ARCHON_ALERT_SMTP_PASSWORD` where the mail server needs them).

The Gatekeeper, the Keymaster service and Drawbridge answer `/api/v1/ready`, which their Compose health checks ask. Drawbridge's `drawbridge_public_onion_reachable` metric reports whether its onion address can be reached, which readiness does not.

## Upgrades

The node's services share one version, which `GET /api/v1/version` on Drawbridge returns with the commit it was built from. Releases are tagged `v*` on GitHub, with release notes. node-runner's Updates page follows either the latest release or `main`, shows what an update brings, builds the images, and asks before it restarts a service that holds state. From the shell, an update is a checkout of the new tag followed by `docker compose up -d --build`.

The `@didcid/*` packages an app uses carry versions of their own, published with each release. Build an app with the packages of the release its node runs, and read the release notes before upgrading either: a node that an app does not run, such as a public node, upgrades when its operator decides.

*Memeplex edition (v0.17.0): [did:cid:bagaaieracreqwmmsbtcz4fdlmxzlmzm3q5xp7gzxyhnqs7jjptdwztnf4bnq](https://4tress.org/memepool/p/did:cid:bagaaieracreqwmmsbtcz4fdlmxzlmzm3q5xp7gzxyhnqs7jjptdwztnf4bnq)*
