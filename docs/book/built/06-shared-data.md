# 6. Shared data: groups, vaults and polls

*The examples in this book were checked against Archon 0.17.0.*

**At the end of this chapter** you can keep a list of members, share private data with some identities and not others, encrypt data for one identity, run a poll, and store files.

**It needs** chapter 3. The examples are given Keymasters on one node, one for each party.

**Examples:** `members-only.ts`, `poll.ts` and `file.ts`, all run in-process, in `examples/06-shared-data/`. `members-only.py` is `members-only.ts` in Python, run against a node.

## What is public

Everything on a node can be read by anyone who can reach the node, and by every other node that receives it. What this chapter's assets keep private, they keep private by encryption, and the DIDs that created them, their versions and their sizes stay public. An app decides what goes where with that in mind.

## Groups

A group is an asset that lists DIDs: `createGroup(name)` creates one controlled by the current identity, `addGroupMember(group, member)` and `removeGroupMember(group, member)` change it, and `getGroup(group)` reads it. Only the group's owner can change it, because only the owner can sign an update of the group's DID. The list is public, so a group suits a list that may be read by anyone, such as an access list an app checks.

A member can be a group too. `testGroup(group, member)` says whether a DID is in the group, directly or through groups inside it, and Keymaster refuses to add a group to itself or to make two groups members of each other. `testGroup(did)` with no member says whether a DID is a group, and `listGroups()` lists the current identity's groups.

## Vaults

A vault holds named items that only its owner and its members can read; the owner reads it with its own key and is not listed among the members. `createVault()` creates one controlled by the current identity, `addVaultMember(vault, member)` and `removeVaultMember(vault, member)` change who can read it, and `addVaultItem(vault, name, bytes)`, `removeVaultItem(vault, name)`, `listVaultItems(vault)` and `getVaultItem(vault, name)` manage what it holds. Only the owner can add or remove members and items; a member can only read. A member is an identity: a group cannot be a member, so an app that shares a vault with a group adds the group's members one by one.

A vault has a key pair of its own. Its items are encrypted to the vault's public key, and the vault holds one copy of the vault's private key for each member and the owner, each encrypted to that identity's key. An item up to 8 KB of ciphertext is stored in the vault's data; a larger one is stored on the node's IPFS, encrypted, and the vault names its CID.

What the node, and anyone reading the vault's DID, can see: the vault's public key, a salt, the encrypted items, the number of key copies (one more than the number of members), a hash of the item list, and when each version was made. The copies are filed under a hash of the salt and the member's DID, and the salt is public, so anyone who guesses a DID can check whether it is a member. The list of members is encrypted to the vault's key, so every member can read it; `createVault({ secretMembers: true })` encrypts it to the owner alone.

`removeVaultMember` takes the member off the member list and takes their copy of the key out of the vault's current version. It does not change the vault's key, and earlier versions of the vault still hold the copy, so a former member who reads an earlier version can still decrypt items added afterwards. `rotateVaultKey(vault)` closes that: it gives the vault a new key pair, encrypts every item, the item list and the member list again to the new public key, stores each item's ciphertext again, and gives a copy of the new private key to the owner and each current member, all in one new version of the vault. A former member can then read what the vault held up to the rotation, and nothing added after it. A rotation stores every item again, so an app that removes several members at once rotates once, after the last removal. The wallets rotate after each Remove, and `removePollVoter` rotates the poll's key itself.

