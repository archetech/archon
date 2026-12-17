import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import GatekeeperClient from '@didcid/clients/gatekeeper';

import { createV1Router } from '../../services/drawbridge/server/src/v1-router.ts';
import defaultConfig from '../../services/drawbridge/server/src/config.ts';

// The resolution options a request gives Drawbridge are the ones its
// Gatekeeper is asked with. The Gatekeeper here is a real server reached
// through the real client, since what matters is the request that arrives: a
// stand-in for the client is called with whatever it is given, and does not
// show an option that was never passed on.

const DID = 'did:cid:bagaaieraexample';

let server: http.Server;
let asked: string[];
let app: express.Express;

beforeAll(async () => {
    server = http.createServer((req, res) => {
        asked.push(`${req.method} ${req.url}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"didDocument":{}}');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));

    const gatekeeper = await GatekeeperClient.create({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });

    app = express();
    app.use('/api/v1', createV1Router({
        gatekeeper: gatekeeper as any,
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

// What the Gatekeeper was asked when Drawbridge was asked for the DID with this query.
const forwarded = async (query: string): Promise<string[]> => {
    await request(app).get(`/api/v1/did/${DID}${query}`).expect(200);

    return asked;
};

describe('the resolution options Drawbridge passes to its Gatekeeper', () => {
    it('asks for the DID alone when no option is given', async () => {
        expect(await forwarded('')).toStrictEqual([`GET /api/v1/did/${DID}`]);
    });

    it('passes on a versionId', async () => {
        expect(await forwarded('?versionId=bagaaieraversion')).toStrictEqual([`GET /api/v1/did/${DID}?versionId=bagaaieraversion`]);
    });

    it('passes on a versionTime and a versionSequence', async () => {
        expect(await forwarded('?versionTime=2026-01-01T00:00:00Z')).toStrictEqual([`GET /api/v1/did/${DID}?versionTime=2026-01-01T00%3A00%3A00Z`]);
        asked = [];
        expect(await forwarded('?versionSequence=3')).toStrictEqual([`GET /api/v1/did/${DID}?versionSequence=3`]);
    });

    // The Gatekeeper refuses these as invalid options. Left out, they would be
    // answered with the latest version.
    it('passes on an option it cannot read, for the Gatekeeper to refuse', async () => {
        expect(await forwarded('?versionSequence=3abc')).toStrictEqual([`GET /api/v1/did/${DID}?versionSequence=NaN`]);
        asked = [];
        expect(await forwarded('?versionSequence=')).toStrictEqual([`GET /api/v1/did/${DID}?versionSequence=NaN`]);
        asked = [];
        expect(await forwarded('?versionTime=')).toStrictEqual([`GET /api/v1/did/${DID}?versionTime=`]);
        asked = [];
        expect(await forwarded('?versionId=')).toStrictEqual([`GET /api/v1/did/${DID}?versionId=`]);
    });

    it('passes on confirm and verify', async () => {
        expect(await forwarded('?confirm=true&verify=false')).toStrictEqual([`GET /api/v1/did/${DID}?confirm=true&verify=false`]);
    });
});
