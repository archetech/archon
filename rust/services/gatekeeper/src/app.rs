use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use anyhow::{Context, Result};
use axum::{
    extract::{DefaultBodyLimit, Request},
    middleware::{self, Next},
    response::Response,
    routing::{get, post},
    Router,
};
use reqwest::Client;
use tokio::{net::TcpListener, signal, sync::Mutex};
use tower_http::cors::{Any, CorsLayer};
use tracing::{info, warn};

use crate::{
    api::{
        add_block, rewind_registry, api_not_found, clear_queue, conformant_dereference_data,
        conformant_dereference_registration, conformant_not_found, conformant_resolve_did,
        create_did, db_reset,
        db_verify, export_batch, export_dids, generate_did, get_block_by_id, get_latest_block,
        get_metrics, get_genesis, get_queue, import_batch, import_batch_by_cids, import_dids, ipfs_add_data,
        ipfs_add_json, ipfs_add_stream, ipfs_add_text, ipfs_get_data, ipfs_get_json,
        ipfs_get_stream, ipfs_get_text, list_changes, list_controlled_assets, list_dids, list_events, list_heads, lookup_heads, not_found, process_events_route, query_docs, resolve_versions,
        ready, registries, remove_dids, resolve_did, resolve_version_id, search_docs, status, version,
    },
    current_status, log_status_snapshot, start_background_tasks, CheckDidsResult, Config,
    EventRecord, JsonDb, Metrics, SearchIndex, StatusScans,
};

#[derive(Clone)]
pub(crate) struct AppState {
    pub(crate) config: Config,
    pub(crate) client: Client,
    // The client for `cat` reads streamed to a caller. It has no total
    // deadline, because such a read lasts as long as the caller takes to
    // receive it; `read_stream` bounds the wait for each part instead.
    pub(crate) stream_client: Client,
    pub(crate) metrics: Arc<Metrics>,
    pub(crate) store: Arc<Mutex<JsonDb>>,
    pub(crate) import_admission: Arc<tokio::sync::RwLock<()>>,
    pub(crate) import_queue: Arc<Mutex<Vec<EventRecord>>>,
    pub(crate) events_seen: Arc<Mutex<HashMap<String, bool>>>,
    pub(crate) verified_dids: Arc<Mutex<HashMap<String, bool>>>,
    pub(crate) supported_registries: Arc<Mutex<Vec<String>>>,
    // Registries whose outbound queue reached max_queue_size, until their
    // mediator next clears operations from it.
    pub(crate) full_queues: Arc<Mutex<Vec<String>>>,
    pub(crate) did_locks: Arc<Mutex<HashMap<String, Arc<Mutex<()>>>>>,
    pub(crate) status_snapshot: Arc<Mutex<Option<CheckDidsResult>>>,
    pub(crate) status_scans: Arc<StatusScans>,
    pub(crate) search_index: Arc<Mutex<SearchIndex>>,
    // Whether the candidate journal has been migrated and normalized. Its lock
    // also serializes journal reads and writes; the journal itself stays in the store.
    pub(crate) candidates_ready: Arc<Mutex<bool>>,
    pub(crate) dependents: Arc<Mutex<HashMap<String, std::collections::HashSet<String>>>>,
    pub(crate) history_lock: Arc<Mutex<()>>,
    pub(crate) history_ready: Arc<Mutex<bool>>,
    pub(crate) processing_events: Arc<Mutex<bool>>,
    pub(crate) ready: Arc<AtomicBool>,
    pub(crate) started_at: Instant,
    // Set on the isolated state that history replay imports through. Replay
    // reads events from the normalized candidate journal, where each opid is
    // already its operation's CID.
    pub(crate) journal_replay: bool,
}

// Minimum length we accept for ARCHON_ADMIN_API_KEY. Below this we warn but
// still start — an existing deployment with a short key should not be bricked
// by an upgrade. `openssl rand -hex 32` (the documented generator) yields 64.
const MIN_ADMIN_API_KEY_LENGTH: usize = 32;

