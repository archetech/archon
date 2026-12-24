import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { routeOf } from '../route';
import { plain, short, SITE, tabTitle } from '../title';
import type { Publication } from '../api';

// The cases the service runs too (`tests/memepool/pages.test.ts`): the title
// the service writes into the head of the page at each address, which the
// pages give the tab when the reader goes there.
interface TitleCases {
    site: string;
    publications: Record<string, Pick<Publication, 'state' | 'memeplex'>>;
    names: Record<string, string>;
    blocked: string[];
    cases: { path: string; title: string }[];
}

const titleCases: TitleCases = JSON.parse(readFileSync(join(process.cwd(), '..', '..', 'tests', 'fixtures', 'memepool-titles.json'), 'utf8'));

// What the pages read for an address, as the fixture's indexer and service give it.
function aboutAt(path: string) {
    const listed = (did: unknown) => titleCases.blocked.includes(String(did));
    const name = (did: string) => (listed(did) ? undefined : titleCases.names[did]);
    const route = routeOf(new URL(`/${path}`, 'https://site.example'));
    const publication = (did: string) => {
        const shown = titleCases.publications[did];

        return shown && !listed(did) && !listed(shown.memeplex?.author) ? shown : undefined;
    };

    if (route && 'publication' in route) {
        const shown = publication(route.reply ?? route.publication);

        return { route, about: shown?.state === 'published' && shown.memeplex ? { title: shown.memeplex.title, name: name(shown.memeplex.author) } : undefined };
    }
    if (route && 'author' in route) {
        return { route, about: { name: name(route.author) } };
    }
    if (route && 'published' in route) {
        const shown = publication(route.published);

        return { route, about: shown?.state === 'published' && shown.memeplex?.kind === 'feed' ? { title: shown.memeplex.title } : undefined };
    }

    return { route, about: undefined };
}

describe('the title of the tab', () => {
    it('is for the site the service names', () => {
        expect(SITE).toBe(titleCases.site);
    });

    it.each(titleCases.cases)('is what the service writes for $path', ({ path, title }) => {
        const { route, about } = aboutAt(path);

        expect(tabTitle(route, about)).toBe(title);
    });

    it('is the site\'s name while what a page shows is not known', () => {
        expect(tabTitle({ publication: 'did:cid:x' })).toBe(SITE);
        expect(tabTitle({ author: 'did:cid:x' })).toBe(SITE);
        expect(tabTitle({ published: 'did:cid:x' })).toBe(SITE);
    });

    it('keeps a title as written, and makes what cannot be printed, and every run of space, one space', () => {
        expect(plain('a_b *c* ~d~ `e`')).toBe('a_b *c* ~d~ `e`');
        expect(plain('  A\ttitle\n  with   space\u0007 ')).toBe('A title with space');
        expect(plain(undefined)).toBe('');
        expect(short('a'.repeat(61), 60)).toBe(`${'a'.repeat(59)}…`);
    });
});
