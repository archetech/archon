"""Backups without owned lists, and the rebuild of owned on recovery and in
fix_wallet. Mirrors tests/keymaster/wallet-backup.test.ts; both run
tests/fixtures/wallet-backup-vectors.json."""

from __future__ import annotations

from copy import deepcopy
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path

import pytest

from keymaster import Keymaster, KeymasterError
from keymaster.backups import BACKUP_LIMIT, id_for_backup, rebuild_owned, wallet_for_backup
from keymaster.crypto import decrypt_message, encrypt_message

from .helpers import FakeGatekeeper, FakeWalletStore, run

VECTORS = json.loads(
    (Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "wallet-backup-vectors.json").read_text()
)


def _decrypt(keymaster: Keymaster, payload: str):
    keypair = run(keymaster.hd_key_pair())
    return json.loads(decrypt_message(keypair["privateJwk"], payload))


def _legacy_wallet_backup(testbed, wallet) -> str:
    """A wallet backup as a Keymaster before backupV2 made it: the whole
    wallet, owned lists included, under ``backup``."""
    keymaster = testbed.keymaster
    keypair = run(keymaster.hd_key_pair())
    controller = run(keymaster.resolve_seed_bank())["didDocument"]["id"]
    backup = encrypt_message(keypair["publicJwk"], json.dumps(wallet, separators=(",", ":")))
    operation = {
        "type": "create",
        "created": datetime.now(timezone.utc).isoformat(),
        "registration": {"version": 1, "type": "asset", "registry": "hyperswarm"},
        "controller": controller,
        "data": {"backup": backup},
    }
    proof = keymaster._operation_proof(operation, {"verificationMethod": f"{controller}#key-1", "keypair": keypair})
    return run(testbed.gatekeeper.create_did({**operation, "proof": proof}))


def _legacy_id_backup(testbed, name: str) -> None:
    keymaster = testbed.keymaster
    keypair = run(keymaster.hd_key_pair())
    id_info = run(keymaster.fetch_id_info(name))
    backup = encrypt_message(keypair["publicJwk"], json.dumps({"name": name, "id": id_info}, separators=(",", ":")))
    store = run(keymaster.create_asset({"backup": backup}, {"controller": name}))
    run(keymaster.update_did(name, {"didDocumentData": {"backupStore": store}}))


def _without_index(testbed, monkeypatch):
    async def missing(controller, after=None, limit=None):
        raise RuntimeError("Client error '404 Not Found'")

    monkeypatch.setattr(testbed.gatekeeper, "list_controlled_assets", missing)


# Vectors ---------------------------------------------------------------------

def test_wallet_backup_leaves_owned_out_and_keeps_every_other_field():
    wallet = deepcopy(VECTORS["wallet"])
    assert wallet_for_backup(wallet) == VECTORS["backup"]
    assert wallet == VECTORS["wallet"]


def test_identity_backup_leaves_owned_out():
    id_info = deepcopy(VECTORS["wallet"]["ids"]["Alice"])
    assert id_for_backup("Alice", id_info) == VECTORS["idBackup"]
    assert id_info == VECTORS["wallet"]["ids"]["Alice"]


@pytest.mark.parametrize("case", VECTORS["rebuild"], ids=[c["description"] for c in VECTORS["rebuild"]])
def test_rebuild_owned_vectors(case):
    assert rebuild_owned(case["controller"], case["index"], case["lists"], case["documents"], case["revoking"]) == case["owned"]


# backup_wallet ---------------------------------------------------------------

def test_backup_wallet_stores_backup_v2_without_owned(testbed):
    km = testbed.keymaster
    run(km.create_id("Bob"))
    asset = run(km.create_asset({"name": "thing"}))
    did = run(km.backup_wallet())

    data = run(km.resolve_asset(did))
    # A Keymaster that reads only "backup" finds no backup here.
    assert "backup" not in data
    wallet = run(km.load_wallet())
    assert wallet["ids"]["Bob"]["owned"] == [asset]
    assert _decrypt(km, data["backupV2"]) == wallet_for_backup(wallet)


def test_backup_leaves_the_live_wallet_and_cached_identity_unchanged(testbed):
    km = testbed.keymaster
    run(km.create_id("Bob"))
    asset = run(km.create_asset({"name": "thing"}))
    cached = deepcopy(run(km.fetch_id_info("Bob")))

    run(km.backup_wallet())
    run(km.backup_id("Bob"))

    # The wallet keeps its lists in the owned store, not in the IDInfo.
    assert "owned" not in cached
    owned = run(km.load_wallet())["ids"]["Bob"]["owned"]
    # backup_id creates the backup store, an asset Bob owns.
    assert asset in owned
    assert len(owned) == 2


