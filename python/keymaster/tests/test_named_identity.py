"""A service that shares a Keymaster names the identity it acts as in each
call, and the identity that is current for the wallet's other callers stays as
it was (#2376). The same cases as tests/keymaster/named-identity.test.ts."""

from __future__ import annotations

import pytest

from keymaster import DmailTags, KeymasterError, NoticeTags

from .helpers import run

INVALID = ["", 7, {}, ["Herald"]]


def test_credentials_as_a_named_identity(testbed):
    keymaster = testbed.keymaster
    herald = run(keymaster.create_id("Herald"))
    bob = run(keymaster.create_id("Bob"))
    run(keymaster.create_id("Other"))

    bound = run(keymaster.bind_credential(bob, {"claims": {"name": "bob@example.org"}, "identity": "Herald"}))
    assert bound["issuer"] == herald

    did = run(keymaster.issue_credential(bound, {"controller": "Herald"}))
    assert run(keymaster.resolve_did(did))["didDocument"]["controller"] == herald

    vc = run(keymaster.get_credential(did, {"identity": "Herald"}))
    assert vc["issuer"] == herald
    assert vc["id"] == did
    with pytest.raises(Exception):
        run(keymaster.get_credential(did))

    vc["credentialSubject"]["name"] = "robert@example.org"
    assert run(keymaster.update_credential(did, vc, {"identity": "Herald"})) is True
    assert run(keymaster.get_credential(did, {"identity": "Bob"}))["credentialSubject"]["name"] == "robert@example.org"
    assert run(keymaster.verify_proof(run(keymaster.get_credential(did, {"identity": "Herald"})))) is True

    assert run(keymaster.revoke_credential(did)) is True
    assert run(keymaster.get_current_id()) == "Other"


def test_issue_with_a_schema_as_a_named_identity(testbed):
    keymaster = testbed.keymaster
    herald = run(keymaster.create_id("Herald"))
    bob = run(keymaster.create_id("Bob"))
    schema = run(keymaster.create_schema())
    run(keymaster.create_id("Other"))

    did = run(keymaster.issue_credential({}, {"controller": "Herald", "schema": schema, "subject": bob}))
    assert run(keymaster.get_credential(did, {"identity": "Herald"}))["issuer"] == herald
    assert run(keymaster.get_current_id()) == "Other"


def test_issue_refuses_an_issuer_other_than_the_identity_named(testbed):
    keymaster = testbed.keymaster
    bob = run(keymaster.create_id("Bob"))
    run(keymaster.create_id("Herald"))
    run(keymaster.create_id("Other"))

    bound = run(keymaster.bind_credential(bob, {"claims": {"name": "bob"}}))
    with pytest.raises(KeymasterError, match="Invalid parameter: credential.issuer"):
        run(keymaster.issue_credential(bound, {"controller": "Herald"}))


def test_credentials_refuse_an_invalid_identity(testbed):
    keymaster = testbed.keymaster
    bob = run(keymaster.create_id("Bob"))
    bound = run(keymaster.bind_credential(bob, {"claims": {"name": "bob"}}))
    did = run(keymaster.issue_credential(bound))
    vc = run(keymaster.get_credential(did))

    for identity in INVALID:
        with pytest.raises(KeymasterError, match="Invalid parameter: identity"):
            run(keymaster.bind_credential(bob, {"identity": identity}))
        with pytest.raises(KeymasterError, match="Invalid parameter: identity"):
            run(keymaster.get_credential(did, {"identity": identity}))
        with pytest.raises(KeymasterError, match="Invalid parameter: identity"):
            run(keymaster.update_credential(did, vc, {"identity": identity}))
        with pytest.raises(KeymasterError, match="Invalid parameter: controller"):
            run(keymaster.issue_credential(bound, {"controller": identity}))


