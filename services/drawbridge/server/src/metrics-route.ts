import express from 'express';
import type { Registry } from 'prom-client';
import { createRequireAdminKey } from './v1-admin.js';

// The handlers of GET /metrics. The metrics describe how the node is used and
// operated (request counts by route, payments, queue state), so they require
// the admin key like the admin routes: without a configured key they are
// refused, and a missing or wrong key gets 401.
export function metricsRoute(config: { adminApiKey: string }, registry: Registry): express.RequestHandler[] {
    return [
        createRequireAdminKey(config),
        async (_req, res) => {
            try {
                res.set('Content-Type', registry.contentType);
                res.end(await registry.metrics());
            } catch (error: any) {
                res.status(500).end(error.toString());
            }
        },
    ];
}
