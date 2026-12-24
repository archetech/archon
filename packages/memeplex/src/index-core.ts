import { attribute, namedGrants } from './attribution.js';
import { chains, continuesOf } from './chain.js';
import type { Unchained } from './chain.js';
import { coauthors, currentRatings, ratingValue } from './views.js';
import type { Publication } from './attribution.js';
import { readGrant } from './grant.js';
import type { Grant, ResolvedVersion } from './grant.js';
import type { Coauthor } from './views.js';
import type { Relation } from './validate.js';
import type { Passage } from './passage.js';
import { entryDids, readCollection } from './collection.js';
import type { CollectionDocument, CollectionEntry } from './collection.js';
import { FIND_KINDS, bodyOf, bodyText, claimedName, isBoost, matcher, nameText, needlesOf, searchTextOf } from './find.js';
import { WordIndex } from './find-index.js';
import type { Candidates } from './find-index.js';
import { leadOf, previewOf } from './excerpt.js';
import type { Lead, Preview } from './excerpt.js';

// An index of publications, derived from the versions of the DIDs it is handed:
// docs/plans/memeplex-1436.md, "A graph anyone can reconstruct".
//
// A publication is one object or a chain of objects that continue one another
// ("Continuing a publication"). It is held and listed once, by the DID of its
// first object, and found by the DID of any object in it.
//
// The index holds the versions of each DID, as a Gatekeeper resolves them, and
// nothing it could not derive again from those. Every view is a function of the
// versions held, so an index filled in any order, or refilled from nothing,
// answers the same as one kept up to date. It fetches nothing: whoever runs it
// asks a Gatekeeper which DIDs changed and hands over the versions of each.
//
// The bodies of articles and papers, which a search also reads, and the
// documents that hold the contents of collections are the exception: they are
// on IPFS, and whoever runs the index reads the ones it names (`wantedBodies`,
// `wantedDocuments`) and hands each over (`setBody`, `setDocument`) when it
// has it. A search covers the bodies handed over so far, and a collection has
// contents once its document is handed over.

// A reply in a thread, with how far below the thread's target it sits: 1 for a
// reply to the target, 2 for a reply to that, and so on.
export interface Reply {
    publication: Publication;
    depth: number;
}

// A word tag applied to a publication by one of the labellers a reader trusts.
// `passage` is the tag's `passage` as published, where it names one: the
// indexer does not check it against the publication's text. `hides` is set, to
// true, only when the reader named the tag among the labels that hide a
// publication, and never on a label on a passage, since hiding labels act on
// the whole version.
export interface Label {
    tag: string;
    author: string;
    passage?: Passage;
    hides?: true;
}

// The authors a reader does not want to see. Unlike the site's block lists, it
// is given with each read and never stored on the index.
export type Hidden = ReadonlySet<string>;

const NONE: Hidden = new Set();

function compare<T extends string | number>(a: T, b: T): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

// Labels by tag, then author, then passage, a label on the whole version first.
function byLabel(a: Label, b: Label): number {
    if (a.tag !== b.tag || a.author !== b.author) {
        return compare(a.tag, b.tag) || compare(a.author, b.author);
    }
    if (!a.passage || !b.passage) {
        return (a.passage ? 1 : 0) - (b.passage ? 1 : 0);
    }
    return compare(a.passage.start, b.passage.start) || compare(a.passage.end, b.passage.end) || compare(a.passage.exact, b.passage.exact);
}

// A tag value that is a reaction rather than a word: exactly one RGI emoji.
// The `v` flag is passed at run time because the compile target predates it.
const EMOJI = new RegExp('^\\p{RGI_Emoji}$', 'v');

// Whether a tag object applies a word (a label) rather than a reaction. A tag
// with an `image` is a custom emoji, which is a reaction whatever its text.
export function isWordTag(object: Record<string, any>): boolean {
    return typeof object.tag === 'string' && object.image === undefined && !EMOJI.test(object.tag);
}

// A relation a publication states to a version of another object
// (`relations`), as it is listed under the target: the relation and the
// version of the target it names.
export interface Stated {
    relation: Relation;
    targetVersion: string;
}

// A relation stated about a publication by a publication of the same author,
// which is shown on the target: `did` is the first DID of the publication
// that states it.
export interface Related extends Stated {
    did: string;
}

// The kinds whose schema allows `relations`.
const RELATING_KINDS = ['post', 'paper', 'collection'];

// The relations a version states, each once: what the schema of a post, a
// paper or a collection allows, and nothing for another kind.
function relationsOf(memeplex: Record<string, any>): (Stated & { target: string })[] {
    const listed = RELATING_KINDS.includes(memeplex.kind) && Array.isArray(memeplex.relations) ? memeplex.relations : [];
    const found = new Map<string, Stated & { target: string }>();

    for (const { relation, target, targetVersion } of listed) {
        if (typeof relation === 'string' && typeof target === 'string' && typeof targetVersion === 'string') {
            found.set(JSON.stringify([relation, target, targetVersion]), { relation: relation as Relation, target, targetVersion });
        }
    }

    return [...found.values()];
}

// One entry of a collection's contents as a view gives it: the entry as its
// document has it, with the member's publication where the member is
// attributed and published (at the entry's `version`, where it names one),
// and `confirmed` where the member's version shown states that it is part of
// the collection. A member that is blocked or hidden is left out: its entry
// stays as a heading only when it has entries under it.
export interface ContentsEntry {
    did?: string;
    version?: string;
    title?: string;
    // As the indexer serves it, with `labels` when asked with labellers, and
    // `preview` for an article or paper whose body it has read and for a
    // short post (`contentsPreviewOf`).
    publication?: Publication & { labels?: Label[]; preview?: Preview };
    // Set by the indexer, in place of `publication`, on a member whose
    // publication did not fit in what one read of the contents gives.
    omitted?: true;
    confirmed?: true;
    entries?: ContentsEntry[];
}

// A collection a publication is published in: one whose contents list it and
// that it states it is part of. `previous` and `next` are the members on
// either side of it in reading order, among those so published.
export interface PublishedIn {
    did: string;
    title: string;
    previous?: string;
    // The version of `previous` the collection's entry names, where it names one.
    previousVersion?: string;
    // The title the collection's entry gives `previous`, where it gives one.
    previousTitle?: string;
    next?: string;
    // The version of `next` the collection's entry names, where it names one.
    nextVersion?: string;
    // The title the collection's entry gives `next`, where it gives one.
    nextTitle?: string;
}

// The entry that lists a member, as a walk of contents keeps it for the
// member's neighbours: the version it names and the title it gives.
type Listing = Pick<ContentsEntry, 'version' | 'title'>;

// The members on either side of `did` among those in `order`, each with the
// version its entry names and the title it gives, where it has them.
function neighboursIn(order: Map<string, Listing>, did: string): Omit<PublishedIn, 'did' | 'title'> {
    const members = [...order.keys()];
    const at = members.indexOf(did);
    const neighbour = (index: number, name: 'previous' | 'next') => {
        const { version, title } = order.get(members[index])!;

        return {
            [name]: members[index],
            ...(version !== undefined ? { [`${name}Version`]: version } : {}),
            ...(title !== undefined ? { [`${name}Title`]: title } : {}),
        };
    };

    return {
        ...(at > 0 ? neighbour(at - 1, 'previous') : {}),
        ...(at >= 0 && at < members.length - 1 ? neighbour(at + 1, 'next') : {}),
    };
}

// How many leads of short posts' texts the index keeps for collections'
// contents: those of the largest collection a document may list, five times.
const TEXT_LEADS = 10_000;

// How many collections a walk enters one inside another, the top one included.
export const WALK_DEPTH = 8;

// How many entries of collections' contents a walk reads before it enters no
// further collection: ten collections of the most entries a document may
// list, or a periodical of 400 issues of 50 entries each. Each publication is
// taken once, but a collection can list many others, each of up to 2,000
// entries, so without this one read could build the contents of every
// collection in the index.
export const WALK_ENTRIES = 20_000;

// How many publications a view that finds publications lists: 20 pages of 50,
// more than a reader pages through. A search stops scanning once it has found
// one more than this, which tells the caller that the list was cut.
export const FIND_RESULTS = 1000;

// How many publications may change, and how many characters of search text
// and body words they may have, before the changes are taken into the indexes
// the find views read (`FindIndex`). Until then, a find view tests each
// publication that changed along with what the indexes give.
const FIND_PENDING = 2000;
const FIND_PENDING_TEXT = 4_000_000;

// How many indexes of one level are merged into one of the next.
const FIND_MERGE = 4;

// Content on IPFS that the publications held refer to by CID, which whoever
// runs the index reads and hands over. Each CID is read once for every
// publication that refers to it, so an edit that keeps it reads nothing, and
// it is dropped when no publication refers to it. Content that could not be
// read, or that `parse` does not accept, is not asked for again until a
// publication that refers to it is filed again, which happens when it changes.
class Fetched<T> {
    private refs = new Map<string, Set<string>>();
    private values = new Map<string, T>();
    private wanted = new Set<string>();
    private failed = new Set<string>();
    // CIDs whose last reference was removed while the index changed. They are
    // dropped once the change is complete, since working a chain out again
    // removes and files its publications and would otherwise read them again.
    private unreferenced = new Set<string>();

