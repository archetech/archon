import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import { MemeplexIndex, grantLink, parseGrantLink, readGrantRequest, validateGrantRequest } from '@didcid/memeplex';
import { IndexerClient, IndexerError, MemeplexClient, allows, liveGrants, usable } from '@didcid/memeplex/client';
import type { ClientGatekeeper, UsableGrant } from '@didcid/memeplex/client';
import { Sync } from '../../services/memeplex-indexer/src/sync.ts';
import { createIndexerApp } from '../../services/memeplex-indexer/src/api.ts';

// The client library, and with it the whole flow of
// docs/plans/memeplex-reference-1436.md, "Grant request flow": a client asks for
// a grant with a link, a wallet grants it, the client finds the grant and
// publishes, and a reader sees the result through the indexer's HTTP views. The
// Gatekeeper, the Keymasters, the indexer and its server are the real ones; the
// chain is the test, which anchors what is queued as a mediator does.

const REGISTRY = 'BTC:mainnet';
const blockTime = (block: number) => new Date(Date.UTC(2026, 10, 2, 0, block)).toISOString();

let gatekeeper: Gatekeeper;
let wallet: Keymaster;
let userDid: string;
let client: MemeplexClient;
let clientKeymaster: Keymaster;
let index: MemeplexIndex;
let sync: Sync;
let server: Server;
let indexer: IndexerClient;
let block: number;

async function anchor(registry = REGISTRY) {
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
    await sync.poll();
}

// What a wallet does with a grant link: resolve the request it names and create
// the grant it asks for, as a wallet does.
async function grantFrom(link: string, keymaster = wallet, more: Record<string, unknown> = {}): Promise<string> {
    const read = readGrantRequest(await keymaster.resolveDID(parseGrantLink(link)!) as never);

    if ('error' in read) {
        throw new Error(read.error);
    }

    const { actions, expiresAt } = read.request;

    return keymaster.createAsset({
        memeplexGrant: { v: 1, client: read.client, request: read.did, ...(actions ? { actions } : {}), ...(expiresAt ? { expiresAt } : {}), ...more },
    }, { registry: REGISTRY });
}

async function keymasterFor(name: string) {
    const made = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: name });

    await made.loadOrCreateWallet();

    return { keymaster: made, did: await made.createId(name, { registry: 'hyperswarm' }) };
}

beforeEach(async () => {
    block = 0;
    gatekeeper = new Gatekeeper({
        db: new DbJsonMemory('client'), ipfs: new MemoryClient(), registries: ['hyperswarm', REGISTRY, 'ZEC:mainnet'],
        console: { log: () => undefined, error: () => undefined, time: () => undefined, timeEnd: () => undefined } as never,
    });
    ({ keymaster: wallet, did: userDid } = await keymasterFor('alice'));
    ({ keymaster: clientKeymaster } = await keymasterFor('memepool'));

    const reading: ClientGatekeeper = {
        queryDocs: where => gatekeeper.queryDocs(where),
        resolveVersions: async dids => JSON.parse(JSON.stringify(await gatekeeper.resolveVersions(dids))),
    };

    client = new MemeplexClient({ keymaster: clientKeymaster, gatekeeper: reading, identity: 'memepool' });

    index = new MemeplexIndex();
    sync = new Sync({
        index,
        gatekeeper: {
            getDIDs: () => gatekeeper.getDIDs() as Promise<string[]>,
            listChanges: options => gatekeeper.listChanges(options),
            queryDocs: where => gatekeeper.queryDocs(where),
            resolveVersions: reading.resolveVersions,
        },
    });
    await sync.poll();

    const app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version: { version: 'test', commit: 'test' } });

    server = await new Promise<Server>(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    indexer = new IndexerClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
});

afterEach(async () => {
    await new Promise(resolve => server.close(resolve));
});

it('asks for a grant by creating a request a wallet resolves, and gives the link that names it', async () => {
    const first = await client.requestGrant({ name: 'Memepool', registries: [REGISTRY], actions: ['memeplex:post', 'memeplex:reply'] });
    const second = await client.requestGrant({ name: 'Memepool', registries: [REGISTRY] });

    expect(first.request).toStrictEqual({ v: 1, name: 'Memepool', actions: ['memeplex:post', 'memeplex:reply'], registries: [REGISTRY] });
    expect(validateGrantRequest(first.request)).toBe('valid');
    expect(first.link).toBe(grantLink(first.did));
    expect(second.did).not.toBe(first.did);

    // A wallet reads what is asked, and who asks, from the request as resolved.
    const resolved = await wallet.resolveDID(first.did);

    expect(readGrantRequest(resolved as never)).toStrictEqual({ did: first.did, client: await client.did(), request: first.request });
    expect(resolved.didDocumentRegistration).toMatchObject({ type: 'asset', registry: 'hyperswarm' });
    expect(Date.parse(resolved.didDocumentRegistration!.validUntil!)).toBeGreaterThan(Date.now() + 50 * 60_000);
    expect(Date.parse(resolved.didDocumentRegistration!.validUntil!)).toBeLessThanOrEqual(Date.now() + 60 * 60_000);

    await expect(client.requestGrant({ name: 'Memepool', registries: ['BTC:signet'] })).rejects.toThrow('not a valid grant request: schema');

    // A Gatekeeper as it is, with no adapter, is what the client reads from.
    const direct = new MemeplexClient({ keymaster: clientKeymaster, gatekeeper, identity: 'memepool' });
    expect(await direct.did()).toBe(await client.did());
});

it('does not take a request as its controller\'s once it has changed', async () => {
    const { did } = await client.requestGrant({ name: 'Memepool', registries: [REGISTRY] });
    const { keymaster: mallory, did: malloryDid } = await keymasterFor('mallory');

    // Anyone can make a request and hand it to an identity that signed nothing.
    const forged = await mallory.createAsset({ memeplexGrantRequest: { v: 1, name: 'Memepool', registries: [REGISTRY] } }, { registry: 'hyperswarm' });

    expect(readGrantRequest(await wallet.resolveDID(forged) as never)).toMatchObject({ client: malloryDid });
    await mallory.transferAsset(forged, await client.did());
    expect(readGrantRequest(await wallet.resolveDID(forged) as never)).toStrictEqual({ error: 'changed' });

    await clientKeymaster.mergeData(did, { note: 'edited' });
    expect(readGrantRequest(await wallet.resolveDID(did) as never)).toStrictEqual({ error: 'changed' });

    await clientKeymaster.revokeDID(did);
    expect(readGrantRequest(await wallet.resolveDID(did) as never)).toStrictEqual({ error: 'deactivated' });
    expect(readGrantRequest(await wallet.resolveDID(await client.did()) as never)).toStrictEqual({ error: 'not-an-asset' });
    expect(readGrantRequest(undefined)).toStrictEqual({ error: 'not-found' });
});

