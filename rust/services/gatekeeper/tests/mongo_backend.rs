mod common;

use anyhow::Result;
use serde_json::{json, Value};

use common::{deterministic_vectors, spawn_mongodb};

#[tokio::test]
async fn mongo_backend_startup_persistence_and_restart() -> Result<()> {
    let Some(mongo_url) = std::env::var("ARCHON_TEST_MONGODB_URL").ok() else {
        eprintln!("skipping mongodb compatibility test; set ARCHON_TEST_MONGODB_URL");
        return Ok(());
    };

    let vectors = deterministic_vectors();
    let agent = vectors["hyperswarmAgent"]["operation"].clone();
    let did = vectors["hyperswarmAgent"]["did"].as_str().unwrap();
    let service = spawn_mongodb(&mongo_url).await?;
    let reset = service
        .admin(service.client.get(format!("{}/db/reset", service.base_url)))
        .send()
        .await?;
    assert!(reset.status().is_success());

    let response = service
        .client
        .post(format!("{}/did", service.base_url))
        .json(&agent)
        .send()
        .await?;
    assert!(response.status().is_success());

    let response = service
        .client
        .get(format!("{}/did/{}", service.base_url, did))
        .send()
        .await?;
    assert!(response.status().is_success());
    assert_eq!(response.json::<Value>().await?["didDocument"]["id"], did);
    let queued = service
        .admin(
            service
                .client
                .get(format!("{}/queue/hyperswarm", service.base_url)),
        )
        .send()
        .await?;
    assert_eq!(queued.json::<Value>().await?, json!([agent]));

    // The service process and its in-memory state are gone; startup must replay
    // the persisted candidate journal and retain the operation and queue.
    drop(service);
    let service = spawn_mongodb(&mongo_url).await?;
    let resolved = service
        .client
        .get(format!("{}/did/{did}", service.base_url))
        .send()
        .await?;
    assert!(resolved.status().is_success());
    assert_eq!(resolved.json::<Value>().await?["didDocument"]["id"], did);
    let genesis = service
        .client
        .get(format!("{}/did/{did}/genesis", service.base_url))
        .send()
        .await?;
    assert_eq!(genesis.json::<Value>().await?["didDocument"]["id"], did);
    let queued = service
        .admin(
            service
                .client
                .get(format!("{}/queue/hyperswarm", service.base_url)),
        )
        .send()
        .await?;
    assert_eq!(queued.json::<Value>().await?, json!([agent]));
    let cleared = service
        .admin(
            service
                .client
                .post(format!("{}/queue/hyperswarm/clear", service.base_url)),
        )
        .json(&json!([agent]))
        .send()
        .await?;
    assert!(cleared.status().is_success());
    let queued = service
        .admin(
            service
                .client
                .get(format!("{}/queue/hyperswarm", service.base_url)),
        )
        .send()
        .await?;
    assert_eq!(queued.json::<Value>().await?, json!([]));
    let removed = service
        .admin(
            service
                .client
                .post(format!("{}/dids/remove", service.base_url)),
        )
        .json(&json!([did]))
        .send()
        .await?;
    assert!(removed.status().is_success());
    let resolved = service
        .client
        .get(format!("{}/did/{did}", service.base_url))
        .send()
        .await?;
    assert_eq!(
        resolved.json::<Value>().await?["didResolutionMetadata"]["error"],
        "notFound"
    );

    Ok(())
}

#[tokio::test]
async fn mongo_backend_preserves_block_shape_and_reset_contract() -> Result<()> {
    let Some(mongo_url) = std::env::var("ARCHON_TEST_MONGODB_URL").ok() else {
        eprintln!("skipping mongodb compatibility test; set ARCHON_TEST_MONGODB_URL");
        return Ok(());
    };

    let service = spawn_mongodb(&mongo_url).await?;
    let block = json!({
        "hash": "mongo-test-block",
        "height": 23,
        "registry": "hyperswarm",
        "entries": ["did:cid:test-block-entry"],
        "time": "2026-04-11T00:00:00Z"
    });

    let response = service
        .admin(
            service
                .client
                .post(format!("{}/block/hyperswarm", service.base_url)),
        )
        .json(&block)
        .send()
        .await?;
    assert!(response.status().is_success());
    assert_eq!(response.json::<Value>().await?, Value::Bool(true));

    let response = service
        .client
        .get(format!("{}/block/hyperswarm/latest", service.base_url))
        .send()
        .await?;
    assert!(response.status().is_success());
    let latest = response.json::<Value>().await?;
    assert_eq!(latest["hash"], block["hash"]);
    assert_eq!(latest["height"], block["height"]);
    assert_eq!(latest["registry"], block["registry"]);
    assert_eq!(latest["entries"], block["entries"]);
    assert_eq!(latest["time"], block["time"]);

    let response = service
        .admin(service.client.get(format!("{}/db/reset", service.base_url)))
        .send()
        .await?;
    assert!(response.status().is_success());
    assert_eq!(response.json::<Value>().await?, Value::Bool(true));

    let response = service
        .client
        .get(format!("{}/block/hyperswarm/23", service.base_url))
        .send()
        .await?;
    assert!(response.status().is_success());
    let after_reset = response.json::<Value>().await?;
    assert_eq!(after_reset["hash"], block["hash"]);
    assert_eq!(after_reset["height"], block["height"]);
    assert_eq!(after_reset["registry"], block["registry"]);
    assert_eq!(after_reset["entries"], block["entries"]);
    assert_eq!(after_reset["time"], block["time"]);

    Ok(())
}

