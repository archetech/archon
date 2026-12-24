import request from 'supertest';
import Gatekeeper from '@didcid/gatekeeper';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import { COLLECTION_ENTRIES, COLLECTION_LIMIT, MemeplexIndex, WALK_ENTRIES, readCollection, readCollectionOrWhy } from '@didcid/memeplex';
import type { ContentsEntry, ResolvedVersion } from '@didcid/memeplex';
import { IndexerClient } from '@didcid/memeplex/client';
import { History } from './attribution-vectors.ts';
import { agent, cid, exported } from './grant-vectors.ts';
import type { Signer } from './grant-vectors.ts';
import { Documents } from '../../services/memeplex-indexer/src/bodies.ts';
import { CONTENTS_BYTES, createIndexerApp } from '../../services/memeplex-indexer/src/api.ts';

// Collections: docs/plans/memeplex-1436.md, "Collections". A collection's
// object refers to a JSON document that holds its contents, which the indexer
// reads. A member is published in a collection only where the collection's
// contents list it and the member states that it is part of the collection.

const text = (value: unknown) => JSON.stringify(value);
const DID = 'did:cid:bagaaieramember';
const ISSUE_TEXT = 'The first issue.\n\n![An interlude](did:cid:bagaaieramember?versionId=bagaaieraversionversionversion)';
const VERSION = 'bagaaieraversionversionversion';

describe('the document of a collection', () => {
    it('is a list of entries, each a member, a member at a version, or a heading with entries under it', () => {
        const document = {
            collection: 1,
            entries: [
                { did: DID, title: 'Preface' },
                { title: 'Volume 1', entries: [{ title: 'Part 1', entries: [{ did: DID, version: VERSION }] }] },
                { did: DID, entries: [{ did: DID }] },
            ],
        };

        expect(readCollection(text(document))).toStrictEqual(document);
        expect(readCollection(text({ collection: 1, entries: [] }))).toStrictEqual({ collection: 1, entries: [] });
    });

    it('keeps the Markdown text that presents it, and is broken by a text that is not a string', () => {
        const document = { collection: 1, entries: [{ did: DID }], text: '## Preface\n\nRead this first.' };

        expect(readCollection(text(document))).toStrictEqual(document);
        expect(readCollection(text({ collection: 1, entries: [], text: '' }))).toStrictEqual({ collection: 1, entries: [], text: '' });
        for (const wrong of [1, null, ['a'], { markdown: 'a' }]) {
            expect(readCollectionOrWhy(text({ collection: 1, entries: [], text: wrong }))).toStrictEqual({ problem: 'a collection\'s `text` is text' });
        }
    });

    it('keeps only the members its rules name, and ignores the rest', () => {
        expect(readCollection(text({ collection: 1, note: 'later', entries: [{ did: DID, status: 'review' }] })))
            .toStrictEqual({ collection: 1, entries: [{ did: DID }] });
    });

    it('allows entries four deep and 2,000 in all, and no more', () => {
        const deep = (depth: number): Record<string, unknown> => (depth === 1 ? { did: DID } : { title: `Depth ${depth}`, entries: [deep(depth - 1)] });

        expect(readCollection(text({ collection: 1, entries: [deep(4)] }))).toBeDefined();
        expect(readCollection(text({ collection: 1, entries: [deep(5)] }))).toBeUndefined();

        const many = (count: number) => ({ collection: 1, entries: [{ title: 'All', entries: Array.from({ length: count - 1 }, () => ({ did: DID })) }] });

        expect(readCollection(text(many(2000)))).toBeDefined();
        expect(readCollection(text(many(2001)))).toBeUndefined();
    });

    it('is at most COLLECTION_LIMIT bytes', () => {
        const base = text({ collection: 1, entries: [{ did: DID, title: 'Café' }] });
        const padded = (bytes: number) => base + ' '.repeat(bytes - Buffer.byteLength(base));

        expect(Buffer.byteLength(padded(COLLECTION_LIMIT))).toBe(COLLECTION_LIMIT);
        expect(readCollection(padded(COLLECTION_LIMIT))).toBeDefined();
        expect(readCollection(padded(COLLECTION_LIMIT + 1))).toBeUndefined();
    });

    it.each([
        ['not JSON', '{"collection": 1,'],
        ['not an object', text([])],
        ['another version', text({ collection: 2, entries: [] })],
        ['no version', text({ entries: [] })],
        ['no entries', text({ collection: 1 })],
        ['entries that are not a list', text({ collection: 1, entries: { did: DID } })],
        ['an entry that is not an object', text({ collection: 1, entries: [DID] })],
        ['an entry with nothing', text({ collection: 1, entries: [{}] })],
        ['a DID that is not one', text({ collection: 1, entries: [{ did: 'chapter one' }] })],
        ['a version that is not one', text({ collection: 1, entries: [{ did: DID, version: DID }] })],
        ['a version without a DID', text({ collection: 1, entries: [{ title: 'A', version: VERSION, entries: [{ did: DID }] }] })],
        ['a title that is not a string', text({ collection: 1, entries: [{ did: DID, title: 1 }] })],
        ['a title of 301 code points', text({ collection: 1, entries: [{ did: DID, title: '🙂'.repeat(301) }] })],
        ['a heading without a title', text({ collection: 1, entries: [{ entries: [{ did: DID }] }] })],
        ['a heading with nothing under it', text({ collection: 1, entries: [{ title: 'Empty' }] })],
        ['entries under an entry that are empty', text({ collection: 1, entries: [{ did: DID, entries: [] }] })],
        ['a bad entry deep down', text({ collection: 1, entries: [{ title: 'A', entries: [{ title: 'B', entries: [{ did: 7 }] }] }] })],
    ])('is not used when it has %s', (_name, document) => {
        expect(readCollection(document)).toBeUndefined();
    });
});

