import { RedisStore } from '../../services/drawbridge/server/src/store.ts';
import type { MacaroonRecord } from '../../services/drawbridge/server/src/types.ts';

// Opt-in, like the other live-Redis suites: set ARCHON_TEST_REDIS_URL to a
// throwaway Redis.
const describeLive = process.env.ARCHON_TEST_REDIS_URL ? describe : describe.skip;

function macaroon(id: string, maxUses: number): MacaroonRecord {
    const now = Math.floor(Date.now() / 1000);
    return {
        id,
        did: 'anonymous',
        scope: ['createDID'],
        createdAt: now,
        expiresAt: now + 300,
        maxUses,
        currentUses: 0,
        paymentHash: 'a'.repeat(64),
        revoked: false,
    };
}

describeLive('RedisStore counts under concurrency', () => {
    let store: RedisStore;
    const tag = `test-${process.pid}-${Date.now()}`;

    beforeAll(() => {
        store = new RedisStore(process.env.ARCHON_TEST_REDIS_URL);
    });

    afterAll(async () => {
        await store.disconnect();
    });

    it('reserves a single-use macaroon for only one of many concurrent requests', async () => {
        const id = `${tag}-single`;
        await store.saveMacaroon(macaroon(id, 1));

        const results = await Promise.all(Array.from({ length: 50 }, () => store.reserveUsage(id, 1)));

        expect(results.filter(Boolean)).toHaveLength(1);
        expect((await store.getMacaroon(id))!.currentUses).toBe(1);
    });

    it('gives a released use back, and never counts below zero', async () => {
        const id = `${tag}-release`;
        await store.saveMacaroon(macaroon(id, 1));

        expect(await store.reserveUsage(id, 1)).toBe(true);
        expect(await store.reserveUsage(id, 1)).toBe(false);
        await store.releaseUsage(id);
        expect(await store.reserveUsage(id, 1)).toBe(true);

        await store.releaseUsage(id);
        await store.releaseUsage(id);
        expect((await store.getMacaroon(id))!.currentUses).toBe(0);
    });

    it('counts every use of an unlimited macaroon', async () => {
        const id = `${tag}-unlimited`;
        await store.saveMacaroon(macaroon(id, 0));

        const results = await Promise.all(Array.from({ length: 20 }, () => store.reserveUsage(id, 0)));

        expect(results.every(Boolean)).toBe(true);
        expect((await store.getMacaroon(id))!.currentUses).toBe(20);
    });

    it('reserves nothing for an unknown macaroon and does not create it', async () => {
        const id = `${tag}-missing`;
        expect(await store.reserveUsage(id, 1)).toBe(false);
        await store.releaseUsage(id);
        expect(await store.getMacaroon(id)).toBeNull();
    });

    it('holds a burst of concurrent requests to the rate limit, and releases one', async () => {
        const key = `${tag}-burst`;
        const results = await Promise.all(Array.from({ length: 30 }, () => store.checkAndRecordRequest(key, 5, 60)));
        const admitted = results.filter(result => result.allowed);

        expect(admitted).toHaveLength(5);
        expect((await store.checkRateLimit(key, 5, 60)).allowed).toBe(false);

        await store.releaseRequest(key, admitted[0].member!);
        expect((await store.checkRateLimit(key, 5, 60)).allowed).toBe(true);
    });
});
