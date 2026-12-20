mod common;

use anyhow::Result;
use serde_json::{json, Value};

use common::{create_agent_operation, create_update_operation, deterministic_vectors, spawn_json, ADMIN_KEY};

#[tokio::test]
async fn http_contract_covers_ready_version_status_admin_and_metrics() -> Result<()> {
    let vectors = deterministic_vectors();
    let local_agent = vectors["localAgent"]["operation"].clone();
    let did = vectors["localAgent"]["did"].as_str().unwrap();

    let service = spawn_json().await?;

    let response = service
        .client
        .get(format!("{}/ready", service.base_url))
        .send()
        .await?;
    assert!(response.status().is_success());
    assert_eq!(response.json::<Value>().await?, Value::Bool(true));

    let response = service
        .client
        .get(format!("{}/version", service.base_url))
        .send()
        .await?;
    assert!(response.status().is_success());
    let version = response.json::<Value>().await?;
    assert!(version["version"].is_string());
    assert!(version["commit"].is_string());

    let response = service
        .client
        .get(format!("{}/registries", service.base_url))
        .send()
        .await?;
    assert!(response.status().is_success());
    let registries = response.json::<Value>().await?;
    assert!(registries
        .as_array()
        .unwrap()
        .iter()
        .any(|value| value == "local"));

    let response = service
        .client
        .post(format!("{}/dids", service.base_url))
        .send()
        .await?;
    assert!(response.status().is_success());
    assert!(response.json::<Value>().await?.as_array().is_some());

    let response = service
        .client
        .get(format!("{}/api/nope", service.root_url))
        .send()
        .await?;
    assert_eq!(response.status(), reqwest::StatusCode::NOT_FOUND);
    assert_eq!(
        response.json::<Value>().await?["message"],
        "Endpoint not found"
    );

    let response = service
        .client
        .get(format!("{}/db/verify", service.base_url))
        .send()
        .await?;
    assert_eq!(response.status(), reqwest::StatusCode::UNAUTHORIZED);
    assert_eq!(
        response.json::<Value>().await?["error"],
        "Unauthorized — send a valid admin API key in the X-Archon-Admin-Key header"
    );

    let response = service
        .client
        .post(format!("{}/did", service.base_url))
        .json(&local_agent)
        .send()
        .await?;
    assert!(response.status().is_success());

    let response = service
        .client
        .get(format!("{}/did/{}?confirm=true", service.base_url, did))
        .send()
        .await?;
    assert!(response.status().is_success());
    let doc = response.json::<Value>().await?;
    assert_eq!(doc["didDocument"]["id"], did);
    assert_eq!(doc["didDocumentMetadata"]["confirmed"], true);

    let response = service
        .admin(
            service
                .client
                .get(format!("{}/queue/hyperswarm", service.base_url)),
        )
        .send()
        .await?;
    assert!(response.status().is_success());

    // Paths that are no route, each answered 404: under the API, under the
    // conformant surface, and under neither.
    for path in [
        "/api/v1/made-up-1",
        "/api/made-up-2",
        "/1.0/identifiers/made-up-3/and/more",
        "/made-up-4",
    ] {
        let response = service
            .client
            .get(format!("{}{path}", service.root_url))
            .send()
            .await?;
        assert_eq!(response.status().as_u16(), 404, "{path}");
    }

    let response = service
        .client
        .get(format!("{}/metrics", service.root_url))
        .header("x-archon-admin-key", ADMIN_KEY)
        .send()
        .await?;
    assert!(response.status().is_success());
    let metrics = response.text().await?;
    assert!(metrics.contains("route=\"/api/v1/did/:did\""));
    assert!(metrics.contains("route=\"/api/v1/queue/:registry\""));
    // A path is a caller's to choose, so none of them is a label (#1697).
    assert!(metrics.contains("route=\"/:unrouted\""));
    assert!(!metrics.contains("made-up"));

    Ok(())
}

#[tokio::test]
async fn metrics_require_the_admin_key() -> Result<()> {
    let service = spawn_json().await?;
    let url = format!("{}/metrics", service.root_url);

    let response = service.client.get(&url).send().await?;
    assert_eq!(response.status().as_u16(), 401);
    assert!(!response.text().await?.contains("gatekeeper_dids_total"));

    let response = service
        .client
        .get(&url)
        .header("x-archon-admin-key", "wrong-admin-key")
        .send()
        .await?;
    assert_eq!(response.status().as_u16(), 401);
    assert!(!response.text().await?.contains("gatekeeper_dids_total"));

    let response = service
        .client
        .get(&url)
        .header("x-archon-admin-key", ADMIN_KEY)
        .send()
        .await?;
    assert_eq!(response.status().as_u16(), 200);
    assert!(response.text().await?.contains("gatekeeper_dids_total"));

    Ok(())
}

