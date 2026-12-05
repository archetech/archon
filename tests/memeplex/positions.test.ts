import { authorityAt, positionOn, precedes } from '@didcid/memeplex';
import type { Grant, Position } from '@didcid/memeplex';

// How two positions on one registry compare: docs/plans/memeplex-1436.md,
// "Authority is an interval", and the reference's "Positions on each chain".

const time = '2026-11-02T00:00:00.000Z';

// A position with the chain ordinal [block, txidx, opidx], or with the block
// alone.
const at = (block: number, txidx?: number, opidx?: number): Position => ({
    block, time, ...(txidx === undefined ? {} : { txidx }), ...(opidx === undefined ? {} : { opidx }),
});

// Whether each comes before the other.
const order = (a: Position, b: Position) => [precedes(a, b), precedes(b, a)];

describe('precedes', () => {
    it('puts a lower block first, whatever else the ordinals hold or lack', () => {
        expect(order(at(100, 9, 9), at(101, 0, 0))).toStrictEqual([true, false]);
        expect(order(at(100), at(101))).toStrictEqual([true, false]);
    });

    it('orders two positions in one block by index', () => {
        expect(order(at(100, 1, 5), at(100, 2, 0))).toStrictEqual([true, false]);
    });

    it('orders two positions at one index by their places in the batch', () => {
        expect(order(at(100, 3, 0), at(100, 3, 1))).toStrictEqual([true, false]);
    });

    it('leaves two equal ordinals unordered', () => {
        expect(order(at(100, 0, 0), at(100, 0, 0))).toStrictEqual([false, false]);
    });

    it('leaves two positions in one block unordered when either lacks an index or a place in its batch', () => {
        expect(order(at(100, 0, 0), at(100, 1))).toStrictEqual([false, false]);
        expect(order(at(100, 0, 0), at(100, undefined, 1))).toStrictEqual([false, false]);
        expect(order(at(100), at(100))).toStrictEqual([false, false]);
    });
});

describe('positionOn', () => {
    const version = (upperBound: Record<string, unknown>) => ({
        didDocumentMetadata: { timestamp: { chain: 'BTC:mainnet', upperBound: { height: 100, timeISO: time, ...upperBound } } },
    });

    it('reads the chain ordinal that a Gatekeeper reports', () => {
        expect(positionOn(version({ time: 1, blockid: 'h', txid: 'a', txidx: 2, batchid: 'x', opidx: 3 }), 'BTC:mainnet'))
            .toStrictEqual({ block: 100, time, txidx: 2, opidx: 3 });
    });

    it('leaves out a part of the ordinal it cannot read', () => {
        expect(positionOn(version({ txidx: -1, opidx: 1.5 }), 'BTC:mainnet')).toStrictEqual({ block: 100, time });
    });
});

const grantWith = (versions: { position: Position; actions?: string[] }[], more: Partial<Extract<Grant, { status: 'valid' }>> = {}) => ({
    status: 'valid',
    user: 'did:cid:user',
    client: 'did:cid:client',
    registry: 'BTC:mainnet',
    versions,
    pending: 0,
    ...more,
}) as Extract<Grant, { status: 'valid' }>;

describe('the scope in force', () => {
    it('is not a scope that an earlier one in the history comes after on the chain', () => {
        // Three scope updates in one block, in history order: the last comes
        // before the first, so the first is in force after all three.
        const grant = grantWith([
            { position: at(90) },
            { position: at(100, 2, 0), actions: ['memeplex:reply'] },
            { position: at(100, 0, 0), actions: ['memeplex:reply'] },
            { position: at(100, 1, 0), actions: ['memeplex:post'] },
        ]);

        expect(authorityAt(grant, at(101), 'post')).toBe('scope');
        expect(authorityAt(grant, at(101), 'reply')).toBe('permitted');
    });

    it('is the later in the history of two scopes at one ordinal', () => {
        const grant = grantWith([
            { position: at(90) },
            { position: at(100, 1, 0), actions: ['memeplex:reply'] },
            { position: at(100, 1, 0), actions: ['memeplex:post'] },
        ]);

        expect(authorityAt(grant, at(101), 'post')).toBe('permitted');
        expect(authorityAt(grant, at(101), 'reply')).toBe('scope');
    });
});

describe('the end of a grant', () => {
    it('needs a position before every version after the active history', () => {
        // The first is ordered before the position; the second lacks its place
        // in its batch, so the position is unordered with it.
        const grant = grantWith([{ position: at(90) }], { ended: at(100, 1, 0), ends: [at(100, 1, 0), at(100, 1)] });

        expect(authorityAt(grant, at(100, 0, 0))).toBe('after-end');
        expect(authorityAt(grant, at(99))).toBe('permitted');
    });
});
