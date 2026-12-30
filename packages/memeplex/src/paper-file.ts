// What a paper's `pdf` or `source` file is, decided from its bytes alone,
// since what a sender says a file is counts for nothing. The paper schema
// allows `application/pdf` for `pdf`, and `application/x-tex` or
// `application/gzip` for `source`:
//
// - a PDF begins with `%PDF-`;
// - a source is a gzip archive, which begins with the bytes 1f 8b, or LaTeX,
//   which is UTF-8 text with no NUL byte and does not begin as a PDF does.
//
// Both Keymasters and the Memepool service decide a file's type this way;
// the Python port runs `tests/fixtures/memeplex-paper-file-vectors.json`.

export type PaperFile = 'pdf' | 'source';

const startsAsPdf = (bytes: Uint8Array): boolean =>
    bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;

// The type of a paper's file, or undefined when the bytes are not that kind
// of file.
export function paperFileType(kind: PaperFile, bytes: Uint8Array): string | undefined {
    if (kind === 'pdf') {
        return startsAsPdf(bytes) ? 'application/pdf' : undefined;
    }
    if (kind !== 'source') {
        return undefined;
    }
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
        return 'application/gzip';
    }
    // A PDF may be text throughout, and is no source for being so.
    if (startsAsPdf(bytes)) {
        return undefined;
    }

    try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }
    catch {
        return undefined;
    }

    return bytes.includes(0) ? undefined : 'application/x-tex';
}

// What a paper's file must be, in the words a refusal uses.
export const PAPER_FILE_PROBLEM: Record<PaperFile, string> = {
    pdf: 'not a PDF',
    source: 'a source is LaTeX, or a gzip archive',
};
