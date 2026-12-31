import hashlib

from keymaster import Keymaster
from keymaster.gatekeeper_client import GatekeeperClient

from book import Book, anchor, run

# The chain whose blocks give the time. A version's upper bound is the block
# that anchored it, so the stamp must be created on a chain registry.
REGISTRY = "BTC:mainnet"


def sha256(document: bytes) -> str:
    return hashlib.sha256(document).hexdigest()


# Stamps a document: creates an asset holding its hash on the chain. The
# document itself stays with the user; only its hash is public.
async def stamp(keymaster: Keymaster, document: bytes) -> str:
    return await keymaster.create_asset({"notarized": {"sha256": sha256(document)}}, {"registry": REGISTRY})


# Checks a document against a stamp, from the stamp's DID alone, on the
# checker's own node. Returns the block that anchored the stamp, by which the
# document existed, and the latest block the stamp's creator said they had
# seen, if any, which is the creator's choice and says nothing about the
# document. It reads the stamp's first version, the creation, so a later
# change to the asset cannot change the time it reports.
async def check(gatekeeper: GatekeeperClient, did: str, document: bytes) -> dict | None:
    # `verify` checks the creation's signature again instead of relying on
    # what the node stored.
    first = await gatekeeper.resolve_did(did, {"versionSequence": 1, "verify": True})
    registration = first.get("didDocumentRegistration") or {}
    data = first.get("didDocumentData") or {}
    notarized = data.get("notarized") if isinstance(data, dict) else None

    if registration.get("type") != "asset" or registration.get("registry") != REGISTRY \
            or not isinstance(notarized, dict) or notarized.get("sha256") != sha256(document):
        return None

    # A creation counts as confirmed from the start, so `confirmed` does not
    # say it is anchored. Only the upper bound does.
    timestamp = (first.get("didDocumentMetadata") or {}).get("timestamp") or {}
    upper, lower = timestamp.get("upperBound"), timestamp.get("lowerBound")
    if not upper:
        return None

    existed = {"by": {"height": upper["height"], "time": upper["timeISO"]}}
    if lower:
        existed["after"] = {"height": lower["height"], "time": lower["timeISO"]}
    return existed


# Prints which blocks a check reports.
def blocks(existed: dict | None) -> dict | None:
    if existed is None:
        return None
    shown = {"by": existed["by"]["height"]}
    if "after" in existed:
        shown["after"] = existed["after"]["height"]
    return shown


async def notary(book: Book) -> None:
    keymaster, gatekeeper, log = book.keymaster, book.gatekeeper, book.log
    await keymaster.create_id("Alice")
    contract = b"Alice agrees to deliver 40 jars of honey by June."

    # Alice stamps her document. Until a block anchors the stamp, it proves
    # nothing about time.
    did = await stamp(keymaster, contract)
    log("Before anchoring:", blocks(await check(gatekeeper, did, contract)))

    # On a node, the chain mediator anchors the stamp in its next batch.
    await anchor(gatekeeper)
    log("After anchoring:", blocks(await check(gatekeeper, did, contract)))

    # Any other document fails, even one differing by a character.
    log("Another document:", blocks(await check(gatekeeper, did, b"Alice agrees to deliver 400 jars of honey by June.")))

    # Alice changes the asset later, and that change is anchored in a later
    # block. The stamp's first version, and the time it reports, stay as
    # they were.
    await keymaster.merge_data(did, {"notarized": {"sha256": sha256(b"a different document")}})
    await anchor(gatekeeper)
    metadata = (await gatekeeper.resolve_did(did))["didDocumentMetadata"]
    log("Latest version:", metadata["versionSequence"], "anchored in block", metadata["timestamp"]["upperBound"]["height"])
    log("Checked again:", blocks(await check(gatekeeper, did, contract)))

    # Anyone with a copy of the document can stamp it too, so a stamp shows
    # that the document's hash existed by its block, not who wrote it, and
    # not that it did not exist earlier.
    bobs_wallet = await book.new_keymaster()
    await bobs_wallet.create_id("Bob")
    copy = await stamp(bobs_wallet, contract)
    await anchor(gatekeeper)
    # Bob's stamp was made after block 2, the latest his Keymaster knew of,
    # so it has a lower bound too.
    log("Bob's stamp:", blocks(await check(gatekeeper, copy, contract)))
    controller = (await gatekeeper.resolve_did(copy))["didDocument"]["controller"]
    log("Signed by Bob:", controller == (await bobs_wallet.fetch_id_info())["did"])


run(notary)