#[tokio::test]
async fn universal_resolver_surface_returns_fixture_stable_did_resolution_result() -> Result<()> {
    let service = spawn_json().await?;
    let create = create_agent_operation(21, "2026-04-11T12:03:00.495Z", "local");

    let response = service
        .client
        .post(format!("{}/did", service.base_url))
        .json(&create)
        .send()
        .await?;
    assert!(response.status().is_success());
    let did = response
        .json::<Value>()
        .await?
        .as_str()
        .unwrap()
        .to_string();

    let response = service
        .client
        .get(format!("{}/did/{did}", service.base_url))
        .send()
        .await?;
    assert!(response.status().is_success());
    let mut latest_doc = response.json::<Value>().await?;
    let version_id = latest_doc["didDocumentMetadata"]["versionId"]
        .as_str()
        .unwrap()
        .to_string();
    latest_doc["didDocumentData"] = json!({ "hello": "world" });
    let update = create_update_operation(
        21,
        &did,
        Some(&version_id),
        "2026-05-28T16:47:27.000Z",
        latest_doc,
    );
    let response = service
        .client
        .post(format!("{}/did", service.base_url))
        .json(&update)
        .send()
        .await?;
    assert!(response.status().is_success());

    let response = service
        .client
        .get(format!("{}/1.0/identifiers/{did}", service.root_url))
        .header("accept", "application/did+ld+json")
        .send()
        .await?;
    assert!(response.status().is_success());
    assert_eq!(
        response
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok()),
        Some("application/did+ld+json")
    );
    assert_eq!(
        response
            .headers()
            .get("vary")
            .and_then(|value| value.to_str().ok()),
        Some("Accept")
    );
    let doc = response.json::<Value>().await?;
    let object = doc.as_object().unwrap();
    assert_eq!(object.len(), 3);
    assert_eq!(doc["didDocument"]["id"], did);
    assert_eq!(
        doc["didResolutionMetadata"]["contentType"],
        "application/did+ld+json"
    );
    assert!(doc["didResolutionMetadata"].get("retrieved").is_none());
    assert!(doc["didDocumentMetadata"].get("confirmed").is_none());
    assert!(doc["didDocumentMetadata"].get("timestamp").is_none());
    assert_eq!(
        doc["didDocumentMetadata"]["created"],
        "2026-04-11T12:03:00Z"
    );
    assert_eq!(
        doc["didDocumentMetadata"]["updated"],
        "2026-05-28T16:47:27Z"
    );
    assert!(doc.get("didDocumentData").is_none());
    assert!(doc.get("didDocumentRegistration").is_none());

    let response = service
        .client
        .get(format!(
            "{}/1.0/identifiers/{did}/registration",
            service.root_url
        ))
        .send()
        .await?;
    assert!(response.status().is_success());
    let registration = response.json::<Value>().await?;
    assert_eq!(registration["version"], 1);
    assert_eq!(registration["type"], "agent");
    assert_eq!(registration["registry"], "local");
    assert_eq!(registration["confirmed"], true);
    assert!(registration.get("timestamp").is_none());

    let response = service
        .client
        .get(format!(
            "{}/1.0/identifiers/{did}?versionSequence=1",
            service.root_url
        ))
        .send()
        .await?;
    assert!(response.status().is_success());
    let historical = response.json::<Value>().await?;
    assert_eq!(
        historical["didDocumentMetadata"]["created"],
        "2026-04-11T12:03:00Z"
    );
    assert!(historical["didDocumentMetadata"].get("updated").is_none());

    // versionId selects one operation on both surfaces: the verified conformant
    // resolver and the internal /did resolver.
    for (url, verified) in [
        (format!("{}/1.0/identifiers/{did}", service.root_url), true),
        (format!("{}/did/{did}", service.base_url), false),
    ] {
        let response = service
            .client
            .get(format!("{url}?versionId={version_id}"))
            .send()
            .await?;
        assert!(response.status().is_success());
        let by_id = response.json::<Value>().await?;
        assert_eq!(by_id["didDocumentMetadata"]["versionSequence"], "1");
        assert_eq!(
            by_id["didDocumentMetadata"]["versionId"],
            version_id.as_str()
        );

        let response = service
            .client
            .get(format!("{url}?versionId=bafkreinosuchoperation"))
            .send()
            .await?;
        if verified {
            assert_eq!(response.status().as_u16(), 404);
        }
        let unknown = response.json::<Value>().await?;
        assert_eq!(unknown["didResolutionMetadata"]["error"], "notFound");

        let response = service
            .client
            .get(format!("{url}?versionId={version_id}&versionSequence=1"))
            .send()
            .await?;
        if verified {
            assert_eq!(response.status().as_u16(), 400);
        }
        let conflict = response.json::<Value>().await?;
        assert_eq!(conflict["didResolutionMetadata"]["error"], "invalidOptions");
    }

    let response = service
        .client
        .get(format!("{}/1.0/identifiers/{did}", service.root_url))
        .header("accept", "Application/DID+JSON;Q=1, application/did+ld+json;q=0.5")
        .send()
        .await?;
    assert!(response.status().is_success());
    assert_eq!(
        response
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok()),
        Some("application/did+json")
    );
    assert_eq!(
        response
            .headers()
            .get("vary")
            .and_then(|value| value.to_str().ok()),
        Some("Accept")
    );
    let doc = response.json::<Value>().await?;
    assert_eq!(
        doc["didResolutionMetadata"]["contentType"],
        "application/did+json"
    );

    // #770: did+ld+json and did+json describe a DID *document*, and this endpoint
    // answers with the resolution triple. A client that names the resolution media
    // type gets it labelled correctly; the document types stay the default because
    // Universal Resolver drivers expect them.
    let response = service
        .client
        .get(format!("{}/1.0/identifiers/{did}", service.root_url))
        .header("accept", "application/did-resolution")
        .send()
        .await?;
    assert!(response.status().is_success());
    assert_eq!(
        response
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok()),
        Some("application/did-resolution")
    );
    let doc = response.json::<Value>().await?;
    assert_eq!(doc.as_object().unwrap().len(), 3);
    assert_eq!(doc["didDocument"]["id"], did);
    // Still the DOCUMENT representation: that field describes what is inside the
    // envelope, not the envelope itself.
    assert_eq!(
        doc["didResolutionMetadata"]["contentType"],
        "application/did+ld+json"
    );

    // A wildcard satisfies the document types but must not select the envelope.
    for accept in ["*/*", "application/*"] {
        let response = service
            .client
            .get(format!("{}/1.0/identifiers/{did}", service.root_url))
            .header("accept", accept)
            .send()
            .await?;
        assert_eq!(
            response
                .headers()
                .get("content-type")
                .and_then(|value| value.to_str().ok()),
            Some("application/did+ld+json"),
            "wildcard {accept} must not select the resolution envelope"
        );
    }

    // A wildcard alongside a lower-q explicit type. Both flavors answer
    // did+ld+json: the wildcard gives every document type q=1, which beats the
    // explicitly named did+json at q=0.5. Pinned because it is what a lenient UR
    // driver sends and the two implementations must not drift on it.
    let response = service
        .client
        .get(format!("{}/1.0/identifiers/{did}", service.root_url))
        .header("accept", "*/*;q=1, application/did+json;q=0.5")
        .send()
        .await?;
    assert_eq!(
        response
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok()),
        Some("application/did+ld+json")
    );

    // q-values decide between the envelope and the document types.
    let response = service
        .client
        .get(format!("{}/1.0/identifiers/{did}", service.root_url))
        .header(
            "accept",
            "application/did-resolution;q=0.4, application/did+json;q=0.9",
        )
        .send()
        .await?;
    assert_eq!(
        response
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok()),
        Some("application/did+json")
    );

    // #770: any Accept used to be satisfied with JSON-LD and a 200, which
    // contradicted the supportedContentTypes published in the DID test suite
    // fixture. The result stays triple-shaped, as errors do on this surface.
    let response = service
        .client
        .get(format!("{}/1.0/identifiers/{did}", service.root_url))
        .header("accept", "application/xml")
        .send()
        .await?;
    assert_eq!(response.status().as_u16(), 406);
    // Accept selected this response, so a cache must key on it.
    assert_eq!(
        response
            .headers()
            .get("vary")
            .and_then(|value| value.to_str().ok()),
        Some("Accept")
    );
    let doc = response.json::<Value>().await?;
    assert_eq!(
        doc["didResolutionMetadata"]["error"],
        "representationNotSupported"
    );
    assert!(doc["didDocument"].is_null());
    assert_eq!(doc["didDocumentMetadata"].as_object().unwrap().len(), 0);

    // RFC 7231 5.3.2: the most specific matching range supplies the quality.
    // Taking the highest q across all matching ranges instead would give the
    // excluded type q=1 from the wildcard and serve exactly what the client
    // refused.
    let response = service
        .client
        .get(format!("{}/1.0/identifiers/{did}", service.root_url))
        .header(
            "accept",
            "application/did+ld+json;q=0, application/did+json;q=0.5, */*;q=1",
        )
        .send()
        .await?;
    assert!(response.status().is_success());
    assert_eq!(
        response
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok()),
        Some("application/did+json"),
        "an explicit q=0 must exclude a type even when a wildcard would allow it"
    );

    // And when q=0 excludes everything this endpoint can produce, that is a 406.
    let response = service
        .client
        .get(format!("{}/1.0/identifiers/{did}", service.root_url))
        .header(
            "accept",
            "application/did+ld+json;q=0, application/did+json;q=0, */*;q=1",
        )
        .send()
        .await?;
    assert_eq!(response.status().as_u16(), 406);
    let doc = response.json::<Value>().await?;
    assert_eq!(
        doc["didResolutionMetadata"]["error"],
        "representationNotSupported"
    );

    Ok(())
}

