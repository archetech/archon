"""Real-FastAPI dispatch tests for the keymaster service error handlers.

test_app_partial_parity.py swaps fastapi/starlette/prometheus for stubs to call
handlers directly; this file needs the *real* framework to assert that a raised
exception is dispatched to the right handler (the behaviour a direct call cannot
see -- see #1107, where an alias overwrote a handler and the direct-call tests
stayed green). The parity file restores sys.modules after importing under its
stubs, so this file just imports the real framework normally (#1109).
"""

import sys
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT.parent / "keymaster" / "src"))

import httpx  # noqa: E402
import pytest  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from keymaster.cashu import CashuStateError, CashuUnavailableError  # noqa: E402
from keymaster.core import (  # noqa: E402
    Keymaster,
    KeymasterError,
    LightningNotConfiguredError,
    LightningStateError,
    UnknownIDError,
    WalletNotFoundError,
)
from keymaster.gatekeeper_client import (  # noqa: E402
    GatekeeperQueueFullError,
    GatekeeperTimeoutError,
    GatekeeperUnavailableError,
)
from keymaster.memeplex import MemeplexUnavailableError  # noqa: E402
import keymaster_service.app as app_module  # noqa: E402


def _client() -> TestClient:
    # A throwaway app carrying the real service's registered exception handlers,
    # so dispatch (most-specific match, and no later overwrite) is exercised
    # without the real app's gatekeeper-connecting lifespan.
    app = FastAPI()
    for exc_type, handler in app_module.app.exception_handlers.items():
        app.add_exception_handler(exc_type, handler)

    @app.get("/cashu-unavailable")
    async def _cashu_unavailable():
        raise CashuUnavailableError("mint down")

    @app.get("/cashu-state")
    async def _cashu_state():
        raise CashuStateError("holds ecash")

    @app.get("/lightning-not-configured")
    async def _lightning_not_configured():
        raise LightningNotConfiguredError("No Lightning wallet configured for did:cid:bob")

    @app.get("/lightning-state")
    async def _lightning_state():
        raise LightningStateError("the wallet holds 5 sats")

    @app.get("/operation-error")
    async def _op():
        raise KeymasterError("bad operation")

    @app.get("/unknown-id")
    async def _unknown():
        raise UnknownIDError("Unknown ID")

    @app.get("/no-wallet")
    async def _no_wallet():
        raise WalletNotFoundError("wallet store is empty")

    @app.get("/gatekeeper-timeout")
    async def _gatekeeper_timeout():
        raise GatekeeperTimeoutError("Gatekeeper did not respond within 30s")

    @app.get("/gatekeeper-queue-full")
    async def _gatekeeper_queue_full():
        raise GatekeeperQueueFullError("Error: Queue full: registry BTC:signet has 2 operations waiting to be anchored")

    @app.get("/gatekeeper-unavailable")
    async def _gatekeeper_unavailable():
        raise GatekeeperUnavailableError("Gatekeeper unavailable: ConnectError")

    def _upstream(status: int, **reply):
        request = httpx.Request("POST", "http://drawbridge:4222/api/v1/lightning/pay")
        return httpx.HTTPStatusError("raw", request=request, response=httpx.Response(status, request=request, **reply))

    @app.get("/upstream-error")
    async def _upstream_error():
        raise _upstream(502, json={"error": "Lightning service unavailable"})

    @app.get("/upstream-text")
    async def _upstream_text():
        raise _upstream(502, text="<html>bad gateway</html>")

    return TestClient(app, raise_server_exceptions=False)


def test_upstream_error_reports_what_the_service_said():
    response = _client().get("/upstream-error")

    assert response.status_code == 500
    assert response.json() == {"error": "Lightning service unavailable"}


def test_upstream_error_without_a_reason_names_the_status_only():
    response = _client().get("/upstream-text")

    assert response.status_code == 500
    assert response.json() == {"error": "upstream service returned 502"}


