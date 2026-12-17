import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import GatekeeperClient from '@didcid/clients/gatekeeper';

import { createV1Router } from '../../services/drawbridge/server/src/v1-router.ts';
import defaultConfig from '../../services/drawbridge/server/src/config.ts';

// Drawbridge never sends stored bytes as a type a browser renders as a page,
// and every answer of a route that reads them has `nosniff` and a sandbox
// policy, whatever its Gatekeeper sends. The Gatekeeper here is a real server
// that sends any type it is asked for, and no such headers, reached through
// the real client.

const vectors = JSON.parse(readFileSync('tests/gatekeeper/stream-type-vectors.json', 'utf8')) as {
    vectors: { requested: string | null; served: string }[];
};

const CID = 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy';
const CSP = "sandbox; default-src 'none'";
const PAGE = '<html><script>alert(document.domain)</script></html>';

let server: http.Server;
let asked: URL[];
let status: number;
let app: express.Express;

beforeAll(async () => {
    server = http.createServer((req, res) => {
        const url = new URL(req.url!, 'http://upstream');
        asked.push(url);

        if (status !== 200) {
            res.writeHead(status, { 'Content-Type': 'text/html' });
            res.end(PAGE);
            return;
        }
        if (url.pathname.startsWith('/api/v1/ipfs/json/')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ page: PAGE }));
            return;
        }
        // An older Gatekeeper sends the type it is asked for, whatever it is.
        res.writeHead(200, { 'Content-Type': url.searchParams.get('type') ?? 'text/html' });
        res.end(req.method === 'HEAD' ? undefined : PAGE);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));

    const gatekeeper = await GatekeeperClient.create({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });

    app = express();
    app.use('/api/v1', createV1Router({
        gatekeeper,
        config: defaultConfig as any,
        logger: { error: jest.fn(), info: jest.fn() } as any,
        l402Options: {} as any,
        authMiddleware: [],
        getServiceVersion: () => '9.9.9',
        serviceCommit: 'abc1234',
        resolveDidCommEndpoint: async () => null,
        lightningRateLimit: (_req: any, _res: any, next: any) => next(),
        proxyLightningMediatorRequest: jest.fn<any>(),
    }));
});

afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
});

beforeEach(() => {
    asked = [];
    status = 200;
});

function binary(res: any, done: (error: Error | null, body: Buffer) => void): void {
    const chunks: Buffer[] = [];
    res.on('data', (chunk: Buffer) => chunks.push(chunk));
    res.on('end', () => done(null, Buffer.concat(chunks)));
}

function expectProtected(response: request.Response): void {
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-security-policy']).toBe(CSP);
}

describe('GET /api/v1/ipfs/stream/:cid through Drawbridge', () => {
    it.each(vectors.vectors.filter(vector => vector.requested !== null))('asks for and sends type $requested as $served', async ({ requested, served }) => {
        const response = await request(app).get(`/api/v1/ipfs/stream/${CID}`).query({ type: requested! }).buffer(true).parse(binary);

        expect(asked[0].searchParams.get('type')).toBe(served);
        expect(response.status).toBe(200);
        expect(response.body).toStrictEqual(Buffer.from(PAGE));
        expect(response.headers['content-type']).toBe(served);
        expectProtected(response);
    });

    it('sends a type outside the list from the Gatekeeper as octet-stream', async () => {
        const response = await request(app).get(`/api/v1/ipfs/stream/${CID}`).buffer(true).parse(binary);

        expect(asked[0].searchParams.has('type')).toBe(false);
        expect(response.headers['content-type']).toBe('application/octet-stream');
        expectProtected(response);
    });

    it('protects HEAD and an upstream failure', async () => {
        const head = await request(app).head(`/api/v1/ipfs/stream/${CID}?type=text/html`);
        status = 500;
        const failed = await request(app).get(`/api/v1/ipfs/stream/${CID}?type=text/html`);

        expect(head.headers['content-type']).toBe('application/octet-stream');
        expectProtected(head);
        expect(failed.status).toBe(502);
        expectProtected(failed);
    });
});

describe('the other reads of stored bytes through Drawbridge', () => {
    it.each([
        ['text', 'text/plain; charset=utf-8'],
        ['data', 'application/octet-stream'],
        ['json', 'application/json; charset=utf-8'],
    ])('sends %s with its own type and the headers', async (route, type) => {
        const response = await request(app).get(`/api/v1/ipfs/${route}/${CID}`).buffer(true).parse(binary);

        expect(response.status).toBe(200);
        expect(response.headers['content-type']).toBe(type);
        expectProtected(response);
    });

    it.each(['text', 'data', 'json'])('protects an upstream failure of %s', async (route) => {
        status = 500;

        const response = await request(app).get(`/api/v1/ipfs/${route}/${CID}`);

        expect(response.status).toBeGreaterThanOrEqual(400);
        expectProtected(response);
    });
});
