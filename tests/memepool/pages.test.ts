import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import request from 'supertest';
import { embedsIn, headOf, pagePolicy, pageRoutes, plainOf, wordsOf } from '../../services/memepool/src/pages.ts';
import type { Previews, Shown } from '../../services/memepool/src/pages.ts';

// The page at the address of a publication or an author: what it says of
// itself to whatever shows a link to it, which reads the page's head and runs
// none of its script.

const ALICE = 'did:cid:bagaaieraalice';
const POST = 'did:cid:bagaaierapost';
const ARTICLE = 'did:cid:bagaaieraarticle';
const IMAGE = 'did:cid:bagaaieraimage';
const REPLY = 'did:cid:bagaaierareply';
const FEED = 'did:cid:bagaaierafeed';
const BOOK = 'did:cid:bagaaierabook';
const DATA = 'did:cid:bagaaieradata';

// The page as the build makes it.
const BUILT = `<!doctype html>
<html lang="en">
<head>
    <meta charset="UTF-8" />
    <title>Memepool</title>
  <script type="module" crossorigin src="./assets/index-abc.js"></script>
  <link rel="stylesheet" crossorigin href="./assets/index-abc.css">
</head>
<body>
<div id="root"></div>
</body>
</html>
`;

let dir: string;
let known: Record<string, Shown>;
let bodies: Record<string, string>;
let names: Record<string, string>;
let asked: string[];
let checked: string[];
let looked: string[];
// The DID each version ID belongs to, as the node finds it.
let owners: Record<string, string>;

const previews: Previews = {
    publication: async did => { asked.push(did); return known[did]; },
    body: async cid => bodies[cid],
    name: async did => names[did],
    image: async (did, version) => { checked.push(`${did} ${version}`); return did === IMAGE; },
    owner: async version => { looked.push(version); return owners[version]; },
};

const isDid = (did: string) => /^did:[a-z0-9]+:[A-Za-z0-9._%-]{1,200}$/.test(did);

function app(options: { publicURL?: string; previews?: Previews; walletURL?: string; featured?: string[]; labellers?: string[]; feed?: string; blocked?: (did: string) => boolean } ={ publicURL: 'https://node.example/memepool', previews }) {
    const made = express();

    made.use(pageRoutes({ pagesDir: dir, site: 'Memepool', isDid, ...options }));

    return made;
}

const tag = (html: string, name: string): string | undefined =>
    new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)" />`).exec(html)?.[1];

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'memepool-pages-'));
    writeFileSync(join(dir, 'index.html'), BUILT);
    asked = [];
    checked = [];
    looked = [];
    owners = { bagaaierapostversionone: POST, bagaaierachartversionone: IMAGE };
    bodies = { bafybody: `# Heading\n\nThe *first* line of the [body](https://example.org), at length.\n\n![a chart](${IMAGE}?versionId=bafyversion)\n` };
    names = { [ALICE]: 'Alice A.' };
    // A collection's document, which is no text to describe it by.
    bodies.bafycontents = '{"collection":1,"entries":[{"title":"Should not be read","entries":[{"did":"did:cid:bagaaierapost"}]}]}';
    known = {
        [POST]: { state: 'published', memeplex: { kind: 'post', author: ALICE, text: 'Just **words**, and a [link](https://example.org).' } },
        [FEED]: {
            state: 'published',
            memeplex: { kind: 'feed', author: ALICE, title: 'Bitcoin researchers', content: { cid: 'bafylists', type: 'application/json', bytes: 100 } },
        },
        [BOOK]: {
            state: 'published',
            memeplex: { kind: 'collection', author: ALICE, title: 'A Living Book', summary: 'Chapters on anchoring, revised as they go.', content: { cid: 'bafycontents', type: 'application/json', bytes: 100 } },
        },
        [ARTICLE]: {
            state: 'published',
            memeplex: { kind: 'post', author: ALICE, title: 'Rights Do Not Dilute', subtitle: 'A fear of utilitarian arithmetic', content: { cid: 'bafybody', type: 'text/markdown', bytes: 100 } },
        },
    };
});

afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
});

