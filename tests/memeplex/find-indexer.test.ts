import request from 'supertest';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import { MemeplexIndex } from '@didcid/memeplex';
import type { Publication } from '@didcid/memeplex';
import { IndexerClient } from '@didcid/memeplex/client';
import { Sync } from '../../services/memeplex-indexer/src/sync.ts';
import { Bodies } from '../../services/memeplex-indexer/src/bodies.ts';
import { createIndexerApp } from '../../services/memeplex-indexer/src/api.ts';

// The indexer's views that find publications and authors over HTTP:
// `/search`, `/tagged`, `/recent` and `/authors`. Users and a client publish
// through Keymasters to an in-memory Gatekeeper, as in indexer.test.ts. The
// bodies of articles and papers are read from the Gatekeeper's IPFS.

const REGISTRY = 'BTC:mainnet';
const blockTime = (block: number) => new Date(Date.UTC(2026, 10, 2, 0, block)).toISOString();

let gatekeeper: Gatekeeper;
let client: Keymaster;
let index: MemeplexIndex;
let sync: Sync;
let bodies: Bodies;
// How many times the body under each CID was read.
const reads = new Map<string, number>();
let app: ReturnType<typeof createIndexerApp>;
const users: Record<string, { keymaster: Keymaster; did: string; grant: string }> = {};

async function anchor(block: number) {
    const operations = await gatekeeper.getQueue(REGISTRY);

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
    await bodies.idle();
}

const publish = (name: string, object: Record<string, unknown>) =>
    client.createAsset({ memeplex: { v: 1, author: users[name].did, grant: users[name].grant, ...object } }, { registry: REGISTRY });

// When the creation of an object was anchored.
const anchoredAt = (did: string) => {
    const version = index.publication(did)!.versions[0];

    return version.outcome === 'attributed' ? new Date(version.position.time).toISOString() : '';
};

const dids = (body: { publications: { did?: string }[] }) => body.publications.map(each => each.did);
const didsOf = (list: Publication[]) => list.map(each => each.did);

// The same read as a GET with the lists in the query and as a POST with them
// in a JSON body, which answer alike.
async function both(path: string, query: Record<string, string | string[]>, body: Record<string, unknown>) {
    const got = await request(app).get(`/api/v1${path}`).query(query);
    const posted = await request(app).post(`/api/v1${path}`).send(body);

    expect([path, posted.status, posted.body]).toStrictEqual([path, got.status, got.body]);

    return got;
}

let block = 100;
const dated: Record<string, string> = {};

beforeAll(async () => {
    gatekeeper = new Gatekeeper({
        db: new DbJsonMemory('find'), ipfs: new MemoryClient(), registries: ['hyperswarm', REGISTRY],
        console: { log: () => undefined, error: () => undefined, time: () => undefined, timeEnd: () => undefined } as never,
    });
    index = new MemeplexIndex();
    bodies = new Bodies({
        index,
        source: {
            getText: (cid, limit) => {
                reads.set(cid, (reads.get(cid) ?? 0) + 1);
                return gatekeeper.getText(cid, limit);
            },
        },
    });
    sync = new Sync({
        index,
        bodies,
        gatekeeper: {
            getDIDs: () => gatekeeper.getDIDs() as Promise<string[]>,
            listChanges: options => gatekeeper.listChanges(options),
            queryDocs: where => gatekeeper.queryDocs(where),
            resolveVersions: async list => JSON.parse(JSON.stringify(await gatekeeper.resolveVersions(list))),
        },
    });

    const keymaster = async (name: string) => {
        const made = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: name });

        await made.loadOrCreateWallet();
        return { keymaster: made, did: await made.createId(name, { registry: 'hyperswarm' }) };
    };

    const { keymaster: made, did: clientDid } = await keymaster('client');

    client = made;
    for (const name of ['alice', 'bob', 'carol']) {
        const user = await keymaster(name);

        users[name] = { ...user, grant: await user.keymaster.createAsset({ memeplexGrant: { v: 1, client: clientDid } }, { registry: REGISTRY }) };
    }
    await users.alice.keymaster.mergeData(users.alice.did, { name: 'Alice Anchor' });
    await users.bob.keymaster.mergeData(users.bob.did, { name: 'Bob Builder' });
    // The service scans every DID after the start; that is where the names of
    // authors who have published nothing yet are read.
    await sync.poll();
    await sync.scan();
    await anchor(block);

    // One post each block, so that each has its own time.
    const next = async (key: string, name: string, object: Record<string, unknown>) => {
        dated[key] = await publish(name, object);
        await anchor(block += 10);
    };

    const body = { cid: await gatekeeper.addText('# Body\n\nA treatise on okapis.'), type: 'text/markdown', bytes: 29 };

    await next('article', 'alice', { kind: 'post', title: 'Anchoring identities', content: body, tags: ['archon'] });
    await next('note', 'bob', { kind: 'post', text: 'A note on anchoring.', tags: ['archon', 'notes'] });
    await next('paper', 'carol', { kind: 'paper', title: 'On zebras', summary: 'Anchoring stripes.', authors: [users.carol.did], content: body });
    await next('spam', 'carol', { kind: 'post', text: 'Anchoring offers, buy now.' });
    const targetVersion = index.publication(dated.note)!.versions[0].opid;

    await next('reply', 'alice', { kind: 'reply', target: dated.note, targetVersion, text: 'Anchoring in a reply.', tags: ['archon'] });
    await next('label', 'alice', { kind: 'tag', target: dated.spam, targetVersion: index.publication(dated.spam)!.versions[0].opid, tag: 'spam' });

    app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version: { version: 'test', commit: 'test' } });
}, 180_000);

