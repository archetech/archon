import { MongoClient, Db } from 'mongodb';
import { InvalidDIDError } from '@didcid/common/errors';
import { GatekeeperDb, GatekeeperEvent, Operation, BlockId, BlockInfo } from '../types.js'

interface DidsDoc {
    id: string
    events: GatekeeperEvent[]
}

// One queued operation. Each is its own document, because MongoDB limits a
// document to 16 MiB and a registry's queue can hold more than that. A queue
// is read in _id order.
interface QueueEntry {
    _id?: any
    registry: string
    op: Operation
}

// How a queue was stored before: all of a registry's operations in one document.
interface LegacyQueueDoc {
    id: string
    ops: Operation[]
}

const MONGO_NOT_STARTED_ERROR = 'Mongo not started. Call start() first.';

export default class DbMongo implements GatekeeperDb {
    private readonly dbName: string
    private client: MongoClient | null
    private db: Db | null

    constructor(dbName: string) {
        this.dbName = dbName;
        this.client = null
        this.db = null
    }

    private splitSuffix(did: string): string {
        if (!did) {
            throw new InvalidDIDError();
        }
        const suffix = did.split(':').pop();
        if (!suffix) {
            throw new InvalidDIDError();
        }
        return suffix;
    }

    async getCandidates(): Promise<Record<string, GatekeeperEvent[]>> {
        if (!this.db) throw new Error(MONGO_NOT_STARTED_ERROR);
        const rows = await this.db.collection<DidsDoc>('candidates').find({}).toArray();
        return Object.fromEntries(rows.map(row => [row.id, row.events]));
    }

    async getCandidatesFor(dids: string[]): Promise<Record<string, GatekeeperEvent[]>> {
        if (!this.db) throw new Error(MONGO_NOT_STARTED_ERROR);
        if (!dids.length) return {};
        const rows = await this.db.collection<DidsDoc>('candidates').find({ id: { $in: dids } }).toArray();
        return Object.fromEntries(rows.map(row => [row.id, row.events]));
    }

    async getCandidateDIDs(): Promise<string[]> {
        if (!this.db) throw new Error(MONGO_NOT_STARTED_ERROR);
        const rows = await this.db.collection<DidsDoc>('candidates').find({}, { projection: { id: 1 } }).toArray();
        return rows.map(row => row.id);
    }

    async setCandidates(did: string, events: GatekeeperEvent[]): Promise<void> {
        if (!this.db) throw new Error(MONGO_NOT_STARTED_ERROR);
        await this.db.collection<DidsDoc>('candidates').updateOne({ id: did },
            { $set: { events } }, { upsert: true });
    }

    async start(): Promise<void> {
        this.client = new MongoClient(process.env.ARCHON_MONGODB_URL || 'mongodb://localhost:27017');
        await this.client.connect();
        this.db = this.client.db(this.dbName);
        await this.db.collection('candidates').createIndex({ id: 1 }, { unique: true });
        await this.db.collection('dids').createIndex({ id: 1 });
        await this.db.collection('blocks').createIndex({ registry: 1, height: -1 });  // for latest and height lookups
        await this.db.collection('blocks').createIndex({ registry: 1, hash: 1 }, { unique: true });  // for hash lookup
        await this.db.collection('operations').createIndex({ opid: 1 }, { unique: true });
        await this.db.collection('queue').createIndex({ registry: 1, _id: 1 });
        await this.moveLegacyQueues();
    }

    // Moves each queue stored as one document into entries of its own. An
    // entry's _id is fixed by its registry and place, so a move that stopped
    // part way is finished on the next start without queueing anything twice.
    // String _ids sort before generated ones, so moved operations stay first.
    private async moveLegacyQueues(): Promise<void> {
        const queue = this.db!.collection('queue');
        const legacy = await queue.find({ ops: { $exists: true } }).toArray() as unknown as LegacyQueueDoc[];

        for (const doc of legacy) {
            const ops = Array.isArray(doc.ops) ? doc.ops : [];

            if (ops.length > 0) {
                await queue.bulkWrite(ops.map((op, index) => ({
                    replaceOne: {
                        filter: { _id: `${doc.id}/${String(index).padStart(10, '0')}` as any },
                        replacement: { registry: doc.id, op },
                        upsert: true,
                    },
                })), { ordered: true });
            }

            await queue.deleteOne({ id: doc.id, ops: { $exists: true } });
        }
    }

    async stop(): Promise<void> {
        if (this.client) {
            await this.client.close()
            this.client = null
            this.db = null
        }
    }

    async resetDb(): Promise<void> {
        if (!this.db) {
            throw new Error(MONGO_NOT_STARTED_ERROR)
        }

        await this.db.collection('candidates').deleteMany({});
        await this.db.collection('dids').deleteMany({});
        await this.db.collection('queue').deleteMany({});
        await this.db.collection('operations').deleteMany({});
    }

    async addEvent(did: string, event: GatekeeperEvent): Promise<number> {
        if (!this.db) {
            throw new Error(MONGO_NOT_STARTED_ERROR)
        }

        const id = this.splitSuffix(did);

        // Store operation separately if present
        if (event.opid && event.operation) {
            await this.addOperation(event.opid, event.operation);
        }

        // Strip operation and store only opid reference
        const { operation, ...strippedEvent } = event;

        const result = await this.db.collection<DidsDoc>('dids').updateOne(
            { id },
            {
                $push: {
                    events: { $each: [strippedEvent as GatekeeperEvent] }
                }
            },
            { upsert: true }
        );

        // Return how many docs were modified
        return result.modifiedCount + (result.upsertedCount ?? 0)
    }

