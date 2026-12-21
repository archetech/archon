use anyhow::{Context, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use cid::Cid;
use k256::ecdsa::{signature::hazmat::PrehashVerifier, Signature as K256Signature, VerifyingKey};
use multihash_codetable::{Code, MultihashDigest};
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::sync::{Mutex, OnceLock};

use crate::{
    is_valid_registry, Config,
};

/// Validate a `did:<method>:<cid>` DID, mirroring the TypeScript `isValidDID`: the string must
/// start with `did:`, have at least three `:`-separated segments, and its final segment must parse
/// as a valid CID. Lets the conformant surface return 400 `invalidDid` (rather than 404) for a
/// syntactically-`did:` DID whose CID suffix is malformed.
pub(crate) fn is_valid_did(did: &str) -> bool {
    if !did.starts_with("did:") {
        return false;
    }
    if did.split(':').count() < 3 {
        return false;
    }
    did.rsplit(':')
        .next()
        .map(|suffix| Cid::try_from(suffix).is_ok())
        .unwrap_or(false)
}

pub(crate) fn infer_event_did(config: &Config, event: &Value) -> Result<String> {
    infer_event_did_with_cid(config, event, None)
}

/// As `infer_event_did`, for a caller that already knows the operation's CID.
pub(crate) fn infer_event_did_with_cid(
    config: &Config,
    event: &Value,
    cid: Option<&str>,
) -> Result<String> {
    let operation = event.get("operation").context("missing event.operation")?;
    let did = match operation["type"].as_str() {
        Some("create") => match cid {
            Some(cid) => did_for_cid(config, operation, cid),
            None => generate_did_from_operation(config, operation)?,
        },
        Some("update" | "delete") => operation["did"].as_str().filter(|did| !did.is_empty())
            .context("missing operation DID")?.to_string(),
        _ => anyhow::bail!("invalid operation type"),
    };
    anyhow::ensure!(event.get("did").is_none_or(|claimed| claimed.as_str() == Some(&did)),
        "event DID does not match operation target");
    Ok(did)
}

pub(crate) fn ensure_event_opid(event: &mut Value) -> Result<String> {
    let operation = event.get("operation").context("missing event.operation")?;
    let opid = generate_json_cid(operation)?;
    event["opid"] = Value::String(opid.clone());
    Ok(opid)
}

// Chain ordinals share JavaScript's exactly representable integer domain.
pub(crate) const MAX_ORDINAL_COMPONENT: u64 = 9_007_199_254_740_991;

pub(crate) fn ordinal_component(value: &Value) -> Option<u64> {
    value.as_u64().or_else(|| {
        value
            .as_f64()
            .filter(|number| {
                number.is_finite()
                    && *number >= 0.0
                    && number.fract() == 0.0
                    && *number <= MAX_ORDINAL_COMPONENT as f64
            })
            .map(|number| number as u64)
    })
}

pub(crate) fn valid_chain_ordinal(value: Option<&Value>) -> bool {
    value.and_then(Value::as_array).is_some_and(|items| {
        !items.is_empty()
            && items.iter().all(|item| {
                ordinal_component(item).is_some_and(|number| number <= MAX_ORDINAL_COMPONENT)
            })
    })
}

pub(crate) fn valid_unanchored_ordinal(value: Option<&Value>) -> bool {
    value.and_then(Value::as_array).is_some_and(|items| {
        items.iter().all(|item| {
            ordinal_component(item).is_some_and(|number| number <= MAX_ORDINAL_COMPONENT)
        })
    })
}

// Keep batch prefixes extensible: registry-specific components may occur
// between index and the operation index appended by CID ingress.
pub(crate) fn has_chain_metadata(ordinal: Option<&Value>, registration: Option<&Value>, batch: bool) -> bool {
    if !valid_chain_ordinal(ordinal) { return false; }
    let items = ordinal.and_then(Value::as_array).unwrap();
    if items.len() < if batch { 2 } else { 3 } { return false; }
    let Some(anchor) = registration.and_then(Value::as_object) else { return false; };
    anchor.get("height").and_then(ordinal_component) == ordinal_component(&items[0])
        && anchor.get("index").and_then(ordinal_component) == ordinal_component(&items[1])
        && ["txid", "batch"].iter().all(|key| anchor.get(*key).and_then(Value::as_str).is_some_and(|s| !s.is_empty()))
        && (batch || anchor.get("opidx").and_then(ordinal_component) == items.last().and_then(ordinal_component))
}

pub(crate) fn record_has_chain_metadata(event: &crate::EventRecord) -> bool {
    has_chain_metadata(event.ordinal.as_ref().map(|items| serde_json::json!(items)).as_ref(), event.registration.as_ref(), false)
}

pub(crate) fn verify_event_shape(event: &Value) -> bool {
    let Some(registry) = event.get("registry").and_then(Value::as_str) else {
        return false;
    };
    if !is_valid_registry(registry) {
        return false;
    }

    let valid_ordinal = if crate::is_unanchored_registry(registry) {
        event.get("ordinal").is_none() || valid_unanchored_ordinal(event.get("ordinal"))
    } else {
        has_chain_metadata(event.get("ordinal"), event.get("registration"), false)
    };
    if !valid_ordinal {
        return false;
    }

    let Some(event_time) = event.get("time").and_then(Value::as_str) else {
        return false;
    };
    if !verify_date_format(Some(event_time)) {
        return false;
    }

    let Some(operation) = event.get("operation") else {
        return false;
    };
    if exceeds_operation_size(operation) {
        return false;
    }
    if !verify_proof_format(operation.get("proof")) {
        return false;
    }
    let Some(op_type) = operation.get("type").and_then(Value::as_str) else {
        return false;
    };
    match op_type {
        "create" => {
            operation
                .get("created")
                .and_then(Value::as_str)
                .is_some_and(|value| !value.is_empty())
                && operation.get("registration").is_some()
                && operation
                    .get("registration")
                    .and_then(|value| value.get("registry"))
                    .and_then(Value::as_str)
                    .map(is_valid_registry)
                    .unwrap_or(false)
                && operation
                    .get("registration")
                    .and_then(|value| value.get("version"))
                    .and_then(Value::as_i64)
                    == Some(1)
                && matches!(
                    operation
                        .get("registration")
                        .and_then(|value| value.get("type"))
                        .and_then(Value::as_str),
                    Some("agent" | "asset")
                )
                && match operation
                    .get("registration")
                    .and_then(|value| value.get("type"))
                    .and_then(Value::as_str)
                {
                    Some("agent") => operation.get("publicJwk").is_some(),
                    Some("asset") => {
                        let controller = operation.get("controller").and_then(Value::as_str);
                        let signer = operation
                            .get("proof")
                            .and_then(|value| value.get("verificationMethod"))
                            .and_then(Value::as_str)
                            .and_then(|verification_method| verification_method.split('#').next());
                        controller.is_some() && controller == signer
                    }
                    _ => false,
                }
        }
        "update" => {
            operation.get("did").and_then(Value::as_str).is_some()
                && operation
                    .get("doc")
                    .map(|doc| {
                        let has_doc_payload = valid_update_components(doc);
                        let id_matches = match (
                            doc.get("didDocument")
                                .and_then(|value| value.get("id"))
                                .and_then(Value::as_str),
                            operation.get("did").and_then(Value::as_str),
                        ) {
                            (Some(doc_id), Some(operation_did)) => doc_id == operation_did,
                            _ => true,
                        };
                        has_doc_payload && id_matches
                    })
                    .unwrap_or(false)
        }
        "delete" => {
            operation.get("did").and_then(Value::as_str).is_some()
        }
        _ => false,
    }
}

fn verify_did_format(did: &str) -> bool {
    did.starts_with("did:")
}

// Version 1 measures JSON.stringify(operation).length, including the proof:
// UTF-16 code units after JSON escaping, not UTF-8 bytes. Count without building
// the serialized operation, and stop as soon as the fixed budget is exhausted.
const MAX_OPERATION_CODE_UNITS: usize = 65_536;

fn exceeds_operation_size(operation: &Value) -> bool {
    exceeds_json_size(operation, MAX_OPERATION_CODE_UNITS)
}

fn exceeds_json_size(value: &Value, limit: usize) -> bool {
    fn take(remaining: &mut usize, count: usize) -> bool {
        match remaining.checked_sub(count) {
            Some(next) => {
                *remaining = next;
                true
            }
            None => false,
        }
    }

    fn string(value: &str, remaining: &mut usize) -> bool {
        take(remaining, 2)
            && value.chars().all(|ch| {
                let count = match ch {
                    '\"' | '\\' | '\u{0008}' | '\u{000c}' | '\n' | '\r' | '\t' => 2,
                    '\u{0000}'..='\u{001f}' => 6,
                    _ => ch.len_utf16(),
                };
                take(remaining, count)
            })
    }

    fn visit(value: &Value, remaining: &mut usize) -> bool {
        match value {
            Value::Null => take(remaining, 4),
            Value::Bool(v) => take(remaining, if *v { 4 } else { 5 }),
            // JSON.parse uses binary64 numbers, and JSON.stringify uses
            // ECMAScript number formatting (e.g. 1.0 -> 1, 1e-6 -> 0.000001).
            // This affects size only; operation CID/signature rules are unchanged.
            Value::Number(v) => {
                let mut buffer = ryu_js::Buffer::new();
                take(remaining, buffer.format(v.as_f64().unwrap()).len())
            }
            Value::String(v) => string(v, remaining),
            Value::Array(items) => {
                take(remaining, 2 + items.len().saturating_sub(1))
                    && items.iter().all(|v| visit(v, remaining))
            }
            Value::Object(map) => {
                // Member order changes no lengths. Include commas and colons.
                take(remaining, 2 + map.len().saturating_sub(1) + map.len())
                    && map
                        .iter()
                        .all(|(k, v)| string(k, remaining) && visit(v, remaining))
            }
        }
    }

    let mut remaining = limit;
    !visit(value, &mut remaining)
}

pub(crate) fn verify_date_format(time: Option<&str>) -> bool {
    time.and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
        .is_some()
}

pub(crate) fn verify_proof_format(proof: Option<&Value>) -> bool {
    let Some(proof) = proof else {
        return false;
    };
    // Two accepted labels. The legacy one is permanent -- every operation ever
    // anchored was signed under it -- and says the payload is the document
    // alone. The Data Integrity one says the proof configuration is signed with
    // it, which is what binds `created` and `proofPurpose`.
    if !is_operation_proof_type(proof) {
        return false;
    }
    if !verify_date_format(proof.get("created").and_then(Value::as_str)) {
        return false;
    }
    // An operation exercises control over a DID document, which is what
    // `capabilityInvocation` names and what a node emits. The other two are what
    // this accepted before, and refusing either would reject an operation
    // already anchored -- which each node replays on restart.
    if !matches!(
        proof.get("proofPurpose").and_then(Value::as_str),
        Some("capabilityInvocation" | "authentication" | "assertionMethod")
    ) {
        return false;
    }
    let Some(verification_method) = proof.get("verificationMethod").and_then(Value::as_str) else {
        return false;
    };
    if !verification_method.contains('#') {
        return false;
    }
    let did = verification_method.split('#').next().unwrap_or_default();
    if !did.is_empty() && !verify_did_format(did) {
        return false;
    }
    proof
        .get("proofValue")
        .and_then(Value::as_str)
        .is_some_and(|value| !value.is_empty())
}

pub(crate) const ARCHON_SECP256K1_CRYPTOSUITE: &str = "archon-ecdsa-secp256k1-jcs-2026";
pub(crate) const LEGACY_PROOF_TYPE: &str = "EcdsaSecp256k1Signature2019";

fn is_operation_proof_type(proof: &Value) -> bool {
    match proof.get("type").and_then(Value::as_str) {
        Some(LEGACY_PROOF_TYPE) => true,
        Some("DataIntegrityProof") => {
            proof.get("cryptosuite").and_then(Value::as_str) == Some(ARCHON_SECP256K1_CRYPTOSUITE)
        }
        _ => false,
    }
}

// What the proof signs, which its own type decides.
//
// The legacy type signs the operation alone, leaving every member of the proof
// outside the signature -- `created` selects the controller document version
// that authorizes an asset operation, so a third party could move it (#1087).
// The Archon suite signs the proof configuration alongside the operation,
// concatenating the two digests and hashing once more because ECDSA signs a
// 32-byte digest where Ed25519 takes the message.
fn operation_message_hash(operation: &Value) -> Result<String> {
    let unsecured = value_without_proof(operation);
    let proof = operation
        .get("proof")
        .context("Invalid operation: proof")?;

    if proof.get("type").and_then(Value::as_str) == Some(LEGACY_PROOF_TYPE) {
        return generate_message_hash(&unsecured);
    }

    let mut config = proof.clone();

    if let Some(object) = config.as_object_mut() {
        object.remove("proofValue");
    }

    let digests = format!(
        "{}{}",
        generate_message_hash(&config)?,
        generate_message_hash(&unsecured)?
    );
    let bytes = hex_to_bytes(&digests).context("Invalid operation: proof")?;
    let hash = Code::Sha2_256.digest(&bytes);

    Ok(bytes_to_hex(hash.digest()))
}

// A DID URL, whichever form it was written in. A proof names its key absolutely
// (`did:cid:...#key-1`) or relatively (`#key-1`), and a document may list it
// either way, so the two are compared as URLs rather than as strings.
pub(crate) fn absolute_key_id(reference: &str, did: &str) -> String {
    if reference.starts_with('#') {
        format!("{did}{reference}")
    } else {
        reference.to_string()
    }
}

// The key the proof names, which is not always the first one. Rotation replaces
// the identity key in place, so index 0 has been right for every operation
// anchored so far -- but a DID that publishes a second key could not sign with
// it, and a purpose can only be enforced against a key that was looked up
// (#1130).
//
// None rather than an error: an operation naming a key the document does not
// list has not verified, and an error means "Invalid operation" on the import
// path, which defers -- such an operation would be retried forever instead of
// refused.
fn operation_key<'a>(doc: &'a Value, proof: &Value) -> Option<&'a Value> {
    let did_document = doc.get("didDocument")?;
    let did = did_document.get("id").and_then(Value::as_str).unwrap_or_default();
    let named = proof.get("verificationMethod").and_then(Value::as_str)?;
    let target = absolute_key_id(named, did);

    did_document
        .get("verificationMethod")
        .and_then(Value::as_array)?
        .iter()
        .find(|method| {
            method
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(|id| absolute_key_id(id, did) == target)
        })
        .and_then(|method| method.get("publicKeyJwk"))
}

