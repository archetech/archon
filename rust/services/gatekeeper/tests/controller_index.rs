mod common;

use anyhow::Result;
use serde_json::{json, Value};

use common::{path_buf, respawn_service, spawn_json, TestService};

// `GET /controllers/:did/assets` lists the assets a DID controls, from an
// index kept with the search index.

fn vectors() -> Value {
    serde_json::from_str(include_str!(
        "../../../../tests/gatekeeper/controller-index-vectors.json"
    ))
    .expect("controller index vectors should decode")
}

async fn admin_post(service: &TestService, path: &str, payload: Value) -> Result<Value> {
    let response = service
        .admin(service.client.post(format!("{}/{path}", service.base_url)))
        .json(&payload)
        .send()
        .await?;
    assert!(response.status().is_success(), "{path} should succeed");
    Ok(response.json::<Value>().await?)
}

async fn submit_all(service: &TestService, vectors: &Value) -> Result<()> {
    for operation in vectors["operations"].as_array().unwrap() {
        let response = service
            .client
            .post(format!("{}/did", service.base_url))
            .json(operation)
            .send()
            .await?;
        assert!(
            response.status().is_success(),
            "operation should be accepted: {}",
            response.text().await?
        );
    }
    Ok(())
}

async fn expect_vectors(service: &TestService, vectors: &Value) -> Result<()> {
    for case in vectors["requests"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let controller = case["controller"].as_str().unwrap();
        let query = case["query"].as_str().unwrap();
        let url = if query.is_empty() {
            format!("{}/controllers/{controller}/assets", service.base_url)
        } else {
            format!(
                "{}/controllers/{controller}/assets?{query}",
                service.base_url
            )
        };
        let response = service.client.get(url).send().await?;
        let status = response.status().as_u16();
        let body = response.json::<Value>().await?;
        assert_eq!(
            json!([name, status, body]),
            json!([name, case["status"], case["body"]])
        );
    }
    Ok(())
}

#[tokio::test]
async fn answers_the_shared_vectors_as_written_and_after_a_restart() -> Result<()> {
    let vectors = vectors();
    let temp_dir = tempfile::tempdir()?;
    let service = respawn_service("json", path_buf(temp_dir.path()), &[]).await?;
    submit_all(&service, &vectors).await?;
    expect_vectors(&service, &vectors).await?;

    // Requests are labelled by the route, never by the DID asked about.
    let metrics = service
        .admin(service.client.get(format!("{}/metrics", service.root_url)))
        .send()
        .await?
        .text()
        .await?;
    assert!(metrics.contains("route=\"/api/v1/controllers/:did/assets\""));
    assert!(!metrics.contains("/controllers/did:"));

    drop(service);
    let restarted = respawn_service("json", path_buf(temp_dir.path()), &[]).await?;
    expect_vectors(&restarted, &vectors).await?;
    Ok(())
}

#[tokio::test]
async fn answers_the_shared_vectors_on_a_node_that_imported_the_histories() -> Result<()> {
    let vectors = vectors();
    let source = spawn_json().await?;
    submit_all(&source, &vectors).await?;
    let exported = admin_post(&source, "dids/export", json!({})).await?;

    let target = spawn_json().await?;
    admin_post(&target, "dids/import", exported).await?;
    admin_post(&target, "events/process", json!({})).await?;
    expect_vectors(&target, &vectors).await?;
    Ok(())
}
