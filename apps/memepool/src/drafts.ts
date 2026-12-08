import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

// What a user has written in a composer and not published is a draft, kept in
// this browser's IndexedDB, one record for each composer, under the user's
// DID and the composer's key: `post`, `article` and `paper` for the timeline's
// composers, `<kind>:<relation>:<DID>` for one begun as a relation to a
// publication, `reply:<DID>` for a reply to a publication and `edit:<DID>` for
// an edit of one. A reload, a closed tab or a crash of the browser loses
// nothing that was stored. Drafts stay in the browser they were written in.
//
// Each change is a revision with a random name, and is written as made from
// the revision its composer last had. Two tabs can write one draft at once: a
// change made from a revision that is no longer the draft's is kept beside it
// (`others`), and the user chooses which text to keep, so neither tab writes
// over the other's.

export interface Draft {
    fields: Record<string, unknown>;
    revision: string;
    // When it was written, for showing only; nothing compares it.
    updated: string;
    // The version of the publication an edit's draft was made from.
    version?: string;
}

export interface DraftRecord {
    reader: string;
    key: string;
    current: Draft;
    // What other tabs wrote from a revision that was no longer the draft's.
    others: Draft[];
}

const DATABASE = 'memepool-drafts';
const STORE = 'drafts';
// How long after the last change a draft is written.
export const DRAFT_WRITE_MS = 500;

// A revision's name: 128 random bits in base64url.
export function newRevision(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(16));

    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// The draft once `draft`, made from `base`, is written to it. Exported, with
// the two below, for their tests.
export function written(record: DraftRecord | undefined, reader: string, key: string, draft: Draft, base: string | undefined): DraftRecord {
    if (!record) {
        return { reader, key, current: draft, others: [] };
    }
    if (record.current.revision === base || record.current.revision === draft.revision) {
        return { ...record, current: draft };
    }

    const others = [...record.others];
    const at = others.findIndex(each => each.revision === base || each.revision === draft.revision);

    if (at >= 0) {
        others[at] = draft;
    }
    else {
        others.push(draft);
    }

    return { ...record, others };
}

// The draft once one revision of it is removed, as when what it holds is
// published or discarded; undefined where nothing is left. Another tab's
// text that was kept beside it becomes the draft.
export function removed(record: DraftRecord | undefined, revision: string): DraftRecord | undefined {
    if (!record) {
        return undefined;
    }
    if (record.current.revision !== revision) {
        return { ...record, others: record.others.filter(each => each.revision !== revision) };
    }

    const others = [...record.others];
    const next = others.pop();

    return next ? { ...record, current: next, others } : undefined;
}

// The draft once the user keeps one text of it and drops another. The text
// kept is the draft's, even where another tab removed or replaced it first;
// what that tab wrote is kept beside it.
export function chosen(record: DraftRecord | undefined, reader: string, key: string, keep: Draft, drop: string): DraftRecord {
    const others = (record ? [record.current, ...record.others] : [])
        .filter(each => each.revision !== drop && each.revision !== keep.revision);

    return { reader, key, current: keep, others };
}

let opening: Promise<IDBDatabase> | undefined;

// Closes the pages' database, so that the next use opens it again. For tests,
// which start each one with an empty database.
export async function closeDrafts(): Promise<void> {
    const was = opening;

    opening = undefined;
    (await was?.catch(() => undefined))?.close();
}

// The pages' database. Where it cannot be opened, the next use tries again.
function database(): Promise<IDBDatabase> {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(DATABASE, 1);

        request.onupgradeneeded = () => {
            request.result.createObjectStore(STORE, { keyPath: ['reader', 'key'] }).createIndex('reader', 'reader');
        };
        request.onsuccess = () => {
            const db = request.result;

            // Another page that changes or deletes the database gets it.
            db.onversionchange = () => {
                db.close();
                opening = undefined;
            };
            resolve(db);
        };
        request.onerror = () => reject(request.error ?? new Error('this browser did not open its database'));
    });
    opening.catch(() => {
        opening = undefined;
    });

    return opening;
}

// Runs one transaction on the drafts, and gives what `work` leaves once the
// transaction is committed.
async function transaction<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore, done: (value: T) => void) => void): Promise<T> {
    const db = await database();

    return new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        let value: T;

        work(tx.objectStore(STORE), result => { value = result; });
        tx.oncomplete = () => resolve(value);
        tx.onerror = () => reject(tx.error ?? new Error('this browser did not store the draft'));
        tx.onabort = () => reject(tx.error ?? new Error('this browser did not store the draft'));
    });
}

