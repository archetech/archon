import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render } from '@testing-library/react';
import Markdown, { align, settled } from '../Markdown';
import { exactText, offsetsIn, passageAgain, passageIn } from '../passage';

// Passages of a response's target: docs/plans/memeplex-reference-1436.md,
// "Passages". The pages carry their own copy of the reader's rule, which runs
// the vectors that the reference in packages/memeplex runs.

interface Source {
    text?: string;
    bytes?: string;
}

interface Vectors {
    in: (Source & { name: string; passage: unknown; expect: { start: number; end: number } | null })[];
    again: (Source & { name: string; exact: unknown; expect: { start: number; end: number } | null })[];
}

// The tests are run from the pages' directory.
const vectors: Vectors = JSON.parse(readFileSync(join(process.cwd(), '..', '..', 'tests', 'fixtures', 'passage-vectors.json'), 'utf8'));

function sourceOf({ text, bytes }: Source): Uint8Array | string {
    return text ?? Uint8Array.from(Buffer.from(bytes!, 'hex'));
}

describe('the pages\' copy of passageIn', () => {
    it.each(vectors.in.map(each => [each.name, each] as const))('%s', (_, { passage, expect: expected, ...source }) => {
        expect(passageIn(sourceOf(source), passage) ?? null).toStrictEqual(expected);
    });
});

describe('the pages\' copy of passageAgain', () => {
    it.each(vectors.again.map(each => [each.name, each] as const))('%s', (_, { exact, expect: expected, ...source }) => {
        expect(passageAgain(sourceOf(source), exact) ?? null).toStrictEqual(expected);
    });
});

describe('offsets in a text', () => {
    // One-, two-, three- and four-byte characters, and a pair of UTF-16 code units.
    const text = 'a é € 😀 z';
    const offsets = offsetsIn(text);

    it('counts the bytes of the UTF-8 encoding before each code unit', () => {
        const bytes = new TextEncoder().encode(text);

        for (let at = 0; at <= text.length; at += 1) {
            const counted = offsets.toBytes(at);

            if (counted !== undefined) {
                expect(counted).toBe(new TextEncoder().encode(text.slice(0, at)).length);
                expect(offsets.toUtf16(counted)).toBe(at);
            }
        }
        expect(offsets.toBytes(text.length)).toBe(bytes.length);
        expect(offsets.toUtf16(bytes.length)).toBe(text.length);
    });

    it('gives nothing inside a character, or outside the text', () => {
        const pair = text.indexOf('😀');
        const euro = new TextEncoder().encode(text.slice(0, text.indexOf('€'))).length;

        // Between the two halves of the pair.
        expect(offsets.toBytes(pair + 1)).toBeUndefined();
        expect(offsets.toBytes(pair + 2)).toBe(offsets.toBytes(pair)! + 4);
        // Inside the bytes of a character.
        expect(offsets.toUtf16(euro + 1)).toBeUndefined();
        expect(offsets.toUtf16(euro + 2)).toBeUndefined();
        expect(offsets.toUtf16(euro + 3)).toBe(text.indexOf('€') + 1);
        expect(offsets.toBytes(-1)).toBeUndefined();
        expect(offsets.toBytes(text.length + 1)).toBeUndefined();
        expect(offsets.toUtf16(1000)).toBeUndefined();
    });

    it('counts a lone surrogate as the three bytes TextEncoder writes for it', () => {
        const lone = `x${String.fromCharCode(0xd800)}y`;

        expect(offsetsIn(lone).toBytes(2)).toBe(4);
        expect(offsetsIn(lone).toUtf16(4)).toBe(2);
    });

    it('decodes a body exactly, keeping a leading byte order mark, and not one that is not UTF-8', () => {
        expect(exactText(Uint8Array.from([0xef, 0xbb, 0xbf, 0x61]))).toBe('﻿a');
        expect(exactText(Uint8Array.from([0x61, 0xff]))).toBeUndefined();
    });
});

