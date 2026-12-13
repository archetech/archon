// What a list shows of an article or paper that has no summary: an excerpt
// from the top of its body, as plain text, and the first image its body
// embeds. Both come from the body's Markdown, which an untrusted author wrote,
// so the excerpt is plain text and the image is only an embed, never an
// address to load.

// The most characters of an excerpt, before the "…" that ends a cut one.
export const EXCERPT_LENGTH = 280;

// An embed in a body: a DID and one of its versions, or a version alone (the
// short form, `v:<versionId>`), with the words the author gave it.
export interface EmbeddedImage {
    did?: string;
    version: string;
    words: string;
}

// The start of a body, kept for its excerpt: its first blocks as plain text,
// each marked as a heading or not, and the first embed it holds.
export interface Lead {
    blocks: { heading: boolean; text: string }[];
    image?: EmbeddedImage;
}

// What a list shows for an article or paper without a summary.
export interface Preview {
    excerpt?: string;
    image?: EmbeddedImage;
}

// How much plain text a lead keeps: enough for an excerpt after a heading
// that repeats the title is skipped.
const LEAD_LENGTH = 2 * EXCERPT_LENGTH + 200;

// An embed's address, as the pages read one: a DID and a version of it and
// nothing more, or `v:` and a version ID and nothing more.
const EMBED = /^(?:(did:[a-z0-9]+:[A-Za-z0-9._:%-]+)\?versionId=([A-Za-z0-9]+)|v:(b[a-z2-7]{20,}))$/;

// What follows an image's `]`: `(address)`, with an optional title after the
// address. Each part is bounded, so that a match is tried in constant time.
const IMAGE_END = /\(\s{0,32}<?([^)\s>]{0,512})>?(?:\s{1,32}(?:"[^"\n]{0,512}"|'[^'\n]{0,512}'))?\s{0,32}\)/y;

// The images in a text, `![words](address)`, in order, each with where it
// starts and ends. An escaped `\![` is no image. The words hold no `]`, so
// every opener before a `]` has the same words' end and the same address
// after it: the scan tries the first unescaped one and goes on after the
// `]`, and stops at an opener with no `]` after it. That keeps it linear in
// the length of the text, however many openers it holds.
function* images(text: string): Generator<{ start: number; end: number; words: string; address: string }> {
    let from = 0;

    for (;;) {
        let start = text.indexOf('![', from);

        while (start > 0 && text[start - 1] === '\\') {
            start = text.indexOf('![', start + 2);
        }
        if (start === -1) {
            return;
        }

        const close = text.indexOf(']', start + 2);

        if (close === -1) {
            return;
        }
        IMAGE_END.lastIndex = close + 1;

        const after = IMAGE_END.exec(text);

        if (after) {
            yield { start, end: IMAGE_END.lastIndex, words: text.slice(start + 2, close), address: after[1] };
            from = IMAGE_END.lastIndex;
        }
        else {
            from = close + 1;
        }
    }
}

// A text without its code spans, each replaced by a space. A run of
// backticks opens a span that the next run of the same length closes, and a
// run with none after it is text. Each length's runs are walked once, so the
// time is linear in the length of the text.
function withoutCode(text: string): string {
    const runs = [...text.matchAll(/`+/g)].map(run => ({ at: run.index, length: run[0].length }));
    const byLength = new Map<number, number[]>();
    const next = new Map<number, number>();
    let out = '';
    let from = 0;

    runs.forEach((run, index) => {
        const same = byLength.get(run.length);

        if (same) {
            same.push(index);
        }
        else {
            byLength.set(run.length, [index]);
        }
    });
    for (let index = 0; index < runs.length;) {
        const run = runs[index];
        const same = byLength.get(run.length)!;
        let at = next.get(run.length) ?? 0;

        while (at < same.length && same[at] <= index) {
            at += 1;
        }
        next.set(run.length, at);
        if (at === same.length) {
            index += 1;
            continue;
        }

        const closing = runs[same[at]];

        out += `${text.slice(from, run.at)} `;
        from = closing.at + closing.length;
        index = same[at] + 1;
    }

    return out + text.slice(from);
}

// The first embed in a line of text, leaving out inline code spans.
function imageIn(line: string): EmbeddedImage | undefined {
    for (const found of images(withoutCode(line))) {
        const image = embedded(found.words, found.address);

        if (image) {
            return image;
        }
    }

    return undefined;
}

// A text without its images, each replaced by a space.
function withoutImages(text: string): string {
    let out = '';
    let from = 0;

    for (const found of images(text)) {
        out += `${text.slice(from, found.start)} `;
        from = found.end;
    }

    return out + text.slice(from);
}

// The tag names that start an HTML block that ends at a blank line, and that
// can interrupt a paragraph (CommonMark, HTML blocks, condition 6).
const BLOCK_TAGS = new Set([
    'address', 'article', 'aside', 'base', 'basefont', 'blockquote', 'body', 'caption', 'center', 'col', 'colgroup',
    'dd', 'details', 'dialog', 'dir', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'frame',
    'frameset', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'header', 'hr', 'html', 'iframe', 'legend', 'li', 'link',
    'main', 'menu', 'menuitem', 'nav', 'noframes', 'ol', 'optgroup', 'option', 'p', 'param', 'search', 'section',
    'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'title', 'tr', 'track', 'ul',
]);

// How an HTML block that opens on a line ends, by CommonMark's start
// conditions: at a line holding its closing (1 to 5: `<script>`, `<pre>`,
// `<style>` and `<textarea>`, a comment, a processing instruction, a
// declaration and CDATA), or at a blank line (6: a block-level tag; 7: a line
// that is a single tag and nothing else, which cannot interrupt a paragraph).
// Nothing for a line that opens no HTML block, such as one that begins with
// an inline tag followed by text.
function htmlEnd(line: string, open: boolean): RegExp | 'blank' | undefined {
    const opens = /^ {0,3}<(.*)$/.exec(line);

    if (!opens) {
        return undefined;
    }

    const rest = opens[1];

    if (/^(?:script|pre|style|textarea)(?:[\s>]|$)/i.test(rest)) {
        return /<\/(?:script|pre|style|textarea)>/i;
    }
    if (rest.startsWith('!--')) {
        return /-->/;
    }
    if (rest.startsWith('?')) {
        return /\?>/;
    }
    if (rest.startsWith('![CDATA[')) {
        return /\]\]>/;
    }
    if (/^![A-Za-z]/.test(rest)) {
        return />/;
    }

    const named = /^\/?([A-Za-z][A-Za-z0-9-]*)(?:[\s>]|\/>|$)/.exec(rest);

    if (named && BLOCK_TAGS.has(named[1].toLowerCase())) {
        return 'blank';
    }
    if (!open && /^\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>\s*$/.test(rest)) {
        return 'blank';
    }

    return undefined;
}

function embedded(words: string, address: string): EmbeddedImage | undefined {
    const found = EMBED.exec(address);

    if (!found) {
        return undefined;
    }

    return found[3] !== undefined
        ? { version: found[3], words: plainWords(words) }
        : { did: found[1], version: found[2], words: plainWords(words) };
}

// The most code points of an embed's words that a preview keeps, for an
// image's alternative text.
const WORDS_LENGTH = 200;

function plainWords(words: string): string {
    return Array.from(words.replace(/[*_`~\\]/g, '').replace(/\s+/g, ' ').trim()).slice(0, WORDS_LENGTH).join('').trim();
}

