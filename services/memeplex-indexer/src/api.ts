import express from 'express';
import { ACTIVITY_KINDS, TIMELINE_KINDS } from '@didcid/memeplex';
import type { MemeplexIndex, Publication } from '@didcid/memeplex';

// The indexer's views over HTTP. Every answer is read from the index as it
// stands; nothing here reaches a Gatekeeper.

export interface IndexerStatus {
    /** Whether the index has been filled from everything the node has at least once. */
    ready: boolean;
    /** DIDs whose histories the index holds. */
    dids: number;
    /** Objects with an attributed version. */
    publications: number;
    lastPoll?: string;
    /** When every DID the node has was last read. */
    lastRebuild?: string;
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
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;
// The largest JSON body a POST read takes, the same as Drawbridge's body limit.
const BODY_LIMIT = '10mb';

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
    labellers: ReadonlySet<string> | undefined | null;
    hides: ReadonlySet<string> | undefined | null;
    hideLabels: ReadonlySet<string> | undefined | null;
}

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
        labellers: commaList(query.labellers, MAX_AUTHORS, isDid),
        hides: commaList(query.hides, MAX_AUTHORS, isDid),
        hideLabels: commaList(query.hideLabels, MAX_LABELS, isLabel),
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
        labellers: arrayList(fields.labellers, isDid),
        hides: arrayList(fields.hides, isDid),
        hideLabels: arrayList(fields.hideLabels, isLabel),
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

// With `labellers`, a copy of a publication with its `labels`, each marked when
// its tag is in `hideLabels`; without, the publication as it is.
function labelling(index: MemeplexIndex, { labellers, hides, hideLabels }: Params) {
    return <T extends Publication>(publication: T): T => (labellers
        ? index.labelled(publication, labellers, hides ?? NONE, hideLabels ?? NONE)
        : publication);
}

// A page of a list: its total, and the publications from `offset` on.
function paged(list: Publication[], limit: number, offset: number, label: (publication: Publication) => Publication): Answer {
    return ok({ total: list.length, publications: list.slice(offset, offset + limit).map(label) });
}

// One read, from its parameters and the DID in its path, if it has one.
type Read = (index: MemeplexIndex, params: Params, did: string) => Answer;

// With `versionId`, the object as it was at that version, which is what a
// response to it cites. A publication whose author is in `hides` answers 404,
// as a blocked one does.
const publication: Read = (index, params, did) => {
    const error = listsError(params);

    if (error) {
        return error;
    }
    if (params.versionId === null) {
        return refused('expected versionId as a string');
    }

    const hides = params.hides ?? NONE;
    const found = params.versionId === undefined ? index.publication(did, hides) : index.revision(did, params.versionId, hides);

    if (!found) {
        return { status: 404, body: { error: 'no attributed publication', reason: 'no-publication' } };
    }
    if (found === 'no-revision') {
        return { status: 404, body: { error: 'no such attributed version in the history', reason: 'no-revision' } };
    }

    return ok(labelling(index, params)(found));
};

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

// What others did to one author's objects: responses to them and papers that
// list the author as a coauthor.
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

const thread: Read = (index, params, did) => {
    const label = labelling(index, params);

    return listsError(params) ?? ok(index.thread(did, params.hides ?? NONE).map(reply => (params.labellers ? { ...reply, publication: label(reply.publication) } : reply)));
};

const boosts: Read = (index, params, did) => hidesError(params) ?? ok(index.boosts(did, params.hides ?? NONE));

const ratings: Read = (index, params, did) => hidesError(params) ?? ok(index.ratings(did, params.hides ?? NONE));

const tags: Read = (index, params, did) => {
    const error = hidesError(params);

    if (error) {
        return error;
    }

    // Each object that applies a tag, for whoever made one to withdraw,
    // gathered by its tag in one pass.
    const hides = params.hides ?? NONE;
    // `grant` is the grant the object is held under at the version shown, which a
    // handover can change, and is absent from one its author holds under their own key.
    const applied = new Map<string, { did?: string; author: string; grant?: string; version: string }[]>();

    for (const each of index.applied(did, hides)) {
        const tag: string = each.memeplex!.tag;
        const made = applied.get(tag) ?? [];

        // `version` is the version of the object the tag was put on.
        made.push({ did: each.did, author: each.memeplex!.author, grant: each.memeplex!.grant, version: each.memeplex!.targetVersion });
        applied.set(tag, made);
    }

    return ok([...index.tags(did, hides)].map(([tag, authors]) => ({ tag, authors, applied: applied.get(tag) ?? [] })));
};

// The reads that take lists, each offered as a GET with the lists in the query
// and as a POST with them in a JSON body.
const READS: [string, Read][] = [
    ['/publications/:did', publication],
    ['/timeline', timeline],
    ['/activity', activity],
    ['/threads/:did', thread],
    ['/boosts/:did', boosts],
    ['/ratings/:did', ratings],
    ['/tags/:did', tags],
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