def test_lightning_not_configured_reply_names_its_type():
    # The Lightning panel offers wallet setup when this reply names the type, and
    # shows a dead-end error otherwise.
    response = _client().get("/lightning-not-configured")

    assert response.status_code == 400
    assert response.json() == {"error": "Lightning not configured: No Lightning wallet configured for did:cid:bob"}


def test_operation_error_dispatches_to_400():
    # Would return 500 under the KeymasterServiceError-alias overwrite (#1107).
    assert _client().get("/operation-error").status_code == 400


def test_unknown_id_dispatches_to_404():
    assert _client().get("/unknown-id").status_code == 404


def test_wallet_not_found_dispatches_to_404():
    assert _client().get("/no-wallet").status_code == 404


def test_gatekeeper_timeout_dispatches_to_504_with_its_message():
    # Was an unhandled httpx.ReadTimeout: 500 with {"error": ""} (#1380).
    response = _client().get("/gatekeeper-timeout")
    assert response.status_code == 504
    assert response.json() == {"error": "Gatekeeper did not respond within 30s"}


def test_gatekeeper_unavailable_dispatches_to_503_with_its_message():
    response = _client().get("/gatekeeper-unavailable")
    assert response.status_code == 503
    assert response.json() == {"error": "Gatekeeper unavailable: ConnectError"}


def test_did_repair_routes_accept_encoded_slashes(monkeypatch):
    calls = []
    report = {"did": "did:cid:alice", "issues": [], "canRepair": False}

    async def check(identifier):
        calls.append(("check", identifier))
        return report

    async def repair(identifier):
        calls.append(("repair", identifier))
        return {**report, "submitted": False}

    monkeypatch.setattr(app_module.service, "check_did", check)
    monkeypatch.setattr(app_module.service, "repair_did", repair)
    app = FastAPI()
    app.include_router(app_module.protected_api)
    app.dependency_overrides[app_module.require_admin_key] = lambda: None
    client = TestClient(app)
    for identifier in ["Alice / backup", "Alice/check", "Alice/repair", "did:cid:alice"]:
        path = f"/api/v1/did/{quote(identifier, safe='')}"
        checked = client.get(f"{path}/check")
        repaired = client.post(f"{path}/repair")
        assert checked.status_code == 200
        assert checked.json() == {"report": report}
        assert repaired.status_code == 200
        assert repaired.json() == {"report": {**report, "submitted": False}}
        assert calls[-2:] == [("check", identifier), ("repair", identifier)]


def test_grant_routes_accept_encoded_slashes_and_pass_null_changes(monkeypatch):
    calls = []

    async def create(request, options=None):
        calls.append(("create", request, options))
        return "did:cid:grant"

    async def list_grants(owner=None):
        calls.append(("list", owner))
        return []

    async def update(identifier, changes):
        calls.append(("update", identifier, changes))
        return True

    async def revoke(identifier):
        calls.append(("revoke", identifier))
        return True

    monkeypatch.setattr(app_module.service, "create_grant", create)
    monkeypatch.setattr(app_module.service, "list_grants", list_grants)
    monkeypatch.setattr(app_module.service, "update_grant", update)
    monkeypatch.setattr(app_module.service, "revoke_grant", revoke)
    app = FastAPI()
    app.include_router(app_module.protected_api)
    app.dependency_overrides[app_module.require_admin_key] = lambda: None
    client = TestClient(app)
    named = "archon://auth?grant=did:cid:request"
    options = {"registry": "ETH:mainnet", "expiresAt": None}
    changes = {"actions": None, "expiresAt": "2028-01-01T00:00:00Z"}

    assert client.post("/api/v1/grants", json={"request": named, "options": options}).json() == {"did": "did:cid:grant"}
    assert client.get("/api/v1/grants").json() == {"grants": []}
    assert client.get("/api/v1/grants", params={"owner": "Alice"}).json() == {"grants": []}
    assert calls == [("create", named, options), ("list", None), ("list", "Alice")]

    for identifier in ["clients/example", "Alice / grant", "did:cid:grant"]:
        path = f"/api/v1/grants/{quote(identifier, safe='')}"
        updated = client.put(path, json={"changes": changes})
        revoked = client.delete(path)
        assert updated.status_code == 200
        assert updated.json() == {"ok": True}
        assert revoked.status_code == 200
        assert revoked.json() == {"ok": True}
        assert calls[-2:] == [("update", identifier, changes), ("revoke", identifier)]


