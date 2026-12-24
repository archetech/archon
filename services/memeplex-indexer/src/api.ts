import express from 'express';
import { ACTIVITY_KINDS, FIND_RESULTS, TIMELINE_KINDS } from '@didcid/memeplex';
import { FIND_KINDS, QUERY_LENGTH, QUERY_WORDS, RELATIONS, queryWords } from '@didcid/memeplex';
import type { ContentsEntry, Hidden, MemeplexIndex, Publication } from '@didcid/memeplex';

// The indexer's views over HTTP. Every answer is read from the index as it
// stands; nothing here reaches a Gatekeeper.

export interface IndexerStatus {
    /**
     * Whether the index holds every Memeplex object and grant the node has
     * data for, and the DIDs they name, and follows the node's changes.
     */
    ready: boolean;
    /** DIDs whose histories the index holds. */
    dids: number;
    /** Objects with an attributed version. */
    publications: number;
    /** Bodies of articles and papers that publications refer to, read for search, and that could not be read. */
    bodies?: { referenced: number; read: number; failed: number };
    /** Documents of published collections, read and following the rules, and that could not be read or used. */
    documents?: { referenced: number; read: number; failed: number };
    lastPoll?: string;
    /** When every DID the node has was last read because the Gatekeeper restarted. */
    lastRebuild?: string;
    /** Whether the scan that reads every DID after a start is running. */
    scanning?: boolean;
    /** When that scan last finished. */
    lastScan?: string;
}

export interface ApiOptions {
    index: MemeplexIndex;
    status(): IndexerStatus;
    version: { version: string; commit: string };
}

// The longest lists a query string takes. A POST body has no limit of its own
// beyond BODY_LIMIT.
const MAX_AUTHORS = 1000;
const MAX_LABELS = 100;
// The most objects one read of responses asks about: a page of a timeline.
const MAX_RESPONSES = 100;
// The most versions one read of revisions asks for: the cards a page shows at
// once. Each is a DID and a version, so a GET of this many stays well within
// the length a URL may have.
export const MAX_REVISIONS = 50;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;
// The largest JSON body a POST read takes, the same as Drawbridge's body limit.
const BODY_LIMIT = '10mb';
// The most bytes of member publications, as JSON, that one read of a
// collection's contents gives. A member listed with labels and a preview is
// about 2 KB, so a collection of the most entries a document may list, 2,000,
// fits twice over. A document may list one publication 2,000 times, and a
// post alone may hold over 15 KB of title, summary and text, with every
// version it has and every label applied to it, so without this one read
// could give tens or hundreds of megabytes.
export const CONTENTS_BYTES = 8_000_000;

const isDid = (entry: string) => /^did:[a-z0-9]+:\S+$/.test(entry);
const isLabel = (entry: string) => entry !== '';

// A query parameter given once or several times, as a list of strings.
function strings(value: unknown): string[] | undefined {
    const list = value === undefined ? [] : Array.isArray(value) ? value : [value];

    return list.every(item => typeof item === 'string') ? list as string[] : undefined;
}

// A nonnegative integer parameter, its default when absent, or undefined when it
// is anything else. A query gives it as a string and a JSON body as a number.
function count(value: unknown, fallback: number, max: number): number | undefined {
    if (value === undefined) {
        return fallback;
    }

    const parsed = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;

    return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= max ? parsed : undefined;
}

// A list as one query parameter of comma-separated entries, each of which must
// pass `valid`. Null when absent, undefined when malformed.
function commaList(value: unknown, max: number, valid: (entry: string) => boolean): ReadonlySet<string> | undefined | null {
    if (value === undefined) {
        return null;
    }
    if (typeof value !== 'string') {
        return undefined;
    }

    const entries = value.split(',');

    return entries.length <= max && entries.every(valid) ? new Set(entries) : undefined;
}

// A list as a JSON array of any length, each entry of which must pass `valid`.
// Null when absent, undefined when malformed.
function arrayList(value: unknown, valid: (entry: string) => boolean): ReadonlySet<string> | undefined | null {
    if (value === undefined) {
        return null;
    }

    return Array.isArray(value) && value.every(entry => typeof entry === 'string' && valid(entry)) ? new Set(value as string[]) : undefined;
}