def test_backup_of_100000_owned_assets_fits(testbed):
    km = testbed.keymaster
    run(km.create_id("Bob"))
    wallet = deepcopy(run(km.load_wallet()))
    wallet["ids"]["Bob"]["owned"] = [f"did:cid:bagaaiera{i:052d}" for i in range(100_000)]
    run(km.save_wallet(wallet, overwrite=True))

    did = run(km.backup_wallet())
    data = run(km.resolve_asset(did))
    assert len(json.dumps(data, separators=(",", ":"))) < BACKUP_LIMIT
    assert "backup" not in data
    assert "owned" not in _decrypt(km, data["backupV2"])["ids"]["Bob"]
    assert len(run(km.load_wallet())["ids"]["Bob"]["owned"]) == 100_000


def test_backup_over_the_limit_names_the_large_field(testbed):
    km = testbed.keymaster
    run(km.create_id("Bob"))
    wallet = deepcopy(run(km.load_wallet()))
    wallet["ids"]["Bob"]["dmail"] = {f"did:cid:bagaaieradmail{i}": {"tags": ["inbox"]} for i in range(1500)}
    run(km.save_wallet(wallet, overwrite=True))

    with pytest.raises(KeymasterError, match=r"over the 65536-byte limit; its largest field is ids\.Bob\.dmail"):
        run(km.backup_wallet())
    with pytest.raises(KeymasterError, match=r"Backup of Bob is \d+ bytes, over the 65536-byte limit; its largest field is dmail"):
        run(km.backup_id("Bob"))

    check = run(km.check_wallet())
    assert check["backupLimit"] == BACKUP_LIMIT
    assert check["backupSize"] > BACKUP_LIMIT


def test_check_wallet_reports_the_size_of_a_backup(testbed):
    km = testbed.keymaster
    run(km.create_id("Bob"))
    check = run(km.check_wallet())
    assert 0 < check["backupSize"] < BACKUP_LIMIT

    run(km.backup_wallet())
    operation = next(op for op in testbed.gatekeeper.operations if "backupV2" in (op.get("data") or {}))
    assert abs(len(json.dumps(operation, separators=(",", ":"))) - check["backupSize"]) < 8


# recover_wallet --------------------------------------------------------------

def test_recover_wallet_rebuilds_owned_from_the_index_over_several_pages(testbed, monkeypatch):
    km = testbed.keymaster
    run(km.create_id("Bob"))
    assets = [run(km.create_asset({"i": i})) for i in range(5)]
    revoked = run(km.create_asset({"revoked": True}))
    run(km.revoke_did(revoked))
    expires = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()
    run(km.create_asset({"expiring": True}, {"validUntil": expires}))
    run(km.backup_wallet())

    mnemonic = run(km.decrypt_mnemonic())
    run(km.new_wallet(mnemonic, overwrite=True))
    testbed.gatekeeper.index_page_limit = 2
    pages = []
    listing = testbed.gatekeeper.list_controlled_assets

    async def counted(controller, after=None, limit=None):
        pages.append(after)
        return await listing(controller, after=after, limit=limit)

    monkeypatch.setattr(testbed.gatekeeper, "list_controlled_assets", counted)
    recovered = run(km.recover_wallet())

    assert len(pages) >= 3
    assert sorted(recovered["ids"]["Bob"]["owned"]) == sorted(assets)
    assert "ownedIncomplete" not in recovered


def test_recover_wallet_keeps_a_deletion_started_since_the_backup(testbed):
    km = testbed.keymaster
    run(km.create_id("Bob"))
    asset = run(km.create_asset({"name": "thing"}))
    run(km.backup_wallet())

    # A deletion that waits to be anchored: the index still lists the asset.
    wallet = deepcopy(run(km.load_wallet()))
    wallet["ids"]["Bob"]["owned"] = [did for did in wallet["ids"]["Bob"].get("owned", []) if did != asset]
    wallet["ids"]["Bob"]["revoking"] = [asset]
    run(km.save_wallet(wallet, overwrite=True))

    recovered = run(km.recover_wallet())
    assert asset not in recovered["ids"]["Bob"].get("owned", [])
    assert recovered["ids"]["Bob"]["revoking"] == [asset]


