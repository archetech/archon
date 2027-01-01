import json

from book import Book, run


# A club keeps a list of its members in a group and shares a vault with them.
async def members_only(book: Book) -> None:
    club, log = book.keymaster, book.log
    await club.create_id("Garden Club")

    alices_wallet = await book.new_keymaster()
    alice = await alices_wallet.create_id("Alice")
    bobs_wallet = await book.new_keymaster()
    bob = await bobs_wallet.create_id("Bob")

    # A group is a public list of DIDs, which only its owner changes.
    members = await club.create_group("Members")
    await club.add_group_member(members, alice)
    log("Alice is a member:", await club.test_group(members, alice))
    log("Bob is a member:", await club.test_group(members, bob))
    log("Anyone can read the group:", await bobs_wallet.get_group(members))

    # A vault's members are identities, not groups, so the club adds each
    # member of the group.
    vault = await club.create_vault()
    for member in (await club.get_group(members))["members"]:
        await club.add_vault_member(vault, member)
    await club.add_vault_item(vault, "schedule.txt", b"Seed swap on Saturday at ten.")

    async def read(wallet) -> str:
        try:
            item = await wallet.get_vault_item(vault, "schedule.txt")
            return item.decode() if item else "no such item"
        except Exception as error:
            return f"refused ({error})"

    log("Alice reads:", await read(alices_wallet))
    log("Bob reads:", await read(bobs_wallet))

    # What the node holds is ciphertext, the vault's public key, a salt, and
    # one encrypted copy of the vault's key for each member.
    stored = (await club.resolve_did(vault))["didDocumentData"]["vault"]
    log("What the node stores:", sorted(stored))
    log("Member keys:", len(stored["keys"]))

    # Removing Alice takes her copy of the key out of the current version;
    # rotating gives the vault a new key, which only the club and the
    # remaining members receive.
    before = await club.resolve_did(vault)
    await club.remove_group_member(members, alice)
    await club.remove_vault_member(vault, alice)
    await club.rotate_vault_key(vault)
    await club.add_vault_item(vault, "minutes.txt", b"Next swap in March.")
    log("Alice reads after removal:", await read(alices_wallet))

    after = (await club.resolve_did(vault))["didDocumentData"]["vault"]
    old_vault = before["didDocumentData"]["vault"]
    log("The vault has a new key:", json.dumps(after["publicJwk"]) != json.dumps(old_vault["publicJwk"]))

    # An earlier version still holds her copy of the old key, which opens
    # what the vault held then and nothing added since.
    version_sequence = int(before["didDocumentMetadata"]["versionSequence"])
    items = await alices_wallet.list_vault_items(vault, {"versionSequence": version_sequence})
    log("Alice lists the version before her removal:", list(items))


run(members_only)
