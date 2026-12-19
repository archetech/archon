import express from 'express';
import { ContentTooLargeError } from '@didcid/common/errors';
import { servedType, STORED_BYTES_HEADERS } from '@didcid/common/utils';
import type { CreateV1RouterOptions } from './v1-router-types.js';

// A size as the limits are written: a number of bytes, or of `kb` or `mb`, in
// either case. It is read as the Rust port reads one.
export function sizeOf(size: string): number {
    const found = /^\s*([0-9]+)\s*(mb|kb|b)?\s*$/i.exec(size);

    if (!found) {
        throw new Error(`invalid size \`${size}\``);
    }

    return Number(found[1]) * ({ mb: 1024 * 1024, kb: 1024, b: 1 }[(found[2] ?? 'b').toLowerCase()] ?? 1);
}

// The bytes a `Range` header asks for, from `start` to `end` inclusive.
export type ByteRange = { start: number; end: number } | 'unsatisfiable';

// Reads a `Range` header against a file of `size` bytes (RFC 9110, section
// 14). Only a single range of bytes is served: a header that is malformed,
// names another unit or asks for several ranges is ignored, which RFC 9110
// allows, and the whole file is sent. A position of more than 15 digits is
// taken as malformed, as the read limit is, so that both ports compare the
// same integers. Only spaces and tabs around the value are skipped, as HTTP
// allows; any other character makes the header malformed. The Rust port reads the header by the same rules
// (`byte_range` in `api.rs`).
export function byteRange(header: string | undefined, size: number): ByteRange | undefined {
    if (header === undefined) {
        return undefined;
    }

    const found = /^bytes=([0-9]{0,15})-([0-9]{0,15})$/i.exec(header.replace(/^[ \t]+|[ \t]+$/g, ''));

    if (!found || (found[1] === '' && found[2] === '')) {
        return undefined;
    }

    const last = found[2] === '' ? undefined : Number(found[2]);

    if (found[1] === '') {
        // A suffix: the last `last` bytes, or the whole file if it is shorter.
        if (last === 0 || size === 0) {
            return 'unsatisfiable';
        }

        return { start: Math.max(0, size - last!), end: size - 1 };
    }

    const first = Number(found[1]);

    if (last !== undefined && last < first) {
        return undefined;
    }
    if (first >= size) {
        return 'unsatisfiable';
    }

    return { start: first, end: Math.min(last ?? size - 1, size - 1) };
}

// How long a stream read of a CID whose size could not be found waits for its
// first bytes. The size lookup fails for a CID the node cannot find, and IPFS
// would otherwise keep searching for it for as long as the request is open.
export const STREAM_START_MS = 10_000;