// Shared vectors: what resolving a signed two-version history returns for each
// kind of version option, on both resolution surfaces.
#[tokio::test]
async fn resolution_options_follow_the_shared_vectors_on_both_surfaces() -> Result<()> {
    let vector: Value = serde_json::from_str(include_str!(
        "../../../../tests/gatekeeper/resolution-option-v1-vectors.json"
    ))?;
    let did = vector["did"].as_str().unwrap();
    let service = spawn_json().await?;
    for operation in [&vector["agent"], &vector["update"]] {
        let response = service
            .client
            .post(format!("{}/did", service.base_url))
            .json(operation)
            .send()
            .await?;
        assert!(response.status().is_success());
    }

    for (surface, url) in [
        ("conformant", format!("{}/1.0/identifiers", service.root_url)),
        ("v1", format!("{}/did", service.base_url)),
    ] {
        for case in vector["cases"].as_array().unwrap() {
            let name = &case["name"];
            let query = case["query"].as_str().unwrap();
            let response = service
                .client
                .get(format!("{url}/{did}?{query}"))
                .send()
                .await?;
            let status = response.status().as_u16();
            let body = response.json::<Value>().await?;
            assert_eq!(
                body["didResolutionMetadata"]["error"], case["error"],
                "{surface} {name}"
            );
            assert_eq!(
                body["didDocumentMetadata"]["versionSequence"], case["version"],
                "{surface} {name}"
            );
            if surface == "conformant" {
                let expected = match case["error"].as_str() {
                    Some("invalidOptions") => 400,
                    Some("notFound") => 404,
                    _ => 200,
                };
                assert_eq!(status, expected, "{surface} {name}");
            }
        }

        // An invalid DID is reported before an invalid option.
        let response = service
            .client
            .get(format!("{url}/did:cid:not-a-cid?versionTime=garbage"))
            .send()
            .await?;
        let body = response.json::<Value>().await?;
        assert_eq!(body["didResolutionMetadata"]["error"], "invalidDid", "{surface}");
    }

    Ok(())
}

