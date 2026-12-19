import { FIND_KINDS, MemeplexIndex } from '@didcid/memeplex';
import type { Publication, ResolvedVersion } from '@didcid/memeplex';
import { History } from './attribution-vectors.ts';
import { agent, blockTime, cid, exported, prove } from './grant-vectors.ts';
import type { Signer } from './grant-vectors.ts';

// An index kept up to date one `put` at a time, with documents and bodies
// handed over whenever the run chooses, must answer every read the indexer
// serves as an index rebuilt from the same final evidence does.
//
// Every history is signed and imported into a Gatekeeper, and each DID is put
// as a prefix of its resolved versions, as an indexer that polls a node sees
// it grow. A run picks some of the DIDs, a sequence of each DID's prefixes
// (sometimes with a removal and a return, or ending removed), interleaves them
// at random or with every dependent before what it depends on, and hands over
// the documents and bodies the index wants at random points, some only at the
// end. A failing run is shrunk to fewer steps and reported with its seed.
//
// MEMEPLEX_REBUILD_RUNS sets the number of runs (default 100) and
// MEMEPLEX_REBUILD_SEED the first seed, so that a reported run can be repeated.

type Versions = ResolvedVersion[];
type Operation = Record<string, unknown>;

const RUNS = Number(process.env.MEMEPLEX_REBUILD_RUNS ?? 100);
const SEED = Number(process.env.MEMEPLEX_REBUILD_SEED ?? 2223);

let alice: Signer, bob: Signer, web: Signer, bot: Signer;
let agents: Signer[];
// Each DID's history at each length, from its creation on.
const stages = new Map<string, Versions[]>();
// The DIDs by name, and the order dependents come before what they depend on.
const d: Record<string, string> = {};
const rank = new Map<string, number>();
// The texts of documents and bodies, by CID.
const stored = new Map<string, string>();

const vid = async (history: History, at = 0) => cid(history.steps[at].operation);

async function record(name: string, history: History, dependence: number): Promise<History> {
    const prefixes: Versions[] = [];

    for (let length = 1; length <= history.steps.length; length++) {
        prefixes.push((await exported(agents, history.steps.slice(0, length))).history);
    }
    stages.set(history.did, prefixes);
    d[name] = history.did;
    rank.set(history.did, dependence);
    return history;
}

// An agent whose document gives it a name, through an update on hyperswarm.
async function named(name: string, signer: Signer, title: string) {
    const time = blockTime(50);
    const update = prove({ type: 'update', did: signer.did, previd: await cid(signer.operation), doc: { didDocumentData: { name: title } } },
        signer.keypair, `${signer.did}#key-1`, time);
    const steps = [{ operation: signer.operation, registry: 'hyperswarm' }, { operation: update, registry: 'hyperswarm' }];

    stages.set(signer.did, [(await exported(agents, steps.slice(0, 1))).history, (await exported(agents, steps)).history]);
    d[name] = signer.did;
    rank.set(signer.did, 0);
}

async function text(value: string, type = 'text/markdown') {
    const key = await cid({ stored: value });

    stored.set(key, value);
    return { cid: key, type, bytes: Buffer.byteLength(value) };
}

