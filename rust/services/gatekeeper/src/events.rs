use crate::event_policy::{candidate_key, normalize_event_time, queue_key};
use std::{cmp::Ordering, env};

use anyhow::Result;
use serde::Serialize;
use serde_json::Value;
use tracing::{info, warn};

use crate::store::compare_ordinals;
use crate::{
    authorize_operation, ensure_event_opid, event_record_to_value, expected_registry_for_index,
    generate_did_from_operation, generate_json_cid, infer_event_did, is_unanchored_registry,
    resolve_local_doc_async, update_search_doc, value_to_event_record,
    verify_event_shape, AppState, EventRecord, GatekeeperDb, ResolveOptions,
};

// Compare authorized siblings of one predecessor; Less means a wins.
// Chain ordinals and canonical opids have already passed admission.
// Same-operation receipt replacement stays in its separate importer branch.
fn compare_successors(expected_registry: Option<&str>, a: &EventRecord, b: &EventRecord) -> Ordering {
    let chain = expected_registry.filter(|registry| !is_unanchored_registry(registry));
    let a_anchored = chain == Some(a.registry.as_str());
    let b_anchored = chain == Some(b.registry.as_str());
    if a_anchored != b_anchored {
        return b_anchored.cmp(&a_anchored);
    }
    let ordinal = if a_anchored {
        compare_ordinals(a.ordinal.as_ref(), b.ordinal.as_ref())
    } else {
        Ordering::Equal
    };
    ordinal.then_with(|| a.opid.cmp(&b.opid))
}

const PIN_QUEUE: &str = "pin";

#[derive(Serialize)]
pub(crate) struct ImportBatchResult {
    pub(crate) queued: usize,
    pub(crate) processed: usize,
    pub(crate) rejected: usize,
    pub(crate) total: usize,
}

#[derive(Serialize)]
pub(crate) struct ImportEventsResult {
    pub(crate) added: usize,
    pub(crate) merged: usize,
    pub(crate) rejected: usize,
}

#[derive(Serialize)]
pub(crate) struct ProcessEventsResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) busy: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) added: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) merged: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) rejected: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) pending: Option<usize>,
    #[serde(rename = "pendingBatches", skip_serializing_if = "Option::is_none")]
    pub(crate) pending_batches: Option<Vec<String>>,
}

pub(crate) enum ImportStatus {
    Added,
    Merged,
    Rejected,
    Deferred,
}

fn import_trace_enabled() -> bool {
    matches!(
        env::var("ARCHON_GATEKEEPER_IMPORT_TRACE").ok().as_deref(),
        Some("1" | "true" | "TRUE" | "yes" | "YES")
    )
}

fn summarize_value_event(event: &Value) -> String {
    let registry = event
        .get("registry")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let did = event.get("did").and_then(Value::as_str).unwrap_or("-");
    let op_type = event
        .get("operation")
        .and_then(|value| value.get("type"))
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let opid = event.get("opid").and_then(Value::as_str).unwrap_or("-");
    let previd = event
        .get("operation")
        .and_then(|value| value.get("previd"))
        .and_then(Value::as_str)
        .unwrap_or("-");
    let ordinal = event
        .get("ordinal")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_u64)
                .map(|value| value.to_string())
                .collect::<Vec<_>>()
                .join(".")
        })
        .unwrap_or_else(|| "-".to_string());
    format!(
        "registry={registry} did={did} type={op_type} opid={opid} previd={previd} ordinal={ordinal}"
    )
}

fn summarize_record_event(event: &EventRecord) -> String {
    let op_type = event
        .operation
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let previd = event
        .operation
        .get("previd")
        .and_then(Value::as_str)
        .unwrap_or("-");
    let ordinal = event
        .ordinal
        .as_ref()
        .map(|items| {
            items
                .iter()
                .map(|value| value.to_string())
                .collect::<Vec<_>>()
                .join(".")
        })
        .unwrap_or_else(|| "-".to_string());
    format!(
        "registry={} did={} type={} opid={} previd={} ordinal={}",
        event.registry,
        event.did.as_deref().unwrap_or("-"),
        op_type,
        event.opid.as_deref().unwrap_or("-"),
        previd,
        ordinal
    )
}

