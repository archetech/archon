import express from 'express';
import { ACTIVITY_KINDS, TIMELINE_KINDS } from '@didcid/memeplex';
import type { MemeplexIndex } from '@didcid/memeplex';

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

const MAX_AUTHORS = 1000;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;

// A query parameter given once or several times, as a list of strings.
function strings(value: unknown): string[] | undefined {
    const list = value === undefined ? [] : Array.isArray(value) ? value : [value];

    return list.every(item => typeof item === 'string') ? list as string[] : undefined;
}

// A nonnegative integer parameter, its default when absent, or undefined when it
// is anything else.
function count(value: unknown, fallback: number, max: number): number | undefined {
    if (value === undefined) {
        return fallback;
    }

    const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;

    return Number.isSafeInteger(parsed) && parsed <= max ? parsed : undefined;
}

// The `labellers` parameter: one string of comma-separated DIDs, as many as a
// timeline takes authors. Null when absent, undefined when malformed.
function labellersOf(value: unknown): ReadonlySet<string> | undefined | null {
    if (value === undefined) {
        return null;
    }
    if (typeof value !== 'string') {
        return undefined;
    }

    const dids = value.split(',');

    return dids.length <= MAX_AUTHORS && dids.every(did => /^did:[a-z0-9]+:\S+$/.test(did)) ? new Set(dids) : undefined;
}

const LABELLERS_ERROR = `expected labellers as 1 to ${MAX_AUTHORS} comma-separated DIDs`;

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

    // With `versionId`, the object as it was at that version, which is what a
    // response to it cites.
    // With `labellers`, every publication a view returns carries the word tags
    // those DIDs applied to the version it shows (`labels`).
    router.get('/publications/:did', (req, res) => {
        const labellers = labellersOf(req.query.labellers);

        if (labellers === undefined) {
            res.status(400).json({ error: LABELLERS_ERROR });
            return;
        }

        const versionId = typeof req.query.versionId === 'string' ? req.query.versionId : undefined;
        const publication = versionId === undefined ? index.publication(req.params.did) : index.revision(req.params.did, versionId);

        if (!publication) {
            res.status(404).json({ error: 'no attributed publication', reason: 'no-publication' });
            return;
        }
        if (publication === 'no-revision') {
            res.status(404).json({ error: 'no such attributed version in the history', reason: 'no-revision' });
            return;
        }
        res.json(labellers ? index.labelled(publication, labellers) : publication);
    });

    router.get('/timeline', (req, res) => {
        const authors = strings(req.query.author);
        const limit = count(req.query.limit, DEFAULT_LIMIT, MAX_LIMIT);
        const offset = count(req.query.offset, 0, Number.MAX_SAFE_INTEGER);

        // With `kind`, the kinds of object wanted, of those a timeline holds.
        const kinds = req.query.kind === undefined ? TIMELINE_KINDS : strings(req.query.kind);

        // With `titled`, the posts that have a title, which are articles, or those that have none.
        const titled = req.query.titled === undefined ? undefined : req.query.titled === 'true' ? true : req.query.titled === 'false' ? false : null;
        const labellers = labellersOf(req.query.labellers);

        if (!authors || authors.length === 0 || authors.length > MAX_AUTHORS || !limit || offset === undefined || titled === null
            || !kinds || kinds.length === 0 || kinds.some(kind => !(TIMELINE_KINDS as readonly string[]).includes(kind))) {
            res.status(400).json({ error: `expected 1 to ${MAX_AUTHORS} author parameters, limit 1 to ${MAX_LIMIT}, offset, any kind parameters among ${TIMELINE_KINDS.join(', ')}, and titled as true or false` });
            return;
        }
        if (labellers === undefined) {
            res.status(400).json({ error: LABELLERS_ERROR });
            return;
        }

        const timeline = index.timeline(authors, kinds, titled);
        const page = timeline.slice(offset, offset + limit);

        res.json({ total: timeline.length, publications: labellers ? page.map(each => index.labelled(each, labellers)) : page });
    });

    // What others did to one author's objects: responses to them and papers that
    // list the author as a coauthor.
    router.get('/activity', (req, res) => {
        const authors = strings(req.query.author);
        const limit = count(req.query.limit, DEFAULT_LIMIT, MAX_LIMIT);
        const offset = count(req.query.offset, 0, Number.MAX_SAFE_INTEGER);
        const kinds = req.query.kind === undefined ? ACTIVITY_KINDS : strings(req.query.kind);
        const labellers = labellersOf(req.query.labellers);

        if (!authors || authors.length !== 1 || !limit || offset === undefined
            || !kinds || kinds.length === 0 || kinds.some(kind => !(ACTIVITY_KINDS as readonly string[]).includes(kind))) {
            res.status(400).json({ error: `expected one author parameter, limit 1 to ${MAX_LIMIT}, offset, and any kind parameters among ${ACTIVITY_KINDS.join(', ')}` });
            return;
        }
        if (labellers === undefined) {
            res.status(400).json({ error: LABELLERS_ERROR });
            return;
        }

        const activity = index.activity(authors[0], kinds);
        const page = activity.slice(offset, offset + limit);

        res.json({ total: activity.length, publications: labellers ? page.map(each => index.labelled(each, labellers)) : page });
    });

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

    router.get('/threads/:did', (req, res) => {
        const labellers = labellersOf(req.query.labellers);

        if (labellers === undefined) {
            res.status(400).json({ error: LABELLERS_ERROR });
            return;
        }

        const thread = index.thread(req.params.did);

        res.json(labellers ? thread.map(reply => ({ ...reply, publication: index.labelled(reply.publication, labellers) })) : thread);
    });

    router.get('/boosts/:did', (req, res) => {
        res.json(index.boosts(req.params.did));
    });

    router.get('/ratings/:did', (req, res) => {
        res.json(index.ratings(req.params.did));
    });

    router.get('/tags/:did', (req, res) => {
        // Each object that applies a tag, for whoever made one to withdraw,
        // gathered by its tag in one pass.
        const applied = new Map<string, { did?: string; author: string; grant: string; version: string }[]>();

        for (const each of index.applied(req.params.did)) {
            const tag: string = each.memeplex!.tag;
            const made = applied.get(tag) ?? [];

            // `version` is the version of the object the tag was put on.
            made.push({ did: each.did, author: each.memeplex!.author, grant: each.memeplex!.grant, version: each.memeplex!.targetVersion });
            applied.set(tag, made);
        }

        res.json([...index.tags(req.params.did)].map(([tag, authors]) => ({ tag, authors, applied: applied.get(tag) ?? [] })));
    });

    router.get('/coauthors/:did', (req, res) => {
        res.json(index.coauthors(req.params.did));
    });

    return router;
}

export function createIndexerApp(options: ApiOptions): express.Express {
    const app = express();

    app.use('/api/v1', createIndexerRouter(options));

    return app;
}