// Changes one draft as it is stored now, in one transaction, so that two tabs
// changing it at once each see the other's change.
function changeDraft(reader: string, key: string, how: (record: DraftRecord | undefined) => DraftRecord | undefined) {
    return transaction<DraftRecord | undefined>('readwrite', (store, done) => {
        const read = store.get([reader, key]);

        read.onsuccess = () => {
            const now = how(read.result as DraftRecord | undefined);

            if (now) {
                store.put(now);
            }
            else if (read.result) {
                store.delete([reader, key]);
            }
            done(now);
        };
    });
}

function readDraft(reader: string, key: string) {
    return transaction<DraftRecord | undefined>('readonly', (store, done) => {
        const read = store.get([reader, key]);

        read.onsuccess = () => done(read.result as DraftRecord | undefined);
    });
}

// A user's drafts, by key.
export function readDrafts(reader: string): Promise<Record<string, DraftRecord>> {
    return transaction<Record<string, DraftRecord>>('readonly', (store, done) => {
        const read = store.index('reader').getAll(reader);

        read.onsuccess = () => done(Object.fromEntries((read.result as DraftRecord[]).map(each => [each.key, each])));
    });
}

// Removes every draft of a user's from this browser.
export function clearDrafts(reader: string): Promise<void> {
    return transaction<void>('readwrite', store => {
        const keys = store.index('reader').getAllKeys(reader);

        keys.onsuccess = () => {
            for (const key of keys.result) {
                store.delete(key);
            }
        };
    });
}

// Where a composer's draft is: whether it is stored in this browser, why
// storing it failed, and another tab's text for the user to choose between.
export interface DraftStatus {
    saved: boolean;
    error?: string;
    other?: Draft;
}

export interface DraftStore {
    // The draft kept under a key, and its keys.
    recordOf(key: string): DraftRecord | undefined;
    draftOf(key: string): Draft | undefined;
    keys(): string[];
    // Why storing a draft failed, where it did, and whether this browser has
    // stored what it holds now, or its last write of it.
    errorOf(key: string): string | undefined;
    savedOf(key: string): boolean;
    // Keeps a revision of what a composer holds, made from `base`, and gives
    // the revision's name.
    keep(key: string, fields: Record<string, unknown>, base: string | undefined, version?: string): string;
    // Removes one revision of a draft.
    discard(key: string, revision: string): void;
    // Keeps one text of a draft and drops another.
    choose(key: string, keep: Draft, drop: string): void;
    // Writes what waits to be written.
    flush(): Promise<void>;
    // Every draft, and whether this browser stored each of them.
    all(): DraftRecord[];
    storesLocally(): boolean;
    // Reads the drafts this browser stores again, and gives whether it could.
    // Why they could not be read, where the last read failed.
    refresh(): Promise<boolean>;
    unreadReason(): string | undefined;
    // Removes every draft of the user's from this browser.
    clear(): Promise<void>;
}

// Where no drafts are kept, as for a visitor.
const NONE: DraftStore = {
    recordOf: () => undefined,
    draftOf: () => undefined,
    keys: () => [],
    errorOf: () => undefined,
    savedOf: () => false,
    keep: () => '',
    discard: () => undefined,
    choose: () => undefined,
    flush: async () => undefined,
    all: () => [],
    storesLocally: () => true,
    refresh: async () => true,
    unreadReason: () => undefined,
    clear: async () => undefined,
};

export const DraftsContext = createContext<DraftStore>(NONE);

export const useDraftStore = () => useContext(DraftsContext);

// A DOMException is not an Error in every browser.
const reason = (failure: unknown) => {
    const said = (failure as { message?: unknown } | undefined)?.message;

    return typeof said === 'string' && said ? said : String(failure);
};

function put(records: Map<string, DraftRecord>, key: string, record: DraftRecord | undefined) {
    if (record) {
        records.set(key, record);
    }
    else {
        records.delete(key);
    }
}

const channel = () => (typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(DATABASE));

