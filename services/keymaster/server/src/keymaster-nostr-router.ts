import express from 'express';
import type { CreateKeymasterRouterOptions } from './keymaster-router-types.js';
import { sendError } from './keymaster-error-status.js';

export function createNostrRouter(options: CreateKeymasterRouterOptions): express.Router {
    const { getKeymaster } = options;
    const router = express.Router();

    /**
     * @swagger
     * /nostr:
     *   post:
     *     summary: Add Nostr keys to the current identity.
     *     requestBody:
     *       required: false
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               id:
     *                 type: string
     *                 description: "Identity name (optional, defaults to current)."
     *     responses:
     *       200:
     *         description: The generated Nostr keys.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 npub:
     *                   type: string
     *                 pubkey:
     *                   type: string
     *       400:
     *         description: Bad request.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 error:
     *                   type: string
     */
    router.post('/nostr', async (req, res) => {
        try {
            const { id } = req.body;
            const nostr = await getKeymaster().addNostr(id);
            res.json(nostr);
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /nostr:
     *   delete:
     *     summary: Remove Nostr keys from the current identity.
     *     requestBody:
     *       required: false
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               id:
     *                 type: string
     *                 description: "Identity name (optional, defaults to current)."
     *     responses:
     *       200:
     *         description: Whether the removal succeeded.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 ok:
     *                   type: boolean
     *       400:
     *         description: Bad request.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 error:
     *                   type: string
     */
    router.delete('/nostr', async (req, res) => {
        try {
            const { id } = req.body;
            const ok = await getKeymaster().removeNostr(id);
            res.json({ ok });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /nostr/import:
     *   post:
     *     summary: Import a Nostr private key (nsec) for the current identity.
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               nsec:
     *                 type: string
     *                 description: Bech32-encoded Nostr private key.
     *               id:
     *                 type: string
     *                 description: "Identity name (optional, defaults to current)."
     *             required:
     *               - nsec
     *     responses:
     *       200:
     *         description: The imported Nostr public keys.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 npub:
     *                   type: string
     *                 pubkey:
     *                   type: string
     *       400:
     *         description: Bad request.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 error:
     *                   type: string
     */
    router.post('/nostr/import', async (req, res) => {
        try {
            const { nsec, id } = req.body;
            const nostr = await getKeymaster().importNostr(nsec, id);
            res.json(nostr);
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /nostr/nsec:
     *   post:
     *     summary: Export the Nostr private key (nsec) for the current identity.
     *     requestBody:
     *       required: false
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               id:
     *                 type: string
     *                 description: "Identity name (optional, defaults to current)."
     *     responses:
     *       200:
     *         description: The bech32-encoded nsec private key.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 nsec:
     *                   type: string
     *       400:
     *         description: Bad request.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 error:
     *                   type: string
     */
    router.post('/nostr/nsec', async (req, res) => {
        try {
            const { id } = req.body;
            const nsec = await getKeymaster().exportNsec(id);
            res.json({ nsec });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @openapi
     * /nostr/nip44/encrypt:
     *   post:
     *     summary: NIP-44 v2 encrypt with an explicit local DID and pinned Nostr public key.
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [did, pubkey, peer, data]
     *             properties:
     *               did: {type: string}
     *               pubkey: {type: string}
     *               peer: {type: string}
     *               data: {type: string}
     *     responses:
     *       200:
     *         description: Operation result
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 result: {type: string}
     *       400:
     *         description: Invalid input or identity
     *       401:
     *         description: Unauthorized
     */
    router.post('/nostr/nip44/encrypt', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try {
            const { did, pubkey, peer, data } = req.body;
            res.json({ result: await getKeymaster().nip44Encrypt(did, pubkey, peer, data) });
        } catch {
            res.status(400).json({ error: 'Invalid NIP-44 request' });
        }
    });

    /**
     * @openapi
     * /nostr/nip44/decrypt:
     *   post:
     *     summary: NIP-44 v2 decrypt with an explicit local DID and pinned Nostr public key.
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [did, pubkey, peer, data]
     *             properties:
     *               did: {type: string}
     *               pubkey: {type: string}
     *               peer: {type: string}
     *               data: {type: string}
     *     responses:
     *       200:
     *         description: Operation result
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 result: {type: string}
     *       400:
     *         description: Invalid input or identity
     *       401:
     *         description: Unauthorized
     */
    router.post('/nostr/nip44/decrypt', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try {
            const { did, pubkey, peer, data } = req.body;
            res.json({ result: await getKeymaster().nip44Decrypt(did, pubkey, peer, data) });
        } catch {
            res.status(400).json({ error: 'Invalid NIP-44 request' });
        }
    });

    /**
     * @swagger
     * /nostr/sign:
     *   post:
     *     summary: Sign a Nostr event with the current identity's key.
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               event:
     *                 type: object
     *                 properties:
     *                   created_at:
     *                     type: integer
     *                   kind:
     *                     type: integer
     *                   tags:
     *                     type: array
     *                     items:
     *                       type: array
     *                       items:
     *                         type: string
     *                   content:
     *                     type: string
     *     responses:
     *       200:
     *         description: The signed Nostr event with id, pubkey, and sig fields.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 id:
     *                   type: string
     *                 pubkey:
     *                   type: string
     *                 created_at:
     *                   type: integer
     *                 kind:
     *                   type: integer
     *                 tags:
     *                   type: array
     *                   items:
     *                     type: array
     *                     items:
     *                       type: string
     *                 content:
     *                   type: string
     *                 sig:
     *                   type: string
     *       400:
     *         description: Bad request.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 error:
     *                   type: string
     */
    router.post('/nostr/sign', async (req, res) => {
        try {
            const { event } = req.body;
            const signed = await getKeymaster().signNostrEvent(event);
            res.json(signed);
        } catch (error: any) {
            sendError(res, error);
        }
    });


    return router;
}
