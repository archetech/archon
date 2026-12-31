from book import Book, run


# An issuer, a holder and a verifier, each with a wallet of their own.
async def issue_and_verify(book: Book) -> None:
    issuer, log = book.keymaster, book.log
    club = await issuer.create_id("Garden Club")

    alices_wallet = await book.new_keymaster()
    alice = await alices_wallet.create_id("Alice")

    verifiers_wallet = await book.new_keymaster()
    await verifiers_wallet.create_id("Seed Library")

    # The issuer publishes a schema: the kind of credential it issues.
    schema = await issuer.create_schema({
        "$schema": "http://json-schema.org/draft-07/schema#",
        "type": "object",
        "properties": {"membership": {"type": "string"}},
        "required": ["membership"],
    })
    log("Schema", schema)

    # It binds a credential to Alice, with the claims it makes, and issues it.
    bound = await issuer.bind_credential(alice, {"schema": schema, "claims": {"membership": "gold"}})
    credential = await issuer.issue_credential(bound)
    log("Issued", credential)

    # The node holds the credential encrypted to Alice and the issuer.
    stored = await issuer.resolve_did(credential)
    log("What the node stores:", list(stored["didDocumentData"]))

    # Alice's wallet accepts it, and it is among the credentials she holds.
    log("Accepted:", await alices_wallet.accept_credential(credential))
    log("Held:", credential in await alices_wallet.list_credentials())
    vc = await alices_wallet.get_credential(credential)
    log("Claims:", vc["credentialSubject"])

    # The verifier asks for a credential of that schema from that issuer.
    challenge = await verifiers_wallet.create_challenge({
        "credentials": [{"schema": schema, "issuers": [club]}],
    })

    # Alice's wallet answers with the credential that meets the request.
    response = await alices_wallet.create_response(challenge)

    # The verifier checks the answer. Only a match counts.
    verified = await verifiers_wallet.verify_response(response)
    log("Match:", verified["match"], "responder is Alice:", verified.get("responder") == alice)
    log("Requested", verified["requested"], "fulfilled", verified["fulfilled"])
    if verified["match"]:
        presented = verified["vps"][0]
        log("Presented by the issuer asked for:", presented["issuer"] == club,
            "membership:", presented["credentialSubject"]["membership"])

    # A wallet without such a credential answers too, and does not match.
    bobs_wallet = await book.new_keymaster()
    await bobs_wallet.create_id("Bob")
    bobs = await verifiers_wallet.verify_response(await bobs_wallet.create_response(challenge))
    log("Bob matches:", bobs["match"], "fulfilled", bobs["fulfilled"])

    # Alice can list the credential on her own DID. Without `reveal`, the
    # claims are left out and only the subject is shown.
    listed = await alices_wallet.publish_credential(credential)
    log("Listed on her DID:", listed["credentialSubject"])


run(issue_and_verify)
