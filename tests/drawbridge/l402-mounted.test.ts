import { jest } from '@jest/globals';
import { createHash, randomBytes } from 'crypto';
import express from 'express';
import request from 'supertest';
import type { DrawbridgeStore, L402Options, MacaroonRecord } from '../../services/drawbridge/server/src/types.ts';

// The paywall as Drawbridge runs it: behind the router mounted at /api/v1, with
// the real pricing and macaroon code. Only the Lightning mediator is faked; its
// invoice has a known preimage, so a test can pay it and retry (#1600).
const PREIMAGE = randomBytes(32).toString('hex');
const PAYMENT_HASH = createHash('sha256').update(Buffer.from(PREIMAGE, 'hex')).digest('hex');

jest.unstable_mockModule('../../services/drawbridge/server/src/lightning-mediator-client.ts', () => ({
    // The mediator takes a moment to create an invoice, as a real one does.
    createL402Invoice: jest.fn(async (_url: string, amountSat: number) => {
        await new Promise(resolve => setTimeout(resolve, 10));
        return { paymentRequest: `lnbc${amountSat}`, paymentHash: PAYMENT_HASH, amountSat, expiry: 3600, label: 'l' };
    }),
    checkL402Invoice: jest.fn(),
    savePendingL402Invoice: jest.fn(async () => ({ ok: true })),
    getPendingL402Invoice: jest.fn(),
    deletePendingL402Invoice: jest.fn(),
}));

const { createL402Middleware } = await import('../../services/drawbridge/server/src/middleware/l402-auth.ts');

const ALLOWED = { allowed: true, remaining: 100, resetAt: Math.floor(Date.now() / 1000) + 60 };

// Each read waits a turn of the event loop, as a read from Redis does, so that
// concurrent requests interleave between reading a count and changing it.
const turn = () => new Promise(resolve => setImmediate(resolve));

function store(): DrawbridgeStore {
    const macaroons = new Map<string, MacaroonRecord>();
    const requests = new Map<string, number>();
    return {
        saveMacaroon: jest.fn(async (record: MacaroonRecord) => { macaroons.set(record.id, record); }),
        getMacaroon: jest.fn(async (id: string) => {
            await turn();
            return macaroons.get(id) ?? null;
        }),
        revokeMacaroon: jest.fn(async () => {}),
        reserveUsage: jest.fn(async (id: string, maxUses: number) => {
            const record = macaroons.get(id);
            if (!record || (maxUses > 0 && record.currentUses >= maxUses)) return false;
            macaroons.set(id, { ...record, currentUses: record.currentUses + 1 });
            return true;
        }),
        releaseUsage: jest.fn(async () => {}),
        savePayment: jest.fn(async () => {}),
        getPayment: jest.fn(async () => null),
        getPaymentsByDid: jest.fn(async () => []),
        checkRateLimit: jest.fn(async (key: string, max: number) => {
            await turn();
            return { ...ALLOWED, allowed: (requests.get(key) ?? 0) < max };
        }),
        // Compares and records in one step, as the Redis script does.
        checkAndRecordRequest: jest.fn(async (key: string, max: number) => {
            const count = requests.get(key) ?? 0;
            if (count >= max) {
                return { ...ALLOWED, allowed: false, remaining: 0 };
            }
            requests.set(key, count + 1);
            return { ...ALLOWED, remaining: max - count - 1, member: `${key}-${count}` };
        }),
        releaseRequest: jest.fn(async () => {}),
        checkAndRecordCost: jest.fn(async () => ALLOWED),
    } as any;
}

function app(pricing?: L402Options['pricing'], rateLimitRequests = 100) {
    const options: L402Options = {
        rootSecret: '0123456789abcdef0123456789abcdef',
        location: 'http://localhost:4222',
        lightningMediatorUrl: 'http://lightning-mediator.test',
        defaults: { amountSat: 10, expirySeconds: 3600, scopes: ['resolveDID', 'getDIDs', 'listRegistries', 'searchDIDs'] },
        rateLimitRequests,
        rateLimitWindowSeconds: 60,
        store: store(),
        pricing,
    };
    const v1 = express.Router();
    v1.use(createL402Middleware(options));
    // The upstream takes a moment to serve a request, so a burst is in flight at once.
    v1.post('/did', async (_req, res) => {
        await new Promise(resolve => setTimeout(resolve, 20));
        res.json({ served: 'createDID' });
    });
    v1.post('/dids', (_req, res) => { res.json({ served: 'getDIDs' }); });
    v1.get('/block/:registry/latest', (_req, res) => { res.json({ served: 'getBlock' }); });
    v1.get('/block/:registry/:blockId', (_req, res) => { res.json({ served: 'getBlock' }); });
    v1.post('/block/:registry', (_req, res) => { res.json({ served: 'addBlock' }); });
    const server = express();
    server.use('/api/v1', v1);
    return server;
}

