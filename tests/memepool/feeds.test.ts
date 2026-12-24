import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { jest } from '@jest/globals';
import request from 'supertest';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import { MemeplexIndex, parseGrantLink, readGrantRequest } from '@didcid/memeplex';
import { IndexerClient, MemeplexClient, liveGrants } from '@didcid/memeplex/client';
import { createMemepoolApp } from '../../services/memepool/src/api.ts';
import { FEEDS_LIMIT, FEED_LIMIT, FeedCache, INCLUDES_LIMIT, SEEN_LIMIT, SETTINGS_LIMIT, settingsAlias, versionOf } from '../../services/memepool/src/feeds.ts';
import type { FeedKeymaster } from '../../services/memepool/src/feeds.ts';
import { Sync } from '../../services/memeplex-indexer/src/sync.ts';
import { createIndexerApp } from '../../services/memeplex-indexer/src/api.ts';

// A user's private feeds and settings in the Memepool service, kept in vaults
// the service owns, and the indexer's reads through a feed. The Gatekeeper, the
// Keymasters, the indexer and its server are the real ones; the test anchors
// what is queued, as a mediator does.

const REGISTRY = 'BTC:mainnet';
const blockTime = (block: number) => new Date(Date.UTC(2026, 10, 2, 0, block)).toISOString();

let gatekeeper: Gatekeeper;
let serviceWallet: WalletJsonMemory;
let service: Keymaster;
let alice: Keymaster;
let aliceDid: string;
let bob: Keymaster;
let bobDid: string;
let sync: Sync;
let index: MemeplexIndex;
let indexerServer: Server;
let indexerURL: string;
let app: ReturnType<typeof createMemepoolApp>;
let blockedDids: Set<string>;
let block: number;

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
    await sync.poll();
}

async function keymasterFor(name: string, registry = 'hyperswarm', wallet = new WalletJsonMemory()) {
    const made = new Keymaster({ gatekeeper, wallet, cipher: new CipherNode(), passphrase: name });

    await made.loadOrCreateWallet();

    return { keymaster: made, did: await made.createId(name, { registry }) };
}

// The service as the service starts it, with its key in `keymaster`.
function serviceApp(keymaster: Keymaster, vaults: FeedKeymaster = keymaster, text = (cid: string) => gatekeeper.getText(cid)) {
    return createMemepoolApp({
        grantsKept: 0,
        client: new MemeplexClient({ keymaster, gatekeeper, identity: 'memepool' }),
        keymaster,
        name: 'Memepool',
        version: { version: 'test', commit: 'test' },
        registries: [REGISTRY],
        blocked: did => blockedDids.has(did),
        content: { add: text => gatekeeper.addText(text) },
        feeds: { keymaster: vaults, indexer: new IndexerClient(indexerURL, undefined, { post: true }), content: { text } },
    });
}

// The service's Keymaster for vaults, with some of its methods replaced.
function vaultsWith(changed: Partial<FeedKeymaster>): FeedKeymaster {
    return {
        createVault: options => service.createVault(options),
        addVaultMember: (vault, member) => service.addVaultMember(vault, member),
        addVaultItem: (vault, name, buffer) => service.addVaultItem(vault, name, buffer),
        getVaultItem: (vault, name) => service.getVaultItem(vault, name),
        revokeDID: did => service.revokeDID(did),
        getAlias: alias => service.getAlias(alias),
        addAlias: (alias, did) => service.addAlias(alias, did),
        removeAlias: alias => service.removeAlias(alias),
        resolveDID: did => service.resolveDID(did),
        ...changed,
    };
}

async function signIn(wallet: Keymaster, to = app) {
    const agent = request.agent(to);
    const { challenge } = (await agent.get('/api/v1/challenge')).body;

    expect((await agent.post('/api/v1/login').send({ response: await wallet.createResponse(challenge) })).status).toBe(200);

    return agent;
}

// Signs a user in and grants the service from their wallet.
async function granted(wallet: Keymaster) {
    const agent = await signIn(wallet);
    const read = readGrantRequest(await wallet.resolveDID(parseGrantLink((await agent.get('/api/v1/me')).body.link)!) as never);

    if ('error' in read) {
        throw new Error(read.error);
    }
    await wallet.createAsset({ memeplexGrant: { v: 1, client: read.client, request: read.did } }, { registry: REGISTRY });
    await anchor();

    return agent;
}

// A user who publishes one post, and the post's DID.
async function author(name: string) {
    const { keymaster, did } = await keymasterFor(name);
    const agent = await granted(keymaster);
    const post = (await agent.post('/api/v1/objects').send({ kind: 'post', text: `A post by ${name}.` })).body.did as string;

    return { did, agent, post };
}

// A feed as the service lists it: its title and the version of the stored document.
const versionFor = (doc: unknown) => versionOf(Buffer.from(JSON.stringify(doc)));
const entry = (did: string, feed: { title: string }) => ({ did, title: feed.title, version: versionFor(feed) });

// Replaces a feed's document, from the version the service lists now.
async function edit(agent: ReturnType<typeof request.agent>, did: string, feed: unknown) {
    const { version } = (await agent.get(`/api/v1/feeds/${did}`)).body as { version: string };

    return agent.put(`/api/v1/feeds/${did}`).send({ version, feed });
}

// The version of a publication that a response refers to.
const versionIdOf = async (did: string) => (await new IndexerClient(indexerURL).publication(did))!.versions[0].opid!;

const feedOf = (follows: string[], more: Record<string, unknown> = {}) => ({
    feed: 1, title: 'Home', follows, hides: [], labellers: [], hideLabels: ['spam', 'nsfw'], ...more,
});

beforeEach(async () => {
    block = 0;
    blockedDids = new Set();
    gatekeeper = new Gatekeeper({
        db: new DbJsonMemory('memepool-feeds'), ipfs: new MemoryClient(), registries: ['hyperswarm', REGISTRY],
        console: { log: () => undefined, error: () => undefined, time: () => undefined, timeEnd: () => undefined } as never,
    });

    index = new MemeplexIndex();

    sync = new Sync({
        index,
        gatekeeper: {
            getDIDs: () => gatekeeper.getDIDs() as Promise<string[]>,
            listChanges: options => gatekeeper.listChanges(options),
            queryDocs: where => gatekeeper.queryDocs(where),
            resolveVersions: async dids => JSON.parse(JSON.stringify(await gatekeeper.resolveVersions(dids))),
        },
    });
    await sync.poll();

    const indexer = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version: { version: 'test', commit: 'test' } });

    indexerServer = await new Promise<Server>(resolve => { const listening = indexer.listen(0, '127.0.0.1', () => resolve(listening)); });
    indexerURL = `http://127.0.0.1:${(indexerServer.address() as AddressInfo).port}`;

    // The service's identity is on a chain, and its vaults are not.
    serviceWallet = new WalletJsonMemory();
    ({ keymaster: service } = await keymasterFor('memepool', REGISTRY, serviceWallet));
    await anchor();
    ({ keymaster: alice, did: aliceDid } = await keymasterFor('alice'));
    ({ keymaster: bob, did: bobDid } = await keymasterFor('bob'));
    app = serviceApp(service);
});

afterEach(async () => {
    await new Promise(resolve => indexerServer.close(resolve));
});

describe('a user\'s settings', () => {
    it('creates a user\'s settings vault the first time they ask for their feeds, and finds it again from another instance of the service', async () => {
        const agent = await signIn(alice);

        expect((await agent.get('/api/v1/feeds')).body).toStrictEqual({ feeds: [], current: null });

        const vault = (await service.getAlias(settingsAlias(aliceDid)))!;

        expect(vault).toMatch(/^did:cid:/);
        // The user is a member, and can read their settings with their own wallet.
        expect(JSON.parse((await alice.getVaultItem(vault, 'settings'))!.toString())).toMatchObject({ settings: 1, feeds: [] });
        expect(await bob.getVaultItem(vault, 'settings').catch(() => 'refused')).toBe('refused');

        const { did } = (await agent.post('/api/v1/feeds').send(feedOf([bobDid]))).body;

        // Another instance of the service, with the same wallet and node.
        const restarted = new Keymaster({ gatekeeper, wallet: serviceWallet, cipher: new CipherNode(), passphrase: 'memepool' });

        await restarted.loadWallet();
        const elsewhere = await signIn(alice, serviceApp(restarted));

        expect((await elsewhere.get('/api/v1/feeds')).body).toStrictEqual({ feeds: [entry(did, feedOf([bobDid]))], current: did });
        expect(await restarted.getAlias(settingsAlias(aliceDid))).toBe(vault);
    }, 120_000);

    it('names each user\'s settings vault by an alias the service\'s wallet accepts', async () => {
        expect(settingsAlias(aliceDid)).toMatch(/^settings-[A-Za-z0-9_-]{22}$/);
        expect(settingsAlias(bobDid)).not.toBe(settingsAlias(aliceDid));
    });

    it('creates every vault on hyperswarm when the service\'s identity is on another registry', async () => {
        const agent = await signIn(alice);
        const { did } = (await agent.post('/api/v1/feeds').send(feedOf([]))).body;
        const settings = (await service.getAlias(settingsAlias(aliceDid)))!;

        expect((await service.resolveDID('memepool')).didDocumentRegistration?.registry).toBe(REGISTRY);
        expect((await service.resolveDID(did)).didDocumentRegistration?.registry).toBe('hyperswarm');
        expect((await service.resolveDID(settings)).didDocumentRegistration?.registry).toBe('hyperswarm');
        expect(await gatekeeper.getQueue(REGISTRY)).toStrictEqual([]);
    }, 120_000);
});

