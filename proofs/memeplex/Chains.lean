/-
`chains` in `packages/memeplex/src/chain.ts`: the publication each object
belongs to.

The model keeps the structure `chains` computes for each object: the DIDs of
its chain, first to last; or, for an object whose creation is attributed and
that names an object it continues but is in no chain, the reason it is not;
or `own`, for an object whose publication `chains` passes on from `attribute`
unchanged. How `joined` merges the versions of a chain's objects is not
modelled.

`chains` keys objects by DID. It reads one object per DID, which holds for
versions as a Gatekeeper resolves them (one history per DID): `FunctionalObjs`.
-/
import Successors

set_option warningAsError true

namespace Memeplex

/-- `byDid.get(d)`. -/
def lookup (objs : List ObjectView) (d : Did) : Option ObjectView :=
  objs.find? (fun o => decide (o.did = some d))

/-- `naming.get(d) ?? []`: the objects whose creation names `d`. -/
def naming (objs : List ObjectView) (d : Did) : List ObjectView :=
  objs.filter (fun o => o.did.isSome && decide (o.continues.map Prod.fst = some d))

/-- The loop of `chains` that walks from a chain's first object through each
successor until there is none or it is already a member. `acc` holds the
members so far, the latest first. The TypeScript loop has no bound; `n` is
proof fuel, and `chainFrom` gives one step per object given. -/
def follow (objs : List ObjectView) : Nat → ObjectView → List Did → List Did
  | 0, _, acc => acc
  | n + 1, last, acc =>
    match last.did with
    | none => acc
    | some ld =>
      match successor last (naming objs ld) with
      | none => acc
      | some next =>
        if next ∈ acc then acc else
        match lookup objs next with
        | none => acc
        | some o => follow objs n o (next :: acc)

/-- An object that begins a publication: its creation names nothing it
continues and is attributed. -/
def isRoot (o : ObjectView) : Bool :=
  o.did.isSome && o.continues.isNone && o.current

def rootDids (objs : List ObjectView) : List Did :=
  (objs.filter isRoot).filterMap (·.did)

/-- The DIDs of the chain that begins at `r`, first to last. -/
def chainFrom (objs : List ObjectView) (r : Did) : List Did :=
  match lookup objs r with
  | none => []
  | some o => (follow objs objs.length o [r]).reverse

def chainsOf (objs : List ObjectView) : List (List Did) :=
  (rootDids objs).map (chainFrom objs)

inductive Outcome
  /-- In the publication of the chain with these DIDs, first to last. -/
  | chain (dids : List Did)
  /-- State 'none', with `continuation` giving the reason. -/
  | none (reason : Unchained)
  /-- The publication `attribute` gave. -/
  | own
deriving DecidableEq, Repr

/-- What `chains(objects).get(d)` gives the object with DID `d`. -/
def outcome (objs : List ObjectView) (d : Did) : Option Outcome :=
  match lookup objs d with
  | none => none
  | some o =>
    match (chainsOf objs).find? (fun ch => decide (d ∈ ch)) with
    | some ch => some (.chain ch)
    | none =>
      if !o.current then some .own else
      match o.continues with
      | none => some .own
      | some (n, _) =>
        if (chainsOf objs).any (fun ch => decide (n ∈ ch)) then
          some (.none ((standing (lookup objs n) o.creation).getD .notSuccessor))
        else some (.none .original)

/-- One object per DID. -/
def FunctionalObjs (objs : List ObjectView) : Prop :=
  ∀ x y, x ∈ objs → y ∈ objs → x.did = y.did → x.did.isSome = true → x = y

/-! ## Lookups -/

theorem lookup_some {objs : List ObjectView} {d : Did} {o : ObjectView} (h : lookup objs d = some o) :
    o ∈ objs ∧ o.did = some d :=
  ⟨List.mem_of_find?_eq_some h, by simpa using List.find?_some h⟩

theorem lookup_of_mem {objs : List ObjectView} {d : Did} {o : ObjectView} (hf : FunctionalObjs objs)
    (hm : o ∈ objs) (hd : o.did = some d) : lookup objs d = some o := by
  cases h : lookup objs d with
  | none =>
    rw [lookup, List.find?_eq_none] at h
    exact absurd (by simpa using hd) (h o hm)
  | some x =>
    obtain ⟨hx, hxd⟩ := lookup_some h
    rw [hf x o hx hm (by rw [hxd, hd]) (by rw [hxd]; rfl)]

