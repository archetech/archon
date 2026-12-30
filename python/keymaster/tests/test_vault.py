from __future__ import annotations

import json

import pytest

from keymaster import KeymasterError

from .helpers import make_testbed, run


def test_create_get_and_test_vault():
    testbed = make_testbed()
    keymaster = testbed.keymaster

    run(keymaster.create_id("Bob"))
    vault_id = run(keymaster.create_vault())
    vault = run(keymaster.get_vault(vault_id))

    assert run(keymaster.test_vault(vault_id)) is True
    assert vault["version"] == 1
    assert vault["publicJwk"]
    assert vault["salt"]
    assert vault["keys"]
    assert vault["items"]


def test_list_vault_members_for_owner_and_member_secret_behavior():
    testbed = make_testbed()
    keymaster = testbed.keymaster

    alice = run(keymaster.create_id("Alice"))
    run(keymaster.create_id("Bob"))
    vault_id = run(keymaster.create_vault({"secretMembers": True}))

    assert run(keymaster.add_vault_member(vault_id, alice)) is True
    owner_members = run(keymaster.list_vault_members(vault_id))
    run(keymaster.set_current_id("Alice"))
    member_members = run(keymaster.list_vault_members(vault_id))

    assert alice in owner_members
    assert member_members == {}


def test_vault_member_upgrade_from_legacy_version():
    testbed = make_testbed()
    keymaster = testbed.keymaster

    alice = run(keymaster.create_id("Alice"))
    run(keymaster.create_id("Bob"))
    vault_id = run(keymaster.create_vault({"version": 0}))

    assert run(keymaster.add_vault_member(vault_id, alice)) is True
    members = run(keymaster.list_vault_members(vault_id))
    vault = run(keymaster.get_vault(vault_id))

    assert alice in members
    assert vault["version"] == 1


def test_add_and_remove_vault_member_owner_rules():
    testbed = make_testbed()
    keymaster = testbed.keymaster

    alice = run(keymaster.create_id("Alice"))
    bob = run(keymaster.create_id("Bob"))
    vault_id = run(keymaster.create_vault())

    assert run(keymaster.add_vault_member(vault_id, bob)) is False
    assert run(keymaster.add_vault_member(vault_id, alice)) is True
    assert run(keymaster.remove_vault_member(vault_id, bob)) is False
    assert run(keymaster.remove_vault_member(vault_id, alice)) is True
    assert run(keymaster.list_vault_members(vault_id)) == {}


def test_rotate_vault_key_keeps_a_removed_member_out_of_later_items():
    testbed = make_testbed()
    testbed.gatekeeper.historical = True
    keymaster = testbed.keymaster

    alice = run(keymaster.create_id("Alice"))
    carol = run(keymaster.create_id("Carol"))
    run(keymaster.create_id("Bob"))
    vault_id = run(keymaster.create_vault())
    small = b"small item"
    large = b"x" * (16 * 1024)

    run(keymaster.add_vault_member(vault_id, alice))
    run(keymaster.add_vault_member(vault_id, carol))
    run(keymaster.add_vault_item(vault_id, "small.txt", small))
    run(keymaster.add_vault_item(vault_id, "large.bin", large))

    before = run(keymaster.resolve_did(vault_id))
    version_sequence = before["didDocumentMetadata"]["versionSequence"]
    old_vault = run(keymaster.get_vault(vault_id))

    assert run(keymaster.remove_vault_member(vault_id, alice)) is True
    assert run(keymaster.get_vault(vault_id))["publicJwk"] == old_vault["publicJwk"]
    assert run(keymaster.rotate_vault_key(vault_id)) is True

    later = b"added after Alice left"
    run(keymaster.add_vault_item(vault_id, "later.txt", later))

    vault = run(keymaster.get_vault(vault_id))
    assert vault["publicJwk"] != old_vault["publicJwk"]
    assert len(vault["keys"]) == 2

    # The owner and the remaining member read old and new items
    for name in ("Bob", "Carol"):
        run(keymaster.set_current_id(name))
        assert run(keymaster.get_vault_item(vault_id, "small.txt")) == small
        assert run(keymaster.get_vault_item(vault_id, "large.bin")) == large
        assert run(keymaster.get_vault_item(vault_id, "later.txt")) == later

    run(keymaster.set_current_id("Bob"))
    assert list(run(keymaster.list_vault_members(vault_id))) == [carol]

    # Alice still has her copy of the old key in the earlier version
    run(keymaster.set_current_id("Alice"))
    old_item = run(keymaster.get_vault_item(vault_id, "small.txt", {"versionSequence": version_sequence}))
    assert old_item == small

    # but the old key does not open the vault as it is now
    with_old_key = {**vault, "publicJwk": old_vault["publicJwk"], "keys": old_vault["keys"]}
    with pytest.raises(Exception):
        run(keymaster.decrypt_vault(with_old_key))

    with pytest.raises(KeymasterError, match="No access to vault"):
        run(keymaster.get_vault_item(vault_id, "later.txt"))


