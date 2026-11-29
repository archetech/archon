import express from 'express';
import { TIMELINE_KINDS } from '@didcid/memeplex';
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
    router.get('/publications/:did', (req, res) => {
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
        res.json(publication);
    });

    // The query of a timeline, or of what awaits its anchor, or undefined when
    // it is not one.
    const timelineQuery = (query: express.Request['query']) => {
        const authors = strings(query.author);
        const limit = count(query.limit, DEFAULT_LIMIT, MAX_LIMIT);
        const offset = count(query.offset, 0, Number.MAX_SAFE_INTEGER);

        // With `kind`, the kinds of object wanted, of those a timeline holds.
        const kinds = query.kind === undefined ? TIMELINE_KINDS : strings(query.kind);

        // With `titled`, the posts that have a title, which are articles, or those that have none.
        const titled = query.titled === undefined ? undefined : query.titled === 'true' ? true : query.titled === 'false' ? false : null;

        if (!authors || authors.length === 0 || authors.length > MAX_AUTHORS || !limit || offset === undefined || titled === null
            || !kinds || kinds.length === 0 || kinds.some(kind => !(TIMELINE_KINDS as readonly string[]).includes(kind))) {
            return undefined;
        }

        return { authors, limit, offset, kinds, titled };
    };
    const badTimeline = { error: `expected 1 to ${MAX_AUTHORS} author parameters, limit 1 to ${MAX_LIMIT}, offset, any kind parameters among ${TIMELINE_KINDS.join(', ')}, and titled as true or false` };

    router.get('/timeline', (req, res) => {
        const query = timelineQuery(req.query);

        if (!query) {
            res.status(400).json(badTimeline);
            return;
        }

        const { authors, limit, offset, kinds, titled } = query;
        const timeline = index.timeline(authors, kinds, titled);

        res.json({ total: timeline.length, publications: timeline.slice(offset, offset + limit) });
    });

    // What the authors created that awaits its anchor: no publication, and in
    // no other view.
    router.get('/awaiting', (req, res) => {
        const query = timelineQuery(req.query);

        if (!query) {
            res.status(400).json(badTimeline);
            return;
        }

        const { authors, limit, offset, kinds, titled } = query;

        res.json({ awaiting: index.awaiting(authors, Date.now(), kinds, titled).slice(offset, offset + limit) });
    });

    router.get('/awaiting/replies/:did', (req, res) => {
        res.json(index.awaitingReplies(req.params.did, Date.now()));
    });

    router.get('/threads/:did', (req, res) => {
        res.json(index.thread(req.params.did));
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
