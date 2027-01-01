from __future__ import annotations

import pytest

from pathlib import Path
import requests
import sys


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from keymaster_sdk import keymaster_sdk as sdk


class _DummyResponse:
    def __init__(self, content: bytes = b"abc", status_code: int = 200, text: str = "", headers=None) -> None:
        self.content = content
        self.status_code = status_code
        self.text = text
        self.headers = headers or {}

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            raise requests.HTTPError(response=self)


def test_resolve_and_fetch_helpers_forward_query_options(monkeypatch):
    calls: list[tuple[str, str, dict]] = []

    def fake_proxy_request(method, url, **kwargs):
        calls.append((method, url, kwargs))
        if url.startswith("http://unit.test/api/v1/did/"):
            return {"docs": {"id": "did:test:alice"}}
        if url.startswith("http://unit.test/api/v1/assets/"):
            return {"asset": {"id": "did:test:asset"}}
        if url.startswith("http://unit.test/api/v1/dmail/") and url.endswith("/attachments?confirm=true"):
            return {"attachments": {"doc.txt": {"bytes": 3}}}
        if url.startswith("http://unit.test/api/v1/dmail/"):
            return {"message": {"subject": "hello"}}
        if url.startswith("http://unit.test/api/v1/vaults/") and url.endswith("/items?confirm=true"):
            return {"items": {"doc.txt": {"bytes": 3}}}
        if url.startswith("http://unit.test/api/v1/vaults/"):
            return {"vault": {"id": "did:test:vault"}}
        raise AssertionError(url)

    monkeypatch.setattr(sdk, "proxy_request", fake_proxy_request)
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")

    assert sdk.resolve_did("did:test:alice", {"confirm": True}) == {"id": "did:test:alice"}
    assert sdk.resolve_asset("did:test:asset", {"versionId": 1}) == {"id": "did:test:asset"}
    assert sdk.get_dmail_message("did:test:dmail", {"confirm": True}) == {"subject": "hello"}
    assert sdk.list_dmail_attachments("did:test:dmail", {"confirm": True}) == {"doc.txt": {"bytes": 3}}
    assert sdk.get_vault("did:test:vault", {"confirm": True}) == {"id": "did:test:vault"}
    assert sdk.list_vault_items("did:test:vault", {"confirm": True}) == {"doc.txt": {"bytes": 3}}

    assert calls == [
        ("GET", "http://unit.test/api/v1/did/did:test:alice?confirm=true", {}),
        ("GET", "http://unit.test/api/v1/assets/did:test:asset?versionId=1", {}),
        ("GET", "http://unit.test/api/v1/dmail/did:test:dmail?confirm=true", {}),
        ("GET", "http://unit.test/api/v1/dmail/did:test:dmail/attachments?confirm=true", {}),
        ("GET", "http://unit.test/api/v1/vaults/did:test:vault?confirm=true", {}),
        ("GET", "http://unit.test/api/v1/vaults/did:test:vault/items?confirm=true", {}),
    ]


def test_grant_helpers_call_the_grant_routes(monkeypatch):
    calls: list[tuple[str, str, dict]] = []
    replies = iter([{"did": "did:test:grant"}, {"did": "did:test:grant"}, {"grants": []}, {"grants": []}, {"ok": True}, {"ok": True}])

    def fake_proxy_request(method, url, **kwargs):
        calls.append((method, url, kwargs))
        return next(replies)

    monkeypatch.setattr(sdk, "proxy_request", fake_proxy_request)
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")
    request = "archon://auth?grant=did:cid:request"
    options = {"registry": "ETH:mainnet", "actions": ["example:tag"], "expiresAt": None}
    changes = {"actions": None, "expiresAt": "2028-01-01T00:00:00Z"}

    assert sdk.create_grant(request) == "did:test:grant"
    assert sdk.create_grant(request, options) == "did:test:grant"
    assert sdk.list_grants() == []
    assert sdk.list_grants("Alice") == []
    assert sdk.update_grant("clients/example", changes) is True
    assert sdk.revoke_grant("clients/example") is True
    assert calls == [
        ("POST", "http://unit.test/api/v1/grants", {"json": {"request": request, "options": {}}}),
        ("POST", "http://unit.test/api/v1/grants", {"json": {"request": request, "options": options}}),
        ("GET", "http://unit.test/api/v1/grants", {}),
        ("GET", "http://unit.test/api/v1/grants?owner=Alice", {}),
        ("PUT", "http://unit.test/api/v1/grants/clients%2Fexample", {"json": {"changes": changes}}),
        ("DELETE", "http://unit.test/api/v1/grants/clients%2Fexample", {}),
    ]