// The start of the refusal of an operation on a registry whose queue is full.
pub(crate) const QUEUE_FULL: &str = "Queue full: ";

// The status of a refused operation: 503 for a full queue, which the node
// accepts again once its mediator clears some of it, and 500 otherwise.
pub(crate) fn operation_error_status(error: &str) -> axum::http::StatusCode {
    if error.starts_with(QUEUE_FULL) {
        axum::http::StatusCode::SERVICE_UNAVAILABLE
    } else {
        axum::http::StatusCode::INTERNAL_SERVER_ERROR
    }
}

// The queue limit bounds what waits for a mediator that has stopped clearing
// its queue. It refuses operations that would go on the queue, before anything
// is written, and leaves the registry listed as supported. A full pin queue
// refuses nothing: the chain mediators create their batch assets on pin
// whenever it is listed, and refusing them would stop anchoring.
pub(crate) async fn require_queue_room(state: &AppState, registry: &str) -> Result<(), String> {
    if registry != PIN_QUEUE
        && state
            .full_queues
            .lock()
            .await
            .iter()
            .any(|item| item == registry)
    {
        return Err(format!(
            "{QUEUE_FULL}registry {registry} has {} operations waiting to be anchored; retry once they are",
            state.config.max_queue_size
        ));
    }
    Ok(())
}

async fn mark_full(state: &AppState, registry: &str) {
    let mut full = state.full_queues.lock().await;
    if !full.iter().any(|item| item == registry) {
        full.push(registry.to_string());
    }
}

pub(crate) async fn handle_did_operation(
    state: &AppState,
    payload: &Value,
) -> Result<Value, String> {
    crate::history::ensure_history_ready(state)
        .await
        .map_err(|error| error.to_string())?;
    let _history_guard = state.history_lock.lock().await;

    let op_type = payload
        .get("type")
        .and_then(Value::as_str)
        .ok_or_else(|| "missing operation.type".to_string())?;

    let valid = authorize_operation(state, payload, None, None)
        .await
        .map_err(|error| error.to_string())?;
    if !valid {
        return Err("Invalid operation: proof".to_string());
    }

    let did = match op_type {
        "create" => generate_did_from_operation(&state.config, payload)
            .map_err(|error| error.to_string())?,
        "update" | "delete" => payload
            .get("did")
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .ok_or_else(|| "missing operation.did".to_string())?,
        _ => return Err(format!("unsupported operation.type={op_type}")),
    };

    let supported_registries = state.supported_registries.lock().await.clone();
    let mut resolved_registry: Option<String> = None;
    let is_ephemeral: bool;
    if op_type == "create" {
        let registry = payload
            .get("registration")
            .and_then(|value| value.get("registry"))
            .and_then(Value::as_str)
            .ok_or_else(|| "missing operation.registration.registry".to_string())?;
        is_ephemeral = payload
            .get("registration")
            .and_then(|value| value.get("validUntil"))
            .is_some();
        if !supported_registries.iter().any(|item| item == registry) {
            return Err(format!("Invalid operation: registry {registry} not supported"));
        }
        require_queue_room(state, registry).await?;
    } else {
        let current_info = {
            let store = state.store.lock().await;
            store
                .resolve_doc(&state.config, &did, ResolveOptions::default())
                .ok()
                .and_then(|doc| {
                    let registration = doc.get("didDocumentRegistration")?;
                    let registry = registration.get("registry")?.as_str()?.to_string();
                    Some((registry, registration.get("validUntil").is_some()))
                })
        };

        let (current_registry, current_is_ephemeral) = current_info
            .ok_or_else(|| "Invalid operation: registry missing".to_string())?;
        is_ephemeral = current_is_ephemeral;
        if !supported_registries.iter().any(|item| item == &current_registry) {
            return Err(format!(
                "Invalid operation: registry {current_registry} not supported"
            ));
        }

        let new_registry = payload
            .get("doc")
            .and_then(|value| value.get("didDocumentRegistration"))
            .and_then(|value| value.get("registry"))
            .and_then(Value::as_str);
        if let Some(new_registry) = new_registry {
            if new_registry != current_registry
                && !supported_registries.iter().any(|item| item == new_registry)
            {
                return Err(format!(
                    "Invalid operation: registry {new_registry} not supported"
                ));
            }
        }

        // The update goes on the queue of the registry it is confirmed on.
        require_queue_room(state, &current_registry).await?;
        resolved_registry = Some(current_registry);
    }

    let opid = generate_json_cid(payload).map_err(|error| error.to_string())?;
    // A repeated create is accepted without being written again, so it is not
    // stored again either.
    let repeated_create =
        op_type == "create" && !state.store.lock().await.get_events(&did).is_empty();
    if !repeated_create {
        crate::api::store_operation(state, payload).await?;
    }
    let mut event = EventRecord {
        registry: "local".to_string(),
        time: String::new(),
        ordinal: Some(vec![0]),
        operation: payload.clone(),
        opid: Some(opid),
        did: Some(did.clone()),
        registration: None,
    };

    normalize_event_time(&mut event);
    crate::history::retain_candidates(state, &did, Some(event.clone())).await
        .map_err(|error| error.to_string())?;

    let queue_registry = if op_type == "create" {
        payload
            .get("registration")
            .and_then(|value| value.get("registry"))
            .and_then(Value::as_str)
            .map(ToString::to_string)
    } else {
        resolved_registry
    };

    let result = with_did_lock(state, &did, || async {
        let mut store = state.store.lock().await;
        match op_type {
            "create" => store
                .add_create_event(&did, event)
                .map(Value::String)
                .map_err(|error| error.to_string()),
            "update" | "delete" => store
                .add_followup_event(&did, event)
                .map(Value::Bool)
                .map_err(|error| error.to_string()),
            _ => Err(format!("unsupported operation.type={op_type}")),
        }
    })
    .await?;

    if let Some(registry) = queue_registry {
        let _ = queue_outbound_operation(state, &registry, payload.clone(), is_ephemeral).await;
    }
    // Invalidate the cached status snapshot so the next /status request
    // recomputes DID counts lazily instead of doing a full database scan
    // on every write (which was the dominant cost for dmail creation).
    crate::resolver::invalidate_status_snapshot(state).await;
    update_search_doc(state, &did).await;
    state.verified_dids.lock().await.remove(&did);

    crate::history::reconcile_history(state, &did, false)
        .await
        .map_err(|error| error.to_string())?;
    Ok(result)
}

