# 7. Shared data: groups, vaults and polls

**At the end of this chapter** you can keep a list of members, share private data with some identities and not others, encrypt data for one identity, run a poll, and store files.

**It needs** chapter 3. The examples are given Keymasters on one node, one for each party.

**Examples:** `members-only.ts`, `poll.ts` and `file.ts`, all run in-process, in `examples/07-shared-data/`. `members-only.py` is `members-only.ts` in Python, run against a node.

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

<!-- example: 07-shared-data/members-only.ts -->

In Python:

<!-- example: 07-shared-data/members-only.py -->

## Encrypting for one identity

For data meant for one identity, a vault is more than needed. `encryptMessage(text, receiver)` and `encryptJSON(value, receiver)` create an asset holding the data encrypted to the receiver and, unless `{ encryptForSender: false }` is given, to the sender too, and return its DID. The receiver reads it with `decryptMessage(did)` or `decryptJSON(did)`. The node sees that the sender created an encrypted asset, and when, but not what it says.

## Polls

A poll is a vault whose members are its voters. `createPoll(config)` creates one from `{ version: 2, name, description, options, deadline }`, with two to ten options and a deadline in the future; `pollTemplate()` returns a config to start from. `addPollVoter(poll, voter)` and `removePollVoter(poll, voter)` change the voters, and `sendPoll(poll)` sends each voter a notice naming the poll.

A voter votes with `votePoll(poll, vote)`, where `vote` is the option's number counting from 1, or 0 to spoil the ballot. The ballot is an asset of the voter's, encrypted to the poll's owner and the voter, and `sendBallot(ballot, poll)` sends the owner a notice naming it. The owner's wallet records a ballot in the poll with `updatePoll(ballot)`, which checks that the voter may vote and the deadline has not passed; a wallet that checks its notices does this for every ballot it finds (chapter 8).

`viewPoll(poll)` shows the poll to its owner and its voters, the only identities that can decrypt it; anyone else, and any other node, sees only the encrypted record. The owner sees the count, how many have voted, and every ballot with its voter. A poll is final when its deadline has passed or everyone eligible has voted, and the owner is eligible too. Once it is final, `publishPoll(poll)` writes the results into the poll for the voters to read, without who voted how unless `{ reveal: true }` is given; `unpublishPoll(poll)` takes them out.

Who sees what:

- the owner sees every vote and who cast it, so a poll is secret from the other voters, not from its owner;
- a voter sees their own ballot, which voters have voted (the poll's items are filed by voter), and the results once published;
- anyone else sees that the voters created encrypted ballots, and nothing of what they say.

<!-- example: 07-shared-data/poll.ts -->

## Files and images

`createFile(bytes, { filename })` stores the bytes on the node's IPFS and creates an asset that names them: their CID, the file name, the type found from the bytes, and the size. `getFile(did)` reads the asset and the bytes, and `updateFile(did, bytes)` stores new bytes under the same DID, where earlier versions still name the earlier bytes. `createImage(bytes)` does the same for an image and also records its width and height, and refuses bytes that are not an image. For data too large to hold in memory, `createFileStream(stream)` stores it as it is read.

The bytes are stored as they are, not encrypted: anyone with the CID can read them. Encrypt private data before storing it, or keep it in a vault.

A node limits the size of what it stores and serves through its buffered routes. The Gatekeeper accepts a buffered upload (`addData`, `addText`) up to `ARCHON_GATEKEEPER_UPLOAD_LIMIT` and serves a buffered read (`getData`, `getText`) up to `ARCHON_GATEKEEPER_DOWNLOAD_LIMIT`, both 10 MB unless its operator sets them, and a Keymaster service accepts a binary upload, such as an image, up to `ARCHON_KEYMASTER_UPLOAD_LIMIT`, also 10 MB. A streamed file is stored without these limits: `createFileStream`, and a Keymaster service's `/files` route that calls it, store through the Gatekeeper's `/ipfs/stream` upload, which has no size limit. Reading a file back with `getFile` is a buffered read, so the download limit still applies; only a direct read of the Gatekeeper's `/ipfs/stream/:cid` route has no limit.

<!-- example: 07-shared-data/file.ts -->
