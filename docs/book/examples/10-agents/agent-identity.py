from book import Book, run


# An organization runs an AI agent. The agent has an identity of its own, in
# its own wallet, and a credential from the organization says who operates
# it. A service asks the agent to prove that before it deals with it.
async def agent_identity(book: Book) -> None:
    operators_wallet, log = book.keymaster, book.log
    operator = await operators_wallet.create_id("Example Labs")

    # The agent's wallet is the one the agent uses, on the machine it runs on.
    # It holds the agent's keys and no one else's.
    agents_wallet = await book.new_keymaster()
    agent = await agents_wallet.create_id("Research agent")

    # The operator states, in a credential to the agent's DID, that it
    # operates the agent and what for.
    schema = await operators_wallet.create_schema({
        "$schema": "http://json-schema.org/draft-07/schema#",
        "type": "object",
        "properties": {"operatedBy": {"type": "string"}, "purpose": {"type": "string"}},
        "required": ["operatedBy", "purpose"],
    })
    bound = await operators_wallet.bind_credential(agent, {
        "schema": schema,
        "claims": {"operatedBy": "Example Labs", "purpose": "Literature search"},
    })
    credential = await operators_wallet.issue_credential(bound)
    log("Accepted:", await agents_wallet.accept_credential(credential))

    # A service that wants to know who stands behind an agent asks for a
    # credential of that schema from that operator.
    services_wallet = await book.new_keymaster()
    await services_wallet.create_id("Example service")
    challenge = await services_wallet.create_challenge({
        "credentials": [{"schema": schema, "issuers": [operator]}],
    })

    # The agent answers with its own key.
    response = await agents_wallet.create_response(challenge)
    verified = await services_wallet.verify_response(response)
    log("Match:", verified["match"], "responder is the agent:", verified.get("responder") == agent)
    if verified["match"]:
        presented = verified["vps"][0]
        log("Operated by:", presented["credentialSubject"]["operatedBy"],
            "issued by the operator:", presented["issuer"] == operator)

    # When the operator stops running the agent, it revokes the credential,
    # and the agent can no longer prove it.
    await operators_wallet.revoke_credential(credential)
    after = await services_wallet.verify_response(await agents_wallet.create_response(challenge))
    log("After revoking, match:", after["match"])


run(agent_identity)
