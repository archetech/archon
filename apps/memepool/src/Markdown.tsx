import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { recordingType } from './api';
import type { EmbeddedFile } from './api';
import { viewFrom } from './ImageViewer';
import PdfView from './PdfView';
import { pathOf } from './route';
import { pausePlaying, showOnly, shownNoLonger } from './showing';

export { pausePlaying };

// Text as Memeplex says a client shows it: docs/plans/memeplex-reference-1436.md,
// "Text formatting". It is GitHub Flavored Markdown, and it is written by
// strangers, so three of that section's rules are about what is not done:
//
// - No raw HTML. The renderer builds elements from the Markdown and has no way
//   to make one from HTML in it, which is shown as the text it is.
// - Safe links only: `https:` and `did:`. Anything else is shown as its text.
// - Nothing is loaded from elsewhere. An image at an `https:` address would be
//   fetched by every reader's browser, which tells its host who is reading, so
//   it is shown as a link the reader may follow.
//
// An embed is an image whose address is a `did:` URL that names a version,
// `![words](did:cid:…?versionId=…)`, or the version ID alone after `v:`,
// `![words](v:…)`. The short form is resolved through the node, which gives
// the DID that version belongs to. What an embed shows depends on what the DID is.
// An object is shown as a card, with what that version said. An image asset is
// shown as the image, which the pages' own service serves. A file asset is
// shown as a card with its name, type and size, and a link that downloads it;
// nothing in the file is read or shown. A file asset of a type of audio or
// video in `RECORDING_TYPES` is a recording, whose card also has a Play button:
// nothing of it is read until the reader presses Play. A PDF's card has a View
// button, which shows it in the page, read only then. Anything else, and a
// DID with no version, is shown by its words.
//
// Math is written as it is in Pandoc, Jupyter and GitHub: between single
// dollars in a line, between double dollars set apart, and in a fenced block
// marked `math`. It is LaTeX, which KaTeX renders to elements, with the
// commands that reach outside the math turned off. Math that cannot be
// rendered is shown as it was written.

const scheme = (url: string) => /^([a-z][a-z0-9+.-]*):/i.exec(url.trim())?.[1].toLowerCase();

// The address as it may be used, or nothing for one that may not.
export function safeUrl(url: string): string {
    const named = scheme(url);

    return named === 'https' || named === 'did' ? url.trim() : '';
}

// What an embed is of, where an address is one an embed can have: a DID and a
// version of it, and nothing more, or `v:` and a version ID and nothing more.
// The short form gives no DID; the node is asked for it when the embed is shown.
export function embedOf(url: string): { did?: string; version: string } | undefined {
    const trimmed = url.trim();
    const full = /^(did:[a-z0-9]+:[A-Za-z0-9._:%-]+)\?versionId=([A-Za-z0-9]+)$/.exec(trimmed);

    if (full) {
        return { did: full[1], version: full[2] };
    }

    const short = /^v:(b[a-z2-7]{20,})$/.exec(trimmed);

    return short ? { version: short[1] } : undefined;
}

// How many embeds of one text are shown as what they are. The rest are shown
// by their words.
export const EMBED_LIMIT = 20;

// What shows an embed: the pages' way to an object at a version, to an image
// at one, and to a card for an object.
export interface Embedding {
    // The object as it was at the version, 'no-revision' where the version is
    // not in its history, and nothing where the DID is no object's.
    object: (did: string, version: string) => Promise<unknown | 'no-revision' | undefined>;
    // Where an image asset at a version is served from.
    image: (did: string, version: string) => string;
    // The DID a version belongs to, for an embed written in the short form.
    // Nothing where the node has no such version or cannot be reached. Without
    // it, a short-form embed cannot be shown.
    owner?: (version: string) => Promise<string | undefined>;
    // What a file asset at a version is, and nothing where the DID at that
    // version is no file asset, such as an image asset. Without it, an embed
    // that is no object is taken to be an image.
    file?: (did: string, version: string) => Promise<EmbeddedFile | undefined>;
    // Where a file asset is downloaded from, under its name.
    download?: (file: EmbeddedFile) => string;
    // Where a file asset that is a recording is played from, and nothing for
    // one whose type the pages do not play. Without it, every file is a
    // download.
    play?: (file: EmbeddedFile) => string | undefined;
    // Where a file asset that is a PDF is read from to be shown in the page,
    // and nothing for any other file. Without it, a PDF is a download.
    view?: (file: EmbeddedFile) => string | undefined;
    // The card for an object that `object` gave.
    // `version` is the version the embed names.
    card: (object: unknown, version: string) => ReactNode;
    // Counts the reads of what the text is shown in. An embed asks again at
    // each, and shows what it showed meanwhile. What a version was found to be
    // is kept for the page (`Api.revision`, `Api.fileAsset`), so only what was
    // not found because a read failed is read anew.
    read?: number;
    // While the node refuses reads for a time, a promise that settles when
    // that time is over; otherwise nothing. An image that fails to load then
    // is loaded again after it, since it was most likely refused too.
    resumed?: () => Promise<void> | undefined;
}

export const Embeds = createContext<Embedding | undefined>(undefined);

interface Node {
    type: string;
    value?: string;
    lang?: string | null;
    position?: { start: { offset?: number }; end: { offset?: number } };
    url?: string;
    alt?: string | null;
    identifier?: string;
    children?: Node[];
    data?: { hName?: string; hProperties?: Record<string, unknown>; hChildren?: Node[] };
}

