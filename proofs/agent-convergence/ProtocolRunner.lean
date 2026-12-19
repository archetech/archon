import ProtocolResult

set_option warningAsError true
namespace Archon

/-! JSON rendering of `protocolResult` for the randomized differential check.
The caller supplies each DID's operation IDs by rank, its component atoms (which
are JSON text already) and the registry names, so the output can be compared
directly with what the Gatekeepers resolve. Nothing here is used by a proof. -/

def jsonArray (xs : List String) : String := "[" ++ ",".intercalate xs ++ "]"

def jsonString (s : String) : String := "\"" ++ s ++ "\""

def jsonBool (b : Bool) : String := if b then "true" else "false"

def renderCutoff (names : Nat → String) : ReceiptCutoffView → String
  | .unconfirmed => "{\"kind\":\"unconfirmed\"}"
  | .unanchored registry time =>
    "{\"kind\":\"unanchored\",\"registry\":" ++ (registry.map (jsonString ∘ names)).getD "null" ++
      ",\"time\":" ++ toString time ++ "}"
  | .chain c =>
    "{\"kind\":\"chain\",\"registry\":" ++ jsonString (names c.registry) ++ ",\"ordinal\":" ++
      jsonArray (c.ordinal.map toString) ++ ",\"time\":" ++ toString c.time ++
      ",\"registration\":" ++ jsonBool c.registration ++ "}"

def renderReceiptView (ids : Nat → String) (names : Nat → String) (view : AgentReceiptView) : String :=
  "{\"operation\":" ++ jsonString (ids view.operation) ++ ",\"matching\":" ++ jsonBool view.matching ++
    ",\"cutoff\":" ++ renderCutoff names view.cutoff ++ "}"

/-- A deleted asset has no document atom; it is rendered as `null`. -/
def renderProtocolDID (ids : Nat → String) (atoms : Nat → String) (names : Nat → String) :
    ProtocolDIDResult → String
  | none => "null"
  | some (.inl (history, state, views)) =>
    "{\"kind\":\"agent\",\"history\":" ++ jsonArray (history.map (jsonString ∘ ids)) ++
      ",\"components\":" ++ (state.map fun ((document, data, registration), _) =>
        "{\"didDocument\":" ++ atoms document ++ ",\"didDocumentData\":" ++ atoms data ++
          ",\"didDocumentRegistration\":" ++ atoms registration ++ "}").getD "null" ++
      ",\"deactivated\":" ++ jsonBool ((state.map Prod.snd).getD false) ++
      ",\"receiptView\":" ++ jsonArray (views.map (renderReceiptView ids names)) ++ "}"
  | some (.inr ((history, state), views)) =>
    "{\"kind\":\"asset\",\"history\":" ++ jsonArray (history.map (jsonString ∘ ids)) ++
      ",\"components\":" ++ (state.map fun (document, data, registration) =>
        "{\"didDocument\":" ++ (document.map (atoms ∘ AssetDocument.payload)).getD "null" ++
          ",\"didDocumentData\":" ++ atoms data ++ ",\"didDocumentRegistration\":" ++ atoms registration ++ "}").getD "null" ++
      ",\"deactivated\":" ++ jsonBool ((state.map fun s => s.1.isNone).getD false) ++
      ",\"receiptView\":" ++ jsonArray (views.map (renderReceiptView ids names)) ++ "}"

/-- Every DID of a model, in slot order, or `null` if reconciliation ran out of fuel. -/
def renderProtocolRun (w : ProtocolModel n) (ids atoms : Nat → Nat → String) (names : Nat → String)
    (run : Option (ProtocolRecords n α)) : String :=
  match run with
  | none => "null"
  | some records => jsonArray ((List.finRange n).map fun i =>
      renderProtocolDID (ids i.val) (atoms i.val) names (protocolResult w records i))

end Archon
