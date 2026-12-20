import type { ResolvedVersion } from './grant.js';

// What the views that find publications and authors match against
// (`MemeplexIndex.search`, `tagged`, `recent` and `authors`).
//
// Text is matched by words. A query is split into words at every character
// that is not a letter, a mark or a number (Unicode's `L`, `M` and `N`
// categories), after NFKC normalization and lower-casing. A publication's text
// is normalized and split the same way. A publication matches when each word
// of the query begins some word of its text: `anchor` matches `anchoring`, and
// `art` does not match `party`. Text in a script written without spaces
// between words (Han, Hiragana, Katakana, Thai, Lao, Khmer, Myanmar) is not
// split into words, so a query word that contains a character of one of those
// scripts matches anywhere in the text. Nothing is ranked: a view lists what
// matches newest first.

// The kinds a view that finds publications lists: posts and papers. A boost
// (a post with a target and no text of its own) is left out, as are replies,
// ratings, tags and feeds.
export const FIND_KINDS = ['post', 'paper'] as const;

// The longest query, in UTF-16 code units, and the most words in it.
export const QUERY_LENGTH = 200;
export const QUERY_WORDS = 8;

// The longest name an author result gives, in code points, as Memepool shows one.
const NAME_LENGTH = 64;

const SEPARATOR = /[^\p{L}\p{M}\p{N}]+/u;

const folded = (text: string) => text.normalize('NFKC').toLowerCase();

// A character of a script written without spaces between words.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

// Whether a string contains a character of a script written without spaces.
export const isUnspaced = (text: string): boolean => UNSPACED.test(text);

// The words of a query, or undefined when it is longer than QUERY_LENGTH,
// has more than QUERY_WORDS words, or has none.
export function queryWords(query: string): string[] | undefined {
    if (query.length > QUERY_LENGTH) {
        return undefined;
    }

    const words = [...new Set(folded(query).split(SEPARATOR).filter(word => word !== ''))];

    return words.length > 0 && words.length <= QUERY_WORDS ? words : undefined;
}

// The text a query is matched against: its words, normalized and lower-cased,
// each preceded by one space. A query word never contains a space, so it
// begins a word of the text exactly when the text contains a space followed
// by it, and a substring of the text never runs across two words.
function searchable(parts: string[]): string {
    return parts.map(part => folded(part).split(SEPARATOR).filter(word => word !== '').map(word => ` ${word}`).join('')).join('');
}

// What a text must contain to match each of `words`: a word that contains a
// character of a script written without spaces matches anywhere, and any
// other word matches after a space, at the start of a word of the text.
export function needlesOf(words: readonly string[]): string[] {
    return words.map(word => (isUnspaced(word) ? word : ` ${word}`));
}

// A test of whether texts (from `searchTextOf`, `bodyText` or `nameText`)
// match every one of `words` (from `queryWords`), made once for a query and
// applied to the texts of each publication or name. Each word may be matched
// in any of the texts. A needle never contains a space after its first
// character and every text begins with a space, so matching the texts one by
// one is the same as matching them joined.
export function matcher(words: readonly string[]): (...texts: string[]) => boolean {
    const needles = needlesOf(words);

    return (...texts) => needles.every(needle => texts.some(text => text.includes(needle)));
}

// The text of an object that a search reads with the object itself: its
// title, subtitle and summary (a paper's abstract), its inline text, and its
// own tags. The body of an article or a paper is read from IPFS separately
// (`bodyOf`, `bodyText`).
export function searchTextOf(object: Record<string, unknown>): string {
    const strings = ['title', 'subtitle', 'summary', 'text'].map(field => object[field]).filter((value): value is string => typeof value === 'string');
    const tags = Array.isArray(object.tags) ? object.tags.filter((tag): tag is string => typeof tag === 'string') : [];

    return searchable([...strings, ...tags]);
}

// The most a body read for a search may be, in bytes. A larger body is not
// searched; the rest of its publication still is.
export const BODY_LIMIT = 256 * 1024;

// The CID of the body a search reads for an object: the `content` of an
// article (a post with a title) or of a paper. Nothing for any other object.
// A paper's `pdf` and `source` files are not read.
export function bodyOf(object: Record<string, unknown>): string | undefined {
    const content = object.content as { cid?: unknown } | undefined;
    const titled = typeof object.title === 'string' && object.title.trim() !== '';

    return (object.kind === 'paper' || (object.kind === 'post' && titled)) && content && typeof content === 'object' && typeof content.cid === 'string'
        ? content.cid
        : undefined;
}

// What a search keeps of a body: each distinct word once, in the form of
// `searchTextOf`, so that a query matches it by the same rules. Repeated
// words are kept once, which keeps a long body small.
export function bodyText(body: string): string {
    return [...new Set(folded(body).split(SEPARATOR).filter(word => word !== ''))].map(word => ` ${word}`).join('');
}

// Whether an object is a boost: a post that names a target and has no text of its own.
export function isBoost(object: Record<string, unknown>): boolean {
    return object.kind === 'post' && typeof object.target === 'string' && object.text === undefined && object.content === undefined;
}

// The name an agent gives itself in its document's data, at its last version,
// with every run of control characters and spaces made one space and cut to
// NAME_LENGTH code points. Nothing for an asset, a deleted DID, or one with no
// name. A name is a claim anyone can make.
export function claimedName(history: ResolvedVersion[]): string | undefined {
    const last = history.at(-1);
    const data = last?.didDocumentData as { name?: unknown } | undefined;

    if (!last || last.didDocumentMetadata?.deactivated || last.didDocumentRegistration?.type !== 'agent'
        || !data || typeof data !== 'object' || typeof data.name !== 'string') {
        return undefined;
    }

    const name = Array.from(data.name.replace(/[\p{C}\p{Z}]+/gu, ' ').trim()).slice(0, NAME_LENGTH).join('').trim();

    return name === '' ? undefined : name;
}

// The text an author's name is matched against.
export const nameText = (name: string): string => searchable([name]);
