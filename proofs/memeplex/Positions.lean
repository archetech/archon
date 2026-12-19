/-
Positions on a registry and the order `precedes` puts on them
(`packages/memeplex/src/grant.ts`).

A position is what `positionOn` reads from a resolved version: the height of
the anchoring block and, when the Gatekeeper reports them as non-negative
safe integers, the receipt's index in the block (`txidx`) and the operation's
index in its batch (`opidx`). The block's time is carried by the TypeScript
`Position` but takes no part in the order, so it is not modelled.
-/
set_option warningAsError true

namespace Memeplex

structure Position where
  block : Int
  txidx : Option Nat
  opidx : Option Nat
deriving DecidableEq, Repr

/-- `precedes` in grant.ts: a lower block comes first; in one block, two
positions are ordered only when both have `txidx` and `opidx`, and then by
`txidx` and then `opidx`. -/
def precedes (a b : Position) : Bool :=
  if a.block = b.block then
    match a.txidx, b.txidx, a.opidx, b.opidx with
    | some at_, some bt, some ao, some bo => Nat.blt at_ bt || (Nat.beq at_ bt && Nat.blt ao bo)
    | _, _, _, _ => false
  else decide (a.block < b.block)

theorem precedes_irrefl (a : Position) : precedes a a = false := by
  rcases a with ⟨b, t, o⟩
  have self : ∀ n : Nat, Nat.blt n n = false :=
    fun n => Bool.eq_false_iff.mpr (fun h => Nat.lt_irrefl n (Nat.blt_eq.mp h))
  cases t <;> cases o <;> simp [precedes, self]

theorem precedes_lower_block {a b : Position} (h : a.block < b.block) : precedes a b = true := by
  have hne : a.block ≠ b.block := Int.ne_of_lt h
  simp [precedes, hne, h]

theorem precedes_block_le {a b : Position} (h : precedes a b = true) : a.block ≤ b.block := by
  unfold precedes at h
  by_cases e : a.block = b.block
  · exact Int.le_of_eq e
  · simp [e] at h
    exact Int.le_of_lt h

/-- In one block, `precedes` compares complete ordinals lexicographically. -/
theorem precedes_same_block {a b : Position} (e : a.block = b.block) :
    precedes a b = match a.txidx, b.txidx, a.opidx, b.opidx with
      | some at_, some bt, some ao, some bo => Nat.blt at_ bt || (Nat.beq at_ bt && Nat.blt ao bo)
      | _, _, _, _ => false := by
  simp [precedes, e]

/-- Two positions in one block where either lacks part of its ordinal are
unordered. -/
theorem precedes_incomplete {a b : Position} (e : a.block = b.block)
    (h : a.txidx = none ∨ b.txidx = none ∨ a.opidx = none ∨ b.opidx = none) :
    precedes a b = false := by
  rw [precedes_same_block e]
  rcases a with ⟨ab, at_, ao⟩
  rcases b with ⟨bb, bt, bo⟩
  simp only at h ⊢
  cases at_ <;> cases bt <;> cases ao <;> cases bo <;> simp_all

/-- Two positions with equal ordinals are unordered, whether or not their
ordinals are complete. -/
theorem precedes_equal_ordinal {a b : Position} (e : a.block = b.block)
    (et : a.txidx = b.txidx) (eo : a.opidx = b.opidx) : precedes a b = false := by
  rcases a with ⟨ab, at_, ao⟩
  rcases b with ⟨bb, bt, bo⟩
  simp only at e et eo
  subst e et eo
  exact precedes_irrefl _

private theorem lex_trans {x y u z w v : Nat}
    (h1 : x < y ∨ x = y ∧ z < w) (h2 : y < u ∨ y = u ∧ w < v) : x < u ∨ x = u ∧ z < v := by
  rcases h1 with h1 | ⟨rfl, h1⟩ <;> rcases h2 with h2 | ⟨rfl, h2⟩
  · exact Or.inl (Nat.lt_trans h1 h2)
  · exact Or.inl h1
  · exact Or.inl h2
  · exact Or.inr ⟨rfl, Nat.lt_trans h1 h2⟩