export function createIpfsRouter(options: CreateV1RouterOptions): express.Router {
    const { gatekeeper, config } = options;
    const router = express.Router();

    // The most bytes of a CID's content this node reads for one request. What
    // a CID names may be any size and is whatever whoever made it chose, so a
    // read is bounded as an upload is. A caller may ask for less with `limit`,
    // and never for more.
    const downloadLimit = sizeOf(config.downloadLimit ?? '10mb');

    // The limit for a request, or nothing where it asks for one that is none.
    const limitOf = (req: express.Request): number | undefined => {
        const asked = req.query.limit;

        if (asked === undefined) {
            return downloadLimit;
        }

        return typeof asked === 'string' && /^[0-9]{1,15}$/.test(asked) ? Math.min(Number(asked), downloadLimit) : undefined;
    };

    // Answers a read that failed. Content past the limit is told apart from
    // content the node does not have, so that a caller can tell them apart.
    const failed = (res: express.Response, error: unknown): void => {
        if (error instanceof ContentTooLargeError) {
            res.status(413).json({ error: ContentTooLargeError.type, limit: error.limit });
            return;
        }
        res.status(500).send(String(error));
    };

    // Every answer of a route that reads stored bytes, errors included, has
    // the headers that keep a browser from treating it as a page of this
    // origin (`STORED_BYTES_HEADERS`).
    const stored = <P>(_req: express.Request<P>, res: express.Response, next: express.NextFunction): void => {
        res.set(STORED_BYTES_HEADERS);
        next();
    };

    /**
     * @swagger
     * /api/v1/ipfs/json:
     *   post:
     *     summary: Adds a JSON object to the IPFS
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *       description: The JSON object to store in IPFS
     *
     *     responses:
     *       200:
     *         description: >
     *           A CID (Content Identifier) for the added JSON object in standard CID v1 base32 format
     *         content:
     *           text/plain:
     *             schema:
     *               type: string
     *               example: z3v8AuahvBGDMXvCTWedYbxnH6C9ZrsEtEJAvip2XPzcZb8yo6A
     *
     *       500:
     *         description: Internal Server Error.
     *         content:
     *           application/json:
     *             schema:
     *               type: string
     */
    router.post('/ipfs/json', async (req, res) => {
        try {
            const response = await gatekeeper.addJSON(req.body);
            res.send(response);
        } catch (error: any) {
            res.status(500).send(error.toString());
        }
    });
    
    /**
     * @swagger
     * /api/v1/ipfs/json/{cid}:
     *   get:
     *     summary: Retrieve a JSON object from the IPFS
     *     description: >
     *       Every answer has `X-Content-Type-Options: nosniff` and
     *       `Content-Security-Policy: sandbox; default-src 'none'`.
     *     parameters:
     *       - in: path
     *         name: cid
     *         required: true
     *         schema:
     *           type: string
     *         description: The CID (Content Identifier) of the JSON object to retrieve
     *     responses:
     *       200:
     *         description: Successfully retrieved the JSON object
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *       404:
     *         description: JSON object not found
     *         content:
     *           application/json:
     *             schema:
     *               type: string
     *               example: "Not Found"
     *       500:
     *         description: Internal Server Error
     *         content:
     *           application/json:
     *             schema:
     *               type: string
     */
    router.get('/ipfs/json/:cid', stored, async (req, res) => {
        try {
            const response = await gatekeeper.getJSON(req.params.cid);
            res.json(response);
        } catch (error: any) {
            res.status(500).send(error.toString());
        }
    });
    
    /**
     * @swagger
     * /api/v1/ipfs/text:
     *   post:
     *     summary: Adds text to the IPFS
     *     requestBody:
     *       required: true
     *       content:
     *         text/plain:
     *           schema:
     *             type: string
     *       description: The text to store in IPFS
     *
     *     responses:
     *       200:
     *         description: >
     *           A CID (Content Identifier) for the added text in standard CID v1 base32 format
     *         content:
     *           text/plain:
     *             schema:
     *               type: string
     *               example: zb2rhoVn27TzH1yQD1Bux7XKxaUBp3Rwzvd8Re9Shp4bEGokf
     *
     *       500:
     *         description: Internal Server Error.
     *         content:
     *           application/json:
     *             schema:
     *               type: string
     */
    router.post('/ipfs/text', express.text({ type: 'text/plain', limit: config.uploadLimit }), async (req, res) => {
        try {
            const response = await gatekeeper.addText(req.body);
            res.send(response);
        } catch (error: any) {
            res.status(500).send(error.toString());
        }
    });
    
    /**
     * @swagger
     * /api/v1/ipfs/text/{cid}:
     *   get:
     *     summary: Retrieve text from the IPFS
     *     description: >
     *       Every answer has `X-Content-Type-Options: nosniff` and
     *       `Content-Security-Policy: sandbox; default-src 'none'`.
     *     parameters:
     *       - in: path
     *         name: cid
     *         required: true
     *         schema:
     *           type: string
     *         description: The CID (Content Identifier) of the text to retrieve
     *       - in: query
     *         name: limit
     *         required: false
     *         schema:
     *           type: integer
     *           minimum: 0
     *         description: >
     *           The most bytes to read. The node reads no more than its own limit
     *           (ARCHON_GATEKEEPER_DOWNLOAD_LIMIT), and a caller may ask for less.
     *     responses:
     *       413:
     *         description: The content is larger than the limit, and is not read past it.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 error:
     *                   type: string
     *                   example: Content too large
     *                 limit:
     *                   type: integer
     *       400:
     *         description: The limit is not a number of bytes.
     *       200:
     *         description: Successfully retrieved the text
     *         content:
     *           text/plain:
     *             schema:
     *               type: string
     *       404:
     *         description: Text not found
     *         content:
     *           application/json:
     *             schema:
     *               type: string
     *               example: "Not Found"
     *       500:
     *         description: Internal Server Error
     *         content:
     *           application/json:
     *             schema:
     *               type: string
     */
    router.get('/ipfs/text/:cid', stored, async (req, res) => {
        const limit = limitOf(req);

        if (limit === undefined) {
            res.status(400).json({ error: 'limit is a number of bytes' });
            return;
        }
        try {
            const response = await gatekeeper.getText(req.params.cid, limit);
            res.type('text/plain');
            res.send(response);
        } catch (error: any) {
            failed(res, error);
        }
    });
    
    /**
     * @swagger
     * /api/v1/ipfs/data:
     *   post:
     *     summary: Adds an octet-stream to the IPFS
     *     requestBody:
     *       required: true
     *       content:
     *         application/octet-stream:
     *           schema:
     *             type: string
     *             format: binary
     *       description: The data to store in IPFS
     *
     *     responses:
     *       200:
     *         description: >
     *           A CID (Content Identifier) for the added data in standard CID v1 base32 format
     *         content:
     *           text/plain:
     *             schema:
     *               type: string
     *               example: zdj7WnZAJEYaTTvvDRXCfDpN8raDkX63VrrZBTpV5fw4cVciw
     *
     *       500:
     *         description: Internal Server Error.
     *         content:
     *           application/json:
     *             schema:
     *               type: string
     */
    router.post('/ipfs/data', express.raw({ type: 'application/octet-stream', limit: config.uploadLimit }), async (req, res) => {
        try {
            const data = req.body;
            const response = await gatekeeper.addData(data);
            res.send(response);
        } catch (error: any) {
            res.status(500).send(error.toString());
        }
    });
    
    /**
     * @swagger
     * /api/v1/ipfs/data/{cid}:
     *   get:
     *     summary: Retrieve data from the IPFS
     *     description: >
     *       Every answer has `X-Content-Type-Options: nosniff` and
     *       `Content-Security-Policy: sandbox; default-src 'none'`.
     *     parameters:
     *       - in: path
     *         name: cid
     *         required: true
     *         schema:
     *           type: string
     *         description: The CID (Content Identifier) of the data to retrieve
     *       - in: query
     *         name: limit
     *         required: false
     *         schema:
     *           type: integer
     *           minimum: 0
     *         description: >
     *           The most bytes to read. The node reads no more than its own limit
     *           (ARCHON_GATEKEEPER_DOWNLOAD_LIMIT), and a caller may ask for less.
     *     responses:
     *       413:
     *         description: The content is larger than the limit, and is not read past it.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 error:
     *                   type: string
     *                   example: Content too large
     *                 limit:
     *                   type: integer
     *       400:
     *         description: The limit is not a number of bytes.
     *       200:
     *         description: Successfully retrieved the data
     *         content:
     *           application/octet-stream:
     *             schema:
     *               type: string
     *               format: binary
     *       404:
     *         description: Data not found
     *         content:
     *           application/json:
     *             schema:
     *               type: string
     *               example: "Not Found"
     *       500:
     *         description: Internal Server Error
     *         content:
     *           application/json:
     *             schema:
     *               type: string
     */
    router.get('/ipfs/data/:cid', stored, async (req, res) => {
        const limit = limitOf(req);

        if (limit === undefined) {
            res.status(400).json({ error: 'limit is a number of bytes' });
            return;
        }
        try {
            const response = await gatekeeper.getData(req.params.cid, limit);
            res.set('Content-Type', 'application/octet-stream');
            res.send(response);
        } catch (error: any) {
            failed(res, error);
        }
    });
    
    /**
     * @swagger
     * /api/v1/ipfs/stream:
     *   post:
     *     summary: Add streamed binary data to IPFS
     *     requestBody:
     *       required: true
     *       content:
     *         application/octet-stream:
     *           schema:
     *             type: string
     *             format: binary
     *       description: A streaming request body to store in IPFS.
     *     responses:
     *       200:
     *         description: A CID for the added streamed data.
     *         content:
     *           text/plain:
     *             schema:
     *               type: string
     *       500:
     *         description: Internal Server Error.
     *         content:
     *           application/json:
     *             schema:
     *               type: string
     */
    router.post('/ipfs/stream', async (req, res) => {
        try {
            const cid = await gatekeeper.addDataStream(req);
            res.send(cid);
        } catch (error: any) {
            res.status(500).send(error.toString());
        }
    });
    
    /**
     * @swagger
     * /api/v1/ipfs/stream/{cid}:
     *   get:
     *     summary: Retrieve streamed data from IPFS
     *     parameters:
     *       - in: path
     *         name: cid
     *         required: true
     *         schema:
     *           type: string
     *         description: The CID of the streamed data to retrieve.
     *       - in: query
     *         name: type
     *         required: false
     *         schema:
     *           type: string
     *           default: application/octet-stream
     *         description: >
     *           The response's Content-Type. It is sent, in lower case, only when it
     *           is exactly one of application/octet-stream, application/pdf,
     *           application/json, text/plain, image/png, image/jpeg, image/gif,
     *           image/webp, image/avif, audio/mpeg, audio/mp4, audio/aac, audio/ogg,
     *           audio/opus, audio/webm, audio/wav, video/mp4 or video/webm, with no
     *           parameters; any other type, such as text/html or image/svg+xml, is
     *           sent as application/octet-stream. Every answer has
     *           `X-Content-Type-Options: nosniff` and
     *           `Content-Security-Policy: sandbox; default-src 'none'`.
     *       - in: query
     *         name: filename
     *         required: false
     *         schema:
     *           type: string
     *         description: Optional download filename for the Content-Disposition header.
     *       - in: header
     *         name: Range
     *         required: false
     *         schema:
     *           type: string
     *           example: bytes=0-1023
     *         description: >
     *           A single range of bytes (RFC 9110): `bytes=first-last`, `bytes=first-`
     *           or `bytes=-suffix`. A malformed header, another unit or several ranges
     *           are ignored, and the whole file is sent. `If-Range` is ignored, since a
     *           CID's bytes never change. Every answer has `Accept-Ranges: bytes`. A
     *           HEAD request ignores `Range`, as RFC 9110 requires, and is answered
     *           with the headers of a GET of the whole file.
     *     responses:
     *       200:
     *         description: >
     *           The whole file. `Content-Length` is its size where the node can
     *           measure it.
     *         content:
     *           application/octet-stream:
     *             schema:
     *               type: string
     *               format: binary
     *       206:
     *         description: >
     *           The range asked for, with `Content-Range: bytes first-last/size`. A
     *           range that ends past the file ends at its last byte. Only those bytes
     *           are read from IPFS.
     *         content:
     *           application/octet-stream:
     *             schema:
     *               type: string
     *               format: binary
     *       416:
     *         description: >
     *           The range starts at or past the end of the file, or is `bytes=-0`.
     *           `Content-Range` gives the size, with `*` in place of the range.
     *       500:
     *         description: Internal Server Error.
     *         content:
     *           application/json:
     *             schema:
     *               type: string
     */
    router.get('/ipfs/stream/:cid', stored, async (req, res) => {
        const cid = req.params.cid;

        // A CID's bytes never change, so a range read on one request fits
        // every other: `If-Range` is ignored and the range is served.
        res.setHeader('Accept-Ranges', 'bytes');

        // The size is known only for a file the node can find. Without it, a
        // range cannot be served, and the file is read as a whole, so that a
        // CID the node cannot read is answered alike with or without `Range`.
        let size: number | undefined;

        try {
            size = await gatekeeper.getDataSize(cid);
        } catch {
            size = undefined;
        }

        // RFC 9110 (section 14.2) applies `Range` to GET alone, so a HEAD
        // request is answered with the headers of the whole file.
        const range = size === undefined || req.method !== 'GET' ? undefined : byteRange(req.get('range'), size);

        if (range === 'unsatisfiable') {
            res.status(416);
            res.setHeader('Content-Range', `bytes */${size}`);
            res.setHeader('Content-Length', '0');
            res.end();
            return;
        }

        let waiting: ReturnType<typeof setTimeout> | undefined;

        try {
            const filename = req.query.filename as string;
            if (filename) {
                res.attachment(filename);
            }
            res.setHeader('Content-Type', servedType(req.query.type));

            if (range !== undefined) {
                res.status(206);
                res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
                res.setHeader('Content-Length', String(range.end - range.start + 1));
            } else if (size !== undefined) {
                res.setHeader('Content-Length', String(size));
            }

            // A HEAD request is answered with the headers alone, without
            // reading what can be measured.
            if (req.method === 'HEAD' && size !== undefined) {
                res.end();
                return;
            }

            const part = range === undefined ? undefined : { offset: range.start, length: range.end - range.start + 1 };

            const deadline = new AbortController();
            if (size === undefined) {
                waiting = setTimeout(() => deadline.abort(new Error(`No content for ${cid} within ${STREAM_START_MS} ms`)), STREAM_START_MS);
            }

            for await (const chunk of gatekeeper.getDataStream(cid, part, deadline.signal)) {
                clearTimeout(waiting);
                res.write(chunk);
            }
            clearTimeout(waiting);
            res.end();
        } catch (error: any) {
            clearTimeout(waiting);
            // Once the headers are sent, the status cannot change; the
            // connection is closed so that the client sees a short body.
            if (res.headersSent) {
                res.destroy();
                return;
            }
            res.removeHeader('Content-Length');
            res.removeHeader('Content-Range');
            res.status(500).send(error.toString());
        }
    });

    return router;
}
