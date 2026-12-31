#!/usr/bin/env node
// Builds the book in docs/book into docs/book/built: each chapter with its
// examples and their recorded output in place of the markers, the whole book
// as one file, and llms.txt. With --check, it writes nothing and fails when
// the committed outputs differ from what it would write.
//
// A marker is an HTML comment on a line of its own:
//
//     <!-- example: 03-identity/create-and-resolve.ts -->
//
// It names a file under docs/book/examples. tests/book/examples.test.ts runs
// the examples in-process, and tests/book/stack.test.ts those listed in
// tests/book/stack.json against the test stack; each records the output of an
// example beside it, as <file>.output. An example listed in
// tests/book/not-run.json is shown with the reason instead.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BOOK = path.join(ROOT, 'docs/book');
export const EXAMPLES = path.join(BOOK, 'examples');
export const BUILT = path.join(BOOK, 'built');
export const NOT_RUN = path.join(ROOT, 'tests/book/not-run.json');
export const STACK = path.join(ROOT, 'tests/book/stack.json');
export const CHAIN = path.join(ROOT, 'tests/book/chain.json');

const MARKER = /^<!-- example: (\S+) -->$/gm;
const CHAPTER = /^\d\d-[a-z0-9-]+\.md$/;

export function chapters() {
    return readdirSync(BOOK).filter(name => CHAPTER.test(name)).sort();
}

// The examples a chapter names, in order.
export function examplesIn(markdown) {
    return [...markdown.matchAll(MARKER)].map(match => match[1]);
}

export function allExamples() {
    return chapters().flatMap(name => examplesIn(readFileSync(path.join(BOOK, name), 'utf-8')));
}

export function notRun() {
    return JSON.parse(readFileSync(NOT_RUN, 'utf-8'));
}

// The examples that run against the test stack rather than in-process.
export function stackExamples() {
    return JSON.parse(readFileSync(STACK, 'utf-8'));
}

// The Python examples in stack.json that anchor on BTC:mainnet, which the
// test stack has no chain for. They run in the same suite, which has Python,
// against the book's test node (tests/book/chain-node.ts) instead.
export function chainExamples() {
    return JSON.parse(readFileSync(CHAIN, 'utf-8'));
}

export function outputPath(example) {
    return path.join(EXAMPLES, `${example}.output`);
}

// Replaces what changes on every run (DIDs, CIDs, times, keys and other long
// base64url values) with numbered placeholders, numbered in the order each
// value first appears, so a recording reads like a real run and stays the same.
export function placeholders(text) {
    const kinds = [
        [/did:cid:[a-z2-7]{20,}/g, n => `did:cid:…${n}`],
        [/\bba[a-z2-7]{50,}\b/g, n => `<cid ${n}>`],
        [/\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z\b/g, n => `<time ${n}>`],
        [/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{40,}(?![A-Za-z0-9_-])/g, n => `<key ${n}>`],
    ];
    for (const [pattern, name] of kinds) {
        const seen = new Map();
        text = text.replace(pattern, value => {
            if (!seen.has(value)) {
                seen.set(value, name(seen.size + 1));
            }
            return seen.get(value);
        });
    }
    return text;
}

function version() {
    return JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf-8')).version;
}

function fence(text, language) {
    const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(match => match[0].length));
    const ticks = '`'.repeat(longest + 1);
    return `${ticks}${language}\n${text.replace(/\n+$/, '')}\n${ticks}`;
}

function expand(markdown, skipped) {
    return markdown.replace(MARKER, (_marker, example) => {
        const code = readFileSync(path.join(EXAMPLES, example), 'utf-8');
        const language = path.extname(example).slice(1);
        const shown = `${fence(code, language)}\n\n*\`${example}\`*`;
        if (skipped[example]) {
            return `${shown}\n\nThis example is not run by the book's tests: ${skipped[example]}`;
        }
        const output = outputPath(example);
        if (!existsSync(output)) {
            throw new Error(`${example} has no recorded output; run the book's tests with BOOK_WRITE=1`);
        }
        return `${shown}\n\nOutput:\n\n${fence(readFileSync(output, 'utf-8'), 'text')}`;
    });
}

// A link to a document outside the book is written relative to docs/book,
// and the built chapters are one directory deeper.
function relink(markdown) {
    return markdown.replace(/\]\(\.\.\//g, '](../../');
}

// The table of contents is the list in README.md: `- [Title](file.md): what it covers`.
function contents(readme) {
    return [...readme.matchAll(/^- \[([^\]]+)\]\((\d\d-[a-z0-9-]+\.md)\): (.+)$/gm)]
        .map(([, title, file, summary]) => ({ title, file, summary }));
}

export function build() {
    const skipped = notRun();
    const checked = `*The examples in this book were checked against Archon ${version()}.*`;
    const readme = readFileSync(path.join(BOOK, 'README.md'), 'utf-8');
    const files = new Map();

    const index = relink(readme.replace(/^(# .+\n)/, `$1\n${checked}\n`));
    files.set('README.md', index);

    const whole = [index];
    for (const name of chapters()) {
        // Relinked before the examples go in, so the code and output shown are
        // exactly what the test ran.
        const chapter = expand(relink(readFileSync(path.join(BOOK, name), 'utf-8')), skipped);
        files.set(name, chapter.replace(/^(# .+\n)/, `$1\n${checked}\n`));
        whole.push(chapter);
    }
    files.set('archon-book.md', `${whole.join('\n\n')}\n`);

    const title = readme.match(/^# (.+)$/m)[1];
    const summary = readme.match(/^> (.+)$/m)?.[1];
    const lines = [`# ${title}`, ''];
    if (summary) {
        lines.push(`> ${summary}`, '');
    }
    lines.push(`The examples were checked against Archon ${version()}.`, '');
    lines.push('## Chapters', '');
    for (const entry of contents(readme)) {
        lines.push(`- [${entry.title}](${entry.file}): ${entry.summary}`);
    }
    lines.push('', '## Optional', '', '- [The whole book in one file](archon-book.md)', '');
    files.set('llms.txt', lines.join('\n'));

    return files;
}

function main() {
    const check = process.argv.includes('--check');
    const files = build();

    if (check) {
        const problems = [];
        for (const [name, content] of files) {
            const file = path.join(BUILT, name);
            if (!existsSync(file) || readFileSync(file, 'utf-8') !== content) {
                problems.push(name);
            }
        }
        const extra = existsSync(BUILT) ? readdirSync(BUILT).filter(name => !files.has(name)) : [];
        problems.push(...extra.map(name => `${name} (not written by the build)`));
        if (problems.length) {
            console.error(`docs/book/built is out of date: ${problems.join(', ')}. Run node scripts/book.mjs.`);
            process.exit(1);
        }
        return;
    }

    rmSync(BUILT, { recursive: true, force: true });
    mkdirSync(BUILT, { recursive: true });
    for (const [name, content] of files) {
        writeFileSync(path.join(BUILT, name), content);
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main();
}