#[tokio::test]
async fn http_contract_matches_resolution_error_and_supported_registry_semantics() -> Result<()> {
    let service = spawn_json().await?;

    let response = service
        .client
        .get(format!("{}/did/not-a-did", service.base_url))
        .send()
        .await?;
    assert!(response.status().is_success());
    let invalid = response.json::<Value>().await?;
    assert_eq!(invalid["didResolutionMetadata"]["error"], "invalidDid");

    // A malformed CID is invalid DID syntax for this method, not a missing
    // document. This asserted notFound until the TS/Rust parity harness showed
    // the legacy /did/ surface classifying differently from both the TypeScript
    // gatekeeper and this service's own /1.0/identifiers surface.
    let malformed_did = "did:cid:bagaaieramissing";
    let response = service
        .client
        .get(format!("{}/did/{malformed_did}", service.base_url))
        .send()
        .await?;
    assert!(response.status().is_success());
    let malformed = response.json::<Value>().await?;
    assert_eq!(malformed["didResolutionMetadata"]["error"], "invalidDid");

    // A well-formed CID that simply is not stored is the notFound case.
    let missing_did = "did:cid:bafkreiawdmk6fmqc5p237vffyctazpzdgvgqfdj2i3hx2idtodxkwhyj5m";
    let response = service
        .client
        .get(format!("{}/did/{missing_did}", service.base_url))
        .send()
        .await?;
    assert!(response.status().is_success());
    let missing = response.json::<Value>().await?;
    assert_eq!(missing["didResolutionMetadata"]["error"], "notFound");

    let unsupported_create = create_agent_operation(11, "2026-04-11T12:00:00Z", "BTC:signet");
    let response = service
        .client
        .post(format!("{}/did", service.base_url))
        .json(&unsupported_create)
        .send()
        .await?;
    assert_eq!(response.status(), reqwest::StatusCode::INTERNAL_SERVER_ERROR);
    assert!(
        response
            .text()
            .await?
            .contains("Invalid operation: registry BTC:signet not supported")
    );

    let response = service
        .admin(service.client.get(format!("{}/queue/pin", service.base_url)))
        .send()
        .await?;
    assert!(response.status().is_success());

    let pin_create = create_agent_operation(12, "2026-04-11T12:00:30Z", "pin");
    let response = service
        .client
        .post(format!("{}/did", service.base_url))
        .json(&pin_create)
        .send()
        .await?;
    assert!(response.status().is_success());

    let response = service
        .admin(service.client.get(format!("{}/queue/pin", service.base_url)))
        .send()
        .await?;
    assert!(response.status().is_success());
    let queue = response.json::<Value>().await?;
    assert_eq!(queue.as_array().unwrap(), &[pin_create]);

    let create = create_agent_operation(7, "2026-04-11T12:01:00Z", "local");
    let response = service
        .client
        .post(format!("{}/did", service.base_url))
        .json(&create)
        .send()
        .await?;
    assert!(response.status().is_success());
    let did = response.json::<Value>().await?.as_str().unwrap().to_string();

    let response = service
        .client
        .get(format!("{}/did/{}", service.base_url, did))
        .send()
        .await?;
    let doc = response.json::<Value>().await?;
    let version_id = doc["didDocumentMetadata"]["versionId"]
        .as_str()
        .unwrap()
        .to_string();
    let mut next_doc = doc.clone();
    next_doc["didDocumentRegistration"] = json!({
        "version": 1,
        "type": "agent",
        "registry": "BTC:signet"
    });
    let unsupported_update = create_update_operation(
        7,
        &did,
        Some(&version_id),
        "2026-04-11T12:02:00Z",
        next_doc,
    );
    let response = service
        .client
        .post(format!("{}/did", service.base_url))
        .json(&unsupported_update)
        .send()
        .await?;
    assert_eq!(response.status(), reqwest::StatusCode::INTERNAL_SERVER_ERROR);
    assert!(
        response
            .text()
            .await?
            .contains("Invalid operation: registry BTC:signet not supported")
    );

    Ok(())
}

