mod common;

use anyhow::Result;
use cid::Cid;
use multihash_codetable::{Code, MultihashDigest};
use serde_json::{json, Value};

use std::sync::atomic::Ordering;

use common::{
    create_agent_operation, create_delete_operation, create_update_operation,
    create_update_operation_signed_by, make_event, respawn_service, spawn_counting_ipfs,
    TestService,
};

// A Gatekeeper stores every create, update and delete it accepts in IPFS,
// under the operation's ID, on every registry. It also stores an operation it
// receives, when the event does not already name the operation by its ID and
// the candidate journal does not hold it. The TypeScript port's
// tests/gatekeeper/store-operations.test.ts checks the same.

fn operation_id(operation: &Value) -> String {
    Cid::new_v1(
        0x0200,
        Code::Sha2_256.digest(&serde_json_canonicalizer::to_vec(operation).unwrap()),
    )
    .to_string()
}

async fn submit(service: &TestService, operation: &Value) -> Result<reqwest::Response> {
    Ok(service
        .client
        .post(format!("{}/did", service.base_url))
        .json(operation)
        .send()
        .await?)
}

async fn resolve(service: &TestService, did: &str) -> Result<Value> {
    Ok(service
        .client
        .get(format!("{}/did/{did}", service.base_url))
        .send()
        .await?
        .json()
        .await?)
}

async fn assert_stored(service: &TestService, operation: &Value) -> Result<String> {
    let opid = operation_id(operation);
    let response = service
        .client
        .get(format!("{}/ipfs/json/{opid}", service.base_url))
        .send()
        .await?;
    assert!(response.status().is_success(), "operation {opid} should be in IPFS");
    assert_eq!(&response.json::<Value>().await?, operation);
    Ok(opid)
}

#[tokio::test]
async fn accepted_create_update_and_delete_are_stored_in_ipfs_on_every_registry() -> Result<()> {
    for (seed, registry) in [(11u8, "local"), (12u8, "hyperswarm")] {
        let dir = tempfile::tempdir()?;
        let service = respawn_service("json", dir.path(), &[]).await?;

        let create = create_agent_operation(seed, "2026-04-11T12:00:00Z", registry);
        let response = submit(&service, &create).await?;
        assert!(response.status().is_success(), "create on {registry}");
        let did = response.json::<Value>().await?.as_str().unwrap().to_string();
        let create_id = assert_stored(&service, &create).await?;
        assert_eq!(did, format!("did:cid:{create_id}"));

        let update = create_update_operation(
            seed,
            &did,
            Some(create_id.as_str()),
            "2026-04-11T12:01:00Z",
            json!({ "didDocumentData": { "registry": registry } }),
        );
        assert!(submit(&service, &update).await?.status().is_success(), "update on {registry}");
        let update_id = assert_stored(&service, &update).await?;
        assert_eq!(
            resolve(&service, &did).await?["didDocumentMetadata"]["versionId"],
            update_id.as_str()
        );

        let delete = create_delete_operation(seed, &did, &update_id, "2026-04-11T12:02:00Z");
        assert!(submit(&service, &delete).await?.status().is_success(), "delete on {registry}");
        let delete_id = assert_stored(&service, &delete).await?;
        assert_eq!(
            resolve(&service, &did).await?["didDocumentMetadata"]["versionId"],
            delete_id.as_str()
        );
    }
    Ok(())
}

#[tokio::test]
async fn a_submission_fails_when_its_operation_cannot_be_stored_in_ipfs() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let create = create_agent_operation(13, "2026-04-11T12:00:00Z", "local");
    let did = format!("did:cid:{}", operation_id(&create));
    {
        let service = respawn_service("json", dir.path(), &[]).await?;
        assert!(submit(&service, &create).await?.status().is_success());
    }

    // Nothing listens on port 1, so every IPFS request fails.
    let unreachable = [("ARCHON_IPFS_URL", "http://127.0.0.1:1".to_string())];
    let service = respawn_service("json", dir.path(), &unreachable).await?;

    // A repeated create is accepted without storing anything.
    let repeated = submit(&service, &create).await?;
    assert!(repeated.status().is_success());
    assert_eq!(repeated.json::<Value>().await?, json!(did));

    let update = create_update_operation(
        13,
        &did,
        Some(operation_id(&create).as_str()),
        "2026-04-11T12:01:00Z",
        json!({ "didDocumentData": { "stored": false } }),
    );
    assert_eq!(
        submit(&service, &update).await?.status(),
        reqwest::StatusCode::INTERNAL_SERVER_ERROR
    );
    assert_eq!(
        resolve(&service, &did).await?["didDocumentMetadata"]["versionSequence"],
        "1"
    );

    let other = create_agent_operation(14, "2026-04-11T12:00:00Z", "local");
    assert_eq!(
        submit(&service, &other).await?.status(),
        reqwest::StatusCode::INTERNAL_SERVER_ERROR
    );
    assert_eq!(
        resolve(&service, &format!("did:cid:{}", operation_id(&other))).await?
            ["didResolutionMetadata"]["error"],
        "notFound"
    );
    Ok(())
}

