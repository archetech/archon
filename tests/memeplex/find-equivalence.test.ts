import { FIND_KINDS, FIND_RESULTS, MemeplexIndex, validateObject } from '@didcid/memeplex';
import type { Hidden, Publication, ResolvedVersion } from '@didcid/memeplex';
import { isBoost, matcher } from '../../packages/memeplex/src/find.ts';
import { History } from './attribution-vectors.ts';
import { agent, exported } from './grant-vectors.ts';
import type { Signer } from './grant-vectors.ts';

// The find views (search, tagged, recent) read indexes of what they list and
// the publications that changed since. These tests compare what they return
// with a test of every listed publication, as the views made it before they
// had an index (`scan` below), over many random histories, changes, bodies,
// block lists and queries. The histories are copies of signed histories, each
// given its own DID, version IDs, place on the chain and content: the
// verifier reads versions and does not check signatures, which the Gatekeeper
// does.

interface Templates {
    created: ResolvedVersion[];
    edited: ResolvedVersion[];
    deleted: ResolvedVersion[];
}

let web: Signer;
let authors: { signer: Signer; grant: string }[];
let labellers: { signer: Signer; grant: string }[];
let templates: Templates;
const grantHistories = new Map<string, ResolvedVersion[]>();

beforeAll(async () => {
    const signers = await Promise.all([0x71, 0x72, 0x73, 0x74, 0x75].map(agent));
    const users = signers.slice(0, 4);

    web = signers[4];

    const granted = await Promise.all(users.map(async (user, at) => {
        const grant = await History.create(user, { memeplexGrant: { v: 1, client: web.did, request: `did:cid:request${at}` } }, 100);

        grantHistories.set(grant.did, (await exported([user, web], grant.steps)).history);
        return { signer: user, grant: grant.did };
    }));

    authors = granted.slice(0, 2);
    labellers = granted.slice(2);

    const [alice] = users;
    const object = { memeplex: { v: 1, author: alice.did, grant: granted[0].grant, kind: 'post', text: 'x' } };
    const created = await History.create(web, object, 200);
    const edited = await (await History.create(web, object, 200)).update(web, { didDocumentData: object }, 201);
    const deleted = await (await History.create(web, object, 200)).delete(web, 201);

    templates = {
        created: (await exported([alice, web], created.steps)).history,
        edited: (await exported([alice, web], edited.steps)).history,
        deleted: (await exported([alice, web], deleted.steps)).history,
    };
}, 60_000);

