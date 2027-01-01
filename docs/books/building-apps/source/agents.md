# Agents

**At the end of this chapter** you can give an AI agent an identity of its own, show who stands behind it, and connect it to Archon through the MCP server, with the limits that keep it from doing what its user did not ask for.

**It needs** chapters 3 and 6. The MCP example needs a node with Drawbridge; the agent's identity example is given a Keymaster.

**Examples:** `agent-identity.ts`, run in-process, and `mcp.ts`, run against a node, in `examples/agents/`. `agent-identity.py` is `agent-identity.ts` in Python, run against a node.

## An agent's own DID

An agent is given an identity of its own, created in a wallet that the agent uses, on the machine where it runs. It does not use its user's identity:

- **The user's keys stay with the user.** Almost every user's identity lives in a wallet in their browser or on their phone. An agent that held those keys could do anything as the user, and a leak from the agent's machine or from the model's context would give them away for good.
- **What the agent does is the agent's.** Everything the agent signs is signed by its DID, so a reader can tell the agent's work from the user's, and the user's identity carries no history the user did not make.
- **The agent can be stopped.** Its user or operator revokes what was given to it, a credential or a grant, and the agent's own DID can be revoked, without changing the user's identity.

Where the agent acts for a user, the user gives it something it can show, signed by the user's own wallet: a credential to the agent's DID (chapter 6), or a Memeplex grant to publish in the user's name (chapter 10). A wallet can hold several identities; Keymaster's Memeplex commands take an `identity` option to act as one of them without changing the wallet's current identity.

## Who stands behind it

A person or an organization that runs an agent says so in a credential to the agent's DID, as any issuer does. Anyone who needs to know asks the agent for it with a challenge, and the agent answers with its own key. When the operator stops running the agent, it revokes the credential.

<!-- example: agents/agent-identity.ts -->

In Python:

<!-- example: agents/agent-identity.py -->

An agent can also have a name, as a user does: an address `name@domain` from a node's Herald (chapter 5), which others look up to find its DID. A name is the domain's statement about the agent; the credential is the operator's.

## The MCP server

`@didcid/mcp-server` connects an agent to Archon through the Model Context Protocol. It runs as a stdio server on the agent's machine, with the agent's wallet file and a node's Drawbridge, so it needs no Keymaster service. An agent host starts it from its configuration:

```json
{
  "mcpServers": {
    "archon": {
      "command": "npx",
      "args": ["-y", "@didcid/mcp-server@0.7.0"],
      "env": {
        "ARCHON_NODE_URL": "https://archon.technology",
        "ARCHON_WALLET_PATH": "/home/agent/.archon/wallet.json",
        "ARCHON_PASSPHRASE": "the agent wallet passphrase"
      }
    }
  }
}
```

The configuration names a version of the package. Without one, `npx` fetches and runs whatever was published last, in a process that is given the wallet and its passphrase; with one, the agent runs the version its operator chose, and an upgrade is a change someone makes on purpose.

It reads these settings:

| Variable | What it sets |
|---|---|
| `ARCHON_NODE_URL` | The node, by its Drawbridge address. Defaults to `https://archon.technology`. |
| `ARCHON_WALLET_PATH` | The wallet file. Defaults to `./wallet.json` when there is one, and otherwise `~/.archon/wallet.json`, the CLI's wallet. |
| `ARCHON_WALLET_TYPE` | `json` (the default) or `sqlite`. |
| `ARCHON_PASSPHRASE` | The wallet's passphrase. Without it, only the tools that report on the node work, `archon_get_version` and `archon_get_status`. |
| `ARCHON_DEFAULT_REGISTRY` | The registry new DIDs are created on. |
| `ARCHON_MCP_READ_ONLY` | `true` leaves out every tool that changes something, signs as the user, or returns key material such as the recovery phrase or the wallet. |

Each Keymaster CLI command is a tool, named `archon_` followed by the command with its hyphens changed to underscores: `archon_create_id`, `archon_resolve_did`, `archon_memeplex_publish`. A tool returns its result as JSON in a text block, and as `structuredContent` too when the result is an object. The server also serves assets as resources, by their DIDs.

Some tools take an argument that must be `true`, and refuse to run without it:

- **`confirm`** on changes that cannot be undone, such as replacing, importing or restoring the wallet, changing its passphrase, removing an identity, rotating keys, revoking a DID, a credential or a grant, changing a DID's registry, withdrawing a Memeplex object, and removing members, items, messages and payment wallets.
- **`reveal`** on tools that return a secret: the recovery phrase, the wallet or its backup, and decrypted data, and on publishing a credential's claims or a poll's ballots.
- **`confirmPayment`** on tools that spend: paying an invoice, zapping, paying an invoice from ecash, sending ecash, paying a payment request, and buying ecash with the identity's Lightning wallet.

These arguments are sent by the model. They keep a model from doing such a thing in passing, but a model that decides to do it sends them too. The user's check is the agent host's approval of each tool call: leave these tools to be approved one call at a time.

<!-- example: agents/mcp.ts -->

The example starts the server with `npx --no`, which runs the copy installed with the book's code rather than fetching one. Read-only mode removes every tool that changes something, signs as the user, or returns key material, such as the recovery phrase or the wallet. It keeps the tools that read what the wallet's identities can read, including mail, vault items, credentials and decrypted messages, since reading is what such an agent is usually for. `archon_add_lightning` does not return the new Lightning wallet's admin key, which can spend from it; outside read-only mode, `archon_show_wallet` still returns the whole wallet, that key included. Whatever a tool returns goes into the model's context, which the host may keep, so an agent that never needs a tool should be denied it in the host's settings. The operator backs up the agent's recovery phrase with the CLI (`show-mnemonic`), not through the agent.

## What an agent should not do

- **Hold a user's keys.** Not the user's wallet file, passphrase or recovery phrase, and not a copy of the wallet in the agent's context. The user grants what the agent needs instead.
- **Pay without a limit the user set.** The MCP server sets no budget: only `archon_cashu_pay_request` takes a `max`, and a zap pays for the amount asked, which the node's Lightning mediator checks against the invoice the recipient's endpoint returns (chapter 9), but sets no limit on that amount. Keep in the agent's Lightning and Cashu wallets only what the user is willing to let it spend, and have the host ask before each payment.
- **Share a Keymaster service's current identity.** A Keymaster service has one current identity for everyone who uses it, and changing it and putting it back is not one step. An agent uses a wallet of its own, as the MCP server does, or names its identity in each call where the command takes one.

## Loading this book

The book is built for agents too. `docs/books/building-apps/llms.txt` lists each chapter with one line on what it covers and its address, following the llms.txt convention, so an agent can load only the chapter it needs. `docs/books/building-apps/building-apps.md` is the whole book in one file. Both are on the docs site, and both state the version of Archon the examples were checked against.
