// The passage of its target that a response names, and whether it holds:
// docs/plans/memeplex-reference-1436.md, "Passages".
//
// The pages use none of the repository's packages, so `passageIn` and
// `passageAgain` are copies of the reference in packages/memeplex/src/passage.ts.
// src/test/passage.test.ts runs tests/fixtures/passage-vectors.json against
// these copies, as tests/memeplex/passage.test.ts runs it against the reference,
// so that the two cannot differ.
//
// A passage is checked against the source text of the target version: the
// bytes of its body (`content`) where it has one, and the UTF-8 encoding of its
// `text` otherwise. Offsets count bytes. A passage that does not hold is
// ignored, and the response is one on the whole version.

export interface Passage {
    start: number;
    end: number;
    exact: string;
}

export interface PassageRange {
    start: number;
    end: number;
}

// The most characters, counted as code points, that a passage's `exact` may hold.
export const PASSAGE_LIMIT = 1000;

const encoder = new TextEncoder();
// `fatal` refuses bytes that are not UTF-8, which includes a range that splits
// a character at either end. `ignoreBOM` keeps a leading U+FEFF as a character
// of the passage instead of removing it.
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function bytesOf(source: Uint8Array | string): Uint8Array {
    return typeof source === 'string' ? encoder.encode(source) : source;
}

function isOffset(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value);
}

// The range of `passage` in `source` where it holds: `0 <= start < end <=` the
// source's length in bytes, and the bytes from `start` to `end` are valid UTF-8
// that decodes to exactly `exact`. Otherwise undefined.
export function passageIn(source: Uint8Array | string, passage: unknown): PassageRange | undefined {
    if (!passage || typeof passage !== 'object') {
        return undefined;
    }
    const { start, end, exact } = passage as Record<string, unknown>;
    const bytes = bytesOf(source);

    if (!isOffset(start) || !isOffset(end) || typeof exact !== 'string' || start < 0 || start >= end || end > bytes.length) {
        return undefined;
    }
    try {
        return decoder.decode(bytes.subarray(start, end)) === exact ? { start, end } : undefined;
    }
    catch {
        return undefined;
    }
}

// The range of `exact` in another version's source, where its UTF-8 bytes occur
// there exactly once, counting occurrences that overlap. Otherwise undefined.
// A range found here is one where `passageIn` holds.
export function passageAgain(source: Uint8Array | string, exact: unknown): PassageRange | undefined {
    if (typeof exact !== 'string' || exact === '') {
        return undefined;
    }
    const haystack = bytesOf(source);
    const needle = encoder.encode(exact);

    // A quote with a lone surrogate has no UTF-8 encoding: TextEncoder writes
    // U+FFFD in its place, which `passageIn` would not find equal to it.
    if (decoder.decode(needle) !== exact) {
        return undefined;
    }

    // Knuth-Morris-Pratt, so that a long body and a long quote cost time in
    // proportion to their lengths.
    const fallback = new Array<number>(needle.length).fill(0);
    for (let at = 1, matched = 0; at < needle.length; at++) {
        while (matched > 0 && needle[at] !== needle[matched]) matched = fallback[matched - 1];
        if (needle[at] === needle[matched]) matched++;
        fallback[at] = matched;
    }

    let found: number | undefined;
    for (let at = 0, matched = 0; at < haystack.length; at++) {
        while (matched > 0 && haystack[at] !== needle[matched]) matched = fallback[matched - 1];
        if (haystack[at] === needle[matched]) matched++;
        if (matched === needle.length) {
            if (found !== undefined) return undefined;
            found = at + 1 - needle.length;
            matched = fallback[matched - 1];
        }
    }

    return found === undefined ? undefined : { start: found, end: found + needle.length };
}

// The text of a body, where its bytes are UTF-8, decoded so that its UTF-8
// encoding is exactly those bytes: a leading U+FEFF is kept. Undefined where
// the bytes are not UTF-8, since no text then has offsets that match them.
export function exactText(bytes: Uint8Array): string | undefined {
    try {
        return decoder.decode(bytes);
    }
    catch {
        return undefined;
    }
}

// Converts offsets in a text between UTF-16 code units, which is how
// JavaScript and the Markdown parser count, and bytes of its UTF-8 encoding,
// which is how a passage counts. A lone surrogate counts as the three bytes of
// U+FFFD, which is how TextEncoder writes it.
//
// `toBytes` and `toUtf16` give undefined for an offset that is outside the
// text or inside one character: between the two halves of a surrogate pair,
// or inside the bytes of a character.
export interface Offsets {
    toBytes: (offset: number) => number | undefined;
    toUtf16: (offset: number) => number | undefined;
}

export function offsetsIn(text: string): Offsets {
    // `bytes[i]` is the byte offset of code unit `i`, and -1 for the second
    // half of a surrogate pair, which starts no character.
    const bytes = new Float64Array(text.length + 1);
    let count = 0;

    for (let at = 0; at < text.length; at += 1) {
        const unit = text.charCodeAt(at);

        bytes[at] = count;
        if (unit >= 0xd800 && unit <= 0xdbff && at + 1 < text.length) {
            const next = text.charCodeAt(at + 1);

            if (next >= 0xdc00 && next <= 0xdfff) {
                bytes[at + 1] = -1;
                count += 4;
                at += 1;
                continue;
            }
        }
        count += unit < 0x80 ? 1 : unit < 0x800 ? 2 : 3;
    }
    bytes[text.length] = count;

    return {
        toBytes(offset) {
            if (!Number.isInteger(offset) || offset < 0 || offset > text.length || bytes[offset] < 0) {
                return undefined;
            }

            return bytes[offset];
        },
        toUtf16(offset) {
            if (!Number.isInteger(offset) || offset < 0 || offset > count) {
                return undefined;
            }

            // The code unit that starts at `offset`, found by halving, with
            // the second halves of pairs skipped to the unit before them.
            let low = 0;
            let high = text.length;

            while (low < high) {
                const middle = (low + high) >> 1;
                let at = middle;

                if (bytes[at] < 0) {
                    at -= 1;
                }
                if (bytes[at] < offset) {
                    low = middle + 1;
                }
                else {
                    high = middle;
                }
            }

            return bytes[low] === offset ? low : undefined;
        },
    };
}