    async setEvents(did: string, events: GatekeeperEvent[]): Promise<void> {
        if (!this.db) {
            throw new Error(MONGO_NOT_STARTED_ERROR)
        }

        const id = this.splitSuffix(did);

        // Update operations in ops collection if modified, then strip from events
        const strippedEvents: GatekeeperEvent[] = [];
        for (const event of events) {
            if (event.opid && event.operation) {
                await this.addOperation(event.opid, event.operation);
            }
            const { operation, ...stripped } = event;
            strippedEvents.push(stripped as GatekeeperEvent);
        }

        await this.db
            .collection<DidsDoc>('dids')
            .updateOne(
                { id },
                { $set: { events: strippedEvents } },
                { upsert: true }
            );
    }

    async getEvents(did: string): Promise<GatekeeperEvent[]> {
        if (!this.db) {
            throw new Error(MONGO_NOT_STARTED_ERROR)
        }

        const id = this.splitSuffix(did);

        try {
            const row = await this.db.collection('dids').findOne({ id });
            const events: GatekeeperEvent[] = row?.events ?? [];

            // Hydrate operations from ops collection
            const hydrated: GatekeeperEvent[] = [];
            for (const event of events) {
                if (event.operation) {
                    hydrated.push(event);
                } else if (event.opid) {
                    const operation = await this.getOperation(event.opid);
                    if (operation) {
                        hydrated.push({ ...event, operation });
                    } else {
                        hydrated.push(event);
                    }
                } else {
                    hydrated.push(event);
                }
            }
            return hydrated;
        }
        catch {
            return [];
        }
    }

    async deleteEvents(did: string): Promise<number> {
        if (!this.db) {
            throw new Error(MONGO_NOT_STARTED_ERROR)
        }

        const id = this.splitSuffix(did);

        const result = await this.db.collection('dids').deleteOne({ id });
        return result.deletedCount ?? 0
    }

    async getAllKeys(): Promise<string[]> {
        if (!this.db) {
            throw new Error(MONGO_NOT_STARTED_ERROR)
        }

        const rows = await this.db.collection('dids').find().toArray();
        return rows.map(row => row.id);
    }

    async queueOperation(registry: string, op: Operation): Promise<number> {
        if (!this.db) {
            throw new Error(MONGO_NOT_STARTED_ERROR)
        }

        const queue = this.db.collection<QueueEntry>('queue');
        await queue.insertOne({ registry, op });

        return queue.countDocuments({ registry });
    }

    async getQueue(registry: string): Promise<Operation[]> {
        if (!this.db) {
            throw new Error(MONGO_NOT_STARTED_ERROR)
        }

        try {
            const entries = await this.db.collection<QueueEntry>('queue')
                .find({ registry })
                .sort({ _id: 1 })
                .toArray();
            return entries.map(entry => entry.op);
        }
        catch {
            return [];
        }
    }

    async clearQueue(registry: string, batch: Operation[]): Promise<boolean> {
        if (!this.db) {
            throw new Error(MONGO_NOT_STARTED_ERROR)
        }

        try {
            const proofValues = batch
                .map(op => op.proof?.proofValue)
                .filter((p): p is string => !!p);

            if (proofValues.length === 0) {
                return true;
            }

            await this.db
                .collection<QueueEntry>('queue')
                .deleteMany({ registry, 'op.proof.proofValue': { $in: proofValues } } as any);

            return true;
        }
        catch (error) {
            console.error(error);
            return false;
        }
    }

    async removeBlocks(registry: string, fromHeight: number): Promise<void> {
        if (!this.db) throw new Error(MONGO_NOT_STARTED_ERROR);
        await this.db.collection('blocks').deleteMany({ registry, height: { $gte: fromHeight } });
    }

    async addBlock(registry: string, blockInfo: BlockInfo): Promise<boolean> {
        if (!this.db) {
            throw new Error(MONGO_NOT_STARTED_ERROR);
        }

        try {
            // Store block info in the "blocks" collection
            await this.db.collection('blocks').updateOne(
                { registry, hash: blockInfo.hash },
                { $set: blockInfo },
                { upsert: true }
            );

            return true;
        } catch (error) {
            return false;
        }
    }

    async getBlock(registry: string, blockId?: BlockId): Promise<BlockInfo | null> {
        if (!this.db) {
            throw new Error(MONGO_NOT_STARTED_ERROR);
        }

        try {
            const blocks = this.db.collection<BlockInfo>('blocks');

            let query: Record<string, any>;

            if (blockId === undefined) {
                // Get block with max height
                query = { registry };
                return await blocks
                    .find(query)
                    .sort({ height: -1 })
                    .limit(1)
                    .next();  // more efficient than toArray()[0]
            }

            if (typeof blockId === 'number') {
                query = { registry, height: blockId };
            } else {
                query = { registry, hash: blockId };
            }

            return await blocks.findOne(query);
        } catch (error) {
            return null;
        }
    }

    async addOperation(opid: string, op: Operation): Promise<void> {
        if (!this.db) {
            throw new Error(MONGO_NOT_STARTED_ERROR);
        }

        await this.db.collection('operations').updateOne(
            { opid },
            { $set: { opid, ...op } },
            { upsert: true }
        );
    }

    async getOperation(opid: string): Promise<Operation | null> {
        if (!this.db) {
            throw new Error(MONGO_NOT_STARTED_ERROR);
        }

        const doc = await this.db.collection('operations').findOne(
            { opid },
            { projection: { _id: 0, opid: 0 } }
        );

        return doc as Operation | null;
    }
}
