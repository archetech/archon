/-
DIDs and the order `successor` breaks ties by (`packages/memeplex/src/chain.ts`).

A DID is the list of its UTF-16 code units. JavaScript's default `sort`
compares strings by their UTF-16 code units, so `didLt` is the order of
`earliest.map(...).sort()[0]`, and `===` on strings is equality of these lists.
-/
set_option warningAsError true

namespace Memeplex

abbrev Did := List Nat

/-- Lexicographic order on code units, a proper prefix first. -/
def didLt : Did → Did → Bool
  | [], [] => false
  | [], _ :: _ => true
  | _ :: _, [] => false
  | a :: as, b :: bs => Nat.blt a b || (Nat.beq a b && didLt as bs)

theorem didLt_irrefl : ∀ d : Did, didLt d d = false
  | [] => rfl
  | a :: as => by
    have h : Nat.blt a a = false := Bool.eq_false_iff.mpr (fun h => Nat.lt_irrefl a (Nat.blt_eq.mp h))
    simp [didLt, h, didLt_irrefl as]

theorem didLt_trans : ∀ a b c : Did, didLt a b = true → didLt b c = true → didLt a c = true
  | [], [], _, h, _ => by simp [didLt] at h
  | [], _ :: _, [], _, h => by simp [didLt] at h
  | [], _ :: _, _ :: _, _, _ => rfl
  | _ :: _, [], _, h, _ => by simp [didLt] at h
  | _ :: _, _ :: _, [], _, h => by simp [didLt] at h
  | x :: xs, y :: ys, z :: zs, h1, h2 => by
    simp only [didLt, Bool.or_eq_true, Bool.and_eq_true, Nat.blt_eq, Nat.beq_eq] at h1 h2 ⊢
    rcases h1 with h1 | ⟨rfl, h1⟩ <;> rcases h2 with h2 | ⟨rfl, h2⟩
    · exact Or.inl (Nat.lt_trans h1 h2)
    · exact Or.inl h1
    · exact Or.inl h2
    · exact Or.inr ⟨rfl, didLt_trans xs ys zs h1 h2⟩

theorem didLt_asymm {a b : Did} (h : didLt a b = true) : didLt b a = false := by
  cases h2 : didLt b a
  · rfl
  · have := didLt_trans a b a h h2
    rw [didLt_irrefl] at this
    exact absurd this (by decide)

/-- Two DIDs neither of which comes before the other are the same DID. -/
theorem didLt_antisymm : ∀ a b : Did, didLt a b = false → didLt b a = false → a = b
  | [], [], _, _ => rfl
  | [], _ :: _, h, _ => by simp [didLt] at h
  | _ :: _, [], _, h => by simp [didLt] at h
  | x :: xs, y :: ys, h1, h2 => by
    simp only [didLt, Bool.or_eq_false_iff, Bool.and_eq_false_iff] at h1 h2
    have hx : ¬ x < y := fun h => by rw [Nat.blt_eq.mpr h] at h1; exact absurd h1.1 (by decide)
    have hy : ¬ y < x := fun h => by rw [Nat.blt_eq.mpr h] at h2; exact absurd h2.1 (by decide)
    have e : x = y := by omega
    subst e
    have hb : Nat.beq x x = true := Nat.beq_eq.mpr rfl
    rw [hb] at h1 h2
    simp only [Bool.true_eq_false, false_or] at h1 h2
    rw [didLt_antisymm xs ys h1.2 h2.2]

/-- The lower of two DIDs, the first when neither is lower. -/
def lower (m x : Did) : Did := if didLt x m then x else m

/-- The lowest DID of a list: `sort()[0]`. -/
def minDid : List Did → Option Did
  | [] => none
  | d :: ds => some (ds.foldl lower d)

private theorem false_of_true {b : Bool} (h1 : b = true) (h2 : b = false) : False := by
  rw [h1] at h2; exact absurd h2 (by decide)

private theorem fold_spec : ∀ (ds : List Did) (m : Did),
    ds.foldl lower m ∈ m :: ds ∧ ∀ x, x ∈ m :: ds → didLt x (ds.foldl lower m) = false
  | [], m => ⟨List.mem_singleton_self m, fun x hx => by
      rw [List.mem_singleton] at hx; subst hx; exact didLt_irrefl x⟩
  | x :: xs, m => by
    obtain ⟨hmem, hmin⟩ := fold_spec xs (lower m x)
    simp only [List.foldl_cons]
    generalize hr : xs.foldl lower (lower m x) = r at hmem hmin
    have hm' := hmin (lower m x) List.mem_cons_self
    have key : didLt m r = false ∧ didLt x r = false := by
      cases hxm : didLt x m
      · have e : lower m x = m := by simp [lower, hxm]
        rw [e] at hm'
        refine ⟨hm', ?_⟩
        cases h : didLt x r
        · rfl
        · cases hmx : didLt m x
          · rw [didLt_antisymm x m hxm hmx] at h; exact (false_of_true h hm').elim
          · exact (false_of_true (didLt_trans _ _ _ hmx h) hm').elim
      · have e : lower m x = x := by simp [lower, hxm]
        rw [e] at hm'
        refine ⟨?_, hm'⟩
        cases h : didLt m r
        · rfl
        · exact (false_of_true (didLt_trans _ _ _ hxm h) hm').elim
    refine ⟨?_, ?_⟩
    · rcases List.mem_cons.mp hmem with h | h
      · rw [h]; unfold lower; split
        · exact List.mem_cons_of_mem _ List.mem_cons_self
        · exact List.mem_cons_self
      · exact List.mem_cons_of_mem _ (List.mem_cons_of_mem _ h)
    · intro y hy
      rcases List.mem_cons.mp hy with rfl | hy
      · exact key.1
      rcases List.mem_cons.mp hy with rfl | hy
      · exact key.2
      · exact hmin y (List.mem_cons_of_mem _ hy)

theorem minDid_spec {l : List Did} {m : Did} (h : minDid l = some m) :
    m ∈ l ∧ ∀ x, x ∈ l → didLt x m = false := by
  cases l with
  | nil => simp [minDid] at h
  | cons d ds =>
    simp only [minDid, Option.some.injEq] at h
    subst h
    exact fold_spec ds d

theorem minDid_none {l : List Did} : minDid l = none ↔ l = [] := by
  cases l <;> simp [minDid]

/-- The lowest DID of a list is the one member that no member comes before. -/
theorem minDid_eq_some {l : List Did} {m : Did} :
    minDid l = some m ↔ m ∈ l ∧ ∀ x, x ∈ l → didLt x m = false := by
  constructor
  · exact minDid_spec
  · intro ⟨hm, hmin⟩
    cases h : minDid l with
    | none => rw [minDid_none] at h; subst h; simp at hm
    | some r =>
      obtain ⟨hr, rmin⟩ := minDid_spec h
      rw [didLt_antisymm r m (hmin r hr) (rmin m hm)]

/-- The lowest DID depends only on which DIDs a list holds. -/
theorem minDid_congr {l₁ l₂ : List Did} (h : ∀ x, x ∈ l₁ ↔ x ∈ l₂) : minDid l₁ = minDid l₂ := by
  cases h1 : minDid l₁ with
  | none =>
    rw [minDid_none] at h1; subst h1
    cases l₂ with
    | nil => rfl
    | cons d _ => exact absurd ((h d).mpr List.mem_cons_self) (by simp)
  | some m =>
    obtain ⟨hm, hmin⟩ := minDid_spec h1
    exact (minDid_eq_some.mpr ⟨(h m).mp hm, fun x hx => hmin x ((h x).mpr hx)⟩).symm

end Memeplex