    constructor(private readonly parse: (text: string) => T | undefined) {}

    link(cid: string, did: string): void {
        this.refs.set(cid, (this.refs.get(cid) ?? new Set()).add(did));
        this.unreferenced.delete(cid);
        this.failed.delete(cid);
        if (!this.values.has(cid)) {
            this.wanted.add(cid);
        }
    }

    unlink(cid: string | undefined, did: string): void {
        const set = cid === undefined ? undefined : this.refs.get(cid);

        if (set) {
            set.delete(did);
            if (set.size === 0) {
                this.refs.delete(cid!);
                this.unreferenced.add(cid!);
            }
        }
    }

    dropUnreferenced(): void {
        for (const cid of this.unreferenced) {
            if (!this.refs.has(cid)) {
                this.values.delete(cid);
                this.wanted.delete(cid);
                this.failed.delete(cid);
            }
        }
        this.unreferenced.clear();
    }

    wantedCids(): IterableIterator<string> {
        return this.wanted.values();
    }

    // The DIDs that refer to a CID.
    referrers(cid: string): Iterable<string> {
        return this.refs.get(cid) ?? [];
    }

    // Hands over the text stored under a CID, or undefined when it could not
    // be read. Content no publication refers to any more is not kept.
    set(cid: string, text: string | undefined): void {
        if (!this.refs.has(cid)) {
            return;
        }
        this.wanted.delete(cid);

        const value = text === undefined ? undefined : this.parse(text);

        if (value === undefined) {
            this.failed.add(cid);
        }
        else {
            this.values.set(cid, value);
        }
    }

    get(cid: string | undefined): T | undefined {
        return cid === undefined ? undefined : this.values.get(cid);
    }

    get counts(): { referenced: number; read: number; failed: number } {
        return { referenced: this.refs.size, read: this.values.size, failed: this.failed.size };
    }
}

// The CID of the document of a published collection: what its contents are
// read from. Nothing for any other object.
function documentOf(publication: Publication): string | undefined {
    const content = publication.memeplex?.content as { cid?: unknown } | undefined;

    return publication.state === 'published' && kindOf(publication) === 'collection' && content && typeof content === 'object' && typeof content.cid === 'string'
        ? content.cid
        : undefined;
}

export interface RatingSummary {
    // The ratings that count: one for each author.
    ratings: Publication[];
    // Their mean on the scale from 0 to 1, when there is at least one.
    mean?: number;
}

const kindOf = (publication: Publication) => publication.memeplex?.kind as string | undefined;

// When the version a publication began with was anchored, for ordering.
function createdAt(publication: Publication): number {
    const first = publication.versions[0];

    return first?.outcome === 'attributed' ? Date.parse(first.position.time) : NaN;
}

// Newest first; two anchored at one time, by DID, so the order never depends on
// the order of arrival.
function newestFirst(a: Publication, b: Publication): number {
    return createdAt(b) - createdAt(a) || (a.did! < b.did! ? -1 : 1);
}

// `createdAt`, kept with the publication it was read from. A publication the
// index holds is replaced, never changed, when its history changes.
const createdTimes = new WeakMap<Publication, number>();

function createdTime(publication: Publication): number {
    let time = createdTimes.get(publication);

    if (time === undefined) {
        time = createdAt(publication);
        createdTimes.set(publication, time);
    }

    return time;
}

// One publication a view that finds publications lists, with when its
// creation was anchored, its search text, and the CID of its body.
interface Findable {
    publication: Publication;
    time: number;
    text: string;
    body?: string;
}

// Newest first by creation, as a timeline is; two anchored at one time, by DID.
function newestCreatedFirst(a: Findable, b: Findable): number {
    return b.time - a.time || (a.publication.did! < b.publication.did! ? -1 : 1);
}

// A post with a title, which is an article.
const isArticle = (each: Publication) => typeof each.memeplex?.title === 'string' && each.memeplex.title.trim() !== '';

// An author found by name: the name it claims, how many posts, papers and
// replies it has published, and when the creation of the latest was anchored.
export interface AuthorResult {
    did: string;
    name: string;
    publications: number;
    latest: string;
}

// The kinds of object a timeline holds.
export const TIMELINE_KINDS = ['post', 'paper', 'reply'] as const;

// The kinds of object an author's activity holds.
export const ACTIVITY_KINDS = ['post', 'paper', 'reply', 'rating', 'tag'] as const;

// The tag an author puts on a publication of their own to pin it to their
// profile, and the kinds of publication a pin can name: those an author's
// page lists. A pin is a reader convention (docs/plans/memeplex-reference-1436.md,
// "Pins"), not a rule of validity.
export const PINNED = 'pinned';
export const PINNABLE_KINDS = ['post', 'paper', 'reply', 'feed', 'collection'] as const;

// A publication an author pinned, and the tag object that pins it.
export interface Pinned {
    publication: Publication;
    pin: Publication;
}

// The DIDs an object's data mentions.
function mentionsOf(data: Record<string, unknown> | undefined): string[] {
    const mentions = data?.mentions;

    return Array.isArray(mentions) ? mentions.filter((each): each is string => typeof each === 'string') : [];
}

// An entry of an author's activity: a publication, and, where it is listed
// because it mentions the author and the mention began after its creation,
// when the mention began.
export type Activity = Publication & { mentionedAt?: string };

// Where a publication is filed, by the DID of its first object.
interface Filed {
    author?: string;
    target?: string;
    coauthors?: string[];
    // The users the version shown mentions, each with when its mention of
    // them began (`mentionedSince`).
    mentioned?: Map<string, number>;
    // The CID of the body a search reads and a list's preview is made from,
    // for a published article or paper.
    body?: string;
    // The objects the version shown states a relation to.
    related?: string[];
    // The CID of the document of a published collection.
    document?: string;
    // The key in `byLabel` of a tag object.
    label?: string;
    chain: string[];
}

// An index of posts and papers the find views list: the publications, newest
// first by when their creation was anchored, the words of each one's search
// text and body (`words`), each one's own tags (`tags`), and the untitled
// posts, the articles and the papers apart (`categories`). Each is named by
// its place in `list`, and every list of places is ascending.
interface FindIndex {
    list: Findable[];
    // How many entries are no longer in use, since their publications changed.
    unused: number;
    // How many times its entries were merged from indexes of a lower level.
    level: number;
    words: WordIndex;
    tags: Map<string, Int32Array>;
    categories: [Int32Array, Int32Array, Int32Array];
}

// The place of a publication among `FindIndex.categories`.
function categoryOf(publication: Publication): number {
    return kindOf(publication) === 'paper' ? 2 : isArticle(publication) ? 1 : 0;
}

export class MemeplexIndex {
    private histories = new Map<string, ResolvedVersion[]>();
    // What `attribute` makes of each object on its own.
    private own = new Map<string, Publication>();
    // Each publication, by the DID of its first object, and the first object
    // of the publication each object is part of.
    private publications = new Map<string, Publication>();
    private firstOf = new Map<string, string>();
    // Why an object that continues another is not part of its publication.
    private unchainedOf = new Map<string, Unchained>();
    // Where each object and each publication is filed, kept apart from the
    // publications handed out so that nothing a caller does to one can leave
    // the index filed wrongly.
    private filedObjects = new Map<string, { grants?: string[]; continues?: string }>();
    private filed = new Map<string, Filed>();
    // The objects whose versions name each grant, and whose creations name each
    // object they continue.
    private byGrant = new Map<string, Set<string>>();
    private byContinues = new Map<string, Set<string>>();
    // The publications, by their first DID, of each author and each target,
    // and the papers listing each coauthor.
    private byAuthor = new Map<string, Set<string>>();
    private byTarget = new Map<string, Set<string>>();
    private byCoauthor = new Map<string, Set<string>>();
    // The publications, by their first DID, whose version shown mentions each user.
    private byMentioned = new Map<string, Set<string>>();
    // The publications, by their first DID, whose version shown states a
    // relation to each object.
    private byRelated = new Map<string, Set<string>>();
    // The tag objects, by their first DID, of each author and tag, under
    // `labelKey`: where the labels an author applied are found.
    private byLabel = new Map<string, Set<string>>();
    // The grants each user created, by the controller of the grant's creation,
    // and the user each grant is filed under.
    private byUser = new Map<string, Set<string>>();
    private grantUsers = new Map<string, string>();
    // The DIDs a site's block lists name: authors and objects. Views leave out
    // what is blocked; the histories and publications held are unaffected.
    private blockedDids = new Set<string>();

    // Sets the blocked DIDs. An object is blocked when its own DID or its
    // author's DID is in the set. Views are filtered as they are built, so a
    // change to the set takes effect at once and needs no rebuild.
    setBlocked(dids: Iterable<string>): void {
        this.blockedDids = new Set(dids);
    }

    // The DIDs of the objects a publication is made of.
    private static didsOf(publication: Publication): string[] {
        return publication.chain ?? [publication.did!];
    }

