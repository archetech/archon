# 9. Payments: Lightning, L402 and Cashu

*The examples in this book were checked against Archon 0.18.0.*

**At the end of this chapter** you can receive and make Lightning payments from an identity, pay a node that charges for its API, charge for your own, and hold, send and receive ecash with Cashu, including to a DID.

**It needs** chapter 3, and chapter 8 for payments to a DID. Every example needs a node with Drawbridge: Lightning needs the node's Lightning service, and Cashu its mint, or another mint.

**Examples:** `cashu.ts` and `cashu-to-did.ts`, run against a node, and `lightning.ts` and `l402.ts`, which run against regtest Lightning in `tests/cashu-regtest` rather than in the book's tests, in `examples/payments/`. `cashu.py` is `cashu.ts` in Python, run against a node.

## Lightning

A node's Drawbridge can offer Lightning wallets, kept by the node's Lightning service. Keymaster reaches them only when its node is a Drawbridge client (`DrawbridgeClient` from `@didcid/clients/drawbridge`).

- `addLightning()` creates a wallet for the current identity on the node, and keeps its keys in the Archon wallet under the node's address: an admin key, which spends, and an invoice key, which creates invoices and checks them. The node holds the funds, so its operator can spend or lose them; keep in such a wallet only what you would leave with that operator.
- `createLightningInvoice(amount, memo)` returns a BOLT11 invoice, `paymentRequest`, and its `paymentHash`.
- `decodeLightningInvoice(invoice)` reads an invoice without paying it: its amount, description, network, creation and expiry times, and payment hash. It gives `expiry` and `expires` only when the invoice states an expiry; one that does not expire an hour after it was created, as BOLT11 says.
- `payLightningInvoice(invoice)` pays any invoice it is given, for whatever amount the invoice names. An app decodes it first and checks it.
- `checkLightningPayment(paymentHash)` says whether a payment completed, with its preimage, which proves it.
- `getLightningBalance()` and `getLightningPayments()` read the wallet. `removeLightning()` deletes an empty, unpublished wallet; with `force` it forgets every wallet the identity holds, whatever they hold.
- `publishLightning()` registers the identity's invoice key with the node, with a proof signed by the DID's key, and adds a `Lightning` service to the DID document, `<public address>/invoice/<DID suffix>`, where anyone can ask for an invoice to pay the identity. `unpublishLightning()` takes both out.
- `zapLightning(recipient, amount, memo)` pays a DID that has published a Lightning service, or a Lightning address (`name@domain`). The node fetches an invoice from the recipient's endpoint and pays it only if it is for exactly the zap's amount and has not expired, and, for a Lightning address, commits to the address's metadata as LUD-06 requires; otherwise the zap fails and nothing is paid.

A name registered with Herald (chapter 5) is a Lightning address: Herald answers LUD-06 requests for `name@domain` with invoices from the Lightning service the name's DID publishes. It also takes Nostr zaps (NIP-57) to the name when the name's DID publishes a Nostr key (chapter 3), its Lightning wallet is on the node, and the node runs the Lightning mediator with an invoice key for Herald. Herald then asks the mediator for an invoice that commits to the sender's zap request, and once it is paid signs the zap receipt with a key of its own and sends it to the relays the request names. Herald watches a zap for payment only until its invoice expires or for 10 minutes, whichever comes first, and keeps the zaps it watches in memory only. A zap paid after that, or after Herald restarts, reaches the wallet but gets no receipt.

