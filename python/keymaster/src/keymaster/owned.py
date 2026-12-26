"""The keys and entries of a wallet's owned-asset store.

Matches packages/keymaster/src/owned.ts: the keys are derived from the wallet's
BIP39 seed with HKDF-SHA256, one label for each use, so they do not depend on
the passphrase. An entry's key is a keyed hash of the identity's DID followed
by a keyed hash of the identity and asset DIDs together, and its value is the
asset DID encrypted with ChaCha20-Poly1305 under a random 12-byte nonce, with
the identity's DID as associated data.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import hashlib
import hmac
import os
from typing import Any, Protocol

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from .crypto import b64url, ub64url

LABEL = "archon-keymaster-owned"
HASH_BYTES = 16
NONCE_BYTES = 12


class OwnedStore(Protocol):
    """Where a wallet's owned assets are kept, outside the wallet itself.

    An entry is a dict with ``prefix``, ``entry`` and ``value``; the state is
    ``{"fingerprint": str, "complete": bool}``.
    """

    def get_owned_state(self) -> dict[str, Any] | None: ...
    def set_owned_state(self, state: dict[str, Any]) -> None: ...
    # Writes each entry whose prefix and entry are not there yet.
    def add_owned(self, entries: list[dict[str, str]]) -> None: ...
    def remove_owned(self, prefix: str, entries: list[str]) -> None: ...
    def list_owned(self, prefix: str) -> list[dict[str, str]]: ...
    def list_owned_prefixes(self) -> list[str]: ...
    def remove_owned_prefix(self, prefix: str) -> None: ...
    # Removes every entry and records ``state``.
    def clear_owned(self, state: dict[str, Any]) -> None: ...


@dataclass
class OwnedKeys:
    fingerprint: str
    identity: bytes
    entry: bytes
    value: bytes
    # The asset of each entry already opened under these keys. An entry's key
    # determines its asset, so it never has to be decrypted twice.
    opened: dict[str, str] = field(default_factory=dict)


def _derive(seed: bytes, use: str) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=f"{LABEL}/{use}".encode()).derive(seed)


def _keyed_hash(key: bytes, text: str) -> str:
    return hmac.new(key, text.encode(), hashlib.sha256).digest()[:HASH_BYTES].hex()


def owned_keys(seed: bytes) -> OwnedKeys:
    return OwnedKeys(
        fingerprint=_keyed_hash(_derive(seed, "fingerprint"), "wallet"),
        identity=_derive(seed, "identity"),
        entry=_derive(seed, "entry"),
        value=_derive(seed, "value"),
    )


def owned_prefix(keys: OwnedKeys, identity: str) -> str:
    return _keyed_hash(keys.identity, identity)


def owned_entry_key(keys: OwnedKeys, identity: str, asset: str) -> str:
    return _keyed_hash(keys.entry, f"{identity} {asset}")


def seal_owned(keys: OwnedKeys, identity: str, asset: str) -> dict[str, str]:
    nonce = os.urandom(NONCE_BYTES)
    sealed = ChaCha20Poly1305(keys.value).encrypt(nonce, asset.encode(), identity.encode())
    return {
        "prefix": owned_prefix(keys, identity),
        "entry": owned_entry_key(keys, identity, asset),
        "value": b64url(nonce + sealed),
    }


def open_owned(keys: OwnedKeys, identity: str, value: str) -> str | None:
    """The asset DID an entry's value holds, or None when it was not sealed
    for this identity under these keys."""
    try:
        data = ub64url(value)
        plain = ChaCha20Poly1305(keys.value).decrypt(data[:NONCE_BYTES], data[NONCE_BYTES:], identity.encode())
        return plain.decode("utf-8")
    except Exception:
        return None


def list_owned_assets(store: OwnedStore, keys: OwnedKeys, identity: str) -> list[str]:
    """Every asset an identity's entries hold, sorted by DID."""
    prefix = owned_prefix(keys, identity)
    assets = []
    for item in store.list_owned(prefix):
        key = prefix + item["entry"]
        asset = keys.opened.get(key)
        if asset is None:
            asset = open_owned(keys, identity, item["value"])
            # A value copied onto another entry's key opens, but does not
            # match that key, and is ignored.
            if asset is not None and owned_entry_key(keys, identity, asset) != item["entry"]:
                asset = None
            if asset is not None:
                keys.opened[key] = asset
        if asset is not None:
            assets.append(asset)
    return sorted(assets)


class MemoryOwnedStore:
    """An owned-asset store held in memory."""

    def __init__(self) -> None:
        self._state: dict[str, Any] | None = None
        self._entries: dict[str, dict[str, str]] = {}

    def get_owned_state(self) -> dict[str, Any] | None:
        return dict(self._state) if self._state else None

    def set_owned_state(self, state: dict[str, Any]) -> None:
        self._state = {"fingerprint": state["fingerprint"], "complete": bool(state["complete"])}

    def add_owned(self, entries: list[dict[str, str]]) -> None:
        for item in entries:
            self._entries.setdefault(item["prefix"], {}).setdefault(item["entry"], item["value"])

    def remove_owned(self, prefix: str, entries: list[str]) -> None:
        group = self._entries.get(prefix)
        if group is None:
            return
        for entry in entries:
            group.pop(entry, None)
        if not group:
            del self._entries[prefix]

    def list_owned(self, prefix: str) -> list[dict[str, str]]:
        return [{"prefix": prefix, "entry": entry, "value": value} for entry, value in self._entries.get(prefix, {}).items()]

    def list_owned_prefixes(self) -> list[str]:
        return list(self._entries)

    def remove_owned_prefix(self, prefix: str) -> None:
        self._entries.pop(prefix, None)

    def clear_owned(self, state: dict[str, Any]) -> None:
        self._entries.clear()
        self.set_owned_state(state)
