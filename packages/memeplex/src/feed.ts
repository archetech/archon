// The document a published feed's `content` refers to: the reference's
// "Feeds".
//
//     { "feed": 1, "title": <string>, "follows": [<DID>], "hides": [<DID>],
//       "labellers": [<DID>], "hideLabels": [<string>] }
//
// The verifier never reads it. Whoever reads through a published feed reads
// it, and uses it only when it follows every rule here. A published feed
// expands nothing, so `includes` is ignored, and so is any member these rules
// do not name, so that a later client can add fields.

// The longest title, in code points, as the longest title of an object.
const TITLE_LENGTH = 300;

const DID = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$/;

// The four lists of a published feed.
export interface FeedLists {
    follows: string[];
    hides: string[];
    labellers: string[];
    hideLabels: string[];
}

export interface FeedDocument extends FeedLists {
    feed: 1;
    title: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isDid = (value: unknown): boolean => typeof value === 'string' && DID.test(value);
const isLabel = (value: unknown): boolean => typeof value === 'string' && value !== '';

// A published feed's document from its text, as these rules read it: only
// the members they name are kept. Otherwise the rule it breaks.
export function readFeedOrWhy(text: string): FeedDocument | { problem: string } {
    let value: unknown;

    try {
        value = JSON.parse(text);
    }
    catch {
        return { problem: 'a feed\'s document is JSON' };
    }
    if (!isRecord(value)) {
        return { problem: 'a feed\'s document is a JSON object' };
    }
    if (value.feed !== 1) {
        return { problem: '`feed` is the version of the document, 1' };
    }
    if (typeof value.title !== 'string' || Array.from(value.title).length > TITLE_LENGTH) {
        return { problem: `\`title\` is a string of at most ${TITLE_LENGTH} characters` };
    }
    for (const list of ['follows', 'hides', 'labellers'] as const) {
        const entries = value[list];

        if (!Array.isArray(entries) || !entries.every(isDid)) {
            return { problem: `\`${list}\` is a list of DIDs` };
        }
    }
    if (!Array.isArray(value.hideLabels) || !value.hideLabels.every(isLabel)) {
        return { problem: '`hideLabels` is a list of non-empty strings' };
    }

    return {
        feed: 1,
        title: value.title,
        follows: value.follows as string[],
        hides: value.hides as string[],
        labellers: value.labellers as string[],
        hideLabels: value.hideLabels as string[],
    };
}

// A published feed's document from its text, or undefined when it breaks a
// rule (`readFeedOrWhy` says which).
export function readFeed(text: string): FeedDocument | undefined {
    const read = readFeedOrWhy(text);

    return 'problem' in read ? undefined : read;
}
