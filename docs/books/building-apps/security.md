# 14. Security

*The examples in this book were checked against Archon 0.18.0.*

**At the end of this chapter** you know what an app on Archon should assume about the people who use it and the data it reads, and you have a list of what an app must get right, each with the chapter that explains it.

**It needs** chapters 1 to 10. It collects what they say about security in one place and adds no new calls.

**Examples:** `claims.ts`, run in-process, in `examples/security/`. `claims.py` is `claims.ts` in Python, run against a node.

## What anyone can do

A node accepts any operation that is signed correctly, from anyone who can reach it, within the node's rate limits and prices. So an app assumes that anyone can:

- **Create DIDs and write anything on them.** Any name, any public data, any address in a `Site` entry (chapter 3), any `proof.created` time. All of it is that DID's claim about itself.
- **Name anything.** Anyone can create an asset that names any DID: a group that lists it, a notice or a dmail to it (chapter 8), a reply, a tag or a continuation of a publication (chapter 10). Being named in someone else's asset says nothing about the DID named.
- **Answer any challenge they see.** A challenge is a public DID, and `verifyResponse` reports who answered it, not who it was meant for (chapter 5).
- **Transfer an asset to anyone.** The new controller signed nothing, and the old one may have changed the asset's contents first.
- **Repeat what they have seen.** A response DID, a credential DID, a Cashu token, a link or a request can be sent again by anyone who saw it.
- **Read everything public.** Every DID's document and data, every version of it, every file stored on a node, and the DIDs, versions and sizes of encrypted assets (chapter 7).

What nobody can do without the keys:

- sign as another DID, or change a DID they do not control;
- read an asset encrypted to others;
- put an operation in an earlier block than the one that anchored it. A signed time is a claim, but a block on a chain registry is not, which is why Memeplex counts only anchored positions (chapter 10).

A DID's controller can still sign two competing updates. Nodes choose between them by rules they all apply, and the answer can change when a node learns of one later: confirmed is not final (chapter 1).

The example shows three of these. Mallory writes Alice's name on her own DID, lists Alice in a group of hers, and answers an app's challenge and transfers the response to Alice. None of it is Alice's doing, and none of it makes Alice the one who answered.

```ts
import type { Book } from '../../../../lib/book.js';

// What anyone can write to a node, and what it does and does not prove.
export default async function claims({ keymaster, newKeymaster, log }: Book) {
    await keymaster.createId('Example app');

    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');

    const mallorysWallet = await newKeymaster();
    const mallory = await mallorysWallet.createId('Mallory');

    // Mallory writes Alice's name on her own DID. Anyone can write anything
    // on a DID they control, so the name is Mallory's claim about herself.
    await mallorysWallet.mergeData(mallory, { name: 'Alice' });
    const data = (await keymaster.resolveDID(mallory)).didDocumentData as { name?: string };
    log('Name on the DID:', data.name, '| DID is Alice:', mallory === alice);

    // Mallory lists Alice in a group of hers. A group is its owner's list:
    // Alice agreed to nothing.
    const group = await mallorysWallet.createGroup('Friends of Mallory');
    await mallorysWallet.addGroupMember(group, alice);
    log('Alice is in the group:', await keymaster.testGroup(group, alice));

    // Mallory answers the app's challenge and transfers her response to
    // Alice, so that Alice now controls it.
    const challenge = await keymaster.createChallenge();
    const response = await mallorysWallet.createResponse(challenge);
    await mallorysWallet.transferAsset(response, alice);
    log('Response controlled by Alice:', (await keymaster.resolveDID(response)).didDocument?.controller === alice);

    // Controlling an asset says nothing about who made it. The response is no
    // longer at its first version, so it has no responder and does not match.
    const verified = await keymaster.verifyResponse(response);
    log('Match:', verified.match, '| Responder:', verified.responder ?? 'none');
}
```

*`security/claims.ts`*

Output:

```text
Name on the DID: Alice | DID is Alice: false
Alice is in the group: true
Response controlled by Alice: true
Match: false | Responder: none
```

In Python:

```py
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
```

*`security/claims.py`*

Output:

```text
Name on the DID: Alice | DID is Alice: false
Alice is in the group: true
Response controlled by Alice: true
Match: false | Responder: none
```

## What an app must get right

### Who the user is

- **Take the user from a session, never from the request.** Sign-in ends in a session token in an `HttpOnly` cookie, served over HTTPS with `secure`, that expires. Every later request finds its user by that token. A DID in a request body, a query or a header such as `X-DID` authenticates nothing (chapters 5 and 9).
- **Bind each challenge to the browser that asked for it, use it once, and let it expire.** Refuse a challenge that two identities answered, sign in only the identity the user confirms, and give the challenge a `description` and a short `validUntil`, which Keymaster enforces, because a challenge relayed to a user can still be answered by them for someone else (chapter 5).
- **Take the author of an asset from its first version, not from its controller.** `verifyResponse` reports a responder only for a response still at its first version, for the reason the example shows. Apply the same rule to any asset: the controller now may be whoever it was transferred to (chapters 1 and 5).
- **Never hold users' keys.** Ask the user's wallet, or act under a credential or a grant the user gave (chapters 1, 10 and 11).