```ts
import type { Book } from '../book.js';

// A club keeps a list of its members in a group and shares a vault with them.
export default async function membersOnly({ keymaster, newKeymaster, log }: Book) {
    const club = keymaster;
    await club.createId('Garden Club');

    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');

    // A group is a public list of DIDs, which only its owner changes.
    const members = await club.createGroup('Members');
    await club.addGroupMember(members, alice);
    log('Alice is a member:', await club.testGroup(members, alice));
    log('Bob is a member:', await club.testGroup(members, bob));
    log('Anyone can read the group:', await bobsWallet.getGroup(members));

    // A vault's members are identities, not groups, so the club adds each
    // member of the group.
    const vault = await club.createVault();
    for (const member of (await club.getGroup(members))!.members) {
        await club.addVaultMember(vault, member);
    }
    await club.addVaultItem(vault, 'schedule.txt', Buffer.from('Seed swap on Saturday at ten.'));

    const read = async (wallet: typeof club) => {
        try {
            const item = await wallet.getVaultItem(vault, 'schedule.txt');
            return item ? item.toString() : 'no such item';
        }
        catch (error) {
            return `refused (${(error as Error).message})`;
        }
    };
    log('Alice reads:', await read(alicesWallet));
    log('Bob reads:', await read(bobsWallet));

    // What the node holds is ciphertext, the vault's public key, a salt, and
    // one encrypted copy of the vault's key for each member.
    const stored = (await club.resolveDID(vault)).didDocumentData as { vault: Record<string, unknown> };
    log('What the node stores:', Object.keys(stored.vault).sort());
    log('Member keys:', Object.keys(stored.vault.keys as object).length);

    // Removing Alice takes her copy of the key out of the current version;
    // rotating gives the vault a new key, which only the club and the
    // remaining members receive.
    const before = await club.resolveDID(vault);
    await club.removeGroupMember(members, alice);
    await club.removeVaultMember(vault, alice);
    await club.rotateVaultKey(vault);
    await club.addVaultItem(vault, 'minutes.txt', Buffer.from('Next swap in March.'));
    log('Alice reads after removal:', await read(alicesWallet));

    const after = (await club.resolveDID(vault)).didDocumentData as { vault: Record<string, unknown> };
    const oldVault = (before.didDocumentData as { vault: Record<string, unknown> }).vault;
    log('The vault has a new key:', JSON.stringify(after.vault.publicJwk) !== JSON.stringify(oldVault.publicJwk));

    // An earlier version still holds her copy of the old key, which opens
    // what the vault held then and nothing added since.
    const versionSequence = Number(before.didDocumentMetadata!.versionSequence);
    const items = await alicesWallet.listVaultItems(vault, { versionSequence });
    log('Alice lists the version before her removal:', Object.keys(items));
}
```

*`06-shared-data/members-only.ts`*

Output:

```text
Alice is a member: true
Bob is a member: false
Anyone can read the group: {
  "name": "Members",
  "members": [
    "did:cid:…1"
  ]
}
Alice reads: Seed swap on Saturday at ten.
Bob reads: refused (Keymaster: No access to vault)
What the node stores: [
  "config",
  "items",
  "keys",
  "members",
  "publicJwk",
  "salt",
  "sha256",
  "version"
]
Member keys: 2
Alice reads after removal: refused (Keymaster: No access to vault)
The vault has a new key: true
Alice lists the version before her removal: [
  "schedule.txt"
]
```

In Python:

```py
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
```

*`06-shared-data/members-only.py`*

Output:

```text
Alice is a member: true
Bob is a member: false
Anyone can read the group: {
  "name": "Members",
  "members": [
    "did:cid:…1"
  ]
}
Alice reads: Seed swap on Saturday at ten.
Bob reads: refused (No access to vault)
What the node stores: [
  "config",
  "items",
  "keys",
  "members",
  "publicJwk",
  "salt",
  "sha256",
  "version"
]
Member keys: 2
Alice reads after removal: refused (No access to vault)
The vault has a new key: true
Alice lists the version before her removal: [
  "schedule.txt"
]
```

## Encrypting for one identity

For data meant for one identity, a vault is more than needed. `encryptMessage(text, receiver)` and `encryptJSON(value, receiver)` create an asset holding the data encrypted to the receiver and, unless `{ encryptForSender: false }` is given, to the sender too, and return its DID. The receiver reads it with `decryptMessage(did)` or `decryptJSON(did)`. The node sees that the sender created an encrypted asset, and when, but not what it says.

