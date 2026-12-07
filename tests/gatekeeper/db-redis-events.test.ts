import DbRedis from '@didcid/gatekeeper/db/redis';
import type { GatekeeperEvent, Operation } from '@didcid/gatekeeper/types';

// Accepted histories keep each operation under its own key and the events
// without it. Startup writes many histories at once, so writes must not wait
// for each other, and still apply in the order they were made.
//
// Opt-in, like the other live-Redis suites: set ARCHON_TEST_REDIS_URL to a
// throwaway Redis.
const describeLive = process.env.ARCHON_TEST_REDIS_URL ? describe : describe.skip;

const operation = (n: number) => ({ type: 'update', did: 'did:cid:test', data: n }) as unknown as Operation;
const event = (n: number): GatekeeperEvent => ({ registry: 'hyperswarm', time: `2026-01-0${n}T00:00:00Z`, ordinal: [n], opid: `op-${n}`, operation: operation(n) });

describeLive('DbRedis accepted histories', () => {
    let db: DbRedis;

    beforeAll(async () => {
        process.env.ARCHON_REDIS_URL = process.env.ARCHON_TEST_REDIS_URL;
        db = new DbRedis(`events-test-${process.pid}-${Date.now()}`);
        await db.start();
    });

    afterAll(async () => {
        await db.resetDb();
        await db.stop();
    });

    it('stores operations apart from events and reads them back with the events', async () => {
        await db.setEvents('did:cid:a', [event(1), event(2)]);
        expect(await db.getOperation('op-2')).toEqual(operation(2));
        expect(await db.getEvents('did:cid:a')).toEqual([event(1), event(2)]);
    });

    it('reads an event whose operation is missing without one', async () => {
        const { operation: _, ...bare } = event(3);
        await db.addEvent('did:cid:b', { ...bare, opid: 'op-missing' } as GatekeeperEvent);
        await db.addEvent('did:cid:b', event(4));
        expect(await db.getEvents('did:cid:b')).toEqual([{ ...bare, opid: 'op-missing' }, event(4)]);
    });

    it('applies concurrent writes of one history in the order they were made', async () => {
        await Promise.all([
            db.setEvents('did:cid:c', [event(1)]),
            db.setEvents('did:cid:c', [event(1), event(2)]),
            db.setEvents('did:cid:c', [event(5)]),
        ]);
        expect(await db.getEvents('did:cid:c')).toEqual([event(5)]);
    });

    it('applies concurrent writes of many histories', async () => {
        const dids = Array.from({ length: 50 }, (_, i) => `did:cid:many-${i}`);
        await Promise.all(dids.map((did, i) => db.setEvents(did, i % 2 ? [event(1), event(2)] : [])));
        for (const [i, did] of dids.entries()) {
            expect(await db.getEvents(did)).toEqual(i % 2 ? [event(1), event(2)] : []);
        }
    });
});
