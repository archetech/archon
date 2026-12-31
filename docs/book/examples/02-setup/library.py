# A Keymaster library in the app's own process, from Python, with its wallet in
# a JSON file. The library is the archon-keymaster package (import keymaster).
import os
import tempfile
from pathlib import Path

from keymaster import Keymaster
from keymaster.wallet_store import JsonWalletStore

from book import Book, run


async def library(book: Book) -> None:
    log = book.log

    # The passphrase encrypts the wallet. The app reads it from its
    # configuration and never writes it into its code.
    passphrase = os.environ.get("ARCHON_PASSPHRASE")
    if not passphrase:
        raise RuntimeError("ARCHON_PASSPHRASE is not set")
    # The registry used when a call names none, hyperswarm unless set.
    registry = os.environ.get("ARCHON_DEFAULT_REGISTRY", "hyperswarm")

    with tempfile.TemporaryDirectory(prefix="app-") as folder:
        def open_wallet() -> Keymaster:
            return Keymaster(book.gatekeeper, JsonWalletStore("wallet.json", folder), passphrase, default_registry=registry)

        keymaster = open_wallet()

        # The first start creates a wallet with a new recovery phrase; every
        # start after it loads the one in the file.
        await keymaster.load_or_create_wallet()
        did = await keymaster.create_id("Example app")
        log("Created", did)
        log("Identities:", await keymaster.list_ids())
        log("Current identity:", await keymaster.get_current_id())

        # The phrase is the key to every identity in the wallet. Show it to
        # whoever owns the wallet, once; never log it.
        phrase = await keymaster.decrypt_mnemonic()
        log("The recovery phrase has", len(phrase.split(" ")), "words")

        # The file holds the wallet encrypted with the passphrase.
        stored = (Path(folder) / "wallet.json").read_text(encoding="utf-8")
        log("The file holds the phrase in clear:", phrase in stored)

        # The app restarts: a new Keymaster opens the same file.
        restarted = open_wallet()
        await restarted.load_or_create_wallet()
        log("After a restart:", await restarted.list_ids())


run(library)
