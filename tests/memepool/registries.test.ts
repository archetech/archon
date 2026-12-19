import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import { parseGrantLink, readGrantRequest } from '@didcid/memeplex';
import { MemeplexClient } from '@didcid/memeplex/client';
import { createMemepoolApp } from '../../services/memepool/src/api.ts';
import type { MemepoolOptions } from '../../services/memepool/src/api.ts';
import { FilePreferences, MemoryPreferences, inEffect, preferenceProblem } from '../../services/memepool/src/registries.ts';

// The registry the site's admin prefers for each kind of object: the admin
// routes that set it, the grant a new object goes under, and what /me says of
// it. The Gatekeeper and the Keymasters are the real ones; the test anchors
// what is queued on each chain, as a mediator does.

const BTC = 'BTC:mainnet';
const SOL = 'SOL:mainnet-beta';
const ZEC = 'ZEC:mainnet';
const blockTime = (block: number) => new Date(Date.UTC(2026, 10, 2, 0, block)).toISOString();

let gatekeeper: Gatekeeper;
let service: Keymaster;
let client: MemeplexClient;
let adminDid: string;
let admin: Keymaster;
let alice: Keymaster;
let aliceDid: string;
let app: ReturnType<typeof createMemepoolApp>;
let preferences: MemoryPreferences;
let supported: string[];
let block: number;

async function anchor(registry: string) {
    const operations = await gatekeeper.getQueue(registry);

    block += 100;
    await gatekeeper.addBlock(registry, { height: block, hash: `block-${block}`, time: Date.parse(blockTime(block)) / 1000 });
    await gatekeeper.importBatch(operations.map((operation, position) => ({
        registry,
        time: blockTime(block),
        ordinal: [block, 0, position],
        registration: { height: block, index: 0, txid: `tx-${block}`, batch: `did:cid:batch-${block}`, opidx: position },
        operation,
    })) as never);
    await gatekeeper.processEvents();
    await gatekeeper.clearQueue(registry, operations);
}

async function keymasterFor(name: string) {
    const made = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: name });

    await made.loadOrCreateWallet();

    return { keymaster: made, did: await made.createId(name, { registry: 'hyperswarm' }) };
}

function appWith(more: Partial<MemepoolOptions> = {}) {
    return createMemepoolApp({
        grantsKept: 0,
        client, keymaster: service, name: 'Memepool', version: { version: '1.2.3', commit: 'abcdef0' },
        registries: async () => supported,
        sessionLifetime: 60 * 60_000, challengeLifetime: 60_000,
        feeds: { keymaster: service, registry: 'hyperswarm' },
        admin: { admins: [adminDid], keymaster: service, blocklists: [] },
        preferences,
        ...more,
    });
}

async function signIn(wallet: Keymaster) {
    const agent = request.agent(app);
    const { challenge } = (await agent.get('/api/v1/challenge')).body;
    const answer = await agent.post('/api/v1/login').send({ response: await wallet.createResponse(challenge) });

    expect(answer.status).toBe(200);

    return agent;
}

// A grant from the user on each registry, answering the request the service
// shows, as the wallet makes them with one approval; each is anchored where
// `anchored` says.
async function grantedOn(wallet: Keymaster, registries: string[], anchored = registries) {
    const agent = await signIn(wallet);
    const link = (await agent.get('/api/v1/me')).body.link;
    const read = readGrantRequest(await wallet.resolveDID(parseGrantLink(link)!) as never);

    if ('error' in read) {
        throw new Error(read.error);
    }

    const grants: Record<string, string> = {};

    for (const registry of registries) {
        grants[registry] = await wallet.createAsset({ memeplexGrant: { v: 1, client: read.client, request: read.did } }, { registry });
    }
    for (const registry of anchored) {
        await anchor(registry);
    }

    return { agent, grants };
}

const grantOf = async (did: string) => ((await service.resolveDID(did)).didDocumentData as { memeplex: { grant: string } }).memeplex.grant;