def test_site_helpers_call_the_site_routes(monkeypatch):
    calls: list[tuple[str, str, dict]] = []

    def fake_proxy_request(method, url, **kwargs):
        calls.append((method, url, kwargs))
        return {"ok": True}

    monkeypatch.setattr(sdk, "proxy_request", fake_proxy_request)
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")

    assert sdk.publish_site("https://example.org/memepool") is True
    assert sdk.unpublish_site() is True
    assert calls == [
        ("POST", "http://unit.test/api/v1/site", {"json": {"url": "https://example.org/memepool"}}),
        ("DELETE", "http://unit.test/api/v1/site", {}),
    ]


def test_memeplex_helpers_call_the_memeplex_routes(monkeypatch):
    calls: list[tuple[str, str, dict]] = []
    made = {"did": "did:test:request", "link": "archon://auth?grant=did:test:request", "request": {"v": 1}}
    replies = iter([made, made, {"did": "did:test:post"}, {"ok": True}, {"ok": True}, {"ok": True}, {"ok": False}, {"did": "did:test:next"}, {"did": "did:test:next"}, {"publication": None}, {"ok": True}, {"ok": True}])

    def fake_proxy_request(method, url, **kwargs):
        calls.append((method, url, kwargs))
        return next(replies)

    monkeypatch.setattr(sdk, "proxy_request", fake_proxy_request)
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")
    fields = {"kind": "post", "text": "A post."}

    assert sdk.memeplex_request_grant("Agent") == made
    assert sdk.memeplex_request_grant("Agent", {"actions": ["memeplex:post"]}) == made
    assert sdk.memeplex_publish(fields, {"registry": "BTC:mainnet"}) == "did:test:post"
    assert sdk.memeplex_edit("posts/first", fields) is True
    assert sdk.memeplex_withdraw("posts/first") is True
    assert sdk.memeplex_hand_over("did:test:post") is True
    assert sdk.memeplex_hand_over("did:test:post", "did:test:grant") is False
    assert sdk.memeplex_continue("did:test:post") == "did:test:next"
    assert sdk.memeplex_continue("posts/first", {"grant": "did:test:grant", "changes": {"text": "Continued."}}) == "did:test:next"
    assert sdk.memeplex_status("did:test:post") is None
    assert sdk.memeplex_withdraw("posts/first", {"identity": "second"}) is True
    assert sdk.memeplex_hand_over("did:test:post", None, {"identity": "second"}) is True
    assert calls[-2:] == [
        ("DELETE", "http://unit.test/api/v1/memeplex/objects/posts%2Ffirst", {"params": {"identity": "second"}}),
        ("POST", "http://unit.test/api/v1/memeplex/objects/did%3Atest%3Apost/hand-over", {"json": {"identity": "second"}}),
    ]
    del calls[-2:]
    assert calls == [
        ("POST", "http://unit.test/api/v1/memeplex/grant-requests", {"json": {"name": "Agent"}}),
        ("POST", "http://unit.test/api/v1/memeplex/grant-requests", {"json": {"name": "Agent", "options": {"actions": ["memeplex:post"]}}}),
        ("POST", "http://unit.test/api/v1/memeplex/objects", {"json": {"object": fields, "options": {"registry": "BTC:mainnet"}}}),
        ("PUT", "http://unit.test/api/v1/memeplex/objects/posts%2Ffirst", {"json": {"object": fields}}),
        ("DELETE", "http://unit.test/api/v1/memeplex/objects/posts%2Ffirst", {}),
        ("POST", "http://unit.test/api/v1/memeplex/objects/did%3Atest%3Apost/hand-over", {"json": {}}),
        ("POST", "http://unit.test/api/v1/memeplex/objects/did%3Atest%3Apost/hand-over", {"json": {"grant": "did:test:grant"}}),
        ("POST", "http://unit.test/api/v1/memeplex/objects/did%3Atest%3Apost/continue", {"json": {}}),
        ("POST", "http://unit.test/api/v1/memeplex/objects/posts%2Ffirst/continue", {"json": {"options": {"grant": "did:test:grant", "changes": {"text": "Continued."}}}}),
        ("GET", "http://unit.test/api/v1/memeplex/objects/did%3Atest%3Apost/status", {}),
    ]


