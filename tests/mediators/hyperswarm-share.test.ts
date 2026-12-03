import { jest } from '@jest/globals';
import { EventEmitter } from 'node:events';
import {
    DRAIN_TIMEOUT_MS,
    EXPORT_DID_BATCH,
    MAX_MESSAGE_LENGTH,
    ShareDeps,
    send,
    shareDb,
} from '../../services/mediators/hyperswarm/src/share.ts';

// A mediator answered each peer's `sync` by writing its whole database to that
// peer without waiting for the peer to take any of it, so everything the peer had
// not yet read stayed in memory, once for each peer (#1972).

interface Op { id: number; data?: string }

// Behaves as a Hyperswarm connection does: every write is queued, `write` reports
// false once the buffer is past its high-water mark, and 'drain' follows when the
// buffer has been handed on.
class Connection extends EventEmitter {
    destroyed = false;
    written: string[] = [];

    constructor(private readonly full = true) {
        super();
    }

    write(data: string): boolean {
        this.written.push(data);
        return !this.full;
    }

    drain() {
        this.emit('drain');
    }

    destroy() {
        if (!this.destroyed) {
            this.destroyed = true;
            this.emit('close');
        }
    }
}

const ops = (from: number, count: number): Op[] => Array.from({ length: count }, (_, i) => ({ id: from + i }));
const sentIds = (conn: Connection) => conn.written.flatMap(message => (JSON.parse(message) as Op[]).map(op => op.id));

function setup(didCount: number) {
    const dids = Array.from({ length: didCount }, (_, i) => `did:test:${i}`);
    const exportOperations = jest.fn(async (batch: string[]) => ops(Number(batch[0].split(':')[2]), batch.length));
    const deps: ShareDeps<Op> = {
        getDIDs: async () => dids,
        exportOperations,
        encode: operations => JSON.stringify(operations),
        onSent: () => {},
        log: () => {},
    };
    return { deps, exportOperations };
}

// Lets pending promise callbacks run.
const settle = () => new Promise(resolve => setImmediate(resolve));

afterEach(() => {
    jest.useRealTimers();
});

describe('send', () => {
    it('resolves at once when the connection can take more', async () => {
        const conn = new Connection(false);

        await expect(send(conn, 'hello')).resolves.toBe(true);
        expect(conn.listenerCount('drain')).toBe(0);
    });

    it('waits for the connection to drain after a write that reports it full', async () => {
        const conn = new Connection();
        let result: boolean | undefined;

        void send(conn, 'hello').then(value => { result = value; });
        await settle();
        expect(result).toBeUndefined();

        conn.drain();
        await settle();
        expect(result).toBe(true);
        expect(conn.listenerCount('drain') + conn.listenerCount('close') + conn.listenerCount('error')).toBe(0);
    });

    it('writes nothing to a connection that has been destroyed', async () => {
        const conn = new Connection(false);
        conn.destroy();

        await expect(send(conn, 'hello')).resolves.toBe(false);
        expect(conn.written).toEqual([]);
    });
});

