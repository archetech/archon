import { jest } from '@jest/globals';
import { EventEmitter } from 'node:events';
import { Outbox } from '../../services/mediators/hyperswarm/src/outbox.ts';
import { DRAIN_TIMEOUT_MS } from '../../services/mediators/hyperswarm/src/share.ts';

// Behaves as a Hyperswarm connection does: every write is queued, `write` reports
// false once the buffer is past its high-water mark, and 'drain' follows when the
// buffer has been handed on.
class Connection extends EventEmitter {
    destroyed = false;
    written: string[] = [];
    full = false;

    write(data: string): boolean {
        this.written.push(data);
        return !this.full;
    }

    destroy() {
        if (!this.destroyed) {
            this.destroyed = true;
            this.emit('close');
        }
    }
}

async function settle(): Promise<void> {
    for (let i = 0; i < 10; i++) {
        await new Promise(resolve => setImmediate(resolve));
    }
}

afterEach(() => {
    jest.useRealTimers();
});

describe('Outbox', () => {
    it('writes to a connection that keeps up at once', async () => {
        const conn = new Connection();
        const outbox = new Outbox(conn, { maxBytes: 10 });

        const results = [outbox.push('aaaa'), outbox.push('bbbb'), outbox.push('cccc'), outbox.push('dddd')];

        expect(conn.written).toStrictEqual(['aaaa', 'bbbb', 'cccc', 'dddd']);
        expect(await Promise.all(results)).toStrictEqual([true, true, true, true]);
        expect(conn.written).toStrictEqual(['aaaa', 'bbbb', 'cccc', 'dddd']);
        expect(outbox.bytes).toBe(0);
        expect(conn.destroyed).toBe(false);
    });

    it('writes one message at a time, in order, to a connection that is full', async () => {
        const conn = new Connection();
        conn.full = true;
        const outbox = new Outbox(conn, { maxBytes: 100 });

        const results = ['a', 'b', 'c'].map(message => outbox.push(message));
        await settle();
        expect(conn.written).toStrictEqual(['a']);
        expect(outbox.bytes).toBe(3);

        conn.emit('drain');
        await settle();
        expect(conn.written).toStrictEqual(['a', 'b']);

        conn.full = false;
        conn.emit('drain');
        expect(await Promise.all(results)).toStrictEqual([true, true, true]);
        expect(conn.written).toStrictEqual(['a', 'b', 'c']);
    });

    it('takes a message larger than the limit when it is empty', async () => {
        const conn = new Connection();
        conn.full = true;
        const overflow = jest.fn();
        const outbox = new Outbox(conn, { maxBytes: 4, onOverflow: overflow });

        void outbox.push('0123456789');
        await settle();

        expect(conn.written).toStrictEqual(['0123456789']);
        expect(conn.destroyed).toBe(false);
        expect(overflow).not.toHaveBeenCalled();
    });

    it('closes the connection when a message would take it past its limit', async () => {
        const conn = new Connection();
        conn.full = true;
        const overflow = jest.fn();
        const outbox = new Outbox(conn, { maxBytes: 8, onOverflow: overflow });

        const results = [outbox.push('aaaa'), outbox.push('bbbb'), outbox.push('c')];

        expect(await Promise.all(results)).toStrictEqual([false, false, false]);
        expect(conn.destroyed).toBe(true);
        expect(conn.written).toStrictEqual(['aaaa']);
        expect(overflow).toHaveBeenCalledWith(9);
        expect(await outbox.push('d')).toBe(false);
        expect(conn.written).toStrictEqual(['aaaa']);
    });

    it('closes a connection that does not drain within the timeout and drops what waits', async () => {
        jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
        const conn = new Connection();
        conn.full = true;
        const outbox = new Outbox(conn);

        const results = [outbox.push('a'), outbox.push('b')];
        await jest.advanceTimersByTimeAsync(DRAIN_TIMEOUT_MS);

        expect(await Promise.all(results)).toStrictEqual([false, false]);
        expect(conn.destroyed).toBe(true);
        expect(conn.written).toStrictEqual(['a']);
        expect(outbox.bytes).toBe(0);
    });

    it('drops what waits when closed', async () => {
        const conn = new Connection();
        conn.full = true;
        const outbox = new Outbox(conn);

        const results = [outbox.push('a'), outbox.push('b')];
        outbox.close();
        conn.destroy();

        expect(await Promise.all(results)).toStrictEqual([false, false]);
        expect(conn.written).toStrictEqual(['a']);
        expect(outbox.bytes).toBe(0);
    });
});