describe('a user\'s feeds', () => {
    it('creates, reads, replaces and deletes a feed, and keeps the last one', async () => {
        const agent = await signIn(alice);
        const home = (await agent.post('/api/v1/feeds').send(feedOf([bobDid]))).body.did;
        const other = (await agent.post('/api/v1/feeds').send(feedOf([], { title: 'Quiet' }))).body.did;

        // The first feed is current until the user chooses another.
        expect((await agent.get('/api/v1/feeds')).body).toStrictEqual({
            feeds: [entry(home, feedOf([bobDid])), entry(other, feedOf([], { title: 'Quiet' }))],
            current: home,
        });
        expect((await agent.put('/api/v1/settings/current').send({ feed: other })).body).toBe(true);

        expect((await edit(agent, home, feedOf([], { title: 'Nobody' }))).body).toStrictEqual({ version: versionFor(feedOf([], { title: 'Nobody' })) });
        expect((await agent.get('/api/v1/feeds')).body.feeds[0]).toStrictEqual(entry(home, feedOf([], { title: 'Nobody' })));

        // Deleting the current feed makes the one left current.
        expect((await agent.delete(`/api/v1/feeds/${other}`)).body).toBe(true);
        expect((await agent.get('/api/v1/feeds')).body).toStrictEqual({ feeds: [entry(home, feedOf([], { title: 'Nobody' }))], current: home });
        expect((await service.resolveDID(other)).didDocumentMetadata?.deactivated).toBe(true);

        const last = await agent.delete(`/api/v1/feeds/${home}`);

        expect(last.status).toBe(409);
        expect(last.body).toStrictEqual({ error: 'the last feed cannot be deleted' });
        expect((await agent.get('/api/v1/feeds')).body.feeds).toHaveLength(1);
    }, 120_000);

    it('lists each feed by its title and version, without its document', async () => {
        const agent = await signIn(alice);
        const home = (await agent.post('/api/v1/feeds').send(feedOf([bobDid]))).body;
        const quiet = (await agent.post('/api/v1/feeds').send(feedOf([], { title: 'Quiet' }))).body;

        expect((await agent.get('/api/v1/feeds')).body).toStrictEqual({
            feeds: [{ did: home.did, title: 'Home', version: home.version }, { did: quiet.did, title: 'Quiet', version: quiet.version }],
            current: home.did,
        });
    }, 120_000);

    it('reads one feed with its version, which is the version a write from it is accepted from', async () => {
        const agent = await signIn(alice);
        const { did } = (await agent.post('/api/v1/feeds').send(feedOf([bobDid]))).body;
        const read = (await agent.get(`/api/v1/feeds/${did}`)).body;

        expect(read).toStrictEqual({ feed: feedOf([bobDid]), version: versionFor(feedOf([bobDid])), unavailable: [] });
        expect((await agent.put(`/api/v1/feeds/${did}`).send({ version: read.version, feed: feedOf([]) })).status).toBe(200);

        // Another user's feed, and a DID that is no feed, are refused alike.
        const other = await signIn(bob);

        await other.post('/api/v1/feeds').send(feedOf([]));
        for (const target of [did, bobDid]) {
            const answer = await other.get(`/api/v1/feeds/${target}`);

            expect([answer.status, answer.body]).toStrictEqual([404, { error: 'no feed of yours with that DID' }]);
        }
    }, 120_000);

    it('keeps the fields of a feed document it does not know across a write', async () => {
        const agent = await signIn(alice);
        const rated = feedOf([bobDid], { ratings: { at: 3, of: 5 }, includes: [] });
        const { did } = (await agent.post('/api/v1/feeds').send(rated)).body;

        expect((await agent.get(`/api/v1/feeds/${did}`)).body).toStrictEqual({ feed: rated, version: versionFor(rated), unavailable: [] });

        const changed = { ...rated, follows: [] };

        expect((await edit(agent, did, changed)).status).toBe(200);
        expect((await agent.get(`/api/v1/feeds/${did}`)).body).toStrictEqual({ feed: changed, version: versionFor(changed), unavailable: [] });
    }, 120_000);

    it('refuses a feed document of the wrong shape', async () => {
        const agent = await signIn(alice);

        for (const [doc, error] of [
            [feedOf([], { feed: 2 }), '`feed` is the version of the document, 1'],
            [feedOf([], { title: 'x'.repeat(301) }), '`title` is a string of at most 300 characters'],
            [feedOf(['alice']), '`follows` is a list of DIDs'],
            [feedOf([], { hides: undefined }), '`hides` is a list of DIDs'],
            [feedOf([], { labellers: [7] }), '`labellers` is a list of DIDs'],
            [feedOf([], { hideLabels: [''] }), '`hideLabels` is a list of non-empty strings'],
            [feedOf([], { includes: ['alice'] }), '`includes` is a list of DIDs'],
            [feedOf([], { includes: 'did:cid:bagaaierafeed' }), '`includes` is a list of DIDs'],
            [[feedOf([])], 'a feed is a JSON object'],
        ] as const) {
            const answer = await agent.post('/api/v1/feeds').send(doc as object);

            expect([answer.status, answer.body]).toStrictEqual([400, { error }]);
        }
        expect((await agent.get('/api/v1/feeds')).body.feeds).toStrictEqual([]);
    }, 120_000);

    it('takes a feed with several thousand follows', async () => {
        const agent = await granted(alice);
        const bobAgent = await granted(bob);
        const post = (await bobAgent.post('/api/v1/objects').send({ kind: 'post', text: 'Followed among thousands.' })).body.did;

        await anchor();

        const follows = [...Array.from({ length: 5000 }, (_, index) => `did:cid:bagaaiera${String(index).padStart(52, '0')}`), bobDid];
        const { did } = (await agent.post('/api/v1/feeds').send(feedOf(follows))).body;

        expect((await agent.get(`/api/v1/feeds/${did}`)).body.feed.follows).toHaveLength(5001);

        const served = await agent.get(`/api/v1/timeline?feed=${did}`);
        const direct = await fetch(`${indexerURL}/api/v1/timeline`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ authors: [aliceDid, ...follows], hideLabels: ['spam', 'nsfw'] }),
        });

        expect(served.status).toBe(200);
        expect(served.body.publications.map((each: { did: string }) => each.did)).toStrictEqual([post]);
        expect(served.body).toEqual(await direct.json());
    }, 120_000);

    it('refuses a feed document larger than FEED_LIMIT, and stores nothing of it', async () => {
        const agent = await signIn(alice);
        const follows = Array.from({ length: Math.ceil(FEED_LIMIT / 60) }, (_, index) => `did:cid:bagaaiera${String(index).padStart(52, '0')}`);
        const made = await agent.post('/api/v1/feeds').send(feedOf(follows));

        expect(made.status).toBe(413);
        expect(made.body.error).toMatch(/at most 1048576 bytes/);
        expect((await agent.get('/api/v1/feeds')).body.feeds).toStrictEqual([]);

        const { did } = (await agent.post('/api/v1/feeds').send(feedOf([]))).body;

        expect((await edit(agent, did, feedOf(follows))).status).toBe(413);
        expect((await agent.get(`/api/v1/feeds/${did}`)).body.feed).toStrictEqual(feedOf([]));
    }, 120_000);

    it('keeps at most FEEDS_LIMIT feeds for one user', async () => {
        const agent = await signIn(alice);

        for (let made = 0; made < FEEDS_LIMIT; made += 1) {
            expect((await agent.post('/api/v1/feeds').send(feedOf([], { title: `Feed ${made}` }))).status).toBe(200);
        }

        const refused = await agent.post('/api/v1/feeds').send(feedOf([], { title: 'One more' }));

        expect(refused.status).toBe(400);
        expect(refused.body.error).toMatch(/at most 100 feeds/);
        expect((await agent.get('/api/v1/feeds')).body.feeds).toHaveLength(FEEDS_LIMIT);

        // Deleting one makes room for another.
        const first = (await agent.get('/api/v1/feeds')).body.feeds[0].did;

        expect((await agent.delete(`/api/v1/feeds/${first}`)).body).toBe(true);
        expect((await agent.post('/api/v1/feeds').send(feedOf([], { title: 'One more' }))).status).toBe(200);
    }, 240_000);

    it('makes one user\'s concurrent writes one at a time, so that each takes effect', async () => {
        const [one, other] = [await signIn(alice), await signIn(alice)];
        const [first, second] = await Promise.all([
            one.post('/api/v1/feeds').send(feedOf([bobDid])),
            other.post('/api/v1/feeds').send(feedOf([], { title: 'Second' })),
        ]);

        expect((await one.get('/api/v1/feeds')).body.feeds.map((each: { did: string }) => each.did).sort())
            .toStrictEqual([first.body.did, second.body.did].sort());
        // One settings vault, made by whichever came first, which the other found.
        const vault = (await service.getAlias(settingsAlias(aliceDid)))!;

        expect(JSON.parse((await service.getVaultItem(vault, 'settings'))!.toString()).feeds).toHaveLength(2);

        await Promise.all([
            one.put(`/api/v1/feeds/${first.body.did}`).send({ version: first.body.version, feed: feedOf([], { title: 'Renamed' }) }),
            other.put('/api/v1/settings/current').send({ feed: second.body.did }),
        ]);
        expect((await one.get('/api/v1/feeds')).body).toStrictEqual({
            feeds: [entry(first.body.did, feedOf([], { title: 'Renamed' })), entry(second.body.did, feedOf([], { title: 'Second' }))],
            current: second.body.did,
        });
    }, 120_000);

    it('lets no user read, change or read through another user\'s feed, and does not say whether a DID is a feed', async () => {
        const agent = await signIn(alice);
        const { did } = (await agent.post('/api/v1/feeds').send(feedOf([bobDid]))).body;
        const other = await signIn(bob);
        const notYours = { error: 'no feed of yours with that DID' };
        const noFeed = { error: 'no feed of yours or published feed with that DID' };

        await other.post('/api/v1/feeds').send(feedOf([]));
        for (const target of [did, bobDid]) {
            for (const answer of [
                await other.put(`/api/v1/feeds/${target}`).send({ version: versionFor(feedOf([bobDid])), feed: feedOf([]) }),
                await other.delete(`/api/v1/feeds/${target}`),
                await other.put('/api/v1/settings/current').send({ feed: target }),
                await other.post(`/api/v1/feeds/${target}/publish`).send({ follows: [], hides: [], labellers: [], hideLabels: [] }),
                await other.delete(`/api/v1/feeds/${target}/publish`),
            ]) {
                expect([answer.status, answer.body]).toStrictEqual([404, notYours]);
            }
            // A read through a feed and a visitor's read say the same of
            // someone else's private feed as of a DID that is no feed.
            for (const answer of [
                await other.get(`/api/v1/timeline?feed=${target}`),
                await other.get(`/api/v1/threads/${bobDid}?feed=${target}`),
                await other.get(`/api/v1/published/${target}`),
                await request(app).get(`/api/v1/timeline?feed=${target}`),
                await request(app).get(`/api/v1/published/${target}`),
            ]) {
                expect([answer.status, answer.body]).toStrictEqual([404, noFeed]);
            }
        }
        expect((await other.get('/api/v1/feeds')).body.feeds.map((each: { did: string }) => each.did)).not.toContain(did);
        expect((await agent.get('/api/v1/feeds')).body.feeds).toStrictEqual([entry(did, feedOf([bobDid]))]);
    }, 120_000);

    it('refuses every write to feeds and settings from an author on the site\'s block lists, and creates no vault for them', async () => {
        const agent = await signIn(alice);

        blockedDids.add(aliceDid);
        for (const answer of [
            await agent.post('/api/v1/feeds').send(feedOf([])),
            await agent.put(`/api/v1/feeds/${bobDid}`).send({ version: 'any', feed: feedOf([]) }),
            await agent.delete(`/api/v1/feeds/${bobDid}`),
            await agent.put('/api/v1/settings/current').send({ feed: bobDid }),
            await agent.post('/api/v1/settings/seen').send({ timeline: { seen: [] } }),
            await agent.put('/api/v1/settings/preferences').send({ theme: 'dark' }),
            await agent.put(`/api/v1/settings/saved/${bobDid}`),
        ]) {
            expect([answer.status, answer.body]).toStrictEqual([403, { error: 'this site does not publish for you' }]);
        }
        expect((await agent.get('/api/v1/feeds')).body).toStrictEqual({ feeds: [], current: null });
        expect(await service.getAlias(settingsAlias(aliceDid))).toBeNull();
    }, 120_000);
});

describe('the version of a feed', () => {
    it('replaces a feed written from its current version, and gives the new version', async () => {
        const agent = await signIn(alice);
        const created = (await agent.post('/api/v1/feeds').send(feedOf([bobDid]))).body;

        expect(created).toStrictEqual({ did: expect.any(String), version: versionFor(feedOf([bobDid])) });

        const renamed = feedOf([bobDid], { title: 'Renamed' });
        const answer = await agent.put(`/api/v1/feeds/${created.did}`).send({ version: created.version, feed: renamed });

        expect([answer.status, answer.body]).toStrictEqual([200, { version: versionFor(renamed) }]);
        expect((await agent.get('/api/v1/feeds')).body.feeds).toStrictEqual([entry(created.did, renamed)]);
    }, 120_000);

    it('refuses a feed written from a version that is no longer stored, answers with the feed as it is, and changes nothing', async () => {
        const agent = await signIn(alice);
        const created = (await agent.post('/api/v1/feeds').send(feedOf([]))).body;
        const followed = feedOf([bobDid]);

        await agent.put(`/api/v1/feeds/${created.did}`).send({ version: created.version, feed: followed });

        // A second browser still holding the first version changes a labeller.
        const stale = await agent.put(`/api/v1/feeds/${created.did}`).send({ version: created.version, feed: feedOf([], { labellers: [bobDid] }) });

        expect([stale.status, stale.body]).toStrictEqual([409, { error: 'the feed has changed since that version', feed: followed, version: versionFor(followed) }]);
        expect((await agent.get('/api/v1/feeds')).body.feeds).toStrictEqual([entry(created.did, followed)]);
    }, 120_000);

    it('takes exactly one of two writes made at once from the same version', async () => {
        const [one, other] = [await signIn(alice), await signIn(alice)];
        const created = (await one.post('/api/v1/feeds').send(feedOf([]))).body;
        const [first, second] = await Promise.all([
            one.put(`/api/v1/feeds/${created.did}`).send({ version: created.version, feed: feedOf([bobDid]) }),
            other.put(`/api/v1/feeds/${created.did}`).send({ version: created.version, feed: feedOf([], { labellers: [bobDid] }) }),
        ]);

        expect([first.status, second.status].sort()).toStrictEqual([200, 409]);

        const kept = first.status === 200 ? feedOf([bobDid]) : feedOf([], { labellers: [bobDid] });

        expect((first.status === 409 ? first : second).body).toMatchObject({ feed: kept, version: versionFor(kept) });
        expect((await one.get('/api/v1/feeds')).body.feeds).toStrictEqual([entry(created.did, kept)]);
    }, 120_000);

    it('refuses a write that does not say which version it was made from', async () => {
        const agent = await signIn(alice);
        const { did } = (await agent.post('/api/v1/feeds').send(feedOf([]))).body;

        for (const sent of [feedOf([bobDid]), { feed: feedOf([bobDid]) }, { version: '', feed: feedOf([bobDid]) }]) {
            expect((await agent.put(`/api/v1/feeds/${did}`).send(sent)).status).toBe(400);
        }
        expect((await agent.put(`/api/v1/feeds/${did}`).send({ version: versionFor(feedOf([])), feed: feedOf(['alice']) })).status).toBe(400);
        expect((await agent.get('/api/v1/feeds')).body.feeds).toStrictEqual([entry(did, feedOf([]))]);
    }, 120_000);
});

describe('the cache of feeds', () => {
    it('drops the oldest entries once their bytes pass the budget, and keeps no entry larger than its limit', () => {
        const cache = new FeedCache(100, 60);

        cache.set('a', 'first', 40);
        cache.set('b', 'second', 40);
        expect(cache.bytes).toBe(80);
        cache.set('c', 'third', 40);
        expect([cache.has('a'), cache.has('b'), cache.has('c'), cache.bytes]).toStrictEqual([false, true, true, 80]);
        cache.set('d', 'too large', 61);
        expect([cache.has('d'), cache.has('b'), cache.has('c'), cache.bytes]).toStrictEqual([false, true, true, 80]);
        // Replacing an entry with one too large to keep drops it.
        cache.set('b', 'too large', 61);
        expect([cache.has('b'), cache.bytes]).toStrictEqual([false, 40]);
        cache.delete('c');
        expect(cache.bytes).toBe(0);
    });

    it('serves a feed too large to keep in memory from its vault each time, and keeps the smaller ones', async () => {
        const reads: string[] = [];
        const cached = createMemepoolApp({
            grantsKept: 0,
            client: new MemeplexClient({ keymaster: service, gatekeeper, identity: 'memepool' }),
            keymaster: service,
            name: 'Memepool',
            version: { version: 'test', commit: 'test' },
            registries: [REGISTRY],
            feeds: {
                keymaster: vaultsWith({
                    getVaultItem: (vault, name) => {
                        reads.push(`${name} ${vault}`);
                        return service.getVaultItem(vault, name);
                    },
                }),
                cache: new FeedCache(1_000_000, 2_000),
            },
        });
        const agent = await signIn(alice, cached);
        const large = feedOf(Array.from({ length: 100 }, (_, index) => `did:cid:bagaaiera${String(index).padStart(52, '0')}`));
        const small = (await agent.post('/api/v1/feeds').send(feedOf([bobDid]))).body.did;
        const big = (await agent.post('/api/v1/feeds').send(large)).body.did;

        expect(JSON.stringify(large).length).toBeGreaterThan(2_000);
        for (let read = 0; read < 3; read += 1) {
            expect((await agent.get('/api/v1/feeds')).body.feeds).toStrictEqual([entry(small, feedOf([bobDid])), entry(big, large)]);
        }
        expect(reads.filter(each => each === `feed ${small}`)).toHaveLength(1);
        expect(reads.filter(each => each === `feed ${big}`)).toHaveLength(3);
    }, 120_000);
});

