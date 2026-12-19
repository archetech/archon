// Relaying to one peer: the gossiped `queue` messages that other peers send, this
// node's own outbound queue, and the periodic `ping`.
//
// A relay must not wait for the peer it is written to, or one slow peer would hold
// up relays to every other peer and the processing of further messages. It must
// not write without waiting either, because a connection queues whatever is
// written to it, so a peer that stops reading would make this node hold every
// relayed message for it. Each connection therefore has an outbox. While the
// connection takes what it is written, a relay is written at once. Once the
// connection reports its buffer full, relays wait in the outbox, in order, until
// it drains (see `drained`), and the outbox closes the connection when what waits
// in it passes a limit or it does not drain in time.

import { DRAIN_TIMEOUT_MS, WritableConnection, drained } from './share.js';

/**
 * The most a connection's outbox holds, in bytes of the messages that wait in it
 * and of the one written and not yet drained. A gossiped part is at most 1 MB
 * (MAX_PART_BYTES), so this is sixteen of them, which a peer reading at 20 Mbit/s
 * takes in under seven seconds. Nothing waits while the connection takes what it
 * is written, so a single relay larger than the limit does not close a peer that
 * keeps up.
 *
 * Every relay is written to every peer but the one it came from, so the messages
 * waiting in different outboxes are mostly the same strings and are held once.
 */
export const MAX_RELAY_BACKLOG_BYTES = 16 * 1024 * 1024;

export interface OutboxOptions {
    maxBytes?: number;
    timeoutMs?: number;
    /** Called when the outbox closes the connection because it is past its limit. */
    onOverflow?(bytes: number): void;
}

interface Entry {
    message: string;
    bytes: number;
    resolve(open: boolean): void;
}

export class Outbox {
    private readonly waiting: Entry[] = [];
    // Set while the connection's buffer is full and the outbox waits for it to drain.
    private blocked = false;
    private held = 0;
    private closed = false;
    private readonly maxBytes: number;
    private readonly timeoutMs: number;

    constructor(private readonly conn: WritableConnection, private readonly options: OutboxOptions = {}) {
        this.maxBytes = options.maxBytes ?? MAX_RELAY_BACKLOG_BYTES;
        this.timeoutMs = options.timeoutMs ?? DRAIN_TIMEOUT_MS;
    }

    /** Bytes of the messages waiting and of the one written and not yet drained. */
    get bytes(): number {
        return this.held;
    }

    /**
     * Writes a message at once while the connection takes what it is written, and
     * otherwise appends it to what waits for the connection to drain. Resolves true
     * once it has been written and the connection can take more, and false when the
     * connection closed, failed or stopped reading first, or the message would take
     * the outbox past its limit. In the last case the connection is destroyed: the
     * peer can connect again and reconcile.
     */
    push(message: string, bytes = Buffer.byteLength(message)): Promise<boolean> {
        if (this.closed || this.conn.destroyed) {
            return Promise.resolve(false);
        }

        if (!this.blocked) {
            return new Promise(resolve => this.write({ message, bytes, resolve }));
        }

        if (this.held + bytes > this.maxBytes) {
            const held = this.held;
            this.close();
            this.conn.destroy();
            this.options.onOverflow?.(held + bytes);
            return Promise.resolve(false);
        }

        return new Promise(resolve => {
            this.waiting.push({ message, bytes, resolve });
            this.held += bytes;
        });
    }

    /** Drops what waits, resolving each with false. */
    close(): void {
        this.closed = true;
        for (const entry of this.waiting.splice(0)) {
            this.held -= entry.bytes;
            entry.resolve(false);
        }
    }

    private write(entry: Entry): void {
        if (this.conn.write(entry.message)) {
            entry.resolve(true);
            return;
        }

        this.blocked = true;
        this.held += entry.bytes;

        void drained(this.conn, this.timeoutMs).then(open => {
            this.blocked = false;
            this.held -= entry.bytes;
            entry.resolve(open);

            if (!open) {
                this.close();
                return;
            }

            while (!this.blocked && !this.closed && this.waiting.length > 0) {
                const next = this.waiting.shift()!;
                this.held -= next.bytes;
                this.write(next);
            }
        });
    }
}
