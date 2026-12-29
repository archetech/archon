import { jest } from '@jest/globals';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import request from 'supertest';
import Gatekeeper from '@didcid/gatekeeper';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import GatekeeperClient from '@didcid/clients/gatekeeper';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import WalletJson from '@didcid/keymaster/wallet/json';
import { siteOf } from '@didcid/keymaster/grant';
import { createGatekeeperApp } from '../../services/gatekeeper/server/src/gatekeeper-api.ts';
import { addressOwner, siteDid, startMemepool } from '../../services/memepool/src/service.ts';
import type { MemepoolSettings } from '../../services/memepool/src/service.ts';

// The service's start: it reaches a Gatekeeper over HTTP, keeps its key in a
// wallet of its own, and is the same client at every start.

let node: Server;
let settings: MemepoolSettings;
let dirs: string[];
let running: Server[];
let warned: string[];
let logged: string[];

const dataDir = () => {
    const dir = mkdtempSync(join(tmpdir(), 'memepool-'));
    dirs.push(dir);
    return dir;
};

async function start(overrides: Partial<MemepoolSettings> = {}) {
    const started = await startMemepool({ ...settings, ...overrides }, { version: 'test', commit: 'test' }, {
        log: (message: string) => { logged.push(message); },
        warn: (message: string) => { warned.push(message); },
    });

    running.push(started.server);

    return { ...started, url: `http://127.0.0.1:${(started.server.address() as AddressInfo).port}` };
}

async function connected() {
    const client = new GatekeeperClient();

    await client.connect({ url: settings.gatekeeperURL, waitUntilReady: true, intervalSeconds: 1, chatty: false });

    return client;
}

