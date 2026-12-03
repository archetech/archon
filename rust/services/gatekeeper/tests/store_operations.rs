mod common;

use anyhow::Result;
use cid::Cid;
use multihash_codetable::{Code, MultihashDigest};
use serde_json::{json, Value};

use common::{
    create_agent_operation, create_delete_operation, create_update_operation, respawn_service,
    TestService,
};

// A Gatekeeper stores every create, update and delete it accepts in IPFS,
// under the operation's ID, on every registry.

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
