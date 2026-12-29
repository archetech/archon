import type express from 'express';
import { proxyRequest } from './proxy.js';
import { redactLoggedUrl } from './log-redaction.js';

// The public face of the node's Memepool service: its pages at `<node>/memepool/`
// and its API at `<node>/memepool/api/v1/...`. The mount's prefix is stripped.
//
// Under `/api` only the service's `/api/v1` is reachable, by the methods it
// uses. Anything else under the mount is a page or a file of one, which is read
// and never written: only GET and HEAD reach it.
//
// A preflight (OPTIONS) does not reach here: the node's CORS handling answers
// it first, for any origin and without credentials, as on every mount.
//
// The service signs users in and keeps them signed in with cookies, which it
// sets for all its own paths. Here they are set for this mount, so that a
// browser sends them back to Memepool and to nothing else the node serves.

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'DELETE']);

export interface MemepoolProxyOptions {
    // The service's base URL, or empty when the node runs none.
    memepoolURL: string;
    logger?: { error(detail: unknown, message: string): void };
}

// The path after `/memepool` as the service will see it, with dot segments
// resolved, or undefined where what follows the mount is not a path at all.
export function memepoolPath(originalUrl: string): string | undefined {
    try {
        return new URL(originalUrl.replace(/^\/memepool/, '') || '/', 'http://memepool').pathname;
    }
    catch {
        return undefined;
    }
}

// Whether a path is the service's API. The service matches its routes without
// regard to case, so `/API/v1` reaches the API as `/api/v1` does.
export function isMemepoolApiPath(path: string): boolean {
    const lower = path.toLowerCase();
    return lower === '/api' || lower.startsWith('/api/');
}

// How a request to `/memepool` is limited:
// - `api`: the service's API;
// - `page`: a page address such as `/p/<did>`, for which the service reads the
//   indexer to describe the publication in the page's head;
// - `file`: a file of the pages that the service sends from disk: the built
//   scripts and styles (`/assets/`), PDF.js's data (`/pdfjs/`), and files at
//   the top level such as `index.html` or an icon.
// Anything that is not a read, or not a path, is `api`, the tightest. The
// service's reads of the indexer and the node (`/memeplex/api/...` and
// `/node/api/...`) are `api` too, though the proxy forwards them as reads.
export function memepoolRequestKind(req: express.Request): 'api' | 'page' | 'file' {
    const path = memepoolPath(req.originalUrl);
    if (path === undefined || (req.method !== 'GET' && req.method !== 'HEAD') || isMemepoolApiPath(path)) {
        return 'api';
    }
    const lower = path.toLowerCase();
    if (lower.startsWith('/memeplex/api/') || lower.startsWith('/node/api/')) {
        return 'api';
    }
    if (lower.startsWith('/assets/') || lower.startsWith('/pdfjs/') || /^\/[^/]+\.[a-z0-9]+$/.test(lower)) {
        return 'file';
    }
    return 'page';
}

export function memepoolProxy({ memepoolURL, logger }: MemepoolProxyOptions): express.RequestHandler {
    return async (req, res) => {
        if (memepoolURL === '') {
            res.status(501).json({ error: 'Memepool is not enabled on this node' });
            return;
        }
        // The path as the service will see it, with dot segments resolved, so
        // that one written to look like a page cannot reach the API.
        const path = memepoolPath(req.originalUrl);

        if (path === undefined) {
            // What follows the mount is not a path at all, such as `//`.
            res.status(400).json({ error: 'Invalid path' });
            return;
        }
        const api = isMemepoolApiPath(path);
        const reading = req.method === 'GET' || req.method === 'HEAD';

        if (api ? !METHODS.has(req.method) : !reading) {
            res.status(405).json({ error: 'Method not allowed' });
            return;
        }
        // `/memepool` names the pages' directory, and a page's own files are
        // found relative to it.
        if (req.originalUrl.split('?')[0] === '/memepool') {
            res.redirect(308, '/memepool/');
            return;
        }
        try {
            await proxyRequest(req, res, memepoolURL, '/memepool', api ? '/api/v1' : undefined, '/memepool');
        } catch (error: any) {
            logger?.error({ err: error, path: redactLoggedUrl(req.originalUrl) }, 'Memepool proxy error');
            res.status(502).json({ error: 'Upstream memepool error' });
        }
    };
}