beforeAll(async () => {
    [alice, bob, web, bot] = await Promise.all([0x91, 0x92, 0x93, 0x94].map(agent));
    agents = [alice, bob, web, bot];
    await named('alice', alice, 'Alice');
    await named('bob', bob, 'Bob');

    let requests = 0;
    const grant = (user: Signer, client: Signer, block?: number) =>
        History.create(user, { memeplexGrant: { v: 1, client: client.did, request: `did:cid:request${requests++}` } }, block, {}, 100);

    // Grants rank after every object, so that the dependent order puts the
    // objects that name a grant before it.
    await record('gWeb', await grant(alice, web, 100), 0);
    await record('gEnd', await (await grant(alice, bot, 100)).delete(alice, 450), 0);
    await record('bobGrant', await grant(bob, bot, 100), 0);
    // A grant first seen unanchored, then anchored: two histories of one DID.
    const pending = await grant(alice, bot);
    const anchored = new History();
    anchored.did = pending.did;
    anchored.steps = [{ ...pending.steps[0], block: 100 }];
    stages.set(pending.did, [(await exported(agents, pending.steps)).history, (await exported(agents, anchored.steps)).history]);
    d.gBot = pending.did;
    rank.set(pending.did, 0);

    const by = (user: Signer, grantName?: string) => ({ v: 1, author: user.did, ...(grantName ? { grant: d[grantName] } : {}) });
    const post = (words: string, grantName?: string, more: Operation = {}) =>
        ({ memeplex: { ...by(alice, grantName), kind: 'post', ...(words ? { text: words } : {}), tags: ['rebuild'], ...more } });

    // F, edited, mentions Bob; C, M and B continue it and C is the earliest.
    // T continues M, which is not F's successor, and TC continues C.
    const F = await History.create(web, post('First chain words.', 'gWeb'), 200);
    await F.update(web, { didDocumentData: post('First chain words, edited.', 'gWeb', { mentions: [bob.did] }) }, 260);
    await record('F', F, 1);
    const continuing = async (history: History, at = 0) => ({ continues: history.did, continuesVersion: await vid(history, at) });
    const C = await record('C', await History.create(alice, post('C continues.', undefined, await continuing(F, 1)), 270), 2);
    const M = await record('M', await History.create(bot, post('M continues.', 'gEnd', await continuing(F)), 300), 2);
    await record('B', await History.create(alice, post('B continues.', undefined, await continuing(F, 1)), 350), 2);
    await record('T', await History.create(alice, post('T continues.', undefined, await continuing(M)), 400), 3);
    await record('TC', await History.create(alice, post('TC continues.', undefined, await continuing(C)), 420), 3);
    const never = { continues: `did:cid:${await cid({ never: 1 })}`, continuesVersion: await cid({ never: 2 }) };
    await record('X', await History.create(alice, post('X continues nothing here.', undefined, never), 300), 2);

    // H is handed from web to bot under gBot, edited there, handed to Alice
    // under her own key, and edited by her.
    const H = await History.create(web, post('Handed words.', 'gWeb'), 210);
    await H.update(web, { didDocument: H.document(bot), didDocumentData: post('Handed words.', 'gBot') }, 280);
    await H.update(bot, { didDocumentData: post('Handed words, edited by bot.', 'gBot') }, 290);
    await H.update(bot, { didDocument: H.document(alice), didDocumentData: post('Handed words, edited by bot.') }, 330);
    await H.update(alice, { didDocumentData: post('Handed words, edited at home.') }, 340);
    await record('H', H, 1);

    // W is withdrawn.
    await record('W', await (await History.create(web, post('Withdrawn words.', 'gWeb'), 220)).delete(web, 380), 1);

    // An article whose body changes, a book that lists it and F, and the
    // article's edit that states it is part of the book. A paper with Bob as
    // a coauthor. The book's next document lists the article's edit and the
    // paper, and bookB continues the book with a document of its own.
    const article = await History.create(web, post('', 'gWeb', { title: 'An article', content: await text('# An article\n\nBodyword alpha here.') }), 230);
    const bookDocument = { collection: 1, entries: [{ did: article.did }, { title: 'More', entries: [{ did: F.did }] }], text: 'A book about chains.' };
    const book = await History.create(web, { memeplex: { ...by(alice, 'gWeb'), kind: 'collection', title: 'A book', content: await text(JSON.stringify(bookDocument), 'application/json') } }, 235);
    await article.update(web, { didDocumentData: post('', 'gWeb', {
        title: 'An article, revised', content: await text('# An article, revised\n\nBodyword beta here.'),
        relations: [{ relation: 'part-of', target: book.did, targetVersion: await vid(book) }],
    }) }, 270);
    await record('article', article, 1);
    const paper = await record('paper', await History.create(web, { memeplex: { ...by(alice, 'gWeb'), kind: 'paper', title: 'A paper', summary: 'On rebuilding.',
        authors: [alice.did, bob.did], content: await text('Bodyword gamma in a paper.'), tags: ['rebuild'],
        relations: [{ relation: 'part-of', target: book.did, targetVersion: await vid(book) }] } }, 240), 1);
    await book.update(web, { didDocumentData: { memeplex: { ...by(alice, 'gWeb'), kind: 'collection', title: 'A book, revised', content: await text(JSON.stringify({
        collection: 1, entries: [{ did: article.did, version: await vid(article, 1) }, { did: paper.did }],
    }), 'application/json') } } }, 500);
    await record('book', book, 1);
    await record('bookB', await History.create(alice, { memeplex: { ...by(alice), kind: 'collection', title: 'A book, continued', ...await continuing(book, 1),
        content: await text(JSON.stringify({ collection: 1, entries: [{ did: paper.did }, { did: C.did }], text: 'Continued.' }), 'application/json') } }, 510), 2);

    // A feed of Alice's.
    await record('feed', await History.create(web, { memeplex: { ...by(alice, 'gWeb'), kind: 'feed', title: 'A feed',
        content: await text(JSON.stringify({ feed: 1, title: 'A feed', follows: [bob.did], hides: [], labellers: [], hideLabels: [] }), 'application/json') } }, 245), 1);

    // Bob's responses, through bot: replies, tags (Bob is the labeller),
    // boosts, a rating, a coauthor tag, and publications that state relations.
    const respond = async (target: History, at: number, more: Operation, block: number) =>
        History.create(bot, { memeplex: { ...by(bob, 'bobGrant'), target: target.did, targetVersion: await vid(target, at), ...more } }, block);
    const replyF = await record('replyF', await respond(F, 0, { kind: 'reply', text: 'A reply on chain F.' }, 520), 4);
    await record('replyReply', await respond(replyF, 0, { kind: 'reply', text: 'A reply to the reply.' }, 525), 5);
    await record('replyM', await respond(M, 0, { kind: 'reply', text: 'A reply on M.' }, 527), 4);
    await record('tagC', await respond(C, 0, { kind: 'tag', tag: 'spam' }, 530), 4);
    await record('tagArticle', await respond(article, 1, { kind: 'tag', tag: 'rebuild' }, 531), 4);
    const boost = await respond(C, 0, { kind: 'post' }, 535);
    await boost.delete(bot, 560);
    await record('boostC', boost, 4);
    await record('quoteH', await respond(H, 4, { kind: 'post', text: 'Quoting H.' }, 536), 4);
    await record('rateArticle', await respond(article, 0, { kind: 'rating', rating: 4, min: 1, max: 5 }, 540), 4);
    await record('coauthor', await respond(paper, 0, { kind: 'tag', tag: 'coauthor' }, 545), 4);
    await record('replyH', await respond(H, 2, { kind: 'reply', text: 'A reply on H while bot held it.' }, 547), 4);
    const relating = async (target: History, relation: string, at = 0) => ({ relation, target: target.did, targetVersion: await vid(target, at) });
    await record('relates', await History.create(bot, { memeplex: { ...by(bob, 'bobGrant'), kind: 'post', text: 'Relating.', tags: ['rebuild'],
        relations: [await relating(F, 'corrects'), await relating(article, 'translation-of', 1)] } }, 550), 4);
    const own = await History.create(web, post('Uses M.', 'gWeb', { relations: [await relating(M, 'uses')] }), 555);
    await own.update(web, { didDocumentData: post('Uses F instead.', 'gWeb', { relations: [await relating(F, 'uses')] }) }, 565);
    await record('relOwn', own, 4);
}, 300_000);

