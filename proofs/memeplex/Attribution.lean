/-
Grants and attribution: `readGrant` and `authorityAt` in
`packages/memeplex/src/grant.ts`, and `attribute` in `attribution.ts`.

The model reads each resolved version as the TypeScript reads it. DIDs,
registries, action names and other strings are interned as numbers by the
generator, equal exactly when the TypeScript strings are equal. JSON values that
the TypeScript compares with `equal` are interned the same way, and schema
validation is an input: the result of `validateObject` or `validateGrant` on
each version.

Registries are interned with the four permitted chains first
(`PERMITTED_REGISTRIES`), so a registry is permitted exactly when its number is
below four.

Each version also carries `signer`, the DID that signed the operation that made
it, which the generator reads from the signed operation and checks against its
signature. `attribute` does not read it; the soundness theorems do.
-/
import Positions

set_option warningAsError true

namespace Memeplex

/-- A position with the time of its block: `Date.parse` of `timeISO`, or `none`
where that is `NaN`. -/
structure Stamp where
  pos : Position
  time : Option Int
deriving DecidableEq, Repr

/-- Where a version's timestamp says it is anchored: the registry it names, and
the position when the timestamp has a safe-integer height and a `timeISO`. -/
structure Anchor where
  chain : Option Nat
  stamp : Option Stamp
deriving DecidableEq, Repr

/-- `positionOn(version, registry)`. -/
def positionOn (a : Anchor) (registry : Nat) : Option Stamp :=
  if a.chain = some registry then a.stamp else none

/-- `PERMITTED_REGISTRIES.includes(registry)`. -/
def permitted (registry : Nat) : Bool := Nat.blt registry 4

/-! ## Grants -/

/-- The data of a grant version, as `readGrant` reads it. An expiry is
`Date.parse(expiresAt)`, `none` where that is `NaN`. -/
inductive GrantData
  /-- `didDocumentData` is not an object. -/
  | notObject
  /-- `memeplexGrant` is absent. -/
  | absent
  | unsupported
  | invalid
  | valid (client : Nat) (actions : Option (List Nat)) (expires : Option (Option Int))
deriving DecidableEq, Repr

structure GrantVer where
  id : Option Nat
  controller : Option Nat
  /-- `didDocumentRegistration.type === 'asset'`. -/
  asset : Bool
  registry : Option Nat
  validUntil : Bool
  data : GrantData
  deactivated : Bool
  /-- Both this version's data and the one before it are objects, and they are
  `equal` in the document, the registration and the data, except for
  `memeplexGrant.actions` and `memeplexGrant.expiresAt`. -/
  sameButScope : Bool
  anchor : Anchor
  signer : Option Nat
deriving DecidableEq, Repr

def GrantData.isValid : GrantData → Bool
  | .valid .. => true
  | _ => false

/-- `isScopeUpdate(before, version)`. The controller comparison is implied by
`sameButScope`, which compares whole documents; the model states it. -/
def isScopeUpdate (before v : GrantVer) : Bool :=
  !v.deactivated && v.sameButScope && v.data.isValid && decide (v.controller = before.controller)

inductive GrantVoid
  | notAGrant
  | invalid
  | registry
  | expiresByRegistration
  | clientIsUser
deriving DecidableEq, Repr

/-- `GrantVersion`: a scope in force from a position. -/
structure Scope where
  at_ : Stamp
  actions : Option (List Nat)
  expires : Option (Option Int)
deriving DecidableEq, Repr

inductive Grant
  | void (reason : GrantVoid)
  | unsupported
  | pending (user client registry : Nat)
  | valid (user client registry : Nat) (scopes : List Scope) (ends : List Stamp)
deriving DecidableEq, Repr

def scopeOf (d : GrantData) (s : Stamp) : Scope :=
  match d with
  | .valid _ actions expires => ⟨s, actions, expires⟩
  | _ => ⟨s, none, none⟩

