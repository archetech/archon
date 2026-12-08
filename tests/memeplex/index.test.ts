import { MemeplexIndex } from '@didcid/memeplex';
import type { Reply, ResolvedVersion } from '@didcid/memeplex';
import { History } from './attribution-vectors.ts';
import { agent, cid, exported } from './grant-vectors.ts';
import type { Signer } from './grant-vectors.ts';

// The index of publications: docs/plans/memeplex-1436.md, "A graph anyone can
// reconstruct". Its histories are signed and imported into a Gatekeeper with
// chain receipts, which then resolves their versions, as in attribution-vectors.ts.

let alice: Signer, bob: Signer, carol: Signer, dave: Signer, web: Signer, bot: Signer;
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

const latest = (did: string) => evidence.get(did)!.at(-1)!;
const filled = (dids: Iterable<string> = evidence.keys()) => {
    const index = new MemeplexIndex();

    for (const did of dids) index.put(did, latest(did));
    return index;
};

const grantTo = (user: Signer, client: Signer, more: Record<string, unknown> = {}) => History.create(user, {
    memeplexGrant: { v: 1, client: client.did, request: `did:cid:request${requests++}`, ...more },
}, 100);

let aliceGrant: History, bobGrant: History, carolGrant: History, daveGrant: History, revokedGrant: History;
let paper: string, post: string, edited: string, withdrawn: string, boost: string, forged: string, pending: string, late: string;
let reply: string, nested: string, gone: string, underGone: string;
let version: string;
const dids: Record<string, string> = {};

