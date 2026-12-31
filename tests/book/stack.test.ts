import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import Keymaster from '@didcid/keymaster';
import GatekeeperClient from '@didcid/clients/gatekeeper';
import DrawbridgeClient from '@didcid/clients/drawbridge';
import CipherNode from '@didcid/cipher/node';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import { EXAMPLES, notRun, placeholders, stackExamples } from '../../scripts/book.mjs';
import { expectRecorded, runExample } from './harness.ts';
import type { Stack } from '../../docs/book/examples/book.js';

// Runs the examples listed in tests/book/stack.json against the test stack
// that start-node-ci starts, with Herald started by tests/book/start-stack.sh,
// and compares what each prints with the output recorded beside it.
// BOOK_WRITE=1 records the output instead. Each example's wallets are new and
// in memory, as a user's wallet in a browser or a phone is, connect to the
// node through its Drawbridge, which also serves the node's DIDComm relay and
// Cashu mint, and create their identities on `local`, the stack's only
// registry. A Python example is run
// with BOOK_PYTHON (python3 by default), which must be able to import
// keymaster_sdk and keymaster (archon-keymaster), and what it prints is its
// output. Its Keymasters reach the node through the same Drawbridge, from
// examples/book.py, which it imports.

const gatekeeperUrl = process.env.ARCHON_BOOK_GATEKEEPER_URL || 'http://localhost:4224';
const drawbridge = process.env.ARCHON_BOOK_DRAWBRIDGE_URL || 'http://localhost:4222';
const adminKey = process.env.ARCHON_ADMIN_API_KEY || '0'.repeat(64);

// The settings an app that uses the stack's Keymaster service reads from its
// configuration (02-setup/service.ts and service.py).
process.env.ARCHON_KEYMASTER_URL ||= 'http://localhost:4226';
process.env.ARCHON_ADMIN_API_KEY ||= adminKey;
let stack: Stack;

const skipped: Record<string, string> = notRun();
const examples: string[] = stackExamples().filter((example: string) => !(example in skipped));

let node: DrawbridgeClient;

beforeAll(async () => {
    const gatekeeper = new GatekeeperClient();
    await gatekeeper.connect({ url: gatekeeperUrl, waitUntilReady: true, intervalSeconds: 1, maxRetries: 30 });
    node = await DrawbridgeClient.create({ url: drawbridge, waitUntilReady: true, intervalSeconds: 1, maxRetries: 30 });

    // The operator's step: registering the examples' app with Herald, with the
    // node's admin key. The examples are given only the client it returns.
    const redirectUri = 'https://app.example/signed-in';
    const registered = await fetch(`${drawbridge}/names/oauth/clients`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-archon-admin-key': adminKey },
        body: JSON.stringify({ name: 'Example app', redirect_uris: [redirectUri] }),
    });
    if (!registered.ok) {
        throw new Error(`Herald did not register the examples' app: ${registered.status}`);
    }
    const client = await registered.json() as { client_id: string, client_secret: string };
    stack = { drawbridge, heraldClient: { clientId: client.client_id, clientSecret: client.client_secret, redirectUri } };
});

async function newKeymaster() {
    const keymaster = new Keymaster({
        gatekeeper: node,
        wallet: new WalletJsonMemory(),
        cipher: new CipherNode(),
        passphrase: 'passphrase',
        defaultRegistry: 'local',
    });
    await keymaster.loadOrCreateWallet();
    return keymaster;
}

it('has stack examples to run', () => {
    expect(examples.length).toBeGreaterThan(0);
});

async function runPython(example: string): Promise<string> {
    const env = {
        ...process.env,
        ARCHON_GATEKEEPER_URL: drawbridge,
        ARCHON_DEFAULT_REGISTRY: 'local',
        ARCHON_PASSPHRASE: 'book example passphrase',
        PYTHONPATH: EXAMPLES,
    };
    const { stdout } = await promisify(execFile)(process.env.BOOK_PYTHON || 'python3', [path.join(EXAMPLES, example)], { env });
    return placeholders(stdout);
}

describe.each(examples)('example %s', (example) => {
    it('prints the recorded output', async () => {
        const output = example.endsWith('.py')
            ? await runPython(example)
            : await runExample(example, newKeymaster, node, stack);
        expectRecorded(example, output);
    });
});