beforeEach(async () => {
    dirs = [];
    running = [];
    const gatekeeper = new Gatekeeper({
        db: new DbJsonMemory('memepool-service'), ipfs: new MemoryClient(), registries: ['local', 'hyperswarm', 'BTC:mainnet'],
        console: { log: () => undefined, error: () => undefined, time: () => undefined, timeEnd: () => undefined } as never,
    });

    warned = [];
    logged = [];
    const { app } = createGatekeeperApp({ gatekeeper, httpLogging: false, ready: true });

    node = await new Promise<Server>(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    settings = {
        gatekeeperURL: `http://127.0.0.1:${(node.address() as AddressInfo).port}`,
        port: 0,
        bindAddress: '127.0.0.1',
        name: 'memepool',
        publicURL: '',
        pagesDir: '',
        dataDir: dataDir(),
        passphrase: 'a passphrase',
        registry: 'hyperswarm',
        challengesPerMinute: 60,
        sessionHours: 24,
        sessionDays: 30,
        trustedProxies: 0,
        gatekeeperTimeout: 30,
    };
});

afterEach(async () => {
    for (const server of [...running, node]) {
        await new Promise(resolve => server.close(resolve));
    }
    for (const dir of dirs) {
        rmSync(dir, { recursive: true, force: true });
    }
});

it('makes its wallet and identity on a first start, and serves as that identity', async () => {
    const { did, url } = await start();

    expect(did).toMatch(/^did:/);
    expect((await request(url).get('/api/v1/config')).body).toStrictEqual({ name: 'memepool', did });
    expect((await request(url).get('/api/v1/version')).body).toStrictEqual({ version: 'test', commit: 'test' });
    expect((await request(url).get('/api/v1/challenge')).body.challenge).toMatch(/^did:/);
    expect(warned).toStrictEqual([expect.stringContaining('creating one')]);
    // Of the registries its node has, the ones a grant may be on.
    expect(logged).toContain('Memepool can publish on BTC:mainnet');
}, 60_000);

it('says at start that zaps are off, and why, unless it has a mediator and its key', async () => {
    await start({ lightningURL: '', lightningKey: '' });
    expect(logged).toContainEqual(expect.stringMatching(/^Memepool: zaps are off, because the service has no Lightning mediator/));

    logged = [];
    await start({ lightningURL: 'http://lightning-mediator:4235', lightningKey: '' });
    expect(logged).toContain('Memepool: zaps are off, because ARCHON_LIGHTNING_INVOICE_API_KEY is not set');

    logged = [];
    await start({ lightningURL: 'http://lightning-mediator:4235', lightningKey: 'key' });
    expect(logged).not.toContainEqual(expect.stringContaining('zaps are off'));
}, 60_000);

it('is the same client at the next start, and another with another data directory', async () => {
    const first = await start();
    const again = await start();
    const elsewhere = await start({ dataDir: dataDir() });

    expect(again.did).toBe(first.did);
    expect(warned).toHaveLength(2);
    expect(elsewhere.did).not.toBe(first.did);
}, 60_000);

it('does not start when told to make its identity on local, and makes no wallet', async () => {
    await expect(start({ registry: 'local' })).rejects.toThrow(/ARCHON_MEMEPOOL_REGISTRY cannot be local/);
    expect(existsSync(join(settings.dataDir, 'wallet.json'))).toBe(false);
});

it('does not start with a wallet whose identity is on local', async () => {
    const wallet = new Keymaster({
        gatekeeper: await connected(), wallet: new WalletJson('wallet.json', settings.dataDir), cipher: new CipherNode(), passphrase: settings.passphrase,
    });

    await wallet.newWallet();
    await wallet.createId(settings.name, { registry: 'local' });

    await expect(start()).rejects.toThrow(/registered on local/);
});

it('does not start with no passphrase, or with the wrong one for its wallet', async () => {
    await expect(start({ passphrase: '' })).rejects.toThrow('ARCHON_MEMEPOOL_WALLET_PASSPHRASE is not set');

    await start();
    await expect(start({ passphrase: 'another passphrase' })).rejects.toThrow();
}, 60_000);

describe('the site the service states on its DID', () => {
    async function own(did: string) {
        const doc = await (await connected()).resolveDID(did);

        return { site: siteOf(doc), services: doc.didDocument?.service, version: doc.didDocumentMetadata?.versionSequence };
    }

    it('states its public address, changes it, keeps it as it is, and removes it when there is none', async () => {
        const { did } = await start({ publicURL: 'https://pool.example/memepool' });
        const first = await own(did);

        expect(first.site).toBe('https://pool.example/memepool');
        expect(first.services).toStrictEqual([{ id: `${did}#site`, type: 'Site', serviceEndpoint: 'https://pool.example/memepool' }]);

        await start({ publicURL: 'https://pool.example/memepool' });
        expect(await own(did)).toStrictEqual(first);

        await start({ publicURL: 'https://other.example' });
        const changed = await own(did);

        expect(changed.site).toBe('https://other.example');
        expect(Number(changed.version)).toBe(Number(first.version) + 1);

        await start({ publicURL: '' });
        const removed = await own(did);

        expect(removed.site).toBeUndefined();
        expect(removed.services).toBeUndefined();
        expect(Number(removed.version)).toBe(Number(changed.version) + 1);

        await start({ publicURL: '' });
        expect(await own(did)).toStrictEqual(removed);
        expect(warned).toHaveLength(1);
    }, 60_000);

    it('states no site for a public address that is not https, and says so', async () => {
        const { did } = await start({ publicURL: 'https://pool.example' });

        await start({ publicURL: 'http://localhost:4237' });

        expect((await own(did)).site).toBeUndefined();
        expect(warned).toContainEqual(expect.stringContaining('ARCHON_MEMEPOOL_PUBLIC_URL http://localhost:4237 is not an https address'));
    }, 60_000);

    it('starts when its site cannot be written, and says so', async () => {
        const write = jest.spyOn(Keymaster.prototype, 'publishSite').mockRejectedValue(new Error('node unavailable'));

        try {
            const { did, url } = await start({ publicURL: 'https://pool.example' });

            expect((await request(url).get('/api/v1/config')).body).toStrictEqual({ name: 'memepool', did });
            expect(warned).toContain('Memepool: the service\'s site could not be written: node unavailable');
            expect((await own(did)).site).toBeUndefined();
        }
        finally {
            write.mockRestore();
        }
    }, 60_000);

    it('starts when the node refuses the update of its site, and says so', async () => {
        const write = jest.spyOn(Keymaster.prototype, 'unpublishSite').mockResolvedValue(false);

        try {
            await start();
            expect(warned).toContain('Memepool: the node did not accept the update of the service\'s site');
        }
        finally {
            write.mockRestore();
        }
    }, 60_000);
});

describe('a started service', () => {
    // The smallest PNG there is: one transparent pixel.
    const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

    // A wallet of a user's own, on the same node as the service.
    async function userWallet() {
        const wallet = new Keymaster({
            gatekeeper: await connected(), wallet: new WalletJson('wallet.json', dataDir()), cipher: new CipherNode(), passphrase: 'another passphrase',
        });

        await wallet.newWallet();
        await wallet.createId('Alice', { registry: 'hyperswarm' });

        return wallet;
    }

    // An indexer that says the same of every publication, and keeps what it was asked.
    async function indexerSaying(publication: unknown) {
        const asked: string[] = [];
        const server = createServer((req, res) => {
            asked.push(decodeURIComponent(req.url ?? ''));
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(publication));
        });

        await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', () => resolve()); });
        running.push(server);

        return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked };
    }

    it('serves the avatar an identity names, read from its node', async () => {
        const wallet = await userWallet();
        const alice = (await wallet.resolveDID('Alice')).didDocument!.id!;
        const image = await wallet.createImage(PIXEL, { registry: 'hyperswarm' });
        await wallet.mergeData('Alice', { avatar: image });
        const { url } = await start();

        const served = await request(url).get(`/api/v1/avatars/${alice}`);

        expect(served.status).toBe(200);
        expect(served.headers['content-type']).toBe('image/png');
        expect(Buffer.compare(served.body, PIXEL)).toBe(0);
    }, 60_000);

    it('reads its block lists from its node at start, and logs a list it cannot read', async () => {
        const wallet = await userWallet();
        const alice = (await wallet.resolveDID('Alice')).didDocument!.id!;
        await wallet.mergeData('Alice', { name: 'Alice A.' });
        const list = await wallet.createGroup('blocked', { registry: 'hyperswarm' });
        const missing = 'did:cid:bagaaieranosuchgroupaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
        const { url } = await start({ blocklists: [list, missing] });

        expect((await request(url).get(`/api/v1/identities/${alice}`)).body).toStrictEqual({ did: alice, name: 'Alice A.' });
        expect(logged).toContain(`Memepool: block list ${list}: 0 members`);
        expect(logged).toContainEqual(expect.stringMatching(new RegExp(`^Memepool: block list ${missing} cannot be read`)));

        await wallet.addGroupMember(list, alice);
        const { url: restarted } = await start({ blocklists: [list] });

        expect((await request(restarted).get(`/api/v1/identities/${alice}`)).status).toBe(404);
    }, 60_000);

    it('shows its admins the admin page\'s routes, and creates a block list that is applied once it is configured', async () => {
        const wallet = await userWallet();
        const alice = (await wallet.resolveDID('Alice')).didDocument!.id!;
        const signIn = async (url: string) => {
            const agent = request.agent(url);
            const { challenge } = (await agent.get('/api/v1/challenge')).body;

            expect((await agent.post('/api/v1/login').send({ response: await wallet.createResponse(challenge) })).status).toBe(200);

            return agent;
        };
        const { url, did } = await start({ admins: [alice] });
        const agent = await signIn(url);

        expect((await agent.get('/api/v1/me')).body).toMatchObject({ did: alice, admin: true });
        expect((await agent.get('/api/v1/admin/status')).body).toMatchObject({ did, registries: ['BTC:mainnet'], indexer: 'none' });

        const created = (await agent.post('/api/v1/admin/blocklist')).body;

        expect(created).toStrictEqual({ did: expect.stringMatching(/^did:/), applied: false });

        const { url: restarted } = await start({ admins: [alice], blocklists: [created.did] });
        const again = await signIn(restarted);

        expect((await again.get('/api/v1/admin/blocklists')).body.site).toStrictEqual({ did: created.did, applied: true, members: [] });
        expect(logged).toContain(`Memepool: block list ${created.did}: 0 members`);
    }, 60_000);

    it('serves no avatar whose image names content by something that is not a CID', async () => {
        const wallet = await userWallet();
        const alice = (await wallet.resolveDID('Alice')).didDocument!.id!;
        // An image asset as a stranger could write one, pointing at a path on the node.
        const forged = await wallet.createAsset({
            file: { cid: '../../api/v1/ready', type: 'image/png', bytes: 10 }, image: { width: 1, height: 1 },
        }, { registry: 'hyperswarm' });
        await wallet.mergeData('Alice', { avatar: forged });
        const { url } = await start();
        // A read the node refused would be no avatar as well, so what is checked is that the node is not asked.
        const read = jest.spyOn(GatekeeperClient.prototype, 'getData');

        expect((await request(url).get(`/api/v1/avatars/${alice}`)).status).toBe(404);
        expect(read).not.toHaveBeenCalled();
        read.mockRestore();
    }, 60_000);

    it('says what a publication is in the page at its address, as the node\'s indexer has it', async () => {
        const wallet = await userWallet();
        const alice = (await wallet.resolveDID('Alice')).didDocument!.id!;
        await wallet.mergeData('Alice', { name: 'Alice A.' });
        const indexer = await indexerSaying({ state: 'published', memeplex: { kind: 'post', author: alice, text: 'A post about DIDs.' } });
        const pages = dataDir();
        writeFileSync(join(pages, 'index.html'), '<!doctype html><html><head><title>Memepool</title></head><body></body></html>');
        const { url } = await start({ indexerURL: indexer.url, pagesDir: pages });

        const page = await request(url).get(`/p/${alice}`);

        expect(page.status).toBe(200);
        expect(indexer.asked).toStrictEqual([`/api/v1/publications/${alice}`]);
        expect(page.text).toContain('A post about DIDs.');
        // The author is named as the identity names itself on the node.
        expect(page.text).toContain('Alice A.');
    }, 60_000);

    it('names as a page\'s image one that the text embeds by its version ID alone, at the DID the node gives for it', async () => {
        const wallet = await userWallet();
        const alice = (await wallet.resolveDID('Alice')).didDocument!.id!;
        const image = await wallet.createImage(PIXEL, { registry: 'hyperswarm' });
        const versionId = (await wallet.resolveDID(image)).didDocumentMetadata!.versionId!;
        const indexer = await indexerSaying({
            state: 'published',
            memeplex: { kind: 'post', author: alice, text: `No such version: ![gone](v:bagaaieranosuchversionanywhere)\n\n![a pixel](v:${versionId})` },
        });
        const pages = dataDir();
        writeFileSync(join(pages, 'index.html'), '<!doctype html><html><head><title>Memepool</title></head><body></body></html>');
        const { url } = await start({ indexerURL: indexer.url, pagesDir: pages, publicURL: 'https://node.example/memepool' });

        const page = await request(url).get(`/p/${alice}`);

        expect(page.text).toContain(`<meta property="og:image" content="https://node.example/memepool/api/v1/images/${encodeURIComponent(image)}?versionId=${versionId}" />`);
    }, 60_000);

    it('keeps a user\'s feeds in vaults of its own wallet, and reads through a feed by a POST to the indexer', async () => {
        const wallet = await userWallet();
        const indexer = await indexerSaying({ total: 0, publications: [] });
        const { url } = await start({ indexerURL: indexer.url });
        const agent = request.agent(url);
        const { challenge } = (await agent.get('/api/v1/challenge')).body;

        await agent.post('/api/v1/login').send({ response: await wallet.createResponse(challenge) });

        const { did } = (await agent.post('/api/v1/feeds').send({ feed: 1, title: 'Home', follows: [], hides: [], labellers: [], hideLabels: [] })).body;

        expect((await agent.get('/api/v1/feeds')).body.current).toBe(did);
        expect((await (await connected()).resolveDID(did)).didDocumentRegistration?.registry).toBe('hyperswarm');
        expect((await agent.get(`/api/v1/timeline?feed=${did}`)).body).toStrictEqual({ total: 0, publications: [] });
        expect(indexer.asked).toStrictEqual(['/api/v1/timeline']);
    }, 60_000);

    it('serves the page with nothing said of the publication where the node runs no indexer', async () => {
        const pages = dataDir();
        writeFileSync(join(pages, 'index.html'), '<!doctype html><html><head><title>Memepool</title></head><body></body></html>');
        const { did, url } = await start({ pagesDir: pages });

        const page = await request(url).get(`/p/${did}`);

        expect(page.status).toBe(200);
        expect(page.text).toContain('<title>Memepool</title>');
        expect(page.text).not.toContain('og:description');
    }, 60_000);
});

