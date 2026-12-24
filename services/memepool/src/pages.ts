import { createHash } from 'crypto';
import { readFile } from 'fs/promises';
import { join } from 'path';
import express from 'express';
import type { Request, Response } from 'express';

// The pages at the address of one publication, one published feed or one author.
//
// A link given to someone is read first by whatever shows it: a chat, a feed,
// a search engine. Those ask for the address and read what the page says of
// itself in its head, and run none of its script. So the page at the address
// of a publication says there what the publication is: its title, a line of
// it, and an image where it has one.
//
// It is the same page as any other, and the script in it shows the
// publication to a person as it would have. The landing address, which names
// nothing, says in its head what the site is, and the page on getting a
// wallet what it is.

// What is known of a publication, which is what an indexer says of it.
export interface Shown {
    state: string;
    memeplex?: Record<string, unknown>;
}

export interface Previews {
    // An object's publication, or nothing where it has none.
    publication(did: string): Promise<Shown | undefined>;
    // The body of an article, by the CID its entry gives.
    body?(cid: string): Promise<string | undefined>;
    // The name an identity gives itself, which is a claim.
    name?(did: string): Promise<string | undefined>;
    // Whether what a text embeds is an image the service serves. A text
    // embeds a publication the same way, which is shown as a card and is no
    // image. Without it, a page names no image a text embeds.
    image?(did: string, version: string): Promise<boolean>;
    // The DID a version belongs to, for an embed that names the version
    // alone. Nothing where the node has no such version. Without it, a page
    // names no image that a text embeds in that form.
    owner?(version: string): Promise<string | undefined>;
    // Whether an identity names an avatar the service serves. Without it, a
    // page about a publication with no image names none.
    avatar?(did: string): Promise<boolean>;
}

export interface PageOptions {
    pagesDir: string;
    // What the service is called, which is the name of the site.
    site: string;
    // The address users reach the service at. Without it a page names no
    // address of its own and no image, which have to be whole addresses.
    publicURL?: string;
    // The web wallet the site sends its users to. Every page names it in its
    // head, where the pages read it. Without it they name no wallet.
    walletURL?: string;
    // The authors whose posts the landing page shows. Every page names them
    // in its head, where the pages read them. Without them it shows none.
    featured?: string[];
    // The site's default labellers. Every page names them in its head, where
    // the pages read them. Without them the pages apply only the user's own.
    labellers?: string[];
    // The site's default feed, a published feed's DID. Every page names it in
    // its head, where the pages read it.
    feed?: string;
    previews?: Previews;
    isDid: (did: string) => boolean;
    // Whether a DID is on one of the site's block lists. A listed author's
    // page head gives no name and no avatar.
    blocked?: (did: string) => boolean;
    // Milliseconds a page waits to know what to say of itself. What it says
    // is for whatever shows a link; a person who opens one is not kept from
    // the page by it.
    wait?: number;
}

const TITLE = 90;
const LINE = 200;
// How much of a text is read for a line about it, and for the images it
// embeds. It is a stranger's text, read for every asking, so no more of it is
// gone over than those need.
const READ = 4000;
const EMBEDS = 5;

const escape = (text: string): string => text.replace(/[&<>"']/g, found => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;',
}[found] as string));

// A text cut to a number of characters, at a space where there is one near.
function short(text: string, most: number): string {
    const letters = Array.from(text);

    if (letters.length <= most) {
        return text;
    }

    const cut = letters.slice(0, most - 1).join('');
    const space = cut.lastIndexOf(' ');

    return `${(space > most * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

// A title, subtitle, summary or name as written: plain text, of which only
// what cannot be printed, with every run of space, becomes one space. Nothing
// in it is read as Markdown, so its `_`, `*` and `~` stay. The pages give the
// browser tab the same title (`apps/memepool/src/title.ts`).
export function plainOf(value: string): string {
    return value.slice(0, READ).replace(/[\p{Cc}\s]+/gu, ' ').trim();
}

// The words of a Markdown text, without its marks: what a line about it says.
export function wordsOf(markdown: string): string {
    return markdown
        .slice(0, READ)
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\$\$[\s\S]*?\$\$/g, ' ')
        .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
        .replace(/[*_`~]/g, '')
        // Whatever cannot be printed, with every run of space, is one space.
        .replace(/[\p{Cc}\s]+/gu, ' ')
        .trim();
}

