import ChangeLog from './change-log.js';
import type { GatekeeperEvent } from './types.js';

export interface EventSummary {
    // The storage key: the DID without its prefix.
    key: string;
    // Index of the event in the DID's accepted history.
    position: number;
    time: number;
    registry: string;
}

export interface EventQuery {
    after?: number;
    before?: number;
    registry?: string;
    limit: number;
    offset: number;
}

// Whether an event makes its DID exportable: `exportBatch` exports a DID when
// any of its operations is on a registry other than `local`. A creation names
// its registry in `registration`, an update in the document's registration.
export function isExportable(event: GatekeeperEvent): boolean {
    const registry = event.operation?.registration?.registry
        ?? event.operation?.doc?.didDocumentRegistration?.registry;
    return Boolean(registry) && registry !== 'local';
}

// The head of a DID's accepted history: the canonical CID of its last
// operation, and whether any of its operations makes the DID exportable.
interface Head {
    cid: string;
    exportable: boolean;
}

// Newest first. Ties fall back to the storage key and then to the later
// position in a history, so every node orders the same events the same way.
function compareSummaries(a: EventSummary, b: EventSummary): number {
    if (a.time !== b.time) return b.time - a.time;
    if (a.key !== b.key) return a.key < b.key ? -1 : 1;
    return b.position - a.position;
}

// Accepted events across all DIDs, kept in step with the histories written to
// the database so a page of recent events costs no scan of the whole store.
// Only summaries are held; callers read the listed events from the database.
// Histories are keyed like the database keys them, by DID suffix.
export default class EventIndex {
    // Event times are compared as the millisecond instants the resolver uses.
    constructor(private readonly timestamp: (time: string) => number) {}

    private histories = new Map<string, EventSummary[]>();
    private sorted?: EventSummary[];
    private heads = new Map<string, Head>();
    // The exportable heads in ascending key order, rebuilt after a head changes.
    private sortedHeads?: [string, string][];
    private built = false;

    // Every write to an accepted history passes through this index, so the log
    // of which DIDs changed is kept here, by the same writes.
    readonly changes = new ChangeLog();

    // Writes before the first build are ignored: the build reads everything.
    get isBuilt(): boolean {
        return this.built;
    }

    // Each history comes with the canonical CID of its last operation.
    build(histories: Iterable<[string, GatekeeperEvent[], string]>): void {
        this.histories.clear();
        this.heads.clear();
        for (const [did, events, head] of histories) this.set(did, events, head, true);
        this.built = true;
        this.sorted = undefined;
        this.sortedHeads = undefined;
        this.changes.reset();
    }

    clear(): void {
        this.histories.clear();
        this.heads.clear();
        this.built = false;
        this.sorted = undefined;
        this.sortedHeads = undefined;
        this.changes.reset();
    }

    // `head` is the canonical CID of the last of `events`.
    set(did: string, events: GatekeeperEvent[], head: string | undefined, building = false): void {
        if (!this.built && !building) return;
        const key = storageKey(did);
        if (events.length) {
            this.histories.set(key, events.map((event, position) => this.summarize(key, position, event)));
            this.setHead(key, head === undefined ? undefined : { cid: head, exportable: events.some(isExportable) });
        } else {
            this.histories.delete(key);
            this.setHead(key, undefined);
        }
        this.sorted = undefined;
        if (!building) this.changes.record(key);
    }

    // `head` is the canonical CID of `event`'s operation.
    add(did: string, event: GatekeeperEvent, head: string): void {
        if (!this.built) return;
        const key = storageKey(did);
        const history = this.histories.get(key) ?? [];
        history.push(this.summarize(key, history.length, event));
        this.histories.set(key, history);
        this.setHead(key, { cid: head, exportable: Boolean(this.heads.get(key)?.exportable) || isExportable(event) });
        this.sorted = undefined;
        this.changes.record(key);
    }

    delete(did: string): void {
        if (!this.built) return;
        const key = storageKey(did);

        // Removing a DID that has no history is not a change.
        if (this.histories.delete(key)) {
            this.setHead(key, undefined);
            this.sorted = undefined;
            this.changes.record(key);
        }
    }

    // A page of exportable heads as `[key, cid]`, in ascending key order,
    // starting after `after`.
    headsAfter(after: string | undefined, limit: number): { heads: [string, string][]; more: boolean } {
        if (!this.sortedHeads) {
            this.sortedHeads = [...this.heads].filter(([, head]) => head.exportable).map(([key, head]) => [key, head.cid]);
            this.sortedHeads.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        }
        const sorted = this.sortedHeads;
        let start = 0;
        if (after !== undefined) {
            let end = sorted.length;
            while (start < end) {
                const middle = (start + end) >>> 1;
                if (sorted[middle][0] <= after) start = middle + 1;
                else end = middle;
            }
        }
        return { heads: sorted.slice(start, start + limit), more: start + limit < sorted.length };
    }

    // The exportable head of the DID with this key, if it has one.
    headOf(key: string): string | undefined {
        const head = this.heads.get(key);
        return head?.exportable ? head.cid : undefined;
    }

    // A write updates the sorted heads only when the head or its exportability
    // changed, since most writes are receipts that leave the head as it is.
    private setHead(key: string, head: Head | undefined): void {
        const previous = this.heads.get(key);
        if (previous?.cid === head?.cid && previous?.exportable === head?.exportable) return;
        if (head) this.heads.set(key, head);
        else this.heads.delete(key);
        if (previous?.exportable || head?.exportable) this.sortedHeads = undefined;
    }

    query({ after, before, registry, limit, offset }: EventQuery): { total: number; page: EventSummary[] } {
        if (!this.sorted) {
            this.sorted = [...this.histories.values()].flat().filter(entry => !Number.isNaN(entry.time));
            this.sorted.sort(compareSummaries);
        }
        const matching = this.sorted.filter(entry =>
            (after === undefined || entry.time > after)
            && (before === undefined || entry.time < before)
            && (registry === undefined || entry.registry === registry));
        return { total: matching.length, page: matching.slice(offset, offset + limit) };
    }

    private summarize(key: string, position: number, event: GatekeeperEvent): EventSummary {
        return { key, position, time: this.timestamp(event.time), registry: event.registry };
    }
}

function storageKey(did: string): string {
    return did.split(':').pop()!;
}