describe('the page at the address of a publication', () => {
    it('says what an article is: its title, its subtitle, and the first image it embeds', async () => {
        const answer = await request(app()).get(`/p/${ARTICLE}`);

        expect(answer.status).toBe(200);
        expect(answer.headers['content-type']).toContain('text/html');
        expect(answer.headers['cache-control']).toBe('no-cache');
        expect(answer.text).toContain('<title>Rights Do Not Dilute</title>');
        expect(answer.text).not.toContain('<title>Memepool</title>');
        expect(tag(answer.text, 'og:title')).toBe('Rights Do Not Dilute');
        expect(tag(answer.text, 'og:description')).toBe('A fear of utilitarian arithmetic');
        expect(tag(answer.text, 'description')).toBe('A fear of utilitarian arithmetic');
        expect(tag(answer.text, 'og:site_name')).toBe('Memepool');
        expect(tag(answer.text, 'og:type')).toBe('article');
        expect(tag(answer.text, 'og:url')).toBe(`https://node.example/memepool/p/${ARTICLE}`);
        expect(tag(answer.text, 'og:image')).toBe(`https://node.example/memepool/api/v1/images/${encodeURIComponent(IMAGE)}?versionId=bafyversion`);
        expect(tag(answer.text, 'twitter:card')).toBe('summary_large_image');
    });

    it('says what a collection is: its title and summary, and not its document', async () => {
        const answer = (await request(app()).get(`/p/${BOOK}`)).text;

        expect(tag(answer, 'og:title')).toBe('A Living Book');
        expect(tag(answer, 'og:description')).toBe('Chapters on anchoring, revised as they go.');
        expect(tag(answer, 'og:url')).toBe(`https://node.example/memepool/p/${BOOK}`);
        expect(answer).not.toContain('Should not be read');

        // Without a subtitle or summary, it is said to be a collection.
        known[BOOK] = { state: 'published', memeplex: { ...known[BOOK].memeplex!, summary: undefined } };
        expect(tag((await request(app()).get(`/p/${BOOK}`)).text, 'og:description')).toBe('A collection on Memepool.');
    });

    it('takes for its image the first thing the text embeds that is an image, and not a post it quotes or what is written as code', async () => {
        bodies.bafybody = [
            'A post is quoted first, which is embedded as an image is:',
            `![a post](${POST}?versionId=bafypost)`,
            '```',
            `![in code](${IMAGE}?versionId=bafycode)`,
            '```',
            `![the chart](${IMAGE}?versionId=bafychart)`,
        ].join('\n');

        const answer = (await request(app()).get(`/p/${ARTICLE}`)).text;

        expect(tag(answer, 'og:image')).toBe(`https://node.example/memepool/api/v1/images/${encodeURIComponent(IMAGE)}?versionId=bafychart`);
        expect(checked).toStrictEqual([`${POST} bafypost`, `${IMAGE} bafychart`]);

        // Where none of them is an image, the page names none.
        bodies.bafybody = `![a post](${POST}?versionId=bafypost)`;
        expect(tag((await request(app()).get(`/p/${ARTICLE}`)).text, 'og:image')).toBeUndefined();
    });

    it('finds a file the text embeds, and takes no image from it', async () => {
        owners.bagaaieradataversionone = DATA;
        bodies.bafybody = [
            'The data behind this article:',
            '![counts.csv](v:bagaaieradataversionone)',
            `![raw.parquet](${DATA}?versionId=bafyraw)`,
            `![the chart](${IMAGE}?versionId=bafychart)`,
        ].join('\n\n');

        expect(embedsIn(bodies.bafybody)).toStrictEqual([{ version: 'bagaaieradataversionone' }, { did: DATA, version: 'bafyraw' }, { did: IMAGE, version: 'bafychart' }]);

        const answer = (await request(app()).get(`/p/${ARTICLE}`)).text;

        // Each file is asked about as an image, and is none.
        expect(checked).toStrictEqual([`${DATA} bagaaieradataversionone`, `${DATA} bafyraw`, `${IMAGE} bafychart`]);
        expect(tag(answer, 'og:image')).toBe(`https://node.example/memepool/api/v1/images/${encodeURIComponent(IMAGE)}?versionId=bafychart`);

        // Files alone give no image.
        bodies.bafybody = `![raw.parquet](${DATA}?versionId=bafyraw)`;
        expect(tag((await request(app()).get(`/p/${ARTICLE}`)).text, 'og:image')).toBeUndefined();
    });

    it('takes for its image one that the text embeds by its version ID alone, at the DID the node gives for it', async () => {
        bodies.bafybody = [
            '![a post](v:bagaaierapostversionone)',
            '![no such version](v:bagaaieranosuchversionanywhere)',
            '![not a version ID](v:bafyv1)',
            '![the chart](v:bagaaierachartversionone)',
        ].join('\n\n');

        const answer = (await request(app()).get(`/p/${ARTICLE}`)).text;

        expect(tag(answer, 'og:image')).toBe(`https://node.example/memepool/api/v1/images/${encodeURIComponent(IMAGE)}?versionId=bagaaierachartversionone`);
        expect(looked).toStrictEqual(['bagaaierapostversionone', 'bagaaieranosuchversionanywhere', 'bagaaierachartversionone']);
        expect(checked).toStrictEqual([`${POST} bagaaierapostversionone`, `${IMAGE} bagaaierachartversionone`]);

        // A node that cannot be asked, and a service that cannot ask, give no image.
        const failing = app({ publicURL: 'https://node.example/memepool', previews: { ...previews, owner: async () => { throw new Error('no node'); } } });
        expect(tag((await request(failing).get(`/p/${ARTICLE}`)).text, 'og:image')).toBeUndefined();
        const { owner: _owner, ...unasking } = previews;
        expect(tag((await request(app({ publicURL: 'https://node.example/memepool', previews: unasking })).get(`/p/${ARTICLE}`)).text, 'og:image')).toBeUndefined();
    });

    it('is served at the address of its list of boosts, described as the publication is, with its files found from there', async () => {
        const answer = await request(app()).get(`/p/${ARTICLE}/boosts`);

        expect(answer.status).toBe(200);
        expect(answer.text).toContain('<title>Rights Do Not Dilute</title>');
        expect(tag(answer.text, 'og:description')).toBe('A fear of utilitarian arithmetic');
        expect(tag(answer.text, 'og:url')).toBe(`https://node.example/memepool/p/${ARTICLE}/boosts`);
        expect(answer.text).toContain('src="../../assets/index-abc.js"');
    });

    it('is served at the address of the list of what states a relation to it, described as the publication is', async () => {
        const answer = await request(app()).get(`/p/${ARTICLE}/related`);

        expect(answer.status).toBe(200);
        expect(answer.text).toContain('<title>Rights Do Not Dilute</title>');
        expect(tag(answer.text, 'og:url')).toBe(`https://node.example/memepool/p/${ARTICLE}/related`);
        expect(answer.text).toContain('src="../../assets/index-abc.js"');
    });

    it('is no page with a slash after its address, from which its files would not be found', async () => {
        for (const path of [`/p/${ARTICLE}/`, `/p/${ARTICLE}/boosts/`, `/p/${ARTICLE}/related/`, `/a/${ALICE}/`, `/a/${ALICE}/replies/`]) {
            const answer = await request(app()).get(path);

            expect([path, answer.status]).toStrictEqual([path, 404]);
        }
    });

    it('reads a text made to be slow to read no slower than any other', async () => {
        const started = Date.now();

        for (const hostile of ['!['.repeat(100_000), '['.repeat(200_000), '```'.repeat(60_000), `${'*'.repeat(100_000)}](`, '](did:cid:x?versionId='.repeat(8_000), `](v:b${'a'.repeat(300)}`.repeat(500)]) {
            bodies.bafybody = hostile;
            known[ARTICLE].memeplex = { ...known[ARTICLE].memeplex, subtitle: undefined };
            expect((await request(app()).get(`/p/${ARTICLE}`)).status).toBe(200);
        }
        expect(Date.now() - started).toBeLessThan(3000);
    });

    it('is the page the script shows the publication in, with its files found from there', async () => {
        const answer = await request(app()).get(`/p/${ARTICLE}`);

        expect(answer.text).toContain('<div id="root"></div>');
        expect(answer.text).toContain('src="../assets/index-abc.js"');
        expect(answer.text).toContain('href="../assets/index-abc.css"');
        expect(answer.text).not.toContain('"./assets');
    });

    it('names the author\'s avatar, small, for a publication with no image of its own, where the author names one', async () => {
        const avatars: string[] = [];
        const withAvatars = (has: boolean) => app({ publicURL: 'https://node.example/memepool', previews: { ...previews, avatar: async did => { avatars.push(did); return has; } } });
        const avatar = `https://node.example/memepool/api/v1/avatars/${encodeURIComponent(ALICE)}`;
        const posted = (await request(withAvatars(true)).get(`/p/${POST}`)).text;

        expect(tag(posted, 'og:image')).toBe(avatar);
        expect(tag(posted, 'twitter:card')).toBe('summary');
        expect(avatars).toStrictEqual([ALICE]);

        // An article with a title and no image is named the same way.
        known[ARTICLE].memeplex = { ...known[ARTICLE].memeplex, content: undefined, text: 'No image here.' };
        const titled = (await request(withAvatars(true)).get(`/p/${ARTICLE}`)).text;

        expect(tag(titled, 'og:image')).toBe(avatar);
        expect(tag(titled, 'twitter:card')).toBe('summary');

        // Where the author names none, or it cannot be read, there is no image.
        expect(tag((await request(withAvatars(false)).get(`/p/${POST}`)).text, 'og:image')).toBeUndefined();
        const failing = app({ publicURL: 'https://node.example/memepool', previews: { ...previews, avatar: async () => { throw new Error('no node'); } } });

        expect(tag((await request(failing).get(`/p/${POST}`)).text, 'og:image')).toBeUndefined();
    });

    it('names a publication\'s own image rather than its author\'s avatar', async () => {
        const answer = (await request(app({ publicURL: 'https://node.example/memepool', previews: { ...previews, avatar: async () => true } })).get(`/p/${ARTICLE}`)).text;

        expect(tag(answer, 'og:image')).toContain('/api/v1/images/');
        expect(tag(answer, 'twitter:card')).toBe('summary_large_image');
    });

    it('takes an article\'s line from its body where it has no subtitle, and a post\'s from its words', async () => {
        known[ARTICLE].memeplex = { ...known[ARTICLE].memeplex, subtitle: undefined };

        expect(tag((await request(app()).get(`/p/${ARTICLE}`)).text, 'og:description')).toBe('Heading The first line of the body, at length.');

        const posted = (await request(app()).get(`/p/${POST}`)).text;

        // A post has no title: it is named for who wrote it, by the name they give themselves.
        expect(tag(posted, 'og:title')).toBe('Alice A. on Memepool');
        expect(tag(posted, 'og:description')).toBe('Just words, and a link.');
        expect(tag(posted, 'og:image')).toBeUndefined();
        expect(tag(posted, 'twitter:card')).toBe('summary');

        names = {};
        expect(tag((await request(app()).get(`/p/${POST}`)).text, 'og:title')).toBe('A post on Memepool');
    });

    it('cuts a long line, and writes nothing of a stranger\'s as markup', async () => {
        known[POST].memeplex = { kind: 'post', author: ALICE, text: `"><script>alert(1)</script> & ${'word '.repeat(100)}` };
        names[ALICE] = '<b>Alice</b> "A"';

        const answer = (await request(app()).get(`/p/${POST}`)).text;
        const line = tag(answer, 'og:description')!;

        expect(answer).not.toContain('<script>alert');
        expect(answer).not.toContain('<b>Alice');
        expect(line.startsWith('&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt; &amp; word')).toBe(true);
        expect(line.endsWith('…')).toBe(true);
        expect(tag(answer, 'og:title')).toBe('&lt;b&gt;Alice&lt;/b&gt; &quot;A&quot; on Memepool');
        expect(answer).toContain('<title>&lt;b&gt;Alice&lt;/b&gt; &quot;A&quot; on Memepool</title>');
    });

    it('is the page as it is, saying nothing of itself, for what is not published or cannot be read', async () => {
        known['did:cid:bagaaierawithdrawn'] = { state: 'withdrawn' };
        known['did:cid:bagaaierapending'] = { state: 'pending', memeplex: { kind: 'post', author: ALICE, text: 'Not yet.' } };

        for (const did of ['did:cid:bagaaieranone', 'did:cid:bagaaierawithdrawn', 'did:cid:bagaaierapending']) {
            const answer = await request(app()).get(`/p/${did}`);

            expect([did, answer.status]).toStrictEqual([did, 200]);
            expect(answer.text).toContain('<title>Memepool</title>');
            expect(answer.text).toContain('src="../assets/index-abc.js"');
            expect(answer.text).not.toContain('og:title');
            expect(answer.text).not.toContain('Not yet.');
        }

        // An indexer that cannot be reached is no reason to serve no page.
        const failing = app({ publicURL: 'https://node.example/memepool', previews: { publication: async () => { throw new Error('no indexer'); } } });
        const unread = await request(failing).get(`/p/${POST}`);

        expect(unread.status).toBe(200);
        expect(unread.text).toContain('<title>Memepool</title>');

        // Nor is a service with no indexer to ask.
        expect((await request(app({})).get(`/p/${POST}`)).text).toContain('<title>Memepool</title>');
    });

    it('is the page as it is where what it would say is not known in time', async () => {
        const made = express();

        made.use(pageRoutes({
            pagesDir: dir, site: 'Memepool', isDid, wait: 50,
            previews: { ...previews, body: () => new Promise(() => undefined) },
        }));

        const started = Date.now();
        const answer = await request(made).get(`/p/${ARTICLE}`);

        expect(answer.status).toBe(200);
        expect(answer.text).toContain('<title>Memepool</title>');
        expect(answer.text).toContain('src="../assets/index-abc.js"');
        expect(Date.now() - started).toBeLessThan(2000);
    });

    it('describes the reply at the address of a thread opened at that reply, with its files three levels up', async () => {
        known[REPLY] = { state: 'published', memeplex: { kind: 'reply', author: ALICE, target: POST, text: 'What the reply says.' } };

        const answer = await request(app()).get(`/p/${POST}/r/${REPLY}`);

        expect(answer.status).toBe(200);
        expect(answer.text).toContain('<title>Alice A. on Memepool</title>');
        expect(tag(answer.text, 'og:description')).toBe('What the reply says.');
        expect(tag(answer.text, 'og:url')).toBe(`https://node.example/memepool/p/${POST}/r/${REPLY}`);
        expect(answer.text).toContain('src="../../../assets/index-abc.js"');
        expect(answer.text).toContain('href="../../../assets/index-abc.css"');
        expect(asked).toStrictEqual([REPLY]);
    });

    it('describes the publication at the address of a publication read as part of a collection, with its files three levels up', async () => {
        const BOOK = 'did:cid:bagaaierabook';
        const answer = await request(app()).get(`/p/${POST}/in/${BOOK}`);

        expect(answer.status).toBe(200);
        expect(tag(answer.text, 'og:url')).toBe(`https://node.example/memepool/p/${POST}/in/${BOOK}`);
        expect(answer.text).toContain('src="../../../assets/index-abc.js"');
        expect(asked).toStrictEqual([POST]);

        asked.length = 0;
        expect((await request(app()).get(`/p/${POST}/in/not-a-did`)).text).toContain('<title>Memepool</title>');
        expect(asked).toStrictEqual([]);
    });

    it('asks for nothing at the address of a thread where either DID has not the shape of one', async () => {
        for (const path of [`/p/not-a-did/r/${REPLY}`, `/p/${POST}/r/not-a-did`]) {
            const answer = await request(app()).get(path);

            expect([path, answer.status]).toStrictEqual([path, 200]);
            expect(answer.text).toContain('<title>Memepool</title>');
        }
        expect(asked).toStrictEqual([]);
        expect((await request(app()).get(`/p/${POST}/r/${REPLY}/`)).status).toBe(404);
    });

    it('asks the indexer for nothing that has not the shape of a DID', async () => {
        for (const did of ['not-a-did', 'did:cid:x/../../api/v1/me', 'did:cid:']) {
            const answer = await request(app()).get(`/p/${encodeURIComponent(did)}`);

            expect([did, answer.status]).toStrictEqual([did, 200]);
            expect(answer.text).toContain('<title>Memepool</title>');
        }
        expect(asked).toStrictEqual([]);
    });

    it('names no address of its own and no image where the service does not know its own address', async () => {
        const answer = (await request(app({ previews })).get(`/p/${ARTICLE}`)).text;

        expect(tag(answer, 'og:title')).toBe('Rights Do Not Dilute');
        expect(tag(answer, 'og:url')).toBeUndefined();
        expect(tag(answer, 'og:image')).toBeUndefined();
        expect(tag(answer, 'twitter:card')).toBe('summary');
    });
});

