import { jest } from '@jest/globals';
import request from 'supertest';
import sharp from 'sharp';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import { Blocklists, parseGrantLink, readGrantRequest } from '@didcid/memeplex';
import { MemeplexClient } from '@didcid/memeplex/client';
import { createMemepoolApp } from '../../services/memepool/src/api.ts';
import type { MemepoolOptions } from '../../services/memepool/src/api.ts';
import { BLOCKLIST_ALIAS } from '../../services/memepool/src/admin.ts';

// The routes of the admin page. The Gatekeeper and the Keymasters are the real
// ones; the test anchors what is queued, as a mediator does.

const REGISTRY = 'BTC:mainnet';
const blockTime = (block: number) => new Date(Date.UTC(2026, 10, 2, 0, block)).toISOString();

let gatekeeper: Gatekeeper;
let service: Keymaster;
let serviceDid: string;
let client: MemeplexClient;
let admin: Keymaster;
let adminDid: string;
let alice: Keymaster;
let aliceDid: string;
let bob: Keymaster;
let bobDid: string;
let app: ReturnType<typeof createMemepoolApp>;
let block: number;
let clock: number;
let indexerReady: () => Promise<boolean>;

async function anchor() {
    const operations = await gatekeeper.getQueue(REGISTRY);

    block += 100;
    await gatekeeper.addBlock(REGISTRY, { height: block, hash: `block-${block}`, time: Date.parse(blockTime(block)) / 1000 });
    await gatekeeper.importBatch(operations.map((operation, position) => ({
        registry: REGISTRY,
        time: blockTime(block),
        ordinal: [block, 0, position],
        registration: { height: block, index: 0, txid: `tx-${block}`, batch: `did:cid:batch-${block}`, opidx: position },
        operation,
    })) as never);
    await gatekeeper.processEvents();
    await gatekeeper.clearQueue(REGISTRY, operations);
}

async function keymasterFor(name: string) {
    const made = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: name });

    await made.loadOrCreateWallet();

    return { keymaster: made, did: await made.createId(name, { registry: 'hyperswarm' }) };
}

// The app, with the admin routes given what each test needs.
function appWith(more: Partial<MemepoolOptions> = {}) {
    return createMemepoolApp({
        grantsKept: 0,
        client, keymaster: service, name: 'Memepool', version: { version: '1.2.3', commit: 'abcdef0' }, registries: [REGISTRY],
        sessionLifetime: 60 * 60_000, challengeLifetime: 60_000, now: () => clock,
        files: { add: (data: Buffer) => gatekeeper.addData(data) },
        images: { get: async (cid: string, limit: number) => gatekeeper.getData(cid, limit).catch(() => null) },
        feeds: { keymaster: service, registry: 'hyperswarm' },
        featured: ['did:cid:featured'],
        labellers: ['did:cid:labeller'],
        feed: 'did:cid:feed',
        publicURL: 'https://node.example/memepool',
        walletURL: 'https://wallet.example',
        admin: { admins: [adminDid], keymaster: service, blocklists: [], indexer: { ready: () => indexerReady() } },
        ...more,
    });
}

const browser = () => request.agent(app);

async function signIn(wallet: Keymaster, agent = browser()) {
    const { challenge } = (await agent.get('/api/v1/challenge')).body;
    const response = await wallet.createResponse(challenge);
    const answer = await agent.post('/api/v1/login').send({ response });

    expect(answer.status).toBe(200);

    return agent;
}

async function granted(wallet: Keymaster) {
    const agent = await signIn(wallet);
    const link = (await agent.get('/api/v1/me')).body.link;
    const read = readGrantRequest(await wallet.resolveDID(parseGrantLink(link)!) as never);

    if ('error' in read) {
        throw new Error(read.error);
    }
    await wallet.createAsset({ memeplexGrant: { v: 1, client: read.client, request: read.did } }, { registry: REGISTRY });
    await anchor();

    return agent;
}

// Every admin route, with a request each could be sent.
const ROUTES = [
    ['get', '/api/v1/admin/status'],
    ['get', '/api/v1/admin/settings'],
    ['get', '/api/v1/admin/use'],
    ['get', '/api/v1/admin/sessions'],
    ['delete', '/api/v1/admin/sessions/any'],
    ['get', '/api/v1/admin/registries'],
    ['put', '/api/v1/admin/registries'],
    ['get', '/api/v1/admin/blocklists'],
    ['post', '/api/v1/admin/blocklist'],
    ['post', '/api/v1/admin/blocklist/members'],
    ['delete', '/api/v1/admin/blocklist/members/did:cid:any'],
] as const;

