import type { OwnedEntry, OwnedState, OwnedStore, StoredWallet } from '../types.js';
import { AbstractBase } from './abstract-base.js';
import { MongoClient, Db, Collection } from 'mongodb'

interface OwnedDocument {
    _id: string;
    prefix?: string;
    entry?: string;
    value?: string;
    fingerprint?: string;
    complete?: boolean;
}

// The owned-asset entries are documents of a collection of their own,
// `<walletKey>-owned`, because the wallet is found with findOne({}) and an
// entry in its collection could be read or replaced as the wallet. The store's
// state is the document with _id `state` there.
export default class WalletMongo extends AbstractBase implements OwnedStore {
    private client: MongoClient;
    private db?: Db;
    private collection?: Collection;
    private ownedCollection?: Collection<OwnedDocument>;
    private dbName = 'keymaster'
    private readonly collectionName: string;
    readonly owned: OwnedStore = this;

    public static async create(): Promise<WalletMongo> {
        const wallet = new WalletMongo();
        await wallet.connect();
        return wallet;
    }

    constructor(walletKey: string = 'wallet') {
        super();
        const url = process.env.ARCHON_MONGODB_URL || 'mongodb://localhost:27017';
        this.client = new MongoClient(url);
        this.collectionName = walletKey;
    }

    async connect(): Promise<void> {
        await this.client.connect();
        this.db = this.client.db(this.dbName);
        this.collection = this.db.collection(this.collectionName);
        this.ownedCollection = this.db.collection<OwnedDocument>(`${this.collectionName}-owned`);
        await this.ownedCollection.createIndex({ prefix: 1 });
    }

    async disconnect(): Promise<void> {
        await this.client.close();
    }

    async saveWallet(wallet: Exclude<StoredWallet, null>, overwrite: boolean = false): Promise<boolean> {
        if (!this.collection) {
            throw new Error('Not connected to MongoDB. Call connect() first or use WalletMongo.create().')
        }

        const exists = await this.collection.findOne({});
        if (exists && !overwrite) {
            return false;
        }

        await this.collection.replaceOne({}, wallet, { upsert: true });
        return true;
    }

    async loadWallet(): Promise<StoredWallet | null> {
        if (!this.collection) {
            throw new Error('Not connected to MongoDB. Call connect() first or use WalletMongo.create().')
        }

        const wallet = await this.collection.findOne({});
        if (!wallet) {
            return null;
        }

        const { _id, ...rest } = wallet
        return rest as StoredWallet;
    }

    private entries(): Collection<OwnedDocument> {
        if (!this.ownedCollection) {
            throw new Error('Not connected to MongoDB. Call connect() first or use WalletMongo.create().')
        }
        return this.ownedCollection;
    }

    async getOwnedState(): Promise<OwnedState | null> {
        const state = await this.entries().findOne({ _id: 'state' });
        return state ? { fingerprint: state.fingerprint!, complete: !!state.complete } : null;
    }

    async setOwnedState(state: OwnedState): Promise<void> {
        await this.entries().replaceOne(
            { _id: 'state' },
            { fingerprint: state.fingerprint, complete: state.complete },
            { upsert: true },
        );
    }

    async addOwned(entries: OwnedEntry[]): Promise<void> {
        if (entries.length === 0) {
            return;
        }
        await this.entries().bulkWrite(entries.map(({ prefix, entry, value }) => ({
            updateOne: {
                filter: { _id: prefix + entry },
                update: { $setOnInsert: { prefix, entry, value } },
                upsert: true,
            },
        })), { ordered: false });
    }

    async removeOwned(prefix: string, entries: string[]): Promise<void> {
        if (entries.length > 0) {
            await this.entries().deleteMany({ _id: { $in: entries.map(entry => prefix + entry) } });
        }
    }

    async listOwned(prefix: string): Promise<OwnedEntry[]> {
        const found = await this.entries().find({ prefix }).toArray();
        return found.map(doc => ({ prefix, entry: doc.entry!, value: doc.value! }));
    }

    async listOwnedPrefixes(): Promise<string[]> {
        return (await this.entries().distinct('prefix', { prefix: { $exists: true } })) as string[];
    }

    async removeOwnedPrefix(prefix: string): Promise<void> {
        await this.entries().deleteMany({ prefix });
    }

    async clearOwned(state: OwnedState): Promise<void> {
        await this.entries().deleteMany({ prefix: { $exists: true } });
        await this.setOwnedState(state);
    }
}
