"""Atomic saves in the JSON wallet store (#2304).

A save writes a temporary file beside the wallet and renames it over the
wallet, so a failed save leaves the previous wallet readable.
"""

from __future__ import annotations

import os
import stat

import pytest

from keymaster import wallet_store
from keymaster.wallet_store import JsonWalletStore

OLD = {"version": 2, "seed": {}, "counter": 1, "current": "Alice", "ids": {}}
NEW = {"version": 2, "seed": {}, "counter": 2, "current": "Bob", "ids": {}}


def test_leaves_the_old_wallet_readable_when_the_rename_fails(tmp_path, monkeypatch) -> None:
    store = JsonWalletStore("wallet.json", str(tmp_path))
    assert store.save_wallet(OLD)

    def fail(*_args, **_kwargs):
        raise OSError("rename failed")

    monkeypatch.setattr(wallet_store.os, "replace", fail)
    with pytest.raises(OSError, match="rename failed"):
        store.save_wallet(NEW, overwrite=True)

    assert store.load_wallet() == OLD
    assert sorted(os.listdir(tmp_path)) == ["wallet.json"]


def test_leaves_the_old_wallet_readable_when_the_flush_fails(tmp_path, monkeypatch) -> None:
    store = JsonWalletStore("wallet.json", str(tmp_path))
    assert store.save_wallet(OLD)

    def fail(_fd):
        raise OSError("EIO")

    monkeypatch.setattr(wallet_store.os, "fsync", fail)
    with pytest.raises(OSError, match="EIO"):
        store.save_wallet(NEW, overwrite=True)

    assert store.load_wallet() == OLD
    assert sorted(os.listdir(tmp_path)) == ["wallet.json"]


@pytest.mark.skipif(os.name == "nt", reason="POSIX file modes and directory fsync")
def test_writes_the_wallet_readable_by_its_owner_only_and_flushes_file_and_directory(tmp_path, monkeypatch) -> None:
    synced: list[bool] = []
    real_fsync = os.fsync

    def record(fd):
        synced.append(stat.S_ISDIR(os.fstat(fd).st_mode))
        real_fsync(fd)

    monkeypatch.setattr(wallet_store.os, "fsync", record)
    store = JsonWalletStore("wallet.json", str(tmp_path))
    assert store.save_wallet(OLD)

    assert stat.S_IMODE(os.stat(tmp_path / "wallet.json").st_mode) == 0o600
    assert synced == [False, True]
    assert sorted(os.listdir(tmp_path)) == ["wallet.json"]
    assert store.load_wallet() == OLD


def test_preserves_an_existing_wallet_unless_overwrite_is_set(tmp_path) -> None:
    store = JsonWalletStore("wallet.json", str(tmp_path / "nested"))
    assert store.save_wallet(OLD)
    assert store.save_wallet(NEW) is False
    assert store.load_wallet() == OLD
    assert store.save_wallet(NEW, overwrite=True)
    assert store.load_wallet() == NEW
