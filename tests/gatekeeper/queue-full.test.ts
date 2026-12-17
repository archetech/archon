import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { jest } from '@jest/globals';
import express from 'express';
import CipherNode from '@didcid/cipher/node';
import Gatekeeper from '@didcid/gatekeeper';
import Db from '@didcid/gatekeeper/db/json-memory.ts';
import MemoryClient from '@didcid/ipfs/memory';
import GatekeeperClient, { GatekeeperQueueFullError } from '@didcid/clients/gatekeeper';
import { QueueFullError } from '@didcid/common/errors';
import { createGatekeeperApp } from '../../services/gatekeeper/server/src/gatekeeper-api.ts';
import config from '../../services/gatekeeper/server/src/config.js';
import { createV1Router } from '../../services/drawbridge/server/src/v1-router.ts';
import drawbridgeConfig from '../../services/drawbridge/server/src/config.ts';
import { statusForError } from '../../services/keymaster/server/src/keymaster-error-status.ts';
import TestHelper from './helper.ts';

// A full registry queue reaches a Keymaster as a 503, whether it talks to the
// Gatekeeper directly or through Drawbridge. Each step is a real server, since
// what matters is the status and body that arrive.

const REFUSAL = 'registry BTC:signet has 2 operations waiting to be anchored; retry once they are';

const cipher = new CipherNode();
const servers: http.Server[] = [];
let gatekeeper: Gatekeeper;
let helper: TestHelper;
let direct: GatekeeperClient;
let viaDrawbridge: GatekeeperClient;

async function serve(app: express.Express): Promise<string> {
    const server = http.createServer(app);
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeAll(async () => {
    gatekeeper = new Gatekeeper({
        db: new Db('queue-full'),
        ipfs: new MemoryClient(),
        maxQueueSize: 2,
        registries: ['local', 'hyperswarm', 'BTC:signet'],
    });
    helper = new TestHelper(gatekeeper, cipher);
    const { app } = createGatekeeperApp({
        gatekeeper,
        config: { ...config, adminApiKey: '', fallbackURL: '', confirmFallbackURL: '' },
    });
    direct = await GatekeeperClient.create({ url: await serve(app) });

    const drawbridge = express();
    drawbridge.use(express.json());
    drawbridge.use('/api/v1', createV1Router({
        gatekeeper: direct as any,
        config: drawbridgeConfig as any,
        logger: { error: jest.fn(), info: jest.fn() } as any,
        l402Options: {} as any,
        authMiddleware: [],
        getServiceVersion: () => '9.9.9',
        serviceCommit: 'abc1234',
        resolveDidCommEndpoint: async () => null,
        lightningRateLimit: (_req: any, _res: any, next: any) => next(),
        proxyLightningMediatorRequest: jest.fn<any>(),
    }));
    viaDrawbridge = await GatekeeperClient.create({ url: await serve(drawbridge) });
});

afterAll(async () => {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
});

const agentOp = (registry = 'BTC:signet') => helper.createAgentOp(cipher.generateRandomJwk(), { registry });

async function refusal(call: Promise<unknown>): Promise<unknown> {
    return call.then(() => { throw new Error('expected a refusal'); }, error => error);
}

describe('a registry whose queue is full', () => {
    it('refuses operations on it with 503 until its mediator clears some, and stays listed', async () => {
        await direct.createDID(await agentOp());
        const { did, keypair } = await (async () => {
            const keypair = cipher.generateRandomJwk();
            const op = await helper.createAgentOp(keypair, { registry: 'BTC:signet' });
            return { did: await direct.createDID(op), keypair };
        })();

        const created = await refusal(direct.createDID(await agentOp()));
        expect(created).toBeInstanceOf(GatekeeperQueueFullError);
        expect((created as Error).message).toBe(`Error: Queue full: ${REFUSAL}`);
        expect(statusForError(created)).toBe(503);

        const doc = await gatekeeper.resolveDID(did);
        const updated = await refusal(direct.updateDID(await helper.createUpdateOp(keypair, did, { ...doc, didDocumentData: { n: 1 } })));
        expect(updated).toBeInstanceOf(GatekeeperQueueFullError);

        const throughDrawbridge = await refusal(viaDrawbridge.createDID(await agentOp()));
        expect(throughDrawbridge).toBeInstanceOf(GatekeeperQueueFullError);
        expect((throughDrawbridge as Error).message).toBe(`Error: Queue full: ${REFUSAL}`);
        expect(statusForError(throughDrawbridge)).toBe(503);

        // Nothing of a refused operation is written.
        expect(await gatekeeper.getQueue('BTC:signet')).toHaveLength(2);
        expect(await direct.listRegistries()).toContain('BTC:signet');
        // Other registries are not affected.
        await direct.createDID(await agentOp('hyperswarm'));

        const queue = await gatekeeper.getQueue('BTC:signet');
        expect(await gatekeeper.clearQueue('BTC:signet', [queue[0]])).toBe(true);

        await direct.createDID(await agentOp());
        expect(await gatekeeper.getQueue('BTC:signet')).toHaveLength(2);
        expect(await refusal(direct.createDID(await agentOp()))).toBeInstanceOf(GatekeeperQueueFullError);
    });

    it('answers 503 in Keymaster when the Gatekeeper runs in the same process', () => {
        expect(statusForError(new QueueFullError('BTC:signet', 2))).toBe(503);
    });
});
