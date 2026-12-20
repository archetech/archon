import type { Express } from 'express';

// Addresses or subnets of reverse proxies whose X-Forwarded-For names the
// client (ARCHON_DRAWBRIDGE_TRUST_PROXY), comma separated, in Express's
// `trust proxy` list form. Express then takes `req.ip` from X-Forwarded-For,
// walking back from the connection's own address through the trusted hops.
// Without a list, X-Forwarded-For is ignored and `req.ip` is the connection's
// address. A list of addresses only: `true` or a hop count would trust
// whatever X-Forwarded-For a client sends.
export function applyTrustProxy(app: Express, trustProxy: string | null | undefined): void {
    const list = (trustProxy ?? '').split(',').map(entry => entry.trim()).filter(Boolean);
    if (list.length > 0) {
        app.set('trust proxy', list);
    }
}
