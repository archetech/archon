#!/usr/bin/env node
// Builds the books in docs/books. Each book is a folder, docs/books/<book>,
// whose source is in <book>/source: book.json (its title and the order of its
// chapters), README.md (its title page and contents), a Markdown file per
// chapter, named by subject, and examples/<chapter>/. The build writes the
// readable book into <book> itself: each chapter with its number and with its
// examples and their recorded output in place of the markers, README.md, the
// whole book as <book>.md, and llms.txt. With --check, it writes nothing and
// fails when the committed outputs differ from what it would write. Given
// book names, it builds only those.
//
// A marker is an HTML comment on a line of its own:
//
//     <!-- example: identity/create-and-resolve.ts -->
//
// It names a file under the book's source/examples. tests/books/examples.test.ts
// runs the examples in-process, and tests/books/stack.test.ts those listed in
// tests/books/<book>/stack.json against the test stack; each records the
// output of an example beside it, as <file>.output. An example listed in
// tests/books/<book>/not-run.json is shown with the reason instead.
//
// A book that scripts/publish-book.mjs has published on Memeplex has a
// source/published.json. Each page that is published ends with a line naming
// its DID there.

import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BOOKS = path.join(ROOT, 'docs/books');
// What the examples of every book share: book.ts and book.py.
export const LIB = path.join(BOOKS, 'lib');
const TESTS = path.join(ROOT, 'tests/books');

const MARKER = /^<!-- example: (\S+) -->$/gm;

const MEMEPOOL = 'https://4tress.org/memepool/p';

// The line at the end of a page that names its edition on Memeplex. It gives
// the release published, which the page itself may be ahead of.
function edition(release, did) {
    return `\n*Memeplex edition (${release}): [${did}](${MEMEPOOL}/${did})*\n`;
}

// A page without that line, which is no part of the book.
export function withoutEdition(markdown) {
    return markdown.replace(/\n\*Memeplex edition \([^)\n]+\): \[[^\]\n]+\]\([^)\n]+\)\*\n$/, '');
}

// The books: each folder of docs/books with a source/book.json.
export function books() {
    return readdirSync(BOOKS, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && existsSync(path.join(BOOKS, entry.name, 'source/book.json')))
        .map(entry => entry.name)
        .sort();
}

function readJson(file) {
    return JSON.parse(readFileSync(file, 'utf-8'));
}

// The examples a chapter names, in order.
export function examplesIn(markdown) {
    return [...markdown.matchAll(MARKER)].map(match => match[1]);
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
    return readJson(path.join(ROOT, 'package.json')).version;
}

function fence(text, language) {
    const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(match => match[0].length));
    const ticks = '`'.repeat(longest + 1);
    return `${ticks}${language}\n${text.replace(/\n+$/, '')}\n${ticks}`;
}