describe('a vault write that fails', () => {
    it('fails a request whose vault write the node did not accept, and keeps showing what is stored', async () => {
        let refuse = false;
        const failing = serviceApp(service, vaultsWith({
            addVaultItem: async (vault, name, buffer) => (refuse ? false : service.addVaultItem(vault, name, buffer)),
        }));
        const agent = await signIn(alice, failing);
        const home = (await agent.post('/api/v1/feeds').send(feedOf([bobDid]))).body.did;
        const other = (await agent.post('/api/v1/feeds').send(feedOf([], { title: 'Quiet' }))).body.did;
        const before = (await agent.get('/api/v1/feeds')).body;

        refuse = true;
        for (const answer of [
            await agent.post('/api/v1/feeds').send(feedOf([])),
            await agent.put(`/api/v1/feeds/${home}`).send({ version: versionFor(feedOf([bobDid])), feed: feedOf([], { title: 'Nobody' }) }),
            await agent.put('/api/v1/settings/current').send({ feed: other }),
            await agent.delete(`/api/v1/feeds/${other}`),
            await agent.post('/api/v1/settings/seen').send({ timeline: { seen: [[bobDid, '2026-11-02T00:00:00.000Z']] } }),
        ]) {
            expect([answer.status, answer.body]).toStrictEqual([502, { error: 'the node did not answer' }]);
        }

        // Neither this instance nor another one with the same wallet shows any of those changes.
        expect((await agent.get('/api/v1/feeds')).body).toStrictEqual(before);
        expect((await agent.get('/api/v1/settings/seen')).body).toStrictEqual({ notifications: { seen: [] }, timeline: { seen: [] } });
        expect((await service.resolveDID(other)).didDocumentMetadata?.deactivated).toBeFalsy();
        expect((await (await signIn(alice, serviceApp(service))).get('/api/v1/feeds')).body).toStrictEqual(before);
    }, 120_000);

    it('fails creating a settings vault whose member or alias the node did not accept, and names no vault', async () => {
        for (const changed of [{ addVaultMember: async () => false }, { addAlias: async () => false }]) {
            const agent = await signIn(alice, serviceApp(service, vaultsWith(changed)));

            expect((await agent.get('/api/v1/feeds')).status).toBe(502);
            expect(await service.getAlias(settingsAlias(aliceDid))).toBeNull();
        }
    }, 120_000);

    it('reads the stored document after a feed write that failed once the node had taken it', async () => {
        let lose = false;
        const losing = serviceApp(service, vaultsWith({
            addVaultItem: async (vault, name, buffer) => {
                const done = await service.addVaultItem(vault, name, buffer);

                if (lose) {
                    throw new Error('the response was lost');
                }
                return done;
            },
        }));
        const agent = await signIn(alice, losing);
        const { did } = (await agent.post('/api/v1/feeds').send(feedOf([bobDid]))).body;

        expect((await agent.get('/api/v1/feeds')).body.feeds).toStrictEqual([entry(did, feedOf([bobDid]))]);

        lose = true;
        expect((await agent.put(`/api/v1/feeds/${did}`).send({ version: versionFor(feedOf([bobDid])), feed: feedOf([], { title: 'Nobody' }) })).status).toBe(502);
        expect((await agent.get('/api/v1/feeds')).body.feeds).toStrictEqual([entry(did, feedOf([], { title: 'Nobody' }))]);
    }, 120_000);

    it('lists a feed whose document cannot be read with none, and the user\'s other feeds as they are', async () => {
        const agent = await signIn(alice);
        const home = (await agent.post('/api/v1/feeds').send(feedOf([bobDid]))).body.did;
        const broken = (await agent.post('/api/v1/feeds').send(feedOf([], { title: 'Broken' }))).body.did;
        const elsewhere = await signIn(alice, serviceApp(service, vaultsWith({
            getVaultItem: async (vault, name) => {
                if (vault === broken) {
                    throw new Error('the content cannot be fetched');
                }
                return service.getVaultItem(vault, name);
            },
        })));

        expect((await elsewhere.get('/api/v1/feeds')).body).toStrictEqual({
            feeds: [entry(home, feedOf([bobDid])), { did: broken, title: null, version: null }],
            current: home,
        });
        expect((await elsewhere.get(`/api/v1/feeds/${broken}`)).status).toBe(502);
        expect((await elsewhere.get(`/api/v1/feeds/${home}`)).body).toStrictEqual({ feed: feedOf([bobDid]), version: versionFor(feedOf([bobDid])), unavailable: [] });
    }, 120_000);
});

describe('reading through a feed', () => {
    it('gives the same answer as the indexer asked directly with the feed\'s lists, with a hidden author left out and a hiding label marked', async () => {
        const [aliceAgent, bobAgent] = [await granted(alice), await granted(bob)];
        const { keymaster: carol, did: carolDid } = await keymasterFor('carol');
        const carolAgent = await granted(carol);
        const post = (await aliceAgent.post('/api/v1/objects').send({ kind: 'post', text: 'A post to respond to.' })).body.did;

        await anchor();
        const about = { target: post, targetVersion: (await new IndexerClient(indexerURL).publication(post))!.versions[0].opid };
        const bobPost = (await bobAgent.post('/api/v1/objects').send({ kind: 'post', text: 'Bob, followed.' })).body.did;
        const carolPost = (await carolAgent.post('/api/v1/objects').send({ kind: 'post', text: 'Carol, followed and hidden.' })).body.did;
        const bobReply = (await bobAgent.post('/api/v1/objects').send({ kind: 'reply', ...about, text: 'From Bob.' })).body.did;
        const carolReply = (await carolAgent.post('/api/v1/objects').send({ kind: 'reply', ...about, text: 'From Carol.' })).body.did;

        await bobAgent.post('/api/v1/objects').send({ kind: 'post', ...about });
        await carolAgent.post('/api/v1/objects').send({ kind: 'post', ...about });
        await bobAgent.post('/api/v1/objects').send({ kind: 'tag', ...about, tag: 'spam' });
        await carolAgent.post('/api/v1/objects').send({ kind: 'tag', ...about, tag: '❤️' });
        const translation = (await bobAgent.post('/api/v1/objects').send({
            kind: 'post', text: 'Une traduction.', relations: [{ relation: 'translation-of', target: post, targetVersion: about.targetVersion }],
        })).body.did;
        const correction = (await carolAgent.post('/api/v1/objects').send({
            kind: 'post', text: 'A correction.', relations: [{ relation: 'corrects', target: post, targetVersion: about.targetVersion }],
        })).body.did;
        await anchor();

        const lists = { hides: [carolDid], labellers: [bobDid], hideLabels: ['spam'] };
        const { did: feed } = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bobDid, carolDid], lists))).body;
        const query = (more: [string, string][] = []) => new URLSearchParams([
            ...more, ['hides', lists.hides.join(',')], ['labellers', lists.labellers.join(',')], ['hideLabels', lists.hideLabels.join(',')],
        ]);
        const compare = async (path: string, service: [string, string][], indexer: [string, string][] = service) => {
            const served = await aliceAgent.get(`/api/v1${path}?${new URLSearchParams([...service, ['feed', feed]])}`);
            const direct = await fetch(`${indexerURL}/api/v1${path}?${query(indexer)}`);

            // A body read by fetch is made in another realm, so it is compared by value.
            expect([path, served.status, served.body]).toEqual([path, direct.status, await direct.json()]);

            return served;
        };

        // The user's own posts are in the timeline with those of the authors they follow.
        const timeline = await compare('/timeline', [], [['author', aliceDid], ['author', bobDid], ['author', carolDid]]);

        expect(timeline.body.publications.map((each: { did: string }) => each.did)).toEqual(expect.arrayContaining([post, bobPost, bobReply]));
        expect(timeline.body.publications.map((each: { did: string }) => each.did)).not.toEqual(expect.arrayContaining([carolPost]));
        await compare('/timeline', [['kind', 'post'], ['titled', 'false'], ['limit', '2'], ['offset', '1']],
            [['author', aliceDid], ['author', bobDid], ['author', carolDid], ['kind', 'post'], ['titled', 'false'], ['limit', '2'], ['offset', '1']]);

        // With `author`, one author's publications, through the feed's lists.
        const bobs = await compare('/timeline', [['author', bobDid], ['kind', 'post']]);

        expect(bobs.body.publications.map((each: { did: string }) => each.did)).toEqual(expect.arrayContaining([bobPost]));
        expect(bobs.body.publications.map((each: { memeplex: { author: string } }) => each.memeplex.author)).toStrictEqual(bobs.body.publications.map(() => bobDid));
        expect((await compare('/timeline', [['author', carolDid]])).body.publications).toStrictEqual([]);

        const publication = await compare(`/publications/${post}`, []);

        expect(publication.body.labels).toStrictEqual([{ tag: 'spam', author: bobDid, hides: true }]);
        await compare(`/publications/${post}`, [['versionId', about.targetVersion!]]);
        expect((await compare(`/publications/${post}`, [['versionId', 'bagaaieranosuchversion']])).body.reason).toBe('no-revision');
        expect((await compare(`/publications/${carolReply}`, [])).body.reason).toBe('no-publication');
        // `in` is passed on, and the indexer's refusal of one that is not a DID with it.
        await compare(`/publications/${post}`, [['in', post]]);
        expect((await compare(`/publications/${post}`, [['in', 'not-a-did']])).status).toBe(400);
        expect((await aliceAgent.get(`/api/v1/publications/${post}?in=${post}&in=${post}&feed=${feed}`)).status).toBe(400);

        const thread = await compare(`/threads/${post}`, []);

        expect(thread.body.map((each: { publication: { did: string } }) => each.publication.did)).toStrictEqual([bobReply]);
        expect((await compare('/activity', [], [['author', aliceDid]])).body.total).toBeGreaterThan(0);
        await compare('/activity', [['author', bobDid], ['kind', 'reply']], [['author', bobDid], ['kind', 'reply']]);

        // Boosts and tags take only the hidden authors.
        const boosts = await aliceAgent.get(`/api/v1/boosts/${post}?feed=${feed}`);
        const tags = await aliceAgent.get(`/api/v1/tags/${post}?feed=${feed}`);

        expect(boosts.body).toEqual(await (await fetch(`${indexerURL}/api/v1/boosts/${post}?hides=${carolDid}`)).json());
        expect(boosts.body.map((each: { memeplex: { author: string } }) => each.memeplex.author)).toStrictEqual([bobDid]);
        expect(tags.body).toEqual(await (await fetch(`${indexerURL}/api/v1/tags/${post}?hides=${carolDid}`)).json());
        expect(tags.body.map((each: { tag: string }) => each.tag)).toStrictEqual(['spam']);

        // What was made of a page of objects, in one read, takes the hidden authors too.
        const responses = await aliceAgent.get(`/api/v1/responses?did=${post}&did=${bobPost}&feed=${feed}`);

        expect(responses.body).toEqual(await (await fetch(`${indexerURL}/api/v1/responses?did=${post}&did=${bobPost}&hides=${carolDid}`)).json());
        expect(responses.body[post]).toEqual({ boosts: boosts.body, tags: tags.body, replies: 1 });
        expect((await aliceAgent.get(`/api/v1/responses?feed=${feed}`)).status).toBe(400);
        expect((await aliceAgent.get(`/api/v1/responses?did=someone&feed=${feed}`)).status).toBe(400);

        // Several objects at versions, in one read under the feed's lists: each entry is what the read of one gives.
        const asked: [string, string][] = [[post, about.targetVersion!], [carolReply, about.targetVersion!], [post, 'bagaaieranosuchversion'], [bobPost, about.targetVersion!]];
        const revisions = await aliceAgent.get(`/api/v1/revisions?${new URLSearchParams([...asked.flatMap(([did, version]) => [['did', did], ['versionId', version]]), ['feed', feed]])}`);

        expect(revisions.status).toBe(200);
        expect(revisions.body).toStrictEqual(await Promise.all(asked.map(async ([did, versionId]) => {
            const single = await aliceAgent.get(`/api/v1/publications/${did}?${new URLSearchParams({ versionId, feed })}`);

            return { did, versionId, status: single.status, body: single.body };
        })));
        // Carol is hidden by the feed, so her reply is not given.
        expect(revisions.body[1]).toMatchObject({ status: 404, body: { reason: 'no-publication' } });
        expect(revisions.body[2]).toMatchObject({ status: 404, body: { reason: 'no-revision' } });
        expect((await aliceAgent.get(`/api/v1/revisions?did=${post}&feed=${feed}`)).status).toBe(400);
        expect((await aliceAgent.get(`/api/v1/revisions?feed=${feed}`)).status).toBe(400);
        // The indexer's limit is passed on.
        const many = Array.from({ length: 51 }, (_, at) => [['did', `did:cid:x${at}`], ['versionId', about.targetVersion!]]).flat() as [string, string][];
        expect((await aliceAgent.get(`/api/v1/revisions?${new URLSearchParams([...many, ['feed', feed]])}`)).status).toBe(400);

        // What states a relation to a publication takes the feed's lists, and a hidden author's statement is left out.
        const related = await compare(`/relations/${post}`, []);

        expect(related.body).toEqual({ total: 1, publications: [expect.objectContaining({ did: translation, stated: [{ relation: 'translation-of', targetVersion: about.targetVersion }] })] });
        expect(related.body.publications.map((each: { did: string }) => each.did)).not.toContain(correction);
        await compare(`/relations/${post}`, [['relation', 'translation-of'], ['limit', '1'], ['offset', '0']]);
        expect((await compare(`/relations/${post}`, [['relation', 'corrects']])).body).toStrictEqual({ total: 0, publications: [] });

        // The indexer's refusal of a read is passed on as it is.
        await compare('/timeline', [['kind', 'tag']], [['author', aliceDid], ['author', bobDid], ['author', carolDid], ['kind', 'tag']]);
        expect((await compare(`/relations/${post}`, [['relation', 'replaces']])).status).toBe(400);
        expect((await aliceAgent.get(`/api/v1/relations/${post}?feed=${feed}&relation=uses&relation=corrects`)).status).toBe(400);
    }, 180_000);

    it('passes on an author\'s pinned publications, under the feed\'s lists', async () => {
        const aliceAgent = await granted(alice);
        const { keymaster: carol, did: carolDid } = await keymasterFor('carol');
        const carolAgent = await granted(carol);
        const indexer = new IndexerClient(indexerURL);
        const pinning = async (agent: typeof aliceAgent, text: string) => {
            const did = (await agent.post('/api/v1/objects').send({ kind: 'post', text })).body.did;

            await anchor();
            await agent.post('/api/v1/objects').send({ kind: 'tag', target: did, targetVersion: (await indexer.publication(did))!.versions[0].opid, tag: 'pinned' });
            return did;
        };
        const alicePinned = await pinning(aliceAgent, 'Read this first.');
        const carolPinned = await pinning(carolAgent, 'Carol\'s introduction.');

        await anchor();

        const { did: feed } = (await aliceAgent.post('/api/v1/feeds').send(feedOf([carolDid], { hides: [carolDid], labellers: [], hideLabels: [] }))).body;
        const compare = async (service: [string, string][], indexer: [string, string][] = service) => {
            const served = await aliceAgent.get(`/api/v1/pinned?${new URLSearchParams([...service, ['feed', feed]])}`);
            const direct = await fetch(`${indexerURL}/api/v1/pinned?${new URLSearchParams([...indexer, ['hides', carolDid]])}`);

            expect([served.status, served.body]).toEqual([direct.status, await direct.json()]);
            return served;
        };

        expect((await compare([['author', aliceDid]])).body.publications.map((each: { did: string }) => each.did)).toStrictEqual([alicePinned]);
        expect((await compare([['author', aliceDid], ['limit', '1'], ['offset', '1']])).body.publications).toStrictEqual([]);
        // Carol is hidden in the feed, and her pin is left out; read directly, it is there.
        expect((await compare([['author', carolDid]])).body.publications).toStrictEqual([]);
        expect((await indexer.pinned(carolDid)).publications.map(each => each.did)).toStrictEqual([carolPinned]);
        expect((await aliceAgent.get(`/api/v1/pinned?feed=${feed}`)).status).toBe(400);
        expect((await aliceAgent.get(`/api/v1/pinned?author=someone&feed=${feed}`)).status).toBe(400);
    }, 180_000);

    it('passes on a collection\'s contents and the collections a publication is published in, under the feed\'s lists', async () => {
        const [aliceAgent, bobAgent] = [await granted(alice), await granted(bob)];
        const { keymaster: carol, did: carolDid } = await keymasterFor('carol');
        const carolAgent = await granted(carol);
        const chapter = (await bobAgent.post('/api/v1/objects').send({ kind: 'post', title: 'Chapter one', text: 'It begins.' })).body.did;
        const next = (await bobAgent.post('/api/v1/objects').send({ kind: 'post', title: 'Chapter two', text: 'It goes on.' })).body.did;
        const guest = (await carolAgent.post('/api/v1/objects').send({ kind: 'post', title: 'A guest chapter', text: 'By Carol.' })).body.did;
        const book = await bobAgent.post('/api/v1/collections').send({ title: 'Bob\'s book', entries: [{ title: 'Part one', entries: [{ did: chapter }, { did: guest }, { did: next }] }] });

        expect(book.status).toBe(200);
        // Each member states that it is part of the book, which is what makes it published there.
        const partOf = { relations: [{ relation: 'part-of', target: book.body.did, targetVersion: book.body.version }] };

        await bobAgent.put(`/api/v1/objects/${chapter}`).send({ kind: 'post', title: 'Chapter one', text: 'It begins.', ...partOf });
        await bobAgent.put(`/api/v1/objects/${next}`).send({ kind: 'post', title: 'Chapter two', text: 'It goes on.', ...partOf });
        await carolAgent.put(`/api/v1/objects/${guest}`).send({ kind: 'post', title: 'A guest chapter', text: 'By Carol.', ...partOf });
        await anchor();
        // The indexer reads the book's document in the background; here it is handed over at once.
        for (const cid of [...index.wantedDocuments()]) {
            index.setDocument(cid, await gatekeeper.getText(cid) ?? undefined);
        }

        const { did: open } = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bobDid]))).body;
        const { did: hiding } = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bobDid], { hides: [carolDid] }))).body;
        const read = async (feed: string, did: string) => {
            const served = await aliceAgent.get(`/api/v1/publications/${did}?feed=${feed}`);
            const query = feed === hiding ? `?hides=${carolDid}` : '';
            const direct = await (await fetch(`${indexerURL}/api/v1/publications/${did}${query}`)).json();

            expect(served.body).toEqual(direct);

            return served.body;
        };
        const members = (contents: { entries: { did: string; confirmed?: true }[] }[]) => contents[0].entries.map(each => [each.did, each.confirmed ?? false]);

        expect(members((await read(open, book.body.did)).contents)).toStrictEqual([[chapter, true], [guest, true], [next, true]]);
        expect((await read(open, guest)).publishedIn).toStrictEqual([{ did: book.body.did, title: 'Bob\'s book', previous: chapter, next }]);
        // Through a feed that hides Carol, her chapter is left out of the contents and of the reading order.
        expect(members((await read(hiding, book.body.did)).contents)).toStrictEqual([[chapter, true], [next, true]]);
        expect((await read(hiding, chapter)).publishedIn).toStrictEqual([{ did: book.body.did, title: 'Bob\'s book', next }]);
    }, 180_000);

    it('reads through a feed that was changed, as it is after the change', async () => {
        const [aliceAgent, bobAgent] = [await granted(alice), await granted(bob)];
        const bobPost = (await bobAgent.post('/api/v1/objects').send({ kind: 'post', text: 'From Bob.' })).body.did;

        await anchor();

        const { did: feed } = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bobDid]))).body;
        const dids = async () => (await aliceAgent.get(`/api/v1/timeline?feed=${feed}`)).body.publications.map((each: { did: string }) => each.did);

        expect(await dids()).toStrictEqual([bobPost]);
        await edit(aliceAgent, feed, feedOf([bobDid], { hides: [bobDid] }));
        expect(await dids()).toStrictEqual([]);
    }, 120_000);

    it('asks for a feed by name, and with paging it can read', async () => {
        const agent = await signIn(alice);
        const { did: feed } = (await agent.post('/api/v1/feeds').send(feedOf([]))).body;

        expect((await agent.get('/api/v1/timeline')).status).toBe(400);
        expect((await agent.get(`/api/v1/timeline?feed=${feed}&limit=many`)).status).toBe(400);
        expect((await agent.get(`/api/v1/timeline?feed=${feed}&titled=maybe`)).status).toBe(400);
        expect((await agent.get(`/api/v1/timeline?feed=${feed}&author=alice`)).status).toBe(400);
        expect((await agent.get(`/api/v1/activity?feed=${feed}&author=alice`)).status).toBe(400);
        expect((await agent.get(`/api/v1/timeline?feed=${feed}`)).body).toStrictEqual({ total: 0, publications: [] });
    }, 120_000);
});

