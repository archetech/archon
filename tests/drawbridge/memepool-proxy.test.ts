import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import cors from 'cors';
import express from 'express';
import type { AddressInfo } from 'net';
import { get } from 'http';
import type { Server } from 'http';
import request from 'supertest';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import { MemeplexClient } from '@didcid/memeplex/client';
import { createMemepoolApp } from '../../services/memepool/src/api.ts';
import { DEFAULT_CORS_OPTIONS } from '../../services/drawbridge/server/src/cors-options.ts';
import { memepoolProxy, memepoolRequestKind } from '../../services/drawbridge/server/src/memepool-proxy.ts';

// Drawbridge's public mount of the node's Memepool service, with the real
// service behind it: a user signs in and stays signed in through the mount.

let memepool: Server;
let memepoolURL: string;
let wallet: Keymaster;
let walletDid: string;
let serviceDid: string;
let pages: string;

function listen(app: express.Express): Promise<Server> {
    return new Promise(resolve => {
        const server = app.listen(0, '127.0.0.1', () => resolve(server));
    });
}

// The mount as drawbridge-api.ts makes it, after its CORS handling and body
// parser and without its rate limiter, beside another route of the node's.
const drawbridge = (url = memepoolURL) => express()
    .use(cors(DEFAULT_CORS_OPTIONS))
    .use(express.json({ limit: '10mb' }))
    .use('/memepool', memepoolProxy({ memepoolURL: url }))
    .get('/elsewhere', (req, res) => { res.json({ cookie: req.headers.cookie ?? null }); });

beforeAll(async () => {
    const gatekeeper = new Gatekeeper({
        db: new DbJsonMemory('memepool-proxy'), ipfs: new MemoryClient(), registries: ['hyperswarm', 'BTC:mainnet'],
        console: { log: () => undefined, error: () => undefined, time: () => undefined, timeEnd: () => undefined } as never,
    });
    const keymasterFor = async (name: string) => {
        const made = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: name });

        await made.loadOrCreateWallet();

        return { keymaster: made, did: await made.createId(name, { registry: 'hyperswarm' }) };
    };
    const service = await keymasterFor('memepool');

    serviceDid = service.did;
    ({ keymaster: wallet, did: walletDid } = await keymasterFor('alice'));
    pages = mkdtempSync(join(tmpdir(), 'memepool-pages-'));
    mkdirSync(join(pages, 'assets'));
    writeFileSync(join(pages, 'index.html'), '<!doctype html><title>Memepool</title><script src="./assets/app.js"></script>');
    writeFileSync(join(pages, 'assets', 'app.js'), 'console.log("memepool")');
    memepool = await listen(createMemepoolApp({
        client: new MemeplexClient({ keymaster: service.keymaster, gatekeeper, identity: 'memepool' }),
        keymaster: service.keymaster,
        name: 'Memepool',
        version: { version: 'test', commit: 'test' },
        registries: ['BTC:mainnet'],
        pagesDir: pages,
        feeds: { keymaster: service.keymaster },
        admin: { admins: [walletDid], keymaster: service.keymaster, blocklists: [] },
    }));
    memepoolURL = `http://127.0.0.1:${(memepool.address() as AddressInfo).port}`;
});

afterAll(async () => {
    await new Promise(resolve => memepool.close(resolve));
    rmSync(pages, { recursive: true, force: true });
});

it('forwards the service\'s API with the prefix stripped', async () => {
    const response = await request(drawbridge()).get('/memepool/api/v1/config');

    expect(response.status).toBe(200);
    expect(response.body).toStrictEqual({ name: 'Memepool', did: serviceDid });
});

it('signs a user in through the mount, with cookies kept to the mount', async () => {
    const browser = request.agent(drawbridge());
    const asked = await browser.get('/memepool/api/v1/challenge');

    expect(asked.headers['set-cookie']).toStrictEqual([
        expect.stringMatching(/^memepool_challenge=[^;]+; Path=\/memepool; HttpOnly; SameSite=Strict$/),
    ]);

    const login = await browser.post('/memepool/api/v1/login').send({ response: await wallet.createResponse(asked.body.challenge) });

    expect(login.body).toStrictEqual({ did: walletDid });
    // Two cookies in one answer: the session set, and the challenge's mark cleared.
    expect(login.headers['set-cookie']).toHaveLength(2);
    expect(login.headers['set-cookie']).toContainEqual(expect.stringMatching(/^memepool_session=[^;]+; Max-Age=\d+; Path=\/memepool; Expires=[^;]+; HttpOnly; SameSite=Strict$/));
    expect(login.headers['set-cookie']).toContainEqual(expect.stringMatching(/^memepool_challenge=; Path=\/memepool; Expires=/));

    expect((await browser.get('/memepool/api/v1/me')).body).toMatchObject({ did: walletDid });
    // The session is Memepool's, and no other route on the host is sent it.
    expect((await browser.get('/elsewhere')).body).toStrictEqual({ cookie: null });

    expect((await browser.post('/memepool/api/v1/objects').send({ kind: 'post', text: 'No grant yet.' })).status).toBe(403);
    expect((await browser.post('/memepool/api/v1/logout')).body).toBe(true);
    expect((await browser.get('/memepool/api/v1/me')).status).toBe(401);
});

