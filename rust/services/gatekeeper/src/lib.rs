mod api;
mod app;
mod authorization;
mod config;
mod controller_index;
#[cfg(test)]
mod convergence;
mod event_policy;
mod event_index;
mod events;
mod history;
mod history_view;
mod metrics;
mod progress;
mod proofs;
mod resolver;
mod search_index;
mod store;

pub use app::run;

pub(crate) use api::is_valid_registry;
pub(crate) use history_view::expected_registry_for_index;
pub(crate) use authorization::authorize_operation;
pub(crate) use event_policy::{is_locally_stamped_registry, is_unanchored_registry, relay_hints};
pub(crate) use app::AppState;
pub(crate) use config::Config;
pub(crate) use events::{
    handle_did_operation, import_batch_impl, process_events_impl,
};
#[cfg(test)]
pub(crate) use events::queue_outbound_operation;
#[cfg(test)]
pub(crate) use metrics::normalize_path;
pub(crate) use metrics::{record_metrics, Metrics};
pub(crate) use proofs::{
    ensure_event_opid, generate_did_from_operation, generate_json_cid, infer_event_did,
    is_valid_did, verify_event_shape,
};
pub(crate) use resolver::{
    build_search_index, classify_conformant_error, clear_search_index, controlled_assets_impl,
    current_status,
    delete_search_doc, log_status_snapshot, query_docs_impl, resolve_local_doc_async,
    search_docs_impl, start_background_tasks, update_search_doc, verify_db_impl, CheckDidsResult,
    StatusScans,
};
#[cfg(test)]
pub(crate) use resolver::ResolveError;
#[cfg(test)]
pub(crate) use resolver::check_dids_impl;
#[cfg(test)]
pub(crate) use resolver::refresh_metrics_snapshot;
pub(crate) use search_index::SearchIndex;
pub(crate) use store::{
    chrono_like_now, event_record_to_value, past_cutoff,
    standard_datetime, value_to_event_record, BlockLookup, EventRecord, GatekeeperDb, JsonDb,
    ResolveOptions,
};
#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{is_operation, resolve_cid_operation};
    use crate::proofs::{canonical_json, verify_proof_format, verify_create_operation_impl};
    use crate::store::{
        compare_ordinals, hydrate_redis_event, redis_event_to_stored_value, DbBackend, JsonDbFile,
    };
    use reqwest::Client;
    use serde_json::{json, Value};
    use std::{
        collections::HashMap,
        env,
        net::IpAddr,
        path::PathBuf,
        sync::{atomic::AtomicBool, Arc},
        time::Instant,
    };
    use tempfile::TempDir;
    use tokio::sync::Mutex;

    fn test_config() -> Config {
        Config {
            port: 0,
            bind_address: IpAddr::from([127, 0, 0, 1]),
            db: "json".to_string(),
            data_dir: PathBuf::new(),
            ipfs_url: String::new(),
            did_prefix: "did:cid".to_string(),
            registries: vec!["local".to_string(), "hyperswarm".to_string()],
            pin_registries: vec![],
            json_limit: 4 * 1024 * 1024,
            upload_limit: 10 * 1024 * 1024,
            download_limit: 10 * 1024 * 1024,
            gc_interval_minutes: 60,
            status_interval_minutes: 60,
            admin_api_key: String::new(),
            fallback_url: String::new(),
            confirm_fallback_url: String::new(),
            fallback_timeout_ms: 0,
            ipfs_timeout_ms: 120_000,
            max_queue_size: 100,
            git_commit: "test".to_string(),
            version: "test".to_string(),
        }
    }

    fn temp_json_db() -> (JsonDb, TempDir) {
        let temp_dir = tempfile::tempdir().expect("temp dir should be created");
        let db = JsonDb {
            backend: DbBackend::JsonFile {
                path: temp_dir.path().join("gatekeeper-test.json"),
            },
            data: JsonDbFile::default(),
            redis_connection: None,
            event_index: Default::default(),
        };
        (db, temp_dir)
    }

    pub(crate) fn make_state(db: JsonDb) -> (AppState, TempDir) {
        make_state_with_pin_registries(db, Vec::new())
    }

    fn make_state_with_pin_registries(
        db: JsonDb,
        pin_registries: Vec<String>,
    ) -> (AppState, TempDir) {
        let temp_dir = tempfile::tempdir().expect("temp dir should be created");
        let config = Config {
            data_dir: temp_dir.path().to_path_buf(),
            pin_registries,
            ..test_config()
        };

        let state = AppState {
            config: config.clone(),
            client: Client::builder().build().expect("client should build"),
            stream_client: Client::builder().build().expect("client should build"),
            metrics: Arc::new(Metrics::new(&config).expect("metrics should build")),
            store: Arc::new(Mutex::new(db)),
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
        };

        (state, temp_dir)
    }

    fn proof_vectors() -> Value {
        serde_json::from_str(include_str!(
            "../../../../tests/gatekeeper/proof-vectors.json"
        ))
        .expect("proof vectors should decode")
    }

    #[test]
    fn value_to_event_record_preserves_large_ordinals() {
        let record = value_to_event_record(&json!({
            "registry": "hyperswarm",
            "time": "2026-03-20T11:10:06.160Z",
            "ordinal": [1774005006160u64, 6],
            "opid": "bagaaieratestopid",
            "did": "did:cid:bagaaieratestdid"
        }));

        assert_eq!(record.ordinal, Some(vec![1774005006160, 6]));
    }

    #[test]
    fn hydrate_redis_event_restores_operation_from_op_store() {
        let raw = r#"{"registry":"hyperswarm","time":"2026-03-20T11:10:06.160Z","ordinal":[1774005006160,6],"did":"did:cid:bagaaiera4yheu3faxmc7kqpwpd3w2uj62psmy3giczzyrdf2ulnckg2e3hnq","opid":"bagaaiera4yheu3faxmc7kqpwpd3w2uj62psmy3giczzyrdf2ulnckg2e3hnq"}"#;
        let operation = json!({
            "type": "create",
            "created": "2026-03-20T11:10:06.160Z",
            "registration": {
                "version": 1,
                "type": "agent",
                "registry": "hyperswarm"
            },
            "publicJwk": {
                "kty": "EC",
                "crv": "secp256k1",
                "x": "test-x",
                "y": "test-y"
            }
        });
        let mut ops = HashMap::new();
        ops.insert(
            "bagaaiera4yheu3faxmc7kqpwpd3w2uj62psmy3giczzyrdf2ulnckg2e3hnq".to_string(),
            operation.clone(),
        );

        let event = hydrate_redis_event(raw, &ops).expect("event should decode");

        assert_eq!(event.ordinal, Some(vec![1774005006160, 6]));
        assert_eq!(
            event.opid.as_deref(),
            Some("bagaaiera4yheu3faxmc7kqpwpd3w2uj62psmy3giczzyrdf2ulnckg2e3hnq")
        );
        assert_eq!(event.operation, operation);
    }

    #[test]
    fn redis_event_storage_strips_embedded_operation_when_opid_present() {
        let event = EventRecord {
            registry: "hyperswarm".to_string(),
            time: "2026-03-20T11:10:06.160Z".to_string(),
            ordinal: Some(vec![1774005006160, 6]),
            operation: json!({ "type": "create" }),
            opid: Some("bagaaieratestopid".to_string()),
            did: Some("did:cid:bagaaieratestdid".to_string()),
            registration: None,
        };

        let stored = redis_event_to_stored_value(&event);

        assert_eq!(stored.get("operation"), None);
        assert_eq!(
            stored.get("opid").and_then(Value::as_str),
            Some("bagaaieratestopid")
        );
        assert_eq!(
            stored
                .get("ordinal")
                .and_then(Value::as_array)
                .map(|a| a.len()),
            Some(2)
        );
    }

    #[test]
    fn redis_event_storage_keeps_operation_when_no_opid_exists() {
        let event = EventRecord {
            registry: "local".to_string(),
            time: "2026-04-11T12:00:00.000Z".to_string(),
            ordinal: Some(vec![0]),
            operation: json!({ "type": "create", "created": "2026-04-11T12:00:00.000Z" }),
            opid: None,
            did: Some("did:cid:bagaaieralocal".to_string()),
            registration: None,
        };

        let stored = redis_event_to_stored_value(&event);

        assert_eq!(
            stored
                .get("operation")
                .and_then(|v| v.get("type"))
                .and_then(Value::as_str),
            Some("create")
        );
        assert_eq!(stored.get("opid"), None);
    }

    #[test]
    fn compare_ordinals_handles_large_values_lexicographically() {
        assert!(
            compare_ordinals(Some(&vec![1774005006160, 5]), Some(&vec![1774005006160, 6])).is_lt()
        );
        assert!(
            compare_ordinals(Some(&vec![1774005006161]), Some(&vec![1774005006160, 999])).is_gt()
        );
        assert!(
            compare_ordinals(Some(&vec![1774005006160, 6]), Some(&vec![1774005006160, 6])).is_eq()
        );
    }

    #[test]
    fn env_parse_treats_empty_value_as_default() {
        unsafe {
            env::set_var("ARCHON_TEST_EMPTY_PARSE", "");
        }
        let parsed = crate::config::env_parse("ARCHON_TEST_EMPTY_PARSE", 42u64)
            .expect("parse should succeed");
        assert_eq!(parsed, 42);
        unsafe {
            env::remove_var("ARCHON_TEST_EMPTY_PARSE");
        }
    }

    #[test]
    fn env_var_or_default_treats_empty_value_as_default() {
        unsafe {
            env::set_var("ARCHON_TEST_EMPTY_STRING", "");
        }
        assert_eq!(
            crate::config::env_var_or_default("ARCHON_TEST_EMPTY_STRING", "fallback"),
            "fallback"
        );
        unsafe {
            env::remove_var("ARCHON_TEST_EMPTY_STRING");
        }
    }

    #[test]
    fn event_record_round_trips_through_value_conversion() {
        let original = EventRecord {
            registry: "hyperswarm".to_string(),
            time: "2026-04-11T12:34:56.000Z".to_string(),
            ordinal: Some(vec![1774005006160, 6]),
            operation: json!({ "type": "create", "registration": { "registry": "hyperswarm" } }),
            opid: Some("bagaaieratestopid".to_string()),
            did: Some("did:cid:bagaaieratestdid".to_string()),
            registration: None,
        };

        let round_trip = value_to_event_record(&event_record_to_value(&original));

        assert_eq!(round_trip.registry, original.registry);
        assert_eq!(round_trip.time, original.time);
        assert_eq!(round_trip.ordinal, original.ordinal);
        assert_eq!(round_trip.operation, original.operation);
        assert_eq!(round_trip.opid, original.opid);
        assert_eq!(round_trip.did, original.did);
    }

    #[test]
    fn normalize_path_collapses_dynamic_segments_for_metrics() {
        assert_eq!(
            normalize_path("/api/v1/did/did:cid:bagaaieratest?confirm=true"),
            "/api/v1/did/:did"
        );
        assert_eq!(
            normalize_path("/api/v1/queue/hyperswarm/clear"),
            "/api/v1/queue/:registry/clear"
        );
        assert_eq!(
            normalize_path("/api/v1/block/BTC:signet/latest"),
            "/api/v1/block/:registry/latest"
        );
        assert_eq!(
            normalize_path("/1.0/identifiers/did:cid:bagaaieratest"),
            "/1.0/identifiers/:did"
        );
        assert_eq!(
            normalize_path("/1.0/identifiers/did:cid:bagaaieratest/data"),
            "/1.0/identifiers/:did/data"
        );
        assert_eq!(
            normalize_path("/1.0/identifiers/did:cid:bagaaieratest/registration?versionSequence=2"),
            "/1.0/identifiers/:did/registration"
        );
        // Percent-encoded colon must still collapse (parity with the TS normalizer).
        assert_eq!(
            normalize_path("/1.0/identifiers/did%3Acid%3Abagaaieratest/data"),
            "/1.0/identifiers/:did/data"
        );
        assert_eq!(
            normalize_path("/api/v1/did/did%3Acid%3Abagaaieratest"),
            "/api/v1/did/:did"
        );
    }

    #[test]
    fn is_valid_did_requires_a_parseable_cid_suffix() {
        assert!(is_valid_did(
            "did:cid:bafkreiawdmk6fmqc5p237vffyctazpzdgvgqfdj2i3hx2idtodxkwhyj5m"
        ));
        // Not a DID / too few segments.
        assert!(!is_valid_did("notadid"));
        assert!(!is_valid_did("did:cid"));
        // did: prefix but a malformed CID suffix.
        assert!(!is_valid_did("did:cid:xyz"));
        assert!(!is_valid_did("did:cid:not-a-valid-cid"));
    }

    #[test]
    fn classify_conformant_error_distinguishes_did_failures_from_internal() {
        // Malformed DID syntax -> 400 invalidDid (regardless of the underlying error).
        assert_eq!(
            classify_conformant_error("notadid", &anyhow::anyhow!("boom")),
            (400, "invalidDid")
        );
        // A `did:` DID whose CID suffix is malformed is invalidDid (400), not notFound — even
        // though resolution would fail as notFound, the DID-syntax check takes precedence (#686).
        assert_eq!(
            classify_conformant_error("did:cid:xyz", &ResolveError::NotFound.into()),
            (400, "invalidDid")
        );
        // A tagged resolution failure -> 404 notFound.
        assert_eq!(
            classify_conformant_error("did:cid:bafkreiawdmk6fmqc5p237vffyctazpzdgvgqfdj2i3hx2idtodxkwhyj5m", &ResolveError::NotFound.into()),
            (404, "notFound")
        );
        assert_eq!(
            classify_conformant_error(
                "did:cid:bafkreiawdmk6fmqc5p237vffyctazpzdgvgqfdj2i3hx2idtodxkwhyj5m",
                &ResolveError::InvalidOperation.into()
            ),
            (404, "notFound")
        );
        // A ResolveError anywhere in the cause chain is still recognized (e.g. wrapped by context).
        let wrapped = anyhow::Error::from(ResolveError::NotFound).context("while resolving");
        assert_eq!(
            classify_conformant_error("did:cid:bafkreiawdmk6fmqc5p237vffyctazpzdgvgqfdj2i3hx2idtodxkwhyj5m", &wrapped),
            (404, "notFound")
        );
        // A verify-layer validation error carrying the "Invalid operation" convention (no typed
        // ResolveError, e.g. a malformed proof value surfaced from proofs.rs) is still DID-level.
        assert_eq!(
            classify_conformant_error(
                "did:cid:bafkreiawdmk6fmqc5p237vffyctazpzdgvgqfdj2i3hx2idtodxkwhyj5m",
                &anyhow::anyhow!("Invalid operation: proof")
            ),
            (404, "notFound")
        );
        // An untagged error (I/O, crypto, unexpected) -> 500 internalError.
        assert_eq!(
            classify_conformant_error("did:cid:bafkreiawdmk6fmqc5p237vffyctazpzdgvgqfdj2i3hx2idtodxkwhyj5m", &anyhow::anyhow!("db unreachable")),
            (500, "internalError")
        );
    }

    #[test]
    fn canonical_json_and_cid_match_shared_deterministic_vector() {
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../../tests/gatekeeper/deterministic-vectors.json"
        ))
        .expect("vectors should decode");
        let local_agent = &vectors["localAgent"];
        let operation = &local_agent["operation"];

        assert_eq!(
            canonical_json(operation),
            local_agent["canonical"].as_str().unwrap()
        );
        assert_eq!(
            generate_json_cid(operation).expect("cid generation should work"),
            local_agent["cid"].as_str().unwrap()
        );
        assert_eq!(
            generate_did_from_operation(&test_config(), operation)
                .expect("did generation should work"),
            local_agent["did"].as_str().unwrap()
        );
    }

    // registration.validUntil is checked before the signature is, so the signed
    // vector can carry a bad value without being re-signed. Adding the member
    // does invalidate the signature, so a value that passes the check returns
    // Ok(false) rather than Ok(true) -- what is under test is which error is
    // raised, not the verdict.
    #[tokio::test]
    async fn verify_create_operation_checks_every_string_valid_until() {
        async fn error_for(valid_until: Value) -> Option<String> {
            let mut operation = proof_vectors()["agentCreateValid"]["operation"].clone();
            operation["registration"]["validUntil"] = valid_until;

            verify_create_operation_impl(&operation, None)
                .err()
                .map(|error| error.to_string())
        }

        assert_eq!(error_for(json!("2026-12-31T00:00:00Z")).await, None);

        // The TypeScript port must not wave the empty string through on a
        // truthiness check; `as_str()` yields Some("") here and rejects it.
        for rejected in [json!("2026-12-31"), json!("")] {
            let message = error_for(rejected.clone())
                .await
                .unwrap_or_else(|| panic!("{rejected} should be rejected"));
            assert!(
                message.contains("registration.validUntil"),
                "{rejected} raised {message}"
            );
        }

        // `as_str()` yields None for a non-string, which is skipped.
        assert_eq!(error_for(Value::Null).await, None);
    }

    #[test]
    fn is_operation_rejects_what_ipfs_can_return_instead_of_an_operation() {
        let vectors = proof_vectors();

        assert!(is_operation(&vectors["agentCreateValid"]["operation"]));
        assert!(is_operation(&json!({"type": "update"})));
        assert!(is_operation(&json!({"type": "delete"})));

        // Found in the operation store of a live node, cached from an IPFS
        // read: a gateway error document, which deserializes like any other
        // JSON.
        assert!(!is_operation(
            &json!({"Message": "unknown node type", "Code": 0, "Type": "error"})
        ));
        assert!(!is_operation(&json!({"type": "something-else"})));
        assert!(!is_operation(&json!({})));
        assert!(!is_operation(&Value::Null));
        assert!(!is_operation(&json!("a string")));
    }

    #[test]
    fn resolve_cid_operation_prefers_a_cached_operation_and_stores_only_operations() {
        let operation = proof_vectors()["agentCreateValid"]["operation"].clone();
        // Found in the operation store of a live node, cached from an IPFS
        // read: a gateway error document, which deserializes like any other
        // JSON.
        let poison = json!({"Message": "unknown node type", "Code": 0, "Type": "error"});

        // A cached operation answers, and is already stored.
        let (resolved, persist) = resolve_cid_operation(Some(operation.clone()), None);
        assert_eq!(resolved, Some(operation.clone()));
        assert!(!persist);

        // A cached non-operation is a miss, so the fetched operation stands in
        // its place and corrects the entry.
        let (resolved, persist) =
            resolve_cid_operation(Some(poison.clone()), Some(operation.clone()));
        assert_eq!(resolved, Some(operation.clone()));
        assert!(persist);

        // A fetched non-operation is still imported, so the caller sees it
        // counted as rejected, but it never enters the store.
        let (resolved, persist) = resolve_cid_operation(None, Some(poison.clone()));
        assert_eq!(resolved, Some(poison.clone()));
        assert!(!persist);

        // Nothing anywhere.
        let (resolved, persist) = resolve_cid_operation(None, None);
        assert_eq!(resolved, None);
        assert!(!persist);
    }

    // The vector was signed by the TypeScript port. Verifying it here is what
    // shows the two compute the same payload byte for byte -- the shared
    // fixture only pins the bytes, not that either side agrees about them.
    #[tokio::test]
    async fn verifies_an_operation_proof_signed_by_the_other_port() {
        let operation = proof_vectors()["agentCreateValidDataIntegrity"]["operation"].clone();

        assert!(verify_create_operation_impl(&operation, None)
            .expect("verification should not error"));

        // Moving a member the suite binds breaks it, where the legacy payload
        // left every proof member outside the signature (#1087).
        let mut moved = operation;
        moved["proof"]["created"] = json!("2026-04-12T12:00:00Z");

        assert!(!verify_create_operation_impl(&moved, None)
            .expect("verification should not error"));
    }

    #[test]
    fn verify_proof_format_accepts_valid_and_rejects_invalid_vectors() {
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../../tests/gatekeeper/proof-vectors.json"
        ))
        .expect("vectors should decode");

        assert!(verify_proof_format(
            vectors["agentCreateValid"]["operation"].get("proof")
        ));
        assert!(verify_proof_format(
            vectors["agentCreateInvalidProof"]["operation"].get("proof")
        ));

        let mut missing_hash = vectors["agentCreateValid"]["operation"]["proof"].clone();
        missing_hash["verificationMethod"] = Value::String("not-a-did".to_string());
        assert!(!verify_proof_format(Some(&missing_hash)));

        let mut wrong_type = vectors["agentCreateValid"]["operation"]["proof"].clone();
        wrong_type["type"] = Value::String("OtherSignature".to_string());
        assert!(!verify_proof_format(Some(&wrong_type)));
    }

    #[test]
    fn list_dids_and_resolve_doc_preserve_version_and_delete_semantics() {
        let config = test_config();
        let did = "did:cid:bagaaieratestdid";
        let create_operation = json!({
            "type": "create",
            "created": "2026-04-11T12:00:00Z",
            "publicJwk": {
                "kty": "EC",
                "crv": "secp256k1",
                "x": "TzVb3LfMCvco7zzOuWFdkGhLtbLKX4WasPC3BAdYcao",
                "y": "OFtrG46tgJymdFTZaD_PK6A0Vtb-LEq-Kwfw-9uy8cE"
            },
            "registration": {
                "version": 1,
                "type": "agent",
                "registry": "local"
            }
        });
        let update_operation = json!({
            "type": "update",
            "did": did,
            "previd": "create-op",
            "doc": {
                "didDocumentData": {
                    "displayName": "updated"
                }
            }
        });
        let delete_operation = json!({
            "type": "delete",
            "did": did,
            "previd": "update-op"
        });

        let mut db = JsonDb {
            backend: DbBackend::JsonFile {
                path: PathBuf::from("/tmp/archon-rust-gatekeeper-test-unused.json"),
            },
            data: JsonDbFile::default(),
            redis_connection: None,
            event_index: Default::default(),
        };
        db.data.dids.insert(
            "bagaaieratestdid".to_string(),
            vec![
                EventRecord {
                    registry: "local".to_string(),
                    time: "2026-04-11T12:00:00Z".to_string(),
                    ordinal: Some(vec![0]),
                    operation: create_operation,
                    opid: Some("create-op".to_string()),
                    did: Some(did.to_string()),
                    registration: None,
                },
                EventRecord {
                    registry: "local".to_string(),
                    time: "2026-04-11T12:05:00Z".to_string(),
                    ordinal: Some(vec![1]),
                    operation: update_operation,
                    opid: Some("update-op".to_string()),
                    did: Some(did.to_string()),
                    registration: None,
                },
                EventRecord {
                    registry: "local".to_string(),
                    time: "2026-04-11T12:10:00Z".to_string(),
                    ordinal: Some(vec![2]),
                    operation: delete_operation,
                    opid: Some("delete-op".to_string()),
                    did: Some(did.to_string()),
                    registration: None,
                },
            ],
        );

        assert_eq!(db.list_dids("did:cid", None), vec![did.to_string()]);

        let resolved = db
            .resolve_doc(&config, did, ResolveOptions::default())
            .expect("resolve should succeed");

        assert_eq!(resolved["didDocument"]["id"], did);
        assert_eq!(resolved["didDocumentMetadata"]["versionId"], "delete-op");
        assert_eq!(resolved["didDocumentMetadata"]["versionSequence"], "3");
        assert_eq!(resolved["didDocumentMetadata"]["deactivated"], true);
        assert!(resolved["didDocumentMetadata"].get("updated").is_none());
        assert_eq!(
            resolved["didDocumentMetadata"]["deleted"],
            "2026-04-11T12:10:00Z"
        );
        assert_eq!(resolved["didDocumentData"], json!({}));
    }

    #[test]
    fn verify_event_shape_covers_valid_and_invalid_create_update_delete_cases() {
        let valid_create = json!({
            "registry": "local",
            "time": "2026-04-11T12:00:00Z",
            "operation": {
                "type": "create",
                "created": "2026-04-11T12:00:00Z",
                "registration": {
                    "version": 1,
                    "type": "agent",
                    "registry": "local"
                },
                "publicJwk": {
                    "kty": "EC",
                    "crv": "secp256k1",
                    "x": "TzVb3LfMCvco7zzOuWFdkGhLtbLKX4WasPC3BAdYcao",
                    "y": "OFtrG46tgJymdFTZaD_PK6A0Vtb-LEq-Kwfw-9uy8cE"
                },
                "proof": {
                    "type": "EcdsaSecp256k1Signature2019",
                    "created": "2026-04-11T12:00:00Z",
                    "verificationMethod": "#key-1",
                    "proofPurpose": "authentication",
                    "proofValue": "sig"
                }
            }
        });
        let valid_asset_create = json!({
            "registry": "hyperswarm",
            "time": "2026-04-11T12:00:00Z",
            "operation": {
                "type": "create",
                "created": "2026-04-11T12:00:00Z",
                "registration": {
                    "version": 1,
                    "type": "asset",
                    "registry": "hyperswarm"
                },
                "controller": "did:cid:bagaaieratestcontroller",
                "proof": {
                    "type": "EcdsaSecp256k1Signature2019",
                    "created": "2026-04-11T12:00:00Z",
                    "verificationMethod": "did:cid:bagaaieratestcontroller#key-1",
                    "proofPurpose": "authentication",
                    "proofValue": "sig"
                }
            }
        });
        let valid_update = json!({
            "registry": "local",
            "time": "2026-04-11T12:05:00Z",
            "operation": {
                "type": "update",
                "did": "did:cid:bagaaieratestdid",
                "doc": {
                    "didDocumentData": {
                        "name": "updated"
                    }
                },
                "proof": {
                    "type": "EcdsaSecp256k1Signature2019",
                    "created": "2026-04-11T12:05:00Z",
                    "verificationMethod": "did:cid:bagaaieratestdid#key-1",
                    "proofPurpose": "authentication",
                    "proofValue": "sig"
                }
            }
        });
        let valid_delete = json!({
            "registry": "local",
            "time": "2026-04-11T12:10:00Z",
            "operation": {
                "type": "delete",
                "did": "did:cid:bagaaieratestdid",
                "proof": {
                    "type": "EcdsaSecp256k1Signature2019",
                    "created": "2026-04-11T12:10:00Z",
                    "verificationMethod": "did:cid:bagaaieratestdid#key-1",
                    "proofPurpose": "authentication",
                    "proofValue": "sig"
                }
            }
        });

        assert!(verify_event_shape(&valid_create));
        for registry in ["local", "hyperswarm", "pin"] {
            let mut event = valid_create.clone();
            event["registry"] = json!(registry);
            let restored = event_record_to_value(&value_to_event_record(&event));
            assert!(restored.get("ordinal").is_none());
            assert!(verify_event_shape(&restored));
            event["ordinal"] = json!([1, 2]);
            let restored = event_record_to_value(&value_to_event_record(&event));
            assert_eq!(restored["ordinal"], event["ordinal"]);
            assert!(verify_event_shape(&restored));
        }
        assert!(verify_event_shape(&valid_asset_create));
        assert!(verify_event_shape(&valid_update));
        assert!(verify_event_shape(&valid_delete));

        // Registry-name validation is a *format* check (spec §8.5: `[A-Za-z0-9][A-Za-z0-9:_-]*`),
        // not a supported-registry lookup. "not-a-registry" is format-valid (hyphens are allowed),
        // so use a name that actually violates the format — here, one containing a space.
        let mut invalid_registry = valid_create.clone();
        invalid_registry["registry"] = Value::String("not a registry".to_string());
        assert!(!verify_event_shape(&invalid_registry));

        let mut missing_time = valid_create.clone();
        missing_time.as_object_mut().unwrap().remove("time");
        assert!(!verify_event_shape(&missing_time));

        let mut invalid_time = valid_create.clone();
        invalid_time["time"] = Value::String("not-a-date".to_string());
        assert!(!verify_event_shape(&invalid_time));

        let mut invalid_version = valid_create.clone();
        invalid_version["operation"]["registration"]["version"] = Value::Number(2.into());
        assert!(!verify_event_shape(&invalid_version));

        let mut invalid_type = valid_create.clone();
        invalid_type["operation"]["registration"]["type"] = Value::String("other".to_string());
        assert!(!verify_event_shape(&invalid_type));

        let mut invalid_proof = valid_create.clone();
        invalid_proof["operation"]["proof"]["verificationMethod"] =
            Value::String("not-a-did".to_string());
        assert!(!verify_event_shape(&invalid_proof));

        let mut agent_missing_key = valid_create.clone();
        agent_missing_key["operation"]
            .as_object_mut()
            .unwrap()
            .remove("publicJwk");
        assert!(!verify_event_shape(&agent_missing_key));

        let mut asset_wrong_signer = valid_asset_create.clone();
        asset_wrong_signer["operation"]["proof"]["verificationMethod"] =
            Value::String("did:cid:bagaaieradifferent#key-1".to_string());
        assert!(!verify_event_shape(&asset_wrong_signer));

        let mut update_missing_doc = valid_update.clone();
        update_missing_doc["operation"].as_object_mut().unwrap().remove("doc");
        assert!(!verify_event_shape(&update_missing_doc));

        let mut update_mismatched_doc_id = valid_update.clone();
        update_mismatched_doc_id["operation"]["doc"]["didDocument"] =
            json!({ "id": "did:cid:bagaaieradifferent" });
        assert!(!verify_event_shape(&update_mismatched_doc_id));

        let mut delete_missing_did = valid_delete.clone();
        delete_missing_did["operation"]
            .as_object_mut()
            .unwrap()
            .remove("did");
        assert!(!verify_event_shape(&delete_missing_did));
    }

    #[test]
    fn infer_event_did_binds_operation_identity_and_opid_is_canonical() {
        let config = test_config();
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../../tests/gatekeeper/deterministic-vectors.json"
        ))
        .expect("vectors should decode");
        let generated_did = vectors["localAgent"]["did"].as_str().unwrap().to_string();
        let operation = vectors["localAgent"]["operation"].clone();

        let explicit_event = json!({
            "did": "did:cid:bagaaieraexplicit",
            "operation": operation
        });
        assert!(infer_event_did(&config, &explicit_event).is_err());
        let matching_event = json!({ "did": generated_did, "operation": operation });
        assert_eq!(infer_event_did(&config, &matching_event).unwrap(), generated_did);

        let operation_did_event = json!({
            "operation": {
                "type": "update",
                "did": "did:cid:bagaaieraoperation",
                "doc": { "didDocumentData": { "name": "ok" } }
            }
        });
        assert_eq!(
            infer_event_did(&config, &operation_did_event).expect("did should come from operation"),
            "did:cid:bagaaieraoperation"
        );

        let generated_event = json!({ "operation": vectors["localAgent"]["operation"].clone() });
        assert_eq!(
            infer_event_did(&config, &generated_event).expect("did should be generated"),
            generated_did
        );

        let mut with_existing_opid = json!({
            "opid": "existing-opid",
            "operation": vectors["localAgent"]["operation"].clone()
        });
        assert_eq!(
            ensure_event_opid(&mut with_existing_opid).expect("opid should be canonical"),
            generate_json_cid(&vectors["localAgent"]["operation"]).unwrap()
        );

        let mut without_opid = json!({
            "operation": vectors["localAgent"]["operation"].clone()
        });
        let generated_opid =
            ensure_event_opid(&mut without_opid).expect("opid should be generated");
        assert_eq!(
            without_opid.get("opid").and_then(Value::as_str),
            Some(generated_opid.as_str())
        );
    }

    #[test]
    fn expected_registry_for_index_tracks_registry_changes_across_updates() {
        let did = "did:cid:bagaaieratestdid";
        let events = vec![
            EventRecord {
                registry: "local".to_string(),
                time: "2026-04-11T12:00:00Z".to_string(),
                ordinal: Some(vec![0]),
                operation: json!({
                    "type": "create",
                    "created": "2026-04-11T12:00:00Z",
                    "registration": {
                        "version": 1,
                        "type": "agent",
                        "registry": "local"
                    }
                }),
                opid: Some("create-op".to_string()),
                did: Some(did.to_string()),
                registration: None,
            },
            EventRecord {
                registry: "local".to_string(),
                time: "2026-04-11T12:01:00Z".to_string(),
                ordinal: Some(vec![1]),
                operation: json!({
                    "type": "update",
                    "did": did,
                    "previd": "create-op",
                    "doc": {
                        "didDocumentRegistration": {
                            "registry": "hyperswarm"
                        }
                    }
                }),
                opid: Some("update-op".to_string()),
                did: Some(did.to_string()),
                registration: None,
            },
            EventRecord {
                registry: "hyperswarm".to_string(),
                time: "2026-04-11T12:02:00Z".to_string(),
                ordinal: Some(vec![2]),
                operation: json!({
                    "type": "delete",
                    "did": did,
                    "previd": "update-op"
                }),
                opid: Some("delete-op".to_string()),
                did: Some(did.to_string()),
                registration: None,
            },
        ];

        assert_eq!(expected_registry_for_index(&events, 0).as_deref(), Some("local"));
        assert_eq!(expected_registry_for_index(&events, 1).as_deref(), Some("local"));
        assert_eq!(
            expected_registry_for_index(&events, 2).as_deref(),
            Some("hyperswarm")
        );
    }

    #[test]
    fn json_db_helpers_cover_requested_dids_queue_and_block_selection() {
        let (mut db, _temp_dir) = temp_json_db();
        let did = "did:cid:bagaaieratestdid";

        db.data.dids.insert(
            "bagaaieratestdid".to_string(),
            vec![EventRecord {
                registry: "local".to_string(),
                time: "2026-04-11T12:00:00Z".to_string(),
                ordinal: Some(vec![0]),
                operation: json!({
                    "type": "create",
                    "created": "2026-04-11T12:00:00Z",
                    "registration": {
                        "version": 1,
                        "type": "agent",
                        "registry": "local"
                    }
                }),
                opid: Some("create-op".to_string()),
                did: Some(did.to_string()),
                registration: None,
            }],
        );

        assert_eq!(
            db.list_dids(
                "did:cid",
                Some(&[
                    "did:cid:second".to_string(),
                    "did:cid:first".to_string(),
                ])
            ),
            vec!["did:cid:second".to_string(), "did:cid:first".to_string()]
        );
        assert!(db.get_events("not-a-did").is_empty());
        assert!(db.get_events("totallymalformed").is_empty());

        let first = json!({ "proof": { "proofValue": "first" } });
        let second = json!({ "proof": { "proofValue": "second" } });
        let third = json!({ "proof": { "proofValue": "third" } });
        db.queue_operation("hyperswarm", first.clone())
            .expect("queue should accept first");
        db.queue_operation("hyperswarm", second.clone())
            .expect("queue should accept second");
        db.queue_operation("hyperswarm", third.clone())
            .expect("queue should accept third");
        db.clear_queue("hyperswarm", std::slice::from_ref(&second))
            .expect("clear queue should succeed");
        assert_eq!(db.get_queue("hyperswarm"), vec![first, third]);

        let block_a = json!({ "hash": "a", "height": 4 });
        let block_b = json!({ "hash": "b", "height": 9 });
        db.add_block("hyperswarm", block_a.clone())
            .expect("block add should succeed");
        db.add_block("hyperswarm", block_b.clone())
            .expect("block add should succeed");
        assert_eq!(db.get_block("hyperswarm", None), Some(block_b.clone()));
        assert_eq!(
            db.get_block("hyperswarm", Some(BlockLookup::Height(4))),
            Some(block_a)
        );
        assert_eq!(
            db.get_block("hyperswarm", Some(BlockLookup::Hash("b".to_string()))),
            Some(block_b)
        );
        assert_eq!(
            db.get_block("hyperswarm", Some(BlockLookup::Height(99))),
            None
        );
    }

    // Every accepted input form reports as UTC, second precision, `Z` -- the
    // form the TypeScript port emits, and the one clients' millisecond stamps
    // must collapse to or the ports' metadata timestamps differ on every DID.
    #[test]
    fn standard_datetime_matches_the_typescript_normalization() {
        for (input, expected) in [
            ("2026-04-11T12:00:00.000Z", "2026-04-11T12:00:00Z"),
            ("2026-04-11T12:00:00.123Z", "2026-04-11T12:00:00Z"),
            ("2026-04-11T12:00:00Z", "2026-04-11T12:00:00Z"),
            ("2026-04-11t12:00:00z", "2026-04-11T12:00:00Z"),
            ("2026-04-11 12:00:00Z", "2026-04-11T12:00:00Z"),
            ("2026-04-11T14:00:00+02:00", "2026-04-11T12:00:00Z"),
        ] {
            assert_eq!(standard_datetime(input), expected, "input {input}");
        }
        assert_eq!(standard_datetime("not a date"), "not a date");
    }

    // The upper bound of a confirmed create's timestamp comes from the event's
    // registration, the lower bound from the operation's blockid.
    #[test]
    fn resolve_doc_timestamp_uses_event_registration_for_upper_bound() {
        let config = test_config();
        let did = "did:cid:bagaaieratimestamp";
        let (mut db, _temp_dir) = temp_json_db();
        db.add_block(
            "ZEC:mainnet",
            json!({ "hash": "zec-lower-block", "height": 100, "time": 1000 }),
        )
        .expect("lower block should be added");
        db.add_block(
            "ZEC:mainnet",
            json!({ "hash": "zec-upper-block", "height": 101, "time": 1100 }),
        )
        .expect("upper block should be added");
        db.data.dids.insert(
            "bagaaieratimestamp".to_string(),
            vec![EventRecord {
                registry: "ZEC:mainnet".to_string(),
                time: "2026-04-11T12:00:00Z".to_string(),
                ordinal: Some(vec![101, 3, 0]),
                operation: json!({
                    "type": "create",
                    "created": "2026-04-11T12:00:00Z",
                    "blockid": "zec-lower-block",
                    "publicJwk": {},
                    "registration": {
                        "version": 1,
                        "type": "agent",
                        "registry": "ZEC:mainnet"
                    }
                }),
                opid: Some("create-op".to_string()),
                did: Some(did.to_string()),
                registration: Some(json!({
                    "height": 101,
                    "index": 3,
                    "txid": "zec-txid",
                    "batch": "did:cid:zec-batch",
                    "opidx": 0
                })),
            }],
        );

        let resolved = db
            .resolve_doc(&config, did, ResolveOptions::default())
            .expect("resolve should succeed");
        let timestamp = &resolved["didDocumentMetadata"]["timestamp"];
        assert_eq!(timestamp["chain"], "ZEC:mainnet");
        assert_eq!(timestamp["lowerBound"]["blockid"], "zec-lower-block");
        assert_eq!(timestamp["upperBound"]["blockid"], "zec-upper-block");
        assert_eq!(timestamp["upperBound"]["height"], 101);
        assert_eq!(timestamp["upperBound"]["txid"], "zec-txid");
        assert_eq!(timestamp["upperBound"]["txidx"], 3);
        assert_eq!(timestamp["upperBound"]["opidx"], 0);

        let mut event = db.get_events(did)[0].clone();
        event.operation.as_object_mut().unwrap().remove("blockid");
        let upper_only = db.build_timestamp("ZEC:mainnet", "create-op", &event).unwrap();
        assert!(upper_only.get("lowerBound").is_none());
        assert!(upper_only.get("upperBound").is_some());
        event.operation["blockid"] = json!("zec-lower-block");
        event.registration = None;
        let lower_only = db.build_timestamp("ZEC:mainnet", "create-op", &event).unwrap();
        assert!(lower_only.get("upperBound").is_none());
        event.operation.as_object_mut().unwrap().remove("blockid");
        assert!(db.build_timestamp("ZEC:mainnet", "create-op", &event).is_none());
    }

    // A receipt on another registry than the version's gives no upper bound,
    // though the version's registry has a block at the receipt's height.
    #[test]
    fn resolve_doc_timestamp_has_no_upper_bound_from_a_receipt_on_another_registry() {
        let config = test_config();
        let did = "did:cid:bagaaieratimestampother";
        let (mut db, _temp_dir) = temp_json_db();
        db.add_block(
            "ZEC:mainnet",
            json!({ "hash": "zec-block", "height": 101, "time": 1100 }),
        )
        .expect("block should be added");
        let event = |registry: &str| EventRecord {
            registry: registry.to_string(),
            time: "2026-04-11T12:00:00.000Z".to_string(),
            ordinal: Some(vec![101, 3, 0]),
            operation: json!({
                "type": "create",
                "created": "2026-04-11T12:00:00.000Z",
                "publicJwk": {},
                "registration": {
                    "version": 1,
                    "type": "agent",
                    "registry": "ZEC:mainnet"
                }
            }),
            opid: Some("create-op".to_string()),
            did: Some(did.to_string()),
            registration: Some(json!({
                "height": 101,
                "index": 3,
                "txid": "other-txid",
                "batch": "did:cid:other-batch",
                "opidx": 0
            })),
        };

        db.data
            .dids
            .insert("bagaaieratimestampother".to_string(), vec![event("ETH:mainnet")]);
        let resolved = db
            .resolve_doc(&config, did, ResolveOptions::default())
            .expect("resolve should succeed");
        assert!(resolved["didDocumentMetadata"].get("timestamp").is_none());

        db.data
            .dids
            .insert("bagaaieratimestampother".to_string(), vec![event("ZEC:mainnet")]);
        let resolved = db
            .resolve_doc(&config, did, ResolveOptions::default())
            .expect("resolve should succeed");
        let timestamp = &resolved["didDocumentMetadata"]["timestamp"];
        assert_eq!(timestamp["chain"], "ZEC:mainnet");
        assert_eq!(timestamp["upperBound"]["blockid"], "zec-block");
        assert_eq!(timestamp["upperBound"]["txid"], "other-txid");
    }

    #[test]
    fn resolve_doc_supports_confirm_version_sequence_version_time_and_canonical_id() {
        let config = test_config();
        let did = "did:test:bagaaieratestdid";
        let (mut db, _temp_dir) = temp_json_db();
        db.data.dids.insert(
            "bagaaieratestdid".to_string(),
            vec![
                EventRecord {
                    registry: "local".to_string(),
                    time: "2026-04-11T12:00:00Z".to_string(),
                    ordinal: Some(vec![0]),
                    operation: json!({
                        "type": "create",
                        "created": "2026-04-11T12:00:00Z",
                        "publicJwk": {},
                        "registration": {
                            "version": 1,
                            "type": "agent",
                            "registry": "local",
                            "prefix": "did:test"
                        },
                        "data": {
                            "displayName": "created"
                        }
                    }),
                    opid: Some("create-op".to_string()),
                    did: Some(did.to_string()),
                    registration: None,
                },
                EventRecord {
                    registry: "hyperswarm".to_string(),
                    time: "2026-04-11T12:05:00Z".to_string(),
                    ordinal: Some(vec![1]),
                    operation: json!({
                        "type": "update",
                        "did": did,
                        "previd": "create-op",
                        "proof": { "created": "2026-04-11T12:05:00Z" },
                        "doc": {
                            "didDocumentData": {
                                "displayName": "updated"
                            }
                        }
                    }),
                    opid: Some("update-op".to_string()),
                    did: Some(did.to_string()),
                    registration: None,
                },
                EventRecord {
                    registry: "local".to_string(),
                    time: "2026-04-11T12:10:00Z".to_string(),
                    ordinal: Some(vec![2]),
                    operation: json!({
                        "type": "update",
                        "did": did,
                        "previd": "update-op",
                        "doc": {
                            "didDocumentData": {
                                "displayName": "late-update"
                            }
                        }
                    }),
                    opid: Some("late-update-op".to_string()),
                    did: Some(did.to_string()),
                    registration: None,
                },
            ],
        );

        let resolved = db
            .resolve_doc(&config, did, ResolveOptions::default())
            .expect("resolve should succeed");
        assert_eq!(resolved["didDocumentMetadata"]["confirmed"], false);
        assert_eq!(resolved["didDocumentMetadata"]["versionSequence"], "3");
        assert_eq!(resolved["didDocumentMetadata"]["canonicalId"], did);
        assert_eq!(
            resolved["didDocumentData"]["displayName"],
            Value::String("late-update".to_string())
        );

        let confirmed = db
            .resolve_doc(
                &config,
                did,
                ResolveOptions {
                    confirm: true,
                    ..ResolveOptions::default()
                },
            )
            .expect("confirmed resolve should succeed");
        // v2 arrived over hyperswarm and is unconfirmed for a local DID: a
        // confirmed resolution stops before it, at v1, and says so.
        assert_eq!(confirmed["didDocumentMetadata"]["confirmed"], true);
        assert_eq!(confirmed["didDocumentMetadata"]["versionSequence"], "1");
        assert_eq!(
            confirmed["didDocumentData"]["displayName"],
            Value::String("created".to_string())
        );

        let by_sequence = db
            .resolve_doc(
                &config,
                did,
                ResolveOptions {
                    version_sequence: Some(1),
                    ..ResolveOptions::default()
                },
            )
            .expect("sequence resolve should succeed");
        assert_eq!(by_sequence["didDocumentMetadata"]["versionSequence"], "1");
        assert_eq!(
            by_sequence["didDocumentData"]["displayName"],
            Value::String("created".to_string())
        );

        let by_id = |version_id: &str, confirm: bool| {
            db.resolve_doc(
                &config,
                did,
                ResolveOptions {
                    version_id: Some(version_id.to_string()),
                    confirm,
                    ..ResolveOptions::default()
                },
            )
        };
        let genesis = by_id("create-op", false).expect("genesis versionId should resolve");
        assert_eq!(genesis["didDocumentMetadata"]["versionSequence"], "1");
        assert_eq!(genesis["didDocumentMetadata"]["versionId"], "create-op");
        let middle = by_id("update-op", false).expect("middle versionId should resolve");
        assert_eq!(middle["didDocumentMetadata"]["versionSequence"], "2");
        assert_eq!(middle["didDocumentMetadata"]["versionId"], "update-op");
        assert_eq!(
            middle["didDocumentData"]["displayName"],
            Value::String("updated".to_string())
        );
        let latest = by_id("late-update-op", false).expect("latest versionId should resolve");
        assert_eq!(latest["didDocumentMetadata"]["versionSequence"], "3");
        // An operation outside the accepted history is notFound, never the latest version.
        let unknown = by_id("no-such-op", false).expect_err("unknown versionId must fail");
        assert!(unknown.chain().any(|cause| matches!(
            cause.downcast_ref::<crate::resolver::ResolveError>(),
            Some(crate::resolver::ResolveError::NotFound)
        )));
        // With confirm, an unconfirmed operation is not in the history walked.
        assert!(by_id("update-op", true).is_err());
        assert!(by_id("create-op", true).is_ok());
        // versionId is mutually exclusive with the other version selectors.
        for options in [
            ResolveOptions {
                version_id: Some("update-op".to_string()),
                version_sequence: Some(2),
                ..ResolveOptions::default()
            },
            ResolveOptions {
                version_id: Some("update-op".to_string()),
                version_time: Some("2026-04-11T12:06:00Z".to_string()),
                ..ResolveOptions::default()
            },
            ResolveOptions {
                version_id: Some(String::new()),
                ..ResolveOptions::default()
            },
        ] {
            let error = db
                .resolve_doc(&config, did, options)
                .expect_err("conflicting options must fail");
            assert!(crate::resolver::is_invalid_options(&error));
        }

        let by_time = db
            .resolve_doc(
                &config,
                did,
                ResolveOptions {
                    version_time: Some("2026-04-11T12:03:00Z".to_string()),
                    ..ResolveOptions::default()
                },
            )
            .expect("time resolve should succeed");
        assert_eq!(by_time["didDocumentMetadata"]["versionSequence"], "1");
    }

    #[tokio::test]
    async fn check_dids_impl_counts_invalid_unconfirmed_ephemeral_and_versions() {
        let did_agent = "did:cid:bagaaieragent";
        let did_asset = "did:cid:bagaaierasset";
        let did_invalid = "did:cid:bagaaierinvalid";
        let (mut db, _temp_dir) = temp_json_db();

        db.data.dids.insert(
            "bagaaieragent".to_string(),
            vec![
                EventRecord {
                    registry: "local".to_string(),
                    time: "2026-04-11T12:00:00Z".to_string(),
                    ordinal: Some(vec![0]),
                    operation: json!({
                        "type": "create",
                        "created": "2026-04-11T12:00:00Z",
                        "publicJwk": {},
                        "registration": {
                            "version": 1,
                            "type": "agent",
                            "registry": "local",
                            "validUntil": "2099-01-01T00:00:00Z"
                        }
                    }),
                    opid: Some("agent-create".to_string()),
                    did: Some(did_agent.to_string()),
                    registration: None,
                },
                EventRecord {
                    registry: "hyperswarm".to_string(),
                    time: "2026-04-11T12:05:00Z".to_string(),
                    ordinal: Some(vec![1]),
                    operation: json!({
                        "type": "update",
                        "did": did_agent,
                        "previd": "agent-create",
                        "doc": {
                            "didDocumentData": {
                                "status": "remote-update"
                            }
                        }
                    }),
                    opid: Some("agent-update".to_string()),
                    did: Some(did_agent.to_string()),
                    registration: None,
                },
            ],
        );
        db.data.dids.insert(
            "bagaaierasset".to_string(),
            vec![EventRecord {
                registry: "local".to_string(),
                time: "2026-04-11T12:00:00Z".to_string(),
                ordinal: Some(vec![0]),
                operation: json!({
                    "type": "create",
                    "created": "2026-04-11T12:00:00Z",
                    "controller": did_agent,
                    "registration": {
                        "version": 1,
                        "type": "asset",
                        "registry": "local"
                    }
                }),
                opid: Some("asset-create".to_string()),
                did: Some(did_asset.to_string()),
                registration: None,
            }],
        );
        db.data.dids.insert(
            "bagaaierinvalid".to_string(),
            vec![EventRecord {
                registry: "local".to_string(),
                time: "2026-04-11T12:00:00Z".to_string(),
                ordinal: Some(vec![0]),
                operation: json!({
                    "type": "update",
                    "did": did_invalid,
                    "doc": {
                        "didDocumentData": {}
                    }
                }),
                opid: Some("invalid-update".to_string()),
                did: Some(did_invalid.to_string()),
                registration: None,
            }],
        );
        let (state, _state_dir) = make_state(db);
        state.import_queue.lock().await.push(EventRecord {
            registry: "hyperswarm".to_string(),
            time: "2026-04-11T12:10:00Z".to_string(),
            ordinal: Some(vec![5]),
            operation: json!({ "type": "create" }),
            opid: Some("queued".to_string()),
            did: Some("did:cid:queued".to_string()),
            registration: None,
        });
        let result = check_dids_impl(&state, None, false).await;

        assert_eq!(result.total, 3);
        assert_eq!(result.by_type.agents, 1);
        assert_eq!(result.by_type.assets, 1);
        assert_eq!(result.by_type.unconfirmed, 1);
        assert_eq!(result.by_type.confirmed, 1);
        assert_eq!(result.by_type.ephemeral, 1);
        assert_eq!(result.by_type.invalid, 1);
        assert_eq!(result.by_registry.get("local"), Some(&2));
        assert_eq!(result.by_version.get("1"), Some(&1));
        assert_eq!(result.by_version.get("2"), Some(&1));
        assert_eq!(result.events_queue.len(), 1);
    }

    #[tokio::test]
    async fn verify_db_impl_removes_invalid_dids_and_clears_import_queue() {
        let vectors = proof_vectors();
        let valid_did = generate_did_from_operation(&test_config(), &vectors["agentCreateValid"]["operation"])
            .expect("valid vector should produce did");
        let expired_did = "did:cid:bagaaieraexpired";
        let invalid_did = "did:cid:bagaaierainvalid";
        let (mut db, _temp_dir) = temp_json_db();

        db.data.dids.insert(
            valid_did.rsplit(':').next().unwrap().to_string(),
            vec![value_to_event_record(&json!({
                "registry": "local",
                "time": vectors["agentCreateValid"]["operation"]["created"],
                "ordinal": [0],
                "operation": vectors["agentCreateValid"]["operation"].clone(),
                "did": valid_did
            }))],
        );
        db.data.dids.insert(
            "bagaaieraexpired".to_string(),
            vec![EventRecord {
                registry: "local".to_string(),
                time: "2020-01-01T00:00:00Z".to_string(),
                ordinal: Some(vec![0]),
                operation: json!({
                    "type": "create",
                    "created": "2020-01-01T00:00:00Z",
                    "publicJwk": vectors["agentCreateValid"]["operation"]["publicJwk"].clone(),
                    "registration": {
                        "version": 1,
                        "type": "agent",
                        "registry": "local",
                        "validUntil": "2020-01-02T00:00:00Z"
                    },
                    "proof": vectors["agentCreateValid"]["operation"]["proof"].clone()
                }),
                opid: Some("expired-create".to_string()),
                did: Some(expired_did.to_string()),
                registration: None,
            }],
        );
        db.data.dids.insert(
            "bagaaierainvalid".to_string(),
            vec![EventRecord {
                registry: "local".to_string(),
                time: "2026-04-11T12:00:00Z".to_string(),
                ordinal: Some(vec![0]),
                operation: json!({
                    "type": "update",
                    "did": invalid_did,
                    "doc": {
                        "didDocumentData": {}
                    },
                    "proof": vectors["agentCreateValid"]["operation"]["proof"].clone()
                }),
                opid: Some("invalid-op".to_string()),
                did: Some(invalid_did.to_string()),
                registration: None,
            }],
        );
        let (state, _state_dir) = make_state(db);
        state.import_queue.lock().await.push(EventRecord {
            registry: "local".to_string(),
            time: "2026-04-11T12:10:00Z".to_string(),
            ordinal: Some(vec![1]),
            operation: json!({ "type": "create" }),
            opid: Some("queued".to_string()),
            did: Some("did:cid:queued".to_string()),
            registration: None,
        });
        let result = verify_db_impl(&state, false).await.unwrap();
        assert_eq!(result.total, 3);
        assert_eq!(result.verified, 1);
        assert_eq!(result.expired, 0);
        assert_eq!(result.invalid, 2);

        let store = state.store.lock().await;
        assert!(store.get_events(expired_did).is_empty());
        assert!(store.get_events(invalid_did).is_empty());
        drop(store);
        assert_eq!(state.import_queue.lock().await.len(), 0);

        let cached = verify_db_impl(&state, false).await.unwrap();
        assert_eq!(cached.total, 1);
        assert_eq!(cached.verified, 1);
    }

    #[tokio::test]
    async fn search_and_query_docs_cover_exact_nested_and_wildcard_paths() {
        let did_a = "did:cid:bagaaieraa";
        let did_b = "did:cid:bagaaierab";
        let (mut db, _temp_dir) = temp_json_db();

        db.data.dids.insert(
            "bagaaieraa".to_string(),
            vec![EventRecord {
                registry: "local".to_string(),
                time: "2026-04-11T12:00:00Z".to_string(),
                ordinal: Some(vec![0]),
                operation: json!({
                    "type": "create",
                    "created": "2026-04-11T12:00:00Z",
                    "publicJwk": {},
                    "registration": {
                        "version": 1,
                        "type": "agent",
                        "registry": "local"
                    },
                    "data": {
                        "name": "alpha",
                        "profile": {
                            "team": "red"
                        },
                        "tags": ["founder", "builder"],
                        "links": [
                            { "type": "twitter", "value": "@alpha" }
                        ]
                    }
                }),
                opid: Some("create-a".to_string()),
                did: Some(did_a.to_string()),
                registration: None,
            }],
        );
        db.data.dids.insert(
            "bagaaierab".to_string(),
            vec![EventRecord {
                registry: "local".to_string(),
                time: "2026-04-11T12:00:00Z".to_string(),
                ordinal: Some(vec![0]),
                operation: json!({
                    "type": "create",
                    "created": "2026-04-11T12:00:00Z",
                    "publicJwk": {},
                    "registration": {
                        "version": 1,
                        "type": "agent",
                        "registry": "local"
                    },
                    "data": {
                        "name": "beta",
                        "profile": {
                            "team": "blue"
                        },
                        "tags": ["ops"],
                        "links": [
                            { "type": "github", "value": "beta" }
                        ]
                    }
                }),
                opid: Some("create-b".to_string()),
                did: Some(did_b.to_string()),
                registration: None,
            }],
        );

        let (state, _state_dir) = make_state(db);
        assert_eq!(search_docs_impl(&state, "alpha").await, vec![did_a.to_string()]);
        assert!(search_docs_impl(&state, "didDocumentMetadata").await.is_empty());

        assert_eq!(
            query_docs_impl(&state, &json!({ "name": { "$in": ["alpha"] } }))
                .await
                .expect("exact query should succeed"),
            vec![did_a.to_string()]
        );
        assert_eq!(
            query_docs_impl(&state, &json!({ "$.profile.team": { "$in": ["blue"] } }))
                .await
                .expect("nested query should succeed"),
            vec![did_b.to_string()]
        );
        assert_eq!(
            query_docs_impl(&state, &json!({ "tags[*]": { "$in": ["builder"] } }))
                .await
                .expect("array wildcard should succeed"),
            vec![did_a.to_string()]
        );
        assert_eq!(
            query_docs_impl(&state, &json!({ "links[*].type": { "$in": ["github"] } }))
                .await
                .expect("array object wildcard should succeed"),
            vec![did_b.to_string()]
        );
        assert_eq!(
            query_docs_impl(&state, &json!({ "profile.*": { "$in": ["team"] } }))
                .await
                .expect("object key wildcard should succeed"),
            vec![did_a.to_string(), did_b.to_string()]
        );
        assert!(
            query_docs_impl(&state, &json!({ "name": { "$eq": "alpha" } }))
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn queue_outbound_operation_copies_non_local_ops_to_pin_when_supported() {
        let (db, _db_dir) = temp_json_db();
        let (state, _state_dir) =
            make_state_with_pin_registries(db, vec!["BTC:signet".to_string()]);
        state
            .supported_registries
            .lock()
            .await
            .push("pin".to_string());
        let operation = json!({
            "type": "create",
            "registration": {
                "version": 1,
                "registry": "BTC:signet"
            }
        });

        queue_outbound_operation(&state, "BTC:signet", operation.clone(), false)
            .await
            .expect("operation should queue");

        let store = state.store.lock().await;
        assert_eq!(store.get_queue("hyperswarm"), vec![operation.clone()]);
        assert_eq!(store.get_queue("BTC:signet"), vec![operation.clone()]);
        assert_eq!(store.get_queue("pin"), vec![operation]);
    }

    #[tokio::test]
    async fn queue_outbound_operation_does_not_copy_unlisted_ops_to_pin() {
        let (db, _db_dir) = temp_json_db();
        let (state, _state_dir) =
            make_state_with_pin_registries(db, vec!["ZEC:mainnet".to_string()]);
        state
            .supported_registries
            .lock()
            .await
            .push("pin".to_string());
        let operation = json!({
            "type": "create",
            "registration": {
                "version": 1,
                "registry": "BTC:signet"
            }
        });

        queue_outbound_operation(&state, "BTC:signet", operation.clone(), false)
            .await
            .expect("operation should queue to normal registries");

        let store = state.store.lock().await;
        assert_eq!(store.get_queue("hyperswarm"), vec![operation.clone()]);
        assert_eq!(store.get_queue("BTC:signet"), vec![operation]);
        assert!(store.get_queue("pin").is_empty());
    }

    #[tokio::test]
    async fn a_full_queue_refuses_operations_until_its_mediator_clears_some() {
        let (db, _db_dir) = temp_json_db();
        let (mut state, _state_dir) = make_state(db);
        state.config.max_queue_size = 2;
        state.config.admin_api_key = "admin".to_string();
        state
            .supported_registries
            .lock()
            .await
            .push("BTC:signet".to_string());
        let operation = |n: u64| {
            json!({
                "type": "create",
                "created": format!("2026-12-12T00:00:0{n}.000Z"),
                "registration": { "version": 1, "registry": "BTC:signet" },
                "proof": { "proofValue": format!("proof-{n}") }
            })
        };

        queue_outbound_operation(&state, "BTC:signet", operation(1), false)
            .await
            .expect("operation should queue");
        assert!(events::require_queue_room(&state, "BTC:signet").await.is_ok());

        queue_outbound_operation(&state, "BTC:signet", operation(2), false)
            .await
            .expect("operation should queue");
        let refusal = events::require_queue_room(&state, "BTC:signet")
            .await
            .expect_err("a full queue should refuse");
        assert_eq!(
            refusal,
            "Queue full: registry BTC:signet has 2 operations waiting to be anchored; retry once they are"
        );
        assert_eq!(
            events::operation_error_status(&refusal),
            axum::http::StatusCode::SERVICE_UNAVAILABLE
        );
        assert_eq!(
            events::operation_error_status("Invalid operation: registry ZEC:mainnet not supported"),
            axum::http::StatusCode::INTERNAL_SERVER_ERROR
        );
        // The registry stays listed while its queue is full.
        assert!(state
            .supported_registries
            .lock()
            .await
            .iter()
            .any(|item| item == "BTC:signet"));
        assert!(events::require_queue_room(&state, "hyperswarm").await.is_ok());

        let mut headers = axum::http::HeaderMap::new();
        headers.insert("x-archon-admin-key", "admin".parse().unwrap());
        crate::api::clear_queue(
            axum::extract::State(state.clone()),
            headers,
            axum::extract::Path("BTC:signet".to_string()),
            axum::Json(json!([operation(1)])),
        )
        .await;

        assert!(events::require_queue_room(&state, "BTC:signet").await.is_ok());
        assert_eq!(state.store.lock().await.get_queue("BTC:signet").len(), 1);

        // A reset empties the queue, so the registry takes operations again.
        queue_outbound_operation(&state, "BTC:signet", operation(3), false)
            .await
            .expect("operation should queue");
        assert!(events::require_queue_room(&state, "BTC:signet").await.is_err());
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("x-archon-admin-key", "admin".parse().unwrap());
        crate::api::db_reset(axum::extract::State(state.clone()), headers).await;

        assert!(events::require_queue_room(&state, "BTC:signet").await.is_ok());
    }

    #[tokio::test]
    async fn a_full_pin_queue_stops_the_copies_and_stays_listed() {
        let (db, _db_dir) = temp_json_db();
        let (mut state, _state_dir) =
            make_state_with_pin_registries(db, vec!["hyperswarm".to_string()]);
        state.config.max_queue_size = 2;
        state
            .supported_registries
            .lock()
            .await
            .push("pin".to_string());
        let operation = |n: u64| {
            json!({
                "type": "create",
                "created": format!("2026-12-12T00:00:0{n}.000Z"),
                "registration": { "version": 1, "registry": "hyperswarm" }
            })
        };

        for n in 1..=3 {
            queue_outbound_operation(&state, "hyperswarm", operation(n), false)
                .await
                .expect("operation should queue");
        }

        let store = state.store.lock().await;
        assert_eq!(store.get_queue("pin"), vec![operation(1), operation(2)]);
        assert_eq!(store.get_queue("hyperswarm").len(), 3);
        drop(store);
        assert!(state
            .supported_registries
            .lock()
            .await
            .iter()
            .any(|item| item == "pin"));
        // An operation on the pin registry is accepted and not queued for pinning.
        assert!(events::require_queue_room(&state, "pin").await.is_ok());
        queue_outbound_operation(&state, "pin", operation(4), false)
            .await
            .expect("operation should be accepted");
        let store = state.store.lock().await;
        assert_eq!(store.get_queue("pin"), vec![operation(1), operation(2)]);
        assert_eq!(store.get_queue("hyperswarm").len(), 4);
    }

    #[tokio::test]
    async fn queue_outbound_operation_does_not_copy_local_ops_to_pin() {
        let (db, _db_dir) = temp_json_db();
        let (state, _state_dir) = make_state(db);
        state
            .supported_registries
            .lock()
            .await
            .push("pin".to_string());
        let operation = json!({
            "type": "create",
            "registration": {
                "version": 1,
                "registry": "local"
            }
        });

        queue_outbound_operation(&state, "local", operation, false)
            .await
            .expect("local operation should be ignored");

        let store = state.store.lock().await;
        assert!(store.get_queue("hyperswarm").is_empty());
        assert!(store.get_queue("pin").is_empty());
    }

    #[tokio::test]
    async fn queue_outbound_operation_does_not_copy_ephemeral_ops_to_pin() {
        let (db, _db_dir) = temp_json_db();
        let (state, _state_dir) =
            make_state_with_pin_registries(db, vec!["BTC:signet".to_string()]);
        state
            .supported_registries
            .lock()
            .await
            .push("pin".to_string());
        let operation = json!({
            "type": "create",
            "registration": {
                "version": 1,
                "registry": "BTC:signet",
                "validUntil": "2026-12-31T00:00:00Z"
            }
        });

        queue_outbound_operation(&state, "BTC:signet", operation.clone(), true)
            .await
            .expect("ephemeral operation should queue to normal registries");

        let store = state.store.lock().await;
        assert_eq!(store.get_queue("hyperswarm"), vec![operation.clone()]);
        assert_eq!(store.get_queue("BTC:signet"), vec![operation]);
        assert!(store.get_queue("pin").is_empty());
    }
}
