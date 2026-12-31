from book import Book, run


# Alice sends Bob a dmail, Bob finds it through his notices, reads it and
# replies.
async def dmail(book: Book) -> None:
    alices_wallet, log = book.keymaster, book.log
    alice = await alices_wallet.create_id("Alice")
    bobs_wallet = await book.new_keymaster()
    bob = await bobs_wallet.create_id("Bob")
    carols_wallet = await book.new_keymaster()
    await carols_wallet.create_id("Carol")

    # A dmail is a vault whose members are its recipients. It starts as a
    # draft in the sender's wallet.
    message = await alices_wallet.create_dmail({
        "to": [bob],
        "subject": "Seed swap",
        "body": "Are you bringing the tomato seeds on Saturday?",
    })
    await alices_wallet.add_dmail_attachment(message, "list.txt", b"tomatoes, beans, kale")
    log("Alice files it as:", (await alices_wallet.list_dmail())[message]["tags"])

    # Sending creates a notice: a public asset that names the recipients and
    # the dmail, so their wallets can find it.
    notice = await alices_wallet.send_dmail(message)
    log("Alice files it as:", (await alices_wallet.list_dmail())[message]["tags"])
    log("Anyone can read the notice:", await carols_wallet.resolve_asset(notice))

    # Bob's wallet looks for notices addressed to him and files what they name.
    await bobs_wallet.refresh_notices()
    received = (await bobs_wallet.list_dmail())[message]
    log("Bob files it as:", received["tags"])
    log("From Alice:", received["sender"] == alice)
    log("Bob reads:", received["message"]["subject"], "-", received["message"]["body"])
    log("Attachment:", (await bobs_wallet.get_dmail_attachment(message, "list.txt")).decode())

    # Only the sender and the recipients can read the message itself.
    try:
        await carols_wallet.get_dmail_message(message)
        log("Carol reads it")
    except Exception as error:
        log("Carol cannot read it:", str(error))

    # Bob marks it read and replies; the reply names the message it answers.
    await bobs_wallet.file_dmail(message, ["inbox"])
    reply = await bobs_wallet.create_dmail({
        "to": [alice],
        "subject": "Re: Seed swap",
        "body": "Yes, two packets.",
        "reference": message,
    })
    await bobs_wallet.send_dmail(reply)

    await alices_wallet.refresh_notices()
    answer = (await alices_wallet.list_dmail())[reply]
    log("Alice files the reply as:", answer["tags"])
    log("It answers her message:", answer["message"].get("reference") == message)


run(dmail)