let alice: Signer, bob: Signer, web: Signer, bot: Signer;
let agents: Signer[];
const evidence = new Map<string, ResolvedVersion[]>();
const documents = new Map<string, string>();
const d: Record<string, string> = {};
let requests = 0;

async function record(name: string, history: History): Promise<string> {
    evidence.set(history.did, (await exported(agents, history.steps)).history);
    d[name] = history.did;
    return history.did;
}

const versionOf = (name: string, at = 0) => evidence.get(d[name])!.at(at)!.didDocumentMetadata!.versionId!;

async function stored(value: unknown) {
    const body = typeof value === 'string' ? value : text(value);
    const key = await cid({ document: body });

    documents.set(key, body);
    return { cid: key, type: 'application/json', bytes: Buffer.byteLength(body) };
}

// Contents as the indexer serves them: each member as the index gives it,
// with the preview a collection's contents give it.
function served(index: MemeplexIndex, entries: ContentsEntry[]): unknown {
    const each = (list: ContentsEntry[]): ContentsEntry[] => list.map(({ publication, entries: below, ...entry }) => {
        const preview = publication ? index.contentsPreviewOf(publication) : undefined;

        return {
            ...entry,
            ...(publication ? { publication: preview ? { ...publication, preview } : publication } : {}),
            ...(below ? { entries: each(below) } : {}),
        };
    });

    return JSON.parse(JSON.stringify(each(entries)));
}

// An index filled with every history, given each document it wants.
function filled(): MemeplexIndex {
    const index = new MemeplexIndex();

    for (const [did, history] of evidence) index.put(did, history);
    for (const key of [...index.wantedDocuments()]) index.setDocument(key, documents.get(key));
    return index;
}

// Records a history in `w` under `name` in `n`, and gives it back.
const keeper = (w: Map<string, ResolvedVersion[]>, n: Record<string, string>) => async (name: string, history: History) => {
    w.set(history.did, (await exported(agents, history.steps)).history);
    n[name] = history.did;
    return history;
};

let aliceGrant: History, bobGrant: History;
const by = (user: Signer, grant?: History) => ({ v: 1, author: user.did, ...(grant ? { grant: grant.did } : {}) });
const partOf = (name: string) => ({ relation: 'part-of', target: d[name], targetVersion: versionOf(name) });

beforeAll(async () => {
    [alice, bob, web, bot] = await Promise.all([0x81, 0x82, 0x83, 0x84].map(agent));
    agents = [alice, bob, web, bot];

    const grantTo = (user: Signer, client: Signer) => History.create(user, {
        memeplexGrant: { v: 1, client: client.did, request: `did:cid:request${requests++}` },
    }, 100);

    aliceGrant = await grantTo(alice, web);
    bobGrant = await grantTo(bob, bot);
    await record('aliceGrant', aliceGrant);
    await record('bobGrant', bobGrant);

    // Alice's book, published empty so that its chapters can name it, then
    // given its contents.
    const book = await History.create(web, { memeplex: { ...by(alice, aliceGrant), kind: 'collection', title: 'The Book', content: await stored({ collection: 1, entries: [] }) } }, 200);
    d.book = book.did;
    evidence.set(book.did, (await exported(agents, book.steps)).history);

    // Chapters: one, two (continued as twoNext), three and four state that
    // they are part of the book. Four is withdrawn. Bob's interlude is listed
    // and does not say it is part of the book. Bob's essay says it is part of
    // the book and is not listed.
    const chapter = async (name: string, block: number, more: Record<string, unknown> = {}) =>
        record(name, await History.create(web, { memeplex: { ...by(alice, aliceGrant), kind: 'post', title: name, text: name, relations: [partOf('book')], ...more } }, block));

    await chapter('one', 210);
    const two = await History.create(web, { memeplex: { ...by(alice, aliceGrant), kind: 'post', text: 'Two.', relations: [partOf('book')] } }, 220);

    await two.update(web, { didDocumentData: { memeplex: { ...by(alice, aliceGrant), kind: 'post', text: 'Two, revised.', relations: [partOf('book')] } } }, 225);
    await record('two', two);
    await record('twoNext', await History.create(alice, { memeplex: {
        ...by(alice), kind: 'post', text: 'Two, continued.', continues: d.two, continuesVersion: versionOf('two', 1), relations: [partOf('book')],
    } }, 230));
    await chapter('three', 240);
    await record('four', await (await History.create(web, { memeplex: { ...by(alice, aliceGrant), kind: 'post', text: 'Four.', relations: [partOf('book')] } }, 250)).delete(web, 255));
    await record('interlude', await History.create(bot, { memeplex: { ...by(bob, bobGrant), kind: 'post', text: 'An interlude.' } }, 260));
    await record('essay', await History.create(bot, { memeplex: { ...by(bob, bobGrant), kind: 'post', text: 'An essay.', relations: [partOf('book')] } }, 270));
    // A post by someone else that claims to be Alice's, which is not attributed.
    await record('claim', await History.create(bot, { memeplex: { ...by(alice, aliceGrant), kind: 'post', text: 'Not hers.', relations: [partOf('book')] } }, 280));

    await book.update(web, { didDocumentData: { memeplex: { ...by(alice, aliceGrant), kind: 'collection', title: 'The Book', subtitle: 'In two volumes', content: await stored({
        collection: 1,
        entries: [
            { did: d.one, title: 'Chapter one' },
            { title: 'Volume 2', entries: [
                { did: d.twoNext, version: versionOf('two', 0) },
                { did: d.interlude },
                { did: d.essay, entries: [{ did: d.three }] },
            ] },
            { did: d.four },
            { did: d.claim },
            { did: d.one },
        ],
    }) } } }, 300);
    await record('book', book);

    // A periodical of Bob's whose one issue, a collection, is part of it.
    await record('journal', await History.create(bot, { memeplex: { ...by(bob, bobGrant), kind: 'collection', title: 'The Journal', content: await stored({ collection: 1, entries: [] }) } }, 400));
    await record('issue', await History.create(bot, { memeplex: {
        ...by(bob, bobGrant), kind: 'collection', title: 'Issue 1', relations: [partOf('journal')],
        content: await stored({ collection: 1, entries: [{ did: d.interlude, version: versionOf('interlude') }], text: ISSUE_TEXT }),
    } }, 410));
    // A collection whose document is not valid, and one whose document is missing.
    await record('broken', await History.create(bot, { memeplex: { ...by(bob, bobGrant), kind: 'collection', title: 'Broken', content: await stored({ collection: 1, entries: [{}] }) } }, 420));
    await record('missing', await History.create(bot, { memeplex: {
        ...by(bob, bobGrant), kind: 'collection', title: 'Missing', content: { cid: await cid({ nowhere: 1 }), type: 'application/json', bytes: 10 },
    } }, 430));
}, 240_000);