// The value sample.env and minimal-sample.env ship for ARCHON_ADMIN_API_KEY.
// It is published, so a node that keeps it has an admin key anyone can read.
const ADMIN_API_KEY_PLACEHOLDER: &str = "CHANGE_ME";

// Validates ARCHON_ADMIN_API_KEY at startup, as the TypeScript Gatekeeper's
// checkAdminApiKey does. An error means the service must not start; `Some` is
// a warning to log.
//
// Fail closed: admin routes (db/reset, dids/remove, batch import/export,
// queue management) must never be reachable unauthenticated. Mediators read
// the same ARCHON_ADMIN_API_KEY, so an unset key would otherwise mean they
// silently 403 against the admin routes they depend on.
pub(crate) fn check_admin_api_key(admin_api_key: &str) -> Result<Option<String>> {
    if admin_api_key.is_empty() {
        anyhow::bail!(
            "ARCHON_ADMIN_API_KEY must be set — admin routes would otherwise be unauthenticated. \
             Generate one with: openssl rand -hex 32"
        );
    }

    if admin_api_key == ADMIN_API_KEY_PLACEHOLDER {
        anyhow::bail!(
            "ARCHON_ADMIN_API_KEY is still the sample placeholder {ADMIN_API_KEY_PLACEHOLDER}, \
             which anyone can read in sample.env. Generate one with: openssl rand -hex 32"
        );
    }

    if admin_api_key.len() < MIN_ADMIN_API_KEY_LENGTH {
        return Ok(Some(format!(
            "Warning: ARCHON_ADMIN_API_KEY is shorter than {MIN_ADMIN_API_KEY_LENGTH} characters - regenerate it with: openssl rand -hex 32"
        )));
    }

    Ok(None)
}

pub async fn run() -> Result<()> {
    dotenvy::dotenv().ok();
    init_tracing();

    let config = Config::from_env()?;

    if let Some(warning) = check_admin_api_key(&config.admin_api_key)? {
        warn!("{warning}");
    }

    info!(
        "Starting Archon Gatekeeper v{} ({}) with a db ({}) check...",
        config.version, config.git_commit, config.db
    );
    let state = build_state(config.clone())?;
    let app = build_router(state.clone());

    crate::history::ensure_history_ready(&state).await?;
    // Nonempty recovery already builds search and status from its snapshot.
    // An empty database has no replay snapshot and needs only empty counters.
    let status = current_status(&state).await?;
    log_status_snapshot(&state, &status);

    if config.status_interval_minutes > 0 {
        info!(
            "Starting status update every {} minutes",
            config.status_interval_minutes
        );
    } else {
        info!("Status update disabled");
    }

    if config.gc_interval_minutes > 0 {
        info!(
            "Starting DID garbage collection in {} minutes",
            config.gc_interval_minutes
        );
    } else {
        info!("DID garbage collection disabled");
    }

    let did_prefix = serde_json::to_string(&config.did_prefix).unwrap_or_else(|_| "\"\"".to_string());
    let registries = serde_json::to_string(&config.registries).unwrap_or_else(|_| "[]".to_string());
    info!("DID prefix: {did_prefix}");
    info!("Supported registries: {registries}");

    start_background_tasks(state.clone());

    let listener = TcpListener::bind(SocketAddr::new(config.bind_address, config.port))
        .await
        .with_context(|| format!("failed to bind {}:{}", config.bind_address, config.port))?;

    info!("Server is running on {}:{}", config.bind_address, config.port);
    info!("Admin API key protection is ENABLED");

    state.ready.store(true, Ordering::Relaxed);
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .context("server failed")?;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) = signal::unix::signal(signal::unix::SignalKind::terminate()) {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }

    info!("shutdown signal received, draining in-flight requests");
}

// How long a connection to IPFS or a fallback resolver may take to open.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