def test_list_assets_names_the_owner_asked_for(monkeypatch):
    calls: list[tuple[str, str, dict]] = []

    def fake_proxy_request(method, url, **kwargs):
        calls.append((method, url, kwargs))
        return {"assets": ["did:test:asset"]}

    monkeypatch.setattr(sdk, "proxy_request", fake_proxy_request)
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")

    assert sdk.list_assets() == ["did:test:asset"]
    assert sdk.list_assets("Alice") == ["did:test:asset"]
    assert calls == [
        ("GET", "http://unit.test/api/v1/assets", {}),
        ("GET", "http://unit.test/api/v1/assets?owner=Alice", {}),
    ]


def test_list_revocations_names_the_owner_asked_for(monkeypatch):
    calls: list[tuple[str, str, dict]] = []
    revocations = [{"did": "did:test:asset", "registry": "BTC:mainnet", "status": "pending"}]

    def fake_proxy_request(method, url, **kwargs):
        calls.append((method, url, kwargs))
        return {"revocations": revocations}

    monkeypatch.setattr(sdk, "proxy_request", fake_proxy_request)
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")

    assert sdk.list_revocations() == revocations
    assert sdk.list_revocations("Alice") == revocations
    assert calls == [
        ("GET", "http://unit.test/api/v1/revocations", {}),
        ("GET", "http://unit.test/api/v1/revocations?owner=Alice", {}),
    ]


def test_test_vault_posts_options_body(monkeypatch):
    calls: list[tuple[str, str, dict]] = []

    def fake_proxy_request(method, url, **kwargs):
        calls.append((method, url, kwargs))
        return {"test": True}

    monkeypatch.setattr(sdk, "proxy_request", fake_proxy_request)
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")

    assert sdk.test_vault("did:test:vault", {"confirm": True}) is True
    assert calls == [
        (
            "POST",
            "http://unit.test/api/v1/vaults/did:test:vault/test",
            {"json": {"options": {"confirm": True}}},
        )
    ]


def test_get_vault_item_forwards_query_options(monkeypatch):
    requested_urls: list[str] = []

    class _Session:
        def get(self, url):
            requested_urls.append(url)
            return _DummyResponse(content=b"abc")

    monkeypatch.setattr(sdk, "_session", _Session())
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")

    assert sdk.get_vault_item("did:test:vault", "doc.txt", {"confirm": True}) == b"abc"
    assert requested_urls == ["http://unit.test/api/v1/vaults/did:test:vault/items/doc.txt?confirm=true"]


def test_get_vault_item_raises_keymaster_error_on_server_error(monkeypatch):
    class _Session:
        def get(self, url):
            return _DummyResponse(status_code=500, text='{"message":"boom"}')

    monkeypatch.setattr(sdk, "_session", _Session())
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")

    try:
        sdk.get_vault_item("did:test:vault", "missing.txt")
    except sdk.KeymasterError as exc:
        assert str(exc) == 'Error 500: {"message":"boom"}'
    else:
        raise AssertionError("expected KeymasterError")


def test_binary_getters_match_ts_client_behavior(monkeypatch):
    requested: list[tuple[str, dict | None]] = []

    class _Session:
        def get(self, url, headers=None):
            requested.append((url, headers))
            if url.endswith("/images/image-1"):
                return _DummyResponse(
                    content=b"png",
                    headers={
                        "X-Metadata": '{"file":{"cid":"cid-image","filename":"image.png","type":"image/png","bytes":3},"image":{"width":1,"height":1}}'
                    },
                )
            if url.endswith("/files/file-1"):
                return _DummyResponse(
                    content=b"abc",
                    headers={"X-Metadata": '{"cid":"cid-file","filename":"doc.txt","type":"text/plain","bytes":3}'},
                )
            if url.endswith("/images/missing") or url.endswith("/files/missing"):
                return _DummyResponse(status_code=404, text="missing")
            raise AssertionError(url)

    monkeypatch.setattr(sdk, "_session", _Session())
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")

    assert sdk.get_image("image-1") == {
        "file": {"cid": "cid-image", "filename": "image.png", "type": "image/png", "bytes": 3, "data": b"png"},
        "image": {"width": 1, "height": 1},
    }
    assert sdk.get_file("file-1") == {
        "cid": "cid-file",
        "filename": "doc.txt",
        "type": "text/plain",
        "bytes": 3,
        "data": b"abc",
    }
    assert sdk.get_image("missing") is None
    assert sdk.get_file("missing") is None

    assert requested == [
        ("http://unit.test/api/v1/images/image-1", {"Accept": "application/octet-stream"}),
        ("http://unit.test/api/v1/files/file-1", {"Accept": "application/octet-stream"}),
        ("http://unit.test/api/v1/images/missing", {"Accept": "application/octet-stream"}),
        ("http://unit.test/api/v1/files/missing", {"Accept": "application/octet-stream"}),
    ]