describe('the contents of a collection', () => {
    it('are its entries, each with the member as the entry means it and whether the member confirms it', () => {
        const index = filled();
        const contents = index.contents(d.book)!;
        const shape = (entries: typeof contents): unknown[] => entries.map(({ publication, entries: below, ...entry }) => ({
            ...entry,
            ...(publication ? { shown: [publication.did, publication.memeplex!.text ?? publication.memeplex!.title] } : {}),
            ...(below ? { entries: shape(below) } : {}),
        }));

        expect(shape(contents)).toStrictEqual([
            { did: d.one, title: 'Chapter one', shown: [d.one, 'one'], confirmed: true },
            { title: 'Volume 2', entries: [
                // At the version named, whose chain is two's.
                { did: d.twoNext, version: versionOf('two', 0), shown: [d.two, 'Two.'], confirmed: true },
                { did: d.interlude, shown: [d.interlude, 'An interlude.'] },
                { did: d.essay, shown: [d.essay, 'An essay.'], confirmed: true, entries: [
                    { did: d.three, shown: [d.three, 'three'], confirmed: true },
                ] },
            ] },
            // Withdrawn, and not attributed: listed, with no publication.
            { did: d.four },
            { did: d.claim },
            { did: d.one, shown: [d.one, 'one'], confirmed: true },
        ]);
        // Any DID of a chain.
        expect(index.contents(d.book)).toStrictEqual(contents);
    });

    it('are the same for an issue of a periodical, whose entries fix a version', () => {
        const index = filled();

        expect(index.contents(d.issue)).toMatchObject([{ did: d.interlude, version: versionOf('interlude'), publication: { did: d.interlude, current: 0 } }]);
        expect(index.contents(d.journal)).toStrictEqual([]);
        expect(index.publishedIn(d.issue)).toStrictEqual([]);
    });

    it('are not given for a collection whose document breaks a rule or is not read, nor for any other kind', () => {
        const index = filled();

        expect(index.contents(d.broken)).toBeUndefined();
        expect(index.contents(d.missing)).toBeUndefined();
        expect(index.contents(d.one)).toBeUndefined();
        // The journal's empty document is the same as the book's first.
        expect(index.documents).toStrictEqual({ referenced: 5, read: 3, failed: 2 });
        expect([...index.wantedDocuments()]).toStrictEqual([]);
    });

    it('leave out a blocked or hidden member, keeping the members under it under a heading', () => {
        const index = filled();
        const dids = (entries = index.contents(d.book, new Set([bob.did]))!): unknown[] =>
            entries.map(entry => [entry.did ?? entry.title ?? null, ...(entry.entries ? [dids(entry.entries)] : [])]);

        expect(dids()).toStrictEqual([
            [d.one],
            ['Volume 2', [[d.twoNext], [null, [[d.three]]]]],
            [d.four],
            [d.claim],
            [d.one],
        ]);
        index.setBlocked([d.one]);
        expect(dids(index.contents(d.book)!).map(each => (each as unknown[])[0])).toStrictEqual(['Volume 2', d.four, d.claim]);
        index.setBlocked([alice.did]);
        expect(index.contents(d.book)).toBeUndefined();
    });

    it('leave out a blocked or hidden entry that names no attributed publication, and a heading with nothing left under it', () => {
        const index = filled();
        const tops = (hides?: Set<string>) => index.contents(d.book, hides)!.map(entry => entry.did ?? entry.title);

        index.setBlocked([d.claim]);
        expect(tops()).toStrictEqual([d.one, 'Volume 2', d.four, d.one]);
        index.setBlocked([]);
        expect(tops(new Set([d.claim]))).toStrictEqual([d.one, 'Volume 2', d.four, d.one]);
        // Every member under Volume 2 is left out, so the heading is too.
        index.setBlocked([d.two, d.interlude, d.essay, d.three]);
        expect(tops()).toStrictEqual([d.one, d.four, d.claim, d.one]);
    });
});

