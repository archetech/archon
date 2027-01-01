# Payments: Lightning, L402 and Cashu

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

<!-- example: payments/lightning.ts -->

## L402

A node's Drawbridge can charge for its API (`ARCHON_DRAWBRIDGE_L402_ENABLED=true`). It then answers a request it charges for with `402 Payment Required`. Reading a DID, an IPFS object or a block (`GET` under `/api/v1/did/`, `/api/v1/ipfs/` and `/api/v1/block/`) is free, and so are `/ready`, `/version`, `/status`, `/capabilities` and the payment routes; creating and updating DIDs, searching, and the rest are charged. A request with the node's admin key is never charged.

The `402` answer names the price, `amountSat`, and the ways it can be paid, `acceptedMethods`:

- **Lightning:** an `invoice` and a `macaroon`, also in the `WWW-Authenticate: L402 macaroon="…", invoice="…"` header. The client pays the invoice, and sends the request again with `Authorization: L402 <macaroon>:<preimage>`. A macaroon bought at the default price is good for the node's default scopes and the request it was bought for, until it expires; one bought for an operation with a price of its own is good for one use. Requests with a macaroon are rate limited per macaroon.
- **Cashu:** a NUT-18 payment request in `cashu`, also in the `X-Cashu` header, payable only at the node's own mint. The client sends the request again with a token for the price in `X-Cashu`. The node redeems the token before it answers, so a token pays for that one request, and one worth less than the price after fees is refused. A node offers Cashu only when its mint is paid by a real Lightning node.

The Keymaster's Gatekeeper client does not pay a `402` itself. An app that pays a node does it around its own requests, as below, and stops at a budget. An `X-DID` header only labels the payment in the node's records; it authenticates nothing.

<!-- example: payments/l402.ts -->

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

<!-- example: payments/cashu.ts -->

In Python, where Keymaster reads payment requests and does not make them, Bob's app encodes the request itself, as CBOR in `creqA` form:

<!-- example: payments/cashu.py -->

### Paying a DID

`sendCashuTo(recipient, amount, { memo, locktime })` sends ecash that only the recipient can redeem. The token is locked (NUT-11) to the key in the recipient's confirmed DID document, and the sender can take it back with `reclaimCashu` once the locktime has passed: three days unless given, at most seven, which is how long a relay keeps a message. The token goes to the recipient's DIDComm mailbox in a message, so the recipient must have published a DIDComm endpoint (chapter 8), and the mint must support NUT-11. If the message cannot be delivered, the result says so in `delivered` and `error`, and `checkCashu()` sends it again.

The recipient's `listCashuMessages()` lists the payments in the mailbox, with the sender when the message is authenticated, and whether this identity can redeem each; `receiveCashuMessages()` redeems them. A token message stays in the mailbox until it is redeemed, so `receiveDidComm` leaves it there for these.

<!-- example: payments/cashu-to-did.ts -->

## Secrets and money in an app

- Never log or send anywhere a Cashu token, a mint quote's ID, a Lightning admin or invoice key, a preimage, or an L402 macaroon. Each of them is money, or proof of payment, for whoever holds it.
- Ask the user before paying, and show what is paid: the amount and description of an invoice, the amount of a payment request. Check an invoice's amount, network and expiry before paying it, and give `payCashuRequest` a `max`.
- Expect payments to fail and to take time: an invoice can expire, a mint can be unreachable, and a message can wait in a mailbox. `checkCashu()` settles what was left open.
