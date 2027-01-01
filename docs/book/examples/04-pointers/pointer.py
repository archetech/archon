"""A publisher keeps one DID that names its app's latest release, as
pointer.ts does."""
import asyncio
from datetime import datetime, timezone

from book import Book, run


async def pointer(book: Book) -> None:
    keymaster, log = book.keymaster, book.log
    await keymaster.create_id("Publisher")

    # An asset holds whatever JSON its controller gives it.
    release = await keymaster.create_asset({"version": "1.0.0", "notes": "First release."}, {"alias": "release"})

    # Each change is an update that the controller signs.
    await keymaster.merge_data("release", {"version": "1.1.0", "notes": "Faster sync."})
    second = await keymaster.resolve_did(release)
    between = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    await asyncio.sleep(0.01)
    await keymaster.merge_data("release", {"version": "1.2.0", "notes": "Offline mode."})

    # A reader needs only the DID and a node.
    reader = await book.new_keymaster()
    latest = await reader.resolve_did(release)
    log("Latest:", latest["didDocumentData"], "version", latest["didDocumentMetadata"]["versionSequence"])
    log("First:", (await reader.resolve_did(release, {"versionSequence": 1}))["didDocumentData"])
    log("Before the third:", (await reader.resolve_did(release, {"versionTime": between}))["didDocumentData"])
    log("By its version ID:", (await reader.resolve_did(release, {"versionId": second["didDocumentMetadata"]["versionId"]}))["didDocumentData"])

    # Only the controller can sign an update.
    try:
        await reader.merge_data(release, {"version": "9.9.9"})
    except Exception as error:
        log("The reader changes it:", str(error))
    log("Still:", (await reader.resolve_did(release))["didDocumentData"])


run(pointer)
