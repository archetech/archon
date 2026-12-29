import { gzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import request from 'supertest';
import { indexerReads, nodeReads } from '../../services/memepool/src/passthrough.ts';

// The service's mounts that pass the pages' reads on to the indexer and the
// node. Each upstream here is a server that records what reached it.

interface Seen {
    method: string;
    url: string;
    headers: Record<string, string | string[] | undefined>;
}

let upstream: Server;
let upstreamURL: string;
let seen: Seen[] = [];
let answer: (req: express.Request, res: express.Response) => void;

beforeAll(async () => {
    const app = express();

    app.use((req, res) => {
        seen.push({ method: req.method, url: req.originalUrl, headers: req.headers });
        answer(req, res);
    });
    upstream = await new Promise<Server>(resolve => {
        const server = app.listen(0, '127.0.0.1', () => resolve(server));
    });
    upstreamURL = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
});

afterAll(async () => {
    await new Promise(resolve => upstream.close(resolve));
});

beforeEach(() => {
    seen = [];
    answer = (_req, res) => {
        res.json({ ok: true });
    };
});

const site = (indexer: string | undefined = upstreamURL, node: string | undefined = upstreamURL) => express()
    .use('/memeplex', indexerReads(indexer))
    .use('/node', nodeReads(node));

const STORED = {
    'x-content-type-options': 'nosniff',
    'content-security-policy': "sandbox; default-src 'none'",
};

describe('the indexer\'s reads', () => {
    it('passes a read on with its path and query, and the answer back', async () => {
        answer = (_req, res) => {
            res.status(200).set('Cache-Control', 'no-store').json({ items: [1, 2] });
        };

        const response = await request(site()).get('/memeplex/api/v1/timeline?authors=did:cid:a&limit=5');

        expect(response.status).toBe(200);
        expect(response.body).toStrictEqual({ items: [1, 2] });
        expect(response.headers['content-type']).toMatch(/^application\/json/);
        expect(response.headers['cache-control']).toBe('no-store');
        expect(seen).toMatchObject([{ method: 'GET', url: '/api/v1/timeline?authors=did:cid:a&limit=5' }]);
    });

    it('passes on the upstream\'s status', async () => {
        answer = (_req, res) => {
            res.status(404).json({ error: 'no-publication' });
        };

        const response = await request(site()).get('/memeplex/api/v1/publications/did:cid:a');

        expect(response.status).toBe(404);
        expect(response.body).toStrictEqual({ error: 'no-publication' });
    });

    it('sends the upstream no cookie, credentials or encoding of the browser\'s', async () => {
        await request(site()).get('/memeplex/api/v1/timeline')
            .set('Cookie', 'memepool_session=secret')
            .set('Authorization', 'Bearer secret')
            .set('Accept-Encoding', 'zstd, gzip');

        expect(seen[0].headers.cookie).toBeUndefined();
        expect(seen[0].headers.authorization).toBeUndefined();
        expect(seen[0].headers['accept-encoding']).toBe('identity');
    });

    it('passes back no cookie the upstream sets', async () => {
        answer = (_req, res) => {
            res.cookie('taken', 'yes').json({});
        };

        const response = await request(site()).get('/memeplex/api/v1/timeline');

        expect(response.status).toBe(200);
        expect(response.headers['set-cookie']).toBeUndefined();
    });

    it('takes reads only', async () => {
        const response = await request(site()).post('/memeplex/api/v1/timeline').send({ authors: [] });

        expect(response.status).toBe(405);
        expect(response.headers.allow).toBe('GET, HEAD');
        expect(seen).toHaveLength(0);
    });

    it('reaches nothing of the indexer outside its API', async () => {
        for (const path of ['/memeplex/metrics', '/memeplex/api/v1/../../metrics', '/memeplex/api/v1/%2e%2e/%2e%2e/metrics', '/memeplex/api/v2/timeline']) {
            expect((await request(site()).get(path)).status).toBe(404);
        }
        expect(seen).toHaveLength(0);
    });

    it('answers 501 on a site with no indexer', async () => {
        const response = await request(site('')).get('/memeplex/api/v1/timeline');

        expect(response.status).toBe(501);
    });
});

describe('the node\'s reads', () => {
    it('passes on each of the five reads, with the parameter as one segment', async () => {
        const reads = [
            ['/node/api/v1/ipfs/stream/bafkcid', '/api/v1/ipfs/stream/bafkcid'],
            ['/node/api/v1/ipfs/text/bafkcid', '/api/v1/ipfs/text/bafkcid'],
            ['/node/api/v1/ipfs/data/bafkcid', '/api/v1/ipfs/data/bafkcid'],
            ['/node/api/v1/versions/bagaaiera', '/api/v1/versions/bagaaiera'],
            ['/node/api/v1/did/did:cid:bagaaiera', '/api/v1/did/did:cid:bagaaiera'],
            ['/node/api/v1/did/did%3Acid%3Abagaaiera', '/api/v1/did/did:cid:bagaaiera'],
        ];

        for (const [asked] of reads) {
            expect((await request(site()).get(asked)).status).toBe(200);
        }
        expect(seen.map(each => each.url)).toStrictEqual(reads.map(([, sent]) => sent));
    });

    it('passes on only the query the node reads take', async () => {
        await request(site()).get('/node/api/v1/ipfs/stream/bafkcid?type=audio%2Fmpeg&filename=a.mp3&limit=10&secret=1');

        expect(seen[0].url).toBe('/api/v1/ipfs/stream/bafkcid?limit=10&type=audio%2Fmpeg&filename=a.mp3');
    });

    it('reaches no other route of the node', async () => {
        for (const path of ['/node/api/v1/registries', '/node/api/v1/did/did:cid:a/genesis', '/node/api/v1/ipfs/stream', '/node/metrics', '/node/api/v1/did/../registries']) {
            const response = await request(site()).get(path);

            expect(response.status).toBe(404);
            expect(response.headers).toMatchObject(STORED);
        }
        expect(seen).toHaveLength(0);
    });

    it('sends the node no parameter that would arrive as a dot segment', async () => {
        for (const path of ['/node/api/v1/did/%2e%2e', '/node/api/v1/did/%2E', '/node/api/v1/did/.%2e']) {
            expect([400, 404]).toContain((await request(site()).get(path)).status);
        }
        expect(seen).toHaveLength(0);
    });

    it('forwards a byte range and passes the partial answer back', async () => {
        answer = (req, res) => {
            res.status(206).set({
                'Content-Type': 'audio/mpeg',
                'Content-Range': 'bytes 2-4/10',
                'Accept-Ranges': 'bytes',
            }).end(Buffer.from('cde'));
        };

        const response = await request(site()).get('/node/api/v1/ipfs/stream/bafkcid?type=audio%2Fmpeg').set('Range', 'bytes=2-4').set('If-Range', '"x"');

        expect(seen[0].headers.range).toBe('bytes=2-4');
        expect(seen[0].headers['if-range']).toBe('"x"');
        expect(response.status).toBe(206);
        expect(response.headers['content-range']).toBe('bytes 2-4/10');
        expect(response.headers['accept-ranges']).toBe('bytes');
        expect(response.headers['content-type']).toBe('audio/mpeg');
        expect(Buffer.from(response.body).toString()).toBe('cde');
    });

    it('serves stored bytes only as a type on the list, with the stored-bytes headers', async () => {
        answer = (_req, res) => {
            res.set('Content-Type', 'text/html').send('<script>alert(1)</script>');
        };

        const page = await request(site()).get('/node/api/v1/ipfs/text/bafkcid');

        expect(page.headers['content-type']).toBe('application/octet-stream');
        expect(page.headers).toMatchObject(STORED);

        answer = (_req, res) => {
            res.json({ didDocument: { id: 'did:cid:a' } });
        };

        const resolved = await request(site()).get('/node/api/v1/did/did:cid:a');

        expect(resolved.headers['content-type']).toBe('application/json');
        expect(resolved.body).toStrictEqual({ didDocument: { id: 'did:cid:a' } });
    });

    it('adds the stored-bytes headers to the node\'s errors', async () => {
        answer = (_req, res) => {
            res.status(413).json({ error: 'Content too large', limit: 10 });
        };

        const response = await request(site()).get('/node/api/v1/ipfs/text/bafkcid?limit=10');

        expect(response.status).toBe(413);
        expect(response.headers).toMatchObject(STORED);
    });

    it('passes on a body the upstream encoded anyway without a length that no longer fits it', async () => {
        const text = 'a body that the upstream compressed although it was asked not to';

        answer = (_req, res) => {
            const encoded = gzipSync(text);

            res.set({ 'Content-Type': 'text/plain', 'Content-Encoding': 'gzip', 'Content-Length': String(encoded.length) }).end(encoded);
        };

        const response = await request(site()).get('/node/api/v1/ipfs/text/bafkcid');

        expect(seen[0].headers['accept-encoding']).toBe('identity');
        expect(response.headers['content-encoding']).toBeUndefined();
        expect(response.headers['content-length']).toBeUndefined();
        expect(response.text).toBe(text);
    });

    it('answers HEAD with the node\'s status and headers and no body', async () => {
        answer = (_req, res) => {
            res.set({ 'Content-Type': 'application/pdf', 'Content-Length': '1234', 'Accept-Ranges': 'bytes' }).end();
        };

        const response = await request(site()).head('/node/api/v1/ipfs/stream/bafkcid?type=application%2Fpdf');

        expect(seen[0].method).toBe('HEAD');
        expect(response.status).toBe(200);
        expect(response.headers['content-length']).toBe('1234');
        expect(response.headers['content-type']).toBe('application/pdf');
    });

    it('answers 502, with the stored-bytes headers, when the node cannot be reached', async () => {
        const response = await request(site(upstreamURL, 'http://127.0.0.1:1')).get('/node/api/v1/did/did:cid:a');

        expect(response.status).toBe(502);
        expect(response.headers).toMatchObject(STORED);
    });

    it('takes reads only', async () => {
        const response = await request(site()).post('/node/api/v1/ipfs/text/bafkcid').send('text');

        expect(response.status).toBe(405);
        expect(response.headers).toMatchObject(STORED);
        expect(seen).toHaveLength(0);
    });
});