describe('search', () => {
    it('finds posts and papers with a word that begins with each word asked for, newest first, and answers a POST as a GET', async () => {
        const found = await both('/search', { q: 'ANCHORING' }, { q: 'ANCHORING' });

        expect(found.status).toBe(200);
        expect(found.body.total).toBe(4);
        expect(dids(found.body)).toStrictEqual([dated.spam, dated.paper, dated.note, dated.article]);
        expect(dids((await both('/search', { q: 'anchoring note' }, { q: 'anchoring note' })).body)).toStrictEqual([dated.note]);
        expect(dids((await both('/search', { q: 'stripes' }, { q: 'stripes' })).body)).toStrictEqual([dated.paper]);
        expect((await both('/search', { q: 'anchor' }, { q: 'anchor' })).body.total).toBe(4);
        expect((await both('/search', { q: 'choring' }, { q: 'choring' })).body.total).toBe(0);
        // The body of an article and of a paper.
        expect(dids((await both('/search', { q: 'okapis' }, { q: 'okapis' })).body)).toStrictEqual([dated.paper, dated.article]);
        expect(dids((await both('/search', { q: 'okapi zebras' }, { q: 'okapi zebras' })).body)).toStrictEqual([dated.paper]);
    }, 60_000);

    it('pages, and limits the kinds and the posts with a title', async () => {
        const page = await both('/search', { q: 'anchoring', limit: '2', offset: '1' }, { q: 'anchoring', limit: 2, offset: 1 });

        expect(page.body.total).toBe(4);
        expect(dids(page.body)).toStrictEqual([dated.paper, dated.note]);
        expect(dids((await both('/search', { q: 'anchoring', kind: 'paper' }, { q: 'anchoring', kind: ['paper'] })).body)).toStrictEqual([dated.paper]);
        expect(dids((await both('/search', { q: 'anchoring', kind: 'post', titled: 'true' }, { q: 'anchoring', kind: ['post'], titled: true })).body)).toStrictEqual([dated.article]);
    }, 60_000);

    it('takes hides, labellers and hiding labels as the timeline does', async () => {
        const lists = { hides: [users.bob.did], labellers: [users.alice.did], hideLabels: ['spam'] };
        const found = await both('/search', { q: 'anchoring', hides: lists.hides.join(','), labellers: lists.labellers.join(','), hideLabels: 'spam' }, { q: 'anchoring', ...lists });

        expect(dids(found.body)).toStrictEqual([dated.spam, dated.paper, dated.article]);
        expect(found.body.publications[0].labels).toStrictEqual([{ tag: 'spam', author: users.alice.did, hides: true }]);
        expect(found.body.publications[1].labels).toStrictEqual([]);
        // Without labellers, a publication has no labels.
        expect((await request(app).get('/api/v1/search').query({ q: 'anchoring' })).body.publications[0].labels).toBeUndefined();
    }, 60_000);

    it('leaves out what a block list names', async () => {
        index.setBlocked([users.carol.did, dated.article]);
        try {
            expect(dids((await both('/search', { q: 'anchoring' }, { q: 'anchoring' })).body)).toStrictEqual([dated.note]);
        }
        finally {
            index.setBlocked([]);
        }
    }, 60_000);

    it('refuses a query with no words, too many, or too long, and malformed lists', async () => {
        for (const q of ['', ' ,. ', 'a b c d e f g h i', 'x'.repeat(201)]) {
            const refused = await both('/search', { q }, { q });

            expect([q, refused.status]).toStrictEqual([q, 400]);
        }
        expect((await request(app).get('/api/v1/search')).status).toBe(400);
        expect((await request(app).post('/api/v1/search').send({ q: 7 })).status).toBe(400);
        expect((await request(app).get('/api/v1/search').query({ q: 'a', kind: 'reply' })).status).toBe(400);
        expect((await request(app).get('/api/v1/search').query({ q: 'a', titled: 'maybe' })).status).toBe(400);
        expect((await request(app).get('/api/v1/search').query({ q: 'a', limit: '0' })).status).toBe(400);
        expect((await request(app).get('/api/v1/search').query({ q: 'a', hides: 'nobody' })).status).toBe(400);
        expect((await request(app).get('/api/v1/search').query({ q: 'a b c d e f g h' })).status).toBe(200);
    }, 60_000);
});

