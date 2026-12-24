import { MemeplexIndex } from '@didcid/memeplex';
import type { ResolvedVersion } from '@didcid/memeplex';
import { History } from './attribution-vectors.ts';
import { agent, cid, exported } from './grant-vectors.ts';
import type { Signer } from './grant-vectors.ts';

// An index kept up to date one `put` at a time must answer as one filled once
// with the same final evidence, in whatever order the evidence arrived and
// whatever it held on the way: docs/plans/memeplex-1436.md, "Continuing a
// publication". Each case gives the states each DID passes through, ending
// with its final one (an empty list for a DID that ends up removed), and the
// test puts them in every interleaving, or a fixed sample of them when there
// are too many, comparing the snapshot and every view with a fresh fill.

type Versions = ResolvedVersion[];

let alice: Signer, bob: Signer, web: Signer, bot: Signer;
let agents: Signer[];
// Each DID's history at each length, from its creation on.
const stages = new Map<string, Versions[]>();
// The DIDs of the fixtures, by name, and other states some of them pass through.
const d: Record<string, string> = {};
const alt: Record<string, Versions> = {};
// The agents' own documents, which give the names an author search finds.
let named: [string, Versions][] = [];
// The documents of collections, by CID, which a fill hands over.
const documents = new Map<string, string>();

async function record(name: string, history: History): Promise<string> {
    const prefixes: Versions[] = [];

    for (let length = 1; length <= history.steps.length; length++) {
        prefixes.push((await exported(agents, history.steps.slice(0, length))).history);
    }
    stages.set(history.did, prefixes);
    d[name] = history.did;
    return history.did;
}

const full = (name: string) => stages.get(d[name])!.at(-1)!;
const first = (name: string) => stages.get(d[name])![0];
const versionOf = (name: string, at = 0) => stages.get(d[name])!.at(-1)![at].didDocumentMetadata!.versionId!;

// A copy of an object's versions whose creation names another object it
// continues. No Gatekeeper resolves such evidence, since a DID is the hash of
// its creation, but the index must still answer as a fresh fill does.
function renamed(name: string, continues: string, continuesVersion: string, more: Record<string, unknown> = {}): Versions {
    const versions = structuredClone(full(name));
    const memeplex = (versions[0].didDocumentData as { memeplex: Record<string, unknown> }).memeplex;

    Object.assign(memeplex, { continues, continuesVersion, ...more });
    return versions;
}

