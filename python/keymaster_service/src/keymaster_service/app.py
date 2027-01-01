from __future__ import annotations

from collections import deque
from contextlib import asynccontextmanager
import hmac
import re
import json
import logging
import time
from typing import Annotated, Any

import httpx
from fastapi import APIRouter, Body, Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse, Response
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest
from starlette.middleware.base import BaseHTTPMiddleware

from keymaster.cashu import CashuUnavailableError
from keymaster.core import KeymasterError, UnknownIDError, WalletNotFoundError
from keymaster.gatekeeper_client import GatekeeperQueueFullError, GatekeeperTimeoutError, GatekeeperUnavailableError
from keymaster.memeplex import MemeplexUnavailableError

from .metrics import (
    http_request_duration_seconds,
    http_requests_total,
    normalize_path,
    set_service_version_info,
)
from .config import parse_size
from .service import service, settings


logging.basicConfig(level=logging.INFO)
LOGGER = logging.getLogger(__name__)


def parse_options_header(request: Request) -> dict[str, Any]:
    options_header = request.headers.get("x-options") or "{}"
    return json.loads(options_header) if options_header else {}


def apply_content_length(options: dict[str, Any], request: Request) -> dict[str, Any]:
    if options.get("bytes"):
        return options
    content_length = request.headers.get("content-length")
    if not isinstance(content_length, str):
        return options

    try:
        parsed_bytes = int(content_length)
    except ValueError:
        return options
    if parsed_bytes >= 0:
        options["bytes"] = parsed_bytes
    return options


def parse_resolve_options(request: Request) -> dict[str, Any]:
    options: dict[str, Any] = {}
    for key, value in request.query_params.items():
        if isinstance(value, str) and value:
            options[key] = value
    return options


@asynccontextmanager
async def lifespan(_: FastAPI):
    LOGGER.info("Keymaster server v%s (%s) running on %s:%s", settings.service_version, settings.git_commit, settings.bind_address, settings.keymaster_port)
    LOGGER.info("Keymaster server persisting to %s", settings.keymaster_db)
    set_service_version_info(settings.service_version, settings.git_commit)
    await service.startup()
    try:
        yield
    finally:
        await service.shutdown()


class _PrometheusMiddleware(BaseHTTPMiddleware):
    """Record HTTP request count and duration for every response.

    Mirrors the express middleware in services/keymaster/server/src/keymaster-api.ts
    so the same Prometheus dashboards work against either flavor.
    """

    async def dispatch(self, request: Request, call_next):  # type: ignore[override]
        start = time.perf_counter()
        try:
            response = await call_next(request)
            status_code = response.status_code
        except Exception:
            duration = time.perf_counter() - start
            route = normalize_path(request.url.path)
            labels = {"method": request.method, "route": route, "status": "500"}
            http_requests_total.labels(**labels).inc()
            http_request_duration_seconds.labels(**labels).observe(duration)
            raise
        duration = time.perf_counter() - start
        route = normalize_path(request.url.path)
        labels = {
            "method": request.method,
            "route": route,
            "status": str(status_code),
        }
        http_requests_total.labels(**labels).inc()
        http_request_duration_seconds.labels(**labels).observe(duration)
        return response


app = FastAPI(lifespan=lifespan)
app.add_middleware(_PrometheusMiddleware)
public_api = APIRouter(prefix="/api/v1")


# Status by error class: a bad request is 400, a not-found is 404, an
# unexpected failure is 500. Without these a KeymasterError -- which a caller's
# bad input raises -- falls through to the generic handler below and returns
# 500, so a client sees a server error for its own mistake. The JS service
# assigns these per route and does so inconsistently (some client errors return
# 500 there); this classifies by exception type instead, which is the behaviour
# both services should converge on -- see #1103. The subclass handlers win over
# the base one because FastAPI matches the most specific registered type.
@app.exception_handler(WalletNotFoundError)
@app.exception_handler(UnknownIDError)
async def keymaster_not_found_handler(_: Request, exc: KeymasterError):
    return JSONResponse(status_code=404, content={"error": str(exc)})


# KeymasterServiceError is an alias of KeymasterError (runtime.py), so a handler
# for it would register the same class again and overwrite this one; it is
# raised only at startup, never per-request, so this base handler covers every
# KeymasterError a request can produce. A genuinely unexpected error is not a
# KeymasterError and falls through to the generic 500 handler below.
@app.exception_handler(KeymasterError)
async def keymaster_bad_request_handler(_: Request, exc: KeymasterError):
    return JSONResponse(status_code=400, content={"error": str(exc)})


# An unreachable mint is an upstream outage, as for Gatekeeper below.
@app.exception_handler(CashuUnavailableError)
async def cashu_unavailable_handler(_: Request, exc: CashuUnavailableError):
    return JSONResponse(status_code=503, content={"error": str(exc)})


# As is a node's Memeplex indexer that cannot be reached.
@app.exception_handler(MemeplexUnavailableError)
async def memeplex_unavailable_handler(_: Request, exc: MemeplexUnavailableError):
    return JSONResponse(status_code=503, content={"error": str(exc)})


@app.exception_handler(HTTPException)
async def http_error_handler(_: Request, exc: HTTPException):
    return JSONResponse(status_code=exc.status_code, content={"error": exc.detail})


# An upstream outage is neither the caller's mistake nor a fault in this
# service: 504 when Gatekeeper did not answer in time, 503 when it could not be
# reached. Both are expected operational conditions, logged without a traceback.
@app.exception_handler(GatekeeperTimeoutError)
async def gatekeeper_timeout_handler(request: Request, exc: GatekeeperTimeoutError):
    LOGGER.warning("%s %s: %s", request.method, request.url.path, exc)
    return JSONResponse(status_code=504, content={"error": str(exc)})


@app.exception_handler(GatekeeperUnavailableError)
async def gatekeeper_unavailable_handler(request: Request, exc: GatekeeperUnavailableError):
    LOGGER.warning("%s %s: %s", request.method, request.url.path, exc)
    return JSONResponse(status_code=503, content={"error": str(exc)})


# The node cannot take the operation until its mediator clears some of the
# registry's queue; a retry then can succeed.
@app.exception_handler(GatekeeperQueueFullError)
async def gatekeeper_queue_full_handler(request: Request, exc: GatekeeperQueueFullError):
    LOGGER.warning("%s %s: %s", request.method, request.url.path, exc)
    return JSONResponse(status_code=503, content={"error": str(exc)})


# Starlette re-raises after this handler responds so the server logs the
# traceback; logging it here as well wrote every traceback twice.
# An upstream refusal, reported by what it said rather than by the HTTP library's
# description of the request.
@app.exception_handler(httpx.HTTPStatusError)
async def upstream_error_handler(_: Request, exc: httpx.HTTPStatusError):
    try:
        reply = exc.response.json()
        detail = reply.get("error") or reply.get("message") if isinstance(reply, dict) else None
    except ValueError:
        detail = None
    return JSONResponse(status_code=500, content={"error": detail or f"upstream service returned {exc.response.status_code}"})