// A host that answers each request with `answer`, and the addresses it was asked.
const DID = 'did:cid:bagaaieraexample';
const never = () => new AbortController().signal;
const answering = (answer: () => Response | Promise<Response>) => {
    const asked: string[] = [];
    const fetcher = (async (target: string, init?: RequestInit) => {
        asked.push(target);
        init?.signal?.throwIfAborted();

        return answer();
    }) as never;

    return { asked, fetcher };
};

describe('asking a domain whose an address is', () => {

    it('asks nothing for what is not a name at a domain', async () => {
        const signal = new AbortController().signal;
        const fetcher = jest.fn();

        for (const address of ['alice', '@example.org', 'alice@', 'alice@example.org@example.com']) {
            expect([address, await addressOwner(address, signal, fetcher as never)]).toStrictEqual([address, null]);
        }
        expect(fetcher).not.toHaveBeenCalled();
    });

    it('asks the domain for the name, and gives the DID it answers with', async () => {
        const { asked, fetcher } = answering(() => Response.json({ did: DID }));

        expect(await addressOwner('alice+tag@example.org', never(), fetcher)).toBe(DID);
        expect(asked).toStrictEqual(['https://example.org/.well-known/names/alice%2Btag']);
    });

    it('gives nothing when the domain has no such name, answers with no DID, or with what is not JSON', async () => {
        for (const answer of [
            () => Response.json({ error: 'Name not found' }, { status: 404 }),
            () => Response.json({ did: 7 }),
            () => Response.json(null),
            () => new Response('<html>'),
            () => new Response(null, { status: 204 }),
            () => { throw new Error('refusing request to non-public HTTPS target'); },
        ]) {
            expect(await addressOwner('alice@example.org', never(), answering(answer).fetcher)).toBeNull();
        }
    });

    it('reads no further than a short answer needs', async () => {
        let sent = 0;
        const { fetcher } = answering(() => new Response(new ReadableStream({
            pull(controller) {
                sent += 1;
                controller.enqueue(new Uint8Array(4096).fill(32));
            },
        })));

        expect(await addressOwner('alice@example.org', never(), fetcher)).toBeNull();
        expect(sent).toBeLessThan(10);
    });

    it('stops reading an answer that does not end when it is told to', async () => {
        let cancelled = false;
        const asking = new AbortController();
        const { fetcher } = answering(() => new Response(new ReadableStream({
            start(controller) { controller.enqueue(new TextEncoder().encode('{"did":')); },
            cancel() { cancelled = true; },
        })));
        const owner = addressOwner('alice@example.org', asking.signal, fetcher);

        await new Promise(resolve => setTimeout(resolve, 20));
        asking.abort();

        expect(await owner).toBeNull();
        expect(cancelled).toBe(true);
    });

    it('asks nothing once it has been told to stop', async () => {
        const asking = new AbortController();
        asking.abort();

        expect(await addressOwner('alice@example.org', asking.signal, answering(() => Response.json({ did: DID })).fetcher)).toBeNull();
    });
});