    // Whether a set names a publication: the DID of any object in it, or its author.
    private static names(set: ReadonlySet<string>, publication: Publication): boolean {
        return set.has(publication.memeplex?.author) || MemeplexIndex.didsOf(publication).some(did => set.has(did));
    }

    private blocked(publication: Publication): boolean {
        return MemeplexIndex.names(this.blockedDids, publication);
    }

    // Whether a publication is blocked by the site or hidden by the reader.
    private excluded(publication: Publication, hides: Hidden): boolean {
        return this.blocked(publication) || MemeplexIndex.names(hides, publication);
    }

    // Records the versions of a DID, replacing any held for it. With no versions
    // the DID is removed. Versions of DIDs that are neither objects nor
    // grants are kept out.
    put(did: string, history: ResolvedVersion[]): void {
        this.fileName(did, history);

        const data = history[0]?.didDocumentData as Record<string, unknown> | undefined;
        const relevant = history.length > 0 && data && typeof data === 'object'
            && (data.memeplex !== undefined || data.memeplexGrant !== undefined);

        if (relevant) {
            this.histories.set(did, history);
        }
        else {
            this.histories.delete(did);
        }

        this.fileGrant(did, relevant ? history : undefined);

        // A grant's history decides what is attributed under it. Deriving an object
        // files it under its grant again, so the set is copied before the walk.
        const derived = [did, ...this.byGrant.get(did) ?? []];
        const firsts = new Set<string>();
        const took = new Set<string>();
        // Whether an object held takes part in a chain: as its first object, or
        // as a continuation whose creation is attributed.
        const taking = (each: string) => this.own.has(each)
            && (this.creationAttributed(each) || this.filedObjects.get(each)?.continues === undefined);

        for (const each of derived) {
            if (taking(each)) {
                took.add(each);
                firsts.add(this.firstClaimed(each));
            }
            this.derive(each);
        }
        for (const each of derived) {
            if (taking(each)) {
                firsts.add(this.firstClaimed(each));
                continue;
            }
            if (!firsts.has(each)) {
                // A continuation whose creation is not attributed takes part in
                // no chain, so its original's is not worked out again: anyone can
                // create such a claim, and each would cost the whole chain. It
                // stays linked from the original, so it joins once it is
                // attributed.
                this.unfile(each);
            }
            if (took.has(each) && !firsts.has(this.firstClaimed(each))) {
                // An object that took part in a chain and no longer does is not
                // reached from that chain when it is removed or names another
                // object, but the objects that continue it still name it. Their
                // publications are worked out again from it, as the first
                // object they can be part of. Where the chain it still names
                // is already worked out again, that reaches them.
                firsts.add(each);
            }
        }
        for (const first of firsts) {
            this.chain(first);
        }
        this.bodyStore.dropUnreferenced();
        this.documentStore.dropUnreferenced();
        this.settleFind();
    }

    // Whether an object's creation is attributed on its own, which an object
    // must be to take part in a chain.
    private creationAttributed(did: string): boolean {
        return this.own.get(did)?.versions[0]?.outcome === 'attributed';
    }

    // The DID of the object a chain an object could be part of begins with: the
    // object itself, or the first of those it continues, by what their
    // creations claim, as far as the index holds them.
    private firstClaimed(did: string): string {
        const seen = new Set<string>();
        let first = did;

        while (!seen.has(first)) {
            seen.add(first);

            const named = this.filedObjects.get(first)?.continues;

            if (named === undefined) {
                break;
            }
            first = named;
        }

        return first;
    }

    private unlink(index: Map<string, Set<string>>, key: unknown, did: string) {
        if (typeof key === 'string') {
            const set = index.get(key);

            set?.delete(did);
            if (set?.size === 0) {
                index.delete(key);
            }
        }
    }

    private link(index: Map<string, Set<string>>, key: unknown, did: string) {
        if (typeof key === 'string') {
            index.set(key, (index.get(key) ?? new Set()).add(did));
        }
    }

    // Files a grant under the user who created it: the controller of its
    // creation, which no later version changes.
    private fileGrant(did: string, history: ResolvedVersion[] | undefined): void {
        const data = history?.[0]?.didDocumentData as Record<string, unknown> | undefined;
        const user = data?.memeplexGrant !== undefined ? history![0].didDocument?.controller : undefined;

        this.unlink(this.byUser, this.grantUsers.get(did), did);
        this.grantUsers.delete(did);
        if (typeof user === 'string') {
            this.grantUsers.set(did, user);
            this.link(this.byUser, user, did);
        }
    }

    // Attributes one object again from the histories held, on its own, and files
    // it by the grants its versions name and the object it continues.
    private derive(did: string): void {
        const before = this.filedObjects.get(did);
        const history = this.histories.get(did);
        const claimed = (history?.[0]?.didDocumentData as Record<string, any> | undefined)?.memeplex;

        // The grant links follow every grant the object's versions name, so that
        // the object is attributed again when one of those histories arrives or
        // changes.
        for (const grant of before?.grants ?? []) {
            this.unlink(this.byGrant, grant, did);
        }
        this.unlink(this.byContinues, before?.continues, did);
        this.filedObjects.delete(did);
        this.own.delete(did);

        if (!history || claimed === undefined) {
            return;
        }

        const filed: { grants?: string[]; continues?: string } = {};
        const grants = namedGrants(history);

        if (grants.length > 0) {
            filed.grants = grants;
            for (const grant of grants) {
                this.link(this.byGrant, grant, did);
            }
        }

        // An object is linked from the one it continues whatever becomes of it,
        // so that the chain is worked out again when either changes, and in
        // whichever order the two arrive.
        const continues = continuesOf(history)?.did;

        if (continues !== undefined) {
            filed.continues = continues;
            this.link(this.byContinues, continues, did);
        }

        this.own.set(did, attribute(history, grants.flatMap(grant => {
            const versions = this.histories.get(grant);

            return versions ? [versions] : [];
        })));
        this.filedObjects.set(did, filed);
    }

    // Works out again the publications of the objects that `first` begins a
    // chain of, and of every object that continues one of them, and files them.
    private chain(first: string): void {
        const objects: string[] = [];
        const waiting = [first];
        const seen = new Set<string>();

        while (waiting.length > 0) {
            const did = waiting.pop()!;

            if (seen.has(did)) {
                continue;
            }
            seen.add(did);
            if (this.own.has(did)) {
                objects.push(did);
            }
            waiting.push(...this.byContinues.get(did) ?? []);
        }

        for (const did of seen) {
            this.unfile(did);
        }

        const found = chains(objects.map(did => ({ versions: this.histories.get(did)!, publication: this.own.get(did)! })));

        for (const [did, publication] of found) {
            if (publication.continuation !== undefined) {
                this.unchainedOf.set(did, publication.continuation);
            }
            if (publication.current !== undefined && publication.did === did) {
                this.file(publication);
            }
        }
    }

    // Removes what is filed for an object: the publication it begins, and that
    // it is part of one or of none.
    private unfile(did: string): void {
        const before = this.filed.get(did);

        if (before) {
            this.unlink(this.byAuthor, before.author, did);
            this.unlink(this.byTarget, before.target, did);
            for (const coauthor of before.coauthors ?? []) {
                this.unlink(this.byCoauthor, coauthor, did);
            }
            for (const user of before.mentioned?.keys() ?? []) {
                this.unlink(this.byMentioned, user, did);
            }
            for (const related of before.related ?? []) {
                this.unlink(this.byRelated, related, did);
            }
            if (before.label !== undefined) {
                this.unlink(this.byLabel, before.label, did);
            }
            this.bodyStore.unlink(before.body, did);
            this.documentStore.unlink(before.document, did);
            for (const member of before.chain) {
                if (this.firstOf.get(member) === did) {
                    this.firstOf.delete(member);
                }
            }
            this.filed.delete(did);
        }
        if (this.publications.delete(did)) {
            this.findChanged(did);
        }
        this.searchTexts.delete(did);
        this.unchainedOf.delete(did);
    }

