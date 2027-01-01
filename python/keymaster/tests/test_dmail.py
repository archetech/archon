from __future__ import annotations

import pytest

from keymaster import DmailTags, KeymasterError

from .helpers import run


def test_verify_tag_list_and_recipients(testbed, monkeypatch: pytest.MonkeyPatch):
    keymaster = testbed.keymaster
    alice = run(keymaster.create_id("Alice"))
    bob = run(keymaster.create_id("Bob"))
    asset = run(keymaster.create_asset({"mock": True}, {"alias": "Asset"}))

    assert keymaster.verify_tag_list(["tag1", "tag2", "tag2", "tag3"]) == ["tag1", "tag2", "tag3"]

    with pytest.raises(KeymasterError, match="Invalid parameter: tags"):
        keymaster.verify_tag_list(123)  # type: ignore[arg-type]

    with pytest.raises(KeymasterError, match="Invalid parameter: Invalid tag: 'tag 2'"):
        keymaster.verify_tag_list(["tag1", "tag 2"])

    async def fake_check_address(address: str):
        assert address == "atlas@archon.social"
        return {"address": address, "status": "claimed", "available": False, "did": bob}

    monkeypatch.setattr(keymaster, "check_address", fake_check_address)

    verified = run(keymaster.verify_recipient_list([alice, "atlas@archon.social"]))
    assert verified == [alice, bob]
    assert "atlas@archon.social" not in run(keymaster.list_aliases())

    with pytest.raises(KeymasterError, match="Invalid parameter: Invalid recipient type: int"):
        run(keymaster.verify_recipient_list([1]))  # type: ignore[list-item]

    with pytest.raises(KeymasterError, match="Invalid parameter: Invalid recipient: Asset"):
        run(keymaster.verify_recipient_list(["Asset"]))

    assert asset.startswith("did:")


def test_create_dmail_without_cc(testbed):
    # #424: a message with no cc field failed with "Invalid parameter: list" --
    # verify_recipient_list rejecting None, reported under the name of its own
    # argument rather than the field the caller left out.
    keymaster = testbed.keymaster
    run(keymaster.create_id("Alice"))

    did = run(keymaster.create_dmail({
        "to": ["Alice"],
        "subject": "Re: test",
        "body": "RSVP confirmed.",
    }))

    assert did
    # Normalised on the way in, so readers never see the absence.
    assert run(keymaster.get_dmail_message(did))["cc"] == []


def test_create_dmail_rejects_a_present_cc_that_is_not_a_list(testbed):
    # Only an ABSENT cc defaults. This matrix must match the TypeScript one in
    # tests/keymaster/dmail.test.ts exactly: an earlier version of this fix used
    # `.get("cc") or []` here, which accepted None, "", 0 and False while
    # TypeScript rejected them.
    keymaster = testbed.keymaster
    run(keymaster.create_id("Alice"))

    for cc in [None, "", 0, False, "Bob", 42, {}]:
        with pytest.raises(KeymasterError) as excinfo:
            run(keymaster.create_dmail({"to": ["Alice"], "cc": cc, "subject": "s", "body": "b"}))
        assert str(excinfo.value) == "Invalid parameter: dmail.cc"


def test_create_dmail_names_the_field_for_a_bad_recipient_list(testbed):
    keymaster = testbed.keymaster
    run(keymaster.create_id("Alice"))

    for message, field in [
        ({"to": "Alice", "subject": "s", "body": "b"}, "dmail.to"),
        ({"to": ["Alice"], "cc": "Bob", "subject": "s", "body": "b"}, "dmail.cc"),
    ]:
        with pytest.raises(KeymasterError) as excinfo:
            run(keymaster.create_dmail(message))
        assert str(excinfo.value) == f"Invalid parameter: {field}"


