import SyncExchange

set_option warningAsError true

namespace Archon.Sync.Run

/-! Runs `wants` and `answer` of `SyncExchange` on concrete nodes and prints the
result, for the bridge test `tests/mediators/hyperswarm-reconcile-bridge.test.ts`.
The test numbers the DIDs and CIDs of each case from 0, writes the cases as a
generated Lean file that imports this module, and compares what it prints with
what the mediator's `Reconciler` asked for and sent. Nothing here is used by a
proof. -/

/-- A node as the test reads it from a Gatekeeper: the DIDs that have a head,
each DID's accepted history newest first (indexed by DID, empty for a DID
without a head), and every operation in the candidate journal. -/
structure NodeInput where
  dids : List Nat
  histories : List (List Op)
  evidence : List Op

def NodeInput.node (n : NodeInput) : Node :=
  ⟨n.dids, fun d => n.histories.getD d [], n.evidence⟩

/-- One exchange: `requester` sends `sync` and `answerer` answers it. The DIDs
are `0 … dids - 1` and the CIDs `0 … cids - 1`. `bucketOf` gives each DID's
bucket under the requester's bucket count `buckets`, as the mediator computes
it. `summary` says whether the requester's `sync` carried a summary. -/
structure Case where
  label : String
  dids : Nat
  cids : Nat
  buckets : Nat
  bucketOf : List Nat
  summary : Bool
  requester : NodeInput
  answerer : NodeInput

/-- `xs` as the digits of a number in base `base`, least significant first. It
is injective on lists of one length whose entries are below `base`. -/
def digits (base : Nat) (xs : List Nat) : Nat :=
  xs.foldr (fun x acc => x + base * acc) 0

def optionCode : Option Nat → Nat
  | none => 0
  | some n => n + 1

/-- The bucket rules of a case. A bucket's digest encodes the head of every DID
of the case (none outside the bucket), and the root encodes every bucket's
digest, so neither collides and `NoCollision` holds for these nodes. The sent
digest is the whole digest. -/
def Case.hashing (c : Case) : Hashing where
  bucket d := c.bucketOf.getD d 0
  digest f := digits (c.cids + 1) ((List.range c.dids).map (optionCode ∘ f))
  trunc := id
  root g := digits ((c.cids + 1) ^ c.dids) ((List.range c.buckets).map g)

/-- A decidable form of `Chain`. -/
def isChain : List Op → Bool
  | [] => false
  | [g] => g.previd.isNone
  | o :: p :: rest => o.previd == some p.cid && isChain (p :: rest)

/-- A decidable form of `WellFormed` over the DIDs of a case. -/
def wellFormed (dids : Nat) (n : Node) : Bool :=
  n.dids.all (fun d => isChain (n.history d) && (n.history d).all n.evidence.contains) &&
    (List.range dids).all (fun d => n.dids.contains d || (n.history d).isEmpty)

/-- The DIDs the requester sends in `want` messages: none for a `sync` without
a summary, which is answered with a full export, and none when the roots are
equal, which is answered with `sync-done`. -/
def requested (c : Case) : List Nat :=
  let H := c.hashing
  let R := c.requester.node
  let S := c.answerer.node
  if c.summary && rootOf H R != rootOf H S then wants H R S else []

/-- The CIDs of the operations the answerer sends, with nothing changing
during the exchange. -/
def transferred (c : Case) : List Nat :=
  (answer c.hashing c.requester.node c.answerer.node c.answerer.node c.summary).map Op.cid

def jsonArray (xs : List Nat) : String := "[" ++ ",".intercalate (xs.map toString) ++ "]"

def jsonBool (b : Bool) : String := if b then "true" else "false"

/-- One line per case: its label, whether both nodes are well formed, the DIDs
requested and the CIDs transferred. -/
def render (c : Case) : String :=
  c.label ++ " " ++
    jsonBool (wellFormed c.dids c.requester.node && wellFormed c.dids c.answerer.node) ++ " " ++
    jsonArray (requested c) ++ " " ++ jsonArray (transferred c)

def run (cases : List Case) : IO Unit := do
  for c in cases do
    IO.println (render c)

end Archon.Sync.Run