def test_memeplex_routes_pass_what_they_are_sent_and_take_a_name_with_slashes(monkeypatch):
    calls = []
    made = {"did": "did:cid:request", "link": "archon://auth?grant=did:cid:request", "request": {"v": 1}}

    def record(name, result):
        async def call(*args):
            calls.append((name, *args))
            return result

        monkeypatch.setattr(app_module.service, name, call)

    record("memeplex_request_grant", made)
    record("memeplex_publish", "did:cid:object")
    record("memeplex_edit", True)
    record("memeplex_withdraw", True)
    record("memeplex_hand_over", False)
    record("memeplex_continue", "did:cid:continued")
    record("memeplex_status", None)
    client = _cashu_client()
    fields = {"kind": "post", "title": "A post"}

    assert client.post("/api/v1/memeplex/grant-requests", json={"name": "Agent", "options": {"actions": ["memeplex:post"]}}).json() == made
    assert client.post("/api/v1/memeplex/grant-requests").status_code == 200
    assert client.post("/api/v1/memeplex/objects", json={"object": fields, "options": {"registry": "BTC:mainnet"}}).json() == {"did": "did:cid:object"}
    assert calls == [
        ("memeplex_request_grant", "Agent", {"actions": ["memeplex:post"]}),
        ("memeplex_request_grant", None, None),
        ("memeplex_publish", fields, {"registry": "BTC:mainnet"}),
    ]

    for identifier in ["did:cid:object", "posts/first", "posts/hand-over", "posts/continue", "Alice / status"]:
        path = f"/api/v1/memeplex/objects/{quote(identifier, safe='')}"
        calls.clear()
        assert client.put(path, json={"object": fields, "options": {"body": "Text."}}).json() == {"ok": True}
        assert client.delete(path).json() == {"ok": True}
        assert client.delete(path, params={"identity": "second"}).json() == {"ok": True}
        assert client.delete(f"{path}?identity=a&identity=b").json() == {"ok": True}
        assert client.post(f"{path}/hand-over", json={"grant": "did:cid:grant"}).json() == {"ok": False}
        assert client.post(f"{path}/hand-over", json={"identity": "second"}).json() == {"ok": False}
        assert client.post(f"{path}/hand-over").json() == {"ok": False}
        assert client.post(f"{path}/continue", json={"options": {"grant": "did:cid:grant", "changes": {"text": "Continued."}}}).json() == {"did": "did:cid:continued"}
        assert client.post(f"{path}/continue").json() == {"did": "did:cid:continued"}
        assert client.get(f"{path}/status").json() == {"publication": None}
        assert calls == [
            ("memeplex_edit", identifier, fields, {"body": "Text."}),
            ("memeplex_withdraw", identifier, {}),
            ("memeplex_withdraw", identifier, {"identity": "second"}),
            ("memeplex_withdraw", identifier, {"identity": ["a", "b"]}),
            ("memeplex_hand_over", identifier, "did:cid:grant", {}),
            ("memeplex_hand_over", identifier, None, {"identity": "second"}),
            ("memeplex_hand_over", identifier, None, {}),
            ("memeplex_continue", identifier, {"grant": "did:cid:grant", "changes": {"text": "Continued."}}),
            ("memeplex_continue", identifier, None),
            ("memeplex_status", identifier),
        ]


