import express from 'express';
import type { CreateKeymasterRouterOptions } from './keymaster-router-types.js';
import { sendError } from './keymaster-error-status.js';

export function createCoreRouter(options: CreateKeymasterRouterOptions): express.Router {
    const { getKeymaster } = options;
    const router = express.Router();

    /**
     * @swagger
     * /registries:
     *   get:
     *     summary: List the available registries.
     *     responses:
     *       200:
     *         description: A list of available registry names.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 registries:
     *                   type: array
     *                   items:
     *                     type: string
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
    router.get('/registries', async (req, res) => {
        try {
            const registries = await getKeymaster().listRegistries();
            res.json({ registries });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /capabilities:
     *   get:
     *     summary: Report which optional services the node offers.
     *     description: >
     *       Reads the node's capability manifest. `capabilities` is null when the
     *       node serves no manifest (an older node, or a bare gatekeeper), which
     *       callers should treat as unknown rather than unsupported.
     *     responses:
     *       200:
     *         description: The node's capability manifest, or null if it serves none.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 capabilities:
     *                   type: object
     *                   nullable: true
     *                   additionalProperties:
     *                     type: boolean
     *                   properties:
     *                     didcomm:
     *                       type: boolean
     *                     lightning:
     *                       type: boolean
     *                     names:
     *                       type: boolean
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
    router.get('/capabilities', async (req, res) => {
        try {
            const capabilities = await getKeymaster().getNodeCapabilities();
            res.json({ capabilities });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /wallet:
     *   get:
     *     summary: Retrieve the current wallet.
     *     responses:
     *       200:
     *         description: The wallet object.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 wallet:
     *                   type: object
     *                   properties:
     *                     seed:
     *                       type: object
     *                       properties:
     *                         mnemonic:
     *                           type: string
     *                         hdkey:
     *                           type: object
     *                           properties:
     *                             xpriv:
     *                               type: string
     *                             xpub:
     *                               type: string
     *                     counter:
     *                       type: integer
     *                     ids:
     *                       type: object
     *                       additionalProperties:
     *                         type: object
     *                         properties:
     *                           did:
     *                             type: string
     *                           account:
     *                             type: integer
     *                           index:
     *                             type: integer
     *                           owned:
     *                             type: array
     *                             items:
     *                               type: string
     *                     current:
     *                       type: string
     *                     names:
     *                       type: object
     *                       additionalProperties:
     *                         type: string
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
    router.get('/wallet', async (req, res) => {
        try {
            const wallet = await getKeymaster().loadWallet();
            res.json({ wallet });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /wallet:
     *   put:
     *     summary: Save the wallet.
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               wallet:
     *                 type: object
     *                 properties:
     *                   seed:
     *                     type: object
     *                     properties:
     *                       mnemonic:
     *                         type: string
     *                       hdkey:
     *                         type: object
     *                         properties:
     *                           xpriv:
     *                             type: string
     *                           xpub:
     *                             type: string
     *                   counter:
     *                     type: integer
     *                   ids:
     *                     type: object
     *                     additionalProperties:
     *                       type: object
     *                       properties:
     *                         did:
     *                           type: string
     *                         account:
     *                           type: integer
     *                         index:
     *                           type: integer
     *                         owned:
     *                           type: array
     *                           items:
     *                             type: string
     *                   current:
     *                     type: string
     *                   names:
     *                     type: object
     *                     additionalProperties:
     *                       type: string
     *             required:
     *               - wallet
     *     responses:
     *       200:
     *         description: Indicates whether the wallet was saved successfully.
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
    router.put('/wallet', async (req, res) => {
        try {
            const { wallet } = req.body;
            const ok = await getKeymaster().saveWallet(wallet);
            res.json({ ok });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /wallet/new:
     *   post:
     *     summary: Create a new wallet.
     *     requestBody:
     *       required: false
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               mnemonic:
     *                 type: string
     *                 description: "12 words separated by a space (optional)."
     *               overwrite:
     *                 type: boolean
     *                 description: "Whether to overwrite the existing wallet."
     *                 default: false
     *     responses:
     *       200:
     *         description: The newly created wallet object.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 wallet:
     *                   type: object
     *                   properties:
     *                     seed:
     *                       type: object
     *                       properties:
     *                         mnemonic:
     *                           type: string
     *                         hdkey:
     *                           type: object
     *                           properties:
     *                             xpriv:
     *                               type: string
     *                             xpub:
     *                               type: string
     *                     counter:
     *                       type: integer
     *                     ids:
     *                       type: object
     *                       additionalProperties:
     *                         type: object
     *                         properties:
     *                           did:
     *                             type: string
     *                           account:
     *                             type: integer
     *                           index:
     *                             type: integer
     *                           owned:
     *                             type: array
     *                             items:
     *                               type: string
     *                     current:
     *                       type: string
     *                     names:
     *                       type: object
     *                       additionalProperties:
     *                         type: string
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
    router.post('/wallet/new', async (req, res) => {
        try {
            const { mnemonic, overwrite } = req.body;
            const wallet = await getKeymaster().newWallet(mnemonic, overwrite);
            res.json({ wallet });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /wallet/backup:
     *   post:
     *     summary: Create a backup of the current wallet.
     *     responses:
     *       200:
     *         description: The DID of the wallet backup.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 ok:
     *                   type: string
     *                   description: The DID associated with the wallet backup.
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
    router.post('/wallet/backup', async (req, res) => {
        try {
            const ok = await getKeymaster().backupWallet();
            res.json({ ok });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /wallet/recover:
     *   post:
     *     summary: Recover the wallet from an existing backup.
     *     responses:
     *       200:
     *         description: The recovered wallet object.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 wallet:
     *                   type: object
     *                   properties:
     *                     seed:
     *                       type: object
     *                       properties:
     *                         mnemonic:
     *                           type: string
     *                         hdkey:
     *                           type: object
     *                           properties:
     *                             xpriv:
     *                               type: string
     *                             xpub:
     *                               type: string
     *                     counter:
     *                       type: integer
     *                     ids:
     *                       type: object
     *                       additionalProperties:
     *                         type: object
     *                         properties:
     *                           did:
     *                             type: string
     *                           account:
     *                             type: integer
     *                           index:
     *                             type: integer
     *                           owned:
     *                             type: array
     *                             items:
     *                               type: string
     *                     current:
     *                       type: string
     *                     names:
     *                       type: object
     *                       additionalProperties:
     *                         type: string
     *                     ownedIncomplete:
     *                       type: array
     *                       items:
     *                         type: string
     *                 ownedIncomplete:
     *                   type: array
     *                   items:
     *                     type: string
     *                   description: DIDs of the wallet's identities whose owned assets may be incomplete, because the controller index could not be read. fix-wallet finishes rebuilding them.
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
    router.post('/wallet/recover', async (req, res) => {
        try {
            const wallet = await getKeymaster().recoverWallet();
            res.json({ wallet, ownedIncomplete: wallet.ownedIncomplete ?? [] });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /wallet/check:
     *   post:
     *     summary: Check that the wallet's DIDs resolve.
     *     description: Resolves every identity, owned DID, held DID and alias in the wallet, and counts those that resolve as deactivated apart from those that do not resolve. Reads the controller index for each identity and counts the assets it lists that the identity's owned list lacks. A DID that does not resolve may only be unknown to the Gatekeeper for now, for example while it is unreachable or has not synced.
     *     responses:
     *       200:
     *         description: The check result object.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 check:
     *                   type: object
     *                   properties:
     *                     checked:
     *                       type: integer
     *                       description: Number of DIDs checked.
     *                     unresolved:
     *                       type: integer
     *                       description: Number of DIDs that did not resolve. The fix keeps them.
     *                     deleted:
     *                       type: integer
     *                       description: Number of DIDs that resolve as deactivated. The fix removes them.
     *                     ownedElsewhere:
     *                       type: integer
     *                       description: Number of owned DIDs that resolve as controlled by another DID. The fix removes them.
     *                     ownedMissing:
     *                       type: integer
     *                       description: Number of assets the Gatekeeper's controller index lists for an identity that its owned list lacks and that are not waiting to be deleted. The fix adds them.
     *                     ownedUnchecked:
     *                       type: array
     *                       items:
     *                         type: string
     *                       description: DIDs of identities whose controller index could not be read, so ownedMissing does not count their missing assets.
     *                     ownedIncomplete:
     *                       type: array
     *                       items:
     *                         type: string
     *                       description: DIDs of identities whose owned assets may be incomplete, because recovery could not read the controller index.
     *                     ownedStoreIncomplete:
     *                       type: boolean
     *                       description: True while the owned store is being rebuilt, or could not read every identity's controller index. The fix completes it.
     *                     ownedMigrationError:
     *                       type: string
     *                       description: Why the last move of the owned lists into the owned store failed. Present only after a failure; the next load tries again.
     *                     backupSize:
     *                       type: integer
     *                       description: The size of the operation a wallet backup would make, in bytes.
     *                     backupLimit:
     *                       type: integer
     *                       description: The largest a backup operation may be, in bytes.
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
    router.post('/wallet/check', async (req, res) => {
        try {
            const check = await getKeymaster().checkWallet();
            res.json({ check });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /wallet/fix:
     *   post:
     *     summary: Fix the wallet by removing entries whose DIDs resolve as deactivated, and adding owned assets from the controller index.
     *     description: Removes identities, owned DIDs, held DIDs and aliases whose DIDs resolve as deactivated, and owned DIDs now controlled by another DID. Reads the controller index once for each identity and adds the assets it lists that are missing from the owned list, except those whose deletion waits to be anchored. Entries whose DIDs do not resolve are kept and counted, because the Gatekeeper may be unreachable or not yet synced. An identity that holds Cashu state or Lightning keys is kept even when deactivated, and named in idsKept.
     *     responses:
     *       200:
     *         description: The fix result object.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 fix:
     *                   type: object
     *                   properties:
     *                     idsRemoved:
     *                       type: integer
     *                     ownedRemoved:
     *                       type: integer
     *                     heldRemoved:
     *                       type: integer
     *                     aliasesRemoved:
     *                       type: integer
     *                     idsUnresolved:
     *                       type: integer
     *                       description: Identities kept because their DIDs did not resolve.
     *                     ownedUnresolved:
     *                       type: integer
     *                       description: Owned DIDs kept because they did not resolve.
     *                     heldUnresolved:
     *                       type: integer
     *                       description: Held DIDs kept because they did not resolve.
     *                     aliasesUnresolved:
     *                       type: integer
     *                       description: Aliases kept because their DIDs did not resolve.
     *                     idsKept:
     *                       type: array
     *                       items:
     *                         type: string
     *                       description: Deactivated identities kept because they hold Cashu state or Lightning keys.
     *                     ownedElsewhere:
     *                       type: integer
     *                       description: Owned DIDs removed because they are now controlled by another DID, also counted in ownedRemoved.
     *                     ownedAdded:
     *                       type: integer
     *                       description: Assets the controller index lists that were added to the owned lists.
     *                     ownedIncomplete:
     *                       type: array
     *                       items:
     *                         type: string
     *                       description: DIDs of identities whose controller index could not be read, so their owned assets may be incomplete.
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
    router.post('/wallet/fix', async (req, res) => {
        try {
            const fix = await getKeymaster().fixWallet();
            res.json({ fix });
        } catch (error: any) {
            sendError(res, error);
        }
    });


    /**
     * @swagger
     * /wallet/mnemonic:
     *   get:
     *     summary: Decrypt and retrieve the wallet's mnemonic phrase.
     *     responses:
     *       200:
     *         description: The mnemonic phrase.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 mnemonic:
     *                   type: string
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
    router.get('/wallet/mnemonic', async (req, res) => {
        try {
            const mnemonic = await getKeymaster().decryptMnemonic();
            res.json({ mnemonic });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /wallet/passphrase:
     *   post:
     *     summary: Change the wallet passphrase.
     *     description: >
     *       Re-encrypts the wallet mnemonic with a new passphrase.
     *       All DIDs and derived identities are preserved.
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               passphrase:
     *                 type: string
     *                 description: The new passphrase.
     *             required:
     *               - passphrase
     *     responses:
     *       200:
     *         description: Passphrase changed successfully.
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
    router.post('/wallet/passphrase', async (req, res) => {
        try {
            const { passphrase } = req.body;
            const ok = await getKeymaster().changePassphrase(passphrase);
            res.json({ ok });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    /**
     * @swagger
     * /export/wallet/encrypted:
     *   get:
     *     summary: Export the wallet in encrypted form.
     *     description: >
     *       Returns the wallet in its encrypted format, which includes the encrypted mnemonic
     *       and encrypted wallet data. This format is secure for storage or backup purposes.
     *     responses:
     *       200:
     *         description: The encrypted wallet object.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 wallet:
     *                   type: object
     *                   properties:
     *                     version:
     *                       type: integer
     *                       description: The wallet format version.
     *                     seed:
     *                       type: object
     *                       properties:
     *                         mnemonicEnc:
     *                           type: object
     *                           properties:
     *                             salt:
     *                               type: string
     *                               description: Base64-encoded salt used for key derivation.
     *                             iv:
     *                               type: string
     *                               description: Base64-encoded initialization vector for AES-GCM encryption.
     *                             data:
     *                               type: string
     *                               description: Base64-encoded encrypted mnemonic.
     *                     enc:
     *                       type: string
     *                       description: Encrypted wallet data (IDs, names, etc.).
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
    router.get('/export/wallet/encrypted', async (req, res) => {
        try {
            const wallet = await getKeymaster().exportEncryptedWallet();
            res.json({ wallet });
        } catch (error: any) {
            sendError(res, error);
        }
    });

    return router;
}