async fn admin_post(service: &TestService, path: &str, body: &Value) -> Result<Value> {
    let response = service
        .admin(service.client.post(format!("{}{path}", service.base_url)))
        .json(body)
        .send()
        .await?;
    assert!(response.status().is_success(), "POST {path}: {}", response.status());
    Ok(response.json().await?)
}

async fn process_events(service: &TestService) -> Result<Value> {
    let response = service
        .admin(
            service
                .client
                .post(format!("{}/events/process", service.base_url)),
        )
        .send()
        .await?;
    assert!(response.status().is_success());
    Ok(response.json().await?)
}

// An event as the Hyperswarm mediator builds it: no opid.
fn gossiped(operation: &Value, receipt: u64, index: u64) -> Value {
    make_event(
        "hyperswarm",
        operation["proof"]["created"].as_str().unwrap(),
        &[receipt, index],
        operation.clone(),
    )
}

// An agent on hyperswarm and an update to it, neither submitted to any node.
fn agent_with_update(seed: u8) -> (Value, Value, String) {
    let create = create_agent_operation(seed, "2026-04-11T12:00:00Z", "hyperswarm");
    let create_id = operation_id(&create);
    let did = format!("did:cid:{create_id}");
    let update = create_update_operation(
        seed,
        &did,
        Some(create_id.as_str()),
        "2026-04-11T12:01:00Z",
        json!({ "didDocumentData": { "received": true } }),
    );
    (create, update, did)
}

#[tokio::test]
async fn gossiped_operations_are_stored_once_and_not_again_after_a_restart() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (ipfs, puts) = spawn_counting_ipfs().await?;
    let env = [("ARCHON_IPFS_URL", ipfs)];
    let (create, update, did) = agent_with_update(31);

    let service = respawn_service("json", dir.path(), &env).await?;
    let batch = json!([gossiped(&create, 1_775_000_000_000, 0), gossiped(&update, 1_775_000_000_000, 1)]);
    assert_eq!(admin_post(&service, "/batch/import", &batch).await?["queued"], 2);
    let processed = process_events(&service).await?;
    assert_eq!(processed["added"], 2);
    assert_eq!(processed["pending"], 0);
    assert_eq!(resolve(&service, &did).await?["didDocumentData"], json!({ "received": true }));
    assert_stored(&service, &create).await?;
    assert_stored(&service, &update).await?;
    assert_eq!(puts.load(Ordering::SeqCst), 2);
    drop(service);

    // Starting with the operations held writes nothing, and neither does
    // receiving them again.
    let service = respawn_service("json", dir.path(), &env).await?;
    let batch = json!([gossiped(&create, 1_775_000_001_000, 0), gossiped(&update, 1_775_000_001_000, 1)]);
    assert_eq!(admin_post(&service, "/batch/import", &batch).await?["queued"], 2);
    let processed = process_events(&service).await?;
    assert_eq!(processed["added"], 0);
    assert_eq!(processed["pending"], 0);
    assert_eq!(puts.load(Ordering::SeqCst), 2);
    Ok(())
}

#[tokio::test]
async fn an_operation_whose_event_names_it_by_its_id_is_not_stored() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (ipfs, puts) = spawn_counting_ipfs().await?;
    let service = respawn_service("json", dir.path(), &[("ARCHON_IPFS_URL", ipfs)]).await?;
    let (create, update, did) = agent_with_update(32);

    let mut events = Vec::new();
    for (index, operation) in [&create, &update].into_iter().enumerate() {
        let mut event = gossiped(operation, 1_775_000_000_000, index as u64);
        event["opid"] = Value::String(operation_id(operation));
        event["did"] = Value::String(did.clone());
        events.push(event);
    }
    assert_eq!(admin_post(&service, "/dids/import", &json!([events])).await?["queued"], 2);
    assert_eq!(process_events(&service).await?["added"], 2);
    assert_eq!(resolve(&service, &did).await?["didDocumentData"], json!({ "received": true }));
    assert_eq!(puts.load(Ordering::SeqCst), 0);
    Ok(())
}

