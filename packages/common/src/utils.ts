export function copyJSON<T>(json: T): T {
    return JSON.parse(JSON.stringify(json)) as T;
}

export function compareOrdinals(a: number[], b: number[]): -1 | 0 | 1 {
    // An ordinal is a list of integers
    // Return -1 if a < b, 0 if a == b, 1 if a > b

    const minLength = Math.min(a.length, b.length);

    for (let i = 0; i < minLength; i++) {
        if (a[i] < b[i]) {
            return -1;
        }
        if (a[i] > b[i]) {
            return 1;
        }
    }

    // If all compared elements are equal, the longer list is considered greater
    if (a.length < b.length) {
        return -1;
    }

    if (a.length > b.length) {
        return 1;
    }

    return 0;
}

// The proofs on a document, however it carries them: the Data Integrity model
// allows a single object or a set, and everything reading a proof goes through
// this rather than assuming a shape.
//
// Generic over the proof type, so this stays free of the credential types in
// @didcid/clients -- which are a types-only subpath and cannot be imported for
// their runtime value.
export function proofsOf<T>(obj: { proof?: T | T[] } | null | undefined): T[] {
    if (!obj?.proof) {
        return [];
    }

    return Array.isArray(obj.proof) ? obj.proof : [obj.proof];
}

// The types that a route serving stored bytes sends as asked. Anyone can store
// bytes on a node, so a type a browser renders as a page, or runs script in
// (HTML, SVG, XML, JavaScript), would let stored bytes act as a page on the
// node's origin. These are types a browser shows, plays or reads as data. Both
// Gatekeepers and Drawbridge read a requested type by this list; the Rust port
// has the same list (`SERVED_TYPES` in `api.rs`), and both run
// `tests/gatekeeper/stream-type-vectors.json`.
export const SERVED_TYPES: readonly string[] = [
    'application/octet-stream',
    'application/pdf',
    'application/json',
    'text/plain',
    'image/png',
    'image/jpeg',
    'image/gif',
    'image/webp',
    'image/avif',
    'audio/mpeg',
    'audio/mp4',
    'audio/aac',
    'audio/ogg',
    'audio/opus',
    'audio/webm',
    'audio/wav',
    'video/mp4',
    'video/webm',
];

// The `Content-Type` to send for a requested type: the type in lower case
// where it is on the list exactly, with no parameters or spaces, and
// `application/octet-stream` for anything else, including no type. Only ASCII
// letters are lowered, as the Rust port lowers them.
export function servedType(requested: unknown): string {
    if (typeof requested !== 'string') {
        return 'application/octet-stream';
    }

    const type = requested.replace(/[A-Z]/g, letter => letter.toLowerCase());

    return SERVED_TYPES.includes(type) ? type : 'application/octet-stream';
}

// Headers sent with every answer that carries stored bytes. `nosniff` keeps a
// browser from reading the bytes as a type other than the one sent, and the
// sandbox policy makes a document opened from them run no script, load
// nothing and have an origin of its own. A policy sent with a response
// applies only where the response is a document, so an image, audio or video
// element on another page still shows or plays the bytes.
export const STORED_BYTES_HEADERS: Readonly<Record<string, string>> = {
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox; default-src 'none'",
};
