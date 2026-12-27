"""The owned-asset store: its keys and entries, its backends, and the wallet
that keeps its lists there (version 3). Mirrors tests/keymaster/owned-store.test.ts
and owned-wallet.test.ts; both ports run tests/fixtures/owned-store-vectors.json."""

from __future__ import annotations

import json
import os
from pathlib import Path
import time

import pytest

from keymaster import Keymaster
from keymaster.crypto import bip39_seed_from_mnemonic
from keymaster.owned import (
    MemoryOwnedStore,
    list_owned_assets,
    open_owned,
    owned_entry_key,
    owned_keys,
    owned_prefix,
    seal_owned,
)
from keymaster.wallet_store import JsonWalletStore, OwnedLog, RedisWalletStore, SqliteWalletStore

from .helpers import FakeGatekeeper, FakeWalletStore, run

VECTORS = json.loads(
    (Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "owned-store-vectors.json").read_text()
)


# Keys and entries ------------------------------------------------------------

def test_derives_the_seed_of_the_vectors_from_their_mnemonic():
    assert bip39_seed_from_mnemonic(VECTORS["mnemonic"]).hex() == VECTORS["seed"]


def test_derives_the_fingerprint_prefixes_and_entry_keys_of_the_vectors():
    keys = owned_keys(bytes.fromhex(VECTORS["seed"]))
    assert keys.fingerprint == VECTORS["fingerprint"]
    for entry in VECTORS["entries"]:
        assert owned_prefix(keys, entry["identity"]) == entry["prefix"]
        assert owned_entry_key(keys, entry["identity"], entry["asset"]) == entry["entry"]


def test_opens_the_values_of_the_vectors_and_only_under_their_identity():
    keys = owned_keys(bytes.fromhex(VECTORS["seed"]))
    for entry in VECTORS["entries"]:
        assert open_owned(keys, entry["identity"], entry["value"]) == entry["asset"]
        assert open_owned(keys, entry["identity"] + "x", entry["value"]) is None
    assert open_owned(owned_keys(bytes(64)), VECTORS["entries"][0]["identity"], VECTORS["entries"][0]["value"]) is None


def test_seals_an_entry_the_vectors_key_and_a_fresh_nonce():
    keys = owned_keys(bytes.fromhex(VECTORS["seed"]))
    entry = VECTORS["entries"][0]
    first = seal_owned(keys, entry["identity"], entry["asset"])
    second = seal_owned(keys, entry["identity"], entry["asset"])
    assert (first["prefix"], first["entry"]) == (entry["prefix"], entry["entry"])
    assert first["value"] != second["value"]
    assert open_owned(keys, entry["identity"], first["value"]) == entry["asset"]
    assert "did:" not in first["prefix"] + first["entry"] + first["value"]


# Backends --------------------------------------------------------------------

def _memory(tmp_path):
    return MemoryOwnedStore(), None


def _json(tmp_path):
    return JsonWalletStore("wallet.json", str(tmp_path)).owned, None


def _sqlite(tmp_path):
    return SqliteWalletStore("wallet.db", str(tmp_path)).owned, None


REDIS_URL = os.environ.get("ARCHON_TEST_REDIS_URL")


def _redis(tmp_path):
    store = RedisWalletStore(REDIS_URL, f"test-owned-py-{os.getpid()}-{time.time_ns()}-[x]")

    def close():
        store.clear_owned({"fingerprint": "", "complete": False})
        store._client.delete(store._state_key)

    return store.owned, close


BACKENDS = [
    pytest.param(_memory, id="memory"),
    pytest.param(_json, id="json"),
    pytest.param(_sqlite, id="sqlite"),
    pytest.param(_redis, id="redis", marks=pytest.mark.skipif(not REDIS_URL, reason="ARCHON_TEST_REDIS_URL is not set")),
]


@pytest.fixture(params=BACKENDS)
def store(request, tmp_path):
    opened, close = request.param(tmp_path)
    yield opened
    if close:
        close()


def test_store_starts_empty(store):
    assert store.get_owned_state() is None
    assert store.list_owned_prefixes() == []
    assert store.list_owned("aa") == []


def test_store_keeps_the_state(store):
    store.set_owned_state({"fingerprint": "f1", "complete": False})
    assert store.get_owned_state() == {"fingerprint": "f1", "complete": False}
    store.set_owned_state({"fingerprint": "f1", "complete": True})
    assert store.get_owned_state() == {"fingerprint": "f1", "complete": True}