#[tokio::test]
async fn an_operation_fetched_by_a_cid_that_is_not_its_id_is_stored_under_its_id() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (ipfs, puts) = spawn_counting_ipfs().await?;
    let service = respawn_service("json", dir.path(), &[("ARCHON_IPFS_URL", ipfs.clone())]).await?;
    let (create, _, did) = agent_with_update(33);

    // The same operation, written with whitespace, has another CID.
    let bytes = serde_json::to_vec_pretty(&create)?;
    let retrieval = Cid::new_v1(0x0200, Code::Sha2_256.digest(&bytes)).to_string();
    assert_ne!(retrieval, operation_id(&create));
    let put = service
        .client
        .post(format!("{ipfs}/block/put"))
        .multipart(reqwest::multipart::Form::new().part("file", reqwest::multipart::Part::bytes(bytes)))
        .send()
        .await?;
    assert!(put.status().is_success());

    let batch = json!({
        "cids": [retrieval],
        "metadata": { "registry": "hyperswarm", "time": "2026-04-11T12:00:00Z", "ordinal": [0] }
    });
    assert_eq!(admin_post(&service, "/batch/import/cids", &batch).await?["queued"], 1);
    assert_eq!(process_events(&service).await?["added"], 1);
    let create_id = assert_stored(&service, &create).await?;
    assert_eq!(resolve(&service, &did).await?["didDocumentMetadata"]["versionId"], create_id.as_str());
    assert_eq!(puts.load(Ordering::SeqCst), 2);
    Ok(())
}

#[tokio::test]
async fn a_received_operation_that_is_rejected_is_stored() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let service = respawn_service("json", dir.path(), &[]).await?;
    let (create, _, did) = agent_with_update(34);
    // Signed with a key the agent does not have.
    let forged = create_update_operation_signed_by(
        35,
        &did,
        &did,
        Some(operation_id(&create).as_str()),
        "2026-04-11T12:01:00Z",
        json!({ "didDocumentData": { "forged": true } }),
    );

    let batch = json!([gossiped(&create, 1_775_000_000_000, 0), gossiped(&forged, 1_775_000_000_000, 1)]);
    assert_eq!(admin_post(&service, "/batch/import", &batch).await?["queued"], 2);
    let processed = process_events(&service).await?;
    assert_eq!(processed["added"], 1);
    assert_eq!(processed["rejected"], 1);
    assert_eq!(resolve(&service, &did).await?["didDocumentMetadata"]["versionSequence"], "1");
    assert_stored(&service, &forged).await?;
    Ok(())
}

#[tokio::test]
async fn a_received_operation_that_cannot_be_stored_stays_queued() -> Result<()> {
    let dir = tempfile::tempdir()?;
    // Nothing listens on port 1, so every IPFS request fails.
    let unreachable = [("ARCHON_IPFS_URL", "http://127.0.0.1:1".to_string())];
    let service = respawn_service("json", dir.path(), &unreachable).await?;
    let (create, _, did) = agent_with_update(36);

    let batch = json!([gossiped(&create, 1_775_000_000_000, 0)]);
    assert_eq!(admin_post(&service, "/batch/import", &batch).await?["queued"], 1);
    let processed = process_events(&service).await?;
    assert_eq!(processed["added"], 0);
    assert_eq!(processed["pending"], 1);
    assert_eq!(resolve(&service, &did).await?["didResolutionMetadata"]["error"], "notFound");
    Ok(())
}

#[tokio::test]
async fn an_existing_database_that_names_an_operation_by_another_cid_stores_it_when_it_starts() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (ipfs, puts) = spawn_counting_ipfs().await?;
    let env = [("ARCHON_IPFS_URL", ipfs)];
    let create = create_agent_operation(37, "2026-04-11T12:00:00Z", "local");
    let create_id = operation_id(&create);
    let legacy_id =
        Cid::new_v1(0x0200, Code::Sha2_256.digest(&serde_json::to_vec_pretty(&create)?)).to_string();
    let mut dids = serde_json::Map::new();
    dids.insert(
        create_id.clone(),
        json!([{
            "registry": "local",
            "time": "2026-04-11T12:00:00Z",
            "ordinal": [0],
            "operation": create,
            "opid": legacy_id
        }]),
    );
    let database = json!({ "dids": dids });
    std::fs::write(dir.path().join("archon.json"), serde_json::to_vec(&database)?)?;

    let service = respawn_service("json", dir.path(), &env).await?;
    let did = format!("did:cid:{create_id}");
    assert_eq!(resolve(&service, &did).await?["didDocumentMetadata"]["versionId"], create_id.as_str());
    assert_stored(&service, &create).await?;
    assert_eq!(puts.load(Ordering::SeqCst), 1);
    drop(service);

    let service = respawn_service("json", dir.path(), &env).await?;
    assert_eq!(resolve(&service, &did).await?["didDocument"]["id"], did.as_str());
    assert_eq!(puts.load(Ordering::SeqCst), 1);
    Ok(())
}