beforeEach(async () => {
    block = 0;
    supported = ['hyperswarm', BTC, SOL];
    preferences = new MemoryPreferences();
    gatekeeper = new Gatekeeper({
        db: new DbJsonMemory('memepool-registries'), ipfs: new MemoryClient(), registries: ['hyperswarm', BTC, SOL, ZEC],
        console: { log: () => undefined, error: () => undefined, time: () => undefined, timeEnd: () => undefined } as never,
    });
    ({ keymaster: service } = await keymasterFor('memepool'));
    ({ keymaster: admin, did: adminDid } = await keymasterFor('admin'));
    ({ keymaster: alice, did: aliceDid } = await keymasterFor('alice'));
    client = new MemeplexClient({ keymaster: service, gatekeeper, identity: 'memepool' });
    app = appWith();
});

describe('the choice of registries', () => {
    it('accepts kinds of object and registries the node supports, and refuses anything else', () => {
        expect(preferenceProblem({ paper: BTC, tag: SOL }, [BTC, SOL])).toBeUndefined();
        expect(preferenceProblem({}, [])).toBeUndefined();
        expect(preferenceProblem({ boost: BTC }, [BTC])).toBe('boost is not a kind of object');
        expect(preferenceProblem({ post: 'hyperswarm' }, ['hyperswarm'])).toBe('hyperswarm is not a registry a grant may be on');
        expect(preferenceProblem({ post: ZEC }, [BTC])).toBe('this node does not support ZEC:mainnet');
        expect(preferenceProblem([BTC], [BTC])).toMatch(/object of kinds and registries/);
        expect(preferenceProblem(null, [BTC])).toMatch(/object of kinds and registries/);
    });

    it('applies only where the node supports the registry, and keeps one it does not', () => {
        expect(inEffect({ paper: BTC, tag: ZEC }, [BTC])).toStrictEqual({ paper: BTC });
    });

    it('is kept in registries.json in the data directory, and read at start', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'memepool-registries-'));

        try {
            const first = new FilePreferences(dir);

            await first.load();
            expect(first.get()).toStrictEqual({});
            await first.set({ paper: BTC });
            expect(JSON.parse(await readFile(join(dir, 'registries.json'), 'utf8'))).toStrictEqual({ paper: BTC });

            const again = new FilePreferences(dir);

            await again.load();
            expect(again.get()).toStrictEqual({ paper: BTC });

            // Saves made at once are made in turn, and the last is what is kept.
            await Promise.all([again.set({ tag: SOL }), again.set({ reply: BTC }), again.set({ post: SOL })]);
            expect(again.get()).toStrictEqual({ post: SOL });
            expect(JSON.parse(await readFile(join(dir, 'registries.json'), 'utf8'))).toStrictEqual({ post: SOL });

            await writeFile(join(dir, 'registries.json'), JSON.stringify({ paper: 'nowhere' }));
            await expect(new FilePreferences(dir).load()).rejects.toThrow(/is not a choice of registries: nowhere is not a registry/);
            await writeFile(join(dir, 'registries.json'), '{');
            await expect(new FilePreferences(dir).load()).rejects.toThrow();
        }
        finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});

