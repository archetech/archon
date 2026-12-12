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

// An image, `![words](address)`, with an optional title after the address.
const IMAGE = /!\[([^\]]*)\]\(\s*<?([^)\s>]*)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;

function embedded(words: string, address: string): EmbeddedImage | undefined {
    const found = EMBED.exec(address);

    if (!found) {
        return undefined;
    }

    return found[3] !== undefined
        ? { version: found[3], words: plainWords(words) }
        : { did: found[1], version: found[2], words: plainWords(words) };
}

function plainWords(words: string): string {
    return words.replace(/[*_`~\\]/g, '').replace(/\s+/g, ' ').trim();
}

// One line of inline Markdown as plain text. Images are left out, links keep
// their words, inline code keeps its text, and math, HTML tags and the marks
// of emphasis are removed.
function inline(line: string): string {
    return line
        .replace(IMAGE, ' ')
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

// The start of a body: its blocks as plain text until there is enough for an
// excerpt, and the first embed anywhere outside code. Code blocks, math
// blocks, HTML blocks, tables' rules, rules and reference definitions are left
// out.
export function leadOf(markdown: string): Lead {
    const blocks: Lead['blocks'] = [];
    let image: EmbeddedImage | undefined;
    let paragraph: string[] = [];
    let kept = 0;
    let fence = '';
    let math = false;

    const end = () => {
        const text = inline(paragraph.join(' '));

        if (text !== '' && kept < LEAD_LENGTH) {
            blocks.push({ heading: false, text });
            kept += text.length;
        }
        paragraph = [];
    };

    for (const raw of markdown.replace(/^﻿/, '').split(/\r?\n/)) {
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
            if (/\$\$\s*$/.test(raw)) {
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

        if (!image) {
            for (const found of raw.matchAll(IMAGE)) {
                image = embedded(found[1], found[2]);
                if (image) {
                    break;
                }
            }
        }

        const line = raw.replace(/\t/g, '    ');

        if (line.trim() === '') {
            end();
            continue;
        }
        // Indented code, which cannot interrupt a paragraph.
        if (paragraph.length === 0 && /^ {4}/.test(line)) {
            continue;
        }

        const heading = /^ {0,3}#{1,6}(?:\s+(.*?))?(?:\s+#+)?\s*$/.exec(line);

        if (heading) {
            end();
            const text = inline(heading[1] ?? '');

            if (text !== '' && kept < LEAD_LENGTH) {
                blocks.push({ heading: true, text });
            }
            continue;
        }
        // A line under a paragraph that makes it a heading.
        if (paragraph.length > 0 && /^ {0,3}(=+|-+)\s*$/.test(line)) {
            const text = inline(paragraph.join(' '));

            paragraph = [];
            if (text !== '' && kept < LEAD_LENGTH) {
                blocks.push({ heading: true, text });
            }
            continue;
        }
        if (/^ {0,3}([-*_])(\s*\1){2,}\s*$/.test(line)
            || /^ {0,3}\[[^\]]+\]:\s*\S/.test(line)
            || /^ {0,3}\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line)
            || (paragraph.length === 0 && /^ {0,3}<[A-Za-z!/]/.test(line))) {
            end();
            continue;
        }

        // A block quote's and a list item's marks, and a table's bars.
        paragraph.push(line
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