// An update replaces whole components: it supplies at least one, and none is
// null.
pub(crate) fn valid_update_components(doc: &Value) -> bool {
    let supplied: Vec<&Value> = ["didDocument", "didDocumentData", "didDocumentRegistration"]
        .iter()
        .filter_map(|name| doc.get(*name))
        .collect();
    doc.is_object() && !supplied.is_empty() && supplied.iter().all(|value| !value.is_null())
}

fn value_without_proof(value: &Value) -> Value {
    let mut copy = value.clone();
    if let Some(object) = copy.as_object_mut() {
        object.remove("proof");
    }
    copy
}

fn base64url_to_bytes(value: &str) -> Result<Vec<u8>> {
    URL_SAFE_NO_PAD
        .decode(value)
        .with_context(|| "invalid base64url")
}

pub(crate) fn public_jwk_to_sec1_bytes(public_jwk: &Value) -> Result<Vec<u8>> {
    if public_jwk.get("kty").and_then(Value::as_str) != Some("EC") {
        anyhow::bail!("Invalid operation: publicJwk");
    }
    if public_jwk.get("crv").and_then(Value::as_str) != Some("secp256k1") {
        anyhow::bail!("Invalid operation: publicJwk");
    }

    let x_bytes = base64url_to_bytes(
        public_jwk
            .get("x")
            .and_then(Value::as_str)
            .context("Invalid operation: publicJwk")?,
    )?;
    let y_bytes = base64url_to_bytes(
        public_jwk
            .get("y")
            .and_then(Value::as_str)
            .context("Invalid operation: publicJwk")?,
    )?;

    if x_bytes.len() != 32 || y_bytes.len() != 32 {
        anyhow::bail!("Invalid operation: publicJwk");
    }

    let prefix = if y_bytes.last().copied().unwrap_or_default() % 2 == 0 {
        0x02
    } else {
        0x03
    };

    let mut compressed = Vec::with_capacity(33);
    compressed.push(prefix);
    compressed.extend_from_slice(&x_bytes);
    Ok(compressed)
}