// The parameters of a read, from a query string or from a JSON body. A list is
// null when absent and undefined when malformed; `kind`, `titled` and
// `versionId` are null when malformed.
interface Params {
    authors: string[] | undefined;
    // How many authors the request may name.
    maxAuthors: number;
    kind: string[] | undefined;
    limit: unknown;
    offset: unknown;
    titled: boolean | undefined | null;
    versionId: string | undefined | null;
    // The collection a publication is read as part of (`in`). Null when not a DID.
    within: string | undefined | null;
    labellers: ReadonlySet<string> | undefined | null;
    hides: ReadonlySet<string> | undefined | null;
    hideLabels: ReadonlySet<string> | undefined | null;
    // The text a search or an author search asks for, and the tag a list by
    // tag asks for. Null when not a string.
    q: string | undefined | null;
    tag: string | undefined | null;
    // The relation a list of relations asks for. Null when not a string.
    relation: string | undefined | null;
    // The objects a read of responses or revisions asks about.
    dids: string[] | undefined;
    // The versions a read of revisions asks for, one for each of `dids`.
    versions: string[] | undefined;
}

// A collection's DID, undefined when absent and null when anything else.
const collectionOf = (value: unknown): string | undefined | null => (value === undefined ? undefined : typeof value === 'string' && isDid(value) ? value : null);

// A string parameter, undefined when absent and null when anything else.
const text = (value: unknown): string | undefined | null => (value === undefined ? undefined : typeof value === 'string' ? value : null);

// A query string: `author` given once for each author, `kind` once for each
// kind, and `labellers`, `hides` and `hideLabels` each as one parameter of
// comma-separated entries.
function fromQuery(query: Record<string, unknown>): Params {
    return {
        authors: strings(query.author),
        maxAuthors: MAX_AUTHORS,
        kind: query.kind === undefined ? undefined : strings(query.kind) ?? [],
        limit: query.limit,
        offset: query.offset,
        titled: query.titled === undefined ? undefined : query.titled === 'true' ? true : query.titled === 'false' ? false : null,
        versionId: typeof query.versionId === 'string' ? query.versionId : undefined,
        within: collectionOf(query.in),
        labellers: commaList(query.labellers, MAX_AUTHORS, isDid),
        hides: commaList(query.hides, MAX_AUTHORS, isDid),
        hideLabels: commaList(query.hideLabels, MAX_LABELS, isLabel),
        q: text(query.q),
        tag: text(query.tag),
        relation: text(query.relation),
        dids: strings(query.did),
        versions: strings(query.versionId),
    };
}

// A JSON object: `authors`, `kind`, `labellers`, `hides` and `hideLabels` as
// arrays of any length, `limit` and `offset` as numbers, `titled` as a boolean
// and `versionId` as a string. Undefined when the body is not an object.
// A count in a body is a number. A string, which a query may hold, is passed
// on as a value no count accepts.
const numeric = (value: unknown): unknown => (value === undefined || typeof value === 'number' ? value : NaN);

function fromBody(body: unknown): Params | undefined {
    if (body === undefined) {
        return fromBody({});
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        return undefined;
    }

    const fields = body as Record<string, unknown>;

    return {
        authors: fields.authors === undefined ? [] : Array.isArray(fields.authors) ? strings(fields.authors) : undefined,
        maxAuthors: Infinity,
        kind: fields.kind === undefined ? undefined : Array.isArray(fields.kind) ? strings(fields.kind) ?? [] : [],
        limit: numeric(fields.limit),
        offset: numeric(fields.offset),
        titled: fields.titled === undefined || typeof fields.titled === 'boolean' ? fields.titled as boolean | undefined : null,
        versionId: fields.versionId === undefined || typeof fields.versionId === 'string' ? fields.versionId as string | undefined : null,
        within: collectionOf(fields.in),
        labellers: arrayList(fields.labellers, isDid),
        hides: arrayList(fields.hides, isDid),
        hideLabels: arrayList(fields.hideLabels, isLabel),
        q: text(fields.q),
        tag: text(fields.tag),
        relation: text(fields.relation),
        dids: fields.dids === undefined ? [] : Array.isArray(fields.dids) ? strings(fields.dids) : undefined,
        versions: fields.versions === undefined ? [] : Array.isArray(fields.versions) ? strings(fields.versions) : undefined,
    };
}

