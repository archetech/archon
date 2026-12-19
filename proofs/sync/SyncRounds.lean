import SyncHeads

set_option warningAsError true

namespace Archon.Sync

/-! Repeated connections, for one DID whose accepted history depends only on the
operations held for it.

A node chooses its accepted history from what it holds: from the creation, the
preferred valid successor at each step. `prio` is the preference both nodes
share: the canonical CID for unanchored successors, and the anchor position
before the CID where both nodes hold the same chain receipts. `valid` says
whether an operation is a valid successor of another; for an agent it depends
on the two operations alone. A DID whose validity depends on another DID's
history (an asset and its controller) is outside this model. -/

structure Selection where
  prio : Op → Nat
  valid : Op → Op → Bool
  fuel : Nat

/-- The operation with the least priority, the first of them on a tie. -/
def best (prio : Op → Nat) : List Op → Option Op
  | [] => none
  | x :: xs =>
    match best prio xs with
    | none => some x
    | some y => if prio x ≤ prio y then some x else some y

theorem best_none {prio : Op → Nat} : ∀ {l : List Op}, best prio l = none → l = []
  | [], _ => rfl
  | x :: xs, e => by
    simp only [best] at e
    cases r : best prio xs with
    | none => simp [r] at e
    | some z => by_cases h : prio x ≤ prio z <;> simp [r, h] at e

theorem best_mem {prio : Op → Nat} : ∀ {l : List Op} {y : Op}, best prio l = some y → y ∈ l
  | [], _, e => by simp [best] at e
  | x :: xs, y, e => by
    simp only [best] at e
    cases r : best prio xs with
    | none => simp [r] at e; subst e; simp
    | some z =>
      by_cases h : prio x ≤ prio z
      · simp [r, h] at e; subst e; simp
      · simp [r, h] at e; subst e; exact List.mem_cons_of_mem _ (best_mem r)

theorem best_le {prio : Op → Nat} : ∀ {l : List Op} {y : Op}, best prio l = some y →
    ∀ z, z ∈ l → prio y ≤ prio z
  | [], _, e => by simp [best] at e
  | x :: xs, y, e => by
    intro z mz
    simp only [best] at e
    cases r : best prio xs with
    | none =>
      simp [r] at e; subst e
      rw [best_none r] at mz
      simp only [List.mem_cons, List.not_mem_nil, or_false] at mz
      rw [mz]; exact Nat.le_refl _
    | some w =>
      have hw := best_le r
      by_cases h : prio x ≤ prio w
      · simp [r, h] at e; subst e
        rcases List.mem_cons.mp mz with m | m
        · rw [m]; exact Nat.le_refl _
        · exact Nat.le_trans h (hw z m)
      · simp [r, h] at e; subst e
        rcases List.mem_cons.mp mz with m | m
        · rw [m]; exact Nat.le_of_lt (Nat.lt_of_not_le h)
        · exact hw z m

theorem best_some {prio : Op → Nat} : ∀ {l : List Op} {z : Op}, z ∈ l → ∃ y, best prio l = some y
  | [], _, m => by simp at m
  | x :: xs, _, _ => by
    simp only [best]
    cases best prio xs with
    | none => exact ⟨x, rfl⟩
    | some w =>
      by_cases h : prio x ≤ prio w
      · exact ⟨x, by simp [h]⟩
      · exact ⟨w, by simp [h]⟩

/-- The valid successors of an operation among those held. -/
def successors (S : Selection) (E : List Op) (x : Op) : List Op :=
  E.filter fun o => o.previd == some x.cid && S.valid x o

/-- From an operation, the preferred valid successor at each step, oldest first. -/
def walk (S : Selection) (E : List Op) : Nat → Op → List Op
  | 0, x => [x]
  | n + 1, x =>
    match best S.prio (successors S E x) with
    | none => [x]
    | some y => x :: walk S E n y