def test_recover_wallet_restores_an_old_backup_keeping_what_it_vouches_for(testbed):
    km = testbed.keymaster
    bob = run(km.create_id("Bob"))
    run(km.create_id("Carol"))
    run(km.set_current_id("Bob"))
    kept = run(km.create_asset({"kept": True}))
    moved = run(km.create_asset({"moved": True}))
    unsynced = "did:test:zzzzunsynced"
    run(km.add_to_owned(unsynced))
    legacy = _legacy_wallet_backup(testbed, run(km.load_wallet()))

    run(km.transfer_asset(moved, "Carol"))

    mnemonic = run(km.decrypt_mnemonic())
    run(km.new_wallet(mnemonic, overwrite=True))
    recovered = run(km.recover_wallet(legacy))

    assert recovered["ids"]["Bob"]["did"] == bob
    assert recovered["ids"]["Bob"]["owned"] == [kept, unsynced]
    assert recovered["ids"]["Carol"]["owned"] == [moved]


def test_recover_wallet_without_the_index_keeps_the_current_list_and_reports_it(testbed, monkeypatch):
    km = testbed.keymaster
    bob = run(km.create_id("Bob"))
    run(km.backup_wallet())
    later = run(km.create_asset({"later": True}))

    _without_index(testbed, monkeypatch)
    recovered = run(km.recover_wallet())
    assert recovered["ids"]["Bob"]["owned"] == [later]
    assert recovered["ownedIncomplete"] == [bob]
    assert run(km.check_wallet())["ownedIncomplete"] == [bob]

    # Exports carry the list.
    keypair = run(km.hd_key_pair())
    exported = run(km.export_encrypted_wallet())
    assert json.loads(decrypt_message(keypair["privateJwk"], exported["enc"]))["ownedIncomplete"] == [bob]

    monkeypatch.undo()
    fixed = run(km.fix_wallet())
    assert "ownedIncomplete" not in fixed
    assert "ownedIncomplete" not in run(km.load_wallet())
    assert run(km.check_wallet())["ownedIncomplete"] == []


def test_recover_wallet_restores_even_when_the_rebuild_fails(testbed, monkeypatch):
    km = testbed.keymaster
    run(km.create_id("Bob"))
    run(km.backup_wallet())
    run(km.create_id("Alice"))

    _without_index(testbed, monkeypatch)
    assert list(run(km.recover_wallet())["ids"]) == ["Bob"]


# recover_id ------------------------------------------------------------------

def test_recover_id_rebuilds_owned_from_the_index(testbed):
    km = testbed.keymaster
    bob = run(km.create_id("Bob"))
    asset = run(km.create_asset({"name": "thing"}))
    run(km.backup_id("Bob"))
    store = run(km.resolve_did(bob))["didDocumentData"]["backupStore"]
    assert "backup" not in run(km.resolve_asset(store))

    run(km.remove_id("Bob"))
    assert run(km.recover_id(bob)) == "Bob"
    assert run(km.list_assets("Bob")) == sorted([asset, store])


def test_recover_id_restores_an_old_backup(testbed):
    km = testbed.keymaster
    bob = run(km.create_id("Bob"))
    asset = run(km.create_asset({"name": "thing"}))
    _legacy_id_backup(testbed, "Bob")
    run(km.remove_id("Bob"))

    assert run(km.recover_id(bob)) == "Bob"
    assert asset in run(km.list_assets("Bob"))


def test_recover_id_without_the_index_reports_the_identity(testbed, monkeypatch):
    km = testbed.keymaster
    bob = run(km.create_id("Bob"))
    run(km.backup_id("Bob"))
    run(km.remove_id("Bob"))

    _without_index(testbed, monkeypatch)
    assert run(km.recover_id(bob)) == "Bob"
    assert run(km.load_wallet())["ownedIncomplete"] == [bob]


# check_wallet with the controller index ---------------------------------------

def test_check_wallet_counts_an_asset_the_owned_list_lacks_and_fix_adds_it(testbed):
    km = testbed.keymaster
    run(km.create_id("Bob"))
    asset = run(km.create_asset({"name": "thing"}))
    run(km.create_asset({"name": "listed"}))
    run(km.remove_from_owned(asset, "Bob"))

    checked = run(km.check_wallet())
    assert (checked["ownedMissing"], checked["ownedUnchecked"]) == (1, [])
    assert run(km.fix_wallet())["ownedAdded"] == 1
    assert run(km.check_wallet())["ownedMissing"] == 0


