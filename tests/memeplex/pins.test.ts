import request from 'supertest';
import { MemeplexIndex, PINNED } from '@didcid/memeplex';
import type { ResolvedVersion } from '@didcid/memeplex';
import { IndexerClient } from '@didcid/memeplex/client';
import { History } from './attribution-vectors.ts';
import { agent, cid, exported } from './grant-vectors.ts';
import type { Signer } from './grant-vectors.ts';
import { createIndexerApp } from '../../services/memeplex-indexer/src/api.ts';

// Pins: docs/plans/memeplex-reference-1436.md, "Pins". An author pins a
// publication of their own to their profile with a `pinned` tag on it. Only
// the author's own pins count, and a pin follows the publication through its
// chain.

let alice: Signer, bob: Signer, web: Signer, bot: Signer;
let agents: Signer[];
const evidence = new Map<string, ResolvedVersion[]>();
const d: Record<string, string> = {};

async function record(name: string, history: History): Promise<string> {
    evidence.set(history.did, (await exported(agents, history.steps)).history);
    d[name] = history.did;
    return history.did;
}

const versionOf = (name: string, at = 0) => evidence.get(d[name])!.at(at)!.didDocumentMetadata!.versionId!;

function filled(): MemeplexIndex {
    const index = new MemeplexIndex();

    for (const [did, history] of evidence) index.put(did, history);
    return index;
}

const pinnedBy = (index: MemeplexIndex, author: string, hides?: Set<string>) => index.pinned(author, hides).map(each => each.publication.did);

beforeAll(async () => {
    [alice, bob, web, bot] = await Promise.all([0x91, 0x92, 0x93, 0x94].map(agent));
    agents = [alice, bob, web, bot];

    const grantTo = (user: Signer, client: Signer, request: string) => History.create(user, {
        memeplexGrant: { v: 1, client: client.did, request: `did:cid:${request}` },
    }, 100);

    await record('aliceGrant', await grantTo(alice, web, 'pins-alice'));
    await record('bobGrant', await grantTo(bob, bot, 'pins-bob'));

    const aliceBy = { v: 1, author: alice.did, grant: d.aliceGrant };
    const bobBy = { v: 1, author: bob.did, grant: d.bobGrant };
    const content = { cid: await cid({ document: 'pins' }), type: 'application/json', bytes: 10 };

    await record('bobPost', await History.create(bot, { memeplex: { ...bobBy, kind: 'post', text: 'Bob says hello.' } }, 200));
    await record('intro', await History.create(web, { memeplex: { ...aliceBy, kind: 'post', text: 'Start here.' } }, 210));
    await record('essay', await History.create(web, { memeplex: { ...aliceBy, kind: 'post', title: 'An essay', text: 'Words.' } }, 220));
    await record('gone', await (await History.create(web, { memeplex: { ...aliceBy, kind: 'post', text: 'Withdrawn.' } }, 230)).delete(web, 235));
    await record('answer', await History.create(web, { memeplex: { ...aliceBy, kind: 'reply', text: 'Hello, Bob.', target: d.bobPost, targetVersion: versionOf('bobPost') } }, 240));
    await record('shelf', await History.create(web, { memeplex: { ...aliceBy, kind: 'collection', title: 'Everything', content } }, 250));
    await record('feed', await History.create(web, { memeplex: { ...aliceBy, kind: 'feed', title: 'What I read', content } }, 260));
    // A publication of Alice's, continued under her own key.
    await record('first', await History.create(web, { memeplex: { ...aliceBy, kind: 'post', text: 'First.' } }, 270));
    await record('next', await History.create(alice, { memeplex: {
        v: 1, author: alice.did, kind: 'post', text: 'First, continued.', continues: d.first, continuesVersion: versionOf('first'),
    } }, 280));

    const tag = (by: Record<string, unknown>, target: string, value = PINNED) => ({
        memeplex: { ...by, kind: 'tag', target: d[target], targetVersion: versionOf(target), tag: value },
    });

    await record('pinIntro', await History.create(web, tag(aliceBy, 'intro'), 300));
    await record('pinEssay', await (await History.create(web, tag(aliceBy, 'essay'), 310)).delete(web, 320));
    await record('pinGone', await History.create(web, tag(aliceBy, 'gone'), 330));
    await record('pinNext', await History.create(web, tag(aliceBy, 'next'), 340));
    await record('pinBob', await History.create(web, tag(aliceBy, 'bobPost'), 350));
    await record('bobPinsIntro', await History.create(bot, tag(bobBy, 'intro'), 360));
    await record('pinAnswer', await History.create(web, tag(aliceBy, 'answer'), 370));
    await record('pinShelf', await History.create(web, tag(aliceBy, 'shelf'), 380));
    await record('pinFeed', await History.create(web, tag(aliceBy, 'feed'), 390));
    await record('pinIntroAgain', await History.create(web, tag(aliceBy, 'intro'), 395));
    // A tag of another word on the essay, which pins nothing.
    await record('likeEssay', await History.create(web, tag(aliceBy, 'essay', 'favourite'), 400));
}, 240_000);

