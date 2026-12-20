import { jest } from '@jest/globals';
import { createHash, randomBytes } from 'crypto';
import express from 'express';
import request from 'supertest';
import type { DrawbridgeStore, L402Options, MacaroonRecord } from '../../services/drawbridge/server/src/types.ts';

// Which address Drawbridge takes as the client's, with and without
// ARCHON_DRAWBRIDGE_TRUST_PROXY, and which buckets the limiters key on.
// Only the Lightning mediator is faked; its invoice has a known preimage.
const PREIMAGE = randomBytes(32).toString('hex');
const PAYMENT_HASH = createHash('sha256').update(Buffer.from(PREIMAGE, 'hex')).digest('hex');

jest.unstable_mockModule('../../services/drawbridge/server/src/lightning-mediator-client.ts', () => ({
    createL402Invoice: jest.fn(async (_url: string, amountSat: number) => ({
        paymentRequest: `lnbc${amountSat}`, paymentHash: PAYMENT_HASH, amountSat, expiry: 3600, label: 'l',
    })),
    checkL402Invoice: jest.fn(),
    savePendingL402Invoice: jest.fn(async () => ({ ok: true })),
    getPendingL402Invoice: jest.fn(),
    deletePendingL402Invoice: jest.fn(),
}));

const { applyTrustProxy } = await import('../../services/drawbridge/server/src/trust-proxy.ts');
const { publicRateLimit } = await import('../../services/drawbridge/server/src/middleware/public-rate-limit.ts');
const { createL402Middleware } = await import('../../services/drawbridge/server/src/middleware/l402-auth.ts');

// A store that counts requests per bucket, so that limits are enforced.
function countingStore() {
    const macaroons = new Map<string, MacaroonRecord>();
    const requests = new Map<string, number>();
    const result = (key: string, max: number) => ({
        allowed: (requests.get(key) ?? 0) < max,
        remaining: Math.max(0, max - (requests.get(key) ?? 0)),
        resetAt: Math.floor(Date.now() / 1000) + 60,
    });
    const record = (key: string) => { requests.set(key, (requests.get(key) ?? 0) + 1); };
    const store = {
        saveMacaroon: async (entry: MacaroonRecord) => { macaroons.set(entry.id, entry); },
        getMacaroon: async (id: string) => macaroons.get(id) ?? null,
        revokeMacaroon: async () => {},
        incrementUsage: async () => 1,
        reserveUsage: async () => true,
        releaseUsage: async () => {},
        savePayment: async () => {},
        getPayment: async () => null,
        getPaymentsByDid: async () => [],
        checkRateLimit: async (key: string, max: number) => result(key, max),
        recordRequest: async (key: string) => record(key),
        checkAndRecordRequest: async (key: string, max: number) => {
            const answer = result(key, max);
            if (answer.allowed) {
                record(key);
            }
            return answer;
        },
        releaseRequest: async () => {},
        checkAndRecordCost: async (key: string, _cost: number, max: number) => result(key, max),
    };
    return { store: store as unknown as DrawbridgeStore, requests };
}

function server(trustProxy: string | null, mount: (app: express.Express) => void) {
    const app = express();
    applyTrustProxy(app, trustProxy);
    app.use(express.json());
    mount(app);
    return app;
}

function echo(trustProxy: string | null) {
    return server(trustProxy, app => app.get('/ip', (req, res) => { res.json({ ip: req.ip }); }));
}

function l402(trustProxy: string | null, store: DrawbridgeStore, rateLimitRequests: number) {
    const options: L402Options = {
        rootSecret: '0123456789abcdef0123456789abcdef',
        location: 'http://localhost:4222',
        lightningMediatorUrl: 'http://lightning-mediator.test',
        defaults: { amountSat: 10, expirySeconds: 3600, scopes: ['resolveDID', 'getDIDs'] },
        rateLimitRequests,
        rateLimitWindowSeconds: 60,
        store,
    };
    return server(trustProxy, app => {
        const v1 = express.Router();
        v1.use(createL402Middleware(options));
        v1.post('/dids', (_req, res) => { res.json({ served: true }); });
        app.use('/api/v1', v1);
    });
}

