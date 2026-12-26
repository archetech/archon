use std::{
    collections::{HashMap, HashSet},
    env, fs,
    sync::atomic::Ordering,
    time::{Duration, Instant},
};

use anyhow::Result;
use axum::{
    body::{to_bytes, Body},
    extract::{Path, Query, Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use bytes::Bytes;
use prometheus::{Encoder, TextEncoder};
use serde::Serialize;
use serde_json::{json, Value};
use tracing::error;

use crate::{
    build_search_index, chrono_like_now, classify_conformant_error, clear_search_index,
    generate_did_from_operation, handle_did_operation, import_batch_impl,
    relay_hints,
    process_events_impl, query_docs_impl, record_metrics,
    is_valid_did, resolve_local_doc_async, search_docs_impl, verify_db_impl, AppState, BlockLookup,
    GatekeeperDb, ResolveOptions,
};

#[derive(Serialize)]
struct StatusPayload {
    #[serde(rename = "uptimeSeconds")]
    uptime_seconds: u64,
    dids: Value,
    #[serde(rename = "memoryUsage")]
    memory_usage: MemoryUsage,
}

#[derive(Serialize)]
struct MemoryUsage {
    rss: u64,
    #[serde(rename = "heapTotal")]
    heap_total: u64,
    #[serde(rename = "heapUsed")]
    heap_used: u64,
    external: u64,
    #[serde(rename = "arrayBuffers")]
    array_buffers: u64,
}

#[derive(Serialize)]
struct VersionPayload {
    version: String,
    commit: String,
}

pub(crate) async fn ready(State(state): State<AppState>) -> impl IntoResponse {
    record_metrics(&state, "GET", "/ready", 200, 0.0);
    Json(state.ready.load(Ordering::Relaxed))
}

pub(crate) async fn version(State(state): State<AppState>) -> impl IntoResponse {
    record_metrics(&state, "GET", "/version", 200, 0.0);
    Json(VersionPayload {
        version: state.config.version.clone(),
        commit: state.config.git_commit.clone(),
    })
}

pub(crate) async fn status(State(state): State<AppState>) -> Response {
    let dids = match crate::resolver::current_status(&state).await {
        Ok(dids) => dids,
        Err(error) => {
            return text_error_response(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string())
        }
    };
    // DID counts are populated periodically by the status/gc loops (matching
    // TS, which only refreshes didCheck every statusInterval minutes), but
    // eventsQueue should always reflect the live in-memory queue so callers
    // don't see stale "0 pending" right after an import.
    let mut dids_value = serde_json::to_value(dids).unwrap_or_else(|_| json!({}));
    if let Some(object) = dids_value.as_object_mut() {
        let live_queue = state.import_queue.lock().await.clone();
        object.insert(
            "eventsQueue".to_string(),
            serde_json::to_value(live_queue).unwrap_or_else(|_| json!([])),
        );
    }
    let payload = StatusPayload {
        uptime_seconds: state.started_at.elapsed().as_secs(),
        dids: dids_value,
        memory_usage: current_memory_usage(),
    };

    record_metrics(&state, "GET", "/status", 200, 0.0);
    Json(payload).into_response()
}

fn current_memory_usage() -> MemoryUsage {
    let rss = fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|contents| {
            contents.lines().find_map(|line| {
                let value = line.strip_prefix("VmRSS:")?.trim();
                let kilobytes = value.split_whitespace().next()?.parse::<u64>().ok()?;
                Some(kilobytes.saturating_mul(1024))
            })
        })
        .unwrap_or(0);

    MemoryUsage {
        rss,
        heap_total: 0,
        heap_used: 0,
        external: 0,
        array_buffers: 0,
    }
}

fn parse_optional_json_body(body: Bytes) -> Result<Value, String> {
    if body.is_empty() {
        return Ok(json!({}));
    }

    serde_json::from_slice::<Value>(&body).map_err(|error| format!("Error: Invalid JSON body: {error}"))
}

fn did_resolution_error_doc(error: &str) -> Value {
    json!({
        "didResolutionMetadata": {
            "error": error
        },
        "didDocument": {},
        "didDocumentMetadata": {}
    })
}

pub(crate) async fn registries(State(state): State<AppState>) -> impl IntoResponse {
    record_metrics(&state, "GET", "/registries", 200, 0.0);
    Json(state.supported_registries.lock().await.clone())
}

pub(crate) async fn generate_did(
    State(state): State<AppState>,
    Json(payload): Json<Value>,
) -> Response {
    let start = Instant::now();
    match generate_did_from_operation(&state.config, &payload) {
        Ok(did) => {
            record_metrics(
                &state,
                "POST",
                "/did/generate",
                200,
                start.elapsed().as_secs_f64(),
            );
            Json(json!(did)).into_response()
        }
        Err(error) => {
            record_metrics(
                &state,
                "POST",
                "/did/generate",
                400,
                start.elapsed().as_secs_f64(),
            );
            (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": error.to_string() })),
            )
                .into_response()
        }
    }
}

const OPERATION_TYPES: [&str; 3] = ["create", "update", "delete"];

// The `operation` label is the operation's type when it is one of the three
// types, and the `registry` label is the operation's registry when the node
// supports it; any other value is labelled `other`. The body is the caller's,
// and every distinct label value is a series kept for the life of the process.
// The TypeScript Gatekeeper applies the same rule.
pub(crate) fn did_operation_labels(payload: &Value, supported: &[String]) -> (String, String) {
    let operation = payload
        .get("type")
        .and_then(Value::as_str)
        .filter(|value| OPERATION_TYPES.contains(value))
        .unwrap_or("other");
    let registry = payload
        .get("registration")
        .and_then(|v| v.get("registry"))
        .and_then(Value::as_str)
        .filter(|value| supported.iter().any(|item| item == value))
        .unwrap_or("other");
    (operation.to_string(), registry.to_string())
}

pub(crate) async fn create_did(
    State(state): State<AppState>,
    Json(payload): Json<Value>,
) -> Response {
    let start = Instant::now();
    let result = handle_did_operation(&state, &payload).await;
    let (op_type, registry) = {
        let supported = state.supported_registries.lock().await;
        did_operation_labels(&payload, &supported)
    };

    match result {
        Ok(result_value) => {
            state
                .metrics
                .did_operations_total
                .with_label_values(&[&op_type, &registry, "success"])
                .inc();
            record_metrics(&state, "POST", "/did", 200, start.elapsed().as_secs_f64());
            Json(result_value).into_response()
        }
        Err(error) => {
            state
                .metrics
                .did_operations_total
                .with_label_values(&[&op_type, &registry, "error"])
                .inc();
            let status = crate::events::operation_error_status(&error);
            record_metrics(
                &state,
                "POST",
                "/did",
                status.as_u16(),
                start.elapsed().as_secs_f64(),
            );
            text_error_response(status, &format!("Error: {}", error))
        }
    }
}

pub(crate) async fn list_dids(
    State(state): State<AppState>,
    body: Bytes,
) -> Response {
    let start = Instant::now();
    let payload = match parse_optional_json_body(body) {
        Ok(payload) => payload,
        Err(error) => {
            record_metrics(
                &state,
                "POST",
                "/dids/",
                400,
                start.elapsed().as_secs_f64(),
            );
            return text_error_response(StatusCode::BAD_REQUEST, &error);
        }
    };
    let resolve = payload
        .get("resolve")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let updated_after = payload
        .get("updatedAfter")
        .and_then(Value::as_str)
        .map(ToString::to_string);
    let updated_before = payload
        .get("updatedBefore")
        .and_then(Value::as_str)
        .map(ToString::to_string);
    let resolve_options = ResolveOptions {
        version_time: payload
            .get("versionTime")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        version_sequence: payload
            .get("versionSequence")
            .and_then(Value::as_u64)
            .and_then(|value| usize::try_from(value).ok()),
        version_id: None,
        confirm: payload
            .get("confirm")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        verify: payload
            .get("verify")
            .and_then(Value::as_bool)
            .unwrap_or(false),
            version_ordinal: None,
        };
    let requested = payload.get("dids").and_then(Value::as_array).map(|items| {
        items
            .iter()
            .filter_map(Value::as_str)
            .map(ToString::to_string)
            .collect::<Vec<_>>()
    });

    if let Err(error) = crate::history::ensure_history_ready(&state).await {
        return text_error_response(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string());
    }
    let _history_guard = state.history_lock.lock().await;
    let dids = {
        let store = state.store.lock().await;
        store.list_dids(&state.config.did_prefix, requested.as_deref())
    };

    if resolve || updated_after.is_some() || updated_before.is_some() {
        let mut matches = Vec::new();
        for did in dids {
            let doc = resolve_local_doc_async(&state, &did, resolve_options.clone()).await;
            let Ok(doc) = doc else {
                continue;
            };

            let updated = doc
                .get("didDocumentMetadata")
                .and_then(|value| value.get("updated").or_else(|| value.get("created")))
                .and_then(Value::as_str)
                .unwrap_or("");

            if let Some(after) = updated_after.as_deref() {
                if updated <= after {
                    continue;
                }
            }
            if let Some(before) = updated_before.as_deref() {
                if updated >= before {
                    continue;
                }
            }
            matches.push((updated.to_string(), did, doc));
        }

        matches.sort_by(|a, b| a.0.cmp(&b.0));
        let docs = matches
            .iter()
            .map(|(_, _, doc)| doc.clone())
            .collect::<Vec<_>>();
        let filtered_dids = matches
            .into_iter()
            .map(|(_, did, _)| did)
            .collect::<Vec<_>>();

        record_metrics(&state, "POST", "/dids/", 200, start.elapsed().as_secs_f64());
        if resolve {
            Json(json!(docs)).into_response()
        } else {
            Json(json!(filtered_dids)).into_response()
        }
    } else {
        record_metrics(&state, "POST", "/dids/", 200, start.elapsed().as_secs_f64());
        Json(json!(dids)).into_response()
    }
}

pub(crate) async fn export_dids(
    State(state): State<AppState>,
    body: Bytes,
) -> Response {
    let start = Instant::now();
    let payload = match parse_optional_json_body(body) {
        Ok(payload) => payload,
        Err(error) => {
            record_metrics(
                &state,
                "POST",
                "/dids/export",
                400,
                start.elapsed().as_secs_f64(),
            );
            return text_error_response(StatusCode::BAD_REQUEST, &error);
        }
    };
    let requested = payload.get("dids").and_then(Value::as_array).map(|items| {
        items
            .iter()
            .filter_map(Value::as_str)
            .map(ToString::to_string)
            .collect::<Vec<_>>()
    });

    let store = state.store.lock().await;
    let dids = store.list_dids(&state.config.did_prefix, requested.as_deref());
    let batch = dids
        .iter()
        .map(|did| store.get_events(did))
        .collect::<Vec<_>>();

    record_metrics(
        &state,
        "POST",
        "/dids/export",
        200,
        start.elapsed().as_secs_f64(),
    );
    Json(json!(batch)).into_response()
}

pub(crate) async fn remove_dids(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<Value>,
) -> Response {
    let _history_guard = state.history_lock.lock().await;
    let start = Instant::now();
    if let Some(response) = require_admin_key(&state, &headers) {
        return response;
    }

    let dids = match payload.get("dids").and_then(Value::as_array) {
        Some(items) => items
            .iter()
            .filter_map(Value::as_str)
            .map(ToString::to_string)
            .collect::<Vec<_>>(),
        None if payload.is_array() => payload
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(ToString::to_string)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default(),
        None => Vec::new(),
    };

    if dids.is_empty() {
        record_metrics(
            &state,
            "POST",
            "/dids/remove",
            500,
            start.elapsed().as_secs_f64(),
        );
        return text_error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Error: Invalid parameter: dids",
        );
    }

    let ok = crate::history::remove_histories(&state, &dids)
        .await
        .is_ok();
    record_metrics(
        &state,
        "POST",
        "/dids/remove",
        200,
        start.elapsed().as_secs_f64(),
    );
    Json(json!(ok)).into_response()
}

pub(crate) async fn import_dids(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<Value>,
) -> Response {
    let start = Instant::now();
    if let Some(response) = require_admin_key(&state, &headers) {
        return response;
    }
    // Hold admission through fetching/enqueueing or the complete rewind.
    let Ok(_admission) = state.import_admission.try_read() else {
        return text_error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Gatekeeper is rewinding; retry import",
        );
    };

    let did_batches = match payload.as_array() {
        Some(items) => items,
        None => {
            record_metrics(
                &state,
                "POST",
                "/dids/import",
                500,
                start.elapsed().as_secs_f64(),
            );
            return text_error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "TypeError: dids.flat is not a function",
            );
        }
    };

    let flat_batch = did_batches
        .iter()
        .filter_map(Value::as_array)
        .flat_map(|events| events.iter().cloned())
        .collect::<Vec<_>>();

    // A DID export handed back in cannot vouch for a chain's confirmation.
    let result = import_batch_impl(&state, &relay_hints(&flat_batch)).await;
    record_metrics(
        &state,
        "POST",
        "/dids/import",
        200,
        start.elapsed().as_secs_f64(),
    );
    Json(json!(result)).into_response()
}

