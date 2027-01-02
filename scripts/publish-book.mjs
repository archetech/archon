#!/usr/bin/env node
// Publishes a book in docs/books on Memeplex, or brings its publication up to
// a later release:
//
//     node scripts/publish-book.mjs building-apps v0.17.0 --identity Archetech
//
// Each chapter is an article, a post with a title whose body is the chapter's
// built Markdown, and a collection lists the chapters in the book's order,
// after an article with what the title page says about the book. Each states
// `part-of` the collection, so a reader sees it as published in the book.
//
// The book is read from the release's tag, not from the checkout, because it
// states the version of Archon its examples were checked against, and its
// links out of the book go to the files of that tag.
//
// The DIDs are kept in <book>/source/published.json, which is committed, so a
// later run edits the same objects as the same identity; `--identity`, a name
// or DID in the Keymaster's wallet, is needed only for the first. A run that
// stopped part way is finished by running it again, and an object that is
// already as it should be is left alone. If it stopped while an object was
// being published, it says so instead, since that object may exist.
//
// It is run by hand for a release, never in CI: it signs as the author, and
// every object is anchored on a chain. With --dry-run it changes nothing and
// says what it would do. It uses the Keymaster at ARCHON_KEYMASTER_URL with
// the admin key in ARCHON_ADMIN_API_KEY, and the node at ARCHON_GATEKEEPER_URL.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOOKS, withoutEdition } from './book.mjs';

const REGISTRY = 'BTC:mainnet';
const REPOSITORY = 'https://github.com/archetech/archon';
const DOCS_SITE = 'https://archetech.com/archon';
const KEYMASTER = process.env.ARCHON_KEYMASTER_URL || 'http://localhost:4226';
const GATEKEEPER = process.env.ARCHON_GATEKEEPER_URL || 'http://localhost:4224';

// A book's links are written relative to its folder, which an article on
// Memeplex is not in. A page of the docs site that is HTML goes there, since
// GitHub shows the source of one; anything else goes to the release on GitHub.
// Code blocks are matched first and left as they are.
const LINK = /^(`{3,})[^\n]*\n[\s\S]*?^\1$|\]\((?![a-z][a-z0-9+.-]*:)([^)\s]+)\)/gim;

function absolute(markdown, folder, release) {
    return markdown.replace(LINK, (matched, fence, target) => {
        if (fence) {
            return matched;
        }

        const [file, fragment] = target.split('#');
        const within = fragment ? `#${fragment}` : '';
        const named = path.posix.join(folder, file);
        const address = named.startsWith('docs/') && named.endsWith('.html')
            ? `${DOCS_SITE}/${named.slice('docs/'.length)}`
            : `${REPOSITORY}/blob/${release}/${named}`;

        return `](${address}${within})`;
    });
}