beforeAll(async () => {
    [alice, bob, carol, web, bot, dave] = await Promise.all([0x51, 0x52, 0x53, 0x54, 0x55, 0x56].map(agent));
    agents = [alice, bob, carol, web, bot, dave];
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

    // Carol's paper lists Alice as a coauthor, and an edit replaces her with Bob.
    const carolPaper = { ...by(carol, carolGrant), kind: 'paper', title: 'Another paper', summary: 'Its abstract.', content };
    dids.carolPaper = await record(await (await History.create(web, { memeplex: { ...carolPaper, authors: [carol.did, alice.did] } }, 270))
        .update(web, { didDocumentData: { memeplex: { ...carolPaper, authors: [carol.did, bob.did] } } }, 370));
    dids.carolSelfReply = await record(await respond(carol, carolGrant, web, dids.carolPaper, { kind: 'reply', text: 'A note on my paper.' }, 380));
    dids.quote = await record(await respond(carol, carolGrant, web, edited, { kind: 'post', text: 'Quoting this.' }, 390));
    // Carol's name under Bob's grant: not attributed.
    dids.forgedReply = await record(await respond(carol, bobGrant, bot, post, { kind: 'reply', text: 'Not hers.' }, 395));

    // Dave's edited post and his reply to it, with tags from Alice, Bob and
    // Carol for the label tests. They are kept apart from the other authors'
    // objects so that the views above are unchanged.
    daveGrant = await grantTo(dave, web);
    await record(daveGrant);
    dids.daveEdited = await record(await (await History.create(web, { memeplex: { ...by(dave, daveGrant), kind: 'post', text: 'Draft.' } }, 400))
        .update(web, { didDocumentData: { memeplex: { ...by(dave, daveGrant), kind: 'post', text: 'Final.' } } }, 450));
    const [draft, final] = latest(dids.daveEdited).map(each => each.didDocumentMetadata!.versionId!);
    const label = (user: Signer, grant: History, client: Signer, target: string, targetVersion: string, tag: string, block: number) =>
        History.create(client, { memeplex: { ...by(user, grant), kind: 'tag', target, targetVersion, tag } }, block);

    dids.carolOnDraft = await record(await label(carol, carolGrant, web, dids.daveEdited, draft, 'misleading', 410));
    dids.bobSpam = await record(await label(bob, bobGrant, bot, dids.daveEdited, final, 'spam', 460));
    dids.bobSpamAgain = await record(await label(bob, bobGrant, bot, dids.daveEdited, final, 'spam', 461));
    dids.aliceSpam = await record(await label(alice, aliceGrant, web, dids.daveEdited, final, 'spam', 462));
    dids.carolNsfw = await record(await label(carol, carolGrant, web, dids.daveEdited, final, 'nsfw', 470));
    dids.carolFire = await record(await label(carol, carolGrant, web, dids.daveEdited, final, '🔥', 471));
    dids.carolWithdrawn = await record(await (await label(carol, carolGrant, web, dids.daveEdited, final, 'satire', 472)).delete(web, 490));
    dids.daveReply = await record(await respond(dave, daveGrant, web, dids.daveEdited, { kind: 'reply', text: 'Adding to this.' }, 500));
    const replyVersion = latest(dids.daveReply)[0].didDocumentMetadata!.versionId!;
    dids.bobOffTopic = await record(await label(bob, bobGrant, bot, dids.daveReply, replyVersion, 'off-topic', 510));

    // Feeds: two of Alice's, one she withdrew, one of Bob's, and one with
    // Alice's name under Bob's grant.
    const lists = await cid({ lists: 1 });
    const feed = (user: Signer, grant: History, title: string) => ({
        memeplex: { ...by(user, grant), kind: 'feed', title, content: { cid: lists, type: 'application/json', bytes: 512 } },
    });

    dids.aliceFeed = await record(await History.create(web, feed(alice, aliceGrant, 'Researchers'), 280));
    dids.aliceFeedEdited = await record(await (await History.create(web, feed(alice, aliceGrant, 'Draft'), 285))
        .update(web, { didDocumentData: feed(alice, aliceGrant, 'Bitcoin') }, 385));
    dids.aliceFeedWithdrawn = await record(await (await History.create(web, feed(alice, aliceGrant, 'Old'), 286)).delete(web, 336));
    dids.bobFeed = await record(await History.create(bot, feed(bob, bobGrant, 'Bob reads'), 287));
    dids.forgedFeed = await record(await History.create(bot, feed(alice, bobGrant, 'Not hers'), 288));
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

describe('grants', () => {
    it('lists the grants each user created, to any client, as the verifier reads them, until their history is taken away', () => {
        const index = filled();
        const listed = (user: Signer) => index.grantsBy(user.did).map(each => [each.did, each.grant.status, (each.grant as { client?: string }).client]);

        expect(listed(alice)).toStrictEqual([[aliceGrant.did, 'valid', web.did], [revokedGrant.did, 'valid', bot.did]].sort());
        expect(index.grantsBy(alice.did).find(each => each.did === revokedGrant.did)!.grant).toHaveProperty('ended');
        expect(listed(web)).toStrictEqual([]);

        index.put(aliceGrant.did, []);
        expect(listed(alice)).toStrictEqual([[revokedGrant.did, 'valid', bot.did]]);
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

        // A copy of the history, so that the change below does not reach the evidence later tests read.
        index.put(post, structuredClone(latest(post)));
        index.publication(post)!.memeplex!.author = bob.did;
        index.put(post, []);

        expect(() => index.timeline([alice.did, bob.did])).not.toThrow();
        expect(index.timeline([alice.did, bob.did]).map(each => each.did)).not.toContain(post);
    });

    it('lists an author\'s published feeds, newest first, without the withdrawn or the unattributed', () => {
        const index = filled();

        expect(index.feeds(alice.did).map(each => each.did)).toStrictEqual([dids.aliceFeedEdited, dids.aliceFeed]);
        expect(index.feeds(alice.did)[0].memeplex!.title).toBe('Bitcoin');
        expect(index.feeds(bob.did).map(each => each.did)).toStrictEqual([dids.bobFeed]);
        expect(index.feeds(carol.did)).toStrictEqual([]);
        expect(index.publication(dids.aliceFeedWithdrawn)!.state).toBe('withdrawn');
        expect(index.publication(dids.forgedFeed)).toBeUndefined();
    });

    it('leaves feeds out of timelines, threads and activity', () => {
        const index = filled();
        const feeds = [dids.aliceFeed, dids.aliceFeedEdited, dids.bobFeed];
        const everyone = [alice.did, bob.did, carol.did, dave.did];
        const listed = [
            ...index.timeline(everyone),
            ...index.timeline(everyone, ['feed']),
            ...everyone.flatMap(author => index.activity(author, ['post', 'paper', 'reply', 'rating', 'tag', 'feed'])),
            ...[post, paper, ...feeds].flatMap(did => index.thread(did).map(each => each.publication)),
        ].map(each => each.did);

        expect(index.timeline(everyone, ['feed'])).toStrictEqual([]);
        expect(listed.filter(did => feeds.includes(did!))).toStrictEqual([]);
        for (const did of feeds) {
            expect(index.publication(did)!.memeplex!.kind).toBe('feed');
        }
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

describe('activity', () => {
    const activity = (index: MemeplexIndex, author: Signer, kinds?: string[]) => index.activity(author.did, kinds).map(each => each.did!);
    const createdAt = (did: string) => Date.parse((filled().publication(did)!.versions[0] as { position: { time: string } }).position.time);

    it('lists replies, boosts, quote posts, tags and ratings by others on the author\'s objects, newest first', () => {
        const listed = activity(filled(), alice);

        expect([...listed].sort()).toStrictEqual([
            boost, reply, dids.quote,
            dids.bobRating, dids.carolEarly, dids.carolLate, dids.confirm,
            dids.bobTag, dids.bobTagAgain, dids.carolTag, dids.carolHeart,
        ].sort());
        const times = listed.map(createdAt);
        expect(times).toStrictEqual([...times].sort((a, b) => b - a));
    });

    it('leaves out the author\'s own responses, withdrawn responses, responses to others and unattributed objects', () => {
        const index = filled();
        const listed = [...activity(index, alice), ...activity(index, carol)];

        expect(listed).not.toContain(dids.carolSelfReply);
        expect(listed).not.toContain(gone);
        expect(listed).not.toContain(dids.removedTag);
        expect(activity(index, alice)).not.toContain(nested);
        expect(index.publication(dids.forgedReply)).toBeUndefined();
        expect(listed).not.toContain(dids.forgedReply);
        // Bob's reply to Carol's withdrawn reply is still a response to Carol.
        expect(activity(index, carol)).toStrictEqual([underGone]);
    });

    it('lists papers by others that list the author as a coauthor, but not the author\'s own', () => {
        const index = filled();

        expect(activity(index, bob)).toStrictEqual([nested, dids.carolPaper, paper]);
        expect(activity(index, alice)).not.toContain(paper);
        expect(activity(index, alice)).not.toContain(dids.carolPaper);
        expect(activity(index, carol)).not.toContain(dids.carolPaper);
    });

    it('follows the coauthors of a paper\'s current version', () => {
        const index = filled();
        const [first, second] = evidence.get(dids.carolPaper)!;

        index.put(dids.carolPaper, first);
        expect(activity(index, alice)).toContain(dids.carolPaper);
        expect(activity(index, bob)).not.toContain(dids.carolPaper);

        index.put(dids.carolPaper, second);
        expect(activity(index, alice)).not.toContain(dids.carolPaper);
        expect(activity(index, bob)).toContain(dids.carolPaper);
    });

    it('filters by kind', () => {
        const index = filled();

        expect(activity(index, alice, ['reply'])).toStrictEqual([reply]);
        expect([...activity(index, alice, ['post'])].sort()).toStrictEqual([boost, dids.quote].sort());
        expect([...activity(index, alice, ['rating'])].sort()).toStrictEqual([dids.bobRating, dids.carolEarly, dids.carolLate].sort());
        expect(activity(index, bob, ['paper'])).toStrictEqual([dids.carolPaper, paper]);
        expect(activity(index, alice, [])).toStrictEqual([]);
    });

    it('gives the same answer when responses and papers arrive before what they depend on', () => {
        const index = new MemeplexIndex();

        for (const did of [...evidence.keys()].reverse()) index.put(did, latest(did));
        for (const author of [alice, bob, carol]) {
            expect(index.activity(author.did)).toStrictEqual(filled().activity(author.did));
        }
    });

    it('lists posts, papers and replies by others whose version shown mentions the author, from when the mention began', async () => {
        const erin = await agent(0x57);
        const signers = [...agents, erin];
        const by = (user: Signer, grant: History) => ({ v: 1, author: user.did, grant: grant.did });
        const at = async (history: History, length = history.steps.length) => (await exported(signers, history.steps.slice(0, length))).history;
        const index = filled();

        // Bob mentions Erin and himself; an edit takes Erin out.
        const mentioning = await (await History.create(bot, { memeplex: { ...by(bob, bobGrant), kind: 'post', text: 'Hello Erin.', mentions: [erin.did, bob.did] } }, 600))
            .update(bot, { didDocumentData: { memeplex: { ...by(bob, bobGrant), kind: 'post', text: 'Hello.' } } }, 620);
        // Carol mentions Erin in a reply to Alice's post, and in a post she withdrew.
        const replying = await History.create(web, { memeplex: { ...by(carol, carolGrant), kind: 'reply', target: post, targetVersion: version, text: 'Erin?', mentions: [erin.did] } }, 610);
        const withdrawnMention = await (await History.create(web, { memeplex: { ...by(carol, carolGrant), kind: 'post', text: 'Erin!', mentions: [erin.did] } }, 611))
            .delete(web, 612);
        // Dave adds a mention of Erin in an edit, which is listed when it was made.
        const dave1 = { ...by(dave, daveGrant), kind: 'post', text: 'Hello.' };
        const added = await (await History.create(web, { memeplex: dave1 }, 614))
            .update(web, { didDocumentData: { memeplex: { ...dave1, text: 'Hello Erin.', mentions: [erin.did] } } }, 615);
        // Dave mentions Erin, takes it out, and puts it back: it began again.
        const again = await (await (await History.create(web, { memeplex: { ...dave1, mentions: [erin.did] } }, 601))
            .update(web, { didDocumentData: { memeplex: dave1 } }, 602))
            .update(web, { didDocumentData: { memeplex: { ...dave1, text: 'Hello again.', mentions: [erin.did] } } }, 616);
        // Erin mentions herself.
        const erinGrant = await grantTo(erin, web);
        const own = await History.create(web, { memeplex: { ...by(erin, erinGrant), kind: 'post', text: 'Me.', mentions: [erin.did] } }, 613);

        index.put(erinGrant.did, await at(erinGrant));
        index.put(mentioning.did, await at(mentioning, 1));
        index.put(replying.did, await at(replying));
        index.put(withdrawnMention.did, await at(withdrawnMention));
        index.put(own.did, await at(own));
        index.put(added.did, await at(added, 1));
        index.put(again.did, await at(again, 2));

        expect(index.activity(erin.did).map(each => each.did)).toStrictEqual([replying.did, mentioning.did]);
        expect(index.activity(erin.did).map(each => each.mentionedAt)).toStrictEqual([undefined, undefined]);
        expect(index.activity(erin.did, ['reply']).map(each => each.did)).toStrictEqual([replying.did]);
        expect(index.activity(erin.did, undefined, new Set([bob.did])).map(each => each.did)).toStrictEqual([replying.did]);

        index.put(added.did, await at(added));
        index.put(again.did, await at(again));

        // When a version was anchored.
        const anchored = (did: string, version: number) => (index.publication(did)!.versions[version] as { position: { time: string } }).position.time;
        const edited = index.activity(erin.did);

        expect(edited.map(each => each.did)).toStrictEqual([again.did, added.did, replying.did, mentioning.did]);
        expect(edited.map(each => each.mentionedAt)).toStrictEqual([anchored(again.did, 2), anchored(added.did, 1), undefined, undefined]);
        expect(Date.parse(anchored(added.did, 1))).toBeGreaterThan(Date.parse(anchored(added.did, 0)));

        index.put(mentioning.did, await at(mentioning));
        expect(index.activity(erin.did).map(each => each.did)).toStrictEqual([again.did, added.did, replying.did]);

        index.setBlocked([carol.did, dave.did]);
        expect(index.activity(erin.did)).toStrictEqual([]);
    });
});

describe('block lists', () => {
    const blocking = (dids: string[]) => {
        const index = filled();

        index.setBlocked(dids);
        return index;
    };

    it('leaves a blocked author\'s objects out of every view', () => {
        const index = blocking([bob.did]);
        const bobs = [reply, underGone, boost, dids.bobRating, dids.confirm, dids.bobTag, dids.bobTagAgain];

        for (const did of bobs) {
            expect(index.publication(did)).toBeUndefined();
            expect(index.revision(did, filled().publication(did)!.versions[0].opid!)).toBeUndefined();
        }
        expect(index.timeline([alice.did, bob.did]).map(each => each.did)).toStrictEqual([late, edited, post, paper]);
        expect(index.timeline([bob.did])).toStrictEqual([]);
        expect([...index.activity(alice.did).map(each => each.did!)].sort())
            .toStrictEqual([dids.quote, dids.carolEarly, dids.carolLate, dids.carolTag, dids.carolHeart].sort());
        expect(index.activity(bob.did)).toStrictEqual(filled().activity(bob.did));
        expect(index.boosts(post)).toStrictEqual([]);
        // Bob's rating does not count, and Carol's later one is the only one left.
        expect(index.ratings(paper)).toStrictEqual({ ratings: [filled().publication(dids.carolLate)], mean: 0 });
        expect([...index.tags(post)]).toStrictEqual([['archon', [carol.did]], ['❤️', [carol.did]]]);
        expect(index.applied(post).map(each => each.memeplex!.author)).not.toContain(bob.did);
        // Bob's confirmation is a blocked tag, so he is only listed.
        expect(index.coauthors(paper)).toStrictEqual([{ did: bob.did, status: 'listed' }]);
    });

    it('leaves a blocked object out of every view, and nothing else by its author', () => {
        const index = blocking([post, dids.carolHeart, paper]);

        expect(index.publication(post)).toBeUndefined();
        expect(index.revision(post, filled().publication(post)!.versions[0].opid!)).toBeUndefined();
        expect(index.timeline([alice.did]).map(each => each.did)).toStrictEqual([late, edited]);
        expect([...index.tags(post)]).toStrictEqual([['archon', [bob.did, carol.did].sort()]]);
        expect(index.applied(post).map(each => each.did)).not.toContain(dids.carolHeart);
        expect(index.activity(alice.did).map(each => each.did)).not.toContain(dids.carolHeart);
        expect(index.coauthors(paper)).toStrictEqual([]);
        expect(index.activity(bob.did).map(each => each.did)).toStrictEqual([nested, dids.carolPaper]);
        // A blocked object has no thread. Other responses to it are not blocked themselves.
        expect(index.thread(post)).toStrictEqual([]);
        expect(index.boosts(post)).toStrictEqual(filled().boosts(post));
    });

    it('leaves a blocked reply out of a thread with every reply under it, and gives a blocked object no thread', () => {
        // The full thread without the replies `gone` selects and everything nested under them.
        const without = (gone: (reply: Reply) => boolean) => {
            let under: number | undefined;

            return filled().thread(post).filter(each => {
                if (under !== undefined && each.depth > under) {
                    return false;
                }
                under = gone(each) ? each.depth : undefined;

                return under === undefined;
            });
        };
        const byBob = without(each => each.publication.memeplex?.author === bob.did);

        expect(byBob.length).toBeLessThan(filled().thread(post).length - 1);
        expect(blocking([bob.did]).thread(post)).toStrictEqual(byBob);
        expect(blocking([reply]).thread(post)).toStrictEqual(without(each => each.publication.did === reply));
        expect(blocking([reply]).thread(post).some(each => each.publication.did === nested)).toBe(false);
        expect(blocking([post]).thread(post)).toStrictEqual([]);

        // A listed object has no thread even when the index holds no history for it.
        const emptied = blocking([post]);

        emptied.put(post, []);
        expect(emptied.thread(post)).toStrictEqual([]);
    });

    it('restores what it blocked when the DID is taken off the list', () => {
        const index = blocking([bob.did, post]);
        const unblocked = filled();

        index.setBlocked([]);
        expect(index.timeline([alice.did, bob.did])).toStrictEqual(unblocked.timeline([alice.did, bob.did]));
        expect(index.thread(post)).toStrictEqual(unblocked.thread(post));
        expect(index.publication(post)).toStrictEqual(unblocked.publication(post));
        expect(index.coauthors(paper)).toStrictEqual(unblocked.coauthors(paper));
        expect(index.activity(alice.did)).toStrictEqual(unblocked.activity(alice.did));
    });

    it('leaves a blocked author\'s feeds and a blocked feed out of the feeds listed', () => {
        expect(blocking([alice.did]).feeds(alice.did)).toStrictEqual([]);
        expect(blocking([dids.aliceFeed]).feeds(alice.did).map(each => each.did)).toStrictEqual([dids.aliceFeedEdited]);
        expect(blocking([dids.aliceFeed]).publication(dids.aliceFeed)).toBeUndefined();
        expect(blocking([alice.did]).feeds(bob.did)).toStrictEqual(filled().feeds(bob.did));
    });

    it('keeps every publication it holds', () => {
        expect(blocking([bob.did, post]).snapshot()).toStrictEqual(filled().snapshot());
    });
});

describe('hidden authors', () => {
    const hiding = (...signers: Signer[]) => new Set(signers.map(each => each.did));

    it('leaves a hidden author\'s objects out of every view', () => {
        const index = filled();
        const hides = hiding(bob);
        const bobs = [reply, underGone, boost, dids.bobRating, dids.confirm, dids.bobTag, dids.bobTagAgain];

        for (const did of bobs) {
            expect(index.publication(did, hides)).toBeUndefined();
            expect(index.revision(did, index.publication(did)!.versions[0].opid!, hides)).toBeUndefined();
            expect(index.publication(did)).toBeDefined();
        }
        expect(index.timeline([alice.did, bob.did], undefined, undefined, hides).map(each => each.did)).toStrictEqual([late, edited, post, paper]);
        expect(index.timeline([bob.did], undefined, undefined, hides)).toStrictEqual([]);
        expect([...index.activity(alice.did, undefined, hides).map(each => each.did!)].sort())
            .toStrictEqual([dids.quote, dids.carolEarly, dids.carolLate, dids.carolTag, dids.carolHeart].sort());
        expect(index.boosts(post, hides)).toStrictEqual([]);
        expect(index.boosts(post)).not.toStrictEqual([]);
        expect(index.ratings(paper, hides)).toStrictEqual({ ratings: [index.publication(dids.carolLate)], mean: 0 });
        expect([...index.tags(post, hides)]).toStrictEqual([['archon', [carol.did]], ['❤️', [carol.did]]]);
        expect(index.applied(post, hides).map(each => each.memeplex!.author)).not.toContain(bob.did);
        expect(index.applied(post).map(each => each.memeplex!.author)).toContain(bob.did);
    });

    it('gives the same views as a block list of the same authors', () => {
        const hides = hiding(bob, carol);
        const blocked = filled();

        blocked.setBlocked(hides);
        const index = filled();

        expect(index.timeline([alice.did, bob.did, carol.did], undefined, undefined, hides)).toStrictEqual(blocked.timeline([alice.did, bob.did, carol.did]));
        expect(index.thread(post, hides)).toStrictEqual(blocked.thread(post));
        expect(index.activity(alice.did, undefined, hides)).toStrictEqual(blocked.activity(alice.did));
        expect(index.ratings(paper, hides)).toStrictEqual(blocked.ratings(paper));
        expect([...index.tags(post, hides)]).toStrictEqual([...blocked.tags(post)]);
    });

    it('leaves a hidden author\'s reply out of a thread with every reply under it, and gives their object no thread', () => {
        const index = filled();
        const full = index.thread(post);
        const byBob = (each: Reply) => each.publication.memeplex?.author === bob.did;
        const thread = index.thread(post, hiding(bob));

        expect(full.some(byBob)).toBe(true);
        expect(full.some(each => each.publication.did === nested)).toBe(true);
        expect(thread.some(byBob)).toBe(false);
        // Carol's reply to Bob's reply goes with it.
        expect(thread.some(each => each.publication.did === nested)).toBe(false);
        expect(thread.map(each => each.publication.did)).toStrictEqual([gone]);
        expect(index.thread(post, hiding(alice))).toStrictEqual([]);
    });

    it('applies the site\'s block lists first, and can only narrow what they leave', () => {
        const index = filled();

        index.setBlocked([carol.did]);
        expect(index.timeline([carol.did], undefined, undefined, hiding(bob))).toStrictEqual([]);
        expect(index.timeline([carol.did], undefined, undefined, new Set())).toStrictEqual([]);
        expect([...index.tags(post, hiding(bob))]).toStrictEqual([]);
        expect(index.thread(post, hiding(bob))).toStrictEqual([]);
        expect(index.publication(dids.carolTag, new Set())).toBeUndefined();
    });

    it('keeps nothing of a read\'s hidden authors for the next read', () => {
        const index = filled();

        index.timeline([alice.did, bob.did], undefined, undefined, hiding(bob));
        index.thread(post, hiding(bob));
        expect(index.timeline([alice.did, bob.did])).toStrictEqual(filled().timeline([alice.did, bob.did]));
        expect(index.thread(post)).toStrictEqual(filled().thread(post));
        expect(index.snapshot()).toStrictEqual(filled().snapshot());
    });
});

describe('labels', () => {
    const trusting = (...signers: Signer[]) => new Set(signers.map(each => each.did));
    const labels = (index: MemeplexIndex, did: string, labellers: Set<string>) => index.labels(index.publication(did)!, labellers);

    it('gives the word tags the named labellers applied to the version shown, once for each author and tag', () => {
        const index = filled();

        expect(labels(index, dids.daveEdited, trusting(bob, carol))).toStrictEqual([
            { tag: 'nsfw', author: carol.did },
            { tag: 'spam', author: bob.did },
        ]);
        expect(labels(index, dids.daveEdited, trusting(carol))).toStrictEqual([{ tag: 'nsfw', author: carol.did }]);
        // Alice's tag counts only when she is named.
        expect(labels(index, dids.daveEdited, trusting(alice, bob))).toStrictEqual([
            { tag: 'spam', author: alice.did },
            { tag: 'spam', author: bob.did },
        ]);
        expect(labels(index, dids.daveEdited, trusting(dave))).toStrictEqual([]);
        expect(labels(index, dids.daveEdited, new Set())).toStrictEqual([]);
    });

    it('leaves out reactions and withdrawn tags', () => {
        const all = labels(filled(), dids.daveEdited, trusting(alice, bob, carol)).map(each => each.tag);

        expect(all).not.toContain('🔥');
        expect(all).not.toContain('satire');
    });

    it('labels an earlier version with the tags applied to that version', () => {
        const index = filled();
        const draft = index.publication(dids.daveEdited)!.versions[0].opid!;
        const revision = index.revision(dids.daveEdited, draft) as Exclude<ReturnType<typeof index.revision>, string | undefined>;

        expect(index.labelled(revision, trusting(bob, carol)).labels).toStrictEqual([{ tag: 'misleading', author: carol.did }]);
    });

    it('labels each publication of a timeline, an activity list and a thread', () => {
        const index = filled();
        const labellers = trusting(bob, carol);

        expect(index.timeline([dave.did]).map(each => [each.did, index.labelled(each, labellers).labels])).toStrictEqual([
            [dids.daveReply, [{ tag: 'off-topic', author: bob.did }]],
            [dids.daveEdited, [{ tag: 'nsfw', author: carol.did }, { tag: 'spam', author: bob.did }]],
        ]);
        expect(index.thread(dids.daveEdited).map(each => index.labelled(each.publication, labellers).labels))
            .toStrictEqual([[{ tag: 'off-topic', author: bob.did }]]);
        expect(index.activity(dave.did).map(each => index.labelled(each, labellers).labels).every(each => each.length === 0)).toBe(true);
    });

    it('leaves out the tags of a blocked labeller', () => {
        const index = filled();

        index.setBlocked([bob.did]);
        expect(labels(index, dids.daveEdited, trusting(bob, carol))).toStrictEqual([{ tag: 'nsfw', author: carol.did }]);
        index.setBlocked([dids.carolNsfw]);
        expect(labels(index, dids.daveEdited, trusting(bob, carol))).toStrictEqual([{ tag: 'spam', author: bob.did }]);
    });

    it('marks a label whose tag is one of the hiding labels, and no label without them', () => {
        const index = filled();
        const shown = index.publication(dids.daveEdited)!;

        expect(index.labels(shown, trusting(bob, carol), undefined, new Set(['spam']))).toStrictEqual([
            { tag: 'nsfw', author: carol.did },
            { tag: 'spam', author: bob.did, hides: true },
        ]);
        expect(index.labelled(shown, trusting(bob, carol), undefined, new Set(['spam', 'nsfw'])).labels).toStrictEqual([
            { tag: 'nsfw', author: carol.did, hides: true },
            { tag: 'spam', author: bob.did, hides: true },
        ]);
        expect(index.labels(shown, trusting(bob, carol))).toStrictEqual([
            { tag: 'nsfw', author: carol.did },
            { tag: 'spam', author: bob.did },
        ]);
    });

    it('leaves out the labels of a hidden labeller', () => {
        const index = filled();

        expect(index.labels(index.publication(dids.daveEdited)!, trusting(bob, carol), trusting(bob))).toStrictEqual([{ tag: 'nsfw', author: carol.did }]);
    });

    it('changes no publication it labels', () => {
        const index = filled();
        const before = index.publication(dids.daveEdited);

        index.labelled(before!, trusting(bob));
        expect(index.publication(dids.daveEdited)).toStrictEqual(filled().publication(dids.daveEdited));
        expect('labels' in index.publication(dids.daveEdited)!).toBe(false);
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
        activity: [alice, bob, carol].map(author => index.activity(author.did)),
        feeds: [alice, bob].map(author => index.feeds(author.did)),
        publications: index.snapshot().map(each => index.publication(each.did!) ?? null),
        labelled: [
            ...index.timeline([dave.did]),
            ...index.thread(dids.daveEdited).map(each => each.publication),
        ].map(each => index.labelled(each, new Set([bob.did, carol.did]))),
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

    it('matches one kept up to date with the same block list, whenever the list was applied', () => {
        const blocked = [bob.did, post, dids.carolHeart];
        const fresh = filled();

        fresh.setBlocked(blocked);
        for (let seed = 1; seed <= 10; seed++) {
            const arrivals = shuffled([...evidence].flatMap(([did, prefixes]) => prefixes.map((_, length) => ({ did, length }))), seed);
            const reached = new Map<string, number>();
            const index = new MemeplexIndex();

            // The list is applied partway through, after an earlier list.
            index.setBlocked([carol.did]);
            arrivals.forEach(({ did }, at) => {
                const length = reached.get(did) ?? 0;

                if (at === seed * 3) {
                    index.setBlocked(blocked);
                }
                reached.set(did, length + 1);
                index.put(did, evidence.get(did)![length]);
            });

            expect({ seed, views: views(index) }).toStrictEqual({ seed, views: views(fresh) });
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