def test_rotate_vault_key_with_secret_members():
    testbed = make_testbed()
    keymaster = testbed.keymaster

    alice = run(keymaster.create_id("Alice"))
    carol = run(keymaster.create_id("Carol"))
    run(keymaster.create_id("Bob"))
    vault_id = run(keymaster.create_vault({"secretMembers": True}))

    run(keymaster.add_vault_member(vault_id, alice))
    run(keymaster.add_vault_member(vault_id, carol))
    run(keymaster.add_vault_item(vault_id, "small.txt", b"small item"))
    old_vault = run(keymaster.get_vault(vault_id))

    run(keymaster.remove_vault_member(vault_id, alice))
    run(keymaster.rotate_vault_key(vault_id))

    vault = run(keymaster.get_vault(vault_id))
    assert vault["publicJwk"] != old_vault["publicJwk"]
    assert list(run(keymaster.list_vault_members(vault_id))) == [carol]

    run(keymaster.set_current_id("Carol"))
    assert run(keymaster.get_vault_item(vault_id, "small.txt")) == b"small item"
    assert run(keymaster.list_vault_members(vault_id)) == {}


def test_rotate_vault_key_of_a_legacy_vault():
    testbed = make_testbed()
    keymaster = testbed.keymaster

    alice = run(keymaster.create_id("Alice"))
    carol = run(keymaster.create_id("Carol"))
    run(keymaster.create_id("Bob"))
    vault_id = run(keymaster.create_vault({"version": 0}))

    run(keymaster.add_vault_member(vault_id, alice))
    run(keymaster.add_vault_member(vault_id, carol))
    run(keymaster.add_vault_item(vault_id, "small.txt", b"small item"))
    run(keymaster.remove_vault_member(vault_id, alice))
    run(keymaster.rotate_vault_key(vault_id))

    run(keymaster.set_current_id("Carol"))
    assert run(keymaster.get_vault_item(vault_id, "small.txt")) == b"small item"

    run(keymaster.set_current_id("Alice"))
    with pytest.raises(KeymasterError, match="No access to vault"):
        run(keymaster.get_vault_item(vault_id, "small.txt"))


def test_rotate_vault_key_gives_a_later_member_only_the_new_key():
    testbed = make_testbed()
    testbed.gatekeeper.historical = True
    keymaster = testbed.keymaster

    alice = run(keymaster.create_id("Alice"))
    run(keymaster.create_id("Bob"))
    vault_id = run(keymaster.create_vault())

    run(keymaster.add_vault_item(vault_id, "small.txt", b"small item"))
    version_sequence = run(keymaster.resolve_did(vault_id))["didDocumentMetadata"]["versionSequence"]
    run(keymaster.rotate_vault_key(vault_id))
    run(keymaster.add_vault_member(vault_id, alice))

    run(keymaster.set_current_id("Alice"))
    assert run(keymaster.get_vault_item(vault_id, "small.txt")) == b"small item"
    with pytest.raises(KeymasterError, match="No access to vault"):
        run(keymaster.get_vault_item(vault_id, "small.txt", {"versionSequence": version_sequence}))


