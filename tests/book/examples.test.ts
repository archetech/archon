import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import type { Operation } from '@didcid/clients/gatekeeper-types';
import { createEvents } from '../../services/mediators/hyperswarm/src/events.ts';
import { allExamples, build, BUILT, EXAMPLES, notRun, outputPath, placeholders } from '../../scripts/book.mjs';
import type { Book } from '../../docs/book/examples/book.js';

// Runs the book's examples in-process, each against a new in-memory node, and
// compares what each prints with the output recorded beside it, which
// scripts/book.mjs puts in the book. BOOK_WRITE=1 records the output instead.

const examples: string[] = allExamples();
const skipped: Record<string, string> = notRun();
const run = examples.filter(example => !(example in skipped));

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
    ipfs = new MemoryClient();
    await ipfs.start();
});

afterAll(async () => {
    await ipfs.stop();
});

function format(value: unknown): string {
    return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

async function runExample(example: string): Promise<string> {
    const gatekeeper = new BookNode({ db: new DbJsonMemory('book'), ipfs, registries: ['local', 'hyperswarm'] });
    const cipher = new CipherNode();
    const newKeymaster = async () => {
        const keymaster = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher, passphrase: 'passphrase' });
        await keymaster.loadOrCreateWallet();
        return keymaster;
    };
    const lines: string[] = [];
    const book: Book = {
        keymaster: await newKeymaster(),
        newKeymaster,
        log: (...values) => lines.push(values.map(format).join(' ')),
    };
    const module = await import(path.join(EXAMPLES, example));
    await module.default(book);
    return placeholders(`${lines.join('\n')}\n`);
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

describe.each(run)('example %s', (example) => {
    it('prints the recorded output', async () => {
        const output = await runExample(example);
        const file = outputPath(example);

        if (process.env.BOOK_WRITE === '1') {
            writeFileSync(file, output);
        }
        expect(output).toBe(readFileSync(file, 'utf-8'));
    });
});
