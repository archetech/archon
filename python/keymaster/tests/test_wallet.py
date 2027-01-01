from __future__ import annotations

import asyncio
from copy import deepcopy

import pytest

from keymaster import Keymaster, KeymasterError
from keymaster.core import WalletNotFoundError
from keymaster.crypto import encrypt_with_passphrase

from .helpers import FakeGatekeeper, FakeWalletStore, make_testbed, run


def test_provisioned_wallet_has_the_v2_shape(testbed):
    wallet = run(testbed.keymaster.load_wallet())

    assert wallet["version"] == 2
    assert wallet["counter"] == 0
    assert wallet["ids"] == {}
    assert "mnemonicEnc" in wallet["seed"]


def _cold(testbed, passphrase: str = "passphrase") -> Keymaster:
    """An instance over the same store with no warmed cache.

    The test bed provisions, so its keymaster already holds a decrypted wallet;
    tests that write a payload into the store directly need a reader that will
    actually go and fetch it.
    """
    return Keymaster(
        gatekeeper=testbed.gatekeeper,
        wallet_store=testbed.wallet_store,
        passphrase=passphrase,
    )


def test_load_wallet_returns_cached_wallet(testbed):
    wallet1 = run(testbed.keymaster.load_wallet())
    testbed.wallet_store.wallet = None
    wallet2 = run(testbed.keymaster.load_wallet())

    assert wallet1 == wallet2


def test_load_wallet_upgrades_legacy_names_and_v1_version(testbed):
    legacy_wallet = {
        "version": 1,
        "seed": {"mnemonicEnc": encrypt_with_passphrase("abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about", "passphrase")},
        "counter": 0,
        "ids": {},
        "names": {"bob": "did:cid:bagaaieraexample"},
    }

    assert testbed.wallet_store.save_wallet(legacy_wallet, overwrite=True) is True
    loaded = run(_cold(testbed).load_wallet())

    assert loaded["version"] == 2
    assert "names" not in loaded
    assert loaded["aliases"] == {"bob": "did:cid:bagaaieraexample"}


def test_load_wallet_rejects_unsupported_legacy_payload(testbed):
    corrupt_wallet = {"version": 1, "seed": {}, "ids": {}}

    assert testbed.wallet_store.save_wallet(corrupt_wallet, overwrite=True) is True
    with pytest.raises(KeymasterError, match="Unsupported wallet version"):
        run(_cold(testbed).load_wallet())


def test_save_wallet_respects_overwrite_flag(testbed):
    wallet = run(testbed.keymaster.load_wallet())
    wallet["counter"] = 1
    assert run(testbed.keymaster.save_wallet(wallet)) is True

    replacement = dict(wallet)
    replacement["counter"] = 2
    assert run(testbed.keymaster.save_wallet(replacement, overwrite=False)) is False
    assert run(testbed.keymaster.load_wallet())["counter"] == 1


def test_save_wallet_rejects_unsupported_version(testbed):
    with pytest.raises(KeymasterError, match="Unsupported wallet version"):
        run(testbed.keymaster.save_wallet({"version": 0, "seed": {"mnemonicEnc": {}}, "ids": {}}))


def test_save_wallet_restore_into_warm_instance_does_not_corrupt(testbed):
    # Regression for #733: restoring the unencrypted WalletFile form into an
    # instance whose root-key cache was warmed by a different wallet used to
    # encrypt the restored metadata under the wrong key, bricking the stored
    # wallet while save_wallet still returned True.

    # Warm instance A's root-key cache with wallet A.
    run(testbed.keymaster.create_id("Alice"))
    run(testbed.keymaster.load_wallet())

    # Build an independent wallet B and take its decrypted WalletFile form.
    other = make_testbed()
    run(other.keymaster.create_id("Bob"))
    wallet_b = run(other.keymaster.load_wallet())
    assert "enc" not in wallet_b

    # Restore B into the warmed instance A.
    assert run(testbed.keymaster.save_wallet(wallet_b, overwrite=True)) is True

    # A fresh instance over the same store must read B back intact.
    fresh = Keymaster(
        gatekeeper=testbed.gatekeeper,
        wallet_store=testbed.wallet_store,
        passphrase="passphrase",
    )
    restored = run(fresh.load_wallet())
    assert "Bob" in restored["ids"]
    assert "Alice" not in restored["ids"]
    assert restored == wallet_b


def test_new_wallet_rejects_invalid_mnemonic(testbed):
    with pytest.raises(KeymasterError, match="Invalid parameter: mnemonic"):
        run(testbed.keymaster.new_wallet("not a valid mnemonic", overwrite=True))


