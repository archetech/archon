/-
The successor rule of `packages/memeplex/src/chain.ts`: which continuation of
an object counts (`standing`) and which counting continuation is the object's
successor (`successor`).

The model reads an object as `chain.ts` reads it. Each field is what the
TypeScript reads from the object's versions and from the publication
`attribute` derives from them:

* `did`: `publication.did`, the DID of the creation.
* `continues`: `continuesOf(versions)`, the object and version the raw
  creation names, with the version interned as a number (only equality of
  versions is read).
* `identity`: the creation's `author`, `kind` and `target`, interned so that
  two objects have the same number exactly when `equal` holds for the two.
* `registry`: the creation's registry, interned the same way.
* `current`: whether `publication.current` is defined.
* `versions`: for each entry of `publication.versions`, its `opid` (interned),
  whether it is a deletion, and its position when it is attributed.

Attribution itself is not modelled here: the outcome `attribute` gives each
version is an input, as it is to `chains` and `successor`.
-/
import Positions
import Dids

set_option warningAsError true

namespace Memeplex

/-- `Unchained` in chain.ts. -/
inductive Unchained
  | original
  | version
  | identity
  | registry
  | position
  | notSuccessor
deriving DecidableEq, Repr

structure VersionView where
  opid : Option Nat
  /-- The position of an attributed version; `none` for any other outcome. -/
  attributed : Option Position
  delete : Bool
deriving DecidableEq, Repr

structure ObjectView where
  did : Option Did
  continues : Option (Did × Nat)
  identity : Nat
  registry : Nat
  current : Bool
  versions : List VersionView
deriving DecidableEq, Repr

/-- What the successor rule reads of a continuation: its creation alone. -/
structure Creation where
  did : Option Did
  continues : Option (Did × Nat)
  identity : Nat
  registry : Nat
  /-- `publication.versions[0]`, the creation's outcome. -/
  start : Option VersionView
deriving DecidableEq, Repr

def ObjectView.creation (o : ObjectView) : Creation :=
  ⟨o.did, o.continues, o.identity, o.registry, o.versions.head?⟩

/-- The position of an attributed creation: `createdAt` in chain.ts. -/
def Creation.created (c : Creation) : Option Position :=
  c.start.bind (·.attributed)

/-- `standing(original, continuation)` in chain.ts: why a continuation does not
count against the object it names, or `none` when it counts. -/
def standing (original : Option ObjectView) (c : Creation) : Option Unchained :=
  match c.continues, c.created with
  | some (named, version), some start =>
    match original with
    | none => some .original
    | some o =>
      if !o.current || !decide (o.did = some named) then some .original else
      match o.versions.find? (fun v => decide (v.opid = some version)) with
      | some ⟨_, some at_, false⟩ =>
        if !decide (o.identity = c.identity) then some .identity
        else if !decide (o.registry = c.registry) then some .registry
        else if !precedes at_ start then some .position
        else none
      | _ => some .version
  | _, _ => some .original

/-- A continuation that counts against `o`: it has a DID and `standing` finds
nothing wrong with it. -/
def counts (o : ObjectView) (c : Creation) : Bool :=
  c.did.isSome && (standing (some o) c).isNone

/-- Whether one creation is anchored before another. -/
def before (x y : Creation) : Bool :=
  match x.created, y.created with
  | some p, some q => precedes p q
  | _, _ => false

theorem before_irrefl (c : Creation) : before c c = false := by
  unfold before
  cases c.created <;> simp [precedes_irrefl]

theorem before_trans {x y z : Creation} (h1 : before x y = true) (h2 : before y z = true) :
    before x z = true := by
  unfold before at *
  cases hx : x.created <;> cases hy : y.created <;> cases hz : z.created <;>
    simp only [hx, hy, hz] at h1 h2 ⊢ <;>
    first | exact precedes_trans h1 h2 | simp at h1 | simp at h2

/-- The continuations that count and that no counting continuation precedes. -/
def earliest (o : ObjectView) (cs : List Creation) : List Creation :=
  (cs.filter (counts o)).filter (fun c => !(cs.filter (counts o)).any (fun x => before x c))

def successorOf (o : ObjectView) (cs : List Creation) : Option Did :=
  minDid ((earliest o cs).filterMap (·.did))

/-- `successor(original, continuations)` in chain.ts. -/
def successor (o : ObjectView) (cs : List ObjectView) : Option Did :=
  successorOf o (cs.map ObjectView.creation)

/-! ## Membership -/

