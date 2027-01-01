# 1. What a decentralized app is on Archon

*The examples in this book were checked against Archon 0.18.0.*

**At the end of this chapter** you know the model the rest of the book relies on: what a DID is, what a node and a registry do, the difference between an agent and an asset, what an app keeps and what it never keeps, and which chapter covers each part an app may need.

**It needs** nothing. The chapter has no code.

## A DID is an account the user owns

On Archon, a user's account is a DID (decentralized identifier), such as `did:cid:bagaaiera…`. The user creates it with their wallet, which holds its private keys. A wallet is a browser extension, an app on a phone, or a web wallet, and most users' keys are in one of those, not on a server. An app never holds them.

The DID's document is public. It holds the identity's public keys, and anyone who reads it can check a signature made with them. Only the holder of the private keys can change the document, and every change is an operation signed with those keys.

So an app does not create accounts or store passwords. It proves who a user is by asking their wallet: the app creates a challenge, the wallet signs an answer with the user's keys, and the app checks it (chapter 5). The user can take the same DID to every other app, and no app can take it away from them.

## Nodes and registries

A node stores DIDs and their operations, and resolves a DID: it returns the document as the DID's history of operations leaves it. Its Gatekeeper service does this, and an app talks to it over HTTP, usually through the node's Drawbridge, which serves the node's public routes. An app can use a public node or run its own (chapter 2).

Each DID names a registry, where its operations are ordered:

- `local` keeps the DID on one node. Nothing is shared with other nodes or anchored.
- `hyperswarm` relays the DID's operations to the other nodes connected over the Hyperswarm network, at no cost, with best-effort delivery.
- A chain registry, such as `BTC:mainnet`, shares the operations the same way and also anchors each one in a transaction on that chain, which gives it a position every node agrees on. It costs a fee and takes as long as the chain takes.

A version of a DID is *confirmed* when it and every version before it arrived from the DID's registry: on `hyperswarm`, when a peer has shared them back; on a chain, when the chain has anchored them. Only a chain registry anchors. Confirmed is not final. A node that later learns of a competing operation chooses between the two by rules every node applies, and its answer can change. [One History, Everywhere](../../presentations/convergence.html) explains how nodes agree.

## Agents and assets

There are two kinds of DID:

- An **agent** has keys of its own and controls itself. A user's identity is an agent, and so is an app's own identity.
- An **asset** has no keys of its own. An agent controls it and signs its changes. A credential, a group, a vault, a poll, a file, an image, a challenge and a Memeplex publication are all assets.

An agent can transfer an asset to another agent, which then controls it.

## What an app keeps

An app may have its own DID and its own wallet, for what it signs itself: issuing credentials (chapter 6), creating sign-in challenges (chapter 5), or publishing for users who granted it permission (chapter 10). That wallet's keys are the app's, and it keeps them as carefully as any secret.

An app does not keep:

- **Users' keys.** They stay in the users' wallets. Anything the app does as a user, it does by asking the user's wallet or under a grant the user made.
- **Copies of what the node already does.** The node stores DIDs, resolves them, keeps their history and serves stored files. An app reads these from the node rather than keeping its own version, which would drift from it.

What an app does keep is its own state: sessions, its users' settings, and whatever else is about the app rather than about the network. Data that users should control can go in a vault on the node, encrypted to the users who may read it (chapter 7).

## Choosing the parts

| An app that needs to | uses | chapter |
| --- | --- | --- |
| keep data under one name that anyone can read, and update it | a DID as a pointer, and content stored by CID | 4 |
| sign users in | challenges and responses, or Herald's OpenID Connect provider | 5 |
| prove facts about a user, or let users prove them | credentials | 6 |
| keep data that a group of users, or one user, may read | groups, vaults and encryption | 7 |
| run a vote | polls | 7 |
| send messages | dmail or DIDComm | 8 |
| take or make payments | Lightning, L402 or Cashu | 9 |
| publish, or publish for its users | Memeplex | 10 |
| give an AI agent an identity, or let one use Archon | an agent's own DID and the MCP server | 11 |

Every app also needs chapter 2, to connect to a node, and chapter 3, to create and read identities.

*Memeplex edition (v0.17.0): [did:cid:bagaaieraabk6sxe5ugu5s4lzfcoxns4k2bc2npck6nveebjpwuha6wauv74a](https://4tress.org/memepool/p/did:cid:bagaaieraabk6sxe5ugu5s4lzfcoxns4k2bc2npck6nveebjpwuha6wauv74a)*