```ts
import type { Book } from '../../../../lib/book.js';

// Bob invoices Alice, Alice checks the invoice and pays it, and Bob publishes
// his Lightning endpoint so that anyone can zap his DID.
export default async function lightning({ keymaster, newKeymaster, log }: Book) {
    const alicesWallet = keymaster;
    await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');

    // Each identity gets a wallet on its node's Lightning service. The node
    // holds the funds; the Archon wallet keeps the keys that spend and
    // receive them, which an app never logs or sends anywhere else.
    await alicesWallet.addLightning();
    await bobsWallet.addLightning();

    const invoice = await bobsWallet.createLightningInvoice(500, 'Seeds');

    // An invoice is the payee's claim. Alice's app reads it and checks it
    // against what she expects before asking her to pay.
    const decoded = await alicesWallet.decodeLightningInvoice(invoice.paymentRequest);
    if (decoded.network !== 'bc') {
        throw new Error('Refusing the invoice: not a mainnet invoice');
    }
    if (decoded.amount !== '500 sats') {
        throw new Error(`Refusing the invoice: for ${decoded.amount}, not 500 sats`);
    }
    if (expiresAt(decoded) <= Date.now()) {
        throw new Error('Refusing the invoice: expired');
    }
    log('Pay', decoded.amount, 'for', decoded.description, '?');
    if (!await aliceAgrees(500)) {
        return;
    }
    await alicesWallet.payLightningInvoice(invoice.paymentRequest);

    // Bob checks that his invoice was paid. The status includes the preimage,
    // which proves payment; it is a secret too.
    const { paid } = await bobsWallet.checkLightningPayment(invoice.paymentHash);
    log('Bob was paid:', paid);

    // Publishing adds a Lightning service to Bob's DID document, through
    // which anyone can ask his node for an invoice.
    await bobsWallet.publishLightning();
    // Alice's node asks Bob's endpoint for an invoice, and pays it only if it
    // is for exactly 100 sats and has not expired.
    if (await aliceAgrees(100)) {
        await alicesWallet.zapLightning(bob, 100, 'Thanks for the seeds');
    }
    log('Alice\'s balance:', (await alicesWallet.getLightningBalance()).balance);
}

// When an invoice expires, in milliseconds. An invoice that states no expiry
// expires an hour after it was created (BOLT11), and `expires` is given only
// when the invoice states one.
function expiresAt(decoded: { created?: string, expires?: string }): number {
    if (decoded.expires) {
        return Date.parse(decoded.expires);
    }
    return decoded.created ? Date.parse(decoded.created) + 3600 * 1000 : 0;
}

// In an app, this is where the user confirms the payment.
async function aliceAgrees(amount: number) {
    return amount <= 1000;
}
```

*`payments/lightning.ts`*

This example is not run by the book's tests: the test stack runs no Lightning node. `tests/cashu-regtest/run.sh`, which is not part of CI, runs it against regtest Lightning instead.

## L402

A node's Drawbridge can charge for its API (`ARCHON_DRAWBRIDGE_L402_ENABLED=true`). It then answers a request it charges for with `402 Payment Required`. Reading a DID, an IPFS object or a block (`GET` under `/api/v1/did/`, `/api/v1/ipfs/` and `/api/v1/block/`) is free, and so are `/ready`, `/version`, `/status`, `/capabilities` and the payment routes; creating and updating DIDs, searching, and the rest are charged. A request with the node's admin key is never charged.

The `402` answer names the price, `amountSat`, and the ways it can be paid, `acceptedMethods`:

- **Lightning:** an `invoice` and a `macaroon`, also in the `WWW-Authenticate: L402 macaroon="…", invoice="…"` header. The client pays the invoice, and sends the request again with `Authorization: L402 <macaroon>:<preimage>`. A macaroon bought at the default price is good for the node's default scopes and the request it was bought for, until it expires; one bought for an operation with a price of its own is good for one use. Requests with a macaroon are rate limited per macaroon.
- **Cashu:** a NUT-18 payment request in `cashu`, also in the `X-Cashu` header, payable only at the node's own mint. The client sends the request again with a token for the price in `X-Cashu`. The node redeems the token before it answers, so a token pays for that one request, and one worth less than the price after fees is refused. A node offers Cashu only when its mint is paid by a real Lightning node.

The Keymaster's Gatekeeper client does not pay a `402` itself. An app that pays a node does it around its own requests, as below, and stops at a budget. An `X-DID` header only labels the payment in the node's records; it authenticates nothing.

