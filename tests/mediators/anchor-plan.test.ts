import { planAnchor as satoshi, coveredOperations as satoshiCovered, batchSize as satoshiSize } from '../../services/mediators/satoshi/src/batch.ts';
import { planAnchor as ethereum, coveredOperations as ethereumCovered, batchSize as ethereumSize } from '../../services/mediators/ethereum/src/batch.ts';
import { planAnchor as solana, coveredOperations as solanaCovered, batchSize as solanaSize } from '../../services/mediators/solana/src/batch.ts';
import { planAnchor as zcash, coveredOperations as zcashCovered, batchSize as zcashSize, BATCH_OPS_BUDGET } from '../../services/mediators/zcash/src/batch.ts';

// Each mediator is a standalone package with its own copy, so a suite that
// imports one leaves the other three unexercised: breaking ethereum's copy to
// re-broadcast an anchored batch passed every test in this directory.
const IMPLEMENTATIONS = [
    ['satoshi', satoshi, satoshiCovered, satoshiSize],
    ['ethereum', ethereum, ethereumCovered, ethereumSize],
    ['solana', solana, solanaCovered, solanaSize],
    ['zcash', zcash, zcashCovered, zcashSize],
] as const;

// A CID of an operation as the mediators store it: canonical JSON, CIDv1 in base32.
const CID = 'bagaaierauxgv5hddklc6mb5xrabtepcszpzljfytb3bhytaf3cvvqsrv5aya';

// A batch asset is published before the transaction that anchors it can be
// attempted, so every failure path has to be decided rather than improvised:
// one mediator re-cut its batch each cycle and produced 69% of all new DIDs on
// the network in five days (#1033). The decision lives here because the
// mediator modules cannot be imported in a test (#1041).

const OPS = ['op1', 'op2', 'op3'];
const CIDS = ['cid1', 'cid2', 'cid3'];

describe.each(IMPLEMENTATIONS)('%s planAnchor', (_name, planAnchor) => {
    it('mints when nothing is pending', () => {
        expect(planAnchor(undefined, OPS, CIDS)).toEqual({
            action: 'mint', covered: OPS, opids: CIDS,
        });
    });

    it('reuses a batch that was published but never anchored', () => {
        // The failure #1033 was: this used to mint again, stranding the last one.
        expect(planAnchor({ did: 'did:a', opids: CIDS }, OPS, CIDS)).toEqual({
            action: 'reuse', did: 'did:a', covered: OPS, opids: CIDS,
        });
    });

    it('covers only the operations its batch certifies when the queue has grown', () => {
        // Clearing the newer ones would drop operations this anchor never wrote.
        expect(planAnchor({ did: 'did:a', opids: ['cid1', 'cid2'] }, OPS, CIDS)).toEqual({
            action: 'reuse', did: 'did:a', covered: ['op1', 'op2'], opids: ['cid1', 'cid2'],
        });
    });

    it('carries the batch opids, not the queue, so a stamp cannot widen', () => {
        const plan = planAnchor({ did: 'did:a', opids: ['cid1'] }, OPS, CIDS);

        expect(plan.action).toBe('reuse');
        expect(plan.action === 'reuse' && plan.opids).toEqual(['cid1']);
    });

    it('clears without broadcasting once the batch is anchored', () => {
        // Its transaction is on the network and paid for; sending another would
        // anchor the same batch twice.
        expect(planAnchor({ did: 'did:a', opids: CIDS, txid: '0xabc' }, OPS, CIDS)).toEqual({
            action: 'clear', did: 'did:a', covered: OPS,
        });
    });

    it('clears even when its operations have already left the queue', () => {
        // Nothing left to clear, but the batch record still has to be dropped.
        expect(planAnchor({ did: 'did:a', opids: ['gone'], txid: '0xabc' }, OPS, CIDS)).toEqual({
            action: 'clear', did: 'did:a', covered: [],
        });
    });

    it('discards an unanchored batch whose operations have left the queue', () => {
        expect(planAnchor({ did: 'did:stale', opids: ['gone'] }, OPS, CIDS)).toEqual({
            action: 'mint', covered: OPS, opids: CIDS, discarded: 'did:stale',
        });
    });

    it('prefers clearing over reusing when a batch is both anchored and covered', () => {
        // Ordering matters: reuse would re-broadcast a transaction already sent.
        const plan = planAnchor({ did: 'did:a', opids: CIDS, txid: '0xabc' }, OPS, CIDS);

        expect(plan.action).toBe('clear');
    });
});

describe.each(IMPLEMENTATIONS)('%s batch size', (_name, planAnchor, _covered, batchSize) => {
    it('mints a batch of the queue\'s first operations that fit, and leaves the rest queued', () => {
        const cids = Array.from({ length: 1500 }, (_, i) => `${CID.slice(0, -4)}${String(i).padStart(4, '0')}`);
        const operations = cids.map((_, i) => `op${i}`);
        const plan = planAnchor(undefined, operations, cids);
        const size = batchSize(cids);

        expect(size).toBeGreaterThan(900);
        expect(size).toBeLessThan(1500);
        expect(plan).toEqual({ action: 'mint', covered: operations.slice(0, size), opids: cids.slice(0, size) });
        expect(JSON.stringify(cids.slice(0, size)).length).toBeLessThanOrEqual(BATCH_OPS_BUDGET);
        expect(JSON.stringify(cids.slice(0, size + 1)).length).toBeGreaterThan(BATCH_OPS_BUDGET);
    });

    it('leaves room in the operation for everything but the list', () => {
        const opids = Array.from({ length: batchSize(Array(2000).fill(CID)) }, () => CID);
        const asset = {
            type: 'create',
            created: '2026-12-12T00:00:00.000Z',
            registration: { version: 1, type: 'asset', registry: 'hyperswarm' },
            controller: `did:cid:${'b'.repeat(59)}`,
            data: { batch: { version: 1, ops: opids } },
            proof: {
                type: 'EcdsaSecp256k1Signature2019',
                created: '2026-12-12T00:00:00.000Z',
                verificationMethod: `did:cid:${'b'.repeat(59)}#key-1`,
                proofPurpose: 'assertionMethod',
                proofValue: 'x'.repeat(86),
            },
        };

        expect(JSON.stringify(asset).length).toBeLessThanOrEqual(65_536);
    });

    it('mints the whole queue when it fits', () => {
        expect(batchSize(CIDS)).toBe(CIDS.length);
        expect(batchSize([])).toBe(0);
    });
});

describe.each(IMPLEMENTATIONS)('%s coveredOperations', (_name, _plan, coveredOperations) => {
    it('covers the whole queue when no batch is pending', () => {
        expect(coveredOperations(undefined, OPS, CIDS)).toEqual(OPS);
    });

    it('covers nothing once the batch operations have left the queue', () => {
        expect(coveredOperations({ opids: ['gone'] }, OPS, CIDS)).toEqual([]);
    });
});
