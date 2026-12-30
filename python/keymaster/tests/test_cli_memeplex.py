"""The Memeplex commands of the Python CLI: what each passes to Keymaster,
prints and exits with. tests/keymaster/memeplex-cli.test.ts is this file for
scripts/archon-cli.js, and test_memeplex.py is what Keymaster makes of an
object.
"""

from __future__ import annotations

import base64
import json
from pathlib import Path
from typing import Any

import pytest

from keymaster import MemeplexUnavailableError, cli

from .test_cli_grant import _keymaster

OBJECT = "did:cid:object"
REQUEST = {"did": "did:cid:request", "link": "archon://auth?grant=did:cid:request", "request": {"v": 1, "name": "Agent", "registries": ["BTC:mainnet"]}}
PUBLICATION = {"state": "published", "did": OBJECT, "versions": [{"outcome": "attributed", "type": "create"}], "current": 0, "memeplex": {"v": 1, "kind": "post"}}
BODY = "# An article\r\n\r\nIts text: ünïcödé.\n"
# Files whose bytes are not text, so that reading them as text would change them.
PDF = bytes([0x25, 0x50, 0x44, 0x46, 0x2D, 0x31, 0x2E, 0x37, 0x0A, 0xFF, 0xFE, 0x00, 0x80])
SOURCE = bytes([0x1F, 0x8B, 0x08, 0x00, 0xFF, 0x00, 0xC3, 0x28])
FILES = {"pdf": base64.b64encode(PDF).decode(), "source": base64.b64encode(SOURCE).decode()}
FILE_ARGS = ["--pdf", "paper.pdf", "--source", "source.tar.gz"]


class _Gatekeeper:
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        pass

    async def connect(self, **kwargs: Any) -> None:
        return None

    async def close(self) -> None:
        return None


def _run(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, argv: list[str], keymaster: type) -> int:
    wallet = tmp_path / "wallet.json"
    wallet.write_text(json.dumps({"version": 2, "seed": {}}))
    (tmp_path / "post.json").write_text(json.dumps({"kind": "post", "title": "An article"}))
    (tmp_path / "body.md").write_bytes(BODY.encode("utf-8"))
    (tmp_path / "paper.pdf").write_bytes(PDF)
    (tmp_path / "source.tar.gz").write_bytes(SOURCE)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("ARCHON_PASSPHRASE", "passphrase")
    monkeypatch.setenv("ARCHON_WALLET_PATH", str(wallet))
    monkeypatch.setattr(cli, "GatekeeperClient", _Gatekeeper)
    monkeypatch.setattr(cli, "Keymaster", keymaster)
    return cli.main(argv)


def test_request_grant_passes_the_name_and_the_lists_given_and_prints_the_request(monkeypatch, tmp_path, capsys):
    stub = _keymaster(memeplex_request_grant=REQUEST)
    argv = ["memeplex-request-grant", "Agent", "--registries", "BTC:mainnet, ETH:mainnet", "--actions", "memeplex:post"]

    assert _run(monkeypatch, tmp_path, argv, stub) == 0
    assert json.loads(capsys.readouterr().out) == REQUEST
    assert stub.calls == [("memeplex_request_grant", ("Agent", {"registries": ["BTC:mainnet", "ETH:mainnet"], "actions": ["memeplex:post"]}))]


def test_request_grant_leaves_the_lists_to_keymaster_when_none_are_given(monkeypatch, tmp_path, capsys):
    stub = _keymaster(memeplex_request_grant=REQUEST)

    assert _run(monkeypatch, tmp_path, ["memeplex-request-grant", "Agent"], stub) == 0
    assert stub.calls == [("memeplex_request_grant", ("Agent", {}))]


def test_publish_passes_the_fields_of_the_file_the_grant_and_the_text_of_the_body_and_prints_the_did_alone(monkeypatch, tmp_path, capsys):
    stub = _keymaster(memeplex_publish=OBJECT)

    assert _run(monkeypatch, tmp_path, ["memeplex-publish", "post.json", "--grant", "did:cid:grant", "--body", "body.md"], stub) == 0
    assert capsys.readouterr().out == f"{OBJECT}\n"
    # The body as it is in the file, line endings included.
    assert stub.calls == [("memeplex_publish", ({"kind": "post", "title": "An article"}, {"grant": "did:cid:grant", "body": BODY}))]


