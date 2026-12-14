// A node gets its own `hyperswarm` receipt for an operation by importing what it
// relays. The relayed operations are removed from the Gatekeeper's queue first,
// so the mediator keeps them in a file until the import has been processed.

import { appendFile, mkdir, readFile, rename, writeFile } from 'fs/promises';
import { dirname } from 'path';
import type {
    GatekeeperEvent,
    ImportBatchResult,
    Operation,
    ProcessEventsResult,
} from '@didcid/clients/gatekeeper-types';
import { exportParts } from './export.js';

// An import holds at most this many operations and this many bytes of them,
// which keeps it far below a Gatekeeper's request limit with the receipt
// envelopes added.
export const MERGE_CHUNK = 100;
export const MERGE_BYTES = 1024 * 1024;
// DIDs read with one `exportDIDs` request.
export const EXPORT_CHUNK = 100;
// The journal is rewritten once it holds more than twice as many entries as
// are pending, plus this many.
export const COMPACT_FLOOR = 1000;

export interface Held {
    key: string;
    operation: Operation;
    // Known for an update or delete, and for anything read from a history.
    did?: string;
}

export interface SelfMergeState {
    pending: Held[];
    // When the recovery pass finished.
    recovered?: string;
}

export interface SelfMergeStore {
    load(): Promise<SelfMergeState>;
    add(held: Held[]): Promise<void>;
    remove(keys: string[]): Promise<void>;
    markRecovered(time: string): Promise<void>;
    // Replaces what is stored with this state.
    compact(state: SelfMergeState): Promise<void>;
}

export interface SelfMergeDeps {
    // Imports one chunk as `hyperswarm` receipts. Throws when the request fails.
    importOperations(operations: Operation[]): Promise<ImportBatchResult>;
    processEvents(): Promise<ProcessEventsResult>;
    exportDIDs(dids: string[]): Promise<GatekeeperEvent[][]>;
    getDIDs(): Promise<string[]>;
    // The DID of a create, which the operation does not name. An update or
    // delete names its DID.
    generateDID(operation: Operation): Promise<string>;
    // Identifies an operation by its content.
    key(operation: Operation): string;
    wait?(ms: number): Promise<void>;
}

export interface RetryResult {
    busy: boolean;
    completed: number;
    pending: number;
}

type Entry = { add: Held[] } | { remove: string[] } | { recovered: string };

/**
 * Keeps the state as a journal of JSON lines, appended to as operations are
 * held and completed, and rewritten whole only when it is compacted. A last line
 * cut short by a crash is ignored.
 */
export function fileStore(path: string): SelfMergeStore {
    const append = async (entry: Entry) => {
        await mkdir(dirname(path), { recursive: true });
        await appendFile(path, `${JSON.stringify(entry)}\n`);
    };

    return {
        async load() {
            let text: string;
            try {
                text = await readFile(path, 'utf-8');
            }
            catch (error: any) {
                if (error?.code === 'ENOENT') return { pending: [] };
                throw error;
            }

            const pending = new Map<string, Held>();
            let recovered: string | undefined;
            const lines = text.split('\n').filter(line => line.length > 0);
            lines.forEach((line, index) => {
                let entry: any;
                try {
                    entry = JSON.parse(line);
                }
                catch (error) {
                    if (index === lines.length - 1) return;
                    throw error;
                }
                if (Array.isArray(entry?.add)) {
                    for (const held of entry.add) pending.set(held.key, held);
                }
                else if (Array.isArray(entry?.remove)) {
                    for (const key of entry.remove) pending.delete(key);
                }
                else if (typeof entry?.recovered === 'string') {
                    recovered = entry.recovered;
                }
            });
            return { pending: [...pending.values()], ...(recovered ? { recovered } : {}) };
        },
        add: held => append({ add: held }),
        remove: keys => append({ remove: keys }),
        markRecovered: time => append({ recovered: time }),
        async compact(state) {
            await mkdir(dirname(path), { recursive: true });
            const lines: Entry[] = [];
            if (state.pending.length) lines.push({ add: state.pending });
            if (state.recovered) lines.push({ recovered: state.recovered });
            const temporary = `${path}.tmp`;
            await writeFile(temporary, lines.map(line => `${JSON.stringify(line)}\n`).join(''));
            await rename(temporary, path);
        },
    };
}

/**
 * The registry an operation is confirmed on: a create's own registry, and for an
 * update or delete the registry of the state it follows. A migration is
 * confirmed on the registry it leaves; its successors on the one it names.
 */
export function expectedRegistries(events: GatekeeperEvent[]): (string | undefined)[] {
    let registry = events[0]?.operation.registration?.registry;
    return events.map((event, index) => {
        const expected = registry;
        if (index > 0 && event.operation.type === 'update') {
            registry = event.operation.doc?.didDocumentRegistration?.registry ?? registry;
        }
        return expected;
    });
}

export class SelfMerge {
    private pendingByKey = new Map<string, Held>();
    private recoveredAt?: string;
    // Operations added and removed in the journal since it was last rewritten.
    private journaled = 0;
    private turn: Promise<unknown> = Promise.resolve();

    constructor(private store: SelfMergeStore, private deps: SelfMergeDeps) {}

    async load(): Promise<void> {
        const state = await this.store.load();
        this.pendingByKey = new Map(state.pending.map(held => [held.key, held]));
        this.recoveredAt = state.recovered;
        await this.compact();
    }

    private async compact(): Promise<void> {
        await this.store.compact(this.state());
        this.journaled = this.pendingByKey.size;
    }

    get pending(): number {
        return this.pendingByKey.size;
    }

    get recovered(): boolean {
        return this.recoveredAt !== undefined;
    }

