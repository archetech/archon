//! Event authorization shared by import, direct submission, and verified replay.
//! Proof verification receives selected documents and knows nothing about chains.
use anyhow::{Context, Result};
use async_recursion::async_recursion;
use serde_json::Value;
use crate::event_policy::is_unanchored_registry;

use crate::proofs::{
    verify_create_operation_impl, verify_date_format, verify_proof_format, verify_update_operation_impl,
};
use crate::{resolve_local_doc_async, AppState, EventRecord, GatekeeperDb, ResolveOptions};

/// Whether stored confirming events carry chain positions. This does not
/// establish that the controller history is complete through a cutoff (#1150).
/// Local/hyperswarm histories, unanchored registries, and migrations with no
/// chain event yet retain the historical proof-time fallback.
async fn is_anchored(state: &AppState, did: &str, registry: Option<&str>) -> bool {
    let Some(registry) = registry else {
        return false;
    };
    if is_unanchored_registry(registry) {
        return false;
    }
    let events = {
        let store = state.store.lock().await;
        store.get_events(did)
    };
    crate::history_view::has_anchored_prefix(&events)
}

/// The controller document that authorizes an operation on an asset.
///
/// By default the controller is resolved at `proof.created`, which keeps a
/// signature valid at the historical time it was made. But `proof.created`
/// is the signer's own claim: a key rotated out of the controller can name a
/// `created` from before the rotation and be authorized by the document that
/// still listed it (#1131). Once a chain has committed the operation it has a
/// position the signer did not choose -- the anchoring block -- and the
/// controller is resolved there instead. Only when the controller's own
/// rotation history is on a chain, though: a hyperswarm controller has no
/// independent chain position. Its events use operation proof time; the
/// historical proof-time fallback still applies (#1134).
///
/// Within a block every event shares the block's time, so time cannot order a
/// rotation against an operation the chain committed earlier in the same
/// block; the ordinal can, but only among events on the same registry --
/// ordinals are registry-local, and a controller that migrated registries
/// carries events from both. So the cutoff is the ordinal for the controller's
/// events on the operation's registry and the block time for any other.
async fn controller_for_event(
    state: &AppState,
    controller_did: &str,
    operation: &Value,
    event: Option<&EventRecord>,
) -> Result<Value> {
    if let Some(event) = event.filter(|event| {
        !is_unanchored_registry(&event.registry) && crate::proofs::record_has_chain_metadata(event)
    }) {
        let doc = resolve_local_doc_async(
            state,
            controller_did,
            ResolveOptions {
                confirm: true,
                version_time: Some(event.time.clone()),
                version_ordinal: event
                    .ordinal
                    .as_ref()
                    .map(|ordinal| (event.registry.clone(), ordinal.clone())),
                ..ResolveOptions::default()
            },
        )
        .await?;
        let registry = doc
            .get("didDocumentRegistration")
            .and_then(|value| value.get("registry"))
            .and_then(Value::as_str);
        if is_anchored(state, controller_did, registry).await {
            return Ok(doc);
        }
    }

    resolve_local_doc_async(
        state,
        controller_did,
        ResolveOptions {
            confirm: true,
            version_time: operation
                .get("proof")
                .and_then(|value| value.get("created"))
                .and_then(Value::as_str)
                .map(ToString::to_string),
            ..ResolveOptions::default()
        },
    )
    .await
}

async fn creation_registration(state: &AppState, did: &str) -> Option<Value> {
    state
        .store
        .lock()
        .await
        .get_events(did)
        .first()
        .and_then(|event| event.operation.get("registration"))
        .cloned()
}

async fn creation_type(state: &AppState, did: &str) -> Option<String> {
    creation_registration(state, did)
        .await?
        .get("type")?
        .as_str()
        .map(str::to_owned)
}

// Registration replaces the whole component; omission is handled by the caller.
// A replacement cannot add expiry to a DID whose predecessor registration has none.
pub(crate) fn valid_registration(
    value: &Value,
    genesis: Option<&Value>,
    previous: Option<&Value>,
) -> bool {
    let Some(registration) = value.as_object() else {
        return false;
    };
    if registration.get("version").and_then(Value::as_i64) != Some(1)
        || !matches!(
            registration.get("type").and_then(Value::as_str),
            Some("agent" | "asset")
        )
        || !registration
            .get("registry")
            .and_then(Value::as_str)
            .is_some_and(crate::is_valid_registry)
    {
        return false;
    }
    if let Some(expiry) = registration.get("validUntil") {
        if !verify_date_format(expiry.as_str()) {
            return false;
        }
        if previous.is_some_and(|previous| previous.get("validUntil").is_none()) {
            return false;
        }
    }
    genesis.is_none_or(|genesis| {
        registration.get("version") == genesis.get("version")
            && registration.get("type") == genesis.get("type")
            && registration.get("prefix") == genesis.get("prefix")
    })
}

async fn self_controlled_agent(state: &AppState, doc: &Value) -> bool {
    let Some(id) = doc.pointer("/didDocument/id").and_then(Value::as_str) else {
        return false;
    };
    let kind = creation_type(state, id).await;
    self_controlled_agent_of_kind(doc, kind.as_deref())
}

// `kind` is the creation type of the document's DID.
fn self_controlled_agent_of_kind(doc: &Value, kind: Option<&str>) -> bool {
    let Some(id) = doc.pointer("/didDocument/id").and_then(Value::as_str) else {
        return false;
    };
    kind == Some("agent")
        && doc
            .pointer("/didDocument/controller")
            .map_or(true, |controller| controller.as_str() == Some(id))
        && doc
            .pointer("/didDocumentMetadata/deactivated")
            .and_then(Value::as_bool)
            != Some(true)
}

