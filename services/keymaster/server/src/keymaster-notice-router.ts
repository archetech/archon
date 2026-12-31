import express from 'express';
import type { CreateKeymasterRouterOptions } from './keymaster-router-types.js';
import { sendError } from './keymaster-error-status.js';

export function createNoticeRouter(options: CreateKeymasterRouterOptions): express.Router {
    const { getKeymaster } = options;
    const router = express.Router();

    /**
     * @swagger
     * /notices:
     *   post:
     *     summary: Create a new notice asset.
     *     description: Creates a new notice asset (e.g., for Dmail delivery) and returns its DID.
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               message:
     *                 type: object
     *                 description: The NoticeMessage object to create.
     *                 example:
     *                   to: ["did:cid:abc123", "did:cid:def456"]
     *                   dids: ["did:cid:dmail1", "did:cid:dmail2"]
     *               options:
     *                 type: object
     *                 description: Additional creation options (e.g., registry, validUntil).
     *     responses:
     *       200:
     *         description: The DID of the newly created notice.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 did:
     *                   type: string
     *                   description: The DID representing the new notice.
     *       500:
     *         description: Internal server error.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 error:
     *                   type: string
     */
    router.post('/notices', async (req, res) => {
        try {
            const { message, options } = req.body;
            const did = await getKeymaster().createNotice(message, options);
            res.json({ did });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /notices/{id}:
     *   put:
     *     summary: Update an existing notice asset.
     *     description: Updates the NoticeMessage data for the specified notice DID.
     *     parameters:
     *       - in: path
     *         name: id
     *         required: true
     *         schema:
     *           type: string
     *         description: The DID of the notice to update.
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               message:
     *                 type: object
     *                 description: The updated NoticeMessage object.
     *                 example:
     *                   to: ["did:cid:abc123", "did:cid:def456"]
     *                   dids: ["did:cid:dmail1", "did:cid:dmail2"]
     *     responses:
     *       200:
     *         description: Indicates whether the update was successful.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 ok:
     *                   type: boolean
     *       500:
     *         description: Internal server error.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 error:
     *                   type: string
     */
    router.put('/notices/:id', async (req, res) => {
        try {
            const { message } = req.body;
            const ok = await getKeymaster().updateNotice(req.params.id, message);
            res.json({ ok });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /notices/refresh:
     *   post:
     *     summary: Refresh all notices.
     *     description: >
     *       Finds the notices sent to the current identity, or to the identity named, imports the ones not imported
     *       yet, and removes those that no longer resolve.
     *     requestBody:
     *       required: false
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               identity:
     *                 type: string
     *                 description: >
     *                   The name or DID of the identity in the wallet to act as. Defaults to the current identity, and naming
     *                   one does not change it.
     *     responses:
     *       200:
     *         description: Indicates whether the refresh operation was successful.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 ok:
     *                   type: boolean
     *                   description: true if the refresh was successful, otherwise false.
     *       500:
     *         description: Internal server error.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 error:
     *                   type: string
     */
    router.post('/notices/refresh', async (req, res) => {
        try {
            const identity = req.body?.identity;
            const ok = await getKeymaster().refreshNotices(identity === undefined ? {} : { identity });
            res.json({ ok });
        } catch (error: any) {
            sendError(res, error);
        }
    });


    return router;
}