def test_store_adds_an_entry_only_when_its_key_is_not_there(store):
    store.add_owned([{"prefix": "aa", "entry": "e1", "value": "v1"}, {"prefix": "aa", "entry": "e2", "value": "v2"}])
    store.add_owned([{"prefix": "aa", "entry": "e1", "value": "other"}, {"prefix": "bb", "entry": "e1", "value": "v3"}])
    listed = sorted(store.list_owned("aa"), key=lambda item: item["entry"])
    assert listed == [{"prefix": "aa", "entry": "e1", "value": "v1"}, {"prefix": "aa", "entry": "e2", "value": "v2"}]
    assert sorted(store.list_owned_prefixes()) == ["aa", "bb"]


def test_store_removes_entries_and_a_whole_prefix(store):
    store.add_owned([
        {"prefix": "aa", "entry": "e1", "value": "v1"},
        {"prefix": "aa", "entry": "e2", "value": "v2"},
        {"prefix": "bb", "entry": "e1", "value": "v3"},
    ])
    store.remove_owned("aa", ["e1", "missing"])
    assert store.list_owned("aa") == [{"prefix": "aa", "entry": "e2", "value": "v2"}]
    store.remove_owned_prefix("bb")
    assert store.list_owned_prefixes() == ["aa"]


def test_store_clears_every_entry_and_records_the_state(store):
    store.set_owned_state({"fingerprint": "f1", "complete": True})
    store.add_owned([{"prefix": "aa", "entry": "e1", "value": "v1"}])
    store.clear_owned({"fingerprint": "f2", "complete": False})
    assert store.list_owned_prefixes() == []
    assert store.get_owned_state() == {"fingerprint": "f2", "complete": False}


def test_store_lists_the_assets_of_the_vectors_in_did_order(store):
    keys = owned_keys(bytes.fromhex(VECTORS["seed"]))
    store.add_owned(list(reversed(VECTORS["entries"])))
    alice = VECTORS["entries"][0]["identity"]
    assert list_owned_assets(store, keys, alice) == VECTORS["log"]["owned"][alice]


def test_ignores_a_value_copied_onto_another_entry_key():
    keys = owned_keys(bytes.fromhex(VECTORS["seed"]))
    store = MemoryOwnedStore()
    first, second = VECTORS["entries"][0], VECTORS["entries"][1]
    store.add_owned([first, {"prefix": second["prefix"], "entry": second["entry"], "value": first["value"]}])
    assert list_owned_assets(store, keys, first["identity"]) == [first["asset"]]


# The JSON log ----------------------------------------------------------------

def test_log_reads_the_log_of_the_vectors_ignoring_a_record_cut_short(tmp_path):
    log_path = tmp_path / "wallet.json.owned"
    log_path.write_text("\n".join(VECTORS["log"]["lines"]) + "\n" + VECTORS["log"]["cutShort"])
    log = OwnedLog(log_path)
    keys = owned_keys(bytes.fromhex(VECTORS["seed"]))
    assert log.get_owned_state() == VECTORS["log"]["state"]
    assert log.list_owned_prefixes() == VECTORS["log"]["prefixes"]
    for identity, owned in VECTORS["log"]["owned"].items():
        assert list_owned_assets(log, keys, identity) == owned


def test_log_truncates_a_record_cut_short_before_it_appends(tmp_path):
    log_path = tmp_path / "wallet.json.owned"
    log_path.write_text('{"add":["aa","e1","v1"]}\n{"add":["aa","e2"')
    OwnedLog(log_path).add_owned([{"prefix": "bb", "entry": "e3", "value": "v3"}])
    assert log_path.read_text() == '{"add":["aa","e1","v1"]}\n{"add":["bb","e3","v3"]}\n'


def test_log_writes_records_as_the_typescript_port_does(tmp_path):
    log_path = tmp_path / "wallet.json.owned"
    log = OwnedLog(log_path)
    log.set_owned_state({"fingerprint": "f", "complete": True})
    log.add_owned([{"prefix": "aa", "entry": f"e{i}", "value": "v"} for i in range(6)])
    log.remove_owned("aa", ["e0"])
    log.add_owned([{"prefix": "bb", "entry": "e", "value": "v"}])
    log.remove_owned_prefix("bb")
    assert log_path.read_text().splitlines() == [
        '{"state":{"fingerprint":"f","complete":true}}',
        *[f'{{"add":["aa","e{i}","v"]}}' for i in range(6)],
        '{"remove":["aa","e0"]}',
        '{"add":["bb","e","v"]}',
        '{"drop":"bb"}',
    ]