/-- The accepted history of the DID created by `g`, oldest first, chosen from the
operations held; nothing while the creation is not held. -/
def accepted (S : Selection) (g : Op) (E : List Op) : List Op :=
  if g ∈ E then walk S E S.fuel g else []

/-- No two different operations share a priority. With the CID in the priority,
this is the collision resistance of the CID hash. -/
def PrioInjective (S : Selection) (ops : List Op) : Prop :=
  ∀ x, x ∈ ops → ∀ y, y ∈ ops → S.prio x = S.prio y → x = y

theorem walk_start (S : Selection) (E : List Op) : ∀ n x, x ∈ walk S E n x
  | 0, _ => by simp [walk]
  | n + 1, x => by
    simp only [walk]
    split <;> simp

theorem walk_held (S : Selection) (E : List Op) : ∀ n x o, o ∈ walk S E n x → o = x ∨ o ∈ E
  | 0, _, _, m => by simp [walk] at m; exact Or.inl m
  | n + 1, x, o, m => by
    simp only [walk] at m
    split at m
    · simp at m; exact Or.inl m
    · rename_i y hy
      rcases List.mem_cons.mp m with h | h
      · exact Or.inl h
      · rcases walk_held S E n y o h with h' | h'
        · subst h'; exact Or.inr (List.mem_filter.mp (best_mem hy)).1
        · exact Or.inr h'

theorem accepted_held (S : Selection) (g : Op) (E : List Op) : ∀ o, o ∈ accepted S g E → o ∈ E := by
  intro o m
  unfold accepted at m
  split at m
  · rename_i hg
    rcases walk_held S E _ g o m with h | h
    · rw [h]; exact hg
    · exact h
  · cases m

