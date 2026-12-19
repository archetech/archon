import SyncHeads
import SyncExchange
import SyncRounds
import Lean.Util.CollectAxioms
import Lean.Elab.Command

set_option warningAsError true

open Lean Elab Command in
run_cmd do
  let allowed := #[``propext, ``Quot.sound]
  for theoremName in #[``Archon.Sync.chain_head_determines,
      ``Archon.Sync.wants_sound, ``Archon.Sync.wants_complete, ``Archon.Sync.wants_exact,
      ``Archon.Sync.root_equal_heads, ``Archon.Sync.equal_heads_root,
      ``Archon.Sync.equal_heads_nothing_sent, ``Archon.Sync.same_head_same_history,
      ``Archon.Sync.exchange_complete, ``Archon.Sync.exchange_monotone,
      ``Archon.Sync.exchange_only_accepted, ``Archon.Sync.answered_held,
      ``Archon.Sync.static_round_complete,
      ``Archon.Sync.walk_agree, ``Archon.Sync.accepted_agree, ``Archon.Sync.round_progress,
      ``Archon.Sync.rounds_fixed, ``Archon.Sync.rounds_converge, ``Archon.Sync.connections_converge,
      ``Archon.Sync.one_round_heads_differ, ``Archon.Sync.second_round_heads_agree] do
    let dependencies ← Lean.collectAxioms theoremName
    for dependency in dependencies do
      unless allowed.contains dependency do
        throwError "{theoremName} uses an unapproved axiom: {dependency}"
    logInfo m!"{theoremName}: axiom allowlist passed ({dependencies})"
