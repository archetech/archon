import { jest } from '@jest/globals';
import { MemeplexIndex } from '@didcid/memeplex';
import type { ResolvedVersion } from '@didcid/memeplex';
import { History } from './attribution-vectors.ts';
import { agent, blockTime, cid, exported } from './grant-vectors.ts';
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

    it('is left out of every list and of its author\'s count when a block list or a reader\'s hides names any of its DIDs', () => {
        const name: ResolvedVersion[] = [{
            didDocument: { id: alice.did }, didDocumentData: { name: 'Alice' }, didDocumentRegistration: { type: 'agent', registry: 'hyperswarm' }, didDocumentMetadata: {},
        }];
        const ids = (list: { did?: string }[]) => list.map(each => each.did);

        for (const named of [original, continuation]) {
            for (const blocked of [true, false]) {
                const index = filled();
                const hides = new Set(blocked ? [] : [named]);

                index.put(alice.did, name);
                if (blocked) index.setBlocked([named]);

                // `between` alone: the chain is left out, and `stray`, which
                // publishes nothing, is not counted.
                expect(index.authors(['alice'], hides)).toStrictEqual([{ did: alice.did, name: 'Alice', publications: 1, latest: blockTime(250) }]);
                expect(ids(index.timeline([alice.did], undefined, undefined, hides))).toStrictEqual([between]);
                expect(index.search(['memeplex'], undefined, undefined, hides)).toStrictEqual([]);
                expect(index.tagged('continued', undefined, undefined, hides)).toStrictEqual([]);
                expect(ids(index.recent(undefined, undefined, hides))).not.toContain(original);
                expect(ids(index.recent(undefined, undefined, hides))).not.toContain(stray);
            }
        }

        // A feed has no `hides`; a block list that names either of its DIDs leaves it out.
        for (const named of [dids.feed, dids.feedContinued]) {
            const index = filled();

            index.setBlocked([named]);
            expect(index.feeds(alice.did)).toStrictEqual([]);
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

describe('what a chain is worked out from', () => {
    const local = new Map<string, ResolvedVersion[]>();
    const keep = async (history: History) => {
        local.set(history.did, (await exported(agents, history.steps)).history);
        return history.did;
    };
    const indexOf = (dids: string[]) => {
        const index = new MemeplexIndex();

        for (const did of dids) index.put(did, evidence.get(did) ?? local.get(did)!);
        return index;
    };
    const chainOf = (index: MemeplexIndex) => jest.spyOn(index as unknown as { chain: (first: string) => void }, 'chain');
    const by = (user: Signer, grant?: History) => ({ v: 1, author: user.did, ...(grant ? { grant: grant.did } : {}) });

    it('is not worked out again for continuations whose creations are not attributed', async () => {
        const claims: string[] = [];
        const continues = { continues: original, continuesVersion: firstVersion };

        // Claims anyone can make: created by someone other than the author, or
        // by the author and not anchored.
        for (let at = 0; at < 20; at++) {
            claims.push(await keep(await History.create(at % 2 ? other : alice,
                { memeplex: { ...by(alice), kind: 'post', text: `Claim ${at}.`, ...continues } }, at % 2 ? 320 + at : undefined)));
        }

        const index = filled();
        const before = index.snapshot();
        const chain = chainOf(index);

        for (const claim of claims) index.put(claim, local.get(claim)!);
        expect(chain).not.toHaveBeenCalled();
        expect(index.snapshot()).toStrictEqual(before);
        expect(claims.map(claim => index.publication(claim))).toStrictEqual(claims.map(() => undefined));

        // Taken away again, the same.
        for (const claim of claims) index.put(claim, []);
        expect(chain).not.toHaveBeenCalled();
        expect(index.snapshot()).toStrictEqual(before);
    }, 120_000);

    it('takes in a continuation whose creation is attributed only once its grant arrives', async () => {
        const grant = await grantTo(alice, bot);
        const post = await History.create(web, { memeplex: { ...by(alice, aliceGrant), kind: 'post', text: 'To be continued.' } }, 200);
        const next = await History.create(bot, { memeplex: {
            ...by(alice, grant), kind: 'post', text: 'Continued once the grant is known.', continues: post.did, continuesVersion: await cid(post.steps[0].operation),
        } }, 300);
        const [grantDid, postDid, nextDid] = [await keep(grant), await keep(post), await keep(next)];
        const index = indexOf([aliceGrant.did, postDid, nextDid]);

        expect(index.publication(postDid)).toMatchObject({ did: postDid, memeplex: { text: 'To be continued.' } });
        expect(index.publication(postDid)!.chain).toBeUndefined();
        expect(index.publication(nextDid)).toBeUndefined();

        index.put(grantDid, local.get(grantDid)!);
        expect(index.publication(nextDid)).toMatchObject({ did: postDid, head: nextDid, chain: [postDid, nextDid], memeplex: { text: 'Continued once the grant is known.' } });
        expect(index.snapshot()).toStrictEqual(indexOf([grantDid, aliceGrant.did, postDid, nextDid]).snapshot());
    }, 120_000);

    it('is not changed by a caller that changes the chain it was given', () => {
        const index = filled();

        index.publication(original)!.chain!.splice(1);
        index.put(continuation, []);
        expect(index.publication(continuation)).toBeUndefined();
        // The later continuation is the successor once the first is taken away.
        expect(index.publication(original)).toMatchObject({ did: original, head: stray, chain: [original, stray] });
    });
});

describe('a revision of an object in a chain', () => {
    it('has the state of the object cited, and names the chain it is part of', async () => {
        const local = new Map<string, ResolvedVersion[]>();
        const keep = async (history: History) => {
            local.set(history.did, (await exported(agents, history.steps)).history);
            return history.did;
        };
        const by = { v: 1, author: alice.did };
        const continues = async (of: History) => ({ continues: of.did, continuesVersion: await cid(of.steps[0].operation) });

        // Withdrawn by the client, then continued by the author.
        const withdrawn = await History.create(web, { memeplex: { ...by, grant: aliceGrant.did, kind: 'post', text: 'Withdrawn.' } }, 200);
        await withdrawn.delete(web, 250);
        const revived = await History.create(alice, { memeplex: { ...by, kind: 'post', text: 'Revived.', ...await continues(withdrawn) } }, 300);
        // Continued by the author, who then withdraws the continuation.
        const kept = await History.create(web, { memeplex: { ...by, grant: aliceGrant.did, kind: 'post', text: 'Kept.' } }, 200);
        const ended = await History.create(alice, { memeplex: { ...by, kind: 'post', text: 'Ended.', ...await continues(kept) } }, 300);
        await ended.delete(alice, 400);
        const dids = [await keep(withdrawn), await keep(revived), await keep(kept), await keep(ended)];
        const index = new MemeplexIndex();

        index.put(aliceGrant.did, evidence.get(aliceGrant.did)!);
        for (const did of dids) index.put(did, local.get(did)!);

        const [withdrawnVersion, keptVersion] = [local.get(withdrawn.did)![0], local.get(kept.did)![0]].map(each => each.didDocumentMetadata!.versionId!);
        const [revivedVersion, endedVersion] = [local.get(revived.did)![0], local.get(ended.did)![0]].map(each => each.didDocumentMetadata!.versionId!);

        expect(index.publication(revived.did)).toMatchObject({ state: 'published', head: revived.did });
        expect(index.revision(revived.did, withdrawnVersion)).toMatchObject({
            state: 'withdrawn', did: withdrawn.did, head: revived.did, chain: [withdrawn.did, revived.did], memeplex: { text: 'Withdrawn.' },
        });
        expect(index.revision(withdrawn.did, revivedVersion)).toMatchObject({ state: 'published', memeplex: { text: 'Revived.' } });

        expect(index.publication(kept.did)).toMatchObject({ state: 'withdrawn', head: ended.did });
        expect(index.revision(kept.did, keptVersion)).toMatchObject({ state: 'published', did: kept.did, head: ended.did, memeplex: { text: 'Kept.' } });
        expect(index.revision(kept.did, endedVersion)).toMatchObject({ state: 'withdrawn', memeplex: { text: 'Ended.' } });
    }, 120_000);
});

describe('relations to a chain', () => {
    const local = new Map<string, ResolvedVersion[]>();
    const keep = async (history: History) => {
        local.set(history.did, (await exported(agents, history.steps)).history);
        return history.did;
    };
    const by = (user: Signer, grant?: History) => ({ v: 1, author: user.did, ...(grant ? { grant: grant.did } : {}) });
    const relating = (relation: string, target: string, version: string) => ({ relation, target, targetVersion: version });
    let continuationVersion: string;
    let translation: string, correction: string, use: string, withdrawn: string, unattributed: string;
    let index: MemeplexIndex;

    beforeAll(async () => {
        continuationVersion = evidence.get(continuation)![0].didDocumentMetadata!.versionId!;

        // Alice's translation of the continuation, which also uses the original;
        // Bob's correction of the original; a post of Alice's that uses the
        // original, published later; one she withdrew; and one `other` claims
        // is hers, which is not attributed.
        translation = await keep(await History.create(web, { memeplex: {
            ...by(alice, aliceGrant), kind: 'post', text: 'Traduit.',
            relations: [relating('translation-of', continuation, continuationVersion), relating('uses', original, firstVersion)],
        } }, 500));
        correction = await keep(await History.create(bot, { memeplex: {
            ...by(bob, bobGrant), kind: 'post', text: 'A correction.', relations: [relating('corrects', original, firstVersion)],
        } }, 510));
        use = await keep(await History.create(web, { memeplex: {
            ...by(alice, aliceGrant), kind: 'paper', title: 'A use', summary: 'It uses it.', authors: [alice.did],
            content: { cid: await cid({ body: 'use' }), type: 'text/markdown', bytes: 10 },
            relations: [relating('uses', continuation, continuationVersion)],
        } }, 520));
        const gone = await History.create(web, { memeplex: { ...by(alice, aliceGrant), kind: 'post', text: 'Gone.', relations: [relating('retracts', original, firstVersion)] } }, 530);
        withdrawn = await keep(await gone.delete(web, 540));
        unattributed = await keep(await History.create(other, { memeplex: {
            ...by(alice, aliceGrant), kind: 'post', text: 'Not hers.', relations: [relating('retracts', original, firstVersion)],
        } }, 550));

        index = filled();
        for (const [did, history] of local) index.put(did, history);
    }, 120_000);

    it('lists on the publication the relations its own author stated, newest first, through any of its DIDs', () => {
        for (const did of [original, continuation]) {
            expect(index.related(did)).toStrictEqual([
                { relation: 'uses', did: use, targetVersion: continuationVersion },
                { relation: 'translation-of', did: translation, targetVersion: continuationVersion },
                { relation: 'uses', did: translation, targetVersion: firstVersion },
            ]);
        }
        expect(index.related(between)).toStrictEqual([]);
        expect(index.related('did:cid:nothing')).toStrictEqual([]);
    });

    it('lists every author\'s statements under the publication, by relation, without what is withdrawn or not attributed', () => {
        const listed = (did: string, relation?: string, hides?: Set<string>) =>
            index.relations(did, relation, hides).map(({ publication, stated }) => [publication.did, stated]);

        for (const did of [original, continuation]) {
            expect(listed(did)).toStrictEqual([
                [use, [{ relation: 'uses', targetVersion: continuationVersion }]],
                [correction, [{ relation: 'corrects', targetVersion: firstVersion }]],
                [translation, [{ relation: 'translation-of', targetVersion: continuationVersion }, { relation: 'uses', targetVersion: firstVersion }]],
            ]);
            expect(listed(did, 'uses')).toStrictEqual([
                [use, [{ relation: 'uses', targetVersion: continuationVersion }]],
                [translation, [{ relation: 'uses', targetVersion: firstVersion }]],
            ]);
            expect(listed(did, 'retracts')).toStrictEqual([]);
            expect(listed(did, undefined, new Set([bob.did])).map(([each]) => each)).toStrictEqual([use, translation]);
        }
        expect(index.publication(withdrawn)).toMatchObject({ state: 'withdrawn' });
        expect(index.publication(unattributed)).toBeUndefined();
    });

    it('leaves out a statement a block list or the reader\'s hides names, on the publication and under it', () => {
        expect(index.related(original, new Set([translation])).map(each => each.did)).toStrictEqual([use]);
        expect(index.relations(original, undefined, new Set([translation])).map(each => each.publication.did)).toStrictEqual([use, correction]);

        const blocking = filled();

        for (const [did, history] of local) blocking.put(did, history);
        blocking.setBlocked([use, bob.did]);
        expect(blocking.related(original).map(each => each.did)).toStrictEqual([translation, translation]);
        expect(blocking.relations(original).map(each => each.publication.did)).toStrictEqual([translation]);
    });

    it('agrees with a fresh fill when the target\'s chain is taken apart, and when a statement changes', () => {
        const changing = filled();

        for (const [did, history] of local) changing.put(did, history);
        changing.put(continuation, []);
        // A statement about the continuation is no longer about the original.
        expect(changing.relations(original).map(each => each.publication.did)).toStrictEqual([correction, translation]);
        expect(changing.relations(continuation).map(each => each.publication.did)).toStrictEqual([use, translation]);
        changing.put(translation, []);

        const fresh = new MemeplexIndex();

        for (const [did, history] of [...evidence, ...local]) {
            if (did !== continuation && did !== translation) fresh.put(did, history);
        }
        for (const did of [original, continuation]) {
            expect([changing.related(did), changing.relations(did)]).toStrictEqual([fresh.related(did), fresh.relations(did)]);
        }
        expect(changing.snapshot()).toStrictEqual(fresh.snapshot());
    });
});