```ts
import type { Book } from '../../../../lib/book.js';

// Lightning payments not settled yet, by payment hash, with the macaroon each
// one pays for, and the credentials the app has bought and not used: each
// macaroon with the preimage that proves its payment. The node's macaroon for
// a priced request is good for one use, so a credential stays here only until
// a request made with it is answered. A real app keeps these where they
// survive a restart.
const pendingPayments = new Map<string, string>();
const credentials: string[] = [];

// A payment is settled once it has failed, or succeeded with the preimage
// that proves it. The status is optional in the answer, so a payment without
// a preimage that has not failed is still pending.
const pending = (status: { preimage?: string, status?: string }) => !status.preimage && status.status !== 'failed';

// When an invoice expires, in milliseconds. An invoice that states no expiry
// expires an hour after it was created (BOLT11), and `expires` is given only
// when the invoice states one.
function expiresAt(decoded: { created?: string, expires?: string }): number {
    if (decoded.expires) {
        return Date.parse(decoded.expires);
    }
    return decoded.created ? Date.parse(decoded.created) + 3600 * 1000 : 0;
}

// Checks the payments that were still pending, and keeps a credential for
// each that has succeeded since: with its macaroon, the preimage is still a
// credential for the request it paid for. Payments that failed are dropped.
// Returns the Authorization header of every credential the app holds.
export async function settledPayments(wallet: Book['keymaster']): Promise<string[]> {
    for (const [paymentHash, macaroon] of pendingPayments) {
        // A payment that never reached the Lightning wallet is answered with
        // an error; it stays listed, and the others are still checked.
        const status = await wallet.checkLightningPayment(paymentHash).catch(() => undefined);
        if (!status || pending(status)) {
            continue;
        }
        // Kept before the payment leaves the pending list, so that a
        // credential is never lost between the two.
        if (status.preimage) {
            credentials.push(`L402 ${macaroon}:${status.preimage}`);
        }
        pendingPayments.delete(paymentHash);
    }
    return [...credentials];
}

// Alice's app makes a request to a node whose Drawbridge charges for its API,
// and pays the price with Cashu if the node takes it, or with Lightning.
// Alice's wallet has a Lightning wallet and the paid node's mint, added with
// addCashuMint and funded.
export default async function l402({ keymaster, stack, log }: Book) {
    const wallet = keymaster;
    const most = 10;
    const url = `${stack!.drawbridge}/api/v1/query`;
    const request = {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ where: { 'didDocumentData.name': { $in: ['Garden Club'] } } }),
    };

    // A credential bought and not used is tried first, so that a request
    // whose answer was lost is made again without paying again. Once the
    // node answers, the credential is used up: it answers 401 or 402 to a
    // credential it no longer accepts.
    for (const credential of await settledPayments(wallet)) {
        const again = await fetch(url, { ...request, headers: { ...request.headers, authorization: credential } });
        credentials.splice(credentials.indexOf(credential), 1);
        if (again.status !== 401 && again.status !== 402) {
            log('Answer with a credential already bought:', again.status, await again.json());
            return;
        }
    }

    const first = await fetch(url, request);
    if (first.status !== 402) {
        log('No payment needed:', first.status);
        return;
    }
    const challenge = await first.json() as {
        amountSat: number;
        acceptedMethods: string[];
        cashu?: string;
        invoice?: string;
        macaroon?: string;
    };
    log('The node asks for', challenge.amountSat, 'sats by', challenge.acceptedMethods);
    if (challenge.amountSat > most) {
        throw new Error(`The price is more than ${most} sats`);
    }

    let paid: Response;
    const terms = challenge.cashu ? await wallet.decodeCashuRequest(challenge.cashu) : undefined;
    if (terms?.mint) {
        if (terms.amount !== challenge.amountSat) {
            throw new Error('The Cashu request does not match the price');
        }
        // A Cashu token pays for this one request. The node redeems it before
        // it answers. If the request fails, the node may not have redeemed
        // it, so the app takes it back with the operation's ID; reclaiming a
        // token the node did redeem recovers nothing.
        const { token, operationId } = await wallet.payCashuRequest(challenge.cashu!, { max: most });
        try {
            paid = await fetch(url, { ...request, headers: { ...request.headers, 'x-cashu': token } });
        }
        catch (error) {
            await wallet.reclaimCashu(operationId).catch(() => undefined);
            throw error;
        }
        if (paid.status === 402) {
            await wallet.reclaimCashu(operationId).catch(() => undefined);
        }
    }
    else if (challenge.invoice) {
        // The invoice must be for the price, and the price within what Alice
        // allows, before anything is paid.
        const decoded = await wallet.decodeLightningInvoice(challenge.invoice);
        if (decoded.network !== 'bc' || decoded.amount !== `${challenge.amountSat} sats`) {
            throw new Error('The invoice does not match the price');
        }
        if (expiresAt(decoded) <= Date.now()) {
            throw new Error('The invoice has expired');
        }
        // A payment can stay pending while it finds a route, and a pending
        // payment can still succeed, so the app checks until it settles. It
        // keeps the macaroon with the payment hash before paying, so that a
        // payment still pending when it stops checking, or one whose call
        // to pay never returned, can be used later.
        if (!decoded.payment_hash || !challenge.macaroon) {
            throw new Error('The node sent no payment hash or macaroon');
        }
        const paymentHash = decoded.payment_hash;
        pendingPayments.set(paymentHash, challenge.macaroon);
        await wallet.payLightningInvoice(challenge.invoice);
        let status = await wallet.checkLightningPayment(paymentHash);
        for (let check = 1; check < 30 && pending(status); check++) {
            await new Promise(resolve => setTimeout(resolve, 2000));
            status = await wallet.checkLightningPayment(paymentHash);
        }
        if (pending(status)) {
            throw new Error('The payment is still pending; settledPayments checks it again later');
        }
        if (!status.preimage) {
            pendingPayments.delete(paymentHash);
            throw new Error('The payment failed');
        }
        // The macaroon and the preimage together are the credential. The app
        // keeps them before making the request, so a request that gets no
        // answer is made again without paying again, and drops them once it
        // is answered. It never logs them.
        const credential = `L402 ${challenge.macaroon}:${status.preimage}`;
        credentials.push(credential);
        pendingPayments.delete(paymentHash);
        paid = await fetch(url, { ...request, headers: { ...request.headers, authorization: credential } });
        credentials.splice(credentials.indexOf(credential), 1);
    }
    else {
        throw new Error('The node asks for Cashu from a mint this wallet does not use, and offers no invoice');
    }
    log('Answer:', paid.status, await paid.json());
}
```