// What a text embeds, in the order it does: each a DID at a version, which is
// an image, a file or a publication, or a version alone, whose DID the node
// knows. Only an image asset gives a page its image.
// Code is not read, since what is written in it is shown as it is written and
// embeds nothing.
//
// The text is gone over once. An embed ends in `](<DID>?versionId=<version>)`
// or `](v:<version>)`, which is looked for, and is one where a `![` opens the
// words before it.
export function embedsIn(markdown: string, most = EMBEDS): { did?: string; version: string }[] {
    // A fence opens on a line of three or more backticks or tildes, and is
    // closed by a line of as many of the same or more, with nothing after
    // them. A shorter run inside it is part of the code.
    let fence = '';
    const text = markdown.split('\n').filter(line => {
        const [, marks = '', after = ''] = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line) ?? [];

        if (!fence && marks) {
            fence = marks;
            return false;
        }
        if (fence && marks[0] === fence[0] && marks.length >= fence.length && !after.trim()) {
            fence = '';
            return false;
        }

        return !fence;
    }).join('\n');
    const ends = /\]\(\s*(?:(did:[a-z0-9]+:[A-Za-z0-9._%-]{1,200})\?versionId=([A-Za-z0-9]{1,200})|v:(b[a-z2-7]{20,200}))\s*\)/g;
    const found: { did?: string; version: string }[] = [];
    let from = 0;

    for (let end = ends.exec(text); end && found.length < most; end = ends.exec(text)) {
        const words = text.slice(from, end.index);
        const opens = words.lastIndexOf('![');

        if (opens !== -1 && !words.slice(opens + 2).includes(']')) {
            found.push(end[3] !== undefined ? { version: end[3] } : { did: end[1], version: end[2] });
        }
        from = end.index + end[0].length;
    }

    return found;
}

interface Described {
    title: string;
    line: string;
    kind: 'article' | 'profile' | 'website';
    // The image's path under the service's API.
    image?: string;
    // Whether the image is a face, which a card shows small.
    face?: boolean;
}

// What the landing address says of the site.
const LANDING = 'Posts, articles and papers, each published under its author\'s own identity and anchored on a public blockchain.';
// What the page on getting a wallet says of itself.
const WALLET = 'The kinds of Archon wallet and where to get each.';
const NOTIFICATIONS = 'Replies, reactions and coauthor requests on what you published.';
// What the page of saved publications says of itself, which is nothing of
// what the user saved.
const SAVED = 'Publications you saved to read later. Only you can see them.';
// What the settings page says of itself, which is nothing about the user.
const SETTINGS = 'Your identity, grant, feeds and reading preferences on this site.';
// What the admin page says of itself. Who the admins are is not public.
const ADMIN = 'Status, block list, settings, use and sessions of this site, for its admins.';
// What the page of one of a user's feeds says of itself. A feed is private, so
// the head says nothing about which feed it is.
const FEED = 'Who a feed follows, whose labels it uses, and which labels hide a post.';
// What the search page and the page of a tag say of themselves. Neither says
// what was searched for or which tag it is.
const SEARCH = 'Search the posts, articles and papers published here, and the authors who wrote them.';
const TAGGED = 'Posts, articles and papers with a tag, from their authors or from labellers the reader trusts.';

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

