import { readFileSync } from 'node:fs';
import request from 'supertest';
import Gatekeeper from '@didcid/gatekeeper';
import Db from '@didcid/gatekeeper/db/json-memory.ts';
import MemoryClient from '@didcid/ipfs/memory';
import { servedType, SERVED_TYPES } from '@didcid/common/utils';
import { createGatekeeperApp } from '../../services/gatekeeper/server/src/gatekeeper-api.ts';
import config from '../../services/gatekeeper/server/src/config.js';

// The routes that read stored bytes never send them as a type a browser
// renders as a page, and every answer they give has `nosniff` and a sandbox
// policy. The Rust port answers the same
// (`rust/services/gatekeeper/tests/ipfs_stored_bytes.rs`).

const vectors = JSON.parse(readFileSync('tests/gatekeeper/stream-type-vectors.json', 'utf8')) as {
    vectors: { requested: string | null; served: string }[];
};

const CSP = "sandbox; default-src 'none'";
const PAGE = Buffer.from('<html><script>alert(document.domain)</script></html>');
const MISSING = 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy';

describe('servedType', () => {
    it.each(vectors.vectors)('sends $requested as $served', ({ requested, served }) => {
        expect(servedType(requested ?? undefined)).toBe(served);
    });

    it('is tested for every type it sends', () => {
        const tested = vectors.vectors.filter(vector => vector.requested === vector.served).map(vector => vector.served);

        expect([...SERVED_TYPES].sort()).toStrictEqual([...tested].sort());
    });

    it('sends a repeated type as octet-stream', () => {
        expect(servedType(['image/png', 'text/html'])).toBe('application/octet-stream');
    });
});

let app: ReturnType<typeof createGatekeeperApp>['app'];
let data: string;
let text: string;
let json: string;

beforeAll(async () => {
    const gatekeeper = new Gatekeeper({ db: new Db('ipfs-stored-bytes'), ipfs: new MemoryClient() });
    data = await gatekeeper.addData(PAGE);
    text = await gatekeeper.addText(PAGE.toString());
    json = await gatekeeper.addJSON({ page: '<script>alert(1)</script>' });
    ({ app } = createGatekeeperApp({ gatekeeper, config: { ...config, adminApiKey: '', fallbackURL: '', confirmFallbackURL: '' } }));
});

// Reads the body as bytes, whatever type it is sent as.
function binary(res: any, done: (error: Error | null, body: Buffer) => void): void {
    const chunks: Buffer[] = [];
    res.on('data', (chunk: Buffer) => chunks.push(chunk));
    res.on('end', () => done(null, Buffer.concat(chunks)));
}

function expectProtected(response: request.Response): void {
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-security-policy']).toBe(CSP);
}

describe('GET /api/v1/ipfs/stream/:cid', () => {
    it.each(vectors.vectors.filter(vector => vector.requested !== null))('sends type $requested as $served', async ({ requested, served }) => {
        const response = await request(app).get(`/api/v1/ipfs/stream/${data}`).query({ type: requested! }).buffer(true).parse(binary);

        expect(response.status).toBe(200);
        expect(response.body).toStrictEqual(PAGE);
        expect(response.headers['content-type']).toBe(served);
        expectProtected(response);
    });

    it('sends no type as octet-stream', async () => {
        const response = await request(app).get(`/api/v1/ipfs/stream/${data}`);

        expect(response.headers['content-type']).toBe('application/octet-stream');
        expectProtected(response);
    });

    it('protects a range, a refused range, HEAD and a missing CID', async () => {
        const answers = [
            await request(app).get(`/api/v1/ipfs/stream/${data}?type=text/html`).set('Range', 'bytes=0-5'),
            await request(app).get(`/api/v1/ipfs/stream/${data}?type=text/html`).set('Range', 'bytes=1000-'),
            await request(app).head(`/api/v1/ipfs/stream/${data}?type=text/html`),
            await request(app).get(`/api/v1/ipfs/stream/${MISSING}?type=text/html`),
        ];

        expect(answers.map(response => response.status)).toStrictEqual([206, 416, 200, 500]);
        for (const response of answers) {
            expect(response.headers['content-type'] ?? '').not.toMatch(/html/);
            expectProtected(response);
        }
    });
});

describe('the other reads of stored bytes', () => {
    it.each([
        ['text', () => `/api/v1/ipfs/text/${text}`, 'text/plain; charset=utf-8'],
        ['data', () => `/api/v1/ipfs/data/${data}`, 'application/octet-stream'],
        ['json', () => `/api/v1/ipfs/json/${json}`, 'application/json; charset=utf-8'],
    ])('sends %s with its own type and the headers', async (_name, path, type) => {
        const response = await request(app).get(path());

        expect(response.status).toBe(200);
        expect(response.headers['content-type']).toBe(type);
        expectProtected(response);
    });

    it.each([
        `/api/v1/ipfs/text/${MISSING}`,
        `/api/v1/ipfs/text/${MISSING}?limit=x`,
        `/api/v1/ipfs/data/${MISSING}`,
        `/api/v1/ipfs/json/${MISSING}`,
    ])('protects the error from %s', async (path) => {
        const response = await request(app).get(path);

        expect(response.status).toBeGreaterThanOrEqual(400);
        expectProtected(response);
    });
});