describe('where a publication is published', () => {
    it('is each collection that lists it and that it states it is part of, with the confirmed members on either side', () => {
        const index = filled();

        // The confirmed members in reading order are one, two, essay, three.
        // Two is listed at its first version, which is given with it.
        expect(index.publishedIn(d.one)).toStrictEqual([{ did: d.book, title: 'The Book', next: d.two, nextVersion: versionOf('two', 0) }]);
        // One's entry gives it a title, which is given with it; the essay's gives none.
        expect(index.publishedIn(d.two)).toStrictEqual([{ did: d.book, title: 'The Book', previous: d.one, previousTitle: 'Chapter one', next: d.essay }]);
        expect(index.publishedIn(d.twoNext)).toStrictEqual(index.publishedIn(d.two));
        expect(index.publishedIn(d.essay)).toStrictEqual([{ did: d.book, title: 'The Book', previous: d.two, previousVersion: versionOf('two', 0), next: d.three }]);
        expect(index.publishedIn(d.three)).toStrictEqual([{ did: d.book, title: 'The Book', previous: d.essay }]);
    });

    it('is no collection where only one side says so', () => {
        const index = filled();

        // Listed, and not stating it: the interlude, in the book and in the issue.
        expect(index.publishedIn(d.interlude)).toStrictEqual([]);
        // Stating it and not listed: an issue of the journal, whose contents are empty.
        expect(index.publishedIn(d.issue)).toStrictEqual([]);
        // Withdrawn, or not attributed.
        expect(index.publishedIn(d.four)).toStrictEqual([]);
        expect(index.publishedIn(d.claim)).toStrictEqual([]);
    });

    it('leaves out a collection that is blocked or hidden, and a neighbour that is', () => {
        const index = filled();

        expect(index.publishedIn(d.one, new Set([alice.did]))).toStrictEqual([]);
        expect(index.publishedIn(d.three, new Set([bob.did]))).toStrictEqual([{ did: d.book, title: 'The Book', previous: d.two, previousVersion: versionOf('two', 0) }]);
        index.setBlocked([d.book]);
        expect(index.publishedIn(d.one)).toStrictEqual([]);
    });
});

describe('a collection in the other views', () => {
    it('is listed by its author, and in no timeline or search', () => {
        const index = filled();

        expect(index.collections(alice.did).map(each => each.did)).toStrictEqual([d.book]);
        expect(index.collections(bob.did).map(each => each.did)).toStrictEqual([d.missing, d.broken, d.issue, d.journal]);
        expect(index.timeline([alice.did, bob.did]).map(each => each.memeplex!.kind)).not.toContain('collection');
        expect(index.recent().map(each => each.memeplex!.kind)).not.toContain('collection');
        expect(index.search(['issue'])).toStrictEqual([]);
        // Its part-of is a relation like any other.
        expect(index.relations(d.journal).map(each => each.publication.did)).toStrictEqual([d.issue]);
        expect(index.related(d.journal)).toStrictEqual([{ relation: 'part-of', did: d.issue, targetVersion: versionOf('journal') }]);
    });

    it('is read again when the collection changes, and its document dropped when nothing refers to it', () => {
        const index = filled();
        const book = evidence.get(d.book)!;

        index.put(d.book, book.slice(0, 1));
        expect(index.contents(d.book)).toStrictEqual([]);
        index.put(d.book, book);
        expect([...index.wantedDocuments()]).toHaveLength(1);
        expect(index.contents(d.book)).toBeUndefined();
        for (const key of [...index.wantedDocuments()]) index.setDocument(key, documents.get(key));
        expect(index.contents(d.book)).toStrictEqual(filled().contents(d.book));
        index.put(d.book, []);
        expect(index.documents.referenced).toBe(4);
    });
});