describe('a text node matched with the source it came from', () => {
    it('skips the backslash of an escape and the spaces trimmed around a line ending', () => {
        expect(align('a*b', 'a\\*b')).toStrictEqual([0, 2, 3, 4]);
        expect(align('one\ntwo', 'one  \n   two')).toStrictEqual([0, 1, 2, 5, 9, 10, 11, 12]);
    });

    it('cannot match a character reference', () => {
        expect(align('a&b', 'a&amp;b')).toBeUndefined();
    });
});

describe('settling dollars', () => {
    it('says where it added each backslash', () => {
        const { text, added } = settled('It costs $5 and $$6, and $x$ is math.');

        expect(text).toBe('It costs \\$5 and \\$\\$6, and $x$ is math.');
        expect(added.map(at => text.charAt(at))).toStrictEqual(['\\', '\\', '\\']);
        expect(added.map(at => text.charAt(at + 1))).toStrictEqual(['$', '$', '$']);
    });
});

// Marks a passage given in bytes in a text, as the open post does.
const marking = (text: string, ...passages: { start: number; end: number; labels?: string[] }[]) => {
    const offsets = offsetsIn(text);
    const marks = passages.map((each, index) => ({ id: `m${index}`, start: offsets.toUtf16(each.start)!, end: offsets.toUtf16(each.end)!, ...(each.labels ? { labels: each.labels } : {}) }));

    return render(<Markdown text={text} marks={marks} />).container;
};
const byteRange = (text: string, words: string, from = 0) => {
    const at = text.indexOf(words, from);
    const before = new TextEncoder().encode(text.slice(0, at)).length;

    return { start: before, end: before + new TextEncoder().encode(words).length };
};
const markedIn = (page: HTMLElement) => [...page.querySelectorAll('mark.passage')].map(each => each.textContent).join('|');

