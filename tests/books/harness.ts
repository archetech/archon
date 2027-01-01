import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type Keymaster from '@didcid/keymaster';
import { placeholders } from '../../scripts/book.mjs';
import type { GatekeeperInterface } from '@didcid/clients/gatekeeper-types';
import type { Book, Stack } from '../../docs/books/lib/book.js';

// A book, as scripts/book.mjs describes it.
export interface BookSource {
    name: string;
    examples: string;
    outputPath(example: string): string;
}

// What both example suites share: running an example with a Book and
// comparing what it prints with the output recorded beside it.

function format(value: unknown): string {
    return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

export async function runExample(source: BookSource, example: string, newKeymaster: () => Promise<Keymaster>, gatekeeper: GatekeeperInterface, stack?: Stack): Promise<string> {
    const lines: string[] = [];
    const book: Book = {
        keymaster: await newKeymaster(),
        newKeymaster,
        gatekeeper,
        log: (...values) => lines.push(values.map(format).join(' ')),
        ...(stack ? { stack } : {}),
    };
    const module = await import(path.join(source.examples, example));
    await module.default(book);
    return placeholders(`${lines.join('\n')}\n`);
}

// BOOK_WRITE=1 records the output instead of comparing it.
export function expectRecorded(source: BookSource, example: string, output: string) {
    const file = source.outputPath(example);

    if (process.env.BOOK_WRITE === '1') {
        writeFileSync(file, output);
    }
    expect(output).toBe(readFileSync(file, 'utf-8'));
}
