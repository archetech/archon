/-
What a generated fixture checks: on one set of objects, the result the
TypeScript `chains` and `successor` gave, which the model must reproduce.
-/
import Chains

set_option warningAsError true

namespace Memeplex

structure Evidence where
  /-- The objects an indexer holds. -/
  objects : List ObjectView
  /-- For each object's DID, what `chains(objects)` gave it. -/
  outcomes : List (Did × Option Outcome)
  /-- For each object, what `successor` gave it among the objects that name it. -/
  successors : List (ObjectView × Option Did)

def Evidence.check (e : Evidence) : Bool :=
  e.outcomes.all (fun (d, x) => decide (outcome e.objects d = x)) &&
  e.successors.all (fun (o, x) => decide (successor o (naming e.objects (o.did.getD [])) = x))

/-- A decidable form of `FunctionalObjs`. -/
def functionalB (objs : List ObjectView) : Bool :=
  objs.all fun x => objs.all fun y => !(decide (x.did = y.did) && x.did.isSome) || decide (x = y)

theorem functional_of_check {objs : List ObjectView} (h : functionalB objs = true) : FunctionalObjs objs := by
  intro x y hx hy hd hs
  have := List.all_eq_true.mp (List.all_eq_true.mp h x hx) y hy
  simp only [Bool.or_eq_true, Bool.not_eq_true', Bool.and_eq_false_iff, decide_eq_false_iff_not,
    decide_eq_true_eq] at this
  rcases this with (h1 | h1) | h1
  · exact absurd hd h1
  · rw [hs] at h1; exact absurd h1 (by decide)
  · exact h1

end Memeplex