pub(crate) async fn export_batch(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let start = Instant::now();
    if let Some(response) = require_admin_key(&state, &headers) {
        return response;
    }
    let payload = match parse_optional_json_body(body) {
        Ok(payload) => payload,
        Err(error) => {
            record_metrics(
                &state,
                "POST",
                "/batch/export",
                400,
                start.elapsed().as_secs_f64(),
            );
            return text_error_response(StatusCode::BAD_REQUEST, &error);
        }
    };

    let requested = payload.get("dids").and_then(Value::as_array).map(|items| {
        items
            .iter()
            .filter_map(Value::as_str)
            .map(ToString::to_string)
            .collect::<Vec<_>>()
    });

    let store = state.store.lock().await;
    let dids = store.list_dids(&state.config.did_prefix, requested.as_deref());
    let mut events = Vec::new();
    for did in dids {
        let did_events = store.get_events(&did);
        // Export a DID if ANY of its operations is non-local, not only the create op. A DID
        // created `local` and later promoted (e.g. via change-registry) has a `local` create op
        // but a non-local update; keying only on the create op left it un-exportable, so the
        // promotion never reached peers. The whole history is extended below, so a peer receives
        // the `local` create op too and can reconstruct the DID.
        let exportable = did_events.iter().any(crate::event_index::is_exportable);

        if exportable {
            events.extend(did_events);
        }
    }

    events.sort_by(|a, b| {
        let left = a
            .operation
            .get("proof")
            .and_then(|value| value.get("created"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let right = b
            .operation
            .get("proof")
            .and_then(|value| value.get("created"))
            .and_then(Value::as_str)
            .unwrap_or("");
        left.cmp(right)
    });

    record_metrics(
        &state,
        "POST",
        "/batch/export",
        200,
        start.elapsed().as_secs_f64(),
    );
    Json(json!(events)).into_response()
}

// The most heads one page of `GET /sync/heads`, or one lookup, returns.
const MAX_HEADS: usize = 10_000;

/// A page of the head of each exportable DID's accepted history, in ascending
/// DID order: the version ID of its last operation, as resolution reports it.
/// `next` is absent on the last page.
pub(crate) async fn list_heads(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(pairs): Query<Vec<(String, String)>>,
) -> Response {
    let start = Instant::now();
    if let Some(response) = require_admin_key(&state, &headers) {
        return response;
    }
    let invalid = |field: &str| {
        record_metrics(&state, "GET", "/sync/heads", 400, start.elapsed().as_secs_f64());
        (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": format!("Invalid parameter: {field}") })),
        )
            .into_response()
    };
    let after = match single_query_value(&pairs, "after") {
        Ok(Some("")) | Err(()) => return invalid("after"),
        Ok(after) => after,
    };
    let Ok(limit) = query_count(&pairs, "limit", MAX_HEADS as u64, 1, 9_007_199_254_740_991) else {
        return invalid("limit");
    };
    let limit = (limit as usize).min(MAX_HEADS);

    if let Err(error) = crate::history::ensure_history_ready(&state).await {
        return text_error_response(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string());
    }
    // Every DID listed shares the node's prefix, so a cursor with another
    // prefix comes before all of them or after all of them.
    let prefix = &state.config.did_prefix;
    let with_colon = format!("{prefix}:");
    if after.is_some_and(|after| !after.starts_with(&with_colon) && after > with_colon.as_str()) {
        record_metrics(&state, "GET", "/sync/heads", 200, start.elapsed().as_secs_f64());
        return Json(json!({ "heads": [] })).into_response();
    }
    let after_key = after.and_then(|after| after.strip_prefix(&with_colon));
    let _history_guard = state.history_lock.lock().await;
    let page = state.store.lock().await.list_heads(after_key, limit);
    let heads: Vec<(String, String)> = page
        .heads
        .into_iter()
        .map(|(key, head)| (format!("{prefix}:{key}"), head))
        .collect();
    let body = match (page.more, heads.last()) {
        (true, Some((next, _))) => json!({ "heads": heads, "next": next }),
        _ => json!({ "heads": heads }),
    };
    record_metrics(&state, "GET", "/sync/heads", 200, start.elapsed().as_secs_f64());
    Json(body).into_response()
}

/// The heads of the listed DIDs that have one, in the order asked for, once each.
pub(crate) async fn lookup_heads(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let start = Instant::now();
    if let Some(response) = require_admin_key(&state, &headers) {
        return response;
    }
    let invalid = || {
        record_metrics(&state, "POST", "/sync/heads", 400, start.elapsed().as_secs_f64());
        (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Invalid parameter: dids" })),
        )
            .into_response()
    };
    let Ok(payload) = parse_optional_json_body(body) else { return invalid() };
    let Some(dids) = payload.get("dids").and_then(Value::as_array) else { return invalid() };
    if dids.len() > MAX_HEADS {
        return invalid();
    }
    let Some(dids) = dids.iter().map(Value::as_str).collect::<Option<Vec<_>>>() else {
        return invalid();
    };

    if let Err(error) = crate::history::ensure_history_ready(&state).await {
        return text_error_response(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string());
    }
    let _history_guard = state.history_lock.lock().await;
    let store = state.store.lock().await;
    let prefix = &state.config.did_prefix;
    let mut seen = HashSet::new();
    let mut heads = Vec::new();
    for did in dids {
        if !seen.insert(did) {
            continue;
        }
        let key = did.rsplit(':').next().unwrap_or(did);
        if did != format!("{prefix}:{key}") {
            continue;
        }
        if let Some(head) = store.lookup_head(key) {
            heads.push((did.to_string(), head));
        }
    }
    drop(store);
    record_metrics(&state, "POST", "/sync/heads", 200, start.elapsed().as_secs_f64());
    Json(json!({ "heads": heads })).into_response()
}

pub(crate) async fn import_batch(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<Value>,
) -> Response {
    let start = Instant::now();
    if let Some(response) = require_admin_key(&state, &headers) {
        return response;
    }
    // Hold admission through fetching/enqueueing or the complete rewind.
    let Ok(_admission) = state.import_admission.try_read() else {
        return text_error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Gatekeeper is rewinding; retry import",
        );
    };

    let batch = match payload.as_array() {
        Some(items) if !items.is_empty() => items.to_vec(),
        _ => {
            record_metrics(
                &state,
                "POST",
                "/batch/import",
                500,
                start.elapsed().as_secs_f64(),
            );
            return text_error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Error: Invalid parameter: batch",
            );
        }
    };

    let result = import_batch_impl(&state, &relay_hints(&batch)).await;
    record_metrics(
        &state,
        "POST",
        "/batch/import",
        200,
        start.elapsed().as_secs_f64(),
    );
    Json(json!(result)).into_response()
}

pub(crate) async fn import_batch_by_cids(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<Value>,
) -> Response {
    let start = Instant::now();
    if let Some(response) = require_admin_key(&state, &headers) {
        return response;
    }
    // Hold admission through fetching/enqueueing or the complete rewind.
    let Ok(_admission) = state.import_admission.try_read() else {
        return text_error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Gatekeeper is rewinding; retry import",
        );
    };

    let cids = match payload.get("cids").and_then(Value::as_array) {
        Some(items) if !items.is_empty() => items,
        _ => {
            record_metrics(
                &state,
                "POST",
                "/batch/import/cids",
                500,
                start.elapsed().as_secs_f64(),
            );
            return text_error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Error: Invalid parameter: cids",
            );
        }
    };
    let metadata = match payload.get("metadata") {
        Some(value) if value.is_object() => value,
        _ => {
            record_metrics(
                &state,
                "POST",
                "/batch/import/cids",
                500,
                start.elapsed().as_secs_f64(),
            );
            return text_error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Error: Invalid parameter: metadata",
            );
        }
    };
    let has_registry = metadata
        .get("registry")
        .and_then(Value::as_str)
        .is_some_and(|value| !value.is_empty());
    let has_time = metadata
        .get("time")
        .and_then(Value::as_str)
        .is_some_and(|value| !value.is_empty());
    let has_ordinal = metadata.get("ordinal").is_some();
    let chain_position = metadata.get("registry").and_then(Value::as_str).is_some_and(|registry| {
        if crate::is_unanchored_registry(registry) {
            crate::proofs::valid_unanchored_ordinal(metadata.get("ordinal"))
        } else {
            crate::proofs::has_chain_metadata(metadata.get("ordinal"), metadata.get("registration"), true)
        }
    });
    if !has_registry || !has_time || !has_ordinal || !chain_position {
        record_metrics(
            &state,
            "POST",
            "/batch/import/cids",
            500,
            start.elapsed().as_secs_f64(),
        );
        return text_error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Error: Invalid parameter: metadata",
        );
    }

    let mut batch = Vec::new();
    for (index, value) in cids.iter().enumerate() {
        let Some(cid) = value.as_str() else { continue; };
        let cached = {
            let store = state.store.lock().await;
            store.get_operation(cid)
        };

        let fetched = match cached_operation(&cached) {
            Some(_) => None,
            None => fetch_ipfs_json(&state, cid).await,
        };

        let (operation, persist) = resolve_cid_operation(cached, fetched);

        if persist {
            if let Some(op) = operation.as_ref() {
                let mut store = state.store.lock().await;
                if let Err(error) = store.add_operation(cid, op.clone()) {
                    error!("failed to persist imported operation {cid}: {error}");
                }
            }
        }

        if let Some(operation) = operation {
            let ordinal = metadata
                .get("ordinal")
                .and_then(Value::as_array)
                .map(|items| {
                    let mut values = items
                        .iter()
                        .filter_map(crate::proofs::ordinal_component)
                        .collect::<Vec<_>>();
                    values.push(index as u64);
                    values
                })
                .unwrap_or_else(|| vec![index as u64]);

            let mut reg = metadata.get("registration").cloned().unwrap_or(Value::Null);
            if let Some(obj) = reg.as_object_mut() {
                obj.insert("opidx".to_string(), Value::from(index));
            }

            batch.push(json!({
                "registry": metadata.get("registry").cloned().unwrap_or(Value::String("hyperswarm".to_string())),
                "time": metadata.get("time").cloned().unwrap_or(Value::String(chrono_like_now())),
                "ordinal": ordinal,
                "operation": operation,
                "opid": cid,
                "registration": reg
            }));
        }
    }

    let result = import_batch_impl(&state, &batch).await;
    record_metrics(
        &state,
        "POST",
        "/batch/import/cids",
        200,
        start.elapsed().as_secs_f64(),
    );
    Json(json!(result)).into_response()
}

pub(crate) async fn get_queue(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(registry): Path<String>,
) -> Response {
    let start = Instant::now();
    if let Some(response) = require_admin_key(&state, &headers) {
        return response;
    }
    if !is_valid_registry(&registry) {
        record_metrics(
            &state,
            "GET",
            "/queue/:registry",
            500,
            start.elapsed().as_secs_f64(),
        );
        return text_error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("Error: Invalid parameter: registry={registry}"),
        );
    }

    {
        let mut supported = state.supported_registries.lock().await;
        if !supported.contains(&registry) {
            supported.push(registry.clone());
        }
    }

    let store = state.store.lock().await;
    let queue = store.get_queue(&registry);
    record_metrics(
        &state,
        "GET",
        "/queue/:registry",
        200,
        start.elapsed().as_secs_f64(),
    );
    Json(json!(queue)).into_response()
}

pub(crate) async fn clear_queue(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(registry): Path<String>,
    Json(payload): Json<Value>,
) -> Response {
    let start = Instant::now();
    if let Some(response) = require_admin_key(&state, &headers) {
        return response;
    }
    if !is_valid_registry(&registry) {
        record_metrics(
            &state,
            "POST",
            "/queue/:registry/clear",
            500,
            start.elapsed().as_secs_f64(),
        );
        return text_error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("Error: Invalid parameter: registry={registry}"),
        );
    }

    let events = payload.as_array().cloned().unwrap_or_default();
    let operations = events
        .into_iter()
        .filter(|value| value.is_object())
        .collect::<Vec<_>>();

    // Return the boolean the TypeScript gatekeeper returns, not the remaining
    // queue. GatekeeperDb.clearQueue and GatekeeperClient.clearQueue are both
    // typed Promise<boolean>, so a TS client talking to this service previously
    // received an array where it expected a boolean. (The swagger annotation
    // documented an array; the annotation was wrong, and is corrected alongside
    // this change.) Also propagate the store result instead of discarding it —
    // `let _ =` meant a storage failure was reported as success.
    let cleared = {
        let mut store = state.store.lock().await;
        let cleared = store.clear_queue(&registry, &operations).unwrap_or(false);
        // Lifted while the store is locked, so that it cannot interleave with
        // an append marking the queue full. The next operation queued finds
        // out whether the queue is still full.
        if cleared {
            state
                .full_queues
                .lock()
                .await
                .retain(|item| item != &registry);
        }
        cleared
    };
    record_metrics(
        &state,
        "POST",
        "/queue/:registry/clear",
        200,
        start.elapsed().as_secs_f64(),
    );
    Json(json!(cleared)).into_response()
}

pub(crate) async fn process_events_route(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Response {
    let start = Instant::now();
    if let Some(response) = require_admin_key(&state, &headers) {
        return response;
    }

    let result = process_events_impl(&state).await;
    record_metrics(
        &state,
        "POST",
        "/events/process",
        200,
        start.elapsed().as_secs_f64(),
    );
    Json(json!(result)).into_response()
}

pub(crate) async fn db_reset(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let _history_guard = state.history_lock.lock().await;
    let start = Instant::now();
    if let Some(response) = require_admin_key(&state, &headers) {
        return response;
    }
    if env::var("NODE_ENV").ok().as_deref() == Some("production") {
        record_metrics(
            &state,
            "GET",
            "/db/reset",
            403,
            start.elapsed().as_secs_f64(),
        );
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "Database reset is disabled in production" })),
        )
            .into_response();
    }

    let ok = {
        let mut store = state.store.lock().await;
        store.reset_db().is_ok()
    };
    state.events_seen.lock().await.clear();
    *state.candidates_ready.lock().await = false;
    state.dependents.lock().await.clear();
    *state.history_ready.lock().await = false;
    state.verified_dids.lock().await.clear();
    state.import_queue.lock().await.clear();
    state.full_queues.lock().await.clear();
    clear_search_index(&state).await;
    record_metrics(
        &state,
        "GET",
        "/db/reset",
        200,
        start.elapsed().as_secs_f64(),
    );
    Json(json!(ok)).into_response()
}