// The user's drafts, starting from `initial`, which the pages read before
// showing a composer (undefined where the database could not be read).
// Nothing is kept for a visitor (`keeping` false).
//
// A change is written DRAFT_WRITE_MS after the last one, and at once when the
// page is hidden or closed. Writes of one draft go one at a time. Another
// tab's writes are announced on a BroadcastChannel and read again here.
export function useDrafts(reader: string, initial: Record<string, DraftRecord> | undefined, keeping: boolean): DraftStore {
    const records = useRef(new Map(Object.entries(initial ?? {})));
    // A change not written yet, by key, with the revision it was made from.
    const waiting = useRef(new Map<string, { draft: Draft; base: string | undefined }>());
    // Each draft's writes, one after another, and how many are queued.
    const writing = useRef(new Map<string, Promise<void>>());
    const queued = useRef(new Map<string, number>());
    const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
    const failures = useRef(new Map<string, string>());
    // The drafts this browser has stored: those it read, and those written here.
    const stored = useRef(new Set(Object.keys(initial ?? {})));
    // Why the drafts this browser stores could not be read, until a read succeeds.
    const unread = useRef<string | undefined>(initial ? undefined : 'they could not be read');
    const announce = useRef<BroadcastChannel | undefined>(undefined);
    // Revisions removed or dropped here, which a failed write does not bring back.
    const dropped = useRef(new Set<string>());
    // Each revision whose write failed, with the revision it was made from: a
    // change made from it is written as made from that one instead.
    const unstored = useRef(new Map<string, string | undefined>());
    // The newest revision of each draft made here, the only one retried.
    const latest = useRef(new Map<string, string>());
    // Whether another tab removed the user's drafts from this browser as they
    // signed out, after which this tab stores nothing more.
    const ended = useRef(false);
    // A change of what is stored is a change of the store.
    const [changed, setChanged] = useState(0);
    const shown = useCallback(() => setChanged(count => count + 1), []);

    // Takes in what the database holds for a draft, where no change of it
    // waits here.
    const reread = useCallback((key: string) => readDraft(reader, key).then(now => {
        if (!queued.current.get(key) && !waiting.current.has(key)) {
            put(records.current, key, now);
            if (now) {
                stored.current.add(key);
            }
        }
        shown();
    }, () => undefined), [reader, shown]);

    // Runs a change of one draft after the ones before it, and takes in what
    // is then stored. Where it fails, the draft is shown as not stored, and
    // `failed` is called.
    const queue = useCallback((key: string, how: (record: DraftRecord | undefined) => DraftRecord | undefined, failed?: () => void, succeeded?: () => void) => {
        queued.current.set(key, (queued.current.get(key) ?? 0) + 1);

        const work = (writing.current.get(key) ?? Promise.resolve()).then(async () => {
            try {
                const now = await changeDraft(reader, key, how);
                const left = queued.current.get(key)! - 1;

                queued.current.set(key, left);
                // What is shown already has the changes made here since in it.
                if (left === 0 && !waiting.current.has(key)) {
                    put(records.current, key, now);
                }
                stored.current.add(key);
                failures.current.delete(key);
                succeeded?.();
                announce.current?.postMessage({ reader, key });
            }
            catch (failure) {
                queued.current.set(key, queued.current.get(key)! - 1);
                failures.current.set(key, reason(failure));
                failed?.();
            }
            shown();
        });

        writing.current.set(key, work);
        return work;
    }, [reader, shown]);

    // The revision the database holds in place of one whose write failed:
    // the one it was made from, past any others whose write failed.
    const storedFrom = useCallback((revision: string | undefined) => {
        const passed = new Set<string>();
        let at = revision;

        while (at !== undefined && unstored.current.has(at) && !passed.has(at)) {
            passed.add(at);
            at = unstored.current.get(at);
        }
        return at;
    }, []);

    const write = useCallback((key: string) => {
        clearTimeout(timers.current.get(key));
        timers.current.delete(key);

        const next = waiting.current.get(key);

        if (!next) {
            return writing.current.get(key) ?? Promise.resolve();
        }
        waiting.current.delete(key);

        // A change that was not stored waits to be written again, where it is
        // still the newest made here, so that the next write or flush tries
        // it and another tab's write does not replace it here.
        return queue(key, record => written(record, reader, key, next.draft, storedFrom(next.base)), () => {
            unstored.current.set(next.draft.revision, next.base);
            if (latest.current.get(key) === next.draft.revision && !waiting.current.has(key)
                && !dropped.current.has(next.draft.revision) && !ended.current) {
                waiting.current.set(key, next);
            }
        }, () => unstored.current.delete(next.draft.revision));
    }, [queue, reader, storedFrom]);

    const flush = useCallback(async () => {
        await Promise.all([...waiting.current.keys()].map(write));
        await Promise.all(writing.current.values());
    }, [write]);

    useEffect(() => {
        if (!keeping) {
            return undefined;
        }
        announce.current = channel();

        const heard = (event: MessageEvent) => {
            const { reader: whose, key, cleared } = event.data as { reader?: string; key?: string; cleared?: boolean };

            if (whose !== reader) {
                return;
            }
            // Another tab removed the user's drafts as they signed out: what
            // waits here is dropped, and nothing more is stored.
            if (cleared) {
                ended.current = true;
                for (const timer of timers.current.values()) {
                    clearTimeout(timer);
                }
                timers.current.clear();
                waiting.current.clear();
                records.current.clear();
                stored.current.clear();
                failures.current.clear();
                shown();
            }
            else if (typeof key === 'string') {
                void reread(key);
            }
        };
        const hidden = () => {
            if (document.visibilityState === 'hidden') {
                void flush();
            }
        };
        const leaving = () => void flush();
        // What waits is written as the page starts to close. A draft whose
        // last write failed is held only by this page, so the user is warned.
        const warn = (event: BeforeUnloadEvent) => {
            void flush();
            if (failures.current.size > 0) {
                event.preventDefault();
            }
        };

        announce.current?.addEventListener('message', heard);
        document.addEventListener('visibilitychange', hidden);
        window.addEventListener('pagehide', leaving);
        window.addEventListener('beforeunload', warn);

        return () => {
            void flush();
            announce.current?.removeEventListener('message', heard);
            announce.current?.close();
            announce.current = undefined;
            document.removeEventListener('visibilitychange', hidden);
            window.removeEventListener('pagehide', leaving);
            window.removeEventListener('beforeunload', warn);
        };
    }, [keeping, reader, flush, reread, shown]);

    const keep = useCallback((key: string, fields: Record<string, unknown>, base: string | undefined, version?: string) => {
        // Shown as not saved, and warned of before the page closes.
        if (ended.current) {
            failures.current.set(key, 'your drafts were removed from this browser when you signed out in another tab');
            shown();
            return base ?? '';
        }

        const draft: Draft = { fields, revision: newRevision(), updated: new Date().toISOString(), ...(version !== undefined ? { version } : {}) };
        const before = waiting.current.get(key);
        // A change that was not written yet is replaced, and this one is
        // written as made from what that one was made from. What is shown has
        // that change in it already.
        const from = before && before.draft.revision === base ? before.base : base;

        waiting.current.set(key, { draft, base: from });
        latest.current.set(key, draft.revision);
        records.current.set(key, written(records.current.get(key), reader, key, draft, base));
        clearTimeout(timers.current.get(key));
        timers.current.set(key, setTimeout(() => void write(key), DRAFT_WRITE_MS));
        shown();

        return draft.revision;
    }, [reader, shown, write]);

    // A change waiting to be written is queued first, so that the database
    // holds the revision a removal or a choice names. Where the removal or
    // choice fails, what the database still holds is shown again.
    // A revision whose write failed is removed as the one the database holds
    // in its place, where that is still there.
    const discard = useCallback((key: string, revision: string) => {
        const held = storedFrom(revision);
        const both = (record: DraftRecord | undefined) => (held === undefined || held === revision ? removed(record, revision) : removed(removed(record, revision), held));

        dropped.current.add(revision);
        if (held !== undefined) {
            dropped.current.add(held);
        }
        put(records.current, key, both(records.current.get(key)));
        shown();
        void write(key);
        void queue(key, both, () => void reread(key));
    }, [queue, reread, shown, storedFrom, write]);

    const choose = useCallback((key: string, keep: Draft, drop: string) => {
        dropped.current.add(drop);
        put(records.current, key, chosen(records.current.get(key), reader, key, keep, drop));
        shown();
        void write(key);
        void queue(key, record => chosen(record, reader, key, keep, drop), () => void reread(key));
    }, [queue, reader, reread, shown, write]);

    const refresh = useCallback(async () => {
        try {
            const read = await readDrafts(reader);

            for (const key of new Set([...records.current.keys(), ...Object.keys(read)])) {
                if (!queued.current.get(key) && !waiting.current.has(key)) {
                    put(records.current, key, read[key]);
                    if (read[key]) {
                        stored.current.add(key);
                    }
                }
            }
            unread.current = undefined;
            return true;
        }
        catch (failure) {
            unread.current = reason(failure);
            return false;
        }
        finally {
            shown();
        }
    }, [reader, shown]);

    const clear = useCallback(async () => {
        for (const timer of timers.current.values()) {
            clearTimeout(timer);
        }
        timers.current.clear();
        waiting.current.clear();
        await Promise.all(writing.current.values());
        await clearDrafts(reader);
        // This tab goes on storing where signing out then fails; the others stop.
        announce.current?.postMessage({ reader, cleared: true });
        records.current.clear();
        stored.current.clear();
        failures.current.clear();
        unread.current = undefined;
        shown();
    }, [reader, shown]);

    const recordOf = useCallback((key: string) => records.current.get(key), []);
    const draftOf = useCallback((key: string) => records.current.get(key)?.current, []);
    const keys = useCallback(() => [...records.current.keys()], []);
    const errorOf = useCallback((key: string) => failures.current.get(key), []);
    const savedOf = useCallback((key: string) => stored.current.has(key) && !failures.current.has(key), []);
    const all = useCallback(() => [...records.current.values()], []);
    const storesLocally = useCallback(() => failures.current.size === 0 && unread.current === undefined, []);
    const unreadReason = useCallback(() => unread.current, []);

    return useMemo(
        () => (keeping ? { recordOf, draftOf, keys, errorOf, savedOf, keep, discard, choose, flush, all, storesLocally, refresh, unreadReason, clear } : NONE),
        // `changed` makes a new store when what is stored changes, so that
        // composers show it.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [keeping, recordOf, draftOf, keys, errorOf, savedOf, keep, discard, choose, flush, all, storesLocally, refresh, unreadReason, clear, changed],
    );
}

