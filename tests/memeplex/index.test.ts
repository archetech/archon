import { MemeplexIndex } from '@didcid/memeplex';
import type { ResolvedVersion } from '@didcid/memeplex';
import { History } from './attribution-vectors.ts';
import { agent, blockTime, cid, exported } from './grant-vectors.ts';
import type { Signer } from './grant-vectors.ts';

// The index of publications: docs/plans/memeplex-1436.md, "A graph anyone can
// reconstruct". Its histories are signed and imported into a Gatekeeper with
// chain receipts, which then resolves their versions, as in attribution-vectors.ts.

let alice: Signer, bob: Signer, carol: Signer, web: Signer, bot: Signer;
let agents: Signer[];
let requests = 0;

// Every history the tests hand to an index: each DID's, at each length it had.
const evidence = new Map<string, ResolvedVersion[][]>();

// Resolves a history at every length from its creation on, so that a test can
// hand an index the DID as it stood at any point.
async function record(history: History): Promise<string> {
    const prefixes: ResolvedVersion[][] = [];

    for (let length = 1; length <= history.steps.length; length++) {
        prefixes.push((await exported(agents, history.steps.slice(0, length))).history);
    }
    evidence.set(history.did, prefixes);
    return history.did;
}

// As record, with the history first as it stood before any of it was anchored:
// what a node holds of an object between its creation and its anchor.
async function recordAnchoring(history: History): Promise<string> {
    await record(history);
    evidence.get(history.did)!.unshift((await exported(agents, history.steps.map(step => ({ ...step, block: undefined })))).history);
    return history.did;
}

const latest = (did: string) => evidence.get(did)!.at(-1)!;
const filled = (dids: Iterable<string> = evidence.keys()) => {
    const index = new MemeplexIndex();

    for (const did of dids) index.put(did, latest(did));
    return index;
};

const grantTo = (user: Signer, client: Signer, more: Record<string, unknown> = {}) => History.create(user, {
    memeplexGrant: { v: 1, client: client.did, request: `did:cid:request${requests++}`, ...more },
}, 100);

let aliceGrant: History, bobGrant: History, carolGrant: History, revokedGrant: History;
let paper: string, post: string, edited: string, withdrawn: string, boost: string, forged: string, pending: string, late: string;
let reply: string, nested: string, gone: string, underGone: string;
let version: string;
const dids: Record<string, string> = {};
// Objects not anchored, and the grants some of them are under.
const waits: Record<string, string> = {};
let unanchoredGrant: History, expiringGrant: History, postsOnlyGrant: History;
// A time at which the expiring grant is still in force.
const NOW = Date.parse(blockTime(500));

