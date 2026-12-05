import { MemeplexIndex } from '@didcid/memeplex';
import type { ResolvedVersion } from '@didcid/memeplex';
import { History } from './attribution-vectors.ts';
import { agent, cid, exported } from './grant-vectors.ts';
import type { Signer } from './grant-vectors.ts';

// The index of publications that continue across objects:
// docs/plans/memeplex-1436.md, "Continuing a publication". A chain is one
// publication in every view, listed once at its first object's creation and
// found by the DID of any object in it.

let alice: Signer, bob: Signer, web: Signer, bot: Signer, other: Signer;
let agents: Signer[];
const evidence = new Map<string, ResolvedVersion[]>();
let requests = 0;

async function record(history: History): Promise<string> {
    evidence.set(history.did, (await exported(agents, history.steps)).history);
    return history.did;
}

const filled = (dids: Iterable<string> = evidence.keys()) => {
    const index = new MemeplexIndex();

    for (const did of dids) index.put(did, evidence.get(did)!);
    return index;
};

const grantTo = (user: Signer, client: Signer) => History.create(user, {
    memeplexGrant: { v: 1, client: client.did, request: `did:cid:request${requests++}` },
}, 100);

let aliceGrant: History, aliceGrantToBot: History, bobGrant: History;
// Alice's post, published through `web` at 200 and continued under her own key
// at 300; `between` is a post of hers at 250; `stray` a later continuation
// of the original that does not count.
let original: string, continuation: string, between: string, stray: string;
let firstVersion: string, cutVersion: string;
const dids: Record<string, string> = {};

beforeAll(async () => {
    [alice, bob, web, bot, other] = await Promise.all([0x61, 0x62, 0x63, 0x64, 0x65].map(agent));
    agents = [alice, bob, web, bot, other];
    aliceGrant = await grantTo(alice, web);
    aliceGrantToBot = await grantTo(alice, bot);
    bobGrant = await grantTo(bob, bot);
    for (const grant of [aliceGrant, aliceGrantToBot, bobGrant]) await record(grant);

    const by = (user: Signer, grant?: History) => ({ v: 1, author: user.did, ...(grant ? { grant: grant.did } : {}) });
    const continues = async (of: History, at: number) => ({ continues: of.did, continuesVersion: await cid(of.steps[at].operation) });

    const post = await History.create(web, { memeplex: { ...by(alice, aliceGrant), kind: 'post', text: 'Archon first.', tags: ['archon'] } }, 200);
    await post.update(web, { didDocumentData: { memeplex: { ...by(alice, aliceGrant), kind: 'post', text: 'Archon, too late.', tags: ['archon'] } } }, 400);
    const next = await History.create(alice, { memeplex: { ...by(alice), kind: 'post', text: 'Memeplex continued.', tags: ['continued'], ...await continues(post, 0) } }, 300);
    original = await record(post);
    continuation = await record(next);
    [firstVersion, cutVersion] = evidence.get(original)!.map(each => each.didDocumentMetadata!.versionId!);
    between = await record(await History.create(web, { memeplex: { ...by(alice, aliceGrant), kind: 'post', text: 'In between.' } }, 250));
    stray = await record(await History.create(alice, { memeplex: { ...by(alice), kind: 'post', text: 'Later.', ...await continues(post, 0) } }, 350));

    const respond = (user: Signer, grant: History, client: Signer, target: string, versionId: string, more: Record<string, unknown>, block: number) =>
        History.create(client, { memeplex: { ...by(user, grant), target, targetVersion: versionId, ...more } }, block);
    const continuationVersion = evidence.get(continuation)![0].didDocumentMetadata!.versionId!;

    dids.replyToOriginal = await record(await respond(bob, bobGrant, bot, original, firstVersion, { kind: 'reply', text: 'On the first.' }, 260));
    dids.replyToContinuation = await record(await respond(bob, bobGrant, bot, continuation, continuationVersion, { kind: 'reply', text: 'On the second.' }, 360));
    dids.boost = await record(await respond(bob, bobGrant, bot, continuation, continuationVersion, { kind: 'post' }, 370));
    dids.labelOnContinuation = await record(await respond(bob, bobGrant, bot, continuation, continuationVersion, { kind: 'tag', tag: 'spam' }, 380));
    dids.ratingOfOriginal = await record(await respond(bob, bobGrant, bot, original, firstVersion, { kind: 'rating', rating: 1, min: 1, max: 5 }, 270));
    dids.ratingOfContinuation = await record(await respond(bob, bobGrant, bot, continuation, continuationVersion, { kind: 'rating', rating: 5, min: 1, max: 5 }, 390));

    // Bob's reply to the original, continued from another client: one reply.
    const reply = await respond(bob, bobGrant, bot, original, firstVersion, { kind: 'reply', text: 'A reply.' }, 280);
    dids.reply = await record(reply);
    dids.replyContinued = await record(await History.create(bob, {
        memeplex: { ...by(bob), kind: 'reply', target: original, targetVersion: firstVersion, text: 'A reply, continued.', ...await continues(reply, 0) },
    }, 290));

    // A feed of Alice's, continued from another client.
    const lists = { cid: await cid({ lists: 1 }), type: 'application/json', bytes: 100 };
    const feed = await History.create(web, { memeplex: { ...by(alice, aliceGrant), kind: 'feed', title: 'Reading', content: lists } }, 210);
    dids.feed = await record(feed);
    dids.feedContinued = await record(await History.create(bot, {
        memeplex: { ...by(alice, aliceGrantToBot), kind: 'feed', title: 'Reading, moved', content: lists, ...await continues(feed, 0) },
    }, 310));
}, 240_000);

