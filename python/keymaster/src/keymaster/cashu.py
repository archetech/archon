"""Per-identity Cashu wallets, the port of packages/keymaster/src/cashu.ts.

See docs/plans/cashu-1058.md. The proofs are bearer value, so every operation
that talks to a mint is journaled first: its inputs and everything needed to
rebuild its outputs are saved before the request goes out, and the record is
retired only after the result is saved. An interrupted operation is finished by
settlement rather than lost.
"""

from __future__ import annotations

from copy import deepcopy
from datetime import datetime, timezone
import math
import secrets
import time
from typing import Any, Awaitable, Callable, Protocol
from urllib.parse import quote as url_quote, urlsplit

from bolt11 import decode as decode_bolt11
import httpx

from . import cashu_crypto as cc
from .didcomm_protocols import cashu_token, is_cashu_token_message
from .errors import KeymasterError
from .net import fetch_public_https, send_capped

UNIT = "sat"
REQUEST_TIMEOUT_SECONDS = 30.0
# NUT-05 advises no client timeout, since a melt can take as long as the payment.
# fetch_public_https needs a number for its deadline, so this is an hour, after
# which the record stays open and the quote is polled.
MELT_TIMEOUT_SECONDS = 3600.0
# How much of a mint's answer is read. The largest answers, a restore batch
# and the signatures of a swap, are tens of kilobytes.
RESPONSE_LIMIT = 1024 * 1024
RESTORE_BATCH = 100
RESTORE_EMPTY_BATCHES = 3

# A locked send's default locktime, and its limit: what the DIDComm mailbox keeps
# an unacknowledged message, so the value can be reclaimed before it could expire
# unread.
LOCKTIME_DEFAULT_SECONDS = 3 * 24 * 60 * 60
LOCKTIME_MAX_SECONDS = 7 * 24 * 60 * 60

# How long a processed token message is remembered, well past the mailbox's seven
# days, since a sender resends only while it holds the message undelivered.
INBOX_MEMORY_SECONDS = 30 * 24 * 60 * 60

# Mints disagree on the code for outputs they have already signed: NUT-00 lists
# 11003, while cdk-mintd answers a mint request with 20006. So that case is
# detected by asking the mint about the outputs (NUT-09), not from the code.
OUTPUTS_PENDING = 11004

# Without NUT-07 the journal cannot be settled; without NUT-08 the unused part of
# a melt's fee reserve is never returned; without NUT-09 ecash could not be
# recovered from the mnemonic.
REQUIRED_NUTS = ("7", "8", "9")

# The fees a mint may charge before the wallet refuses to spend there: one sat
# per input (NUT-02), and a melt's fee reserve of 5% of the invoice or 10 sats,
# whichever is more. Mints commonly charge no input fee and reserve 1-2% with a
# minimum of 2 sats, as the node's own mint does by default.
MAX_INPUT_FEE_PPK = 1000
MELT_FEE_PERCENT = 5
MELT_FEE_MIN = 10


