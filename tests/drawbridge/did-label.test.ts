import { jest } from '@jest/globals';
import { createHash, randomBytes } from 'crypto';
import express from 'express';
import macaroonsJs from 'macaroons.js';
import request from 'supertest';
import type { DrawbridgeStore, L402Options, MacaroonRecord } from '../../services/drawbridge/server/src/types.ts';

// X-DID is not authenticated, so it binds a macaroon to nobody. These tests
// drive the real middleware and real macaroons: a challenge's macaroon names no
// DID, the header is kept only as a label on the records, and a macaroon issued
// with a `did` caveat by an earlier version is still accepted.
const PREIMAGE = randomBytes(32).toString('hex');
const PAYMENT_HASH = createHash('sha256').update(Buffer.from(PREIMAGE, 'hex')).digest('hex');
const ROOT_SECRET = '0123456789abcdef0123456789abcdef';
const LOCATION = 'http://localhost:4222';

const savePending = jest.fn<any>(async () => ({ ok: true }));

jest.unstable_mockModule('../../services/drawbridge/server/src/lightning-mediator-client.ts', () => ({
    createL402Invoice: jest.fn(async (_url: string, amountSat: number) => ({
        paymentRequest: `lnbc${amountSat}`, paymentHash: PAYMENT_HASH, amountSat, expiry: 3600, label: 'l',
    })),
    checkL402Invoice: jest.fn(),
    savePendingL402Invoice: savePending,
    getPendingL402Invoice: jest.fn(),
    deletePendingL402Invoice: jest.fn(),
}));

const { createL402Middleware } = await import('../../services/drawbridge/server/src/middleware/l402-auth.ts');

function memoryStore() {
    const macaroons = new Map<string, MacaroonRecord>();
    const allowed = { allowed: true, remaining: 100, resetAt: Math.floor(Date.now() / 1000) + 60 };
    const store = {
        saveMacaroon: async (entry: MacaroonRecord) => { macaroons.set(entry.id, entry); },
        getMacaroon: async (id: string) => macaroons.get(id) ?? null,
        revokeMacaroon: async () => {},
        reserveUsage: async () => true,
        releaseUsage: async () => {},
        savePayment: async () => {},
        getPayment: async () => null,
        getPaymentsByDid: async () => [],
        checkRateLimit: async () => allowed,
        checkAndRecordRequest: async () => allowed,
        releaseRequest: async () => {},
        checkAndRecordCost: async () => allowed,
    };
    return { store: store as unknown as DrawbridgeStore, macaroons };
}

function app(store: DrawbridgeStore) {
    const options: L402Options = {
        rootSecret: ROOT_SECRET,
        location: LOCATION,
        lightningMediatorUrl: 'http://lightning-mediator.test',
        defaults: { amountSat: 10, expirySeconds: 3600, scopes: ['resolveDID', 'getDIDs'] },
        rateLimitRequests: 100,
        rateLimitWindowSeconds: 60,
        store,
    };
    const server = express();
    server.use(express.json());
    const v1 = express.Router();
    v1.use(createL402Middleware(options));
    v1.post('/dids', (_req, res) => { res.json({ served: true }); });
    server.use('/api/v1', v1);
    return server;
}

function conditionsOf(serialized: string): string[] {
    const macaroon = macaroonsJs.MacaroonsBuilder.deserialize(serialized);
    return (macaroon.caveatPackets ?? []).map((packet: any) => packet.getValueAsText());
}

beforeEach(() => {
    savePending.mockClear();
});

describe('a challenge requested with X-DID', () => {
    it('issues a macaroon with no did caveat and keeps the header as a label', async () => {
        const { store, macaroons } = memoryStore();
        const challenge = await request(app(store)).post('/api/v1/dids')
            .set('X-DID', 'did:cid:alice')
            .send({});
        expect(challenge.status).toBe(402);

        const conditions = conditionsOf(challenge.body.macaroon);
        expect(conditions.some(condition => condition.startsWith('did'))).toBe(false);
        expect(conditions.some(condition => condition.startsWith('payment_hash'))).toBe(true);

        expect([...macaroons.values()].map(record => record.did)).toEqual(['did:cid:alice']);
        expect(savePending.mock.calls[0][1]).toMatchObject({ did: 'did:cid:alice' });
    });

    it('labels the records anonymous without the header', async () => {
        const { store, macaroons } = memoryStore();
        await request(app(store)).post('/api/v1/dids').send({});

        expect([...macaroons.values()].map(record => record.did)).toEqual(['anonymous']);
        expect(savePending.mock.calls[0][1]).toMatchObject({ did: 'anonymous' });
    });

    it('gives a macaroon that works whatever X-DID the paid request sends', async () => {
        const { store } = memoryStore();
        const server = app(store);
        const challenge = await request(server).post('/api/v1/dids').set('X-DID', 'did:cid:alice').send({});
        const pay = (did?: string) => {
            const call = request(server).post('/api/v1/dids')
                .set('Authorization', `L402 ${challenge.body.macaroon}:${PREIMAGE}`);
            return (did ? call.set('X-DID', did) : call).send({});
        };

        expect((await pay('did:cid:alice')).status).toBe(200);
        expect((await pay('did:cid:mallory')).status).toBe(200);
        expect((await pay()).status).toBe(200);
    });
});

describe('a macaroon issued with a did caveat', () => {
    async function legacy(store: DrawbridgeStore): Promise<string> {
        const id = randomBytes(16).toString('hex');
        const expiry = Math.floor(Date.now() / 1000) + 3600;
        const serialized = new macaroonsJs.MacaroonsBuilder(LOCATION, ROOT_SECRET, id)
            .add_first_party_caveat('did = did:cid:alice')
            .add_first_party_caveat('scope = resolveDID,getDIDs')
            .add_first_party_caveat(`expiry = ${expiry}`)
            .add_first_party_caveat(`payment_hash = ${PAYMENT_HASH}`)
            .getMacaroon()
            .serialize();
        await store.saveMacaroon({
            id,
            did: 'did:cid:alice',
            scope: ['resolveDID', 'getDIDs'],
            createdAt: Math.floor(Date.now() / 1000),
            expiresAt: expiry,
            maxUses: 0,
            currentUses: 0,
            paymentHash: PAYMENT_HASH,
            revoked: false,
        });
        return serialized;
    }

    it.each([
        ['the DID it names', 'did:cid:alice'],
        ['another DID', 'did:cid:mallory'],
        ['no X-DID', undefined],
    ])('is accepted with %s', async (_case, did) => {
        const { store } = memoryStore();
        const server = app(store);
        const macaroon = await legacy(store);

        const call = request(server).post('/api/v1/dids').set('Authorization', `L402 ${macaroon}:${PREIMAGE}`);
        const response = await (did ? call.set('X-DID', did) : call).send({});

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ served: true });
    });

    it('still needs the payment preimage', async () => {
        const { store } = memoryStore();
        const server = app(store);
        const macaroon = await legacy(store);

        const response = await request(server).post('/api/v1/dids')
            .set('Authorization', `L402 ${macaroon}:${randomBytes(32).toString('hex')}`)
            .set('X-DID', 'did:cid:alice')
            .send({});

        expect(response.status).not.toBe(200);
    });
});
