import { MemeplexIndex, QUERY_LENGTH, QUERY_WORDS, queryWords } from '@didcid/memeplex';
import type { Publication, ResolvedVersion } from '@didcid/memeplex';
import { History } from './attribution-vectors.ts';
import { agent, cid, exported } from './grant-vectors.ts';
import type { Signer } from './grant-vectors.ts';

// The views that find publications and authors: search, the publications with
// a tag, what was published recently, and authors by name. The histories are
// signed and resolved by a Gatekeeper, as in index.test.ts.

let alice: Signer, bob: Signer, carol: Signer, web: Signer;
let requests = 0;
const histories = new Map<string, ResolvedVersion[]>();
const dids: Record<string, string> = {};

async function record(history: History): Promise<string> {
    histories.set(history.did, (await exported([alice, bob, carol, web], history.steps)).history);
    return history.did;
}

const filled = () => {
    const index = new MemeplexIndex();

    for (const [did, history] of histories) index.put(did, history);
    return index;
};

const didsOf = (list: Publication[]) => list.map(each => each.did);

// An agent's own history as a Gatekeeper resolves it, with the name it gives itself.
const identity = (did: string, data: Record<string, unknown>, more: Partial<ResolvedVersion> = {}): ResolvedVersion[] => [{
    didDocument: { id: did },
    didDocumentData: data,
    didDocumentRegistration: { type: 'agent', registry: 'hyperswarm' },
    didDocumentMetadata: { versionId: `bagaaiera${did.slice(-20)}` },
    ...more,
}];

beforeAll(async () => {
    [alice, bob, carol, web] = await Promise.all([0x61, 0x62, 0x63, 0x64].map(agent));

    const grantTo = (user: Signer) => History.create(user, { memeplexGrant: { v: 1, client: web.did, request: `did:cid:request${requests++}` } }, 100);
    const grants = { alice: await grantTo(alice), bob: await grantTo(bob), carol: await grantTo(carol) };

    for (const grant of Object.values(grants)) await record(grant);

    const by = (user: Signer, grant: History) => ({ v: 1, author: user.did, grant: grant.did });
    const publish = (user: Signer, grant: History, object: Record<string, unknown>, block?: number) =>
        History.create(web, { memeplex: { ...by(user, grant), ...object } }, block);
    const version = await cid({ version: 1 });
    const content = { cid: await cid({ content: 1 }), type: 'text/markdown', bytes: 100 };

    dids.article = await record(await publish(alice, grants.alice, {
        kind: 'post', title: 'Anchoring Identities', subtitle: 'On chains', summary: 'Why a block is a clock.', content, tags: ['archon', 'Chains'],
    }, 200));
    dids.note = await record(await publish(bob, grants.bob, { kind: 'post', text: 'A short note about anchoring at a party, and STRASSE.', tags: ['archon'] }, 210));
    dids.paper = await record(await publish(carol, grants.carol, {
        kind: 'paper', title: 'A paper', summary: 'Its abstract mentions zebras.', authors: [carol.did], content,
    }, 220));
    dids.unicode = await record(await publish(carol, grants.carol, { kind: 'post', text: 'Ünïcode: 日本語の記事、ｆｕｌｌｗｉｄｔｈ。' }, 230));
    // Edited: the version shown is what matches, and the edit was anchored later than anything else.
    dids.edited = await record(await (await publish(bob, grants.bob, { kind: 'post', text: 'Draft about giraffes.', tags: ['draft'] }, 240))
        .update(web, { didDocumentData: { memeplex: { ...by(bob, grants.bob), kind: 'post', text: 'Final about okapis.', tags: ['final'] } } }, 400));
    dids.withdrawn = await record(await (await publish(alice, grants.alice, { kind: 'post', text: 'Anchoring, withdrawn.', tags: ['archon'] }, 250))
        .delete(web, 260));
    dids.pending = await record(await publish(alice, grants.alice, { kind: 'post', text: 'Anchoring, pending.', tags: ['archon'] }));
    dids.reply = await record(await publish(bob, grants.bob, { kind: 'reply', target: dids.note, targetVersion: version, text: 'Anchoring in a reply.', tags: ['archon'] }, 270));
    dids.boost = await record(await publish(carol, grants.carol, { kind: 'post', target: dids.note, targetVersion: version }, 280));
    dids.quote = await record(await publish(carol, grants.carol, { kind: 'post', target: dids.note, targetVersion: version, text: 'Quoting the anchoring note.' }, 290));
    dids.tagObject = await record(await publish(carol, grants.carol, { kind: 'tag', target: dids.paper, targetVersion: version, tag: 'archon' }, 300));
    dids.feed = await record(await publish(alice, grants.alice, { kind: 'feed', title: 'Anchoring feed', content: { ...content, type: 'application/json' } }, 310));
}, 120_000);