beforeAll(async () => {
    [alice, bob, web, bot] = await Promise.all([0x71, 0x72, 0x73, 0x74].map(agent));
    agents = [alice, bob, web, bot];
    named = [alice, bob].map(each => [each.did, [{
        didDocument: { id: each.did },
        didDocumentData: { name: each === alice ? 'Alice' : 'Bob' },
        didDocumentRegistration: { type: 'agent', registry: 'hyperswarm' },
        didDocumentMetadata: {},
    } as ResolvedVersion]]);

    const grant = (user: Signer, client: Signer, request: string, block?: number) =>
        History.create(user, { memeplexGrant: { v: 1, client: client.did, request: `did:cid:${request}` } }, block, {}, 100);

    // Alice's grant to `web`, and to `bot` twice: one that she revokes before
    // anything is published under it, and one that is first seen unanchored.
    await record('gWeb', await grant(alice, web, 'web', 100));
    await record('gEnd', await (await grant(alice, bot, 'end', 100)).delete(alice, 150));
    await record('gBot', await grant(alice, bot, 'bot', 100));
    alt.gBotPending = (await exported(agents, (await grant(alice, bot, 'bot')).steps)).history;
    await record('bobGrant', await grant(bob, bot, 'bob', 100));

    const by = (user: Signer, grantName?: string) => ({ v: 1, author: user.did, ...(grantName ? { grant: d[grantName] } : {}) });
    const post = (text: string, grantName?: string) => ({ ...by(alice, grantName), kind: 'post', text, tags: ['chain'] });
    const continuing = (name: string) => ({ continues: d[name], continuesVersion: versionOf(name) });

    const original = await History.create(web, { memeplex: post('Original.', 'gWeb') }, 200);
    await original.update(web, { didDocumentData: { memeplex: post('Original, edited.', 'gWeb') } }, 260);
    await record('F', original);
    await record('R', await History.create(web, { memeplex: post('Another original.', 'gWeb') }, 205));

    // Continuations of F: C is the earliest, then M (under the grant that is
    // revoked), M2 (under the grant first seen unanchored), U, and B.
    await record('C', await History.create(alice, { memeplex: { ...post('C.'), ...continuing('F') } }, 250));
    await record('M', await History.create(bot, { memeplex: { ...post('M.', 'gEnd'), ...continuing('F') } }, 300));
    await record('M2', await History.create(bot, { memeplex: { ...post('M2.', 'gBot'), ...continuing('F') } }, 310));
    const changing = await History.create(alice, { memeplex: { ...post('U.'), ...continuing('F') } }, 320);
    await changing.update(alice, { didDocumentData: { memeplex: { ...post('U, elsewhere.'), ...continuing('R') } } }, 420);
    await record('U', changing);
    await record('B', await History.create(alice, { memeplex: { ...post('B.'), ...continuing('F') } }, 350));

    // T continues M, and T2 continues T.
    await record('T', await History.create(alice, { memeplex: { ...post('T.'), ...continuing('M') } }, 400));
    await record('T2', await History.create(alice, { memeplex: { ...post('T2.'), ...continuing('T') } }, 450));

    // X continues an object that never arrives, and Y continues X.
    const never = { continues: `did:cid:${await cid({ never: 1 })}`, continuesVersion: await cid({ never: 2 }) };
    await record('X', await History.create(alice, { memeplex: { ...post('X.'), ...never } }, 300));
    await record('Y', await History.create(alice, { memeplex: { ...post('Y.'), ...continuing('X') } }, 460));

    // P continues R and Q continues P; `alt.P` names Q instead, so the two
    // name each other. `alt.M` continues R instead of F.
    await record('P', await History.create(alice, { memeplex: { ...post('P.'), ...continuing('R') } }, 300));
    await record('Q', await History.create(alice, { memeplex: { ...post('Q.'), ...continuing('P') } }, 310));
    alt.P = renamed('P', d.Q, versionOf('Q'));
    alt.M = renamed('M', d.R, versionOf('R'));
    // M, moved to R, under a grant the index does not hold.
    alt.MUnheld = renamed('M', d.R, versionOf('R'), { grant: d.gBot });

    // Bob's responses to objects of the chains.
    const respond = (name: string, more: Record<string, unknown>, block: number) =>
        History.create(bot, { memeplex: { ...by(bob, 'bobGrant'), target: d[name], targetVersion: versionOf(name), ...more } }, block);

    await record('replyF', await respond('F', { kind: 'reply', text: 'On F.' }, 500));
    await record('replyM', await respond('M', { kind: 'reply', text: 'On M.' }, 505));
    await record('tagM', await respond('M', { kind: 'tag', tag: 'spam' }, 510));
    await record('boostT', await respond('T', { kind: 'post' }, 520));
    await record('rateC', await respond('C', { kind: 'rating', rating: 4, min: 1, max: 5 }, 530));
    await record('rateB', await respond('B', { kind: 'rating', rating: 2, min: 1, max: 5 }, 535));
    await record('replyM2', await respond('M2', { kind: 'reply', text: 'On M2.' }, 540));
    await record('tagB', await respond('B', { kind: 'tag', tag: 'later' }, 550));

    // Alice's pins: on M, which a chain makes part of F's publication, and on
    // R, which she takes back.
    const pin = (name: string) => ({ memeplex: { ...by(alice, 'gWeb'), kind: 'tag', target: d[name], targetVersion: versionOf(name), tag: 'pinned' } });

    await record('pinM', await History.create(web, pin('M'), 560));
    await record('pinR', await (await History.create(web, pin('R'), 570)).delete(web, 580));

    // Publications that state relations to objects of the chains. relA, of
    // Alice's, is a translation of M, then corrects F instead, then is
    // withdrawn. relB, of Bob's, uses T. relD, of Alice's, is part of R, and
    // relE continues it and is part of F instead.
    const relating = (name: string, relation: string) => ({ relation, target: d[name], targetVersion: versionOf(name) });
    const stating = await History.create(web, { memeplex: { ...post('relA.', 'gWeb'), relations: [relating('M', 'translation-of')] } }, 600);
    await stating.update(web, { didDocumentData: { memeplex: { ...post('relA, edited.', 'gWeb'), relations: [relating('F', 'corrects'), relating('F', 'uses')] } } }, 610);
    await stating.delete(web, 620);
    await record('relA', stating);
    await record('relB', await History.create(bot, { memeplex: { ...by(bob, 'bobGrant'), kind: 'post', text: 'relB.', relations: [relating('T', 'uses')] } }, 630));
    await record('relD', await History.create(web, { memeplex: { ...post('relD.', 'gWeb'), relations: [relating('R', 'part-of')] } }, 640));
    await record('relE', await History.create(alice, { memeplex: { ...post('relE.'), ...continuing('relD'), relations: [relating('F', 'part-of')] } }, 650));

    // A book of Alice's and its chapters. ch1 and ch2 state that they are
    // part of the book, and ch2b continues ch2; bookB continues the book.
    // The book's document lists ch1 and ch2, then ch2b and ch1 at its first
    // version; bookB's lists F and ch1. ch3 states that it is part of bookB
    // and is not listed. `alt.bookBad` refers to a document that breaks a
    // rule.
    const stored = async (value: unknown) => {
        const text = JSON.stringify(value);
        const key = await cid({ document: text });

        documents.set(key, text);
        return { cid: key, type: 'application/json', bytes: text.length };
    };
    const collection = async (title: string, value: unknown, own = false) => ({ ...by(alice, own ? undefined : 'gWeb'), kind: 'collection', title, content: await stored(value) });
    const bookStarted = await History.create(web, { memeplex: await collection('A book.', { collection: 1, entries: [] }) }, 700);

    await record('ch1', await History.create(web, { memeplex: { ...post('ch1.', 'gWeb'), relations: [{ relation: 'part-of', target: bookStarted.did, targetVersion: await cid(bookStarted.steps[0].operation) }] } }, 710));
    await record('ch2', await History.create(web, { memeplex: { ...post('ch2.', 'gWeb'), relations: [{ relation: 'part-of', target: bookStarted.did, targetVersion: await cid(bookStarted.steps[0].operation) }] } }, 720));
    await record('ch2b', await History.create(alice, { memeplex: { ...post('ch2b.'), ...continuing('ch2'), relations: [{ relation: 'part-of', target: bookStarted.did, targetVersion: await cid(bookStarted.steps[0].operation) }] } }, 730));
    await bookStarted.update(web, { didDocumentData: { memeplex: await collection('A book.', {
        collection: 1, entries: [{ did: d.ch1 }, { title: 'Part two', entries: [{ did: d.ch2, title: 'The second chapter' }] }],
    }) } }, 740);
    await bookStarted.update(web, { didDocumentData: { memeplex: await collection('A book, revised.', {
        collection: 1, entries: [{ did: d.ch2b }, { did: d.ch1, version: versionOf('ch1') }],
    }) } }, 750);
    await record('book', bookStarted);
    alt.bookBad = structuredClone(full('book'));
    (alt.bookBad.at(-1)!.didDocumentData as { memeplex: Record<string, unknown> }).memeplex.content = await stored({ collection: 1, entries: [{ title: 'A heading with nothing under it' }] });
    await record('bookB', await History.create(alice, { memeplex: { ...await collection('A book, continued.', {
        collection: 1, entries: [{ did: d.F }, { did: d.ch1 }],
    }, true), continues: d.book, continuesVersion: versionOf('book', 2) } }, 760));
    await record('ch3', await History.create(web, { memeplex: { ...post('ch3.', 'gWeb'), relations: [{ relation: 'part-of', target: d.bookB, targetVersion: versionOf('bookB') }] } }, 770));
}, 240_000);