/// The number of verification results `verify_sig` keeps.
pub(crate) const VERIFICATION_MEMO_SIZE: usize = 4096;

/// Results of `verify_sig`, keyed by the message hash, the proof value as given and the
/// compressed key. Verification is a pure function of these, so the memo is shared by every
/// Gatekeeper in the process: a repeated verification returns the stored result. Only results
/// are stored; an input that fails to parse fails again each time.
struct VerificationMemo {
    results: HashMap<String, bool>,
    order: VecDeque<String>,
}

impl VerificationMemo {
    fn get(&self, key: &str) -> Option<bool> {
        self.results.get(key).copied()
    }

    fn insert(&mut self, key: String, valid: bool) {
        if self.results.contains_key(&key) {
            return;
        }
        while self.order.len() >= VERIFICATION_MEMO_SIZE {
            if let Some(oldest) = self.order.pop_front() {
                self.results.remove(&oldest);
            }
        }
        self.order.push_back(key.clone());
        self.results.insert(key, valid);
    }
}

fn verification_memo() -> &'static Mutex<VerificationMemo> {
    static MEMO: OnceLock<Mutex<VerificationMemo>> = OnceLock::new();
    MEMO.get_or_init(|| {
        Mutex::new(VerificationMemo {
            results: HashMap::new(),
            order: VecDeque::new(),
        })
    })
}

