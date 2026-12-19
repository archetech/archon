import Fixtures
import AttributionFixtures
import Lean.Util.CollectAxioms
import Lean.Elab.Command

set_option warningAsError true

open Lean Elab Command in
run_cmd do
  let allowed := #[``propext, ``Quot.sound]
  for theoremName in #[
      ``Memeplex.precedes_irrefl, ``Memeplex.precedes_trans, ``Memeplex.precedes_asymm,
      ``Memeplex.precedes_lower_block, ``Memeplex.precedes_incomplete, ``Memeplex.precedes_equal_ordinal,
      ``Memeplex.precedes_total_complete, ``Memeplex.exists_minimal, ``Memeplex.exists_earliest,
      ``Memeplex.didLt_irrefl, ``Memeplex.didLt_trans, ``Memeplex.didLt_antisymm,
      ``Memeplex.minDid_eq_some, ``Memeplex.minDid_congr,
      ``Memeplex.successorOf_congr, ``Memeplex.successor_creations, ``Memeplex.successor_perm,
      ``Memeplex.successor_later_versions, ``Memeplex.successorOf_spec, ``Memeplex.successor_names_original,
      ``Memeplex.successor_lowest, ``Memeplex.successor_unique_original, ``Memeplex.successor_isSome,
      ``Memeplex.successor_stable, ``Memeplex.successor_final_after,
      ``Memeplex.successor_changed_by_earlier, ``Memeplex.successor_changed_by_tie,
      ``Memeplex.shaped_same_first, ``Memeplex.chainFrom_shaped, ``Memeplex.chain_shaped,
      ``Memeplex.chains_disjoint, ``Memeplex.outcome_perm, ``Memeplex.outcome_chainsOf_members,
      ``Memeplex.functional_of_check, ``Memeplex.Fixtures.precedes_matches,
      ``Memeplex.grant_in_force, ``Memeplex.authorityAt_of_in_force, ``Memeplex.readGrant_valid,
      ``Memeplex.latest_spec, ``Memeplex.authorityAt_permitted, ``Memeplex.holderOf_ok,
      ``Memeplex.holder_at_ok, ``Memeplex.creation_sound, ``Memeplex.loop_sound,
      ``Memeplex.attribution_sound, ``Memeplex.attribution_traces_to_author,
      ``Memeplex.in_force_before_every_end, ``Memeplex.deleted_grant_ends,
      ``Memeplex.granted_holder_not_author, ``Memeplex.counts_identity,
      ``Memeplex.AttributionRun.sound, ``Memeplex.AttributionFixtures.runs_sound] do
    let dependencies ← Lean.collectAxioms theoremName
    for dependency in dependencies do
      unless allowed.contains dependency do
        throwError "{theoremName} uses an unapproved axiom: {dependency}"
    logInfo m!"{theoremName}: axiom allowlist passed ({dependencies})"

open Lean Elab Command in
run_cmd do
  let allowed := #[``propext, ``Quot.sound]
  let env ← getEnv
  let mut checked : Nat := 0
  for (name, _) in env.constants.toList do
    if (`Memeplex.Fixtures).isPrefixOf name || (`Memeplex.AttributionFixtures).isPrefixOf name then
      if let some (.thmInfo _) := env.find? name then
        for dependency in ← Lean.collectAxioms name do
          unless allowed.contains dependency do
            throwError "{name} uses an unapproved axiom: {dependency}"
        checked := checked + 1
  logInfo m!"{checked} fixture theorems: axiom allowlist passed"