def test_rotate_vault_key_requires_the_owner():
    testbed = make_testbed()
    keymaster = testbed.keymaster

    run(keymaster.create_id("Bob"))
    vault_id = run(keymaster.create_vault())
    run(keymaster.create_id("Alice"))

    with pytest.raises(KeymasterError, match="Only vault owner can modify the vault"):
        run(keymaster.rotate_vault_key(vault_id))


def test_add_and_get_vault_item_for_owner_and_member():
    testbed = make_testbed()
    keymaster = testbed.keymaster

    alice = run(keymaster.create_id("Alice"))
    run(keymaster.create_id("Bob"))
    vault_id = run(keymaster.create_vault())
    payload = b'{"login":{"service":"https://example.com","username":"bob","password":"secret"}}'

    run(keymaster.add_vault_member(vault_id, alice))
    assert run(keymaster.add_vault_item(vault_id, "login.json", payload)) is True

    items = run(keymaster.list_vault_items(vault_id))
    owner_item = run(keymaster.get_vault_item(vault_id, "login.json"))
    run(keymaster.set_current_id("Alice"))
    member_item = run(keymaster.get_vault_item(vault_id, "login.json"))

    assert items["login.json"]["type"] == "application/json"
    assert items["login.json"]["data"]
    assert json.loads(owner_item.decode("utf-8"))["login"]["username"] == "bob"
    assert member_item == payload


def test_get_vault_item_uses_ipfs_fallback_and_missing_data_errors():
    testbed = make_testbed()
    keymaster = testbed.keymaster
    gatekeeper = testbed.gatekeeper

    run(keymaster.create_id("Bob"))
    vault_id = run(keymaster.create_vault())
    payload = b"X" * (10 * 1024)

    run(keymaster.add_vault_item(vault_id, "large.bin", payload))
    items = run(keymaster.list_vault_items(vault_id))
    assert "data" not in items["large.bin"]
    assert run(keymaster.get_vault_item(vault_id, "large.bin")) == payload

    gatekeeper.text_blobs.clear()
    with pytest.raises(KeymasterError, match="Failed to retrieve data for item 'large.bin'"):
        run(keymaster.get_vault_item(vault_id, "large.bin"))


def test_non_member_cannot_read_vault_item():
    testbed = make_testbed()
    keymaster = testbed.keymaster

    run(keymaster.create_id("Alice"))
    run(keymaster.create_id("Bob"))
    vault_id = run(keymaster.create_vault())
    run(keymaster.add_vault_item(vault_id, "doc.txt", b"hello"))
    run(keymaster.set_current_id("Alice"))

    with pytest.raises(KeymasterError, match="No access to vault"):
        run(keymaster.get_vault_item(vault_id, "doc.txt"))


def test_owner_required_for_vault_mutations():
    testbed = make_testbed()
    keymaster = testbed.keymaster

    run(keymaster.create_id("Bob"))
    vault_id = run(keymaster.create_vault())
    run(keymaster.create_id("Alice"))

    with pytest.raises(KeymasterError, match="Only vault owner can modify the vault"):
        run(keymaster.add_vault_item(vault_id, "doc.txt", b"hello"))

    with pytest.raises(KeymasterError, match="Only vault owner can modify the vault"):
        run(keymaster.add_vault_member(vault_id, "did:test:0001"))


def test_vault_item_name_must_be_non_empty():
    testbed = make_testbed()
    keymaster = testbed.keymaster

    run(keymaster.create_id("Bob"))
    vault_id = run(keymaster.create_vault())

    with pytest.raises(KeymasterError, match="name must be a non-empty string"):
        run(keymaster.add_vault_item(vault_id, "", b"hello"))