describe('the indexer', () => {
    let index: MemeplexIndex;
    let app: ReturnType<typeof createIndexerApp>;

    beforeAll(() => {
        index = filled();
        app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size, documents: index.documents }), version: { version: 'test', commit: 'test' } });
    });

    // The same read as a GET with the lists in the query and as a POST with
    // them in a JSON body, which answer alike.
    async function both(path: string, query: Record<string, string>, body: Record<string, unknown>) {
        const got = await request(app).get(`/api/v1${path}`).query(query);
        const posted = await request(app).post(`/api/v1${path}`).send(body);

        expect([path, posted.status, posted.body]).toStrictEqual([path, got.status, got.body]);
        return got;
    }

    it('gives a collection its contents and a member the collections it is published in, alike by GET and POST', async () => {
        const book = await both(`/publications/${d.book}`, {}, {});

        expect(book.body.contents).toStrictEqual(served(index, index.contents(d.book)!));
        expect(book.body.publishedIn).toStrictEqual([]);

        const two = await both(`/publications/${d.twoNext}`, {}, {});

        expect(two.body.publishedIn).toStrictEqual([{ did: d.book, title: 'The Book', previous: d.one, previousTitle: 'Chapter one', next: d.essay }]);
        expect(two.body.contents).toBeUndefined();

        const hidden = await both(`/publications/${d.three}`, { hides: bob.did }, { hides: [bob.did] });

        expect(hidden.body.publishedIn).toStrictEqual([{ did: d.book, title: 'The Book', previous: d.two, previousVersion: versionOf('two', 0) }]);
    });

    it('gives a collection the text its document presents it with, alike by GET and POST, and none at a version', async () => {
        const issue = await both(`/publications/${d.issue}`, {}, {});

        expect(issue.body.presentation).toBe(ISSUE_TEXT);
        expect(index.presentation(d.issue)).toBe(ISSUE_TEXT);

        const book = await both(`/publications/${d.book}`, {}, {});

        expect(book.body.contents).toBeDefined();
        expect(book.body.presentation).toBeUndefined();

        const then = await both(`/publications/${d.issue}`, { versionId: versionOf('issue') }, { versionId: versionOf('issue') });

        expect(then.body.presentation).toBeUndefined();
        expect(index.presentation(d.one)).toBeUndefined();
    });

    it('labels each member of the contents as it labels the publication, and gives no contents at a version', async () => {
        const labelled = await both(`/publications/${d.book}`, { labellers: alice.did }, { labellers: [alice.did] });

        expect(labelled.body.labels).toStrictEqual([]);
        expect(labelled.body.contents[0].publication.labels).toStrictEqual([]);
        expect(labelled.body.contents[1].entries[2].entries[0].publication.labels).toStrictEqual([]);

        const earlier = await both(`/publications/${d.book}`, { versionId: versionOf('book', 0) }, { versionId: versionOf('book', 0) });

        expect(earlier.status).toBe(200);
        expect(earlier.body.contents).toBeUndefined();
        expect((await both(`/publications/${d.broken}`, {}, {})).body.contents).toBeUndefined();
    });

    it('lists an author\'s collections, and refuses a request without one author', async () => {
        const listed = await request(app).get('/api/v1/collections').query({ author: bob.did, limit: '2', offset: '1' });

        expect(listed.status).toBe(200);
        expect([listed.body.total, listed.body.publications.map((each: { did: string }) => each.did)]).toStrictEqual([4, [d.broken, d.issue]]);
        expect((await request(app).get('/api/v1/collections')).status).toBe(400);
        expect((await request(app).get('/api/v1/collections').query({ author: [alice.did, bob.did] })).status).toBe(400);
        expect((await request(app).get('/api/v1/collections').query({ author: bob.did, limit: '0' })).status).toBe(400);

        const server = app.listen(0);

        try {
            const client = new IndexerClient(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);

            expect((await client.collections(alice.did)).publications.map(each => each.did)).toStrictEqual([d.book]);
            expect((await client.publication(d.one))!.publishedIn).toEqual([{ did: d.book, title: 'The Book', next: d.two, nextVersion: versionOf('two', 0) }]);
        }
        finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    it('reads each document through the node with COLLECTION_LIMIT, and gives no contents for one larger or not there', async () => {
        const gatekeeper = new Gatekeeper({
            db: new DbJsonMemory('collections'), ipfs: new MemoryClient(), registries: ['hyperswarm'],
            console: { log: () => undefined, error: () => undefined, time: () => undefined, timeEnd: () => undefined } as never,
        });
        const fresh = new MemeplexIndex();
        const limits: number[] = [];
        const reader = new Documents({
            index: fresh,
            source: { getText: (key, limit) => { limits.push(limit); return gatekeeper.getText(key, limit); } },
        });
        const large = text({ collection: 1, entries: [{ did: DID, title: 'x'.repeat(300) }] }) + ' '.repeat(COLLECTION_LIMIT);
        const stored = await gatekeeper.addText(large);
        const book = evidence.get(d.book)!;
        const memeplex = (book.at(-1)!.didDocumentData as { memeplex: Record<string, unknown> }).memeplex;
        const kept = await gatekeeper.addText(documents.get((memeplex.content as { cid: string }).cid)!);
        const swapped = (key: string) => book.map((version, at) => (at < book.length - 1 ? version : {
            ...version, didDocumentData: { memeplex: { ...memeplex, content: { cid: key, type: 'application/json', bytes: 1 } } },
        }));

        for (const [did, history] of evidence) fresh.put(did, history);
        fresh.put(d.book, swapped(stored));
        reader.read();
        await reader.idle();
        expect(limits.every(limit => limit === COLLECTION_LIMIT)).toBe(true);
        await expect(gatekeeper.getText(stored, COLLECTION_LIMIT)).rejects.toThrow();
        // Of the five documents, only the one stored on this node is read, and it is too large.
        expect(fresh.documents).toStrictEqual({ referenced: 5, read: 0, failed: 5 });
        expect(fresh.contents(d.book)).toBeUndefined();

        fresh.put(d.book, swapped(kept));
        reader.read();
        await reader.idle();
        expect(fresh.contents(d.book)).toStrictEqual(index.contents(d.book));
    }, 60_000);
});

