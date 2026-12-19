/-
What a generated attribution fixture checks: the outcomes the TypeScript
`attribute` gave each version of an object, and the grant `readGrant` read and
the authority `authorityAt` found, which the model must reproduce.
-/
import Soundness

set_option warningAsError true

namespace Memeplex

/-- One call of `attribute`: an object's versions, the grant histories handed
over, and the outcome the TypeScript gave each version. -/
structure AttributionRun where
  object : List ObjVer
  grants : List (List GrantVer)
  expected : List VersionOutcome

def AttributionRun.check (r : AttributionRun) : Bool :=
  attributeVersions r.object r.grants == r.expected

/-- The run meets the assumptions of `attribution_sound`: the object and every
grant history were signed as the Gatekeeper requires, nothing follows a deletion,
and every valid object names its author. -/
def AttributionRun.assumptions (r : AttributionRun) : Bool :=
  historySigned ObjVer.signer ObjVer.controller r.object && shaped r.object && authorsNamed r.object &&
  r.grants.all (historySigned GrantVer.signer GrantVer.controller)

/-- What `attribution_sound` concludes about version `i` of a run, attributed at `p`. -/
def AttributionRun.Traced (r : AttributionRun) (i : Nat) (p : Stamp) : Prop :=
  ∃ c m author registry v e n,
    r.object[0]? = some c ∧ c.memeplex = some m ∧ m.author = some author ∧ c.registry = some registry ∧
    r.object[i]? = some v ∧ effective r.object i = some e ∧ e.memeplex = some n ∧
    n.author = some author ∧ n.identity = m.identity ∧
    positionOn v.anchor registry = some p ∧
    Authorized r.grants author e.controller n.grant registry p (if i = 0 then m.action else none) ∧
    (∀ j < i, ∃ q, (attributeVersions r.object r.grants)[j]? = some (.attributed q)) ∧
    (v.signer = e.controller ∨
      ∃ j w, i = j + 1 ∧ r.object[j]? = some w ∧ w.deactivated = false ∧ v.deactivated = false ∧
        v.signer = w.controller ∧ w.memeplex.map (·.rest) = some n.rest)

/-- `attribution_sound` for a run that meets its assumptions, stated for the
outcomes the TypeScript gave. -/
theorem AttributionRun.sound {r : AttributionRun} (hc : r.check = true) (ha : r.assumptions = true)
    {i : Nat} {p : Stamp} (h : r.expected[i]? = some (.attributed p)) : r.Traced i p := by
  simp only [AttributionRun.check, beq_iff_eq] at hc
  simp only [AttributionRun.assumptions, Bool.and_eq_true, List.all_eq_true] at ha
  obtain ⟨⟨⟨hs, hd⟩, hn⟩, hg⟩ := ha
  exact attribution_sound hs hg hd hn (hc ▸ h)

/-- One grant vector: its versions, the grant the TypeScript read, and the
authority it found at each probe, with the action of the probe's kind. -/
structure GrantCheck where
  history : List GrantVer
  expected : Grant
  probes : List (Stamp × Option Nat × Authority)

def GrantCheck.check (g : GrantCheck) : Bool :=
  readGrant g.history == g.expected &&
  match readGrant g.history with
  | .valid _ _ _ scopes ends => g.probes.all (fun (p, a, x) => authorityAt scopes ends p a == x)
  | _ => g.probes.isEmpty

end Memeplex