async fn did_lock(state: &AppState, did: &str) -> std::sync::Arc<tokio::sync::Mutex<()>> {
    let mut locks = state.did_locks.lock().await;
    locks
        .entry(did.to_string())
        .or_insert_with(|| std::sync::Arc::new(tokio::sync::Mutex::new(())))
        .clone()
}

async fn with_did_lock<F, Fut, T>(state: &AppState, did: &str, f: F) -> T
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = T>,
{
    let lock = did_lock(state, did).await;
    let _guard = lock.lock().await;
    f().await
}

pub(crate) async fn queue_outbound_operation(
    state: &AppState,
    registry: &str,
    operation: Value,
    skip_pin: bool,
) -> Result<()> {
    if registry == "local" {
        return Ok(());
    }

    // A full pin queue only stops the copies.
    let pin_full = state
        .full_queues
        .lock()
        .await
        .iter()
        .any(|item| item == PIN_QUEUE);
    {
        let pin_enabled = state
            .supported_registries
            .lock()
            .await
            .iter()
            .any(|item| item == PIN_QUEUE);
        let mut store = state.store.lock().await;
        let _ = store.queue_operation("hyperswarm", operation.clone())?;
        let pin_queue_size = if !skip_pin
            && pin_enabled
            && !pin_full
            && state.config.pin_registries.iter().any(|item| item == registry)
            && registry != PIN_QUEUE
        {
            Some(store.queue_operation(PIN_QUEUE, operation.clone())?)
        } else {
            None
        };
        // A full pin queue is skipped here too: an operation on the pin
        // registry is still accepted and gossiped.
        let queue_size = if registry != "hyperswarm" && !(registry == PIN_QUEUE && pin_full) {
            Some(store.queue_operation(registry, operation)?)
        } else {
            None
        };
        // Marked while the store is locked, as clear_queue lifts the mark, so
        // that a size read before a clear cannot mark a drained queue full.
        if queue_size.is_some_and(|size| size >= state.config.max_queue_size) {
            mark_full(state, registry).await;
        }
        if pin_queue_size.is_some_and(|size| size >= state.config.max_queue_size) {
            mark_full(state, PIN_QUEUE).await;
        }
    };

    Ok(())
}