def test_create_list_send_and_import_dmail(testbed):
    keymaster = testbed.keymaster
    alice = run(keymaster.create_id("Alice"))
    bob = run(keymaster.create_id("Bob"))

    message = {
        "to": ["Alice"],
        "cc": ["Bob"],
        "subject": "Test Dmail",
        "body": "Hello from dmail.",
    }

    did = run(keymaster.create_dmail(message))
    attachment = b"This is a mock binary document."
    assert run(keymaster.add_dmail_attachment(did, "doc.txt", attachment)) is True

    dmail = run(keymaster.list_dmail())
    assert dmail[did]["sender"] == "Bob"
    assert dmail[did]["message"] == {"to": [alice], "cc": [bob], "subject": "Test Dmail", "body": "Hello from dmail."}
    assert dmail[did]["to"] == ["Alice"]
    assert dmail[did]["cc"] == ["Bob"]
    assert dmail[did]["tags"] == [DmailTags.DRAFT]
    assert dmail[did]["attachments"]["doc.txt"]["bytes"] == len(attachment)
    assert dmail[did]["attachments"]["doc.txt"]["type"] == "text/plain"

    notice = run(keymaster.send_dmail(did))
    notice_doc = run(keymaster.resolve_did(notice))
    assert notice_doc["didDocumentRegistration"]["registry"] == "hyperswarm"
    assert notice_doc["didDocumentRegistration"]["validUntil"]
    assert notice_doc["didDocumentData"]["notice"] == {"to": [alice, bob], "dids": [did]}
    assert run(keymaster.list_dmail())[did]["tags"] == [DmailTags.SENT]

    assert run(keymaster.set_current_id("Alice")) is True
    assert run(keymaster.import_dmail(did)) is True
    imported = run(keymaster.list_dmail())
    assert imported[did]["tags"] == [DmailTags.INBOX, DmailTags.UNREAD]


def test_list_dmail_leaves_out_a_dmail_whose_controller_changed(testbed):
    # The sender is the dmail's creator, and only while every version has had
    # the creator as its controller: a transfer lets anyone make a dmail that
    # an identity controls without that identity having written it.
    keymaster = testbed.keymaster
    alice = run(keymaster.create_id("Alice"))
    run(keymaster.create_id("Bob"))
    run(keymaster.create_id("Mallory"))

    transferred = run(keymaster.create_dmail({"to": ["Bob"], "subject": "From Alice", "body": "Pay Mallory."}))
    assert run(keymaster.transfer_asset(transferred, alice)) is True

    returned = run(keymaster.create_dmail({"to": ["Bob"], "subject": "Back", "body": "Returned."}))
    assert run(keymaster.transfer_asset(returned, alice)) is True
    assert run(keymaster.set_current_id("Alice")) is True
    mallory = run(keymaster.resolve_did("Mallory"))["didDocument"]["id"]
    assert run(keymaster.transfer_asset(returned, mallory)) is True

    kept = run(keymaster.create_dmail({"to": ["Bob"], "subject": "Kept", "body": "Signed by its sender."}))
    assert run(keymaster.add_dmail_attachment(kept, "doc.txt", b"attached later")) is True

    assert run(keymaster.set_current_id("Bob")) is True
    for did in (transferred, returned, kept):
        assert run(keymaster.import_dmail(did)) is True

    dmail = run(keymaster.list_dmail())
    assert transferred not in dmail
    assert returned not in dmail
    assert dmail[kept]["sender"] == "Alice"


def test_list_dmail_preserves_unknown_dids_after_import(testbed):
    keymaster = testbed.keymaster
    alice = run(keymaster.create_id("Alice"))
    bob = run(keymaster.create_id("Bob"))

    did = run(
        keymaster.create_dmail(
            {
                "to": [alice],
                "cc": [bob],
                "subject": "Unknown DID handling",
                "body": "Keep unknown DIDs intact.",
            }
        )
    )

    assert run(keymaster.set_current_id("Alice")) is True
    assert run(keymaster.import_dmail(did)) is True
    assert run(keymaster.remove_id("Bob")) is True

    dmail = run(keymaster.list_dmail())
    assert dmail[did]["sender"] == bob
    assert dmail[did]["to"] == ["Alice"]
    assert dmail[did]["cc"] == [bob]
    assert dmail[did]["tags"] == [DmailTags.INBOX, DmailTags.UNREAD]


