import { readFileSync } from 'fs';
import express from 'express';
import request from 'supertest';
import { Counter, Registry } from 'prom-client';
import { metricsRoute } from '../../services/drawbridge/server/src/metrics-route.ts';

const ADMIN_KEY = 'a'.repeat(64);

function createApp(adminApiKey: string) {
    const registry = new Registry();
    new Counter({ name: 'drawbridge_test_total', help: 'A test counter', registers: [registry] }).inc();

    const app = express();
    app.get('/metrics', ...metricsRoute({ adminApiKey }, registry));
    return app;
}

describe('GET /metrics', () => {
    it('refuses a request without the admin key', async () => {
        const res = await request(createApp(ADMIN_KEY)).get('/metrics');

        expect(res.status).toBe(401);
        expect(res.text).not.toContain('drawbridge_test_total');
    });

    it('refuses a wrong admin key', async () => {
        const res = await request(createApp(ADMIN_KEY)).get('/metrics').set('X-Archon-Admin-Key', 'b'.repeat(64));

        expect(res.status).toBe(401);
        expect(res.text).not.toContain('drawbridge_test_total');
    });

    it('serves the metrics with the admin key', async () => {
        const res = await request(createApp(ADMIN_KEY)).get('/metrics').set('X-Archon-Admin-Key', ADMIN_KEY);

        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('text/plain');
        expect(res.text).toContain('drawbridge_test_total 1');
    });

    it('refuses every request when no admin key is configured', async () => {
        const res = await request(createApp('')).get('/metrics').set('X-Archon-Admin-Key', '');

        expect(res.status).toBe(403);
        expect(res.text).not.toContain('drawbridge_test_total');
    });

    it('is the route the server mounts', () => {
        const source = readFileSync(
            new URL('../../services/drawbridge/server/src/drawbridge-api.ts', import.meta.url), 'utf-8');

        expect(source).toMatch(/app\.get\('\/metrics', \.\.\.metricsRoute\(config, register\)\)/);
    });
});
