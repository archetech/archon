mod common;

use anyhow::Result;
use reqwest::{header, Method, StatusCode};
use serde_json::json;

use common::{spawn_ipfs, spawn_service, TestService};

// The routes that read stored bytes never send them as a type a browser
// renders as a page, and every answer they give has `nosniff` and a sandbox
// policy. The TypeScript port answers the same
// (`tests/gatekeeper/ipfs-stored-bytes.test.ts`).

const CSP: &str = "sandbox; default-src 'none'";
const PAGE: &[u8] = b"<html><script>alert(document.domain)</script></html>";

async fn store(
    service: &TestService,
    route: &str,
    content_type: &str,
    body: Vec<u8>,
) -> Result<String> {
    let response = service
        .client
        .post(format!("{}{route}", service.base_url))
        .header(header::CONTENT_TYPE, content_type)
        .body(body)
        .send()
        .await?;
    assert_eq!(response.status(), StatusCode::OK, "{route}");
    Ok(response.text().await?)
}

fn assert_protected(headers: &header::HeaderMap, what: &str) {
    assert_eq!(
        headers
            .get(header::X_CONTENT_TYPE_OPTIONS)
            .and_then(|value| value.to_str().ok()),
        Some("nosniff"),
        "{what}"
    );
    assert_eq!(
        headers
            .get(header::CONTENT_SECURITY_POLICY)
            .and_then(|value| value.to_str().ok()),
        Some(CSP),
        "{what}"
    );
}

fn content_type(headers: &header::HeaderMap) -> Option<String> {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

#[tokio::test]
async fn streams_a_type_outside_the_list_as_octet_stream() -> Result<()> {
    let ipfs = spawn_ipfs().await?;
    let temp_dir = tempfile::tempdir()?;
    let service = spawn_service("json", temp_dir, &[("ARCHON_IPFS_URL", ipfs)]).await?;
    let cid = store(
        &service,
        "/ipfs/data",
        "application/octet-stream",
        PAGE.to_vec(),
    )
    .await?;

    for (query, expected) in [
        ("?type=text/html", "application/octet-stream"),
        ("?type=image/svg%2Bxml", "application/octet-stream"),
        ("?type=application/xhtml%2Bxml", "application/octet-stream"),
        ("?type=text/xml", "application/octet-stream"),
        ("?type=text/javascript", "application/octet-stream"),
        (
            "?type=text/plain%3B%20charset%3Dutf-8",
            "application/octet-stream",
        ),
        ("", "application/octet-stream"),
        ("?type=IMAGE/PNG", "image/png"),
        ("?type=video/mp4", "video/mp4"),
    ] {
        for (method, range) in [
            (Method::GET, None),
            (Method::GET, Some("bytes=0-5")),
            (Method::HEAD, None),
        ] {
            let mut request = service.client.request(
                method.clone(),
                format!("{}/ipfs/stream/{cid}{query}", service.base_url),
            );
            if let Some(range) = range {
                request = request.header(header::RANGE, range);
            }
            let response = request.send().await?;
            let what = format!("{method} {query} {range:?}");
            assert!(response.status().is_success(), "{what}");
            assert_eq!(
                content_type(response.headers()).as_deref(),
                Some(expected),
                "{what}"
            );
            assert_protected(response.headers(), &what);
        }
    }
    Ok(())
}

#[tokio::test]
async fn protects_a_refused_range_and_a_missing_cid() -> Result<()> {
    let ipfs = spawn_ipfs().await?;
    let temp_dir = tempfile::tempdir()?;
    let service = spawn_service("json", temp_dir, &[("ARCHON_IPFS_URL", ipfs)]).await?;
    let cid = store(
        &service,
        "/ipfs/data",
        "application/octet-stream",
        PAGE.to_vec(),
    )
    .await?;

    let refused = service
        .client
        .get(format!(
            "{}/ipfs/stream/{cid}?type=text/html",
            service.base_url
        ))
        .header(header::RANGE, "bytes=1000-")
        .send()
        .await?;
    assert_eq!(refused.status(), StatusCode::RANGE_NOT_SATISFIABLE);
    assert_protected(refused.headers(), "416");

    let missing = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";
    let failed = service
        .client
        .get(format!(
            "{}/ipfs/stream/{missing}?type=text/html",
            service.base_url
        ))
        .send()
        .await?;
    assert!(!failed.status().is_success());
    assert_ne!(content_type(failed.headers()).as_deref(), Some("text/html"));
    assert_protected(failed.headers(), "missing");
    Ok(())
}

#[tokio::test]
async fn protects_every_read_of_stored_bytes() -> Result<()> {
    let ipfs = spawn_ipfs().await?;
    let temp_dir = tempfile::tempdir()?;
    let service = spawn_service("json", temp_dir, &[("ARCHON_IPFS_URL", ipfs)]).await?;
    let text = store(&service, "/ipfs/text", "text/plain", PAGE.to_vec()).await?;
    let data = store(
        &service,
        "/ipfs/data",
        "application/octet-stream",
        PAGE.to_vec(),
    )
    .await?;
    let object = store(
        &service,
        "/ipfs/json",
        "application/json",
        serde_json::to_vec(&json!({ "page": "<script>alert(1)</script>" }))?,
    )
    .await?;
    let missing = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";

    for (path, expected) in [
        (
            format!("/ipfs/text/{text}"),
            Some("text/plain; charset=utf-8"),
        ),
        (
            format!("/ipfs/data/{data}"),
            Some("application/octet-stream"),
        ),
        (format!("/ipfs/json/{object}"), Some("application/json")),
        (format!("/ipfs/text/{missing}"), None),
        (format!("/ipfs/text/{text}?limit=x"), None),
    ] {
        let response = service
            .client
            .get(format!("{}{path}", service.base_url))
            .send()
            .await?;
        if let Some(expected) = expected {
            assert_eq!(response.status(), StatusCode::OK, "{path}");
            assert_eq!(
                content_type(response.headers()).as_deref(),
                Some(expected),
                "{path}"
            );
        }
        assert_protected(response.headers(), &path);
    }
    Ok(())
}
