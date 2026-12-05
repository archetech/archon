import { authorityAt, positionOn, precedes } from '@didcid/memeplex';
import type { Grant, Position } from '@didcid/memeplex';

// How two positions on one registry compare: docs/plans/memeplex-1436.md,
// "Authority is an interval", and the reference's "Positions on each chain".

const time = '2026-11-02T00:00:00.000Z';
const at = (block: number, receipt: Partial<Position> = {}): Position => ({ block, time, ...receipt });

// An operation at a place in a batch, in a transaction at a place in the block.
const receipt = (txid: string, txidx: number, batchid: string, opidx: number): Partial<Position> => ({ txid, txidx, batchid, opidx });

const CHAINS = ['BTC:mainnet', 'ZEC:mainnet', 'ETH:mainnet', 'SOL:mainnet-beta'];
const PLACE_IN_BLOCK = ['BTC:mainnet', 'ZEC:mainnet', 'ETH:mainnet'];

// Whether each comes before the other.
const order = (a: Position, b: Position, registry: string) => [precedes(a, b, registry), precedes(b, a, registry)];

describe('precedes', () => {
    it.each(CHAINS)('puts a lower block first on %s, whatever the receipts say', registry => {
        expect(order(at(100, receipt('a', 9, 'x', 9)), at(101, receipt('b', 0, 'y', 0)), registry)).toStrictEqual([true, false]);
        expect(order(at(100), at(101), registry)).toStrictEqual([true, false]);
    });

    it.each(CHAINS)('orders two operations of one batch in one transaction by their places in the batch on %s', registry => {
        expect(order(at(100, receipt('a', 3, 'x', 0)), at(100, receipt('a', 3, 'x', 1)), registry)).toStrictEqual([true, false]);
    });

    it.each(PLACE_IN_BLOCK)('orders two transactions of one block by their places in it on %s', registry => {
        expect(order(at(100, receipt('a', 1, 'x', 5)), at(100, receipt('b', 2, 'y', 0)), registry)).toStrictEqual([true, false]);
    });

    it('leaves two transactions of one block unordered on Solana, where the index is local to a transaction', () => {
        expect(order(at(100, receipt('a', 0, 'x', 0)), at(100, receipt('b', 1, 'y', 0)), 'SOL:mainnet-beta')).toStrictEqual([false, false]);
    });

    it.each(CHAINS)('orders two batches of one transaction by their places in it on %s', registry => {
        expect(order(at(100, receipt('a', 0, 'x', 5)), at(100, receipt('a', 1, 'y', 0)), registry)).toStrictEqual([true, false]);
    });

    it.each(CHAINS)('leaves two batches at one place in one transaction unordered on %s', registry => {
        expect(order(at(100, receipt('a', 0, 'x', 0)), at(100, receipt('a', 0, 'y', 1)), registry)).toStrictEqual([false, false]);
    });

    it.each(CHAINS)('leaves two equal positions unordered on %s', registry => {
        expect(order(at(100, receipt('a', 0, 'x', 0)), at(100, receipt('a', 0, 'x', 0)), registry)).toStrictEqual([false, false]);
        expect(order(at(100), at(100), registry)).toStrictEqual([false, false]);
    });

    it.each(CHAINS)('leaves two positions in one block unordered on %s when either lacks a field the comparison needs', registry => {
        const full = receipt('a', 0, 'x', 0);

        for (const field of ['txid', 'txidx', 'batchid', 'opidx'] as const) {
            const { [field]: missing, ...rest } = receipt('a', 0, 'x', 1);
            void missing;

            expect([field, order(at(100, full), at(100, rest), registry)]).toStrictEqual([field, [false, false]]);
        }
        expect(order(at(100, receipt('a', 1, 'x', 0)), at(100, { txid: 'b', batchid: 'y', opidx: 0 }), registry)).toStrictEqual([false, false]);
    });

    it('leaves two transactions of one block unordered on a registry it knows nothing of', () => {
        expect(order(at(100, receipt('a', 1, 'x', 0)), at(100, receipt('b', 2, 'y', 0)), 'BTC:signet')).toStrictEqual([false, false]);
    });
});

describe('positionOn', () => {
    const version = (upperBound: Record<string, unknown>) => ({
        didDocumentMetadata: { timestamp: { chain: 'BTC:mainnet', upperBound: { height: 100, timeISO: time, ...upperBound } } },
    });

    it('reads the receipt within the block that a Gatekeeper reports', () => {
        expect(positionOn(version({ time: 1, blockid: 'h', txid: 'a', txidx: 2, batchid: 'x', opidx: 3 }), 'BTC:mainnet'))
            .toStrictEqual({ block: 100, time, txid: 'a', txidx: 2, batchid: 'x', opidx: 3 });
    });

    it('leaves out a receipt field it cannot read', () => {
        expect(positionOn(version({ txid: '', txidx: -1, batchid: 7, opidx: 1.5 }), 'BTC:mainnet')).toStrictEqual({ block: 100, time });
    });
});

describe('the scope in force', () => {
    it('is not a scope that an earlier one in the history comes after on the chain', () => {
        // Three scopes of one block on Solana, in history order: the last comes
        // before the first in their transaction, and the second is unordered
        // with both.
        const scope = (position: Position, actions?: string[]) => ({ position, ...(actions ? { actions } : {}) });
        const grant = {
            status: 'valid',
            user: 'did:cid:user',
            client: 'did:cid:client',
            registry: 'SOL:mainnet-beta',
            versions: [
                scope(at(90)),
                scope(at(100, receipt('a', 2, 'x', 0)), ['memeplex:reply']),
                scope(at(100, receipt('b', 0, 'y', 0)), ['memeplex:reply']),
                scope(at(100, receipt('a', 1, 'x', 0)), ['memeplex:post']),
            ],
            pending: false,
        } as unknown as Extract<Grant, { status: 'valid' }>;

        expect(authorityAt(grant, at(101), 'post')).toBe('scope');
        expect(authorityAt(grant, at(101), 'reply')).toBe('permitted');
    });
});