// A composer's draft: what it starts from, where it is, and how it keeps what
// it holds. `key` undefined keeps nothing. The composer writes each change as
// made from the last revision it started from or kept, and removes only that
// revision, so that what another tab wrote since is kept.
export function useDraft(key: string | undefined) {
    const store = useDraftStore();
    const [initial] = useState(() => (key ? store.draftOf(key) : undefined));
    const mine = useRef(initial?.revision);
    const last = useRef(initial ? JSON.stringify([initial.fields, initial.version]) : undefined);
    const record = key ? store.recordOf(key) : undefined;
    // The text that is not this composer's: another tab's beside it, or the
    // draft's where this composer's was kept beside that.
    const other = record && mine.current
        ? record.current.revision === mine.current
            ? record.others[record.others.length - 1]
            : record.others.some(each => each.revision === mine.current) ? record.current : undefined
        : undefined;
    const error = key ? store.errorOf(key) : undefined;
    const status: DraftStatus | undefined = key && (record || error)
        ? { saved: store.savedOf(key), ...(error ? { error } : {}), ...(other ? { other } : {}) }
        : undefined;
    const drop = () => {
        if (key && mine.current) {
            store.discard(key, mine.current);
        }
        mine.current = undefined;
        last.current = undefined;
    };

    return {
        initial,
        status,
        keep: (fields: Record<string, unknown>, blank: boolean, version?: string) => {
            if (!key) {
                return;
            }
            if (blank) {
                drop();
                return;
            }

            const now = JSON.stringify([fields, version]);

            if (now !== last.current) {
                mine.current = store.keep(key, fields, mine.current, version);
                last.current = now;
            }
        },
        discard: drop,
        // Ends a choice between texts: `theirs` takes the other text, and gives
        // it; `mine` keeps this composer's.
        resolve: (choice: 'theirs' | 'mine'): Draft | undefined => {
            if (!key || !mine.current || !other) {
                return undefined;
            }
            if (choice === 'mine') {
                const own = record && [record.current, ...record.others].find(each => each.revision === mine.current);

                if (own) {
                    store.choose(key, own, other.revision);
                }
                return undefined;
            }
            store.choose(key, other, mine.current);
            mine.current = other.revision;
            last.current = JSON.stringify([other.fields, other.version]);

            return other;
        },
    };
}