*`payments/l402.ts`*

This example is not run by the book's tests: the test stack's Drawbridge does not charge for its API. `tests/cashu-regtest/run.sh`, which is not part of CI, runs it against a regtest node whose Drawbridge does, paying once by Lightning and once with Cashu.

The app keeps a Lightning credential, the macaroon with the preimage, before it sends the request, so a request that fails is sent again with it instead of paying again. It keeps the `operationId` of a Cashu payment, and if the request fails or the node refuses the token, takes the token back with `reclaimCashu`; a token the node did redeem gives nothing back.

An app charges for its own API the same way, with its own identity's wallet: for Lightning, it creates an invoice with `createLightningInvoice`, ties it to the request, and serves the request once `checkLightningPayment` says it was paid. For Cashu, it hands out a NUT-18 payment request for a mint it trusts (`PaymentRequest` from `@cashu/cashu-ts`), takes a token with the request, and redeems it with `receiveCashu` before serving it, comparing what `receiveCashu` reports received with the price. Chapter 13's paid API does this.

## Cashu

A Cashu mint issues ecash: tokens worth sats, paid for over Lightning and redeemable at the same mint. The mint signs them blindly, so it cannot tell which token it issued to whom when they come back. A token is a bearer instrument: whoever holds it can redeem it, once.

Holding ecash means trusting its mint. The mint holds the sats behind every token, and it can refuse to redeem them or go away. A node's own mint is run by the node's operator. Keymaster refuses a mint that does not support NUT-07, NUT-08 and NUT-09, and does not spend at a mint whose fees are above one sat per input, or whose fee reserve for paying an invoice is above 5% or 10 sats, whichever is more.

### Mints