beforeAll(async () => {
    [alice, bob, carol, web, bot] = await Promise.all([0x51, 0x52, 0x53, 0x54, 0x55].map(agent));
    agents = [alice, bob, carol, web, bot];
    version = await cid({ version: 1 });

    aliceGrant = await grantTo(alice, web);
    bobGrant = await grantTo(bob, bot);
    carolGrant = await grantTo(carol, web);
    revokedGrant = await (await grantTo(alice, bot)).delete(alice, 400);
    for (const grant of [aliceGrant, bobGrant, carolGrant, revokedGrant]) await record(grant);

    const by = (user: Signer, grant: History) => ({ v: 1, author: user.did, grant: grant.did });
    const content = { cid: await cid({ content: 1 }), type: 'text/markdown', bytes: 100 };

    paper = await record(await History.create(web, {
        memeplex: { ...by(alice, aliceGrant), kind: 'paper', title: 'A paper', summary: 'Its abstract.', authors: [alice.did, bob.did], content },
    }, 200));
    post = await record(await History.create(web, { memeplex: { ...by(alice, aliceGrant), kind: 'post', text: 'First.' } }, 210));
    edited = await record(await (await History.create(web, { memeplex: { ...by(alice, aliceGrant), kind: 'post', text: 'Draft.' } }, 220))
        .update(web, { didDocumentData: { memeplex: { ...by(alice, aliceGrant), kind: 'post', text: 'Final.' } } }, 320));
    withdrawn = await record(await (await History.create(web, { memeplex: { ...by(alice, aliceGrant), kind: 'post', text: 'Oops.' } }, 230))
        .delete(web, 330));
    // Published under a grant that was later revoked: it stays, and the deletion
    // that followed the revocation withdraws nothing.
    late = await record(await (await History.create(bot, { memeplex: { ...by(alice, revokedGrant), kind: 'post', text: 'Kept.' } }, 240))
        .delete(bot, 500));
    // Alice's name under a grant that is Bob's.
    forged = await record(await History.create(bot, { memeplex: { ...by(alice, bobGrant), kind: 'post', text: 'Not hers.' } }, 250));
    pending = await record(await History.create(web, { memeplex: { ...by(alice, aliceGrant), kind: 'post', text: 'Soon.' } }));
    boost = await record(await History.create(bot, { memeplex: { ...by(bob, bobGrant), kind: 'post', target: post, targetVersion: version } }, 260));

    const respond = (user: Signer, grant: History, client: Signer, target: string, more: Record<string, unknown>, block: number) =>
        History.create(client, { memeplex: { ...by(user, grant), target, targetVersion: version, ...more } }, block);

    reply = await record(await respond(bob, bobGrant, bot, post, { kind: 'reply', text: 'Second.' }, 300));
    nested = await record(await respond(carol, carolGrant, web, reply, { kind: 'reply', text: 'Third.' }, 310));
    gone = await record(await (await respond(carol, carolGrant, web, post, { kind: 'reply', text: 'Never mind.' }, 305)).delete(web, 340));
    underGone = await record(await respond(bob, bobGrant, bot, gone, { kind: 'reply', text: 'Mind what?' }, 315));

    dids.bobRating = await record(await respond(bob, bobGrant, bot, paper, { kind: 'rating', rating: 4, min: 1, max: 5 }, 300));
    dids.carolEarly = await record(await respond(carol, carolGrant, web, paper, { kind: 'rating', rating: 1, min: 0, max: 1 }, 300));
    // Carol rates again through the same client; the later one counts.
    dids.carolLate = await record(await respond(carol, carolGrant, web, paper, { kind: 'rating', rating: 0, min: 0, max: 1 }, 350));

    const paperVersion = latest(paper)[0].didDocumentMetadata!.versionId!;
    dids.confirm = await record(await History.create(bot, {
        memeplex: { ...by(bob, bobGrant), kind: 'tag', target: paper, targetVersion: paperVersion, tag: 'coauthor' },
    }, 300));
    dids.bobTag = await record(await respond(bob, bobGrant, bot, post, { kind: 'tag', tag: 'archon' }, 300));
    dids.bobTagAgain = await record(await respond(bob, bobGrant, bot, post, { kind: 'tag', tag: 'archon' }, 301));
    dids.carolTag = await record(await respond(carol, carolGrant, web, post, { kind: 'tag', tag: 'archon' }, 302));
    dids.carolHeart = await record(await respond(carol, carolGrant, web, post, { kind: 'tag', tag: '❤️' }, 303));
    dids.removedTag = await record(await (await respond(carol, carolGrant, web, post, { kind: 'tag', tag: 'spam' }, 304)).delete(web, 306));

    unanchoredGrant = await History.create(alice, { memeplexGrant: { v: 1, client: web.did, request: `did:cid:request${requests++}` } });
    expiringGrant = await grantTo(alice, web, { expiresAt: blockTime(600) });
    postsOnlyGrant = await grantTo(bob, web, { actions: ['memeplex:post'] });
    for (const grant of [unanchoredGrant, expiringGrant, postsOnlyGrant]) await record(grant);

    // `pending` is Alice's post under her grant, not anchored.
    waits.article = await record(await History.create(web, {
        memeplex: { ...by(alice, aliceGrant), kind: 'post', title: 'An article', text: 'Not anchored yet.' },
    }));
    waits.underUnanchored = await record(await History.create(web, { memeplex: { ...by(alice, unanchoredGrant), kind: 'post', text: 'Free.' } }));
    waits.afterRevoked = await record(await History.create(bot, { memeplex: { ...by(alice, revokedGrant), kind: 'post', text: 'Too late.' } }));
    // Anchored at block 700, after its grant's expiry at 600.
    waits.expiring = await recordAnchoring(await History.create(web, { memeplex: { ...by(alice, expiringGrant), kind: 'post', text: 'In time?' } }, 700));
    waits.outOfScope = await record(await History.create(web, {
        memeplex: { ...by(bob, postsOnlyGrant), kind: 'reply', target: post, targetVersion: version, text: 'Not allowed.' },
    }));
    waits.inScope = await record(await History.create(web, { memeplex: { ...by(bob, postsOnlyGrant), kind: 'post', text: 'Allowed.' } }));
    waits.rating = await record(await History.create(web, {
        memeplex: { ...by(alice, aliceGrant), kind: 'rating', target: post, targetVersion: version, rating: 1, min: 0, max: 1 },
    }));
    waits.tag = await record(await History.create(web, {
        memeplex: { ...by(alice, aliceGrant), kind: 'tag', target: post, targetVersion: version, tag: 'archon' },
    }));
    waits.boost = await record(await History.create(web, { memeplex: { ...by(carol, carolGrant), kind: 'post', target: post, targetVersion: version } }));
    // Anchored at block 270, inside its grant's authority.
    waits.anchored = await recordAnchoring(await History.create(web, { memeplex: { ...by(carol, carolGrant), kind: 'post', text: 'Soon there.' } }, 270));
    waits.reply = await record(await History.create(bot, { memeplex: { ...by(bob, bobGrant), kind: 'reply', target: post, targetVersion: version, text: 'Early.' } }));
    waits.nested = await record(await History.create(web, { memeplex: { ...by(carol, carolGrant), kind: 'reply', target: reply, targetVersion: version, text: 'Earlier.' } }));
    waits.elsewhere = await record(await History.create(web, { memeplex: { ...by(carol, carolGrant), kind: 'reply', target: paper, targetVersion: version, text: 'On the paper.' } }));
}, 240_000);