// A canonical serialization, so that two equal answers compare equal whatever
// the order their objects' keys were set in.
function canonical(value: unknown): string {
    return JSON.stringify(value, (_key, each) => {
        if (each instanceof Map) {
            return [...each.entries()];
        }
        if (each && typeof each === 'object' && !Array.isArray(each)) {
            return Object.fromEntries(Object.keys(each).sort().map(key => [key, each[key]]));
        }
        return each;
    });
}

// What the indexer serves from an index, for every DID of the fixtures and
// with and without a reader's hidden DIDs.
function views(index: MemeplexIndex): Record<string, unknown> {
    const authors = [alice.did, bob.did];
    const labellers = new Set([bob.did]);
    const versionIds = [...stages.values()].flatMap(list => list.at(-1)!.map(each => [each.didDocument?.id, each.didDocumentMetadata?.versionId] as const));
    const read = (hides: ReadonlySet<string>) => ({
        objects: Object.fromEntries(Object.entries(d).map(([name, did]) => {
            const publication = index.publication(did, hides);

            return [name, {
                holds: index.holds(did),
                publication: publication ?? null,
                preview: publication ? index.previewOf(publication) ?? null : null,
                labels: publication ? index.labels(publication, labellers, hides, new Set(['spam'])) : null,
                unchained: index.unchained(did) ?? null,
                revisions: versionIds.filter(([of]) => of === did).map(([, versionId]) => index.revision(did, versionId!, hides) ?? null),
                thread: index.thread(did, hides),
                boosts: index.boosts(did, hides),
                ratings: index.ratings(did, hides),
                tags: index.tags(did, hides),
                applied: index.applied(did, hides),
                related: index.related(did, hides),
                relations: [undefined, 'corrects', 'part-of'].map(relation => index.relations(did, relation, hides)),
                coauthors: index.coauthors(did),
                contents: index.contents(did, hides) ?? null,
                presentation: index.presentation(did, hides) ?? null,
                publishedIn: index.publishedIn(did, hides),
                walks: [d.book, d.bookB].map(top => index.walk(top, did, hides) ?? null),
            }];
        })),
        timeline: [undefined, true, false].map(titled => index.timeline(authors, undefined, titled, hides)),
        papers: index.timeline(authors, ['paper'], undefined, hides),
        activity: authors.map(author => index.activity(author, undefined, hides)),
        recent: index.recent(FIND_KINDS, undefined, hides),
        search: [['chain'], ['bodyword'], ['alpha'], ['beta'], ['gamma'], ['handed', 'edited'], ['reply']].map(words => index.search(words, FIND_KINDS, undefined, hides)),
        tagged: [index.tagged('rebuild', FIND_KINDS, undefined, hides), index.tagged('spam', FIND_KINDS, undefined, hides, labellers)],
        authors: [index.authors([], hides), index.authors(['ali'], hides)],
    });

    return {
        snapshot: index.snapshot(),
        size: index.size,
        dids: index.dids().sort(),
        feeds: authors.map(author => index.feeds(author)),
        collections: authors.map(author => index.collections(author)),
        grants: authors.map(author => index.grantsBy(author)),
        documents: index.documents,
        bodies: index.bodies,
        wanted: [...index.wantedDocuments(), ...index.wantedBodies()].sort(),
        open: read(new Set()),
        hiding: read(new Set([d.M, d.H, bob.did])),
    };
}

