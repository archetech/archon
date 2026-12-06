import { readFileSync } from 'node:fs';
import request from 'supertest';
import Gatekeeper from '@didcid/gatekeeper';
import Db from '@didcid/gatekeeper/db/json-memory.ts';
import MemoryClient from '@didcid/ipfs/memory';
import type { DataRange } from '@didcid/ipfs/types';
import { createGatekeeperApp } from '../../services/gatekeeper/server/src/gatekeeper-api.ts';
import { byteRange } from '../../services/gatekeeper/server/src/v1-ipfs-router.ts';
import config from '../../services/gatekeeper/server/src/config.js';

// `GET /ipfs/stream/:cid` serves a single range of bytes (RFC 9110), reads only
// those bytes from IPFS, and ignores a `Range` header it does not serve. The
// Rust port answers the same (`rust/services/gatekeeper/tests/ipfs_stream_ranges.rs`).

const vectors = JSON.parse(readFileSync('tests/gatekeeper/byte-range-vectors.json', 'utf8')) as {
    vectors: { header: string | null; size: number; expected: null | 'unsatisfiable' | [number, number] }[];
};

describe('byteRange', () => {
    it.each(vectors.vectors)('reads $header against $size bytes', ({ header, size, expected }) => {
        const range = byteRange(header ?? undefined, size);

        if (expected === null || expected === 'unsatisfiable') {
            expect(range).toBe(expected ?? undefined);
        } else {
            expect(range).toStrictEqual({ start: expected[0], end: expected[1] });
        }
    });
});

// The size of the pieces the stand-in yields, so that a read spans several
// pieces and most ranges begin or end inside one.
const PIECE = 4;

// MemoryClient, recording each read and yielding what it reads in pieces, as a
// node yields a file block by block.
class PiecedClient extends MemoryClient {
    reads: [string, DataRange | undefined][] = [];

    async *getDataStream(cid: string, range?: DataRange): AsyncIterable<Uint8Array> {
        this.reads.push([cid, range]);
        for await (const bytes of super.getDataStream(cid, range)) {
            for (let at = 0; at < bytes.length; at += PIECE) {
                yield bytes.slice(at, at + PIECE);
            }
        }
    }
}

const content = Buffer.from(Array.from({ length: 100 }, (_, index) => index));

let ipfs: PiecedClient;
let app: ReturnType<typeof createGatekeeperApp>['app'];
let cid: string;

beforeAll(async () => {
    ipfs = new PiecedClient();
    const gatekeeper = new Gatekeeper({ db: new Db('ipfs-stream-ranges'), ipfs });
    cid = await gatekeeper.addData(content);
    ({ app } = createGatekeeperApp({ gatekeeper, config: { ...config, adminApiKey: '', fallbackURL: '', confirmFallbackURL: '' } }));
});

beforeEach(() => {
    ipfs.reads = [];
});

function binary(res: any, done: (error: Error | null, body: Buffer) => void): void {
    const chunks: Buffer[] = [];
    res.on('data', (chunk: Buffer) => chunks.push(chunk));
    res.on('end', () => done(null, Buffer.concat(chunks)));
}

function get(path: string, range?: string, method: 'get' | 'head' = 'get') {
    const asked = request(app)[method](path);

    if (range !== undefined) {
        asked.set('Range', range);
    }

    return method === 'get' ? asked.buffer(true).parse(binary) : asked;
}

