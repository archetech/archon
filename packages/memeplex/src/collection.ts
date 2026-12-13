// The document a collection's `content` refers to: docs/plans/memeplex-1436.md,
// "Collections", and the reference's "The contents of a collection".
//
//     { "collection": 1, "entries": [ <entry>, ... ], "text"?: <string> }
//     entry = { "did"?: <DID>, "version"?: <versionId>, "title"?: <string>, "entries"?: [ <entry>, ... ] }
//
// `text` is Markdown that presents the collection as its author chose. It is
// presentation only: membership and reading order come from `entries`, and a
// publication embedded in `text` is not a member unless an entry names it.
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
    text?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

// The rule a document breaks, as thrown while it is read.
class Broken extends Error { }

// The entries of a list, as these rules read them. Throws Broken with the
// rule one of them breaks. `count` holds how many entries have been read so far.
function readEntries(list: unknown, depth: number, count: { entries: number }): CollectionEntry[] {
    if (!Array.isArray(list)) {
        throw new Broken('`entries` is a list');
    }
    if (depth > COLLECTION_DEPTH) {
        throw new Broken(`entries are at most ${COLLECTION_DEPTH} deep`);
    }

    const entries: CollectionEntry[] = [];

    for (const value of list) {
        count.entries += 1;
        if (!isRecord(value)) {
            throw new Broken('each entry is an object');
        }
        if (count.entries > COLLECTION_ENTRIES) {
            throw new Broken(`a collection has at most ${COLLECTION_ENTRIES} entries`);
        }

        const { did, version, title, entries: below } = value;
        const entry: CollectionEntry = {};

        if (did !== undefined) {
            if (typeof did !== 'string' || !DID.test(did)) {
                throw new Broken('an entry\'s `did` is a DID');
            }
            entry.did = did;
        }
        if (version !== undefined) {
            if (typeof version !== 'string' || !VERSION_ID.test(version)) {
                throw new Broken('an entry\'s `version` is a version ID');
            }
            if (did === undefined) {
                throw new Broken('an entry with a `version` has a `did`');
            }
            entry.version = version;
        }
        if (title !== undefined) {
            if (typeof title !== 'string' || Array.from(title).length > TITLE_LENGTH) {
                throw new Broken(`an entry's \`title\` is text of at most ${TITLE_LENGTH} characters`);
            }
            entry.title = title;
        }
        if (below !== undefined) {
            const read = readEntries(below, depth + 1, count);

            if (read.length === 0) {
                throw new Broken('an entry\'s `entries` is not empty');
            }
            entry.entries = read;
        }
        if (did === undefined && (entry.title === undefined || entry.entries === undefined)) {
            throw new Broken('a heading, an entry without a `did`, has a `title` and entries under it');
        }
        entries.push(entry);
    }

    return entries;
}

// A collection's document from its text, as these rules read it: only the
// members they name are kept. Otherwise the rule it breaks: the text is
// longer than COLLECTION_LIMIT bytes, is not JSON, or breaks a rule.
export function readCollectionOrWhy(text: string): CollectionDocument | { problem: string } {
    if (new TextEncoder().encode(text).length > COLLECTION_LIMIT) {
        return { problem: `a collection's document is at most ${COLLECTION_LIMIT} bytes` };
    }

    let value: unknown;

    try {
        value = JSON.parse(text);
    }
    catch {
        return { problem: 'a collection\'s document is JSON' };
    }
    if (!isRecord(value) || value.collection !== 1) {
        return { problem: 'a collection\'s document is an object with `"collection": 1`' };
    }

    if (value.text !== undefined && typeof value.text !== 'string') {
        return { problem: 'a collection\'s `text` is text' };
    }

    try {
        const entries = readEntries(value.entries, 1, { entries: 0 });

        return { collection: 1, entries, ...(typeof value.text === 'string' ? { text: value.text } : {}) };
    }
    catch (error) {
        if (error instanceof Broken) {
            return { problem: error.message };
        }
        throw error;
    }
}

// A collection's document from its text, as these rules read it, or
// undefined when it breaks one (`readCollectionOrWhy` says which).
export function readCollection(text: string): CollectionDocument | undefined {
    const read = readCollectionOrWhy(text);

    return 'problem' in read ? undefined : read;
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
