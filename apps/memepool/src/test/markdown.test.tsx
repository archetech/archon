import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Markdown, { EMBED_LIMIT, Embeds, MathText, Thumbnail, embedOf, embedsShown, pausePlaying, safeUrl } from '../Markdown';
import type { Embedding } from '../Markdown';
import { ImageViewer } from '../ImageViewer';
import type { EmbeddedFile } from '../api';
import type { Pdf } from '../pdf';

// PDF.js does not run in jsdom: the module that reads a PDF with it is replaced
// by one that records what was opened, and gives what a test sets.
const pdfs = vi.hoisted(() => ({ opened: [] as string[], open: undefined as ((address: string) => Promise<Pdf>) | undefined }));

vi.mock('../pdf', () => ({
    openPdf: (address: string) => {
        pdfs.opened.push(address);
        return pdfs.open ? pdfs.open(address) : Promise.reject(new Error('no PDF'));
    },
}));

// Text as Memeplex says a client shows it: docs/plans/memeplex-reference-1436.md,
// "Text formatting". What is written here is by strangers.

const shown = (text: string) => render(<Markdown text={text} />).container;
// The scheme of an address that runs what follows it.
const SCRIPT = ['java', 'script'].join('');

describe('GitHub Flavored Markdown', () => {
    it('lays out headings, emphasis, lists and code', () => {
        const page = shown('# A heading\n\nSome **bold** and *slanted* words, and `code`.\n\n- one\n- two\n\n```\nblock\n```\n');

        expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('A heading');
        expect(page.querySelector('strong')?.textContent).toBe('bold');
        expect(page.querySelector('em')?.textContent).toBe('slanted');
        expect(screen.getAllByRole('listitem').map(item => item.textContent)).toStrictEqual(['one', 'two']);
        expect(page.querySelector('pre code')?.textContent).toBe('block\n');
        expect(page.textContent).not.toMatch(/[#*`]/);
    });

    it('lays out what GFM adds: tables, strikethrough, task lists and bare addresses', () => {
        const page = shown('| a | b |\n|---|---|\n| 1 | 2 |\n\n~~gone~~\n\n- [x] done\n- [ ] not yet\n\nSee https://example.org/page for more.');

        expect(screen.getAllByRole('cell').map(cell => cell.textContent)).toStrictEqual(['1', '2']);
        expect(page.querySelector('del')?.textContent).toBe('gone');
        expect(screen.getAllByRole('checkbox').map(box => (box as HTMLInputElement).checked)).toStrictEqual([true, false]);
        expect(screen.getByRole('link', { name: 'https://example.org/page' }).getAttribute('href')).toBe('https://example.org/page');
    });

    it('shows a plain line as it is', () => {
        expect(shown('Every post is a DID.').textContent).toBe('Every post is a DID.');
    });
});

describe('what a stranger cannot do with text', () => {
    it('shows HTML as the text it is, and makes no element of it', () => {
        const page = shown('Before <script>window.pwned = 1</script> <img src="https://tracker.example/x.png" onerror="window.pwned = 1"> <b>after</b>\n\n<iframe src="https://example.org"></iframe>');

        for (const tag of ['script', 'img', 'iframe', 'b']) {
            expect(page.querySelector(tag)).toBeNull();
        }
        expect(page.textContent).toContain('<script>window.pwned = 1</script>');
        expect(page.textContent).toContain('<iframe src="https://example.org"></iframe>');
        expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
    });

    it.each([
        ['a script', `${SCRIPT}:alert(1)`],
        ['a script, however it is cased or spaced', ` ${SCRIPT.replace(/[acit]/g, letter => letter.toUpperCase())}:alert(1)`],
        ['data', 'data:text/html,alert(1)'],
        ['plain http', 'http://example.org/'],
        ['a file', 'file:///etc/passwd'],
        ['a relative address', '/memepool/api/v1/logout'],
        ['an address with no scheme', '//example.org/'],
    ])('follows no link to %s, and leaves the words it was on', (_name, url) => {
        expect(safeUrl(url)).toBe('');

        const page = shown(`[the words](${url.trim()})`);

        expect(page.querySelector('a')).toBeNull();
        expect(page.textContent).toContain('the words');
    });

    it('follows a link to an https address, in another tab and saying nothing of where it came from', () => {
        shown('[a page](https://example.org/a?b=c#d)');
        const link = screen.getByRole('link', { name: 'a page' });

        expect(link.getAttribute('href')).toBe('https://example.org/a?b=c#d');
        expect(link.getAttribute('target')).toBe('_blank');
        expect(link.getAttribute('rel')).toBe('noreferrer noopener');
    });

    it('shows a link to a DID as its words, which a browser has nowhere to follow', () => {
        const page = shown('[this post](did:cid:bagaaieraexample)');

        expect(page.querySelector('a')).toBeNull();
        expect(screen.getByText('this post').getAttribute('title')).toBe('did:cid:bagaaieraexample');
    });

    it('makes one link of an image that is the words of a link, to where the author pointed', () => {
        const page = shown('[![a chart](https://example.org/chart.png)](https://example.org/article)');

        expect(page.querySelectorAll('a')).toHaveLength(1);
        expect(screen.getByRole('link', { name: 'a chart' }).getAttribute('href')).toBe('https://example.org/article');
        expect(page.querySelector('img')).toBeNull();
    });

    it.each([
        ['a DID', 'did:cid:bagaaieraexample'],
        ['an address that is not followed', `${SCRIPT}:alert(1)`],
        ['a relative address', '/memepool/api/v1/logout'],
    ])('makes no link of an image that is the words of a link to %s', (_name, url) => {
        const page = shown(`[![a chart](https://tracker.example/chart.png)](${url})`);

        expect(page.querySelector('a')).toBeNull();
        expect(page.querySelector('img')).toBeNull();
        expect(page.textContent).toContain('a chart');
    });

    it('loads no image, from anywhere', () => {
        const page = shown('![a chart](https://tracker.example/chart.png) ![a photo](did:cid:bagaaieraphoto?versionId=bafyreiaaaa) ![a drawing](v:bagaaieradrawingdrawingdrawing) ![](data:image/png;base64,AAAA) ![local](/x.png)');

        // Nothing a browser would fetch.
        expect(page.querySelector('img')).toBeNull();
        expect(page.querySelectorAll('[src]')).toHaveLength(0);
        // An https image is a link the reader may follow, by its description.
        expect(screen.getByRole('link', { name: 'a chart' }).getAttribute('href')).toBe('https://tracker.example/chart.png');
        // An embed is shown by its description, and the rest by a word for what was there.
        expect(screen.getByText('a photo').getAttribute('title')).toBe('did:cid:bagaaieraphoto?versionId=bafyreiaaaa');
        expect(screen.getByText('a drawing').getAttribute('title')).toBe('v:bagaaieradrawingdrawingdrawing');
        expect(screen.getByText('local')).toBeTruthy();
        expect(screen.getAllByText('image')).toHaveLength(1);
    });
});

// An embed is an image whose address is a DID and a version of it. What it
// shows depends on what the DID is.
// A summary and a subtitle are shown by MathText: plain text with only its
// math rendered, so nothing else in what a stranger wrote makes an element.
describe('a summary', () => {
    const summary = (text: string) => render(<MathText className="text summary" text={text} />).container;

    it('shows Markdown, HTML, links, images and embeds as the text they are', () => {
        const text = '*x* and **y**, [a](https://example.org), ![i](v:bagaaieraversion), ![j](https://tracker.example/x.png), <b>bold</b> <img src="https://tracker.example/y.png"> # not a heading';
        const page = summary(text);

        for (const tag of ['em', 'strong', 'a', 'img', 'b', 'h1', 'figure']) {
            expect(page.querySelector(tag)).toBeNull();
        }
        expect(page.textContent).toBe(text);
    });

    it('keeps its backslashes and its dollars that are not math, as written', () => {
        const text = String.raw`It costs $5, not \*$6\*.`;

        expect(summary(text).textContent).toBe(text);
        expect(summary(text).querySelector('.katex')).toBeNull();
    });

    it('renders its math, and only its math, between dollars', () => {
        const page = summary(String.raw`Exactly $\mu(V_b) = b$ for *every* base.`);

        expect(page.querySelectorAll('.katex')).toHaveLength(1);
        expect(page.querySelector('.katex annotation')?.textContent).toBe(String.raw`\mu(V_b) = b`);
        expect(page.querySelector('em')).toBeNull();
        expect(page.querySelector('p')?.className).toBe('text summary');
    });
});

describe('an embed', () => {
    const POST = 'did:cid:bagaaierapostpostpostpost';
    const IMAGE = 'did:cid:bagaaieraimageimageimage';
    // Version IDs for the short form, which names a version alone.
    const V1 = 'bagaaierapostversionone';
    const V2 = 'bagaaieraimageversiontwo';
    const embedding = (objects: Record<string, unknown> = {}, owners: Record<string, string | Error> = { [V1]: POST, [V2]: IMAGE }) => {
        const asked: string[] = [];
        const looked: string[] = [];
        const value: Embedding = {
            object: async (did, version) => { asked.push(`${did} ${version}`); return objects[`${did} ${version}`]; },
            image: (did, version) => `/images/${did}?versionId=${version}`,
            card: object => <blockquote>{String((object as { text: string }).text)}</blockquote>,
            owner: async version => {
                looked.push(version);
                const owner = owners[version];

                if (owner instanceof Error) {
                    throw owner;
                }

                return owner;
            },
        };

        return { value, asked, looked };
    };
    const shownWith = (text: string, value: Embedding, embeds = true) =>
        render(<Embeds.Provider value={value}><Markdown text={text} embeds={embeds} /></Embeds.Provider>).container;

    it('is told from other addresses by a DID and a version, and nothing more', () => {
        expect(embedOf(`${POST}?versionId=bafyv1`)).toStrictEqual({ did: POST, version: 'bafyv1' });

        for (const not of [POST, `${POST}?versionId=`, `${POST}?versionId=a&x=1`, `${POST}?versionId=a#b`, `${POST}/path?versionId=a`, `https://example.org/?versionId=a`, `${POST}?version=a`]) {
            expect(embedOf(not)).toBeUndefined();
        }
    });

    it('is told from other addresses by `v:` and a version ID, and nothing more', () => {
        expect(embedOf(`v:${V1}`)).toStrictEqual({ version: V1 });
        expect(embedOf(` v:${V1} `)).toStrictEqual({ version: V1 });

        for (const not of ['v:', 'v:bafyv1', `v:${V1.toUpperCase()}`, `V:${V1}`, `v: ${V1}`, `v:${V1}?x=1`, `v:${V1}#b`, `v:${V1}/path`, `v:${POST}`, `vv:${V1}`, `v:${V1}0`, `x:${V1}`]) {
            expect(embedOf(not)).toBeUndefined();
        }
    });

    it('shows an object as a card, with what that version said', async () => {
        const { value, asked } = embedding({ [`${POST} bafyv1`]: { text: 'What was said.' } });
        const page = shownWith(`Before.\n\n![a post](${POST}?versionId=bafyv1)\n\nAfter.`, value);

        expect((await screen.findByText('What was said.')).closest('.embed.card')).not.toBeNull();
        expect(asked).toStrictEqual([`${POST} bafyv1`]);
        expect(page.querySelector('img')).toBeNull();
        expect(page.textContent).toContain('Before.');
        expect(page.textContent).toContain('After.');
    });

    it('shows an image asset as the image, from the service and nowhere else, by its words when it cannot be', async () => {
        const { value } = embedding();
        const page = shownWith(`![a chart](${IMAGE}?versionId=bafyv1)`, value);
        await waitFor(() => expect(page.querySelector('img')).not.toBeNull());
        const image = page.querySelector('img') as HTMLImageElement;

        expect(image.getAttribute('src')).toBe(`/images/${IMAGE}?versionId=bafyv1`);
        expect(image.getAttribute('alt')).toBe('a chart');

        // The service serves no such image.
        fireEvent.error(image);
        expect(page.querySelector('img')).toBeNull();
        expect(screen.getByText('a chart').getAttribute('title')).toBe(`${IMAGE}?versionId=bafyv1`);
    });

    it('says so when the version embedded is no longer in the object\'s history, and shows no other', async () => {
        const { value } = embedding({ [`${POST} bafygone`]: 'no-revision' });
        const page = shownWith(`![a post](${POST}?versionId=bafygone)`, value);

        expect(await screen.findByText(/a post: this version is no longer in its history/)).toBeTruthy();
        expect(page.querySelector('img')).toBeNull();
    });

    it('may give its address apart from itself, in each way Markdown allows', async () => {
        const { value, asked } = embedding({ [`${POST} bafyv1`]: { text: 'Quoted.' } });
        const page = shownWith(`![a post][one]\n\n![two][]\n\n![three]\n\n![nowhere][none]\n\n[one]: ${POST}?versionId=bafyv1\n[two]: ${IMAGE}?versionId=bafyv2\n[three]: ${IMAGE}?versionId=bafyv3`, value);

        expect((await screen.findByText('Quoted.')).closest('.embed.card')).not.toBeNull();
        await waitFor(() => expect(page.querySelectorAll('img')).toHaveLength(2));
        expect([...page.querySelectorAll('img')].map(each => each.getAttribute('alt'))).toStrictEqual(['two', 'three']);
        expect(asked).toStrictEqual([`${POST} bafyv1`, `${IMAGE} bafyv2`, `${IMAGE} bafyv3`]);
        // A name with no address is the text it is.
        expect(page.textContent).toContain('![nowhere][none]');
    });

    it('is read anew when what it is shown in is, and shows what it showed meanwhile', async () => {
        const objects: Record<string, unknown> = {};
        const { value, asked } = embedding(objects);
        const text = `![a post](${POST}?versionId=bafyv1)`;
        const view = render(<Embeds.Provider value={{ ...value, read: 1 }}><Markdown text={text} /></Embeds.Provider>);

        // The indexer has no such object yet: it may be an image, and the service has none.
        await waitFor(() => expect(view.container.querySelector('img')).not.toBeNull());
        fireEvent.error(view.container.querySelector('img')!);
        expect(screen.getByText('a post')).toBeTruthy();

        objects[`${POST} bafyv1`] = { text: 'Quoted.' };
        view.rerender(<Embeds.Provider value={{ ...value, read: 2 }}><Markdown text={text} /></Embeds.Provider>);
        expect(await screen.findByText('Quoted.')).toBeTruthy();

        // A replay puts the version out of the history.
        objects[`${POST} bafyv1`] = 'no-revision';
        view.rerender(<Embeds.Provider value={{ ...value, read: 3 }}><Markdown text={text} /></Embeds.Provider>);
        expect(screen.queryByText('Reading what is embedded.')).toBeNull();
        expect(await screen.findByText(/this version is no longer in its history/)).toBeTruthy();
        expect(screen.queryByText('Quoted.')).toBeNull();
        expect(asked).toHaveLength(3);
    });

    it('is ended a paragraph for and taken up after, so that a card is in no paragraph', async () => {
        const { value } = embedding({ [`${POST} bafyv1`]: { text: 'Quoted.' } });
        const page = shownWith(`As ![a post](${POST}?versionId=bafyv1) says, and so on.`, value);

        await screen.findByText('Quoted.');
        expect([...page.querySelectorAll('.markdown > p')].map(each => each.textContent)).toStrictEqual(['As ', ' says, and so on.']);
        expect(page.querySelector('p .card')).toBeNull();
        expect(page.querySelector('p blockquote')).toBeNull();
    });

    it('is shown by its words in a heading, a table or the words of a link, and with no version', async () => {
        const { value, asked } = embedding({ [`${POST} bafyv1`]: { text: 'Quoted.' } });
        const embed = `![a post](${POST}?versionId=bafyv1)`;
        const page = shownWith(`# ${embed}\n\n| a |\n|---|\n| ${embed} |\n\n[${embed}](https://example.org/)\n\n![no version](${POST})`, value);

        await waitFor(() => expect(screen.getAllByText('a post').length).toBeGreaterThanOrEqual(2));
        expect(page.querySelector('.card')).toBeNull();
        expect(page.querySelector('img')).toBeNull();
        expect(screen.getByText('no version')).toBeTruthy();
        expect(asked).toStrictEqual([]);
    });

    it('is shown as what it is only so many times in one text', async () => {
        const { value, asked } = embedding();
        const page = shownWith(Array.from({ length: EMBED_LIMIT + 3 }, (_, index) => `![image ${index}](${IMAGE}?versionId=bafyv${index})`).join('\n\n'), value);

        await waitFor(() => expect(page.querySelectorAll('img')).toHaveLength(EMBED_LIMIT));
        expect(asked).toHaveLength(EMBED_LIMIT);
        expect(screen.getByText(`image ${EMBED_LIMIT + 2}`)).toBeTruthy();
    });

    it('is shown in a card by its words, or an image in its line, so that no card is inside another', async () => {
        const { value } = embedding({ [`${POST} bafyv1`]: { text: 'Quoted.' }, [`${POST} ${V1}`]: { text: 'Quoted.' } });
        const inside = shownWith(`See ![a post](${POST}?versionId=bafyv1) and ![a short post](v:${V1}) and ![a chart](${IMAGE}?versionId=bafyv2) here.`, value, false);

        await waitFor(() => expect(inside.querySelector('img')).not.toBeNull());
        expect(inside.querySelector('.card')).toBeNull();
        expect(screen.queryByText('Quoted.')).toBeNull();
        expect(screen.getByText('a post')).toBeTruthy();
        expect(screen.getByText('a short post')).toBeTruthy();
        expect((inside.querySelector('img') as HTMLImageElement).getAttribute('src')).toBe(`/images/${IMAGE}?versionId=bafyv2`);
        // Nothing is lifted out of its paragraph.
        expect([...inside.querySelectorAll('.markdown > p')]).toHaveLength(1);
    });

    it('is shown by its words where nothing shows embeds', () => {
        const page = render(<Markdown text={`![a post](${POST}?versionId=bafyv1)`} embeds={false} />).container;

        expect(page.querySelector('img')).toBeNull();
        expect(screen.getByText('a post')).toBeTruthy();
    });

    describe('written by its version ID alone', () => {
        it('shows an object as a card, read at the version from the DID the node gives for it', async () => {
            const { value, asked, looked } = embedding({ [`${POST} ${V1}`]: { text: 'What was said.' } });
            const page = shownWith(`Before.\n\n![a post](v:${V1})\n\nAfter.`, value);

            expect((await screen.findByText('What was said.')).closest('.embed.card')).not.toBeNull();
            expect(looked).toStrictEqual([V1]);
            expect(asked).toStrictEqual([`${POST} ${V1}`]);
            expect(page.querySelector('img')).toBeNull();
            expect([...page.querySelectorAll('.markdown > p')].map(each => each.textContent)).toStrictEqual(['Before.', 'After.']);
        });

        it('shows an image asset as the image, from the service, at the DID the node gives for it', async () => {
            const { value } = embedding();
            const page = shownWith(`![a chart](v:${V2})`, value);
            await waitFor(() => expect(page.querySelector('img')).not.toBeNull());
            const image = page.querySelector('img') as HTMLImageElement;

            expect(image.getAttribute('src')).toBe(`/images/${IMAGE}?versionId=${V2}`);
            expect(image.getAttribute('alt')).toBe('a chart');

            fireEvent.error(image);
            expect(page.querySelector('img')).toBeNull();
            expect(screen.getByText('a chart').getAttribute('title')).toBe(`v:${V2}`);
        });

        it('says it cannot be shown when the node has no such version, and asks no one else', async () => {
            const { value, asked } = embedding();
            const page = shownWith('![a post](v:bagaaieranosuchversionanywhere)', value);

            expect(await screen.findByText(/: this cannot be shown/)).toBeTruthy();
            expect(screen.getByText('a post').getAttribute('title')).toBe('v:bagaaieranosuchversionanywhere');
            expect(page.querySelector('img')).toBeNull();
            expect(asked).toStrictEqual([]);
        });

        it('says it cannot be shown when the node cannot be asked, and asks again when what it is shown in is read again', async () => {
            const owners: Record<string, string | Error> = { [V1]: new Error('the node answered 502') };
            const { value, looked } = embedding({ [`${POST} ${V1}`]: { text: 'Quoted.' } }, owners);
            const text = `![a post](v:${V1})`;
            const view = render(<Embeds.Provider value={{ ...value, read: 1 }}><Markdown text={text} /></Embeds.Provider>);

            expect(await screen.findByText(/: this cannot be shown/)).toBeTruthy();
            expect(view.container.querySelector('img')).toBeNull();

            owners[V1] = POST;
            view.rerender(<Embeds.Provider value={{ ...value, read: 2 }}><Markdown text={text} /></Embeds.Provider>);
            expect(await screen.findByText('Quoted.')).toBeTruthy();
            expect(looked).toStrictEqual([V1, V1]);
        });

        it('is not an embed when what follows `v:` is not a version ID, and is shown by its words', async () => {
            const { value, asked, looked } = embedding();
            const page = shownWith('![not one](v:bafyv1) ![nor this](v:bagaaierapostversionone?x=1)', value);

            expect(screen.getByText('not one')).toBeTruthy();
            expect(screen.getByText('nor this')).toBeTruthy();
            expect(page.querySelector('img')).toBeNull();
            expect(page.querySelector('.embed')).toBeNull();
            expect(page.querySelectorAll('[src]')).toHaveLength(0);
            expect(asked).toStrictEqual([]);
            expect(looked).toStrictEqual([]);
        });

        it('is shown beside an embed in the full form, each as what it is', async () => {
            const { value, asked } = embedding({ [`${POST} ${V1}`]: { text: 'Short.' }, [`${POST} bafyv1`]: { text: 'Full.' } });
            const page = shownWith(`![one](${POST}?versionId=bafyv1) and ![two](v:${V1}) and ![three](v:${V2})`, value);

            expect(await screen.findByText('Full.')).toBeTruthy();
            expect(await screen.findByText('Short.')).toBeTruthy();
            await waitFor(() => expect(page.querySelector('img')?.getAttribute('src')).toBe(`/images/${IMAGE}?versionId=${V2}`));
            expect(asked).toStrictEqual([`${POST} bafyv1`, `${POST} ${V1}`, `${IMAGE} ${V2}`]);
        });

        it('is shown by its words in a heading, a table or the words of a link, and given apart from itself is an embed', async () => {
            const { value, asked, looked } = embedding({ [`${POST} ${V1}`]: { text: 'Quoted.' } });
            const embed = `![a post](v:${V1})`;
            const page = shownWith(`# ${embed}\n\n| a |\n|---|\n| ${embed} |\n\n[${embed}](https://example.org/)`, value);

            await waitFor(() => expect(screen.getAllByText('a post').length).toBeGreaterThanOrEqual(2));
            expect(page.querySelector('.card')).toBeNull();
            expect(asked).toStrictEqual([]);
            expect(looked).toStrictEqual([]);

            const apart = shownWith(`![the post][short]\n\n[short]: v:${V1}`, value);

            await waitFor(() => expect(apart.querySelector('.embed.card')).not.toBeNull());
            expect(looked).toStrictEqual([V1]);
        });

        it('counts towards how many embeds of one text are shown as what they are', async () => {
            const { value, looked } = embedding({}, Object.fromEntries(Array.from({ length: EMBED_LIMIT + 3 }, (_, index) => [`bagaaieraimageversion${'abcdefghijklmnopqrstuvwxyz'[index]}`, IMAGE])));
            const page = shownWith(Array.from({ length: EMBED_LIMIT + 3 }, (_, index) => `![image ${index}](v:bagaaieraimageversion${'abcdefghijklmnopqrstuvwxyz'[index]})`).join('\n\n'), value);

            await waitFor(() => expect(page.querySelectorAll('img')).toHaveLength(EMBED_LIMIT));
            expect(looked).toHaveLength(EMBED_LIMIT);
            expect(screen.getByText(`image ${EMBED_LIMIT + 2}`)).toBeTruthy();
        });
    });
});

// A file asset embedded in text, such as the data behind a publication, is
// offered as a download and never read or shown.
// The image a list shows for an article or paper, which the indexer names as
// the first embed of its body. The indexer reads it from text a stranger
// wrote, so only an image asset is shown, through the pages' way to images.
describe('a thumbnail', () => {
    const IMAGE = 'did:cid:bagaaieraimageimageimage';
    const FILE = 'did:cid:bagaaierafilefilefile';
    const value: Embedding = {
        object: async did => (did === 'did:cid:post' ? { text: 'A post.' } : undefined),
        image: (did, version) => `/images/${did}?versionId=${version}`,
        card: () => null,
        owner: async version => (version === 'bagaaierashortversion' ? IMAGE : undefined),
        file: async did => (did === FILE ? { cid: 'bafyfile', filename: 'a.csv', type: 'text/csv', bytes: 1 } : undefined),
    };
    const thumb = (image: { did?: string; version: string; words: string }) =>
        render(<Embeds.Provider value={value}><Thumbnail image={image} otherwise={<span>nothing</span>} /></Embeds.Provider>).container;
    const imageIn = (container: HTMLElement) => waitFor(() => {
        const img = container.querySelector('img');

        expect(img).not.toBeNull();
        return img!;
    });

    it('is the image asset, loaded lazily, named by the embed\'s words', async () => {
        const shownThumb = thumb({ did: IMAGE, version: 'bafyv', words: 'A figure' });
        const img = await imageIn(shownThumb);

        expect(img.getAttribute('src')).toBe(`/images/${IMAGE}?versionId=bafyv`);
        expect(img.getAttribute('alt')).toBe('A figure');
        expect(img.getAttribute('loading')).toBe('lazy');
    });

    it('finds the DID of a short-form embed through the node', async () => {
        const shownThumb = thumb({ version: 'bagaaierashortversion', words: 'image' });

        expect((await imageIn(shownThumb)).getAttribute('src')).toBe(`/images/${IMAGE}?versionId=bagaaierashortversion`);
    });

    it('is not shown for an object, a file asset, an unknown version, or an image that fails to load', async () => {
        for (const image of [{ did: 'did:cid:post', version: 'v', words: 'a' }, { did: FILE, version: 'v', words: 'a' }, { version: 'bagaaieraunknown', words: 'a' }]) {
            const shownThumb = thumb(image);

            await screen.findByText('nothing');
            expect(shownThumb.querySelector('img')).toBeNull();
            cleanup();
        }

        const failing = thumb({ did: IMAGE, version: 'bafyv', words: 'a' });
        const img = await imageIn(failing);

        fireEvent.error(img);
        expect(failing.querySelector('img')).toBeNull();
        expect(screen.getByText('nothing')).toBeTruthy();
    });
});

describe('an embedded file', () => {
    const POST = 'did:cid:bagaaierapostpostpostpost';
    const DATA = 'did:cid:bagaaieradatadatadata';
    const IMAGE = 'did:cid:bagaaieraimageimageimage';
    const SHORT = 'bagaaieradataversionshort';
    const CSV: EmbeddedFile = { filename: 'counts.csv', type: 'text/csv', bytes: 2_500_000, cid: 'bafycsv' };
    const embedding = (files: Record<string, EmbeddedFile | Error>, objects: Record<string, unknown> = {}) => {
        const asked: string[] = [];
        const value: Embedding = {
            object: async (did, version) => objects[`${did} ${version}`],
            image: (did, version) => `/images/${did}?versionId=${version}`,
            card: object => <blockquote>{String((object as { text: string }).text)}</blockquote>,
            owner: async version => (version === SHORT ? DATA : undefined),
            file: async (did, version) => {
                asked.push(`${did} ${version}`);
                const found = files[`${did} ${version}`];

                if (found instanceof Error) {
                    throw found;
                }

                return found;
            },
            download: file => `/node/ipfs/stream/${file.cid}?filename=${encodeURIComponent(file.filename)}`,
        };

        return { value, asked };
    };
    const shownWith = (text: string, value: Embedding) => render(<Embeds.Provider value={value}><Markdown text={text} /></Embeds.Provider>).container;

    it('is a card with its name, type and size, and a link that downloads it under its name, and loads nothing', async () => {
        const { value, asked } = embedding({ [`${DATA} bafyv1`]: CSV });
        const page = shownWith(`The data:\n\n![the counts](${DATA}?versionId=bafyv1)\n\nAfter.`, value);
        const link = await screen.findByRole('link', { name: 'Download counts.csv' });
        const card = link.closest('.embed.card') as HTMLElement;

        expect(card).not.toBeNull();
        expect(card.textContent).toContain('counts.csv');
        expect(card.textContent).toContain('text/csv');
        expect(card.textContent).toContain('2.5 MB');
        expect(link.textContent).toBe('Download');
        expect(link.getAttribute('href')).toBe('/node/ipfs/stream/bafycsv?filename=counts.csv');
        expect(link.getAttribute('download')).toBe('counts.csv');
        expect(asked).toStrictEqual([`${DATA} bafyv1`]);
        // Nothing of the file is loaded: no image, frame or object is made of it.
        expect(page.querySelector('img, iframe, object, embed, video, audio')).toBeNull();
    });

    it('is found from its version alone, at the DID the node gives for it', async () => {
        const { value, asked } = embedding({ [`${DATA} ${SHORT}`]: CSV });

        shownWith(`![counts.csv](v:${SHORT})`, value);
        expect(await screen.findByRole('link', { name: 'Download counts.csv' })).toBeTruthy();
        expect(asked).toStrictEqual([`${DATA} ${SHORT}`]);
    });

    it('shows its name and type as text, whatever they hold', async () => {
        const odd: EmbeddedFile = { filename: '<b>bold</b> **not** [x](https://example.org).csv', type: 'text/<i>html</i>', bytes: 10, cid: 'bafyodd' };
        const { value } = embedding({ [`${DATA} bafyv1`]: odd });
        const page = shownWith(`![data](${DATA}?versionId=bafyv1)`, value);

        await screen.findByRole('link', { name: `Download ${odd.filename}` });
        expect(page.textContent).toContain(odd.filename);
        expect(page.textContent).toContain(odd.type);
        expect(page.querySelector('b, i, strong')).toBeNull();
        expect(page.querySelectorAll('a')).toHaveLength(1);
    });

    it('leaves an image asset shown as the image, and an object as its card', async () => {
        const { value, asked } = embedding({}, { [`${POST} bafyv1`]: { text: 'What was said.' } });
        const page = shownWith(`![a chart](${IMAGE}?versionId=bafyv1)\n\n![a post](${POST}?versionId=bafyv1)`, value);

        await waitFor(() => expect(page.querySelector('img')).not.toBeNull());
        expect(page.querySelector('img')!.getAttribute('src')).toBe(`/images/${IMAGE}?versionId=bafyv1`);
        expect((await screen.findByText('What was said.')).closest('.embed.card')).not.toBeNull();
        // An object is no file, and is not asked about as one.
        expect(asked).toStrictEqual([`${IMAGE} bafyv1`]);
        expect(screen.queryByRole('link', { name: /^Download/ })).toBeNull();
    });

    it('says what is neither an object, an image nor a file cannot be shown, and so where the file cannot be asked about', async () => {
        const { value } = embedding({ [`${DATA} bafyv1`]: new Error('the service did not answer') });
        const page = shownWith(`![something](${POST}?versionId=bafyv2)\n\n![data](${DATA}?versionId=bafyv1)`, value);

        await waitFor(() => expect(page.querySelectorAll('img')).toHaveLength(2));
        page.querySelectorAll('img').forEach(image => fireEvent.error(image));
        expect(page.querySelectorAll('.embed.muted')).toHaveLength(2);
        expect(page.textContent).toContain('something: this cannot be shown.');
        expect(page.textContent).toContain('data: this cannot be shown.');
        expect(screen.queryByRole('link', { name: /^Download/ })).toBeNull();
    });

    it('lists the embeds a text shows as what they are, in order, and none in code, a heading or past the limit', () => {
        expect(embedsShown(`![a](${DATA}?versionId=bafyv1)\n\nWords ![b](v:${SHORT}) more.\n\n\`![c](${DATA}?versionId=bafycode)\`\n\n# ![d](${DATA}?versionId=bafyheading)\n\n![e][ref]\n\n[ref]: ${DATA}?versionId=bafyref`))
            .toStrictEqual([{ did: DATA, version: 'bafyv1' }, { version: SHORT }, { did: DATA, version: 'bafyref' }]);
        expect(embedsShown(Array.from({ length: EMBED_LIMIT + 2 }, (_, index) => `![x](${DATA}?versionId=bafy${index})`).join('\n\n'))).toHaveLength(EMBED_LIMIT);
        expect(embedsShown('No embeds, $1 and $2.')).toStrictEqual([]);
    });
});

// A file asset of a type of audio or video that the pages play is a recording:
// its card has a Play button, and nothing of it is read until that is pressed.
describe('an embedded recording', () => {
    const DATA = 'did:cid:bagaaieradatadatadata';
    const OTHER = 'did:cid:bagaaieraotherotherother';
    const TALK: EmbeddedFile = { filename: 'talk.mp3', type: 'audio/mpeg', bytes: 4_200_000, cid: 'bafyaudio' };
    const CLIP: EmbeddedFile = { filename: 'clip.webm', type: 'video/webm', bytes: 8_000_000, cid: 'bafyvideo' };
    // What the card is given to play from. It names any type, so that what is
    // played is decided by the card.
    const embedding = (files: Record<string, EmbeddedFile>): Embedding => ({
        object: async () => undefined,
        image: (did, version) => `/images/${did}?versionId=${version}`,
        card: () => null,
        file: async (did, version) => files[`${did} ${version}`],
        download: file => `/node/ipfs/stream/${file.cid}?filename=${encodeURIComponent(file.filename)}`,
        play: file => `/node/ipfs/stream/${file.cid}?type=${encodeURIComponent(file.type)}`,
    });
    const shownWith = (text: string, value: Embedding) => render(<Embeds.Provider value={value}><Markdown text={text} /></Embeds.Provider>).container;
    let played: HTMLMediaElement[];
    let paused: HTMLMediaElement[];

    // jsdom plays nothing.
    beforeEach(() => {
        played = [];
        paused = [];
        vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) { played.push(this); return Promise.resolve(); });
        vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) { paused.push(this); });
    });
    // What is still shown is put away while the stubs are in place.
    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
    });

    it('is a card with its name, type, size, Play and Download, and has no audio element until Play, which makes one and starts it', async () => {
        const page = shownWith(`![the talk](${DATA}?versionId=bafyv1)`, embedding({ [`${DATA} bafyv1`]: TALK }));
        const play = await screen.findByRole('button', { name: 'Play talk.mp3' });
        const card = play.closest('.embed.card') as HTMLElement;

        expect(card.textContent).toContain('talk.mp3');
        expect(card.textContent).toContain('audio/mpeg');
        expect(card.textContent).toContain('4.2 MB');
        expect(screen.getByRole('link', { name: 'Download talk.mp3' }).getAttribute('href')).toBe('/node/ipfs/stream/bafyaudio?filename=talk.mp3');
        expect(page.querySelector('audio, video, img, iframe, object, embed')).toBeNull();

        fireEvent.click(play);

        const audio = page.querySelector('audio')!;
        expect(audio).not.toBeNull();
        expect(audio.getAttribute('src')).toBe('/node/ipfs/stream/bafyaudio?type=audio%2Fmpeg');
        expect(audio.hasAttribute('controls')).toBe(true);
        expect(audio.getAttribute('preload')).toBe('none');
        expect(audio.hasAttribute('autoplay')).toBe(false);
        expect(audio.hasAttribute('crossorigin')).toBe(false);
        expect(audio.querySelector('track, source')).toBeNull();
        expect(page.querySelector('video')).toBeNull();
        expect(played).toStrictEqual([audio]);
        expect(screen.queryByRole('button', { name: 'Play talk.mp3' })).toBeNull();
        expect(screen.getByRole('link', { name: 'Download talk.mp3' })).toBeTruthy();
    });

    it('plays a video in a video element, inline and with no autoplay', async () => {
        const page = shownWith(`![the clip](${DATA}?versionId=bafyv1)`, embedding({ [`${DATA} bafyv1`]: CLIP }));

        fireEvent.click(await screen.findByRole('button', { name: 'Play clip.webm' }));

        const video = page.querySelector('video')!;
        expect(video.getAttribute('src')).toBe('/node/ipfs/stream/bafyvideo?type=video%2Fwebm');
        expect(video.hasAttribute('controls')).toBe(true);
        expect(video.hasAttribute('playsinline')).toBe(true);
        expect(video.hasAttribute('autoplay')).toBe(false);
        expect(video.hasAttribute('crossorigin')).toBe(false);
        expect(page.querySelector('audio')).toBeNull();
        expect(played).toStrictEqual([video]);
    });

    it('shows the controls where the browser refuses to start it', async () => {
        vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(() => Promise.reject(new DOMException('not allowed', 'NotAllowedError')));
        const page = shownWith(`![the talk](${DATA}?versionId=bafyv1)`, embedding({ [`${DATA} bafyv1`]: TALK }));

        fireEvent.click(await screen.findByRole('button', { name: 'Play talk.mp3' }));
        await Promise.resolve();
        expect(page.querySelector('audio[controls]')).not.toBeNull();
        expect(page.textContent).not.toContain('cannot be played');
    });

    it.each([
        ['video/x-matroska'],
        ['audio/x-foo'],
        ['text/html'],
        ['audio/mpeg; codecs=mp3'],
        ['image/svg+xml'],
    ])('leaves a file of type %s a download card', async type => {
        const page = shownWith(`![the file](${DATA}?versionId=bafyv1)`, embedding({ [`${DATA} bafyv1`]: { ...TALK, type } }));

        await screen.findByRole('link', { name: 'Download talk.mp3' });
        expect(screen.queryByRole('button', { name: /^Play/ })).toBeNull();
        expect(page.querySelector('audio, video')).toBeNull();
    });

    it('pauses the recording that plays when Play is pressed on another', async () => {
        const page = shownWith(`![one](${DATA}?versionId=bafyv1)\n\n![two](${OTHER}?versionId=bafyv2)`, embedding({ [`${DATA} bafyv1`]: TALK, [`${OTHER} bafyv2`]: CLIP }));

        fireEvent.click(await screen.findByRole('button', { name: 'Play talk.mp3' }));
        const audio = page.querySelector('audio')!;
        expect(paused).toStrictEqual([]);

        fireEvent.click(await screen.findByRole('button', { name: 'Play clip.webm' }));
        const video = page.querySelector('video')!;
        expect(played).toStrictEqual([audio, video]);
        expect(paused).toStrictEqual([audio]);

        // Started again from its own controls, the first pauses the second.
        fireEvent.play(audio);
        expect(paused).toStrictEqual([audio, video]);
    });

    it('stops a recording whose card is put away', async () => {
        const view = render(<Embeds.Provider value={embedding({ [`${DATA} bafyv1`]: TALK })}><Markdown text={`![the talk](${DATA}?versionId=bafyv1)`} /></Embeds.Provider>);

        fireEvent.click(await screen.findByRole('button', { name: 'Play talk.mp3' }));
        const audio = view.container.querySelector('audio')!;

        view.unmount();
        expect(paused).toStrictEqual([audio]);
    });

    it('pauses the recording that plays when asked to, and then nothing', async () => {
        const page = shownWith(`![the talk](${DATA}?versionId=bafyv1)`, embedding({ [`${DATA} bafyv1`]: TALK }));

        fireEvent.click(await screen.findByRole('button', { name: 'Play talk.mp3' }));
        pausePlaying();
        expect(paused).toStrictEqual([page.querySelector('audio')]);
        pausePlaying();
        expect(paused).toHaveLength(1);
    });

    it('says a recording that cannot be played cannot be played here, and keeps Download', async () => {
        const page = shownWith(`![the talk](${DATA}?versionId=bafyv1)`, embedding({ [`${DATA} bafyv1`]: TALK }));

        fireEvent.click(await screen.findByRole('button', { name: 'Play talk.mp3' }));
        fireEvent.error(page.querySelector('audio')!);

        expect(page.textContent).toContain('This recording cannot be played here.');
        expect(screen.getByRole('link', { name: 'Download talk.mp3' })).toBeTruthy();
        expect(page.querySelector('audio')).toBeNull();
        expect(screen.queryByRole('button', { name: /^Play/ })).toBeNull();
    });
});