// The body of `POST /did` is the caller's, so the operation and registry
// labels of `did_operations_total` come only from a fixed set.
#[tokio::test]
async fn did_operation_labels_take_only_known_values() -> Result<()> {
    let service = spawn_json().await?;
    let huge = "x".repeat(1_000_000);

    let create = create_agent_operation(31, "2026-04-11T12:03:00.495Z", "local");
    let response = service
        .client
        .post(format!("{}/did", service.base_url))
        .json(&create)
        .send()
        .await?;
    assert!(response.status().is_success());

    for body in [
        json!({ "type": huge, "registration": { "registry": huge } }),
        json!({ "type": "made-up-type", "registration": { "registry": "made-up-registry" } }),
        json!({ "type": "update", "registration": { "registry": "BTC:mainnet" } }),
        json!({ "type": "delete", "registration": { "registry": "hyperswarm" } }),
        json!({ "type": 7, "registration": { "registry": ["local"] } }),
        json!({}),
    ] {
        let response = service
            .client
            .post(format!("{}/did", service.base_url))
            .json(&body)
            .send()
            .await?;
        assert!(!response.status().is_success());
    }

    let response = service
        .client
        .get(format!("{}/metrics", service.root_url))
        .header("x-archon-admin-key", ADMIN_KEY)
        .send()
        .await?;
    assert!(response.status().is_success());
    let metrics = response.text().await?;
    let mut series: Vec<&str> = metrics
        .lines()
        .filter(|line| line.starts_with("did_operations_total{"))
        .map(|line| line.rsplit_once(' ').unwrap().0)
        .collect();
    series.sort();
    assert_eq!(
        series,
        [
            "did_operations_total{operation=\"create\",registry=\"local\",status=\"success\"}",
            "did_operations_total{operation=\"delete\",registry=\"hyperswarm\",status=\"error\"}",
            "did_operations_total{operation=\"other\",registry=\"other\",status=\"error\"}",
            "did_operations_total{operation=\"update\",registry=\"other\",status=\"error\"}",
        ]
    );
    assert!(!metrics.contains("made-up"));
    assert!(metrics.len() < 1_000_000);

    Ok(())
}