// A queue is stored as one document per operation, so it can hold more than
// MongoDB's 16 MiB document limit. A queue stored the old way, as one
// { id, ops } document, is moved into entries at startup, in order and without
// repeating an entry that a move stopped part way had already written.
#[tokio::test(flavor = "multi_thread")]
async fn mongo_backend_stores_queue_entries_and_moves_legacy_queues() -> Result<()> {
    let Some(mongo_url) = std::env::var("ARCHON_TEST_MONGODB_URL").ok() else {
        eprintln!("skipping mongodb compatibility test; set ARCHON_TEST_MONGODB_URL");
        return Ok(());
    };
    use mongodb::bson::{doc, Document};

    let op = |n: usize, data: &str| json!({ "type": "update", "data": data, "proof": { "proofValue": format!("proof-{n}") } });
    let queue = tokio::task::block_in_place(|| -> Result<_> {
        let client = mongodb::sync::Client::with_uri_str(&mongo_url)?;
        let queue = client.database("archon").collection::<Document>("queue");
        queue.delete_many(doc! {}).run()?;
        queue
            .insert_one(doc! {
                "id": "BTC:signet",
                "ops": [
                    mongodb::bson::to_bson(&op(1, ""))?,
                    mongodb::bson::to_bson(&op(2, ""))?,
                    mongodb::bson::to_bson(&op(3, ""))?,
                ],
            })
            .run()?;
        // The first entry was written by a move that stopped part way.
        queue
            .insert_one(doc! {
                "_id": "BTC:signet/0000000000",
                "registry": "BTC:signet",
                "op": mongodb::bson::to_bson(&op(1, ""))?,
            })
            .run()?;
        Ok(queue)
    })?;

    let service = spawn_mongodb(&mongo_url).await?;
    let get_queue = || async {
        let response = service
            .admin(
                service
                    .client
                    .get(format!("{}/queue/BTC:signet", service.base_url)),
            )
            .send()
            .await?;
        anyhow::Ok(response.json::<Vec<Value>>().await?)
    };
    assert_eq!(get_queue().await?, vec![op(1, ""), op(2, ""), op(3, "")]);
    let legacy = tokio::task::block_in_place(|| {
        queue
            .count_documents(doc! { "ops": { "$exists": true } })
            .run()
    })?;
    assert_eq!(legacy, 0);

    // 300 entries of 60 KB are more than a single document could hold.
    let large = "x".repeat(60_000);
    tokio::task::block_in_place(|| -> Result<()> {
        let entries = (4..304)
            .map(|n| {
                Ok(doc! {
                    "registry": "BTC:signet",
                    "op": mongodb::bson::to_bson(&op(n, &large))?,
                })
            })
            .collect::<Result<Vec<_>>>()?;
        queue.insert_many(entries).run()?;
        Ok(())
    })?;
    let queued = get_queue().await?;
    assert_eq!(queued.len(), 303);
    assert_eq!(queued[3], op(4, &large));
    assert_eq!(queued[302], op(303, &large));

    let cleared = service
        .admin(
            service
                .client
                .post(format!("{}/queue/BTC:signet/clear", service.base_url)),
        )
        // Entries are cleared by proof value, which keeps the request small.
        .json(&(1..303).map(|n| op(n, "")).collect::<Vec<_>>())
        .send()
        .await?;
    assert!(cleared.status().is_success());
    assert_eq!(get_queue().await?, vec![op(303, &large)]);

    Ok(())
}