#[cfg(test)]
pub(crate) fn verification_memo_len() -> usize {
    verification_memo()
        .lock()
        .map(|memo| memo.results.len())
        .unwrap_or(0)
}

fn verify_sig(msg_hash_hex: &str, proof_value: &str, public_jwk: &Value) -> Result<bool> {
    let msg_hash = hex_to_bytes(msg_hash_hex)?;
    // proof_value and the JWK are caller-supplied data; a parse failure is a validation error,
    // not an internal fault. Carry the "Invalid operation" convention so it classifies as such.
    let sig_bytes =
        base64url_to_bytes(proof_value).with_context(|| "Invalid operation: proof")?;
    let compressed_key =
        public_jwk_to_sec1_bytes(public_jwk).with_context(|| "Invalid operation: publicJwk")?;
    // A stored result means these same inputs already parsed below and verified to it.
    let memo_key = format!(
        "{msg_hash_hex}:{proof_value}:{}",
        bytes_to_hex(&compressed_key)
    );
    if let Some(valid) = verification_memo()
        .lock()
        .ok()
        .and_then(|memo| memo.get(&memo_key))
    {
        return Ok(valid);
    }
    let verifying_key = VerifyingKey::from_sec1_bytes(&compressed_key)
        .with_context(|| "Invalid operation: publicJwk")?;
    let signature =
        K256Signature::from_slice(&sig_bytes).with_context(|| "Invalid operation: proof")?;
    let valid = verifying_key.verify_prehash(&msg_hash, &signature).is_ok();
    if let Ok(mut memo) = verification_memo().lock() {
        memo.insert(memo_key, valid);
    }
    Ok(valid)
}

fn hex_to_bytes(value: &str) -> Result<Vec<u8>> {
    if !value.len().is_multiple_of(2) {
        anyhow::bail!("invalid hex");
    }
    (0..value.len())
        .step_by(2)
        .map(|index| {
            u8::from_str_radix(&value[index..index + 2], 16).with_context(|| "invalid hex")
        })
        .collect()
}

fn bytes_to_hex(bytes: &[u8]) -> String {
    let mut encoded = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        encoded.push_str(&format!("{byte:02x}"));
    }
    encoded
}