def test_log_is_rewritten_once_removed_records_outnumber_live_entries(tmp_path):
    log_path = tmp_path / "wallet.json.owned"
    log = OwnedLog(log_path)
    log.set_owned_state({"fingerprint": "f", "complete": True})
    log.add_owned([{"prefix": "aa", "entry": "keep", "value": "v"}])
    for i in range(5):
        log.add_owned([{"prefix": "aa", "entry": f"e{i}", "value": "v"}])
        log.remove_owned("aa", [f"e{i}"])
    assert len(log_path.read_text().splitlines()) - 1 <= 3
    reopened = OwnedLog(log_path)
    assert reopened.get_owned_state() == {"fingerprint": "f", "complete": True}
    assert reopened.list_owned("aa") == [{"prefix": "aa", "entry": "keep", "value": "v"}]
    assert not list(tmp_path.glob("*.tmp"))


def test_log_takes_over_a_stale_lock(tmp_path):
    log_path = tmp_path / "wallet.json.owned"
    lock = Path(f"{log_path}.lock")
    lock.write_text("")
    old = time.time() - 60
    os.utime(lock, (old, old))
    OwnedLog(log_path).add_owned([{"prefix": "aa", "entry": "e1", "value": "v1"}])
    assert not lock.exists()
    assert OwnedLog(log_path).list_owned("aa") == [{"prefix": "aa", "entry": "e1", "value": "v1"}]


def test_two_json_wallets_in_one_folder_keep_separate_stores(tmp_path):
    first = JsonWalletStore("first.json", str(tmp_path)).owned
    second = JsonWalletStore("second.json", str(tmp_path)).owned
    first.add_owned([{"prefix": "aa", "entry": "e1", "value": "v1"}])
    assert (tmp_path / "first.json.owned").exists()
    assert second.list_owned_prefixes() == []


# The wallet -------------------------------------------------------------------

class NoStore(FakeWalletStore):
    """A backend that keeps owned lists inside the wallet."""

    def __init__(self) -> None:
        super().__init__()
        del self.owned


@pytest.fixture
def gatekeeper():
    # Its own MonkeyPatch, so a test that undoes its patches keeps this one.
    env = pytest.MonkeyPatch()
    env.setenv("PBKDF2_ITERATIONS", "1")
    yield FakeGatekeeper()
    env.undo()


def _on(gatekeeper, store, passphrase="passphrase") -> Keymaster:
    return Keymaster(gatekeeper=gatekeeper, wallet_store=store, passphrase=passphrase)


def _version_two(gatekeeper):
    store = NoStore()
    km = _on(gatekeeper, store)
    run(km.new_wallet())
    run(km.create_id("Alice"))
    a1 = run(km.create_asset({"n": 1}))
    a2 = run(km.create_asset({"n": 2}))
    run(km.create_id("Bob"))
    b1 = run(km.create_asset({"n": 3}))
    return run(km.export_encrypted_wallet()), sorted([a1, a2]), b1


def test_migration_writes_the_lists_then_saves_version_3(gatekeeper):
    exported, alices, b1 = _version_two(gatekeeper)
    assert exported["version"] == 2
    store = FakeWalletStore()
    store.save_wallet(exported, overwrite=True)
    km = _on(gatekeeper, store)

    assert run(km.list_assets("Alice")) == alices
    assert run(km.list_assets("Bob")) == [b1]
    assert store.wallet["version"] == 3
    assert store.owned.get_owned_state()["complete"] is True
    wallet = run(km.load_wallet())
    assert wallet["version"] == 2
    assert wallet["ids"]["Alice"]["owned"] == alices
    assert run(km.export_encrypted_wallet())["version"] == 2


def test_failed_migration_leaves_version_2_and_runs_again(gatekeeper, monkeypatch):
    exported, alices, _ = _version_two(gatekeeper)
    store = FakeWalletStore()
    store.save_wallet(exported, overwrite=True)

    def full(entries):
        raise OSError("No space left on device")

    monkeypatch.setattr(store.owned, "add_owned", full)
    km = _on(gatekeeper, store)
    assert run(km.list_assets("Alice")) == alices
    assert store.wallet["version"] == 2
    assert "No space left" in run(km.check_wallet())["ownedMigrationError"]

    monkeypatch.undo()
    later = _on(gatekeeper, store)
    assert run(later.list_assets("Alice")) == alices
    assert store.wallet["version"] == 3