beforeEach(async () => {
    block = 0;
    clock = Date.UTC(2026, 10, 2);
    indexerReady = async () => true;
    gatekeeper = new Gatekeeper({
        db: new DbJsonMemory('memepool-admin'), ipfs: new MemoryClient(), registries: ['hyperswarm', REGISTRY],
        console: { log: () => undefined, error: () => undefined, time: () => undefined, timeEnd: () => undefined } as never,
    });
    ({ keymaster: service, did: serviceDid } = await keymasterFor('memepool'));
    ({ keymaster: admin, did: adminDid } = await keymasterFor('admin'));
    ({ keymaster: alice, did: aliceDid } = await keymasterFor('alice'));
    ({ keymaster: bob, did: bobDid } = await keymasterFor('bob'));
    client = new MemeplexClient({ keymaster: service, gatekeeper, identity: 'memepool' });
    app = appWith();
});

describe('who is an admin', () => {
    it('says so in /me for an admin, and says nothing of it for anyone else', async () => {
        expect((await (await signIn(admin)).get('/api/v1/me')).body).toMatchObject({ did: adminDid, admin: true });

        const me = (await (await signIn(alice)).get('/api/v1/me')).body;

        expect(me.did).toBe(aliceDid);
        expect(me).not.toHaveProperty('admin');
    });

    it('says so in /me for an admin who has a grant', async () => {
        const agent = await granted(admin);

        expect((await agent.get('/api/v1/me')).body).toMatchObject({ did: adminDid, admin: true, registry: REGISTRY });
    });

    it('refuses every admin route to a visitor and to a signed-in user who is not an admin', async () => {
        const user = await signIn(alice);

        for (const [method, path] of ROUTES) {
            expect([path, (await request(app)[method](path)).status]).toStrictEqual([path, 403]);
            expect([path, (await user[method](path)).status]).toStrictEqual([path, 403]);
        }
    });

    it('refuses every admin route to everyone on a site with no admins', async () => {
        for (const options of [{ admin: undefined }, { admin: { admins: [], keymaster: service, blocklists: [] } }]) {
            app = appWith(options);
            const user = await signIn(admin);

            for (const [method, path] of ROUTES) {
                expect([path, (await request(app)[method](path)).status]).toStrictEqual([path, 403]);
                expect([path, (await user[method](path)).status]).toStrictEqual([path, 403]);
            }
        }
    });
});

describe('the status', () => {
    it('gives the service\'s DID, the registries it can publish on, its version and the indexer\'s state', async () => {
        const agent = await signIn(admin);

        expect((await agent.get('/api/v1/admin/status')).body).toStrictEqual({
            did: serviceDid, registries: [REGISTRY], version: { version: '1.2.3', commit: 'abcdef0' }, indexer: 'ready', failures: [],
        });

        indexerReady = async () => false;
        expect((await agent.get('/api/v1/admin/status')).body.indexer).toBe('reading');

        indexerReady = async () => { throw new Error('unreachable'); };
        expect((await agent.get('/api/v1/admin/status')).body.indexer).toBe('unreachable');

        app = appWith({ admin: { admins: [adminDid], keymaster: service, blocklists: [] } });
        expect((await (await signIn(admin)).get('/api/v1/admin/status')).body.indexer).toBe('none');
    });

    it('lists the requests answered with a server error by route, with no DID, body or cookie', async () => {
        const agent = await signIn(admin);
        const user = await signIn(alice);
        const failing = jest.spyOn(client, 'grantsFrom').mockRejectedValue(new Error(`no node for ${aliceDid}`));

        expect((await user.delete(`/api/v1/objects/${bobDid}`).send({ secret: 'a body' })).status).toBe(500);
        failing.mockRestore();
        jest.spyOn(service, 'createChallenge').mockRejectedValueOnce(new Error('no node'));
        clock += 1000;
        expect((await request(app).get('/api/v1/challenge')).status).toBe(500);

        const { failures } = (await agent.get('/api/v1/admin/status')).body;

        expect(failures).toStrictEqual([
            { time: new Date(clock).toISOString(), method: 'GET', route: '/api/v1/challenge', status: 500 },
            { time: new Date(clock - 1000).toISOString(), method: 'DELETE', route: '/api/v1/objects/:did', status: 500 },
        ]);
        expect(JSON.stringify(failures)).not.toMatch(/did:|secret|memepool_session/);
    });

    it('keeps the last 50 failures', async () => {
        const agent = await signIn(admin);

        jest.spyOn(service, 'createChallenge').mockRejectedValue(new Error('no node'));
        for (let at = 0; at < 55; at += 1) {
            clock += 1000;
            await request(app).get('/api/v1/challenge');
        }
        clock += 60_000;

        const { failures } = (await agent.get('/api/v1/admin/status')).body;

        expect(failures).toHaveLength(50);
        expect(failures[0].time).toBe(new Date(clock - 60_000).toISOString());
        expect(failures[49].time).toBe(new Date(clock - 60_000 - 49_000).toISOString());
    });
});

