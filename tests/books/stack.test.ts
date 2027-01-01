import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import Keymaster from '@didcid/keymaster';
import GatekeeperClient from '@didcid/clients/gatekeeper';
import DrawbridgeClient from '@didcid/clients/drawbridge';
import CipherNode from '@didcid/cipher/node';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import { book, books, LIB, placeholders } from '../../scripts/book.mjs';
import { expectRecorded, runExample } from './harness.ts';
import { startChainNode } from './chain-node.ts';
import type { BookSource } from './harness.ts';
import type { Stack } from '../../docs/books/lib/book.js';

// Runs the examples listed in each book's tests/books/<book>/stack.json
// against the test stack that start-node-ci starts, with Herald started by
// tests/books/start-stack.sh,
// and compares what each prints with the output recorded beside it.
// BOOK_WRITE=1 records the output instead. Each example's wallets are new and
// in memory, as a user's wallet in a browser or a phone is, connect to the
// node through its Drawbridge, which also serves the node's DIDComm relay and
// Cashu mint, and create their identities on `local`, the stack's only
// registry. A Python example is run
// with BOOK_PYTHON (python3 by default), which must be able to import
// keymaster_sdk and keymaster (archon-keymaster), and what it prints is its
// output. Its Keymasters reach the node through the same Drawbridge, from
// docs/books/lib/book.py, which it imports. A Python example listed in
// tests/books/<book>/chain.json anchors on BTC:mainnet, which the stack has no chain
// for, and runs instead against the book's test node (chain-node.ts), the
// in-process node of examples.test.ts served over HTTP, with identities on
// hyperswarm as there.

const gatekeeperUrl = process.env.ARCHON_BOOK_GATEKEEPER_URL || 'http://localhost:4224';
const drawbridge = process.env.ARCHON_BOOK_DRAWBRIDGE_URL || 'http://localhost:4222';
const adminKey = process.env.ARCHON_ADMIN_API_KEY || '0'.repeat(64);

// The settings an app that uses the stack's Keymaster service reads from its
// configuration (setup/service.ts and service.py).
process.env.ARCHON_KEYMASTER_URL ||= 'http://localhost:4226';
process.env.ARCHON_ADMIN_API_KEY ||= adminKey;
let stack: Stack;

const sources = books().map((name: string) => book(name));
const examples = sources.flatMap(source => {
    const skipped = source.notRun();
    return source.stackExamples()
        .filter((example: string) => !(example in skipped))
        .map((example: string) => [source.name, example, source] as const);
});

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

it('runs on the book\'s test node only Python examples it lists', () => {
    for (const source of sources) {
        const onStack = source.stackExamples();
        for (const example of source.chainExamples()) {
            expect(onStack).toContain(example);
            expect(example.endsWith('.py')).toBe(true);
        }
    }
});

async function runPython(source: BookSource, example: string, url = drawbridge, registry = 'local'): Promise<string> {
    const env = {
        ...process.env,
        ARCHON_GATEKEEPER_URL: url,
        ARCHON_DEFAULT_REGISTRY: registry,
        ARCHON_PASSPHRASE: 'book example passphrase',
        PYTHONPATH: LIB,
    };
    const { stdout } = await promisify(execFile)(process.env.BOOK_PYTHON || 'python3', [path.join(source.examples, example)], { env });
    return placeholders(stdout);
}

describe.each(examples)('example %s %s', (_name, example, source) => {
    it('prints the recorded output', async () => {
        let output: string;
        if (source.chainExamples().includes(example)) {
            const chain = await startChainNode();
            try {
                output = await runPython(source, example, chain.url, 'hyperswarm');
            }
            finally {
                await chain.close();
            }
        }
        else {
            output = example.endsWith('.py')
                ? await runPython(source, example)
                : await runExample(source, example, newKeymaster, node, stack);
        }
        expectRecorded(source, example, output);
    });
});