- `addCashu()` adds the node's own mint, which Drawbridge serves at `<public address>/cashu`. Keymaster reaches it through the node, as for every other node request.
- `addCashuMint(url)` adds another mint by its address. Keymaster reaches it only over HTTPS to a public address.
- `listCashuMints()` lists the identity's mints. `removeCashuMint(url)` removes one mint, and `removeCashu()` removes every mint from the identity. Both refuse to discard ecash or open operations unless `force` is given, and with `force`, `removeCashu()` discards the ecash at every mint.

Keymaster never contacts a mint the identity has not added: it refuses a token from any other mint before making a request.

### Holding ecash

- `createCashuMintQuote(amount)` asks the mint for an invoice for `amount` sats and checks that it is for that amount. The user pays the invoice from any Lightning wallet. The quote's ID can claim the ecash unless the mint supports NUT-20, in which case Keymaster locks the quote with a key of its own; treat it as a secret in either case.
- `claimCashuMintQuote(quote)` takes the ecash once the invoice is paid, and fails with `Cashu quote not paid` until then.
- `sendCashu(amount)` returns a token, its fee and an `operationId`. Until the token is redeemed, `reclaimCashu(operationId)` takes it back, and `listCashuSends()` lists what is waiting.
- `receiveCashu(token)` redeems a token at its mint and reports the amount received, after the mint's fee and any part already spent.
- `meltCashu(invoice)` pays a Lightning invoice from ecash.
- `getCashuBalance()` reports what is `spendable`, what is `inFlight` in an operation the mint has not finished, and what is `outstanding`: sent and not yet seen redeemed. The wallet learns that a token was redeemed at its next operation at that mint, or from `checkCashu()`, which settles every open operation.
- `restoreCashu()` finds ecash again from the wallet's seed. Ecash is derived from the seed (NUT-13), and the mint answers which of it exists and is unspent (NUT-09), so a wallet recovered from its recovery phrase restores its ecash. That includes a token sent and not yet redeemed.

### Payment requests

A NUT-18 payment request (`creqA…`, or `creqB…`) names an amount and the mints it accepts. `decodeCashuRequest(request)` reports the amount, the mints, and which of them the identity holds, without paying. `payCashuRequest(request, { max })` sends a token for the amount from that mint and returns it for the app to hand over; it refuses a request for more than `max`.

```ts
import { PaymentRequest } from '@cashu/cashu-ts';
import type Keymaster from '@didcid/keymaster';
import type { Book } from '../../../../lib/book.js';

// Alice buys ecash from her node's mint, gives some to Bob, pays Bob's
// payment request, and recovers her ecash from her recovery phrase.
export default async function cashu({ keymaster, newKeymaster, log }: Book) {
    const alicesWallet = keymaster;
    await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    await bobsWallet.createId('Bob');

    // Each wallet joins the mint its node runs. The mint is listed under the
    // node's public address.
    const mint = await alicesWallet.addCashu();
    await bobsWallet.addCashu();
    log('Mint:', mint.url, mint.isNodeMint ? '(the node\'s own)' : '');

    // Minting: the mint gives a Lightning invoice, and once it is paid the
    // wallet claims ecash for it. Keymaster has already checked that the
    // invoice is for the amount asked; the app shows it to the user, who pays
    // it from a Lightning wallet. This test node's mint pays its own invoices.
    const quote = await alicesWallet.createCashuMintQuote(100);
    log('Invoice for:', (await alicesWallet.decodeLightningInvoice(quote.request)).amount);
    const claimed = await claimWhenPaid(alicesWallet, quote.quote);
    log('Claimed:', claimed.amount);

    // A token is a bearer instrument: whoever holds it can redeem it. Send it
    // privately and never log it.
    const sent = await alicesWallet.sendCashu(30);
    log('Sent:', sent.amount, 'fee:', sent.fee);
    log('Alice:', await balance(alicesWallet));
    const received = await bobsWallet.receiveCashu(sent.token);
    log('Bob received:', received.amount);
    try {
        await bobsWallet.receiveCashu(sent.token);
    }
    catch (error) {
        log('Redeeming it again:', (error as Error).message);
    }

    // A payment request (NUT-18) names an amount and the mints it accepts.
    // Bob's app makes one; Alice's reads it, asks her, and pays at most what
    // she agreed to.
    const request = new PaymentRequest(undefined, undefined, 20, 'sat', [mint.url], 'Seeds', true).toEncodedCreqA();
    const terms = await alicesWallet.decodeCashuRequest(request);
    log('The request asks for:', terms);
    if (await aliceAgrees(terms.amount)) {
        const paid = await alicesWallet.payCashuRequest(request, { max: terms.amount });
        log('Bob received:', (await bobsWallet.receiveCashu(paid.token)).amount);
    }
    log('Alice:', await balance(alicesWallet));

    // Ecash is derived from the wallet's seed, so a wallet that lost its
    // record of it finds it again at the mint.
    await alicesWallet.removeCashu(true);
    await alicesWallet.addCashu();
    log('After losing it:', await balance(alicesWallet));
    log('Restored:', (await alicesWallet.restoreCashu()).amount);
    log('Alice:', await balance(alicesWallet));
}

// The mint answers that a quote is not paid until the invoice is settled.
async function claimWhenPaid(wallet: Keymaster, quote: string) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await wallet.claimCashuMintQuote(quote);
        }
        catch (error) {
            if (!(error as Error).message.startsWith('Cashu quote not paid') || attempt >= 30) {
                throw error;
            }
            await new Promise(resolve => setTimeout(resolve, 2000));
        }
    }
}

async function balance(wallet: Keymaster) {
    const { spendable, outstanding } = await wallet.getCashuBalance();
    return { spendable, outstanding };
}

// In an app, this is where the user confirms the payment.
async function aliceAgrees(amount: number) {
    return amount <= 25;
}
```