describe('the site\'s settings', () => {
    it('gives the values the site runs with', async () => {
        app = appWith({ admin: { admins: [adminDid], keymaster: service, blocklists: ['did:cid:list'] } });

        expect((await (await signIn(admin)).get('/api/v1/admin/settings')).body).toStrictEqual({
            feed: 'did:cid:feed',
            featured: ['did:cid:featured'],
            labellers: ['did:cid:labeller'],
            blocklists: ['did:cid:list'],
            publicURL: 'https://node.example/memepool',
            walletURL: 'https://wallet.example',
        });
    });
});

describe('the site\'s use', () => {
    it('counts the users with a settings vault, the uploads of the last hour, and the size of the wallet', async () => {
        const agent = await signIn(admin);
        const before = (await agent.get('/api/v1/admin/use')).body;

        expect(before.vaults).toBe(0);
        expect(before.uploads).toStrictEqual({ stored: 0, users: 0, atLimit: 0, perUser: 30 });
        expect(before.wallet.bytes).toBeGreaterThan(0);

        const user = await granted(alice);

        expect((await user.get('/api/v1/feeds')).status).toBe(200);
        expect((await (await signIn(bob)).get('/api/v1/feeds')).status).toBe(200);

        const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer();

        expect((await user.post('/api/v1/images').type('application/octet-stream').send(png)).status).toBe(200);
        expect((await user.post('/api/v1/files?kind=pdf').type('application/octet-stream').send(Buffer.from('%PDF-1.4 a paper'))).status).toBe(200);

        const after = (await agent.get('/api/v1/admin/use')).body;

        expect(after.vaults).toBe(2);
        expect(after.uploads).toStrictEqual({ stored: 2, users: 1, atLimit: 0, perUser: 30 });
        expect(after.wallet.bytes).toBeGreaterThan(before.wallet.bytes);
        expect(after.wallet.aliases).toBe(before.wallet.aliases + 2);

        // An upload the node did not store is not counted, though it counts against the user's limit.
        const failing = jest.spyOn(service, 'createImage').mockRejectedValueOnce(new Error('no node'));

        expect((await user.post('/api/v1/images').type('application/octet-stream').send(png)).status).toBe(502);
        failing.mockRestore();
        expect((await agent.get('/api/v1/admin/use')).body.uploads).toStrictEqual({ stored: 2, users: 1, atLimit: 0, perUser: 30 });

        // An upload is counted for the hour after it. The session lasts an hour too.
        clock += 60 * 60_000 + 1;
        expect((await (await signIn(admin)).get('/api/v1/admin/use')).body.uploads).toStrictEqual({ stored: 0, users: 0, atLimit: 0, perUser: 30 });
    }, 60_000);
});

describe('the sessions', () => {
    it('lists who is signed in, when each session began and was last used, and which is the admin\'s own', async () => {
        const agent = await signIn(admin);

        clock += 1000;
        const user = await signIn(alice);

        clock += 1000;
        await user.get('/api/v1/feeds');

        const sessions = (await agent.get('/api/v1/admin/sessions')).body;

        expect(sessions).toStrictEqual([
            { id: expect.any(String), did: adminDid, started: new Date(clock - 2000).toISOString(), used: new Date(clock).toISOString(), current: true },
            { id: expect.any(String), did: aliceDid, started: new Date(clock - 1000).toISOString(), used: new Date(clock).toISOString(), current: false },
        ]);
        // The ID names a session and is shorter than its cookie's token, which is 43 characters.
        expect(sessions.map((session: { id: string }) => session.id)).toStrictEqual([expect.stringMatching(/^[A-Za-z0-9_-]{16}$/), expect.stringMatching(/^[A-Za-z0-9_-]{16}$/)]);
    });

    it('ends another user\'s session', async () => {
        const agent = await signIn(admin);
        const user = await signIn(alice);
        const { id } = (await agent.get('/api/v1/admin/sessions')).body.find((session: { did: string }) => session.did === aliceDid);

        expect((await agent.delete(`/api/v1/admin/sessions/${id}`)).body).toStrictEqual({ self: false });
        expect((await user.get('/api/v1/me')).status).toBe(401);
        expect((await agent.get('/api/v1/me')).status).toBe(200);
        expect((await agent.delete(`/api/v1/admin/sessions/${id}`)).status).toBe(404);
    });

    it('signs the admin out when they end their own session', async () => {
        const agent = await signIn(admin);
        const { id } = (await agent.get('/api/v1/admin/sessions')).body[0];
        const ended = await agent.delete(`/api/v1/admin/sessions/${id}`);

        expect(ended.body).toStrictEqual({ self: true });
        expect(ended.headers['set-cookie']).toContainEqual(expect.stringMatching(/^memepool_session=;/));
        expect((await agent.get('/api/v1/me')).status).toBe(401);
        expect((await agent.get('/api/v1/admin/sessions')).status).toBe(403);
    });
});