describe('the admin page\'s registries', () => {
    it('gives the kinds, the registries the node supports and the choice, and saves a new choice', async () => {
        const agent = await signIn(admin);

        expect((await agent.get('/api/v1/admin/registries')).body).toStrictEqual({
            kinds: ['post', 'paper', 'reply', 'rating', 'tag', 'feed', 'collection'], registries: [BTC, SOL], chosen: {},
        });

        const saved = await agent.put('/api/v1/admin/registries').send({ chosen: { paper: BTC, tag: SOL } });

        expect(saved.status).toBe(200);
        expect(saved.body).toStrictEqual({ chosen: { paper: BTC, tag: SOL } });
        expect(preferences.get()).toStrictEqual({ paper: BTC, tag: SOL });

        // The whole choice is replaced: a kind left out has no preference.
        expect((await agent.put('/api/v1/admin/registries').send({ chosen: { tag: SOL } })).body).toStrictEqual({ chosen: { tag: SOL } });
    }, 60_000);

    it('refuses a kind or a registry it cannot use, and keeps the choice', async () => {
        const agent = await signIn(admin);

        await preferences.set({ paper: BTC });
        for (const chosen of [{ boost: BTC }, { paper: ZEC }, { paper: 'hyperswarm' }, 'BTC:mainnet', undefined]) {
            const refused = await agent.put('/api/v1/admin/registries').send({ chosen });

            expect(refused.status).toBe(400);
        }
        expect(preferences.get()).toStrictEqual({ paper: BTC });
    }, 60_000);

    it('says so when the choice cannot be saved', async () => {
        app = appWith({ preferences: { get: () => ({}), set: async () => { throw new Error('disk full'); } } });
        const agent = await signIn(admin);

        expect((await agent.put('/api/v1/admin/registries').send({ chosen: { paper: BTC } })).status).toBe(500);
    }, 60_000);

    it('is refused to a user who is not an admin', async () => {
        const agent = await signIn(alice);

        expect((await agent.get('/api/v1/admin/registries')).status).toBe(403);
        expect((await agent.put('/api/v1/admin/registries').send({ chosen: {} })).status).toBe(403);
        expect(preferences.get()).toStrictEqual({});
    }, 60_000);
});

describe('publishing on the registry preferred for a kind', () => {
    it('puts a new object under the grant on its kind\'s registry, and a kind with none under the earliest', async () => {
        const { agent, grants } = await grantedOn(alice, [SOL, BTC]);

        await preferences.set({ post: BTC, tag: SOL });
        const { did: post } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'On Bitcoin.' })).body;
        const version = (await service.resolveDID(post)).didDocumentMetadata!.versionId;
        const { did: tag } = (await agent.post('/api/v1/objects').send({ kind: 'tag', tag: 'zk', target: post, targetVersion: version })).body;
        const { did: reply } = (await agent.post('/api/v1/objects').send({ kind: 'reply', text: 'Anywhere.', target: post, targetVersion: version })).body;

        expect(await grantOf(post)).toBe(grants[BTC]);
        expect((await service.resolveDID(post)).didDocumentRegistration?.registry).toBe(BTC);
        expect(await grantOf(tag)).toBe(grants[SOL]);
        expect(await grantOf(reply)).toBe(grants[SOL]);
    }, 120_000);

    it('falls back to any grant that allows the kind where the user has none on the preferred registry', async () => {
        const { agent, grants } = await grantedOn(alice, [SOL, BTC]);

        await preferences.set({ post: ZEC });
        // The node supports Zcash, and the user has no grant there.
        supported = ['hyperswarm', BTC, SOL, ZEC];
        const { did: first } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'No grant on Zcash.' })).body;

        expect(await grantOf(first)).toBe(grants[SOL]);
    }, 120_000);

    it('skips a grant on the preferred registry whose scope does not allow the kind', async () => {
        const agent = await signIn(alice);
        const link = (await agent.get('/api/v1/me')).body.link;
        const read = readGrantRequest(await alice.resolveDID(parseGrantLink(link)!) as never) as { client: string; did: string };
        const tagsOnly = await alice.createAsset({ memeplexGrant: { v: 1, client: read.client, request: read.did, actions: ['memeplex:tag'] } }, { registry: BTC });
        const any = await alice.createAsset({ memeplexGrant: { v: 1, client: read.client, request: read.did } }, { registry: SOL });

        await anchor(BTC);
        await anchor(SOL);
        await preferences.set({ post: BTC });
        const { did: post } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'Not a tag.' })).body;

        expect(await grantOf(post)).toBe(any);
        expect(await grantOf(post)).not.toBe(tagsOnly);
    }, 120_000);
});