def test_nullable_binary_items_return_none_on_missing_or_empty(monkeypatch):
    responses = iter(
        [
            _DummyResponse(content=b""),
            _DummyResponse(status_code=404, text="missing"),
            _DummyResponse(content=b""),
            _DummyResponse(status_code=404, text="missing"),
        ]
    )

    class _Session:
        def get(self, url, headers=None):
            return next(responses)

    monkeypatch.setattr(sdk, "_session", _Session())
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")

    assert sdk.get_vault_item("did:test:vault", "doc.txt") is None
    assert sdk.get_vault_item("did:test:vault", "missing.txt") is None
    assert sdk.get_dmail_attachment("did:test:dmail", "doc.txt") is None
    assert sdk.get_dmail_attachment("did:test:dmail", "missing.txt") is None


def test_missing_sdk_wrappers_forward_expected_requests(monkeypatch):
    calls: list[tuple[str, str, dict]] = []

    def fake_proxy_request(method, url, **kwargs):
        calls.append((method, url, kwargs))
        if url.endswith("/change-registry"):
            return {"ok": True}
        if url.endswith("/addresses") and method == "GET":
            return {"addresses": {"alice@example.com": {"added": "now"}}}
        if "/addresses/archon.social" in url:
            return {"address": {"address": "alice@archon.social"}}
        if url.endswith("/addresses/import"):
            return {"addresses": {"alice@archon.social": {"added": "now"}}}
        if "/addresses/check/" in url:
            return {"address": "alice@archon.social", "available": False}
        if url.endswith("/addresses") and method == "POST":
            return {"ok": True}
        if "/addresses/" in url and method == "DELETE":
            return {"ok": True}
        if url.endswith("/nostr/import"):
            return {"npub": "npub1imported"}
        raise AssertionError(url)

    monkeypatch.setattr(sdk, "proxy_request", fake_proxy_request)
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")

    assert sdk.change_registry("Alice", "hyperswarm") is True
    assert sdk.list_addresses() == {"alice@example.com": {"added": "now"}}
    assert sdk.get_address("archon.social") == {"address": "alice@archon.social"}
    assert sdk.import_address("archon.social") == {"alice@archon.social": {"added": "now"}}
    assert sdk.check_address("alice@archon.social") == {"address": "alice@archon.social", "available": False}
    assert sdk.add_address("alice@archon.social") is True
    assert sdk.remove_address("alice@archon.social") is True
    assert sdk.import_nostr("nsec1test", "Alice") == {"npub": "npub1imported"}

    assert calls == [
        ("POST", "http://unit.test/api/v1/ids/Alice/change-registry", {"json": {"registry": "hyperswarm"}}),
        ("GET", "http://unit.test/api/v1/addresses", {}),
        ("GET", "http://unit.test/api/v1/addresses/archon.social", {}),
        ("POST", "http://unit.test/api/v1/addresses/import", {"json": {"domain": "archon.social"}}),
        ("GET", "http://unit.test/api/v1/addresses/check/alice@archon.social", {}),
        ("POST", "http://unit.test/api/v1/addresses", {"json": {"address": "alice@archon.social"}}),
        ("DELETE", "http://unit.test/api/v1/addresses/alice%40archon.social", {}),
        ("POST", "http://unit.test/api/v1/nostr/import", {"json": {"nsec": "nsec1test", "id": "Alice"}}),
    ]


