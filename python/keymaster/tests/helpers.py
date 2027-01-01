from __future__ import annotations

import asyncio
from copy import deepcopy
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import json
import re
from typing import Any

from keymaster import Keymaster
from keymaster.owned import MemoryOwnedStore


MOCK_JSON = {
    "key": "value",
    "list": [1, 2, 3],
    "obj": {"name": "some object"},
}

MOCK_SCHEMA = {
    "$schema": "http://json-schema.org/draft-07/schema#",
    "type": "object",
    "properties": {
        "email": {"type": "string", "format": "email"},
    },
    "required": ["email"],
}


def run(coro: Any) -> Any:
    return asyncio.run(coro)


class FakeWalletStore:
    def __init__(self) -> None:
        self.wallet: dict[str, Any] | None = None
        self.owned = MemoryOwnedStore()

    def save_wallet(self, wallet: dict[str, Any], overwrite: bool = False) -> bool:
        if self.wallet is not None and not overwrite:
            return False
        self.wallet = deepcopy(wallet)
        return True

    def load_wallet(self) -> dict[str, Any] | None:
        return deepcopy(self.wallet)


class FakeGatekeeper:
    def __init__(self, registries: list[str] | None = None) -> None:
        self.registries = registries or ["local", "hyperswarm", "BTC:signet"]
        self.url = "http://test-drawbridge"
        # The proof sent with each Lightning publish and unpublish, in order.
        self.lightning_proofs: list[dict[str, Any]] = []
        self.lightning_unpublications: list[dict[str, Any]] = []
        self.docs: dict[str, dict[str, Any]] = {}
        self.data_blobs: dict[str, bytes] = {}
        self.text_blobs: dict[str, str] = {}
        self._counter = 0
        self._operation_dids: dict[str, str] = {}
        # Every operation as it was handed over, proof included, for tests about
        # what a wallet emits rather than what the gatekeeper makes of it.
        self.operations: list[dict[str, Any]] = []
        # Each version as it was applied. Selectors are ignored, and the current
        # version returned, unless a test opts in to historical resolution.
        self.history: dict[str, list[dict[str, Any]]] = {}
        self.historical = False
        # When set, the time recorded for the next operations instead of the
        # operation's own timestamp.
        self.now: str | None = None
        # The page size of list_controlled_assets when the caller names none.
        self.index_page_limit = 1000

    def _operation_time(self, operation: dict[str, Any], field: str | None) -> str:
        if self.now:
            return self.now
        value = operation.get(field) if field == "created" else (operation.get("proof") or {}).get("created")
        return value or datetime.now(timezone.utc).isoformat()

    def _record(self, did: str) -> None:
        self.history.setdefault(did, []).append(deepcopy(self.docs[did]))

    async def list_registries(self) -> list[str]:
        return list(self.registries)

    async def get_block(self, registry: str, block: str | None = None) -> dict[str, Any] | None:
        _ = block
        if registry not in self.registries:
            return None
        return {"hash": f"block-{registry}"}

    async def create_did(self, operation: dict[str, Any]) -> str:
        self.operations.append(deepcopy(operation))
        operation_payload = {key: value for key, value in operation.items() if key != "proof"}
        operation_key = hashlib.sha256(
            json.dumps(operation_payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
        ).hexdigest()
        did = self._operation_dids.get(operation_key)
        if did is not None and did in self.docs:
            return did

        self._counter += 1
        did = f"did:test:{self._counter:04d}"
        self._operation_dids[operation_key] = did
        registration = deepcopy(operation["registration"])

        if registration.get("type") == "agent":
            did_document = {
                "id": did,
                "verificationMethod": [
                    {
                        "id": "#key-1",
                        "controller": did,
                        "publicKeyJwk": deepcopy(operation["publicJwk"]),
                    }
                ],
                "authentication": ["#key-1"],
                "assertionMethod": ["#key-1"],
            }
            did_document_data: dict[str, Any] = {}
        else:
            did_document = {
                "id": did,
                "controller": operation["controller"],
            }
            did_document_data = deepcopy(operation.get("data") or {})

        self.docs[did] = {
            "didResolutionMetadata": {},
            "didDocument": did_document,
            "didDocumentData": did_document_data,
            "didDocumentMetadata": {
                "created": self._operation_time(operation, "created"),
                "versionId": f"{did}#1",
                "versionSequence": 1,
                "deactivated": False,
            },
            "didDocumentRegistration": registration,
        }
        self._record(did)

        return did

    async def resolve_did(self, did: str, options: dict[str, Any] | None = None) -> dict[str, Any]:
        if did not in self.docs:
            return {
                "didResolutionMetadata": {"error": "notFound"},
                "didDocumentMetadata": {},
            }
        options = options or {}
        version_id = options.get("versionId")
        if version_id:
            # Each version is found by its ID, as Gatekeeper finds it, whether
            # or not the test opts in to historical resolution.
            for version in self.history.get(did, []):
                if version["didDocumentMetadata"].get("versionId") == version_id:
                    return deepcopy(version)
            return {
                "didResolutionMetadata": {"error": "notFound"},
                "didDocumentMetadata": {},
            }
        version_time = options.get("versionTime")
        version_sequence = options.get("versionSequence")
        if not self.historical or (not version_time and not version_sequence):
            return deepcopy(self.docs[did])

        # Like Gatekeeper: a time bound never excludes the create version, and
        # a sequence the history does not reach is not found.
        def parse(value: str) -> datetime:
            value = re.sub(r"(\.\d{6})\d+", r"\1", value.upper())
            return datetime.fromisoformat(value[:-1] + "+00:00" if value.endswith("Z") else value)

        versions = self.history[did]
        selected = versions[0]
        reached = 1
        for number, version in enumerate(versions[1:], start=2):
            metadata = version["didDocumentMetadata"]
            if version_time and parse(metadata.get("deleted") or metadata["updated"]) > parse(version_time):
                break
            if version_sequence and number > int(version_sequence):
                break
            selected = version
            reached = number
        if version_sequence and reached != int(version_sequence):
            return {
                "didResolutionMetadata": {"error": "notFound"},
                "didDocumentMetadata": {},
            }
        return deepcopy(selected)

    async def update_did(self, operation: dict[str, Any]) -> bool:
        self.operations.append(deepcopy(operation))
        did = operation["did"]
        current = deepcopy(self.docs[did])
        doc_update = deepcopy(operation.get("doc") or {})

        if "didDocument" in doc_update:
            current["didDocument"] = deepcopy(doc_update["didDocument"])
        elif any(key in doc_update for key in ("id", "controller", "verificationMethod", "authentication", "assertionMethod")):
            current["didDocument"] = deepcopy(doc_update)

        if "didDocumentData" in doc_update:
            current["didDocumentData"] = deepcopy(doc_update["didDocumentData"])
        elif any(key in doc_update for key in ("schema", "group", "encrypted", "challenge", "backup", "name")):
            current["didDocumentData"] = deepcopy(doc_update)

        if "didDocumentRegistration" in doc_update:
            current["didDocumentRegistration"] = deepcopy(doc_update["didDocumentRegistration"])

        if "didDocumentMetadata" in doc_update:
            metadata = deepcopy(doc_update["didDocumentMetadata"])
            metadata.setdefault("deactivated", current["didDocumentMetadata"].get("deactivated", False))
            current["didDocumentMetadata"] = metadata

        next_sequence = current["didDocumentMetadata"].get("versionSequence", 1) + 1
        current["didDocumentMetadata"]["versionSequence"] = next_sequence
        current["didDocumentMetadata"]["versionId"] = f"{did}#{next_sequence}"
        current["didDocumentMetadata"].setdefault("created", datetime.now(timezone.utc).isoformat())
        current["didDocumentMetadata"]["updated"] = self._operation_time(operation, None)

        self.docs[did] = current
        self._record(did)
        return True

    async def delete_did(self, operation: dict[str, Any]) -> bool:
        did = operation["did"]
        current = deepcopy(self.docs[did])
        next_sequence = current["didDocumentMetadata"].get("versionSequence", 1) + 1
        current["didDocumentMetadata"]["versionSequence"] = next_sequence
        current["didDocumentMetadata"]["versionId"] = f"{did}#{next_sequence}"
        current["didDocumentMetadata"]["deactivated"] = True
        current["didDocument"] = {"id": did}
        current["didDocumentData"] = {}
        current["didDocumentMetadata"].pop("updated", None)
        current["didDocumentMetadata"]["deleted"] = self._operation_time(operation, None)
        self.docs[did] = current
        self._record(did)
        return True

    async def resolve_versions(self, dids: list[str]) -> list[list[dict[str, Any]]]:
        return [deepcopy(self.history.get(did, [])) for did in dids]

    async def list_controlled_assets(
        self, controller: str, after: str | None = None, limit: int | None = None,
    ) -> dict[str, Any]:
        # Like the Gatekeeper's controller index: assets only, not deactivated,
        # without validUntil, in ascending DID order and paged by the last DID.
        limit = limit or self.index_page_limit
        assets = sorted(
            did for did, doc in self.docs.items()
            if (doc.get("didDocumentRegistration") or {}).get("type") == "asset"
            and not (doc.get("didDocumentRegistration") or {}).get("validUntil")
            and not (doc.get("didDocumentMetadata") or {}).get("deactivated")
            and (doc.get("didDocument") or {}).get("controller") == controller
        )
        if after:
            assets = [did for did in assets if did > after]
        page = assets[:limit]
        return {"assets": page, "next": page[-1]} if len(assets) > limit else {"assets": page}

    async def search(self, query: dict[str, Any]) -> list[str]:
        where = query.get("where") or {}
        clause = where.get("notice.to[*]") or {}
        recipients = clause.get("$in") or []
        if not recipients:
            return []

        matches: list[str] = []
        for did, doc in self.docs.items():
            notice = (doc.get("didDocumentData") or {}).get("notice")
            if not isinstance(notice, dict):
                continue

            to_list = notice.get("to") or []
            if any(recipient in to_list for recipient in recipients):
                matches.append(did)

        return matches

    async def add_data(self, data: bytes) -> str:
        cid = hashlib.sha256(data).hexdigest()
        self.data_blobs[cid] = bytes(data)
        return cid

    async def get_data(self, cid: str) -> bytes | None:
        return self.data_blobs.get(cid)

    async def add_text(self, text: str) -> str:
        cid = hashlib.sha256(text.encode("utf-8")).hexdigest()
        self.text_blobs[cid] = text
        return cid

    async def get_text(self, cid: str) -> str | None:
        return self.text_blobs.get(cid)

    async def create_lightning_wallet(self, name: str) -> dict[str, Any]:
        url_key = self.url.rsplit("/", 1)[-1]
        return {
            "walletId": f"wallet-{url_key}-{name}",
            "adminKey": f"admin-{url_key}-{name}",
            "invoiceKey": f"invoice-{url_key}-{name}",
        }

    async def get_lightning_balance(self, invoice_key: str) -> dict[str, Any]:
        return {"balance": 1000, "invoiceKey": invoice_key}

    async def create_lightning_invoice(self, invoice_key: str, amount: int, memo: str) -> dict[str, Any]:
        return {"paymentRequest": f"lnbc{amount}", "paymentHash": f"hash-{invoice_key}", "memo": memo}

    async def pay_lightning_invoice(self, admin_key: str, bolt11: str) -> dict[str, Any]:
        return {"paymentHash": f"paid-{admin_key}", "bolt11": bolt11}

    async def check_lightning_payment(self, invoice_key: str, payment_hash: str) -> dict[str, Any]:
        return {"paid": True, "status": "complete", "preimage": f"preimage-{invoice_key}", "paymentHash": payment_hash}

    async def publish_lightning(self, did: str, invoice_key: str, proof: dict[str, Any]) -> dict[str, Any]:
        self.lightning_proofs.append(proof)
        return {"ok": True, "publicHost": self.url, "did": did, "invoiceKey": invoice_key}

    async def unpublish_lightning(self, did: str, authority: dict[str, Any]) -> bool:
        _ = did
        self.lightning_unpublications.append(authority)
        if "proof" in authority:
            self.lightning_proofs.append(authority["proof"])
        return True

    async def zap_lightning(self, admin_key: str, did: str, amount: int, memo: str | None = None) -> dict[str, Any]:
        return {"paymentHash": f"zap-{admin_key}", "did": did, "amount": amount, "memo": memo}

    async def get_lightning_payments(self, admin_key: str) -> list[dict[str, Any]]:
        return [{"paymentHash": f"hash-{admin_key}", "amount": 100, "fee": 0, "memo": "received", "pending": False}]


@dataclass
class TestBed:
    keymaster: Keymaster
    gatekeeper: FakeGatekeeper
    wallet_store: FakeWalletStore


def make_testbed(passphrase: str = "passphrase") -> TestBed:
    gatekeeper = FakeGatekeeper()
    wallet_store = FakeWalletStore()
    keymaster = Keymaster(
        gatekeeper=gatekeeper,
        wallet_store=wallet_store,
        passphrase=passphrase,
    )
    # FakeWalletStore starts empty, so the test bed provisions the way any
    # surface that expects to run without a wallet does.
    run(keymaster.load_or_create_wallet())
    return TestBed(keymaster=keymaster, gatekeeper=gatekeeper, wallet_store=wallet_store)