## Polls

A poll is a vault whose members are its voters. `createPoll(config)` creates one from `{ version: 2, name, description, options, deadline }`, with two to ten options and a deadline in the future; `pollTemplate()` returns a config to start from. `addPollVoter(poll, voter)` and `removePollVoter(poll, voter)` change the voters, and `sendPoll(poll)` sends each voter a notice naming the poll.

A voter votes with `votePoll(poll, vote)`, where `vote` is the option's number counting from 1, or 0 to spoil the ballot. The ballot is an asset of the voter's, encrypted to the poll's owner and the voter, and `sendBallot(ballot, poll)` sends the owner a notice naming it. The owner's wallet records a ballot in the poll with `updatePoll(ballot)`, which checks that the voter may vote and the deadline has not passed; a wallet that checks its notices does this for every ballot it finds (chapter 7).

`viewPoll(poll)` shows the poll to its owner and its voters, the only identities that can decrypt it; anyone else, and any other node, sees only the encrypted record. The owner sees the count, how many have voted, and every ballot with its voter. A poll is final when its deadline has passed or everyone eligible has voted, and the owner is eligible too. Once it is final, `publishPoll(poll)` writes the results into the poll for the voters to read, without who voted how unless `{ reveal: true }` is given; `unpublishPoll(poll)` takes them out.

Who sees what:

- the owner sees every vote and who cast it, so a poll is secret from the other voters, not from its owner;
- a voter sees their own ballot, which voters have voted (the poll's items are filed by voter), and the results once published;
- anyone else sees that the voters created encrypted ballots, and nothing of what they say.

```ts
import type { Book } from '../book.js';

// A poll with three voters. The poll is a vault whose members are its voters.
export default async function poll({ keymaster, newKeymaster, log }: Book) {
    const owner = keymaster;
    await owner.createId('Garden Club');

    const voters = [];
    for (const name of ['Alice', 'Bob', 'Carol']) {
        const wallet = await newKeymaster();
        voters.push({ name, wallet, did: await wallet.createId(name) });
    }

    const deadline = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const pollDid = await owner.createPoll({
        version: 2,
        name: 'plot-assignment',
        description: 'Which plot should the new beds go in?',
        options: ['north', 'south'],
        deadline,
    });
    for (const voter of voters) {
        await owner.addPollVoter(pollDid, voter.did);
    }

    // Each voter's ballot is an asset of the voter's, encrypted to the owner
    // and the voter. sendBallot sends the owner a notice naming it; the
    // owner's wallet records it with updatePoll.
    const votes = [1, 2, 1];
    const ballots = [];
    for (const [index, voter] of voters.entries()) {
        const ballot = await voter.wallet.votePoll(pollDid, votes[index]);
        await voter.wallet.sendBallot(ballot, pollDid);
        ballots.push(ballot);
        await owner.updatePoll(ballot);
    }

    // The owner counts. The owner is eligible too and has not voted, so the
    // poll is not final before its deadline.
    let view = await owner.viewPoll(pollDid);
    log('Tally:', view.results!.tally);
    log('Votes:', view.results!.votes, 'final:', view.results!.final);

    await owner.updatePoll(await owner.votePoll(pollDid, 0));
    view = await owner.viewPoll(pollDid);
    log('After the owner spoils a ballot, final:', view.results!.final);

    // Publishing writes the results into the vault for the voters. Without
    // `reveal`, they leave out who voted how.
    await owner.publishPoll(pollDid);
    const alices = await voters[0].wallet.viewPoll(pollDid);
    log('Alice sees the tally:', alices.results!.tally.map(entry => `${entry.option}: ${entry.count}`).join(', '));
    log('Alice sees who voted how:', alices.results!.ballots !== undefined);

    // A voter cannot read another voter's ballot.
    const bobsBallot = await voters[0].wallet.viewBallot(ballots[1]);
    log("Alice reads Bob's vote:", bobsBallot.vote !== undefined);
}
```

*`06-shared-data/poll.ts`*

Output:

```text
Tally: [
  {
    "vote": 0,
    "option": "spoil",
    "count": 0
  },
  {
    "vote": 1,
    "option": "north",
    "count": 2
  },
  {
    "vote": 2,
    "option": "south",
    "count": 1
  }
]
Votes: {
  "eligible": 4,
  "received": 3,
  "pending": 1
} final: false
After the owner spoils a ballot, final: true
Alice sees the tally: spoil: 1, north: 2, south: 1
Alice sees who voted how: false
Alice reads Bob's vote: false
```

## Files and images

`createFile(bytes, { filename })` stores the bytes on the node's IPFS and creates an asset that names them: their CID, the file name, the type found from the bytes, and the size. `getFile(did)` reads the asset and the bytes, and `updateFile(did, bytes)` stores new bytes under the same DID, where earlier versions still name the earlier bytes. `createImage(bytes)` does the same for an image and also records its width and height, and refuses bytes that are not an image. For data too large to hold in memory, `createFileStream(stream)` stores it as it is read.

The bytes are stored as they are, not encrypted: anyone with the CID can read them. Encrypt private data before storing it, or keep it in a vault.

A node limits the size of what it stores and serves through its buffered routes. The Gatekeeper accepts a buffered upload (`addData`, `addText`) up to `ARCHON_GATEKEEPER_UPLOAD_LIMIT` and serves a buffered read (`getData`, `getText`) up to `ARCHON_GATEKEEPER_DOWNLOAD_LIMIT`, both 10 MB unless its operator sets them, and a Keymaster service accepts a binary upload, such as an image, up to `ARCHON_KEYMASTER_UPLOAD_LIMIT`, also 10 MB. A streamed file is stored without these limits: `createFileStream`, and a Keymaster service's `/files` route that calls it, store through the Gatekeeper's `/ipfs/stream` upload, which has no size limit. Reading a file back with `getFile` is a buffered read, so the download limit still applies; only a direct read of the Gatekeeper's `/ipfs/stream/:cid` route has no limit.

```ts
import type { Book } from '../book.js';

export default async function file({ keymaster, log }: Book) {
    await keymaster.createId('Alice');

    // The bytes are stored on the node's IPFS as they are, not encrypted:
    // anyone with the CID can read them. The asset names the file.
    const did = await keymaster.createFile(Buffer.from('name,plot\nAlice,north\n'), { filename: 'plots.csv' });
    log('File', did);

    const stored = await keymaster.getFile(did);
    log('Name:', stored!.filename, 'type:', stored!.type, 'bytes:', stored!.bytes);
    log('Contents:', stored!.data!.toString());

    // A new version replaces the bytes; the DID stays the same, and the
    // earlier version is still there to read.
    await keymaster.updateFile(did, Buffer.from('name,plot\nAlice,south\n'), { filename: 'plots.csv' });
    const now = await keymaster.getFile(did);
    log('Now:', now!.data!.toString());
    const first = await keymaster.resolveAsset(did, { versionSequence: 1 }) as { file: { cid: string } };
    log('Version 1 still names the first bytes:', first.file.cid === stored!.cid && first.file.cid !== now!.cid);

    // A file meant for one identity is encrypted to it instead.
    const bob = await keymaster.createId('Bob');
    await keymaster.setCurrentId('Alice');
    const secret = await keymaster.encryptMessage('The gate code is 4321.', bob);
    await keymaster.setCurrentId('Bob');
    log('Bob decrypts:', await keymaster.decryptMessage(secret));
}
```

*`06-shared-data/file.ts`*

Output:

```text
File did:cid:…1
Name: plots.csv type: text/plain bytes: 22
Contents: name,plot
Alice,north

Now: name,plot
Alice,south

Version 1 still names the first bytes: true
Bob decrypts: The gate code is 4321.
```