it('lets a signed-in user keep feeds and settings through the mount, by each method the service uses', async () => {
    const browser = request.agent(drawbridge());
    const { challenge } = (await browser.get('/memepool/api/v1/challenge')).body;

    await browser.post('/memepool/api/v1/login').send({ response: await wallet.createResponse(challenge) });

    expect((await browser.get('/memepool/api/v1/feeds')).body).toStrictEqual({ feeds: [], current: null });

    const home = { feed: 1, title: 'Home', follows: [walletDid], hides: [], labellers: [], hideLabels: ['spam', 'nsfw'] };
    const { did, version } = (await browser.post('/memepool/api/v1/feeds').send(home)).body;
    const renamed = { ...home, title: 'Everyone' };

    expect((await browser.put(`/memepool/api/v1/feeds/${did}`).send({ version, feed: renamed })).body).toStrictEqual({ version: expect.any(String) });
    expect((await browser.put('/memepool/api/v1/settings/current').send({ feed: did })).body).toBe(true);
    expect((await browser.post('/memepool/api/v1/settings/seen').send({ timeline: { seen: [[walletDid, '2026-11-02T00:00:00.000Z']] } })).body)
        .toStrictEqual({ notifications: { seen: [] }, timeline: { seen: [[walletDid, '2026-11-02T00:00:00.000Z']] } });
    expect((await browser.delete(`/memepool/api/v1/feeds/${did}`)).status).toBe(409);
    expect((await browser.get('/memepool/api/v1/feeds')).body).toStrictEqual({ feeds: [{ did, title: 'Everyone', version: expect.any(String) }], current: did });
    expect((await browser.get(`/memepool/api/v1/feeds/${did}`)).body).toStrictEqual({ feed: renamed, version: expect.any(String), unavailable: [] });
    // Publishing reaches the service, which refuses a user with no grant, and
    // withdrawing a feed that is not published.
    expect((await browser.post(`/memepool/api/v1/feeds/${did}/publish`).send({ follows: [walletDid], hides: [], labellers: [], hideLabels: ['spam', 'nsfw'] })).body)
        .toStrictEqual({ error: 'no grant to publish under' });
    expect((await browser.delete(`/memepool/api/v1/feeds/${did}/publish`)).body).toStrictEqual({ error: 'this feed is not published' });
}, 60_000);

it('lets a signed-in user keep preferences, and remove what the site keeps about them, through the mount', async () => {
    const browser = request.agent(drawbridge());
    const { challenge } = (await browser.get('/memepool/api/v1/challenge')).body;

    await browser.post('/memepool/api/v1/login').send({ response: await wallet.createResponse(challenge) });

    expect((await browser.put('/memepool/api/v1/settings/preferences').send({ theme: 'dark' })).body).toStrictEqual({ theme: 'dark' });
    expect((await browser.get('/memepool/api/v1/settings/preferences')).body).toStrictEqual({ theme: 'dark' });

    const removed = await browser.delete('/memepool/api/v1/settings');

    expect(removed.body).toBe(true);
    expect(removed.headers['set-cookie']).toContainEqual(expect.stringMatching(/^memepool_session=; Path=\/memepool; Expires=/));
    expect((await browser.get('/memepool/api/v1/me')).status).toBe(401);
}, 60_000);