interface Answer {
    status: number;
    body: unknown;
}

const ok = (body: unknown): Answer => ({ status: 200, body });
const refused = (error: string): Answer => ({ status: 400, body: { error } });

const LABELLERS_ERROR = `expected labellers as 1 to ${MAX_AUTHORS} comma-separated DIDs`;
const HIDES_ERROR = `expected hides as 1 to ${MAX_AUTHORS} comma-separated DIDs`;
const HIDE_LABELS_ERROR = `expected hideLabels as 1 to ${MAX_LABELS} comma-separated labels`;

const NONE: ReadonlySet<string> = new Set();

// The `hides` list, or what is wrong with it.
const hidesError = (params: Params): Answer | undefined => (params.hides === undefined ? refused(HIDES_ERROR) : undefined);

// The three lists a labelled read takes, or what is wrong with them.
function listsError(params: Params): Answer | undefined {
    if (params.labellers === undefined) {
        return refused(LABELLERS_ERROR);
    }
    if (params.hideLabels === undefined) {
        return refused(HIDE_LABELS_ERROR);
    }

    return hidesError(params);
}

// A publication as a read gives it: with `labellers`, a copy with its
// `labels`, each marked when its tag is in `hideLabels`; and for an article or
// paper whose body has been read, a copy with its `preview`, which a list
// shows in place of a summary. A member of a collection's contents (`member`)
// also has a preview where it is a short post, made from its text.
function labelling(index: MemeplexIndex, { labellers, hides, hideLabels }: Params, member = false) {
    return <T extends Publication>(publication: T): T => {
        const labelled = labellers ? index.labelled(publication, labellers, hides ?? NONE, hideLabels ?? NONE) : publication;
        const preview = member ? index.contentsPreviewOf(publication) : index.previewOf(publication);

        return preview ? { ...labelled, preview } : labelled;
    };
}

// A page of a list: its total, and the publications from `offset` on.
function paged(list: Publication[], limit: number, offset: number, label: (publication: Publication) => Publication): Answer {
    return ok({ total: list.length, publications: list.slice(offset, offset + limit).map(label) });
}

// One read, from its parameters and the DID in its path, if it has one.
type Read = (index: MemeplexIndex, params: Params, did: string) => Answer;

// With `versionId`, the object as it was at that version, which is what a
// response to it cites. Either way, `related` lists the relations its own
// author stated about it in other publications, and `publishedIn` the
// collections it is published in. Without `versionId`, a collection whose
// document has been read and follows the rules has `contents`, each member
// labelled as the publication is, and `presentation`, the Markdown its
// document gives to present it, where it has one. A publication whose author is
// in `hides` answers 404, as a blocked one does. Any DID of a chain gives the
// chain's publication, which names its objects (`chain`) and the one that
// holds the version shown (`head`), and a `versionId` of any object in the
// chain.
const publication: Read = (index, params, did) => {
    const error = listsError(params);

    if (error) {
        return error;
    }
    if (params.versionId === null) {
        return refused('expected versionId as a string');
    }
    if (params.within === null) {
        return refused('expected in as the DID of a collection');
    }

    const hides = params.hides ?? NONE;
    const found = params.versionId === undefined ? index.publication(did, hides) : index.revision(did, params.versionId, hides);

    if (!found) {
        // An object that continues another and is not part of its
        // publication says why, so that it is not taken for one still to come.
        const continuation = index.unchained(did);

        return { status: 404, body: { error: 'no attributed publication', reason: 'no-publication', ...(continuation ? { continuation } : {}) } };
    }
    if (found === 'no-revision') {
        return { status: 404, body: { error: 'no such attributed version in the history', reason: 'no-revision' } };
    }

    const label = labelling(index, params);
    const labelMember = labelling(index, params, true);
    const contents = params.versionId === undefined ? index.contents(did, hides) : undefined;
    const presentation = contents ? index.presentation(did, hides) : undefined;
    // Members are given their publications in reading order until the next
    // one would take the publications past CONTENTS_BYTES. Every member after
    // that has `omitted` in place of its publication.
    let left = CONTENTS_BYTES;
    const member = (publication: Publication): Pick<ContentsEntry, 'publication' | 'omitted'> => {
        const shown = left > 0 ? labelMember(publication) : undefined;
        const bytes = shown ? Buffer.byteLength(JSON.stringify(shown)) : Infinity;

        if (!shown || bytes > left) {
            left = 0;
            return { omitted: true };
        }
        left -= bytes;
        return { publication: shown };
    };
    const labelled = (entries: ContentsEntry[]): ContentsEntry[] => entries.map(({ publication, ...entry }) => ({
        ...entry,
        ...(publication ? member(publication) : {}),
        ...(entry.entries ? { entries: labelled(entry.entries) } : {}),
    }));

    return ok({
        ...label(found),
        related: index.related(did, hides),
        publishedIn: index.publishedIn(did, hides),
        ...walking(index, params.within, did, hides),
        ...(contents ? { contents: labelled(contents) } : {}),
        ...(presentation !== undefined ? { presentation } : {}),
    });
};