def test_check_wallet_counts_a_did_the_index_lists_twice_once(testbed, monkeypatch):
    km = testbed.keymaster
    run(km.create_id("Bob"))
    asset = run(km.create_asset({"name": "thing"}))
    run(km.remove_from_owned(asset, "Bob"))

    async def listing(controller, after=None, limit=None):
        return {"assets": [asset, asset]}

    monkeypatch.setattr(testbed.gatekeeper, "list_controlled_assets", listing)
    assert run(km.check_wallet())["ownedMissing"] == 1
    assert run(km.fix_wallet())["ownedAdded"] == 1


def test_check_wallet_does_not_count_the_assets_of_an_identity_fix_removes(testbed):
    km = testbed.keymaster
    bob = run(km.create_id("Bob"))
    asset = run(km.create_asset({"name": "thing"}))
    run(km.remove_from_owned(asset, "Bob"))
    run(km.create_id("Carol"))
    run(km.revoke_did(bob))

    checked = run(km.check_wallet())
    fixed = run(km.fix_wallet())
    assert fixed["idsRemoved"] == 1
    assert checked["ownedMissing"] == fixed["ownedAdded"] == 0


def test_check_wallet_counts_the_assets_of_a_deactivated_identity_fix_keeps(testbed):
    km = testbed.keymaster
    bob = run(km.create_id("Bob"))
    asset = run(km.create_asset({"name": "thing"}))
    run(km.remove_from_owned(asset, "Bob"))
    wallet = deepcopy(run(km.load_wallet()))
    wallet["ids"]["Bob"]["lightning"] = {"walletId": "w", "adminKey": "a", "invoiceKey": "i"}
    run(km.save_wallet(wallet, overwrite=True))
    run(km.revoke_did(bob))

    checked = run(km.check_wallet())
    fixed = run(km.fix_wallet())
    assert fixed["idsKept"] == ["Bob"]
    assert checked["ownedMissing"] == fixed["ownedAdded"] == 1


def test_check_wallet_does_not_count_an_asset_whose_deletion_waits(testbed):
    km = testbed.keymaster
    run(km.create_id("Bob"))
    asset = run(km.create_asset({"name": "thing"}))
    wallet = deepcopy(run(km.load_wallet()))
    wallet["ids"]["Bob"]["revoking"] = [asset]
    run(km.save_wallet(wallet, overwrite=True))
    run(km.remove_from_owned(asset, "Bob"))

    assert run(km.check_wallet())["ownedMissing"] == 0


def test_check_wallet_reports_an_identity_whose_index_cannot_be_read(testbed, monkeypatch):
    km = testbed.keymaster
    bob = run(km.create_id("Bob"))
    run(km.create_id("Carol"))
    asset = run(km.create_asset({"name": "thing"}))
    run(km.remove_from_owned(asset, "Carol"))
    list_assets = testbed.gatekeeper.list_controlled_assets

    async def listing(controller, after=None, limit=None):
        if controller == bob:
            raise RuntimeError("Client error '404 Not Found'")
        return await list_assets(controller, after=after, limit=limit)

    monkeypatch.setattr(testbed.gatekeeper, "list_controlled_assets", listing)
    checked = run(km.check_wallet())
    assert (checked["ownedMissing"], checked["ownedUnchecked"]) == (1, [bob])


# fix_wallet with the controller index -----------------------------------------

def test_fix_wallet_adds_missing_drops_moved_and_keeps_unresolved(testbed):
    km = testbed.keymaster
    run(km.create_id("Bob"))
    carol = run(km.create_id("Carol"))
    run(km.set_current_id("Bob"))
    missing = run(km.create_asset({"missing": True}))
    moved = run(km.create_asset({"moved": True}))
    unknown = "did:test:zzzzunknown"

    run(km.remove_from_owned(missing, "Bob"))
    run(km.add_to_owned(unknown, "Bob"))
    # Moved by another wallet, so this one still lists it under Bob.
    doc = run(km.resolve_did(moved))
    run(km.update_did(moved, {"didDocument": {**doc["didDocument"], "controller": carol}}))
    run(km.remove_from_owned(moved, "Carol"))

    checked = run(km.check_wallet())
    assert (checked["ownedElsewhere"], checked["ownedMissing"]) == (1, 2)

    fixed = run(km.fix_wallet())
    assert {key: fixed[key] for key in ("ownedAdded", "ownedElsewhere", "ownedRemoved", "ownedUnresolved")} == {
        "ownedAdded": 2, "ownedElsewhere": 1, "ownedRemoved": 1, "ownedUnresolved": 1,
    }
    wallet = run(km.load_wallet())
    assert wallet["ids"]["Bob"]["owned"] == sorted([unknown, missing])
    assert wallet["ids"]["Carol"]["owned"] == [moved]


