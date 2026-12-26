import type { OwnedEntry, OwnedState, OwnedStore, StoredWallet } from '../types.js';
import { AbstractBase } from './abstract-base.js';
import { Redis } from 'ioredis'

// The owned-asset entries of each identity are a hash at `<walletKey>:owned:<prefix>`,
// from entry to value, and the store's state is JSON at `<walletKey>:owned-state`.
// The Python RedisWalletStore uses the same keys.
export default class WalletRedis extends AbstractBase implements OwnedStore {
    private readonly walletKey: string;
    private readonly url: string;
    private redis: Redis | null
    readonly owned: OwnedStore = this;

    public static async create(walletKey: string = 'wallet'): Promise<WalletRedis> {
        const wallet = new WalletRedis(walletKey);
        await wallet.connect();
        return wallet;
    }

    constructor(walletKey: string = 'wallet') {
        super();
        this.url = process.env.ARCHON_REDIS_URL || 'redis://localhost:6379';
        this.walletKey = walletKey;
        this.redis = null
    }

    async connect(): Promise<void> {
        this.redis = new Redis(this.url);
    }

    async disconnect() {
        if (this.redis) {
            await this.redis.quit()
            this.redis = null
        }
    }

    async saveWallet(wallet: StoredWallet, overwrite: boolean = false): Promise<boolean> {
        if (!this.redis) {
            throw new Error('Redis is not connected. Call connect() first or use WalletRedis.create().')
        }

        const exists = await this.redis.exists(this.walletKey);
        if (exists && !overwrite) {
            return false;
        }

        await this.redis.set(this.walletKey, JSON.stringify(wallet));
        return true;
    }

    async loadWallet(): Promise<StoredWallet | null> {
        if (!this.redis) {
            throw new Error('Redis is not connected. Call connect() first or use WalletRedis.create().')
        }

        const walletJson = await this.redis.get(this.walletKey);
        if (!walletJson) {
            return null;
        }

        return JSON.parse(walletJson);
    }

    private client(): Redis {
        if (!this.redis) {
            throw new Error('Redis is not connected. Call connect() first or use WalletRedis.create().')
        }
        return this.redis;
    }

    private get stateKey(): string {
        return `${this.walletKey}:owned-state`;
    }

    private prefixKey(prefix: string): string {
        return `${this.walletKey}:owned:${prefix}`;
    }

    // Every key of an identity's entries. SCAN reads the keyspace in pages, so
    // it does not block the server the way KEYS would.
    private async prefixKeys(): Promise<string[]> {
        const redis = this.client();
        const pattern = `${this.walletKey.replace(/[*?[\]\\]/g, '\\$&')}:owned:*`;
        const keys: string[] = [];
        let cursor = '0';
        do {
            const [next, found] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 1000);
            keys.push(...found);
            cursor = next;
        } while (cursor !== '0');
        return keys;
    }

    async getOwnedState(): Promise<OwnedState | null> {
        const data = await this.client().get(this.stateKey);
        return data ? JSON.parse(data) : null;
    }

    async setOwnedState(state: OwnedState): Promise<void> {
        await this.client().set(this.stateKey, JSON.stringify({ fingerprint: state.fingerprint, complete: state.complete }));
    }

    async addOwned(entries: OwnedEntry[]): Promise<void> {
        if (entries.length === 0) {
            return;
        }
        const pipeline = this.client().pipeline();
        for (const { prefix, entry, value } of entries) {
            pipeline.hsetnx(this.prefixKey(prefix), entry, value);
        }
        const results = await pipeline.exec();
        for (const [error] of results ?? []) {
            if (error) {
                throw error;
            }
        }
    }

    async removeOwned(prefix: string, entries: string[]): Promise<void> {
        if (entries.length > 0) {
            await this.client().hdel(this.prefixKey(prefix), ...entries);
        }
    }

    async listOwned(prefix: string): Promise<OwnedEntry[]> {
        const found = await this.client().hgetall(this.prefixKey(prefix));
        return Object.entries(found).map(([entry, value]) => ({ prefix, entry, value }));
    }

    async listOwnedPrefixes(): Promise<string[]> {
        const start = `${this.walletKey}:owned:`.length;
        return (await this.prefixKeys()).map(key => key.slice(start));
    }

    async removeOwnedPrefix(prefix: string): Promise<void> {
        await this.client().del(this.prefixKey(prefix));
    }

    async clearOwned(state: OwnedState): Promise<void> {
        const keys = await this.prefixKeys();
        if (keys.length > 0) {
            await this.client().del(...keys);
        }
        await this.setOwnedState(state);
    }
}
