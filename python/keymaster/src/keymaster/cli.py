"""Keymaster CLI — Python port of packages/keymaster/src/cli.ts.

Mirrors the TypeScript CLI command surface by instantiating the Python
Keymaster library directly against a remote gatekeeper HTTP endpoint and a
local wallet file, JSON or SQLite. Command names, argument shapes, and output
formats match the TypeScript CLI so tooling can swap implementations, and both
CLIs resolve and open the same wallet on one machine.

Environment:
    ARCHON_NODE_URL / ARCHON_GATEKEEPER_URL  Gatekeeper HTTP URL (default http://localhost:4224)
    ARCHON_WALLET_PATH                        Wallet file path (default ~/.archon/wallet.json,
                                              wallet.db for sqlite, or ./wallet.json if
                                              one is already there)
    ARCHON_WALLET_TYPE                        Wallet backend: json (default) or sqlite
    ARCHON_PASSPHRASE                         Wallet passphrase, for automation. Asked for
                                              when unset and a terminal is attached
    ARCHON_PASSPHRASE_FILE                    File holding the passphrase (default
                                              ~/.archon/passphrase)
    ARCHON_DEFAULT_REGISTRY                   Default registry (optional)
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import getpass
import json
import os
import re
import sys
from pathlib import Path

from dotenv import load_dotenv
from collections.abc import Mapping
from typing import Any, Callable

from keymaster.cashu import CashuQuoteUnpaidError
from keymaster.core import Keymaster, KeymasterError, WalletNotFoundError
from keymaster.gatekeeper_client import GatekeeperClient
from keymaster.wallet_store import JsonWalletStore, SqliteWalletStore


UPDATE_OK = "OK"
UPDATE_FAILED = "Update failed"
LIGHTNING_ZAP_STATUS_CHECKS = 3
LIGHTNING_ZAP_STATUS_DELAY_MS = 1000
CASHU_CLAIM_ATTEMPTS = 5
CASHU_CLAIM_DELAY_MS = 1000


def _print_json(value: Any) -> None:
    print(json.dumps(value, indent=4, default=_json_default))


def _json_default(obj: Any) -> Any:
    if isinstance(obj, (bytes, bytearray)):
        return base64.b64encode(bytes(obj)).decode("ascii")
    raise TypeError(f"Object of type {type(obj).__name__} is not JSON serializable")


class CommandError(Exception):
    """A command that could not do what it was asked.

    Raised rather than reported in place, so the dispatcher gives it a failing
    status: a handler that prints its complaint and returns is indistinguishable
    from one that succeeded.
    """


def _report_write(ok: Any, done: str = UPDATE_OK, refused: str = UPDATE_FAILED) -> None:
    """The outcome of a write the node was asked for.

    One it refused is a failure like any other: ``keymaster revoke-did <id> &&
    next`` must not run ``next`` after a revocation that did not happen.
    """
    if not ok:
        raise CommandError(refused)
    print(done)


class WalletLocationError(Exception):
    """The configured path cannot be opened as it stands.

    Raised before a store is constructed, so nothing is created on the way to
    reporting it.
    """


PASSPHRASE_PROMPT = "Wallet passphrase: "


ARCHON_HOME_DIRECTORY = ".archon"


def saved_passphrase_file() -> str:
    """Where a prompted passphrase is offered a home, and read back from."""
    return str(Path.home() / ARCHON_HOME_DIRECTORY / "passphrase")


def wallet_backend(value: str | None) -> str:
    """Which store ARCHON_WALLET_TYPE asks for.

    The two backends, and nothing else. Reading an unknown value as JSON would
    open an empty JSON wallet for someone whose wallet is SQLite, and offer
    them a new identity -- the silent second wallet these rules exist to
    prevent, off a typo. Mirrors the TypeScript walletBackend, message
    included.
    """
    if value in (None, "", "json"):
        return "json"

    if value == "sqlite":
        return "sqlite"

    raise ValueError(f'Unsupported ARCHON_WALLET_TYPE "{value}"')


def default_wallet_file(wallet_type: str) -> str:
    """SQLite's own default is wallet.db, which the CLI never reaches.

    It always passes a path, so without a name per backend a SQLite database is
    written under a .json one.
    """
    return "wallet.db" if wallet_type == "sqlite" else "wallet.json"


def home_wallet_path(home_directory: str, wallet_type: str) -> str:
    return str(Path(home_directory) / ARCHON_HOME_DIRECTORY / default_wallet_file(wallet_type))


def directory_wallets(wallet_type: str) -> list[str]:
    """What to look for in the working directory, in the order it should win.

    Some SQLite wallets are named wallet.json, those are the ones holding an
    identity, and nothing about the name says which backend wrote it. The data/
    entries follow, because a SQLite wallet may still be sitting where an
    earlier release put it and its owner has nothing in the directory itself.
    """
    here = ["./wallet.json", "./wallet.db"] if wallet_type == "sqlite" else ["./wallet.json"]
    legacy = [legacy_wallet_path(wallet_type, candidate) for candidate in here]

    return here + [candidate for candidate in legacy if candidate is not None]


def legacy_wallet_path(wallet_type: str, wallet_path: str) -> str | None:
    """Where a wallet ended up when a relative path was handed to the SQLite store as a *name*.

    That hung it under the store's own data folder, so ``./wallet.json`` was
    written to ``data/wallet.json`` (#1073).

    Nothing resolves through this. It finds wallets written before a path meant
    a path, so they keep opening. Delete it, and its two callers, once those
    wallets have moved.
    """
    if wallet_type == "sqlite" and not Path(wallet_path).is_absolute():
        return str(Path("data") / wallet_path)

    return None


def stranded_wallet(
    wallet_type: str,
    wallet_path: str,
    exists: Callable[[str], bool],
) -> str | None:
    """A wallet is stranded when the path in hand holds nothing and one is readable where an earlier release put it.

    Answered before a store is opened, because opening creates the file and
    provisioning then mints a second identity on top of a wallet the owner
    still has.
    """
    if exists(wallet_path):
        return None

    legacy = legacy_wallet_path(wallet_type, wallet_path)

    return legacy if legacy and exists(legacy) else None


def stranded_wallet_message(wallet_path: str, found_at: str) -> str:
    return "\n".join(
        [
            f"no wallet at {wallet_path}, and a wallet is still at {found_at}, where earlier releases put it.",
            f"Move it to {wallet_path}, or point ARCHON_WALLET_PATH there.",
        ]
    )


def open_wallet_store(wallet_type: str, wallet_path: str) -> JsonWalletStore | SqliteWalletStore:
    """Opens the local wallet store a path names, whichever backend is configured.

    Both stores are constructed from a folder and a name, and the path in hand
    is one string. Splitting it here is what keeps a path meaning the same
    thing under either backend, rather than each caller deciding (#1073).
    """
    # Before anything is created: opening writes the file, and create-wallet or
    # create-id would then hold a new identity while the owner's wallet sits
    # where an earlier release left it.
    stranded = stranded_wallet(wallet_type, wallet_path, lambda candidate: Path(candidate).exists())

    if stranded:
        raise WalletLocationError(stranded_wallet_message(wallet_path, stranded))

    path = Path(wallet_path)
    directory = str(path.parent) if path.parent.as_posix() else "."

    if wallet_type == "sqlite":
        return SqliteWalletStore(wallet_file_name=path.name, data_folder=directory)

    return JsonWalletStore(wallet_file_name=path.name, data_folder=directory)


def resolve_wallet_path(
    env: Mapping[str, str],
    *,
    directory_wallets: list[str],
    home_wallet: str,
    exists: Callable[[str], bool],
) -> str:
    """Where a wallet lives when nothing says otherwise.

    A globally installed CLI resolving ./wallet.json ties the identity to
    whichever directory it was created in: ``cd ..`` and it is gone, and the
    "not found" message reads as an invitation to create a second one, leaving
    the first on disk somewhere the user is not looking (#980).

    The passphrase that unlocks a wallet is kept under the home directory, so
    the wallet belongs there too. A wallet already sitting in the working
    directory still wins, so a setup built that way goes on working untouched.

    Mirrors the TypeScript resolveWalletPath, including its order.
    """
    # An explicit path is an instruction, not a preference: it wins even when
    # it points at nothing, so the error names what was asked for.
    configured = env.get("ARCHON_WALLET_PATH")

    if configured:
        return configured

    for candidate in directory_wallets:
        if exists(candidate):
            return candidate

    return home_wallet


def wallet_not_found_message(wallet_path: str, home_wallet: str) -> list[str]:
    """Said when a wallet is not where it was looked for.

    ``create-wallet`` is only the right answer if there is not one already, and
    the commonest case is a wallet sitting in another directory.
    """
    lines = [f"Error: no wallet at {wallet_path}"]

    if wallet_path != home_wallet:
        lines.append(
            f"This node's own wallet lives at {home_wallet} unless ARCHON_WALLET_PATH says otherwise."
        )

    return [
        *lines,
        "A wallet made in another directory is still there — point ARCHON_WALLET_PATH at it.",
        "To start a new identity instead, run: keymaster create-wallet",
    ]

# Which source supplied it. Only a prompted one is worth offering to save.
PassphraseSource = str


def _from_file(path: str, text: str) -> str:
    # One trailing newline, which is what an editor or `echo >` leaves and what
    # the Docker secrets convention expects to be ignored. Nothing else: the
    # rest could be the passphrase.
    #
    # A file holding nothing else is a mistake rather than an empty passphrase.
    # Keymaster and encrypt_with_passphrase accept "", so passing it on would
    # encrypt a wallet with no secret at all.
    passphrase = re.sub(r"\r?\n$", "", text)

    if not passphrase:
        raise ValueError(f"the passphrase file {path} is empty")

    return passphrase


def resolve_passphrase(
    env: Mapping[str, str],
    *,
    read_file: Callable[[str], str],
    file_exists: Callable[[str], bool],
    saved_file: str,
    interactive: bool,
    prompt: Callable[[str], str],
) -> tuple[str, PassphraseSource] | None:
    """Where the CLI gets the wallet passphrase.

    The environment is the worst of the available places for it: it persists in
    shell history, is readable from /proc/<pid>/environ, is inherited by every
    child the shell spawns afterwards, and lands in CI logs. Automation still
    needs it, so it stays supported -- but it is not the only way and not the
    one a first-time reader is taught (#977).

    ``saved_file`` is read before prompting so that accepting the CLI's offer
    to write it ends the asking; otherwise every command in a session asks
    again, which is the convenience exporting it buys.

    A configured file that cannot be read raises rather than falling through to
    a prompt: an explicit path that is wrong is an error, not an invitation to
    type something else.

    Mirrors the TypeScript resolvePassphrase, including its order.
    """
    configured = env.get("ARCHON_PASSPHRASE") or env.get("ARCHON_ENCRYPTED_PASSPHRASE")

    if configured:
        return configured, "environment"

    path = env.get("ARCHON_PASSPHRASE_FILE")

    if path:
        return _from_file(path, read_file(path)), "file"

    if file_exists(saved_file):
        return _from_file(saved_file, read_file(saved_file)), "saved"

    if interactive:
        # A prompt is only possible when someone is there to answer it. Asking
        # a pipe hangs the script that opened it.
        answer = prompt(PASSPHRASE_PROMPT)

        return (answer, "prompt") if answer else None

    return None


def write_secret(file: str, passphrase: str) -> None:
    """Create the file owner-only, in one step, and move it into place.

    A secret written at the process umask is world-readable until a chmod
    lands, stays that way if the chmod fails, and follows a symlink planted at
    the path.
    """
    path = Path(file)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    temporary = path.parent / f".passphrase.{os.getpid()}"

    try:
        handle = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)

        with os.fdopen(handle, "w", encoding="utf-8") as stream:
            stream.write(f"{passphrase}\n")

        os.replace(temporary, path)
    except OSError:
        temporary.unlink(missing_ok=True)
        raise


def offer_to_save(file: str, passphrase: str) -> None:
    """Offer a prompted passphrase a home the CLI reads back.

    Typing one for every command is the price of not exporting it. Owner-only,
    and everything here goes to stderr so nothing reaches a piped stdout.
    """
    print(f"Save it to {file} so you are not asked again? [y/N] ", end="", file=sys.stderr)
    answer = sys.stdin.readline()

    if answer.strip().lower() not in ("y", "yes"):
        return

    try:
        write_secret(file, passphrase)
        print(f"Saved to {file}, readable only by you.", file=sys.stderr)
    except OSError as exc:
        # Not fatal: the command can still run on what was typed.
        print(f"Could not save to {file}: {exc}", file=sys.stderr)


def missing_passphrase_message(interactive: bool) -> list[str]:
    """What to tell someone who has not supplied one.

    A prompt they could have answered is only worth mentioning if they could
    have seen it.
    """
    options = [
        "Set ARCHON_PASSPHRASE_FILE to a file holding it, or ARCHON_PASSPHRASE for automation."
    ]

    if interactive:
        return ["Error: no wallet passphrase given.", *options]

    return ["Error: no wallet passphrase, and no terminal to ask on.", *options]


def _error(message: Any) -> None:
    if isinstance(message, dict) and "error" in message:
        print(message["error"], file=sys.stderr)
        return
    print(str(message), file=sys.stderr)


WALLET_OPTIONAL_COMMANDS = {
    "create-wallet",
    "new-wallet",
    "create-id",
    "import-wallet",
    "restore-wallet-file",
    "list-registries",
    "check-did",
    "memeplex-status",
}


# ---------------------------------------------------------------------------
# Command handlers
# ---------------------------------------------------------------------------

async def cmd_create_wallet(km: Keymaster, args: argparse.Namespace) -> None:
    wallet = await km.load_or_create_wallet()
    _print_json(wallet)


async def cmd_new_wallet(km: Keymaster, args: argparse.Namespace) -> None:
    await km.new_wallet(overwrite=True)
    _print_json(await km.load_wallet())


async def cmd_change_passphrase(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.change_passphrase(args.new_passphrase)

    # The saved file holds what this command just replaced, and is read before
    # any prompt -- left alone it locks the wallet out.
    saved = Path(saved_passphrase_file())

    if ok and saved.exists():
        write_secret(str(saved), args.new_passphrase)
        print(f"Updated {saved}.", file=sys.stderr)
    _report_write(ok, UPDATE_OK, "Failed")


def _incomplete_names(wallet: dict[str, Any], dids: list[str]) -> list[str]:
    # The names of the identities whose owned assets may be incomplete, or their
    # DIDs where the wallet has no identity with that DID.
    names = {info.get("did"): name for name, info in (wallet.get("ids") or {}).items()}
    return [names.get(did, did) for did in dids]


def _warn_incomplete(wallet: dict[str, Any], dids: list[str] | None) -> None:
    if dids:
        print(
            f"Warning: the owned assets of {', '.join(_incomplete_names(wallet, dids))} may be incomplete, "
            "because the controller index could not be read. Run fix-wallet to finish rebuilding them.",
            file=sys.stderr,
        )


async def cmd_check_wallet(km: Keymaster, args: argparse.Namespace) -> None:
    result = await km.check_wallet()
    checked = result.get("checked", 0)
    unresolved = result.get("unresolved", 0)
    deleted = result.get("deleted", 0)
    elsewhere = result.get("ownedElsewhere", 0)
    missing = result.get("ownedMissing", 0)
    if unresolved == 0 and deleted == 0 and elsewhere == 0 and missing == 0 and not result.get("ownedUnchecked"):
        print(f"{checked} DIDs checked, no problems found")
    else:
        print(
            f"{checked} DIDs checked, {deleted} deactivated DIDs found, "
            f"{elsewhere} owned DIDs controlled by another DID, {missing} owned DIDs missing from the wallet, "
            f"{unresolved} DIDs did not resolve"
        )
    if result.get("backupSize") is not None:
        print(f"A wallet backup would be {result['backupSize']} of at most {result.get('backupLimit')} bytes")
    if result.get("ownedUnchecked"):
        names = _incomplete_names(await km.load_wallet(), result["ownedUnchecked"])
        print(
            f"Warning: owned DIDs missing from the wallet were not counted for {', '.join(names)}, "
            "because the controller index could not be read",
            file=sys.stderr,
        )
    if result.get("ownedIncomplete"):
        _warn_incomplete(await km.load_wallet(), result["ownedIncomplete"])


async def cmd_fix_wallet(km: Keymaster, args: argparse.Namespace) -> None:
    result = await km.fix_wallet()
    ids_removed = result.get("idsRemoved", 0)
    owned_removed = result.get("ownedRemoved", 0)
    held_removed = result.get("heldRemoved", 0)
    aliases_removed = result.get("aliasesRemoved", 0)
    print(
        f"{ids_removed} IDs and {owned_removed} owned DIDs and "
        f"{held_removed} held DIDs and {aliases_removed} aliases were removed"
    )
    ids_unresolved = result.get("idsUnresolved", 0)
    owned_unresolved = result.get("ownedUnresolved", 0)
    held_unresolved = result.get("heldUnresolved", 0)
    aliases_unresolved = result.get("aliasesUnresolved", 0)
    if ids_unresolved + owned_unresolved + held_unresolved + aliases_unresolved > 0:
        print(
            f"{ids_unresolved} IDs and {owned_unresolved} owned DIDs and "
            f"{held_unresolved} held DIDs and {aliases_unresolved} aliases did not resolve and were kept"
        )
    ids_kept = result.get("idsKept") or []
    if ids_kept:
        print(f"Deactivated IDs kept because they hold Cashu or Lightning state: {', '.join(ids_kept)}")
    if result.get("ownedAdded"):
        print(f"{result['ownedAdded']} owned DIDs were added from the controller index")
    if result.get("ownedIncomplete"):
        _warn_incomplete(await km.load_wallet(), result["ownedIncomplete"])


async def cmd_import_wallet(km: Keymaster, args: argparse.Namespace) -> None:
    wallet = await km.new_wallet(mnemonic=args.recovery_phrase)
    _print_json(wallet)


async def cmd_show_wallet(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.load_wallet())


async def cmd_backup_wallet_file(km: Keymaster, args: argparse.Namespace) -> None:
    wallet = await km.export_encrypted_wallet()
    Path(args.file).write_text(json.dumps(wallet, indent=4), encoding="utf-8")
    print(UPDATE_OK)


async def cmd_restore_wallet_file(km: Keymaster, args: argparse.Namespace) -> None:
    wallet = json.loads(Path(args.file).read_text(encoding="utf-8"))
    ok = await km.save_wallet(wallet, overwrite=True)
    _report_write(ok)


async def cmd_show_mnemonic(km: Keymaster, args: argparse.Namespace) -> None:
    print(await km.decrypt_mnemonic())


async def cmd_backup_wallet_did(km: Keymaster, args: argparse.Namespace) -> None:
    print(await km.backup_wallet())


async def cmd_recover_wallet_did(km: Keymaster, args: argparse.Namespace) -> None:
    wallet = await km.recover_wallet(args.did)
    _print_json(wallet)
    _warn_incomplete(wallet, wallet.get("ownedIncomplete"))


# Identity --------------------------------------------------------------------

async def cmd_create_id(km: Keymaster, args: argparse.Namespace) -> None:
    opts = {"registry": args.registry} if args.registry else {}
    # create-id is allowed to run before a wallet exists, so it is one of the
    # two commands that provision. It reads the wallet without its owned
    # assets, which load_or_create_wallet would hand back.
    try:
        await km.list_ids()
    except WalletNotFoundError:
        await km.new_wallet()
    print(await km.create_id(args.name, opts or None))
    # A wallet is created on demand, so any create-id may be the run that made
    # one. On stderr, so it cannot land in a piped DID.
    print("Back up your wallet: keymaster show-mnemonic", file=sys.stderr)


async def cmd_resolve_id(km: Keymaster, args: argparse.Namespace) -> None:
    current = await km.get_current_id()
    if not current:
        raise CommandError("No current ID set")
    id_info = await km.fetch_id_info(current)
    _print_json(await km.resolve_did(id_info["did"]))


async def cmd_backup_id(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.backup_id()
    _report_write(ok)


async def cmd_recover_id(km: Keymaster, args: argparse.Namespace) -> None:
    print(await km.recover_id(args.did))
    wallet = await km.load_wallet()
    _warn_incomplete(wallet, wallet.get("ownedIncomplete"))


async def cmd_remove_id(km: Keymaster, args: argparse.Namespace) -> None:
    await km.remove_id(args.name)
    print(f"ID {args.name} removed")


async def cmd_rename_id(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.rename_id(args.old_name, args.new_name)
    _report_write(ok)


async def cmd_list_ids(km: Keymaster, args: argparse.Namespace) -> None:
    current = await km.get_current_id()
    for name in await km.list_ids():
        if name == current:
            print(f"{name}  <<< current")
        else:
            print(name)


async def cmd_list_registries(km: Keymaster, args: argparse.Namespace) -> None:
    for registry in await km.list_registries():
        print(registry)


async def cmd_use_id(km: Keymaster, args: argparse.Namespace) -> None:
    await km.set_current_id(args.name)
    print(UPDATE_OK)


async def cmd_rotate_keys(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.rotate_keys()
    _report_write(ok)


# DID -------------------------------------------------------------------------

async def cmd_check_did(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.check_did(args.did))


async def cmd_repair_did(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.repair_did(args.did))


async def cmd_resolve_did(km: Keymaster, args: argparse.Namespace) -> None:
    try:
        doc = await km.resolve_did(args.did, {"confirm": bool(args.confirm)} if args.confirm else None)
        _print_json(doc)
    except Exception:
        raise CommandError(f"cannot resolve {args.did}")


async def cmd_resolve_did_version(km: Keymaster, args: argparse.Namespace) -> None:
    try:
        doc = await km.resolve_did(args.did, {"versionSequence": int(args.version)})
        _print_json(doc)
    except Exception:
        raise CommandError(f"cannot resolve {args.did}")


async def cmd_revoke_did(km: Keymaster, args: argparse.Namespace) -> None:
    try:
        ok = await km.revoke_did(args.did)
    except Exception:
        raise CommandError(f"cannot revoke {args.did}")
    _report_write(ok)


async def cmd_change_registry(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.change_registry(args.id, args.registry)
    _report_write(ok)


# Encryption ------------------------------------------------------------------

async def cmd_encrypt_message(km: Keymaster, args: argparse.Namespace) -> None:
    print(await km.encrypt_message(args.message, args.did))


async def cmd_encrypt_file(km: Keymaster, args: argparse.Namespace) -> None:
    text = Path(args.file).read_text(encoding="utf-8")
    print(await km.encrypt_message(text, args.did))


async def cmd_decrypt_did(km: Keymaster, args: argparse.Namespace) -> None:
    try:
        print(await km.decrypt_message(args.did))
    except Exception:
        raise CommandError(f"cannot decrypt {args.did}")


async def cmd_decrypt_json(km: Keymaster, args: argparse.Namespace) -> None:
    try:
        _print_json(await km.decrypt_json(args.did))
    except Exception:
        raise CommandError(f"cannot decrypt {args.did}")


# Signing ---------------------------------------------------------------------

async def cmd_sign_file(km: Keymaster, args: argparse.Namespace) -> None:
    payload = json.loads(Path(args.file).read_text(encoding="utf-8"))
    _print_json(await km.add_proof(payload))


async def cmd_verify_file(km: Keymaster, args: argparse.Namespace) -> None:
    payload = json.loads(Path(args.file).read_text(encoding="utf-8"))
    is_valid = await km.verify_proof(payload)
    print(f"proof in {args.file} {'is valid' if is_valid else 'is NOT valid'}")


# Challenge / response --------------------------------------------------------

async def cmd_create_challenge(km: Keymaster, args: argparse.Namespace) -> None:
    challenge = None
    if args.file:
        challenge = json.loads(Path(args.file).read_text(encoding="utf-8"))
    opts = {"alias": args.alias} if args.alias is not None else None
    print(await km.create_challenge(challenge, opts))


async def cmd_create_challenge_cc(km: Keymaster, args: argparse.Namespace) -> None:
    challenge = {"credentials": [{"schema": args.did}]}
    opts = {"alias": args.alias} if args.alias is not None else None
    print(await km.create_challenge(challenge, opts))


async def cmd_create_response(km: Keymaster, args: argparse.Namespace) -> None:
    print(await km.create_response(args.challenge))


async def cmd_verify_response(km: Keymaster, args: argparse.Namespace) -> None:
    opts: dict[str, Any] = {}
    if args.version_time is not None:
        opts["versionTime"] = args.version_time
    if args.version_sequence is not None:
        opts["versionSequence"] = args.version_sequence
    _print_json(await km.verify_response(args.response, opts or None))


# Credentials -----------------------------------------------------------------

async def cmd_bind_credential(km: Keymaster, args: argparse.Namespace) -> None:
    vc = await km.bind_credential(args.subject, {"schema": args.schema})
    _print_json(vc)


async def cmd_issue_credential(km: Keymaster, args: argparse.Namespace) -> None:
    vc = json.loads(Path(args.file).read_text(encoding="utf-8"))
    opts: dict[str, Any] = {}
    if args.alias is not None:
        opts["alias"] = args.alias
    if args.registry:
        opts["registry"] = args.registry
    print(await km.issue_credential(vc, opts or None))


async def cmd_list_issued(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.list_issued())


async def cmd_update_credential(km: Keymaster, args: argparse.Namespace) -> None:
    vc = json.loads(Path(args.file).read_text(encoding="utf-8"))
    ok = await km.update_credential(args.did, vc)
    _report_write(ok)


async def cmd_revoke_credential(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.revoke_credential(args.did)
    _report_write(ok)


async def cmd_accept_credential(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.accept_credential(args.did)
    if ok:
        print(UPDATE_OK)
        # An alias that is given is added, an empty one too, so that Keymaster
        # refuses it and it is not passed over in silence.
        if args.alias is not None:
            await km.add_alias(args.alias, args.did)
    else:
        raise CommandError(UPDATE_FAILED)


async def cmd_list_credentials(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.list_credentials())


async def cmd_get_credential(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.get_credential(args.did))


async def cmd_view_credential(km: Keymaster, args: argparse.Namespace) -> None:
    credential = await km.get_credential(args.did)
    if not credential:
        raise CommandError("Credential not found")
    types = credential.get("type") or []
    print(f"Credential: {args.did}")
    print(f"Type:       {', '.join(types) if isinstance(types, list) else types}")
    print(f"Issuer:     {credential.get('issuer', '')}")
    subject = credential.get("credentialSubject") or {}
    print(f"Subject:    {subject.get('id', '')}")
    print(f"Valid from: {credential.get('validFrom', '')}")
    if credential.get("validUntil"):
        print(f"Valid until: {credential['validUntil']}")
    schema = credential.get("credentialSchema")
    if schema:
        print(f"Schema:     {schema.get('id', '')}")
    claims = {k: v for k, v in subject.items() if k != "id"}
    if claims:
        print(f"Claims:     {json.dumps(claims, indent=4)}")
    is_valid = await km.verify_proof(credential)
    print(f"Proof:      {'valid' if is_valid else 'INVALID'}")


async def cmd_publish_credential(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.publish_credential(args.did, {"reveal": False}))


async def cmd_reveal_credential(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.publish_credential(args.did, {"reveal": True}))


async def cmd_unpublish_credential(km: Keymaster, args: argparse.Namespace) -> None:
    print(await km.unpublish_credential(args.did))


# Aliases ---------------------------------------------------------------------

async def cmd_add_alias(km: Keymaster, args: argparse.Namespace) -> None:
    await km.add_alias(args.alias, args.did)
    print(UPDATE_OK)


async def cmd_get_alias(km: Keymaster, args: argparse.Namespace) -> None:
    did = await km.get_alias(args.alias)
    print(did if did else f"{args.alias} not found")


async def cmd_remove_alias(km: Keymaster, args: argparse.Namespace) -> None:
    await km.remove_alias(args.alias)
    print(UPDATE_OK)


async def cmd_list_aliases(km: Keymaster, args: argparse.Namespace) -> None:
    aliases = await km.list_aliases()
    if aliases:
        _print_json(aliases)
    else:
        print("No aliases defined")


# Addresses -------------------------------------------------------------------

async def cmd_list_addresses(km: Keymaster, args: argparse.Namespace) -> None:
    addresses = await km.list_addresses()
    if addresses:
        _print_json(addresses)
    else:
        print("No addresses defined")


async def cmd_get_address(km: Keymaster, args: argparse.Namespace) -> None:
    address = await km.get_address(args.domain)
    if address:
        _print_json(address)
    else:
        print(f"{args.domain} not found")


async def cmd_import_address(km: Keymaster, args: argparse.Namespace) -> None:
    addresses = await km.import_address(args.domain)
    if addresses:
        _print_json(addresses)
    else:
        print("No addresses imported")


async def cmd_check_address(km: Keymaster, args: argparse.Namespace) -> None:
    result = await km.check_address(args.address)
    status = result.get("status")
    address = result.get("address")
    if status == "available":
        print(f"{address} is available")
    elif status == "claimed":
        print(f"{address} is claimed by {result.get('did')}")
    elif status == "unsupported":
        print(f"{address} domain does not appear to support names")
    else:
        print(f"{address} domain is unreachable")


async def cmd_add_address(km: Keymaster, args: argparse.Namespace) -> None:
    await km.add_address(args.address)
    print(UPDATE_OK)


async def cmd_remove_address(km: Keymaster, args: argparse.Namespace) -> None:
    await km.remove_address(args.address)
    print(UPDATE_OK)


async def cmd_publish_address(km: Keymaster, args: argparse.Namespace) -> None:
    await km.publish_address(args.address, args.id)
    print(UPDATE_OK)


async def cmd_unpublish_address(km: Keymaster, args: argparse.Namespace) -> None:
    await km.unpublish_address(args.id)
    print(UPDATE_OK)


# Nostr -----------------------------------------------------------------------

async def cmd_add_nostr(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.add_nostr(args.id))


async def cmd_import_nostr(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.import_nostr(args.nsec, args.id))


async def cmd_remove_nostr(km: Keymaster, args: argparse.Namespace) -> None:
    await km.remove_nostr(args.id)
    print(UPDATE_OK)


# Lightning -------------------------------------------------------------------

async def cmd_add_lightning(km: Keymaster, args: argparse.Namespace) -> None:
    config = await km.add_lightning(args.id)
    # adminKey spends: lightning-pay, lightning-zap and lightning-payments
    # pass it. invoiceKey cannot -- it creates invoices and reads balance and
    # payment status. add_lightning has already persisted both to the wallet,
    # so the summary reports the wallet id and leaves the credentials out of
    # stdout.
    print(f"Lightning wallet created (id {config['walletId']}).")
    print("Keys are stored in your wallet. The admin key can spend from it.")
    print("Show them with: show-wallet")


async def cmd_remove_lightning(km: Keymaster, args: argparse.Namespace) -> None:
    await km.remove_lightning(args.id, args.force)
    print(UPDATE_OK)


async def cmd_lightning_balance(km: Keymaster, args: argparse.Namespace) -> None:
    balance = await km.get_lightning_balance(args.id)
    print(f"{balance.get('balance')} sats")


async def cmd_lightning_decode(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.decode_lightning_invoice(args.bolt11))


async def cmd_lightning_invoice(km: Keymaster, args: argparse.Namespace) -> None:
    invoice = await km.create_lightning_invoice(int(args.amount), args.memo, args.id)
    _print_json(invoice)


async def cmd_lightning_pay(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.pay_lightning_invoice(args.bolt11, args.id))


async def cmd_lightning_check(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.check_lightning_payment(args.payment_hash, args.id))


async def cmd_publish_lightning(km: Keymaster, args: argparse.Namespace) -> None:
    await km.publish_lightning(args.id)
    print(UPDATE_OK)


async def cmd_unpublish_lightning(km: Keymaster, args: argparse.Namespace) -> None:
    await km.unpublish_lightning(args.id)
    print(UPDATE_OK)


async def cmd_lightning_zap(km: Keymaster, args: argparse.Namespace) -> None:
    result = await km.zap_lightning(args.recipient, int(args.amount), args.memo)
    payment_hash = result.get("paymentHash")
    status = await km.check_lightning_payment(payment_hash)
    for _ in range(1, LIGHTNING_ZAP_STATUS_CHECKS):
        if status.get("paid"):
            break
        await asyncio.sleep(LIGHTNING_ZAP_STATUS_DELAY_MS / 1000)
        status = await km.check_lightning_payment(payment_hash)
    _print_json(
        {
            **result,
            "paid": status.get("paid"),
            "status": status.get("status"),
            "preimage": status.get("preimage"),
        }
    )


async def cmd_lightning_payments(km: Keymaster, args: argparse.Namespace) -> None:
    payments = await km.get_lightning_payments(args.id)
    if not payments:
        print("No payments found.")
        return
    for p in payments:
        time_str = p.get("time")
        date = "—"
        if time_str:
            # Format matches TS: YYYY/MM/DD HH:MM:SS
            import datetime as _dt

            try:
                if isinstance(time_str, (int, float)):
                    d = _dt.datetime.fromtimestamp(time_str / 1000 if time_str > 1e12 else time_str)
                else:
                    d = _dt.datetime.fromisoformat(str(time_str).replace("Z", "+00:00"))
                date = d.strftime("%Y/%m/%d %H:%M:%S")
            except Exception:
                date = str(time_str)
        fee = f" (fee: {p['fee']})" if p.get("fee", 0) > 0 else ""
        memo = f' "{p["memo"]}"' if p.get("memo") else ""
        status = " [pending]" if p.get("pending") else ""
        print(f"{date}  {p.get('amount')} sats{fee}{memo}{status}")


# Groups ----------------------------------------------------------------------

# Strict because this is money: a lenient parse would read 10abc as 10.
def _parse_sats(value: str) -> int:
    if not re.fullmatch(r"[1-9][0-9]*", value):
        raise CommandError(f"amount must be a positive whole number of sats, not '{value}'")
    return int(value)


# Seconds, or a count of minutes, hours or days.
def _parse_duration(value: str) -> int:
    match = re.fullmatch(r"([1-9][0-9]*)([mhd]?)", value)
    if not match:
        raise CommandError(f"locktime must be seconds, or like 30m, 12h or 7d, not '{value}'")
    return int(match.group(1)) * {"": 1, "m": 60, "h": 3600, "d": 86400}[match.group(2)]


# By the time a balance is read the operation has happened, so failing to read it
# must not report the operation as failed.
async def _read_cashu_balance(km: Keymaster, mint: str | None, identity: str | None) -> dict[str, Any] | None:
    try:
        return await km.get_cashu_balance(mint, identity)
    except Exception:
        return None


async def _print_cashu_result(km: Keymaster, result: dict[str, Any], mint: str | None, identity: str | None) -> None:
    balance = await _read_cashu_balance(km, mint, identity)
    _print_json({**result, "balance": balance} if balance else result)


# A Lightning payment can settle a moment before the mint sees it.
async def _claim_paid_cashu_quote(km: Keymaster, quote: str, mint: str | None, identity: str | None) -> dict[str, Any]:
    attempt = 1
    while True:
        try:
            return await km.claim_cashu_mint_quote(quote, mint, identity)
        except CashuQuoteUnpaidError:
            if attempt >= CASHU_CLAIM_ATTEMPTS:
                raise
        attempt += 1
        await asyncio.sleep(CASHU_CLAIM_DELAY_MS / 1000)


async def cmd_add_cashu(km: Keymaster, args: argparse.Namespace) -> None:
    info = await km.add_cashu(args.id)
    print(f"Cashu mint: {info['url']}")


async def cmd_remove_cashu(km: Keymaster, args: argparse.Namespace) -> None:
    await km.remove_cashu(args.force, args.id)
    print(UPDATE_OK)


async def cmd_add_cashu_mint(km: Keymaster, args: argparse.Namespace) -> None:
    info = await km.add_cashu_mint(args.url, args.id)
    print(f"Cashu mint: {info['url']}")


async def cmd_remove_cashu_mint(km: Keymaster, args: argparse.Namespace) -> None:
    await km.remove_cashu_mint(args.url, args.force, args.id)
    print(UPDATE_OK)


async def cmd_list_cashu_mints(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.list_cashu_mints(args.id))


async def cmd_cashu_balance(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.get_cashu_balance(args.mint, args.id))


async def cmd_cashu_mint(km: Keymaster, args: argparse.Namespace) -> None:
    quote = await km.create_cashu_mint_quote(_parse_sats(args.amount), args.mint, args.id)
    if not args.pay:
        _print_json(quote)
        return

    # Named before paying, so cashu-claim can finish whatever fails below.
    print(f"Paying Cashu quote {quote['quote']}", file=sys.stderr)
    await km.pay_lightning_invoice(quote["request"], args.id)
    result = await _claim_paid_cashu_quote(km, quote["quote"], args.mint, args.id)
    await _print_cashu_result(km, result, result["mint"], args.id)


async def cmd_cashu_claim(km: Keymaster, args: argparse.Namespace) -> None:
    result = await km.claim_cashu_mint_quote(args.quote_id, args.mint, args.id)
    await _print_cashu_result(km, result, result["mint"], args.id)


async def cmd_cashu_quotes(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.list_cashu_quotes(args.mint, args.id))


async def cmd_cashu_melt(km: Keymaster, args: argparse.Namespace) -> None:
    result = await km.melt_cashu(args.bolt11, args.mint, args.id)
    await _print_cashu_result(km, result, args.mint, args.id)


async def cmd_cashu_send(km: Keymaster, args: argparse.Namespace) -> None:
    result = await km.send_cashu(_parse_sats(args.amount), args.mint, args.id)
    # The token alone on stdout, so it can be piped.
    print(result["token"], flush=True)
    print(f"Sent {result['amount']} sats, fee {result['fee']}, operation {result['operationId']}", file=sys.stderr)
    balance = await _read_cashu_balance(km, args.mint, args.id)
    if balance:
        print(f"Balance: {balance['spendable']} sats spendable", file=sys.stderr)


async def cmd_cashu_receive(km: Keymaster, args: argparse.Namespace) -> None:
    result = await km.receive_cashu(args.token, args.id)
    await _print_cashu_result(km, result, result["mint"], args.id)


async def cmd_cashu_check(km: Keymaster, args: argparse.Namespace) -> None:
    result = await km.check_cashu(args.mint, args.id)
    await _print_cashu_result(km, result, args.mint, args.id)


async def cmd_cashu_restore(km: Keymaster, args: argparse.Namespace) -> None:
    result = await km.restore_cashu(args.mint, args.id)
    await _print_cashu_result(km, result, args.mint, args.id)


async def cmd_cashu_sends(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.list_cashu_sends(args.mint, args.id))


async def cmd_cashu_send_to(km: Keymaster, args: argparse.Namespace) -> None:
    options = {
        "memo": args.memo,
        "locktime": None if args.locktime is None else _parse_duration(args.locktime),
        "mint": args.mint,
        "name": args.id,
    }
    result = await km.send_cashu_to(args.recipient, _parse_sats(args.amount), options)
    if not result["delivered"]:
        print(f"Not delivered yet ({result.get('error')}); cashu-check sends it again", file=sys.stderr)
    await _print_cashu_result(km, result, result["mint"], args.id)


async def cmd_cashu_decode_request(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.decode_cashu_request(args.request, args.id))


async def cmd_cashu_pay_request(km: Keymaster, args: argparse.Namespace) -> None:
    options = {"max": None if args.max is None else _parse_sats(args.max), "name": args.id}
    result = await km.pay_cashu_request(args.request, options)
    # The token alone on stdout, so it can be piped.
    print(result["token"], flush=True)
    print(
        f"Paid {result['amount']} sats from {result['mint']}, fee {result['fee']}, operation {result['operationId']}",
        file=sys.stderr,
    )


async def cmd_cashu_messages(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.list_cashu_messages(args.id))


async def cmd_cashu_accept(km: Keymaster, args: argparse.Namespace) -> None:
    result = await km.receive_cashu_messages(args.id)
    await _print_cashu_result(km, result, None, args.id)


async def cmd_cashu_reclaim(km: Keymaster, args: argparse.Namespace) -> None:
    result = await km.reclaim_cashu(args.operation_id, args.id)
    await _print_cashu_result(km, result, result["mint"], args.id)


async def cmd_create_group(km: Keymaster, args: argparse.Namespace) -> None:
    opts: dict[str, Any] = {}
    if args.alias is not None:
        opts["alias"] = args.alias
    if args.registry:
        opts["registry"] = args.registry
    print(await km.create_group(args.group_name, opts or None))


async def cmd_list_groups(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.list_groups())


async def cmd_get_group(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.get_group(args.did))


async def cmd_add_group_member(km: Keymaster, args: argparse.Namespace) -> None:
    print(await km.add_group_member(args.group, args.member))


async def cmd_remove_group_member(km: Keymaster, args: argparse.Namespace) -> None:
    print(await km.remove_group_member(args.group, args.member))


async def cmd_test_group(km: Keymaster, args: argparse.Namespace) -> None:
    print(await km.test_group(args.group, args.member))


# Schemas ---------------------------------------------------------------------

async def cmd_create_schema(km: Keymaster, args: argparse.Namespace) -> None:
    schema = json.loads(Path(args.file).read_text(encoding="utf-8"))
    opts: dict[str, Any] = {}
    if args.alias is not None:
        opts["alias"] = args.alias
    if args.registry:
        opts["registry"] = args.registry
    print(await km.create_schema(schema, opts or None))


async def cmd_list_schemas(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.list_schemas())


async def cmd_get_schema(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.get_schema(args.did))


async def cmd_create_schema_template(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.create_template(args.schema))


# Assets ----------------------------------------------------------------------

def _asset_opts(args: argparse.Namespace) -> dict[str, Any] | None:
    opts: dict[str, Any] = {}
    if getattr(args, "alias", None) is not None:
        opts["alias"] = args.alias
    if getattr(args, "registry", None):
        opts["registry"] = args.registry
    return opts or None


async def cmd_create_asset(km: Keymaster, args: argparse.Namespace) -> None:
    print(await km.create_asset({}, _asset_opts(args)))


async def cmd_create_asset_json(km: Keymaster, args: argparse.Namespace) -> None:
    data = json.loads(Path(args.file).read_text(encoding="utf-8"))
    print(await km.create_asset(data, _asset_opts(args)))


async def cmd_create_asset_image(km: Keymaster, args: argparse.Namespace) -> None:
    data = Path(args.file).read_bytes()
    opts = _asset_opts(args) or {}
    opts["filename"] = Path(args.file).name
    print(await km.create_image(data, opts))


async def cmd_create_asset_file(km: Keymaster, args: argparse.Namespace) -> None:
    data = Path(args.file).read_bytes()
    opts = _asset_opts(args) or {}
    opts["filename"] = Path(args.file).name
    opts["bytes"] = len(data)
    print(await km.create_file(data, opts))


async def cmd_get_asset(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.resolve_asset(args.id))


async def cmd_get_asset_json(km: Keymaster, args: argparse.Namespace) -> None:
    asset = await km.resolve_asset(args.id)
    Path(args.file).write_text(json.dumps(asset, indent=4), encoding="utf-8")
    print(f"Data written to {args.file}")


async def cmd_get_asset_image(km: Keymaster, args: argparse.Namespace) -> None:
    image_asset = await km.get_image(args.id)
    file_obj = image_asset.get("file") if image_asset else None
    data = file_obj.get("data") if file_obj else None
    if not data:
        raise CommandError("Image not found")
    output_file = args.file or file_obj.get("filename")
    if isinstance(data, str):
        # Python core may return base64 or raw; handle both
        try:
            data_bytes = base64.b64decode(data)
        except Exception:
            data_bytes = data.encode("latin-1")
    else:
        data_bytes = bytes(data)
    Path(output_file).write_bytes(data_bytes)
    print(f"Data written to {output_file}")


async def cmd_get_asset_file(km: Keymaster, args: argparse.Namespace) -> None:
    file_asset = await km.get_file(args.id)
    if not file_asset or not file_asset.get("data"):
        raise CommandError("File not found")
    output_file = args.file or file_asset.get("filename")
    data = file_asset["data"]
    if isinstance(data, str):
        try:
            data = base64.b64decode(data)
        except Exception:
            data = data.encode("latin-1")
    Path(output_file).write_bytes(bytes(data))
    print(f"Data written to {output_file}")


async def cmd_update_asset_json(km: Keymaster, args: argparse.Namespace) -> None:
    data = json.loads(Path(args.file).read_text(encoding="utf-8"))
    ok = await km.merge_data(args.id, data)
    _report_write(ok)


async def cmd_update_asset_image(km: Keymaster, args: argparse.Namespace) -> None:
    data = Path(args.file).read_bytes()
    ok = await km.update_image(args.id, data, {"filename": Path(args.file).name})
    _report_write(ok)


async def cmd_update_asset_file(km: Keymaster, args: argparse.Namespace) -> None:
    data = Path(args.file).read_bytes()
    ok = await km.update_file(args.id, data, {"filename": Path(args.file).name, "bytes": len(data)})
    _report_write(ok)


async def cmd_transfer_asset(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.transfer_asset(args.id, args.controller)
    _report_write(ok)


async def cmd_clone_asset(km: Keymaster, args: argparse.Namespace) -> None:
    print(await km.clone_asset(args.id, _asset_opts(args)))


async def cmd_get_property(km: Keymaster, args: argparse.Namespace) -> None:
    doc = await km.resolve_did(args.id)
    data = (doc or {}).get("didDocumentData") or {}
    value = data.get(args.key) if isinstance(data, dict) else None
    if value is not None:
        _print_json(value)


async def cmd_set_property(km: Keymaster, args: argparse.Namespace) -> None:
    parsed: Any = None
    if args.value is not None:
        try:
            parsed = json.loads(args.value)
        except Exception:
            parsed = args.value
    ok = await km.merge_data(args.id, {args.key: parsed})
    _report_write(ok)


async def cmd_list_assets(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.list_assets())


# Grants ----------------------------------------------------------------------

def _split_actions(actions: str) -> list[str]:
    return [action.strip() for action in actions.split(",") if action.strip()]


async def cmd_create_grant(km: Keymaster, args: argparse.Namespace) -> None:
    if args.expires is not None and args.no_expiry:
        raise CommandError("--expires and --no-expiry cannot be used together")
    opts: dict[str, Any] = _asset_opts(args) or {}
    if args.actions is not None:
        opts["actions"] = _split_actions(args.actions)
    if args.no_expiry:
        opts["expiresAt"] = None
    elif args.expires is not None:
        opts["expiresAt"] = args.expires
    did = await km.create_grant(args.request, opts)
    print(did)
    # The registry is named for a command that did not have to name one. The
    # grant exists whether or not the node can be asked.
    try:
        registry = ((await km.resolve_did(did)).get("didDocumentRegistration") or {}).get("registry")
    except Exception:
        registry = None
    print(f"Created on {registry or 'an unknown registry'}", file=sys.stderr)


async def cmd_list_grants(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.list_grants())


async def cmd_update_grant(km: Keymaster, args: argparse.Namespace) -> None:
    if args.actions is not None and args.all_actions:
        raise CommandError("--actions and --all-actions cannot be used together")
    if args.expires is not None and args.no_expiry:
        raise CommandError("--expires and --no-expiry cannot be used together")
    changes: dict[str, Any] = {}
    if args.all_actions:
        changes["actions"] = None
    elif args.actions is not None:
        changes["actions"] = _split_actions(args.actions)
    if args.no_expiry:
        changes["expiresAt"] = None
    elif args.expires is not None:
        changes["expiresAt"] = args.expires
    ok = await km.update_grant(args.id, changes)
    _report_write(ok)


async def cmd_revoke_grant(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.revoke_grant(args.id)
    _report_write(ok)


async def cmd_publish_site(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.publish_site(args.url)
    _report_write(ok)


async def cmd_unpublish_site(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.unpublish_site()
    _report_write(ok)


# Memeplex --------------------------------------------------------------------

def _read_text(file: str) -> str:
    # As Node reads a file into a string: line endings as they are, and bytes
    # that are not UTF-8 replaced.
    return Path(file).read_bytes().decode("utf-8", errors="replace")


def _with_identity(opts: dict[str, Any], args: argparse.Namespace) -> dict[str, Any]:
    """The options, with the identity to act as when one is named."""
    if args.identity is not None:
        opts["identity"] = args.identity
    return opts


async def cmd_memeplex_request_grant(km: Keymaster, args: argparse.Namespace) -> None:
    opts: dict[str, Any] = {}
    if args.registries is not None:
        opts["registries"] = _split_actions(args.registries)
    if args.actions is not None:
        opts["actions"] = _split_actions(args.actions)
    _print_json(await km.memeplex_request_grant(args.name, _with_identity(opts, args)))


async def cmd_memeplex_publish(km: Keymaster, args: argparse.Namespace) -> None:
    fields = json.loads(_read_text(args.file))
    opts: dict[str, Any] = {}
    if args.grant is not None:
        opts["grant"] = args.grant
    if args.registry is not None:
        opts["registry"] = args.registry
    if args.body is not None:
        opts["body"] = _read_text(args.body)
    for name in ("pdf", "source"):
        if getattr(args, name) is not None:
            opts[name] = base64.b64encode(Path(getattr(args, name)).read_bytes()).decode("ascii")
    print(await km.memeplex_publish(fields, _with_identity(opts, args)))


async def cmd_memeplex_edit(km: Keymaster, args: argparse.Namespace) -> None:
    fields = json.loads(_read_text(args.file))
    opts: dict[str, Any] = {}
    if args.body is not None:
        opts["body"] = _read_text(args.body)
    for name in ("pdf", "source"):
        if getattr(args, name) is not None:
            opts[name] = base64.b64encode(Path(getattr(args, name)).read_bytes()).decode("ascii")
    ok = await km.memeplex_edit(args.id, fields, _with_identity(opts, args))
    _report_write(ok)


async def cmd_memeplex_withdraw(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.memeplex_withdraw(args.id, _with_identity({}, args))
    _report_write(ok)


async def cmd_memeplex_hand_over(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.memeplex_hand_over(args.id, args.grant, _with_identity({}, args))
    _report_write(ok)


async def cmd_memeplex_continue(km: Keymaster, args: argparse.Namespace) -> None:
    opts: dict[str, Any] = {}
    if args.grant is not None:
        opts["grant"] = args.grant
    if args.version_id is not None:
        opts["versionId"] = args.version_id
    if args.file is not None:
        opts["changes"] = json.loads(_read_text(args.file))
    if args.body is not None:
        opts["body"] = _read_text(args.body)
    for name in ("pdf", "source"):
        if getattr(args, name) is not None:
            opts[name] = base64.b64encode(Path(getattr(args, name)).read_bytes()).decode("ascii")
    print(await km.memeplex_continue(args.id, _with_identity(opts, args)))


async def cmd_memeplex_status(km: Keymaster, args: argparse.Namespace) -> None:
    publication = await km.memeplex_status(args.id)
    _print_json(publication)
    if publication is None:
        print(f"The node's Memeplex indexer has no attributed publication of {args.id}", file=sys.stderr)
    elif publication.get("continuation"):
        print(
            f"{args.id} continues another object and is not part of its publication: {publication['continuation']}",
            file=sys.stderr,
        )


# Polls -----------------------------------------------------------------------

async def cmd_create_poll_template(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.poll_template())


async def cmd_create_poll(km: Keymaster, args: argparse.Namespace) -> None:
    config = json.loads(Path(args.file).read_text(encoding="utf-8"))
    print(await km.create_poll(config, _asset_opts(args)))


async def cmd_add_poll_voter(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.add_poll_voter(args.poll, args.member)
    _report_write(ok)


async def cmd_remove_poll_voter(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.remove_poll_voter(args.poll, args.member)
    _report_write(ok)


async def cmd_list_poll_voters(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.list_poll_voters(args.poll))


async def cmd_view_poll(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.view_poll(args.poll))


async def cmd_vote_poll(km: Keymaster, args: argparse.Namespace) -> None:
    print(await km.vote_poll(args.poll, int(args.vote)))


async def cmd_send_poll(km: Keymaster, args: argparse.Namespace) -> None:
    print(await km.send_poll(args.poll))


async def cmd_send_ballot(km: Keymaster, args: argparse.Namespace) -> None:
    print(await km.send_ballot(args.ballot, args.poll))


async def cmd_view_ballot(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.view_ballot(args.ballot))


async def cmd_update_poll(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.update_poll(args.ballot)
    _report_write(ok)


async def cmd_publish_poll(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.publish_poll(args.poll)
    _report_write(ok)


async def cmd_reveal_poll(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.publish_poll(args.poll, {"reveal": True})
    _report_write(ok)


async def cmd_unpublish_poll(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.unpublish_poll(args.poll)
    _report_write(ok)


# Vaults ----------------------------------------------------------------------

async def cmd_create_vault(km: Keymaster, args: argparse.Namespace) -> None:
    opts: dict[str, Any] = {}
    if args.alias is not None:
        opts["alias"] = args.alias
    if args.registry:
        opts["registry"] = args.registry
    if args.secret_members:
        opts["secretMembers"] = True
    print(await km.create_vault(opts or None))


async def cmd_list_vault_items(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.list_vault_items(args.id))


async def cmd_add_vault_member(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.add_vault_member(args.id, args.member)
    _report_write(ok)


async def cmd_remove_vault_member(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.remove_vault_member(args.id, args.member)
    _report_write(ok)


async def cmd_rotate_vault_key(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.rotate_vault_key(args.id)
    _report_write(ok)


async def cmd_list_vault_members(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.list_vault_members(args.id))


async def cmd_add_vault_item(km: Keymaster, args: argparse.Namespace) -> None:
    data = Path(args.file).read_bytes()
    ok = await km.add_vault_item(args.id, Path(args.file).name, data)
    _report_write(ok)


async def cmd_remove_vault_item(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.remove_vault_item(args.id, args.item)
    _report_write(ok)


async def cmd_get_vault_item(km: Keymaster, args: argparse.Namespace) -> None:
    data = await km.get_vault_item(args.id, args.item)
    if data:
        Path(args.file).write_bytes(bytes(data))
        print(f"Data written to {args.file}")
    else:
        raise CommandError(f"Item {args.item} not found in vault")


# Dmail -----------------------------------------------------------------------

async def cmd_create_dmail(km: Keymaster, args: argparse.Namespace) -> None:
    message = json.loads(Path(args.file).read_text(encoding="utf-8"))
    print(await km.create_dmail(message, _asset_opts(args)))


async def cmd_update_dmail(km: Keymaster, args: argparse.Namespace) -> None:
    message = json.loads(Path(args.file).read_text(encoding="utf-8"))
    ok = await km.update_dmail(args.did, message)
    _report_write(ok)


async def cmd_send_dmail(km: Keymaster, args: argparse.Namespace) -> None:
    notice = await km.send_dmail(args.did)
    if notice:
        print(notice)
    else:
        raise CommandError("Send failed")


async def cmd_get_dmail(km: Keymaster, args: argparse.Namespace) -> None:
    message = await km.get_dmail_message(args.did)
    if message:
        _print_json(message)
    else:
        raise CommandError("Dmail not found")


async def cmd_list_dmail(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.list_dmail())


async def cmd_file_dmail(km: Keymaster, args: argparse.Namespace) -> None:
    tag_list = [t.strip() for t in args.tags.split(",")]
    ok = await km.file_dmail(args.did, tag_list)
    _report_write(ok)


async def cmd_refresh_dmail(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.refresh_notices()
    _report_write(ok)


async def cmd_import_dmail(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.import_dmail(args.did)
    _report_write(ok)


async def cmd_remove_dmail(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.remove_dmail(args.did)
    _report_write(ok)


async def cmd_add_dmail_attachment(km: Keymaster, args: argparse.Namespace) -> None:
    data = Path(args.file).read_bytes()
    ok = await km.add_dmail_attachment(args.did, Path(args.file).name, data)
    _report_write(ok)


async def cmd_remove_dmail_attachment(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.remove_dmail_attachment(args.did, args.name)
    _report_write(ok)


async def cmd_get_dmail_attachment(km: Keymaster, args: argparse.Namespace) -> None:
    data = await km.get_dmail_attachment(args.did, args.name)
    if data:
        Path(args.file).write_bytes(bytes(data))
        print(f"Data written to {args.file}")
    else:
        raise CommandError(f"Attachment {args.name} not found")


async def cmd_list_dmail_attachments(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.list_dmail_attachments(args.did))


# ---------------------------------------------------------------------------
# Parser construction
# ---------------------------------------------------------------------------

# DIDComm v2 ------------------------------------------------------------------

def _didcomm_recipients(to: str) -> str | list[str]:
    return [item.strip() for item in to.split(",")] if "," in to else to


def _didcomm_pack_options(args: argparse.Namespace) -> dict[str, Any]:
    return {
        "sign": getattr(args, "sign", False),
        "anoncrypt": getattr(args, "anoncrypt", False),
        "encryption": getattr(args, "encryption", None),
        "name": getattr(args, "name", None),
    }


async def cmd_publish_didcomm(km: Keymaster, args: argparse.Namespace) -> None:
    routing_keys = [item.strip() for item in args.routing_keys.split(",")] if args.routing_keys else None
    ok = await km.publish_didcomm(args.endpoint, args.name, routing_keys)
    _report_write(ok, "published", "failed")


async def cmd_publish_assertion_key(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.publish_assertion_key(args.name)
    _report_write(ok)


async def cmd_unpublish_assertion_key(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.unpublish_assertion_key(args.name)
    _report_write(ok)


async def cmd_unpublish_didcomm(km: Keymaster, args: argparse.Namespace) -> None:
    ok = await km.unpublish_didcomm(args.name)
    _report_write(ok, "unpublished", "failed")


async def cmd_pack_didcomm(km: Keymaster, args: argparse.Namespace) -> None:
    message = json.loads(Path(args.file).read_text(encoding="utf-8"))
    print(await km.pack_didcomm(message, _didcomm_recipients(args.to), _didcomm_pack_options(args)))


async def cmd_unpack_didcomm(km: Keymaster, args: argparse.Namespace) -> None:
    packed = Path(args.file).read_text(encoding="utf-8")
    _print_json(await km.unpack_didcomm(packed, {"name": args.name}))


async def cmd_send_didcomm(km: Keymaster, args: argparse.Namespace) -> None:
    message = json.loads(Path(args.file).read_text(encoding="utf-8"))
    _print_json(await km.send_didcomm(message, _didcomm_recipients(args.to), _didcomm_pack_options(args)))


async def cmd_send_credential_didcomm(km: Keymaster, args: argparse.Namespace) -> None:
    ids = await km.send_credential_didcomm(
        args.did,
        _didcomm_recipients(args.to),
        {"anoncrypt": args.anoncrypt, "comment": args.comment, "name": args.name},
    )
    _print_json(ids)


async def cmd_accept_credential_didcomm(km: Keymaster, args: argparse.Namespace) -> None:
    message = json.loads(Path(args.file).read_text(encoding="utf-8"))
    ok = await km.accept_credential_didcomm(message)
    _print_json({"ok": ok})
    # The answer is printed either way, for a caller that reads it.
    if not ok:
        raise CommandError("Credential not accepted")


async def cmd_receive_didcomm(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.receive_didcomm({"name": args.name, "endpoint": args.endpoint, "ack": args.ack}))


async def cmd_ack_didcomm(km: Keymaster, args: argparse.Namespace) -> None:
    acknowledged = await km.ack_didcomm(args.ids, {"name": args.name, "endpoint": args.endpoint})
    _print_json({"acknowledged": acknowledged})


async def cmd_mediate_didcomm(km: Keymaster, args: argparse.Namespace) -> None:
    _print_json(await km.mediate_didcomm({"name": args.name, "endpoint": args.endpoint}))


def _add_alias_registry(p: argparse.ArgumentParser) -> None:
    p.add_argument("-a", "--alias", help="DID alias")
    p.add_argument("-r", "--registry", help="registry to use")


def build_parser() -> argparse.ArgumentParser:
    class _Formatter(argparse.HelpFormatter):
        def __init__(self, prog: str) -> None:
            super().__init__(prog, max_help_position=40, width=100)

    parser = argparse.ArgumentParser(
        prog="keymaster",
        description="Keymaster CLI - Archon wallet management tool",
        formatter_class=_Formatter,
    )
    sub = parser.add_subparsers(dest="command", metavar="<command>")

    def add(name: str, description: str, handler: Callable[..., Any]) -> argparse.ArgumentParser:
        sp = sub.add_parser(name, help=description, description=description)
        sp.set_defaults(handler=handler)
        return sp

    # Wallet
    add("create-wallet", "Create a new wallet (or show existing wallet)", cmd_create_wallet)
    add("new-wallet", "Create a new wallet", cmd_new_wallet)
    sp = add("change-passphrase", "Re-encrypt wallet with a new passphrase", cmd_change_passphrase)
    sp.add_argument("new_passphrase")
    add("check-wallet", "Validate DIDs in wallet", cmd_check_wallet)
    add("fix-wallet", "Remove deactivated DIDs from the wallet, and add owned assets from the controller index", cmd_fix_wallet)
    sp = add("import-wallet", "Create new wallet from a recovery phrase", cmd_import_wallet)
    sp.add_argument("recovery_phrase")
    add("show-wallet", "Show wallet", cmd_show_wallet)
    sp = add("backup-wallet-file", "Backup wallet to file", cmd_backup_wallet_file)
    sp.add_argument("file")
    sp = add("restore-wallet-file", "Restore wallet from backup file", cmd_restore_wallet_file)
    sp.add_argument("file")
    add("show-mnemonic", "Show recovery phrase for wallet", cmd_show_mnemonic)
    add("backup-wallet-did", "Backup wallet to encrypted DID and seed bank", cmd_backup_wallet_did)
    sp = add("recover-wallet-did", "Recover wallet from seed bank or encrypted DID", cmd_recover_wallet_did)
    sp.add_argument("did", nargs="?")

    # Identity
    sp = add("create-id", "Create a new decentralized ID", cmd_create_id)
    sp.add_argument("name")
    sp.add_argument("-r", "--registry", help="registry to use")
    add("resolve-id", "Resolves the current ID", cmd_resolve_id)
    add("backup-id", "Backup the current ID to its registry", cmd_backup_id)
    sp = add("recover-id", "Recovers the ID from the DID", cmd_recover_id)
    sp.add_argument("did")
    sp = add("remove-id", "Deletes named ID", cmd_remove_id)
    sp.add_argument("name")
    sp = add("rename-id", "Renames the ID", cmd_rename_id)
    sp.add_argument("old_name")
    sp.add_argument("new_name")
    add("list-ids", "List IDs and show current ID", cmd_list_ids)
    add("list-registries", "List supported registries", cmd_list_registries)
    sp = add("use-id", "Set the current ID", cmd_use_id)
    sp.add_argument("name")
    add("rotate-keys", "Generates new set of keys for current ID", cmd_rotate_keys)

    # DID
    sp = add("check-did", "Inspect known DID document problems without changing it", cmd_check_did)
    sp.add_argument("did")
    sp = add("repair-did", "Apply supported repairs to a DID document", cmd_repair_did)
    sp.add_argument("did")
    sp = add("resolve-did", "Return document associated with DID", cmd_resolve_did)
    sp.add_argument("did")
    sp.add_argument("confirm", nargs="?")
    sp = add("resolve-did-version", "Return specified version of document associated with DID", cmd_resolve_did_version)
    sp.add_argument("did")
    sp.add_argument("version")
    sp = add("revoke-did", "Permanently revoke a DID", cmd_revoke_did)
    sp.add_argument("did")
    sp = add("change-registry", "Changes the registry for an existing DID", cmd_change_registry)
    sp.add_argument("id")
    sp.add_argument("registry")

    # Encryption
    sp = add("encrypt-message", "Encrypt a message for a DID", cmd_encrypt_message)
    sp.add_argument("message")
    sp.add_argument("did")
    sp = add("encrypt-file", "Encrypt a file for a DID", cmd_encrypt_file)
    sp.add_argument("file")
    sp.add_argument("did")
    sp = add("decrypt-did", "Decrypt an encrypted message DID", cmd_decrypt_did)
    sp.add_argument("did")
    sp = add("decrypt-json", "Decrypt an encrypted JSON DID", cmd_decrypt_json)
    sp.add_argument("did")

    # Signing
    sp = add("sign-file", "Sign a JSON file", cmd_sign_file)
    sp.add_argument("file")
    sp = add("verify-file", "Verify the proof in a JSON file", cmd_verify_file)
    sp.add_argument("file")

    # Challenge / response
    sp = add("create-challenge", "Create a challenge (optionally from a file)", cmd_create_challenge)
    sp.add_argument("file", nargs="?")
    sp.add_argument("-a", "--alias", help="DID alias")
    sp = add("create-challenge-cc", "Create a challenge from a credential DID", cmd_create_challenge_cc)
    sp.add_argument("did")
    sp.add_argument("-a", "--alias", help="DID alias")
    sp = add("create-response", "Create a response to a challenge", cmd_create_response)
    sp.add_argument("challenge")
    sp = add("verify-response", "Decrypt and validate a response to a challenge", cmd_verify_response)
    sp.add_argument("response")
    sp.add_argument("-t", "--version-time", help="verify as of this RFC 3339 time, with offset")
    sp.add_argument("-s", "--version-sequence", type=int, help="verify this response version (requires --version-time)")

    # Credentials
    sp = add("bind-credential", "Create bound credential for a user", cmd_bind_credential)
    sp.add_argument("schema")
    sp.add_argument("subject")
    sp = add("issue-credential", "Sign and encrypt a bound credential file", cmd_issue_credential)
    sp.add_argument("file")
    _add_alias_registry(sp)
    add("list-issued", "List issued credentials", cmd_list_issued)
    sp = add("update-credential", "Update an issued credential", cmd_update_credential)
    sp.add_argument("did")
    sp.add_argument("file")
    sp = add("revoke-credential", "Revokes a verifiable credential", cmd_revoke_credential)
    sp.add_argument("did")
    sp = add("accept-credential", "Save verifiable credential for current ID", cmd_accept_credential)
    sp.add_argument("did")
    sp.add_argument("-a", "--alias", help="DID alias")
    add("list-credentials", "List credentials by current ID", cmd_list_credentials)
    sp = add("get-credential", "Get credential by DID", cmd_get_credential)
    sp.add_argument("did")
    sp = add("view-credential", "Decrypt and display a credential in human-readable format", cmd_view_credential)
    sp.add_argument("did")
    sp = add("publish-credential", "Publish the existence of a credential to the current user manifest", cmd_publish_credential)
    sp.add_argument("did")
    sp = add("reveal-credential", "Reveal a credential to the current user manifest", cmd_reveal_credential)
    sp.add_argument("did")
    sp = add("unpublish-credential", "Remove a credential from the current user manifest", cmd_unpublish_credential)
    sp.add_argument("did")

    # Aliases
    sp = add("add-alias", "Add an alias for a DID", cmd_add_alias)
    sp.add_argument("alias")
    sp.add_argument("did")
    sp = add("get-alias", "Get DID assigned to alias", cmd_get_alias)
    sp.add_argument("alias")
    sp = add("remove-alias", "Removes an alias for a DID", cmd_remove_alias)
    sp.add_argument("alias")
    add("list-aliases", "List DID aliases", cmd_list_aliases)

    # Addresses
    add("list-addresses", "List wallet addresses", cmd_list_addresses)
    sp = add("get-address", "Get the current address for a domain", cmd_get_address)
    sp.add_argument("domain")
    sp = add("import-address", "Import any existing address for the current ID from a domain", cmd_import_address)
    sp.add_argument("domain")
    sp = add("check-address", "Check whether an address is available", cmd_check_address)
    sp.add_argument("address")
    sp = add("add-address", "Claim an address for the current ID", cmd_add_address)
    sp.add_argument("address")
    sp = add("remove-address", "Remove an address for the current ID", cmd_remove_address)
    sp.add_argument("address")
    sp = add("publish-address", "Publish a stored address for a DID", cmd_publish_address)
    sp.add_argument("address", nargs="?")
    sp.add_argument("id", nargs="?")
    sp = add("unpublish-address", "Remove the published address from a DID", cmd_unpublish_address)
    sp.add_argument("id", nargs="?")

    # Nostr
    sp = add("add-nostr", "Derive and add nostr keys to an agent DID", cmd_add_nostr)
    sp.add_argument("id", nargs="?")
    sp = add("import-nostr", "Import nostr keys for an agent DID from an nsec private key", cmd_import_nostr)
    sp.add_argument("nsec")
    sp.add_argument("id", nargs="?")
    sp = add("remove-nostr", "Remove nostr keys from an agent DID", cmd_remove_nostr)
    sp.add_argument("id", nargs="?")

    # Lightning
    sp = add("add-lightning", "Create a Lightning wallet for a DID", cmd_add_lightning)
    sp.add_argument("id", nargs="?")
    sp = add("remove-lightning", "Remove Lightning wallet from a DID", cmd_remove_lightning)
    sp.add_argument("id", nargs="?")
    sp.add_argument(
        "--force",
        action="store_true",
        help="discard every wallet the DID holds, even if funds would be lost or the node cannot be reached",
    )
    sp = add("lightning-balance", "Check Lightning wallet balance", cmd_lightning_balance)
    sp.add_argument("id", nargs="?")
    sp = add("lightning-decode", "Decode a Lightning BOLT11 invoice", cmd_lightning_decode)
    sp.add_argument("bolt11")
    sp = add("lightning-invoice", "Create a Lightning invoice to receive sats", cmd_lightning_invoice)
    sp.add_argument("amount")
    sp.add_argument("memo")
    sp.add_argument("id", nargs="?")
    sp = add("lightning-pay", "Pay a Lightning invoice", cmd_lightning_pay)
    sp.add_argument("bolt11")
    sp.add_argument("id", nargs="?")
    sp = add("lightning-check", "Check status of a Lightning payment", cmd_lightning_check)
    sp.add_argument("payment_hash", metavar="paymentHash")
    sp.add_argument("id", nargs="?")
    sp = add("publish-lightning", "Publish Lightning service endpoint for a DID", cmd_publish_lightning)
    sp.add_argument("id", nargs="?")
    sp = add("unpublish-lightning", "Remove Lightning service endpoint from a DID", cmd_unpublish_lightning)
    sp.add_argument("id", nargs="?")
    sp = add("lightning-zap", "Send sats via Lightning (DID, alias, or Lightning Address)", cmd_lightning_zap)
    sp.add_argument("recipient")
    sp.add_argument("amount")
    sp.add_argument("memo", nargs="?")
    sp = add("lightning-payments", "Show Lightning payment history", cmd_lightning_payments)
    sp.add_argument("id", nargs="?")

    # Cashu
    force_help = "remove even if ecash or open operations would be lost"
    mint_help = "mint to use"
    sp = add("add-cashu", "Enable Cashu on the node's mint", cmd_add_cashu)
    sp.add_argument("id", nargs="?")
    sp = add("remove-cashu", "Remove every Cashu mint from a DID", cmd_remove_cashu)
    sp.add_argument("id", nargs="?")
    sp.add_argument("--force", action="store_true", help=force_help)
    sp = add("add-cashu-mint", "Add an outside Cashu mint to a DID", cmd_add_cashu_mint)
    sp.add_argument("url")
    sp.add_argument("id", nargs="?")
    sp = add("remove-cashu-mint", "Remove one Cashu mint from a DID", cmd_remove_cashu_mint)
    sp.add_argument("url")
    sp.add_argument("id", nargs="?")
    sp.add_argument("--force", action="store_true", help=force_help)
    sp = add("list-cashu-mints", "List a DID's Cashu mints", cmd_list_cashu_mints)
    sp.add_argument("id", nargs="?")
    sp = add("cashu-balance", "Show spendable, in-flight and outstanding ecash", cmd_cashu_balance)
    sp.add_argument("id", nargs="?")
    sp.add_argument("-m", "--mint", help=mint_help)
    sp = add("cashu-mint", "Get a mint quote for ecash, or with --pay also pay and claim it", cmd_cashu_mint)
    sp.add_argument("amount")
    sp.add_argument("id", nargs="?")
    sp.add_argument("--pay", action="store_true", help="pay the quote from the DID's Lightning wallet and claim the ecash")
    sp.add_argument("-m", "--mint", help=mint_help)
    sp = add("cashu-claim", "Mint the ecash of a paid quote", cmd_cashu_claim)
    sp.add_argument("quote_id", metavar="quoteId")
    sp.add_argument("id", nargs="?")
    sp.add_argument("-m", "--mint", help=mint_help)
    sp = add("cashu-quotes", "List open Cashu mint and melt quotes", cmd_cashu_quotes)
    sp.add_argument("id", nargs="?")
    sp.add_argument("-m", "--mint", help=mint_help)
    sp = add("cashu-melt", "Pay a Lightning invoice from ecash", cmd_cashu_melt)
    sp.add_argument("bolt11")
    sp.add_argument("id", nargs="?")
    sp.add_argument("-m", "--mint", help=mint_help)
    sp = add("cashu-send", "Create a Cashu token and print it", cmd_cashu_send)
    sp.add_argument("amount")
    sp.add_argument("id", nargs="?")
    sp.add_argument("-m", "--mint", help=mint_help)
    sp = add("cashu-receive", "Redeem a Cashu token at its mint", cmd_cashu_receive)
    sp.add_argument("token")
    sp.add_argument("id", nargs="?")
    sp = add("cashu-check", "Settle open Cashu operations and drop spent proofs", cmd_cashu_check)
    sp.add_argument("id", nargs="?")
    sp.add_argument("-m", "--mint", help=mint_help)
    sp = add("cashu-restore", "Recover ecash from the wallet seed", cmd_cashu_restore)
    sp.add_argument("id", nargs="?")
    sp.add_argument("-m", "--mint", help=mint_help)
    sp = add("cashu-sends", "List sent Cashu tokens not yet settled", cmd_cashu_sends)
    sp.add_argument("id", nargs="?")
    sp.add_argument("-m", "--mint", help=mint_help)
    sp = add("cashu-send-to", "Send ecash locked to a DID, over DIDComm", cmd_cashu_send_to)
    sp.add_argument("recipient")
    sp.add_argument("amount")
    sp.add_argument("memo", nargs="?")
    sp.add_argument("id", nargs="?")
    sp.add_argument("--locktime", help="when the sender can reclaim it: seconds, or 30m, 12h, 7d (default 3d)")
    sp.add_argument("-m", "--mint", help=mint_help)
    sp = add("cashu-decode-request", "Show what a Cashu payment request asks for", cmd_cashu_decode_request)
    sp.add_argument("request")
    sp.add_argument("id", nargs="?")
    sp = add("cashu-pay-request", "Pay a Cashu payment request and print the token", cmd_cashu_pay_request)
    sp.add_argument("request")
    sp.add_argument("id", nargs="?")
    sp.add_argument("--max", help="refuse a request asking for more than this")
    sp = add("cashu-messages", "List token messages waiting in the DIDComm inbox", cmd_cashu_messages)
    sp.add_argument("id", nargs="?")
    sp = add("cashu-accept", "Redeem the token messages in the DIDComm inbox", cmd_cashu_accept)
    sp.add_argument("id", nargs="?")
    sp = add("cashu-reclaim", "Take back a sent Cashu token not yet redeemed", cmd_cashu_reclaim)
    sp.add_argument("operation_id", metavar="operationId")
    sp.add_argument("id", nargs="?")

    # Groups
    sp = add("create-group", "Create a new group", cmd_create_group)
    sp.add_argument("group_name", metavar="groupName")
    _add_alias_registry(sp)
    add("list-groups", "List groups owned by current ID", cmd_list_groups)
    sp = add("get-group", "Get group by DID", cmd_get_group)
    sp.add_argument("did")
    sp = add("add-group-member", "Add a member to a group", cmd_add_group_member)
    sp.add_argument("group")
    sp.add_argument("member")
    sp = add("remove-group-member", "Remove a member from a group", cmd_remove_group_member)
    sp.add_argument("group")
    sp.add_argument("member")
    sp = add("test-group", "Determine if a member is in a group", cmd_test_group)
    sp.add_argument("group")
    sp.add_argument("member", nargs="?")

    # Schemas
    sp = add("create-schema", "Create a schema from a file", cmd_create_schema)
    sp.add_argument("file")
    _add_alias_registry(sp)
    add("list-schemas", "List schemas owned by current ID", cmd_list_schemas)
    sp = add("get-schema", "Get schema by DID", cmd_get_schema)
    sp.add_argument("did")
    sp = add("create-schema-template", "Create a template from a schema", cmd_create_schema_template)
    sp.add_argument("schema")

    # Assets
    sp = add("create-asset", "Create an empty asset", cmd_create_asset)
    _add_alias_registry(sp)
    sp = add("create-asset-json", "Create an asset from a JSON file", cmd_create_asset_json)
    sp.add_argument("file")
    _add_alias_registry(sp)
    sp = add("create-asset-image", "Create an asset from an image file", cmd_create_asset_image)
    sp.add_argument("file")
    _add_alias_registry(sp)
    sp = add("create-asset-file", "Create an asset from a file", cmd_create_asset_file)
    sp.add_argument("file")
    _add_alias_registry(sp)
    sp = add("get-asset", "Get asset by name or DID", cmd_get_asset)
    sp.add_argument("id")
    sp = add("get-asset-json", "Save a JSON asset to a file", cmd_get_asset_json)
    sp.add_argument("id")
    sp.add_argument("file")
    sp = add("get-asset-image", "Save an image asset to a file", cmd_get_asset_image)
    sp.add_argument("id")
    sp.add_argument("file", nargs="?")
    sp = add("get-asset-file", "Save a file asset to a file", cmd_get_asset_file)
    sp.add_argument("id")
    sp.add_argument("file", nargs="?")
    sp = add("update-asset-json", "Update an asset from a JSON file", cmd_update_asset_json)
    sp.add_argument("id")
    sp.add_argument("file")
    sp = add("update-asset-image", "Update an asset from an image file", cmd_update_asset_image)
    sp.add_argument("id")
    sp.add_argument("file")
    sp = add("update-asset-file", "Update an asset from a file", cmd_update_asset_file)
    sp.add_argument("id")
    sp.add_argument("file")
    sp = add("transfer-asset", "Transfer asset to a new controller", cmd_transfer_asset)
    sp.add_argument("id")
    sp.add_argument("controller")
    sp = add("clone-asset", "Clone an asset", cmd_clone_asset)
    sp.add_argument("id")
    _add_alias_registry(sp)
    sp = add("get-property", "Get a property value from a DID", cmd_get_property)
    sp.add_argument("id")
    sp.add_argument("key")
    sp = add("set-property", "Assign a key-value pair to a DID", cmd_set_property)
    sp.add_argument("id")
    sp.add_argument("key")
    sp.add_argument("value", nargs="?")
    add("list-assets", "List assets owned by current ID", cmd_list_assets)

    # Grants
    sp = add("create-grant", "Create the grant a client app asks for with a grant request", cmd_create_grant)
    sp.add_argument("request", help="the request's DID, an alias for it, or a link archon://auth?grant=<did>")
    sp.add_argument("-a", "--alias", help="DID alias")
    sp.add_argument("-r", "--registry", help="registry to use, one the request lists (default: the first it lists that the node supports)")
    sp.add_argument("--actions", help="comma-separated actions, from those the request lists (default: all of them)")
    sp.add_argument("--expires", metavar="INSTANT", help="when the grant expires, such as 2027-01-31T00:00:00Z (default: what the request asks for)")
    sp.add_argument("--no-expiry", action="store_true", help="make a grant with no expiry")
    add("list-grants", "List grants made by current ID", cmd_list_grants)
    sp = add("update-grant", "Change the actions or expiry of a grant", cmd_update_grant)
    sp.add_argument("id")
    sp.add_argument("--actions", help="comma-separated actions the grant permits")
    sp.add_argument("--all-actions", action="store_true", help="remove the list of actions")
    sp.add_argument("--expires", metavar="INSTANT", help="when the grant expires, such as 2027-01-31T00:00:00Z")
    sp.add_argument("--no-expiry", action="store_true", help="remove the expiry")
    sp = add("revoke-grant", "Revoke a grant", cmd_revoke_grant)
    sp.add_argument("id")
    sp = add("publish-site", "State the current ID's site, the https address where it can be found, on its DID document", cmd_publish_site)
    sp.add_argument("url")
    add("unpublish-site", "Remove the current ID's site from its DID document", cmd_unpublish_site)

    # Memeplex
    sp = add("memeplex-request-grant", "Ask a user for a Memeplex grant to the current ID, with a link a wallet opens", cmd_memeplex_request_grant)
    sp.add_argument("name")
    sp.add_argument("--registries", help="comma-separated registries the client can publish on (default: the permitted registries the node supports)")
    sp.add_argument("--actions", help="comma-separated actions to ask for, such as memeplex:post (default: every core kind)")
    sp.add_argument("--identity", help="act as this identity of the wallet, by name or DID (default: the current ID)")
    sp = add("memeplex-publish", "Publish a Memeplex object from a JSON file of its fields", cmd_memeplex_publish)
    sp.add_argument("file")
    sp.add_argument("--grant", help="publish under this grant to the current ID, for the grant's user")
    sp.add_argument("-r", "--registry", help="publish under the current ID's own key on this registry, such as BTC:mainnet")
    sp.add_argument("--body", metavar="FILE", help="a Markdown file for a post or paper, or the JSON document of a feed or collection, to store on the node as its body")
    sp.add_argument("--pdf", metavar="FILE", help="a paper's PDF, to store on the node as its pdf")
    sp.add_argument("--source", metavar="FILE", help="a paper's source, LaTeX or a gzip archive, to store on the node as its source")
    sp.add_argument("--identity", help="act as this identity of the wallet, by name or DID (default: the current ID)")
    sp = add("memeplex-edit", "Replace a Memeplex object the current ID holds with the fields in a JSON file", cmd_memeplex_edit)
    sp.add_argument("id")
    sp.add_argument("file")
    sp.add_argument("--body", metavar="FILE", help="a Markdown file for a post or paper, or the JSON document of a feed or collection, to store on the node as its body")
    sp.add_argument("--pdf", metavar="FILE", help="a paper's PDF, to store on the node as its pdf")
    sp.add_argument("--source", metavar="FILE", help="a paper's source, LaTeX or a gzip archive, to store on the node as its source")
    sp.add_argument("--identity", help="act as this identity of the wallet, by name or DID (default: the current ID)")
    sp = add("memeplex-withdraw", "Withdraw a Memeplex object the current ID holds", cmd_memeplex_withdraw)
    sp.add_argument("id")
    sp.add_argument("--identity", help="act as this identity of the wallet, by name or DID (default: the current ID)")
    sp = add("memeplex-hand-over", "Hand a Memeplex object the current ID holds to its author, or to the client of a grant from its author", cmd_memeplex_hand_over)
    sp.add_argument("id")
    sp.add_argument("grant", nargs="?")
    sp.add_argument("--identity", help="act as this identity of the wallet, by name or DID (default: the current ID)")
    sp = add("memeplex-continue", "Continue a Memeplex publication the current ID does not hold, with a new object; continue its head, which memeplex-status reports", cmd_memeplex_continue)
    sp.add_argument("id")
    sp.add_argument("file", nargs="?")
    sp.add_argument(
        "--grant",
        help="publish the continuation under this grant to the current ID from the author"
        " (default: the current ID's own key, as the author)",
    )
    sp.add_argument("--version-id", help="the version to continue (default: the latest that is not a deletion)")
    sp.add_argument("--body", metavar="FILE", help="a Markdown file for a post or paper, or the JSON document of a feed or collection, to store on the node as its body")
    sp.add_argument("--pdf", metavar="FILE", help="a paper's PDF, to store on the node as its pdf")
    sp.add_argument("--source", metavar="FILE", help="a paper's source, LaTeX or a gzip archive, to store on the node as its source")
    sp.add_argument("--identity", help="act as this identity of the wallet, by name or DID (default: the current ID)")
    sp = add("memeplex-status", "Show what the node's Memeplex indexer reports for an object", cmd_memeplex_status)
    sp.add_argument("id")

    # Polls
    add("create-poll-template", "Create a poll template", cmd_create_poll_template)
    sp = add("create-poll", "Create a poll", cmd_create_poll)
    sp.add_argument("file")
    _add_alias_registry(sp)
    sp = add("add-poll-voter", "Add a voter to the poll", cmd_add_poll_voter)
    sp.add_argument("poll")
    sp.add_argument("member")
    sp = add("remove-poll-voter", "Remove a voter from the poll", cmd_remove_poll_voter)
    sp.add_argument("poll")
    sp.add_argument("member")
    sp = add("list-poll-voters", "List eligible voters in the poll", cmd_list_poll_voters)
    sp.add_argument("poll")
    sp = add("view-poll", "View poll details", cmd_view_poll)
    sp.add_argument("poll")
    sp = add("vote-poll", "Vote in a poll (0 to spoil)", cmd_vote_poll)
    sp.add_argument("poll")
    sp.add_argument("vote")
    sp = add("send-poll", "Send a poll notice to all voters", cmd_send_poll)
    sp.add_argument("poll")
    sp = add("send-ballot", "Send a ballot to the poll owner", cmd_send_ballot)
    sp.add_argument("ballot")
    sp.add_argument("poll")
    sp = add("view-ballot", "View ballot details", cmd_view_ballot)
    sp.add_argument("ballot")
    sp = add("update-poll", "Add a ballot to the poll", cmd_update_poll)
    sp.add_argument("ballot")
    sp = add("publish-poll", "Publish results to poll, hiding ballots", cmd_publish_poll)
    sp.add_argument("poll")
    sp = add("reveal-poll", "Publish results to poll, revealing ballots", cmd_reveal_poll)
    sp.add_argument("poll")
    sp = add("unpublish-poll", "Remove results from poll", cmd_unpublish_poll)
    sp.add_argument("poll")

    # Vaults
    sp = add("create-vault", "Create a vault", cmd_create_vault)
    _add_alias_registry(sp)
    sp.add_argument("-s", "--secret-members", dest="secret_members", action="store_true",
                    help="keep member list secret from each other")
    sp = add("list-vault-items", "List items in the vault", cmd_list_vault_items)
    sp.add_argument("id")
    sp = add("add-vault-member", "Add a member to a vault", cmd_add_vault_member)
    sp.add_argument("id")
    sp.add_argument("member")
    sp = add("remove-vault-member", "Remove a member from a vault; they can still read items added later until rotate-vault-key", cmd_remove_vault_member)
    sp.add_argument("id")
    sp.add_argument("member")
    sp = add("rotate-vault-key", "Give a vault a new key that removed members do not have", cmd_rotate_vault_key)
    sp.add_argument("id")
    sp = add("list-vault-members", "List members of a vault", cmd_list_vault_members)
    sp.add_argument("id")
    sp = add("add-vault-item", "Add an item (file) to a vault", cmd_add_vault_item)
    sp.add_argument("id")
    sp.add_argument("file")
    sp = add("remove-vault-item", "Remove an item from a vault", cmd_remove_vault_item)
    sp.add_argument("id")
    sp.add_argument("item")
    sp = add("get-vault-item", "Save an item from a vault to a file", cmd_get_vault_item)
    sp.add_argument("id")
    sp.add_argument("item")
    sp.add_argument("file")

    # Dmail
    sp = add("create-dmail", "Create a new dmail from a JSON file", cmd_create_dmail)
    sp.add_argument("file")
    _add_alias_registry(sp)
    sp = add("update-dmail", "Update an existing dmail from a JSON file", cmd_update_dmail)
    sp.add_argument("did")
    sp.add_argument("file")
    sp = add("send-dmail", "Send a dmail and return the notice DID", cmd_send_dmail)
    sp.add_argument("did")
    sp = add("get-dmail", "Get a dmail message by DID", cmd_get_dmail)
    sp.add_argument("did")
    add("list-dmail", "List dmails for current ID", cmd_list_dmail)
    sp = add("file-dmail", "Assign tags to a dmail (comma-separated, e.g. inbox,unread)", cmd_file_dmail)
    sp.add_argument("did")
    sp.add_argument("tags")
    add("refresh-dmail", "Check for new dmails and clean up expired notices", cmd_refresh_dmail)
    sp = add("import-dmail", "Import a dmail into inbox with unread tag", cmd_import_dmail)
    sp.add_argument("did")
    sp = add("remove-dmail", "Delete a dmail", cmd_remove_dmail)
    sp.add_argument("did")
    sp = add("add-dmail-attachment", "Add a file attachment to a dmail", cmd_add_dmail_attachment)
    sp.add_argument("did")
    sp.add_argument("file")
    sp = add("remove-dmail-attachment", "Remove an attachment from a dmail", cmd_remove_dmail_attachment)
    sp.add_argument("did")
    sp.add_argument("name")
    sp = add("get-dmail-attachment", "Save a dmail attachment to a file", cmd_get_dmail_attachment)
    sp.add_argument("did")
    sp.add_argument("name")
    sp.add_argument("file")
    sp = add("list-dmail-attachments", "List attachments of a dmail", cmd_list_dmail_attachments)
    sp.add_argument("did")

    sp = add("publish-assertion-key", "Publish an Ed25519 assertion key (Multikey) so credentials this identity issues carry a proof other DID methods can verify", cmd_publish_assertion_key)
    sp.add_argument("-n", "--name", help="identity name (defaults to current)")
    sp = add("unpublish-assertion-key", "Remove the Ed25519 assertion key from the current identity", cmd_unpublish_assertion_key)
    sp.add_argument("-n", "--name", help="identity name (defaults to current)")

    # DIDComm
    sp = add("publish-didcomm", "Publish an X25519 key-agreement key (+ DIDComm service; endpoint auto-discovered from the gateway when omitted) to the current ID", cmd_publish_didcomm)
    sp.add_argument("endpoint", nargs="?")
    sp.add_argument("-n", "--name", help="identity name (defaults to current)")
    sp.add_argument("--routing-keys", dest="routing_keys", help="comma-separated mediator routing keys/DIDs")
    sp = add("unpublish-didcomm", "Remove the DIDComm key-agreement key and service from the current ID", cmd_unpublish_didcomm)
    sp.add_argument("-n", "--name", help="identity name (defaults to current)")
    sp = add("pack-didcomm", "Pack a DIDComm v2 message (JSON file) for recipients (comma-separated DIDs)", cmd_pack_didcomm)
    sp.add_argument("file")
    sp.add_argument("to")
    sp.add_argument("--sign", action="store_true", help="add an ES256K signature (non-repudiation)")
    sp.add_argument("--anoncrypt", action="store_true", help="anonymous sender (anoncrypt instead of authcrypt)")
    sp.add_argument("-e", "--encryption", help="content encryption: A256CBC-HS512 | XC20P | A256GCM")
    sp.add_argument("-n", "--name", help="sender identity name (defaults to current)")
    sp = add("unpack-didcomm", "Unpack (decrypt and verify) a DIDComm v2 message read from a file", cmd_unpack_didcomm)
    sp.add_argument("file")
    sp.add_argument("-n", "--name", help="recipient identity name (defaults to current)")
    sp = add("send-didcomm", "Pack a DIDComm message (JSON file) and deliver it to each recipient mailbox", cmd_send_didcomm)
    sp.add_argument("file")
    sp.add_argument("to")
    sp.add_argument("--sign", action="store_true", help="add an ES256K signature (non-repudiation)")
    sp.add_argument("--anoncrypt", action="store_true", help="anonymous sender (anoncrypt instead of authcrypt)")
    sp.add_argument("-e", "--encryption", help="content encryption: A256CBC-HS512 | XC20P | A256GCM")
    sp.add_argument("-n", "--name", help="sender identity name (defaults to current)")
    sp = add("send-credential-didcomm", "Deliver an issued credential over DIDComm (reaches subjects whose DID is not did:cid)", cmd_send_credential_didcomm)
    sp.add_argument("did")
    sp.add_argument("to")
    sp.add_argument("--anoncrypt", action="store_true", help="anonymous sender (anoncrypt instead of authcrypt)")
    sp.add_argument("-c", "--comment", help="comment to include with the credential")
    sp.add_argument("-n", "--name", help="sender identity name (defaults to current)")
    sp = add("accept-credential-didcomm", "Accept a credential received over DIDComm (JSON file containing the unpacked message)", cmd_accept_credential_didcomm)
    sp.add_argument("file")
    sp = add("receive-didcomm", "Fetch and unpack queued DIDComm messages from the current ID's mailbox", cmd_receive_didcomm)
    sp.add_argument("-n", "--name", help="identity name (defaults to current)")
    sp.add_argument("--endpoint", help="override the mailbox endpoint")
    sp.add_argument("--no-ack", dest="ack", action="store_false", default=True,
                    help="leave messages in the mailbox (acknowledge later with ack-didcomm)")
    sp = add("ack-didcomm", "Acknowledge (remove) DIDComm messages from the current ID's mailbox by id", cmd_ack_didcomm)
    sp.add_argument("ids", nargs="+", help="mailbox message ids to acknowledge")
    sp.add_argument("-n", "--name", help="identity name (defaults to current)")
    sp.add_argument("--endpoint", help="override the mailbox endpoint")
    sp = add("mediate-didcomm", "Relay queued Forward envelopes from this ID's mailbox to their recipients (mediator role)", cmd_mediate_didcomm)
    sp.add_argument("-n", "--name", help="mediator identity name (defaults to current)")
    sp.add_argument("--endpoint", help="override the mailbox endpoint")

    return parser


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

async def _run(args: argparse.Namespace) -> int:
    gatekeeper_url = (
        os.environ.get("ARCHON_NODE_URL")
        or os.environ.get("ARCHON_GATEKEEPER_URL")
        or "http://localhost:4224"
    )
    try:
        wallet_type = wallet_backend(os.environ.get("ARCHON_WALLET_TYPE"))
    except ValueError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    home_wallet = home_wallet_path(str(Path.home()), wallet_type)
    wallet_path = resolve_wallet_path(
        os.environ,
        directory_wallets=directory_wallets(wallet_type),
        home_wallet=home_wallet,
        exists=lambda candidate: Path(candidate).exists(),
    )
    default_registry = os.environ.get("ARCHON_DEFAULT_REGISTRY")
    # stdin decides whether there is anyone to answer. stdout may be a pipe
    # -- prompts go to stderr, so `keymaster list-ids | jq` still works.
    interactive = sys.stdin.isatty()

    saved_file = saved_passphrase_file()

    try:
        resolved = resolve_passphrase(
            os.environ,
            read_file=lambda path: Path(path).read_text(encoding="utf-8"),
            file_exists=lambda path: Path(path).exists(),
            saved_file=saved_file,
            interactive=interactive,
            prompt=lambda query: getpass.getpass(query, stream=sys.stderr),
        )
    except (OSError, ValueError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    if resolved is None:
        for line in missing_passphrase_message(interactive):
            print(line, file=sys.stderr)
        return 1

    passphrase, passphrase_source = resolved

    try:
        wallet_store = open_wallet_store(wallet_type, wallet_path)
    except WalletLocationError as exc:
        print(f"Failed to initialize: {exc}", file=sys.stderr)
        return 1

    # Only read the store when its absence would be fatal. Reading parses it, so
    # a corrupt wallet would otherwise block the very commands that replace one.
    if args.command not in WALLET_OPTIONAL_COMMANDS and not wallet_store.load_wallet():
        for line in wallet_not_found_message(wallet_path, home_wallet):
            print(line, file=sys.stderr)
        return 1

    gatekeeper = GatekeeperClient(gatekeeper_url)
    try:
        try:
            await gatekeeper.connect(wait_until_ready=True, interval_seconds=3)
        except Exception as exc:  # pragma: no cover - network failures are user-visible
            print(f"Failed to initialize: {exc}", file=sys.stderr)
            return 1

        km = Keymaster(
            gatekeeper=gatekeeper,
            wallet_store=wallet_store,
            passphrase=passphrase,
            default_registry=default_registry or "hyperswarm",
        )

        # Only once it is known to open this wallet. Saving a mistyped one would
        # suppress every future prompt and leave no way back in but deleting a
        # file nobody was told about. An empty store proves nothing either way,
        # and is the first-run case: the passphrase is about to become the
        # wallet's.
        if passphrase_source == "prompt":
            try:
                # Opens the wallet without reading its owned assets.
                await km.list_ids()
                opens = True
            except WalletNotFoundError:
                opens = True
            except KeymasterError:
                opens = False

            if opens:
                offer_to_save(saved_file, passphrase)

        try:
            await args.handler(km, args)
        except Exception as exc:
            # Reported and non-zero: `keymaster create-id alice && next` must
            # not run next after alice failed, and no script or CI step can
            # tell from the message alone.
            _error(getattr(exc, "error", None) or str(exc))
            return 1

        return 0
    finally:
        await gatekeeper.close()


def _load_dotenv() -> None:
    """Read .env from the working directory, as the JS CLI does.

    Both CLIs are installed as ``keymaster`` and are parity-tested on their
    command surface, so configuring one and not the other was a difference
    nothing surfaced until someone tried it (#1016).

    The path is given explicitly: ``load_dotenv()`` with no argument searches
    parent directories, while ``dotenv.config()`` in the JS CLI reads only the
    working directory. Neither overrides a variable already in the environment.
    """
    load_dotenv(Path.cwd() / ".env", override=False)


def main(argv: list[str] | None = None) -> int:
    _load_dotenv()
    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, "command", None):
        parser.print_help()
        return 0
    return asyncio.run(_run(args))


if __name__ == "__main__":
    raise SystemExit(main())
