import asyncio
import base64

import cbor2
from keymaster import Keymaster

from book import Book, run


# Alice buys ecash from her node's mint, gives some to Bob, pays Bob's
# payment request, and recovers her ecash from her recovery phrase.
async def cashu(book: Book) -> None:
    alices_wallet, log = book.keymaster, book.log
    await alices_wallet.create_id("Alice")
    bobs_wallet = await book.new_keymaster()
    await bobs_wallet.create_id("Bob")

    # Each wallet joins the mint its node runs. The mint is listed under the
    # node's public address.
    mint = await alices_wallet.add_cashu()
    await bobs_wallet.add_cashu()
    log("Mint:", mint["url"], "(the node's own)" if mint["isNodeMint"] else "")

    # Minting: the mint gives a Lightning invoice, and once it is paid the
    # wallet claims ecash for it. Keymaster has already checked that the
    # invoice is for the amount asked; the app shows it to the user, who pays
    # it from a Lightning wallet. This test node's mint pays its own invoices.
    quote = await alices_wallet.create_cashu_mint_quote(100)
    log("Invoice for:", (await alices_wallet.decode_lightning_invoice(quote["request"]))["amount"])
    claimed = await claim_when_paid(alices_wallet, quote["quote"])
    log("Claimed:", claimed["amount"])

    # A token is a bearer instrument: whoever holds it can redeem it. Send it
    # privately and never log it.
    sent = await alices_wallet.send_cashu(30)
    log("Sent:", sent["amount"], "fee:", sent["fee"])
    log("Alice:", await balance(alices_wallet))
    received = await bobs_wallet.receive_cashu(sent["token"])
    log("Bob received:", received["amount"])
    try:
        await bobs_wallet.receive_cashu(sent["token"])
    except Exception as error:
        log("Redeeming it again:", str(error))

    # A payment request (NUT-18) names an amount and the mints it accepts.
    # Bob's app makes one; Alice's reads it, asks her, and pays at most what
    # she agreed to. Keymaster reads requests and does not make them, so the
    # app encodes this one itself.
    request = payment_request(20, [mint["url"]], "Seeds")
    terms = await alices_wallet.decode_cashu_request(request)
    log("The request asks for:", terms)
    if await alice_agrees(terms["amount"]):
        paid = await alices_wallet.pay_cashu_request(request, {"max": terms["amount"]})
        log("Bob received:", (await bobs_wallet.receive_cashu(paid["token"]))["amount"])
    log("Alice:", await balance(alices_wallet))

    # Ecash is derived from the wallet's seed, so a wallet that lost its
    # record of it finds it again at the mint.
    await alices_wallet.remove_cashu(True)
    await alices_wallet.add_cashu()
    log("After losing it:", await balance(alices_wallet))
    log("Restored:", (await alices_wallet.restore_cashu())["amount"])
    log("Alice:", await balance(alices_wallet))


# A single-use NUT-18 request for an amount in sats, as `creqA` followed by
# the base64url of its CBOR.
def payment_request(amount: int, mints: list[str], description: str) -> str:
    fields = {"a": amount, "u": "sat", "s": True, "m": mints, "d": description}
    return "creqA" + base64.urlsafe_b64encode(cbor2.dumps(fields)).decode()


# The mint answers that a quote is not paid until the invoice is settled.
async def claim_when_paid(wallet: Keymaster, quote: str) -> dict:
    attempt = 1
    while True:
        try:
            return await wallet.claim_cashu_mint_quote(quote)
        except Exception as error:
            if not str(error).startswith("Cashu quote not paid") or attempt >= 30:
                raise
            attempt += 1
            await asyncio.sleep(2)


async def balance(wallet: Keymaster) -> dict:
    totals = await wallet.get_cashu_balance()
    return {"spendable": totals["spendable"], "outstanding": totals["outstanding"]}


# In an app, this is where the user confirms the payment.
async def alice_agrees(amount: int) -> bool:
    return amount <= 25


run(cashu)