pub(crate) fn verify_create_operation_impl(
    operation: &Value,
    controller_doc: Option<&Value>,
) -> Result<bool> {
    if operation.is_null() {
        anyhow::bail!("Invalid operation: missing");
    }
    if exceeds_operation_size(operation) {
        anyhow::bail!("Invalid operation: size");
    }
    if operation.get("type").and_then(Value::as_str) != Some("create") {
        anyhow::bail!(
            "Invalid operation: type={}",
            operation
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
        );
    }
    if !verify_date_format(operation.get("created").and_then(Value::as_str)) {
        anyhow::bail!(
            "Invalid operation: created={}",
            operation
                .get("created")
                .and_then(Value::as_str)
                .unwrap_or_default()
        );
    }

    let registration = operation
        .get("registration")
        .context("Invalid operation: registration")?;
    let version = registration
        .get("version")
        .and_then(Value::as_i64)
        .ok_or_else(|| anyhow::anyhow!("Invalid operation: registration.version=null"))?;
    if version != 1 {
        anyhow::bail!("Invalid operation: registration.version={version}");
    }
    let reg_type = registration
        .get("type")
        .and_then(Value::as_str)
        .context("Invalid operation: registration.type")?;
    if !matches!(reg_type, "agent" | "asset") {
        anyhow::bail!("Invalid operation: registration.type={reg_type}");
    }
    let registry = registration
        .get("registry")
        .and_then(Value::as_str)
        .context("Invalid operation: registration.registry")?;
    if !is_valid_registry(registry) {
        anyhow::bail!("Invalid operation: registration.registry={registry}");
    }
    if !verify_proof_format(operation.get("proof")) {
        anyhow::bail!("Invalid operation: proof");
    }

    let proof = operation.get("proof").context("Invalid operation: proof")?;
    if reg_type == "agent"
        && proof.get("verificationMethod").and_then(Value::as_str) != Some("#key-1")
    {
        anyhow::bail!(
            "Invalid operation: proof.verificationMethod must be #key-1 for agent create"
        );
    }
    if let Some(valid_until) = registration.get("validUntil").and_then(Value::as_str) {
        if !verify_date_format(Some(valid_until)) {
            anyhow::bail!("Invalid operation: registration.validUntil={valid_until}");
        }
    }

    let msg_hash = operation_message_hash(operation)?;
    let proof_value = proof
        .get("proofValue")
        .and_then(Value::as_str)
        .context("Invalid operation: proof")?;

    if reg_type == "agent" {
        let public_jwk = operation
            .get("publicJwk")
            .context("Invalid operation: publicJwk")?;
        return verify_sig(&msg_hash, proof_value, public_jwk);
    }

    let controller_did = proof
        .get("verificationMethod")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .split('#')
        .next()
        .unwrap_or_default()
        .to_string();
    if operation.get("controller").and_then(Value::as_str) != Some(controller_did.as_str()) {
        anyhow::bail!("Invalid operation: signer is not controller");
    }

    let controller_doc = controller_doc.unwrap_or(&Value::Null);

    if controller_doc
        .get("didDocumentRegistration")
        .and_then(|value| value.get("registry"))
        .and_then(Value::as_str)
        == Some("local")
        && registry != "local"
    {
        anyhow::bail!("Invalid operation: non-local registry={registry}");
    }

    // Absent means the controller has not been imported yet, which the import
    // state machine defers on. An empty array is a document with no keys, which
    // is a refusal rather than a reason to wait.
    if controller_doc
        .get("didDocument")
        .and_then(|value| value.get("verificationMethod"))
        .is_none()
    {
        anyhow::bail!("Invalid operation: didDocument missing verificationMethod");
    }

    let Some(public_jwk) = operation_key(controller_doc, proof) else {
        return Ok(false);
    };

    verify_sig(&msg_hash, proof_value, public_jwk)
}