// What is published of a book, from the files the book's build wrote: `read`
// gives one by its name. A chapter's heading is its title, so its body starts
// after it, and its `original` is its page on the docs site, which names the
// article's DID in return.
export function publication(name, release, read) {
    const folder = `docs/books/${name}`;
    const site = `${DOCS_SITE}/books/${name}`;
    const readme = withoutEdition(read('README.md'));
    const title = readme.match(/^# (.+)$/m)[1];
    const summary = readme.match(/^> (.+)$/m)[1];

    const chapters = [...readme.matchAll(/^- \[[^\]]+\]\(([a-z0-9-]+)\.md\): (.+)$/gm)].map(([, chapter, covers]) => {
        const [, heading, body] = withoutEdition(read(`${chapter}.md`)).match(/^# (.+)\n+([\s\S]+)$/);

        return {
            chapter,
            title: heading,
            summary: covers[0].toUpperCase() + covers.slice(1),
            original: `${site}/${chapter}.html`,
            body: absolute(body, folder, release),
        };
    });

    // The collection's entries are the contents and its summary is the line
    // under the title. The rest of the title page is an article of its own,
    // before the chapters: as the collection's `text` it would be shown in
    // place of the contents, which a reader would then have to open.
    const front = readme
        .replace(/^# .+\n+/, '')
        .replace(/^> .+\n+/m, '')
        .replace(/^## Chapters\n[\s\S]*?(?=^## )/m, '');
    const source = `This is the book as of Archon ${release}. Its source is in the [Archon repository](${REPOSITORY}/tree/${release}/${folder}).`;

    chapters.unshift({
        chapter: 'README',
        title: 'About this book',
        summary: 'How to read and run the examples, the license, and where the source is.',
        original: `${site}/`,
        body: `${absolute(front, folder, release).trim()}\n\n## Source\n\n${source}\n`,
    });

    return { title, summary, chapters };
}

// The book as a release has it.
function released(name, release) {
    return publication(name, release, file =>
        execFileSync('git', ['show', `${release}:docs/books/${name}/${file}`], {
            cwd: BOOKS,
            encoding: 'utf-8',
            maxBuffer: 64 * 1024 * 1024,
        }));
}

// The collection's document (docs/plans/memeplex-reference-1436.md,
// "Collections"). An entry names no version, so it follows its chapter.
export function contents(book, dids) {
    return JSON.stringify({
        collection: 1,
        entries: book.chapters.map(({ chapter, title }) => ({ did: dids[chapter], title })),
    });
}

async function call(method, url, body) {
    const response = await fetch(url, {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...(process.env.ARCHON_ADMIN_API_KEY ? { 'X-Archon-Admin-Key': process.env.ARCHON_ADMIN_API_KEY } : {}),
        },
        body: body && JSON.stringify(body),
    });
    const text = await response.text();

    if (!response.ok) {
        throw Object.assign(new Error(`${method} ${url}: ${response.status} ${text}`), { status: response.status });
    }
    return text;
}

async function resolve(did) {
    return JSON.parse(await call('GET', `${GATEKEEPER}/api/v1/did/${encodeURIComponent(did)}`));
}

async function publish(object, options) {
    return JSON.parse(await call('POST', `${KEYMASTER}/api/v1/memeplex/objects`, { object, options })).did;
}

// Whether the published object is already this one with this body. An object's
// fields come back in the order they were given, after those Keymaster states.
async function current(did, object, body) {
    const { v: _v, author: _author, content, ...fields } = (await resolve(did)).didDocumentData.memeplex;

    return JSON.stringify(Object.entries(fields).sort()) === JSON.stringify(Object.entries(object).sort())
        && await call('GET', `${GATEKEEPER}/api/v1/ipfs/text/${content.cid}`) === body;
}

async function main() {
    const args = process.argv.slice(2);
    const dryRun = args.includes('--dry-run');
    const at = args.indexOf('--identity');
    const named = at < 0 ? undefined : args[at + 1];
    const [name, release] = args.filter((arg, index) => arg !== '--dry-run' && (at < 0 || (index !== at && index !== at + 1)));

    if (!name || !release) {
        throw new Error('usage: node scripts/publish-book.mjs <book> <release tag> [--identity <name or DID>] [--dry-run]');
    }

    const book = released(name, release);
    const record = path.join(BOOKS, name, 'source/published.json');
    const published = existsSync(record) ? JSON.parse(readFileSync(record, 'utf-8')) : { chapters: {} };
    const save = () => writeFileSync(record, `${JSON.stringify(published, null, 4)}\n`);

    // Publishing again would make a second object, so a run that stopped before
    // it could record a DID leaves that for the operator to settle.
    if (published.publishing) {
        throw new Error(`a run stopped while publishing "${published.publishing}": if the author has that object, record its DID in ${record}; then remove "publishing" from that file and run this again`);
    }

    if (named) {
        const did = JSON.parse(await call('GET', `${KEYMASTER}/api/v1/ids/${encodeURIComponent(named)}`)).docs.didDocument.id;

        if (published.author && published.author !== did) {
            throw new Error(`the book is published by ${published.author}, not by ${did}`);
        }
        published.author = did;
    }
    if (!published.author) {
        throw new Error('--identity is needed to publish a book for the first time');
    }

    const identity = published.author;
    const step = async (what, work) => {
        console.log(`${dryRun ? 'would ' : ''}${what}`);
        return dryRun ? undefined : work();
    };
    const edit = (did, what, object, body) => step(`edit ${what}`, async () => {
        const { ok } = JSON.parse(await call('PUT', `${KEYMASTER}/api/v1/memeplex/objects/${encodeURIComponent(did)}`, { object, options: { identity, body } }));

        if (!ok) {
            throw new Error(`the node did not accept the edit of ${did}`);
        }
    });
    const create = (what, object, body, recorded) => step(`publish ${what}`, async () => {
        published.publishing = object.title;
        save();

        try {
            recorded(await publish(object, { identity, registry: REGISTRY, body }));
        }
        catch (error) {
            // A refused request published nothing. After any other failure
            // the object may exist.
            if (error.status >= 400 && error.status < 500) {
                delete published.publishing;
                save();
            }
            throw error;
        }
        delete published.publishing;
        save();
    });
    const post = ({ title, summary, original }) => ({ kind: 'post', title, summary, original });

    // The collection names the chapters, and each chapter names a version of
    // the collection, so the chapters are published first and say what they
    // are part of in an edit.
    for (const chapter of book.chapters.filter(({ chapter }) => !published.chapters[chapter])) {
        await create(chapter.title, post(chapter), chapter.body, did => { published.chapters[chapter.chapter] = did; });
    }

    const collection = { kind: 'collection', title: book.title, summary: book.summary };
    const body = contents(book, published.chapters);

    const unchanged = published.collection && await current(published.collection, collection, body);

    if (!published.collection) {
        await create(`the collection ${book.title}`, collection, body, did => { published.collection = did; });
    }
    else if (!unchanged) {
        await edit(published.collection, `the collection ${book.title}`, collection, body);
    }

    // A dry run has changed nothing, so the version a changed collection would
    // have is not known, and every chapter would be edited to name it.
    const version = (unchanged || !dryRun) && (await resolve(published.collection)).didDocumentMetadata.versionId;

    for (const chapter of book.chapters) {
        const did = published.chapters[chapter.chapter];
        const object = { ...post(chapter), relations: [{ relation: 'part-of', target: published.collection, targetVersion: version }] };

        if (!version || !await current(did, object, chapter.body)) {
            await edit(did, chapter.title, object, chapter.body);
        }
    }

    if (!dryRun) {
        published.release = release;
        save();
        console.log(`${book.title}, ${release}: ${published.collection}`);
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch(error => {
        console.error(error.message);
        process.exit(1);
    });
}