describe('the words of a query', () => {
    it('are split at every character that is not a letter, a mark or a number, normalized and lower-cased', () => {
        expect(queryWords('Anchoring  identities')).toStrictEqual(['anchoring', 'identities']);
        expect(queryWords('did:cid, (anchoring)!')).toStrictEqual(['did', 'cid', 'anchoring']);
        expect(queryWords('ＦＵＬＬ Ünïcode')).toStrictEqual(['full', 'ünïcode']);
        expect(queryWords('日本語')).toStrictEqual(['日本語']);
        expect(queryWords('a a A')).toStrictEqual(['a']);
    });

    it('are refused when there are none, too many, or the query is too long', () => {
        expect(queryWords('')).toBeUndefined();
        expect(queryWords(' -- ')).toBeUndefined();
        expect(queryWords(Array.from({ length: QUERY_WORDS }, (_, at) => `w${at}`).join(' '))).toHaveLength(QUERY_WORDS);
        expect(queryWords(Array.from({ length: QUERY_WORDS + 1 }, (_, at) => `w${at}`).join(' '))).toBeUndefined();
        expect(queryWords('x'.repeat(QUERY_LENGTH))).toStrictEqual(['x'.repeat(QUERY_LENGTH)]);
        expect(queryWords('x'.repeat(QUERY_LENGTH + 1))).toBeUndefined();
    });
});

describe('search', () => {
    const search = (index: MemeplexIndex, query: string, ...rest: [string[]?, boolean?, Set<string>?]) => didsOf(index.search(queryWords(query)!, ...rest));

    it('finds posts and papers with a word beginning with each word asked for, in any case, newest first by creation', () => {
        const index = filled();

        // The quote post is newest; the reply, the boost, the withdrawn, the pending and the feed are left out.
        expect(search(index, 'anchoring')).toStrictEqual([dids.quote, dids.note, dids.article]);
        expect(search(index, 'ANCHORING note')).toStrictEqual([dids.quote, dids.note]);
        expect(search(index, 'anchoring zebras')).toStrictEqual([]);
    });

    it('reads the title, subtitle, summary, text and own tags, and a word asked for may begin a longer one', () => {
        const index = filled();

        expect(search(index, 'identities')).toStrictEqual([dids.article]);
        expect(search(index, 'chains')).toStrictEqual([dids.article]);
        expect(search(index, 'clock')).toStrictEqual([dids.article]);
        expect(search(index, 'zebras')).toStrictEqual([dids.paper]);
        expect(search(index, 'anch ident')).toStrictEqual([dids.article]);
        expect(search(index, 'part')).toStrictEqual([dids.note]);
        // A word asked for must begin a word: `art` is inside `party` and `lock` inside `block` and `clock`.
        expect(search(index, 'art')).toStrictEqual([]);
        expect(search(index, 'lock')).toStrictEqual([]);
        expect(search(index, 'choring')).toStrictEqual([]);
        // Tags others applied are not the publication's.
        expect(search(index, 'archon')).toStrictEqual([dids.note, dids.article]);
    });

    it('matches Unicode text after normalization, and text in scripts written without spaces', () => {
        const index = filled();

        expect(search(index, 'ÜNÏCODE')).toStrictEqual([dids.unicode]);
        expect(search(index, 'fullwidth')).toStrictEqual([dids.unicode]);
        expect(search(index, '記事')).toStrictEqual([dids.unicode]);
        // Han text is not split into words, so a word in it is found anywhere in it.
        expect(search(index, '本語')).toStrictEqual([dids.unicode]);
        expect(search(index, 'の記')).toStrictEqual([dids.unicode]);
        // A word in another script still has to begin a word.
        expect(search(index, 'nicode')).toStrictEqual([]);
        expect(search(index, 'strasse')).toStrictEqual([dids.note]);
    });

    it('matches the version shown of an edited publication, and not an earlier one', () => {
        const index = filled();

        expect(search(index, 'okapis')).toStrictEqual([dids.edited]);
        expect(search(index, 'giraffes')).toStrictEqual([]);
        expect(search(index, 'final')).toStrictEqual([dids.edited]);
    });

    it('limits the kinds, and the posts to those with a title or those without', () => {
        const index = filled();

        expect(search(index, 'anchoring', ['paper'])).toStrictEqual([]);
        expect(search(index, 'a', ['paper'])).toStrictEqual([dids.paper]);
        expect(search(index, 'anchoring', ['post', 'paper'], true)).toStrictEqual([dids.article]);
        expect(search(index, 'anchoring', ['post', 'paper'], false)).toStrictEqual([dids.quote, dids.note]);
    });

    it('leaves out what a block list names and the authors a reader hides', () => {
        const index = filled();

        index.setBlocked([bob.did, dids.article]);
        expect(search(index, 'anchoring')).toStrictEqual([dids.quote]);
        index.setBlocked([]);
        expect(search(index, 'anchoring', undefined, undefined, new Set([carol.did]))).toStrictEqual([dids.note, dids.article]);
    });

    it('follows what changes: a withdrawal, and a publication taken away', () => {
        const index = filled();

        expect(search(index, 'okapis')).toStrictEqual([dids.edited]);
        index.put(dids.edited, []);
        expect(search(index, 'okapis')).toStrictEqual([]);
        index.put(dids.edited, histories.get(dids.edited)!);
        expect(search(index, 'okapis')).toStrictEqual([dids.edited]);
        // Found while published, and not once the deletion arrives.
        index.put(dids.withdrawn, histories.get(dids.withdrawn)!.slice(0, 1));
        expect(search(index, 'withdrawn')).toStrictEqual([dids.withdrawn]);
        index.put(dids.withdrawn, histories.get(dids.withdrawn)!);
        expect(search(index, 'withdrawn')).toStrictEqual([]);
    });
});