describe('a chain', () => {
    it('is one publication, found by any of its DIDs and identified by its first', () => {
        const index = filled();
        const publication = index.publication(continuation)!;

        expect(index.publication(original)).toBe(publication);
        expect(publication).toMatchObject({ state: 'published', did: original, head: continuation, chain: [original, continuation] });
        expect(publication.memeplex!.text).toBe('Memeplex continued.');
        // The original's edit anchored after the continuation's creation does not count.
        expect(publication.versions.map(each => [each.did, each.outcome])).toStrictEqual([
            [original, 'attributed'], [original, 'unattributed'], [continuation, 'attributed'],
        ]);
        expect(index.publication(stray)).toBeUndefined();
        expect(index.unchained(stray)).toBe('not-successor');
        expect(index.unchained(continuation)).toBeUndefined();
    });

    it('serves any attributed version of any object in it, by any of its DIDs', () => {
        const index = filled();

        for (const did of [original, continuation]) {
            expect(index.revision(did, firstVersion)).toMatchObject({ did: original, current: 0, memeplex: { text: 'Archon first.' } });
            expect(index.revision(did, cutVersion)).toBe('no-revision');
        }
    });

    it('is listed once, at its first object\'s creation, in a timeline, search, tag and recent views, and author counts', () => {
        const index = filled();
        const timeline = index.timeline([alice.did]).map(each => each.did);

        expect(timeline).toStrictEqual([between, original]);
        expect(index.search(['memeplex']).map(each => each.did)).toStrictEqual([original]);
        // The tags of the version shown, which is the continuation's.
        expect(index.tagged('continued').map(each => each.did)).toStrictEqual([original]);
        expect(index.tagged('archon')).toStrictEqual([]);
        expect(index.recent().map(each => each.did!).filter(did => [original, continuation, stray].includes(did))).toStrictEqual([original]);
        expect(index.feeds(alice.did).map(each => [each.did, each.memeplex!.title])).toStrictEqual([[dids.feed, 'Reading, moved']]);
        expect(index.size.publications).toBe(index.snapshot().length);

        // Alice's agent, named so that an author search finds her.
        index.put(alice.did, [{
            didDocument: { id: alice.did }, didDocumentData: { name: 'Alice' }, didDocumentRegistration: { type: 'agent', registry: 'hyperswarm' }, didDocumentMetadata: {},
        }]);
        expect(index.authors(['alice'])).toMatchObject([{ did: alice.did, publications: 2 }]);
    });

    it('takes the responses to any object in it as its own', () => {
        const index = filled();

        for (const did of [original, continuation]) {
            expect(index.thread(did).map(each => each.publication.did)).toStrictEqual([dids.replyToOriginal, dids.reply, dids.replyToContinuation]);
            expect(index.boosts(did).map(each => each.did)).toStrictEqual([dids.boost]);
            expect(index.tags(did)).toStrictEqual(new Map([['spam', [bob.did]]]));
            // Bob's ratings of the two objects are of one publication: the later counts.
            expect(index.ratings(did)).toMatchObject({ ratings: [{ did: dids.ratingOfContinuation }], mean: 1 });
        }
        expect(index.publication(dids.replyContinued)).toBe(index.publication(dids.reply));
        expect(index.labels(index.publication(original)!, new Set([bob.did]))).toStrictEqual([{ tag: 'spam', author: bob.did }]);
        expect(index.activity(alice.did).map(each => each.did)).toStrictEqual(
            [dids.ratingOfContinuation, dids.labelOnContinuation, dids.boost, dids.replyToContinuation, dids.reply, dids.ratingOfOriginal, dids.replyToOriginal]);
    });

    it('is covered by a block list or a reader\'s hides that names any of its DIDs', () => {
        for (const named of [original, continuation]) {
            const index = filled();

            expect(index.timeline([alice.did], undefined, undefined, new Set([named])).map(each => each.did)).toStrictEqual([between]);
            expect(index.publication(original, new Set([named]))).toBeUndefined();
            index.setBlocked([named]);
            expect(index.publication(original)).toBeUndefined();
            expect(index.publication(continuation)).toBeUndefined();
            expect(index.thread(original)).toStrictEqual([]);
            expect(index.recent().map(each => each.did)).not.toContain(original);
        }
    });
});

describe('the order evidence arrives in', () => {
    it('makes no difference: a continuation before its original, or after, and a rebuild', () => {
        const all = [...evidence.keys()];
        const expected = filled(all).snapshot();

        expect(filled([...all].reverse()).snapshot()).toStrictEqual(expected);

        // The continuation alone continues nothing it holds; the original
        // arriving makes them one.
        const index = new MemeplexIndex();

        index.put(continuation, evidence.get(continuation)!);
        expect(index.publication(continuation)).toBeUndefined();
        expect(index.unchained(continuation)).toBe('original');
        for (const did of all) index.put(did, evidence.get(did)!);
        expect(index.snapshot()).toStrictEqual(expected);
        expect(index.publication(continuation)).toMatchObject({ did: original, head: continuation });
    });

    it('takes a chain apart again when its original is taken away', () => {
        const index = filled();

        index.put(original, []);
        expect(index.publication(continuation)).toBeUndefined();
        expect(index.unchained(continuation)).toBe('original');
        expect(index.timeline([alice.did]).map(each => each.did)).toStrictEqual([between]);
        expect(index.snapshot()).toStrictEqual(filled([...evidence.keys()].filter(did => did !== original)).snapshot());
    });
});