def test_credential_dmail_and_notice_routes_pass_the_identity_named(monkeypatch):
    calls = []

    def record(name, result):
        async def call(*args):
            calls.append((name, *args))
            return result

        monkeypatch.setattr(app_module.service, name, call)

    record("get_credential", None)
    record("update_credential", True)
    record("list_dmail", {})
    record("send_dmail", "did:cid:notice")
    record("file_dmail", True)
    record("add_dmail_attachment", True)
    record("refresh_notices", True)
    client = _cashu_client()
    vc = {"credentialSubject": {"id": "did:cid:bob"}}

    assert client.get("/api/v1/credentials/held/did:cid:vc", params={"identity": "Herald"}).status_code == 200
    assert client.get("/api/v1/credentials/held/did:cid:vc").status_code == 200
    assert client.get("/api/v1/credentials/held/did:cid:vc?identity=a&identity=b").status_code == 200
    assert client.post("/api/v1/credentials/issued/did:cid:vc", json={"credential": vc, "identity": "Herald"}).status_code == 200
    assert client.post("/api/v1/credentials/issued/did:cid:vc", json={"credential": vc}).status_code == 200
    assert client.get("/api/v1/dmail", params={"identity": "Herald"}).status_code == 200
    assert client.get("/api/v1/dmail").status_code == 200
    assert client.post("/api/v1/dmail/did:cid:dmail/send", json={"identity": "Herald"}).status_code == 200
    assert client.post("/api/v1/dmail/did:cid:dmail/send").status_code == 200
    assert client.post("/api/v1/dmail/did:cid:dmail/file", json={"tags": ["inbox"], "identity": "Herald"}).status_code == 200
    assert client.post(
        "/api/v1/dmail/did:cid:dmail/attachments",
        content=b"abc",
        headers={"Content-Type": "application/octet-stream", "X-Options": '{"name":"a.txt","identity":"Herald"}'},
    ).status_code == 200
    assert client.post("/api/v1/notices/refresh", json={"identity": "Herald"}).status_code == 200
    assert client.post("/api/v1/notices/refresh").status_code == 200
    assert calls == [
        ("get_credential", "did:cid:vc", {"identity": "Herald"}),
        ("get_credential", "did:cid:vc", {}),
        ("get_credential", "did:cid:vc", {"identity": ["a", "b"]}),
        ("update_credential", "did:cid:vc", vc, {"identity": "Herald"}),
        ("update_credential", "did:cid:vc", vc, {}),
        ("list_dmail", {"identity": "Herald"}),
        ("list_dmail", {}),
        ("send_dmail", "did:cid:dmail", {"identity": "Herald"}),
        ("send_dmail", "did:cid:dmail", {}),
        ("file_dmail", "did:cid:dmail", ["inbox"], {"identity": "Herald"}),
        ("add_dmail_attachment", "did:cid:dmail", "a.txt", b"abc", {"identity": "Herald"}),
        ("refresh_notices", {"identity": "Herald"}),
        ("refresh_notices", {}),
    ]


@pytest.mark.parametrize("error, status", [
    (MemeplexUnavailableError("this node runs no Memeplex indexer"), 503),
    (KeymasterError("Keymaster: the node's Memeplex indexer answered 429"), 400),
    (KeymasterError("Invalid parameter: did: a DID or an alias is needed"), 400),
    (UnknownIDError("Unknown ID"), 404),
])
def test_memeplex_errors_dispatch_like_the_typescript_service(monkeypatch, error, status):
    async def fail(*args):
        raise error

    monkeypatch.setattr(app_module.service, "memeplex_status", fail)
    response = _cashu_client().get("/api/v1/memeplex/objects/did:cid:object/status")

    assert response.status_code == status
    assert response.json() == {"error": str(error)}


def test_cashu_errors_dispatch_like_the_typescript_service():
    client = _client()
    assert client.get("/cashu-unavailable").status_code == 503
    assert client.get("/cashu-state").status_code == 400
    assert client.get("/lightning-state").status_code == 400