fn build_state(config: Config) -> Result<AppState> {
    let metrics = Arc::new(Metrics::new(&config)?);
    let client = Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(Duration::from_millis(config.ipfs_timeout_ms))
        .build()
        .context("failed to create HTTP client")?;
    let stream_client = Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .build()
        .context("failed to create HTTP client")?;
    let store = Arc::new(Mutex::new(JsonDb::load(&config)?));

    Ok(AppState {
        config: config.clone(),
        client,
        stream_client,
        metrics,
        store,
        import_queue: Arc::new(Mutex::new(Vec::new())),
        import_admission: Arc::new(tokio::sync::RwLock::new(())),
        events_seen: Arc::new(Mutex::new(HashMap::new())),
        verified_dids: Arc::new(Mutex::new(HashMap::new())),
        supported_registries: Arc::new(Mutex::new(config.registries.clone())),
        full_queues: Arc::new(Mutex::new(Vec::new())),
        did_locks: Arc::new(Mutex::new(HashMap::new())),
        status_snapshot: Arc::new(Mutex::new(None)),
        status_scans: Arc::default(),
        search_index: Arc::new(Mutex::new(SearchIndex::default())),
        candidates_ready: Arc::new(Mutex::new(false)),
        dependents: Arc::new(Mutex::new(HashMap::new())),
        history_lock: Arc::new(Mutex::new(())),
        history_ready: Arc::new(Mutex::new(false)),
        processing_events: Arc::new(Mutex::new(false)),
        ready: Arc::new(AtomicBool::new(false)),
        started_at: Instant::now(),
        journal_replay: false,
    })
}

fn build_router(state: AppState) -> Router {
    let json_limit = state.config.json_limit;
    let upload_limit = state.config.upload_limit;

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    // TS applies three different body size policies:
    //   - express.json({ limit: jsonLimit }) globally (4 MB default)
    //   - express.text/raw({ limit: uploadLimit }) scoped to /ipfs/text and
    //     /ipfs/data (10 MB default)
    //   - nothing on /ipfs/stream — the request body is piped straight into
    //     Kubo with no server-side cap
    // Mirror that by mounting three routers with their own DefaultBodyLimit.

    // /ipfs/stream POST: unbounded so large uploads don't get 413'd.
    let streaming = Router::new()
        .route("/ipfs/stream", post(ipfs_add_stream))
        .layer(DefaultBodyLimit::disable());

    // /ipfs/text and /ipfs/data POST: raw/text bodies up to uploadLimit.
    let upload = Router::new()
        .route("/ipfs/text", post(ipfs_add_text))
        .route("/ipfs/data", post(ipfs_add_data))
        .layer(DefaultBodyLimit::max(upload_limit));

    // Everything else: JSON bodies bounded by jsonLimit.
    let json = Router::new()
        .route("/ready", get(ready))
        .route("/version", get(version))
        .route("/status", get(status))
        .route("/registries", get(registries))
        .route("/did", post(create_did))
        .route("/did/generate", post(generate_did))
        .route("/did/:did", get(resolve_did))
        .route("/did/:did/genesis", get(get_genesis))
        .route("/dids", post(list_dids))
        .route("/dids/", post(list_dids))
        .route("/dids/remove", post(remove_dids))
        .route("/dids/export", post(export_dids))
        .route("/dids/versions", post(resolve_versions))
        .route("/dids/import", post(import_dids))
        .route("/versions/:versionId", get(resolve_version_id))
        .route("/batch/export", post(export_batch))
        .route("/sync/heads", get(list_heads).post(lookup_heads))
        .route("/batch/import", post(import_batch))
        .route("/batch/import/cids", post(import_batch_by_cids))
        .route("/queue/:registry", get(get_queue))
        .route("/queue/:registry/clear", post(clear_queue))
        .route("/db/reset", get(db_reset))
        .route("/db/verify", get(db_verify))
        .route("/events/process", post(process_events_route))
        .route("/ipfs/json", post(ipfs_add_json))
        .route("/ipfs/json/:cid", get(ipfs_get_json))
        .route("/ipfs/text/:cid", get(ipfs_get_text))
        .route("/ipfs/data/:cid", get(ipfs_get_data))
        .route("/ipfs/stream/:cid", get(ipfs_get_stream))
        .route("/block/:registry/latest", get(get_latest_block))
        .route("/block/:registry/:blockId", get(get_block_by_id))
        .route("/block/:registry", post(add_block))
        .route("/block/:registry/rewind", post(rewind_registry))
        .route("/events", get(list_events))
        .route("/changes", get(list_changes))
        .route("/controllers/:did/assets", get(list_controlled_assets))
            .route("/search", get(search_docs))
        .route("/query", post(query_docs))
        .layer(DefaultBodyLimit::max(json_limit));

    // Standards-conformant DID resolution / dereferencing surface, following the Universal
    // Resolver driver convention (/1.0/identifiers). Distinct from the internal /api/v1/did
    // family, which is preserved for backwards compatibility.
    let identifiers = Router::new()
        .route("/:did", get(conformant_resolve_did))
        .route("/:did/data", get(conformant_dereference_data))
        .route("/:did/registration", get(conformant_dereference_registration))
        .fallback(conformant_not_found);

    Router::new()
        .route("/metrics", get(get_metrics))
        .nest("/api/v1", streaming.merge(upload).merge(json))
        .nest("/1.0/identifiers", identifiers)
        .nest("/api", Router::new().fallback(api_not_found))
        .fallback(not_found)
        .layer(middleware::from_fn(log_http))
        .layer(cors)
        .with_state(state)
}