describe('the page at the address of an author', () => {
    it('names the author, with their avatar, for their posts and for their replies', async () => {
        const posts = (await request(app()).get(`/a/${ALICE}`)).text;

        expect(tag(posts, 'og:title')).toBe('Alice A. on Memepool');
        expect(tag(posts, 'og:type')).toBe('profile');
        expect(tag(posts, 'og:description')).toBe('What Alice A. has published on Memepool.');
        expect(tag(posts, 'og:image')).toBe(`https://node.example/memepool/api/v1/avatars/${encodeURIComponent(ALICE)}`);
        expect(tag(posts, 'og:url')).toBe(`https://node.example/memepool/a/${ALICE}`);
        // A face is shown small.
        expect(tag(posts, 'twitter:card')).toBe('summary');
        expect(posts).toContain('src="../assets/index-abc.js"');

        // An author's articles, papers, published feeds and collections have addresses as their replies do.
        for (const list of ['articles', 'papers', 'feeds', 'collections']) {
            const listed = (await request(app()).get(`/a/${ALICE}/${list}`)).text;

            expect([list, tag(listed, 'og:title')]).toStrictEqual([list, 'Alice A. on Memepool']);
            expect(tag(listed, 'og:url')).toBe(`https://node.example/memepool/a/${ALICE}/${list}`);
            expect(listed).toContain('src="../../assets/index-abc.js"');
        }
        // What is no list of an author's is no page.
        expect((await request(app()).get(`/a/${ALICE}/posts`)).status).toBe(404);
        expect((await request(app()).get(`/a/${ALICE}/anything`)).status).toBe(404);

        const replies = (await request(app()).get(`/a/${ALICE}/replies`)).text;

        expect(tag(replies, 'og:title')).toBe('Alice A. on Memepool');
        // Its files are two directories up from there.
        expect(replies).toContain('src="../../assets/index-abc.js"');
    });

    it('names an author who gives no name as an author', async () => {
        names = {};

        expect(tag((await request(app()).get(`/a/${ALICE}`)).text, 'og:title')).toBe('An author on Memepool');
    });

    it('gives a listed author\'s page and the pages under it no name and no avatar', async () => {
        const listing = app({ publicURL: 'https://node.example/memepool', previews, blocked: did => did === ALICE });

        for (const path of [`/a/${ALICE}`, `/a/${ALICE}/articles`, `/a/${ALICE}/papers`, `/a/${ALICE}/replies`, `/a/${ALICE}/feeds`, `/a/${ALICE}/collections`]) {
            const page = (await request(listing).get(path)).text;

            expect([path, tag(page, 'og:title'), tag(page, 'og:description')])
                .toStrictEqual([path, 'An author on Memepool', 'What this author has published on Memepool.']);
            expect([path, tag(page, 'og:image')]).toStrictEqual([path, undefined]);
            expect(page).not.toContain('Alice A.');
        }
    });
});