describe('the client address', () => {
    it.each([null, '', ' , '])('is the connection address, whatever X-Forwarded-For says, with the setting %p', async (setting) => {
        const response = await request(echo(setting)).get('/ip').set('X-Forwarded-For', '203.0.113.5');
        expect(response.body.ip).toMatch(/127\.0\.0\.1|::1/);
    });

    it('comes from X-Forwarded-For through a trusted proxy', async () => {
        const response = await request(echo('10.0.0.1, loopback')).get('/ip').set('X-Forwarded-For', '203.0.113.5');
        expect(response.body.ip).toBe('203.0.113.5');
    });

    it('is the address the trusted proxy saw, not one the client put before it', async () => {
        const response = await request(echo('loopback')).get('/ip').set('X-Forwarded-For', '198.51.100.1, 203.0.113.5');
        expect(response.body.ip).toBe('203.0.113.5');
    });

    it('refuses an entry that is not an address, such as true', () => {
        expect(() => applyTrustProxy(express(), 'loopback, true')).toThrow(/invalid IP address/);
    });

    it('ignores X-Forwarded-For from a connection that is not a trusted proxy', async () => {
        const response = await request(echo('10.0.0.1')).get('/ip').set('X-Forwarded-For', '203.0.113.5');
        expect(response.body.ip).toMatch(/127\.0\.0\.1|::1/);
    });
});

describe('per-source limits behind a proxy', () => {
    const limited = (trustProxy: string | null) => {
        const { store } = countingStore();
        return server(trustProxy, app => app.use('/names', publicRateLimit({
            store, name: 'names', readPerSourceMax: 2, readGlobalMax: 100, windowSeconds: 60,
        }), (_req, res) => { res.json({ ok: true }); }));
    };

    it('separates clients when the proxy is trusted', async () => {
        const app = limited('loopback');
        const statuses = async (client: string, count: number) => {
            const seen: number[] = [];
            for (let i = 0; i < count; i++) {
                seen.push((await request(app).get('/names/alice').set('X-Forwarded-For', client)).status);
            }
            return seen;
        };

        expect(await statuses('203.0.113.5', 3)).toEqual([200, 200, 429]);
        expect(await statuses('198.51.100.7', 2)).toEqual([200, 200]);
    });

    it('gives a spoofed X-Forwarded-For no budget of its own without the setting', async () => {
        const { store, requests } = countingStore();
        const app = l402(null, store, 2);
        const statuses: number[] = [];
        for (const client of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) {
            statuses.push((await request(app).post('/api/v1/dids').set('X-Forwarded-For', client).send({})).status);
        }

        expect(statuses).toEqual([402, 402, 429]);
        expect([...requests.keys()].every(key => !key.includes('203.0.113'))).toBe(true);
    });
});

describe('paid requests', () => {
    it('are limited per macaroon, so a changing X-DID gets no fresh budget', async () => {
        const { store } = countingStore();
        const app = l402(null, store, 3);
        const challenge = await request(app).post('/api/v1/dids').send({});
        expect(challenge.status).toBe(402);

        const statuses: number[] = [];
        for (const did of ['did:cid:one', 'did:cid:two', 'did:cid:three']) {
            statuses.push((await request(app).post('/api/v1/dids')
                .set('Authorization', `L402 ${challenge.body.macaroon}:${PREIMAGE}`)
                .set('X-DID', did)
                .send({})).status);
        }

        // The challenge used one place in the address's bucket, not the macaroon's.
        expect(statuses).toEqual([200, 200, 200]);
        const fourth = await request(app).post('/api/v1/dids')
            .set('Authorization', `L402 ${challenge.body.macaroon}:${PREIMAGE}`)
            .set('X-DID', 'did:cid:four')
            .send({});
        expect(fourth.status).toBe(429);
    });
});
