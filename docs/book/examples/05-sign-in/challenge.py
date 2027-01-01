from book import Book, run


async def challenge(book: Book) -> None:
    keymaster, log = book.keymaster, book.log

    # The app has an identity of its own, in its own wallet.
    app = await keymaster.create_id("Example app")

    # Alice's identity is in her wallet: a browser extension, a phone or a web
    # wallet. The app never sees her keys.
    alices_wallet = await book.new_keymaster()
    alice = await alices_wallet.create_id("Alice")

    # 1. The app creates a challenge. It expires after an hour unless
    #    `validUntil` says otherwise.
    challenge = await keymaster.create_challenge()
    log("Challenge:", challenge)
    controller = (await keymaster.resolve_did(challenge))["didDocument"]["controller"]
    log("Challenge controlled by the app:", controller == app)

    # 2. Alice's wallet answers it. The response is a DID too, encrypted to
    #    the app, and created by Alice.
    response = await alices_wallet.create_response(challenge)
    log("Response:", response)

    # 3. The app checks the answer.
    verified = await keymaster.verify_response(response)
    log("Answers the challenge:", verified["challenge"] == challenge)
    log("Match:", verified["match"])
    log("Responder is Alice:", verified.get("responder") == alice)

    # Anyone can answer a challenge they have seen. What signs Alice in is
    # her answer to the challenge this app gave to her browser, which the app
    # checks itself: verify_response names the challenge, not who it was for.
    bobs_wallet = await book.new_keymaster()
    bob = await bobs_wallet.create_id("Bob")
    bobs_answer = await keymaster.verify_response(await bobs_wallet.create_response(challenge))
    log("Bob answered the same challenge too:", bobs_answer["match"] and bobs_answer.get("responder") == bob)


run(challenge)
