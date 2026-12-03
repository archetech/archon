# Archon Agent Workflow

These rules apply to coding agents working in this repository.

## Branching

- Treat each new task or new PR as a new branch from `main` unless the user explicitly says to continue on the current branch.
- Never commit directly on `main` unless the user explicitly requests it.
- Never mix unrelated changes on the same branch.

## Before Committing

- Check the current branch before making a commit if the task has changed or if there is any ambiguity about scope.
- If the current branch contains unrelated work, create a new branch from `main` before proceeding.
- When a PR shows unexpected files or checks fail on unrelated paths, inspect branch ancestry and merge-base state before making code changes.
- If a feature branch was started from stale local history, rebuild it from `origin/main` early instead of patching around the contamination.

## Hygiene

- Always save lessons learned in this file or another persistent repo instruction file. Do not rely on session memory for process corrections.
- Write this file, code comments, documentation, and PR and issue text in plain technical English, the way a developer writes an engineering guide. Use the ordinary technical word (user, endpoint, pending, cache, returns, rejects). Do not imitate older text in this repository that is written in a stilted style. For example, write "Identity names and aliases must not contain a slash", not "The name of an identity, and an alias, may hold no slash"; and write "A vault item name may contain a slash", not "A vault item's name may hold a slash". Comments describe what the code does and why, and never narrate the change.
- Herald avatar/image handlers that use `KeymasterClient` should normalize JSON-serialized Buffer payloads (`{ type: "Buffer", data: [...] }`) back into real `Buffer` instances before sending binary responses.
- Identity names and aliases must not contain a slash, and no name may consist only of dots. Both Keymasters reject such a name when it is created (`validateAlias`, `validate_alias`), but they still look up one that an existing wallet already contains. The reason is that such a name is used in a path followed by an action, as in `/did/<name>/check`, and FastAPI decodes a path before matching it, so the Python service read `Alice/check` as a check of `Alice` (#1758). A vault item name may contain a slash: a wallet names a login item `login: <service>`, where the service is an address, and the item name is the last part of its path, which the Python routes accept with `{name:path}`. Before forbidding a character in a kind of name, check who creates that kind of name: the slash was nearly forbidden in item names too. Both ports run `tests/fixtures/keymaster-names.json`. A Python metrics pattern for a path that ends in such a name ends in `.+`; otherwise the rest of the name becomes part of the label.
- HTTP clients must pass every value they put into a request path through `segment` (`packages/clients/src/path.ts`; `_segment` in the Python Gatekeeper client). It encodes the value as a single path segment regardless of its contents. Inserted unencoded, `did:cid:x/../../ipfs/stream/<CID>` in place of a DID requested the stream from the Gatekeeper instead of a DID, because the client's own URL parsing removes the dot segments. `%2E%2E` is also read as `..`, and any other spelling of a value that consists only of dots would arrive as a different name, so such a value is rejected before any request is sent. Query values go in the client's `params`, not through `segment`. Test paths against a real server (`tests/gatekeeper/client-paths.test.ts`): a mock that matches on the string it is given never sees what is actually sent.
- Keep Gatekeeper, Drawbridge, and Keymaster HTTP clients and their wire contracts in `@didcid/clients`; do not make that package depend on the Gatekeeper, Keymaster, Cipher, or IPFS runtimes. Keymaster should consume the Drawbridge contract from this lightweight package rather than depending on Gatekeeper. Compatibility `types` modules must use type-only exports from the `*-types` entry points so their generated JavaScript stays runtime-empty.
- The demo client UI lives once, in `packages/keymaster-ui`, and both standalone clients alias it. It used to be two byte-identical copies that had to be edited in lockstep; if you find yourself adding an app-local copy back, that is the drift the move removed (#99).
- A keymaster capability should reach both UI surfaces -- the wallets (`packages/wallet-ui` plus the apps that mount it) and the standalone clients (`packages/keymaster-ui` plus theirs) -- or its absence should be recorded, with a reason, in the allowlists in `tests/wallet/ui-capability-parity.test.ts`. The clients are demos and need not carry every wallet feature; the point is that leaving one out is a decision someone wrote down rather than one nobody noticed (#935).
- For GitHub operations in this repo, use `gh` by default, especially for write actions and PR creation. Do not try the GitHub app first and then fall back to `gh` unless the user explicitly asks for the app or `gh` cannot perform the operation.
- When generating or updating npm lockfiles, use the repo-pinned npm version from the root `package.json` so lockfiles stay compatible with CI. For grouped Dependabot updates, run `npm ci --dry-run --ignore-scripts` in every changed lockfile directory; a missing nested dependency can fail all builds before tests start.
- Run root typechecking after package builds finish; build scripts remove `dist` first, and concurrent typechecking can report missing package exports while declarations are being regenerated.
- For repo-wide version sweeps, search tracked files with `git ls-files` rather than raw filesystem traversal so local `node_modules`, `data`, and build outputs cannot pollute the bump.
- For focused Rust Gatekeeper fixes, avoid broad `cargo fmt` churn if the crate has pre-existing formatting drift; format only touched code or trim unrelated rustfmt changes before committing.
- Internal service-to-service admin auth should use `X-Archon-Admin-Key` consistently. Reserve `Authorization` for user/session/OAuth-style flows unless a file explicitly documents a different scheme.
- Drawbridge's bundled Tor SOCKS host port should default to `127.0.0.1:9050`; internal services should keep using the Docker network address `tor:9050`.
- Keymaster's Docker host port should default to localhost via `ARCHON_KEYMASTER_HOST_BIND=127.0.0.1`; internal services should keep using `keymaster:4226`.
- Server-side Keymaster can use Drawbridge as its Gatekeeper URL when it needs Drawbridge-hosted gateway features; in compose, set `ARCHON_KEYMASTER_GATEKEEPER_URL=http://drawbridge:4222` rather than changing the host-facing `ARCHON_GATEKEEPER_URL`.
- For Herald agent guidance, prefer Keymaster address commands (`check-address`, `add-address`, `remove-address`, etc.) in quick starts while keeping direct API endpoint documentation available for lower-level integrations.
- Bundled LNbits may start before CLN REST is ready after CLN startup or sync; keep the CLN REST startup wait configurable and long enough for cold starts.
- Keymaster address metadata should stay in parity across TypeScript and Python implementations; when Herald exposes a domain relay agent, store it with the address as `relay` and surface it through list/get address APIs.
- Keymaster CLI command additions should keep `scripts/archon-cli.js`, `packages/keymaster/src/cli.ts`, and `python/keymaster/src/keymaster/cli.py` in parity; commands that only query Gatekeeper, such as registry listing, should not require an existing local wallet.
- Publishing a Keymaster address always sets `didDocumentData.address`; it adds the `#email` service endpoint with `type: "Email"` and `serviceEndpoint: "mailto:<address>"` only when the stored address has a Herald `relay`. Unpublishing removes both the property and the service.
- After a PR is merged, always do the standard local cleanup unless the user says otherwise: switch to `main`, fast-forward from `origin/main`, and delete the merged local branch.
- Do not use stash-based branch juggling as the default workflow.
- Never run mutating git operations in parallel. Serialize `git add`, `git commit`, `git push`, branch moves, stash operations, and any command that writes to `.git`.
- After opening a PR, add follow-up fixes with normal commits and regular pushes; do not amend published commits or force-push unless the user explicitly requests history rewriting.
- When the user asks to evaluate PR comments, only inspect and assess the comments. Do not edit code, commit, push, reply, or resolve threads unless the user explicitly asks for action after the evaluation.
- Prefer a clean branch cut over moving changes around after the fact.
- If branch state becomes confusing, stop and cleanly reestablish scope before making more commits.
- When adding Prometheus HTTP route labels, normalize dynamic path segments like DIDs, hashes, txids, and CIDs before recording metrics so dashboards do not create one time series per identifier.
- Both Gatekeepers limit reads of a CID's text or data, as they limit uploads: by `ARCHON_GATEKEEPER_DOWNLOAD_LIMIT`, or by a lower `?limit=` that the caller requests, and never by more. The read stops at the limit (the TypeScript port leaves the `cat` loop; the Rust port drops the response). Content larger than the limit returns `413` with `{ error: "Content too large", limit }`, which is different from the response for content the node does not have. An app that wants a size limit for content named by an untrusted party requests it from the node and does not keep a limit of its own (#1749). `/ipfs/json` reads one block and `/ipfs/stream` is piped; neither accepts a limit.
- Gatekeeper HTTP route tests should import `createGatekeeperApp` from `services/gatekeeper/server/src/gatekeeper-api.ts` or `createV1Router` from `services/gatekeeper/server/src/v1-router.ts` and inject fake dependencies; keep production DB/IPFS startup behind `main()` so imports remain testable.
- When splitting Gatekeeper route files, keep `swaggerConf.js` route sources explicit and ordered so regenerated OpenAPI does not churn path ordering.
- When splitting Keymaster route files, preserve the public `/ready`, `/version`, and `/login` routes before `createRequireAdminKey(config)`, then mount protected domain routers intentionally so the admin boundary does not move. Keep address, DIDComm, Nostr, and Lightning routes in their own Keymaster routers rather than folding them back into identity routes.
- Keep Keymaster credential routes split by route family (challenge, response, groups, schemas, agents, credentials, keys, schema-template tail) and list those files in `swaggerConf.js` in mount order.
- Keep Keymaster content routes split by route family (assets, polls, images, files/IPFS, vaults, dmail, notices) and list those files in `swaggerConf.js` in mount order.
- A Keymaster feature built on the core lives in its own file (`cashu.ts`, `polls.ts`, `didcomm.ts`, `lightning.ts`, `addresses.ts`, `grants.ts`, `groups.ts`, `nostr.ts`), and the Keymaster class keeps a forwarding method for each public operation. Cashu receives only what it uses, through `CashuHost`, because its tests construct it separately. Polls, DIDComm, Lightning, addresses, grants, groups and Nostr receive the Keymaster instance and the few private members they need (#1900).
- When verifying Keymaster Swagger coverage, compare all mounted router methods against `docs/keymaster-api.json`; public routes such as `/login` need generated OpenAPI coverage too.
- Nostr event IDs in Python parity code must use compact JSON serialization (`separators=(",", ":")`) to match the TypeScript `JSON.stringify` hashing/signing contract.
- Python Lightning invoice parity should only surface `expiry` and `expires` when the BOLT11 invoice actually includes an expiry tag; the `bolt11` library exposes a default expiry even when the tag is absent.
- Python keymaster flavor runs in CLI CI use `ARCHON_KEYMASTER_DB=redis` exactly like the TypeScript service; no override is needed.
- The Python keymaster service MUST be a drop-in replacement for the TypeScript keymaster. `docker/compose/keymaster-py.yml` and `docker/compose/keymaster-ts.yml` must agree on env, ports, healthcheck behaviour, volumes, and `user:` overrides. The data dir is a host bind mount of `./data` running as `${ARCHON_UID}:${ARCHON_GID}`, identical to the ts flavor — do not switch py to a named volume to dodge UID issues; fix the UID setup instead.
- For Python package publishing prep, build and check artifacts locally, but do not upload to TestPyPI or PyPI unless the user explicitly asks for publication.
- When reproducing Python CI checks locally, prefer the repo `.venv` Python so helper scripts and imports run in the same prepared environment.
- Satoshi mediator discovered items must be unique by height/index/txid/DID; duplicate rows can leave later copies unimported and make the import loop reprocess the same batches every interval.
- The Zcash wallet service is Zebra-backed and transparent-only: Zebra provides chain/address-index/broadcast RPCs, while the wallet derives transparent keys from the Keymaster mnemonic and signs locally. Do not assume Zebra has wallet RPCs like `getwalletinfo`.
- Zcash transparent wallet broadcasts should use the NU6.1 v4 transaction builder path unless v5 transparent signatures have been proven against Zebra; v5-built P2PKH spends can fail Zebra consensus validation with `ScriptInvalid`.
- Zcash transparent wallet fees must satisfy ZIP-317 action-based conventional fees, not only byte-rate estimates; low-fee anchors can be rejected by Zebra as `Unpaid actions is higher than the limit`.
- Keep Zcash mediator registry strings as `ZEC:mainnet`/`ZEC:testnet` distinct from Bitcoin `BTC:*`; Gatekeeper accepts well-formed registry names generically, while mediator-specific registry restrictions belong in mediator config/validation.
- Gatekeeper confirmed-resolution peer fallback is HTTP-layer proxy behavior only. It should not import events, cache delegated documents, or change core Gatekeeper package resolution semantics unless explicitly requested.
- Gatekeeper registry validation is name-shape validation, not a closed allowlist. Use `supportedRegistries` to decide what a node can create/update/queue locally, and keep mediator-specific registry restrictions inside the mediators.
- Rust Gatekeeper timestamp upper bounds must come from event-level blockchain registration metadata (`height`, `txid`, `batch`, `opidx`), not DID operation registration (`version`, `type`, `registry`).
- Zcash mediator Grafana dashboards should mirror the Satoshi mediator layout, but use `zcash_*` mediator metrics, `wallet_balance_*_zec`, and `wallet_fee_estimate_zat_per_vb` for the ZEC wallet.
- Ethereum and Solana mediator Grafana dashboards should mirror the Satoshi/Zcash chain dashboard layout. Use `ethereum_*` plus `wallet_balance_confirmed_eth`, `wallet_fee_estimate_wei`, and `wallet_eth_block_height` for ETH; use `solana_*` plus `wallet_balance_confirmed_sol` and `wallet_solana_slot_height` for SOL.
- Release version bumps must include every runtime flavor and client package, not only JavaScript services: root `package.json`/`package-lock.json`, Rust Gatekeeper `Cargo.toml`/`Cargo.lock`, Python Keymaster service metadata, Python Keymaster runtime metadata (`python/keymaster_service/src/keymaster_service/__init__.py` and fallback in `config.py`), Python SDK metadata, and any service/app `package.json` files that report `/version` or `service_version_info`.
- NPM package publishing must target `https://registry.npmjs.org` in both workflow setup and Lerna publish config. After a publish failure that already pushed version commits/tags, recover by publishing current package versions with Lerna `from-package` rather than running another version bump.
- The npm publish workflow pushes Lerna's version commit with `GITHUB_TOKEN`, which starts no `push` workflows, so required push-only checks (`unit-test`, `docker-build`) never report on a back-merge PR whose head is that commit. Push a maintainer commit (an empty one suffices) before expecting auto-merge; do not merge with `--admin` to skip them.
- A release branch is merged back to `main` with a merge commit, never a squash, and the merge is given a conventional headline. Lerna writes each package's changelog from the newest package tag that is an ancestor of the commit it is run on; a squash leaves the tagged commits off `main`, so the next release starts from tags years old and repeats old history under the new version (#1789). Every other pull request is still squashed. To check before a release, run `npx lerna version <bump> --no-push --no-git-tag-version --yes --no-private --force-publish` in a throwaway worktree and read the new section of each `packages/*/CHANGELOG.md`: it should compare from the last release's tag and list only what has changed since.
- NPM provenance/trusted publishing requires a current npm CLI for the publish step; if npm returns `E404 Not found` after OIDC exchange, upgrade the publish-step npm before falling back to token-only publishing.
- Lerna `from-git` only publishes tags on the checked-out commit; if release workflow fixes move the branch past the version tags, `from-git` can exit successfully with "No tagged release found". Recovery workflows must check out the tagged release commit or fail when the publish summary is empty.
- Ethereum Archon registries should use one canonical `ArchonRegistry` contract per registry name (for example `ETH:sepolia`); custom/private deployments need distinct registry naming or explicit non-canonical configuration to avoid fragmenting discovery.
- Ethereum mediator Gatekeeper block checkpoints are canonical every 10 confirmed blocks (`height % 10 == 0`) starting at `ARCHON_ETH_START_BLOCK`, and any block containing an `ArchonBatch` event must also be recorded for exact upper-bound timestamps. Keep the mediator's private scan cursor exact even when Gatekeeper block storage is sparse.
- Solana Archon registry support currently uses the Solana Memo program with an `ARCHON_BATCH_V1:` payload prefix and a deterministic registry address for `SOL:mainnet-beta` and `SOL:devnet`; discover by registry address, do not scan every slot or the global Memo program, and keep any future custom Solana program under a distinct canonical registry decision.
- Solana Memo instruction accounts are signer attestations. Do not attach a registry marker account as read-only/non-signer; canonical Memo-based Solana registries need a deterministic signer marker or a real custom program.
- Solana mediator scan cursors are internal slots, but Gatekeeper registration/block metadata should use produced Solana block heights. Keep `ARCHON_SOL_START_BLOCK` as the only operator-facing import/register floor; do not expose a Solana start-slot env var.
- Solana mediator block checkpoints are canonical every 100 finalized produced blocks (`blockHeight % 100 == 0`) starting at `ARCHON_SOL_START_BLOCK`; do not make this interval configurable because all nodes must independently produce the same checkpoint set.
- Auxiliary storage pinning is opt-in by registry through `ARCHON_GATEKEEPER_REGISTRIES_PIN`; consumers drain the generic `pin` queue, and local/ephemeral DIDs stay out of pin queues by default because storage can have ongoing payment cost.
- Generic pinning provider requests should not include registry in the human-readable pin name or provider metadata; the pin is identified by operation fingerprint/CID, while registry only controls enqueue eligibility.
- Optional Docker Compose fragments should remain included from the root `docker-compose.yml` and be toggled with Docker Compose profiles via `COMPOSE_PROFILES`; avoid asking operators to comment include files in and out by hand.
- Generic auxiliary pinning should target the standard IPFS Pinning Service API from the `pin` queue when possible; reserve per-operation Filecoin/Synapse storage for cases that need Filecoin proofs because small Archon ops are dominated by provider minimums and setup fees.
- `pin` in Gatekeeper `supportedRegistries` can be both the auxiliary pin queue and a DID registration registry when enabled; do not assume old auxiliary-only rejection semantics still apply.

- Keep chain-position and controller-history selection in Gatekeeper event authorization, shared by imports, confirmation replacements, reorganization, and verified replay. Low-level operation verification takes an explicitly selected authorizing document and does not resolve chain history. Select replacement/reorganization authority from the operation's predecessor, not the latest state.
- When changing Gatekeeper resolution metadata, update the resolution algorithm and field-omission rules in `docs/services/gatekeeper/README.md` alongside the implementations and parity tests. Deleted documents omit `updated`, including any earlier update timestamp.

- Chain mediators must skip unavailable batch/operation references and continue importing later entries; unavailable and nonexistent content cannot be distinguished. Persist failed entries for retry across restarts, continue past failures in retry passes too, and retain original chain metadata on recovery. Skipping is not evidence of complete controller history (#1150/#1151). Archon already gossips signed operations and batch assets; do not assume key-change records are absent merely because chain anchors contain references.

- When a maintainer changes an issue’s scope or splits acceptance criteria into a follow-up, synchronize the issue bodies and PR description. Explicitly retain unresolved correctness requirements in the follow-up; resolving a review thread as tracked elsewhere does not mean the defect is fixed.

- Archon nodes derive their best current authorization state from available evidence. Keep imported candidates durably separate from accepted histories; controller-history changes must reconsider rejected candidates and replay dependent histories at the import layer. `confirmed` records anchoring, not irrevocable authorization. Preserve original chain positions, distinguish repeated anchors of the same operation during deduplication, and rank competing unanchored successors by the lexicographically smallest canonical CID (ASCII order of canonical base32 strings). Apply the preference during insertion and replay; receipt order and ordinals cannot decide unanchored forks.

- Enforce self-controlled agents and agent-only asset owners at Gatekeeper authorization, including prospective transfers and immutable DID type. Use real signed fixtures to test rejected controller cycles; do not add replay oscillation/quarantine policy for relationships the protocol forbids. Controller removal and garbage collection must replay dependents before returning; public history reads must wait for startup repair and active replay.

- Before adding protocol safeguards, demonstrate reachability with real signed operations and the ordinary importer. Mocked failure tests establish containment, not protocol validity; distinguish inputs accepted by permissive implementation code from the documented agent/asset model.

- Bind event targets before queue deduplication and in the replay importer. A clean production audit does not justify adding hypothetical storage repair or unrelated prefix-policy changes; keep admission fixes scoped to their demonstrated bug.

- Public history reads and verification must hold the history lock throughout asynchronous resolution, including status-cache refreshes. GC persistence failures must propagate to callers and preserve pending imports; only successful GC performs queue cleanup. Parity ingress must preserve every fixture ordinal component.

- Canonical operation identity includes the complete proof; never deduplicate by signature alone. Retrieval CIDs may alias canonical operations only through cached content, not peer-supplied opid claims. Preserve cached aliases and signed predecessor bytes during startup repair; test canonical and alias predecessors plus real storage restarts.

- Confirm-fallback eligibility compares the confirmed prefix with local resolution under the same version/time bounds. Peer replies must match the DID, respect those bounds, and advance existing confirmed state; HTTP delegation must not mutate local history.

- CID batch ingress derives `registration.opidx` from the original CID-list index in both ports, independently of the batch ordinal prefix; parity coverage must record the anchoring block to exercise timestamp metadata.

- Treat startup health timeouts after replay changes as performance regressions to measure, not merely timeout settings to increase. Benchmark populated histories in isolation; agents are self-controlled, so replay their histories before assets without repeatedly rebuilding each controller’s dependents. Finish snapshot comparisons before resetting benchmark storage.
- When optimizing signature verification, compare acceptance against the existing verifier, including high-S rejection, malformed scalars, and compressed-key interpretation. Native SHA-256 verification must receive the signing bytes before the final hash, not the digest. Compare recovered benchmark outputs because historical snapshots may still need canonical-ID repair.
- Parallel replay must account for rejected evidence in the candidate journal: mixed-type creates or misaddressed events can invalidate independence assumptions even when accepted histories obey controller rules. Preserve sequential ordering at those boundaries.
- Keep Gatekeeper startup phases observable in both implementations with aggregate counts and elapsed time. Throttle progress logs, avoid per-DID identifiers and extra database reads, and report completed work rather than timer-based apparent progress.

- Hyperswarm wraps repeated operations in fresh receipt timestamps and ordinals. Sync optimizations must cover those restamped hints, preserve their first observation per canonical operation/registry, and keep distinct blockchain anchors eligible for authorization replay.

- Mediator batch completion must use batch-scoped pending evidence, not Gatekeeper's global pending count. When event processing throws, preserve the active event and remaining queue and propagate failure; never clear work and report zero pending. Preserve retries for the batch's own deferred events, busy/failed processing, and incomplete CID fetches; keep older Gatekeeper responses conservative.

- Gatekeeper performance checks must include concurrent resolution during TypeScript/Redis status scans and unchanged deferred-event retries, not only successful duplicate imports. Compare accepted histories structurally/canonically because Redis hydration can change object key order; retain missing-evidence recovery while avoiding repeated dependent replay.

- Protocol hardening work is tracked in `docs/plans/protocol-hardening-1149.md`. Registration validation may be enforced in version 1 per the 2026-09-17 user decision after a clean production-history audit and confirmation that other nodes share the database (see `docs/plans/registration-hardening-1158.md`). Preserve historical acceptance for key-permission and byte-limit changes unless their separate compatibility policy is explicitly revised. Validate a direct operation's target predecessor before storage/queue writes; keep import's historical predecessor selection and deferred recovery.

- For cross-port interoperability bugs, fix the failing implementation first. Treat changes to generated operation CIDs or genesis identifiers as a separate protocol migration; establish that a localized repair is insufficient before expanding scope.

- Before tightening protocol acceptance, add signed cross-port fixtures for the current behavior across submission, import, and restart. Keep proposed stricter rules explicitly separate from active rules, and select future policy from immutable genesis version rather than mutable registration metadata.

- Local TypeScript operation validation must treat optional `undefined` members as JSON omission, while still rejecting malformed JSON values such as `null`. Exercise both direct SDK calls and serialized imports when tightening field validation.

- Signed negative protocol fixtures should isolate the invariant under test: keep required fields complete and avoid unrelated invalid controller/document changes. For immutable-kind cases, changing only the registration kind should make the fixture valid if that equality check is removed.

- Preserve numeric JSON-RPC error codes when wrapping Zebra responses. Reorg tests must exercise the actual HTTP-200 `{error: {code: -5, message: "block height not in best chain"}}` envelope through the RPC client; a message-only mock misses the failure that stalls checkpoint recovery.

- In Zcash scan tests, inject transport failures at the client promise boundary rather than using Nock `replyWithError`, whose mock socket can emit delayed unhandled errors between cases. Keep actual HTTP-envelope coverage for JSON-RPC application errors.

- Mediator backlog metrics must retain newly observed tips before subsequent block reads, including mid-pass tip changes; test a successful block followed by a higher tip and a failed next block. Avoid redundant persistence when the observed tip is unchanged.

- Hyperswarm historical cutoffs and resolved update/deletion dates use operation `proof.created`, not node receipt time. Set the envelope time in the mediator and normalize imported/stored candidates before replay; resolution reads event time. Preserve predecessor order, operation bytes, and ordinals; do not extend this rule to local or anchored registries or introduce backdating safeguards without an explicit protocol decision (#1149).

- Before implementing protocol fixes, trace event production, transport, imports, durable evidence, and replay; establish ownership of the faulty value before adding resolver exceptions.

- Validate Rust startup optimizations against an isolated production-scale Redis copy with matching persistence settings, including timestamp-repair and unchanged startups. Build startup search/status views from the complete accepted replay snapshot after publication; exclude candidate-only histories, preserve runtime cache refreshes, and compare canonical histories, counters, and search/query results.
- When fixing Gatekeeper startup performance, trace both TypeScript and Rust service initialization. Both must consume replay-derived search/status views without immediately repeating full database scans; keep startup benchmark harnesses aligned with the actual service entry points.

- Gatekeeper Compose startup grace is configured by ARCHON_GATEKEEPER_START_PERIOD consistently across both runtime flavors and parity. Measure container-start-to-readiness time separately from individual phase/status timers; a longer grace period is not a replay performance fix.
- For standards-defined serialization such as RFC 8785, evaluate established libraries before extending a custom serializer. Test raw decimal parsing as well as output formatting; preserve canonical bytes through hashing and storage instead of parsing and re-encoding them.

- Before opening a code PR, run the root lint check as well as relevant builds/tests; fixture-generator scripts are linted by CI even when they are not executed by the test suite.

- Preserve canonicalizer return types: a missing JSON serialization must be rejected before encoding/hashing/storage, while optional undefined object members retain normal JSON omission semantics.

- Protocol documentation must distinguish whole-component replacement from field merging, predecessor-registry confirmation from a migration's resulting registry, and accepted-branch deletion from later evidence revalidation. Cross-check both Gatekeepers before turning explanatory prose into acceptance requirements.

- When consolidating protocol rules, search procedural checklists and pseudocode for superseded wording too; a new normative table does not correct contradictory identity, size-limit, or registry-selection instructions elsewhere.

- Convergence work must exercise ordinary signed imports with tied receipts, late predecessors, mixed local/gossip hints, chain confirmation, and controller-dependent replay. Distinguish finite permutation coverage from a formal proof, and audit retained production evidence before claiming existing forks.

- Keep accepted-history interpretation pure and predecessor-ordered. Share the predecessor-registry/confirmed-prefix walk, but keep whole-prefix anchoring separate from cutoff resolution; component replacement and deletion must agree in ordinary and verified resolution.

- Keep envelope policy in the per-port event-policy module. Queue deduplication uses incoming metadata, durable candidates use normalized clocks, and accepted-history replacement is separate. Do not fold content-backed alias storage or authority selection into these helpers.

- Keep distinct-successor comparison pure and after authorization, using the predecessor’s expected registry. Same-operation receipt replacement and replay traversal are separate; comparator extraction must add no database reads or replay passes.

- Choose provisional competing successors in the shared importer by canonical CID; do not globally CID-sort replay traversal. Preserve efficient predecessor-first processing and benchmark populated histories before changing replay ordering. An anchor outside the predecessor’s expected chain registry remains provisional for sibling preference.

- For provisional sibling ordering, `pin` supplies no chain priority even though it is a supported DID registry. Keep this distinct from the local/Hyperswarm helper used for receipt deduplication; cover pin-only and mixed pin/local imports with signed convergence fixtures.

- Formal convergence work must distinguish a unique canonical projection from proof that the production insertion/replay loop computes it. State graph, authorization, evidence-retention, and CID-abstraction assumptions explicitly; keep a checked bridge to shared signed fixtures, and audit theorem axioms without treating finite examples as a universal implementation proof.

- Proof CI caching must never skip signed-source/fixture freshness checks or implementation bridges. Always invoke Lake for dependency invalidation, execute the axiom audit explicitly, and keep nightly/manual clean builds plus an aggregate result that rejects failed or skipped jobs.

- Proof CI must enforce the documented theorem-axiom allowlist and regenerate signed source vectors before checking the Lean bridge. Validate the bridge’s genesis and update-shape assumptions; do not rely on a fixed operation-table index for genesis. Apply these checks to each new bridge, derive actions from operation records, and emit warnings-as-errors in generated Lean modules too.

- Operational replay proofs must model late genesis, missing predecessors, duplicate identity, suffix truncation, and the actual stop-on-unchanged condition. Distinguish operation-ID path equality from the runtime’s serialized event-record equality; a path-level pass bound is not automatically a bound on all metadata transitions.

- Convergence proofs must distinguish operation-path agreement from event-record stability: duplicate expected-registry receipts retain the first representation. Prove phase composition before applying an operation-ID pass bound to full-record replay; separate phase theorems do not establish the combined runtime loop.

- When extending Lean replay proofs, prove the event-to-ID projection and complete-path phase boundary before reusing path/metadata bounds. Keep synthetic receipt projection examples distinct from full signed-record bridge cases, and retain the existing transitive axiom allowlist.

- Replay proof bridges should compare the actual per-event replay importers against Lean-checked intermediate pass states and the final serialized stopping decision, while retaining public ingress/restart coverage. Codec round-trip assumptions apply to normalized JSON/model values, not arbitrary JavaScript object identity; finite bridge traces do not prove general serializer or executable refinement.

- In convergence models, derive an agent operation's signing authority from its signed predecessor chain. Deletion makes that predecessor terminal; it does not prevent a preferred sibling from replacing a deleted branch through an earlier live predecessor. Keep signature-oracle assumptions distinct from executable verification claims.

- Include new generated vectors in the CI freshness diff, not just the generation commands. Imported method entries are untyped JSON; uniqueness checks must match both ports on non-string IDs without broadening method-shape validation.

- Reject duplicate verification-method IDs after the same relative/absolute normalization used by key lookup, against the document DID (including asset documents). Check replacements in shared authorization; preserve distinct names, shared public keys, and same-name rotation.

- When modeling multiple verification methods, keep normalized method identity separate from public-key identity: a method can retain its name while replacing its key. Model current version-1 named-method lookup without inventing relationship-membership enforcement while #1156 is paused.

- Full-state convergence bridges must preserve whole-component replacement and omission semantics for didDocument, didDocumentData, and didDocumentRegistration. Keep the full-document/method-list projection explicit; deletion clears document/data while retaining registration, and registry changes require the separate chain-ordering model.

- When SQLite recovery tests time out, compare a targeted case with unmodified main and isolate temporary database I/O (for example TMPDIR=/dev/shm) before attributing failures to a refactor. Keep the pinned Node version and existing timeouts; avoid concurrent heavy suites.

- In generated component proofs, intern repeated opaque payload values and check their decoding once; do not repeat large JSON-string equality reductions for every delivery permutation. Measure proof memory before running expensive Lean and cross-port suites together.

- A proof projection contract must be required by the convergence theorem and instantiated by generated fixtures; a standalone agreement lemma does not connect independent authorization and payload tables. Keep deletion metadata assertions independent of payload assertions in cross-port fixtures.

- Repeated expected-chain anchors must reconsider earlier valid ordinals even after a copy is confirmed. A late predecessor can make a later copy apply first; retaining it can make controller cutoffs and asset authorization depend on gossip order. Reauthorize earlier replacements and cover reversed hints plus repeat/startup replay with signed evidence.

- Keep chain-anchor minimum proofs conditional on settled paths and fixed per-anchor authorization. Rank complete ordinals lexicographically, state tie/missing-position exclusions, and instantiate the general theorems from shared signed fixtures; do not present a minimum-selection lemma as a proof of dynamic controller replay.

- Chain-anchor fixture bridges must derive settled paths from signed predecessor IDs using paired operation/ID tables. Reordering source events (with remapped deliveries) or paired operation tables must preserve generated proofs; use stable ordinal descriptions rather than source offsets in generated annotations.

- When composing chain anchor priorities with successor replay, state the settled-anchor phase boundary explicitly. Preserve operation identity under priority encoding and instantiate the composed theorem from signed competing branches; passing finite runtime traces does not prove the interleaved replay loop reaches that boundary.

- Count distinct delivery permutations when reporting fixture coverage, and test uniqueness for each scenario size. Negative bridge tests must mutate the exact field guarded by the claimed invariant in both operation tables and matching event records.

- Interleaved replay proofs must distinguish next-event settlement under a fixed predecessor from whole-path convergence. Check signed intermediate event records and the serialized stopping pass in both ports before claiming the model matches runtime interleaving.

- Interleaved replay bounds must use decreasing operation/predecessor levels, not event priority ranks. Instantiate the depth condition in signed fixtures, include the extra stability-detection pass, and keep proof fuel distinct from production replay limits.

- Proof-model projection contracts must state local eligibility/representation obligations and be instantiated by the shared signed fixtures; derive history equality rather than assuming it as a bridge premise.

- When combining convergence and authorization proofs, derive event eligibility from the signed predecessor document and prove decoded paths execute; state separately whether shared fixtures cover combined chain-anchor/key-rotation behavior or only each domain independently.

- When a combined proof starts after genesis, seed the same preferred genesis event in runtime transition fixtures and retain separate public-import coverage for late genesis. Include wrong-branch keys and invalid ancestors when composing document authorization with chain priorities.

- When prepending a compiled genesis rank in a proof, require its owner to be the document genesis and expose decoded full-history equality; a parentless selected rank alone does not establish identity.

- Migration convergence audits must derive the expected registry from signed predecessor ancestry: confirm the migration on the old registry, its successors on the new registry, and never rank receipts from different registries by ordinal alone. Test misleading destination/old-chain receipts and return migrations through ordinary imports and restart.

- Registry-prefix proofs must exclude the incoming operation’s own change when selecting its expected registry. Keep receipt registry equality distinct from chain-priority policy, especially for local, hyperswarm, and pin.

- Migration proof receipt ranks may group registries arbitrarily, but must preserve ordinal order within each chain. Derive anchor eligibility from signed predecessor registry state, retain wrong-chain receipts in the proof input, and prove eligible sibling anchors share a registry before interpreting their ranks as chain priority.

- When bridging migration priorities, kernel-check the same-chain ordinal-rank contract against complete source ordinals, and distinguish compiled replay equality from correspondence with raw interleaved replay. Derive compiled acyclicity from the operation graph rather than expanding every receipt rank into a termination case.
- Lean simplification of generic natural-number equality can pull in `Classical.choice` through ordering instances. Under the proof axiom allowlist, use explicit `Option.some_beq_some`/`Nat.beq_eq_true_eq` reductions and recheck transitive dependencies instead of broadening the allowlist.
- A fixture generator for a strict ordinal-rank theorem must reject ties across every eligible same-chain receipt pair, including distinct operations at different ancestry depths. Validate the theorem's full domain, not only comparisons performed by the expected-path oracle.

- Migration ordering bridges may collapse multiple provisional receipts of one operation to one CID rank, but must track full receipt identity separately and preserve the first provisional observation. Exercise both gossip-first and wrong-chain-first deliveries through both per-event importers, and do not infer full metadata or stopping refinement from rank equality alone.
- Protocol proof completion is tracked by fixed criteria A1–C3 in `docs/plans/protocol-convergence-completion.md`. Map proof PRs to those IDs, distinguish protocol semantics from universal runtime refinement, and report scope changes explicitly instead of extending the rolling roadmap.

- Integrated agent proofs must derive registry changes and document authorization from the same component tables. Prove registry-fold/component agreement, including deletion carry-forward, and distinguish abstract Lean examples from the signed cross-port bridge required by A4.

- When composing agent replay proofs, derive local priority projection from normalized receipt ownership and preferred-rank selection. Synthetic provisional representatives establish ordering only; keep stored receipt metadata and the source-to-rank bridge as explicit separate obligations.

- Proof documentation must distinguish Lean module filenames from qualified theorem names (`Archon.*`) and update earlier status paragraphs when a criterion is completed; keep per-module axiom counts unambiguous.

- Chain ordinal uniqueness must be demonstrated per producer: Solana instruction indices are transaction-local, and separate transactions can collide. Keep the signed A2 tie regression through import/repeat/restart in both ports; distinguish equal present ordinals from missing-position policy.

- Agent convergence must cover the authorization-relevant receipt view, not only operation IDs/documents. Controller anchoring eligibility follows the confirmed prefix and per-version expected registry; an unconfirmed wrong-registry suffix must not switch proof-time versus chain-position authorization.

- Convergence audits must trace authoritative receipt producers and trust-boundary normalization before expanding protocol selection rules. Chain receipts require nonempty ordinals; missing-position examples admitted only by permissive imports do not establish a bundled-mediator or production occurrence. Preserve ordinal-free local/Hyperswarm/pin hints.

- Keep registry classification explicit: unanchored registries are local, Hyperswarm, and pin; locally stamped receipts are only local/Hyperswarm. Pin relay trust and candidate deduplication use the latter distinction, not the absence of a blockchain.

- Enumerate CID batch entries before filtering malformed references; both the appended ordinal and registration.opidx must retain the original list index. Validate ordinal prefixes before appending that index.

- Inspect completion and exit status of asynchronous lint/typecheck/test runs before committing. Reading a log tail and committing in the same shell command can commit a failed check; keep verification results and git mutations sequential.
- For integrated convergence proofs, derive the metadata-only phase from complete ranked selection and check the stop predicate on full records. Arbitrary-payload stopping does not prove payload irrelevance to controller authorization; keep that receipt-view obligation explicit.

- Bind convergence receipt views to producer-normalized operation clocks and authoritative chain facts, and check the actual selected header fields in both runtime ports. Use a finite reflected check for large signed-fixture source permutations rather than expanding disjunctions with simplification.

- Absence of a bundled receipt producer does not prove an input is forbidden when the documented protocol and existing signed fixtures admit it. Audit repeated pin receipts before treating every unanchored confirmation clock as intrinsic to the operation.

- Signed proof bridges must validate the genesis method, creation key, and signature oracle before treating the root as authorized; checking only successor signatures leaves invalid source fixtures inside the model domain.

- Pin receipts use operation `proof.created` at import and stored-candidate recovery, as approved for the A2–A4 clock counterexample. This is a timestamp rule, not a change to pin relay trust, deduplication, or ordinals.

- Rust event-to-JSON helpers must omit absent ordinals, matching `EventRecord` serialization; emitting `null` breaks reimport under ordinal validation. Cover the serialized round trip for unanchored receipts.

- Controller-selection proofs must distinguish the time-bounded resolved version from the whole confirmed-prefix anchoring scan; the selected version’s registry controls proof-time fallback. Preserve genesis admission and stop-at-first-excluded successor behavior.

- Asset proof normalization must derive authorization in each retained receipt’s own controller cutoff before projecting priority. A rejected chain receipt must not synthesize an authorized proof-time provisional hint. Keep predecessor-owner signatures distinct from prospective-owner availability, and include the local-controller creation restriction.

- Asset proof models must distinguish the creation-only proof DID-prefix check from successor authorization by normalized named-method lookup in the predecessor owner's selected document. Do not add a successor prefix restriction while addressing proof-review comments. Signed bridges should exercise secondary methods, missing methods, whole-component replacement, and actual database reopen; generate controller histories from retained sources rather than fixture-supplied accepted projections.

- Final protocol composition must feed assets the histories returned by the actual finite agent replay phase. Check source admission and full-document projections in the top theorem’s signed bridge; do not replace phase execution with an assumed shared controller table.
- A documented direct-operation timestamp producer is not enough to establish the import clock contract. Audit signed local receipts through ordinary import and recovery too; do not exclude their demonstrated authorization effects as arbitrary admin input.
- Local event clocks normalize at both ingress and candidate recovery: creation uses operation.created, updates/deletions use proof.created. Keep the final protocol model’s clock derived from those signed-operation fields, and check creation fixtures whose creation/proof times differ.
- Before omitting a receipt field from the convergence key/view, trace its use in contextual authorization. In particular, registration metadata can trigger controller selection even on an unanchored receipt; audit that with signed imports instead of assuming the registry name makes the field irrelevant.

- Chain-based controller selection requires an actual chain registry as well as registration metadata. Local/Hyperswarm/pin receipts use proof-time authorization even with metadata; preserve their evidence and repair old projections. Audit direct-operation producers as well as imports/recovery when changing clock normalization.

- In proof receipt views, distinguish source-registry matching from public genesis confirmation. Unmatched genesis has no cutoff clock but is still admitted; prove matching-source clock equivalence before expanding the model to retain irrelevant receipt metadata.

- A fixed authoritative chain snapshot does not by itself justify identical optional registration-metadata presence on repeated receipts. Audit same-position incomplete/complete copies through candidate deduplication, controller anchoring and replay before treating them as one semantic receipt class.

- When tightening chain receipt admission, update the HTTP parity harness as well as unit/proof fixtures, and synchronize the theorem, completion, and hardening summaries.

- Chain receipts require complete registration metadata consistent with ordinal before queue deduplication and per-event replay. CID ingress validates batch metadata before fetching and derives opidx from the original CID-list index. Keep malformed-receipt rejection separate from unconfirmed relay and missing controller history; do not add storage repair without production evidence.

- Bind decoded proof receipt headers to authoritative chain facts and require complete chain metadata in the final convergence theorem. The signed bridge must check ordinal/registration agreement; do not revive incomplete-only protocol instances or weaken the authorization binding.

- DID document repair must use the wallet's actual operation-signing method, preserve valid permissions and unrelated components, and sign against the inspected predecessor. Normalize method IDs before constructing proofs; absolute IDs must not be prefixed with the DID again. Keep repair explicit, and maintain capabilityInvocation references during rotation in both Keymasters.

- Keymaster CLI additions must also have MCP tool mappings in `packages/mcp-server/src/tools.ts`; run `tests/mcp-server` alongside CLI parity tests. Mark writes as mutating so read-only MCP configurations omit them.

- Test encoded aliases through real HTTP routing, not only SDK URLs or direct handlers. FastAPI matches decoded paths, so endpoints supporting slash-containing aliases need a `path` converter and dispatch coverage.

- Keymaster method-ID comparison must match Gatekeeper: expand only leading `#` references. Python operation signing must search retained wallet derivations for the confirmed public key, as TypeScript does; the newest wallet index need not be the active key.

- Asset repair reports must preserve why controller repair is unavailable; recommend a separate controller repair only when that controller report has `canRepair: true`.

- Wallet and demo-client DID repair must use the shared `@didcid/wallet-ui/did-repair` dialog with injected Keymaster callbacks. Keep repair decisions in Keymaster, discard stale inspection results when the target changes, and require an explicit repair action after displaying proposed changes. Alias inspection must retain the resolved canonical DID separately from document names and editable inputs; post-repair refreshes on every consuming surface must use the repaired DID rather than another tab’s selection. Identity views refresh only for their own DID; generic viewers follow the repaired canonical DID.

- Before merging or enabling auto-merge, verify the squash/merge commit headline uses a conventional commit prefix, as required by CONTRIBUTING.md. Set the merge headline explicitly when the PR title is not conventional; do not rely on GitHub defaults.

- Before adding deferred-event retirement machinery, trace successful GC queue cleanup, the lifetime of batch-ingress deduplication, mediator completion checks, and durable candidate replay together. Do not describe retries as indefinite without checking those existing bounds.

- Run resource-intensive Docker builds, dependency installs, and native frontend builds sequentially on this shared host. Check load before starting; when load rises sharply, stop task-owned jobs before further diagnosis, and do not restart Docker without authorization.

- For internal L402 exemptions, trace both the Drawbridge validator and the upstream credentials sent by each Keymaster service runtime. Use an explicit upstream credential rather than automatically forwarding the local admin secret to a configurable remote URL. Match the configured admin key, never a source address; wrong keys must retain the normal paid path, and exemption metrics must not include secrets.

- Caller-controlled public HTTPS requests must validate the destinations used by the connection, not perform a DNS preflight followed by another hostname lookup. Keep Host and TLS identity intact, revalidate redirects, reject mixed private/public DNS answers, and keep Node-only transports out of browser bundles. Test a real blocked connection as well as mocked redirect flows.

- Select platform-specific public HTTPS transports through package conditional exports so Node consumers receive DNS protection by default without Keymaster constructor injection. Verify both Node ESM/CommonJS and browser bundle resolution.

- A Tor hidden-service hostname file survives container exits. Before publishing its onion for DIDComm or Lightning, prove that a bounded SOCKS connection reaches that hidden service; report reachability separately from Gatekeeper readiness and configured capabilities.

- Current-suite operation examples in `docs/scheme.md` must have their proof signature and canonical operation CID checked against Gatekeeper; never relabel a legacy proof or edit a derived DID without recomputing the signed bytes.

- Chain mediator batch logs should label `ImportBatchResult`'s submitted-batch counts separately from Gatekeeper's global queue and processing counts. Keep the raw imported/processed API responses in persisted discovered items so retry behavior does not change merely to improve logs.

- When simplifying Memeplex, keep attribution and publication-state rules in one protocol core; derive kind-specific counts and withdrawals from that state. Preserve agreed wire fields and grant policy, keep Memepool choices separate, and distinguish protocol changes from editorial restructuring.
- Validate the whole proposal when asked for a protocol review, not only its latest fix commit.

- Validate Cashu wallet changes against a real `cashubtc/mintd` with its fakewallet backend, in a throwaway container, as well as the in-process fake mints. Stale NUT-13 counters are detected from NUT-09, not an error code: cdk-mintd sends 20006 on mint and melt and 11008 on swap where NUT-00 lists 11003. Keep `packages/keymaster/src/cashu.ts` and `python/keymaster/src/keymaster/cashu.py` in step; both run on `tests/fixtures/cashu-*-vectors.json`. cashu-ts rejects a creqA whose fields have the wrong type when it decodes it. The Python port's decoder (`_check_request_types` in `cashu_crypto.py`) rejects the same ones as an invalid `request`, and accepts a creqA's amount in the same forms as cashu-ts (`_request_amount`). So a library update that changes what is rejected shows up as a failing vector in `cashu-request-vectors.json`.

- Pushing a release tag runs the release assets workflow, whose `softprops/action-gh-release` steps upload the APK and, for `v*` tags, the browser extensions to that tag's release and publish any draft they find (`draft` defaults to false). Draft GitHub release notes only after that run has finished, or the maintainer loses the chance to review them before they go public.

- Drawbridge proxies must not forward the client's `Accept-Encoding`: fetch has to decode the upstream body, and Node 22's fetch cannot read zstd, which browsers offer only over HTTPS. Run browser checks through a real https host as well, since an http test stack cannot show this; `curl -H 'Accept-Encoding: zstd'` reproduces it.

- In one Compose file, only one service may build a given image tag. Compose labels an image with the service that built it, so sharing a `build:` block leaves the tag with a varying ID and restarts every container on it, including the live CLN node. Other services use `image:` with `pull_policy: never`.

- Grafana 10.4 exits at startup if a provisioned email contact point has an empty recipient, and its default policy logs an SMTP error for every firing alert when SMTP is off. Keep optional alert delivery in a file that compose selects from the recipient setting, with a muted route in the unset case, and run provisioning changes in a real throwaway Grafana because a bad file stops the service. Grafana sends SMTP login only over TLS, so a test catcher needs STARTTLS.

- `docker compose restart` restarts every listed container at once and ignores `depends_on`, so a service can come back before the dependency it waits on and exit (node-runner's Restart node stopped Gatekeeper this way, before Redis was back). To restart several services, `stop` them, then `up -d --no-build --no-recreate` the same services, which waits for each `service_healthy` dependency and does not recreate drifted containers.

- A review comment that calls an input "valid" for an upstream tool does not make it a supported Archon configuration. Before handling a new input form such as `COMPOSE_PROFILES=*`, check whether `sample.env`, the docs or this file support it; if they do not, reply that it is out of scope instead of implementing it.

- Handling PR review comments means three sources: top-level review comments with no reply (`pulls/N/comments`, paginated), every review body (`pulls/N/reviews`, paginated), and conversation comments (`issues/N/comments`). Copilot reports issues it finds in unchanged code only in a later review's body, under "previously missed issues", and never opens a thread for them, so a query for unresolved threads misses them. Answer those in a PR comment naming each item and its fix.

- An update must supply at least one of `didDocument`, `didDocumentData` and `didDocumentRegistration`, and none of them may be null. `didDocumentData` may be any other JSON value, because accepted assets contain arrays and strings. One helper in each port applies this rule on submission, import and replay (`tests/gatekeeper/update-component-v1-vectors.json`). A JavaScript truthiness test is not a protocol rule: it rejected `""` on one path and nothing on another (#1661, #1662).

- A change to what an operation may contain or to what resolution accepts and returns is a change to the did:cid method. Read the matching section of `archetech/didcid-specs` first, and change the specification with the code, not after (#1463 added `versionId` selection against text that excluded it).

- A `proofValue` and a key's `x` and `y` are unpadded base64url, and both Gatekeepers reject `=` padding. The multiformats decoder silently drops padding, so the TypeScript port checks for it before decoding (`tests/gatekeeper/base64url-v1-vectors.json`, #1663). When a port uses a decoder from a library, test it with the inputs that the other port's decoder rejects.

- A resolution option that cannot be used returns `invalidOptions`, never the latest version. Both ports check `versionTime` and `versionSequence` where a request enters, and routes pass an unparsable value through instead of dropping it (`tests/gatekeeper/resolution-option-v1-vectors.json`, #1664). Keep that check out of internal resolution, which controller selection and credential verification call with their own bounds: there, a time bound never excludes the creation.

- A `versionSequence` identifies exactly one version. When the history a request walks does not reach it, both ports return `notFound`, not an earlier version, and confirm-fallback accepts a peer's response only at exactly that sequence. The rule is applied where the request enters, after internal resolution, which still stops at the bound. Both Keymasters turn that `notFound` into "version N not found" for a DID that exists (#1664).

- On import, the TypeScript port marks an event `deferred` when `InvalidOperationError` is thrown and `rejected` when anything else is thrown, while the Rust port defers every error. So caller-supplied data that cannot be parsed (a `proofValue`, a key) must raise `InvalidOperationError`, which matches Rust's "Invalid operation" label; otherwise the two ports report different statuses (#1668). Deferred events are cleared at the next garbage collection; do not add machinery to retire them sooner (#1178).

- The IPFS addresses in a peer's DID document are written by that peer. `KuboClient.addPeeringPeer` dials only multiaddrs that begin with a public IP literal, and at most sixteen per peer, so that a peer cannot make this node's IPFS daemon connect to addresses inside the node's own network. Use `isPrivateHostname` from `@didcid/common/net` for such checks; the `ip` package is unmaintained and was removed. When a dependency alert names a function, trace who can reach each call before judging it: the code path with no check at all was the one next to the flagged call.

- The shared private-address guard treats an IPv6 address as public only if it is inside `2000::/3` and not inside `2001::/23`, `2001:db8::/32`, `2002::/16` or `3fff::/20`. Both ports list these ranges explicitly, and the lists are the same. The Python port does not use the `ipaddress` flags (`is_private`, `is_global`, `is_reserved`), because what they cover changes between Python releases, and on 3.12 they already allowed addresses that the TypeScript port rejected. Test a guard change under more than one Python version (`uv run --python 3.14`). Listing private IPv6 ranges one at a time missed site-local, NAT64 and 6to4. Add new cases to `tests/fixtures/private-hostnames.json`, which both ports and the IPFS client run. Jest maps `@didcid/common/net` to source so that those tests exercise the guard as written and not the last build.

- Every Hyperswarm connection needs an `error` listener (`trackConnection` in `services/mediators/hyperswarm/src/connections.ts`). A stream without one throws from inside its teardown and never emits `close`. Hyperswarm then keeps the dead connection, and when that peer reconnects under the same key, it waits for the dead connection to close before announcing the new one. The peer is then connected but never heard from. Peers running a mediator from before this fix still behave this way, so a node that had peers and lost them all rejoins its topic as a new peer; a node that never had a peer keeps its key (#1636). A healthy container that logs connections but no `received ... from` lines is in this state.

- `GET /api/v1/changes` lists the DIDs whose accepted histories changed after a given sequence number, in the order the node changed them. A reader that follows a node uses this endpoint, not the events feed, which is ordered by event time rather than arrival (#1689). The log lives in the event index of each Gatekeeper port, which every history write already goes through, so a new write path needs no hook of its own. Sequence numbers and the epoch belong to one node and one build of its histories: never compare them across nodes or ports, and limit parity fixtures to rejected requests. The feed only observes writes; if it ever influenced import or replay, it would become part of the protocol.

- `POST /api/v1/dids/versions` returns every version of a DID, each exactly what resolution returns for that `versionSequence`. A reader that needs a DID's whole history uses it and applies its own rules to the versions; it does not export events and apply their operations, which repeats resolution in a second place. Both ports build the answer by calling their resolver once for each sequence, so the endpoint cannot drift from resolution, and its tests compare the two directly.

- A version's `timestamp.upperBound` is the block that anchored it, so both Gatekeepers report one only when the event's own `registry` is the registry the block is looked up on. A block height comes from a receipt, and a receipt belongs to one chain: never look up a height on a registry without checking that the receipt is on that registry (#1694, where a Bitcoin block was reported for an Ethereum receipt). Testing one way an input can arrive does not show that the other ways are safe: that defect was missed because the tests covered a receipt merged into an existing event, not one that arrived first.

- The Memeplex indexer (`services/memeplex-indexer`, profile `memeplex`, port 4233) keeps its index in memory and rebuilds it from the Gatekeeper at each start, so it has no volume. Each service must have its own host port. Before assigning a port to a new service, search the compose files for it: two services that publish the same port start on a node that enables only one of them and fail on a node that enables both (the indexer took the Zcash mediator's 4238; `tests/ci/compose-host-ports.test.ts` rejects a shared port). The indexer's health check only checks that it is listening. Separately, `GET /api/v1/ready` returns `false` until it has read every DID once, which can take longer than any health check will wait. Drawbridge exposes the indexer at `/memeplex`, restricted to the indexer's `/api/v1` and to reads, through `memeplex-proxy.ts`. A route added to the indexer must also be added to `MEMEPLEX_ROUTES` in Drawbridge's `metrics-path.ts`, or its requests are labelled `/memeplex/:other`.

- Normalizing identifiers in known routes does not bound a service's request metrics: a path that is not a route also becomes a label, and the caller chooses the path. Drawbridge labels a request in one of three ways. A request that matched a declared route gets the route's own pattern. A request that no route or mount handled gets `/:unrouted` (`markUnrouted`, mounted last). A request that a proxy mount forwarded gets its normalized path; Drawbridge keeps at most 500 of those labels and labels the rest `/:other` (`labelLimiter`), because a mount forwards paths it cannot enumerate (#1697). Declared routes are outside that cap so that made-up paths cannot crowd out a real route's label. Both Gatekeepers label a request with the route it matched, and an unmatched request `/:unrouted`: the TypeScript port uses Express's matched pattern (`routeLabel`), and the Rust port uses the literal each handler records. In Express, a label built from the request path of a mounted router is wrong, because the path a handler sees no longer includes the mount: the conformant surface was being labelled with the resolved DID, one series per DID. When a public service records a path as a label, bound the unknown paths as well as the known ones.

- The responder to a challenge is whoever created the response asset, not whoever controls it now. An asset's owner can transfer it to any identity, and that identity signs nothing; a response's contents are encrypted to the challenger with a key made for that purpose, so nothing in them identifies the author. An owner can also replace an asset's contents and transfer it back to its creator, so "its creator controls it" is not enough either. `verifyResponse` in both Keymasters reports a responder only for a response that is still at its first version, the one its controller signed with those contents, and otherwise does not match. Before trusting an asset's controller as evidence of who did something, ask whether a transfer could have put it there. The repo `.venv` imports the Python packages of the main checkout: in a worktree, run pytest with `PYTHONPATH` set to the worktree's `python/*/src`, or the tests pass against code that was not changed.

## Memeplex and Memepool

### The verifier package

- `@didcid/memeplex` is the Memeplex verifier. It receives evidence as input and makes no network requests.
- The evidence is the versions of a DID as a Gatekeeper resolves them (`POST /api/v1/dids/versions`). The verifier applies Memeplex's rules to versions and never reads or applies an operation, because deciding what a version is belongs to the Gatekeeper.
- The verifier's fixtures are built by importing signed histories into a Gatekeeper, with the block of each anchor, and recording what it resolves.
- Its schemas and validators (`packages/memeplex/src/schemas.ts`, `validators.generated.ts`) are generated from `share/schema/memeplex/v1` by `npm run generate -w @didcid/memeplex`; `tests/memeplex` fails when they are out of date.
- The validators are compiled at build time, because compiling a schema at run time builds code from a string, which a browser extension's content security policy forbids.
- The package is `private` until the verifier is complete; lerna does not publish a private package.
- A `feed` object holds only a `title` and `content`, a reference to an `application/json` document that holds the feed's lists. The schema covers the object, and the verifier never reads the document. Anything added to feeds later goes in the document, so the object's schema stays as it is after version 1 is published.
- A feed is in no timeline, thread or activity list. `MemeplexIndex.feeds(author)` and the indexer's `GET /api/v1/feeds?author=` list an author's published feeds, and `/publications/:did` serves one like any object.
- An action is mapped to the kinds it permits in `ACTIONS` in `packages/memeplex/src/grant.ts`. A new action also goes in the `action` enum of the grant and grant request schemas, `GRANT_ACTIONS` in `services/memepool/src/api.ts` (which reports what a grant no longer allows), and the labels in `ACTIONS` in `apps/memepool/src/App.tsx`. The wallets show actions as the request names them and need no change.

### The client library

- The package's second entry point, `@didcid/memeplex/client`, implements what a client does to request a grant and publish. It works through a Keymaster and a Gatekeeper passed in by the caller and does not reference any implementation of either, so the package has no runtime dependency.
- To rehearse a Memeplex flow without a chain, the test anchors what is queued itself, as `tests/memeplex/client.test.ts` does. Grants are valid only on the mainnets; do not add a test registry to make a grant valid elsewhere.
- A client checks an object's kind against the grant's scope before it creates anything (`allows` in `@didcid/memeplex/client`; the service returns 403 and the pages do not offer the action). The node accepts an object outside the scope but it is never attributed, so nothing downstream ever reports that it failed.

### Grants and the wallets

- A grant request is a DID: an asset that its client creates, like a challenge. It is referred to by an auth link, like a challenge: `archon://auth?grant=<DID>` alongside `archon://auth?challenge=<DID>`.
- The query parameter tells the wallet which kind of DID it is, and each wallet's routing passes it on: the mobile and web wallet in `useDeepLinks` and `main.tsx`; the extension in its content script, background and popup; and all of them to the Auth tab through `pendingGrant` in `WalletNavigation`, as `pendingChallenge` does for a challenge.
- The Auth tab also checks what the DID contains: the challenge path does not respond to a DID that contains a grant request. A grant is created only when the user approves it in the review.
- The requester is the request's controller, and only at the request's first version (`readGrantRequest`), for the same reason that a challenge's responder is taken from the response's first version. The request names no client and the grant names the request, so no nonce is needed.
- A service that shows requests creates one per session, not one per page view.
- Keymaster's grant support (`createGrant`, `listGrants`, `updateGrant`, `revokeGrant`, their routes, CLI commands and MCP tools) is generic and names no app. A request is an asset containing `<app>GrantRequest`, a grant is an asset containing `<app>Grant`, and Keymaster checks only the shape that every request has.
- What an app's actions mean, and which registries it permits, are for that app's verifier to decide, so a grant that Keymaster creates is not automatically valid for the app. Do not put an app's schema or vocabulary in Keymaster.
- The same applies to the wallets. Grants are a section of the Auth tab (`AuthTab`, with `GrantsView`), and they are read with the pure helpers in `@didcid/keymaster/grant` (`grantRequestOf`, `grantIn`, `anchoredOn`) that Keymaster itself uses, so the wallet and the CLI cannot interpret a request differently.
- The standalone clients have the same section: `GrantsPanel` in `packages/keymaster-ui` mounts `@didcid/wallet-ui/grants` with the client's own Keymaster, as `CashuPanel` mounts the Cashu view. There is one Grants view, not a demo copy of it. `gatekeeper-client` accepts a request as `?grant=<DID>`.
- A package subpath that a wallet imports needs a bundler alias in `apps/react-wallet/vite.config.ts`, `apps/browser-extension/webpack.common.js` and `apps/browser-extension/vitest.config.ts`, and also in the standalone clients' `vite.config.js` when their UI imports it; each of these files lists the aliases. The extension's tests fail to resolve a subpath that only its build config knows about.
- A grant request must list the `registries` its client can publish on. A client publishes on its grant's registry, and a wallet's node need not support the same chains as the client, so the wallet offers the intersection and creates nothing when it is empty. The grant itself does not include the list.

### The Memepool service

- Memepool (`services/memepool`) is a Memeplex client run as a service. It holds the client's key. A user signs in by answering a wallet challenge and grants the service's DID, and the service finds that user's grant on the node by its creator, so it keeps no record of grants. The only per-user data it keeps is each user's feeds and settings, in vaults (see Feeds).
- The user's key never leaves the wallet.
- The service keeps its key in its own wallet (`data/memepool/wallet.json`, the `memepool` profile, port 4237), not in the node's Keymaster. A challenge is created, and its response read, as the wallet's current identity, and services sharing one Keymaster would change that identity under each other.
- The Memepool service is built on Archon: do not reimplement in the service anything the node already does, such as serving IPFS content or limiting download size. A route here that served bodies only for content this instance had published made an article unreadable on every other node. This is not a rule against the service doing work that only it can do, with its key, its sessions, a vault it owns, or its internal connection to the indexer.
- The client that publishes an object pins the content it refers to. So Memepool stores an article's `body` itself (`content` in `createMemepoolApp`, which is the node's IPFS; adding content pins it, since `ipfs.add` defaults to pinning in both Gatekeeper ports), and rejects a `content`, `pdf` or `source` reference that it did not store. It does not read bodies back: the pages fetch an article's body from the node by its CID (`/api/v1/ipfs/text/:cid`).
- The generic publish route (`POST /objects`) refuses a `feed` object with 400, because a feed's `content` refers to a document the service has not stored, as it refuses any reference it did not store. A feed is published only through `POST /feeds/:did/publish` (see Feeds), which stores the document itself.
- A wallet sends its response to a challenge's `callback` as `{ response }`, and the wallet is not the browser that asked. Memepool's `/callback` stores the response and signs nobody in; the browser that asked collects the sign-in at `/login`.
- Drawbridge's generic proxy joins an upstream's `Set-Cookie` headers into one header, which a browser reads as one broken cookie. An upstream that sets cookies must be proxied with a `cookiePath`, which passes each cookie on as its own header and sets its path to the mount (`/memepool`), so that it is not sent to the node's other routes.
- A route added to the service must also be added to `MEMEPOOL_ROUTES` in Drawbridge's `metrics-path.ts`, or its requests share the label used for paths that match no route.
- The service's image builds the pages, and the service serves them as static files alongside its API. Drawbridge's mount lets through reads of anything not under `/api`, and restricts `/api` to `/api/v1`. It decides which case a request is from its path, with dot segments resolved.
- The data shown alongside a publication can be read without signing in, just as the publication itself is read from the indexer: `GET /identities/:did`, `/avatars/:did` and `/images/:did`. This lets anyone read a link. Every other service endpoint requires a signed-in user.
- An author's avatar is the image asset that the identity's document names as `avatar` (Herald reads the same field), served by the service at `/avatars/:did`. These bytes are chosen by an untrusted party, so the service serves only raster image types, never SVG, and reads no more than `AVATAR_LIMIT` whatever size the asset claims. The pages draw a placeholder figure when it returns 404.
- An identity's `name` and `address` are also in its document (`/identities/:did`). The name is a claim: show it as text, always with the DID next to it. The address is passed on only when its domain confirms that it belongs to that DID (`addressOwner` in the service), because anyone can write someone else's address into their own document. `addressOwner` uses the public-HTTPS transport, with a deadline that ends the request and a cap on how much of the response it reads (`Keymaster.checkAddress` has neither), and accepts only ASCII addresses, since a confirmed address must read as what it is.

### Feeds

- A user's private feeds and settings are vaults that the service's own Keymaster creates and owns, with the user as the only member (`services/memepool/src/feeds.ts`). Only the service's key and the user's key can read them. This is consistent with the service being built on Archon: the node stores the vaults, and the service does only what needs its key and its sessions.
- Each feed is a vault whose DID is the feed's DID, holding the feed document as the item `feed`. Each user has one settings vault, holding the item `settings`: the DIDs of their feeds, the current feed, and the seen state for notifications and the timeline.
- Vaults are created on `hyperswarm` whatever registry the service's identity is on, like embedded images. They are not Memeplex objects. A vault write costs about 50 to 110 ms against an in-memory Gatekeeper.
- The service finds a user's settings vault by the alias `settings-<22 characters of base64url of the SHA-256 of the user's DID>` in its own wallet, because Keymaster aliases are at most 32 characters and cannot hold a DID.
- A feed document starts with `"feed": 1` and has `title`, `follows`, `hides`, `labellers` and `hideLabels`, and may have `includes`, a list of DIDs of other feeds. The service checks only the shape of those fields, sets no size limit on the lists, and stores and returns every other field unchanged, so a field added later is not lost.
- A user's vault reads and writes go through one queue per user (`FeedStore.serial`). A seen-state write is merged with what is stored, with the 500-entry cap and `cutoff` rule the pages use, so two browsers do not undo each other.
- The service creates a user's settings vault the first time they ask for their feeds, with no feeds in it. It does not create a "Home" feed; the pages do that. It creates no vault for an author on the site's block lists.
- A feed is the user's only if its DID is in the user's settings. A read through any other DID is a read through a published feed, and a DID that is neither gets the same 404, so a request does not reveal whether a DID is someone else's private feed.
- A read through a feed (`/timeline`, `/activity`, `/publications/:did`, `/threads/:did`, `/boosts/:did`, `/tags/:did`, each with `feed=<DID>`) asks the indexer by POST with the feed's lists and returns the indexer's status and body unchanged (`IndexerError` carries them). Through one of the user's feeds, the timeline's authors are the signed-in user followed by the feed's `follows`; the user's own DID is not stored in `follows`. Through a published feed, they are its `follows` alone.
- A read through a feed uses its effective lists (`FeedStore.listsOf`): each list is the union of the feed's own and those of every feed it includes, transitively, and each feed is read once, so two feeds may include each other. An included DID that is one of the user's feeds is read from its vault; any other is read as a published feed (`PublishedFeeds`), which includes nothing further. An included DID that cannot be applied (a deleted feed, someone else's private feed, a feed whose document cannot be read, a published feed that is withdrawn, blocked or invalid, anything else) is left out, and `GET /feeds/:did` lists it in `unavailable`. Deleting a feed leaves the `includes` that name it in place. An author both followed and hidden is hidden, because the indexer leaves hidden authors out even when they are in `authors`.
- A user publishes a feed with `POST /feeds/:did/publish`, sending the four lists they reviewed and confirmed (`400` without them). The page and the service work the effective lists out separately, so the service publishes only when its effective lists have the same entries as those sent, and otherwise answers `409` with its current lists; the pages then show the confirmation again with those lists and publish only when the user confirms them. The service writes the feed's effective lists, as they are then, to the node as one `application/json` document `{ "feed": 1, title, follows, hides, labellers, hideLabels }` with no `includes`, and publishes a `feed` object referring to it under the user's grant, by the same grant selection as `POST /objects` (`grantFor`). The private feed keeps the object's DID as `published`, which only the service writes: `POST /feeds` drops it and `PUT /feeds/:did` keeps the stored value. Publishing again edits that object with a new document, under the grant it was created under: a grant's scope limits creations only (`authorityAt`), so only a first publish needs `memeplex:feed`. An object that resolves as deactivated is replaced by a new one; a lookup that fails fails the request and is never taken for a withdrawal. `DELETE /feeds/:did/publish` withdraws the object and removes `published`. A published object must always be named by a private feed, because that is the only way to withdraw or edit it: `DELETE /feeds/:did` refuses a published feed with 409, and fails with 502 when the feed's document cannot be read, and when a new object was created but `setPublished` fails, the service withdraws the object (best effort) before failing. The pages offer no Delete on a published feed's page, and `useFeeds.remove` shows no optimistic removal for one.
- A published feed is read from its attributed version as the indexer reports it (`GET /publications/:did` on the internal connection), never from the latest version on the node, so a pending or never-attributed edit is not used. The indexer is asked each time the feed is used, and the document is read from the node only when the attributed `versionId` is new; the lists are kept in the same size-bounded cache as feed documents, keyed by that version. The document is read with no limit of the service's own (the node's download limit applies), and checked with the feed document rules, ignoring `includes` and unknown fields. A published feed that is not attributed, is withdrawn, is not a `feed`, has a document that cannot be read or is invalid, or whose DID or author is on a site block list gets the same 404 as any other DID.
- The reads with `feed=` and `GET /published/:did` are open to a visitor, who can read through a published feed only. `GET /published/:did` gives a published feed's title, author and lists, and `pending` (whether a later version waits to be anchored) only to its author.
- The service keeps feed documents and settings in memory once read, and drops a feed document when it writes that feed.
- `/timeline?feed=` also takes `author=<DID>`, which reads that one author's publications through the feed's lists. The pages use it for an author's page.
- In the pages, a signed-in user always reads through their current feed: `Api.through(feed)` returns an `Api` whose timeline, activity, thread, publication, revision and responses go to the Memepool service with `feed=<DID>` and no lists of their own. A visitor has no feed and reads the indexer with the site's labellers (`labelledBy`). Coauthors and anything else the service does not offer through a feed still go to the indexer.
- The pages read the user's feeds and seen state from the service before showing anything (`Signed`, `keptFor`). A user with no feeds gets a "Home" feed made from `memepool.follows`, the site's labellers adjusted by `memepool.labellers.<DID>`, and `spam` and `nsfw` as hiding labels, and the browser's `memepool.seen.<DID>` and `memepool.seen-timeline.<DID>` are posted to `/settings/seen`. After that the pages never read or write those four keys, and they leave them in `localStorage`. If two browsers make "Home" at the same moment, each one lists the feeds again after creating one, keeps the first in the list, and deletes its own if it is not the first.
- Follow, Unfollow, "Use their labels", and every edit on a feed's page change a feed through `useFeeds`. A change is a function applied to the document, shown at once, and written in the background. Writes go through one queue per page, so two writes of a feed are never in flight at once. Each write names the version of the feed it was made from; on a 409 the page applies the same change to the service's document and writes once more. If that also fails, or the write fails another way, the page shows the feed as the service has it and says the change was not saved. Each successful write of a document makes a new `api`, so what is shown is read again.
- The pages list feeds by title from `GET /feeds` and read a feed's document with `GET /feeds/<DID>` only when they need it: the current feed's and those of the feeds it includes, transitively (for follows, labellers, hiding labels and who is blocked), and another feed's when its page is opened. Every read goes through `load` in the `useFeeds` queue. Reads through a feed need only its DID.
- The header has a feed switcher (a `select`) and an "Edit feed" link. Choosing a feed calls `PUT /settings/current` and shows the timeline through it. A feed's page is at `feeds/<DID>`: its name, Copy, New feed and Delete (not offered for the last feed), and its follows, blocked authors, labellers and hiding labels, and the feeds it includes when it has any. The feed's own entries can be removed there. Entries that an included feed adds are listed after them with a link to that feed and no Remove. An included published feed is listed by its title and author with a link to `f/<DID>`, and the entries it adds are listed with it. An include that the service lists in `unavailable`, or that `GET /published/:did` does not find, is marked as not applied, and can be removed. There is no way to include a feed by typing its DID; Subscribe on `f/<DID>` includes one.
- Any feed's new version makes a new `api` (not only the current feed's), because the current feed may include the feed that changed.
- Publishing and withdrawing a feed go through `useFeeds` too (`publish`, `withdraw`), in the same queue. Publishing is shown as under way until the service answers; withdrawing removes `published` at once and puts it back if the service refuses. Their refusals are shown on the feed's page, not as a failed change to the feeds. What the service reads of other people's published feeds (`usePublished`) is display data, not feed state, and is read once per DID while the page is open.
- A feed's page offers the first Publish only where the grant allows `memeplex:feed` (`may`), and Publish again for a published feed whatever the grant's actions say. Neither is offered until every feed it includes has been read (its own feeds from their vaults, each published one by `GET /published/:did`; a successful read there takes precedence over a cached `unavailable`), so the confirmation lists the same effective follows and blocked authors that the service publishes, computed from the same entries the page lists. A published feed's page shows its address `f/<DID>`, whether the last publish waits to be anchored, whether the effective lists differ from the published ones, Publish again and Withdraw. Where it stands is read again after each publish and withdrawal, and every `STANDING_POLL_MS` for as long as the feed is published and its page is open, because right after a publish the indexer may still report the previous version as current and nothing waiting.
- A published feed's page is at `f/<DID>` (`PublishedFeedPage`), open to a visitor: its title, author and the timeline through it. Reads there, and in a publication opened from there, use `base.through(<published DID>)` (`readingFeed` in `Reader`); going anywhere else returns to the user's own feed. Subscribe makes a feed of the user's own titled after it, with empty lists and `includes: [DID]`; Copy makes one with its lists and no includes. Either becomes current and its page is shown. Its author sees a link to the feed it was published from instead. Its own details (title, author, lists, and what Copy copies) are read again with each read of the first page of its timeline, and its list provides its own read count through `Reads`, so cards and embeds in it are read again on Refresh. Its timeline is treated as the main list is: without what the user withdrew, and with the user's own pending edits (`useOwnEdits`, shared with the main list).
- What the pages read of the published feeds that the current feed includes (`usePublished`) is display data. It is read again whenever the timeline is read from its start, and it only adds a note on an author's page that such a feed blocks them: only the user's own feeds' hides empty a list, since the service applies a published feed's lists as they are now.
- An author's published feeds are their Feeds tab, `a/<DID>/feeds`, read from the indexer's `GET /feeds?author=` (`Api.feedsBy`), each linking to `f/<DID>`.
- Seen state for notifications and the timeline is held in the page (`useSeen`) and the unread and "N new" counts come from it at once. Additions are sent to `POST /settings/seen` in one request `SEEN_WRITE_MS` (5 seconds) after the last change, and right away when the page is hidden, closed or unmounted (with `keepalive`). The page reads `/settings/seen` again when the tab becomes visible and on the two-minute activity poll, so another browser's reads are counted.

### Moderation: block lists

- A block list is an Archon group whose members are author DIDs and object DIDs. A site applies lists by their group DIDs in `ARCHON_MEMEPLEX_BLOCKLISTS`, which both the indexer and the Memepool service read. There is no new object kind or schema for it.
- Reading a group into a set of DIDs lives in `@didcid/memeplex` (`Blocklists`, `groupMembers`). It fetches nothing itself: each service passes a function that resolves the group through its Gatekeeper. Neither service uses a Keymaster for this.
- An object is blocked when its DID or its author's DID is on a list. `MemeplexIndex` applies this when a view is built, never when it indexes, so the index keeps every version, a list change needs no rebuild, and `snapshot()` still includes blocked publications. A blocked reply is left out of a thread along with every reply under it, and a blocked object has no thread; there is no placeholder.
- The indexer reads each list at a rebuild and again when the group's DID is in the changes it polls, and retries a list it could not read at every poll. The Memepool service reads the lists at start and every minute. A list that cannot be read blocks nothing and is logged once per new error.
- Memepool answers 403 to every non-GET request from a listed author, and 404 from `/identities/:did`, `/avatars/:did` (also when the named avatar image is listed) and `/images/:did` for a listed DID. An image is listed by its own DID, since it is an asset of the service that stored it.

### The pages

- Memepool's pages (`apps/memepool`) hold no key and use none of the repository's packages. They call the Memepool service and the indexer on their own origin, because the session is a cookie.

### Pages: text and Markdown rendering

- The pages render text through `apps/memepool/src/Markdown.tsx` and nowhere else. The text is GitHub Flavored Markdown written by untrusted authors. It is rendered to elements, never to HTML, links are followed only to `https:`, and no image is loaded (an `https:` image is shown as a link, because loading it tells its host who is reading).
- Any place that shows a post's text some other way bypasses those rules; `markdown.test.tsx` tests each of them.
- An embed is an image whose address is a DID and a `versionId` and nothing else (`embedOf`). `liftEmbeds` ends the paragraph before an embed and resumes it after, because a card is not part of a paragraph. The content of a card is rendered with `embeds={false}` so that cards are never nested.
- A tree walk in a remark plugin must not give a node a `children` property it did not have, or later processing reads that property as a list of children.
- The pages' stylesheet must not style an element by its tag alone when a library draws with that tag: a rule for every `svg`, meant for the QR code, painted KaTeX's roots white.

### Pages: math

- Math uses `remark-math` and `rehype-katex`. The parser treats any two dollar signs in a line as math, which the protocol does not. `settleDollars` applies the rule shared with Pandoc to the text before it is parsed: a dollar is math only together with the very next dollar, where both satisfy the rule, and every other dollar is escaped with a backslash.
- Do not go back to deciding this after the parse, by turning failed pairs back into text or re-parsing the rest: each attempt lost the Markdown around them (emphasis, reference links, block quotes).
- Code is found by a parse without math, because otherwise a dollar before a code span opens math that closes inside it. An unpaired dollar in a bare address is left alone, because a backslash would become part of the address.
- KaTeX's `trust` stays off.
- The pages' `katex` dependency must resolve to the same copy that `rehype-katex` renders with. Its markup is laid out by `katex/dist/katex.min.css`, and a newer KaTeX's stylesheet uses other class names, so a second copy shows scripts at full size and roots empty while every DOM test passes.
- Bump the two together. Where `rehype-katex`'s own version range does not reach the version wanted, the pages' `overrides` (`"katex": "$katex"`) keeps a single copy, and `math.test.tsx` fails when there are two.

### Pages: images and files

- An image that a user embeds is stored by the service (`POST /images`) as an asset owned by the service on `hyperswarm`. It is not a Memeplex object, so the rule that Memepool's objects are on the mainnets does not apply to it.
- The image is sent as `application/octet-stream`, which is the only binary body type that Drawbridge's parsers read and its proxies pass on; a body of any other binary type arrives empty.
- A paper's PDF and source are stored by the service before the paper is published (`POST /files?kind=`), like an image: sent as `application/octet-stream`, at most 10 MB (the limit that Drawbridge and the node pass), named by their content, and counted together with the user's images in the hourly limit.
- The service publishes a paper that refers to a file only if it stored that file for that user within the hour, or if the paper already referred to it.
- The pages offer the files as downloads from the node's stream route, requested as bytes under a file name so that the browser saves them, and display neither.

### Pages: papers, reviews and claimed dates

- A paper is written in the pages like an article, with an abstract and the DIDs of its coauthors, and is published with the publisher as its first author.
- Listing a coauthor is the publisher's claim. The pages show each coauthor's status as the indexer reports it (`/coauthors/:did`). A user that a paper lists confirms the revision shown by putting a `coauthor` tag on it, which they can remove like any tag.
- Coauthor status is fetched only where a paper is open, not for each paper in a list.
- A reply that gives a `verdict` is a review. When the reply is to a paper, the pages ask for a verdict in the reviewer's own words, and they show a reply that has one as a review, in its thread like any other reply.
- A post or a paper may state when and where the work first appeared (`firstPublished`, a day; `original`, an `https` address). Both are the author's claim: show them separately from the time a version was anchored, never in place of it, and do not sort by either, because an order by a claimed date would be chosen by whoever makes the claim.

### Pages: versions

- When a post that was edited is open, its earlier versions can be viewed: each published version as the indexer serves it (`/publications/:did?versionId=`), with the replies, boosts and tags that refer to that version and no others (`responsesAt`).
- A response belongs to the version it was made on, so the indexer's view of a post's tags reports which version each tag was applied to (`applied[].version`).
- No new responses can be created from the view of an earlier version.
- By default a post shows all responses to it, whichever version each was made on, so that an edit hides no reply, boost or tag; a reply to another version says so.
- The user can narrow the responses to the version shown with one checkbox, which is already set when an earlier version is opened.
- While an earlier version is shown, the latest version is hidden, not unmounted, or whatever the user was writing on it is lost.

### Pages: a user's own pending actions

- Users can withdraw their own reactions in the pages: a boost, a like, a thumb and a tag are each an object, withdrawn through the service where it was created under the user's grant to that service.
- A thumb up or down is a tag, like the heart. The pages neither create nor show ratings, although the protocol and the indexer keep them.
- Each tag or reaction on a post is shown as a badge with its count (`.respond .tag`). For a user who can respond, the badge is the control: pressing it adds the tag, and pressing the user's own (highlighted, `aria-pressed`) removes it. A reaction is offered as a separate button only while it has no badge. A badge's accessible name is the action followed by the count, for example `Unlike, 2`; tests match it with `named`. A badge's tooltip names who applied the tag, each as a name with the shortened DID, for at most ten authors (`Badge`); the names are fetched when the badge is first pointed at or focused.
- A tag's object is identified from the indexer's view of a post's tags (`applied`), because the view of who applied a tag does not identify the object.
- A reaction that is still pending is withdrawn by the DID the service gave it, which the pages keep. Nothing is requested twice: a control ignores presses while its request is in progress.
- A user's action is shown as done from the moment they take it, to that user only. The only sign that it is pending is a tooltip; once it is anchored, the tooltip shows when it was anchored, where the indexer's view gives the object's publication.
- Authors see their own post as their pending edit left it, with that tooltip on its time, wherever the post is shown. The pages read the post's last version from the node (`/api/v1/did/:did`, which resolves to the last version whether or not it is anchored) and treat it as pending where the indexer has not read that version or reports it as `pending` (`awaited`).
- The indexer lists a version before it is anchored, so a version's presence in that list does not mean it is published.
- Whether an edit is pending is asked of the node, not kept by the page. A page that kept it forgot it on reload, showed the user the old text to edit, and an edit of that text would have undone the pending edit.
- What a user published that the indexer does not show yet is kept by the pages in `localStorage` under the user's DID. So are the user's pending responses and the ones they withdrew, which the indexer may still show for a while when the creation was anchored one batch before the withdrawal.
- A pending boost is stored once, with the responses, and shown from there under its post and at the top of the user's timeline and own posts. A withdrawn boost is removed from every list from then on.
- The same applies to a post, article, paper or reply that the user withdraws: it is stored by its DID and shown as withdrawn in the thread it replies to until the indexer shows it as withdrawn. Where the withdrawal is anchored but not attributed, the object is shown again and the user is told.
- The indexer cannot report that an object will never be published, so the pages ask the service (`/objects/:did/state`, which answers only for an object the service created and whose creation names the user as author). A response that will never be published is removed and the user is told.

### Pages: the signed-in user's grant

- The pages show a signed-in user the grant they publish under (`Granted`): what it allows, its registry and when it expires, as the service reads them from the node on each `GET /me`.
- The grant is displayed there, not changed. The service stores nothing about it: a grant is created, changed and revoked in the wallet.
- For a grant in force, the service reports what an earlier scope of it allowed that it no longer allows (`narrowed`). For a user with no grant in force, it reports which of their grants ended last, whether by expiring or by a version that is not a scope update, and when (`ended`). Both are read from the node on each `GET /me`, and neither is stored.
- A grant deleted in the wallet can no longer be found by its creator, because the node's search holds only a DID's current data, so nothing is reported about it.

### Pages: addresses, menus and link previews

- Everything the pages show has an address: a path under the pages' own path (`apps/memepool/src/route.ts`). `p/<DID>` is a publication of any kind and `a/<DID>` is an author, whose posts are at that address and whose articles, papers and replies are at `/articles`, `/papers` and `/replies` under it.
- `p/<DID>/boosts` lists the boosts of a publication, newest first, under a card of the publication. Under an open post, the boost count links to it when it is above 0. The list counts what the count counts, including the user's pending boost. When the count was of one version ("Only responses to this version"), the list opened from it is of that version too and says so; the address does not carry the version, so opening the address shows every boost. While the list is shown the thread is hidden, not unmounted, so a reply being written is kept. A quote in the list opens like any listed post, and a blocked author's quote is not listed.
- An article is a post with a title, so the indexer's timeline distinguishes an author's articles from their other posts with `titled`, not with a separate kind. A list filtered in the pages would come up short on each page.
- A user's own timeline includes everything except replies.
- A listed post is opened by clicking on it (`onItself`: not a click on a link or control inside it, and not the end of a text selection), and a card in it opens what the card shows. The post's time stays a link, which is how the keyboard and a new tab open it.
- A reply listed outside its thread (an author's Replies tab, a reply or review notification) opens in the thread of the publication its conversation starts from, at `p/<root DID>/r/<reply DID>`, with the reply outlined and scrolled into view (`marked`). The pages find the root when the user clicks, by following each reply's `target` for at most 20 steps. If an ancestor cannot be read, the thread starts at the nearest ancestor that could, with a note; if not even the reply's own target can be read, the reply opens alone.
- The time link of a listed reply points at `p/<reply DID>`, because the root is not known before the click; a plain click on it opens the thread like a click on the reply. A reply clicked inside a thread opens alone at `p/<reply DID>`, where it is reacted to, edited and withdrawn. The service describes the reply in the head of the thread address.
- Other actions on a post (withdrawing it, copying its link, its embed and its DID) are under one button in the header of the open post (`Menu`), and none of them appear where the post is listed.
- The menu's View source shows the post's text exactly as its author wrote it, in a `pre` and through no renderer, so that nothing in it is rendered, loaded or followed. It shows the version currently displayed.
- Addresses are paths, not fragments, because anything that previews a link (a chat, a feed) requests the address and reads the page's head, and the part of an address after a `#` is never sent.
- The service responds to such a path with the page (`services/memepool/src/pages.ts`), with the publication's details from the node's indexer written into its head, and with the page's files referenced relative to where it is served, since the build references them relative to the pages' directory. That is publishing, so it is the service's job.
- A page's own address and its image must be absolute URLs, so they are included only when `ARCHON_MEMEPOOL_PUBLIC_URL` is set.
- The pages work out where they are served from by the address of their own script (`setRoot` in `main.tsx`).

### Pages: visitors and the landing page

- A visitor who has not signed in can read what an address points to. The pages mount the same reader for a visitor (`VISITOR` in `apps/memepool/src/App.tsx`), who is treated as a user with no identity and no grant, so a visitor sees the same as a user and is offered nothing that publishes.
- With no address there is nothing to read, so the visitor is asked to sign in, after being told what Memepool is and what publishing here requires (`Introduction`). This is shown only to a visitor at that address, not to one who signs in from something they were reading, and not to anyone signed in.
- The service writes a description of the site into the head of that address, as it does a publication's details.
- A site sets the web wallet it sends its users to in `ARCHON_MEMEPOOL_WALLET_URL`, which the service writes into the head of every page it serves (`memepool:wallet`). The pages use it only if it is an `http` or `https` address. Challenges and grant requests are then offered as a link to it next to their `archon://` link, because the web wallet accepts them at its own address as `?challenge=` and `?grant=`.
- Where to get a wallet is a page of its own, at `wallet` alongside `p/<DID>` and `a/<DID>`, which the service serves like those. It lists the web wallet only if the site sets one, and the browser extension and the Android app from the project's latest release (`RELEASES`, the project's address and not a site's), how to install each, and what to do once one is installed.
- The landing page links to it within the pages. The line under a wallet link that says nothing opened links to it in a new tab, as every wallet link does, because the page that asked keeps waiting for the wallet's response.
- A site sets the authors its landing page features in `ARCHON_MEMEPOOL_FEATURED`, no more than the indexer's timeline accepts, and the service writes them into the head of every page it serves (`memepool:featured`), as it does the wallet address. The pages show a visitor at the landing address those authors' timeline, fetched and listed like any timeline, between the description of Memepool and what publishing requires.
- The featured timeline is the operator's choice of front page, not a view of everything published, which the indexer does not have.
- If the fetch fails or returns nothing, the section is left out, with no error.

### Pages: notifications

- Notification seen state is kept by the Memepool service in the user's settings (see Feeds), as `{ seen: [did, time][], cutoff?: string }`, capped at the 500 newest entries with `cutoff` covering those dropped. The page and the service apply the same cap.
- The timeline's "N new" count uses a second seen list of the same shape, kept the same way. Nothing is marked new on a user's first visit, when that list is empty.
- The header's unread count is derived from the first page of the indexer's `/activity` for the user, grouped the same way as the notifications page groups it.

### Pages: blocking

- Block adds an author to the current feed's `hides`, and Unblock removes them. Both are ordinary feed changes through `useFeeds.change`. The indexer leaves a hidden author's publications out of every read through the feed, so the pages do no filtering or collapsing of their own for blocked authors.
- Block is on an author's page, and Block or Unblock in the menu of an open post. Neither is offered for the user's own DID or to a visitor. One `Blocks` context in `apps/memepool/src/App.tsx` carries the signed-in DID, the authors the current feed hides, and the function that blocks.
- A blocked author's page shows none of their publications. It lists each feed that blocks them, the current feed and each feed it includes, transitively, with an Unblock button for each.
- A post embedded in a text whose author the feed blocks is neither an object the reader can see nor an image, so the embed shows one line, "<words>: this cannot be shown."
- See `docs/plans/memepool-feeds.md`, decision 4.

### Moderation: labels

- A label is an ordinary word tag applied by a DID the user trusts (a labeller). There is no new object kind and no Report button.
- The indexer's `/timeline`, `/activity`, `/threads/:did` and `/publications/:did` take `labellers=<DID>,<DID>` (at most 1000, validated like timeline authors; a bad value is 400). With it, each publication returned has `labels: [{ tag, author }]`, an empty list when there are none: the word tags those DIDs applied to the version shown, published and not withdrawn. Without it, responses are unchanged. `MemeplexIndex.labels` and `labelled` compute this when the view is built; a blocked labeller's tags are left out like any blocked object.
- A word tag is any tag that is not a reaction: `isWordTag` in `@didcid/memeplex` treats a single RGI emoji, or a tag with an `image` (a custom emoji), as a reaction.
- With `hideLabels=<label>,<label>` as well (at most 100), each label whose tag is one of them is marked `hides: true`; the others have no `hides` field. The indexer only marks. It does not know who is reading, so the pages apply the two exceptions: a user's own publication is not collapsed, and a label the user applied collapses nothing.
- Those reads, and `/boosts/:did`, `/ratings/:did` and `/tags/:did`, take `hides=<DID>,<DID>` (at most 1000): authors left out of the read, as a block list leaves them out (a hidden author's reply goes with every reply under it; `/publications/:did` answers 404). `hides` is passed to each `MemeplexIndex` view and never stored on the index, and the site's block lists apply first. `/coauthors/:did` takes no lists.
- The same reads are also POST routes that take the lists as arrays in a JSON body, with no limit on their length beyond the 10 MB body limit. A POST must answer exactly as the GET with the same lists; `tests/memeplex/indexer.test.ts` compares the two. They are for the Memepool service on the internal network: Drawbridge's `memeplex-proxy.ts` stays GET and HEAD only.
- `IndexerClient` takes `labellers`, `hides` and `hideLabels` as options on `publication`, `timeline`, `activity` and `thread`, and sends them in a POST body when constructed with `{ post: true }`.
- The site's default labellers are `ARCHON_MEMEPOOL_LABELLERS`, written into every page head as `memepool:labellers`, like `memepool:featured`. A visitor gets the site's list. A signed-in user's labellers and hiding labels are their current feed's `labellers` and `hideLabels`; a new feed starts with the site's labellers and `spam` and `nsfw`.
- In the pages, `Api.labelledBy(labellers, hideLabels)` returns an `Api` whose indexer reads carry `labellers` and `hideLabels`. Only a visitor's reads use it, with the site's labellers and `DEFAULT_HIDE_LABELS` (`spam`, `nsfw`). The pages do not compare tags themselves.
- `Collapsed` handles labels: a label the indexer marked `hides` collapses a publication to one line naming the label and its labellers, with Show, in lists, threads, boost and quote cards, notification excerpts and an opened post. A label from the user, or on the user's own publication, does not collapse it. `Labels` shows every label next to a publication.
- "Use their labels" / "Stop using their labels" is on another author's page and changes the current feed. The feed's page lists its labellers with Remove; the user's own author page does not. Neither is offered to a visitor.
- See `docs/plans/memepool-moderation.md`, step 3.

### The schema files

- The schemas in `share/schema/memeplex/v1` are mirrored in `archetech/schemas`; make every change in both.
- The schema files are the schema text of the reference (`docs/plans/memeplex-reference-1436.md`), written out with the definitions each one uses, and `tests/memeplex/schemas.test.ts` checks them against it. To change a schema, change the reference and write the files from it, then run `npm run generate -w @didcid/memeplex` and refresh the signed vectors with `MEMEPLEX_WRITE_VECTORS=1`.

### Testing and browser checks

- A service's startup belongs in a function that a test can call with its own logger (`startMemepool`). A test Gatekeeper built with `createGatekeeperApp` reports ready only when given `ready: true`, and a client waits for that.
- A proxy test needs the body parser that the server mounts before its routes, or a POST arrives empty.
- A fault that shows only in how something looks needs a browser: `~/.cache/ms-playwright` has a headless Chromium, which can take a screenshot of a built page (`chrome-headless-shell --screenshot`).
- Whether a built page loads at a deeper address can be seen only by loading it: serve a build through `pageRoutes` under a mount and open it in the headless browser.
- What is shown comes from the user's state, and the address follows that state. A test that leaves an address set breaks the next test, so the tests' setup resets it.
- A version in a test fixture must be a string that is a valid `versionId`, which a made-up `op-<did>` is not.
