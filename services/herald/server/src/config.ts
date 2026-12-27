// Environment-derived configuration, shared by index.ts and routes.ts.
// Extracted from index.ts so the route module can be imported without pulling in
// the server bootstrap (app creation, session setup, listen).
import dotenv from 'dotenv';

dotenv.config();

export const HOST_PORT = Number(process.env.ARCHON_HERALD_PORT) || 4230;
export const DRAWBRIDGE_PORT = Number(process.env.ARCHON_DRAWBRIDGE_PORT) || 4222;
export const DRAWBRIDGE_PUBLIC_HOST = process.env.ARCHON_DRAWBRIDGE_PUBLIC_HOST || `http://localhost:${DRAWBRIDGE_PORT}`;
export const GATEKEEPER_URL = process.env.ARCHON_GATEKEEPER_URL || 'http://localhost:4224';
export const WALLET_URL = process.env.ARCHON_HERALD_WALLET_URL || 'https://wallet.archon.technology';
// This URL is followed by the visitor's browser, so it must be reachable from
// the public internet. Drawbridge proxies the node's own explorer at /explorer,
// so the default is this node rather than the shared public instance. A node
// without the explorer profile answers 501 there; operators in that position
// should point this at a reachable explorer, or set it empty to hide the links.
export const EXPLORER_URL = process.env.ARCHON_HERALD_EXPLORER_URL
    ?? `${DRAWBRIDGE_PUBLIC_HOST.replace(/\/$/, '')}/explorer`;
export const HERALD_DATABASE_TYPE = process.env.ARCHON_HERALD_DB || 'json';
export const DATA_DIR = process.env.ARCHON_HERALD_DATA_DIR || '/app/server/data';
export const IPFS_API_URL = process.env.ARCHON_HERALD_IPFS_API_URL || 'http://localhost:5001/api/v0';
export const SERVICE_NAME = process.env.ARCHON_HERALD_NAME || 'herald';
export const PUBLIC_URL = `${DRAWBRIDGE_PUBLIC_HOST.replace(/\/$/, '')}/names`;
export const SERVICE_DOMAIN = process.env.ARCHON_HERALD_DOMAIN || '';
export const SESSION_SECRET = process.env.ARCHON_HERALD_SESSION_SECRET;
export const IPNS_KEY_NAME = process.env.ARCHON_HERALD_IPNS_KEY_NAME || SERVICE_NAME;
export const DEFAULT_MEMBERSHIP_SCHEMA_DID = 'did:cid:bagaaieravnv5onsflewvrz6urhwfjixfnwq7bgc3ejhlrj2nekx75ddhdupq';
export const MEMBERSHIP_SCHEMA_DID = process.env.ARCHON_HERALD_MEMBERSHIP_SCHEMA_DID || DEFAULT_MEMBERSHIP_SCHEMA_DID;
export const TOR_PROXY = process.env.ARCHON_HERALD_TOR_PROXY || '';
// Nostr zaps (NIP-57) to name@domain need the node's Lightning mediator, which
// says whether a name's Lightning wallet is on this node and whether an
// invoice is paid, and the key its internal routes take. Unset, the mediator
// is the `lightning` profile's container where COMPOSE_PROFILES lists that
// profile. Zaps are offered only when both are set.
export const LIGHTNING_URL = process.env.ARCHON_HERALD_LIGHTNING_URL
    || ((process.env.ARCHON_COMPOSE_PROFILES ?? '').split(',').map(profile => profile.trim()).includes('lightning') ? 'http://lightning-mediator:4235' : '');
export const LIGHTNING_INVOICE_API_KEY = process.env.ARCHON_LIGHTNING_INVOICE_API_KEY || '';
export const ADMIN_API_KEY = process.env.ARCHON_ADMIN_API_KEY || process.env.ARCHON_HERALD_ADMIN_API_KEY || '';

// The value sample.env and minimal-sample.env ship for ARCHON_ADMIN_API_KEY.
// It is published, so with it anyone could call Herald's admin routes, which
// Drawbridge serves publicly.
export const ADMIN_API_KEY_PLACEHOLDER = 'CHANGE_ME';

// Startup check of the admin key. Returns the reason Herald must not start, or
// null. An unset key is allowed: the admin routes are then refused.
export function adminApiKeyProblem(adminApiKey: string): string | null {
    if (adminApiKey === ADMIN_API_KEY_PLACEHOLDER) {
        return `ARCHON_ADMIN_API_KEY is still the sample placeholder ${ADMIN_API_KEY_PLACEHOLDER}, which anyone can read in sample.env. Generate one with: openssl rand -hex 32`;
    }
    return null;
}
export const SENDGRID_API_KEY = process.env.ARCHON_HERALD_SENDGRID_API_KEY || '';
export const SENDGRID_FROM_EMAIL = process.env.ARCHON_HERALD_SENDGRID_FROM_EMAIL || `dmail@${SERVICE_DOMAIN}`;
export const SENDGRID_PARSE_DOMAIN = process.env.ARCHON_HERALD_SENDGRID_PARSE_DOMAIN || `parse.${SERVICE_DOMAIN}`;
export const OWNER_DID = process.env.ARCHON_HERALD_OWNER_DID || '';
export const WEBHOOK_SECRET = process.env.ARCHON_HERALD_WEBHOOK_SECRET || '';

// Startup check of the inbound email webhook. With SendGrid configured, the
// webhook delivers whatever it is sent as a dmail from the stated sender, so it
// must not be open to anyone who finds its address. Returns the reason Herald
// must not start, or null.
export function webhookSecretProblem(sendgridApiKey: string, webhookSecret: string): string | null {
    if (sendgridApiKey && !webhookSecret) {
        return 'ARCHON_HERALD_WEBHOOK_SECRET must be set when ARCHON_HERALD_SENDGRID_API_KEY is set, and the same value used in the SendGrid Inbound Parse URL. Generate one with: openssl rand -hex 32';
    }
    return null;
}

// The logged form of a request URL: the value of a `secret` query parameter,
// which the inbound email webhook carries, is replaced.
// Also leaves out a zap request (`nostr`), which can be 4 KB.
export function redactSecretParam(url: string): string {
    return url.replace(/([?&](?:secret|nostr)=)[^&#]*/gi, '$1[redacted]');
}
// Personal Agent Protocol (Poppy) Company support; see docs/plans/poppy-1395.md.
export const POPPY_ENABLED = process.env.ARCHON_HERALD_POPPY_ENABLED === 'true';
export const POPPY_STORE = process.env.ARCHON_HERALD_POPPY_STORE || 'redis';
export const REDIS_URL = process.env.ARCHON_HERALD_REDIS_URL || process.env.ARCHON_REDIS_URL || 'redis://localhost:6379';
