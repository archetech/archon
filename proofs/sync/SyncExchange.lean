import SyncHeads

set_option warningAsError true

namespace Archon.Sync

/-- What a node holds. `dids` lists the DIDs that have a head, which are the
DIDs `exportBatch` exports (at least one operation that is not `local`);
`history` gives each one's accepted history, newest first; `evidence` is every
operation the node holds, accepted or not (its candidate journal). -/
structure Node where
  dids : List Nat
  history : Nat → List Op
  evidence : List Op

/-- The head the node reports for a DID (`GET /api/v1/sync/heads`). -/
def head (n : Node) (d : Nat) : Option Nat :=
  if d ∈ n.dids then headOf (n.history d) else none

/-- A node's accepted histories are chains that it holds, and it has no history
for a DID without a head. -/
structure WellFormed (n : Node) : Prop where
  chain : ∀ d, d ∈ n.dids → Chain (n.history d)
  held : ∀ d, d ∈ n.dids → ∀ o, o ∈ n.history d → o ∈ n.evidence
  absent : ∀ d, d ∉ n.dids → n.history d = []

/-- The bucket rules of one exchange, which the requester's bucket count fixes:
the bucket of a DID, the SHA-256 digest of a bucket's entries, the 16 bytes of a
digest that `sync` carries, and the root of the bucket digests. A bucket's
entries are given as a function from DID to head; the code hashes them sorted,
so the digest depends only on that function. The root also hashes the number of
DIDs, which the entries already determine. -/
structure Hashing where
  bucket : Nat → Nat
  digest : (Nat → Option Nat) → Nat
  trunc : Nat → Nat
  root : (Nat → Nat) → Nat

/-- The entries of one bucket: each DID in it with its head. -/
def contents (H : Hashing) (n : Node) (b : Nat) : Nat → Option Nat :=
  fun d => if H.bucket d = b then head n d else none

/-- A bucket's digest as `sync` sends it. -/
def sent (H : Hashing) (n : Node) (b : Nat) : Nat := H.trunc (H.digest (contents H n b))

/-- The root a node computes. -/
def rootOf (H : Hashing) (n : Node) : Nat := H.root (fun b => H.digest (contents H n b))

/-- The hashes do not collide on the two nodes' buckets: equal sent digests come
from equal entries, and equal roots from equal buckets. This is the collision
resistance of SHA-256, truncated to 128 bits for the sent digests. -/
structure NoCollision (H : Hashing) (R S : Node) : Prop where
  bucket : ∀ b, sent H R b = sent H S b → contents H R b = contents H S b
  root : rootOf H R = rootOf H S → ∀ b, contents H R b = contents H S b

/-- What the answering node `S` lists to the requester `R` (`digests`): its DIDs
in the buckets whose sent digests differ, with their heads. -/
def listing (H : Hashing) (R S : Node) : List (Nat × Nat) :=
  S.dids.filterMap fun d =>
    match head S d with
    | some h => if sent H R (H.bucket d) = sent H S (H.bucket d) then none else some (d, h)
    | none => none

/-- What `R` asks for (`want`): the listed DIDs whose head differs from its own
or that it lacks. -/
def wants (H : Hashing) (R S : Node) : List Nat :=
  (listing H R S).filterMap fun e => if head R e.1 = some e.2 then none else some e.1

/-- Every operation `S` sends in answer to `R`'s `sync`. With a summary `S` can
use, nothing when the roots are equal and otherwise the accepted histories of
the DIDs `R` asks for; without one, a full export of every accepted history.
`later` is `S` as it stands when it reads the histories it sends, which is `S`
itself when nothing changes during the exchange. -/
def answer (H : Hashing) (R S later : Node) (summary : Bool) : List Op :=
  if summary then
    if rootOf H R = rootOf H S then [] else (wants H R S).flatMap later.history
  else later.dids.flatMap later.history

/-- What `R` then holds: its evidence and every operation that reached it. -/
def receive (R : Node) (received : List Op) : List Op := R.evidence ++ received

theorem head_some {n : Node} {d h : Nat} (e : head n d = some h) :
    d ∈ n.dids ∧ headOf (n.history d) = some h := by
  unfold head at e
  by_cases m : d ∈ n.dids
  · simp only [m, ↓reduceIte] at e; exact ⟨m, e⟩
  · simp only [m, ↓reduceIte] at e; cases e