def test_stream_aliases_and_connection_helpers(monkeypatch):
    create_calls: list[tuple] = []
    update_calls: list[tuple] = []
    readiness_checks: list[str] = []
    sleeps: list[int] = []

    monkeypatch.setattr(sdk, "create_file", lambda data, options=None: create_calls.append((data, options)) or "did:test:file")
    monkeypatch.setattr(sdk, "update_file", lambda identifier, data, options=None: update_calls.append((identifier, data, options)) or True)

    ready_sequence = iter([False, False, True])
    monkeypatch.setattr(sdk, "is_ready", lambda: readiness_checks.append("ready") or next(ready_sequence))
    monkeypatch.setattr(sdk.time, "sleep", lambda seconds: sleeps.append(seconds))
    monkeypatch.setattr(sdk, "_keymaster_api", "http://start.test/api/v1")
    monkeypatch.setattr(sdk, "_base_url", "http://start.test")
    sdk._session.headers.clear()

    assert sdk.create_file_stream(b"abc", {"filename": "doc.txt"}) == "did:test:file"
    assert sdk.update_file_stream("did:test:file", b"abc", {"filename": "doc.txt"}) is True

    sdk.add_custom_header("X-Test", "value")
    assert sdk._session.headers["X-Test"] == "value"
    sdk.remove_custom_header("X-Test")
    assert "X-Test" not in sdk._session.headers

    sdk.connect(
        {
            "url": "http://unit.test",
            "apiKey": "secret",
            "waitUntilReady": True,
            "intervalSeconds": 2,
            "maxRetries": 5,
        }
    )

    assert create_calls == [(b"abc", {"filename": "doc.txt"})]
    assert update_calls == [("did:test:file", b"abc", {"filename": "doc.txt"})]
    assert sdk._base_url == "http://unit.test"
    assert sdk._keymaster_api == "http://unit.test/api/v1"
    # Service-to-service auth is the custom header. Authorization is reserved
    # for user/session flows and must not carry the admin secret.
    assert sdk._session.headers["X-Archon-Admin-Key"] == "secret"
    assert "Authorization" not in sdk._session.headers
    assert readiness_checks == ["ready", "ready", "ready"]
    assert sleeps == [2, 2]

    sdk.set_api_key("")
    assert "X-Archon-Admin-Key" not in sdk._session.headers


def test_create_returns_configured_sdk_module(monkeypatch):
    connect_calls: list[dict] = []

    monkeypatch.setattr(sdk, "connect", lambda options=None: connect_calls.append(options or {}))

    created = sdk.create({"url": "http://unit.test", "apiKey": "secret"})

    assert created is sdk
    assert connect_calls == [{"url": "http://unit.test", "apiKey": "secret"}]


def test_get_node_capabilities_forwards_expected_request(monkeypatch):
    calls: list[tuple[str, str, dict]] = []

    def fake_proxy_request(method, url, **kwargs):
        calls.append((method, url, kwargs))
        return {"capabilities": {"didcomm": True, "lightning": False, "names": True}}

    monkeypatch.setattr(sdk, "proxy_request", fake_proxy_request)
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")

    assert sdk.get_node_capabilities() == {"didcomm": True, "lightning": False, "names": True}
    assert calls == [("GET", "http://unit.test/api/v1/capabilities", {})]


def test_get_node_capabilities_returns_none_without_a_manifest(monkeypatch):
    # A node that serves no manifest reports null, which callers treat as unknown
    # (permissive) rather than unsupported.
    monkeypatch.setattr(sdk, "proxy_request", lambda method, url, **kwargs: {"capabilities": None})
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")

    assert sdk.get_node_capabilities() is None


def test_assertion_key_wrappers_forward_expected_requests(monkeypatch):
    calls: list[tuple[str, str, dict]] = []

    def fake_proxy_request(method, url, **kwargs):
        calls.append((method, url, kwargs))
        if url.endswith("/keys/assertion"):
            return {"ok": True}
        raise AssertionError(url)

    monkeypatch.setattr(sdk, "proxy_request", fake_proxy_request)
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")

    assert sdk.publish_assertion_key("Alice") is True
    assert sdk.unpublish_assertion_key("Alice") is True
    assert sdk.publish_assertion_key() is True

    assert calls == [
        ("POST", "http://unit.test/api/v1/keys/assertion", {"json": {"name": "Alice"}}),
        ("DELETE", "http://unit.test/api/v1/keys/assertion", {"json": {"name": "Alice"}}),
        ("POST", "http://unit.test/api/v1/keys/assertion", {"json": {"name": None}}),
    ]


