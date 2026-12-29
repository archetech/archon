import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import type { ReadableStream as WebReadableStream } from 'stream/web';
import type { Request, RequestHandler, Response } from 'express';
import { segment } from '@didcid/clients';
import { servedType, STORED_BYTES_HEADERS } from '@didcid/common/utils';

// The pages read everything through the service: the indexer's views at
// `<service>/memeplex/api/v1/...` and the node's stored bytes and resolutions
// at `<service>/node/api/v1/...`. The service passes each read on and passes
// the answer back. It does none of the indexer's or the node's work itself.

// What the browser sends that an upstream needs. Anything else stays here, in
// particular the session cookie and any Authorization header, and the
// browser's Accept-Encoding, since fetch decodes the answer itself.
const REQUEST_HEADERS = ['range', 'if-range', 'accept'];

// What an upstream's answer may carry back to the browser. A Set-Cookie from
// an upstream would land on the site's origin, so none is passed on.
const RESPONSE_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'content-disposition', 'cache-control', 'etag', 'last-modified'];

// The node routes the pages read, each with the one parameter it takes.
const NODE_ROUTES = /^\/api\/v1\/(ipfs\/stream|ipfs\/text|ipfs\/data|versions|did)\/([^/]+)$/;

// The query the node routes take from the pages: the most of a body to read,
// and the type and file name a stream is served with.
const NODE_QUERY = ['limit', 'type', 'filename'];

// The path after the mount as the upstream would see it, with dot segments
// resolved, or undefined where what follows the mount is not a path.
function pathAfter(req: Request): { path: string; search: string } | undefined {
    try {
        const url = new URL(req.url, 'http://service');

        return { path: url.pathname, search: url.search };
    }
    catch {
        return undefined;
    }
}

interface Passed {
    // Applied to each header passed back, which may change its value.
    header?: (name: string, value: string) => string;
    // Set on every answer, errors included.
    always?: Readonly<Record<string, string>>;
}

function refuse(res: Response, status: number, error: string, passed: Passed): void {
    res.set(passed.always ?? {});
    res.status(status).json({ error });
}

// Sends one request on to `url` and pipes the answer back as it arrives,
// with the request and response headers above. When the browser goes away,
// the upstream request ends too.
async function pass(req: Request, res: Response, url: string, passed: Passed): Promise<void> {
    const headers = new Headers({ 'accept-encoding': 'identity' });

    for (const name of REQUEST_HEADERS) {
        const value = req.get(name);

        if (value !== undefined) {
            headers.set(name, value);
        }
    }

    const abort = new AbortController();
    const stop = () => abort.abort();

    res.once('close', stop);
    let upstream: globalThis.Response;

    try {
        upstream = await fetch(url, { method: req.method, headers, redirect: 'manual', signal: abort.signal });
    }
    catch {
        res.off('close', stop);
        if (!res.headersSent && !abort.signal.aborted) {
            refuse(res, 502, 'the upstream could not be read', passed);
        }
        return;
    }

    // fetch has decoded an encoded body, which the length no longer describes.
    const decoded = upstream.headers.has('content-encoding');

    res.status(upstream.status);
    res.set(passed.always ?? {});
    for (const name of RESPONSE_HEADERS) {
        const value = upstream.headers.get(name);

        if (value === null || (decoded && name === 'content-length')) {
            continue;
        }
        res.setHeader(name, passed.header ? passed.header(name, value) : value);
    }

    if (req.method === 'HEAD' || !upstream.body) {
        await upstream.body?.cancel();
        res.off('close', stop);
        res.end();
        return;
    }

    try {
        await pipeline(Readable.fromWeb(upstream.body as WebReadableStream), res);
    }
    catch {
        // The browser went away, or the upstream failed part way: the
        // response has started, so there is nothing to send but its end.
        res.destroy();
    }
    finally {
        res.off('close', stop);
    }
}

function readsOnly(req: Request, res: Response, passed: Passed): boolean {
    if (req.method === 'GET' || req.method === 'HEAD') {
        return true;
    }
    res.setHeader('Allow', 'GET, HEAD');
    refuse(res, 405, 'method not allowed', passed);
    return false;
}

// The indexer's API, read-only. Its other paths, such as /metrics, cannot be
// reached. The indexer is the service's own, so its views follow the site's
// block lists.
export function indexerReads(indexerURL: string | undefined): RequestHandler {
    const base = indexerURL?.replace(/\/+$/, '');

    return (req, res) => {
        if (!readsOnly(req, res, {})) {
            return;
        }
        if (!base) {
            refuse(res, 501, 'this site has no Memeplex indexer', {});
            return;
        }

        const after = pathAfter(req);

        if (!after || (after.path !== '/api/v1' && !after.path.startsWith('/api/v1/'))) {
            refuse(res, 404, 'no such route', {});
            return;
        }
        void pass(req, res, `${base}${after.path}${after.search}`, {});
    };
}

// Five reads of the service's Gatekeeper (a node's Gatekeeper or a remote
// Drawbridge), and nothing else. They serve stored bytes on the site's
// origin, so every answer has the stored-bytes headers and a type from the
// list a stored byte may be served as, whatever the upstream sends.
export function nodeReads(gatekeeperURL: string | undefined): RequestHandler {
    const base = gatekeeperURL?.replace(/\/+$/, '');
    const passed: Passed = {
        always: STORED_BYTES_HEADERS,
        header: (name, value) => (name === 'content-type' ? servedType(value.split(';')[0].trim()) : value),
    };

    return (req, res) => {
        if (!readsOnly(req, res, passed)) {
            return;
        }
        if (!base) {
            refuse(res, 501, 'this site reads no node', passed);
            return;
        }

        const after = pathAfter(req);
        const route = after && NODE_ROUTES.exec(after.path);

        if (!after || !route) {
            refuse(res, 404, 'no such route', passed);
            return;
        }

        let parameter: string;

        try {
            parameter = segment(decodeURIComponent(route[2]));
        }
        catch {
            refuse(res, 400, 'invalid path', passed);
            return;
        }

        const query = new URLSearchParams();
        const asked = new URLSearchParams(after.search);

        for (const name of NODE_QUERY) {
            const value = asked.get(name);

            if (value !== null) {
                query.set(name, value);
            }
        }

        const search = query.size > 0 ? `?${query}` : '';

        void pass(req, res, `${base}/api/v1/${route[1]}/${parameter}${search}`, passed);
    };
}