// What an index answers: its snapshot and every view, for every DID given.
function views(index: MemeplexIndex): unknown {
    const ids = (list: { did?: string }[]) => list.map(each => each.did);
    const authors = [alice.did, bob.did];

    return {
        snapshot: index.snapshot(),
        size: index.size,
        objects: Object.fromEntries(Object.entries(d).map(([name, did]) => {
            const { ratings, mean } = index.ratings(did);

            return [name, {
                publication: index.publication(did)?.did ?? null,
                unchained: index.unchained(did) ?? null,
                thread: index.thread(did).map(each => [each.publication.did, each.depth]),
                boosts: ids(index.boosts(did)),
                ratings: [ids(ratings), mean ?? null],
                tags: [...index.tags(did)],
                applied: ids(index.applied(did)),
                related: index.related(did),
                relations: index.relations(did).map(({ publication, stated }) => [publication.did, stated]),
                contents: index.contents(did) ?? null,
                publishedIn: index.publishedIn(did),
            }];
        })),
        timeline: ids(index.timeline(authors)),
        activity: authors.map(author => ids(index.activity(author))),
        feeds: authors.map(author => ids(index.feeds(author))),
        collections: authors.map(author => ids(index.collections(author))),
        pinned: authors.map(author => index.pinned(author).map(({ publication, pin }) => [publication.did, pin.did])),
        documents: index.documents,
        recent: ids(index.recent()),
        search: ids(index.search(['chain'])),
        tagged: ids(index.tagged('chain')),
        authors: index.authors([]),
    };
}

