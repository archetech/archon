mod common;

use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

use anyhow::{Context, Result};
use axum::{
    body::Body, extract::Query, http::StatusCode, response::IntoResponse, routing::post, Json,
    Router,
};
use bytes::Bytes;
use cid::Cid;
use multihash_codetable::{Code, MultihashDigest};
use serde_json::json;

use common::{spawn_service, TestService};

// `GET /ipfs/stream/:cid` has no total deadline: a body that IPFS keeps
// sending is passed on whole however long it takes. Each wait for IPFS has a
// deadline instead (`ARCHON_GATEKEEPER_IPFS_TIMEOUT`): for the response
// headers, and for each part of the body. A CID whose size cannot be found
// must send its first bytes within 10 seconds, as in the TypeScript port
// (`tests/gatekeeper/ipfs-stream-deadline.test.ts`).

const PIECE: usize = 10;
const STEADY_PIECES: usize = 20;
const STEADY_GAP: Duration = Duration::from_millis(200);
const TIMEOUT_MS: u64 = 1500;

fn cid_of(name: &str) -> String {
    Cid::new_v1(0x55, Code::Sha2_256.digest(name.as_bytes())).to_string()
}

// An IPFS stand-in whose CIDs each behave one way: `steady` sends a piece
// every STEADY_GAP, for longer than TIMEOUT_MS in all; `stalled` sends one
// piece and then nothing; `silent` never sends its response headers; and
// `missing` has no size and sends its headers and then nothing.
async fn spawn_slow_ipfs() -> Result<String> {
    let app = Router::new()
        .route(
            "/files/stat",
            post(|Query(query): Query<HashMap<String, String>>| async move {
                let cid = query
                    .get("arg")
                    .map(|path| path.trim_start_matches("/ipfs/").to_string())
                    .unwrap_or_default();
                let size = if cid == cid_of("steady") {
                    PIECE * STEADY_PIECES
                } else if cid == cid_of("stalled") || cid == cid_of("silent") {
                    PIECE * 10
                } else {
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({ "Message": "not found", "Code": 0, "Type": "error" })),
                    )
                        .into_response();
                };
                Json(json!({ "Hash": cid, "Size": size, "Type": "file" })).into_response()
            }),
        )
        .route(
            "/cat",
            post(|Query(query): Query<HashMap<String, String>>| async move {
                let cid = query.get("arg").cloned().unwrap_or_default();
                if cid == cid_of("silent") {
                    std::future::pending::<()>().await;
                }
                let pieces = if cid == cid_of("steady") {
                    STEADY_PIECES
                } else if cid == cid_of("stalled") {
                    1
                } else {
                    0
                };
                let body = futures_util::stream::unfold(0usize, move |sent| async move {
                    if sent == pieces {
                        std::future::pending::<()>().await;
                    }
                    if sent > 0 {
                        tokio::time::sleep(STEADY_GAP).await;
                    }
                    Some((
                        Ok::<_, std::io::Error>(Bytes::from(vec![sent as u8; PIECE])),
                        sent + 1,
                    ))
                });
                // `steady` ends once every piece is sent.
                if cid == cid_of("steady") {
                    use futures_util::StreamExt;
                    return Body::from_stream(body.take(STEADY_PIECES)).into_response();
                }
                Body::from_stream(body).into_response()
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .context("failed to bind IPFS stand-in")?;
    let url = format!("http://{}", listener.local_addr()?);
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    Ok(url)
}

async fn service(timeout_ms: Option<u64>) -> Result<TestService> {
    let mut env = vec![("ARCHON_IPFS_URL", spawn_slow_ipfs().await?)];
    if let Some(timeout_ms) = timeout_ms {
        env.push(("ARCHON_GATEKEEPER_IPFS_TIMEOUT", timeout_ms.to_string()));
    }
    spawn_service("json", tempfile::tempdir()?, &env).await
}

struct Read {
    status: StatusCode,
    body: Result<Vec<u8>, reqwest::Error>,
    elapsed: Duration,
}

async fn read(service: &TestService, name: &str) -> Result<Read> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()?;
    let start = Instant::now();
    let response = client
        .get(format!("{}/ipfs/stream/{}", service.base_url, cid_of(name)))
        .send()
        .await?;
    let status = response.status();
    let body = response.bytes().await.map(|body| body.to_vec());
    Ok(Read {
        status,
        body,
        elapsed: start.elapsed(),
    })
}

#[tokio::test]
async fn a_steady_stream_longer_than_the_timeout_is_received_whole() -> Result<()> {
    let service = service(Some(TIMEOUT_MS)).await?;
    let read = read(&service, "steady").await?;

    assert_eq!(read.status, StatusCode::OK);
    assert!(read.elapsed > Duration::from_millis(TIMEOUT_MS));
    let expected: Vec<u8> = (0..STEADY_PIECES)
        .flat_map(|piece| vec![piece as u8; PIECE])
        .collect();
    assert_eq!(read.body?, expected);
    Ok(())
}

#[tokio::test]
async fn a_stream_that_stops_sending_is_ended() -> Result<()> {
    let service = service(Some(TIMEOUT_MS)).await?;
    let read = read(&service, "stalled").await?;

    assert_eq!(read.status, StatusCode::OK);
    assert!(read.body.is_err(), "a stalled body must not end cleanly");
    assert!(read.elapsed >= Duration::from_millis(TIMEOUT_MS));
    assert!(read.elapsed < Duration::from_secs(10), "{:?}", read.elapsed);
    Ok(())
}

#[tokio::test]
async fn response_headers_that_never_come_time_out() -> Result<()> {
    let service = service(Some(TIMEOUT_MS)).await?;
    let read = read(&service, "silent").await?;

    assert_eq!(read.status, StatusCode::BAD_GATEWAY);
    assert!(read.elapsed >= Duration::from_millis(TIMEOUT_MS));
    assert!(read.elapsed < Duration::from_secs(10), "{:?}", read.elapsed);
    Ok(())
}

#[tokio::test]
async fn a_cid_without_a_size_must_start_within_ten_seconds() -> Result<()> {
    let service = service(None).await?;
    let read = read(&service, "missing").await?;

    assert!(read.body.is_err(), "an empty body must not end cleanly");
    assert!(
        read.elapsed >= Duration::from_secs(10),
        "{:?}",
        read.elapsed
    );
    assert!(read.elapsed < Duration::from_secs(20), "{:?}", read.elapsed);
    Ok(())
}
