# 8. Messaging: dmail and DIDComm

*The examples in this book were checked against Archon 0.18.0.*

**At the end of this chapter** you can send private messages between identities: dmail, which is stored on the node, and DIDComm, which is delivered through a relay and reaches software outside Archon. You will know what each keeps private and what it leaves public.

**It needs** chapters 3 and 7: a dmail is a vault. The DIDComm example needs a node that runs the DIDComm relay behind its Drawbridge.

**Examples:** `dmail.ts`, run in-process, and `didcomm.ts`, run against a node, in `examples/messaging/`. `dmail.py` is `dmail.ts` in Python, run against a node.

## Dmail

A dmail is a vault (chapter 7) whose members are its recipients and which holds the message as the item `dmail`, `{ to, cc, subject, body, reference }`, and any attachments as further items. Recipients are identities, named by DID or by a name in the sender's wallet; a group cannot be one. `reference` is optional and names the dmail that a reply answers.

- `createDmail(message)` creates the vault, adds each recipient in `to` and `cc` as a member, stores the message, and files it in the sender's wallet as `draft`. It returns the dmail's DID.
- `addDmailAttachment(did, name, bytes)`, `removeDmailAttachment(did, name)`, `listDmailAttachments(did)` and `getDmailAttachment(did, name)` manage attachments. The name `dmail` is reserved for the message.
- `updateDmail(did, message)` replaces the message, and adds any new recipients. A dmail is a vault the sender controls, so the sender can still change it after sending it; a recipient reads its latest version.
- `sendDmail(did)` creates a notice for the recipients and files the dmail as `sent`.
- `listDmail()` returns every dmail filed in the current identity's wallet, each with its message, sender, date, tags and attachments. The sender is the identity that created the dmail, and only while that identity has controlled every version of it: the owner of an asset can transfer it to any identity without that identity's consent, so the current controller need not have written it. A dmail whose controller has ever been anyone other than its creator is not listed. `getDmailMessage(did)` reads one message.
- `fileDmail(did, tags)` replaces the dmail's tags in the wallet; Keymaster uses `draft`, `sent`, `inbox`, `unread`, `archived` and `deleted`, and an app can add its own. `removeDmail(did)` takes it out of the wallet and leaves the vault on the node.

### Notices

A notice is a public asset `{ notice: { to, dids } }` that tells identities to look at some DIDs. `sendDmail` creates one on `hyperswarm` naming the recipients and the dmail, valid for seven days. Polls, ballots and credentials are sent with notices too (chapters 6 and 7).

A recipient's wallet finds notices with `refreshNotices()`, which searches its node for notices that name the current identity, imports what each names, and drops notices that have expired or been removed. A dmail is filed in the recipient's wallet as `inbox` and `unread`. The wallet does nothing until the app calls `refreshNotices()`, so an app calls it when it starts and from time to time.

A notice reaches the recipient only if the recipient's node has it. A notice on `hyperswarm` is shared between nodes on a best-effort basis, so it can arrive late or not at all, and it expires after seven days. Nothing tells the sender whether a recipient has found or read a dmail.

### What stays private

- The subject, body, attachments, and the list of recipients are encrypted to the vault's key, which only the sender and the recipients hold. Every recipient sees every other recipient, `cc` included; there is no blind copy.
- What is public: the dmail's DID and its controller, which for a dmail `listDmail` shows is its sender; when each version was made; how many identities hold the key; the notice, which names the recipients and the dmail. So anyone who can read the node can see who wrote to whom, and when.

```ts
import type { Book } from '../../../../lib/book.js';

// Alice sends Bob a dmail, Bob finds it through his notices, reads it and
// replies.
export default async function dmail({ keymaster, newKeymaster, log }: Book) {
    const alicesWallet = keymaster;
    await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');
    const carolsWallet = await newKeymaster();
    await carolsWallet.createId('Carol');

    // A dmail is a vault whose members are its recipients. It starts as a
    // draft in the sender's wallet.
    const message = await alicesWallet.createDmail({
        to: [bob],
        subject: 'Seed swap',
        body: 'Are you bringing the tomato seeds on Saturday?',
    });
    await alicesWallet.addDmailAttachment(message, 'list.txt', Buffer.from('tomatoes, beans, kale'));
    log('Alice files it as:', (await alicesWallet.listDmail())[message].tags);

    // Sending creates a notice: a public asset that names the recipients and
    // the dmail, so their wallets can find it.
    const notice = await alicesWallet.sendDmail(message);
    log('Alice files it as:', (await alicesWallet.listDmail())[message].tags);
    log('Anyone can read the notice:', await carolsWallet.resolveAsset(notice!));

    // Bob's wallet looks for notices addressed to him and files what they name.
    await bobsWallet.refreshNotices();
    const inbox = await bobsWallet.listDmail();
    const received = inbox[message];
    log('Bob files it as:', received.tags);
    log('From Alice:', received.sender === (await alicesWallet.resolveDID('Alice')).didDocument!.id);
    log('Bob reads:', received.message.subject, '-', received.message.body);
    log('Attachment:', (await bobsWallet.getDmailAttachment(message, 'list.txt'))!.toString());

    // Only the sender and the recipients can read the message itself.
    try {
        await carolsWallet.getDmailMessage(message);
        log('Carol reads it');
    }
    catch (error) {
        log('Carol cannot read it:', (error as Error).message);
    }

    // Bob marks it read and replies; the reply names the message it answers.
    await bobsWallet.fileDmail(message, ['inbox']);
    const reply = await bobsWallet.createDmail({
        to: [(await alicesWallet.resolveDID('Alice')).didDocument!.id!],
        subject: 'Re: Seed swap',
        body: 'Yes, two packets.',
        reference: message,
    });
    await bobsWallet.sendDmail(reply);

    await alicesWallet.refreshNotices();
    const answer = (await alicesWallet.listDmail())[reply];
    log('Alice files the reply as:', answer.tags);
    log('It answers her message:', answer.message.reference === message);
}
```