const fill = (puts: [string, Versions][]) => {
    const index = new MemeplexIndex();

    // Each document is handed over as soon as the index wants it, as the
    // indexer's reader does, so that a document is held across later changes.
    for (const [did, history] of [...named, ...puts]) {
        index.put(did, history);
        for (const key of [...index.wantedDocuments()]) index.setDocument(key, documents.get(key));
    }
    return index;
};

// A seeded generator, so that a sample of orders is the same on every run.
function random(seed: number): () => number {
    return () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// Every interleaving of the sequences, keeping each DID's states in order,
// or `limit` of them chosen at random when there are more.
function interleavings(sequences: [string, Versions[]][], limit: number): [string, Versions][][] {
    const all: [string, Versions][][] = [];
    const walk = (places: number[], done: [string, Versions][]) => {
        if (all.length > limit) {
            return;
        }
        if (places.every((place, at) => place === sequences[at][1].length)) {
            all.push(done);
            return;
        }
        places.forEach((place, at) => {
            if (place < sequences[at][1].length) {
                walk(places.map((each, other) => (other === at ? each + 1 : each)), [...done, [sequences[at][0], sequences[at][1][place]]]);
            }
        });
    };

    walk(sequences.map(() => 0), []);
    if (all.length <= limit) {
        return all;
    }

    const next = random(sequences.length * 7919 + limit);

    return Array.from({ length: limit }, () => {
        const places = sequences.map(() => 0);
        const order: [string, Versions][] = [];
        let left = sequences.reduce((sum, [, states]) => sum + states.length, 0);

        while (left > 0) {
            const open = sequences.flatMap(([, states], at) => (places[at] < states.length ? [at] : []));
            const at = open[Math.floor(next() * open.length)];

            order.push([sequences[at][0], sequences[at][1][places[at]++]]);
            left -= 1;
        }
        return order;
    });
}

const nameOf = (did: string) => Object.entries(d).find(([, each]) => each === did)?.[0] ?? did;
const orderOf = (order: [string, Versions][]) => order.map(([did, history]) => `${nameOf(did)}:${history.length}`).join(' ');

// The orders, among the interleavings of `states`, in which the index answers
// otherwise than a fresh fill with each DID's final state.
function disagreements(states: Record<string, Versions[]>, limit = 240): string[] {
    const sequences = Object.entries(states).map(([name, list]): [string, Versions[]] => [d[name], list]);
    const finals = sequences.flatMap(([did, list]): [string, Versions][] => (list.at(-1)!.length > 0 ? [[did, list.at(-1)!]] : []));
    const expected = JSON.stringify(views(fill(finals)));
    const failed: string[] = [];

    // A fresh fill is itself made by `put`, so two orders of it must agree.
    if (JSON.stringify(views(fill([...finals].reverse()))) !== expected) {
        failed.push(`fresh fill, reversed: ${orderOf([...finals].reverse())}`);
    }
    for (const order of interleavings(sequences, limit)) {
        if (JSON.stringify(views(fill(order))) !== expected) {
            failed.push(orderOf(order));
        }
    }
    return failed;
}

const removed: Versions = [];

describe('an index kept up to date', () => {
    it('agrees with a fresh fill when the middle of a chain stops being attributed', () => {
        expect(disagreements({ gWeb: [full('gWeb')], F: [full('F')], M: [full('M')], T: [full('T')], gEnd: [first('gEnd'), full('gEnd')] })).toStrictEqual([]);
        expect(disagreements({ gWeb: [full('gWeb')], F: [full('F')], M: [full('M')], T: [full('T')], T2: [full('T2')], gEnd: [first('gEnd')] })).toStrictEqual([]);
    });

    it('says why a continuation of a removed object is in no publication', () => {
        const index = fill([d.gWeb, d.gEnd, d.F, d.M, d.T].map((did): [string, Versions] => [did, did === d.gEnd ? first('gEnd') : stages.get(did)!.at(-1)!]));

        expect(index.publication(d.T)).toMatchObject({ did: d.F, chain: [d.F, d.M, d.T] });
        index.put(d.M, []);
        expect(index.publication(d.T)).toBeUndefined();
        expect(index.unchained(d.T)).toBe('original');
        expect(index.publication(d.F)!.chain).toBeUndefined();
    });

    it('agrees with a fresh fill when the middle of a chain is removed', () => {
        expect(disagreements({ gWeb: [full('gWeb')], gEnd: [first('gEnd')], F: [full('F')], M: [full('M'), removed], T: [full('T')], T2: [full('T2')] })).toStrictEqual([]);
        expect(disagreements({ gWeb: [full('gWeb')], gEnd: [first('gEnd')], F: [full('F')], M: [full('M'), removed, full('M')], T: [full('T')] })).toStrictEqual([]);
    });

    it('agrees with a fresh fill when the middle of a chain is removed and is a winner with a rival', () => {
        expect(disagreements({ gWeb: [full('gWeb')], gEnd: [first('gEnd')], F: [full('F')], M: [full('M'), removed], B: [full('B')], T: [full('T')] })).toStrictEqual([]);
    });

    it('agrees with a fresh fill when the middle of a chain moves to another chain or stops being attributed while it moves', () => {
        expect(disagreements({ gWeb: [full('gWeb')], gEnd: [first('gEnd')], F: [full('F')], R: [full('R')], M: [full('M'), alt.M], T: [full('T')] })).toStrictEqual([]);
        expect(disagreements({ gWeb: [full('gWeb')], gEnd: [first('gEnd')], F: [full('F')], R: [full('R')], M: [alt.M, full('M')], T: [full('T')] })).toStrictEqual([]);
        // M moves to R under the revoked grant: it continues R and is not
        // attributed, so T, which continues M, is in no publication.
        expect(disagreements({ gWeb: [full('gWeb')], gEnd: [first('gEnd'), full('gEnd')], F: [full('F')], M: [full('M'), alt.M], T: [full('T')] })).toStrictEqual([]);
        expect(disagreements({ gWeb: [full('gWeb')], gEnd: [first('gEnd')], F: [full('F')], R: [full('R')], M: [full('M'), alt.MUnheld], T: [full('T')] })).toStrictEqual([]);
    });

    it('agrees with a fresh fill when the first object changes', () => {
        expect(disagreements({ gWeb: [full('gWeb')], F: [first('F'), full('F'), removed], C: [full('C')], T: [full('T')], M: [full('M')], gEnd: [first('gEnd')] })).toStrictEqual([]);
        expect(disagreements({ gWeb: [full('gWeb')], F: [full('F'), removed, full('F')], C: [full('C')], B: [full('B')] })).toStrictEqual([]);
    });

    it('agrees with a fresh fill when the successor changes', () => {
        // C arrives and wins over M2 or B; M2 counts once its grant is anchored.
        expect(disagreements({ gWeb: [full('gWeb')], F: [full('F')], gBot: [alt.gBotPending, full('gBot')], M2: [full('M2')], B: [full('B')], C: [full('C')] })).toStrictEqual([]);
        // The winner stops being attributed, or is removed.
        expect(disagreements({ gWeb: [full('gWeb')], F: [full('F')], gEnd: [first('gEnd'), full('gEnd')], M: [full('M')], B: [full('B')], T: [full('T')] })).toStrictEqual([]);
        expect(disagreements({ gWeb: [full('gWeb')], F: [full('F')], C: [full('C'), removed], B: [full('B')], rateC: [full('rateC')], bobGrant: [full('bobGrant')] })).toStrictEqual([]);
    });

    it('agrees with a fresh fill for continuations of objects that never arrive, that change what they continue, or that name each other', () => {
        expect(disagreements({ gWeb: [full('gWeb')], X: [full('X')], Y: [full('Y')], F: [full('F')], C: [full('C')] })).toStrictEqual([]);
        expect(disagreements({ gWeb: [full('gWeb')], F: [full('F')], R: [full('R')], U: [first('U'), full('U')], B: [full('B')] })).toStrictEqual([]);
        expect(disagreements({ gWeb: [full('gWeb')], R: [full('R')], P: [full('P'), alt.P], Q: [full('Q')] })).toStrictEqual([]);
        expect(disagreements({ gWeb: [full('gWeb')], R: [full('R')], P: [alt.P, full('P')], Q: [full('Q')] })).toStrictEqual([]);
    });

    it('files responses to each object of a chain under its publication, before and after the chain forms', () => {
        expect(disagreements({
            bobGrant: [full('bobGrant')], gWeb: [full('gWeb')], gEnd: [first('gEnd'), full('gEnd'), first('gEnd')], F: [full('F')], M: [full('M')], T: [full('T')],
            replyF: [full('replyF')], replyM: [full('replyM')], tagM: [full('tagM')], boostT: [full('boostT')],
        }, 300)).toStrictEqual([]);
        expect(disagreements({
            bobGrant: [full('bobGrant')], gWeb: [full('gWeb')], F: [full('F')], C: [full('C'), removed], B: [full('B')],
            rateC: [full('rateC')], rateB: [full('rateB')], tagB: [full('tagB')],
        }, 300)).toStrictEqual([]);
    });

    it('lists a pin under the publication of the chain its target is part of, through chain changes and a withdrawn pin', () => {
        expect(disagreements({
            gWeb: [full('gWeb')], gEnd: [first('gEnd'), full('gEnd')], F: [full('F')], M: [full('M'), removed, full('M')], T: [full('T')],
            pinM: [full('pinM')],
        }, 300)).toStrictEqual([]);
        expect(disagreements({
            gWeb: [full('gWeb')], gEnd: [first('gEnd')], F: [full('F')], R: [full('R')], M: [full('M'), alt.M], pinM: [full('pinM'), removed], pinR: stages.get(d.pinR)!,
        }, 300)).toStrictEqual([]);

        const index = fill([d.gWeb, d.gEnd, d.F, d.M, d.pinM].map((did): [string, Versions] => [did, did === d.gEnd ? first('gEnd') : full(nameOf(did))]));

        expect(index.pinned(alice.did).map(each => each.publication.did)).toStrictEqual([d.F]);
    });

    it('files the relations a publication states under the target\'s publication, through edits, a withdrawal and chain changes on either side', () => {
        expect(disagreements({
            gWeb: [full('gWeb')], gEnd: [first('gEnd'), full('gEnd')], F: [full('F')], M: [full('M'), removed], T: [full('T')],
            relA: stages.get(d.relA)!,
        }, 300)).toStrictEqual([]);
        expect(disagreements({
            bobGrant: [full('bobGrant')], gWeb: [full('gWeb')], gEnd: [first('gEnd')], F: [full('F')], M: [full('M'), alt.M], R: [full('R')], T: [full('T')],
            relB: [full('relB')],
        }, 300)).toStrictEqual([]);
        expect(disagreements({
            gWeb: [full('gWeb')], F: [full('F')], R: [full('R')], C: [full('C'), removed], relD: [full('relD'), removed, full('relD')], relE: [full('relE')],
        }, 300)).toStrictEqual([]);
    });

    it('lists a member as published in a collection only where both sides say so, through chains on either side', () => {
        const index = fill(Object.values(d).map((did): [string, Versions] => [did, stages.get(did)!.at(-1)!]));
        const shown = (did: string) => index.publishedIn(did);

        // The book's last version lists ch2b, which continues ch2, and ch1.
        expect(index.publication(d.ch2b)!.did).toBe(d.ch2);
        expect(index.publication(d.bookB)!.did).toBe(d.book);
        expect(index.contents(d.bookB)).toStrictEqual(index.contents(d.book));
        expect(index.contents(d.book)).toMatchObject([
            { did: d.F, publication: { did: d.F } },
            { did: d.ch1, publication: { did: d.ch1 }, confirmed: true },
        ]);
        expect(shown(d.ch1)).toStrictEqual([{ did: d.book, title: 'A book, continued.' }]);
        // ch2 is part of the book, and bookB's document does not list it; F is
        // listed and does not state that it is part of the book; ch3 states
        // that it is part of bookB and is not listed.
        expect(shown(d.ch2)).toStrictEqual([]);
        expect(shown(d.F)).toStrictEqual([]);
        expect(shown(d.ch3)).toStrictEqual([]);
    });

    it('agrees with a fresh fill as a collection, its document and its members change, on either side of a chain', () => {
        expect(disagreements({
            gWeb: [full('gWeb')], book: [...stages.get(d.book)!, alt.bookBad, removed], ch1: [full('ch1'), removed], ch2: [full('ch2')], ch2b: [full('ch2b'), removed],
        }, 300)).toStrictEqual([]);
        expect(disagreements({
            gWeb: [full('gWeb')], F: [full('F')], book: [stages.get(d.book)![1], full('book')], bookB: [full('bookB'), removed], ch1: [full('ch1')], ch3: [full('ch3')],
        }, 300)).toStrictEqual([]);
    });

    it('agrees with a fresh fill over random sequences of every state', () => {
        const more: Record<string, Versions[]> = { gBot: [alt.gBotPending], P: [alt.P], M: [alt.M, alt.MUnheld], book: [alt.bookBad] };
        const choices = Object.keys(d).map((name): [string, Versions[]] => [d[name], [...stages.get(d[name])!, ...more[name] ?? [], removed]]);

        const next = random(1436);
        const failed: string[] = [];

        for (let run = 0; run < 1000; run++) {
            const order: [string, Versions][] = Array.from({ length: 40 }, () => {
                const [did, states] = choices[Math.floor(next() * choices.length)];

                return [did, states[Math.floor(next() * states.length)]];
            });
            const finals = new Map<string, Versions>();

            for (const [did, history] of order) finals.set(did, history);

            const fresh = [...finals].filter(([, history]) => history.length > 0).sort(([a], [b]) => (a < b ? -1 : 1));

            if (JSON.stringify(views(fill(order))) !== JSON.stringify(views(fill(fresh)))) {
                failed.push(orderOf(order));
            }
        }
        expect(failed).toStrictEqual([]);
    });
});