// Lifts embeds out of the paragraphs they are written in, up to a number of
// them. A card is not something a paragraph can hold, so a paragraph with an
// embed in it is ended before the embed and taken up after. An embed anywhere
// else, in a heading, a table or the words of a link, stays where it is and is
// shown by its words.
//
// Without `lift`, the embeds are marked where they are, for text shown inside
// a card: there an image is shown as a thumbnail in its paragraph, and anything else by its words.
//
// An embed whose address `free` accepts is lifted without counting toward
// the limit: one the page already holds, which costs no read to show.
const liftEmbeds = (limit: number, lift = true, free?: (address: string) => boolean) => () => (tree: Node) => {
    let lifted = 0;
    // An image may give its address apart from itself, `![words][name]` with
    // `[name]: address` elsewhere in the text. It is the same image.
    const defined = new Map<string, string>();
    const define = (node: Node) => {
        if (node.type === 'definition' && node.identifier !== undefined && node.url !== undefined && !defined.has(node.identifier)) {
            defined.set(node.identifier, node.url);
        }
        node.children?.forEach(define);
    };
    const addressOf = (node: Node) =>
        (node.type === 'image' ? node.url : node.type === 'imageReference' ? defined.get(node.identifier ?? '') : undefined);
    const embeds = (node: Node) => embedOf(addressOf(node) ?? '') !== undefined;
    // Whether an embed is lifted: one that is free, or one more within the limit.
    const lifts = (node: Node) => {
        if (free?.(addressOf(node)!)) {
            return true;
        }
        if (lifted < limit) {
            lifted += 1;
            return true;
        }
        return false;
    };
    // The renderer's `urlTransform` empties an image's `src` when its scheme
    // is not one a link may use, which a `v:` address is not. The address is
    // passed in `data-embed`, which is not a URL attribute and is not
    // transformed; only an address that `embedOf` accepted is passed. The
    // position is kept so that a passage can mark the embed.
    const marked = (each: Node): Node => ({ type: 'image', url: addressOf(each), alt: each.alt, position: each.position, data: { ...each.data, hProperties: { ...each.data?.hProperties, 'data-embed': addressOf(each) } } });
    const walk = (parent: Node) => {
        // A node that holds nothing is given no list of what it holds: one
        // that is there and empty of meaning is read as a list by what follows.
        if (!parent.children) {
            return;
        }
        parent.children = parent.children.flatMap(child => {
            if (child.type !== 'paragraph' || !child.children?.some(embeds)) {
                walk(child);
                return [child];
            }
            if (!lift) {
                return [{ ...child, children: child.children.map(each => (embeds(each) && lifts(each) ? marked(each) : each)) }];
            }

            const parts: Node[] = [];
            let run: Node[] = [];
            const end = () => {
                // White space alone between two embeds is no paragraph.
                if (run.some(each => each.type !== 'text' || (each as { value?: string }).value?.trim())) {
                    parts.push({ ...child, children: run });
                }
                run = [];
            };

            for (const each of child.children) {
                if (embeds(each) && lifts(each)) {
                    end();
                    parts.push(marked(each));
                }
                else {
                    run.push(each);
                }
            }
            end();

            return parts;
        });
    };

    define(tree);
    walk(tree);
};

// The longest math rendered, in characters of LaTeX. Longer is shown as written.
export const MATH_LIMIT = 4000;

const DOLLAR = String.fromCharCode(36);

// Says which dollars are math, before the text is read as Markdown.
//
// The parser takes any two dollars in a line for math, so a sentence naming
// two prices would be. The rule shared with Pandoc is narrower, and it is a
// rule about the dollars themselves, whatever Markdown is around them: a
// dollar opens math when something other than a space comes straight after
// it, and the next dollar closes that math when something other than a space
// comes straight before it and no digit after it. Math holds no dollar of its
// own, so a dollar is math only with the very next one, and only where both
// are as the rule says.
//
// Every other dollar is written with a backslash before it, which Markdown
// reads as the dollar alone. The parser is then left with the pairs that are
// math, and the text around them is Markdown as it would be anyway.
//
// Dollars in code, in math set apart on lines of its own, in HTML and in an
// address given apart from its link are left as they are: a backslash there
// would be shown.
//
// What is code is found by reading the text with no math in it, since a
// dollar before a span of code would otherwise be taken to open math that
// closes inside the span. Math set apart is found by reading it with math.
const plain = unified().use(remarkParse).use(remarkGfm);
const withMath = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

// The embeds of a text that are shown as what they are, in the order they are
// written: those `liftEmbeds` lifts, read as the text is read to be shown.
export function embedsShown(text: string): { did?: string; version: string }[] {
    const tree = withMath.parse(settled(text).text) as Node;
    const found: { did?: string; version: string }[] = [];
    const walk = (node: Node) => {
        const lifted = node.type === 'image' ? node.data?.hProperties?.['data-embed'] : undefined;
        const embed = typeof lifted === 'string' ? embedOf(lifted) : undefined;

        if (embed) {
            found.push(embed);
        }
        node.children?.forEach(walk);
    };

    liftEmbeds(EMBED_LIMIT)()(tree);
    walk(tree);

    return found;
}

const BACKSLASH = String.fromCharCode(92);

export function settleDollars(text: string): string {
    return settled(text).text;
}