describe('finding publications and authors through a feed', () => {
    const NO_LISTS = { follows: [], hides: [], labellers: [], hideLabels: [] };

    it('gives the same answers as the indexer asked directly with the feed\'s lists, and passes on its refusals', async () => {
        const [aliceAgent, bobAgent] = [await granted(alice), await granted(bob)];
        const { keymaster: carol, did: carolDid } = await keymasterFor('carol');
        const carolAgent = await granted(carol);

        await bob.mergeData(bobDid, { name: 'Bob Anchor' });
        await carol.mergeData(carolDid, { name: 'Carol Anchor' });
        const bobPost = (await bobAgent.post('/api/v1/objects').send({ kind: 'post', text: 'Anchoring, by Bob.', tags: ['archon'] })).body.did;
        const carolPost = (await carolAgent.post('/api/v1/objects').send({ kind: 'post', text: 'Anchoring, by Carol.', tags: ['archon'] })).body.did;

        await anchor();
        await aliceAgent.post('/api/v1/objects').send({ kind: 'tag', target: bobPost, targetVersion: await versionIdOf(bobPost), tag: 'spam' });
        await anchor();

        const lists = { hides: [carolDid], labellers: [aliceDid], hideLabels: ['spam'] };
        const { did: feed } = (await aliceAgent.post('/api/v1/feeds').send(feedOf([], lists))).body;
        const compare = async (path: string, params: [string, string][], direct: [string, string][]) => {
            const served = await aliceAgent.get(`/api/v1${path}?${new URLSearchParams([...params, ['feed', feed]])}`);
            const asked = await fetch(`${indexerURL}/api/v1${path}?${new URLSearchParams(direct)}`);

            // A body read by fetch is made in another realm, so it is compared by value.
            expect([path, served.status, served.body]).toEqual([path, asked.status, await asked.json()]);

            return served;
        };
        const withLists: [string, string][] = [['hides', carolDid], ['labellers', aliceDid], ['hideLabels', 'spam']];

        const search = await compare('/search', [['q', 'anchoring']], [['q', 'anchoring'], ...withLists]);

        expect(search.body.publications.map((each: { did: string }) => each.did)).toStrictEqual([bobPost]);
        expect(search.body.publications[0].labels).toStrictEqual([{ tag: 'spam', author: aliceDid, hides: true }]);
        await compare('/search', [['q', 'anchoring'], ['kind', 'post'], ['titled', 'false'], ['limit', '1'], ['offset', '0']],
            [['q', 'anchoring'], ['kind', 'post'], ['titled', 'false'], ['limit', '1'], ['offset', '0'], ...withLists]);
        expect((await compare('/tagged', [['tag', 'archon']], [['tag', 'archon'], ...withLists])).body.total).toBe(1);
        // A label from the feed's labeller lists the publication it is on.
        expect((await compare('/tagged', [['tag', 'spam']], [['tag', 'spam'], ...withLists])).body.publications.map((each: { did: string }) => each.did)).toStrictEqual([bobPost]);
        expect((await compare('/recent', [], withLists)).body.publications.map((each: { did: string }) => each.did)).toStrictEqual([bobPost]);
        // Authors take only the hidden authors.
        const authors = await compare('/authors', [['q', 'anchor']], [['q', 'anchor'], ['hides', carolDid]]);

        expect(authors.body.authors.map((each: { did: string; name: string }) => [each.did, each.name])).toStrictEqual([[bobDid, 'Bob Anchor']]);

        // The indexer's refusals are passed on as they are.
        await compare('/search', [['q', '']], [['q', ''], ...withLists]);
        await compare('/tagged', [['tag', 'x'.repeat(65)]], [['tag', 'x'.repeat(65)], ...withLists]);
        await compare('/recent', [['kind', 'reply']], [['kind', 'reply'], ...withLists]);
        // A query or tag that is missing is refused before the indexer is asked.
        for (const path of ['/search', '/tagged', '/authors']) {
            expect([path, (await aliceAgent.get(`/api/v1${path}?feed=${feed}`)).status]).toStrictEqual([path, 400]);
        }
        expect((await aliceAgent.get(`/api/v1/recent?feed=${feed}&titled=maybe`)).status).toBe(400);
        expect((await aliceAgent.get(`/api/v1/recent?feed=${feed}&limit=many`)).status).toBe(400);
        expect(carolPost).toBeDefined();
    }, 240_000);

    it('lets a visitor find through a published feed, and answers 404 for any other DID', async () => {
        const aliceAgent = await granted(alice);
        const bobAgent = await granted(bob);
        const bobPost = (await bobAgent.post('/api/v1/objects').send({ kind: 'post', text: 'Anchoring, by Bob.' })).body.did;

        await anchor();

        const home = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bobDid]))).body.did;
        const first = await aliceAgent.post(`/api/v1/feeds/${home}/publish`).send(NO_LISTS);
        const object = (first.status === 409
            ? await aliceAgent.post(`/api/v1/feeds/${home}/publish`).send({ follows: first.body.follows, hides: first.body.hides, labellers: first.body.labellers, hideLabels: first.body.hideLabels })
            : first).body.did;

        await anchor();

        const visitor = request(app);

        for (const path of [`/search?q=anchoring&feed=${object}`, `/tagged?tag=archon&feed=${object}`, `/recent?feed=${object}`, `/authors?q=bob&feed=${object}`]) {
            expect([path, (await visitor.get(`/api/v1${path}`)).status]).toStrictEqual([path, 200]);
        }
        expect((await visitor.get(`/api/v1/search?q=anchoring&feed=${object}`)).body.publications.map((each: { did: string }) => each.did)).toStrictEqual([bobPost]);
        // Alice's own feed is private: a visitor and another user get the same 404 as for a DID that is no feed.
        for (const reader of [visitor, bobAgent]) {
            for (const feed of [home, bobPost]) {
                const answer = await reader.get(`/api/v1/recent?feed=${feed}`);

                expect([feed, answer.status, answer.body]).toStrictEqual([feed, 404, { error: 'no feed of yours or published feed with that DID' }]);
            }
        }
        expect((await visitor.get('/api/v1/recent')).status).toBe(400);
        expect((await visitor.get('/api/v1/recent?feed=nothing')).status).toBe(400);
        // Alice reads through her own feed.
        expect((await aliceAgent.get(`/api/v1/recent?feed=${home}`)).status).toBe(200);
    }, 240_000);
});