def test_new_wallet_does_not_overwrite_by_default(testbed):
    run(testbed.keymaster.load_wallet())

    with pytest.raises(KeymasterError, match="save wallet failed"):
        run(testbed.keymaster.new_wallet())


def test_new_wallet_accepts_explicit_mnemonic(testbed):
    mnemonic = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"

    run(testbed.keymaster.new_wallet(mnemonic, overwrite=True))
    assert run(testbed.keymaster.decrypt_mnemonic()) == mnemonic


def test_check_and_fix_wallet_remove_deactivated_items(testbed):
    alice = run(testbed.keymaster.create_id("Alice"))
    note = run(testbed.keymaster.create_asset({"kind": "note"}))
    run(testbed.keymaster.add_alias("favorite", note))

    check_before = run(testbed.keymaster.check_wallet())
    assert check_before["deleted"] == 0

    run(testbed.keymaster.revoke_did(note))

    check_after = run(testbed.keymaster.check_wallet())
    assert check_after["deleted"] >= 1

    fixed = run(testbed.keymaster.fix_wallet())
    assert fixed["aliasesRemoved"] == 1

    wallet = run(testbed.keymaster.load_wallet())
    assert wallet["aliases"] == {}
    assert alice in [info["did"] for info in wallet["ids"].values()]


def test_backup_wallet_updates_seed_bank_reference(testbed):
    run(testbed.keymaster.create_id("Alice"))
    run(testbed.keymaster.add_alias("home", "did:test:9999"))

    backup_did = run(testbed.keymaster.backup_wallet())
    seed_bank = run(testbed.keymaster.resolve_seed_bank())

    assert (seed_bank.get("didDocumentData") or {}).get("wallet") == backup_did


def test_update_seed_bank_requires_did(testbed):
    with pytest.raises(KeymasterError, match="Invalid parameter: seed bank missing DID"):
        run(testbed.keymaster.update_seed_bank({}))


def test_change_passphrase_reencrypts_wallet_and_preserves_mnemonic(testbed):
    did = run(testbed.keymaster.create_id("Bob"))
    mnemonic_before = run(testbed.keymaster.decrypt_mnemonic())

    assert run(testbed.keymaster.change_passphrase("new-passphrase")) is True

    wallet_after = run(testbed.keymaster.load_wallet())
    assert wallet_after["ids"]["Bob"]["did"] == did
    assert run(testbed.keymaster.decrypt_mnemonic()) == mnemonic_before


def test_change_passphrase_allows_reload_with_new_passphrase(testbed):
    run(testbed.keymaster.create_id("Bob"))
    run(testbed.keymaster.change_passphrase("new-passphrase"))

    km2 = Keymaster(
        gatekeeper=testbed.gatekeeper,
        wallet_store=testbed.wallet_store,
        passphrase="new-passphrase",
    )
    loaded = run(km2.load_wallet())
    assert "Bob" in loaded["ids"]


def _during_rotation(keymaster, replace):
    """Run ``replace`` once it is waiting behind a passphrase change in progress."""

    async def scenario():
        await keymaster._lock.acquire()
        change = asyncio.create_task(keymaster.change_passphrase("rotated"))
        await asyncio.sleep(0.01)
        replacing = asyncio.create_task(replace())
        await asyncio.sleep(0.01)
        keymaster._lock.release()
        await asyncio.gather(change, replacing)

    run(scenario())


def test_wallet_replaced_during_passphrase_change_uses_the_new_passphrase(testbed):
    keymaster = testbed.keymaster
    _during_rotation(keymaster, lambda: keymaster.new_wallet(overwrite=True))

    fresh = Keymaster(gatekeeper=testbed.gatekeeper, wallet_store=testbed.wallet_store, passphrase="rotated")
    assert run(fresh.decrypt_mnemonic()) == run(keymaster.decrypt_mnemonic())
    assert run(fresh.load_wallet())["ids"] == {}


def test_wallet_recovered_during_passphrase_change_uses_the_new_passphrase(testbed):
    keymaster = testbed.keymaster
    run(keymaster.create_id("Bob"))
    backup_did = run(keymaster.backup_wallet())
    run(keymaster.create_id("Carol"))
    _during_rotation(keymaster, lambda: keymaster.recover_wallet(backup_did))

    fresh = Keymaster(gatekeeper=testbed.gatekeeper, wallet_store=testbed.wallet_store, passphrase="rotated")
    assert run(fresh.decrypt_mnemonic()) == run(keymaster.decrypt_mnemonic())
    assert list(run(fresh.load_wallet())["ids"]) == ["Bob"]


