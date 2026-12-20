import { Redis } from 'ioredis';
import { randomBytes } from 'crypto';
import type { DrawbridgeStore, MacaroonRecord, PaymentRecord, RateLimitResult } from './types.js';

function safeJsonParse<T>(value: string | undefined, fallback: T): T {
    if (!value) return fallback;
    try {
        return JSON.parse(value);
    } catch {
        return fallback;
    }
}

const PREFIX = 'drawbridge';

export class RedisStore implements DrawbridgeStore {
    private redis: InstanceType<typeof Redis>;

    constructor(redisUrl?: string) {
        this.redis = new Redis(redisUrl || process.env.ARCHON_REDIS_URL || 'redis://localhost:6379');
    }

    async saveMacaroon(record: MacaroonRecord): Promise<void> {
        const key = `${PREFIX}:macaroon:${record.id}`;
        await this.redis.hmset(key, {
            id: record.id,
            did: record.did,
            scope: JSON.stringify(record.scope),
            createdAt: String(record.createdAt),
            expiresAt: String(record.expiresAt),
            maxUses: String(record.maxUses),
            currentUses: String(record.currentUses),
            paymentHash: record.paymentHash,
            revoked: record.revoked ? '1' : '0',
        });

        const ttl = record.expiresAt - Math.floor(Date.now() / 1000);
        if (ttl > 0) {
            await this.redis.expire(key, ttl + 3600); // Extra hour buffer
        }
    }

    async getMacaroon(id: string): Promise<MacaroonRecord | null> {
        const key = `${PREFIX}:macaroon:${id}`;
        const data = await this.redis.hgetall(key);

        if (!data || !data.id) {
            return null;
        }

        return {
            id: data.id,
            did: data.did,
            scope: safeJsonParse<string[]>(data.scope, []),
            createdAt: parseInt(data.createdAt, 10),
            expiresAt: parseInt(data.expiresAt, 10),
            maxUses: parseInt(data.maxUses, 10),
            currentUses: parseInt(data.currentUses, 10),
            paymentHash: data.paymentHash,
            revoked: data.revoked === '1',
        };
    }

    async revokeMacaroon(id: string): Promise<void> {
        const key = `${PREFIX}:macaroon:${id}`;
        await this.redis.hset(key, 'revoked', '1');
    }

    async reserveUsage(id: string, maxUses: number): Promise<boolean> {
        const key = `${PREFIX}:macaroon:${id}`;

        // Compare and increment in one script, so that concurrent requests
        // with a single-use macaroon cannot all read a count of zero.
        const luaScript = `
            local key = KEYS[1]
            local maxUses = tonumber(ARGV[1])

            if redis.call('EXISTS', key) == 0 then
                return 0
            end

            local current = tonumber(redis.call('HGET', key, 'currentUses') or '0') or 0
            if maxUses > 0 and current >= maxUses then
                return 0
            end

            redis.call('HINCRBY', key, 'currentUses', 1)
            return 1
        `;

        const result = await this.redis.eval(luaScript, 1, key, String(maxUses)) as number;
        return result === 1;
    }

    async releaseUsage(id: string): Promise<void> {
        const key = `${PREFIX}:macaroon:${id}`;

        // Never below zero, and never recreate a record that has expired.
        const luaScript = `
            local key = KEYS[1]
            if redis.call('EXISTS', key) == 0 then
                return 0
            end
            local current = tonumber(redis.call('HGET', key, 'currentUses') or '0') or 0
            if current > 0 then
                redis.call('HINCRBY', key, 'currentUses', -1)
            end
            return 1
        `;

        await this.redis.eval(luaScript, 1, key);
    }

    async savePayment(record: PaymentRecord): Promise<void> {
        const key = `${PREFIX}:payment:${record.id}`;
        await this.redis.hmset(key, {
            id: record.id,
            did: record.did,
            method: record.method,
            paymentHash: record.paymentHash,
            amountSat: String(record.amountSat),
            createdAt: String(record.createdAt),
            macaroonId: record.macaroonId,
            scope: record.scope ? JSON.stringify(record.scope) : '',
        });

        // Add to DID's payment index
        const didKey = `${PREFIX}:payments:did:${record.did}`;
        await this.redis.zadd(didKey, record.createdAt, record.id);
    }

    async getPayment(id: string): Promise<PaymentRecord | null> {
        const key = `${PREFIX}:payment:${id}`;
        const data = await this.redis.hgetall(key);

        if (!data || !data.id) {
            return null;
        }

        return {
            id: data.id,
            did: data.did,
            method: data.method as PaymentRecord['method'],
            paymentHash: data.paymentHash,
            amountSat: parseInt(data.amountSat, 10),
            createdAt: parseInt(data.createdAt, 10),
            macaroonId: data.macaroonId,
            scope: data.scope ? safeJsonParse<string[] | undefined>(data.scope, undefined) : undefined,
        };
    }