describe('an object as it was at a version', () => {
    it('is what that version said, whatever the object says since', () => {
        const index = filled();
        const { versions } = index.publication(edited)!;
        const first = index.revision(edited, versions[0].opid!) as Exclude<ReturnType<typeof index.revision>, string | undefined>;

        expect(versions.length).toBeGreaterThan(1);
        expect(first.memeplex!.text).not.toBe('Final.');
        expect(first).toMatchObject({ state: 'published', did: edited, current: 0 });
        expect(first.versions).toStrictEqual(versions);
        // The latest version is the publication as it is.
        expect(index.revision(edited, versions.at(-1)!.opid!)).toStrictEqual(index.publication(edited));
    });

    it('is still there for an object since withdrawn, which says it is', () => {
        const index = filled();
        const { versions } = index.publication(withdrawn)!;
        const first = index.revision(withdrawn, versions[0].opid!);

        expect(first).toMatchObject({ state: 'withdrawn', current: 0 });
        expect((first as { memeplex: Record<string, unknown> }).memeplex).toMatchObject({ kind: 'post' });
        // The deletion is no version of what was published.
        expect(versions.at(-1)!.type).toBe('delete');
        expect(index.revision(withdrawn, versions.at(-1)!.opid!)).toBe('no-revision');
    });

    it('is no other version when the one named is not in the history, or is not attributed', () => {
        const index = filled();

        expect(index.revision(post, 'bafyreinotinthehistory')).toBe('no-revision');
        expect(index.revision(forged, 'bafyreianything')).toBeUndefined();
        expect(index.revision('did:cid:nothing', 'bafyreianything')).toBeUndefined();

        const unattributed = index.publication(late)!.versions.find(each => each.outcome !== 'attributed');

        if (unattributed?.opid) {
            expect(index.revision(late, unattributed.opid)).toBe('no-revision');
        }
    });
});