pub(crate) async fn import_batch_impl(state: &AppState, batch: &[Value]) -> ImportBatchResult {
    let mut queued = 0;
    let mut rejected = 0;
    let mut processed = 0;
    let trace = import_trace_enabled();

    // Validate and decode every event outside the mutex critical section so
    // shape checks and JSON cloning don't serialize behind the store lock.
    // TS runs this in a single-threaded JS loop with zero contention; batching
    // the lock acquisition here keeps parity with that cost model.
    let mut accepted: Vec<(String, EventRecord)> = Vec::with_capacity(batch.len());
    for event in batch {
        if !verify_event_shape(event) || infer_event_did(&state.config, event).is_err() {
            if trace {
                warn!("import_batch rejected malformed event {}", summarize_value_event(event));
            }
            rejected += 1;
            continue;
        }

        let Some(key) = queue_key(event) else {
            if trace {
                warn!("import_batch rejected event without key {}", summarize_value_event(event));
            }
            rejected += 1;
            continue;
        };

        accepted.push((key, value_to_event_record(event)));
    }

    let total = {
        let mut seen = state.events_seen.lock().await;
        let mut queue = state.import_queue.lock().await;
        for (key, record) in accepted {
            if seen.contains_key(&key) {
                if trace {
                    info!("import_batch skipped previously seen key={key}");
                }
                processed += 1;
                continue;
            }
            if trace {
                info!("import_batch queued key={key}");
            }
            seen.insert(key, true);
            queue.push(record);
            queued += 1;
        }
        queue.len()
    };

    ImportBatchResult {
        queued,
        processed,
        rejected,
        total,
    }
}

pub(crate) async fn process_events_impl(state: &AppState) -> ProcessEventsResult {
    if let Err(error) = crate::history::ensure_history_ready(state).await {
        warn!("Failed to recover authorization history: {}", error);
        return ProcessEventsResult {
            busy: Some(true),
            added: None,
            merged: None,
            rejected: None,
            pending: None,
            pending_batches: None,
        };
    }
    {
        let mut busy = state.processing_events.lock().await;
        if *busy {
            info!("processEvents: {}", serde_json::json!({ "busy": true }));
            return ProcessEventsResult {
                busy: Some(true),
                added: None,
                merged: None,
                rejected: None,
                pending: None,
                pending_batches: None,
            };
        }
        *busy = true;
    }

    let mut added = 0;
    let mut merged = 0;
    let mut rejected = 0;

    loop {
        let result = import_events_once(state).await;
        added += result.added;
        merged += result.merged;
        rejected += result.rejected;

        if result.added == 0 && result.merged == 0 {
            break;
        }
    }

    let (pending, pending_batches) = {
        let queue = state.import_queue.lock().await;
        let batches: std::collections::BTreeSet<String> = queue
            .iter()
            .filter_map(|event| {
                event.registration.as_ref()?.get("batch")?.as_str().map(str::to_owned)
            })
            .collect();
        let pending_batches = if queue.is_empty() {
            None
        } else {
            Some(batches.into_iter().collect())
        };
        (queue.len(), pending_batches)
    };
    *state.processing_events.lock().await = false;

    let response = ProcessEventsResult {
        busy: None,
        added: Some(added),
        merged: Some(merged),
        rejected: Some(rejected),
        pending: Some(pending),
        pending_batches,
    };
    info!(
        "processEvents: {}",
        serde_json::to_string(&response).unwrap_or_else(|_| "{}".to_string())
    );
    response
}

