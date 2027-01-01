import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import { book, books } from '../../scripts/book.mjs';
import { expectRecorded, runExample } from './harness.ts';
import { newBookNode } from './book-node.ts';

// Runs the book's examples in-process, each against a new in-memory node, and
// compares what each prints with the output recorded beside it, which
// scripts/book.mjs puts in the book. BOOK_WRITE=1 records the output instead.
// The examples listed in tests/books/<book>/stack.json run in
// tests/books/stack.test.ts.

const sources = books().map((name: string) => book(name));
const run = sources.flatMap(source => {
    const skipped = source.notRun();
    const onStack = source.stackExamples();
    return source.allExamples()
        .filter((example: string) => !(example in skipped) && !onStack.includes(example))
        .map((example: string) => [source.name, example, source] as const);
});

let ipfs: MemoryClient;

beforeAll(async () => {
    // What an app reads from its configuration (setup/library.ts).
    process.env.ARCHON_PASSPHRASE ||= 'book example passphrase';
    ipfs = new MemoryClient();
    await ipfs.start();
});

afterAll(async () => {
    await ipfs.stop();
});

function newNode() {
    const gatekeeper = newBookNode(ipfs);
    const cipher = new CipherNode();
    const newKeymaster = async () => {
        const keymaster = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher, passphrase: 'passphrase' });
        await keymaster.loadOrCreateWallet();
        return keymaster;
    };
    return { gatekeeper, newKeymaster };
}

it('has books', () => {
    expect(sources.length).toBeGreaterThan(0);
});

describe.each(sources.map(source => [source.name, source] as const))('the book %s', (_name, source) => {
    const examples: string[] = source.allExamples();
    const skipped: Record<string, string> = source.notRun();
    const onStack: string[] = source.stackExamples();

    it('names examples that exist', () => {
        expect(examples.length).toBeGreaterThan(0);
        for (const example of examples) {
            expect(existsSync(path.join(source.examples, example))).toBe(true);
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
        const files: Map<string, string> = source.build();
        for (const [name, content] of files) {
            expect(`${name}:\n${readFileSync(path.join(source.dir, name), 'utf-8')}`).toBe(`${name}:\n${content}`);
        }
        expect(source.built().sort()).toEqual([...files.keys()].sort());
    });
});

// An example that makes many encrypted writes, such as a poll with several
// voters, takes seconds in process, near Jest's default 5-second limit.
const EXAMPLE_TIMEOUT_MS = 30_000;

describe.each(run)('example %s %s', (_name, example, source) => {
    it('prints the recorded output', async () => {
        const { gatekeeper, newKeymaster } = newNode();
        expectRecorded(source, example, await runExample(source, example, newKeymaster, gatekeeper));
    }, EXAMPLE_TIMEOUT_MS);
});