describe('feeds that include other feeds', () => {
    const dids = (body: { publications: { did: string }[] }) => body.publications.map(each => each.did).sort();
    const timeline = async (agent: ReturnType<typeof request.agent>, feed: string) => {
        const answer = await agent.get(`/api/v1/timeline?feed=${feed}`);

        expect(answer.status).toBe(200);

        return dids(answer.body);
    };

    it('reads through the union of each list of a feed and the feeds it includes, transitively', async () => {
        const aliceAgent = await granted(alice);
        const [bob, carol, dave, erin] = [await author('bob'), await author('carol'), await author('dave'), await author('erin')];

        await anchor();
        await bob.agent.post('/api/v1/objects').send({ kind: 'tag', target: carol.post, targetVersion: await versionIdOf(carol.post), tag: 'spam' });
        await carol.agent.post('/api/v1/objects').send({ kind: 'tag', target: bob.post, targetVersion: await versionIdOf(bob.post), tag: 'nsfw' });
        await anchor();

        // Erin is followed by the feed and hidden by the feed it includes two steps down.
        const third = (await aliceAgent.post('/api/v1/feeds').send(feedOf([], { title: 'Third', hides: [erin.did] }))).body.did;
        const second = (await aliceAgent.post('/api/v1/feeds').send(feedOf([carol.did, dave.did], {
            title: 'Second', labellers: [carol.did], hideLabels: ['nsfw'], includes: [third],
        }))).body.did;
        const first = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bob.did, erin.did], {
            title: 'First', labellers: [bob.did], hideLabels: ['spam'], includes: [second],
        }))).body.did;
        const lists = {
            authors: [aliceDid, bob.did, erin.did, carol.did, dave.did],
            hides: [erin.did],
            labellers: [bob.did, carol.did],
            hideLabels: ['spam', 'nsfw'],
        };
        const direct = async (path: string) => (await fetch(`${indexerURL}/api/v1${path}`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(lists),
        })).json();

        const served = await aliceAgent.get(`/api/v1/timeline?feed=${first}`);

        expect(served.body).toEqual(await direct('/timeline'));
        expect(dids(served.body)).toStrictEqual([bob.post, carol.post, dave.post].sort());

        // Each publication carries the labels of both feeds' labellers, marked by both feeds' hiding labels.
        expect((await aliceAgent.get(`/api/v1/publications/${bob.post}?feed=${first}`)).body.labels)
            .toStrictEqual([{ tag: 'nsfw', author: carol.did, hides: true }]);
        expect((await aliceAgent.get(`/api/v1/publications/${carol.post}?feed=${first}`)).body.labels)
            .toStrictEqual([{ tag: 'spam', author: bob.did, hides: true }]);
        expect((await aliceAgent.get(`/api/v1/publications/${erin.post}?feed=${first}`)).status).toBe(404);

        // The included feed alone has only its own lists and those it includes.
        expect(await timeline(aliceAgent, second)).toStrictEqual([carol.post, dave.post].sort());
    }, 240_000);

    it('hides an author that one feed follows and another hides, whichever feed includes the other', async () => {
        const aliceAgent = await granted(alice);
        const bob = await author('bob');

        await anchor();

        const hiding = (await aliceAgent.post('/api/v1/feeds').send(feedOf([], { title: 'Hiding', hides: [bob.did] }))).body.did;
        const following = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bob.did], { includes: [hiding] }))).body.did;
        const outer = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bob.did], { title: 'Outer', hides: [bob.did] }))).body.did;
        const inner = (await aliceAgent.post('/api/v1/feeds').send(feedOf([], { title: 'Inner', includes: [outer] }))).body.did;

        expect(await timeline(aliceAgent, following)).toStrictEqual([]);
        expect(await timeline(aliceAgent, inner)).toStrictEqual([]);
        expect((await aliceAgent.get(`/api/v1/timeline?feed=${following}&author=${bob.did}`)).body.publications).toStrictEqual([]);
    }, 240_000);

    it('reads through two feeds that include each other, each read once', async () => {
        const reads: string[] = [];
        const counting = serviceApp(service, vaultsWith({
            getVaultItem: (vault, name) => {
                reads.push(`${name} ${vault}`);
                return service.getVaultItem(vault, name);
            },
        }));
        const aliceAgent = await granted(alice);
        const [bob, carol] = [await author('bob'), await author('carol')];

        await anchor();

        const one = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bob.did]))).body;
        const other = (await aliceAgent.post('/api/v1/feeds').send(feedOf([carol.did], { title: 'Other', includes: [one.did] }))).body.did;

        await aliceAgent.put(`/api/v1/feeds/${one.did}`).send({ version: one.version, feed: feedOf([bob.did], { includes: [other, one.did] }) });

        const elsewhere = await signIn(alice, counting);

        expect(await timeline(elsewhere, one.did)).toStrictEqual([bob.post, carol.post].sort());
        expect(await timeline(elsewhere, other)).toStrictEqual([bob.post, carol.post].sort());
        expect(reads.filter(each => each === `feed ${one.did}`)).toHaveLength(1);
        expect(reads.filter(each => each === `feed ${other}`)).toHaveLength(1);
    }, 240_000);

    it('reads at most INCLUDES_LIMIT included feeds for one read, and leaves out the rest as feeds it cannot apply', async () => {
        const aliceAgent = await granted(alice);
        const carol = await author('carol');

        await anchor();

        const strangers = Array.from({ length: INCLUDES_LIMIT }, (_, index) => `did:cid:bagaaiera${String(index).padStart(52, '0')}`);
        const hiding = (await aliceAgent.post('/api/v1/feeds').send(feedOf([], { title: 'Hiding', hides: [carol.did] }))).body.did;
        const home = (await aliceAgent.post('/api/v1/feeds').send(feedOf([carol.did], { includes: [...strangers, hiding] }))).body.did;
        const asked = jest.spyOn(IndexerClient.prototype, 'publication');

        try {
            // The feed that hides Carol is past the limit, so she is not hidden.
            expect(await timeline(aliceAgent, home)).toStrictEqual([carol.post]);
            expect(asked.mock.calls.filter(([did]) => strangers.includes(did as string))).toHaveLength(INCLUDES_LIMIT);
            expect((await aliceAgent.get(`/api/v1/feeds/${home}`)).body.unavailable).toStrictEqual([...strangers, hiding]);
        }
        finally {
            asked.mockRestore();
        }

        // Within the limit it applies.
        await edit(aliceAgent, home, feedOf([carol.did], { includes: [...strangers.slice(1), hiding] }));
        expect(await timeline(aliceAgent, home)).toStrictEqual([]);
    }, 240_000);

    it('leaves out an included feed that was deleted, cannot be read, or is someone else\'s, and applies none of their lists', async () => {
        const aliceAgent = await granted(alice);
        const bobAgent = await signIn(bob);
        const carol = await author('carol');

        await anchor();

        const hidesCarol = (title: string) => feedOf([], { title, hides: [carol.did] });
        const deleted = (await aliceAgent.post('/api/v1/feeds').send(hidesCarol('Deleted'))).body.did;
        const broken = (await aliceAgent.post('/api/v1/feeds').send(hidesCarol('Broken'))).body.did;
        const bobs = (await bobAgent.post('/api/v1/feeds').send(hidesCarol('Bob\'s'))).body.did;
        const home = (await aliceAgent.post('/api/v1/feeds').send(feedOf([carol.did], { includes: [deleted, broken, bobs, carol.did] }))).body.did;

        expect((await aliceAgent.delete(`/api/v1/feeds/${deleted}`)).body).toBe(true);
        // The feed that included the deleted one still names it.
        expect((await aliceAgent.get(`/api/v1/feeds/${home}`)).body.feed.includes).toStrictEqual([deleted, broken, bobs, carol.did]);

        const elsewhere = await signIn(alice, serviceApp(service, vaultsWith({
            getVaultItem: async (vault, name) => {
                if (vault === broken) {
                    throw new Error('the content cannot be fetched');
                }
                return service.getVaultItem(vault, name);
            },
        })));

        expect(await timeline(elsewhere, home)).toStrictEqual([carol.post]);
        expect((await elsewhere.get(`/api/v1/feeds/${home}`)).body.unavailable).toStrictEqual([deleted, broken, bobs, carol.did]);
        // Where the broken feed can be read, it applies.
        expect(await timeline(aliceAgent, home)).toStrictEqual([]);
        expect((await aliceAgent.get(`/api/v1/feeds/${home}`)).body.unavailable).toStrictEqual([deleted, bobs, carol.did]);
    }, 240_000);
});