/-- A DID `R` asks for is one `S` holds with a head that `R` does not have. -/
theorem wants_sound {H : Hashing} {R S : Node} {d : Nat} (w : d ∈ wants H R S) :
    ∃ h, head S d = some h ∧ head R d ≠ some h := by
  unfold wants at w
  obtain ⟨⟨d', h⟩, hl, hw⟩ := List.mem_filterMap.mp w
  have hne : head R d' ≠ some h := by
    intro e
    simp [e] at hw
  have hd : d' = d := by simpa [hne] using hw
  subst hd
  unfold listing at hl
  obtain ⟨d'', _, hm⟩ := List.mem_filterMap.mp hl
  cases hsd : head S d'' with
  | none => simp [hsd] at hm
  | some h' =>
    by_cases e : sent H R (H.bucket d'') = sent H S (H.bucket d'')
    · simp [hsd, e] at hm
    · simp only [hsd, e, ↓reduceIte, Option.some.injEq, Prod.mk.injEq] at hm
      obtain ⟨rfl, rfl⟩ := hm
      exact ⟨h', hsd, hne⟩

/-- Without collisions, `R` asks for every DID that `S` holds with a head that
`R` does not have. -/
theorem wants_complete {H : Hashing} {R S : Node} (nc : NoCollision H R S) {d h : Nat}
    (hs : head S d = some h) (hr : head R d ≠ some h) : d ∈ wants H R S := by
  have differ : sent H R (H.bucket d) ≠ sent H S (H.bucket d) := by
    intro same
    have := congrFun (nc.bucket _ same) d
    simp only [contents, ↓reduceIte] at this
    exact hr (this.trans hs)
  unfold wants listing
  simp only [List.mem_filterMap]
  refine ⟨(d, h), ?_, ?_⟩
  · refine ⟨d, (head_some hs).1, ?_⟩
    simp [hs, differ]
  · simp [hr]

/-- The DIDs `R` asks for are exactly those `S` holds with a head that `R` does
not have. -/
theorem wants_exact {H : Hashing} {R S : Node} (nc : NoCollision H R S) (d : Nat) :
    d ∈ wants H R S ↔ ∃ h, head S d = some h ∧ head R d ≠ some h :=
  ⟨wants_sound, fun ⟨_, hs, hr⟩ => wants_complete nc hs hr⟩

/-- Equal roots mean equal heads. -/
theorem root_equal_heads {H : Hashing} {R S : Node} (nc : NoCollision H R S)
    (same : rootOf H R = rootOf H S) (d : Nat) : head R d = head S d := by
  have := congrFun (nc.root same (H.bucket d)) d
  simpa [contents] using this

/-- Equal heads give equal roots, with no assumption on the hashes. -/
theorem equal_heads_root (H : Hashing) {R S : Node} (same : ∀ d, head R d = head S d) :
    rootOf H R = rootOf H S := by
  have : (fun b => H.digest (contents H R b)) = (fun b => H.digest (contents H S b)) := by
    funext b
    have : contents H R b = contents H S b := by
      funext d
      simp [contents, same d]
    rw [this]
  simp only [rootOf, this]

/-- Nodes with equal heads send each other nothing (`sync-done`). -/
theorem equal_heads_nothing_sent (H : Hashing) {R S : Node} (later : Node)
    (same : ∀ d, head R d = head S d) : answer H R S later true = [] := by
  simp [answer, equal_heads_root H same]

/-- Two well-formed nodes that report the same head for a DID hold the same
accepted history of it. -/
theorem same_head_same_history {R S : Node} (wr : WellFormed R) (ws : WellFormed S)
    {d h : Nat} (inj : CidInjective (R.history d ++ S.history d))
    (hr : head R d = some h) (hs : head S d = some h) : R.history d = S.history d := by
  obtain ⟨mr, er⟩ := head_some hr
  obtain ⟨ms, es⟩ := head_some hs
  exact chain_head_determines (wr.chain d mr) (ws.chain d ms) inj (er.trans es.symm)

