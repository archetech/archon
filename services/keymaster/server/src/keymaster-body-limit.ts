import express from 'express';

// Parses JSON request bodies up to ARCHON_KEYMASTER_JSON_LIMIT (default 4 MB)
// and answers 413 above it. Express's default of 100 KB refused large wallets
// on `PUT /wallet` before any route saw them (#2304).
export function jsonBodyParser(config: { jsonLimit: string }) {
    return express.json({ limit: config.jsonLimit });
}
