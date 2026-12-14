mod common;

use anyhow::Result;
use cid::Cid;
use multihash_codetable::{Code, MultihashDigest};
use serde_json::{json, Value};

use common::{
    create_agent_operation, create_asset_operation, create_delete_operation,
    create_update_operation, make_event, path_buf, public_jwk, respawn_service, sign_operation,
    TestService,
};

// Each exportable DID's head is the version ID of the last operation in its
// accepted history, which resolution reports as `versionId` (#1991).

fn content_cid(value: &Value) -> String {
    Cid::new_v1(
        0x0200,
        Code::Sha2_256.digest(&serde_json_canonicalizer::to_vec(value).unwrap()),
    )
    .to_string()
}

async fn create_did(service: &TestService, operation: &Value) -> Result<String> {
    let response = service
        .client
        .post(format!("{}/did", service.base_url))
        .json(operation)
        .send()
        .await?;
    assert!(response.status().is_success(), "create DID should succeed");
    Ok(response
        .json::<Value>()
        .await?
        .as_str()
        .unwrap()
        .to_string())
}

async fn resolve(service: &TestService, did: &str) -> Result<Value> {
    Ok(service
        .client
        .get(format!("{}/did/{did}", service.base_url))
        .send()
        .await?
        .json::<Value>()
        .await?)
}

async fn version_id(service: &TestService, did: &str) -> Result<String> {
    Ok(
        resolve(service, did).await?["didDocumentMetadata"]["versionId"]
            .as_str()
            .unwrap()
            .to_string(),
    )
}

async fn submit(service: &TestService, operation: &Value) -> Result<()> {
    let response = service
        .client
        .post(format!("{}/did", service.base_url))
        .json(operation)
        .send()
        .await?;
    assert!(
        response.status().is_success(),
        "operation should be accepted"
    );
    Ok(())
}

async fn update(
    service: &TestService,
    seed: u8,
    did: &str,
    created: &str,
    data: Value,
) -> Result<Value> {
    let mut doc = resolve(service, did).await?;
    doc["didDocumentData"] = data;
    let previd = doc["didDocumentMetadata"]["versionId"]
        .as_str()
        .map(str::to_string);
    let operation = create_update_operation(seed, did, previd.as_deref(), created, doc);
    submit(service, &operation).await?;
    Ok(operation)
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

async fn import(service: &TestService, events: Value) -> Result<()> {
    admin_post(service, "batch/import", events).await?;
    admin_post(service, "events/process", Value::Null).await?;
    Ok(())
}

async fn list(service: &TestService, query: &str) -> Result<(u16, Value)> {
    let response = service
        .admin(
            service
                .client
                .get(format!("{}/sync/heads?{query}", service.base_url)),
        )
        .send()
        .await?;
    let status = response.status().as_u16();
    Ok((status, response.json::<Value>().await?))
}

async fn lookup(service: &TestService, body: Value) -> Result<(u16, Value)> {
    let response = service
        .admin(
            service
                .client
                .post(format!("{}/sync/heads", service.base_url)),
        )
        .json(&body)
        .send()
        .await?;
    let status = response.status().as_u16();
    Ok((status, response.json::<Value>().await?))
}

fn pairs(page: &Value) -> Vec<(String, String)> {
    page["heads"]
        .as_array()
        .unwrap()
        .iter()
        .map(|pair| {
            (
                pair[0].as_str().unwrap().to_string(),
                pair[1].as_str().unwrap().to_string(),
            )
        })
        .collect()
}

// Every page, followed from the start as the mediator reads it.
async fn all_heads(service: &TestService, limit: Option<usize>) -> Result<Vec<(String, String)>> {
    let mut heads = Vec::new();
    let mut after: Option<String> = None;
    loop {
        let mut query = Vec::new();
        if let Some(after) = &after {
            query.push(format!("after={after}"));
        }
        if let Some(limit) = limit {
            query.push(format!("limit={limit}"));
        }
        let (status, page) = list(service, &query.join("&")).await?;
        assert_eq!(status, 200);
        heads.extend(pairs(&page));
        match page.get("next").and_then(Value::as_str) {
            Some(next) => after = Some(next.to_string()),
            None => return Ok(heads),
        }
    }
}

// The heads are exactly the DIDs given, in ascending order, each with
// resolution's versionId.
async fn expect_heads(service: &TestService, exportable: &[&str]) -> Result<Vec<(String, String)>> {
    let heads = all_heads(service, None).await?;
    let mut expected: Vec<String> = exportable.iter().map(ToString::to_string).collect();
    expected.sort();
    assert_eq!(
        heads.iter().map(|(did, _)| did.clone()).collect::<Vec<_>>(),
        expected
    );
    for (did, head) in &heads {
        assert_eq!(head, &version_id(service, did).await?, "{did}");
    }
    Ok(heads)
}

fn head_of<'a>(heads: &'a [(String, String)], did: &str) -> Option<&'a str> {
    heads
        .iter()
        .find(|(each, _)| each == did)
        .map(|(_, head)| head.as_str())
}