theorem mem_earliest {o : ObjectView} {cs : List Creation} {c : Creation} :
    c ∈ earliest o cs ↔ c ∈ cs ∧ counts o c = true ∧ ∀ x, x ∈ cs → counts o x = true → before x c = false := by
  simp only [earliest, List.mem_filter, Bool.not_eq_true', List.any_eq_false, Bool.not_eq_true]
  constructor
  · rintro ⟨⟨hc, hk⟩, hmin⟩
    exact ⟨hc, hk, fun x hx hxk => hmin x ⟨hx, hxk⟩⟩
  · rintro ⟨hc, hk, hmin⟩
    exact ⟨⟨hc, hk⟩, fun x ⟨hx, hxk⟩ => hmin x hx hxk⟩

theorem mem_earliest_dids {o : ObjectView} {cs : List Creation} {d : Did} :
    d ∈ (earliest o cs).filterMap (·.did) ↔ ∃ c, c ∈ earliest o cs ∧ c.did = some d := by
  simp [List.mem_filterMap]

theorem earliest_congr {o : ObjectView} {cs₁ cs₂ : List Creation} (h : ∀ c, c ∈ cs₁ ↔ c ∈ cs₂) (c : Creation) :
    c ∈ earliest o cs₁ ↔ c ∈ earliest o cs₂ := by
  rw [mem_earliest, mem_earliest, h c]
  constructor
  · rintro ⟨hc, hk, hmin⟩; exact ⟨hc, hk, fun x hx => hmin x ((h x).mpr hx)⟩
  · rintro ⟨hc, hk, hmin⟩; exact ⟨hc, hk, fun x hx => hmin x ((h x).mp hx)⟩

/-- The successor depends only on which creations are given, not on their
order or how often each is given. -/
theorem successorOf_congr {o : ObjectView} {cs₁ cs₂ : List Creation} (h : ∀ c, c ∈ cs₁ ↔ c ∈ cs₂) :
    successorOf o cs₁ = successorOf o cs₂ := by
  unfold successorOf
  apply minDid_congr
  intro d
  rw [mem_earliest_dids, mem_earliest_dids]
  constructor
  · rintro ⟨c, hc, hd⟩; exact ⟨c, (earliest_congr h c).mp hc, hd⟩
  · rintro ⟨c, hc, hd⟩; exact ⟨c, (earliest_congr h c).mpr hc, hd⟩

/-! ## Theorem 3 and 4: the choice reads only the set of creations -/

/-- The successor depends only on the set of the continuations' creations: not on
the order the continuations are given in, not on repeats, and not on anything
after a continuation's creation (its later versions, a withdrawal, later
versions that are not attributed, or `current`). -/
theorem successor_creations {o : ObjectView} {cs₁ cs₂ : List ObjectView}
    (h : ∀ c, c ∈ cs₁.map ObjectView.creation ↔ c ∈ cs₂.map ObjectView.creation) :
    successor o cs₁ = successor o cs₂ :=
  successorOf_congr h

theorem successor_perm {o : ObjectView} {cs₁ cs₂ : List ObjectView} (h : cs₁.Perm cs₂) :
    successor o cs₁ = successor o cs₂ :=
  successor_creations (fun _ => (h.map _).mem_iff)

/-- Appending versions to a continuation, or changing whether it has a current
version, leaves the successor as it was. -/
theorem successor_later_versions {o c : ObjectView} {cs : List ObjectView} (more : List VersionView)
    (current : Bool) (h : c.versions ≠ []) :
    successor o ({ c with versions := c.versions ++ more, current := current } :: cs) = successor o (c :: cs) := by
  apply successor_creations
  intro x
  have e : ObjectView.creation { c with versions := c.versions ++ more, current := current } = c.creation := by
    cases hv : c.versions with
    | nil => exact absurd hv h
    | cons v vs => simp [ObjectView.creation, hv]
  simp only [List.map_cons, e]

/-! ## Theorem 2: one successor, and a continuation succeeds one object -/

/-- `counts` holds only for a continuation with an attributed creation that
names `o`, which is part of a publication. -/
theorem counts_spec {o : ObjectView} {c : Creation} (h : counts o c = true) :
    ∃ d n v p, c.did = some d ∧ c.continues = some (n, v) ∧ c.created = some p ∧
      o.current = true ∧ o.did = some n := by
  simp only [counts, Bool.and_eq_true, Option.isSome_iff_exists, Option.isNone_iff_eq_none] at h
  obtain ⟨⟨d, hd⟩, hs⟩ := h
  unfold standing at hs
  split at hs
  · rename_i named version start hcont hcreated
    simp only at hs
    split at hs
    · simp at hs
    · rename_i hcur
      simp only [Bool.or_eq_true, Bool.not_eq_true', decide_eq_false_iff_not, not_or,
        Bool.not_eq_false] at hcur
      exact ⟨d, named, version, start, hd, hcont, hcreated, by simpa using hcur.1, Decidable.of_not_not hcur.2⟩
  · simp at hs