theorem successor_moves {S : Selection} {E E' : List Op} {x y : Op}
    (hy : y ∈ successors S E x) (held : y ∈ E') : y ∈ successors S E' x := by
  unfold successors at *
  exact List.mem_filter.mpr ⟨held, (List.mem_filter.mp hy).2⟩

/-- Two nodes that each hold the other's walk walk the same way. -/
theorem walk_agree (S : Selection) {EA EB : List Op} (inj : PrioInjective S (EA ++ EB)) :
    ∀ n x, (∀ o, o ∈ walk S EB n x → o ∈ EA) → (∀ o, o ∈ walk S EA n x → o ∈ EB) →
      walk S EA n x = walk S EB n x
  | 0, _, _, _ => rfl
  | n + 1, x, hb, ha => by
    simp only [walk] at hb ha ⊢
    cases rA : best S.prio (successors S EA x) with
    | none =>
      cases rB : best S.prio (successors S EB x) with
      | none => rfl
      | some yB =>
        rw [rB] at hb
        have inA := hb yB (List.mem_cons_of_mem _ (walk_start S EB n yB))
        obtain ⟨_, e⟩ := best_some (prio := S.prio) (successor_moves (best_mem rB) inA)
        rw [rA] at e; cases e
    | some yA =>
      rw [rA] at ha
      have inB := ha yA (List.mem_cons_of_mem _ (walk_start S EA n yA))
      cases rB : best S.prio (successors S EB x) with
      | none =>
        obtain ⟨_, e⟩ := best_some (prio := S.prio) (successor_moves (best_mem rA) inB)
        rw [rB] at e; cases e
      | some yB =>
        rw [rB] at hb
        have inA := hb yB (List.mem_cons_of_mem _ (walk_start S EB n yB))
        have le₁ := best_le rA yB (successor_moves (best_mem rB) inA)
        have le₂ := best_le rB yA (successor_moves (best_mem rA) inB)
        have same : yA = yB :=
          inj yA (List.mem_append.mpr (Or.inl (List.mem_filter.mp (best_mem rA)).1))
            yB (List.mem_append.mpr (Or.inr (List.mem_filter.mp (best_mem rB)).1))
            (Nat.le_antisymm le₁ le₂)
        subst same
        show x :: walk S EA n yA = x :: walk S EB n yA
        rw [walk_agree S inj n yA (fun o m => hb o (by exact List.mem_cons_of_mem _ m))
          (fun o m => ha o (by exact List.mem_cons_of_mem _ m))]

/-- **Each holding the other's accepted history is enough.** When each node holds
every operation of the other's accepted history, both accept the same history. -/
theorem accepted_agree (S : Selection) (g : Op) {EA EB : List Op} (inj : PrioInjective S (EA ++ EB))
    (hb : ∀ o, o ∈ accepted S g EB → o ∈ EA) (ha : ∀ o, o ∈ accepted S g EA → o ∈ EB) :
    accepted S g EA = accepted S g EB := by
  unfold accepted at *
  by_cases gA : g ∈ EA <;> by_cases gB : g ∈ EB <;> simp only [gA, gB, ↓reduceIte] at hb ha ⊢
  · exact walk_agree S inj _ g hb ha
  · exact absurd (ha g (walk_start S EA _ g)) gB
  · exact absurd (hb g (walk_start S EB _ g)) gA

/-- One connection, for this DID: when the accepted histories differ, each node
sends the other its accepted history and the other holds it
(`Archon.Sync.static_round_complete`). -/
def round (S : Selection) (g : Op) (st : List Op × List Op) : List Op × List Op :=
  if accepted S g st.1 = accepted S g st.2 then st
  else (st.1 ++ accepted S g st.2, st.2 ++ accepted S g st.1)

/-- `k` connections, one after another. -/
def rounds (S : Selection) (g : Op) : Nat → List Op × List Op → List Op × List Op
  | 0, st => st
  | k + 1, st => rounds S g k (round S g st)

/-- How many operations of `U` a node does not hold, counted with repetition. -/
def lacking (U E : List Op) : Nat :=
  match U with
  | [] => 0
  | u :: us => (if u ∈ E then 0 else 1) + lacking us E

theorem lacking_le_length (E : List Op) : ∀ U, lacking U E ≤ U.length
  | [] => Nat.le_refl _
  | u :: us => by
    simp only [lacking, List.length_cons]
    have := lacking_le_length E us
    split <;> omega

theorem lacking_mono {E E' : List Op} (sub : ∀ o, o ∈ E → o ∈ E') : ∀ U, lacking U E' ≤ lacking U E
  | [] => Nat.le_refl _
  | u :: us => by
    simp only [lacking]
    have := lacking_mono sub us
    by_cases h : u ∈ E
    · simp [h, sub u h]; omega
    · by_cases h' : u ∈ E' <;> simp [h, h'] <;> omega

theorem lacking_strict {E E' : List Op} (sub : ∀ o, o ∈ E → o ∈ E') {x : Op} (hx : x ∉ E)
    (hx' : x ∈ E') : ∀ U, x ∈ U → lacking U E' < lacking U E
  | [], m => by simp at m
  | u :: us, m => by
    simp only [lacking]
    have mono := lacking_mono sub us
    rcases List.mem_cons.mp m with h | h
    · subst h; simp [hx, hx']; omega
    · have := lacking_strict sub hx hx' us h
      by_cases a : u ∈ E
      · simp [a, sub u a]; omega
      · by_cases b : u ∈ E' <;> simp [a, b] <;> omega

theorem lacking_zero {E : List Op} : ∀ U, lacking U E = 0 → ∀ u, u ∈ U → u ∈ E
  | [], _, _, m => by simp at m
  | v :: vs, z, u, m => by
    simp only [lacking] at z
    by_cases h : v ∈ E
    · simp only [h, ↓reduceIte] at z
      rcases List.mem_cons.mp m with e | e
      · rw [e]; exact h
      · exact lacking_zero vs (by omega) u e
    · simp only [h, ↓reduceIte] at z; omega

theorem not_all_held : ∀ {l E : List Op}, ¬ (∀ o, o ∈ l → o ∈ E) → ∃ o, o ∈ l ∧ o ∉ E
  | [], _, h => absurd (fun _ m => by simp at m) h
  | x :: xs, E, h => by
    by_cases hx : x ∈ E
    · obtain ⟨o, mo, no⟩ := not_all_held (l := xs) (E := E)
        (fun all => h fun o m => by
          rcases List.mem_cons.mp m with e | e
          · rw [e]; exact hx
          · exact all o e)
      exact ⟨o, List.mem_cons_of_mem _ mo, no⟩
    · exact ⟨x, by simp, hx⟩

/-- What both nodes hold stays within `U`. -/
def Within (U : List Op) (st : List Op × List Op) : Prop :=
  (∀ o, o ∈ st.1 → o ∈ U) ∧ (∀ o, o ∈ st.2 → o ∈ U)

def measure (U : List Op) (st : List Op × List Op) : Nat := lacking U st.1 + lacking U st.2

theorem round_within (S : Selection) (g : Op) {U : List Op} {st : List Op × List Op}
    (w : Within U st) : Within U (round S g st) := by
  unfold round
  split
  · exact w
  · constructor
    · intro o m
      rcases List.mem_append.mp m with h | h
      · exact w.1 o h
      · exact w.2 o (accepted_held S g _ o h)
    · intro o m
      rcases List.mem_append.mp m with h | h
      · exact w.2 o h
      · exact w.1 o (accepted_held S g _ o h)

theorem inj_within {S : Selection} {U : List Op} {st : List Op × List Op} (inj : PrioInjective S U)
    (w : Within U st) : PrioInjective S (st.1 ++ st.2) := by
  intro x mx y my e
  apply inj x _ y _ e
  · rcases List.mem_append.mp mx with h | h
    · exact w.1 x h
    · exact w.2 x h
  · rcases List.mem_append.mp my with h | h
    · exact w.1 y h
    · exact w.2 y h

/-- A connection that starts with different accepted histories gives some node
an operation of `U` that it did not hold. -/
theorem round_progress (S : Selection) (g : Op) {U : List Op} {st : List Op × List Op}
    (inj : PrioInjective S U) (w : Within U st)
    (differ : accepted S g st.1 ≠ accepted S g st.2) :
    measure U (round S g st) < measure U st := by
  have hr : round S g st = (st.1 ++ accepted S g st.2, st.2 ++ accepted S g st.1) := by
    simp [round, differ]
  rw [hr]
  unfold measure
  have subA : ∀ o, o ∈ st.1 → o ∈ st.1 ++ accepted S g st.2 := fun o m => List.mem_append.mpr (Or.inl m)
  have subB : ∀ o, o ∈ st.2 → o ∈ st.2 ++ accepted S g st.1 := fun o m => List.mem_append.mpr (Or.inl m)
  have monoA := lacking_mono subA U
  have monoB := lacking_mono subB U
  by_cases hb : ∀ o, o ∈ accepted S g st.2 → o ∈ st.1
  · by_cases ha : ∀ o, o ∈ accepted S g st.1 → o ∈ st.2
    · exact absurd (accepted_agree S g (inj_within inj w) hb ha) differ
    · obtain ⟨x, mx, nx⟩ := not_all_held ha
      have := lacking_strict subB nx (List.mem_append.mpr (Or.inr mx)) U
        (w.1 x (accepted_held S g _ x mx))
      simp only at monoA this ⊢
      omega
  · obtain ⟨x, mx, nx⟩ := not_all_held hb
    have := lacking_strict subA nx (List.mem_append.mpr (Or.inr mx)) U
      (w.2 x (accepted_held S g _ x mx))
    simp only at monoB this ⊢
    omega

theorem rounds_fixed (S : Selection) (g : Op) {st : List Op × List Op}
    (same : accepted S g st.1 = accepted S g st.2) : ∀ k, rounds S g k st = st
  | 0 => rfl
  | k + 1 => by
    have : round S g st = st := by simp [round, same]
    simp only [rounds, this]
    exact rounds_fixed S g same k

/-- After as many connections as the operations of `U` the two nodes lack
between them, they accept the same history, and further connections change
nothing. -/
theorem rounds_converge (S : Selection) (g : Op) {U : List Op} (inj : PrioInjective S U) :
    ∀ k st, Within U st → measure U st ≤ k →
      accepted S g (rounds S g k st).1 = accepted S g (rounds S g k st).2
  | 0, st, w, m => by
    simp only [rounds]
    have zA : lacking U st.1 = 0 := by unfold measure at m; omega
    have zB : lacking U st.2 = 0 := by unfold measure at m; omega
    exact accepted_agree S g (inj_within inj w)
      (fun o mo => lacking_zero U zA o (w.2 o (accepted_held S g _ o mo)))
      (fun o mo => lacking_zero U zB o (w.1 o (accepted_held S g _ o mo)))
  | k + 1, st, w, m => by
    by_cases same : accepted S g st.1 = accepted S g st.2
    · rw [rounds_fixed S g same]; exact same
    · simp only [rounds]
      exact rounds_converge S g inj k _ (round_within S g w)
        (by have := round_progress S g inj w same; omega)

/-- **Repeated connections.** Two nodes holding `EA` and `EB` for one DID accept
the same history after at most twice as many connections as the operations
they hold between them, provided no new operation arrives meanwhile. -/
theorem connections_converge (S : Selection) (g : Op) (EA EB : List Op)
    (inj : PrioInjective S (EA ++ EB)) (k : Nat) (enough : 2 * (EA ++ EB).length ≤ k) :
    accepted S g (rounds S g k (EA, EB)).1 = accepted S g (rounds S g k (EA, EB)).2 := by
  have w : Within (EA ++ EB) (EA, EB) :=
    ⟨fun o m => List.mem_append.mpr (Or.inl m), fun o m => List.mem_append.mpr (Or.inr m)⟩
  apply rounds_converge S g inj k _ w
  unfold measure
  have := lacking_le_length EA (EA ++ EB)
  have := lacking_le_length EB (EA ++ EB)
  simp only at *
  omega

/-! The bound is reached: one connection is not always enough. B holds an update
`d` of `ca` without holding `ca`, and A holds `ca`, which is preferred to B's
`cb`. After one connection each node holds every operation of the other's
accepted history, yet A accepts `g, ca` and B accepts `g, ca, d`: `d` was not in
B's accepted history, so it was not sent. The second connection sends it. The
signed version of this case is in `tests/mediators/hyperswarm-reconcile-bridge.test.ts`. -/

def exampleSelection : Selection := ⟨Op.cid, fun _ _ => true, 4⟩
def exG : Op := ⟨10, 0, none⟩
def exCa : Op := ⟨1, 0, some 10⟩
def exCb : Op := ⟨2, 0, some 10⟩
def exD : Op := ⟨3, 0, some 1⟩

theorem one_round_heads_differ :
    accepted exampleSelection exG [exG, exCa] = [exG, exCa] ∧
    accepted exampleSelection exG [exG, exCb, exD] = [exG, exCb] ∧
    accepted exampleSelection exG (round exampleSelection exG ([exG, exCa], [exG, exCb, exD])).1
      = [exG, exCa] ∧
    accepted exampleSelection exG (round exampleSelection exG ([exG, exCa], [exG, exCb, exD])).2
      = [exG, exCa, exD] := by
  decide

theorem second_round_heads_agree :
    accepted exampleSelection exG (rounds exampleSelection exG 2 ([exG, exCa], [exG, exCb, exD])).1
      = [exG, exCa, exD] ∧
    accepted exampleSelection exG (rounds exampleSelection exG 2 ([exG, exCa], [exG, exCb, exD])).2
      = [exG, exCa, exD] := by
  decide

end Archon.Sync