*`payments/cashu.ts`*

Output:

```text
Mint: https://mint.invalid/cashu (the node's own)
Invoice for: 100 sats
Claimed: 100
Sent: 30 fee: 0
Alice: {
  "spendable": 70,
  "outstanding": 30
}
Bob received: 30
Redeeming it again: Cashu token already spent
The request asks for: {
  "amount": 20,
  "mints": [
    "https://mint.invalid/cashu"
  ],
  "mint": "https://mint.invalid/cashu"
}
Bob received: 20
Alice: {
  "spendable": 50,
  "outstanding": 20
}
After losing it: {
  "spendable": 0,
  "outstanding": 0
}
Restored: 50
Alice: {
  "spendable": 50,
  "outstanding": 0
}
```

In Python, where Keymaster reads payment requests and does not make them, Bob's app encodes the request itself, as CBOR in `creqA` form:

```py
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
```

*`payments/cashu.py`*

Output:

```text
Mint: https://mint.invalid/cashu (the node's own)
Invoice for: 100 sats
Claimed: 100
Sent: 30 fee: 0
Alice: {
  "spendable": 70,
  "outstanding": 30
}
Bob received: 30
Redeeming it again: Cashu token already spent
The request asks for: {
  "amount": 20,
  "mints": [
    "https://mint.invalid/cashu"
  ],
  "mint": "https://mint.invalid/cashu"
}
Bob received: 20
Alice: {
  "spendable": 50,
  "outstanding": 20
}
After losing it: {
  "spendable": 0,
  "outstanding": 0
}
Restored: 50
Alice: {
  "spendable": 50,
  "outstanding": 0
}
```

### Paying a DID

`sendCashuTo(recipient, amount, { memo, locktime })` sends ecash that only the recipient can redeem. The token is locked (NUT-11) to the key in the recipient's confirmed DID document, and the sender can take it back with `reclaimCashu` once the locktime has passed: three days unless given, at most seven, which is how long a relay keeps a message. The token goes to the recipient's DIDComm mailbox in a message, so the recipient must have published a DIDComm endpoint (chapter 8), and the mint must support NUT-11. If the message cannot be delivered, the result says so in `delivered` and `error`, and `checkCashu()` sends it again.

The recipient's `listCashuMessages()` lists the payments in the mailbox, with the sender when the message is authenticated, and whether this identity can redeem each; `receiveCashuMessages()` redeems them. A token message stays in the mailbox until it is redeemed, so `receiveDidComm` leaves it there for these.

