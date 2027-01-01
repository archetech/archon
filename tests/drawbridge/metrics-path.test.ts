import express from 'express';
import request from 'supertest';

import {
    MAX_ROUTE_LABELS, OVERFLOW, UNROUTED, labelLimiter, markUnrouted, normalizePath, requestLabel, routeLabel,
} from '../../services/drawbridge/server/src/metrics-path.ts';

describe('metrics route labels', () => {
    it.each([
        ['/names/poppy/signin/sgn_AbC123/status', '/names/poppy/signin/:id/status'],
        ['/names/poppy/signin/sgn_AbC123/decide', '/names/poppy/signin/:id/decide'],
        ['/names/poppy/signin/response', '/names/poppy/signin/response'],
        ['/names/poppy/api/names/alice', '/names/poppy/api/names/:name'],
        ['/names/poppy/api/members/alice', '/names/poppy/api/members/:name'],
        ['/names/poppy/api/dids/did:cid:bagaaiera', '/names/poppy/api/dids/:did'],
        ['/names/api/poppy/connections/agt_xyz', '/names/api/poppy/connections/:id'],
        ['/names/oauth/clients/0f3a9c', '/names/oauth/clients/:id'],
        ['/names/poppy/token', '/names/poppy/token'],
        ['/api/v1/did/did:cid:bagaaiera', '/api/v1/did/:did'],
        ['/cashu/v1/info', '/cashu/v1/info'],
        ['/cashu/v1/keys/01df97b6fb8a572a', '/cashu/v1/keys/:keyset'],
        ['/cashu/v1/mint/quote/bolt11', '/cashu/v1/mint/quote/:method'],
        ['/cashu/v1/mint/quote/bolt11/01a1a73f-321e-7422', '/cashu/v1/mint/quote/:method/:quote'],
        ['/cashu/v1/melt/quote/bolt11/abc', '/cashu/v1/melt/quote/:method/:quote'],
        ['/cashu/v1/mint/bolt11', '/cashu/v1/mint/:method'],
        ['/cashu/v1/melt/anything-a-caller-sends', '/cashu/v1/melt/:method'],
        ['/cashu/v1/swap', '/cashu/v1/swap'],
        ['/memeplex/api/v1/publications/did:cid:bagaaiera', '/memeplex/api/v1/publications/:did'],
        ['/memeplex/api/v1/publications/did%3Acid%3Abagaaiera', '/memeplex/api/v1/publications/:did'],
        ['/memeplex/api/v1/publications/anything-a-caller-sends', '/memeplex/api/v1/publications/:did'],
        ['/memeplex/api/v1/threads/did:cid:bagaaiera', '/memeplex/api/v1/threads/:did'],
        ['/memeplex/api/v1/boosts/did:cid:bagaaiera', '/memeplex/api/v1/boosts/:did'],
        ['/memeplex/api/v1/ratings/did:cid:bagaaiera', '/memeplex/api/v1/ratings/:did'],
        ['/memeplex/api/v1/tags/did%3acid%3abagaaiera', '/memeplex/api/v1/tags/:did'],
        ['/memeplex/api/v1/relations/did:cid:bagaaiera', '/memeplex/api/v1/relations/:did'],
        ['/memeplex/api/v1/relations/did:cid:bagaaiera/more', '/memeplex/:other'],
        ['/memeplex/api/v1/coauthors/did:cid:bagaaiera', '/memeplex/api/v1/coauthors/:did'],
        ['/memeplex/api/v1/grants', '/memeplex/api/v1/grants'],
        ['/memeplex/api/v1/grants/did:cid:bagaaiera', '/memeplex/:other'],
        ['/memepool/api/v1/objects/did:cid:bagaaiera', '/memepool/api/v1/objects/:did'],
        ['/memepool/api/v1/objects/did:cid:bagaaiera/state', '/memepool/api/v1/objects/:did/state'],
        ['/memepool/api/v1/objects/did:cid:bagaaiera/target', '/memepool/api/v1/objects/:did/target'],
        ['/memepool/api/v1/avatars/did:cid:bagaaiera', '/memepool/api/v1/avatars/:did'],
        ['/memepool/api/v1/identities/did:cid:bagaaiera', '/memepool/api/v1/identities/:did'],
        ['/memepool/api/v1/sites/did:cid:bagaaiera', '/memepool/api/v1/sites/:did'],
        ['/memepool/api/v1/addresses/alice%40example.org', '/memepool/api/v1/addresses/:address'],
        ['/memepool/api/v1/addresses/alice@example.org', '/memepool/api/v1/addresses/:address'],
        ['/memepool/api/v1/images/did:cid:bagaaiera', '/memepool/api/v1/images/:did'],
        ['/memepool/api/v1/images', '/memepool/api/v1/images'],
        ['/memepool/api/v1/files', '/memepool/api/v1/files'],
        ['/memepool/api/v1/file-assets', '/memepool/api/v1/file-assets'],
        ['/memepool/api/v1/file-assets/did:cid:bagaaiera', '/memepool/api/v1/file-assets/:did'],
        ['/memepool/api/v1/file-assets/did:cid:bagaaiera/more', '/memepool/:other'],
        ['/memepool/api/v1/objects/did:cid:bagaaiera/anything', '/memepool/:other'],
        ['/memepool/api/v1/objects', '/memepool/api/v1/objects'],
        ['/memepool/api/v1/me', '/memepool/api/v1/me'],
        ['/memepool/api/v1/moves', '/memepool/api/v1/moves'],
        ['/memepool/api/v1/zaps', '/memepool/api/v1/zaps'],
        ['/memepool/api/v1/moves/did:cid:bagaaiera', '/memepool/:other'],
        ['/memepool/api/v1/feeds', '/memepool/api/v1/feeds'],
        ['/memepool/api/v1/feeds/did:cid:bagaaiera', '/memepool/api/v1/feeds/:did'],
        ['/memepool/api/v1/feeds/did:cid:bagaaiera/more', '/memepool/:other'],
        ['/memepool/api/v1/feeds/did:cid:bagaaiera/publish', '/memepool/api/v1/feeds/:did/publish'],
        ['/memepool/api/v1/feeds/did:cid:bagaaiera/publish/more', '/memepool/:other'],
        ['/memepool/api/v1/collections', '/memepool/api/v1/collections'],
        ['/memepool/api/v1/collections/did:cid:bagaaiera', '/memepool/api/v1/collections/:did'],
        ['/memepool/api/v1/collections/did:cid:bagaaiera/entries', '/memepool/api/v1/collections/:did/entries'],
        ['/memepool/api/v1/collections/did:cid:bagaaiera/more', '/memepool/:other'],
        ['/memepool/api/v1/published/did:cid:bagaaiera', '/memepool/api/v1/published/:did'],
        ['/memepool/api/v1/published', '/memepool/:other'],
        ['/memepool/api/v1/published/did:cid:bagaaiera/more', '/memepool/:other'],
        ['/memepool/api/v1/settings/current', '/memepool/api/v1/settings/current'],
        ['/memepool/api/v1/settings/seen', '/memepool/api/v1/settings/seen'],
        ['/memepool/api/v1/settings/preferences', '/memepool/api/v1/settings/preferences'],
        ['/memepool/api/v1/settings/saved', '/memepool/api/v1/settings/saved'],
        ['/memepool/api/v1/settings/saved/did:cid:bagaaiera', '/memepool/api/v1/settings/saved/:did'],
        ['/memepool/saved', '/memepool/saved'],
        ['/memepool/api/v1/settings', '/memepool/api/v1/settings'],
        ['/memepool/api/v1/settings/preferences/more', '/memepool/:other'],
        ['/memepool/api/v1/settings/anything-a-caller-sends', '/memepool/:other'],
        ['/memepool/api/v1/timeline', '/memepool/api/v1/timeline'],
        ['/memepool/api/v1/responses', '/memepool/api/v1/responses'],
        ['/memepool/api/v1/activity', '/memepool/api/v1/activity'],
        ['/memepool/api/v1/pinned', '/memepool/api/v1/pinned'],
        ['/memepool/api/v1/revisions', '/memepool/api/v1/revisions'],
        ['/memepool/api/v1/revisions/did:cid:bagaaiera', '/memepool/:other'],
        ['/memepool/api/v1/publications/did:cid:bagaaiera', '/memepool/api/v1/publications/:did'],
        ['/memepool/api/v1/threads/did%3Acid%3Abagaaiera', '/memepool/api/v1/threads/:did'],
        ['/memepool/api/v1/boosts/did:cid:bagaaiera', '/memepool/api/v1/boosts/:did'],
        ['/memepool/api/v1/tags/did:cid:bagaaiera', '/memepool/api/v1/tags/:did'],
        ['/memepool/api/v1/relations/did:cid:bagaaiera', '/memepool/api/v1/relations/:did'],
        ['/memepool/api/v1/ratings/did:cid:bagaaiera', '/memepool/:other'],
        ['/memepool/api/v1/callback', '/memepool/api/v1/callback'],
        ['/memepool/api/v1/anything-a-caller-sends', '/memepool/:other'],
        ['/memepool/metrics', '/memepool/:other'],
        ['/memepool/p/did:cid:bagaaiera', '/memepool/p/:did'],
        ['/memepool/p/did:cid:bagaaiera/boosts', '/memepool/p/:did/boosts'],
        ['/memepool/p/did:cid:bagaaiera/related', '/memepool/p/:did/related'],
        ['/memepool/p/did:cid:bagaaiera/r/did:cid:bagaaierareply', '/memepool/p/:did/r/:reply'],
        ['/memepool/p/did:cid:bagaaiera/in/did:cid:bagaaieracollection', '/memepool/p/:did/in/:collection'],
        ['/memepool/p/did:cid:bagaaiera/r', '/memepool/:other'],
        ['/memepool/p/did:cid:bagaaiera/r/did:cid:bagaaierareply/more', '/memepool/:other'],
        ['/memepool/p/did:cid:bagaaiera/x/did:cid:bagaaierareply', '/memepool/:other'],
        ['/memepool/a/did:cid:bagaaiera', '/memepool/a/:did'],
        ['/memepool/a/did:cid:bagaaiera/replies', '/memepool/a/:did/replies'],
        ['/memepool/a/did:cid:bagaaiera/articles', '/memepool/a/:did/articles'],
        ['/memepool/a/did:cid:bagaaiera/papers', '/memepool/a/:did/papers'],
        ['/memepool/a/did:cid:bagaaiera/feeds', '/memepool/a/:did/feeds'],
        ['/memepool/a/did:cid:bagaaiera/collections', '/memepool/a/:did/collections'],
        ['/memepool/f/did:cid:bagaaierafeed', '/memepool/f/:did'],
        ['/memepool/f/did:cid:bagaaierafeed/articles', '/memepool/f/:did/articles'],
        ['/memepool/f/did:cid:bagaaierafeed/papers', '/memepool/f/:did/papers'],
        ['/memepool/f/did:cid:bagaaierafeed/posts', '/memepool/:other'],
        ['/memepool/articles', '/memepool/articles'],
        ['/memepool/papers', '/memepool/papers'],
        ['/memepool/articles/more', '/memepool/:other'],
        ['/memepool/posts', '/memepool/:other'],
        ['/memepool/f/did:cid:bagaaierafeed/more', '/memepool/:other'],
        ['/memepool/f', '/memepool/:other'],
        ['/memepool/wallet', '/memepool/wallet'],
        ['/memepool/wallet/more', '/memepool/:other'],
        ['/memepool/notifications', '/memepool/notifications'],
        ['/memepool/notifications/more', '/memepool/:other'],
        ['/memepool/settings', '/memepool/settings'],
        ['/memepool/settings/more', '/memepool/:other'],
        ['/memepool/feeds/did:cid:bagaaierafeed', '/memepool/feeds/:did'],
        ['/memepool/feeds/did:cid:bagaaierafeed/more', '/memepool/:other'],
        ['/memepool/feeds', '/memepool/:other'],
        ['/memepool/p/anything-a-caller-sends', '/memepool/p/:did'],
        ['/memepool/p/did:cid:bagaaiera/more', '/memepool/:other'],
        ['/memepool/a/did:cid:bagaaiera/posts', '/memepool/:other'],
        ['/memepool/assets/index-abc.js', '/memepool/:other'],
        ['/memepool/admin', '/memepool/admin'],
        ['/memepool/admin/more', '/memepool/:other'],
        ['/memepool/api/v1/admin/status', '/memepool/api/v1/admin/status'],
        ['/memepool/api/v1/admin/settings', '/memepool/api/v1/admin/settings'],
        ['/memepool/api/v1/admin/use', '/memepool/api/v1/admin/use'],
        ['/memepool/api/v1/admin/sessions', '/memepool/api/v1/admin/sessions'],
        ['/memepool/api/v1/admin/sessions/AbCdEf0123456789', '/memepool/api/v1/admin/sessions/:id'],
        ['/memepool/api/v1/admin/sessions/AbCdEf0123456789/more', '/memepool/:other'],
        ['/memepool/api/v1/admin/blocklists', '/memepool/api/v1/admin/blocklists'],
        ['/memepool/api/v1/admin/registries', '/memepool/api/v1/admin/registries'],
        ['/memepool/api/v1/admin/blocklist', '/memepool/api/v1/admin/blocklist'],
        ['/memepool/api/v1/admin/blocklist/members', '/memepool/api/v1/admin/blocklist/members'],
        ['/memepool/api/v1/admin/blocklist/members/did:cid:bagaaiera', '/memepool/api/v1/admin/blocklist/members/:did'],
        ['/memepool/api/v1/admin/anything-a-caller-sends', '/memepool/:other'],
        ['/memeplex/api/v1/timeline', '/memeplex/api/v1/timeline'],
        ['/memeplex/api/v1/ready', '/memeplex/api/v1/ready'],
        ['/memeplex/api/v1/version', '/memeplex/api/v1/version'],
        ['/memeplex/api/v1/status', '/memeplex/api/v1/status'],
        ['/memeplex/api/v1/publications/example/nonce1', '/memeplex/:other'],
        ['/memeplex/api/v1/publications', '/memeplex/:other'],
        ['/memeplex/api/v1/unknown-1', '/memeplex/:other'],
        ['/memeplex/api/v1/timeline/extra', '/memeplex/:other'],
        ['/memeplex/api/v1/activity', '/memeplex/api/v1/activity'],
        ['/memeplex/api/v1/activity/anything', '/memeplex/:other'],
        ['/memeplex/api/v1/feeds', '/memeplex/api/v1/feeds'],
        ['/memeplex/api/v1/responses', '/memeplex/api/v1/responses'],
        ['/memeplex/api/v1/responses/anything', '/memeplex/:other'],
        ['/memeplex/api/v1/feeds/anything', '/memeplex/:other'],
        ['/memeplex/api/v1/collections', '/memeplex/api/v1/collections'],
        ['/memeplex/api/v1/pinned', '/memeplex/api/v1/pinned'],
        ['/memeplex/api/v1/revisions', '/memeplex/api/v1/revisions'],
        ['/memeplex/api/v1/revisions/anything', '/memeplex/:other'],
        ['/memeplex/api/v1/collections/anything', '/memeplex/:other'],
        ['/memeplex/metrics', '/memeplex/:other'],
        ['/memeplex', '/memeplex/:other'],
        ['/memeplexity', '/memeplexity'],
    ])('labels %s as %s', (path, label) => {
        expect(normalizePath(path)).toBe(label);
    });
});

