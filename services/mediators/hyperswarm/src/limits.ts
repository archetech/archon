/**
 * Batches waiting to be imported. A full export of a database of 65,000
 * operations is about 60 MB of messages, and a gossiped part is at most 1 MB
 * (MAX_PART_BYTES), so these leave room for several full exports at once while
 * holding a peer that sends without end to a fixed amount of memory.
 */
export const MAX_IMPORT_TASKS = 10_000;
export const MAX_IMPORT_BYTES = 256 * 1024 * 1024;

/**
 * Hashes of batches already received. A batch relayed by another peer arrives
 * seconds after the first copy, so this covers hours of gossip. A hash that is
 * forgotten only means that a later copy is imported again, which the
 * Gatekeeper treats as a repeat.
 */
export const MAX_BATCHES_SEEN = 50_000;

/**
 * Connections held at once. The mediator opens at most `ARCHON_HYPR_MAX_PEERS`
 * itself and accepts the rest; this is Hyperswarm's own default for the peers a
 * swarm holds.
 */
export const MAX_CONNECTIONS = 64;

/** A set of strings that forgets the least recently added or seen one when full. */
export class SeenSet {
    private readonly entries = new Set<string>();

    constructor(private readonly limit: number) {}

    get size(): number {
        return this.entries.size;
    }

    /** Adds the key and returns true, or returns false when it is already in the set. */
    add(key: string): boolean {
        if (this.entries.has(key)) {
            // Moves the key to the end, so that a batch still being relayed is kept.
            this.entries.delete(key);
            this.entries.add(key);
            return false;
        }

        this.entries.add(key);
        if (this.entries.size > this.limit) {
            const oldest = this.entries.values().next().value as string;
            this.entries.delete(oldest);
        }
        return true;
    }

    delete(key: string): void {
        this.entries.delete(key);
    }

    has(key: string): boolean {
        return this.entries.has(key);
    }
}

/** Counts the tasks and bytes waiting on a queue against a limit of each. */
export class QueueBudget {
    private taskCount = 0;
    private byteCount = 0;

    constructor(private readonly maxTasks: number, private readonly maxBytes: number) {}

    get tasks(): number {
        return this.taskCount;
    }

    get bytes(): number {
        return this.byteCount;
    }

    /** Reserves room for a task of this size, or returns false when there is none. */
    admit(bytes: number): boolean {
        if (this.taskCount + 1 > this.maxTasks || this.byteCount + bytes > this.maxBytes) {
            return false;
        }
        this.taskCount += 1;
        this.byteCount += bytes;
        return true;
    }

    /** Returns the room a finished task held. */
    release(bytes: number): void {
        this.taskCount = Math.max(0, this.taskCount - 1);
        this.byteCount = Math.max(0, this.byteCount - bytes);
    }
}
