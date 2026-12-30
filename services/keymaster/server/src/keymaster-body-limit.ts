import express, { type RequestHandler } from 'express';

interface BodyLimits {
    jsonLimit: string;
    walletLimit?: string;
    uploadLimit?: string;
}

// The routes that publish, edit and continue a Memeplex object. Their options
// can carry a paper's PDF and source in base64, so their JSON may be larger
// than other routes' (memeplexLimit).
const MEMEPLEX_OBJECTS = /^\/api\/v1\/memeplex\/objects(\/[^/]+(\/continue)?)?$/;

export function isMemeplexObjectWrite(method: string, path: string): boolean {
    const match = MEMEPLEX_OBJECTS.exec(path);

    if (!match) {
        return false;
    }
    if (match[1] === undefined) {
        return method === 'POST';
    }
    return match[2] === undefined ? method === 'PUT' : method === 'POST';
}

// A size as the settings write it: digits, then b, kb or mb, in any case; a
// bare number is bytes. The Python service reads them the same way
// (`parse_size`).
export function sizeOf(value: string): number {
    const match = /^(\d+)\s*(b|kb|mb)?$/.exec(value.trim().toLowerCase());

    if (!match) {
        throw new Error(`invalid size: ${value}`);
    }

    const factor = { b: 1, kb: 1024, mb: 1024 * 1024 }[match[2] ?? 'b'] as number;

    return Number(match[1]) * factor;
}

// The JSON limit of the Memeplex object routes: the JSON limit, plus room for
// a PDF and a source each as large as ARCHON_KEYMASTER_UPLOAD_LIMIT, in
// base64. With the defaults, about 31 MB.
export function memeplexLimit(config: BodyLimits): number {
    const base64 = (bytes: number) => Math.ceil(bytes / 3) * 4;

    return sizeOf(config.jsonLimit) + 2 * base64(sizeOf(config.uploadLimit ?? '10mb'));
}

// Parses JSON request bodies up to ARCHON_KEYMASTER_JSON_LIMIT (default 4 MB)
// and answers 413 above it. Express's default of 100 KB refused large wallets
// on `PUT /wallet` before any route saw them (#2304).
//
// `PUT` at `walletPath` is skipped: an exported wallet holds every owned list
// and can pass the JSON limit, so that route parses its own body with
// walletBodyParser. A body that one parser has read is not read again. The
// Memeplex object routes are parsed up to memeplexLimit.
export function jsonBodyParser(config: BodyLimits, walletPath: string = '/api/v1/wallet'): RequestHandler {
    const parser = express.json({ limit: config.jsonLimit });
    const memeplex = express.json({ limit: memeplexLimit(config) });
    return (req, res, next) => {
        if (req.method === 'PUT' && req.path === walletPath) {
            next();
            return;
        }
        if (isMemeplexObjectWrite(req.method, req.path)) {
            memeplex(req, res, next);
            return;
        }
        parser(req, res, next);
    };
}

// Parses the body of `PUT /wallet` up to ARCHON_KEYMASTER_WALLET_LIMIT
// (default 32 MB). Mounted after the admin key check, so only an admin can
// send a body this large.
export function walletBodyParser(config: BodyLimits): RequestHandler {
    return express.json({ limit: config.walletLimit ?? '32mb' });
}