describe('publications with a tag', () => {
    it('lists the posts and papers whose own tags include it, compared as published', () => {
        const index = filled();

        expect(didsOf(index.tagged('archon'))).toStrictEqual([dids.note, dids.article]);
        expect(didsOf(index.tagged('Chains'))).toStrictEqual([dids.article]);
        expect(didsOf(index.tagged('chains'))).toStrictEqual([]);
        expect(didsOf(index.tagged('ARCHON'))).toStrictEqual([]);
        // The tag of the version shown, not of an earlier one.
        expect(didsOf(index.tagged('final'))).toStrictEqual([dids.edited]);
        expect(didsOf(index.tagged('draft'))).toStrictEqual([]);
        expect(didsOf(index.tagged('archon', ['post'], true))).toStrictEqual([dids.article]);
        expect(didsOf(index.tagged('archon', undefined, undefined, new Set([alice.did])))).toStrictEqual([dids.note]);
        index.setBlocked([dids.note]);
        expect(didsOf(index.tagged('archon'))).toStrictEqual([dids.article]);
    });
});

describe('what was published recently', () => {
    it('lists every post and paper published and not withdrawn, newest first by creation', () => {
        const index = filled();

        expect(didsOf(index.recent())).toStrictEqual([dids.quote, dids.edited, dids.unicode, dids.paper, dids.note, dids.article]);
        expect(didsOf(index.recent(['paper']))).toStrictEqual([dids.paper]);
        expect(didsOf(index.recent(undefined, false, new Set([carol.did])))).toStrictEqual([dids.edited, dids.note]);
        index.setBlocked([carol.did]);
        expect(didsOf(index.recent())).toStrictEqual([dids.edited, dids.note, dids.article]);
    });

    it('does not move a publication up when it is edited, as a timeline does not', () => {
        const index = filled();
        const before = didsOf(index.recent());
        const edited = histories.get(dids.edited)!;

        // Its edit was anchored after everything else, and it stays below the quote post created after it.
        expect(index.publication(dids.edited)!.current).toBe(1);
        expect(didsOf(index.recent()).indexOf(dids.edited)).toBeGreaterThan(didsOf(index.recent()).indexOf(dids.quote));
        // Without the edit it is in the same place.
        index.put(dids.edited, edited.slice(0, 1));
        expect(didsOf(index.recent())).toStrictEqual(before);
        // The same order as the authors' timeline.
        expect(didsOf(index.timeline([bob.did, carol.did], ['post'])).filter(did => before.includes(did))).toStrictEqual(before.filter(did => did !== dids.paper && did !== dids.article));
    });

    it('is the same whatever order the histories arrived in', () => {
        const forward = filled();
        const backward = new MemeplexIndex();

        for (const [did, history] of [...histories].reverse()) backward.put(did, history);
        expect(didsOf(backward.recent())).toStrictEqual(didsOf(forward.recent()));
        expect(didsOf(backward.search(queryWords('anchoring')!))).toStrictEqual(didsOf(forward.search(queryWords('anchoring')!)));
    });
});