it('lets an admin read and change the site through the mount, by each method the admin routes use', async () => {
    const browser = request.agent(drawbridge());
    const { challenge } = (await browser.get('/memepool/api/v1/challenge')).body;

    await browser.post('/memepool/api/v1/login').send({ response: await wallet.createResponse(challenge) });

    expect((await browser.get('/memepool/api/v1/admin/status')).body).toMatchObject({ did: serviceDid });

    const { did } = (await browser.post('/memepool/api/v1/admin/blocklist')).body;

    expect(did).toMatch(/^did:/);
    expect((await browser.post('/memepool/api/v1/admin/blocklist/members').send({ did: serviceDid })).body).toBe(true);
    expect((await browser.delete(`/memepool/api/v1/admin/blocklist/members/${serviceDid}`)).body).toBe(true);

    const [own] = (await browser.get('/memepool/api/v1/admin/sessions')).body.filter((session: { current: boolean }) => session.current);

    expect((await browser.delete(`/memepool/api/v1/admin/sessions/${own.id}`)).body).toStrictEqual({ self: true });
    expect((await browser.get('/memepool/api/v1/admin/status')).status).toBe(403);
    expect((await request(drawbridge()).post('/memepool/api/v1/admin/blocklist')).status).toBe(403);
}, 60_000);

it('passes the service\'s own refusals through', async () => {
    expect((await request(drawbridge()).get('/memepool/api/v1/me')).status).toBe(401);
    expect((await request(drawbridge()).put('/memepool/api/v1/objects/did:cid:any').send({ kind: 'post', text: 'x' })).status).toBe(401);
    expect((await request(drawbridge()).delete('/memepool/api/v1/objects/did:cid:any')).status).toBe(401);
    expect((await request(drawbridge()).put('/memepool/api/v1/feeds/did:cid:any').send({ feed: 1 })).status).toBe(401);
    expect((await request(drawbridge()).delete('/memepool/api/v1/feeds/did:cid:any')).status).toBe(401);
    expect((await request(drawbridge()).post('/memepool/api/v1/feeds/did:cid:any/publish')).status).toBe(401);
    expect((await request(drawbridge()).delete('/memepool/api/v1/feeds/did:cid:any/publish')).status).toBe(401);
    // A published feed is read without a session; this one is not one.
    expect((await request(drawbridge()).get('/memepool/api/v1/published/did:cid:any')).status).toBe(404);
});

it('serves the pages at the mount, and their files beside them', async () => {
    const page = await request(drawbridge()).get('/memepool/');

    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toMatch(/^text\/html/);
    expect(page.text).toContain('<title>Memepool</title>');
    expect(page.headers['cache-control']).toBe('no-cache');

    const file = await request(drawbridge()).get('/memepool/assets/app.js');

    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toMatch(/javascript/);
    expect(file.headers['cache-control']).toBe('public, max-age=31536000, immutable');
});

// A link to a publication, an author, the page on getting a wallet, the
// notifications page, the settings page, the admin page, a feed's page or a published feed is a path under the mount, which whatever shows the link asks for.
it('serves the page at the address of a publication, of an author, of getting a wallet, of notifications, of settings, of the admin page and of a feed, with its files found from there', async () => {
    for (const [path, up] of [['/memepool/wallet', './'], ['/memepool/notifications', './'], ['/memepool/settings', './'], ['/memepool/admin', './'], ['/memepool/feeds/did:cid:bagaaierafeed', '../'], ['/memepool/f/did:cid:bagaaierafeed', '../'], ['/memepool/a/did:cid:bagaaieraauthor/feeds', '../../'], ['/memepool/p/did:cid:bagaaierapost', '../'], ['/memepool/p/did:cid:bagaaierapost/boosts', '../../'], ['/memepool/a/did:cid:bagaaieraauthor', '../'], ['/memepool/a/did:cid:bagaaieraauthor/replies', '../../'], ['/memepool/a/did:cid:bagaaieraauthor/articles', '../../'], ['/memepool/a/did:cid:bagaaieraauthor/papers', '../../'], ['/memepool/p/did:cid:bagaaierapost/r/did:cid:bagaaierareply', '../../../']]) {
        const page = await request(drawbridge()).get(path);

        expect([path, page.status]).toStrictEqual([path, 200]);
        expect(page.headers['content-type']).toContain('text/html');
        expect(page.text).toContain(`src="${up}assets/app.js"`);
    }
    // The file the page names is where it says.
    expect((await request(drawbridge()).get('/memepool/p/../assets/app.js')).text).toBe('console.log("memepool")');
});

it('sends a reader who leaves off the last slash to where the pages\' files are found', async () => {
    const response = await request(drawbridge()).get('/memepool');

    expect(response.status).toBe(308);
    expect(response.headers.location).toBe('/memepool/');
});