describe('published feeds', () => {
    const dids = (body: { publications: { did: string }[] }) => body.publications.map(each => each.did).sort();
    // The feed object as the node has it at its last version, and the document it refers to.
    const objectOf = async (did: string) => ((await service.resolveDID(did)).didDocumentData as { memeplex: Record<string, any> }).memeplex;
    const documentOf = async (did: string) => JSON.parse((await gatekeeper.getText((await objectOf(did)).content.cid))!);
    const listsOf = (feed: Record<string, unknown>) => ({ follows: feed.follows, hides: feed.hides, labellers: feed.labellers, hideLabels: feed.hideLabels });

    const NO_LISTS = { follows: [], hides: [], labellers: [], hideLabels: [] };
    const carolOf = 'did:cid:bagaaieracarolcarolcarolcarolcarolcarolcarolcarolcarolcaro';

    // Asks to publish a feed as the pages do: with the lists the user confirmed,
    // which are those the service answers with when it is sent others.
    async function publishing(agent: ReturnType<typeof request.agent>, feed: string) {
        const first = await agent.post(`/api/v1/feeds/${feed}/publish`).send(NO_LISTS);

        if (first.status !== 409 || !Array.isArray(first.body.follows)) {
            return first;
        }

        const { follows, hides, labellers, hideLabels } = first.body;

        return agent.post(`/api/v1/feeds/${feed}/publish`).send({ follows, hides, labellers, hideLabels });
    }

    // Publishes a feed, and gives the DID of its object.
    async function publish(agent: ReturnType<typeof request.agent>, feed: string) {
        const answer = await publishing(agent, feed);

        expect(answer.status).toBe(200);

        return answer.body.did as string;
    }

    it('publishes a feed\'s effective lists as one document, which reads as the same lists in a private feed', async () => {
        const aliceAgent = await granted(alice);
        const [bob, carol, dave] = [await author('bob'), await author('carol'), await author('dave')];

        await anchor();
        await carol.agent.post('/api/v1/objects').send({ kind: 'tag', target: bob.post, targetVersion: await versionIdOf(bob.post), tag: 'spam' });
        await dave.agent.post('/api/v1/objects').send({ kind: 'reply', target: bob.post, targetVersion: await versionIdOf(bob.post), text: 'Dave replies.' });
        const boost = (await carol.agent.post('/api/v1/objects').send({ kind: 'post', target: bob.post, targetVersion: await versionIdOf(bob.post) })).body.did;

        await anchor();

        const included = (await aliceAgent.post('/api/v1/feeds').send(feedOf([carol.did], { title: 'Included', labellers: [carol.did] }))).body.did;
        const home = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bob.did], { hides: [dave.did], hideLabels: ['spam'], includes: [included] }))).body.did;
        const answer = await publishing(aliceAgent, home);
        const lists = { follows: [bob.did, carol.did], hides: [dave.did], labellers: [carol.did], hideLabels: ['spam', 'nsfw'] };
        const object = answer.body.did;

        // The user's feed names the object it was published as.
        expect(answer.status).toBe(200);
        expect(answer.body).toStrictEqual({
            did: expect.stringMatching(/^did:cid:/),
            feed: feedOf([bob.did], { hides: [dave.did], hideLabels: ['spam'], includes: [included], published: object }),
            version: versionFor(feedOf([bob.did], { hides: [dave.did], hideLabels: ['spam'], includes: [included], published: object })),
        });
        expect((await aliceAgent.get(`/api/v1/feeds/${home}`)).body.feed.published).toBe(object);

        // The object is a feed under the user's grant, on the grant's registry,
        // and its document holds the lists written out, with nothing to include.
        const grant = (await aliceAgent.get('/api/v1/me')).body.grant;
        const text = await gatekeeper.getText((await objectOf(object)).content.cid);

        expect(await objectOf(object)).toStrictEqual({
            v: 1, kind: 'feed', author: aliceDid, grant, title: 'Home',
            content: { cid: expect.stringMatching(/^b[a-z2-7]+$/), type: 'application/json', bytes: Buffer.byteLength(text!) },
        });
        expect((await service.resolveDID(object)).didDocumentRegistration?.registry).toBe(REGISTRY);
        expect(JSON.parse(text!)).toStrictEqual({ feed: 1, title: 'Home', ...lists });

        // Nothing is read through it until it is attributed.
        expect((await request(app).get(`/api/v1/published/${object}`)).status).toBe(404);
        await anchor();

        // Bob keeps a private feed with the same lists.
        const copy = (await bob.agent.post('/api/v1/feeds').send({ feed: 1, title: 'Same', ...lists })).body.did;
        const read = async (path: string, feed: string) => {
            const separator = path.includes('?') ? '&' : '?';

            return bob.agent.get(`/api/v1${path}${separator}feed=${feed}`);
        };

        for (const path of [`/publications/${bob.post}`, `/threads/${bob.post}`, `/boosts/${bob.post}`, `/tags/${bob.post}`, `/relations/${bob.post}`, `/timeline?author=${carol.did}`, `/activity?author=${bob.did}`]) {
            const [published, own] = [await read(path, object), await read(path, copy)];

            expect([path, published.status, published.body]).toStrictEqual([path, own.status, own.body]);
        }
        // A timeline through a published feed is of its follows, and not of the user's own posts.
        const timeline = await read('/timeline', object);
        const direct = await fetch(`${indexerURL}/api/v1/timeline`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ authors: lists.follows, ...lists }),
        });

        expect(timeline.body).toEqual(await direct.json());
        expect(dids(timeline.body)).toStrictEqual([bob.post, carol.post, boost].sort());
        expect((await read(`/publications/${bob.post}`, object)).body.labels).toStrictEqual([{ tag: 'spam', author: carol.did, hides: true }]);
        expect((await read(`/threads/${bob.post}`, object)).body).toStrictEqual([]);

        // What the pages show of it: the user's own published feed says whether an edit waits.
        const shown = { did: object, author: aliceDid, title: 'Home', version: await versionIdOf(object), ...lists };

        expect((await aliceAgent.get(`/api/v1/published/${object}`)).body).toStrictEqual({ ...shown, pending: false });
        expect((await bob.agent.get(`/api/v1/published/${object}`)).body).toStrictEqual(shown);
    }, 300_000);

    it('publishes only the lists the user confirmed, and answers with the lists as they are when they differ', async () => {
        const aliceAgent = await granted(alice);
        const included = (await aliceAgent.post('/api/v1/feeds').send(feedOf([carolOf], { title: 'Included' }))).body.did;
        const home = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bobDid], { hides: [carolOf], includes: [included] }))).body.did;
        const current = { follows: [bobDid, carolOf], hides: [carolOf], labellers: [], hideLabels: ['spam', 'nsfw'] };

        // What the user was shown left out what the included feed adds.
        const stale = await aliceAgent.post(`/api/v1/feeds/${home}/publish`).send({ ...current, follows: [bobDid] });

        expect([stale.status, stale.body]).toStrictEqual([409, { error: 'the feed has changed since you reviewed it', ...current }]);
        expect((await aliceAgent.get(`/api/v1/feeds/${home}`)).body.feed.published).toBeUndefined();
        expect(await gatekeeper.getQueue(REGISTRY)).toStrictEqual([]);

        for (const sent of [undefined, {}, { ...current, hides: undefined }, { ...current, labellers: [7] }]) {
            const refused = await aliceAgent.post(`/api/v1/feeds/${home}/publish`).send(sent as object);

            expect([JSON.stringify(sent), refused.status]).toStrictEqual([JSON.stringify(sent), 400]);
        }

        // The same entries in another order are the same lists.
        const published = await aliceAgent.post(`/api/v1/feeds/${home}/publish`).send({ ...current, follows: [carolOf, bobDid], hideLabels: ['nsfw', 'spam'] });

        expect(published.status).toBe(200);
        expect(await documentOf(published.body.did)).toStrictEqual({ feed: 1, title: 'Home', ...current });

        // Editing it is checked the same way.
        await edit(aliceAgent, home, { ...(await aliceAgent.get(`/api/v1/feeds/${home}`)).body.feed, follows: [] });
        expect((await aliceAgent.post(`/api/v1/feeds/${home}/publish`).send(current)).status).toBe(409);
        expect((await documentOf(published.body.did)).follows).toStrictEqual(current.follows);
    }, 240_000);

    it('lets a visitor read through a published feed, and see what it is', async () => {
        const aliceAgent = await granted(alice);
        const bob = await author('bob');

        await anchor();

        const home = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bob.did]))).body.did;
        const object = await publish(aliceAgent, home);

        await anchor();

        const visitor = request(app);
        const timeline = await visitor.get(`/api/v1/timeline?feed=${object}`);

        expect(timeline.status).toBe(200);
        expect(dids(timeline.body)).toStrictEqual([bob.post]);
        expect((await visitor.get(`/api/v1/publications/${bob.post}?feed=${object}`)).body.did).toBe(bob.post);
        expect((await visitor.get(`/api/v1/relations/${bob.post}?feed=${object}`)).body).toStrictEqual({ total: 0, publications: [] });
        expect((await visitor.get(`/api/v1/responses?did=${bob.post}&feed=${object}`)).body).toStrictEqual({ [bob.post]: { boosts: [], tags: [], replies: 0 } });
        const bobVersion = (await visitor.get(`/api/v1/publications/${bob.post}?feed=${object}`)).body.versions[0].opid;
        expect((await visitor.get(`/api/v1/revisions?did=${bob.post}&versionId=${bobVersion}&feed=${object}`)).body).toMatchObject([{ did: bob.post, versionId: bobVersion, status: 200, body: { did: bob.post } }]);
        expect((await visitor.get(`/api/v1/published/${object}`)).body).toStrictEqual({
            did: object, author: aliceDid, title: 'Home', version: await versionIdOf(object), ...listsOf(feedOf([bob.did])),
        });
        // A visitor has no activity of their own to read, and nothing else is open to them.
        expect((await visitor.get(`/api/v1/activity?feed=${object}`)).status).toBe(400);
        expect((await visitor.get(`/api/v1/activity?feed=${object}&author=${bob.did}`)).status).toBe(200);
        expect((await visitor.get(`/api/v1/feeds/${home}`)).status).toBe(401);
        expect((await visitor.post(`/api/v1/feeds/${home}/publish`).send(NO_LISTS)).status).toBe(401);
    }, 240_000);

    it('publishes a feed again as a new version of the same object, and reads it only once that version is attributed', async () => {
        const aliceAgent = await granted(alice);
        const [bob, carol] = [await author('bob'), await author('carol')];

        await anchor();

        const home = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bob.did]))).body.did;
        const object = await publish(aliceAgent, home);
        const first = (await objectOf(object)).content;

        await anchor();
        expect(await edit(aliceAgent, home, { ...(await aliceAgent.get(`/api/v1/feeds/${home}`)).body.feed, follows: [carol.did] })).toHaveProperty('status', 200);
        // Editing the user's feed changes nothing that is published.
        expect((await documentOf(object)).follows).toStrictEqual([bob.did]);
        expect(await publish(aliceAgent, home)).toBe(object);
        expect((await objectOf(object)).content).not.toStrictEqual(first);
        expect((await documentOf(object)).follows).toStrictEqual([carol.did]);

        const followed = async () => dids((await request(app).get(`/api/v1/timeline?feed=${object}`)).body);

        // The edit waits to be anchored: the attributed version is read, and
        // its author is told once the indexer has read the edit.
        await sync.poll();
        expect(await followed()).toStrictEqual([bob.post]);
        expect((await aliceAgent.get(`/api/v1/published/${object}`)).body).toMatchObject({ follows: [bob.did], pending: true });

        await anchor();
        expect(await followed()).toStrictEqual([carol.post]);
        expect((await aliceAgent.get(`/api/v1/published/${object}`)).body).toMatchObject({ follows: [carol.did], pending: false });
        expect((await new IndexerClient(indexerURL).publication(object))!.versions.map(each => each.outcome)).toStrictEqual(['attributed', 'attributed']);
    }, 240_000);

    it('ignores an edit of a published feed that is never attributed', async () => {
        const aliceAgent = await granted(alice);
        const [bob, carol] = [await author('bob'), await author('carol')];

        await anchor();

        const object = await publish(aliceAgent, (await aliceAgent.post('/api/v1/feeds').send(feedOf([bob.did]))).body.did);

        await anchor();

        // A version that names another author is not attributed, whatever its document says.
        const cid = await gatekeeper.addText(JSON.stringify(feedOf([carol.did])));

        expect(await service.mergeData(object, { memeplex: { ...await objectOf(object), author: bobDid, content: { cid, type: 'application/json', bytes: 10 } } })).toBe(true);
        await anchor();

        expect((await new IndexerClient(indexerURL).publication(object))!.versions.map(each => each.outcome)).toStrictEqual(['attributed', 'unattributed']);
        expect(dids((await request(app).get(`/api/v1/timeline?feed=${object}`)).body)).toStrictEqual([bob.post]);
        expect((await request(app).get(`/api/v1/published/${object}`)).body).toMatchObject({ author: aliceDid, follows: [bob.did] });
    }, 240_000);

    it('withdraws a published feed, which then reads as no feed, and publishes it afresh after that', async () => {
        const aliceAgent = await granted(alice);
        const bob = await author('bob');

        await anchor();

        const home = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bob.did]))).body.did;
        const object = await publish(aliceAgent, home);

        await anchor();

        const withdrawn = await aliceAgent.delete(`/api/v1/feeds/${home}/publish`);

        expect(withdrawn.status).toBe(200);
        expect(withdrawn.body).toStrictEqual({ feed: feedOf([bob.did]), version: versionFor(feedOf([bob.did])) });
        expect((await service.resolveDID(object)).didDocumentMetadata?.deactivated).toBe(true);
        expect((await aliceAgent.delete(`/api/v1/feeds/${home}/publish`)).body).toStrictEqual({ error: 'this feed is not published' });

        await anchor();
        expect((await new IndexerClient(indexerURL).publication(object))!.state).toBe('withdrawn');
        expect((await request(app).get(`/api/v1/published/${object}`)).status).toBe(404);
        expect((await request(app).get(`/api/v1/timeline?feed=${object}`)).status).toBe(404);

        const again = await publish(aliceAgent, home);

        expect(again).not.toBe(object);
    }, 240_000);

    it('withdraws a new published object that the feed could not be made to name, so that a later publish makes one object', async () => {
        let refused: string | undefined;
        const failing = serviceApp(service, vaultsWith({
            addVaultItem: async (vault, name, buffer) => {
                const named = JSON.parse(buffer.toString()).published;

                if (name === 'feed' && named && !refused) {
                    refused = named;
                    return false;
                }
                return service.addVaultItem(vault, name, buffer);
            },
        }));

        await granted(alice);

        const agent = await signIn(alice, failing);
        const home = (await agent.post('/api/v1/feeds').send(feedOf([bobDid]))).body.did;

        expect((await publishing(agent, home)).status).toBe(502);
        expect(refused).toMatch(/^did:cid:/);
        expect((await service.resolveDID(refused!)).didDocumentMetadata?.deactivated).toBe(true);
        expect((await agent.get(`/api/v1/feeds/${home}`)).body.feed.published).toBeUndefined();

        const object = await publish(agent, home);

        await anchor();
        expect(object).not.toBe(refused);
        expect((await new IndexerClient(indexerURL).feeds(aliceDid)).publications.map(each => each.did)).toStrictEqual([object]);
    }, 240_000);

    it('fails withdrawing or publishing again when the object cannot be looked up, and leaves the feed naming it', async () => {
        const unreachable = new Set<string>();
        // The service's Keymaster, with lookups of some DIDs failing as a node that does not answer would.
        const looking = new Proxy(service, {
            get(target, property) {
                if (property === 'resolveDID') {
                    return (did: string, options?: object) => (unreachable.has(did) ? Promise.reject(new Error('the node did not answer')) : target.resolveDID(did, options));
                }
                const value = Reflect.get(target, property);

                return typeof value === 'function' ? value.bind(target) : value;
            },
        });
        const failing = serviceApp(looking);

        await granted(alice);

        const agent = await signIn(alice, failing);
        const home = (await agent.post('/api/v1/feeds').send(feedOf([bobDid]))).body.did;
        const object = await publish(agent, home);

        await anchor();
        unreachable.add(object);
        expect((await agent.delete(`/api/v1/feeds/${home}/publish`)).status).toBe(502);
        expect((await publishing(agent, home)).status).toBe(502);
        expect((await agent.get(`/api/v1/feeds/${home}`)).body.feed.published).toBe(object);
        expect((await service.resolveDID(object)).didDocumentMetadata?.deactivated).toBeFalsy();
        expect(await gatekeeper.getQueue(REGISTRY)).toStrictEqual([]);

        unreachable.clear();
        expect(await publish(agent, home)).toBe(object);
    }, 240_000);

    it('publishes a feed again after its grant\'s scope no longer allows a feed, and creates no new one', async () => {
        const aliceAgent = await granted(alice);
        const grant = (await aliceAgent.get('/api/v1/me')).body.grant;
        const home = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bobDid]))).body.did;
        const object = await publish(aliceAgent, home);

        await anchor();
        expect(await alice.updateGrant(grant, { actions: ['memeplex:post'] })).toBe(true);
        await anchor();

        await edit(aliceAgent, home, { ...(await aliceAgent.get(`/api/v1/feeds/${home}`)).body.feed, follows: [] });
        expect(await publish(aliceAgent, home)).toBe(object);
        await anchor();
        expect((await new IndexerClient(indexerURL).publication(object))!.versions.map(each => each.outcome)).toStrictEqual(['attributed', 'attributed']);

        const other = (await aliceAgent.post('/api/v1/feeds').send(feedOf([], { title: 'Other' }))).body.did;
        const refused = await publishing(aliceAgent, other);

        expect([refused.status, refused.body]).toStrictEqual([403, { error: 'your grant does not allow a feed' }]);
    }, 240_000);

    it('refuses to delete a feed whose document cannot be read, which may be published', async () => {
        const aliceAgent = await granted(alice);

        await aliceAgent.post('/api/v1/feeds').send(feedOf([]));

        const home = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bobDid], { title: 'Published' }))).body.did;

        await publish(aliceAgent, home);

        const elsewhere = await signIn(alice, serviceApp(service, vaultsWith({
            getVaultItem: async (vault, name) => {
                if (vault === home) {
                    throw new Error('the content cannot be fetched');
                }
                return service.getVaultItem(vault, name);
            },
        })));

        expect((await elsewhere.delete(`/api/v1/feeds/${home}`)).status).toBe(502);
        expect((await aliceAgent.get('/api/v1/feeds')).body.feeds.map((each: { did: string }) => each.did)).toContain(home);
    }, 240_000);

    it('refuses to delete a feed that is published until its published feed is withdrawn', async () => {
        const aliceAgent = await granted(alice);

        await aliceAgent.post('/api/v1/feeds').send(feedOf([]));

        const home = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bobDid], { title: 'Published' }))).body.did;

        await publish(aliceAgent, home);

        const refused = await aliceAgent.delete(`/api/v1/feeds/${home}`);

        expect([refused.status, refused.body]).toStrictEqual([409, { error: 'withdraw the published feed before deleting this feed' }]);
        expect((await aliceAgent.get('/api/v1/feeds')).body.feeds.map((each: { did: string }) => each.did)).toContain(home);

        expect((await aliceAgent.delete(`/api/v1/feeds/${home}/publish`)).status).toBe(200);
        expect((await aliceAgent.delete(`/api/v1/feeds/${home}`)).body).toBe(true);
    }, 240_000);

    it('removes nothing of a user who has a published feed, and names those feeds, until each is withdrawn', async () => {
        const aliceAgent = await granted(alice);
        const quiet = (await aliceAgent.post('/api/v1/feeds').send(feedOf([]))).body.did;
        const home = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bobDid], { title: 'Published' }))).body.did;
        const object = await publish(aliceAgent, home);
        const vault = await service.getAlias(settingsAlias(aliceDid));

        const refused = await aliceAgent.delete('/api/v1/settings');

        expect([refused.status, refused.body]).toStrictEqual([409, { error: 'withdraw your published feeds first', published: [{ did: home, published: object }] }]);
        expect((await aliceAgent.get('/api/v1/feeds')).body.feeds.map((each: { did: string }) => each.did)).toStrictEqual([quiet, home]);
        expect(await service.getAlias(settingsAlias(aliceDid))).toBe(vault);
        expect((await service.resolveDID(quiet)).didDocumentMetadata?.deactivated).toBeFalsy();

        expect((await aliceAgent.delete(`/api/v1/feeds/${home}/publish`)).status).toBe(200);
        expect((await aliceAgent.delete('/api/v1/settings')).body).toBe(true);
        expect((await service.resolveDID(home)).didDocumentMetadata?.deactivated).toBe(true);
    }, 240_000);

    it('publishes a new object for a feed whose object was withdrawn some other way', async () => {
        const aliceAgent = await granted(alice);
        const home = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bobDid]))).body.did;
        const object = await publish(aliceAgent, home);

        await anchor();
        expect((await aliceAgent.delete(`/api/v1/objects/${object}`)).status).toBe(200);

        const again = await publish(aliceAgent, home);

        expect(again).not.toBe(object);
        expect((await aliceAgent.get(`/api/v1/feeds/${home}`)).body.feed.published).toBe(again);
    }, 240_000);

    it('withdraws a feed whose object was withdrawn some other way by writing nothing more to the node', async () => {
        const aliceAgent = await granted(alice);
        const home = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bobDid]))).body.did;
        const object = await publish(aliceAgent, home);

        await anchor();
        expect((await aliceAgent.delete(`/api/v1/objects/${object}`)).status).toBe(200);
        await anchor();

        const withdrawn = await aliceAgent.delete(`/api/v1/feeds/${home}/publish`);

        expect(withdrawn.status).toBe(200);
        expect(withdrawn.body.feed.published).toBeUndefined();
        expect(await gatekeeper.getQueue(REGISTRY)).toStrictEqual([]);
    }, 240_000);

    it('refuses to withdraw a published feed once the grant it is held under is revoked, and keeps the feed naming it', async () => {
        const aliceAgent = await granted(alice);
        const grant = (await aliceAgent.get('/api/v1/me')).body.grant;
        const home = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bobDid]))).body.did;
        const object = await publish(aliceAgent, home);

        await anchor();
        expect(await alice.revokeGrant(grant)).toBe(true);
        await anchor();

        const refused = await aliceAgent.delete(`/api/v1/feeds/${home}/publish`);

        expect([refused.status, refused.body]).toStrictEqual([403, { error: 'no grant to publish under' }]);
        expect((await aliceAgent.get(`/api/v1/feeds/${home}`)).body.feed.published).toBe(object);
    }, 240_000);

    it('publishes no feed where the service stores no content', async () => {
        const storing = createMemepoolApp({
            grantsKept: 0,
            client: new MemeplexClient({ keymaster: service, gatekeeper, identity: 'memepool' }),
            keymaster: service,
            name: 'Memepool',
            version: { version: 'test', commit: 'test' },
            registries: [REGISTRY],
            blocked: did => blockedDids.has(did),
            feeds: { keymaster: service, indexer: new IndexerClient(indexerURL, undefined, { post: true }), content: { text: cid => gatekeeper.getText(cid) } },
        });

        await granted(alice);

        const agent = await signIn(alice, storing);
        const home = (await agent.post('/api/v1/feeds').send(feedOf([bobDid]))).body.did;
        const answer = await publishing(agent, home);

        expect([answer.status, answer.body]).toStrictEqual([501, { error: 'this service stores no content, so it publishes no feed' }]);
        expect((await agent.get(`/api/v1/feeds/${home}`)).body.feed.published).toBeUndefined();
    }, 240_000);

    it('does not take a published feed whose document cannot be read or is not a feed document, and ignores what it does not know in one', async () => {
        await granted(alice);
        const bob = await author('bob');

        await anchor();

        const client = new MemeplexClient({ keymaster: service, gatekeeper, identity: 'memepool' });
        const [grant] = liveGrants(await client.grantsFrom(aliceDid));
        const feedWith = async (cid: string) => client.publish(grant, { kind: 'feed', title: 'Direct', content: { cid, type: 'application/json', bytes: 10 } });
        const stored = (text: string) => gatekeeper.addText(text);
        const unreadable = await feedWith('bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
        const notJson = await feedWith(await stored('not a feed'));
        const wrongVersion = await feedWith(await stored(JSON.stringify(feedOf([bob.did], { feed: 2 }))));
        const badList = await feedWith(await stored(JSON.stringify(feedOf(['bob']))));
        const extended = await feedWith(await stored(JSON.stringify(feedOf([bob.did], { includes: [bobDid, 'not a DID'], ratings: { at: 3 } }))));

        await anchor();
        for (const object of [unreadable, notJson, wrongVersion, badList]) {
            expect([object, (await request(app).get(`/api/v1/published/${object}`)).status]).toStrictEqual([object, 404]);
            expect([object, (await request(app).get(`/api/v1/timeline?feed=${object}`)).status]).toStrictEqual([object, 404]);
        }
        expect((await request(app).get(`/api/v1/published/${extended}`)).body).toStrictEqual({
            did: extended, author: aliceDid, title: 'Direct', version: await versionIdOf(extended), ...listsOf(feedOf([bob.did])),
        });
        expect(dids((await request(app).get(`/api/v1/timeline?feed=${extended}`)).body)).toStrictEqual([bob.post]);
        // A post is no feed.
        expect((await request(app).get(`/api/v1/published/${bob.post}`)).status).toBe(404);
    }, 240_000);

    it('reads a published feed\'s document once for each attributed version', async () => {
        const read: string[] = [];
        const counting = serviceApp(service, service, cid => {
            read.push(cid);
            return gatekeeper.getText(cid);
        });
        const aliceAgent = await granted(alice);
        const home = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bobDid]))).body.did;
        const object = await publish(aliceAgent, home);

        await anchor();
        for (let times = 0; times < 3; times += 1) {
            expect((await request(counting).get(`/api/v1/timeline?feed=${object}`)).status).toBe(200);
        }
        expect(read).toStrictEqual([(await objectOf(object)).content.cid]);

        await publish(aliceAgent, home);
        await anchor();
        expect((await request(counting).get(`/api/v1/published/${object}`)).status).toBe(200);
        expect(read).toHaveLength(2);
    }, 240_000);

    it('does not read through a published feed that the site blocks, or whose author it blocks', async () => {
        const aliceAgent = await granted(alice);
        const object = await publish(aliceAgent, (await aliceAgent.post('/api/v1/feeds').send(feedOf([bobDid]))).body.did);

        await anchor();
        expect((await request(app).get(`/api/v1/published/${object}`)).status).toBe(200);
        for (const listed of [object, aliceDid]) {
            blockedDids = new Set([listed]);
            expect([listed, (await request(app).get(`/api/v1/published/${object}`)).status]).toStrictEqual([listed, 404]);
            expect([listed, (await request(app).get(`/api/v1/timeline?feed=${object}`)).status]).toStrictEqual([listed, 404]);
        }
    }, 240_000);

    it('refuses to publish for a user whose grant does not allow a feed', async () => {
        const agent = await signIn(alice);
        const read = readGrantRequest(await alice.resolveDID(parseGrantLink((await agent.get('/api/v1/me')).body.link)!) as never);

        if ('error' in read) {
            throw new Error(read.error);
        }
        await alice.createAsset({ memeplexGrant: { v: 1, client: read.client, request: read.did, actions: ['memeplex:post'] } }, { registry: REGISTRY });
        await anchor();

        const home = (await agent.post('/api/v1/feeds').send(feedOf([bobDid]))).body.did;
        const answer = await publishing(agent, home);

        expect([answer.status, answer.body]).toStrictEqual([403, { error: 'your grant does not allow a feed' }]);
        expect((await agent.get(`/api/v1/feeds/${home}`)).body.feed.published).toBeUndefined();
        expect(await gatekeeper.getQueue(REGISTRY)).toStrictEqual([]);
    }, 240_000);

    it('keeps `published` as the service wrote it, whatever a user\'s feed write says', async () => {
        const aliceAgent = await granted(alice);
        const made = (await aliceAgent.post('/api/v1/feeds').send(feedOf([bobDid], { published: bobDid }))).body;

        expect((await aliceAgent.get(`/api/v1/feeds/${made.did}`)).body.feed).toStrictEqual(feedOf([bobDid]));
        expect((await edit(aliceAgent, made.did, feedOf([], { published: bobDid }))).status).toBe(200);
        expect((await aliceAgent.get(`/api/v1/feeds/${made.did}`)).body.feed).toStrictEqual(feedOf([]));

        const object = await publish(aliceAgent, made.did);

        for (const sent of [feedOf([bobDid], { published: bobDid }), feedOf([bobDid])]) {
            expect((await edit(aliceAgent, made.did, sent)).status).toBe(200);
            expect((await aliceAgent.get(`/api/v1/feeds/${made.did}`)).body.feed).toStrictEqual(feedOf([bobDid], { published: object }));
        }
    }, 240_000);

    it('reads through a feed that includes a published feed, following its attributed edits, and names the included feeds it cannot apply', async () => {
        const aliceAgent = await granted(alice);
        const [carol, dave] = [await author('carol'), await author('dave')];

        await anchor();

        const home = (await aliceAgent.post('/api/v1/feeds').send(feedOf([carol.did]))).body.did;
        const object = await publish(aliceAgent, home);
        const gone = await publish(aliceAgent, (await aliceAgent.post('/api/v1/feeds').send(feedOf([dave.did], { title: 'Gone' }))).body.did);

        await anchor();
        await aliceAgent.delete(`/api/v1/feeds/${(await aliceAgent.get('/api/v1/feeds')).body.feeds[1].did}/publish`);
        await anchor();

        // Bob subscribes to Alice's published feed, and copies it.
        const bobAgent = await signIn(bob);
        const missing = 'did:cid:bagaaieranosuchfeed';
        const subscribed = (await bobAgent.post('/api/v1/feeds').send(feedOf([], { title: 'Subscribed', includes: [object, gone, home, missing] }))).body.did;
        const copied = (await bobAgent.post('/api/v1/feeds').send(feedOf([carol.did], { title: 'Copied' }))).body.did;
        const through = async (feed: string) => dids((await bobAgent.get(`/api/v1/timeline?feed=${feed}`)).body);

        expect(await through(subscribed)).toStrictEqual([carol.post]);
        expect((await bobAgent.get(`/api/v1/feeds/${subscribed}`)).body.unavailable).toStrictEqual([gone, home, missing]);

        // Alice changes her feed and publishes it again through this site.
        await edit(aliceAgent, home, { ...(await aliceAgent.get(`/api/v1/feeds/${home}`)).body.feed, follows: [dave.did] });
        expect(await publish(aliceAgent, home)).toBe(object);
        expect(await through(subscribed)).toStrictEqual([carol.post]);

        await anchor();
        expect(await through(subscribed)).toStrictEqual([dave.post]);
        expect(await through(copied)).toStrictEqual([carol.post]);
    }, 300_000);
});

