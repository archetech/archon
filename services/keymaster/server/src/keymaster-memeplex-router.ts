import express from 'express';
import type { CreateKeymasterRouterOptions } from './keymaster-router-types.js';
import { sendError } from './keymaster-error-status.js';

export function createMemeplexRouter(options: CreateKeymasterRouterOptions): express.Router {
    const { getKeymaster } = options;
    const router = express.Router();

    // Express 5 leaves the body undefined on a request without one. Required
    // fields are validated by Keymaster, so a missing one is reported as bad input.
    router.use('/memeplex', (req, _res, next) => {
        req.body ??= {};
        next();
    });

    /**
     * @swagger
     * /memeplex/grant-requests:
     *   post:
     *     summary: Ask for a Memeplex grant as the current identity.
     *     description: >
     *       Creates a grant request, an asset of the current identity on hyperswarm that is valid for an hour, and
     *       returns its DID and the link `archon://auth?grant=<did>` that a wallet opens to create the grant.
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required:
     *               - name
     *             properties:
     *               name:
     *                 type: string
     *                 description: The name of the client, which the wallet shows.
     *               options:
     *                 type: object
     *                 properties:
     *                   identity:
     *                     type: string
     *                     description: >
     *                       The name or DID of the identity in the wallet to act as. Defaults to the current identity,
     *                       and naming one does not change it.
     *                   registries:
     *                     type: array
     *                     items:
     *                       type: string
     *                     description: >
     *                       The registries the client can publish on, each one Memeplex permits. Defaults to those
     *                       of them the node supports.
     *                   actions:
     *                     type: array
     *                     items:
     *                       type: string
     *                     description: The actions asked for, such as `memeplex:post`. Defaults to every core kind.
     *     responses:
     *       200:
     *         description: The request.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 did:
     *                   type: string
     *                 link:
     *                   type: string
     *                 request:
     *                   type: object
     *       400:
     *         description: The name, the registries or the actions are refused.
     */
    router.post('/memeplex/grant-requests', async (req, res) => {
        try {
            const { name, options } = req.body;
            const made = await getKeymaster().memeplexRequestGrant(name, options ?? undefined);
            res.json(made);
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /memeplex/objects:
     *   post:
     *     summary: Publish a Memeplex object.
     *     description: >
     *       Publishes an object under a grant to the current identity, for the grant's user on the grant's registry,
     *       or under the current identity's own key on a registry, with the current identity as the author. A
     *       response that names a `target` and no `targetVersion` is given the target's latest version on the node.
     *       A `body` is stored on the node and the object's `content` refers to it: the Markdown text of a post or
     *       paper, or the JSON document of a feed or collection. A paper's `pdf` and `source`, given as base64, are
     *       stored the same way, with the type their bytes show. Refuses an object that is not valid, a document that
     *       breaks a rule of its kind, a file that is not a PDF or a source, a registry Memeplex does not permit, a grant that is not to the current identity,
     *       is revoked or is not anchored yet, and a kind the grant's scope does not allow.
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required:
     *               - object
     *               - options
     *             properties:
     *               object:
     *                 type: object
     *                 description: The object's fields, with its `kind`.
     *               options:
     *                 type: object
     *                 properties:
     *                   identity:
     *                     type: string
     *                     description: >
     *                       The name or DID of the identity in the wallet to act as. Defaults to the current identity,
     *                       and naming one does not change it.
     *                   grant:
     *                     type: string
     *                     description: The DID or alias of a grant to the current identity.
     *                   registry:
     *                     type: string
     *                     description: A registry Memeplex permits, to publish under the current identity's own key.
     *                   body:
     *                     type: string
     *                     description: The text of a post or a paper, in Markdown, or the JSON document of a feed or a collection.
     *                   pdf:
     *                     type: string
     *                     description: A paper's PDF, as its bytes in base64, stored on the node as its `pdf`.
     *                   source:
     *                     type: string
     *                     description: A paper's source, LaTeX or a gzip archive, as its bytes in base64, stored on the node as its `source`.
     *     responses:
     *       200:
     *         description: The DID of the object.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 did:
     *                   type: string
     *       400:
     *         description: The object, the registry or the grant is refused.
     */
    router.post('/memeplex/objects', async (req, res) => {
        try {
            const { object, options } = req.body;
            const did = await getKeymaster().memeplexPublish(object, options ?? undefined);
            res.json({ did });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /memeplex/objects/{id}:
     *   put:
     *     summary: Edit a Memeplex object the current identity holds.
     *     description: >
     *       Replaces the object with another version of it, under the grant or the key it is held under. Refuses
     *       an object the current identity does not hold, one held under a grant to another client, a change to the
     *       object's `author`, `kind` or `target`, and an object that is not valid.
     *     parameters:
     *       - in: path
     *         name: id
     *         required: true
     *         schema:
     *           type: string
     *         description: The DID or alias of the object.
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required:
     *               - object
     *             properties:
     *               object:
     *                 type: object
     *                 description: The object's fields, with its `kind`.
     *               options:
     *                 type: object
     *                 properties:
     *                   identity:
     *                     type: string
     *                     description: >
     *                       The name or DID of the identity in the wallet to act as. Defaults to the current identity,
     *                       and naming one does not change it.
     *                   body:
     *                     type: string
     *                     description: The text of a post or a paper, in Markdown, or the JSON document of a feed or a collection.
     *                   pdf:
     *                     type: string
     *                     description: A paper's PDF, as its bytes in base64, stored on the node as its `pdf`.
     *                   source:
     *                     type: string
     *                     description: A paper's source, LaTeX or a gzip archive, as its bytes in base64, stored on the node as its `source`.
     *     responses:
     *       200:
     *         description: Whether the node accepted the edit.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 ok:
     *                   type: boolean
     *       400:
     *         description: The object or the edit is refused.
     *   delete:
     *     summary: Withdraw a Memeplex object the current identity holds.
     *     parameters:
     *       - in: path
     *         name: id
     *         required: true
     *         schema:
     *           type: string
     *         description: The DID or alias of the object.
     *       - in: query
     *         name: identity
     *         required: false
     *         schema:
     *           type: string
     *         description: >
     *           The name or DID of the identity in the wallet to act as. Defaults to the current identity, and naming
     *           one does not change it.
     *     responses:
     *       200:
     *         description: Whether the node accepted the withdrawal.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 ok:
     *                   type: boolean
     *       400:
     *         description: The object is not held by the current identity.
     */
    router.put('/memeplex/objects/:id', async (req, res) => {
        try {
            const { object, options } = req.body;
            const ok = await getKeymaster().memeplexEdit(req.params.id, object, options ?? undefined);
            res.json({ ok });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    router.delete('/memeplex/objects/:id', async (req, res) => {
        try {
            const { identity } = req.query;
            // A repeated value is passed on, so that it is refused rather than ignored.
            const ok = await getKeymaster().memeplexWithdraw(req.params.id, identity === undefined ? {} : { identity: identity as string });
            res.json({ ok });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /memeplex/objects/{id}/hand-over:
     *   post:
     *     summary: Hand a Memeplex object the current identity holds to its author or to another client.
     *     description: >
     *       With no grant, the object's author holds it from then on, under their own key. With a grant, the grant's
     *       client holds it under that grant, which has to be from the object's author, on the object's registry,
     *       not revoked and anchored.
     *     parameters:
     *       - in: path
     *         name: id
     *         required: true
     *         schema:
     *           type: string
     *         description: The DID or alias of the object.
     *     requestBody:
     *       required: false
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               grant:
     *                 type: string
     *                 description: The DID or alias of the grant whose client is to hold the object.
     *               identity:
     *                 type: string
     *                 description: >
     *                   The name or DID of the identity in the wallet to act as. Defaults to the current identity, and
     *                   naming one does not change it.
     *     responses:
     *       200:
     *         description: Whether the node accepted the handover.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 ok:
     *                   type: boolean
     *       400:
     *         description: The object or the grant is refused.
     */
    router.post('/memeplex/objects/:id/hand-over', async (req, res) => {
        try {
            const { grant, identity } = req.body;
            const ok = await getKeymaster().memeplexHandOver(req.params.id, grant, identity === undefined || identity === null ? {} : { identity });
            res.json({ ok });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /memeplex/objects/{id}/continue:
     *   post:
     *     summary: Continue a Memeplex publication from a client that does not hold it.
     *     description: >
     *       Creates an object that continues the object at one of its versions, by default its latest that is not a
     *       deletion, with that version's fields, `continues` and `continuesVersion`, and the changes given. With a
     *       grant, it is published for the grant's user under the grant; without one, under the current identity's
     *       own key, as the author. It is created on the object's registry. Refuses a version that is a deletion or
     *       not a valid object, a change to the object's `author`, `kind` or `target`, an object whose author is
     *       not the current identity (without a grant) or not the grant's user, and a grant that is not to the
     *       current identity, is revoked, is not anchored, is on another registry or does not allow the kind.
     *       It continues the object it is given and does not check that it is the head of its publication; a
     *       continuation of another object does not count. The status of any object of a publication reports its
     *       `head`.
     *     parameters:
     *       - in: path
     *         name: id
     *         required: true
     *         schema:
     *           type: string
     *         description: The DID or alias of the object to continue.
     *     requestBody:
     *       required: false
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               options:
     *                 type: object
     *                 properties:
     *                   identity:
     *                     type: string
     *                     description: >
     *                       The name or DID of the identity in the wallet to act as. Defaults to the current identity,
     *                       and naming one does not change it.
     *                   grant:
     *                     type: string
     *                     description: The DID or alias of a grant to the current identity from the object's author.
     *                   versionId:
     *                     type: string
     *                     description: The version to continue. Defaults to the latest that is not a deletion.
     *                   changes:
     *                     type: object
     *                     description: Fields that differ from the version continued; a field given as null is removed.
     *                   body:
     *                     type: string
     *                     description: The text of a post or a paper, in Markdown, or the JSON document of a feed or a collection, stored on the node as its `content`.
     *                   pdf:
     *                     type: string
     *                     description: A paper's PDF, as its bytes in base64, stored on the node as its `pdf`.
     *                   source:
     *                     type: string
     *                     description: A paper's source, LaTeX or a gzip archive, as its bytes in base64, stored on the node as its `source`.
     *     responses:
     *       200:
     *         description: The DID of the continuation.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 did:
     *                   type: string
     *       400:
     *         description: The object, the version, the changes or the grant is refused.
     */
    router.post('/memeplex/objects/:id/continue', async (req, res) => {
        try {
            const { options } = req.body;
            const did = await getKeymaster().memeplexContinue(req.params.id, options ?? undefined);
            res.json({ did });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /memeplex/objects/{id}/status:
     *   get:
     *     summary: What the node's Memeplex indexer reports for an object.
     *     description: >
     *       Asks the indexer, through the node's Drawbridge, whether the object is pending, published or withdrawn,
     *       and why a version of it is not attributed. For an object that is part of a chain, `did` is the
     *       publication's first object, `chain` its objects and `head` the last of them, the one to continue.
     *       `publication` is null when the indexer has no attributed publication of the object. For an object that
     *       continues another and is not part of its publication, it is `{ state: "none", did, continuation }`, with
     *       the indexer's reason.
     *     parameters:
     *       - in: path
     *         name: id
     *         required: true
     *         schema:
     *           type: string
     *         description: The DID or alias of the object.
     *     responses:
     *       200:
     *         description: The indexer's answer.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 publication:
     *                   type: object
     *                   nullable: true
     *       400:
     *         description: The indexer answered with an error.
     *       503:
     *         description: The node runs no Memeplex indexer, its Gatekeeper connection is not Drawbridge, or the indexer did not answer.
     */
    router.get('/memeplex/objects/:id/status', async (req, res) => {
        try {
            const publication = await getKeymaster().memeplexStatus(req.params.id);
            res.json({ publication });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    return router;
}