describe('the page at the landing address', () => {
    it('says what the site is, with its own address where the service knows it', async () => {
        const answer = await request(app()).get('/');

        expect(answer.status).toBe(200);
        expect(answer.headers['cache-control']).toBe('no-cache');
        expect(answer.text).toContain('<title>Memepool</title>');
        expect(tag(answer.text, 'og:title')).toBe('Memepool');
        expect(tag(answer.text, 'og:site_name')).toBe('Memepool');
        expect(tag(answer.text, 'og:type')).toBe('website');
        const line = 'Posts, articles and papers, each published under its author&#39;s own identity and anchored on a public blockchain.';
        expect(tag(answer.text, 'description')).toBe(line);
        expect(tag(answer.text, 'og:description')).toBe(line);
        expect(tag(answer.text, 'twitter:title')).toBe('Memepool');
        expect(tag(answer.text, 'twitter:description')).toBe(line);
        expect(tag(answer.text, 'twitter:card')).toBe('summary');
        expect(tag(answer.text, 'og:url')).toBe('https://node.example/memepool/');
        expect(tag(answer.text, 'og:image')).toBeUndefined();
        expect(answer.text).toContain('src="./assets/index-abc.js"');
        expect(answer.text).toContain('<div id="root"></div>');
        // It is not a publication's, and nothing is asked of the indexer for it.
        expect(asked).toStrictEqual([]);

        const unaddressed = (await request(app({ previews })).get('/')).text;

        expect(tag(unaddressed, 'og:type')).toBe('website');
        expect(tag(unaddressed, 'og:url')).toBeUndefined();
        // A service with no indexer to ask says the same of its landing address.
        expect(tag((await request(app({})).get('/')).text, 'og:title')).toBe('Memepool');
    });

    it('says the same at the addresses of its timeline\'s articles and papers', async () => {
        for (const list of ['articles', 'papers']) {
            const answer = await request(app({ publicURL: 'https://node.example/memepool', previews })).get(`/${list}`);

            expect(answer.status).toBe(200);
            expect(tag(answer.text, 'og:title')).toBe('Memepool');
            expect(tag(answer.text, 'og:type')).toBe('website');
            expect(tag(answer.text, 'og:url')).toBe(`https://node.example/memepool/${list}`);
            expect(answer.text).toContain('src="./assets/index-abc.js"');
            expect((await request(app()).get(`/${list}/`)).status).toBe(404);
        }
        expect((await request(app()).get('/posts')).status).toBe(404);
        expect(asked).toStrictEqual([]);
    });

    it('says it under a mount, with its files found from there', async () => {
        const mounted = express();

        mounted.use('/memepool', pageRoutes({ pagesDir: dir, site: 'Memepool', isDid, publicURL: 'https://node.example/memepool' }));

        const answer = await request(mounted).get('/memepool/');

        expect(answer.status).toBe(200);
        expect(tag(answer.text, 'og:type')).toBe('website');
        expect(tag(answer.text, 'og:url')).toBe('https://node.example/memepool/');
        expect(answer.text).toContain('src="./assets/index-abc.js"');
    });
});

