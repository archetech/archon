from book import Book, anchor, run

# The registry the example publishes on. Memeplex attributes objects only on
# the mainnets it permits.
REGISTRY = "BTC:mainnet"


# Alice publishes an article under her own key, edits it and withdraws it,
# and asks after each step what the node's Memeplex indexer makes of it.
# The Memeplex verifier is a TypeScript package (@didcid/memeplex); a Python
# app reads its verdict from an indexer, through memeplex_status.
async def own_post(book: Book) -> None:
    keymaster, gatekeeper, log = book.keymaster, book.gatekeeper, book.log
    alice = await keymaster.create_id("Alice")

    # The indexer applies the verifier to every version of the object, and
    # has nothing for an object until its creation is anchored.
    async def verdict(did: str) -> str:
        status = await keymaster.memeplex_status(did)
        if status is None:
            return "not in the indexer"
        outcomes = [f"{version['type']} {version['outcome']}" for version in status["versions"]]
        return ", ".join([status["state"], *outcomes])

    # An article is a post with a title. Its Markdown body is stored on the
    # node, and the object refers to it by CID.
    article = await keymaster.memeplex_publish(
        {"kind": "post", "title": "Notes on anchoring", "summary": "Why a publication waits for its block."},
        {"registry": REGISTRY, "body": "# Notes on anchoring\n\nA version counts once its block is found.\n"},
    )
    memeplex = (await keymaster.resolve_did(article))["didDocumentData"]["memeplex"]
    log("Published:", memeplex)
    log("Author is Alice:", memeplex["author"] == alice)
    log("Before its block:", await verdict(article))

    await anchor(gatekeeper)
    log("Anchored:", await verdict(article))

    # An edit replaces every field of the object, so it states them all.
    await keymaster.memeplex_edit(
        article,
        {"kind": "post", "title": "Notes on anchoring, revised", "summary": "Why a publication waits for its block."},
        {"body": "# Notes on anchoring\n\nA version counts once its block is found, and not before.\n"},
    )
    log("Edited:", await verdict(article))
    await anchor(gatekeeper)
    log("Edit anchored:", await verdict(article))

    # Withdrawing deletes the asset. Earlier versions stay readable, and the
    # publication is a tombstone.
    await keymaster.memeplex_withdraw(article)
    await anchor(gatekeeper)
    log("Withdrawn:", await verdict(article))

    # Only the mainnets Memeplex permits are accepted.
    try:
        await keymaster.memeplex_publish({"kind": "post", "text": "Hello."}, {"registry": "hyperswarm"})
    except Exception as error:
        log("On hyperswarm:", str(error))


run(own_post)
