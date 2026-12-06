mod common;

use std::sync::{Arc, Mutex};

use anyhow::Result;
use reqwest::{header, Method, StatusCode};

use common::{spawn_recording_ipfs, spawn_service, TestService};

// `GET /ipfs/stream/:cid` serves a single range of bytes (RFC 9110), reads only
// those bytes from IPFS, and ignores a `Range` header it does not serve. The
// TypeScript port answers the same (`tests/gatekeeper/ipfs-stream-ranges.test.ts`).

struct Setup {
    service: TestService,
    cats: Arc<Mutex<Vec<String>>>,
    cid: String,
    content: Vec<u8>,
}

async fn setup() -> Result<Setup> {
    let (ipfs, cats) = spawn_recording_ipfs().await?;
    let temp_dir = tempfile::tempdir()?;
    let service = spawn_service("json", temp_dir, &[("ARCHON_IPFS_URL", ipfs)]).await?;
    let content: Vec<u8> = (0u8..100).collect();
    let response = service
        .client
        .post(format!("{}/ipfs/data", service.base_url))
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .body(content.clone())
        .send()
        .await?;
    assert_eq!(response.status(), StatusCode::OK);
    let cid = response.text().await?;
    cats.lock().unwrap().clear();
    Ok(Setup {
        service,
        cats,
        cid,
        content,
    })
}

struct Answer {
    status: StatusCode,
    headers: header::HeaderMap,
    body: Vec<u8>,
}

impl Answer {
    fn header(&self, name: header::HeaderName) -> Option<&str> {
        self.headers.get(name).and_then(|value| value.to_str().ok())
    }
}

async fn ask(
    setup: &Setup,
    method: Method,
    cid: &str,
    query: &str,
    range: Option<&str>,
) -> Result<Answer> {
    let mut request = setup.service.client.request(
        method,
        format!("{}/ipfs/stream/{cid}{query}", setup.service.base_url),
    );
    if let Some(range) = range {
        request = request.header(header::RANGE, range);
    }
    let response = request.send().await?;
    Ok(Answer {
        status: response.status(),
        headers: response.headers().clone(),
        body: response.bytes().await?.to_vec(),
    })
}

fn cats(setup: &Setup) -> Vec<String> {
    std::mem::take(&mut *setup.cats.lock().unwrap())
}

#[tokio::test]
async fn answers_a_request_without_range_with_the_whole_file() -> Result<()> {
    let setup = setup().await?;

    let answer = ask(&setup, Method::GET, &setup.cid, "", None).await?;

    assert_eq!(answer.status, StatusCode::OK);
    assert_eq!(answer.body, setup.content);
    assert_eq!(answer.header(header::ACCEPT_RANGES), Some("bytes"));
    assert_eq!(answer.header(header::CONTENT_LENGTH), Some("100"));
    assert_eq!(answer.header(header::CONTENT_RANGE), None);
    assert_eq!(
        answer.header(header::CONTENT_TYPE),
        Some("application/octet-stream")
    );
    assert_eq!(cats(&setup), vec![format!("arg={}", setup.cid)]);
    Ok(())
}

#[tokio::test]
async fn serves_a_range_and_reads_only_its_bytes() -> Result<()> {
    let setup = setup().await?;

    // Most of these start or end inside one of the pieces the stand-in sends,
    // which are IPFS_CAT_PIECE bytes long.
    for (range, first, last) in [
        ("bytes=10-19", 10usize, 19usize),
        ("bytes=6-6", 6, 6),
        ("bytes=90-", 90, 99),
        ("bytes=-5", 95, 99),
        ("bytes=-1000", 0, 99),
        ("bytes=95-1000", 95, 99),
        ("bytes=0-", 0, 99),
    ] {
        let answer = ask(&setup, Method::GET, &setup.cid, "", Some(range)).await?;

        assert_eq!(answer.status, StatusCode::PARTIAL_CONTENT, "{range}");
        assert_eq!(answer.body, setup.content[first..=last], "{range}");
        assert_eq!(
            answer.header(header::CONTENT_RANGE),
            Some(format!("bytes {first}-{last}/100").as_str()),
            "{range}"
        );
        let length = last - first + 1;
        assert_eq!(
            answer.header(header::CONTENT_LENGTH),
            Some(length.to_string().as_str()),
            "{range}"
        );
        assert_eq!(
            answer.header(header::ACCEPT_RANGES),
            Some("bytes"),
            "{range}"
        );
        assert_eq!(
            cats(&setup),
            vec![format!("arg={}&offset={first}&length={length}", setup.cid)],
            "{range}"
        );
    }
    Ok(())
}