describe('the page on getting a wallet', () => {
    it('says what it is, names the web wallet, and finds its files from where it is served', async () => {
        const answer = await request(app({ publicURL: 'https://node.example/memepool', previews, walletURL: 'https://wallet.example' })).get('/wallet');

        expect(answer.status).toBe(200);
        expect(answer.headers['content-type']).toContain('text/html');
        expect(answer.headers['cache-control']).toBe('no-cache');
        expect(answer.text).toContain('<title>Get an Archon wallet</title>');
        expect(tag(answer.text, 'og:title')).toBe('Get an Archon wallet');
        expect(tag(answer.text, 'description')).toBe('The kinds of Archon wallet and where to get each.');
        expect(tag(answer.text, 'og:description')).toBe('The kinds of Archon wallet and where to get each.');
        expect(tag(answer.text, 'og:url')).toBe('https://node.example/memepool/wallet');
        expect(tag(answer.text, 'memepool:wallet')).toBe('https://wallet.example');
        expect(answer.text).toContain('src="./assets/index-abc.js"');
        expect(answer.text).toContain('href="./assets/index-abc.css"');
        // Nothing is asked of the indexer for it.
        expect(asked).toStrictEqual([]);
        // What is under it is no page.
        expect((await request(app()).get('/wallet/')).status).toBe(404);
        expect((await request(app()).get('/wallet/more')).status).toBe(404);
    });

    it('says it under a mount, with its files found from there', async () => {
        const mounted = express();

        mounted.use('/memepool', pageRoutes({ pagesDir: dir, site: 'Memepool', isDid, walletURL: 'https://wallet.example' }));

        const answer = await request(mounted).get('/memepool/wallet');

        expect(answer.status).toBe(200);
        expect(answer.text).toContain('<title>Get an Archon wallet</title>');
        expect(tag(answer.text, 'memepool:wallet')).toBe('https://wallet.example');
        expect(answer.text).toContain('src="./assets/index-abc.js"');
        expect(answer.text).toContain('href="./assets/index-abc.css"');
    });
});

describe('the notifications page', () => {
    it('is served with its title and description, and nothing under it is a page', async () => {
        const answer = await request(app({ publicURL: 'https://node.example/memepool', previews })).get('/notifications');

        expect(answer.status).toBe(200);
        expect(answer.headers['content-type']).toContain('text/html');
        expect(answer.text).toContain('<title>Notifications</title>');
        expect(tag(answer.text, 'og:title')).toBe('Notifications');
        expect(tag(answer.text, 'description')).toBe('Replies, reactions and coauthor requests on what you published.');
        expect(tag(answer.text, 'og:description')).toBe('Replies, reactions and coauthor requests on what you published.');
        expect(tag(answer.text, 'og:url')).toBe('https://node.example/memepool/notifications');
        expect(answer.text).toContain('src="./assets/index-abc.js"');
        expect(asked).toStrictEqual([]);
        expect((await request(app()).get('/notifications/')).status).toBe(404);
        expect((await request(app()).get('/notifications/more')).status).toBe(404);
    });

    it('is served under a mount, with its files found from there', async () => {
        const mounted = express();

        mounted.use('/memepool', pageRoutes({ pagesDir: dir, site: 'Memepool', isDid }));

        const answer = await request(mounted).get('/memepool/notifications');

        expect(answer.status).toBe(200);
        expect(answer.text).toContain('<title>Notifications</title>');
        expect(answer.text).toContain('src="./assets/index-abc.js"');
        expect(answer.text).toContain('href="./assets/index-abc.css"');
    });
});

describe('the settings page', () => {
    it('is served with a title and description that say nothing about the user, and nothing under it is a page', async () => {
        const answer = await request(app({ publicURL: 'https://node.example/memepool', previews })).get('/settings');

        expect(answer.status).toBe(200);
        expect(answer.headers['content-type']).toContain('text/html');
        expect(answer.text).toContain('<title>Settings</title>');
        expect(tag(answer.text, 'og:title')).toBe('Settings');
        expect(tag(answer.text, 'description')).toBe('Your identity, grant, feeds and reading preferences on this site.');
        expect(tag(answer.text, 'og:url')).toBe('https://node.example/memepool/settings');
        expect(answer.text).toContain('src="./assets/index-abc.js"');
        expect(asked).toStrictEqual([]);
        expect((await request(app()).get('/settings/')).status).toBe(404);
        expect((await request(app()).get('/settings/more')).status).toBe(404);
    });
});

describe('the admin page', () => {
    it('is served with a generic title and description, and nothing under it is a page', async () => {
        const answer = await request(app({ publicURL: 'https://node.example/memepool', previews })).get('/admin');

        expect(answer.status).toBe(200);
        expect(answer.text).toContain('<title>Admin</title>');
        expect(tag(answer.text, 'description')).toBe('Status, block list, settings, use and sessions of this site, for its admins.');
        expect(tag(answer.text, 'og:url')).toBe('https://node.example/memepool/admin');
        expect(answer.text).toContain('src="./assets/index-abc.js"');
        expect(asked).toStrictEqual([]);
        expect((await request(app()).get('/admin/')).status).toBe(404);
        expect((await request(app()).get('/admin/more')).status).toBe(404);
    });
});

describe('the page of a user\'s feed', () => {
    it('is served with a title and description that say nothing about the feed, and nothing under it is a page', async () => {
        const answer = await request(app({ publicURL: 'https://node.example/memepool', previews })).get('/feeds/did:cid:bagaaierafeed');

        expect(answer.status).toBe(200);
        expect(answer.headers['content-type']).toContain('text/html');
        expect(answer.text).toContain('<title>Feed</title>');
        expect(tag(answer.text, 'og:title')).toBe('Feed');
        expect(tag(answer.text, 'description')).toBe('Who a feed follows, whose labels it uses, and which labels hide a post.');
        expect(tag(answer.text, 'og:url')).toBe('https://node.example/memepool/feeds/did:cid:bagaaierafeed');
        expect(answer.text).toContain('src="../assets/index-abc.js"');
        expect(answer.text).toContain('href="../assets/index-abc.css"');
        // A feed is private: nothing is read to describe it.
        expect(asked).toStrictEqual([]);
        expect((await request(app()).get('/feeds/did:cid:bagaaierafeed/')).status).toBe(404);
        expect((await request(app()).get('/feeds/did:cid:bagaaierafeed/more')).status).toBe(404);
        expect((await request(app()).get('/feeds')).status).toBe(404);
    });
});