def test_dmail_as_named_identities(testbed):
    keymaster = testbed.keymaster
    herald = run(keymaster.create_id("Herald"))
    bob = run(keymaster.create_id("Bob"))
    run(keymaster.create_id("Other"))

    did = run(keymaster.create_dmail(
        {"to": [bob], "cc": [], "subject": "From email", "body": "Hello Bob"},
        {"registry": "hyperswarm", "controller": "Herald"},
    ))
    assert run(keymaster.resolve_did(did))["didDocument"]["controller"] == herald

    assert run(keymaster.add_dmail_attachment(did, "note.txt", b"attached", {"identity": "Herald"})) is True
    notice = run(keymaster.send_dmail(did, {"identity": "Herald"}))
    assert notice
    assert run(keymaster.resolve_did(notice))["didDocument"]["controller"] == herald

    sent = run(keymaster.list_dmail({"identity": "Herald"}))
    assert sent[did]["tags"] == [DmailTags.SENT]
    assert list(sent[did]["attachments"]) == ["note.txt"]
    assert run(keymaster.list_dmail()) == {}

    assert run(keymaster.refresh_notices({"identity": "Bob"})) is True
    wallet = run(keymaster.load_wallet())
    assert wallet["ids"]["Bob"]["notices"][notice]["tags"] == [NoticeTags.DMAIL]
    assert "notices" not in wallet["ids"]["Other"]

    inbox = run(keymaster.list_dmail({"identity": "Bob"}))
    assert inbox[did]["tags"] == [DmailTags.INBOX, DmailTags.UNREAD]
    assert inbox[did]["message"]["body"] == "Hello Bob"

    assert run(keymaster.file_dmail(did, [DmailTags.INBOX], {"identity": "Bob"})) is True
    assert run(keymaster.list_dmail({"identity": "Bob"}))[did]["tags"] == [DmailTags.INBOX]

    assert run(keymaster.get_current_id()) == "Other"


def test_imports_a_ballot_for_the_poll_owner_named(testbed):
    keymaster = testbed.keymaster
    run(keymaster.create_id("Owner"))
    voter = run(keymaster.create_id("Voter"))

    run(keymaster.set_current_id("Owner"))
    template = run(keymaster.poll_template())
    poll = run(keymaster.create_poll(template))
    run(keymaster.add_poll_voter(poll, voter))

    run(keymaster.set_current_id("Voter"))
    ballot = run(keymaster.vote_poll(poll, 1))
    run(keymaster.send_ballot(ballot, poll))

    run(keymaster.create_id("Other"))
    assert run(keymaster.refresh_notices({"identity": "Owner"})) is True

    wallet = run(keymaster.load_wallet())
    tags = [notice["tags"] for notice in (wallet["ids"]["Owner"].get("notices") or {}).values()]
    assert tags == [[NoticeTags.BALLOT]]
    assert run(keymaster.get_current_id()) == "Other"


def test_dmail_refuses_an_invalid_identity(testbed):
    keymaster = testbed.keymaster
    bob = run(keymaster.create_id("Bob"))
    run(keymaster.create_id("Herald"))
    did = run(keymaster.create_dmail({"to": [bob], "cc": [], "subject": "subject", "body": "body"}))

    for identity in INVALID:
        with pytest.raises(KeymasterError, match="Invalid parameter: controller"):
            run(keymaster.create_dmail({"to": [bob], "cc": [], "subject": "s", "body": "b"}, {"controller": identity}))
        with pytest.raises(KeymasterError, match="Invalid parameter: identity"):
            run(keymaster.add_dmail_attachment(did, "a.txt", b"a", {"identity": identity}))
        with pytest.raises(KeymasterError, match="Invalid parameter: identity"):
            run(keymaster.send_dmail(did, {"identity": identity}))
        with pytest.raises(KeymasterError, match="Invalid parameter: identity"):
            run(keymaster.list_dmail({"identity": identity}))
        with pytest.raises(KeymasterError, match="Invalid parameter: identity"):
            run(keymaster.file_dmail(did, ["inbox"], {"identity": identity}))
        with pytest.raises(KeymasterError, match="Invalid parameter: identity"):
            run(keymaster.refresh_notices({"identity": identity}))