describe('asking a site which DID it is', () => {

    it('asks for the config under the site address, and gives the DID it answers with', async () => {
        for (const [site, url] of [
            ['https://node.example/memepool', 'https://node.example/memepool/api/v1/config'],
            ['https://node.example/memepool/', 'https://node.example/memepool/api/v1/config'],
            ['https://pool.example', 'https://pool.example/api/v1/config'],
        ]) {
            const { asked, fetcher } = answering(() => Response.json({ name: 'Memepool', did: DID }));

            expect(await siteDid(site, never(), fetcher)).toBe(DID);
            expect(asked).toStrictEqual([url]);
        }
    });

    it('asks nothing of an address with a query or a fragment, or that is not https', async () => {
        const fetcher = jest.fn();

        for (const site of ['https://node.example/memepool?x=1', 'https://node.example/memepool#top', 'http://node.example/memepool']) {
            expect([site, await siteDid(site, never(), fetcher as never)]).toStrictEqual([site, null]);
        }
        expect(fetcher).not.toHaveBeenCalled();
    });

    it('gives nothing for an answer with no DID, that is not JSON, too long, or that fails', async () => {
        for (const answer of [
            () => Response.json({ error: 'not found' }, { status: 404 }),
            () => Response.json({ did: 7 }),
            () => new Response('<html>'),
            () => new Response(`{"did":"${DID}","x":"${'a'.repeat(20_000)}"}`),
            () => { throw new Error('refusing request to non-public HTTPS target'); },
        ]) {
            expect(await siteDid('https://node.example/memepool', never(), answering(answer).fetcher)).toBeNull();
        }
    });

    it('stops reading an answer that does not end when it is told to', async () => {
        let cancelled = false;
        const asking = new AbortController();
        const { fetcher } = answering(() => new Response(new ReadableStream({
            start(controller) { controller.enqueue(new TextEncoder().encode('{"did":')); },
            cancel() { cancelled = true; },
        })));
        const did = siteDid('https://node.example/memepool', asking.signal, fetcher);

        await new Promise(resolve => setTimeout(resolve, 20));
        asking.abort();

        expect(await did).toBeNull();
        expect(cancelled).toBe(true);
    });
});
