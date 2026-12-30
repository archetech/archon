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
const stack: Stack = {
    drawbridge: process.env.ARCHON_BOOK_DRAWBRIDGE_URL || 'http://localhost:4222',
    adminKey: process.env.ARCHON_ADMIN_API_KEY || '0'.repeat(64),
};

const skipped: Record<string, string> = notRun();
const examples: string[] = stackExamples().filter((example: string) => !(example in skipped));

let gatekeeper: GatekeeperClient;

beforeAll(async () => {
    gatekeeper = new GatekeeperClient();
    await gatekeeper.connect({ url: gatekeeperUrl, waitUntilReady: true, intervalSeconds: 1, maxRetries: 30 });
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