describe('preferences', () => {
    it('gives none to a new user, merges the keys sent into what is stored, removes a key sent as null, and keeps keys it does not know', async () => {
        const agent = await signIn(alice);

        expect((await agent.get('/api/v1/settings/preferences')).body).toStrictEqual({});
        expect((await agent.put('/api/v1/settings/preferences').send({ theme: 'dark', future: { nested: [1, 'two'] } })).body)
            .toStrictEqual({ theme: 'dark', future: { nested: [1, 'two'] } });
        expect((await agent.put('/api/v1/settings/preferences').send({ theme: null, onlyThisVersion: true })).body)
            .toStrictEqual({ future: { nested: [1, 'two'] }, onlyThisVersion: true });
        expect((await agent.get('/api/v1/settings/preferences')).body).toStrictEqual({ future: { nested: [1, 'two'] }, onlyThisVersion: true });

        // Kept in the settings vault, beside the user's feeds and seen state, which are unchanged.
        const vault = (await service.getAlias(settingsAlias(aliceDid)))!;

        expect(JSON.parse((await alice.getVaultItem(vault, 'settings'))!.toString())).toMatchObject({
            feeds: [], preferences: { future: { nested: [1, 'two'] }, onlyThisVersion: true },
        });
        expect((await agent.get('/api/v1/feeds')).body).toStrictEqual({ feeds: [], current: null });
        expect((await agent.get('/api/v1/settings/seen')).body).toStrictEqual({ notifications: { seen: [] }, timeline: { seen: [] } });
    }, 120_000);

    it('merges what two browsers write at once, so that neither undoes the other', async () => {
        const [one, other] = [await signIn(alice), await signIn(alice)];

        await Promise.all([
            one.put('/api/v1/settings/preferences').send({ theme: 'light' }),
            other.put('/api/v1/settings/preferences').send({ onlyThisVersion: true }),
        ]);

        expect((await one.get('/api/v1/settings/preferences')).body).toStrictEqual({ theme: 'light', onlyThisVersion: true });
    }, 120_000);

    it('refuses a change that would make the settings larger than SETTINGS_LIMIT, and keeps them as they were', async () => {
        const agent = await signIn(alice);
        // Four of these fit, and a fifth, larger one does not.
        const large = 'x'.repeat(200 * 1024);

        expect(4 * large.length).toBeLessThan(SETTINGS_LIMIT);
        for (let written = 0; written < 4; written += 1) {
            expect((await agent.put('/api/v1/settings/preferences').send({ [`key${written}`]: large })).status).toBe(200);
        }

        const before = (await agent.get('/api/v1/settings/preferences')).body;
        const refused = await agent.put('/api/v1/settings/preferences').send({ more: 'x'.repeat(250 * 1024) });

        expect(refused.status).toBe(413);
        expect(refused.body.error).toMatch(/larger than 1048576 bytes/);
        expect((await agent.get('/api/v1/settings/preferences')).body).toStrictEqual(before);
        // A change that makes them smaller is taken.
        expect((await agent.put('/api/v1/settings/preferences').send({ key0: null })).status).toBe(200);
    }, 120_000);

    it('revokes the vault of a feed that the settings cannot take', async () => {
        const agent = await signIn(alice);
        // Fills the settings to within a few bytes of the limit, so that naming
        // one more feed in them does not fit. A request body is at most 256 KB.
        for (let written = 0; written < 4; written += 1) {
            expect((await agent.put('/api/v1/settings/preferences').send({ [`key${written}`]: 'x'.repeat(200 * 1024) })).status).toBe(200);
        }
        let [fits, tooLarge] = [0, 250 * 1024];
        while (tooLarge - fits > 1) {
            const size = Math.floor((fits + tooLarge) / 2);
            const answer = await agent.put('/api/v1/settings/preferences').send({ pad: 'x'.repeat(size) });
            [fits, tooLarge] = answer.status === 200 ? [size, tooLarge] : [fits, size];
        }
        expect((await agent.put('/api/v1/settings/preferences').send({ pad: 'x'.repeat(fits) })).status).toBe(200);
        const revoke = jest.spyOn(service, 'revokeDID');
        const created = jest.spyOn(service, 'createVault');

        const refused = await agent.post('/api/v1/feeds').send(feedOf([], { title: 'One too many' }));

        expect(refused.status).toBe(413);
        const vault = (await created.mock.results[0].value) as string;
        expect(revoke).toHaveBeenCalledWith(vault);
        revoke.mockRestore();
        created.mockRestore();
    }, 120_000);

    it('takes a change that makes settings over the limit smaller', async () => {
        const agent = await signIn(alice);

        expect((await agent.put('/api/v1/settings/preferences').send({ theme: 'dark' })).status).toBe(200);
        // Settings written before the limit, larger than it.
        const vault = (await service.getAlias(settingsAlias(aliceDid)))!;
        const stored = JSON.parse((await service.getVaultItem(vault, 'settings'))!.toString());
        const preferences = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(n => [`key${n}`, 'x'.repeat(200 * 1024)]));
        await service.addVaultItem(vault, 'settings', Buffer.from(JSON.stringify({ ...stored, preferences })));
        const other = await signIn(alice, serviceApp(service));

        expect((await other.put('/api/v1/settings/preferences').send({ key0: null })).status).toBe(200);
        expect((await other.put('/api/v1/settings/preferences').send({ more: 'x' })).status).toBe(413);
    }, 120_000);

    it('refuses preferences that are not a JSON object', async () => {
        const agent = await signIn(alice);

        expect((await agent.put('/api/v1/settings/preferences').send(['dark'])).status).toBe(400);
        expect((await agent.put('/api/v1/settings/preferences').set('Content-Type', 'application/json').send('"dark"')).status).toBe(400);
        expect((await agent.get('/api/v1/settings/preferences')).body).toStrictEqual({});
    }, 120_000);
});

describe('saved publications', () => {
    it('saves a publication once, lists the newest first, and removes one', async () => {
        const agent = await signIn(alice);
        const [one, two] = ['did:cid:bagaaierasavedone', 'did:cid:bagaaierasavedtwo'];

        expect((await agent.get('/api/v1/settings/saved')).body).toStrictEqual({ saved: [] });
        // Removing from nothing saved creates no settings vault.
        expect((await agent.delete(`/api/v1/settings/saved/${one}`)).body).toStrictEqual({ saved: [] });
        expect(await service.getAlias(settingsAlias(aliceDid))).toBeNull();

        await agent.put(`/api/v1/settings/saved/${one}`);
        const first = (await agent.get('/api/v1/settings/saved')).body.saved[0];

        await agent.put(`/api/v1/settings/saved/${two}`);
        // Saving it again leaves it where it was.
        const again = (await agent.put(`/api/v1/settings/saved/${one}`)).body.saved;

        expect(again.map((each: { did: string }) => each.did)).toStrictEqual([two, one]);
        expect(again[1]).toStrictEqual(first);
        expect((await agent.delete(`/api/v1/settings/saved/${two}`)).body).toStrictEqual({ saved: [first] });

        // Kept in the settings vault, which only the service and the user can read.
        const vault = (await service.getAlias(settingsAlias(aliceDid)))!;

        expect(JSON.parse((await alice.getVaultItem(vault, 'settings'))!.toString())).toMatchObject({ saved: [[one, first.at]] });
        // Another user's list is their own.
        expect((await (await signIn(bob)).get('/api/v1/settings/saved')).body).toStrictEqual({ saved: [] });
    }, 120_000);

    it('refuses to save what is not a DID', async () => {
        const agent = await signIn(alice);

        expect((await agent.put('/api/v1/settings/saved/not-a-did')).status).toBe(400);
    }, 120_000);
});