describe('the search page and the page of a tag', () => {
    it('are served with a plain description that says nothing of what was searched for or of the tag', async () => {
        const search = await request(app()).get('/search').query({ q: '<script>"alert"</script>' });

        expect(search.status).toBe(200);
        expect(search.text).toContain('<title>Search Memepool</title>');
        expect(tag(search.text, 'description')).toBe('Search the posts, articles and papers published here, and the authors who wrote them.');
        expect(tag(search.text, 'og:url')).toBe('https://node.example/memepool/search');
        expect(search.text).not.toContain('alert');
        expect(search.text).toContain('src="./assets/index-abc.js"');

        const tagged = await request(app()).get('/t/%3Cb%3E%22archon%22');

        expect(tagged.status).toBe(200);
        expect(tagged.text).toContain('<title>Tagged on Memepool</title>');
        expect(tag(tagged.text, 'description')).toBe('Posts, articles and papers with a tag, from their authors or from labellers the reader trusts.');
        expect(tag(tagged.text, 'og:title')).toBe('Tagged on Memepool');
        expect(tagged.text).not.toMatch(/<b>|"archon"/);
        expect(tagged.text).toContain('src="../assets/index-abc.js"');
        expect(tagged.text).toContain('href="../assets/index-abc.css"');
        // Nothing is read to describe them.
        expect(asked).toStrictEqual([]);
        expect((await request(app()).get('/search/')).status).toBe(404);
        expect((await request(app()).get('/t/archon/more')).status).toBe(404);
        expect((await request(app()).get('/t')).status).toBe(404);
    });
});

describe('the page at the address of a published feed', () => {
    it('names the feed\'s title and its author, with its files found from there', async () => {
        const answer = await request(app()).get(`/f/${FEED}`);

        expect(answer.status).toBe(200);
        expect(answer.text).toContain('<title>Bitcoin researchers on Memepool</title>');
        expect(tag(answer.text, 'og:title')).toBe('Bitcoin researchers on Memepool');
        expect(tag(answer.text, 'og:description')).toBe('A feed by Alice A. on Memepool: who it follows, who it blocks, and whose labels it uses.');
        expect(tag(answer.text, 'og:type')).toBe('website');
        expect(tag(answer.text, 'og:url')).toBe(`https://node.example/memepool/f/${FEED}`);
        expect(answer.text).toContain('src="../assets/index-abc.js"');
        // Its document is not read to describe it.
        expect(asked).toStrictEqual([FEED]);
        expect((await request(app()).get(`/f/${FEED}/`)).status).toBe(404);
        expect((await request(app()).get(`/f/${FEED}/more`)).status).toBe(404);
    });

    it('describes its articles and papers as it describes the feed, with its files two levels up', async () => {
        for (const list of ['articles', 'papers']) {
            const answer = await request(app()).get(`/f/${FEED}/${list}`);

            expect(answer.status).toBe(200);
            expect(tag(answer.text, 'og:title')).toBe('Bitcoin researchers on Memepool');
            expect(tag(answer.text, 'og:url')).toBe(`https://node.example/memepool/f/${FEED}/${list}`);
            expect(answer.text).toContain('src="../../assets/index-abc.js"');
            expect((await request(app()).get(`/f/${FEED}/${list}/`)).status).toBe(404);
        }
        expect((await request(app()).get(`/f/${FEED}/posts`)).status).toBe(404);
    });

    it('says nothing of itself for what is not a published feed, or a feed the site blocks or whose author it blocks', async () => {
        for (const [did, blocked] of [[POST, ''], ['did:cid:bagaaieranothing', ''], [FEED, FEED], [FEED, ALICE]]) {
            const page = (await request(app({ publicURL: 'https://node.example/memepool', previews, blocked: each => each === blocked })).get(`/f/${did}`)).text;

            expect([did, blocked, page]).toStrictEqual([did, blocked, expect.stringContaining('<title>Memepool</title>')]);
            expect(page).not.toContain('Alice A.');
        }
    });
});

describe('the web wallet a page names', () => {
    const WALLET = 'https://wallet.example/open?from=memepool&say="hi"';

    it('is in the head of the landing page, a publication\'s page and an author\'s page, written as no markup', async () => {
        const named = app({ publicURL: 'https://node.example/memepool', previews, walletURL: WALLET });

        for (const path of ['/', '/wallet', `/p/${ARTICLE}`, '/p/did:cid:nothing', `/a/${ALICE}`, `/a/${ALICE}/replies`]) {
            const page = (await request(named).get(path)).text;

            expect([path, tag(page, 'memepool:wallet')]).toStrictEqual([path, 'https://wallet.example/open?from=memepool&amp;say=&quot;hi&quot;']);
            expect([path, page.split('memepool:wallet').length]).toStrictEqual([path, 2]);
        }
    });

    it('is not in any page where the site names none', async () => {
        for (const path of ['/', `/p/${ARTICLE}`, `/a/${ALICE}`]) {
            expect([path, (await request(app()).get(path)).text.includes('memepool:wallet')]).toStrictEqual([path, false]);
        }
    });
});

describe('the authors a site features', () => {
    it('are in the head of the landing page and a publication\'s page, written as no markup', async () => {
        const named = app({ publicURL: 'https://node.example/memepool', previews, featured: [ALICE, 'did:cid:"bob"<'] });

        for (const path of ['/', `/p/${ARTICLE}`, '/p/did:cid:nothing', `/a/${ALICE}`]) {
            const page = (await request(named).get(path)).text;

            expect([path, tag(page, 'memepool:featured')]).toStrictEqual([path, `${ALICE},did:cid:&quot;bob&quot;&lt;`]);
            expect([path, page.split('memepool:featured').length]).toStrictEqual([path, 2]);
        }
    });

    it('are not in any page where the site features none', async () => {
        for (const featured of [undefined, []]) {
            const page = app({ publicURL: 'https://node.example/memepool', previews, featured });

            for (const path of ['/', `/p/${ARTICLE}`, `/a/${ALICE}`]) {
                expect([path, (await request(page).get(path)).text.includes('memepool:featured')]).toStrictEqual([path, false]);
            }
        }
    });
});