// The text with its dollars settled, and where in it each backslash that was
// added is, in order: positions in the settled text are mapped back to the text
// as written by taking away the backslashes before them.
export function settled(text: string): { text: string; added: number[] } {
    if (!text.includes(DOLLAR)) {
        return { text, added: [] };
    }

    const left: [number, number][] = [];
    const leave = (kinds: string[]) => function each(node: Node): void {
        const from = node.position?.start.offset;
        const to = node.position?.end.offset;

        if (from !== undefined && to !== undefined && kinds.includes(node.type)) {
            left.push([from, to]);
            return;
        }
        node.children?.forEach(each);
    };

    const read = plain.parse(text) as unknown as Node;

    leave(['code', 'inlineCode', 'html', 'definition'])(read);
    leave(['math'])(withMath.parse(text) as unknown as Node);

    // An address written bare, with no brackets, is a link as it stands. A
    // dollar in one may be math, where it is one of a pair. Where it is not,
    // it is left without a backslash, which would become part of the address.
    const bare: [number, number][] = [];
    const addresses = (node: Node) => {
        const from = node.position?.start.offset;
        const to = node.position?.end.offset;

        if (node.type === 'link' && from !== undefined && to !== undefined && text.charAt(from) !== '[') {
            bare.push([from, to]);
        }
        node.children?.forEach(addresses);
    };

    addresses(read);

    // Asked of places in the order they come, so each list of ranges is gone
    // through once however long the text is: a text is a stranger's, and may be
    // all code spans.
    const inOrder = (ranges: [number, number][]) => {
        const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
        let next = 0;

        return (at: number) => {
            while (next < sorted.length && sorted[next][1] <= at) {
                next += 1;
            }

            return next < sorted.length && sorted[next][0] <= at;
        };
    };
    const within = inOrder(left);
    // The runs of dollars that may be math: outside what is left alone, and
    // with no backslash already before them.
    const runs: { at: number; length: number }[] = [];

    for (let at = 0; at < text.length; at += 1) {
        if (text.charAt(at) !== DOLLAR || within(at)) {
            continue;
        }

        let slashes = 0;

        while (text.charAt(at - 1 - slashes) === BACKSLASH) {
            slashes += 1;
        }

        // A backslash is before this dollar alone: the next may open math.
        if (slashes % 2 === 1) {
            continue;
        }

        let length = 1;

        while (text.charAt(at + length) === DOLLAR && !within(at + length)) {
            length += 1;
        }
        runs.push({ at, length });
        at += length - 1;
    }

    const opens = ({ at, length }: { at: number; length: number }) => /\S/.test(text.charAt(at + length));
    const closes = ({ at, length }: { at: number; length: number }) => /\S/.test(text.charAt(at - 1)) && !/\d/.test(text.charAt(at + length));
    const math = new Set<number>();

    for (let index = 0; index < runs.length; index += 1) {
        const open = runs[index];
        const close = runs[index + 1];

        // Math is one or two dollars each side, the same number, with
        // something between them and no line left empty.
        if (close && open.length <= 2 && open.length === close.length && opens(open) && closes(close)
            && !/\n[ \t]*\n/.test(text.slice(open.at, close.at))) {
            math.add(open.at).add(close.at);
            index += 1;
        }
    }

    const parts: string[] = [];
    const added: number[] = [];
    const inAddress = inOrder(bare);
    let from = 0;

    for (const { at, length } of runs) {
        if (!math.has(at) && !inAddress(at)) {
            parts.push(text.slice(from, at), (BACKSLASH + DOLLAR).repeat(length));
            for (let each = 0; each < length; each += 1) {
                added.push(at + added.length + each);
            }
            from = at + length;
        }
    }
    parts.push(text.slice(from));

    return { text: parts.join(''), added };
}

// Math between two dollars each side is set apart, wherever it is written,
// and math too long to render is shown as it was written.
const markMath = () => (tree: Node, file: unknown) => {
    const source = String(file);
    const walk = (parent: Node) => {
        if (!parent.children) {
            return;
        }
        parent.children = parent.children.map(child => {
            const from = child.position?.start.offset;
            const long = (child.value ?? '').length > MATH_LIMIT;

            if (child.type === 'math' || (child.type === 'code' && child.lang === 'math')) {
                return long ? { type: 'code', value: child.value, position: child.position } : child;
            }
            if (child.type !== 'inlineMath' || from === undefined) {
                walk(child);
                return child;
            }
            if (long) {
                return { type: 'inlineCode', value: child.value, position: child.position };
            }

            return source.charAt(from + 1) === DOLLAR
                ? { ...child, data: { ...child.data, hProperties: { className: ['language-math', 'math-display'] } } }
                : child;
        });
    };

    walk(tree);
};

// A line of plain text with its math rendered, for a title, a subtitle or a summary:
// what is between dollars is math by the same rule as in a text, rendered by
// the same KaTeX, and everything else is shown exactly as written, with no
// Markdown read in it. The math is found in the text with its dollars
// settled, and each piece outside it is taken from the text as written.
function mathIn(written: string): Node[] {
    const { text, added } = settled(written);
    const ranges: { from: number; to: number; node: Node }[] = [];
    const walk = (node: Node) => {
        const from = node.position?.start.offset;
        const to = node.position?.end.offset;

        if ((node.type === 'inlineMath' || node.type === 'math') && from !== undefined && to !== undefined) {
            ranges.push({ from, to, node });
            return;
        }
        node.children?.forEach(walk);
    };

    walk(withMath.parse(text) as unknown as Node);

    // The offset in the text as written of an offset in the settled text.
    let skipped = 0;
    const writtenAt = (offset: number) => {
        while (skipped < added.length && added[skipped] < offset) {
            skipped += 1;
        }
        return offset - skipped;
    };
    const pieces: Node[] = [];
    let at = 0;

    for (const { from, to, node } of ranges) {
        const value = node.value ?? '';
        const start = writtenAt(from);
        const end = writtenAt(to);

        if (value.trim() === '' || value.length > MATH_LIMIT) {
            continue;
        }
        if (start > at) {
            pieces.push({ type: 'text', value: written.slice(at, start) });
        }
        const kind = node.type === 'math' || text.charAt(from + 1) === DOLLAR ? 'math-display' : 'math-inline';

        // As remark-math gives inline math to be rendered, set apart by its
        // class where it is between double dollars or on lines of its own.
        pieces.push({ type: 'inlineMath', value, data: { hName: 'code', hProperties: { className: ['language-math', kind] }, hChildren: [{ type: 'text', value }] } });
        at = end;
    }
    if (at < written.length) {
        pieces.push({ type: 'text', value: written.slice(at) });
    }

    return pieces;
}

// The one paragraph `mathIn` makes is the `p` MathText draws.
const INLINE: Components = { p: ({ children }) => <>{children}</> };

// The line as it is shown inside an element that holds it, such as a heading
// or a link. A line with no dollar in it is the text alone.
export function MathLine({ text }: { text: string }) {
    const plugins = useMemo(() => [() => () => ({ type: 'root', children: [{ type: 'paragraph', children: mathIn(text) }] })], [text]);

    return text.includes(DOLLAR)
        ? <ReactMarkdown remarkPlugins={plugins as never} rehypePlugins={MATH as never} urlTransform={safeUrl} components={INLINE}>{text}</ReactMarkdown>
        : <>{text}</>;
}

