/-
Attribution cannot be forged: a version that `attribute` reports as attributed
traces to its author (`attribution_sound`, `attribution_traces_to_author`).

The assumptions are stated as hypotheses of the theorems:

* signatures cannot be forged, so each version's `signer` is the agent whose key
  signed the operation that made it;
* versions are as the Gatekeeper resolves them, which the verifier trusts: a
  history's creation was signed by the controller it names, each later version
  by the controller of the version before it (`historySigned`), and nothing
  follows a deletion (`shaped`);
* a valid object names its author by DID (`authorsNamed`), as its schema
  requires.
-/
import Attribution
import Successors

set_option warningAsError true

namespace Memeplex

/-! ## What the Gatekeeper establishes -/

/-- Each version after the first was signed by the controller of the version
before it. -/
def chainSigned {α : Type} (signer controller : α → Option Nat) : α → List α → Bool
  | _, [] => true
  | before, v :: vs => decide (signer v = controller before) && chainSigned signer controller v vs

/-- A history as the Gatekeeper accepts it: the creation was signed by the
controller it names, and each later version by the controller of the version
before it. -/
def historySigned {α : Type} (signer controller : α → Option Nat) : List α → Bool
  | [] => true
  | c :: vs => decide (signer c = controller c) && chainSigned signer controller c vs

/-- Nothing follows a deletion. -/
def afterNoDeletion : List ObjVer → Bool
  | [] => true
  | [_] => true
  | v :: w :: vs => !v.deactivated && afterNoDeletion (w :: vs)

/-- The creation is not a deletion, and nothing follows a deletion. -/
def shaped : List ObjVer → Bool
  | [] => true
  | c :: vs => !c.deactivated && afterNoDeletion vs


/-- Every valid object names its author by DID, as the schema requires. -/
def authorsNamed (obj : List ObjVer) : Bool :=
  obj.all fun v => match v.validity, v.memeplex with
    | .valid, some m => m.author.isSome
    | _, _ => true

/-! ## Lists -/

theorem ite_yes {α : Type} {c : Prop} [Decidable c] (h : c) {a b : α} : (if c then a else b) = a := by
  simp [h]

theorem ite_no {α : Type} {c : Prop} [Decidable c] (h : ¬c) {a b : α} : (if c then a else b) = b := by
  simp [h]

theorem filter_getLast?_eq_some {α : Type} {f : α → Bool} :
    ∀ {l : List α} {s : α}, (l.filter f).getLast? = some s →
      ∃ a b, l = a ++ s :: b ∧ f s = true ∧ ∀ x ∈ b, f x = false
  | [], s, h => by simp at h
  | x :: xs, s, h => by
    cases hxs : (xs.filter f).getLast? with
    | some t =>
      have hne : xs.filter f ≠ [] := fun e => by rw [e] at hxs; simp at hxs
      have : ((x :: xs).filter f).getLast? = (xs.filter f).getLast? := by
        rw [List.filter_cons]
        split
        · rw [List.getLast?_cons, hxs]; simp
        · rfl
      rw [this, hxs] at h
      cases h
      obtain ⟨a, b, rfl, hs, hb⟩ := filter_getLast?_eq_some hxs
      exact ⟨x :: a, b, rfl, hs, hb⟩
    | none =>
      have hnil : xs.filter f = [] := List.getLast?_eq_none_iff.mp hxs
      have hall : ∀ y ∈ xs, f y = false := by
        intro y hy
        cases hfy : f y
        · rfl
        · have : y ∈ xs.filter f := List.mem_filter.mpr ⟨hy, hfy⟩
          rw [hnil] at this; simp at this
      rw [List.filter_cons, hnil] at h
      split at h
      · simp at h
        subst h
        exact ⟨[], xs, rfl, by assumption, hall⟩
      · simp at h

/-! ## The grant in force -/

/-- The versions after a grant's creation that are scope updates in an unbroken
run from it: its active history. -/
def activeRun : GrantVer → List GrantVer → List GrantVer
  | _, [] => []
  | before, v :: vs => if isScopeUpdate before v then v :: activeRun v vs else []

/-- The scopes of the versions anchored on a registry. -/
def anchoredScopes (registry : Nat) (vs : List GrantVer) : List Scope :=
  vs.filterMap fun v => (positionOn v.anchor registry).map (scopeOf v.data)

/-- The positions of the versions anchored on a registry. -/
def anchoredAt (registry : Nat) (vs : List GrantVer) : List Stamp :=
  vs.filterMap fun v => positionOn v.anchor registry

theorem scopeOf_at (d : GrantData) (s : Stamp) : (scopeOf d s).at_ = s := by
  cases d <;> rfl

theorem grantTail_false (registry : Nat) :
    ∀ (before : GrantVer) (vs : List GrantVer), grantTail registry false before vs = ([], anchoredAt registry vs)
  | _, [] => rfl
  | _, v :: vs => by
    simp only [grantTail, Bool.false_and, grantTail_false registry v vs, anchoredAt, List.filterMap_cons]
    cases positionOn v.anchor registry <;> rfl

theorem grantTail_true (registry : Nat) :
    ∀ (before : GrantVer) (vs : List GrantVer), grantTail registry true before vs =
      (anchoredScopes registry (activeRun before vs),
       anchoredAt registry (vs.drop (activeRun before vs).length))
  | _, [] => rfl
  | before, v :: vs => by
    by_cases hu : isScopeUpdate before v = true
    · simp only [grantTail, Bool.true_and, hu, activeRun, ite_true, grantTail_true registry v vs,
        anchoredScopes, List.filterMap_cons, List.length_cons, List.drop_succ_cons]
      cases positionOn v.anchor registry <;> rfl
    · have hf : isScopeUpdate before v = false := by simpa using hu
      simp only [grantTail, Bool.true_and, hf, activeRun, Bool.false_eq_true, ite_false,
        grantTail_false registry v vs, anchoredScopes, List.filterMap_nil, List.length_nil, List.drop_zero,
        anchoredAt, List.filterMap_cons]
      cases positionOn v.anchor registry <;> simp

theorem activeRun_take : ∀ (before : GrantVer) (vs : List GrantVer),
    activeRun before vs = vs.take (activeRun before vs).length
  | _, [] => rfl
  | before, v :: vs => by
    unfold activeRun
    split
    · simp only [List.length_cons, List.take_succ_cons]
      exact congrArg (v :: ·) (activeRun_take v vs)
    · rfl