it('carries a user from a grant link to a thread a reader sees', async () => {
    const { did: request, link } = await client.requestGrant({ name: 'Memepool', registries: [REGISTRY] });

    expect(await client.findGrants(request)).toStrictEqual([]);

    const grantDid = await grantFrom(link);

    // Created, and not yet anchored: found, and not to be published under.
    let found = await client.findGrants(request);
    expect(found).toMatchObject([{ did: grantDid, grant: { status: 'pending', user: userDid } }]);
    expect(usable(found)).toBeUndefined();

    await anchor();
    found = await client.findGrants(request);
    const grant = usable(found)!;
    expect(grant).toStrictEqual({ did: grantDid, user: userDid, registry: REGISTRY });
    expect(allows(grant, 'rating')).toBe(true);

    const post = await client.publish(grant, { kind: 'post', text: 'Every post is a DID.' });
    expect((await client.publication(post)).state).toBe('pending');
    expect(await indexer.publication(post)).toBeUndefined();

    await anchor();
    const published = await client.publication(post);
    expect(published).toMatchObject({ state: 'published', memeplex: { kind: 'post', author: userDid, text: 'Every post is a DID.' } });
    expect(await indexer.publication(post)).toEqual({ ...JSON.parse(JSON.stringify(published)), related: [], publishedIn: [] });

    const reply = await client.publish(grant, {
        kind: 'reply', target: post, targetVersion: published.versions[0].opid, text: 'And so is every reply.',
    });
    await anchor();

    expect(await indexer.ready()).toBe(true);
    expect((await indexer.thread(post)).map(each => [each.publication.did, each.depth])).toStrictEqual([[reply, 1]]);
    const timeline = await indexer.timeline([userDid]);
    expect(timeline.total).toBe(2);
    expect(timeline.publications.map(each => each.did)).toStrictEqual([reply, post]);
    expect((await indexer.timeline([userDid], { limit: 1, offset: 1 })).publications.map(each => each.did)).toStrictEqual([post]);
    // The user's own reply is not activity on their post.
    expect(await indexer.activity(userDid)).toEqual({ total: 0, publications: [] });

    // Asked with labellers, each publication carries the word tags they applied.
    await client.publish(grant, { kind: 'tag', target: post, targetVersion: published.versions[0].opid, tag: 'spam' });
    await anchor();
    const labels = [{ tag: 'spam', author: userDid }];
    expect((await indexer.publication(post, { labellers: [userDid] }))!.labels).toEqual(labels);
    expect((await indexer.publication(post))!.labels).toBeUndefined();
    expect((await indexer.timeline([userDid], { labellers: [userDid] })).publications.map(each => each.labels))
        .toEqual([[], labels]);
    expect((await indexer.thread(post, { labellers: ['did:cid:someone-else', userDid] }))[0].publication.labels).toEqual([]);
    expect(await indexer.activity(userDid, { labellers: [userDid] })).toEqual({ total: 0, publications: [] });

    await client.edit(post, grant, { kind: 'post', text: 'Every post is a DID, and so is every reply.' });
    await anchor();
    expect(await indexer.publication(post)).toMatchObject({ state: 'published', current: 1, memeplex: { text: 'Every post is a DID, and so is every reply.' } });

    await client.withdraw(reply, grant);
    await anchor();
    expect(await indexer.publication(reply)).toMatchObject({ state: 'withdrawn' });
    expect((await indexer.timeline([userDid])).publications.map(each => each.did)).toStrictEqual([post]);
}, 120_000);