describe('an author\'s pins', () => {
    it('are the publications of theirs they tagged `pinned`, newest pin first, each once', () => {
        const index = filled();

        expect(pinnedBy(index, alice.did)).toStrictEqual([d.intro, d.feed, d.shelf, d.answer, d.first]);
        // Each with the newest tag that pins it.
        expect(index.pinned(alice.did)[0].pin.did).toBe(d.pinIntroAgain);
    });

    it('ignore a `pinned` tag by anyone else, and a pin on another author\'s publication', () => {
        const index = filled();

        expect(pinnedBy(index, bob.did)).toStrictEqual([]);
        expect(pinnedBy(index, alice.did)).not.toContain(d.bobPost);
    });

    it('leave out a withdrawn pin and a withdrawn publication', () => {
        const index = filled();

        expect(pinnedBy(index, alice.did)).not.toContain(d.essay);
        expect(pinnedBy(index, alice.did)).not.toContain(d.gone);
    });

    it('count a pin on any object of a chain for the publication', () => {
        const index = filled();
        const pinned = index.pinned(alice.did).find(each => each.publication.did === d.first)!;

        expect(pinned.publication.chain).toStrictEqual([d.first, d.next]);
        expect(pinned.pin.did).toBe(d.pinNext);
    });

    it('leave out what the site blocks and the reader hides: the publication, its author, or the pin', () => {
        const index = filled();

        expect(pinnedBy(index, alice.did, new Set([d.shelf]))).toStrictEqual([d.intro, d.feed, d.answer, d.first]);
        expect(pinnedBy(index, alice.did, new Set([d.next]))).toStrictEqual([d.intro, d.feed, d.shelf, d.answer]);
        expect(pinnedBy(index, alice.did, new Set([alice.did]))).toStrictEqual([]);
        index.setBlocked([d.feed, d.pinShelf]);
        expect(pinnedBy(index, alice.did)).toStrictEqual([d.intro, d.answer, d.first]);
        index.setBlocked([d.pinIntroAgain]);
        // The earlier pin on the introduction still counts.
        expect(pinnedBy(index, alice.did)).toStrictEqual([d.feed, d.shelf, d.answer, d.first, d.intro]);
    });

    it('are the same for an index filled in any order', () => {
        const forward = filled();
        const backward = new MemeplexIndex();

        for (const [did, history] of [...evidence].reverse()) backward.put(did, history);
        expect(backward.pinned(alice.did)).toStrictEqual(forward.pinned(alice.did));
    });
});

describe('the indexer\'s pinned read', () => {
    let index: MemeplexIndex;
    let app: ReturnType<typeof createIndexerApp>;

    beforeAll(() => {
        index = filled();
        app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version: { version: 'test', commit: 'test' } });
    });

    async function both(query: Record<string, string>, body: Record<string, unknown>) {
        const got = await request(app).get('/api/v1/pinned').query(query);
        const posted = await request(app).post('/api/v1/pinned').send(body);

        expect([posted.status, posted.body]).toStrictEqual([got.status, got.body]);
        return got;
    }

    it('lists an author\'s pinned publications with the tag that pins each, alike by GET and POST', async () => {
        const got = await both({ author: alice.did }, { authors: [alice.did] });

        expect(got.status).toBe(200);
        expect(got.body.total).toBe(5);
        expect(got.body.publications.map((each: { did: string }) => each.did)).toStrictEqual([d.intro, d.feed, d.shelf, d.answer, d.first]);
        expect(got.body.publications[0].pin).toStrictEqual({ did: d.pinIntroAgain, grant: d.aliceGrant, version: versionOf('intro') });
        expect(got.body.publications[4].pin).toStrictEqual({ did: d.pinNext, grant: d.aliceGrant, version: versionOf('next') });
    });

    it('pages, labels and hides as other reads do', async () => {
        const paged = await both({ author: alice.did, limit: '2', offset: '1' }, { authors: [alice.did], limit: 2, offset: 1 });

        expect([paged.body.total, paged.body.publications.map((each: { did: string }) => each.did)]).toStrictEqual([5, [d.feed, d.shelf]]);

        const labelled = await both(
            { author: alice.did, labellers: alice.did, hideLabels: 'favourite', hides: d.shelf },
            { authors: [alice.did], labellers: [alice.did], hideLabels: ['favourite'], hides: [d.shelf] },
        );

        expect(labelled.body.publications.map((each: { did: string }) => each.did)).toStrictEqual([d.intro, d.feed, d.answer, d.first]);
        // Alice's own `pinned` tag is a word tag she applied, and labels the publication.
        expect(labelled.body.publications[0].labels).toStrictEqual([{ tag: PINNED, author: alice.did }]);
    });

    it('refuses a request without exactly one author', async () => {
        expect((await request(app).get('/api/v1/pinned')).status).toBe(400);
        expect((await request(app).get('/api/v1/pinned').query({ author: [alice.did, bob.did] })).status).toBe(400);
        expect((await request(app).get('/api/v1/pinned').query({ author: 'alice' })).status).toBe(400);
        expect((await request(app).post('/api/v1/pinned').send({ authors: [alice.did, bob.did] })).status).toBe(400);
        expect((await request(app).get('/api/v1/pinned').query({ author: alice.did, hides: 'nobody' })).status).toBe(400);
    });

    it('is read by IndexerClient, by GET and by POST', async () => {
        const server = app.listen(0);

        try {
            const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;

            for (const client of [new IndexerClient(url), new IndexerClient(url, undefined, { post: true })]) {
                const read = await client.pinned(alice.did, { hides: [d.feed] });

                expect(read.publications.map(each => [each.did, each.pin.did])).toStrictEqual([
                    [d.intro, d.pinIntroAgain], [d.shelf, d.pinShelf], [d.answer, d.pinAnswer], [d.first, d.pinNext],
                ]);
            }
        }
        finally {
            await new Promise(resolve => server.close(resolve));
        }
    });
});
