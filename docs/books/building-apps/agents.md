# 11. Agents

*The examples in this book were checked against Archon 0.18.0.*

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

```ts
import type { Book } from '../../../../lib/book.js';

// An organization runs an AI agent. The agent has an identity of its own, in
// its own wallet, and a credential from the organization says who operates
// it. A service asks the agent to prove that before it deals with it.
export default async function agentIdentity({ keymaster, newKeymaster, log }: Book) {
    const operatorsWallet = keymaster;
    const operator = await operatorsWallet.createId('Example Labs');

    // The agent's wallet is the one the agent uses, on the machine it runs on.
    // It holds the agent's keys and no one else's.
    const agentsWallet = await newKeymaster();
    const agent = await agentsWallet.createId('Research agent');

    // The operator states, in a credential to the agent's DID, that it
    // operates the agent and what for.
    const schema = await operatorsWallet.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { operatedBy: { type: 'string' }, purpose: { type: 'string' } },
        required: ['operatedBy', 'purpose'],
    });
    const bound = await operatorsWallet.bindCredential(agent, {
        schema,
        claims: { operatedBy: 'Example Labs', purpose: 'Literature search' },
    });
    const credential = await operatorsWallet.issueCredential(bound);
    log('Accepted:', await agentsWallet.acceptCredential(credential));

    // A service that wants to know who stands behind an agent asks for a
    // credential of that schema from that operator.
    const servicesWallet = await newKeymaster();
    await servicesWallet.createId('Example service');
    const challenge = await servicesWallet.createChallenge({
        credentials: [{ schema, issuers: [operator] }],
    });

    // The agent answers with its own key.
    const response = await agentsWallet.createResponse(challenge);
    const verified = await servicesWallet.verifyResponse(response);
    log('Match:', verified.match, 'responder is the agent:', verified.responder === agent);
    if (verified.match) {
        const [presented] = verified.vps as { issuer: string, credentialSubject: Record<string, unknown> }[];
        log('Operated by:', presented.credentialSubject.operatedBy, 'issued by the operator:', presented.issuer === operator);
    }

    // When the operator stops running the agent, it revokes the credential,
    // and the agent can no longer prove it.
    await operatorsWallet.revokeCredential(credential);
    const after = await servicesWallet.verifyResponse(await agentsWallet.createResponse(challenge));
    log('After revoking, match:', after.match);
}
```

*`agents/agent-identity.ts`*

Output:

```text
Accepted: true
Match: true responder is the agent: true
Operated by: Example Labs issued by the operator: true
After revoking, match: false
```

In Python:

```py
from book import Book, run


# An organization runs an AI agent. The agent has an identity of its own, in
# its own wallet, and a credential from the organization says who operates
# it. A service asks the agent to prove that before it deals with it.
async def agent_identity(book: Book) -> None:
    operators_wallet, log = book.keymaster, book.log
    operator = await operators_wallet.create_id("Example Labs")

    # The agent's wallet is the one the agent uses, on the machine it runs on.
    # It holds the agent's keys and no one else's.
    agents_wallet = await book.new_keymaster()
    agent = await agents_wallet.create_id("Research agent")

    # The operator states, in a credential to the agent's DID, that it
    # operates the agent and what for.
    schema = await operators_wallet.create_schema({
        "$schema": "http://json-schema.org/draft-07/schema#",
        "type": "object",
        "properties": {"operatedBy": {"type": "string"}, "purpose": {"type": "string"}},
        "required": ["operatedBy", "purpose"],
    })
    bound = await operators_wallet.bind_credential(agent, {
        "schema": schema,
        "claims": {"operatedBy": "Example Labs", "purpose": "Literature search"},
    })
    credential = await operators_wallet.issue_credential(bound)
    log("Accepted:", await agents_wallet.accept_credential(credential))

    # A service that wants to know who stands behind an agent asks for a
    # credential of that schema from that operator.
    services_wallet = await book.new_keymaster()
    await services_wallet.create_id("Example service")
    challenge = await services_wallet.create_challenge({
        "credentials": [{"schema": schema, "issuers": [operator]}],
    })

    # The agent answers with its own key.
    response = await agents_wallet.create_response(challenge)
    verified = await services_wallet.verify_response(response)
    log("Match:", verified["match"], "responder is the agent:", verified.get("responder") == agent)
    if verified["match"]:
        presented = verified["vps"][0]
        log("Operated by:", presented["credentialSubject"]["operatedBy"],
            "issued by the operator:", presented["issuer"] == operator)

    # When the operator stops running the agent, it revokes the credential,
    # and the agent can no longer prove it.
    await operators_wallet.revoke_credential(credential)
    after = await services_wallet.verify_response(await agents_wallet.create_response(challenge))
    log("After revoking, match:", after["match"])


run(agent_identity)
```

*`agents/agent-identity.py`*

Output:

```text
Accepted: true
Match: true responder is the agent: true
Operated by: Example Labs issued by the operator: true
After revoking, match: false
```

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