describe('route labels of mounted handlers', () => {
    // As the server records them: in a `finish` listener, by which point a
    // handler mounted with app.use() has req.path without its mount prefix.
    async function labelOf(mount: string, path: string): Promise<string> {
        let label = '';
        const app = express();
        app.use((req, res, next) => {
            res.on('finish', () => { label = routeLabel(req); });
            next();
        });
        app.use(mount, (_req, res) => { res.send('ok'); });
        await request(app).get(path);
        return label;
    }

    it.each([
        ['/cashu', '/cashu/v1/mint/quote/bolt11/01a1a73f-321e-7422', '/cashu/v1/mint/quote/:method/:quote'],
        ['/cashu', '/cashu/v1/keys/01df97b6fb8a572a?x=1', '/cashu/v1/keys/:keyset'],
        ['/names', '/names/poppy/signin/sgn_AbC123/status', '/names/poppy/signin/:id/status'],
        ['/api/v1', '/api/v1/did/did:cid:bagaaiera', '/api/v1/did/:did'],
        ['/memeplex', '/memeplex/api/v1/threads/did:cid:bagaaiera?x=1', '/memeplex/api/v1/threads/:did'],
    ])('labels %s%s by its full path', async (mount, path, label) => {
        await expect(labelOf(mount, path)).resolves.toBe(label);
    });
});