def test_change_passphrase_rejects_old_passphrase_after_rotation(testbed):
    run(testbed.keymaster.create_id("Bob"))
    run(testbed.keymaster.change_passphrase("new-passphrase"))

    km2 = Keymaster(
        gatekeeper=testbed.gatekeeper,
        wallet_store=testbed.wallet_store,
        passphrase="passphrase",
    )
    with pytest.raises(KeymasterError, match="Incorrect passphrase"):
        run(km2.load_wallet())


def test_change_passphrase_rejects_empty_passphrase(testbed):
    run(testbed.keymaster.load_wallet())

    with pytest.raises(KeymasterError, match="Invalid parameter: newPassphrase"):
        run(testbed.keymaster.change_passphrase(""))


def test_export_encrypted_wallet_returns_ciphertext_shape(testbed):
    exported = run(testbed.keymaster.export_encrypted_wallet())

    assert exported["version"] == 2
    assert "enc" in exported
    assert "mnemonicEnc" in exported["seed"]


def test_recover_wallet_restores_backup_and_falls_back_cleanly(testbed):
    run(testbed.keymaster.create_id("Bob"))
    original_wallet = run(testbed.keymaster.load_wallet())
    mnemonic = run(testbed.keymaster.decrypt_mnemonic())
    backup_did = run(testbed.keymaster.backup_wallet())

    run(testbed.keymaster.new_wallet(mnemonic, overwrite=True))
    recovered = run(testbed.keymaster.recover_wallet())
    recovered_by_did = run(testbed.keymaster.recover_wallet(backup_did))

    assert recovered["ids"] == original_wallet["ids"]
    assert recovered_by_did["ids"] == original_wallet["ids"]

    agent_did = run(testbed.keymaster.create_id("Alice"))
    empty_wallet = run(testbed.keymaster.new_wallet(mnemonic, overwrite=True))
    with pytest.raises(KeymasterError, match="Invalid parameter: not a wallet backup"):
        run(testbed.keymaster.recover_wallet(agent_did))
    assert run(testbed.keymaster.load_wallet()) == empty_wallet

    fresh_testbed = make_testbed()
    run(fresh_testbed.keymaster.new_wallet(mnemonic, overwrite=True))
    with pytest.raises(KeymasterError, match="Invalid parameter: no wallet backup found"):
        run(fresh_testbed.keymaster.recover_wallet())

    run(testbed.keymaster.new_wallet(overwrite=True))
    with pytest.raises(KeymasterError, match="Invalid parameter: wallet backup cannot be decrypted"):
        run(testbed.keymaster.recover_wallet(backup_did))


def test_recover_wallet_finds_a_key_rotated_after_the_backup(testbed):
    km = testbed.keymaster
    did = run(km.create_id("Bob"))
    mnemonic = run(km.decrypt_mnemonic())
    run(km.backup_wallet())
    assert run(km.rotate_keys())
    assert run(km.rotate_keys())

    run(km.new_wallet(mnemonic, overwrite=True))
    recovered = run(km.recover_wallet())

    assert recovered["ids"]["Bob"]["index"] == 2
    codes = [issue["code"] for issue in run(km.check_did(did))["issues"]]
    assert "operation-key-unavailable" not in codes
    signed = run(km.add_proof({"hello": "world"}))
    assert run(km.verify_proof(signed))
    assert run(km.rotate_keys())
    assert run(km.load_wallet())["ids"]["Bob"]["index"] == 3


def test_signing_finds_a_rotated_key_past_the_stored_index(testbed):
    km = testbed.keymaster
    run(km.create_id("Bob"))
    before = run(km.load_wallet())
    assert run(km.rotate_keys())
    run(km.save_wallet(before, overwrite=True))

    signed = run(km.add_proof({"hello": "world"}))
    assert run(km.verify_proof(signed))


def test_decryption_finds_a_rotated_key_past_the_stored_index(testbed):
    km = testbed.keymaster
    did = run(km.create_id("Bob"))
    before = run(km.load_wallet())
    assert run(km.rotate_keys())
    run(km.save_wallet(before, overwrite=True))

    message = run(km.encrypt_message("hello", did))
    assert run(km.decrypt_message(message)) == "hello"


def test_rotation_refuses_a_key_the_wallet_cannot_derive(testbed):
    km = testbed.keymaster
    run(km.create_id("Bob"))
    wallet = run(km.load_wallet())
    wallet["ids"]["Bob"]["account"] = 7
    run(km.save_wallet(wallet, overwrite=True))

    with pytest.raises(KeymasterError, match="the wallet cannot derive the current key"):
        run(km.rotate_keys())