/-- The loop of `readGrant` over the versions after the creation: the scopes of
the anchored versions of the active history and the positions of the anchored
versions after it, in history order. -/
def grantTail (registry : Nat) : Bool → GrantVer → List GrantVer → List Scope × List Stamp
  | _, _, [] => ([], [])
  | active, before, v :: vs =>
    let now := active && isScopeUpdate before v
    let rest := grantTail registry now v vs
    match positionOn v.anchor registry with
    | some p => if now then (scopeOf v.data p :: rest.1, rest.2) else (rest.1, p :: rest.2)
    | none => rest

/-- `readGrant(versions)`. -/
def readGrant : List GrantVer → Grant
  | [] => .void .notAGrant
  | c :: rest =>
    match c.data, c.asset, c.controller with
    | .notObject, _, _ => .void .notAGrant
    | _, false, _ => .void .notAGrant
    | _, _, none => .void .notAGrant
    | .absent, true, some _ => .void .notAGrant
    | .unsupported, true, some _ => .unsupported
    | .invalid, true, some _ => .void .invalid
    | .valid client actions expires, true, some user =>
      match c.registry with
      | none => .void .registry
      | some registry =>
        if !permitted registry then .void .registry
        else if c.validUntil then .void .expiresByRegistration
        else if client = user then .void .clientIsUser
        else match positionOn c.anchor registry with
          | none => .pending user client registry
          | some created =>
            let tail := grantTail registry true c rest
            .valid user client registry (⟨created, actions, expires⟩ :: tail.1) tail.2

inductive Authority
  | permitted
  | beforeGrant
  | afterEnd
  | unordered
  | expired
  | scope
deriving DecidableEq, Repr

/-- The time of the position is not before the expiry of the scope: a time that
cannot be read is expired, and an expiry that cannot be read never is, since
`NaN` compares false. -/
def expired (s : Scope) (p : Stamp) : Bool :=
  match s.expires, p.time with
  | none, _ => false
  | some _, none => true
  | some none, some _ => false
  | some (some e), some t => decide (e ≤ t)

/-- With an action, the scope lists actions and not that one. -/
def outOfScope (s : Scope) (action : Option Nat) : Bool :=
  match action, s.actions with
  | some a, some l => !l.contains a
  | _, _ => false

/-- The scopes that come before a position. -/
def eligible (scopes : List Scope) (p : Stamp) : List Scope :=
  scopes.filter (fun s => precedes s.at_.pos p.pos)

/-- The scope in force at a position: of the scopes before it that no other
scope before it comes after, the last in history order. -/
def latest (scopes : List Scope) (p : Stamp) : Option Scope :=
  ((eligible scopes p).filter
    (fun s => !(eligible scopes p).any (fun o => precedes s.at_.pos o.at_.pos))).getLast?

/-- `authorityAt(grant, position, kind)`, with the action the kind needs, or
`none` for no kind. -/
def authorityAt (scopes : List Scope) (ends : List Stamp) (p : Stamp) (action : Option Nat) : Authority :=
  match scopes with
  | [] => .beforeGrant
  | creation :: updates =>
    if !precedes creation.at_.pos p.pos then .beforeGrant
    else if ends.any (fun e => !precedes p.pos e.pos) then .afterEnd
    else if updates.any (fun u => !precedes u.at_.pos p.pos && !precedes p.pos u.at_.pos) then .unordered
    else match latest scopes p with
      | none => .beforeGrant
      | some s =>
        if expired s p then .expired
        else if outOfScope s action then .scope
        else .permitted

/-! ## Objects -/

/-- `validateObject(memeplex)`, with the reason interned. -/
inductive Validity
  | valid
  | unsupported
  | invalid (detail : Nat)
deriving DecidableEq, Repr

/-- What `attribute` reads of a version's `memeplex`. -/
structure Mx where
  /-- `author` when it is a string. -/
  author : Option Nat
  /-- `grant` when it is a string. -/
  grant : Option Nat
  /-- The action the scope of a grant must list to create this kind
  (`ACTIONS[kind]`). -/
  action : Option Nat
  /-- `kind`, `target`, `continues` and `continuesVersion`: with `author`, the
  parts every version keeps. -/
  identity : Nat
  /-- Everything but `grant` (`withoutGrant`). -/
  rest : Nat