pub(crate) fn verify_update_operation_impl(
    operation: &Value,
    doc: &Value,
) -> Result<bool> {
    if exceeds_operation_size(operation) {
        anyhow::bail!("Invalid operation: size");
    }
    if !verify_proof_format(operation.get("proof")) {
        anyhow::bail!("Invalid operation: proof");
    }
    if doc.get("didDocument").is_none() {
        anyhow::bail!("Invalid operation: doc.didDocument");
    }
    if doc
        .get("didDocumentMetadata")
        .and_then(|value| value.get("deactivated"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        anyhow::bail!("Invalid operation: DID deactivated");
    }

    if doc
        .get("didDocument")
        .and_then(|value| value.get("verificationMethod"))
        .is_none()
    {
        anyhow::bail!("Invalid operation: doc.didDocument.verificationMethod");
    }

    let proof = operation.get("proof").context("Invalid operation: proof")?;
    let msg_hash = operation_message_hash(operation)?;
    let Some(public_jwk) = operation_key(doc, proof) else {
        return Ok(false);
    };
    let proof_value = proof
        .get("proofValue")
        .and_then(Value::as_str)
        .context("Invalid operation: proof")?;
    verify_sig(&msg_hash, proof_value, public_jwk)
}

fn generate_message_hash(value: &Value) -> Result<String> {
    let canonical = canonical_json(value);
    let hash = Code::Sha2_256.digest(canonical.as_bytes());
    Ok(bytes_to_hex(hash.digest()))
}

pub(crate) fn generate_did_from_operation(config: &Config, operation: &Value) -> Result<String> {
    let cid = generate_json_cid(operation)?;
    Ok(did_for_cid(config, operation, &cid))
}

fn did_for_cid(config: &Config, operation: &Value, cid: &str) -> String {
    let prefix = operation
        .get("registration")
        .and_then(|v| v.get("prefix"))
        .and_then(Value::as_str)
        .unwrap_or(&config.did_prefix);
    format!("{prefix}:{cid}")
}

pub(crate) fn generate_json_cid(value: &Value) -> Result<String> {
    let canonical = canonical_json(value);
    let hash = Code::Sha2_256.digest(canonical.as_bytes());
    let cid = Cid::new_v1(0x0200, hash);
    Ok(cid.to_string())
}

// JSON.parse(canonical) followed by JSON.stringify enumerates array-index
// property names first, numerically. Derive the former TS reference from
// the complete operation; never infer an alias from an event's claimed opid.
pub(crate) fn typescript_numeric_cid(value: &Value) -> Option<String> {
    fn index(key: &str) -> Option<u32> {
        let n = key.parse::<u32>().ok()?;
        (n < u32::MAX && n.to_string() == key).then_some(n)
    }
    fn contains_index(value: &Value) -> bool {
        match value {
            Value::Object(map) => map
                .iter()
                .any(|(key, value)| index(key).is_some() || contains_index(value)),
            Value::Array(items) => items.iter().any(contains_index),
            _ => false,
        }
    }
    fn serialize(value: &Value) -> String {
        match value {
            Value::Object(map) => {
                let mut entries: Vec<_> = map.iter().collect();
                entries.sort_by(|a, b| match (index(a.0), index(b.0)) {
                    (Some(a), Some(b)) => a.cmp(&b),
                    (Some(_), None) => std::cmp::Ordering::Less,
                    (None, Some(_)) => std::cmp::Ordering::Greater,
                    (None, None) => a.0.encode_utf16().cmp(b.0.encode_utf16()),
                });
                let fields: Vec<_> = entries
                    .into_iter()
                    .map(|(key, value)| {
                        format!(
                            "{}:{}",
                            serde_json::to_string(key).unwrap(),
                            serialize(value)
                        )
                    })
                    .collect();
                format!("{{{}}}", fields.join(","))
            }
            Value::Array(items) => format!(
                "[{}]",
                items.iter().map(serialize).collect::<Vec<_>>().join(",")
            ),
            _ => canonical_json(value),
        }
    }
    if !contains_index(value) {
        return None;
    }
    let bytes = serialize(value);
    Some(Cid::new_v1(0x0200, Code::Sha2_256.digest(bytes.as_bytes())).to_string())
}

pub(crate) fn canonical_json(value: &Value) -> String {
    // Value already contains valid Unicode and finite JSON numbers. The JCS
    // library supplies UTF-16 ordering and ECMAScript number serialization.
    serde_json_canonicalizer::to_string(value).expect("valid JSON value serializes as JCS")
}


#[cfg(test)]
mod timestamp_vectors {
    use super::verify_date_format;
    use serde_json::Value;

    // The TypeScript port checks the same file, so a change here has to be made
    // in both ports or one of the two suites fails.
    #[test]
    fn matches_the_shared_vectors() {
        let raw = include_str!("../../../../tests/gatekeeper/timestamp-vectors.json");
        let doc: Value = serde_json::from_str(raw).expect("timestamp-vectors.json");
        let vectors = doc["vectors"].as_array().expect("vectors");

        assert!(!vectors.is_empty());

        for vector in vectors {
            let value = vector["value"].as_str().expect("value");
            let expected = vector["valid"].as_bool().expect("valid");
            let note = vector["note"].as_str().unwrap_or("");

            assert_eq!(
                verify_date_format(Some(value)),
                expected,
                "{value:?} should be {expected} ({note})"
            );
        }
    }

    #[test]
    fn rejects_a_missing_timestamp() {
        assert!(!verify_date_format(None));
    }
}

#[cfg(test)]
mod event_shape_vectors {
    use super::verify_event_shape;
    use serde_json::Value;

    // The TypeScript port checks the same file, so a change here has to be made
    // in both ports or one of the two suites fails.
    #[test]
    fn matches_the_shared_vectors() {
        let proofs: Value =
            serde_json::from_str(include_str!("../../../../tests/gatekeeper/proof-vectors.json"))
                .expect("proof-vectors.json");
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../tests/gatekeeper/event-shape-vectors.json"
        ))
        .expect("event-shape-vectors.json");

        let vectors = fixture["vectors"].as_array().expect("vectors");
        assert!(!vectors.is_empty());

        for vector in vectors {
            let base = fixture["bases"][vector["base"].as_str().expect("base")]
                .as_str()
                .expect("base name");

            let mut event = fixture["event"].clone();
            event["operation"] = proofs[base]["operation"].clone();

            let path: Vec<&str> = vector["path"]
                .as_array()
                .expect("path")
                .iter()
                .map(|segment| segment.as_str().expect("segment"))
                .collect();

            if let Some((last, parents)) = path.split_last() {
                let mut node = &mut event;

                for key in parents {
                    node = node.get_mut(key).expect("path segment");
                }

                if vector.get("delete").and_then(Value::as_bool).unwrap_or(false) {
                    node.as_object_mut().expect("object").remove(*last);
                } else {
                    node[*last] = vector["value"].clone();
                }
            }

            let expected = vector["valid"].as_bool().expect("valid");
            let name = vector["name"].as_str().unwrap_or("");
            let note = vector["note"].as_str().unwrap_or("");

            assert_eq!(
                verify_event_shape(&event),
                expected,
                "{name} should be {expected} ({note})"
            );
        }
    }
}

#[cfg(test)]
mod operation_proofs {
    use super::{verify_proof_format, operation_message_hash};
    use serde_json::Value;

