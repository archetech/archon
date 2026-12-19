//! Runs vectors written by tests/convergence/differential.mjs through ordinary
//! Rust Gatekeeper ingress and compares every DID with the Lean model's result.
//! Does nothing unless ARCHON_CONVERGENCE_DIFFERENTIAL names a vector file.
use serde_json::{json, Value};

use crate::store::{DbBackend, JsonDbFile};
use crate::{AppState, GatekeeperDb, JsonDb, ResolveOptions};

fn millis(time: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(time)
        .unwrap()
        .timestamp_millis()
}

async fn observe(state: &AppState, did: &str) -> Value {
    crate::history::ensure_history_ready(state).await.unwrap();
    let resolved = crate::resolve_local_doc_async(
        state,
        did,
        ResolveOptions {
            verify: true,
            ..Default::default()
        },
    )
    .await;
    let history = state.store.lock().await.get_events(did);
    let mut expected = history
        .first()
        .and_then(|event| event.operation["registration"]["registry"].as_str())
        .map(str::to_owned);
    let mut receipt_view = Vec::new();
    for (index, event) in history.iter().enumerate() {
        let matching = expected.as_deref() == Some(event.registry.as_str());
        if index > 0 && !matching {
            break;
        }
        let cutoff = if !matching {
            json!({"kind": "unconfirmed"})
        } else if crate::is_unanchored_registry(&event.registry) {
            json!({"kind": "unanchored", "registry": event.registry, "time": millis(&event.time)})
        } else {
            json!({"kind": "chain", "registry": event.registry, "ordinal": event.ordinal,
                "time": millis(&event.time), "registration": event.registration.is_some()})
        };
        receipt_view.push(json!({"operation": event.opid, "matching": matching, "cutoff": cutoff}));
        if let Some(registry) =
            event.operation["doc"]["didDocumentRegistration"]["registry"].as_str()
        {
            expected = Some(registry.to_owned());
        }
    }
    let (components, deactivated) = match resolved {
        Ok(doc) => (
            json!({"didDocument": doc["didDocument"], "didDocumentData": doc["didDocumentData"],
                "didDocumentRegistration": doc["didDocumentRegistration"]}),
            doc["didDocumentMetadata"]["deactivated"]
                .as_bool()
                .unwrap_or(false),
        ),
        Err(error) => {
            assert!(format!("{error:#}").contains("DID not found"), "{error:#}");
            (Value::Null, false)
        }
    };
    json!({
        "history": history.iter().map(|event| &event.opid).collect::<Vec<_>>(),
        "components": components,
        "deactivated": deactivated,
        "receiptView": receipt_view,
    })
}

fn json_file(path: std::path::PathBuf) -> JsonDb {
    JsonDb {
        backend: DbBackend::JsonFile { path },
        data: JsonDbFile::default(),
        redis_connection: None,
        event_index: Default::default(),
    }
}

#[tokio::test]
async fn convergence_differential_matches_lean_model() {
    let Ok(path) = std::env::var("ARCHON_CONVERGENCE_DIFFERENTIAL") else {
        return;
    };
    let vectors: Vec<Value> =
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let mut checks = 0usize;
    let mut mismatches = Vec::new();
    for vector in &vectors {
        let stages: Vec<&Value> = vector["stages"].as_array().unwrap().iter().collect();
        // Each stage alone, and all stages in sequence.
        let mut scenarios: Vec<Vec<&Value>> = stages.iter().map(|stage| vec![*stage]).collect();
        if stages.len() > 1 {
            scenarios.push(stages.clone());
        }
        let dids: Vec<&str> = std::iter::once(vector["did"].as_str().unwrap())
            .chain(
                vector["controllers"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|c| c["did"].as_str().unwrap()),
            )
            .collect();
        for scenario in scenarios {
            let names: Vec<&Value> = scenario.iter().map(|stage| &stage["name"]).collect();
            for order_index in 0..scenario[0]["orders"].as_array().unwrap().len() {
                let directory = tempfile::tempdir().unwrap();
                let file = directory.path().join("differential.json");
                let (mut state, mut state_directory) =
                    crate::tests::make_state(json_file(file.clone()));
                for entry in vector["blocks"].as_array().unwrap() {
                    state
                        .store
                        .lock()
                        .await
                        .add_block(entry["registry"].as_str().unwrap(), entry["block"].clone())
                        .unwrap();
                }
                for stage in &scenario {
                    let order = stage["orders"][order_index].as_array().unwrap();
                    for (position, index) in order.iter().enumerate() {
                        let event = vector["events"][index.as_u64().unwrap() as usize].clone();
                        let mut weak = event.clone();
                        weak.as_object_mut().unwrap().remove("registration");
                        let copies = if event.get("registration").is_some()
                            && !crate::is_unanchored_registry(event["registry"].as_str().unwrap())
                        {
                            if (position + order_index) % 2 == 1 {
                                vec![event, weak]
                            } else {
                                vec![weak, event]
                            }
                        } else {
                            vec![event]
                        };
                        for copy in copies {
                            crate::import_batch_impl(&state, &[copy]).await;
                            crate::process_events_impl(&state).await;
                        }
                    }
                    for phase in ["initial", "repeat", "restart"] {
                        if phase == "repeat" {
                            let events: Vec<_> = order
                                .iter()
                                .rev()
                                .map(|i| vector["events"][i.as_u64().unwrap() as usize].clone())
                                .collect();
                            crate::import_batch_impl(&state, &events).await;
                            crate::process_events_impl(&state).await;
                        }
                        if phase == "restart" {
                            let data =
                                serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
                            let (restarted, restarted_directory) =
                                crate::tests::make_state(JsonDb {
                                    data,
                                    ..json_file(file.clone())
                                });
                            state = restarted;
                            state_directory = restarted_directory;
                        }
                        for did in &dids {
                            let observed = observe(&state, did).await;
                            checks += 1;
                            if observed != stage["results"][*did] {
                                mismatches.push(json!({
                                    "seed": vector["seed"], "stages": names, "order": order_index,
                                    "phase": phase, "did": did, "expected": stage["results"][*did],
                                    "observed": observed,
                                }));
                            }
                        }
                    }
                }
                drop(state_directory);
            }
        }
    }
    if let Ok(report) = std::env::var("ARCHON_CONVERGENCE_DIFFERENTIAL_REPORT") {
        std::fs::write(
            report,
            json!({"checks": checks, "mismatches": mismatches}).to_string(),
        )
        .unwrap();
    }
    assert!(
        mismatches.is_empty(),
        "{} of {checks} checks differ from the Lean model; first: {:#}",
        mismatches.len(),
        mismatches[0]
    );
}
