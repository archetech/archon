import request from 'supertest';
import Gatekeeper from '@didcid/gatekeeper';
import Db from '@didcid/gatekeeper/db/json-memory.ts';
import MemoryClient from '@didcid/ipfs/memory';
import CipherNode from '@didcid/cipher/node';
import { createGatekeeperApp } from '../../services/gatekeeper/server/src/gatekeeper-api.ts';
import { didOperationLabels } from '../../services/gatekeeper/server/src/v1-did-router.ts';
import config from '../../services/gatekeeper/server/src/config.js';
import TestHelper from './helper.ts';

// The body of `POST /did` is the caller's, so the operation and registry
// labels of `did_operations_total` come only from a fixed set.
const adminKey = 'k'.repeat(40);
const huge = 'x'.repeat(1_000_000);

let app: any;
let gatekeeper: Gatekeeper;
const cipher = new CipherNode();

beforeAll(() => {
    gatekeeper = new Gatekeeper({
        db: new Db('did-operation-labels'),
        ipfs: new MemoryClient(),
        registries: ['local', 'hyperswarm'],
    });
    ({ app } = createGatekeeperApp({
        gatekeeper,
        config: { ...config, adminApiKey: adminKey, fallbackURL: '', confirmFallbackURL: '' },
    }));
});

function operationSeries(metrics: string): string[] {
    return metrics
        .split('\n')
        .filter(line => line.startsWith('did_operations_total{'))
        .map(line => line.slice(0, line.lastIndexOf(' ')))
        .sort();
}

describe('did_operations_total labels', () => {
    it('label only the three operation types and the supported registries', () => {
        const registries = ['local', 'hyperswarm'];
        expect(didOperationLabels({ type: 'create', registration: { registry: 'local' } }, registries))
            .toEqual({ operation: 'create', registry: 'local' });
        expect(didOperationLabels({ type: 'delete', registration: { registry: 'hyperswarm' } }, registries))
            .toEqual({ operation: 'delete', registry: 'hyperswarm' });
        expect(didOperationLabels({ type: 'update', registration: { registry: 'BTC:mainnet' } }, registries))
            .toEqual({ operation: 'update', registry: 'other' });
        expect(didOperationLabels({ type: 'Create', registration: { registry: 'Local' } }, registries))
            .toEqual({ operation: 'other', registry: 'other' });
        expect(didOperationLabels({ type: 7, registration: { registry: ['local'] } }, registries))
            .toEqual({ operation: 'other', registry: 'other' });
        expect(didOperationLabels(undefined, registries)).toEqual({ operation: 'other', registry: 'other' });
    });

    it('never take a value from the request that the node does not know', async () => {
        const operation = await new TestHelper(gatekeeper, cipher).createAgentOp(cipher.generateRandomJwk());
        const created = await request(app).post('/api/v1/did').send(operation);
        expect(created.status).toBe(200);

        for (const body of [
            { type: huge, registration: { registry: huge } },
            { type: 'made-up-type', registration: { registry: 'made-up-registry' } },
            { type: 'update', registration: { registry: 'BTC:mainnet' } },
            { type: 'delete', registration: { registry: 'hyperswarm' } },
            { type: 7, registration: { registry: ['local'] } },
            {},
        ]) {
            const res = await request(app).post('/api/v1/did').send(body);
            expect(res.status).toBe(500);
        }

        const res = await request(app).get('/metrics').set('X-Archon-Admin-Key', adminKey);
        expect(res.status).toBe(200);
        expect(operationSeries(res.text)).toEqual([
            'did_operations_total{operation="create",registry="local",status="success"}',
            'did_operations_total{operation="delete",registry="hyperswarm",status="error"}',
            'did_operations_total{operation="other",registry="other",status="error"}',
            'did_operations_total{operation="update",registry="other",status="error"}',
        ]);
        expect(res.text).not.toContain('made-up');
        expect(res.text.length).toBeLessThan(1_000_000);
    });
});