def test_a_store_of_another_seed_is_emptied_and_rebuilt(gatekeeper, monkeypatch):
    store = FakeWalletStore()
    km = _on(gatekeeper, store)
    run(km.new_wallet())
    alice = run(km.create_id("Alice"))
    asset = run(km.create_asset({"n": 1}))
    store.owned.clear_owned({"fingerprint": "another seed", "complete": True})

    async def missing(controller, after=None, limit=None):
        raise RuntimeError("no index")

    monkeypatch.setattr(gatekeeper, "list_controlled_assets", missing)
    later = _on(gatekeeper, store)
    assert run(later.list_ids()) == ["Alice"]
    assert run(later.list_assets("Alice")) == []
    assert run(later.check_wallet())["ownedStoreIncomplete"] is True
    assert run(later.load_wallet())["ownedIncomplete"] == [alice]
    assert run(later.check_wallet())["ownedUnchecked"] == [alice]

    monkeypatch.undo()
    assert run(later.check_wallet())["ownedMissing"] == 1
    assert run(later.fix_wallet())["ownedAdded"] == 1
    assert run(later.list_assets("Alice")) == [asset]
    checked = run(later.check_wallet())
    assert (checked["ownedStoreIncomplete"], checked["ownedMissing"]) == (False, 0)


def test_a_store_of_another_seed_is_rebuilt_from_the_index_at_load(gatekeeper):
    store = FakeWalletStore()
    km = _on(gatekeeper, store)
    run(km.new_wallet())
    run(km.create_id("Alice"))
    asset = run(km.create_asset({"n": 1}))
    store.owned.clear_owned({"fingerprint": "another seed", "complete": True})

    later = _on(gatekeeper, store)
    assert run(later.list_assets("Alice")) == [asset]
    checked = run(later.check_wallet())
    assert (checked["ownedStoreIncomplete"], checked["ownedMissing"]) == (False, 0)


def test_same_seed_wallet_is_merged_by_identity_did(gatekeeper):
    store = FakeWalletStore()
    km = _on(gatekeeper, store)
    run(km.new_wallet())
    run(km.create_id("Alice"))
    a1 = run(km.create_asset({"n": 1}))
    run(km.create_id("Bob"))
    run(km.create_asset({"n": 2}))

    wallet = run(km.load_wallet())
    del wallet["ids"]["Bob"]
    wallet["ids"]["Carol"] = wallet["ids"].pop("Alice")
    wallet["current"] = "Carol"
    wallet["ids"]["Carol"]["owned"] = ["did:test:fromthesavedwallet"]
    run(km.save_wallet(wallet, overwrite=True))

    assert run(km.list_ids()) == ["Carol"]
    assert run(km.list_assets("Carol")) == sorted([a1, "did:test:fromthesavedwallet"])
    assert len(store.owned.list_owned_prefixes()) == 1


def test_another_seed_wallet_empties_the_store(gatekeeper):
    store = FakeWalletStore()
    km = _on(gatekeeper, store)
    run(km.new_wallet())
    run(km.create_id("Alice"))
    run(km.create_asset({"n": 1}))
    exported, _, b1 = _version_two(gatekeeper)

    assert run(km.save_wallet(exported, overwrite=True))
    assert run(km.list_assets("Bob")) == [b1]
    assert len(store.owned.list_owned_prefixes()) == 2


def test_remove_id_removes_its_entries_and_a_stopped_removal_is_finished_at_load(gatekeeper, monkeypatch):
    store = FakeWalletStore()
    km = _on(gatekeeper, store)
    run(km.new_wallet())
    run(km.create_id("Alice"))
    run(km.create_asset({"n": 1}))
    run(km.create_id("Bob"))
    bobs = run(km.create_asset({"n": 2}))

    def stopped(prefix):
        raise RuntimeError("stopped")

    monkeypatch.setattr(store.owned, "remove_owned_prefix", stopped)
    with pytest.raises(RuntimeError):
        run(km.remove_id("Alice"))
    assert len(store.owned.list_owned_prefixes()) == 2

    monkeypatch.undo()
    later = _on(gatekeeper, store)
    assert run(later.list_ids()) == ["Bob"]
    assert len(store.owned.list_owned_prefixes()) == 1
    assert run(later.list_assets("Bob")) == [bobs]