theorem functional_perm {objs₁ objs₂ : List ObjectView} (hf : FunctionalObjs objs₁) (hp : objs₁.Perm objs₂) :
    FunctionalObjs objs₂ :=
  fun x y hx hy => hf x y (hp.mem_iff.mpr hx) (hp.mem_iff.mpr hy)

theorem lookup_perm {objs₁ objs₂ : List ObjectView} (hf : FunctionalObjs objs₁) (hp : objs₁.Perm objs₂)
    (d : Did) : lookup objs₁ d = lookup objs₂ d := by
  have hf₂ := functional_perm hf hp
  cases h : lookup objs₁ d with
  | some o =>
    obtain ⟨ho, hd⟩ := lookup_some h
    exact (lookup_of_mem hf₂ (hp.mem_iff.mp ho) hd).symm
  | none =>
    cases h₂ : lookup objs₂ d with
    | none => rfl
    | some o =>
      obtain ⟨ho, hd⟩ := lookup_some h₂
      rw [lookup_of_mem hf (hp.mem_iff.mpr ho) hd] at h
      exact absurd h (by simp)

theorem successor_naming_perm {objs₁ objs₂ : List ObjectView} (hp : objs₁.Perm objs₂) (o : ObjectView) (d : Did) :
    successor o (naming objs₁ d) = successor o (naming objs₂ d) :=
  successor_perm (hp.filter _)

/-! ## The shape of a chain -/

/-- A chain, latest member first: its first object names nothing it continues,
and each later member is the successor of the member before it and names it. -/
inductive Shaped (objs : List ObjectView) : List Did → Prop
  | root {r : Did} {o : ObjectView} : lookup objs r = some o → o.continues = none → Shaped objs [r]
  | step {b a : Did} {rest : List Did} {o p : ObjectView} {v : Nat} :
      Shaped objs (a :: rest) → lookup objs a = some p → successor p (naming objs a) = some b →
      lookup objs b = some o → o.continues = some (a, v) → Shaped objs (b :: a :: rest)

/-- Two chains that share their latest member share their first. -/
theorem shaped_first : ∀ {objs : List ObjectView} {d : Did} (t₁ t₂ : List Did),
    Shaped objs (d :: t₁) → Shaped objs (d :: t₂) → (d :: t₁).getLast? = (d :: t₂).getLast?
  | _, _, [], [], _, _ => rfl
  | _, _, [], _ :: _, h₁, h₂ => by
    cases h₁ with
    | root l₁ c₁ =>
      cases h₂ with
      | step _ _ _ l₂ c₂ => rw [l₁] at l₂; injection l₂ with e; subst e; rw [c₁] at c₂; exact absurd c₂ (by simp)
  | _, _, _ :: _, [], h₁, h₂ => by
    cases h₂ with
    | root l₂ c₂ =>
      cases h₁ with
      | step _ _ _ l₁ c₁ => rw [l₂] at l₁; injection l₁ with e; subst e; rw [c₂] at c₁; exact absurd c₁ (by simp)
  | _, _, a₁ :: t₁, a₂ :: t₂, h₁, h₂ => by
    cases h₁ with
    | step s₁ _ _ l₁ c₁ =>
      cases h₂ with
      | step s₂ _ _ l₂ c₂ =>
        rw [l₁] at l₂; injection l₂ with e; subst e
        rw [c₁] at c₂; injection c₂ with e; injection e with e; subst e
        rw [List.getLast?_cons_cons, List.getLast?_cons_cons]
        exact shaped_first t₁ t₂ s₁ s₂