describe('a short post in a collection', () => {
    // An album of Alice's lists a short post that embeds an image, under an
    // entry title that repeats the post's words.
    const w = new Map<string, ResolvedVersion[]>();
    const n: Record<string, string> = {};
    const at = (name: string) => w.get(n[name])!.at(-1)!.didDocumentMetadata!.versionId!;
    const keep = keeper(w, n);
    const object = (fields: Record<string, unknown>) => ({ memeplex: { ...by(alice, aliceGrant), ...fields } });
    let index: MemeplexIndex;
    let app: ReturnType<typeof createIndexerApp>;
    let image: string;

    beforeAll(async () => {
        image = versionOf('one');
        const album = await keep('album', await History.create(web, object({ kind: 'collection', title: 'The Album', content: await stored({ collection: 1, entries: [] }) }), 450));

        await keep('cat', await History.create(web, object({
            kind: 'post', text: `A cat.\n\n![a cat](v:${image})`, relations: [{ relation: 'part-of', target: n.album, targetVersion: at('album') }],
        }), 460));
        await keep('album', await album.update(web, { didDocumentData: object({
            kind: 'collection', title: 'The Album', content: await stored({ collection: 1, entries: [{ did: n.cat, title: 'A cat.' }] }),
        }) }, 470));

        index = new MemeplexIndex();
        index.put(d.aliceGrant, evidence.get(d.aliceGrant)!);
        for (const [did, history] of w) index.put(did, history);
        for (const key of [...index.wantedDocuments()]) index.setDocument(key, documents.get(key));
        app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version: { version: 'test', commit: 'test' } });
    }, 120_000);

    it('has a preview made from its text in the contents, with the image it embeds', async () => {
        const expected = { excerpt: 'A cat.', image: { version: image, words: 'a cat' } };
        const got = await request(app).get(`/api/v1/publications/${n.album}`);
        const posted = await request(app).post(`/api/v1/publications/${n.album}`).send({});

        expect(got.status).toBe(200);
        expect(posted.body).toStrictEqual(got.body);
        expect(got.body.contents[0].publication.preview).toStrictEqual(expected);
        expect(index.contentsPreviewOf(index.publication(n.cat)!)).toStrictEqual(expected);
        // Read again, from the lead kept for the version shown.
        expect(index.contentsPreviewOf(index.publication(n.cat)!)).toStrictEqual(expected);
    });

    it('has no preview where a list shows its text, as on its own read and on a timeline', async () => {
        const own = await request(app).get(`/api/v1/publications/${n.cat}`);
        const timeline = await request(app).get('/api/v1/timeline').query({ author: alice.did });

        expect(own.status).toBe(200);
        expect(own.body.preview).toBeUndefined();
        expect(index.previewOf(index.publication(n.cat)!)).toBeUndefined();
        expect(timeline.body.publications.map((each: { did: string }) => each.did)).toStrictEqual([n.cat]);
        expect(timeline.body.publications[0].preview).toBeUndefined();
    });
});