def _cashu_client() -> TestClient:
    app = FastAPI()
    for exc_type, handler in app_module.app.exception_handlers.items():
        app.add_exception_handler(exc_type, handler)
    app.include_router(app_module.protected_api)
    app.dependency_overrides[app_module.require_admin_key] = lambda: None
    return TestClient(app, raise_server_exceptions=False)


def test_cashu_routes_accept_a_request_with_no_body(monkeypatch):
    calls = []

    async def add_cashu(name):
        calls.append(("add", name))
        return {"url": "https://mint.example"}

    async def get_cashu_balance(mint, name):
        calls.append(("balance", mint, name))
        return {"spendable": 0}

    async def remove_cashu(force, name):
        calls.append(("remove", force, name))
        return True

    monkeypatch.setattr(app_module.service, "add_cashu", add_cashu)
    monkeypatch.setattr(app_module.service, "get_cashu_balance", get_cashu_balance)
    monkeypatch.setattr(app_module.service, "remove_cashu", remove_cashu)
    client = _cashu_client()

    assert client.post("/api/v1/cashu").status_code == 200
    assert client.post("/api/v1/cashu/balance").status_code == 200
    assert client.delete("/api/v1/cashu").json() == {"ok": True}
    assert calls == [("add", None), ("balance", None, None), ("remove", None, None)]


def test_cashu_routes_leave_a_missing_field_to_the_wallet(monkeypatch):
    async def send_cashu(amount, mint, name):
        raise KeymasterError(f"Invalid parameter: amount {amount}")

    monkeypatch.setattr(app_module.service, "send_cashu", send_cashu)

    response = _cashu_client().post("/api/v1/cashu/send")

    assert response.status_code == 400
    assert response.json() == {"error": "Invalid parameter: amount None"}


def test_lightning_routes_accept_a_request_with_no_body(monkeypatch):
    routes = [
        ("POST", "/api/v1/lightning", "add_lightning", {"url": "https://drawbridge.example"}),
        ("DELETE", "/api/v1/lightning", "remove_lightning", True),
        ("POST", "/api/v1/lightning/balance", "get_lightning_balance", {"balance": 0}),
        ("POST", "/api/v1/lightning/publish", "publish_lightning", True),
        ("POST", "/api/v1/lightning/unpublish", "unpublish_lightning", True),
        ("POST", "/api/v1/lightning/payments", "get_lightning_payments", []),
    ]
    calls = []

    def stub(name, result):
        # remove_lightning also takes force, absent here like the identity.
        async def method(identifier, *absent):
            assert not any(absent)
            calls.append((name, identifier))
            return result

        return method

    for _, _, name, result in routes:
        monkeypatch.setattr(app_module.service, name, stub(name, result))
    client = _cashu_client()

    for method, path, _, _ in routes:
        assert client.request(method, path).status_code == 200, path

    assert calls == [(name, None) for _, _, name, _ in routes]


# The real Keymaster, whose validation runs before it touches the wallet or
# Gatekeeper, so that this checks the status the service actually gives.
def _lightning_validation_client(monkeypatch) -> TestClient:
    keymaster = Keymaster(gatekeeper=object(), wallet_store=object(), passphrase="passphrase")
    monkeypatch.setattr(app_module.service, "keymaster", keymaster)
    return _cashu_client()


@pytest.mark.parametrize(
    ("path", "body", "field"),
    [
        ("/lightning/invoice", {"memo": "coffee"}, "amount"),
        ("/lightning/pay", {"id": "Bob"}, "bolt11"),
        ("/lightning/payment", {"id": "Bob"}, "paymentHash"),
        ("/lightning/decode", {}, "bolt11"),
        ("/lightning/zap", {"amount": 100}, "did"),
        ("/lightning/zap", {"did": "NotAKnownAlias"}, "amount"),
    ],
)
def test_lightning_routes_answer_400_for_a_missing_field(monkeypatch, path, body, field):
    response = _lightning_validation_client(monkeypatch).post(f"/api/v1{path}", json=body)

    assert response.status_code == 400
    assert response.json() == {"error": f"Invalid parameter: {field}"}