async function payAndRetry(server: express.Express, path: string) {
    const challenge = await request(server).post(path).send({});
    expect(challenge.status).toBe(402);
    const retry = await request(server).post(path)
        .set('Authorization', `L402 ${challenge.body.macaroon}:${PREIMAGE}`)
        .send({});
    return { challenge, retry };
}

describe('the paywall behind the /api/v1 mount', () => {
    it("charges a priced operation's own price", async () => {
        const server = app({ operations: { createDID: { amountSat: 500, description: 'Register a new DID' } } });
        const challenge = await request(server).post('/api/v1/did').send({});

        expect(challenge.status).toBe(402);
        expect(challenge.body.amountSat).toBe(500);
        expect(challenge.body.operation).toBe('createDID');
        expect(challenge.headers['x-l402-price']).toBe('500');
    });

    it('serves a priced operation once its invoice is paid, and only once', async () => {
        const server = app({ operations: { createDID: { amountSat: 500, description: 'Register a new DID' } } });
        const { challenge, retry } = await payAndRetry(server, '/api/v1/did');
        expect(retry.status).toBe(200);
        expect(retry.body).toEqual({ served: 'createDID' });

        const again = await request(server).post('/api/v1/did')
            .set('Authorization', `L402 ${challenge.body.macaroon}:${PREIMAGE}`)
            .send({});
        expect(again.status).not.toBe(200);
    });

    it('serves a single-use macaroon to only one of many concurrent requests', async () => {
        const server = app({ operations: { createDID: { amountSat: 500, description: 'Register a new DID' } } });
        const challenge = await request(server).post('/api/v1/did').send({});
        expect(challenge.status).toBe(402);

        const burst = await Promise.all(Array.from({ length: 20 }, () =>
            request(server).post('/api/v1/did')
                .set('Authorization', `L402 ${challenge.body.macaroon}:${PREIMAGE}`)
                .send({})));

        expect(burst.filter(response => response.status === 200)).toHaveLength(1);
        expect(burst.filter(response => response.status === 401)).toHaveLength(19);
    });

    it('holds a burst of concurrent challenges to the rate limit', async () => {
        const server = app(undefined, 3);

        const burst = await Promise.all(Array.from({ length: 10 }, () =>
            request(server).post('/api/v1/did').send({})));

        expect(burst.filter(response => response.status === 402)).toHaveLength(3);
        expect(burst.filter(response => response.status === 429)).toHaveLength(7);
    });

    it('prices and limits a mixed-case path as the route Express serves it on', async () => {
        const server = app({ operations: { createDID: { amountSat: 500, description: 'Register a new DID' } } });
        const { challenge, retry } = await payAndRetry(server, '/api/v1/DID');
        expect(challenge.body.amountSat).toBe(500);
        expect(challenge.body.operation).toBe('createDID');
        expect(retry.status).toBe(200);

        const again = await request(server).post('/API/V1/Did')
            .set('Authorization', `L402 ${challenge.body.macaroon}:${PREIMAGE}`)
            .send({});
        expect(again.status).not.toBe(200);
    });

    it('serves the request a default-priced pass was bought for', async () => {
        const server = app();
        const { challenge, retry } = await payAndRetry(server, '/api/v1/did');
        expect(challenge.body.amountSat).toBe(10);
        expect(retry.status).toBe(200);
        expect(retry.body).toEqual({ served: 'createDID' });
    });

    it('serves block reads free, as a create operation needs one, but not block writes', async () => {
        const server = app();
        for (const path of ['/api/v1/block/BTC:mainnet/latest', '/api/v1/block/BTC:mainnet/938000']) {
            const read = await request(server).get(path);
            expect(read.status).toBe(200);
            expect(read.body).toEqual({ served: 'getBlock' });
        }

        const write = await request(server).post('/api/v1/block/BTC:mainnet').send({});
        expect(write.status).toBe(402);
    });

    it('lets a default-priced pass cover the default scopes', async () => {
        const server = app();
        const { challenge } = await payAndRetry(server, '/api/v1/did');

        const other = await request(server).post('/api/v1/dids')
            .set('Authorization', `L402 ${challenge.body.macaroon}:${PREIMAGE}`)
            .send({});
        expect(other.status).toBe(200);
        expect(other.body).toEqual({ served: 'getDIDs' });
    });
});
