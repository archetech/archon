set_option warningAsError true

namespace Archon.Sync

/-- An operation as head reconciliation sees it: its canonical CID, the DID it
belongs to, and the CID of its predecessor (`previd`), which a creation lacks. -/
structure Op where
  cid : Nat
  did : Nat
  previd : Option Nat
deriving DecidableEq, Repr

/-- An accepted history, newest operation first. Each operation names the one
after it as its predecessor, and the oldest is a creation. Both Gatekeepers add
an update only after its predecessor, either at the head or in place of the
branch after the predecessor, so every accepted history has this shape. -/
inductive Chain : List Op → Prop
  | genesis (g : Op) : g.previd = none → Chain [g]
  | step (o p : Op) (rest : List Op) :
      o.previd = some p.cid → Chain (p :: rest) → Chain (o :: p :: rest)

/-- No two different operations in the list share a CID. A CID is the hash of
the operation's canonical bytes, `previd` included, so this is the collision
resistance of the CID hash on the operations involved. -/
def CidInjective (ops : List Op) : Prop :=
  ∀ x, x ∈ ops → ∀ y, y ∈ ops → x.cid = y.cid → x = y

/-- The head of a history: the CID of its newest operation. -/
def headOf (h : List Op) : Option Nat := h.head?.map Op.cid

theorem cidInjective_sub {l l' : List Op} (inj : CidInjective l)
    (sub : ∀ x, x ∈ l' → x ∈ l) : CidInjective l' :=
  fun x hx y hy hcid => inj x (sub x hx) y (sub y hy) hcid

theorem chain_nonempty {h : List Op} (c : Chain h) : h ≠ [] := by
  cases c <;> simp

/-- Two accepted histories with the same head are the same history. This is why
comparing heads is enough to find the DIDs whose histories differ. -/
theorem chain_head_determines :
    ∀ {h₁ h₂ : List Op}, Chain h₁ → Chain h₂ → CidInjective (h₁ ++ h₂) →
      headOf h₁ = headOf h₂ → h₁ = h₂ := by
  intro h₁
  induction h₁ with
  | nil => intro h₂ c₁; exact absurd rfl (chain_nonempty c₁)
  | cons o₁ rest₁ ih =>
    intro h₂ c₁ c₂ inj heads
    cases h₂ with
    | nil => exact absurd rfl (chain_nonempty c₂)
    | cons o₂ rest₂ =>
      have hcid : o₁.cid = o₂.cid := by
        simpa [headOf] using heads
      have heq : o₁ = o₂ :=
        inj o₁ (by simp) o₂ (by simp) hcid
      subst heq
      cases c₁ with
      | genesis _ none₁ =>
        cases c₂ with
        | genesis _ _ => rfl
        | step _ p _ some₂ _ => rw [none₁] at some₂; cases some₂
      | step _ p₁ r₁ prev₁ tail₁ =>
        cases c₂ with
        | genesis _ none₂ => rw [none₂] at prev₁; cases prev₁
        | step _ p₂ r₂ prev₂ tail₂ =>
          have hp : p₁.cid = p₂.cid := by
            rw [prev₁] at prev₂; exact Option.some.inj prev₂
          have rest_eq : p₁ :: r₁ = p₂ :: r₂ := by
            apply ih tail₁ tail₂
            · apply cidInjective_sub inj
              intro x hx
              rcases List.mem_append.mp hx with hx | hx
              · exact List.mem_append.mpr (Or.inl (List.mem_cons_of_mem _ hx))
              · exact List.mem_append.mpr (Or.inr (List.mem_cons_of_mem _ hx))
            · simp [headOf, hp]
          rw [rest_eq]

end Archon.Sync
