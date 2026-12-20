import { jest } from '@jest/globals';
import request from 'supertest';
import { createGatekeeperApp } from '../../services/gatekeeper/server/src/gatekeeper-api.ts';
import config from '../../services/gatekeeper/server/src/config.js';

const ADMIN_KEY = 'a'.repeat(64);

function createApp(adminApiKey: string) {
    const answer = jest.fn<any>().mockResolvedValue({});
    const { app } = createGatekeeperApp({
        gatekeeper: new Proxy({}, { get: () => answer }) as any,
        config: { ...config, adminApiKey, fallbackURL: '', confirmFallbackURL: '' },
        httpLogging: false,
    });
    return app;
}

describe('GET /metrics', () => {
    it('refuses a request without the admin key', async () => {
        const res = await request(createApp(ADMIN_KEY)).get('/metrics');

        expect(res.status).toBe(401);
        expect(res.text).not.toContain('gatekeeper_dids_total');
    });

    it('refuses a wrong admin key', async () => {
        const res = await request(createApp(ADMIN_KEY)).get('/metrics').set('X-Archon-Admin-Key', 'b'.repeat(64));

        expect(res.status).toBe(401);
        expect(res.text).not.toContain('gatekeeper_dids_total');
    });

    it('serves the metrics with the admin key', async () => {
        const res = await request(createApp(ADMIN_KEY)).get('/metrics').set('X-Archon-Admin-Key', ADMIN_KEY);

        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('text/plain');
        expect(res.text).toContain('gatekeeper_dids_total');
    });

    it('refuses every request when no admin key is configured', async () => {
        const res = await request(createApp('')).get('/metrics');

        expect(res.status).toBe(403);
        expect(res.text).not.toContain('gatekeeper_dids_total');
    });
});
