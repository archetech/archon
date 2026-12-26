from __future__ import annotations

import asyncio
from typing import Any
from urllib.parse import quote

import httpx


GATEKEEPER_TIMEOUT_SECONDS = 30.0
# The most DIDs that a Gatekeeper accepts in one request of
# ``POST /api/v1/dids/versions``, which refuses a DID named twice.
MAX_VERSIONS_DIDS = 100


def _segment(value: Any) -> str:
    """One value as one segment of a request's path.

    A value put into a path as it is can name another path: a slash starts a
    new segment, and a segment of dots is taken away with the one before it
    when the address is read. Encoded, it is one segment whatever it holds. A
    colon is left as it is, since it separates nothing in a path and DIDs and
    registry names are full of them.

    A value that is nothing but one or two dots cannot be a segment at all: no
    encoding of it arrives as itself, and another spelling of it would arrive
    as another name. It is refused before anything is sent.
    """
    text = str(value)
    if text in (".", ".."):
        raise ValueError(f'Invalid parameter: "{text}" cannot be part of a request\'s path')
    return quote(text, safe=":")


class GatekeeperTimeoutError(Exception):
    """Gatekeeper accepted the request but did not answer in time."""


class GatekeeperUnavailableError(Exception):
    """No response came back from Gatekeeper at all: refused, unresolvable, reset."""


class GatekeeperQueueFullError(Exception):
    """Gatekeeper refused an operation with 503 because the queue of its registry
    is full. A retry once the registry's mediator clears some of the queue can
    succeed."""


def _check_operation(response: httpx.Response) -> None:
    """The errors of a POST to /did. Gatekeeper answers a full queue with 503
    and the reason as text; Drawbridge passes it on as {"error": ...}."""
    if response.status_code == 503:
        try:
            reply = response.json()
            reason = reply.get("error") if isinstance(reply, dict) else None
        except ValueError:
            reason = response.text
        raise GatekeeperQueueFullError(reason if isinstance(reason, str) and reason
                                       else "Gatekeeper cannot accept the operation now")
    response.raise_for_status()


class _GatekeeperHTTP:
    """Translates httpx transport failures into the Gatekeeper errors above."""

    def __init__(self, client: httpx.AsyncClient):
        self._client = client

    async def get(self, url: str, **kwargs: Any) -> httpx.Response:
        return await self._send(self._client.get, url, **kwargs)

    async def post(self, url: str, **kwargs: Any) -> httpx.Response:
        return await self._send(self._client.post, url, **kwargs)

    async def delete(self, url: str, **kwargs: Any) -> httpx.Response:
        return await self._send(self._client.delete, url, **kwargs)

    # httpx's delete takes no body, which the Lightning unpublish route needs.
    async def delete_json(self, url: str, body: Any) -> httpx.Response:
        async def delete(target: str, **kwargs: Any) -> httpx.Response:
            return await self._client.request("DELETE", target, **kwargs)

        return await self._send(delete, url, json=body)

    async def aclose(self) -> None:
        await self._client.aclose()

    @staticmethod
    async def _send(method: Any, url: str, **kwargs: Any) -> httpx.Response:
        try:
            return await method(url, **kwargs)
        except httpx.TimeoutException as error:
            raise GatekeeperTimeoutError(
                f"Gatekeeper did not respond within {GATEKEEPER_TIMEOUT_SECONDS:g}s"
            ) from error
        except httpx.TransportError as error:
            raise GatekeeperUnavailableError(
                f"Gatekeeper unavailable: {str(error) or type(error).__name__}"
            ) from error


