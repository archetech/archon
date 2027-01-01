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
