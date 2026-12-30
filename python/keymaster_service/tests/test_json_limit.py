"""The JSON request body limit, ARCHON_KEYMASTER_JSON_LIMIT (#2304).

The TypeScript service limits JSON bodies with `express.json({ limit })` and
answers 413 above it. The Python service applies the same limit itself.
"""

import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT.parent / "keymaster" / "src"))

import importlib  # noqa: E402

import pytest  # noqa: E402
from fastapi import FastAPI, Request  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from keymaster_service.config import Settings, parse_size  # noqa: E402

# Taken from sys.modules, as test_cors.py explains.
app_module = importlib.import_module("keymaster_service.app")

ADMIN_KEY = "test-admin-key"


@pytest.fixture
def client(monkeypatch) -> tuple[TestClient, list]:
    saved: list = []

    async def save_wallet(wallet, overwrite=True):
        saved.append(wallet)
        return True

    monkeypatch.setattr(app_module.settings, "admin_api_key", ADMIN_KEY)
    monkeypatch.setattr(app_module.service, "save_wallet", save_wallet)
    # Not entered as a context manager, so the gatekeeper-connecting lifespan
    # does not run.
    return TestClient(app_module.asgi_app, raise_server_exceptions=False), saved


def _wallet_body(size: int) -> bytes:
    return json.dumps({"wallet": {"version": 2, "padding": "x" * size}}).encode()


@pytest.mark.skipif("ARCHON_KEYMASTER_JSON_LIMIT" in os.environ, reason="the limit is set in the environment")
def test_defaults_to_4_mb():
    assert Settings().json_limit == "4mb"


@pytest.mark.parametrize(
    "value,expected",
    [("4mb", 4 * 1024 * 1024), ("4MB", 4 * 1024 * 1024), ("100kb", 102400), ("10b", 10), ("123", 123), (" 2 mb ", 2 * 1024 * 1024)],
)
def test_parses_sizes_as_the_typescript_service_does(value, expected):
    assert parse_size(value) == expected


@pytest.mark.parametrize("value", ["", "mb", "1.5mb", "-1", "4gb"])
def test_refuses_a_size_it_cannot_read(value):
    with pytest.raises(ValueError):
        parse_size(value)


def test_accepts_a_1_mb_wallet_on_put_wallet(client):
    test_client, saved = client

    response = test_client.put(
        "/api/v1/wallet",
        content=_wallet_body(1024 * 1024),
        headers={"content-type": "application/json", "x-archon-admin-key": ADMIN_KEY},
    )

    assert response.status_code == 200
    assert response.json() == {"ok": True}
    assert len(saved) == 1


@pytest.mark.skipif("ARCHON_KEYMASTER_WALLET_LIMIT" in os.environ, reason="the limit is set in the environment")
def test_wallet_limit_defaults_to_32_mb():
    assert Settings().wallet_limit == "32mb"


def test_accepts_a_9_6_mb_wallet_on_put_wallet(client):
    test_client, saved = client

    response = test_client.put(
        "/api/v1/wallet",
        content=_wallet_body(int(9.6 * 1024 * 1024)),
        headers={"content-type": "application/json", "x-archon-admin-key": ADMIN_KEY},
    )

    assert response.status_code == 200
    assert len(saved) == 1


def test_refuses_a_5_mb_body_on_another_route_with_413(client):
    test_client, saved = client

    response = test_client.post(
        "/api/v1/wallet/new",
        content=json.dumps({"mnemonic": "x" * (5 * 1024 * 1024)}).encode(),
        headers={"content-type": "application/json", "x-archon-admin-key": ADMIN_KEY},
    )

    assert response.status_code == 413


def test_refuses_a_wallet_over_the_limit_with_413(client):
    test_client, saved = client

    response = test_client.put(
        "/api/v1/wallet",
        content=_wallet_body(32 * 1024 * 1024 + 1),
        headers={"content-type": "application/json", "x-archon-admin-key": ADMIN_KEY, "origin": "http://localhost:4227"},
    )

    assert response.status_code == 413
    assert saved == []
    # Inside CORS, as Express's cors() runs before express.json.
    assert response.headers["access-control-allow-origin"] == "*"


def test_applies_the_wallet_limit_only_to_put_wallet():
    inner = FastAPI()

    @inner.api_route("/api/v1/wallet", methods=["PUT", "POST"])
    async def wallet(request: Request):
        return {"bytes": len(await request.body())}

    test_client = TestClient(app_module.BodyLimit(inner, 1024, 4096, 2048))
    headers = {"content-type": "application/json"}
    assert test_client.put("/api/v1/wallet", content=b"x" * 2048, headers=headers).status_code == 200
    assert test_client.put("/api/v1/wallet", content=b"x" * 2049, headers=headers).status_code == 413
    assert test_client.post("/api/v1/wallet", content=b"x" * 2048, headers=headers).status_code == 413


def _small_app(limit: int, upload: int = 4096):
    inner = FastAPI()

    @inner.post("/echo")
    async def echo(request: Request):
        return {"bytes": len(await request.body())}

    return TestClient(app_module.BodyLimit(inner, limit, upload))


def test_refuses_a_body_without_a_content_length_once_it_passes_the_limit():
    test_client = _small_app(1024)

    def chunks():
        for _ in range(4):
            yield b"x" * 512

    response = test_client.post("/echo", content=chunks(), headers={"content-type": "application/json"})

    assert response.status_code == 413


def test_passes_a_body_at_the_limit_to_the_route_unchanged():
    test_client = _small_app(1024)

    response = test_client.post("/echo", content=b"x" * 1024, headers={"content-type": "application/json"})

    assert response.status_code == 200
    assert response.json() == {"bytes": 1024}


def test_limits_binary_bodies_by_the_upload_limit():
    test_client = _small_app(1024)

    response = test_client.post("/echo", content=b"x" * 4096, headers={"content-type": "application/octet-stream"})

    assert response.status_code == 200
    assert response.json() == {"bytes": 4096}

    response = test_client.post("/echo", content=b"x" * 4097, headers={"content-type": "application/octet-stream"})

    assert response.status_code == 413

    def chunks():
        for _ in range(9):
            yield b"x" * 512

    response = test_client.post("/echo", content=chunks(), headers={"content-type": "application/octet-stream"})

    assert response.status_code == 413


def test_gives_the_memeplex_object_routes_room_for_two_files_of_the_upload_limit():
    inner = FastAPI()

    @inner.api_route("/api/v1/{rest:path}", methods=["POST", "PUT"])
    async def anything(request: Request, rest: str):
        return {"bytes": len(await request.body())}

    # 1024 of JSON and two 3-byte files in base64 (4 bytes each).
    test_client = TestClient(app_module.BodyLimit(inner, 1024, 3))
    headers = {"content-type": "application/json"}
    for method, path in [
        ("post", "/api/v1/memeplex/objects"),
        ("put", "/api/v1/memeplex/objects/did:cid:x"),
        ("post", "/api/v1/memeplex/objects/did:cid:x/continue"),
    ]:
        send = getattr(test_client, method)
        assert send(path, content=b"x" * 1032, headers=headers).status_code == 200
        assert send(path, content=b"x" * 1033, headers=headers).status_code == 413
    for method, path in [
        ("post", "/api/v1/memeplex/objects/did:cid:x/hand-over"),
        ("post", "/api/v1/memeplex/objects/did:cid:x"),
        ("put", "/api/v1/memeplex/objects/did:cid:x/continue"),
        ("post", "/api/v1/memeplex/grant-requests"),
    ]:
        assert getattr(test_client, method)(path, content=b"x" * 1025, headers=headers).status_code == 413