@pytest.mark.parametrize(
    ("path", "field"),
    [
        ("/lightning/invoice", "amount"),
        ("/lightning/pay", "bolt11"),
        ("/lightning/payment", "paymentHash"),
        ("/lightning/decode", "bolt11"),
        ("/lightning/zap", "did"),
    ],
)
def test_lightning_routes_answer_400_with_no_body(monkeypatch, path, field):
    response = _lightning_validation_client(monkeypatch).post(f"/api/v1{path}")

    assert response.status_code == 400
    assert response.json() == {"error": f"Invalid parameter: {field}"}


def test_a_name_with_a_slash_is_taken_for_another_name_and_an_action(monkeypatch):
    """Why a new name may hold no slash (#1758).

    A path is decoded before a route is chosen, so a request to resolve the
    name ``Alice/check`` is a request to check the name ``Alice``, and a name
    with a slash anywhere else matches no route that takes one segment.
    """
    calls = []

    async def resolve(identifier, options=None):
        calls.append(("resolve", identifier))
        return {"didDocument": {"id": "did:cid:alice"}}

    async def check(identifier):
        calls.append(("check", identifier))
        return {"did": "did:cid:alice", "issues": [], "canRepair": False}

    monkeypatch.setattr(app_module.service, "resolve_did", resolve)
    monkeypatch.setattr(app_module.service, "check_did", check)
    app = FastAPI()
    app.include_router(app_module.protected_api)
    app.dependency_overrides[app_module.require_admin_key] = lambda: None
    client = TestClient(app)

    answer = client.get(f"/api/v1/did/{quote('Alice/check', safe='')}")
    assert answer.status_code == 200
    assert "report" in answer.json() and "docs" not in answer.json()
    assert calls == [("check", "Alice")]

    assert client.get(f"/api/v1/did/{quote('team/alice', safe='')}").status_code == 404
    assert calls == [("check", "Alice")]

    # A name with none is resolved.
    assert client.get("/api/v1/did/Alice").status_code == 200
    assert calls[-1] == ("resolve", "Alice")


def test_vault_item_and_attachment_routes_take_a_name_with_slashes(monkeypatch):
    """A wallet names a login for the address of its service (#1758)."""
    calls = []

    async def get_item(identifier, name, options=None):
        calls.append(("get", identifier, name))
        return b"x"

    async def remove_item(identifier, name):
        calls.append(("remove", identifier, name))
        return True

    async def get_attachment(identifier, name):
        calls.append(("attachment", identifier, name))
        return b"y"

    async def remove_attachment(identifier, name):
        calls.append(("unattach", identifier, name))
        return True

    monkeypatch.setattr(app_module.service, "get_vault_item", get_item)
    monkeypatch.setattr(app_module.service, "remove_vault_item", remove_item)
    monkeypatch.setattr(app_module.service, "get_dmail_attachment", get_attachment)
    monkeypatch.setattr(app_module.service, "remove_dmail_attachment", remove_attachment)
    app = FastAPI()
    app.include_router(app_module.protected_api)
    app.dependency_overrides[app_module.require_admin_key] = lambda: None
    client = TestClient(app)

    for name in ["login: https://example.org/sign-in", "docs/readme.md", "plain.txt"]:
        path = quote(name, safe="")
        assert client.get(f"/api/v1/vaults/vault/items/{path}").content == b"x"
        assert client.delete(f"/api/v1/vaults/vault/items/{path}").json() == {"ok": True}
        assert client.get(f"/api/v1/dmail/mail/attachments/{path}").content == b"y"
        assert client.delete(f"/api/v1/dmail/mail/attachments/{path}").json() == {"ok": True}
        assert calls[-4:] == [
            ("get", "vault", name), ("remove", "vault", name), ("attachment", "mail", name), ("unattach", "mail", name),
        ]

    # Listing a vault's items is still its own route.
    async def list_items(identifier, options=None):
        return {"a": {}}

    monkeypatch.setattr(app_module.service, "list_vault_items", list_items)
    assert client.get("/api/v1/vaults/vault/items").json() == {"items": {"a": {}}}


