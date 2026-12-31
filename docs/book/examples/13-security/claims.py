from book import Book, run


# What anyone can write to a node, and what it does and does not prove.
async def claims(book: Book) -> None:
    keymaster, log = book.keymaster, book.log
    await keymaster.create_id("Example app")

    alices_wallet = await book.new_keymaster()
    alice = await alices_wallet.create_id("Alice")

    mallorys_wallet = await book.new_keymaster()
    mallory = await mallorys_wallet.create_id("Mallory")

    # Mallory writes Alice's name on her own DID. Anyone can write anything
    # on a DID they control, so the name is Mallory's claim about herself.
    await mallorys_wallet.merge_data(mallory, {"name": "Alice"})
    data = (await keymaster.resolve_did(mallory))["didDocumentData"]
    log("Name on the DID:", data.get("name"), "| DID is Alice:", mallory == alice)

    # Mallory lists Alice in a group of hers. A group is its owner's list:
    # Alice agreed to nothing.
    group = await mallorys_wallet.create_group("Friends of Mallory")
    await mallorys_wallet.add_group_member(group, alice)
    log("Alice is in the group:", await keymaster.test_group(group, alice))

    # Mallory answers the app's challenge and transfers her response to
    # Alice, so that Alice now controls it.
    challenge = await keymaster.create_challenge()
    response = await mallorys_wallet.create_response(challenge)
    await mallorys_wallet.transfer_asset(response, alice)
    controller = (await keymaster.resolve_did(response))["didDocument"]["controller"]
    log("Response controlled by Alice:", controller == alice)

    # Controlling an asset says nothing about who made it. The response is no
    # longer at its first version, so it has no responder and does not match.
    verified = await keymaster.verify_response(response)
    log("Match:", verified["match"], "| Responder:", verified.get("responder") or "none")


run(claims)
