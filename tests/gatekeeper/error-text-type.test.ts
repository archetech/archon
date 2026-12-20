import request from 'supertest';
import Gatekeeper from '@didcid/gatekeeper';
import Db from '@didcid/gatekeeper/db/json-memory.ts';
import MemoryClient from '@didcid/ipfs/memory';
import { createGatekeeperApp } from '../../services/gatekeeper/server/src/gatekeeper-api.ts';
import config from '../../services/gatekeeper/server/src/config.js';

// Error answers can repeat what the caller sent; they must never be served as
// a page that a browser would run.
const markup = '<img src=x onerror=alert(1)>';
const inPath = encodeURIComponent(markup);

let app: any;

beforeAll(() => {
    const gatekeeper = new Gatekeeper({ db: new Db('error-text-type'), ipfs: new MemoryClient(), registries: ['local'] });
    ({ app } = createGatekeeperApp({
        gatekeeper,
        config: { ...config, adminApiKey: 'k'.repeat(40), fallbackURL: '', confirmFallbackURL: '' },
    }));
});

function expectPlainText(res: request.Response) {
    expect(res.status).toBe(500);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
}

describe('error text', () => {
    it.each([
        `/api/v1/block/${inPath}/latest`,
        `/api/v1/block/${inPath}/1`,
        `/api/v1/ipfs/json/${inPath}`,
        `/api/v1/ipfs/text/${inPath}`,
        `/api/v1/ipfs/data/${inPath}`,
    ])('is plain text when it repeats the path of GET %s', async (path) => {
        const res = await request(app).get(path);
        expectPlainText(res);
        expect(res.text).toContain(markup);
    });

    it('is plain text when it repeats a field of a submitted operation', async () => {
        const res = await request(app).post('/api/v1/did').send({ type: 'create', created: markup });
        expectPlainText(res);
        expect(res.text).toContain(markup);
    });
});