describe('publications with a tag', () => {
    it('lists the posts and papers whose own tags include it, compared as published', async () => {
        const found = await both('/tagged', { tag: 'archon' }, { tag: 'archon' });

        // The reply's tag does not count; neither does Alice's tag object on the spam post.
        expect(dids(found.body)).toStrictEqual([dated.note, dated.article]);
        expect((await both('/tagged', { tag: 'Archon' }, { tag: 'Archon' })).body.total).toBe(0);
        expect(dids((await both('/tagged', { tag: 'spam' }, { tag: 'spam' })).body)).toStrictEqual([]);
        expect(dids((await both('/tagged', { tag: 'archon', hides: users.alice.did }, { tag: 'archon', hides: [users.alice.did] })).body)).toStrictEqual([dated.note]);
        for (const tag of ['', 'x'.repeat(65)]) {
            expect([tag, (await both('/tagged', { tag }, { tag })).status]).toStrictEqual([tag, 400]);
        }
        expect((await request(app).get('/api/v1/tagged')).status).toBe(400);
        expect((await both('/tagged', { tag: '🦓'.repeat(64) }, { tag: '🦓'.repeat(64) })).status).toBe(200);
    }, 60_000);
});

describe('what was published recently', () => {
    it('lists every post and paper newest first, with the same moderation as a timeline', async () => {
        const all = await both('/recent', {}, {});

        expect(dids(all.body)).toStrictEqual([dated.spam, dated.paper, dated.note, dated.article]);
        const labelled = await both('/recent', { labellers: users.alice.did, hideLabels: 'spam', hides: users.bob.did }, { labellers: [users.alice.did], hideLabels: ['spam'], hides: [users.bob.did] });

        expect(dids(labelled.body)).toStrictEqual([dated.spam, dated.paper, dated.article]);
        expect(labelled.body.publications[0].labels).toStrictEqual([{ tag: 'spam', author: users.alice.did, hides: true }]);
        expect(dids((await both('/recent', { limit: '1', offset: '3' }, { limit: 1, offset: 3 })).body)).toStrictEqual([dated.article]);
        index.setBlocked([dated.spam]);
        try {
            expect(dids((await both('/recent', {}, {})).body)).toStrictEqual([dated.paper, dated.note, dated.article]);
        }
        finally {
            index.setBlocked([]);
        }
    }, 60_000);

    it('lists an edited publication by its creation, so that an edit does not move it up, and leaves out a withdrawal', async () => {
        const edited = await publish('bob', { kind: 'post', text: 'Before.' });
        const gone = await publish('bob', { kind: 'post', text: 'Gone soon.' });

        await anchor(block += 10);
        await client.mergeData(edited, { memeplex: { v: 1, kind: 'post', author: users.bob.did, grant: users.bob.grant, text: 'After, about anchoring.' } });
        await anchor(block += 10);
        await client.mergeData(dated.note, { memeplex: { v: 1, kind: 'post', author: users.bob.did, grant: users.bob.grant, text: 'The note, edited.' } });
        await client.revokeDID(gone);
        await anchor(block += 10);

        try {
            // The note was edited last, and stays where its creation puts it.
            expect(dids((await both('/recent', {}, {})).body)).toStrictEqual([edited, dated.spam, dated.paper, dated.note, dated.article]);
            expect(dids((await both('/search', { q: 'anchoring' }, { q: 'anchoring' })).body)).toStrictEqual([edited, dated.spam, dated.paper, dated.article]);
            expect((await both('/search', { q: 'before' }, { q: 'before' })).body.total).toBe(0);
            expect((await both('/search', { q: 'gone' }, { q: 'gone' })).body.total).toBe(0);
        }
        finally {
            await client.mergeData(dated.note, { memeplex: { v: 1, kind: 'post', author: users.bob.did, grant: users.bob.grant, text: 'A note on anchoring.', tags: ['archon', 'notes'] } });
            await client.revokeDID(edited);
            await anchor(block += 10);
        }
    }, 120_000);
});

