import { readFileSync } from 'fs';
import express from 'express';
import request from 'supertest';
import Gatekeeper from '@didcid/gatekeeper';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory.ts';
import MemoryClient from '@didcid/ipfs/memory';
import type { Operation } from '@didcid/gatekeeper/types';
import { createV1Router } from '../../services/gatekeeper/server/src/v1-router.ts';
import defaultConfig from '../../services/gatekeeper/server/src/config.js';

// `GET /controllers/:did/assets` lists the assets a DID controls, from an
// index kept with the search index.

interface Vectors {
    dids: { agentA: string; agentB: string; listed: string[]; transferred: string };
    operations: Operation[];
    requests: { name: string; controller: string; query: string; status: number; body: unknown }[];
}

const vectors = JSON.parse(readFileSync('tests/gatekeeper/controller-index-vectors.json', 'utf8')) as Vectors;

const mockConsole = {
    log: (): void => { },
    error: (): void => { },
    time: (): void => { },
    timeEnd: (): void => { },
} as unknown as typeof console;

const ipfs = new MemoryClient();

beforeAll(async () => {
    await ipfs.start();
});

afterAll(async () => {
    await ipfs.stop();
});

function node(db = new DbJsonMemory('test')) {
    return new Gatekeeper({ db, ipfs, console: mockConsole, registries: ['local', 'hyperswarm'] });
}

function appFor(gatekeeper: Gatekeeper) {
    const app = express();
    app.use(express.json());
    app.use('/api/v1', createV1Router({
        gatekeeper,
        config: { ...defaultConfig, adminApiKey: 'test-admin-key', fallbackURL: '', confirmFallbackURL: '' } as any,
        logger: { error: () => { } } as any,
        isReady: () => true,
        getStatus: async () => ({}),
    } as any));
    return app;
}

async function submitAll(gatekeeper: Gatekeeper) {
    for (const operation of vectors.operations) {
        if (operation.type === 'create') await gatekeeper.createDID(operation);
        else expect(await gatekeeper.updateDID(operation)).toBe(true);
    }
}

async function expectVectors(gatekeeper: Gatekeeper) {
    const app = appFor(gatekeeper);
    for (const { name, controller, query, status, body } of vectors.requests) {
        const path = `/api/v1/controllers/${controller}/assets`;
        const response = await request(app).get(query ? `${path}?${query}` : path);
        expect([name, response.status, response.body]).toStrictEqual([name, status, body]);
    }
}

describe('controller index', () => {
    it('answers the shared vectors as operations are submitted', async () => {
        const gatekeeper = node();
        await submitAll(gatekeeper);
        await expectVectors(gatekeeper);
    });

    it('answers the same after a restart, from the replay snapshot', async () => {
        const db = new DbJsonMemory('test');
        await submitAll(node(db));

        const restarted = node(db);
        await restarted.initialize();
        await expectVectors(restarted);
    });

    it('answers the same on a node that imported the histories', async () => {
        const source = node();
        await submitAll(source);

        const target = node();
        await target.initialize();
        await target.importDIDs(await source.exportDIDs());
        await target.processEvents();
        await expectVectors(target);
    });

    it('drops the assets of removed DIDs', async () => {
        const gatekeeper = node();
        await submitAll(gatekeeper);
        const [first, ...rest] = vectors.dids.listed;

        await gatekeeper.removeDIDs([first]);
        expect(await gatekeeper.listControlledAssets(vectors.dids.agentA)).toStrictEqual({ assets: rest });
    });

    it('refuses a missing controller', async () => {
        await expect(node().listControlledAssets('')).rejects.toThrow('Invalid parameter: did');
    });
});