theorem successorOf_spec {o : ObjectView} {cs : List Creation} {d : Did} :
    successorOf o cs = some d ↔
      (∃ c, c ∈ earliest o cs ∧ c.did = some d) ∧
      ∀ c e, c ∈ earliest o cs → c.did = some e → didLt e d = false := by
  unfold successorOf
  rw [minDid_eq_some, mem_earliest_dids]
  constructor
  · rintro ⟨h1, h2⟩
    exact ⟨h1, fun c e hc hd => h2 e (mem_earliest_dids.mpr ⟨c, hc, hd⟩)⟩
  · rintro ⟨h1, h2⟩
    refine ⟨h1, fun e he => ?_⟩
    obtain ⟨c, hc, hd⟩ := mem_earliest_dids.mp he
    exact h2 c e hc hd

/-- The successor is a continuation given that counts, names `o`, and was
created at the earliest position: nothing that counts precedes it. -/
theorem successor_names_original {o : ObjectView} {cs : List Creation} {d : Did}
    (h : successorOf o cs = some d) :
    ∃ c n v, c ∈ cs ∧ c.did = some d ∧ c.continues = some (n, v) ∧ o.did = some n ∧
      counts o c = true ∧ ∀ x, x ∈ cs → counts o x = true → before x c = false := by
  obtain ⟨⟨c, hc, hd⟩, _⟩ := successorOf_spec.mp h
  obtain ⟨hcs, hk, hmin⟩ := mem_earliest.mp hc
  obtain ⟨_, n, v, _, _, hcont, _, _, hod⟩ := counts_spec hk
  exact ⟨c, n, v, hcs, hd, hcont, hod, hk, hmin⟩

/-- Of the continuations that count and that nothing precedes, the successor
has the lowest DID. -/
theorem successor_lowest {o : ObjectView} {cs : List Creation} {d : Did} {c : Creation} {e : Did}
    (h : successorOf o cs = some d) (hc : c ∈ earliest o cs) (he : c.did = some e) :
    didLt e d = false :=
  (successorOf_spec.mp h).2 c e hc he

/-- One DID per object: two creations with one DID are the same creation. -/
def Functional (cs : List Creation) : Prop :=
  ∀ x y, x ∈ cs → y ∈ cs → x.did = y.did → x.did.isSome = true → x = y

/-- A continuation is the successor of at most one object. With one creation
per DID, two objects with the same successor are the same object (have the same
DID), so publications never merge, and since `successor` is a function no
object has two successors: a chain is a line. -/
theorem successor_unique_original {o₁ o₂ : ObjectView} {cs₁ cs₂ : List Creation} {d : Did}
    (hf : Functional (cs₁ ++ cs₂)) (h₁ : successorOf o₁ cs₁ = some d) (h₂ : successorOf o₂ cs₂ = some d) :
    o₁.did = o₂.did := by
  obtain ⟨c₁, n₁, v₁, hc₁, hd₁, hn₁, ho₁, _⟩ := successor_names_original h₁
  obtain ⟨c₂, n₂, v₂, hc₂, hd₂, hn₂, ho₂, _⟩ := successor_names_original h₂
  have e : c₁ = c₂ := hf c₁ c₂ (List.mem_append_left _ hc₁) (List.mem_append_right _ hc₂)
    (by rw [hd₁, hd₂]) (by rw [hd₁]; rfl)
  subst e
  rw [hn₁] at hn₂
  injection hn₂ with hn
  injection hn with hn
  rw [ho₁, ho₂, hn]

/-- An object has a successor exactly when some continuation counts: of a
finite set of counting continuations, some are always earliest. -/
theorem successor_isSome {o : ObjectView} {cs : List Creation} :
    (successorOf o cs).isSome = true ↔ ∃ c, c ∈ cs ∧ counts o c = true := by
  constructor
  · intro h
    obtain ⟨d, hd⟩ := Option.isSome_iff_exists.mp h
    obtain ⟨c, _, _, hc, _, _, _, hk, _⟩ := successor_names_original hd
    exact ⟨c, hc, hk⟩
  · rintro ⟨c, hc, hk⟩
    have ne : cs.filter (counts o) ≠ [] := by
      intro e
      have : c ∈ cs.filter (counts o) := List.mem_filter.mpr ⟨hc, hk⟩
      rw [e] at this; simp at this
    obtain ⟨m, hm, hmin⟩ := exists_minimal before before_irrefl (fun _ _ _ => before_trans) _ ne
    have hm' := List.mem_filter.mp hm
    have hme : m ∈ earliest o cs :=
      mem_earliest.mpr ⟨hm'.1, hm'.2, fun x hx hxk => hmin x (List.mem_filter.mpr ⟨hx, hxk⟩)⟩
    obtain ⟨dm, _, _, _, hdm, _⟩ := counts_spec hm'.2
    cases hs : successorOf o cs with
    | some _ => rfl
    | none =>
      unfold successorOf at hs
      rw [minDid_none] at hs
      have : dm ∈ (earliest o cs).filterMap (·.did) := mem_earliest_dids.mpr ⟨m, hme, hdm⟩
      rw [hs] at this; simp at this