/-- Every version in the active history keeps the creation's controller, and was
signed by it. -/
theorem activeRun_signed : ∀ (before : GrantVer) (vs : List GrantVer),
    chainSigned GrantVer.signer GrantVer.controller before vs = true →
    ∀ v ∈ activeRun before vs, v.signer = before.controller ∧ v.controller = before.controller
  | _, [], _ => by simp [activeRun]
  | before, w :: ws, hs => by
    simp only [chainSigned, Bool.and_eq_true, decide_eq_true_eq] at hs
    unfold activeRun
    split
    · rename_i hu
      have hc : w.controller = before.controller := by
        simp only [isScopeUpdate, Bool.and_eq_true, decide_eq_true_eq] at hu
        exact hu.2
      intro v hv
      rcases List.mem_cons.mp hv with rfl | hv
      · exact ⟨hs.1, hc⟩
      · obtain ⟨h1, h2⟩ := activeRun_signed w ws hs.2 v hv
        exact ⟨h1.trans hc, h2.trans hc⟩
    · simp

theorem activeRun_scopeUpdate : ∀ (before : GrantVer) (vs : List GrantVer),
    ∀ v ∈ activeRun before vs, v.deactivated = false
  | _, [] => by simp [activeRun]
  | before, w :: ws => by
    unfold activeRun
    split
    · rename_i hu
      intro v hv
      rcases List.mem_cons.mp hv with rfl | hv
      · simp only [isScopeUpdate, Bool.and_eq_true, Bool.not_eq_true'] at hu
        exact hu.1.1.1
      · exact activeRun_scopeUpdate w ws v hv
    · simp

/-- The scope in force at `p`, for creating with `action` when there is one:
of the scopes anchored before `p` that no other scope anchored before `p` comes
after, the last in history order. It has not expired at `p`, and a creation's
action is one it lists. -/
def InForce (scopes : List Scope) (p : Stamp) (action : Option Nat) : Prop :=
  ∃ before s after, scopes = before ++ s :: after ∧
    precedes s.at_.pos p.pos = true ∧
    (∀ o ∈ scopes, precedes o.at_.pos p.pos = true → precedes s.at_.pos o.at_.pos = false) ∧
    (∀ x ∈ after, precedes x.at_.pos p.pos = true →
      ∃ o ∈ scopes, precedes o.at_.pos p.pos = true ∧ precedes x.at_.pos o.at_.pos = true) ∧
    expired s p = false ∧ outOfScope s action = false

/-- The grant whose versions are `history` was created by `author` for `client`
on `registry`, and confers authority at `p`, for creating with `action` when
there is one:

* its creation was signed by `author`, who is its controller, is an asset that
  holds a valid grant to `client`, who is not `author`, and is on `registry`,
  a permitted registry, without `validUntil`;
* its creation is anchored on `registry` before `p`;
* every version after its active history (a deletion, a transfer, any change
  other than to the scope) that is anchored on `registry` is anchored after `p`;
* every version of its active history was signed by `author`, and each that
  is anchored is anchored before or after `p`, never unordered with it;
* the scope in force at `p` allows it (`InForce`). -/
def GrantInForce (history : List GrantVer) (author client registry : Nat) (p : Stamp)
    (action : Option Nat) : Prop :=
  ∃ c rest actions expires created,
    history = c :: rest ∧
    c.signer = some author ∧ c.controller = some author ∧ c.asset = true ∧
    c.data = .valid client actions expires ∧ client ≠ author ∧
    c.registry = some registry ∧ permitted registry = true ∧ c.validUntil = false ∧
    positionOn c.anchor registry = some created ∧ precedes created.pos p.pos = true ∧
    (∀ v ∈ rest.drop (activeRun c rest).length, ∀ q, positionOn v.anchor registry = some q →
      precedes p.pos q.pos = true) ∧
    (∀ v ∈ activeRun c rest, v.signer = some author ∧ ∀ q, positionOn v.anchor registry = some q →
      precedes q.pos p.pos = true ∨ precedes p.pos q.pos = true) ∧
    InForce (⟨created, actions, expires⟩ :: anchoredScopes registry (activeRun c rest)) p action

/-- What a valid grant read by `readGrant` is made of. -/
theorem readGrant_valid {history : List GrantVer} {user client registry : Nat} {scopes : List Scope}
    {ends : List Stamp} (h : readGrant history = .valid user client registry scopes ends) :
    ∃ c rest actions expires created,
      history = c :: rest ∧ c.controller = some user ∧ c.asset = true ∧
      c.data = .valid client actions expires ∧ client ≠ user ∧
      c.registry = some registry ∧ permitted registry = true ∧ c.validUntil = false ∧
      positionOn c.anchor registry = some created ∧
      scopes = ⟨created, actions, expires⟩ :: anchoredScopes registry (activeRun c rest) ∧
      ends = anchoredAt registry (rest.drop (activeRun c rest).length) := by
  match history, h with
  | c :: rest, h =>
    cases hd : c.data with
    | valid client' actions expires =>
      cases ha : c.asset with
      | false => simp [readGrant, hd, ha] at h
      | true =>
        cases hc : c.controller with
        | none => simp [readGrant, hd, ha, hc] at h
        | some user' =>
          cases hr : c.registry with
          | none => simp [readGrant, hd, ha, hc, hr] at h
          | some reg =>
            by_cases hp : permitted reg = true
            · by_cases hv : c.validUntil = true
              · simp [readGrant, hd, ha, hc, hr, hp, hv] at h
              · by_cases hcu : client' = user'
                · simp [readGrant, hd, ha, hc, hr, hp, hv, hcu] at h
                · cases hpos : positionOn c.anchor reg with
                  | none => simp [readGrant, hd, ha, hc, hr, hp, hv, hcu, hpos] at h
                  | some created =>
                    simp only [readGrant, hd, ha, hc, hr, hp, hv, hcu, hpos, grantTail_true, Bool.not_true,
                      Bool.false_eq_true, ite_false, Grant.valid.injEq] at h
                    obtain ⟨rfl, rfl, rfl, hs, he⟩ := h
                    exact ⟨c, rest, actions, expires, created, rfl, hc, ha, hd, hcu, hr, hp,
                      by simpa using hv, hpos, hs.symm, he.symm⟩
            · simp [readGrant, hd, ha, hc, hr, hp] at h
    | _ => cases ha : c.asset <;> cases hc : c.controller <;> simp [readGrant, hd, ha, hc] at h

/-- A scope chosen by `latest` is the scope in force (`InForce`) apart from its
expiry and actions. -/
theorem latest_spec {scopes : List Scope} {p : Stamp} {s : Scope} (h : latest scopes p = some s) :
    ∃ before after, scopes = before ++ s :: after ∧
      precedes s.at_.pos p.pos = true ∧
      (∀ o ∈ scopes, precedes o.at_.pos p.pos = true → precedes s.at_.pos o.at_.pos = false) ∧
      (∀ x ∈ after, precedes x.at_.pos p.pos = true →
        ∃ o ∈ scopes, precedes o.at_.pos p.pos = true ∧ precedes x.at_.pos o.at_.pos = true) := by
  unfold latest at h
  obtain ⟨a, b, he, hs, hb⟩ := filter_getLast?_eq_some h
  have mem_e : ∀ x, x ∈ eligible scopes p ↔ x ∈ scopes ∧ precedes x.at_.pos p.pos = true := by
    intro x; simp [eligible, List.mem_filter]
  have hsmem : s ∈ eligible scopes p := by rw [he]; simp
  obtain ⟨hsin, hsp⟩ := (mem_e s).mp hsmem
  simp only [Bool.not_eq_true', List.any_eq_false] at hs
  -- Split `scopes` at `s`, which is in the eligible list at the same place.
  obtain ⟨before, after, hsplit, hafter⟩ : ∃ before after, scopes = before ++ s :: after ∧
      ∀ x ∈ after, precedes x.at_.pos p.pos = true → x ∈ b := by
    clear hs hb hsmem hsin
    unfold eligible at he
    generalize scopes = l at he ⊢
    induction l generalizing a with
    | nil => simp at he
    | cons y ys ih =>
      rw [List.filter_cons] at he
      split at he
      · rename_i hy
        cases a with
        | nil =>
          simp only [List.nil_append, List.cons.injEq] at he
          obtain ⟨rfl, hb⟩ := he
          refine ⟨[], ys, rfl, fun x hx hxp => ?_⟩
          rw [← hb]; exact List.mem_filter.mpr ⟨hx, hxp⟩
        | cons a0 a' =>
          simp only [List.cons_append, List.cons.injEq] at he
          obtain ⟨before, after, rfl, h2⟩ := ih a' he.2
          exact ⟨y :: before, after, rfl, h2⟩
      · obtain ⟨before, after, rfl, h2⟩ := ih a he
        exact ⟨y :: before, after, rfl, h2⟩
  refine ⟨before, after, hsplit, hsp, ?_, ?_⟩
  · intro o ho hop
    simpa using hs o ((mem_e o).mpr ⟨ho, hop⟩)
  · intro x hx hxp
    have hxs : x ∈ scopes := by rw [hsplit]; simp [hx]
    have := hb x (hafter x hx hxp)
    simp only [Bool.not_eq_false', List.any_eq_true] at this
    obtain ⟨o, ho, hxo⟩ := this
    obtain ⟨hoin, hop⟩ := (mem_e o).mp ho
    exact ⟨o, hoin, hop, hxo⟩

/-- What `authorityAt` establishes when it permits. -/
theorem authorityAt_permitted {creation : Scope} {updates : List Scope} {ends : List Stamp} {p : Stamp}
    {action : Option Nat} (h : authorityAt (creation :: updates) ends p action = .permitted) :
    precedes creation.at_.pos p.pos = true ∧
    (∀ e ∈ ends, precedes p.pos e.pos = true) ∧
    (∀ u ∈ updates, precedes u.at_.pos p.pos = true ∨ precedes p.pos u.at_.pos = true) ∧
    InForce (creation :: updates) p action := by
  simp only [authorityAt] at h
  split at h
  · simp at h
  rename_i hc
  split at h
  · simp at h
  rename_i he
  split at h
  · simp at h
  rename_i hu
  split at h
  · simp at h
  rename_i s hl
  split at h
  · simp at h
  rename_i hx
  split at h
  · simp at h
  rename_i ho
  obtain ⟨before, after, hsplit, hsp, hmax, hlast⟩ := latest_spec hl
  refine ⟨by simpa using hc, ?_, ?_, before, s, after, hsplit, hsp, hmax, hlast,
    by simpa using hx, by simpa using ho⟩
  · intro e hm
    simp only [List.any_eq_true, Bool.not_eq_true', not_exists, not_and, Bool.not_eq_false] at he
    simpa using he e hm
  · intro u hm
    simp only [List.any_eq_true, Bool.and_eq_true, Bool.not_eq_true', not_exists, not_and] at hu
    cases h1 : precedes u.at_.pos p.pos
    · cases h2 : precedes p.pos u.at_.pos
      · exact absurd h2 (by simpa using hu u hm h1)
      · exact Or.inr rfl
    · exact Or.inl rfl

/-- **A grant confers authority only as its creator set it.** If a grant read by
`readGrant` is valid and `authorityAt` permits at `p`, then, on histories the
Gatekeeper accepts, the grant was created and signed by its user and confers
authority at `p` as `GrantInForce` states. -/
theorem grant_in_force {history : List GrantVer} {user client registry : Nat} {scopes : List Scope}
    {ends : List Stamp} {p : Stamp} {action : Option Nat}
    (hs : historySigned GrantVer.signer GrantVer.controller history = true)
    (hr : readGrant history = .valid user client registry scopes ends)
    (ha : authorityAt scopes ends p action = .permitted) :
    GrantInForce history user client registry p action := by
  obtain ⟨c, rest, actions, expires, created, rfl, hctrl, hasset, hdata, hcu, hreg, hperm, hvu, hpos,
    rfl, rfl⟩ := readGrant_valid hr
  simp only [historySigned, Bool.and_eq_true, decide_eq_true_eq] at hs
  obtain ⟨hc, hu, hall, hforce⟩ := authorityAt_permitted ha
  refine ⟨c, rest, actions, expires, created, rfl, hs.1.trans hctrl, hctrl, hasset, hdata, hcu, hreg,
    hperm, hvu, hpos, hc, ?_, ?_, hforce⟩
  · intro v hv q hq
    exact hu q (List.mem_filterMap.mpr ⟨v, hv, hq⟩)
  · intro v hv
    obtain ⟨h1, _⟩ := activeRun_signed c rest hs.2 v hv
    refine ⟨h1.trans hctrl, fun q hq => ?_⟩
    have := hall (scopeOf v.data q) (List.mem_filterMap.mpr ⟨v, hv, by simp [hq]⟩)
    simpa [scopeOf_at] using this

theorem filter_nil_of_false {α : Type} {f : α → Bool} :
    ∀ {b : List α}, (∀ x ∈ b, f x = false) → b.filter f = []
  | [], _ => rfl
  | x :: xs, h => by
    rw [List.filter_cons, h x List.mem_cons_self]
    exact filter_nil_of_false (fun y hy => h y (List.mem_cons_of_mem x hy))

theorem filter_getLast?_of_split {α : Type} {f : α → Bool} {a b : List α} {s : α}
    (hs : f s = true) (hb : ∀ x ∈ b, f x = false) : ((a ++ s :: b).filter f).getLast? = some s := by
  have hnil : b.filter f = [] := filter_nil_of_false hb
  rw [List.filter_append, List.filter_cons, hs, ite_yes rfl, hnil]
  simp

/-- **The converse for grants.** A valid grant that confers authority at `p` as
`GrantInForce` states, apart from who signed it, is one `authorityAt` permits at
`p`. -/
theorem authorityAt_of_in_force {history : List GrantVer} {user client registry : Nat}
    {scopes : List Scope} {ends : List Stamp} {p : Stamp} {action : Option Nat}
    (hr : readGrant history = .valid user client registry scopes ends)
    (h : GrantInForce history user client registry p action) :
    authorityAt scopes ends p action = .permitted := by
  obtain ⟨c, rest, actions, expires, created, rfl, _, _, hdata, _, _, _, _, hpos, rfl, rfl⟩ :=
    readGrant_valid hr
  obtain ⟨c', rest', actions', expires', created', hh, _, _, _, hdata', _, _, _, _, hpos', hc, hend,
    hupd, before, s, after, hsplit, hsp, hmax, hlast, hexp, hscope⟩ := h
  simp only [List.cons.injEq] at hh
  obtain ⟨rfl, rfl⟩ := hh
  rw [hdata] at hdata'
  simp only [GrantData.valid.injEq] at hdata'
  obtain ⟨_, rfl, rfl⟩ := hdata'
  rw [hpos] at hpos'
  cases hpos'
  have hlatest : latest (⟨created, actions, expires⟩ :: anchoredScopes registry (activeRun c rest)) p = some s := by
    unfold latest eligible
    rw [List.filter_filter, hsplit]
    apply filter_getLast?_of_split
    · simp only [Bool.and_eq_true, Bool.not_eq_true', List.any_eq_false, List.mem_filter]
      refine ⟨fun o ho => ?_, hsp⟩
      simpa using hmax o (by rw [hsplit]; exact ho.1) ho.2
    · intro x hx
      simp only [Bool.and_eq_false_iff, Bool.not_eq_false', List.any_eq_true, List.mem_filter]
      cases hxp : precedes x.at_.pos p.pos
      · first | exact Or.inr rfl | exact Or.inl rfl
      · obtain ⟨o, ho, hop, hxo⟩ := hlast x hx hxp
        have hin : o ∈ before ++ s :: after ∧ precedes o.at_.pos p.pos = true := ⟨by rw [← hsplit]; exact ho, hop⟩
        first | exact Or.inl ⟨o, hin, hxo⟩ | exact Or.inr ⟨o, hin, hxo⟩
  simp only [authorityAt, hc, Bool.not_true, Bool.false_eq_true, ite_false, hlatest, hexp, hscope]
  have hends : (anchoredAt registry (rest.drop (activeRun c rest).length)).any
      (fun e => !precedes p.pos e.pos) = false := by
    simp only [List.any_eq_false, Bool.not_eq_true', Bool.not_eq_false]
    intro e he
    obtain ⟨v, hv, hq⟩ := List.mem_filterMap.mp he
    exact hend v hv e hq
  have hups : (anchoredScopes registry (activeRun c rest)).any
      (fun u => !precedes u.at_.pos p.pos && !precedes p.pos u.at_.pos) = false := by
    simp only [List.any_eq_false, Bool.and_eq_true, Bool.not_eq_true', not_and, Bool.not_eq_false]
    intro u hu h1
    obtain ⟨v, hv, hq⟩ := List.mem_filterMap.mp hu
    cases hpv : positionOn v.anchor registry with
    | none => simp [hpv] at hq
    | some q =>
      simp only [hpv, Option.map_some, Option.some.injEq] at hq
      subst hq
      rw [scopeOf_at] at h1 ⊢
      rcases (hupd v hv).2 q hpv with h2 | h2
      · rw [h2] at h1; exact absurd h1 (by decide)
      · exact h2
  simp [hends, hups]

/-! ## Holders -/

/-- The holder `controller`, under `grant` or under no grant, may act for
`author` on `registry` at `p`, for creating with `action` when there is one:
with no grant, the holder is `author` and the registry is permitted; with a
grant, a history of that grant was handed over, the holder is its client, and
it confers authority at `p` (`GrantInForce`). -/
def Authorized (grants : List (List GrantVer)) (author : Nat) (controller grant : Option Nat)
    (registry : Nat) (p : Stamp) (action : Option Nat) : Prop :=
  match grant with
  | none => controller = some author ∧ permitted registry = true
  | some g => ∃ history client, history ∈ grants ∧ historyId history = some g ∧
      controller = some client ∧ GrantInForce history author client registry p action

/-- A holder that `holderOf` found for `author`. -/
def HolderOk (grants : List (List GrantVer)) (author : Nat) : Holder → Prop
  | .own a r => a = some author ∧ permitted r = true
  | .granted g client r authority => ∃ history, history ∈ grants ∧ historyId history = some g ∧
      ∀ scopes ends, authority = some (scopes, ends) → readGrant history = .valid author client r scopes ends

theorem heldOf_spec {grants : List (List GrantVer)} {g : Nat} {history : List GrantVer}
    (h : heldOf grants g = some history) : history ∈ grants ∧ historyId history = some g := by
  obtain ⟨a, b, rfl, hp, _⟩ := filter_getLast?_eq_some h
  exact ⟨by simp, by simpa using hp⟩

theorem grantHolder_ok {g : Nat} {stated : Mx} {controller registry : Option Nat} {wrong : Unattributed}
    {user client reg : Nat} {authority : Option (List Scope × List Stamp)} {h : Holder}
    (hh : grantHolder g stated controller registry wrong user client reg authority = .ok h) :
    stated.author = some user ∧ controller = some client ∧ registry = some reg ∧
      h = .granted g client reg authority := by
  unfold grantHolder at hh
  split at hh
  · simp at hh
  split at hh
  · simp at hh
  split at hh
  · simp at hh
  simp only [Except.ok.injEq] at hh
  rename_i h1 h2 h3
  exact ⟨(Decidable.not_not.mp h1).symm, Decidable.not_not.mp h2, Decidable.not_not.mp h3, hh.symm⟩

/-- What `holderOf` establishes when it finds a holder. -/
theorem holderOf_ok {grants : List (List GrantVer)} {stated : Mx} {controller registry : Option Nat}
    {wrong : Unattributed} {h : Holder} {author : Nat} (ha : stated.author = some author)
    (hh : holderOf grants stated controller registry wrong = .ok h) :
    HolderOk grants author h ∧ h.controller = controller ∧ h.grant = stated.grant ∧
      registry = some h.registry := by
  unfold holderOf at hh
  cases hg : stated.grant with
  | none =>
    simp only [hg] at hh
    by_cases hc : controller = stated.author
    · cases hr : registry with
      | none => simp [hc, hr] at hh
      | some r =>
        by_cases hp : permitted r = true
        · simp only [hc, hr, hp, ne_eq, not_true_eq_false, ite_false, ite_true, Except.ok.injEq] at hh
          subst hh
          exact ⟨⟨ha, hp⟩, hc.symm, rfl, rfl⟩
        · simp [hc, hr, hp] at hh
    · simp [hc] at hh
  | some g =>
    simp only [hg] at hh
    cases hheld : heldOf grants g with
    | none => simp [hheld] at hh
    | some history =>
      obtain ⟨hmem, hid⟩ := heldOf_spec hheld
      simp only [hheld] at hh
      cases hr : readGrant history with
      | void r => simp [hr] at hh
      | unsupported => simp [hr] at hh
      | pending user client reg =>
        simp only [hr] at hh
        obtain ⟨hu, hc, hreg, rfl⟩ := grantHolder_ok hh
        rw [ha] at hu
        cases hu
        exact ⟨⟨history, hmem, hid, fun _ _ e => by simp at e⟩, hc.symm, rfl, hreg⟩
      | valid user client reg scopes ends =>
        simp only [hr] at hh
        obtain ⟨hu, hc, hreg, rfl⟩ := grantHolder_ok hh
        rw [ha] at hu
        cases hu
        refine ⟨⟨history, hmem, hid, fun s e he => ?_⟩, hc.symm, rfl, hreg⟩
        simp only [Option.some.injEq, Prod.mk.injEq] at he
        obtain ⟨rfl, rfl⟩ := he
        exact hr

/-- A holder found for `author` that `Holder.at` lets act at a position may act
for `author` there. -/
theorem holder_at_ok {grants : List (List GrantVer)} {author : Nat} {h : Holder} {a : Anchor}
    {action : Option Nat} {p : Stamp}
    (hg : ∀ history ∈ grants, historySigned GrantVer.signer GrantVer.controller history = true)
    (hok : HolderOk grants author h) (hat : h.at a action = .ok p) :
    positionOn a h.registry = some p ∧ Authorized grants author h.controller h.grant h.registry p action := by
  cases h with
  | own a' r =>
    cases hq : positionOn a r with
    | none => simp [Holder.at, hq] at hat
    | some q =>
      simp only [Holder.at, hq, Except.ok.injEq] at hat
      subst hat
      exact ⟨hq, hok.1, hok.2⟩
  | granted g client r authority =>
    cases hq : positionOn a r with
    | none => simp [Holder.at, hq] at hat
    | some q =>
      cases authority with
      | none => simp [Holder.at, hq] at hat
      | some se =>
        obtain ⟨scopes, ends⟩ := se
        cases hperm : authorityAt scopes ends q action with
        | permitted =>
          simp only [Holder.at, hq, hperm, Except.ok.injEq] at hat
          subst hat
          obtain ⟨history, hmem, hid, hread⟩ := hok
          exact ⟨hq, history, client, hmem, hid, rfl,
            grant_in_force (hg history hmem) (hread scopes ends rfl) hperm⟩
        | _ => simp [Holder.at, hq, hperm] at hat

theorem withHolder_ok {h : Holder} {m : Mx} {r : Except Stop Stamp} {p : Stamp} {h' : Holder} {m' : Mx}
    (hw : withHolder h m r = .ok (p, h', m')) : r = .ok p ∧ h' = h ∧ m' = m := by
  unfold withHolder at hw
  split at hw
  · simp only [Except.ok.injEq, Prod.mk.injEq] at hw
    obtain ⟨rfl, rfl, rfl⟩ := hw
    exact ⟨rfl, rfl, rfl⟩
  · simp at hw

theorem validated_ok {v : ObjVer} {m : Mx} (h : validated v = .ok m) :
    v.validity = .valid ∧ v.memeplex = some m := by
  unfold validated at h
  split at h
  · simp only [Except.ok.injEq] at h; subst h; exact ⟨by assumption, by assumption⟩
  all_goals simp at h

/-! ## Outcomes that stop -/

theorem stopAt_not_attributed {s : Stop} {n i : Nat} {p : Stamp} :
    (stopAt s n)[i]? ≠ some (.attributed p) := by
  cases i with
  | zero => simp [stopAt]
  | succ i =>
    simp only [stopAt, List.getElem?_cons_succ]
    intro h
    have := List.mem_of_getElem? h
    simp [List.mem_replicate] at this

/-! ## Attribution -/

/-- What every attributed version after the creation keeps, as `loop` runs:
the holder was found for the object's author on the object's registry, and it
is the holder the version before stated. -/
structure LoopInv (grants : List (List GrantVer)) (author registry identity : Nat) (holding : Holder)
    (m : Mx) (prev : ObjVer) : Prop where
  holder : HolderOk grants author holding
  registry : holding.registry = registry
  author : m.author = some author
  identity : m.identity = identity
  controller : holding.controller = prev.controller
  grant : holding.grant = m.grant
  memeplex : prev.memeplex = some m
  live : prev.deactivated = false

/-- **Each attributed version after the creation traces to the author.** -/
theorem loop_sound {grants : List (List GrantVer)} {author registry identity : Nat}
    (hg : ∀ history ∈ grants, historySigned GrantVer.signer GrantVer.controller history = true) :
    ∀ (vs : List ObjVer) (prev : ObjVer) (holding : Holder) (m : Mx) (k : Nat) (p : Stamp),
      LoopInv grants author registry identity holding m prev →
      chainSigned ObjVer.signer ObjVer.controller prev vs = true →
      afterNoDeletion vs = true →
      (loop grants holding m vs)[k]? = some (.attributed p) →
      ∃ v w e n, vs[k]? = some v ∧ (prev :: vs)[k]? = some w ∧ w.deactivated = false ∧
        e = (if v.deactivated then w else v) ∧ e.memeplex = some n ∧
        n.author = some author ∧ n.identity = identity ∧
        positionOn v.anchor registry = some p ∧
        Authorized grants author e.controller n.grant registry p none ∧
        (∀ j < k, ∃ q, (loop grants holding m vs)[j]? = some (.attributed q)) ∧
        v.signer = w.controller ∧
        (e.controller = w.controller ∨ (v.deactivated = false ∧ w.memeplex.map (·.rest) = some n.rest))
  | [], _, _, _, _, _, _, _, _, h => by simp [loop] at h
  | v :: vs, prev, holding, m, k, p, inv, hs, hd, h => by
    simp only [chainSigned, Bool.and_eq_true, decide_eq_true_eq] at hs
    obtain ⟨hsv, hsrest⟩ := hs
    simp only [loop] at h
    split at h
    · rename_i q h' n' hstep
      have hl : loop grants holding m (v :: vs) = .attributed q :: loop grants h' n' vs := by
        simp [loop, hstep]
      -- The outcome of `v` and the state after it.
      have step : positionOn v.anchor registry = some q ∧
          Authorized grants author (if v.deactivated then prev else v).controller n'.grant registry q none ∧
          (if v.deactivated then prev else v).memeplex = some n' ∧ n'.author = some author ∧
          n'.identity = identity ∧
          ((if v.deactivated then prev else v).controller = prev.controller ∨
            (v.deactivated = false ∧ prev.memeplex.map (·.rest) = some n'.rest)) ∧
          (v.deactivated = false → LoopInv grants author registry identity h' n' v) := by
        unfold updateStep at hstep
        by_cases hdel : v.deactivated = true
        · rw [ite_yes hdel] at hstep
          rw [ite_yes hdel]
          obtain ⟨hat, rfl, rfl⟩ := withHolder_ok hstep
          obtain ⟨hpos, hauth⟩ := holder_at_ok hg inv.holder hat
          rw [inv.registry] at hpos hauth
          rw [inv.controller, inv.grant] at hauth
          exact ⟨hpos, hauth, inv.memeplex, inv.author, inv.identity, Or.inl rfl,
            fun e => absurd hdel (by simp [e])⟩
        have hlive' : v.deactivated = false := by simpa using hdel
        rw [ite_no hdel] at hstep
        rw [ite_no hdel]
        cases hval : validated v with
        | error e => simp [hval] at hstep
        | ok n =>
        simp only [hval] at hstep
        obtain ⟨_, hvm⟩ := validated_ok hval
        by_cases hvu : v.validUntil = true
        · simp [hvu] at hstep
        rw [ite_no hvu] at hstep
        by_cases hid : n.author ≠ m.author ∨ n.identity ≠ m.identity ∨ v.registry ≠ some holding.registry
        · rw [ite_yes hid] at hstep; simp at hstep
        rw [ite_no hid] at hstep
        simp only [not_or, Decidable.not_not] at hid
        obtain ⟨hauthor, hidentity, hreg⟩ := hid
        by_cases hedit : v.controller = holding.controller ∧ n.grant = m.grant
        · -- An edit.
          rw [ite_yes hedit] at hstep
          obtain ⟨hat, rfl, rfl⟩ := withHolder_ok hstep
          obtain ⟨hpos, hauth⟩ := holder_at_ok hg inv.holder hat
          rw [inv.registry] at hpos hauth
          rw [← hedit.1, inv.grant, ← hedit.2] at hauth
          refine ⟨hpos, hauth, hvm, hauthor.trans inv.author, hidentity.trans inv.identity,
            Or.inl (hedit.1.trans inv.controller), fun _ => ?_⟩
          exact ⟨inv.holder, inv.registry, hauthor.trans inv.author, hidentity.trans inv.identity,
            hedit.1.symm, inv.grant.trans hedit.2.symm, hvm, hlive'⟩
        · -- A handover.
          rw [ite_no hedit] at hstep
          by_cases hrest : n.rest ≠ m.rest
          · rw [ite_yes hrest] at hstep; simp at hstep
          rw [ite_no hrest] at hstep
          have hrest' : n.rest = m.rest := Decidable.not_not.mp hrest
          cases hholder : holderOf grants n v.controller v.registry .identity with
          | error e => simp [hholder] at hstep
          | ok h'' =>
          simp only [hholder] at hstep
          obtain ⟨hat, rfl, rfl⟩ := withHolder_ok hstep
          obtain ⟨hok, hctrl, hgrant, hreg'⟩ := holderOf_ok (hauthor.trans inv.author) hholder
          have hr : h'.registry = registry := by
            exact (Option.some.inj (hreg'.symm.trans hreg)).trans inv.registry
          obtain ⟨hpos, hauth⟩ := holder_at_ok hg hok hat
          rw [hr] at hpos hauth
          rw [hctrl, hgrant] at hauth
          refine ⟨hpos, hauth, hvm, hauthor.trans inv.author, hidentity.trans inv.identity,
            Or.inr ⟨hlive', by rw [inv.memeplex, hrest']; rfl⟩, fun _ => ?_⟩
          exact ⟨hok, hr, hauthor.trans inv.author, hidentity.trans inv.identity, hctrl, hgrant, hvm, hlive'⟩
      obtain ⟨hpos, hauth, hmem, hauthor, hidentity, hsame, hinv⟩ := step
      cases k with
      | zero =>
        simp only [List.getElem?_cons_zero, Option.some.injEq, VersionOutcome.attributed.injEq] at h
        subst h
        exact ⟨v, prev, _, n', rfl, rfl, inv.live, rfl, hmem, hauthor, hidentity, hpos, hauth,
          fun j hj => absurd hj (Nat.not_lt_zero _), hsv, hsame⟩
      | succ k =>
        simp only [List.getElem?_cons_succ] at h
        have hlive : v.deactivated = false := by
          cases vs with
          | nil => simp [loop] at h
          | cons w ws => simpa [afterNoDeletion] using (by simpa [afterNoDeletion] using hd : _ ∧ _).1
        have hd' : afterNoDeletion vs = true := by
          cases vs with
          | nil => rfl
          | cons w ws => exact (by simpa [afterNoDeletion] using hd : _ ∧ _).2
        obtain ⟨v', w', e', n'', hv', hw', hwl, he', hmem', ha', hi', hpos', hauth', hpre, hsig, hor⟩ :=
          loop_sound hg vs v h' n' k p (hinv hlive) hsrest hd' h
        refine ⟨v', w', e', n'', by simpa using hv', by simpa using hw', hwl, he', hmem', ha', hi', hpos',
          hauth', ?_, hsig, hor⟩
        intro j hj
        rw [hl]
        cases j with
        | zero => exact ⟨q, rfl⟩
        | succ j => simpa using hpre j (by omega)
    · exact absurd h stopAt_not_attributed

/-- What the creation establishes when `creationStep` attributes it. -/
theorem creation_sound {obj : List ObjVer} {grants : List (List GrantVer)} {c : ObjVer} {p : Stamp}
    {h : Holder} {m : Mx}
    (hg : ∀ history ∈ grants, historySigned GrantVer.signer GrantVer.controller history = true)
    (hn : c.validity = .valid → ∀ m, c.memeplex = some m → m.author.isSome = true)
    (hc : creationStep obj grants c = .ok (p, h, m)) :
    ∃ author registry, c.memeplex = some m ∧ m.author = some author ∧ c.registry = some registry ∧
      positionOn c.anchor registry = some p ∧
      Authorized grants author c.controller m.grant registry p m.action ∧
      HolderOk grants author h ∧ h.registry = registry ∧ h.controller = c.controller ∧ h.grant = m.grant := by
  unfold creationStep at hc
  by_cases hobj : (!c.asset || c.memeplex.isNone) = true
  · rw [ite_yes hobj] at hc; simp at hc
  rw [ite_no hobj] at hc
  cases hval : validated c with
  | error e => simp [hval] at hc
  | ok m' =>
  simp only [hval] at hc
  obtain ⟨hv, hm⟩ := validated_ok hval
  obtain ⟨author, ha⟩ := Option.isSome_iff_exists.mp (hn hv m' hm)
  by_cases hun : unnamed obj grants = true
  · rw [ite_yes hun] at hc; simp at hc
  rw [ite_no hun] at hc
  cases hholder : holderOf grants m' c.controller c.registry .publisher with
  | error e => simp [hholder] at hc
  | ok h' =>
  simp only [hholder] at hc
  by_cases hvu : c.validUntil = true
  · rw [ite_yes hvu] at hc; simp at hc
  rw [ite_no hvu] at hc
  obtain ⟨hat, rfl, rfl⟩ := withHolder_ok hc
  obtain ⟨hok, hctrl, hgrant, hreg⟩ := holderOf_ok ha hholder
  obtain ⟨hpos, hauth⟩ := holder_at_ok hg hok hat
  rw [hctrl, hgrant] at hauth
  exact ⟨author, h.registry, hm, ha, hreg, hpos, hauth, hok, rfl, hctrl, hgrant⟩

/-- The version whose holder and object version `i` stands for: itself, or for
a deletion, which states neither, the version before it. -/
def effective (obj : List ObjVer) (i : Nat) : Option ObjVer :=
  match obj[i]? with
  | none => none
  | some v => if v.deactivated then (match i with | 0 => none | j + 1 => obj[j]?) else some v

/-- **Attribution cannot be forged.** On histories the Gatekeeper accepts (each
operation signed by the controller of the version before it, nothing after a
deletion) whose valid objects name their author, if `attribute` reports version
`i` of an object as attributed at position `p`, then, with `author` the author
its creation names and `registry` the registry it was created on:

* every version before `i` is attributed, and version `i` keeps the creation's
  author and identity;
* version `i` is anchored at `p` on `registry`;
* the holder it states (its controller and grant, or for a deletion those of
  the version before it) may act for `author` at `p` (`Authorized`): `author`
  under their own key on a permitted registry, or the client of a grant that
  `author` created and signed, on `registry`, in force at `p`, whose scope
  allows the object's kind when `i` is the creation; and
* version `i` was signed by that holder, or it is a handover: it was signed by
  the holder of version `i - 1` and changes nothing but the holder. -/
theorem attribution_sound {obj : List ObjVer} {grants : List (List GrantVer)} {i : Nat} {p : Stamp}
    (hs : historySigned ObjVer.signer ObjVer.controller obj = true)
    (hg : ∀ history ∈ grants, historySigned GrantVer.signer GrantVer.controller history = true)
    (hd : shaped obj = true) (hn : authorsNamed obj = true)
    (h : (attributeVersions obj grants)[i]? = some (.attributed p)) :
    ∃ c m author registry v e n,
      obj[0]? = some c ∧ c.memeplex = some m ∧ m.author = some author ∧ c.registry = some registry ∧
      obj[i]? = some v ∧ effective obj i = some e ∧ e.memeplex = some n ∧
      n.author = some author ∧ n.identity = m.identity ∧
      positionOn v.anchor registry = some p ∧
      Authorized grants author e.controller n.grant registry p (if i = 0 then m.action else none) ∧
      (∀ j < i, ∃ q, (attributeVersions obj grants)[j]? = some (.attributed q)) ∧
      (v.signer = e.controller ∨
        ∃ j w, i = j + 1 ∧ obj[j]? = some w ∧ w.deactivated = false ∧ v.deactivated = false ∧
          v.signer = w.controller ∧ w.memeplex.map (·.rest) = some n.rest) := by
  match obj, hs, hd, hn, h with
  | c :: rest, hs, hd, hn, h =>
    simp only [historySigned, Bool.and_eq_true, decide_eq_true_eq] at hs
    simp only [shaped, Bool.and_eq_true, Bool.not_eq_true'] at hd
    have hnc : c.validity = .valid → ∀ m, c.memeplex = some m → m.author.isSome = true := by
      intro hv m hm
      have := List.all_eq_true.mp hn c (by simp)
      simpa [hv, hm] using this
    simp only [attributeVersions] at h
    split at h
    · rename_i q h0 m hstep
      obtain ⟨author, registry, hm, ha, hreg, hpos, hauth, hok, hr, hctrl, hgrant⟩ :=
        creation_sound hg hnc hstep
      have hl : attributeVersions (c :: rest) grants = .attributed q :: loop grants h0 m rest := by
        simp [attributeVersions, hstep]
      cases i with
      | zero =>
        simp only [List.getElem?_cons_zero, Option.some.injEq, VersionOutcome.attributed.injEq] at h
        subst h
        have he : effective (c :: rest) 0 = some c := by simp [effective, hd.1]
        exact ⟨c, m, author, registry, c, c, m, rfl, hm, ha, hreg, rfl, he, hm, ha, rfl, hpos,
          by simpa using hauth, fun j hj => absurd hj (Nat.not_lt_zero _), Or.inl hs.1⟩
      | succ k =>
        simp only [List.getElem?_cons_succ] at h
        have inv : LoopInv grants author registry m.identity h0 m c :=
          ⟨hok, hr, ha, rfl, hctrl, hgrant, hm, hd.1⟩
        obtain ⟨v, w, e, n, hv, hw, hwl, rfl, hmem, ha', hi', hpos', hauth', hpre, hsig, hor⟩ :=
          loop_sound hg rest c h0 m k p inv hs.2 hd.2 h
        have he : effective (c :: rest) (k + 1) = some (if v.deactivated then w else v) := by
          simp only [effective, List.getElem?_cons_succ, hv]
          split <;> simp_all
        refine ⟨c, m, author, registry, v, _, n, rfl, hm, ha, hreg, by simpa using hv, he, hmem, ha', hi',
          hpos', by simpa using hauth', ?_, ?_⟩
        · intro j hj
          rw [hl]
          cases j with
          | zero => exact ⟨q, rfl⟩
          | succ j => simpa using hpre j (by omega)
        · rcases hor with hsame | ⟨hlive, hrest⟩
          · exact Or.inl (hsig.trans hsame.symm)
          · refine Or.inr ⟨k, w, rfl, hw, hwl, hlive, hsig, ?_⟩
            simpa [hlive] using hrest
    · exact absurd h stopAt_not_attributed

/-- **What an attributed version shows traces to a signature of a holder the
author authorized.** Every attributed version agrees, in everything but its
holder (`withoutGrant`), with an attributed version `j` at or before it that
was signed by the holder it states, when that holder could act for the author
at `j`'s position. A handover changes only the holder, so following handovers
back reaches such a version. -/
theorem attribution_traces_to_author {obj : List ObjVer} {grants : List (List GrantVer)}
    (hs : historySigned ObjVer.signer ObjVer.controller obj = true)
    (hg : ∀ history ∈ grants, historySigned GrantVer.signer GrantVer.controller history = true)
    (hd : shaped obj = true) (hn : authorsNamed obj = true) :
    ∀ (i : Nat) (p : Stamp), (attributeVersions obj grants)[i]? = some (.attributed p) →
    ∃ c m author registry e n,
      obj[0]? = some c ∧ c.memeplex = some m ∧ m.author = some author ∧ c.registry = some registry ∧
      effective obj i = some e ∧ e.memeplex = some n ∧
      ∃ j q vj ej nj, j ≤ i ∧ (attributeVersions obj grants)[j]? = some (.attributed q) ∧
        obj[j]? = some vj ∧ effective obj j = some ej ∧ ej.memeplex = some nj ∧ nj.rest = n.rest ∧
        vj.signer = ej.controller ∧
        Authorized grants author ej.controller nj.grant registry q (if j = 0 then m.action else none)
  := by
  intro i
  induction i with
  | zero =>
    intro p h
    obtain ⟨c, m, author, registry, v, e, n, hc, hm, ha, hreg, hv, he, hn', _, _, _, hauth, _, hor⟩ :=
      attribution_sound hs hg hd hn h
    refine ⟨c, m, author, registry, e, n, hc, hm, ha, hreg, he, hn', ?_⟩
    rcases hor with hsig | ⟨j, w, hj, _⟩
    · exact ⟨0, p, v, e, n, Nat.le_refl 0, h, hv, he, hn', rfl, hsig, hauth⟩
    · exact absurd hj (Nat.zero_ne_add_one j)
  | succ j ih =>
    intro p h
    obtain ⟨c, m, author, registry, v, e, n, hc, hm, ha, hreg, hv, he, hn', _, _, _, hauth, hpre, hor⟩ :=
      attribution_sound hs hg hd hn h
    refine ⟨c, m, author, registry, e, n, hc, hm, ha, hreg, he, hn', ?_⟩
    rcases hor with hsig | ⟨j', w, hj, hw, hwl, _, _, hrest⟩
    · exact ⟨j + 1, p, v, e, n, Nat.le_refl _, h, hv, he, hn', rfl, hsig, hauth⟩
    · cases Nat.succ.inj hj
      obtain ⟨q, hq⟩ := hpre j (Nat.lt_succ_self j)
      obtain ⟨c', m', author', registry', e', n'', hc', hm', ha', hreg', he', hn'', rest'⟩ := ih q hq
      rw [hc] at hc'; cases hc'
      rw [hm] at hm'; cases hm'
      rw [ha] at ha'; cases ha'
      rw [hreg] at hreg'; cases hreg'
      have hew : effective obj j = some w := by simp [effective, hw, hwl]
      rw [hew] at he'; cases he'
      rw [hn''] at hrest
      simp only [Option.map_some, Option.some.injEq] at hrest
      obtain ⟨j'', q', vj, ej, nj, hle, hq', hvj, hej, hnj, hr, hsig, hauth'⟩ := rest'
      exact ⟨j'', q', vj, ej, nj, Nat.le_succ_of_le hle, hq', hvj, hej, hnj, hr.trans hrest, hsig, hauth'⟩

/-! ## The rules the theorems cover -/

/-- A version of a grant after its active history, anchored on the grant's
registry at or before a position, or unordered with it, leaves the grant no
authority there: a position has authority only if it comes before every such
version. -/
theorem in_force_before_every_end {history : List GrantVer} {author client registry : Nat} {p : Stamp}
    {action : Option Nat} (h : GrantInForce history author client registry p action)
    {c : GrantVer} {rest : List GrantVer} (hh : history = c :: rest) {v : GrantVer} (hv : v ∈ rest)
    (hactive : v ∉ activeRun c rest) {q : Stamp} (hq : positionOn v.anchor registry = some q) :
    precedes p.pos q.pos = true := by
  obtain ⟨c', rest', _, _, _, hh', _, _, _, _, _, _, _, _, _, _, hend, _⟩ := h
  rw [hh] at hh'
  cases hh'
  have hsplit : rest = activeRun c rest ++ rest.drop (activeRun c rest).length := by
    conv => lhs; rw [← List.take_append_drop (activeRun c rest).length rest]
    rw [← activeRun_take]
  rw [hsplit] at hv
  rcases List.mem_append.mp hv with hv | hv
  · exact absurd hv hactive
  · exact hend v hv q hq

/-- A deletion of a grant, anchored on its registry at or before a position, or
unordered with it, leaves the grant no authority there. -/
theorem deleted_grant_ends {history : List GrantVer} {author client registry : Nat} {p : Stamp}
    {action : Option Nat} (h : GrantInForce history author client registry p action)
    {c : GrantVer} {rest : List GrantVer} (hh : history = c :: rest) {v : GrantVer} (hv : v ∈ rest)
    (hdel : v.deactivated = true) {q : Stamp} (hq : positionOn v.anchor registry = some q) :
    precedes p.pos q.pos = true :=
  in_force_before_every_end h hh hv (fun ha => by simp [activeRun_scopeUpdate c rest v ha] at hdel) hq

/-- A grant's client is never its user, so a grant that names its creator as
its client (`client-is-user`) authorizes nobody. -/
theorem granted_holder_not_author {grants : List (List GrantVer)} {author : Nat}
    {controller : Option Nat} {g registry : Nat} {p : Stamp} {action : Option Nat}
    (h : Authorized grants author controller (some g) registry p action) : controller ≠ some author := by
  obtain ⟨_, client, _, _, hc, _, _, _, _, _, _, _, _, _, _, hcu, _⟩ := h
  rw [hc]
  intro e
  exact hcu (Option.some.inj e)

/-! ## Continuations -/

/-- A continuation counts against an object (`standing` in `chain.ts`) only if
its own creation is attributed, and it has the object's author, kind and target
and is on its registry. Its versions are then judged by `attribute` over its
own history, so `attribution_sound` applies to it with its own holders, and its
author is the original's. -/
theorem counts_identity {o : ObjectView} {c : Creation} (h : counts o c = true) :
    o.identity = c.identity ∧ o.registry = c.registry ∧ ∃ p, c.created = some p := by
  simp only [counts, Bool.and_eq_true, Option.isNone_iff_eq_none] at h
  obtain ⟨_, hs⟩ := h
  unfold standing at hs
  split at hs
  · rename_i start _ hcreated
    simp only at hs
    split at hs
    · simp at hs
    · split at hs
      · by_cases hi : o.identity = c.identity
        · by_cases hr : o.registry = c.registry
          · exact ⟨hi, hr, start, hcreated⟩
          · simp [hi, hr] at hs
        · simp [hi] at hs
      · simp at hs
  · simp at hs

end Memeplex