describe('what /me says of the preferred registries', () => {
    it('says nothing of them on a site that prefers none', async () => {
        const { agent } = await grantedOn(alice, [SOL]);
        const me = (await agent.get('/api/v1/me')).body;

        expect(me).not.toHaveProperty('preferred');
        expect(me).not.toHaveProperty('missing');
    }, 120_000);

    it('gives the choice, and asks for grants on the preferred registries the user has none on', async () => {
        const { agent } = await grantedOn(alice, [SOL]);

        // ZEC is preferred but the node does not support it, so it is neither
        // reported nor asked for.
        await preferences.set({ paper: BTC, tag: SOL, reply: ZEC });
        const me = (await agent.get('/api/v1/me')).body;

        expect(me.preferred).toStrictEqual({ paper: BTC, tag: SOL });
        expect(me.missing.registries).toStrictEqual([BTC]);
        const asked = readGrantRequest(await alice.resolveDID(parseGrantLink(me.missing.link)!) as never) as unknown as { request: { registries: string[] } };
        expect(asked.request.registries).toStrictEqual([BTC]);
        // The same request while the session asks again.
        expect((await agent.get('/api/v1/me')).body.missing.link).toBe(me.missing.link);
    }, 120_000);

    it('says a preferred registry\'s grant is waiting, rather than asking again, until it is anchored', async () => {
        const { agent } = await grantedOn(alice, [SOL, BTC], [SOL]);

        await preferences.set({ paper: BTC });
        let me = (await agent.get('/api/v1/me')).body;

        expect(me).not.toHaveProperty('missing');
        expect(me.awaiting).toStrictEqual([BTC]);

        await anchor(BTC);
        me = (await agent.get('/api/v1/me')).body;
        expect(me).not.toHaveProperty('missing');
        expect(me).not.toHaveProperty('awaiting');
        expect(me.held.map((each: { registry: string }) => each.registry).sort()).toStrictEqual([BTC, SOL]);
    }, 120_000);

    it('gives the grant each kind goes under, and publishes each kind under that grant', async () => {
        const { agent, grants } = await grantedOn(alice, [BTC, SOL]);

        await preferences.set({ tag: SOL });
        const me = (await agent.get('/api/v1/me')).body;

        expect(me.kinds).toStrictEqual({
            post: grants[BTC], paper: grants[BTC], reply: grants[BTC], rating: grants[BTC],
            tag: grants[SOL], feed: grants[BTC], collection: grants[BTC],
        });

        const { did: post } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'Where /me says.' })).body;
        const version = (await service.resolveDID(post)).didDocumentMetadata!.versionId;
        const { did: tag } = (await agent.post('/api/v1/objects').send({ kind: 'tag', tag: 'zk', target: post, targetVersion: version })).body;

        expect(await grantOf(post)).toBe(me.kinds.post);
        expect(await grantOf(tag)).toBe(me.kinds.tag);
    }, 120_000);

    it('gives the grant a kind falls back to where the user has none on the preferred registry', async () => {
        const { agent, grants } = await grantedOn(alice, [SOL]);

        await preferences.set({ post: BTC });
        const me = (await agent.get('/api/v1/me')).body;

        expect(me.kinds.post).toBe(grants[SOL]);
        expect(me.missing.registries).toStrictEqual([BTC]);
    }, 120_000);

    it('leaves out a kind that no grant allows', async () => {
        const agent = await signIn(alice);
        const link = (await agent.get('/api/v1/me')).body.link;
        const read = readGrantRequest(await alice.resolveDID(parseGrantLink(link)!) as never) as { client: string; did: string };
        const tagsOnly = await alice.createAsset({ memeplexGrant: { v: 1, client: read.client, request: read.did, actions: ['memeplex:tag'] } }, { registry: BTC });

        await anchor(BTC);
        const me = (await agent.get('/api/v1/me')).body;

        expect(me.kinds).toStrictEqual({ tag: tagsOnly });
    }, 120_000);

    it('gives the choice to a user with no grant, with the request for every registry', async () => {
        const agent = await signIn(alice);

        await preferences.set({ paper: BTC });
        const me = (await agent.get('/api/v1/me')).body;

        expect(me).toMatchObject({ did: aliceDid, preferred: { paper: BTC }, link: expect.any(String) });
        const asked = readGrantRequest(await alice.resolveDID(parseGrantLink(me.link)!) as never) as unknown as { request: { registries: string[] } };
        expect(asked.request.registries).toStrictEqual([BTC, SOL]);
    }, 60_000);
});
