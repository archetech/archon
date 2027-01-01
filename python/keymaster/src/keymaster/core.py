from __future__ import annotations

import asyncio
import base64
from collections.abc import AsyncIterable
import contextvars
from copy import deepcopy
import json
import logging
import os
import re
import struct
from typing import Any, NamedTuple, Protocol, cast
from urllib.parse import urlparse

import httpx

from .backups import (
    BACKUP_FIELD,
    BACKUP_LIMIT,
    backup_in,
    backup_operation_size,
    id_for_backup,
    largest_id_field,
    largest_wallet_field,
    for_each_controller_page,
    read_controller_index,
    rebuild_owned,
    wallet_for_backup,
)
from .owned import (
    OwnedKeys,
    list_owned_assets,
    owned_entry_key,
    owned_keys,
    owned_prefix,
    seal_owned,
)
from .cashu import CashuStateError, CashuWallet, has_cashu_state
from . import nip44
from .errors import KeymasterError
from .grant import (
    anchored_on,
    grant_in,
    grant_member,
    grant_request_id,
    grant_request_of,
    is_date_time,
    is_name_list,
    is_site_service_id,
    site_address,
    SITE_FRAGMENT,
    SITE_SERVICE_TYPE,
)
from .memeplex import Memeplex
from .net import fetch_public_https, is_private_hostname
from bolt11 import decode as decode_bolt11
from cryptography.exceptions import InvalidTag

from .crypto import (
    b64url,
    bip39_seed_from_mnemonic,
    decrypt_bytes,
    decrypt_message,
    decrypt_with_passphrase,
    derive_private_key_bytes,
    encrypt_bytes,
    encrypt_message,
    encrypt_with_passphrase,
    generate_jwk_pair,
    generate_mnemonic,
    canonicalize_json,
    hash_json,
    hash_message,
    hd_root_from_mnemonic,
    jwk_to_nostr,
    jwk_to_nsec,
    nsec_to_jwk,
    private_key_to_jwk_pair,
    sign_hash,
    sign_schnorr,
    slip10_ed25519_bytes,
    ub64url,
    verify_sig,
)
from . import didcomm_crypto as dc
from . import didcomm_protocols as dc_protocols


LOGGER = logging.getLogger(__name__)

DEFAULT_SCHEMA = {
    "$schema": "http://json-schema.org/draft-07/schema#",
    "type": "object",
    "properties": {"propertyName": {"type": "string"}},
    "required": ["propertyName"],
}


class DmailTags:
    DMAIL = "dmail"
    INBOX = "inbox"
    UNREAD = "unread"
    SENT = "sent"
    DRAFT = "draft"


class NoticeTags:
    DMAIL = "dmail"
    POLL = "poll"
    BALLOT = "ballot"
    CREDENTIAL = "credential"


class PollItems:
    POLL = "poll"
    RESULTS = "results"


# Sentinel distinguishing "capabilities not yet fetched" from "node has no manifest" (None).
_UNFETCHED = object()


# Data Integrity verification methods are Multikeys, whose term this context
# defines.
MULTIKEY_CONTEXT = "https://w3id.org/security/multikey/v1"
# Registries with no chain to anchor an operation: what a node accepts on one
# of them is in effect at once.
UNANCHORED_REGISTRIES = ("local", "hyperswarm", "pin")
MAX_SAFE_INTEGER = 2**53 - 1
# How many key indexes past an identity's stored one the wallet derives when
# looking for the key its document names. Each rotation advances the index by
# one, so this covers a backup made up to that many rotations ago.
KEY_SEARCH_AHEAD = 100


def _key_indexes(stored: int, last: int | None = None) -> list[int]:
    """The indexes at which an identity's keys are looked for: its stored
    index and the ones before it, then those after it up to `last`."""
    return [*range(stored, -1, -1), *range(stored + 1, (stored if last is None else last) + 1)]

# What Keymaster says of a grant request it cannot read, by why.
_REQUEST_REFUSALS = {
    "deleted": "deleted",
    "not-an-asset": "not an asset",
    "changed": "changed since it was created, so who asks is not established",
    "not-a-request": "not a grant request",
}

# No registered Data Integrity cryptosuite covers secp256k1 -- vc-di-ecdsa
# defines P-256 and P-384 only -- so the secp256k1 credential proof names a
# suite Archon defines rather than claiming one it does not implement. The bytes
# are unchanged: JCS canonicalization, sha256, base64url signature.
ARCHON_SECP256K1_CRYPTOSUITE = "archon-ecdsa-secp256k1-jcs-2026"


def _assign_requests(accepts: list[list[int]]) -> list[int]:
    """Assign distinct candidates to requests, maximizing how many are met.

    accepts[r] lists the candidates request r accepts; the result gives each
    request's candidate or -1. First-fit choice can spend a credential on a
    request another could have met; augmenting paths reassign it. Mirrors
    assignRequests in the TypeScript keymaster.
    """
    holder: dict[int, int] = {}

    def claim(request: int, seen: set[int]) -> bool:
        for candidate in accepts[request]:
            if candidate in seen:
                continue
            seen.add(candidate)
            current = holder.get(candidate)
            if current is None or claim(current, seen):
                holder[candidate] = request
                return True
        return False

    for request in range(len(accepts)):
        claim(request, set())

    assigned = [-1] * len(accepts)
    for candidate, request in holder.items():
        assigned[request] = candidate
    return assigned


def _proofs_of(payload: dict[str, Any]) -> list[dict[str, Any]]:
    """The proofs on a document, however it carries them."""
    proof = payload.get("proof") if isinstance(payload, dict) else None
    if not proof:
        return []
    return [p for p in (proof if isinstance(proof, list) else [proof]) if isinstance(p, dict)]


def _absolute_key_id(ref: Any, did: str) -> str | None:
    """A verification method reference as a whole DID URL.

    References are written relatively (`#key-1`, which the gatekeeper emits) and
    absolutely (`did:cid:...#key-1`, which publish_didcomm emits); both resolve
    against the document's own DID. Comparing whole URLs keeps a method
    controlled by another DID -- `did:other:123#key-1` -- from matching the
    local `#key-1`. Mirrors absoluteKeyId in the TypeScript keymaster.
    """
    if not isinstance(ref, str):
        return None

    return f"{did}{ref}" if ref.startswith("#") else ref


class WalletNotFoundError(KeymasterError):
    """The wallet store is empty and this surface does not provision wallets."""


class UnknownIDError(KeymasterError):
    pass


class LightningNotConfiguredError(KeymasterError):
    type = "Lightning not configured"

    def __init__(self, detail: str | None = None) -> None:
        super().__init__(f"{self.type}: {detail}" if detail else self.type)


class LightningStateError(KeymasterError):
    type = "Lightning state present"

    def __init__(self, detail: str | None = None) -> None:
        super().__init__(f"{self.type}: {detail}" if detail else self.type)


# The keys are the only way to reach the funds, and come from LNbits, so the
# recovery phrase cannot recreate them.
def has_lightning_keys(id_info: dict[str, Any]) -> bool:
    return bool(id_info.get("lightning"))


def fix_removes_id(id_info: dict[str, Any], state: str) -> bool:
    """Whether fix_wallet removes an identity whose DID is in this state. One
    that holds Cashu state or Lightning keys is kept, because its funds do not
    depend on the DID resolving."""
    return state == "deactivated" and not has_cashu_state(id_info) and not has_lightning_keys(id_info)


class GatekeeperProtocol(Protocol):
    url: str

    async def list_registries(self) -> list[str]: ...
    async def create_did(self, operation: dict[str, Any]) -> str: ...
    async def resolve_did(self, did: str, options: dict[str, Any] | None = None) -> dict[str, Any]: ...
    async def resolve_versions(self, dids: list[str]) -> list[list[dict[str, Any]]]: ...
    async def update_did(self, operation: dict[str, Any]) -> bool: ...
    async def delete_did(self, operation: dict[str, Any]) -> bool: ...
    async def get_block(self, registry: str, block: str | None = None) -> dict[str, Any] | None: ...
    async def search(self, query: dict[str, Any]) -> list[str]: ...
    async def add_data(self, data: bytes) -> str: ...
    async def get_data(self, cid: str) -> bytes | None: ...
    async def add_text(self, text: str) -> str: ...
    async def get_text(self, cid: str) -> str | None: ...
    async def create_lightning_wallet(self, name: str) -> dict[str, Any]: ...
    async def get_lightning_balance(self, invoice_key: str) -> dict[str, Any]: ...
    async def create_lightning_invoice(self, invoice_key: str, amount: int, memo: str) -> dict[str, Any]: ...
    async def pay_lightning_invoice(self, admin_key: str, bolt11: str) -> dict[str, Any]: ...
    async def check_lightning_payment(self, invoice_key: str, payment_hash: str) -> dict[str, Any]: ...
    async def publish_lightning(self, did: str, invoice_key: str, proof: dict[str, Any]) -> dict[str, Any]: ...
    async def unpublish_lightning(self, did: str, authority: dict[str, Any]) -> bool: ...
    async def zap_lightning(self, admin_key: str, did: str, amount: int, memo: str | None = None) -> dict[str, Any]: ...
    async def get_lightning_payments(self, admin_key: str) -> list[dict[str, Any]]: ...


class WalletStoreProtocol(Protocol):
    def save_wallet(self, wallet: dict[str, Any], overwrite: bool = False) -> bool: ...
    def load_wallet(self) -> dict[str, Any] | None: ...
    # A store may also have ``owned``, an OwnedStore (keymaster/owned.py). One
    # without it keeps owned lists inside the wallet (version 2).


class _WalletLock:
    """The wallet queue: an asyncio lock that also records which task holds
    it, so a load inside a turn does not wait on the turn it is in. The task is
    compared, not only the context variable, because a task created during a
    turn starts with a copy of its creator's context."""

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._held: contextvars.ContextVar[asyncio.Task[Any] | None] = contextvars.ContextVar(f"wallet_lock_{id(self)}", default=None)
        self._tokens: list[contextvars.Token[asyncio.Task[Any] | None]] = []

    def held(self) -> bool:
        task = self._held.get()
        return task is not None and task is asyncio.current_task()

    def locked(self) -> bool:
        return self._lock.locked()

    async def acquire(self) -> bool:
        await self._lock.acquire()
        self._tokens.append(self._held.set(asyncio.current_task()))
        return True

    def release(self) -> None:
        self._held.reset(self._tokens.pop())
        self._lock.release()

    async def __aenter__(self) -> None:
        await self.acquire()

    async def __aexit__(self, *exc: Any) -> None:
        self.release()


def _voter_of(versions: list[dict[str, Any]]) -> str | None:
    """A ballot's voter is whoever created its asset: the controller of its
    first version. Its current controller is not, because an asset's owner can
    transfer it to any identity without that identity's consent. Gatekeeper
    accepts each update only when the previous version's controller signs it,
    so when every version has the creator as its controller, the creator wrote
    every version. A ballot whose controller has ever been anyone else is from
    no one."""
    if not versions:
        return None
    creator = (versions[0].get("didDocument") or {}).get("controller")
    if not isinstance(creator, str) or creator == "":
        return None
    if all((version.get("didDocument") or {}).get("controller") == creator for version in versions):
        return creator
    return None


def _recorded_ballot(text: str) -> tuple[str, str | None]:
    """What a poll stores for a recorded ballot: its DID and the version that
    was recorded, which is the version counted. A poll recorded before versions
    were stored holds the ballot's DID alone, and its current version is
    counted."""
    try:
        parsed = json.loads(text)
    except ValueError:
        return text, None
    if isinstance(parsed, dict) and isinstance(parsed.get("ballot"), str) and isinstance(parsed.get("versionId"), str):
        return parsed["ballot"], parsed["versionId"]
    return text, None


class _RootCache(NamedTuple):
    # An HD root, the BIP39 seed the SLIP-0010 curves derive from, and the
    # identity of the wallet both came from. One value, so a root can never be
    # observed under another wallet's identity: encrypting a *different* wallet
    # finds the identity does not match and re-derives, rather than reusing a
    # stale root. Callers take the entry rather than reading self._root_cache
    # after their own await, which anything changing wallets could replace.
    root: Any
    seed: bytes
    id: str | None



def _sender_of(versions: list[dict[str, Any]]) -> str | None:
    """A dmail's sender is whoever created its asset: the controller of its
    first version. Its current controller is not, because an asset's owner can
    transfer it to any identity without that identity's consent. Gatekeeper
    accepts each update only when the previous version's controller signs it,
    so when every version has the creator as its controller, the creator wrote
    every version. A dmail whose controller has ever been anyone else is from
    no one."""
    if not versions:
        return None
    creator = (versions[0].get("didDocument") or {}).get("controller")
    if not isinstance(creator, str) or creator == "":
        return None
    if all((version.get("didDocument") or {}).get("controller") == creator for version in versions):
        return creator
    return None