/-- **One complete exchange.** When nothing changes during the exchange and every
message arrives, `R` ends holding every operation of every accepted history `S`
held when it answered: through the full export, through `want` for a DID whose
head differed, or because `R` already held the same history. -/
theorem exchange_complete {H : Hashing} {R S : Node} (wr : WellFormed R) (ws : WellFormed S)
    (nc : NoCollision H R S) (inj : ∀ d, CidInjective (R.history d ++ S.history d))
    (summary : Bool) :
    ∀ d, d ∈ S.dids → ∀ o, o ∈ S.history d → o ∈ receive R (answer H R S S summary) := by
  intro d md o mo
  have hsome : head S d = headOf (S.history d) := by simp [head, md]
  obtain ⟨h, hh⟩ : ∃ h, headOf (S.history d) = some h := by
    cases e : S.history d with
    | nil => exact absurd e (chain_nonempty (ws.chain d md))
    | cons x _ => exact ⟨x.cid, by simp [headOf]⟩
  have hs : head S d = some h := hsome.trans hh
  -- R already holds the same history.
  have held_here : head R d = some h → o ∈ receive R (answer H R S S summary) := by
    intro hr
    have eq := same_head_same_history wr ws (inj d) hr hs
    have mr := (head_some hr).1
    exact List.mem_append.mpr (Or.inl (wr.held d mr o (eq ▸ mo)))
  cases summary with
  | false =>
    apply List.mem_append.mpr; right
    simp only [answer, Bool.false_eq_true, ↓reduceIte]
    exact List.mem_flatMap.mpr ⟨d, md, mo⟩
  | true =>
    by_cases rr : rootOf H R = rootOf H S
    · exact held_here ((root_equal_heads nc rr d).trans hs)
    · by_cases hr : head R d = some h
      · exact held_here hr
      · apply List.mem_append.mpr; right
        simp only [answer, ↓reduceIte, rr, ↓reduceIte]
        exact List.mem_flatMap.mpr ⟨d, wants_complete nc hs hr, mo⟩

/-- Whatever arrives, nothing `R` held is lost. A connection that drops, a write
that does not drain in time, or a queue past its limit delivers part of the
answer, possibly none of it. -/
theorem exchange_monotone (R : Node) (received : List Op) :
    ∀ o, o ∈ R.evidence → o ∈ receive R received :=
  fun _ m => List.mem_append.mpr (Or.inl m)

/-- Whatever arrives is part of an accepted history of the answering node as it
stood when it read it. Nothing else is ever sent: not its rejected or deferred
candidates, not a losing sibling, and no receipt. -/
theorem exchange_only_accepted {H : Hashing} {R S later : Node} (wl : WellFormed later)
    (summary : Bool) (received : List Op)
    (part : ∀ o, o ∈ received → o ∈ answer H R S later summary) :
    ∀ o, o ∈ received → ∃ d, d ∈ later.dids ∧ o ∈ later.history d := by
  intro o mo
  have ma := part o mo
  unfold answer at ma
  cases summary with
  | false =>
    simp only [Bool.false_eq_true, ↓reduceIte] at ma
    exact List.mem_flatMap.mp ma
  | true =>
    simp only [↓reduceIte] at ma
    split at ma
    · cases ma
    · obtain ⟨d, _, md⟩ := List.mem_flatMap.mp ma
      by_cases hd : d ∈ later.dids
      · exact ⟨d, hd, md⟩
      · rw [wl.absent d hd] at md; cases md

/-- **Changes during the exchange.** When every message arrives, `R` holds the
accepted history of each DID it asked for, as `S` stood when it answered that
request, whatever happened to `S`'s histories after it listed its heads. -/
theorem answered_held {H : Hashing} {R S later : Node}
    (differ : rootOf H R ≠ rootOf H S) :
    ∀ d, d ∈ wants H R S → ∀ o, o ∈ later.history d → o ∈ receive R (answer H R S later true) := by
  intro d md o mo
  apply List.mem_append.mpr; right
  simp only [answer, ↓reduceIte, differ, ↓reduceIte]
  exact List.mem_flatMap.mpr ⟨d, md, mo⟩

/-- **One connection.** Each node sends `sync` when the connection opens, so two
exchanges run, one in each direction, each with the requester's bucket count.
When nothing changes until both have finished and every message arrives, each
node ends holding every operation of every accepted history the other held. -/
theorem static_round_complete {H₁ H₂ : Hashing} {A B : Node} (wa : WellFormed A) (wb : WellFormed B)
    (nc₁ : NoCollision H₁ A B) (nc₂ : NoCollision H₂ B A)
    (inj : ∀ d, CidInjective (A.history d ++ B.history d)) (sa sb : Bool) :
    (∀ d, d ∈ B.dids → ∀ o, o ∈ B.history d → o ∈ receive A (answer H₁ A B B sa)) ∧
    (∀ d, d ∈ A.dids → ∀ o, o ∈ A.history d → o ∈ receive B (answer H₂ B A A sb)) := by
  refine ⟨exchange_complete wa wb nc₁ inj sa, exchange_complete wb wa nc₂ ?_ sb⟩
  intro d
  apply cidInjective_sub (inj d)
  intro x hx
  rcases List.mem_append.mp hx with h | h
  · exact List.mem_append.mpr (Or.inr h)
  · exact List.mem_append.mpr (Or.inl h)

end Archon.Sync
