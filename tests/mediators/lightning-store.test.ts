import { jest } from '@jest/globals';

// An in-memory stand-in for the few Redis commands RedisStore uses.
class FakeRedis {
    static instances: FakeRedis[] = [];
    url: string;
    hashes = new Map<string, Record<string, string>>();
    sets = new Map<string, Map<string, number>>();
    strings = new Map<string, string>();
    expiries = new Map<string, number>();
    quit = jest.fn(async () => 'OK');

    constructor(url: string) {
        this.url = url;
        FakeRedis.instances.push(this);
    }

    async hmset(key: string, values: Record<string, string>) {
        this.hashes.set(key, { ...this.hashes.get(key), ...values });
        return 'OK';
    }

    async hgetall(key: string) {
        return { ...this.hashes.get(key) };
    }

    async zadd(key: string, score: number, member: string) {
        const set = this.sets.get(key) ?? new Map<string, number>();
        set.set(member, score);
        this.sets.set(key, set);
        return 1;
    }

    async zrange(key: string, _start: number, _stop: number) {
        const set = this.sets.get(key) ?? new Map<string, number>();
        return [...set.entries()].sort((a, b) => a[1] - b[1]).map(([member]) => member);
    }

    async expire(key: string, seconds: number) {
        this.expiries.set(key, seconds);
        return 1;
    }

    async del(key: string) {
        this.hashes.delete(key);
        this.strings.delete(key);
        return 1;
    }

    async set(key: string, value: string) {
        this.strings.set(key, value);
        return 'OK';
    }

    async get(key: string) {
        return this.strings.get(key) ?? null;
    }
}

jest.unstable_mockModule('ioredis', () => ({ Redis: FakeRedis, default: FakeRedis }));

const { RedisStore } = await import('../../services/mediators/lightning/src/store.ts');

const ENV_KEYS = ['ARCHON_LIGHTNING_MEDIATOR_REDIS_URL', 'ARCHON_REDIS_URL'] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
    FakeRedis.instances = [];
    for (const key of ENV_KEYS) {
        savedEnv[key] = process.env[key];
        delete process.env[key];
    }
});

afterEach(() => {
    for (const key of ENV_KEYS) {
        if (savedEnv[key] === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = savedEnv[key];
        }
    }
});

function open(url = 'redis://test:6379') {
    const store = new RedisStore(url);
    return { store, redis: FakeRedis.instances.at(-1)! };
}

describe('RedisStore connection', () => {
    it('connects to the URL it is given', () => {
        expect(open('redis://given:6379').redis.url).toBe('redis://given:6379');
    });

    it('falls back to the mediator URL, then the shared URL, then localhost', () => {
        process.env.ARCHON_REDIS_URL = 'redis://shared:6379';
        process.env.ARCHON_LIGHTNING_MEDIATOR_REDIS_URL = 'redis://mediator:6379';
        new RedisStore();
        delete process.env.ARCHON_LIGHTNING_MEDIATOR_REDIS_URL;
        new RedisStore();
        delete process.env.ARCHON_REDIS_URL;
        new RedisStore();

        expect(FakeRedis.instances.map(r => r.url)).toEqual([
            'redis://mediator:6379',
            'redis://shared:6379',
            'redis://localhost:6379',
        ]);
    });

    it('quits Redis when disconnected', async () => {
        const { store, redis } = open();

        await store.disconnect();

        expect(redis.quit).toHaveBeenCalledTimes(1);
    });

    it('makes a new 32-character hex payment ID each time', () => {
        const { store } = open();

        const first = store.createPaymentId();
        const second = store.createPaymentId();

        expect(first).toMatch(/^[0-9a-f]{32}$/);
        expect(second).not.toBe(first);
    });
});

