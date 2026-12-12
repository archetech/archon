import { EXCERPT_LENGTH, excerptOf, leadOf, previewOf } from '@didcid/memeplex';

const V = `b${'a'.repeat(40)}`;
const W = `b${'c'.repeat(40)}`;
const excerpt = (markdown: string, title?: string) => excerptOf(leadOf(markdown), title);

describe('an excerpt of a body', () => {
    it('is plain text, with the Markdown taken out', () => {
        const markdown = [
            '## Part one',
            '',
            'Some *emphasis*, **strong**, ~~struck~~, `code`, a [link](https://example.org) and a [reference][r].',
            '',
            '> A quote, and <span>HTML</span>.',
            '',
            '- one',
            '- two',
            '',
            '```js',
            'const hidden = true;',
            '```',
            '',
            '$$',
            'x^2',
            '$$',
            '',
            'Math $a + b$ is left out, and $5 is not math.',
            '',
            `![An image](v:${V}) and ![other](https://example.org/a.png) are left out.`,
            '',
            '<div>a block of HTML</div>',
            '',
            '[r]: https://example.org/r',
        ].join('\n');

        expect(excerpt(markdown)).toBe('Part one Some emphasis, strong, struck, code, a link and a reference. A quote, and HTML. one two Math is left out, and $5 is not math. and are left out.');
    });

    it('skips a first heading that repeats the title, whatever its case and punctuation', () => {
        expect(excerpt('# Which Way Is Up?\n\nThe first paragraph.', 'Which way is up')).toBe('The first paragraph.');
        expect(excerpt('Which Way Is Up\n===\n\nThe first paragraph.', 'Which Way Is Up')).toBe('The first paragraph.');
        // A heading that is not the title is kept, as is the title's heading further down.
        expect(excerpt('# Introduction\n\nText.', 'Which Way Is Up')).toBe('Introduction Text.');
        expect(excerpt('Text.\n\n# Which Way Is Up', 'Which Way Is Up')).toBe('Text. Which Way Is Up');
    });

    it('is cut at a word boundary and ends with an ellipsis', () => {
        const words = Array.from({ length: 100 }, (_, i) => `word${i}`).join(' ');
        const cut = excerpt(words)!;

        expect(cut.endsWith('…')).toBe(true);
        expect(Array.from(cut).length).toBeLessThanOrEqual(EXCERPT_LENGTH + 1);
        expect(words.startsWith(cut.slice(0, -1))).toBe(true);
        expect(words[cut.length - 1]).toBe(' ');
        // Punctuation before the cut is dropped.
        expect(excerpt(`${'a '.repeat(139)}b, c d`)).toBe(`${'a '.repeat(139)}b…`);
        // A single word longer than an excerpt is cut where the excerpt ends.
        expect(excerpt('x'.repeat(400))).toBe(`${'x'.repeat(EXCERPT_LENGTH)}…`);
        // A short text is whole.
        expect(excerpt('Short.')).toBe('Short.');
    });

    it('is nothing for a body with no text', () => {
        expect(excerpt('')).toBeUndefined();
        expect(excerpt('```\ncode only\n```')).toBeUndefined();
        expect(excerpt('# Title', 'Title')).toBeUndefined();
    });
});

describe('the first image of a body', () => {
    it('is the first embed outside code, in either form', () => {
        expect(leadOf(`![*Cover*](did:cid:abc?versionId=${V})\n\n![b](v:${W})`).image).toStrictEqual({ did: 'did:cid:abc', version: V, words: 'Cover' });
        expect(leadOf(`\`\`\`\n![a](v:${V})\n\`\`\`\n\n![b](v:${W})`).image).toStrictEqual({ version: W, words: 'b' });
    });

    it('is never an address to load', () => {
        expect(leadOf('![a](https://example.org/a.png)').image).toBeUndefined();
        expect(leadOf(`![a](did:cid:abc?versionId=${V}&x=1)`).image).toBeUndefined();
        expect(leadOf('[not an image](v:' + V + ')').image).toBeUndefined();
    });

    it('is found past the text an excerpt keeps', () => {
        const long = Array.from({ length: 40 }, () => 'A paragraph of some length that fills the excerpt.').join('\n\n');

        expect(leadOf(`${long}\n\n![late](v:${V})`).image).toStrictEqual({ version: V, words: 'late' });
    });
});

describe('a preview', () => {
    it('has an excerpt, an image, both, or is nothing', () => {
        expect(previewOf(leadOf(`Text.\n\n![a](v:${V})`))).toStrictEqual({ excerpt: 'Text.', image: { version: V, words: 'a' } });
        expect(previewOf(leadOf(`# T\n\n![a](v:${V})`), 'T')).toStrictEqual({ image: { version: V, words: 'a' } });
        expect(previewOf(leadOf('Text.'))).toStrictEqual({ excerpt: 'Text.' });
        expect(previewOf(leadOf('# T'), 'T')).toBeUndefined();
    });
});