deriving DecidableEq, Repr

structure ObjVer where
  id : Option Nat
  controller : Option Nat
  asset : Bool
  registry : Option Nat
  validUntil : Bool
  deactivated : Bool
  /-- `none` when `memeplex` is undefined. -/
  memeplex : Option Mx
  /-- `validateObject(memeplex)`. -/
  validity : Validity
  anchor : Anchor
  signer : Option Nat
deriving DecidableEq, Repr

inductive Unattributed
  | notAnObject
  | invalid
  | grantMismatch
  | grantVoid
  | author
  | publisher
  | registry
  | expiresByRegistration
  | identity
  | authority
  | followsUnattributed
deriving DecidableEq, Repr

/-- The outcomes other than `attributed`. -/
inductive Stop
  | pending
  | unsupported
  | unattributed (reason : Unattributed) (validity : Option Nat) (grant : Option GrantVoid)
      (authority : Option Authority)
deriving DecidableEq, Repr

inductive VersionOutcome
  | attributed (at_ : Stamp)
  | stopped (s : Stop)
deriving DecidableEq, Repr

def fail (r : Unattributed) : Stop := .unattributed r none none none

/-- `Publisher`: who holds the object and on which registry. A grant whose
creation is not anchored has no scopes yet. -/
inductive Holder
  | own (author : Option Nat) (registry : Nat)
  | granted (grant client registry : Nat) (authority : Option (List Scope × List Stamp))
deriving DecidableEq, Repr

def Holder.controller : Holder → Option Nat
  | .own author _ => author
  | .granted _ client _ _ => some client

def Holder.grant : Holder → Option Nat
  | .own _ _ => none
  | .granted g _ _ _ => some g

def Holder.registry : Holder → Nat
  | .own _ r => r
  | .granted _ _ r _ => r

/-- `publisher.at(version, kind)`. -/
def Holder.at (h : Holder) (a : Anchor) (action : Option Nat) : Except Stop Stamp :=
  match h with
  | .own _ registry =>
    match positionOn a registry with
    | some p => .ok p
    | none => .error .pending
  | .granted _ _ registry authority =>
    match positionOn a registry, authority with
    | some p, some (scopes, ends) =>
      match authorityAt scopes ends p action with
      | .permitted => .ok p
      | x => .error (.unattributed .authority none none (some x))
    | _, _ => .error .pending

/-- The DID of a grant history: its first version's `didDocument.id`. -/
def historyId : List GrantVer → Option Nat
  | [] => none
  | v :: _ => v.id

/-- `held.get(grant)`: the last history handed over with that DID. -/
def heldOf (grants : List (List GrantVer)) (g : Nat) : Option (List GrantVer) :=
  (grants.filter (fun h => decide (historyId h = some g))).getLast?

/-- Some version of the object names the grant. -/
def named (obj : List ObjVer) (g : Nat) : Bool :=
  obj.any (fun v => decide ((v.memeplex.bind (·.grant)) = some g))

/-- A nonempty history was handed over that is of no grant the object names. -/
def unnamed (obj : List ObjVer) (grants : List (List GrantVer)) : Bool :=
  grants.any fun h => match h with
    | [] => false
    | v :: _ => match v.id with
      | none => true
      | some d => !named obj d

/-- The checks of `holder` once the grant is read. -/
def grantHolder (g : Nat) (stated : Mx) (controller registry : Option Nat) (wrong : Unattributed)
    (user client reg : Nat) (authority : Option (List Scope × List Stamp)) : Except Stop Holder :=
  if some user ≠ stated.author then .error (fail .author)
  else if controller ≠ some client then .error (fail wrong)
  else if registry ≠ some reg then .error (fail .registry)
  else .ok (.granted g client reg authority)