#[tokio::test]
async fn heads_follow_creates_updates_and_registry_changes() -> Result<()> {
    let temp_dir = tempfile::tempdir()?;
    let service = respawn_service("json", path_buf(temp_dir.path()), &[]).await?;

    assert_eq!(list(&service, "").await?, (200, json!({ "heads": [] })));

    let first = create_did(
        &service,
        &create_agent_operation(41, "2026-04-11T12:00:00Z", "hyperswarm"),
    )
    .await?;
    let second = create_did(
        &service,
        &create_agent_operation(42, "2026-04-11T12:01:00Z", "hyperswarm"),
    )
    .await?;
    let local = create_did(
        &service,
        &create_agent_operation(43, "2026-04-11T12:02:00Z", "local"),
    )
    .await?;
    update(
        &service,
        41,
        &first,
        "2026-04-11T12:03:00Z",
        json!({ "n": 1 }),
    )
    .await?;
    update(
        &service,
        41,
        &first,
        "2026-04-11T12:04:00Z",
        json!({ "n": 2 }),
    )
    .await?;

    expect_heads(&service, &[&first, &second]).await?;
    assert_eq!(
        lookup(&service, json!({ "dids": [local] })).await?,
        (200, json!({ "heads": [] }))
    );

    // An update that leaves `local` makes the DID exportable.
    let mut doc = resolve(&service, &local).await?;
    doc["didDocumentRegistration"]["registry"] = json!("hyperswarm");
    let previd = doc["didDocumentMetadata"]["versionId"]
        .as_str()
        .map(str::to_string);
    submit(
        &service,
        &create_update_operation(43, &local, previd.as_deref(), "2026-04-11T12:05:00Z", doc),
    )
    .await?;
    expect_heads(&service, &[&first, &second, &local]).await?;
    Ok(())
}

#[tokio::test]
async fn heads_follow_the_preferred_sibling() -> Result<()> {
    let temp_dir = tempfile::tempdir()?;
    let service = respawn_service("json", path_buf(temp_dir.path()), &[]).await?;
    let did = create_did(
        &service,
        &create_agent_operation(44, "2026-04-11T12:00:00Z", "hyperswarm"),
    )
    .await?;
    let genesis = resolve(&service, &did).await?;
    let previd = genesis["didDocumentMetadata"]["versionId"]
        .as_str()
        .unwrap()
        .to_string();

    let mut siblings: Vec<(String, Value)> = (0..3)
        .map(|i| {
            let mut doc = genesis.clone();
            doc["didDocumentData"] = json!({ "sibling": i });
            let operation = create_update_operation(
                44,
                &did,
                Some(&previd),
                &format!("2026-04-11T12:0{}:00Z", i + 1),
                doc,
            );
            (content_cid(&operation), operation)
        })
        .collect();
    // Delivered with the least preferred first, so the head is replaced.
    siblings.sort_by(|a, b| b.0.cmp(&a.0));
    for (i, (_, operation)) in siblings.iter().enumerate() {
        let time = operation["proof"]["created"].as_str().unwrap();
        import(
            &service,
            json!([make_event(
                "hyperswarm",
                time,
                &[i as u64],
                operation.clone()
            )]),
        )
        .await?;
    }

    let heads = expect_heads(&service, &[&did]).await?;
    let preferred = siblings.iter().map(|(cid, _)| cid.clone()).min().unwrap();
    assert_eq!(head_of(&heads, &did), Some(preferred.as_str()));
    Ok(())
}

#[tokio::test]
async fn heads_are_rebuilt_at_restart_and_follow_a_late_predecessor() -> Result<()> {
    let temp_dir = tempfile::tempdir()?;
    let data_dir = path_buf(temp_dir.path());
    let service = respawn_service("json", &data_dir, &[]).await?;
    let create = create_agent_operation(45, "2026-04-11T12:00:00Z", "hyperswarm");
    let did = create_did(&service, &create).await?;
    let updated = update(
        &service,
        45,
        &did,
        "2026-04-11T12:01:00Z",
        json!({ "n": 1 }),
    )
    .await?;
    let expected = expect_heads(&service, &[&did]).await?;

    // The update reaches a peer before the create it follows.
    let peer_dir = tempfile::tempdir()?;
    let peer = respawn_service("json", path_buf(peer_dir.path()), &[]).await?;
    import(
        &peer,
        json!([make_event(
            "hyperswarm",
            "2026-04-11T12:01:00Z",
            &[1],
            updated
        )]),
    )
    .await?;
    assert_eq!(list(&peer, "").await?, (200, json!({ "heads": [] })));
    import(
        &peer,
        json!([make_event(
            "hyperswarm",
            "2026-04-11T12:00:00Z",
            &[0],
            create
        )]),
    )
    .await?;
    assert_eq!(expect_heads(&peer, &[&did]).await?, expected);
    drop(peer);

    drop(service);
    let service = respawn_service("json", &data_dir, &[]).await?;
    assert_eq!(expect_heads(&service, &[&did]).await?, expected);
    Ok(())
}

