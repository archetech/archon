import type { OwnedEntry, OwnedState, OwnedStore } from '../types.js';

// The owned-asset store of a browser wallet, in an IndexedDB database of its
// own. The wallet itself stays where its backend keeps it (localStorage or
// chrome.storage.local); only the entries are here, because those two hold a
// few megabytes and IndexedDB's quota is a share of the disk.
//
// The database has two object stores: `entries`, whose records are
// { prefix, entry, value } keyed by [prefix, entry], and `state`, which holds
// the store's state under the key `state`. An array key sorts after every
// string, so [prefix] to [prefix, []] spans every entry of one prefix.
//
// The database is opened on first use, not when the store is constructed.
// When IndexedDB is missing, refuses to open or refuses a write, the
// operation rejects; the Keymaster then keeps a version 2 wallet with its
// lists, and tries the migration again at the next load.

const DB_VERSION = 1;
const ENTRIES = 'entries';
const STATE = 'state';
const STATE_KEY = 'state';

function prefixRange(prefix: string): IDBKeyRange {
    return IDBKeyRange.bound([prefix], [prefix, []]);
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
    });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
}

export default class OwnedIndexedDB implements OwnedStore {
    readonly dbName: string;
    private readonly factory?: IDBFactory;
    private opening?: Promise<IDBDatabase>;

    // `factory` defaults to the global indexedDB, read when the database is
    // first opened.
    constructor(dbName: string, factory?: IDBFactory) {
        this.dbName = dbName;
        this.factory = factory;
    }

    private open(): Promise<IDBDatabase> {
        if (!this.opening) {
            this.opening = new Promise<IDBDatabase>((resolve, reject) => {
                const factory = this.factory ?? globalThis.indexedDB;
                if (!factory) {
                    reject(new Error('IndexedDB is not available'));
                    return;
                }
                const request = factory.open(this.dbName, DB_VERSION);
                request.onupgradeneeded = () => {
                    const db = request.result;
                    if (!db.objectStoreNames.contains(ENTRIES)) {
                        db.createObjectStore(ENTRIES, { keyPath: ['prefix', 'entry'] });
                    }
                    if (!db.objectStoreNames.contains(STATE)) {
                        db.createObjectStore(STATE);
                    }
                };
                request.onsuccess = () => {
                    const db = request.result;
                    // Another page opening a newer version, or the database
                    // being deleted, closes this connection; the next
                    // operation opens it again.
                    db.onversionchange = () => {
                        db.close();
                        this.opening = undefined;
                    };
                    db.onclose = () => {
                        this.opening = undefined;
                    };
                    resolve(db);
                };
                request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
            });
            // A failed open is tried again by the next operation.
            this.opening.catch(() => {
                this.opening = undefined;
            });
        }
        return this.opening;
    }

    private async write(stores: string[], work: (tx: IDBTransaction) => void): Promise<void> {
        const db = await this.open();
        // Strict durability, where it is supported, so that entries are on
        // disk before the Keymaster saves a wallet that relies on them.
        const tx = db.transaction(stores, 'readwrite', { durability: 'strict' });
        const done = transactionDone(tx);
        work(tx);
        await done;
    }

    private async read<T>(store: string, query: (os: IDBObjectStore) => IDBRequest<T>): Promise<T> {
        const db = await this.open();
        const tx = db.transaction(store, 'readonly');
        return requestResult(query(tx.objectStore(store)));
    }

    async getOwnedState(): Promise<OwnedState | null> {
        const state = await this.read(STATE, os => os.get(STATE_KEY)) as OwnedState | undefined;
        return state ? { fingerprint: String(state.fingerprint), complete: !!state.complete } : null;
    }

    async setOwnedState(state: OwnedState): Promise<void> {
        await this.write([STATE], (tx) => {
            tx.objectStore(STATE).put({ fingerprint: state.fingerprint, complete: state.complete }, STATE_KEY);
        });
    }

    async addOwned(entries: OwnedEntry[]): Promise<void> {
        if (entries.length === 0) {
            return;
        }
        await this.write([ENTRIES], (tx) => {
            const os = tx.objectStore(ENTRIES);
            for (const { prefix, entry, value } of entries) {
                // add() fails on a key that is there; that entry is kept as it
                // is, and the failure must not abort the transaction.
                const request = os.add({ prefix, entry, value });
                request.onerror = (event) => {
                    if (request.error?.name === 'ConstraintError') {
                        event.preventDefault();
                        event.stopPropagation();
                    }
                };
            }
        });
    }

    async removeOwned(prefix: string, entries: string[]): Promise<void> {
        if (entries.length === 0) {
            return;
        }
        await this.write([ENTRIES], (tx) => {
            const os = tx.objectStore(ENTRIES);
            for (const entry of entries) {
                os.delete([prefix, entry]);
            }
        });
    }

    async listOwned(prefix: string): Promise<OwnedEntry[]> {
        const records = await this.read(ENTRIES, os => os.getAll(prefixRange(prefix))) as OwnedEntry[];
        return records.map(({ entry, value }) => ({ prefix, entry, value }));
    }

    async listOwnedPrefixes(): Promise<string[]> {
        const db = await this.open();
        const tx = db.transaction(ENTRIES, 'readonly');
        const request = tx.objectStore(ENTRIES).openKeyCursor();
        const prefixes: string[] = [];
        return new Promise((resolve, reject) => {
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor) {
                    resolve(prefixes);
                    return;
                }
                const prefix = (cursor.key as [string, string])[0];
                prefixes.push(prefix);
                // Skip the rest of this prefix's entries.
                cursor.continue([prefix, []]);
            };
            request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
        });
    }

    async removeOwnedPrefix(prefix: string): Promise<void> {
        await this.write([ENTRIES], (tx) => {
            tx.objectStore(ENTRIES).delete(prefixRange(prefix));
        });
    }

    async clearOwned(state: OwnedState): Promise<void> {
        await this.write([ENTRIES, STATE], (tx) => {
            tx.objectStore(ENTRIES).clear();
            tx.objectStore(STATE).put({ fingerprint: state.fingerprint, complete: state.complete }, STATE_KEY);
        });
    }

    // Closes the connection; the next operation opens it again.
    async close(): Promise<void> {
        const opening = this.opening;
        this.opening = undefined;
        if (opening) {
            const db = await opening.catch(() => undefined);
            db?.close();
        }
    }
}