// With `in`, `walk`: the publication's neighbours when that collection and
// the collections in it are read depth first (`MemeplexIndex.walk`).
function walking(index: MemeplexIndex, within: string | undefined, did: string, hides: Hidden) {
    const walk = within === undefined ? undefined : index.walk(within, did, hides);

    return walk ? { walk } : {};
}

const timeline: Read = (index, params) => {
    const { authors, titled } = params;
    const limit = count(params.limit, DEFAULT_LIMIT, MAX_LIMIT);
    const offset = count(params.offset, 0, Number.MAX_SAFE_INTEGER);

    // With `kind`, the kinds of object wanted, of those a timeline holds.
    // With `titled`, the posts that have a title, which are articles, or those that have none.
    const kinds = params.kind ?? TIMELINE_KINDS;

    if (!authors || authors.length === 0 || authors.length > params.maxAuthors || !limit || offset === undefined || titled === null
        || kinds.length === 0 || kinds.some(kind => !(TIMELINE_KINDS as readonly string[]).includes(kind))) {
        return refused(`expected 1 to ${MAX_AUTHORS} author parameters, limit 1 to ${MAX_LIMIT}, offset, any kind parameters among ${TIMELINE_KINDS.join(', ')}, and titled as true or false`);
    }

    return listsError(params) ?? paged(index.timeline(authors, kinds, titled, params.hides ?? NONE), limit, offset, labelling(index, params));
};

// What others did to one author's objects: responses to them, papers that
// list the author as a coauthor, and publications that mention the author,
// with `mentionedAt` where the mention began after the creation.
const activity: Read = (index, params) => {
    const { authors } = params;
    const limit = count(params.limit, DEFAULT_LIMIT, MAX_LIMIT);
    const offset = count(params.offset, 0, Number.MAX_SAFE_INTEGER);
    const kinds = params.kind ?? ACTIVITY_KINDS;

    if (!authors || authors.length !== 1 || !limit || offset === undefined
        || kinds.length === 0 || kinds.some(kind => !(ACTIVITY_KINDS as readonly string[]).includes(kind))) {
        return refused(`expected one author parameter, limit 1 to ${MAX_LIMIT}, offset, and any kind parameters among ${ACTIVITY_KINDS.join(', ')}`);
    }

    return listsError(params) ?? paged(index.activity(authors[0], kinds, params.hides ?? NONE), limit, offset, labelling(index, params));
};

// The publications one author pinned to their profile, newest pin first, each
// labelled as a listed publication is and with `pin`: the tag object that
// pins it, by its first DID, with its head where it is a chain, the grant it
// is held under, and the version it names, for the author to withdraw.
const pinned: Read = (index, params) => {
    const { authors } = params;
    const limit = count(params.limit, DEFAULT_LIMIT, MAX_LIMIT);
    const offset = count(params.offset, 0, Number.MAX_SAFE_INTEGER);

    if (!authors || authors.length !== 1 || !isDid(authors[0]) || !limit || offset === undefined) {
        return refused(`expected one author parameter, limit 1 to ${MAX_LIMIT}, and offset`);
    }

    const error = listsError(params);

    if (error) {
        return error;
    }

    const label = labelling(index, params);
    const list = index.pinned(authors[0], params.hides ?? NONE);

    return ok({
        total: list.length,
        publications: list.slice(offset, offset + limit).map(({ publication, pin }) => ({
            ...label(publication),
            pin: {
                did: pin.did,
                ...(pin.head !== undefined ? { head: pin.head } : {}),
                ...(typeof pin.memeplex!.grant === 'string' ? { grant: pin.memeplex!.grant } : {}),
                version: pin.memeplex!.targetVersion,
            },
        })),
    });
};