def test_didcomm_wrappers_forward_expected_requests(monkeypatch):
    calls: list[tuple[str, str, dict]] = []

    def fake_proxy_request(method, url, **kwargs):
        calls.append((method, url, kwargs))
        if url.endswith("/didcomm/publish"):
            return {"ok": True}
        if url.endswith("/didcomm/pack"):
            return {"packed": "PACKED"}
        if url.endswith("/didcomm/unpack"):
            return {"result": {"message": {"body": {"content": "hi"}}, "metadata": {"encrypted": True}}}
        if url.endswith("/didcomm/send"):
            return {"ids": ["id-1", "id-2"]}
        if url.endswith("/didcomm/receive"):
            return {"results": [{"message": {"body": {"content": "hi"}}}]}
        if url.endswith("/didcomm/ack"):
            return {"acknowledged": 2}
        if url.endswith("/didcomm/mediate"):
            return {"result": {"relayed": 2, "skipped": 1}}
        raise AssertionError(url)

    monkeypatch.setattr(sdk, "proxy_request", fake_proxy_request)
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")

    assert sdk.publish_didcomm("https://relay.example/didcomm", "Alice", ["did:test:mediator"]) is True
    assert sdk.unpublish_didcomm("Alice") is True
    assert sdk.pack_didcomm({"type": "t", "body": {}}, "did:test:bob", {"sign": True}) == "PACKED"
    assert sdk.unpack_didcomm("PACKED", {"name": "Bob"})["message"]["body"]["content"] == "hi"
    assert sdk.send_didcomm({"type": "t", "body": {}}, ["did:test:bob"], {"anoncrypt": True}) == ["id-1", "id-2"]
    assert sdk.receive_didcomm({"name": "Bob"})[0]["message"]["body"]["content"] == "hi"
    assert sdk.ack_didcomm(["id-1", "id-2"], {"name": "Bob"}) == 2
    assert sdk.mediate_didcomm({"name": "Mediator"}) == {"relayed": 2, "skipped": 1}

    assert calls == [
        ("POST", "http://unit.test/api/v1/didcomm/publish",
         {"json": {"endpoint": "https://relay.example/didcomm", "name": "Alice", "routingKeys": ["did:test:mediator"]}}),
        ("DELETE", "http://unit.test/api/v1/didcomm/publish", {"json": {"name": "Alice"}}),
        ("POST", "http://unit.test/api/v1/didcomm/pack",
         {"json": {"message": {"type": "t", "body": {}}, "to": "did:test:bob", "options": {"sign": True}}}),
        ("POST", "http://unit.test/api/v1/didcomm/unpack",
         {"json": {"packed": "PACKED", "options": {"name": "Bob"}}}),
        ("POST", "http://unit.test/api/v1/didcomm/send",
         {"json": {"message": {"type": "t", "body": {}}, "to": ["did:test:bob"], "options": {"anoncrypt": True}}}),
        ("POST", "http://unit.test/api/v1/didcomm/receive", {"json": {"options": {"name": "Bob"}}}),
        ("POST", "http://unit.test/api/v1/didcomm/ack",
         {"json": {"ids": ["id-1", "id-2"], "options": {"name": "Bob"}}}),
        ("POST", "http://unit.test/api/v1/didcomm/mediate", {"json": {"options": {"name": "Mediator"}}}),
    ]


def test_did_repair_endpoints(monkeypatch):
    calls = []
    report = {"did": "did:cid:alice", "issues": [], "canRepair": False}

    def proxy(method, url):
        calls.append((method, url))
        return {"report": report}

    monkeypatch.setattr(sdk, "proxy_request", proxy)
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")
    assert sdk.check_did("Alice / backup") == report
    assert sdk.repair_did("Alice / backup") == report
    assert calls == [
        ("GET", "http://unit.test/api/v1/did/Alice%20%2F%20backup/check"),
        ("POST", "http://unit.test/api/v1/did/Alice%20%2F%20backup/repair"),
    ]