// A path is a caller's to choose, so what a caller can make of it is bounded (#1697).
describe('bounds on route labels', () => {
    // An app as the server mounts it: the recorder first, a route, a proxy mount
    // that takes anything under its prefix, and the marker last.
    function server(limit = MAX_ROUTE_LABELS) {
        const labels: string[] = [];
        const bounded = labelLimiter(limit);
        const app = express();

        app.use((req, res, next) => {
            res.on('finish', () => { labels.push(requestLabel(req, res, bounded)); });
            next();
        });
        const v1 = express.Router();
        v1.get('/ready', (_req, res) => { res.json(true); });
        v1.get('/did/:did', (_req, res) => { res.json({}); });
        app.use('/api/v1', v1);
        app.get('/invoice/:did', (_req, res) => { res.json({}); });
        app.use('/names', (_req, res) => { res.status(404).json({ error: 'unknown name' }); });
        app.use(markUnrouted);

        return { app, labels };
    }

    it('gives every request that nothing took one label, and still answers 404', async () => {
        const { app, labels } = server();

        for (const path of ['/anything-1', '/anything-2', '/api/v1/nothing-3', '/Anything-4/deeper?x=1']) {
            expect((await request(app).get(path)).status).toBe(404);
        }
        await request(app).post('/anything-5').send({});

        expect(labels).toStrictEqual([UNROUTED, UNROUTED, UNROUTED, UNROUTED, UNROUTED]);
    });

    it('labels a request that matched a declared route by the route\'s pattern', async () => {
        const { app, labels } = server();

        await request(app).get('/api/v1/ready');
        await request(app).get('/api/v1/did/did:cid:bagaaiera');
        // Whatever stands in the parameter's place, and in whatever case.
        await request(app).get('/api/v1/did/anything-a-caller-sends');
        await request(app).get('/API/V1/DID/another?x=1');
        await request(app).get('/invoice/did:cid:bagaaiera');

        expect(labels).toStrictEqual([
            '/api/v1/ready', '/api/v1/did/:did', '/api/v1/did/:did', '/api/v1/did/:did', '/invoice/:did',
        ]);
    });

    it('labels a request that a mount forwarded by its path', async () => {
        const { app, labels } = server();

        await request(app).get('/names/alice');

        expect(labels).toStrictEqual(['/names/alice']);
    });

    // Filling the limit with made-up paths under a mount takes nothing from the
    // node's own routes, seen before or not.
    it('labels a declared route as itself after the limit is reached', async () => {
        const { app, labels } = server(2);

        for (let n = 1; n <= 4; n++) {
            await request(app).get(`/names/made-up-${n}`);
        }
        await request(app).get('/api/v1/ready');
        await request(app).get('/api/v1/did/did:cid:bagaaiera');

        expect(labels).toStrictEqual([
            '/names/made-up-1', '/names/made-up-2', OVERFLOW, OVERFLOW, '/api/v1/ready', '/api/v1/did/:did',
        ]);
    });

    it('keeps no more labels than its limit, whatever is asked for under a mount', async () => {
        const { app, labels } = server(3);

        for (let n = 1; n <= 6; n++) {
            await request(app).get(`/names/made-up-${n}`);
        }
        // In another case too, which Express routes to the same mount.
        await request(app).get('/NAMES/made-up-7');
        await request(app).get('/names/made-up-2');

        expect(labels).toStrictEqual([
            '/names/made-up-1', '/names/made-up-2', '/names/made-up-3',
            OVERFLOW, OVERFLOW, OVERFLOW, OVERFLOW,
            '/names/made-up-2',
        ]);
        expect(new Set(labels).size).toBe(4);
    });

    it('does not count unrouted requests against the limit', async () => {
        const { app, labels } = server(1);

        await request(app).get('/anything-1');
        await request(app).get('/anything-2');
        await request(app).get('/api/v1/ready');

        expect(labels).toStrictEqual([UNROUTED, UNROUTED, '/api/v1/ready']);
    });
});