async function publicationAt(did: string, site: string, previews: Previews): Promise<Described | undefined> {
    const shown = await previews.publication(did);
    const object = shown?.memeplex;

    if (shown?.state !== 'published' || !object) {
        return undefined;
    }

    // A collection's content is the JSON document of its entries, which is no text to describe it by.
    const collection = object.kind === 'collection';
    const cid = collection ? '' : text((object.content as { cid?: unknown } | undefined)?.cid);
    const body = cid && previews.body ? await previews.body(cid).catch(() => undefined) ?? '' : '';
    const written = text(object.text) || body;
    const words = wordsOf(written);
    let image: string | undefined;

    // The first of what it embeds that is an image asset, and not a file asset or a publication.
    for (const embed of previews.image ? embedsIn(written) : []) {
        const did = embed.did ?? await previews.owner?.(embed.version).catch(() => undefined);

        if (did !== undefined && await previews.image!(did, embed.version).catch(() => false)) {
            image = `/api/v1/images/${encodeURIComponent(did)}?versionId=${embed.version}`;
            break;
        }
    }
    const title = plainOf(text(object.title));
    const author = text(object.author);
    // With no image of its own, its author's avatar, where they name one.
    const face = !image && author && previews.avatar && await previews.avatar(author).catch(() => false)
        ? { image: `/api/v1/avatars/${encodeURIComponent(author)}`, face: true }
        : { image };

    if (title) {
        return {
            title: short(title, TITLE),
            line: short(plainOf(text(object.subtitle)) || plainOf(text(object.summary)) || words || (collection ? `A collection on ${site}.` : ''), LINE),
            kind: 'article',
            ...face,
        };
    }

    const name = plainOf(await previews.name?.(author).catch(() => undefined) ?? '');

    return {
        title: `${name ? short(name, 60) : 'A post'} on ${site}`,
        line: short(words, LINE),
        kind: 'article',
        ...face,
    };
}

// What the address of a published feed says of it: its title and its author.
async function feedAt(did: string, site: string, previews: Previews, blocked: (did: string) => boolean): Promise<Described | undefined> {
    const shown = await previews.publication(did);
    const object = shown?.memeplex;
    const author = text(object?.author);

    if (shown?.state !== 'published' || object?.kind !== 'feed' || blocked(did) || !author || blocked(author)) {
        return undefined;
    }

    const title = plainOf(text(object.title));
    const name = plainOf(await previews.name?.(author).catch(() => undefined) ?? '');

    return {
        title: `${title ? short(title, TITLE) : 'A feed'} on ${site}`,
        line: `A feed by ${name ? short(name, 60) : 'an author'} on ${site}: who it follows, who it blocks, and whose labels it uses.`,
        kind: 'website',
    };
}

async function authorAt(did: string, site: string, previews: Previews, blocked: boolean): Promise<Described> {
    // A listed author's page is written as for an author whose name cannot be read.
    const name = blocked ? '' : plainOf(await previews.name?.(did).catch(() => undefined) ?? '');

    return {
        title: `${name ? short(name, 60) : 'An author'} on ${site}`,
        line: `What ${name ? short(name, 60) : 'this author'} has published on ${site}.`,
        kind: 'profile',
        // The service answers 404 for a listed author's avatar.
        ...(blocked ? {} : { image: `/api/v1/avatars/${encodeURIComponent(did)}` }),
    };
}

// What a page says of itself in its head.
export function headOf(described: Described, site: string, address?: string, root?: string): string {
    const tags: [string, string, string][] = [
        ['name', 'description', described.line],
        ['property', 'og:site_name', site],
        ['property', 'og:type', described.kind],
        ['property', 'og:title', described.title],
        ['property', 'og:description', described.line],
        ...(address ? [['property', 'og:url', address] as [string, string, string]] : []),
        ...(root && described.image ? [['property', 'og:image', `${root}${described.image}`] as [string, string, string]] : []),
        // A card with the image large is for an article's own image, and not for a face.
        ['name', 'twitter:card', root && described.image && described.kind === 'article' && !described.face ? 'summary_large_image' : 'summary'],
        ['name', 'twitter:title', described.title],
        ['name', 'twitter:description', described.line],
    ];

    return [
        `<title>${escape(described.title)}</title>`,
        ...tags.filter(([, , content]) => content).map(([kind, name, content]) => `<meta ${kind}="${name}" content="${escape(content)}" />`),
    ].join('\n    ');
}

