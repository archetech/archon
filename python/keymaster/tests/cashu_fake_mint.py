from __future__ import annotations

import hashlib
import json
import math
import re
import secrets
import time
from typing import Any

import httpx

from bolt11 import Bolt11, MilliSatoshi, Tags, decode as decode_bolt11, encode as encode_bolt11
from keymaster.cashu_crypto import (
    p2pk_lock,
    verify_p2pk_witness,
    blind_sign,
    create_dleq,
    hash_to_curve,
    proof_y,
    public_key_hex,
    verify_mint_quote,
)
from keymaster.net import send_capped

# Taken before a test can stand in for httpx.AsyncClient (FakeRelay).
_AsyncClient = httpx.AsyncClient


class MintRefusal(Exception):
    def __init__(self, code: int, detail: str) -> None:
        super().__init__(detail)
        self.code = code


def signed_invoice(sats: int | None = None) -> str:
    """A signed mainnet invoice. Fresh each call, as a mint's own would be."""
    tags = Tags.from_dict(
        {
            "payment_hash": secrets.token_hex(32),
            "description": "cashu test",
            "payment_secret": secrets.token_hex(32),
            "features": {"var_onion_optin": "required", "payment_secret": "required"},
        }
    )
    amount = None if sats is None else MilliSatoshi(sats * 1000)
    invoice = Bolt11(currency="bc", date=int(time.time()), tags=tags, amount_msat=amount)
    return encode_bolt11(invoice, secrets.token_hex(32))