def test_publish_passes_the_registry_for_an_object_under_the_current_ids_own_key(monkeypatch, tmp_path, capsys):
    stub = _keymaster(memeplex_publish=OBJECT)

    assert _run(monkeypatch, tmp_path, ["memeplex-publish", "post.json", "-r", "BTC:mainnet"], stub) == 0
    assert stub.calls == [("memeplex_publish", ({"kind": "post", "title": "An article"}, {"registry": "BTC:mainnet"}))]


def test_publish_fails_with_the_refusal_keymaster_gives(monkeypatch, tmp_path, capsys):
    stub = _keymaster(memeplex_publish=cli.KeymasterError("Invalid parameter: not a valid post: schema"))

    assert _run(monkeypatch, tmp_path, ["memeplex-publish", "post.json", "-r", "BTC:mainnet"], stub) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "not a valid post: schema" in captured.err


def test_publish_fails_before_calling_keymaster_when_the_file_cannot_be_read(monkeypatch, tmp_path, capsys):
    stub = _keymaster(memeplex_publish=OBJECT)

    assert _run(monkeypatch, tmp_path, ["memeplex-publish", "missing.json", "-r", "BTC:mainnet"], stub) == 1
    assert "missing.json" in capsys.readouterr().err
    assert stub.calls == []


def test_edit_passes_the_fields_and_the_body_and_prints_ok(monkeypatch, tmp_path, capsys):
    stub = _keymaster(memeplex_edit=True)

    assert _run(monkeypatch, tmp_path, ["memeplex-edit", OBJECT, "post.json", "--body", "body.md"], stub) == 0
    assert capsys.readouterr().out == "OK\n"
    assert stub.calls == [("memeplex_edit", (OBJECT, {"kind": "post", "title": "An article"}, {"body": BODY}))]


@pytest.mark.parametrize("argv, method", [
    (["memeplex-edit", OBJECT, "post.json"], "memeplex_edit"),
    (["memeplex-withdraw", OBJECT], "memeplex_withdraw"),
    (["memeplex-hand-over", OBJECT], "memeplex_hand_over"),
])
def test_a_write_the_node_did_not_accept_fails_the_command(monkeypatch, tmp_path, capsys, argv, method):
    stub = _keymaster(**{method: False})

    assert _run(monkeypatch, tmp_path, argv, stub) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == "Update failed\n"


def test_withdraw_withdraws_and_prints_ok(monkeypatch, tmp_path, capsys):
    stub = _keymaster(memeplex_withdraw=True)

    assert _run(monkeypatch, tmp_path, ["memeplex-withdraw", OBJECT], stub) == 0
    assert capsys.readouterr().out == "OK\n"
    assert stub.calls == [("memeplex_withdraw", (OBJECT, {}))]


def test_withdraw_acts_as_the_identity_named(monkeypatch, tmp_path, capsys):
    stub = _keymaster(memeplex_withdraw=True)

    assert _run(monkeypatch, tmp_path, ["memeplex-withdraw", OBJECT, "--identity", "second"], stub) == 0
    assert capsys.readouterr().out == "OK\n"
    assert stub.calls == [("memeplex_withdraw", (OBJECT, {"identity": "second"}))]


@pytest.mark.parametrize("grant, passed, options", [
    ([], None, {}),
    (["did:cid:grant"], "did:cid:grant", {}),
    (["did:cid:grant", "--identity", "second"], "did:cid:grant", {"identity": "second"}),
])
def test_hand_over_passes_the_grant_named(monkeypatch, tmp_path, capsys, grant, passed, options):
    stub = _keymaster(memeplex_hand_over=True)

    assert _run(monkeypatch, tmp_path, ["memeplex-hand-over", OBJECT, *grant], stub) == 0
    assert capsys.readouterr().out == "OK\n"
    assert stub.calls == [("memeplex_hand_over", (OBJECT, passed, options))]