def test_a_stored_name_with_a_slash_is_read_removed_and_renamed(monkeypatch):
    """A wallet may hold a name made before a slash was refused (#1758)."""
    calls = []

    def recording(what, answer):
        async def call(*args):
            calls.append((what, *args))
            return answer
        return call

    monkeypatch.setattr(app_module.service, "resolve_did", recording("resolve", {"didDocument": {}}))
    monkeypatch.setattr(app_module.service, "remove_id", recording("remove", True))
    monkeypatch.setattr(app_module.service, "rename_id", recording("rename", True))
    monkeypatch.setattr(app_module.service, "get_alias", recording("alias", "did:cid:alice"))
    monkeypatch.setattr(app_module.service, "remove_alias", recording("unalias", True))
    monkeypatch.setattr(app_module.service, "backup_id", recording("backup", True))
    monkeypatch.setattr(app_module.service, "get_current_id", recording("current", "Alice"))
    app = FastAPI()
    app.include_router(app_module.protected_api)
    app.dependency_overrides[app_module.require_admin_key] = lambda: None
    client = TestClient(app)

    for name in ["team/alice", "a/b/c", "Alice"]:
        path = quote(name, safe="")
        assert client.get(f"/api/v1/ids/{path}").status_code == 200
        assert client.post(f"/api/v1/ids/{path}/rename", json={"name": "new"}).json() == {"ok": True}
        assert client.delete(f"/api/v1/ids/{path}").json() == {"ok": True}
        assert client.get(f"/api/v1/aliases/{path}").json() == {"did": "did:cid:alice"}
        assert client.delete(f"/api/v1/aliases/{path}").json() == {"ok": True}
        assert calls[-5:] == [
            ("resolve", name), ("rename", name, "new"), ("remove", name), ("alias", name), ("unalias", name),
        ]

    # The routes beside them are still their own.
    assert client.get("/api/v1/ids/current").json() == {"current": "Alice"}
    assert client.post("/api/v1/ids/Alice/backup").json() == {"ok": True}
    assert calls[-2:] == [("current",), ("backup", "Alice")]


def test_a_full_registry_queue_dispatches_to_503():
    response = _client().get("/gatekeeper-queue-full")

    assert response.status_code == 503
    assert response.json() == {"error": "Error: Queue full: registry BTC:signet has 2 operations waiting to be anchored"}


def test_nip44_identity_and_error_dispatch(monkeypatch):
    async def decrypt(peer, ciphertext, name):
        assert (peer, ciphertext) == ("a", "payload")
        if name == "missing":
            raise WalletNotFoundError("wallet store is empty")
        if name == "fault":
            raise RuntimeError("storage unavailable")
        if name == "invalid":
            raise KeymasterError("Invalid parameter: ciphertext")
        return name or "current"

    monkeypatch.setattr(app_module.service, "nip44_decrypt", decrypt)
    app = FastAPI(exception_handlers=app_module.app.exception_handlers)
    app.include_router(app_module.protected_api)
    app.dependency_overrides[app_module.require_admin_key] = lambda: None
    client = TestClient(app, raise_server_exceptions=False)
    path = "/api/v1/nostr/nip44/decrypt"
    body = {"peer": "a", "ciphertext": "payload"}
    response = client.post(path, json=body)
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {"result": "current"}
    assert client.post(path, json={**body, "id": "alice"}).json() == {"result": "alice"}
    for name, status in [("invalid", 400), ("missing", 404), ("fault", 500)]:
        assert client.post(path, json={**body, "id": name}).status_code == status