// The target's predecessor is distinct from the agent selected to authorize it.
async fn validate_predecessor(state: &AppState, operation: &Value, previous: &Value) -> Result<()> {
    let reference = operation
        .get("previd")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let version_id = previous
        .pointer("/didDocumentMetadata/versionId")
        .and_then(Value::as_str);
    let valid = match version_id {
        Some(version_id) if !reference.is_empty() => {
            reference == version_id
                || state.store.lock().await.canonical_reference(reference) == version_id
        }
        _ => false,
    };
    if !valid {
        anyhow::bail!("Invalid operation: previd");
    }
    Ok(())
}

/// Select authority once, then verify the operation against that document.
/// Agents authorize themselves; assets have exactly one agent as their owner.
#[async_recursion]
pub(crate) async fn authorize_operation(
    state: &AppState,
    operation: &Value,
    previous: Option<&Value>,
    event: Option<&EventRecord>,
) -> Result<bool> {
    authorize_operation_with_genesis(state, operation, previous, event, None).await
}

/// `known` is the registration of the DID's creation, when the caller has
/// already read the DID's events. Without it the events are read here, which a
/// verified resolution would otherwise repeat for every version.
#[async_recursion]
pub(crate) async fn authorize_operation_with_genesis(
    state: &AppState,
    operation: &Value,
    previous: Option<&Value>,
    event: Option<&EventRecord>,
    known: Option<&Value>,
) -> Result<bool> {
    match operation.get("type").and_then(Value::as_str) {
        Some("create") => {
            let kind = operation
                .pointer("/registration/type")
                .and_then(Value::as_str);
            if kind == Some("agent") && operation.get("controller").is_some() {
                return Ok(false);
            }
            let mut controller = None;
            if kind == Some("asset") && verify_proof_format(operation.get("proof")) {
                if let Some(did) = operation.get("controller").and_then(Value::as_str) {
                    controller = Some(controller_for_event(state, did, operation, event).await?);
                }
            }
            if kind == Some("asset") {
                let Some(owner) = controller.as_ref() else {
                    return Ok(false);
                };
                if !self_controlled_agent(state, owner).await {
                    return Ok(false);
                }
            }
            Ok(
                verify_create_operation_impl(operation, controller.as_ref())?
                    && valid_registration(&operation["registration"], None, None),
            )
        }
        Some("update" | "delete") => {
            let did = operation
                .get("did")
                .and_then(Value::as_str)
                .context("Invalid operation: missing operation.did")?;
            let current = match previous {
                Some(doc) => doc.clone(),
                None => resolve_local_doc_async(state, did, ResolveOptions::default()).await?,
            };
            validate_predecessor(state, operation, &current).await?;
            let genesis = match known {
                Some(registration) => Some(registration.clone()),
                None => creation_registration(state, did).await,
            };
            let kind = genesis
                .as_ref()
                .and_then(|value| value.get("type"))
                .and_then(Value::as_str);
            if current
                .pointer("/didDocumentMetadata/deactivated")
                .and_then(Value::as_bool)
                == Some(true)
                || !verify_proof_format(operation.get("proof"))
            {
                return Ok(false);
            }
            if operation.get("type").and_then(Value::as_str) == Some("update")
                && !operation
                    .get("doc")
                    .is_some_and(crate::proofs::valid_update_components)
            {
                return Ok(false);
            }
            if let Some(registration) = operation.pointer("/doc/didDocumentRegistration") {
                if !valid_registration(
                    registration,
                    genesis.as_ref(),
                    current.get("didDocumentRegistration"),
                ) {
                    return Ok(false);
                }
            }
            let next = operation
                .pointer("/doc/didDocument")
                .unwrap_or(&current["didDocument"]);
            if next.get("id").and_then(Value::as_str) != Some(did) {
                return Ok(false);
            }
            if let Some(methods) = next.get("verificationMethod").and_then(Value::as_array) {
                let mut ids = std::collections::HashSet::new();
                if methods.iter().filter_map(|method| method.get("id").and_then(Value::as_str))
                    .filter(|id| !id.is_empty())
                    .any(|id| !ids.insert(crate::proofs::absolute_key_id(id, did)))
                {
                    return Ok(false);
                }
            }
            let authority = match kind {
                Some("agent") => {
                    let own_document =
                        current.pointer("/didDocument/id").and_then(Value::as_str) == Some(did);
                    let self_controlled = if known.is_some() && own_document {
                        self_controlled_agent_of_kind(&current, kind)
                    } else {
                        self_controlled_agent(state, &current).await
                    };
                    if !self_controlled
                        || next
                            .get("controller")
                            .is_some_and(|controller| controller.as_str() != Some(did))
                    {
                        return Ok(false);
                    }
                    current
                }
                Some("asset") => {
                    let Some(controller) = current
                        .pointer("/didDocument/controller")
                        .and_then(Value::as_str)
                    else {
                        return Ok(false);
                    };
                    let Some(next_controller) = next
                        .get("controller")
                        .and_then(Value::as_str)
                        .filter(|did| !did.is_empty())
                    else {
                        return Ok(false);
                    };
                    let authority =
                        controller_for_event(state, controller, operation, event).await?;
                    if !self_controlled_agent(state, &authority).await {
                        return Ok(false);
                    }
                    if next_controller != controller {
                        let owner =
                            controller_for_event(state, next_controller, operation, event).await?;
                        if !self_controlled_agent(state, &owner).await {
                            return Ok(false);
                        }
                    }
                    authority
                }
                _ => return Ok(false),
            };
            verify_update_operation_impl(operation, &authority)
        }
        _ => Ok(false),
    }
}
