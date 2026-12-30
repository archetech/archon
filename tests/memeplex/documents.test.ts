// The documents a feed's or a collection's `content` refers to, read by the
// shared vectors that python/keymaster/tests/test_memeplex_documents.py also
// runs, so that both Keymasters refuse the same documents.
import { readFileSync } from 'node:fs';
import { COLLECTION_LIMIT, readCollectionOrWhy, readFeed, readFeedOrWhy } from '@didcid/memeplex';

interface Case { name: string; text: string; problem: string | null }

const vectors = JSON.parse(readFileSync('tests/fixtures/memeplex-document-vectors.json', 'utf8')) as { collection: Case[]; feed: Case[] };
const problemOf = (read: object): string | null => ('problem' in read ? (read as { problem: string }).problem : null);

describe('a collection\'s document', () => {
    it.each(vectors.collection.map(each => [each.name, each] as const))('%s', (_name, { text, problem }) => {
        expect(problemOf(readCollectionOrWhy(text))).toBe(problem);
    });

    it('is at most COLLECTION_LIMIT bytes', () => {
        const text = (padding: number) => JSON.stringify({ collection: 1, entries: [], text: 'x'.repeat(padding) });
        const fits = COLLECTION_LIMIT - text(0).length;

        expect(problemOf(readCollectionOrWhy(text(fits)))).toBeNull();
        expect(problemOf(readCollectionOrWhy(text(fits + 1)))).toBe(`a collection's document is at most ${COLLECTION_LIMIT} bytes`);
    });
});

describe('a published feed\'s document', () => {
    it.each(vectors.feed.map(each => [each.name, each] as const))('%s', (_name, { text, problem }) => {
        expect(problemOf(readFeedOrWhy(text))).toBe(problem);
    });

    it('keeps only its title and lists', () => {
        const did = 'did:cid:bagaaierafollowedaaaaaaaaaaaaaaaaaaaaaaaaaa';

        expect(readFeed(JSON.stringify({ feed: 1, title: 'T', follows: [did], hides: [], labellers: [], hideLabels: ['spam'], includes: [did], later: 1 })))
            .toEqual({ feed: 1, title: 'T', follows: [did], hides: [], labellers: [], hideLabels: ['spam'] });
        expect(readFeed('{}')).toBeUndefined();
    });
});