pub(crate) async fn db_verify(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let start = Instant::now();
    if let Some(response) = require_admin_key(&state, &headers) {
        return response;
    }

    let result = match verify_db_impl(&state, true).await {
        Ok(result) => result,
        Err(error) => {
            record_metrics(&state, "GET", "/db/verify", 500, start.elapsed().as_secs_f64());
            return text_error_response(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string());
        }
    };
    build_search_index(&state).await;
    record_metrics(
        &state,
        "GET",
        "/db/verify",
        200,
        start.elapsed().as_secs_f64(),
    );
    Json(json!(result)).into_response()
}

pub(crate) async fn search_docs(
    State(state): State<AppState>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let start = Instant::now();
    let q = query.get("q").cloned().unwrap_or_default();
    if q.is_empty() {
        record_metrics(&state, "GET", "/search", 200, start.elapsed().as_secs_f64());
        return Json(json!([])).into_response();
    }

    let result = search_docs_impl(&state, &q).await;
    record_metrics(&state, "GET", "/search", 200, start.elapsed().as_secs_f64());
    Json(json!(result)).into_response()
}

// Query values for the events listing. A repeated parameter is invalid rather
// than first- or last-wins, and counts must be plain safe integers, so both
// ports accept exactly the same requests.
fn single_query_value<'a>(pairs: &'a [(String, String)], name: &str) -> Result<Option<&'a str>, ()> {
    let mut values = pairs.iter().filter(|(key, _)| key == name).map(|(_, value)| value.as_str());
    let first = values.next();
    if values.next().is_some() {
        return Err(());
    }
    Ok(first)
}

fn query_time(pairs: &[(String, String)], name: &str) -> Result<Option<i64>, ()> {
    match single_query_value(pairs, name)? {
        None => Ok(None),
        Some(value) => crate::event_index::event_time_millis(value).map(Some).ok_or(()),
    }
}

fn query_count(pairs: &[(String, String)], name: &str, default: u64, min: u64, max: u64) -> Result<u64, ()> {
    match single_query_value(pairs, name)? {
        None => Ok(default),
        Some(value) if !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit()) => {
            let count = value.parse::<u64>().map_err(|_| ())?;
            if (min..=max).contains(&count) { Ok(count) } else { Err(()) }
        }
        Some(_) => Err(()),
    }
}

pub(crate) async fn list_events(
    State(state): State<AppState>,
    Query(pairs): Query<Vec<(String, String)>>,
) -> Response {
    let start = Instant::now();
    let invalid = |field: &str| {
        record_metrics(&state, "GET", "/events", 400, start.elapsed().as_secs_f64());
        (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": format!("Invalid parameter: {field}") })),
        )
            .into_response()
    };
    let Ok(after) = query_time(&pairs, "after") else { return invalid("after") };
    let Ok(before) = query_time(&pairs, "before") else { return invalid("before") };
    let registry = match single_query_value(&pairs, "registry") {
        Ok(Some("")) | Err(()) => return invalid("registry"),
        Ok(registry) => registry,
    };
    let Ok(limit) = query_count(&pairs, "limit", 50, 1, 1000) else { return invalid("limit") };
    let Ok(offset) = query_count(&pairs, "offset", 0, 0, 9_007_199_254_740_991) else { return invalid("offset") };

    if let Err(error) = crate::history::ensure_history_ready(&state).await {
        return text_error_response(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string());
    }
    let _history_guard = state.history_lock.lock().await;
    let query = crate::event_index::EventQuery {
        after,
        before,
        registry,
        limit: limit as usize,
        offset: usize::try_from(offset).unwrap_or(usize::MAX),
    };
    let (total, events) = state
        .store
        .lock()
        .await
        .list_events(&state.config.did_prefix, &query);
    record_metrics(&state, "GET", "/events", 200, start.elapsed().as_secs_f64());
    Json(json!({ "total": total, "events": events })).into_response()
}

// The most DIDs that one request of `POST /dids/versions` may name.
const MAX_VERSIONS_DIDS: usize = 100;

/// Every version of each requested DID, oldest first, each as resolution
/// returns it for that `versionSequence`. A DID this node cannot resolve has
/// none. A request may name at most `MAX_VERSIONS_DIDS` DIDs, each once.
pub(crate) async fn resolve_versions(State(state): State<AppState>, body: Bytes) -> Response {
    let start = Instant::now();
    let invalid = || {
        record_metrics(&state, "POST", "/dids/versions", 400, start.elapsed().as_secs_f64());
        (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Invalid parameter: dids" })),
        )
            .into_response()
    };
    let Ok(payload) = parse_optional_json_body(body) else { return invalid() };
    let Some(items) = payload.get("dids").and_then(Value::as_array) else { return invalid() };
    if items.len() > MAX_VERSIONS_DIDS {
        return invalid();
    }
    let mut dids = Vec::with_capacity(items.len());
    let mut named = HashSet::with_capacity(items.len());
    for item in items {
        let Some(did) = item.as_str() else { return invalid() };
        if !named.insert(did) {
            return invalid();
        }
        dids.push(did.to_string());
    }

    let mut all: Vec<Vec<Value>> = Vec::with_capacity(dids.len());
    let mut first = true;
    for did in &dids {
        // With the JSON and SQLite stores a history is read and resolved without
        // awaiting, so the task yields between DIDs to let other requests run on
        // the same worker.
        if !first {
            tokio::task::yield_now().await;
        }
        first = false;
        // Readiness is checked for each DID, as `resolve_did` checks it, because
        // a failed import or rewind between two DIDs clears it.
        if let Err(error) = crate::history::ensure_history_ready(&state).await {
            return text_error_response(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string());
        }
        // The store finds a history by the last part of the name it is given, so
        // what is not a DID is turned away here and has no versions.
        if !is_valid_did(did) {
            all.push(Vec::new());
            continue;
        }
        // The locks are held for one DID at a time and released at the end of
        // its iteration, so that the versions of a DID are of one history
        // without holding off other readers and imports for the whole request.
        let _history_guard = state.history_lock.lock().await;
        let store = state.store.lock().await;
        // One read of the history serves every version of the DID.
        let events = store.get_events(did);
        let mut versions = Vec::with_capacity(events.len());
        for sequence in 1..=events.len() {
            let options = ResolveOptions {
                version_sequence: Some(sequence),
                ..Default::default()
            };
            // A failure here is not the end of the history. It is an error, so
            // that a reader is never handed part of one as the whole.
            let mut doc = match store.resolve_doc_from(did, options, &events) {
                Ok(doc)
                    if doc.pointer("/didResolutionMetadata/error").is_none()
                        && document_sequence(&doc) == sequence as u64 =>
                {
                    doc
                }
                _ => {
                    record_metrics(&state, "POST", "/dids/versions", 500, start.elapsed().as_secs_f64());
                    return text_error_response(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        &format!("Error: version {sequence} of {did} did not resolve"),
                    );
                }
            };
            // When it was read is not part of what the version is.
            if let Some(object) = doc.as_object_mut() {
                object.remove("didResolutionMetadata");
            }
            versions.push(doc);
        }
        all.push(versions);
    }
    record_metrics(&state, "POST", "/dids/versions", 200, start.elapsed().as_secs_f64());
    Json(all).into_response()
}

pub(crate) async fn list_changes(
    State(state): State<AppState>,
    Query(pairs): Query<Vec<(String, String)>>,
) -> Response {
    let start = Instant::now();
    let invalid = |field: &str| {
        record_metrics(&state, "GET", "/changes", 400, start.elapsed().as_secs_f64());
        (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": format!("Invalid parameter: {field}") })),
        )
            .into_response()
    };
    // Without a sequence the answer is only where the node stands, so an absent
    // `since` is kept apart from zero.
    let since = match single_query_value(&pairs, "since") {
        Ok(None) => None,
        Ok(Some(_)) => match query_count(&pairs, "since", 0, 0, 9_007_199_254_740_991) {
            Ok(since) => Some(since),
            Err(()) => return invalid("since"),
        },
        Err(()) => return invalid("since"),
    };
    let Ok(limit) = query_count(&pairs, "limit", 1000, 1, 1000) else { return invalid("limit") };

    if let Err(error) = crate::history::ensure_history_ready(&state).await {
        return text_error_response(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string());
    }
    let _history_guard = state.history_lock.lock().await;
    let page = state.store.lock().await.list_changes(since, limit as usize);
    let changes: Vec<Value> = page
        .changes
        .iter()
        .map(|(key, sequence)| {
            json!({
                "did": format!("{}:{key}", state.config.did_prefix),
                "sequence": sequence,
            })
        })
        .collect();
    record_metrics(&state, "GET", "/changes", 200, start.elapsed().as_secs_f64());
    Json(json!({ "epoch": page.epoch, "sequence": page.sequence, "changes": changes })).into_response()
}

// The most DIDs one page of `GET /controllers/:did/assets` returns, and its
// default.
const MAX_CONTROLLED_ASSETS: u64 = 1000;

/// A page of the assets a DID controls, in ascending DID order, from the
/// controller index. `next` is absent on the last page.
pub(crate) async fn list_controlled_assets(
    State(state): State<AppState>,
    Path(controller): Path<String>,
    Query(pairs): Query<Vec<(String, String)>>,
) -> Response {
    let start = Instant::now();
    let route = "/controllers/:did/assets";
    let invalid = |field: &str| {
        record_metrics(&state, "GET", route, 400, start.elapsed().as_secs_f64());
        (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": format!("Invalid parameter: {field}") })),
        )
            .into_response()
    };
    let after = match single_query_value(&pairs, "after") {
        Ok(Some("")) | Err(()) => return invalid("after"),
        Ok(after) => after,
    };
    let Ok(limit) = query_count(
        &pairs,
        "limit",
        MAX_CONTROLLED_ASSETS,
        1,
        MAX_CONTROLLED_ASSETS,
    ) else {
        return invalid("limit");
    };

    if let Err(error) = crate::history::ensure_history_ready(&state).await {
        record_metrics(&state, "GET", route, 500, start.elapsed().as_secs_f64());
        return text_error_response(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string());
    }
    let (assets, more) =
        crate::controlled_assets_impl(&state, &controller, after, limit as usize).await;
    let body = match (more, assets.last()) {
        (true, Some(next)) => json!({ "assets": assets, "next": next }),
        _ => json!({ "assets": assets }),
    };
    record_metrics(&state, "GET", route, 200, start.elapsed().as_secs_f64());
    Json(body).into_response()
}

pub(crate) async fn query_docs(
    State(state): State<AppState>,
    Json(payload): Json<Value>,
) -> Response {
    let start = Instant::now();
    let Some(where_clause) = payload.get("where") else {
        record_metrics(&state, "POST", "/query", 400, start.elapsed().as_secs_f64());
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "`where` must be an object" })),
        )
            .into_response();
    };
    if !where_clause.is_object() {
        record_metrics(&state, "POST", "/query", 400, start.elapsed().as_secs_f64());
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "`where` must be an object" })),
        )
            .into_response();
    }

    match query_docs_impl(&state, where_clause).await {
        Ok(result) => {
            record_metrics(&state, "POST", "/query", 200, start.elapsed().as_secs_f64());
            Json(json!(result)).into_response()
        }
        Err(error) => {
            error!("/api/v1/query error: {error}");
            record_metrics(&state, "POST", "/query", 500, start.elapsed().as_secs_f64());
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": error.to_string() })),
            )
                .into_response()
        }
    }
}

pub(crate) async fn get_latest_block(
    State(state): State<AppState>,
    Path(registry): Path<String>,
) -> Response {
    let start = Instant::now();
    if !is_valid_registry(&registry) {
        record_metrics(
            &state,
            "GET",
            "/block/:registry/latest",
            500,
            start.elapsed().as_secs_f64(),
        );
        return text_error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("Error: Invalid parameter: registry={registry}"),
        );
    }

    let store = state.store.lock().await;
    let block = store.get_block(&registry, None);
    record_metrics(
        &state,
        "GET",
        "/block/:registry/latest",
        200,
        start.elapsed().as_secs_f64(),
    );
    Json(json!(block)).into_response()
}

pub(crate) async fn get_block_by_id(
    State(state): State<AppState>,
    Path((registry, block_id)): Path<(String, String)>,
) -> Response {
    let start = Instant::now();
    if !is_valid_registry(&registry) {
        record_metrics(
            &state,
            "GET",
            "/block/:registry/:blockId",
            500,
            start.elapsed().as_secs_f64(),
        );
        return text_error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("Error: Invalid parameter: registry={registry}"),
        );
    }

    let block_key = block_id
        .parse::<u64>()
        .ok()
        .map(BlockLookup::Height)
        .unwrap_or(BlockLookup::Hash(block_id));
    let store = state.store.lock().await;
    let block = store.get_block(&registry, Some(block_key));
    record_metrics(
        &state,
        "GET",
        "/block/:registry/:blockId",
        200,
        start.elapsed().as_secs_f64(),
    );
    Json(json!(block)).into_response()
}

pub(crate) async fn rewind_registry(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(registry): Path<String>,
    Json(payload): Json<Value>,
) -> Response {
    if let Some(response) = require_admin_key(&state, &headers) {
        return response;
    }
    // Hold admission through fetching/enqueueing or the complete rewind.
    let Ok(_admission) = state.import_admission.try_write() else {
        return text_error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Gatekeeper is importing or rewinding; retry rewind",
        );
    };
    let from_height = payload
        .get("fromHeight")
        .and_then(crate::proofs::ordinal_component);
    if !is_valid_registry(&registry)
        || crate::event_policy::is_unanchored_registry(&registry)
        || from_height.is_none_or(|height| height > 9_007_199_254_740_991)
    {
        return text_error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Invalid registry/fromHeight",
        );
    }
    if let Err(error) = crate::history::ensure_history_ready(&state).await {
        return text_error_response(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string());
    }
    {
        let mut busy = state.processing_events.lock().await;
        if *busy {
            return text_error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Gatekeeper is processing events; retry rewind",
            );
        }
        *busy = true;
    }
    let _guard = state.history_lock.lock().await;
    let result = crate::history::rewind_registry(&state, &registry, from_height.unwrap()).await;
    *state.processing_events.lock().await = false;
    match result {
        Ok(()) => Json(json!(true)).into_response(),
        Err(error) => text_error_response(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string()),
    }
}