describe('the site\'s block list', () => {
    const listOf = async (agent: ReturnType<typeof browser>) => (await agent.get('/api/v1/admin/blocklists')).body;

    it('is the first configured list that the service owns, and the others are shown with their owner', async () => {
        const others = await bob.createGroup('bob\'s list', { registry: 'hyperswarm' });
        const own = await service.createGroup('first', { registry: 'hyperswarm' });
        const second = await service.createGroup('second', { registry: 'hyperswarm' });

        await bob.addGroupMember(others, aliceDid);
        app = appWith({ admin: { admins: [adminDid], keymaster: service, blocklists: [others, own, second] } });

        expect(await listOf(await signIn(admin))).toStrictEqual({
            site: { did: own, applied: true, members: [] },
            others: [{ did: others, owner: bobDid, members: 1 }, { did: second, owner: serviceDid, members: 0 }],
        });
    });

    it('says when a configured list cannot be read or is not a group', async () => {
        const asset = await bob.createAsset({ name: 'not a group' }, { registry: 'hyperswarm' });
        const missing = 'did:cid:bagaaieranosuchgroupaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

        app = appWith({ admin: { admins: [adminDid], keymaster: service, blocklists: [asset, missing] } });

        expect(await listOf(await signIn(admin))).toStrictEqual({
            site: null,
            others: [{ did: asset, owner: bobDid, error: 'not a group' }, { did: missing, error: 'cannot be read' }],
        });
    });

    it('creates the site\'s own list where none is configured, which is not applied until it is', async () => {
        const others = await bob.createGroup('bob\'s list', { registry: 'hyperswarm' });

        app = appWith({ admin: { admins: [adminDid], keymaster: service, blocklists: [others] } });
        const agent = await signIn(admin);

        expect((await listOf(agent)).site).toBeNull();
        expect((await agent.post('/api/v1/admin/blocklist/members').send({ did: aliceDid })).status).toBe(404);

        const created = await agent.post('/api/v1/admin/blocklist');

        expect(created.body).toStrictEqual({ did: expect.stringMatching(/^did:cid:/), applied: false });

        const { did } = created.body;

        expect(await service.getAlias(BLOCKLIST_ALIAS)).toBe(did);
        expect((await gatekeeper.resolveDID(did)).didDocument?.controller).toBe(serviceDid);
        expect((await gatekeeper.resolveDID(did)).didDocumentRegistration?.registry).toBe('hyperswarm');
        expect(await listOf(agent)).toStrictEqual({
            site: { did, applied: false, members: [] },
            others: [{ did: others, owner: bobDid, members: 0 }],
        });
        expect((await agent.post('/api/v1/admin/blocklist')).status).toBe(409);

        // Once configured, it is the site's list and applied.
        app = appWith({ admin: { admins: [adminDid], keymaster: service, blocklists: [others, did] } });
        expect((await listOf(await signIn(admin))).site).toStrictEqual({ did, applied: true, members: [] });
    });

    it('adds and removes members, says which are identities and which assets, and leaves a list it does not own alone', async () => {
        const others = await bob.createGroup('bob\'s list', { registry: 'hyperswarm' });
        const own = await service.createGroup('site', { registry: 'hyperswarm' });
        const post = await bob.createAsset({ note: 'a post' }, { registry: 'hyperswarm' });

        app = appWith({ admin: { admins: [adminDid], keymaster: service, blocklists: [others, own] } });
        const agent = await signIn(admin);

        expect((await agent.post('/api/v1/admin/blocklist/members').send({ did: aliceDid })).body).toBe(true);
        expect((await agent.post('/api/v1/admin/blocklist/members').send({ did: post })).body).toBe(true);
        expect((await listOf(agent)).site.members).toStrictEqual([{ did: aliceDid, kind: 'agent' }, { did: post, kind: 'asset' }]);

        expect((await agent.delete(`/api/v1/admin/blocklist/members/${aliceDid}`)).body).toBe(true);
        expect((await listOf(agent)).site.members).toStrictEqual([{ did: post, kind: 'asset' }]);
        expect((await bob.getGroup(others))?.members).toStrictEqual([]);
    });

    it('creates one list for two requests made at once, and refuses the second', async () => {
        const agent = await signIn(admin);
        const owned = async () => (await service.listAssets()).length;
        const before = await owned();
        const answers = await Promise.all([agent.post('/api/v1/admin/blocklist'), agent.post('/api/v1/admin/blocklist')]);

        expect(answers.map(answer => answer.status).sort()).toStrictEqual([200, 409]);
        expect(await owned()).toBe(before + 1);
        expect(await service.getAlias(BLOCKLIST_ALIAS)).toBe(answers.find(answer => answer.status === 200)!.body.did);
    });

    it('adds the members of two requests made at once', async () => {
        const own = await service.createGroup('site', { registry: 'hyperswarm' });

        app = appWith({ admin: { admins: [adminDid], keymaster: service, blocklists: [own] } });
        const agent = await signIn(admin);

        await Promise.all([
            agent.post('/api/v1/admin/blocklist/members').send({ did: aliceDid }),
            agent.post('/api/v1/admin/blocklist/members').send({ did: bobDid }),
        ]);

        expect((await service.getGroup(own))?.members.sort()).toStrictEqual([aliceDid, bobDid].sort());
    });

    it('says so when the node does not take a change to the list', async () => {
        const own = await service.createGroup('site', { registry: 'hyperswarm' });

        await service.addGroupMember(own, bobDid);

        // A Keymaster whose changes to a group the node refuses.
        const refused = new Proxy(service, {
            get: (target, name) => (name === 'addGroupMember' || name === 'removeGroupMember'
                ? async () => false
                : Reflect.get(target, name).bind?.(target) ?? Reflect.get(target, name)),
        });

        app = appWith({ admin: { admins: [adminDid], keymaster: refused, blocklists: [own] } });
        const agent = await signIn(admin);
        const added = await agent.post('/api/v1/admin/blocklist/members').send({ did: aliceDid });
        const removed = await agent.delete(`/api/v1/admin/blocklist/members/${encodeURIComponent(bobDid)}`);

        expect([added.status, removed.status]).toStrictEqual([502, 502]);
        expect(added.body).toStrictEqual({ error: 'the node did not accept the change to the block list' });
        expect((await service.getGroup(own))?.members).toStrictEqual([bobDid]);
    });

    it('refuses to add what is not a DID, a DID the node does not know, or the list itself', async () => {
        const own = await service.createGroup('site', { registry: 'hyperswarm' });

        app = appWith({ admin: { admins: [adminDid], keymaster: service, blocklists: [own] } });
        const agent = await signIn(admin);

        for (const did of ['alice', '', 42, 'did:cid:a b', undefined]) {
            expect((await agent.post('/api/v1/admin/blocklist/members').send({ did })).status).toBe(400);
        }
        expect((await agent.post('/api/v1/admin/blocklist/members').send({ did: 'did:cid:bagaaieranosuchdidaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' })).status).toBe(400);
        expect((await agent.post('/api/v1/admin/blocklist/members').send({ did: own })).status).toBe(400);
        expect((await agent.delete('/api/v1/admin/blocklist/members/alice')).status).toBe(400);
        expect((await service.getGroup(own))?.members).toStrictEqual([]);
    });

    it('blocks a member in the service once the service next reads its lists', async () => {
        const own = await service.createGroup('site', { registry: 'hyperswarm' });
        const blocklists = new Blocklists({ lists: [own], read: async did => (await gatekeeper.resolveDID(did)).didDocumentData });

        await blocklists.read();
        app = appWith({ admin: { admins: [adminDid], keymaster: service, blocklists: [own] }, blocked: did => blocklists.has(did) });
        const agent = await signIn(admin);
        const user = await signIn(alice);

        expect((await agent.post('/api/v1/admin/blocklist/members').send({ did: aliceDid })).body).toBe(true);
        expect((await request(app).get(`/api/v1/identities/${aliceDid}`)).status).toBe(200);
        expect((await user.post('/api/v1/feeds').send({})).status).not.toBe(403);

        await blocklists.read();
        expect((await request(app).get(`/api/v1/identities/${aliceDid}`)).status).toBe(404);
        expect((await user.post('/api/v1/feeds').send({})).status).toBe(403);

        expect((await agent.delete(`/api/v1/admin/blocklist/members/${aliceDid}`)).body).toBe(true);
        await blocklists.read();
        expect((await request(app).get(`/api/v1/identities/${aliceDid}`)).status).toBe(200);
    });
});