    // The TypeScript port checks the same vector, so a change here has to be
    // made in both ports or one of the two suites fails.
    fn vectors() -> Value {
        serde_json::from_str(include_str!("../../../../tests/gatekeeper/proof-vectors.json"))
            .expect("proof-vectors.json")
    }

    #[test]
    fn accepts_both_proof_labels() {
        let vectors = vectors();

        assert!(verify_proof_format(
            vectors["agentCreateValid"]["operation"].get("proof")
        ));
        assert!(verify_proof_format(
            vectors["agentCreateValidDataIntegrity"]["operation"].get("proof")
        ));
    }

    // An operation exercises control over a DID document, which is what
    // capabilityInvocation names. The other two stay accepted because every
    // operation anchored before that was settled claims authentication, and
    // assertionMethod was accepted alongside it.
    #[test]
    fn accepts_the_purposes_an_operation_may_claim() {
        let base = vectors()["agentCreateValidDataIntegrity"]["operation"]["proof"].clone();

        for purpose in ["capabilityInvocation", "authentication", "assertionMethod"] {
            let mut proof = base.clone();
            proof["proofPurpose"] = Value::String(purpose.to_string());
            assert!(verify_proof_format(Some(&proof)), "{purpose} should be accepted");
        }

        for purpose in ["keyAgreement", "capabilityDelegation", ""] {
            let mut proof = base.clone();
            proof["proofPurpose"] = Value::String(purpose.to_string());
            assert!(!verify_proof_format(Some(&proof)), "{purpose} should be refused");
        }
    }

    // Selection is by the key the proof names, not by position. The TypeScript
    // port has the same cases in tests/gatekeeper/operation-proofs.test.ts.
    #[test]
    fn selects_the_key_the_proof_names() {
        let did = "did:cid:bagaaieratest";
        let doc = serde_json::json!({
            "didDocument": {
                "id": did,
                "verificationMethod": [
                    { "id": "#key-1", "publicKeyJwk": { "kty": "EC", "x": "first" } },
                    { "id": "#key-2", "publicKeyJwk": { "kty": "EC", "x": "second" } }
                ]
            }
        });

        let named = |value: &str| serde_json::json!({ "verificationMethod": value });

        assert_eq!(
            super::operation_key(&doc, &named(&format!("{did}#key-2")))
                .and_then(|key| key.get("x"))
                .and_then(Value::as_str),
            Some("second"),
            "a proof naming the second key must not select the first"
        );

        // The proof may name its key absolutely and the document relatively, so
        // the two are compared as DID URLs rather than as strings.
        assert_eq!(
            super::operation_key(&doc, &named("#key-1"))
                .and_then(|key| key.get("x"))
                .and_then(Value::as_str),
            Some("first")
        );

        assert!(super::operation_key(&doc, &named(&format!("{did}#key-9"))).is_none());

        // An empty array is a document with no keys: a refusal, where an absent
        // property is left to the caller as a structural error to defer on.
        let empty = serde_json::json!({ "didDocument": { "id": did, "verificationMethod": [] } });
        assert!(super::operation_key(&empty, &named("#key-1")).is_none());
    }

    #[test]
    fn refuses_a_cryptosuite_it_does_not_implement() {
        let mut proof = vectors()["agentCreateValidDataIntegrity"]["operation"]["proof"].clone();
        proof["cryptosuite"] = Value::String("ecdsa-jcs-2019".to_string());

        assert!(!verify_proof_format(Some(&proof)));
    }

    // The payload is what both ports have to agree on byte for byte: a
    // signature made by one and checked by the other is the whole point.
    #[test]
    fn hashes_the_proof_configuration_with_the_operation() {
        let operation = vectors()["agentCreateValidDataIntegrity"]["operation"].clone();
        let bound = operation_message_hash(&operation).expect("hash");

        let mut moved = operation.clone();
        moved["proof"]["created"] = Value::String("2026-04-12T12:00:00Z".to_string());

        assert_ne!(
            bound,
            operation_message_hash(&moved).expect("hash"),
            "moving created must change what the signature covers"
        );

        // The legacy payload ignores the proof entirely, which is the defect
        // the suite exists to fix and stays true for what is already anchored.
        let legacy = vectors()["agentCreateValid"]["operation"].clone();
        let mut legacy_moved = legacy.clone();
        legacy_moved["proof"]["created"] = Value::String("2026-04-12T12:00:00Z".to_string());

        assert_eq!(
            operation_message_hash(&legacy).expect("hash"),
            operation_message_hash(&legacy_moved).expect("hash")
        );
    }
}

#[cfg(test)]
mod operation_size_vectors {
    use super::*;

