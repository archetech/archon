// The bucket rules for reconciling two nodes' heads (#1991). Each exportable DID
// has a head: the canonical CID of the last operation in its accepted history.
// DIDs are grouped into buckets, each bucket has a digest of its entries, and
// the root is a digest of every bucket digest and the number of DIDs. Two nodes
// with the same root hold the same accepted histories; a bucket whose digests
// differ holds a DID whose heads differ.
//
// `tests/mediators/hyperswarm-buckets-vectors.json` gives sets of heads and the
// buckets, digests and root they produce, for any other implementation.

import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';

export const MIN_BUCKETS = 256;
export const MAX_BUCKETS = 65_536;
/** How many DIDs a bucket holds on average, which sets the bucket count. */
export const DIDS_PER_BUCKET = 64;
/** Bytes of a bucket digest sent in a `sync` message. */
export const SENT_DIGEST_BYTES = 16;

export type Head = [did: string, head: string];

export interface Summary {
    /** The bucket count. */
    buckets: number;
    /** The number of DIDs with a head. */
    count: number;
    /** SHA-256 of each bucket's entries, in bucket order. */
    digests: Uint8Array[];
    /** SHA-256 of the bucket digests followed by the count. */
    root: Uint8Array;
}

/**
 * The bucket count for this many DIDs: the count divided by 64, rounded up to a
 * power of two, and kept between 256 and 65,536.
 */
export function bucketCount(dids: number): number {
    const wanted = Math.ceil(dids / DIDS_PER_BUCKET);
    let count = MIN_BUCKETS;

    while (count < wanted && count < MAX_BUCKETS) {
        count *= 2;
    }

    return count;
}

/** Whether a peer's bucket count is one these rules produce. */
export function validBucketCount(value: unknown): value is number {
    return Number.isInteger(value)
        && (value as number) >= MIN_BUCKETS
        && (value as number) <= MAX_BUCKETS
        && ((value as number) & ((value as number) - 1)) === 0;
}

/** The first 4 bytes, big-endian, of SHA-256 of the DID, modulo the bucket count. */
export function bucketOf(did: string, buckets: number): number {
    const hash = sha256(utf8ToBytes(did));
    const value = ((hash[0] << 24) | (hash[1] << 16) | (hash[2] << 8) | hash[3]) >>> 0;
    return value % buckets;
}

// Every DID and CID is ASCII, so comparing UTF-16 code units is ASCII order.
const ascii = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** SHA-256 of a bucket's entries, each `did\nhead`, sorted and joined with `\n`. */
export function bucketDigest(entries: string[]): Uint8Array {
    return sha256(utf8ToBytes([...entries].sort(ascii).join('\n')));
}

/** SHA-256 of the bucket digests concatenated, then the count as a uint64, big-endian. */
export function rootOf(digests: Uint8Array[], count: number): Uint8Array {
    const bytes = new Uint8Array(digests.length * 32 + 8);

    digests.forEach((digest, i) => bytes.set(digest, i * 32));
    new DataView(bytes.buffer).setBigUint64(digests.length * 32, BigInt(count));

    return sha256(bytes);
}

/** The summary of these heads, with the given bucket count or the one their number sets. */
export function summarize(heads: Head[], buckets = bucketCount(heads.length)): Summary {
    const entries: string[][] = Array.from({ length: buckets }, () => []);

    for (const [did, head] of heads) {
        entries[bucketOf(did, buckets)].push(`${did}\n${head}`);
    }

    const digests = entries.map(bucketDigest);
    return { buckets, count: heads.length, digests, root: rootOf(digests, heads.length) };
}

export const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

/** A bucket digest as it is sent: base64 of its first 16 bytes. */
export const sentDigest = (digest: Uint8Array) => toBase64(digest.subarray(0, SENT_DIGEST_BYTES));