// The readable book is one folder above its source, so a link written
// relative to the source is rewritten for it: a document elsewhere in docs
// (`../../../`) is one level nearer, and an example is under source/.
function relink(markdown) {
    return markdown
        .replace(/\]\(\.\.\/\.\.\/\.\.\//g, '](../../')
        .replace(/\]\(examples\//g, '](source/examples/');
}

// One book, by its folder name.
export function book(name) {
    const dir = path.join(BOOKS, name);
    const source = path.join(dir, 'source');
    const examples = path.join(source, 'examples');
    const tests = path.join(TESTS, name);
    const config = readJson(path.join(source, 'book.json'));
    const listed = file => {
        const list = path.join(tests, file);
        return existsSync(list) ? readJson(list) : null;
    };

    const chapters = () => config.chapters;
    const chapterText = chapter => readFileSync(path.join(source, `${chapter}.md`), 'utf-8');

    return {
        name,
        title: config.title,
        dir,
        source,
        examples,
        chapters,
        allExamples: () => chapters().flatMap(chapter => examplesIn(chapterText(chapter))),
        notRun: () => listed('not-run.json') ?? {},
        // The examples that run against the test stack rather than in-process.
        stackExamples: () => listed('stack.json') ?? [],
        // The Python examples in stack.json that anchor on BTC:mainnet, which
        // the test stack has no chain for. They run in the same suite, which
        // has Python, against the book's test node (tests/books/chain-node.ts).
        chainExamples: () => listed('chain.json') ?? [],
        outputPath: example => path.join(examples, `${example}.output`),

        build() {
            const skipped = this.notRun();
            const checked = `*The examples in this book were checked against Archon ${version()}.*`;
            const readme = readFileSync(path.join(source, 'README.md'), 'utf-8');
            const title = readme.match(/^# (.+)$/m)[1];
            if (title !== config.title) {
                throw new Error(`${name}: README.md is titled "${title}", book.json "${config.title}"`);
            }

            // The contents are the list in README.md, `- [Title](chapter.md): what it covers`,
            // in the order of book.json; the built book numbers them.
            const entries = [...readme.matchAll(/^- \[([^\]]+)\]\(([a-z0-9-]+)\.md\): (.+)$/gm)]
                .map(([, heading, chapter, summary]) => ({ heading, chapter, summary }));
            if (entries.map(entry => entry.chapter).join() !== chapters().join()) {
                throw new Error(`${name}: the contents in README.md are not the chapters of book.json, in order`);
            }
            const number = new Map(chapters().map((chapter, index) => [chapter, index + 1]));
            const numbered = readme.replace(/^- \[([^\]]+)\]\(([a-z0-9-]+)\.md\)/gm,
                (line, heading, chapter) => `- [${number.get(chapter)}. ${heading}](${chapter}.md)`);

            const expand = markdown => markdown.replace(MARKER, (_marker, example) => {
                const code = readFileSync(path.join(examples, example), 'utf-8');
                const language = path.extname(example).slice(1);
                const shown = `${fence(code, language)}\n\n*\`${example}\`*`;
                if (skipped[example]) {
                    return `${shown}\n\nThis example is not run by the book's tests: ${skipped[example]}`;
                }
                const output = this.outputPath(example);
                if (!existsSync(output)) {
                    throw new Error(`${example} has no recorded output; run the book's tests with BOOK_WRITE=1`);
                }
                return `${shown}\n\nOutput:\n\n${fence(readFileSync(output, 'utf-8'), 'text')}`;
            });

            const record = path.join(source, 'published.json');
            const published = existsSync(record) ? readJson(record) : {};
            const ending = did => did && published.release ? edition(published.release, did) : '';

            const files = new Map();
            const index = relink(numbered.replace(/^(# .+\n)/, `$1\n${checked}\n`));
            files.set('README.md', index + ending(published.collection));

            const whole = [index];
            for (const chapter of chapters()) {
                // Relinked before the examples go in, so the code and output
                // shown are exactly what the test ran.
                const text = expand(relink(chapterText(chapter)))
                    .replace(/^# (.+)\n/, (_line, heading) => `# ${number.get(chapter)}. ${heading}\n`);
                files.set(`${chapter}.md`, text.replace(/^(# .+\n)/, `$1\n${checked}\n`) + ending(published.chapters?.[chapter]));
                whole.push(text);
            }
            files.set(`${name}.md`, `${whole.join('\n\n')}\n${ending(published.collection)}`);

            const summary = readme.match(/^> (.+)$/m)?.[1];
            const lines = [`# ${title}`, ''];
            if (summary) {
                lines.push(`> ${summary}`, '');
            }
            lines.push(`The examples were checked against Archon ${version()}.`, '');
            lines.push('## Chapters', '');
            for (const entry of entries) {
                lines.push(`- [${number.get(entry.chapter)}. ${entry.heading}](${entry.chapter}.md): ${entry.summary}`);
            }
            lines.push('', '## Optional', '', `- [The whole book in one file](${name}.md)`, '');
            files.set('llms.txt', lines.join('\n'));

            return files;
        },

        // The files in the book's folder that the build writes: every file
        // there but source/.
        built: () => readdirSync(dir).filter(file => file !== 'source'),
    };
}

function main() {
    const args = process.argv.slice(2);
    const check = args.includes('--check');
    const names = args.filter(arg => arg !== '--check');
    const problems = [];

    for (const name of names.length ? names : books()) {
        const target = book(name);
        const files = target.build();

        if (check) {
            for (const [file, content] of files) {
                const written = path.join(target.dir, file);
                if (!existsSync(written) || readFileSync(written, 'utf-8') !== content) {
                    problems.push(`${name}/${file}`);
                }
            }
            problems.push(...target.built().filter(file => !files.has(file)).map(file => `${name}/${file} (not written by the build)`));
            continue;
        }

        for (const file of target.built()) {
            rmSync(path.join(target.dir, file), { recursive: true, force: true });
        }
        for (const [file, content] of files) {
            writeFileSync(path.join(target.dir, file), content);
        }
    }

    if (problems.length) {
        console.error(`docs/books is out of date: ${problems.join(', ')}. Run node scripts/book.mjs.`);
        process.exit(1);
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main();
}