def test_change_passphrase_keeps_the_fingerprint(gatekeeper):
    store = FakeWalletStore()
    km = _on(gatekeeper, store)
    run(km.new_wallet())
    run(km.create_id("Alice"))
    asset = run(km.create_asset({"n": 1}))
    before = store.owned.get_owned_state()

    run(km.change_passphrase("another passphrase"))
    assert store.owned.get_owned_state() == before
    assert run(_on(gatekeeper, store, "another passphrase").list_assets("Alice")) == [asset]


def test_version_2_removal_takes_out_the_entry_a_failed_migration_wrote(gatekeeper, monkeypatch):
    exported, alices, _ = _version_two(gatekeeper)
    store = FakeWalletStore()
    store.save_wallet(exported, overwrite=True)
    save = store.save_wallet

    def refuse_version_3(wallet, overwrite=False):
        if wallet.get("version") == 3:
            raise OSError("disk full")
        return save(wallet, overwrite)

    monkeypatch.setattr(store, "save_wallet", refuse_version_3)
    km = _on(gatekeeper, store)
    assert run(km.list_assets("Alice")) == alices
    assert run(km.remove_from_owned(alices[0], "Alice")) is True

    monkeypatch.undo()
    later = _on(gatekeeper, store)
    assert run(later.list_assets("Alice")) == alices[1:]
    assert store.wallet["version"] == 3


def test_a_wallet_without_a_store_stays_version_2(gatekeeper):
    store = NoStore()
    km = _on(gatekeeper, store)
    run(km.new_wallet())
    run(km.create_id("Alice"))
    asset = run(km.create_asset({"n": 1}))
    assert store.wallet["version"] == 2
    assert run(km.list_assets("Alice")) == [asset]
    assert run(km.check_wallet())["ownedStoreIncomplete"] is False


def test_recovery_removes_nothing_without_the_index(gatekeeper, monkeypatch):
    store = FakeWalletStore()
    km = _on(gatekeeper, store)
    run(km.new_wallet())
    run(km.create_id("Alice"))
    carol = run(km.create_id("Carol"))
    run(km.set_current_id("Alice"))
    kept = run(km.create_asset({"n": 1}))
    moved = run(km.create_asset({"n": 2}))
    run(km.backup_wallet())
    run(km.transfer_asset(moved, carol))
    run(km.add_to_owned(moved, "Alice"))
    run(km.remove_from_owned(moved, "Carol"))

    async def missing(controller, after=None, limit=None):
        raise RuntimeError("no index")

    monkeypatch.setattr(gatekeeper, "list_controlled_assets", missing)
    run(km.recover_wallet())
    assert run(km.list_assets("Alice")) == sorted([kept, moved])
    assert run(km.check_wallet())["ownedStoreIncomplete"] is True

    monkeypatch.undo()
    run(km.recover_wallet())
    assert run(km.list_assets("Alice")) == [kept]


def test_log_refreshes_the_lock_it_holds_through_an_append_and_a_rewrite(tmp_path):
    log_path = tmp_path / "wallet.json.owned"
    other = OwnedLog(log_path)
    observed: list[bool] = []

    class SlowLog(OwnedLog):
        def _refresh_lock(self) -> None:
            # As if the work so far had taken a minute.
            old = time.time() - 60
            os.utime(f"{log_path}.lock", (old, old))
            super()._refresh_lock()
            observed.append(other.lock_is_stale())

    log = SlowLog(log_path)

    log.add_owned([{"prefix": "aa", "entry": "e1", "value": "v1"}])
    assert observed
    assert True not in observed

    observed.clear()
    log.clear_owned({"fingerprint": "f", "complete": False})
    assert observed
    assert True not in observed


def test_refuses_to_save_a_version_3_wallet_on_a_backend_without_a_store(gatekeeper):
    store = FakeWalletStore()
    km = _on(gatekeeper, store)
    run(km.new_wallet())
    run(km.create_id("Alice"))
    run(km.create_asset({"n": 1}))
    stored = store.load_wallet()
    assert stored["version"] == 3

    other = NoStore()
    target = _on(gatekeeper, other)
    run(target.new_wallet())
    before = other.load_wallet()

    with pytest.raises(Exception, match="export the wallet as version 2"):
        run(target.save_wallet(stored, overwrite=True))
    assert other.load_wallet() == before
    assert run(target.list_ids()) == []