describe('route labels of the views that find publications and authors', () => {
    it.each([
        ['/memeplex/api/v1/search', '/memeplex/api/v1/search'],
        ['/memeplex/api/v1/tagged', '/memeplex/api/v1/tagged'],
        ['/memeplex/api/v1/recent', '/memeplex/api/v1/recent'],
        ['/memeplex/api/v1/authors', '/memeplex/api/v1/authors'],
        ['/memeplex/api/v1/search/more', '/memeplex/:other'],
        ['/memeplex/api/v1/searching', '/memeplex/:other'],
        ['/memepool/api/v1/search', '/memepool/api/v1/search'],
        ['/memepool/api/v1/tagged', '/memepool/api/v1/tagged'],
        ['/memepool/api/v1/recent', '/memepool/api/v1/recent'],
        ['/memepool/api/v1/authors', '/memepool/api/v1/authors'],
        ['/memepool/api/v1/authors/did:cid:bagaaiera', '/memepool/:other'],
        ['/memepool/search', '/memepool/search'],
        ['/memepool/search/more', '/memepool/:other'],
        ['/memepool/t/archon', '/memepool/t/:tag'],
        ['/memepool/t/and%2For', '/memepool/t/:tag'],
        ['/memepool/t/archon/more', '/memepool/:other'],
        ['/memepool/t', '/memepool/:other'],
    ])('labels %s as %s', (path, label) => {
        expect(normalizePath(path)).toBe(label);
    });
});