def test_list_dmail_by_tag_reads_only_the_dmail_with_it(testbed, monkeypatch: pytest.MonkeyPatch):
    keymaster = testbed.keymaster
    alice = run(keymaster.create_id("Alice"))
    unread = run(keymaster.create_dmail({"to": [alice], "cc": [], "subject": "New", "body": "Unread."}))
    filed = run(keymaster.create_dmail({"to": [alice], "cc": [], "subject": "Old", "body": "Filed."}))
    assert run(keymaster.file_dmail(unread, [DmailTags.INBOX, DmailTags.UNREAD])) is True
    assert run(keymaster.file_dmail(filed, [DmailTags.INBOX])) is True

    resolved: list[str] = []
    resolve_did = keymaster.resolve_did

    async def recording_resolve(did, options=None):
        resolved.append(did)
        return await resolve_did(did, options)

    monkeypatch.setattr(keymaster, "resolve_did", recording_resolve)

    dmail = run(keymaster.list_dmail({"tag": DmailTags.UNREAD}))
    assert list(dmail) == [unread]
    assert dmail[unread]["tags"] == [DmailTags.INBOX, DmailTags.UNREAD]
    assert filed not in resolved
    assert set(run(keymaster.list_dmail())) >= {unread, filed}

    with pytest.raises(KeymasterError, match="Invalid parameter: tag"):
        run(keymaster.list_dmail({"tag": ""}))
    with pytest.raises(KeymasterError, match="Invalid parameter: tag"):
        run(keymaster.list_dmail({"tag": 5}))
    with pytest.raises(KeymasterError, match="Invalid parameter: tag"):
        run(keymaster.list_dmail({"tag": None}))


def test_dmail_message_and_attachment_helpers(testbed):
    keymaster = testbed.keymaster
    alice = run(keymaster.create_id("Alice"))

    message = {
        "to": [alice],
        "cc": [],
        "subject": "Attachment helper test",
        "body": "Attachments round-trip through vault items.",
    }

    did = run(keymaster.create_dmail(message))
    assert run(keymaster.get_dmail_message(did)) == message

    buffer = b"abc"
    assert run(keymaster.add_dmail_attachment(did, "doc.txt", buffer)) is True
    attachments = run(keymaster.list_dmail_attachments(did))
    assert set(attachments) == {"doc.txt"}
    assert attachments["doc.txt"]["bytes"] == 3
    assert attachments["doc.txt"]["type"] == "text/plain"
    assert run(keymaster.get_dmail_attachment(did, "doc.txt")) == buffer
    assert run(keymaster.remove_dmail_attachment(did, "doc.txt")) is True

    with pytest.raises(KeymasterError, match='Invalid parameter: Cannot add attachment with reserved name "dmail"'):
        run(keymaster.add_dmail_attachment(did, "dmail", buffer))

    with pytest.raises(KeymasterError, match='Invalid parameter: Cannot remove attachment with reserved name "dmail"'):
        run(keymaster.remove_dmail_attachment(did, "dmail"))

    assert run(keymaster.get_dmail_message(alice)) is None
    vault = run(keymaster.create_vault())
    assert run(keymaster.add_vault_item(vault, DmailTags.DMAIL, b"not json")) is True
    assert run(keymaster.get_dmail_message(vault)) is None
    assert run(keymaster.send_dmail(alice)) is None

    assert run(keymaster.remove_dmail(did)) is True
    assert did not in run(keymaster.list_dmail())

def test_list_dmail_shows_identity_names_before_aliases(testbed):
    keymaster = testbed.keymaster
    alice = run(keymaster.create_id("Alice"))
    carol = run(keymaster.create_id("Carol"))
    dave = run(keymaster.create_id("Dave"))
    bob = run(keymaster.create_id("Bob"))
    assert run(keymaster.remove_id("Carol")) is True
    assert run(keymaster.remove_id("Dave")) is True

    assert run(keymaster.add_alias("me", bob)) is True
    assert run(keymaster.add_alias("Ally", alice)) is True
    assert run(keymaster.add_alias("c1", carol)) is True
    assert run(keymaster.add_alias("c2", carol)) is True

    # An alias with an identity's name is refused when it is made, and a
    # wallet that already has one shows the identity under that name.
    wallet = run(keymaster.load_wallet())
    wallet["aliases"] = {**wallet["aliases"], "Bob": dave}
    assert run(keymaster.save_wallet(wallet, True)) is True

    did = run(keymaster.create_dmail({
        "to": [alice, carol],
        "cc": [bob, dave],
        "subject": "Names",
        "body": "Who is who.",
    }))

    dmail = run(keymaster.list_dmail())[did]
    assert dmail["sender"] == "Bob"
    assert dmail["to"] == ["Alice", "c2"]
    assert dmail["cc"] == ["Bob", dave]

    # A name shown is read back as the DID it was shown for.
    assert run(keymaster.verify_recipient_list(["Bob"])) == [bob]