// One step of a run: a DID's versions put, or a document or body handed over.
type Step = { put: string; stage: number } | { document: string } | { body: string };

const historyOf = (step: { put: string; stage: number }) => (step.stage < 0 ? [] : stages.get(step.put)![step.stage]);

// Hands over every document and body the index wants, until it wants none,
// or stops after a few rounds when it keeps wanting what it was handed, which
// the comparison of what each index still wants then reports.
function settle(index: MemeplexIndex) {
    for (let round = 0; round < 4; round++) {
        const documents = [...index.wantedDocuments()];
        const bodies = [...index.wantedBodies()];

        if (documents.length === 0 && bodies.length === 0) {
            return;
        }
        for (const key of documents) index.setDocument(key, stored.get(key));
        for (const key of bodies) index.setBody(key, stored.get(key));
    }
}

function apply(index: MemeplexIndex, step: Step) {
    if ('put' in step) {
        index.put(step.put, historyOf(step));
    }
    else if ('document' in step) {
        index.setDocument(step.document, stored.get(step.document));
    }
    else {
        index.setBody(step.body, stored.get(step.body));
    }
}

// The index made by the steps, and the one rebuilt from the last versions put
// of each DID, in the order `shuffle` gives them, with everything handed after.
function compare(steps: Step[], shuffle: <T>(list: T[]) => T[]): { incremental: string; rebuilt: string } {
    const index = new MemeplexIndex();

    for (const step of steps) apply(index, step);
    settle(index);

    const finals = new Map<string, Versions>();

    for (const step of steps) {
        if ('put' in step) {
            finals.set(step.put, historyOf(step));
        }
    }

    const fresh = new MemeplexIndex();

    for (const [did, history] of shuffle([...finals].filter(([, history]) => history.length > 0))) fresh.put(did, history);
    settle(fresh);
    return { incremental: canonical(views(index)), rebuilt: canonical(views(fresh)) };
}