describe('authors by name', () => {
    it('lists the authors whose claimed name matches every word, with their count and latest publication', async () => {
        const found = await both('/authors', { q: 'anchor' }, { q: 'anchor' });

        expect(found.body).toStrictEqual({
            total: 1,
            // Her article and her reply; her tag is not counted.
            authors: [{ did: users.alice.did, name: 'Alice Anchor', publications: 2, latest: anchoredAt(dated.reply) }],
        });
        // Carol gives no name, so she is not found by one.
        expect((await both('/authors', { q: 'carol' }, { q: 'carol' })).body.total).toBe(0);
        expect((await both('/authors', { q: 'builder', hides: users.bob.did }, { q: 'builder', hides: [users.bob.did] })).body.total).toBe(0);
        expect((await both('/authors', { q: '' }, { q: '' })).status).toBe(400);
        expect((await request(app).get('/api/v1/authors').query({ q: 'a', limit: '501' })).status).toBe(400);
    }, 60_000);

    it('follows a name as the author changes it, and leaves out a blocked author', async () => {
        await users.bob.keymaster.mergeData(users.bob.did, { name: 'Robert Anchor' });
        await sync.poll();

        expect((await both('/authors', { q: 'builder' }, { q: 'builder' })).body.total).toBe(0);
        expect((await both('/authors', { q: 'anchor' }, { q: 'anchor' })).body.authors.map((each: { name: string }) => each.name).sort())
            .toStrictEqual(['Alice Anchor', 'Robert Anchor']);

        index.setBlocked([users.bob.did]);
        try {
            expect((await both('/authors', { q: 'anchor' }, { q: 'anchor' })).body.authors.map((each: { did: string }) => each.did)).toStrictEqual([users.alice.did]);
        }
        finally {
            index.setBlocked([]);
        }

        // A rebuilt index reads the same names.
        const rebuilt = new MemeplexIndex();

        await new Sync({
            index: rebuilt,
            gatekeeper: {
                getDIDs: () => gatekeeper.getDIDs() as Promise<string[]>,
                listChanges: options => gatekeeper.listChanges(options),
                queryDocs: where => gatekeeper.queryDocs(where),
                resolveVersions: async list => JSON.parse(JSON.stringify(await gatekeeper.resolveVersions(list))),
            },
        }).rebuild();
        expect(rebuilt.authors(['anchor'])).toStrictEqual(index.authors(['anchor']));
    }, 60_000);
});