const thread: Read = (index, params, did) => {
    const label = labelling(index, params);

    return listsError(params) ?? ok(index.thread(did, params.hides ?? NONE).map(reply => ({ ...reply, publication: label(reply.publication) })));
};

const boosts: Read = (index, params, did) => hidesError(params) ?? ok(index.boosts(did, params.hides ?? NONE));

const ratings: Read = (index, params, did) => hidesError(params) ?? ok(index.ratings(did, params.hides ?? NONE));

const tags: Read = (index, params, did) => hidesError(params) ?? ok(tagsOn(index, did, params.hides ?? NONE));

// The tags on an object, each with the authors that applied it and the objects that apply it.
function tagsOn(index: MemeplexIndex, did: string, hides: ReadonlySet<string>) {
    // Each object that applies a tag, for whoever made one to withdraw,
    // gathered by its tag in one pass.
    // `grant` is the grant the object is held under at the version shown, which a
    // handover can change, and is absent from one its author holds under their own key.
    // A tag continued across objects is identified by its first object (`did`),
    // and withdrawn through its head (`head`), which holds the version shown
    // and is held under `grant`; `head` is given only for such a tag.
    // `passage` is the tag's passage as published, given only where it names one.
    const applied = new Map<string, { did?: string; head?: string; author: string; grant?: string; version: string; passage?: unknown }[]>();

    for (const each of index.applied(did, hides)) {
        const tag: string = each.memeplex!.tag;
        const made = applied.get(tag) ?? [];

        // `version` is the version of the object the tag was put on.
        made.push({
            did: each.did, ...(each.head !== undefined ? { head: each.head } : {}),
            author: each.memeplex!.author, grant: each.memeplex!.grant, version: each.memeplex!.targetVersion,
            ...(each.memeplex!.passage !== undefined ? { passage: each.memeplex!.passage } : {}),
        });
        applied.set(tag, made);
    }

    return [...index.tags(did, hides)].map(([tag, authors]) => ({ tag, authors, applied: applied.get(tag) ?? [] }));
}

// What was made of each of some objects, for a list that shows them: their
// boosts and tags, as `/boosts/:did` and `/tags/:did` give them, and how many
// published replies their threads hold. One read answers for a page of a
// timeline. An object with no publication, or one `hides` leaves out, has
// none of them.
const responses: Read = (index, params) => {
    const { dids } = params;

    if (!dids || dids.length === 0 || dids.length > MAX_RESPONSES || !dids.every(isDid)) {
        return refused(`expected 1 to ${MAX_RESPONSES} did parameters`);
    }

    const error = hidesError(params);

    if (error) {
        return error;
    }

    const hides = params.hides ?? NONE;

    return ok(Object.fromEntries([...new Set(dids)].map(did => [did, {
        boosts: index.boosts(did, hides),
        tags: tagsOn(index, did, hides),
        replies: index.thread(did, hides).filter(reply => reply.publication.state === 'published').length,
    }])));
};

// Several objects, each as it was at a version, which is what the cards of a
// page show: `did` and `versionId` once for each, paired in order, at most
// MAX_REVISIONS. Each entry is `{ did, versionId, status, body }`, in the order
// asked, where `status` and `body` are exactly what `/publications/:did` with
// that `versionId` and the same lists answers.
const revisions: Read = (index, params) => {
    const { dids, versions } = params;

    if (!dids || !versions || dids.length === 0 || dids.length > MAX_REVISIONS || versions.length !== dids.length
        || !dids.every(isDid) || versions.some(version => version === '')) {
        return refused(`expected 1 to ${MAX_REVISIONS} did parameters, each with a versionId parameter`);
    }

    const error = listsError(params);

    if (error) {
        return error;
    }

    return ok(dids.map((did, at) => {
        const answer = publication(index, { ...params, versionId: versions[at], within: undefined }, did);

        return { did, versionId: versions[at], status: answer.status, body: answer.body };
    }));
};