it('withdraws an object whose creation is not anchored, which is then never published', async () => {
    const { did: request, link } = await client.requestGrant({ name: 'Memepool', registries: [REGISTRY] });
    await grantFrom(link);
    await anchor();
    const grant = usable(await client.findGrants(request))!;
    const post = await client.publish(grant, { kind: 'post', text: 'A post to respond to.' });
    await anchor();
    const about = { target: post, targetVersion: (await client.publication(post)).versions[0].opid };

    // Each is created and withdrawn while both wait in the queue, and the two are anchored together.
    const responses = [
        await client.publish(grant, { kind: 'tag', ...about, tag: '❤️' }),
        await client.publish(grant, { kind: 'rating', ...about, rating: 1, min: 0, max: 1 }),
        await client.publish(grant, { kind: 'post', ...about }),
    ];

    for (const did of responses) {
        expect((await client.publication(did)).state).toBe('pending');
        await client.withdraw(did, grant);
    }
    expect((await gatekeeper.getQueue(REGISTRY)).length).toBe(2 * responses.length);
    await anchor();

    const view = async (path: string) => (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1${path}`)).json();

    for (const did of responses) {
        // The node took the deletion of a DID whose creation it had not anchored.
        expect((await gatekeeper.resolveDID(did)).didDocumentMetadata).toMatchObject({ deactivated: true });
        expect((await client.publication(did)).state).toBe('withdrawn');
        expect(await indexer.publication(did)).toMatchObject({ state: 'withdrawn' });
    }
    expect((await indexer.timeline([userDid])).publications.map(each => each.did)).toStrictEqual([post]);
    expect(await view(`/tags/${encodeURIComponent(post)}`)).toStrictEqual([]);
    expect(await view(`/ratings/${encodeURIComponent(post)}`)).toMatchObject({ ratings: [] });
    expect(await view(`/boosts/${encodeURIComponent(post)}`)).toStrictEqual([]);
}, 120_000);

it('publishes nothing that counts once the user has revoked the grant', async () => {
    const { did: request, link } = await client.requestGrant({ name: 'Memepool', registries: [REGISTRY] });
    const grantDid = await grantFrom(link);
    await anchor();
    const grant = usable(await client.findGrants(request))!;

    const before = await client.publish(grant, { kind: 'post', text: 'Before.' });
    await anchor();
    expect(await wallet.revokeDID(grantDid)).toBe(true);
    await anchor();

    expect(usable(await client.findGrants(request))).toBeUndefined();

    const after = await client.publish(grant, { kind: 'post', text: 'After.' });
    await anchor();

    expect(await indexer.publication(before)).toMatchObject({ state: 'published' });
    expect(await indexer.publication(after)).toBeUndefined();
    expect((await client.publication(after)).state).toBe('none');
}, 120_000);

it('finds each grant made from a request, and takes none as its own when there are two', async () => {
    const { did: request, link } = await client.requestGrant({ name: 'Memepool', registries: [REGISTRY] });
    const { keymaster: other, did: otherDid } = await keymasterFor('mallory');

    const grantDid = await grantFrom(link);
    const otherGrant = await grantFrom(link, other);
    // A grant to this client from another request.
    await wallet.createAsset({ memeplexGrant: { v: 1, client: await client.did(), request: (await client.requestGrant({ name: 'Memepool', registries: [REGISTRY] })).did } }, { registry: REGISTRY });
    await anchor();

    const found = await client.findGrants(request);

    expect(found.map(each => [each.did, each.grant.status === 'valid' && each.grant.user]).sort())
        .toStrictEqual([[grantDid, userDid], [otherGrant, otherDid]].sort());
    expect(usable(found)).toBeUndefined();
    expect(usable(found.filter(each => each.grant.status === 'valid' && each.grant.user === userDid)))
        .toStrictEqual({ did: grantDid, user: userDid, registry: REGISTRY });
}, 120_000);

it('refuses to publish what is not a valid object, and what the grant does not allow is not attributed', async () => {
    const { did: request, link } = await client.requestGrant({ name: 'Memepool', registries: [REGISTRY], actions: ['memeplex:post'] });
    await grantFrom(link);
    await anchor();
    const grant = usable(await client.findGrants(request))!;

    await expect(client.publish(grant, { kind: 'post' })).rejects.toThrow('not a valid post: schema');
    await expect(client.publish(grant, { kind: 'essay', text: 'x' })).rejects.toThrow('not a valid essay: kind');

    const post = await client.publish(grant, { kind: 'post', text: 'Allowed.' });
    await anchor();
    const targetVersion = (await client.publication(post)).versions[0].opid;

    // Outside the grant's scope: refused before anything is created.
    expect(grant.actions).toStrictEqual(['memeplex:post']);
    await expect(client.publish(grant, { kind: 'reply', target: post, targetVersion, text: 'Not allowed.' }))
        .rejects.toThrow('the grant does not allow a reply');

    // And what a client publishes outside it anyway is not attributed.
    const reply = await clientKeymaster.createAsset({
        memeplex: { v: 1, kind: 'reply', author: grant.user, grant: grant.did, target: post, targetVersion, text: 'Not allowed.' },
    }, { registry: REGISTRY });
    await anchor();

    expect(await indexer.publication(post)).toMatchObject({ state: 'published' });
    expect(await indexer.publication(reply)).toBeUndefined();
}, 120_000);

it('states the grant\'s user and DID in what it publishes, whatever it is handed', async () => {
    const { did: request, link } = await client.requestGrant({ name: 'Memepool', registries: [REGISTRY] });
    await grantFrom(link);
    await anchor();
    const grant = usable(await client.findGrants(request))!;

    const post = await client.publish(grant, { kind: 'post', text: 'Mine.', author: 'did:cid:someoneelse', grant: 'did:cid:another', v: 7 });
    await anchor();

    expect(await indexer.publication(post)).toMatchObject({ state: 'published', memeplex: { v: 1, author: userDid, grant: grant.did } });
}, 120_000);

it('tells a missing publication from an indexer that is failing or is not one', async () => {
    const failing = new IndexerClient('http://indexer.invalid', async () => new Response('{}', { status: 503 }));
    const absent = new IndexerClient('http://indexer.invalid', async () => new Response('{}', { status: 404 }));

    await expect(failing.publication('did:cid:any')).rejects.toThrow('the indexer answered 503');
    expect(await indexer.publication('did:cid:bagaaieranothing')).toBeUndefined();
    await expect(absent.ready()).rejects.toThrow('the indexer answered 404');
    await expect(absent.timeline(['did:cid:any'])).rejects.toThrow('the indexer answered 404');
    await expect(absent.thread('did:cid:any')).rejects.toThrow('the indexer answered 404');
    await expect(absent.activity('did:cid:any')).rejects.toThrow('the indexer answered 404');
    await expect(absent.feeds('did:cid:any')).rejects.toThrow('the indexer answered 404');
    await expect(absent.boosts('did:cid:any')).rejects.toThrow('the indexer answered 404');
    await expect(absent.tags('did:cid:any')).rejects.toThrow('the indexer answered 404');
});

it('gives the status and body of an answer that is not a success, and tells a missing version from a missing publication', async () => {
    const failing = new IndexerClient('http://indexer.invalid', async () => Response.json({ error: 'the index is still being built' }, { status: 503 }));
    const refused = await failing.timeline(['did:cid:any']).catch(error => error);

    expect(refused).toBeInstanceOf(IndexerError);
    expect(refused).toMatchObject({ status: 503, body: { error: 'the index is still being built' } });

    for (const reader of [indexer, new IndexerClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, undefined, { post: true })]) {
        expect(await reader.publication('did:cid:bagaaieranothing', { versionId: 'bagaaieranosuchversion' })).toBeUndefined();
    }

    const noRevision = { error: 'no such attributed version in the history', reason: 'no-revision' };
    const revisions = new IndexerClient('http://indexer.invalid', async () => Response.json(noRevision, { status: 404 }));

    await expect(revisions.publication('did:cid:any', { versionId: 'bagaaieranosuchversion' })).rejects.toMatchObject({ status: 404, body: noRevision });
});

it('asks for an author\'s feeds with the limit and offset given', async () => {
    const asked: string[] = [];
    const recording = new IndexerClient('http://indexer.invalid/', async url => {
        asked.push(String(url));
        return new Response('{"total":0,"publications":[]}');
    });

    expect(await recording.feeds('did:cid:a', { limit: 10, offset: 20 })).toEqual({ total: 0, publications: [] });
    await recording.feeds('did:cid:b');
    expect(asked).toStrictEqual([
        'http://indexer.invalid/api/v1/feeds?author=did%3Acid%3Aa&limit=10&offset=20',
        'http://indexer.invalid/api/v1/feeds?author=did%3Acid%3Ab',
    ]);
});

it('publishes a feed under a grant that lists no actions, and reads it back from the indexer', async () => {
    const { did: request, link } = await client.requestGrant({ name: 'Memepool', registries: [REGISTRY] });
    await grantFrom(link);
    await anchor();
    const grant = usable(await client.findGrants(request))!;
    const content = { cid: 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy', type: 'application/json', bytes: 120 };

    const feed = await client.publish(grant, { kind: 'feed', title: 'Researchers', content });
    await expect(client.publish(grant, { kind: 'feed', title: 'No lists' })).rejects.toThrow('not a valid feed: schema');
    await anchor();

    expect(await indexer.publication(feed)).toMatchObject({ state: 'published', memeplex: { kind: 'feed', title: 'Researchers', content } });
    expect(await indexer.feeds(userDid)).toMatchObject({ total: 1, publications: [{ did: feed }] });
    expect(await indexer.timeline([userDid])).toEqual({ total: 0, publications: [] });
}, 120_000);

it('asks for activity with the author, kinds, limit and offset given', async () => {
    const asked: string[] = [];
    const recording = new IndexerClient('http://indexer.invalid/', async url => {
        asked.push(String(url));
        return new Response('{"total":0,"publications":[]}');
    });

    expect(await recording.activity('did:cid:a', { kinds: ['reply', 'tag'], limit: 10, offset: 20 })).toEqual({ total: 0, publications: [] });
    await recording.activity('did:cid:b');
    expect(asked).toStrictEqual([
        'http://indexer.invalid/api/v1/activity?author=did%3Acid%3Aa&kind=reply&kind=tag&limit=10&offset=20',
        'http://indexer.invalid/api/v1/activity?author=did%3Acid%3Ab',
    ]);
});

it('names hidden authors and hiding labels in a read\'s query, and only when there are some', async () => {
    const asked: string[] = [];
    const recording = new IndexerClient('http://indexer.invalid/', async url => {
        asked.push(String(url));
        return new Response('[]');
    });

    await recording.thread('did:cid:t', { labellers: ['did:cid:l'], hides: ['did:cid:h1', 'did:cid:h2'], hideLabels: ['spam', 'nsfw'] });
    await recording.timeline(['did:cid:a'], { hides: ['did:cid:h'], limit: 5 });
    await recording.publication('did:cid:p', { hides: [], hideLabels: [] });
    expect(asked).toStrictEqual([
        'http://indexer.invalid/api/v1/threads/did%3Acid%3At?labellers=did%3Acid%3Al&hides=did%3Acid%3Ah1%2Cdid%3Acid%3Ah2&hideLabels=spam%2Cnsfw',
        'http://indexer.invalid/api/v1/timeline?author=did%3Acid%3Aa&hides=did%3Acid%3Ah&limit=5',
        'http://indexer.invalid/api/v1/publications/did%3Acid%3Ap',
    ]);
});

it('sends a read\'s lists in a POST body when asked to, and gets the same answer as by query', async () => {
    const sent: { url: string; method?: string; body?: unknown }[] = [];
    const posting = new IndexerClient('http://indexer.invalid/', async (url, init) => {
        sent.push({ url: String(url), method: init?.method, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
        return new Response('{"total":0,"publications":[]}');
    }, { post: true });

    await posting.activity('did:cid:a', { kinds: ['reply'], limit: 10, offset: 20, hides: ['did:cid:h'] });
    await posting.timeline(['did:cid:a', 'did:cid:b'], { labellers: ['did:cid:l'], hideLabels: ['spam'], hides: [] });
    expect(sent).toStrictEqual([
        { url: 'http://indexer.invalid/api/v1/activity', method: 'POST', body: { authors: ['did:cid:a'], hides: ['did:cid:h'], kind: ['reply'], limit: 10, offset: 20 } },
        { url: 'http://indexer.invalid/api/v1/timeline', method: 'POST', body: { authors: ['did:cid:a', 'did:cid:b'], labellers: ['did:cid:l'], hideLabels: ['spam'] } },
    ]);

    // Against a real indexer, a POST read answers as the same read by query.
    const byPost = new IndexerClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, undefined, { post: true });

    expect(await byPost.timeline([userDid], { hides: ['did:cid:someone'] })).toStrictEqual(await indexer.timeline([userDid], { hides: ['did:cid:someone'] }));
    expect(await byPost.publication('did:cid:bagaaieranothing')).toBeUndefined();
}, 60_000);

it('asks for the relations stated to an object, by query or in a POST body, and reads them from a real indexer', async () => {
    const asked: { url: string; body?: unknown }[] = [];
    const reader = (post: boolean) => new IndexerClient('http://indexer.invalid/', async (url, init) => {
        asked.push({ url: String(url), ...(init?.body === undefined ? {} : { body: JSON.parse(String(init.body)) }) });
        return new Response('{"total":0,"publications":[]}');
    }, { post });

    await reader(false).relations('did:cid:t', { relation: 'corrects', hides: ['did:cid:h'], limit: 5, offset: 10 });
    await reader(false).relations('did:cid:t');
    await reader(true).relations('did:cid:t', { relation: 'uses', labellers: ['did:cid:l'] });
    expect(asked).toStrictEqual([
        { url: 'http://indexer.invalid/api/v1/relations/did%3Acid%3At?hides=did%3Acid%3Ah&limit=5&offset=10&relation=corrects' },
        { url: 'http://indexer.invalid/api/v1/relations/did%3Acid%3At' },
        { url: 'http://indexer.invalid/api/v1/relations/did%3Acid%3At', body: { labellers: ['did:cid:l'], relation: 'uses' } },
    ]);

    const { did: request, link } = await client.requestGrant({ name: 'Memepool', registries: [REGISTRY] });
    await grantFrom(link);
    await anchor();
    const grant = usable(await client.findGrants(request))!;
    const original = await client.publish(grant, { kind: 'post', text: 'An original.' });
    await anchor();
    const targetVersion = (await client.publication(original)).versions[0].opid;
    const translation = await client.publish(grant, { kind: 'post', text: 'Une traduction.', relations: [{ relation: 'translation-of', target: original, targetVersion }] });
    await anchor();

    const byPost = new IndexerClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, undefined, { post: true });
    const stated = [{ relation: 'translation-of', targetVersion }];

    expect(await indexer.relations(original)).toMatchObject({ total: 1, publications: [{ did: translation, stated }] });
    expect(await byPost.relations(original, { relation: 'translation-of' })).toStrictEqual(await indexer.relations(original, { relation: 'translation-of' }));
    expect((await indexer.publication(original))!.related).toEqual([{ relation: 'translation-of', did: translation, targetVersion }]);
}, 120_000);

it('refuses an edit that would change what an object is', async () => {
    const { did: request, link } = await client.requestGrant({ name: 'Memepool', registries: [REGISTRY] });
    await grantFrom(link);
    await anchor();
    const grant = usable(await client.findGrants(request))!;
    const post = await client.publish(grant, { kind: 'post', text: 'First.' });
    const other = await client.publish(grant, { kind: 'post', text: 'Second.' });
    await anchor();
    const targetVersion = (await client.publication(post)).versions[0].opid;
    const reply = await client.publish(grant, { kind: 'reply', target: post, targetVersion, text: 'A reply.' });
    await anchor();

    await expect(client.edit(reply, grant, { kind: 'reply', target: other, targetVersion, text: 'Moved.' })).rejects.toThrow('cannot change an object\'s target');
    await expect(client.edit(post, grant, { kind: 'reply', target: other, targetVersion, text: 'Now a reply.' })).rejects.toThrow('cannot change an object\'s kind');
    await expect(client.edit(post, { ...grant, did: other }, { kind: 'post', text: 'Another grant.' })).rejects.toThrow('cannot change an object\'s grant');
    await expect(client.edit(grant.did, grant, { kind: 'post', text: 'Not an object.' })).rejects.toThrow('is not a published object');

    await client.edit(reply, grant, { kind: 'reply', target: post, targetVersion, text: 'A better reply.' });
    await anchor();
    expect(await indexer.publication(reply)).toMatchObject({ state: 'published', current: 1, memeplex: { text: 'A better reply.' } });
}, 120_000);

it('publishes, edits and withdraws under the author\'s own key, with no grant', async () => {
    // A client whose identity is the author.
    const own = new MemeplexClient({ keymaster: wallet, gatekeeper, identity: 'alice' });

    await expect(own.publishOwn('hyperswarm', { kind: 'post', text: 'Not on a chain.' })).rejects.toThrow('not a registry an object may be published on');
    await expect(own.publishOwn(REGISTRY, { kind: 'post' })).rejects.toThrow('not a valid post: schema');

    const post = await own.publishOwn(REGISTRY, { kind: 'post', text: 'My own.', author: 'did:cid:someoneelse', grant: 'did:cid:another', v: 7 });
    expect((await own.publication(post)).state).toBe('pending');
    await anchor();

    const published = await own.publication(post);
    expect(published).toMatchObject({ state: 'published', memeplex: { v: 1, kind: 'post', author: userDid, text: 'My own.' } });
    expect(published.memeplex).not.toHaveProperty('grant');
    expect(await indexer.publication(post)).toEqual({ ...JSON.parse(JSON.stringify(published)), related: [], publishedIn: [] });
    expect((await indexer.timeline([userDid])).publications.map(each => each.did)).toStrictEqual([post]);

    // No grant means no scope: any kind is the author's to publish.
    const targetVersion = published.versions[0].opid;
    const rating = await own.publishOwn(REGISTRY, { kind: 'rating', target: post, targetVersion, rating: 5, min: 1, max: 5 });

    await expect(own.editOwn(post, { kind: 'reply', target: post, targetVersion, text: 'Now a reply.' })).rejects.toThrow('cannot change an object\'s kind');
    await own.editOwn(post, { kind: 'post', text: 'My own, edited.', grant: 'did:cid:another' });
    await anchor();

    expect(await indexer.publication(post)).toMatchObject({ state: 'published', current: 1, memeplex: { text: 'My own, edited.' } });
    expect((await indexer.publication(post))!.memeplex).not.toHaveProperty('grant');
    expect(await indexer.publication(rating)).toMatchObject({ state: 'published', memeplex: { author: userDid, rating: 5 } });

    await own.withdrawOwn(rating);
    await anchor();
    expect(await indexer.publication(rating)).toMatchObject({ state: 'withdrawn' });
}, 120_000);

it('lets its holder change an object that has a version the verifier does not attribute, and the change counts for nothing', async () => {
    const own = new MemeplexClient({ keymaster: wallet, gatekeeper, identity: 'alice' });
    const post = await own.publishOwn(REGISTRY, { kind: 'post', text: 'My own.' });
    await anchor();
    // An update that adds a target ends attribution for every later version.
    await wallet.mergeData(post, { memeplex: { v: 1, kind: 'post', author: userDid, text: 'My own.', target: post } });
    await anchor();
    expect((await own.publication(post)).versions.map(each => each.outcome)).toStrictEqual(['attributed', 'unattributed']);

    // What an edit checks is the creation it would change, not the version before it.
    await own.editOwn(post, { kind: 'post', text: 'Edited.' });
    await anchor();

    expect((await own.publication(post)).versions.map(each => each.outcome)).toStrictEqual(['attributed', 'unattributed', 'unattributed']);
    expect(await indexer.publication(post)).toMatchObject({ state: 'published', current: 0, memeplex: { text: 'My own.' } });
    await expect(own.handOver(post)).rejects.toThrow('already');
}, 120_000);

it('does not change under its own key an object published under a grant, nor one published under another key', async () => {
    const { did: request, link } = await client.requestGrant({ name: 'Memepool', registries: [REGISTRY] });
    await grantFrom(link);
    await anchor();
    const grant = usable(await client.findGrants(request))!;
    const granted = await client.publish(grant, { kind: 'post', text: 'Through a client.' });
    const own = new MemeplexClient({ keymaster: wallet, gatekeeper, identity: 'alice' });
    const mine = await own.publishOwn(REGISTRY, { kind: 'post', text: 'My own.' });
    await anchor();

    await expect(own.editOwn(granted, { kind: 'post', text: 'Taken over.' })).rejects.toThrow('is not held under this identity\'s own key');
    await expect(own.withdrawOwn(granted)).rejects.toThrow('is not held under this identity\'s own key');
    // The client cannot change what the author published under their own key.
    await expect(client.edit(mine, grant, { kind: 'post', text: 'Taken over.' })).rejects.toThrow('cannot change an object\'s grant');
    await expect(client.withdraw(mine, grant)).rejects.toThrow('is not held under this grant');
    await expect(client.withdrawOwn(mine)).rejects.toThrow('is not held under this identity\'s own key');
    // An object that names the author but was created under another key and
    // transferred to the author is never attributed. The key that created it
    // does not hold it after the transfer, so cannot change it; the author
    // holds it, and a change the author makes counts for nothing.
    const forged = await clientKeymaster.createAsset({ memeplex: { v: 1, kind: 'post', author: userDid, text: 'Not hers.' } }, { registry: REGISTRY });
    await clientKeymaster.transferAsset(forged, userDid);
    await anchor();
    await expect(client.handOver(forged)).rejects.toThrow('is not held by this client');
    await expect(client.editOwn(forged, { kind: 'post', text: 'Taken back.' })).rejects.toThrow('is not held under this identity\'s own key');
    await own.editOwn(forged, { kind: 'post', text: 'Adopted.' });
    await anchor();
    expect(await own.publication(forged)).toMatchObject({ state: 'none' });
    expect(await indexer.publication(forged)).toBeUndefined();

    expect(await indexer.publication(granted)).toMatchObject({ state: 'published', current: 0 });
    expect(await indexer.publication(mine)).toMatchObject({ state: 'published', current: 0 });
}, 120_000);

it('does not take an expired grant as one to publish under', async () => {
    const { did: request, link } = await client.requestGrant({ name: 'Memepool', registries: [REGISTRY], expiresAt: '2027-01-01T00:00:00Z' });
    await grantFrom(link);
    await anchor();
    const found = await client.findGrants(request);

    expect(usable(found, new Date('2026-12-31T23:59:59Z'))).toMatchObject({ expiresAt: '2027-01-01T00:00:00Z' });
    expect(usable(found, new Date('2027-01-01T00:00:00Z'))).toBeUndefined();
}, 120_000);

it('orders the grants in force by when they were anchored, across chains', () => {
    const valid = (did: string, registry: string, block: number, time: string) => ({
        did,
        grant: { status: 'valid' as const, user: 'did:cid:user', client: 'did:cid:client', registry, versions: [{ position: { block, time } }], pending: 0 },
    });
    const found = [
        valid('did:cid:b', 'BTC:mainnet', 920_000, '2026-11-02T00:00:00Z'),
        valid('did:cid:a', 'ETH:mainnet', 23_000_000, '2026-11-01T00:00:00Z'),
        valid('did:cid:c', 'BTC:mainnet', 920_000, '2026-11-02T00:00:00Z'),
    ];

    expect(liveGrants(found).map(each => each.did)).toStrictEqual(['did:cid:a', 'did:cid:b', 'did:cid:c']);
    // A grant that does not expire says nothing of when.
    expect(liveGrants(found).some(each => 'expiresAt' in each)).toBe(false);
    expect(usable(found)).toBeUndefined();
});

it('lets a scope allow the core kinds it lists, all of them when it lists none, and no other kind', () => {
    expect(allows({}, 'post')).toBe(true);
    expect(allows({}, 'paper')).toBe(true);
    expect(allows({}, 'rating')).toBe(true);
    expect(allows({}, 'essay')).toBe(false);
    expect(allows({}, 'toString')).toBe(false);
    expect(allows({ actions: ['memeplex:post'] }, 'paper')).toBe(true);
    expect(allows({ actions: ['memeplex:post'] }, 'reply')).toBe(false);
    expect(allows({ actions: [] }, 'post')).toBe(false);
});

it('lets a scope that lists no actions or lists the feed action allow a feed, and no other scope', () => {
    expect(allows({}, 'feed')).toBe(true);
    expect(allows({ actions: ['memeplex:feed'] }, 'feed')).toBe(true);
    expect(allows({ actions: ['memeplex:feed'] }, 'post')).toBe(false);
    expect(allows({ actions: ['memeplex:post', 'memeplex:reply', 'memeplex:rate', 'memeplex:tag'] }, 'feed')).toBe(false);
});

it('hands an object to its author, whose own key then edits and withdraws it, even after the grant was revoked', async () => {
    const { did: request, link } = await client.requestGrant({ name: 'Memepool', registries: [REGISTRY] });
    const grantDid = await grantFrom(link);
    await anchor();
    const grant = usable(await client.findGrants(request))!;
    const post = await client.publish(grant, { kind: 'post', text: 'Through a client.' });
    const kept = await client.publish(grant, { kind: 'post', text: 'Kept by the client.' });
    await anchor();
    const own = new MemeplexClient({ keymaster: wallet, gatekeeper, identity: 'alice' });

    await expect(own.editOwn(post, { kind: 'post', text: 'Not yet hers.' })).rejects.toThrow('is not held under this identity\'s own key');
    await expect(own.handOver(post)).rejects.toThrow('is not held by this client');

    expect(await wallet.revokeDID(grantDid)).toBe(true);
    await anchor();
    await client.handOver(post);
    await anchor();

    expect(await indexer.publication(post)).toMatchObject({ state: 'published', current: 1, memeplex: { author: userDid, text: 'Through a client.' } });
    expect((await indexer.publication(post))!.memeplex).not.toHaveProperty('grant');
    expect(await client.grantOf(post)).toBeUndefined();
    await expect(client.edit(post, grant, { kind: 'post', text: 'Not the client\'s.' })).rejects.toThrow('cannot change an object\'s grant');
    await expect(client.withdraw(post, grant)).rejects.toThrow('is not held under this grant');
    // A revoked grant is not one to hand an object to.
    await expect(client.handOver(kept, grantDid)).rejects.toThrow('is not a grant in force');

    await own.editOwn(post, { kind: 'post', text: 'Edited by its author.' });
    await anchor();
    expect(await indexer.publication(post)).toMatchObject({ state: 'published', current: 2, memeplex: { text: 'Edited by its author.' } });
    expect((await indexer.timeline([userDid])).publications.map(each => each.did)).toContain(post);

    await own.withdrawOwn(post);
    await anchor();
    expect(await indexer.publication(post)).toMatchObject({ state: 'withdrawn' });
}, 120_000);

it('hands an object to another client of the author\'s, and from the author\'s own key to a client', async () => {
    const { did: request, link } = await client.requestGrant({ name: 'Memepool', registries: [REGISTRY] });
    await grantFrom(link);
    const { keymaster: otherKeymaster } = await keymasterFor('reader');
    const other = new MemeplexClient({ keymaster: otherKeymaster, gatekeeper, identity: 'reader' });
    const { did: otherRequest, link: otherLink } = await other.requestGrant({ name: 'Reader', registries: [REGISTRY] });
    const otherGrant = await grantFrom(otherLink);
    const { keymaster: mallory } = await keymasterFor('mallory');
    const forged = await grantFrom(otherLink, mallory);
    await anchor();
    const grant = usable(await client.findGrants(request))!;
    const theirs = usable(await other.findGrants(otherRequest).then(found => found.filter(each => each.did === otherGrant)))!;
    const post = await client.publish(grant, { kind: 'post', text: 'Through one client.' });
    await anchor();

    await expect(client.handOver(post, forged)).rejects.toThrow('is not a grant from the object\'s author');
    await expect(client.handOver(post, grant.did)).rejects.toThrow('already');
    const waiting = await grantFrom(otherLink);
    await expect(client.handOver(post, waiting)).rejects.toThrow('is not a grant in force');
    await anchor();

    await client.handOver(post, otherGrant);
    await anchor();
    expect(await indexer.publication(post)).toMatchObject({ state: 'published', current: 1, memeplex: { grant: otherGrant } });
    expect(await other.grantOf(post)).toBe(otherGrant);
    await expect(client.edit(post, grant, { kind: 'post', text: 'Not the first client\'s.' })).rejects.toThrow('cannot change an object\'s grant');

    await other.edit(post, theirs, { kind: 'post', text: 'Edited by another client.' });
    await anchor();
    expect(await indexer.publication(post)).toMatchObject({ state: 'published', current: 2, memeplex: { grant: otherGrant, text: 'Edited by another client.' } });

    // The author hands what they publish under their own key to a client.
    const own = new MemeplexClient({ keymaster: wallet, gatekeeper, identity: 'alice' });
    const mine = await own.publishOwn(REGISTRY, { kind: 'post', text: 'My own.' });
    await anchor();
    await own.handOver(mine, grant.did);
    await anchor();
    await client.edit(mine, grant, { kind: 'post', text: 'My own, edited by a client.' });
    await anchor();
    expect(await indexer.publication(mine)).toMatchObject({ state: 'published', current: 2, memeplex: { grant: grant.did, text: 'My own, edited by a client.' } });
    await expect(own.editOwn(mine, { kind: 'post', text: 'Not held.' })).rejects.toThrow('is not held under this identity\'s own key');
}, 120_000);

it('moves an object to another grant to the same client once the first has ended, and edits it under that grant', async () => {
    const { did: request, link } = await client.requestGrant({ name: 'Memepool', registries: [REGISTRY] });
    const first = await grantFrom(link);
    await anchor();
    const grant = usable(await client.findGrants(request))!;
    const post = await client.publish(grant, { kind: 'post', text: 'Under the first grant.' });
    await anchor();

    expect(await wallet.revokeDID(first)).toBe(true);
    const second = await grantFrom(link);
    await anchor();
    const renewed = usable(await client.findGrants(request))!;
    expect(renewed.did).toBe(second);

    await expect(client.edit(post, renewed, { kind: 'post', text: 'Not yet.' })).rejects.toThrow('cannot change an object\'s grant');
    await client.handOver(post, second);
    await anchor();
    expect(await indexer.publication(post)).toMatchObject({ state: 'published', current: 1, memeplex: { grant: second } });

    await client.edit(post, renewed, { kind: 'post', text: 'Under the second grant.' });
    await anchor();
    expect(await indexer.publication(post)).toMatchObject({ state: 'published', current: 2, memeplex: { grant: second, text: 'Under the second grant.' } });
}, 120_000);

// Continuing a publication: docs/plans/memeplex-1436.md, "Continuing a
// publication". A second client of the author's continues what the first
// holds, with nothing from the first.
describe('a publication continued from another client', () => {
    let grant: UsableGrant;
    let other: MemeplexClient;
    let theirs: UsableGrant;
    let theirGrant: string;
    let post: string;

    beforeEach(async () => {
        const { did: request, link } = await client.requestGrant({ name: 'Memepool', registries: [REGISTRY] });
        await grantFrom(link);
        const { keymaster: otherKeymaster } = await keymasterFor('elsewhere');
        other = new MemeplexClient({ keymaster: otherKeymaster, gatekeeper, identity: 'elsewhere' });
        const { did: otherRequest, link: otherLink } = await other.requestGrant({ name: 'Elsewhere', registries: [REGISTRY] });
        theirGrant = await grantFrom(otherLink);
        await anchor();
        grant = usable(await client.findGrants(request))!;
        theirs = usable(await other.findGrants(otherRequest))!;
        post = await client.publish(grant, { kind: 'post', text: 'Published on the first site.', tags: ['archon'] });
        await anchor();
    });

    it('goes on in the continuation, whose head is found and then edited and withdrawn by its own DID', async () => {
        const continued = await other.continue(post, theirs, { text: 'Continued on the second site.' });

        // Not anchored yet: the original is still the head, and the
        // continuation its own, which its client edits by its own DID.
        expect(await other.head(post)).toBe(post);
        expect(await other.head(continued)).toBe(continued);
        await other.edit(continued, theirs, { kind: 'post', text: 'Continued on the second site, edited.', tags: ['archon'] });
        await anchor();

        const versionId = (await client.publication(post)).versions[0].opid;
        const expected = { state: 'published', did: post, head: continued, chain: [post, continued], memeplex: {
            kind: 'post', author: userDid, grant: theirs.did, continues: post, continuesVersion: versionId,
            text: 'Continued on the second site, edited.', tags: ['archon'],
        } };

        expect(await indexer.publication(post)).toMatchObject(expected);
        expect(await indexer.publication(continued)).toMatchObject(expected);
        expect(await client.publication(post)).toMatchObject(expected);
        expect(await other.head(post)).toBe(continued);

        // Each write acts on the object it names and reads only its versions:
        // the original is still the first client's, and the second client
        // changes nothing through it.
        expect(await other.grantOf(post)).toBe(grant.did);
        expect(await other.grantOf(continued)).toBe(theirs.did);
        await expect(other.edit(post, theirs, { kind: 'post', text: 'Through the first DID.' })).rejects.toThrow('cannot change an object\'s grant');
        await expect(other.withdraw(post, theirs)).rejects.toThrow(`${post} is not held under this grant`);
        await expect(other.edit(continued, theirs, { kind: 'post', text: 'Edited.', continues: post, continuesVersion: (await client.publication(continued)).versions[2].opid! }))
            .rejects.toThrow('cannot change an object\'s continuesVersion');

        // The first client's edit of the original is written to the original,
        // after the continuation's creation, so it does not count.
        await client.edit(post, grant, { kind: 'post', text: 'From the first site.', tags: ['archon'] });
        await anchor();
        expect((await gatekeeper.resolveDID(post)).didDocumentData).toMatchObject({ memeplex: { text: 'From the first site.' } });
        expect((await gatekeeper.resolveDID(continued)).didDocumentData).toMatchObject({ memeplex: { text: 'Continued on the second site, edited.' } });
        expect(await indexer.publication(post)).toMatchObject({ head: continued, memeplex: { text: 'Continued on the second site, edited.' } });

        // Through the head, found first, an edit keeps what its creation continues.
        await other.edit(await other.head(post), theirs, { kind: 'post', text: 'Edited through the head.' });
        await anchor();
        expect(await indexer.publication(post)).toMatchObject({ head: continued, memeplex: { text: 'Edited through the head.', continues: post, continuesVersion: versionId } });
        expect((await indexer.timeline([userDid])).publications.map(each => each.did)).toStrictEqual([post]);

        await other.withdraw(await other.head(post), theirs);
        await anchor();
        expect(await indexer.publication(continued)).toMatchObject({ state: 'withdrawn', did: post });
        expect((await indexer.timeline([userDid])).publications).toStrictEqual([]);
    }, 120_000);

    it('names the head of a continued tag in the tags view, which withdraws it', async () => {
        const versionId = (await client.publication(post)).versions[0].opid!;
        const tag = await client.publish(grant, { kind: 'tag', target: post, targetVersion: versionId, tag: 'moved' });
        await anchor();
        const continued = await other.continue(tag, theirs);
        await anchor();

        const [entry] = await indexer.tags(post);

        expect(entry).toMatchObject({ tag: 'moved', authors: [userDid] });
        expect(entry.applied).toEqual([{ did: tag, head: continued, author: userDid, grant: theirs.did, version: versionId }]);
        // The first DID is held by the first client, not under the head's grant.
        await expect(other.withdraw(entry.applied[0].did!, theirs)).rejects.toThrow(`${tag} is not held under this grant`);

        await other.withdraw(entry.applied[0].head!, theirs);
        await anchor();
        expect(await indexer.tags(post)).toStrictEqual([]);
        expect(await indexer.publication(tag)).toMatchObject({ state: 'withdrawn', head: continued });
    }, 120_000);

    it('refuses what would not count: another author\'s grant, one not in force, one that does not allow the kind, another registry', async () => {
        const { keymaster: mallory } = await keymasterFor('mallory');
        const otherClient = await other.did();
        const grantOf = async (keymaster: Keymaster, more: Record<string, unknown> = {}, registry = REGISTRY) =>
            keymaster.createAsset({ memeplexGrant: { v: 1, client: otherClient, ...more } }, { registry });
        const forged = await grantOf(mallory);
        const narrow = await grantOf(wallet, { actions: ['memeplex:tag'] });
        const elsewhere = await grantOf(wallet, {}, 'ZEC:mainnet');
        const waiting = await grantOf(wallet);
        await anchor();
        await anchor('ZEC:mainnet');
        const pending = await grantOf(wallet);
        const as = (did: string, registry = REGISTRY): UsableGrant => ({ did, user: userDid, registry });

        await expect(other.continue(post, as(forged), {})).rejects.toThrow(`${forged} is not a grant from the publication's author`);
        await expect(other.continue(post, as(narrow), {})).rejects.toThrow('the grant does not allow a post');
        await expect(other.continue(post, as(elsewhere, 'ZEC:mainnet'), {})).rejects.toThrow(`${elsewhere} is not on the publication's registry`);
        await expect(other.continue(post, as(pending), {})).rejects.toThrow(`${pending} is not a grant in force`);
        expect(await wallet.revokeDID(waiting)).toBe(true);
        await anchor();
        await expect(other.continue(post, as(waiting), {})).rejects.toThrow(`${waiting} is not a grant in force`);
        // A grant to the first client is not one the second publishes under.
        await expect(other.continue(post, grant, {})).rejects.toThrow(`${grant.did} is not a grant to this client`);
        await expect(other.continue(post, theirs, { kind: 'reply' })).rejects.toThrow('a continuation cannot change a publication\'s kind');
        await expect(other.continue('did:cid:nothing', theirs, {})).rejects.toThrow('did:cid:nothing is not part of a publication');

        // Under its own key, only the author continues a publication.
        await expect(other.continueOwn(post)).rejects.toThrow(`${post} is not a publication of this identity's`);
    }, 120_000);

    it('lets the author take it back by revoking the grant of the client that continued it and continuing its head', async () => {
        const continued = await other.continue(post, theirs, { text: 'Taken by the second site.' });
        await anchor();
        expect(await wallet.revokeDID(theirGrant)).toBe(true);
        await anchor();
        await other.edit(continued, theirs, { kind: 'post', text: 'After the revocation.' });
        await anchor();
        expect(await indexer.publication(post)).toMatchObject({ head: continued, memeplex: { text: 'Taken by the second site.' } });

        const own = new MemeplexClient({ keymaster: wallet, gatekeeper, identity: 'alice' });
        const mine = await own.continueOwn(post, { text: 'Mine again.' });
        await anchor();

        expect(await indexer.publication(continued)).toMatchObject({
            state: 'published', did: post, head: mine, chain: [post, continued, mine],
            memeplex: { author: userDid, text: 'Mine again.', continues: continued },
        });
        expect((await indexer.publication(mine))!.memeplex).not.toHaveProperty('grant');

        await own.editOwn(await own.head(post), { kind: 'post', text: 'Mine, edited.' });
        await anchor();
        expect(await indexer.publication(post)).toMatchObject({ head: mine, memeplex: { text: 'Mine, edited.', continues: continued } });
        await own.withdrawOwn(await own.head(continued));
        await anchor();
        expect(await indexer.publication(post)).toMatchObject({ state: 'withdrawn', head: mine });
    }, 120_000);
});
