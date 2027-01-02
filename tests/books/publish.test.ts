import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { BODY_LIMIT, readCollectionOrWhy } from '@didcid/memeplex';
import { book, books } from '../../scripts/book.mjs';
import { contents, publication } from '../../scripts/publish-book.mjs';

// What scripts/publish-book.mjs would publish of each book as it is here. The
// script itself is run by hand, since it signs and anchors what it publishes.

const CODE = /^(`{3,})[^\n]*\n[\s\S]*?^\1$/gm;

describe.each(books().map((name: string) => [name, book(name)] as const))('the publication of %s', (name, source) => {
    const read = (file: string) => readFileSync(path.join(source.dir, file), 'utf-8');
    const published = publication(name, 'v1.2.3', read);

    it('has its title page and every chapter, in order, with a title and a summary', () => {
        expect(published.title).toBe(source.title);
        expect(published.chapters.map(({ chapter }: { chapter: string }) => chapter)).toEqual(['README', ...source.chapters()]);
        for (const { chapter, title, summary, body } of published.chapters) {
            if (chapter !== 'README') {
                expect(read(`${chapter}.md`).startsWith(`# ${title}\n`)).toBe(true);
            }
            expect(summary).not.toBe('');
            expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(BODY_LIMIT);
        }
    });

    it('names its DIDs in the book, and not in what it publishes', () => {
        // A book that is not published yet has no record, and names none.
        const record = existsSync(path.join(source.source, 'published.json')) ? JSON.parse(read('source/published.json')) : { chapters: {} };
        // The title page and the whole book name the collection.
        const dids = { ...record.chapters, README: record.collection, [name]: record.collection };

        for (const page of ['README', ...source.chapters(), name]) {
            const did = dids[page];
            const lines = read(`${page}.md`).match(/^\*Memeplex edition \(.*$/gm) ?? [];

            expect(lines).toEqual(did ? [`*Memeplex edition (${record.release}): [${did}](https://4tress.org/memepool/p/${did})*`] : []);
        }
        for (const { chapter, original, body } of published.chapters) {
            const page = chapter === 'README' ? '' : `${chapter}.html`;

            expect(original).toBe(`https://archetech.com/archon/books/${name}/${page}`);
            expect(body).not.toContain('Memeplex edition (');
        }
    });

    it('links only to addresses a reader elsewhere can follow, and changes no code', () => {
        for (const { chapter, body } of published.chapters) {
            const links = [...body.replace(CODE, '').matchAll(/\]\(([^)\s]+)\)/g)].map(([, address]) => address);
            expect(links.filter((address: string) => !address.startsWith('https://'))).toEqual([]);
            expect(body.match(CODE)).toEqual(read(`${chapter}.md`).match(CODE));
        }
    });

    it('has a collection document that follows the rules', () => {
        const dids = Object.fromEntries(['README', ...source.chapters()].map((chapter: string, index: number) =>
            [chapter, `did:cid:bagaaiera${'a'.repeat(51)}${'bcdefghijklmnopqrstuvwxyz'[index]}`]));
        const document = readCollectionOrWhy(contents(published, dids));

        expect(document).toEqual({
            collection: 1,
            entries: published.chapters.map(({ chapter, title }: { chapter: string, title: string }) => ({ did: dids[chapter], title })),
        });
    });
});