async fn import_events_once(state: &AppState) -> ImportEventsResult {
    let mut temp_queue = std::mem::take(&mut *state.import_queue.lock().await);
    let total = temp_queue.len();

    let mut added = 0;
    let mut merged = 0;
    let mut rejected = 0;
    let trace = import_trace_enabled();

    for (index, event) in temp_queue.drain(..).enumerate() {
        let summary = if trace {
            Some(summarize_record_event(&event))
        } else {
            None
        };
        let did = event_log_did(&state.config, &event);
        let outcome = match import_event_impl(state, event.clone()).await {
            ImportStatus::Added => {
                added += 1;
                info!("import {}/{}: added event for {}", index + 1, total, did);
                "added"
            }
            ImportStatus::Merged => {
                merged += 1;
                info!("import {}/{}: merged event for {}", index + 1, total, did);
                "merged"
            }
            ImportStatus::Rejected => {
                rejected += 1;
                info!("import {}/{}: rejected event for {}", index + 1, total, did);
                "rejected"
            }
            ImportStatus::Deferred => {
                state.import_queue.lock().await.push(event);
                info!("import {}/{}: deferred event for {}", index + 1, total, did);
                "deferred"
            }
        };
        if let Some(summary) = summary.as_deref() {
            info!("process_events outcome={} {}", outcome, summary);
        }
    }

    ImportEventsResult {
        added,
        merged,
        rejected,
    }
}

fn event_log_did(config: &crate::Config, event: &EventRecord) -> String {
    if let Some(did) = event.did.as_ref().filter(|did| !did.is_empty()) {
        return did.clone();
    }
    if let Some(did) = event
        .operation
        .get("did")
        .and_then(Value::as_str)
        .filter(|did| !did.is_empty())
    {
        return did.to_string();
    }

    infer_event_did(config, &event_record_to_value(event)).unwrap_or_default()
}

pub(crate) async fn import_event_impl(state: &AppState, mut event: EventRecord) -> ImportStatus {
    let valid_ordinal = if is_unanchored_registry(&event.registry) {
        event.ordinal.as_ref().is_none_or(|items| {
            items.iter().all(|number| *number <= crate::proofs::MAX_ORDINAL_COMPONENT)
        })
    } else {
        event.ordinal.as_ref().is_some_and(|items| {
            !items.is_empty()
                && items.iter().all(|number| *number <= crate::proofs::MAX_ORDINAL_COMPONENT)
        })
    };
    if !valid_ordinal || (!is_unanchored_registry(&event.registry) && !crate::proofs::record_has_chain_metadata(&event)) {
        return ImportStatus::Rejected;
    }
    normalize_event_time(&mut event);
    let _guard = state.history_lock.lock().await;
    let did = match infer_event_did(&state.config, &event_record_to_value(&event)) {
        Ok(did) => did,
        Err(_) => return ImportStatus::Rejected,
    };
    event.did = Some(did.clone());
    let claimed_opid = event.opid.take();
    event.opid = generate_json_cid(&event.operation).ok();
    // An IPFS or journal error defers the event, which stays queued.
    let changed = match crate::history::retain_received(state, &did, event.clone(), claimed_opid.as_deref()).await {
        Ok(changed) => changed,
        Err(error) => {
            warn!("Failed to retain candidate: {}", error);
            return ImportStatus::Deferred;
        }
    };
    let key = candidate_key(&event);
    let retained = state.store.lock().await.get_candidates_for(std::slice::from_ref(&did));
    if let Some(known) = retained
        .ok()
        .and_then(|mut candidates| candidates.remove(&did))
        .and_then(|events| events.into_iter().find(|known| candidate_key(known) == key))
    {
        event = known;
    }
    // A creation receipt can replace the one the history holds.
    let previous = if event.operation.get("type").and_then(Value::as_str) == Some("create") {
        Some(state.store.lock().await.get_events(&did))
    } else {
        None
    };
    let status = import_event_once(state, event).await;
    // Recovery and evidence changes already replay affected histories. Repeated
    // merged or deferred evidence needs no further reconstruction.
    if !changed && matches!(status, ImportStatus::Merged | ImportStatus::Deferred) && *state.history_ready.lock().await {
        return status;
    }
    if matches!(status, ImportStatus::Added) {
        state.verified_dids.lock().await.remove(&did);
    }
    let ready = *state.history_ready.lock().await;
    let previous = previous.filter(|events| !events.is_empty());
    let reconciled = match (&status, previous) {
        (ImportStatus::Merged, _) if ready => {
            crate::history::reconcile_merged_history(state, &did).await
        }
        (ImportStatus::Added, Some(previous)) if ready => {
            crate::history::reconcile_creation_receipt(state, &did, &previous).await
        }
        _ => crate::history::reconcile_history(state, &did, true).await,
    };
    if let Err(error) = reconciled {
        warn!("Failed to reconcile authorization history: {}", error);
        *state.history_ready.lock().await = false;
        return ImportStatus::Deferred;
    }
    // Publish search state only after authorization replay has settled. The
    // insertion primitive also runs in an isolated replay view, where indexing
    // every intermediate version is unnecessary work.
    if matches!(status, ImportStatus::Added) {
        update_search_doc(state, &did).await;
    }
    let accepted = state
        .store
        .lock()
        .await
        .get_events(&did)
        .iter()
        .any(|event| candidate_key(event) == key);
    if accepted && matches!(status, ImportStatus::Rejected | ImportStatus::Deferred) {
        return ImportStatus::Added;
    }
    if !accepted && matches!(status, ImportStatus::Added) {
        return ImportStatus::Rejected;
    }
    status
}