/-- Every member of a chain begins a chain, latest first, with the same first
member. -/
theorem shaped_suffix {objs : List ObjectView} {l : List Did} (h : Shaped objs l) {d : Did} (hd : d ∈ l) :
    ∃ t, Shaped objs (d :: t) ∧ (d :: t).getLast? = l.getLast? := by
  induction h with
  | root l₁ c₁ =>
    rw [List.mem_singleton] at hd; subst hd
    exact ⟨[], Shaped.root l₁ c₁, rfl⟩
  | @step b a rest o p v s lp sp lo co ih =>
    rcases List.mem_cons.mp hd with rfl | hd
    · exact ⟨a :: rest, Shaped.step s lp sp lo co, rfl⟩
    · obtain ⟨t, st, et⟩ := ih hd
      exact ⟨t, st, by rw [et, List.getLast?_cons_cons]⟩

/-- Two chains with a member in common have the same first member. -/
theorem shaped_same_first {objs : List ObjectView} {l₁ l₂ : List Did} (h₁ : Shaped objs l₁) (h₂ : Shaped objs l₂)
    {d : Did} (hd₁ : d ∈ l₁) (hd₂ : d ∈ l₂) : l₁.getLast? = l₂.getLast? := by
  obtain ⟨t₁, s₁, e₁⟩ := shaped_suffix h₁ hd₁
  obtain ⟨t₂, s₂, e₂⟩ := shaped_suffix h₂ hd₂
  rw [← e₁, ← e₂]
  exact shaped_first t₁ t₂ s₁ s₂

/-! ## The loop builds a chain -/

theorem follow_shaped {objs : List ObjectView} (hf : FunctionalObjs objs) :
    ∀ (n : Nat) (last : ObjectView) (h : Did) (t : List Did),
      Shaped objs (h :: t) → lookup objs h = some last → (h :: t).Nodup →
      Shaped objs (follow objs n last (h :: t)) ∧
      (follow objs n last (h :: t)).getLast? = (h :: t).getLast? ∧
      (follow objs n last (h :: t)).Nodup
  | 0, _, _, _, s, _, nd => ⟨s, rfl, nd⟩
  | n + 1, last, h, t, s, hl, nd => by
    have hld : last.did = some h := (lookup_some hl).2
    simp only [follow, hld]
    cases hs : successor last (naming objs h) with
    | none => exact ⟨s, rfl, nd⟩
    | some next =>
      simp only
      by_cases hin : next ∈ h :: t
      · rw [ite_eq_left_of_eq_true _ _ (eq_true hin)]; exact ⟨s, rfl, nd⟩
      · rw [ite_eq_right_of_eq_false _ _ (eq_false hin)]
        cases hn : lookup objs next with
        | none => exact ⟨s, rfl, nd⟩
        | some o =>
          simp only
          obtain ⟨c, nm, v, hc, hcd, hcont, hod, _⟩ := successor_names_original hs
          obtain ⟨x, hx, hxc⟩ := List.mem_map.mp hc
          have hxn := (List.mem_filter.mp hx)
          have hxd : x.did = some next := by rw [← hcd, ← hxc]; rfl
          have ho : o = x := by
            obtain ⟨ho, hod'⟩ := lookup_some hn
            exact hf o x ho hxn.1 (by rw [hod', hxd]) (by rw [hod']; rfl)
          subst ho
          have hcont' : o.continues = some (h, v) := by
            have : o.continues = some (nm, v) := by rw [← hcont, ← hxc]; rfl
            rw [hld] at hod; injection hod with e; rw [this, e]
          have s' : Shaped objs (next :: h :: t) := Shaped.step s hl hs hn hcont'
          obtain ⟨r1, r2, r3⟩ := follow_shaped hf n o next (h :: t) s' hn (List.nodup_cons.mpr ⟨hin, nd⟩)
          exact ⟨r1, by rw [r2, List.getLast?_cons_cons], r3⟩

theorem mem_rootDids {objs : List ObjectView} {r : Did} :
    r ∈ rootDids objs ↔ ∃ o, o ∈ objs ∧ isRoot o = true ∧ o.did = some r := by
  simp only [rootDids, List.mem_filterMap, List.mem_filter]
  constructor
  · rintro ⟨o, ⟨ho, hr⟩, hd⟩; exact ⟨o, ho, hr, hd⟩
  · rintro ⟨o, ho, hr, hd⟩; exact ⟨o, ⟨ho, hr⟩, hd⟩