```ts
import type Keymaster from '@didcid/keymaster';
import type { Book } from '../../../../lib/book.js';

// Alice pays Bob by his DID: ecash locked to Bob's key, delivered to his
// DIDComm mailbox.
export default async function cashuToDid({ keymaster, newKeymaster, log }: Book) {
    const alicesWallet = keymaster;
    const alice = await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');
    const carolsWallet = await newKeymaster();
    await carolsWallet.createId('Carol');

    // The recipient needs a DIDComm endpoint, and both need the mint.
    for (const wallet of [alicesWallet, bobsWallet, carolsWallet]) {
        await wallet.publishDidComm();
        await wallet.addCashu();
    }
    await fund(alicesWallet, 50);

    // The token is locked to the key in Bob's DID document, with Alice's key
    // able to take it back after the locktime (three days unless given).
    const sent = await alicesWallet.sendCashuTo(bob, 20, { memo: 'For the seeds' });
    log('Sent:', sent.amount, 'to Bob:', sent.recipient === bob, 'delivered:', sent.delivered);

    // Anyone who copies the token cannot redeem it without Bob's key.
    try {
        await carolsWallet.receiveCashu(sent.token);
    }
    catch (error) {
        log('Carol:', (error as Error).message);
    }

    // Bob's wallet lists the payments waiting in his mailbox, then redeems
    // them. A token message stays in the mailbox until it is redeemed.
    for (const message of await bobsWallet.listCashuMessages()) {
        log('Waiting:', message.amount, message.memo, 'from Alice:', message.sender === alice, 'redeemable:', message.redeemable);
    }
    const accepted = await bobsWallet.receiveCashuMessages();
    log('Redeemed:', accepted.redeemed.map(item => item.amount), 'failed:', accepted.failed.length);
    log('Waiting now:', (await bobsWallet.listCashuMessages()).length);
    log('Bob:', (await bobsWallet.getCashuBalance()).spendable);

    // Alice's wallet learns that the token was redeemed when it checks.
    await alicesWallet.checkCashu();
    const { spendable, outstanding } = await alicesWallet.getCashuBalance();
    log('Alice:', { spendable, outstanding });
}

async function fund(wallet: Keymaster, amount: number) {
    const quote = await wallet.createCashuMintQuote(amount);
    for (let attempt = 1; ; attempt++) {
        try {
            return await wallet.claimCashuMintQuote(quote.quote);
        }
        catch (error) {
            if (!(error as Error).message.startsWith('Cashu quote not paid') || attempt >= 30) {
                throw error;
            }
            await new Promise(resolve => setTimeout(resolve, 2000));
        }
    }
}
```

*`payments/cashu-to-did.ts`*

Output:

```text
Sent: 20 to Bob: true delivered: true
Carol: Cashu token locked: locked until <time 1>, and to a key this identity does not hold
Waiting: 20 For the seeds from Alice: true redeemable: true
Redeemed: [
  20
] failed: 0
Waiting now: 0
Bob: 20
Alice: {
  "spendable": 30,
  "outstanding": 0
}
```

## Secrets and money in an app

- Never log or send anywhere a Cashu token, a mint quote's ID, a Lightning admin or invoice key, a preimage, or an L402 macaroon. Each of them is money, or proof of payment, for whoever holds it.
- Ask the user before paying, and show what is paid: the amount and description of an invoice, the amount of a payment request. Check an invoice's amount, network and expiry before paying it, and give `payCashuRequest` a `max`.
- Expect payments to fail and to take time: an invoice can expire, a mint can be unreachable, and a message can wait in a mailbox. `checkCashu()` settles what was left open.

*Memeplex edition (v0.17.0): [did:cid:bagaaierac45jrwtlqrqkmqgodrfn5k7ypajfgjziqjtq5s2tqhnlobrmmhqa](https://4tress.org/memepool/p/did:cid:bagaaierac45jrwtlqrqkmqgodrfn5k7ypajfgjziqjtq5s2tqhnlobrmmhqa)*