// The publications that state a relation to an object or to any object of its
// publication, by any author, newest first, each with the relations it states
// to it (`stated`); with `relation`, those that state that one.
const relations: Read = (index, params, did) => {
    const limit = count(params.limit, DEFAULT_LIMIT, MAX_LIMIT);
    const offset = count(params.offset, 0, Number.MAX_SAFE_INTEGER);
    const { relation } = params;

    if (!limit || offset === undefined || relation === null || (relation !== undefined && !(RELATIONS as readonly string[]).includes(relation))) {
        return refused(`expected limit 1 to ${MAX_LIMIT}, offset, and relation among ${RELATIONS.join(', ')}`);
    }

    const error = listsError(params);

    if (error) {
        return error;
    }

    const label = labelling(index, params);
    const list = index.relations(did, relation, params.hides ?? NONE);

    return ok({ total: list.length, publications: list.slice(offset, offset + limit).map(({ publication, stated }) => ({ ...label(publication), stated })) });
};

// The views that find publications: by text, by their own tags, and
// everything recent. Each takes `kind` among posts and papers, `titled`,
// paging and the three lists as a timeline does, and lists newest first by
// when the creation was anchored, as a timeline does. Each lists at most
// FIND_RESULTS publications, and `total` counts at most that many; where more
// match, the answer has `capped: true`.
const FIND_ERROR = `limit 1 to ${MAX_LIMIT}, offset, any kind parameters among ${FIND_KINDS.join(', ')}, and titled as true or false`;
// A tag is 1 to 64 code points, as the schema allows.
const isTag = (tag: string) => tag !== '' && Array.from(tag).length <= 64;

function finding(index: MemeplexIndex, params: Params, list: (kinds: readonly string[]) => Publication[]): Answer {
    const limit = count(params.limit, DEFAULT_LIMIT, MAX_LIMIT);
    const offset = count(params.offset, 0, Number.MAX_SAFE_INTEGER);
    const kinds = params.kind ?? FIND_KINDS;

    if (!limit || offset === undefined || params.titled === null
        || kinds.length === 0 || kinds.some(kind => !(FIND_KINDS as readonly string[]).includes(kind))) {
        return refused(`expected ${FIND_ERROR}`);
    }

    const error = listsError(params);

    if (error) {
        return error;
    }

    // The index lists one more than FIND_RESULTS where more match, and the
    // answer then lists FIND_RESULTS, with `capped`.
    const found = list(kinds);
    const answer = paged(found.slice(0, FIND_RESULTS), limit, offset, labelling(index, params));

    return found.length > FIND_RESULTS ? ok({ ...answer.body as object, capped: true }) : answer;
}

const QUERY_ERROR = `expected q with 1 to ${QUERY_WORDS} words and at most ${QUERY_LENGTH} characters`;

const search: Read = (index, params) => {
    const words = typeof params.q === 'string' ? queryWords(params.q) : undefined;

    return words
        ? finding(index, params, kinds => index.search(words, kinds, params.titled ?? undefined, params.hides ?? NONE))
        : refused(QUERY_ERROR);
};

const tagged: Read = (index, params) => (typeof params.tag === 'string' && isTag(params.tag)
    ? finding(index, params, kinds => index.tagged(params.tag!, kinds, params.titled ?? undefined, params.hides ?? NONE, params.labellers ?? NONE))
    : refused('expected tag as 1 to 64 characters'));

const recent: Read = (index, params) => finding(index, params, kinds => index.recent(kinds, params.titled ?? undefined, params.hides ?? NONE));

// The authors whose name contains the words of `q`. A name is what an author
// calls itself, which is a claim and nothing more.
const authors: Read = (index, params) => {
    const words = typeof params.q === 'string' ? queryWords(params.q) : undefined;
    const limit = count(params.limit, DEFAULT_LIMIT, MAX_LIMIT);
    const offset = count(params.offset, 0, Number.MAX_SAFE_INTEGER);

    if (!words) {
        return refused(QUERY_ERROR);
    }
    if (!limit || offset === undefined) {
        return refused(`expected limit 1 to ${MAX_LIMIT}, and offset`);
    }

    const error = hidesError(params);

    if (error) {
        return error;
    }

    const found = index.authors(words, params.hides ?? NONE);

    return ok({ total: found.length, authors: found.slice(offset, offset + limit) });
};