def test_remove_lightning_sends_the_identity_and_force(monkeypatch):
    calls = []

    def fake_proxy_request(method, url, **kwargs):
        calls.append((method, url, kwargs["json"]))
        return {"ok": True}

    monkeypatch.setattr(sdk, "proxy_request", fake_proxy_request)
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")

    assert sdk.remove_lightning("A") is True
    assert sdk.remove_lightning("A", True) is True

    assert calls == [
        ("DELETE", "http://unit.test/api/v1/lightning", {"id": "A", "force": False}),
        ("DELETE", "http://unit.test/api/v1/lightning", {"id": "A", "force": True}),
    ]


def test_cashu_wrappers_forward_expected_requests(monkeypatch):
    calls: list[tuple[str, str, dict]] = []
    replies = {
        ("POST", "/cashu"): {"url": "m"},
        ("DELETE", "/cashu"): {"ok": True},
        ("POST", "/cashu/mints"): {"url": "m"},
        ("DELETE", "/cashu/mints"): {"ok": True},
        ("POST", "/cashu/mints/list"): {"mints": [{"url": "m"}]},
        ("POST", "/cashu/balance"): {"spendable": 1},
        ("POST", "/cashu/quote"): {"quote": "q"},
        ("POST", "/cashu/claim"): {"amount": 21},
        ("POST", "/cashu/quotes"): {"quotes": [{"quote": "q"}]},
        ("POST", "/cashu/melt"): {"paid": True},
        ("POST", "/cashu/send"): {"token": "cashuB"},
        ("POST", "/cashu/receive"): {"amount": 21},
        ("POST", "/cashu/check"): {"settled": 1},
        ("POST", "/cashu/restore"): {"restored": 1},
        ("POST", "/cashu/sends"): {"sends": [{"amount": 21}]},
        ("POST", "/cashu/reclaim"): {"amount": 21},
        ("POST", "/cashu/send-to"): {"token": "cashuB", "delivered": True},
        ("POST", "/cashu/decode-request"): {"amount": 10, "mints": ["m"], "mint": "m"},
        ("POST", "/cashu/pay-request"): {"token": "cashuB", "mint": "m"},
        ("POST", "/cashu/messages"): {"messages": [{"id": "1"}]},
        ("POST", "/cashu/accept"): {"redeemed": [], "failed": []},
    }

    def fake_proxy_request(method, url, **kwargs):
        path = url.removeprefix("http://unit.test/api/v1")
        calls.append((method, path, kwargs["json"]))
        return replies[(method, path)]

    monkeypatch.setattr(sdk, "proxy_request", fake_proxy_request)
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")

    assert sdk.add_cashu("A") == {"url": "m"}
    assert sdk.remove_cashu(True, "A") is True
    assert sdk.add_cashu_mint("m", "A") == {"url": "m"}
    assert sdk.remove_cashu_mint("m", True, "A") is True
    assert sdk.list_cashu_mints("A") == [{"url": "m"}]
    assert sdk.get_cashu_balance("m", "A") == {"spendable": 1}
    assert sdk.create_cashu_mint_quote(21, "m", "A") == {"quote": "q"}
    assert sdk.claim_cashu_mint_quote("q", "m", "A") == {"amount": 21}
    assert sdk.list_cashu_quotes("m", "A") == [{"quote": "q"}]
    assert sdk.melt_cashu("lnbc", "m", "A") == {"paid": True}
    assert sdk.send_cashu(21, "m", "A") == {"token": "cashuB"}
    assert sdk.receive_cashu("cashuB", "A") == {"amount": 21}
    assert sdk.check_cashu("m", "A") == {"settled": 1}
    assert sdk.restore_cashu("m", "A") == {"restored": 1}
    assert sdk.list_cashu_sends("m", "A") == [{"amount": 21}]
    assert sdk.reclaim_cashu("op", "A") == {"amount": 21}
    assert sdk.send_cashu_to("B", 21, "m", 60, "url", "A") == {"token": "cashuB", "delivered": True}
    assert sdk.decode_cashu_request("creqA", "A") == {"amount": 10, "mints": ["m"], "mint": "m"}
    assert sdk.pay_cashu_request("creqA", 9, "A") == {"token": "cashuB", "mint": "m"}
    assert sdk.list_cashu_messages("A") == [{"id": "1"}]
    assert sdk.receive_cashu_messages("A") == {"redeemed": [], "failed": []}

    assert calls == [
        ("POST", "/cashu", {"id": "A"}),
        ("DELETE", "/cashu", {"force": True, "id": "A"}),
        ("POST", "/cashu/mints", {"url": "m", "id": "A"}),
        ("DELETE", "/cashu/mints", {"url": "m", "force": True, "id": "A"}),
        ("POST", "/cashu/mints/list", {"id": "A"}),
        ("POST", "/cashu/balance", {"mint": "m", "id": "A"}),
        ("POST", "/cashu/quote", {"amount": 21, "mint": "m", "id": "A"}),
        ("POST", "/cashu/claim", {"quote": "q", "mint": "m", "id": "A"}),
        ("POST", "/cashu/quotes", {"mint": "m", "id": "A"}),
        ("POST", "/cashu/melt", {"bolt11": "lnbc", "mint": "m", "id": "A"}),
        ("POST", "/cashu/send", {"amount": 21, "mint": "m", "id": "A"}),
        ("POST", "/cashu/receive", {"token": "cashuB", "id": "A"}),
        ("POST", "/cashu/check", {"mint": "m", "id": "A"}),
        ("POST", "/cashu/restore", {"mint": "m", "id": "A"}),
        ("POST", "/cashu/sends", {"mint": "m", "id": "A"}),
        ("POST", "/cashu/reclaim", {"operationId": "op", "id": "A"}),
        ("POST", "/cashu/send-to", {"recipient": "B", "amount": 21, "memo": "m", "locktime": 60, "mint": "url", "id": "A"}),
        ("POST", "/cashu/decode-request", {"request": "creqA", "id": "A"}),
        ("POST", "/cashu/pay-request", {"request": "creqA", "max": 9, "id": "A"}),
        ("POST", "/cashu/messages", {"id": "A"}),
        ("POST", "/cashu/accept", {"id": "A"}),
    ]