def test_rebuild_stays_incomplete_when_an_identity_is_added_between_pages(gatekeeper, monkeypatch):
    store = FakeWalletStore()
    km = _on(gatekeeper, store)
    run(km.new_wallet())
    run(km.create_id("Alice"))
    run(km.create_asset({"n": 1}))
    store.owned.clear_owned({"fingerprint": "another seed", "complete": True})

    later = _on(gatekeeper, store)
    listing = gatekeeper.list_controlled_assets
    added = []

    async def list_and_add(controller, after=None, limit=None):
        if not added:
            added.append(True)
            # Between the rebuild's reads, outside any turn.
            await later.create_id("Late")
        return await listing(controller, after=after, limit=limit)

    monkeypatch.setattr(gatekeeper, "list_controlled_assets", list_and_add)
    # The first load runs the rebuild before it returns.
    run(later.list_ids())
    assert run(later.list_ids()) == ["Alice", "Late"]
    assert run(later.check_wallet())["ownedStoreIncomplete"] is True

    monkeypatch.undo()
    run(later.fix_wallet())
    checked = run(later.check_wallet())
    assert (checked["ownedStoreIncomplete"], checked["ownedMissing"]) == (False, 0)


def test_rebuild_stays_incomplete_when_a_page_could_not_be_written(gatekeeper, monkeypatch):
    store = FakeWalletStore()
    km = _on(gatekeeper, store)
    run(km.new_wallet())
    alice = run(km.create_id("Alice"))
    run(km.create_id("Bob"))
    run(km.create_asset({"n": 1}))
    store.owned.clear_owned({"fingerprint": "another seed", "complete": True})

    later = _on(gatekeeper, store)
    listing = gatekeeper.list_controlled_assets

    async def list_as_version_two(controller, after=None, limit=None):
        # Alice's page is written while the wallet in memory is version 2,
        # and Bob's after it is version 3 again.
        cache = later._wallet_cache
        if cache is not None:
            cache["version"] = 2 if controller == alice else 3
        return await listing(controller, after=after, limit=limit)

    monkeypatch.setattr(gatekeeper, "list_controlled_assets", list_as_version_two)
    assert run(later.list_ids()) == ["Alice", "Bob"]
    assert later._wallet_cache["version"] == 3
    assert run(later.check_wallet())["ownedStoreIncomplete"] is True


def test_recovery_marks_an_incomplete_store_complete_when_every_index_was_read(gatekeeper):
    store = FakeWalletStore()
    km = _on(gatekeeper, store)
    run(km.new_wallet())
    run(km.create_id("Alice"))
    asset = run(km.create_asset({"n": 1}))
    run(km.backup_wallet())
    state = store.owned.get_owned_state()
    store.owned.set_owned_state({**state, "complete": False})
    assert run(km.check_wallet())["ownedStoreIncomplete"] is True

    run(km.recover_wallet())
    assert run(km.check_wallet())["ownedStoreIncomplete"] is False
    assert run(km.list_assets("Alice")) == [asset]


def test_recovery_stopped_after_saving_the_wallet_leaves_the_store_incomplete(gatekeeper, monkeypatch):
    store = FakeWalletStore()
    km = _on(gatekeeper, store)
    run(km.new_wallet())
    run(km.create_id("Alice"))
    asset = run(km.create_asset({"n": 1}))
    run(km.backup_wallet())
    assert store.owned.get_owned_state()["complete"] is True

    def stopped():
        raise RuntimeError("stopped")

    # _write_restored_entries reads the prefixes after the wallet is saved.
    monkeypatch.setattr(store.owned, "list_owned_prefixes", stopped)
    with pytest.raises(RuntimeError):
        run(km.recover_wallet())
    assert store.owned.get_owned_state()["complete"] is False

    monkeypatch.undo()
    later = _on(gatekeeper, store)
    assert run(later.list_ids()) == ["Alice"]
    assert run(later.list_assets("Alice")) == [asset]
    checked = run(later.check_wallet())
    assert (checked["ownedStoreIncomplete"], checked["ownedMissing"]) == (False, 0)