### What a claim proves

- **Treat names, addresses and sites as claims until something else confirms them.** Show a DID's `name` as text beside the DID. An address `name@domain` belongs to a DID only when the domain says so, which `checkAddress` asks (chapter 5). A `Site` entry belongs to a DID only when the site says so (chapter 3).
- **Check credentials beyond what `verifyResponse` checks.** It checks the issuer's signature, revocation, that the credential has not changed, the DID it was presented under, and that the credential was issued to the responder, and it assigns credentials to requests by schema and by the `issuers` the challenge lists. It does not check `validFrom`, `validUntil` or the claims against the schema; an app that relies on them reads them from `vps` (chapter 6). Without `issuers`, a credential of the schema from any issuer meets the request, including one Mallory issued herself.
- **Read a timestamp from the block, not the signature.** Only an anchored version has a time nobody can move earlier (chapters 1 and 10).

### The identity an app acts as

- **Name the app's identity in every call that takes one.** A Keymaster service has one current identity for every caller. An app on a shared service passes `controller` when it creates an asset and `identity` when it acts on one, and never calls `setCurrentId`, because another caller can change the current identity between two of its calls. Calls that take no identity, such as `removeVaultMember` and `rotateVaultKey`, act as the current one, so an app that uses them runs on a wallet of its own (chapters 2, 6, 12 and 13).

### Money

- **Claim a payment once, before anything else can run.** A Cashu token is redeemed with `receiveCashu`, which the mint refuses a second time, and the amount received is compared with the price. Any record of a payment, such as what the app owes a caller, is updated before the code waits on anything, so two concurrent requests cannot both use it (chapters 9 and 13).
- **Never answer without payment, and never take payment without an answer.** When the answer fails after the payment was taken, record what the app owes and give it at the next request (chapter 13).
- **Check an invoice before paying it.** `payLightningInvoice` pays whatever invoice it is given. Decode it and check its amount, network and expiry, give `payCashuRequest` a `max`, and ask the user first (chapter 9).
- **Never log or send a token, a quote ID, a wallet key, a preimage or a macaroon.** Each is money or proof of payment for whoever holds it (chapter 9).

### Changes that take several steps

- **Order the steps that withdraw access, and finish them after a failure.** Several Keymaster calls cannot be made one atomic change, so a failure part way leaves some done and some not. Expelling a member removes them from the vault and rotates its key first, then takes them off the list and revokes their credential (chapter 13). If a step fails, the expulsion is not finished: until the rotation succeeds the former member can read anything added to the vault, so an app shares nothing more and runs the expulsion again until it completes. The community's `expel` can be called again for this, because it forgets the member's credential only at the end, and removing someone who is already removed changes nothing.
- **Take turns on anything that is read, changed and written back.** A vault, a group or a document is read and a new version written on top of the latest; two concurrent changes for one user or one asset can write over each other. Queue them (chapter 13).
- **Rotate a vault's key after removing a member.** `removeVaultMember` leaves the old key in earlier versions of the vault, so a former member can read items added later until `rotateVaultKey` runs (chapter 7).

### Content from others

- **Never serve stored bytes as a page of your own origin.** Anyone can store bytes on a node. An app that serves them from its own site never takes the content type from the caller, and sends `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox; default-src 'none'` with them, as the node's own routes do (`STORED_BYTES_HEADERS` in `@didcid/common/utils`). Otherwise a stored HTML file runs as a page of the app, with its cookies.
- **Render text from others without HTML.** Text users write, such as a Markdown post, is rendered to elements, never as HTML; links to other sites are followed only to `https:`, and a link to a DID only within the app, as Memepool opens a mention's author page; and remote images are not loaded, because loading one tells its host who is reading. Memepool's renderer does this (`apps/memepool/src/Markdown.tsx`).
- **Let the node limit what it reads.** `getText(cid, limit)` and `getData(cid, limit)` ask the node to stop reading at a lower limit than its own, and it refuses content larger than that, so content named by someone else cannot make the app read more than it wants (chapter 4).

### Agents

- **Keep secrets out of an agent's reach.** An agent has its own identity and wallet, holds no user's keys, pays only from what its user is willing to let it spend, and has each payment and each tool that reveals a secret approved by its host. `ARCHON_MCP_READ_ONLY` leaves out the tools that change something, sign as the user or return key material, and keeps the ones that read what the agent's identities can read (chapter 11).

*Memeplex edition (v0.17.0): [did:cid:bagaaieraolq4p274lnxgobaegiagx3vubeo4n3qqdoc6xzd6oxsf3lwvkzna](https://4tress.org/memepool/p/did:cid:bagaaieraolq4p274lnxgobaegiagx3vubeo4n3qqdoc6xzd6oxsf3lwvkzna)*