// Emit one info line per request with method, path, query, status, and
// latency. Mirrors morgan/pinoHttp coverage in the TypeScript gatekeeper
// so endpoints like GET /did/:did show up in the container log.
async fn log_http(request: Request, next: Next) -> Response {
    let method = request.method().clone();
    let path = request.uri().path().to_string();
    let query = request
        .uri()
        .query()
        .map(|q| format!("?{q}"))
        .unwrap_or_default();
    let started = Instant::now();
    let response = next.run(request).await;
    let status = response.status().as_u16();
    let elapsed_ms = started.elapsed().as_millis();
    info!("{} {}{} {} ({}ms)", method, path, query, status, elapsed_ms);
    response
}

fn init_tracing() {
    let filter =
        tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into());
    // Match the TypeScript gatekeeper's log shape: plain messages, no
    // timestamp/level/target preamble. `docker compose logs` already prefixes
    // each line with the container name (and can add a timestamp via `-t`).
    tracing_subscriber::fmt()
        .with_env_filter(filter)
        .without_time()
        .with_level(false)
        .with_target(false)
        .init();
}

#[cfg(test)]
mod tests {
    use super::{check_admin_api_key, MIN_ADMIN_API_KEY_LENGTH};

    #[test]
    fn unset_admin_key_is_fatal() {
        let error = check_admin_api_key("").unwrap_err().to_string();
        assert!(error.contains("ARCHON_ADMIN_API_KEY must be set"));
        assert!(error.contains("openssl rand -hex 32"));
    }

    #[test]
    fn sample_placeholder_admin_key_is_fatal() {
        let error = check_admin_api_key("CHANGE_ME").unwrap_err().to_string();
        assert!(error.contains("sample placeholder CHANGE_ME"));
        assert!(error.contains("openssl rand -hex 32"));
    }

    #[test]
    fn short_admin_key_warns_but_starts() {
        let warning = check_admin_api_key("short-key").unwrap().unwrap();
        assert!(warning.contains(&format!("shorter than {MIN_ADMIN_API_KEY_LENGTH}")));
    }

    #[test]
    fn generated_admin_key_is_accepted_silently() {
        assert!(check_admin_api_key(&"0".repeat(64)).unwrap().is_none());
    }
}
