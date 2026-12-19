# Protocol convergence: comparison with the did:cid specification

This file compares the premises and rules of the convergence theorem
([`protocol-convergence-theorem.md`](protocol-convergence-theorem.md), the
[completion contract](protocol-convergence-completion.md) and the
[Gatekeeper README](../services/gatekeeper/README.md) they cite) with the did:cid
method specification in `archetech/didcid-specs` (#2222).

Compared versions:

- Specification: `archetech/didcid-specs` at commit `00f87a9f594284f8dd6c9f1741744e172a470e87`
  (2026-12-03). Spec references below are `file`, heading and line in `markdown/`.
- Theorem documents: as merged in `341a35f2`. The audit compares that version; the
  only later edits, made alongside this file, add the link to it and correct the
  README section cited for the clock rule (P9). The specification's
  "Formally Proved Properties" links the theorem document at `bdc57d7f`, which
  contains this version.
- Implementations: `packages/gatekeeper` and `rust/services/gatekeeper` on `main`
  at `71a8ae97`. Implementation claims below were checked by reading the code.

Each row is marked:

- **Agrees**: the specification states the same rule.
- **Spec silent**: the theorem or the implementations depend on something the
  specification does not state. These are not conflicts, but a later
  specification change in that area must be checked against the theorem.
- **Differs**: the specification and the theorem or implementations say
  different things. These are listed under [Open items](#open-items); deciding
  which side is wrong is a maintainer decision, because a change to what is
  valid is a change to the method.

When either side changes, update the matching row. A specification change that
touches a row marked Agrees can invalidate the theorem's premise; a theorem or
implementation change that touches it needs a matching specification change
(the spec's "Change Status" section).

## Theorem premises (C2 premise audit)

Theorem lines refer to `docs/plans/protocol-convergence-theorem.md`.

| # | Theorem premise | Spec section | Status |
| --- | --- | --- | --- |
| P1 | Finite well-founded predecessor graphs; missing evidence and late genesis allowed (L164) | `protocol-rules.md` "Operation Authorization" L37 (missing predecessors deferred); `security-considerations.md` "Operation Chain Integrity" L36-42; "Formally Proved Properties" L92 (finite retained evidence) | Agrees on missing evidence. **Spec silent** on acyclicity: the theorem takes a well-founded predecessor graph as a premise, and the spec's list of proof assumptions (L92) names finite evidence but not this premise. It is a model assumption; no rule in the spec establishes it. |
| P2 | Canonical identities, content-backed aliases, CID order, whole-value component decoding (L165) | `protocol-rules.md` "Identity and admission" L11-13; "Deterministic selection and replay" rule 3, L71 (ASCII order of lowercase base32); "State transitions" L23 | Agrees. |
| P3 | Cryptographic primitives: shared per-operation validity; key from predecessor history, method by named lookup, owner by historical selection; both proof formats; complete proof in identity (L166) | `proof-verification.md` "DID operation proofs" L46-57; `protocol-rules.md` "Identity and admission" L11 (signature equality is not identity); "Operation Authorization" L39-49 | Agrees. Signing payloads, accepted proof purposes and low-S are abstracted by the model as agreed primitives. |
| P4 | Genesis and immutable kind: agent creation self-signed, active, no predecessor; asset creation has no proposal or deletion; kind fixed by genesis (L167) | `protocol-rules.md` "State transitions" L21-22, L25; `creation.md` L11-31, L76-93 | Agrees. |
| P5 | Document projection: one method list from the full document; asset owner and payload from one document; registration lookup from the folded registration (L168, L112-114) | `protocol-rules.md` "State transitions" L29 (unique normalized method IDs, lookup in `verificationMethod` only), L31 (no `capabilityInvocation` membership); `proof-verification.md` "Verification Method Format" L59-72 | Agrees, except **Differs** on one case of method lookup for assets: see D1. |
| P6 | Authoritative chain facts: registry, nonempty ordinal and block time are fixed chain facts; complete registration metadata agrees with the ordinal; one ordering class per registry/ordinal/CID (L169) | `protocol-rules.md` "Chain receipts and anchored batches" L53-55; "Formally Proved Properties" L92 (authoritative chain snapshot) | Agrees. The spec does not say what happens when two copies at one registry/ordinal/CID disagree on time or `txid`; the theorem treats them as different snapshots, and the spec's snapshot assumption (L92) covers this. |
| P7 | Ordinal admission: `[height, index, ...registryPosition, opidx]`, complete metadata at import and replay; unpositioned local/Hyperswarm/pin allowed; chain relays become gossip hints; wrong-chain receipts stay as provisional evidence (L170) | `protocol-rules.md` "Chain receipts and anchored batches" L53-61; rule 3, L71 | Agrees. The spec names peer-relayed chain claims (L61); the implementations also relay pin receipts as Hyperswarm hints with `registration` removed (`relayHints`, `packages/gatekeeper/src/event-policy.ts:45`; `relay_hints`, `rust/services/gatekeeper/src/event_policy.rs:70`). **Spec silent** on pin relays. |
| P8 | Receipt ordering: registry-local ordinal then canonical CID; ties admitted; repeated same-position copies share a rank; only predecessor-registry anchors get chain priority (L171) | `protocol-rules.md` "Deterministic selection and replay" L67-73; `resolution.md` "Ordinal Key Ordering" L126 | Agrees. Both ports implement it in `compareSuccessors` (`packages/gatekeeper/src/gatekeeper.ts:233`) and `compare_successors` (`rust/services/gatekeeper/src/events.rs:20`). |
| P9 | Unanchored clock: Hyperswarm and pin use `proof.created`; local creation uses `created`, local updates and deletions use `proof.created`; at import and recovery (L172, L17-28) | `protocol-rules.md` "Operation Authorization" L47; `resolution.md` "Resolution Algorithm" step 4, L52 | Agrees. The theorem cites the rule as README §6.2 (L172). |
| P10 | Registry configuration: name projection and classification, no closed allowlist; local/Hyperswarm/pin have no chain priority; local-controller restriction on asset creation (L173) | `protocol-rules.md` "Identity and admission" L15 (name shape, not a closed list); "State transitions" L22 (local-only controller); rule 3, L71 | Agrees. **Spec silent** on the classification as one rule: the implementations treat `local`, `hyperswarm` and `pin` as unanchored and every other well-formed name as a chain registry (`isUnanchoredRegistry`, `event-policy.ts:14`; `is_unanchored_registry`, `event_policy.rs:17`). The spec uses that split (L45, L55, L71) without stating it. |
| P11 | Same retained evidence: same decoded operation/registry/anchor-class/header sets per DID; candidates retained apart from accepted history and reconsidered (L174) | `protocol-rules.md` "Deterministic selection and replay" L73 (first observation per registry for local/Hyperswarm; pin keeps ordinal representations), L75 (candidates retained and reconsidered), L77 (same retained evidence) | Agrees. |
| P12 | Complete reconciliation: agents before assets; termination; dynamic imports must eventually run a complete reconciliation (L175, L120-123) | `resolution.md` "Resolution Algorithm" step 3, L51; `protocol-rules.md` "Formally Proved Properties" L94 | Agrees. |

## Theorem rules and corrections

| # | Theorem rule | Spec section | Status |
| --- | --- | --- | --- |
| R1 | Local receipt-clock correction (L9-39) | `protocol-rules.md` "Operation Authorization" L47 | Agrees. **Spec silent** on the detail that a local receipt of a chain-registered creation has no cutoff clock (L33-36); this has no effect because a time bound never excludes a creation (`resolution.md` L39). See D2 for the related `confirmed` flag. |
| R2 | Unanchored registration metadata confers no chain authority (L41-58) | `protocol-rules.md` "Operation Authorization" L45 | Agrees. |
| R3 | Incomplete chain receipts rejected at admission and replay, #1249 (L60-93) | `protocol-rules.md` "Chain receipts and anchored batches" L53, L55 ("no metadata-free chain-receipt category") | Agrees. The 2026-09-21 decisions and #1249 predate the spec's 2026-10-05 baseline (L117) and are in its text. |
| R4 | Whole-component replacement; omitted components carry forward (L107, L165) | `protocol-rules.md` "State transitions" L23-25; `update.md` L100 | Agrees. |
| R5 | Deletion clears document and data, keeps registration, has an explicit deleted state, is terminal on its branch; a preferred sibling can still replace the branch (L115-116) | `protocol-rules.md` "State transitions" L27; `revocation.md` L5; `security-considerations.md` "Revocation Finality" L107 | Agrees. |
| R6 | Missing genesis gives no resolved state (L116) | `resolution.md` "Resolution Errors" L33 (`notFound`) | Agrees. |
| R7 | Confirmed receipt prefix follows each version's predecessor registry; the old registry confirms a migration (L110) | `protocol-rules.md` "State transitions" L26; "Operation Authorization" L44; `lifecycle.md` L7 | Agrees. |
| R8 | Historical controller selection (B1): same-registry ordinal strictly before, other registries by block time, proof-time fallback; confirmed-prefix anchoring; selected version must be on a chain (L140-144; completion L147-152) | `protocol-rules.md` "Operation Authorization" L39-49 | Agrees. Both ports: `controllerForEvent` (`gatekeeper.ts:845`, cutoffs at `:1638` and `:1642`), `controller_for_event` (`rust/services/gatekeeper/src/authorization.rs:47`, cutoffs in `past_cutoff`, `store.rs:226`). **Spec silent** on two details: (a) "a controller whose confirmed prefix is chain-anchored" means at least one matching chain receipt anywhere in the whole confirmed prefix, not only before the operation's position (`hasAnchoredPrefix`, `history-view.ts:32`; `has_anchored_prefix`, `history_view.rs:51`; `controllerAnchored` in `ControllerSelection.lean`); (b) "bounded by the operation's block time" includes a controller event at exactly that time (`>` breaks, so `<=` is included, in both ports and in `beforeControllerCutoff`). |
| R9 | Asset authorization from the predecessor owner; a transfer needs an active self-controlled agent as new owner; no countersignature (B2; completion L153-158) | `protocol-rules.md` "State transitions" L22; "Operation Authorization" L39 | Agrees. |
| R10 | Agents are self-controlled; only agents own assets; assets cannot control agents or assets (L127-131, L175) | `protocol-rules.md` "State transitions" L21-22; `creation.md` L7 | Agrees. |
| R11 | Previously published histories are not inputs to authorization (L102) | `protocol-rules.md` L75 (exports do not preserve every candidate), L85 (termination from stale published histories) | Agrees. |
| R12 | Fixed chain view during reconciliation; reorganization is a new snapshot (L121-123; completion L57-59) | `protocol-rules.md` "Chain receipts and anchored batches" L63 | Agrees. |
| R13 | Paused #1156 relationship-permission rule stays paused (L194; completion L49) | `protocol-rules.md` L31 | Agrees. |
| R14 | GC information preservation is outside the theorem (L217) | `protocol-rules.md` L33 (expiry drives local GC; convergence needs the same retained evidence) | Agrees. |

## Spec rules the model takes as operation validity

The model represents syntactic, identity and registration validity as a fixed
per-operation table (`shape` in `AssetAuthorization.lean`; `validBy` in
`AgentAuthorization.lean`) decided by the signed bridge. Some of these rules
depend on the predecessor's resulting document or registration, which signed
ancestry fixes, so they are still fixed inputs. A specification change to any of
them changes what the bridge decodes as valid, not the theorem statement:

- operation size limit (`protocol-rules.md` L17);
- registration version and registry name shape (L15);
- update component presence and null rule (L24);
- registration replacement keeps version, type and prefix (L25);
- a replacement cannot add `validUntil` (L33);
- unique normalized verification-method IDs (L29);
- proof formats, signing payloads, proof purposes and low-S (`proof-verification.md` L46-57);
- `verificationMethod` reference forms (`proof-verification.md` L59-72; see D1);
- direct submission requires the current head as `previd` (`protocol-rules.md` L37); the theorem covers retained evidence, not direct submission.

## Open items

These are differences between the specification and the theorem or
implementations. For both, the maintainer decided to change the specification;
that change is archetech/didcid-specs#25. Until it is merged, the specification
still reads as quoted below.

### D1: an asset update that names the asset's own DID as the method

- Spec: `proof-verification.md` "Verification Method Format" L72: for update and
  delete, "A reference that names the asset's own DID is refused, since an asset
  has no keys."
- Implementations: both ports look up the proof's `verificationMethod` in the
  authorizing document (the owner's, for an asset) by exact match after expanding
  a leading `#` against that document's DID. They do not check which DID a full
  reference names. `operationKey` and `absoluteKeyId` in
  `packages/gatekeeper/src/gatekeeper.ts:901-905` and `:207-213`; `operation_key`
  and `absolute_key_id` in `rust/services/gatekeeper/src/proofs.rs:397-412` and
  `:379-385`. Agent document updates only check that normalized method IDs are
  unique (`gatekeeper.ts:780-786`; `authorization.rs:294-301`); nothing requires
  an absolute method ID to start with the document's DID (the spec's L29 does not
  require it either). So if the owner's document lists a method whose `id` is
  `did:cid:<asset>#k`, an asset update signed with `did:cid:<asset>#k` is accepted.
- Theorem: the model uses named-method lookup over normalized method IDs (P3, P5)
  and has no successor prefix check, which matches the implementations. AGENTS.md
  records the decision not to add a successor prefix restriction.
- Evidence: code reading only. It has not been exercised with signed operations.
- Decision (2026-12-18): change the specification (archetech/didcid-specs#25). It should say that an update's
  method is looked up in the owner's document by its normalized ID, and that a
  reference is refused when that document has no method with that ID. The
  implementations and the model are unchanged.

### D2: the meaning of `confirmed` for a genesis without a matching receipt

- Spec: `protocol-rules.md` "Deterministic selection and replay" L77:
  "`confirmed` records expected-registry anchoring." The spec does not mention
  genesis separately. `lifecycle.md` L7 says creation does not need to wait for a
  chain anchor.
- Implementations: genesis is always reported as confirmed, whatever registry its
  receipt is on (`historyEntries`, `packages/gatekeeper/src/history-view.ts:22`;
  `history_entries`, `rust/services/gatekeeper/src/history_view.rs:40`; README §6
  "create is always confirmed by definition" and §8 "Genesis is publicly confirmed
  even when its receipt registry is different"). So a `BTC:mainnet` DID whose only
  receipt is the local creation reports `confirmed: true` at `/registration`.
- Theorem: keeps these apart. The model's projection flag records registry
  matching, so a local receipt of a chain-registered creation is `.unconfirmed`,
  while genesis is admitted independently (L30-39). Chain anchoring of a
  controller still requires a matching chain receipt (`hasAnchoredPrefix`).
- Effect: none on the theorem's inputs or result; the difference is in what the
  public `confirmed` flag means.
- Decision (2026-12-18): change the specification (archetech/didcid-specs#25). It should say that a creation
  is always reported as confirmed and that expected-registry anchoring applies to
  the versions after it. The implementations are unchanged.

### Not differences, but worth recording in the specification

- Acyclic predecessor graphs and collision-resistant hashing as proof assumptions (P1).
- The unanchored/chain registry classification (P10).
- Pin receipts relayed as Hyperswarm hints (P7).
- The definition of a chain-anchored confirmed prefix and the inclusive block-time bound (R8).