*`messaging/dmail.ts`*

Output:

```text
Alice files it as: [
  "draft"
]
Alice files it as: [
  "sent"
]
Anyone can read the notice: {
  "notice": {
    "to": [
      "did:cid:…1"
    ],
    "dids": [
      "did:cid:…2"
    ]
  }
}
Bob files it as: [
  "inbox",
  "unread"
]
From Alice: true
Bob reads: Seed swap - Are you bringing the tomato seeds on Saturday?
Attachment: tomatoes, beans, kale
Carol cannot read it: Keymaster: No access to vault
Alice files the reply as: [
  "inbox",
  "unread"
]
It answers her message: true
```

In Python:

```py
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
```

*`messaging/dmail.py`*

Output:

```text
Alice files it as: [
  "draft"
]
Alice files it as: [
  "sent"
]
Anyone can read the notice: {
  "notice": {
    "to": [
      "did:cid:…1"
    ],
    "dids": [
      "did:cid:…2"
    ]
  }
}
Bob files it as: [
  "inbox",
  "unread"
]
From Alice: true
Bob reads: Seed swap - Are you bringing the tomato seeds on Saturday?
Attachment: tomatoes, beans, kale
Carol cannot read it: No access to vault
Alice files the reply as: [
  "inbox",
  "unread"
]
It answers her message: true
```

## DIDComm

DIDComm Messaging v2 is a standard envelope for messages between DIDs. A message is a JSON object with a `type` and a `body`; Keymaster encrypts it to the recipient's key agreement key and, by default, authenticates it as the sender (authcrypt). An identity that publishes a DIDComm endpoint can exchange messages with any DIDComm v2 software that can resolve its DID, and an Archon identity can send to any DID whose document has a key agreement key and a DIDComm endpoint: a `did:key`, `did:peer:2` or `did:peer:4`, whose documents Keymaster builds from the DID itself, or a DID its node can resolve.

### Publishing an endpoint

