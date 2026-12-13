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

    it('leaves out a whole HTML block over several lines, a script and a comment among them', () => {
        const markdown = [
            'Before.',
            '<script>',
            'const hidden = "script";',
            '',
            `![no](v:${V})`,
            '</script>',
            '<!--',
            'a hidden comment',
            '',
            `![no](v:${V})`,
            '-->',
            '<div>',
            'hidden in a div',
            '',
            'After.',
            `![yes](v:${W})`,
        ].join('\n');
        const lead = leadOf(markdown);

        expect(excerptOf(lead)).toBe('Before. After.');
        expect(lead.image).toStrictEqual({ version: W, words: 'yes' });
        // A block that closes on its first line is that line alone.
        expect(excerpt('<!-- a comment -->\nText.')).toBe('Text.');
        expect(excerpt('<script>x</script>\nText.')).toBe('Text.');
    });

    it('keeps the text of a paragraph that begins with an inline tag, without its tags', () => {
        expect(excerpt('<span>Opening words</span> continue here.')).toBe('Opening words continue here.');
        expect(excerpt('<em>Stressed</em> words.\n\n<div>\nhidden\n</div>')).toBe('Stressed words.');
        // A line that is a single tag starts a block, but not inside a paragraph.
        expect(excerpt('<span>\nhidden\n\nShown.')).toBe('Shown.');
        expect(excerpt('Text\n<span>\nmore text.')).toBe('Text more text.');
    });

    it('reads a body of many unclosed openers in linear time', () => {
        const started = Date.now();

        for (const body of ['![a'.repeat(100_000), `${'![a]'.repeat(100_000)}`, `${'\\![a'.repeat(100_000)}`, '`'.repeat(1) + ' `x'.repeat(100_000), `# ${'[a'.repeat(100_000)}`, `a${' '.repeat(100_000)}b`, `# a${' '.repeat(100_000)}b`, `a\n${' '.repeat(100_000)}=`, `<span${' '.repeat(100_000)}b`]) {
            leadOf(body);
        }
        expect(Date.now() - started).toBeLessThan(2000);
    });

    it('keeps a bounded lead of a long body, across paragraphs and headings', () => {
        const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
        const length = (markdown: string) => leadOf(markdown).blocks.reduce((sum, block) => sum + block.text.length, 0);
        const bound = 3 * EXCERPT_LENGTH;

        expect(length(words(10_000))).toBeLessThanOrEqual(bound);
        expect(length(Array.from({ length: 200 }, () => words(30)).join('\n\n'))).toBeLessThanOrEqual(bound);
        expect(length(Array.from({ length: 200 }, () => `# ${words(30)}`).join('\n'))).toBeLessThanOrEqual(bound);
        expect(length(Array.from({ length: 200 }, () => `${words(30)}\n===`).join('\n\n'))).toBeLessThanOrEqual(bound);
        // The excerpt is cut as before, and an image after the text is still found.
        expect(excerpt(words(10_000))!.endsWith('…')).toBe(true);
        expect(leadOf(`${words(10_000)}\n\n![late](v:${V})`).image).toStrictEqual({ version: V, words: 'late' });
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

    it('is not taken from code or an escaped image', () => {
        expect(leadOf(`Text.\n\n    ![x](v:${V})\n\n![real](v:${W})`).image).toStrictEqual({ version: W, words: 'real' });
        expect(leadOf(`Write \`![x](v:${V})\` to embed. ![real](v:${W})`).image).toStrictEqual({ version: W, words: 'real' });
        expect(leadOf(`Write \`\`![x](v:${V})\`\` too.\n\n![real](v:${W})`).image).toStrictEqual({ version: W, words: 'real' });
        expect(leadOf(`\\![x](v:${V}) and ![real](v:${W})`).image).toStrictEqual({ version: W, words: 'real' });
    });

    it('keeps at most 200 code points of the words, never half of a pair', () => {
        const words = (text: string) => leadOf(`![${text}](v:${V})`).image!.words;

        expect(Array.from(words('a'.repeat(250_000)))).toHaveLength(200);
        expect(words(`${'a'.repeat(199)}😀😀`)).toBe(`${'a'.repeat(199)}😀`);
        expect(words('😀'.repeat(300))).toBe('😀'.repeat(200));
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