#[tokio::test]
async fn heads_follow_deletion_removal_and_garbage_collection() -> Result<()> {
    let temp_dir = tempfile::tempdir()?;
    let service = respawn_service("json", path_buf(temp_dir.path()), &[]).await?;
    let deleted = create_did(
        &service,
        &create_agent_operation(46, "2026-04-11T12:00:00Z", "hyperswarm"),
    )
    .await?;
    let removed = create_did(
        &service,
        &create_agent_operation(47, "2026-04-11T12:01:00Z", "hyperswarm"),
    )
    .await?;
    let kept = create_did(
        &service,
        &create_agent_operation(48, "2026-04-11T12:02:00Z", "hyperswarm"),
    )
    .await?;

    // An agent that expires a moment from now.
    let created = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let valid_until = (chrono::Utc::now() + chrono::Duration::milliseconds(500))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let expiring = json!({
        "type": "create",
        "created": created,
        "registration": { "version": 1, "type": "agent", "registry": "hyperswarm", "validUntil": valid_until },
        "publicJwk": public_jwk(49)
    });
    let expiring = create_did(&service, &sign_operation(49, &expiring, "#key-1", &created)).await?;
    expect_heads(&service, &[&deleted, &removed, &kept, &expiring]).await?;

    let previd = version_id(&service, &deleted).await?;
    submit(
        &service,
        &create_delete_operation(46, &deleted, &previd, "2026-04-11T12:03:00Z"),
    )
    .await?;
    admin_post(&service, "dids/remove", json!([removed])).await?;
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    let verified = service
        .admin(
            service
                .client
                .get(format!("{}/db/verify", service.base_url)),
        )
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(verified["expired"], json!(1));

    let heads = expect_heads(&service, &[&deleted, &kept]).await?;
    assert_ne!(head_of(&heads, &deleted), Some(previd.as_str()));
    assert_eq!(
        resolve(&service, &deleted).await?["didDocumentMetadata"]["deactivated"],
        json!(true)
    );
    Ok(())
}

#[tokio::test]
async fn a_restamped_receipt_changes_no_head() -> Result<()> {
    let temp_dir = tempfile::tempdir()?;
    let service = respawn_service("json", path_buf(temp_dir.path()), &[]).await?;
    let create = create_agent_operation(50, "2026-04-11T12:00:00Z", "hyperswarm");
    let did = create_did(&service, &create).await?;
    let updated = update(
        &service,
        50,
        &did,
        "2026-04-11T12:01:00Z",
        json!({ "n": 1 }),
    )
    .await?;
    let before = all_heads(&service, None).await?;

    // The same operations again, with new receipt times and ordinals.
    import(
        &service,
        json!([
            make_event("hyperswarm", "2026-04-12T00:00:00Z", &[100], create),
            make_event("hyperswarm", "2026-04-12T00:00:01Z", &[101], updated),
        ]),
    )
    .await?;
    assert_eq!(all_heads(&service, None).await?, before);
    expect_heads(&service, &[&did]).await?;
    Ok(())
}