// Whether an accepted event is the operation with this CID. An event stored
// without its opid is identified by its operation's CID.
fn has_opid(event: &EventRecord, opid: &str) -> bool {
    match &event.opid {
        Some(known) => known == opid,
        None => generate_json_cid(&event.operation).ok().as_deref() == Some(opid),
    }
}

pub(crate) async fn import_event_once(state: &AppState, event: EventRecord) -> ImportStatus {
    let valid_ordinal = if is_unanchored_registry(&event.registry) {
        event.ordinal.as_ref().is_none_or(|items| {
            items.iter().all(|number| *number <= crate::proofs::MAX_ORDINAL_COMPONENT)
        })
    } else {
        event.ordinal.as_ref().is_some_and(|items| {
            !items.is_empty()
                && items.iter().all(|number| *number <= crate::proofs::MAX_ORDINAL_COMPONENT)
        })
    };
    if !valid_ordinal || (!is_unanchored_registry(&event.registry) && !crate::proofs::record_has_chain_metadata(&event)) {
        return ImportStatus::Rejected;
    }
    let trace = import_trace_enabled();
    let mut event_value = event_record_to_value(&event);
    // Replay imports from the normalized journal, whose opids are already
    // their operations' CIDs; any other import computes the CID.
    let journal_opid = if state.journal_replay {
        event.opid.clone()
    } else {
        None
    };
    let did = match crate::proofs::infer_event_did_with_cid(
        &state.config,
        &event_value,
        journal_opid.as_deref(),
    ) {
        Ok(did) => did,
        Err(error) => {
            if trace {
                warn!(
                    "process_events rejected reason=infer_event_did error={} {}",
                    error,
                    summarize_record_event(&event)
                );
            }
            return ImportStatus::Rejected;
        }
    };
    event_value["did"] = Value::String(did.clone());
    let opid = match journal_opid {
        Some(opid) => {
            event_value["opid"] = Value::String(opid.clone());
            Ok(opid)
        }
        None => ensure_event_opid(&mut event_value),
    };
    let opid = match opid {
        Ok(opid) => opid,
        Err(error) => {
            if trace {
                warn!(
                    "process_events rejected reason=ensure_event_opid error={} {}",
                    error,
                    summarize_value_event(&event_value)
                );
            }
            return ImportStatus::Rejected;
        }
    };

    let mut event = value_to_event_record(&event_value);
    event.did = Some(did.clone());
    event.opid = Some(opid.clone());

    let result = with_did_lock(state, &did, || async {
        // The accepted history is read where it is stored and only what this
        // import compares is copied out. Replay imports every event of a
        // history through here, so copying the whole history for each event
        // would make replay quadratic in the history's length.
        let (current_len, duplicate) = {
            let store = state.store.lock().await;
            let events = store.events_of(&did);
            let duplicate = events
                .iter()
                .position(|item| has_opid(item, &opid))
                .map(|index| {
                    (
                        index,
                        expected_registry_for_index(&events, index),
                        events[index].registry.clone(),
                        events[index].ordinal.clone(),
                    )
                });
            (events.len(), duplicate)
        };

        if let Some((index, expected_registry, current_registry, current_ordinal)) = duplicate {
            let earlier_anchor = expected_registry.as_deref().is_some_and(|registry| {
                !is_unanchored_registry(registry)
                    && registry == event.registry.as_str()
            }) && compare_ordinals(
                event.ordinal.as_ref(),
                current_ordinal.as_ref(),
            ).is_lt();
            // A late predecessor can make a later anchor apply first. Earlier
            // anchors still need the predecessor authorization performed below.
            if expected_registry.as_deref() == Some(current_registry.as_str()) && !earlier_anchor {
                if trace {
                    info!(
                        "process_events merged reason=duplicate_already_confirmed current_registry={} expected_registry={} {}",
                        current_registry,
                        expected_registry.as_deref().unwrap_or("-"),
                        summarize_record_event(&event)
                    );
                }
                return ImportStatus::Merged;
            }
            if expected_registry.as_deref() == Some(event.registry.as_str()) {
                // Confirming is what first gives the event a position the
                // signer did not choose, so it is where a backdated proof is
                // caught; replacing unchecked would launder an operation
                // accepted at its own claimed `created`. It is verified
                // against the version it chained from, as replay does --
                // resolving at present would judge a self-update by the
                // document it produced.
                let verified = if index == 0 {
                    authorize_operation(state, &event.operation, None, Some(&event)).await
                } else {
                    match resolve_local_doc_async(
                        state,
                        &did,
                        ResolveOptions {
                            version_sequence: Some(index),
                            ..ResolveOptions::default()
                        },
                    )
                    .await
                    {
                        Ok(previous) => {
                            authorize_operation(state, &event.operation, Some(&previous), Some(&event))
                                .await
                        }
                        Err(error) => Err(error),
                    }
                };
                if !matches!(verified, Ok(true)) {
                    if trace {
                        warn!(
                            "process_events rejected reason=confirmation_failed_verification did={} opid={}",
                            did, opid
                        );
                    }
                    return ImportStatus::Rejected;
                }

                {
                    let mut store = state.store.lock().await;
                    let _ = store.replace_event(&did, index, event.clone());
                }
                if trace {
                    info!(
                        "process_events added reason=replace_with_expected_registry expected_registry={} did={} opid={}",
                        expected_registry.as_deref().unwrap_or("-"),
                        did,
                        opid
                    );
                }
                return ImportStatus::Added;
            }
            if trace {
                info!(
                    "process_events merged reason=duplicate_unexpected_registry current_registry={} event_registry={} expected_registry={} did={} opid={}",
                    current_registry,
                    event.registry,
                    expected_registry.as_deref().unwrap_or("-"),
                    did,
                    opid
                );
            }
            return ImportStatus::Merged;
        }

        if current_len > 0
            && event
                .operation
                .get("previd")
                .and_then(Value::as_str)
                .is_none()
        {
            if trace {
                warn!(
                    "process_events rejected reason=missing_previd did={} opid={} current_events={}",
                    did,
                    opid,
                    current_len
                );
            }
            return ImportStatus::Rejected;
        }

        let previd = event.operation.get("previd").and_then(Value::as_str).unwrap_or_default();
        // The predecessor's position, and where it has a successor, that
        // successor and the registry it is expected on.
        let (previd, index, successor) = {
            let store = state.store.lock().await;
            let previd = store.canonical_reference(previd);
            let events = store.events_of(&did);
            let index = events.iter().position(|item| has_opid(item, &previd));
            let successor = index
                .filter(|index| index + 1 < events.len())
                .map(|index| {
                    // Successors are ordered by opid, so one stored without
                    // it takes its operation's CID, as `has_opid` reads it.
                    let mut next = events[index + 1].clone();
                    if next.opid.is_none() {
                        next.opid = generate_json_cid(&next.operation).ok();
                    }
                    (expected_registry_for_index(&events, index + 1), next)
                });
            (previd, index, successor)
        };
        if current_len > 0 && index.is_none() {
            return ImportStatus::Deferred;
        }
        let previous = if let Some(index) = index {
            match resolve_local_doc_async(
                state,
                &did,
                ResolveOptions {
                    version_sequence: Some(index + 1),
                    ..ResolveOptions::default()
                },
            ).await {
                Ok(doc) => Some(doc),
                Err(_) => return ImportStatus::Deferred,
            }
        } else {
            None
        };

        let verified = match authorize_operation(state, &event.operation, previous.as_ref(), Some(&event)).await {
            Ok(verified) => verified,
            Err(error) => {
                if trace {
                    info!(
                        "process_events deferred reason=verify_error error={} did={} opid={} current_events={}",
                        error,
                        did,
                        opid,
                        current_len
                    );
                }
                return ImportStatus::Deferred;
            }
        };
        if !verified {
            if trace {
                warn!(
                    "process_events rejected reason=verify_false did={} opid={} current_events={}",
                    did,
                    opid,
                    current_len
                );
            }
            return ImportStatus::Rejected;
        }

        if current_len == 0 {
            let added = {
                let mut store = state.store.lock().await;
                store.add_create_event(&did, event.clone()).is_ok()
            };
            return if added {
                if trace {
                    info!("process_events added reason=create did={} opid={}", did, opid);
                }
                ImportStatus::Added
            } else {
                if trace {
                    warn!(
                        "process_events rejected reason=create_store_error did={} opid={}",
                        did,
                        opid
                    );
                }
                ImportStatus::Rejected
            };
        }

        let Some(index) = index else {
            return ImportStatus::Deferred;
        };

        let Some((expected_registry, next_event)) = successor else {
            let added = {
                let mut store = state.store.lock().await;
                store.add_followup_event(&did, event.clone()).is_ok()
            };
            return if added {
                if trace {
                    info!(
                        "process_events added reason=append_followup did={} opid={} previd={}",
                        did,
                        opid,
                        previd
                    );
                }
                ImportStatus::Added
            } else {
                if trace {
                    warn!(
                        "process_events rejected reason=append_followup_store_error did={} opid={} previd={}",
                        did,
                        opid,
                        previd
                    );
                }
                ImportStatus::Rejected
            };
        };

        if compare_successors(expected_registry.as_deref(), &event, &next_event).is_lt() {
            {
                let mut store = state.store.lock().await;
                let _ = store.branch_events(&did, index + 1, event.clone());
            }
            if trace {
                info!(
                    "process_events added reason=insert_preferred_branch did={} opid={} previd={} next_registry={} expected_registry={}",
                    did,
                    opid,
                    previd,
                    next_event.registry,
                    expected_registry.as_deref().unwrap_or("-")
                );
            }
            return ImportStatus::Added;
        }

        if trace {
            warn!(
                "process_events rejected reason=duplicate_or_unexpected_branch did={} opid={} previd={} index={} current_events={} expected_registry={} event_registry={}",
                did,
                opid,
                previd,
                index,
                current_len,
                expected_registry.as_deref().unwrap_or("-"),
                event.registry
            );
        }
        ImportStatus::Rejected
    })
    .await;
    result
}

#[cfg(test)]
mod successor_ordering_tests {
    use super::*;

    #[test]
    fn shared_successor_ordering_cases() {
        let cases: Vec<Value> = serde_json::from_str(include_str!(
            "../../../../tests/convergence/successor-ordering.json"
        )).unwrap();
        for case in cases {
            let a = value_to_event_record(&case["a"]);
            let b = value_to_event_record(&case["b"]);
            let expected = case["expectedRegistry"].as_str();
            let order = case["comparison"].as_i64().unwrap().cmp(&0);
            assert_eq!(compare_successors(expected, &a, &b), order, "{}", case["name"]);
            assert_eq!(compare_successors(expected, &b, &a), order.reverse(), "{}", case["name"]);
            assert_eq!(compare_successors(expected, &a, &a), Ordering::Equal);
        }
    }
}
