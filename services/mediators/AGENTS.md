# Chain mediator batch imports

- An anchored batch DID commits to the signed create operation and its original ordered batch list, exposed as `didDocumentData.batch.ops` in the genesis document. Use `gatekeeper.getGenesis(did)` for imports; it returns a genesis DID document, not a raw operation; this checks content identity/shape without controller authorization or history mutation. Do not use latest or versioned authorized DID resolution to interpret a batch anchor. Keep missing genesis content retryable and authorize every contained operation normally. The original signed operation remains retrievable by CID as provenance, not treated as an authorization verdict by retrieval (#1269).

- Reorg recovery must withdraw Gatekeeper receipts and block metadata before committing the new scan position, and prune discovered items in the same suffix so retry loops cannot reimport orphaned anchors. Verify that the checkpoint below the rewind range still belongs to the canonical chain; the configured depth alone does not establish that. Leave the old position intact on withdrawal failure.

- Solana imports must use finalized commitment for tips, signature discovery, parsed transactions, and block retrieval regardless of the outbound transaction commitment setting.

- Solana web3.js v3 key creation is asynchronous and RPC integers are bigint. Await keys before use, preserve deterministic registry/wallet derivation, and convert chain positions to safe integers at Archon's JSON/storage boundaries; keep exact lamport amounts as strings.

- Rewind exclusion must cover complete CID fetch/import requests, not just event processing or a queue snapshot. Test imports already in flight and arrivals during withdrawal; preserve retry behavior in both cases. Numeric block height zero must use `/0`, not `/latest`, in shared clients.

- Genesis retrieval must validate cached operation shape and DID identity before accepting a cache hit. CID ingress can retain retrieval aliases, so an invalid cache hit must retry IPFS without rewriting historical aliases. Cover recovery through ordinary CID ingress with a corrected upstream response.

- Ethereum imports are bounded by the latest block minus `ARCHON_ETH_CONFIRMATIONS` (2 by default), not by finality. The default is two rather than one (which the Bitcoin and Zcash mediators use) because an Ethereum reorg almost always affects a single block, and the nodes behind a hosted RPC address do not all have the newest block at the same time; two blocks back is past both. Waiting for the `finalized` block made every Ethereum anchor take about 13 minutes to be recognised, although the chain includes it within seconds (#1880, which undid #1273). A block that deep can still be reorganised away, so the mediator's recovery is what keeps imports correct: a changed checkpoint hash rewinds the scan to a checkpoint that is still canonical and has the Gatekeeper withdraw the orphaned receipts (`rewindRegistry`). Do not remove that recovery as unneeded, and do not bound imports by finality again to simplify it.

- Changes to mediator scan/recovery return contracts must update both the focused tests and shared `tests/mediators/chain-reorg.test.ts` coverage; search all callers before validating the change.