pub(crate) async fn add_block(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(registry): Path<String>,
    Json(payload): Json<Value>,
) -> Response {
    let start = Instant::now();
    if let Some(response) = require_admin_key(&state, &headers) {
        return response;
    }
    if !is_valid_registry(&registry) {
        record_metrics(
            &state,
            "POST",
            "/block/:registry",
            500,
            start.elapsed().as_secs_f64(),
        );
        return text_error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("Error: Invalid parameter: registry={registry}"),
        );
    }

    let mut store = state.store.lock().await;
    let ok = store.add_block(&registry, payload).is_ok();
    drop(store);
    record_metrics(
        &state,
        "POST",
        "/block/:registry",
        200,
        start.elapsed().as_secs_f64(),
    );
    Json(json!(ok)).into_response()
}

pub(crate) async fn resolve_did(
    State(state): State<AppState>,
    Path(did): Path<String>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if let Err(error) = crate::history::ensure_history_ready(&state).await {
        return text_error_response(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string());
    }
    let _history_guard = state.history_lock.lock().await;
    let start = Instant::now();
    let resolve_options = ResolveOptions {
        version_time: query.get("versionTime").cloned(),
        version_sequence: query
            .get("versionSequence")
            .and_then(|value| value.parse::<usize>().ok()),
        version_id: query.get("versionId").cloned(),
        confirm: query
            .get("confirm")
            .map(|value| value == "true")
            .unwrap_or(false),
        verify: query
            .get("verify")
            .map(|value| value == "true")
            .unwrap_or(false),
            version_ordinal: None,
        };

    // An option that cannot be used is an error, not a request for the latest
    // version, and is refused before any history is read. A DID that is itself
    // invalid is reported first.
    let local_doc = if is_valid_did(&did) && !version_options_valid(&query) {
        did_resolution_error_doc("invalidOptions")
    } else {
        resolve_local_or_error_doc(&state, &did, resolve_options.clone()).await
    };

    let local_doc = sequence_reached(local_doc, resolve_options.version_sequence);

    let already_fallback = headers.get("x-archon-confirm-fallback").is_some();
    let pending_successor = if resolve_options.confirm
        && resolve_options.version_id.is_none()
        && !already_fallback
        && !state.config.confirm_fallback_url.trim().is_empty()
        && local_doc.pointer("/didResolutionMetadata/error").is_none()
    {
        let mut latest_options = resolve_options.clone();
        latest_options.confirm = false;
        resolve_local_doc_async(&state, &did, latest_options).await.ok()
            .is_some_and(|latest| document_sequence(&latest) > document_sequence(&local_doc))
    } else {
        false
    };
    drop(_history_guard);
    let has_resolver_error = local_doc
        .get("didResolutionMetadata")
        .and_then(|value| value.get("error"))
        .is_some();

    // The universal resolver is for FOREIGN DID methods (did:web, did:ethr, ...).
    // This gatekeeper is itself an authority for its own method, so when a local
    // resolve of one of our own DIDs fails, an external universal resolver has
    // nothing to add: it has no driver for our method and the request simply
    // burns the full fallback_timeout_ms before failing. Skipping it here removes
    // that stall and lets the confirm fallback -- another Archon gatekeeper,
    // which *can* resolve our DIDs -- be tried immediately instead.
    // Mirrors services/gatekeeper/server/src/v1-did-router.ts.
    // Explicitly empty-checked rather than relying on `format!("{}:", "")`
    // yielding ":" (which no DID starts with). Both fall open; only this one says
    // so. Mirrors the TypeScript `prefix.length > 0 &&`.
    let prefix = state.config.did_prefix.trim_end_matches(':');
    let is_own_method = !prefix.is_empty() && did.starts_with(&format!("{prefix}:"));

    if has_resolver_error && !is_own_method && !state.config.fallback_url.trim().is_empty() {
        let url = format!(
            "{}/1.0/identifiers/{}",
            state.config.fallback_url.trim_end_matches('/'),
            url_encode_component(&did)
        );

        match state
            .client
            .get(url)
            .timeout(Duration::from_millis(state.config.fallback_timeout_ms))
            .send()
            .await
        {
            Ok(response) if response.status().is_success() => match response.bytes().await {
                Ok(body) => match serde_json::from_slice::<Value>(&body) {
                    Ok(resolved) => {
                        record_metrics(
                            &state,
                            "GET",
                            "/did/:did",
                            200,
                            start.elapsed().as_secs_f64(),
                        );
                        return Json(resolved).into_response();
                    }
                    Err(error) => {
                        error!("resolve DID fallback body parse failed: {error}");
                    }
                },
                Err(error) => {
                    error!("resolve DID fallback body read failed: {error}");
                }
            },
            Ok(_) => {}
            Err(error) => {
                error!("resolve DID fallback failed: {error}");
            }
        }
    }

    let local_confirmed = local_doc
        .get("didDocumentMetadata")
        .and_then(|value| value.get("confirmed"))
        .and_then(Value::as_bool)
        .unwrap_or(false);

    // A versionId names one operation; a peer's latest confirmed state is not an
    // answer to that question, so it is never delegated.
    // Mirrors services/gatekeeper/server/src/confirm-fallback.ts.
    if resolve_options.confirm
        && resolve_options.version_id.is_none()
        && !already_fallback
        && (local_doc.pointer("/didResolutionMetadata/error").and_then(Value::as_str) == Some("notFound")
            || (!has_resolver_error && (!local_confirmed || pending_successor)))
        && !state.config.confirm_fallback_url.trim().is_empty()
    {
        let url = confirm_fallback_url(&state.config.confirm_fallback_url, &did, &resolve_options);

        match state
            .client
            .get(url)
            .header("x-archon-confirm-fallback", "1")
            .timeout(Duration::from_millis(state.config.fallback_timeout_ms))
            .send()
            .await
        {
            Ok(response) if response.status().is_success() => match response.bytes().await {
                Ok(body) => match serde_json::from_slice::<Value>(&body) {
                    Ok(resolved) => {
                        if confirmed_fallback_improves(&resolved, &local_doc, &did, &resolve_options) {
                            record_metrics(
                                &state,
                                "GET",
                                "/did/:did",
                                200,
                                start.elapsed().as_secs_f64(),
                            );
                            return Json(resolved).into_response();
                        }
                    }
                    Err(error) => {
                        error!("confirmed Gatekeeper fallback body parse failed: {error}");
                    }
                },
                Err(error) => {
                    error!("confirmed Gatekeeper fallback body read failed: {error}");
                }
            },
            Ok(_) => {}
            Err(error) => {
                error!("confirmed Gatekeeper fallback failed: {error}");
            }
        }
    }

    record_metrics(
        &state,
        "GET",
        "/did/:did",
        200,
        start.elapsed().as_secs_f64(),
    );
    Json(local_doc).into_response()
}

// Local resolution for the /api/v1 reads, with a failure reported as a
// resolution error document. The caller holds the history lock.
async fn resolve_local_or_error_doc(state: &AppState, did: &str, options: ResolveOptions) -> Value {
    match resolve_local_doc_async(state, did, options).await {
        Ok(doc) => doc,
        Err(error) if is_valid_did(did) && crate::resolver::is_invalid_options(&error) => {
            did_resolution_error_doc("invalidOptions")
        }
        Err(_) => {
            // Use the same syntax check as the conformant surface. This previously
            // tested only for a `did:` prefix, so a DID that is syntactically
            // invalid for this method — a foreign method such as did:example:, or a
            // malformed CID — came back as notFound where the TypeScript gatekeeper
            // (and this service's own /1.0/identifiers surface) return invalidDid.
            // #676/#685/#687 brought the conformant surface to parity; this legacy
            // surface was never brought along.
            //
            // Deliberately NOT classify_conformant_error: that maps a non-DID-level
            // failure to internalError, which this surface has never returned.
            // notFound stays the default, matching TypeScript.
            let error_kind = if !is_valid_did(did) {
                "invalidDid"
            } else {
                "notFound"
            };
            did_resolution_error_doc(error_kind)
        }
    }
}

/// `GET /versions/:versionId`: what `GET /did/:did?versionId=` returns for the
/// DID that the stored operation with this CID targets. The operation only
/// names a DID: the store also holds operations that the DID's history did not
/// accept, and resolution is what checks that the version is in it. A value
/// that is not a CID, or that names no stored operation, is notFound, as a
/// versionId that names no operation in the history is.
pub(crate) async fn resolve_version_id(
    State(state): State<AppState>,
    Path(version_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if let Err(error) = crate::history::ensure_history_ready(&state).await {
        return text_error_response(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string());
    }
    let _history_guard = state.history_lock.lock().await;
    let start = Instant::now();

    // A version ID selects one version, so no other selector can be combined
    // with it, and confirm and verify are not offered here.
    let refused = ["versionTime", "versionSequence", "versionId", "confirm", "verify"]
        .iter()
        .any(|option| query.contains_key(*option));

    let doc = if refused {
        did_resolution_error_doc("invalidOptions")
    } else if cid::Cid::try_from(version_id.as_str()).is_err() {
        did_resolution_error_doc("notFound")
    } else {
        let operation = state.store.lock().await.get_operation(&version_id);
        let did = operation
            .and_then(|operation| {
                crate::proofs::infer_event_did(&state.config, &json!({ "operation": operation })).ok()
            })
            .filter(|did| is_valid_did(did));
        match did {
            Some(did) => {
                let options = ResolveOptions {
                    version_id: Some(version_id.clone()),
                    ..Default::default()
                };
                resolve_local_or_error_doc(&state, &did, options).await
            }
            None => did_resolution_error_doc("notFound"),
        }
    };
    drop(_history_guard);

    record_metrics(
        &state,
        "GET",
        "/versions/:versionId",
        200,
        start.elapsed().as_secs_f64(),
    );
    Json(doc).into_response()
}

// Shared resolution for the conformant /1.0/identifiers surface. confirm/verify are not DID
// Core parameters, so they are not accepted here; the surface always resolves confirmed,
// cryptographically verified state (only the standard version selectors are honored).
// Returns the resolved document, or an (HTTP status, DID Resolution error value) pair.
// A versionTime is a date-time in the form every other timestamp here takes,
// and a versionSequence is a positive integer no larger than JSON carries
// exactly. Anything else in either is an invalid option.
fn version_options_valid(query: &HashMap<String, String>) -> bool {
    const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
    let time_valid = query
        .get("versionTime")
        .map_or(true, |value| crate::proofs::verify_date_format(Some(value)));
    let sequence_valid = query.get("versionSequence").map_or(true, |value| {
        !value.is_empty()
            && value.bytes().all(|byte| byte.is_ascii_digit())
            && value
                .parse::<u64>()
                .is_ok_and(|sequence| (1..=MAX_SAFE_INTEGER).contains(&sequence))
    });
    time_valid && sequence_valid
}

async fn resolve_conformant(
    state: &AppState,
    did: &str,
    query: &HashMap<String, String>,
) -> std::result::Result<Value, (StatusCode, String)> {
    crate::history::ensure_history_ready(state)
        .await
        .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    let _history_guard = state.history_lock.lock().await;
    let options = ResolveOptions {
        version_time: query.get("versionTime").cloned(),
        version_sequence: query
            .get("versionSequence")
            .and_then(|value| value.parse::<usize>().ok()),
        version_id: query.get("versionId").cloned(),
        confirm: true,
        verify: true,
        version_ordinal: None,
    };

    if is_valid_did(did) && !version_options_valid(query) {
        return Err((StatusCode::BAD_REQUEST, "invalidOptions".to_string()));
    }

    let status_for = |error_kind: &str| -> StatusCode {
        match error_kind {
            "invalidDid" => StatusCode::BAD_REQUEST,
            "internalError" => StatusCode::INTERNAL_SERVER_ERROR,
            _ => StatusCode::NOT_FOUND,
        }
    };

    let requested_sequence = options.version_sequence;
    match resolve_local_doc_async(state, did, options).await {
        Ok(doc) => {
            let doc = sequence_reached(doc, requested_sequence);
            if let Some(error_kind) = doc
                .get("didResolutionMetadata")
                .and_then(|value| value.get("error"))
                .and_then(Value::as_str)
            {
                return Err((status_for(error_kind), error_kind.to_string()));
            }
            Ok(doc)
        }
        Err(error) => {
            // Distinguish DID-level failures (notFound/invalidDid -> 4xx) from genuine internal
            // failures (I/O, storage, crypto -> 500 internalError).
            let (code, error_kind) = classify_conformant_error(did, &error);
            if code >= 500 {
                // Surface the underlying cause for operators; the client only sees "internalError".
                error!("conformant resolution failed for {did}: {error:?}");
            }
            let status = StatusCode::from_u16(code).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
            Err((status, error_kind.to_string()))
        }
    }
}

// GET /1.0/identifiers/:did — standards-conformant DID resolution. Returns only the DID
// Resolution triple (didDocument, didResolutionMetadata, didDocumentMetadata); the
// method-specific data/registration objects are dereferenced separately.
pub(crate) async fn conformant_resolve_did(
    State(state): State<AppState>,
    Path(did): Path<String>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let start = Instant::now();
    match resolve_conformant(&state, &did, &query).await {
        Ok(doc) => {
            let Some(negotiated) = negotiate_did_content_type(&headers) else {
                // The client named representations, none of which this endpoint
                // produces. Previously any Accept was satisfied with JSON-LD and a
                // 200, which contradicted the supportedContentTypes we publish (#770).
                record_metrics(
                    &state,
                    "GET",
                    "/1.0/identifiers/:did",
                    406,
                    start.elapsed().as_secs_f64(),
                );
                // Vary, because this response was selected by Accept: without it
                // a cache can serve the 406 to a client that would have been
                // satisfied, or vice versa. json_response_with_content_type sets
                // it on every negotiated success, so the error must match.
                return json_response_with_content_type(
                    StatusCode::NOT_ACCEPTABLE,
                    json!({
                        "didDocument": Value::Null,
                        "didResolutionMetadata": { "error": "representationNotSupported" },
                        "didDocumentMetadata": {}
                    }),
                    "application/json",
                );
            };
            let content_type = negotiated.content_type;
            let mut did_resolution_metadata = doc
                .get("didResolutionMetadata")
                .cloned()
                .unwrap_or_else(|| json!({}));
            if let Some(metadata) = did_resolution_metadata.as_object_mut() {
                metadata.remove("retrieved");
                metadata.insert(
                    "contentType".to_string(),
                    Value::String(negotiated.representation.to_string()),
                );
            } else {
                did_resolution_metadata = json!({ "contentType": negotiated.representation });
            }
            let triple = json!({
                "didDocument": doc.get("didDocument").cloned().unwrap_or(Value::Null),
                "didResolutionMetadata": did_resolution_metadata,
                "didDocumentMetadata": normalize_did_document_metadata(
                    doc.get("didDocumentMetadata")
                        .cloned()
                        .unwrap_or_else(|| json!({}))
                )
            });
            record_metrics(
                &state,
                "GET",
                "/1.0/identifiers/:did",
                200,
                start.elapsed().as_secs_f64(),
            );
            json_response_with_content_type(StatusCode::OK, triple, content_type)
        }
        Err((status, error_kind)) => {
            record_metrics(
                &state,
                "GET",
                "/1.0/identifiers/:did",
                status.as_u16(),
                start.elapsed().as_secs_f64(),
            );
            // Errors are reported in didResolutionMetadata, keeping the result triple-shaped.
            (
                status,
                Json(json!({
                    "didDocument": Value::Null,
                    "didResolutionMetadata": { "error": error_kind },
                    "didDocumentMetadata": {}
                })),
            )
                .into_response()
        }
    }
}

fn normalize_did_core_datetime(value: &str) -> Option<String> {
    chrono::DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|datetime| {
            datetime
                .with_timezone(&chrono::Utc)
                .to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
        })
}

