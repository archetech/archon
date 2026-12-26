import fs from 'fs';
import path from 'path';
import type { OwnedEntry, OwnedState, OwnedStore, StoredWallet } from '../types.js';
import { AbstractBase } from './abstract-base.js';
import { DatabaseSync } from 'node:sqlite';

// The owned-asset entries are rows of their own table beside the wallet table,
// and the store state is one row of another. The Python SqliteWalletStore uses
// the same tables, so either CLI reads the store the other wrote.
export default class WalletSQLite extends AbstractBase implements OwnedStore {
    private readonly walletName: string;
    private db: DatabaseSync | null;
    readonly owned: OwnedStore = this;

    static async create(walletFileName: string = 'wallet.db', dataFolder: string = 'data'): Promise<WalletSQLite> {
        const wallet = new WalletSQLite(walletFileName, dataFolder);
        await wallet.connect();
        return wallet;
    }

    constructor(walletFileName: string = 'wallet.db', dataFolder: string = 'data') {
        super();
        // An absolute path is a location, not a name to hang under dataFolder:
        // joining it would give `data//home/you/...`, which opens nothing
        // anyone asked for. Callers in this repo split a path first, so this
        // guards the published constructor against being handed one whole.
        this.walletName = path.isAbsolute(walletFileName)
            ? walletFileName
            : path.join(dataFolder, walletFileName);
        this.db = null
    }

    async connect(): Promise<void> {
        if (this.db) {
            return;
        }

        // The JSON backend creates its folder; DatabaseSync reports
        // SQLITE_CANTOPEN rather than creating one.
        fs.mkdirSync(path.dirname(this.walletName), { recursive: true });
        this.db = new DatabaseSync(this.walletName);

        this.db.exec(`
            CREATE TABLE IF NOT EXISTS wallet (
                id INTEGER PRIMARY KEY,
                data TEXT NOT NULL
            )
        `);
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS wallet_owned (
                prefix TEXT NOT NULL,
                entry TEXT NOT NULL,
                value TEXT NOT NULL,
                PRIMARY KEY (prefix, entry)
            )
        `);
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS wallet_owned_state (
                id INTEGER PRIMARY KEY,
                data TEXT NOT NULL
            )
        `);
    }

    private async connected(): Promise<DatabaseSync> {
        await this.connect();
        if (!this.db) {
            throw new Error('DB failed to connect.');
        }
        return this.db;
    }

    // Runs `work` in one transaction, so a failure part way writes nothing.
    private transaction(db: DatabaseSync, work: () => void): void {
        db.exec('BEGIN IMMEDIATE');
        try {
            work();
            db.exec('COMMIT');
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
    }

    async getOwnedState(): Promise<OwnedState | null> {
        const db = await this.connected();
        const row = db.prepare('SELECT data FROM wallet_owned_state WHERE id = 1').get();
        return row ? JSON.parse(String(row.data)) : null;
    }

    async setOwnedState(state: OwnedState): Promise<void> {
        const db = await this.connected();
        db.prepare('INSERT OR REPLACE INTO wallet_owned_state (id, data) VALUES (1, ?)')
            .run(JSON.stringify({ fingerprint: state.fingerprint, complete: state.complete }));
    }

    async addOwned(entries: OwnedEntry[]): Promise<void> {
        const db = await this.connected();
        const insert = db.prepare('INSERT OR IGNORE INTO wallet_owned (prefix, entry, value) VALUES (?, ?, ?)');
        this.transaction(db, () => {
            for (const { prefix, entry, value } of entries) {
                insert.run(prefix, entry, value);
            }
        });
    }

    async removeOwned(prefix: string, entries: string[]): Promise<void> {
        const db = await this.connected();
        const remove = db.prepare('DELETE FROM wallet_owned WHERE prefix = ? AND entry = ?');
        this.transaction(db, () => {
            for (const entry of entries) {
                remove.run(prefix, entry);
            }
        });
    }

    async listOwned(prefix: string): Promise<OwnedEntry[]> {
        const db = await this.connected();
        const rows = db.prepare('SELECT entry, value FROM wallet_owned WHERE prefix = ?').all(prefix);
        return rows.map(row => ({ prefix, entry: String(row.entry), value: String(row.value) }));
    }

    async listOwnedPrefixes(): Promise<string[]> {
        const db = await this.connected();
        return db.prepare('SELECT DISTINCT prefix FROM wallet_owned').all().map(row => String(row.prefix));
    }

    async removeOwnedPrefix(prefix: string): Promise<void> {
        const db = await this.connected();
        db.prepare('DELETE FROM wallet_owned WHERE prefix = ?').run(prefix);
    }

    async clearOwned(state: OwnedState): Promise<void> {
        const db = await this.connected();
        const data = JSON.stringify({ fingerprint: state.fingerprint, complete: state.complete });
        this.transaction(db, () => {
            db.exec('DELETE FROM wallet_owned');
            db.prepare('INSERT OR REPLACE INTO wallet_owned_state (id, data) VALUES (1, ?)').run(data);
        });
    }

    async disconnect(): Promise<void> {
        if (this.db) {
            this.db.close()
            this.db = null
        }
    }

    async saveWallet(wallet: StoredWallet, overwrite: boolean = false): Promise<boolean> {
        await this.connect();

        if (!this.db) {
            throw new Error('DB failed to connect.')
        }

        const exists = this.db.prepare('SELECT 1 FROM wallet LIMIT 1').get();
        if (exists && !overwrite) {
            return false;
        }

        // One transaction, so a failure between the delete and the insert
        // leaves the previous wallet rather than an empty table.
        this.db.exec('BEGIN IMMEDIATE');
        try {
            this.db.exec('DELETE FROM wallet');
            this.db.prepare('INSERT INTO wallet (data) VALUES (?)').run(JSON.stringify(wallet));
            this.db.exec('COMMIT');
        } catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
        return true;
    }

    async loadWallet(): Promise<StoredWallet | null> {
        await this.connect();

        if (!this.db) {
            throw new Error('DB failed to connect.')
        }

        const row = this.db.prepare('SELECT data FROM wallet LIMIT 1').get();
        if (!row) {
            return null;
        }

        return JSON.parse(String(row.data));
    }
}
