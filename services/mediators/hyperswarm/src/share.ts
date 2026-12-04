// Writing to a peer in bulk: the full export of the database that answers a peer's
// `sync`, and the parts of the outbound queue.
//
// A Hyperswarm connection queues whatever is written to it and only reports, from
// `write`, that its buffer is past its high-water mark (16 KB). Nothing written is
// dropped, so a writer that ignores that report holds in memory everything the peer
// has not yet taken. For a full export that is the whole database, once for each
// peer that asked. The writers here wait for the connection to drain before writing
// more, so what is queued for a peer is about one message.

/** As much of a Hyperswarm connection as writing to it needs. */
export interface WritableConnection {
    write(data: string): boolean;
    once(event: string, listener: (...args: any[]) => void): unknown;
    off(event: string, listener: (...args: any[]) => void): unknown;
    destroy(): void;
    readonly destroyed?: boolean;
}

/**
 * How long a writer waits for a connection to drain. A message is at most a few MB,
 * so a peer that has not taken one in this time is not reading. The writer then
 * closes the connection: what was written stays queued for as long as the
 * connection is open, and the next bulk write to it would wait again.
 */
export const DRAIN_TIMEOUT_MS = 60_000;

/** The largest message a full export writes. Larger batches are split. */
export const MAX_MESSAGE_LENGTH = 8 * 1024 * 1014;

/** How many DIDs a full export reads from the Gatekeeper at a time. */
export const EXPORT_DID_BATCH = 1000;

/**
 * Waits until the connection has handed on everything written to it. Resolves
 * true when it has, and false when the connection closes or fails first, or does
 * not drain within the timeout, in which case it is destroyed.
 */
export function drained(conn: WritableConnection, timeoutMs = DRAIN_TIMEOUT_MS): Promise<boolean> {
    if (conn.destroyed) {
        return Promise.resolve(false);
    }

    return new Promise(resolve => {
        const finish = (result: boolean) => {
            clearTimeout(timer);
            conn.off('drain', onDrain);
            conn.off('close', onEnd);
            conn.off('error', onEnd);
            resolve(result);
        };
        const onDrain = () => finish(true);
        const onEnd = () => finish(false);
        const timer = setTimeout(() => {
            finish(false);
            conn.destroy();
        }, timeoutMs);

        conn.once('drain', onDrain);
        conn.once('close', onEnd);
        conn.once('error', onEnd);
    });
}

/**
 * Writes one message, and when the connection reports that its buffer is full,
 * waits for it to drain. Resolves true when the connection can take more.
 */
export async function send(conn: WritableConnection, message: string, timeoutMs = DRAIN_TIMEOUT_MS): Promise<boolean> {
    if (conn.destroyed) {
        return false;
    }

    if (conn.write(message)) {
        return true;
    }

    return drained(conn, timeoutMs);
}

export interface ShareDeps<Op> {
    /** Every DID the Gatekeeper holds. */
    getDIDs(): Promise<unknown[]>;
    /** The operations of these DIDs. */
    exportOperations(dids: string[]): Promise<Op[]>;
    /** The `batch` message that carries these operations. */
    encode(operations: Op[]): string;
    /** Called after a message carrying this many operations was written. */
    onSent(count: number, length: number): void;
    log(message: string): void;
    timeoutMs?: number;
}

export interface ShareResult {
    /** Operations written to the connection. */
    sent: number;
    /** False when the connection closed, failed or stopped reading before the end. */
    complete: boolean;
}

/**
 * Writes these operations to the connection as `batch` messages, splitting a batch
 * in two while its message is too large. An operation too large to send alone is
 * skipped and logged.
 */
export async function sendOperations<Op>(conn: WritableConnection, operations: Op[], deps: ShareDeps<Op>): Promise<ShareResult> {
    const message = deps.encode(operations);

    if (conn.destroyed) {
        return { sent: 0, complete: false };
    }

    if (message.length < MAX_MESSAGE_LENGTH) {
        const open = await send(conn, message, deps.timeoutMs);
        deps.onSent(operations.length, message.length);
        return { sent: operations.length, complete: open };
    }

    if (operations.length < 2) {
        deps.log(`Error: Single operation exceeds the limit of ${MAX_MESSAGE_LENGTH} bytes. Unable to send.`);
        return { sent: 0, complete: true };
    }

    const middle = Math.floor(operations.length / 2);
    const first = await sendOperations(conn, operations.slice(0, middle), deps);

    if (!first.complete) {
        return first;
    }

    const second = await sendOperations(conn, operations.slice(middle), deps);
    return { sent: first.sent + second.sent, complete: second.complete };
}

/**
 * Sends a peer every operation in the database, in response to its `sync`. Reads
 * the next DIDs from the Gatekeeper only once the connection has taken what was
 * written before, and stops when the connection closes, fails or stops reading.
 */
export async function shareDb<Op>(conn: WritableConnection, deps: ShareDeps<Op>): Promise<ShareResult> {
    const dids = await deps.getDIDs();

    // Either empty, or resolved documents, which this request does not ask for.
    if (!dids.every(did => typeof did === 'string')) {
        return { sent: 0, complete: true };
    }

    let sent = 0;

    for (let i = 0; i < dids.length; i += EXPORT_DID_BATCH) {
        if (conn.destroyed) {
            return { sent, complete: false };
        }

        const operations = await deps.exportOperations(dids.slice(i, i + EXPORT_DID_BATCH) as string[]);
        deps.log(`${operations.length} operations fetched`);

        if (operations.length === 0) {
            continue;
        }

        const result = await sendOperations(conn, operations, deps);
        sent += result.sent;
        deps.log(` * sent ${result.sent}/${operations.length} operations`);

        if (!result.complete) {
            return { sent, complete: false };
        }
    }

    return { sent, complete: true };
}