class GatekeeperClient:
    def __init__(self, base_url: str, api_key: str | None = None):
        api = base_url.rstrip("/")
        self.url = api
        self._api_key = api_key
        self._client = _GatekeeperHTTP(httpx.AsyncClient(
            base_url=f"{api}/api/v1", timeout=GATEKEEPER_TIMEOUT_SECONDS,
            headers={"X-Archon-Admin-Key": api_key} if api_key else {},
        ))

    def upstream_headers(self) -> dict[str, str]:
        """The credential this client sends to its configured upstream, for a caller
        that reaches another route of the same upstream, such as its /cashu mint."""
        return {"X-Archon-Admin-Key": self._api_key} if self._api_key else {}

    async def close(self) -> None:
        await self._client.aclose()

    async def connect(self, wait_until_ready: bool = True, interval_seconds: int = 5) -> None:
        if not wait_until_ready:
            return
        while True:
            try:
                if await self.is_ready():
                    return
            except Exception:
                pass
            await asyncio.sleep(interval_seconds)

    async def is_ready(self) -> bool:
        response = await self._client.get("/ready")
        response.raise_for_status()
        return bool(response.json())

    async def list_registries(self) -> list[str]:
        response = await self._client.get("/registries")
        response.raise_for_status()
        return response.json()

    async def create_did(self, operation: dict[str, Any]) -> str:
        response = await self._client.post("/did", json=operation)
        _check_operation(response)
        return response.json()

    async def resolve_did(self, did: str, options: dict[str, Any] | None = None) -> dict[str, Any]:
        response = await self._client.get(f"/did/{_segment(did)}", params=options or {})
        response.raise_for_status()
        return response.json()

    async def resolve_versions(self, dids: list[str]) -> list[list[dict[str, Any]]]:
        """Every version of each DID, oldest first, each as resolution
        returns it at that version (``POST /api/v1/dids/versions``). Each
        distinct DID is asked for once, in batches of ``MAX_VERSIONS_DIDS``,
        and each position gets the history read for its DID. Anything that is
        not a list of strings is sent as it is, so that the Gatekeeper
        refuses it."""
        if not isinstance(dids, list) or not all(isinstance(did, str) for did in dids):
            return await self._post_versions(dids)
        distinct = list(dict.fromkeys(dids))
        histories: dict[str, list[dict[str, Any]]] = {}
        for start in range(0, len(distinct), MAX_VERSIONS_DIDS):
            batch = distinct[start:start + MAX_VERSIONS_DIDS]
            histories.update(zip(batch, await self._post_versions(batch)))
        return [histories[did] for did in dids]

    async def _post_versions(self, dids: list[str]) -> list[list[dict[str, Any]]]:
        response = await self._client.post("/dids/versions", json={"dids": dids})
        response.raise_for_status()
        return response.json()

    async def resolve_version_id(self, version_id: str) -> dict[str, Any]:
        response = await self._client.get(f"/versions/{_segment(version_id)}")
        response.raise_for_status()
        return response.json()

    async def list_controlled_assets(
        self,
        controller: str,
        after: str | None = None,
        limit: int | None = None,
    ) -> dict[str, Any]:
        """A page of the assets that ``controller`` controls, in ascending DID
        order, from the node's controller index
        (``GET /api/v1/controllers/:did/assets``). The answer is
        ``{"assets": [...], "next": did}``, with ``next`` absent on the last
        page; pass it as ``after`` for the next."""
        params: dict[str, Any] = {}
        if after is not None:
            params["after"] = after
        if limit is not None:
            params["limit"] = limit
        response = await self._client.get(f"/controllers/{_segment(controller)}/assets", params=params)
        response.raise_for_status()
        return response.json()

    async def update_did(self, operation: dict[str, Any]) -> bool:
        response = await self._client.post("/did", json=operation)
        _check_operation(response)
        return bool(response.json())

    async def delete_did(self, operation: dict[str, Any]) -> bool:
        response = await self._client.post("/did", json=operation)
        _check_operation(response)
        return bool(response.json())

    async def get_block(self, registry: str, block: str | None = None) -> dict[str, Any] | None:
        path = f"/block/{_segment(registry)}/{_segment(block)}" if block else f"/block/{_segment(registry)}/latest"
        response = await self._client.get(path)
        response.raise_for_status()
        return response.json()

    async def search(self, query: dict[str, Any]) -> list[str]:
        response = await self._client.post("/query", json=query)
        response.raise_for_status()
        return response.json()

    async def add_data(self, data: bytes) -> str:
        response = await self._client.post(
            "/ipfs/data",
            content=data,
            headers={"Content-Type": "application/octet-stream"},
        )
        response.raise_for_status()
        return response.text

    async def get_data(self, cid: str) -> bytes | None:
        response = await self._client.get(f"/ipfs/data/{_segment(cid)}")
        if response.status_code == 404:
            return None
        response.raise_for_status()
        return response.content

    async def add_text(self, text: str) -> str:
        response = await self._client.post(
            "/ipfs/text",
            content=text,
            headers={"Content-Type": "text/plain"},
        )
        response.raise_for_status()
        return response.text

    async def get_text(self, cid: str) -> str | None:
        response = await self._client.get(f"/ipfs/text/{_segment(cid)}")
        if response.status_code == 404:
            return None
        response.raise_for_status()
        return response.text

    async def create_lightning_wallet(self, name: str) -> dict[str, Any]:
        response = await self._client.post("/lightning/wallet", json={"name": name})
        response.raise_for_status()
        return response.json()

    async def get_lightning_balance(self, invoice_key: str) -> dict[str, Any]:
        response = await self._client.post("/lightning/balance", json={"invoiceKey": invoice_key})
        response.raise_for_status()
        return response.json()

    async def create_lightning_invoice(self, invoice_key: str, amount: int, memo: str) -> dict[str, Any]:
        response = await self._client.post("/lightning/invoice", json={"invoiceKey": invoice_key, "amount": amount, "memo": memo})
        response.raise_for_status()
        return response.json()

    async def pay_lightning_invoice(self, admin_key: str, bolt11: str) -> dict[str, Any]:
        response = await self._client.post("/lightning/pay", json={"adminKey": admin_key, "bolt11": bolt11})
        response.raise_for_status()
        return response.json()

    async def check_lightning_payment(self, invoice_key: str, payment_hash: str) -> dict[str, Any]:
        response = await self._client.post("/lightning/payment", json={"invoiceKey": invoice_key, "paymentHash": payment_hash})
        response.raise_for_status()
        return response.json()

    async def publish_lightning(self, did: str, invoice_key: str, proof: dict[str, Any]) -> dict[str, Any]:
        response = await self._client.post("/lightning/publish", json={"did": did, "invoiceKey": invoice_key, "proof": proof})
        response.raise_for_status()
        return response.json()

    # `authority` is `{"proof": ...}`, or `{"deactivated": <full DID>}` for a
    # DID whose confirmed document is deactivated.
    async def unpublish_lightning(self, did: str, authority: dict[str, Any]) -> bool:
        response = await self._client.delete_json(f"/lightning/publish/{_segment(did)}", authority)
        response.raise_for_status()
        return bool(response.json().get("ok"))

    async def get_didcomm_endpoint(self) -> str | None:
        # The node's public DIDComm relay endpoint, or None if unconfigured or
        # the gateway doesn't expose it (e.g. a plain Gatekeeper).
        try:
            response = await self._client.get("/didcomm-endpoint")
            response.raise_for_status()
            return response.json().get("endpoint") or None
        except Exception:
            return None

    async def get_cashu_mint(self) -> str | None:
        # The node mint's public URL, or None if the node runs no mint, its
        # public host is not https, or the gateway doesn't expose it.
        try:
            response = await self._client.get("/cashu-mint")
            response.raise_for_status()
            return response.json().get("url") or None
        except Exception:
            return None

    async def get_memeplex_publication(self, did: str) -> dict[str, Any]:
        """The node's Memeplex indexer's answer for one object, read through
        Drawbridge's public ``/memeplex`` mount, which is beside the node's API
        and not under it: ``status`` and ``body`` whatever the status. Only a
        request that got no answer at all raises. The caller tells the
        indexer's own answers (a publication, or 404 with the reason
        ``no-publication``) from Drawbridge's (501 when the node runs no
        indexer, 502 when the indexer did not answer)."""
        response = await self._client.get(f"{self.url}/memeplex/api/v1/publications/{_segment(did)}")
        try:
            body: Any = response.json()
        except ValueError:
            body = response.text
        return {"status": response.status_code, "body": body}

    async def zap_lightning(self, admin_key: str, did: str, amount: int, memo: str | None = None) -> dict[str, Any]:
        response = await self._client.post("/lightning/zap", json={"adminKey": admin_key, "did": did, "amount": amount, "memo": memo})
        response.raise_for_status()
        return response.json()

    async def get_lightning_payments(self, admin_key: str) -> list[dict[str, Any]]:
        response = await self._client.post("/lightning/payments", json={"adminKey": admin_key})
        response.raise_for_status()
        data = response.json()
        return data.get("payments", [])