def test_fix_wallet_drops_an_asset_with_valid_until(testbed):
    km = testbed.keymaster
    run(km.create_id("Bob"))
    valid_until = (datetime.now(timezone.utc) + timedelta(days=1)).isoformat().replace("+00:00", "Z")
    expiring = run(km.create_asset({"name": "expiring"}, {"validUntil": valid_until}))
    run(km.add_to_owned(expiring, "Bob"))

    assert run(km.fix_wallet())["ownedRemoved"] == 1
    assert expiring not in run(km.load_wallet())["ids"]["Bob"].get("owned", [])


def test_fix_wallet_does_not_add_back_from_the_index_an_asset_it_removes(testbed, monkeypatch):
    km = testbed.keymaster
    run(km.create_id("Bob"))
    asset = run(km.create_asset({"name": "thing"}))

    # The index lists the asset under Bob, but it resolves as deactivated.
    async def listing(controller, after=None, limit=None):
        return {"assets": [asset]}

    monkeypatch.setattr(testbed.gatekeeper, "list_controlled_assets", listing)
    resolve = km.resolve_did

    async def resolved(did, options=None):
        doc = await resolve(did, options) if options is not None else await resolve(did)
        if did == asset:
            doc = {**doc, "didDocumentMetadata": {**(doc.get("didDocumentMetadata") or {}), "deactivated": True}}
        return doc

    monkeypatch.setattr(km, "resolve_did", resolved)
    fix = run(km.fix_wallet())
    assert fix["ownedRemoved"] == 1
    assert fix["ownedAdded"] == 0
    assert asset not in run(km.load_wallet())["ids"]["Bob"].get("owned", [])


def test_fix_wallet_does_not_re_add_an_asset_whose_deletion_waits(testbed):
    km = testbed.keymaster
    run(km.create_id("Bob"))
    asset = run(km.create_asset({"name": "thing"}))
    wallet = deepcopy(run(km.load_wallet()))
    wallet["ids"]["Bob"]["revoking"] = [asset]
    run(km.save_wallet(wallet, overwrite=True))
    run(km.remove_from_owned(asset, "Bob"))

    assert run(km.fix_wallet())["ownedAdded"] == 0
    assert run(km.list_assets("Bob")) == []


def test_fix_wallet_adds_nothing_when_the_index_cannot_be_read(testbed, monkeypatch):
    km = testbed.keymaster
    bob = run(km.create_id("Bob"))
    asset = run(km.create_asset({"name": "thing"}))
    run(km.remove_from_owned(asset, "Bob"))

    _without_index(testbed, monkeypatch)
    fixed = run(km.fix_wallet())
    assert fixed["ownedAdded"] == 0
    assert fixed["ownedIncomplete"] == [bob]
    assert run(km.list_assets("Bob")) == []


def test_fix_wallet_removes_nothing_on_a_node_that_has_not_synced(testbed):
    km = testbed.keymaster
    run(km.create_id("Bob"))
    asset = run(km.create_asset({"name": "thing"}))
    run(km.add_to_held(asset))
    run(km.add_alias("thing", asset))
    before = deepcopy(run(km.load_wallet()))
    store = FakeWalletStore()
    store.save_wallet(run(km.export_encrypted_wallet()), overwrite=True)

    # Another node that knows none of the wallet's DIDs.
    other = Keymaster(gatekeeper=FakeGatekeeper(), wallet_store=store, passphrase="passphrase")
    fixed = run(other.fix_wallet())
    assert {key: fixed[key] for key in (
        "idsRemoved", "heldRemoved", "aliasesRemoved", "ownedRemoved",
        "idsUnresolved", "heldUnresolved", "aliasesUnresolved", "ownedUnresolved",
    )} == {
        "idsRemoved": 0, "heldRemoved": 0, "aliasesRemoved": 0, "ownedRemoved": 0,
        "idsUnresolved": 1, "heldUnresolved": 1, "aliasesUnresolved": 1, "ownedUnresolved": 1,
    }
    assert run(other.load_wallet()) == before