describe('shareDb', () => {
    it('sends every operation to a connection that keeps reading', async () => {
        const { deps } = setup(EXPORT_DID_BATCH * 2 + 500);
        const conn = new Connection(false);

        await expect(shareDb(conn, deps)).resolves.toEqual({ sent: 2500, complete: true });
        expect(conn.written).toHaveLength(3);
        expect(sentIds(conn)).toEqual(ops(0, 2500).map(op => op.id));
    });

    it('reads the next DIDs only after the connection has drained', async () => {
        const { deps, exportOperations } = setup(EXPORT_DID_BATCH * 3);
        const conn = new Connection();

        const sharing = shareDb(conn, deps);
        await settle();
        expect(exportOperations).toHaveBeenCalledTimes(1);
        expect(conn.written).toHaveLength(1);

        conn.drain();
        await settle();
        expect(exportOperations).toHaveBeenCalledTimes(2);
        expect(conn.written).toHaveLength(2);

        conn.drain();
        await settle();
        conn.drain();

        await expect(sharing).resolves.toEqual({ sent: 3000, complete: true });
        expect(sentIds(conn)).toEqual(ops(0, 3000).map(op => op.id));
    });

    it('stops when the connection closes while it waits', async () => {
        const { deps, exportOperations } = setup(EXPORT_DID_BATCH * 3);
        const conn = new Connection();

        const sharing = shareDb(conn, deps);
        await settle();
        conn.destroy();

        await expect(sharing).resolves.toEqual({ sent: 1000, complete: false });
        expect(exportOperations).toHaveBeenCalledTimes(1);
    });

    it('counts nothing as sent when the connection closes while operations are read', async () => {
        const { deps } = setup(EXPORT_DID_BATCH);
        const conn = new Connection();
        const onSent = jest.fn();
        const exportOperations = async (batch: string[]) => {
            conn.destroy();
            return ops(0, batch.length);
        };

        await expect(shareDb(conn, { ...deps, exportOperations, onSent })).resolves.toEqual({ sent: 0, complete: false });
        expect(conn.written).toEqual([]);
        expect(onSent).not.toHaveBeenCalled();
    });

    it('stops when the connection fails while it waits', async () => {
        const { deps, exportOperations } = setup(EXPORT_DID_BATCH * 3);
        const conn = new Connection();
        conn.on('error', () => {});

        const sharing = shareDb(conn, deps);
        await settle();
        conn.emit('error', new Error('connection reset'));

        await expect(sharing).resolves.toEqual({ sent: 1000, complete: false });
        expect(exportOperations).toHaveBeenCalledTimes(1);
    });

    it('stops, and closes the connection, when the peer does not drain in time', async () => {
        jest.useFakeTimers();
        const { deps, exportOperations } = setup(EXPORT_DID_BATCH * 3);
        const conn = new Connection();

        const sharing = shareDb(conn, deps);
        await jest.advanceTimersByTimeAsync(DRAIN_TIMEOUT_MS - 1);
        expect(conn.destroyed).toBe(false);

        await jest.advanceTimersByTimeAsync(1);

        await expect(sharing).resolves.toEqual({ sent: 1000, complete: false });
        expect(conn.destroyed).toBe(true);
        expect(exportOperations).toHaveBeenCalledTimes(1);
    });

    it('lets the next export in the queue run after a peer that stopped reading', async () => {
        jest.useFakeTimers();
        const { deps } = setup(EXPORT_DID_BATCH * 2);
        const stalled = new Connection();
        const healthy = new Connection(false);
        const results: string[] = [];

        // The mediator's export queue runs one export at a time, in order.
        const exportTo = async (name: string, conn: Connection) => {
            const result = await shareDb(conn, deps);
            results.push(`${name} ${result.sent} ${result.complete}`);
        };
        const queue = exportTo('stalled', stalled).then(() => exportTo('healthy', healthy));

        await jest.advanceTimersByTimeAsync(DRAIN_TIMEOUT_MS - 1);
        expect(healthy.written).toEqual([]);

        await jest.advanceTimersByTimeAsync(1);
        await queue;

        expect(results).toEqual(['stalled 1000 false', 'healthy 2000 true']);
    });

    it('splits a batch whose message is too long, and skips an operation too long to send alone', async () => {
        const half = 'x'.repeat(Math.ceil(MAX_MESSAGE_LENGTH / 2));
        const huge = 'x'.repeat(MAX_MESSAGE_LENGTH);
        const conn = new Connection(false);
        const deps: ShareDeps<Op> = {
            getDIDs: async () => ['did:test:0'],
            exportOperations: async () => [{ id: 1, data: half }, { id: 2, data: half }, { id: 3, data: huge }],
            encode: operations => JSON.stringify(operations),
            onSent: () => {},
            log: () => {},
        };

        await expect(shareDb(conn, deps)).resolves.toEqual({ sent: 2, complete: true });
        expect(sentIds(conn)).toEqual([1, 2]);
        expect(conn.written.every(message => message.length < MAX_MESSAGE_LENGTH)).toBe(true);
    });
});