it('only reads what is not the API', async () => {
    for (const method of ['post', 'put', 'delete'] as const) {
        expect((await request(drawbridge())[method]('/memepool/')).status).toBe(405);
        expect((await request(drawbridge())[method]('/memepool/assets/app.js')).status).toBe(405);
    }
    expect((await request(drawbridge()).get('/memepool/no-such-page')).status).toBe(404);
});

it.each([
    ['/memepool/api/v10/ready', 400],
    ['/memepool/api', 400],
    ['/memepool/api/', 400],
    ['/memepool//attacker.example/api/v1/ready', 400],
    // What follows the mount is no path.
    ['/memepool//', 400],
    ['/memepool//[', 400],
    // A path written to look like a page, that is one under the API.
    ['/memepool/assets/../api/v2/me', 400],
    // The service matches routes without regard to case, so these are the API.
    ['/memepool/API/v2/me', 400],
    ['/memepool/Api', 400],
    // And one written to look like the API, that is a page nobody has.
    ['/memepool/api/v1/../../metrics', 404],
    ['/memepool/api/v1/no-such-route', 401],
])('answers %s with %i', async (path, status) => {
    expect((await request(drawbridge()).get(path)).status).toBe(status);
});

it('lets no write through by a path that is written as a page and is the API', async () => {
    const response = await request(drawbridge()).post('/memepool/assets/../api/v1/logout');

    // The API's own route, by its own method: what the path is, not how it is written.
    expect(response.status).toBe(200);
    expect((await request(drawbridge()).patch('/memepool/assets/../api/v1/logout')).status).toBe(405);
});

it('refuses a method the service has no use for', async () => {
    expect((await request(drawbridge()).patch('/memepool/api/v1/me')).status).toBe(405);
});

// A preflight is answered by the node's CORS handling, as on every mount, and
// does not reach the service. Any origin may ask, and none with a user's
// cookies: the answer allows no credentials.
it('answers a preflight without the service, allowing no credentials', async () => {
    const response = await request(drawbridge())
        .options('/memepool/api/v1/objects')
        .set('Origin', 'https://elsewhere.example')
        .set('Access-Control-Request-Method', 'POST');

    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe('*');
    expect(response.headers['access-control-allow-credentials']).toBeUndefined();
});

it('says the service is not enabled on a node that runs none', async () => {
    const response = await request(drawbridge('')).get('/memepool/api/v1/config');

    expect(response.status).toBe(501);
    expect(response.body).toStrictEqual({ error: 'Memepool is not enabled on this node' });
});

it('answers 502 when the service does not', async () => {
    expect((await request(drawbridge('http://127.0.0.1:1')).get('/memepool/api/v1/config')).status).toBe(502);
});

// An image is sent as bytes of no stated kind, which is the one body the node
// reads whole and passes on as it came.
it('passes on the bytes of an image as they were sent', async () => {
    let received: { type?: string; bytes?: Buffer } = {};
    const upstream = await listen(express().post('/api/v1/images', express.raw({ type: 'application/octet-stream', limit: '10mb' }), (req, res) => {
        received = { type: req.headers['content-type'], bytes: req.body as Buffer };
        res.json({ did: 'did:cid:image' });
    }));
    const url = 'http://127.0.0.1:' + (upstream.address() as AddressInfo).port;
    // Every byte there is, so that none is lost to being read as text.
    const image = Buffer.from(Array.from({ length: 4096 }, (_, index) => index % 256));
    const node = express()
        .use(express.json({ limit: '10mb' }))
        .use(express.raw({ type: 'application/octet-stream', limit: '10mb' }))
        .use('/memepool', memepoolProxy({ memepoolURL: url }));

    try {
        const response = await request(node).post('/memepool/api/v1/images').set('Content-Type', 'application/octet-stream').send(image);

        expect(response.status).toBe(200);
        expect(response.body).toStrictEqual({ did: 'did:cid:image' });
        expect(received.type).toBe('application/octet-stream');
        expect(Buffer.compare(received.bytes!, image)).toBe(0);
    }
    finally {
        await new Promise(resolve => upstream.close(resolve));
    }
});