    // Files a publication under its first DID. Only an attributed publication
    // appears anywhere: a claim is not a publication.
    private file(publication: Publication): void {
        const did = publication.did!;
        const { author, target } = publication.memeplex!;
        // A copy of the chain, so that a caller changing the publication's
        // `chain` cannot leave `firstOf` naming members unfile does not remove.
        const filed: Filed = { chain: [...MemeplexIndex.didsOf(publication)] };

        this.publications.set(did, publication);
        this.searchTexts.set(did, searchTextOf(publication.memeplex!));
        for (const member of filed.chain) {
            this.firstOf.set(member, did);
        }
        filed.author = author;
        this.link(this.byAuthor, author, did);
        if (typeof target === 'string') {
            filed.target = target;
            this.link(this.byTarget, target, did);
        }
        // A paper's listed coauthors, without its own author, as `coauthors()` in views.ts reads them.
        const authors = publication.memeplex!.authors;
        if (kindOf(publication) === 'paper' && Array.isArray(authors)) {
            filed.coauthors = [...new Set(authors.filter((each: unknown) => typeof each === 'string' && each !== author))] as string[];
            for (const coauthor of filed.coauthors) {
                this.link(this.byCoauthor, coauthor, did);
            }
        }
        // The users the version shown mentions, without its own author, each
        // with when the mention began.
        const mentioned = this.mentionedSince(publication);

        mentioned.delete(author);
        for (const user of mentioned.keys()) {
            this.link(this.byMentioned, user, did);
        }
        if (mentioned.size > 0) {
            filed.mentioned = mentioned;
        }
        // The objects the version shown states a relation to, each filed under
        // the DID it names, as a response is filed under its target, so that
        // the relation is found through any object of the target's chain.
        const related = [...new Set(relationsOf(publication.memeplex!).map(each => each.target))];

        if (related.length > 0) {
            filed.related = related;
            for (const each of related) {
                this.link(this.byRelated, each, did);
            }
        }
        // A tag object, filed under its author and tag.
        if (kindOf(publication) === 'tag' && typeof publication.memeplex!.tag === 'string') {
            filed.label = MemeplexIndex.labelKey(author, publication.memeplex!.tag);
            this.link(this.byLabel, filed.label, did);
        }
        // The body of a published article or paper, which a search reads.
        const body = publication.state === 'published' ? bodyOf(publication.memeplex!) : undefined;

        if (body !== undefined) {
            filed.body = body;
            this.bodyStore.link(body, did);
        }
        // The document of a published collection, which holds its contents.
        const document = documentOf(publication);

        if (document !== undefined) {
            filed.document = document;
            this.documentStore.link(document, did);
        }

        this.filed.set(did, filed);
        this.findChanged(did);
    }

    // The users the version shown of a publication mentions, each with when
    // the mention began: when the first version was anchored of the attributed
    // versions up to the version shown that all mention the user. A mention
    // made by an edit began with that edit, and one an edit removed and a later
    // edit made again began again.
    private mentionedSince(publication: Publication): Map<string, number> {
        // Each object's versions by versionId, read once.
        const byVersion = new Map<string, Map<string, ResolvedVersion>>();
        const resolvedAt = (object: string, opid: string | undefined) => {
            let versions = byVersion.get(object);

            if (!versions) {
                versions = new Map((this.histories.get(object) ?? []).map(each => [each.didDocumentMetadata?.versionId ?? '', each]));
                byVersion.set(object, versions);
            }
            return opid === undefined ? undefined : versions.get(opid);
        };
        let since = new Map<string, number>();

        for (let at = 0; at <= (publication.current ?? -1); at++) {
            const version = publication.versions[at];

            if (version.outcome !== 'attributed') {
                continue;
            }

            const resolved = version.type === 'delete' ? undefined : resolvedAt(version.did ?? publication.did!, version.opid);
            const time = Date.parse(version.position.time);
            const now = new Map<string, number>();

            for (const user of mentionsOf((resolved?.didDocumentData as { memeplex?: Record<string, unknown> } | undefined)?.memeplex)) {
                now.set(user, since.get(user) ?? time);
            }
            since = now;
        }

        return since;
    }

    // The publications filed under a key, without the blocked ones and those
    // the reader hides, unless asked for every one.
    private under(index: Map<string, Set<string>>, key: string, hides: Hidden = NONE, everything = false): Publication[] {
        return [...index.get(key) ?? []].flatMap(did => this.publications.get(did) ?? [])
            .filter(each => everything || !this.excluded(each, hides));
    }

    // The objects a DID's publication is made of, or the DID alone when it has
    // none: what a response to it can name as its target.
    private targetsOf(did: string): string[] {
        const publication = this.publications.get(this.firstOf.get(did) ?? '');

        return publication ? MemeplexIndex.didsOf(publication) : [did];
    }

    // The publications that respond to an object or to any object of its
    // publication, without the blocked ones and those the reader hides.
    private responses(target: string, hides: Hidden = NONE): Publication[] {
        return [...new Set(this.targetsOf(target).flatMap(did => this.under(this.byTarget, did, hides)))];
    }

    // Whether the index holds a history for a DID, and every DID it holds one
    // for: objects, attributed or not, and grants.
    holds(did: string): boolean {
        return this.histories.has(did);
    }

    dids(): string[] {
        return [...this.histories.keys()];
    }

    // How many DIDs are held, and how many of them have a publication.
    get size(): { dids: number; publications: number } {
        return { dids: this.histories.size, publications: this.publications.size };
    }

    // The publication of an object, published or withdrawn: its own, or that of
    // the chain it is part of, which is the same for every object in the chain.
    // An object with no attributed version has none, and neither has a blocked
    // one, one the reader hides, or one that continues an object and is not part
    // of its publication.
    publication(did: string, hides: Hidden = NONE): Publication | undefined {
        const publication = this.publications.get(this.firstOf.get(did) ?? '');

        return publication && !this.excluded(publication, hides) ? publication : undefined;
    }

    // Why an object that continues another is not part of its publication, or
    // nothing when it is, or names none.
    unchained(did: string): Unchained | undefined {
        return this.unchainedOf.get(did);
    }

    // An object as it was at one of its versions, which is what a response to
    // it cites: the publication with `current` at that version and `memeplex`
    // as the version had it. Its `state` is the object's own, so one since
    // withdrawn says so. In a chain, that is the state of the object whose
    // version is cited, as it is attributed on its own, while `did`, `chain`
    // and `head` still name the publication it is part of.
    //
    // A version that is not in the object's history is 'no-revision': a
    // response continues to mean the version it cited, and no other stands in
    // for one that is gone. So is a version that is in the history and is not
    // attributed, or is the object's deletion, since neither is something the
    // author published.
    revision(did: string, versionId: string, hides: Hidden = NONE): Publication | 'no-revision' | undefined {
        const publication = this.publication(did, hides);

        if (!publication) {
            return undefined;
        }

        const at = publication.versions.findIndex(each => each.opid === versionId);
        const version = publication.versions[at];
        // The version is of the object it names, which in a chain may be
        // another object than `did`.
        const data = this.histories.get(version?.did ?? did)?.find(each => each.didDocumentMetadata?.versionId === versionId)?.didDocumentData;
        const memeplex = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, any>).memeplex : undefined;

        if (!version || version.outcome !== 'attributed' || version.type === 'delete' || memeplex === undefined) {
            return 'no-revision';
        }

        const state = version.did === undefined ? publication.state : this.own.get(version.did)?.state ?? publication.state;