describe('route labels of the reads the Memepool service passes on', () => {
    it.each([
        ['/memepool/memeplex/api/v1/timeline', '/memepool/memeplex/api/v1/timeline'],
        ['/memepool/memeplex/api/v1/search', '/memepool/memeplex/api/v1/search'],
        ['/memepool/memeplex/api/v1/coauthors/did:cid:bagaaiera', '/memepool/memeplex/api/v1/coauthors/:did'],
        ['/memepool/memeplex/api/v1/publications/did:cid:bagaaiera', '/memepool/memeplex/api/v1/publications/:did'],
        ['/memepool/memeplex/api/v1/anything', '/memepool/:other'],
        ['/memepool/memeplex/metrics', '/memepool/:other'],
        ['/memepool/node/api/v1/ipfs/stream/bafkreiabc', '/memepool/node/api/v1/ipfs/stream/:cid'],
        ['/memepool/node/api/v1/ipfs/text/bafkreiabc', '/memepool/node/api/v1/ipfs/text/:cid'],
        ['/memepool/node/api/v1/ipfs/data/bafkreiabc', '/memepool/node/api/v1/ipfs/data/:cid'],
        ['/memepool/node/api/v1/versions/bagaaiera', '/memepool/node/api/v1/versions/:versionId'],
        ['/memepool/node/api/v1/did/did:cid:bagaaiera', '/memepool/node/api/v1/did/:did'],
        ['/memepool/node/api/v1/registries', '/memepool/:other'],
        ['/memepool/node/api/v1/did/did:cid:bagaaiera/more', '/memepool/:other'],
    ])('labels %s as %s', (path, label) => {
        expect(normalizePath(path)).toBe(label);
    });
});