describe('the labellers a site names', () => {
    it('are in the head of every page, written as no markup', async () => {
        const named = app({ publicURL: 'https://node.example/memepool', previews, labellers: [ALICE, 'did:cid:"bob"<'] });

        for (const path of ['/', `/p/${ARTICLE}`, '/p/did:cid:nothing', `/a/${ALICE}`, '/wallet']) {
            const page = (await request(named).get(path)).text;

            expect([path, tag(page, 'memepool:labellers')]).toStrictEqual([path, `${ALICE},did:cid:&quot;bob&quot;&lt;`]);
            expect([path, page.split('memepool:labellers').length]).toStrictEqual([path, 2]);
        }
    });

    it('are not in any page where the site names none', async () => {
        for (const labellers of [undefined, []]) {
            const page = app({ publicURL: 'https://node.example/memepool', previews, labellers });

            for (const path of ['/', `/p/${ARTICLE}`, `/a/${ALICE}`]) {
                expect([path, (await request(page).get(path)).text.includes('memepool:labellers')]).toStrictEqual([path, false]);
            }
        }
    });
});

describe('the feed a site names', () => {
    it('is in the head of every page, written as no markup', async () => {
        const named = app({ publicURL: 'https://node.example/memepool', previews, feed: 'did:cid:"site"<' });

        for (const path of ['/', `/p/${ARTICLE}`, '/p/did:cid:nothing', `/a/${ALICE}`, `/f/${FEED}`, '/wallet']) {
            const page = (await request(named).get(path)).text;

            expect([path, tag(page, 'memepool:feed')]).toStrictEqual([path, 'did:cid:&quot;site&quot;&lt;']);
            expect([path, page.split('memepool:feed"').length]).toStrictEqual([path, 2]);
        }
    });

    it('is not in any page where the site names none', async () => {
        for (const feed of [undefined, '']) {
            const page = app({ publicURL: 'https://node.example/memepool', previews, feed });

            for (const path of ['/', `/p/${ARTICLE}`, `/a/${ALICE}`]) {
                expect([path, (await request(page).get(path)).text.includes('memepool:feed"')]).toStrictEqual([path, false]);
            }
        }
    });

    it('is written beside the featured authors and the labellers the site names', async () => {
        const page = (await request(app({ publicURL: 'https://node.example/memepool', previews, featured: [ALICE], labellers: [ALICE], feed: FEED })).get('/')).text;

        expect([tag(page, 'memepool:featured'), tag(page, 'memepool:labellers'), tag(page, 'memepool:feed')]).toStrictEqual([ALICE, ALICE, FEED]);
    });
});

describe('what a line about a text says', () => {
    it('is its words, without its marks', () => {
        expect(wordsOf('# A *heading*\n\n> quoted, with `code` and ~~struck~~\n\n- an item\n1. another')).toBe('A heading quoted, with code and struck an item another');
        expect(wordsOf('See [this](https://example.org) and ![an image](did:cid:x?versionId=y).')).toBe('See this and .');
        expect(wordsOf('before\n```js\nlet a = 1;\n```\nafter\u0007\ttabbed')).toBe('before after tabbed');
        expect(wordsOf('')).toBe('');
    });

    it('finds what a text embeds, in its order: each a DID at a version', () => {
        expect(embedsIn(`![one](${IMAGE}?versionId=bafyone) and ![two](${POST}?versionId=bafytwo)`)).toStrictEqual([
            { did: IMAGE, version: 'bafyone' }, { did: POST, version: 'bafytwo' },
        ]);
        expect(embedsIn('![remote](https://example.org/a.png)')).toStrictEqual([]);
        expect(embedsIn(`![no version](${IMAGE})`)).toStrictEqual([]);
        // A link is no embed, nor is what follows the end of other words.
        expect(embedsIn(`[a link](${IMAGE}?versionId=bafyone)`)).toStrictEqual([]);
        expect(embedsIn(`![words] then [a link](${IMAGE}?versionId=bafyone)`)).toStrictEqual([]);
        expect(embedsIn(`\`\`\`\n![in code](${IMAGE}?versionId=bafycode)\n\`\`\`\n![after](${IMAGE}?versionId=bafyafter)`)).toStrictEqual([{ did: IMAGE, version: 'bafyafter' }]);
        // A fence may hold backticks, or be of tildes, and what is in it is still code.
        expect(embedsIn(`\`\`\`\nconst a = \`x\`;\n![in code](${IMAGE}?versionId=bafycode)\n\`\`\`\n![after](${IMAGE}?versionId=bafyafter)`)).toStrictEqual([{ did: IMAGE, version: 'bafyafter' }]);
        expect(embedsIn(`~~~\n![in code](${IMAGE}?versionId=bafycode)\n\`\`\`\n~~~\n![after](${IMAGE}?versionId=bafyafter)`)).toStrictEqual([{ did: IMAGE, version: 'bafyafter' }]);
        // A longer fence holds a shorter one, which does not close it; nor does a line that goes on.
        expect(embedsIn(`\`\`\`\`\n\`\`\`\n![in code](${IMAGE}?versionId=bafycode)\n\`\`\`\n![still code](${IMAGE}?versionId=bafystill)\n\`\`\`\`\n![after](${IMAGE}?versionId=bafyafter)`)).toStrictEqual([{ did: IMAGE, version: 'bafyafter' }]);
        expect(embedsIn(`\`\`\`js\n\`\`\` not the end\n![in code](${IMAGE}?versionId=bafycode)\n\`\`\`\n![after](${IMAGE}?versionId=bafyafter)`)).toStrictEqual([{ did: IMAGE, version: 'bafyafter' }]);
        // One that is never closed is code to the end.
        expect(embedsIn(`\`\`\`\n![in code](${IMAGE}?versionId=bafycode)`)).toStrictEqual([]);
        // No more than a few are taken, however many there are.
        expect(embedsIn(`![x](${IMAGE}?versionId=v) `.repeat(50))).toHaveLength(5);
    });

    it('finds what a text embeds by a version ID alone, beside what it embeds in full', () => {
        expect(embedsIn(`![one](v:bagaaierachartversionone) and ![two](${POST}?versionId=bafytwo) and ![three]( v:bagaaierapostversionone )`)).toStrictEqual([
            { version: 'bagaaierachartversionone' }, { did: POST, version: 'bafytwo' }, { version: 'bagaaierapostversionone' },
        ]);
        // What follows `v:` is a version ID and nothing more.
        for (const not of ['v:', 'v:bafyv1', 'v:BAGAAIERACHARTVERSIONONE', 'v:bagaaierachartversionone?x=1', 'v: bagaaierachartversionone', `v:${POST}`, 'V:bagaaierachartversionone']) {
            expect([not, embedsIn(`![x](${not})`)]).toStrictEqual([not, []]);
        }
        expect(embedsIn('[a link](v:bagaaierachartversionone)')).toStrictEqual([]);
        expect(embedsIn('```\n![in code](v:bagaaierachartversionone)\n```')).toStrictEqual([]);
        expect(embedsIn('![x](v:bagaaierachartversionone) '.repeat(50))).toHaveLength(5);
    });

    it('is written into a head with nothing of it as markup', () => {
        const head = headOf({ title: 'A & B', line: '"quoted" <tag>', kind: 'article' }, 'Memepool');

        expect(head).toContain('<title>A &amp; B</title>');
        expect(head).toContain('content="&quot;quoted&quot; &lt;tag&gt;"');
    });
});