/-- `holder(stated, controller, registry, wrong)`. -/
def holderOf (grants : List (List GrantVer)) (stated : Mx) (controller registry : Option Nat)
    (wrong : Unattributed) : Except Stop Holder :=
  match stated.grant with
  | none =>
    if controller ≠ stated.author then .error (fail wrong)
    else match registry with
      | some r => if permitted r then .ok (.own stated.author r) else .error (fail .registry)
      | none => .error (fail .registry)
  | some g =>
    match heldOf grants g with
    | none => .error (fail .grantMismatch)
    | some history =>
      match readGrant history with
      | .unsupported => .error .unsupported
      | .void r => .error (.unattributed .grantVoid none (some r) none)
      | .pending user client reg => grantHolder g stated controller registry wrong user client reg none
      | .valid user client reg scopes ends =>
        grantHolder g stated controller registry wrong user client reg (some (scopes, ends))

/-- The object of a version that is not a deletion, if it is valid. -/
def validated (v : ObjVer) : Except Stop Mx :=
  match v.validity, v.memeplex with
  | .valid, some m => .ok m
  | .valid, none => .error (.unattributed .invalid none none none)
  | .unsupported, _ => .error .unsupported
  | .invalid d, _ => .error (.unattributed .invalid (some d) none none)

/-- The result of checking one version: its position, and the holder and
object that later versions are held to. -/
abbrev Checked := Except Stop (Stamp × Holder × Mx)

def withHolder (h : Holder) (m : Mx) (r : Except Stop Stamp) : Checked :=
  match r with
  | .ok p => .ok (p, h, m)
  | .error s => .error s

/-- The checks of the creation. -/
def creationStep (obj : List ObjVer) (grants : List (List GrantVer)) (c : ObjVer) : Checked :=
  if !c.asset || c.memeplex.isNone then .error (fail .notAnObject)
  else match validated c with
  | .error s => .error s
  | .ok m =>
    if unnamed obj grants then .error (fail .grantMismatch)
    else match holderOf grants m c.controller c.registry .publisher with
    | .error s => .error s
    | .ok h =>
      if c.validUntil then .error (fail .expiresByRegistration)
      else withHolder h m (h.at c.anchor m.action)

/-- The checks of a version after the creation, held by `holding`, after the
object `m`. -/
def updateStep (grants : List (List GrantVer)) (holding : Holder) (m : Mx) (v : ObjVer) : Checked :=
  if v.deactivated then withHolder holding m (holding.at v.anchor none)
  else match validated v with
  | .error s => .error s
  | .ok n =>
    if v.validUntil then .error (fail .expiresByRegistration)
    else if n.author ≠ m.author ∨ n.identity ≠ m.identity ∨ v.registry ≠ some holding.registry then
      .error (fail .identity)
    -- An edit: the same holder, under the same grant or none.
    else if v.controller = holding.controller ∧ n.grant = m.grant then
      withHolder holding n (holding.at v.anchor none)
    -- A handover: another holder and nothing else changed.
    else if n.rest ≠ m.rest then .error (fail .identity)
    else match holderOf grants n v.controller v.registry .identity with
      | .error s => .error s
      | .ok h => withHolder h n (h.at v.anchor none)

/-- Every version from the one that stops on shares its outcome, or follows an
unattributed one. -/
def Stop.follows : Stop → Stop
  | .unattributed .. => fail .followsUnattributed
  | s => s

def stopAt (s : Stop) (n : Nat) : List VersionOutcome :=
  .stopped s :: List.replicate n (.stopped s.follows)

def loop (grants : List (List GrantVer)) (holding : Holder) (m : Mx) : List ObjVer → List VersionOutcome
  | [] => []
  | v :: vs =>
    match updateStep grants holding m v with
    | .ok (p, h, n) => .attributed p :: loop grants h n vs
    | .error s => stopAt s vs.length

/-- `attribute(object, grants).versions`: the outcome of each version. -/
def attributeVersions (obj : List ObjVer) (grants : List (List GrantVer)) : List VersionOutcome :=
  match obj with
  | [] => []
  | c :: rest =>
    match creationStep obj grants c with
    | .ok (p, h, m) => .attributed p :: loop grants h m rest
    | .error s => stopAt s rest.length

end Memeplex
