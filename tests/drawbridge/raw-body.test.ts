import express from 'express';
import http from 'http';
import type { AddressInfo } from 'net';
import request from 'supertest';

import { proxyHeraldRequest } from '../../services/drawbridge/server/src/herald-proxy.ts';
import { INBOUND_EMAIL_PATH, rawBodyParser } from '../../services/drawbridge/server/src/raw-body.ts';

// Drawbridge's body parsing and Herald mount, as in drawbridge-api.ts, in front
// of a stand-in Herald that reports how many bytes of body reached it.
let herald: http.Server;
let drawbridge: express.Express;

beforeAll(async () => {
    herald = http.createServer((req, res) => {
        let bytes = 0;
        req.on('data', chunk => { bytes += chunk.length; });
        req.on('end', () => {
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ path: req.url, bytes }));
        });
    });
    herald.listen(0, '127.0.0.1');
    await new Promise(resolve => herald.once('listening', resolve));
    const heraldURL = `http://127.0.0.1:${(herald.address() as AddressInfo).port}`;

    drawbridge = express();
    drawbridge.use(rawBodyParser());
    drawbridge.use('/names', (req, res) => { void proxyHeraldRequest(req, res, heraldURL); });
});

afterAll(async () => {
    await new Promise(resolve => herald.close(resolve));
});

const MB = 1024 * 1024;

function multipart(path: string, size: number) {
    const boundary = 'xyz';
    const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="attachment1"; filename="a.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`),
        Buffer.alloc(size, 1),
        Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    return request(drawbridge)
        .post(path)
        .set('Content-Type', `multipart/form-data; boundary=${boundary}`)
        .send(body)
        .then(response => ({ response, length: body.length }));
}

describe('Drawbridge raw body limits', () => {
    it('passes an inbound email of more than 10 MB on to Herald whole', async () => {
        const { response, length } = await multipart(`${INBOUND_EMAIL_PATH}?secret=s`, 25 * MB);

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ path: '/api/inbound-email?secret=s', bytes: length });
    });

    it('refuses an inbound email over 35 MB', async () => {
        const { response } = await multipart(INBOUND_EMAIL_PATH, 36 * MB);

        expect(response.status).toBe(413);
    });

    it('keeps the 10 MB limit for every other multipart body', async () => {
        const { response } = await multipart('/names/api/other', 11 * MB);

        expect(response.status).toBe(413);
    });
});