`publishDidComm(endpoint?)` adds a key agreement key (X25519, derived from the wallet's seed) to the current identity's DID document and, if there is an endpoint, a `DIDCommMessaging` service. With no endpoint given, Keymaster asks the node's Drawbridge for its relay's public address; a node that has none gets only the key. `unpublishDidComm()` takes both out.

### The relay

A node's DIDComm relay keeps a mailbox for each DID. Anyone can deposit an envelope; the relay files it under the recipients named in the envelope. Only the DID's controller can read or empty its mailbox: Keymaster signs a one-time challenge from the relay with the identity's key.

- `sendDidComm(message, to)` packs the message and hands the envelope to the sender's node, which deposits it in its own relay when the recipient's endpoint is that relay, and otherwise delivers it to the recipient's endpoint, through Tor for an `.onion` address. It returns the IDs the relay gave the stored message. Delivery to another node can fail, and a successful deposit says nothing about whether the recipient has read it.
- `receiveDidComm()` fetches the current identity's mailbox from its own node's relay, unpacks each envelope, and removes what it could unpack. With `{ ack: false }` it leaves them, and `ackDidComm(ids)` removes them later, once the app has stored them. A message that carries a Cashu token is always left, since it may be the only copy of the ecash, until `ackDidComm` is called for it. Envelopes it cannot unpack are left in the mailbox. A relay keeps a message for seven days unless its operator sets another time, and limits how much a mailbox holds.
- `packDidComm(message, to)` and `unpackDidComm(envelope)` do the encryption without a relay, for an app that carries envelopes some other way. `{ anoncrypt: true }` leaves the sender out of the envelope, and `{ sign: true }` adds a signature that a third party can check.

`unpackDidComm` reports how the message came: `authenticated` when the envelope proves which DID sent it, with that DID's key in `sender`, and `nonRepudiation` with `signer` when it is signed. When an authenticated message has a `from`, it must be the envelope's sender, or Keymaster refuses the message.

What the relay sees: the key each envelope is for, its size and when it arrived; an authcrypt envelope also names the sender's key in its header. It cannot read the message.

```ts
import type { Book } from '../../../../lib/book.js';

// Alice sends Bob a DIDComm message through the node's relay, and Bob fetches
// it from his mailbox there.
export default async function didcomm({ keymaster, newKeymaster, log }: Book) {
    const alicesWallet = keymaster;
    const alice = await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');

    // Each identity publishes a key agreement key and the node's relay as
    // its DIDComm endpoint, in its DID document.
    await alicesWallet.publishDidComm();
    await bobsWallet.publishDidComm();
    const service = (await alicesWallet.resolveDID(bob)).didDocument!.service!.find(item => item.type === 'DIDCommMessaging');
    log('Bob receives DIDComm at:', service!.serviceEndpoint);

    // A message is a plaintext DIDComm message. Keymaster encrypts it to Bob's
    // key, authenticated as Alice, and hands it to the relay.
    await alicesWallet.sendDidComm({
        type: 'https://didcomm.org/basicmessage/2.0/message',
        body: { content: 'The seed swap starts at ten.' },
    }, bob);

    // Bob proves to the relay that he controls his DID, fetches what waits for
    // him and decrypts it. With ack: false the messages stay in the mailbox
    // until he acknowledges them, which an app does once it has stored them.
    const received = await bobsWallet.receiveDidComm({ ack: false });
    for (const { message, metadata } of received) {
        log('Type:', message.type);
        log('Content:', message.body.content);
        log('Authenticated:', metadata.authenticated);
        log('From Alice:', message.from === alice && metadata.sender === `${alice}#key-agreement-1`);
    }
    log('Removed from the mailbox:', await bobsWallet.ackDidComm(received.map(item => item.id)));
    log('Left in the mailbox:', (await bobsWallet.receiveDidComm()).length);

    // Packing needs no relay: the envelope can travel any way, and only Bob
    // can unpack it.
    const packed = await alicesWallet.packDidComm({
        type: 'https://didcomm.org/basicmessage/2.0/message',
        body: { content: 'Packed by hand.' },
    }, bob);
    const unpacked = await bobsWallet.unpackDidComm(packed);
    log('Unpacked:', unpacked.message.body.content);

    const carolsWallet = await newKeymaster();
    await carolsWallet.createId('Carol');
    await carolsWallet.publishDidComm();
    try {
        await carolsWallet.unpackDidComm(packed);
    }
    catch (error) {
        log('Carol cannot unpack it:', (error as Error).message);
    }
}
```

*`messaging/didcomm.ts`*

Output:

```text
Bob receives DIDComm at: {
  "uri": "https://mint.invalid/didcomm",
  "accept": [
    "didcomm/v2"
  ],
  "routingKeys": []
}
Type: https://didcomm.org/basicmessage/2.0/message
Content: The seed swap starts at ten.
Authenticated: true
From Alice: true
Removed from the mailbox: 1
Left in the mailbox: 0
Unpacked: Packed by hand.
Carol cannot unpack it: Keymaster: Message is not addressed to this identity
```

The test node's public address is `https://mint.invalid`, so that is the endpoint the identities publish.

### Mediators

An identity can receive through a mediator instead of its own node: it publishes the mediator's endpoint and the mediator's key as a routing key (`publishDidComm(endpoint, name, [routingKey])`), or the mediator's DID as its endpoint. A sender then wraps the envelope in a Forward addressed to the mediator. The mediator runs `mediateDidComm()`, which fetches the Forwards in its own mailbox, unwraps each and deposits the inner envelope for the final recipient, without being able to read it.

## Which one to use

- **Dmail** needs nothing but a node: the message is a vault on the node, and the notice tells the recipient's wallet where to look. It suits messages between Archon identities that may be read later and kept, with attachments. Who wrote to whom is public.
- **DIDComm** needs a relay, and a recipient that has published an endpoint. It is a standard envelope, so it reaches DIDComm software outside Archon. The relay keeps the encrypted message in the recipient's mailbox on its node until the recipient acknowledges it (`ackDidComm`) or for seven days, while a dmail stays on the node as a vault for as long as it exists. Cashu payments to a DID travel this way (chapter 9).
- **NIP-44 over Nostr** needs Nostr keys on both identities and relays the app chooses. Keymaster only encrypts and decrypts (chapter 3), and the app sends and receives the events itself. It suits an app whose users are on Nostr already.

*Memeplex edition (v0.17.0): [did:cid:bagaaierayqekelucxiwlxojy3jor4tuhofzjyjuod35asmi2mgiyvoef5f4a](https://4tress.org/memepool/p/did:cid:bagaaierayqekelucxiwlxojy3jor4tuhofzjyjuod35asmi2mgiyvoef5f4a)*
