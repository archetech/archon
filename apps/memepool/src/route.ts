// What the pages show is named by their address, so that an address can be
// given to someone else: a publication of any kind by its DID, and an author
// by theirs, with the author's articles, papers, replies, published feeds and
// collections each apart from their posts, the page on getting a wallet by `wallet`, the
// signed-in user's settings by `settings`, what they saved by `saved`, the page of one of the user's feeds
// by `feeds/<DID>`, and a published feed by `f/<DID>`.
//
// The thread of a publication can also be opened at one of its replies, which
// is marked and scrolled to: `p/<DID>/r/<reply DID>`. Its boosts are listed at
// `p/<DID>/boosts`, and the publications that state a relation to it at
// `p/<DID>/related`. A publication read as part of a collection, whose
// Previous and Next walk that collection and the collections in it, is
// `p/<DID>/in/<collection DID>`.
//
// The search page is `search`, with what is searched for as `?q=`, and the
// publications with one tag are at `t/<tag>`.
//
// It is a path under the pages' own, `p/<DID>` and `a/<DID>`, since whatever
// shows a link asks for the address and is given the page that says what is
// there, and the part of an address after a `#` is never asked for. The
// service answers such a path with the page.
// What of an author's is listed: their posts, which is what an author's
// address names by itself, or their articles, their papers, their replies,
// their published feeds or their collections.
export const LISTS = ['posts', 'articles', 'papers', 'replies', 'feeds', 'collections'] as const;
export type Listing = typeof LISTS[number];
// The tabs of a timeline: the reader's, a visitor's landing page and a
// published feed's. Posts are what a timeline's address names by itself, and
// articles and papers are each at an address under it.
export const TABS = ['posts', 'articles', 'papers'] as const;
export type Tab = typeof TABS[number];

export type Route =
    // A publication, the list of its boosts with `boosts`, the list of what
    // states a relation to it with `related`, or its thread with a reply in it marked.
    | { publication: string; boosts?: true; related?: true; reply?: string; within?: string }
    | { author: string; list?: Listing }
    // The articles or papers of the reader's timeline, or of what a visitor is shown first.
    | { timeline: Tab }
    // The page on getting a wallet.
    | { wallet: true }
    // The signed-in user's notifications.
    | { notifications: true }
    // The signed-in user's settings.
    | { settings: true }
    // The publications the signed-in user saved.
    | { saved: true }
    // The site's admin page.
    | { admin: true }
    // The page of one of the signed-in user's feeds.
    | { feed: string }
    // A published feed, read by anyone.
    | { published: string; list?: Tab }
    | FindRoute
    | null;

// The search page, with what is searched for, which is empty for what was
// published recently, and the page of the publications with one tag.
export type FindRoute = { search: string } | { tag: string };

const DID = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$/;

// The path the pages are served under, which ends in a slash. It is where
// their files are, whatever address the page was opened at.
let root = '/';

export function setRoot(path: string): void {
    root = path.endsWith('/') ? path : `${path}/`;
}

// Where the pages read from, given the path they are served under. The
// Memepool service serves the pages and its API under one path, and passes on
// the indexer's and the node's reads under it, so all three follow from it:
// `/memepool` behind a node's Drawbridge, the site's root on a host of its
// own. The pages add `/api/v1` to each.
export function basesAt(path: string): { memepool: string; memeplex: string; node: string } {
    const service = path.replace(/\/+$/, '');

    return { memepool: service, memeplex: `${service}/memeplex`, node: `${service}/node` };
}