    private state(): SelfMergeState {
        return { pending: [...this.pendingByKey.values()], ...(this.recoveredAt ? { recovered: this.recoveredAt } : {}) };
    }

    // Runs one change of the state at a time.
    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const next = this.turn.then(work, work);
        this.turn = next.catch(() => undefined);
        return next;
    }

    /** Records operations before they are removed from the Gatekeeper's queue. */
    hold(operations: Operation[]): Promise<void> {
        return this.holdKnown(operations.map(operation => ({ key: this.deps.key(operation), operation })));
    }

    private holdKnown(held: Held[]): Promise<void> {
        return this.inTurn(async () => {
            const added = held.filter(each => !this.pendingByKey.has(each.key));
            if (added.length === 0) return;
            await this.store.add(added);
            for (const each of added) this.pendingByKey.set(each.key, each);
            this.journaled += added.length;
        });
    }

    /**
     * Imports what is held, processes it, and removes each operation that has
     * completed. Throws when an import fails, leaving everything held.
     */
    retry(): Promise<RetryResult> {
        return this.inTurn(() => this.mergeHeld());
    }

    private async mergeHeld(): Promise<RetryResult> {
        const held = [...this.pendingByKey.values()];
        if (held.length === 0) return { busy: false, completed: 0, pending: 0 };

        const done = new Set<string>();
        for (const chunk of exportParts(held, MERGE_CHUNK, MERGE_BYTES)) {
            const result = await this.deps.importOperations(chunk.map(each => each.operation));
            if (result.rejected > 0) {
                // The counts do not say which were rejected, so ask one at a
                // time. One already queued counts as known, not as queued again.
                for (const each of chunk) {
                    if ((await this.deps.importOperations([each.operation])).rejected > 0) {
                        done.add(each.key);
                    }
                }
            }
        }

        const processed = await this.deps.processEvents();
        if (!processed.busy) {
            const byDid = new Map<string, Held[]>();
            for (const each of held) {
                if (done.has(each.key)) continue;
                each.did ??= each.operation.did ?? await this.deps.generateDID(each.operation);
                const group = byDid.get(each.did);
                if (group) group.push(each);
                else byDid.set(each.did, [each]);
            }

            const dids = [...byDid.keys()];
            for (let start = 0; start < dids.length; start += EXPORT_CHUNK) {
                const group = dids.slice(start, start + EXPORT_CHUNK);
                const histories = await this.deps.exportDIDs(group);
                group.forEach((did, index) => {
                    const complete = this.completedIn(histories[index] ?? []);
                    for (const each of byDid.get(did)!) {
                        if (complete(each.key)) done.add(each.key);
                    }
                });
            }
        }

        await this.release([...done]);
        return { busy: Boolean(processed.busy), completed: done.size, pending: this.pendingByKey.size };
    }

    // An operation has completed when the accepted history holds it, with a
    // `hyperswarm` receipt where that is its expected registry and with any
    // receipt otherwise, or no longer holds it: a node that relays an operation
    // has accepted it, so it is missing only where a preferred sibling of it or
    // of an earlier operation displaced it.
    private completedIn(events: GatekeeperEvent[]): (key: string) => boolean {
        const expected = expectedRegistries(events);
        const awaiting = new Set<string>();
        const present = new Set<string>();
        events.forEach((event, index) => {
            const key = this.deps.key(event.operation);
            present.add(key);
            if (expected[index] === 'hyperswarm' && event.registry !== 'hyperswarm') awaiting.add(key);
        });
        return key => !present.has(key) || !awaiting.has(key);
    }

    private async release(keys: string[]): Promise<void> {
        if (keys.length === 0) return;
        for (const key of keys) this.pendingByKey.delete(key);
        this.journaled += keys.length;
        if (this.journaled > 2 * this.pendingByKey.size + COMPACT_FLOOR || this.pendingByKey.size === 0) {
            await this.compact();
        }
        else {
            await this.store.remove(keys);
        }
    }

    /**
     * Once, imports every accepted operation whose expected registry is
     * `hyperswarm` and whose receipt is not a `hyperswarm` one, through the same
     * list, so that a receipt an earlier failed import lost is restored. The
     * marker lets a later exchange rely on receipts matching wherever the
     * accepted operations match. Writes the marker when every such operation
     * has completed or is held; an interrupted pass runs again.
     */
    async recover(): Promise<boolean> {
        if (this.recovered) return false;
        const wait = this.deps.wait ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));

        const dids = await this.deps.getDIDs();
        for (let start = 0; start < dids.length; start += EXPORT_CHUNK) {
            const group = dids.slice(start, start + EXPORT_CHUNK);
            const histories = await this.deps.exportDIDs(group);
            const selected: Held[] = [];
            histories.forEach((events, index) => {
                const expected = expectedRegistries(events);
                events.forEach((event, at) => {
                    if (expected[at] === 'hyperswarm' && event.registry !== 'hyperswarm') {
                        selected.push({ key: this.deps.key(event.operation), operation: event.operation, did: group[index] });
                    }
                });
            });
            if (selected.length === 0) continue;

            await this.holdKnown(selected);
            // A busy Gatekeeper is processing other imports: wait a little for
            // it rather than holding the whole database at once.
            for (let attempt = 0; attempt < RECOVERY_BUSY_ATTEMPTS; attempt++) {
                if (!(await this.retry()).busy) break;
                await wait(RECOVERY_BUSY_WAIT_MS);
            }
        }

        await this.inTurn(async () => {
            const time = new Date().toISOString();
            await this.store.markRecovered(time);
            this.recoveredAt = time;
        });
        return true;
    }
}

export const RECOVERY_BUSY_ATTEMPTS = 12;
export const RECOVERY_BUSY_WAIT_MS = 5000;