// The Content-Security-Policy of the pages and of every file served with
// them. The pages load only their own scripts, styles and fonts, and reach
// only their own origin, where Drawbridge also serves the node's routes:
// images and avatars from the service, recordings and PDFs from the node's
// stream route, and every API call. Anything else that a stranger's text
// could make them load or run is refused.
//
// - `script-src` allows the pages' own scripts, each inline script of the
//   page by its hash (the theme script in `index.html`), and WebAssembly,
//   which PDF.js's worker compiles to decode images and colour profiles. The
//   worker is served with this policy too, so it needs the same allowance.
// - `style-src 'self'`: the stylesheets are files. React sets element styles
//   through the DOM, which a policy does not restrict.
// - `style-src-attr 'unsafe-inline'`: rehype-katex parses KaTeX's markup,
//   which sizes its parts with `style` attributes, in an inert template
//   element, and each such attribute is otherwise reported as a violation.
//   The parsed styles are applied through React either way. The pages render
//   no HTML from a user's text, so no `style` attribute in a page comes from
//   one, and a style can load nothing that `img-src` and `font-src` refuse.
// - `font-src 'self' data:`: KaTeX's fonts are files, except one small enough
//   that the build writes it into the stylesheet as a `data:` address.
// - `img-src` and `media-src 'self'`: embedded images, avatars and recordings
//   are read from the service and the node on this origin.
// - `connect-src 'self'`: the service, the indexer and the node, and PDF.js's
//   reads of a PDF and of its own data files.
// - `worker-src 'self'`: PDF.js's worker.
// - `frame-ancestors 'none'`: no other site may show the pages in a frame.
// - `form-action 'self'`, `base-uri 'none'`, `object-src 'none'`.
const POLICY = [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self'",
    "style-src-attr 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self'",
    "media-src 'self'",
    "connect-src 'self'",
    "worker-src 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "base-uri 'none'",
    "object-src 'none'",
];

// The policy for a page, which allows each script written inline in it by
// its hash. The page is the service's own build, never a user's text.
export function pagePolicy(html = ''): string {
    const hashes = Array.from(html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi), ([, code]) =>
        ` 'sha256-${createHash('sha256').update(code, 'utf8').digest('base64')}'`);

    return POLICY.map(directive => (directive.startsWith('script-src ') ? `${directive}${hashes.join('')}` : directive)).join('; ');
}

