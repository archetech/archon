import express from 'express';
import type { CreateKeymasterRouterOptions } from './keymaster-router-types.js';
import { sendError } from './keymaster-error-status.js';
import { secretMatches } from './keymaster-admin.js';

export function createPublicRouter(options: CreateKeymasterRouterOptions): express.Router {
    const { config, isReady, getServiceVersion, serviceCommit } = options;
    const router = express.Router();

    /**
     * @swagger
     * /ready:
     *   get:
     *     summary: Check if the Keymaster service is ready.
     *     description: Returns a JSON object indicating the readiness status of the Keymaster service.
     *     responses:
     *       200:
     *         description: Keymaster service readiness status.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 ready:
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
    router.get('/ready', async (req, res) => {
        try {
            res.json({ ready: isReady() });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /api/v1/version:
     *   get:
     *     summary: Retrieve the API version
     *     responses:
     *       200:
     *         description: The API version and commit hash.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 version:
     *                   type: string
     *                 commit:
     *                   type: string
     */
    router.get('/version', (_req, res) => {
        res.json({ version: getServiceVersion(), commit: serviceCommit });
    });

    /**
     * @swagger
     * /login:
     *   post:
     *     summary: Authenticate to retrieve the admin API key.
     *     description: Returns the configured admin API key when the supplied passphrase matches ARCHON_PASSPHRASE (or ARCHON_ENCRYPTED_PASSPHRASE, its older name). The server refuses to start when neither is set, so there is no unauthenticated path to the key.
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               passphrase:
     *                 type: string
     *                 description: Keymaster passphrase configured for API login.
     *     responses:
     *       200:
     *         description: Admin API key response.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 adminApiKey:
     *                   type: string
     *       401:
     *         description: Incorrect passphrase.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 error:
     *                   type: string
     *       403:
     *         description: No passphrase configured. Unreachable through the normal entry point, which refuses to start without one.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 error:
     *                   type: string
     */
    router.post('/login', async (req, res) => {
        const { passphrase } = req.body;

        // Fail closed. The entry point refuses to start without a passphrase,
        // so reaching this branch means the app was
        // constructed programmatically without one -- never a reason to hand the
        // admin key to an unauthenticated caller.
        if (!config.keymasterPassphrase) {
            res.status(403).json({ error: 'Passphrase not configured' });
            return;
        }

        if (!secretMatches(passphrase, config.keymasterPassphrase)) {
            res.status(401).json({ error: 'Incorrect passphrase' });
            return;
        }

        res.json({ adminApiKey: config.adminApiKey || '' });
    });

    return router;
}