theorem precedes_trans {a b c : Position} (h1 : precedes a b = true) (h2 : precedes b c = true) :
    precedes a c = true := by
  have l1 := precedes_block_le h1
  have l2 := precedes_block_le h2
  by_cases e1 : a.block = b.block
  · by_cases e2 : b.block = c.block
    · have e3 : a.block = c.block := e1.trans e2
      rw [precedes_same_block e1] at h1
      rw [precedes_same_block e2] at h2
      rw [precedes_same_block e3]
      rcases a with ⟨ab, at_, ao⟩
      rcases b with ⟨bb, bt, bo⟩
      rcases c with ⟨cb, ct, co⟩
      simp only at h1 h2 ⊢
      cases at_ <;> cases bt <;> cases ao <;> cases bo <;> cases ct <;> cases co <;>
        simp [Nat.blt_eq, Nat.beq_eq] at h1 h2 ⊢
      exact lex_trans h1 h2
    · exact precedes_lower_block (by omega)
  · exact precedes_lower_block (by omega)

theorem precedes_asymm {a b : Position} (h : precedes a b = true) : precedes b a = false := by
  cases h2 : precedes b a
  · rfl
  · have := precedes_trans h h2
    rw [precedes_irrefl] at this
    exact absurd this (by decide)

/-- Two complete positions with different ordinals are ordered one way or the
other. -/
theorem precedes_total_complete {a b : Position} {at_ ao bt bo : Nat}
    (ha : a.txidx = some at_ ∧ a.opidx = some ao) (hb : b.txidx = some bt ∧ b.opidx = some bo)
    (ne : a ≠ b) : precedes a b = true ∨ precedes b a = true := by
  rcases a with ⟨ab, at', ao'⟩
  rcases b with ⟨bb, bt', bo'⟩
  simp only at ha hb
  rcases ha with ⟨rfl, rfl⟩
  rcases hb with ⟨rfl, rfl⟩
  by_cases e : ab = bb
  · subst e
    simp only [precedes, ite_true, Bool.or_eq_true, Bool.and_eq_true, Nat.blt_eq, Nat.beq_eq]
    by_cases h1 : at_ = bt
    · subst h1
      by_cases h2 : ao = bo
      · subst h2; exact absurd rfl ne
      · rcases Nat.lt_or_gt_of_ne h2 with h | h
        · exact Or.inl (Or.inr ⟨rfl, h⟩)
        · exact Or.inr (Or.inr ⟨rfl, h⟩)
    · rcases Nat.lt_or_gt_of_ne h1 with h | h
      · exact Or.inl (Or.inl h)
      · exact Or.inr (Or.inl h)
  · rcases Int.lt_or_gt_of_ne e with h | h
    · exact Or.inl (precedes_lower_block h)
    · exact Or.inr (precedes_lower_block h)

/-! A strict order on any type has a minimal element in every nonempty list. -/

theorem exists_minimal {α : Type} (r : α → α → Bool)
    (irrefl : ∀ x, r x x = false)
    (trans : ∀ x y z, r x y = true → r y z = true → r x z = true) :
    ∀ (l : List α), l ≠ [] → ∃ m, m ∈ l ∧ ∀ x, x ∈ l → r x m = false
  | [], h => absurd rfl h
  | [x], _ => ⟨x, List.mem_singleton_self x, fun y hy => by
      rw [List.mem_singleton] at hy; subst hy; exact irrefl y⟩
  | x :: y :: rest, _ => by
    obtain ⟨m, hm, hmin⟩ := exists_minimal r irrefl trans (y :: rest) (List.cons_ne_nil _ _)
    cases hxm : r x m
    · refine ⟨m, List.mem_cons_of_mem _ hm, fun z hz => ?_⟩
      rcases List.mem_cons.mp hz with rfl | hz
      · exact hxm
      · exact hmin z hz
    · refine ⟨x, List.mem_cons_self, fun z hz => ?_⟩
      rcases List.mem_cons.mp hz with rfl | hz
      · exact irrefl z
      · cases hzx : r z x
        · rfl
        · have := hmin z hz
          rw [trans z x m hzx hxm] at this
          exact absurd this (by decide)

/-- Every finite nonempty set of positions has a position that no other one
precedes. -/
theorem exists_earliest {α : Type} (pos : α → Position) (l : List α) (h : l ≠ []) :
    ∃ m, m ∈ l ∧ ∀ x, x ∈ l → precedes (pos x) (pos m) = false :=
  exists_minimal (fun x y => precedes (pos x) (pos y)) (fun _ => precedes_irrefl _)
    (fun _ _ _ h1 h2 => precedes_trans h1 h2) l h

end Memeplex