describe('publications', () => {
    it('holds what is attributed and nothing that is only claimed', () => {
        const index = filled();

        expect(index.publication(post)).toMatchObject({ state: 'published', did: post });
        expect(index.publication(edited)!.memeplex!.text).toBe('Final.');
        expect(index.publication(withdrawn)!.state).toBe('withdrawn');
        expect(index.publication(late)).toMatchObject({ state: 'published', current: 0 });
        expect(index.publication(forged)).toBeUndefined();
        expect(index.publication(pending)).toBeUndefined();
        expect(index.publication(aliceGrant.did)).toBeUndefined();
    });

    it('attributes an object once its grant\'s history arrives, whichever came first', () => {
        const index = new MemeplexIndex();

        index.put(post, latest(post));
        expect(index.publication(post)).toBeUndefined();
        index.put(aliceGrant.did, latest(aliceGrant.did));
        expect(index.publication(post)).toMatchObject({ state: 'published' });
    });

    it('reads a grant\'s objects again when the grant\'s history changes', () => {
        const index = new MemeplexIndex();
        const [live, revoked] = evidence.get(revokedGrant.did)!;

        // The deletion at block 500 withdraws the post while the grant is live...
        index.put(revokedGrant.did, live);
        index.put(late, latest(late));
        expect(index.publication(late)!.state).toBe('withdrawn');
        // ...and withdraws nothing once the revocation at block 400 is known.
        index.put(revokedGrant.did, revoked);
        expect(index.publication(late)).toMatchObject({ state: 'published', current: 0 });
    });

    it('forgets a DID whose history is taken away', () => {
        const index = filled();

        index.put(post, []);
        expect(index.publication(post)).toBeUndefined();
        expect(index.timeline([alice.did]).map(each => each.did)).not.toContain(post);
        // The replies to it are publications of their own, and stay.
        expect(index.thread(post).map(each => each.publication.did)).toStrictEqual([reply, nested, gone, underGone]);
        expect(index.snapshot()).toStrictEqual(filled([...evidence.keys()].filter(did => did !== post)).snapshot());
    });
});

describe('views', () => {
    it('lists what authors have published, newest first, without the withdrawn', () => {
        const index = filled();

        expect(index.timeline([alice.did]).map(each => each.did)).toStrictEqual([late, edited, post, paper]);
        expect(index.timeline([alice.did, bob.did, alice.did]).map(each => each.did))
            .toStrictEqual([underGone, reply, boost, late, edited, post, paper]);
        expect(index.timeline([])).toStrictEqual([]);
    });

    it('lists the kinds asked for: posts and papers without the replies, or the replies alone', () => {
        const index = filled();
        const everyone = [alice.did, bob.did];

        // A boost is a post.
        expect(index.timeline(everyone, ['post', 'paper']).map(each => each.did)).toStrictEqual([boost, late, edited, post, paper]);
        expect(index.timeline(everyone, ['reply']).map(each => each.did)).toStrictEqual([underGone, reply]);
        expect(index.timeline(everyone, ['paper']).map(each => each.did)).toStrictEqual([paper]);
        // No kind a timeline does not hold is given for the asking.
        expect(index.timeline(everyone, ['rating', 'tag', 'grant'])).toStrictEqual([]);
        expect(index.timeline(everyone, [])).toStrictEqual([]);
    });

    it('builds a thread, oldest first, keeping a withdrawn reply as a tombstone', () => {
        const thread = filled().thread(post);

        expect(thread.map(each => [each.publication.did, each.depth, each.publication.state])).toStrictEqual([
            [reply, 1, 'published'], [nested, 2, 'published'], [gone, 1, 'withdrawn'], [underGone, 2, 'published'],
        ]);
    });

    // Anyone can publish a chain of replies as long as they like.
    it('builds a thread too deep to walk by recursion', () => {
        const index = filled();
        const template = index.publication(reply)!;
        const root = 'did:cid:deep-0';
        const depth = 20_000;

        // Publications as attribute returns them, filed directly: signing twenty
        // thousand histories would test the Gatekeeper, not the walk.
        const internals = index as unknown as { publications: Map<string, unknown>; byTarget: Map<string, Set<string>> };
        for (let level = 1; level <= depth; level++) {
            const did = `did:cid:deep-${level}`;

            internals.publications.set(did, { ...template, did, memeplex: { ...template.memeplex, target: `did:cid:deep-${level - 1}` } });
            internals.byTarget.set(`did:cid:deep-${level - 1}`, new Set([did]));
        }

        const thread = index.thread(root);
        expect(thread).toHaveLength(depth);
        expect(thread.at(-1)).toMatchObject({ depth, publication: { did: `did:cid:deep-${depth}` } });
    });

    it('is not misfiled by a caller changing a publication it was given', () => {
        const index = filled();

        index.publication(post)!.memeplex!.author = bob.did;
        index.put(post, []);

        expect(() => index.timeline([alice.did, bob.did])).not.toThrow();
        expect(index.timeline([alice.did, bob.did]).map(each => each.did)).not.toContain(post);
    });

    it('lists boosts', () => {
        expect(filled().boosts(post).map(each => each.did)).toStrictEqual([boost]);
    });

    it('counts one rating for each author and averages them', () => {
        const { ratings, mean } = filled().ratings(paper);

        expect(ratings.map(each => each.did)).toStrictEqual([dids.carolLate, dids.bobRating]);
        // Bob's four of five is 0.75 and Carol's thumbs down is 0.
        expect(mean).toBe(0.375);
        expect(filled().ratings(post)).toStrictEqual({ ratings: [] });
    });

    it('groups tags by value, counting an author once for a value', () => {
        expect([...filled().tags(post)]).toStrictEqual([
            ['archon', [bob.did, carol.did].sort()],
            ['❤️', [carol.did]],
        ]);
    });

    it('gives the objects that apply the tags, which their authors withdraw', () => {
        const applied = filled().applied(post);

        const pairs = applied.map(each => `${each.memeplex!.tag} ${each.memeplex!.author}`);

        expect([...new Set(pairs)].sort()).toStrictEqual([`archon ${bob.did}`, `archon ${carol.did}`, `❤️ ${carol.did}`].sort());
        // An author who applied a tag twice has two objects to withdraw, though they count once.
        expect(pairs.length).toBeGreaterThan(new Set(pairs).size);
        expect(new Set(applied.map(each => each.did)).size).toBe(applied.length);
        expect(applied.every(each => each.did?.startsWith('did:') && each.state === 'published')).toBe(true);
        expect(filled().applied('did:cid:nothing-targets-this')).toStrictEqual([]);
    });

    it('reads coauthor confirmations', () => {
        expect(filled().coauthors(paper)).toStrictEqual([{ did: bob.did, status: 'confirmed' }]);
        expect(filled().coauthors(post)).toStrictEqual([]);
    });
});

