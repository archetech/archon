import { MongoClient } from 'mongodb';
import DbMongo from '@didcid/gatekeeper/db/mongo';
import type { Operation } from '@didcid/gatekeeper/types';

// A queue is stored as one document per operation, so it can hold more than
// MongoDB's 16 MiB document limit. A queue stored the old way, as one
// { id, ops } document, is moved into entries at startup, in order and without
// repeating an entry that a move stopped part way had already written.
// Runs against a real MongoDB when ARCHON_TEST_MONGODB_URL is set.

const url = process.env.ARCHON_TEST_MONGODB_URL;
const maybe = url ? describe : describe.skip;

const op = (n: number, data = ''): Operation => ({ type: 'update', data, proof: { proofValue: `proof-${n}` } } as unknown as Operation);

maybe('the MongoDB queue', () => {
    const name = `queue-${process.pid}`;
    let client: MongoClient;
    let db: DbMongo;
    let previous: string | undefined;

    beforeAll(async () => {
        previous = process.env.ARCHON_MONGODB_URL;
        process.env.ARCHON_MONGODB_URL = url;
        client = new MongoClient(url!);
        await client.connect();
    });

    afterEach(async () => {
        await db?.stop();
        await client.db(name).dropDatabase();
    });

    afterAll(async () => {
        await client.close();
        if (previous === undefined) delete process.env.ARCHON_MONGODB_URL;
        else process.env.ARCHON_MONGODB_URL = previous;
    });

    it('moves a queue stored as one document into entries, in order', async () => {
        const queue = client.db(name).collection('queue');
        await queue.insertOne({ id: 'BTC:signet', ops: [op(1), op(2), op(3)] });
        // The first entry was written by a move that stopped part way.
        await queue.insertOne({ _id: 'BTC:signet/0000000000' as any, registry: 'BTC:signet', op: op(1) });

        db = new DbMongo(name);
        await db.start();

        expect(await db.getQueue('BTC:signet')).toStrictEqual([op(1), op(2), op(3)]);
        expect(await queue.countDocuments({ ops: { $exists: true } })).toBe(0);
        expect(await db.queueOperation('BTC:signet', op(4))).toBe(4);
        expect(await db.getQueue('BTC:signet')).toStrictEqual([op(1), op(2), op(3), op(4)]);
    });

    it('holds a queue larger than one document can, and clears by proof value', async () => {
        db = new DbMongo(name);
        await db.start();
        const large = 'x'.repeat(60_000);

        for (let n = 1; n <= 300; n++) {
            await db.queueOperation('BTC:signet', op(n, large));
        }
        await db.queueOperation('hyperswarm', op(0));

        const queued = await db.getQueue('BTC:signet');
        expect(queued).toHaveLength(300);
        expect(queued[0]).toStrictEqual(op(1, large));
        expect(queued[299]).toStrictEqual(op(300, large));

        expect(await db.clearQueue('BTC:signet', queued.slice(0, 299))).toBe(true);
        expect(await db.getQueue('BTC:signet')).toStrictEqual([op(300, large)]);
        expect(await db.getQueue('hyperswarm')).toStrictEqual([op(0)]);

        await db.resetDb();
        expect(await db.getQueue('BTC:signet')).toStrictEqual([]);
    });
});
