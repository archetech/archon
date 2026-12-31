import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import type { Operation } from '@didcid/clients/gatekeeper-types';
import { createEvents } from '../../services/mediators/hyperswarm/src/events.ts';
import { allExamples, build, BUILT, EXAMPLES, notRun, stackExamples } from '../../scripts/book.mjs';
import { expectRecorded, runExample } from './harness.ts';

// Runs the book's examples in-process, each against a new in-memory node, and
// compares what each prints with the output recorded beside it, which
// scripts/book.mjs puts in the book. BOOK_WRITE=1 records the output instead.
// The examples listed in tests/book/stack.json run in tests/book/stack.test.ts.

const examples: string[] = allExamples();
const skipped: Record<string, string> = notRun();
const onStack: string[] = stackExamples();
const run = examples.filter(example => !(example in skipped) && !onStack.includes(example));

let ipfs: MemoryClient;

// A node whose Hyperswarm mediator has already shared each operation and
// merged it back, as a running node's mediator does within seconds, so an
// update on hyperswarm is confirmed when the example reads it.
class BookNode extends Gatekeeper {
    async updateDID(operation: Operation): Promise<boolean> {
        const ok = await super.updateDID(operation);
        await this.merge();
        return ok;
    }

    async deleteDID(operation: Operation): Promise<boolean> {
        const ok = await super.deleteDID(operation);
        await this.merge();
        return ok;
    }

    private async merge() {
        const queue = await this.getQueue('hyperswarm');
        if (queue.length) {
            await this.clearQueue('hyperswarm', queue);
            await this.importBatch(createEvents(queue));
            await this.processEvents();
        }
    }
}

beforeAll(async () => {
    // What an app reads from its configuration (02-setup/library.ts).
    process.env.ARCHON_PASSPHRASE ||= 'book example passphrase';
    ipfs = new MemoryClient();
    await ipfs.start();
});

afterAll(async () => {
    await ipfs.stop();
});

// BTC:mainnet is there for chapter 9's examples, which anchor what they
// publish on it themselves, as its mediator would (09-publishing/node.ts).
function newNode() {
    const gatekeeper = new BookNode({ db: new DbJsonMemory('book'), ipfs, registries: ['local', 'hyperswarm', 'BTC:mainnet'] });
    const cipher = new CipherNode();
    const newKeymaster = async () => {
        const keymaster = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher, passphrase: 'passphrase' });
        await keymaster.loadOrCreateWallet();
        return keymaster;
    };
    return { gatekeeper, newKeymaster };
}

describe('the book', () => {
    it('names examples that exist', () => {
        expect(examples.length).toBeGreaterThan(0);
        for (const example of examples) {
            expect(existsSync(path.join(EXAMPLES, example))).toBe(true);
        }
    });

    it('lists as not run only examples a chapter names, each with a reason', () => {
        for (const [example, reason] of Object.entries(skipped)) {
            expect(examples).toContain(example);
            expect(typeof reason === 'string' && reason.length > 0).toBe(true);
        }
    });

    it('runs each stack example a chapter names, and none it lists as not run', () => {
        for (const example of onStack) {
            expect(examples).toContain(example);
            expect(skipped[example]).toBeUndefined();
        }
        expect(new Set(onStack).size).toBe(onStack.length);
    });

    it('names each example once', () => {
        expect(new Set(examples).size).toBe(examples.length);
    });

    // What `node scripts/book.mjs --check` checks: after recording, run
    // `node scripts/book.mjs` to write the built book.
    it('has the built book that scripts/book.mjs writes', () => {
        const files: Map<string, string> = build();
        for (const [name, content] of files) {
            expect(`${name}:\n${readFileSync(path.join(BUILT, name), 'utf-8')}`).toBe(`${name}:\n${content}`);
        }
        expect(readdirSync(BUILT).sort()).toEqual([...files.keys()].sort());
    });
});

// An example that makes many encrypted writes, such as a poll with several
// voters, takes seconds in process, near Jest's default 5-second limit.
const EXAMPLE_TIMEOUT_MS = 30_000;

describe.each(run)('example %s', (example) => {
    it('prints the recorded output', async () => {
        const { gatekeeper, newKeymaster } = newNode();
        expectRecorded(example, await runExample(example, newKeymaster, gatekeeper));
    }, EXAMPLE_TIMEOUT_MS);
});