// The line as a paragraph of its own.
export function MathText({ text, className }: { text: string; className?: string }) {
    return <p className={className}><MathLine text={text} /></p>;
}

// How KaTeX is asked to render: what is written is a stranger's, so no command
// that makes a link, loads an image or sets a class or an attribute is run, and
// a macro may expand only so far.
const MATH = [[rehypeKatex, { trust: false, strict: 'ignore', maxExpand: 500, maxSize: 20 }]];

// Passages marked in the text, and the text selected: docs/plans/memeplex-1436.md
// and the reference's "Passages". A passage is a range of the text as its
// author wrote it, and what is shown is that text rendered, so the two are
// related through the places in the source that the parser gives each node.
//
// Those places are in the text after `settled` has added its backslashes,
// which is what is parsed. Each is taken back to the text as written by
// taking away the backslashes added before it (`writtenAt`), so a mark is
// placed, and a selection read, against the author's own text, whatever
// dollars it has. A text node's characters are then matched one by one with
// the source they came from (`align`), which skips the backslash of an escape
// and the spaces the renderer trims around a line ending. Where that fails,
// as for a character reference, the whole node is marked.
//
// Math, code and images are each one thing in what is shown: a passage that
// touches one marks all of it, and a selection that starts or ends in one is
// taken to start or end with it.

// A passage marked in the text: `start` and `end` are offsets in UTF-16 code
// units of the text as written. `id` names it to `onMark`, and `labels` are
// the words of the labels on it, shown where it ends.
export interface Mark {
    id: string;
    start: number;
    end: number;
    labels?: string[];
    // What pressing the passage's mark shows, as its accessible name.
    name?: string;
}

interface Hast {
    type: string;
    tagName?: string;
    value?: string;
    properties?: Record<string, unknown>;
    position?: { start: { offset?: number }; end: { offset?: number } };
    children?: Hast[];
}

// Where each character of a run of text shown starts in the text as written,
// and, last, where the run ends there.
type Piece = number[];

interface Marking {
    marks: readonly Mark[];
    // Whether every run of text is given its place, so that a selection can
    // be read.
    positions: boolean;
    // Whether a mark can be pressed: then the first mark of each passage is a
    // button, one tab stop for the passage, and the rest are plain marks.
    interactive: boolean;
    writtenAt: (offset: number) => number;
    text: string;
    // Filled as the text is rendered, numbered by `data-t`.
    pieces: Piece[];
    // Filled as the text is rendered: the IDs of the passages that have a mark.
    shown: string[];
}

