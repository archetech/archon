import Keymaster from '@didcid/keymaster';
import GatekeeperClient from '@didcid/clients/gatekeeper';
import CipherNode from '@didcid/cipher/node';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import { notRun, stackExamples } from '../../scripts/book.mjs';
import { expectRecorded, runExample } from './harness.ts';
import type { Stack } from '../../docs/book/examples/book.js';

// Runs the examples listed in tests/book/stack.json against the test stack
// that start-node-ci starts, with Herald started by tests/book/start-stack.sh,
// and compares what each prints with the output recorded beside it.
// BOOK_WRITE=1 records the output instead. Each example's wallets are new and
// in memory, as a user's wallet in a browser or a phone is, and create their
// identities on `local`, the stack's only registry.

const gatekeeperUrl = process.env.ARCHON_BOOK_GATEKEEPER_URL || 'http://localhost:4224';
const drawbridge = process.env.ARCHON_BOOK_DRAWBRIDGE_URL || 'http://localhost:4222';
const adminKey = process.env.ARCHON_ADMIN_API_KEY || '0'.repeat(64);
let stack: Stack;

const skipped: Record<string, string> = notRun();
const examples: string[] = stackExamples().filter((example: string) => !(example in skipped));

let gatekeeper: GatekeeperClient;

beforeAll(async () => {
    gatekeeper = new GatekeeperClient();
    await gatekeeper.connect({ url: gatekeeperUrl, waitUntilReady: true, intervalSeconds: 1, maxRetries: 30 });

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
        gatekeeper,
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

describe.each(examples)('example %s', (example) => {
    it('prints the recorded output', async () => {
        expectRecorded(example, await runExample(example, newKeymaster, stack));
    });
});