export function pageRoutes({ pagesDir, site, publicURL, walletURL, featured, labellers, feed, previews, isDid, blocked = () => false, wait = 4000 }: PageOptions): express.Router {
    // A path with a slash after it is another address, from which the page's
    // files would be looked for a directory further down.
    const router = express.Router({ strict: true });
    const root = publicURL?.replace(/\/+$/, '');

    // The page, with its files found from where it is served: they are named
    // relative to the pages' directory, which is `up` from here.
    const page = async (res: Response, up: string, head?: string): Promise<void> => {
        let html: string;

        try {
            html = await readFile(join(pagesDir, 'index.html'), 'utf8');
        }
        catch {
            res.status(404).json({ error: 'no such page' });
            return;
        }

        html = html.replace(/(\s(?:src|href)=")\.\//g, `$1${up}`);
        if (head) {
            html = html.replace(/<title>[^<]*<\/title>/, () => head);
        }
        if (walletURL) {
            html = html.replace(/<\/head>/, () => `    <meta name="memepool:wallet" content="${escape(walletURL)}" />\n</head>`);
        }
        if (featured?.length) {
            html = html.replace(/<\/head>/, () => `    <meta name="memepool:featured" content="${escape(featured.join(','))}" />\n</head>`);
        }
        if (labellers?.length) {
            html = html.replace(/<\/head>/, () => `    <meta name="memepool:labellers" content="${escape(labellers.join(','))}" />\n</head>`);
        }
        if (feed) {
            html = html.replace(/<\/head>/, () => `    <meta name="memepool:feed" content="${escape(feed)}" />\n</head>`);
        }
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Content-Security-Policy', pagePolicy(html));
        res.type('html').send(html);
    };

    // `also` names another parameter of the path that must have the shape of a DID too.
    const serve = (up: string, describe: (did: string, known: Previews) => Promise<Described | undefined>, also?: string) => async (req: Request, res: Response) => {
        const did = String(req.params.did);
        let described: Described | undefined;

        if (previews && isDid(did) && (!also || isDid(String(req.params[also])))) {
            // What cannot be read, or is not read in time, is a page that
            // says nothing of itself.
            const read = describe(did, previews).catch(() => undefined);

            described = await Promise.race([
                read,
                new Promise<undefined>(resolve => {
                    const timer = setTimeout(resolve, wait);

                    read.finally(() => clearTimeout(timer));
                }),
            ]);
        }
        await page(res, up, described && headOf(described, site, root && `${root}${req.path}`, root));
    };

    // The build's own name for the landing page, which would otherwise be served as a file without the hashes of its inline scripts.
    router.get(['/', '/index.html'], async (req, res) => {
        await page(res, './', headOf({ title: site, line: LANDING, kind: 'website' }, site, root && `${root}${req.path}`, root));
    });
    // The landing address's articles and papers, which the page shows as tabs of its timeline.
    router.get(['/articles', '/papers'], async (req, res) => {
        await page(res, './', headOf({ title: site, line: LANDING, kind: 'website' }, site, root && `${root}${req.path}`, root));
    });
    router.get('/wallet', async (req, res) => {
        await page(res, './', headOf({ title: 'Get an Archon wallet', line: WALLET, kind: 'website' }, site, root && `${root}${req.path}`, root));
    });
    router.get('/notifications', async (req, res) => {
        await page(res, './', headOf({ title: 'Notifications', line: NOTIFICATIONS, kind: 'website' }, site, root && `${root}${req.path}`, root));
    });
    router.get('/saved', async (req, res) => {
        await page(res, './', headOf({ title: 'Saved', line: SAVED, kind: 'website' }, site, root && `${root}${req.path}`, root));
    });
    router.get('/settings', async (req, res) => {
        await page(res, './', headOf({ title: 'Settings', line: SETTINGS, kind: 'website' }, site, root && `${root}${req.path}`, root));
    });
    router.get('/admin', async (req, res) => {
        await page(res, './', headOf({ title: 'Admin', line: ADMIN, kind: 'website' }, site, root && `${root}${req.path}`, root));
    });
    router.get('/feeds/:did', async (req, res) => {
        await page(res, '../', headOf({ title: 'Feed', line: FEED, kind: 'website' }, site, root && `${root}${req.path}`, root));
    });
    router.get('/p/:did', serve('../', (did, known) => publicationAt(did, site, known)));
    router.get('/f/:did', serve('../', (did, known) => feedAt(did, site, known, blocked)));
    router.get(['/f/:did/articles', '/f/:did/papers'], serve('../../', (did, known) => feedAt(did, site, known, blocked)));
    // The lists of a publication's boosts and of what states a relation to it are described as the publication is.
    router.get(['/p/:did/boosts', '/p/:did/related'], serve('../../', (did, known) => publicationAt(did, site, known)));
    // The thread of a publication opened at one of its replies. The link is about the reply, so the head describes the reply.
    router.get('/p/:root/r/:did', serve('../../../', (did, known) => publicationAt(did, site, known), 'root'));
    // A publication read as part of a collection. The link is about the publication, so the head describes it.
    router.get('/p/:did/in/:within', serve('../../../', (did, known) => publicationAt(did, site, known), 'within'));
    router.get('/a/:did', serve('../', (did, known) => authorAt(did, site, known, blocked(did))));
    // An author's articles, papers, replies, published feeds and collections are each listed at an address of their own.
    router.get(['/a/:did/articles', '/a/:did/papers', '/a/:did/replies', '/a/:did/feeds', '/a/:did/collections'], serve('../../', (did, known) => authorAt(did, site, known, blocked(did))));

    router.get('/search', async (req, res) => {
        await page(res, './', headOf({ title: `Search ${site}`, line: SEARCH, kind: 'website' }, site, root && `${root}${req.path}`, root));
    });
    router.get('/t/:tag', async (req, res) => {
        await page(res, '../', headOf({ title: `Tagged on ${site}`, line: TAGGED, kind: 'website' }, site, root && `${root}${req.path}`, root));
    });

    return router;
}