fn normalize_did_document_metadata(mut metadata: Value) -> Value {
    for field in ["created", "updated", "deleted"] {
        if let Some(normalized) = metadata
            .get(field)
            .and_then(Value::as_str)
            .and_then(normalize_did_core_datetime)
        {
            metadata[field] = Value::String(normalized);
        }
    }

    if let Some(object) = metadata.as_object_mut() {
        object.remove("confirmed");
        object.remove("timestamp");
    }

    metadata
}

fn build_registration_resource(doc: &Value) -> Value {
    let mut registration = doc
        .get("didDocumentRegistration")
        .cloned()
        .unwrap_or_else(|| json!({}));

    if let Some(object) = registration.as_object_mut() {
        if let Some(confirmed) = doc
            .get("didDocumentMetadata")
            .and_then(|metadata| metadata.get("confirmed"))
            .cloned()
        {
            object.insert("confirmed".to_string(), confirmed);
        }
        if let Some(timestamp) = doc
            .get("didDocumentMetadata")
            .and_then(|metadata| metadata.get("timestamp"))
            .cloned()
        {
            object.insert("timestamp".to_string(), timestamp);
        }
    }

    registration
}

const DID_LD_JSON: &str = "application/did+ld+json";
const DID_JSON: &str = "application/did+json";
// The media type for a resolution result. did+ld+json and did+json describe a DID
// *document*; this endpoint answers with the {didDocument, didResolutionMetadata,
// didDocumentMetadata} triple, which is a different thing (#770).
const DID_RESOLUTION: &str = "application/did-resolution";

/// What goes on the wire, and what didResolutionMetadata.contentType reports.
/// The latter is always a document representation: that field describes the
/// representation of the returned document, not the shape of the envelope.
struct Negotiated {
    content_type: &'static str,
    representation: &'static str,
}

/// Returns None when the client asked for something this endpoint cannot
/// produce, which the caller reports as representationNotSupported.
///
/// A client gets application/did-resolution only by naming it. The default stays
/// the document media types, because that is what Universal Resolver drivers in
/// the wild expect and changing it silently would break them.
fn negotiate_did_content_type(headers: &HeaderMap) -> Option<Negotiated> {
    let Some(accept) = headers
        .get(header::ACCEPT)
        .and_then(|value| value.to_str().ok())
    else {
        return Some(Negotiated {
            content_type: DID_LD_JSON,
            representation: DID_LD_JSON,
        });
    };

    // Wildcards satisfy the document types but never select the resolution
    // envelope, so `Accept: */*` keeps behaving exactly as before. Belt and
    // braces rather than load-bearing: accept_quality takes the best match across
    // entries, so a wildcard gives the document types whatever quality it gives
    // the envelope, and the tie below favours the document. Stated explicitly so
    // a future change to that scoring cannot quietly hand `*/*` the envelope.
    let resolution = accept_quality_inner(accept, DID_RESOLUTION, false);
    let ld = accept_quality(accept, DID_LD_JSON);
    let json = accept_quality(accept, DID_JSON);

    let document = match (ld, json) {
        (Some((ld_q, ld_order)), Some((json_q, json_order))) => {
            if json_q > ld_q || (json_q == ld_q && json_order < ld_order) {
                Some((DID_JSON, (json_q, json_order)))
            } else {
                Some((DID_LD_JSON, (ld_q, ld_order)))
            }
        }
        (Some(ld_hit), None) => Some((DID_LD_JSON, ld_hit)),
        (None, Some(json_hit)) => Some((DID_JSON, json_hit)),
        (None, None) => None,
    };

    match (resolution, document) {
        (Some((res_q, res_order)), Some((doc_type, (doc_q, doc_order)))) => {
            if res_q > doc_q || (res_q == doc_q && res_order < doc_order) {
                Some(Negotiated {
                    content_type: DID_RESOLUTION,
                    representation: DID_LD_JSON,
                })
            } else {
                Some(Negotiated {
                    content_type: doc_type,
                    representation: doc_type,
                })
            }
        }
        (Some(_), None) => Some(Negotiated {
            content_type: DID_RESOLUTION,
            representation: DID_LD_JSON,
        }),
        (None, Some((doc_type, _))) => Some(Negotiated {
            content_type: doc_type,
            representation: doc_type,
        }),
        (None, None) => None,
    }
}

// RFC 7231 5.3.2: "If more than one media range applies to a given type, the
// most specific reference has precedence." So the quality for a candidate comes
// from the most specific entry that matches it -- NOT the highest q across all
// matching entries. The difference decides `application/did+ld+json;q=0,
// application/did+json;q=0.5, */*;q=1`: taking the maximum gives the excluded
// type q=1 from the wildcard and serves exactly what the client refused.
const EXACT: u8 = 3;
const TYPE_WILDCARD: u8 = 2;
const GLOBAL_WILDCARD: u8 = 1;

fn accept_quality(accept: &str, candidate: &str) -> Option<(f32, usize)> {
    accept_quality_inner(accept, candidate, true)
}

fn accept_quality_inner(accept: &str, candidate: &str, allow_wildcard: bool) -> Option<(f32, usize)> {
    let mut best: Option<(u8, f32, usize)> = None;
    let normalized_candidate = candidate.to_ascii_lowercase();

    for (order, part) in accept.split(',').enumerate() {
        let mut media = String::new();
        let mut q = 1.0_f32;

        for (index, segment) in part.split(';').enumerate() {
            let segment = segment.trim();
            if index == 0 {
                media = segment.to_ascii_lowercase();
                continue;
            }
            if let Some(raw_q) = segment
                .strip_prefix("q=")
                .or_else(|| segment.strip_prefix("Q="))
            {
                q = raw_q.parse::<f32>().unwrap_or(0.0);
            }
        }

        let specificity = if media == normalized_candidate {
            EXACT
        } else if media == "application/*" {
            TYPE_WILDCARD
        } else if media == "*/*" {
            GLOBAL_WILDCARD
        } else {
            0
        };

        if specificity == 0 || (!allow_wildcard && specificity != EXACT) {
            continue;
        }

        // Deliberately no `q <= 0.0` filter here: a q=0 on the most specific
        // entry is the client excluding this type, and must beat a permissive
        // wildcard rather than be skipped over in favour of one.
        if best
            .map(|(best_spec, best_q, best_order)| {
                specificity > best_spec
                    || (specificity == best_spec
                        && (q > best_q || (q == best_q && order < best_order)))
            })
            .unwrap_or(true)
        {
            best = Some((specificity, q, order));
        }
    }

    match best {
        Some((_, q, order)) if q > 0.0 => Some((q, order)),
        _ => None,
    }
}