describe('a passage marked in the text', () => {
    it('marks the words of plain text and nothing else', () => {
        const text = 'Every post on Memepool is a DID.';
        const page = marking(text, byteRange(text, 'Memepool is'));

        expect(markedIn(page)).toBe('Memepool is');
        expect(page.textContent).toBe(text);
    });

    it('marks words in a heading, in emphasis and in a list', () => {
        const text = '# On DIDs\n\nSome *slanted words* here.\n\n- first item\n- second item\n';
        const page = marking(text, byteRange(text, 'DIDs'), byteRange(text, 'slanted wo'), byteRange(text, 'second'));

        expect(page.querySelector('h1 mark')?.textContent).toBe('DIDs');
        expect(page.querySelector('em mark')?.textContent).toBe('slanted wo');
        expect(page.querySelectorAll('li')[1].querySelector('mark')?.textContent).toBe('second');
        expect(markedIn(page)).toBe('DIDs|slanted wo|second');
    });

    it('marks across emphasis and across two paragraphs, leaving out the Markdown between', () => {
        const text = 'One *two* three.\n\nFour five.';
        const page = marking(text, byteRange(text, 'two* three.\n\nFour'));

        expect(markedIn(page)).toBe('two| three.|Four');
        expect(page.querySelectorAll('p')).toHaveLength(2);
    });

    it('counts bytes, not code units, in text with characters of several bytes', () => {
        const text = 'Naïve café: 😀 and € are here.';
        const page = marking(text, byteRange(text, '😀 and €'));

        expect(markedIn(page)).toBe('😀 and €');
    });

    it('places a passage by the text as written where dollars that are not math are escaped before parsing', () => {
        const text = 'It costs $5 and $10, and $x^2$ is math. Then the end.';
        const page = marking(text, byteRange(text, 'and $10'), byteRange(text, 'the end'));

        // Rendered as before, with the prices as text and the math by KaTeX.
        expect(page.querySelectorAll('.katex')).toHaveLength(1);
        expect(page.textContent).toContain('It costs $5 and $10, and ');
        expect(markedIn(page)).toBe('and $10|the end');
    });

    it('marks all of a piece of math that a passage touches, which KaTeX still renders', () => {
        const text = 'Known as $E=mc^2$ by all.\n\n$$\n\\int x\n$$\n';
        const page = marking(text, byteRange(text, 'as $E'), byteRange(text, 'int'));
        const marks = [...page.querySelectorAll('mark.passage')];

        expect(page.querySelectorAll('.katex')).toHaveLength(2);
        expect(marks[0].textContent).toBe('as ');
        expect(marks[1].querySelector('.katex')).not.toBeNull();
        expect(marks[2].querySelector('.katex-display')).not.toBeNull();
        expect(marks[2].classList.contains('block')).toBe(true);
    });

    it('marks all of code that a passage touches, and nothing for a passage in a link\'s address', () => {
        const text = 'Run `npm test` or see [the docs](https://example.org/docs).';
        const page = marking(text, byteRange(text, 'test` or'), byteRange(text, 'example'));

        expect(markedIn(page)).toBe('npm test| or');
        expect(page.querySelector('mark code')?.textContent).toBe('npm test');
        expect(page.querySelector('a')?.getAttribute('href')).toBe('https://example.org/docs');
    });

    it('shows the labels on a passage where it ends', () => {
        const text = 'This claim is disputed by some.';
        const page = marking(text, { ...byteRange(text, 'This claim'), labels: ['disputed'] });

        expect(page.querySelector('mark + .passage-label')?.textContent).toBe('disputed');
    });

    it('marks nothing of a text it is not given passages for', () => {
        const page = render(<Markdown text="Every post is a DID." />).container;

        expect(page.querySelector('mark, [data-t], [data-s]')).toBeNull();
    });

    it('tells what is under a mark that is clicked', () => {
        const text = 'Every post is a DID.';
        const onMark = vi.fn();
        const { container } = render(<Markdown text={text} marks={[{ id: 'a', start: 0, end: 5 }, { id: 'b', start: 3, end: 10 }]} onMark={onMark} />);

        fireEvent.click(container.querySelectorAll('mark.passage')[1]);
        expect(onMark).toHaveBeenLastCalledWith(['a', 'b']);
    });

    it('splits a long text among many passages without looking at every passage for each character', () => {
        const text = 'word '.repeat(20000);
        let reads = 0;
        // Each passage counts how often its start is read.
        const marks = Array.from({ length: 200 }, (_, index) => {
            const start = index * 400;

            return {
                id: `m${index}`,
                get start() { reads += 1; return start; },
                end: start + 300,
            };
        });
        const { container } = render(<Markdown text={text} marks={marks} />);

        expect(container.querySelectorAll('mark.passage')).toHaveLength(200);
        // A scan of every passage at each character reads a start millions of times.
        expect(reads).toBeLessThan(10000);
    });

    it('opens a mark on a click or a key, and not when it is only focused', () => {
        const text = 'Every post is a DID.';
        const onMark = vi.fn();
        const { container } = render(<Markdown text={text} marks={[{ id: 'a', start: 0, end: 5 }]} onMark={onMark} />);
        const mark = container.querySelector<HTMLElement>('mark.passage')!;

        mark.focus();
        expect(document.activeElement).toBe(mark);
        expect(onMark).not.toHaveBeenCalled();
        fireEvent.keyDown(mark, { key: ' ' });
        expect(onMark).toHaveBeenCalledWith(['a']);
    });

    it('makes the first mark of a passage a named button, one tab stop, and the rest plain marks', () => {
        const text = 'One *two* three.';
        const marks = [{ id: 'a', start: 1, end: 13, name: 'Show 2 replies on this passage' }];
        const pressable = render(<Markdown text={text} marks={marks} onMark={vi.fn()} />).container;
        const all = [...pressable.querySelectorAll('mark.passage')];

        expect(all.map(each => each.textContent)).toStrictEqual(['ne ', 'two', ' thr']);
        expect(all.map(each => [each.getAttribute('role'), each.getAttribute('tabindex'), each.getAttribute('aria-label')])).toStrictEqual([
            ['button', '0', 'Show 2 replies on this passage'],
            [null, null, null],
            [null, null, null],
        ]);

        // Marks that cannot be pressed are plain marks.
        const plain = render(<Markdown text={text} marks={marks} />).container;
        expect([...plain.querySelectorAll('mark.passage')].some(each => each.hasAttribute('role') || each.hasAttribute('tabindex'))).toBe(false);
    });

    it('takes Enter and Space on a mark, and leaves them to a link inside one', () => {
        // An image is marked whole, and is shown as a link.
        const text = 'See ![the chart](https://example.com/chart.png) here.';
        const onMark = vi.fn();
        const { container } = render(<Markdown text={text} marks={[{ id: 'a', start: 0, end: text.length }]} onMark={onMark} />);
        const link = container.querySelector('a')!;

        expect(link.closest('mark.passage')).not.toBeNull();
        // fireEvent returns false where the default was prevented.
        expect(fireEvent.keyDown(link, { key: 'Enter' })).toBe(true);
        expect(fireEvent.keyDown(link, { key: ' ' })).toBe(true);
        expect(onMark).not.toHaveBeenCalled();

        expect(fireEvent.keyDown(link.closest('mark.passage')!, { key: 'Enter' })).toBe(false);
        expect(onMark).toHaveBeenCalledWith(['a']);
    });
});