/-- Each chain begins at its root, names each member once, and is a line of
successors. -/
theorem chainFrom_shaped {objs : List ObjectView} (hf : FunctionalObjs objs) {r : Did} (hr : r ∈ rootDids objs) :
    Shaped objs (chainFrom objs r).reverse ∧ (chainFrom objs r).head? = some r ∧ (chainFrom objs r).Nodup := by
  obtain ⟨o, ho, hroot, hd⟩ := mem_rootDids.mp hr
  have hl := lookup_of_mem hf ho hd
  have hc : o.continues = none := by
    simp only [isRoot, Bool.and_eq_true, Option.isNone_iff_eq_none] at hroot; exact hroot.1.2
  obtain ⟨s, e, nd⟩ := follow_shaped hf objs.length o r [] (Shaped.root hl hc) hl (List.nodup_cons.mpr ⟨by simp, List.nodup_nil⟩)
  simp only [chainFrom, hl, List.reverse_reverse]
  refine ⟨s, ?_, (List.reverse_perm _).nodup_iff.mpr nd⟩
  rw [List.head?_reverse, e]; rfl

/-! ## Theorem 2 for chains: every chain is a line, and chains never share an object -/

theorem chain_shaped {objs : List ObjectView} (hf : FunctionalObjs objs) {ch : List Did} (h : ch ∈ chainsOf objs) :
    ∃ r, r ∈ rootDids objs ∧ ch = chainFrom objs r ∧ Shaped objs ch.reverse ∧ ch.head? = some r ∧ ch.Nodup := by
  obtain ⟨r, hr, e⟩ := List.mem_map.mp h
  subst e
  exact ⟨r, hr, rfl, chainFrom_shaped hf hr⟩

/-- Two chains with an object in common are the same chain. -/
theorem chains_disjoint {objs : List ObjectView} (hf : FunctionalObjs objs) {ch₁ ch₂ : List Did}
    (h₁ : ch₁ ∈ chainsOf objs) (h₂ : ch₂ ∈ chainsOf objs) {d : Did} (hd₁ : d ∈ ch₁) (hd₂ : d ∈ ch₂) : ch₁ = ch₂ := by
  obtain ⟨r₁, _, e₁, s₁, f₁, _⟩ := chain_shaped hf h₁
  obtain ⟨r₂, _, e₂, s₂, f₂, _⟩ := chain_shaped hf h₂
  have := shaped_same_first s₁ s₂ (List.mem_reverse.mpr hd₁) (List.mem_reverse.mpr hd₂)
  rw [List.getLast?_reverse, List.getLast?_reverse, f₁, f₂] at this
  injection this with e
  rw [e₁, e₂, e]

/-! ## Theorem 4 for chains: the result depends only on the objects given -/

theorem follow_congr {objs₁ objs₂ : List ObjectView}
    (hl : ∀ d, lookup objs₁ d = lookup objs₂ d)
    (hs : ∀ o d, successor o (naming objs₁ d) = successor o (naming objs₂ d)) :
    ∀ n last acc, follow objs₁ n last acc = follow objs₂ n last acc
  | 0, _, _ => rfl
  | n + 1, last, acc => by
    simp only [follow, hs, hl]
    split
    · rfl
    · split
      · rfl
      · split
        · rfl
        · split
          · rfl
          · exact follow_congr hl hs n _ _

theorem chainFrom_perm {objs₁ objs₂ : List ObjectView} (hf : FunctionalObjs objs₁) (hp : objs₁.Perm objs₂) (r : Did) :
    chainFrom objs₁ r = chainFrom objs₂ r := by
  have hl := lookup_perm hf hp
  simp only [chainFrom, hl, hp.length_eq, follow_congr hl (successor_naming_perm hp)]

theorem mem_chainsOf_perm {objs₁ objs₂ : List ObjectView} (hf : FunctionalObjs objs₁) (hp : objs₁.Perm objs₂)
    (ch : List Did) : ch ∈ chainsOf objs₁ ↔ ch ∈ chainsOf objs₂ := by
  have hr : ∀ r, r ∈ rootDids objs₁ ↔ r ∈ rootDids objs₂ := fun r => by
    rw [mem_rootDids, mem_rootDids]
    exact ⟨fun ⟨o, ho, h1, h2⟩ => ⟨o, hp.mem_iff.mp ho, h1, h2⟩, fun ⟨o, ho, h1, h2⟩ => ⟨o, hp.mem_iff.mpr ho, h1, h2⟩⟩
  simp only [chainsOf, List.mem_map, chainFrom_perm hf hp]
  exact ⟨fun ⟨r, h1, h2⟩ => ⟨r, (hr r).mp h1, h2⟩, fun ⟨r, h1, h2⟩ => ⟨r, (hr r).mpr h1, h2⟩⟩