    async getPaymentsByDid(did: string): Promise<PaymentRecord[]> {
        const didKey = `${PREFIX}:payments:did:${did}`;
        const ids = await this.redis.zrange(didKey, 0, -1);

        const payments: PaymentRecord[] = [];
        for (const id of ids) {
            const payment = await this.getPayment(id);
            if (payment) {
                payments.push(payment);
            }
        }

        return payments;
    }

    async checkRateLimit(did: string, maxRequests: number, windowSeconds: number): Promise<RateLimitResult> {
        const key = `${PREFIX}:ratelimit:${did}`;
        const now = Math.floor(Date.now() / 1000);
        const windowStart = now - windowSeconds;

        await this.redis.zremrangebyscore(key, '-inf', windowStart);

        const count = await this.redis.zcard(key);
        const remaining = Math.max(0, maxRequests - count);
        const allowed = count < maxRequests;

        const oldest = await this.redis.zrange(key, 0, 0, 'WITHSCORES');
        const resetAt = oldest.length >= 2 ? parseInt(oldest[1], 10) + windowSeconds : now + windowSeconds;

        return { allowed, remaining, resetAt };
    }


    async checkAndRecordRequest(did: string, maxRequests: number, windowSeconds: number): Promise<RateLimitResult> {
        const key = `${PREFIX}:ratelimit:${did}`;
        const now = Math.floor(Date.now() / 1000);
        const member = `${now}-${randomBytes(8).toString('hex')}`;

        // Atomic check-and-record via Lua to avoid race conditions
        const luaScript = `
            local key = KEYS[1]
            local windowStart = tonumber(ARGV[1])
            local now = tonumber(ARGV[2])
            local maxReqs = tonumber(ARGV[3])
            local member = ARGV[4]
            local windowSecs = tonumber(ARGV[5])

            redis.call('ZREMRANGEBYSCORE', key, '-inf', windowStart)
            local count = redis.call('ZCARD', key)

            if count < maxReqs then
                redis.call('ZADD', key, now, member)
                redis.call('EXPIRE', key, windowSecs)
                count = count + 1
                local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
                local resetAt = (oldest[2] and tonumber(oldest[2]) + windowSecs) or (now + windowSecs)
                return {1, count, resetAt}
            else
                redis.call('EXPIRE', key, windowSecs)
                local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
                local resetAt = (oldest[2] and tonumber(oldest[2]) + windowSecs) or (now + windowSecs)
                return {0, count, resetAt}
            end
        `;

        const windowStart = now - windowSeconds;
        const result = await this.redis.eval(
            luaScript, 1, key,
            String(windowStart), String(now), String(maxRequests), member, String(windowSeconds)
        ) as number[];

        const allowed = result[0] === 1;
        const count = result[1];
        const resetAt = result[2];
        const remaining = Math.max(0, maxRequests - count);

        return allowed ? { allowed, remaining, resetAt, member } : { allowed, remaining, resetAt };
    }

    async releaseRequest(did: string, member: string): Promise<void> {
        await this.redis.zrem(`${PREFIX}:ratelimit:${did}`, member);
    }

    // Fixed-window cost budget. A sorted set is the right shape for counting
    // requests, but not for spending a budget: this is a counter that a caller
    // charges by an arbitrary amount, so a deposit can cost its size in bytes.
    async checkAndRecordCost(key: string, cost: number, maxCost: number, windowSeconds: number): Promise<RateLimitResult> {
        const redisKey = `${PREFIX}:ratecost:${key}`;
        const now = Math.floor(Date.now() / 1000);

        const luaScript = `
            local key = KEYS[1]
            local cost = tonumber(ARGV[1])
            local maxCost = tonumber(ARGV[2])
            local windowSecs = tonumber(ARGV[3])

            local spent = redis.call('INCRBY', key, cost)
            if spent == cost then
                redis.call('EXPIRE', key, windowSecs)
            end

            local ttl = redis.call('TTL', key)
            if ttl < 0 then
                ttl = windowSecs
            end

            if spent > maxCost then
                return {0, spent, ttl}
            end

            return {1, spent, ttl}
        `;

        const result = await this.redis.eval(
            luaScript, 1, redisKey,
            String(cost), String(maxCost), String(windowSeconds)
        ) as number[];

        return {
            allowed: result[0] === 1,
            remaining: Math.max(0, maxCost - result[1]),
            resetAt: now + result[2],
        };
    }

    async disconnect(): Promise<void> {
        await this.redis.quit();
    }
}
