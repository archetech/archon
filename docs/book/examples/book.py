"""What the book's Python examples share, as book.ts is for the TypeScript
ones. Each example is a script that passes an async function to run(), which
calls it with a Book: a Keymaster with a new, empty wallet, a way to make
another one on the same node, the node's client, and log.

The node is the one at ARCHON_GATEKEEPER_URL, and identities are created on
ARCHON_DEFAULT_REGISTRY (`hyperswarm` unless set; the test stack sets
`local`, its only registry).

An example that anchors on BTC:mainnet, as chapter 10's do, runs against the
book's test node (tests/book/chain-node.ts) instead of the test stack, which
has no chain, and calls anchor().
"""
import asyncio
import copy
import json
import os
from dataclasses import dataclass
from typing import Any, Awaitable, Callable

import httpx
from keymaster import Keymaster
from keymaster.gatekeeper_client import GatekeeperClient


class MemoryWallet:
    """A wallet store that keeps the wallet in memory only, as a user's wallet
    in a browser is kept in the browser. An app keeps its own wallet in a
    file (JsonWalletStore) or a database instead."""

    def __init__(self) -> None:
        self._wallet: dict[str, Any] | None = None

    def save_wallet(self, wallet: dict[str, Any], overwrite: bool = False) -> bool:
        if self._wallet is not None and not overwrite:
            return False
        self._wallet = copy.deepcopy(wallet)
        return True

    def load_wallet(self) -> dict[str, Any] | None:
        return copy.deepcopy(self._wallet)


def log(*values: Any) -> None:
    """Prints values as the TypeScript examples' log does: text as it is,
    anything else as indented JSON."""
    print(" ".join(value if isinstance(value, str) else json.dumps(value, indent=2, ensure_ascii=False) for value in values))


@dataclass
class Book:
    keymaster: Keymaster
    new_keymaster: Callable[[], Awaitable[Keymaster]]
    gatekeeper: GatekeeperClient
    log: Callable[..., None]


async def anchor(gatekeeper: GatekeeperClient) -> None:
    """Puts every operation waiting for BTC:mainnet into a new block, as a
    node's chain mediator does when it finds its batch on the chain, and as
    10-publishing/node.ts does for the TypeScript examples. The book's test
    node does this on request; on a real node an app waits for the mediator."""
    async with httpx.AsyncClient() as client:
        response = await client.post(f"{gatekeeper.url}/book/anchor")
        response.raise_for_status()


def run(example: Callable[[Book], Awaitable[None]]) -> None:
    async def main() -> None:
        gatekeeper = GatekeeperClient(os.environ.get("ARCHON_GATEKEEPER_URL", "http://localhost:4224"))
        registry = os.environ.get("ARCHON_DEFAULT_REGISTRY", "hyperswarm")
        try:
            async def new_keymaster() -> Keymaster:
                keymaster = Keymaster(gatekeeper, MemoryWallet(), "passphrase", default_registry=registry)
                await keymaster.load_or_create_wallet()
                return keymaster

            await example(Book(await new_keymaster(), new_keymaster, gatekeeper, log))
        finally:
            await gatekeeper.close()

    asyncio.run(main())
