import { Redis } from 'ioredis';
import { InvalidDIDError } from '@didcid/common/errors';
import { GatekeeperDb, GatekeeperEvent, Operation, BlockId, BlockInfo } from '../types.js'

const REDIS_NOT_STARTED_ERROR = 'Redis not started. Call start() first.';

// Keys examined per SCAN step: large enough to keep round trips few, small
// enough that no step holds Redis for long.
const SCAN_COUNT = 10_000;

export default class DbRedis implements GatekeeperDb {
    private readonly dbName: string;
    private redis: Redis | null;

    private _lock: Promise<void> = Promise.resolve();
    private runExclusive<T>(fn: () => Promise<T> | T): Promise<T> {
        const run = async () => await fn();
        const chained = this._lock.then(run, run);
        this._lock = chained.then(() => undefined, () => undefined);
        return chained;
    }

    constructor(dbName: string) {
        this.dbName = dbName;
        this.redis = null;
    }

    async getCandidates(): Promise<Record<string, GatekeeperEvent[]>> {
        if (!this.redis) throw new Error(REDIS_NOT_STARTED_ERROR);
        const rows = await this.redis.hgetall(`${this.dbName}/candidates`);
        return Object.fromEntries(Object.entries(rows).map(([did, events]) => [did, JSON.parse(events)]));
    }

    async getCandidatesFor(dids: string[]): Promise<Record<string, GatekeeperEvent[]>> {
        if (!this.redis) throw new Error(REDIS_NOT_STARTED_ERROR);
        if (!dids.length) return {};
        const rows = await this.redis.hmget(`${this.dbName}/candidates`, ...dids);
        return Object.fromEntries(dids.flatMap((did, index) => rows[index] === null ? [] : [[did, JSON.parse(rows[index]!)]]));
    }

    async getCandidateDIDs(): Promise<string[]> {
        if (!this.redis) throw new Error(REDIS_NOT_STARTED_ERROR);
        return this.redis.hkeys(`${this.dbName}/candidates`);
    }

    async setCandidates(did: string, events: GatekeeperEvent[]): Promise<void> {
        if (!this.redis) throw new Error(REDIS_NOT_STARTED_ERROR);
        await this.redis.hset(`${this.dbName}/candidates`, did, JSON.stringify(events));
    }

    async start(): Promise<void> {
        const url = process.env.ARCHON_REDIS_URL || 'redis://localhost:6379';
        this.redis = new Redis(url);
    }

    async stop(): Promise<void> {
        if (this.redis) {
            await this.redis.quit()
            this.redis = null
        }
    }

    async resetDb(): Promise<number> {
        if (!this.redis) {
            throw new Error(REDIS_NOT_STARTED_ERROR)
        }

        let cursor = '0';
        let totalDeleted = 0;
        do {
            // Scan for keys that match the pattern
            const [newCursor, keys] = await this.redis.scan(cursor, 'MATCH', `${this.dbName}/*`, 'COUNT', 1000);
            cursor = newCursor;

            if (keys.length > 0) {
                // Delete the keys found
                const deletedCount = await this.redis.del(...keys);
                totalDeleted += deletedCount; // Increment the total count
            }
        } while (cursor !== '0'); // Continue scanning until cursor returns to 0

        return totalDeleted;
    }

    async addEvent(did: string, event: GatekeeperEvent): Promise<number> {
        if (!this.redis) {
            throw new Error(REDIS_NOT_STARTED_ERROR)
        }

        // Store operation separately if present
        if (event.opid && event.operation) {
            await this.addOperation(event.opid, event.operation);
        }

        const key = this.didKey(did);
        // Strip operation and store only opid reference
        const { operation, ...strippedEvent } = event;
        const val = JSON.stringify(strippedEvent);

        return this.redis.rpush(key, val);
    }

    async setEvents(did: string, events: GatekeeperEvent[]): Promise<void> {
        if (!this.redis) {
            throw new Error(REDIS_NOT_STARTED_ERROR)
        }

        const key = this.didKey(did);

        // Update operations in ops store if modified, then strip from events
        const payloads: string[] = [];
        const operations: [string, string][] = [];
        for (const event of events) {
            if (event.opid && event.operation) {
                operations.push([this.operationKey(event.opid), JSON.stringify(event.operation)]);
            }
            const { operation, ...stripped } = event;
            payloads.push(JSON.stringify(stripped));
        }

        // The lock orders the transactions. Redis applies one connection's
        // transactions in the order they are sent, so the lock is released
        // once this one is sent, and concurrent writes do not wait for each
        // other's replies.
        let sent: Promise<unknown> | undefined;
        await this.runExclusive(() => {
            const multi = this.redis!.multi();
            for (const [opKey, op] of operations) {
                multi.set(opKey, op);
            }
            multi.del(key);
            if (payloads.length) {
                multi.rpush(key, ...payloads);
            }
            sent = multi.exec();
        });
        await sent;
    }