def test_send_cashu_to_omits_what_was_not_given(monkeypatch):
    calls: list[dict] = []

    def fake_proxy_request(method, url, **kwargs):
        calls.append(kwargs["json"])
        return {"delivered": True}

    monkeypatch.setattr(sdk, "proxy_request", fake_proxy_request)
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")

    sdk.send_cashu_to("Bob", 21)
    sdk.send_cashu_to("Bob", 21, locktime=60)

    assert calls == [{"recipient": "Bob", "amount": 21}, {"recipient": "Bob", "amount": 21, "locktime": 60}]


def test_nip44_passes_peer_message_and_optional_identity(monkeypatch):
    calls = []

    def request(method, url, json):
        calls.append((method, url, json))
        return {"result": "value"}

    monkeypatch.setattr(sdk, "proxy_request", request)
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")
    assert sdk.nip44_encrypt("b", "text", "alice") == "value"
    assert sdk.nip44_decrypt("a", "payload") == "value"
    assert calls == [
        ("POST", "http://unit.test/api/v1/nostr/nip44/encrypt", {"peer": "b", "plaintext": "text", "id": "alice"}),
        ("POST", "http://unit.test/api/v1/nostr/nip44/decrypt", {"peer": "a", "ciphertext": "payload", "id": None}),
    ]


def test_list_dmail_sends_the_identity_and_tag(monkeypatch):
    calls: list[tuple[str, str, dict]] = []

    def fake_proxy_request(method, url, **kwargs):
        calls.append((method, url, kwargs))
        return {"dmail": {}}

    monkeypatch.setattr(sdk, "proxy_request", fake_proxy_request)
    monkeypatch.setattr(sdk, "_keymaster_api", "http://unit.test/api/v1")

    assert sdk.list_dmail() == {}
    assert sdk.list_dmail({"identity": "Herald", "tag": "unread"}) == {}
    assert calls == [
        ("GET", "http://unit.test/api/v1/dmail", {"params": {}}),
        ("GET", "http://unit.test/api/v1/dmail", {"params": {"identity": "Herald", "tag": "unread"}}),
    ]

    for bad in (None, "", 5):
        with pytest.raises(sdk.KeymasterError, match="Invalid parameter: tag"):
            sdk.list_dmail({"tag": bad})
    assert len(calls) == 2