theorem find?_congr {α : Type} {p : α → Bool} {l₁ l₂ : List α} (h : ∀ x, x ∈ l₁ ↔ x ∈ l₂)
    (u : ∀ x y, x ∈ l₁ → y ∈ l₁ → p x = true → p y = true → x = y) : l₁.find? p = l₂.find? p := by
  cases h₁ : l₁.find? p with
  | none =>
    cases h₂ : l₂.find? p with
    | none => rfl
    | some y =>
      rw [List.find?_eq_none] at h₁
      exact absurd (List.find?_some h₂) (h₁ y ((h y).mpr (List.mem_of_find?_eq_some h₂)))
  | some x =>
    have hx := List.mem_of_find?_eq_some h₁
    have px := List.find?_some h₁
    cases h₂ : l₂.find? p with
    | none =>
      rw [List.find?_eq_none] at h₂
      exact absurd px (h₂ x ((h x).mp hx))
    | some y =>
      rw [u x y hx ((h y).mpr (List.mem_of_find?_eq_some h₂)) px (List.find?_some h₂)]

theorem any_congr {α : Type} {p : α → Bool} {l₁ l₂ : List α} (h : ∀ x, x ∈ l₁ ↔ x ∈ l₂) :
    l₁.any p = l₂.any p := by
  cases h₁ : l₁.any p <;> cases h₂ : l₂.any p <;> try rfl
  · obtain ⟨x, hx, px⟩ := List.any_eq_true.mp h₂
    rw [List.any_eq_false] at h₁
    exact absurd px (h₁ x ((h x).mpr hx))
  · obtain ⟨x, hx, px⟩ := List.any_eq_true.mp h₁
    rw [List.any_eq_false] at h₂
    exact absurd px (h₂ x ((h x).mp hx))

/-- What `chains` gives each object depends only on the objects given, not on
the order they are given in. -/
theorem outcome_perm {objs₁ objs₂ : List ObjectView} (hf : FunctionalObjs objs₁) (hp : objs₁.Perm objs₂) (d : Did) :
    outcome objs₁ d = outcome objs₂ d := by
  have hm := mem_chainsOf_perm hf hp
  have hfind : (chainsOf objs₁).find? (fun ch => decide (d ∈ ch)) = (chainsOf objs₂).find? (fun ch => decide (d ∈ ch)) :=
    find?_congr hm fun x y hx hy px py => chains_disjoint hf hx hy (by simpa using px) (by simpa using py)
  have hl : lookup objs₁ = lookup objs₂ := funext (lookup_perm hf hp)
  have hany : ∀ n, (chainsOf objs₁).any (fun ch => decide (n ∈ ch)) = (chainsOf objs₂).any (fun ch => decide (n ∈ ch)) :=
    fun _ => any_congr hm
  simp only [outcome, hl, hfind, hany]

/-- An object in a chain is a member of the chain it is given, which is one of
the chains `chains` builds and names each object once. -/
theorem outcome_chainsOf_members {objs : List ObjectView} (hf : FunctionalObjs objs) {d : Did} {ch : List Did}
    (h : outcome objs d = some (.chain ch)) : ch ∈ chainsOf objs ∧ d ∈ ch ∧ ch.Nodup := by
  simp only [outcome] at h
  split at h
  · simp at h
  · split at h
    · rename_i _ _ ch' hch
      injection h with h; injection h with h; subst h
      have hm := List.mem_of_find?_eq_some hch
      obtain ⟨_, _, _, _, _, nd⟩ := chain_shaped hf hm
      exact ⟨hm, by simpa using List.find?_some hch, nd⟩
    · split at h
      · simp at h
      · split at h
        · simp at h
        · split at h <;> simp at h

end Memeplex
