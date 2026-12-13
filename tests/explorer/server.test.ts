import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { basePath, createApp } from '../../services/explorer/app.js';

const INDEX = '<!doctype html><title>Explorer</title>';

describe('the explorer server', () => {
    let dist: string;

    beforeAll(() => {
        dist = mkdtempSync(join(tmpdir(), 'explorer-dist-'));
        writeFileSync(join(dist, 'index.html'), INDEX);
        writeFileSync(join(dist, 'app.js'), 'console.log(1);');
    });

    afterAll(() => {
        rmSync(dist, { recursive: true, force: true });
    });

    const app = (base: string, env: Record<string, string> = {}) => createApp({ base, dist, version: '1.0.0', commit: 'abc1234', env });

    it('reads the prefix with a leading slash and no trailing one, none for an explicit root, and the build\'s default when unset or empty', () => {
        expect(basePath('/explorer/')).toBe('/explorer');
        expect(basePath('explorer')).toBe('/explorer');
        expect(basePath('/tools/explorer')).toBe('/tools/explorer');
        expect(basePath('/')).toBe('');
        // Unset or empty is the build's default (`vite.config.ts`), not the root.
        expect(basePath(undefined)).toBe('/explorer');
        expect(basePath('')).toBe('/explorer');
    });

    describe('under a prefix', () => {
        it('redirects the bare prefix once to the prefix with a slash, keeping the query string', async () => {
            const bare = await request(app('/explorer')).get('/explorer');

            expect(bare.status).toBe(302);
            expect(bare.headers.location).toBe('/explorer/');

            const queried = await request(app('/explorer')).get('/explorer?did=did:cid:x&tab=1');

            expect(queried.status).toBe(302);
            expect(queried.headers.location).toBe('/explorer/?did=did:cid:x&tab=1');
        });

        it('serves the app at the prefix with a slash, without redirecting', async () => {
            const response = await request(app('/explorer')).get('/explorer/');

            expect(response.status).toBe(200);
            expect(response.text).toBe(INDEX);
        });

        it('answers a client-side route with the app', async () => {
            for (const route of ['/explorer/search', '/explorer/events', '/explorer/search?q=x']) {
                const response = await request(app('/explorer')).get(route);

                expect(response.status).toBe(200);
                expect(response.text).toBe(INDEX);
            }
        });

        it('serves the bundle, the configuration and the version', async () => {
            const asset = await request(app('/explorer')).get('/explorer/app.js');

            expect(asset.status).toBe(200);
            expect(asset.text).toBe('console.log(1);');

            const config = await request(app('/explorer', { ARCHON_EXPLORER_GATEKEEPER_URL: 'https://node.example', ARCHON_EXPLORER_SEARCH_URL: 'https://search.example' }))
                .get('/explorer/config.json');

            expect(config.status).toBe(200);
            expect(config.headers['cache-control']).toBe('no-store');
            expect(config.body).toStrictEqual({ gatekeeperUrl: 'https://node.example', searchServerUrl: 'https://search.example' });

            for (const path of ['/version', '/explorer/version']) {
                const version = await request(app('/explorer')).get(path);

                expect(version.body).toStrictEqual({ version: '1.0.0', commit: 'abc1234' });
            }
        });

        it('sends the root to the app', async () => {
            const response = await request(app('/explorer')).get('/');

            expect(response.status).toBe(302);
            expect(response.headers.location).toBe('/explorer/');
        });

        it('works the same under a prefix of several segments', async () => {
            const bare = await request(app('/tools/explorer')).get('/tools/explorer');

            expect(bare.status).toBe(302);
            expect(bare.headers.location).toBe('/tools/explorer/');

            const page = await request(app('/tools/explorer')).get('/tools/explorer/');

            expect(page.status).toBe(200);
            expect(page.text).toBe(INDEX);
        });
    });

    describe('at the root', () => {
        it('serves the app, its routes, the configuration and the version without redirecting', async () => {
            const root = await request(app('')).get('/');

            expect(root.status).toBe(200);
            expect(root.text).toBe(INDEX);

            const route = await request(app('')).get('/search');

            expect(route.status).toBe(200);
            expect(route.text).toBe(INDEX);

            const config = await request(app('')).get('/config.json');

            expect(config.status).toBe(200);
            expect(config.body).toStrictEqual({ gatekeeperUrl: '', searchServerUrl: '' });

            const version = await request(app('')).get('/version');

            expect(version.body).toStrictEqual({ version: '1.0.0', commit: 'abc1234' });
        });
    });
});