// The reads that take lists, each offered as a GET with the lists in the query
// and as a POST with them in a JSON body.
const READS: [string, Read][] = [
    ['/publications/:did', publication],
    ['/timeline', timeline],
    ['/activity', activity],
    ['/pinned', pinned],
    ['/threads/:did', thread],
    ['/boosts/:did', boosts],
    ['/ratings/:did', ratings],
    ['/tags/:did', tags],
    ['/responses', responses],
    ['/revisions', revisions],
    ['/relations/:did', relations],
    ['/search', search],
    ['/tagged', tagged],
    ['/recent', recent],
    ['/authors', authors],
];

export function createIndexerRouter({ index, status, version }: ApiOptions): express.Router {
    const router = express.Router();

    router.get('/ready', (_req, res) => {
        res.json(status().ready);
    });

    router.get('/version', (_req, res) => {
        res.json(version);
    });

    router.get('/status', (_req, res) => {
        res.json(status());
    });

    // Everything below answers from a full reading of the node or not at all: a
    // partly filled index would report as unpublished what it has not read yet.
    router.use((_req, res, next) => {
        if (!status().ready) {
            res.status(503).json({ error: 'the index is still being built' });
            return;
        }
        next();
    });

    const json = express.json({ limit: BODY_LIMIT });

    for (const [path, read] of READS) {
        router.get(path, (req, res) => {
            const answer = read(index, fromQuery(req.query), req.params.did as string);

            res.status(answer.status).json(answer.body);
        });
        router.post(path, json, (req, res) => {
            // The parser reads only a JSON body. A body of another type would
            // be read as empty and the lists in it silently dropped.
            if (!req.is('application/json')) {
                res.status(415).json({ error: 'expected a JSON body' });
                return;
            }

            const params = fromBody(req.body);
            const answer = params ? read(index, params, req.params.did as string) : refused('expected a JSON object');

            res.status(answer.status).json(answer.body);
        });
    }

    // The feeds one author has published and not withdrawn, newest first.
    router.get('/feeds', (req, res) => {
        const authors = strings(req.query.author);
        const limit = count(req.query.limit, DEFAULT_LIMIT, MAX_LIMIT);
        const offset = count(req.query.offset, 0, Number.MAX_SAFE_INTEGER);

        if (!authors || authors.length !== 1 || !limit || offset === undefined) {
            res.status(400).json({ error: `expected one author parameter, limit 1 to ${MAX_LIMIT}, and offset` });
            return;
        }

        const feeds = index.feeds(authors[0]);

        res.json({ total: feeds.length, publications: feeds.slice(offset, offset + limit) });
    });

    // The collections one author has published and not withdrawn, newest first.
    router.get('/collections', (req, res) => {
        const authors = strings(req.query.author);
        const limit = count(req.query.limit, DEFAULT_LIMIT, MAX_LIMIT);
        const offset = count(req.query.offset, 0, Number.MAX_SAFE_INTEGER);

        if (!authors || authors.length !== 1 || !limit || offset === undefined) {
            res.status(400).json({ error: `expected one author parameter, limit 1 to ${MAX_LIMIT}, and offset` });
            return;
        }

        const collections = index.collections(authors[0]);

        res.json({ total: collections.length, publications: collections.slice(offset, offset + limit) });
    });

    // The grants one user has created, to any client, each as the verifier
    // reads it. A grant is listed whatever its status, so the reader decides
    // which are in force.
    router.get('/grants', (req, res) => {
        const users = strings(req.query.user);

        if (!users || users.length !== 1 || !isDid(users[0])) {
            res.status(400).json({ error: 'expected one user parameter, a DID' });
            return;
        }

        res.json(index.grantsBy(users[0]));
    });

    router.get('/coauthors/:did', (req, res) => {
        res.json(index.coauthors(req.params.did));
    });

    // A POST body that is not JSON, or is larger than the limit.
    router.use((error: { status?: number; type?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => {
        if (error.type === 'entity.parse.failed' || error.type === 'entity.too.large') {
            res.status(error.status!).json({ error: error.type === 'entity.too.large' ? 'the body is too large' : 'expected a JSON object' });
            return;
        }
        next(error);
    });

    return router;
}

export function createIndexerApp(options: ApiOptions): express.Express {
    const app = express();

    app.use('/api/v1', createIndexerRouter(options));

    return app;
}