def test_check_did_reports_a_key_the_wallet_cannot_derive(testbed):
    km = testbed.keymaster
    did = run(km.create_id("Bob"))
    wallet = run(km.load_wallet())
    wallet["ids"]["Bob"]["account"] = 7
    run(km.save_wallet(wallet, overwrite=True))

    report = run(km.check_did(did))
    assert "operation-key-unavailable" in [issue["code"] for issue in report["issues"]]
    assert report["canRepair"] is False


def test_check_and_fix_wallet_count_owned_and_held_entries(testbed):
    run(testbed.keymaster.create_id("Alice"))
    run(testbed.keymaster.add_to_owned("did:cid:mock1"))
    run(testbed.keymaster.add_to_held("did:cid:mock2"))

    check = run(testbed.keymaster.check_wallet())
    fixed = run(testbed.keymaster.fix_wallet())

    assert {key: check[key] for key in ("checked", "unresolved", "deleted", "ownedElsewhere")} == {
        "checked": 3, "unresolved": 2, "deleted": 0, "ownedElsewhere": 0,
    }
    assert fixed == {
        "idsRemoved": 0,
        "ownedRemoved": 0,
        "heldRemoved": 0,
        "aliasesRemoved": 0,
        "idsUnresolved": 0,
        "ownedUnresolved": 1,
        "heldUnresolved": 1,
        "aliasesUnresolved": 0,
        "ownedElsewhere": 0,
        "ownedAdded": 0,
    }
    wallet = run(testbed.keymaster.load_wallet())
    assert wallet["ids"]["Alice"]["owned"] == ["did:cid:mock1"]
    assert wallet["ids"]["Alice"]["held"] == ["did:cid:mock2"]


def _issue_case(testbed):
    bob = run(testbed.keymaster.create_id("Bob"))
    asset = run(testbed.keymaster.create_asset({"name": "thing"}))
    run(testbed.keymaster.add_to_held(asset))
    run(testbed.keymaster.add_alias("thing", asset))
    return bob, asset


ALL_UNRESOLVED = {
    "idsRemoved": 0,
    "ownedRemoved": 0,
    "heldRemoved": 0,
    "aliasesRemoved": 0,
    "idsUnresolved": 1,
    "ownedUnresolved": 1,
    "heldUnresolved": 1,
    "aliasesUnresolved": 1,
    "ownedElsewhere": 0,
    "ownedAdded": 0,
}


def test_fix_wallet_keeps_every_entry_when_the_gatekeeper_is_unreachable(testbed, monkeypatch):
    bob, asset = _issue_case(testbed)
    before = deepcopy(run(testbed.keymaster.load_wallet()))

    async def refused(did, options=None):
        raise ConnectionError("connect ECONNREFUSED 127.0.0.1:4224")

    async def index_refused(controller, after=None, limit=None):
        raise ConnectionError("connect ECONNREFUSED 127.0.0.1:4224")

    monkeypatch.setattr(testbed.gatekeeper, "resolve_did", refused)
    monkeypatch.setattr(testbed.gatekeeper, "list_controlled_assets", index_refused)
    fixed = run(testbed.keymaster.fix_wallet())
    monkeypatch.undo()

    assert fixed == {**ALL_UNRESOLVED, "ownedIncomplete": [bob]}
    wallet = run(testbed.keymaster.load_wallet())
    assert wallet == before
    assert wallet["ids"]["Bob"]["did"] == bob
    assert wallet["ids"]["Bob"]["held"] == [asset]
    assert wallet["aliases"] == {"thing": asset}


def test_fix_wallet_keeps_every_entry_the_gatekeeper_does_not_know(testbed):
    bob, asset = _issue_case(testbed)
    before = deepcopy(run(testbed.keymaster.load_wallet()))
    testbed.gatekeeper.docs.clear()

    assert run(testbed.keymaster.fix_wallet()) == ALL_UNRESOLVED
    assert run(testbed.keymaster.load_wallet()) == before