@app.exception_handler(Exception)
async def generic_error_handler(_: Request, exc: Exception):
    return JSONResponse(status_code=500, content={"error": str(exc)})


# compare_digest rejects str with non-ASCII characters, and a request body can
# carry anything, so both sides are encoded before comparison.
def _secret_matches(supplied: Any, expected: str) -> bool:
    if not isinstance(supplied, str):
        return False
    return hmac.compare_digest(supplied.encode("utf-8"), expected.encode("utf-8"))


async def require_admin_key(request: Request) -> None:
    # Fail closed. The entry point refuses to start without ARCHON_ADMIN_API_KEY,
    # so reaching this branch means the app was imported directly without one.
    if not settings.admin_api_key:
        raise HTTPException(status_code=403, detail="Admin API key not configured")
    header_key = request.headers.get("x-archon-admin-key")
    auth_header = request.headers.get("authorization", "")
    bearer_key = auth_header[7:] if auth_header.lower().startswith("bearer ") else None
    # Constant-time, as the TypeScript service uses timingSafeEqual: a plain
    # comparison leaks how much of the key was guessed through its timing.
    if not any(_secret_matches(candidate, settings.admin_api_key) for candidate in (header_key, bearer_key)):
        raise HTTPException(status_code=401, detail="Unauthorized — send a valid admin API key in the X-Archon-Admin-Key header")


protected_api = APIRouter(prefix="/api/v1", dependencies=[Depends(require_admin_key)])


@public_api.get("/ready")
async def ready() -> dict[str, bool]:
    return {"ready": service.server_ready}


@public_api.get("/version")
async def version() -> dict[str, str]:
    return {"version": settings.service_version, "commit": settings.git_commit}


@public_api.post("/login")
async def login(body: dict[str, Any]) -> dict[str, str]:
    passphrase = body.get("passphrase", "")
    # Fail closed. The entry point refuses to start without
    # ARCHON_ENCRYPTED_PASSPHRASE, so reaching this branch means the app was
    # imported directly without one.
    if not settings.passphrase:
        raise HTTPException(status_code=403, detail="Passphrase not configured")
    if not _secret_matches(passphrase, settings.passphrase):
        raise HTTPException(status_code=401, detail="Incorrect passphrase")
    return {"adminApiKey": settings.admin_api_key or ""}


@protected_api.get("/registries")
async def registries() -> dict[str, list[str]]:
    return {"registries": await service.list_registries()}


@protected_api.get("/capabilities")
async def capabilities() -> dict[str, Any]:
    return {"capabilities": await service.get_node_capabilities()}


@protected_api.get("/wallet")
async def wallet() -> dict[str, Any]:
    return {"wallet": await service.load_wallet()}


@protected_api.put("/wallet")
async def save_wallet(body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.save_wallet(body["wallet"], overwrite=True)}


@protected_api.post("/wallet/new")
async def new_wallet(body: dict[str, Any]) -> dict[str, Any]:
    return {"wallet": await service.new_wallet(body.get("mnemonic"), bool(body.get("overwrite", False)))}


@protected_api.post("/wallet/backup")
async def backup_wallet() -> dict[str, str]:
    return {"ok": await service.backup_wallet()}


@protected_api.post("/wallet/recover")
async def recover_wallet() -> dict[str, Any]:
    wallet = await service.recover_wallet()
    return {"wallet": wallet, "ownedIncomplete": wallet.get("ownedIncomplete") or []}


@protected_api.post("/wallet/check")
async def check_wallet() -> dict[str, Any]:
    return {"check": await service.check_wallet()}


@protected_api.post("/wallet/fix")
async def fix_wallet() -> dict[str, Any]:
    return {"fix": await service.fix_wallet()}


@protected_api.get("/wallet/mnemonic")
async def wallet_mnemonic() -> dict[str, str]:
    return {"mnemonic": await service.decrypt_mnemonic()}


@protected_api.post("/wallet/passphrase")
async def wallet_passphrase(body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.change_passphrase(body["passphrase"])}


@protected_api.get("/export/wallet/encrypted")
async def export_wallet_encrypted() -> dict[str, Any]:
    return {"wallet": await service.export_encrypted_wallet()}


@protected_api.get("/ids/current")
async def ids_current() -> dict[str, Any]:
    return {"current": await service.get_current_id()}


@protected_api.put("/ids/current")
async def set_ids_current(body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.set_current_id(body["name"])}


@protected_api.get("/ids")
async def list_ids() -> dict[str, list[str]]:
    return {"ids": await service.list_ids()}


@protected_api.post("/ids")
async def create_id(body: dict[str, Any]) -> dict[str, str]:
    return {"did": await service.create_id(body["name"], body.get("options") or {})}


# A wallet may hold a name made with a slash in it before one was refused.
# It is still read, removed and renamed by that name, so that it can be given
# another.
@protected_api.get("/ids/{identifier:path}")
async def get_id(identifier: str) -> dict[str, Any]:
    return {"docs": await service.resolve_did(identifier)}


@protected_api.delete("/ids/{identifier:path}")
async def delete_id(identifier: str) -> dict[str, bool]:
    return {"ok": await service.remove_id(identifier)}


@protected_api.post("/ids/{identifier:path}/rename")
async def rename_id(identifier: str, body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.rename_id(identifier, body["name"])}


@protected_api.post("/ids/{identifier}/change-registry")
async def change_registry(identifier: str, body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.change_registry(identifier, body["registry"])}


@protected_api.post("/ids/{identifier}/backup")
async def backup_id(identifier: str) -> dict[str, bool]:
    return {"ok": await service.backup_id(identifier)}