class FakeMint:
    """A mint that really signs, as in tests/keymaster/cashu-fake-mint.ts. Journal
    recovery can only be tested against something that enforces double-spend rules."""

    def __init__(self, input_fee_ppk: int = 0, nuts: list[int] | None = None) -> None:
        self.input_fee_ppk = input_fee_ppk
        self.nuts = nuts if nuts is not None else [4, 5, 7, 8, 9, 11, 12, 20]
        # Every keyset the mint has had, by id: its private keys by amount.
        self.keysets: dict[str, dict[int, bytes]] = {}
        self.rotate()
        self.spent: set[str] = set()
        self.signed: dict[str, dict[str, Any]] = {}
        self.mint_quotes: dict[str, dict[str, Any]] = {}
        self.melt_quotes: dict[str, dict[str, Any]] = {}
        self.requests: list[str] = []
        # The admin key header of each request, or None where it had none.
        self.admin_keys: list[str | None] = []
        # When set, the answer to /v1/keysets is padded to this many bytes.
        self.pad_keysets: int | None = None
        # The invoice a mint quote carries; a test can make it dishonest.
        self.invoice_for = signed_invoice
        # What a melt quote says the invoice costs; a test can make it dishonest.
        self.melt_amount_override = None
        # The fee reserve a melt quote asks for.
        self.fee_reserve = 10
        self.melt_routing_fee = 1
        self.melt_outcome = "PAID"
        # Mints differ here: NUT-00 lists 11003, cdk-mintd sends 20006 on a mint.
        self.already_signed_code = 11003
        # When set, /v1/checkstate answers for only this many proofs.
        self.states_limit = None
        # Runs while a request is on the wire, before the mint answers it.
        self.on_request = None
        self._lose: set[str] = set()
        self._refuse: dict[str, MintRefusal] = {}
        self._next = 0

    def rotate(self) -> None:
        """Retires the active keyset. Its proofs stay redeemable; nothing new is signed."""
        generation = len(self.keysets)
        keys = {2**bit: hashlib.sha256(f"fake-mint-{generation}-{bit}".encode()).digest() for bit in range(16)}
        public = "".join(public_key_hex(key) for key in keys.values())
        self.keyset_id = "01" + hashlib.sha256(public.encode()).hexdigest()
        self.keysets[self.keyset_id] = keys

    def pay_mint_quote(self, quote: str) -> None:
        self.mint_quotes[quote]["state"] = "PAID"

    def lose_response(self, path: str) -> None:
        self._lose.add(path)

    def refuse_next(self, path: str, code: int, detail: str) -> None:
        self._refuse[path] = MintRefusal(code, detail)

    def _sign(self, outputs: list[dict[str, Any]]) -> list[dict[str, Any]]:
        signatures = []
        for output in outputs:
            if output["id"] != self.keyset_id:
                raise MintRefusal(12002, "keyset inactive")
            key = self.keysets[self.keyset_id][output["amount"]]
            nonce = hashlib.sha256(key + output["B_"].encode()).digest()
            signature = {
                "id": self.keyset_id,
                "amount": output["amount"],
                "C_": blind_sign(output["B_"], key),
                "dleq": create_dleq(output["B_"], key, nonce),
            }
            self.signed[output["B_"]] = signature
            signatures.append(signature)
        return signatures

    def _check_outputs(self, outputs: list[dict[str, Any]]) -> None:
        if any(output["B_"] in self.signed for output in outputs):
            raise MintRefusal(self.already_signed_code, "outputs already signed")

    def _spend(self, inputs: list[dict[str, Any]]) -> None:
        if len({proof["secret"] for proof in inputs}) != len(inputs):
            raise MintRefusal(11007, "duplicate inputs")
        for proof in inputs:
            expected = hash_to_curve(proof["secret"].encode()).multiply(self.keysets[proof["id"]][proof["amount"]])
            if expected.format().hex() != proof["C"]:
                raise MintRefusal(10003, "invalid proof")
            if proof_y(proof["secret"]) in self.spent:
                raise MintRefusal(11001, "token already spent")
            if not self._authorised(proof):
                raise MintRefusal(20008, "witness missing or invalid")
        self.spent.update(proof_y(proof["secret"]) for proof in inputs)

    # NUT-11, as cdk-mintd applies it: a main key always, and past the locktime a
    # refund key too, or no signature at all if the proof names no refund key.
    @staticmethod
    def _authorised(proof: dict[str, Any]) -> bool:
        lock = p2pk_lock(proof["secret"])
        if lock is None:
            return True
        keys = list(lock["keys"])
        if lock.get("locktime", float("inf")) <= time.time():
            if not lock["refund"]:
                return True
            keys += lock["refund"]
        return any(verify_p2pk_witness(proof["secret"], proof.get("witness"), key) for key in keys)

    def _fee(self, inputs: list[dict[str, Any]]) -> int:
        return -(-len(inputs) * self.input_fee_ppk // 1000)

    def _route(self, method: str, path: str, body: Any) -> Any:
        if method == "GET" and path == "/v1/info":
            return {"name": "Fake mint", "version": "fake/1", "nuts": {str(nut): {"supported": True} for nut in self.nuts}}
        if method == "GET" and path == "/v1/keysets":
            return {
                "keysets": [
                    {"id": keyset, "unit": "sat", "active": keyset == self.keyset_id, "input_fee_ppk": self.input_fee_ppk}
                    for keyset in self.keysets
                ]
            }
        if method == "GET" and path.startswith("/v1/keys/"):
            keyset = path.rsplit("/", 1)[1]
            keys = {str(amount): public_key_hex(key) for amount, key in self.keysets[keyset].items()}
            return {"keysets": [{"id": keyset, "unit": "sat", "keys": keys}]}
        if method == "POST" and path == "/v1/mint/quote/bolt11":
            self._next += 1
            quote = f"mq{self._next}"
            self.mint_quotes[quote] = {"amount": body["amount"], "state": "UNPAID", "pubkey": body.get("pubkey"), "expiry": int(time.time()) + 600}
            return {"quote": quote, "request": self.invoice_for(body["amount"]), "unit": "sat", **self.mint_quotes[quote]}
        if method == "GET" and path.startswith("/v1/mint/quote/bolt11/"):
            quote = path.rsplit("/", 1)[1]
            return {"quote": quote, "request": "lnbc", "unit": "sat", **self.mint_quotes[quote]}
        if method == "POST" and path == "/v1/mint/bolt11":
            quote = self.mint_quotes[body["quote"]]
            if quote["state"] == "ISSUED":
                raise MintRefusal(20002, "quote already issued")
            if quote["state"] != "PAID":
                raise MintRefusal(20001, "quote not paid")
            if quote.get("pubkey") and not verify_mint_quote(quote["pubkey"], body["quote"], body["outputs"], body.get("signature", "")):
                raise MintRefusal(20008, "bad quote signature")
            self._check_outputs(body["outputs"])
            quote["state"] = "ISSUED"
            return {"signatures": self._sign(body["outputs"])}
        if method == "POST" and path == "/v1/swap":
            self._check_outputs(body["outputs"])
            total = sum(proof["amount"] for proof in body["inputs"])
            if total - self._fee(body["inputs"]) != sum(output["amount"] for output in body["outputs"]):
                raise MintRefusal(11002, "transaction unbalanced")
            self._spend(body["inputs"])
            return {"signatures": self._sign(body["outputs"])}
        if method == "POST" and path == "/v1/melt/quote/bolt11":
            self._next += 1
            quote = f"xq{self._next}"
            msat = decode_bolt11(body["request"]).amount_msat
            amount = self.melt_amount_override if self.melt_amount_override is not None else math.ceil(int(msat or 0) / 1000)
            self.melt_quotes[quote] = {"amount": amount, "fee_reserve": self.fee_reserve, "state": "UNPAID", "request": body["request"]}
            return {"quote": quote, "unit": "sat", "expiry": int(time.time()) + 600, **self.melt_quotes[quote]}
        if method == "GET" and path.startswith("/v1/melt/quote/bolt11/"):
            quote = path.rsplit("/", 1)[1]
            return {"quote": quote, "unit": "sat", "expiry": 0, **self.melt_quotes[quote]}
        if method == "POST" and path == "/v1/melt/bolt11":
            quote = self.melt_quotes[body["quote"]]
            self._check_outputs(body["outputs"])
            self._spend(body["inputs"])
            if self.melt_outcome != "PAID":
                quote["state"] = self.melt_outcome
                if self.melt_outcome == "UNPAID":
                    self.spent.difference_update(proof_y(proof["secret"]) for proof in body["inputs"])
                return {"quote": body["quote"], "unit": "sat", "expiry": 0, **quote}
            quote["state"] = "PAID"
            quote["payment_preimage"] = "ab" * 32
            total = sum(proof["amount"] for proof in body["inputs"])
            overpaid = total - self._fee(body["inputs"]) - quote["amount"] - self.melt_routing_fee
            parts = [1 << bit for bit in range(overpaid.bit_length()) if overpaid >> bit & 1]
            change = [{**output, "amount": part} for output, part in zip(body["outputs"], parts)]
            quote["change"] = self._sign(change)
            return {"quote": body["quote"], "unit": "sat", "expiry": 0, **quote}
        if method == "POST" and path == "/v1/checkstate":
            return {"states": [{"Y": y, "state": "SPENT" if y in self.spent else "UNSPENT", "witness": None} for y in body["Ys"][:self.states_limit]]}
        if method == "POST" and path == "/v1/restore":
            found = [output for output in body["outputs"] if output["B_"] in self.signed]
            return {"outputs": found, "signatures": [self.signed[output["B_"]] for output in found]}
        return None

    async def fetch(
        self, method: str, url: str, headers: Any = None, json_body: Any = None, timeout: float = 30.0,
        max_bytes: int | None = None,
    ) -> httpx.Response:
        response = await self._answer(method, url, headers, json_body)
        # Read as the real fetches read, so that max_bytes applies.
        async with _AsyncClient(transport=httpx.MockTransport(lambda _request: response)) as client:
            return await send_capped(client, client.build_request(method, url), max_bytes)

    async def _answer(self, method: str, url: str, headers: Any, json_body: Any) -> httpx.Response:
        path = httpx.URL(url).path.removeprefix("/cashu")
        self.requests.append(f"{method} {path}")
        self.admin_keys.append((headers or {}).get("X-Archon-Admin-Key"))
        if self.on_request:
            await self.on_request(path)
        refusal = self._refuse.pop(path, None)
        try:
            if refusal:
                raise refusal
            result = self._route(method, path, json_body)
        except MintRefusal as error:
            return httpx.Response(400, json={"code": error.code, "detail": str(error)})
        if path in self._lose:
            self._lose.discard(path)
            raise httpx.ReadError("connection lost")
        if result is None:
            return httpx.Response(404, json={"detail": "not found"})
        if path == "/v1/keysets" and self.pad_keysets:
            return httpx.Response(200, json={**result, "padding": "x" * self.pad_keysets})
        return httpx.Response(200, json=result)


class FakeRelay:
    """A DIDComm mailbox, standing in for httpx.AsyncClient in the Keymaster."""

    def __init__(self) -> None:
        self.mailbox: list[dict[str, str]] = []
        self.down = False
        self._next = 0

    def client(self, **_: Any) -> "FakeRelay":
        return self

    async def __aenter__(self) -> "FakeRelay":
        return self

    async def __aexit__(self, *_: Any) -> None:
        return None

    def _answer(self, url: str, body: Any = None, content: Any = None) -> httpx.Response:
        if self.down:
            return httpx.Response(503, json={"error": "relay down"})
        if url.endswith("/challenge"):
            return httpx.Response(200, json={"challenge": "challenge"})
        if url.endswith("/messages"):
            envelope = content.decode() if isinstance(content, bytes) else content
            ids = []
            for recipient in json.loads(envelope)["recipients"]:
                self._next += 1
                ids.append(f"mail-{self._next}")
                self.mailbox.append({"id": ids[-1], "to": recipient["header"]["kid"].split("#")[0], "message": envelope})
            return httpx.Response(200, json={"ids": ids})
        if url.endswith("/messages/fetch"):
            messages = [{"id": item["id"], "message": item["message"]} for item in self.mailbox if item["to"] == body["did"]]
            return httpx.Response(200, json={"messages": messages})
        if url.endswith("/messages/remove"):
            before = len(self.mailbox)
            self.mailbox = [item for item in self.mailbox if item["to"] != body["did"] or item["id"] not in body["ids"]]
            return httpx.Response(200, json={"removed": before - len(self.mailbox)})
        return httpx.Response(404, json={})

    async def get(self, url: str, **_: Any) -> httpx.Response:
        return self._answer(url)

    async def post(self, url: str, json: Any = None, content: Any = None, **_: Any) -> httpx.Response:
        return self._answer(url, json, content)