#[tokio::test]
async fn heads_page_through_every_did_once_in_ascending_order() -> Result<()> {
    let temp_dir = tempfile::tempdir()?;
    let service = respawn_service("json", path_buf(temp_dir.path()), &[]).await?;
    let mut dids = Vec::new();
    for seed in 51..58u8 {
        dids.push(
            create_did(
                &service,
                &create_agent_operation(seed, &format!("2026-04-11T12:{seed}:00Z"), "hyperswarm"),
            )
            .await?,
        );
    }
    dids.sort();

    for limit in [1, 2, 3, 7, 8] {
        let listed: Vec<String> = all_heads(&service, Some(limit))
            .await?
            .into_iter()
            .map(|(did, _)| did)
            .collect();
        assert_eq!(listed, dids, "limit {limit}");
    }

    let names = |page: &Value| {
        pairs(page)
            .into_iter()
            .map(|(did, _)| did)
            .collect::<Vec<_>>()
    };
    let (_, first) = list(&service, "limit=3").await?;
    assert_eq!(first["next"], json!(dids[2]));
    assert_eq!(
        names(&list(&service, &format!("after={}", dids[2])).await?.1),
        dids[3..]
    );
    // A DID between two listed ones, or past the last, starts at the next one.
    assert_eq!(
        names(&list(&service, &format!("after={}0", dids[2])).await?.1),
        dids[3..]
    );
    assert_eq!(
        list(&service, &format!("after={}0", dids[6])).await?,
        (200, json!({ "heads": [] }))
    );
    // A cursor with another prefix comes before or after every DID listed.
    assert_eq!(names(&list(&service, "after=did:a:zzz").await?.1), dids);
    assert_eq!(
        list(&service, "after=did:other:aaa").await?,
        (200, json!({ "heads": [] }))
    );
    assert!(list(&service, "limit=7").await?.1.get("next").is_none());
    assert_eq!(names(&list(&service, "limit=1000000").await?.1), dids);
    Ok(())
}

#[tokio::test]
async fn heads_require_the_admin_key_and_reject_invalid_parameters() -> Result<()> {
    let temp_dir = tempfile::tempdir()?;
    let service = respawn_service("json", path_buf(temp_dir.path()), &[]).await?;

    let status = service
        .client
        .get(format!("{}/sync/heads", service.base_url))
        .send()
        .await?
        .status();
    assert_eq!(status.as_u16(), 401);
    let status = service
        .client
        .post(format!("{}/sync/heads", service.base_url))
        .json(&json!({ "dids": [] }))
        .send()
        .await?
        .status();
    assert_eq!(status.as_u16(), 401);

    for (query, field) in [
        ("limit=0", "limit"),
        ("limit=1e1", "limit"),
        ("limit=ten", "limit"),
        ("limit=1&limit=2", "limit"),
        ("limit=9007199254740992", "limit"),
        ("after=", "after"),
        ("after=a&after=b", "after"),
        ("after=&limit=0", "after"),
    ] {
        assert_eq!(
            list(&service, query).await?,
            (
                400,
                json!({ "error": format!("Invalid parameter: {field}") })
            ),
            "{query}"
        );
    }

    let too_many = vec!["did:cid:x"; 10_001];
    for body in [
        json!({}),
        json!({ "dids": "did:cid:x" }),
        json!({ "dids": [1] }),
        json!({ "dids": too_many }),
    ] {
        assert_eq!(
            lookup(&service, body).await?,
            (400, json!({ "error": "Invalid parameter: dids" }))
        );
    }
    let most = vec!["did:cid:x"; 10_000];
    assert_eq!(
        lookup(&service, json!({ "dids": most })).await?,
        (200, json!({ "heads": [] }))
    );
    Ok(())
}

#[tokio::test]
async fn lookup_returns_only_the_dids_asked_for_once_each() -> Result<()> {
    let temp_dir = tempfile::tempdir()?;
    let service = respawn_service("json", path_buf(temp_dir.path()), &[]).await?;
    let first = create_did(
        &service,
        &create_agent_operation(58, "2026-04-11T12:00:00Z", "hyperswarm"),
    )
    .await?;
    let second = create_did(
        &service,
        &create_agent_operation(59, "2026-04-11T12:01:00Z", "hyperswarm"),
    )
    .await?;
    let local = create_did(
        &service,
        &create_agent_operation(60, "2026-04-11T12:02:00Z", "local"),
    )
    .await?;
    let asset = create_did(
        &service,
        &create_asset_operation(
            58,
            &first,
            "2026-04-11T12:03:00Z",
            "hyperswarm",
            json!({ "n": 1 }),
        ),
    )
    .await?;
    let heads = all_heads(&service, None).await?;
    let pair = |did: &str| json!([did, head_of(&heads, did).unwrap()]);

    assert_eq!(
        lookup(
            &service,
            json!({ "dids": [second, local, "did:cid:missing", second] })
        )
        .await?,
        (200, json!({ "heads": [pair(&second)] }))
    );
    assert_eq!(
        lookup(&service, json!({ "dids": [asset, first] })).await?,
        (200, json!({ "heads": [pair(&asset), pair(&first)] }))
    );
    assert_eq!(
        lookup(&service, json!({ "dids": [] })).await?,
        (200, json!({ "heads": [] }))
    );
    // Only the DID as this node names it, not another prefix with the same suffix.
    assert_eq!(
        lookup(
            &service,
            json!({ "dids": [first.replace("did:cid:", "did:other:")] })
        )
        .await?,
        (200, json!({ "heads": [] }))
    );
    Ok(())
}