def test_continue_passes_the_changes_the_grant_the_version_and_the_body_and_prints_the_did(monkeypatch, tmp_path, capsys):
    stub = _keymaster(memeplex_continue="did:cid:continued")

    argv = ["memeplex-continue", OBJECT, "post.json", "--grant", "did:cid:grant", "--version-id", "bagaaieraversion", "--body", "body.md"]
    assert _run(monkeypatch, tmp_path, argv, stub) == 0
    assert capsys.readouterr().out == "did:cid:continued\n"
    assert stub.calls == [("memeplex_continue", (OBJECT, {
        "grant": "did:cid:grant", "versionId": "bagaaieraversion", "changes": {"kind": "post", "title": "An article"}, "body": BODY,
    }))]


def test_publish_edit_and_continue_pass_the_bytes_of_the_pdf_and_the_source_in_base64(monkeypatch, tmp_path, capsys):
    stub = _keymaster(memeplex_publish=OBJECT, memeplex_edit=True, memeplex_continue="did:cid:continued")

    assert _run(monkeypatch, tmp_path, ["memeplex-publish", "post.json", "-r", "BTC:mainnet", *FILE_ARGS], stub) == 0
    assert _run(monkeypatch, tmp_path, ["memeplex-edit", OBJECT, "post.json", *FILE_ARGS], stub) == 0
    assert _run(monkeypatch, tmp_path, ["memeplex-continue", OBJECT, *FILE_ARGS], stub) == 0
    assert stub.calls == [
        ("memeplex_publish", ({"kind": "post", "title": "An article"}, {"registry": "BTC:mainnet", **FILES})),
        ("memeplex_edit", (OBJECT, {"kind": "post", "title": "An article"}, FILES)),
        ("memeplex_continue", (OBJECT, FILES)),
    ]


def test_continue_passes_no_options_when_none_are_given(monkeypatch, tmp_path, capsys):
    stub = _keymaster(memeplex_continue="did:cid:continued")

    assert _run(monkeypatch, tmp_path, ["memeplex-continue", OBJECT], stub) == 0
    assert capsys.readouterr().out == "did:cid:continued\n"
    assert stub.calls == [("memeplex_continue", (OBJECT, {}))]


def test_status_says_why_a_continuation_does_not_count(monkeypatch, tmp_path, capsys):
    unchained = {"state": "none", "did": OBJECT, "continuation": "not-successor"}
    stub = _keymaster(memeplex_status=unchained)

    assert _run(monkeypatch, tmp_path, ["memeplex-status", OBJECT], stub) == 0
    captured = capsys.readouterr()
    assert json.loads(captured.out) == unchained
    assert captured.err == f"{OBJECT} continues another object and is not part of its publication: not-successor\n"


def test_status_prints_what_the_indexer_reports(monkeypatch, tmp_path, capsys):
    stub = _keymaster(memeplex_status=PUBLICATION)

    assert _run(monkeypatch, tmp_path, ["memeplex-status", OBJECT], stub) == 0
    captured = capsys.readouterr()
    assert json.loads(captured.out) == PUBLICATION
    assert captured.err == ""
    assert stub.calls == [("memeplex_status", (OBJECT,))]


def test_status_prints_null_and_says_so_when_the_indexer_has_no_attributed_publication(monkeypatch, tmp_path, capsys):
    stub = _keymaster(memeplex_status=None)

    assert _run(monkeypatch, tmp_path, ["memeplex-status", OBJECT], stub) == 0
    captured = capsys.readouterr()
    assert captured.out == "null\n"
    assert captured.err == f"The node's Memeplex indexer has no attributed publication of {OBJECT}\n"


def test_status_fails_when_the_node_cannot_say(monkeypatch, tmp_path, capsys):
    stub = _keymaster(memeplex_status=MemeplexUnavailableError("this node runs no Memeplex indexer"))

    assert _run(monkeypatch, tmp_path, ["memeplex-status", OBJECT], stub) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "Memeplex indexer unavailable: this node runs no Memeplex indexer" in captured.err