// The pages are served with a Content-Security-Policy that allows only what
// they load: their own files on this origin, and the inline theme script by
// its hash.
describe('the policy of the pages', () => {
    const THEME = `
        try { document.documentElement.dataset.theme = localStorage.getItem('memepool.theme'); }
        catch (error) {}
    `;
    const hash = (code: string) => `'sha256-${createHash('sha256').update(code, 'utf8').digest('base64')}'`;
    const directives = (policy: string) => new Map(policy.split(';').map(each => {
        const [name, ...values] = each.trim().split(/\s+/);

        return [name, values.join(' ')];
    }));

    it('is sent with every page, at every address', async () => {
        for (const address of ['/', '/index.html', '/wallet', '/search', `/p/${POST}`, `/a/${ALICE}`, `/f/${FEED}`, `/t/news`]) {
            const policy = (await request(app()).get(address)).headers['content-security-policy'];

            expect([address, policy]).toStrictEqual([address, pagePolicy(BUILT)]);
        }
    });

    it('allows the pages\' own files and their origin, and nothing else', () => {
        expect(Object.fromEntries(directives(pagePolicy(BUILT)))).toStrictEqual({
            'default-src': "'none'",
            'script-src': "'self' 'wasm-unsafe-eval'",
            'style-src': "'self'",
            'style-src-attr': "'unsafe-inline'",
            'font-src': "'self' data:",
            'img-src': "'self'",
            'media-src': "'self'",
            'connect-src': "'self'",
            'worker-src': "'self'",
            'frame-ancestors': "'none'",
            'form-action': "'self'",
            'base-uri': "'none'",
            'object-src': "'none'",
        });
    });

    it('allows a script written in the page by its hash, and no script written in a stranger\'s text', async () => {
        writeFileSync(join(dir, 'index.html'), BUILT.replace('</title>', `</title>\n    <script>${THEME}</script>`));
        known[POST] = { state: 'published', memeplex: { kind: 'post', author: ALICE, text: '<script>alert(1)</script>' } };

        const page = await request(app()).get(`/p/${POST}`);
        const scripts = directives(page.headers['content-security-policy']).get('script-src');

        expect(scripts).toBe(`'self' 'wasm-unsafe-eval' ${hash(THEME)}`);
        expect(scripts).not.toContain(hash('alert(1)'));
        expect(page.text).not.toContain('<script>alert(1)</script>');
    });
});

// The cases the pages run too (`apps/memepool/src/test/title.test.tsx`), so
// that a page reached by a click in the pages and the same page loaded by its
// address have one title.
interface TitleCases {
    site: string;
    publications: Record<string, Shown>;
    names: Record<string, string>;
    blocked: string[];
    cases: { path: string; title: string }[];
}

const titles: TitleCases = JSON.parse(readFileSync(new URL('../fixtures/memepool-titles.json', import.meta.url), 'utf8'));

describe('the title of the page at an address', () => {
    const listed = (did: string) => titles.blocked.includes(did);
    // The indexer gives nothing of a listed object or of an object by a listed author.
    const fixed: Previews = {
        publication: async did => {
            const shown = titles.publications[did];

            return shown && !listed(did) && !listed(String(shown.memeplex?.author)) ? shown : undefined;
        },
        name: async did => titles.names[did],
    };

    it.each(titles.cases)('is the same as the pages give the tab at $path', async ({ path, title }) => {
        const page = (await request(app({ publicURL: 'https://node.example/memepool', previews: fixed, blocked: listed })).get(`/${path}`)).text;

        expect(titles.site).toBe('Memepool');
        expect(page).toContain(`<title>${title.replace(/[&<>"']/g, found => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[found] as string))}</title>`);
    });

    it('keeps the marks of a title as written, escaped for HTML, and still takes the marks out of a line from the text', async () => {
        names[ALICE] = 'art_x <b>&"machina"\'s</b>';
        known[ARTICLE] = { state: 'published', memeplex: { kind: 'post', author: ALICE, title: 'Under_scores, *stars* & ~tildes~ <i>', subtitle: 'a_b *c* ~d~', content: { cid: 'bafybody', type: 'text/markdown', bytes: 100 } } };

        const article = (await request(app()).get(`/p/${ARTICLE}`)).text;

        expect(article).toContain('<title>Under_scores, *stars* &amp; ~tildes~ &lt;i&gt;</title>');
        expect(tag(article, 'og:title')).toBe('Under_scores, *stars* &amp; ~tildes~ &lt;i&gt;');
        expect(tag(article, 'twitter:title')).toBe('Under_scores, *stars* &amp; ~tildes~ &lt;i&gt;');
        // A subtitle is plain text too.
        expect(tag(article, 'og:description')).toBe('a_b *c* ~d~');

        const untitled = (await request(app()).get(`/p/${POST}`)).text;

        expect(untitled).toContain('<title>art_x &lt;b&gt;&amp;&quot;machina&quot;&#39;s&lt;/b&gt; on Memepool</title>');
        // The line about an untitled post is its text, without its Markdown.
        expect(tag(untitled, 'og:description')).toBe('Just words, and a link.');

        const author = (await request(app()).get(`/a/${ALICE}`)).text;

        expect(tag(author, 'og:title')).toBe('art_x &lt;b&gt;&amp;&quot;machina&quot;&#39;s&lt;/b&gt; on Memepool');
        expect(tag(author, 'description')).toBe('What art_x &lt;b&gt;&amp;&quot;machina&quot;&#39;s&lt;/b&gt; has published on Memepool.');

        known[FEED] = { state: 'published', memeplex: { kind: 'feed', author: ALICE, title: 'Bitcoin_researchers *etc*', content: { cid: 'bafylists', type: 'application/json', bytes: 100 } } };
        expect(tag((await request(app()).get(`/f/${FEED}`)).text, 'twitter:title')).toBe('Bitcoin_researchers *etc* on Memepool');
    });

    it('makes what cannot be printed, and every run of space, one space', () => {
        expect(plainOf('  A\ttitle\n  with   space\u0007_ ')).toBe('A title with space _');
        expect(plainOf('')).toBe('');
    });
});