// A file asset that is a PDF has a View button, which shows it in the page
// with PDF.js, and nothing of it is read until that is pressed.
describe('an embedded PDF', () => {
    const DATA = 'did:cid:bagaaieradatadatadata';
    const OTHER = 'did:cid:bagaaieraotherotherother';
    const PAPER: EmbeddedFile = { filename: 'paper1.pdf', type: 'application/pdf', bytes: 1_200_000, cid: 'bafypdf' };
    const NOTES: EmbeddedFile = { filename: 'notes.pdf', type: 'application/pdf', bytes: 30_000, cid: 'bafynotes' };
    const TALK: EmbeddedFile = { filename: 'talk.mp3', type: 'audio/mpeg', bytes: 4_200_000, cid: 'bafyaudio' };
    const embedding = (files: Record<string, EmbeddedFile>): Embedding => ({
        object: async () => undefined,
        image: (did, version) => `/images/${did}?versionId=${version}`,
        card: () => null,
        file: async (did, version) => files[`${did} ${version}`],
        download: file => `/node/ipfs/stream/${file.cid}?filename=${encodeURIComponent(file.filename)}`,
        play: file => (file.type.startsWith('audio/') ? `/node/ipfs/stream/${file.cid}?type=${encodeURIComponent(file.type)}` : undefined),
        view: file => (file.type === 'application/pdf' ? `/node/ipfs/stream/${file.cid}?type=application%2Foctet-stream` : undefined),
    });
    const shownWith = (text: string, value: Embedding) => render(<Embeds.Provider value={value}><Markdown text={text} /></Embeds.Provider>).container;
    let drawn: number[];
    let closed: number;

    beforeEach(() => {
        drawn = [];
        closed = 0;
        pdfs.opened = [];
        pdfs.open = async () => ({
            pages: 2,
            draw: page => {
                drawn.push(page);
                return { done: Promise.resolve(), cancel: () => undefined };
            },
            close: () => { closed += 1; },
        });
        vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
        vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    });
    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        pdfs.open = undefined;
    });

    it('is a card with View and Download, reads nothing until View, and then shows its pages in the page until Close', async () => {
        const page = shownWith(`![the paper](${DATA}?versionId=bafyv1)`, embedding({ [`${DATA} bafyv1`]: PAPER }));
        const view = await screen.findByRole('button', { name: 'View paper1.pdf' });

        expect(screen.getByRole('link', { name: 'Download paper1.pdf' })).toBeTruthy();
        expect(pdfs.opened).toStrictEqual([]);
        expect(page.querySelector('canvas')).toBeNull();

        fireEvent.click(view);

        expect(await screen.findByRole('img', { name: 'Page 2 of 2' })).toBeTruthy();
        expect(pdfs.opened).toStrictEqual(['/node/ipfs/stream/bafypdf?type=application%2Foctet-stream']);
        // A page is drawn by an effect after its canvas is on the page, which a
        // render outside act runs a moment later.
        await waitFor(() => expect(drawn).toStrictEqual([1, 2]));
        expect(page.querySelector('iframe, embed, object')).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'Close paper1.pdf' }));

        expect(page.querySelector('canvas')).toBeNull();
        expect(closed).toBe(1);
        await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'View paper1.pdf' })));
    });

    it('offers no View for a file that is no PDF', async () => {
        shownWith(`![the talk](${DATA}?versionId=bafyv1)`, embedding({ [`${DATA} bafyv1`]: TALK }));

        await screen.findByRole('button', { name: 'Play talk.mp3' });
        expect(screen.queryByRole('button', { name: /^View/ })).toBeNull();
    });

    it('says a PDF that cannot be read cannot be shown here, and keeps Download', async () => {
        pdfs.open = async () => { throw new Error('Invalid PDF structure.'); };
        const page = shownWith(`![the paper](${DATA}?versionId=bafyv1)`, embedding({ [`${DATA} bafyv1`]: PAPER }));

        fireEvent.click(await screen.findByRole('button', { name: 'View paper1.pdf' }));

        expect(await screen.findByText('This PDF cannot be shown here.')).toBeTruthy();
        expect(screen.getByRole('link', { name: 'Download paper1.pdf' })).toBeTruthy();
        expect(page.querySelector('canvas')).toBeNull();
    });

    it('says so too where a page cannot be drawn', async () => {
        pdfs.open = async () => ({ pages: 1, draw: () => ({ done: Promise.reject(new Error('bad page')), cancel: () => undefined }), close: () => undefined });
        shownWith(`![the paper](${DATA}?versionId=bafyv1)`, embedding({ [`${DATA} bafyv1`]: PAPER }));

        fireEvent.click(await screen.findByRole('button', { name: 'View paper1.pdf' }));

        expect(await screen.findByText('This PDF cannot be shown here.')).toBeTruthy();
    });

    it('shows one PDF at a time, and stops a recording that plays', async () => {
        const page = shownWith(
            `![the paper](${DATA}?versionId=bafyv1)\n\n![the notes](${OTHER}?versionId=bafyv2)\n\n![the talk](${DATA}?versionId=bafyv3)`,
            embedding({ [`${DATA} bafyv1`]: PAPER, [`${OTHER} bafyv2`]: NOTES, [`${DATA} bafyv3`]: TALK }),
        );

        fireEvent.click(await screen.findByRole('button', { name: 'Play talk.mp3' }));
        const audio = page.querySelector('audio')!;

        fireEvent.click(await screen.findByRole('button', { name: 'View paper1.pdf' }));
        expect(await screen.findByRole('region', { name: 'paper1.pdf' })).toBeTruthy();
        expect(vi.mocked(HTMLMediaElement.prototype.pause).mock.contexts).toContain(audio);

        fireEvent.click(screen.getByRole('button', { name: 'View notes.pdf' }));
        expect(await screen.findByRole('region', { name: 'notes.pdf' })).toBeTruthy();
        expect(screen.queryByRole('region', { name: 'paper1.pdf' })).toBeNull();

        // A recording that starts closes the PDF shown.
        fireEvent.play(audio);
        await waitFor(() => expect(screen.queryByRole('region', { name: 'notes.pdf' })).toBeNull());
    });

    it('lets a page go when it leaves the view, keeping its size, and draws it again when it comes back', async () => {
        // What the page watches for when it nears the view, which jsdom does not have.
        const watchers: { tell: (near: boolean) => void }[] = [];

        vi.stubGlobal('IntersectionObserver', class {
            constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
            observe() { watchers.push({ tell: near => this.callback([{ isIntersecting: near }]) }); }
            disconnect() { /* nothing */ }
        });
        const cancelled: number[] = [];
        pdfs.open = async () => ({
            pages: 2,
            draw: (page, canvas) => {
                drawn.push(page);
                canvas.width = 1000;
                canvas.height = 1414;
                return { done: Promise.resolve(), cancel: () => { cancelled.push(page); } };
            },
            close: () => undefined,
        });
        shownWith(`![the paper](${DATA}?versionId=bafyv1)`, embedding({ [`${DATA} bafyv1`]: PAPER }));
        fireEvent.click(await screen.findByRole('button', { name: 'View paper1.pdf' }));
        const first = await screen.findByRole('img', { name: 'Page 1 of 2' }) as HTMLCanvasElement;

        // Each page starts watching by an effect after its canvas is on the page.
        await waitFor(() => expect(watchers).toHaveLength(2));
        expect(drawn).toStrictEqual([]);
        act(() => watchers[0].tell(true));
        expect(drawn).toStrictEqual([1]);
        await waitFor(() => expect(first.style.aspectRatio).toBe('1000 / 1414'));

        act(() => watchers[0].tell(false));
        expect([first.width, first.height]).toStrictEqual([0, 0]);
        expect(first.style.aspectRatio).toBe('1000 / 1414');
        expect(cancelled).toStrictEqual([1]);

        act(() => watchers[0].tell(true));
        expect(drawn).toStrictEqual([1, 1]);
    });

    it('is closed when asked to, as a recording is paused', async () => {
        shownWith(`![the paper](${DATA}?versionId=bafyv1)`, embedding({ [`${DATA} bafyv1`]: PAPER }));

        fireEvent.click(await screen.findByRole('button', { name: 'View paper1.pdf' }));
        await screen.findByRole('region', { name: 'paper1.pdf' });
        act(() => pausePlaying());

        expect(screen.queryByRole('region', { name: 'paper1.pdf' })).toBeNull();
    });
});