const PUNCTUATION = /[!-/:-@[-`{-~]/;

// Where each character of `value`, a text node, starts in `source`, the text
// it came from, and then where it ends there. Undefined where they cannot be
// matched.
export function align(value: string, source: string): number[] | undefined {
    const at: number[] = [];
    let from = 0;

    for (let index = 0; index < value.length; index += 1) {
        const wanted = value.charAt(index);

        for (;;) {
            const found = source.charAt(from);

            if (from >= source.length) {
                return undefined;
            }
            if (found === BACKSLASH && PUNCTUATION.test(wanted) && source.charAt(from + 1) === wanted) {
                from += 1;
                break;
            }
            if (found === wanted) {
                break;
            }
            if (found === ' ' || found === '\t') {
                from += 1;
                continue;
            }

            return undefined;
        }
        at.push(from);
        from += 1;
    }
    at.push(from);

    return at;
}

const classesOf = (node: Hast) => {
    const named = node.properties?.className;

    return Array.isArray(named) ? named.map(String) : typeof named === 'string' ? named.split(' ') : [];
};
const MATH_CLASSES = ['language-math', 'math-inline', 'math-display'];
const isAtomic = (node: Hast) => ['pre', 'code', 'img'].includes(node.tagName ?? '') || classesOf(node).some(each => MATH_CLASSES.includes(each));
const isBlock = (node: Hast) => node.tagName === 'pre'
    || (node.tagName === 'img' && (node.properties?.['data-embed'] !== undefined || node.properties?.dataEmbed !== undefined));

const markPassages = (marking: Marking) => () => (tree: Hast) => {
    const { marks, positions, interactive, writtenAt, text, pieces, shown } = marking;
    // The last element of each mark, where its labels are shown.
    const last = new Map<string, Hast>();
    const names = new Map(marks.map(each => [each.id, each.name ?? 'Show what is on this passage']));

    pieces.length = 0;

    const rangeOf = (node: Hast): [number, number] | undefined => {
        const from = node.position?.start.offset;
        const to = node.position?.end.offset;

        return from === undefined || to === undefined ? undefined : [writtenAt(from), writtenAt(to)];
    };
    const covering = (from: number, to: number) => marks.filter(each => each.start < to && from < each.end).map(each => each.id);
    // An element holding what is given, a mark where passages cover it, with its place given where asked.
    const holding = (ids: string[], children: Hast[], place: Record<string, unknown>, block = false): Hast => {
        const firsts = ids.filter(id => !last.has(id));
        const pressed = interactive && firsts.length > 0
            ? { tabIndex: 0, role: 'button', ariaLabel: firsts.map(id => names.get(id)).join('; ') }
            : {};
        const made: Hast = ids.length > 0
            ? { type: 'element', tagName: 'mark', properties: { className: block ? ['passage', 'block'] : ['passage'], dataMarks: ids.join(' '), ...pressed, ...place }, children }
            : { type: 'element', tagName: 'span', properties: { ...place }, children };

        for (const id of ids) {
            last.set(id, made);
        }

        return made;
    };
    const piece = (at: Piece) => {
        pieces.push(at);

        return { dataT: pieces.length - 1 };
    };

    const walk = (parent: Hast) => {
        if (!parent.children) {
            return;
        }
        parent.children = parent.children.flatMap((child): Hast[] => {
            if (child.type === 'element' && isAtomic(child)) {
                const range = rangeOf(child);

                if (!range) {
                    return [child];
                }

                const ids = covering(...range);

                return ids.length > 0 || positions
                    ? [holding(ids, [child], positions ? { dataS: range[0], dataE: range[1] } : {}, isBlock(child))]
                    : [child];
            }
            if (child.type !== 'text') {
                walk(child);
                return [child];
            }

            const range = rangeOf(child);
            const value = child.value ?? '';

            if (!range || (!positions && covering(...range).length === 0)) {
                return [child];
            }

            const at = align(value, text.slice(...range))?.map(each => each + range[0]);

            if (!at) {
                const ids = covering(...range);

                return [holding(ids, [child], positions ? { dataS: range[0], dataE: range[1] } : {})];
            }

            // The text split where the passages covering it change, of those
            // that touch it. Each passage covers the characters from the first
            // that starts at or after its start to the last that starts before
            // its end, found by a binary search, since `at` increases; so the
            // work is in the passages, not in the length of the text.
            const parts: Hast[] = [];
            const firstFrom = (offset: number) => {
                let low = 0;
                let high = value.length;

                while (low < high) {
                    const middle = (low + high) >> 1;

                    if (at[middle] < offset) {
                        low = middle + 1;
                    }
                    else {
                        high = middle;
                    }
                }

                return low;
            };
            const spans = marks
                .filter(each => each.start < range[1] && range[0] < each.end)
                .map(each => ({ id: each.id, from: firstFrom(each.start), to: firstFrom(each.end) }));
            const cuts = [...new Set([0, value.length, ...spans.flatMap(each => [each.from, each.to])])].sort((a, b) => a - b);
            const coveringFrom = (index: number) => spans.filter(each => each.from <= index && index < each.to).map(each => each.id);
            let from = 0;
            // The cut after `from`: `cuts` starts at 0.
            let next = 1;

            while (from < value.length) {
                const ids = coveringFrom(from);
                const key = ids.join(' ');
                let to = cuts[next];

                // Runs that the same passages cover are one.
                while (to < value.length && coveringFrom(to).join(' ') === key) {
                    next += 1;
                    to = cuts[next];
                }

                const run: Hast = { type: 'text', value: value.slice(from, to) };
                const place = positions ? piece([...at.slice(from, to), at[to - 1] + 1]) : {};

                parts.push(ids.length > 0 || positions ? holding(ids, [run], place) : run);
                from = to;
                next += 1;
            }

            return parts;
        });
    };

    walk(tree);
    shown.length = 0;
    shown.push(...last.keys());
    for (const [id, element] of last) {
        element.properties = { ...element.properties, dataEnds: [element.properties?.dataEnds, id].filter(Boolean).join(' ') };
    }
};

// The range of the text as written that the current selection covers, where
// it lies within `root`: each end is where the character it is at was written,
// or, in math, code or an image, the start or end of it. Undefined where
// nothing is selected there.
export function selectionIn(root: HTMLElement, pieces: readonly Piece[]): { start: number; end: number } | undefined {
    const selection = root.ownerDocument.getSelection();

    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
        return undefined;
    }

    const range = selection.getRangeAt(0);

    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
        return undefined;
    }

    const placed = [...root.querySelectorAll<HTMLElement>('[data-t], [data-s]')].filter(each => range.intersectsNode(each));

    if (placed.length === 0) {
        return undefined;
    }

    const first = placed[0];
    const final = placed[placed.length - 1];
    const pieceOf = (element: HTMLElement) => (element.dataset.t !== undefined ? pieces[Number(element.dataset.t)] : undefined);
    // An end in a run of text: a start is where the character after it was
    // written, and an end is where the character before it ends there, so
    // that an escape before the next character is not taken in.
    const inRun = (element: HTMLElement, node: globalThis.Node, piece?: Piece) =>
        piece !== undefined && node.nodeType === globalThis.Node.TEXT_NODE && node.parentNode === element;
    const firstPiece = pieceOf(first);
    const finalPiece = pieceOf(final);
    const start = (inRun(first, range.startContainer, firstPiece) ? firstPiece![Math.min(range.startOffset, firstPiece!.length - 1)] : undefined)
        ?? firstPiece?.[0] ?? Number(first.dataset.s);
    const end = (inRun(final, range.endContainer, finalPiece) && range.endOffset > 0 ? finalPiece![Math.min(range.endOffset, finalPiece!.length - 1) - 1] + 1 : undefined)
        ?? (inRun(final, range.endContainer, finalPiece) ? finalPiece![0] : undefined)
        ?? finalPiece?.[finalPiece.length - 1] ?? Number(final.dataset.e);

    return Number.isInteger(start) && Number.isInteger(end) && start < end ? { start, end } : undefined;
}

// What a mark is told: the labels of each passage, by its ID.
const MarkLabels = createContext<ReadonlyMap<string, string[]>>(new Map());

// A passage marked, with the labels on the passages that end here after it.
function PassageMark(props: Record<string, unknown> & { children?: ReactNode }) {
    const labels = useContext(MarkLabels);
    const { children, node: _node, 'data-ends': ends, ...rest } = props;
    const shown = [...new Set(String(ends ?? '').split(' ').filter(Boolean).flatMap(id => labels.get(id) ?? []))];

    void _node;

    return (
        <>
            <mark {...rest}>{children}</mark>
            {shown.map(label => <span key={label} className="passage-label">{label}</span>)}
        </>
    );
}

// A size in bytes, as a reader reads one.
export const sized = (bytes: number) => (bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} kB`);

const playOnly = (element: HTMLMediaElement) => showOnly(element, () => element.pause());

// A file asset, as a card: its name, its type and its size, which are what its
// owner says of it and are shown as text, and a link that downloads it under
// its name. Nothing is read from the file until the reader follows the link,
// and then the browser saves it and shows none of it.
//
// A recording, a file whose type `play` gives an address for, also has a Play
// button. The audio or video element is made only when it is pressed, with its
// source then, so nothing of the file is read before.
//
// A PDF, a file `view` gives an address for, has a View button, which shows it
// below the card (`PdfView`), read only then.
export function FileCard({ file, href, play, view }: {
    file: EmbeddedFile; href: string; play?: (file: EmbeddedFile) => string | undefined; view?: (file: EmbeddedFile) => string | undefined;
}) {
    const type = recordingType(file.type);
    const playable = type !== undefined && play !== undefined;
    const [source, setSource] = useState<string | undefined>(undefined);
    const [failed, setFailed] = useState(false);
    const media = useRef<HTMLMediaElement | null>(null);
    const viewable = view?.(file);

    useEffect(() => {
        const element = media.current;

        if (!source || !element) {
            return;
        }
        playOnly(element);
        try {
            // A browser may refuse to start it; the controls are there to start it with.
            Promise.resolve(element.play()).catch(() => undefined);
        }
        catch {
            // As above.
        }

        // An element that is put away stops: a browser keeps playing a
        // detached element, which then has no controls.
        return () => {
            element.pause();
            shownNoLonger(element);
        };
    }, [source]);

    const start = () => {
        const address = play?.(file);

        if (address) {
            setSource(address);
        }
    };
    const shared = {
        src: source,
        // A click on the controls is not a click on the publication the card is in, which would open it.
        onClick: (event: { stopPropagation: () => void }) => event.stopPropagation(),
        controls: true,
        preload: 'none',
        'aria-label': file.filename,
        onPlay: (event: { currentTarget: HTMLMediaElement }) => playOnly(event.currentTarget),
        onError: () => setFailed(true),
    };

    return (
        <div className="file-card">
            <span className="file-name">{file.filename}</span>
            <span className="muted"> {file.type} · {sized(file.bytes)}</span>
            {' '}
            {playable && !source && <button type="button" onClick={start} aria-label={`Play ${file.filename}`}>Play</button>}
            {source && !failed && (type!.startsWith('video/')
                ? <video {...shared} ref={element => { media.current = element; }} playsInline />
                : <audio {...shared} ref={element => { media.current = element; }} />)}
            {viewable && <ViewPdf address={viewable} name={file.filename} />}
            <a href={href} download={file.filename} aria-label={`Download ${file.filename}`}>Download</a>
            {failed && <span className="muted"> This recording cannot be played here.</span>}
        </div>
    );
}

// A View button for a PDF and, once it is pressed, the PDF shown below what
// the button is in, with Close, which gives the focus back to View.
export function ViewPdf({ address, name }: { address: string; name: string }) {
    const [open, setOpen] = useState(false);
    const button = useRef<HTMLButtonElement | null>(null);

    return (
        <>
            <button type="button" ref={button} onClick={() => setOpen(true)} disabled={open} aria-label={`View ${name}`}>View</button>
            {open && (
                <PdfView
                    address={address}
                    name={name}
                    onClose={byReader => {
                        setOpen(false);
                        // The button is disabled while the PDF is shown, and takes the focus back when the reader closes it.
                        if (byReader) {
                            setTimeout(() => button.current?.focus());
                        }
                    }}
                />
            )}
        </>
    );
}

// How many times an image refused while reads wait is loaded again.
const IMAGE_ATTEMPTS = 3;

// Whether what is rendered is inside a card, where an embed stays in its paragraph.
const InCard = createContext(false);

// One embed, as what its DID turns out to be. `named` is the DID the embed
// gives, which the short form does not: the node is then asked which DID the
// version belongs to.
//
// Inside a card, an image is shown as a thumbnail in its paragraph, and anything else, which would
// be a card or a file's card, by its words.
function Embed({ did: named, version, words }: { did?: string; version: string; words: string }) {
    const embeds = useContext(Embeds);
    const inCard = useContext(InCard);
    const { held, of, imageless, attempt, failed } = useEmbedded(named, version);

    const address = named !== undefined ? `${named}?versionId=${version}` : `v:${version}`;
    const byWords = <span className="muted" title={address}>{words}</span>;

    if (inCard) {
        return embeds && isImage(held, of, imageless)
            ? (
                <span className="embed">
                    <Viewable src={embeds.image(held!.did!, version)} alt={words === 'image' ? '' : words}>
                        <img key={attempt} src={embeds.image(held!.did!, version)} alt={words === 'image' ? '' : words} loading="lazy" onError={failed} />
                    </Viewable>
                </span>
            )
            : byWords;
    }
    if (!embeds) {
        return <p className="embed">{byWords}</p>;
    }
    if (held?.of !== of) {
        return <p className="embed muted">Reading what is embedded.</p>;
    }
    if (held.found === 'no-revision') {
        return <p className="embed muted">{words}: this version is no longer in its history.</p>;
    }
    if (held.found !== undefined) {
        return <div className="embed card">{embeds.card(held.found, version)}</div>;
    }
    if (held.file && embeds.download) {
        return <div className="embed card"><FileCard file={held.file} href={embeds.download(held.file)} play={embeds.play} view={embeds.view} /></div>;
    }
    // Neither an object this reader can see nor an image: a post whose author
    // the feed blocks is one of these. A short-form embed whose version the
    // node does not have, or that the node could not be asked about, is shown
    // the same way.
    if (held.did === undefined || imageless) {
        return <p className="embed muted">{byWords}: this cannot be shown.</p>;
    }

    return (
        <p className="embed">
            <Viewable src={embeds.image(held.did, version)} alt={words === 'image' ? '' : words}>
                <img key={attempt} src={embeds.image(held.did, version)} alt={words === 'image' ? '' : words} loading="lazy" onError={failed} />
            </Viewable>
        </p>
    );
}

// What an embed was found to be: the DID, where one is known, and an object,
// a version that is not in an object's history, or no object, which may be a
// file asset or an image.
interface Held {
    of: string;
    did?: string;
    found: unknown;
    file?: EmbeddedFile;
}

// Whether an embed was found to be an image: no object and no file asset, at a
// DID that is known, and its image did not fail to load.
function isImage(held: Held | undefined, of: string, imageless: boolean): boolean {
    return held?.of === of && held.found === undefined && !held.file && held.did !== undefined && !imageless;
}

// The image an article or paper shows in a list, which its body embeds first
// (`preview.image` from the indexer). It is shown only once the embed is found
// to be an image asset, through the pages' own way to images. An embed still
// being read shows nothing, and one that is no image shows `otherwise`.
export function Thumbnail({ image, otherwise }: { image: { did?: string; version: string; words: string }; otherwise?: ReactNode }) {
    const embeds = useContext(Embeds);
    const { held, of, imageless, attempt, failed } = useEmbedded(image.did, image.version);

    if (!embeds || !isImage(held, of, imageless)) {
        return embeds && held?.of !== of && !imageless ? null : <>{otherwise}</>;
    }

    const src = embeds.image(held!.did!, image.version);
    const alt = image.words === 'image' ? '' : image.words;

    return (
        <Viewable src={src} alt={alt} className="thumb">
            <img key={attempt} src={src} alt={alt} loading="lazy" onError={failed} />
        </Viewable>
    );
}

// An image that opens in the image viewer at full size when clicked, or on
// Enter or Space, with the other images of the text it is in. A click on it
// does not reach a listed publication or card, which would open it instead.
function Viewable({ src, alt, className, children }: { src: string; alt: string; className?: string; children: ReactNode }) {
    return (
        <button
            type="button"
            className={className ? `viewable ${className}` : 'viewable'}
            data-src={src}
            data-alt={alt}
            aria-label={alt ? `View image: ${alt}` : 'View image'}
            onClick={event => {
                event.stopPropagation();
                viewFrom(event.currentTarget);
            }}
        >
            {children}
        </button>
    );
}

// Finds what an embed is: the DID of a short-form embed from the node, then an
// object at that version, and where there is none, a file asset.
function useEmbedded(named: string | undefined, version: string) {
    const embeds = useContext(Embeds);
    const [held, setHeld] = useState<Held | undefined>(undefined);
    const [imageless, setImageless] = useState(false);
    // How many times the image was loaded again after reads were refused for a time.
    const [attempt, setAttempt] = useState(0);
    const of = `${named ?? ''} ${version}`;
    const resumed = embeds?.resumed;
    const failed = useCallback(() => {
        const wait = attempt < IMAGE_ATTEMPTS ? resumed?.() : undefined;

        if (wait) {
            wait.then(() => setAttempt(count => count + 1));
        }
        else {
            setImageless(true);
        }
    }, [attempt, resumed]);
    const read = embeds?.read;
    const object = embeds?.object;
    const owner = embeds?.owner;
    const fileAt = embeds?.file;

    useEffect(() => {
        let current = true;
        const finding = named !== undefined ? Promise.resolve(named) : owner ? owner(version) : Promise.resolve(undefined);
        // What is no object may be a file asset. What cannot be asked is
        // taken for an image, as it is without a way to ask.
        const fileOf = (did: string) => (fileAt ? fileAt(did, version).catch(() => undefined) : Promise.resolve(undefined));

        setImageless(false);
        setAttempt(0);
        finding
            .then((did): { did?: string; found: unknown } | Promise<{ did?: string; found: unknown }> => (did === undefined || !object
                ? { did, found: undefined }
                : object(did, version).then(found => ({ did, found }), () => ({ did, found: undefined }))))
            .then(({ did, found }) => (did !== undefined && found === undefined ? fileOf(did).then(file => ({ did, found, file })) : { did, found }))
            .then(
                ({ did, found, file }: { did?: string; found: unknown; file?: EmbeddedFile }) => { if (current) setHeld({ of, did, found, file }); },
                () => { if (current) setHeld({ of, did: undefined, found: undefined }); },
            );

        return () => { current = false; };
    }, [object, owner, fileAt, read, named, version, of]);

    return { held, of, imageless, attempt, failed };
}

// Whether what is being rendered is the words of a link. An image there is the
// link's description, and is not made a link of its own inside it.
const InLink = createContext(false);

// `lifted` is the address of an embed that `liftEmbeds` took out of its
// paragraph, which is the only place an embed is shown as what it is.
function Image({ src, alt, lifted }: { src?: unknown; alt?: string; lifted?: string }) {
    const linked = useContext(InLink);
    const address = typeof src === 'string' ? src : '';
    const words = alt || 'image';
    const embed = lifted !== undefined ? embedOf(lifted) : undefined;

    if (embed) {
        return <Embed did={embed.did} version={embed.version} words={words} />;
    }
    if (linked) {
        return <>{words}</>;
    }
    if (scheme(address) === 'https') {
        return <a href={address} target="_blank" rel="noreferrer noopener">{words}</a>;
    }

    return <span className="muted" title={address || undefined}>{words}</span>;
}

const DID = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$/;

// The words of an element, as text.
function textOf(node: unknown): string {
    const { value, children } = (node ?? {}) as { value?: unknown; children?: unknown[] };

    return typeof value === 'string' ? value : (children ?? []).map(textOf).join('');
}

const components: Components = {
    mark: props => <PassageMark {...props as Record<string, unknown>} />,
    a({ href, children, node }) {
        // What is inside is the words of a link whether or not the link is
        // followed, so an image there is a description wherever it points.
        const words = <InLink.Provider value={true}>{children}</InLink.Provider>;

        // An address that is not followed leaves the words it was on.
        if (!href) {
            return <span>{words}</span>;
        }
        // A mention, `[@name](did:…)`, is followed to the author's page here.
        if (DID.test(href) && textOf(node).startsWith('@')) {
            return <a className="own mention" href={pathOf({ author: href })} title={href}>{words}</a>;
        }
        // Any other DID is not somewhere a browser can go.
        if (scheme(href) === 'did') {
            return <span className="mono" title={href}>{words}</span>;
        }

        return <a href={href} target="_blank" rel="noreferrer noopener">{words}</a>;
    },
    img: ({ src, alt, ...rest }) => {
        const lifted = (rest as Record<string, unknown>)['data-embed'];

        return <Image src={src} alt={alt} lifted={typeof lifted === 'string' ? lifted : undefined} />;
    },
};

// `embeds` says whether the text's embeds are shown as what they are. What is
// shown inside a card has its images shown as thumbnails in their paragraphs and its other embeds
// shown by their words, so that a card is never inside another.
//
// `marks` are passages marked in the text, and `onMark` is told the IDs of
// those under a mark that is clicked, or focused from the keyboard. With
// `onSelect`, each place in what is shown is related to the text as written,
// and `onSelect` is told the range of the text as written that is selected
// when a selection is made, or nothing when it is put away.
//
// `free` names the embeds the page already holds, which are shown as what
// they are beyond EMBED_LIMIT, since showing them reads nothing.
export default function Markdown({ text, className = 'text', embeds = true, free, marks, onMark, onSelect, onMarked }: {
    text: string; className?: string; embeds?: boolean; free?: (address: string) => boolean;
    marks?: readonly Mark[]; onMark?: (ids: string[]) => void; onSelect?: (range: { start: number; end: number } | undefined) => void;
    // Told, after each render, the IDs of the passages that have a mark. A
    // passage that covers only what is not shown, such as a link's address
    // or the `##` of a heading, has none.
    onMarked?: (ids: string[]) => void;
}) {
    const plugins = useMemo(() => [remarkGfm, remarkMath, markMath, liftEmbeds(EMBED_LIMIT, embeds, free)], [embeds, free]);
    const read = useMemo(() => settled(text), [text]);
    const pieces = useRef<Piece[]>([]);
    const shown = useRef<string[]>([]);
    const marking = Boolean(marks?.length) || Boolean(onSelect);
    const rehype = useMemo(() => {
        if (!marking) {
            return MATH;
        }

        const { added } = read;
        // The offset in the text as written of an offset in the settled text:
        // less each backslash added before it.
        const writtenAt = (offset: number) => {
            let low = 0;
            let high = added.length;

            while (low < high) {
                const middle = (low + high) >> 1;

                if (added[middle] < offset) {
                    low = middle + 1;
                }
                else {
                    high = middle;
                }
            }

            return offset - low;
        };

        // Marked before KaTeX renders, which replaces each element of math
        // with what it renders: a mark around one stays around what replaces it.
        return [[markPassages({ marks: marks ?? [], positions: Boolean(onSelect), writtenAt, text, pieces: pieces.current, shown: shown.current, interactive: Boolean(onMark) })], ...MATH];
    }, [marking, marks, onSelect, onMark, read, text]);
    // After every render, since the text is marked at each one.
    useEffect(() => {
        onMarked?.(marking ? [...shown.current] : []);
    });
    const labels = useMemo(() => new Map((marks ?? []).filter(each => each.labels?.length).map(each => [each.id, each.labels!])), [marks]);
    // Whether the pointer is down in the text, while a selection is being made with it.
    const pressing = useRef(false);
    const root = useRef<HTMLDivElement>(null);
    const marked = (target: EventTarget, root: HTMLElement) => {
        const found = target instanceof Element ? target.closest<HTMLElement>('[data-marks]') : null;

        return found && root.contains(found) ? found.dataset.marks!.split(' ') : undefined;
    };
    const report = (within: HTMLElement) => onSelect?.(selectionIn(within, pieces.current));
    const reporting = useRef(report);

    reporting.current = report;
    // A selection changed in any way, by the keyboard, by a click elsewhere or
    // by a selection in another text, is told again, so that what is offered is
    // for the selection there is. One being made with the pointer is told when
    // the pointer is let go.
    useEffect(() => {
        if (!onSelect) {
            return undefined;
        }

        const changed = () => {
            if (!pressing.current && root.current) {
                reporting.current(root.current);
            }
        };

        // The pointer let go outside the text ends a selection made with it too.
        const released = () => {
            if (pressing.current) {
                pressing.current = false;
                changed();
            }
        };

        document.addEventListener('selectionchange', changed);
        document.addEventListener('mouseup', released);

        return () => {
            document.removeEventListener('selectionchange', changed);
            document.removeEventListener('mouseup', released);
        };
    }, [onSelect]);

    return (
        <div
            ref={root}
            className={`${className} markdown`}
            onMouseDown={marking ? () => { pressing.current = true; } : undefined}
            onMouseUp={marking ? event => {
                pressing.current = false;
                report(event.currentTarget);
            } : undefined}
            onKeyUp={onSelect ? event => report(event.currentTarget) : undefined}
            onClick={onMark ? event => {
                const ids = marked(event.target, event.currentTarget);

                // A click that ends a selection selects; it does not open what is marked.
                if (ids && event.currentTarget.ownerDocument.getSelection()?.isCollapsed !== false) {
                    onMark(ids);
                }
            } : undefined}
            onKeyDown={onMark ? event => {
                // Only a key pressed on the mark itself: one pressed on a link or
                // a control inside a marked image or embed keeps its own action.
                const ids = event.target instanceof HTMLElement && event.target.matches('mark[data-marks]')
                    ? marked(event.target, event.currentTarget)
                    : undefined;

                if (ids && (event.key === 'Enter' || event.key === ' ')) {
                    event.preventDefault();
                    onMark(ids);
                }
            } : undefined}
        >
            <MarkLabels.Provider value={labels}>
                <InCard.Provider value={!embeds}>
                    <ReactMarkdown remarkPlugins={plugins as never} rehypePlugins={rehype as never} urlTransform={safeUrl} components={components}>
                        {read.text}
                    </ReactMarkdown>
                </InCard.Provider>
            </MarkLabels.Provider>
        </div>
    );
}
