mod common;

use anyhow::Result;
use serde_json::{json, Value};

use common::{
    create_agent_operation, create_delete_operation, create_update_operation, make_event,
    spawn_json, TestService,
};

// `GET /versions/:versionId` answers what `GET /did/:did?versionId=` answers for
// the DID that the operation with that CID targets (#1962).

async fn get(service: &TestService, path: &str) -> Result<(u16, Value)> {
    let response = service
        .client
        .get(format!("{}/{path}", service.base_url))
        .send()
        .await?;
    let status = response.status().as_u16();
    Ok((status, response.json::<Value>().await?))
}

async fn post(service: &TestService, path: &str, body: Value) -> Result<Value> {
    let response = service
        .admin(service.client.post(format!("{}/{path}", service.base_url)))
        .json(&body)
        .send()
        .await?;
    assert!(response.status().is_success(), "{path}");
    Ok(response.json::<Value>().await?)
}

async fn version_id(service: &TestService, did: &str, sequence: usize) -> Result<String> {
    let (_, doc) = get(service, &format!("did/{did}?versionSequence={sequence}")).await?;
    Ok(doc["didDocumentMetadata"]["versionId"]
        .as_str()
        .unwrap_or_default()
        .to_string())
}

// A resolution without the time it was made, which is all two reads of the
// same version can differ in.
fn without_retrieved(mut doc: Value) -> Value {
    if let Some(metadata) = doc
        .get_mut("didResolutionMetadata")
        .and_then(Value::as_object_mut)
    {
        metadata.remove("retrieved");
    }
    doc
}

// Both reads of one version, which must agree in status and body.
async fn read_both_ways(service: &TestService, did: &str, version_id: &str) -> Result<Value> {
    let (status, by_id) = get(service, &format!("versions/{version_id}")).await?;
    let (did_status, by_did) = get(service, &format!("did/{did}?versionId={version_id}")).await?;
    assert_eq!(status, did_status, "{version_id}");
    assert_eq!(
        without_retrieved(by_id.clone()),
        without_retrieved(by_did),
        "{version_id}"
    );
    Ok(by_id)
}

fn not_found() -> Value {
    json!({ "didResolutionMetadata": { "error": "notFound" }, "didDocument": {}, "didDocumentMetadata": {} })
}

#[tokio::test]
async fn reads_every_version_of_a_deleted_did_as_the_did_read_does() -> Result<()> {
    let service = spawn_json().await?;
    let did = post(
        &service,
        "did",
        create_agent_operation(61, "2026-05-01T12:00:00Z", "local"),
    )
    .await?
    .as_str()
    .unwrap()
    .to_string();
    let first = version_id(&service, &did, 1).await?;
    let update = create_update_operation(
        61,
        &did,
        Some(first.as_str()),
        "2026-05-01T12:01:00Z",
        json!({ "didDocumentData": { "n": 1 } }),
    );
    post(&service, "did", update).await?;
    let second = version_id(&service, &did, 2).await?;
    post(
        &service,
        "did",
        create_delete_operation(61, &did, &second, "2026-05-01T12:02:00Z"),
    )
    .await?;
    let third = version_id(&service, &did, 3).await?;

    for (sequence, id) in [(1, &first), (2, &second), (3, &third)] {
        let doc = read_both_ways(&service, &did, id).await?;
        assert_eq!(doc["didDocument"]["id"], json!(did));
        assert_eq!(doc["didDocumentMetadata"]["versionId"], json!(id));
        assert_eq!(
            doc["didDocumentMetadata"]["versionSequence"],
            json!(sequence.to_string())
        );
    }
    let (_, last) = get(&service, &format!("versions/{third}")).await?;
    assert_eq!(last["didDocumentMetadata"]["deactivated"], json!(true));
    Ok(())
}

#[tokio::test]
async fn answers_not_found_for_a_stored_update_the_history_did_not_accept() -> Result<()> {
    let mut displaced_seen = false;

    // Whichever of the two siblings has the smaller CID is preferred. Sent in
    // both orders, one order has the other sibling accepted first and then
    // displaced, which leaves it in the operation store.
    for reverse in [false, true] {
        let service = spawn_json().await?;
        let did = post(
            &service,
            "did",
            create_agent_operation(62, "2026-05-01T12:00:00Z", "local"),
        )
        .await?
        .as_str()
        .unwrap()
        .to_string();
        let genesis = version_id(&service, &did, 1).await?;
        let mut siblings: Vec<Value> = [1, 2]
            .iter()
            .map(|n| {
                create_update_operation(
                    62,
                    &did,
                    Some(genesis.as_str()),
                    &format!("2026-05-01T12:0{n}:00Z"),
                    json!({ "didDocumentData": { "sibling": n } }),
                )
            })
            .collect();
        if reverse {
            siblings.reverse();
        }

        let mut accepted = Vec::new();
        for (index, operation) in siblings.into_iter().enumerate() {
            let time = operation["proof"]["created"].as_str().unwrap().to_string();
            post(
                &service,
                "batch/import",
                json!([make_event("local", &time, &[index as u64 + 1, 0], operation)]),
            )
            .await?;
            post(&service, "events/process", json!({})).await?;
            accepted.push(version_id(&service, &did, 2).await?);
        }

        if accepted[0] != accepted[1] {
            displaced_seen = true;
            let displaced = &accepted[0];
            assert_eq!(read_both_ways(&service, &did, displaced).await?, not_found());
            let doc = read_both_ways(&service, &did, &accepted[1]).await?;
            assert_eq!(doc["didDocumentMetadata"]["versionSequence"], json!("2"));
        }
    }

    assert!(displaced_seen, "one order must displace an accepted sibling");
    Ok(())
}

#[tokio::test]
async fn answers_not_found_for_no_operation_and_refuses_other_options() -> Result<()> {
    let service = spawn_json().await?;
    let did = post(
        &service,
        "did",
        create_agent_operation(63, "2026-05-01T12:00:00Z", "local"),
    )
    .await?
    .as_str()
    .unwrap()
    .to_string();
    let first = version_id(&service, &did, 1).await?;

    // A CID of content that is no stored operation.
    let unknown = "bagaaiera6cyghanm3yabhwhsgo4ywxihrvahzkjvakvhxhplxz2dqn6oajtq";
    assert_eq!(read_both_ways(&service, &did, unknown).await?, not_found());

    for value in ["not-a-cid", "bafkreinosuchoperation", "a%2F..%2Fb"] {
        assert_eq!(
            get(&service, &format!("versions/{value}")).await?,
            (200, not_found()),
            "{value}"
        );
    }

    for query in [
        "versionTime=2026-01-01T00:00:00Z",
        "versionSequence=1",
        "versionId=x",
        "confirm=true",
        "verify=false",
        "versionSequence=",
    ] {
        assert_eq!(
            get(&service, &format!("versions/{first}?{query}")).await?,
            (
                200,
                json!({ "didResolutionMetadata": { "error": "invalidOptions" }, "didDocument": {}, "didDocumentMetadata": {} })
            ),
            "{query}"
        );
    }
    Ok(())
}
