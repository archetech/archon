import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import GatekeeperClient from '@didcid/clients/gatekeeper';

import { createV1Router } from '../../services/drawbridge/server/src/v1-router.ts';
import defaultConfig from '../../services/drawbridge/server/src/config.ts';

// Drawbridge passes a range request for a stored file to its Gatekeeper and
// passes the answer back as it came: status, range headers and body. The
// Gatekeeper here is a real server reached through the real client, since what
// matters is the request that arrives and the answer that leaves.

const CID = 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy';

interface Asked {
    method: string;
    url: string;
    range?: string;
    ifRange?: string;
}

let server: http.Server;
let asked: Asked[];
let answer: { status: number; headers: Record<string, string>; body: string };
let app: express.Express;

beforeAll(async () => {
    server = http.createServer((req, res) => {
        asked.push({
            method: req.method!,
            url: req.url!,
            range: req.headers.range,
            ifRange: req.headers['if-range'] as string | undefined,
        });
        res.writeHead(answer.status, answer.headers);
        res.end(req.method === 'HEAD' ? undefined : answer.body);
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
});

function binary(res: any, done: (error: Error | null, body: Buffer) => void): void {
    const chunks: Buffer[] = [];
    res.on('data', (chunk: Buffer) => chunks.push(chunk));
    res.on('end', () => done(null, Buffer.concat(chunks)));
}

describe('GET /api/v1/ipfs/stream/:cid through Drawbridge', () => {
    it('passes the range on and the partial answer back', async () => {
        answer = {
            status: 206,
            headers: {
                'Accept-Ranges': 'bytes',
                'Content-Range': 'bytes 10-13/100',
                'Content-Length': '4',
                'Content-Type': 'video/mp4',
                'Content-Disposition': 'attachment; filename="clip.mp4"',
            },
            body: 'abcd',
        };

        const response = await request(app)
            .get(`/api/v1/ipfs/stream/${CID}?type=video/mp4&filename=clip.mp4`)
            .set('Range', 'bytes=10-13')
            .set('If-Range', '"tag"')
            .buffer(true)
            .parse(binary);

        expect(asked).toHaveLength(1);
        expect(asked[0].method).toBe('GET');
        expect(asked[0].range).toBe('bytes=10-13');
        expect(asked[0].ifRange).toBe('"tag"');
        const url = new URL(asked[0].url, 'http://upstream');
        expect(url.pathname).toBe(`/api/v1/ipfs/stream/${CID}`);
        expect(url.searchParams.get('type')).toBe('video/mp4');
        expect(url.searchParams.get('filename')).toBe('clip.mp4');

        expect(response.status).toBe(206);
        expect(response.body).toStrictEqual(Buffer.from('abcd'));
        expect(response.headers['accept-ranges']).toBe('bytes');
        expect(response.headers['content-range']).toBe('bytes 10-13/100');
        expect(response.headers['content-length']).toBe('4');
        expect(response.headers['content-type']).toBe('video/mp4');
        expect(response.headers['content-disposition']).toBe('attachment; filename="clip.mp4"');
    });

    it('passes an unsatisfiable range back as 416', async () => {
        answer = {
            status: 416,
            headers: { 'Accept-Ranges': 'bytes', 'Content-Range': 'bytes */100', 'Content-Length': '0' },
            body: '',
        };

        const response = await request(app).get(`/api/v1/ipfs/stream/${CID}`).set('Range', 'bytes=100-');

        expect(asked[0].range).toBe('bytes=100-');
        expect(response.status).toBe(416);
        expect(response.headers['content-range']).toBe('bytes */100');
        expect(response.headers['content-length']).toBe('0');
        expect(response.headers['accept-ranges']).toBe('bytes');
    });

    it('asks for the whole file without a range and passes the whole answer back', async () => {
        answer = {
            status: 200,
            headers: { 'Accept-Ranges': 'bytes', 'Content-Length': '8', 'Content-Type': 'application/octet-stream' },
            body: 'whole!!!',
        };

        const response = await request(app).get(`/api/v1/ipfs/stream/${CID}`).buffer(true).parse(binary);

        expect(asked[0].range).toBeUndefined();
        expect(asked[0].ifRange).toBeUndefined();
        expect(new URL(asked[0].url, 'http://upstream').search).toBe('');
        expect(response.status).toBe(200);
        expect(response.body).toStrictEqual(Buffer.from('whole!!!'));
        expect(response.headers['content-length']).toBe('8');
        expect(response.headers['content-range']).toBeUndefined();
    });

    it('passes HEAD on as HEAD', async () => {
        answer = {
            status: 200,
            headers: { 'Accept-Ranges': 'bytes', 'Content-Length': '100' },
            body: '',
        };

        const response = await request(app).head(`/api/v1/ipfs/stream/${CID}`).set('Range', 'bytes=0-3');

        expect(asked[0].method).toBe('HEAD');
        expect(response.status).toBe(200);
        expect(response.headers['content-length']).toBe('100');
        expect(response.headers['accept-ranges']).toBe('bytes');
        expect(response.headers['content-range']).toBeUndefined();
    });

    it('answers 502 when the Gatekeeper fails', async () => {
        answer = { status: 500, headers: { 'Content-Type': 'text/plain' }, body: 'Error: missing' };

        const response = await request(app).get(`/api/v1/ipfs/stream/${CID}`).set('Range', 'bytes=0-3');

        expect(response.status).toBe(502);
        expect(response.headers['content-range']).toBeUndefined();
    });
});