def max_melt_fee(amount: int) -> int:
    return max(MELT_FEE_MIN, -(-amount * MELT_FEE_PERCENT // 100))

DEFAULT_PORTS = {"https": 443, "http": 80}


class _CashuError(KeymasterError):
    type = ""

    def __init__(self, detail: str | None = None) -> None:
        super().__init__(f"{self.type}: {detail}" if detail else self.type)


class CashuNotConfiguredError(_CashuError):
    type = "Cashu not configured"


class CashuUnavailableError(_CashuError):
    type = "Cashu mint unavailable"


class CashuMintNotAddedError(_CashuError):
    type = "Cashu mint not added"


class CashuMintUnsupportedError(_CashuError):
    type = "Cashu mint unsupported"


class CashuInsufficientFundsError(_CashuError):
    type = "Insufficient ecash"


class CashuQuoteUnpaidError(_CashuError):
    type = "Cashu quote not paid"


class CashuTokenSpentError(_CashuError):
    type = "Cashu token already spent"


class CashuTokenLockedError(_CashuError):
    type = "Cashu token locked"


class CashuStateError(_CashuError):
    type = "Cashu state present"


class CashuMintError(KeymasterError):
    """A mint's own refusal, with its NUT error code."""

    def __init__(self, detail: str, code: int | None = None) -> None:
        super().__init__(f"mint refused: {detail}")
        self.code = code


def _invalid(what: str) -> KeymasterError:
    return KeymasterError(f"Invalid parameter: {what}")


def cashu_request_terms(request: Any) -> tuple[int, list[str]]:
    """The amount and mints a NUT-18 payment request asks for, if send_cashu can pay it:
    an amount in sats, from a listed mint, as an unlocked token, whatever the mint's
    melt methods."""
    if not isinstance(request, str) or not request:
        raise _invalid("request")
    try:
        asked = cc.decode_payment_request(request)
    except cc.CashuTokenError as exc:
        raise _invalid("request") from exc
    if asked.get("u") != UNIT:
        raise _invalid("request: the unit is not sat")
    amount = asked.get("a")
    if isinstance(amount, bool) or not isinstance(amount, int) or amount <= 0 or amount > 2**53 - 1:
        raise _invalid("request: names no amount")
    if "nut10" in asked:
        raise _invalid("request: asks for a locked token")
    # NUT-18 has such a request paid only from a mint that melts by one of the
    # methods, which is not checked here.
    if asked.get("sm"):
        raise _invalid("request: asks for particular payment methods")
    mints = []
    listed = asked.get("m")
    # A list that holds what is no text is no list of mints, and names none:
    # cashu-ts refuses such a request whole, and so does this.
    if isinstance(listed, list) and not all(isinstance(mint, str) for mint in listed):
        listed = None
    for mint in listed if isinstance(listed, list) else []:
        try:
            mints.append(normalize_mint_url(mint))
        except KeymasterError:
            # A mint that cannot be named is one the identity cannot hold.
            pass
    if not mints:
        raise _invalid("request: names no mint")
    return amount, mints


def normalize_mint_url(url: str) -> str:
    if not isinstance(url, str):
        raise _invalid("mint url")
    try:
        parsed = urlsplit(url.strip())
        port = parsed.port
        hostname = parsed.hostname
    except ValueError as exc:
        raise _invalid("mint url") from exc
    if parsed.scheme.lower() not in DEFAULT_PORTS or not hostname:
        raise _invalid("mint url")
    scheme = parsed.scheme.lower()
    host = f"[{hostname}]" if ":" in hostname else hostname.lower()
    if port is not None and port != DEFAULT_PORTS[scheme]:
        host = f"{host}:{port}"
    return f"{scheme}://{host}{parsed.path}".rstrip("/")


MintFetch = Callable[..., Awaitable[Any]]


async def _plain_fetch(
    method: str,
    url: str,
    headers: dict[str, str] | None = None,
    json_body: Any | None = None,
    timeout: float = REQUEST_TIMEOUT_SECONDS,
    max_bytes: int | None = None,
) -> httpx.Response:
    async with httpx.AsyncClient(timeout=timeout) as client:
        return await send_capped(client, client.build_request(method, url, headers=headers, json=json_body), max_bytes)


class CashuMintClient:
    def __init__(self, base: str, request: MintFetch, headers: dict[str, str] | None = None) -> None:
        self.base = base
        self._request = request
        self._headers = headers or {}
        self._key_cache: dict[str, dict[str, str]] = {}

    async def _call(self, path: str, body: Any = None, timeout: float = REQUEST_TIMEOUT_SECONDS) -> Any:
        try:
            response = await self._request(
                "GET" if body is None else "POST",
                f"{self.base}{path}",
                {**self._headers, **({} if body is None else {"Content-Type": "application/json"})} or None,
                body,
                timeout,
                RESPONSE_LIMIT,
            )
        except (httpx.HTTPError, OSError, ValueError) as exc:
            raise CashuUnavailableError(f"{self.base}: {exc}") from exc

        try:
            payload = response.json()
        except ValueError:
            payload = None
        if response.is_success:
            if payload is None:
                raise CashuUnavailableError(f"{self.base}: the answer to {path} is not JSON")
            return payload
        if isinstance(payload, dict):
            code = payload.get("code")
            detail = payload.get("detail")
            if isinstance(code, int) or isinstance(detail, str):
                raise CashuMintError(detail or f"error {code}", code if isinstance(code, int) else None)
        raise CashuUnavailableError(f"{self.base}: HTTP {response.status_code}")

    async def info(self) -> Any:
        return await self._call("/v1/info")

    async def keysets(self) -> list[dict[str, Any]]:
        response = await self._call("/v1/keysets")
        return [keyset for keyset in response["keysets"] if keyset.get("unit") == UNIT]

    async def keys(self, keyset_id: str) -> dict[str, str]:
        # A keyset's keys never change, so they are fetched once.
        keys = self._key_cache.get(keyset_id)
        if keys is None:
            response = await self._call(f"/v1/keys/{url_quote(keyset_id, safe='')}")
            keys = response["keysets"][0]["keys"]
            self._key_cache[keyset_id] = keys
        return keys

    async def create_mint_quote(self, amount: int, pubkey: str | None = None) -> Any:
        body: dict[str, Any] = {"amount": amount, "unit": UNIT}
        if pubkey:
            body["pubkey"] = pubkey
        return await self._call("/v1/mint/quote/bolt11", body)

    async def check_mint_quote(self, quote: str) -> Any:
        return await self._call(f"/v1/mint/quote/bolt11/{url_quote(quote, safe='')}")

    async def mint(self, quote: str, outputs: list[dict[str, Any]], signature: str | None = None) -> Any:
        body: dict[str, Any] = {"quote": quote, "outputs": outputs}
        if signature:
            body["signature"] = signature
        return await self._call("/v1/mint/bolt11", body)

    async def create_melt_quote(self, request: str) -> Any:
        return await self._call("/v1/melt/quote/bolt11", {"unit": UNIT, "request": request})

    async def check_melt_quote(self, quote: str) -> Any:
        return await self._call(f"/v1/melt/quote/bolt11/{url_quote(quote, safe='')}")

    async def melt(self, quote: str, inputs: list[dict[str, Any]], outputs: list[dict[str, Any]]) -> Any:
        return await self._call("/v1/melt/bolt11", {"quote": quote, "inputs": inputs, "outputs": outputs}, MELT_TIMEOUT_SECONDS)

    async def swap(self, inputs: list[dict[str, Any]], outputs: list[dict[str, Any]]) -> Any:
        return await self._call("/v1/swap", {"inputs": inputs, "outputs": outputs})

    async def states(self, ys: list[str]) -> dict[str, str]:
        if not ys:
            return {}
        response = await self._call("/v1/checkstate", {"Ys": ys})
        return {state["Y"]: state["state"] for state in response["states"]}

    async def restore(self, outputs: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
        """NUT-09: the signatures the mint holds for these outputs, by B_."""
        if not outputs:
            return {}
        response = await self._call("/v1/restore", {"outputs": outputs})
        return {output["B_"]: response["signatures"][i] for i, output in enumerate(response["outputs"])}


def split_amount(amount: int) -> list[int]:
    """Ascending powers of two, the split both ports use."""
    return [1 << bit for bit in range(amount.bit_length()) if amount >> bit & 1]


def _sum_proofs(proofs: list[dict[str, Any]]) -> int:
    return sum(proof["amount"] for proof in proofs)


def _fee_for(proofs: list[dict[str, Any]], keysets: list[dict[str, Any]]) -> int:
    by_id = {keyset["id"]: keyset.get("input_fee_ppk") or 0 for keyset in keysets}
    ppk = sum(by_id.get(proof["id"], 0) for proof in proofs)
    return math.ceil(ppk / 1000)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def has_cashu_state(id_info: dict[str, Any]) -> bool:
    return any(
        entry.get("proofs") or entry.get("operations")
        for entry in (id_info.get("cashu") or {}).values()
    )


def _mints(id_info: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return id_info.get("cashu") or {}


class _MintContext:
    def __init__(self, name: str | None, url: str, client: CashuMintClient) -> None:
        self.name = name
        self.url = url
        self.client = client


class CashuHost(Protocol):
    gatekeeper: Any
    _lock: Any

    async def _load_stored_wallet(self) -> dict[str, Any]: ...
    async def _save_loaded_wallet(self, wallet: dict[str, Any], overwrite: bool = True) -> bool: ...
    async def fetch_id_info(self, identifier: str | None = None, wallet: dict[str, Any] | None = None) -> dict[str, Any]: ...
    async def _bip39_seed(self, wallet: dict[str, Any] | None = None) -> bytes: ...
    async def get_node_capabilities(self) -> dict[str, bool] | None: ...
    async def resolve_did(self, name: str, options: dict[str, Any] | None = None) -> dict[str, Any]: ...
    async def update_did(self, identifier: str, doc: dict[str, Any]) -> bool: ...
    # The identity's compressed public key, and that of a DID document.
    async def _own_public_key(self, name: str | None = None) -> str: ...
    async def _document_public_key(self, doc: dict[str, Any]) -> str: ...
    # The private key, as hex, of whichever of these public keys any derivation of
    # the identity holds: a token may be locked to one since rotated away.
    async def _find_private_key(self, public_keys: list[str], name: str | None = None) -> str | None: ...
    # Refuses if a message could not be delivered, before value is locked for it.
    async def _require_didcomm_route(self, recipient: str, name: str | None = None) -> None: ...
    async def send_didcomm(self, message: dict[str, Any], to: str | list[str], options: dict[str, Any] | None = None) -> list[str]: ...
    async def receive_didcomm(self, options: dict[str, Any] | None = None) -> list[dict[str, Any]]: ...
    async def ack_didcomm(self, ids: list[str], options: dict[str, Any] | None = None) -> int: ...


def _invoice_msat(request: Any) -> int | None:
    try:
        amount = decode_bolt11(request).amount_msat
    except Exception:
        return None
    return None if amount is None else int(amount)


class CashuWallet:
    def __init__(self, host: CashuHost, public_fetch: MintFetch = fetch_public_https, node_fetch: MintFetch = _plain_fetch) -> None:
        self.host = host
        self.public_fetch = public_fetch
        self.node_fetch = node_fetch
        # Operations with a request on the wire in this process. Settlement skips
        # them: the lock is not held across mint requests, so a concurrent
        # operation would otherwise resubmit a request that is still in flight.
        self._active: set[str] = set()

    def _node_url(self) -> str | None:
        url = getattr(self.host.gatekeeper, "url", None)
        return url.rstrip("/") if url else None

    def _client_for(self, url: str, entry: dict[str, Any] | None = None) -> CashuMintClient:
        node = self._node_url()
        if entry and entry.get("node") and entry["node"] == node:
            return self._node_client(node)
        return CashuMintClient(url, self.public_fetch)

    def _node_client(self, node: str) -> CashuMintClient:
        # The credential configured for the node's upstream is also sent to the
        # node's mint at <upstream>/cashu.
        upstream_headers = getattr(self.host.gatekeeper, "upstream_headers", None)
        return CashuMintClient(f"{node}/cashu", self.node_fetch, upstream_headers() if upstream_headers else None)

    async def _mutate(self, mutator: Callable[[dict[str, Any]], Awaitable[Any]]) -> Any:
        # On a copy, so a refusal part way through leaves the wallet as it was.
        async with self.host._lock:
            wallet = deepcopy(await self.host._load_stored_wallet())
            result = await mutator(wallet)
            await self.host._save_loaded_wallet(wallet, overwrite=True)
            return result

    # The node's mint when the identity has it, else its only mint.
    async def _context(self, mint: str | None, name: str | None) -> _MintContext:
        id_info = await self.host.fetch_id_info(name, await self.host._load_stored_wallet())
        mints = _mints(id_info)
        # A mint named here is reported by name, so a first token says which mint it needs.
        if not mints and not mint:
            raise CashuNotConfiguredError(f"No Cashu mints configured for {id_info['did']}")

        if mint:
            url = normalize_mint_url(mint)
            if url not in mints:
                raise CashuMintNotAddedError(url)
        else:
            node = self._node_url()
            own = next((candidate for candidate, entry in mints.items() if entry.get("node") and entry["node"] == node), None)
            if own is None and len(mints) > 1:
                raise _invalid("mint is required: this identity uses several")
            url = own if own is not None else next(iter(mints))
        # By DID, not the name given: with none given it means the current identity,
        # which can change while a request is out, and proofs must not follow it.
        return _MintContext(id_info["did"], url, self._client_for(url, mints[url]))

    async def _bound_identity(self, name: str | None) -> str:
        return (await self.host.fetch_id_info(name, await self.host._load_stored_wallet()))["did"]

    async def _entry_of(self, wallet: dict[str, Any], ctx: _MintContext) -> dict[str, Any]:
        id_info = await self.host.fetch_id_info(ctx.name, wallet)
        entry = _mints(id_info).get(ctx.url)
        if entry is None:
            raise CashuMintNotAddedError(ctx.url)
        return entry

    async def _read_op(self, ctx: _MintContext, op_id: str) -> dict[str, Any] | None:
        entry = await self._entry_of(await self.host._load_stored_wallet(), ctx)
        return next((op for op in entry.get("operations") or [] if op["id"] == op_id), None)

    @staticmethod
    def _find_op(entry: dict[str, Any], op_id: str) -> dict[str, Any]:
        return next(op for op in entry["operations"] if op["id"] == op_id)

    @staticmethod
    def _counters(wallet: dict[str, Any]) -> dict[str, Any]:
        return wallet.setdefault("cashu", {"counters": {}})["counters"]

    # Reserved counters are saved before the outputs they cover are sent, so a
    # crash can never reuse one the mint has signed. Released ranges go first.
    def _reserve(self, wallet: dict[str, Any], keyset: str, count: int) -> list[int]:
        state = self._counters(wallet).setdefault(keyset, {"next": 0, "free": []})
        reserved: list[int] = []
        while len(reserved) < count:
            if state["free"]:
                current = state["free"][0]
                reserved.append(current[0])
                if current[0] == current[1]:
                    state["free"].pop(0)
                else:
                    current[0] += 1
            else:
                reserved.append(state["next"])
                state["next"] += 1
        return reserved

    def _release(self, wallet: dict[str, Any], keyset: str, released: list[int]) -> None:
        if not released:
            return
        state = self._counters(wallet).setdefault(keyset, {"next": 0, "free": []})
        merged: list[list[int]] = []
        for start, end in sorted([*map(tuple, state["free"]), *((counter, counter) for counter in released)]):
            if merged and start <= merged[-1][1] + 1:
                merged[-1][1] = max(merged[-1][1], end)
            else:
                merged.append([start, end])
        state["free"] = merged

    async def _output_data(self, op: dict[str, Any]) -> tuple[list[tuple[str, int]], list[dict[str, Any]]]:
        seed = await self.host._bip39_seed(await self.host._load_stored_wallet())
        data: list[tuple[str, int]] = []
        blinded: list[dict[str, Any]] = []
        for output in op["outputs"]:
            counter = output.get("counter")
            # A locked output's secret is random, so the record holds it.
            if "secret" in output:
                secret, r = output["secret"], int(output["r"], 16)
            elif counter is None:
                raise KeymasterError("Cashu output has no counter")
            else:
                secret, r = cc.derive_secret_and_r(seed, op["keyset"], counter)
            data.append((secret, r))
            blinded.append({"amount": output["amount"], "id": op["keyset"], "B_": cc.blind(secret.encode(), r)})
        return data, blinded

    async def _unblind(self, ctx: _MintContext, signature: dict[str, Any], data: tuple[str, int]) -> dict[str, Any]:
        secret, r = data
        keys = await ctx.client.keys(signature["id"])
        amount = signature["amount"]
        key = keys.get(str(amount))
        if key is None:
            raise KeymasterError(f"Mint has no key for amount {amount} in keyset {signature['id']}")
        dleq = signature.get("dleq")
        if dleq and not cc.verify_dleq(dleq["e"], dleq["s"], cc.blind(secret.encode(), r), signature["C_"], key):
            raise KeymasterError("Mint's DLEQ proof did not verify")
        proof = {"id": signature["id"], "amount": amount, "secret": secret, "C": cc.unblind(signature["C_"], r, key)}
        if dleq:
            proof["dleq"] = {"e": dleq["e"], "s": dleq["s"], "r": f"{r:064x}"}
        return proof

    # No path adds a proof already held anywhere in the wallet, so restores,
    # retries and recoveries cannot count value twice.
    def _known_ys(self, wallet: dict[str, Any]) -> set[str]:
        known: set[str] = set()
        for id_info in wallet["ids"].values():
            for entry in _mints(id_info).values():
                held = list(entry["proofs"])
                for op in entry.get("operations") or []:
                    held.extend(op["inputs"])
                    held.extend(op.get("sent") or [])
                known.update(cc.proof_y(proof["secret"]) for proof in held)
        return known

    def _credit(self, wallet: dict[str, Any], entry: dict[str, Any], proofs: list[dict[str, Any]]) -> None:
        known = self._known_ys(wallet)
        for proof in proofs:
            y = cc.proof_y(proof["secret"])
            if y not in known:
                entry["proofs"].append(proof)
                known.add(y)

    @staticmethod
    def _retire(entry: dict[str, Any], op_id: str) -> None:
        entry["operations"] = [op for op in entry.get("operations") or [] if op["id"] != op_id]
        if not entry["operations"]:
            del entry["operations"]

    async def _active_keyset(self, ctx: _MintContext, spending: bool = True) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        """``spending`` refuses a mint that charges more than MAX_INPUT_FEE_PPK on any
        keyset; claiming a paid mint quote spends nothing and is not refused."""
        keysets = await ctx.client.keysets()
        if spending:
            costly = next((keyset for keyset in keysets if (keyset.get("input_fee_ppk") or 0) > MAX_INPUT_FEE_PPK), None)
            if costly:
                raise CashuMintUnsupportedError(
                    f"{ctx.url} charges an input fee of {costly['input_fee_ppk']} ppk, more than {MAX_INPUT_FEE_PPK}")
        candidates = [keyset for keyset in keysets if keyset.get("active")]
        if not candidates:
            raise CashuUnavailableError(f"{ctx.url} has no active {UNIT} keyset")
        return min(candidates, key=lambda keyset: keyset.get("input_fee_ppk") or 0), keysets

    @staticmethod
    def _select(proofs: list[dict[str, Any]], target: int, keysets: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """As little as covers the target and its own input fee, because a request that
        goes pending locks what it selected for as long as the mint keeps it pending:
        at each step the smallest proof that finishes the job, else the largest. It runs
        under the wallet lock, so totals are kept rather than recomputed."""
        rates = {keyset["id"]: keyset.get("input_fee_ppk") or 0 for keyset in keysets}
        pool = sorted(proofs, key=lambda proof: proof["amount"])
        selected: list[dict[str, Any]] = []
        value = 0
        ppk = 0
        while pool:
            # Fees only grow, so if the largest cannot finish even before its own fee,
            # none can, and the scan is skipped.
            if value + pool[-1]["amount"] - math.ceil(ppk / 1000) >= target:
                for proof in pool:
                    if value + proof["amount"] - math.ceil((ppk + rates.get(proof["id"], 0)) / 1000) >= target:
                        return [*selected, proof]
            largest = pool.pop()
            selected.append(largest)
            value += largest["amount"]
            ppk += rates.get(largest["id"], 0)
        raise CashuInsufficientFundsError(f"need {target} {UNIT} plus fees, have {_sum_proofs(proofs)}")

    @staticmethod
    def _remove_from_entry(entry: dict[str, Any], proofs: list[dict[str, Any]]) -> None:
        taken = {proof["secret"] for proof in proofs}
        entry["proofs"] = [proof for proof in entry["proofs"] if proof["secret"] not in taken]

    async def _journaled(
        self,
        op_id: str,
        mutator: Callable[[dict[str, Any]], Awaitable[Any]],
        work: Callable[[Any], Awaitable[Any]],
    ) -> Any:
        """Saves a new record and runs it, marked active throughout, so settlement
        can never pick the record up between the two. `work` gets what `mutator`
        returned."""

        async def run() -> Any:
            return await work(await self._mutate(mutator))

        return await self._with_active(op_id, run)

    async def _with_active(self, op_id: str, work: Callable[[], Awaitable[Any]]) -> Any:
        self._active.add(op_id)
        try:
            return await work()
        finally:
            self._active.discard(op_id)

    # ---- settlement ----

    async def _repair_and_renumber(self, ctx: _MintContext, op_id: str, keyset_id: str) -> None:
        """After a mint refused a request whose outputs it had already signed,
        although this request was never accepted: the counters are stale, as after
        recovering a wallet. In one write, so the request's old outputs are no longer
        reserved when what the scan found is credited."""
        proofs, highest, signed = await self._scan_keyset(ctx, keyset_id)
        spendable = await self._unspent(ctx, proofs)

        async def mutator(wallet: dict[str, Any]) -> None:
            state = self._counters(wallet).setdefault(keyset_id, {"next": 0, "free": []})
            state["next"] = max(state["next"], highest + 1)
            state["free"] = [
                [counter, counter]
                for start, end in state["free"]
                for counter in range(start, end + 1)
                if counter not in signed and counter < state["next"]
            ]
            entry = await self._entry_of(wallet, ctx)
            stored = self._find_op(entry, op_id)
            # A locked output has no counter, and its random secret cannot be stale.
            derived = [output for output in stored["outputs"] if output.get("counter") is not None]
            fresh = self._reserve(wallet, stored["keyset"], len(derived))
            for output, counter in zip(derived, fresh):
                output["counter"] = counter
            self._credit(wallet, entry, await self._without_reserved(wallet, spendable))

        await self._mutate(mutator)

    async def _without_reserved(self, wallet: dict[str, Any], proofs: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """A scan finds every signed output of the seed, including those an unfinished
        operation of any identity is waiting to collect. Those are that operation's."""
        seed = await self.host._bip39_seed(wallet)
        reserved: set[str] = set()
        for id_info in wallet["ids"].values():
            for entry in _mints(id_info).values():
                for op in entry.get("operations") or []:
                    for output in op["outputs"]:
                        if output.get("counter") is not None:
                            reserved.add(cc.derive_secret_and_r(seed, op["keyset"], output["counter"])[0])
        return [proof for proof in proofs if proof["secret"] not in reserved]

    async def _input_states(self, ctx: _MintContext, inputs: list[dict[str, Any]]) -> list[str]:
        """Each input's state, in order. A mint that leaves one out says nothing about
        it, which must not read as unspent."""
        ys = [cc.proof_y(proof["secret"]) for proof in inputs]
        states = await ctx.client.states(ys)
        if any(y not in states for y in ys):
            raise CashuUnavailableError(f"{ctx.url} did not report the state of every proof")
        return [states[y] for y in ys]

    async def _unspent(self, ctx: _MintContext, proofs: list[dict[str, Any]]) -> list[dict[str, Any]]:
        states = await ctx.client.states([cc.proof_y(proof["secret"]) for proof in proofs])
        return [proof for proof in proofs if states.get(cc.proof_y(proof["secret"])) == "UNSPENT"]

    async def _scan_keyset(self, ctx: _MintContext, keyset_id: str) -> tuple[list[dict[str, Any]], int, set[int]]:
        """NUT-13 recovery of one keyset: stops after three empty batches of 100."""
        seed = await self.host._bip39_seed(await self.host._load_stored_wallet())
        proofs: list[dict[str, Any]] = []
        signed: set[int] = set()
        highest = -1
        empty = 0
        start = 0
        while empty < RESTORE_EMPTY_BATCHES:
            data = [cc.derive_secret_and_r(seed, keyset_id, start + i) for i in range(RESTORE_BATCH)]
            blinded = [{"amount": 0, "id": keyset_id, "B_": cc.blind(secret.encode(), r)} for secret, r in data]
            found = await ctx.client.restore(blinded)
            if not found:
                empty += 1
            else:
                empty = 0
                for i, output in enumerate(blinded):
                    signature = found.get(output["B_"])
                    if signature:
                        proofs.append(await self._unblind(ctx, signature, data[i]))
                        signed.add(start + i)
                        highest = max(highest, start + i)
            start += RESTORE_BATCH
        return proofs, highest, signed

    async def _resolve_rejected(
        self,
        ctx: _MintContext,
        op_id: str,
        error: CashuMintError,
        retried: bool,
        report: dict[str, int] | None = None,
    ) -> str:
        """The outcome of a swap-shaped request the mint would not accept as sent."""
        op = await self._read_op(ctx, op_id)
        if error.code == OUTPUTS_PENDING:
            return "open"
        data, blinded = await self._output_data(op)
        recovered = await ctx.client.restore(blinded)
        input_states = await self._input_states(ctx, op["inputs"])
        if "PENDING" in input_states:
            return "open"
        spent = "SPENT" in input_states

        # An earlier attempt was signed and its response lost, which spends every
        # input and signs these outputs for these amounts. Anything less is someone
        # else's use of the proofs or counters, as with a stale copy of the wallet.
        if (
            all(state == "SPENT" for state in input_states)
            and blinded
            and all((recovered.get(sent["B_"]) or {}).get("amount") == output["amount"] for sent, output in zip(blinded, op["outputs"]))
        ):
            await self._apply_swap(ctx, op_id, [recovered[output["B_"]] for output in blinded], data)
            return "done"
        if not spent and recovered and not retried:
            await self._repair_and_renumber(ctx, op_id, op["keyset"])
            return await self._run_swap(ctx, op_id, True, report)

        # Settled and unable to sign: its unsigned counters are free again.
        unsigned = [
            output["counter"]
            for output, sent in zip(op["outputs"], blinded)
            if output.get("counter") is not None and sent["B_"] not in recovered
        ]

        async def retire(wallet: dict[str, Any]) -> dict[str, Any]:
            entry = await self._entry_of(wallet, ctx)
            self._release(wallet, op["keyset"], unsigned)
            # Refused, not spent: the message can be redeemed again.
            if not spent and op.get("message"):
                id_info = await self.host.fetch_id_info(ctx.name, wallet)
                (id_info.get("cashuInbox") or {}).pop(op["message"], None)
            # The recipient may still hold a token's proofs, so a refusal leaves it
            # outstanding rather than making it balance.
            if not spent and op.get("token"):
                stored = self._find_op(entry, op_id)
                stored["sent"] = stored["inputs"]
                stored["inputs"] = []
                stored["outputs"] = []
                del stored["token"]
                return entry
            self._retire(entry, op_id)
            # Only what the identity owned goes back; a received token's proofs
            # were never its own.
            if not spent and op["kind"] != "receive":
                self._credit(wallet, entry, op["inputs"])
            return entry

        if report is not None:
            report["redeemed"] += _sum_proofs([proof for proof, state in zip(op["inputs"], input_states) if state == "SPENT"])
        # Spent only in part, the rest is still worth having: a token's other holder
        # may be slower, and a received token's proofs are as good as they were.
        remainder = []
        if spent:
            remainder = [proof for proof, state in zip(op["inputs"], input_states) if state == "UNSPENT"]
        if remainder:
            await self._swap_remainder(ctx, remainder, retire, report, op)
        else:
            await self._mutate(retire)
        if not spent:
            raise error
        return "spent"

    async def _swap_remainder(
        self,
        ctx: _MintContext,
        inputs: list[dict[str, Any]],
        retire: Callable[[dict[str, Any]], Awaitable[dict[str, Any]]],
        report: dict[str, int] | None = None,
        origin: dict[str, Any] | None = None,
    ) -> None:
        """What is left of a partly spent operation. It is swapped rather than
        credited: when reclaiming a token, the recipient still holds these proofs. If
        the mint cannot be reached the new record is left for settlement; if it
        refuses, the proofs stay outstanding."""
        keyset, keysets = await self._active_keyset(ctx)
        value = _sum_proofs(inputs) - _fee_for(inputs, keysets)
        swap_id = secrets.token_hex(16)
        received = (origin or {}).get("kind") == "receive"

        # Worth less than the fee to redeem it, it is not worth a record.
        if value <= 0:
            await self._mutate(retire)
            return

        async def mutator(wallet: dict[str, Any]) -> None:
            entry = await retire(wallet)
            # A received token stays one: a refusal must not make its proofs balance.
            kind = "receive" if received else "swap"
            self._journal_swap(wallet, entry, swap_id, kind, inputs, keyset["id"], value, bool((origin or {}).get("token")))
            if (origin or {}).get("message"):
                entry["operations"][-1]["message"] = origin["message"]
            # What a refusal leaves outstanding can still be delivered.
            if (origin or {}).get("token") and origin.get("delivery"):
                entry["operations"][-1]["delivery"] = origin["delivery"]

        async def work(_: Any) -> str:
            return await self._run_swap(ctx, swap_id, False, report)

        outcome = "open"
        try:
            outcome = await self._journaled(swap_id, mutator, work)
        except CashuMintError:
            if report is not None and received:
                report["refused"] += _sum_proofs(inputs)
                return
        except CashuUnavailableError:
            pass
        if report is not None and outcome == "done":
            report["recovered"] += value
        elif report is not None and outcome == "open":
            report["pending"] += _sum_proofs(inputs)

    def _journal_swap(
        self,
        wallet: dict[str, Any],
        entry: dict[str, Any],
        op_id: str,
        kind: str,
        inputs: list[dict[str, Any]],
        keyset: str,
        value: int,
        token: bool = False,
    ) -> None:
        parts = split_amount(value)
        counters = self._reserve(wallet, keyset, len(parts))
        entry.setdefault("operations", []).append({
            "id": op_id,
            "kind": kind,
            **({"token": True} if token else {}),
            "inputs": inputs,
            "keyset": keyset,
            "outputs": [{"amount": part, "role": "keep", "counter": counters[i]} for i, part in enumerate(parts)],
            "created": _now(),
        })

    async def _apply_swap(self, ctx: _MintContext, op_id: str, signatures: list[dict[str, Any]], data: list[tuple[str, int]]) -> None:
        op = await self._read_op(ctx, op_id)
        proofs = [await self._unblind(ctx, signature, data[i]) for i, signature in enumerate(signatures)]
        keep = [proof for proof, output in zip(proofs, op["outputs"]) if output["role"] == "keep"]
        sent = [proof for proof, output in zip(proofs, op["outputs"]) if output["role"] == "send"]

        async def mutator(wallet: dict[str, Any]) -> None:
            entry = await self._entry_of(wallet, ctx)
            if sent:
                # Outstanding until redeemed: not balance, and not in flight.
                stored = self._find_op(entry, op_id)
                stored["sent"] = sent
                stored["inputs"] = []
                stored["outputs"] = []
            else:
                self._retire(entry, op_id)
            self._credit(wallet, entry, keep)

        await self._mutate(mutator)

    async def _run_swap(self, ctx: _MintContext, op_id: str, retried: bool = False, report: dict[str, int] | None = None) -> str:
        op = await self._read_op(ctx, op_id)
        data, blinded = await self._output_data(op)
        try:
            response = await ctx.client.swap(op["inputs"], blinded)
        except CashuMintError as error:
            return await self._resolve_rejected(ctx, op_id, error, retried, report)
        await self._apply_swap(ctx, op_id, response["signatures"], data)
        return "done"

    async def _drop_op(self, ctx: _MintContext, op_id: str) -> None:
        async def mutator(wallet: dict[str, Any]) -> None:
            self._retire(await self._entry_of(wallet, ctx), op_id)

        await self._mutate(mutator)

    async def _settle_sent(self, ctx: _MintContext, op: dict[str, Any]) -> str:
        states = await self._input_states(ctx, op["sent"])
        if all(state == "SPENT" for state in states):
            await self._drop_op(ctx, op["id"])
            return "done"
        return "open"

    async def _run_mint(self, ctx: _MintContext, op_id: str, retried: bool = False) -> str:
        op = await self._read_op(ctx, op_id)
        quote = await ctx.client.check_mint_quote(op["quote"])

        if quote.get("state") == "ISSUED":
            return await self._recover_mint(ctx, op_id)
        if quote.get("state") != "PAID":
            expiry = quote.get("expiry") or op.get("expiry")
            if expiry and expiry < datetime.now(timezone.utc).timestamp():
                await self._release_unsigned(ctx, op_id)
                return "rejected"
            return "open"

        if not op["outputs"]:
            keyset, _ = await self._active_keyset(ctx, False)

            async def assign(wallet: dict[str, Any]) -> None:
                stored = self._find_op(await self._entry_of(wallet, ctx), op_id)
                parts = split_amount(stored["amount"])
                counters = self._reserve(wallet, keyset["id"], len(parts))
                stored["keyset"] = keyset["id"]
                stored["outputs"] = [{"amount": amount, "role": "keep", "counter": counters[i]} for i, amount in enumerate(parts)]

            await self._mutate(assign)

        current = await self._read_op(ctx, op_id)
        data, blinded = await self._output_data(current)
        signature = cc.sign_mint_quote(current["quoteKey"], current["quote"], blinded) if current.get("quoteKey") else None
        try:
            response = await ctx.client.mint(current["quote"], blinded, signature)
        except CashuMintError as error:
            # A paid quote whose outputs the mint reports pending stays open as
            # "pending", so that it is not taken for a quote that has not been paid.
            if error.code == OUTPUTS_PENDING:
                return "pending"
            after = await ctx.client.check_mint_quote(current["quote"])
            if after.get("state") == "ISSUED":
                return await self._recover_mint(ctx, op_id)
            if not retried and await ctx.client.restore(blinded):
                await self._repair_and_renumber(ctx, op_id, current["keyset"])
                return await self._run_mint(ctx, op_id, True)
            raise

        proofs = [await self._unblind(ctx, sig, data[i]) for i, sig in enumerate(response["signatures"])]

        async def finish(wallet: dict[str, Any]) -> None:
            entry = await self._entry_of(wallet, ctx)
            self._retire(entry, op_id)
            self._credit(wallet, entry, proofs)

        await self._mutate(finish)
        return "done"

    async def _recover_mint(self, ctx: _MintContext, op_id: str) -> str:
        """The quote was issued: an earlier claim's response was lost, or another
        copy of the wallet claimed it."""
        op = await self._read_op(ctx, op_id)
        data, blinded = await self._output_data(op)
        recovered = await ctx.client.restore(blinded)
        proofs: list[dict[str, Any]] = []
        unsigned: list[int] = []
        for i, output in enumerate(blinded):
            signature = recovered.get(output["B_"])
            if signature:
                proofs.append(await self._unblind(ctx, signature, data[i]))
            else:
                unsigned.append(op["outputs"][i]["counter"])

        async def mutator(wallet: dict[str, Any]) -> None:
            entry = await self._entry_of(wallet, ctx)
            self._retire(entry, op_id)
            self._release(wallet, op["keyset"], unsigned)
            self._credit(wallet, entry, proofs)

        await self._mutate(mutator)
        return "done"

    async def _release_unsigned(self, ctx: _MintContext, op_id: str) -> None:
        """Retires a record whose outputs were never signed, after confirming that."""
        op = await self._read_op(ctx, op_id)
        _, blinded = await self._output_data(op)
        recovered = await ctx.client.restore(blinded)
        unsigned = [output["counter"] for output, sent in zip(op["outputs"], blinded) if sent["B_"] not in recovered]

        async def mutator(wallet: dict[str, Any]) -> None:
            self._retire(await self._entry_of(wallet, ctx), op_id)
            self._release(wallet, op["keyset"], unsigned)

        await self._mutate(mutator)

    async def _settle_melt(self, ctx: _MintContext, op_id: str, known: Any = None) -> tuple[str, Any, int]:
        op = await self._read_op(ctx, op_id)
        quote = known if known is not None else await ctx.client.check_melt_quote(op["quote"])

        if quote.get("state") == "PENDING":
            return "open", quote, 0
        data, blinded = await self._output_data(op)

        if quote.get("state") == "PAID":
            change = quote.get("change") or []
            proofs = [await self._unblind(ctx, signature, data[i]) for i, signature in enumerate(change)]
            # NUT-08 lets the mint sign fewer change outputs than were sent. The
            # tail is free once NUT-09 confirms it holds no signature for it.
            tail = blinded[len(change):]
            recovered = await ctx.client.restore(tail)
            unsigned: list[int] = []
            for i, output in enumerate(tail):
                signature = recovered.get(output["B_"])
                if signature:
                    proofs.append(await self._unblind(ctx, signature, data[len(change) + i]))
                else:
                    unsigned.append(op["outputs"][len(change) + i]["counter"])

            async def paid(wallet: dict[str, Any]) -> None:
                entry = await self._entry_of(wallet, ctx)
                self._retire(entry, op_id)
                self._release(wallet, op["keyset"], unsigned)
                self._credit(wallet, entry, proofs)

            await self._mutate(paid)
            return "done", quote, _sum_proofs(proofs)

        # Unpaid: the inputs come back once the mint shows them unspent.
        states = await self._input_states(ctx, op["inputs"])
        if "PENDING" in states:
            return "open", quote, 0
        if "SPENT" in states:
            # A mint marks a melt's inputs spent no earlier than it marks the quote
            # paid, so an input spent under a quote still unpaid when read again was
            # spent by something else, such as another copy of the wallet. This melt
            # cannot complete. Its change counters stay used, in case this is wrong
            # for some mint: a restore can still find the change.
            again = await ctx.client.check_melt_quote(op["quote"])
            if again.get("state") == "PAID":
                return await self._settle_melt(ctx, op_id, again)
            if again.get("state") != "UNPAID":
                return "open", again, 0

            async def retire(wallet: dict[str, Any]) -> dict[str, Any]:
                entry = await self._entry_of(wallet, ctx)
                self._retire(entry, op_id)
                return entry

            remainder = [proof for proof, state in zip(op["inputs"], states) if state == "UNSPENT"]
            if remainder:
                await self._swap_remainder(ctx, remainder, retire)
            else:
                await self._mutate(retire)
            return "rejected", again, 0
        recovered = await ctx.client.restore(blinded)
        unsigned = [output["counter"] for output, sent in zip(op["outputs"], blinded) if sent["B_"] not in recovered]

        async def unpaid(wallet: dict[str, Any]) -> None:
            entry = await self._entry_of(wallet, ctx)
            self._retire(entry, op_id)
            self._release(wallet, op["keyset"], unsigned)
            self._credit(wallet, entry, op["inputs"])

        await self._mutate(unpaid)
        return "rejected", quote, 0

    async def _submit_melt(self, ctx: _MintContext, op_id: str, retried: bool = False) -> tuple[Any, CashuMintError | None]:
        op = await self._read_op(ctx, op_id)
        _, blinded = await self._output_data(op)
        try:
            return await ctx.client.melt(op["quote"], op["inputs"], blinded), None
        except CashuMintError as error:
            if not retried and await ctx.client.restore(blinded):
                quote = await ctx.client.check_melt_quote(op["quote"])
                if quote.get("state") == "UNPAID":
                    await self._repair_and_renumber(ctx, op_id, op["keyset"])
                    return await self._submit_melt(ctx, op_id, True)
            return None, error

    async def _settle_op(self, ctx: _MintContext, op: dict[str, Any]) -> str:
        if op["kind"] == "mint":
            outcome = await self._run_mint(ctx, op["id"])
            return "open" if outcome == "pending" else outcome
        if op["kind"] == "melt":
            return (await self._settle_melt(ctx, op["id"]))[0]
        if op.get("sent"):
            await self._deliver(ctx, op["id"])
            return await self._settle_sent(ctx, op)
        outcome = await self._run_swap(ctx, op["id"])
        if outcome == "done":
            await self._deliver(ctx, op["id"])
        return outcome

    async def _settle(self, ctx: _MintContext) -> dict[str, int]:
        """Settles the mint's open records for the identity. Unpaid mint quotes
        stay open without counting against anything. One record's failure does not
        block the rest, or the operation that asked for settlement."""
        entry = await self._entry_of(await self.host._load_stored_wallet(), ctx)
        settled = 0
        remaining = 0
        for op_id in [op["id"] for op in entry.get("operations") or []]:
            # Checked per record: earlier records take time to settle, during which
            # a concurrent operation can start or finish this one.
            if op_id in self._active:
                remaining += 1
                continue

            async def work(record_id: str = op_id) -> str | None:
                op = await self._read_op(ctx, record_id)
                return await self._settle_op(ctx, op) if op else None

            try:
                outcome = await self._with_active(op_id, work)
            except (CashuMintError, CashuUnavailableError):
                outcome = "open" if await self._read_op(ctx, op_id) else "rejected"
            if outcome == "open":
                remaining += 1
            elif outcome:
                settled += 1
        return {"settled": settled, "open": remaining}

    # ---- enabling and mint trust ----

    @staticmethod
    async def _require_nuts(client: CashuMintClient, url: str) -> None:
        info = await client.info()
        nuts = (info or {}).get("nuts") or {}
        missing = [nut for nut in REQUIRED_NUTS if not (nuts.get(nut) or {}).get("supported")]
        if missing:
            raise CashuMintUnsupportedError(f"{url} does not support " + ", ".join(f"NUT-{nut}" for nut in missing))

    async def add_cashu(self, name: str | None = None) -> dict[str, Any]:
        identity = await self._bound_identity(name)
        node = self._node_url()
        capabilities = await self.host.get_node_capabilities()
        get_mint = getattr(self.host.gatekeeper, "get_cashu_mint", None)
        url = None
        if not (capabilities or {}).get("cashu") is False and get_mint:
            url = await get_mint()
        if not node or not url:
            raise CashuUnavailableError("this node offers no Cashu mint; use addCashuMint to add another")
        normalized = normalize_mint_url(url)
        client = self._node_client(node)
        await self._require_nuts(client, normalized)
        listed = {keyset["id"] for keyset in await client.keysets()}

        async def mutator(wallet: dict[str, Any]) -> None:
            id_info = await self.host.fetch_id_info(identity, wallet)
            mints = id_info.setdefault("cashu", {})
            if normalized in mints:
                return
            # The public host changed: the same mint keeps its entry. Keyset ids
            # tell whether it is the same mint, so a different one is never
            # relabelled.
            for candidate, entry in list(mints.items()):
                used = list(entry["proofs"])
                for op in entry.get("operations") or []:
                    used.extend(op["inputs"])
                    used.extend(op.get("sent") or [])
                if entry.get("node") == node and all(proof["id"] in listed for proof in used):
                    mints[normalized] = mints.pop(candidate)
                    return
            mints[normalized] = {"added": _now(), "node": node, "proofs": []}

        await self._mutate(mutator)
        return await self._describe(normalized, client, True)

    async def add_cashu_mint(self, url: str, name: str | None = None) -> dict[str, Any]:
        identity = await self._bound_identity(name)
        normalized = normalize_mint_url(url)
        client = CashuMintClient(normalized, self.public_fetch)
        await self._require_nuts(client, normalized)
        # Read before saving, so that a mint this wallet cannot use is not left behind.
        described = await self._describe(normalized, client, False)

        async def mutator(wallet: dict[str, Any]) -> None:
            id_info = await self.host.fetch_id_info(identity, wallet)
            id_info.setdefault("cashu", {}).setdefault(normalized, {"added": _now(), "proofs": []})

        await self._mutate(mutator)
        return described

    @staticmethod
    async def _describe(url: str, client: CashuMintClient, is_node_mint: bool) -> dict[str, Any]:
        info = await client.info()
        keysets = await client.keysets()
        described = {"url": url, "nuts": (info or {}).get("nuts") or {}, "keysets": keysets, "isNodeMint": is_node_mint}
        if (info or {}).get("name"):
            described["name"] = info["name"]
        return described

    async def remove_cashu_mint(self, url: str, force: bool = False, name: str | None = None) -> bool:
        normalized = normalize_mint_url(url)

        async def mutator(wallet: dict[str, Any]) -> None:
            id_info = await self.host.fetch_id_info(name, wallet)
            entry = _mints(id_info).get(normalized)
            if entry is None:
                raise CashuMintNotAddedError(normalized)
            if force is not True and (entry["proofs"] or entry.get("operations")):
                raise CashuStateError(f"{normalized} holds ecash or open operations; use force to discard them")
            del id_info["cashu"][normalized]
            if not id_info["cashu"]:
                del id_info["cashu"]

        await self._mutate(mutator)
        return True

    async def remove_cashu(self, force: bool = False, name: str | None = None) -> bool:
        async def mutator(wallet: dict[str, Any]) -> None:
            id_info = await self.host.fetch_id_info(name, wallet)
            if force is not True and has_cashu_state(id_info):
                raise CashuStateError("this identity holds ecash or open operations; use force to discard them")
            id_info.pop("cashu", None)

        await self._mutate(mutator)
        return True

    async def list_cashu_mints(self, name: str | None = None) -> list[dict[str, Any]]:
        id_info = await self.host.fetch_id_info(name, await self.host._load_stored_wallet())
        node = self._node_url()
        described = []
        for url, entry in _mints(id_info).items():
            is_node_mint = bool(entry.get("node")) and entry["node"] == node
            try:
                described.append(await self._describe(url, self._client_for(url, entry), is_node_mint))
            except (CashuMintError, CashuUnavailableError) as exc:
                described.append({"url": url, "nuts": {}, "keysets": [], "isNodeMint": is_node_mint, "error": str(exc)})
        return described

    # ---- read methods: never settle or send anything ----

    @staticmethod
    def _entry_totals(entry: dict[str, Any]) -> dict[str, int]:
        operations = entry.get("operations") or []
        return {
            "spendable": _sum_proofs(entry["proofs"]),
            "inFlight": sum(_sum_proofs(op["inputs"]) for op in operations),
            "outstanding": sum(_sum_proofs(op.get("sent") or []) for op in operations),
        }

    async def get_cashu_balance(self, mint: str | None = None, name: str | None = None) -> dict[str, Any]:
        id_info = await self.host.fetch_id_info(name, await self.host._load_stored_wallet())
        mints = _mints(id_info)
        if not mints:
            raise CashuNotConfiguredError(f"No Cashu mints configured for {id_info['did']}")
        if mint:
            url = normalize_mint_url(mint)
            if url not in mints:
                raise CashuMintNotAddedError(url)
            return self._entry_totals(mints[url])
        if len(mints) == 1:
            return self._entry_totals(next(iter(mints.values())))
        breakdown = {url: self._entry_totals(entry) for url, entry in mints.items()}
        total = {key: sum(totals[key] for totals in breakdown.values()) for key in ("spendable", "inFlight", "outstanding")}
        return {**total, "mints": breakdown}

    async def _scoped_entries(self, mint: str | None, name: str | None) -> list[tuple[str, dict[str, Any]]]:
        id_info = await self.host.fetch_id_info(name, await self.host._load_stored_wallet())
        mints = _mints(id_info)
        if mint:
            url = normalize_mint_url(mint)
            if url not in mints:
                raise CashuMintNotAddedError(url)
            return [(url, mints[url])]
        return list(mints.items())

    async def list_cashu_quotes(self, mint: str | None = None, name: str | None = None) -> list[dict[str, Any]]:
        records = []
        for url, entry in await self._scoped_entries(mint, name):
            for op in entry.get("operations") or []:
                if op["kind"] not in ("mint", "melt"):
                    continue
                record = {"operationId": op["id"], "kind": op["kind"], "quote": op["quote"], "mint": url, "created": op["created"]}
                record.update({key: op[key] for key in ("amount", "request", "expiry") if key in op})
                records.append(record)
        return records

    async def list_cashu_sends(self, mint: str | None = None, name: str | None = None) -> list[dict[str, Any]]:
        sends: list[dict[str, Any]] = []
        for url, entry in await self._scoped_entries(mint, name):
            for op in entry.get("operations") or []:
                if not op.get("sent"):
                    continue
                record = {"operationId": op["id"], "mint": url, "amount": _sum_proofs(op["sent"]), "created": op["created"]}
                delivery = op.get("delivery")
                if delivery:
                    record["recipient"] = delivery["recipient"]
                    record["delivered"] = delivery["delivered"]
                    if delivery.get("memo"):
                        record["memo"] = delivery["memo"]
                lock = cc.p2pk_lock(op["sent"][0]["secret"])
                if lock and "locktime" in lock:
                    record["locktime"] = lock["locktime"]
                sends.append(record)
        return sends

    # ---- operations ----

    @staticmethod
    def _require_amount(amount: Any) -> None:
        if isinstance(amount, bool) or not isinstance(amount, int) or amount <= 0 or amount > 2**53 - 1:
            raise _invalid("amount")

    async def create_cashu_mint_quote(self, amount: int, mint: str | None = None, name: str | None = None) -> dict[str, Any]:
        self._require_amount(amount)
        ctx = await self._context(mint, name)
        await self._settle(ctx)

        # NUT-04 warns that anyone who learns a quote id can otherwise claim its
        # tokens, and quote ids appear in URLs that proxies log. The key is random
        # per quote so the mint cannot link quotes to an identity.
        info = await ctx.client.info()
        supported = (((info or {}).get("nuts") or {}).get("20") or {}).get("supported")
        secret = cc.new_secret_key() if supported else None
        quote = await ctx.client.create_mint_quote(amount, cc.public_key_hex(secret) if secret else None)
        # The invoice is the mint's to choose, and paying it may be automatic.
        # quote["amount"] proves nothing, since it only echoes the request.
        if _invoice_msat(quote.get("request")) != amount * 1000:
            raise CashuMintUnsupportedError(f"the mint's invoice is not for the {amount} sats requested")

        async def mutator(wallet: dict[str, Any]) -> None:
            entry = await self._entry_of(wallet, ctx)
            record: dict[str, Any] = {
                "id": secrets.token_hex(16),
                "kind": "mint",
                "quote": quote["quote"],
                "request": quote["request"],
                "amount": amount,
                "inputs": [],
                "keyset": "",
                "outputs": [],
                "created": _now(),
            }
            if secret:
                record["quoteKey"] = secret.hex()
            if quote.get("expiry"):
                record["expiry"] = quote["expiry"]
            entry.setdefault("operations", []).append(record)

        await self._mutate(mutator)
        result = {"quote": quote["quote"], "request": quote["request"], "amount": amount, "state": quote.get("state")}
        if quote.get("expiry"):
            result["expiry"] = quote["expiry"]
        return result

    async def claim_cashu_mint_quote(self, quote_id: str, mint: str | None = None, name: str | None = None) -> dict[str, Any]:
        ctx = await self._context(mint, name)
        entry = await self._entry_of(await self.host._load_stored_wallet(), ctx)
        op = next((item for item in entry.get("operations") or [] if item["kind"] == "mint" and item["quote"] == quote_id), None)
        if op is None:
            raise _invalid("quote")
        if op["id"] in self._active:
            raise CashuUnavailableError(f"quote {quote_id} is already being claimed")
        outcome = await self._with_active(op["id"], lambda: self._run_mint(ctx, op["id"]))
        if outcome == "pending":
            raise CashuUnavailableError(f"{ctx.url} has the claim pending; run cashu-check")
        if outcome != "done":
            raise CashuQuoteUnpaidError(quote_id)
        return {"amount": op["amount"], "mint": ctx.url}

    async def melt_cashu(self, bolt11: str, mint: str | None = None, name: str | None = None) -> dict[str, Any]:
        if not isinstance(bolt11, str) or not bolt11:
            raise _invalid("bolt11")
        # The wallet never sends the amountless option, so an invoice must say what it
        # costs, and the mint's own figure is checked against that.
        msat = _invoice_msat(bolt11)
        if msat is None:
            raise _invalid("bolt11 must be an invoice with an amount")
        ctx = await self._context(mint, name)
        await self._settle(ctx)
        quote = await ctx.client.create_melt_quote(bolt11)
        if quote["amount"] != (msat + 999) // 1000:
            raise CashuMintUnsupportedError(f"the mint quoted {quote['amount']} sats for an invoice of {msat} msat")
        fee_reserve = quote.get("fee_reserve")
        if (not isinstance(fee_reserve, int) or isinstance(fee_reserve, bool) or fee_reserve < 0
                or fee_reserve > max_melt_fee(quote["amount"])):
            raise CashuMintUnsupportedError(
                f"the mint asks a fee reserve of {fee_reserve} sats on {quote['amount']}, more than {max_melt_fee(quote['amount'])}")
        keyset, keysets = await self._active_keyset(ctx)
        target = quote["amount"] + quote["fee_reserve"]
        op_id = secrets.token_hex(16)

        async def mutator(wallet: dict[str, Any]) -> int:
            entry = await self._entry_of(wallet, ctx)
            inputs = self._select(entry["proofs"], target, keysets)
            self._remove_from_entry(entry, inputs)
            spent_total = _sum_proofs(inputs)
            # NUT-08: enough blank outputs for whatever the mint returns.
            overpaid = spent_total - _fee_for(inputs, keysets) - quote["amount"]
            blanks = max(math.ceil(math.log2(max(overpaid, 1))), 1)
            counters = self._reserve(wallet, keyset["id"], blanks)
            entry.setdefault("operations", []).append({
                "id": op_id,
                "kind": "melt",
                "quote": quote["quote"],
                "request": bolt11,
                "amount": quote["amount"],
                "inputs": inputs,
                "keyset": keyset["id"],
                "outputs": [{"amount": 0, "role": "keep", "counter": counter} for counter in counters],
                "created": _now(),
            })
            return spent_total

        async def work(spent: int) -> dict[str, Any]:
            # On a refusal the quote says what actually happened.
            response, refusal = await self._submit_melt(ctx, op_id)
            known = response if isinstance(response, dict) and response.get("state") else None
            outcome, final, change = await self._settle_melt(ctx, op_id, known)
            if outcome == "rejected" and refusal:
                raise refusal
            result: dict[str, Any] = {"paid": outcome == "done", "change": change}
            if outcome == "open":
                result["pending"] = True
            if (final or {}).get("payment_preimage"):
                result["preimage"] = final["payment_preimage"]
            if outcome == "done":
                result["fee"] = spent - quote["amount"] - change
            return result

        return await self._journaled(op_id, mutator, work)

    # The recipient must net the amount after the fee on redeeming the sent proofs.
    # That fee follows the number of parts, which does not grow with the value, so
    # this finds the smallest gross that nets enough rather than solving for an
    # exact one that may not exist.
    @staticmethod
    def _gross_for(amount: int, keyset: dict[str, Any]) -> int:
        ppk = keyset.get("input_fee_ppk") or 0
        gross = amount
        while gross - math.ceil(len(split_amount(gross)) * ppk / 1000) < amount:
            gross += 1
        return gross

    async def send_cashu(self, amount: int, mint: str | None = None, name: str | None = None) -> dict[str, Any]:
        self._require_amount(amount)
        ctx = await self._context(mint, name)
        await self._settle(ctx)
        keyset, keysets = await self._active_keyset(ctx)

        gross = self._gross_for(amount, keyset)

        op_id = secrets.token_hex(16)

        async def mutator(wallet: dict[str, Any]) -> None:
            entry = await self._entry_of(wallet, ctx)
            inputs = self._select(entry["proofs"], gross, keysets)
            self._remove_from_entry(entry, inputs)
            send = split_amount(gross)
            keep = split_amount(_sum_proofs(inputs) - _fee_for(inputs, keysets) - gross)
            counters = self._reserve(wallet, keyset["id"], len(send) + len(keep))
            entry.setdefault("operations", []).append({
                "id": op_id,
                "kind": "send",
                "inputs": inputs,
                "keyset": keyset["id"],
                "outputs": [
                    *({"amount": part, "role": "send", "counter": counters[i]} for i, part in enumerate(send)),
                    *({"amount": part, "role": "keep", "counter": counters[len(send) + i]} for i, part in enumerate(keep)),
                ],
                "created": _now(),
            })

        async def run(_: Any) -> str:
            return await self._run_swap(ctx, op_id)

        outcome = await self._journaled(op_id, mutator, run)
        if outcome == "spent":
            raise CashuTokenSpentError("some selected proofs were already spent; the rest were kept, so try again")
        if outcome != "done":
            raise CashuUnavailableError(f"{ctx.url} has the send pending; run cashu-check")
        op = await self._read_op(ctx, op_id)
        return {"token": cc.encode_token(ctx.url, UNIT, op["sent"]), "amount": amount, "fee": gross - amount, "operationId": op_id}

    @staticmethod
    def _token_mint(token: Any) -> str:
        try:
            return normalize_mint_url(cc.decode_token(token)["mint"])
        except cc.CashuTokenError as exc:
            raise _invalid("token") from exc

    async def receive_cashu(self, token: str, name: str | None = None) -> dict[str, Any]:
        # Refused before any request: a token cannot point Keymaster at a host.
        ctx = await self._context(self._token_mint(token), name)
        await self._settle(ctx)
        return await self._redeem(ctx, token)

    # The key this identity would sign a locked proof with now, if it holds one.
    async def _lock_key(self, lock: dict[str, Any], expired: bool, name: str | None) -> str | None:
        key = await self.host._find_private_key(lock["keys"], name)
        if key is None and expired and lock["refundSignatures"] == 1:
            key = await self.host._find_private_key(lock["refund"], name)
        return key

    # Locked proofs get their witnesses here, and the signed inputs are what the
    # record keeps, so a resubmission sends exactly the same request.
    async def _sign_locked(self, ctx: _MintContext, proofs: list[dict[str, Any]]) -> list[dict[str, Any]]:
        now = int(time.time())
        signed: list[dict[str, Any]] = []
        for proof in proofs:
            lock = self._lock_of(proof["secret"])
            if lock is None:
                signed.append(proof)
                continue
            if lock["sigAll"] or lock["signatures"] != 1:
                raise CashuMintUnsupportedError("a token needing SIG_ALL or several signatures")
            # NUT-11: past its locktime a proof with no refund key needs no signature,
            # and one with a refund key can be spent by either that key or the main one.
            expired = "locktime" in lock and lock["locktime"] <= now
            if expired and not lock["refund"]:
                signed.append(proof)
                continue
            key = await self._lock_key(lock, expired, ctx.name)
            if key is None:
                if "locktime" in lock and lock["refund"] and not expired:
                    until = datetime.fromtimestamp(lock["locktime"], timezone.utc).isoformat().replace("+00:00", "Z")
                    raise CashuTokenLockedError(f"locked until {until}, and to a key this identity does not hold")
                raise CashuTokenLockedError("locked to a key this identity does not hold")
            signed.append({**proof, "witness": cc.p2pk_witness(proof["secret"], key)})
        return signed

    @staticmethod
    def _lock_of(secret: str) -> dict[str, Any] | None:
        try:
            return cc.p2pk_lock(secret)
        except ValueError as exc:
            raise CashuMintUnsupportedError(str(exc)) from exc

    async def _redeem(self, ctx: _MintContext, token: str, message: str | None = None) -> dict[str, Any]:
        keyset, keysets = await self._active_keyset(ctx)
        try:
            decoded = cc.decode_token(token)
        except cc.CashuTokenError as exc:
            raise _invalid("token") from exc
        if decoded["unit"] != UNIT:
            raise _invalid("token")
        try:
            proofs = cc.resolve_keyset_ids(decoded["proofs"], [item["id"] for item in keysets])
        except cc.CashuTokenError as exc:
            raise _invalid("token") from exc
        for proof in proofs:
            try:
                keys = await ctx.client.keys(proof["id"])
            except (CashuMintError, KeyError, IndexError) as exc:
                raise _invalid("token") from exc
            key = keys.get(str(proof["amount"]))
            if key is None or ("dleq" in proof and not cc.verify_proof_dleq(proof, key)):
                raise _invalid("token")

        amount = _sum_proofs(proofs) - _fee_for(proofs, keysets)
        if amount <= 0:
            raise _invalid("token amount does not cover its fee")
        inputs = await self._sign_locked(ctx, proofs)

        op_id = secrets.token_hex(16)
        report = {"redeemed": 0, "recovered": 0, "pending": 0, "refused": 0}

        async def mutator(wallet: dict[str, Any]) -> None:
            entry = await self._entry_of(wallet, ctx)
            held = {proof["secret"] for proof in entry["proofs"]}
            if any(proof["secret"] in held for proof in proofs):
                raise CashuTokenSpentError("this token is already in the wallet")
            # Checked in the same write that claims it, so a concurrent accept of the
            # same message waits rather than submitting its proofs a second time.
            id_info = await self.host.fetch_id_info(ctx.name, wallet)
            if message and (id_info.get("cashuInbox") or {}).get(message):
                raise CashuUnavailableError("this message is already being redeemed")
            self._journal_swap(wallet, entry, op_id, "receive", inputs, keyset["id"], amount)
            if message:
                entry["operations"][-1]["message"] = message
                self._remember_message(id_info, message)

        async def run(_: Any) -> str:
            return await self._run_swap(ctx, op_id, False, report)

        outcome = await self._journaled(op_id, mutator, run)
        if outcome == "spent":
            if report["refused"]:
                raise CashuUnavailableError(f"{ctx.url} refused the part of this token still unspent")
            if report["pending"]:
                raise CashuUnavailableError(f"{ctx.url} has the token pending; run cashu-check")
            if not report["recovered"]:
                raise CashuTokenSpentError()
            return {"amount": report["recovered"], "mint": ctx.url, "spent": report["redeemed"]}
        if outcome == "open":
            raise CashuUnavailableError(f"{ctx.url} has the token pending; run cashu-check")
        return {"amount": amount, "mint": ctx.url}

    # ---- DID-locked sends over DIDComm ----

    @staticmethod
    def _remember_message(id_info: dict[str, Any], key: str) -> None:
        cutoff = time.time() - INBOX_MEMORY_SECONDS
        inbox = id_info.setdefault("cashuInbox", {})
        for known, seen in list(inbox.items()):
            if datetime.fromisoformat(seen.replace("Z", "+00:00")).timestamp() < cutoff:
                del inbox[known]
        inbox[key] = _now()

    async def pay_cashu_request(self, request: str, options: dict[str, Any] | None = None) -> dict[str, Any]:
        options = options or {}
        maximum = options.get("max")
        if maximum is not None and (isinstance(maximum, bool) or not isinstance(maximum, int) or maximum <= 0 or maximum > 2**53 - 1):
            raise _invalid("max")
        amount, mints = cashu_request_terms(request)
        if maximum is not None and amount > maximum:
            raise _invalid(f"request: asks for {amount} sats, more than the maximum of {maximum}")
        did, mint = await self._request_mint(mints, options.get("name"))
        if mint is None:
            raise CashuMintNotAddedError(mints[0])
        # By DID, so the send comes from the identity whose mints were checked.
        return {**await self.send_cashu(amount, mint, did), "mint": mint}

    async def decode_cashu_request(self, request: str, name: str | None = None) -> dict[str, Any]:
        """What pay_cashu_request would pay, without paying it."""
        amount, mints = cashu_request_terms(request)
        _, mint = await self._request_mint(mints, name)
        return {"amount": amount, "mints": mints, **({"mint": mint} if mint is not None else {})}

    async def _request_mint(self, mints: list[str], name: str | None) -> tuple[str, str | None]:
        """The first of a request's mints the identity has."""
        id_info = await self.host.fetch_id_info(name, await self.host._load_stored_wallet())
        held = _mints(id_info)
        return id_info["did"], next((url for url in mints if url in held), None)

    async def send_cashu_to(self, recipient: str, amount: int, options: dict[str, Any] | None = None) -> dict[str, Any]:
        options = options or {}
        memo = options.get("memo")
        locktime = options.get("locktime")
        locktime = LOCKTIME_DEFAULT_SECONDS if locktime is None else locktime
        self._require_amount(amount)
        if isinstance(locktime, bool) or not isinstance(locktime, int) or locktime <= 0 or locktime > LOCKTIME_MAX_SECONDS:
            raise _invalid(f"locktime must be from 1 to {LOCKTIME_MAX_SECONDS} seconds")
        if memo is not None and not isinstance(memo, str):
            raise _invalid("memo")
        if not isinstance(recipient, str) or not recipient:
            raise _invalid("recipient")
        identity = await self._bound_identity(options.get("name"))
        doc = await self.host.resolve_did(recipient)
        recipient_did = doc["didDocument"]["id"]
        ctx = await self._context(options.get("mint"), identity)

        # A mint without NUT-11 may treat locked proofs as bearer tokens, so there is
        # no falling back to an unlocked token.
        info = await ctx.client.info()
        if not (((info or {}).get("nuts") or {}).get("11") or {}).get("supported"):
            raise CashuMintUnsupportedError(f"{ctx.url} does not support NUT-11")
        await self.host._require_didcomm_route(recipient_did, identity)
        await self._settle(ctx)

        keyset, keysets = await self._active_keyset(ctx)
        gross = self._gross_for(amount, keyset)
        expiry = int(time.time()) + locktime
        # The anchored key, as for encrypting to a DID, while the mints above come from
        # the latest document: a service just published need not be anchored yet.
        public_key = await self.host._document_public_key(await self.host.resolve_did(recipient_did, {"confirm": "true"}))
        refund_key = await self.host._own_public_key(identity)
        send = [
            {
                "amount": part,
                "role": "send",
                "secret": cc.p2pk_secret(public_key, expiry, refund_key),
                "r": cc.new_secret_key().hex(),
            }
            for part in split_amount(gross)
        ]

        op_id = secrets.token_hex(16)
        message_id = secrets.token_hex(16)
        delivery_error: list[str] = []

        async def mutator(wallet: dict[str, Any]) -> None:
            entry = await self._entry_of(wallet, ctx)
            inputs = self._select(entry["proofs"], gross, keysets)
            self._remove_from_entry(entry, inputs)
            keep = split_amount(_sum_proofs(inputs) - _fee_for(inputs, keysets) - gross)
            counters = self._reserve(wallet, keyset["id"], len(keep))
            delivery: dict[str, Any] = {"recipient": recipient_did, "messageId": message_id, "delivered": False}
            if memo:
                delivery["memo"] = memo
            entry.setdefault("operations", []).append({
                "id": op_id,
                "kind": "locked-send",
                "inputs": inputs,
                "keyset": keyset["id"],
                "outputs": [
                    *send,
                    *({"amount": part, "role": "keep", "counter": counters[i]} for i, part in enumerate(keep)),
                ],
                "delivery": delivery,
                "created": _now(),
            })

        async def run(_: Any) -> str:
            swapped = await self._run_swap(ctx, op_id)
            if swapped == "done":
                failure = await self._deliver(ctx, op_id)
                if failure:
                    delivery_error.append(failure)
            return swapped

        outcome = await self._journaled(op_id, mutator, run)
        if outcome == "spent":
            raise CashuTokenSpentError("some selected proofs were already spent; the rest were kept, so try again")
        if outcome != "done":
            raise CashuUnavailableError(f"{ctx.url} has the send pending; run cashu-check")
        op = await self._read_op(ctx, op_id)
        result = {
            "token": self._encode_sent(ctx, op),
            "amount": amount,
            "fee": gross - amount,
            "operationId": op_id,
            "mint": ctx.url,
            "recipient": recipient_did,
            "messageId": message_id,
            "locktime": expiry,
            "delivered": op["delivery"]["delivered"],
        }
        if delivery_error:
            result["error"] = delivery_error[0]
        return result

    @staticmethod
    def _encode_sent(ctx: _MintContext, op: dict[str, Any]) -> str:
        proofs = [{key: value for key, value in proof.items() if key != "witness"} for proof in op["sent"]]
        return cc.encode_token(ctx.url, UNIT, proofs)

    # Sends a locked token not yet delivered, with the same message id each time,
    # which the recipient deduplicates. A failure leaves it for the next check, and
    # says why.
    async def _deliver(self, ctx: _MintContext, op_id: str) -> str | None:
        op = await self._read_op(ctx, op_id)
        delivery = (op or {}).get("delivery")
        if not delivery or delivery["delivered"] or not op.get("sent"):
            return None
        try:
            message = cashu_token(self._encode_sent(ctx, op), delivery.get("memo"), delivery["messageId"])
            await self.host.send_didcomm(message, delivery["recipient"], {"name": ctx.name})
        except Exception as exc:
            return str(exc) or type(exc).__name__

        async def mutator(wallet: dict[str, Any]) -> None:
            entry = await self._entry_of(wallet, ctx)
            stored = next((item for item in entry.get("operations") or [] if item["id"] == op_id), None)
            if stored and stored.get("delivery"):
                stored["delivery"]["delivered"] = True

        await self._mutate(mutator)
        return None

    async def _token_messages(self, name: str | None) -> list[dict[str, Any]]:
        received = await self.host.receive_didcomm({"name": name, "ack": False})
        return [item for item in received if is_cashu_token_message(item.get("message"))]

    @staticmethod
    def _message_sender(item: dict[str, Any]) -> str | None:
        metadata = item.get("metadata") or {}
        sender = metadata.get("sender") if metadata.get("authenticated") else None
        return sender.split("#")[0] if sender else None

    # A resend carries the same id. Keyed by sender too, so nobody can use a known
    # id to get someone else's message skipped.
    @classmethod
    def _message_key(cls, item: dict[str, Any]) -> str:
        return f"{cls._message_sender(item) or ''}|{(item.get('message') or {}).get('id') or item['id']}"

    @staticmethod
    def _message_body(item: dict[str, Any]) -> dict[str, Any]:
        body = (item.get("message") or {}).get("body")
        return body if isinstance(body, dict) else {}

    async def list_cashu_messages(self, name: str | None = None) -> list[dict[str, Any]]:
        identity = await self._bound_identity(name)
        id_info = await self.host.fetch_id_info(identity, await self.host._load_stored_wallet())
        mints = _mints(id_info)
        result: list[dict[str, Any]] = []
        for item in await self._token_messages(identity):
            key = self._message_key(item)
            pending = any(op.get("message") == key for entry in mints.values() for op in entry.get("operations") or [])
            if (id_info.get("cashuInbox") or {}).get(key) and not pending:
                continue
            base: dict[str, Any] = {"id": item["id"]}
            sender = self._message_sender(item)
            if sender:
                base["sender"] = sender
            body = self._message_body(item)
            if isinstance(body.get("memo"), str) and body["memo"]:
                base["memo"] = body["memo"]
            try:
                decoded = cc.decode_token(body.get("token"))
                mint = normalize_mint_url(decoded["mint"])
                if decoded["unit"] != UNIT:
                    result.append({**base, "mint": mint, "redeemable": False, "reason": f"a token in {decoded['unit']}, and this wallet holds only {UNIT}"})
                    continue
                described = {**base, "amount": _sum_proofs(decoded["proofs"]), "mint": mint}
                if pending:
                    result.append({**described, "redeemable": False, "reason": "its redemption is still pending at the mint"})
                elif mint not in mints:
                    result.append({**described, "redeemable": False, "reason": f"the mint {mint} is not added"})
                else:
                    result.append({**described, **await self._redeemable_by(decoded["proofs"], identity)})
            except Exception:
                result.append({**base, "redeemable": False, "reason": "not a valid token"})
        return result

    async def _redeemable_by(self, proofs: list[dict[str, Any]], identity: str) -> dict[str, Any]:
        now = int(time.time())
        for proof in proofs:
            lock = self._lock_of(proof["secret"])
            if lock is None:
                continue
            if lock["sigAll"] or lock["signatures"] != 1:
                return {"redeemable": False, "reason": "needs SIG_ALL or several signatures"}
            expired = "locktime" in lock and lock["locktime"] <= now
            if not (expired and not lock["refund"]) and await self._lock_key(lock, expired, identity) is None:
                return {"redeemable": False, "reason": "locked to a key this identity does not hold"}
        return {"redeemable": True}

    async def receive_cashu_messages(self, name: str | None = None) -> dict[str, Any]:
        identity = await self._bound_identity(name)
        result: dict[str, list[dict[str, Any]]] = {"redeemed": [], "failed": []}
        acknowledge: list[str] = []
        settled: set[str] = set()

        for item in await self._token_messages(identity):
            sender = self._message_sender(item)
            key = self._message_key(item)
            body = self._message_body(item)
            token = body.get("token")

            def fail(reason: str, mint: str | None = None, acknowledged: bool = False, item: dict[str, Any] = item, sender: str | None = sender) -> None:
                failure: dict[str, Any] = {"id": item["id"], "reason": reason, "acknowledged": acknowledged}
                if sender:
                    failure["sender"] = sender
                if mint:
                    failure["mint"] = mint
                result["failed"].append(failure)
                if acknowledged:
                    acknowledge.append(item["id"])

            mint = None
            try:
                if not isinstance(token, str):
                    raise _invalid("token")
                mint = self._token_mint(token)
                ctx = await self._context(mint, identity)
                if ctx.url not in settled:
                    settled.add(ctx.url)
                    await self._settle(ctx)

                # Seen before: a resend, or a redemption from an earlier call. Settling
                # above has finished it if it can be, and otherwise its record holds it.
                wallet = await self.host._load_stored_wallet()
                id_info = await self.host.fetch_id_info(identity, wallet)
                if (id_info.get("cashuInbox") or {}).get(key):
                    entry = await self._entry_of(wallet, ctx)
                    if any(op.get("message") == key for op in entry.get("operations") or []):
                        fail("still pending at the mint", mint)
                    else:
                        acknowledge.append(item["id"])
                    continue

                redeemed = await self._redeem(ctx, token, key)
                record: dict[str, Any] = {"id": item["id"], "amount": redeemed["amount"], "mint": mint}
                if sender:
                    record["sender"] = sender
                if isinstance(body.get("memo"), str) and body["memo"]:
                    record["memo"] = body["memo"]
                if "spent" in redeemed:
                    record["spent"] = redeemed["spent"]
                result["redeemed"].append(record)
                acknowledge.append(item["id"])
            except CashuTokenSpentError as exc:
                fail(str(exc), mint, True)
            except Exception as exc:
                fail(str(exc) or type(exc).__name__, mint)

        if acknowledge:
            # A failure here only repeats the messages, which are then seen before.
            try:
                await self.host.ack_didcomm(acknowledge, {"name": identity})
            except Exception:
                pass
        return result

    async def check_cashu(self, mint: str | None = None, name: str | None = None) -> dict[str, int]:
        total = {"settled": 0, "open": 0}
        identity = await self._bound_identity(name)
        dropped = 0
        rotated = 0
        for url, _ in await self._scoped_entries(mint, identity):
            ctx = await self._context(url, identity)
            result = await self._settle(ctx)
            total["settled"] += result["settled"]
            total["open"] += result["open"]
            dropped += await self._drop_spent(ctx)
            rotated += await self._rotate_keysets(ctx)
        if dropped:
            total["dropped"] = dropped
        if rotated:
            total["rotated"] = rotated
        return total

    async def _rotate_keysets(self, ctx: _MintContext) -> int:
        """Mints retire keysets, and may eventually stop honouring them, so proofs
        under an inactive one move to the active one while they still can. A failure
        leaves them spendable, or a record for settlement, and the next check tries
        again."""
        try:
            keyset, keysets = await self._active_keyset(ctx)
            inactive = {item["id"] for item in keysets if not item.get("active")}
            proofs = (await self._entry_of(await self.host._load_stored_wallet(), ctx))["proofs"]
            inputs = [proof for proof in proofs if proof["id"] in inactive]
            value = _sum_proofs(inputs) - _fee_for(inputs, keysets)
            # Worth no more than the fee to move them, they stay where they are.
            if value <= 0:
                return 0
            op_id = secrets.token_hex(16)

            async def mutator(wallet: dict[str, Any]) -> None:
                entry = await self._entry_of(wallet, ctx)
                self._remove_from_entry(entry, inputs)
                self._journal_swap(wallet, entry, op_id, "swap", inputs, keyset["id"], value)

            async def run(_: Any) -> str:
                return await self._run_swap(ctx, op_id)

            outcome = await self._journaled(op_id, mutator, run)
            return value if outcome == "done" else 0
        except (CashuMintError, CashuUnavailableError):
            return 0

    async def _drop_spent(self, ctx: _MintContext) -> int:
        """Proofs spent elsewhere, as by another copy of the wallet, otherwise stay in
        the balance until an operation selects them and fails."""
        proofs = (await self._entry_of(await self.host._load_stored_wallet(), ctx))["proofs"]
        try:
            states = await ctx.client.states([cc.proof_y(proof["secret"]) for proof in proofs])
        except (CashuMintError, CashuUnavailableError):
            return 0
        spent = [proof for proof in proofs if states.get(cc.proof_y(proof["secret"])) == "SPENT"]
        if spent:
            async def mutator(wallet: dict[str, Any]) -> None:
                self._remove_from_entry(await self._entry_of(wallet, ctx), spent)

            await self._mutate(mutator)
        return _sum_proofs(spent)

    async def restore_cashu(self, mint: str | None = None, name: str | None = None) -> dict[str, int]:
        ctx = await self._context(mint, name)
        await self._settle(ctx)
        totals = {"restored": 0, "amount": 0}
        # Every keyset, inactive included: proofs minted under a rotated keyset are
        # still redeemable.
        for keyset in await ctx.client.keysets():
            proofs, highest, _ = await self._scan_keyset(ctx, keyset["id"])
            spendable = await self._unspent(ctx, proofs)

            async def mutator(wallet: dict[str, Any], keyset_id: str = keyset["id"], top: int = highest, found: list[dict[str, Any]] = spendable) -> None:
                state = self._counters(wallet).setdefault(keyset_id, {"next": 0, "free": []})
                state["next"] = max(state["next"], top + 1)
                entry = await self._entry_of(wallet, ctx)
                before = len(entry["proofs"])
                value = _sum_proofs(entry["proofs"])
                self._credit(wallet, entry, await self._without_reserved(wallet, found))
                totals["restored"] += len(entry["proofs"]) - before
                totals["amount"] += _sum_proofs(entry["proofs"]) - value

            await self._mutate(mutator)
        return totals

    async def reclaim_cashu(self, operation_id: str, name: str | None = None) -> dict[str, Any]:
        identity = await self._bound_identity(name)
        entries = await self._scoped_entries(None, identity)
        found = next(
            (url for url, entry in entries if any(op["id"] == operation_id and op.get("sent") for op in entry.get("operations") or [])),
            None,
        )
        if found is None:
            raise _invalid("operationId")
        ctx = await self._context(found, identity)
        keyset, keysets = await self._active_keyset(ctx)

        if operation_id in self._active:
            raise CashuUnavailableError(f"send {operation_id} is being settled; try again")

        # Reserved before anything is awaited, and held through the mint request, so a
        # concurrent call or settlement cannot get in, or clear the mark by failing.
        async def work() -> dict[str, Any]:
            # A locked token is signed before the record changes: a lock still in force
            # refuses here and leaves the send outstanding.
            held = (await self._read_op(ctx, operation_id) or {}).get("sent") or []
            signed = await self._sign_locked(ctx, held)

            # The token becomes an ordinary swap's inputs, in one write, so the record
            # can be finished after a crash and the value never appears twice. It keeps
            # its id: a refusal puts the token back, to be reclaimed again.
            async def mutator(wallet: dict[str, Any]) -> int:
                entry = await self._entry_of(wallet, ctx)
                op = next((item for item in entry.get("operations") or [] if item["id"] == operation_id and item.get("sent")), None)
                if op is None:
                    raise _invalid("operationId")
                value = _sum_proofs(signed) - _fee_for(signed, keysets)
                delivery = op.get("delivery")
                self._retire(entry, operation_id)
                self._journal_swap(wallet, entry, operation_id, "swap", signed, keyset["id"], value, True)
                # A refusal puts the send back as it was, still to be delivered.
                if delivery:
                    entry["operations"][-1]["delivery"] = delivery
                return value

            report = {"redeemed": 0, "recovered": 0, "pending": 0, "refused": 0}
            amount = await self._mutate(mutator)
            outcome = await self._run_swap(ctx, operation_id, False, report)
            if outcome == "spent":
                if not report["recovered"] and not report["pending"]:
                    raise CashuTokenSpentError("the recipient already redeemed this token")
                result = {"amount": report["recovered"], "mint": ctx.url, "redeemed": report["redeemed"]}
                if report["pending"]:
                    result["pending"] = report["pending"]
                return result
            if outcome != "done":
                raise CashuUnavailableError(f"{ctx.url} has the reclaim pending; run cashu-check")
            return {"amount": amount, "mint": ctx.url}

        return await self._with_active(operation_id, work)