```ts
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Book } from '../../../../lib/book.js';

// An agent's MCP client starts Archon's MCP server, as an agent host does from
// its configuration, creates the agent's identity with it, and starts it
// again read-only.
export default async function mcp({ stack, log }: Book) {
    // The agent's own wallet, a file on the machine the agent runs on.
    const directory = await mkdtemp(path.join(os.tmpdir(), 'agent-'));

    // Each server is a child process, spawned as soon as connecting starts,
    // so its transport is kept for cleanup before anything can fail.
    const transports: StdioClientTransport[] = [];
    const start = async (readOnly: boolean) => {
        const client = new Client({ name: 'example-agent', version: '1.0.0' });
        const transport = new StdioClientTransport({
            command: 'npx',
            args: ['--no', 'archon-mcp-server'],
            env: {
                ARCHON_NODE_URL: stack!.drawbridge,
                ARCHON_WALLET_PATH: path.join(directory, 'wallet.json'),
                ARCHON_PASSPHRASE: 'the agent wallet passphrase',
                ARCHON_DEFAULT_REGISTRY: 'local',
                ARCHON_MCP_READ_ONLY: readOnly ? 'true' : 'false',
            },
        });
        transports.push(transport);
        await client.connect(transport);
        return client;
    };

    // A tool's result is JSON in a text block; a refusal sets isError.
    const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
        const result = await client.callTool({ name, arguments: args });
        const [{ text }] = result.content as { type: 'text', text: string }[];
        return result.isError ? `refused: ${text}` : JSON.parse(text);
    };
    const offers = async (client: Client, names: string[]) => {
        const { tools } = await client.listTools();
        return Object.fromEntries(names.map(name => [name, tools.some(tool => tool.name === name)]));
    };

    try {
        const agent = await start(false);
        const shown = ['archon_create_id', 'archon_resolve_id', 'archon_remove_id', 'archon_show_mnemonic'];
        log('Offers:', await offers(agent, shown));

        const did = await call(agent, 'archon_create_id', { name: 'Research agent' });
        log('Created:', did);
        log('Identities:', await call(agent, 'archon_list_ids'));

        // Removing an identity cannot be undone, so the tool requires
        // confirm: true, which the model has to send on purpose.
        log('Removing without confirm:', await call(agent, 'archon_remove_id', { name: 'Research agent' }));
        await agent.close();

        // Read-only, the server offers no tool that changes anything, and none
        // that reveals the wallet's recovery phrase or decrypts data.
        const reader = await start(true);
        log('Read-only offers:', await offers(reader, shown));
        const document = await call(reader, 'archon_resolve_id');
        log('Resolved its own DID:', document.didDocument.id === did);
    }
    finally {
        await Promise.allSettled(transports.map(transport => transport.close()));
        await rm(directory, { recursive: true, force: true });
    }
}
```

*`agents/mcp.ts`*

Output:

```text
Offers: {
  "archon_create_id": true,
  "archon_resolve_id": true,
  "archon_remove_id": true,
  "archon_show_mnemonic": true
}
Created: did:cid:…1
Identities: [
  "Research agent"
]
Removing without confirm: refused: MCP error -32602: Input validation error: Invalid arguments for tool archon_remove_id: Invalid input: expected true at confirm
Read-only offers: {
  "archon_create_id": false,
  "archon_resolve_id": true,
  "archon_remove_id": false,
  "archon_show_mnemonic": false
}
Resolved its own DID: true
```

The example starts the server with `npx --no`, which runs the copy installed with the book's code rather than fetching one. Read-only mode removes every tool that changes something, signs as the user, or returns key material, such as the recovery phrase or the wallet. It keeps the tools that read what the wallet's identities can read, including mail, vault items, credentials and decrypted messages, since reading is what such an agent is usually for. `archon_add_lightning` does not return the new Lightning wallet's admin key, which can spend from it; outside read-only mode, `archon_show_wallet` still returns the whole wallet, that key included. Whatever a tool returns goes into the model's context, which the host may keep, so an agent that never needs a tool should be denied it in the host's settings. The operator backs up the agent's recovery phrase with the CLI (`show-mnemonic`), not through the agent.

## What an agent should not do

- **Hold a user's keys.** Not the user's wallet file, passphrase or recovery phrase, and not a copy of the wallet in the agent's context. The user grants what the agent needs instead.
- **Pay without a limit the user set.** The MCP server sets no budget: only `archon_cashu_pay_request` takes a `max`, and a zap pays for the amount asked, which the node's Lightning mediator checks against the invoice the recipient's endpoint returns (chapter 9), but sets no limit on that amount. Keep in the agent's Lightning and Cashu wallets only what the user is willing to let it spend, and have the host ask before each payment.
- **Share a Keymaster service's current identity.** A Keymaster service has one current identity for everyone who uses it, and changing it and putting it back is not one step. An agent uses a wallet of its own, as the MCP server does, or names its identity in each call where the command takes one.

## Loading this book

The book is built for agents too. `docs/books/building-apps/llms.txt` lists each chapter with one line on what it covers and its address, following the llms.txt convention, so an agent can load only the chapter it needs. `docs/books/building-apps/building-apps.md` is the whole book in one file. Both are on the docs site, and both state the version of Archon the examples were checked against.

*Memeplex edition (v0.17.0): [did:cid:bagaaierakbqv762yb5i2llt2eofuioeeixwbpmdimo5otqv3ebentwud2cwa](https://4tress.org/memepool/p/did:cid:bagaaierakbqv762yb5i2llt2eofuioeeixwbpmdimo5otqv3ebentwud2cwa)*