describe('walking a collection and the collections in it', () => {
    // Alice's series lists an introduction, a volume and an ending. The volume
    // is a collection that lists two chapters, a post that does not state it
    // is part of the volume, and the series itself, which states it is part of
    // the volume. A post that states it is part of the series is not listed.
    const w = new Map<string, ResolvedVersion[]>();
    const n: Record<string, string> = {};
    const at = (name: string, version = 0) => w.get(n[name])!.at(version)!.didDocumentMetadata!.versionId!;
    const part = (name: string) => ({ relation: 'part-of', target: n[name], targetVersion: at(name) });
    const keep = keeper(w, n);
    const object = (fields: Record<string, unknown>) => ({ memeplex: { ...by(alice, aliceGrant), ...fields } });
    const posted = (name: string, block: number, relations: unknown[] = []) =>
        History.create(web, object({ kind: 'post', title: name, text: name, ...(relations.length ? { relations } : {}) }), block).then(made => keep(name, made));
    let index: MemeplexIndex;

    beforeAll(async () => {
        const series = await keep('series', await History.create(web, object({ kind: 'collection', title: 'The Series', content: await stored({ collection: 1, entries: [] }) }), 500));
        const volume = await keep('volume', await History.create(web, object({
            kind: 'collection', title: 'The Volume', relations: [part('series')], content: await stored({ collection: 1, entries: [] }),
        }), 510));

        await posted('first', 520, [part('volume')]);
        await posted('second', 530, [part('volume')]);
        await posted('intro', 540, [part('series')]);
        await posted('ending', 550, [part('series')]);
        await posted('stray', 560, [part('series')]);
        await posted('unclaimed', 570);
        await keep('volume', await volume.update(web, { didDocumentData: object({
            kind: 'collection', title: 'The Volume', relations: [part('series')],
            content: await stored({ collection: 1, entries: [{ did: n.first }, { title: 'Aside', entries: [{ did: n.series }, { did: n.unclaimed }] }, { did: n.second }] }),
        }) }, 580));
        await keep('series', await series.update(web, { didDocumentData: object({
            kind: 'collection', title: 'The Series', relations: [part('volume')],
            content: await stored({ collection: 1, entries: [{ did: n.intro, title: 'Introduction' }, { did: n.volume }, { did: n.ending, version: at('ending') }] }),
        }) }, 590));

        index = new MemeplexIndex();
        for (const [did, history] of evidence) index.put(did, history);
        for (const [did, history] of w) index.put(did, history);
        for (const key of [...index.wantedDocuments()]) index.setDocument(key, documents.get(key));
    }, 120_000);

    it('reads each confirmed member in order, and a member that is a collection followed by its own members', () => {
        // The series reads intro, volume, first, second, ending.
        expect(index.walk(n.series, n.intro)).toStrictEqual({ did: n.series, title: 'The Series', next: n.volume });
        // The intro's entry gives it a title, which is given with it.
        expect(index.walk(n.series, n.volume)).toStrictEqual({ did: n.series, title: 'The Series', previous: n.intro, previousTitle: 'Introduction', next: n.first });
        expect(index.walk(n.series, n.first)).toStrictEqual({ did: n.series, title: 'The Series', previous: n.volume, next: n.second });
        // The ending's entry fixes its version, which is given with it.
        expect(index.walk(n.series, n.second)).toStrictEqual({ did: n.series, title: 'The Series', previous: n.first, next: n.ending, nextVersion: at('ending') });
        expect(index.walk(n.series, n.ending)).toStrictEqual({ did: n.series, title: 'The Series', previous: n.second });
    });

    it('takes each publication once, so that collections that list each other end', () => {
        // From the volume: first, the series and its members, whose volume is
        // the one walked, then second.
        expect(index.walk(n.volume, n.first)).toStrictEqual({ did: n.volume, title: 'The Volume', next: n.series });
        expect(index.walk(n.volume, n.series)).toStrictEqual({ did: n.volume, title: 'The Volume', previous: n.first, next: n.intro, nextTitle: 'Introduction' });
        expect(index.walk(n.volume, n.ending)).toStrictEqual({ did: n.volume, title: 'The Volume', previous: n.intro, previousTitle: 'Introduction', next: n.second });
        expect(index.walk(n.volume, n.second)).toStrictEqual({ did: n.volume, title: 'The Volume', previous: n.ending, previousVersion: at('ending') });
    });

    it('does not reach a member that is not confirmed or not listed, the collection walked, or anything in what is not a collection', () => {
        expect(index.walk(n.series, n.unclaimed)).toBeUndefined();
        expect(index.walk(n.series, n.stray)).toBeUndefined();
        expect(index.walk(n.series, n.series)).toBeUndefined();
        expect(index.walk(n.first, n.second)).toBeUndefined();
        expect(index.walk('did:cid:bagaaieranothing', n.first)).toBeUndefined();
    });

    it('leaves out what is blocked or hidden, with the members of a collection left out', () => {
        index.setBlocked([n.volume]);
        try {
            expect(index.walk(n.series, n.intro)).toStrictEqual({ did: n.series, title: 'The Series', next: n.ending, nextVersion: at('ending') });
            expect(index.walk(n.series, n.first)).toBeUndefined();
        }
        finally {
            index.setBlocked([]);
        }
        index.setBlocked([n.first]);
        try {
            expect(index.walk(n.series, n.volume)).toStrictEqual({ did: n.series, title: 'The Series', previous: n.intro, previousTitle: 'Introduction', next: n.second });
        }
        finally {
            index.setBlocked([]);
        }
        expect(index.walk(n.series, n.first, new Set([alice.did]))).toBeUndefined();
    });

    it('is given by the indexer with `in`, alike by GET and POST, and an `in` that is not a DID is refused', async () => {
        const app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size, documents: index.documents }), version: { version: 'test', commit: 'test' } });
        const got = await request(app).get(`/api/v1/publications/${n.first}`).query({ in: n.series });
        const posted = await request(app).post(`/api/v1/publications/${n.first}`).send({ in: n.series });

        expect(got.status).toBe(200);
        expect(got.body.walk).toStrictEqual({ did: n.series, title: 'The Series', previous: n.volume, next: n.second });
        expect(posted.body).toStrictEqual(got.body);
        // Where the walk does not reach the publication, there is none.
        expect((await request(app).get(`/api/v1/publications/${n.stray}`).query({ in: n.series })).body.walk).toBeUndefined();
        expect((await request(app).get(`/api/v1/publications/${n.first}`)).body.walk).toBeUndefined();

        for (const refused of [request(app).get(`/api/v1/publications/${n.first}`).query({ in: 'series' }),
            request(app).get(`/api/v1/publications/${n.first}`).query({ in: [n.series, n.volume] }),
            request(app).post(`/api/v1/publications/${n.first}`).send({ in: 7 })]) {
            expect((await refused).status).toBe(400);
        }

        const server = app.listen(0);

        try {
            const client = new IndexerClient(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);
            const viaPost = new IndexerClient(`http://127.0.0.1:${(server.address() as { port: number }).port}/`, undefined, { post: true });

            expect((await client.publication(n.second, { in: n.volume }))!.walk).toEqual({ did: n.volume, title: 'The Volume', previous: n.ending, previousVersion: at('ending') });
            expect((await viaPost.publication(n.second, { in: n.volume }))!.walk).toEqual({ did: n.volume, title: 'The Volume', previous: n.ending, previousVersion: at('ending') });
        }
        finally {
            await new Promise(resolve => server.close(resolve));
        }
    });
});