describe('the indexer client', () => {
    it('reads each view by GET or by POST', async () => {
        const server = await new Promise<import('node:http').Server>(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
        const url = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;

        try {
            for (const reader of [new IndexerClient(url), new IndexerClient(url, undefined, { post: true })]) {
                const lists = { labellers: [users.alice.did], hideLabels: ['spam'] };

                expect(dids(await reader.search('anchoring', { kinds: ['post'], titled: false, ...lists }))).toStrictEqual([dated.spam, dated.note]);
                // A body read by fetch is made in another realm, so it is compared by value.
                expect((await reader.search('anchoring', lists)).publications[0].labels).toEqual([{ tag: 'spam', author: users.alice.did, hides: true }]);
                expect(dids(await reader.tagged('archon', { limit: 1 }))).toStrictEqual([dated.note]);
                expect(dids(await reader.recent({ offset: 3 }))).toStrictEqual([dated.article]);
                expect((await reader.authors('alice')).authors.map(each => each.did)).toStrictEqual([users.alice.did]);
                await expect(reader.search('')).rejects.toMatchObject({ status: 400 });
            }
        }
        finally {
            await new Promise(resolve => server.close(resolve));
        }
    }, 60_000);
});

describe('the bodies of articles and papers', () => {
    const search = async (q: string) => dids((await both('/search', { q }, { q })).body);
    const markdown = async (text: string) => ({ cid: await gatekeeper.addText(text), type: 'text/markdown', bytes: Buffer.byteLength(text) });

    it('are read once for each CID, and a body over the limit or one the node does not have is not searched', async () => {
        const large = await markdown(`# Large\n\nGiraffes ${'filler '.repeat(40_000)}`);
        const missing = { cid: 'bagaaieratwq3pxpn3ijuqqrhxgkhwhpvp4ndhl6hnbqgfdyv4ttgdbkp5hoq', type: 'text/markdown', bytes: 10 };
        const big = await publish('bob', { kind: 'post', title: 'Big article', content: large });
        const absent = await publish('carol', { kind: 'paper', title: 'Absent paper', summary: 'Its body is nowhere.', authors: [users.carol.did], content: missing });

        await anchor(block += 10);
        try {
            expect(Buffer.byteLength(await gatekeeper.getText(large.cid) as string)).toBeGreaterThan(256 * 1024);
            expect(await search('giraffes')).toStrictEqual([]);
            expect(await search('big article')).toStrictEqual([big]);
            expect(await search('absent paper')).toStrictEqual([absent]);
            expect(reads.get(large.cid)).toBe(1);
            expect(reads.get(missing.cid)).toBe(1);
            // Neither is read again until the publication changes.
            await sync.poll();
            await bodies.idle();
            expect(reads.get(large.cid)).toBe(1);
            await client.mergeData(big, { memeplex: { v: 1, kind: 'post', author: users.bob.did, grant: users.bob.grant, title: 'Big article, retitled', content: large } });
            await anchor(block += 10);
            expect(reads.get(large.cid)).toBe(2);
            expect(reads.get(missing.cid)).toBe(1);
        }
        finally {
            await client.revokeDID(big);
            await client.revokeDID(absent);
            await anchor(block += 10);
        }
    }, 120_000);

    it('are read again when an edit changes the body, and not when it keeps it', async () => {
        const [first, second] = [await markdown('Wombats burrow.'), await markdown('Numbats forage.')];
        const edited = await publish('alice', { kind: 'post', title: 'Marsupials', content: first });
        const object = (title: string, content: Record<string, unknown>) => ({ memeplex: { v: 1, kind: 'post', author: users.alice.did, grant: users.alice.grant, title, content } });

        await anchor(block += 10);
        try {
            expect(await search('wombats')).toStrictEqual([edited]);
            await client.mergeData(edited, object('Marsupials, retitled', first));
            await anchor(block += 10);
            expect(await search('wombats retitled')).toStrictEqual([edited]);
            expect(reads.get(first.cid)).toBe(1);
            await client.mergeData(edited, object('Marsupials, retitled', second));
            await anchor(block += 10);
            expect(await search('wombats')).toStrictEqual([]);
            expect(await search('numbats')).toStrictEqual([edited]);
            expect([reads.get(first.cid), reads.get(second.cid)]).toStrictEqual([1, 1]);
            expect(index.bodies.read).toBeGreaterThanOrEqual(2);
        }
        finally {
            await client.revokeDID(edited);
            await anchor(block += 10);
        }
    }, 120_000);

    it('are not waited for: the index is complete and answers before any body is read', async () => {
        const fresh = new MemeplexIndex();
        let release: () => void = () => undefined;
        const held = new Promise<void>(resolve => { release = resolve; });
        const reader = new Bodies({
            index: fresh,
            source: { getText: async (cid, limit) => { await held; return gatekeeper.getText(cid, limit); } },
        });
        const rebuilding = new Sync({
            index: fresh,
            bodies: reader,
            gatekeeper: {
                getDIDs: () => gatekeeper.getDIDs() as Promise<string[]>,
                listChanges: options => gatekeeper.listChanges(options),
                queryDocs: where => gatekeeper.queryDocs(where),
                resolveVersions: async list => JSON.parse(JSON.stringify(await gatekeeper.resolveVersions(list))),
            },
        });

        await rebuilding.rebuild();
        expect(rebuilding.complete).toBe(true);
        expect(didsOf(fresh.search(['okapis']))).toStrictEqual([]);
        expect(didsOf(fresh.search(['zebras']))).toStrictEqual([dated.paper]);
        expect(fresh.bodies.read).toBe(0);
        release();
        await reader.idle();
        expect(didsOf(fresh.search(['okapis']))).toStrictEqual([dated.paper, dated.article]);
    }, 60_000);
});

describe('publications labelled with a tag', () => {
    it('lists those to which a labeller the request names applied it, at the version shown, and answers a POST as a GET', async () => {
        const tagged = async (tag: string, labellers: string[] = [], hides: string[] = []) => {
            const query: Record<string, string> = { tag, ...(labellers.length ? { labellers: labellers.join(',') } : {}), ...(hides.length ? { hides: hides.join(',') } : {}) };
            const body = { tag, ...(labellers.length ? { labellers } : {}), ...(hides.length ? { hides } : {}) };

            return dids((await both('/tagged', query, body)).body);
        };
        const note = index.publication(dated.note)!;
        const label = (target: string, targetVersion: string, tag: string) => publish('alice', { kind: 'tag', target, targetVersion, tag });

        // The note was edited, so its first version is an earlier one.
        expect(note.current).toBeGreaterThan(0);
        const earlier = await label(dated.note, note.versions[0].opid!, 'earlier');
        const withdrawn = await label(dated.note, note.versions[note.current!].opid!, 'withdrawn');
        const archon = await label(dated.note, note.versions[note.current!].opid!, 'archon');

        await anchor(block += 10);
        await client.revokeDID(withdrawn);
        await anchor(block += 10);

        try {
            // Alice's label on the spam post.
            expect(await tagged('spam')).toStrictEqual([]);
            expect(await tagged('spam', [users.alice.did])).toStrictEqual([dated.spam]);
            expect(await tagged('spam', [users.bob.did])).toStrictEqual([]);
            expect(await tagged('spam', [users.alice.did], [users.alice.did])).toStrictEqual([]);
            expect(await tagged('earlier', [users.alice.did])).toStrictEqual([]);
            expect(await tagged('withdrawn', [users.alice.did])).toStrictEqual([]);
            // Listed once, by its own tag and by a label.
            expect(await tagged('archon', [users.alice.did])).toStrictEqual([dated.note, dated.article]);
            index.setBlocked([users.alice.did]);
            try {
                expect(await tagged('spam', [users.alice.did])).toStrictEqual([]);
            }
            finally {
                index.setBlocked([]);
            }

            const found = await both('/tagged', { tag: 'spam', labellers: users.alice.did, hideLabels: 'spam' }, { tag: 'spam', labellers: [users.alice.did], hideLabels: ['spam'] });

            expect(found.body.publications[0].labels).toStrictEqual([{ tag: 'spam', author: users.alice.did, hides: true }]);
        }
        finally {
            await client.revokeDID(earlier);
            await client.revokeDID(archon);
            await anchor(block += 10);
        }
    }, 120_000);
});