// A pseudo-random sequence, so that a failure can be reproduced from its seed.
function random(seed: number) {
    let state = seed;
    const next = () => {
        state = (state + 0x6D2B79F5) | 0;

        let t = Math.imul(state ^ (state >>> 15), 1 | state);

        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const below = (n: number) => Math.floor(next() * n);
    const pick = <T>(list: readonly T[]): T => list[below(list.length)];

    return { next, below, pick };
}

const WORDS = [
    'anchor', 'anchoring', 'anchors', 'an', 'art', 'party', 'archon', 'arch', 'chain', 'chains', 'block', 'blocks',
    'zebra', 'zebras', 'okapi', 'giraffe', 'Merkle', 'TREES', 'Ünïcode', 'ünïcode', 'STRASSE', 'straße', 'ｆｕｌｌ', 'café',
    '日本語の記事', '記事', '東京', '日本', 'ภาษาไทย', 'ไทย', 'x1', '42', 'a', 'b',
];
// Words only bodies have, so that a body is the only way to match them.
const BODY_WORDS = ['merkle', 'hashes', 'zebrafish', 'trie', 'tries', '本文', '記事の本文', 'ledger', 'ledgers', 'lemma'];
const TAGS = ['archon', 'Chains', 'draft', 'curated', 'spam', '🦓', 'nsfw'];
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
const suffix = (n: number) => [...n.toString(32)].map(digit => B32[parseInt(digit, 32)]).join('').padStart(12, 'q');

// A copy of a template history with its own DID, versions, blocks and content.
function copy(template: ResolvedVersion[], n: number, block: number, objects: Record<string, unknown>[]): ResolvedVersion[] {
    const id = `bagaaiera${'q'.repeat(38)}${suffix(n)}`;

    return template.map((original, place) => {
        const version = JSON.parse(JSON.stringify(original));
        const versionId = place === 0 ? id : `${id.slice(0, -1)}${B32[place]}`.replace(/^bagaaiera/, 'bagaaierb');
        const metadata = version.didDocumentMetadata;
        const at = metadata.timestamp.upperBound;

        version.didDocument.id = `did:cid:${id}`;
        metadata.versionId = versionId;
        metadata.timestamp.opid = versionId;
        at.height = block + place;
        at.time = Date.UTC(2026, 10, 2, 0, block + place) / 1000;
        at.timeISO = new Date(at.time * 1000).toISOString();
        at.blockid = `block-${block + place}`;
        at.txid = `tx-${block + place}`;
        at.opidx = n % 7;
        if (objects[place]) {
            expect([objects[place], validateObject(objects[place])]).toStrictEqual([objects[place], 'valid']);
            version.didDocumentData = { memeplex: objects[place] };
        }
        return version;
    });
}

// What the views returned before they had an index: every publication they
// list, newest first by creation, tested in turn.
type Internals = {
    publications: Map<string, Publication>;
    searchTexts: Map<string, string>;
    filed: Map<string, { body?: string }>;
    bodyStore: { get(cid: string | undefined): { words: string } | undefined };
    byAuthor: Map<string, Set<string>>;
    firstOf: Map<string, string>;
    findIndexes: unknown[];
    excluded(publication: Publication, hides: Hidden): boolean;
    under(index: Map<string, Set<string>>, key: string, hides: Hidden): Publication[];
};

const kindOf = (publication: Publication) => publication.memeplex?.kind as string | undefined;
const isArticle = (each: Publication) => typeof each.memeplex?.title === 'string' && each.memeplex.title.trim() !== '';

function scan(index: MemeplexIndex) {
    const inside = index as unknown as Internals;
    const listed = () => [...inside.publications.values()]
        .filter(each => each.state === 'published' && (FIND_KINDS as readonly string[]).includes(kindOf(each)!) && !isBoost(each.memeplex!))
        .map(publication => ({
            publication,
            time: publication.versions[0]?.outcome === 'attributed' ? Date.parse(publication.versions[0].position.time) : NaN,
            text: inside.searchTexts.get(publication.did!) ?? '',
            body: inside.filed.get(publication.did!)?.body,
        }))
        .sort((a, b) => b.time - a.time || (a.publication.did! < b.publication.did! ? -1 : 1));
    type Found = ReturnType<typeof listed>[number];
    const finding = (matches: (each: Found) => boolean, kinds: readonly string[], titled: boolean | undefined, hides: Hidden) => {
        const found: Publication[] = [];

        for (const each of listed()) {
            if (found.length > FIND_RESULTS) {
                break;
            }

            const { publication } = each;

            if (matches(each) && kinds.includes(kindOf(publication)!)
                && (titled === undefined || kindOf(publication) !== 'post' || isArticle(publication) === titled)
                && !inside.excluded(publication, hides)) {
                found.push(publication);
            }
        }
        return found;
    };
    const labelledWith = (tag: string, labellers: ReadonlySet<string>, hides: Hidden) => {
        const found = new Set<string>();
        const checked = new Set<string>();

        for (const labeller of labellers) {
            for (const object of inside.under(inside.byAuthor, labeller, hides)) {
                const { target } = object.memeplex!;
                const first = typeof target === 'string' ? inside.firstOf.get(target) : undefined;

                if (object.state !== 'published' || kindOf(object) !== 'tag' || object.memeplex!.tag !== tag || first === undefined || checked.has(first)) {
                    continue;
                }
                checked.add(first);

                const publication = inside.publications.get(first);

                if (publication && index.labels(publication, labellers, hides).some(label => label.tag === tag)) {
                    found.add(first);
                }
            }
        }
        return found;
    };

    return {
        search: (words: string[], kinds: readonly string[], titled: boolean | undefined, hides: Hidden) => {
            const matches = matcher(words);

            return finding(each => matches(each.text, (each.body !== undefined ? inside.bodyStore.get(each.body)?.words : undefined) ?? ''), kinds, titled, hides);
        },
        tagged: (tag: string, kinds: readonly string[], titled: boolean | undefined, hides: Hidden, labellers: ReadonlySet<string>) => {
            const labelled = labelledWith(tag, labellers, hides);

            return finding(({ publication }) => (Array.isArray(publication.memeplex!.tags) && publication.memeplex!.tags.includes(tag))
                || labelled.has(publication.did!), kinds, titled, hides);
        },
        recent: (kinds: readonly string[], titled: boolean | undefined, hides: Hidden) => finding(() => true, kinds, titled, hides),
    };
}

const didsOf = (list: Publication[]) => list.map(each => each.did);

// Builds an index of random publications, changes it in rounds, and after
// each round compares many random queries with the scan.
function run(seed: number, size: number, rounds: number, changes: number) {
    const { next, below, pick } = random(seed);
    const index = new MemeplexIndex();
    const listed = new Map<string, { n: number; block: number; author: (typeof authors)[number] }>();
    const objects: string[] = [];
    const bodies: string[] = [];
    let count = 0;
    let block = 200;
    let indexes = 0;
    // What the queries came across: a match in a body only, and a label.
    const seen = new Set<string>();

    for (const [did, history] of grantHistories) {
        index.put(did, history);
    }

    const text = (words: number) => Array.from({ length: words }, () => pick(WORDS)).join(pick([' ', ', ', '. ', '-']));
    const body = () => {
        const cid = `bafkreibody${suffix(below(Math.max(1, bodies.length + 3)))}`;

        if (!bodies.includes(cid)) {
            bodies.push(cid);
        }
        return { cid, type: 'text/markdown', bytes: 10 };
    };
    const tags = () => (next() < 0.4 ? { tags: [...new Set(Array.from({ length: 1 + below(2) }, () => pick(TAGS)))] } : {});
    const content = (by: (typeof authors)[number]): Record<string, unknown> => {
        const base = { v: 1, author: by.signer.did, grant: by.grant };
        const roll = next();

        if (roll < 0.15) {
            return { ...base, kind: 'post', title: text(1 + below(3)), content: body(), ...tags() };
        }
        if (roll < 0.25) {
            return { ...base, kind: 'paper', title: text(2), summary: text(4), authors: [by.signer.did], content: body(), ...tags() };
        }
        if (roll < 0.32 && objects.length > 0) {
            const target = pick(objects);

            return { ...base, kind: 'post', target, targetVersion: `bagaaierb${'q'.repeat(50)}`, ...(next() < 0.5 ? { text: text(3) } : {}) };
        }
        if (roll < 0.38 && objects.length > 0) {
            return { ...base, kind: 'reply', target: pick(objects), targetVersion: `bagaaierb${'q'.repeat(50)}`, text: text(4), ...tags() };
        }
        return { ...base, kind: 'post', text: text(1 + below(12)), ...tags() };
    };
    // Publishes a new object or changes one already published: an edit, a
    // withdrawal, or the same history again.
    const change = () => {
        const roll = next();

        if (roll < 0.15 && listed.size > 0) {
            // A label: a word tag on the version shown, or on another.
            const target = pick([...listed.keys()]);
            const shown = index.publication(target);
            const version = shown && next() < 0.8 ? shown.versions[shown.current!].opid! : `bagaaierb${'q'.repeat(50)}`;
            const by = pick(labellers);
            const n = count++;

            index.put(`did:cid:bagaaiera${'q'.repeat(38)}${suffix(n)}`, copy(templates.created, n, block++, [
                { v: 1, author: by.signer.did, grant: by.grant, kind: 'tag', target, targetVersion: version, tag: pick(TAGS) },
            ]));
            return;
        }
        if (roll < 0.45 && listed.size > 0) {
            const [did, { n, block: created, author }] = pick([...listed.entries()]);
            const how = next();
            const history = how < 0.6
                ? copy(templates.edited, n, created, [content(author), content(author)])
                : how < 0.8
                    ? copy(templates.deleted, n, created, [content(author)])
                    : copy(templates.created, n, created, [content(author)]);

            index.put(did, history);
            return;
        }
        if (roll < 0.6 && bodies.length > 0) {
            const cid = pick(bodies);

            const words = Array.from({ length: 1 + below(4) }, () => pick(BODY_WORDS)).join(' ');

            index.setBody(cid, next() < 0.9 ? `# ${text(2)}\n\n${words}` : undefined);
            return;
        }

        const author = pick(authors);
        const n = count++;
        const history = copy(templates.created, n, block, [content(author)]);
        const did = history[0].didDocument!.id as string;

        // Several publications share a block, so that the order of a tie is by DID.
        block += below(3);
        index.put(did, history);
        objects.push(did);
        listed.set(did, { n, block: history[0].didDocumentMetadata!.timestamp!.upperBound!.height as number, author });
    };
    const query = () => {
        const oracle = scan(index);
        const kinds = pick([FIND_KINDS, ['post'], ['paper'], ['reply', 'post'], []] as (readonly string[])[]);
        const titled = pick([undefined, undefined, true, false]);
        const everyone = [...authors, ...labellers].map(each => each.signer.did);
        const hides: Hidden = new Set(next() < 0.3 ? [pick(everyone), ...(objects.length > 0 ? [pick(objects)] : [])] : []);
        const roll = next();

        if (roll < 0.6) {
            const words = [...new Set(Array.from({ length: 1 + below(3) }, () => {
                const word = pick(next() < 0.3 ? BODY_WORDS : WORDS).normalize('NFKC').toLowerCase();

                return next() < 0.4 ? Array.from(word).slice(0, 1 + below(3)).join('') : word;
            }).concat(next() < 0.1 ? ['nothing'] : []))];

            const expected = didsOf(oracle.search(words, kinds, titled, hides));

            expect([seed, 'search', words, didsOf(index.search(words, kinds, titled, hides))]).toStrictEqual([seed, 'search', words, expected]);
            if (expected.length > 0 && words.some(word => BODY_WORDS.includes(word))) {
                seen.add('body');
            }
        }
        else if (roll < 0.9) {
            const tag = pick([...TAGS, 'none']);
            const chosen: ReadonlySet<string> = new Set(next() < 0.6 ? labellers.filter(() => next() < 0.7).map(each => each.signer.did) : []);

            const expected = oracle.tagged(tag, kinds, titled, hides, chosen);

            expect([seed, 'tagged', tag, didsOf(index.tagged(tag, kinds, titled, hides, chosen))]).toStrictEqual([seed, 'tagged', tag, didsOf(expected)]);
            if (expected.some(each => !(each.memeplex!.tags as string[] | undefined)?.includes(tag))) {
                seen.add('label');
            }
        }
        else {
            expect([seed, 'recent', didsOf(index.recent(kinds, titled, hides))])
                .toStrictEqual([seed, 'recent', didsOf(oracle.recent(kinds, titled, hides))]);
        }
    };

    for (let at = 0; at < size; at++) {
        change();
    }
    for (let round = 0; round < rounds; round++) {
        if (next() < 0.3) {
            index.setBlocked(next() < 0.5 ? [] : [pick(authors).signer.did, ...(objects.length > 0 ? [pick(objects)] : [])]);
        }
        for (let at = 0; at < 40; at++) {
            query();
        }
        indexes = Math.max(indexes, (index as unknown as Internals).findIndexes.length);

        const many = below(changes);

        for (let at = 0; at < many; at++) {
            change();
        }
    }

    for (const publication of index.snapshot()) {
        if (publication.state === 'published') {
            seen.add(kindOf(publication) === 'post' ? (isBoost(publication.memeplex!) ? 'boost' : isArticle(publication) ? 'article' : 'post') : kindOf(publication)!);
        }
        else {
            seen.add(publication.state);
        }
    }

    return { indexes, seen };
}

describe('the find views', () => {
    it('return what a test of every listed publication returns, with few publications', () => {
        for (let seed = 1; seed <= 20; seed++) {
            expect(run(seed, 30, 15, 30).indexes).toBe(0);
        }
    });

    it('return what a test of every listed publication returns, as publications change and the indexes are made and merged', () => {
        for (let seed = 101; seed <= 103; seed++) {
            const { indexes, seen } = run(seed, 3000, 25, 1200);

            // More than one index was read at once, and every kind of publication
            // and of match took part.
            expect(indexes).toBeGreaterThan(1);
            expect([...seen].sort()).toStrictEqual(['article', 'body', 'boost', 'label', 'paper', 'post', 'reply', 'tag', 'withdrawn']);
        }
    });
});