def test_check_wallet_counts_unresolved_apart_from_deactivated(testbed):
    run(testbed.keymaster.create_id("Alice"))
    revoked = run(testbed.keymaster.create_asset({"name": "revoked"}))
    kept = run(testbed.keymaster.create_asset({"name": "kept"}))
    run(testbed.keymaster.add_alias("revoked", revoked))
    run(testbed.keymaster.add_alias("kept", kept))
    run(testbed.keymaster.revoke_did(revoked))
    # revoke_did drops the asset from the owned list; list it again, as a
    # copy of the wallet that did not revoke it would.
    run(testbed.keymaster.add_to_owned(revoked))
    del testbed.gatekeeper.docs[kept]

    check = run(testbed.keymaster.check_wallet())
    assert {key: check[key] for key in ("checked", "unresolved", "deleted")} == {"checked": 5, "unresolved": 2, "deleted": 2}

    fixed = run(testbed.keymaster.fix_wallet())
    assert fixed == {
        "idsRemoved": 0,
        "ownedRemoved": 1,
        "heldRemoved": 0,
        "aliasesRemoved": 1,
        "idsUnresolved": 0,
        "ownedUnresolved": 1,
        "heldUnresolved": 0,
        "aliasesUnresolved": 1,
        "ownedElsewhere": 0,
        "ownedAdded": 0,
    }
    wallet = run(testbed.keymaster.load_wallet())
    assert wallet["ids"]["Alice"]["owned"] == [kept]
    assert wallet["aliases"] == {"kept": kept}


# Reading never creates: an empty store is refused, and provisioning is the
# separate load_or_create_wallet call. Mirrors the TypeScript
# "wallet provisioning" suite.
def test_load_wallet_refuses_an_empty_store_by_default():
    km = Keymaster(gatekeeper=FakeGatekeeper(), wallet_store=FakeWalletStore(), passphrase="pass")

    with pytest.raises(WalletNotFoundError):
        run(km.load_wallet())


def test_load_or_create_wallet_provisions_without_the_flag():
    km = Keymaster(gatekeeper=FakeGatekeeper(), wallet_store=FakeWalletStore(), passphrase="pass")

    assert run(km.load_or_create_wallet())["seed"] is not None


def test_load_or_create_wallet_keeps_the_stored_wallet():
    store = FakeWalletStore()
    first = run(Keymaster(gatekeeper=FakeGatekeeper(), wallet_store=store, passphrase="pass").load_or_create_wallet())
    again = run(Keymaster(gatekeeper=FakeGatekeeper(), wallet_store=store, passphrase="pass").load_or_create_wallet())

    assert again["seed"] == first["seed"]


# A warm instance keeps the wallet it loaded even if the store is emptied
# underneath it: that is the lost-store case, and provisioning there would
# replace the identity the process is already using.
def test_load_or_create_wallet_honours_the_cache_over_an_emptied_store():
    store = FakeWalletStore()
    km = Keymaster(gatekeeper=FakeGatekeeper(), wallet_store=store, passphrase="pass")
    loaded = run(km.load_or_create_wallet())
    store.wallet = None

    assert run(km.load_or_create_wallet()) == loaded


def test_new_wallet_returns_what_load_wallet_will_serve():
    km = Keymaster(gatekeeper=FakeGatekeeper(), wallet_store=FakeWalletStore(), passphrase="pass")

    created = run(km.new_wallet())

    assert run(km.load_wallet()) == created


def test_wallet_not_found_error_is_on_the_package_surface():
    """Callers turn this into a startup refusal, so it has to be importable
    without reaching into keymaster.core."""
    import keymaster

    assert keymaster.WalletNotFoundError is WalletNotFoundError
    assert "WalletNotFoundError" in keymaster.__all__


def test_check_wallet_counts_every_did_as_unresolved_when_the_gatekeeper_is_unreachable(testbed, monkeypatch):
    _issue_case(testbed)

    async def refused(*args, **kwargs):
        raise ConnectionError("connect ECONNREFUSED 127.0.0.1:4224")

    monkeypatch.setattr(testbed.gatekeeper, "create_did", refused)
    monkeypatch.setattr(testbed.gatekeeper, "resolve_did", refused)
    # The seed bank, the identity, the owned and held asset, and the alias.
    check = run(testbed.keymaster.check_wallet())
    assert {key: check[key] for key in ("checked", "unresolved", "deleted")} == {"checked": 5, "unresolved": 5, "deleted": 0}


def test_check_wallet_still_raises_an_error_reading_the_wallet_keys(testbed, monkeypatch):
    run(testbed.keymaster.create_id("Alice"))

    async def broken():
        raise KeymasterError("cannot decrypt mnemonic")

    monkeypatch.setattr(testbed.keymaster, "hd_key_pair", broken)
    with pytest.raises(KeymasterError, match="cannot decrypt mnemonic"):
        run(testbed.keymaster.check_wallet())