describe('objects awaiting their anchor', () => {
    const awaited = (list: { did: string }[]) => list.map(each => each.did);
    const byDid = (...list: string[]) => [...list].sort();

    it('lists an object not anchored under a grant that is, with what it says and its grant\'s registry', () => {
        const index = filled();
        const listed = index.awaiting([alice.did], NOW);

        expect(awaited(listed)).toStrictEqual(byDid(pending, waits.article));
        expect(listed.find(each => each.did === pending)).toStrictEqual({
            did: pending,
            memeplex: { v: 1, author: alice.did, grant: aliceGrant.did, kind: 'post', text: 'Soon.' },
            registry: 'BTC:mainnet',
        });
        expect(index.publication(pending)).toBeUndefined();
    });

    it('lists nothing under a grant that is not anchored itself', () => {
        expect(awaited(filled().awaiting([alice.did], NOW))).not.toContain(waits.underUnanchored);
    });

    it('lists nothing under a grant that has ended, has expired by the time asked of, or does not permit the kind', () => {
        const index = filled();

        expect(awaited(index.awaiting([alice.did], NOW))).not.toContain(waits.afterRevoked);
        index.put(waits.expiring, evidence.get(waits.expiring)![0]);
        expect(awaited(index.awaiting([alice.did], NOW))).toContain(waits.expiring);
        expect(awaited(index.awaiting([alice.did], Date.parse(blockTime(600))))).not.toContain(waits.expiring);
        expect(awaited(index.awaiting([bob.did], NOW))).toStrictEqual(byDid(waits.inScope, waits.reply));
        expect(index.awaitingReplies(post, NOW).map(each => each.did)).not.toContain(waits.outOfScope);

        // Before the revocation is known, its grant is in force.
        const before = filled();
        before.put(revokedGrant.did, evidence.get(revokedGrant.did)![0]);
        expect(awaited(before.awaiting([alice.did], NOW))).toContain(waits.afterRevoked);
    });

    it('lists nothing under a grant that has a change not anchored yet', () => {
        const index = filled();
        const history = latest(aliceGrant.did);
        const change = { ...history[history.length - 1], didDocumentMetadata: { versionId: 'bafkrei-change' } };

        expect(awaited(index.awaiting([alice.did], NOW))).toContain(pending);

        index.put(aliceGrant.did, [...history, change]);
        expect(index.awaiting([alice.did], NOW)).toStrictEqual([]);

        index.put(aliceGrant.did, history);
        expect(awaited(index.awaiting([alice.did], NOW))).toContain(pending);
    });

    it('lists the kinds a timeline holds and no others, a boost being a post', () => {
        const index = filled();

        expect(awaited(index.awaiting([alice.did], NOW, ['post', 'paper', 'reply', 'rating', 'tag']))).not.toContain(waits.rating);
        expect(awaited(index.awaiting([alice.did], NOW, ['rating', 'tag']))).toStrictEqual([]);
        expect(awaited(index.awaiting([carol.did], NOW))).toStrictEqual(byDid(waits.boost, waits.nested, waits.elsewhere));
        expect(awaited(index.awaiting([carol.did], NOW, ['post']))).toStrictEqual([waits.boost]);
        expect(awaited(index.awaiting([carol.did], NOW, ['reply']))).toStrictEqual(byDid(waits.nested, waits.elsewhere));
    });

    it('tells articles from other posts as a timeline does', () => {
        const index = filled();

        expect(awaited(index.awaiting([alice.did], NOW, ['post'], true))).toStrictEqual([waits.article]);
        expect(awaited(index.awaiting([alice.did], NOW, ['post'], false))).toStrictEqual([pending]);
    });

    it('lists nothing that was edited or deleted before its creation was anchored', () => {
        const [unanchored] = evidence.get(waits.anchored)!;
        const edited = [...unanchored, { ...unanchored[0], didDocumentMetadata: { versionId: 'bafkrei-edit' } }];
        const deleted = [...unanchored, { ...unanchored[0], didDocumentData: {}, didDocumentMetadata: { versionId: 'bafkrei-delete', deactivated: true } }];

        for (const history of [edited, deleted]) {
            const index = new MemeplexIndex();

            index.put(carolGrant.did, latest(carolGrant.did));
            index.put(waits.anchored, unanchored);
            expect(awaited(index.awaiting([carol.did], NOW))).toStrictEqual([waits.anchored]);

            index.put(waits.anchored, history);
            expect(index.awaiting([carol.did], NOW)).toStrictEqual([]);
            expect(index.publication(waits.anchored)).toBeUndefined();
        }
    });

    it('moves an object to the timeline once it is anchored inside its grant\'s authority', () => {
        const index = new MemeplexIndex();
        const [unanchored, anchored] = evidence.get(waits.anchored)!;

        index.put(carolGrant.did, latest(carolGrant.did));
        index.put(waits.anchored, unanchored);
        expect(awaited(index.awaiting([carol.did], NOW))).toStrictEqual([waits.anchored]);
        expect(index.timeline([carol.did])).toStrictEqual([]);

        index.put(waits.anchored, anchored);
        expect(index.awaiting([carol.did], NOW)).toStrictEqual([]);
        expect(awaited(index.timeline([carol.did]) as { did: string }[])).toStrictEqual([waits.anchored]);
    });

    it('drops an object anchored outside its grant\'s authority, which then appears nowhere', () => {
        const index = new MemeplexIndex();
        const [unanchored, anchored] = evidence.get(waits.expiring)!;

        index.put(expiringGrant.did, latest(expiringGrant.did));
        index.put(waits.expiring, unanchored);
        expect(awaited(index.awaiting([alice.did], NOW))).toStrictEqual([waits.expiring]);

        index.put(waits.expiring, anchored);
        expect(index.awaiting([alice.did], NOW)).toStrictEqual([]);
        expect(index.timeline([alice.did])).toStrictEqual([]);
        expect(index.publication(waits.expiring)).toBeUndefined();
    });

    it('changes none of the attributed views', () => {
        const without = new Set(Object.values(waits).filter(did => did !== waits.anchored && did !== waits.expiring));
        const attributed = (index: MemeplexIndex) => JSON.stringify({
            timeline: index.timeline([alice.did, bob.did, carol.did]),
            thread: index.thread(post),
            publication: index.publication(post),
            boosts: index.boosts(post),
            ratings: [index.ratings(post), index.ratings(paper)],
            tags: [...index.tags(post)],
            snapshot: index.snapshot(),
        });

        without.add(pending);
        expect(attributed(filled())).toBe(attributed(filled([...evidence.keys()].filter(did => !without.has(did)))));
    });

    it('lists by DID whatever the order of arrival', () => {
        const forwards = filled();
        const backwards = filled([...evidence.keys()].reverse());

        for (const index of [forwards, backwards]) {
            const listed = awaited(index.awaiting([alice.did, bob.did, carol.did], NOW));

            expect(listed).toStrictEqual(byDid(...listed));
            expect(listed).toHaveLength(7);
        }
        expect(backwards.awaiting([alice.did, bob.did, carol.did], NOW)).toStrictEqual(forwards.awaiting([alice.did, bob.did, carol.did], NOW));
    });

    it('finds the replies awaiting to an object and to the replies in its thread', () => {
        const index = filled();

        expect(awaited(index.awaitingReplies(post, NOW))).toStrictEqual(byDid(waits.reply, waits.nested));
        expect(awaited(index.awaitingReplies(paper, NOW))).toStrictEqual([waits.elsewhere]);
        expect(index.awaitingReplies('did:cid:nothing', NOW)).toStrictEqual([]);
        expect(index.awaitingReplies(post, NOW).find(each => each.did === waits.nested)!.memeplex.target).toBe(reply);
    });

    it('forgets an object whose history is taken away', () => {
        const index = filled();

        index.put(waits.reply, []);
        index.put(pending, []);
        expect(awaited(index.awaitingReplies(post, NOW))).toStrictEqual([waits.nested]);
        expect(awaited(index.awaiting([alice.did], NOW))).not.toContain(pending);
    });
});

