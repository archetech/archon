import express, { type RequestHandler } from 'express';

interface BodyLimits {
    jsonLimit: string;
    walletLimit?: string;
}

// Parses JSON request bodies up to ARCHON_KEYMASTER_JSON_LIMIT (default 4 MB)
// and answers 413 above it. Express's default of 100 KB refused large wallets
// on `PUT /wallet` before any route saw them (#2304).
//
// `PUT` at `walletPath` is skipped: an exported wallet holds every owned list
// and can pass the JSON limit, so that route parses its own body with
// walletBodyParser. A body that one parser has read is not read again.
export function jsonBodyParser(config: BodyLimits, walletPath: string = '/api/v1/wallet'): RequestHandler {
    const parser = express.json({ limit: config.jsonLimit });
    return (req, res, next) => {
        if (req.method === 'PUT' && req.path === walletPath) {
            next();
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