@protected_api.post("/ids/{identifier}/recover")
async def recover_id(identifier: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
    recovered = await service.recover_id((body or {}).get("did") or identifier)
    wallet = await service.load_wallet()
    return {"recovered": recovered, "ownedIncomplete": wallet.get("ownedIncomplete") or []}


@protected_api.get("/aliases")
async def aliases() -> dict[str, Any]:
    return {"aliases": await service.list_aliases()}


@protected_api.post("/aliases")
async def add_alias(body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.add_alias(body["alias"], body["did"])}


@protected_api.get("/aliases/{alias:path}")
async def get_alias(alias: str) -> dict[str, Any]:
    return {"did": await service.get_alias(alias)}


@protected_api.delete("/aliases/{alias:path}")
async def remove_alias(alias: str) -> dict[str, bool]:
    return {"ok": await service.remove_alias(alias)}


@protected_api.get("/addresses")
async def list_addresses() -> dict[str, Any]:
    return {"addresses": await service.list_addresses()}


@protected_api.get("/addresses/{domain}")
async def get_address(domain: str) -> dict[str, Any]:
    return {"address": await service.get_address(domain)}


@protected_api.post("/addresses/import")
async def import_address(body: dict[str, Any]) -> dict[str, Any]:
    return {"addresses": await service.import_address(body["domain"])}


@protected_api.get("/addresses/check/{address}")
async def check_address(address: str) -> dict[str, Any]:
    return await service.check_address(address)


# Declared ahead of the `/addresses/{address}` templates below: FastAPI matches
# in declaration order, so a later literal loses to an earlier parameter and
# `DELETE /addresses/publish` would arrive as a removal of an address literally
# named "publish".
@protected_api.post("/addresses/publish")
async def publish_address(body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.publish_address(body.get("address"), body.get("name"))}


@protected_api.delete("/addresses/publish")
async def unpublish_address(body: dict[str, Any] | None = None) -> dict[str, bool]:
    return {"ok": await service.unpublish_address((body or {}).get("name"))}


@protected_api.post("/addresses")
async def add_address(body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.add_address(body["address"])}


@protected_api.delete("/addresses/{address}")
async def remove_address(address: str) -> dict[str, bool]:
    return {"ok": await service.remove_address(address)}


@protected_api.post("/nostr")
async def add_nostr(body: dict[str, Any]) -> dict[str, Any]:
    return await service.add_nostr(body.get("id"))


@protected_api.delete("/nostr")
async def remove_nostr(body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.remove_nostr(body.get("id"))}


@protected_api.post("/nostr/import")
async def import_nostr(body: dict[str, Any]) -> dict[str, Any]:
    return await service.import_nostr(body["nsec"], body.get("id"))


@protected_api.post("/nostr/nsec")
async def export_nsec(body: dict[str, Any]) -> dict[str, str]:
    return {"nsec": await service.export_nsec(body.get("id"))}


@protected_api.post("/nostr/nip44/encrypt")
async def nip44_encrypt(body: dict[str, Any], response: Response) -> dict[str, str]:
    response.headers["Cache-Control"] = "no-store"
    result = await service.nip44_encrypt(body.get("peer"), body.get("plaintext"), body.get("id"))
    return {"result": result}


@protected_api.post("/nostr/nip44/decrypt")
async def nip44_decrypt(body: dict[str, Any], response: Response) -> dict[str, str]:
    response.headers["Cache-Control"] = "no-store"
    result = await service.nip44_decrypt(body.get("peer"), body.get("ciphertext"), body.get("id"))
    return {"result": result}


@protected_api.post("/nostr/sign")
async def sign_nostr_event(body: dict[str, Any]) -> dict[str, Any]:
    return await service.sign_nostr_event(body["event"])


# Most fields of these routes are optional, and so the body is. Required ones are
# left to the wallet to validate, so a missing one is a 400 as in the TypeScript
# service rather than a KeyError here.
CashuBody = Annotated[dict[str, Any], Body(default_factory=dict)]


@protected_api.post("/cashu")
async def add_cashu(body: CashuBody) -> dict[str, Any]:
    return await service.add_cashu(body.get("id"))


@protected_api.delete("/cashu")
async def remove_cashu(body: CashuBody) -> dict[str, bool]:
    return {"ok": await service.remove_cashu(body.get("force"), body.get("id"))}


@protected_api.post("/cashu/mints")
async def add_cashu_mint(body: CashuBody) -> dict[str, Any]:
    return await service.add_cashu_mint(body.get("url"), body.get("id"))


@protected_api.delete("/cashu/mints")
async def remove_cashu_mint(body: CashuBody) -> dict[str, bool]:
    return {"ok": await service.remove_cashu_mint(body.get("url"), body.get("force"), body.get("id"))}


@protected_api.post("/cashu/mints/list")
async def list_cashu_mints(body: CashuBody) -> dict[str, Any]:
    return {"mints": await service.list_cashu_mints(body.get("id"))}


@protected_api.post("/cashu/balance")
async def get_cashu_balance(body: CashuBody) -> dict[str, Any]:
    return await service.get_cashu_balance(body.get("mint"), body.get("id"))


@protected_api.post("/cashu/quote")
async def create_cashu_mint_quote(body: CashuBody) -> dict[str, Any]:
    return await service.create_cashu_mint_quote(body.get("amount"), body.get("mint"), body.get("id"))


@protected_api.post("/cashu/claim")
async def claim_cashu_mint_quote(body: CashuBody) -> dict[str, Any]:
    return await service.claim_cashu_mint_quote(body.get("quote"), body.get("mint"), body.get("id"))


@protected_api.post("/cashu/quotes")
async def list_cashu_quotes(body: CashuBody) -> dict[str, Any]:
    return {"quotes": await service.list_cashu_quotes(body.get("mint"), body.get("id"))}


@protected_api.post("/cashu/melt")
async def melt_cashu(body: CashuBody) -> dict[str, Any]:
    return await service.melt_cashu(body.get("bolt11"), body.get("mint"), body.get("id"))


@protected_api.post("/cashu/send")
async def send_cashu(body: CashuBody) -> dict[str, Any]:
    return await service.send_cashu(body.get("amount"), body.get("mint"), body.get("id"))


@protected_api.post("/cashu/receive")
async def receive_cashu(body: CashuBody) -> dict[str, Any]:
    return await service.receive_cashu(body.get("token"), body.get("id"))


@protected_api.post("/cashu/check")
async def check_cashu(body: CashuBody) -> dict[str, Any]:
    return await service.check_cashu(body.get("mint"), body.get("id"))


@protected_api.post("/cashu/restore")
async def restore_cashu(body: CashuBody) -> dict[str, Any]:
    return await service.restore_cashu(body.get("mint"), body.get("id"))


@protected_api.post("/cashu/sends")
async def list_cashu_sends(body: CashuBody) -> dict[str, Any]:
    return {"sends": await service.list_cashu_sends(body.get("mint"), body.get("id"))}


@protected_api.post("/cashu/reclaim")
async def reclaim_cashu(body: CashuBody) -> dict[str, Any]:
    return await service.reclaim_cashu(body.get("operationId"), body.get("id"))


@protected_api.post("/cashu/send-to")
async def send_cashu_to(body: CashuBody) -> dict[str, Any]:
    options = {"memo": body.get("memo"), "locktime": body.get("locktime"), "mint": body.get("mint"), "name": body.get("id")}
    return await service.send_cashu_to(body.get("recipient"), body.get("amount"), options)


@protected_api.post("/cashu/decode-request")
async def decode_cashu_request(body: CashuBody) -> dict[str, Any]:
    return await service.decode_cashu_request(body.get("request"), body.get("id"))


@protected_api.post("/cashu/pay-request")
async def pay_cashu_request(body: CashuBody) -> dict[str, Any]:
    return await service.pay_cashu_request(body.get("request"), {"max": body.get("max"), "name": body.get("id")})


@protected_api.post("/cashu/messages")
async def list_cashu_messages(body: CashuBody) -> dict[str, Any]:
    return {"messages": await service.list_cashu_messages(body.get("id"))}


@protected_api.post("/cashu/accept")
async def receive_cashu_messages(body: CashuBody) -> dict[str, Any]:
    return await service.receive_cashu_messages(body.get("id"))


# As for Cashu: a request may omit the body, and Keymaster reports a missing
# required field as bad input.
LightningBody = Annotated[dict[str, Any], Body(default_factory=dict)]


@protected_api.post("/lightning")
async def add_lightning(body: LightningBody) -> dict[str, Any]:
    return await service.add_lightning(body.get("id"))


@protected_api.delete("/lightning")
async def remove_lightning(body: LightningBody) -> dict[str, bool]:
    return {"ok": await service.remove_lightning(body.get("id"), body.get("force"))}


@protected_api.post("/lightning/balance")
async def get_lightning_balance(body: LightningBody) -> dict[str, Any]:
    return await service.get_lightning_balance(body.get("id"))


@protected_api.post("/lightning/invoice")
async def create_lightning_invoice(body: LightningBody) -> dict[str, Any]:
    return await service.create_lightning_invoice(body.get("amount"), body.get("memo", ""), body.get("id"))


@protected_api.post("/lightning/pay")
async def pay_lightning_invoice(body: LightningBody) -> dict[str, Any]:
    return await service.pay_lightning_invoice(body.get("bolt11"), body.get("id"))


@protected_api.post("/lightning/payment")
async def check_lightning_payment(body: LightningBody) -> dict[str, Any]:
    return await service.check_lightning_payment(body.get("paymentHash"), body.get("id"))


@protected_api.post("/lightning/decode")
async def decode_lightning_invoice(body: LightningBody) -> dict[str, Any]:
    return await service.decode_lightning_invoice(body.get("bolt11"))


@protected_api.post("/lightning/publish")
async def publish_lightning(body: LightningBody) -> dict[str, bool]:
    return {"ok": await service.publish_lightning(body.get("id"))}


@protected_api.post("/lightning/unpublish")
async def unpublish_lightning(body: LightningBody) -> dict[str, bool]:
    return {"ok": await service.unpublish_lightning(body.get("id"))}


@protected_api.post("/lightning/zap")
async def zap_lightning(body: LightningBody) -> dict[str, Any]:
    return await service.zap_lightning(body.get("did"), body.get("amount"), body.get("memo"), body.get("id"))


@protected_api.post("/lightning/payments")
async def get_lightning_payments(body: LightningBody) -> dict[str, Any]:
    return {"payments": await service.get_lightning_payments(body.get("id"))}


# A request may omit the body, and Keymaster reports a missing required field
# as bad input. An object's DID or alias is all that follows /objects/ (or
# precedes the action after it), since the path is decoded before it is
# matched and a name an older wallet holds may contain a slash.
MemeplexBody = Annotated[dict[str, Any], Body(default_factory=dict)]
IdentityBody = Annotated[dict[str, Any], Body(default_factory=dict)]


def identity_query(request: Request) -> dict[str, Any]:
    """The identity to act as, from the query. A repeated value is passed on
    as a list, so that it is refused rather than one of the values being used."""
    given = request.query_params.getlist("identity")
    return {} if not given else {"identity": given[0] if len(given) == 1 else given}


def identity_body(body: Any) -> dict[str, Any]:
    """The identity to act as, from a request body or options header."""
    identity = body.get("identity") if isinstance(body, dict) else None
    return {} if identity is None else {"identity": identity}


@protected_api.post("/memeplex/grant-requests")
async def memeplex_request_grant(body: MemeplexBody) -> dict[str, Any]:
    return await service.memeplex_request_grant(body.get("name"), body.get("options"))


@protected_api.post("/memeplex/objects")
async def memeplex_publish(body: MemeplexBody) -> dict[str, str]:
    return {"did": await service.memeplex_publish(body.get("object"), body.get("options"))}


@protected_api.put("/memeplex/objects/{identifier:path}")
async def memeplex_edit(identifier: str, body: MemeplexBody) -> dict[str, bool]:
    return {"ok": await service.memeplex_edit(identifier, body.get("object"), body.get("options"))}


@protected_api.delete("/memeplex/objects/{identifier:path}")
async def memeplex_withdraw(identifier: str, request: Request) -> dict[str, bool]:
    # A repeated value is passed on as a list, so that it is refused rather
    # than one of the values being used.
    given = request.query_params.getlist("identity")
    options = {} if not given else {"identity": given[0] if len(given) == 1 else given}
    return {"ok": await service.memeplex_withdraw(identifier, options)}


@protected_api.post("/memeplex/objects/{identifier:path}/hand-over")
async def memeplex_hand_over(identifier: str, body: MemeplexBody) -> dict[str, bool]:
    identity = body.get("identity")
    options = {} if identity is None else {"identity": identity}
    return {"ok": await service.memeplex_hand_over(identifier, body.get("grant"), options)}


@protected_api.post("/memeplex/objects/{identifier:path}/continue")
async def memeplex_continue(identifier: str, body: MemeplexBody) -> dict[str, str]:
    return {"did": await service.memeplex_continue(identifier, body.get("options"))}


@protected_api.get("/memeplex/objects/{identifier:path}/status")
async def memeplex_status(identifier: str) -> dict[str, Any]:
    return {"publication": await service.memeplex_status(identifier)}


@protected_api.get("/did/{identifier}")
async def resolve_did(identifier: str, request: Request) -> dict[str, Any]:
    return {"docs": await service.resolve_did(identifier, parse_resolve_options(request) or None)}


@protected_api.get("/did/{identifier:path}/check")
async def check_did(identifier: str) -> dict[str, Any]:
    return {"report": await service.check_did(identifier)}


@protected_api.post("/did/{identifier:path}/repair")
async def repair_did(identifier: str) -> dict[str, Any]:
    return {"report": await service.repair_did(identifier)}


@protected_api.put("/did/{identifier}")
async def update_did(identifier: str, body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.update_did(identifier, body["doc"])}


@protected_api.delete("/did/{identifier}")
async def revoke_did(identifier: str) -> dict[str, bool]:
    return {"ok": await service.revoke_did(identifier)}


@protected_api.post("/agents/{identifier}/test")
async def test_agent(identifier: str) -> dict[str, bool]:
    return {"test": await service.test_agent(identifier)}


@protected_api.post("/credentials/bind")
async def bind_credential(body: dict[str, Any]) -> dict[str, Any]:
    return {"credential": await service.bind_credential(body["subject"], body.get("options") or {})}


@protected_api.get("/credentials/held")
async def list_credentials() -> dict[str, Any]:
    return {"held": await service.list_credentials()}


@protected_api.post("/credentials/held")
async def accept_credential(body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.accept_credential(body["did"])}


@protected_api.get("/credentials/held/{identifier}")
async def get_credential(identifier: str, request: Request) -> dict[str, Any]:
    return {"credential": await service.get_credential(identifier, identity_query(request))}


@protected_api.delete("/credentials/held/{identifier}")
async def remove_credential(identifier: str) -> dict[str, bool]:
    return {"ok": await service.remove_credential(identifier)}


@protected_api.post("/credentials/held/{identifier}/publish")
async def publish_credential(identifier: str, body: dict[str, Any]) -> dict[str, Any]:
    return {"ok": await service.publish_credential(identifier, body.get("options") or {})}


@protected_api.post("/credentials/held/{identifier}/unpublish")
async def unpublish_credential(identifier: str) -> dict[str, Any]:
    return {"ok": await service.unpublish_credential(identifier)}


@protected_api.get("/credentials/issued")
async def list_issued() -> dict[str, Any]:
    return {"issued": await service.list_issued()}


@protected_api.post("/credentials/issued")
async def issue_credential(body: dict[str, Any]) -> dict[str, str]:
    return {"did": await service.issue_credential(body.get("credential"), body.get("options") or {})}


@protected_api.get("/credentials/issued/{identifier}")
async def get_issued_credential(identifier: str) -> dict[str, Any]:
    return {"credential": await service.get_credential(identifier)}


@protected_api.post("/credentials/issued/{identifier}/send")
async def send_credential(identifier: str, body: dict[str, Any]) -> dict[str, Any]:
    return {"did": await service.send_credential(identifier, body.get("options") or {})}


@protected_api.post("/credentials/issued/{identifier}")
async def update_credential(identifier: str, body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.update_credential(identifier, body["credential"], identity_body(body))}


@protected_api.delete("/credentials/issued/{identifier}")
async def revoke_credential(identifier: str) -> dict[str, bool]:
    return {"ok": await service.revoke_credential(identifier)}


@protected_api.get("/assets")
async def list_assets(owner: str | None = None) -> dict[str, Any]:
    return {"assets": await service.list_assets(owner)}


@protected_api.get("/revocations")
async def list_revocations(owner: str | None = None) -> dict[str, Any]:
    return {"revocations": await service.list_revocations(owner)}


@protected_api.post("/grants")
async def create_grant(body: dict[str, Any]) -> dict[str, str]:
    return {"did": await service.create_grant(body.get("request"), body.get("options") or {})}


@protected_api.get("/grants")
async def list_grants(owner: str | None = None) -> dict[str, Any]:
    return {"grants": await service.list_grants(owner)}


@protected_api.put("/grants/{identifier:path}")
async def update_grant(identifier: str, body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.update_grant(identifier, body.get("changes"))}


@protected_api.delete("/grants/{identifier:path}")
async def revoke_grant(identifier: str) -> dict[str, bool]:
    return {"ok": await service.revoke_grant(identifier)}


@protected_api.post("/site")
async def publish_site(body: dict[str, Any] | None = None) -> dict[str, bool]:
    return {"ok": await service.publish_site((body or {}).get("url"))}


@protected_api.delete("/site")
async def unpublish_site() -> dict[str, bool]:
    return {"ok": await service.unpublish_site()}


@protected_api.post("/assets")
async def create_asset(body: dict[str, Any]) -> dict[str, str]:
    return {"did": await service.create_asset(body["data"], body.get("options") or {})}


@protected_api.get("/assets/{identifier}")
async def get_asset(identifier: str, request: Request) -> dict[str, Any]:
    return {"asset": await service.resolve_asset(identifier, parse_resolve_options(request))}


@protected_api.put("/assets/{identifier}")
async def update_asset(identifier: str, body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.merge_data(identifier, body["data"])}


@protected_api.post("/assets/{identifier}/transfer")
async def transfer_asset(identifier: str, body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.transfer_asset(identifier, body["controller"])}


@protected_api.post("/assets/{identifier}/clone")
async def clone_asset(identifier: str, body: dict[str, Any]) -> dict[str, str]:
    return {"did": await service.clone_asset(identifier, body.get("options") or {})}


@protected_api.post("/images")
async def create_image(request: Request) -> dict[str, str]:
    return {"did": await service.create_image(await request.body(), parse_options_header(request))}


@protected_api.put("/images/{identifier}")
async def update_image(identifier: str, request: Request) -> dict[str, bool]:
    return {"ok": await service.update_image(identifier, await request.body(), parse_options_header(request))}


@protected_api.get("/images/{identifier}")
async def get_image(identifier: str, request: Request) -> Any:
    image_asset = await service.get_image(identifier)
    accept = request.headers.get("accept")
    if accept == "application/octet-stream":
        if not image_asset or not image_asset.get("file", {}).get("data"):
            return JSONResponse(status_code=404, content={"error": "Image not found"})
        file_asset = dict(image_asset["file"])
        data = file_asset.pop("data")
        return Response(
            content=data,
            media_type="application/octet-stream",
            headers={"X-Metadata": json.dumps({"file": file_asset, "image": image_asset["image"]})},
        )
    return {"image": image_asset}


@protected_api.post("/images/{identifier}/test")
async def test_image(identifier: str) -> dict[str, bool]:
    return {"test": await service.test_image(identifier)}


@protected_api.post("/files")
async def create_file(request: Request) -> dict[str, str]:
    options = apply_content_length(parse_options_header(request), request)
    return {"did": await service.create_file_stream(await request.body(), options)}


@protected_api.put("/files/{identifier}")
async def update_file(identifier: str, request: Request) -> dict[str, bool]:
    options = apply_content_length(parse_options_header(request), request)
    return {"ok": await service.update_file_stream(identifier, await request.body(), options)}


@protected_api.get("/files/{identifier}")
async def get_file(identifier: str, request: Request) -> Any:
    file_asset = await service.get_file(identifier)
    accept = request.headers.get("accept")
    if accept == "application/octet-stream":
        if not file_asset or file_asset.get("data") is None:
            return JSONResponse(status_code=404, content={"error": "File not found"})
        file_response = dict(file_asset)
        data = file_response.pop("data")
        return Response(
            content=data,
            media_type="application/octet-stream",
            headers={"X-Metadata": json.dumps(file_response)},
        )
    return {"file": file_asset}


@protected_api.post("/files/{identifier}/test")
async def test_file(identifier: str) -> dict[str, bool]:
    return {"test": await service.test_file(identifier)}


@protected_api.get("/ipfs/data/{cid}")
async def get_ipfs_data(cid: str) -> Response:
    try:
        data = await service.get_data(cid)
        if data is None:
            raise FileNotFoundError("Not Found")
        return Response(content=data, media_type="application/octet-stream")
    except Exception as exc:
        return PlainTextResponse(str(exc), media_type="text/plain", status_code=404)


@protected_api.post("/vaults")
async def create_vault(body: dict[str, Any]) -> dict[str, str]:
    return {"did": await service.create_vault(body.get("options") or {})}


@protected_api.get("/vaults/{identifier}")
async def get_vault(identifier: str, request: Request) -> dict[str, Any]:
    return {"vault": await service.get_vault(identifier, parse_resolve_options(request))}


@protected_api.post("/vaults/{identifier}/test")
async def test_vault(identifier: str, body: dict[str, Any] | None = None) -> dict[str, bool]:
    return {"test": await service.test_vault(identifier, (body or {}).get("options") or {})}


@protected_api.post("/vaults/{identifier}/members")
async def add_vault_member(identifier: str, body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.add_vault_member(identifier, body["memberId"])}


@protected_api.delete("/vaults/{identifier}/members/{member}")
async def remove_vault_member(identifier: str, member: str) -> dict[str, bool]:
    return {"ok": await service.remove_vault_member(identifier, member)}


@protected_api.post("/vaults/{identifier}/key")
async def rotate_vault_key(identifier: str) -> dict[str, bool]:
    return {"ok": await service.rotate_vault_key(identifier)}


@protected_api.get("/vaults/{identifier}/members")
async def list_vault_members(identifier: str) -> dict[str, Any]:
    return {"members": await service.list_vault_members(identifier)}


@protected_api.post("/vaults/{identifier}/items")
async def add_vault_item(identifier: str, request: Request, body: bytes) -> dict[str, bool]:
    options = parse_options_header(request)
    return {"ok": await service.add_vault_item(identifier, options["name"], body)}


@protected_api.delete("/vaults/{identifier}/items/{name:path}")
async def remove_vault_item(identifier: str, name: str) -> dict[str, bool]:
    return {"ok": await service.remove_vault_item(identifier, name)}


@protected_api.get("/vaults/{identifier}/items")
async def list_vault_items(identifier: str, request: Request) -> dict[str, Any]:
    return {"items": await service.list_vault_items(identifier, parse_resolve_options(request))}


@protected_api.get("/vaults/{identifier}/items/{name:path}")
async def get_vault_item(identifier: str, name: str, request: Request) -> Response:
    item = await service.get_vault_item(identifier, name, parse_resolve_options(request))
    return Response(content=item or b"", media_type="application/octet-stream")


@protected_api.post("/notices")
async def create_notice(body: dict[str, Any]) -> dict[str, str]:
    return {"did": await service.create_notice(body["message"], body.get("options") or {})}


@protected_api.post("/notices/refresh")
async def refresh_notices(body: IdentityBody) -> dict[str, bool]:
    return {"ok": await service.refresh_notices(identity_body(body))}


@protected_api.put("/notices/{identifier}")
async def update_notice(identifier: str, body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.update_notice(identifier, body["message"])}


@protected_api.get("/dmail")
async def list_dmail(request: Request) -> dict[str, Any]:
    options = identity_query(request)
    # A repeated value is passed on, so that it is refused rather than ignored.
    tags = request.query_params.getlist("tag")
    if tags:
        options["tag"] = tags[0] if len(tags) == 1 else tags
    return {"dmail": await service.list_dmail(options)}


@protected_api.post("/dmail")
async def create_dmail(body: dict[str, Any]) -> dict[str, str]:
    return {"did": await service.create_dmail(body["message"], body.get("options") or {})}


@protected_api.post("/dmail/import")
async def import_dmail(body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.import_dmail(body["did"])}


@protected_api.get("/dmail/{identifier}")
async def get_dmail(identifier: str, request: Request) -> dict[str, Any]:
    return {"message": await service.get_dmail_message(identifier, parse_resolve_options(request))}


@protected_api.put("/dmail/{identifier}")
async def update_dmail(identifier: str, body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.update_dmail(identifier, body["message"])}


@protected_api.delete("/dmail/{identifier}")
async def remove_dmail(identifier: str) -> dict[str, bool]:
    return {"ok": await service.remove_dmail(identifier)}


@protected_api.post("/dmail/{identifier}/send")
async def send_dmail(identifier: str, body: IdentityBody) -> dict[str, str | None]:
    return {"did": await service.send_dmail(identifier, identity_body(body))}


@protected_api.post("/dmail/{identifier}/file")
async def file_dmail(identifier: str, body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.file_dmail(identifier, body["tags"], identity_body(body))}


@protected_api.get("/dmail/{identifier}/attachments")
async def list_dmail_attachments(identifier: str, request: Request) -> dict[str, Any]:
    return {"attachments": await service.list_dmail_attachments(identifier, parse_resolve_options(request))}


@protected_api.post("/dmail/{identifier}/attachments")
async def add_dmail_attachment(identifier: str, request: Request) -> dict[str, bool]:
    options = parse_options_header(request)
    return {
        "ok": await service.add_dmail_attachment(
            identifier, options["name"], await request.body(), identity_body(options)
        )
    }


@protected_api.delete("/dmail/{identifier}/attachments/{name:path}")
async def remove_dmail_attachment(identifier: str, name: str) -> dict[str, bool]:
    return {"ok": await service.remove_dmail_attachment(identifier, name)}


@protected_api.get("/dmail/{identifier}/attachments/{name:path}")
async def get_dmail_attachment(identifier: str, name: str) -> Response:
    return Response(content=await service.get_dmail_attachment(identifier, name), media_type="application/octet-stream")


@protected_api.post("/keys/encrypt/message")
async def keys_encrypt_message(body: dict[str, Any]) -> dict[str, str]:
    return {"did": await service.encrypt_message(body["msg"], body["receiver"], body.get("options") or {})}


@protected_api.post("/keys/decrypt/message")
async def keys_decrypt_message(body: dict[str, Any]) -> dict[str, str]:
    return {"message": await service.decrypt_message(body["did"])}


@protected_api.post("/keys/encrypt/json")
async def keys_encrypt_json(body: dict[str, Any]) -> dict[str, str]:
    return {"did": await service.encrypt_json(body["json"], body["receiver"], body.get("options") or {})}


@protected_api.post("/keys/decrypt/json")
async def keys_decrypt_json(body: dict[str, Any]) -> dict[str, Any]:
    return {"json": await service.decrypt_json(body["did"])}


@protected_api.post("/keys/assertion")
async def publish_assertion_key(body: dict[str, Any] | None = None) -> dict[str, bool]:
    return {"ok": await service.publish_assertion_key((body or {}).get("name"))}


@protected_api.delete("/keys/assertion")
async def unpublish_assertion_key(body: dict[str, Any] | None = None) -> dict[str, bool]:
    return {"ok": await service.unpublish_assertion_key((body or {}).get("name"))}


@protected_api.post("/keys/sign")
async def keys_sign(body: dict[str, Any]) -> dict[str, Any]:
    return {"signed": await service.add_proof(__import__("json").loads(body["contents"]))}


@protected_api.post("/keys/verify")
async def keys_verify(body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.verify_proof(body["json"])}


@protected_api.post("/keys/rotate")
async def keys_rotate() -> dict[str, bool]:
    return {"ok": await service.rotate_keys()}


@protected_api.post("/schemas")
async def create_schema(body: dict[str, Any]) -> dict[str, str]:
    return {"did": await service.create_schema(body.get("schema"), body.get("options") or {})}


@protected_api.get("/schemas")
async def list_schemas(owner: str | None = None) -> dict[str, Any]:
    return {"schemas": await service.list_schemas(owner)}


@protected_api.get("/schemas/{identifier}")
async def get_schema(identifier: str) -> dict[str, Any]:
    return {"schema": await service.get_schema(identifier)}


@protected_api.put("/schemas/{identifier}")
async def set_schema(identifier: str, body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.set_schema(identifier, body["schema"])}


@protected_api.post("/schemas/{identifier}/test")
async def test_schema(identifier: str) -> dict[str, bool]:
    return {"test": await service.test_schema(identifier)}


@protected_api.post("/schemas/{identifier}/template")
async def create_template(identifier: str) -> dict[str, Any]:
    return {"template": await service.create_template(identifier)}


@protected_api.post("/groups")
async def create_group(body: dict[str, Any]) -> dict[str, str]:
    return {"did": await service.create_group(body["name"], body.get("options") or {})}


@protected_api.get("/templates/poll")
async def poll_template() -> dict[str, Any]:
    return {"template": await service.poll_template()}


@protected_api.get("/polls")
async def list_polls(owner: str | None = None) -> dict[str, Any]:
    return {"polls": await service.list_polls(owner)}


@protected_api.post("/polls")
async def create_poll(body: dict[str, Any]) -> dict[str, str]:
    return {"did": await service.create_poll(body["poll"], body.get("options") or {})}


@protected_api.get("/polls/{poll}")
async def get_poll(poll: str) -> dict[str, Any]:
    return {"poll": await service.get_poll(poll)}


@protected_api.get("/polls/{poll}/test")
async def test_poll(poll: str) -> dict[str, bool]:
    return {"test": await service.test_poll(poll)}


@protected_api.get("/polls/{poll}/view")
async def view_poll(poll: str) -> dict[str, Any]:
    return {"poll": await service.view_poll(poll)}


# Ahead of `/polls/{poll}/send`: FastAPI matches in declaration order, so this
# was previously unreachable -- a ballot send arrived as send_poll(poll="ballot").
# The JS router has always declared it in this order.
@protected_api.post("/polls/ballot/send")
async def send_ballot(body: dict[str, Any]) -> dict[str, str]:
    return {"did": await service.send_ballot(body["ballot"], body["poll"])}


@protected_api.post("/polls/{poll}/send")
async def send_poll(poll: str) -> dict[str, str]:
    return {"did": await service.send_poll(poll)}


@protected_api.post("/polls/{poll}/vote")
async def vote_poll(poll: str, body: dict[str, Any]) -> dict[str, str]:
    return {"did": await service.vote_poll(poll, body["vote"], body.get("options") or {})}


@protected_api.put("/polls/update")
async def update_poll(body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.update_poll(body["ballot"])}


@protected_api.post("/polls/{poll}/publish")
async def publish_poll(poll: str, body: dict[str, Any] | None = None) -> dict[str, bool]:
    return {"ok": await service.publish_poll(poll, (body or {}).get("options") or {})}


@protected_api.post("/polls/{poll}/unpublish")
async def unpublish_poll(poll: str) -> dict[str, bool]:
    return {"ok": await service.unpublish_poll(poll)}


@protected_api.get("/polls/ballot/{did}")
async def view_ballot(did: str) -> dict[str, Any]:
    return {"ballot": await service.view_ballot(did)}


@protected_api.post("/polls/{poll}/voters")
async def add_poll_voter(poll: str, body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.add_poll_voter(poll, body["memberId"])}


@protected_api.delete("/polls/{poll}/voters/{voter}")
async def remove_poll_voter(poll: str, voter: str) -> dict[str, bool]:
    return {"ok": await service.remove_poll_voter(poll, voter)}


@protected_api.get("/polls/{poll}/voters")
async def list_poll_voters(poll: str) -> dict[str, Any]:
    return {"voters": await service.list_poll_voters(poll)}


@protected_api.get("/groups")
async def list_groups(owner: str | None = None) -> dict[str, Any]:
    return {"groups": await service.list_groups(owner)}


@protected_api.get("/groups/{identifier}")
async def get_group(identifier: str) -> dict[str, Any]:
    return {"group": await service.get_group(identifier)}


@protected_api.post("/groups/{identifier}/add")
async def add_group_member(identifier: str, body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.add_group_member(identifier, body["member"])}


@protected_api.post("/groups/{identifier}/remove")
async def remove_group_member(identifier: str, body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.remove_group_member(identifier, body["member"])}


@protected_api.post("/groups/{identifier}/test")
async def test_group(identifier: str, body: dict[str, Any]) -> dict[str, bool]:
    return {"test": await service.test_group(identifier, body.get("member"))}


@protected_api.get("/challenge")
async def challenge_get() -> dict[str, str]:
    return {"did": await service.create_challenge({})}


@protected_api.post("/challenge")
async def challenge_post(body: dict[str, Any]) -> dict[str, str]:
    return {"did": await service.create_challenge(body.get("challenge") or {}, body.get("options") or {})}


@protected_api.post("/response")
async def response_post(body: dict[str, Any]) -> dict[str, str]:
    return {"did": await service.create_response(body["challenge"], body.get("options") or {})}


@protected_api.post("/response/verify")
async def response_verify(body: dict[str, Any]) -> dict[str, Any]:
    return {"verify": await service.verify_response(body["response"], body.get("options") or {})}


@app.get("/metrics")
async def metrics() -> Response:
    return PlainTextResponse(generate_latest().decode("utf-8"), media_type=CONTENT_TYPE_LATEST)


# The DIDComm surface, mirroring services/keymaster/server/src/keymaster-didcomm-router.ts.
# The `keymaster` library has implemented all of this since #633; only this
# routing layer was missing, which made every SDK didcomm call 404 against the
# Python flavor while working against the JS one (#920).


@protected_api.post("/didcomm/publish")
async def publish_didcomm(body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.publish_didcomm(body.get("endpoint"), body.get("name"), body.get("routingKeys"))}


@protected_api.delete("/didcomm/publish")
async def unpublish_didcomm(body: dict[str, Any] | None = None) -> dict[str, bool]:
    return {"ok": await service.unpublish_didcomm((body or {}).get("name"))}


@protected_api.post("/didcomm/pack")
async def pack_didcomm(body: dict[str, Any]) -> dict[str, str]:
    return {"packed": await service.pack_didcomm(body.get("message"), body.get("to"), body.get("options"))}


@protected_api.post("/didcomm/unpack")
async def unpack_didcomm(body: dict[str, Any]) -> dict[str, Any]:
    return {"result": await service.unpack_didcomm(body.get("packed"), body.get("options"))}


@protected_api.post("/didcomm/send")
async def send_didcomm(body: dict[str, Any]) -> dict[str, Any]:
    return {"ids": await service.send_didcomm(body.get("message"), body.get("to"), body.get("options"))}


@protected_api.post("/didcomm/receive")
async def receive_didcomm(body: dict[str, Any] | None = None) -> dict[str, Any]:
    return {"results": await service.receive_didcomm((body or {}).get("options"))}


@protected_api.post("/didcomm/ack")
async def ack_didcomm(body: dict[str, Any]) -> dict[str, Any]:
    return {"acknowledged": await service.ack_didcomm(body.get("ids"), body.get("options"))}


@protected_api.post("/didcomm/mediate")
async def mediate_didcomm(body: dict[str, Any] | None = None) -> dict[str, Any]:
    return {"result": await service.mediate_didcomm((body or {}).get("options"))}


@protected_api.post("/didcomm/credential/send")
async def send_credential_didcomm(body: dict[str, Any]) -> dict[str, Any]:
    return {"ids": await service.send_credential_didcomm(body.get("did"), body.get("to"), body.get("options"))}


@protected_api.post("/didcomm/credential/accept")
async def accept_credential_didcomm(body: dict[str, Any]) -> dict[str, bool]:
    return {"ok": await service.accept_credential_didcomm(body.get("message"))}


app.include_router(public_api)
app.include_router(protected_api)


@app.api_route("/api/{path:path}", methods=["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"])
async def unknown_api(path: str) -> JSONResponse:
    _ = path
    return JSONResponse(status_code=404, content={"message": "Endpoint not found"})


class BodyLimit:
    """Refuse a request body over its limit with 413, before any route.

    The TypeScript service parses JSON with ``express.json`` limited by
    ARCHON_KEYMASTER_JSON_LIMIT, and the binary bodies of images, files, vault
    items and dmail attachments with ``express.raw`` limited by
    ARCHON_KEYMASTER_UPLOAD_LIMIT, and answers 413 above either. FastAPI sets
    no limit of its own, so this middleware applies the same ones: ``upload``
    to an ``application/octet-stream`` body, and ``json`` to every other body,
    because FastAPI also parses a body with no content type as JSON. A body is
    refused from its Content-Length when it states one, and otherwise as soon
    as the bytes received pass the limit.

    ``PUT /api/v1/wallet`` has a limit of its own, ``wallet``
    (ARCHON_KEYMASTER_WALLET_LIMIT), because an exported wallet holds every
    owned list and can pass the JSON limit; the TypeScript service gives that
    route its own parser.

    The routes that publish, edit and continue a Memeplex object can carry a
    paper's PDF and source in base64, so their limit is the JSON limit plus
    room for two files of the upload limit in base64, as the TypeScript
    service's ``memeplexLimit``.
    """

    WALLET_PATH = "/api/v1/wallet"
    MEMEPLEX_OBJECTS = re.compile(r"/api/v1/memeplex/objects(/[^/]+(/continue)?)?")

    def __init__(self, app: Any, json: int, upload: int, wallet: int | None = None):
        self.app = app
        self.json = json
        self.upload = upload
        self.wallet = wallet if wallet is not None else json
        self.memeplex = json + 2 * (-(-upload // 3) * 4)

    @classmethod
    def is_memeplex_object_write(cls, method: str, path: str) -> bool:
        match = cls.MEMEPLEX_OBJECTS.fullmatch(path)
        if match is None:
            return False
        if match.group(1) is None:
            return method == "POST"
        return method == ("PUT" if match.group(2) is None else "POST")

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        if self._is_binary(scope):
            limit = self.upload
        elif scope.get("method") == "PUT" and scope.get("path") == self.WALLET_PATH:
            limit = self.wallet
        elif self.is_memeplex_object_write(scope.get("method", ""), scope.get("path", "")):
            limit = self.memeplex
        else:
            limit = self.json
        length = self._header(scope, b"content-length")
        if length is not None and length.isdigit() and int(length) > limit:
            await self._refuse(scope, receive, send)
            return

        # Read the whole body first, as express.json does, so a body without a
        # Content-Length is refused before the route runs.
        messages: deque[dict[str, Any]] = deque()
        received = 0
        while True:
            message = await receive()
            messages.append(message)
            if message["type"] != "http.request":
                break
            received += len(message.get("body", b""))
            if received > limit:
                await self._refuse(scope, receive, send)
                return
            if not message.get("more_body", False):
                break

        async def replay() -> dict[str, Any]:
            if messages:
                return messages.popleft()
            return await receive()

        await self.app(scope, replay, send)

    @staticmethod
    def _header(scope: dict[str, Any], name: bytes) -> str | None:
        for key, value in scope.get("headers", []):
            if key.lower() == name:
                return value.decode("latin-1").strip()
        return None

    def _is_binary(self, scope: dict[str, Any]) -> bool:
        content_type = self._header(scope, b"content-type") or ""
        return content_type.split(";", 1)[0].strip().lower() == "application/octet-stream"

    async def _refuse(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        response = JSONResponse(status_code=413, content={"error": "request entity too large"})
        await response(scope, receive, send)


# What uvicorn serves: the app inside CORS, with the settings of the TypeScript
# service's `app.use(cors())` -- any origin, the `cors` package's default
# methods, the preflight's requested headers allowed, no credentials. It wraps
# the app rather than going through add_middleware because Starlette puts user
# middleware inside ServerErrorMiddleware, so a 500 from an unhandled exception
# would leave without the header; Express's cors() sets it on every response.
# Being outermost also answers a preflight to any path before routing. The
# body limit sits inside CORS and outside the metrics middleware, where
# express.json sits in the TypeScript service.
asgi_app = CORSMiddleware(
    BodyLimit(app, parse_size(settings.json_limit), parse_size(settings.upload_limit), parse_size(settings.wallet_limit)),
    allow_origins=["*"],
    allow_methods=["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE"],
    allow_headers=["*"],
)