describe('GET /api/v1/ipfs/stream/:cid', () => {
    it('answers a request without Range with the whole file', async () => {
        const response = await get(`/api/v1/ipfs/stream/${cid}`);

        expect(response.status).toBe(200);
        expect(response.body).toStrictEqual(content);
        expect(response.headers['accept-ranges']).toBe('bytes');
        expect(response.headers['content-length']).toBe('100');
        expect(response.headers['content-range']).toBeUndefined();
        expect(response.headers['content-type']).toBe('application/octet-stream');
        expect(ipfs.reads).toStrictEqual([[cid, undefined]]);
    });

    it.each([
        ['bytes=10-19', 10, 19],
        ['bytes=6-6', 6, 6],
        ['bytes=90-', 90, 99],
        ['bytes=-5', 95, 99],
        ['bytes=-1000', 0, 99],
        ['bytes=95-1000', 95, 99],
        ['bytes=0-', 0, 99],
    ])('serves %s and reads only its bytes', async (range, first, last) => {
        const response = await get(`/api/v1/ipfs/stream/${cid}`, range);

        expect(response.status).toBe(206);
        expect(response.body).toStrictEqual(content.subarray(first, last + 1));
        expect(response.headers['content-range']).toBe(`bytes ${first}-${last}/100`);
        expect(response.headers['content-length']).toBe(String(last - first + 1));
        expect(response.headers['accept-ranges']).toBe('bytes');
        expect(ipfs.reads).toStrictEqual([[cid, { offset: first, length: last - first + 1 }]]);
    });

    it('keeps the type and file name on a range', async () => {
        const response = await get(`/api/v1/ipfs/stream/${cid}?type=video/mp4&filename=clip.mp4`, 'bytes=0-3');

        expect(response.status).toBe(206);
        expect(response.headers['content-type']).toBe('video/mp4');
        // A token file name may be sent with or without quotes, depending on the version of content-disposition.
        expect(response.headers['content-disposition']).toMatch(/^attachment; filename="?clip\.mp4"?$/);
        expect(response.body).toStrictEqual(content.subarray(0, 4));
    });

    it.each(['bytes=100-', 'bytes=100-200', 'bytes=-0'])('refuses %s with 416', async (range) => {
        const response = await get(`/api/v1/ipfs/stream/${cid}`, range);

        expect(response.status).toBe(416);
        expect(response.headers['content-range']).toBe('bytes */100');
        expect(response.headers['content-length']).toBe('0');
        expect(response.headers['accept-ranges']).toBe('bytes');
        expect(response.body).toStrictEqual(Buffer.alloc(0));
        expect(ipfs.reads).toStrictEqual([]);
    });

    it.each(['bytes=0-1,5-6', 'items=0-9', 'bytes=9-0', 'bytes=a-9', 'bytes=-'])('ignores %s and sends the whole file', async (range) => {
        const response = await get(`/api/v1/ipfs/stream/${cid}`, range);

        expect(response.status).toBe(200);
        expect(response.body).toStrictEqual(content);
        expect(response.headers['content-range']).toBeUndefined();
        expect(response.headers['content-length']).toBe('100');
        expect(ipfs.reads).toStrictEqual([[cid, undefined]]);
    });

    it('serves the range whatever If-Range says, since a CID never changes', async () => {
        const response = await get(`/api/v1/ipfs/stream/${cid}`, 'bytes=0-3').set('If-Range', '"other"');

        expect(response.status).toBe(206);
        expect(response.body).toStrictEqual(content.subarray(0, 4));
    });

    it('answers HEAD with the whole file\'s headers alone, whatever Range says', async () => {
        const whole = await get(`/api/v1/ipfs/stream/${cid}`, undefined, 'head');
        expect(whole.status).toBe(200);
        expect(whole.headers['content-length']).toBe('100');
        expect(whole.headers['accept-ranges']).toBe('bytes');

        // RFC 9110 applies Range to GET alone.
        for (const range of ['bytes=10-19', 'bytes=100-']) {
            const ranged = await get(`/api/v1/ipfs/stream/${cid}`, range, 'head');
            expect(ranged.status).toBe(200);
            expect(ranged.headers['content-length']).toBe('100');
            expect(ranged.headers['accept-ranges']).toBe('bytes');
            expect(ranged.headers['content-range']).toBeUndefined();
        }

        expect(ipfs.reads).toStrictEqual([]);
    });

    it('answers a missing CID alike with or without Range', async () => {
        const missing = 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy';

        const plain = await get(`/api/v1/ipfs/stream/${missing}`);
        const ranged = await get(`/api/v1/ipfs/stream/${missing}`, 'bytes=0-9');

        expect(plain.status).toBe(500);
        expect(ranged.status).toBe(plain.status);
        expect(ranged.body).toStrictEqual(plain.body);
        expect(ranged.headers['content-range']).toBeUndefined();
    });
});

describe('MemoryClient ranges', () => {
    it('reads the part a range names and reports the size', async () => {
        const memory = new MemoryClient();
        const stored = await memory.addData(content);
        const read = async (range?: DataRange) => {
            const chunks: Uint8Array[] = [];
            for await (const chunk of memory.getDataStream(stored, range)) {
                chunks.push(chunk);
            }
            return Buffer.concat(chunks);
        };

        expect(await memory.getDataSize(stored)).toBe(100);
        expect(await read()).toStrictEqual(content);
        expect(await read({ offset: 10, length: 5 })).toStrictEqual(content.subarray(10, 15));
        expect(await read({ offset: 98 })).toStrictEqual(content.subarray(98));
    });
});
