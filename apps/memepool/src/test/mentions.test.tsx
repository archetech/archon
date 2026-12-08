import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import Markdown from '../Markdown';
import { MENTION_LIMIT, linkMentions, mentioning, mentionsIn, typedMentions } from '../mentions';

// Mentions: docs/plans/memeplex-1436.md, "Mentions".

const ALICE = 'did:cid:bagaaieraalice';
const BOB = 'did:cid:bagaaierabob';
const owners: Record<string, string> = { 'alice@example.org': ALICE, alice: ALICE, 'bob@example.org': BOB };
const owner = vi.fn(async (address: string) => owners[address]);

describe('typed mentions', () => {
    it('finds `@name` and `@name@domain` where they begin a word, and gives where each is', () => {
        const text = 'Ask @alice or @Bob@Example.org. Not bob@example.org, a@b or @.';

        expect(typedMentions(text)).toStrictEqual([
            { start: 4, end: 10, address: 'alice' },
            { start: 14, end: 30, address: 'Bob@Example.org' },
        ]);
    });

    it('reads `@name@domain` whole, and finds no name in an address whose domain is not one', () => {
        expect(typedMentions('@alice@other and @alice@other.org')).toStrictEqual([{ start: 17, end: 33, address: 'alice@other.org' }]);
    });

    it('finds a mention beside an escaped one or a character reference', () => {
        expect(typedMentions('\\@alice, ask @bob &amp; @carol').map(each => each.address)).toStrictEqual(['bob', 'carol']);
        expect(typedMentions('Hello &amp; goodbye @bob')).toStrictEqual([{ start: 20, end: 24, address: 'bob' }]);
    });

    it('finds none in a bare address or in math, and keeps its place after math', () => {
        expect(typedMentions('See https://example.org/@alice and www.example.org/@bob, then @carol.').map(each => each.address)).toStrictEqual(['carol']);
        expect(typedMentions('$\\text{@alice@example.org}$ and $$@bob$$')).toStrictEqual([]);

        const text = 'Costs $5 and $6 to ask @alice.';

        expect(typedMentions(text)).toStrictEqual([{ start: 23, end: 29, address: 'alice' }]);
        expect(text.slice(23, 29)).toBe('@alice');
    });

    it('finds a name that begins with a mark the service takes in an address', () => {
        expect(typedMentions('Ask @_alice@example.org or @.bob, not @. or @-.').map(each => each.address)).toStrictEqual(['_alice@example.org', '.bob']);
    });

    it('finds none in code, links, images or escaped text', () => {
        expect(typedMentions('`@alice` [@alice](https://example.org) ![@alice](v:bafy) \\@alice\n\n    @alice')).toStrictEqual([]);
    });
});

describe('linking mentions', () => {
    it('writes each address that has a DID as a link to it, asks once for each, and leaves the rest as typed', async () => {
        owner.mockClear();

        expect(await linkMentions('@alice and @Alice, @carol@example.org.', owner))
            .toBe(`[@alice](${ALICE}) and [@Alice](${ALICE}), @carol@example.org.`);
        expect(owner.mock.calls.map(([address]) => address)).toStrictEqual(['alice', 'carol@example.org']);
    });

    it('reads the DIDs of links whose words begin with `@`, once each', () => {
        expect(mentionsIn(`[@alice](${ALICE}) [Alice](${ALICE}) [@bob](${BOB}) [@a](${ALICE}) [@x](https://example.org) \`[@c](did:cid:c)\``))
            .toStrictEqual([ALICE, BOB]);
    });

    it('reads no DID in math', () => {
        expect(mentionsIn(`$[@alice](${ALICE})$`)).toStrictEqual([]);
    });

    it('reads the DIDs of reference links through their definitions', () => {
        expect(mentionsIn(`Ask [@alice][a] or [@bob].\n\n[a]: ${ALICE}\n[@bob]: ${BOB}\n[other]: did:cid:other`)).toStrictEqual([ALICE, BOB]);
    });
});

describe('an object as it is published', () => {
    it('links the addresses in its text and its body and lists the DIDs it mentions', async () => {
        expect(await mentioning({ kind: 'post', text: 'Hi @alice.' }, owner)).toStrictEqual({ kind: 'post', text: `Hi [@alice](${ALICE}).`, mentions: [ALICE] });
        expect(await mentioning({ kind: 'paper', title: 'T', body: '@bob@example.org' }, owner))
            .toStrictEqual({ kind: 'paper', title: 'T', body: `[@bob@example.org](${BOB})`, mentions: [BOB] });
    });

    it('takes out the mentions an edit no longer makes, and keeps those of a body it keeps by reference', async () => {
        expect(await mentioning({ kind: 'reply', text: 'Thanks.', mentions: [ALICE] }, owner)).toStrictEqual({ kind: 'reply', text: 'Thanks.' });
        expect(await mentioning({ kind: 'post', title: 'T', content: { cid: 'bafy' }, mentions: [ALICE] }, owner))
            .toStrictEqual({ kind: 'post', title: 'T', content: { cid: 'bafy' }, mentions: [ALICE] });
    });

    it('changes nothing in a kind that mentions no one, and refuses more users than an object can mention', async () => {
        expect(await mentioning({ kind: 'tag', tag: '@alice' }, owner)).toStrictEqual({ kind: 'tag', tag: '@alice' });

        const many = Array.from({ length: MENTION_LIMIT + 1 }, (_, at) => `[@u${at}](did:cid:u${at})`).join(' ');

        await expect(mentioning({ kind: 'post', text: many }, owner)).rejects.toThrow(`at most ${MENTION_LIMIT} users`);

        // Typed addresses are counted before any is looked up.
        owner.mockClear();
        const typed = Array.from({ length: MENTION_LIMIT + 1 }, (_, at) => `@user${at}@example.org`).join(' ');

        await expect(mentioning({ kind: 'post', text: typed }, owner)).rejects.toThrow(`at most ${MENTION_LIMIT} users`);
        expect(owner).not.toHaveBeenCalled();
    });
});

describe('a mention as it is shown', () => {
    it('links to the author\'s page, and leaves any other DID link unfollowed', () => {
        render(<Markdown text={`[@alice](${ALICE}) and [a post](did:cid:bagaaierapost)`} />);

        const link = screen.getByRole('link', { name: '@alice' });

        expect(link.getAttribute('href')).toMatch(new RegExp(`a/${ALICE}$`));
        expect(link.className).toContain('own');
        expect(screen.queryByRole('link', { name: 'a post' })).toBeNull();
    });
});