fn json_response_with_content_type(
    status: StatusCode,
    value: Value,
    content_type: &'static str,
) -> Response {
    match serde_json::to_vec(&value) {
        Ok(body) => Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, content_type)
            .header(header::VARY, "Accept")
            .body(Body::from(body))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
        Err(error) => {
            error!("failed to serialize JSON response: {error}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

// GET /1.0/identifiers/:did/data — dereferences the method-specific data resource
// (did:cid:<cid>/data), returned as the raw resource (empty object for agent DIDs).
pub(crate) async fn conformant_dereference_data(
    State(state): State<AppState>,
    Path(did): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let start = Instant::now();
    match resolve_conformant(&state, &did, &query).await {
        Ok(doc) => {
            let data = doc
                .get("didDocumentData")
                .cloned()
                .unwrap_or_else(|| json!({}));
            record_metrics(
                &state,
                "GET",
                "/1.0/identifiers/:did/data",
                200,
                start.elapsed().as_secs_f64(),
            );
            Json(data).into_response()
        }
        Err((status, error_kind)) => {
            record_metrics(
                &state,
                "GET",
                "/1.0/identifiers/:did/data",
                status.as_u16(),
                start.elapsed().as_secs_f64(),
            );
            (status, error_json(&error_kind)).into_response()
        }
    }
}

// GET /1.0/identifiers/:did/registration — dereferences the method-specific
// registration/anchoring provenance resource (did:cid:<cid>/registration).
pub(crate) async fn conformant_dereference_registration(
    State(state): State<AppState>,
    Path(did): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let start = Instant::now();
    match resolve_conformant(&state, &did, &query).await {
        Ok(doc) => {
            let registration = build_registration_resource(&doc);
            record_metrics(
                &state,
                "GET",
                "/1.0/identifiers/:did/registration",
                200,
                start.elapsed().as_secs_f64(),
            );
            Json(registration).into_response()
        }
        Err((status, error_kind)) => {
            record_metrics(
                &state,
                "GET",
                "/1.0/identifiers/:did/registration",
                status.as_u16(),
                start.elapsed().as_secs_f64(),
            );
            (status, error_json(&error_kind)).into_response()
        }
    }
}

// Any other path under /1.0/identifiers is not a supported DID URL resource for this method.
// Return a structured JSON 404 so the conformant surface stays consistent (matches the TS
// implementation) instead of the generic top-level "Endpoint not found" fallback.
pub(crate) async fn conformant_not_found(
    State(state): State<AppState>,
    request: Request,
) -> Response {
    let method = request.method().clone();
    record_metrics(&state, method.as_str(), crate::metrics::UNROUTED, 404, 0.0);
    (StatusCode::NOT_FOUND, error_json("notFound")).into_response()
}

// Puts JSON bytes as a block with the json codec and SHA-256, so the block's
// CID is the CID of exactly these bytes.
async fn put_json_block(state: &AppState, bytes: Vec<u8>) -> reqwest::Result<reqwest::Response> {
    let url = format!("{}/block/put", state.config.ipfs_url.trim_end_matches('/'));
    state
        .client
        .post(url)
        .query(&[
            ("pin", "true"),
            ("cid-codec", "json"),
            ("mhtype", "sha2-256"),
        ])
        .multipart(
            reqwest::multipart::Form::new().part(
                "file",
                reqwest::multipart::Part::bytes(bytes)
                    .mime_str("application/json")
                    .unwrap(),
            ),
        )
        .send()
        .await
}

// Stores an accepted operation in IPFS as its canonical JSON, whose CID is the
// operation's ID. An IPFS error fails the submission, as `addJSON` does in the
// TypeScript port.
pub(crate) async fn store_operation(state: &AppState, operation: &Value) -> Result<(), String> {
    // Unit tests build their state with no IPFS URL; the service's
    // configuration always has one.
    if cfg!(test) && state.config.ipfs_url.is_empty() {
        return Ok(());
    }
    let bytes = crate::proofs::canonical_json(operation).into_bytes();
    let response = put_json_block(state, bytes)
        .await
        .map_err(|error| format!("IPFS add failed: {error}"))?;
    if !response.status().is_success() {
        return Err(format!("IPFS add failed: {}", response.status()));
    }
    Ok(())
}

pub(crate) async fn ipfs_add_json(
    State(state): State<AppState>,
    Json(payload): Json<Value>,
) -> Response {
    let start = Instant::now();
    let response = put_json_block(&state, payload.to_string().into_bytes()).await;

    let response = match response {
        Ok(response) => response,
        Err(error) => {
            error!("ipfs json block put failed: {error}");
            record_metrics(
                &state,
                "POST",
                "/ipfs/json",
                502,
                start.elapsed().as_secs_f64(),
            );
            return (StatusCode::BAD_GATEWAY, error_json("IPFS add failed")).into_response();
        }
    };

    let status = response.status();
    let body = match response.text().await {
        Ok(body) => body,
        Err(error) => {
            error!("ipfs json block put body read failed: {error}");
            record_metrics(
                &state,
                "POST",
                "/ipfs/json",
                502,
                start.elapsed().as_secs_f64(),
            );
            return (
                StatusCode::BAD_GATEWAY,
                error_json("IPFS add response failed"),
            )
                .into_response();
        }
    };

    let cid = extract_ipfs_hash(&body).unwrap_or(body.trim().to_string());
    record_metrics(
        &state,
        "POST",
        "/ipfs/json",
        status.as_u16(),
        start.elapsed().as_secs_f64(),
    );
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(Body::from(cid))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

// Immutable content retrieval, independent of accepted histories and controller authority.
pub(crate) async fn get_genesis(
    State(state): State<AppState>,
    Path(did): Path<String>,
) -> Response {
    if !crate::proofs::is_valid_did(&did) {
        return text_error_response(StatusCode::INTERNAL_SERVER_ERROR, "Invalid DID");
    }
    let cid = did.rsplit(':').next().unwrap();
    let valid_genesis = |operation: &Value| {
        let event = json!({ "registry": "local", "ordinal": [0],
            "time": operation["created"], "operation": operation });
        operation["type"] == "create"
            && crate::authorization::valid_registration(&operation["registration"], None, None)
            && (operation["registration"]["type"] != "agent"
                || (crate::proofs::public_jwk_to_sec1_bytes(&operation["publicJwk"]).is_ok()
                    && operation["proof"]["verificationMethod"] == "#key-1"))
            && crate::proofs::verify_event_shape(&event)
            && generate_did_from_operation(&state.config, operation)
                .ok()
                .as_deref() == Some(did.as_str())
    };
    let cached = state.store.lock().await.get_operation(cid);
    let operation = match cached.filter(&valid_genesis) {
        Some(operation) => operation,
        None => {
            let Some(operation) = fetch_ipfs_json(&state, cid).await else {
                return text_error_response(StatusCode::INTERNAL_SERVER_ERROR, "Genesis unavailable");
            };
            if !valid_genesis(&operation) {
                return text_error_response(StatusCode::INTERNAL_SERVER_ERROR, "Invalid genesis");
            }
            operation
        }
    };
    match crate::resolver::genesis_document(&did, &operation) {
        Ok(document) => Json(document).into_response(),
        Err(_) => text_error_response(StatusCode::INTERNAL_SERVER_ERROR, "Invalid genesis"),
    }
}

// The types that a route serving stored bytes sends as asked. Anyone can store
// bytes on a node, so a type a browser renders as a page, or runs script in
// (HTML, SVG, XML, JavaScript), would let stored bytes act as a page on the
// node's origin. These are types a browser shows, plays or reads as data. The
// TypeScript port and Drawbridge have the same list (`SERVED_TYPES` in
// `@didcid/common/utils`), and both ports run
// `tests/gatekeeper/stream-type-vectors.json`.
pub(crate) const SERVED_TYPES: [&str; 18] = [
    "application/octet-stream",
    "application/pdf",
    "application/json",
    "text/plain",
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/avif",
    "audio/mpeg",
    "audio/mp4",
    "audio/aac",
    "audio/ogg",
    "audio/opus",
    "audio/webm",
    "audio/wav",
    "video/mp4",
    "video/webm",
];

// The `Content-Type` to send for a requested type: the type in lower case
// where it is on the list exactly, with no parameters or spaces, and
// `application/octet-stream` for anything else, including no type.
pub(crate) fn served_type(requested: Option<&str>) -> &'static str {
    requested
        .map(str::to_ascii_lowercase)
        .and_then(|asked| SERVED_TYPES.iter().find(|served| **served == asked))
        .copied()
        .unwrap_or("application/octet-stream")
}

// Adds to an answer that carries stored bytes, errors included, the headers
// that keep a browser from treating it as a page of this origin. `nosniff`
// keeps a browser from reading the bytes as a type other than the one sent,
// and the sandbox policy makes a document opened from them run no script, load
// nothing and have an origin of its own. A policy sent with a response applies
// only where the response is a document, so an image, audio or video element
// on another page still shows or plays the bytes.
pub(crate) fn stored_bytes(mut response: Response) -> Response {
    let headers = response.headers_mut();
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("sandbox; default-src 'none'"),
    );
    response
}

pub(crate) async fn ipfs_get_json(
    State(state): State<AppState>,
    Path(cid): Path<String>,
) -> Response {
    stored_bytes(read_json(state, cid).await)
}

async fn read_json(state: AppState, cid: String) -> Response {
    let start = Instant::now();
    let url = format!("{}/block/get", state.config.ipfs_url.trim_end_matches('/'));
    let response = state
        .client
        .post(url)
        .query(&[("arg", cid.as_str())])
        .send()
        .await;

    let response = match response {
        Ok(response) => response,
        Err(error) => {
            error!("ipfs json block get failed: {error}");
            record_metrics(
                &state,
                "GET",
                "/ipfs/json/:cid",
                502,
                start.elapsed().as_secs_f64(),
            );
            return (StatusCode::BAD_GATEWAY, error_json("IPFS cat failed")).into_response();
        }
    };

    let status = response.status();
    let body = match response.bytes().await {
        Ok(body) => body,
        Err(error) => {
            error!("ipfs json block get body read failed: {error}");
            record_metrics(
                &state,
                "GET",
                "/ipfs/json/:cid",
                502,
                start.elapsed().as_secs_f64(),
            );
            return (
                StatusCode::BAD_GATEWAY,
                error_json("IPFS cat response failed"),
            )
                .into_response();
        }
    };

    record_metrics(
        &state,
        "GET",
        "/ipfs/json/:cid",
        status.as_u16(),
        start.elapsed().as_secs_f64(),
    );
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

pub(crate) async fn ipfs_add_text(State(state): State<AppState>, request: Request) -> Response {
    let start = Instant::now();
    let body = match request_body_bytes(request, state.config.upload_limit).await {
        Ok(bytes) => bytes,
        Err(response) => return response,
    };

    proxy_ipfs_add(
        &state,
        vec![
            ("pin".to_string(), "true".to_string()),
            ("cid-version".to_string(), "1".to_string()),
        ],
        reqwest::multipart::Form::new().part(
            "file",
            reqwest::multipart::Part::bytes(body.to_vec())
                .mime_str("text/plain")
                .unwrap(),
        ),
        "/ipfs/text",
        start,
    )
    .await
}

pub(crate) async fn ipfs_get_text(
    State(state): State<AppState>,
    Path(cid): Path<String>,
    Query(pairs): Query<Vec<(String, String)>>,
) -> Response {
    let start = Instant::now();
    stored_bytes(
        proxy_ipfs_cat(
            &state,
            &cid,
            "text/plain; charset=utf-8",
            "/ipfs/text/:cid",
            start,
            read_limit(&pairs, state.config.download_limit),
        )
        .await,
    )
}

pub(crate) async fn ipfs_add_data(State(state): State<AppState>, request: Request) -> Response {
    let start = Instant::now();
    let body = match request_body_bytes(request, state.config.upload_limit).await {
        Ok(bytes) => bytes,
        Err(response) => return response,
    };

    proxy_ipfs_add(
        &state,
        vec![
            ("pin".to_string(), "true".to_string()),
            ("cid-version".to_string(), "1".to_string()),
        ],
        reqwest::multipart::Form::new().part(
            "file",
            reqwest::multipart::Part::bytes(body.to_vec())
                .mime_str("application/octet-stream")
                .unwrap(),
        ),
        "/ipfs/data",
        start,
    )
    .await
}

pub(crate) async fn ipfs_get_data(
    State(state): State<AppState>,
    Path(cid): Path<String>,
    Query(pairs): Query<Vec<(String, String)>>,
) -> Response {
    let start = Instant::now();
    stored_bytes(
        proxy_ipfs_cat(
            &state,
            &cid,
            "application/octet-stream",
            "/ipfs/data/:cid",
            start,
            read_limit(&pairs, state.config.download_limit),
        )
        .await,
    )
}

pub(crate) async fn ipfs_add_stream(State(state): State<AppState>, request: Request) -> Response {
    let start = Instant::now();
    let (_parts, body) = request.into_parts();
    let body_stream = body.into_data_stream();
    let reqwest_body = reqwest::Body::wrap_stream(body_stream);
    let form = reqwest::multipart::Form::new()
        .part("file", reqwest::multipart::Part::stream(reqwest_body));

    let url = format!("{}/add", state.config.ipfs_url.trim_end_matches('/'));
    let response = state
        .client
        .post(url)
        .query(&[("pin", "true"), ("cid-version", "1")])
        .multipart(form)
        .send()
        .await;

    let response = match response {
        Ok(response) => response,
        Err(error) => {
            error!("ipfs stream upload failed: {error}");
            record_metrics(
                &state,
                "POST",
                "/ipfs/stream",
                502,
                start.elapsed().as_secs_f64(),
            );
            return (StatusCode::BAD_GATEWAY, error_json("IPFS add failed")).into_response();
        }
    };

    let status = response.status();
    let body = match response.text().await {
        Ok(body) => body,
        Err(error) => {
            error!("ipfs stream upload body read failed: {error}");
            record_metrics(
                &state,
                "POST",
                "/ipfs/stream",
                502,
                start.elapsed().as_secs_f64(),
            );
            return (
                StatusCode::BAD_GATEWAY,
                error_json("IPFS add response failed"),
            )
                .into_response();
        }
    };

    let cid = extract_ipfs_hash(&body).unwrap_or(body.trim().to_string());
    record_metrics(
        &state,
        "POST",
        "/ipfs/stream",
        status.as_u16(),
        start.elapsed().as_secs_f64(),
    );
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(Body::from(cid))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

// The bytes a `Range` header asks for: from the first position to the last,
// inclusive, or none that the file has.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum ByteRange {
    Part(u64, u64),
    Unsatisfiable,
}

// Reads a `Range` header against a file of `size` bytes (RFC 9110, section
// 14). Only a single range of bytes is served: a header that is malformed,
// names another unit or asks for several ranges is ignored, which RFC 9110
// allows, and the whole file is sent. A position of more than 15 digits is
// taken as malformed, as the read limit is. The TypeScript port reads the
// header by the same rules (`byteRange` in `v1-ipfs-router.ts`).
pub(crate) fn byte_range(header: Option<&str>, size: u64) -> Option<ByteRange> {
    let (unit, spec) = header?.trim_matches([' ', '\t']).split_once('=')?;
    if !unit.eq_ignore_ascii_case("bytes") {
        return None;
    }
    let (first, last) = spec.split_once('-')?;
    let digits = |part: &str| part.len() <= 15 && part.bytes().all(|byte| byte.is_ascii_digit());
    if !digits(first) || !digits(last) || (first.is_empty() && last.is_empty()) {
        return None;
    }
    let last = if last.is_empty() {
        None
    } else {
        Some(last.parse::<u64>().ok()?)
    };

    if first.is_empty() {
        // A suffix: the last bytes of the file, or all of it if it is shorter.
        let suffix = last?;
        if suffix == 0 || size == 0 {
            return Some(ByteRange::Unsatisfiable);
        }
        return Some(ByteRange::Part(size.saturating_sub(suffix), size - 1));
    }

    let first = first.parse::<u64>().ok()?;
    if matches!(last, Some(last) if last < first) {
        return None;
    }
    if first >= size {
        return Some(ByteRange::Unsatisfiable);
    }
    Some(ByteRange::Part(
        first,
        last.unwrap_or(size - 1).min(size - 1),
    ))
}

// The size in bytes of the file a CID names. `files/stat` reads only the root
// block of a UnixFS file, which records its size. Anything that is not a file,
// and a CID the node cannot find in time, has no size here.
async fn ipfs_file_size(state: &AppState, cid: &str) -> Option<u64> {
    let url = format!("{}/files/stat", state.config.ipfs_url.trim_end_matches('/'));
    let response = state
        .client
        .post(url)
        .query(&[("arg", format!("/ipfs/{cid}"))])
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let stat: Value = response.json().await.ok()?;
    if stat.get("Type").and_then(Value::as_str) != Some("file") {
        return None;
    }
    stat.get("Size").and_then(Value::as_u64)
}

pub(crate) async fn ipfs_get_stream(
    State(state): State<AppState>,
    method: Method,
    headers: HeaderMap,
    Path(cid): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    stored_bytes(read_stream(state, method, headers, cid, query).await)
}

async fn read_stream(
    state: AppState,
    method: Method,
    headers: HeaderMap,
    cid: String,
    query: HashMap<String, String>,
) -> Response {
    let start = Instant::now();
    let label = method.as_str();

    // The size is known only for a file the node can find. Without it, a
    // range cannot be served, and the file is read as a whole, so that a CID
    // the node cannot read is answered alike with or without `Range`. A CID's
    // bytes never change, so `If-Range` is ignored and the range is served.
    let size = ipfs_file_size(&state, &cid).await;
    // RFC 9110 (section 14.2) applies `Range` to GET alone, so a HEAD request
    // is answered with the headers of the whole file.
    let range = size.filter(|_| method == Method::GET).and_then(|size| {
        let mut values = headers.get_all(header::RANGE).iter();
        let value = match (values.next(), values.next()) {
            (Some(value), None) => value.to_str().ok(),
            _ => None,
        };
        byte_range(value, size)
    });

    if let (Some(ByteRange::Unsatisfiable), Some(size)) = (&range, size) {
        record_metrics(
            &state,
            label,
            "/ipfs/stream/:cid",
            416,
            start.elapsed().as_secs_f64(),
        );
        return Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_RANGE, format!("bytes */{size}"))
            .header(header::CONTENT_LENGTH, "0")
            .body(Body::empty())
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }
    let part = match range {
        Some(ByteRange::Part(first, last)) => Some((first, last)),
        _ => None,
    };

    let mut builder = Response::builder()
        .header(header::ACCEPT_RANGES, "bytes")
        .header(
            header::CONTENT_TYPE,
            served_type(query.get("type").map(String::as_str)),
        );

    if let Some(filename) = query.get("filename") {
        builder = builder.header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{}\"", filename.replace('"', "")),
        );
    }

    // A HEAD request is answered with the headers alone, without reading
    // what can be measured.
    if method == Method::HEAD {
        if let Some(size) = size {
            let (status, builder) = sized(builder, part, size);
            record_metrics(
                &state,
                label,
                "/ipfs/stream/:cid",
                status.as_u16(),
                start.elapsed().as_secs_f64(),
            );
            return builder
                .status(status)
                .body(Body::empty())
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
        }
    }

    let mut ask = vec![("arg", cid.clone())];
    if let Some((first, last)) = part {
        ask.push(("offset", first.to_string()));
        ask.push(("length", (last - first + 1).to_string()));
    }
    let url = format!("{}/cat", state.config.ipfs_url.trim_end_matches('/'));
    // The stream client has no total deadline, so that a read the caller
    // receives slowly is not cut off. Each wait for IPFS has one instead: for
    // the response headers here, and for each part of the body below.
    let wait = Duration::from_millis(state.config.ipfs_timeout_ms);
    let sent = tokio::time::timeout(wait, state.stream_client.post(url).query(&ask).send()).await;
    let response = match sent.map(|sent| sent.map_err(Some)).unwrap_or(Err(None)) {
        Ok(response) => response,
        Err(error) => {
            match error {
                Some(error) => error!("ipfs stream cat request failed: {error}"),
                None => error!("ipfs stream cat request timed out"),
            }
            record_metrics(
                &state,
                label,
                "/ipfs/stream/:cid",
                502,
                start.elapsed().as_secs_f64(),
            );
            return (StatusCode::BAD_GATEWAY, error_json("IPFS cat failed")).into_response();
        }
    };

    // What IPFS says of a read that failed is passed on as it was, without
    // the size or range of content it did not send.
    let (status, builder) = match size {
        Some(size) if response.status().is_success() => sized(builder, part, size),
        _ => (response.status(), builder),
    };

    record_metrics(
        &state,
        label,
        "/ipfs/stream/:cid",
        status.as_u16(),
        start.elapsed().as_secs_f64(),
    );

    // Without a size, the CID may be one the node cannot find, which IPFS
    // keeps searching for while the request is open, so its first bytes must
    // arrive within STREAM_START.
    let first = if size.is_none() {
        wait.min(STREAM_START)
    } else {
        wait
    };
    builder
        .status(status)
        .body(Body::from_stream(paced(response, first, wait, cid)))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

// How long a stream read of a CID whose size could not be found waits for its
// first bytes, as in the TypeScript port.
const STREAM_START: Duration = Duration::from_secs(10);

// The body of a `cat` response, ended with an error when IPFS sends nothing
// for `first` before the first part or for `wait` before any later one. The
// wait starts only when the next part is asked for, so a caller that receives
// slowly is not counted against IPFS. The error closes the connection, and
// the caller sees a short body.
fn paced(
    response: reqwest::Response,
    first: Duration,
    wait: Duration,
    cid: String,
) -> impl futures_util::Stream<Item = std::io::Result<Bytes>> {
    use futures_util::StreamExt;

    let body = response.bytes_stream().boxed();
    futures_util::stream::unfold(Some((body, first)), move |reading| {
        let cid = cid.clone();
        async move {
            let (mut body, limit) = reading?;
            match tokio::time::timeout(limit, body.next()).await {
                Ok(Some(Ok(chunk))) => Some((Ok(chunk), Some((body, wait)))),
                Ok(Some(Err(error))) => {
                    error!("ipfs stream body read failed: {error}");
                    Some((Err(std::io::Error::other(error)), None))
                }
                Ok(None) => None,
                Err(_) => {
                    error!(
                        "ipfs stream of {cid} sent nothing for {} ms",
                        limit.as_millis()
                    );
                    Some((
                        Err(std::io::Error::new(
                            std::io::ErrorKind::TimedOut,
                            "IPFS sent nothing in time",
                        )),
                        None,
                    ))
                }
            }
        }
    })
}

// The status and length headers of an answer from a file of `size` bytes:
// the part a range names, or the whole file.
fn sized(
    builder: axum::http::response::Builder,
    part: Option<(u64, u64)>,
    size: u64,
) -> (StatusCode, axum::http::response::Builder) {
    match part {
        Some((first, last)) => (
            StatusCode::PARTIAL_CONTENT,
            builder
                .header(
                    header::CONTENT_RANGE,
                    format!("bytes {first}-{last}/{size}"),
                )
                .header(header::CONTENT_LENGTH, last - first + 1),
        ),
        None => (StatusCode::OK, builder.header(header::CONTENT_LENGTH, size)),
    }
}

// The metrics describe how the node is used and operated, so they require the
// admin key like the other admin routes.
pub(crate) async fn get_metrics(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if let Some(response) = require_admin_key(&state, &headers) {
        return response;
    }
    let encoder = TextEncoder::new();
    let metric_families = state.metrics.registry.gather();
    let mut buffer = Vec::new();

    if encoder.encode(&metric_families, &mut buffer).is_err() {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, encoder.format_type())
        .body(Body::from(buffer))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

pub(crate) async fn not_found(State(state): State<AppState>, request: Request) -> Response {
    let method = request.method().clone();
    let path = request.uri().path().to_string();
    tracing::warn!("Warning: Unhandled endpoint - {} {}", method, path);
    record_metrics(&state, method.as_str(), crate::metrics::UNROUTED, 404, 0.0);
    (
        StatusCode::NOT_FOUND,
        Json(json!({ "message": "Endpoint not found" })),
    )
        .into_response()
}

pub(crate) async fn api_not_found(State(state): State<AppState>, request: Request) -> Response {
    let method = request.method().clone();
    let path = request.uri().path().to_string();
    tracing::warn!("Warning: Unhandled API endpoint - {} {}", method, path);
    record_metrics(&state, method.as_str(), crate::metrics::UNROUTED, 404, 0.0);
    (
        StatusCode::NOT_FOUND,
        Json(json!({ "message": "Endpoint not found" })),
    )
        .into_response()
}

fn text_error_response(status: StatusCode, message: &str) -> Response {
    // Mirror TS's `console.error(error)` on 5xx and `console.warn` on 4xx so
    // the container log always shows what a caller saw as an error response.
    if status.is_server_error() {
        error!("{} {}", status.as_u16(), message);
    } else if status.is_client_error() {
        tracing::warn!("{} {}", status.as_u16(), message);
    }
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(Body::from(message.to_string()))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn request_body_bytes(request: Request, limit: usize) -> Result<Bytes, Response> {
    let (_parts, body) = request.into_parts();
    to_bytes(body, limit).await.map_err(|_| {
        (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({ "error": "request body too large" })),
        )
            .into_response()
    })
}

async fn proxy_ipfs_add(
    state: &AppState,
    query: Vec<(String, String)>,
    form: reqwest::multipart::Form,
    route: &str,
    start: Instant,
) -> Response {
    let url = format!("{}/add", state.config.ipfs_url.trim_end_matches('/'));
    let response = state
        .client
        .post(url)
        .query(&query)
        .multipart(form)
        .send()
        .await;

    let response = match response {
        Ok(response) => response,
        Err(error) => {
            error!("ipfs add request failed: {error}");
            record_metrics(state, "POST", route, 502, start.elapsed().as_secs_f64());
            return (StatusCode::BAD_GATEWAY, error_json("IPFS add failed")).into_response();
        }
    };

    let status = response.status();
    let body = match response.text().await {
        Ok(body) => body,
        Err(error) => {
            error!("ipfs add body read failed: {error}");
            record_metrics(state, "POST", route, 502, start.elapsed().as_secs_f64());
            return (
                StatusCode::BAD_GATEWAY,
                error_json("IPFS add response failed"),
            )
                .into_response();
        }
    };

    let cid = extract_ipfs_hash(&body).unwrap_or(body.trim().to_string());
    record_metrics(
        state,
        "POST",
        route,
        status.as_u16(),
        start.elapsed().as_secs_f64(),
    );
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(Body::from(cid))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

// The most bytes of a CID's content that are read for a request, or nothing
// where the request asks for a limit that is none. What a CID names may be any
// size and is whatever whoever made it chose, so a read is bounded as an
// upload is: by the node's limit, or by a lower one the caller asks for with
// `limit`. A caller cannot ask for more than the node reads.
fn read_limit(pairs: &[(String, String)], node: usize) -> Option<usize> {
    let mut asked = pairs
        .iter()
        .filter(|(name, _)| name == "limit")
        .map(|(_, value)| value.as_str());

    match (asked.next(), asked.next()) {
        (None, _) => Some(node),
        (Some(value), None)
            if !value.is_empty()
                && value.len() <= 15
                && value.bytes().all(|byte| byte.is_ascii_digit()) =>
        {
            value.parse::<usize>().ok().map(|limit| limit.min(node))
        }
        _ => None,
    }
}

async fn proxy_ipfs_cat(
    state: &AppState,
    cid: &str,
    content_type: &str,
    route: &str,
    start: Instant,
    limit: Option<usize>,
) -> Response {
    let Some(limit) = limit else {
        record_metrics(state, "GET", route, 400, start.elapsed().as_secs_f64());
        return (
            StatusCode::BAD_REQUEST,
            error_json("limit is a number of bytes"),
        )
            .into_response();
    };

    let response = proxy_ipfs_cat_raw(state, cid, limit).await;

    let (status, body) = match response {
        Ok(value) => value,
        Err(response) => {
            record_metrics(
                state,
                "GET",
                route,
                response.status().as_u16(),
                start.elapsed().as_secs_f64(),
            );
            return response;
        }
    };

    record_metrics(
        state,
        "GET",
        route,
        status.as_u16(),
        start.elapsed().as_secs_f64(),
    );
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, content_type)
        .body(Body::from(body))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

// The most that is passed on of what IPFS says when a read fails.
const IPFS_ERROR_LIMIT: usize = 64 * 1024;

// Reads what a CID names, and no more than `limit` bytes of it. The read is
// taken a piece at a time, so that content past the limit is refused without
// being held, and the request to IPFS is dropped, which ends it. That refusal
// is told apart from content the node does not have.
async fn proxy_ipfs_cat_raw(
    state: &AppState,
    cid: &str,
    limit: usize,
) -> Result<(StatusCode, Bytes), Response> {
    let url = format!("{}/cat", state.config.ipfs_url.trim_end_matches('/'));
    let mut response = state
        .client
        .post(url)
        .query(&[("arg", cid)])
        .send()
        .await
        .map_err(|error| {
            error!("ipfs cat request failed: {error}");
            (StatusCode::BAD_GATEWAY, error_json("IPFS cat failed")).into_response()
        })?;

    // What IPFS says of a read that failed is its own error, and is not the
    // content: it is passed on as it was, up to a size of its own, whatever
    // limit the caller asked for. Only content is refused for its size.
    let status = response.status();
    let found = status.is_success();
    let most = if found { limit } else { IPFS_ERROR_LIMIT };
    let mut body: Vec<u8> = Vec::new();

    loop {
        let chunk = response.chunk().await.map_err(|error| {
            error!("ipfs cat body read failed: {error}");
            (
                StatusCode::BAD_GATEWAY,
                error_json("IPFS cat response failed"),
            )
                .into_response()
        })?;

        let Some(chunk) = chunk else {
            break;
        };

        if body.len().saturating_add(chunk.len()) > most {
            if found {
                return Err((
                    StatusCode::PAYLOAD_TOO_LARGE,
                    Json(json!({ "error": "Content too large", "limit": limit })),
                )
                    .into_response());
            }
            break;
        }
        body.extend_from_slice(&chunk);
    }

    Ok((status, Bytes::from(body)))
}

fn error_json(message: &str) -> Json<Value> {
    Json(json!({ "error": message }))
}

// An operation by CID, as a mediator's batch names it. JSON is stored as a
// block (`addJSON` puts it with `block/put`; `GET /ipfs/json/:cid` reads it
// with `block/get`), so it is read the same way here: `cat` serves UnixFS
// files and cannot return such a block, and reading through it left a node
// unable to confirm any chain batch whose operations it did not already hold.
async fn fetch_ipfs_json(state: &AppState, cid: &str) -> Option<Value> {
    let url = format!("{}/block/get", state.config.ipfs_url.trim_end_matches('/'));
    let response = state
        .client
        .post(url)
        .query(&[("arg", cid)])
        .send()
        .await
        .map_err(|error| error!("ipfs block get failed for {cid}: {error}"))
        .ok()?;
    if !response.status().is_success() {
        error!("ipfs block get for {cid} returned {}", response.status());
        return None;
    }
    let body = response
        .bytes()
        .await
        .map_err(|error| error!("ipfs block get body read failed for {cid}: {error}"))
        .ok()?;
    serde_json::from_slice::<Value>(&body).ok()
}

// The value a CID resolves to, and whether it belongs in the operation store.
//
// A cached value is used only when it is an operation, so an entry that is not
// one is a miss and the fetched value stands in its place. A fetched value is
// returned whatever it is, so a non-operation is imported and counted as
// rejected for the caller; only an operation is written back.
pub(crate) fn resolve_cid_operation(
    cached: Option<Value>,
    fetched: Option<Value>,
) -> (Option<Value>, bool) {
    if cached_operation(&cached).is_some() {
        return (cached, false);
    }

    let persist = cached_operation(&fetched).is_some();
    (fetched, persist)
}

pub(crate) fn cached_operation(value: &Option<Value>) -> Option<&Value> {
    value.as_ref().filter(|value| is_operation(value))
}

// An IPFS read returns whatever is stored at a CID, and a gateway error document
// deserializes like any other JSON. The store answers before the network, so a
// non-operation that reaches it answers for that CID for good: values are
// checked on the way out of the store as well as into it.
pub(crate) fn is_operation(value: &Value) -> bool {
    matches!(
        value.get("type").and_then(Value::as_str),
        Some("create" | "update" | "delete")
    )
}

pub(crate) fn is_valid_registry(registry: &str) -> bool {
    let mut chars = registry.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    registry.len() <= 128
        && first.is_ascii_alphanumeric()
        && chars.all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, ':' | '_' | '-'))
}

fn require_admin_key(state: &AppState, headers: &HeaderMap) -> Option<Response> {
    check_admin_key(&state.config.admin_api_key, headers)
}

// Fails closed: with no key configured the admin routes are refused rather
// than opened. `run()` additionally refuses to start without
// ARCHON_ADMIN_API_KEY, so a 403 here means the state was built
// programmatically without one.
//
// Split out from `require_admin_key` so it can be unit-tested without
// standing up an AppState.
fn check_admin_key(configured: &str, headers: &HeaderMap) -> Option<Response> {
    if configured.is_empty() {
        return Some(
            (
                StatusCode::FORBIDDEN,
                Json(json!({ "error": "Admin API key not configured" })),
            )
                .into_response(),
        );
    }

    let provided = headers
        .get("x-archon-admin-key")
        .and_then(|value| value.to_str().ok());

    // constant_time_eq compares contents without early-exit, so a wrong key
    // cannot be recovered byte-by-byte from response timing. Length is not
    // secret and is allowed to short-circuit.
    let authorized = match provided {
        Some(value) => {
            let value = value.as_bytes();
            let expected = configured.as_bytes();
            value.len() == expected.len() && constant_time_eq::constant_time_eq(value, expected)
        }
        None => false,
    };

    if authorized {
        None
    } else {
        Some(
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({ "error": "Unauthorized — send a valid admin API key in the X-Archon-Admin-Key header" })),
            )
                .into_response(),
        )
    }
}

