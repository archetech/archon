import express from 'express';
import { servedType, STORED_BYTES_HEADERS } from '@didcid/common/utils';
import { GatekeeperQueueFullError, MAX_VERSIONS_DIDS } from '@didcid/clients/gatekeeper';

import {
    handleGetPayments,
    handleL402Status,
    handlePaymentCompletion,
    handleRevokeMacaroon,
} from './middleware/l402-auth.js';
import { ARCHON_ADMIN_HEADER, createRequireAdminKey, matchesAdminKey } from './v1-admin.js';
import { publicCashuMintUrl } from './cashu-proxy.js';
import type { CreateV1RouterOptions } from './v1-router-types.js';
import { redactLoggedUrl } from './log-redaction.js';

export function createV1Router(options: CreateV1RouterOptions): express.Router {
    const {
        gatekeeper,
        config,
        logger,
        l402Options,
        authMiddleware,
        getServiceVersion,
        serviceCommit,
        resolveDidCommEndpoint,
        lightningRateLimit,
        proxyLightningMediatorRequest,
    } = options;

    const v1router = express.Router();
    const requireAdminKey = createRequireAdminKey(config);

    // Every answer of a route that reads stored bytes, a refused payment and
    // an upstream error included, has the headers that keep a browser from
    // treating it as a page of this origin (`STORED_BYTES_HEADERS`). They are
    // set here whatever the Gatekeeper sends, so that a Gatekeeper that does
    // not send them is covered too.
    const stored = <P>(_req: express.Request<P>, res: express.Response, next: express.NextFunction): void => {
        res.set(STORED_BYTES_HEADERS);
        next();
    };

    // --- Unprotected routes ---

    v1router.get('/ready', async (_req, res) => {
        try {
            const upstream = await gatekeeper.isReady();
            res.json(upstream);
        } catch {
            res.json(false);
        }
    });

    v1router.get('/version', (_req, res) => {
        res.json({ version: getServiceVersion(), commit: serviceCommit });
    });

    // Advertise which optional services this node offers, so clients can gate
    // features and fail clearly instead of discovering absence via transport
    // errors. A service is "offered" when its downstream URL is configured
    // (non-empty); an operator opts out by setting the URL empty. This reflects
    // node *intent*, not live health — a configured-but-down service still
    // surfaces a runtime error to the caller.
    v1router.get('/capabilities', (_req, res) => {
        res.json({
            didcomm: config.didcommURL !== '',
            lightning: config.lightningMediatorURL !== '',
            names: config.heraldURL !== '',
            explorer: config.explorerURL !== '',
            cashu: config.cashuMintURL !== '',
            memeplex: config.memeplexIndexerURL !== '',
            memepool: config.memepoolURL !== '',
        });
    });

    // The node mint's public URL, for addCashu. Null unless the mint is
    // configured and the public host is https (see publicCashuMintUrl).
    v1router.get('/cashu-mint', (_req, res) => {
        res.json({ url: publicCashuMintUrl(config) });
    });

    // Public DIDComm relay endpoint, so `publishDidComm` can auto-discover it
    // (the way publishLightning learns its public host): an explicit public host,
    // else the Tor onion fronting this Drawbridge. Null when neither is available.
    v1router.get('/didcomm-endpoint', async (_req, res) => {
        res.json({ endpoint: await resolveDidCommEndpoint() });
    });

    v1router.get('/status', async (_req, res) => {
        try {
            const upstreamStatus = await gatekeeper.getStatus();
            res.json({
                service: 'drawbridge',
                upstream: upstreamStatus,
                uptime: process.uptime(),
                memoryUsage: process.memoryUsage(),
            });
        } catch (error: any) {
            logger.error({ err: error }, 'Gatekeeper status error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    // --- L402 management routes ---

    v1router.post('/l402/pay', async (req, res) => {
        await handlePaymentCompletion(l402Options, req, res);
    });

    v1router.get('/l402/status', requireAdminKey, async (req, res) => {
        await handleL402Status(l402Options, req, res);
    });

    v1router.post('/l402/revoke', requireAdminKey, async (req, res) => {
        await handleRevokeMacaroon(l402Options, req, res);
    });

    v1router.get('/l402/payments/:did', requireAdminKey, async (req, res) => {
        await handleGetPayments(l402Options, req, res);
    });

    // --- Gatekeeper proxy routes (auth required) ---

    v1router.get('/registries', ...authMiddleware, async (_req, res) => {
        try {
            const result = await gatekeeper.listRegistries();
            res.json(result);
        } catch (error: any) {
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    v1router.post('/did', ...authMiddleware, async (req, res) => {
        try {
            const result = await gatekeeper.createDID(req.body);
            res.json(result);
        } catch (error: any) {
            // A full queue is passed on, so that the caller can retry later.
            if (error instanceof GatekeeperQueueFullError) {
                res.status(503).json({ error: error.message });
                return;
            }
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    v1router.post('/did/generate', ...authMiddleware, async (req, res) => {
        try {
            const result = await gatekeeper.generateDID(req.body);
            res.json(result);
        } catch (error: any) {
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    v1router.get('/did/:did/genesis', ...authMiddleware, async (req, res) => {
        try {
            res.json(await gatekeeper.getGenesis(req.params.did as string));
        } catch (error: any) {
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    v1router.get('/did/:did', ...authMiddleware, async (req, res) => {
        try {
            // Each option is passed on as it was given, as the Gatekeeper's own
            // route reads it, so that the Gatekeeper answers for one it cannot
            // use. An option left out here would be answered with the latest
            // version, as if it had not been given.
            const options: any = {};
            const { versionTime, versionSequence, versionId, confirm, verify } = req.query;
            if (typeof versionTime === 'string') options.versionTime = versionTime;
            if (typeof versionId === 'string') options.versionId = versionId;
            if (typeof versionSequence === 'string') {
                // Not a number is passed on as one, which the Gatekeeper refuses.
                options.versionSequence = /^\d+$/.test(versionSequence) ? Number(versionSequence) : NaN;
            }
            if (confirm) options.confirm = confirm === 'true';
            if (verify) options.verify = verify === 'true';

            const result = await gatekeeper.resolveDID(req.params.did as string, Object.keys(options).length ? options : undefined);
            res.json(result);
        } catch (error: any) {
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    // The client sends no query with this read, so a request that gives a
    // resolution option is refused here as the Gatekeeper refuses it, rather
    // than answered with the version as if the option had not been given.
    v1router.get('/versions/:versionId', ...authMiddleware, async (req, res) => {
        try {
            const options = ['versionTime', 'versionSequence', 'versionId', 'confirm', 'verify'];
            if (options.some(option => option in req.query)) {
                res.json({
                    didResolutionMetadata: { error: 'invalidOptions' },
                    didDocument: {},
                    didDocumentMetadata: {},
                });
                return;
            }

            res.json(await gatekeeper.resolveVersionId(req.params.versionId as string));
        } catch (error: any) {
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    // `after` and `limit` are passed on as the Gatekeeper's route reads them,
    // so that the Gatekeeper refuses one it cannot use: a repeated value as
    // an empty one, and a limit that is not plain digits as not a number.
    v1router.get('/controllers/:did/assets', ...authMiddleware, async (req, res) => {
        try {
            const { after, limit } = req.query;
            const options: { after?: string; limit?: number } = {};
            if (after !== undefined) options.after = typeof after === 'string' ? after : '';
            if (limit !== undefined) options.limit = typeof limit === 'string' && /^\d+$/.test(limit) ? Number(limit) : NaN;
            res.json(await gatekeeper.listControlledAssets(req.params.did as string, options));
        } catch (error: any) {
            if (typeof error?.error === 'string' && error.error.startsWith('Invalid parameter')) {
                res.status(400).json(error);
                return;
            }
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    v1router.post('/dids', ...authMiddleware, async (req, res) => {
        try {
            const result = await gatekeeper.getDIDs(req.body);
            res.json(result);
        } catch (error: any) {
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    v1router.post('/dids/export', ...authMiddleware, async (req, res) => {
        try {
            const result = await gatekeeper.exportDIDs(req.body?.dids);
            res.json(result);
        } catch (error: any) {
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    v1router.post('/dids/versions', ...authMiddleware, async (req, res) => {
        // The client sends a longer list in batches and asks for a repeated DID
        // once, so the Gatekeeper's limits are applied here, where the request
        // arrives.
        const dids = req.body?.dids;
        if (Array.isArray(dids) && (dids.length > MAX_VERSIONS_DIDS || new Set(dids).size !== dids.length)) {
            res.status(400).json({ error: 'Invalid parameter: dids' });
            return;
        }
        try {
            const result = await gatekeeper.resolveVersions(req.body?.dids);
            res.json(result);
        } catch (error: any) {
            if (typeof error?.error === 'string' && error.error.startsWith('Invalid parameter')) {
                res.status(400).json(error);
                return;
            }
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    // IPFS routes

    v1router.post('/ipfs/json', ...authMiddleware, async (req, res) => {
        try {
            const result = await gatekeeper.addJSON(req.body);
            res.send(result);
        } catch (error: any) {
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    v1router.get('/ipfs/json/:cid', stored, ...authMiddleware, async (req, res) => {
        try {
            const result = await gatekeeper.getJSON(req.params.cid as string);
            res.json(result);
        } catch (error: any) {
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    v1router.post('/ipfs/text', ...authMiddleware, async (req, res) => {
        try {
            const result = await gatekeeper.addText(req.body);
            res.send(result);
        } catch (error: any) {
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    // The most bytes a caller would have read of what a CID names, passed on
    // for the Gatekeeper to hold to. The Gatekeeper refuses one that is no
    // number of bytes, so what is no such number is not passed on as one.
    const limitOf = (req: express.Request): number | undefined =>
        (typeof req.query.limit === 'string' && /^[0-9]{1,15}$/.test(req.query.limit) ? Number(req.query.limit) : undefined);

    // The Gatekeeper's refusal of content past the limit is the caller's to
    // know, and is not a failure of the node.
    const tooLarge = (res: express.Response, error: any): boolean => {
        if (error?.error !== 'Content too large') {
            return false;
        }
        res.status(413).json({ error: error.error, ...(typeof error.limit === 'number' ? { limit: error.limit } : {}) });

        return true;
    };

    v1router.get('/ipfs/text/:cid', stored, ...authMiddleware, async (req, res) => {
        if (req.query.limit !== undefined && limitOf(req) === undefined) {
            res.status(400).json({ error: 'limit is a number of bytes' });
            return;
        }
        try {
            const result = await gatekeeper.getText(req.params.cid as string, limitOf(req));
            res.type('text/plain');
            res.send(result);
        } catch (error: any) {
            if (tooLarge(res, error)) {
                return;
            }
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    v1router.post('/ipfs/data', ...authMiddleware, async (req, res) => {
        try {
            const result = await gatekeeper.addData(req.body);
            res.send(result);
        } catch (error: any) {
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    v1router.get('/ipfs/data/:cid', stored, ...authMiddleware, async (req, res) => {
        if (req.query.limit !== undefined && limitOf(req) === undefined) {
            res.status(400).json({ error: 'limit is a number of bytes' });
            return;
        }
        try {
            const result = await gatekeeper.getData(req.params.cid as string, limitOf(req));
            if (result) {
                res.set('Content-Type', 'application/octet-stream');
                res.send(result);
            } else {
                res.status(404).send('Not found');
            }
        } catch (error: any) {
            if (tooLarge(res, error)) {
                return;
            }
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    // IPFS streaming routes (no body-size limit)

    v1router.post('/ipfs/stream', ...authMiddleware, async (req, res) => {
        try {
            const cid = await gatekeeper.addDataStream(req);
            res.send(cid);
        } catch (error: any) {
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    // The Gatekeeper's answer is passed on with its status (200, 206 or 416)
    // and these headers, so that a range request is answered as the
    // Gatekeeper answers it. The body is streamed, not buffered. The type
    // asked for, and the `Content-Type` the Gatekeeper sends, are read by
    // `servedType`, so that a Gatekeeper that sends any type it is asked for
    // still cannot have stored bytes served here as a page.
    const STREAM_HEADERS = ['accept-ranges', 'content-range', 'content-length', 'content-type', 'content-disposition'];

    v1router.get('/ipfs/stream/:cid', stored, ...authMiddleware, async (req, res) => {
        try {
            const answer = await gatekeeper.streamData(req.params.cid as string, {
                method: req.method === 'HEAD' ? 'HEAD' : 'GET',
                range: req.get('range'),
                ifRange: req.get('if-range'),
                type: req.query.type === undefined ? undefined : servedType(req.query.type),
                filename: typeof req.query.filename === 'string' ? req.query.filename : undefined,
            });
            res.status(answer.status);
            for (const name of STREAM_HEADERS) {
                if (answer.headers[name] !== undefined) {
                    res.setHeader(name, name === 'content-type' ? servedType(answer.headers[name]) : answer.headers[name]);
                }
            }
            for await (const chunk of answer.body) {
                res.write(chunk);
            }
            res.end();
        } catch (error: any) {
            logger.error({ err: error }, 'Gatekeeper proxy error');
            // Once the headers are sent, the status cannot change; the
            // connection is closed so that the client sees a short body.
            if (res.headersSent) {
                res.destroy();
                return;
            }
            for (const name of STREAM_HEADERS) {
                res.removeHeader(name);
            }
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    // Block routes

    v1router.get('/block/:registry/latest', ...authMiddleware, async (req, res) => {
        try {
            const result = await gatekeeper.getBlock(req.params.registry as string);
            res.json(result);
        } catch (error: any) {
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    v1router.get('/block/:registry/:blockId', ...authMiddleware, async (req, res) => {
        try {
            const blockId = /^\d+$/.test(req.params.blockId as string) ? parseInt(req.params.blockId as string) : req.params.blockId as string;
            const result = await gatekeeper.getBlock(req.params.registry as string, blockId);
            res.json(result);
        } catch (error: any) {
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    // Search routes

    // Parameters reach the gatekeeper as given: a repeated value, or a count
    // that is not plain digits, stays invalid so the gatekeeper rejects it.
    v1router.get('/events', ...authMiddleware, async (req, res) => {
        const text = (value: unknown) => value === undefined ? undefined : typeof value === 'string' ? value : '';
        const count = (value: unknown) =>
            value === undefined ? undefined : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
        try {
            const result = await gatekeeper.listEvents({
                after: text(req.query.after),
                before: text(req.query.before),
                registry: text(req.query.registry),
                limit: count(req.query.limit),
                offset: count(req.query.offset),
            });
            res.json(result);
        } catch (error: any) {
            if (typeof error?.error === 'string' && error.error.startsWith('Invalid parameter')) {
                res.status(400).json(error);
                return;
            }
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    v1router.get('/changes', ...authMiddleware, async (req, res) => {
        const count = (value: unknown) =>
            value === undefined ? undefined : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
        try {
            const result = await gatekeeper.listChanges({
                since: count(req.query.since),
                limit: count(req.query.limit),
            });
            res.json(result);
        } catch (error: any) {
            if (typeof error?.error === 'string' && error.error.startsWith('Invalid parameter')) {
                res.status(400).json(error);
                return;
            }
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    v1router.get('/search', ...authMiddleware, async (req, res) => {
        try {
            const q = (Array.isArray(req.query.q) ? req.query.q[0] : req.query.q) as string;
            const result = await gatekeeper.searchDocs(q);
            res.json(result);
        } catch (error: any) {
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    v1router.post('/query', ...authMiddleware, async (req, res) => {
        try {
            const result = await gatekeeper.queryDocs(req.body?.where || req.body);
            res.json(result);
        } catch (error: any) {
            logger.error({ err: error }, 'Gatekeeper proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    // --- Lightning routes proxied to lightning-mediator ---

    // This node's server-side Keymaster carries the admin key and serves every
    // identity on the node, so its requests are not limited, as on /cashu.
    const limitLightning: express.RequestHandler = (req, res, next) => {
        if (matchesAdminKey(req.headers[ARCHON_ADMIN_HEADER], config.adminApiKey)) {
            next();
            return;
        }
        lightningRateLimit(req, res, next);
    };

    v1router.use('/lightning', limitLightning, async (req, res) => {
        if (config.lightningMediatorURL === '') {
            res.status(501).json({ error: 'Lightning is not enabled on this node' });
            return;
        }
        try {
            await proxyLightningMediatorRequest(req, res, req.originalUrl, '/api/v1/lightning');
        } catch (error: any) {
            logger.error({ err: error, path: redactLoggedUrl(req.originalUrl) }, 'Lightning mediator proxy error');
            res.status(502).json({ error: 'Upstream lightning mediator error' });
        }
    });

    return v1router;
}