const named = (parts: (string | undefined)[]): Route => {
    const [kind, did, rest, ...more] = parts;

    if (kind === 'wallet' && parts.length === 1) {
        return { wallet: true };
    }
    if (kind === 'notifications' && parts.length === 1) {
        return { notifications: true };
    }
    if (kind === 'settings' && parts.length === 1) {
        return { settings: true };
    }
    if (kind === 'saved' && parts.length === 1) {
        return { saved: true };
    }
    if (kind === 'admin' && parts.length === 1) {
        return { admin: true };
    }
    if ((kind === 'articles' || kind === 'papers') && parts.length === 1) {
        return { timeline: kind };
    }
    if (more.length > (kind === 'p' && (rest === 'r' || rest === 'in') ? 1 : 0) || !DID.test(did ?? '')) {
        return null;
    }
    if (kind === 'feeds' && rest === undefined) {
        return { feed: did as string };
    }
    if (kind === 'f' && rest === undefined) {
        return { published: did as string };
    }
    if (kind === 'f' && (rest === 'articles' || rest === 'papers')) {
        return { published: did as string, list: rest };
    }
    if (kind === 'p' && rest === undefined) {
        return { publication: did as string };
    }
    if (kind === 'p' && rest === 'boosts') {
        return { publication: did as string, boosts: true };
    }
    if (kind === 'p' && rest === 'related') {
        return { publication: did as string, related: true };
    }
    if (kind === 'p' && rest === 'r' && more.length === 1 && DID.test(more[0] ?? '')) {
        return { publication: did as string, reply: more[0] };
    }
    if (kind === 'p' && rest === 'in' && more.length === 1 && DID.test(more[0] ?? '')) {
        return { publication: did as string, within: more[0] };
    }
    if (kind === 'a' && (rest === undefined || (rest !== 'posts' && (LISTS as readonly string[]).includes(rest)))) {
        return { author: did as string, list: (rest ?? 'posts') as Listing };
    }

    return null;
};

// The route an address names, or none for one that names nothing the pages
// show. The address is whatever was in a link, so a DID is taken only where
// it has the shape of one.
export function routeOf(at: Pick<Location, 'pathname'> & Partial<Pick<Location, 'search'>>): Route {
    const finding = findRouteOf(at.pathname, at.search ?? '');

    if (finding !== undefined) {
        return finding;
    }

    let path: string;

    try {
        path = decodeURIComponent(at.pathname);
    }
    catch {
        return null;
    }

    return path.startsWith(root) ? named(path.slice(root.length).split('/')) : null;
}

// The longest tag, in code points, as the schema allows.
const TAG_LENGTH = 64;

// The search page or a tag's page, from an address that has not been decoded,
// since a tag may contain a slash; null for a tag that is not one; undefined
// for any other address.
function findRouteOf(pathname: string, search: string): FindRoute | null | undefined {
    if (!pathname.startsWith(root)) {
        return undefined;
    }

    const rest = pathname.slice(root.length);

    if (rest === 'search') {
        return { search: new URLSearchParams(search).get('q') ?? '' };
    }

    const [, encoded] = /^t\/([^/]+)$/.exec(rest) ?? [];

    if (encoded === undefined) {
        return undefined;
    }

    try {
        const tag = decodeURIComponent(encoded);

        return Array.from(tag).length <= TAG_LENGTH ? { tag } : null;
    }
    catch {
        return null;
    }
}

// The path that names a route, which is the pages' own for the reader's timeline.
export function pathOf(route: Route): string {
    if (!route) {
        return root;
    }
    if ('search' in route) {
        return route.search.trim() ? `${root}search?${new URLSearchParams({ q: route.search.trim() })}` : `${root}search`;
    }
    if ('tag' in route) {
        return `${root}t/${encodeURIComponent(route.tag)}`;
    }

    if ('publication' in route) {
        const at = route.reply ? `/r/${route.reply}` : route.within ? `/in/${route.within}` : route.boosts ? '/boosts' : route.related ? '/related' : '';

        return `${root}p/${route.publication}${at}`;
    }
    if ('wallet' in route) {
        return `${root}wallet`;
    }
    if ('notifications' in route) {
        return `${root}notifications`;
    }
    if ('settings' in route) {
        return `${root}settings`;
    }
    if ('saved' in route) {
        return `${root}saved`;
    }
    if ('admin' in route) {
        return `${root}admin`;
    }
    if ('feed' in route) {
        return `${root}feeds/${route.feed}`;
    }
    if ('published' in route) {
        const list = route.list && route.list !== 'posts' ? `/${route.list}` : '';

        return `${root}f/${route.published}${list}`;
    }
    if ('timeline' in route) {
        return route.timeline === 'posts' ? root : `${root}${route.timeline}`;
    }

    // An author's posts are at the author's own address, and each other list under it.
    const list = route.list && route.list !== 'posts' ? `/${route.list}` : '';

    return `${root}a/${route.author}${list}`;
}

// The whole address of a route, as it is given to someone else.
export function linkTo(route: Route, from: Pick<Location, 'origin'> = window.location): string {
    return `${from.origin}${pathOf(route)}`;
}