describe('a rebuilt index', () => {
    // A small generator, so that a failing order can be run again.
    const shuffled = <T>(items: T[], seed: number) => {
        const out = [...items];
        let state = seed;
        const next = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;

        for (let index = out.length - 1; index > 0; index--) {
            const other = Math.floor(next() * (index + 1));
            [out[index], out[other]] = [out[other], out[index]];
        }
        return out;
    };

    const views = (index: MemeplexIndex) => JSON.stringify({
        snapshot: index.snapshot(),
        timeline: index.timeline([alice.did, bob.did, carol.did]),
        thread: index.thread(post),
        ratings: index.ratings(paper),
        tags: [...index.tags(post)],
        coauthors: index.coauthors(paper),
        boosts: index.boosts(post),
        awaiting: index.awaiting([alice.did, bob.did, carol.did], NOW),
        awaitingReplies: index.awaitingReplies(post, NOW),
    });

    it('matches one kept up to date, in whatever order the histories arrived and grew', () => {
        const fresh = views(filled());

        for (let seed = 1; seed <= 25; seed++) {
            // Every DID's history at every length it had, with the lengths of one
            // DID in order and the DIDs interleaved at random.
            const arrivals = shuffled([...evidence].flatMap(([did, prefixes]) => prefixes.map((_, length) => ({ did, length }))), seed);
            const reached = new Map<string, number>();
            const index = new MemeplexIndex();

            for (const { did } of arrivals) {
                const length = reached.get(did) ?? 0;

                reached.set(did, length + 1);
                index.put(did, evidence.get(did)![length]);
            }

            expect({ seed, views: views(index) }).toStrictEqual({ seed, views: fresh });
        }
    });

    it('matches after a history is replaced by a shorter one and then restored', () => {
        const index = filled();

        // As a reorganization might: a later operation is gone, then accepted again.
        for (const [did, prefixes] of evidence) {
            index.put(did, prefixes[0]);
        }
        for (const did of shuffled([...evidence.keys()], 7)) {
            index.put(did, latest(did));
        }

        expect(views(index)).toBe(views(filled()));
    });
});