/-! ## Theorem 5: when the choice is final -/

/-- Adding continuations never changes the successor when each one added that
counts is not anchored before the successor's creation and either comes after
it or has a higher DID. In particular, continuations anchored after the
successor's creation never change it (`successor_final_after`). -/
theorem successor_stable {o : ObjectView} {cs extra : List Creation} {d : Did} {c : Creation}
    (h : successorOf o cs = some d) (hc : c ∈ earliest o cs) (hcd : c.did = some d)
    (hextra : ∀ e, e ∈ extra → counts o e = true →
      before e c = false ∧ (before c e = true ∨ ∃ ed, e.did = some ed ∧ didLt d ed = true)) :
    successorOf o (cs ++ extra) = some d := by
  obtain ⟨hcs, hck, hcmin⟩ := mem_earliest.mp hc
  apply successorOf_spec.mpr
  refine ⟨⟨c, ?_, hcd⟩, ?_⟩
  · refine mem_earliest.mpr ⟨List.mem_append_left _ hcs, hck, fun x hx hxk => ?_⟩
    rcases List.mem_append.mp hx with hx | hx
    · exact hcmin x hx hxk
    · exact (hextra x hx hxk).1
  · intro y e hy he
    obtain ⟨hyin, hyk, hymin⟩ := mem_earliest.mp hy
    rcases List.mem_append.mp hyin with hyin | hyin
    · have : y ∈ earliest o cs :=
        mem_earliest.mpr ⟨hyin, hyk, fun x hx hxk => hymin x (List.mem_append_left _ hx) hxk⟩
      exact successor_lowest h this he
    · rcases (hextra y hyin hyk).2 with hafter | ⟨ed, hed, hlt⟩
      · have := hymin c (List.mem_append_left _ hcs) hck
        rw [hafter] at this; exact absurd this (by decide)
      · rw [hed] at he; injection he with he; subst he
        exact didLt_asymm hlt

/-- The choice is final against every continuation anchored after the
successor's creation, whatever its DID, and against every continuation that
does not count. -/
theorem successor_final_after {o : ObjectView} {cs extra : List Creation} {d : Did} {c : Creation}
    (h : successorOf o cs = some d) (hc : c ∈ earliest o cs) (hcd : c.did = some d)
    (hextra : ∀ e, e ∈ extra → counts o e = true → before c e = true) :
    successorOf o (cs ++ extra) = some d :=
  successor_stable h hc hcd fun e he hk =>
    ⟨by have := hextra e he hk; exact Bool.eq_false_iff.mpr fun h' =>
          absurd (before_trans this h') (by rw [before_irrefl]; decide),
     Or.inl (hextra e he hk)⟩

/-- A continuation that counts and is anchored before the successor's creation
changes the choice when it arrives. -/
theorem successor_changed_by_earlier {o : ObjectView} {cs : List Creation} {d : Did} {c e : Creation}
    (hf : Functional (cs ++ [e])) (hc : c ∈ cs) (hcd : c.did = some d)
    (he : counts o e = true) (hbefore : before e c = true) :
    successorOf o (cs ++ [e]) ≠ some d := by
  intro h
  obtain ⟨⟨y, hy, hyd⟩, _⟩ := successorOf_spec.mp h
  obtain ⟨hyin, _, hymin⟩ := mem_earliest.mp hy
  have : y = c := hf y c hyin (List.mem_append_left _ hc) (by rw [hyd, hcd]) (by rw [hyd]; rfl)
  subst this
  have := hymin e (List.mem_append_right _ (List.mem_singleton_self e)) he
  rw [hbefore] at this; exact absurd this (by decide)

/-- A continuation that counts, that nothing given precedes, and whose DID is
lower than the successor's changes the choice when it arrives: a tie in the
successor's block with a lower DID. -/
theorem successor_changed_by_tie {o : ObjectView} {cs : List Creation} {d ed : Did} {e : Creation}
    (he : counts o e = true) (hed : e.did = some ed) (hlt : didLt ed d = true)
    (hmin : ∀ x, x ∈ cs → counts o x = true → before x e = false) :
    successorOf o (cs ++ [e]) ≠ some d := by
  intro h
  have hee : e ∈ earliest o (cs ++ [e]) := by
    refine mem_earliest.mpr ⟨List.mem_append_right _ (List.mem_singleton_self e), he, fun x hx hxk => ?_⟩
    rcases List.mem_append.mp hx with hx | hx
    · exact hmin x hx hxk
    · rw [List.mem_singleton] at hx; subst hx; exact before_irrefl _
  have := successor_lowest h hee hed
  rw [hlt] at this; exact absurd this (by decide)

end Memeplex
