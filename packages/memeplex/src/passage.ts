// The passage of its target that a response names (`passage`), and whether it
// holds: docs/plans/memeplex-reference-1436.md, "Passages".
//
// A passage is checked against the source text of the target version: the
// bytes of its body (`content`) where it has one, and the UTF-8 encoding of its
// `text` otherwise. Offsets count bytes, which every language counts the same
// way. A passage that does not hold is ignored, and the response is one on the
// whole version.

export interface Passage {
    start: number;
    end: number;
    exact: string;
}

export interface PassageRange {
    start: number;
    end: number;
}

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