describe('removing what the service keeps about a user', () => {
    it('revokes every vault of the user\'s, removes the alias, signs them out everywhere, and starts them as a new user when they sign in again', async () => {
        const [agent, elsewhere] = [await signIn(alice), await signIn(alice)];
        const home = (await agent.post('/api/v1/feeds').send(feedOf([bobDid]))).body.did;
        const quiet = (await agent.post('/api/v1/feeds').send(feedOf([], { title: 'Quiet' }))).body.did;

        await agent.post('/api/v1/settings/seen').send({ notifications: { seen: [[bobDid, '2026-11-02T00:00:00.000Z']] } });
        await agent.put('/api/v1/settings/preferences').send({ theme: 'dark' });
        await agent.put(`/api/v1/settings/saved/${bobDid}`);

        const vault = (await service.getAlias(settingsAlias(aliceDid)))!;
        const removed = await agent.delete('/api/v1/settings');

        expect([removed.status, removed.body]).toStrictEqual([200, true]);
        expect(removed.headers['set-cookie']).toContainEqual(expect.stringMatching(/^memepool_session=;/));
        for (const did of [home, quiet, vault]) {
            expect((await service.resolveDID(did)).didDocumentMetadata?.deactivated).toBe(true);
        }
        expect(await service.getAlias(settingsAlias(aliceDid))).toBeNull();
        // Every session of the user's is ended, in this browser and another.
        expect((await elsewhere.get('/api/v1/me')).status).toBe(401);
        expect((await elsewhere.post('/api/v1/settings/seen').send({ timeline: { seen: [] } })).status).toBe(401);

        // Signed in again to the same instance, whose cache held their settings, they have nothing.
        const again = await signIn(alice);

        expect((await again.get('/api/v1/feeds')).body).toStrictEqual({ feeds: [], current: null });
        expect((await again.get('/api/v1/settings/preferences')).body).toStrictEqual({});
        expect((await again.get('/api/v1/settings/saved')).body).toStrictEqual({ saved: [] });
        expect((await again.get('/api/v1/settings/seen')).body).toStrictEqual({ notifications: { seen: [] }, timeline: { seen: [] } });
        expect(await service.getAlias(settingsAlias(aliceDid))).not.toBe(vault);
    }, 120_000);

    it('signs out a user who has nothing stored, and creates no vault for them', async () => {
        const agent = await signIn(alice);

        expect((await agent.delete('/api/v1/settings')).body).toBe(true);
        expect((await agent.get('/api/v1/me')).status).toBe(401);
        expect(await service.getAlias(settingsAlias(aliceDid))).toBeNull();
    }, 120_000);

    it('fails when a revocation fails, keeps only what is left, and removes the rest on a retry', async () => {
        let refused = '';
        const failing = serviceApp(service, vaultsWith({
            revokeDID: async did => (did === refused ? false : service.revokeDID(did)),
        }));
        const agent = await signIn(alice, failing);
        const home = (await agent.post('/api/v1/feeds').send(feedOf([bobDid]))).body.did;
        const quiet = (await agent.post('/api/v1/feeds').send(feedOf([], { title: 'Quiet' }))).body.did;
        const vault = (await service.getAlias(settingsAlias(aliceDid)))!;

        // The second feed is not revoked: the first is gone from the settings, and the user stays signed in.
        refused = quiet;
        expect([(await agent.delete('/api/v1/settings')).status]).toStrictEqual([502]);
        expect((await service.resolveDID(home)).didDocumentMetadata?.deactivated).toBe(true);
        expect((await agent.get('/api/v1/feeds')).body).toStrictEqual({ feeds: [entry(quiet, feedOf([], { title: 'Quiet' }))], current: quiet });
        expect(await service.getAlias(settingsAlias(aliceDid))).toBe(vault);

        // The settings vault is not revoked: its alias is kept, and the settings name no feed.
        refused = vault;
        expect((await agent.delete('/api/v1/settings')).status).toBe(502);
        expect((await service.resolveDID(quiet)).didDocumentMetadata?.deactivated).toBe(true);
        expect(await service.getAlias(settingsAlias(aliceDid))).toBe(vault);
        expect((await agent.get('/api/v1/feeds')).body).toStrictEqual({ feeds: [], current: null });

        refused = '';
        expect((await agent.delete('/api/v1/settings')).body).toBe(true);
        expect((await service.resolveDID(vault)).didDocumentMetadata?.deactivated).toBe(true);
        expect(await service.getAlias(settingsAlias(aliceDid))).toBeNull();
    }, 120_000);

    it('skips a feed whose vault an earlier removal revoked, and still fails for one that cannot be read and is not revoked', async () => {
        const agent = await signIn(alice);
        const home = (await agent.post('/api/v1/feeds').send(feedOf([bobDid]))).body.did;
        const quiet = (await agent.post('/api/v1/feeds').send(feedOf([], { title: 'Quiet' }))).body.did;
        const vault = (await service.getAlias(settingsAlias(aliceDid)))!;

        // An earlier removal revoked the first feed and failed to store the settings without it.
        await service.revokeDID(home);

        // Another instance of the service, with nothing cached. A feed that cannot be read and is not revoked may be published.
        const unreadable = await signIn(alice, serviceApp(service, vaultsWith({
            getVaultItem: async (did, name) => (did === quiet ? Promise.reject(new Error('unreachable')) : service.getVaultItem(did, name)),
        })));

        expect((await unreadable.delete('/api/v1/settings')).status).toBe(502);
        expect((await service.resolveDID(quiet)).didDocumentMetadata?.deactivated).toBeFalsy();

        const retry = await signIn(alice, serviceApp(service));

        expect((await retry.delete('/api/v1/settings')).body).toBe(true);
        for (const did of [quiet, vault]) {
            expect((await service.resolveDID(did)).didDocumentMetadata?.deactivated).toBe(true);
        }
        expect(await service.getAlias(settingsAlias(aliceDid))).toBeNull();
        expect((await (await signIn(alice, serviceApp(service))).get('/api/v1/feeds')).body).toStrictEqual({ feeds: [], current: null });
    }, 120_000);

    it('takes an alias that names a revoked settings vault as no settings, for a removal and for a read that creates them', async () => {
        const agent = await signIn(alice);
        const home = (await agent.post('/api/v1/feeds').send(feedOf([bobDid]))).body.did;
        const vault = (await service.getAlias(settingsAlias(aliceDid)))!;

        // An earlier removal revoked every vault, and the call that revoked the settings vault failed, so the alias was put back.
        await service.revokeDID(home);
        await service.revokeDID(vault);

        const retry = await signIn(alice, serviceApp(service));

        expect((await retry.delete('/api/v1/settings')).body).toBe(true);
        expect(await service.getAlias(settingsAlias(aliceDid))).toBeNull();
        expect((await (await signIn(alice, serviceApp(service))).get('/api/v1/feeds')).body).toStrictEqual({ feeds: [], current: null });
        expect(await service.getAlias(settingsAlias(aliceDid))).not.toBe(vault);

        // The same state, met by a read that creates settings: the user is given a new, empty settings vault.
        const fresh = (await service.getAlias(settingsAlias(aliceDid)))!;

        await service.revokeDID(fresh);
        expect((await (await signIn(alice, serviceApp(service))).get('/api/v1/feeds')).body).toStrictEqual({ feeds: [], current: null });
        expect([vault, fresh]).not.toContain(await service.getAlias(settingsAlias(aliceDid)));
    }, 120_000);

    it('refuses a request queued behind a removal that succeeds, creates no vault for it, and lets the user sign in again afresh', async () => {
        let release!: () => void;
        let reached!: () => void;
        let arrived!: () => void;
        const gate = new Promise<void>(go => { release = go; });
        const revoking = new Promise<void>(go => { reached = go; });
        const queued = new Promise<void>(go => { arrived = go; });
        const slow = serviceApp(service, vaultsWith({
            revokeDID: async did => {
                reached();
                await gate;

                return service.revokeDID(did);
            },
        }));
        // Says when the write has arrived, with its body already read, on its way to the user's queue.
        const site = express()
            .use(express.json())
            .use((req, _res, next) => { if (req.method === 'PUT') arrived(); next(); })
            .use(slow);
        const [agent, other] = [await signIn(alice, site), await signIn(alice, site)];

        await agent.post('/api/v1/feeds').send(feedOf([bobDid]));

        const removing = agent.delete('/api/v1/settings').then(answer => answer);

        await revoking;

        const writing = other.put('/api/v1/settings/preferences').send({ theme: 'dark' }).then(answer => answer);

        await queued;
        for (let turn = 0; turn < 10; turn += 1) {
            await new Promise(resolve => setImmediate(resolve));
        }
        release();

        const [removed, written] = await Promise.all([removing, writing]);

        expect(removed.body).toBe(true);
        expect([written.status, written.body]).toStrictEqual([401, { error: 'not signed in' }]);
        expect(await service.getAlias(settingsAlias(aliceDid))).toBeNull();

        const again = await signIn(alice, site);

        expect((await again.get('/api/v1/settings/preferences')).body).toStrictEqual({});
        expect((await again.get('/api/v1/feeds')).body).toStrictEqual({ feeds: [], current: null });
    }, 120_000);

    it('revokes the settings vault before removing its alias, and clears an alias left naming it on a retry or the next sign-in', async () => {
        let refuse = false;
        const failing = serviceApp(service, vaultsWith({ removeAlias: async alias => (refuse ? false : service.removeAlias(alias)) }));

        // The alias is not removed after the settings vault is revoked; a retry finishes.
        const agent = await signIn(alice, failing);

        await agent.post('/api/v1/feeds').send(feedOf([bobDid]));

        const first = (await service.getAlias(settingsAlias(aliceDid)))!;

        refuse = true;
        expect((await agent.delete('/api/v1/settings')).status).toBe(502);
        expect((await service.resolveDID(first)).didDocumentMetadata?.deactivated).toBe(true);
        expect(await service.getAlias(settingsAlias(aliceDid))).toBe(first);
        refuse = false;
        expect((await agent.delete('/api/v1/settings')).body).toBe(true);
        expect(await service.getAlias(settingsAlias(aliceDid))).toBeNull();

        // The same state, met by an ordinary sign-in instead of a retry.
        const next = await signIn(alice, failing);

        await next.post('/api/v1/feeds').send(feedOf([]));

        const second = (await service.getAlias(settingsAlias(aliceDid)))!;

        refuse = true;
        expect((await next.delete('/api/v1/settings')).status).toBe(502);
        refuse = false;
        expect((await (await signIn(alice, failing)).get('/api/v1/feeds')).body).toStrictEqual({ feeds: [], current: null });
        expect([first, second]).not.toContain(await service.getAlias(settingsAlias(aliceDid)));
        expect((await service.resolveDID(second)).didDocumentMetadata?.deactivated).toBe(true);
    }, 120_000);

    it('lets an author on the site\'s block lists remove what the service keeps about them', async () => {
        const agent = await signIn(alice);
        const home = (await agent.post('/api/v1/feeds').send(feedOf([]))).body.did;
        const vault = (await service.getAlias(settingsAlias(aliceDid)))!;

        blockedDids.add(aliceDid);
        expect((await agent.delete('/api/v1/settings')).body).toBe(true);
        expect((await service.resolveDID(home)).didDocumentMetadata?.deactivated).toBe(true);
        expect((await service.resolveDID(vault)).didDocumentMetadata?.deactivated).toBe(true);
        expect(await service.getAlias(settingsAlias(aliceDid))).toBeNull();
    }, 120_000);
});

describe('seen state', () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 10, 2, 0, minute)).toISOString();
    const entries = (from: number, count: number): [string, string][] =>
        Array.from({ length: count }, (_, index) => [`did:cid:bagaaieraseen${from + index}`, at(from + index)]);

    it('takes seen state in bulk and gives it back', async () => {
        const agent = await signIn(alice);

        expect((await agent.get('/api/v1/settings/seen')).body).toStrictEqual({ notifications: { seen: [] }, timeline: { seen: [] } });

        const sent = { notifications: { seen: entries(0, 300), cutoff: at(-5) }, timeline: { seen: entries(1000, 200) } };

        expect((await agent.post('/api/v1/settings/seen').send(sent)).body).toStrictEqual(sent);
        expect((await agent.get('/api/v1/settings/seen')).body).toStrictEqual(sent);
        // Nothing else in the settings changed.
        expect((await agent.get('/api/v1/feeds')).body).toStrictEqual({ feeds: [], current: null });
    }, 120_000);

    it('merges what two browsers write at once, so that neither undoes the other', async () => {
        const [one, other] = [await signIn(alice), await signIn(alice)];

        await Promise.all([
            one.post('/api/v1/settings/seen').send({ notifications: { seen: entries(0, 3) } }),
            other.post('/api/v1/settings/seen').send({ notifications: { seen: entries(2, 3) }, timeline: { seen: entries(10, 1), cutoff: at(-1) } }),
        ]);

        const { body } = await one.get('/api/v1/settings/seen');

        expect(body.notifications.seen.map(([did]: [string]) => did).sort()).toStrictEqual(entries(0, 5).map(([did]) => did).sort());
        expect(body.timeline).toStrictEqual({ seen: entries(10, 1), cutoff: at(-1) });

        // The later cutoff wins.
        await other.post('/api/v1/settings/seen').send({ timeline: { seen: [], cutoff: at(-3) } });
        expect((await one.get('/api/v1/settings/seen')).body.timeline.cutoff).toBe(at(-1));
    }, 120_000);

    it('keeps the later time of an entry seen twice', async () => {
        const agent = await signIn(alice);
        const [[did, first]] = entries(0, 1);

        await agent.post('/api/v1/settings/seen').send({ notifications: { seen: [[did, first]] } });
        await agent.post('/api/v1/settings/seen').send({ notifications: { seen: [[did, at(50)]] } });
        expect((await agent.get('/api/v1/settings/seen')).body.notifications).toStrictEqual({ seen: [[did, at(50)]] });

        await agent.post('/api/v1/settings/seen').send({ notifications: { seen: [[did, first]] } });
        expect((await agent.get('/api/v1/settings/seen')).body.notifications).toStrictEqual({ seen: [[did, at(50)]] });
    }, 120_000);

    it(`keeps the newest ${SEEN_LIMIT} entries, and counts everything up to the newest one dropped as seen`, async () => {
        const agent = await signIn(alice);

        await agent.post('/api/v1/settings/seen').send({ notifications: { seen: entries(0, 450) } });

        const { body } = await agent.post('/api/v1/settings/seen').send({ notifications: { seen: entries(450, 100) } });

        expect(body.notifications.seen).toHaveLength(SEEN_LIMIT);
        expect(body.notifications.cutoff).toBe(at(49));
        expect(new Set(body.notifications.seen.map(([did]: [string]) => did))).toStrictEqual(new Set(entries(50, 500).map(([did]) => did)));
        expect((await agent.get('/api/v1/settings/seen')).body).toStrictEqual(body);
    }, 120_000);

    it('refuses seen state of the wrong shape', async () => {
        const agent = await signIn(alice);

        for (const sent of [{ notifications: [] }, { timeline: { seen: [['not a DID', at(0)]] } }, { timeline: { seen: [], cutoff: 5 } }]) {
            expect((await agent.post('/api/v1/settings/seen').send(sent)).status).toBe(400);
        }
    }, 120_000);
});