// One line of inline Markdown as plain text. Images are left out, links keep
// their words, inline code keeps its text, and math, HTML tags and the marks
// of emphasis are removed.
function inline(line: string): string {
    return withoutImages(line)
        // Links, written inline or by reference, keep their words.
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
        // Autolinks keep their address.
        .replace(/<((?:https?|mailto):[^>\s]+)>/g, '$1')
        .replace(/<\/?[A-Za-z][^>]*>/g, '')
        .replace(/`+([^`]*)`+/g, '$1')
        // Math, by the rule Pandoc uses: a dollar that opens is followed by a
        // character that is not a space, one that closes follows one and is
        // not followed by a digit.
        .replace(/\$\$[^$]*\$\$/g, ' ')
        .replace(/\$(?=\S)[^$\n]*?\S\$(?!\d)/g, ' ')
        .replace(/(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/g, '$2')
        .replace(/(^|[^\w*])\*(?=\S)(.+?)(?<=\S)\*(?![\w*])/g, '$1$2')
        .replace(/(^|[^\w_])_(?=\S)(.+?)(?<=\S)_(?![\w_])/g, '$1$2')
        .replace(/\\([\\`*_{}[\]()#+\-.!|~$<>])/g, '$1')
        .replace(/&nbsp;/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

// The start of a body: its blocks as plain text, up to `LEAD_LENGTH`
// characters in all, which is enough for an excerpt, and the first embed
// anywhere in its text. Code (fenced, indented and inline), math blocks, HTML
// blocks, tables' rules, rules and reference definitions are left out of both.
export function leadOf(markdown: string): Lead {
    const blocks: Lead['blocks'] = [];
    let image: EmbeddedImage | undefined;
    // The lines of the paragraph being read, kept only while the lead has
    // room for them, and whether a paragraph is open at all.
    let paragraph: string[] = [];
    let open = false;
    let kept = 0;
    let fence = '';
    let math = false;
    let html: RegExp | 'blank' | undefined;
    // How many characters the paragraph's kept lines hold.
    let held = 0;

    const keep = (heading: boolean, text: string) => {
        if (text === '' || kept >= LEAD_LENGTH) {
            return;
        }

        const points = Array.from(text);
        const room = LEAD_LENGTH - kept;
        const part = points.length > room ? points.slice(0, room).join('') : text;

        blocks.push({ heading, text: part });
        kept += Math.min(points.length, room);
    };
    const end = () => {
        keep(false, inline(paragraph.join(' ')));
        paragraph = [];
        held = 0;
        open = false;
    };
    // Adds a line to the paragraph, while what the paragraph holds is not
    // already more than the lead could keep.
    const add = (line: string) => {
        open = true;
        if (kept < LEAD_LENGTH && held < 2 * LEAD_LENGTH) {
            const part = line.slice(0, 2 * LEAD_LENGTH - held);

            paragraph.push(part);
            held += part.length;
        }
    };

    for (const raw of markdown.replace(/^\uFEFF/, '').split(/\r?\n/)) {
        if (html !== undefined) {
            if (html === 'blank' ? raw.trim() === '' : html.test(raw)) {
                html = undefined;
            }
            continue;
        }

        const fenced = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(raw);

        if (fence) {
            if (fenced && fenced[1][0] === fence[0] && fenced[1].length >= fence.length && !fenced[2].trim()) {
                fence = '';
            }
            continue;
        }
        if (fenced) {
            end();
            fence = fenced[1];
            continue;
        }
        if (math) {
            if (raw.trimEnd().endsWith('$$')) {
                math = false;
            }
            continue;
        }
        if (/^ {0,3}\$\$/.test(raw)) {
            const trimmed = raw.trim();

            end();
            // A block that opens and closes on one line is that line alone.
            math = !(trimmed.length > 4 && trimmed.endsWith('$$'));
            continue;
        }

        // The line as its structure is read: cut to what the lead could keep
        // of it, so that no expression below sees more than that. The first
        // image and the end of an HTML block are looked for in the whole line,
        // by scans that are linear in its length.
        const line = raw.slice(0, 2 * LEAD_LENGTH).replace(/\t/g, '    ');

        if (line.trim() === '') {
            end();
            continue;
        }
        // Indented code, which cannot interrupt a paragraph.
        if (!open && /^ {4}/.test(line)) {
            continue;
        }
        const ends = htmlEnd(line, open);

        if (ends !== undefined) {
            end();
            // A block whose closing is on its first line is that line alone.
            if (ends === 'blank' || !ends.test(raw.replace(/^ {0,3}<(?:!--|\?|!\[CDATA\[|!)?/, ''))) {
                html = ends;
            }
            continue;
        }

        image ??= imageIn(raw);

        const heading = /^ {0,3}#{1,6}(?:\s+(.*?))?(?:\s+#+)?\s*$/.exec(line);

        if (heading) {
            end();
            keep(true, inline(heading[1] ?? ''));
            continue;
        }
        // A line under a paragraph that makes it a heading.
        if (open && /^ {0,3}(=+|-+)\s*$/.test(line)) {
            const text = inline(paragraph.join(' '));

            paragraph = [];
            held = 0;
            open = false;
            keep(true, text);
            continue;
        }
        if (/^ {0,3}([-*_])(\s*\1){2,}\s*$/.test(line)
            || /^ {0,3}\[[^\]]+\]:\s*\S/.test(line)
            || /^ {0,3}\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line)) {
            end();
            continue;
        }

        // A block quote's and a list item's marks, and a table's bars, in
        // what of the line a paragraph could keep.
        add(line
            .replace(/^ {0,3}(>\s?)+/, '')
            .replace(/^\s*(?:[-*+]|\d{1,9}[.)])\s+(\[[ xX]\]\s+)?/, '')
            .replace(/\s*\|\s*/g, ' '));
    }
    end();

    return image ? { blocks, image } : { blocks };
}