describe('the node\'s reads, through the mount and the service', () => {
    let node: Server;
    let service: Server;
    let finish: () => void = () => undefined;

    beforeAll(async () => {
        // A node that answers a range, and holds the rest of a body until the
        // test has seen its start.
        node = await listen(express().get('/api/v1/ipfs/stream/:cid', (req, res) => {
            if (req.headers.range === 'bytes=2-4') {
                res.status(206).set({ 'Content-Type': 'audio/mpeg', 'Content-Range': 'bytes 2-4/10', 'Accept-Ranges': 'bytes' }).end('cde');
                return;
            }
            res.set('Content-Type', 'audio/mpeg');
            res.write('start,');
            finish = () => res.end('end');
        }));
        service = await listen(createMemepoolApp({
            client: new MemeplexClient({ keymaster: wallet, gatekeeper: {} as never, identity: 'alice' }),
            keymaster: wallet,
            name: 'Memepool',
            version: { version: 'test', commit: 'test' },
            registries: ['BTC:mainnet'],
            reads: { gatekeeperURL: `http://127.0.0.1:${(node.address() as AddressInfo).port}` },
        }));
    });

    afterAll(async () => {
        finish();
        await new Promise(resolve => service.close(resolve));
        await new Promise(resolve => node.close(resolve));
    });

    const front = () => {
        const server = drawbridge(`http://127.0.0.1:${(service.address() as AddressInfo).port}`);

        return listen(server);
    };

    it('passes a byte range on and the partial answer back', async () => {
        const server = await front();

        try {
            const response = await request(server).get('/memepool/node/api/v1/ipfs/stream/bafkcid?type=audio%2Fmpeg').set('Range', 'bytes=2-4');

            expect(response.status).toBe(206);
            expect(response.headers['content-range']).toBe('bytes 2-4/10');
            expect(response.headers['x-content-type-options']).toBe('nosniff');
            expect(Buffer.from(response.body).toString()).toBe('cde');
        }
        finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    it('passes a body on as it arrives, not once it has all arrived', async () => {
        const server = await front();

        try {
            const port = (server.address() as AddressInfo).port;
            const body = await new Promise<string>((resolve, reject) => {
                get(`http://127.0.0.1:${port}/memepool/node/api/v1/ipfs/stream/bafkcid?type=audio%2Fmpeg`, response => {
                    let text = '';

                    response.setEncoding('utf8');
                    response.on('data', (chunk: string) => {
                        text += chunk;
                        // The node sends the rest only once its start has
                        // reached the browser through both hops.
                        if (text === 'start,') {
                            finish();
                        }
                    });
                    response.on('end', () => resolve(text));
                }).on('error', reject);
            });

            expect(body).toBe('start,end');
        }
        finally {
            await new Promise(resolve => server.close(resolve));
        }
    });
});

describe('memepoolRequestKind', () => {
    const kind = (method: string, originalUrl: string) => memepoolRequestKind({ method, originalUrl } as never);

    it('does not count the files the service sends from disk', () => {
        for (const url of ['/memepool/assets/index-abc.js', '/memepool/assets/index.css?v=1', '/memepool/pdfjs/5.0.1/wasm/openjpeg.wasm', '/memepool/favicon.ico', '/memepool/index.html']) {
            expect(kind('GET', url)).toBe('file');
        }
        expect(kind('HEAD', '/memepool/assets/index-abc.js')).toBe('file');
    });

    it('counts page addresses in the page bucket', () => {
        for (const url of ['/memepool', '/memepool/', '/memepool/p/did:cid:abc', '/memepool/a/did:cid:abc/papers', '/memepool/f/did:cid:abc', '/memepool/search?q=x']) {
            expect(kind('GET', url)).toBe('page');
        }
    });

    it('counts every API path in the API bucket, however it is written', () => {
        for (const url of ['/memepool/api', '/memepool/api/v1/timeline', '/memepool/API/v1/me', '/memepool/Api/V1/me', '/memepool/p/../api/v1/timeline', '/memepool/%2e%2e/api/v1/me', '/memepool/p/%2E%2E/%2e%2e/API/v1/me', '/memepool/assets/../api/v1/me']) {
            expect(kind('GET', url)).toBe('api');
        }
    });

    it('counts writes and paths that are not paths in the API bucket', () => {
        expect(kind('POST', '/memepool/p/did:cid:abc')).toBe('api');
        expect(kind('GET', '/memepool//')).toBe('api');
    });

    it('counts the indexer\'s and the node\'s reads that the service passes on in the API bucket', () => {
        for (const url of ['/memepool/memeplex/api/v1/timeline', '/memepool/node/api/v1/ipfs/stream/bafkcid', '/memepool/Node/API/v1/did/did:cid:a', '/memepool/p/../memeplex/api/v1/search?q=x']) {
            expect(kind('GET', url)).toBe('api');
        }
    });
});
