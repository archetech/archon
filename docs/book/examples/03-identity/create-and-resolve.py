from book import Book, run


async def create_and_resolve(book: Book) -> None:
    keymaster, log = book.keymaster, book.log

    # Without a registry, the identity is created on the Keymaster's default
    # registry, which this Keymaster was given as default_registry.
    did = await keymaster.create_id("Alice")
    log("Created", did)

    doc = await keymaster.resolve_did(did)
    log("Document:", doc["didDocument"])
    log("Registration:", doc["didDocumentRegistration"])
    metadata = doc["didDocumentMetadata"]
    log("Version", metadata["versionSequence"], "confirmed:", metadata["confirmed"])

    # Public data is stored on the DID itself. merge_data keeps what is
    # already there and adds the members given.
    await keymaster.merge_data(did, {"name": "Alice", "topics": ["gardening"]})

    updated = await keymaster.resolve_did(did)
    log("Version", updated["didDocumentMetadata"]["versionSequence"], "data:", updated["didDocumentData"])

    # An earlier version is still there to read.
    first = await keymaster.resolve_did(did, {"versionSequence": 1})
    log("Version 1 data:", first["didDocumentData"])

    # And so is the version that was current at a given time.
    created = first["didDocumentMetadata"]["created"]
    at_creation = await keymaster.resolve_did(did, {"versionTime": created})
    log("At", created, "the version was", at_creation["didDocumentMetadata"]["versionSequence"])


run(create_and_resolve)