// Selects from one place to another in what is shown and lets the text be told.
const selecting = (root: HTMLElement, from: [Node, number], to: [Node, number]) => {
    const range = document.createRange();

    range.setStart(...from);
    range.setEnd(...to);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    fireEvent.mouseUp(root.querySelector('.markdown')!);
};
const textIn = (root: HTMLElement, words: string) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);

    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent?.includes(words)) {
            return node;
        }
    }
    throw new Error(`no text ${words}`);
};

describe('a selection in the text', () => {
    const selected = (text: string, select: (root: HTMLElement) => void) => {
        const onSelect = vi.fn();
        const { container } = render(<Markdown text={text} onSelect={onSelect} />);

        select(container);

        const range = onSelect.mock.lastCall?.[0] as { start: number; end: number } | undefined;

        return range && text.slice(range.start, range.end);
    };

    it('is the text as written between its ends, Markdown and all', () => {
        const text = 'One *two* three.\n\nFour five.';
        const got = selected(text, root => selecting(root, [textIn(root, 'two'), 1], [textIn(root, 'Four'), 2]));

        expect(got).toBe('wo* three.\n\nFo');
    });

    it('counts the characters of several bytes as they were written', () => {
        const text = 'Naïve café: 😀 and € are here.';
        const got = selected(text, root => {
            const node = textIn(root, 'Naïve');

            selecting(root, [node, node.textContent!.indexOf('😀')], [node, node.textContent!.indexOf('€') + 1]);
        });

        expect(got).toBe('😀 and €');
    });

    it('ends at the end of the last character selected, before an escape that follows it', () => {
        const text = 'a\\*b';
        const got = selected(text, root => {
            const node = textIn(root, 'a*b');

            selecting(root, [node, 0], [node, 1]);
        });

        expect(got).toBe('a');
    });

    it('takes the backslashes the author wrote and none that were added', () => {
        const text = 'It costs $5 and \\* a star.';
        const got = selected(text, root => {
            const node = textIn(root, 'costs');

            selecting(root, [node, node.textContent!.indexOf('$')], [node, node.textContent!.indexOf('a star')]);
        });

        expect(got).toBe('$5 and \\* ');
    });

    it('takes in all of math or code where it starts or ends inside it', () => {
        const text = 'Known as $E=mc^2$ by all, and `npm test` too.';
        const got = selected(text, root => {
            const inMath = root.querySelector('.katex')!;
            const tail = textIn(root, ' too.');

            selecting(root, [inMath.querySelector('.mord')!.firstChild!, 0], [tail, 0]);
        });

        expect(got).toBe('$E=mc^2$ by all, and `npm test`');
    });

    it('is nothing where it is collapsed', () => {
        const got = selected('Every post.', root => selecting(root, [textIn(root, 'Every'), 2], [textIn(root, 'Every'), 2]));

        expect(got).toBeUndefined();
    });
});