describe('what one read of a large collection builds and gives', () => {
    const w = new Map<string, ResolvedVersion[]>();
    const n: Record<string, string> = {};
    const at = (name: string) => w.get(n[name])!.at(-1)!.didDocumentMetadata!.versionId!;
    const part = (name: string) => ({ relation: 'part-of', target: n[name], targetVersion: at(name) });
    const keep = keeper(w, n);
    const object = (fields: Record<string, unknown>) => ({ memeplex: { ...by(alice, aliceGrant), ...fields } });
    const listing = (entries: unknown[]) => stored({ collection: 1, entries });
    // The collections a walk enters in full before it has read WALK_ENTRIES
    // entries, each listing COLLECTION_ENTRIES, and one more.
    const full = Math.ceil(WALK_ENTRIES / COLLECTION_ENTRIES);
    let index: MemeplexIndex;
    let app: ReturnType<typeof createIndexerApp>;

    beforeAll(async () => {
        // An article with the longest title, summary and text a post may have,
        // listed by a heap as often as a document allows, between chapter one
        // at the start and at the end.
        await keep('large', await History.create(web, object({
            kind: 'post', title: 't'.repeat(300), summary: 's'.repeat(5000), text: 'x'.repeat(10_000),
        }), 600));
        await keep('heap', await History.create(web, object({
            kind: 'collection', title: 'The Heap',
            content: await listing([{ did: d.one }, ...Array.from({ length: COLLECTION_ENTRIES - 2 }, () => ({ did: n.large })), { did: d.one }]),
        }), 610));

        // A shelf that lists full + 1 volumes, each a collection that states it
        // is part of the shelf and lists COLLECTION_ENTRIES entries, the last
        // of them a post that states it is part of that volume.
        const shelf = await keep('shelf', await History.create(web, object({ kind: 'collection', title: 'The Shelf', content: await listing([]) }), 620));

        for (let volume = 1; volume <= full + 1; volume++) {
            const made = await keep(`volume${volume}`, await History.create(web, object({
                kind: 'collection', title: `Volume ${volume}`, relations: [part('shelf')], content: await listing([]),
            }), 630 + volume));

            await keep(`post${volume}`, await History.create(web, object({ kind: 'post', text: `Post ${volume}`, relations: [part(`volume${volume}`)] }), 660 + volume));
            await keep(`volume${volume}`, await made.update(web, { didDocumentData: object({
                kind: 'collection', title: `Volume ${volume}`, relations: [part('shelf')],
                content: await listing([...Array.from({ length: COLLECTION_ENTRIES - 1 }, () => ({ did: d.one })), { did: n[`post${volume}`] }]),
            }) }, 690 + volume));
        }
        await keep('shelf', await shelf.update(web, { didDocumentData: object({
            kind: 'collection', title: 'The Shelf',
            content: await listing(Array.from({ length: full + 1 }, (_, i) => ({ did: n[`volume${i + 1}`] }))),
        }) }, 720));

        index = new MemeplexIndex();
        for (const [did, history] of evidence) index.put(did, history);
        for (const [did, history] of w) index.put(did, history);
        for (const key of [...index.wantedDocuments()]) index.setDocument(key, documents.get(key));
        app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version: { version: 'test', commit: 'test' } });
    }, 240_000);

    it('gives members their publications in reading order up to CONTENTS_BYTES, and the rest with `omitted`, alike by GET and POST', async () => {
        const got = await request(app).get(`/api/v1/publications/${n.heap}`);
        const posted = await request(app).post(`/api/v1/publications/${n.heap}`).send({});

        expect(got.status).toBe(200);
        expect(posted.body).toStrictEqual(got.body);

        const contents: { did: string; publication?: unknown; omitted?: true }[] = got.body.contents;
        const given = contents.filter(entry => entry.publication);
        const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
        const large = bytes(contents[1].publication);

        expect(contents).toHaveLength(COLLECTION_ENTRIES);
        // Chapter one, then as many of the large post as fit.
        expect(contents[0]).toMatchObject({ did: d.one, publication: { did: d.one } });
        expect(given).toHaveLength(1 + Math.floor((CONTENTS_BYTES - bytes(contents[0].publication)) / large));
        expect(given.reduce((sum, entry) => sum + bytes(entry.publication), 0)).toBeLessThanOrEqual(CONTENTS_BYTES);
        expect(contents.slice(0, given.length).every(entry => entry.publication && !entry.omitted)).toBe(true);
        // Every later member, chapter one at the end too, is given without its publication.
        expect(contents.slice(given.length).every(entry => entry.omitted === true && entry.publication === undefined && typeof entry.did === 'string')).toBe(true);
        expect(contents.at(-1)).toStrictEqual({ did: d.one, omitted: true });
        // The index itself still has every member.
        expect(index.contents(n.heap)!.every(entry => entry.publication)).toBe(true);

        // A collection that fits is given whole.
        const book = await request(app).get(`/api/v1/publications/${d.book}`);

        expect(JSON.stringify(book.body.contents)).not.toContain('omitted');
        expect(book.body.contents).toStrictEqual(served(index, index.contents(d.book)!));
    });

    it('enters no further collection in a walk once WALK_ENTRIES entries have been read', async () => {
        // Each volume before the last is entered and its post reached.
        for (let volume = 1; volume <= full; volume++) {
            expect(index.walk(n.shelf, n[`post${volume}`])).toMatchObject({ did: n.shelf, previous: n[`volume${volume}`] });
        }
        // The last volume is reached, but not entered.
        expect(index.walk(n.shelf, n[`volume${full + 1}`])).toMatchObject({ did: n.shelf, previous: n[`post${full}`] });
        expect(index.walk(n.shelf, n[`volume${full + 1}`])!.next).toBeUndefined();
        expect(index.walk(n.shelf, n[`post${full + 1}`])).toBeUndefined();
        // Walked from that volume, its post is reached.
        expect(index.walk(n[`volume${full + 1}`], n[`post${full + 1}`])).toStrictEqual({ did: n[`volume${full + 1}`], title: `Volume ${full + 1}` });

        const last = n[`post${full + 1}`];
        const got = await request(app).get(`/api/v1/publications/${last}`).query({ in: n.shelf });

        expect(got.status).toBe(200);
        expect(got.body.walk).toBeUndefined();
    });
});