fn extract_ipfs_hash(body: &str) -> Option<String> {
    for line in body.lines().rev() {
        if let Ok(json) = serde_json::from_str::<Value>(line) {
            if let Some(hash) = json.get("Hash").and_then(Value::as_str) {
                return Some(hash.to_string());
            }
            if let Some(hash) = json.get("Key").and_then(Value::as_str) {
                return Some(hash.to_string());
            }
            if let Some(hash) = json
                .get("Cid")
                .and_then(|value| value.get("/"))
                .and_then(Value::as_str)
            {
                return Some(hash.to_string());
            }
        }
    }
    None
}

fn url_encode_component(value: &str) -> String {
    let mut encoded = String::new();
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                encoded.push(byte as char)
            }
            _ => encoded.push_str(&format!("%{:02X}", byte)),
        }
    }
    encoded
}

// A versionSequence names one version. When the history a resolution walks does
// not reach it -- it is past the end, past the confirmed prefix, or outside a
// versionTime given with it -- there is no such version to return, and an
// earlier one is not an answer.
fn sequence_reached(doc: Value, requested: Option<usize>) -> Value {
    match requested {
        Some(sequence)
            if doc.pointer("/didResolutionMetadata/error").is_none()
                && document_sequence(&doc) != sequence as u64 =>
        {
            did_resolution_error_doc("notFound")
        }
        _ => doc,
    }
}

