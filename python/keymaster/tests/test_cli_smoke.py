from __future__ import annotations

import argparse

from keymaster.cli import build_parser


def test_cli_parser_builds_with_stable_commands() -> None:
    parser = build_parser()
    subparsers = [
        action
        for action in parser._actions
        if isinstance(action, argparse._SubParsersAction)
    ]

    assert subparsers, "CLI parser has no subcommands"

    commands = subparsers[0].choices
    required = {
        "create-id",
        "backup-wallet-file",
        "create-asset",
        "resolve-did",
        "create-vault",
        "add-vault-item",
        "create-dmail",
        "send-dmail",
        "list-registries",
    }

    missing = sorted(required - commands.keys())
    assert not missing, f"Missing expected commands: {', '.join(missing)}"


def test_fix_wallet_prints_removed_unresolved_and_kept_identities(capsys) -> None:
    import asyncio

    from keymaster.cli import cmd_fix_wallet

    class FakeKeymaster:
        async def fix_wallet(self):
            return {
                "idsRemoved": 1, "ownedRemoved": 0, "heldRemoved": 2, "aliasesRemoved": 0,
                "idsUnresolved": 1, "ownedUnresolved": 0, "heldUnresolved": 1, "aliasesUnresolved": 1,
                "idsKept": ["Alice", "Bob"],
            }

    asyncio.run(cmd_fix_wallet(FakeKeymaster(), argparse.Namespace()))

    assert capsys.readouterr().out.splitlines() == [
        "1 IDs and 0 owned DIDs and 2 held DIDs and 0 aliases were removed",
        "1 IDs and 0 owned DIDs and 1 held DIDs and 1 aliases did not resolve and were kept",
        "Deactivated IDs kept because they hold Cashu or Lightning state: Alice, Bob",
    ]


INCOMPLETE_WALLET = {
    "version": 2,
    "ids": {"Bob": {"did": "did:cid:bob", "account": 0, "index": 0}},
    "current": "Bob",
    "ownedIncomplete": ["did:cid:bob"],
}
INCOMPLETE_WARNING = (
    "Warning: the owned assets of Bob may be incomplete, because the controller index could not be read. "
    "Run fix-wallet to finish rebuilding them."
)


def test_recovery_commands_warn_about_incomplete_owned_lists(capsys) -> None:
    import asyncio
    import json

    from keymaster.cli import cmd_recover_id, cmd_recover_wallet_did

    class FakeKeymaster:
        async def recover_wallet(self, did=None):
            return INCOMPLETE_WALLET

        async def recover_id(self, did):
            return "Bob"

        async def load_wallet(self):
            return INCOMPLETE_WALLET

    asyncio.run(cmd_recover_wallet_did(FakeKeymaster(), argparse.Namespace(did=None)))
    captured = capsys.readouterr()
    assert json.loads(captured.out) == INCOMPLETE_WALLET
    assert captured.err.strip() == INCOMPLETE_WARNING

    asyncio.run(cmd_recover_id(FakeKeymaster(), argparse.Namespace(did="did:cid:bob")))
    captured = capsys.readouterr()
    assert captured.out.strip() == "Bob"
    assert captured.err.strip() == INCOMPLETE_WARNING