// An embedded image opens at full size in the image viewer, over the page,
// with the other images of the same text.
describe('the image viewer', () => {
    const ONE = 'did:cid:bagaaieraimageoneoneone';
    const TWO = 'did:cid:bagaaieraimagetwotwotwo';
    const QUOTED = 'did:cid:bagaaieraquotedquoted';
    const value: Embedding = {
        object: async did => (did === QUOTED ? { text: `![inner](${ONE}?versionId=bafyq)` } : undefined),
        image: (did, version) => `/images/${did}?versionId=${version}`,
        card: object => <Markdown text={(object as { text: string }).text} embeds={false} />,
    };
    const TEXT = `![A chart](${ONE}?versionId=bafy1)\n\nBetween.\n\n![image](${TWO}?versionId=bafy2)\n\n![quoted](${QUOTED}?versionId=bafyq)`;
    const viewing = (onOpen = vi.fn()) => {
        render(
            <>
                <div onClick={onOpen}>
                    <Embeds.Provider value={value}><Markdown text={TEXT} /></Embeds.Provider>
                </div>
                <ImageViewer />
            </>,
        );
        return onOpen;
    };
    const dialog = () => screen.queryByRole('dialog');
    const shownSrc = () => dialog()!.querySelector('img')!.getAttribute('src');

    // jsdom goes back later, in a task of its own, which would reach the next
    // test: a going back is replaced, and a test that needs one makes it.
    beforeEach(() => {
        window.history.replaceState(null, '', '/p/did:cid:post');
        vi.spyOn(window.history, 'back').mockImplementation(() => undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('opens an image at full size, with its text\'s other images, and not what the image is in', async () => {
        const onOpen = viewing();
        const button = await screen.findByRole('button', { name: 'View image: A chart' });

        button.focus();
        fireEvent.click(button);

        expect(onOpen).not.toHaveBeenCalled();
        expect(dialog()!.getAttribute('aria-label')).toBe('Image 1 of 2');
        expect(shownSrc()).toBe(`/images/${ONE}?versionId=bafy1`);
        expect(dialog()!.querySelector('img')!.getAttribute('alt')).toBe('A chart');
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
        expect(screen.queryByRole('button', { name: 'Previous image' })).toBeNull();

        fireEvent.keyDown(dialog()!, { key: 'ArrowRight' });
        expect(dialog()!.getAttribute('aria-label')).toBe('Image 2 of 2');
        expect(shownSrc()).toBe(`/images/${TWO}?versionId=bafy2`);
        expect(screen.queryByRole('button', { name: 'Next image' })).toBeNull();
        // An image with no words of its own has no alt text to show.
        expect(screen.queryByRole('button', { name: 'Alt text' })).toBeNull();

        // The arrow that took the reader to the first image goes away there,
        // and the focus stays in the viewer, on the other arrow.
        const previous = screen.getByRole('button', { name: 'Previous image' });

        previous.focus();
        fireEvent.click(previous);
        expect(shownSrc()).toBe(`/images/${ONE}?versionId=bafy1`);
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Next image' }));

        // jsdom focuses an element in an inert page, which a browser does
        // not: the page must no longer be inert when the focus goes back.
        const inertWhenFocused: boolean[] = [];

        button.addEventListener('focus', () => inertWhenFocused.push(button.closest('[inert]') !== null));
        fireEvent.keyDown(dialog()!, { key: 'Escape' });
        expect(dialog()).toBeNull();
        expect(document.activeElement).toBe(button);
        expect(inertWhenFocused).toStrictEqual([false]);
    });

    it('shows a card\'s image apart from the text the card is in', async () => {
        viewing();
        fireEvent.click(await screen.findByRole('button', { name: 'View image: inner' }));

        expect(dialog()!.getAttribute('aria-label')).toBe('Image');
        expect(shownSrc()).toBe(`/images/${ONE}?versionId=bafyq`);
    });

    it('shows the alt text on asking', async () => {
        viewing();
        fireEvent.click(await screen.findByRole('button', { name: 'View image: A chart' }));

        const alt = screen.getByRole('button', { name: 'Alt text' });

        expect(alt.getAttribute('aria-expanded')).toBe('false');
        fireEvent.click(alt);
        expect(alt.getAttribute('aria-expanded')).toBe('true');
        expect(dialog()!.querySelector('.viewer-alt-text')!.textContent).toBe('A chart');
    });

    it('makes the page behind it inert while it is open', async () => {
        viewing();
        fireEvent.click(await screen.findByRole('button', { name: 'View image: A chart' }));

        const page = [...document.body.children].filter(each => !each.contains(dialog()));

        expect(page.length).toBeGreaterThan(0);
        expect(page.every(each => each.hasAttribute('inert'))).toBe(true);

        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        expect([...document.body.children].some(each => each.hasAttribute('inert'))).toBe(false);
    });

    it('closes on a click outside the image, and not on the image', async () => {
        viewing();
        fireEvent.click(await screen.findByRole('button', { name: 'View image: A chart' }));

        fireEvent.click(dialog()!.querySelector('img')!);
        expect(dialog()).not.toBeNull();

        fireEvent.click(dialog()!);
        expect(dialog()).toBeNull();
    });

    it('moves between images with a sideways swipe and closes with a swipe down', async () => {
        viewing();
        fireEvent.click(await screen.findByRole('button', { name: 'View image: A chart' }));

        // jsdom has no PointerEvent, so what a touch reports is set on the event.
        const touched = (event: Event, x: number, y: number) => {
            Object.defineProperties(event, { pointerType: { value: 'touch' }, clientX: { value: x }, clientY: { value: y } });
            return event;
        };
        const swipe = (dx: number, dy: number) => {
            fireEvent(dialog()!, touched(createEvent.pointerDown(dialog()!), 200, 200));
            fireEvent(dialog()!, touched(createEvent.pointerUp(dialog()!), 200 + dx, 200 + dy));
        };

        swipe(-120, 10);
        expect(shownSrc()).toBe(`/images/${TWO}?versionId=bafy2`);
        swipe(120, -5);
        expect(shownSrc()).toBe(`/images/${ONE}?versionId=bafy1`);
        swipe(5, 150);
        expect(dialog()).toBeNull();
    });

    it('adds a history entry, which the browser\'s Back button takes away to close it without the pages seeing it', async () => {
        const arrived = vi.fn();

        window.addEventListener('popstate', arrived);
        try {
            viewing();
            fireEvent.click(await screen.findByRole('button', { name: 'View image: A chart' }));

            expect(window.history.state).toStrictEqual({ memepoolImageViewer: true });
            expect(window.location.pathname).toBe('/p/did:cid:post');

            act(() => { window.dispatchEvent(new PopStateEvent('popstate', { state: null })); });
            expect(dialog()).toBeNull();
            expect(arrived).not.toHaveBeenCalled();
        }
        finally {
            window.removeEventListener('popstate', arrived);
        }
    });

    it('goes back over its own history entry when closed, and the pages do not see that either', async () => {
        const arrived = vi.fn();
        const back = vi.spyOn(window.history, 'back').mockImplementation(() => {
            window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
        });

        window.addEventListener('popstate', arrived);
        try {
            viewing();
            fireEvent.click(await screen.findByRole('button', { name: 'View image: A chart' }));
            fireEvent.click(screen.getByRole('button', { name: 'Close' }));

            expect(back).toHaveBeenCalledTimes(1);
            expect(dialog()).toBeNull();
            expect(arrived).not.toHaveBeenCalled();

            // The next going back is the reader's own, which the pages see.
            window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
            expect(arrived).toHaveBeenCalledTimes(1);
        }
        finally {
            window.removeEventListener('popstate', arrived);
        }
    });

    it('opens a list\'s thumbnail alone', async () => {
        render(
            <>
                <Embeds.Provider value={value}><Thumbnail image={{ did: TWO, version: 'bafyt', words: 'A cover' }} /></Embeds.Provider>
                <ImageViewer />
            </>,
        );
        fireEvent.click(await screen.findByRole('button', { name: 'View image: A cover' }));

        expect(dialog()!.getAttribute('aria-label')).toBe('Image');
        expect(shownSrc()).toBe(`/images/${TWO}?versionId=bafyt`);
    });

    it('moves between the images of a collection\'s contents, and not to a thumbnail outside them', async () => {
        render(
            <>
                <Embeds.Provider value={value}>
                    <nav className="contents" aria-label="Contents">
                        <ul>
                            <li><Thumbnail image={{ did: ONE, version: 'bafy1', words: 'First' }} /></li>
                            <li><ul><li><Thumbnail image={{ did: TWO, version: 'bafy2', words: 'Second' }} /></li></ul></li>
                        </ul>
                    </nav>
                    <Thumbnail image={{ did: TWO, version: 'bafyt', words: 'Elsewhere' }} />
                </Embeds.Provider>
                <ImageViewer />
            </>,
        );
        fireEvent.click(await screen.findByRole('button', { name: 'View image: First' }));

        expect(screen.getByText('1 / 2')).toBeTruthy();
        fireEvent.keyDown(dialog()!, { key: 'ArrowRight' });
        expect(shownSrc()).toBe(`/images/${TWO}?versionId=bafy2`);
        expect(screen.getByText('2 / 2')).toBeTruthy();
        fireEvent.keyDown(dialog()!, { key: 'ArrowRight' });
        expect(shownSrc()).toBe(`/images/${TWO}?versionId=bafy2`);
    });

    it('adds an image of the contents that appears while the viewer is open, in its place', async () => {
        const contents = (images: string[]) => (
            <>
                <Embeds.Provider value={value}>
                    <nav className="contents" aria-label="Contents">
                        <ul>{images.map(words => <li key={words}><Thumbnail image={{ did: ONE, version: `bafy${words}`, words }} /></li>)}</ul>
                    </nav>
                </Embeds.Provider>
                <ImageViewer />
            </>
        );
        const { rerender } = render(contents(['First', 'Third']));

        fireEvent.click(await screen.findByRole('button', { name: 'View image: Third' }));
        expect(screen.getByText('2 / 2')).toBeTruthy();

        rerender(contents(['First', 'Second', 'Third', 'Fourth']));
        await screen.findByText('3 / 4');
        expect(shownSrc()).toBe(`/images/${ONE}?versionId=bafyThird`);
        fireEvent.keyDown(dialog()!, { key: 'ArrowRight' });
        expect(shownSrc()).toBe(`/images/${ONE}?versionId=bafyFourth`);
    });

    it('shows the new image of a thumbnail that is given another while the viewer is open', async () => {
        const contents = (version: string) => (
            <>
                <Embeds.Provider value={value}>
                    <nav className="contents" aria-label="Contents">
                        <ul><li><Thumbnail key="one" image={{ did: ONE, version, words: 'Cover' }} /></li></ul>
                    </nav>
                </Embeds.Provider>
                <ImageViewer />
            </>
        );
        const { rerender } = render(contents('bafyold'));

        fireEvent.click(await screen.findByRole('button', { name: 'View image: Cover' }));
        expect(shownSrc()).toBe(`/images/${ONE}?versionId=bafyold`);

        rerender(contents('bafynew'));
        await waitFor(() => expect(shownSrc()).toBe(`/images/${ONE}?versionId=bafynew`));
    });
});