fn document_sequence(doc: &Value) -> u64 {
    doc.pointer("/didDocumentMetadata/versionSequence")
        .and_then(Value::as_str).and_then(|value| value.parse().ok()).unwrap_or(0)
}

fn confirmed_fallback_improves(peer: &Value, local: &Value, did: &str, options: &ResolveOptions) -> bool {
    let sequence = document_sequence(peer);
    if peer.pointer("/didResolutionMetadata/error").is_some()
        || peer.pointer("/didDocument/id").and_then(Value::as_str) != Some(did)
        || peer.pointer("/didDocumentMetadata/confirmed").and_then(Value::as_bool) != Some(true)
        || sequence == 0 || sequence > 9_007_199_254_740_991
        || options.version_sequence.is_some_and(|requested| sequence != requested as u64)
        || (local.pointer("/didDocumentMetadata/confirmed").and_then(Value::as_bool) == Some(true)
            && sequence <= document_sequence(local))
    {
        return false;
    }
    if let Some(cutoff) = options.version_time.as_deref() {
        let metadata = &peer["didDocumentMetadata"];
        let time = metadata.get("deleted").or_else(|| metadata.get("updated"))
            .or_else(|| metadata.get("created")).and_then(Value::as_str);
        let parsed = time.and_then(|time| chrono::DateTime::parse_from_rfc3339(time).ok());
        let cutoff = chrono::DateTime::parse_from_rfc3339(cutoff).ok();
        if !matches!((parsed, cutoff), (Some(time), Some(cutoff)) if time <= cutoff) {
            return false;
        }
    }
    true
}

fn confirm_fallback_url(base_url: &str, did: &str, options: &ResolveOptions) -> String {
    let mut params = Vec::new();
    if let Some(version_time) = options.version_time.as_ref() {
        params.push(format!("versionTime={}", url_encode_component(version_time)));
    }
    if let Some(version_sequence) = options.version_sequence {
        params.push(format!("versionSequence={version_sequence}"));
    }
    params.push(format!("confirm={}", options.confirm));
    params.push(format!("verify={}", options.verify));

    format!(
        "{}/api/v1/did/{}?{}",
        base_url.trim_end_matches('/'),
        url_encode_component(did),
        params.join("&")
    )
}

#[cfg(test)]
mod read_limit_tests {
    use super::read_limit;

    fn asked(values: &[&str]) -> Vec<(String, String)> {
        values
            .iter()
            .map(|value| ("limit".to_string(), value.to_string()))
            .collect()
    }

    #[test]
    fn is_the_nodes_where_none_is_asked_for() {
        assert_eq!(read_limit(&[], 1000), Some(1000));
        assert_eq!(
            read_limit(&[("other".to_string(), "5".to_string())], 1000),
            Some(1000)
        );
    }

    #[test]
    fn is_what_is_asked_for_and_never_more_than_the_nodes() {
        assert_eq!(read_limit(&asked(&["500"]), 1000), Some(500));
        assert_eq!(read_limit(&asked(&["5000"]), 1000), Some(1000));
        assert_eq!(read_limit(&asked(&["0"]), 1000), Some(0));
    }

    #[test]
    fn is_none_for_what_is_no_number_of_bytes() {
        for value in ["-1", "1.5", "1mb", "ten", "", "1e3", "9999999999999999"] {
            assert_eq!(read_limit(&asked(&[value]), 1000), None, "{value}");
        }
        assert_eq!(read_limit(&asked(&["1", "2"]), 1000), None);
    }
}

#[cfg(test)]
mod byte_range_tests {
    use super::{byte_range, ByteRange};
    use serde_json::Value;

    #[test]
    fn reads_range_headers_as_the_shared_vectors_say() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../tests/gatekeeper/byte-range-vectors.json"
        ))
        .expect("byte range vectors should decode");

        for vector in fixture["vectors"].as_array().expect("vectors") {
            let header = vector["header"].as_str();
            let size = vector["size"].as_u64().expect("size");
            let expected = match &vector["expected"] {
                Value::Null => None,
                Value::String(word) if word == "unsatisfiable" => Some(ByteRange::Unsatisfiable),
                Value::Array(part) => Some(ByteRange::Part(
                    part[0].as_u64().expect("first"),
                    part[1].as_u64().expect("last"),
                )),
                other => panic!("unexpected vector {other}"),
            };
            assert_eq!(byte_range(header, size), expected, "{vector}");
        }
    }
}

#[cfg(test)]
mod served_type_tests {
    use super::served_type;
    use serde_json::Value;

    #[test]
    fn chooses_types_as_the_shared_vectors_say() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../tests/gatekeeper/stream-type-vectors.json"
        ))
        .expect("stream type vectors should decode");

        for vector in fixture["vectors"].as_array().expect("vectors") {
            let requested = vector["requested"].as_str();
            let served = vector["served"].as_str().expect("served");
            assert_eq!(served_type(requested), served, "{vector}");
        }
    }
}

#[cfg(test)]
mod admin_key_tests {
    use super::*;
    use axum::http::HeaderValue;

    const KEY: &str = "test-admin-key";

    fn headers_with(value: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert("x-archon-admin-key", HeaderValue::from_str(value).unwrap());
        headers
    }

    #[test]
    fn refuses_when_no_key_is_configured() {
        // Fail closed rather than open — the TS port returns the same 403.
        let response = check_admin_key("", &headers_with(KEY)).expect("should refuse");
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }

    #[test]
    fn refuses_when_no_key_is_configured_and_none_provided() {
        let response = check_admin_key("", &HeaderMap::new()).expect("should refuse");
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }

    #[test]
    fn rejects_a_missing_header() {
        let response = check_admin_key(KEY, &HeaderMap::new()).expect("should reject");
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn rejects_a_wrong_key_of_equal_length() {
        let wrong = "test-admin-kez";
        assert_eq!(wrong.len(), KEY.len());
        let response = check_admin_key(KEY, &headers_with(wrong)).expect("should reject");
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn rejects_a_key_of_the_wrong_length() {
        // The length guard must run before the constant-time compare, which
        // requires equal-length slices.
        let response =
            check_admin_key(KEY, &headers_with("test-admin-key-longer")).expect("should reject");
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);

        let response = check_admin_key(KEY, &headers_with("test")).expect("should reject");
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn accepts_the_configured_key() {
        assert!(check_admin_key(KEY, &headers_with(KEY)).is_none());
    }
}

#[cfg(test)]
mod rewind_admission_tests {
    use super::*;
    use crate::store::{DbBackend, JsonDbFile};

    #[tokio::test]
    async fn rewind_excludes_inflight_cid_fetches_and_late_imports() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../../../tests/fixtures/chain-reorg.json"))
                .unwrap();
        let (mut state, _directory) = crate::tests::make_state(crate::JsonDb {
            backend: DbBackend::Memory,
            data: JsonDbFile::default(),
            redis_connection: None,
            event_index: Default::default(),
        });
        state.config.admin_api_key = "rewind-test-key".into();
        let mut headers = HeaderMap::new();
        headers.insert("x-archon-admin-key", "rewind-test-key".parse().unwrap());
        let operations = [
            &fixture["publisher"],
            &fixture["owner"],
            &fixture["target"],
            &fixture["successors"][0]["op"],
            &fixture["successors"][1]["op"],
        ];
        let hints: Vec<_> = operations
            .iter()
            .map(|operation| {
                json!({
                    "registry": "hyperswarm", "time": operation["proof"]["created"],
                    "ordinal": [0], "operation": operation
                })
            })
            .collect();
        crate::import_batch_impl(&state, &hints).await;
        crate::process_events_impl(&state).await;
        let cid = fixture["successors"][1]["cid"].as_str().unwrap();
        state
            .store
            .lock()
            .await
            .add_operation(cid, fixture["successors"][1]["op"].clone())
            .unwrap();
        let payload = json!({ "cids": [cid], "metadata": fixture["metadata"] });
        let registry = fixture["metadata"]["registry"]
            .as_str()
            .unwrap()
            .to_string();
        let rewind = || {
            rewind_registry(
                State(state.clone()),
                headers.clone(),
                Path(registry.clone()),
                Json(json!({"fromHeight": 100})),
            )
        };
        let import =
            || import_batch_by_cids(State(state.clone()), headers.clone(), Json(payload.clone()));

        // Pause the actual CID handler at its cache read, after admission.
        let store = state.store.lock().await;
        let importing = import();
        tokio::pin!(importing);
        assert!(futures_util::poll!(importing.as_mut()).is_pending());
        assert_eq!(rewind().await.status(), StatusCode::INTERNAL_SERVER_ERROR);
        drop(store);
        assert_eq!(importing.await.status(), StatusCode::OK);
        assert_eq!(rewind().await.status(), StatusCode::OK);
        crate::process_events_impl(&state).await;
        let did = fixture["targetDid"].as_str().unwrap();
        let doc = crate::resolve_local_doc_async(&state, did, crate::ResolveOptions::default())
            .await
            .unwrap();
        assert_eq!(doc["didDocumentMetadata"]["confirmed"], false);

        // Reanchor, then pause withdrawal during journal persistence. All public
        // ingress routes must refuse arrivals until that withdrawal finishes.
        assert_eq!(import().await.status(), StatusCode::OK);
        crate::process_events_impl(&state).await;
        let store = state.store.lock().await;
        let withdrawing = rewind();
        tokio::pin!(withdrawing);
        assert!(futures_util::poll!(withdrawing.as_mut()).is_pending());
        assert_eq!(import().await.status(), StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(
            import_batch(State(state.clone()), headers.clone(), Json(json!(hints)))
                .await
                .status(),
            StatusCode::INTERNAL_SERVER_ERROR
        );
        assert_eq!(
            import_dids(State(state.clone()), headers.clone(), Json(json!([hints])))
                .await
                .status(),
            StatusCode::INTERNAL_SERVER_ERROR
        );
        drop(store);
        assert_eq!(withdrawing.await.status(), StatusCode::OK);
        crate::process_events_impl(&state).await;
        let doc = crate::resolve_local_doc_async(&state, did, crate::ResolveOptions::default())
            .await
            .unwrap();
        assert_eq!(doc["didDocumentMetadata"]["confirmed"], false);
        assert_eq!(import().await.status(), StatusCode::OK);
    }
}