#[tokio::test]
async fn keeps_the_type_and_file_name_on_a_range() -> Result<()> {
    let setup = setup().await?;

    let answer = ask(
        &setup,
        Method::GET,
        &setup.cid,
        "?type=video/mp4&filename=clip.mp4",
        Some("bytes=0-3"),
    )
    .await?;

    assert_eq!(answer.status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(answer.header(header::CONTENT_TYPE), Some("video/mp4"));
    assert_eq!(
        answer.header(header::CONTENT_DISPOSITION),
        Some("attachment; filename=\"clip.mp4\"")
    );
    assert_eq!(answer.body, setup.content[0..4]);
    Ok(())
}

#[tokio::test]
async fn refuses_a_range_the_file_does_not_have() -> Result<()> {
    let setup = setup().await?;

    for range in ["bytes=100-", "bytes=100-200", "bytes=-0"] {
        let answer = ask(&setup, Method::GET, &setup.cid, "", Some(range)).await?;

        assert_eq!(answer.status, StatusCode::RANGE_NOT_SATISFIABLE, "{range}");
        assert_eq!(
            answer.header(header::CONTENT_RANGE),
            Some("bytes */100"),
            "{range}"
        );
        assert_eq!(answer.header(header::CONTENT_LENGTH), Some("0"), "{range}");
        assert_eq!(
            answer.header(header::ACCEPT_RANGES),
            Some("bytes"),
            "{range}"
        );
        assert!(answer.body.is_empty(), "{range}");
        assert!(cats(&setup).is_empty(), "{range}");
    }
    Ok(())
}

#[tokio::test]
async fn ignores_a_range_it_does_not_serve() -> Result<()> {
    let setup = setup().await?;

    for range in [
        "bytes=0-1,5-6",
        "items=0-9",
        "bytes=9-0",
        "bytes=a-9",
        "bytes=-",
    ] {
        let answer = ask(&setup, Method::GET, &setup.cid, "", Some(range)).await?;

        assert_eq!(answer.status, StatusCode::OK, "{range}");
        assert_eq!(answer.body, setup.content, "{range}");
        assert_eq!(answer.header(header::CONTENT_RANGE), None, "{range}");
        assert_eq!(
            answer.header(header::CONTENT_LENGTH),
            Some("100"),
            "{range}"
        );
        assert_eq!(cats(&setup), vec![format!("arg={}", setup.cid)], "{range}");
    }
    Ok(())
}

#[tokio::test]
async fn answers_head_with_the_whole_files_headers_whatever_range_says() -> Result<()> {
    let setup = setup().await?;

    let whole = ask(&setup, Method::HEAD, &setup.cid, "", None).await?;
    assert_eq!(whole.status, StatusCode::OK);
    assert_eq!(whole.header(header::CONTENT_LENGTH), Some("100"));
    assert_eq!(whole.header(header::ACCEPT_RANGES), Some("bytes"));
    assert!(whole.body.is_empty());

    // RFC 9110 applies `Range` to GET alone.
    for range in ["bytes=10-19", "bytes=100-"] {
        let ranged = ask(&setup, Method::HEAD, &setup.cid, "", Some(range)).await?;
        assert_eq!(ranged.status, StatusCode::OK, "{range}");
        assert_eq!(
            ranged.header(header::CONTENT_LENGTH),
            Some("100"),
            "{range}"
        );
        assert_eq!(
            ranged.header(header::ACCEPT_RANGES),
            Some("bytes"),
            "{range}"
        );
        assert_eq!(ranged.header(header::CONTENT_RANGE), None, "{range}");
        assert!(ranged.body.is_empty(), "{range}");
    }

    assert!(cats(&setup).is_empty());
    Ok(())
}

#[tokio::test]
async fn answers_a_missing_cid_alike_with_or_without_range() -> Result<()> {
    let setup = setup().await?;
    let missing = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";

    let plain = ask(&setup, Method::GET, missing, "", None).await?;
    let ranged = ask(&setup, Method::GET, missing, "", Some("bytes=0-9")).await?;

    assert_eq!(plain.status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(ranged.status, plain.status);
    assert_eq!(ranged.body, plain.body);
    assert_eq!(ranged.header(header::CONTENT_RANGE), None);
    assert_eq!(
        plain.header(header::CONTENT_LENGTH),
        ranged.header(header::CONTENT_LENGTH)
    );
    Ok(())
}