// Text compared to a title: letters and digits in lower case, so that a
// heading repeats the title whatever its case, punctuation or emphasis.
function comparable(text: string): string {
    return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// The excerpt of a lead: its text from the top, after a first heading that
// repeats the title, cut at a word boundary to at most `length` characters
// and ended with "…" where cut. Nothing where the lead holds no text.
export function excerptOf(lead: Lead, title?: string, length = EXCERPT_LENGTH): string | undefined {
    const blocks = lead.blocks[0]?.heading && title !== undefined && comparable(lead.blocks[0].text) === comparable(title)
        ? lead.blocks.slice(1)
        : lead.blocks;
    const text = blocks.map(block => block.text).join(' ').trim();

    if (text === '') {
        return undefined;
    }

    const points = Array.from(text);

    if (points.length <= length) {
        return text;
    }

    const cut = points.slice(0, length + 1).join('');
    const space = cut.lastIndexOf(' ');
    // A first word longer than the excerpt is cut where the excerpt ends.
    const kept = space > 0 ? cut.slice(0, space) : points.slice(0, length).join('');

    return `${kept.replace(/[\s,;:.\-–—]+$/u, '')}…`;
}

// The preview of a body: its excerpt and first embed. Nothing where it has neither.
export function previewOf(lead: Lead, title?: string): Preview | undefined {
    const excerpt = excerptOf(lead, title);

    if (excerpt === undefined && lead.image === undefined) {
        return undefined;
    }

    return { ...(excerpt !== undefined ? { excerpt } : {}), ...(lead.image ? { image: lead.image } : {}) };
}
