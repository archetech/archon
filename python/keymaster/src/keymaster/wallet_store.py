from __future__ import annotations

from contextlib import closing, contextmanager
import json
import os
from pathlib import Path
import re
import sqlite3
import tempfile
import threading
import time
from typing import Any, Iterator

import redis as redis_lib


def _compact(value: Any) -> str:
    # Separators match JSON.stringify, so both ports write the same bytes.
    return json.dumps(value, separators=(",", ":"))


def _state(state: dict[str, Any]) -> dict[str, Any]:
    return {"fingerprint": str(state["fingerprint"]), "complete": bool(state["complete"])}


# A lock older than this was left by a process that stopped holding it. The
# holder refreshes the lock's time during long work (_refresh_lock), so age
# alone marks a holder that stopped.
_LOCK_WAIT_SECONDS = 30.0
_LOCK_STALE_SECONDS = 10.0
# Lines written between two refreshes of the lock during an append or a rewrite.
_REWRITE_CHUNK = 10_000


class OwnedLog:
    """The owned-asset store of a JSON wallet, matching OwnedLog in
    packages/keymaster/src/db/owned-log.ts: a log beside the wallet file, named
    after it (``wallet.json`` -> ``wallet.json.owned``). Each line is one JSON
    record::

        {"state":{"fingerprint":"...","complete":true}}
        {"add":["<prefix>","<entry>","<value>"]}
        {"remove":["<prefix>","<entry>"]}
        {"drop":"<prefix>"}

    Each change appends records and flushes them. A last line without its line
    feed was cut short by a crash: reading ignores it, and the next append
    first truncates the file to the last whole record. When removed and
    superseded records outnumber live entries, the log is rewritten without
    them through a temporary file and a rename. Appends and rewrites hold the
    lock file ``<log>.lock``, created exclusively, as the TypeScript port does.
    """

    def __init__(self, log_path: Path):
        self._path = log_path
        self._lock_path = Path(f"{log_path}.lock")
        self._snapshot: dict[str, Any] | None = None

    @staticmethod
    def _empty() -> dict[str, Any]:
        return {"stat": None, "state": None, "groups": {}, "records": 0, "live": 0}

    @staticmethod
    def _apply(snapshot: dict[str, Any], record: dict[str, Any]) -> None:
        groups: dict[str, dict[str, str]] = snapshot["groups"]
        if "state" in record:
            snapshot["state"] = _state(record["state"])
        elif "add" in record:
            prefix, entry, value = record["add"]
            group = groups.setdefault(prefix, {})
            if entry not in group:
                snapshot["live"] += 1
            group[entry] = value
        elif "remove" in record:
            prefix, entry = record["remove"]
            group = groups.get(prefix)
            if group is not None and entry in group:
                del group[entry]
                snapshot["live"] -= 1
                if not group:
                    del groups[prefix]
        elif "drop" in record:
            group = groups.pop(record["drop"], None)
            if group is not None:
                snapshot["live"] -= len(group)

    @staticmethod
    def _stat_key(stat: os.stat_result) -> tuple[int, int, int]:
        return (stat.st_ino, stat.st_size, stat.st_mtime_ns)

    def _read(self) -> dict[str, Any]:
        try:
            stat = os.stat(self._path)
        except FileNotFoundError:
            self._snapshot = self._empty()
            return self._snapshot
        key = self._stat_key(stat)
        if self._snapshot is not None and self._snapshot["stat"] == key:
            return self._snapshot

        snapshot = self._empty()
        lines = self._path.read_bytes().split(b"\n")
        # The bytes after the last line feed are a record cut short, or nothing.
        lines.pop()
        for line in lines:
            snapshot["records"] += 1
            try:
                self._apply(snapshot, json.loads(line))
            except Exception:
                # A record that cannot be read counts as a removed one.
                pass
        snapshot["stat"] = key
        self._snapshot = snapshot
        return snapshot

    @contextmanager
    def _locked(self) -> Iterator[None]:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        deadline = time.monotonic() + _LOCK_WAIT_SECONDS
        while True:
            try:
                os.close(os.open(self._lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
                break
            except FileExistsError:
                pass
            try:
                if self.lock_is_stale():
                    os.unlink(self._lock_path)
                    continue
            except FileNotFoundError:
                continue
            if time.monotonic() > deadline:
                raise TimeoutError(f"Timed out waiting for {self._lock_path}")
            time.sleep(0.02)
        try:
            yield
        finally:
            try:
                os.unlink(self._lock_path)
            except FileNotFoundError:
                pass

    def lock_is_stale(self) -> bool:
        """Whether the lock was last refreshed long enough ago that its holder
        has stopped. Raises FileNotFoundError when there is no lock."""
        return time.time() - os.stat(self._lock_path).st_mtime > _LOCK_STALE_SECONDS

    def _refresh_lock(self) -> None:
        # Sets the lock's time to now, so a lock held through long work is not
        # taken for one whose holder stopped.
        try:
            os.utime(self._lock_path)
        except FileNotFoundError:
            pass

    def _append(self, records: list[dict[str, Any]]) -> None:
        before = self._read()
        before_size = before["stat"][1] if before["stat"] else 0
        fd = os.open(self._path, os.O_RDWR | os.O_CREAT | os.O_APPEND, 0o600)
        snapshot: dict[str, Any] | None = before
        try:
            size = os.fstat(fd).st_size
            if size > 0 and os.pread(fd, 1, size - 1) != b"\n":
                # A record cut short: keep everything up to the last whole one.
                contents = self._path.read_bytes()
                os.ftruncate(fd, contents.rfind(b"\n") + 1)
            for start in range(0, len(records), _REWRITE_CHUNK):
                chunk = records[start:start + _REWRITE_CHUNK]
                os.write(fd, "".join(_compact(record) + "\n" for record in chunk).encode())
                self._refresh_lock()
            os.fsync(fd)
            self._refresh_lock()
            if before_size != size:
                snapshot = None
            else:
                for record in records:
                    snapshot["records"] += 1
                    self._apply(snapshot, record)
                snapshot["stat"] = self._stat_key(os.fstat(fd))
        finally:
            os.close(fd)
        self._snapshot = snapshot
        if snapshot is not None:
            dead = snapshot["records"] - snapshot["live"] - (1 if snapshot["state"] else 0)
            if dead > snapshot["live"]:
                self._rewrite(snapshot["state"], snapshot["groups"])

    def _rewrite(self, state: dict[str, Any] | None, groups: dict[str, dict[str, str]]) -> None:
        parts = []
        if state:
            parts.append(_compact({"state": state}) + "\n")
        for prefix, group in groups.items():
            for entry, value in group.items():
                parts.append(_compact({"add": [prefix, entry, value]}) + "\n")
        fd, tmp_name = tempfile.mkstemp(prefix=f"{self._path.name}.", suffix=".tmp", dir=self._path.parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                for start in range(0, len(parts), _REWRITE_CHUNK):
                    handle.write("".join(parts[start:start + _REWRITE_CHUNK]))
                    self._refresh_lock()
                handle.flush()
                os.fsync(handle.fileno())
            self._refresh_lock()
            os.replace(tmp_name, self._path)
        except BaseException:
            try:
                os.unlink(tmp_name)
            except FileNotFoundError:
                pass
            raise
        _sync_directory(self._path.parent)
        self._snapshot = None

    def get_owned_state(self) -> dict[str, Any] | None:
        state = self._read()["state"]
        return dict(state) if state else None

    def set_owned_state(self, state: dict[str, Any]) -> None:
        with self._locked():
            self._append([{"state": _state(state)}])

    def add_owned(self, entries: list[dict[str, str]]) -> None:
        with self._locked():
            groups = self._read()["groups"]
            records = []
            seen: set[tuple[str, str]] = set()
            for item in entries:
                key = (item["prefix"], item["entry"])
                if item["entry"] not in groups.get(item["prefix"], {}) and key not in seen:
                    seen.add(key)
                    records.append({"add": [item["prefix"], item["entry"], item["value"]]})
            if records:
                self._append(records)

    def remove_owned(self, prefix: str, entries: list[str]) -> None:
        with self._locked():
            group = self._read()["groups"].get(prefix, {})
            records = [{"remove": [prefix, entry]} for entry in entries if entry in group]
            if records:
                self._append(records)

    def list_owned(self, prefix: str) -> list[dict[str, str]]:
        group = self._read()["groups"].get(prefix, {})
        return [{"prefix": prefix, "entry": entry, "value": value} for entry, value in group.items()]

    def list_owned_prefixes(self) -> list[str]:
        return list(self._read()["groups"])

    def remove_owned_prefix(self, prefix: str) -> None:
        with self._locked():
            if prefix in self._read()["groups"]:
                self._append([{"drop": prefix}])

    def clear_owned(self, state: dict[str, Any]) -> None:
        with self._locked():
            self._rewrite(_state(state), {})


class JsonWalletStore:
    def __init__(self, wallet_file_name: str = "wallet.json", data_folder: str = "data"):
        self._data_dir = Path(data_folder)
        self._wallet_path = self._data_dir / wallet_file_name
        self._lock = threading.RLock()
        self.owned = OwnedLog(Path(f"{self._wallet_path}.owned"))

    def save_wallet(self, wallet: dict[str, Any], overwrite: bool = False) -> bool:
        with self._lock:
            if self._wallet_path.exists() and not overwrite:
                return False
            self._data_dir.mkdir(parents=True, exist_ok=True)
            self._write_atomically(json.dumps(wallet, indent=4))
            return True

    def _write_atomically(self, contents: str) -> None:
        # Writes a temporary file beside the wallet and renames it over the
        # wallet, so a crash or a full disk leaves either the old wallet or the
        # new one, never a truncated file. mkstemp creates the file with mode
        # 0600, so the wallet is never readable by others, and it is flushed
        # before the rename. The directory is flushed after it, so the new name
        # survives a power loss.
        fd, tmp_name = tempfile.mkstemp(
            prefix=f"{self._wallet_path.name}.", suffix=".tmp", dir=self._wallet_path.parent
        )
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(contents)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp_name, self._wallet_path)
        except BaseException:
            try:
                os.unlink(tmp_name)
            except FileNotFoundError:
                pass
            raise
        _sync_directory(self._wallet_path.parent)

    def load_wallet(self) -> dict[str, Any] | None:
        with self._lock:
            if not self._wallet_path.exists():
                return None
            return json.loads(self._wallet_path.read_text(encoding="utf-8"))


def _sync_directory(directory: Path) -> None:
    # Windows cannot open a directory for fsync, and NTFS records a rename
    # without it.
    if os.name == "nt":
        return
    fd = os.open(directory, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


class SqliteWalletStore:
    """SQLite-backed wallet store, matching WalletSQLite in packages/keymaster/src/db/sqlite.ts.

    The point of this backend is that one machine can hold one wallet: the
    TypeScript CLI and this one open the same file, so the schema and the row
    it writes are that CLI's, not a shape of our own.
    """

    def __init__(self, wallet_file_name: str = "wallet.db", data_folder: str = "data"):
        # An absolute path is a location, not a name to hang under data_folder.
        # Said outright rather than left to pathlib, which drops the left side
        # of a join when the right is absolute: the rule is the same one
        # WalletSQLite states, where joining really would give `data//home/...`.
        name = Path(wallet_file_name)
        self._wallet_path = name if name.is_absolute() else Path(data_folder) / name
        self._lock = threading.RLock()
        # The owned-asset entries are rows of their own table, as in WalletSQLite.
        self.owned = self

    def _connect(self) -> sqlite3.Connection:
        # The JSON backend creates its folder; sqlite3 reports "unable to open
        # database file" rather than creating one.
        self._wallet_path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(self._wallet_path)
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS wallet (
                id INTEGER PRIMARY KEY,
                data TEXT NOT NULL
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS wallet_owned (
                prefix TEXT NOT NULL,
                entry TEXT NOT NULL,
                value TEXT NOT NULL,
                PRIMARY KEY (prefix, entry)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS wallet_owned_state (
                id INTEGER PRIMARY KEY,
                data TEXT NOT NULL
            )
            """
        )
        return connection

    def get_owned_state(self) -> dict[str, Any] | None:
        with self._lock, closing(self._connect()) as connection:
            row = connection.execute("SELECT data FROM wallet_owned_state WHERE id = 1").fetchone()
            return json.loads(row[0]) if row else None

    def set_owned_state(self, state: dict[str, Any]) -> None:
        with self._lock, closing(self._connect()) as connection:
            connection.execute("INSERT OR REPLACE INTO wallet_owned_state (id, data) VALUES (1, ?)", (_compact(_state(state)),))
            connection.commit()

    def add_owned(self, entries: list[dict[str, str]]) -> None:
        with self._lock, closing(self._connect()) as connection:
            connection.executemany(
                "INSERT OR IGNORE INTO wallet_owned (prefix, entry, value) VALUES (?, ?, ?)",
                [(item["prefix"], item["entry"], item["value"]) for item in entries],
            )
            connection.commit()

    def remove_owned(self, prefix: str, entries: list[str]) -> None:
        with self._lock, closing(self._connect()) as connection:
            connection.executemany(
                "DELETE FROM wallet_owned WHERE prefix = ? AND entry = ?",
                [(prefix, entry) for entry in entries],
            )
            connection.commit()

    def list_owned(self, prefix: str) -> list[dict[str, str]]:
        with self._lock, closing(self._connect()) as connection:
            rows = connection.execute("SELECT entry, value FROM wallet_owned WHERE prefix = ?", (prefix,)).fetchall()
            return [{"prefix": prefix, "entry": entry, "value": value} for entry, value in rows]

    def list_owned_prefixes(self) -> list[str]:
        with self._lock, closing(self._connect()) as connection:
            return [row[0] for row in connection.execute("SELECT DISTINCT prefix FROM wallet_owned").fetchall()]

    def remove_owned_prefix(self, prefix: str) -> None:
        with self._lock, closing(self._connect()) as connection:
            connection.execute("DELETE FROM wallet_owned WHERE prefix = ?", (prefix,))
            connection.commit()

    def clear_owned(self, state: dict[str, Any]) -> None:
        with self._lock, closing(self._connect()) as connection:
            connection.execute("DELETE FROM wallet_owned")
            connection.execute("INSERT OR REPLACE INTO wallet_owned_state (id, data) VALUES (1, ?)", (_compact(_state(state)),))
            connection.commit()

    def save_wallet(self, wallet: dict[str, Any], overwrite: bool = False) -> bool:
        with self._lock, closing(self._connect()) as connection:
            exists = connection.execute("SELECT 1 FROM wallet LIMIT 1").fetchone()
            if exists and not overwrite:
                return False

            connection.execute("DELETE FROM wallet")
            # Separators match JSON.stringify, so the two CLIs write the same
            # bytes for the same wallet.
            connection.execute(
                "INSERT INTO wallet (data) VALUES (?)",
                (json.dumps(wallet, separators=(",", ":")),),
            )
            connection.commit()
            return True

    def load_wallet(self) -> dict[str, Any] | None:
        with self._lock, closing(self._connect()) as connection:
            row = connection.execute("SELECT data FROM wallet LIMIT 1").fetchone()
            if row is None:
                return None
            return json.loads(row[0])


class RedisWalletStore:
    """Redis-backed wallet store, matching the behaviour of WalletRedis in the TypeScript service."""

    def __init__(self, redis_url: str = "redis://localhost:6379", wallet_key: str = "wallet"):
        self._wallet_key = wallet_key
        self._client = redis_lib.from_url(redis_url, decode_responses=True)
        # The owned-asset entries of each identity are a hash at
        # <wallet_key>:owned:<prefix>, from entry to value, and the store's
        # state is JSON at <wallet_key>:owned-state, as in WalletRedis.
        self.owned = self

    def save_wallet(self, wallet: dict[str, Any], overwrite: bool = False) -> bool:
        exists = self._client.exists(self._wallet_key)
        if exists and not overwrite:
            return False
        self._client.set(self._wallet_key, json.dumps(wallet))
        return True

    def load_wallet(self) -> dict[str, Any] | None:
        data = self._client.get(self._wallet_key)
        if data is None:
            return None
        return json.loads(data)

    @property
    def _state_key(self) -> str:
        return f"{self._wallet_key}:owned-state"

    def _prefix_key(self, prefix: str) -> str:
        return f"{self._wallet_key}:owned:{prefix}"

    def _prefix_keys(self) -> list[str]:
        pattern = re.sub(r"([*?\[\]\\])", r"\\\1", self._wallet_key) + ":owned:*"
        return list(self._client.scan_iter(match=pattern, count=1000))

    def get_owned_state(self) -> dict[str, Any] | None:
        data = self._client.get(self._state_key)
        return json.loads(data) if data else None

    def set_owned_state(self, state: dict[str, Any]) -> None:
        self._client.set(self._state_key, _compact(_state(state)))

    def add_owned(self, entries: list[dict[str, str]]) -> None:
        if not entries:
            return
        pipeline = self._client.pipeline(transaction=False)
        for item in entries:
            pipeline.hsetnx(self._prefix_key(item["prefix"]), item["entry"], item["value"])
        pipeline.execute()

    def remove_owned(self, prefix: str, entries: list[str]) -> None:
        if entries:
            self._client.hdel(self._prefix_key(prefix), *entries)

    def list_owned(self, prefix: str) -> list[dict[str, str]]:
        found = self._client.hgetall(self._prefix_key(prefix))
        return [{"prefix": prefix, "entry": entry, "value": value} for entry, value in found.items()]

    def list_owned_prefixes(self) -> list[str]:
        start = len(f"{self._wallet_key}:owned:")
        return [key[start:] for key in self._prefix_keys()]

    def remove_owned_prefix(self, prefix: str) -> None:
        self._client.delete(self._prefix_key(prefix))

    def clear_owned(self, state: dict[str, Any]) -> None:
        keys = self._prefix_keys()
        if keys:
            self._client.delete(*keys)
        self.set_owned_state(state)