    private didKey(did: string): string {
        if (!did) {
            throw new InvalidDIDError();
        }
        const id = did.split(':').pop();
        if (!id) {
            throw new InvalidDIDError();
        }
        return `${this.dbName}/dids/${id}`;
    }

    async getEvents(did: string): Promise<GatekeeperEvent[]> {
        if (!this.redis) {
            throw new Error(REDIS_NOT_STARTED_ERROR)
        }

        const rawEvents = await this.redis.lrange(this.didKey(did), 0, -1);
        const events: GatekeeperEvent[] = rawEvents.map(event => JSON.parse(event));

        // Hydrate operations from ops store, in one request
        const missing = events.filter(event => !event.operation && event.opid);
        const stored = missing.length
            ? await this.redis.mget(missing.map(event => this.operationKey(event.opid!)))
            : [];
        const operations = new Map(missing.map((event, index) => [event, stored[index]]));
        return events.map(event => {
            const json = operations.get(event);
            const operation = json ? JSON.parse(json) : null;
            return operation ? { ...event, operation } : event;
        });
    }

    async deleteEvents(did: string): Promise<number> {
        if (!this.redis) {
            throw new Error(REDIS_NOT_STARTED_ERROR)
        }

        if (!did) {
            throw new InvalidDIDError();
        }

        return this.redis.del(this.didKey(did));
    }

    async getAllKeys(): Promise<string[]> {
        if (!this.redis) {
            throw new Error(REDIS_NOT_STARTED_ERROR)
        }

        // KEYS would block Redis while it walks every key in the database,
        // block checkpoints included, not only DIDs; SCAN takes it in steps
        // that each block briefly (#1407). SCAN may repeat a key.
        const ids = new Set<string>();
        let cursor = '0';
        do {
            const [next, keys] = await this.redis.scan(cursor, 'MATCH', `${this.dbName}/dids/*`, 'COUNT', SCAN_COUNT);
            cursor = next;
            for (const key of keys) {
                ids.add(key.split('/').pop() || '');
            }
        } while (cursor !== '0');
        return [...ids];
    }

    private queueKey(registry: string): string {
        return `${this.dbName}/registry/${registry}/queue`;
    }

    async queueOperation(registry: string, op: Operation): Promise<number> {
        if (!this.redis) {
            throw new Error(REDIS_NOT_STARTED_ERROR)
        }

        const queueKey = this.queueKey(registry);
        return this.redis.rpush(queueKey, JSON.stringify(op));
    }

    async getQueue(registry: string): Promise<Operation[]> {
        if (!this.redis) {
            throw new Error(REDIS_NOT_STARTED_ERROR)
        }

        try {
            const queueKey = this.queueKey(registry);
            const ops = await this.redis.lrange(queueKey, 0, -1);
            return ops.map(op => JSON.parse(op));
        } catch {
            return [];
        }
    }

    async clearQueue(registry: string, batch: Operation[]): Promise<boolean> {
        if (!this.redis) {
            throw new Error(REDIS_NOT_STARTED_ERROR)
        }

        const proofValues = batch
            .map(op => op.proof?.proofValue)
            .filter((p): p is string => !!p);

        if (proofValues.length === 0) {
            return true;
        }

        const key = this.queueKey(registry);

        const script = `
                      local key = KEYS[1]
                      local n   = tonumber(ARGV[1])
                      local want = {}
                      for i=1,n do
                        want[ARGV[i + 1]] = true
                      end
                      local function wanted(raw)
                        local ok, obj = pcall(cjson.decode, raw)
                        return ok and obj and obj.proof and obj.proof.proofValue and want[obj.proof.proofValue]
                      end
                      -- A mediator clears what it took from the head of the queue, in
                      -- order. When the first n entries are exactly the ones asked for,
                      -- trim them without reading the rest. Anything else, a repeated
                      -- entry included, is filtered below.
                      local head = redis.call('LRANGE', key, 0, n - 1)
                      local leading = 0
                      for i=1,#head do
                        local ok, obj = pcall(cjson.decode, head[i])
                        if ok and obj and obj.proof and obj.proof.proofValue == ARGV[i + 1] then
                          leading = leading + 1
                        else
                          break
                        end
                      end
                      if leading == n then
                        redis.call('LTRIM', key, n, -1)
                        return n
                      end
                      local list = redis.call('LRANGE', key, 0, -1)
                      if #list == 0 then return 0 end
                      local keep = {}
                      for i=1,#list do
                        if not wanted(list[i]) then keep[#keep + 1] = list[i] end
                      end
                      -- One call cannot carry more than a few thousand arguments,
                      -- and a script that fails after DEL has lost the queue.
                      redis.call('DEL', key)
                      for i=1,#keep,5000 do
                        redis.call('RPUSH', key, unpack(keep, i, math.min(i + 4999, #keep)))
                      end
                      return #list - #keep
                    `;

        try {
            await this.redis!.eval(script, 1, key, proofValues.length.toString(), ...proofValues);
            return true;
        } catch (e) {
            console.error(e);
            return false;
        }
    }

