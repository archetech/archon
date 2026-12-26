"""What a wallet or identity backup contains, and how recovery rebuilds an
identity's ``owned`` list. Mirrors ``packages/keymaster/src/backups.ts``; both
ports run ``tests/fixtures/wallet-backup-vectors.json``."""

from __future__ import annotations

import json
from typing import Any

# The largest operation a Gatekeeper accepts by default, measured as the length
# of its JSON. A backup is a single create operation, so it must fit.
BACKUP_LIMIT = 64 * 1024

# The data field of a backup asset that holds a backup without ``owned`` lists.
# Keymasters before it read only ``backup``, so they find no backup in such an
# asset and refuse it instead of restoring identities with empty lists.
BACKUP_FIELD = "backupV2"
LEGACY_BACKUP_FIELD = "backup"


def _compact(value: Any) -> str:
    return json.dumps(value, separators=(",", ":"))


def _without_owned(id_info: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in id_info.items() if key != "owned"}


def wallet_for_backup(wallet: dict[str, Any]) -> dict[str, Any]:
    """A copy of the wallet with each identity's ``owned`` list left out and
    everything else kept. The wallet is not changed. A backup is version 2 even
    when the wallet keeps its lists in an owned store (version 3), since a
    backup never holds the lists either way."""
    ids = {name: _without_owned(info) for name, info in (wallet.get("ids") or {}).items()}
    copy = {**wallet, "ids": ids}
    if copy.get("version") == 3:
        copy["version"] = 2
    return copy


def id_for_backup(name: str, id_info: dict[str, Any]) -> dict[str, Any]:
    """What an identity backup encrypts: its name and a copy of its IDInfo
    without ``owned``."""
    return {"name": name, "id": _without_owned(id_info)}


def backup_in(data: Any) -> tuple[str, bool] | None:
    """The encrypted backup in a backup asset's data, and whether it is the
    older form that still carries ``owned`` lists."""
    if not isinstance(data, dict):
        return None
    if isinstance(data.get(BACKUP_FIELD), str):
        return data[BACKUP_FIELD], False
    if isinstance(data.get(LEGACY_BACKUP_FIELD), str):
        return data[LEGACY_BACKUP_FIELD], True
    return None


def backup_operation_size(payload: str, controller: str, registry: str, blockid: str | None = None) -> int:
    """The length of the JSON of the create operation that stores ``payload``,
    with a proof of the usual shape. Its timestamps have microseconds, as
    the operations and proofs this port writes do."""
    operation: dict[str, Any] = {
        "type": "create",
        "created": "1970-01-01T00:00:00.000000Z",
    }
    if blockid is not None:
        operation["blockid"] = blockid
    operation.update({
        "registration": {"version": 1, "type": "asset", "registry": registry},
        "controller": controller,
        "data": {BACKUP_FIELD: payload},
        "proof": {
            "type": "DataIntegrityProof",
            "cryptosuite": "archon-ecdsa-secp256k1-jcs-2026",
            "created": "1970-01-01T00:00:00.000000Z",
            "verificationMethod": f"{controller}#key-1",
            "proofPurpose": "capabilityInvocation",
            "proofValue": "x" * 86,
        },
    })
    return len(_compact(operation))


def largest_wallet_field(wallet: dict[str, Any]) -> str:
    """The field that takes the most space in a wallet backup, named by its
    path, such as ``ids.Alice.dmail`` or ``aliases``."""
    largest = ("", -1)
    for key, value in wallet.items():
        if key != "ids":
            size = len(_compact(value))
            if size > largest[1]:
                largest = (key, size)
    for name, info in (wallet.get("ids") or {}).items():
        for field, value in info.items():
            size = len(_compact(value))
            if size > largest[1]:
                largest = (f"ids.{name}.{field}", size)
    return largest[0]


def largest_id_field(id_info: dict[str, Any]) -> str:
    """The field of an identity that takes the most space in its backup."""
    largest = ("", -1)
    for field, value in id_info.items():
        size = len(_compact(value))
        if size > largest[1]:
            largest = (field, size)
    return largest[0]


def vouched_for(controller: str, doc: dict[str, Any] | None) -> bool:
    """Whether a DID in a wallet's or an old backup's ``owned`` list may stay in
    an identity's rebuilt list. A DID that does not resolve (``None``, or an
    error in the resolution) is kept, since the node may not have synced it
    yet. One that resolves must be controlled by the identity, not deactivated
    and without ``validUntil``."""
    if not doc or (doc.get("didResolutionMetadata") or {}).get("error"):
        return True
    if (doc.get("didDocumentMetadata") or {}).get("deactivated"):
        return False
    if (doc.get("didDocumentRegistration") or {}).get("validUntil"):
        return False
    return (doc.get("didDocument") or {}).get("controller") == controller


def rebuild_owned(
    controller: str,
    index: list[str] | None,
    lists: list[list[str]],
    documents: dict[str, dict[str, Any] | None],
    revoking: list[str] | None = None,
) -> list[str]:
    """An identity's rebuilt ``owned`` list: the index's assets (``None`` when
    the index could not be read), then the DIDs of the other lists that are
    vouched for, each once, without any DID whose deletion waits to be
    anchored. When the index could not be read, the list is incomplete, and
    nothing is removed from the other lists."""
    leave_out = set(revoking or [])
    indexed = set(index or [])
    owned: dict[str, None] = {}
    for did in index or []:
        owned[did] = None
    for items in lists:
        for did in items:
            if index is None or did in indexed or vouched_for(controller, documents.get(did)):
                owned[did] = None
    return [did for did in owned if did not in leave_out]


async def for_each_controller_page(gatekeeper: Any, controller: str, on_page: Any) -> None:
    """Reads the controller index for ``controller`` page by page, awaiting
    ``on_page`` with each page's assets before the next page is read. Raises
    when the Gatekeeper lacks the route or any page fails."""
    after: str | None = None
    while True:
        page = await gatekeeper.list_controlled_assets(controller, after=after)
        if not isinstance(page, dict) or not isinstance(page.get("assets"), list):
            raise ValueError("Invalid controller index page")
        await on_page(list(page["assets"]))
        following = page.get("next")
        if not following:
            return
        if following == after:
            raise ValueError("Controller index cursor did not advance")
        after = following


async def read_controller_index(gatekeeper: Any, controller: str) -> list[str]:
    """Every asset the controller index lists for ``controller``, read page by page."""
    assets: list[str] = []

    async def collect(page: list[str]) -> None:
        assets.extend(page)

    await for_each_controller_page(gatekeeper, controller, collect)
    return assets
