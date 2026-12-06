import { readFileSync } from 'node:fs';
import { passageAgain, passageIn } from '@didcid/memeplex';

// Where a response's passage holds in its target's source text, and where its
// quote is found again in another version's: docs/plans/memeplex-reference-1436.md,
// "Passages". python/keymaster/tests/test_memeplex_passage.py runs the same vectors.

interface Source {
    text?: string;
    bytes?: string;
}

interface Vectors {
    in: (Source & { name: string; passage: unknown; expect: { start: number; end: number } | null })[];
    again: (Source & { name: string; exact: unknown; expect: { start: number; end: number } | null })[];
}

const vectors: Vectors = JSON.parse(readFileSync(new URL('../fixtures/passage-vectors.json', import.meta.url), 'utf8'));

function sourceOf({ text, bytes }: Source): Uint8Array | string {
    return text ?? Uint8Array.from(Buffer.from(bytes!, 'hex'));
}

describe('passageIn', () => {
    it.each(vectors.in.map(each => [each.name, each] as const))('%s', (_, { passage, expect: expected, ...source }) => {
        expect(passageIn(sourceOf(source), passage) ?? null).toStrictEqual(expected);
    });

    it('reads a body as bytes and a text as its UTF-8 encoding', () => {
        const text = 'naïve 😀';
        const passage = { start: 7, end: 11, exact: '😀' };

        expect(passageIn(text, passage)).toStrictEqual({ start: 7, end: 11 });
        expect(passageIn(new TextEncoder().encode(text), passage)).toStrictEqual({ start: 7, end: 11 });
    });
});

describe('passageAgain', () => {
    it.each(vectors.again.map(each => [each.name, each] as const))('%s', (_, { exact, expect: expected, ...source }) => {
        expect(passageAgain(sourceOf(source), exact) ?? null).toStrictEqual(expected);
    });

    it('finds a range where the passage holds', () => {
        for (const { exact, expect: expected, ...source } of vectors.again.filter(each => each.expect)) {
            expect(passageIn(sourceOf(source), { ...expected, exact })).toStrictEqual(expected);
        }
    });

    it('takes time in proportion to the source on a source that defeats a naive search', () => {
        const source = 'a'.repeat(1_000_000);
        const exact = `${'a'.repeat(999)}b`;
        const started = Date.now();

        expect(passageAgain(source, exact)).toBeUndefined();
        expect(passageAgain(`${source}${exact}`, exact)).toStrictEqual({ start: 1_000_000, end: 1_001_000 });
        expect(Date.now() - started).toBeLessThan(2000);
    });
});