describe('authors by name', () => {
    const named = () => {
        const index = filled();

        index.put(alice.did, identity(alice.did, { name: 'Alice Anchor' }));
        index.put(bob.did, identity(bob.did, { name: 'Bob\u0000  the\nBuilder' }));
        index.put(carol.did, identity(carol.did, { name: 'Carol Anchor' }));
        return index;
    };

    it('lists the authors whose claimed name matches every word, with their count and latest publication, newest first', () => {
        const index = named();
        const [carolAt, aliceAt] = [histories.get(dids.quote)!, histories.get(dids.article)!].map(each => new Date(each[0].didDocumentMetadata!.timestamp!.upperBound!.timeISO!).toISOString());

        expect(index.authors(queryWords('anchor')!)).toStrictEqual([
            // Carol's paper, Unicode post and quote post count, and her boost does not.
            { did: carol.did, name: 'Carol Anchor', publications: 3, latest: carolAt },
            // Alice's withdrawn, pending and feed do not count.
            { did: alice.did, name: 'Alice Anchor', publications: 1, latest: aliceAt },
        ]);
        expect(index.authors(queryWords('ALICE')!).map(each => each.did)).toStrictEqual([alice.did]);
        // A name is shown with its control characters and runs of space made one space.
        expect(index.authors(queryWords('the builder')!).map(each => each.name)).toStrictEqual(['Bob the Builder']);
        expect(index.authors(queryWords('nobody')!)).toStrictEqual([]);
    });

    it('follows a name as it changes, and forgets it when the agent gives none or is deleted', () => {
        const index = named();

        index.put(alice.did, identity(alice.did, { name: 'Alicia' }));
        expect(index.authors(queryWords('anchor')!).map(each => each.did)).toStrictEqual([carol.did]);
        expect(index.authors(queryWords('alicia')!).map(each => each.name)).toStrictEqual(['Alicia']);
        index.put(alice.did, identity(alice.did, {}));
        expect(index.authors(queryWords('alicia')!)).toStrictEqual([]);
        index.put(carol.did, identity(carol.did, { name: 'Carol Anchor' }, { didDocumentMetadata: { deactivated: true } }));
        expect(index.authors(queryWords('anchor')!)).toStrictEqual([]);
    });

    it('takes a name only from an agent, and lists only an agent that has published', () => {
        const index = named();
        const stranger = 'did:cid:bagaaierastrangerstrangerstranger';

        index.put(stranger, identity(stranger, { name: 'Anchor Stranger' }));
        expect(index.authors(queryWords('stranger')!)).toStrictEqual([]);
        index.put(bob.did, identity(bob.did, { name: 'Anchor Bob' }, { didDocumentRegistration: { type: 'asset', registry: 'hyperswarm' } }));
        expect(index.authors(queryWords('anchor bob')!)).toStrictEqual([]);
    });

    it('leaves out a blocked author and the authors a reader hides, and does not count blocked publications', () => {
        const index = named();

        index.setBlocked([alice.did, dids.quote]);
        expect(index.authors(queryWords('anchor')!).map(each => [each.did, each.publications])).toStrictEqual([[carol.did, 2]]);
        expect(index.authors(queryWords('anchor')!, new Set([carol.did]))).toStrictEqual([]);
    });
});