        return { ...publication, state, current: at, memeplex };
    }

    // What the authors have published and not withdrawn, newest first: posts,
    // papers and replies, or those of them that `kinds` names. A reply is part
    // of a conversation, and a reader may want an author's posts without them.
    //
    // `titled` is of the posts among them: with it, those that have a title,
    // which are articles, or those that have none. An article is a post, and
    // is told from one by its title alone.
    //
    // Every view leaves out the publications of the authors in `hides`.
    timeline(authors: string[], kinds: readonly string[] = TIMELINE_KINDS, titled?: boolean, hides: Hidden = NONE): Publication[] {
        const wanted = TIMELINE_KINDS.filter(kind => kinds.includes(kind));
        const article = (each: Publication) => typeof each.memeplex?.title === 'string' && each.memeplex.title.trim() !== '';

        return [...new Set(authors)]
            .flatMap(author => this.under(this.byAuthor, author, hides))
            .filter(each => each.state === 'published' && wanted.includes(kindOf(each) as typeof wanted[number])
                && (titled === undefined || kindOf(each) !== 'post' || article(each) === titled))
            .sort(newestFirst);
    }

    // What others have done to an author's objects, newest first: their published
    // responses to any object attributed to the author (replies, boosts, quote
    // posts, tags and ratings), their published papers that list the author
    // as a coauthor, and their published posts, papers and replies whose
    // version shown mentions the author. `kinds` limits the result to those kinds.
    //
    // Each is listed at its creation, except a publication listed only because
    // it mentions the author, where the mention began after the creation: it
    // is listed when the mention began, given as `mentionedAt`, so that a
    // mention an edit made is new activity.
    activity(author: string, kinds: readonly string[] = ACTIVITY_KINDS, hides: Hidden = NONE): Activity[] {
        // Responses to a blocked object of the author's are not blocked themselves.
        const responses = this.under(this.byAuthor, author, NONE, true).flatMap(object => this.responses(object.did!, hides));
        const papers = this.under(this.byCoauthor, author, hides);
        const atCreation = new Set([...responses, ...papers]);
        const mentioning = this.under(this.byMentioned, author, hides).filter(each => !atCreation.has(each)).map((each): Activity => {
            const since = this.filed.get(each.did!)?.mentioned?.get(author);

            return since !== undefined && since > createdTime(each) ? { ...each, mentionedAt: new Date(since).toISOString() } : each;
        });
        const listedAt = (each: Activity) => (each.mentionedAt !== undefined ? Date.parse(each.mentionedAt) : createdTime(each));

        return [...atCreation, ...mentioning]
            .filter(each => each.state === 'published' && each.memeplex!.author !== author && kinds.includes(kindOf(each)!))
            .sort((a, b) => listedAt(b) - listedAt(a) || (a.did! < b.did! ? -1 : 1));
    }

    // The replies to an object and the replies to those, each directly after the
    // one it answers and the replies to one object oldest first. A withdrawn
    // reply stays as a tombstone so that the replies under it keep their place.
    // A blocked reply, or one by a hidden author, is left out with every reply
    // under it, and a blocked object or one by a hidden author has no thread.
    //
    // The list is flat and built without recursion: anyone can publish a chain of
    // replies as long as they like, and a thread must not fail for its depth. A
    // reply names its target in its creation, which its own DID is the hash of, so
    // no reply can be above itself. A reply to any object of a chain is a reply
    // to its publication, and a publication is listed once, so the walk also
    // keeps note of what it has listed.
    thread(target: string, hides: Hidden = NONE): Reply[] {
        const repliesTo = (did: string, depth: number): Reply[] => this.responses(did, hides)
            .filter(each => kindOf(each) === 'reply')
            .sort(newestFirst)
            .map(publication => ({ publication, depth }));

        const thread: Reply[] = [];
        const listed = new Set<Publication>();
        const root = this.publications.get(this.firstOf.get(target) ?? '');
        // Newest first on the stack, so that the oldest is taken first.
        const waiting = this.blockedDids.has(target) || (root && this.excluded(root, hides)) ? [] : repliesTo(target, 1);

        while (waiting.length > 0) {
            const reply = waiting.pop()!;

            if (listed.has(reply.publication)) {
                continue;
            }
            listed.add(reply.publication);
            thread.push(reply);
            for (const below of repliesTo(reply.publication.did!, reply.depth + 1)) {
                waiting.push(below);
            }
        }

        return thread;
    }

    // The feeds an author has published and not withdrawn, newest first. A
    // feed is in no timeline, thread or activity; this is the one view of it
    // besides the publication itself.
    feeds(author: string): Publication[] {
        return this.under(this.byAuthor, author)
            .filter(each => each.state === 'published' && kindOf(each) === 'feed')
            .sort(newestFirst);
    }

    // The collections an author has published and not withdrawn, newest
    // first. Like a feed, a collection is in no timeline, thread, activity or
    // search; its members are ordinary publications.
    collections(author: string): Publication[] {
        return this.under(this.byAuthor, author)
            .filter(each => each.state === 'published' && kindOf(each) === 'collection')
            .sort(newestFirst);
    }

    // The publications an author pinned, newest pin first by when the tag's
    // creation was anchored. A pin is a published `pinned` tag of the author's
    // whose target is a publication of the same author that is published and
    // of a kind an author's page lists. It names the publication through any
    // object of its chain, and shows the publication as it is now, whichever
    // version the tag names. Anyone else's `pinned` tag pins nothing. A
    // publication is listed once, at its newest pin; one that is blocked or
    // hidden is left out, and so are pins that are.
    pinned(author: string, hides: Hidden = NONE): Pinned[] {
        const listed = new Set<string>();

        return this.under(this.byLabel, MemeplexIndex.labelKey(author, PINNED), hides)
            .filter(pin => pin.state === 'published' && kindOf(pin) === 'tag' && pin.memeplex!.tag === PINNED && pin.memeplex!.author === author)
            .sort(newestFirst)
            .flatMap(pin => {
                const { target } = pin.memeplex!;
                const first = typeof target === 'string' ? this.firstOf.get(target) : undefined;
                const publication = first === undefined ? undefined : this.publications.get(first);

                if (!publication || listed.has(first!) || publication.state !== 'published' || publication.memeplex?.author !== author
                    || !(PINNABLE_KINDS as readonly string[]).includes(kindOf(publication) ?? '') || this.excluded(publication, hides)) {
                    return [];
                }
                listed.add(first!);
                return [{ publication, pin }];
            });
    }

    // rule: undefined while it has not been handed over, and when it could
    // not be read or breaks a rule.
    private documentFor(collection: Publication): CollectionDocument | undefined {
        return this.documentStore.get(this.filed.get(collection.did!)?.document);
    }

    // Whether a publication's version shown states that it is part of the
    // publication made of `objects`, at any version of any of them.
    private statesPartOf(member: Publication, objects: ReadonlySet<string>): boolean {
        return relationsOf(member.memeplex!).some(each => each.relation === 'part-of' && objects.has(each.target));
    }

    // The member an entry names, as the entry means it: its publication at
    // the entry's `version`, or its version shown, where it is attributed
    // and published. Undefined where it is not, and 'excluded' where it is
    // blocked or one the reader hides.
    private memberOf(entry: CollectionEntry, hides: Hidden): Publication | 'excluded' | undefined {
        const publication = this.publications.get(this.firstOf.get(entry.did!) ?? '');

        // An entry a block list or the reader's hides names by its own DID is
        // left out whether or not it names an attributed publication.
        if (this.blockedDids.has(entry.did!) || hides.has(entry.did!)) {
            return 'excluded';
        }
        if (!publication) {
            return undefined;
        }
        if (this.excluded(publication, hides)) {
            return 'excluded';
        }

        const shown = entry.version === undefined ? publication : this.revision(entry.did!, entry.version, hides);

        return typeof shown === 'object' && shown.state === 'published' ? shown : undefined;
    }

    // The Markdown a published collection's document gives to present it
    // (`text`), where its document has been read, follows the rules and has
    // one. It is presentation only: `contents` and everything read from it
    // come from the document's entries.
    presentation(did: string, hides: Hidden = NONE): string | undefined {
        const collection = this.publication(did, hides);

        return collection && kindOf(collection) === 'collection' && collection.state === 'published' ? this.documentFor(collection)?.text : undefined;
    }

    // The contents of a collection: its document's entries, each with the
    // member it names where that member is attributed and published, and
    // `confirmed` where the member's version shown states that it is part of
    // the collection. Undefined when the DID's publication is not a
    // published collection whose document has been read and follows the
    // rules. A blocked member, or one the reader hides, is left out, and its
    // entry stays as a heading, without `did` and `version`, only when
    // entries are under it.
    contents(did: string, hides: Hidden = NONE): ContentsEntry[] | undefined {
        const collection = this.publication(did, hides);
        const document = collection && kindOf(collection) === 'collection' && collection.state === 'published' ? this.documentFor(collection) : undefined;

        if (!collection || !document) {
            return undefined;
        }

        const objects = new Set(MemeplexIndex.didsOf(collection));
        const shown = (entries: CollectionEntry[]): ContentsEntry[] => entries.flatMap(entry => {
            const below = entry.entries ? shown(entry.entries) : undefined;
            const under = below && below.length > 0 ? { entries: below } : {};
            const title = entry.title !== undefined ? { title: entry.title } : {};

            // A heading stays only while something is left under it.
            if (entry.did === undefined) {
                return below && below.length > 0 ? [{ ...title, ...under }] : [];
            }

            const member = this.memberOf(entry, hides);

            if (member === 'excluded') {
                return below && below.length > 0 ? [{ ...title, ...under }] : [];
            }

            const confirmed = member && this.statesPartOf(this.publications.get(member.did!)!, objects) ? { confirmed: true as const } : {};

            return [{
                did: entry.did,
                ...(entry.version !== undefined ? { version: entry.version } : {}),
                ...title,
                ...(member ? { publication: member } : {}),
                ...confirmed,
                ...under,
            }];
        });

        return shown(document.entries);
    }

    // The collections a publication is published in, newest first: published
    // collections, not blocked or hidden, whose contents list any object of
    // the publication and that the publication's version shown states it is
    // part of. Neither side alone counts. Each is given with its title and the
    // members on either side of the publication in reading order, among the
    // members the collection's contents confirm; a member listed twice is
    // placed where it is first listed.
    publishedIn(did: string, hides: Hidden = NONE): PublishedIn[] {
        const member = this.publication(did, hides);

        if (!member || member.state !== 'published') {
            return [];
        }

        const mine = new Set(MemeplexIndex.didsOf(member));
        const named = new Set(relationsOf(member.memeplex!).filter(each => each.relation === 'part-of').map(each => this.firstOf.get(each.target)));
        const collections = [...named].flatMap(first => {
            const collection = first === undefined ? undefined : this.publication(first, hides);
            const document = collection && kindOf(collection) === 'collection' && collection.state === 'published' ? this.documentFor(collection) : undefined;

            return collection && document && entryDids(document.entries).some(each => mine.has(each)) ? [collection] : [];
        });

        return collections.sort(newestFirst).map(collection => {
            // The confirmed members in reading order, each once, with the
            // version and title of the entry where it is first listed, if any.
            const order = new Map<string, Listing>();
            const walk = (entries: ContentsEntry[]) => {
                for (const entry of entries) {
                    if (entry.confirmed && !order.has(entry.publication!.did!)) {
                        order.set(entry.publication!.did!, { version: entry.version, title: entry.title });
                    }
                    if (entry.entries) {
                        walk(entry.entries);
                    }
                }
            };

            walk(this.contents(collection.did!, hides) ?? []);

            return { did: collection.did!, title: collection.memeplex!.title, ...neighboursIn(order, member.did!) };
        });
    }

    // A publication read as part of the collection `top` and the collections
    // in it: the members on either side of it when the collection is read
    // depth first. The order is each confirmed member of `top` in reading
    // order, where a member that is itself a published collection is followed
    // by its own members, read the same way from its current contents,
    // whatever version its entry names. Each publication is taken once, where it is
    // first reached, so collections that include each other end, and no more
    // than WALK_DEPTH collections are entered one inside another. Once
    // WALK_ENTRIES entries have been read, no further collection is entered.
    // Undefined when `top` is not a published collection or the walk does not
    // reach the publication.
    walk(top: string, did: string, hides: Hidden = NONE): PublishedIn | undefined {
        const collection = this.publication(top, hides);
        const member = this.publication(did, hides);

        if (!collection || kindOf(collection) !== 'collection' || collection.state !== 'published' || !member) {
            return undefined;
        }

        const order = new Map<string, Listing>();
        const entered = new Set<string>([collection.did!]);
        let read = 0;
        const visit = (contents: ContentsEntry[], depth: number) => {
            for (const entry of contents) {
                const reached = entry.confirmed ? entry.publication! : undefined;

                read += 1;
                if (reached && !order.has(reached.did!) && !entered.has(reached.did!)) {
                    order.set(reached.did!, { version: entry.version, title: entry.title });

                    if (kindOf(reached) === 'collection' && depth < WALK_DEPTH && read < WALK_ENTRIES) {
                        entered.add(reached.did!);
                        visit(this.contents(reached.did!, hides) ?? [], depth + 1);
                    }
                }
                if (entry.entries) {
                    visit(entry.entries, depth);
                }
            }
        };

        visit(this.contents(collection.did!, hides) ?? [], 1);

        return order.has(member.did!) ? { did: collection.did!, title: collection.memeplex!.title, ...neighboursIn(order, member.did!) } : undefined;
    }

    // The grants a user has created, to any client, each as the verifier reads
    // it, by DID. A client that moves a user's objects to another client of
    // theirs finds that client's grant here: a grant's data does not name its
    // user, so a search of the node's documents cannot find a user's grants.
    grantsBy(user: string): { did: string; grant: Grant }[] {
        return [...this.byUser.get(user) ?? []]
            .sort()
            .map(did => ({ did, grant: readGrant(this.histories.get(did)!) }));
    }

    // The boosts and quote posts of an object: posts that name it as their target.
    boosts(target: string, hides: Hidden = NONE): Publication[] {
        return this.responses(target, hides)
            .filter(each => each.state === 'published' && kindOf(each) === 'post')
            .sort(newestFirst);
    }

    // The ratings of an object that count, and their mean. Ratings of any
    // object of a chain are of its publication, so one author's count once.
    ratings(target: string, hides: Hidden = NONE): RatingSummary {
        const ratings = currentRatings(this.responses(target, hides), () => target).sort(newestFirst);
        const values = ratings.map(each => ratingValue(each.memeplex as { rating: number; min: number; max: number }));

        return values.length ? { ratings, mean: values.reduce((sum, value) => sum + value, 0) / values.length } : { ratings };
    }

    // The tags others have put on an object: each value with the authors who
    // applied it, an author counted once for a value. Values are as published;
    // grouping spellings and telling reactions from labels is the reader's.
    tags(target: string, hides: Hidden = NONE): Map<string, string[]> {
        const applied = new Map<string, Set<string>>();

        for (const each of this.responses(target, hides)) {
            if (each.state === 'published' && kindOf(each) === 'tag') {
                const value: string = each.memeplex!.tag;

                applied.set(value, (applied.get(value) ?? new Set()).add(each.memeplex!.author));
            }
        }

        return new Map([...applied].sort(([a], [b]) => (a < b ? -1 : 1)).map(([value, authors]) => [value, [...authors].sort()]));
    }

    // The tags on an object, each the object that applies it: what one who
    // applied a tag withdraws to take it away.
    applied(target: string, hides: Hidden = NONE): Publication[] {
        return this.responses(target, hides)
            .filter(each => each.state === 'published' && kindOf(each) === 'tag')
            .sort(newestFirst);
    }

    // The word tags that the given labellers applied to the version of a
    // publication that it shows (`current`), published and not withdrawn: one
    // entry per tag, author and passage, sorted by tag, then author, then
    // passage, a label on the whole version first. Tags by a blocked author are
    // left out like any blocked object, and so are tags by an author in `hides`.
    // A label on the whole version whose tag is in `hideLabels` is marked
    // `hides: true`.
    labels(publication: Publication, labellers: ReadonlySet<string>, hides: Hidden = NONE, hideLabels: ReadonlySet<string> = NONE): Label[] {
        const version = publication.versions[publication.current ?? -1]?.opid;
        const found = new Map<string, Label>();

        if (!publication.did || !version || labellers.size === 0) {
            return [];
        }
        for (const each of this.responses(publication.did, hides)) {
            const object = each.memeplex!;

            if (each.state === 'published' && kindOf(each) === 'tag' && labellers.has(object.author)
                && object.targetVersion === version && isWordTag(object)) {
                const passage: Passage | undefined = object.passage;
                const label: Label = { tag: object.tag, author: object.author };

                if (passage !== undefined) {
                    label.passage = passage;
                }
                else if (hideLabels.has(object.tag)) {
                    label.hides = true;
                }
                found.set(JSON.stringify([object.tag, object.author, passage ? [passage.start, passage.end, passage.exact] : null]), label);
            }
        }

        return [...found.values()].sort(byLabel);
    }

    // A copy of a publication with its `labels` from the given labellers, an
    // empty list where it has none.
    labelled<T extends Publication>(publication: T, labellers: ReadonlySet<string>, hides: Hidden = NONE, hideLabels: ReadonlySet<string> = NONE): T & { labels: Label[] } {
        return { ...publication, labels: this.labels(publication, labellers, hides, hideLabels) };
    }

    // The published publications whose version shown states a relation to an
    // object or to any object of its publication, newest first, each with the
    // relations it states to it: those named `relation`, or every one. Blocked
    // publications and those the reader hides are left out, and so is a
    // publication that states no relation of the kind asked for.
    relations(target: string, relation?: string, hides: Hidden = NONE): { publication: Publication; stated: Stated[] }[] {
        return this.statedBy(target, relation, hides);
    }

    // `relations`, restricted to one author's publications before they are
    // sorted, so that statements by others cost a read of `related` nothing
    // beyond the lookup.
    private statedBy(target: string, relation?: string, hides: Hidden = NONE, author?: string): { publication: Publication; stated: Stated[] }[] {
        const objects = new Set(this.targetsOf(target));
        const stating = [...new Set([...objects].flatMap(did => this.under(this.byRelated, did, hides)))]
            .filter(each => each.state === 'published' && (author === undefined || each.memeplex?.author === author))
            .sort(newestFirst);

        return stating.flatMap(publication => {
            const stated = new Map<string, Stated>();

            for (const each of relationsOf(publication.memeplex!)) {
                if (objects.has(each.target) && (relation === undefined || each.relation === relation)) {
                    stated.set(JSON.stringify([each.relation, each.targetVersion]), { relation: each.relation, targetVersion: each.targetVersion });
                }
            }

            return stated.size > 0 ? [{ publication, stated: [...stated.values()] }] : [];
        });
    }

    // The relations stated about a publication by publications of its own
    // author, newest first by when the stating publication's creation was
    // anchored: what is shown on the publication. Anyone else's statement is
    // listed by `relations` only, as a response is.
    related(did: string, hides: Hidden = NONE): Related[] {
        const author = this.publication(did, hides)?.memeplex?.author;

        return author === undefined ? [] : this.statedBy(did, undefined, hides, author)
            .flatMap(({ publication, stated }) => stated.map(each => ({ relation: each.relation, did: publication.did!, targetVersion: each.targetVersion })));
    }

    // How each coauthor a paper lists stands towards the revision it shows.
    coauthors(paper: string): Coauthor[] {
        const publication = this.publication(paper);

        return publication ? coauthors(publication, this.responses(paper)) : [];
    }

    // What the views that find publications and authors read (find.ts). Each
    // publication's search text is built when it is filed. The find views read
    // a few indexes of the publications they list (`FindIndex`), and the
    // publications that changed since the latest index was made, which they
    // test one by one (`findDirty`). Each listed publication has its entry in
    // one index (`findOwner`), and an entry in any other is no longer read.
    // Once more than FIND_PENDING publications have changed, or their texts
    // are longer than FIND_PENDING_TEXT, they make a new index of level 0, and
    // FIND_MERGE indexes of one level are merged into one of the next, so that
    // there are few indexes and an entry is copied once for each level it
    // rises (`settleFind`). This happens after the change that takes a count
    // past its limit, never in a find view.
    // `findVersion` counts the changes to `findDirty`.
    private searchTexts = new Map<string, string>();
    private findIndexes: FindIndex[] = [];
    private findOwner = new Map<string, FindIndex>();
    private findDirty = new Set<string>();
    // At least how many characters of text the publications in `findDirty` have.
    private findDirtyText = 0;
    private findVersion = 0;
    private dirtyFound: { at: number; list: Findable[] } = { at: -1, list: [] };
    // The name each agent gives itself, from the last version of its history.
    // Every DID the node has is handed to the index, agents too, so a name is
    // kept current by the same reads that keep publications current.
    private names = new Map<string, { name: string; text: string }>();

    private fileName(did: string, history: ResolvedVersion[]): void {
        const name = claimedName(history);

        if (name === undefined) {
            this.names.delete(did);
        }
        else {
            this.names.set(did, { name, text: nameText(name) });
        }
    }

    private static labelKey(author: string, tag: string): string {
        return `${author}\n${tag}`;
    }

    // Records that what the find views read of a publication may have
    // changed, and how much text a find view may now test for it.
    private findChanged(did: string): void {
        this.findDirty.add(did);
        this.findDirtyText += (this.searchTexts.get(did)?.length ?? 0) + (this.bodyStore.get(this.filed.get(did)?.body)?.words.length ?? 0);
        this.findVersion += 1;
    }

    // A publication as the find views read it, when they list it: a post or a
    // paper published and not withdrawn, and not a boost.
    private findable(did: string): Findable | undefined {
        const publication = this.publications.get(did);

        return publication && publication.state === 'published' && (FIND_KINDS as readonly string[]).includes(kindOf(publication)!)
            && !isBoost(publication.memeplex!)
            ? { publication, time: createdTime(publication), text: this.searchTexts.get(did) ?? '', body: this.filed.get(did)?.body }
            : undefined;
    }

    // The texts a search matches a publication against: its search text and
    // the words of its body, where the body has been read.
    private findTexts(each: Findable): string[] {
        return [each.text, this.bodyStore.get(each.body)?.words ?? ''];
    }

    // The publications the find views list that changed since the latest
    // index was made, in the order they are listed.
    private changedFound(): Findable[] {
        if (this.dirtyFound.at !== this.findVersion) {
            this.dirtyFound = {
                at: this.findVersion,
                list: [...this.findDirty].flatMap(did => this.findable(did) ?? []).sort(newestCreatedFirst),
            };
        }

        return this.dirtyFound.list;
    }

    // Makes an index of level 0 of the publications that changed once there
    // are more than FIND_PENDING or their texts are longer than
    // FIND_PENDING_TEXT, merges FIND_MERGE indexes of one level into
    // one of the next while there are that many, and makes again an index
    // more than half of whose entries are no longer in use.
    private settleFind(): void {
        if (this.findDirty.size <= FIND_PENDING && this.findDirtyText <= FIND_PENDING_TEXT) {
            return;
        }

        const changed = this.changedFound();

        for (const did of this.findDirty) {
            const before = this.findOwner.get(did);

            if (before) {
                before.unused += 1;
                this.findOwner.delete(did);
            }
        }
        this.findDirty = new Set();
        this.findDirtyText = 0;
        this.findVersion += 1;

        let indexes = [...this.findIndexes, this.ownedFind([], changed, 0)];

        for (let level = 0; ; level++) {
            const these = indexes.filter(index => index.level === level);

            if (these.length === 0 && indexes.every(index => index.level < level)) {
                break;
            }
            if (these.length >= FIND_MERGE) {
                indexes = [...indexes.filter(index => index.level !== level), this.ownedFind(these, [], level + 1)];
            }
        }
        this.findIndexes = indexes
            .map(index => (index.unused * 2 > index.list.length ? this.ownedFind([index], [], index.level) : index))
            .filter(index => index.list.length > 0);
    }

    // The index of the entries in use of `parts` and of `added`, which is in
    // the order a find view lists, at `level`, made the owner of each of its
    // entries.
    private ownedFind(parts: FindIndex[], added: Findable[], level: number): FindIndex {
        const index = { ...this.mergedFind(parts.map(part => ({ index: part, keeps: (did: string) => this.findOwner.get(did) === part })), added), level };

        for (const { publication } of index.list) {
            this.findOwner.set(publication.did!, index);
        }

        return index;
    }

    // The index of the entries of `parts` that each keeps, and of `added`,
    // which is in the order a find view lists. The entries kept keep their
    // words, which are taken from their index; only the texts of `added` are
    // read.
    private mergedFind(parts: { index: FindIndex; keeps: (did: string) => boolean }[], added: Findable[]): Omit<FindIndex, 'level'> {
        const list: Findable[] = [];
        const moved = parts.map(({ index }) => new Int32Array(index.list.length).fill(-1));
        const texts: { entry: number; texts: string[] }[] = [];
        const at = parts.map(() => 0);
        let next = 0;

        for (;;) {
            let from = -1;

            for (const [which, { index, keeps }] of parts.entries()) {
                while (at[which] < index.list.length && !keeps(index.list[at[which]].publication.did!)) {
                    at[which] += 1;
                }
                if (at[which] < index.list.length
                    && (from === -1 || newestCreatedFirst(index.list[at[which]], parts[from].index.list[at[from]]) < 0)) {
                    from = which;
                }
            }
            if (next < added.length && (from === -1 || newestCreatedFirst(added[next], parts[from].index.list[at[from]]) < 0)) {
                texts.push({ entry: list.length, texts: this.findTexts(added[next]) });
                list.push(added[next++]);
            }
            else if (from !== -1) {
                moved[from][at[from]] = list.length;
                list.push(parts[from].index.list[at[from]++]);
            }
            else {
                break;
            }
        }

        const tags = new Map<string, number[]>();
        const categories: [number[], number[], number[]] = [[], [], []];

        for (const [place, { publication }] of list.entries()) {
            categories[categoryOf(publication)].push(place);
            for (const tag of Array.isArray(publication.memeplex!.tags) ? new Set(publication.memeplex!.tags) : []) {
                if (typeof tag === 'string') {
                    const places = tags.get(tag);

                    if (places) {
                        places.push(place);
                    }
                    else {
                        tags.set(tag, [place]);
                    }
                }
            }
        }

        return {
            list,
            unused: 0,
            words: WordIndex.of(parts.map(({ index }, which) => ({ index: index.words, moved: moved[which] })), list.length, texts),
            tags: new Map([...tags].map(([tag, places]) => [tag, Int32Array.from(places)])),
            categories: categories.map(places => Int32Array.from(places)) as FindIndex['categories'],
        };
    }

    // The places in an index of the posts and papers of the kinds asked for,
    // with `titled`, of the posts that have a title or those that have none.
    private static categoriesFor(index: FindIndex, kinds: readonly string[], titled: boolean | undefined): Int32Array[] {
        return [
            kinds.includes('post') && titled !== true ? index.categories[0] : undefined,
            kinds.includes('post') && titled !== false ? index.categories[1] : undefined,
            kinds.includes('paper') ? index.categories[2] : undefined,
        ].filter(each => each !== undefined);
    }

    // The places in several ascending lists of distinct places, ascending.
    private static *merged(lists: Int32Array[]): Generator<number> {
        const at = lists.map(() => 0);

        for (;;) {
            let next = -1;

            for (const [which, list] of lists.entries()) {
                if (at[which] < list.length && (next === -1 || list[at[which]] < lists[next][at[next]])) {
                    next = which;
                }
            }
            if (next === -1) {
                return;
            }
            yield lists[next][at[next]++];
        }
    }

    // The listed publications that pass `matches`, of the kinds asked for and,
    // with `titled`, the posts that have a title or those that have none, as
    // a timeline takes them. Blocked publications and those of the authors in
    // `hides` are left out. At most FIND_RESULTS + 1: a list one longer than
    // FIND_RESULTS says that more match than a view lists.
    //
    // `narrow` gives, for an index, the places of the publications in it that
    // can pass `matches`, or nothing when any can. `extra` names more
    // publications that can, by their first DIDs. From each index, the fewer
    // of those and of the publications of the kinds asked for are read, with
    // the publications that changed since the indexes were made and those
    // `extra` names, and each is tested in full.
    private finding(
        matches: (found: Findable) => boolean,
        kinds: readonly string[],
        titled: boolean | undefined,
        hides: Hidden,
        narrow?: (index: FindIndex) => Candidates,
        extra: ReadonlySet<string> = NONE,
    ): Publication[] {
        const read = (index: FindIndex, current: (did: string) => boolean) => {
            const categories = MemeplexIndex.categoriesFor(index, kinds, titled);
            const narrowed = narrow?.(index);
            const places = narrowed && narrowed.count < categories.reduce((sum, each) => sum + each.length, 0)
                ? narrowed.entries()
                : MemeplexIndex.merged(categories);

            return (function* () {
                for (const place of places) {
                    const each = index.list[place];

                    if (current(each.publication.did!)) {
                        yield each;
                    }
                }
            })();
        };
        const extras = [...extra].filter(did => !this.findDirty.has(did)).flatMap(did => this.findable(did) ?? []);
        const others = extras.length > 0 ? [...this.changedFound(), ...extras].sort(newestCreatedFirst) : this.changedFound();
        const sources = [
            ...this.findIndexes.map(index => read(index, did => this.findOwner.get(did) === index && !this.findDirty.has(did) && !extra.has(did))),
            others.values(),
        ];
        const heads = sources.map(source => source.next());
        const found: Publication[] = [];

        while (found.length <= FIND_RESULTS) {
            let from = -1;

            for (const [which, head] of heads.entries()) {
                if (!head.done && (from === -1 || newestCreatedFirst(head.value, heads[from].value as Findable) < 0)) {
                    from = which;
                }
            }
            if (from === -1) {
                break;
            }

            const each = heads[from].value as Findable;
            const { publication } = each;

            heads[from] = sources[from].next();
            if (matches(each) && kinds.includes(kindOf(publication)!)
                && (titled === undefined || kindOf(publication) !== 'post' || isArticle(publication) === titled)
                && !this.excluded(publication, hides)) {
                found.push(publication);
            }
        }

        return found;
    }

    // The posts and papers whose version shown matches every one of `words`
    // (from `queryWords`) in its title, subtitle, summary, inline text, own
    // tags or, for an article or a paper, the body handed over for it, newest
    // first by when their creation was anchored. The index gives the
    // publications that contain the query word with the fewest.
    search(words: readonly string[], kinds: readonly string[] = FIND_KINDS, titled?: boolean, hides: Hidden = NONE): Publication[] {
        const matches = matcher(words);
        const narrow = (index: FindIndex) => needlesOf(words).map(needle => index.words.lookup(needle))
            .reduce((fewest, each) => (each.count < fewest.count ? each : fewest));

        return this.finding(each => matches(each.text, (each.body !== undefined ? this.bodyStore.get(each.body)?.words : undefined) ?? ''),
            kinds, titled, hides, narrow);
    }

    // The posts and papers whose version shown lists `tag` among its own
    // `tags`, compared exactly as published, and those to which one of
    // `labellers` applied `tag` as a label: the labels `labels` gives, from
    // labellers that are not blocked or in `hides`, on the version shown.
    // Tags applied by anyone else do not count: anyone can apply any tag to
    // anything.
    tagged(tag: string, kinds: readonly string[] = FIND_KINDS, titled?: boolean, hides: Hidden = NONE, labellers: ReadonlySet<string> = NONE): Publication[] {
        const labelled = this.labelledWith(tag, labellers, hides);

        return this.finding(({ publication }) => (Array.isArray(publication.memeplex!.tags) && publication.memeplex!.tags.includes(tag))
            || labelled.has(publication.did!), kinds, titled, hides, index => {
            const places = index.tags.get(tag) ?? new Int32Array(0);

            return { count: places.length, entries: () => places };
        }, labelled);
    }

    // The first DIDs of the publications to which one of `labellers` applied
    // `tag` as a label. The labellers' own tag objects with that tag are where
    // to look, and each publication one of them targets is checked with
    // `labels`, so that this list and the labels a read reports cannot
    // disagree.
    private labelledWith(tag: string, labellers: ReadonlySet<string>, hides: Hidden): Set<string> {
        const found = new Set<string>();
        const checked = new Set<string>();

        for (const labeller of labellers) {
            for (const object of this.under(this.byLabel, MemeplexIndex.labelKey(labeller, tag), hides)) {
                const { target } = object.memeplex!;
                const first = typeof target === 'string' ? this.firstOf.get(target) : undefined;

                if (object.state !== 'published' || kindOf(object) !== 'tag' || object.memeplex!.tag !== tag || first === undefined || checked.has(first)) {
                    continue;
                }
                checked.add(first);

                const publication = this.publications.get(first);

                if (publication && this.labels(publication, labellers, hides).some(label => label.tag === tag)) {
                    found.add(first);
                }
            }
        }

        return found;
    }

    // Every post and paper published and not withdrawn, newest first by when
    // their creation was anchored.
    recent(kinds: readonly string[] = FIND_KINDS, titled?: boolean, hides: Hidden = NONE): Publication[] {
        return this.finding(() => true, kinds, titled, hides);
    }

    // The authors whose name matches every one of `words`, and who have
    // published at least one post, paper or reply that is not withdrawn. Each
    // is given with the name it claims, how many of those it has, and when the
    // creation of the latest was anchored; newest first by that time. A
    // blocked author, an author in `hides`, and an agent that gives no name are
    // left out, and publications that a block list or `hides` names by the DID
    // of any of their objects are not counted, as no list shows them.
    authors(words: readonly string[], hides: Hidden = NONE): AuthorResult[] {
        const found: AuthorResult[] = [];
        const matches = matcher(words);

        for (const [author, objects] of this.byAuthor) {
            const named = this.names.get(author);

            if (!named || this.blockedDids.has(author) || hides.has(author) || !matches(named.text)) {
                continue;
            }

            let publications = 0;
            let latest = -Infinity;

            for (const did of objects) {
                const each = this.publications.get(did);

                if (each && each.state === 'published' && !this.excluded(each, hides)
                    && (TIMELINE_KINDS as readonly string[]).includes(kindOf(each)!) && !isBoost(each.memeplex!)) {
                    publications += 1;
                    latest = Math.max(latest, createdTime(each));
                }
            }
            if (publications > 0) {
                found.push({ did: author, name: named.name, publications, latest: new Date(latest).toISOString() });
            }
        }

        return found.sort((a, b) => (a.latest !== b.latest ? (a.latest < b.latest ? 1 : -1) : a.did < b.did ? -1 : 1));
    }

    // The bodies a search reads, by CID, each kept as its distinct words
    // (`bodyText`) and its start (`leadOf`), which a list's preview is made
    // from, and the documents of collections, each as its rules read it
    // (`readCollection`).
    private bodyStore = new Fetched<{ words: string; lead: Lead }>(text => ({ words: bodyText(text), lead: leadOf(text) }));
    private documentStore = new Fetched<CollectionDocument>(readCollection);

    // The CIDs of the bodies a search would read and has not been handed,
    // leaving out those that could not be read.
    wantedBodies(): IterableIterator<string> {
        return this.bodyStore.wantedCids();
    }

    // Hands over the text of a body, or undefined when it could not be read
    // (it was too large, or the node does not have it). A body no publication
    // refers to any more is not kept.
    setBody(cid: string, text: string | undefined): void {
        this.bodyStore.set(cid, text);
        for (const did of this.bodyStore.referrers(cid)) {
            this.findChanged(did);
        }
        this.settleFind();
    }

    // What a list shows of an article or paper in place of a summary: an
    // excerpt from the top of the body of the version shown and the first
    // image it embeds (`previewOf`). Nothing until the body has been read, for
    // a body that could not be, and for any other object.
    previewOf(publication: Publication): Preview | undefined {
        const object = publication.memeplex;
        const body = publication.state === 'published' && object ? bodyOf(object) : undefined;
        const read = body !== undefined ? this.bodyStore.get(body) : undefined;

        return read ? previewOf(read.lead, typeof object!.title === 'string' ? object!.title : undefined) : undefined;
    }

    // The leads of short posts' texts, by the `versionId` of the version
    // shown, so that a collection's contents do not parse a member's text on
    // every read. At most TEXT_LEADS are kept; the oldest is dropped first.
    private textLeads = new Map<string, Lead>();

    // What a collection's contents show of a member in place of a summary:
    // the preview of an article or paper (`previewOf`), or for a short post,
    // a post with no body, the same preview made from its `text`. A list
    // that shows a short post's text in full has no use for it, so only the
    // contents give it.
    contentsPreviewOf(publication: Publication): Preview | undefined {
        const object = publication.memeplex;

        if (publication.state !== 'published' || !object || object.kind !== 'post' || bodyOf(object) !== undefined || typeof object.text !== 'string') {
            return this.previewOf(publication);
        }

        const versionId = publication.versions[publication.current ?? -1]?.opid;
        let lead = versionId === undefined ? undefined : this.textLeads.get(versionId);

        if (!lead) {
            lead = leadOf(object.text);
            if (versionId !== undefined) {
                this.textLeads.set(versionId, lead);
                if (this.textLeads.size > TEXT_LEADS) {
                    this.textLeads.delete(this.textLeads.keys().next().value!);
                }
            }
        }

        return previewOf(lead);
    }

    // How many bodies publications refer to, how many have been read, and how
    // many could not be.
    get bodies(): { referenced: number; read: number; failed: number } {
        return this.bodyStore.counts;
    }

    // The CIDs of the documents of published collections that have not been
    // handed over, leaving out those that could not be read or used.
    wantedDocuments(): IterableIterator<string> {
        return this.documentStore.wantedCids();
    }

    // Hands over the text of a collection's document, or undefined when it
    // could not be read. A document that breaks a rule of `readCollection`
    // is counted as one that could not be read, and its collection has no
    // contents.
    setDocument(cid: string, text: string | undefined): void {
        this.documentStore.set(cid, text);
    }

    // How many documents published collections refer to, how many have been
    // read and follow the rules, and how many could not be read or used.
    get documents(): { referenced: number; read: number; failed: number } {
        return this.documentStore.counts;
    }

    // Every publication held, by DID: what two indexes are compared by. It is
    // what is stored, so it includes blocked publications.
    snapshot(): Publication[] {
        return [...this.publications.values()].sort((a, b) => (a.did! < b.did! ? -1 : 1));
    }
}