class Keymaster:
    def __init__(
        self,
        gatekeeper: GatekeeperProtocol,
        wallet_store: WalletStoreProtocol,
        passphrase: str,
        default_registry: str = "hyperswarm",
        ephemeral_registry: str = "hyperswarm",
        max_alias_length: int = 32,
    ):
        self.gatekeeper = gatekeeper
        self.wallet_store = wallet_store
        self.passphrase = passphrase
        self.default_registry = default_registry or "hyperswarm"
        # Ephemeral assets stay off-chain; `create_asset` downgrades them to `local` when the
        # controlling agent is local.
        self.ephemeral_registry = ephemeral_registry
        self.max_alias_length = max_alias_length
        self.max_data_length = 8 * 1024
        self._wallet_cache: dict[str, Any] | None = None
        self._root_cache: _RootCache | None = None
        self._lock = _WalletLock()
        # For an identity whose document names a key past its stored index (a
        # wallet restored from a backup older than its latest rotation), the
        # index of that key, once _find_key has found it. Decryption looks that
        # far and no further, so a message the identity cannot decrypt costs no
        # more than before.
        self._keys_ahead: dict[str, int] = {}
        # The owned-store keys of the current seed, and whether a rebuild of
        # an incomplete store waits for the end of the turn that found it.
        self._owned_keys_cache: tuple[bytes, OwnedKeys] | None = None
        self._owned_rebuild_wanted = False
        self._owned_migration_error: str | None = None
        self.cashu = CashuWallet(self)
        self.memeplex = Memeplex(self)
        # Node capability manifest (<nodeURL>/api/v1/capabilities), fetched once and
        # memoized. _UNFETCHED until first read; None = node has no manifest (older
        # node / not a gateway) → callers proceed lazily rather than regress.
        self._node_capabilities: Any = _UNFETCHED
        # This node's own public DIDComm endpoint, fetched once and memoized.
        # _UNFETCHED until first read; None = the node advertises none.
        self._node_didcomm_endpoint: Any = _UNFETCHED

    def _upgrade_wallet(self, wallet: dict[str, Any]) -> dict[str, Any]:
        version = wallet.get("version")
        # Version 3 keeps its owned lists in the owned store.
        if version not in (None, 1, 2, 3):
            raise KeymasterError("Unsupported wallet version.")

        upgraded = deepcopy(wallet)
        upgraded["version"] = 3 if version == 3 else 2
        upgraded.setdefault("seed", {})
        if "mnemonicEnc" not in upgraded["seed"]:
            raise KeymasterError("Unsupported wallet version.")
        upgraded.setdefault("counter", 0)
        upgraded.setdefault("ids", {})
        aliases = dict(upgraded.get("aliases") or {})
        legacy_names = upgraded.pop("names", None)
        if isinstance(legacy_names, dict):
            aliases.update(legacy_names)
        upgraded["aliases"] = aliases
        return upgraded

    async def _save_loaded_wallet(self, wallet: dict[str, Any], overwrite: bool = True) -> bool:
        stored = await self.encrypt_wallet_for_storage(wallet)
        ok = self.wallet_store.save_wallet(stored, overwrite=overwrite)
        if ok:
            self._wallet_cache = wallet
        return ok

    async def load_wallet(self) -> dict[str, Any]:
        """The wallet as it is handed out: version 2, with every identity's
        ``owned`` list. A wallet whose lists are in the owned store (version 3)
        gets them read from it, so this reads the whole store; everything
        inside the Keymaster uses the stored form instead."""
        wallet = await self._load_stored_wallet()
        if wallet.get("version") != 3:
            return wallet
        return await self._wallet_with_owned(wallet)

    async def _wallet_with_owned(self, wallet: dict[str, Any]) -> dict[str, Any]:
        # A copy as version 2, with each identity's list from the store. While
        # the store is incomplete, or holds another seed's entries because the
        # wallet is being replaced, the lists may be missing assets, so every
        # identity is listed in the copy's ownedIncomplete: a wallet saved from
        # it is then not taken to hold complete lists.
        store = self._owned_store()
        if store is None:
            return wallet
        keys = await self._owned_keys_for(wallet)
        copy = deepcopy(wallet)
        copy["version"] = 2
        for id_info in copy["ids"].values():
            owned = list_owned_assets(store, keys, id_info["did"])
            if owned:
                id_info["owned"] = owned
        state = store.get_owned_state()
        if not state or not state.get("complete") or state.get("fingerprint") != keys.fingerprint:
            incomplete = list(dict.fromkeys([*(copy.get("ownedIncomplete") or []), *(info["did"] for info in copy["ids"].values())]))
            if incomplete:
                copy["ownedIncomplete"] = incomplete
        return copy

    async def _load_stored_wallet(self) -> dict[str, Any]:
        """The wallet as the Keymaster keeps it. When it has to be read from the
        backend, that takes a turn in the wallet queue, because loading may
        migrate the owned lists or empty a store of another seed."""
        if self._wallet_cache is not None:
            return self._wallet_cache
        if self._lock.held():
            return await self._load_stored_wallet_in_turn()
        async with self._lock:
            wallet = await self._load_stored_wallet_in_turn()
        await self._after_turn()
        return wallet

    async def _load_stored_wallet_in_turn(self) -> dict[str, Any]:
        if self._wallet_cache is not None:
            return self._wallet_cache

        stored = self.wallet_store.load_wallet()
        if stored is None:
            # Reading never creates. An empty store here is an unmounted volume,
            # a wiped database or a switched backend as often as it is a first
            # run, and the two cannot be told apart from the store. Callers that
            # provision say so through load_or_create_wallet (#1037).
            raise WalletNotFoundError("wallet store is empty")

        decrypted = await self.decrypt_wallet(stored)
        upgraded = self._upgrade_wallet(decrypted)
        self._wallet_cache = await self._settle_owned(upgraded)
        return self._wallet_cache

    def _owned_store(self) -> Any:
        return getattr(self.wallet_store, "owned", None)

    async def _owned_keys_for(self, wallet: dict[str, Any]) -> OwnedKeys:
        seed = await self._bip39_seed(wallet)
        if self._owned_keys_cache is None or self._owned_keys_cache[0] != seed:
            keys = owned_keys(seed)
            previous = self._owned_keys_cache[1] if self._owned_keys_cache else None
            if previous is not None and previous.fingerprint == keys.fingerprint:
                keys.opened = previous.opened
            self._owned_keys_cache = (seed, keys)
        return self._owned_keys_cache[1]

    async def _settle_owned(self, wallet: dict[str, Any]) -> dict[str, Any]:
        """Pairs a wallet just loaded or saved with the owned store, in the turn
        that loaded or saved it, and returns the wallet to keep in memory.

        A version 2 wallet's lists are moved into the store. A version 3 wallet
        whose store has another seed's fingerprint, or none, gets the store
        emptied and marked incomplete, and a rebuild from the controller index.
        Either way, entries under an identity the wallet does not have are
        removed."""
        store = self._owned_store()
        if store is None:
            if wallet.get("version") == 3:
                # Only a backend with a store can hold the lists elsewhere. The
                # lists of such a wallet are not here, so fix_wallet is asked
                # to rebuild every one.
                wallet["version"] = 2
                incomplete = list(dict.fromkeys([*(wallet.get("ownedIncomplete") or []), *(info["did"] for info in wallet["ids"].values())]))
                if incomplete:
                    wallet["ownedIncomplete"] = incomplete
            return wallet

        keys = await self._owned_keys_for(wallet)
        if wallet.get("version") != 3:
            return await self._migrate_owned(wallet, keys)

        state = store.get_owned_state()
        if not state or state.get("fingerprint") != keys.fingerprint:
            state = {"fingerprint": keys.fingerprint, "complete": False}
            store.clear_owned(state)
        await self._drop_stray_owned(wallet, keys)
        if not state.get("complete"):
            self._owned_rebuild_wanted = True
        return wallet

    async def _migrate_owned(self, wallet: dict[str, Any], keys: OwnedKeys) -> dict[str, Any]:
        """Moves a version 2 wallet's lists into the store: every entry is
        written, the store is marked complete, and only then is the wallet saved
        without its lists, as version 3. A migration that fails leaves the
        version 2 wallet in place, and the next load tries again; entries
        already written are found there and not written twice."""
        store = self._owned_store()
        try:
            state = store.get_owned_state()
            same_seed = bool(state) and state.get("fingerprint") == keys.fingerprint
            if same_seed:
                # Merged into the store: entries of identities the wallet does
                # not have are removed, and the lists of those it has are added.
                await self._drop_stray_owned(wallet, keys)
            else:
                store.clear_owned({"fingerprint": keys.fingerprint, "complete": False})

            for id_info in wallet["ids"].values():
                owned = id_info.get("owned") or []
                if owned:
                    store.add_owned([seal_owned(keys, id_info["did"], did) for did in owned])

            # A store that already held this seed's entries holds every list
            # only if the wallet's own lists are complete.
            complete = not same_seed or not wallet.get("ownedIncomplete") or bool(state.get("complete"))
            store.set_owned_state({"fingerprint": keys.fingerprint, "complete": complete})

            migrated = deepcopy(wallet)
            migrated["version"] = 3
            for id_info in migrated["ids"].values():
                id_info.pop("owned", None)
            stored = await self.encrypt_wallet_for_storage(migrated)
            if not self.wallet_store.save_wallet(stored, overwrite=True):
                raise KeymasterError("save wallet failed")

            self._owned_migration_error = None
            if not complete:
                self._owned_rebuild_wanted = True
            return migrated
        except Exception as exc:
            self._owned_migration_error = str(exc)
            LOGGER.error("Owned assets were not moved out of the wallet, which keeps its lists for now: %s", exc)
            return wallet

    async def _drop_stray_owned(self, wallet: dict[str, Any], keys: OwnedKeys) -> None:
        # Removes the entries under every prefix that names none of the
        # wallet's identities: those of identities the wallet no longer has.
        store = self._owned_store()
        known = {owned_prefix(keys, info["did"]) for info in wallet["ids"].values()}
        for prefix in store.list_owned_prefixes():
            if prefix not in known:
                store.remove_owned_prefix(prefix)

    async def _after_turn(self) -> None:
        # A rebuild that a load in the turn just ended asked for, tried once.
        if not self._owned_rebuild_wanted:
            return
        self._owned_rebuild_wanted = False
        try:
            await self._rebuild_owned_store()
        except Exception:
            # The store stays incomplete, which check_wallet reports.
            pass

    async def _rebuild_owned_store(self) -> bool:
        """Adds every asset the controller index lists for each identity, one
        page per turn, and marks the store complete once every page of every
        identity has been read. Nothing is removed."""
        wallet = await self._load_stored_wallet()
        if wallet.get("version") != 3 or self._owned_store() is None:
            return False
        fingerprint = (await self._owned_keys_for(wallet)).fingerprint
        scanned = [info["did"] for info in wallet["ids"].values()]
        complete = True
        for identity in scanned:
            async def add_page(assets: list[str], identity: str = identity) -> None:
                nonlocal complete
                async with self._lock:
                    # A page that could not be written leaves the store incomplete.
                    if not await self._add_indexed_assets(identity, assets, fingerprint):
                        complete = False
            try:
                await for_each_controller_page(self.gatekeeper, identity, add_page)
            except Exception:
                complete = False
        if complete:
            async with self._lock:
                complete = await self._mark_owned_complete(fingerprint, set(scanned))
        return complete

    async def _add_indexed_assets(self, identity: str, assets: list[str], fingerprint: str) -> bool:
        # A page of the controller index, without assets whose deletion waits
        # to be anchored. Nothing is written if the wallet was replaced.
        # Returns whether the page was written.
        wallet = await self._load_stored_wallet_in_turn()
        store = self._owned_store()
        if wallet.get("version") != 3 or store is None:
            return False
        keys = await self._owned_keys_for(wallet)
        id_info = next((info for info in wallet["ids"].values() if info["did"] == identity), None)
        if keys.fingerprint != fingerprint or id_info is None:
            return False
        revoking = set(id_info.get("revoking") or [])
        store.add_owned([seal_owned(keys, identity, did) for did in assets if did not in revoking])
        return True

    async def _mark_owned_complete(self, fingerprint: str, scanned: set[str]) -> bool:
        """Marks the store complete, unless the wallet was replaced or has an
        identity added since the rebuild read the identities it scanned: that
        identity's index was not read, so fix_wallet or the next load does it."""
        wallet = await self._load_stored_wallet_in_turn()
        store = self._owned_store()
        if wallet.get("version") != 3 or store is None:
            return False
        if any(info["did"] not in scanned for info in wallet["ids"].values()):
            return False
        state = store.get_owned_state()
        if (await self._owned_keys_for(wallet)).fingerprint == fingerprint and state and state.get("fingerprint") == fingerprint:
            store.set_owned_state({"fingerprint": fingerprint, "complete": True})
            return True
        return False

    async def _owned_store_incomplete(self, wallet: dict[str, Any]) -> bool:
        store = self._owned_store()
        if wallet.get("version") != 3 or store is None:
            return False
        state = store.get_owned_state()
        return not state or not state.get("complete") or state.get("fingerprint") != (await self._owned_keys_for(wallet)).fingerprint

    def _in_store(self, wallet: dict[str, Any]) -> bool:
        return wallet.get("version") == 3 and self._owned_store() is not None

    async def _owned_assets(self, wallet: dict[str, Any], id_info: dict[str, Any]) -> list[str]:
        """The assets an identity owns, sorted by DID: from the store for a
        version 3 wallet, from the identity's list otherwise."""
        if self._in_store(wallet):
            return list_owned_assets(self._owned_store(), await self._owned_keys_for(wallet), id_info["did"])
        return sorted(dict.fromkeys(id_info.get("owned") or []))

    async def _change_owned_entries(self, wallet: dict[str, Any], changes: list[dict[str, Any]]) -> None:
        """Writes changes to identities' entries. For a version 2 wallet the
        store holds only what a failed migration wrote, and only removals are
        written to it, so a removed asset is not written back from the store."""
        store = self._owned_store()
        if store is None:
            return
        keys = await self._owned_keys_for(wallet)
        for change in changes:
            identity = change["identity"]
            remove = change.get("remove") or []
            add = change.get("add") or []
            if remove:
                store.remove_owned(owned_prefix(keys, identity), [owned_entry_key(keys, identity, did) for did in remove])
            if add and wallet.get("version") == 3:
                store.add_owned([seal_owned(keys, identity, did) for did in add])

    async def load_or_create_wallet(self) -> dict[str, Any]:
        """Load the wallet, creating one only when the store holds none.

        The one call that provisions, so creation is a decision at a call site
        rather than a side effect of a read. Goes through ``load_wallet`` so the
        cache is honoured: an instance that has already loaded a wallet keeps it
        even if the store underneath has since been emptied. Mirrors the
        TypeScript ``loadOrCreateWallet``.
        """
        try:
            await self._load_stored_wallet()
        except WalletNotFoundError:
            return await self.new_wallet()
        return await self.load_wallet()

    async def save_wallet(self, wallet: dict[str, Any], overwrite: bool = True) -> bool:
        # Under the lock, so a restore cannot land under a mutation working on its
        # own copy of the wallet, as Cashu's do.
        async with self._lock:
            decrypted = await self.decrypt_wallet(wallet)
            upgraded = self._upgrade_wallet(decrypted)
            ok = await self._store_wallet(upgraded, overwrite)
        await self._after_turn()
        return ok

    async def _store_wallet(self, wallet: dict[str, Any], overwrite: bool) -> bool:
        # The wallet is saved as it arrives, and only then paired with the owned
        # store, in the same turn: a failed save leaves the old wallet and its
        # store as they were.
        if wallet.get("version") == 3 and self._owned_store() is None:
            # Its owned lists are in the store of the backend it came from, so
            # saved here it would have none.
            raise KeymasterError(
                "A version 3 wallet keeps its owned assets in a store this backend does not have; "
                "export the wallet as version 2 and save that instead"
            )
        stored = await self.encrypt_wallet_for_storage(wallet)
        ok = self.wallet_store.save_wallet(stored, overwrite=overwrite)
        if ok:
            self._wallet_cache = None
            self._wallet_cache = await self._settle_owned(wallet)
        return ok

    async def new_wallet(self, mnemonic: str | None = None, overwrite: bool = False) -> dict[str, Any]:
        if not mnemonic:
            mnemonic = generate_mnemonic()

        try:
            root = hd_root_from_mnemonic(mnemonic)
        except Exception as exc:
            raise KeymasterError("Invalid parameter: mnemonic") from exc

        # Encrypted in its turn, so the passphrase is the one current when it is saved.
        async with self._lock:
            wallet = {
                "version": 2,
                "seed": {"mnemonicEnc": encrypt_with_passphrase(mnemonic, self.passphrase)},
                "counter": 0,
                "ids": {},
                "aliases": {},
            }
            # Warm for the save below, which would otherwise re-derive this root.
            self._root_cache = _RootCache(root, bip39_seed_from_mnemonic(mnemonic), self._root_cache_identity(wallet["seed"]))
            ok = await self._store_wallet(self._upgrade_wallet(wallet), overwrite)
            if not ok:
                raise KeymasterError("save wallet failed")
        await self._after_turn()
        return await self.load_wallet()

    async def decrypt_wallet(self, stored: dict[str, Any]) -> dict[str, Any]:
        if "enc" not in stored:
            return self._upgrade_wallet(stored)

        seed = stored.get("seed", {})
        try:
            mnemonic = decrypt_with_passphrase(seed["mnemonicEnc"], self.passphrase)
        except InvalidTag as exc:
            raise KeymasterError("Incorrect passphrase.") from exc
        self._root_cache = _RootCache(hd_root_from_mnemonic(mnemonic), bip39_seed_from_mnemonic(mnemonic), self._root_cache_identity(seed))
        root_pair = await self.hd_key_pair()
        try:
            plaintext = decrypt_message(root_pair["privateJwk"], stored["enc"])
        except InvalidTag as exc:
            raise KeymasterError("Incorrect passphrase.") from exc
        rest = json.loads(plaintext)
        return {"version": stored.get("version", 2), "seed": seed, **rest}

    async def encrypt_wallet_for_storage(self, wallet: dict[str, Any]) -> dict[str, Any]:
        root_pair = await self.hd_key_pair(wallet)
        rest = {key: value for key, value in wallet.items() if key not in {"version", "seed"}}
        enc = encrypt_message(root_pair["publicJwk"], json.dumps(rest, separators=(",", ":")))
        return {"version": wallet.get("version", 2), "seed": wallet["seed"], "enc": enc}

    async def decrypt_mnemonic(self) -> str:
        wallet = await self._load_stored_wallet()
        return decrypt_with_passphrase(wallet["seed"]["mnemonicEnc"], self.passphrase)

    async def change_passphrase(self, new_passphrase: str) -> bool:
        if not isinstance(new_passphrase, str) or not new_passphrase:
            raise KeymasterError("Invalid parameter: newPassphrase")

        # Under the lock, so it cannot land under a mutation working on its own copy
        # of the wallet, as Cashu's do.
        async with self._lock:
            wallet = deepcopy(await self._load_stored_wallet())
            mnemonic = decrypt_with_passphrase(wallet["seed"]["mnemonicEnc"], self.passphrase)
            wallet["seed"]["mnemonicEnc"] = encrypt_with_passphrase(mnemonic, new_passphrase)

            self._root_cache = _RootCache(hd_root_from_mnemonic(mnemonic), bip39_seed_from_mnemonic(mnemonic), self._root_cache_identity(wallet["seed"]))

            encrypted = await self.encrypt_wallet_for_storage(wallet)
            ok = self.wallet_store.save_wallet(encrypted, overwrite=True)
            if not ok:
                raise KeymasterError("Failed to save wallet with new passphrase")

            # Only now, together: a failed save leaves the old passphrase working.
            self.passphrase = new_passphrase
            self._wallet_cache = wallet
        return True

    async def export_encrypted_wallet(self) -> dict[str, Any]:
        # Version 2, with every owned list, so it opens in any Keymaster.
        return await self.encrypt_wallet_for_storage(await self.load_wallet())

    @staticmethod
    def _root_cache_identity(seed: dict[str, Any]) -> str | None:
        # The passphrase-encrypted mnemonic uniquely identifies the wallet whose
        # seed a cached root belongs to. Comparing it detects when the cache is
        # stale for the wallet currently being encrypted (e.g. restoring one
        # wallet into an instance warmed by another) so we re-derive rather than
        # encrypt under the wrong key and brick the stored wallet.
        enc = (seed or {}).get("mnemonicEnc")
        if not enc:
            return None
        return f"{enc['salt']}.{enc['iv']}.{enc['data']}"

    async def _root_entry(self, wallet: dict[str, Any] | None = None) -> _RootCache:
        # When a wallet is supplied, re-derive if the cache belongs to a
        # different wallet (the #733 fix). When it is not, keep the original
        # early-return on a warm cache: callers inside decrypt_wallet reach here
        # while load_wallet is mid-flight, so we must not re-enter load_wallet.
        if wallet is not None:
            cache_id = self._root_cache_identity(wallet.get("seed", {}))
            if self._root_cache is not None and cache_id is not None and self._root_cache.id == cache_id:
                return self._root_cache
            entry = self._derive_root_entry(wallet, cache_id)
            self._root_cache = entry
            return entry

        if self._root_cache is not None:
            return self._root_cache
        wallet = await self._load_stored_wallet()
        entry = self._derive_root_entry(wallet, self._root_cache_identity(wallet.get("seed", {})))
        self._root_cache = entry
        return entry

    def _derive_root_entry(self, wallet: dict[str, Any], cache_id: str | None) -> _RootCache:
        # Decrypting the mnemonic is the expensive part, so the BIP32 root and
        # the BIP39 seed are derived together and cached together.
        mnemonic = decrypt_with_passphrase(wallet["seed"]["mnemonicEnc"], self.passphrase)
        return _RootCache(hd_root_from_mnemonic(mnemonic), bip39_seed_from_mnemonic(mnemonic), cache_id)

    async def _root_node(self, wallet: dict[str, Any] | None = None):
        return (await self._root_entry(wallet)).root

    async def _bip39_seed(self, wallet: dict[str, Any] | None = None) -> bytes:
        """The BIP39 seed the SLIP-0010 curves derive from.

        BIP32 and SLIP-0010 build different master nodes out of it, so one
        mnemonic backs every key without any curve sharing material.
        """
        return (await self._root_entry(wallet)).seed

    async def hd_key_pair(self, wallet: dict[str, Any] | None = None) -> dict[str, dict[str, str]]:
        root = await self._root_node(wallet)
        return private_key_to_jwk_pair(root.PrivateKey().Raw().ToBytes())

    async def derive_key_pair(self, account: int, index: int, wallet: dict[str, Any] | None = None) -> dict[str, dict[str, str]]:
        root = await self._root_node(wallet)
        path = f"m/44'/0'/{account}'/0/{index}"
        return private_key_to_jwk_pair(derive_private_key_bytes(root, path))

    def did_match(self, did1: str, did2: str) -> bool:
        return did1.split(":")[-1] == did2.split(":")[-1]

    def validate_alias(
        self, alias: str, wallet: dict[str, Any] | None = None, label: str = "name", item: bool = False,
    ) -> str:
        if not isinstance(alias, str) or not alias.strip():
            raise KeymasterError(f"Invalid parameter: {label} must be a non-empty string")
        alias = alias.strip()
        if len(alias) > self.max_alias_length:
            raise KeymasterError(f"Invalid parameter: {label} too long")
        if any(not char.isprintable() for char in alias):
            raise KeymasterError(f"Invalid parameter: {label} contains unprintable characters")
        # A name of only dots is taken out of a path when it is read, and
        # cannot be asked for.
        if alias in (".", ".."):
            raise KeymasterError(f"Invalid parameter: {label} cannot be only dots")
        # The name of an identity, or an alias, is given in the path of a
        # request with an action after it, as in /did/<name>/check, so a slash
        # in it cannot be told from the start of the action. A new name may
        # hold none; one a wallet already has is found as before. A vault's
        # item is the last thing in its path, and may.
        if not item and "/" in alias:
            raise KeymasterError(f"Invalid parameter: {label} contains a slash")
        if wallet and (alias in wallet.get("aliases", {}) or alias in wallet.get("ids", {})):
            raise KeymasterError(f"Invalid parameter: {label} already used")
        return alias

    async def fetch_id_info(self, identifier: str | None = None, wallet: dict[str, Any] | None = None) -> dict[str, Any]:
        if wallet is None:
            wallet = await self._load_stored_wallet()

        id_info = None
        if identifier:
            if identifier.startswith("did:"):
                for info in wallet["ids"].values():
                    if self.did_match(identifier, info["did"]):
                        id_info = info
                        break
            else:
                id_info = wallet["ids"].get(identifier)
        else:
            current = wallet.get("current")
            if not current:
                raise KeymasterError("No current ID")
            id_info = wallet["ids"].get(current)

        if not id_info:
            raise UnknownIDError("Unknown ID")
        return id_info

    async def id_in_wallet(self, did: str | None) -> bool:
        if not did:
            return False
        try:
            await self.fetch_id_info(did)
            return True
        except Exception:
            return False

    async def lookup_did(self, name: str) -> str:
        if name.startswith("did:"):
            return name
        wallet = await self._load_stored_wallet()
        aliases = wallet.get("aliases", {})
        if name in aliases:
            return aliases[name]
        if name in wallet["ids"]:
            return wallet["ids"][name]["did"]
        return name

    async def resolve_did(self, name: str, options: dict[str, Any] | None = None) -> dict[str, Any]:
        actual_did = await self.lookup_did(name)
        docs = await self.gatekeeper.resolve_did(actual_did, options)
        metadata = docs.get("didResolutionMetadata") or {}
        if metadata.get("error"):
            if not name.startswith("did:") and actual_did == name:
                raise UnknownIDError("Unknown ID")
            raise KeymasterError(metadata["error"])
        did_metadata = docs.setdefault("didDocumentMetadata", {})
        controller = docs.get("didDocument", {}).get("controller") or docs.get("didDocument", {}).get("id")
        did_metadata["isOwned"] = await self.id_in_wallet(controller)
        version_sequence = did_metadata.get("versionSequence")
        if version_sequence is not None:
            try:
                did_metadata["version"] = int(version_sequence)
            except (TypeError, ValueError):
                pass
        return docs

    async def list_registries(self) -> list[str]:
        return await self.gatekeeper.list_registries()

    async def list_ids(self) -> list[str]:
        wallet = await self._load_stored_wallet()
        return sorted(wallet["ids"].keys())

    async def get_current_id(self) -> str | None:
        wallet = await self._load_stored_wallet()
        return wallet.get("current") or None

    async def set_current_id(self, name: str) -> bool:
        async with self._lock:
            wallet = await self._load_stored_wallet()
            if name not in wallet["ids"]:
                raise UnknownIDError("Unknown ID")
            wallet["current"] = name
            await self._save_loaded_wallet(wallet, overwrite=True)
        return True

    async def create_id_operation(self, name: str, account: int = 0, options: dict[str, Any] | None = None) -> dict[str, Any]:
        wallet = await self._load_stored_wallet()
        options = options or {}
        registry = options.get("registry", self.default_registry)
        self.validate_alias(name, wallet)
        keypair = await self.derive_key_pair(account, 0, wallet)
        block = await self.gatekeeper.get_block(registry)
        operation = {
            "type": "create",
            "created": __import__("datetime").datetime.utcnow().isoformat() + "Z",
            "blockid": block.get("hash") if block else None,
            "registration": {"version": 1, "type": "agent", "registry": registry},
            "publicJwk": keypair["publicJwk"],
        }
        if operation["blockid"] is None:
            operation.pop("blockid")
        operation["proof"] = self._operation_proof(
            operation, {"verificationMethod": "#key-1", "keypair": keypair}
        )
        return operation

    async def create_id(self, name: str, options: dict[str, Any] | None = None) -> str:
        async with self._lock:
            wallet = await self._load_stored_wallet()
            name = self.validate_alias(name, wallet)
            account = wallet["counter"]
            signed = await self.create_id_operation(name, account, options or {})
            did = await self.gatekeeper.create_did(signed)
            wallet["ids"][name] = {"did": did, "account": account, "index": 0}
            wallet["counter"] += 1
            wallet["current"] = name
            await self._save_loaded_wallet(wallet, overwrite=True)
            return did

    async def remove_id(self, name: str) -> bool:
        async with self._lock:
            wallet = await self._load_stored_wallet()
            if name not in wallet["ids"]:
                raise UnknownIDError("Unknown ID")
            if has_cashu_state(wallet["ids"][name]):
                raise CashuStateError(f"{name} holds ecash or open operations; use removeCashu with force first")
            if has_lightning_keys(wallet["ids"][name]):
                raise LightningStateError(f"{name} holds Lightning keys; remove its Lightning wallet first")
            # Saved without the identity first, and its entries removed after.
            # A stop between the two leaves entries under a prefix that matches
            # no identity, which the next load removes.
            removed = wallet["ids"][name]["did"]
            del wallet["ids"][name]
            if wallet.get("current") == name:
                wallet["current"] = next(iter(wallet["ids"].keys()), "")
            await self._save_loaded_wallet(wallet, overwrite=True)
            store = self._owned_store()
            if store is not None:
                store.remove_owned_prefix(owned_prefix(await self._owned_keys_for(wallet), removed))
        return True

    async def rename_id(self, identifier: str, name: str) -> bool:
        async with self._lock:
            wallet = await self._load_stored_wallet()
            if identifier not in wallet["ids"]:
                raise UnknownIDError("Unknown ID")
            name = self.validate_alias(name, wallet)
            wallet["ids"][name] = wallet["ids"][identifier]
            del wallet["ids"][identifier]
            if wallet.get("current") == identifier:
                wallet["current"] = name
            await self._save_loaded_wallet(wallet, overwrite=True)
        return True

    async def add_alias(self, alias: str, did: str) -> bool:
        async with self._lock:
            wallet = await self._load_stored_wallet()
            alias = self.validate_alias(alias, wallet, "alias")
            wallet.setdefault("aliases", {})[alias] = await self.lookup_did(did)
            await self._save_loaded_wallet(wallet, overwrite=True)
        return True

    async def list_aliases(self) -> dict[str, str]:
        wallet = await self._load_stored_wallet()
        return wallet.get("aliases", {})

    async def get_alias(self, alias: str) -> str | None:
        wallet = await self._load_stored_wallet()
        return wallet.get("aliases", {}).get(alias)

    async def remove_alias(self, alias: str) -> bool:
        async with self._lock:
            wallet = await self._load_stored_wallet()
            wallet.setdefault("aliases", {}).pop(alias, None)
            await self._save_loaded_wallet(wallet, overwrite=True)
        return True

    async def store_nostr_nsec(self, nsec: str, name: str | None = None) -> None:
        async with self._lock:
            wallet = await self._load_stored_wallet()
            id_info = await self.fetch_id_info(name, wallet)
            current_nostr = id_info.get("nostr")
            if isinstance(current_nostr, dict):
                id_info["nostr"] = {**current_nostr, "nsec": nsec}
            else:
                id_info["nostr"] = {"nsec": nsec}
            await self._save_loaded_wallet(wallet, overwrite=True)

    async def remove_stored_nostr(self, name: str | None = None) -> None:
        async with self._lock:
            wallet = await self._load_stored_wallet()
            id_info = await self.fetch_id_info(name, wallet)
            id_info.pop("nostr", None)
            await self._save_loaded_wallet(wallet, overwrite=True)

    async def fetch_nostr_key_pair(self, name: str | None = None) -> dict[str, dict[str, str]]:
        wallet = await self._load_stored_wallet()
        id_info = await self.fetch_id_info(name, wallet)
        nostr_info = id_info.get("nostr")

        if isinstance(nostr_info, dict):
            stored_nsec = nostr_info.get("nsec")
            if isinstance(stored_nsec, str) and stored_nsec:
                return nsec_to_jwk(stored_nsec)

        keypair = await self.fetch_key_pair(name)
        if not keypair:
            raise KeymasterError("Invalid parameter: id")
        return keypair

    async def derive_nostr_key_pair(self, account: int, wallet: dict[str, Any] | None = None) -> dict[str, dict[str, str]]:
        # An identity's Nostr key, at the NIP-06 path with the identity's
        # account, so that it is never the key that signs its DID operations.
        root = await self._root_node(wallet)
        return private_key_to_jwk_pair(derive_private_key_bytes(root, f"m/44'/1237'/{account}'/0/0"))

    async def add_nostr(self, name: str | None = None) -> dict[str, str]:
        # The Nostr key is derived apart from the identity's signing key, so
        # exporting it to a Nostr client gives that client no control of the DID.
        # An identity that already holds a Nostr key keeps it, so that adding
        # again does not change its Nostr identity.
        id_info = await self.fetch_id_info(name)
        stored = (id_info.get("nostr") or {}).get("nsec")
        if isinstance(stored, str) and stored:
            return jwk_to_nostr(nsec_to_jwk(stored)["publicJwk"])
        keypair = await self.derive_nostr_key_pair(id_info["account"])
        nostr = jwk_to_nostr(keypair["publicJwk"])
        nsec = jwk_to_nsec(keypair["privateJwk"])
        await self.merge_data(id_info["did"], {"nostr": nostr})
        await self.store_nostr_nsec(nsec, name)
        return nostr

    async def import_nostr(self, nsec: str, name: str | None = None) -> dict[str, str]:
        if not isinstance(nsec, str) or not nsec:
            raise KeymasterError("Invalid parameter: nsec")

        try:
            keypair = nsec_to_jwk(nsec)
        except Exception as exc:
            raise KeymasterError("Invalid parameter: nsec") from exc

        nostr = jwk_to_nostr(keypair["publicJwk"])
        id_info = await self.fetch_id_info(name)
        await self.merge_data(id_info["did"], {"nostr": nostr})
        await self.store_nostr_nsec(nsec, name)
        return nostr

    async def remove_nostr(self, name: str | None = None) -> bool:
        id_info = await self.fetch_id_info(name)
        removed = await self.merge_data(id_info["did"], {"nostr": None})
        await self.remove_stored_nostr(name)
        return removed

    async def export_nsec(self, name: str | None = None) -> str:
        wallet = await self._load_stored_wallet()
        id_info = await self.fetch_id_info(name, wallet)
        nostr_info = id_info.get("nostr")

        if isinstance(nostr_info, dict):
            stored_nsec = nostr_info.get("nsec")
            if isinstance(stored_nsec, str) and stored_nsec:
                return stored_nsec

        # Without a Nostr key there is nothing to export: the identity's own
        # key would give whoever holds it control of the DID.
        raise KeymasterError("Invalid parameter: no Nostr key")

    async def _conversation_key(self, peer: str, name: str | None) -> bytes:
        if name is not None and (not isinstance(name, str) or not name):
            raise KeymasterError("Invalid parameter: id")
        pair = await self.fetch_nostr_key_pair(name)
        return nip44.conversation_key(ub64url(pair["privateJwk"]["d"]), peer)

    async def nip44_encrypt(self, peer: str, plaintext: str, name: str | None = None) -> str:
        return nip44.encrypt(await self._conversation_key(peer, name), plaintext)

    async def nip44_decrypt(self, peer: str, ciphertext: str, name: str | None = None) -> str:
        return nip44.decrypt(await self._conversation_key(peer, name), ciphertext)

    async def sign_nostr_event(self, event: dict[str, Any]) -> dict[str, Any]:
        keypair = await self.fetch_nostr_key_pair()
        nostr = jwk_to_nostr(keypair["publicJwk"])
        serialized = json.dumps(
            [
                0,
                nostr["pubkey"],
                event["created_at"],
                event["kind"],
                event["tags"],
                event["content"],
            ],
            separators=(",", ":"),
        )
        event_id = hash_message(serialized)
        sig = sign_schnorr(event_id, keypair["privateJwk"])
        return {
            **event,
            "id": event_id,
            "pubkey": nostr["pubkey"],
            "sig": sig,
        }

    def require_drawbridge(self) -> GatekeeperProtocol:
        drawbridge = self.gatekeeper
        if not callable(getattr(drawbridge, "create_lightning_wallet", None)):
            raise KeymasterError("Gateway does not support Lightning")
        return drawbridge

    async def get_lightning_config(self, name: str | None = None) -> dict[str, Any]:
        drawbridge = self.require_drawbridge()
        # Single chokepoint for every Lightning network op (balance/invoice/pay/
        # check/zap/publish/add all route through here): fail clearly if the node
        # doesn't offer Lightning, before reporting a missing wallet.
        await self._require_node_capability("lightning", "Lightning")
        url = drawbridge.url
        wallet = await self._load_stored_wallet()
        id_info = await self.fetch_id_info(name, wallet)
        lightning = id_info.get("lightning")

        if not isinstance(lightning, dict) or not lightning:
            raise LightningNotConfiguredError(f"No Lightning wallet configured for {id_info['did']}")

        if {"walletId", "adminKey", "invoiceKey"}.issubset(lightning):
            async with self._lock:
                current_wallet = await self._load_stored_wallet()
                current_id = await self.fetch_id_info(name, current_wallet)
                current_lightning = current_id.get("lightning")
                if isinstance(current_lightning, dict) and {"walletId", "adminKey", "invoiceKey"}.issubset(current_lightning):
                    current_id["lightning"] = {url: dict(current_lightning)}
                    await self._save_loaded_wallet(current_wallet, overwrite=True)
            wallet = await self._load_stored_wallet()
            id_info = await self.fetch_id_info(name, wallet)
            lightning = id_info.get("lightning")

        config = lightning.get(url) if isinstance(lightning, dict) else None
        if not isinstance(config, dict):
            raise LightningNotConfiguredError(f"No Lightning wallet configured for {id_info['did']} on {url}")
        return config

    # Cashu, in cashu.py.

    @staticmethod
    def _compressed_key_hex(public_jwk: dict[str, str]) -> str:
        x = base64.urlsafe_b64decode(public_jwk["x"] + "=" * (-len(public_jwk["x"]) % 4))
        y = base64.urlsafe_b64decode(public_jwk["y"] + "=" * (-len(public_jwk["y"]) % 4))
        return (b"\x03" if y[-1] % 2 else b"\x02").hex() + x.hex()

    async def _own_public_key(self, name: str | None = None) -> str:
        keypair = await self.fetch_key_pair(name)
        if not keypair:
            raise KeymasterError("unable to resolve signing key")
        return self._compressed_key_hex(keypair["publicJwk"])

    async def _document_public_key(self, doc: dict[str, Any]) -> str:
        return self._compressed_key_hex(await self.get_public_key_jwk(doc))

    # Every retained derivation, unlike fetch_key_pair, which finds only the key the
    # DID document names now: a token may be locked to a key since rotated away.
    async def _find_private_key(self, public_keys: list[str], name: str | None = None) -> str | None:
        wallet = await self._load_stored_wallet()
        id_info = await self.fetch_id_info(name, wallet)
        # NUT-11 and BIP-340 work on the x-coordinate, so either parity prefix names
        # the same key.
        wanted = {key.lower()[-64:] for key in public_keys}
        for index in _key_indexes(id_info.get("index", 0), self._keys_ahead.get(id_info["did"])):
            keypair = await self.derive_key_pair(id_info["account"], index, wallet)
            if self._compressed_key_hex(keypair["publicJwk"])[-64:] in wanted:
                d = keypair["privateJwk"]["d"]
                return base64.urlsafe_b64decode(d + "=" * (-len(d) % 4)).hex()
        return None

    async def _require_didcomm_route(self, recipient: str, name: str | None = None) -> None:
        self._didcomm_gateway_base()
        await self._require_node_capability("didcomm", "DIDComm messaging")
        endpoint = await self._resolve_didcomm_endpoint(recipient)
        if not endpoint:
            raise KeymasterError(f"recipient {recipient} has no DIDCommMessaging endpoint")
        self._resolve_key_agreement(await self._resolve_did_for_didcomm(recipient))
        if endpoint["routingKeys"]:
            await self._resolve_routing_key(endpoint["routingKeys"][0])
        elif endpoint["uri"].startswith("did:"):
            await self._resolve_mediator(endpoint["uri"], recipient)
        own = await self.fetch_id_info(name)
        self._resolve_key_agreement(await self.resolve_did(own["did"]))

    async def send_cashu_to(self, recipient: str, amount: int, options: dict[str, Any] | None = None) -> dict[str, Any]:
        return await self.cashu.send_cashu_to(recipient, amount, options)

    async def decode_cashu_request(self, request: str, name: str | None = None) -> dict[str, Any]:
        return await self.cashu.decode_cashu_request(request, name)

    async def pay_cashu_request(self, request: str, options: dict[str, Any] | None = None) -> dict[str, Any]:
        return await self.cashu.pay_cashu_request(request, options)

    async def list_cashu_messages(self, name: str | None = None) -> list[dict[str, Any]]:
        return await self.cashu.list_cashu_messages(name)

    async def receive_cashu_messages(self, name: str | None = None) -> dict[str, Any]:
        return await self.cashu.receive_cashu_messages(name)

    async def add_cashu(self, name: str | None = None) -> dict[str, Any]:
        return await self.cashu.add_cashu(name)

    async def remove_cashu(self, force: bool = False, name: str | None = None) -> bool:
        return await self.cashu.remove_cashu(force, name)

    async def add_cashu_mint(self, url: str, name: str | None = None) -> dict[str, Any]:
        return await self.cashu.add_cashu_mint(url, name)

    async def remove_cashu_mint(self, url: str, force: bool = False, name: str | None = None) -> bool:
        return await self.cashu.remove_cashu_mint(url, force, name)

    async def list_cashu_mints(self, name: str | None = None) -> list[dict[str, Any]]:
        return await self.cashu.list_cashu_mints(name)

    async def get_cashu_balance(self, mint: str | None = None, name: str | None = None) -> dict[str, Any]:
        return await self.cashu.get_cashu_balance(mint, name)

    async def create_cashu_mint_quote(self, amount: int, mint: str | None = None, name: str | None = None) -> dict[str, Any]:
        return await self.cashu.create_cashu_mint_quote(amount, mint, name)

    async def claim_cashu_mint_quote(self, quote: str, mint: str | None = None, name: str | None = None) -> dict[str, Any]:
        return await self.cashu.claim_cashu_mint_quote(quote, mint, name)

    async def list_cashu_quotes(self, mint: str | None = None, name: str | None = None) -> list[dict[str, Any]]:
        return await self.cashu.list_cashu_quotes(mint, name)

    async def melt_cashu(self, bolt11: str, mint: str | None = None, name: str | None = None) -> dict[str, Any]:
        return await self.cashu.melt_cashu(bolt11, mint, name)

    async def send_cashu(self, amount: int, mint: str | None = None, name: str | None = None) -> dict[str, Any]:
        return await self.cashu.send_cashu(amount, mint, name)

    async def receive_cashu(self, token: str, name: str | None = None) -> dict[str, Any]:
        return await self.cashu.receive_cashu(token, name)

    async def check_cashu(self, mint: str | None = None, name: str | None = None) -> dict[str, int]:
        return await self.cashu.check_cashu(mint, name)

    async def restore_cashu(self, mint: str | None = None, name: str | None = None) -> dict[str, int]:
        return await self.cashu.restore_cashu(mint, name)

    async def list_cashu_sends(self, mint: str | None = None, name: str | None = None) -> list[dict[str, Any]]:
        return await self.cashu.list_cashu_sends(mint, name)

    async def reclaim_cashu(self, operation_id: str, name: str | None = None) -> dict[str, Any]:
        return await self.cashu.reclaim_cashu(operation_id, name)

    async def add_lightning(self, name: str | None = None) -> dict[str, Any]:
        try:
            return await self.get_lightning_config(name)
        except LightningNotConfiguredError:
            pass

        drawbridge = self.require_drawbridge()
        url = drawbridge.url
        result: dict[str, Any] = {}

        async with self._lock:
            wallet = await self._load_stored_wallet()
            id_info = await self.fetch_id_info(name, wallet)
            lightning = id_info.get("lightning")
            if isinstance(lightning, dict) and {"walletId", "adminKey", "invoiceKey"}.issubset(lightning):
                lightning_store = {url: dict(lightning)}
            elif isinstance(lightning, dict):
                lightning_store = dict(lightning)
            else:
                lightning_store = {}

            wallet_name = f"archon-{id_info['did'].split(':')[-1][:12]}"
            created = await drawbridge.create_lightning_wallet(wallet_name)
            lightning_store[url] = {
                "walletId": created["walletId"],
                "adminKey": created["adminKey"],
                "invoiceKey": created["invoiceKey"],
            }
            id_info["lightning"] = lightning_store
            result = lightning_store[url]
            await self._save_loaded_wallet(wallet, overwrite=True)

        return result

    # Without force, removes the wallet on this node, once it is known to be empty
    # and unpublished. Force discards every wallet the identity holds and only
    # tries to unpublish, so that removal still works when the node is unreachable.
    async def remove_lightning(self, name: str | None = None, force: bool = False) -> bool:
        # Every step below acts on this DID, whichever identity becomes current.
        id_info = await self.fetch_id_info(name)
        did = id_info["did"]

        if not has_lightning_keys(id_info):
            return True

        forced = force is True
        url = ""
        checked: dict[str, Any] | None = None

        if not forced:
            try:
                drawbridge = self.require_drawbridge()
                url = drawbridge.url
                checked = await self.get_lightning_config(did)
                balance = (await drawbridge.get_lightning_balance(checked["invoiceKey"])).get("balance")
                if isinstance(balance, bool) or not isinstance(balance, (int, float)):
                    raise KeymasterError("no balance in the reply")
            except Exception as exc:
                raise LightningStateError(f"the balance could not be read ({exc}); use force to discard the wallet") from exc
            if balance != 0:
                raise LightningStateError(f"the wallet holds {balance} sats; use force to discard it")

        # Before the keys go, or payers would be sent to a wallet nobody can spend from.
        try:
            await self._withdraw_lightning(did)
        except Exception as exc:
            if not forced:
                raise LightningStateError(f"the wallet could not be unpublished ({exc}); use force to discard it") from exc

        async with self._lock:
            wallet = await self._load_stored_wallet()
            current = await self.fetch_id_info(did, wallet)
            store = current.get("lightning")
            if checked is None:
                current.pop("lightning", None)
            elif isinstance(store, dict):
                # A wallet added since the check is not the one found to be empty.
                stored = store.get(url)
                if stored and stored.get("adminKey") != checked.get("adminKey"):
                    raise LightningStateError("the wallet was replaced during removal; try again")
                store.pop(url, None)
                if not store:
                    current.pop("lightning", None)
            await self._save_loaded_wallet(wallet, overwrite=True)
        return True

    async def get_lightning_balance(self, name: str | None = None) -> dict[str, Any]:
        drawbridge = self.require_drawbridge()
        config = await self.get_lightning_config(name)
        return await drawbridge.get_lightning_balance(config["invoiceKey"])

    async def create_lightning_invoice(self, amount: int, memo: str = "", name: str | None = None) -> dict[str, Any]:
        if not amount or amount <= 0:
            raise KeymasterError("Invalid parameter: amount")
        drawbridge = self.require_drawbridge()
        config = await self.get_lightning_config(name)
        return await drawbridge.create_lightning_invoice(config["invoiceKey"], amount, memo)

    async def pay_lightning_invoice(self, bolt11: str, name: str | None = None) -> dict[str, Any]:
        if not bolt11:
            raise KeymasterError("Invalid parameter: bolt11")
        drawbridge = self.require_drawbridge()
        config = await self.get_lightning_config(name)
        return await drawbridge.pay_lightning_invoice(config["adminKey"], bolt11)

    async def check_lightning_payment(self, payment_hash: str, name: str | None = None) -> dict[str, Any]:
        if not payment_hash:
            raise KeymasterError("Invalid parameter: paymentHash")
        drawbridge = self.require_drawbridge()
        config = await self.get_lightning_config(name)
        data = await drawbridge.check_lightning_payment(config["invoiceKey"], payment_hash)
        return {
            "paid": data.get("paid"),
            "status": data.get("status"),
            "preimage": data.get("preimage"),
            "paymentHash": payment_hash,
        }

    async def decode_lightning_invoice(self, bolt11: str) -> dict[str, Any]:
        if not bolt11:
            raise KeymasterError("Invalid parameter: bolt11")

        decoded = decode_bolt11(bolt11)
        info: dict[str, Any] = {}
        if decoded.amount_msat is not None:
            info["amount"] = f"{int(decoded.amount_msat) // 1000} sats"
        if decoded.description is not None:
            info["description"] = decoded.description
        if decoded.payment_hash is not None:
            info["payment_hash"] = decoded.payment_hash
        if decoded.currency is not None:
            info["network"] = decoded.currency
        if decoded.date is not None:
            info["created"] = __import__("datetime").datetime.fromtimestamp(decoded.date, __import__("datetime").timezone.utc).isoformat().replace("+00:00", "Z")

        has_expiry_tag = any(getattr(tag.char, "name", "") == "expire_time" for tag in decoded.tags)
        if has_expiry_tag and decoded.expiry is not None:
            info["expiry"] = f"{decoded.expiry} seconds"
            info["expires"] = __import__("datetime").datetime.fromtimestamp(
                decoded.date + decoded.expiry,
                __import__("datetime").timezone.utc,
            ).isoformat().replace("+00:00", "Z")

        return info

    async def publish_lightning(self, name: str | None = None) -> bool:
        drawbridge = self.require_drawbridge()
        config = await self.get_lightning_config(name)
        id_info = await self.fetch_id_info(name)
        did = id_info["did"]
        did_suffix = did.split(":")[-1]
        proof = await self._publication_proof(
            did, {"service": "Lightning", "action": "publish", "did": did, "invoiceKey": config["invoiceKey"]}
        )
        result = await drawbridge.publish_lightning(did_suffix, config["invoiceKey"], proof)

        doc = await self.resolve_did(did)
        did_document = dict(doc.get("didDocument") or {})
        services = [service for service in did_document.get("service", []) if service.get("id") != f"{did}#lightning"]
        public_host = (result.get("publicHost") or drawbridge.url).rstrip("/")
        services.append(
            {
                "id": f"{did}#lightning",
                "type": "Lightning",
                "serviceEndpoint": f"{public_host}/invoice/{did_suffix}",
            }
        )
        did_document["service"] = services
        doc["didDocument"] = did_document
        if not await self.update_did(did, doc):
            raise KeymasterError("the DID update was rejected")
        return True

    async def _publication_proof(self, did: str, publication: dict[str, str]) -> dict[str, Any]:
        """Shows the Lightning mediator that the caller controls the DID it
        publishes or unpublishes: an authentication proof by the DID's key over
        the action, the full DID and, to publish, the invoice key. The mediator
        rebuilds the same document and accepts the proof for five minutes after
        `created`. tests/fixtures/lightning-publication-vectors.json fixes the
        format for both Keymaster ports."""
        signed = await self.add_proof(publication, did, "authentication")
        proofs = signed["proof"] if isinstance(signed["proof"], list) else [signed["proof"]]
        for proof in proofs:
            if proof.get("type") == "DataIntegrityProof" and proof.get("cryptosuite") == ARCHON_SECP256K1_CRYPTOSUITE:
                return proof
        raise KeymasterError("no authentication proof for the DID")

    async def unpublish_lightning(self, name: str | None = None) -> bool:
        id_info = await self.fetch_id_info(name)
        await self._withdraw_lightning(id_info["did"])
        return True

    # Takes the DID out of the node's directory and its #lightning service out of
    # the DID document. Needs no Lightning keys, so it can be retried after they go.
    async def _withdraw_lightning(self, did: str) -> None:
        drawbridge = self.require_drawbridge()
        # A deactivated DID has no key to sign with; the mediator accepts its
        # full DID instead, once the DID's confirmed document is deactivated.
        # The choice follows the confirmed document, as the mediator's check
        # does: while a revocation waits to be confirmed, the proof is signed
        # with the confirmed key.
        did_suffix = did.split(":")[-1]
        confirmed = await self.resolve_did(did, {"confirm": True})
        if (confirmed.get("didDocumentMetadata") or {}).get("deactivated"):
            authority: dict[str, Any] = {"deactivated": did}
        else:
            authority = {
                "proof": await self._publication_proof(did, {"service": "Lightning", "action": "unpublish", "did": did})
            }
        if not await drawbridge.unpublish_lightning(did_suffix, authority):
            raise KeymasterError("Drawbridge did not unpublish the DID")

        doc = await self.resolve_did(did)
        did_document = dict(doc.get("didDocument") or {})
        existing = did_document.get("service", [])
        services = [service for service in existing if service.get("id") != f"{did}#lightning"]
        if len(services) == len(existing):
            return
        if services:
            did_document["service"] = services
        else:
            did_document.pop("service", None)
        doc["didDocument"] = did_document
        if not await self.update_did(did, doc):
            raise KeymasterError("the DID update was rejected")

    async def zap_lightning(self, identifier: str, amount: int, memo: str | None = None, name: str | None = None) -> dict[str, Any]:
        if not identifier:
            raise KeymasterError("Invalid parameter: did")
        if not amount or amount <= 0:
            raise KeymasterError("Invalid parameter: amount")

        recipient = identifier if "@" in identifier and not identifier.startswith("did:") else await self.lookup_did(identifier)
        drawbridge = self.require_drawbridge()
        config = await self.get_lightning_config(name)
        return await drawbridge.zap_lightning(config["adminKey"], recipient, amount, memo)

    async def get_lightning_payments(self, name: str | None = None) -> list[dict[str, Any]]:
        drawbridge = self.require_drawbridge()
        config = await self.get_lightning_config(name)
        return await drawbridge.get_lightning_payments(config["adminKey"])

    def normalize_address_domain(self, domain: str) -> str:
        if not isinstance(domain, str) or not domain.strip():
            raise KeymasterError("Invalid parameter: domain")

        trimmed = domain.strip().lower()
        try:
            candidate = trimmed if "://" in trimmed else f"https://{trimmed}"
            url = __import__("urllib.parse").parse.urlparse(candidate)
            if not url.netloc:
                raise ValueError("missing hostname")
            # Rejected here rather than at each call site: import_address and
            # check_address both normalize through this method, and neither
            # had any private-target check at all (#252).
            if is_private_hostname(url.hostname or url.netloc):
                raise ValueError("private address")
            return url.netloc.lower()
        except Exception as exc:
            raise KeymasterError("Invalid parameter: domain") from exc

    def parse_address(self, address: str) -> dict[str, str]:
        if not isinstance(address, str) or not address.strip():
            raise KeymasterError("Invalid parameter: address")

        trimmed = address.strip().lower()
        parts = trimmed.split("@")
        if len(parts) != 2 or not parts[0] or not parts[1]:
            raise KeymasterError("Invalid parameter: address")

        name, domain_text = parts
        domain = self.normalize_address_domain(domain_text)
        return {"address": f"{name}@{domain}", "name": name, "domain": domain}

    async def _http_request(
        self,
        method: str,
        url: str,
        headers: dict[str, str] | None = None,
        json_body: Any | None = None,
    ):
        async with httpx.AsyncClient(timeout=30.0, follow_redirects=True) as client:
            return await client.request(method, url, headers=headers, json=json_body)

    async def get_response_data(self, response: Any) -> Any:
        try:
            return response.json()
        except Exception:
            return None

    async def get_response_error(self, response: Any, fallback: str) -> str:
        data = await self.get_response_data(response)
        if isinstance(data, dict) and isinstance(data.get("message"), str):
            return data["message"]
        if isinstance(data, dict) and isinstance(data.get("error"), str):
            return data["error"]
        return fallback

    def address_api_endpoints(self, domain: str, path: str) -> list[str]:
        return [f"https://{domain}/names/api/{path}", f"https://{domain}/api/{path}"]

    async def fetch_address_api_response(
        self,
        domain: str,
        path: str,
        method: str,
        headers: dict[str, str] | None,
        json_body: Any | None,
        fallback: str,
    ) -> Any:
        last_response = None
        saw_network_error = False

        for endpoint in self.address_api_endpoints(domain, path):
            try:
                response = await fetch_public_https(method, endpoint, headers=headers, json_body=json_body)
                if 200 <= response.status_code < 300:
                    return response
                last_response = response
            except Exception:
                saw_network_error = True

        if last_response is not None:
            raise KeymasterError(await self.get_response_error(last_response, fallback))
        if saw_network_error:
            raise KeymasterError(fallback)
        raise KeymasterError(fallback)

    async def create_address_bearer_token(self, domain: str) -> str:
        last_error = "Failed to fetch address challenge"

        for endpoint in self.address_api_endpoints(domain, "challenge"):
            try:
                response = await fetch_public_https("GET", endpoint)
                if not (200 <= response.status_code < 300):
                    last_error = await self.get_response_error(response, last_error)
                    continue

                data = await self.get_response_data(response)
                if not isinstance(data, dict) or not isinstance(data.get("challenge"), str):
                    last_error = "Invalid address challenge"
                    continue

                return await self.create_response(data["challenge"], {"retries": 5, "delay": 1000})
            except WalletNotFoundError:
                # No wallet is not a property of this endpoint; trying the next
                # one cannot help, and reporting it as a challenge failure hides
                # the remedy.
                raise
            except Exception:
                last_error = "Failed to fetch address challenge"

        raise KeymasterError(last_error)

    async def fetch_address_relay_agent(self, domain: str) -> str | None:
        for endpoint in self.address_api_endpoints(domain, "config"):
            try:
                response = await fetch_public_https("GET", endpoint)
                if not (200 <= response.status_code < 300):
                    continue

                data = await self.get_response_data(response)
                if not isinstance(data, dict):
                    continue

                candidate = data.get("relayAgent") or data.get("heraldRelayAgent")
                if isinstance(candidate, str) and candidate.startswith("did:"):
                    return candidate
            except Exception:
                # Relay discovery is optional; address claims should still succeed.
                continue

        return None

    def address_metadata(self, info: dict[str, Any]) -> dict[str, Any]:
        metadata = dict(info)
        metadata.pop("name", None)
        return metadata

    def collect_addresses(self, id_info: dict[str, Any] | None) -> dict[str, dict[str, Any]]:
        addresses = {}
        for domain, info in (id_info or {}).get("addresses", {}).items():
            addresses[f"{info['name']}@{domain}"] = self.address_metadata(info)
        return addresses

    async def list_addresses(self) -> dict[str, dict[str, Any]]:
        wallet = await self._load_stored_wallet()
        current = wallet.get("current")
        if not current:
            return {}
        return self.collect_addresses(wallet["ids"].get(current))

    async def get_address(self, domain: str) -> dict[str, Any] | None:
        normalized_domain = self.normalize_address_domain(domain)
        id_info = await self.fetch_id_info()
        stored = id_info.get("addresses", {}).get(normalized_domain)
        if not stored:
            return None
        return {
            "domain": normalized_domain,
            "name": stored["name"],
            "address": f"{stored['name']}@{normalized_domain}",
            **self.address_metadata(stored),
        }

    async def import_address(self, domain: str) -> dict[str, dict[str, Any]]:
        normalized_domain = self.normalize_address_domain(domain)
        current = await self.fetch_id_info()
        response = await fetch_public_https("GET", f"https://{normalized_domain}/.well-known/names")
        if not (200 <= response.status_code < 300):
            raise KeymasterError(await self.get_response_error(response, "Failed to import addresses"))

        data = await self.get_response_data(response)
        names = data.get("names") if isinstance(data, dict) else {}
        if not isinstance(names, dict):
            names = {}
        imported = {}
        added = __import__("datetime").datetime.utcnow().isoformat() + "Z"
        relay = await self.fetch_address_relay_agent(normalized_domain)

        async with self._lock:
            wallet = await self._load_stored_wallet()
            id_info = wallet["ids"][wallet["current"]]
            id_info.setdefault("addresses", {})
            for name, did in names.items():
                if did != current["did"]:
                    continue
                address = f"{str(name).lower()}@{normalized_domain}"
                id_info["addresses"][normalized_domain] = {
                    "name": str(name).lower(),
                    "added": added,
                    **({"relay": relay} if relay else {}),
                }
                imported[address] = {
                    "added": added,
                    **({"relay": relay} if relay else {}),
                }
            await self._save_loaded_wallet(wallet, overwrite=True)

        return imported

    async def check_address(self, address: str) -> dict[str, Any]:
        parsed = self.parse_address(address)
        try:
            response = await fetch_public_https(
                "GET", f"https://{parsed['domain']}/.well-known/names/{__import__('urllib.parse').parse.quote(parsed['name'])}"
            )
        except Exception:
            return {
                "address": parsed["address"],
                "status": "unreachable",
                "available": False,
                "did": None,
            }

        if response.status_code == 404:
            content_type = response.headers.get("content-type", "")
            data = await self.get_response_data(response) if "application/json" in content_type else None
            if isinstance(data, dict) and data.get("error") == "Name not found":
                return {
                    "address": parsed["address"],
                    "status": "available",
                    "available": True,
                    "did": None,
                }
            return {
                "address": parsed["address"],
                "status": "unsupported",
                "available": False,
                "did": None,
            }

        if not (200 <= response.status_code < 300):
            raise KeymasterError(await self.get_response_error(response, "Failed to check address"))

        data = await self.get_response_data(response)
        if not isinstance(data, dict) or not isinstance(data.get("did"), str):
            return {
                "address": parsed["address"],
                "status": "unsupported",
                "available": False,
                "did": None,
            }

        return {
            "address": parsed["address"],
            "status": "claimed",
            "available": False,
            "did": data["did"],
        }

    async def add_address(self, address: str) -> bool:
        parsed = self.parse_address(address)
        bearer_token = await self.create_address_bearer_token(parsed["domain"])
        await self.fetch_address_api_response(
            parsed["domain"],
            "name",
            "PUT",
            {"Authorization": f"Bearer {bearer_token}", "Content-Type": "application/json"},
            {"name": parsed["name"]},
            "Failed to add address",
        )
        relay = await self.fetch_address_relay_agent(parsed["domain"])

        async with self._lock:
            wallet = await self._load_stored_wallet()
            id_info = wallet["ids"][wallet["current"]]
            id_info.setdefault("addresses", {})
            id_info["addresses"][parsed["domain"]] = {
                "name": parsed["name"],
                "added": __import__("datetime").datetime.utcnow().isoformat() + "Z",
                **({"relay": relay} if relay else {}),
            }
            await self._save_loaded_wallet(wallet, overwrite=True)

        return True

    async def remove_address(self, address: str) -> bool:
        parsed = self.parse_address(address)
        id_info = await self.fetch_id_info()
        stored = id_info.get("addresses", {}).get(parsed["domain"])
        if not stored or stored.get("name") != parsed["name"]:
            raise KeymasterError("Invalid parameter: address")

        bearer_token = await self.create_address_bearer_token(parsed["domain"])
        await self.fetch_address_api_response(
            parsed["domain"],
            "name",
            "DELETE",
            {"Authorization": f"Bearer {bearer_token}"},
            None,
            "Failed to remove address",
        )

        async with self._lock:
            wallet = await self._load_stored_wallet()
            current = wallet["ids"][wallet["current"]]
            addresses = current.get("addresses", {})
            current_stored = addresses.get(parsed["domain"])
            if current_stored and current_stored.get("name") == parsed["name"]:
                del addresses[parsed["domain"]]
            await self._save_loaded_wallet(wallet, overwrite=True)

        return True

    def resolve_stored_address_for_publish(self, id_info: dict[str, Any], address: str | None = None) -> dict[str, Any]:
        if address is not None:
            parsed = self.parse_address(address)
            stored = id_info.get("addresses", {}).get(parsed["domain"])
            if not stored or stored.get("name") != parsed["name"]:
                raise KeymasterError("Invalid parameter: address")
            return {"address": parsed["address"], "info": stored}

        entries = list(id_info.get("addresses", {}).items())
        if len(entries) != 1:
            raise KeymasterError("Invalid parameter: address")

        domain, info = entries[0]
        return {"address": f"{info['name']}@{domain}", "info": info}

    async def publish_address(self, address: str | None = None, name: str | None = None) -> bool:
        id_info = await self.fetch_id_info(name)
        did = id_info["did"]
        stored = self.resolve_stored_address_for_publish(id_info, address)
        doc = await self.resolve_did(did)
        did_document = dict(doc.get("didDocument") or {})
        service_id = f"{did}#email"
        services = [service for service in did_document.get("service", []) if service.get("id") != service_id]
        did_document_data = {**(doc.get("didDocumentData") or {}), "address": stored["address"]}

        if stored["info"].get("relay"):
            services.append(
                {
                    "id": service_id,
                    "type": "Email",
                    "serviceEndpoint": f"mailto:{stored['address']}",
                }
            )

        if services:
            did_document["service"] = services
        else:
            did_document.pop("service", None)

        return await self.update_did(did, {"didDocument": did_document, "didDocumentData": did_document_data})

    async def unpublish_address(self, name: str | None = None) -> bool:
        id_info = await self.fetch_id_info(name)
        did = id_info["did"]
        doc = await self.resolve_did(did)
        did_document = dict(doc.get("didDocument") or {})
        service_id = f"{did}#email"
        services = [service for service in did_document.get("service", []) if service.get("id") != service_id]
        did_document_data = dict(doc.get("didDocumentData") or {})
        did_document_data.pop("address", None)

        if services:
            did_document["service"] = services
        else:
            did_document.pop("service", None)

        return await self.update_did(did, {"didDocument": did_document, "didDocumentData": did_document_data})

    async def fetch_key_pair(self, name: str | None = None) -> dict[str, dict[str, str]] | None:
        wallet = await self._load_stored_wallet()
        id_info = await self.fetch_id_info(name, wallet)
        document = await self.resolve_did(id_info["did"], {"confirm": "true"})
        found = await self._find_key(id_info, await self.get_public_key_jwk(document), wallet)
        return found[1] if found else None

    async def _find_key(
        self, id_info: dict[str, Any], public_key: dict[str, Any], wallet: dict[str, Any] | None = None,
    ) -> tuple[int, dict[str, dict[str, str]]] | None:
        """The derivation of an identity's key that matches the public key
        given: its stored index and the ones before it (a confirmed history can
        select an older key after a reorganization or an update restoring it),
        then up to KEY_SEARCH_AHEAD indexes after it, for a wallet restored from
        a backup older than the identity's latest key rotation."""
        stored = id_info.get("index", 0)
        for index in _key_indexes(stored, stored + KEY_SEARCH_AHEAD):
            keypair = await self.derive_key_pair(id_info["account"], index, wallet)
            if (keypair["publicJwk"].get("x") == public_key.get("x")
                    and keypair["publicJwk"].get("y") == public_key.get("y")):
                if index > stored:
                    self._keys_ahead[id_info["did"]] = index
                return index, keypair
        return None

    async def _catch_up_key_indexes(self, dids: list[str] | None = None) -> None:
        """A backup made before an identity rotated its keys holds an older
        key index. Each identity whose document names a later key from the seed
        takes that index, so that it can sign and decrypt again."""
        wallet = await self._load_stored_wallet()
        raised: dict[str, int] = {}
        for id_info in list(wallet.get("ids", {}).values()):
            if dids is not None and id_info["did"] not in dids:
                continue
            try:
                document = await self.resolve_did(id_info["did"], {"confirm": "true"})
                found = await self._find_key(id_info, await self.get_public_key_jwk(document), wallet)
            except Exception:
                # An identity that cannot be read keeps its index.
                continue
            if found and found[0] > id_info.get("index", 0):
                raised[id_info["did"]] = found[0]
        if not raised:
            return
        async with self._lock:
            wallet = await self._load_stored_wallet()
            for id_info in wallet.get("ids", {}).values():
                index = raised.get(id_info["did"])
                if index is not None and index > id_info.get("index", 0):
                    id_info["index"] = index
            await self._save_loaded_wallet(wallet, overwrite=True)

    async def decrypt_with_derived_keys(
        self,
        wallet: dict[str, Any],
        id_info: dict[str, Any],
        ciphertext: str,
    ) -> str:
        root = await self._root_node(wallet)
        for index in _key_indexes(id_info.get("index", 0), self._keys_ahead.get(id_info["did"])):
            path = f"m/44'/0'/{id_info['account']}'/0/{index}"
            keypair = private_key_to_jwk_pair(derive_private_key_bytes(root, path))
            try:
                return decrypt_message(keypair["privateJwk"], ciphertext)
            except Exception:
                continue

        raise KeymasterError("ID can't decrypt ciphertext")

    def generate_salted_id(self, vault: dict[str, Any], member_did: str) -> str:
        if not vault.get("version"):
            return hash_message(f"{vault['salt']}{member_did}")

        suffix = member_did.split(":")[-1]
        return hash_message(f"{vault['salt']}{suffix}")

    def generate_ballot_key(self, vault: dict[str, Any], member_did: str) -> str:
        return self.generate_salted_id(vault, member_did)[: self.max_alias_length]

    async def decrypt_vault(self, vault: dict[str, Any], identity: str | None = None) -> dict[str, Any]:
        wallet = await self._load_stored_wallet()
        id_info = await self.fetch_id_info(identity, wallet)
        my_member_id = self.generate_salted_id(vault, id_info["did"])
        my_vault_key = vault.get("keys", {}).get(my_member_id)

        if not my_vault_key:
            raise KeymasterError("No access to vault")

        private_jwk = json.loads(await self.decrypt_with_derived_keys(wallet, id_info, my_vault_key))

        config: dict[str, Any] = {}
        is_owner = False
        try:
            config = json.loads(await self.decrypt_with_derived_keys(wallet, id_info, vault["config"]))
            is_owner = True
        except Exception:
            pass

        members: dict[str, Any] = {}
        if config.get("secretMembers"):
            try:
                members = json.loads(await self.decrypt_with_derived_keys(wallet, id_info, vault["members"]))
            except Exception:
                pass
        else:
            try:
                members = json.loads(decrypt_message(private_jwk, vault["members"]))
            except Exception:
                pass

        items = json.loads(decrypt_message(private_jwk, vault["items"]))
        return {
            "isOwner": is_owner,
            "privateJwk": private_jwk,
            "config": config,
            "members": members,
            "items": items,
        }

    async def check_vault_owner(self, vault_id: str, identity: str | None = None) -> str:
        id_info = await self.fetch_id_info(identity)
        vault_doc = await self.resolve_did(vault_id)
        controller = vault_doc.get("didDocument", {}).get("controller")

        if controller != id_info["did"]:
            raise KeymasterError("Only vault owner can modify the vault")

        return controller

    async def add_member_key(self, vault: dict[str, Any], member_did: str, private_jwk: dict[str, str]) -> None:
        member_doc = await self.resolve_did(member_did, {"confirm": True})
        member_public_jwk = await self.get_public_key_jwk(member_doc)
        member_key = encrypt_message(member_public_jwk, json.dumps(private_jwk, separators=(",", ":")))
        member_key_id = self.generate_salted_id(vault, member_did)
        vault.setdefault("keys", {})[member_key_id] = member_key

    async def check_vault_version(self, vault_id: str, vault: dict[str, Any], identity: str | None = None) -> None:
        if vault.get("version") == 1:
            return

        if not vault.get("version"):
            id_info = await self.fetch_id_info(identity)
            decrypted = await self.decrypt_vault(vault, identity)

            vault["version"] = 1
            vault["keys"] = {}

            await self.add_member_key(vault, id_info["did"], decrypted["privateJwk"])

            for member_did in decrypted["members"].keys():
                await self.add_member_key(vault, member_did, decrypted["privateJwk"])

            await self.merge_data(vault_id, {"vault": vault})
            return

        raise KeymasterError("Unsupported vault version")

    def get_agent_did(self, doc: dict[str, Any]) -> str:
        if doc.get("didDocumentRegistration", {}).get("type") != "agent":
            raise KeymasterError("Document is not an agent")

        did = doc.get("didDocument", {}).get("id")
        if not did:
            raise KeymasterError("Agent document does not have a DID")

        return did

    def get_mime_type(self, buffer: bytes) -> str:
        signatures = {
            b"\x89PNG\r\n\x1a\n": "image/png",
            b"\xff\xd8\xff": "image/jpeg",
            b"GIF87a": "image/gif",
            b"GIF89a": "image/gif",
        }
        for signature, mime in signatures.items():
            if buffer.startswith(signature):
                return mime

        if len(buffer) >= 12 and buffer[:4] == b"RIFF" and buffer[8:12] == b"WEBP":
            return "image/webp"

        try:
            text = buffer.decode("utf-8")
        except UnicodeDecodeError:
            return "application/octet-stream"

        try:
            json.loads(text)
            return "application/json"
        except Exception:
            pass

        if all(character.isprintable() or character in "\t\n\r" for character in text):
            return "text/plain"

        return "application/octet-stream"

    def _parse_jpeg_size(self, buffer: bytes) -> tuple[int, int] | None:
        if len(buffer) < 4 or buffer[:2] != b"\xff\xd8":
            return None

        markers = {
            0xC0,
            0xC1,
            0xC2,
            0xC3,
            0xC5,
            0xC6,
            0xC7,
            0xC9,
            0xCA,
            0xCB,
            0xCD,
            0xCE,
            0xCF,
        }
        index = 2
        while index + 1 < len(buffer):
            if buffer[index] != 0xFF:
                index += 1
                continue

            while index < len(buffer) and buffer[index] == 0xFF:
                index += 1
            if index >= len(buffer):
                return None

            marker = buffer[index]
            index += 1

            if marker in {0xD8, 0xD9}:
                continue
            if marker == 0xDA:
                return None
            if index + 2 > len(buffer):
                return None

            segment_length = int.from_bytes(buffer[index:index + 2], "big")
            if segment_length < 2 or index + segment_length > len(buffer):
                return None

            if marker in markers:
                if index + 7 > len(buffer):
                    return None
                height = int.from_bytes(buffer[index + 3:index + 5], "big")
                width = int.from_bytes(buffer[index + 5:index + 7], "big")
                return width, height

            index += segment_length

        return None

    def _parse_webp_size(self, buffer: bytes) -> tuple[int, int] | None:
        if len(buffer) < 30 or buffer[:4] != b"RIFF" or buffer[8:12] != b"WEBP":
            return None

        chunk = buffer[12:16]
        if chunk == b"VP8X" and len(buffer) >= 30:
            width = int.from_bytes(buffer[24:27], "little") + 1
            height = int.from_bytes(buffer[27:30], "little") + 1
            return width, height

        if chunk == b"VP8 " and len(buffer) >= 30:
            width = struct.unpack("<H", buffer[26:28])[0] & 0x3FFF
            height = struct.unpack("<H", buffer[28:30])[0] & 0x3FFF
            return width, height

        if chunk == b"VP8L" and len(buffer) >= 25:
            bits = int.from_bytes(buffer[21:25], "little")
            width = (bits & 0x3FFF) + 1
            height = ((bits >> 14) & 0x3FFF) + 1
            return width, height

        return None

    def parse_image_metadata(self, buffer: bytes) -> tuple[str, int, int]:
        if len(buffer) >= 24 and buffer.startswith(b"\x89PNG\r\n\x1a\n"):
            width = int.from_bytes(buffer[16:20], "big")
            height = int.from_bytes(buffer[20:24], "big")
            return "png", width, height

        if len(buffer) >= 10 and buffer[:6] in {b"GIF87a", b"GIF89a"}:
            width = int.from_bytes(buffer[6:8], "little")
            height = int.from_bytes(buffer[8:10], "little")
            return "gif", width, height

        jpeg_size = self._parse_jpeg_size(buffer)
        if jpeg_size:
            return "jpg", jpeg_size[0], jpeg_size[1]

        webp_size = self._parse_webp_size(buffer)
        if webp_size:
            return "webp", webp_size[0], webp_size[1]

        raise KeymasterError("Invalid parameter: buffer")

    async def generate_image_asset(self, filename: str, buffer: bytes) -> dict[str, Any]:
        image_type, width, height = self.parse_image_metadata(buffer)
        cid = await self.gatekeeper.add_data(buffer)
        return {
            "file": {
                "cid": cid,
                "filename": filename,
                "type": f"image/{image_type}",
                "bytes": len(buffer),
            },
            "image": {
                "width": width,
                "height": height,
            },
        }

    async def create_image(self, buffer: bytes, options: dict[str, Any] | None = None) -> str:
        options = deepcopy(options or {})
        filename = options.get("filename") or "image"
        asset = await self.generate_image_asset(filename, buffer)
        return await self.create_asset(asset, options)

    async def update_image(self, identifier: str, buffer: bytes, options: dict[str, Any] | None = None) -> bool:
        options = deepcopy(options or {})
        filename = options.get("filename") or "image"
        asset = await self.generate_image_asset(filename, buffer)
        return await self.merge_data(identifier, asset)

    async def get_image(self, identifier: str) -> dict[str, Any] | None:
        asset = await self.resolve_asset(identifier)
        if not isinstance(asset, dict):
            return None

        file = asset.get("file")
        image = asset.get("image")
        if not isinstance(file, dict) or not file.get("cid") or not isinstance(image, dict):
            return None

        data = await self.gatekeeper.get_data(file["cid"])
        file_asset = deepcopy(file)
        if data is not None:
            file_asset["data"] = data

        return {
            "file": file_asset,
            "image": deepcopy(image),
        }

    async def test_image(self, identifier: str) -> bool:
        try:
            return await self.get_image(identifier) is not None
        except Exception:
            return False

    async def generate_file_asset(self, filename: str, buffer: bytes) -> dict[str, Any]:
        cid = await self.gatekeeper.add_data(buffer)
        return {
            "cid": cid,
            "filename": filename,
            "type": self.get_mime_type(buffer),
            "bytes": len(buffer),
        }

    async def create_file(self, buffer: bytes, options: dict[str, Any] | None = None) -> str:
        options = deepcopy(options or {})
        filename = options.get("filename") or "file"
        file_asset = await self.generate_file_asset(filename, buffer)
        return await self.create_asset({"file": file_asset}, options)

    async def update_file(self, identifier: str, buffer: bytes, options: dict[str, Any] | None = None) -> bool:
        options = deepcopy(options or {})
        filename = options.get("filename") or "file"
        file_asset = await self.generate_file_asset(filename, buffer)
        return await self.merge_data(identifier, {"file": file_asset})

    async def collect_stream_bytes(self, stream: bytes | bytearray | AsyncIterable[bytes]) -> bytes:
        if isinstance(stream, (bytes, bytearray)):
            return bytes(stream)

        stream_iterable = cast(AsyncIterable[bytes], stream)
        chunks: list[bytes] = []
        async for chunk in stream_iterable:
            chunk_bytes = bytes(chunk)
            if chunk_bytes:
                chunks.append(chunk_bytes)
        return b"".join(chunks)

    async def generate_file_asset_from_stream(
        self,
        filename: str,
        stream: bytes | bytearray | AsyncIterable[bytes],
        content_type: str,
        bytes_count: int,
    ) -> dict[str, Any]:
        buffer = await self.collect_stream_bytes(stream)
        cid = await self.gatekeeper.add_data(buffer)
        return {
            "cid": cid,
            "filename": filename,
            "type": content_type,
            "bytes": bytes_count if bytes_count else len(buffer),
        }

    async def create_file_stream(
        self,
        stream: bytes | bytearray | AsyncIterable[bytes],
        options: dict[str, Any] | None = None,
    ) -> str:
        options = deepcopy(options or {})
        filename = options.get("filename") or "file"
        content_type = options.get("contentType") or "application/octet-stream"
        bytes_count = int(options.get("bytes") or 0)
        file_asset = await self.generate_file_asset_from_stream(filename, stream, content_type, bytes_count)
        return await self.create_asset({"file": file_asset}, options)

    async def update_file_stream(
        self,
        identifier: str,
        stream: bytes | bytearray | AsyncIterable[bytes],
        options: dict[str, Any] | None = None,
    ) -> bool:
        options = deepcopy(options or {})
        filename = options.get("filename") or "file"
        content_type = options.get("contentType") or "application/octet-stream"
        bytes_count = int(options.get("bytes") or 0)
        file_asset = await self.generate_file_asset_from_stream(filename, stream, content_type, bytes_count)
        return await self.merge_data(identifier, {"file": file_asset})

    async def get_file(self, identifier: str) -> dict[str, Any] | None:
        asset = await self.resolve_asset(identifier)
        if not isinstance(asset, dict):
            return None

        file = asset.get("file")
        if not isinstance(file, dict) or not file.get("cid"):
            return None

        data = await self.gatekeeper.get_data(file["cid"])
        file_asset = deepcopy(file)
        if data is not None:
            file_asset["data"] = data
        return file_asset

    async def test_file(self, identifier: str) -> bool:
        try:
            return await self.get_file(identifier) is not None
        except Exception:
            return False

    async def create_vault(self, options: dict[str, Any] | None = None) -> str:
        options = deepcopy(options or {})
        controller = self._named_identity(options.get("controller"), "controller")
        id_info = await self.fetch_id_info(controller)
        id_keypair = await self.fetch_key_pair(controller)
        if not id_keypair:
            raise KeymasterError("No valid sender keypair")
        version = 1 if "version" not in options else (1 if options.get("version") == 1 else None)
        vault_keypair = generate_jwk_pair()
        public_jwk = id_keypair["publicJwk"] if options.get("secretMembers") else vault_keypair["publicJwk"]
        vault = {
            "version": version,
            "publicJwk": vault_keypair["publicJwk"],
            "salt": b64url(os.urandom(16)),
            "config": encrypt_message(id_keypair["publicJwk"], json.dumps(options, separators=(",", ":"))),
            "members": encrypt_message(public_jwk, json.dumps({}, separators=(",", ":"))),
            "keys": {},
            "items": encrypt_message(vault_keypair["publicJwk"], json.dumps({}, separators=(",", ":"))),
            "sha256": hash_json({}),
        }

        await self.add_member_key(vault, id_info["did"], vault_keypair["privateJwk"])
        return await self.create_asset({"vault": vault}, options)

    async def get_vault(self, vault_id: str, options: dict[str, Any] | None = None) -> dict[str, Any]:
        asset = await self.resolve_asset(vault_id, options)
        if not isinstance(asset, dict) or not isinstance(asset.get("vault"), dict):
            raise KeymasterError("Invalid parameter: vaultId")
        return asset["vault"]

    async def test_vault(self, identifier: str, options: dict[str, Any] | None = None) -> bool:
        try:
            vault = await self.get_vault(identifier, options)
            return vault is not None
        except Exception:
            return False

    async def add_vault_member(self, vault_id: str, member_id: str, identity: str | None = None) -> bool:
        owner = await self.check_vault_owner(vault_id, identity)

        id_keypair = await self.fetch_key_pair(identity)
        if not id_keypair:
            raise KeymasterError("No valid sender keypair")
        vault = await self.get_vault(vault_id)
        decrypted = await self.decrypt_vault(vault, identity)
        member_doc = await self.resolve_did(member_id, {"confirm": True})
        member_did = self.get_agent_did(member_doc)

        if owner == member_did:
            return False

        decrypted["members"][member_did] = {"added": __import__("datetime").datetime.utcnow().isoformat() + "Z"}
        public_jwk = id_keypair["publicJwk"] if decrypted["config"].get("secretMembers") else vault["publicJwk"]
        vault["members"] = encrypt_message(public_jwk, json.dumps(decrypted["members"], separators=(",", ":")))

        await self.add_member_key(vault, member_did, decrypted["privateJwk"])
        return await self.merge_data(vault_id, {"vault": vault})

    async def remove_vault_member(self, vault_id: str, member_id: str) -> bool:
        """Take the member off the vault's member list and remove their copy of
        the vault key from the current version.

        Earlier versions of the vault still hold that copy, so the member can
        still read items added later until the owner calls rotate_vault_key.
        """
        owner = await self.check_vault_owner(vault_id)

        id_keypair = await self.fetch_key_pair()
        if not id_keypair:
            raise KeymasterError("No valid sender keypair")
        vault = await self.get_vault(vault_id)
        decrypted = await self.decrypt_vault(vault)
        member_doc = await self.resolve_did(member_id, {"confirm": True})
        member_did = self.get_agent_did(member_doc)

        if owner == member_did:
            return False

        decrypted["members"].pop(member_did, None)
        public_jwk = id_keypair["publicJwk"] if decrypted["config"].get("secretMembers") else vault["publicJwk"]
        vault["members"] = encrypt_message(public_jwk, json.dumps(decrypted["members"], separators=(",", ":")))
        vault.setdefault("keys", {}).pop(self.generate_salted_id(vault, member_did), None)
        return await self.merge_data(vault_id, {"vault": vault})

    async def rotate_vault_key(self, vault_id: str) -> bool:
        """Give the vault a new key pair.

        Encrypts every item, the item list, the member list and the config
        again, and gives a copy of the new private key to the owner and each
        current member, in one new version. A member removed earlier keeps the
        old key, which opens only what the vault held before this version.
        """
        await self.check_vault_owner(vault_id)

        id_info = await self.fetch_id_info()
        id_keypair = await self.fetch_key_pair()
        if not id_keypair:
            raise KeymasterError("No valid sender keypair")
        vault = await self.get_vault(vault_id)
        decrypted = await self.decrypt_vault(vault)
        vault_keypair = generate_jwk_pair()
        new_items: dict[str, Any] = {}

        for name, item in decrypted["items"].items():
            encrypted_data = item.get("data") or await self.gatekeeper.get_text(item["cid"])
            if not encrypted_data:
                raise KeymasterError(f"Failed to retrieve data for item '{name}' (CID: {item['cid']})")

            payload = decrypt_bytes(decrypted["privateJwk"], encrypted_data)
            reencrypted = encrypt_bytes(vault_keypair["publicJwk"], payload)
            new_item = {key: value for key, value in item.items() if key != "data"}
            new_item["cid"] = await self.gatekeeper.add_text(reencrypted)
            if len(reencrypted) < self.max_data_length:
                new_item["data"] = reencrypted
            new_items[name] = new_item

        config = decrypted["config"]
        members = decrypted["members"]
        members_jwk = id_keypair["publicJwk"] if config.get("secretMembers") else vault_keypair["publicJwk"]

        vault["publicJwk"] = vault_keypair["publicJwk"]
        vault["config"] = encrypt_message(id_keypair["publicJwk"], json.dumps(config, separators=(",", ":")))
        vault["members"] = encrypt_message(members_jwk, json.dumps(members, separators=(",", ":")))
        vault["items"] = encrypt_message(vault_keypair["publicJwk"], json.dumps(new_items, separators=(",", ":")))
        vault["sha256"] = hash_json(new_items)
        vault["keys"] = {}

        await self.add_member_key(vault, id_info["did"], vault_keypair["privateJwk"])

        for did in members.keys():
            await self.add_member_key(vault, did, vault_keypair["privateJwk"])

        return await self.merge_data(vault_id, {"vault": vault})

    async def list_vault_members(self, vault_id: str, identity: str | None = None) -> dict[str, Any]:
        vault = await self.get_vault(vault_id)
        decrypted = await self.decrypt_vault(vault, identity)

        if decrypted["isOwner"]:
            await self.check_vault_version(vault_id, vault, identity)

        return decrypted["members"]

    async def add_vault_item(self, vault_id: str, name: str, buffer: bytes, identity: str | None = None) -> bool:
        await self.check_vault_owner(vault_id, identity)

        vault = await self.get_vault(vault_id)
        decrypted = await self.decrypt_vault(vault, identity)
        valid_name = self.validate_alias(name, item=True)
        encrypted_data = encrypt_bytes(vault["publicJwk"], buffer)
        cid = await self.gatekeeper.add_text(encrypted_data)
        item = {
            "cid": cid,
            "sha256": hash_message(buffer),
            "bytes": len(buffer),
            "type": self.get_mime_type(buffer),
            "added": __import__("datetime").datetime.utcnow().isoformat() + "Z",
        }
        if len(encrypted_data) < self.max_data_length:
            item["data"] = encrypted_data

        decrypted["items"][valid_name] = item
        vault["items"] = encrypt_message(vault["publicJwk"], json.dumps(decrypted["items"], separators=(",", ":")))
        vault["sha256"] = hash_json(decrypted["items"])
        return await self.merge_data(vault_id, {"vault": vault})

    async def remove_vault_item(self, vault_id: str, name: str) -> bool:
        await self.check_vault_owner(vault_id)

        vault = await self.get_vault(vault_id)
        decrypted = await self.decrypt_vault(vault)
        decrypted["items"].pop(name, None)
        vault["items"] = encrypt_message(vault["publicJwk"], json.dumps(decrypted["items"], separators=(",", ":")))
        vault["sha256"] = hash_json(decrypted["items"])
        return await self.merge_data(vault_id, {"vault": vault})

    async def list_vault_items(
        self, vault_id: str, options: dict[str, Any] | None = None, identity: str | None = None
    ) -> dict[str, Any]:
        vault = await self.get_vault(vault_id, options)
        decrypted = await self.decrypt_vault(vault, identity)
        return decrypted["items"]

    async def get_vault_item(
        self, vault_id: str, name: str, options: dict[str, Any] | None = None, identity: str | None = None
    ) -> bytes | None:
        vault = await self.get_vault(vault_id, options)
        decrypted = await self.decrypt_vault(vault, identity)
        item = decrypted["items"].get(name)
        if not item:
            return None

        encrypted_data = item.get("data") or await self.gatekeeper.get_text(item["cid"])
        if not encrypted_data:
            raise KeymasterError(f"Failed to retrieve data for item '{name}' (CID: {item['cid']})")

        return decrypt_bytes(decrypted["privateJwk"], encrypted_data)

    async def _add_operation_proof(self, payload: dict[str, Any], controller: str | None = None) -> dict[str, Any]:
        """DID operations, which both gatekeeper ports validate.

        verify_proof_format takes a single proof, so an operation never
        carries a proof set however many keys its signer has published.
        """
        signer = await self._proof_signer(payload, controller)

        return {**payload, "proof": self._operation_proof(payload, signer)}

    def _operation_proof(self, payload: dict[str, Any], signer: dict[str, Any]) -> dict[str, Any]:
        """Every operation proof a wallet writes comes from here.

        Most callers reach it through ``_add_operation_proof``; the ones that
        cannot pass their own signer, because a create-agent operation would
        have to resolve a DID that does not exist yet and signs with its own new
        key under the relative ``#key-1``.

        The seed bank's operation is deliberately not one of them: its DID is
        the CID of the operation, proof included, so changing the proof changes
        the DID and orphans every wallet that has one.
        """
        config = {
            "type": "DataIntegrityProof",
            "cryptosuite": ARCHON_SECP256K1_CRYPTOSUITE,
            "created": __import__("datetime").datetime.utcnow().isoformat() + "Z",
            "verificationMethod": signer["verificationMethod"],
            # What the operation does: exercise control over a DID document.
            # "authentication" would say the signer is proving they are the
            # subject, which is a different claim and the one every operation
            # anchored before this made.
            "proofPurpose": "capabilityInvocation",
        }

        return {
            **config,
            "proofValue": self._sign_proof_value(
                lambda: hash_message(self._data_integrity_payload(payload, config)),
                signer["keypair"],
            ),
        }

    async def _archon_ecdsa_jcs_2019_proof(
        self, payload: dict[str, Any], controller: str | None = None, proof_purpose: str = "assertionMethod"
    ) -> dict[str, Any]:
        """The corrected name for the secp256k1 suite.

        EcdsaSecp256k1Signature2019 is a registered type whose specification
        requires RDF canonicalization and a `jws` member; this signs JCS-
        canonical bytes and carries `proofValue`, so a verifier applying that
        specification fails on a proof that is in fact sound. Credentials
        therefore carry the Data Integrity form under a suite name Archon
        defines -- see docs/scheme.md. Unregistered because no registered
        cryptosuite covers secp256k1, so an outside verifier skips it and checks
        the eddsa-jcs-2022 proof beside it.
        """
        signer = await self._proof_signer(payload, controller)

        config = {
            "type": "DataIntegrityProof",
            "cryptosuite": ARCHON_SECP256K1_CRYPTOSUITE,
            "created": __import__("datetime").datetime.utcnow().isoformat() + "Z",
            "verificationMethod": signer["verificationMethod"],
            "proofPurpose": proof_purpose,
        }

        if "@context" in payload:
            config["@context"] = payload["@context"]

        # secp256k1 signs a 32-byte digest where Ed25519 takes the message, so
        # the two concatenated digests are hashed once more to give one.
        return {
            **payload,
            "proof": {
                **config,
                "proofValue": self._sign_proof_value(
                    lambda: hash_message(self._data_integrity_payload(payload, config)),
                    signer["keypair"],
                ),
            },
        }

    async def _proof_signer(self, payload: dict[str, Any], controller: str | None) -> dict[str, Any]:
        """The signing identity's key and the DID URL naming it."""
        id_info = await self.fetch_id_info(controller)
        keypair = await self.fetch_key_pair(controller)
        if not keypair:
            raise KeymasterError("addProof: no keypair")
        doc = await self.resolve_did(id_info["did"], {"confirm": "true"})
        verification_methods = doc.get("didDocument", {}).get("verificationMethod") or []
        key_fragment = verification_methods[0].get("id", "#key-1") if verification_methods else "#key-1"
        return {"verificationMethod": _absolute_key_id(key_fragment, id_info["did"]), "keypair": keypair}

    def _sign_proof_value(self, digest: Any, keypair: dict[str, Any]) -> str:
        """A non-serializable object reaches canonicalization as a raise, which
        is a bad parameter rather than an internal failure."""
        try:
            return b64url(bytes.fromhex(sign_hash(digest(), keypair["privateJwk"])))
        except Exception as error:
            raise KeymasterError("Invalid parameter: obj") from error

    async def add_proof(self, payload: dict[str, Any], controller: str | None = None, proof_purpose: str = "assertionMethod") -> dict[str, Any]:
        secp = await self._archon_ecdsa_jcs_2019_proof(payload, controller, proof_purpose)
        eddsa = await self._eddsa_jcs_2022_proof(payload, controller, proof_purpose)

        # A single object while the signer has published no assertion key, so an
        # identity that never opts in keeps the shape it had: one proof, not a
        # set of one.
        if eddsa is None:
            return secp

        return {**secp, "proof": [secp["proof"], eddsa]}

    async def _eddsa_jcs_2022_proof(
        self, payload: dict[str, Any], controller: str | None, proof_purpose: str
    ) -> dict[str, Any] | None:
        """The proof a did:webvh or did:key verifier can check.

        Returns None when the signer has not published an assertion key, which
        is every identity until it calls publish_assertion_key.
        """
        id_info = await self.fetch_id_info(controller)
        doc = await self.resolve_did(id_info["did"], {"confirm": "true"})
        vm_id = f"{id_info['did']}#key-assertion-1"
        vm = self._find_verification_method(doc, vm_id)

        if not vm or not vm.get("publicKeyMultibase"):
            return None

        # publish_assertion_key lists the key under assertionMethod alone, so for
        # any other purpose this key is unauthorized and the proof it produced
        # would be one no verifier accepts -- including this class's own.
        if not self._authorized_for_purpose(
            doc, {"verificationMethod": vm_id, "proofPurpose": proof_purpose}
        ):
            return None

        keypair = await self.fetch_assertion_key_pair(controller)

        # The published key is what a verifier will resolve, so a derivation
        # that no longer matches it would produce a proof nobody can check.
        # Silent rather than fatal: the secp256k1 proof still stands.
        derived = dc.ed25519_public_key_to_multikey(dc.ub64url(keypair["publicJwk"]["x"]))
        if vm["publicKeyMultibase"] != derived:
            return None

        config: dict[str, Any] = {
            "type": "DataIntegrityProof",
            "cryptosuite": "eddsa-jcs-2022",
            "created": __import__("datetime").datetime.utcnow().isoformat() + "Z",
            "verificationMethod": vm_id,
            "proofPurpose": proof_purpose,
        }

        # Create Proof step 2: the proof carries the context of the document it
        # secures. Omitted when the document declares none, as a signed file may.
        if "@context" in payload:
            config["@context"] = payload["@context"]

        signature = dc.sign_ed25519(
            self._data_integrity_payload(payload, config), keypair["privateJwk"]
        )

        return {**config, "proofValue": dc.bytes_to_multibase(signature)}

    def _authorized_for_purpose(self, doc: dict[str, Any], proof: dict[str, Any]) -> bool:
        """Whether the document lists this key under the purpose the proof claims.

        Without it a key published for authentication alone can produce a proof
        claiming assertionMethod, and the signature checks out because the key
        genuinely belongs to the subject.
        """
        did = doc.get("didDocument", {}).get("id")
        if not did:
            return False

        # Proofs are untrusted JSON, so the declared purpose is checked rather
        # than defaulted: anything else falling through to assertionMethod lets
        # an unsupported purpose pass on an assertion key.
        relationship = proof.get("proofPurpose")
        if relationship not in ("assertionMethod", "authentication"):
            return False
        target = _absolute_key_id(proof.get("verificationMethod", ""), did)

        return any(
            _absolute_key_id(ref, did) == target
            for ref in doc.get("didDocument", {}).get(relationship) or []
        )

    @staticmethod
    def _supported_proof(proof: dict[str, Any]) -> bool:
        if proof.get("type") == "EcdsaSecp256k1Signature2019":
            return True
        return proof.get("type") == "DataIntegrityProof" and proof.get("cryptosuite") in (
            "eddsa-jcs-2022",
            ARCHON_SECP256K1_CRYPTOSUITE,
        )

    def _resolve_proof_key(self, doc: dict[str, Any], proof: dict[str, Any]) -> tuple[str, Any] | None:
        """The key a proof names, for verification only.

        Deliberately not get_public_key_jwk, whose callers reach the identity
        key for encryption -- making that one proof-aware would hand them the
        wrong key.
        """
        if not self._authorized_for_purpose(doc, proof):
            return None

        vm = self._find_verification_method(doc, proof.get("verificationMethod", ""))

        if vm is None:
            # Credentials issued before any of this named `#key-1` while the
            # document listed one method, and resolution is at the proof's own
            # versionTime, so this should not fire -- but a legacy proof keeps
            # the behaviour it was written under rather than failing.
            if proof.get("type") == "EcdsaSecp256k1Signature2019":
                methods = doc.get("didDocument", {}).get("verificationMethod") or []
                jwk = methods[0].get("publicKeyJwk") if methods else None
                return ("secp256k1", jwk) if jwk else None
            return None

        if vm.get("publicKeyMultibase"):
            try:
                return ("Ed25519", dc.multikey_to_ed25519_public_key(vm["publicKeyMultibase"]))
            except ValueError:
                return None

        jwk = vm.get("publicKeyJwk")
        return ("secp256k1", jwk) if jwk else None

    def _data_integrity_payload(self, unsecured: dict[str, Any], proof: dict[str, Any]) -> bytes:
        """sha256 of the canonical proof config, then of the canonical document.

        The config is the proof without its proofValue and it carries the
        document's @context, so the context is signed too.

        Shared by both cryptosuites. Binding the configuration is what makes
        `created` and `proofPurpose` unforgeable: the legacy
        EcdsaSecp256k1Signature2019 payload omits it, so on those proofs both
        members can be altered without breaking the signature.
        """
        config = {key: value for key, value in proof.items() if key != "proofValue"}
        return bytes.fromhex(hash_json(config) + hash_json(unsecured))

    def _context_agrees(self, unsecured: dict[str, Any], proof: dict[str, Any]) -> bool:
        """Whether the proof's @context is the one the document declares.

        Create Proof sets the proof's @context from the document it secures, so
        the two agreeing is part of the suite rather than a coincidence. The
        proof config is canonicalized as given, which means a proof deliberately
        signed over a different context would verify here while a verifier that
        rebuilds the config from the document rejects it. Refused outright, and
        for a reason a caller can act on rather than an opaque bad signature.

        Absence agrees only with absence: Create Proof copies the document's
        context into the config whenever the document declares one, so a proof
        that omits it over a document that has one was built outside the suite.
        """
        return canonicalize_json(proof.get("@context")) == canonicalize_json(unsecured.get("@context"))

    def _verify_one_proof(self, unsecured: dict[str, Any], proof: dict[str, Any], doc: dict[str, Any]) -> bool:
        resolved = self._resolve_proof_key(doc, proof)
        if resolved is None:
            return False
        curve, key = resolved

        try:
            if proof.get("type") == "DataIntegrityProof" and proof.get("cryptosuite") == "eddsa-jcs-2022":
                if curve != "Ed25519" or not self._context_agrees(unsecured, proof):
                    return False
                return dc.verify_ed25519(
                    self._data_integrity_payload(unsecured, proof),
                    dc.multibase_to_bytes(proof["proofValue"]),
                    {"kty": "OKP", "crv": "Ed25519", "x": dc.b64url(key)},
                )

            if (
                proof.get("type") == "DataIntegrityProof"
                and proof.get("cryptosuite") == ARCHON_SECP256K1_CRYPTOSUITE
            ):
                if curve != "secp256k1" or not self._context_agrees(unsecured, proof):
                    return False
                return verify_sig(
                    hash_message(self._data_integrity_payload(unsecured, proof)),
                    ub64url(proof["proofValue"]).hex(),
                    key,
                )

            # The legacy label signs the document alone, with the proof
            # configuration outside the signature. Every credential and
            # operation issued before the suite was named carries it and they
            # are immutable, so it is verified as it was written rather than
            # corrected in place.
            if proof.get("type") == "EcdsaSecp256k1Signature2019":
                if curve != "secp256k1":
                    return False
                return verify_sig(hash_json(unsecured), ub64url(proof["proofValue"]).hex(), key)
        except Exception:
            return False

        # An unrecognised cryptosuite is somebody else's, not a failure of ours.
        return False

    # verify_proof accepts a proof by any resolvable key. This requires one by
    # the given signer, as a credential's issuer must be.
    async def _verify_proof_by(self, payload: dict[str, Any], signer: str) -> bool:
        proofs = [
            proof for proof in _proofs_of(payload)
            if isinstance(proof, dict) and str(proof.get("verificationMethod") or "").split("#")[0] == signer
        ]
        if not proofs:
            return False
        return await self.verify_proof({**payload, "proof": proofs[0] if len(proofs) == 1 else proofs})

    async def verify_proof(self, payload: dict[str, Any]) -> bool:
        proofs = _proofs_of(payload)
        if not proofs:
            return False

        unsigned = deepcopy(payload)
        unsigned.pop("proof", None)

        # One verifying proof is enough. A document may carry a suite this build
        # does not implement alongside one it does, and refusing it for the
        # former would make Archon unable to read a perfectly valid credential.
        for proof in proofs:
            # Suite first, because resolving is I/O against a DID method this
            # node may not implement. A foreign proof whose issuer cannot be
            # resolved would otherwise raise and take the rest of the set with
            # it, including a proof this build can check.
            verification_method = proof.get("verificationMethod", "")
            signer_did = verification_method.split("#")[0]
            if not signer_did or not self._supported_proof(proof):
                continue
            try:
                doc = await self.resolve_did(
                    signer_did, {"confirm": "true", "versionTime": proof.get("created")}
                )
            except Exception:
                continue
            if self._verify_one_proof(unsigned, proof, doc):
                return True

        return False

    async def check_did(self, identifier: str) -> dict[str, Any]:
        did = await self.lookup_did(identifier)
        return await self._inspect_did(did, await self.resolve_did(did))

    async def _inspect_did(self, did: str, current: dict[str, Any]) -> dict[str, Any]:
        metadata = current.get("didDocumentMetadata") or {}
        result: dict[str, Any] = {
            "did": did, "confirmed": metadata.get("confirmed") is True,
            "issues": [], "changes": None, "canRepair": False,
        }
        kind = current.get("didDocumentRegistration", {}).get("type")
        if kind is not None:
            result["type"] = kind
        if metadata.get("versionId") is not None:
            result["versionId"] = metadata["versionId"]
        if metadata.get("deactivated"):
            result["issues"].append({"code": "deactivated", "message": "Deactivated DIDs cannot be repaired."})
            return result
        document = current.get("didDocument") or {}
        if kind == "asset":
            controller = document.get("controller")
            if controller:
                agent = await self.check_did(controller)
                if agent["issues"]:
                    result["issues"].append({
                        "code": "controller-needs-repair" if agent["canRepair"] else "controller-repair-unavailable",
                        "relatedDid": controller,
                        "message": ("Check and repair the controlling agent separately." if agent["canRepair"] else
                                    "Controller repair unavailable: " + (agent.get("reason") or
                                        " ".join(issue["message"] for issue in agent["issues"]))),
                    })
            return result
        if kind != "agent" or not document:
            return result
        # Keymaster signs operations with the first method, not every published key.
        methods = document.get("verificationMethod") or []
        signer = methods[0] if methods else {}
        if not signer.get("id"):
            result["issues"].append({"code": "missing-operation-key", "message": "No operation-signing method is published."})
            return result
        target = _absolute_key_id(signer["id"], did)
        if not target or not target.startswith("did:") or "#" not in target:
            result["issues"].append({
                "code": "unsupported-operation-key",
                "message": "The operation-signing method must be a DID URL or a #fragment reference.",
            })
            return result
        published = {_absolute_key_id(vm.get("id"), did) for vm in methods}
        refs = document.get("capabilityInvocation") or []
        valid = [ref for ref in refs if _absolute_key_id(ref, did) in published]
        if len(valid) != len(refs):
            result["issues"].append({"code": "stale-operation-permissions", "message": "Remove capabilityInvocation references to unpublished methods."})
        if not any(_absolute_key_id(ref, did) == target for ref in valid):
            result["issues"].append({"code": "missing-operation-permission", "message": "Authorize the operation-signing method in capabilityInvocation."})
            valid.append(signer["id"])
        # An identity of this wallet whose current key the wallet cannot derive
        # cannot sign, however well formed its document is.
        try:
            ids = (await self._load_stored_wallet()).get("ids", {})
        except Exception:
            ids = {}
        if any(id_info.get("did") == did for id_info in ids.values()):
            try:
                keypair = await self.fetch_key_pair(did)
            except Exception:
                keypair = None
            if not keypair:
                result["issues"].append({
                    "code": "operation-key-unavailable",
                    "message": "This wallet cannot sign with the current operation key. "
                               "Recover the wallet from a backup made after the key was last rotated.",
                })
        if not result["issues"]:
            return result
        if not result["confirmed"]:
            result["reason"] = "Wait for the current document to be confirmed before repairing it."
            return result
        try:
            keypair = await self.fetch_key_pair(did)
            key = signer.get("publicKeyJwk") or {}
            if (not keypair or key.get("kty") != "EC" or key.get("crv") != "secp256k1"
                    or key.get("x") != keypair["publicJwk"].get("x")
                    or key.get("y") != keypair["publicJwk"].get("y")):
                result["reason"] = "The wallet cannot sign with the current operation key."
                return result
        except Exception:
            result["reason"] = "The current operation-signing key is unavailable in this wallet."
            return result
        result["changes"] = {"didDocument": {**document, "capabilityInvocation": valid}}
        result["canRepair"] = True
        return result

    async def repair_did(self, identifier: str) -> dict[str, Any]:
        did = await self.lookup_did(identifier)
        current = await self.resolve_did(did)
        report = await self._inspect_did(did, current)
        if not report["issues"]:
            return {**report, "submitted": False}
        if not report["canRepair"] or not report["changes"]:
            raise KeymasterError(report.get("reason") or report["issues"][0]["message"])
        # Keep the inspected predecessor when signing the ordinary update.
        submitted = await self._update_from_document(did, report["changes"], current)
        if not submitted:
            raise KeymasterError("DID repair was not accepted.")
        return {**await self.check_did(did), "submitted": submitted}

    async def update_did(self, identifier: str, doc: dict[str, Any]) -> bool:
        did = await self.lookup_did(identifier)
        current = await self.resolve_did(did)
        return await self._update_from_document(did, doc, current)

    async def _update_from_document(self, did: str, doc: dict[str, Any], current: dict[str, Any]) -> bool:
        registry = current.get("didDocumentRegistration", {}).get("registry")
        block = await self.gatekeeper.get_block(registry) if registry else None
        payload = {
            "type": "update",
            "did": did,
            "previd": current.get("didDocumentMetadata", {}).get("versionId"),
            "doc": {k: v for k, v in doc.items() if k not in {"didDocumentMetadata", "didResolutionMetadata"}},
        }
        if block and block.get("hash"):
            payload["blockid"] = block["hash"]
        controller = current.get("didDocument", {}).get("id")
        if current.get("didDocumentRegistration", {}).get("type") == "asset":
            controller = current.get("didDocument", {}).get("controller")
        signed = await self._add_operation_proof(payload, controller)
        return await self.gatekeeper.update_did(signed)

    async def revoke_did(self, identifier: str) -> bool:
        did = await self.lookup_did(identifier)
        current = await self.resolve_did(did)
        registry = current.get("didDocumentRegistration", {}).get("registry")
        block = await self.gatekeeper.get_block(registry) if registry else None
        payload = {
            "type": "delete",
            "did": did,
            "previd": current.get("didDocumentMetadata", {}).get("versionId"),
        }
        if block and block.get("hash"):
            payload["blockid"] = block["hash"]
        controller = current.get("didDocument", {}).get("id")
        if current.get("didDocumentRegistration", {}).get("type") == "asset":
            controller = current.get("didDocument", {}).get("controller")
        signed = await self._add_operation_proof(payload, controller)
        ok = await self.gatekeeper.delete_did(signed)
        # Only an asset is owned. An agent may name itself as its controller.
        is_asset = current.get("didDocumentRegistration", {}).get("type") == "asset"
        if ok and is_asset and current.get("didDocument", {}).get("controller"):
            owner = current["didDocument"]["controller"]
            # On a chain registry the deletion takes effect once it is anchored.
            # The asset is remembered until then, for list_revocations.
            if registry and registry not in UNANCHORED_REGISTRIES:
                await self._add_to_revoking(did, owner)
            await self.remove_from_owned(did, owner)
        return ok

    async def _add_to_revoking(self, did: str, owner: str) -> None:
        async with self._lock:
            wallet = await self._load_stored_wallet()
            id_info = await self.fetch_id_info(owner, wallet)
            revoking = dict.fromkeys(id_info.get("revoking", []))
            revoking[did] = None
            id_info["revoking"] = list(revoking)
            await self._save_loaded_wallet(wallet, overwrite=True)

    async def list_revocations(self, owner: str | None = None) -> list[dict[str, Any]]:
        """The assets of an identity whose deletion a node has accepted and their
        chain registry has yet to anchor.

        An entry leaves the wallet's record, and is not returned, once its
        deletion is anchored on its registry: the resolved version names that
        registry as its chain and has the height and time of a block.
        ``confirmed`` is not that. An entry the node resolves as live lost its
        deletion to another change. It is returned once as ``displaced`` and
        leaves the record; if the identity still controls the asset, it goes
        back among the assets list_assets returns. An entry the node cannot
        resolve stays, as ``unresolved``.
        """
        id_info = await self.fetch_id_info(owner)
        revocations: list[dict[str, Any]] = []
        settled: list[str] = []
        restored: list[str] = []

        for did in list(id_info.get("revoking", [])):
            try:
                doc = await self.resolve_did(did)
            except Exception:
                revocations.append({"did": did, "status": "unresolved"})
                continue

            metadata = doc.get("didDocumentMetadata") or {}
            registry = (doc.get("didDocumentRegistration") or {}).get("registry")
            timestamp = metadata.get("timestamp")
            timestamp = timestamp if isinstance(timestamp, dict) else {}
            upper_bound = timestamp.get("upperBound")
            upper_bound = upper_bound if isinstance(upper_bound, dict) else {}
            height = upper_bound.get("height")
            entry = {"did": did, **({"registry": registry} if registry else {})}

            if not metadata.get("deactivated"):
                revocations.append({**entry, "status": "displaced"})
                settled.append(did)
                is_asset = (doc.get("didDocumentRegistration") or {}).get("type") == "asset"
                if is_asset and self.did_match((doc.get("didDocument") or {}).get("controller") or "", id_info["did"]):
                    restored.append(did)
            elif (
                registry
                and timestamp.get("chain") == registry
                and isinstance(height, int)
                and not isinstance(height, bool)
                and abs(height) <= MAX_SAFE_INTEGER
                and isinstance(upper_bound.get("timeISO"), str)
            ):
                settled.append(did)
            else:
                revocations.append({**entry, "status": "pending"})

        if settled:
            async with self._lock:
                wallet = await self._load_stored_wallet()
                info = await self.fetch_id_info(id_info["did"], wallet)
                # Back among the owned assets first, and only then out of
                # revoking, so a stop between the two leaves it in one.
                in_store = self._in_store(wallet)
                if in_store and restored:
                    await self._change_owned_entries(wallet, [{"identity": info["did"], "add": restored}])
                info["revoking"] = [did for did in info.get("revoking", []) if did not in settled]
                if not info["revoking"]:
                    del info["revoking"]
                if restored and not in_store:
                    info["owned"] = list(dict.fromkeys([*info.get("owned", []), *restored]))
                await self._save_loaded_wallet(wallet, overwrite=True)

        return revocations

    def _anchored_on(self, doc: dict[str, Any], registry: str) -> bool:
        return anchored_on(doc, registry)

    def _grant_actions(self, actions: Any, label: str) -> list[str]:
        """The actions a caller names for a grant: a list of at least one, none
        empty and none twice. What an action means is the app's."""
        if not is_name_list(actions):
            raise KeymasterError(f"Invalid parameter: {label}: a list of at least one action, each once, is needed")
        return actions

    def _grant_expiry(self, expires_at: Any, label: str) -> str:
        if not is_date_time(expires_at):
            raise KeymasterError(f"Invalid parameter: {label}: not a date-time such as 2027-01-31T00:00:00Z")
        return expires_at

    async def _read_grant_request(self, named: Any) -> tuple[str, str, str, dict[str, Any]]:
        """The DID, the app, the client and the request of a grant request,
        which is an asset the client created. Refuses one that cannot be read
        as that.

        Who asks is the request's controller, and only while the request is as
        it was created. An asset's owner can transfer it to any identity, which
        signs nothing, and can replace its contents first. The creation is
        signed by its controller and holds the contents that controller gave
        it, so a request that has had any version after its first does not say
        who asks for what it holds. Nothing in the data is read for who asks.
        """
        identifier = grant_request_id(named) if isinstance(named, str) else ""
        if not identifier:
            raise KeymasterError("Invalid parameter: request: a DID, an alias or an archon://auth link is needed")
        try:
            doc = await self.resolve_did(identifier)
        except KeymasterError:
            raise KeymasterError("Invalid parameter: request: not found") from None

        read = grant_request_of(doc)
        if "refused" in read:
            said = f"invalid ({read['fault']})" if read["refused"] == "invalid" else _REQUEST_REFUSALS[read["refused"]]
            raise KeymasterError(f"Invalid parameter: request: {said}")
        return read["did"], read["app"], read["client"], read["request"]

    async def create_grant(self, named: str, options: dict[str, Any] | None = None) -> str:
        """Creates the grant a grant request asks for, as an asset of the
        granting identity, and returns its DID.

        The request is named by its DID, by an alias for it, or by a link,
        ``archon://auth?grant=<did>``. The grant's data is one member, named
        for the app the request names: a request held as
        ``exampleGrantRequest`` makes a grant held as ``exampleGrant``.

        The grant has the request's ``v``, its ``client``, which is the
        identity that created the request, the DID of the ``request``, and the
        request's ``actions`` and ``expiresAt``, each when the request has it.
        ``options["actions"]`` narrows the actions the request lists, and
        ``options["expiresAt"]`` changes the expiry or, as ``None``, removes it.

        The grant is created on a registry the request lists and the node
        supports: ``options["registry"]``, or the first such in the request's
        order when none is named. Whether the grant is valid under the app's
        rules is for the app's verifier, which this does not consult.
        """
        options = options or {}
        request_did, app, client, request = await self._read_grant_request(named)
        actions = request.get("actions")
        if options.get("actions") is not None:
            chosen = self._grant_actions(options["actions"], "options.actions")
            offered = request.get("actions") or []
            if not all(action in offered for action in chosen):
                if offered:
                    raise KeymasterError(
                        f"Invalid parameter: options.actions: every action must be one of {', '.join(offered)}"
                    )
                raise KeymasterError("Invalid parameter: options.actions: the request lists no actions to choose from")
            actions = [action for action in offered if action in chosen]

        requested = options["expiresAt"] if "expiresAt" in options else request.get("expiresAt")
        expires_at = None if requested is None else self._grant_expiry(requested, "options.expiresAt")

        id_info = await self.fetch_id_info(options.get("controller"))
        grantor = await self.resolve_did(id_info["did"], {"confirm": True})
        if (grantor.get("didDocument") or {}).get("id") == client:
            raise KeymasterError(
                "Invalid parameter: request: the granting identity made the request, and cannot grant itself"
            )

        listed = request["registries"]
        supported = await self.list_registries()
        registry = options.get("registry")

        # create_asset puts a local identity's assets on `local` whatever
        # registry is asked for, so that is where its grant would be.
        if (grantor.get("didDocumentRegistration") or {}).get("registry") == "local":
            if "local" not in listed or (registry and registry != "local"):
                raise KeymasterError(
                    "Invalid parameter: options.controller: a local identity's grant is created on local,"
                    f" and the request lists {', '.join(listed)}"
                )
            registry = "local"

        if not registry:
            registry = next((name for name in listed if name in supported), None)
            if not registry:
                raise KeymasterError(
                    f"Invalid parameter: options.registry: the request lists {', '.join(listed)}"
                    " and this node supports none of them"
                )
        elif registry not in listed:
            raise KeymasterError(
                f"Invalid parameter: options.registry: the request lists {', '.join(listed)}, not {registry}"
            )
        elif registry not in supported:
            raise KeymasterError(f"Invalid parameter: options.registry: this node does not support {registry}")

        grant: dict[str, Any] = {}
        if "v" in request:
            # A whole number is written as one, as JSON.stringify writes it.
            version = request["v"]
            grant["v"] = int(version) if isinstance(version, float) and version.is_integer() else version
        grant["client"] = client
        grant["request"] = request_did
        if actions is not None:
            grant["actions"] = actions
        if expires_at is not None:
            grant["expiresAt"] = expires_at

        # The identity checked is named as the controller, so that it is the
        # one that owns and signs the grant whatever the current ID is by then.
        asset_options = {"registry": registry, "controller": id_info["did"]}
        if options.get("alias") is not None:
            asset_options["alias"] = options["alias"]
        return await self.create_asset({grant_member(app): grant}, asset_options)

    async def list_grants(self, owner: str | None = None) -> list[dict[str, Any]]:
        """The grants among the assets of an identity, each as its latest
        version states it, with the app it names.

        A grant whose deletion a node has accepted is not among them:
        list_revocations has it until the deletion is anchored. An asset the
        node cannot resolve is listed as ``unresolved``, since it may be a
        grant.

        The identity's revocations are read first. A revocation that another
        change displaced left the grant live, and reading them is what puts
        such an asset back among those list_assets returns: without it a grant
        the client can still act under would be missing here.
        """
        grants: list[dict[str, Any]] = []
        await self.list_revocations(owner)
        for did in await self.list_assets(owner):
            try:
                doc = await self.resolve_did(did)
            except Exception:
                grants.append({"did": did, "status": "unresolved"})
                continue

            held = grant_in(doc.get("didDocumentData"))
            metadata = doc.get("didDocumentMetadata") or {}
            if metadata.get("deactivated") or held is None:
                continue

            app, _, grant = held
            registry = (doc.get("didDocumentRegistration") or {}).get("registry") or ""
            try:
                sequence = int(metadata.get("versionSequence") or 1)
            except (TypeError, ValueError):
                sequence = 2
            entry = {
                "did": did,
                "status": "anchored" if self._anchored_on(doc, registry) else "pending",
                "app": app,
                "grant": grant,
            }
            if isinstance(grant.get("request"), str):
                entry["request"] = grant["request"]
            grants.append({**entry, "registry": registry, "created": sequence <= 1})
        return grants

    async def _own_grant(self, identifier: str) -> tuple[str, str, dict[str, Any], dict[str, Any]]:
        """A live asset of the current ID that holds a grant: its DID, the
        member of its data the grant is, the grant, and the version of the
        asset it was read from."""
        owner = await self.fetch_id_info()
        did = await self.lookup_did(identifier)
        doc = await self.resolve_did(did)
        held = grant_in(doc.get("didDocumentData"))
        if (
            (doc.get("didDocumentMetadata") or {}).get("deactivated")
            or (doc.get("didDocumentRegistration") or {}).get("type") != "asset"
            or held is None
        ):
            raise KeymasterError("Invalid parameter: id: not a grant")
        if not self.did_match((doc.get("didDocument") or {}).get("controller") or "", owner["did"]):
            raise KeymasterError("Invalid parameter: id: not a grant of the current ID")
        return did, held[1], held[2], doc

    async def update_grant(self, identifier: str, changes: dict[str, Any]) -> bool:
        """Changes the scope of a grant of the current ID in place.

        ``changes`` holds ``actions``, ``expiresAt`` or both. ``None`` removes
        the member, which an app reads as it reads a grant made without one.
        Nothing is written when the change leaves the grant as it is.

        The update states the asset's whole data with the grant replaced, and
        every other member of the grant and of the data as it was. merge_data
        is not used: it drops a member whose value is None, and an app may read
        any other change to a grant's asset as the end of the grant.

        The update is signed as the successor of the version the grant was
        read from. If the grant has changed since, the node refuses it: writing
        it would put back the scope that change took away.
        """
        if not isinstance(changes, dict) or ("actions" not in changes and "expiresAt" not in changes):
            raise KeymasterError("Invalid parameter: changes: actions or expiresAt is needed")

        did, member, grant, doc = await self._own_grant(identifier)
        updated = dict(grant)

        if "actions" in changes:
            updated.pop("actions", None)
            if changes["actions"] is not None:
                updated["actions"] = self._grant_actions(changes["actions"], "changes.actions")

        if "expiresAt" in changes:
            updated.pop("expiresAt", None)
            if changes["expiresAt"] is not None:
                updated["expiresAt"] = self._grant_expiry(changes["expiresAt"], "changes.expiresAt")

        if updated == grant:
            return True
        data = {**doc["didDocumentData"], member: updated}
        return await self._update_from_document(did, {"didDocumentData": data}, doc)

    async def revoke_grant(self, identifier: str) -> bool:
        """Revokes a grant of the current ID by deleting its asset.

        On a chain registry the deletion takes effect once it is anchored;
        list_revocations says whether it is.
        """
        did, _, _, _ = await self._own_grant(identifier)
        return await self.revoke_did(did)

    # A client's site ------------------------------------------------------

    @staticmethod
    def _with_site(did: str, services: list[Any], url: str | None) -> list[Any]:
        """The service entries of a document with its site entries replaced by
        one entry stating ``url``, or removed when ``url`` is None. The new
        entry takes the place of the first site entry, so that the order of
        the others is kept."""

        def is_site(service: Any) -> bool:
            return isinstance(service, dict) and is_site_service_id(service.get("id"), did)

        entry = [] if url is None else [{"id": f"{did}{SITE_FRAGMENT}", "type": SITE_SERVICE_TYPE, "serviceEndpoint": url}]
        first = next((index for index, service in enumerate(services) if is_site(service)), None)
        others = [service for service in services if not is_site(service)]
        if first is None:
            return [*others, *entry]
        return [*others[:first], *entry, *others[first:]]

    async def _write_site(self, url: str | None) -> bool:
        """Writes the current ID's service entries with its site set to
        ``url``, or removed. Nothing is written when the document already says
        that."""
        id_info = await self.fetch_id_info()
        doc = await self.resolve_did(id_info["did"])
        did_document = dict(doc.get("didDocument") or {})
        did = did_document.get("id") or id_info["did"]
        services = did_document.get("service")
        services = services if isinstance(services, list) else []
        updated = self._with_site(did, services, url)

        if updated == services:
            return True
        if updated:
            did_document["service"] = updated
        else:
            did_document.pop("service", None)
        return await self._update_from_document(id_info["did"], {"didDocument": did_document}, doc)

    async def publish_site(self, url: str) -> bool:
        """States the current ID's site: the public address at which it says
        it can be found, as the entry ``<did>#site`` of type ``Site`` among the
        services of its DID document. Every other service entry and every
        other part of the document is kept. Refuses an address that site_of
        would not return."""
        site = site_address(url)
        if site is None:
            raise KeymasterError(
                "Invalid parameter: url: an https address with a host name and no user name or password is needed"
            )
        return await self._write_site(site)

    async def unpublish_site(self) -> bool:
        """Removes the current ID's site entry from its DID document, and keeps
        everything else."""
        return await self._write_site(None)

    # Memeplex, in memeplex.py.

    async def memeplex_request_grant(self, name: str, options: dict[str, Any] | None = None) -> dict[str, Any]:
        return await self.memeplex.request_grant(name, options)

    async def memeplex_publish(self, fields: dict[str, Any], options: dict[str, Any] | None = None) -> str:
        return await self.memeplex.publish(fields, options)

    async def memeplex_edit(self, identifier: str, fields: dict[str, Any], options: dict[str, Any] | None = None) -> bool:
        return await self.memeplex.edit(identifier, fields, options)

    async def memeplex_withdraw(self, identifier: str, options: dict[str, Any] | None = None) -> bool:
        return await self.memeplex.withdraw(identifier, options)

    async def memeplex_hand_over(
        self, identifier: str, grant: str | None = None, options: dict[str, Any] | None = None,
    ) -> bool:
        return await self.memeplex.hand_over(identifier, grant, options)

    async def memeplex_continue(self, identifier: str, options: dict[str, Any] | None = None) -> str:
        return await self.memeplex.continue_object(identifier, options)

    async def memeplex_status(self, identifier: str) -> dict[str, Any] | None:
        return await self.memeplex.status(identifier)

    async def change_registry(self, identifier: str, registry: str) -> bool:
        if not isinstance(registry, str) or not registry:
            raise KeymasterError("Invalid parameter: registry")

        if registry not in await self.list_registries():
            raise KeymasterError(f"Registry not supported: {registry}")

        did = await self.lookup_did(identifier)
        current = await self.resolve_did(did)
        current_registration = current.get("didDocumentRegistration") or {}
        if registry == current_registration.get("registry"):
            return True

        return await self.update_did(
            did,
            {
                "didDocumentRegistration": {
                    **current_registration,
                    "registry": registry,
                }
            },
        )

    async def add_to_owned(self, did: str, owner: str | None = None) -> bool:
        """Writes one entry to the owned store, or for a version 2 wallet adds
        the DID to the identity's list."""
        async with self._lock:
            wallet = await self._load_stored_wallet()
            id_info = await self.fetch_id_info(owner, wallet)
            if self._in_store(wallet):
                await self._change_owned_entries(wallet, [{"identity": id_info["did"], "add": [did]}])
                return True
            id_info.setdefault("owned", [])
            if did not in id_info["owned"]:
                id_info["owned"].append(did)
            await self._save_loaded_wallet(wallet, overwrite=True)
        return True

    async def remove_from_owned(self, did: str, owner: str | None = None) -> bool:
        """Removes one entry from the owned store. For a version 2 wallet the
        entry a failed migration may have written is removed first, and then
        the wallet is saved without the DID: a stop between the two leaves the
        DID listed, so the removal has not taken effect, and one that completed
        is not undone by the next migration."""
        async with self._lock:
            wallet = await self._load_stored_wallet()
            try:
                id_info = await self.fetch_id_info(owner, wallet)
            except Exception:
                return False
            if self._in_store(wallet):
                removed = did in await self._owned_assets(wallet, id_info)
                await self._change_owned_entries(wallet, [{"identity": id_info["did"], "remove": [did]}])
                return removed
            await self._change_owned_entries(wallet, [{"identity": id_info["did"], "remove": [did]}])
            id_info.setdefault("owned", [])
            removed = did in id_info["owned"]
            id_info["owned"] = [item for item in id_info["owned"] if item != did]
            await self._save_loaded_wallet(wallet, overwrite=True)
        return removed

    async def add_to_held(self, did: str, identity: str | None = None) -> bool:
        async with self._lock:
            wallet = await self._load_stored_wallet()
            id_info = await self.fetch_id_info(identity, wallet)
            # dict.fromkeys keeps insertion order, as the TypeScript Set does;
            # a set would reorder held credentials per process.
            held = dict.fromkeys(id_info.get("held", []))
            held[did] = None
            id_info["held"] = list(held)
            await self._save_loaded_wallet(wallet, overwrite=True)
        return True

    async def remove_from_held(self, did: str) -> bool:
        changed = False
        async with self._lock:
            wallet = await self._load_stored_wallet()
            current = wallet.get("current")
            if not current:
                raise KeymasterError("No current ID")
            id_info = wallet["ids"][current]
            held = list(dict.fromkeys(id_info.get("held", [])))
            if did in held:
                held.remove(did)
                changed = True
                id_info["held"] = held
                await self._save_loaded_wallet(wallet, overwrite=True)
        return changed

    async def list_assets(self, owner: str | None = None) -> list[str]:
        """The identity's assets, sorted by DID."""
        wallet = await self._load_stored_wallet()
        id_info = await self.fetch_id_info(owner, wallet)
        return await self._owned_assets(wallet, id_info)

    async def create_asset(self, data: Any, options: dict[str, Any] | None = None) -> str:
        options = options or {}
        registry = options.get("registry", self.default_registry)
        controller = options.get("controller")
        valid_until = options.get("validUntil")
        alias = options.get("alias")
        # Before anything is created: an asset whose alias is refused is not made.
        # An alias that is given is checked, empty or not; None means no alias.
        if alias is not None:
            self.validate_alias(alias, await self._load_stored_wallet(), "alias")
        id_info = await self.fetch_id_info(controller)

        # Gatekeeper rejects an asset operation whose controller is registered `local` unless the
        # operation is `local` too, so a local agent's assets are downgraded to `local` rather
        # than submitted and refused. Resolve confirmed, as Gatekeeper does, so a pending
        # change-registry doesn't let a mismatch through.
        controller_doc = await self.resolve_did(id_info["did"], {"confirm": True})

        if (controller_doc.get("didDocumentRegistration") or {}).get("registry") == "local":
            registry = "local"

        block = await self.gatekeeper.get_block(registry)
        payload = {
            "type": "create",
            "created": __import__("datetime").datetime.utcnow().isoformat() + "Z",
            "registration": {"version": 1, "type": "asset", "registry": registry},
            "controller": id_info["did"],
            "data": data,
        }
        if valid_until:
            payload["registration"]["validUntil"] = valid_until
        if block and block.get("hash"):
            payload["blockid"] = block["hash"]
        signed = await self._add_operation_proof(payload, controller)
        did = await self.gatekeeper.create_did(signed)
        if not valid_until:
            await self.add_to_owned(did, controller)
        if alias is not None:
            await self.add_alias(alias, did)
        return did

    async def clone_asset(self, identifier: str, options: dict[str, Any] | None = None) -> str:
        asset_doc = await self.resolve_did(identifier)
        if asset_doc.get("didDocumentRegistration", {}).get("type") != "asset":
            raise KeymasterError("Invalid parameter: id")

        asset_data = asset_doc.get("didDocumentData") or {}
        if not isinstance(asset_data, dict):
            raise KeymasterError("Invalid parameter: id")

        clone_data = {**asset_data, "cloned": asset_doc.get("didDocument", {}).get("id")}
        return await self.create_asset(clone_data, options or {})

    @staticmethod
    def _asset_data(doc: dict[str, Any]) -> Any:
        # Matches TypeScript assetData: only a live, controlled asset has data.
        if (
            not (doc.get("didDocument") or {}).get("controller")
            or not doc.get("didDocumentData")
            or (doc.get("didDocumentMetadata") or {}).get("deactivated")
        ):
            return {}
        return doc["didDocumentData"]

    async def resolve_asset(self, did: str, options: dict[str, Any] | None = None) -> Any:
        doc = await self.resolve_did(did, options)
        if doc.get("didDocumentMetadata", {}).get("deactivated"):
            return {}
        return doc.get("didDocumentData") or {}

    async def merge_data(self, did: str, data: dict[str, Any]) -> bool:
        current = await self.resolve_asset(did)
        updated = {**current, **data}
        updated = {key: value for key, value in updated.items() if value is not None}
        return await self.update_did(did, {"didDocumentData": updated})

    async def transfer_asset(self, identifier: str, controller: str) -> bool:
        asset_doc = await self.resolve_did(identifier)
        if asset_doc.get("didDocumentRegistration", {}).get("type") != "asset":
            raise KeymasterError("Invalid parameter: id")

        current_controller = asset_doc.get("didDocument", {}).get("controller")
        if current_controller == controller:
            return True

        agent_doc = await self.resolve_did(controller)
        if agent_doc.get("didDocumentRegistration", {}).get("type") != "agent":
            raise KeymasterError("Invalid parameter: controller")

        asset_did = asset_doc.get("didDocument", {}).get("id")
        updated_did_document = {
            **(asset_doc.get("didDocument") or {}),
            "controller": agent_doc.get("didDocument", {}).get("id"),
        }

        ok = await self.update_did(identifier, {"didDocument": updated_did_document})
        if ok and asset_did and current_controller:
            await self.remove_from_owned(asset_did, current_controller)
            # As in create_asset, an asset with validUntil is not kept in owned.
            if not asset_doc.get("didDocumentRegistration", {}).get("validUntil"):
                try:
                    await self.add_to_owned(asset_did, controller)
                except Exception:
                    pass
        return ok

    async def test_agent(self, identifier: str) -> bool:
        try:
            doc = await self.resolve_did(identifier)
            return doc.get("didDocumentRegistration", {}).get("type") == "agent"
        except Exception:
            return False

    async def _wallet_did_state(self, did: str) -> str:
        # A wallet entry is removed only when its DID resolves as deactivated.
        # A DID that does not resolve may only be unknown to this node for now
        # (the Gatekeeper is down or has not synced), so it is reported and kept.
        try:
            doc = await self.resolve_did(did)
        except Exception:
            return "unresolved"
        if (doc.get("didResolutionMetadata") or {}).get("error"):
            return "unresolved"
        if (doc.get("didDocumentMetadata") or {}).get("deactivated"):
            return "deactivated"
        return "active"

    async def _owned_did_state(self, did: str, controller: str) -> str:
        # The state of a DID in an identity's owned list. Besides the states of
        # _wallet_did_state, "elsewhere" is an asset now controlled by another DID.
        try:
            doc = await self.resolve_did(did)
        except Exception:
            return "unresolved"
        if (doc.get("didResolutionMetadata") or {}).get("error"):
            return "unresolved"
        # An asset with validUntil is deleted when it expires, and a wallet
        # keeps neither in its owned list.
        if (doc.get("didDocumentMetadata") or {}).get("deactivated") or (
            doc.get("didDocumentRegistration") or {}
        ).get("validUntil"):
            return "deactivated"
        if (doc.get("didDocument") or {}).get("controller") != controller:
            return "elsewhere"
        return "active"

    async def check_wallet(self) -> dict[str, Any]:
        wallet = await self._load_stored_wallet()
        counts: dict[str, Any] = {"checked": 0, "unresolved": 0, "deleted": 0, "ownedElsewhere": 0, "ownedMissing": 0}
        owned_unchecked: list[str] = []
        # Reading the wallet's keys fails for a key problem, which is raised.
        # Resolving the seed bank fails only because the Gatekeeper cannot
        # answer, so the seed bank is then counted as one unresolved DID.
        keypair = await self.hd_key_pair()
        seed_bank_did = None
        try:
            seed_bank = await self.resolve_seed_bank()
            seed_bank_ok = not (seed_bank.get("didResolutionMetadata") or {}).get("error")
            if seed_bank_ok:
                seed_bank_did = (seed_bank.get("didDocument") or {}).get("id")
        except Exception:
            seed_bank_ok = False
        if not seed_bank_ok:
            counts["unresolved"] += 1
            counts["checked"] += 1

        async def count(did: str) -> str:
            state = await self._wallet_did_state(did)
            if state == "deactivated":
                counts["deleted"] += 1
            elif state == "unresolved":
                counts["unresolved"] += 1
            counts["checked"] += 1
            return state

        # Identities that fix_wallet removes, which get no assets added.
        removed_ids: set[str] = set()
        for info in wallet["ids"].values():
            if fix_removes_id(info, await count(info["did"])):
                removed_ids.add(info["did"])

        for id_info in wallet["ids"].values():
            owned = await self._owned_assets(wallet, id_info)

            # Assets the controller index lists that the identity's list lacks,
            # which fix_wallet adds. One whose deletion waits to be anchored has
            # left the list but is still in the index.
            if id_info["did"] not in removed_ids:
                try:
                    listed = {*owned, *(id_info.get("revoking") or [])}
                    for did in dict.fromkeys(await read_controller_index(self.gatekeeper, id_info["did"])):
                        if did not in listed:
                            counts["ownedMissing"] += 1
                except Exception:
                    owned_unchecked.append(id_info["did"])

            for did in owned:
                state = await self._owned_did_state(did, id_info["did"])
                if state == "deactivated":
                    counts["deleted"] += 1
                elif state == "unresolved":
                    counts["unresolved"] += 1
                elif state == "elsewhere":
                    counts["ownedElsewhere"] += 1
                counts["checked"] += 1
            for did in id_info.get("held", []):
                await count(did)

        for did in wallet.get("aliases", {}).values():
            await count(did)

        # A DID of the same length stands in for the seed bank's when it did not resolve.
        first = next(iter(wallet["ids"].values()), None)
        controller = seed_bank_did or (first["did"] if first else "did:cid:" + "x" * 59)
        payload = encrypt_message(keypair["publicJwk"], json.dumps(wallet_for_backup(wallet), separators=(",", ":")))
        counts["ownedUnchecked"] = owned_unchecked
        counts["ownedIncomplete"] = list(wallet.get("ownedIncomplete") or [])
        counts["ownedStoreIncomplete"] = await self._owned_store_incomplete(wallet)
        if self._owned_migration_error is not None:
            counts["ownedMigrationError"] = self._owned_migration_error
        counts["backupSize"] = backup_operation_size(payload, controller, self.default_registry)
        counts["backupLimit"] = BACKUP_LIMIT
        return counts

    async def fix_wallet(self) -> dict[str, Any]:
        ids_kept: list[str] = []
        removed = {"ids": 0, "owned": 0, "held": 0, "aliases": 0}
        unresolved = {"ids": 0, "owned": 0, "held": 0, "aliases": 0}
        owned_elsewhere = 0
        owned_added = 0
        owned_incomplete: list[str] = []
        async with self._lock:
            wallet = await self._load_stored_wallet()
            in_store = self._in_store(wallet)
            # Identities removed, whose entries go once the wallet is saved.
            removed_ids: list[str] = []
            # Entry changes, written after the wallet is saved.
            changes: list[dict[str, Any]] = []
            all_read = True
            for name in list(wallet["ids"].keys()):
                state = await self._wallet_did_state(wallet["ids"][name]["did"])
                if state == "unresolved":
                    unresolved["ids"] += 1
                elif state == "deactivated":
                    if not fix_removes_id(wallet["ids"][name], state):
                        ids_kept.append(name)
                        continue
                    removed_ids.append(wallet["ids"][name]["did"])
                    del wallet["ids"][name]
                    removed["ids"] += 1

            # DIDs of the identities whose controller index was read in full.
            index_read: set[str] = set()

            for id_info in wallet["ids"].values():
                # Read once per identity per run. A failure is reported, and
                # the next run tries again.
                try:
                    indexed: list[str] | None = await read_controller_index(self.gatekeeper, id_info["did"])
                    index_read.add(id_info["did"])
                except Exception:
                    indexed = None
                    owned_incomplete.append(id_info["did"])
                    all_read = False

                items = await self._owned_assets(wallet, id_info) if in_store else list(id_info.get("owned", []))
                kept = []
                # Removed here, so not added back from the index.
                rejected: set[str] = set()
                for did in items:
                    state = await self._owned_did_state(did, id_info["did"])
                    if state == "deactivated":
                        removed["owned"] += 1
                        rejected.add(did)
                        continue
                    if state == "elsewhere":
                        removed["owned"] += 1
                        owned_elsewhere += 1
                        rejected.add(did)
                        continue
                    if state == "unresolved":
                        unresolved["owned"] += 1
                    kept.append(did)

                added: list[str] = []
                if indexed is not None:
                    # An asset whose deletion waits to be anchored is still
                    # listed by the index, but has already left owned.
                    present = set(kept)
                    revoking = set(id_info.get("revoking") or [])
                    for did in indexed:
                        if did not in present and did not in revoking and did not in rejected:
                            added.append(did)
                            present.add(did)
                            owned_added += 1

                if in_store:
                    changes.append({"identity": id_info["did"], "add": added, "remove": sorted(rejected)})
                else:
                    # A removal also takes out any entry a failed migration
                    # wrote, before the wallet is saved without the DID.
                    await self._change_owned_entries(wallet, [{"identity": id_info["did"], "remove": sorted(rejected)}])
                    if "owned" in id_info or added:
                        id_info["owned"] = [*kept, *added]

                items = list(id_info.get("held", []))
                kept = []
                for did in items:
                    state = await self._wallet_did_state(did)
                    if state == "deactivated":
                        removed["held"] += 1
                        continue
                    if state == "unresolved":
                        unresolved["held"] += 1
                    kept.append(did)
                if items:
                    id_info["held"] = kept

            for alias, did in list(wallet.get("aliases", {}).items()):
                state = await self._wallet_did_state(did)
                if state == "deactivated":
                    del wallet["aliases"][alias]
                    removed["aliases"] += 1
                elif state == "unresolved":
                    unresolved["aliases"] += 1

            if "ownedIncomplete" in wallet:
                dids = {info["did"] for info in wallet["ids"].values()}
                left = [did for did in wallet["ownedIncomplete"] if did in dids and did not in index_read]
                if left:
                    wallet["ownedIncomplete"] = left
                else:
                    del wallet["ownedIncomplete"]

            await self._save_loaded_wallet(wallet, overwrite=True)

            store = self._owned_store()
            if store is not None:
                keys = await self._owned_keys_for(wallet)
                # Saved without these identities first, so a stop between the
                # two writes leaves entries that the next load removes.
                for did in removed_ids:
                    store.remove_owned_prefix(owned_prefix(keys, did))
                await self._change_owned_entries(wallet, changes)
                # Every identity's index was read and added, which is what a
                # rebuild of the store does.
                if in_store and all_read:
                    store.set_owned_state({"fingerprint": keys.fingerprint, "complete": True})
        return {
            "idsRemoved": removed["ids"],
            "ownedRemoved": removed["owned"],
            "heldRemoved": removed["held"],
            "aliasesRemoved": removed["aliases"],
            "idsUnresolved": unresolved["ids"],
            "ownedUnresolved": unresolved["owned"],
            "heldUnresolved": unresolved["held"],
            "aliasesUnresolved": unresolved["aliases"],
            "ownedElsewhere": owned_elsewhere,
            "ownedAdded": owned_added,
            **({"idsKept": ids_kept} if ids_kept else {}),
            **({"ownedIncomplete": owned_incomplete} if owned_incomplete else {}),
        }

    async def resolve_seed_bank(self) -> dict[str, Any]:
        keypair = await self.hd_key_pair()
        operation = {
            "type": "create",
            "created": "1970-01-01T00:00:00.000Z",
            "registration": {"version": 1, "type": "agent", "registry": self.default_registry},
            "publicJwk": keypair["publicJwk"],
        }
        signature_hex = sign_hash(hash_json(operation), keypair["privateJwk"])
        signed = {
            **operation,
            "proof": {
                "type": "EcdsaSecp256k1Signature2019",
                "created": "1970-01-01T00:00:00.000Z",
                "verificationMethod": "#key-1",
                "proofPurpose": "authentication",
                "proofValue": b64url(bytes.fromhex(signature_hex)),
            },
        }
        did = await self.gatekeeper.create_did(signed)
        return await self.gatekeeper.resolve_did(did)

    async def update_seed_bank(self, doc: dict[str, Any]) -> bool:
        keypair = await self.hd_key_pair()
        did = doc.get("didDocument", {}).get("id")
        if not did:
            raise KeymasterError("Invalid parameter: seed bank missing DID")
        current = await self.gatekeeper.resolve_did(did)
        payload = {
            "type": "update",
            "did": did,
            "previd": current.get("didDocumentMetadata", {}).get("versionId"),
            "doc": doc,
        }
        signed = {
            **payload,
            "proof": self._operation_proof(
                payload, {"verificationMethod": f"{did}#key-1", "keypair": keypair}
            ),
        }
        return await self.gatekeeper.update_did(signed)

    async def backup_wallet(self, registry: str | None = None, wallet: dict[str, Any] | None = None) -> str:
        if wallet is None:
            wallet = await self._load_stored_wallet()
        registry = registry or self.default_registry
        keypair = await self.hd_key_pair(wallet)
        seed_bank = await self.resolve_seed_bank()
        controller = seed_bank.get("didDocument", {}).get("id")
        # owned is left out of a copy; the wallet itself is not changed.
        copy = wallet_for_backup(wallet)
        backup = encrypt_message(keypair["publicJwk"], json.dumps(copy, separators=(",", ":")))
        operation = {
            "type": "create",
            "created": __import__("datetime").datetime.utcnow().isoformat() + "Z",
            "registration": {"version": 1, "type": "asset", "registry": registry},
            "controller": controller,
            "data": {BACKUP_FIELD: backup},
        }
        signed = {
            **operation,
            "proof": self._operation_proof(
                operation,
                {
                    "verificationMethod": f"{controller}#key-1",
                    "keypair": keypair,
                },
            ),
        }
        size = len(json.dumps(signed, separators=(",", ":")))
        if size > BACKUP_LIMIT:
            raise KeymasterError(
                f"Wallet backup is {size} bytes, over the {BACKUP_LIMIT}-byte limit; "
                f"its largest field is {largest_wallet_field(copy)}"
            )
        backup_did = await self.gatekeeper.create_did(signed)
        data = seed_bank.get("didDocumentData") or {}
        if isinstance(data, dict):
            data["wallet"] = backup_did
            seed_bank["didDocumentData"] = data
            await self.update_seed_bank(seed_bank)
        return backup_did

    async def recover_wallet(self, did: str | None = None) -> dict[str, Any]:
        # A failed recovery raises: on a new device the current wallet is empty,
        # and returning it would look like the recovery of a wallet with nothing
        # in it. The errors of reading the node are passed on as they are.
        await self._load_stored_wallet()
        if not did:
            seed_bank = await self.resolve_seed_bank()
            did = (seed_bank.get("didDocumentData") or {}).get("wallet")
            if not did:
                raise KeymasterError("Invalid parameter: no wallet backup found")

        keypair = await self.hd_key_pair()
        data = await self.resolve_asset(did)
        found = backup_in(data) if data else None
        if found is None:
            raise KeymasterError("Invalid parameter: not a wallet backup")

        try:
            wallet = json.loads(decrypt_message(keypair["privateJwk"], found[0]))
        except Exception as exc:
            raise KeymasterError("Invalid parameter: wallet backup cannot be decrypted") from exc

        async with self._lock:
            before = await self._load_stored_wallet()
            in_store = self._in_store(before)
            previous = deepcopy(before)
            if isinstance(wallet, dict) and wallet.get("seed", {}).get("mnemonicEnc"):
                mnemonic = await self.decrypt_mnemonic()
                wallet["seed"]["mnemonicEnc"] = encrypt_with_passphrase(mnemonic, self.passphrase)

            upgraded = self._upgrade_wallet(wallet)
            # The recovered wallet keeps its lists where the current one does.
            upgraded["version"] = 3 if in_store else 2
            targets, entries, was_complete = await self._start_owned_rebuild(
                upgraded, list(upgraded["ids"].values()), previous, before if in_store else None,
            )
            await self._save_loaded_wallet(upgraded, overwrite=True)
            await self._write_restored_entries(entries)

        # The wallet is restored. Rebuilding owned records what it could not
        # read in ownedIncomplete instead of failing the recovery, and an
        # identity whose key cannot be found keeps the index it had.
        await self._finish_owned_rebuild(targets, was_complete)
        await self._catch_up_key_indexes()
        return await self.load_wallet()

    async def _start_owned_rebuild(
        self,
        wallet: dict[str, Any],
        restored: list[dict[str, Any]],
        previous: dict[str, Any],
        stored: dict[str, Any] | None = None,
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]], bool]:
        """The first half of rebuilding owned for restored identities, run in
        the change that restores them. Until the rebuild finishes, each identity
        lists every DID of its sources and is listed in ownedIncomplete, so
        nothing is lost if it never does.

        With ``stored``, the wallet before the restore, the lists are in the
        owned store: an identity's current list is its entries, and a restored
        list is taken out of the wallet and returned, for
        _write_restored_entries to add once the wallet is saved. The store is
        then marked incomplete before the wallet is saved, and complete again
        once the restored lists are written and the indexes read, so a stop in
        between leaves a store that the next load rebuilds. Also returns
        whether the store held every list before the restore."""
        targets = []
        entries = []
        incomplete = list(wallet.get("ownedIncomplete") or [])
        was_complete = False
        store = self._owned_store()
        if stored is not None and store is not None:
            keys = await self._owned_keys_for(stored)
            state = store.get_owned_state()
            was_complete = bool(state and state.get("complete") and state.get("fingerprint") == keys.fingerprint)
            store.set_owned_state({"fingerprint": keys.fingerprint, "complete": False})
        for id_info in restored:
            current = next(
                (info for info in (previous.get("ids") or {}).values() if self.did_match(info["did"], id_info["did"])),
                None,
            )
            if stored is not None:
                current_list = await self._owned_assets(stored, {**id_info, "did": (current or id_info)["did"]})
            else:
                current_list = list((current or {}).get("owned") or [])
            lists = [current_list, list(id_info.get("owned") or [])]
            provisional = list(dict.fromkeys(did for items in lists for did in items))
            if stored is not None:
                entries.append({"identity": id_info["did"], "add": list(id_info.get("owned") or [])})
                id_info.pop("owned", None)
            # Deletions started since the backup are still waiting, and the
            # index still lists those assets.
            revoking = list(dict.fromkeys([*(id_info.get("revoking") or []), *((current or {}).get("revoking") or [])]))
            if revoking:
                id_info["revoking"] = revoking
            if stored is None:
                if provisional:
                    id_info["owned"] = provisional
                else:
                    id_info.pop("owned", None)
            if id_info["did"] not in incomplete:
                incomplete.append(id_info["did"])
            targets.append({"did": id_info["did"], "lists": lists, "provisional": provisional})
        if incomplete:
            wallet["ownedIncomplete"] = incomplete
        return targets, entries, was_complete

    async def _write_restored_entries(self, entries: list[dict[str, Any]]) -> None:
        """After a restore has been saved: removes the entries of identities
        the restored wallet does not have, and adds the restored lists, so the
        store holds every source until the rebuild finishes."""
        wallet = await self._load_stored_wallet()
        if not self._in_store(wallet):
            return
        await self._drop_stray_owned(wallet, await self._owned_keys_for(wallet))
        await self._change_owned_entries(wallet, entries)

    async def _finish_owned_rebuild(self, targets: list[dict[str, Any]], was_complete: bool = False) -> None:
        """The second half: read the controller index for each identity, check
        the other sources against the node, and store the rebuilt lists."""
        rebuilt: dict[str, tuple[list[str] | None, dict[str, Any]]] = {}
        for target in targets:
            try:
                index: list[str] | None = await read_controller_index(self.gatekeeper, target["did"])
            except Exception:
                index = None
            indexed = set(index or [])
            documents: dict[str, Any] = {}
            for did in target["provisional"]:
                if did in indexed:
                    continue
                try:
                    documents[did] = await self.resolve_did(did)
                except Exception:
                    documents[did] = None
            rebuilt[target["did"]] = (index, documents)

        async with self._lock:
            wallet = deepcopy(await self._load_stored_wallet())
            in_store = self._in_store(wallet)
            changes: list[dict[str, Any]] = []
            all_read = True
            incomplete = list(wallet.get("ownedIncomplete") or [])
            for target in targets:
                id_info = next((info for info in wallet["ids"].values() if info["did"] == target["did"]), None)
                found = rebuilt.get(target["did"])
                if id_info is None or found is None:
                    continue
                index, documents = found
                # Assets added to the identity while the rebuild ran are kept.
                provisional = set(target["provisional"])
                listed = await self._owned_assets(wallet, id_info) if in_store else list(id_info.get("owned") or [])
                added = [did for did in listed if did not in provisional]
                owned = rebuild_owned(
                    id_info["did"], index, [*target["lists"], added], documents, id_info.get("revoking"),
                )
                if in_store:
                    kept = set(owned)
                    present = set(listed)
                    changes.append({
                        "identity": id_info["did"],
                        "add": [did for did in owned if did not in present],
                        "remove": [did for did in listed if did not in kept],
                    })
                elif owned:
                    id_info["owned"] = owned
                else:
                    id_info.pop("owned", None)
                if index is not None:
                    if id_info["did"] in incomplete:
                        incomplete.remove(id_info["did"])
                else:
                    all_read = False
            if incomplete:
                wallet["ownedIncomplete"] = incomplete
            else:
                wallet.pop("ownedIncomplete", None)
            await self._save_loaded_wallet(wallet, overwrite=True)

            if in_store:
                await self._change_owned_entries(wallet, changes)
                # The store holds every list once each restored identity's index
                # was read, and every other identity's list was complete before.
                # A list the index could not be read for is incomplete, and so
                # is the store; fix_wallet or the next load rebuilds it.
                restored = {target["did"] for target in targets}
                covered = all(info["did"] in restored for info in wallet["ids"].values())
                keys = await self._owned_keys_for(wallet)
                store = self._owned_store()
                state = store.get_owned_state()
                if (state and state.get("fingerprint") == keys.fingerprint) or not all_read:
                    store.set_owned_state({
                        "fingerprint": keys.fingerprint,
                        "complete": all_read and (was_complete or covered),
                    })

    async def backup_id(self, identifier: str | None = None) -> bool:
        wallet = await self._load_stored_wallet()
        name = identifier or wallet.get("current")
        if not name:
            raise KeymasterError("Invalid parameter: no current ID")
        id_info = await self.fetch_id_info(name, wallet)
        keypair = await self.hd_key_pair(wallet)
        # fetch_id_info returns the cached IDInfo, so owned is left out of a copy.
        data = id_for_backup(name, id_info)
        backup = encrypt_message(keypair["publicJwk"], json.dumps(data, separators=(",", ":")))
        doc = await self.resolve_did(id_info["did"])
        registry = doc.get("didDocumentRegistration", {}).get("registry")
        if not registry:
            raise KeymasterError("no registry found for agent DID")
        size = backup_operation_size(backup, id_info["did"], registry, "x" * 64)
        if size > BACKUP_LIMIT:
            raise KeymasterError(
                f"Backup of {name} is {size} bytes, over the {BACKUP_LIMIT}-byte limit; "
                f"its largest field is {largest_id_field(data['id'])}"
            )
        backup_store_did = await self.create_asset({BACKUP_FIELD: backup}, {"registry": registry, "controller": name})
        current_data = doc.get("didDocumentData") or {}
        updated_data = {**current_data, "backupStore": backup_store_did}
        return await self.update_did(name, {"didDocumentData": updated_data})

    async def recover_id(self, did: str) -> str:
        keypair = await self.hd_key_pair()
        doc = await self.resolve_did(did)
        backup_store_did = (doc.get("didDocumentData") or {}).get("backupStore")
        if not backup_store_did:
            raise KeymasterError("backup not found in backupStore")
        found = backup_in(await self.resolve_asset(backup_store_did))
        if found is None:
            raise KeymasterError("backup not found in backupStore")
        data = json.loads(decrypt_message(keypair["privateJwk"], found[0]))
        async with self._lock:
            wallet = await self._load_stored_wallet()
            if data["name"] in wallet["ids"]:
                raise KeymasterError(f"{data['name']} already exists in wallet")
            in_store = self._in_store(wallet)
            previous = deepcopy(wallet)
            wallet["ids"][data["name"]] = data["id"]
            wallet["current"] = data["name"]
            wallet["counter"] += 1
            targets, entries, was_complete = await self._start_owned_rebuild(
                wallet, [data["id"]], previous, previous if in_store else None,
            )
            await self._save_loaded_wallet(wallet, overwrite=True)
            await self._write_restored_entries(entries)
        # The identity is restored. Rebuilding owned records what it could not
        # read in ownedIncomplete instead of failing the recovery.
        await self._finish_owned_rebuild(targets, was_complete)
        await self._catch_up_key_indexes([data["id"]["did"]])
        return data["name"]

    async def rotate_keys(self) -> bool:
        async with self._lock:
            wallet = await self._load_stored_wallet()
            current_name = wallet.get("current")
            if not current_name:
                raise KeymasterError("No current ID")
            id_info = wallet["ids"][current_name]
            doc = await self.resolve_did(id_info["did"])
            # The next key after the one the document names, which can be past
            # the stored index in a wallet restored from an older backup.
            # A key the wallet cannot find may be past the search, and the
            # next index could then be one already published.
            current = id_info.get("index", 0)
            try:
                public_key = await self.get_public_key_jwk(doc)
            except KeymasterError:
                # A document without a usable key keeps the stored index.
                public_key = None
            if public_key is not None:
                found = await self._find_key(id_info, public_key, wallet)
                if found is None:
                    raise KeymasterError("Cannot rotate keys: the wallet cannot derive the current key")
                current = max(current, found[0])
            next_index = current + 1
            keypair = await self.derive_key_pair(id_info["account"], next_index, wallet)
            did_document = doc.get("didDocument") or {}
            verification_methods = did_document.get("verificationMethod") or []
            if not verification_methods:
                raise KeymasterError("DID Document missing verificationMethod")
            rotated = verification_methods[0]
            rotated_target = _absolute_key_id(rotated.get("id"), id_info["did"])
            rotated_id = f"#key-{next_index + 1}"
            updated_method = {**rotated, "id": rotated_id, "publicKeyJwk": keypair["publicJwk"]}

            # Replace the rotated key in place and leave every other method
            # alone: other keys are published beside the identity one,
            # publish_didcomm's `#key-agreement-1` among them, and every
            # relationship that names the rotated key has to name the new one.
            def is_rotated(ref: Any) -> bool:
                return bool(rotated_target) and _absolute_key_id(ref, id_info["did"]) == rotated_target

            def retitle(refs: Any) -> list[Any]:
                return [rotated_id if is_rotated(ref) else ref for ref in (refs or [])]

            updated_doc = {
                **did_document,
                "verificationMethod": [
                    updated_method if is_rotated(vm.get("id")) else vm for vm in verification_methods
                ],
            }
            for relationship in ("authentication", "assertionMethod", "capabilityInvocation"):
                if relationship in did_document:
                    updated_doc[relationship] = retitle(did_document[relationship])
            ok = await self.update_did(id_info["did"], {"didDocument": updated_doc})
            if ok:
                id_info["index"] = next_index
                await self._save_loaded_wallet(wallet, overwrite=True)
            return ok

    async def get_public_key_jwk(self, doc: dict[str, Any]) -> dict[str, str]:
        if "didDocument" not in doc:
            raise KeymasterError("Missing didDocument.")
        methods = doc.get("didDocument", {}).get("verificationMethod") or []
        if not methods:
            raise KeymasterError("The DID document does not contain any verification methods.")
        if not methods[0].get("publicKeyJwk"):
            raise KeymasterError("The publicKeyJwk is missing in the first verification method.")
        if methods[0]["publicKeyJwk"].get("kty") != "EC":
            raise KeymasterError("The first verification method is not a secp256k1 key.")
        return methods[0]["publicKeyJwk"]

    async def encrypt_message(self, message: str, receiver: str, options: dict[str, Any] | None = None) -> str:
        options = options or {}
        encrypt_for_sender = options.get("encryptForSender", True)
        include_hash = options.get("includeHash", False)
        # The sender is the identity that will control the asset.
        sender_keypair = await self.fetch_key_pair(options.get("controller"))
        if not sender_keypair:
            raise KeymasterError("No valid sender keypair")
        receiver_doc = await self.resolve_did(receiver, {"confirm": "true"})
        receiver_public_jwk = await self.get_public_key_jwk(receiver_doc)
        encrypted = {
            "cipher_hash": __import__("hashlib").sha256(message.encode("utf-8")).hexdigest() if include_hash else None,
            "cipher_sender": encrypt_message(sender_keypair["publicJwk"], message) if encrypt_for_sender else None,
            "cipher_receiver": encrypt_message(receiver_public_jwk, message),
        }
        return await self.create_asset({"encrypted": encrypted}, options)

    async def decrypt_message(self, did: str, identity: str | None = None) -> str:
        return await self._decrypt_resolved_message(await self.resolve_did(did), identity)

    # Decrypts as the identity named, or the current identity.
    async def _decrypt_resolved_message(self, msg_doc: dict[str, Any], identity: str | None = None) -> str:
        wallet = await self._load_stored_wallet()
        id_info = await self.fetch_id_info(identity)
        encrypted = (msg_doc.get("didDocumentData") or {}).get("encrypted") or (msg_doc.get("didDocumentData") or {})
        if not encrypted or "cipher_receiver" not in encrypted:
            raise KeymasterError("Invalid parameter: did not encrypted")
        sender = encrypted.get("sender") or msg_doc.get("didDocument", {}).get("controller")
        created = encrypted.get("created") or msg_doc.get("didDocumentMetadata", {}).get("created")
        if not sender:
            raise KeymasterError("Sender DID could not be determined from message or DID document")
        sender_doc = await self.resolve_did(sender, {"confirm": "true", "versionTime": created} if created else {"confirm": "true"})
        sender_public_jwk = await self.get_public_key_jwk(sender_doc)
        ciphertext = encrypted.get("cipher_sender") if sender == id_info["did"] and encrypted.get("cipher_sender") else encrypted.get("cipher_receiver")
        if not isinstance(ciphertext, str) or not ciphertext:
            raise KeymasterError("Encrypted payload is missing ciphertext")
        root = await self._root_node(wallet)
        for index in _key_indexes(id_info.get("index", 0), self._keys_ahead.get(id_info["did"])):
            path = f"m/44'/0'/{id_info['account']}'/0/{index}"
            keypair = private_key_to_jwk_pair(derive_private_key_bytes(root, path))
            try:
                _ = sender_public_jwk
                return decrypt_message(keypair["privateJwk"], ciphertext)
            except Exception:
                continue
        raise KeymasterError("ID can't decrypt ciphertext")

    async def encrypt_json(self, value: Any, receiver: str, options: dict[str, Any] | None = None) -> str:
        return await self.encrypt_message(json.dumps(value, separators=(",", ":")), receiver, options or {})

    async def decrypt_json(self, did: str, identity: str | None = None) -> Any:
        return json.loads(await self.decrypt_message(did, identity))

    async def _decrypt_resolved_json(self, msg_doc: dict[str, Any], identity: str | None = None) -> Any:
        return json.loads(await self._decrypt_resolved_message(msg_doc, identity))

    async def create_schema(self, schema: Any | None = None, options: dict[str, Any] | None = None) -> str:
        schema = DEFAULT_SCHEMA if schema is None else schema
        if not self.validate_schema(schema):
            raise KeymasterError("Invalid parameter: schema")
        return await self.create_asset({"schema": schema}, options or {})

    def validate_schema(self, schema: Any) -> bool:
        try:
            self.generate_schema_template(schema)
            return True
        except Exception:
            return False

    def generate_schema_template(self, schema: Any) -> dict[str, Any]:
        if not isinstance(schema, dict) or "$schema" not in schema or "properties" not in schema:
            raise KeymasterError("Invalid parameter: schema")
        return {key: "TBD" for key in schema["properties"].keys()}

    async def get_schema(self, identifier: str) -> Any:
        asset = await self.resolve_asset(identifier)
        if asset.get("properties"):
            return asset
        return asset.get("schema")

    async def set_schema(self, identifier: str, schema: Any) -> bool:
        if not self.validate_schema(schema):
            raise KeymasterError("Invalid parameter: schema")
        return await self.merge_data(identifier, {"schema": schema})

    async def test_schema(self, identifier: str) -> bool:
        try:
            schema = await self.get_schema(identifier)
            return bool(schema) and self.validate_schema(schema)
        except Exception:
            return False

    async def list_schemas(self, owner: str | None = None) -> list[str]:
        schemas = []
        for did in await self.list_assets(owner):
            if await self.test_schema(did):
                schemas.append(did)
        return schemas

    async def create_template(self, schema_id: str) -> dict[str, Any]:
        if not await self.test_schema(schema_id):
            raise KeymasterError("Invalid parameter: schemaId")
        schema_did = await self.lookup_did(schema_id)
        template = self.generate_schema_template(await self.get_schema(schema_did))
        template["$schema"] = schema_did
        return template

    async def create_group(self, name: str, options: dict[str, Any] | None = None) -> str:
        return await self.create_asset({"name": name, "group": {"version": 2, "members": []}}, options or {})

    async def poll_template(self) -> dict[str, Any]:
        next_week = __import__("datetime").datetime.now(__import__("datetime").timezone.utc) + __import__("datetime").timedelta(days=7)
        return {
            "version": 2,
            "name": "poll-name",
            "description": "What is this poll about?",
            "options": ["yes", "no", "abstain"],
            "deadline": next_week.isoformat().replace("+00:00", "Z"),
        }

    def _parse_poll_deadline(self, value: Any):
        if not isinstance(value, str) or not value:
            raise KeymasterError("Invalid parameter: poll.deadline")

        candidate = value[:-1] + "+00:00" if value.endswith("Z") else value
        try:
            parsed = __import__("datetime").datetime.fromisoformat(candidate)
        except ValueError as exc:
            raise KeymasterError("Invalid parameter: poll.deadline") from exc

        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=__import__("datetime").timezone.utc)
        return parsed.astimezone(__import__("datetime").timezone.utc)

    async def create_poll(self, config: dict[str, Any], options: dict[str, Any] | None = None) -> str:
        if not isinstance(config, dict) or config.get("version") != 2:
            raise KeymasterError("Invalid parameter: poll.version")

        if not isinstance(config.get("name"), str) or not config["name"]:
            raise KeymasterError("Invalid parameter: poll.name")

        if not isinstance(config.get("description"), str) or not config["description"]:
            raise KeymasterError("Invalid parameter: poll.description")

        poll_options = config.get("options")
        if not isinstance(poll_options, list) or len(poll_options) < 2 or len(poll_options) > 10:
            raise KeymasterError("Invalid parameter: poll.options")

        deadline = self._parse_poll_deadline(config.get("deadline"))
        if deadline < __import__("datetime").datetime.now(__import__("datetime").timezone.utc):
            raise KeymasterError("Invalid parameter: poll.deadline")

        vault_did = await self.create_vault(options or {})
        buffer = json.dumps(config, separators=(",", ":")).encode("utf-8")
        await self.add_vault_item(vault_did, PollItems.POLL, buffer)
        return vault_did

    async def get_poll(self, identifier: str, identity: str | None = None) -> dict[str, Any] | None:
        is_vault = await self.test_vault(identifier)
        if not is_vault:
            return None

        try:
            buffer = await self.get_vault_item(identifier, PollItems.POLL, None, identity)
            if not buffer:
                return None
            return json.loads(buffer.decode("utf-8"))
        except Exception:
            return None

    async def test_poll(self, identifier: str) -> bool:
        try:
            return await self.get_poll(identifier) is not None
        except Exception:
            return False

    async def list_polls(self, owner: str | None = None) -> list[str]:
        polls: list[str] = []
        for did in await self.list_assets(owner):
            if await self.test_poll(did):
                polls.append(did)
        return polls

    async def add_poll_voter(self, poll_id: str, member_id: str) -> bool:
        if not await self.get_poll(poll_id):
            raise KeymasterError("Invalid parameter: pollId")
        return await self.add_vault_member(poll_id, member_id)

    async def remove_poll_voter(self, poll_id: str, member_id: str) -> bool:
        if not await self.get_poll(poll_id):
            raise KeymasterError("Invalid parameter: pollId")
        # A new key keeps the removed voter from reading ballots and results
        # added later.
        if not await self.remove_vault_member(poll_id, member_id):
            return False
        return await self.rotate_vault_key(poll_id)

    async def list_poll_voters(self, poll_id: str) -> dict[str, Any]:
        if not await self.get_poll(poll_id):
            raise KeymasterError("Invalid parameter: pollId")
        return await self.list_vault_members(poll_id)

    async def view_poll(self, poll_id: str) -> dict[str, Any]:
        id_info = await self.fetch_id_info()
        config = await self.get_poll(poll_id)

        if not config:
            raise KeymasterError("Invalid parameter: pollId")

        doc = await self.resolve_did(poll_id)
        is_owner = doc.get("didDocument", {}).get("controller") == id_info["did"]
        vote_expired = self._parse_poll_deadline(config["deadline"]) < __import__("datetime").datetime.now(
            __import__("datetime").timezone.utc
        )

        is_eligible = False
        has_voted = False
        ballots: list[str] = []

        try:
            vault = await self.get_vault(poll_id)
            members = await self.list_vault_members(poll_id)
            is_eligible = is_owner or bool(members.get(id_info["did"]))

            items = await self.list_vault_items(poll_id)
            for item_name in items.keys():
                if item_name not in {PollItems.POLL, PollItems.RESULTS}:
                    ballots.append(item_name)

            has_voted = self.generate_ballot_key(vault, id_info["did"]) in ballots
        except Exception:
            is_eligible = False

        view = {
            "description": config["description"],
            "options": config["options"],
            "deadline": config["deadline"],
            "isOwner": is_owner,
            "isEligible": is_eligible,
            "voteExpired": vote_expired,
            "hasVoted": has_voted,
            "ballots": ballots,
        }

        if is_owner:
            view["results"] = await self.compute_poll_results(poll_id, config)
        else:
            try:
                results_buffer = await self.get_vault_item(poll_id, PollItems.RESULTS)
                if results_buffer:
                    view["results"] = json.loads(results_buffer.decode("utf-8"))
            except Exception:
                pass

        return view

    async def compute_poll_results(self, poll_id: str, config: dict[str, Any]) -> dict[str, Any]:
        vault = await self.get_vault(poll_id)
        members = await self.list_vault_members(poll_id)
        items = await self.list_vault_items(poll_id)

        results: dict[str, Any] = {
            "tally": [{"vote": 0, "option": "spoil", "count": 0}],
            "ballots": [],
        }
        for index, option in enumerate(config["options"], start=1):
            results["tally"].append({"vote": index, "option": option, "count": 0})

        key_to_member = {
            self.generate_ballot_key(vault, member_did): member_did for member_did in members.keys()
        }
        owner_id = await self.fetch_id_info()
        key_to_member[self.generate_ballot_key(vault, owner_id["did"])] = owner_id["did"]

        voted = 0
        for item_name, item_meta in items.items():
            if item_name in {PollItems.POLL, PollItems.RESULTS}:
                continue

            # Only the ballots of current voters count: a voter who was removed
            # no longer counts as eligible, so neither does their ballot.
            if item_name not in key_to_member:
                continue

            ballot_buffer = await self.get_vault_item(poll_id, item_name)
            if not ballot_buffer:
                continue

            ballot_did, version_id = _recorded_ballot(ballot_buffer.decode("utf-8"))
            try:
                ballot_doc = await self.resolve_did(ballot_did, {"versionId": version_id} if version_id else None)
                decrypted = await self._decrypt_resolved_json(ballot_doc)
                vote = decrypted.get("vote")
            except Exception:
                # A ballot that can no longer be read is not counted.
                continue
            option_name = "spoil" if vote == 0 else config["options"][vote - 1]
            received = item_meta.get("added", "") if isinstance(item_meta, dict) else ""

            results["ballots"].append(
                {
                    "voter": key_to_member[item_name],
                    "vote": vote,
                    "option": option_name,
                    "received": received,
                }
            )

            voted += 1
            if isinstance(vote, int) and 0 <= vote < len(results["tally"]):
                results["tally"][vote]["count"] += 1

        total = len(members) + 1
        vote_expired = self._parse_poll_deadline(config["deadline"]) < __import__("datetime").datetime.now(
            __import__("datetime").timezone.utc
        )
        results["votes"] = {
            "eligible": total,
            "received": voted,
            "pending": total - voted,
        }
        results["final"] = vote_expired or voted == total
        return results

    async def vote_poll(self, poll_id: str, vote: int, options: dict[str, Any] | None = None) -> str:
        id_info = await self.fetch_id_info()
        did_poll = await self.lookup_did(poll_id)
        doc = await self.resolve_did(did_poll)
        config = await self.get_poll(poll_id)

        if not config:
            raise KeymasterError("Invalid parameter: pollId")

        owner = doc.get("didDocument", {}).get("controller")
        if not owner:
            raise KeymasterError("Keymaster: owner missing from poll")

        is_eligible = False
        if id_info["did"] == owner:
            is_eligible = True
        else:
            try:
                vault = await self.get_vault(did_poll)
                await self.decrypt_vault(vault)
                is_eligible = True
            except Exception:
                is_eligible = False

        if not is_eligible:
            raise KeymasterError("Invalid parameter: pollId")

        expired = self._parse_poll_deadline(config["deadline"]) < __import__("datetime").datetime.now(
            __import__("datetime").timezone.utc
        )
        if expired:
            raise KeymasterError("Invalid parameter: poll has expired")

        if not isinstance(vote, int) or vote < 0 or vote > len(config["options"]):
            raise KeymasterError("Invalid parameter: vote")

        ballot = {"poll": did_poll, "vote": vote}
        return await self.encrypt_json(ballot, owner, options or {})

    async def send_poll(self, poll_id: str) -> str:
        did_poll = await self.lookup_did(poll_id)
        config = await self.get_poll(did_poll)

        if not config:
            raise KeymasterError("Invalid parameter: pollId")

        voters = list((await self.list_vault_members(did_poll)).keys())
        if not voters:
            raise KeymasterError("Keymaster: No poll voters found")

        valid_until = (__import__("datetime").datetime.utcnow() + __import__("datetime").timedelta(days=7)).isoformat() + "Z"
        return await self.create_notice(
            {"to": voters, "dids": [did_poll]},
            {"registry": self.ephemeral_registry, "validUntil": valid_until},
        )

    async def send_ballot(self, ballot_did: str, poll_id: str) -> str:
        did_poll = await self.lookup_did(poll_id)
        config = await self.get_poll(did_poll)

        if not config:
            raise KeymasterError("Invalid parameter: pollId is not a valid poll")

        poll_doc = await self.resolve_did(did_poll)
        owner_did = poll_doc.get("didDocument", {}).get("controller")
        if not owner_did:
            raise KeymasterError("Keymaster: poll owner not found")

        valid_until = (__import__("datetime").datetime.utcnow() + __import__("datetime").timedelta(days=7)).isoformat() + "Z"
        return await self.create_notice(
            {"to": [owner_did], "dids": [ballot_did]},
            {"registry": self.ephemeral_registry, "validUntil": valid_until},
        )

    async def view_ballot(self, ballot_did: str) -> dict[str, Any]:
        did_ballot = await self.lookup_did(ballot_did)
        histories = await self.gatekeeper.resolve_versions([did_ballot])
        result: dict[str, Any] = {
            "poll": "",
            "voter": _voter_of(histories[0] if histories else []),
        }

        try:
            data = await self.decrypt_json(ballot_did)
            result["poll"] = data["poll"]
            result["vote"] = data["vote"]

            config = await self.get_poll(data["poll"])
            if config and 0 < data["vote"] <= len(config["options"]):
                result["option"] = config["options"][data["vote"] - 1]
            elif data["vote"] == 0:
                result["option"] = "spoil"
        except Exception:
            pass

        return result

    async def update_poll(self, ballot: str, identity: str | None = None) -> bool:
        id_info = await self.fetch_id_info(identity)
        did_ballot = await self.lookup_did(ballot)
        histories = await self.gatekeeper.resolve_versions([did_ballot])
        versions = histories[0] if histories else []
        voter_did = _voter_of(versions)
        ballot_doc = versions[-1] if versions else {}
        metadata = ballot_doc.get("didDocumentMetadata") or {}
        version_id = metadata.get("versionId")
        if not voter_did or metadata.get("deactivated") or not isinstance(version_id, str):
            raise KeymasterError("Invalid parameter: ballot")

        try:
            ballot_data = await self._decrypt_resolved_json(ballot_doc, identity)
            if not ballot_data.get("poll") or ballot_data.get("vote") is None:
                raise KeymasterError("Invalid parameter: ballot")
        except Exception as exc:
            raise KeymasterError("Invalid parameter: ballot") from exc

        did_poll = ballot_data["poll"]
        poll_doc = await self.resolve_did(did_poll)
        owner_did = poll_doc.get("didDocument", {}).get("controller")
        config = await self.get_poll(did_poll, identity)

        if not config:
            raise KeymasterError("Cannot find poll related to ballot")
        if id_info["did"] != owner_did:
            raise KeymasterError("Invalid parameter: only owner can update a poll")

        vault = await self.get_vault(did_poll)
        members = await self.list_vault_members(did_poll, identity)
        if not voter_did or (voter_did != id_info["did"] and voter_did not in members):
            raise KeymasterError("Invalid parameter: voter is not a poll member")

        expired = self._parse_poll_deadline(config["deadline"]) < __import__("datetime").datetime.now(
            __import__("datetime").timezone.utc
        )
        if expired:
            raise KeymasterError("Invalid parameter: poll has expired")

        vote = ballot_data["vote"]
        if not isinstance(vote, int) or vote < 0 or vote > len(config["options"]):
            raise KeymasterError("Invalid parameter: ballot.vote")

        # Stored under the voter's ballot key, with the version recorded, so
        # that a later change to the ballot does not change the count.
        ballot_key = self.generate_ballot_key(vault, voter_did)
        recorded = json.dumps({"ballot": did_ballot, "versionId": version_id}, separators=(",", ":"))
        await self.add_vault_item(did_poll, ballot_key, recorded.encode("utf-8"), identity)
        return True

    async def publish_poll(self, poll_id: str, options: dict[str, Any] | None = None) -> bool:
        reveal = bool((options or {}).get("reveal", False))
        id_info = await self.fetch_id_info()
        doc = await self.resolve_did(poll_id)
        owner = doc.get("didDocument", {}).get("controller")

        if id_info["did"] != owner:
            raise KeymasterError("Invalid parameter: only owner can publish a poll")

        config = await self.get_poll(poll_id)
        if not config:
            raise KeymasterError(f"Invalid parameter: {poll_id}")

        results = await self.compute_poll_results(poll_id, config)
        if not results.get("final"):
            raise KeymasterError("Invalid parameter: poll not final")

        if not reveal:
            results.pop("ballots", None)

        await self.add_vault_item(poll_id, PollItems.RESULTS, json.dumps(results, separators=(",", ":")).encode("utf-8"))
        return True

    async def unpublish_poll(self, poll_id: str) -> bool:
        id_info = await self.fetch_id_info()
        doc = await self.resolve_did(poll_id)
        owner = doc.get("didDocument", {}).get("controller")

        if id_info["did"] != owner:
            raise KeymasterError(f"Invalid parameter: {poll_id}")

        config = await self.get_poll(poll_id)
        if not config:
            raise KeymasterError(f"Invalid parameter: {poll_id}")

        return await self.remove_vault_item(poll_id, PollItems.RESULTS)

    async def get_group(self, identifier: str) -> dict[str, Any] | None:
        asset = await self.resolve_asset(identifier)
        group = asset.get("group")
        if isinstance(group, dict) and group.get("version") == 2:
            return {"name": asset.get("name"), "members": group.get("members", [])}
        if isinstance(group, dict) and group.get("name") and isinstance(group.get("members"), list):
            return {"name": group["name"], "members": group["members"]}
        return None

    async def test_group(self, group_id: str, member_id: str | None = None) -> bool:
        try:
            group = await self.get_group(group_id)
            if not group:
                return False
            if not member_id:
                return True
            member_did = await self.lookup_did(member_id)
            if member_did in group["members"]:
                return True
            for did in group["members"]:
                if await self.test_group(did, member_did):
                    return True
            return False
        except Exception:
            return False

    async def add_group_member(self, group_id: str, member_id: str) -> bool:
        group_did = await self.lookup_did(group_id)
        member_did = await self.lookup_did(member_id)
        if group_did == member_did:
            raise KeymasterError("Invalid parameter: can't add a group to itself")
        await self.resolve_did(member_did)
        group = await self.get_group(group_id)
        if not group:
            raise KeymasterError("Invalid parameter: groupId")
        if member_did in group["members"]:
            return True
        if await self.test_group(member_id, group_id):
            raise KeymasterError("Invalid parameter: can't create mutual membership")
        members = list(dict.fromkeys(group["members"] + [member_did]))
        return await self.merge_data(group_did, {"group": {"version": 2, "members": members}})

    async def remove_group_member(self, group_id: str, member_id: str) -> bool:
        group_did = await self.lookup_did(group_id)
        member_did = await self.lookup_did(member_id)
        await self.resolve_did(member_did)
        group = await self.get_group(group_did)
        if not group:
            raise KeymasterError("Invalid parameter: groupId")
        members = [did for did in group["members"] if did != member_did]
        return await self.merge_data(group_did, {"group": {"version": 2, "members": members}})

    async def list_groups(self, owner: str | None = None) -> list[str]:
        groups = []
        for did in await self.list_assets(owner):
            if await self.test_group(did):
                groups.append(did)
        return groups

    async def create_challenge(self, challenge: dict[str, Any] | None = None, options: dict[str, Any] | None = None) -> str:
        options = dict(options or {})
        options.setdefault("registry", self.ephemeral_registry)
        if "validUntil" not in options:
            expires = __import__("datetime").datetime.utcnow() + __import__("datetime").timedelta(hours=1)
            options["validUntil"] = expires.isoformat() + "Z"

        return await self.create_asset({"challenge": challenge or {}}, options)

    def is_managed_did(self, value: str) -> bool:
        return isinstance(value, str) and value.startswith("did:")

    def is_verifiable_credential(self, value: Any) -> bool:
        return (
            isinstance(value, dict)
            and isinstance(value.get("@context"), list)
            and isinstance(value.get("type"), list)
            and isinstance(value.get("issuer"), str)
            and isinstance(value.get("credentialSubject"), dict)
        )

    def credential_matches_request(self, credential: dict[str, Any], request: dict[str, Any]) -> bool:
        # The request's schema and, when the request names issuers, one of
        # them. Holders choosing what to present and verifiers checking it
        # apply the same rule.
        schema = request.get("schema")
        credential_schema = credential.get("credentialSchema")
        if not schema or not isinstance(credential_schema, dict) or credential_schema.get("id") != schema:
            return False

        issuers = request.get("issuers")
        return not (isinstance(issuers, list) and issuers and credential.get("issuer") not in issuers)

    async def bind_credential(
        self,
        subject_id: str,
        options: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        options = options or {}
        schema = options.get("schema")
        valid_from = options.get("validFrom") or (__import__("datetime").datetime.utcnow().isoformat() + "Z")
        valid_until = options.get("validUntil")
        claims = deepcopy(options.get("claims")) if isinstance(options.get("claims"), dict) else options.get("claims")
        identity = self._named_identity(options.get("identity"))

        id_info = await self.fetch_id_info(identity)
        try:
            subject_uri = await self.lookup_did(subject_id)
        except Exception:
            subject_uri = subject_id

        vc = {
            "@context": [
                "https://www.w3.org/ns/credentials/v2",
                "https://www.w3.org/ns/credentials/examples/v2",
            ],
            "type": ["VerifiableCredential"],
            "issuer": id_info["did"],
            "validFrom": valid_from,
            "validUntil": valid_until,
            "credentialSubject": {"id": subject_uri},
        }

        if schema:
            schema_did = await self.lookup_did(schema)
            schema_doc = await self.get_schema(schema_did)
            if not claims and isinstance(schema_doc, dict):
                claims = self.generate_schema_template(schema_doc)
            if isinstance(schema_doc, dict) and isinstance(schema_doc.get("$credentialContext"), list) and schema_doc["$credentialContext"]:
                vc["@context"] = schema_doc["$credentialContext"]
            if isinstance(schema_doc, dict) and isinstance(schema_doc.get("$credentialType"), list) and schema_doc["$credentialType"]:
                vc["type"] = schema_doc["$credentialType"]
            vc["credentialSchema"] = {"id": schema_did, "type": "JsonSchema"}

        if isinstance(claims, dict) and claims:
            vc["credentialSubject"] = {"id": subject_uri, **claims}

        return vc

    async def issue_credential(self, credential: dict[str, Any] | None, options: dict[str, Any] | None = None) -> str:
        options = options or {}
        # `controller` names the identity that issues the credential.
        controller = self._named_identity(options.get("controller"), "controller")
        id_info = await self.fetch_id_info(controller)

        if options.get("schema") and options.get("subject"):
            credential = await self.bind_credential(
                options["subject"],
                {
                    "schema": options.get("schema"),
                    "claims": options.get("claims"),
                    "validFrom": options.get("validFrom"),
                    "validUntil": options.get("validUntil"),
                    "identity": controller,
                },
            )

        if not isinstance(credential, dict) or credential.get("issuer") != id_info["did"]:
            raise KeymasterError("Invalid parameter: credential.issuer")

        signed = await self.add_proof(credential, controller)
        subject_id = credential.get("credentialSubject", {}).get("id")
        if self.is_managed_did(subject_id):
            did = await self.encrypt_json(signed, subject_id, {**options, "includeHash": True})
        else:
            did = await self.encrypt_json(
                signed, id_info["did"], {**options, "includeHash": True, "encryptForSender": False}
            )

        # Bind the credential to the asset holding it, under the issuer's own
        # signature. Without this a credential says nothing about where it
        # lives, so a holder can copy a revoked one -- genuinely issued,
        # correctly signed, still verifying -- under a fresh asset DID and
        # present it as current. Only the pointer lies, and the pointer was the
        # one part nobody signed (#108).
        #
        # Two steps rather than one because the DID is the CID of the operation
        # that creates the asset, so it cannot be known before the asset exists.
        # That is only true of the create operation: updating appends to the
        # same chain and leaves the identifier alone.
        await self.update_credential(did, {**credential, "id": did}, {"identity": controller})

        return did

    def verify_tag_list(self, tags: list[str]) -> list[str]:
        if not isinstance(tags, list):
            raise KeymasterError("Invalid parameter: tags")

        verified: list[str] = []
        seen: set[str] = set()
        for tag in tags:
            if not isinstance(tag, str) or not tag.strip():
                raise KeymasterError(f"Invalid parameter: Invalid tag: '{tag}'")

            normalized = tag.strip()
            if any(character.isspace() for character in normalized):
                raise KeymasterError(f"Invalid parameter: Invalid tag: '{tag}'")
            if normalized not in seen:
                seen.add(normalized)
                verified.append(normalized)

        return verified

    # `field` names the caller's field in errors. It defaults to the old value so
    # the other callers of this method keep their existing messages.
    async def verify_recipient_list(self, recipients: list[str], field: str = "list") -> list[str]:
        if not isinstance(recipients, list):
            raise KeymasterError(f"Invalid parameter: {field}")

        wallet = await self._load_stored_wallet()
        aliases = wallet.get("aliases", {})
        ids = wallet.get("ids", {})
        verified: list[str] = []
        for recipient in recipients:
            if not isinstance(recipient, str):
                raise KeymasterError(f"Invalid parameter: Invalid recipient type: {type(recipient).__name__}")

            # A name is read as it is shown: an identity's before an alias's.
            candidate = None
            if recipient in ids:
                candidate = ids[recipient]["did"]
            elif recipient in aliases:
                candidate = aliases[recipient]
            elif "@" in recipient:
                try:
                    address = await self.check_address(recipient)
                    if address.get("status") == "claimed" and isinstance(address.get("did"), str):
                        candidate = address["did"]
                except Exception:
                    candidate = None
            else:
                candidate = await self.lookup_did(recipient)

            if isinstance(candidate, str) and await self.test_agent(candidate):
                verified.append(candidate)
                continue

            raise KeymasterError(f"Invalid parameter: Invalid recipient: {recipient}")

        return verified

    def build_did_name_map(self, wallet: dict[str, Any]) -> dict[str, str]:
        # As the TypeScript listAliases({ includeIDs: true }): identities are
        # merged into the aliases, taking over an alias of the same name in its
        # place, and the last name for a DID is the one it is shown by.
        names = dict(wallet.get("aliases", {}))
        for name, info in wallet.get("ids", {}).items():
            names[name] = info["did"]
        return {did: name for name, did in names.items()}

    async def list_dmail(self, options: dict[str, Any] | None = None) -> dict[str, Any]:
        identity = self._named_identity((options or {}).get("identity"))
        # Only the Dmail whose tags in the wallet include this tag; the others
        # are not read from the node.
        # A tag given as None is refused, as the TypeScript port refuses null.
        if options and "tag" in options and options["tag"] is None:
            raise KeymasterError("Invalid parameter: tag")
        tag = self._named_identity((options or {}).get("tag"), "tag")
        wallet = await self._load_stored_wallet()
        id_info = await self.fetch_id_info(identity, wallet)
        dmail_map = id_info.get("dmail") or {}
        did_to_name = self.build_did_name_map(wallet)
        dmail_list: dict[str, Any] = {}

        selected = [
            (did, entry.get("tags", []) if isinstance(entry, dict) else [])
            for did, entry in dmail_map.items()
        ]
        selected = [(did, tags) for did, tags in selected if tag is None or tag in tags]
        histories = await self.gatekeeper.resolve_versions([did for did, _ in selected]) if selected else []

        for index, (did, tags) in enumerate(selected):
            versions = histories[index] if index < len(histories) else []
            controller = _sender_of(versions)
            if controller is None:
                continue
            try:
                message = await self.get_dmail_message(did, None, identity)
                if not message:
                    continue

                docs = versions[-1]
                attachments = await self.list_dmail_attachments(did, None, identity)
                dmail_list[did] = {
                    "message": message,
                    "to": [did_to_name.get(item, item) for item in message.get("to", [])],
                    "cc": [did_to_name.get(item, item) for item in message.get("cc", [])],
                    "tags": tags,
                    "sender": did_to_name.get(controller, controller),
                    "date": docs.get("didDocumentMetadata", {}).get("updated", ""),
                    "attachments": attachments,
                    "docs": docs,
                }
            except Exception:
                continue

        return dmail_list

    async def file_dmail(self, did: str, tags: list[str], options: dict[str, Any] | None = None) -> bool:
        identity = self._named_identity((options or {}).get("identity"))
        verified_tags = self.verify_tag_list(tags)
        async with self._lock:
            wallet = await self._load_stored_wallet()
            id_info = await self.fetch_id_info(identity, wallet)
            id_info.setdefault("dmail", {})
            id_info["dmail"][did] = {"tags": verified_tags}
            await self._save_loaded_wallet(wallet, overwrite=True)
        return True

    async def remove_dmail(self, did: str) -> bool:
        async with self._lock:
            wallet = await self._load_stored_wallet()
            current = wallet.get("current")
            if not current:
                raise KeymasterError("No current ID")

            dmail_map = wallet["ids"][current].get("dmail") or {}
            dmail_map.pop(did, None)
            await self._save_loaded_wallet(wallet, overwrite=True)
        return True

    async def verify_dmail(self, message: dict[str, Any]) -> dict[str, Any]:
        # cc defaults because it is genuinely optional on the wire: a JSON file,
        # a REST body or a CLI caller can omit it. It used to reach
        # verify_recipient_list as None and fail with "Invalid parameter: list"
        # -- a message naming an internal argument rather than the field the
        # caller left out (#424).
        # `in` rather than `.get(...) or []`: the latter also swallows None, "",
        # 0 and False, which would accept as empty what TypeScript rejects as a
        # non-list -- and these two must not disagree.
        to_list = message["to"] if "to" in message else []
        cc_list = message["cc"] if "cc" in message else []
        verified_to = await self.verify_recipient_list(cast(list[str], to_list), "dmail.to")
        verified_cc = await self.verify_recipient_list(cast(list[str], cc_list), "dmail.cc")

        if not verified_to:
            raise KeymasterError("Invalid parameter: dmail.to")
        if not isinstance(message.get("subject"), str) or not message["subject"].strip():
            raise KeymasterError("Invalid parameter: dmail.subject")
        if not isinstance(message.get("body"), str) or not message["body"].strip():
            raise KeymasterError("Invalid parameter: dmail.body")

        verified = deepcopy(message)
        verified["to"] = verified_to
        verified["cc"] = verified_cc
        return verified

    async def create_dmail(self, message: dict[str, Any], options: dict[str, Any] | None = None) -> str:
        controller = self._named_identity((options or {}).get("controller"), "controller")
        dmail = await self.verify_dmail(message)
        did = await self.create_vault(options or {})

        for recipient in dmail["to"]:
            await self.add_vault_member(did, recipient, controller)
        for recipient in dmail["cc"]:
            await self.add_vault_member(did, recipient, controller)

        buffer = json.dumps({"dmail": dmail}, separators=(",", ":")).encode("utf-8")
        await self.add_vault_item(did, DmailTags.DMAIL, buffer, controller)
        await self.file_dmail(did, [DmailTags.DRAFT], {"identity": controller})
        return did

    async def update_dmail(self, did: str, message: dict[str, Any]) -> bool:
        dmail = await self.verify_dmail(message)

        for recipient in dmail["to"]:
            await self.add_vault_member(did, recipient)
        for recipient in dmail["cc"]:
            await self.add_vault_member(did, recipient)

        buffer = json.dumps({"dmail": dmail}, separators=(",", ":")).encode("utf-8")
        return await self.add_vault_item(did, DmailTags.DMAIL, buffer)

    async def send_dmail(self, did: str, options: dict[str, Any] | None = None) -> str | None:
        identity = self._named_identity((options or {}).get("identity"))
        dmail = await self.get_dmail_message(did, None, identity)
        if not dmail:
            return None

        valid_until = (__import__("datetime").datetime.utcnow() + __import__("datetime").timedelta(days=7)).isoformat() + "Z"
        notice = await self.create_notice(
            {"to": [*dmail["to"], *dmail["cc"]], "dids": [did]},
            {"registry": self.ephemeral_registry, "validUntil": valid_until, "controller": identity},
        )
        if notice:
            await self.file_dmail(did, [DmailTags.SENT], {"identity": identity})
        return notice

    async def get_dmail_message(
        self, did: str, options: dict[str, Any] | None = None, identity: str | None = None
    ) -> dict[str, Any] | None:
        if not await self.test_vault(did, options):
            return None

        buffer = await self.get_vault_item(did, DmailTags.DMAIL, options, identity)
        if not buffer:
            return None

        try:
            data = json.loads(buffer.decode("utf-8"))
        except Exception:
            return None

        dmail = data.get("dmail") if isinstance(data, dict) else None
        return dmail if isinstance(dmail, dict) else None

    async def list_dmail_attachments(
        self, did: str, options: dict[str, Any] | None = None, identity: str | None = None
    ) -> dict[str, Any]:
        items = await self.list_vault_items(did, options, identity)
        items.pop(DmailTags.DMAIL, None)
        return items

    async def add_dmail_attachment(
        self, did: str, name: str, buffer: bytes, options: dict[str, Any] | None = None
    ) -> bool:
        identity = self._named_identity((options or {}).get("identity"))
        if name == DmailTags.DMAIL:
            raise KeymasterError('Invalid parameter: Cannot add attachment with reserved name "dmail"')
        return await self.add_vault_item(did, name, buffer, identity)

    async def remove_dmail_attachment(self, did: str, name: str) -> bool:
        if name == DmailTags.DMAIL:
            raise KeymasterError('Invalid parameter: Cannot remove attachment with reserved name "dmail"')
        return await self.remove_vault_item(did, name)

    async def get_dmail_attachment(self, did: str, name: str) -> bytes | None:
        return await self.get_vault_item(did, name)

    async def import_dmail(self, did: str, identity: str | None = None) -> bool:
        dmail = await self.get_dmail_message(did, None, identity)
        if not dmail:
            return False
        return await self.file_dmail(did, [DmailTags.INBOX, DmailTags.UNREAD], {"identity": identity})

    async def verify_did_list(self, did_list: list[str]) -> list[str]:
        if not isinstance(did_list, list):
            raise KeymasterError("Invalid parameter: didList")

        verified: list[str] = []
        for item in did_list:
            did = await self.lookup_did(item) if isinstance(item, str) else item
            if not self.is_managed_did(did):
                raise KeymasterError(f"Invalid parameter: Invalid DID: {item}")
            verified.append(did)

        return verified

    async def verify_notice(self, notice: dict[str, Any]) -> dict[str, Any]:
        to = notice.get("to")
        dids = notice.get("dids")
        if not isinstance(to, list) or not to:
            raise KeymasterError("Invalid parameter: notice.to")
        if not isinstance(dids, list) or not dids:
            raise KeymasterError("Invalid parameter: notice.dids")

        verified_to = await self.verify_recipient_list(to)
        verified_dids = await self.verify_did_list(dids)
        return {"to": verified_to, "dids": verified_dids}

    async def is_ballot(self, ballot_did: str, identity: str | None = None) -> bool:
        try:
            ballot = await self.decrypt_json(ballot_did, identity)
        except Exception:
            return False

        poll_did = ballot.get("poll") if isinstance(ballot, dict) else None
        return (
            isinstance(ballot, dict)
            and isinstance(poll_did, str)
            and self.is_managed_did(poll_did)
            and isinstance(ballot.get("vote"), int)
        )

    async def create_notice(self, message: dict[str, Any], options: dict[str, Any] | None = None) -> str:
        notice = await self.verify_notice(message)
        return await self.create_asset({"notice": notice}, options or {})

    async def update_notice(self, identifier: str, message: dict[str, Any]) -> bool:
        notice = await self.verify_notice(message)
        return await self.merge_data(identifier, {"notice": notice})

    async def add_to_notices(self, did: str, tags: list[str], identity: str | None = None) -> bool:
        verified_tags = self.verify_tag_list(tags)
        async with self._lock:
            wallet = await self._load_stored_wallet()
            id_info = await self.fetch_id_info(identity, wallet)
            notices = id_info.setdefault("notices", {})
            notices[did] = {"tags": verified_tags}
            await self._save_loaded_wallet(wallet, overwrite=True)
        return True

    async def import_notice(self, did: str, identity: str | None = None) -> bool:
        wallet = await self._load_stored_wallet()
        id_info = await self.fetch_id_info(identity, wallet)

        if did in (id_info.get("notices") or {}):
            return True

        asset = await self.resolve_asset(did)
        notice = asset.get("notice") if isinstance(asset, dict) else None
        if not isinstance(notice, dict):
            return False

        recipients = notice.get("to")
        if not isinstance(recipients, list) or id_info["did"] not in recipients:
            return False

        for notice_did in notice.get("dids") or []:
            dmail = await self.get_dmail_message(notice_did, None, identity)
            if dmail:
                imported = await self.import_dmail(notice_did, identity)
                if imported:
                    await self.add_to_notices(did, [NoticeTags.DMAIL], identity)
                continue

            if await self.is_ballot(notice_did, identity):
                imported = False
                try:
                    imported = await self.update_poll(notice_did, identity)
                except Exception:
                    imported = False

                if imported:
                    await self.add_to_notices(did, [NoticeTags.BALLOT], identity)
                continue

            poll = await self.get_poll(notice_did, identity)
            if poll:
                await self.add_to_notices(did, [NoticeTags.POLL], identity)
                continue

            accepted = await self.accept_credential(notice_did, identity)
            if accepted:
                await self.add_to_notices(did, [NoticeTags.CREDENTIAL], identity)
                continue

            return False

        return True

    async def search_notices(self, identity: str | None = None) -> bool:
        id_info = await self.fetch_id_info(identity)
        where = {"notice.to[*]": {"$in": [id_info["did"]]}}

        try:
            notices = await self.gatekeeper.search({"where": where})
        except Exception as exc:
            raise KeymasterError("Failed to search for notices") from exc

        existing = id_info.get("notices") or {}
        for notice_did in notices or []:
            if notice_did in existing:
                continue

            try:
                await self.import_notice(notice_did, identity)
            except Exception:
                continue

        return True

    async def cleanup_notices(self, identity: str | None = None) -> bool:
        changed = False
        async with self._lock:
            wallet = await self._load_stored_wallet()
            id_info = await self.fetch_id_info(identity, wallet)
            notices = id_info.get("notices")
            if not notices:
                return True

            for notice_did in list(notices.keys()):
                try:
                    asset = await self.resolve_asset(notice_did)
                    if not isinstance(asset, dict) or not isinstance(asset.get("notice"), dict):
                        del notices[notice_did]
                        changed = True
                except Exception:
                    del notices[notice_did]
                    changed = True

            if changed:
                await self._save_loaded_wallet(wallet, overwrite=True)

        return True

    async def refresh_notices(self, options: dict[str, Any] | None = None) -> bool:
        identity = self._named_identity((options or {}).get("identity"))
        await self.search_notices(identity)
        return await self.cleanup_notices(identity)

    async def send_credential(self, did: str, options: dict[str, Any] | None = None) -> str | None:
        vc = await self.get_credential(did)
        if not vc:
            return None
        subject_id = vc.get("credentialSubject", {}).get("id")
        if not self.is_managed_did(subject_id):
            return None
        valid_until = (__import__("datetime").datetime.utcnow() + __import__("datetime").timedelta(days=7)).isoformat() + "Z"
        message = {"to": [subject_id], "dids": [did]}
        return await self.create_notice(message, {"registry": self.ephemeral_registry, "validUntil": valid_until, **(options or {})})

    async def update_credential(
        self, did: str, credential: dict[str, Any], options: dict[str, Any] | None = None
    ) -> bool:
        identity = self._named_identity((options or {}).get("identity"))
        did = await self.lookup_did(did)
        original = await self.decrypt_json(did, identity)
        if not self.is_verifiable_credential(original):
            raise KeymasterError("Invalid parameter: did is not a credential")
        if not isinstance(credential, dict) or not isinstance(credential.get("credentialSubject"), dict) or not credential["credentialSubject"].get("id"):
            raise KeymasterError("Invalid parameter: credential")

        unsigned = deepcopy(credential)
        unsigned.pop("proof", None)
        signed = await self.add_proof(unsigned, identity)
        message = json.dumps(signed, separators=(",", ":"))
        sender_keypair = await self.fetch_key_pair(identity)
        if not sender_keypair:
            raise KeymasterError("No valid sender keypair")

        holder = credential["credentialSubject"]["id"]
        msg_hash = __import__("hashlib").sha256(message.encode("utf-8")).hexdigest()
        if self.is_managed_did(holder):
            holder_doc = await self.resolve_did(holder, {"confirm": "true"})
            receive_public_jwk = await self.get_public_key_jwk(holder_doc)
            encrypted = {
                "cipher_hash": msg_hash,
                "cipher_sender": encrypt_message(sender_keypair["publicJwk"], message),
                "cipher_receiver": encrypt_message(receive_public_jwk, message),
            }
        else:
            encrypted = {
                "cipher_hash": msg_hash,
                "cipher_sender": None,
                "cipher_receiver": encrypt_message(sender_keypair["publicJwk"], message),
            }
        return await self.update_did(did, {"didDocumentData": {"encrypted": encrypted}})

    async def revoke_credential(self, credential: str) -> bool:
        did = await self.lookup_did(credential)
        return await self.revoke_did(did)

    async def list_issued(self, issuer: str | None = None) -> list[str]:
        wallet = await self._load_stored_wallet()
        id_info = await self.fetch_id_info(issuer, wallet)
        issued = []
        for did in await self._owned_assets(wallet, id_info):
            try:
                credential = await self.decrypt_json(did)
                if self.is_verifiable_credential(credential) and credential.get("issuer") == id_info["did"]:
                    issued.append(did)
            except Exception:
                pass
        return issued

    async def accept_credential(self, did: str, identity: str | None = None) -> bool:
        try:
            id_info = await self.fetch_id_info(identity)
            credential_did = await self.lookup_did(did)
            vc = await self.decrypt_json(credential_did, identity)
            if self.is_verifiable_credential(vc) and vc.get("credentialSubject", {}).get("id") != id_info["did"]:
                return False
            return await self.add_to_held(credential_did, identity)
        except Exception:
            return False

    async def send_credential_didcomm(
        self,
        did: str,
        to: str | list[str],
        options: dict[str, Any] | None = None,
    ) -> list[str]:
        # Deliver an issued credential over DIDComm, the only way to reach a
        # subject whose DID is not a did:cid: send_credential posts a Notice
        # carrying the credential DID, and a foreign holder can neither resolve
        # that DID nor decrypt what it points at (issue_credential encrypts to the
        # ISSUER when the subject is not managed). So this carries the credential.
        #
        # The attachment is the signed VC exactly as issued, and it names its own
        # asset DID: issue_credential embeds `id` before signing, so the
        # identifier is covered by the proof rather than added after it (#108).
        # `credential_did` stays in the body, which is where the protocol expects
        # the hint and what an Archon holder reads to accept_credential.
        options = options or {}
        credential_did = await self.lookup_did(did)
        vc = await self.get_credential(credential_did)

        if not vc:
            raise KeymasterError("Invalid parameter: did")

        message = dc_protocols.issue_credential_message(
            vc,
            comment=options.get("comment"),
            credential_did=credential_did,
        )

        return await self.send_didcomm(
            message,
            to,
            {"name": options.get("name"), "anoncrypt": options.get("anoncrypt")},
        )

    async def accept_credential_didcomm(self, message: dict[str, Any]) -> bool:
        # The body names the credential's DID; resolving, decrypting and
        # checking the subject is the existing path.
        body = message.get("body") if isinstance(message, dict) else None
        credential_did = body.get("credential_did") if isinstance(body, dict) else None

        if not isinstance(credential_did, str) or not self.is_managed_did(credential_did):
            # A credential from a foreign issuer has no did:cid to resolve, so
            # there is nothing for this wallet to hold.
            return False

        # A sender could attach one credential and name another in the body.
        # Both would have to be genuinely issued to this holder for
        # accept_credential to take them, so this is not forgery -- but storing
        # something other than what the user was shown is still wrong.
        #
        # The credential now names its own asset under the issuer's signature
        # (#108), so `attached["id"]` would disagree with `credential_did` on a
        # mismatch. Comparing the full content still catches strictly more: it
        # also rejects an attachment that names the right DID but differs from
        # what that DID actually holds.
        attached = dc_protocols.attached_json(message)
        resolved = await self.get_credential(credential_did)

        if not resolved or hash_json(resolved) != hash_json(attached):
            return False

        return await self.accept_credential(credential_did)

    async def get_credential(self, identifier: str, options: dict[str, Any] | None = None) -> dict[str, Any] | None:
        identity = self._named_identity((options or {}).get("identity"))
        did = await self.lookup_did(identifier)
        vc = await self.decrypt_json(did, identity)
        if not self.is_verifiable_credential(vc):
            return None
        return vc

    async def remove_credential(self, identifier: str) -> bool:
        did = await self.lookup_did(identifier)
        return await self.remove_from_held(did)

    async def list_credentials(self, identifier: str | None = None) -> list[str]:
        id_info = await self.fetch_id_info(identifier)
        return id_info.get("held", [])

    async def publish_credential(self, did: str, options: dict[str, Any] | None = None) -> dict[str, Any]:
        reveal = bool((options or {}).get("reveal", False))
        id_info = await self.fetch_id_info()
        credential = await self.lookup_did(did)
        vc = await self.decrypt_json(credential)
        if not self.is_verifiable_credential(vc):
            raise KeymasterError("Invalid parameter: did is not a credential")
        if vc.get("credentialSubject", {}).get("id") != id_info["did"]:
            raise KeymasterError("Invalid parameter: only subject can publish a credential")

        doc = await self.resolve_did(id_info["did"])
        did_document_data = deepcopy(doc.get("didDocumentData") or {})
        manifest = did_document_data.setdefault("manifest", {})
        published_vc = deepcopy(vc)
        if not reveal:
            published_vc["credentialSubject"] = {"id": published_vc["credentialSubject"]["id"]}
        manifest[credential] = published_vc
        ok = await self.update_did(id_info["did"], {"didDocumentData": did_document_data})
        if not ok:
            raise KeymasterError("update DID failed")
        return published_vc

    async def unpublish_credential(self, did: str) -> str:
        id_info = await self.fetch_id_info()
        doc = await self.resolve_did(id_info["did"])
        credential = await self.lookup_did(did)
        did_document_data = deepcopy(doc.get("didDocumentData") or {})
        manifest = did_document_data.get("manifest") or {}
        if credential in manifest:
            del manifest[credential]
            did_document_data["manifest"] = manifest
            await self.update_did(id_info["did"], {"didDocumentData": did_document_data})
            return f"OK credential {did} removed from manifest"
        raise KeymasterError("Invalid parameter: did")

    async def create_response(self, challenge_did: str, options: dict[str, Any] | None = None) -> str:
        options = dict(options or {})
        options.setdefault("registry", self.ephemeral_registry)
        if "validUntil" not in options:
            expires = __import__("datetime").datetime.utcnow() + __import__("datetime").timedelta(hours=1)
            options["validUntil"] = expires.isoformat() + "Z"

        doc = await self.resolve_did(challenge_did)
        challenge_asset = await self.resolve_asset(challenge_did)
        if "challenge" not in challenge_asset or not isinstance(challenge_asset.get("challenge"), dict):
            raise KeymasterError("Invalid parameter: challengeDID")
        challenge = challenge_asset.get("challenge") or {}
        requestor = doc.get("didDocument", {}).get("controller")
        if not requestor:
            raise KeymasterError("Invalid parameter: requestor undefined")
        if self._challenge_expired(doc):
            raise KeymasterError("Invalid parameter: challenge expired")

        requests = [
            request for request in (challenge.get("credentials") if isinstance(challenge.get("credentials"), list) else [])
            if isinstance(request, dict)
        ]
        held = []
        if requests:
            id_info = await self.fetch_id_info()
            for credential_did in await self.list_credentials():
                try:
                    credential = await self.get_credential(credential_did)
                except Exception:
                    credential = None
                # A credential the ID issued rather than holds is not its to present.
                if credential and (credential.get("credentialSubject") or {}).get("id") == id_info["did"]:
                    held.append((credential_did, credential))

        assigned = _assign_requests([
            [index for index, (_, credential) in enumerate(held) if self.credential_matches_request(credential, request)]
            for request in requests
        ])
        matched_credentials = [held[index][0] for index in assigned if index >= 0]

        # Each presentation re-encrypts the credential's exact plaintext to the
        # requestor, so its cipher_hash matches the credential's and the
        # verifier can bind one to the other.
        pairs = []
        for credential_did in matched_credentials:
            plaintext = await self.decrypt_message(credential_did)
            presentation_did = await self.encrypt_message(plaintext, requestor, {**options, "includeHash": True})
            pairs.append({"vc": credential_did, "vp": presentation_did})

        requested = len(challenge.get("credentials")) if isinstance(challenge.get("credentials"), list) else 0
        response = {
            "challenge": challenge_did,
            "credentials": pairs,
            "requested": requested,
            "fulfilled": len(pairs),
            "match": requested == len(pairs),
        }
        return await self.encrypt_json({"response": response}, requestor, options)

    # RFC 3339 date-time with a required offset, matching the TypeScript
    # check. fromisoformat alone also accepts dates and offset-less times, and
    # an offset-less time would name a different instant on each host.
    _RFC3339_DATE_TIME = re.compile(
        r"^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d+)?([Zz]|[+-](\d{2}):(\d{2}))$"
    )

    @classmethod
    def _is_rfc3339_date_time(cls, value: Any) -> bool:
        import calendar

        match = cls._RFC3339_DATE_TIME.match(value) if isinstance(value, str) else None
        if not match:
            return False
        year, month, day, hour, minute, second = (int(part) for part in match.groups()[:6])
        offset_hour, offset_minute = match.group(9), match.group(10)
        return (
            year >= 1
            and 1 <= month <= 12
            and 1 <= day <= calendar.monthrange(year, month)[1]
            and hour <= 23 and minute <= 59 and second <= 59
            and (offset_hour is None or (int(offset_hour) <= 23 and int(offset_minute) <= 59))
        )

    @staticmethod
    def _parse_version_time(value: Any):
        import datetime as dt

        if not isinstance(value, str) or not value:
            raise ValueError(value)
        # fromisoformat takes at most microseconds and only an upper-case T.
        value = re.sub(r"(\.\d{6})\d+", r"\1", value.upper())
        parsed = dt.datetime.fromisoformat(value[:-1] + "+00:00" if value.endswith("Z") else value)
        if parsed.tzinfo is None:
            raise ValueError(value)
        return parsed

    # Resolves a DID read by historical response verification. Gatekeeper
    # answers a cutoff before creation with the creation version, which is not
    # the requested context and is refused here. A sequence the history does
    # not reach it reports as not found, as it does an unknown DID; an older
    # Gatekeeper answered it with the latest version. Both are refused as a
    # version that was not found.
    async def _resolve_historical(
        self,
        did: str,
        label: str,
        version_time: str,
        version_sequence: int | None = None,
    ) -> dict[str, Any]:
        options = {"versionTime": version_time} if version_sequence is None else {"versionSequence": version_sequence}
        try:
            doc = await self.resolve_did(did, options)
        except KeymasterError as error:
            # Only what resolve_did raises for `notFound`. Another resolution
            # error, such as `invalidOptions`, is not a missing version.
            if version_sequence is None or str(error) != "notFound":
                raise
            # Raises again when it is the DID that is unknown, not the version.
            await self.resolve_did(did)
            raise KeymasterError(f"Invalid parameter: {label} version {version_sequence} not found") from None
        metadata = doc.get("didDocumentMetadata") or {}
        cutoff = self._parse_version_time(version_time)

        def after_cutoff(value: Any) -> bool:
            try:
                return self._parse_version_time(value) > cutoff
            except ValueError:
                return True

        if version_sequence is not None:
            if str(metadata.get("versionSequence")) != str(version_sequence):
                raise KeymasterError(f"Invalid parameter: {label} version {version_sequence} not found")
            selected = metadata.get("deleted") or metadata.get("updated") or metadata.get("created")
            if after_cutoff(selected):
                raise KeymasterError(f"Invalid parameter: {label} version {version_sequence} is later than versionTime")
        elif after_cutoff(metadata.get("created")):
            raise KeymasterError(f"Invalid parameter: {label} did not exist at versionTime")

        return doc

    @staticmethod
    def _named_identity(identity: Any, field: str = "identity") -> str | None:
        """An identity named in the options of a method that otherwise acts as
        the current identity. A service that shares a Keymaster names its own,
        because every caller of the wallet shares the current identity."""
        if identity is not None and (not isinstance(identity, str) or identity == ""):
            raise KeymasterError(f"Invalid parameter: {field}")
        return identity

    async def verify_response(self, response_did: str, options: dict[str, Any] | None = None) -> dict[str, Any]:
        options = options or {}
        retries = options.get("retries") or 0
        delay = options.get("delay", 1000)
        version_time = options.get("versionTime")
        version_sequence = options.get("versionSequence")
        identity = self._named_identity(options.get("identity"))

        if version_time is not None and not self._is_rfc3339_date_time(version_time):
            raise KeymasterError("Invalid parameter: versionTime")

        if version_sequence is not None:
            if isinstance(version_sequence, bool) or not isinstance(version_sequence, int) or version_sequence < 1:
                raise KeymasterError("Invalid parameter: versionSequence")
            # A response version does not determine when its references were
            # checked, so the caller must name that context explicitly.
            if version_time is None:
                raise KeymasterError("Invalid parameter: versionSequence requires versionTime")

        async def resolve(did: str, label: str, sequence: int | None = None) -> dict[str, Any]:
            if version_time is None:
                return await self.resolve_did(did)
            return await self._resolve_historical(did, label, version_time, sequence)

        while True:
            try:
                response_doc = await resolve(response_did, "responseDID", version_sequence)
                break
            except Exception:
                if retries <= 0:
                    raise
                retries -= 1
                await asyncio.sleep(delay / 1000)

        wrapper = await self._decrypt_resolved_json(response_doc, identity)
        if not isinstance(wrapper, dict) or "response" not in wrapper:
            raise KeymasterError("Invalid parameter: responseDID not a valid challenge response")
        response = deepcopy(wrapper["response"])
        if (
            not isinstance(response, dict)
            or not isinstance(response.get("challenge"), str)
            or not isinstance(response.get("credentials"), list)
        ):
            raise KeymasterError("Invalid parameter: responseDID not a valid challenge response")
        challenge_doc = await resolve(response["challenge"], "challenge")
        challenge_asset = self._asset_data(challenge_doc)
        challenge = challenge_asset.get("challenge") if isinstance(challenge_asset, dict) else None
        if not isinstance(challenge, dict):
            raise KeymasterError("Invalid parameter: challengeDID")
        requests = challenge.get("credentials") if isinstance(challenge.get("credentials"), list) else []
        presented: set[str] = set()
        accepted: list[dict[str, Any]] = []
        # The response's own contents are its author's to write, and may name
        # a responder of their choosing.
        response.pop("responder", None)
        responder = self._responder_of(response_doc)

        for entry in response.get("credentials") or []:
            # Responses from before presentation DIDs embedded the credential
            # itself, which nothing binds to the credential DID it names.
            if (
                not isinstance(entry, dict)
                or not isinstance(entry.get("vc"), str)
                or not isinstance(entry.get("vp"), str)
                or entry["vc"] in presented
            ):
                continue

            vc_doc = await resolve(entry["vc"], "credential")
            vc_data = self._asset_data(vc_doc)
            vp_doc = await resolve(entry["vp"], "presentation")
            vp_data = self._asset_data(vp_doc)
            vc_encrypted = vc_data.get("encrypted") if isinstance(vc_data, dict) else None
            vp_encrypted = vp_data.get("encrypted") if isinstance(vp_data, dict) else None

            if not isinstance(vc_encrypted, dict) or not isinstance(vp_encrypted, dict):
                # VC revoked
                continue

            # Without a hash on both, nothing shows the presentation carries the
            # credential's current content.
            if not vc_encrypted.get("cipher_hash") or vc_encrypted.get("cipher_hash") != vp_encrypted.get("cipher_hash"):
                continue

            vp = await self._decrypt_resolved_json(vp_doc, identity)
            if not isinstance(vp, dict) or not isinstance(vp.get("type"), list):
                continue

            # Any key can sign; only a proof by the named issuer vouches for it.
            issuer = vp.get("issuer")
            if not isinstance(issuer, str) or not await self._verify_proof_by(vp, issuer):
                continue

            # The credential must live at the DID presented for it, or a holder
            # could copy a revoked one to a fresh asset. Credentials name their
            # asset in `id` (#948); earlier ones are bound by the issuer
            # controlling the asset.
            if "id" in vp:
                if vp["id"] != entry["vc"]:
                    continue
            elif (vc_doc.get("didDocument") or {}).get("controller") != issuer:
                continue

            # A credential vouches only for its subject, so it counts only when
            # the responder presents it about themselves. Anyone it was shown
            # to, or who reads a published copy, could present it otherwise.
            subject = vp.get("credentialSubject")
            if responder is None or not isinstance(subject, dict) or subject.get("id") != responder:
                continue

            presented.add(entry["vc"])
            accepted.append(vp)

        # Each request is met by at most one credential, and each credential
        # meets at most one request.
        assigned = _assign_requests([
            [index for index, vp in enumerate(accepted) if isinstance(request, dict) and self.credential_matches_request(vp, request)]
            for request in requests
        ])
        used = set(assigned)

        response["vps"] = [vp for index, vp in enumerate(accepted) if index in used]
        response["match"] = (
            responder is not None
            and all(index >= 0 for index in assigned)
            and not self._challenge_expired(challenge_doc, version_time)
        )
        if responder is not None:
            response["responder"] = responder
        return response

    @classmethod
    def _challenge_expired(cls, challenge_doc: dict[str, Any], at: str | None = None) -> bool:
        """A challenge can be answered, and its answers accepted, until its
        validUntil. The time checked is when the answer is verified (or the
        versionTime given), not the response's own creation time, which its
        author chooses."""
        import datetime as dt
        import time

        valid_until = (challenge_doc.get("didDocumentRegistration") or {}).get("validUntil")
        if not valid_until:
            return False
        # An expiry that cannot be read, such as a leap second, which the
        # Gatekeeper accepts, counts as passed.
        try:
            end = cls._parse_version_time(valid_until)
        except ValueError:
            return True
        now = dt.datetime.fromtimestamp(time.time(), dt.timezone.utc) if at is None else cls._parse_version_time(at)
        return now > end

    def _responder_of(self, response_doc: dict[str, Any]) -> str | None:
        """Who answered a challenge: the controller of the response, when the
        response is as it was created.

        A response's controller alone does not say. An asset's owner can
        transfer it to any identity, which signs nothing, and can replace its
        contents first. Nothing in the contents says either: they are encrypted
        to the challenger by a key made for the purpose, not by the responder's.
        The creation is signed by its controller and holds the contents that
        controller gave it. So a response that has had any version after its
        first has no responder and does not match: no later version shows who
        wrote what it holds.
        """
        try:
            version = int((response_doc.get("didDocumentMetadata") or {}).get("versionSequence"))
        except (TypeError, ValueError):
            return None
        if version != 1:
            return None
        return (response_doc.get("didDocument") or {}).get("controller") or None

    # --- DIDComm v2 ----------------------------------------------------------
    # Port of the TypeScript Keymaster DIDComm surface (see keymaster.ts). The
    # envelope crypto lives in didcomm_crypto (dc); these methods resolve DIDs to
    # keys and call it, and speak the mailbox-relay HTTP protocol.

    def _find_verification_method(self, doc: dict[str, Any], kid: str) -> dict[str, Any] | None:
        did = doc.get("didDocument", {}).get("id")
        if not did:
            return None
        target = _absolute_key_id(kid, did)
        for vm in doc.get("didDocument", {}).get("verificationMethod") or []:
            if vm.get("id") and _absolute_key_id(vm["id"], did) == target:
                return vm
        return None

    def _find_key_agreement_method(self, doc: dict[str, Any], kid: str) -> dict[str, Any] | None:
        # A key-agreement method may be listed in verificationMethod or, as DID
        # Core and did:peer:4 allow, embedded in keyAgreement itself.
        vm = self._find_verification_method(doc, kid)
        did = doc.get("didDocument", {}).get("id")
        if vm or not did:
            return vm
        target = _absolute_key_id(kid, did)
        for method in doc.get("didDocument", {}).get("keyAgreement") or []:
            if isinstance(method, dict) and _absolute_key_id(method.get("id"), did) == target:
                return method
        return None

    def _resolve_key_agreement(self, doc: dict[str, Any]) -> dict[str, Any]:
        refs = doc.get("didDocument", {}).get("keyAgreement") or []
        if not refs:
            raise KeymasterError("DID has no published keyAgreement key; call publish_didcomm first")
        # A JWE recipient kid must be a whole DID URL; did:peer:2 references
        # its methods relatively.
        ref = refs[0].get("id") if isinstance(refs[0], dict) else refs[0]
        if not isinstance(ref, str):
            raise KeymasterError("keyAgreement verification method not found")
        did = doc.get("didDocument", {}).get("id")
        kid = (_absolute_key_id(ref, did) if did else None) or ref
        vm = self._find_key_agreement_method(doc, kid)
        if not vm:
            raise KeymasterError("keyAgreement verification method not found")
        try:
            return {"kid": kid, "publicJwk": dc.normalize_x25519_public_key(vm)}
        except Exception as error:
            raise KeymasterError("keyAgreement verification method is not an X25519 key") from error

    async def _resolve_did_for_didcomm(self, did: str) -> dict[str, Any]:
        # did:key is resolved locally (deterministic); other methods go through
        # the gatekeeper, which has a universal-resolver fallback.
        if did.startswith("did:key:"):
            resolved = dc.did_key_to_x25519(did)
            return {
                "didDocument": {
                    "id": did,
                    "keyAgreement": [resolved["kid"]],
                    "verificationMethod": [
                        {"id": resolved["kid"], "controller": did, "type": "JsonWebKey2020", "publicKeyJwk": resolved["publicJwk"]}
                    ],
                }
            }
        # did:peer:2 is deterministic too, and universal resolvers often lack
        # the driver for it.
        if did.startswith("did:peer:2."):
            return {"didDocument": dc.resolve_did_peer_2(did)}
        # So is long-form did:peer:4, whose document is embedded after its hash.
        if did.startswith("did:peer:4"):
            return {"didDocument": dc.resolve_did_peer_4(did)}
        return await self.resolve_did(did)

    async def _node_didcomm_endpoint_uri(self) -> str | None:
        # The public DIDComm endpoint this node advertises (the same value
        # publish_didcomm auto-discovers), used to recognise mail bound for a
        # mailbox that lives here. Memoized; None when the node advertises none.
        if self._node_didcomm_endpoint is not _UNFETCHED:
            return self._node_didcomm_endpoint
        getter = getattr(self.gatekeeper, "get_didcomm_endpoint", None)
        if not getter:
            self._node_didcomm_endpoint = None
            return None
        try:
            self._node_didcomm_endpoint = await getter() or None
        except Exception:
            self._node_didcomm_endpoint = None
        return self._node_didcomm_endpoint

    @staticmethod
    def _same_didcomm_endpoint(a: str, b: str) -> bool:
        # Compare endpoints the way two publishers of the same node would write
        # them: case-insensitive scheme and host, trailing slashes ignored.
        def normalize(value: str) -> str:
            parsed = urlparse(value)
            if not parsed.scheme or not parsed.netloc:
                return value.rstrip("/")
            return f"{parsed.scheme.lower()}://{parsed.netloc.lower()}{parsed.path.rstrip('/')}"

        return normalize(a) == normalize(b)

    async def _resolve_didcomm_endpoint(self, did: str) -> dict[str, Any] | None:
        doc = await self._resolve_did_for_didcomm(did)
        service = next((s for s in doc.get("didDocument", {}).get("service") or [] if s.get("type") == "DIDCommMessaging"), None)
        if not service:
            return None
        endpoint = service.get("serviceEndpoint")
        if isinstance(endpoint, str):
            return {"uri": endpoint, "routingKeys": []}
        if isinstance(endpoint, dict) and isinstance(endpoint.get("uri"), str):
            return {"uri": endpoint["uri"], "routingKeys": endpoint.get("routingKeys") or []}
        return None

    async def _resolve_x25519_key(self, kid: str) -> dict[str, str]:
        doc = await self._resolve_did_for_didcomm(kid.split("#")[0])
        vm = self._find_key_agreement_method(doc, kid)
        if not vm:
            raise KeymasterError(f"key {kid} not found")
        try:
            return dc.normalize_x25519_public_key(vm)
        except Exception as error:
            raise KeymasterError(f"key {kid} is not an X25519 key") from error

    async def _resolve_routing_key(self, routing_key: str) -> dict[str, Any]:
        # A routing key may be a full key id (did#frag) or a bare DID (the
        # coordinate-mediation routing_did grant form, whose keyAgreement is used).
        if "#" in routing_key:
            return {"kid": routing_key, "publicJwk": await self._resolve_x25519_key(routing_key)}
        doc = await self._resolve_did_for_didcomm(routing_key)
        return self._resolve_key_agreement(doc)

    async def fetch_didcomm_key_pair(self, name: str | None = None) -> dict[str, dict[str, str]]:
        """DIDComm key agreement key, on SLIP-0010's Ed25519 ladder and converted.

        The conversion is the relationship did:key defines between a z6Mk key
        and the key agreement key it resolves to, so the pair stays inspectable
        against that method. Deterministic from the wallet seed and the
        identity's account, so it needs no backup of its own and any SLIP-0010
        wallet given the mnemonic finds the same key.
        """
        wallet = await self._load_stored_wallet()
        id_info = await self.fetch_id_info(name, wallet)
        seed = await self._bip39_seed(wallet)
        derived = slip10_ed25519_bytes(seed, f"m/44'/0'/{id_info['account']}'/1'/0'")
        return dc.generate_x25519_jwk(dc.ed25519_seed_to_x25519(derived))

    async def fetch_assertion_key_pair(self, name: str | None = None) -> dict[str, dict[str, str]]:
        """Ed25519 assertion key, on its own SLIP-0010 branch.

        Derived from the BIP39 seed rather than the BIP32 secp256k1 node, on a
        hardened path as SLIP-0010 requires for Ed25519. The account is the
        identity and the level below it separates key types: 1' key agreement,
        2' assertion. Signing keys stay on the BIP32 tree at change=0, where
        their index is the rotation counter.
        """
        wallet = await self._load_stored_wallet()
        id_info = await self.fetch_id_info(name, wallet)
        seed = await self._bip39_seed(wallet)
        return dc.generate_ed25519_jwk(slip10_ed25519_bytes(seed, f"m/44'/0'/{id_info['account']}'/2'/0'"))

    async def publish_assertion_key(self, name: str | None = None) -> bool:
        """Publish the Ed25519 key as a Multikey.

        eddsa-jcs-2022 requires the verification method to carry
        publicKeyMultibase; a strict verifier refuses the JsonWebKey2020 form
        the DIDComm key uses.
        """
        id_info = await self.fetch_id_info(name)
        did = id_info["did"]
        keypair = await self.fetch_assertion_key_pair(name)
        doc = await self.resolve_did(did)
        did_document = dict(doc.get("didDocument") or {})

        vm_id = f"{did}#key-assertion-1"

        # Compared as DID URLs, not strings: a document may already carry this
        # method relatively, and `#key-assertion-1` names the same key as the
        # absolute form. Filtering on the raw string would keep it and append a
        # duplicate beside it.
        def is_assertion_key(ref: Any) -> bool:
            return _absolute_key_id(ref, did) == vm_id

        verification_method = [
            vm for vm in did_document.get("verificationMethod") or [] if not is_assertion_key(vm.get("id"))
        ]
        verification_method.append({
            "id": vm_id,
            "controller": did,
            "type": "Multikey",
            "publicKeyMultibase": dc.ed25519_public_key_to_multikey(dc.ub64url(keypair["publicJwk"]["x"])),
        })
        did_document["verificationMethod"] = verification_method

        # Both relationships: assertionMethod for the credentials this identity
        # issues, authentication for the presentations it holds. A presentation
        # signed under authentication by a key listed only for assertionMethod
        # is one a conforming verifier rejects, so publishing for one and not
        # the other would leave presentations Archon-only.
        #
        # Added to each, not substituted for it: #key-1 is already there and
        # still signs everything Archon verifies itself. Nothing widens as a
        # result -- both gatekeeper ports authorize an operation against
        # verificationMethod[0] and never read these arrays.
        for relationship in ("assertionMethod", "authentication"):
            refs = [ref for ref in did_document.get(relationship) or [] if not is_assertion_key(ref)]
            refs.append(vm_id)
            did_document[relationship] = refs

        context = list(did_document.get("@context") or [])
        if MULTIKEY_CONTEXT not in context:
            did_document["@context"] = [*context, MULTIKEY_CONTEXT]

        return await self.update_did(did, {"didDocument": did_document})

    async def unpublish_assertion_key(self, name: str | None = None) -> bool:
        id_info = await self.fetch_id_info(name)
        did = id_info["did"]
        doc = await self.resolve_did(did)
        did_document = dict(doc.get("didDocument") or {})

        vm_id = f"{did}#key-assertion-1"

        def is_assertion_key(ref: Any) -> bool:
            return _absolute_key_id(ref, did) == vm_id

        verification_method = [
            vm for vm in did_document.get("verificationMethod") or [] if not is_assertion_key(vm.get("id"))
        ]

        if verification_method:
            did_document["verificationMethod"] = verification_method
        else:
            did_document.pop("verificationMethod", None)

        # Only this fragment leaves: unlike keyAgreement, both of these hold the
        # identity key too and deleting either wholesale would unpublish that.
        for relationship in ("assertionMethod", "authentication"):
            refs = [ref for ref in did_document.get(relationship) or [] if not is_assertion_key(ref)]

            if refs:
                did_document[relationship] = refs
            else:
                did_document.pop(relationship, None)

        # Only once nothing needs it: another Multikey may remain, and dropping
        # the context would leave its terms undefined.
        if not any(vm.get("type") == "Multikey" for vm in verification_method):
            context = [entry for entry in did_document.get("@context") or [] if entry != MULTIKEY_CONTEXT]

            if context:
                did_document["@context"] = context
            else:
                # Assigning only when something survives leaves the original
                # list in place, multikey entry and all.
                did_document.pop("@context", None)

        return await self.update_did(did, {"didDocument": did_document})

    async def publish_didcomm(self, endpoint: str | None = None, name: str | None = None, routing_keys: list[str] | None = None) -> bool:
        # When no endpoint is given, auto-discover the node's public DIDComm
        # relay endpoint from the gateway (as publish_lightning learns its public
        # host). A plain Gatekeeper returns nothing, so we publish the
        # key-agreement key only — pass an explicit endpoint to override.
        # If the node doesn't offer DIDComm, don't advertise a dead endpoint:
        # publish key-only (an explicit endpoint still overrides this).
        if endpoint is None:
            caps = await self.get_node_capabilities()
            if caps is None or caps.get("didcomm") is not False:
                getter = getattr(self.gatekeeper, "get_didcomm_endpoint", None)
                if getter:
                    try:
                        endpoint = await getter()
                    except Exception:
                        endpoint = None

        id_info = await self.fetch_id_info(name)
        did = id_info["did"]
        keypair = await self.fetch_didcomm_key_pair(name)
        doc = await self.resolve_did(did)
        did_document = dict(doc.get("didDocument") or {})

        vm_id = f"{did}#key-agreement-1"
        verification_method = [vm for vm in did_document.get("verificationMethod") or [] if vm.get("id") != vm_id]
        verification_method.append({"id": vm_id, "controller": did, "type": "JsonWebKey2020", "publicKeyJwk": keypair["publicJwk"]})
        did_document["verificationMethod"] = verification_method
        did_document["keyAgreement"] = [vm_id]

        service_id = f"{did}#didcomm"
        services = [s for s in did_document.get("service") or [] if s.get("id") != service_id]
        if endpoint:
            # Always the DIDComm v2 object form: didcomm-rust and the senders
            # built on it reject a bare string.
            service_endpoint = {"uri": endpoint, "accept": ["didcomm/v2"], "routingKeys": routing_keys or []}
            services.append({"id": service_id, "type": "DIDCommMessaging", "serviceEndpoint": service_endpoint})
        if services:
            did_document["service"] = services
        else:
            did_document.pop("service", None)

        return await self.update_did(did, {"didDocument": did_document})

    async def unpublish_didcomm(self, name: str | None = None) -> bool:
        id_info = await self.fetch_id_info(name)
        did = id_info["did"]
        doc = await self.resolve_did(did)
        did_document = dict(doc.get("didDocument") or {})

        vm_id = f"{did}#key-agreement-1"
        service_id = f"{did}#didcomm"
        verification_method = [vm for vm in did_document.get("verificationMethod") or [] if vm.get("id") != vm_id]
        if verification_method:
            did_document["verificationMethod"] = verification_method
        else:
            did_document.pop("verificationMethod", None)
        did_document.pop("keyAgreement", None)

        services = [s for s in did_document.get("service") or [] if s.get("id") != service_id]
        if services:
            did_document["service"] = services
        else:
            did_document.pop("service", None)

        return await self.update_did(did, {"didDocument": did_document})

    async def pack_didcomm(self, message: dict[str, Any], to: str | list[str], options: dict[str, Any] | None = None) -> str:
        options = options or {}
        recipient_dids = to if isinstance(to, list) else [to]
        if not recipient_dids:
            raise KeymasterError("At least one recipient is required")

        recipients = []
        for recipient_did in recipient_dids:
            recipient_doc = await self._resolve_did_for_didcomm(recipient_did)
            recipients.append(self._resolve_key_agreement(recipient_doc))

        id_info = await self.fetch_id_info(options.get("name"))
        did = id_info["did"]
        # Spread the caller's message first, then force the protocol-controlled
        # headers so a caller can't override typ/to (or smuggle a `from` into an
        # anoncrypt envelope). `from` is set below only for authcrypt.
        envelope = {
            **message,
            "id": message.get("id") or b64url(os.urandom(16)),
            "typ": "application/didcomm-plain+json",
            "to": recipient_dids,
        }
        envelope.pop("from", None)

        sender = None
        if not options.get("anoncrypt"):
            envelope["from"] = did
            own_doc = await self.resolve_did(did)
            own_ka = self._resolve_key_agreement(own_doc)
            ka = await self.fetch_didcomm_key_pair(options.get("name"))
            sender = {"kid": own_ka["kid"], "privateJwk": ka["privateJwk"]}

        signer = None
        if options.get("sign"):
            keypair = await self.fetch_key_pair(options.get("name"))
            if not keypair:
                raise KeymasterError("Unable to resolve signing key")
            own_doc = await self.resolve_did(did)
            sig_vm = next(iter(own_doc.get("didDocument", {}).get("verificationMethod") or []), None)
            if not sig_vm or not sig_vm.get("id"):
                raise KeymasterError("DID document has no signing verification method")
            signer_kid = f"{did}{sig_vm['id']}" if sig_vm["id"].startswith("#") else sig_vm["id"]
            signer = {"kid": signer_kid, "privateJwk": keypair["privateJwk"]}

        return dc.pack_didcomm_message(envelope, recipients, sender=sender, signer=signer, enc=options.get("encryption"))

    @staticmethod
    def _assert_sender_matches_envelope(message: Any, metadata: dict[str, Any]) -> None:
        # Authcrypt binds the sender to the envelope's `skid`; the plaintext `from`
        # header is just a claim inside it, and nothing else checks the two agree.
        # Without this, an authenticated sender can name any DID as `from` and every
        # consumer that trusts that header -- a wallet showing "authenticated", a
        # reply, an auto-response -- is addressing the wrong party.
        if not metadata.get("authenticated") or not metadata.get("sender"):
            return
        sender_from = message.get("from") if isinstance(message, dict) else None
        if not isinstance(sender_from, str) or not sender_from:
            return
        authenticated_did = metadata["sender"].split("#")[0]
        if sender_from != authenticated_did:
            raise KeymasterError(
                f"DIDComm sender mismatch: message claims {sender_from} but is authenticated as {authenticated_did}"
            )

    @staticmethod
    def _assert_signer_matches_sender(message: Any, metadata: dict[str, Any]) -> None:
        # DIDComm v2 requires a signed message's `from` to match the signer and,
        # when the message is also authcrypted, the signer to match the envelope's
        # sender ("Message Layer Addressing Consistency"). The signature proves only
        # who signed; without these checks an anoncrypt message signed by Mallory
        # could claim `from: alice` and still report nonRepudiation.
        signer = metadata.get("signer")
        if not signer:
            return
        signer_did = signer.split("#")[0]
        if isinstance(message, dict) and "from" in message and message["from"] != signer_did:
            raise KeymasterError(
                f"DIDComm signer mismatch: message claims {message['from']} but is signed by {signer_did}"
            )
        if metadata.get("authenticated") and metadata.get("sender"):
            authenticated_did = metadata["sender"].split("#")[0]
            if signer_did != authenticated_did:
                raise KeymasterError(
                    f"DIDComm signer mismatch: message is signed by {signer_did} but is authenticated as {authenticated_did}"
                )

    async def unpack_didcomm(self, packed: str, options: dict[str, Any] | None = None) -> dict[str, Any]:
        options = options or {}
        name = options.get("name")
        info = dc.get_envelope_info(packed)
        if info["type"] != "encrypted":
            raise KeymasterError("Not a DIDComm encrypted message")

        id_info = await self.fetch_id_info(name)
        own_doc = await self.resolve_did(id_info["did"])
        own_ka = self._resolve_key_agreement(own_doc)
        if own_ka["kid"] not in (info.get("kids") or []):
            raise KeymasterError("Message is not addressed to this identity")

        sender_key = None
        if info.get("skid"):
            sender_doc = await self._resolve_did_for_didcomm(info["skid"].split("#")[0])
            sender_vm = self._find_key_agreement_method(sender_doc, info["skid"])
            if not sender_vm:
                raise KeymasterError("Sender keyAgreement key not found")
            try:
                sender_key = dc.normalize_x25519_public_key(sender_vm)
            except Exception as error:
                raise KeymasterError("Sender keyAgreement key is not X25519") from error

        ka = await self.fetch_didcomm_key_pair(name)
        plaintext, _ = dc.unpack_encrypted(packed, {"kid": own_ka["kid"], "privateJwk": ka["privateJwk"]}, sender_key)
        text = plaintext.decode("utf-8")
        inner = json.loads(text)

        metadata = {
            "encrypted": True,
            "authenticated": info.get("alg") == "ECDH-1PU+A256KW",
            "nonRepudiation": False,
            "sender": info.get("skid"),
            "signer": None,
        }

        if isinstance(inner, dict) and inner.get("signatures"):
            jws_kid = (inner["signatures"][0].get("header") or {}).get("kid")
            if not jws_kid:
                raise KeymasterError("Signed message missing signer key id")
            signer_doc = await self.resolve_did(jws_kid.split("#")[0])
            signer_vm = self._find_verification_method(signer_doc, jws_kid)
            public_jwk = signer_vm.get("publicKeyJwk") if signer_vm else None
            if not public_jwk or public_jwk.get("kty") != "EC":
                raise KeymasterError("Signer key not found or not secp256k1")
            result = dc.verify_jws(text, public_jwk)
            metadata["nonRepudiation"] = True
            metadata["signer"] = jws_kid
            signed_message = json.loads(result["payload"].decode("utf-8"))
            self._assert_signer_matches_sender(signed_message, metadata)
            self._assert_sender_matches_envelope(signed_message, metadata)
            return {"message": signed_message, "metadata": metadata}

        self._assert_sender_matches_envelope(inner, metadata)
        return {"message": inner, "metadata": metadata}

    def _didcomm_gateway_base(self, override: str | None = None) -> str:
        # The local DIDComm gateway: Drawbridge's /didcomm proxy in front of the
        # relay, derived from the node URL the keymaster already uses.
        # Used for sending AND for reading our own mailbox; reading
        # must NOT use our published public endpoint (it may be an unreachable .onion).
        # An explicit endpoint wins.
        node_url = getattr(self.gatekeeper, "url", None)
        node_url = node_url.rstrip("/") if node_url else None
        base = override or (f"{node_url}/didcomm" if node_url else None)
        if not base:
            raise KeymasterError("cannot reach the DIDComm gateway: no node URL configured")
        return base.rstrip("/")

    async def get_node_capabilities(self) -> dict[str, bool] | None:
        # Fetch the node's capability manifest. None when the node exposes no manifest
        # (older node, or node URL is a bare gatekeeper) or the read fails — callers
        # then proceed lazily so we never regress against existing nodes. Public so
        # clients (wallet UIs) can gate optional-feature surfaces on the same signal
        # the gated operations use; None means "unknown", which callers treat as allowed.
        # A manifest or a 404 is memoized; a failed read is not, so the next call retries.
        if self._node_capabilities is not _UNFETCHED:
            return self._node_capabilities
        node_url = getattr(self.gatekeeper, "url", None)
        node_url = node_url.rstrip("/") if node_url else None
        if not node_url:
            self._node_capabilities = None
            return None
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:  # fail-fast, matches the JS client
                response = await client.get(f"{node_url}/api/v1/capabilities")
            if response.is_success:
                self._node_capabilities = response.json()
            elif response.status_code == 404:
                self._node_capabilities = None
        except Exception:
            pass  # unknown for now; leave unmemoized so a later call retries
        return None if self._node_capabilities is _UNFETCHED else self._node_capabilities

    async def _require_node_capability(self, capability: str, human_name: str) -> None:
        # Throw clearly when the node explicitly does not offer a capability. Unknown
        # (no manifest) is permissive — the op proceeds and fails later if truly absent.
        caps = await self.get_node_capabilities()
        if caps is not None and caps.get(capability) is False:
            raise KeymasterError(f"this node does not offer {human_name}")

    async def _didcomm_challenge_auth(self, client: httpx.AsyncClient, base: str, keypair: dict[str, dict[str, str]]) -> dict[str, str]:
        try:
            response = await client.get(f"{base}/api/v1/challenge")
        except (httpx.HTTPError, OSError):
            raise KeymasterError(f"could not reach the DIDComm gateway at {base}")
        if not response.is_success:
            raise KeymasterError(f"DIDComm gateway challenge request returned {response.status_code}")
        challenge = response.json()["challenge"]
        return {"challenge": challenge, "signature": sign_hash(hash_message(challenge), keypair["privateJwk"])}

    # A mediator named by a recipient's service, which must be reachable directly.
    async def _resolve_mediator(self, mediator_did: str, recipient_did: str) -> tuple[str, dict[str, Any]]:
        endpoint = await self._resolve_didcomm_endpoint(mediator_did)
        if not endpoint or endpoint["routingKeys"] or endpoint["uri"].startswith("did:"):
            raise KeymasterError(f"mediator {mediator_did} for {recipient_did} has no direct DIDCommMessaging endpoint")
        return endpoint["uri"], await self._resolve_routing_key(mediator_did)

    async def send_didcomm(self, message: dict[str, Any], to: str | list[str], options: dict[str, Any] | None = None) -> list[str]:
        # Pack + resolve + Forward-wrap here (crypto), then hand each sealed envelope
        # to the DIDComm service for delivery (egress + Tor). The egress is reached
        # through the node's gateway (Drawbridge's /didcomm proxy), derived from the
        # node URL the keymaster already uses.
        options = options or {}
        service_base = self._didcomm_gateway_base()
        await self._require_node_capability("didcomm", "DIDComm messaging")
        recipient_dids = to if isinstance(to, list) else [to]
        packed = await self.pack_didcomm(message, recipient_dids, options)

        keypair = await self.fetch_key_pair(options.get("name"))
        if not keypair:
            raise KeymasterError("unable to resolve signing key")
        sender_did = (await self.fetch_id_info(options.get("name")))["did"]

        ids: list[str] = []
        async with httpx.AsyncClient(timeout=30.0, follow_redirects=True) as client:
            for recipient_did in recipient_dids:
                endpoint = await self._resolve_didcomm_endpoint(recipient_did)
                if not endpoint:
                    raise KeymasterError(f"recipient {recipient_did} has no DIDCommMessaging endpoint")

                envelope = packed
                delivery_uri = endpoint["uri"]
                mediated = False
                # If the recipient is behind a mediator, wrap in a Forward to the routing key.
                if endpoint["routingKeys"]:
                    recipient_doc = await self._resolve_did_for_didcomm(recipient_did)
                    recipient_ka = self._resolve_key_agreement(recipient_doc)
                    routing = await self._resolve_routing_key(endpoint["routingKeys"][0])
                    envelope = dc.wrap_forward(packed, recipient_ka["kid"], {"kid": routing["kid"], "publicJwk": routing["publicJwk"]})
                    mediated = True
                # A service uri that is a DID names the recipient's mediator (the
                # coordinate-mediation routing_did): deliver to the mediator's own
                # endpoint, in a Forward for its key-agreement key whose next is
                # the recipient DID the mediator registered.
                elif endpoint["uri"].startswith("did:"):
                    delivery_uri, routing = await self._resolve_mediator(endpoint["uri"], recipient_did)
                    envelope = dc.wrap_forward(packed, recipient_did, {"kid": routing["kid"], "publicJwk": routing["publicJwk"]})
                    mediated = True

                # A recipient whose mailbox is on this node needs no egress: deposit
                # straight into the local relay. Without this, sending to your own
                # identity leaves the node and comes back -- and with an
                # auto-discovered .onion endpoint that means a full Tor round trip,
                # which fails outright on a node that runs no Tor. Mirror of
                # receive/mediate, which read the local gateway rather than the
                # published endpoint. Skipped when a mediator is in the path, whose
                # Forward envelope is addressed elsewhere by design.
                node_endpoint = await self._node_didcomm_endpoint_uri()
                if not mediated and node_endpoint and self._same_didcomm_endpoint(delivery_uri, node_endpoint):
                    local_response = await client.post(
                        f"{service_base}/api/v1/messages",
                        content=envelope,
                        headers={"Content-Type": "application/didcomm-encrypted+json"},
                    )
                    if local_response.status_code >= 400:
                        local_detail = None
                        try:
                            local_detail = local_response.json().get("error")
                        except Exception:
                            local_detail = None
                        local_suffix = f" ({local_detail})" if local_detail else ""
                        raise KeymasterError(
                            f"DIDComm delivery to {recipient_did} failed: {local_response.status_code}{local_suffix}"
                        )
                    ids.extend(local_response.json().get("ids") or [])
                    continue

                # Authenticated hand-off to the service (signed challenge proving
                # control of sender_did); it delivers the opaque envelope.
                try:
                    challenge_response = await client.get(f"{service_base}/api/v1/challenge")
                except (httpx.HTTPError, OSError):
                    raise KeymasterError(f"DIDComm delivery to {recipient_did} failed: could not reach the DIDComm gateway at {service_base}")
                if not challenge_response.is_success:
                    raise KeymasterError(f"DIDComm delivery to {recipient_did} failed: gateway challenge request returned {challenge_response.status_code}")
                challenge = challenge_response.json()["challenge"]
                signature = sign_hash(hash_message(challenge), keypair["privateJwk"])
                response = await client.post(
                    f"{service_base}/api/v1/deliver",
                    json={"did": sender_did, "challenge": challenge, "signature": signature, "endpoint": delivery_uri, "message": envelope},
                )
                if response.status_code >= 400:
                    # The status alone cannot tell a missing Tor proxy from a recipient
                    # that rejected the envelope -- the service says which in the body,
                    # so carry it through instead of discarding it.
                    detail = None
                    try:
                        detail = response.json().get("error")
                    except Exception:
                        detail = None
                    suffix = f" ({detail})" if detail else ""
                    raise KeymasterError(f"DIDComm delivery to {recipient_did} failed: {response.status_code}{suffix}")
                ids.extend(response.json().get("ids") or [])
        return ids

    async def receive_didcomm(self, options: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        # options["ack"] defaults to True so existing callers keep the
        # retrieve-and-delete behaviour. Pass ack=False to leave messages in the
        # mailbox and remove them later with ack_didcomm().
        options = options or {}
        name = options.get("name")
        id_info = await self.fetch_id_info(name)
        # Read our own mailbox through the local gateway, not our published public
        # endpoint (which may be an unreachable .onion). endpoint option still overrides.
        base = self._didcomm_gateway_base(options.get("endpoint"))
        if not options.get("endpoint"):
            await self._require_node_capability("didcomm", "DIDComm messaging")
        keypair = await self.fetch_key_pair(name)
        if not keypair:
            raise KeymasterError("unable to resolve signing key")

        results: list[dict[str, Any]] = []
        async with httpx.AsyncClient(timeout=30.0, follow_redirects=True) as client:
            auth = await self._didcomm_challenge_auth(client, base, keypair)
            fetch_response = await client.post(f"{base}/api/v1/messages/fetch", json={"did": id_info["did"], **auth})
            if fetch_response.status_code >= 400:
                raise KeymasterError(f"DIDComm fetch failed: {fetch_response.status_code}")
            messages = fetch_response.json().get("messages") or []

            handled: list[str] = []
            for entry in messages:
                try:
                    # The id travels with the result so a caller that defers the
                    # ack can name the messages it has stored.
                    unpacked = await self.unpack_didcomm(entry["message"], {"name": name})
                    unpacked["id"] = entry["id"]
                    results.append(unpacked)
                    # A token message stays until redeemed: it may be the only copy of
                    # the value. Only an explicit ack_didcomm of its id removes it.
                    if not dc_protocols.is_cashu_token_message(unpacked.get("message")):
                        handled.append(entry["id"])
                except Exception:
                    # Leave messages we can't unpack on the server for inspection/retry.
                    pass

            # Only an explicit False disables the ack, matching the JS
            # `options.ack !== false`; a None coming through an API boundary
            # must not silently retain messages.
            if handled and options.get("ack", True) is not False:
                ack = await self._didcomm_challenge_auth(client, base, keypair)
                await client.post(f"{base}/api/v1/messages/remove", json={"did": id_info["did"], **ack, "ids": handled})
        return results

    async def ack_didcomm(self, ids: list[str], options: dict[str, Any] | None = None) -> int:
        """Acknowledge (delete) mailbox messages by id.

        Split out from receive_didcomm so that "I decrypted it" and "I stored it"
        can be separate decisions; the server-side TTL remains the backstop for
        anything never acknowledged.
        """
        if not isinstance(ids, list):
            raise KeymasterError("Invalid parameter: ids")

        if not ids:
            return 0

        options = options or {}
        name = options.get("name")
        id_info = await self.fetch_id_info(name)
        base = self._didcomm_gateway_base(options.get("endpoint"))
        if not options.get("endpoint"):
            await self._require_node_capability("didcomm", "DIDComm messaging")
        keypair = await self.fetch_key_pair(name)
        if not keypair:
            raise KeymasterError("unable to resolve signing key")

        async with httpx.AsyncClient(timeout=30.0, follow_redirects=True) as client:
            auth = await self._didcomm_challenge_auth(client, base, keypair)
            response = await client.post(
                f"{base}/api/v1/messages/remove",
                json={"did": id_info["did"], **auth, "ids": ids},
            )
            if response.status_code >= 400:
                raise KeymasterError(f"DIDComm ack failed: {response.status_code}")
            # Report what the relay actually removed. Requested ids may be
            # duplicated, already acknowledged, or expired, so the count we
            # asked for is not the count that went away.
            removed = response.json().get("removed")
        return removed if removed is not None else 0

    async def mediate_didcomm(self, options: dict[str, Any] | None = None) -> dict[str, int]:
        options = options or {}
        name = options.get("name")
        id_info = await self.fetch_id_info(name)
        # Mediators read their own mailbox through the local gateway too. endpoint option overrides.
        base = self._didcomm_gateway_base(options.get("endpoint"))
        if not options.get("endpoint"):
            await self._require_node_capability("didcomm", "DIDComm messaging")
        keypair = await self.fetch_key_pair(name)
        if not keypair:
            raise KeymasterError("unable to resolve signing key")
        ka = await self.fetch_didcomm_key_pair(name)
        own_doc = await self.resolve_did(id_info["did"])
        own_ka = self._resolve_key_agreement(own_doc)

        relayed = 0
        skipped = 0
        async with httpx.AsyncClient(timeout=30.0, follow_redirects=True) as client:
            fetch_response = await client.post(
                f"{base}/api/v1/messages/fetch",
                json={"did": id_info["did"], **(await self._didcomm_challenge_auth(client, base, keypair))},
            )
            if fetch_response.status_code >= 400:
                raise KeymasterError(f"mediator fetch failed: {fetch_response.status_code}")
            messages = fetch_response.json().get("messages") or []

            handled: list[str] = []
            for entry in messages:
                try:
                    plaintext, _ = dc.unpack_encrypted(entry["message"], {"kid": own_ka["kid"], "privateJwk": ka["privateJwk"]})
                    forwarded = dc.parse_forward(plaintext.decode("utf-8"))["forwardedMessage"]
                    post = await client.post(
                        f"{base}/api/v1/messages",
                        content=forwarded,
                        headers={"Content-Type": "application/didcomm-encrypted+json"},
                    )
                    if post.status_code < 400:
                        relayed += 1
                        handled.append(entry["id"])
                    else:
                        skipped += 1
                except Exception:
                    skipped += 1

            if handled:
                ack = await self._didcomm_challenge_auth(client, base, keypair)
                await client.post(f"{base}/api/v1/messages/remove", json={"did": id_info["did"], **ack, "ids": handled})
        return {"relayed": relayed, "skipped": skipped}
