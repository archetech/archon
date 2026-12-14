import { readFileSync } from 'fs';
import {
    Head,
    bucketCount,
    bucketOf,
    sentDigest,
    summarize,
    toBase64,
    validBucketCount,
} from '../../services/mediators/hyperswarm/src/buckets.ts';

interface Case {
    name: string;
    heads: Head[];
    bucketsGiven?: number;
    buckets: number;
    count: number;
    bucketOf: Record<string, number>;
    nonEmptyBuckets: Record<string, { entries: string[]; digest: string; sent: string }>;
    emptyBucketDigest: string;
    root: string;
}

const vectors = JSON.parse(readFileSync(new URL('./hyperswarm-buckets-vectors.json', import.meta.url), 'utf-8')) as {
    bucketCounts: [number, number][];
    cases: Case[];
};

describe('bucketCount', () => {
    it.each(vectors.bucketCounts)('is %i DIDs ÷ 64 as a power of two between 256 and 65,536: %i', (dids, buckets) => {
        expect(bucketCount(dids)).toBe(buckets);
    });
});

describe('validBucketCount', () => {
    it('accepts each power of two from 256 to 65,536 and nothing else', () => {
        for (let count = 256; count <= 65_536; count *= 2) {
            expect(validBucketCount(count)).toBe(true);
        }
        for (const value of [0, 1, 128, 300, 131_072, 256.5, '256', null, undefined, -256, Number.NaN]) {
            expect(validBucketCount(value)).toBe(false);
        }
    });
});

describe.each(vectors.cases)('the vectors: $name', vector => {
    const check = (heads: Head[]) => {
        const summary = summarize(heads, vector.bucketsGiven);

        expect(summary.buckets).toBe(vector.buckets);
        expect(summary.count).toBe(vector.count);
        for (const [did, bucket] of Object.entries(vector.bucketOf)) {
            expect(bucketOf(did, vector.buckets)).toBe(bucket);
        }
        summary.digests.forEach((digest, bucket) => {
            const expected = vector.nonEmptyBuckets[String(bucket)];
            expect(toBase64(digest)).toBe(expected?.digest ?? vector.emptyBucketDigest);
            if (expected) expect(sentDigest(digest)).toBe(expected.sent);
        });
        expect(toBase64(summary.root)).toBe(vector.root);
    };

    it('gives the buckets, digests and root', () => check(vector.heads));

    it('does not depend on the order of the heads', () => check([...vector.heads].reverse()));
});

describe('summarize', () => {
    it('changes the root when a head changes, and when the number of DIDs does', () => {
        const heads: Head[] = [['did:cid:a', 'bafy1'], ['did:cid:b', 'bafy2']];
        const root = toBase64(summarize(heads).root);

        expect(toBase64(summarize([['did:cid:a', 'bafy1'], ['did:cid:b', 'bafy3']]).root)).not.toBe(root);
        expect(toBase64(summarize(heads.slice(0, 1)).root)).not.toBe(root);
        expect(toBase64(summarize([...heads]).root)).toBe(root);
    });
});
