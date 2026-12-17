import express from 'express';
import { timingSafeEqual } from 'crypto';
import type { KeymasterApiConfig } from './keymaster-router-types.js';

const ARCHON_ADMIN_HEADER = 'x-archon-admin-key';

// Minimum length we accept for ARCHON_ADMIN_API_KEY. Below this we warn but
// still start — an existing deployment with a short key should not be bricked
// by an upgrade. `openssl rand -hex 32` (the documented generator) yields 64.
export const MIN_ADMIN_API_KEY_LENGTH = 32;

// The value sample.env and minimal-sample.env ship for ARCHON_ADMIN_API_KEY
// and ARCHON_PASSPHRASE. It is published, so a node that keeps it protects the
// API, or the wallet, with a secret anyone can read.
export const SAMPLE_PLACEHOLDER = 'CHANGE_ME';

export interface StartupCheck {
    // Set when the key is unusable and the process must not start.
    fatal?: string;
    // Set when the key works but is weak enough to be worth flagging.
    warning?: string;
}

/**
 * Validate ARCHON_ADMIN_API_KEY at startup.
 *
 * Fail closed: the guard covers the entire v1 router, not an admin subset, so
 * an unset key leaves wallet, identity, credential and Lightning operations
 * reachable by anyone who can open the port. Gatekeeper already refuses to
 * start on the same variable and starts unconditionally in every compose
 * stack, so no working node reaches this check with the key blank.
 *
 * Split out from the entry point so the rule is testable without spawning a
 * process.
 */
export function checkAdminApiKey(adminApiKey: string): StartupCheck {
    if (!adminApiKey) {
        return {
            fatal: 'ARCHON_ADMIN_API_KEY must be set — the API would otherwise be unauthenticated. Generate one with: openssl rand -hex 32',
        };
    }

    if (adminApiKey === SAMPLE_PLACEHOLDER) {
        return {
            fatal: `ARCHON_ADMIN_API_KEY is still the sample placeholder ${SAMPLE_PLACEHOLDER}, which anyone can read in sample.env. Generate one with: openssl rand -hex 32`,
        };
    }

    if (adminApiKey.length < MIN_ADMIN_API_KEY_LENGTH) {
        return {
            warning: `Warning: ARCHON_ADMIN_API_KEY is shorter than ${MIN_ADMIN_API_KEY_LENGTH} characters — regenerate it with: openssl rand -hex 32`,
        };
    }

    return {};
}

/**
 * Validate ARCHON_PASSPHRASE at startup.
 *
 * Fail closed: the passphrase is both the wallet's encryption secret and the
 * credential POST /login checks before handing back the admin API key. An empty
 * one made /login return that key to any caller, and /login sits ahead of the
 * admin guard because it is how a client obtains the key in the first place.
 *
 * The Keymaster constructor already rejects an empty passphrase, but it runs
 * inside the listen callback where the throw does not stop the server.
 */
export function checkPassphrase(passphrase: string, fromOldName = false, shadowed = false): StartupCheck {
    if (!passphrase) {
        return {
            fatal: 'ARCHON_PASSPHRASE must be set — POST /login would otherwise return the admin API key without checking it. The older name ARCHON_ENCRYPTED_PASSPHRASE is read too.',
        };
    }

    // A warning, not a refusal: an existing wallet encrypted with the
    // placeholder can only be re-encrypted through a running Keymaster
    // (change-passphrase), so refusing to start would lock it out.
    const placeholder = passphrase === SAMPLE_PLACEHOLDER
        ? `Warning: ARCHON_PASSPHRASE is still the sample placeholder ${SAMPLE_PLACEHOLDER}, which anyone can read in sample.env, and it encrypts the wallet and protects POST /login. Re-encrypt the wallet with the CLI's change-passphrase command, then set ARCHON_PASSPHRASE to the new passphrase and restart Keymaster.`
        : undefined;

    // Both names set to different values means one of them is wrong, and
    // nothing here can tell which. Worth saying out loud because the usual
    // cause is invisible: `docker compose` substitutes an exported shell
    // variable in preference to the same name in .env, so a stale export can
    // displace a correct file without either being edited (#1121).
    if (shadowed) {
        const mismatch = 'Warning: ARCHON_PASSPHRASE and ARCHON_ENCRYPTED_PASSPHRASE hold different values, and the wallet is encrypted with only one of them. ARCHON_PASSPHRASE is the one in use, and a value exported in the shell displaces the one in .env.';
        return { warning: placeholder ? `${mismatch}\n${placeholder}` : mismatch };
    }

    if (placeholder) {
        return { warning: placeholder };
    }

    if (fromOldName) {
        return {
            warning: 'Warning: ARCHON_ENCRYPTED_PASSPHRASE holds the wallet passphrase under its older name. ARCHON_PASSPHRASE is the name the CLIs, the lightning scripts and the MCP server read, so one value under that name serves everything. The old name still works.',
        };
    }

    return {};
}

// Admin API key middleware — every route mounted after it requires a matching
// X-Archon-Admin-Key header. This provides defense-in-depth even when running
// behind a reverse proxy.
//
// Fails closed: with no key configured the routes are refused rather than
// opened. The server entry point additionally refuses to start without
// ARCHON_ADMIN_API_KEY, so a 403 here means the app was constructed
// programmatically without one.
/**
 * Compare a caller-supplied secret with the configured one in constant time.
 * A value that is not a string never matches. The length check returns early,
 * as timingSafeEqual requires equal lengths; it reveals only the length.
 */
export function secretMatches(supplied: unknown, expected: string): boolean {
    if (typeof supplied !== 'string') {
        return false;
    }
    const suppliedBuf = Buffer.from(supplied, 'utf8');
    const expectedBuf = Buffer.from(expected, 'utf8');
    return suppliedBuf.length === expectedBuf.length && timingSafeEqual(suppliedBuf, expectedBuf);
}

export function createRequireAdminKey(config: KeymasterApiConfig): express.RequestHandler {
    return function requireAdminKey(req: express.Request, res: express.Response, next: express.NextFunction): void {
        if (!config.adminApiKey) {
            res.status(403).json({ error: 'Admin API key not configured' });
            return;
        }

        const adminHeader = req.headers[ARCHON_ADMIN_HEADER];
        const key = typeof adminHeader === 'string'
            ? adminHeader
            : Array.isArray(adminHeader)
                ? adminHeader[0]
                : null;

        if (!key) {
            res.status(401).json({ error: 'Unauthorized — send a valid admin API key in the X-Archon-Admin-Key header' });
            return;
        }

        if (!secretMatches(key, config.adminApiKey)) {
            res.status(401).json({ error: 'Unauthorized — send a valid admin API key in the X-Archon-Admin-Key header' });
            return;
        }

        next();
    };
}
