import express from 'express';
import { InvalidParameterError } from '@didcid/common/errors';
import type { CreateV1RouterOptions } from './v1-router-types.js';
import { createRequireAdminKey } from './v1-admin.js';

// An absent parameter uses the gatekeeper's default. A repeated value, or a
// count that is not plain digits, is passed on as invalid.
function queryString(value: unknown): string | undefined {
    return value === undefined ? undefined : typeof value === 'string' ? value : '';
}

function queryInteger(value: unknown): number | undefined {
    return value === undefined ? undefined : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
}

export function createSyncRouter(options: CreateV1RouterOptions): express.Router {
    const { gatekeeper } = options;
    const requireAdminKey = createRequireAdminKey(options.config);
    const router = express.Router();

    /**
     * @swagger
     * /api/v1/batch/export:
     *   post:
     *     summary: Export non-local DID events in a single sorted batch
     *
     *     requestBody:
     *       required: false
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               dids:
     *                 type: array
     *                 description: A list of DIDs to export. If omitted, all known DIDs are used for exporting.
     *                 items:
     *                   type: string
     *
     *     responses:
     *       200:
     *         description: A single sorted array of all non-local events for the specified DIDs.
     *         content:
     *           application/json:
     *             schema:
     *               type: array
     *               description: Each item is an event object, sorted by the signature’s signed timestamp.
     *               items:
     *                 type: object
     *                 properties:
     *                   registry:
     *                     type: string
     *                     description: Registry for this event. Local registry events are excluded.
     *                   time:
     *                     type: string
     *                     format: date-time
     *                     description: When this event was recorded in the database.
     *                   ordinal:
     *                     oneOf:
     *                       - type: integer
     *                         description: A single integer ordinal (often 0 if unused)
     *                       - type: array
     *                         description: A tuple of integers for multi-part ordinal keys
     *                         items:
     *                           type: integer
     *                   operation:
     *                     type: object
     *                     description: Details of the DID operation.
     *                     properties:
     *                       type:
     *                         type: string
     *                         description: The operation type.
     *                       did:
     *                         type: string
     *                         description: The DID for which this event applies.
     *                       signature:
     *                         type: object
     *                         description: Cryptographic signature.
     *                   did:
     *                     type: string
     *                     description: The DID this event belongs to, generally matching operation.did.
     *
     *       500:
     *         description: Internal Server Error.
     *         content:
     *           application/json:
     *             schema:
     *               type: string
     */
    router.post('/batch/export', requireAdminKey, async (req, res) => {
        try {
            const { dids } = req.body;
            const response = await gatekeeper.exportBatch(dids);
            res.json(response);
        } catch (error: any) {
            console.error(error);
            res.status(500).send(error.toString());
        }
    });
    
    /**
     * @swagger
     * /api/v1/sync/heads:
     *   get:
     *     summary: List the head of each exportable DID's accepted history
     *     description: >
     *       Returns a page of `[did, head]` pairs in ascending DID order, one for
     *       each DID with at least one operation on a registry other than
     *       `local`. The head is the canonical CID of the last operation in the
     *       DID's accepted history, the `versionId` that resolution returns with
     *       no options. Requires the admin key.
     *     parameters:
     *       - in: query
     *         name: after
     *         schema:
     *           type: string
     *         description: Only DIDs after this one; the previous page's `next`.
     *       - in: query
     *         name: limit
     *         schema:
     *           type: integer
     *           minimum: 1
     *           default: 10000
     *         description: Page size. A value above 10,000 returns at most 10,000.
     *     responses:
     *       200:
     *         description: One page of heads.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 heads:
     *                   type: array
     *                   items:
     *                     type: array
     *                     minItems: 2
     *                     maxItems: 2
     *                     items:
     *                       type: string
     *                 next:
     *                   type: string
     *                   description: The DID to pass as `after` for the next page; absent on the last page.
     *       400:
     *         description: Invalid after or limit.
     *       401:
     *         description: Missing or wrong admin key.
     *       500:
     *         description: Internal Server Error.
     *   post:
     *     summary: Look up the heads of the listed DIDs
     *     description: >
     *       Returns `[did, head]` for each listed DID that has a head, as the GET
     *       route defines it. Requires the admin key.
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [ dids ]
     *             properties:
     *               dids:
     *                 type: array
     *                 maxItems: 10000
     *                 items:
     *                   type: string
     *     responses:
     *       200:
     *         description: The heads of the listed DIDs that have one.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 heads:
     *                   type: array
     *                   items:
     *                     type: array
     *                     minItems: 2
     *                     maxItems: 2
     *                     items:
     *                       type: string
     *       400:
     *         description: dids is missing, is not a list of strings, or lists more than 10,000.
     *       401:
     *         description: Missing or wrong admin key.
     *       500:
     *         description: Internal Server Error.
     */
    router.get('/sync/heads', requireAdminKey, async (req, res) => {
        try {
            const result = await gatekeeper.listHeads({
                after: queryString(req.query.after),
                limit: queryInteger(req.query.limit),
            });
            res.json(result);
        } catch (error: any) {
            if (error?.type === InvalidParameterError.type) {
                res.status(400).json({ error: error.message });
                return;
            }
            console.error('/api/v1/sync/heads error:', error);
            res.status(500).json({ error: error.toString() });
        }
    });

    router.post('/sync/heads', requireAdminKey, async (req, res) => {
        try {
            const result = await gatekeeper.lookupHeads(req.body?.dids);
            res.json(result);
        } catch (error: any) {
            if (error?.type === InvalidParameterError.type) {
                res.status(400).json({ error: error.message });
                return;
            }
            console.error('/api/v1/sync/heads error:', error);
            res.status(500).json({ error: error.toString() });
        }
    });

    /**
     * @swagger
     * /api/v1/batch/import:
     *   post:
     *     summary: Import a batch of DID events
     *
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: array
     *             description: An array of event objects representing DID operations.
     *             items:
     *               type: object
     *               required: [ did, operation, registry, time ]
     *               properties:
     *                 did:
     *                   type: string
     *                   description: The DID to which this event pertains.
     *                 operation:
     *                   type: object
     *                   description: A DID operation, such as "create", "update", or "delete".
     *                   properties:
     *                     type:
     *                       type: string
     *                       description: Operation type.
     *                       example: "create"
     *                     created:
     *                       type: string
     *                       format: date-time
     *                       description: Timestamp when the DID was created (if `type = "create"`).
     *                     registration:
     *                       type: object
     *                       description: Registration metadata (type, version, registry).
     *                     publicJwk:
     *                       type: object
     *                       description: Public key in JWK format, required for "agent" creation.
     *                     signature:
     *                       type: object
     *                       description: Cryptographic signature.
     *                 registry:
     *                   type: string
     *                   description: The registry to which this event belongs.
     *                   example: "local"
     *                 time:
     *                   type: string
     *                   format: date-time
     *                   description: Timestamp when the event was recorded.
     *                 ordinal:
     *                   oneOf:
     *                     - type: integer
     *                       description: A single integer ordinal (often 0 if unused)
     *                     - type: array
     *                       description: A tuple of integers for multi-part ordinal keys
     *                       items:
     *                         type: integer
     *
     *     responses:
     *       200:
     *         description: An object summarizing how many events were queued, processed, rejected, and the current queue size.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 queued:
     *                   type: integer
     *                   description: Number of new, valid events queued from this submitted batch.
     *                 processed:
     *                   type: integer
     *                   description: Number of submitted events recognized as duplicates.
     *                 rejected:
     *                   type: integer
     *                   description: Number of submitted events that failed validation.
     *                 total:
     *                   type: integer
     *                   description: Global inbound event queue size after import, including unrelated batches.
     *
     *       500:
     *         description: Internal Server Error.
     *         content:
     *           application/json:
     *             schema:
     *               type: string
     */
    router.post('/batch/import', requireAdminKey, async (req, res) => {
        try {
            const batch = req.body;
            const response = await gatekeeper.importRelayedBatch(batch);
            res.json(response);
        } catch (error: any) {
            console.error(error);
            res.status(500).send(error.toString());
        }
    });
    
    /**
     * @swagger
     * /api/v1/batch/import/cids:
     *   post:
     *     summary: Import a batch of DID operations by their CIDs
     *
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [cids, metadata]
     *             properties:
     *               cids:
     *                 type: array
     *                 items:
     *                   type: string
     *                 description: Array of operation CIDs to import
     *               metadata:
     *                 type: object
     *                 required: [registry, time, ordinal]
     *                 oneOf:
     *                   - properties:
     *                       registry:
     *                         enum: [local, hyperswarm, pin]
     *                   - required: [registration]
     *                     properties:
     *                       registry:
     *                         not:
     *                           enum: [local, hyperswarm, pin]
     *                       ordinal:
     *                         minItems: 2
     *                         items:
     *                           type: integer
     *                           minimum: 0
     *                           maximum: 9007199254740991
     *                       registration:
     *                         type: object
     *                         required: [height, index, txid, batch]
     *                         properties:
     *                           height:
     *                             type: integer
     *                             minimum: 0
     *                             maximum: 9007199254740991
     *                           index:
     *                             type: integer
     *                             minimum: 0
     *                             maximum: 9007199254740991
     *                           txid:
     *                             type: string
     *                             minLength: 1
     *                           batch:
     *                             type: string
     *                             minLength: 1
     *                 properties:
     *                   registry:
     *                     type: string
     *                     description: The registry for the batch
     *                   time:
     *                     type: string
     *                     format: date-time
     *                     description: Timestamp for the batch
     *                   ordinal:
     *                     type: array
     *                     items:
     *                       type: number
     *                     description: Batch position before the operation index is appended. Chain registries require [height, index, ...registryPosition], all nonnegative safe integers, matching registration height and index.
     *                   registration:
     *                     type: object
     *                     description: Required complete evidence for chain registries; Gatekeeper derives opidx from the original CID-list index.
     *
     *     responses:
     *       200:
     *         description: Result of the import operation
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 queued:
     *                   type: number
     *                   description: Number of new, valid events queued from this submitted batch.
     *                 processed:
     *                   type: number
     *                   description: Number of submitted events recognized as duplicates.
     *                 rejected:
     *                   type: number
     *                   description: Number of submitted events that failed validation.
     *                 total:
     *                   type: number
     *                   description: Global inbound event queue size after import, including unrelated batches.
     */
    router.post('/batch/import/cids', requireAdminKey, async (req, res) => {
        try {
            const { cids, metadata } = req.body;
            const response = await gatekeeper.importBatchByCids(cids, metadata);
            res.json(response);
        } catch (error: any) {
            console.error(error);
            res.status(500).send(error.toString());
        }
    });
    
    /**
     * @swagger
     * /api/v1/queue/{registry}:
     *   get:
     *     summary: Retrieve the queued events for a specific registry
     *
     *     parameters:
     *       - in: path
     *         name: registry
     *         required: true
     *         schema:
     *           type: string
     *         description: >
     *           The name of the registry whose queue is being retrieved.
     *           Registry names must match `[A-Za-z0-9][A-Za-z0-9:_-]*`.
     *
     *     responses:
     *       200:
     *         description: An array of queued event objects for the specified registry.
     *         content:
     *           application/json:
     *             schema:
     *               type: array
     *               items:
     *                 type: object
     *                 description: An individual event in the queue.
     *                 properties:
     *                   registry:
     *                     type: string
     *                     description: The registry to which the event belongs.
     *                   time:
     *                     type: string
     *                     format: date-time
     *                     description: Timestamp when this event was added to the queue.
     *                   ordinal:
     *                     oneOf:
     *                       - type: integer
     *                         description: A single integer ordinal (often 0 if unused)
     *                       - type: array
     *                         description: A tuple of integers for multi-part ordinal keys
     *                         items:
     *                           type: integer
     *                   operation:
     *                     type: object
     *                     description: Details of the DID operation.
     *                     properties:
     *                       type:
     *                         type: string
     *                         description: The operation type.
     *                       did:
     *                         type: string
     *                         description: The DID to which this event applies.
     *                       signature:
     *                         type: object
     *                         description: Cryptographic signature.
     *                   did:
     *                     type: string
     *                     description: The DID that this queue event references (often identical to `operation.did`).
     *
     *       500:
     *         description: Internal Server Error.
     *         content:
     *           application/json:
     *             schema:
     *               type: string
     */
    router.get('/queue/:registry', requireAdminKey, async (req, res) => {
        try {
            const queue = await gatekeeper.getQueue(req.params.registry as string);
            res.json(queue);
        } catch (error: any) {
            console.error(error);
            res.status(500).send(error.toString());
        }
    });
    
    /**
     * @swagger
     * /api/v1/queue/{registry}/clear:
     *   post:
     *     summary: Remove specified DIDs from the queue
     *
     *     parameters:
     *       - in: path
     *         name: registry
     *         required: true
     *         schema:
     *           type: string
     *         description: >
     *           The name of the registry from which events will be cleared.
     *           Must be a valid, supported registry.
     *
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: array
     *             description: An array of DID operation event objects to remove from the queue.
     *             items:
     *               type: object
     *               description: A queued DID operation event.
     *               properties:
     *                 type:
     *                   type: string
     *                   description: The operation type.
     *                 did:
     *                   type: string
     *                   description: The DID targeted by this operation.
     *                 doc:
     *                   type: object
     *                   description: The (optional) DID document content, present if type is "update" or "create" with doc data.
     *                 previd:
     *                   type: string
     *                   description: Reference to the previous version (optional).
     *                 signature:
     *                   type: object
     *                   description: Cryptographic signature.
     *               required:
     *                 - type
     *                 - did
     *                 - signature
     *
     *     responses:
     *       200:
     *         description: Whether the specified events were cleared from the queue.
     *         content:
     *           application/json:
     *             schema:
     *               type: boolean
     *               description: >
     *                 true when the batch was cleared. This documented an array of
     *                 remaining events until the TS/Rust parity harness caught the
     *                 mismatch: GatekeeperDb.clearQueue and GatekeeperClient.clearQueue
     *                 are both typed Promise<boolean> and the implementation has always
     *                 returned a boolean, so the array shape was never correct.
     *       500:
     *         description: Internal Server Error.
     *         content:
     *           application/json:
     *             schema:
     *               type: string
     */
    router.post('/queue/:registry/clear', requireAdminKey, async (req, res) => {
        try {
            const events = req.body;
            const queue = await gatekeeper.clearQueue(req.params.registry as string, events);
            res.json(queue);
        } catch (error: any) {
            console.error(error);
            res.status(500).send(error.toString());
        }
    });
    
    /**
     * @swagger
     * /api/v1/registries:
     *   get:
     *     summary: Retrieve supported registries
     *     responses:
     *       200:
     *         description: An array of registry names.
     *         content:
     *           application/json:
     *             schema:
     *               type: array
     *               items:
     *                 type: string
     *       500:
     *         description: Internal Server Error.
     *         content:
     *           application/json:
     *             schema:
     *               type: string
     */
    router.get('/registries', async (req, res) => {
        try {
            const registries = await gatekeeper.listRegistries();
            res.json(registries);
        } catch (error: any) {
            console.error(error);
            res.status(500).send(error.toString());
        }
    });
    
    /**
     * @swagger
     * /api/v1/db/reset:
     *   get:
     *     summary: Reset the database
     *
     *     responses:
     *       200:
     *         description: The database was successfully reset.
     *         content:
     *           application/json:
     *             schema:
     *               type: boolean
     *       500:
     *         description: Internal Server Error.
     *         content:
     *           application/json:
     *             schema:
     *               type: string
     */
    router.get('/db/reset', requireAdminKey, async (req, res) => {
        if (process.env.NODE_ENV === 'production') {
            res.status(403).json({ error: 'Database reset is disabled in production' });
            return;
        }
        try {
            await gatekeeper.resetDb();
            res.json(true);
        } catch (error: any) {
            res.status(500).send(error.toString());
        }
    });
    
    /**
     * @swagger
     * /api/v1/db/verify:
     *   get:
     *     summary: Verify all DIDs in the database
     *
     *     responses:
     *       200:
     *         description: Verification results for all DIDs in the database.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 total:
     *                   type: integer
     *                   description: The total number of DIDs that were checked.
     *                 verified:
     *                   type: integer
     *                   description: The count of DIDs that passed verification.
     *                 expired:
     *                   type: integer
     *                   description: The count of DIDs that had expired and were removed.
     *                 invalid:
     *                   type: integer
     *                   description: The count of DIDs that failed verification and were removed.
     *       500:
     *         description: Internal Server Error.
     *         content:
     *           application/json:
     *             schema:
     *               type: string
     */
    router.get('/db/verify', requireAdminKey, async (req, res) => {
        try {
            const response = await gatekeeper.verifyDb();
            res.json(response);
        } catch (error: any) {
            res.status(500).send(error.toString());
        }
    });
    
    /**
     * @swagger
     * /api/v1/events/process:
     *   post:
     *     summary: Process queued events
     *     description: >
     *       Iterates over all queued events, importing them if they are valid (adding or merging).
     *       Continues until no more new events can be processed. If `processEvents` is already running,
     *       it may return `{ busy: true }` to indicate that processing is in progress.
     *
     *     responses:
     *       200:
     *         description: >
     *           A summary of how many events were added, merged, rejected, or still pending in the queue.
     *           Or `{ busy: true }` if processing is already underway.
     *         content:
     *           application/json:
     *             schema:
     *               oneOf:
     *                 - type: object
     *                   properties:
     *                     busy:
     *                       type: boolean
     *                       description: Indicates that the processing is already in progress.
     *                 - type: object
     *                   properties:
     *                     added:
     *                       type: integer
     *                       description: Number of newly imported events across the global queue drain.
     *                     merged:
     *                       type: integer
     *                       description: Number of duplicate events merged across the global queue drain.
     *                     rejected:
     *                       type: integer
     *                       description: Number of events that failed validation across the global queue drain.
     *                     pending:
     *                       type: integer
     *                       description: Global inbound event queue size after processing, including unrelated batches.
     *                     pendingBatches:
     *                       type: array
     *                       items:
     *                         type: string
     *                       description: Distinct batch DIDs with pending events, from the same queue snapshot as pending. Present when pending is nonzero; an empty list means only events without batch registration remain. Older servers may omit this field.
     *       500:
     *         description: Internal Server Error.
     *         content:
     *           application/json:
     *             schema:
     *               type: string
     */
    router.post('/events/process', requireAdminKey, async (req, res) => {
        try {
            const response = await gatekeeper.processEvents();
            res.json(response);
        } catch (error: any) {
            res.status(500).send(error.toString());
        }
    });

    return router;
}