    private blockKey(registry: string, hash: string): string {
        return `${this.dbName}/registry/${registry}/blocks/${hash}`;
    }

    private heightMapKey(registry: string): string {
        return `${this.dbName}/registry/${registry}/heightMap`;
    }

    private maxHeightKey(registry: string): string {
        return `${this.dbName}/registry/${registry}/maxHeight`;
    }

    private operationKey(opid: string): string {
        return `${this.dbName}/ops/${opid}`;
    }


    async removeBlocks(registry: string, fromHeight: number): Promise<void> {
        if (!this.redis) throw new Error(REDIS_NOT_STARTED_ERROR);
        const heights = await this.redis.hgetall(this.heightMapKey(registry));
        const transaction = this.redis.multi();
        let cursor = '0';
        do {
            const [next, keys] = await this.redis.scan(cursor, 'MATCH', this.blockKey(registry, '*'), 'COUNT', 100);
            cursor = next;
            if (keys.length) {
                const bodies = await this.redis.mget(...keys);
                bodies.forEach((body, index) => {
                    if (body && JSON.parse(body).height >= fromHeight) transaction.del(keys[index]);
                });
            }
        } while (cursor !== '0');
        let maxHeight = -1;
        for (const [height, hash] of Object.entries(heights)) {
            if (Number(height) >= fromHeight) {
                transaction.hdel(this.heightMapKey(registry), height);
                transaction.del(this.blockKey(registry, hash));
            } else maxHeight = Math.max(maxHeight, Number(height));
        }
        if (maxHeight < 0) transaction.del(this.maxHeightKey(registry));
        else transaction.set(this.maxHeightKey(registry), maxHeight);
        const result = await transaction.exec();
        if (!result || result.some(([error]) => error)) throw new Error('Failed to remove blocks');
    }

    async addBlock(registry: string, blockInfo: BlockInfo): Promise<boolean> {
        if (!this.redis) throw new Error(REDIS_NOT_STARTED_ERROR);
        const { hash, height } = blockInfo;

        if (!hash || height == null) {
            throw new Error(`Invalid blockInfo: ${JSON.stringify(blockInfo)}`);
        }

        const blockKey = this.blockKey(registry, hash);
        const heightMapKey = this.heightMapKey(registry);
        const maxHeightKey = this.maxHeightKey(registry);
        const maxHeight = await this.redis.get(maxHeightKey);
        const currentMaxHeight = maxHeight ? parseInt(maxHeight) : -1;

        try {
            await this.redis.multi()
                .set(blockKey, JSON.stringify(blockInfo))
                .hset(heightMapKey, height.toString(), hash)
                .set(maxHeightKey, Math.max(height, currentMaxHeight))
                .exec();
        } catch (error) {
            return false
        }

        return true;
    }

    async getBlock(registry: string, blockId?: BlockId): Promise<BlockInfo | null> {
        if (!this.redis) {
            throw new Error(REDIS_NOT_STARTED_ERROR);
        }

        try {
            let blockHash: string | null;

            if (blockId === undefined) {
                // No blockId provided → get latest by max height
                const maxHeightStr = await this.redis.get(this.maxHeightKey(registry));
                if (!maxHeightStr) return null;
                blockId = parseInt(maxHeightStr);
            }

            if (typeof blockId === 'number') {
                const heightMapKey = this.heightMapKey(registry);
                blockHash = await this.redis.hget(heightMapKey, blockId.toString());
            } else {
                blockHash = blockId;
            }

            if (!blockHash) return null;

            const blockKey = this.blockKey(registry, blockHash);
            const blockInfo = await this.redis.get(blockKey);

            return blockInfo ? JSON.parse(blockInfo) : null;
        } catch (error) {
            return null;
        }
    }

    async addOperation(opid: string, op: Operation): Promise<void> {
        if (!this.redis) {
            throw new Error(REDIS_NOT_STARTED_ERROR);
        }

        await this.redis.set(this.operationKey(opid), JSON.stringify(op));
    }

    async getOperation(opid: string): Promise<Operation | null> {
        if (!this.redis) {
            throw new Error(REDIS_NOT_STARTED_ERROR);
        }

        const json = await this.redis.get(this.operationKey(opid));
        return json ? JSON.parse(json) : null;
    }
}