    #[test]
    fn v1_size_matches_javascript_boundaries_and_serialization() {
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../../tests/gatekeeper/operation-size-v1-vectors.json"
        ))
        .unwrap();
        for case in vectors["cases"].as_array().unwrap() {
            let operation = expand_size_vector(case);
            let units = case["units"].as_u64().unwrap() as usize;
            assert!(!exceeds_json_size(&operation, units), "{}", case["name"]);
            assert!(exceeds_json_size(&operation, units - 1), "{}", case["name"]);
            assert_eq!(
                !exceeds_json_size(&operation, MAX_OPERATION_CODE_UNITS),
                case["accepted"].as_bool().unwrap()
            );
        }
        // Match TypeScript even where the old Rust serializer used shorter
        // exponent notation. A fallback to the old byte count would reintroduce
        // the cross-port disagreement this repair is intended to remove.
        for case in vectors["numericBoundaries"].as_array().unwrap() {
            let number: Value = serde_json::from_str(case["json"].as_str().unwrap()).unwrap();
            let value = serde_json::json!({
                "values": vec![number; case["repeat"].as_u64().unwrap() as usize]
            });
            let units = case["units"].as_u64().unwrap() as usize;
            assert!(serde_json::to_vec(&value).unwrap().len() < MAX_OPERATION_CODE_UNITS);
            assert!(exceeds_operation_size(&value));
            assert!(!exceeds_json_size(&value, units));
            assert!(exceeds_json_size(&value, units - 1));
        }
        for case in vectors["measurements"].as_array().unwrap() {
            let value: Value = serde_json::from_str(case["json"].as_str().unwrap()).unwrap();
            let units = case["units"].as_u64().unwrap() as usize;
            assert!(!exceeds_json_size(&value, units), "{}", case["json"]);
            assert!(exceeds_json_size(&value, units - 1), "{}", case["json"]);
        }
    }
}

#[cfg(test)]
pub(crate) fn expand_size_vector(case: &Value) -> Value {
    let mut operation = case["operation"].clone();
    let padding = &case["padding"];
    operation["sizePadding"] = Value::String(
        padding["character"]
            .as_str()
            .unwrap()
            .repeat(padding["repeat"].as_u64().unwrap() as usize)
            + &"a".repeat(padding["ascii"].as_u64().unwrap() as usize),
    );
    operation
}

#[cfg(test)]
mod canonicalization_vectors {
    use super::*;

    #[test]
    fn rfc8785_bytes_and_cids() {
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../../tests/gatekeeper/canonicalization-vectors.json"
        )).unwrap();
        for case in vectors["bytes"].as_array().unwrap() {
            let value: Value = serde_json::from_str(case["input"].as_str().unwrap()).unwrap();
            assert_eq!(canonical_json(&value), case["canonical"].as_str().unwrap(), "{}", case["name"]);
            assert_eq!(generate_json_cid(&value).unwrap(), case["cid"]);
        }
    }
}

#[cfg(test)]
mod verification_memo_tests {
    use super::{bytes_to_hex, verification_memo_len, verify_sig, VERIFICATION_MEMO_SIZE};
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
    use k256::ecdsa::{signature::hazmat::PrehashSigner, Signature, SigningKey};
    use serde_json::{json, Value};
    use sha2::{Digest, Sha256};

    fn jwk(key: &SigningKey) -> Value {
        let point = key.verifying_key().to_encoded_point(false);
        json!({
            "kty": "EC",
            "crv": "secp256k1",
            "x": URL_SAFE_NO_PAD.encode(point.x().unwrap()),
            "y": URL_SAFE_NO_PAD.encode(point.y().unwrap()),
        })
    }

    fn signed(key: &SigningKey, message: &str) -> (String, Signature) {
        let hash = Sha256::digest(message.as_bytes());
        let signature: Signature = key.sign_prehash(&hash).unwrap();
        (bytes_to_hex(&hash), signature)
    }

    #[test]
    fn a_repeated_verification_returns_the_same_result() {
        let key = SigningKey::from_slice(&[7u8; 32]).unwrap();
        let other = SigningKey::from_slice(&[8u8; 32]).unwrap();
        let (hash, signature) = signed(&key, "a repeated verification");
        let proof = URL_SAFE_NO_PAD.encode(signature.to_bytes());

        // A high-S copy of the same signature, which verification rejects.
        let (r, s) = signature.split_scalars();
        let high = Signature::from_scalars(r.to_bytes(), (-*s).to_bytes()).unwrap();
        let high_proof = URL_SAFE_NO_PAD.encode(high.to_bytes());

        for _ in 0..3 {
            assert!(verify_sig(&hash, &proof, &jwk(&key)).unwrap());
            assert!(!verify_sig(&hash, &proof, &jwk(&other)).unwrap());
            assert!(!verify_sig(&hash, &high_proof, &jwk(&key)).unwrap());
            // An input that cannot be parsed is an error every time.
            assert!(verify_sig(&hash, "not base64url!", &jwk(&key)).is_err());
            assert!(verify_sig(&hash, &URL_SAFE_NO_PAD.encode([1u8; 10]), &jwk(&key)).is_err());
        }
    }

    #[test]
    fn the_memo_stays_bounded() {
        let key = SigningKey::from_slice(&[9u8; 32]).unwrap();
        let public = jwk(&key);
        let (hash, signature) = signed(&key, "bounded");
        let proof = URL_SAFE_NO_PAD.encode(signature.to_bytes());
        for index in 0..VERIFICATION_MEMO_SIZE + 100 {
            // Each distinct message hash is a distinct entry; none of them verifies.
            let other = bytes_to_hex(&Sha256::digest(format!("bounded {index}").as_bytes()));
            assert!(!verify_sig(&other, &proof, &public).unwrap());
            assert!(verification_memo_len() <= VERIFICATION_MEMO_SIZE);
        }
        assert!(verify_sig(&hash, &proof, &public).unwrap());
        assert!(verification_memo_len() <= VERIFICATION_MEMO_SIZE);
    }
}
