// A node gets its own `hyperswarm` receipt for an operation by importing what it
// relays. The relayed operations are removed from the Gatekeeper's queue first,
// so the mediator keeps them in a file until the import has been processed.

import { mkdir, readFile, rename, writeFile } from 'fs/promises';
import { dirname } from 'path';
import type {
    GatekeeperEvent,
    ImportBatchResult,
    Operation,
    ProcessEventsResult,
} from '@didcid/clients/gatekeeper-types';

export const MERGE_CHUNK = 100;
// DIDs read with one `exportDIDs` request.
export const EXPORT_CHUNK = 100;

export interface SelfMergeState {
    pending: Operation[];
    // When the recovery pass finished.
    recovered?: string;
}

export interface SelfMergeStore {
    load(): Promise<SelfMergeState>;
    save(state: SelfMergeState): Promise<void>;
}

export interface SelfMergeDeps {
    // Imports one chunk as `hyperswarm` receipts. Throws when the request fails.
    importOperations(operations: Operation[]): Promise<ImportBatchResult>;
    processEvents(): Promise<ProcessEventsResult>;
    exportDIDs(dids: string[]): Promise<GatekeeperEvent[][]>;
    getDIDs(): Promise<string[]>;
    // The DID of a create, which the operation does not name.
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

/** Keeps the state in a JSON file, replaced whole on each write. */
export function fileStore(path: string): SelfMergeStore {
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
            const state = JSON.parse(text);
            return {
                pending: Array.isArray(state?.pending) ? state.pending : [],
                ...(typeof state?.recovered === 'string' ? { recovered: state.recovered } : {}),
            };
        },
        async save(state) {
            await mkdir(dirname(path), { recursive: true });
            const temporary = `${path}.tmp`;
            await writeFile(temporary, JSON.stringify(state));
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
    private state: SelfMergeState = { pending: [] };
    private turn: Promise<unknown> = Promise.resolve();

    constructor(private store: SelfMergeStore, private deps: SelfMergeDeps) {}

    async load(): Promise<void> {
        this.state = await this.store.load();
    }

    get pending(): number {
        return this.state.pending.length;
    }

    get recovered(): boolean {
        return this.state.recovered !== undefined;
    }

    // Runs one change of the state at a time.
    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const next = this.turn.then(work, work);
        this.turn = next.catch(() => undefined);
        return next;
    }

    /** Records operations before they are removed from the Gatekeeper's queue. */
    hold(operations: Operation[]): Promise<void> {
        return this.inTurn(async () => {
            const keys = new Set(this.state.pending.map(operation => this.deps.key(operation)));
            const added = operations.filter(operation => !keys.has(this.deps.key(operation)));
            if (added.length === 0) return;
            await this.store.save({ ...this.state, pending: [...this.state.pending, ...added] });
            this.state = { ...this.state, pending: [...this.state.pending, ...added] };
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
        const held = this.state.pending;
        if (held.length === 0) return { busy: false, completed: 0, pending: 0 };

        const rejected = new Set<string>();
        for (let start = 0; start < held.length; start += MERGE_CHUNK) {
            const chunk = held.slice(start, start + MERGE_CHUNK);
            const result = await this.deps.importOperations(chunk);
            if (result.rejected > 0) {
                // The counts do not say which were rejected, so ask one at a
                // time. One already queued counts as known, not as queued again.
                for (const operation of chunk) {
                    if ((await this.deps.importOperations([operation])).rejected > 0) {
                        rejected.add(this.deps.key(operation));
                    }
                }
            }
        }

        const processed = await this.deps.processEvents();
        if (processed.busy) {
            await this.keep(held.filter(operation => !rejected.has(this.deps.key(operation))));
            return { busy: true, completed: held.length - this.state.pending.length, pending: this.state.pending.length };
        }

        const done = new Set(rejected);
        const byDid = new Map<string, Operation[]>();
        for (const operation of held) {
            if (done.has(this.deps.key(operation))) continue;
            const did = operation.did ?? await this.deps.generateDID(operation);
            byDid.set(did, [...(byDid.get(did) ?? []), operation]);
        }

        const dids = [...byDid.keys()];
        for (let start = 0; start < dids.length; start += EXPORT_CHUNK) {
            const group = dids.slice(start, start + EXPORT_CHUNK);
            const histories = await this.deps.exportDIDs(group);
            group.forEach((did, index) => {
                for (const operation of byDid.get(did)!) {
                    if (this.completed(operation, histories[index] ?? [])) {
                        done.add(this.deps.key(operation));
                    }
                }
            });
        }

        await this.keep(held.filter(operation => !done.has(this.deps.key(operation))));
        return { busy: false, completed: held.length - this.state.pending.length, pending: this.state.pending.length };
    }

    // An operation has completed when the accepted history holds it, with a
    // `hyperswarm` receipt where that is its expected registry and with any
    // receipt otherwise, or no longer holds it: a node that relays an operation
    // has accepted it, so it is missing only where a preferred sibling of it or
    // of an earlier operation displaced it.
    private completed(operation: Operation, events: GatekeeperEvent[]): boolean {
        const key = this.deps.key(operation);
        const index = events.findIndex(event => this.deps.key(event.operation) === key);
        if (index < 0) return true;
        const expected = expectedRegistries(events)[index];
        return expected !== 'hyperswarm' || events[index].registry === 'hyperswarm';
    }

    private async keep(pending: Operation[]): Promise<void> {
        if (pending.length === this.state.pending.length) return;
        await this.store.save({ ...this.state, pending });
        this.state = { ...this.state, pending };
    }

    /**
     * Once, imports every accepted operation whose expected registry is
     * `hyperswarm` and whose receipt is not a `hyperswarm` one, through the same
     * list, so that a receipt an earlier failed import lost is restored. The
     * marker lets a later exchange rely on receipts matching wherever the
     * accepted operations match. Writes the marker when every
     * such operation has completed or is held; an interrupted pass runs again.
     */
    async recover(): Promise<boolean> {
        if (this.recovered) return false;
        const wait = this.deps.wait ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));

        const dids = await this.deps.getDIDs();
        for (let start = 0; start < dids.length; start += EXPORT_CHUNK) {
            const histories = await this.deps.exportDIDs(dids.slice(start, start + EXPORT_CHUNK));
            const selected: Operation[] = [];
            for (const events of histories) {
                const expected = expectedRegistries(events);
                events.forEach((event, index) => {
                    if (expected[index] === 'hyperswarm' && event.registry !== 'hyperswarm') {
                        selected.push(event.operation);
                    }
                });
            }
            if (selected.length === 0) continue;

            await this.hold(selected);
            // A busy Gatekeeper is processing other imports: wait a little for
            // it rather than holding the whole database at once.
            for (let attempt = 0; attempt < RECOVERY_BUSY_ATTEMPTS; attempt++) {
                if (!(await this.retry()).busy) break;
                await wait(RECOVERY_BUSY_WAIT_MS);
            }
        }

        await this.inTurn(async () => {
            const state = { ...this.state, recovered: new Date().toISOString() };
            await this.store.save(state);
            this.state = state;
        });
        return true;
    }
}

export const RECOVERY_BUSY_ATTEMPTS = 12;
export const RECOVERY_BUSY_WAIT_MS = 5000;