// A seeded generator, so that a run is the same whenever its seed is.
function random(seed: number): () => number {
    return () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function shuffler(next: () => number) {
    return <T>(list: T[]): T[] => {
        const out = [...list];

        for (let at = out.length - 1; at > 0; at--) {
            const other = Math.floor(next() * (at + 1));
            [out[at], out[other]] = [out[other], out[at]];
        }
        return out;
    };
}

// The steps of the run with a seed. Each DID that takes part is put as a
// rising sequence of its prefixes; a DID may be removed on the way and put
// again, or end removed. The sequences are interleaved at random, or, in a
// third of the runs, with every dependent's sequence before what it depends
// on. Documents and bodies are handed over at random points among the puts.
function generate(seed: number): Step[] {
    const next = random(seed);
    const dependentsFirst = next() < 1 / 3;
    const sequences: { did: string; stages: number[] }[] = [];

    for (const [did, list] of stages) {
        if (next() < 0.15) {
            continue;
        }

        const last = next() < 0.7 ? list.length - 1 : Math.floor(next() * list.length);
        const chosen = list.map((_, at) => at).filter(at => at === last || (at < last && next() < 0.5));

        if (next() < 0.1) {
            const at = 1 + Math.floor(next() * chosen.length);

            chosen.splice(at, 0, -1, chosen[at - 1]);
        }
        if (next() < 0.05) {
            chosen.push(-1);
        }
        sequences.push({ did, stages: chosen });
    }

    const puts: { put: string; stage: number }[] = [];

    if (dependentsFirst) {
        sequences.sort((a, b) => rank.get(b.did)! - rank.get(a.did)! || (next() < 0.5 ? -1 : 1));
        for (const { did, stages: chosen } of sequences) {
            for (const stage of chosen) puts.push({ put: did, stage });
        }
    }
    else {
        const places = sequences.map(() => 0);
        let left = sequences.reduce((sum, each) => sum + each.stages.length, 0);

        while (left-- > 0) {
            const open = sequences.flatMap((each, at) => (places[at] < each.stages.length ? [at] : []));
            const at = open[Math.floor(next() * open.length)];

            puts.push({ put: sequences[at].did, stage: sequences[at].stages[places[at]++] });
        }
    }

    // Each document and body the index wants is handed over at once, a few
    // puts later or not before the end, as a reader that lags behind would.
    const index = new MemeplexIndex();
    const steps: Step[] = [];
    const waiting: { step: Step; due: number }[] = [];

    for (const [at, put] of puts.entries()) {
        steps.push(put);
        apply(index, put);

        const wanted = [...[...index.wantedDocuments()].map(key => ({ document: key })), ...[...index.wantedBodies()].map(key => ({ body: key }))];

        for (const step of wanted) {
            if (waiting.some(each => canonical(each.step) === canonical(step))) {
                continue;
            }

            const roll = next();

            waiting.push({ step, due: roll < 0.3 ? at : roll < 0.8 ? at + 1 + Math.floor(next() * 6) : Infinity });
        }
        for (const each of waiting.filter(entry => entry.due <= at)) {
            steps.push(each.step);
            apply(index, each.step);
        }
        waiting.splice(0, waiting.length, ...waiting.filter(entry => entry.due > at));
    }
    return steps;
}

const nameOf = (did: string) => Object.entries(d).find(([, each]) => each === did)?.[0] ?? did;
const keyName = (key: string) => (stored.get(key) ?? key).slice(0, 24);

function listed(steps: Step[]): string {
    return steps.map(step => ('put' in step
        ? `${nameOf(step.put)}:${step.stage < 0 ? 'removed' : step.stage + 1}`
        : 'document' in step ? `document(${keyName(step.document)})` : `body(${keyName(step.body)})`)).join(' ');
}

const differs = (steps: Step[], seed: number) => {
    const { incremental, rebuilt } = compare(steps, shuffler(random(seed ^ 0x5bd1e995)));

    return incremental !== rebuilt;
};

// Removes steps one at a time while the run still fails, until no single
// step can be removed.
function shrink(steps: Step[], seed: number): Step[] {
    let current = steps;
    let removed = true;

    while (removed) {
        removed = false;
        for (let at = current.length - 1; at >= 0; at--) {
            const fewer = [...current.slice(0, at), ...current.slice(at + 1)];

            if (differs(fewer, seed)) {
                current = fewer;
                removed = true;
            }
        }
    }
    return current;
}

// The first top-level read on which two serialized view sets differ.
function where(steps: Step[], seed: number): string {
    const index = new MemeplexIndex();

    for (const step of steps) apply(index, step);
    settle(index);

    const { rebuilt } = compare(steps, shuffler(random(seed ^ 0x5bd1e995)));
    const a = JSON.parse(canonical(views(index)));
    const b = JSON.parse(rebuilt);
    const paths: string[] = [];
    const walk = (x: unknown, y: unknown, path: string) => {
        if (canonical(x) === canonical(y)) {
            return;
        }
        if (x && y && typeof x === 'object' && typeof y === 'object' && !Array.isArray(x) && !Array.isArray(y) && paths.length < 5) {
            const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
            const before = paths.length;

            for (const key of keys) walk((x as Record<string, unknown>)[key], (y as Record<string, unknown>)[key], `${path}.${key}`);
            if (paths.length > before) {
                return;
            }
        }
        if (paths.length < 5) {
            paths.push(path);
        }
    };

    walk(a, b, '');
    return paths.join(', ');
}

describe('an index kept up to date in random orders', () => {
    it('answers every read as an index rebuilt from the same evidence', () => {
        const failed: string[] = [];

        for (let run = 0; run < RUNS && failed.length < 3; run++) {
            const seed = SEED + run;
            const steps = generate(seed);

            if (differs(steps, seed)) {
                const small = shrink(steps, seed);

                failed.push(`MEMEPLEX_REBUILD_SEED=${seed} MEMEPLEX_REBUILD_RUNS=1: differs at ${where(small, seed)} after ${listed(small)}`);
            }
        }
        expect(failed).toStrictEqual([]);
    }, Math.max(5_000, RUNS * 50));

    it('rebuilds alike whatever order the evidence is put in', () => {
        const all: Step[] = [...stages.keys()].map(did => ({ put: did, stage: stages.get(did)!.length - 1 }));
        const expected = compare(all, list => list).rebuilt;

        for (let run = 0; run < 20; run++) {
            expect(compare(all, shuffler(random(SEED * 31 + run))).rebuilt).toBe(expected);
        }
    });

    it('holds every kind of evidence it was built to test', () => {
        const index = new MemeplexIndex();

        for (const [did, list] of stages) index.put(did, list.at(-1)!);
        settle(index);

        const publication = (name: string) => index.publication(d[name]) as Publication;

        // C is F's successor and TC is C's; M is not F's successor; and H ends published with Alice's edit.
        expect(publication('C').chain).toStrictEqual([d.F, d.C, d.TC]);
        expect(index.unchained(d.M)).toBe('not-successor');
        expect(publication('H').memeplex!.text).toBe('Handed words, edited at home.');
        expect(publication('W').state).toBe('withdrawn');
        expect(index.contents(d.book)!.length).toBeGreaterThan(0);
        expect(index.publishedIn(d.paper).map(each => each.did)).toStrictEqual([d.book]);
        expect(index.search(['beta']).map(each => each.did)).toStrictEqual([d.article]);
        expect(index.feeds(alice.did).map(each => each.did)).toStrictEqual([d.feed]);
        expect(index.coauthors(d.paper)).toStrictEqual([{ did: bob.did, status: 'confirmed' }]);
        expect(index.labels(publication('article'), new Set([bob.did])).map(each => each.tag)).toStrictEqual(['rebuild']);
        expect(index.authors(['ali']).map(each => each.name)).toStrictEqual(['Alice']);
    });
});