describe('RedisStore payments', () => {
    const payment = {
        id: 'p1',
        did: 'did:cid:alice',
        method: 'lightning' as const,
        paymentHash: 'hash-1',
        amountSat: 21,
        createdAt: 1000,
        macaroonId: 'mac-1',
        scope: ['resolveDID'],
    };

    it('reads back a saved payment', async () => {
        const { store, redis } = open();

        await store.savePayment(payment);

        expect(await store.getPayment('p1')).toEqual(payment);
        expect(redis.hashes.get('lightning-mediator:payment:p1')).toMatchObject({ amountSat: '21', scope: '["resolveDID"]' });
    });

    it('reads a payment saved without a macaroon or scope as having neither', async () => {
        const { store } = open();

        await store.savePayment({ ...payment, macaroonId: undefined, scope: undefined });

        const read = await store.getPayment('p1');
        expect(read?.macaroonId).toBeUndefined();
        expect(read?.scope).toBeUndefined();
    });

    it('reads a scope that is not JSON as no scope', async () => {
        const { store, redis } = open();
        await store.savePayment(payment);
        redis.hashes.get('lightning-mediator:payment:p1')!.scope = '{not json';

        expect((await store.getPayment('p1'))?.scope).toBeUndefined();
    });

    it('answers null for a payment it does not have', async () => {
        const { store } = open();

        expect(await store.getPayment('missing')).toBeNull();
    });

    it('lists a DID\'s payments oldest first, skipping any that are gone', async () => {
        const { store, redis } = open();
        await store.savePayment({ ...payment, id: 'late', createdAt: 3000 });
        await store.savePayment({ ...payment, id: 'early', createdAt: 1000 });
        await store.savePayment({ ...payment, id: 'gone', createdAt: 2000 });
        await store.savePayment({ ...payment, id: 'other', did: 'did:cid:bob' });
        redis.hashes.delete('lightning-mediator:payment:gone');

        const listed = await store.getPaymentsByDid('did:cid:alice');

        expect(listed.map(p => p.id)).toEqual(['early', 'late']);
        expect(await store.getPaymentsByDid('did:cid:nobody')).toEqual([]);
    });
});

describe('RedisStore pending invoices', () => {
    const now = () => Math.floor(Date.now() / 1000);
    const pending = (expiresAt: number) => ({
        paymentHash: 'hash-1',
        macaroonId: 'mac-1',
        serializedMacaroon: 'serialized',
        did: 'did:cid:alice',
        scope: ['resolveDID'],
        amountSat: 21,
        expiresAt,
        createdAt: 1000,
    });

    it('reads back a pending invoice and expires it when the invoice does', async () => {
        const { store, redis } = open();
        const data = pending(now() + 600);

        await store.savePendingInvoice(data);

        expect(await store.getPendingInvoice('hash-1')).toEqual(data);
        const ttl = redis.expiries.get('lightning-mediator:pending:hash-1')!;
        expect(ttl).toBeGreaterThan(590);
        expect(ttl).toBeLessThanOrEqual(600);
    });

    it('sets no expiry on an invoice that has already expired', async () => {
        const { store, redis } = open();

        await store.savePendingInvoice(pending(now() - 10));

        expect(redis.expiries.has('lightning-mediator:pending:hash-1')).toBe(false);
    });

    it('reads a missing macaroon as empty and a bad scope as no scope', async () => {
        const { store, redis } = open();
        await store.savePendingInvoice(pending(now() + 600));
        const hash = redis.hashes.get('lightning-mediator:pending:hash-1')!;
        hash.serializedMacaroon = '';
        hash.scope = 'not json';

        const read = await store.getPendingInvoice('hash-1');

        expect(read?.serializedMacaroon).toBe('');
        expect(read?.scope).toEqual([]);
    });

    it('answers null for a pending invoice it does not have, and after deleting one', async () => {
        const { store } = open();
        await store.savePendingInvoice(pending(now() + 600));

        expect(await store.getPendingInvoice('missing')).toBeNull();
        await store.deletePendingInvoice('hash-1');
        expect(await store.getPendingInvoice('hash-1')).toBeNull();
    });
});

describe('RedisStore published Lightning', () => {
    it('keeps, reads and removes the invoice key a DID published', async () => {
        const { store } = open();

        await store.savePublishedLightning('did:cid:alice', 'invoice-key');
        expect(await store.getPublishedLightning('did:cid:alice')).toBe('invoice-key');

        await store.deletePublishedLightning('did:cid:alice');
        expect(await store.getPublishedLightning('did:cid:alice')).toBeNull();
    });
});
