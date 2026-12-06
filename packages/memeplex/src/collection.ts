// The document a collection's `content` refers to: docs/plans/memeplex-1436.md,
// "Collections", and the reference's "The contents of a collection".
//
//     { "collection": 1, "entries": [ <entry>, ... ] }
//     entry = { "did"?: <DID>, "version"?: <versionId>, "title"?: <string>, "entries"?: [ <entry>, ... ] }
//
// The verifier never reads it. An indexer reads it, and uses it only when it
// follows every rule here; a document that breaks one is not used, and the
// collection is shown with no contents. Members these rules do not name are
// allowed and ignored, so that a later client can add fields.

// The most bytes of a document an indexer reads.
export const COLLECTION_LIMIT = 1_000_000;
// The deepest an entry may be: an entry of the document is at depth 1, and
// an entry of one of those at depth 2.
export const COLLECTION_DEPTH = 4;
// The most entries a document may have, at every depth together.
export const COLLECTION_ENTRIES = 2000;
// The longest title of an entry, in code points, as the longest title of an object.
const TITLE_LENGTH = 300;

const DID = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$/;
const VERSION_ID = /^b[a-z2-7]{20,}$/;

// One entry of a collection's contents. An entry that names a member has
// `did`, and `version` when it means that version of the member rather than
// its latest. An entry without `did` is a heading: it has a `title` and at
// least one entry under it.
export interface CollectionEntry {
    did?: string;
    version?: string;
    title?: string;
    entries?: CollectionEntry[];
}

export interface CollectionDocument {
    collection: 1;
    entries: CollectionEntry[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

// The entries of a list, as these rules read them, or undefined when one of
// them breaks a rule. `count` holds how many entries have been read so far.
function readEntries(list: unknown, depth: number, count: { entries: number }): CollectionEntry[] | undefined {
    if (!Array.isArray(list) || depth > COLLECTION_DEPTH) {
        return undefined;
    }

    const entries: CollectionEntry[] = [];

    for (const value of list) {
        count.entries += 1;
        if (!isRecord(value) || count.entries > COLLECTION_ENTRIES) {
            return undefined;
        }

        const { did, version, title, entries: below } = value;
        const entry: CollectionEntry = {};

        if (did !== undefined) {
            if (typeof did !== 'string' || !DID.test(did)) {
                return undefined;
            }
            entry.did = did;
        }
        if (version !== undefined) {
            if (typeof version !== 'string' || !VERSION_ID.test(version) || did === undefined) {
                return undefined;
            }
            entry.version = version;
        }
        if (title !== undefined) {
            if (typeof title !== 'string' || Array.from(title).length > TITLE_LENGTH) {
                return undefined;
            }
            entry.title = title;
        }
        if (below !== undefined) {
            const read = readEntries(below, depth + 1, count);

            if (read === undefined || read.length === 0) {
                return undefined;
            }
            entry.entries = read;
        }
        if (did === undefined && (entry.title === undefined || entry.entries === undefined)) {
            return undefined;
        }
        entries.push(entry);
    }

    return entries;
}

// A collection's document from its text, as these rules read it: only the
// members they name are kept. Undefined when the text is longer than
// COLLECTION_LIMIT bytes, is not JSON, or breaks a rule.
export function readCollection(text: string): CollectionDocument | undefined {
    if (new TextEncoder().encode(text).length > COLLECTION_LIMIT) {
        return undefined;
    }

    let value: unknown;

    try {
        value = JSON.parse(text);
    }
    catch {
        return undefined;
    }
    if (!isRecord(value) || value.collection !== 1) {
        return undefined;
    }

    const entries = readEntries(value.entries, 1, { entries: 0 });

    return entries === undefined ? undefined : { collection: 1, entries };
}

// The DIDs a collection's entries name, in reading order: each entry before
// the entries under it, and those in the order they are listed.
export function entryDids(entries: CollectionEntry[]): string[] {
    const found: string[] = [];
    const walk = (list: CollectionEntry[]) => {
        for (const entry of list) {
            if (entry.did !== undefined) {
                found.push(entry.did);
            }
            if (entry.entries) {
                walk(entry.entries);
            }
        }
    };

    walk(entries);
    return found;
}
