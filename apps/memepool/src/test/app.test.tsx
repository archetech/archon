import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App, { coauthorsIn, collectionProblem, namesOf, relationTargetIn, responsesAt, SEEN_WRITE_MS, short, STANDING_POLL_MS, tagWord } from '../App';
import { ApiError, createApi, FeedChanged, FeedConflict, StillPublished } from '../api';
import type { AdminBlocklists, AdminSession, AdminSettings, AdminStatus, AdminUse, Api, Coauthor, CollectionEntry, CollectionFields, EmbeddedFile, FeedDocument, Label, Me, MoveResult, Moves, Preferences, Publication, PublishedFeed, PublishedIn, Responses, Saved, Seen, SeenState } from '../api';
import { chosen, readDrafts, removed, written } from '../drafts';
import type { Draft, DraftRecord } from '../drafts';
import { linkTo, pathOf, routeOf, setRoot } from '../route';
import { passageAgain } from '../passage';

// What `passageAgain` scans is counted.
// PDF.js does not run in jsdom: the module that reads a PDF with it is replaced
// by one that records what was opened and gives a PDF of one page.
const pdfs = vi.hoisted(() => ({ opened: [] as string[] }));

vi.mock('../pdf', () => ({
    openPdf: async (address: string) => {
        pdfs.opened.push(address);
        return { pages: 1, draw: () => ({ done: Promise.resolve(), cancel: () => undefined }), close: () => undefined };
    },
}));

vi.mock('../passage', async original => {
    const actual = await original<typeof import('../passage')>();

    return { ...actual, passageAgain: vi.fn(actual.passageAgain) };
});

const ALICE = 'did:cid:bagaaieraalicealicealicealicealicealicealicealicealicealice';
const BOB = 'did:cid:bagaaierabobbobbobbobbobbobbobbobbobbobbobbobbobbobbobbobbo';

const post = (did: string, author: string, text: string, more: Partial<Publication> = {}): Publication => ({
    state: 'published',
    did,
    current: 0,
    versions: [{ opid: `op-${did}`, type: 'create', outcome: 'attributed', position: { block: 1, time: '2026-11-21T12:00:00Z' } }],
    memeplex: { kind: 'post', author, text },
    ...more,
});

// How many publications the indexer gives at once.
// The first post listed that a click opens, once there is one.
const toOpen = () => waitFor(() => {
    const found = document.querySelector<HTMLElement>('article.post.opens');

    if (!found) {
        throw new Error('nothing is listed that a click opens');
    }

    return found;
});

// The page's words, without tooltips: a title, and an action's tooltip shown on keyboard focus.
const pageText = () => {
    const copy = document.body.cloneNode(true) as HTMLElement;

    copy.querySelectorAll('.tip').forEach(each => each.remove());

    return copy.textContent;
};
// Chooses one of the things the post that is open offers under its More button.
const choose = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    await user.click(await screen.findByRole('button', { name: 'More' }));
    await user.click(screen.getByRole('menuitem', { name }));
};
// Signs out from the settings page, which is where Sign out is.
// Opens the settings page from the header, and gives its section on the user's grant.
const grantShown = async () => {
    await userEvent.setup().click(await screen.findByRole('link', { name: 'Settings' }));

    return screen.findByRole('region', { name: 'Your grant' });
};
const signOutFrom = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('link', { name: 'Settings' }));
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));
};
// What the post that is open offers under its More button.
const offered = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: 'More' }));
    const names = screen.getAllByRole('menuitem').map(each => each.textContent);

    await user.keyboard('{Escape}');

    return names;
};

const PAGE = 50;
// The kinds on a timeline's Posts tab and an author's posts, which are posts
// without a title, and an author's replies.
const POSTS = ['post'];
const REPLIES = ['reply'];
// The reads of a timeline's Posts tab, without those of the other tabs' first pages.
const postsReads = (api: Api) => vi.mocked(api.timeline).mock.calls.filter(([, , kinds, titled]) => kinds?.[0] === 'post' && titled === false);

// Seen state merged as the service merges it: an entry already stored keeps
// the later of its two times, the later cutoff counts, and only the newest 500
// entries are kept, with the cutoff moved up to the newest of those dropped.
const mergedSeen = (stored: Seen, added: Seen | undefined): Seen => {
    if (!added) {
        return stored;
    }

    const entries = new Map(stored.seen);
    const times = (list: (string | undefined)[]) => list.filter((each): each is string => each !== undefined).sort();
    let cutoff = times([stored.cutoff, added.cutoff]).pop();

    for (const [did, time] of added.seen) {
        if (!entries.has(did) || time > entries.get(did)!) {
            entries.set(did, time);
        }
    }

    let seen = [...entries];

    if (seen.length > 500) {
        const newestFirst = [...seen].sort((a, b) => (a[1] < b[1] ? 1 : a[1] > b[1] ? -1 : 0));

        cutoff = times([cutoff, ...newestFirst.slice(500).map(([, time]) => time)]).pop();
        seen = newestFirst.slice(0, 500);
    }

    return cutoff === undefined ? { seen } : { seen, cutoff };
};

// A feed as the pages make the user's first one, with these follows.
const homeOf = (follows: string[] = [], more: Partial<FeedDocument> = {}): FeedDocument => ({
    feed: 1, title: 'Home', follows, hides: [], labellers: [], hideLabels: ['spam', 'nsfw'], ...more,
});

// Gives the user of these services one feed, Home, which follows these
// authors and blocks these.
const HOME_FEED = 'did:cid:bagaaierahomehome';
const blockingIn = (state: ReturnType<typeof services>['state'], hides: string[], follows: string[] = []) => {
    state.feeds = [{ did: HOME_FEED, feed: homeOf(follows, { hides }), version: 'v0' }];
    state.current = HOME_FEED;
};

// The site names these labellers in the page's head.
const siteNames = (labellers: string) => {
    const tag = document.createElement('meta');

    tag.name = 'memepool:labellers';
    tag.content = labellers;
    document.head.appendChild(tag);
};

// A post anchored n minutes past noon.
const postAt = (did: string, author: string, n: number, text = `Post ${did.slice(8)}.`) => post(did, author, text, {
    versions: [{ opid: `bafy${did.replace(/\W/g, '')}`, type: 'create', outcome: 'attributed', position: { block: 1, time: new Date(Date.UTC(2026, 10, 21, 12, n)).toISOString() } }],
});

// What the indexer's views that find publications list: posts and papers, not boosts.
const findable = (each: Publication) => each.state === 'published' && ['post', 'paper'].includes(String(each.memeplex?.kind))
    && !(each.memeplex?.kind === 'post' && each.memeplex.target !== undefined && each.memeplex.text === undefined && each.memeplex.content === undefined);

// The services, as far as the pages can tell.

// Stores drafts in this browser's database, as the pages store them.
function storeDrafts(records: DraftRecord[]): Promise<void> {
    return new Promise((resolve, reject) => {
        const opening = indexedDB.open('memepool-drafts', 1);

        opening.onupgradeneeded = () => {
            opening.result.createObjectStore('drafts', { keyPath: ['reader', 'key'] }).createIndex('reader', 'reader');
        };
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
            const db = opening.result;
            const tx = db.transaction('drafts', 'readwrite');

            for (const record of records) {
                tx.objectStore('drafts').put(record);
            }
            tx.oncomplete = () => {
                db.close();
                resolve();
            };
            tx.onerror = () => reject(tx.error);
        };
    });
}

function services(start: { me?: Me; timeline?: Publication[] } = {}) {
    const state = {
        // The user's feeds and the current one, as the Memepool service keeps them.
        feeds: [] as { did: string; feed: FeedDocument | null; version?: string }[],
        // How many feed documents the service has stored, which names each version.
        writes: 0,
        current: null as string | null,
        // How many feeds the service has made.
        made: 0,
        // The user's seen state at the service.
        seen: { notifications: { seen: [] }, timeline: { seen: [] } } as SeenState,
        // The feed each read through a feed named, in order.
        feedReads: [] as string[],
        me: start.me as Me | undefined,
        timeline: start.timeline ?? [],
        published: [] as Record<string, unknown>[],
        edited: [] as { did: string; object: Record<string, unknown> }[],
        responses: { boosts: [], tags: [] } as Responses,
        // What a list reads of each object it shows, where a test sets it; otherwise `responses`, with no replies.
        listed: {} as Record<string, Responses>,
        // The publications that state a relation to each object, newest first, by the object's DID.
        relations: {} as Record<string, Publication[]>,
        // A publication's place in a walk, by the collection walked and its DID: `<collection> <DID>`.
        walks: {} as Record<string, PublishedIn>,
        // The bodies the node has, by CID.
        bodies: {} as Record<string, string>,
        // How each coauthor a paper lists stands, by the paper's DID.
        coauthors: {} as Record<string, Coauthor[]>,
        // The last version of each object as the node has it, anchored or not, by DID.
        unanchored: {} as Record<string, { versionId: string; memeplex: NonNullable<Publication['memeplex']> }>,
        // What the service says of each identity, by its DID.
        people: {} as Record<string, { name?: string; address?: string; lightning?: true }>,
        // Each zap invoice asked for, in order, and why the service gives none where a test says so.
        zaps: [] as { did: string; amount: number; note: string; publication?: string }[],
        zapRefused: '',
        // The publications the indexer has, by DID, beside those of a timeline.
        known: {} as Record<string, Publication>,
        // Where the service says each of the reader's objects stands, by DID.
        states: {} as Record<string, { state: Publication['state']; registry?: string }>,
        // The object the service would change for a publication, where it is not the one asked about.
        targets: {} as Record<string, string>,
        // Publications as they were at a version, by DID and version.
        revisions: {} as Record<string, Publication>,
        // The DID each version belongs to, as the node finds it, beside the
        // versions of the publications the indexer has.
        owners: { bagaaieraimagestoredversion: 'did:cid:bagaaieraimage' } as Record<string, string>,
        // What other people did to the user's publications, newest first.
        activity: [] as Publication[],
        // The labels on each publication, by DID, from every labeller.
        labels: {} as Record<string, Label[]>,
        // The labellers each labelled reader was made for, in order.
        labellers: [] as string[][],
        // The hiding labels each labelled reader was made for, in order.
        hideLabels: [] as string[][],
        // The published feeds the service can read through, by DID.
        publishedFeeds: {} as Record<string, PublishedFeed>,
        // The feeds the indexer lists as published, newest first.
        feedObjects: [] as Publication[],
        // What the service could not apply of each feed's includes, by the feed's DID.
        unavailable: {} as Record<string, string[]>,
        // The feeds the user published, in order, each with the lists it was published with.
        publishes: [] as { feed: string; did: string }[],
        // The user's preferences at the service.
        preferences: {} as Preferences,
        // What the user saved, newest first.
        saved: [] as Saved[],
        // The file assets the service describes, by DID and version.
        fileAssets: {} as Record<string, EmbeddedFile>,
        // What the admin routes answer.
        adminStatus: {
            did: 'did:cid:bagaaieraservice', registries: ['BTC:mainnet'], version: { version: '0.16.0', commit: 'abcdef0' }, indexer: 'ready', failures: [],
        } as AdminStatus,
        adminSettings: { feed: '', featured: [], labellers: [], blocklists: [], publicURL: '', walletURL: '' } as AdminSettings,
        // The registry the admin prefers for each kind, and what saving one does.
        adminRegistries: {
            kinds: ['post', 'paper', 'reply', 'rating', 'tag', 'feed', 'collection'], registries: ['BTC:mainnet', 'SOL:mainnet-beta'], chosen: {} as Record<string, string>,
        },
        adminUse: { vaults: 0, uploads: { stored: 0, users: 0, atLimit: 0, perUser: 30 }, wallet: { bytes: 2048, aliases: 0 } } as AdminUse,
        sessions: [] as AdminSession[],
        blocklists: { site: null, others: [] } as AdminBlocklists,
        // What the service holds for the user and where it can move it.
        moves: { held: 0, destinations: [{ to: 'own', objects: [], left: [] }] } as Moves,
        // Each request to move, in order.
        moved: [] as { to: string; dids: string[] }[],
        // What the service answers for an object it is asked to move, where it does not move it.
        notMoved: {} as Record<string, MoveResult['reason']>,
        // The collections the indexer lists as published, newest first.
        collectionObjects: [] as Publication[],
        // The entries the service stores for each collection, by DID.
        collectionEntries: {} as Record<string, CollectionEntry[]>,
        // Each collection the service is asked to publish or edit, in order; `did` is absent for one made.
        collectionWrites: [] as { did?: string; collection: CollectionFields }[],
        // The collections withdrawn, in order.
        collectionsWithdrawn: [] as string[],
    };
    const api: Api = {
        admin: {
            status: vi.fn(async () => state.adminStatus),
            settings: vi.fn(async () => state.adminSettings),
            use: vi.fn(async () => state.adminUse),
            sessions: vi.fn(async () => state.sessions),
            endSession: vi.fn(async (id: string) => {
                const ended = state.sessions.find(each => each.id === id);

                state.sessions = state.sessions.filter(each => each.id !== id);

                return { self: Boolean(ended?.current) };
            }),
            blocklists: vi.fn(async () => state.blocklists),
            registries: vi.fn(async () => structuredClone(state.adminRegistries)),
            setRegistries: vi.fn(async (chosen: Record<string, string>) => {
                state.adminRegistries = { ...state.adminRegistries, chosen };

                return { chosen };
            }),
            createBlocklist: vi.fn(async () => {
                state.blocklists = { ...state.blocklists, site: { did: 'did:cid:bagaaierasitelist', applied: false, members: [] } };

                return { did: 'did:cid:bagaaierasitelist', applied: false };
            }),
            // An identity is one the service has heard of; anything else is an asset.
            block: vi.fn(async (did: string) => {
                const site = state.blocklists.site!;

                state.blocklists = { ...state.blocklists, site: { ...site, members: [...site.members, { did, kind: state.people[did] ? 'agent' : 'asset' }] } };
            }),
            unblock: vi.fn(async (did: string) => {
                const site = state.blocklists.site!;

                state.blocklists = { ...state.blocklists, site: { ...site, members: site.members.filter(each => each.did !== did) } };
            }),
        },
        me: vi.fn(async () => state.me),
        // With a DID, of that object alone. An object moved is held no more.
        moves: vi.fn(async (did?: string) => {
            if (!did) {
                return state.moves;
            }

            const destinations = state.moves.destinations.map(each => ({
                ...each, objects: each.objects.filter(one => one === did), left: each.left.filter(one => one.did === did),
            }));

            return { ...state.moves, held: destinations.some(each => each.objects.length + each.left.length > 0) ? 1 : 0, destinations };
        }),
        move: vi.fn(async (to: string, dids: string[]) => {
            state.moved.push({ to, dids });

            const results = dids.map(did => (state.notMoved[did] ? { did, moved: false, reason: state.notMoved[did] } : { did, moved: true }));
            const gone = new Set(results.filter(each => each.moved).map(each => each.did));

            state.moves = {
                ...state.moves,
                held: state.moves.held - gone.size,
                destinations: state.moves.destinations.map(each => ({ ...each, objects: each.objects.filter(one => !gone.has(one)) })),
            };

            return results;
        }),
        challenge: vi.fn(async () => ({ challenge: 'did:cid:challenge', link: 'archon://auth?challenge=did%3Acid%3Achallenge' })),
        login: vi.fn(async () => ({ waiting: true as const })),
        logout: vi.fn(async () => { state.me = undefined; }),
        publish: vi.fn(async object => { state.published.push(object); return `did:cid:new${state.published.length}`; }),
        edit: vi.fn(async (did: string, object: Record<string, unknown>) => { state.edited.push({ did, object }); }),
        withdraw: vi.fn(async did => { state.timeline = state.timeline.map(each => (each.did === did ? { ...each, state: 'withdrawn' as const } : each)); }),
        timeline: vi.fn(async (authors, offset = 0, kinds, titled) => {
            const article = (each: Publication) => typeof each.memeplex!.title === 'string';
            const all = state.timeline.filter(each => authors!.includes(each.memeplex!.author) && (!kinds || kinds.includes(String(each.memeplex!.kind)))
                && (titled === undefined || each.memeplex!.kind !== 'post' || article(each) === titled));

            return { total: all.length, publications: all.slice(offset, offset + PAGE) };
        }),
        activity: vi.fn(async (_author: string, offset = 0) => ({ total: state.activity.length, publications: state.activity.slice(offset, offset + PAGE) })),
        thread: vi.fn(async () => []),
        coauthors: vi.fn(async (did: string) => state.coauthors[did] ?? []),
        responses: vi.fn(async () => state.responses),
        listedResponses: vi.fn(async (did: string) => state.listed[did] ?? { ...state.responses, replies: 0 }),
        unlisted: vi.fn(),
        relations: vi.fn(async (did: string, offset = 0) => {
            const all = state.relations[did] ?? [];

            return { total: all.length, publications: all.slice(offset, offset + PAGE) };
        }),
        publication: vi.fn(async (did: string) => state.known[did]),
        walk: vi.fn(async (did: string, within: string) => state.walks[`${within} ${did}`]),
        state: vi.fn(async (did: string) => state.states[did]),
        target: vi.fn(async (did: string): Promise<string | undefined> => state.targets[did]),
        upload: vi.fn(async () => ({ did: 'did:cid:bagaaieraimage', versionId: 'bagaaieraimagestoredversion' })),
        attach: vi.fn(async (file: Blob, filename: string, type: string) => ({ did: 'did:cid:bagaaierafile', versionId: 'bagaaierafilestoredversion', filename, type: type || 'application/octet-stream', bytes: file.size })),
        fileAsset: vi.fn(async (did: string, version: string) => state.fileAssets[`${did} ${version}`]),
        file: vi.fn(async (kind: 'pdf' | 'source', file: Blob) => ({ cid: `bafy${kind}`, type: kind === 'pdf' ? 'application/pdf' : 'application/x-tex', bytes: file.size })),
        download: (file: { cid: string }, name: string) => `/api/v1/ipfs/stream/${file.cid}?filename=${encodeURIComponent(name)}`,
        play: createApi({ memepool: '/memepool', memeplex: '/memeplex' }).play,
        view: createApi({ memepool: '/memepool', memeplex: '/memeplex' }).view,
        revision: vi.fn(async (did: string, version: string) => state.revisions[`${did} ${version}`] ?? (state.known[did] ? 'no-revision' as const : undefined)),
        owner: vi.fn(async (version: string) => state.owners[version]
            ?? [...state.timeline, ...Object.values(state.known), ...Object.values(state.revisions)].find(each => each.versions.some(at => at.opid === version))?.did),
        content: vi.fn(async (cid: string) => state.bodies[cid]),
        body: vi.fn(async (cid: string) => (state.bodies[cid] === undefined ? undefined : new TextEncoder().encode(state.bodies[cid]))),
        // The node has every object, at the version shown unless a test says it has a later one.
        unanchored: vi.fn(async (did: string) => {
            const shown = [...state.timeline, ...Object.values(state.known)].find(each => each.did === did);
            const opid = shown?.versions[shown.current ?? 0]?.opid;

            return state.unanchored[did] ?? (shown?.memeplex && opid ? { versionId: opid, memeplex: shown.memeplex } : undefined);
        }),
        avatar: (did: string) => `/memepool/api/v1/avatars/${encodeURIComponent(did)}`,
        identity: vi.fn(async (did: string) => state.people[did] ?? {}),
        addressOwner: vi.fn(async (_address: string): Promise<string | undefined> => undefined),
        zap: vi.fn(async (did: string, amount: number, note: string, publication?: string) => {
            state.zaps.push({ did, amount, note, ...(publication ? { publication } : {}) });
            if (state.zapRefused) {
                throw new Error(state.zapRefused);
            }

            const link = publication ? `https://site.example/p/${publication}` : '';

            return { bolt11: `lnbc${amount}0n1zap`, amount, memo: [note, link].filter(Boolean).join(' '), expires: '2026-12-10T13:00:00.000Z' };
        }),
        image: (did: string, version: string) => `/memepool/api/v1/images/${encodeURIComponent(did)}?versionId=${version}`,
        // The indexer gives each publication the labels the named labellers
        // applied, and marks those whose tag is in `hideLabels`.
        feeds: vi.fn(async () => ({
            feeds: state.feeds.map(each => ({ did: each.did, title: each.feed?.title ?? null, version: each.feed ? each.version ?? null : null })),
            current: state.current ?? state.feeds[0]?.did ?? null,
        })),
        feed: vi.fn(async (did: string) => {
            const found = state.feeds.find(each => each.did === did);

            if (!found?.feed) {
                throw new ApiError(found ? 502 : 404, found ? 'the feed could not be read' : 'no feed of yours with that DID');
            }

            return { feed: found.feed, version: found.version!, ...(state.unavailable[did] ? { unavailable: state.unavailable[did] } : {}) };
        }),
        createFeed: vi.fn(async (feed: FeedDocument) => {
            state.made += 1;
            const did = `did:cid:bagaaierafeed${state.made}`;

            state.writes += 1;
            const version = `v${state.writes}`;

            state.feeds.push({ did, feed, version });
            state.current ??= did;

            return { did, version };
        }),
        // A write made from a version the service no longer has is refused with the feed as it is.
        saveFeed: vi.fn(async (did: string, feed: FeedDocument, version?: string) => {
            const stored = state.feeds.find(each => each.did === did);

            if (!stored) {
                throw new ApiError(404, 'no feed of yours with that DID');
            }
            if (stored.version !== version) {
                throw new FeedConflict(stored.feed!, stored.version!);
            }
            state.writes += 1;
            const next = `v${state.writes}`;

            state.feeds = state.feeds.map(each => (each.did === did ? { did, feed, version: next } : each));

            return next;
        }),
        deleteFeed: vi.fn(async (did: string) => {
            if (state.feeds.length === 1) {
                throw new ApiError(409, 'the last feed cannot be deleted');
            }
            state.feeds = state.feeds.filter(each => each.did !== did);
            if (state.current === did) {
                state.current = state.feeds[0].did;
            }
        }),
        chooseFeed: vi.fn(async (did: string) => { state.current = did; }),
        // Publishing gives the feed a published DID, the same one each time it is published again.
        publishFeed: vi.fn(async (did: string, _lists: unknown) => {
            const stored = state.feeds.find(each => each.did === did);

            if (!stored?.feed) {
                throw new ApiError(404, 'no feed of yours with that DID');
            }

            const published = stored.feed.published ?? `did:cid:bagaaierapublished${state.publishes.length + 1}`;

            // The feed is written only when it names a new object, so publishing again leaves its version as it is.
            if (stored.feed.published !== published) {
                state.writes += 1;
                stored.feed = { ...stored.feed, published };
                stored.version = `v${state.writes}`;
            }
            state.publishes.push({ feed: did, did: published });

            return { did: published, feed: stored.feed, version: stored.version! };
        }),
        withdrawFeed: vi.fn(async (did: string) => {
            const stored = state.feeds.find(each => each.did === did);

            if (!stored?.feed?.published) {
                throw new ApiError(404, 'this feed is not published');
            }

            const { published, ...rest } = stored.feed;

            delete state.publishedFeeds[published];
            state.writes += 1;
            stored.feed = rest;
            stored.version = `v${state.writes}`;

            return { feed: stored.feed, version: stored.version };
        }),
        published: vi.fn(async (did: string) => state.publishedFeeds[did]),
        feedsBy: vi.fn(async (author: string, offset = 0) => {
            const all = state.feedObjects.filter(each => each.memeplex?.author === author);

            return { total: all.length, publications: all.slice(offset, offset + PAGE) };
        }),
        collectionsBy: vi.fn(async (author: string, offset = 0) => {
            const all = state.collectionObjects.filter(each => each.memeplex?.author === author);

            return { total: all.length, publications: all.slice(offset, offset + PAGE) };
        }),
        publishCollection: vi.fn(async (collection: CollectionFields) => {
            state.collectionWrites.push({ collection });
            const did = `did:cid:bagaaieracollection${state.collectionWrites.length}`;

            state.collectionEntries[did] = collection.entries;

            return { did, version: `bcollectionversion${'a'.repeat(20)}${state.collectionWrites.length}` };
        }),
        editCollection: vi.fn(async (did: string, collection: CollectionFields) => {
            state.collectionWrites.push({ did, collection });
            state.collectionEntries[did] = collection.entries;

            return { did, version: `bcollectionversion${'a'.repeat(20)}${state.collectionWrites.length}` };
        }),
        withdrawCollection: vi.fn(async (did: string) => { state.collectionsWithdrawn.push(did); }),
        collectionEntries: vi.fn(async (did: string) => {
            if (!state.collectionEntries[did]) {
                throw new ApiError(404, 'no collection of yours with that DID');
            }

            return { did, entries: state.collectionEntries[did] };
        }),
        preferences: vi.fn(async () => state.preferences),
        // The service merges the keys it is sent, and removes a key sent as null.
        setPreferences: vi.fn(async (changes: Preferences) => {
            state.preferences = Object.fromEntries([
                ...Object.entries(state.preferences).filter(([key]) => !(key in changes)),
                ...Object.entries(changes).filter(([, value]) => value !== null),
            ]);

            return state.preferences;
        }),
        saved: vi.fn(async () => state.saved),
        setSaved: vi.fn(async (did: string, on: boolean) => {
            const others = state.saved.filter(each => each.did !== did);

            state.saved = on ? (others.length < state.saved.length ? state.saved : [{ did, at: new Date().toISOString() }, ...others]) : others;
            return state.saved;
        }),
        // Refused while a feed is published; otherwise everything kept is gone and the user is signed out.
        removeSettings: vi.fn(async () => {
            const published = state.feeds.flatMap(each => (each.feed?.published ? [{ did: each.did, published: each.feed.published }] : []));

            if (published.length > 0) {
                throw new StillPublished(published);
            }
            state.feeds = [];
            state.current = null;
            state.seen = { notifications: { seen: [] }, timeline: { seen: [] } };
            state.preferences = {};
            state.me = undefined;
        }),
        seen: vi.fn(async () => state.seen),
        addSeen: vi.fn(async (added: Partial<SeenState>) => {
            state.seen = { notifications: mergedSeen(state.seen.notifications, added.notifications), timeline: mergedSeen(state.seen.timeline, added.timeline) };

            return state.seen;
        }),
        // The indexer finds posts and papers among the timeline's publications,
        // newest first as listed: by every word of a search in their title or
        // text, by their own tags, or all of them; and authors by the name
        // the service has for them, which the indexer reads as the same claim.
        search: vi.fn(async (q: string, offset = 0) => {
            const words = q.toLowerCase().split(/\s+/).filter(Boolean);
            const all = state.timeline.filter(each => findable(each)
                && words.every(word => `${each.memeplex!.title ?? ''} ${each.memeplex!.text ?? ''}`.toLowerCase().includes(word)));

            return { total: all.length, publications: all.slice(offset, offset + PAGE) };
        }),
        tagged: vi.fn(async (tag: string, offset = 0) => {
            const all = state.timeline.filter(each => findable(each) && Array.isArray(each.memeplex!.tags) && each.memeplex!.tags.includes(tag));

            return { total: all.length, publications: all.slice(offset, offset + PAGE) };
        }),
        recent: vi.fn(async (offset = 0) => {
            const all = state.timeline.filter(findable);

            return { total: all.length, publications: all.slice(offset, offset + PAGE) };
        }),
        authors: vi.fn(async (q: string, offset = 0) => {
            const words = q.toLowerCase().split(/\s+/).filter(Boolean);
            const all = [...new Set(state.timeline.filter(findable).map(each => each.memeplex!.author))]
                .filter(did => words.every(word => (state.people[did]?.name ?? '').toLowerCase().includes(word)))
                .map(did => ({ did, name: state.people[did]!.name!, publications: state.timeline.filter(each => each.memeplex!.author === did).length, latest: '2026-11-21T12:00:00Z' }));

            return { total: all.length, authors: all.slice(offset, offset + PAGE) };
        }),
        // The service reads the indexer with the feed's lists: the user's timeline
        // is theirs and the feed's follows', and the labels are those of the feed's
        // labellers, marked where they are in the feed's hiding labels.
        // The feed's lists are its own and those of every feed it includes,
        // transitively, and the indexer leaves out the publications of the
        // hidden authors, with the replies under a hidden author's reply.
        through: vi.fn((feed: string) => {
            const docOf = (): FeedDocument => {
                state.feedReads.push(feed);

                // A published feed is read as it is, and includes nothing.
                const published = state.publishedFeeds[feed];

                if (published) {
                    return { feed: 1, title: published.title, follows: published.follows, hides: published.hides, labellers: published.labellers, hideLabels: published.hideLabels };
                }

                const found = state.feeds.find(each => each.did === feed)?.feed;

                if (!found) {
                    throw new ApiError(404, 'no feed of yours with that DID');
                }

                const reached = new Set([feed]);
                const lists = { follows: [...found.follows], hides: [...found.hides], labellers: [...found.labellers], hideLabels: [...found.hideLabels] };
                const waiting = [found];

                while (waiting.length > 0) {
                    for (const included of waiting.shift()!.includes ?? []) {
                        const published = state.publishedFeeds[included];
                        const doc = state.feeds.find(each => each.did === included)?.feed
                            ?? (published && { feed: 1 as const, title: published.title, follows: published.follows, hides: published.hides, labellers: published.labellers, hideLabels: published.hideLabels });

                        if (!reached.has(included) && doc) {
                            reached.add(included);
                            waiting.push(doc);
                            for (const list of ['follows', 'hides', 'labellers', 'hideLabels'] as const) {
                                lists[list] = [...new Set([...lists[list], ...doc[list]])];
                            }
                        }
                    }
                }

                return { ...found, ...lists };
            };
            const shown = (doc: FeedDocument) => (publication: Publication) => !doc.hides.includes(publication.memeplex?.author ?? '');
            // A page of found publications, without the hidden authors' and labelled.
            const finding = (doc: FeedDocument, page: { total: number; publications: Publication[] }) =>
                ({ ...page, publications: page.publications.filter(shown(doc)).map(publication => labelled(doc)(publication)) });
            // A publication whose labels a test gave it is passed on as it is.
            const labelled = (doc: FeedDocument) => (publication: Publication): Publication => (state.labels[publication.did ?? '']
                ? {
                    ...publication,
                    labels: state.labels[publication.did ?? ''].filter(each => doc.labellers.includes(each.author))
                        .map(each => (doc.hideLabels.includes(each.tag) ? { ...each, hides: true as const } : each)),
                }
                : publication);

            return {
                ...api,
                timeline: async (authors: string[] | null, ...rest: [number?, string[]?, boolean?]) => {
                    const doc = docOf();
                    // The user's own posts are in a timeline through their own feed, and not through a published one.
                    const me = state.publishedFeeds[feed] ? [] : [state.me!.did];
                    const page = await api.timeline((authors ?? [...me, ...doc.follows.filter(did => !me.includes(did))]).filter(did => !doc.hides.includes(did)), ...rest);

                    return { ...page, publications: page.publications.map(labelled(doc)) };
                },
                activity: async (...args: Parameters<Api['activity']>) => {
                    const doc = docOf();
                    const page = await api.activity(...args);

                    return { ...page, publications: page.publications.filter(shown(doc)).map(labelled(doc)) };
                },
                thread: async (did: string) => {
                    const doc = docOf();
                    // The depth of the hidden reply whose replies are being left out, if any.
                    let under: number | undefined;

                    return (await api.thread(did)).filter(reply => {
                        if (under !== undefined && reply.depth > under) {
                            return false;
                        }
                        under = shown(doc)(reply.publication) ? undefined : reply.depth;

                        return under === undefined;
                    }).map(reply => ({ ...reply, publication: labelled(doc)(reply.publication) }));
                },
                responses: async (did: string) => {
                    const doc = docOf();
                    const read = await api.responses(did);
                    const tags = read.tags.map(each => ({
                        ...each,
                        authors: each.authors.filter(author => !doc.hides.includes(author)),
                        ...(each.applied ? { applied: each.applied.filter(one => !doc.hides.includes(one.author)) } : {}),
                    }));

                    return { boosts: read.boosts.filter(shown(doc)), tags: tags.filter(each => each.authors.length > 0) };
                },
                publication: async (did: string) => {
                    const doc = docOf();
                    const found = await api.publication(did);

                    return found && shown(doc)(found) ? labelled(doc)(found) : undefined;
                },
                relations: async (...args: Parameters<Api['relations']>) => finding(docOf(), await api.relations(...args)),
                search: async (...args: Parameters<Api['search']>) => finding(docOf(), await api.search(...args)),
                tagged: async (...args: Parameters<Api['tagged']>) => finding(docOf(), await api.tagged(...args)),
                recent: async (...args: Parameters<Api['recent']>) => finding(docOf(), await api.recent(...args)),
                authors: async (...args: Parameters<Api['authors']>) => {
                    const doc = docOf();
                    const page = await api.authors(...args);

                    return { ...page, authors: page.authors.filter(each => !doc.hides.includes(each.did)) };
                },
                revision: async (did: string, version: string) => {
                    const doc = docOf();
                    const found = await api.revision(did, version);

                    if (found && found !== 'no-revision' && !shown(doc)(found)) {
                        return undefined;
                    }

                    return found && found !== 'no-revision' ? labelled(doc)(found) : found;
                },
            };
        }),
        labelledBy: vi.fn((labellers: string[], hideLabels: string[] = []) => {
            state.labellers.push(labellers);
            state.hideLabels.push(hideLabels);

            const labelled = (publication: Publication): Publication => ({
                ...publication,
                labels: (state.labels[publication.did ?? ''] ?? []).filter(each => labellers.includes(each.author))
                    .map(each => (hideLabels.includes(each.tag) ? { ...each, hides: true as const } : each)),
            });

            return {
                ...api,
                timeline: async (...args: Parameters<Api['timeline']>) => {
                    const page = await api.timeline(...args);

                    return { ...page, publications: page.publications.map(labelled) };
                },
                activity: async (...args: Parameters<Api['activity']>) => {
                    const page = await api.activity(...args);

                    return { ...page, publications: page.publications.map(labelled) };
                },
                thread: async (did: string) => (await api.thread(did)).map(reply => ({ ...reply, publication: labelled(reply.publication) })),
                publication: async (did: string) => {
                    const found = await api.publication(did);

                    return found && labelled(found);
                },
                revision: async (did: string, version: string) => {
                    const found = await api.revision(did, version);

                    return found && found !== 'no-revision' ? labelled(found) : found;
                },
                search: async (...args: Parameters<Api['search']>) => {
                    const page = await api.search(...args);

                    return { ...page, publications: page.publications.map(labelled) };
                },
                tagged: async (...args: Parameters<Api['tagged']>) => {
                    const page = await api.tagged(...args);

                    return { ...page, publications: page.publications.map(labelled) };
                },
                recent: async (...args: Parameters<Api['recent']>) => {
                    const page = await api.recent(...args);

                    return { ...page, publications: page.publications.map(labelled) };
                },
            };
        }),
    };

    return { api, state };
}

const granted: Me = { did: ALICE, grant: 'did:cid:grant', registry: 'BTC:mainnet' };
const under = (publication: Publication, grant: string): Publication => ({ ...publication, memeplex: { ...publication.memeplex!, grant } });
// The tooltip on the time of the reader's own post while an edit of it waits,
// which is the only sign that it does; and the time that carries it, if any.
const EDIT_WAITS = 'Waiting to be anchored. Until it is, others see this as it was.';
const editWaits = (root: ParentNode = document) => root.querySelector(`time[title="${EDIT_WAITS}"]`);
// Makes the node take each edit as the object's last version, as the service
// writes it: a body is stored and replaced by a reference to it. The versions
// are `op-edit-1`, `op-edit-2` and so on.
const nodeTakesEdits = ({ api, state }: ReturnType<typeof services>) => {
    vi.mocked(api.edit).mockImplementation(async (did, object) => {
        state.edited.push({ did, object });
        const { body, ...fields } = object;
        const versionId = `op-edit-${state.edited.length}`;
        const cid = `bafkrei${versionId.replace(/\W/g, '')}`;

        if (typeof body === 'string') {
            state.bodies[cid] = body;
        }
        state.unanchored[did] = {
            versionId,
            memeplex: {
                ...fields, kind: String(fields.kind), author: state.me!.did, grant: state.me!.grant,
                ...(typeof body === 'string' ? { content: { cid, type: 'text/markdown', bytes: body.length } } : {}),
            } as NonNullable<Publication['memeplex']>,
        };
    });
};

// A badge's button is named for what pressing it does, then its count.
const named = (name: string) => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(, \\d+)?$`);
// The boost count and each badge, as text.
const counted = () => [...document.querySelector('.respond > .reactions')!.children].map(each => each.textContent).join(' · ');

describe('signing in', () => {
    it('shows the challenge as a code and a link, and signs in when the user confirms who answered', async () => {
        const { api, state } = services();
        const login = vi.mocked(api.login);
        state.people[ALICE] = { name: 'Alice A.' };
        render(<App api={api} pollMs={10} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Sign in with your wallet' }));
        expect((await screen.findByRole('link', { name: 'Open in your wallet' })).getAttribute('href')).toBe('archon://auth?challenge=did%3Acid%3Achallenge');
        expect(screen.getByLabelText('Sign-in challenge')).toBeTruthy();
        await waitFor(() => expect(login).toHaveBeenCalledWith());

        // A wallet answers, and the page says who before it goes on.
        login.mockResolvedValue({ answered: ALICE });
        expect(await screen.findByText(ALICE)).toBeTruthy();
        // It is shown as an identity is, with its name, and not as a link away from the sign-in.
        const shown = (await screen.findByText('Alice A.')).closest('.identity')!;
        expect(shown.tagName).toBe('SPAN');
        expect(shown.querySelector('.avatar')).toBeTruthy();
        expect(screen.getByText(/Anyone can answer a sign-in challenge/)).toBeTruthy();
        expect(screen.queryByRole('heading', { name: /Timeline/ })).toBeNull();

        login.mockImplementation(async body => {
            if (body?.confirm === ALICE) {
                state.me = granted;
                return { did: ALICE };
            }
            return { answered: ALICE };
        });
        await user.click(screen.getByRole('button', { name: 'This is me' }));

        expect(await screen.findByRole('heading', { name: /Timeline/ })).toBeTruthy();
        expect(login).toHaveBeenCalledWith({ confirm: ALICE });
    });

    it('does not bring back an identity the user refused, from an answer about the old challenge', async () => {
        const { api } = services();
        vi.mocked(api.login).mockResolvedValue({ answered: BOB });
        let next!: (challenge: { challenge: string; link: string }) => void;
        render(<App api={api} pollMs={10} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Sign in with your wallet' }));
        await screen.findByText(BOB);
        vi.mocked(api.challenge).mockReturnValue(new Promise(answer => { next = answer; }));
        await user.click(screen.getByRole('button', { name: 'That is not me' }));
        await new Promise(wait => setTimeout(wait, 60));
        expect(screen.queryByText(BOB)).toBeNull();

        vi.mocked(api.login).mockResolvedValue({ waiting: true });
        next({ challenge: 'did:cid:second', link: 'archon://auth?challenge=did%3Acid%3Asecond' });
        expect((await screen.findByRole('link', { name: 'Open in your wallet' })).getAttribute('href')).toBe('archon://auth?challenge=did%3Acid%3Asecond');
    });

    it('asks for another challenge when the user says the answer is not theirs', async () => {
        const { api } = services();
        vi.mocked(api.login).mockResolvedValue({ answered: BOB });
        render(<App api={api} pollMs={10} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Sign in with your wallet' }));
        await user.click(await screen.findByRole('button', { name: 'That is not me' }));

        await waitFor(() => expect(api.challenge).toHaveBeenCalledTimes(2));
        expect(api.login).not.toHaveBeenCalledWith({ confirm: BOB });
    });

    it('takes a response pasted from a wallet', async () => {
        const { api, state } = services();
        render(<App api={api} pollMs={60_000} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Sign in with your wallet' }));
        await user.click(await screen.findByText('My wallet gave me a response to paste'));
        await user.type(screen.getByLabelText('Response'), 'did:cid:response');
        vi.mocked(api.login).mockImplementation(async () => { state.me = granted; return { did: ALICE }; });
        await user.click(screen.getByRole('button', { name: 'Sign in' }));

        expect(api.login).toHaveBeenCalledWith({ response: 'did:cid:response' });
        expect(await screen.findByRole('heading', { name: /Timeline/ })).toBeTruthy();
    });

    it('says why a sign-in failed and lets the user start over', async () => {
        const { api } = services();
        vi.mocked(api.login).mockRejectedValue(new ApiError(409, 'more than one identity answered this challenge; ask for another'));
        render(<App api={api} pollMs={10} />);

        await userEvent.setup().click(await screen.findByRole('button', { name: 'Sign in with your wallet' }));

        expect((await screen.findByRole('alert')).textContent).toMatch(/more than one identity answered/);
        expect(screen.getByRole('button', { name: 'Sign in with your wallet' })).toBeTruthy();
    });
});

describe('the grant', () => {
    it('shows the grant link to a user with no grant, and no way to publish', async () => {
        const { api } = services({ me: { did: ALICE, pending: [], link: 'archon://auth?grant=abc' } });
        render(<App api={api} />);

        expect((await screen.findByLabelText('Or copy the grant link') as HTMLInputElement).value).toBe('archon://auth?grant=abc');
        expect(screen.getByLabelText('Grant request')).toBeTruthy();
        expect(screen.queryByLabelText('Post')).toBeNull();
    });

    it('says why when the service can ask for no grant', async () => {
        const { api } = services({ me: { did: ALICE, pending: [], unavailable: 'this node supports no registry a grant may be made on' } });
        render(<App api={api} />);

        expect((await screen.findByRole('alert')).textContent).toMatch(/cannot be granted here: this node supports no registry/);
        expect(screen.queryByRole('button', { name: 'I have approved it' })).toBeNull();
        expect(screen.queryByLabelText('Grant request')).toBeNull();
    });

    it('copies the grant link, and says when it could not', async () => {
        const { api } = services({ me: { did: ALICE, pending: [], link: 'archon://auth?grant=abc' } });
        const user = userEvent.setup();
        const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
        render(<App api={api} />);

        await user.click(await screen.findByRole('button', { name: 'Copy grant link' }));
        expect(write).toHaveBeenCalledWith('archon://auth?grant=abc');
        expect((await screen.findByRole('status')).textContent).toMatch(/Copied/);

        write.mockRejectedValue(new Error('not allowed'));
        await user.click(screen.getByRole('button', { name: 'Copy grant link' }));
        await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Could not copy/));
    });

    it('copies a post\'s DID, and says the DID when it could not', async () => {
        const { api } = services({ me: granted, timeline: [post('did:cid:1', ALICE, 'First.'), post('did:cid:2', BOB, 'Second.')] });
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const user = userEvent.setup();
        const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
        render(<App api={api} />);

        // A post that is open has its own, another author's as the reader's.
        await user.click((await screen.findByText('Second.')).closest('article')!);
        await choose(user, 'Copy DID');
        expect(write).toHaveBeenCalledWith('did:cid:2');
        expect(within(document.querySelector('.more') as HTMLElement).getByRole('status').textContent).toMatch(/Copied/);

        write.mockRejectedValue(new Error('not allowed'));
        await user.click(screen.getByRole('button', { name: 'Back' }));
        await user.click((await screen.findByText('First.')).closest('article')!);
        await choose(user, 'Copy DID');
        await waitFor(() => expect(screen.getAllByRole('status').some(said => /Could not copy\. The DID is did:cid:1/.test(said.textContent ?? ''))).toBe(true));
        localStorage.clear();
    });

    it('copies the DID of a post that is open, and offers none for one that was withdrawn', async () => {
        const withdrawn = { ...post('did:cid:2', ALICE, 'Gone.'), state: 'withdrawn' as const };
        const { api } = services({ me: granted, timeline: [post('did:cid:1', ALICE, 'First.'), withdrawn] });
        const user = userEvent.setup();
        const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
        render(<App api={api} />);

        // What was withdrawn is not there to open.
        expect(await screen.findByText('Withdrawn')).toBeTruthy();
        expect(document.querySelectorAll('article.post.opens')).toHaveLength(1);
        await user.click(await toOpen());
        await choose(user, 'Copy DID');
        expect(write).toHaveBeenCalledWith('did:cid:1');
    });

    it('says that it is checking for the grant, and what it found and when, where none is found yet', async () => {
        const { api } = services({ me: { did: ALICE, pending: ['did:cid:grant'] } });
        render(<App api={api} />);
        const user = userEvent.setup();

        const button = await screen.findByRole('button', { name: 'Check again' }) as HTMLButtonElement;
        let answer = (_: Me) => {};

        expect(screen.queryByRole('status')).toBeNull();
        vi.mocked(api.me).mockImplementation(() => new Promise<Me>(resolve => { answer = resolve; }));
        await user.click(button);

        // While the service is asked, the button says so and cannot be pressed.
        expect(button.textContent).toBe('Checking…');
        expect(button.disabled).toBe(true);
        answer({ did: ALICE, pending: ['did:cid:grant'] });

        await waitFor(() => expect(button.textContent).toBe('Check again'));
        expect(button.disabled).toBe(false);
        expect(screen.getByRole('status').textContent).toMatch(/^Not anchored yet, as of .+\. A chain can take from minutes to hours\.$/);

        // What was found last stays while the service is asked again: a line
        // that went and came back would read as something missed.
        await user.click(button);
        expect(button.textContent).toBe('Checking…');
        expect(screen.getByRole('status').textContent).toMatch(/^Not anchored yet, as of /);
        answer({ did: ALICE, pending: ['did:cid:grant'] });
        await waitFor(() => expect(button.textContent).toBe('Check again'));
        expect(screen.getByRole('status').textContent).toMatch(/^Not anchored yet, as of /);

        // A check the service did not answer says why, and nothing of what was found.
        vi.mocked(api.me).mockRejectedValueOnce(new ApiError(502, 'the service did not answer'));
        await user.click(button);
        expect((await screen.findByRole('alert')).textContent).toContain('the service did not answer');
        expect(screen.queryByRole('status')).toBeNull();
        expect(button.disabled).toBe(false);

        // A reader who has approved nothing the service can see is told that.
        vi.mocked(api.me).mockResolvedValue({ did: ALICE, link: 'archon://auth?grant=did:cid:request' });
        await user.click(button);
        await user.click(await screen.findByRole('button', { name: 'I have approved it' }));
        expect((await screen.findByRole('status')).textContent).toMatch(/^No grant of yours was found, as of .+\.$/);

        // And one whose grant is found is shown what they came for.
        vi.mocked(api.me).mockResolvedValue(granted);
        await user.click(screen.getByRole('button', { name: 'I have approved it' }));
        expect(await screen.findByLabelText('Post')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'I have approved it' })).toBeNull();
    });

    it('says of the reader\'s grant that ended how and when, above the request for a new one', async () => {
        const at = '2026-11-02T12:00:00.000Z';
        const { api, state } = services({ me: { did: ALICE, pending: [], link: 'archon://auth?grant=did:cid:request', ended: { did: 'did:cid:grant', registry: 'BTC:mainnet', how: 'expired', at } } });
        const view = render(<App api={api} />);

        expect((await screen.findByText(/^Your grant to Memepool expired on /)).textContent).toBe(`Your grant to Memepool expired on ${new Date(at).toLocaleString()}.`);
        expect(screen.getByRole('button', { name: 'I have approved it' })).toBeTruthy();
        view.unmount();

        state.me = { did: ALICE, pending: ['did:cid:next'], link: 'archon://auth?grant=did:cid:request', ended: { did: 'did:cid:grant', registry: 'BTC:mainnet', how: 'ended', at } };
        render(<App api={api} />);

        expect((await screen.findByText(/^Your grant to Memepool was ended on /)).textContent).toBe(`Your grant to Memepool was ended on ${new Date(at).toLocaleString()}.`);
        expect(screen.getByText(/waiting to be anchored on its chain/)).toBeTruthy();
    });

    it('says nothing of an ended grant where the service names none', async () => {
        const { api } = services({ me: { did: ALICE, pending: [], link: 'archon://auth?grant=did:cid:request' } });
        render(<App api={api} />);

        await screen.findByRole('button', { name: 'I have approved it' });
        expect(screen.queryByText(/^Your grant to Memepool/)).toBeNull();
    });

    it('says a grant is waiting to be anchored, and checks again when asked', async () => {
        const { api, state } = services({ me: { did: ALICE, pending: ['did:cid:grant'], link: 'archon://auth?grant=abc' } });
        render(<App api={api} />);

        expect(await screen.findByText(/waiting to be anchored on its chain/)).toBeTruthy();
        state.me = granted;
        await userEvent.setup().click(screen.getByRole('button', { name: 'Check again' }));

        expect(await screen.findByLabelText('Post')).toBeTruthy();
        expect(screen.queryByText(/Let Memepool publish for you/)).toBeNull();
    });
});

describe('reading and publishing', () => {
    it('shows the user\'s posts and those of the authors they follow, and nobody else\'s', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({
            me: granted,
            timeline: [post('did:cid:1', ALICE, 'Mine.'), post('did:cid:2', BOB, 'Bob\'s.'), post('did:cid:3', 'did:cid:carol', 'Carol\'s.')],
        });
        render(<App api={api} />);

        expect(await screen.findByText('Mine.')).toBeTruthy();
        expect(screen.getByText('Bob\'s.')).toBeTruthy();
        expect(screen.queryByText('Carol\'s.')).toBeNull();
        expect(api.timeline).toHaveBeenCalledWith([ALICE, BOB], 0, POSTS, false);
    });

    it('publishes a post, and shows it as waiting until the indexer has it', async () => {
        const { api, state } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.type(await screen.findByLabelText('Post'), 'Every post is a DID.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));

        expect(state.published).toStrictEqual([{ kind: 'post', text: 'Every post is a DID.' }]);
        expect(await screen.findByTitle('Waiting to be anchored')).toBeTruthy();
        expect((screen.getByLabelText('Post') as HTMLTextAreaElement).value).toBe('');

        state.timeline = [post('did:cid:new1', ALICE, 'Every post is a DID.')];
        await user.click(screen.getByRole('button', { name: 'Refresh' }));

        await waitFor(() => expect(screen.queryByTitle('Waiting to be anchored')).toBeNull());
        expect(screen.getByText('Every post is a DID.')).toBeTruthy();
    });

    it('shows the newest post waiting to be anchored above the older ones', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.type(await screen.findByLabelText('Post'), 'First post.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        await screen.findByText('First post.');
        await user.type(screen.getByLabelText('Post'), 'Second post.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        await screen.findByText('Second post.');

        // The anchored timeline shows its newest first, so the waiting posts do too.
        const texts = screen.getAllByText(/First post\.|Second post\./).map(each => each.textContent);
        expect(texts.indexOf('Second post.')).toBeLessThan(texts.indexOf('First post.'));
    });

    it('says why a post was refused and keeps what was written', async () => {
        const { api } = services({ me: granted });
        vi.mocked(api.publish).mockRejectedValue(new ApiError(400, 'not a valid post: schema'));
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.type(await screen.findByLabelText('Post'), 'Too long.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));

        expect((await screen.findByRole('alert')).textContent).toBe('not a valid post: schema');
        expect((screen.getByLabelText('Post') as HTMLTextAreaElement).value).toBe('Too long.');
    });

    it('opens a thread and replies to the version of the post that is shown', async () => {
        const root = post('did:cid:1', BOB, 'A post.');
        const reply = post('did:cid:9', ALICE, 'A reply.');
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [root] });
        vi.mocked(api.thread).mockResolvedValue([{ publication: reply, depth: 1 }]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        expect(await screen.findByText('A reply.')).toBeTruthy();
        expect(api.thread).toHaveBeenCalledWith('did:cid:1');

        await user.type(screen.getByLabelText('Reply'), 'Another.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));

        expect(state.published).toStrictEqual([{ kind: 'reply', target: 'did:cid:1', targetVersion: 'op-did:cid:1', text: 'Another.' }]);
        expect(await screen.findByTitle('Waiting to be anchored')).toBeTruthy();

        await user.click(screen.getByRole('button', { name: 'Back' }));
        expect(await screen.findByRole('heading', { name: /Timeline/ })).toBeTruthy();
        // A reply waits in its thread, not in the timeline.
        expect(screen.queryByText('Another.')).toBeNull();
    });

    it('lets the user withdraw their own post, wherever it is held, and not another author\'s', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({
            me: { ...granted, others: ['did:cid:second'] },
            timeline: [
                under(post('did:cid:1', ALICE, 'Mine.'), 'did:cid:grant'),
                post('did:cid:2', BOB, 'Bob\'s.'),
                under(post('did:cid:3', ALICE, 'Under my other grant.'), 'did:cid:second'),
                under(post('did:cid:4', ALICE, 'Through another client.'), 'did:cid:elsewhere'),
            ],
        });
        render(<App api={api} />);
        const user = userEvent.setup();

        // Each is opened, and what it offers is looked at.
        const offers = async (text: string) => {
            await user.click((await screen.findByText(text)).closest('article')!);
            const names = await offered(user);

            await user.click(screen.getByRole('button', { name: 'Back' }));

            return names.includes('Withdraw');
        };

        expect(await offers('Under my other grant.')).toBe(true);
        // Held by another site, it is withdrawn by continuing it here.
        expect(await offers('Through another client.')).toBe(true);
        expect(await offers('Bob\'s.')).toBe(false);
        // Nothing listed is withdrawn from the list.
        await screen.findByText('Mine.');
        expect(screen.queryByRole('button', { name: 'Withdraw' })).toBeNull();

        // The indexer shows the post until its withdrawal is anchored.
        vi.mocked(api.withdraw).mockResolvedValue(undefined);
        await user.click(screen.getByText('Mine.').closest('article')!);
        await choose(user, 'Withdraw');

        expect(api.withdraw).toHaveBeenCalledWith('did:cid:1');
        // The reader is back where the post was listed, and it is gone from there.
        expect(await screen.findByRole('heading', { name: /Timeline/ })).toBeTruthy();
        await screen.findByText('Bob\'s.');
        expect(screen.queryByText('Mine.')).toBeNull();
        expect(screen.queryByText('Withdrawn')).toBeNull();
    });

    it('keeps follows in the current feed at the service, and not in the browser', async () => {
        const { api, state } = services({ me: granted, timeline: [post('did:cid:2', BOB, 'Bob\'s.')] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByRole('heading', { name: /Timeline/ });
        expect(screen.queryByText('Bob\'s.')).toBeNull();

        // An author is followed by their DID on the feed's page.
        await user.click(await screen.findByRole('link', { name: 'Edit feed' }));
        await user.type(await screen.findByLabelText('Follow an author'), BOB);
        await user.click(screen.getByRole('button', { name: 'Follow' }));
        await user.click(screen.getByRole('link', { name: 'Memepool' }));

        expect(await screen.findByText('Bob\'s.')).toBeTruthy();
        expect(api.saveFeed).toHaveBeenLastCalledWith(state.feeds[0].did, homeOf([BOB]), 'v1');
        expect(state.feeds[0].feed!.follows).toStrictEqual([BOB]);

        await user.click(screen.getByRole('link', { name: 'Edit feed' }));
        await user.click(await screen.findByRole('button', { name: 'Remove' }));
        await user.click(screen.getByRole('link', { name: 'Memepool' }));
        await waitFor(() => expect(screen.queryByText('Bob\'s.')).toBeNull());
        expect(state.feeds[0].feed!.follows).toStrictEqual([]);
        expect(localStorage.getItem('memepool.follows')).toBeNull();
    });

    it('follows an author by address, storing the DID the address\'s domain gives', async () => {
        const { api, state } = services({ me: granted, timeline: [post('did:cid:2', BOB, 'Bob\'s.')] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('link', { name: 'Edit feed' }));
        const input = await screen.findByLabelText('Follow an author');

        // An address nobody is found for is not followed, and the user is told.
        vi.mocked(api.addressOwner).mockResolvedValueOnce(undefined);
        await user.type(input, 'nobody@example.org');
        await user.click(screen.getByRole('button', { name: 'Follow' }));
        expect((await screen.findByRole('alert')).textContent).toBe('No DID found for nobody@example.org.');
        expect(state.feeds[0].feed!.follows).toStrictEqual([]);

        // The user's own address is not followed either.
        vi.mocked(api.addressOwner).mockResolvedValueOnce(granted.did);
        await user.clear(input);
        expect(screen.queryByRole('alert')).toBeNull();
        await user.type(input, 'me@example.org');
        await user.click(screen.getByRole('button', { name: 'Follow' }));
        expect((await screen.findByRole('alert')).textContent).toBe('me@example.org is you.');

        // An address is looked up in lower case, and the DID it gives is followed.
        vi.mocked(api.addressOwner).mockResolvedValueOnce(BOB);
        await user.clear(input);
        await user.type(input, ' Bob@Example.org ');
        await user.click(screen.getByRole('button', { name: 'Follow' }));
        await waitFor(() => expect(state.feeds[0].feed!.follows).toStrictEqual([BOB]));
        expect(api.addressOwner).toHaveBeenLastCalledWith('bob@example.org');
        expect((input as HTMLInputElement).value).toBe('');

        // What is neither a DID nor an address can't be followed.
        await user.type(input, 'bob');
        expect((screen.getByRole('button', { name: 'Follow' }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('says a lookup that failed could not be made, and takes no typing while one is under way', async () => {
        const { api, state } = services({ me: granted, timeline: [post('did:cid:2', BOB, 'Bob\'s.')] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('link', { name: 'Edit feed' }));
        const input = await screen.findByLabelText('Follow an author') as HTMLInputElement;

        vi.mocked(api.addressOwner).mockRejectedValueOnce(new Error('the service answered 502'));
        await user.type(input, 'bob@example.org');
        await user.click(screen.getByRole('button', { name: 'Follow' }));
        expect((await screen.findByRole('alert')).textContent).toBe('bob@example.org could not be looked up.');

        let answer!: (did: string) => void;
        vi.mocked(api.addressOwner).mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
        await user.click(screen.getByRole('button', { name: 'Follow' }));
        await waitFor(() => expect(input.disabled).toBe(true));
        answer(BOB);
        await waitFor(() => expect(state.feeds[0].feed!.follows).toStrictEqual([BOB]));
        expect(input.disabled).toBe(false);
    });

    it('reads older publications a page at a time', async () => {
        const { api } = services({ me: granted, timeline: Array.from({ length: 60 }, (_, index) => post(`did:cid:p${index}`, ALICE, `Post ${index}.`)) });
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByText('Post 49.')).toBeTruthy();
        expect(screen.queryByText('Post 50.')).toBeNull();

        await user.click(screen.getByRole('button', { name: 'Older' }));

        expect(await screen.findByText('Post 59.')).toBeTruthy();
        expect(screen.getByText('Post 0.')).toBeTruthy();
        expect(api.timeline).toHaveBeenLastCalledWith([ALICE], 50, POSTS, false);
        expect(screen.queryByRole('button', { name: 'Older' })).toBeNull();
    });

    it('does not show an author\'s posts from a read that finished after they were unfollowed', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted });
        let late!: (page: { total: number; publications: Publication[] }) => void;
        vi.mocked(api.timeline).mockImplementation(authors => (authors!.includes(BOB)
            ? new Promise(answer => { late = answer; })
            : Promise.resolve({ total: 0, publications: [] })));
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('link', { name: 'Edit feed' }));
        await user.click(await screen.findByRole('button', { name: 'Remove' }));
        await user.click(screen.getByRole('link', { name: 'Memepool' }));
        await waitFor(() => expect(api.timeline).toHaveBeenLastCalledWith([ALICE], 0, POSTS, false));
        late({ total: 1, publications: [post('did:cid:2', BOB, 'Bob\'s.')] });

        expect(await screen.findByText('Nothing here yet.')).toBeTruthy();
        expect(screen.queryByText('Bob\'s.')).toBeNull();
    });

    it('shows a reply as published once its thread has it', async () => {
        const root = post('did:cid:1', ALICE, 'A post.');
        const { api } = services({ me: granted, timeline: [root] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.type(await screen.findByLabelText('Reply'), 'A reply.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        expect(await screen.findByTitle('Waiting to be anchored')).toBeTruthy();

        vi.mocked(api.thread).mockResolvedValue([{ publication: post('did:cid:new1', ALICE, 'A reply.'), depth: 1 }]);
        await user.click(screen.getByRole('button', { name: 'Refresh' }));

        await waitFor(() => expect(screen.queryByTitle('Waiting to be anchored')).toBeNull());
        expect(screen.getAllByText('A reply.')).toHaveLength(1);
    });

    it('does not take what is typed while a post is being published', async () => {
        const { api } = services({ me: granted });
        let done!: (did: string) => void;
        vi.mocked(api.publish).mockReturnValue(new Promise(answer => { done = answer; }));
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.type(await screen.findByLabelText('Post'), 'One.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));

        expect((screen.getByLabelText('Post') as HTMLTextAreaElement).disabled).toBe(true);
        done('did:cid:new1');
        await waitFor(() => expect((screen.getByLabelText('Post') as HTMLTextAreaElement).disabled).toBe(false));
    });

    it('stays signed in, and says so, when the service does not sign the reader out', async () => {
        const { api } = services({ me: granted });
        vi.mocked(api.logout).mockRejectedValue(new ApiError(502, 'the service could not answer'));
        render(<App api={api} />);

        await signOutFrom(userEvent.setup());

        expect((await screen.findByRole('alert')).textContent).toMatch(/still signed in/);
        expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy();
    });

    it('stays signed out when an answer about who was signed in arrives afterwards', async () => {
        const waitingForGrant: Me = { did: ALICE, pending: ['did:cid:grant'], link: 'archon://auth?grant=abc' };
        const { api } = services({ me: waitingForGrant });
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText(/waiting to be anchored on its chain/);
        let late!: (me: Me) => void;
        vi.mocked(api.me).mockReturnValue(new Promise(answer => { late = answer; }));
        await user.click(screen.getByRole('button', { name: 'Check again' }));
        await signOutFrom(user);
        await screen.findByRole('button', { name: 'Sign in with your wallet' });

        late(granted);
        await new Promise(wait => setTimeout(wait, 50));

        expect(screen.getByRole('button', { name: 'Sign in with your wallet' })).toBeTruthy();
        expect(screen.queryByLabelText('Post')).toBeNull();
    });

    it('shows the next reader nothing the last one was waiting on', async () => {
        const { api, state } = services({ me: granted });
        render(<App api={api} pollMs={60_000} />);
        const user = userEvent.setup();

        await user.type(await screen.findByLabelText('Post'), 'Alice\'s draft.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        expect(await screen.findByTitle('Waiting to be anchored')).toBeTruthy();

        await signOutFrom(user);
        await screen.findByRole('button', { name: 'Sign in with your wallet' });
        vi.mocked(api.login).mockImplementation(async () => { state.me = { did: BOB, grant: 'did:cid:g2', registry: 'BTC:mainnet' }; return { did: BOB }; });
        await user.click(screen.getByRole('button', { name: 'Sign in with your wallet' }));
        await user.click(await screen.findByText('My wallet gave me a response to paste'));
        await user.type(screen.getByLabelText('Response'), 'did:cid:response');
        await user.click(screen.getByRole('button', { name: 'Sign in' }));

        // Signed in again at the settings page, where the last reader signed out.
        await screen.findByRole('heading', { name: 'Settings' });
        await user.click(screen.getByRole('link', { name: 'Memepool' }));
        await screen.findByRole('heading', { name: /Timeline/ });
        expect(screen.queryByText('Alice\'s draft.')).toBeNull();
    });

    it('reads the rest, each publication once, when a post arrived between two reads', async () => {
        const all = Array.from({ length: 120 }, (_, index) => post(`did:cid:p${index}`, ALICE, `Post ${index}.`));
        const { api, state } = services({ me: granted, timeline: all });
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('Post 49.');
        // The next page begins one publication early: with the last one already shown.
        state.timeline = [post('did:cid:newest', ALICE, 'Newest.'), ...all];
        await user.click(screen.getByRole('button', { name: 'Older' }));
        await screen.findByText('Post 98.');
        expect(screen.getAllByText('Post 49.')).toHaveLength(1);
        expect(screen.queryByText('Post 99.')).toBeNull();

        await user.click(screen.getByRole('button', { name: 'Older' }));
        expect(await screen.findByText('Post 119.')).toBeTruthy();
        expect(api.timeline).toHaveBeenLastCalledWith([ALICE], 100, POSTS, false);
        expect(screen.queryByRole('button', { name: 'Older' })).toBeNull();
    });

    it('keeps a reader signed in, with the way to sign out, when a check of who they are fails', async () => {
        const { api } = services({ me: { did: ALICE, pending: ['did:cid:grant'], link: 'archon://auth?grant=abc' } });
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText(/waiting to be anchored on its chain/);
        vi.mocked(api.me).mockRejectedValue(new ApiError(502, 'the service could not answer'));
        await user.click(screen.getByRole('button', { name: 'Check again' }));

        expect((await screen.findByRole('alert')).textContent).toBe('the service could not answer');
        expect(screen.getByRole('link', { name: 'Settings' })).toBeTruthy();
    });

    it('does not show the next reader a post of the last one\'s that was accepted after they signed out', async () => {
        const { api, state } = services({ me: granted });
        let accepted!: (did: string) => void;
        vi.mocked(api.publish).mockReturnValue(new Promise(answer => { accepted = answer; }));
        render(<App api={api} pollMs={60_000} />);
        const user = userEvent.setup();

        await user.type(await screen.findByLabelText('Post'), 'Alice\'s words.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        await signOutFrom(user);
        // Its draft is kept until the post is published.
        await user.click(await screen.findByRole('button', { name: 'Discard them' }));
        await screen.findByRole('button', { name: 'Sign in with your wallet' });

        state.me = { did: BOB, grant: 'did:cid:g2', registry: 'BTC:mainnet' };
        vi.mocked(api.login).mockResolvedValue({ did: BOB });
        await user.click(screen.getByRole('button', { name: 'Sign in with your wallet' }));
        await user.click(await screen.findByText('My wallet gave me a response to paste'));
        await user.type(screen.getByLabelText('Response'), 'did:cid:response');
        await user.click(screen.getByRole('button', { name: 'Sign in' }));
        await screen.findByRole('heading', { name: 'Settings' });
        await user.click(screen.getByRole('link', { name: 'Memepool' }));
        await screen.findByRole('heading', { name: /Timeline/ });

        accepted('did:cid:late');
        await new Promise(wait => setTimeout(wait, 50));

        expect(screen.queryByText('Alice\'s words.')).toBeNull();
        expect(screen.queryByTitle('Waiting to be anchored')).toBeNull();
    });

    it('asks for one challenge at a time', async () => {
        const { api } = services();
        vi.mocked(api.challenge).mockReturnValue(new Promise(() => undefined));
        render(<App api={api} />);
        const user = userEvent.setup();
        const button = await screen.findByRole('button', { name: 'Sign in with your wallet' });

        await user.click(button);
        await user.click(button);

        expect(api.challenge).toHaveBeenCalledTimes(1);
        expect((button as HTMLButtonElement).disabled).toBe(true);
    });

    it('says what an entry is when it has no text of its own to show', async () => {
        const { api } = services({
            me: granted,
            timeline: [
                { ...post('did:cid:1', ALICE, ''), memeplex: { kind: 'post', author: ALICE, content: { cid: 'bafy' } } },
                { ...post('did:cid:2', ALICE, ''), memeplex: { kind: 'paper', author: ALICE, title: 'On DIDs', summary: 'A summary.', content: { cid: 'bafy' } } },
            ],
        });
        render(<App api={api} />);
        const user = userEvent.setup();

        // A list shows what an entry says of itself, and reads no body.
        expect(await screen.findByText('Open it to read the full text.')).toBeTruthy();
        await user.click(screen.getByRole('tab', { name: 'Papers' }));
        expect(await screen.findByText('On DIDs')).toBeTruthy();
        expect(screen.getByText('A summary.')).toBeTruthy();
        expect(screen.queryByText('Open it to read the full text.')).toBeNull();
        expect(api.body).not.toHaveBeenCalled();
    });

    it('shows a listed article\'s summary, or the excerpt the indexer gives, beside the first image its body embeds', async () => {
        const image = { did: 'did:cid:bagaaierafigure', version: 'bagaaierafigureversion', words: 'A figure' };
        const titled = (did: string, more: Record<string, unknown>, preview?: Record<string, unknown>) => ({
            ...post(did, ALICE, ''),
            memeplex: { kind: 'post', author: ALICE, title: `Title ${did}`, content: { cid: 'bafy' }, ...more },
            ...(preview ? { preview } : {}),
        });
        const { api, state } = services({
            me: granted,
            timeline: [
                titled('did:cid:1', { summary: 'Its own summary.' }, { excerpt: 'Not shown over a summary.', image }),
                titled('did:cid:2', {}, { excerpt: 'An excerpt of *plain* text <b>as given</b>.' }),
                titled('did:cid:3', {}, { image: { version: 'bagaaierashortversion', words: 'Short' } }),
                titled('did:cid:4', {}, { image: { did: 'did:cid:bagaaierafile', version: 'bagaaierafileversion', words: 'A file' } }),
            ],
        });
        state.fileAssets['did:cid:bagaaierafile bagaaierafileversion'] = { cid: 'bafyfile', filename: 'data.csv', type: 'text/csv', bytes: 10 };
        state.owners.bagaaierashortversion = 'did:cid:bagaaierashort';
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('tab', { name: 'Articles' }));
        const entry = async (did: string) => (await screen.findByText(`Title ${did}`)).closest('.post') as HTMLElement;

        // A summary is shown when there is one, and the image beside it.
        const first = await entry('did:cid:1');
        expect(within(first).getByText('Its own summary.')).toBeTruthy();
        expect(within(first).queryByText('Not shown over a summary.')).toBeNull();
        const thumb = await within(first).findByRole('img', { name: 'A figure' });
        expect(thumb.getAttribute('src')).toBe(`/memepool/api/v1/images/${encodeURIComponent(image.did)}?versionId=${image.version}`);
        expect(thumb.getAttribute('loading')).toBe('lazy');
        // An excerpt is plain text, shown as it is.
        const second = await entry('did:cid:2');
        expect(within(second).getByText('An excerpt of *plain* text <b>as given</b>.')).toBeTruthy();
        expect(within(second).queryByText('Open it to read the full text.')).toBeNull();
        // A short-form embed is found through the node.
        const third = await entry('did:cid:3');
        expect((await within(third).findByRole('img', { name: 'Short' })).getAttribute('src')).toContain(encodeURIComponent('did:cid:bagaaierashort'));
        // An embed that is no image shows nothing, and with nothing else to show the entry says so.
        const fourth = await entry('did:cid:4');
        await waitFor(() => expect(api.fileAsset).toHaveBeenCalledWith('did:cid:bagaaierafile', 'bagaaierafileversion'));
        expect(await within(fourth).findByText('Open it to read the full text.')).toBeTruthy();
        expect(within(fourth).queryByRole('img')).toBeNull();
        expect(api.body).not.toHaveBeenCalled();
    });

    it('shows a reader as signed in, with the way to sign out, when the read after signing in fails', async () => {
        const { api } = services();
        vi.mocked(api.login).mockResolvedValue({ did: ALICE });
        vi.mocked(api.me).mockResolvedValueOnce(undefined).mockRejectedValue(new ApiError(502, 'the service could not answer'));
        render(<App api={api} pollMs={60_000} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Sign in with your wallet' }));
        await user.click(await screen.findByText('My wallet gave me a response to paste'));
        await user.type(screen.getByLabelText('Response'), 'did:cid:response');
        await user.click(screen.getByRole('button', { name: 'Sign in' }));

        expect(await screen.findByRole('link', { name: 'Settings' })).toBeTruthy();
        expect((await screen.findAllByRole('alert'))[0].textContent).toBe('the service could not answer');
    });

    it('makes one check of the grant at a time', async () => {
        const waitingForGrant: Me = { did: ALICE, pending: ['did:cid:grant'], link: 'archon://auth?grant=abc' };
        const { api } = services({ me: waitingForGrant });
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText(/waiting to be anchored on its chain/);
        let first!: (me: Me) => void;
        const asked = vi.mocked(api.me).mock.calls.length;

        vi.mocked(api.me).mockReturnValueOnce(new Promise(answer => { first = answer; }));
        const button = screen.getByRole('button', { name: 'Check again' });

        await user.click(button);
        await user.click(button);
        expect(vi.mocked(api.me).mock.calls.length).toBe(asked + 1);

        first(granted);
        expect(await screen.findByLabelText('Post')).toBeTruthy();
    });

    it('shows the reader the grant it publishes under on the settings page: what it allows, its registry and when it expires', async () => {
        const { api } = services({ me: { ...granted, held: [{ did: 'did:cid:grant', registry: 'BTC:mainnet' }] } });
        render(<App api={api} />);

        // Nothing about the grant is shown outside the settings page.
        await screen.findByRole('heading', { name: /Timeline/ });
        expect(screen.queryByText(/Publishing on/)).toBeNull();

        const shown = await grantShown();

        // Nothing is said of an expiry there is none of.
        expect(within(shown).getByText(/^Publishing on BTC:mainnet/)).toBeTruthy();
        expect(within(shown).queryByRole('status')).toBeNull();
        expect([...shown.querySelectorAll('li')].map(each => each.textContent)).toStrictEqual([
            'Post, boost, and write articles and papers', 'Reply and review', 'Rate', 'Tag and like', 'Publish feeds', 'Publish collections',
        ]);
        const said = (term: string) => [...shown.querySelectorAll('dt')].find(each => each.textContent === term)?.nextElementSibling?.textContent;

        expect(said('Expires')).toBe('Never');
        expect(said('Registry')).toMatch(/^BTC:mainnet/);
        expect(within(shown).getByTitle('did:cid:grant')).toBeTruthy();
        expect(within(shown).getByText('Change or revoke it in your wallet, under Auth, in Grants.')).toBeTruthy();
        expect(within(shown).queryByText(/not allow is not offered/)).toBeNull();
        // Nothing here changes the grant.
        expect(within(shown).getAllByRole('button').map(each => each.textContent)).toStrictEqual(['Copy grant DID']);
    });

    it('says of a grant what it no longer allows, where it was narrowed', async () => {
        const { api } = services({ me: { ...granted, actions: ['memeplex:post', 'memeplex:rate'], held: [
            { did: 'did:cid:grant', registry: 'BTC:mainnet', actions: ['memeplex:post', 'memeplex:rate'], narrowed: ['memeplex:reply', 'memeplex:tag'] },
        ] } });
        render(<App api={api} />);

        const shown = await grantShown();

        expect(within(shown).getByText(/^No longer allows/).textContent).toBe('No longer allows: Reply and review, Tag and like');
    });

    it('says nothing of what a grant no longer allows where it was never narrowed', async () => {
        const { api } = services({ me: { ...granted, actions: ['memeplex:post'], held: [{ did: 'did:cid:grant', registry: 'BTC:mainnet', actions: ['memeplex:post'] }] } });
        render(<App api={api} />);

        const shown = await grantShown();

        expect(within(shown).queryByText(/No longer allows/)).toBeNull();
    });

    it('shows each of several grants with what it allows, its own registry and its own end', async () => {
        const soon = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
        const { api } = services({ me: {
            ...granted, others: ['did:cid:second'], actions: ['memeplex:post', 'did:cid:a?versionId=b', 'did:cid:c?versionId=d', 'did:cid:e?versionId=f', 'memeplex:rate'],
            held: [
                { did: 'did:cid:grant', registry: 'BTC:mainnet', actions: ['memeplex:post', 'did:cid:a?versionId=b', 'did:cid:c?versionId=d', 'did:cid:e?versionId=f'] },
                { did: 'did:cid:second', registry: 'ETH:mainnet', actions: ['memeplex:rate'], expiresAt: soon },
            ],
        } });
        render(<App api={api} />);

        const shown = await grantShown();

        expect(within(shown).getByText(/^Publishing on BTC:mainnet and ETH:mainnet/)).toBeTruthy();
        const [first, second] = ['Grant 1', 'Grant 2'].map(name => within(shown).getByRole('region', { name, hidden: true }));
        const said = (of: HTMLElement, term: string) => [...of.querySelectorAll('dt')].find(each => each.textContent === term)?.nextElementSibling?.textContent;

        // An action the pages have no words for is shown as it is written.
        expect([...first.querySelectorAll('li')].map(each => each.textContent)).toStrictEqual([
            'Post, boost, and write articles and papers', 'did:cid:a?versionId=b', 'did:cid:c?versionId=d', 'did:cid:e?versionId=f',
        ]);
        expect(said(first, 'Registry')).toMatch(/^BTC:mainnet/);
        expect(said(first, 'Expires')).toBe('Never');
        expect([...second.querySelectorAll('li')].map(each => each.textContent)).toStrictEqual(['Rate']);
        expect(said(second, 'Registry')).toMatch(/^ETH:mainnet/);
        expect(said(second, 'Expires')).toMatch(/Change it in your wallet/);
        expect(within(shown).getByRole('status').textContent).toBe('A grant expires soon');
        // Replying and tagging are in neither, however many actions there are.
        expect(within(shown).getByText('What your grants do not allow is not offered here.')).toBeTruthy();
        expect(within(shown).getByText(/by 2 grants/)).toBeTruthy();
    });

    it('asks for the grants anew when the reader comes back to the page, and says of one that has ended that it has', async () => {
        const ended = new Date(Date.now() - 60_000).toISOString();
        const { api, state } = services({ me: { ...granted, held: [{ did: 'did:cid:grant', registry: 'BTC:mainnet', expiresAt: ended }] } });
        render(<App api={api} />);

        const shown = await grantShown();

        expect(within(shown).getByRole('status', { hidden: true }).textContent).toBe('A grant has expired');
        expect(within(shown).getByText(/It has expired, and nothing more is published under it/)).toBeTruthy();

        // The page listens for the reader coming back from an effect, which
        // runs after the page is drawn.
        await act(async () => {});

        // Narrowed in the wallet while the page was out of sight.
        const asked = vi.mocked(api.me).mock.calls.length;

        state.me = { ...granted, actions: ['memeplex:post'], held: [{ did: 'did:cid:grant', registry: 'BTC:mainnet', actions: ['memeplex:post'] }] };
        document.dispatchEvent(new Event('visibilitychange'));

        await waitFor(() => expect(vi.mocked(api.me).mock.calls.length).toBe(asked + 1));
        await waitFor(() => expect([...shown.querySelectorAll('li')].map(each => each.textContent)).toStrictEqual(['Post, boost, and write articles and papers']));
        expect(within(shown).queryByRole('status', { hidden: true })).toBeNull();
        expect(screen.queryByRole('button', { name: named('Thumb up') })).toBeNull();
    });

    it('asks for the grants anew when one comes to within a week of its end', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        try {
            const week = 7 * 24 * 60 * 60 * 1000;
            const { api } = services({ me: { ...granted, held: [{ did: 'did:cid:grant', registry: 'BTC:mainnet', expiresAt: new Date(Date.now() + week + 60_000).toISOString() }] } });
            window.history.replaceState(null, '', pathOf({ settings: true }));
            render(<App api={api} />);

            const shown = await vi.waitFor(() => screen.getByRole('region', { name: 'Your grant' }));
            const asked = vi.mocked(api.me).mock.calls.length;

            expect(within(shown).queryByRole('status', { hidden: true })).toBeNull();
            await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });

            expect(vi.mocked(api.me).mock.calls.length).toBe(asked + 1);
            expect(within(shown).getByRole('status', { hidden: true }).textContent).toBe('A grant expires soon');
        }
        finally {
            vi.useRealTimers();
        }
    });

    it('asks for the grants anew at the end of a grant that was made long after the page was opened', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        try {
            const { api } = services({ me: { did: ALICE, link: 'archon://auth?grant=did:cid:request' } });
            render(<App api={api} />);

            const approved = await vi.waitFor(() => screen.getByRole('button', { name: 'I have approved it' }));

            // An hour later the reader approves a grant that lasts ten minutes.
            await act(async () => { await vi.advanceTimersByTimeAsync(60 * 60_000); });
            vi.mocked(api.me).mockResolvedValue({ ...granted, held: [{ did: 'did:cid:grant', registry: 'BTC:mainnet', expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() }] });
            await act(async () => { fireEvent.click(approved); });
            await vi.waitFor(() => expect(screen.getByLabelText('Post')).toBeTruthy());

            const asked = vi.mocked(api.me).mock.calls.length;

            await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000 + 1000); });
            expect(vi.mocked(api.me).mock.calls.length).toBeGreaterThan(asked);
        }
        finally {
            vi.useRealTimers();
        }
    });

    it('shows no grant to someone who has none, or who has not signed in', async () => {
        const waiting = services({ me: { did: ALICE, link: 'archon://auth?grant=did:cid:request' } });
        const view = render(<App api={waiting.api} />);

        await screen.findByRole('button', { name: 'I have approved it' });
        expect(screen.queryByText(/^Publishing on/)).toBeNull();
        view.unmount();

        const { api, state } = services({ timeline: [post('did:cid:1', BOB, 'From Bob.')] });
        state.known['did:cid:1'] = state.timeline[0];
        window.history.replaceState(null, '', '/p/did:cid:1');
        render(<App api={api} />);
        await screen.findByText('From Bob.');
        expect(screen.queryByText(/^Publishing on/)).toBeNull();
    });

    it('signs out', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);

        await signOutFrom(userEvent.setup());

        expect(api.logout).toHaveBeenCalled();
        expect(await screen.findByRole('button', { name: 'Sign in with your wallet' })).toBeTruthy();
    });
});

describe('responding to a post', () => {
    const root = under(post('did:cid:1', BOB, 'A post.'), 'did:cid:bobs');
    const about = { target: 'did:cid:1', targetVersion: 'op-did:cid:1' };

    async function opened(start: Parameters<typeof services>[0] = {}) {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const made = services({ me: granted, timeline: [root], ...start });
        const view = render(<App api={made.api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await screen.findByRole('button', { name: 'Boost' });

        return { ...made, view, user };
    }

    it('shows what others have made of it', async () => {
        const made = services({ me: granted, timeline: [root] });
        made.state.responses = {
            boosts: [post('did:cid:b1', ALICE, ''), post('did:cid:b2', BOB, '')],
            tags: [{ tag: 'cryptography', authors: [ALICE, BOB] }, { tag: '❤️', authors: [BOB] }],
        };
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        render(<App api={made.api} />);

        await userEvent.setup().click(await toOpen());

        expect(await screen.findByText(/^2 boosts$/)).toBeTruthy();
        expect(screen.getByText(/cryptography 2/)).toBeTruthy();
        expect(made.api.responses).toHaveBeenCalledWith('did:cid:1');
    });

    it('shows each tag as a badge that adds the tag when pressed, and removes it when pressed again', async () => {
        const made = services({ me: granted, timeline: [root] });
        made.state.responses = { boosts: [], tags: [{ tag: 'cryptography', authors: [BOB] }, { tag: '👍', authors: [BOB] }] };
        made.state.people[BOB] = { name: 'Bob B.' };
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        render(<App api={made.api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());

        const badge = await screen.findByRole('button', { name: 'Add tag cryptography, 1' });

        expect(badge.textContent).toBe('cryptography 1');
        expect(badge.getAttribute('aria-pressed')).toBe('false');
        // The tooltip names who applied the tag: a shortened DID, and the name once the badge is pointed at.
        expect(badge.title).toBe(short(BOB));
        await user.hover(badge);
        await waitFor(() => expect(badge.title).toBe(`Bob B. (${short(BOB)})`));
        // A reaction someone else made is offered by its badge, and not a second time below.
        expect(screen.getAllByRole('button', { name: named('Thumb up') })).toHaveLength(1);

        await user.click(badge);
        await waitFor(() => expect(made.api.publish).toHaveBeenCalledWith(expect.objectContaining({ kind: 'tag', tag: 'cryptography' })));

        const mine = await screen.findByRole('button', { name: 'Remove tag cryptography, 2' });

        expect(mine.getAttribute('aria-pressed')).toBe('true');
        expect(mine.className).toContain('mine');
        await waitFor(() => expect((mine as HTMLButtonElement).disabled).toBe(false));
        await user.click(mine);
        await waitFor(() => expect(made.api.withdraw).toHaveBeenCalled());
        expect(await screen.findByRole('button', { name: 'Add tag cryptography, 1' })).toBeTruthy();
    });

    it('shows badges that cannot be pressed to a user with no grant', async () => {
        const made = services({ me: { did: ALICE }, timeline: [root] });
        made.state.responses = { boosts: [], tags: [{ tag: 'cryptography', authors: [BOB] }, { tag: 'mine', authors: [ALICE] }] };
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        render(<App api={made.api} />);

        await userEvent.setup().click(await toOpen());

        const badge = await screen.findByText('cryptography 1');

        expect(badge.tagName).toBe('SPAN');
        expect(badge.className).toBe('tag');
        // The user's own tag stays highlighted where it cannot be pressed.
        expect(screen.getByText('mine 1').className).toBe('tag mine');
        expect(screen.queryByRole('button', { name: /cryptography/ })).toBeNull();
    });

    it('names at most ten of a badge\'s authors in its tooltip, and counts the rest', async () => {
        const authors = Array.from({ length: 12 }, (_, at) => `did:cid:bagaaieraauthor${String(at).padStart(2, '0')}xxxxxxxxxxxxxxxxxxxx`);
        const made = services({ me: { did: ALICE }, timeline: [root] });
        made.state.responses = { boosts: [], tags: [{ tag: 'popular', authors }] };
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        render(<App api={made.api} />);

        await userEvent.setup().click(await toOpen());

        const badge = await screen.findByText('popular 12');

        expect(badge.title).toBe(`${authors.slice(0, 10).map(short).join(', ')} and 2 more`);
    });

    // What the reader made of a post is theirs to take back: each is an object they withdraw.
    describe('taking a response back', () => {
        const mine = (did: string, more: Record<string, unknown> = {}) => under({ ...post(did, ALICE, ''), memeplex: { kind: 'post', author: ALICE, ...about, ...more } }, 'did:cid:grant');
        const made = () => ({
            boosts: [mine('did:cid:b1'), under(post('did:cid:b2', BOB, ''), 'did:cid:bobs')],
            tags: [
                { tag: 'cryptography', authors: [ALICE, BOB], applied: [{ did: 'did:cid:t1', author: ALICE, grant: 'did:cid:grant' }, { did: 'did:cid:t2', author: BOB, grant: 'did:cid:bobs' }] },
                { tag: '❤️', authors: [ALICE], applied: [{ did: 'did:cid:l1', author: ALICE, grant: 'did:cid:grant' }] },
                { tag: '👍', authors: [ALICE], applied: [{ did: 'did:cid:u1', author: ALICE, grant: 'did:cid:grant' }] },
                { tag: 'theirs', authors: [BOB], applied: [{ did: 'did:cid:t3', author: BOB, grant: 'did:cid:bobs' }] },
            ],
        }) as Responses;

        async function responded(responses = made()) {
            localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
            const services_ = services({ me: granted, timeline: [root] });
            services_.state.responses = responses;
            render(<App api={services_.api} />);
            const user = userEvent.setup();

            await user.click(await toOpen());
            await screen.findByText(/^\d boosts?$/);

            return { ...services_, user };
        }

        it('undoes the reader\'s boost, which is no longer offered, and is not shown again before the indexer agrees', async () => {
            const { api, state, user } = await responded();

            // The reader has boosted this, so undoing is what is offered.
            expect(screen.queryByRole('button', { name: 'Boost' })).toBeNull();
            await user.click(await screen.findByRole('button', { name: 'Undo boost' }));

            expect(api.withdraw).toHaveBeenCalledWith('did:cid:b1');
            expect(api.withdraw).not.toHaveBeenCalledWith('did:cid:b2');
            expect(await screen.findByText(/^1 boost$/)).toBeTruthy();
            // It is not asked for twice: what is withdrawn is the reader's to undo no more.
            await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo boost' })).toBeNull());
            expect(screen.getByRole('button', { name: 'Boost' })).toBeTruthy();

            // Nor when the post is left and come back to, while the indexer still shows the boost.
            await user.click(screen.getByRole('button', { name: 'Back' }));
            await user.click(await toOpen());
            await screen.findByText(/^\d boosts?$/);
            expect(screen.queryByRole('button', { name: 'Undo boost' })).toBeNull();
            expect(api.withdraw).toHaveBeenCalledTimes(1);

            state.responses = { ...made(), boosts: made().boosts.slice(1) };
            await user.click(screen.getByRole('button', { name: 'Refresh counts' }));
            expect(await screen.findByRole('button', { name: 'Boost' })).toBeTruthy();
        });

        it('undoes no post of the reader\'s that quotes this one, which is their writing and no boost', async () => {
            const quoting = made();

            quoting.boosts = [mine('did:cid:q1', { text: 'What I think of this.' }), mine('did:cid:q2', { title: 'On this', content: { cid: 'bafy', type: 'text/markdown', bytes: 3 } })];
            const { api } = await responded(quoting);

            // Nothing of theirs here is a boost, so Boost is what is offered.
            expect(await screen.findByRole('button', { name: 'Boost' })).toBeTruthy();
            expect(screen.queryByRole('button', { name: 'Undo boost' })).toBeNull();

            cleanup();
            quoting.boosts.push(mine('did:cid:b1'));
            const again = await responded(quoting);

            await again.user.click(await screen.findByRole('button', { name: 'Undo boost' }));
            await waitFor(() => expect(again.api.withdraw).toHaveBeenCalledTimes(1));
            expect(again.api.withdraw).toHaveBeenCalledWith('did:cid:b1');
            expect(api.withdraw).not.toHaveBeenCalled();
        });

        it('keeps a like made after one was taken off waiting, until the indexer shows the one made', async () => {
            const { api, state, user } = await responded();

            await user.click(await screen.findByRole('button', { name: named('Unlike') }));
            await user.click(await screen.findByRole('button', { name: named('Like') }));
            await waitFor(() => expect(screen.getByRole('button', { name: named('Unlike') }).title).toBe('Waiting to be anchored'));

            // The indexer still shows the one taken off, which is not the one made.
            await user.click(screen.getByRole('button', { name: 'Refresh counts' }));
            await waitFor(() => expect(api.responses).toHaveBeenCalledTimes(2));
            expect(screen.getByRole('button', { name: named('Unlike') }).title).toBe('Waiting to be anchored');

            state.responses = { ...made(), tags: [{ tag: '❤️', authors: [ALICE], applied: [{ did: 'did:cid:new1', author: ALICE, grant: 'did:cid:grant' }] }] };
            await user.click(screen.getByRole('button', { name: 'Refresh counts' }));
            await waitFor(() => expect(screen.getByRole('button', { name: named('Unlike') }).title).not.toBe('Waiting to be anchored'));
        });

        it('offers no undoing in the timeline of a boost undone under its post, nor under the post of one undone in the timeline', async () => {
            localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
            const boost = mine('did:cid:b1');
            const both = services({ me: granted, timeline: [root, boost] });
            both.state.responses = made();
            both.state.revisions['did:cid:1 op-did:cid:1'] = root;
            both.state.known['did:cid:1'] = root;
            render(<App api={both.api} />);
            const user = userEvent.setup();

            // Undone in the timeline, from the row of the boost's own card.
            const card = await waitFor(() => screen.getByText('A post.', { selector: 'article.boost *' }).closest('article.boost') as HTMLElement);
            await user.click(within(card).getByRole('button', { name: named('Undo boost') }));
            await waitFor(() => expect(both.api.withdraw).toHaveBeenCalledWith('did:cid:b1'));
            await waitFor(() => expect(screen.queryAllByRole('button', { name: named('Undo boost') })).toStrictEqual([]));

            // And not offered under the post, which the indexer still shows boosted.
            await user.click((await screen.findByText('A post.', { selector: 'article.post:not(.boost) *' })).closest('article')!);
            await screen.findByText(/^\d boosts?$/);
            expect(screen.queryByRole('button', { name: 'Undo boost' })).toBeNull();
            expect(both.api.withdraw).toHaveBeenCalledTimes(1);
        });

        it('tries once more only what is left, where one of two could not be withdrawn', async () => {
            const twice = made();

            twice.boosts = [mine('did:cid:b1'), mine('did:cid:b3')];
            const { api, user } = await responded(twice);

            vi.mocked(api.withdraw).mockImplementation(async did => {
                if (did === 'did:cid:b3' && vi.mocked(api.withdraw).mock.calls.length < 3) {
                    throw new ApiError(502, 'the node did not answer');
                }
            });
            await user.click(await screen.findByRole('button', { name: 'Undo boost' }));
            expect((await screen.findByRole('alert')).textContent).toContain('the node did not answer');

            await user.click(await screen.findByRole('button', { name: 'Undo boost' }));
            await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo boost' })).toBeNull());
            // The one withdrawn the first time is not asked for a second.
            expect(vi.mocked(api.withdraw).mock.calls.map(call => call[0])).toStrictEqual(['did:cid:b1', 'did:cid:b3', 'did:cid:b3']);
        });

        it('lets a like and a thumb be taken back by a reader whose grant allows no tag since', async () => {
            localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
            const narrowed = services({ me: { ...granted, actions: ['memeplex:post', 'memeplex:rate'] }, timeline: [root] });
            narrowed.state.responses = made();
            render(<App api={narrowed.api} />);
            const user = userEvent.setup();

            await user.click(await toOpen());
            // No new like, thumb or tag, and the ones made are still theirs to take off.
            expect(await screen.findByRole('button', { name: named('Unlike') })).toBeTruthy();
            for (const name of ['Like', 'Thumb up', 'Thumb down']) {
                expect([name, screen.queryByRole('button', { name })]).toStrictEqual([name, null]);
            }
            expect(screen.queryByLabelText('Tag')).toBeNull();
            expect(screen.getByRole('button', { name: named('Remove tag cryptography') })).toBeTruthy();

            await user.click(screen.getByRole('button', { name: named('Undo thumb up') }));
            await waitFor(() => expect(narrowed.api.withdraw).toHaveBeenCalledWith('did:cid:u1'));
        });

        it('is kept until the indexer shows each of its objects withdrawn, the one another client holds taken back by continuing it', async () => {
            const both = made();

            both.tags = [{ tag: '❤️', authors: [ALICE], applied: [{ did: 'did:cid:l1', author: ALICE, grant: 'did:cid:grant' }, { did: 'did:cid:l2', author: ALICE, grant: 'did:cid:another' }] }];
            const { api, state, user } = await responded(both);

            await user.click(await screen.findByRole('button', { name: named('Unlike') }));
            await user.click(within(await screen.findByRole('alertdialog', { name: 'Take this back' })).getByRole('button', { name: 'Continue' }));
            await waitFor(() => expect(vi.mocked(api.withdraw).mock.calls.map(call => call[0])).toStrictEqual(['did:cid:l1', 'did:cid:l2']));
            expect(screen.queryByText(/❤️ \d/)).toBeNull();

            state.responses = { ...both, tags: [{ tag: '❤️', authors: [ALICE], applied: [{ did: 'did:cid:l2', author: ALICE, grant: 'did:cid:another' }] }] };
            state.known['did:cid:l1'] = { ...post('did:cid:l1', ALICE, ''), state: 'withdrawn' };
            await user.click(screen.getByRole('button', { name: 'Refresh counts' }));
            await waitFor(() => expect(JSON.parse(localStorage.getItem(`memepool.responding.${ALICE}`)!).map((each: { did: string }) => each.did)).toStrictEqual(['did:cid:l2']));

            state.responses = { ...both, tags: [] };
            state.known['did:cid:l2'] = { ...post('did:cid:l2', ALICE, ''), state: 'withdrawn' };
            await user.click(screen.getByRole('button', { name: 'Refresh counts' }));
            await waitFor(() => expect(JSON.parse(localStorage.getItem(`memepool.responding.${ALICE}`)!)).toStrictEqual([]));
        });

        it('removes the reader\'s thumb, like and tag, and no one else\'s', async () => {
            const { api, user } = await responded();

            await user.click(await screen.findByRole('button', { name: named('Undo thumb up') }));
            await waitFor(() => expect(api.withdraw).toHaveBeenLastCalledWith('did:cid:u1'));
            await user.click(screen.getByRole('button', { name: named('Unlike') }));
            await waitFor(() => expect(api.withdraw).toHaveBeenLastCalledWith('did:cid:l1'));
            await user.click(screen.getByRole('button', { name: named('Remove tag cryptography') }));
            await waitFor(() => expect(api.withdraw).toHaveBeenLastCalledWith('did:cid:t1'));

            expect(vi.mocked(api.withdraw).mock.calls.map(call => call[0])).toStrictEqual(['did:cid:u1', 'did:cid:l1', 'did:cid:t1']);
            // A tag only another put on it is not the reader's to take off.
            expect(screen.queryByRole('button', { name: named('Remove tag theirs') })).toBeNull();
            // Each is gone from what is counted at once, and another's tag stays.
            expect(counted()).toBe('2 boosts · cryptography 1 · theirs 1');
            expect(screen.queryByRole('button', { name: named('Unlike') })).toBeNull();
            expect(screen.queryByRole('button', { name: named('Undo thumb up') })).toBeNull();
            expect(screen.queryByRole('button', { name: named('Remove tag cryptography') })).toBeNull();
        });

        // A response another site holds is taken back by continuing it here,
        // through the head the indexer reports, and the reader is asked first, each time.
        it('asks before taking back what the reader made through another client, and withdraws it through its head only on Continue', async () => {
            const elsewhere = made();

            elsewhere.boosts = [{ ...under(mine('did:cid:b1'), 'did:cid:another'), head: 'did:cid:b1head' }];
            elsewhere.tags = [
                { tag: '❤️', authors: [ALICE], applied: [{ did: 'did:cid:l1', head: 'did:cid:l1head', author: ALICE, grant: 'did:cid:another' }] },
                { tag: '👍', authors: [ALICE], applied: [{ did: 'did:cid:u1', author: ALICE, grant: 'did:cid:another' }] },
            ];
            const { api, state, user } = await responded(elsewhere);

            vi.mocked(api.withdraw).mockResolvedValue('did:cid:continued');
            await user.click(await screen.findByRole('button', { name: named('Unlike') }));

            let asking = await screen.findByRole('alertdialog', { name: 'Take this back' });

            expect(asking.textContent).toContain('Your like is held by another site. Taking it back continues it here, under your grant to this site, and then withdraws it.');
            expect(api.withdraw).not.toHaveBeenCalled();
            await user.click(within(asking).getByRole('button', { name: 'Cancel' }));
            expect(screen.queryByRole('alertdialog')).toBeNull();
            expect(api.withdraw).not.toHaveBeenCalled();
            expect(screen.getByRole('button', { name: named('Unlike') })).toBeTruthy();

            // Asked again, and taken back through its head on Continue.
            await user.click(screen.getByRole('button', { name: named('Unlike') }));
            asking = await screen.findByRole('alertdialog', { name: 'Take this back' });
            await user.click(within(asking).getByRole('button', { name: 'Continue' }));
            await waitFor(() => expect(api.withdraw).toHaveBeenCalledWith('did:cid:l1head'));
            // It waits by the tag's first DID, and is asked about at the continuation.
            expect(JSON.parse(localStorage.getItem(`memepool.responding.${ALICE}`)!)).toContainEqual(expect.objectContaining({ did: 'did:cid:l1', withdrawn: true, via: 'did:cid:continued' }));

            // Another site continued the like first, so the continuation withdraws nothing, and the user is told.
            state.states['did:cid:continued'] = { state: 'none', registry: 'BTC:mainnet' };
            await user.click(screen.getByRole('button', { name: 'Refresh counts' }));
            expect(await screen.findByText('Your like was not taken back: another site continued it first.')).toBeTruthy();
            expect(api.state).toHaveBeenCalledWith('did:cid:continued');
            await waitFor(() => expect(JSON.parse(localStorage.getItem(`memepool.responding.${ALICE}`)!)).toStrictEqual([]));

            await user.click(screen.getByRole('button', { name: 'Undo boost' }));
            expect((await screen.findByRole('alertdialog', { name: 'Take this back' })).textContent).toContain('Your boost is held by another site.');
            expect(api.withdraw).toHaveBeenCalledTimes(1);
            await user.click(screen.getByRole('button', { name: 'Continue' }));
            await waitFor(() => expect(api.withdraw).toHaveBeenLastCalledWith('did:cid:b1head'));
        });

        it('takes back a response held here at once, with no question', async () => {
            const { api, user } = await responded();

            await user.click(await screen.findByRole('button', { name: named('Unlike') }));
            await waitFor(() => expect(api.withdraw).toHaveBeenCalledWith('did:cid:l1'));
            expect(screen.queryByRole('alertdialog')).toBeNull();
        });

        // Away from the post, the withdrawal is asked about where it waits, at the continuation too.
        it('tells the reader away from the post where a response taken back by continuing it was not taken back', async () => {
            localStorage.setItem(`memepool.responding.${ALICE}`, JSON.stringify([
                { target: root.did, did: 'did:cid:l1', withdrawn: true, what: 'Your like', tag: '❤️', via: 'did:cid:continued' },
            ]));
            localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
            const { api, state } = services({ me: granted, timeline: [root] });

            state.known['did:cid:l1'] = under(post('did:cid:l1', ALICE, ''), 'did:cid:another');
            state.states['did:cid:continued'] = { state: 'none', registry: 'BTC:mainnet' };
            render(<App api={api} />);

            expect(await screen.findByText('Your like was not taken back: another site continued it first.')).toBeTruthy();
            expect(api.state).toHaveBeenCalledWith('did:cid:continued');
            await waitFor(() => expect(JSON.parse(localStorage.getItem(`memepool.responding.${ALICE}`)!)).toStrictEqual([]));
        });

        it('says why a response could not be taken back, and offers it once more', async () => {
            const { api, user } = await responded();

            vi.mocked(api.withdraw).mockRejectedValueOnce(new ApiError(403, 'no grant to publish under'));
            await user.click(await screen.findByRole('button', { name: 'Undo boost' }));

            expect((await screen.findByRole('alert')).textContent).toContain('no grant to publish under');
            expect(screen.getByText(/^2 boosts$/)).toBeTruthy();
            expect((await screen.findByRole('button', { name: 'Undo boost' }) as HTMLButtonElement).disabled).toBe(false);
        });

        it('reads a view of the tags that names no objects, from an indexer that gives none, and offers no undoing', async () => {
            const older = made();

            older.tags = [{ tag: '❤️', authors: [ALICE] }, { tag: 'cryptography', authors: [ALICE] }];
            await responded(older);

            expect(await screen.findByRole('button', { name: named('Like') })).toBeTruthy();
            expect(screen.queryByRole('button', { name: named('Unlike') })).toBeNull();
            expect(screen.queryByRole('button', { name: /Remove tag/ })).toBeNull();
        });
    });

    it('boosts, likes and tags the version shown, each as an object of the reader\'s', async () => {
        const { state, user } = await opened();

        await user.click(screen.getByRole('button', { name: 'Boost' }));
        await user.click(await screen.findByRole('button', { name: 'Boost' }));
        await user.click(screen.getByRole('button', { name: named('Like') }));
        await user.type(screen.getByLabelText('Tag'), '  Zero  Knowledge ');
        await user.click(screen.getByRole('button', { name: 'Add tag' }));

        expect(state.published).toStrictEqual([
            { kind: 'post', ...about },
            { kind: 'tag', ...about, tag: '❤️' },
            { kind: 'tag', ...about, tag: 'zero-knowledge' },
        ]);
        expect((await screen.findByRole('button', { name: 'Undo boost' })).title).toBe('Waiting to be anchored');
        expect(screen.getByRole('button', { name: named('Remove tag zero-knowledge') }).title).toBe('Waiting to be anchored');
        expect((screen.getByLabelText('Tag') as HTMLInputElement).value).toBe('');
    });

    it('publishes nothing when Boost is pressed until the boost is confirmed, and nothing when it is cancelled', async () => {
        const { state, user } = await opened();

        await user.click(screen.getByRole('button', { name: 'Boost' }));

        expect(screen.getByLabelText('Add a comment (optional)')).toBeTruthy();
        expect(state.published).toStrictEqual([]);

        await user.click(screen.getByRole('button', { name: 'Cancel' }));

        expect(screen.queryByLabelText('Add a comment (optional)')).toBeNull();
        expect(state.published).toStrictEqual([]);

        // A comment of spaces alone is no comment: the boost is a plain one.
        await user.click(screen.getByRole('button', { name: 'Boost' }));
        await user.type(screen.getByLabelText('Add a comment (optional)'), '   ');
        await user.click(screen.getByRole('button', { name: 'Boost' }));

        await waitFor(() => expect(state.published).toStrictEqual([{ kind: 'post', ...about }]));
        expect((await screen.findByRole('button', { name: 'Undo boost' })).title).toBe('Waiting to be anchored');
        expect(screen.queryByLabelText('Add a comment (optional)')).toBeNull();
    });

    it('boosts with a comment as a quote post, which is counted with the boosts and is no boost to undo', async () => {
        const { state, user } = await opened();

        await user.click(screen.getByRole('button', { name: 'Boost' }));
        await user.type(screen.getByLabelText('Add a comment (optional)'), ' Worth reading. ');
        await user.click(screen.getByRole('button', { name: 'Boost' }));

        await waitFor(() => expect(state.published).toStrictEqual([{ kind: 'post', ...about, text: 'Worth reading.' }]));
        expect(await screen.findByText(/^1 boost$/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Undo boost' })).toBeNull();
        // The reader may still boost it.
        expect(screen.getByRole('button', { name: 'Boost' })).toBeTruthy();
        expect(screen.queryByLabelText('Add a comment (optional)')).toBeNull();
    });

    it('holds the boost while another response is being made', async () => {
        const { api, state, user } = await opened();
        let finish: ((did: string) => void) | undefined;

        await user.click(screen.getByRole('button', { name: 'Boost' }));
        await user.type(screen.getByLabelText('Add a comment (optional)'), 'Worth reading.');
        vi.mocked(api.publish).mockImplementationOnce(object => new Promise(resolve => {
            state.published.push(object);
            finish = resolve;
        }));
        await user.click(screen.getByRole('button', { name: named('Like') }));

        expect((screen.getByRole('button', { name: 'Boost' }) as HTMLButtonElement).disabled).toBe(true);
        act(() => finish!('did:cid:like'));
        await waitFor(() => expect((screen.getByRole('button', { name: 'Boost' }) as HTMLButtonElement).disabled).toBe(false));
    });

    it('keeps the comment when the boost is refused, and says why', async () => {
        const { api, state, user } = await opened();

        vi.mocked(api.publish).mockRejectedValueOnce(new ApiError(403, 'no grant to publish under'));
        await user.click(screen.getByRole('button', { name: 'Boost' }));
        await user.type(screen.getByLabelText('Add a comment (optional)'), 'Worth reading.');
        await user.click(screen.getByRole('button', { name: 'Boost' }));

        expect((await screen.findByRole('alert')).textContent).toBe('no grant to publish under');
        expect((screen.getByLabelText('Add a comment (optional)') as HTMLTextAreaElement).value).toBe('Worth reading.');
        expect(state.published).toStrictEqual([]);
        expect(screen.queryByText(/^1 boost$/)).toBeNull();
    });

    it('lists a quote post of the reader\'s that waits among the boosts, as it was written', async () => {
        const { state, user } = await opened();

        await user.click(screen.getByRole('button', { name: 'Boost' }));
        await user.type(screen.getByLabelText('Add a comment (optional)'), 'Worth reading.');
        await user.click(screen.getByRole('button', { name: 'Boost' }));
        await waitFor(() => expect(state.published).toHaveLength(1));
        await user.click(await screen.findByRole('link', { name: '1 boost' }));

        const listed = await waitFor(() => document.querySelector<HTMLElement>('.boost-list > article.post')!);

        expect(within(listed).getByText('Worth reading.')).toBeTruthy();
        expect(listed.querySelector('time')!.getAttribute('title')).toMatch(/^Waiting to be anchored/);
        // The list is under the post it quotes, which is not shown again in it.
        expect(listed.querySelector('.answered')).toBeNull();
        expect(screen.queryByText(/cannot be shown/)).toBeNull();
    });

    it('lists the reader\'s boosts and quote posts that wait at the top of the timeline, newest first', async () => {
        const target = under(post('did:cid:t', BOB, 'The post.'), 'did:cid:bobs');
        const { api, state } = services({ me: granted, timeline: [] });
        state.known['did:cid:t'] = target;
        state.revisions['did:cid:t op-did:cid:t'] = target;
        localStorage.setItem(`memepool.responding.${ALICE}`, JSON.stringify([
            { target: 'did:cid:t', version: 'op-did:cid:t', did: 'did:cid:older', boost: true, text: 'Said first.' },
            { target: 'did:cid:t', version: 'op-did:cid:t', did: 'did:cid:newer', boost: true, text: 'Said since.' },
        ]));
        render(<App api={api} />);

        await screen.findByText('Said since.');
        const said = [...document.querySelectorAll('article.post')].map(each => each.textContent).filter(text => /Said/.test(text ?? ''));

        expect(said.map(text => (text!.includes('Said since.') ? 'newer' : 'older'))).toStrictEqual(['newer', 'older']);
        localStorage.clear();
    });

    it('shows a quote post with what it quotes, under its text', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const quote = { ...post('did:cid:q', BOB, 'Worth reading.'), memeplex: { kind: 'post', author: BOB, text: 'Worth reading.', ...about } };
        const made = services({ me: granted, timeline: [quote] });
        made.state.revisions['did:cid:1 op-did:cid:1'] = root;
        render(<App api={made.api} />);

        const article = (await screen.findByText('Worth reading.')).closest('article')!;

        expect(await within(article).findByText('A post.')).toBeTruthy();
        expect(within(article).getByText('A post.').closest('.answered .embed.card')).toBeTruthy();
        expect(within(article).queryByText('Replying to')).toBeNull();
    });

    it('puts a thumb up and a thumb down on the version shown as tags, and makes no rating', async () => {
        const { state, user } = await opened();

        await user.click(screen.getByRole('button', { name: named('Thumb up') }));
        await waitFor(() => expect(screen.getByRole('button', { name: named('Undo thumb up') }).hasAttribute('disabled')).toBe(false));
        await user.click(screen.getByRole('button', { name: named('Thumb down') }));
        await waitFor(() => expect(screen.getByRole('button', { name: named('Undo thumb down') }).hasAttribute('disabled')).toBe(false));

        expect(state.published).toStrictEqual([
            { kind: 'tag', ...about, tag: '👍' },
            { kind: 'tag', ...about, tag: '👎' },
        ]);
        expect(state.edited).toStrictEqual([]);
    });

    it('offers no thumb to a reader whose grant allows no tag, though it allows rating', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: { ...granted, actions: ['memeplex:post', 'memeplex:rate'] }, timeline: [root] });
        render(<App api={api} />);

        await userEvent.setup().click(await toOpen());
        await screen.findByRole('button', { name: 'Boost' });

        for (const name of ['Thumb up', 'Thumb down', 'Like']) {
            expect([name, screen.queryByRole('button', { name })]).toStrictEqual([name, null]);
        }
    });

    it('shows nothing of the ratings the indexer has', async () => {
        const { state, user } = await opened();

        state.responses = {
            boosts: [post('did:cid:b1', BOB, '')],
            ratings: { ratings: [under({ ...post('did:cid:r1', ALICE, ''), memeplex: { kind: 'rating', author: ALICE, ...about, rating: 1, min: 0, max: 1 } }, 'did:cid:grant')], mean: 1 },
            tags: [],
        } as unknown as Responses;
        await user.click(screen.getByRole('button', { name: 'Refresh counts' }));

        await waitFor(() => expect(counted()).toBe('1 boost'));
        expect(document.body.textContent).not.toMatch(/rat(ed|ing)/i);
    });

    it('lists no thumb among the other tags on the post', async () => {
        const { state, user } = await opened();
        const applied = (did: string) => [{ did, author: ALICE, grant: 'did:cid:grant', version: 'op-did:cid:1' }];

        state.responses = {
            boosts: [],
            tags: [{ tag: '👍', authors: [ALICE], applied: applied('did:cid:u1') }, { tag: '👎', authors: [ALICE], applied: applied('did:cid:d1') }, { tag: 'zk', authors: [ALICE], applied: applied('did:cid:t1') }],
        } as unknown as Responses;
        await user.click(screen.getByRole('button', { name: 'Refresh counts' }));

        expect(await screen.findByRole('button', { name: named('Undo thumb up') })).toBeTruthy();
        expect(screen.getByRole('button', { name: named('Undo thumb down') })).toBeTruthy();
        expect(screen.getAllByRole('button', { name: /^Remove tag/ }).map(each => each.getAttribute('aria-label'))).toStrictEqual(['Remove tag zk, 1']);
    });

    it('keeps a tag the service refused, for the reader to try again', async () => {
        const { api, user } = await opened();
        vi.mocked(api.publish).mockRejectedValue(new ApiError(502, 'the node did not accept the operation'));

        await user.type(screen.getByLabelText('Tag'), 'cryptography');
        await user.click(screen.getByRole('button', { name: 'Add tag' }));

        await screen.findByRole('alert');
        expect((screen.getByLabelText('Tag') as HTMLInputElement).value).toBe('cryptography');
    });

    it('stops showing a failure to read the counts once they are read', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [root] });
        vi.mocked(api.responses).mockRejectedValueOnce(new ApiError(503, 'the index is still being built'));
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        expect((await screen.findByRole('alert')).textContent).toBe('the index is still being built');

        await user.click(screen.getByRole('button', { name: 'Refresh counts' }));
        await screen.findByText(/^0 boosts$/);
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('stops saying a response is waiting once the indexer shows it', async () => {
        const { state, user } = await opened();

        await user.click(screen.getByRole('button', { name: 'Boost' }));
        await user.click(await screen.findByRole('button', { name: 'Boost' }));
        await user.click(screen.getByRole('button', { name: named('Like') }));
        await waitFor(() => expect(screen.getByRole('button', { name: named('Unlike') }).title).toBe('Waiting to be anchored'));

        state.responses = { boosts: [{ ...under(post('did:cid:new1', ALICE, ''), 'did:cid:grant'), memeplex: { kind: 'post', author: ALICE, grant: 'did:cid:grant', ...about } }], tags: [] };
        await user.click(screen.getByRole('button', { name: 'Refresh counts' }));

        await waitFor(() => expect(screen.getByRole('button', { name: 'Undo boost' }).title).toMatch(/^Anchored /));
        expect(screen.getByRole('button', { name: named('Unlike') }).title).toBe('Waiting to be anchored');

        // An indexer whose view of the tags names no objects shows the like among its authors, and offers no undoing of it.
        state.responses = { ...state.responses, tags: [{ tag: '❤️', authors: [ALICE] }] };
        await user.click(screen.getByRole('button', { name: 'Refresh counts' }));
        await waitFor(() => expect(screen.queryByRole('button', { name: named('Unlike') })).toBeNull());
        expect(screen.getByText(/❤️ 1/)).toBeTruthy();
    });

    it('says why a response was refused', async () => {
        const { api, user } = await opened();
        vi.mocked(api.publish).mockRejectedValue(new ApiError(403, 'no grant to publish under'));

        await user.click(screen.getByRole('button', { name: 'Boost' }));
        await user.click(await screen.findByRole('button', { name: 'Boost' }));

        expect((await screen.findByRole('alert')).textContent).toBe('no grant to publish under');
        expect(screen.queryByText(/is waiting to be anchored/)).toBeNull();
    });

    it('offers no response to a reader with no grant', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: { did: ALICE, pending: [], link: 'archon://auth?grant=abc' }, timeline: [root] });
        render(<App api={api} />);

        await userEvent.setup().click(await toOpen());
        await screen.findByText(/^0 boosts$/);

        expect(screen.queryByRole('button', { name: 'Boost' })).toBeNull();
    });

    // What the reader does is shown as done when they do it, and the only sign
    // that it is not anchored yet is a tooltip.
    describe('what the reader does, at once', () => {
        const KEY = `memepool.responding.${ALICE}`;
        const summary = () => counted();
        const button = (name: string) => screen.getByRole('button', { name: named(name) }) as HTMLButtonElement;
        const quiet = () => expect(pageText()).not.toMatch(/waiting to be anchored/i);
        // Holds the next request to publish until the test answers it.
        const holding = (api: Api, state: ReturnType<typeof services>['state']) => {
            let answer!: () => void;

            vi.mocked(api.publish).mockImplementationOnce(object => new Promise(resolve => {
                state.published.push(object);
                answer = () => resolve(`did:cid:new${state.published.length}`);
            }));

            return async () => { await act(async () => answer()); };
        };
        const mine = under({ ...post('did:cid:b1', ALICE, ''), memeplex: { kind: 'post', author: ALICE, ...about } }, 'did:cid:grant');

        async function openedWith(responses: Responses) {
            localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
            const made = services({ me: granted, timeline: [root] });
            made.state.responses = responses;
            const view = render(<App api={made.api} />);
            const user = userEvent.setup();

            await user.click(await toOpen());
            await screen.findByRole('button', { name: /^(Boost|Undo boost)$/ });

            return { ...made, view, user };
        }

        it('fills the heart and counts the like when it is pressed, with nothing said of it but a tooltip', async () => {
            const { api, state, user } = await opened();
            const answer = holding(api, state);

            await user.click(button('Like'));
            expect(button('Unlike').getAttribute('aria-pressed')).toBe('true');
            expect(button('Unlike').title).toBe('Waiting to be anchored');
            expect(summary()).toContain('❤️ 1');
            // Until the service has answered there is no object to take back.
            expect(button('Unlike').disabled).toBe(true);

            await answer();
            await waitFor(() => expect(button('Unlike').disabled).toBe(false));
            expect(button('Unlike').title).toBe('Waiting to be anchored');
            expect(summary()).toContain('❤️ 1');
            quiet();
        });

        it('shows each thumb as done and counted when it is pressed, and takes it back at once by its DID', async () => {
            const { api, state, user } = await opened();

            for (const [thumb, offered, done, did] of [['👍', 'Thumb up', 'Undo thumb up', 'did:cid:new1'], ['👎', 'Thumb down', 'Undo thumb down', 'did:cid:new2']]) {
                const answer = holding(api, state);

                await user.click(button(offered));
                expect(button(done).getAttribute('aria-pressed')).toBe('true');
                expect(button(done).title).toBe('Waiting to be anchored');
                expect(summary()).toContain(`${thumb} 1`);
                expect(button(done).disabled).toBe(true);

                await answer();
                await waitFor(() => expect(button(done).disabled).toBe(false));
                expect(button(done).title).toBe('Waiting to be anchored');

                await user.click(button(done));
                expect(summary()).not.toContain(thumb);
                await waitFor(() => expect(api.withdraw).toHaveBeenLastCalledWith(did));
                expect(screen.queryByRole('button', { name: done })).toBeNull();
                expect(button(offered).title).toBe('');
            }
            quiet();
        });

        it('lets the reader put a thumb up, a thumb down and a like on one post, and take one back leaving the others', async () => {
            const { api, user } = await opened();

            await user.click(button('Thumb up'));
            await waitFor(() => expect(button('Undo thumb up').disabled).toBe(false));
            await user.click(button('Thumb down'));
            await waitFor(() => expect(button('Undo thumb down').disabled).toBe(false));
            await user.click(button('Like'));
            await waitFor(() => expect(button('Unlike').disabled).toBe(false));
            expect(summary()).toBe('0 boosts · 👍 1 · 👎 1 · ❤️ 1');

            await user.click(button('Undo thumb down'));
            await waitFor(() => expect(api.withdraw).toHaveBeenCalledWith('did:cid:new2'));
            expect(api.withdraw).toHaveBeenCalledTimes(1);
            expect(summary()).toBe('0 boosts · 👍 1 · ❤️ 1');
            expect(button('Thumb down')).toBeTruthy();
            expect(button('Undo thumb up').title).toBe('Waiting to be anchored');
            expect(button('Unlike').title).toBe('Waiting to be anchored');
        });

        it('drops a rating kept as waiting in this browser, and asks nothing of it', async () => {
            localStorage.setItem(KEY, JSON.stringify([
                { target: 'did:cid:1', did: 'did:cid:r1', version: 'op-did:cid:1', what: 'Your thumb up', rating: 1 },
                { target: 'did:cid:1', did: 'did:cid:t5', version: 'op-did:cid:1', what: 'Your tag zk', tag: 'zk' },
            ]));
            const { api, user } = await opened();

            expect((await screen.findByRole('button', { name: named('Remove tag zk') })).title).toBe('Waiting to be anchored');
            await waitFor(() => expect(api.state).toHaveBeenCalledWith('did:cid:t5'));
            expect(api.state).not.toHaveBeenCalledWith('did:cid:r1');
            expect(document.body.textContent).not.toMatch(/rat(ed|ing)/i);

            await user.click(button('Like'));
            await waitFor(() => expect(button('Unlike').disabled).toBe(false));
            expect(JSON.parse(localStorage.getItem(KEY)!).map((each: { did: string }) => each.did)).toStrictEqual(['did:cid:t5', 'did:cid:new1']);
        });

        it('applies and counts a tag, a thumb and a boost when each is made', async () => {
            const { user } = await opened();

            await user.type(screen.getByLabelText('Tag'), 'zk');
            await user.click(button('Add tag'));
            expect((await screen.findByRole('button', { name: named('Remove tag zk') })).title).toBe('Waiting to be anchored');
            expect(summary()).toContain('zk 1');

            await user.click(button('Thumb up'));
            expect((await screen.findByRole('button', { name: named('Undo thumb up') })).title).toBe('Waiting to be anchored');
            expect(summary()).toContain('👍 1');

            await user.click(button('Boost'));
            await user.click(await screen.findByRole('button', { name: 'Boost' }));
            expect((await screen.findByRole('button', { name: 'Undo boost' })).title).toBe('Waiting to be anchored');
            expect(summary()).toMatch(/^1 boost · /);
            quiet();
        });

        it('empties the heart at once when a like the indexer shows is taken back', async () => {
            const { api, user } = await openedWith({
                boosts: [],
                tags: [{ tag: '❤️', authors: [ALICE], applied: [{ did: 'did:cid:l1', author: ALICE, grant: 'did:cid:grant', version: 'op-did:cid:1' }] }],
            });
            let release!: () => void;

            vi.mocked(api.withdraw).mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(); }));
            await user.click(await screen.findByRole('button', { name: named('Unlike') }));
            expect(button('Like')).toBeTruthy();
            expect(summary()).not.toContain('❤️');

            // A second press while the withdrawal is out asks for nothing more.
            await user.click(button('Like'));
            expect(api.publish).not.toHaveBeenCalled();
            expect(api.withdraw).toHaveBeenCalledTimes(1);

            await act(async () => release());
            await waitFor(() => expect(button('Like').disabled).toBe(false));
            expect(button('Like').title).toBe('');
            expect(api.withdraw).toHaveBeenCalledWith('did:cid:l1');
        });

        it('keeps a like that waits across a reload, and puts it away once the indexer shows it', async () => {
            const { api, state, view, user } = await opened();

            await user.click(button('Like'));
            await waitFor(() => expect(button('Unlike').disabled).toBe(false));
            view.unmount();

            render(<App api={api} />);
            await user.click(await toOpen());
            expect((await screen.findByRole('button', { name: named('Unlike') })).title).toBe('Waiting to be anchored');
            expect(summary()).toContain('❤️ 1');

            state.responses = { ...state.responses, tags: [{ tag: '❤️', authors: [ALICE], applied: [{ did: 'did:cid:new1', author: ALICE, grant: 'did:cid:grant', version: 'op-did:cid:1' }] }] };
            await user.click(button('Refresh counts'));
            await waitFor(() => expect(JSON.parse(localStorage.getItem(KEY)!)).toStrictEqual([]));
            // The views of tags name no publication, so nothing says when it was anchored.
            expect(button('Unlike').title).not.toBe('Waiting to be anchored');
            expect(summary()).toContain('❤️ 1');
        });

        it('keeps a thumb and a tag that wait across a reload', async () => {
            const { api, view, user } = await opened();

            await user.click(button('Thumb up'));
            await waitFor(() => expect(button('Undo thumb up').disabled).toBe(false));
            await user.type(screen.getByLabelText('Tag'), 'zk');
            await user.click(button('Add tag'));
            await waitFor(() => expect(button('Remove tag zk').disabled).toBe(false));
            view.unmount();

            render(<App api={api} />);
            await user.click(await toOpen());
            expect((await screen.findByRole('button', { name: named('Undo thumb up') })).title).toBe('Waiting to be anchored');
            expect(button('Remove tag zk').title).toBe('Waiting to be anchored');
            expect(summary()).toBe('0 boosts · 👍 1 · zk 1');
            quiet();
        });

        it('keeps a boost that waits counted, and the reader\'s to undo, across a reload', async () => {
            const { api, view, user } = await opened();

            await user.click(button('Boost'));
            await user.click(await screen.findByRole('button', { name: 'Boost' }));
            await waitFor(() => expect(button('Undo boost').disabled).toBe(false));
            view.unmount();

            render(<App api={api} />);
            await user.click(await toOpen());
            expect((await screen.findByRole('button', { name: 'Undo boost' })).title).toBe('Waiting to be anchored');
            expect(summary()).toBe('1 boost');
            quiet();
        });

        it('keeps a thumb and a tag taken back off across a reload, though the indexer still shows them', async () => {
            const { api, view, user } = await openedWith({
                boosts: [],
                tags: [
                    { tag: '👍', authors: [ALICE], applied: [{ did: 'did:cid:u1', author: ALICE, grant: 'did:cid:grant', version: 'op-did:cid:1' }] },
                    { tag: 'zk', authors: [ALICE], applied: [{ did: 'did:cid:t1', author: ALICE, grant: 'did:cid:grant', version: 'op-did:cid:1' }] },
                ],
            });

            await user.click(await screen.findByRole('button', { name: named('Undo thumb up') }));
            await waitFor(() => expect(button('Thumb up').disabled).toBe(false));
            await user.click(button('Remove tag zk'));
            await waitFor(() => expect(api.withdraw).toHaveBeenCalledWith('did:cid:t1'));
            view.unmount();

            render(<App api={api} />);
            await user.click(await toOpen());
            expect(await screen.findByRole('button', { name: named('Thumb up') })).toBeTruthy();
            expect(screen.queryByRole('button', { name: named('Undo thumb up') })).toBeNull();
            expect(screen.queryByRole('button', { name: named('Remove tag zk') })).toBeNull();
            expect(summary()).toBe('0 boosts');
        });

        it('says when what the reader made was anchored, once the indexer shows it', async () => {
            const { state, user } = await openedWith({ boosts: [mine], tags: [] });

            expect(button('Undo boost').title).toBe(`Anchored ${new Date('2026-11-21T12:00:00Z').toLocaleString()}`);

            state.responses = {
                ...state.responses,
                boosts: [{
                    ...mine,
                    current: 1,
                    versions: [
                        { opid: 'bafyone', type: 'create', outcome: 'attributed', position: { block: 1, time: '2026-11-21T12:00:00Z' } },
                        { opid: 'bafytwo', type: 'update', outcome: 'attributed', position: { block: 2, time: '2026-11-22T08:30:00Z' } },
                    ],
                }],
            };
            await user.click(button('Refresh counts'));
            await waitFor(() => expect(button('Undo boost').title).toBe(`Anchored ${new Date('2026-11-22T08:30:00Z').toLocaleString()}`));
        });

        it('takes back a like, a tag, a thumb and a boost that wait, by the DID the service gave each', async () => {
            const { api, user } = await opened();

            await user.click(button('Like'));
            await waitFor(() => expect(button('Unlike').disabled).toBe(false));
            await user.click(button('Unlike'));
            await waitFor(() => expect(api.withdraw).toHaveBeenLastCalledWith('did:cid:new1'));
            expect(button('Like').title).toBe('');
            expect(summary()).not.toContain('❤️');

            await user.type(screen.getByLabelText('Tag'), 'zk');
            await user.click(button('Add tag'));
            await user.click(await screen.findByRole('button', { name: named('Remove tag zk') }));
            await waitFor(() => expect(api.withdraw).toHaveBeenLastCalledWith('did:cid:new2'));
            expect(screen.queryByRole('button', { name: named('Remove tag zk') })).toBeNull();
            expect(summary()).not.toContain('zk');

            await user.click(button('Thumb up'));
            await waitFor(() => expect(button('Undo thumb up').disabled).toBe(false));
            await user.click(button('Undo thumb up'));
            await waitFor(() => expect(api.withdraw).toHaveBeenLastCalledWith('did:cid:new3'));
            expect(summary()).not.toContain('👍');

            await user.click(button('Boost'));
            await user.click(await screen.findByRole('button', { name: 'Boost' }));
            await user.click(await screen.findByRole('button', { name: 'Undo boost' }));
            await waitFor(() => expect(api.withdraw).toHaveBeenLastCalledWith('did:cid:new4'));
            expect(summary()).toBe('0 boosts');
            expect(button('Boost').disabled).toBe(false);
        });

        it('does not show a like taken back before it was anchored when the indexer then shows it, nor after a reload', async () => {
            const { api, state, view, user } = await opened();

            await user.click(button('Like'));
            await waitFor(() => expect(button('Unlike').disabled).toBe(false));
            await user.click(button('Unlike'));
            await waitFor(() => expect(button('Like').disabled).toBe(false));

            // Its creation was anchored a batch before its deletion.
            state.responses = { ...state.responses, tags: [{ tag: '❤️', authors: [ALICE], applied: [{ did: 'did:cid:new1', author: ALICE, grant: 'did:cid:grant', version: 'op-did:cid:1' }] }] };
            await user.click(button('Refresh counts'));
            await waitFor(() => expect(api.responses).toHaveBeenCalledTimes(2));
            expect(screen.queryByRole('button', { name: named('Unlike') })).toBeNull();
            expect(summary()).not.toContain('❤️');
            view.unmount();

            render(<App api={api} />);
            await user.click(await toOpen());
            await screen.findByRole('button', { name: named('Like') });
            expect(summary()).not.toContain('❤️');

            // Once the indexer shows it withdrawn, nothing of it is kept.
            state.known['did:cid:new1'] = { ...post('did:cid:new1', ALICE, ''), state: 'withdrawn' };
            state.responses = { ...state.responses, tags: [] };
            await user.click(button('Refresh counts'));
            await waitFor(() => expect(JSON.parse(localStorage.getItem(KEY)!)).toStrictEqual([]));
        });

        it('takes off what the service says will never be published, and says so', async () => {
            const { state, user } = await opened();

            await user.click(button('Like'));
            await waitFor(() => expect(button('Unlike').disabled).toBe(false));
            state.states['did:cid:new1'] = { state: 'none' };
            await user.click(button('Refresh counts'));

            expect((await screen.findByRole('alert')).textContent).toContain('Your like was not published');
            expect(button('Like')).toBeTruthy();
            expect(summary()).not.toContain('❤️');
            expect(JSON.parse(localStorage.getItem(KEY)!)).toStrictEqual([]);
        });

        it('puts the heart back as it was when the like is refused', async () => {
            const { api, user } = await opened();
            vi.mocked(api.publish).mockRejectedValueOnce(new ApiError(502, 'the node did not accept the operation'));

            await user.click(button('Like'));
            expect((await screen.findByRole('alert')).textContent).toBe('the node did not accept the operation');
            expect(button('Like').disabled).toBe(false);
            expect(screen.queryByRole('button', { name: named('Unlike') })).toBeNull();
            expect(summary()).not.toContain('❤️');
        });

        it('puts away a coauthor tag the indexer shows on what is no paper', async () => {
            const { state, user } = await opened();

            await user.type(screen.getByLabelText('Tag'), 'coauthor');
            await user.click(button('Add tag'));
            await waitFor(() => expect(button('Remove tag coauthor').title).toBe('Waiting to be anchored'));

            state.responses = { ...state.responses, tags: [{ tag: 'coauthor', authors: [ALICE], applied: [{ did: 'did:cid:new1', author: ALICE, grant: 'did:cid:grant', version: 'op-did:cid:1' }] }] };
            await user.click(button('Refresh counts'));
            await waitFor(() => expect(JSON.parse(localStorage.getItem(KEY)!)).toStrictEqual([]));
            expect(button('Remove tag coauthor').title).not.toBe('Waiting to be anchored');
        });

        it('shows a response again, and says it was not taken back, when its withdrawal is anchored and not attributed', async () => {
            const { state, user } = await openedWith({
                boosts: [],
                tags: [{ tag: '❤️', authors: [ALICE], applied: [{ did: 'did:cid:l1', author: ALICE, grant: 'did:cid:grant', version: 'op-did:cid:1' }] }],
            });

            await user.click(await screen.findByRole('button', { name: named('Unlike') }));
            await waitFor(() => expect(button('Like').disabled).toBe(false));

            state.known['did:cid:l1'] = { ...post('did:cid:l1', ALICE, ''), versions: [...post('did:cid:l1', ALICE, '').versions, { opid: 'op-delete', type: 'delete', outcome: 'unattributed' }] };
            await user.click(button('Refresh counts'));
            expect((await screen.findByRole('alert')).textContent).toContain('Your like was not taken back');
            expect(await screen.findByRole('button', { name: named('Unlike') })).toBeTruthy();
            expect(summary()).toContain('❤️ 1');
            expect(JSON.parse(localStorage.getItem(KEY)!)).toStrictEqual([]);
        });

        it('follows what another page of the reader does', async () => {
            await openedWith({
                boosts: [],
                tags: [{ tag: '❤️', authors: [ALICE], applied: [{ did: 'did:cid:l1', author: ALICE, grant: 'did:cid:grant', version: 'op-did:cid:1' }] }],
            });
            const another = (entries: unknown[]) => {
                localStorage.setItem(KEY, JSON.stringify(entries));
                fireEvent(window, new StorageEvent('storage', { key: KEY, newValue: JSON.stringify(entries) }));
            };

            await screen.findByRole('button', { name: named('Unlike') });
            // The other page takes the like back, and then tags the post.
            another([{ target: 'did:cid:1', did: 'did:cid:l1', withdrawn: true }]);
            expect(await screen.findByRole('button', { name: named('Like') })).toBeTruthy();
            expect(summary()).not.toContain('❤️');

            another([{ target: 'did:cid:1', did: 'did:cid:l1', withdrawn: true }, { target: 'did:cid:1', did: 'did:cid:t5', version: 'op-did:cid:1', what: 'Your tag zk', tag: 'zk' }]);
            expect((await screen.findByRole('button', { name: named('Remove tag zk') })).title).toBe('Waiting to be anchored');
        });
    });

    it('writes a tag as it is published', () => {
        expect(tagWord('  Zero  Knowledge ')).toBe('zero-knowledge');
        expect(tagWord('Cafe\u0301')).toBe('caf\u00e9');
        expect(tagWord('   ')).toBe('');
        // Lower-casing takes this letter apart; what is published is composed.
        expect(tagWord('J\u030c')).toBe('\u01f0');
        expect(tagWord('J\u030c')).toBe(tagWord('\u01f0'));
    });
});

describe('zapping an author', () => {
    const at = (path: string) => window.history.replaceState(null, '', `/${path}`);
    const rowOf = async (text: string) => within(await waitFor(() => screen.getByText(text).closest('article')!.querySelector<HTMLElement>('.actions')!));

    it('lets a visitor zap from the row, with the publication linked, and shows the invoice to pay', async () => {
        const { api, state } = services({ timeline: [post('did:cid:2', BOB, 'From Bob.')] });
        state.listed['did:cid:2'] = { boosts: [], tags: [], replies: 0 };
        state.people[BOB] = { name: 'Bob B.', lightning: true };
        at(`a/${BOB}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await (await rowOf('From Bob.')).findByRole('button', { name: 'Zap' }));
        const dialog = within(await screen.findByRole('dialog', { name: 'Zap Bob B.' }));

        expect(dialog.getByText(/The memo links to this publication/)).toBeTruthy();
        await user.click(dialog.getByRole('button', { name: '1,000 sats' }));
        await user.type(dialog.getByLabelText('Note (optional)'), 'Thanks!');
        await user.click(dialog.getByRole('button', { name: 'Get an invoice for 1,000 sats' }));

        expect(state.zaps).toStrictEqual([{ did: BOB, amount: 1000, note: 'Thanks!', publication: 'did:cid:2' }]);
        expect(await dialog.findByRole('link', { name: 'Open in your wallet' })).toHaveProperty('href', 'lightning:lnbc10000n1zap');
        // The focus stays in the dialog when the form gives way to the invoice.
        expect(document.activeElement).toBe(dialog.getByRole('link', { name: 'Open in your wallet' }));
        expect(dialog.getByLabelText('Lightning invoice')).toBeTruthy();
        expect(dialog.getByText('Memo: Thanks! https://site.example/p/did:cid:2')).toBeTruthy();
        expect(dialog.getByText(/Memepool cannot tell whether the payment arrived/)).toBeTruthy();
        // Nothing in the dialog opened the post.
        expect(api.thread).not.toHaveBeenCalled();

        await user.click(dialog.getByRole('button', { name: 'Done' }));
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('is a dialog that scrolls inside itself and wraps long words, as every dialog does', () => {
        // The page behind a dialog is inert, so a dialog taller than the window must scroll itself.
        const styles = readFileSync(join(process.cwd(), 'src', 'styles.css'), 'utf8');
        const rule = styles.match(/\.asking \.ask \{([^}]*)\}/)?.[1] ?? '';

        expect(rule).toMatch(/max-height:\s*100%/);
        expect(rule).toMatch(/box-sizing:\s*border-box/);
        expect(rule).toMatch(/overflow-y:\s*auto/);
        expect(rule).toMatch(/overflow-wrap:\s*anywhere/);
    });

    it('takes any whole amount, and says why there is no invoice', async () => {
        const { api, state } = services({ timeline: [post('did:cid:2', BOB, 'From Bob.')] });
        state.listed['did:cid:2'] = { boosts: [], tags: [], replies: 0 };
        state.people[BOB] = { lightning: true };
        state.zapRefused = 'Recipient DID has no Lightning service endpoint';
        at(`a/${BOB}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await (await rowOf('From Bob.')).findByRole('button', { name: 'Zap' }));
        const dialog = within(await screen.findByRole('dialog'));
        const other = dialog.getByLabelText('Other amount');

        await user.type(other, '2.5');
        expect(dialog.getByRole<HTMLButtonElement>('button', { name: /^Get an invoice/ }).disabled).toBe(true);
        await user.clear(other);
        await user.type(other, '42');
        await user.click(dialog.getByRole('button', { name: 'Get an invoice for 42 sats' }));

        expect((await dialog.findByRole('alert')).textContent).toBe('No invoice: Recipient DID has no Lightning service endpoint');
        expect(state.zaps).toStrictEqual([{ did: BOB, amount: 42, note: '', publication: 'did:cid:2' }]);
        await user.click(dialog.getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('is not offered for an author who cannot receive one, or for the reader', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', ALICE, 'From Alice.'), post('did:cid:2', BOB, 'From Bob.')] });
        state.people[ALICE] = { lightning: true };
        render(<App api={api} />);

        const bobs = await rowOf('From Bob.');
        const alices = await rowOf('From Alice.');

        await bobs.findByRole('button', { name: 'Copy link' });
        await waitFor(() => expect(api.identity).toHaveBeenCalledWith(ALICE));
        expect(bobs.queryByRole('button', { name: 'Zap' })).toBeNull();
        expect(alices.queryByRole('button', { name: 'Zap' })).toBeNull();
        localStorage.clear();
    });

    it('is offered in the menu of an open post and on the author\'s page', async () => {
        const { api, state } = services({ timeline: [post('did:cid:2', BOB, 'From Bob.')] });
        state.known['did:cid:2'] = state.timeline[0];
        state.people[BOB] = { lightning: true };
        at('p/did:cid:2');
        const view = render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('From Bob.');
        await waitFor(async () => expect(await offered(user)).toContain('Zap the author'));
        await choose(user, 'Zap the author');
        await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Get an invoice for 100 sats' }));
        await waitFor(() => expect(state.zaps).toStrictEqual([{ did: BOB, amount: 100, note: '', publication: 'did:cid:2' }]));
        view.unmount();

        at(`a/${BOB}`);
        render(<App api={api} />);
        const page = within(await waitFor(() => screen.getByText((_text, element) => element?.matches('section.card.author') ?? false)));

        await user.click(await page.findByRole('button', { name: 'Zap' }));
        expect(await screen.findByText(/^Send sats to/)).toBeTruthy();
        expect(screen.queryByText(/The memo links to this publication/)).toBeNull();
        await user.click(screen.getByRole('button', { name: 'Get an invoice for 100 sats' }));
        await waitFor(() => expect(state.zaps[1]).toStrictEqual({ did: BOB, amount: 100, note: '' }));
    });
});

describe('the row of actions under a listed post', () => {
    const theirs = () => under(post('did:cid:2', BOB, 'From Bob.'), 'did:cid:bobs');
    const rowOf = async (text: string) => within((await screen.findByText(text)).closest('article')!.querySelector<HTMLElement>('.actions')
        ?? await waitFor(() => (screen.getByText(text).closest('article')!.querySelector<HTMLElement>('.actions'))!));

    it('shows the counts, and likes, boosts and saves without opening the post', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [theirs()] });
        state.listed['did:cid:2'] = { boosts: [], tags: [{ tag: '❤️', authors: [BOB], applied: [{ did: 'did:cid:bobslike', author: BOB, version: 'op-did:cid:2' }] }], replies: 3 };
        render(<App api={api} />);
        const user = userEvent.setup();
        const row = await rowOf('From Bob.');

        expect(await row.findByRole('button', { name: 'Reply, 3' })).toBeTruthy();
        await user.click(row.getByRole('button', { name: 'Like, 1' }));
        await waitFor(() => expect(state.published).toStrictEqual([{ kind: 'tag', target: 'did:cid:2', targetVersion: 'op-did:cid:2', tag: '❤️' }]));
        // Shown at once as the reader's, and taken back from there.
        await user.click(await row.findByRole('button', { name: 'Unlike, 2' }));
        await waitFor(() => expect(api.withdraw).toHaveBeenCalledWith('did:cid:new1'));
        expect(await row.findByRole('button', { name: 'Like, 1' })).toBeTruthy();

        // Boost opens the composer in the row; a boost with no comment is a plain boost.
        await user.click(row.getByRole('button', { name: 'Boost, 0' }));
        await user.click(row.getByRole('button', { name: 'Boost' }));
        await waitFor(() => expect(state.published[1]).toStrictEqual({ kind: 'post', target: 'did:cid:2', targetVersion: 'op-did:cid:2' }));
        expect(await row.findByRole('button', { name: 'Undo boost, 1' })).toBeTruthy();

        await user.click(row.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(state.saved.map(each => each.did)).toStrictEqual(['did:cid:2']));
        await user.click(await row.findByRole('button', { name: 'Remove from saved' }));
        await waitFor(() => expect(state.saved).toStrictEqual([]));

        // Nothing in the row opened the post.
        await user.click(row.getByRole('button', { name: named('Reply') }).closest('.actions')!);
        expect(api.thread).not.toHaveBeenCalled();
        localStorage.clear();
    });

    it('asks before taking back a like another site holds, and a click in the question opens nothing', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [theirs()] });
        state.listed['did:cid:2'] = { boosts: [], tags: [{ tag: '❤️', authors: [ALICE], applied: [{ did: 'did:cid:mylike', author: ALICE, grant: 'did:cid:elsewhere', version: 'op-did:cid:2' }] }], replies: 0 };
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await (await rowOf('From Bob.')).findByRole('button', { name: 'Unlike, 1' }));
        const asking = await screen.findByRole('alertdialog');

        await user.click(within(asking).getByText(/is held by another site/));
        expect(screen.getByRole('alertdialog')).toBeTruthy();
        expect(api.thread).not.toHaveBeenCalled();
        await user.click(within(asking).getByRole('button', { name: 'Continue' }));
        await waitFor(() => expect(api.withdraw).toHaveBeenCalledWith('did:cid:mylike'));
        localStorage.clear();
    });

    it('is a row of icons, each with its count above 0, a tooltip, and the reader\'s own shown pressed', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [theirs()] });
        state.listed['did:cid:2'] = { boosts: [], tags: [{ tag: '❤️', authors: [BOB], applied: [{ did: 'did:cid:bobslike', author: BOB, version: 'op-did:cid:2' }] }], replies: 0 };
        state.people[BOB] = { name: 'Bob B.', lightning: true };
        render(<App api={api} />);
        const user = userEvent.setup();
        const row = await rowOf('From Bob.');
        const reply = await row.findByRole('button', { name: 'Reply, 0' });
        const like = row.getByRole('button', { name: 'Like, 1' });

        // Each is drawn, not written: the words are its name and its tooltip.
        expect(reply.querySelector('.tip')!.textContent).toBe('Reply');
        expect(reply.title).toBe('Reply');
        expect(reply.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
        expect(like.querySelector('.count')!.textContent).toBe('1');
        expect(like.title).toBe('Like');
        // The keyboard reaches each action, and its tooltip's words are there to show on focus.
        for (let presses = 0; presses < 50 && !row.getAllByRole('button').includes(document.activeElement as HTMLButtonElement); presses++) {
            await user.tab();
        }
        expect(row.getAllByRole('button')).toContain(document.activeElement);
        const focused = document.activeElement as HTMLElement;
        expect(focused.querySelector('.tip')!.textContent).toBe(focused.title);
        // Escape dismisses it until the focus leaves.
        await user.keyboard('{Escape}');
        expect(focused.className).toContain('dismissed');
        await user.tab();
        expect(focused.className).not.toContain('dismissed');
        expect(like.getAttribute('aria-pressed')).toBe('false');
        expect(row.getByRole('button', { name: 'Save' }).title).toBe('Save');
        expect(row.getByRole('button', { name: 'Copy link' }).title).toBe('Copy link');
        expect((await row.findByRole('button', { name: 'Zap' })).title).toBe('Zap Bob B.');

        await user.click(like);
        const unlike = await row.findByRole('button', { name: 'Unlike, 2' });
        expect(unlike.getAttribute('aria-pressed')).toBe('true');
        expect(unlike.title).toBe('Unlike. Waiting to be anchored');
        expect(unlike.querySelector('svg')!.getAttribute('fill')).toBe('currentColor');

        // The reader's own boost is the Boost icon pressed, which undoes it.
        await user.click(row.getByRole('button', { name: 'Boost, 0' }));
        await user.click(row.getByRole('button', { name: 'Boost' }));
        const undo = await row.findByRole('button', { name: 'Undo boost, 1' });
        expect(undo.getAttribute('aria-pressed')).toBe('true');
        expect(undo.title).toBe('Undo boost. Waiting to be anchored');
        await user.click(undo);
        expect(await row.findByRole('button', { name: 'Boost, 0' })).toBeTruthy();

        await user.click(row.getByRole('button', { name: 'Save' }));
        expect((await row.findByRole('button', { name: 'Remove from saved' })).getAttribute('aria-pressed')).toBe('true');
        localStorage.clear();
    });

    it('saves once however quickly Save is pressed again', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [theirs()] });
        let finish: (() => void) | undefined;
        const save = vi.mocked(api.setSaved).getMockImplementation()!;

        vi.mocked(api.setSaved).mockImplementation((did, on) => new Promise(resolve => { finish = () => resolve(save(did, on)); }));
        render(<App api={api} />);
        const user = userEvent.setup();
        const button = await (await rowOf('From Bob.')).findByRole('button', { name: 'Save' });

        await user.click(button);
        await user.click(button);
        expect(api.setSaved).toHaveBeenCalledTimes(1);
        act(() => finish!());
        localStorage.clear();
    });

    it('acts on the post a boost boosts', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const original = under(post('did:cid:orig', ALICE, 'What Alice wrote.'), 'did:cid:grant');
        const boost = { ...post('did:cid:boost', BOB, ''), memeplex: { kind: 'post', author: BOB, target: 'did:cid:orig', targetVersion: 'op-did:cid:orig' } } as Publication;
        const { api, state } = services({ me: granted, timeline: [boost] });
        state.known['did:cid:orig'] = original;
        state.revisions['did:cid:orig op-did:cid:orig'] = original;
        render(<App api={api} />);
        const user = userEvent.setup();
        const row = await rowOf('What Alice wrote.');

        await user.click(row.getByRole('button', { name: 'Like, 0' }));
        await waitFor(() => expect(state.published).toMatchObject([{ kind: 'tag', target: 'did:cid:orig', tag: '❤️' }]));
        // Read ahead, with the list, and then by the row.
        expect(api.listedResponses).toHaveBeenCalledWith('did:cid:orig', true);
        expect(api.listedResponses).toHaveBeenCalledWith('did:cid:orig');

        // Once the row is shown it reads with the list, and nothing is read ahead that no row would take.
        for (const refreshed of [1, 2]) {
            await user.click(screen.getByRole('button', { name: 'Refresh' }));
            await waitFor(() => expect(vi.mocked(api.listedResponses).mock.calls.filter(([did, ahead]) => did === 'did:cid:orig' && !ahead).length).toBeGreaterThan(refreshed));
        }
        expect(vi.mocked(api.listedResponses).mock.calls.filter(([, ahead]) => ahead)).toHaveLength(1);
        expect(api.listedResponses).not.toHaveBeenCalledWith('did:cid:boost');
        localStorage.clear();
    });

    it('gives back what a boost card read ahead where its post cannot be shown, and not where its row takes it', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const boostOf = (did: string, target: string) => ({ ...post(did, BOB, ''), memeplex: { kind: 'post', author: BOB, target, targetVersion: `op-${target}` } }) as Publication;
        const original = under(post('did:cid:orig', ALICE, 'What Alice wrote.'), 'did:cid:grant');
        const { api, state } = services({ me: granted, timeline: [boostOf('did:cid:b1', 'did:cid:orig'), boostOf('did:cid:b2', 'did:cid:gone')] });
        state.known['did:cid:orig'] = original;
        state.revisions['did:cid:orig op-did:cid:orig'] = original;
        render(<App api={api} />);

        await rowOf('What Alice wrote.');
        await waitFor(() => expect(api.unlisted).toHaveBeenCalledWith('did:cid:gone'));
        expect(api.unlisted).not.toHaveBeenCalledWith('did:cid:orig');
        localStorage.clear();
    });

    it('opens the post with its reply box ready', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [theirs()] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await rowOf('From Bob.')).getByRole('button', { name: 'Reply, 0' }));
        await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Reply')));
        expect(api.thread).toHaveBeenCalledWith('did:cid:2');
        localStorage.clear();
    });

    it('offers only what the grant allows, and to a user with no grant only Save and the counts', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: { ...granted, actions: ['memeplex:reply'] }, timeline: [theirs()] });
        const { unmount } = render(<App api={api} />);
        let row = await rowOf('From Bob.');

        expect(await row.findByRole('button', { name: 'Reply, 0' })).toBeTruthy();
        expect(row.getByText('0 boosts')).toBeTruthy();
        expect(row.getByText('0 likes')).toBeTruthy();
        expect(row.queryByRole('button', { name: named('Like') })).toBeNull();
        unmount();

        const { api: ungranted } = services({ me: { did: ALICE }, timeline: [theirs()] });
        render(<App api={ungranted} />);
        row = await rowOf('From Bob.');
        expect(await row.findByText('0 replies')).toBeTruthy();
        expect(row.getAllByRole('button').map(each => each.getAttribute('aria-label'))).toStrictEqual(['Save', 'Copy link']);
        localStorage.clear();
    });
});

describe('a grant that allows some kinds', () => {
    const root = under(post('did:cid:1', BOB, 'A post.'), 'did:cid:bobs');

    it('offers only what the grant allows', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: { ...granted, actions: ['memeplex:reply', 'memeplex:tag'] }, timeline: [root] });
        render(<App api={api} />);
        const user = userEvent.setup();

        const open = await toOpen();
        expect(screen.queryByLabelText('Post')).toBeNull();

        await user.click(open);
        await screen.findByText(/^0 boosts$/);

        expect(screen.getByLabelText('Reply')).toBeTruthy();
        expect(screen.getByRole('button', { name: named('Like') })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Add tag' })).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Boost' })).toBeNull();
        expect(screen.getByRole('button', { name: named('Thumb up') })).toBeTruthy();
        expect(screen.getByRole('button', { name: named('Thumb down') })).toBeTruthy();
    });

    it('offers everything when the grant names no actions', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [root] });
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByLabelText('Post')).toBeTruthy();
        await user.click(await toOpen());

        for (const name of ['Boost', 'Thumb up', 'Thumb down', 'Like', 'Add tag']) {
            expect(await screen.findByRole('button', { name })).toBeTruthy();
        }
        expect(screen.getByLabelText('Reply')).toBeTruthy();
    });
});

describe('an author\'s avatar', () => {
    const pictures = (within: ParentNode) => [...within.querySelectorAll('.avatar')] as HTMLElement[];

    it('is beside every post, asked for from the service by the author\'s DID', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', ALICE, 'From Alice.'), post('did:cid:2', BOB, 'From Bob.')] });
        render(<App api={api} />);

        const posts = (await screen.findAllByRole('article')).filter(each => !each.classList.contains('waiting'));
        const asked = posts.map(each => pictures(each)[0].querySelector('img')?.getAttribute('src'));

        expect(asked.sort()).toStrictEqual([ALICE, BOB].map(did => `/memepool/api/v1/avatars/${encodeURIComponent(did)}`).sort());
        // A picture says nothing a screen reader needs: the author is named beside it.
        expect(pictures(posts[0])[0].getAttribute('aria-hidden')).toBe('true');
    });

    it('is a figure where the author has none, of a colour that is the author\'s own', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', ALICE, 'From Alice.'), post('did:cid:2', BOB, 'From Bob.'), post('did:cid:3', ALICE, 'Alice once more.')] });
        render(<App api={api} />);

        const posts = (await screen.findAllByRole('article')).filter(each => !each.classList.contains('waiting'));
        const of = (text: string) => pictures(posts.find(each => each.textContent?.includes(text))!)[0];

        // The service has no avatar for Alice.
        fireEvent.error(of('From Alice.').querySelector('img')!);

        expect(of('From Alice.').querySelector('img')).toBeNull();
        expect(of('From Alice.').querySelector('svg')).not.toBeNull();
        // The figure is beneath a picture too, and shows until one has loaded.
        expect(of('From Bob.').querySelector('svg')).not.toBeNull();
        expect(of('From Bob.').querySelector('img')).not.toBeNull();
        expect(of('From Bob.').querySelector('img')!.classList.contains('loaded')).toBe(false);
        fireEvent.load(of('From Bob.').querySelector('img')!);
        expect(of('From Bob.').querySelector('img')!.classList.contains('loaded')).toBe(true);

        expect(of('From Alice.').style.background).toBe(of('Alice once more.').style.background);
        expect(of('From Alice.').style.background).not.toBe(of('From Bob.').style.background);
    });

    it('is beside the reader\'s own DID and each author followed', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();

        // The authors followed are listed on the feed's page.
        await user.click(await screen.findByRole('link', { name: 'Edit feed' }));
        await screen.findByRole('button', { name: 'Remove' });
        const asked = pictures(document.body).map(each => each.querySelector('img')?.getAttribute('src'));

        expect(asked).toContain(`/memepool/api/v1/avatars/${encodeURIComponent(ALICE)}`);
        expect(asked).toContain(`/memepool/api/v1/avatars/${encodeURIComponent(BOB)}`);
    });
});

describe('an author\'s own posts', () => {
    const both = () => [post('did:cid:1', ALICE, 'From Alice.'), post('did:cid:2', BOB, 'From Bob.'), post('did:cid:3', BOB, 'Bob once more.')];
    // What the indexer was last asked for: whose posts, and from where.
    const lastRead = (api: Api) => vi.mocked(api.timeline).mock.calls.slice(-1)[0];
    const authorOf = (text: string) => within(screen.getByText(text).closest('article')!).getByRole('button', { name: /Posts by this author|did:cid/ });

    it('are what is shown when the reader goes to the author, and the timeline is a step back', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: both() });
        state.people[BOB] = { name: 'Bob B.' };
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('From Alice.');
        await user.click(authorOf('From Bob.'));

        // Bob's posts and no other's, asked of the indexer for Bob alone.
        expect(await screen.findByRole('heading', { name: /Posts/ })).toBeTruthy();
        await waitFor(() => expect(screen.queryByText('From Alice.')).toBeNull());
        expect(screen.getByText('From Bob.')).toBeTruthy();
        expect(screen.getByText('Bob once more.')).toBeTruthy();
        expect(lastRead(api)).toStrictEqual([[BOB], 0, ['post'], false]);
        // Who it is, and nowhere to write: these are another's posts.
        expect(within(document.querySelector('.author') as HTMLElement).getByText('Bob B.')).toBeTruthy();
        expect(screen.queryByLabelText('Post')).toBeNull();
        expect(screen.queryByRole('heading', { name: 'Following' })).toBeNull();

        await user.click(screen.getByRole('link', { name: 'Memepool' }));
        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(screen.getByLabelText('Post')).toBeTruthy();
        expect(lastRead(api)).toStrictEqual([[ALICE, BOB], 0, POSTS, false]);
    });

    it('can be followed and unfollowed from there, which is kept as any follow is', async () => {
        const { api, state } = services({ me: granted, timeline: both() });
        // The reader came on Bob by a boost or a reply, and does not follow him.
        vi.mocked(api.timeline).mockImplementation(async authors => {
            const publications = authors!.includes(ALICE) ? both() : both().filter(each => authors!.includes(each.memeplex!.author));

            return { total: publications.length, publications };
        });
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('From Bob.');
        await user.click(authorOf('From Bob.'));
        await user.click(await screen.findByRole('button', { name: 'Follow' }));

        await waitFor(() => expect(state.feeds[0].feed!.follows).toStrictEqual([BOB]));
        // Still Bob's posts: following changes the reader's timeline, not this list.
        await waitFor(() => expect(vi.mocked(api.timeline).mock.calls.length).toBeGreaterThan(2));
        expect(lastRead(api)).toStrictEqual([[BOB], 0, ['post'], false]);

        await user.click(await screen.findByRole('button', { name: 'Unfollow' }));
        await waitFor(() => expect(state.feeds[0].feed!.follows).toStrictEqual([]));
    });

    it('are the reader\'s own when the reader goes to themselves, with nobody to follow', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: both() });
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('From Bob.');
        await user.click(within(document.querySelector('header.top') as HTMLElement).getByRole('button', { name: /did:cid/ }));

        await waitFor(() => expect(screen.queryByText('From Bob.')).toBeNull());
        expect(screen.getByText('From Alice.')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Follow' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Unfollow' })).toBeNull();
    });

    it('are reached from an open post as well, which closes it', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: both() });
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('From Bob.');
        await user.click(screen.getByText('From Bob.').closest('article')!);
        await screen.findByLabelText('Reply');
        await user.click(authorOf('From Bob.'));

        expect(await screen.findByRole('heading', { name: /^Posts/ })).toBeTruthy();
        expect(screen.queryByLabelText('Reply')).toBeNull();
        expect(await screen.findByText('Bob once more.')).toBeTruthy();
    });

    it('are still there when a post opened from them is left by way of its author', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: both() });
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('From Bob.');
        await user.click(authorOf('From Bob.'));
        await waitFor(() => expect(screen.queryByText('From Alice.')).toBeNull());

        await user.click(screen.getByText('From Bob.').closest('article')!);
        await screen.findByLabelText('Reply');
        await user.click(authorOf('From Bob.'));

        // The same author's list, read anew and not left waiting.
        expect(await screen.findByText('Bob once more.')).toBeTruthy();
        expect(screen.queryByLabelText('Reply')).toBeNull();
        expect(screen.queryByText('Loading…')).toBeNull();
        expect(lastRead(api)).toStrictEqual([[BOB], 0, ['post'], false]);

        // And the reader's timeline likewise, from a post opened on it.
        await user.click(screen.getByRole('link', { name: 'Memepool' }));
        await user.click((await screen.findByText('From Alice.')).closest('article')!);
        await screen.findByLabelText('Reply');
        await user.click(screen.getByRole('button', { name: 'Back' }));
        expect(await screen.findByText('From Bob.')).toBeTruthy();
    });

    it('say there is nothing for an author with none, whatever of the reader\'s is waiting', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', ALICE, 'From Alice.')] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.type(await screen.findByLabelText('Post'), 'Not anchored yet.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        expect(await screen.findByTitle('Waiting to be anchored')).toBeTruthy();

        // Bob, whom the reader follows, has published nothing.
        await user.click(screen.getByRole('link', { name: 'Edit feed' }));
        await user.click(within((await screen.findByRole('heading', { name: 'Following' })).closest('section')!).getByRole('button', { name: /did:cid/ }));

        expect(await screen.findByText('Nothing here yet.')).toBeTruthy();
        expect(screen.queryByTitle('Waiting to be anchored')).toBeNull();

        // The reader's own posts hold what is waiting.
        await user.click(within(document.querySelector('header.top') as HTMLElement).getByRole('button', { name: /did:cid/ }));
        expect(await screen.findByTitle('Waiting to be anchored')).toBeTruthy();
    });

    it('are listed apart from the author\'s replies, each shown with what it answers', async () => {
        const PARENT = 'did:cid:bagaaieraparentparentparentparentparentparentparentparentpar';
        const parent: Publication = { ...post(PARENT, ALICE, 'What Alice asked.'), versions: [{ opid: 'bafyparent', type: 'create', outcome: 'attributed' }] };
        const answer: Publication = { ...post('did:cid:answer', BOB, 'What Bob answered.'), memeplex: { kind: 'reply', author: BOB, text: 'What Bob answered.', target: PARENT, targetVersion: 'bafyparent' } };
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [post('did:cid:2', BOB, 'From Bob.'), answer] });
        state.known[PARENT] = parent;
        state.revisions[`${PARENT} bafyparent`] = parent;
        render(<App api={api} />);
        const user = userEvent.setup();

        // The reader's timeline holds no reply.
        await screen.findByText('From Bob.');
        expect(screen.queryByText('What Bob answered.')).toBeNull();
        expect(lastRead(api)).toStrictEqual([[ALICE, BOB], 0, POSTS, false]);

        // Nor does the author's posts.
        await user.click(authorOf('From Bob.'));
        await waitFor(() => expect(lastRead(api)).toStrictEqual([[BOB], 0, ['post'], false]));
        expect(screen.queryByText('What Bob answered.')).toBeNull();
        expect(screen.getByRole('tab', { name: 'Posts' }).getAttribute('aria-selected')).toBe('true');

        // The author's replies are their own list.
        await user.click(screen.getByRole('tab', { name: 'Replies' }));
        const reply = (await screen.findByText('What Bob answered.')).closest('article')!;

        expect(lastRead(api)).toStrictEqual([[BOB], 0, REPLIES]);
        expect(screen.getByRole('heading', { name: /Replies/ })).toBeTruthy();
        expect(screen.queryByText('From Bob.')).toBeNull();
        // What it answers is above it, as that was at the version answered.
        const answered = reply.querySelector('.answered') as HTMLElement;
        expect(within(answered).getByText('Replying to')).toBeTruthy();
        expect(await within(answered).findByText('What Alice asked.')).toBeTruthy();
        expect(api.revision).toHaveBeenCalledWith(PARENT, 'bafyparent');

        // And the posts are three tabs back, by the keyboard as well: past the papers and the articles.
        screen.getByRole('tab', { name: 'Replies' }).focus();
        await user.keyboard('{ArrowLeft}');
        expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Papers' }));
        await user.keyboard('{ArrowLeft}{ArrowLeft}');
        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Posts' }));
        expect(screen.getByRole('tab', { name: 'Replies' }).tabIndex).toBe(-1);
    });

    it('show a reply about a passage with the passage in place of what it answers', async () => {
        const POST = 'did:cid:bagaaierapostpostpostpostpostpostpostpostpostpostpostpostpos';
        const ARTICLE = 'did:cid:bagaaieraarticlearticlearticlearticlearticlearticlearticl';
        const at = (did: string, version: string, memeplex: NonNullable<Publication['memeplex']>): Publication =>
            ({ ...post(did, ALICE, ''), memeplex, versions: [{ opid: version, type: 'create', outcome: 'attributed' }] });
        const asked = at(POST, 'bafypost', { kind: 'post', author: ALICE, text: 'First line. The part in question. Last line.' });
        const long = at(ARTICLE, 'bafyarticle', { kind: 'post', author: ALICE, title: 'A long one', content: { cid: 'bafkreibody', type: 'text/markdown', bytes: 40 } });
        const reply = (did: string, text: string, target: string, version: string, passage: object): Publication =>
            ({ ...post(did, BOB, text), memeplex: { kind: 'reply', author: BOB, text, target, targetVersion: version, passage } });
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [
            reply('did:cid:r1', 'About that part.', POST, 'bafypost', { start: 12, end: 33, exact: 'The part in question.' }),
            reply('did:cid:r2', 'About the body.', ARTICLE, 'bafyarticle', { start: 7, end: 11, exact: 'body' }),
            reply('did:cid:r3', 'About nothing there.', POST, 'bafypost', { start: 0, end: 5, exact: 'Other' }),
        ] });
        state.revisions[`${POST} bafypost`] = asked;
        state.revisions[`${ARTICLE} bafyarticle`] = long;
        state.bodies.bafkreibody = 'In the body of it.';
        window.history.replaceState(null, '', `/a/${BOB}/replies`);
        render(<App api={api} />);
        const answered = async (text: string) => (await screen.findByText(text)).closest('article')!.querySelector('.answered') as HTMLElement;

        // The passage is shown, and nothing else of the text.
        const first = await answered('About that part.');

        expect((await within(first).findByText('The part in question.')).closest('blockquote')).toBeTruthy();
        expect(within(first).queryByText(/First line/)).toBeNull();
        // In an article's body, read from the node, under its title.
        const second = await answered('About the body.');

        expect((await within(second).findByText('body')).closest('blockquote')).toBeTruthy();
        expect(within(second).getByText('A long one')).toBeTruthy();
        // A passage that does not hold is not shown, and the version is shown as it is.
        const third = await answered('About nothing there.');

        expect(await within(third).findByText('First line. The part in question. Last line.')).toBeTruthy();
        expect(within(third).queryByText('Other')).toBeNull();
        localStorage.clear();
    });

    it('show an author\'s posts first whichever list was left, and say when a reply\'s post cannot be shown', async () => {
        const answer: Publication = { ...post('did:cid:answer', BOB, 'What Bob answered.'), memeplex: { kind: 'reply', author: BOB, text: 'What Bob answered.', target: 'did:cid:bagaaieranowhere', targetVersion: 'bafynowhere' } };
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', ALICE, 'From Alice.'), post('did:cid:2', BOB, 'From Bob.'), answer] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('From Bob.');
        await user.click(authorOf('From Bob.'));
        await user.click(await screen.findByRole('tab', { name: 'Replies' }));
        const reply = (await screen.findByText('What Bob answered.')).closest('article')!;
        expect(await within(reply).findByText(/which cannot be shown/)).toBeTruthy();

        // Another author's view starts at their posts.
        await user.click(within(document.querySelector('header.top') as HTMLElement).getByRole('button', { name: /did:cid/ }));
        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(screen.getByRole('tab', { name: 'Posts' }).getAttribute('aria-selected')).toBe('true');
        expect(lastRead(api)).toStrictEqual([[ALICE], 0, ['post'], false]);
    });

    it('reach older posts past a page of replies, from an indexer that gives every kind', async () => {
        const replies = Array.from({ length: PAGE }, (_, index): Publication =>
            ({ ...post(`did:cid:r${index}`, ALICE, `Reply ${index}.`), memeplex: { kind: 'reply', author: ALICE, text: `Reply ${index}.` } }));
        const { api } = services({ me: granted });
        const all = [...replies, post('did:cid:old', ALICE, 'An older post.')];
        // The indexer pages what it has and does not know of kinds; the client keeps the kinds asked for.
        vi.mocked(api.timeline).mockImplementation(async (_authors, offset = 0, kinds) => {
            const given = all.slice(offset, offset + PAGE);

            return { total: all.length, publications: given.filter(each => !kinds || kinds.includes(String(each.memeplex!.kind))), read: given.length };
        });
        render(<App api={api} />);
        const user = userEvent.setup();

        // A whole page of replies shows nothing, and there is more to read.
        await user.click(await screen.findByRole('button', { name: 'Older' }));

        expect(await screen.findByText('An older post.')).toBeTruthy();
        expect(lastRead(api)).toStrictEqual([[ALICE], PAGE, POSTS, false]);
        expect(screen.queryByRole('button', { name: 'Older' })).toBeNull();
    });

    it('hold a reply of the reader\'s that waits to be anchored, among the reader\'s replies and nowhere else', async () => {
        const { api } = services({ me: granted, timeline: [post('did:cid:1', ALICE, 'From Alice.')] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('From Alice.')).closest('article')!);
        await user.type(await screen.findByLabelText('Reply'), 'Not anchored yet.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        await screen.findByTitle('Waiting to be anchored');

        // Not in the timeline, nor among the reader's posts.
        await user.click(screen.getByRole('button', { name: 'Back' }));
        await screen.findByText('From Alice.');
        expect(screen.queryByText('Not anchored yet.')).toBeNull();
        await user.click(within(document.querySelector('header.top') as HTMLElement).getByRole('button', { name: /did:cid/ }));
        await screen.findByRole('tab', { name: 'Posts' });
        expect(screen.queryByText('Not anchored yet.')).toBeNull();

        await user.click(screen.getByRole('tab', { name: 'Replies' }));
        expect(await screen.findByText('Not anchored yet.')).toBeTruthy();
        expect(screen.getByTitle('Waiting to be anchored')).toBeTruthy();
        expect(screen.queryByText('Nothing here yet.')).toBeNull();
    });

    it('hold no reply as waiting that its thread has shown, though the list of replies does not', async () => {
        const { api } = services({ me: granted, timeline: [post('did:cid:1', ALICE, 'From Alice.')] });
        vi.mocked(api.publish).mockResolvedValue('did:cid:reply');
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('From Alice.')).closest('article')!);
        await user.type(await screen.findByLabelText('Reply'), 'Soon anchored.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        await screen.findByTitle('Waiting to be anchored');

        // The thread shows it once it is anchored, here as withdrawn since: no list of replies ever holds it.
        vi.mocked(api.thread).mockResolvedValue([{ depth: 0, publication: { ...post('did:cid:reply', ALICE, 'Soon anchored.'), state: 'withdrawn' } }]);
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(screen.queryByTitle('Waiting to be anchored')).toBeNull());

        await user.click(screen.getByRole('button', { name: 'Back' }));
        await user.click(within(document.querySelector('header.top') as HTMLElement).getByRole('button', { name: /did:cid/ }));
        await user.click(await screen.findByRole('tab', { name: 'Replies' }));

        expect(await screen.findByText('Nothing here yet.')).toBeTruthy();
        expect(screen.queryByTitle('Waiting to be anchored')).toBeNull();
    });

    it('show older posts a page at a time, of that author', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const many = Array.from({ length: PAGE + 2 }, (_, index) => post(`did:cid:b${index}`, BOB, `Bob ${index}.`));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', ALICE, 'From Alice.'), ...many] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(authorOf(await screen.findByText('Bob 0.').then(() => 'Bob 0.')));
        await waitFor(() => expect(screen.queryByText('From Alice.')).toBeNull());
        await user.click(await screen.findByRole('button', { name: 'Older' }));

        expect(await screen.findByText(`Bob ${PAGE + 1}.`)).toBeTruthy();
        expect(lastRead(api)).toStrictEqual([[BOB], PAGE, ['post'], false]);
    });
});

describe('a reply opened in its thread', () => {
    const ROOT = 'did:cid:root';
    const FIRST = 'did:cid:first';
    const SECOND = 'did:cid:second';
    const DIRECT = 'did:cid:direct';
    const reply = (did: string, author: string, text: string, target: string): Publication =>
        ({ ...post(did, author, text), memeplex: { kind: 'reply', author, text, target, targetVersion: `op-${target}` } });
    // Alice's post, Alice's reply to it, Bob's reply to that, and Bob's reply to the post.
    const root = post(ROOT, ALICE, 'Where it starts.');
    const first = reply(FIRST, ALICE, 'Alice answers herself.', ROOT);
    const second = reply(SECOND, BOB, 'Bob answers Alice.', FIRST);
    const direct = reply(DIRECT, BOB, 'Bob answers the post.', ROOT);
    let scrolled: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        scrolled = vi.fn();
        // jsdom has no layout and no scrollIntoView.
        Element.prototype.scrollIntoView = scrolled as unknown as Element['scrollIntoView'];
    });
    afterEach(() => {
        delete (Element.prototype as Partial<Element>).scrollIntoView;
    });

    const setup = (known: Publication[] = [root, first, second, direct]) => {
        const made = services({ me: granted, timeline: [root, first, second, direct] });

        for (const each of known) {
            made.state.known[each.did!] = each;
        }
        vi.mocked(made.api.thread).mockImplementation(async did => (did === ROOT
            ? [{ depth: 1, publication: first }, { depth: 2, publication: second }, { depth: 1, publication: direct }]
            : did === FIRST ? [{ depth: 1, publication: second }] : []));

        return made;
    };
    // The reply that is marked, by its text.
    const markedText = () => document.querySelector('.marked .text, .marked .markdown')?.textContent ?? null;
    const atBobsReplies = () => window.history.replaceState(null, '', `/a/${BOB}/replies`);

    it('opens a saved reply in the thread of the post it answers, marked', async () => {
        const { api, state } = setup();
        state.saved = [{ did: DIRECT, at: '2026-12-01T00:00:00.000Z' }];
        window.history.replaceState(null, '', pathOf({ saved: true }));
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('Bob answers the post.')).closest('article')!);

        await waitFor(() => expect(window.location.pathname).toBe(`/p/${ROOT}/r/${DIRECT}`));
        await waitFor(() => expect(markedText()).toBe('Bob answers the post.'));
    });

    it('opens a reply on the Replies tab in the thread of the post it answers, marked and scrolled to', async () => {
        const { api } = setup();
        atBobsReplies();
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('Bob answers the post.')).closest('article')!);

        await waitFor(() => expect(window.location.pathname).toBe(`/p/${ROOT}/r/${DIRECT}`));
        expect(await screen.findByText('Where it starts.')).toBeTruthy();
        await waitFor(() => expect(markedText()).toBe('Bob answers the post.'));
        expect(api.thread).toHaveBeenCalledWith(ROOT);
        expect(scrolled).toHaveBeenCalledTimes(1);
        expect(screen.queryByText(/could not be read/)).toBeNull();
        expect(screen.queryByText(/not shown in this thread/)).toBeNull();
    });

    it('opens a reply two levels down in the thread of the post its conversation starts from', async () => {
        const { api } = setup();
        atBobsReplies();
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('Bob answers Alice.')).closest('article')!);

        await waitFor(() => expect(window.location.pathname).toBe(`/p/${ROOT}/r/${SECOND}`));
        await waitFor(() => expect(markedText()).toBe('Bob answers Alice.'));
        expect(screen.getByText('Alice answers herself.')).toBeTruthy();
        expect(api.publication).toHaveBeenCalledWith(FIRST);
        expect(api.publication).toHaveBeenCalledWith(ROOT);
        expect(scrolled).toHaveBeenCalledTimes(1);
    });

    it('links a listed reply\'s time to the reply alone, and opens the thread on a plain click of it', async () => {
        const { api } = setup();
        atBobsReplies();
        render(<App api={api} />);
        const user = userEvent.setup();
        const listed = (await screen.findByText('Bob answers the post.')).closest('article')!;
        const time = listed.querySelector('a.when')!;

        expect(time.getAttribute('href')).toBe(`/p/${DIRECT}`);
        await user.click(time);

        await waitFor(() => expect(window.location.pathname).toBe(`/p/${ROOT}/r/${DIRECT}`));
        await waitFor(() => expect(markedText()).toBe('Bob answers the post.'));
    });

    it('starts the thread at the nearest reply that could be read, and says that earlier context is missing', async () => {
        const { api } = setup([first, second, direct]);
        atBobsReplies();
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('Bob answers Alice.')).closest('article')!);

        await waitFor(() => expect(window.location.pathname).toBe(`/p/${FIRST}/r/${SECOND}`));
        expect(await screen.findByText('The start of this conversation could not be read, so the thread begins at the earliest reply that could.')).toBeTruthy();
        await waitFor(() => expect(markedText()).toBe('Bob answers Alice.'));
        expect(api.thread).toHaveBeenCalledWith(FIRST);
    });

    it('opens the reply alone where the publication it answers cannot be read', async () => {
        const { api } = setup([first, second, direct]);
        atBobsReplies();
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('Bob answers the post.')).closest('article')!);

        await waitFor(() => expect(window.location.pathname).toBe(`/p/${DIRECT}`));
        await waitFor(() => expect(api.thread).toHaveBeenCalledWith(DIRECT));
        expect(document.querySelector('.marked')).toBeNull();
        expect(screen.queryByText(/could not be read/)).toBeNull();
        expect(scrolled).not.toHaveBeenCalled();
    });

    it('opens a reply notification in the thread, at the reply', async () => {
        const { api, state } = setup();
        state.activity = [second];
        window.history.replaceState(null, '', '/notifications');
        render(<App api={api} />);
        const user = userEvent.setup();

        const notice = await waitFor(() => {
            const found = document.querySelector<HTMLElement>('article.notice');

            if (!found) {
                throw new Error('no notification yet');
            }

            return found;
        });

        expect(notice.querySelector('a.when')!.getAttribute('href')).toBe(`/p/${SECOND}`);
        await user.click(notice.querySelector('.happened > span:last-child')!);

        await waitFor(() => expect(window.location.pathname).toBe(`/p/${ROOT}/r/${SECOND}`));
        await waitFor(() => expect(markedText()).toBe('Bob answers Alice.'));
        expect(scrolled).toHaveBeenCalledTimes(1);
    });

    it('opens the thread at the reply an address names', async () => {
        const { api } = setup();
        window.history.replaceState(null, '', `/p/${ROOT}/r/${SECOND}`);
        render(<App api={api} />);

        expect(await screen.findByText('Where it starts.')).toBeTruthy();
        await waitFor(() => expect(markedText()).toBe('Bob answers Alice.'));
        expect(scrolled).toHaveBeenCalledTimes(1);
        expect(window.location.pathname).toBe(`/p/${ROOT}/r/${SECOND}`);
    });

    it('shows the thread from the top, and says so, where the reply the address names is not in it', async () => {
        const { api } = setup();
        window.history.replaceState(null, '', `/p/${ROOT}/r/did:cid:elsewhere`);
        render(<App api={api} />);

        expect(await screen.findByText('The reply you opened is not shown in this thread.')).toBeTruthy();
        expect(screen.getByText('Where it starts.')).toBeTruthy();
        expect(screen.getByText('Bob answers Alice.')).toBeTruthy();
        expect(document.querySelector('.marked')).toBeNull();
        expect(scrolled).not.toHaveBeenCalled();
    });

    it('shows nothing of a reply whose author is blocked when its address is opened', async () => {
        const { api, state } = setup();
        blockingIn(state, [BOB]);
        window.history.replaceState(null, '', `/p/${ROOT}/r/${SECOND}`);
        render(<App api={api} />);

        await waitFor(() => expect(api.through).toHaveBeenCalled());
        await act(async () => { await new Promise(wait => setTimeout(wait, 50)); });
        expect(screen.queryByText('Bob answers Alice.')).toBeNull();
        expect(screen.queryByText('Bob answers the post.')).toBeNull();
        expect(document.querySelector('.marked')).toBeNull();
        expect(scrolled).not.toHaveBeenCalled();
    });

    it('keeps a reply draft when the focused reply changes within the same thread, and scrolls to each new focused reply once', async () => {
        const { api } = setup();
        window.history.replaceState(null, '', `/p/${ROOT}/r/${SECOND}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await waitFor(() => expect(markedText()).toBe('Bob answers Alice.'));
        await user.type(await screen.findByLabelText('Reply'), 'A draft.');

        // The root's time link opens the same thread at no reply.
        await user.click(screen.getByText('Where it starts.').closest('article')!.querySelector('a.when')!);
        await waitFor(() => expect(window.location.pathname).toBe(`/p/${ROOT}`));
        await waitFor(() => expect(document.querySelector('.marked')).toBeNull());
        expect((screen.getByLabelText('Reply') as HTMLTextAreaElement).value).toBe('A draft.');

        // Going to another reply of the same thread marks it and scrolls to it.
        window.history.pushState(null, '', `/p/${ROOT}/r/${DIRECT}`);
        fireEvent(window, new PopStateEvent('popstate'));
        await waitFor(() => expect(markedText()).toBe('Bob answers the post.'));
        expect(scrolled).toHaveBeenCalledTimes(2);
        expect((screen.getByLabelText('Reply') as HTMLTextAreaElement).value).toBe('A draft.');
        expect(api.thread).toHaveBeenCalledTimes(1);

        // Coming back to a reply that was focused before scrolls to it again.
        window.history.pushState(null, '', `/p/${ROOT}`);
        fireEvent(window, new PopStateEvent('popstate'));
        await waitFor(() => expect(document.querySelector('.marked')).toBeNull());
        window.history.pushState(null, '', `/p/${ROOT}/r/${DIRECT}`);
        fireEvent(window, new PopStateEvent('popstate'));
        await waitFor(() => expect(markedText()).toBe('Bob answers the post.'));
        expect(scrolled).toHaveBeenCalledTimes(3);
    });

    it('says that earlier context is missing where the address names a thread whose root is a reply', async () => {
        const { api } = setup();
        window.history.replaceState(null, '', `/p/${FIRST}/r/${SECOND}`);
        render(<App api={api} />);

        expect(await screen.findByText('The start of this conversation could not be read, so the thread begins at the earliest reply that could.')).toBeTruthy();
        await waitFor(() => expect(markedText()).toBe('Bob answers Alice.'));
    });

    it('opens the thread of the later of two clicks when both are still finding their root', async () => {
        const { api, state } = setup();
        // Each read of the root waits until the test lets it through, in turn.
        const held: (() => void)[] = [];
        vi.mocked(api.publication).mockImplementation(async did => {
            if (did === ROOT && held.length < 2) {
                await new Promise<void>(resolve => { held.push(resolve); });
            }
            return state.known[did];
        });
        atBobsReplies();
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('Bob answers the post.')).closest('article')!);
        await user.click(screen.getByText('Bob answers Alice.').closest('article')!);
        await waitFor(() => expect(held).toHaveLength(2));
        // The first click's walk finishes first, and the page renders before the second's does.
        await act(async () => { held[0](); await new Promise(resolve => setTimeout(resolve, 20)); });
        await act(async () => { held[1](); });

        await waitFor(() => expect(window.location.pathname).toBe(`/p/${ROOT}/r/${SECOND}`));
        await waitFor(() => expect(markedText()).toBe('Bob answers Alice.'));
    });

    it('opens a reply clicked inside a thread by itself', async () => {
        const { api } = setup();
        window.history.replaceState(null, '', `/p/${ROOT}/r/${SECOND}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await waitFor(() => expect(markedText()).toBe('Bob answers Alice.'));
        await user.click(screen.getByText('Alice answers herself.').closest('article')!);

        await waitFor(() => expect(window.location.pathname).toBe(`/p/${FIRST}`));
        await waitFor(() => expect(api.thread).toHaveBeenCalledWith(FIRST));
        await waitFor(() => expect(document.querySelector('.marked')).toBeNull());
        // Opened alone, a reply shows what it replies to.
        expect(await screen.findByText('Replying to')).toBeTruthy();
    });
});

describe('a post that is listed, and what an open one offers', () => {
    const REPLY = 'did:cid:bagaaierareplyreplyreplyreplyreplyreplyreplyreplyreplyreplyre';
    const listed = () => [under(post('did:cid:1', ALICE, 'Mine, with [a link](https://example.org/).'), 'did:cid:grant'), post('did:cid:2', BOB, 'From Bob.')];

    it('is opened by a click on it, and offers nothing beyond its row of actions where it is listed', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: listed() });
        render(<App api={api} />);
        const user = userEvent.setup();

        const theirs = (await screen.findByText('From Bob.')).closest('article')!;

        for (const name of ['Open', 'Withdraw', 'Copy embed', 'Copy DID', 'More']) {
            expect([name, screen.queryByRole('button', { name })]).toStrictEqual([name, null]);
        }

        await user.click(screen.getByText('From Bob.'));
        await waitFor(() => expect(api.thread).toHaveBeenCalledWith('did:cid:2'));
        expect(window.location.pathname).toBe('/p/did:cid:2');
        // The post that is open is not opened again by a click on it.
        expect(theirs.isConnected).toBe(false);
        expect(document.querySelector('article.post.opens')).toBeNull();
    });

    it('is not opened by a click on something in it that does something of its own, or by selecting its text', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: listed() });
        render(<App api={api} />);

        const link = await screen.findByRole('link', { name: 'a link' });

        link.addEventListener('click', event => event.preventDefault());
        fireEvent.click(link);
        expect(api.thread).not.toHaveBeenCalled();

        // The end of a selection is a click as well.
        const selected = vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'From' } as Selection);

        fireEvent.click(screen.getByText('From Bob.'));
        expect(api.thread).not.toHaveBeenCalled();
        selected.mockRestore();

        // Nor by any button but the first one of the mouse.
        fireEvent.click(screen.getByText('From Bob.'), { button: 1 });
        expect(api.thread).not.toHaveBeenCalled();

        // The author's name goes to the author.
        fireEvent.click(within(screen.getByText('From Bob.').closest('article')!).getByRole('button', { name: /Posts by this author|did:cid/ }));
        await screen.findByRole('tab', { name: 'Posts' });
        expect(api.thread).not.toHaveBeenCalled();
    });

    it('offers what else can be done with it under one button, which the keyboard works as the mouse does', async () => {
        const { api } = services({ me: granted, timeline: listed() });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText(/^Mine, with/)).closest('article')!);
        const more = await screen.findByRole('button', { name: 'More' });

        // It is at the end of the post's header.
        expect(more.closest('header')).toBe(document.querySelector('article.post > header'));
        expect(more.getAttribute('aria-expanded')).toBe('false');
        expect(screen.queryByRole('menu')).toBeNull();

        await user.click(more);
        expect(more.getAttribute('aria-expanded')).toBe('true');
        expect(screen.getAllByRole('menuitem').map(each => each.textContent)).toStrictEqual(['Withdraw', 'Move…', 'Add to collection…', 'Save', 'Copy link', 'Copy embed', 'Copy DID', 'View source', 'Write a translation', 'Write a correction', 'Write something that uses this', 'Retract']);
        // The first is where the keyboard is, and the arrows go round.
        expect(document.activeElement?.textContent).toBe('Withdraw');
        await user.keyboard('{ArrowUp}');
        expect(document.activeElement?.textContent).toBe('Retract');
        await user.keyboard('{ArrowDown}{ArrowDown}');
        expect(document.activeElement?.textContent).toBe('Move…');

        // Escape puts it away and leaves the keyboard on the button.
        await user.keyboard('{Escape}');
        expect(screen.queryByRole('menu')).toBeNull();
        expect(document.activeElement).toBe(more);
        expect(api.withdraw).not.toHaveBeenCalled();

        // From the button as well, where the keyboard has gone back to it.
        await user.click(more);
        await user.keyboard('{Shift>}{Tab}{/Shift}');
        expect(document.activeElement).toBe(more);
        await user.keyboard('{Escape}');
        expect(screen.queryByRole('menu')).toBeNull();

        // And when the keyboard leaves it for something else.
        await user.click(more);
        await user.keyboard('{Shift>}{Tab}{Tab}{/Shift}');
        expect(screen.queryByRole('menu')).toBeNull();

        // So does a click anywhere else, and a second one on the button.
        await user.click(more);
        await user.click(screen.getByRole('heading', { name: 'Memepool' }));
        expect(screen.queryByRole('menu')).toBeNull();
        await user.click(more);
        await user.click(more);
        expect(screen.queryByRole('menu')).toBeNull();
    });

    it('says why a post could not be withdrawn, and leaves it open', async () => {
        const { api } = services({ me: granted, timeline: listed() });
        vi.mocked(api.withdraw).mockRejectedValue(new ApiError(502, 'the node did not answer'));
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText(/^Mine, with/)).closest('article')!);
        await choose(user, 'Withdraw');

        expect((await within(document.querySelector('.more') as HTMLElement).findByRole('status')).textContent).toContain('the node did not answer');
        expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy();
        expect(screen.getByText(/^Mine, with/)).toBeTruthy();
    });

    it('offers no embed of a post whose edit waits, and nothing that changes an earlier version', async () => {
        const mine = { ...listed()[0], current: 1, versions: [
            { opid: 'bafyone', type: 'create' as const, outcome: 'attributed' as const, position: { block: 1, time: '2026-11-21T12:00:00Z' } },
            { opid: 'bafytwo', type: 'update' as const, outcome: 'attributed' as const, position: { block: 2, time: '2026-11-22T12:00:00Z' } },
        ] };
        const { api, state } = services({ me: granted, timeline: [mine] });
        state.revisions['did:cid:1 bafyone'] = { ...mine, current: 0, memeplex: { ...mine.memeplex!, text: 'As it was at first.' } };
        state.unanchored['did:cid:1'] = { versionId: 'bafythree', memeplex: { ...mine.memeplex!, text: 'As I left it.' } };
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('As I left it.')).closest('article')!);
        await waitFor(() => expect(editWaits()).not.toBeNull());
        // An embed is of a version, and the one waiting is not one yet.
        expect(await offered(user)).toStrictEqual(['Withdraw', 'Move…', 'Add to collection…', 'Save', 'Copy link', 'Copy DID', 'View source']);

        // An earlier version is there to copy, and is not withdrawn by itself.
        await user.selectOptions(screen.getByLabelText('Version'), 'bafyone');
        await screen.findByText('As it was at first.');
        expect(await offered(user)).toStrictEqual(['Save', 'Copy link', 'Copy embed', 'Copy DID', 'View source', 'Write a translation', 'Write a correction', 'Write something that uses this', 'Retract']);
    });

    it('shows the text of a post as its author wrote it, and renders none of it', async () => {
        const text = 'Some *emphasis*, [a link](https://example.org/) and $x^2$.\n\n<b>bold</b>';
        const { api } = services({ me: granted, timeline: [post('did:cid:1', BOB, text)] });
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        expect(await screen.findByRole('link', { name: 'a link' })).toBeTruthy();
        await choose(user, 'View source');

        const source = document.querySelector('article.post pre.source') as HTMLElement;

        expect(source.textContent).toBe(text);
        expect(source.children).toHaveLength(0);
        expect(screen.queryByRole('link', { name: 'a link' })).toBeNull();
        // The same button puts it back as it is read.
        expect(await offered(user)).toContain('Hide source');
        await choose(user, 'Hide source');
        expect(document.querySelector('pre.source')).toBeNull();
        expect(screen.getByRole('link', { name: 'a link' })).toBeTruthy();
    });

    it('shows the source of an article, read from the node, and of an earlier version its own; a boost has none', async () => {
        const article = (cid: string, current: number): Publication => ({
            ...post('did:cid:1', BOB, ''), current,
            versions: [
                { opid: 'bafyone', type: 'create', outcome: 'attributed', position: { block: 1, time: '2026-11-21T12:00:00Z' } },
                { opid: 'bafytwo', type: 'update', outcome: 'attributed', position: { block: 2, time: '2026-11-22T12:00:00Z' } },
            ] as Publication['versions'],
            memeplex: { kind: 'post', author: BOB, title: 'An article', content: { cid, type: 'text/markdown', bytes: 9 } },
        });
        const original = post('did:cid:2', BOB, 'From Bob.');
        const boost = post('did:cid:9', BOB, '', { memeplex: { kind: 'post', author: BOB, target: 'did:cid:2', targetVersion: 'op-did:cid:2' } });
        const { api, state } = services({ me: granted, timeline: [article('bafybodytwo', 1)] });
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        state.bodies.bafybodytwo = '# Second\n\nAs it **is**.';
        state.bodies.bafybodyone = '# First\n\nAs it **was**.';
        state.revisions['did:cid:1 bafyone'] = article('bafybodyone', 0);
        state.known['did:cid:2'] = original;
        state.known['did:cid:9'] = boost;
        state.revisions['did:cid:2 op-did:cid:2'] = original;
        window.history.replaceState(null, '', '/articles');
        const view = render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await screen.findByRole('heading', { name: 'Second' });
        await choose(user, 'View source');
        await waitFor(() => expect(document.querySelector('article.post pre.source')?.textContent).toBe('# Second\n\nAs it **is**.'));
        expect(screen.queryByRole('heading', { name: 'Second' })).toBeNull();
        // The title is the entry's and is still there.
        expect(screen.getByText('An article')).toBeTruthy();

        await user.selectOptions(screen.getByLabelText('Version'), 'bafyone');
        await screen.findByRole('heading', { name: 'First' });
        await choose(user, 'View source');
        await waitFor(() => expect([...document.querySelectorAll('article.post pre.source')].map(each => each.textContent)).toContain('# First\n\nAs it **was**.'));
        view.unmount();

        window.history.replaceState(null, '', '/p/did:cid:9');
        render(<App api={api} />);
        await screen.findByText('From Bob.');
        expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
    });

    it('leaves the reader where they went while a post was being withdrawn', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: listed() });
        let done = () => {};
        vi.mocked(api.withdraw).mockImplementation(() => new Promise<void>(resolve => { done = resolve; }));
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText(/^Mine, with/)).closest('article')!);
        await choose(user, 'Withdraw');
        await user.click(screen.getByRole('button', { name: 'Back' }));
        await user.click((await screen.findByText('From Bob.')).closest('article')!);
        await waitFor(() => expect(api.thread).toHaveBeenCalledWith('did:cid:2'));

        done();
        await new Promise(resolve => { setTimeout(resolve, 50); });
        expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy();
        expect(window.location.pathname).toBe('/p/did:cid:2');
    });

    it('gives a card a link to what it shows, and keeps a click on a card that cannot be opened from opening what it is in', async () => {
        const QUOTE = 'did:cid:bagaaieraquotequotequotequotequotequotequotequotequotequote';
        const quoted = { ...post(QUOTE, BOB, 'What Bob wrote.'), versions: [{ opid: 'bafyquote', type: 'create' as const, outcome: 'attributed' as const }] };
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', ALICE, `See:\n\n![it](${QUOTE}?versionId=bafyquote)`)] });
        state.known[QUOTE] = quoted;
        state.revisions[`${QUOTE} bafyquote`] = quoted;
        const view = render(<App api={api} />);

        const card = (await screen.findByText('What Bob wrote.')).closest('.quoted') as HTMLElement;
        expect(within(card).getByRole('link').getAttribute('href')).toBe(`/p/${QUOTE}`);
        view.unmount();

        // Withdrawn since: the card says so, has no link, and a click on it opens nothing.
        state.revisions[`${QUOTE} bafyquote`] = { ...quoted, state: 'withdrawn' };
        render(<App api={api} />);
        const gone = (await screen.findByText('What Bob wrote.')).closest('.quoted') as HTMLElement;

        expect(within(gone).queryByRole('link')).toBeNull();
        fireEvent.click(screen.getByText('What Bob wrote.'));
        await new Promise(resolve => { setTimeout(resolve, 50); });
        expect(api.thread).not.toHaveBeenCalled();
    });

    it('goes from a boost that is open to the post it is of, which is where there is something to copy', async () => {
        const original = post('did:cid:2', BOB, 'From Bob.');
        const boost = post('did:cid:9', ALICE, '', { memeplex: { kind: 'post', author: ALICE, target: 'did:cid:2', targetVersion: 'op-did:cid:2' } });
        const { api, state } = services({ me: granted });
        state.known['did:cid:2'] = original;
        state.known['did:cid:9'] = boost;
        state.revisions['did:cid:2 op-did:cid:2'] = original;
        window.history.replaceState(null, '', '/p/did:cid:9');
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('From Bob.')).closest('article')!);
        await waitFor(() => expect(window.location.pathname).toBe('/p/did:cid:2'));
        expect(await offered(user)).toStrictEqual(['Save', 'Copy link', 'Copy embed', 'Copy DID', 'View source', 'Write a translation', 'Write a correction', 'Write something that uses this', 'Block']);
    });

    it('opens a reply from the thread it is in, and what a reply answers from the card above it', async () => {
        const root = post('did:cid:1', BOB, 'What Bob asked.');
        const reply: Publication = { ...post(REPLY, ALICE, 'What Alice answered.'), memeplex: { kind: 'reply', author: ALICE, text: 'What Alice answered.', target: 'did:cid:1', targetVersion: 'op-did:cid:1' } };
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [root] });
        state.known['did:cid:1'] = root;
        state.known[REPLY] = reply;
        state.revisions['did:cid:1 op-did:cid:1'] = root;
        vi.mocked(api.thread).mockImplementation(async did => (did === 'did:cid:1' ? [{ publication: reply, depth: 1 }] as never : []));
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.click((await screen.findByText('What Alice answered.')).closest('article')!);

        await waitFor(() => expect(api.thread).toHaveBeenCalledWith(REPLY));
        await waitFor(() => expect(window.location.pathname).toBe(`/p/${REPLY}`));
    });
});

describe('blocking an author', () => {
    const CAROL = 'did:cid:bagaaieracarolcarolcarolcarolcarolcarolcarolcarolcarolcaro';
    const HOME = 'did:cid:bagaaierahomehome';
    const WORK = 'did:cid:bagaaieraworkwork';
    const QUIET = 'did:cid:bagaaieraquietquiet';
    const both = () => [post('did:cid:1', ALICE, 'From Alice.'), post('did:cid:2', BOB, 'From Bob.')];
    const authorButton = (text: string) => within(screen.getByText(text).closest('article')!).getByRole('button', { name: /did:cid/ });
    // Services whose user has these feeds at the service, the first current.
    const keeping = (feeds: [string, FeedDocument][], timeline = both()) => {
        const made = services({ me: granted, timeline });

        made.state.feeds = feeds.map(([did, feed]) => ({ did, feed, version: 'v0' }));
        made.state.current = feeds[0][0];
        for (const each of timeline) {
            made.state.known[each.did!] = each;
        }

        return made;
    };
    const hidesOf = (state: ReturnType<typeof services>['state'], did: string) => state.feeds.find(each => each.did === did)?.feed?.hides;
    const blockedSection = () => (screen.queryByRole('heading', { name: 'Blocked' })?.closest('section') ?? null) as HTMLElement | null;
    const blockers = () => [...blockedSection()?.querySelectorAll('a') ?? []].map(each => each.textContent);

    it('leaves an author out of the timeline and their own page at once when they are blocked on their page, and after a reload', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB])], [WORK, homeOf([BOB], { title: 'Work' })]]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('From Bob.');
        await user.click(authorButton('From Bob.'));
        await user.click(await screen.findByRole('button', { name: 'Block' }));

        // Shown at once on the author's page, which names the feed that blocks them.
        expect(screen.queryByText('From Bob.')).toBeNull();
        expect(blockers()).toStrictEqual(['Home']);
        expect(screen.queryByRole('button', { name: 'Block' })).toBeNull();
        // Blocking does not unfollow.
        expect(screen.getByRole('button', { name: 'Unfollow' })).toBeTruthy();
        // Only the current feed blocks them.
        await waitFor(() => expect(hidesOf(state, HOME)).toStrictEqual([BOB]));
        expect(hidesOf(state, WORK)).toStrictEqual([]);

        await user.click(screen.getByRole('link', { name: 'Memepool' }));
        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(screen.queryByText('From Bob.')).toBeNull();
        cleanup();

        render(<App api={api} />);
        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(screen.queryByText('From Bob.')).toBeNull();
    });

    it('names on a blocked author\'s page the current feed and each included feed that blocks them, and unblocks them in each', async () => {
        const { api, state } = keeping([
            [HOME, homeOf([BOB], { hides: [BOB], includes: [QUIET] })],
            [QUIET, homeOf([], { title: 'Quiet', hides: [BOB] })],
            [WORK, homeOf([], { title: 'Work', hides: [BOB] })],
        ]);
        window.history.replaceState(null, '', `/a/${BOB}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        // Work blocks Bob too, but the current feed does not include it.
        await waitFor(() => expect(blockers()).toStrictEqual(['Home', 'Quiet']));
        expect(screen.queryByText('From Bob.')).toBeNull();
        expect(screen.queryByText('Nothing here yet.')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Block' })).toBeNull();

        await user.click(screen.getByRole('button', { name: 'Unblock in Quiet' }));
        expect(blockers()).toStrictEqual(['Home']);
        await waitFor(() => expect(hidesOf(state, QUIET)).toStrictEqual([]));
        await user.click(screen.getByRole('button', { name: 'Unblock in Home' }));

        expect(blockedSection()).toBeNull();
        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Block' })).toBeTruthy();
        await waitFor(() => expect([hidesOf(state, HOME), hidesOf(state, WORK)]).toStrictEqual([[], [BOB]]));
    });

    it('offers Block and Unblock in the menu of an open post, and neither for the user\'s own post', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB])]]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('From Bob.')).closest('article')!);
        await waitFor(async () => expect(await offered(user)).toStrictEqual(['Save', 'Copy link', 'Copy embed', 'Copy DID', 'View source', 'Write a translation', 'Write a correction', 'Write something that uses this', 'Block']));
        await choose(user, 'Block');
        await waitFor(() => expect(hidesOf(state, HOME)).toStrictEqual([BOB]));
        cleanup();

        // The post stays open once its author is blocked, and offers Unblock.
        state.feeds = [{ did: HOME, feed: homeOf([BOB]), version: 'v5' }];
        render(<App api={api} />);
        await user.click((await screen.findByText('From Bob.')).closest('article')!);
        await choose(user, 'Block');
        await waitFor(() => expect(hidesOf(state, HOME)).toStrictEqual([BOB]));
        await waitFor(async () => expect(await offered(user)).toContain('Unblock'));
        await choose(user, 'Unblock');
        await waitFor(() => expect(hidesOf(state, HOME)).toStrictEqual([]));
        cleanup();

        window.history.replaceState(null, '', '/p/did:cid:1');
        render(<App api={api} />);
        await screen.findByText('From Alice.');
        expect((await offered(user)).filter(name => /block/i.test(name ?? ''))).toStrictEqual([]);
    });

    it('offers a visitor no way to block', async () => {
        const { api, state } = services({ timeline: both() });
        state.known['did:cid:2'] = both()[1];
        window.history.replaceState(null, '', '/p/did:cid:2');
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('From Bob.');
        expect((await offered(user)).filter(name => /block/i.test(name ?? ''))).toStrictEqual([]);
        cleanup();

        window.history.replaceState(null, '', `/a/${BOB}`);
        render(<App api={api} />);
        await screen.findByText('From Bob.');
        expect(screen.queryByRole('button', { name: /block/i })).toBeNull();
        expect(blockedSection()).toBeNull();
    });

    it('leaves a blocked author\'s reply out of a thread, with the replies under it', async () => {
        const root = post('did:cid:1', ALICE, 'What Alice asked.');
        const reply = (did: string, author: string, text: string, target: string): Publication => ({
            ...post(did, author, text), memeplex: { kind: 'reply', author, text, target, targetVersion: `op-${target}` },
        });
        const { api } = keeping([[HOME, homeOf([], { hides: [BOB] })]], [root]);
        vi.mocked(api.thread).mockResolvedValue([
            { publication: reply('did:cid:r1', BOB, 'What Bob answered.', 'did:cid:1'), depth: 1 },
            { publication: reply('did:cid:r2', CAROL, 'What Carol said to Bob.', 'did:cid:r1'), depth: 2 },
            { publication: reply('did:cid:r3', CAROL, 'What Carol said to Alice.', 'did:cid:1'), depth: 1 },
        ]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        expect(await screen.findByText('What Carol said to Alice.')).toBeTruthy();
        expect(screen.queryByText('What Bob answered.')).toBeNull();
        expect(screen.queryByText('What Carol said to Bob.')).toBeNull();
        expect(document.querySelector('p.collapsed')).toBeNull();
    });

    it('shows a blocked author\'s post in a boost or a quote as one line that says it cannot be shown', async () => {
        const QUOTE = 'did:cid:bagaaieraquotequotequotequotequotequotequotequotequotequote';
        const carols = { ...post(QUOTE, CAROL, 'What Carol wrote.'), versions: [{ opid: 'bafyquote', type: 'create' as const, outcome: 'attributed' as const }] };
        const boost = post('did:cid:b', BOB, '', { memeplex: { kind: 'post', author: BOB, target: QUOTE, targetVersion: 'bafyquote' } });
        const quote = post('did:cid:q', BOB, `Bob on Carol:\n\n![her post](${QUOTE}?versionId=bafyquote)`);
        const { api, state } = keeping([[HOME, homeOf([BOB], { hides: [CAROL] })]], [boost, quote]);
        state.known[QUOTE] = carols;
        state.revisions[`${QUOTE} bafyquote`] = carols;
        render(<App api={api} />);

        expect(await screen.findByText('Bob on Carol:')).toBeTruthy();
        await waitFor(() => expect(screen.getByText(/The post cannot be shown/)).toBeTruthy());
        // The quote's embed is tried as an image, which the service does not have.
        const image = await waitFor(() => document.querySelector<HTMLImageElement>('.embed img')!);
        fireEvent.error(image);
        expect((await screen.findByText('her post')).closest('.embed')!.textContent).toBe('her post: this cannot be shown.');
        expect(screen.queryByText('What Carol wrote.')).toBeNull();
        expect(document.querySelector('.embed.card')).toBeNull();
        // Bob's boost and quote stay listed.
        expect(document.querySelectorAll('article.post')).toHaveLength(2);
    });
});

describe('labels from trusted labellers', () => {
    const CAROL = 'did:cid:bagaaieracarolcarolcarolcarolcarolcarolcarolcarolcarolcaro';
    const DAVE = 'did:cid:bagaaieradavedavedavedavedavedavedavedavedavedavedavedave';
    const KEY = `memepool.labellers.${ALICE}`;
    const lastLabellers = (state: { labellers: string[][] }) => state.labellers[state.labellers.length - 1];
    const collapsedLine = (text: RegExp) => screen.findByText((_, element) => element?.tagName === 'P' && element.classList.contains('collapsed') && text.test(element.textContent ?? ''));

    afterEach(() => {
        document.head.querySelectorAll('meta[name="memepool:labellers"]').forEach(tag => tag.remove());
    });

    it('collapses a post a site labeller labelled spam in the timeline, and shows another label without hiding anything', async () => {
        siteNames(CAROL);
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', BOB, 'Buy now.'), post('did:cid:2', BOB, 'A claim.')] });
        state.labels['did:cid:1'] = [{ tag: 'spam', author: CAROL }];
        state.labels['did:cid:2'] = [{ tag: 'misleading', author: CAROL }, { tag: 'spam', author: DAVE }];
        render(<App api={api} />);
        const user = userEvent.setup();

        const line = await collapsedLine(/^Post labelled spam by .*Show$/);
        expect(within(line).getByRole('button', { name: /did:cid/ }).textContent).toContain('did:cid:bagaai');
        expect(screen.queryByText('Buy now.')).toBeNull();
        // A label that does not collapse is shown next to the post, with who applied it.
        expect(screen.getByText('A claim.')).toBeTruthy();
        const labels = screen.getByText('A claim.').closest('article')!.querySelector('.labels')!;
        expect(labels.textContent).toMatch(/^Labelled misleading by /);
        // Dave is not a labeller in the feed, so his label is not asked for.
        expect(state.feeds[0].feed!.labellers).toStrictEqual([CAROL]);

        await user.click(within(line).getByRole('button', { name: 'Show' }));
        expect(screen.getByText('Buy now.')).toBeTruthy();

        // An edit is another version, which is collapsed again.
        state.timeline = [
            post('did:cid:1', BOB, 'Buy more.', { versions: [{ opid: 'op-edited', type: 'update', outcome: 'attributed', position: { block: 2, time: '2026-11-21T13:00:00Z' } }] }),
            post('did:cid:2', BOB, 'A claim.'),
        ];
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await collapsedLine(/^Post labelled spam by .*Show$/);
        expect(screen.queryByText('Buy more.')).toBeNull();
    });

    it('collapses a labelled reply in a thread and a labelled post opened by its link', async () => {
        siteNames(CAROL);
        const root = post('did:cid:1', BOB, 'Something nsfw.');
        const reply: Publication = { ...post('did:cid:r1', BOB, 'Spam reply.'), memeplex: { kind: 'reply', author: BOB, text: 'Spam reply.', target: 'did:cid:1', targetVersion: 'op-did:cid:1' } };
        const { api, state } = services({ me: granted });
        state.known['did:cid:1'] = root;
        state.labels['did:cid:1'] = [{ tag: 'nsfw', author: CAROL }];
        state.labels['did:cid:r1'] = [{ tag: 'spam', author: CAROL }];
        vi.mocked(api.thread).mockResolvedValue([{ publication: reply, depth: 1 }]);
        window.history.replaceState(null, '', '/p/did:cid:1');
        render(<App api={api} />);
        const user = userEvent.setup();

        await collapsedLine(/^Post labelled nsfw by /);
        await collapsedLine(/^Reply labelled spam by /);
        expect(screen.queryByText('Something nsfw.')).toBeNull();
        expect(screen.queryByText('Spam reply.')).toBeNull();

        await user.click(screen.getAllByRole('button', { name: 'Show' })[0]);
        expect(screen.getByText('Something nsfw.')).toBeTruthy();
        expect(screen.queryByText('Spam reply.')).toBeNull();
    });

    it('collapses a labelled post inside a boost and a quote', async () => {
        siteNames(CAROL);
        const QUOTE = 'did:cid:bagaaieraquotequotequotequotequotequotequotequotequotequote';
        const daves = { ...post(QUOTE, DAVE, 'What Dave wrote.'), versions: [{ opid: 'bafyquote', type: 'create' as const, outcome: 'attributed' as const }] };
        const boost = post('did:cid:b', BOB, '', { memeplex: { kind: 'post', author: BOB, target: QUOTE, targetVersion: 'bafyquote' } });
        const quote = post('did:cid:q', BOB, `Bob on Dave:\n\n![it](${QUOTE}?versionId=bafyquote)`);
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [boost, quote] });
        state.known[QUOTE] = daves;
        state.revisions[`${QUOTE} bafyquote`] = daves;
        state.labels[QUOTE] = [{ tag: 'spam', author: CAROL }];
        render(<App api={api} />);

        expect(await screen.findByText('Bob on Dave:')).toBeTruthy();
        await waitFor(() => expect(document.querySelectorAll('p.collapsed')).toHaveLength(2));
        expect(screen.queryByText('What Dave wrote.')).toBeNull();
        expect([...document.querySelectorAll('p.collapsed')].every(line => /^Post labelled spam by /.test(line.textContent ?? ''))).toBe(true);
    });

    it('collapses a post for the labels the indexer marks as hiding, and makes the first feed hide spam and nsfw', async () => {
        siteNames(CAROL);
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', BOB, 'Marked.'), post('did:cid:2', BOB, 'Not marked.')] });
        // The mark decides, not the tag: the indexer marked Carol's "misleading" label here.
        state.labels['did:cid:1'] = [{ tag: 'misleading', author: CAROL, hides: true }];
        state.labels['did:cid:2'] = [{ tag: 'satire', author: CAROL }];
        render(<App api={api} />);

        await collapsedLine(/^Post labelled misleading by .*Show$/);
        expect(screen.queryByText('Marked.')).toBeNull();
        expect(screen.getByText('Not marked.')).toBeTruthy();
        expect(state.feeds[0].feed!.hideLabels).toStrictEqual(['spam', 'nsfw']);
    });

    it('does not collapse a post the user labelled, or the user\'s own post, and shows those labels', async () => {
        siteNames(CAROL);
        localStorage.setItem(KEY, JSON.stringify({ added: [ALICE], removed: [] }));
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', BOB, 'Bob\'s post.'), post('did:cid:2', ALICE, 'Alice\'s post.')] });
        state.labels['did:cid:1'] = [{ tag: 'spam', author: ALICE }];
        state.labels['did:cid:2'] = [{ tag: 'spam', author: CAROL }];
        render(<App api={api} />);

        expect(await screen.findByText('Bob\'s post.')).toBeTruthy();
        expect(screen.getByText('Alice\'s post.')).toBeTruthy();
        expect(document.querySelector('p.collapsed')).toBeNull();
        expect(document.querySelectorAll('.labels')).toHaveLength(2);
        expect(state.feeds[0].feed!.labellers).toStrictEqual([CAROL, ALICE]);
    });

    it('uses and stops using an author\'s labels from their page, in the current feed', async () => {
        siteNames(CAROL);
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', BOB, 'From Bob.'), post('did:cid:2', ALICE, 'From Alice.')] });
        render(<App api={api} />);
        const user = userEvent.setup();
        const feed = () => state.feeds[0].feed!;

        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(feed().labellers).toStrictEqual([CAROL]);

        // On Bob's page, the user starts using his labels, and what is shown is read again with them.
        await user.click(within(screen.getByText('From Bob.').closest('article')!).getByRole('button', { name: /did:cid/ }));
        const made = vi.mocked(api.through).mock.calls.length;
        await user.click(await screen.findByRole('button', { name: 'Use their labels' }));
        expect(screen.getByRole('button', { name: 'Stop using their labels' })).toBeTruthy();
        await waitFor(() => expect(feed().labellers).toStrictEqual([CAROL, BOB]));
        await waitFor(() => expect(vi.mocked(api.through).mock.calls.length).toBeGreaterThan(made));
        await user.click(screen.getByRole('button', { name: 'Stop using their labels' }));
        await waitFor(() => expect(feed().labellers).toStrictEqual([CAROL]));
        expect(localStorage.getItem(KEY)).toBeNull();
        // The user's own page no longer lists labellers: the feed's page does.
        await user.click(within(document.querySelector('header.top') as HTMLElement).getByRole('button', { name: /did:cid/ }));
        await screen.findByRole('heading', { name: /^Posts/ });
        expect(screen.queryByRole('heading', { name: 'Labellers' })).toBeNull();
    });

    it('makes the first feed\'s labellers from the stored choices it can use', async () => {
        siteNames(`${CAROL},not-a-did`);
        localStorage.setItem(KEY, JSON.stringify({ added: [42, 'someone', DAVE], removed: 'all' }));
        const first = services({ me: granted, timeline: [post('did:cid:2', ALICE, 'From Alice.')] });
        render(<App api={first.api} />);

        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(first.state.feeds[0].feed!.labellers).toStrictEqual([CAROL, DAVE]);
        cleanup();

        localStorage.setItem(KEY, '{not json');
        const second = services({ me: granted, timeline: [post('did:cid:2', ALICE, 'From Alice.')] });
        render(<App api={second.api} />);
        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(second.state.feeds[0].feed!.labellers).toStrictEqual([CAROL]);
    });

    it('applies the site\'s labellers for a visitor, and offers a visitor no way to change them', async () => {
        siteNames(CAROL);
        const { api, state } = services({ timeline: [post('did:cid:1', BOB, 'Buy now.')] });
        state.labels['did:cid:1'] = [{ tag: 'spam', author: CAROL }];
        window.history.replaceState(null, '', `/a/${BOB}`);
        render(<App api={api} />);

        await collapsedLine(/^Post labelled spam by /);
        expect(lastLabellers(state)).toStrictEqual([CAROL]);
        expect(screen.queryByRole('button', { name: 'Use their labels' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Stop using their labels' })).toBeNull();
    });

    it('asks for no labels where no labeller is in effect', async () => {
        const { api, state } = services({ me: granted, timeline: [post('did:cid:2', ALICE, 'From Alice.')] });
        render(<App api={api} />);

        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(state.labellers).toStrictEqual([]);
        expect(state.feeds[0].feed!.labellers).toStrictEqual([]);
    });
});

describe('an author\'s articles and papers', () => {
    const lastRead = (api: Api) => vi.mocked(api.timeline).mock.calls.slice(-1)[0];
    const article = (did: string, author: string, title: string): Publication =>
        ({ ...post(did, author, ''), memeplex: { kind: 'post', author, title, content: { cid: `bafy${did.slice(-1)}`, type: 'text/markdown', bytes: 3 } } });
    const paper = (did: string, author: string, title: string): Publication =>
        ({ ...post(did, author, ''), memeplex: { kind: 'paper', author, title, summary: 'About it.', authors: [author], content: { cid: `bafy${did.slice(-1)}`, type: 'text/markdown', bytes: 3 } } });
    const all = () => [post('did:cid:1', BOB, 'A note from Bob.'), article('did:cid:2', BOB, 'An article by Bob'), paper('did:cid:3', BOB, 'A paper by Bob')];

    it('are each listed apart from the author\'s posts, as they are on a reader\'s timeline', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: all() });
        render(<App api={api} />);
        const user = userEvent.setup();

        // A reader's timeline lists posts, articles and papers on tabs of their own.
        await screen.findByText('A note from Bob.');
        expect(screen.queryByText('An article by Bob')).toBeNull();
        expect(screen.queryByText('A paper by Bob')).toBeNull();
        await user.click(screen.getByRole('tab', { name: 'Articles' }));
        expect(await screen.findByText('An article by Bob')).toBeTruthy();
        expect(screen.queryByText('A note from Bob.')).toBeNull();
        await user.click(screen.getByRole('tab', { name: 'Posts' }));
        await screen.findByText('A note from Bob.');

        await user.click(within(screen.getByText('A note from Bob.').closest('article')!).getByRole('button', { name: /Posts by this author|did:cid/ }));

        // The author's posts are those with no title.
        await waitFor(() => expect(lastRead(api)).toStrictEqual([[BOB], 0, ['post'], false]));
        await waitFor(() => expect(screen.queryByText('An article by Bob')).toBeNull());
        expect(screen.getByText('A note from Bob.')).toBeTruthy();
        expect(screen.queryByText('A paper by Bob')).toBeNull();
        expect(screen.getAllByRole('tab').map(each => each.textContent)).toStrictEqual(['Posts', 'Articles', 'Papers', 'Replies', 'Feeds', 'Collections']);

        await user.click(screen.getByRole('tab', { name: 'Articles' }));
        expect(await screen.findByText('An article by Bob')).toBeTruthy();
        expect(lastRead(api)).toStrictEqual([[BOB], 0, ['post'], true]);
        expect(screen.queryByText('A note from Bob.')).toBeNull();
        expect(screen.getByRole('heading', { name: /Articles/ })).toBeTruthy();
        expect(window.location.pathname).toBe(`/a/${BOB}/articles`);

        await user.click(screen.getByRole('tab', { name: 'Papers' }));
        expect(await screen.findByText('A paper by Bob')).toBeTruthy();
        expect(lastRead(api)).toStrictEqual([[BOB], 0, ['paper']]);
        expect(screen.queryByText('An article by Bob')).toBeNull();
        expect(window.location.pathname).toBe(`/a/${BOB}/papers`);
    });

    it('are what a link to them shows, and what a link copied there names', async () => {
        const { api } = services({ me: granted, timeline: all() });
        const copied: string[] = [];
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
        window.history.replaceState(null, '', `/a/${BOB}/papers`);
        render(<App api={api} />);

        expect(await screen.findByText('A paper by Bob')).toBeTruthy();
        expect(screen.getByRole('tab', { name: 'Papers' }).getAttribute('aria-selected')).toBe('true');
        expect(screen.queryByText('A note from Bob.')).toBeNull();

        fireEvent.click(within(document.querySelector('.author') as HTMLElement).getByRole('button', { name: 'Copy link' }));
        await waitFor(() => expect(copied).toStrictEqual([`${window.location.origin}/a/${BOB}/papers`]));
    });

    it('have what the reader published and waits to be anchored each in its own list', async () => {
        const { api } = services({ me: granted });
        localStorage.setItem(`memepool.waiting.${ALICE}`, JSON.stringify([
            { did: 'did:cid:w1', text: 'A waiting note.' },
            { did: 'did:cid:w2', title: 'A waiting article' },
            { did: 'did:cid:w3', title: 'A waiting paper', paper: true },
            { did: 'did:cid:w4', text: 'A waiting reply.', target: 'did:cid:9' },
        ]));
        render(<App api={api} />);
        const user = userEvent.setup();

        const shown = () => ['A waiting note.', 'A waiting article', 'A waiting paper', 'A waiting reply.'].filter(text => screen.queryByText(text));

        // The reader's timeline has each but the reply on its own tab.
        await screen.findByText('A waiting note.');
        expect(shown()).toStrictEqual(['A waiting note.']);
        await user.click(screen.getByRole('tab', { name: 'Articles' }));
        await screen.findByText('A waiting article');
        expect(shown()).toStrictEqual(['A waiting article']);
        await user.click(screen.getByRole('tab', { name: 'Papers' }));
        await screen.findByText('A waiting paper');
        expect(shown()).toStrictEqual(['A waiting paper']);

        await user.click(within(document.querySelector('header.top') as HTMLElement).getByRole('button', { name: /did:cid/ }));
        await screen.findByRole('tab', { name: 'Articles' });
        const waits = async (tab: string) => {
            await user.click(screen.getByRole('tab', { name: tab }));
            await screen.findByRole('heading', { name: new RegExp(tab) });

            return shown();
        };

        expect(await waits('Articles')).toStrictEqual(['A waiting article']);
        expect(await waits('Papers')).toStrictEqual(['A waiting paper']);
        expect(await waits('Replies')).toStrictEqual(['A waiting reply.']);
        expect(await waits('Posts')).toStrictEqual(['A waiting note.']);
    });
});

describe('what the reader published that waits to be anchored', () => {
    const publishing = async (text: string, did: string) => {
        const made = services({ me: granted, timeline: [post('did:cid:1', ALICE, 'Anchored.')] });
        vi.mocked(made.api.publish).mockResolvedValue(did);
        const view = render(<App api={made.api} />);
        const user = userEvent.setup();

        await user.type(await screen.findByLabelText('Post'), text);
        await user.click(screen.getByRole('button', { name: 'Publish' }));

        return { ...made, view, user };
    };
    const waitingCard = async (text: string) => (await screen.findByText(text)).closest('article') as HTMLElement;
    // What the card's header says in its tooltip, which is the only sign that it waits.
    const waits = (card: HTMLElement) => card.querySelector('header')!.title;

    it('is shown as the reader\'s post, marked as waiting, with the chain it waits on once the service says', async () => {
        const { state, user } = await publishing('Not anchored **yet**.', 'did:cid:new');
        const card = await waitingCard('yet');

        // It is the reader's, shown as a post is: who wrote it and what it says.
        expect(within(card).getByTitle(ALICE)).toBeTruthy();
        expect(within(card).getByText('yet').tagName).toBe('STRONG');
        expect(waits(card)).toBe('Waiting to be anchored');

        state.states['did:cid:new'] = { state: 'pending', registry: 'BTC:mainnet' };
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(waits(card)).toBe('Waiting to be anchored on BTC:mainnet'));
    });

    it('has no badge and nothing said of its waiting but its tooltip, and keeps the notice and Dismiss when it will never be published', async () => {
        const { state, user } = await publishing('Not anchored yet.', 'did:cid:new');
        const card = await waitingCard('Not anchored yet.');

        expect(waits(card)).toBe('Waiting to be anchored');
        expect(card.querySelector('.badge')).toBeNull();
        expect(within(card).queryByRole('status')).toBeNull();
        expect(card.className).toBe('post');
        expect(pageText()).not.toMatch(/waiting to be anchored/i);

        state.states['did:cid:new'] = { state: 'none' };
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(within(card).getByRole('status').textContent).toBe('Not published'));
        expect(waits(card)).toBe('');
        expect(within(card).getByRole('button', { name: 'Dismiss' })).toBeTruthy();
    });

    it('is still there when the page is read anew, for the reader who published it and no other', async () => {
        const { api, state, view } = await publishing('Kept across a reload.', 'did:cid:new');
        state.states['did:cid:new'] = { state: 'pending', registry: 'SOL:mainnet-beta' };
        await waitingCard('Kept across a reload.');
        view.unmount();

        const again = render(<App api={api} />);
        const card = await waitingCard('Kept across a reload.');
        await waitFor(() => expect(waits(card)).toBe('Waiting to be anchored on SOL:mainnet-beta'));
        again.unmount();

        // Another reader signs in on this browser.
        state.me = { did: BOB, grant: 'did:cid:bobs', registry: 'BTC:mainnet' };
        render(<App api={api} />);
        await screen.findByRole('link', { name: 'Settings' });
        await screen.findByRole('heading', { name: /Timeline/ });
        expect(screen.queryByText('Kept across a reload.')).toBeNull();
    });

    it('carries the same tooltip, and nothing else, among the reader\'s own posts', async () => {
        const { state, user } = await publishing('Not anchored yet.', 'did:cid:new');
        state.states['did:cid:new'] = { state: 'pending', registry: 'BTC:mainnet' };
        await waitingCard('Not anchored yet.');

        await user.click(within(document.querySelector('header.top') as HTMLElement).getByRole('button', { name: /did:cid/ }));
        await screen.findByRole('tab', { name: 'Posts', selected: true });
        const card = await waitingCard('Not anchored yet.');
        await waitFor(() => expect(waits(card)).toBe('Waiting to be anchored on BTC:mainnet'));
        expect(card.querySelector('.badge')).toBeNull();
        expect(pageText()).not.toMatch(/waiting to be anchored/i);
    });

    it('is put away once the indexer shows it, or the service says it is published', async () => {
        const { api, state, view, user } = await publishing('Soon published.', 'did:cid:new');
        await waitingCard('Soon published.');

        // The service says so before the indexer has it.
        state.states['did:cid:new'] = { state: 'published', registry: 'BTC:mainnet' };
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(screen.queryByText('Soon published.')).toBeNull());
        expect(JSON.parse(localStorage.getItem(`memepool.waiting.${ALICE}`)!)).toStrictEqual([]);
        view.unmount();

        // And it is not back when the page is read anew.
        render(<App api={api} />);
        await screen.findByText('Anchored.');
        expect(screen.queryByText('Soon published.')).toBeNull();
    });

    it('says when it will never be published, and is the reader\'s to put away', async () => {
        const { state, user } = await publishing('Too late.', 'did:cid:new');
        state.states['did:cid:new'] = { state: 'none' };
        await user.click(screen.getByRole('button', { name: 'Refresh' }));

        const card = await waitingCard('Too late.');
        await waitFor(() => expect(within(card).getByRole('status').textContent).toBe('Not published'));
        expect(within(card).getByText(/will not be published/)).toBeTruthy();

        await user.click(within(card).getByRole('button', { name: 'Dismiss' }));
        expect(screen.queryByText('Too late.')).toBeNull();
        expect(JSON.parse(localStorage.getItem(`memepool.waiting.${ALICE}`)!)).toStrictEqual([]);
    });

    it('stays as it is when the service cannot say, and is not undone by what the browser kept that is no entry', async () => {
        localStorage.setItem(`memepool.waiting.${ALICE}`, JSON.stringify([{ did: 'did:cid:kept', text: 'Kept.' }, 'nonsense', { text: 'no did' }, null, { did: 7 }]));
        const { api } = services({ me: granted });
        vi.mocked(api.state).mockRejectedValue(new Error('the service is away'));
        render(<App api={api} />);

        const card = await waitingCard('Kept.');
        await waitFor(() => expect(api.state).toHaveBeenCalledWith('did:cid:kept'));
        expect(waits(card)).toBe('Waiting to be anchored');
        expect(document.querySelectorAll('article header[title^="Waiting to be anchored"]')).toHaveLength(1);

        localStorage.setItem(`memepool.waiting.${BOB}`, '{not json');
        cleanup();
        render(<App api={services({ me: { did: BOB, grant: 'did:cid:bobs' } }).api} />);
        expect(await screen.findByText('Nothing here yet.')).toBeTruthy();
    });

    it('is not lost to another page of the same reader, which writes what it changed and leaves the rest', async () => {
        const KEY = `memepool.waiting.${ALICE}`;
        const { state, user } = await publishing('Published in this page.', 'did:cid:here');
        await waitingCard('Published in this page.');

        // Another page of this reader publishes, and this one knows nothing of it.
        localStorage.setItem(KEY, JSON.stringify([...JSON.parse(localStorage.getItem(KEY)!), { did: 'did:cid:there', text: 'Published in another page.' }]));

        // This page changes its own entry, and then puts it away.
        state.states['did:cid:here'] = { state: 'pending', registry: 'BTC:mainnet' };
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(JSON.parse(localStorage.getItem(KEY)!)).toStrictEqual([
            { did: 'did:cid:there', text: 'Published in another page.' },
            { did: 'did:cid:here', text: 'Published in this page.', registry: 'BTC:mainnet' },
        ]));

        state.states['did:cid:here'] = { state: 'published' };
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(JSON.parse(localStorage.getItem(KEY)!)).toStrictEqual([{ did: 'did:cid:there', text: 'Published in another page.' }]));
    });

    it('takes up what another page of the reader writes, and does not bring back what that page put away', async () => {
        const KEY = `memepool.waiting.${ALICE}`;
        // Both pages hold an entry that will never be published.
        localStorage.setItem(KEY, JSON.stringify([{ did: 'did:cid:failed', text: 'Never published.', failed: true }]));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', ALICE, 'Anchored.')] });
        vi.mocked(api.publish).mockResolvedValue('did:cid:new');
        render(<App api={api} />);
        const user = userEvent.setup();
        const another = (entries: unknown[]) => {
            localStorage.setItem(KEY, JSON.stringify(entries));
            fireEvent(window, new StorageEvent('storage', { key: KEY, newValue: JSON.stringify(entries) }));
        };

        await waitingCard('Never published.');
        await screen.findByText('Anchored.');

        // The other page dismisses it.
        another([]);
        await waitFor(() => expect(screen.queryByText('Never published.')).toBeNull());

        // This page then publishes something else, and writes no dismissed entry back.
        await user.type(screen.getByLabelText('Post'), 'Something else.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        await waitingCard('Something else.');
        await waitFor(() => expect(JSON.parse(localStorage.getItem(KEY)!)).toStrictEqual([{ did: 'did:cid:new', text: 'Something else.' }]));

        // What the other page publishes is shown here as waiting too.
        another([{ did: 'did:cid:new', text: 'Something else.' }, { did: 'did:cid:there', text: 'From the other page.' }]);
        expect(await waitingCard('From the other page.')).not.toBeNull();

        // A write to another reader's list, or to something else, is not this page's.
        fireEvent(window, new StorageEvent('storage', { key: `memepool.waiting.${BOB}`, newValue: '[]' }));
        fireEvent(window, new StorageEvent('storage', { key: 'memepool.follows', newValue: '[]' }));
        expect(screen.getByText('From the other page.')).toBeTruthy();
    });

    it('is the list of whoever is signed in, when that changes under the page', async () => {
        localStorage.setItem(`memepool.waiting.${ALICE}`, JSON.stringify([{ did: 'did:cid:hers', text: 'Alice wrote this.' }]));
        localStorage.setItem(`memepool.waiting.${BOB}`, JSON.stringify([{ did: 'did:cid:his', text: 'Bob wrote this.' }]));
        const { api, state } = services({ me: { did: ALICE, link: 'archon://auth?grant=x' } });
        render(<App api={api} />);
        const user = userEvent.setup();

        await waitingCard('Alice wrote this.');

        // Another page signs in as Bob, and this one learns of it when it asks who is signed in.
        state.me = { did: BOB, link: 'archon://auth?grant=y' };
        await user.click(screen.getByRole('button', { name: 'I have approved it' }));

        expect(await waitingCard('Bob wrote this.')).not.toBeNull();
        expect(screen.queryByText('Alice wrote this.')).toBeNull();
        // Neither reader's list is written over with the other's.
        expect(JSON.parse(localStorage.getItem(`memepool.waiting.${ALICE}`)!)).toStrictEqual([{ did: 'did:cid:hers', text: 'Alice wrote this.' }]);
        expect(JSON.parse(localStorage.getItem(`memepool.waiting.${BOB}`)!)).toStrictEqual([{ did: 'did:cid:his', text: 'Bob wrote this.' }]);
    });

    it('is a reply in its thread, kept and marked in the same way', async () => {
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', ALICE, 'From Alice.')] });
        vi.mocked(api.publish).mockResolvedValue('did:cid:reply');
        state.states['did:cid:reply'] = { state: 'pending', registry: 'BTC:mainnet' };
        const view = render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('From Alice.')).closest('article')!);
        await user.type(await screen.findByLabelText('Reply'), 'A reply that waits.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        const card = await waitingCard('A reply that waits.');
        await waitFor(() => expect(waits(card)).toBe('Waiting to be anchored on BTC:mainnet'));
        expect(card.querySelector('.badge')).toBeNull();
        expect(pageText()).not.toMatch(/waiting to be anchored/i);
        view.unmount();

        render(<App api={api} />);
        await user.click((await screen.findByText('From Alice.')).closest('article')!);
        expect(waits(await waitingCard('A reply that waits.'))).toBe('Waiting to be anchored on BTC:mainnet');
    });
});

describe('a boost', () => {
    const ORIGINAL = 'did:cid:bagaaieraoriginaloriginaloriginaloriginaloriginalorigina';
    const MIDDLE = 'did:cid:bagaaieramiddlemiddlemiddlemiddlemiddlemiddlemiddlemiddl';
    // A boost names what it is of and the version of it.
    const boostOf = (did: string, author: string, target: string, targetVersion = `op-${target}`): Publication =>
        ({ ...post(did, author, ''), memeplex: { kind: 'post', author, target, targetVersion, grant: 'did:cid:grant' } });
    // The indexer has a publication as it is, and as it was at its first version.
    const has = (state: ReturnType<typeof services>['state'], publication: Publication) => {
        state.known[publication.did!] = publication;
        state.revisions[`${publication.did} ${publication.versions[0].opid}`] = publication;
    };

    it('is shown as the post it is of, under who boosted it', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [boostOf('did:cid:boost', ALICE, ORIGINAL)] });
        has(state, post(ORIGINAL, BOB, 'What **Bob** wrote.'));
        state.people[ALICE] = { name: 'Alice' };
        state.people[BOB] = { name: 'Bob B.' };
        render(<App api={api} />);

        const entry = (await screen.findByText('boosted')).closest('article')!;

        // Who boosted, and then the post as it is shown anywhere: its author and its text.
        expect(await within(entry.querySelector('.boosted') as HTMLElement).findByText('Alice')).toBeTruthy();
        const original = await waitFor(() => entry.querySelector('.original') as HTMLElement);
        expect(await within(original).findByText('Bob B.')).toBeTruthy();
        expect(within(original).getByText('Bob').tagName).toBe('STRONG');
        // It is asked for at the version the boost names.
        expect(api.revision).toHaveBeenCalledWith(ORIGINAL, `op-${ORIGINAL}`);
        expect(screen.queryByText(/A boost of/)).toBeNull();
    });

    it('shows the version boosted, whatever the post says since', async () => {
        const { api, state } = services({ me: granted, timeline: [boostOf('did:cid:boost', ALICE, ORIGINAL)] });
        const first = post(ORIGINAL, BOB, 'What Bob wrote.');
        has(state, first);
        // Bob has edited the post since, and the indexer shows the edit as the post.
        state.known[ORIGINAL] = {
            ...post(ORIGINAL, BOB, 'Something else entirely.'),
            current: 1,
            versions: [first.versions[0], { opid: 'op-edit', type: 'update', outcome: 'attributed' }],
        };
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByText('What Bob wrote.')).toBeTruthy();
        expect(screen.queryByText('Something else entirely.')).toBeNull();

        // Reading the timeline anew changes nothing: the boost is of that version.
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(vi.mocked(api.revision).mock.calls.length).toBeGreaterThan(1));
        expect(screen.getByText('What Bob wrote.')).toBeTruthy();
        expect(screen.queryByText('Something else entirely.')).toBeNull();
    });

    it('opens the post as it is, and copies its DID', async () => {
        const { api, state } = services({ me: granted, timeline: [boostOf('did:cid:boost', ALICE, ORIGINAL)] });
        const first = post(ORIGINAL, BOB, 'What Bob wrote.');
        has(state, first);
        state.known[ORIGINAL] = { ...post(ORIGINAL, BOB, 'What Bob wrote, corrected.'), current: 1, versions: [first.versions[0], { opid: 'op-edit', type: 'update', outcome: 'attributed' }] };
        const user = userEvent.setup();
        const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
        render(<App api={api} />);

        // A click on the boost opens the post, and the boost offers nothing to copy but the post's link.
        const boost = (await screen.findByText('What Bob wrote.')).closest('article.boost') as HTMLElement;
        expect(within(boost).getAllByRole('button', { name: /Copy/ }).map(each => each.getAttribute('aria-label'))).toStrictEqual(['Copy link']);

        await user.click(await toOpen());
        // The thread is the post's own, as it is: that is what there is to answer.
        expect(await screen.findByLabelText('Reply')).toBeTruthy();
        await choose(user, 'Copy DID');
        expect(write).toHaveBeenCalledWith(ORIGINAL);
        expect(api.thread).toHaveBeenCalledWith(ORIGINAL);
        expect(screen.getByText('What Bob wrote, corrected.')).toBeTruthy();
        expect(screen.queryByText('boosted')).toBeNull();
    });

    it('opens nothing when the post cannot be read as it is, or has just been withdrawn', async () => {
        const { api, state } = services({ me: granted, timeline: [boostOf('did:cid:boost', ALICE, ORIGINAL)] });
        has(state, post(ORIGINAL, BOB, 'What Bob wrote.'));
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('What Bob wrote.');
        vi.mocked(api.publication).mockRejectedValueOnce(new Error('the indexer is away'));
        await user.click((document.querySelector('article.post.opens') as HTMLElement));

        // The version boosted is not opened in its place.
        expect(await screen.findByText(/The post cannot be opened as it is/)).toBeTruthy();
        expect(screen.queryByLabelText('Reply')).toBeNull();
        expect(api.thread).not.toHaveBeenCalled();

        // Withdrawn since the boost was read.
        state.known[ORIGINAL] = { ...state.known[ORIGINAL], state: 'withdrawn' };
        await user.click((document.querySelector('article.post.opens') as HTMLElement));
        expect(await screen.findByText(/The post cannot be opened as it is/)).toBeTruthy();
        expect(api.thread).not.toHaveBeenCalled();

        // And opened once it can be.
        state.known[ORIGINAL] = post(ORIGINAL, BOB, 'What Bob wrote.');
        await user.click((document.querySelector('article.post.opens') as HTMLElement));
        expect(await screen.findByLabelText('Reply')).toBeTruthy();
    });

    it('is undone by the reader who made it, which withdraws the boost and not the post', async () => {
        const { api, state } = services({ me: granted, timeline: [boostOf('did:cid:boost', ALICE, ORIGINAL)] });
        has(state, post(ORIGINAL, BOB, 'What Bob wrote.'));
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('What Bob wrote.');
        expect(screen.queryByRole('button', { name: 'Withdraw' })).toBeNull();
        await user.click(screen.getByRole('button', { name: named('Undo boost') }));

        await waitFor(() => expect(api.withdraw).toHaveBeenCalledWith('did:cid:boost'));
    });

    it('still shows a post its author has since withdrawn, says so, and offers nothing to open', async () => {
        const { api, state } = services({ me: granted, timeline: [boostOf('did:cid:boost', ALICE, ORIGINAL)] });
        const gone = { ...post(ORIGINAL, BOB, 'What Bob wrote.'), state: 'withdrawn' as const };
        has(state, gone);
        render(<App api={api} />);

        expect(await screen.findByText('What Bob wrote.')).toBeTruthy();
        expect(screen.getByText('Its author has since withdrawn this post.')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Open' })).toBeNull();
    });

    it('shows no other version in place of one that is not in the post\'s history', async () => {
        const { api, state } = services({ me: granted, timeline: [boostOf('did:cid:boost', ALICE, ORIGINAL, 'op-displaced')] });
        // The history holds another version where the one boosted was.
        has(state, post(ORIGINAL, BOB, 'What took its place.'));
        render(<App api={api} />);

        expect(await screen.findByText(/The version boosted is no longer in the history of/)).toBeTruthy();
        expect(screen.getByTitle(ORIGINAL)).toBeTruthy();
        expect(screen.queryByText('What took its place.')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Open' })).toBeNull();
    });

    it('says so when the indexer has no such post or cannot be read, and shows it once it can', async () => {
        const { api, state } = services({ me: granted, timeline: [boostOf('did:cid:boost', ALICE, ORIGINAL)] });
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByText(/The post cannot be shown/)).toBeTruthy();
        expect(screen.getByTitle(ORIGINAL)).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Open' })).toBeNull();

        vi.mocked(api.revision).mockRejectedValueOnce(new Error('the indexer is away'));
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(vi.mocked(api.revision).mock.calls.length).toBeGreaterThan(1));
        expect(screen.getByText(/The post cannot be shown/)).toBeTruthy();

        // The indexer has read the post since.
        has(state, post(ORIGINAL, BOB, 'What Bob wrote.'));
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        expect(await screen.findByText('What Bob wrote.')).toBeTruthy();
    });

    it('shows the post a boost of a boost passes on, each at the version the one before names', async () => {
        const { api, state } = services({ me: granted, timeline: [boostOf('did:cid:boost', ALICE, MIDDLE)] });
        const middle = boostOf(MIDDLE, BOB, ORIGINAL);
        has(state, middle);
        has(state, post(ORIGINAL, BOB, 'What Bob wrote.'));
        // The boost in between has since been edited to name another version, which changes nothing here.
        state.known[MIDDLE] = { ...middle, current: 1, memeplex: { ...middle.memeplex!, targetVersion: 'op-later' } };
        const user = userEvent.setup();
        const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
        render(<App api={api} />);

        expect(await screen.findByText('What Bob wrote.')).toBeTruthy();
        expect(vi.mocked(api.revision).mock.calls).toStrictEqual([[MIDDLE, `op-${MIDDLE}`], [ORIGINAL, `op-${ORIGINAL}`]]);
        await user.click(await toOpen());
        await waitFor(() => expect(api.thread).toHaveBeenCalledWith(ORIGINAL));
        await choose(user, 'Copy DID');
        expect(write).toHaveBeenCalledWith(ORIGINAL);
    });

    it('follows boosts of boosts only so far, and never round', async () => {
        const A = 'did:cid:bagaaieraaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
        const B = 'did:cid:bagaaierabbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
        const { api, state } = services({ me: granted, timeline: [boostOf('did:cid:boost', ALICE, A)] });
        has(state, boostOf(A, BOB, B));
        has(state, boostOf(B, BOB, A));
        const view = render(<App api={api} />);

        expect(await screen.findByText(/The post cannot be shown/)).toBeTruthy();
        expect(vi.mocked(api.revision).mock.calls.length).toBe(2);
        view.unmount();

        // A chain longer than is followed.
        const chain = Array.from({ length: 8 }, (_, index) => `did:cid:bagaaierachain${index}`);
        chain.forEach((did, index) => has(state, index === 7 ? post(did, BOB, 'At the end.') : boostOf(did, BOB, chain[index + 1])));
        state.timeline = [boostOf('did:cid:boost', ALICE, chain[0])];
        vi.mocked(api.revision).mockClear();
        render(<App api={api} />);

        expect(await screen.findByText(/The post cannot be shown/)).toBeTruthy();
        expect(screen.queryByText('At the end.')).toBeNull();
        expect(vi.mocked(api.revision).mock.calls.length).toBe(5);
    });

    // A boost of the reader's is in their timeline from when they make it, and
    // out of it from when they undo it, whatever the indexer shows meanwhile.
    describe('of the reader\'s own, at once', () => {
        const KEY = `memepool.responding.${ALICE}`;
        const original = post(ORIGINAL, BOB, 'What Bob wrote.');
        const boostCards = () => [...document.querySelectorAll<HTMLElement>('article.post.boost')];

        // The reader follows Bob, whose post the indexer has. The indexer goes
        // on showing what is withdrawn until the withdrawal is anchored.
        function following(timeline: Publication[] = [original]) {
            localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
            const made = services({ me: granted, timeline });
            has(made.state, original);
            vi.mocked(made.api.withdraw).mockResolvedValue(undefined);

            return made;
        }

        // Boosts Bob's post where it is open, and goes back to the timeline.
        async function boosting(user: ReturnType<typeof userEvent.setup>) {
            await user.click((await screen.findByText('What Bob wrote.')).closest('article')!);
            await user.click(await screen.findByRole('button', { name: 'Boost' }));
            await user.click(await screen.findByRole('button', { name: 'Boost' }));
            await waitFor(() => expect((screen.getByRole('button', { name: named('Undo boost') }) as HTMLButtonElement).disabled).toBe(false));
            await user.click(screen.getByRole('button', { name: 'Back' }));
            await screen.findByRole('heading', { name: /Timeline/ });
        }

        it('is in the reader\'s timeline when it is made, at its top, with the post inside it and nothing said of it but a tooltip, after a reload too', async () => {
            const { api } = following();
            const view = render(<App api={api} />);
            const user = userEvent.setup();

            await boosting(user);
            const card = await waitFor(() => {
                expect(boostCards()).toHaveLength(1);

                return boostCards()[0];
            });

            expect(within(card).getByText('boosted')).toBeTruthy();
            expect(card.querySelector('.boosted')!.getAttribute('title')).toBe('Waiting to be anchored');
            expect(await within(card).findByText('What Bob wrote.')).toBeTruthy();
            // Above what the indexer lists.
            expect(document.querySelectorAll('article.post')[0]).toBe(card);
            expect(card.querySelector('.badge')).toBeNull();
            expect(pageText()).not.toMatch(/waiting to be anchored/i);
            view.unmount();

            render(<App api={api} />);
            const again = await waitFor(() => {
                expect(boostCards()).toHaveLength(1);

                return boostCards()[0];
            });
            expect(again.querySelector('.boosted')!.getAttribute('title')).toBe('Waiting to be anchored');
            expect(await within(again).findByText('What Bob wrote.')).toBeTruthy();
        });

        it('is in the reader\'s timeline at its top as their post, with what it quotes, when it has a comment', async () => {
            const { api, state } = following();
            render(<App api={api} />);
            const user = userEvent.setup();

            await user.click((await screen.findByText('What Bob wrote.')).closest('article')!);
            await user.click(await screen.findByRole('button', { name: 'Boost' }));
            await user.type(screen.getByLabelText('Add a comment (optional)'), 'Worth reading.');
            await user.click(screen.getByRole('button', { name: 'Boost' }));
            await waitFor(() => expect(state.published).toHaveLength(1));
            await user.click(screen.getByRole('button', { name: 'Back' }));
            await screen.findByRole('heading', { name: /Timeline/ });

            const top = document.querySelectorAll('article.post')[0] as HTMLElement;

            expect(within(top).getByText('Worth reading.')).toBeTruthy();
            expect(await within(top).findByText('What Bob wrote.')).toBeTruthy();
            expect(top.classList.contains('boost')).toBe(false);
            expect(top.querySelector('time')!.getAttribute('title')).toMatch(/^Waiting to be anchored/);
            expect(boostCards()).toHaveLength(0);
            expect(screen.queryByRole('button', { name: named('Undo boost') })).toBeNull();
        });

        it('is among the reader\'s own posts where they go to themselves, and in no other list', async () => {
            const { api } = following();
            render(<App api={api} />);
            const user = userEvent.setup();

            await boosting(user);
            await user.click(within(document.querySelector('header.top') as HTMLElement).getByRole('button', { name: /did:cid/ }));
            await screen.findByRole('tab', { name: 'Posts', selected: true });
            await waitFor(() => expect(boostCards()).toHaveLength(1));
            expect(boostCards()[0].querySelector('.boosted')!.getAttribute('title')).toBe('Waiting to be anchored');

            for (const tab of ['Articles', 'Papers', 'Replies']) {
                await user.click(screen.getByRole('tab', { name: tab }));
                await screen.findByRole('tab', { name: tab, selected: true });
                await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
                expect([tab, boostCards()]).toStrictEqual([tab, []]);
            }
        });

        it('gives its place to the boost the indexer shows once it is anchored, and is not shown twice', async () => {
            const { api, state } = following();
            render(<App api={api} />);
            const user = userEvent.setup();

            await boosting(user);
            await waitFor(() => expect(boostCards()).toHaveLength(1));

            state.timeline = [{ ...boostOf('did:cid:new1', ALICE, ORIGINAL), versions: [{ opid: 'op-new1', type: 'create', outcome: 'attributed', position: { block: 2, time: '2026-11-22T12:00:00Z' } }] }, original];
            await user.click(screen.getByRole('button', { name: 'Refresh' }));
            await waitFor(() => expect(boostCards()[0]?.querySelector('.boosted')!.getAttribute('title')).toBeNull());
            expect(boostCards()).toHaveLength(1);
            await waitFor(() => expect(JSON.parse(localStorage.getItem(KEY)!)).toStrictEqual([]));
        });

        it('comes off the timeline, and the reader is told, when the service says it will never be published', async () => {
            const { api, state } = following();
            render(<App api={api} />);
            const user = userEvent.setup();

            await boosting(user);
            await waitFor(() => expect(boostCards()).toHaveLength(1));

            state.states['did:cid:new1'] = { state: 'none' };
            await user.click(screen.getByRole('button', { name: 'Refresh' }));
            expect((await screen.findByRole('alert')).textContent).toContain('Your boost was not published');
            expect(boostCards()).toStrictEqual([]);
            expect(JSON.parse(localStorage.getItem(KEY)!)).toStrictEqual([]);
        });

        it('leaves the timeline when it is undone from its card while it waits, and stays out of it after a reload', async () => {
            const { api } = following();
            const view = render(<App api={api} />);
            const user = userEvent.setup();

            await boosting(user);
            const card = await waitFor(() => {
                expect(boostCards()).toHaveLength(1);

                return boostCards()[0];
            });
            // The tooltip says the boost waits, as it does wherever the reader's own response is shown.
            await waitFor(() => expect(within(card).getByRole('button', { name: named('Undo boost') }).title).toBe('Undo boost. Waiting to be anchored'));
            await user.click(within(card).getByRole('button', { name: named('Undo boost') }));

            expect(boostCards()).toStrictEqual([]);
            await waitFor(() => expect(api.withdraw).toHaveBeenCalledWith('did:cid:new1'));
            expect(api.withdraw).toHaveBeenCalledTimes(1);
            view.unmount();

            render(<App api={api} />);
            await screen.findByText('What Bob wrote.');
            expect(boostCards()).toStrictEqual([]);
            // Under the post, it is no longer the reader's to undo.
            await user.click(screen.getByText('What Bob wrote.').closest('article')!);
            expect(await screen.findByRole('button', { name: 'Boost' })).toBeTruthy();
        });

        it('leaves the timeline when an anchored one is undone from its card, though the indexer still shows it, after a reload too', async () => {
            const anchored = boostOf('did:cid:boost', ALICE, ORIGINAL);
            const { api } = following([anchored, original]);
            const view = render(<App api={api} />);
            const user = userEvent.setup();

            await waitFor(() => expect(boostCards()).toHaveLength(1));
            await user.click(await waitFor(() => within(boostCards()[0]).getByRole('button', { name: named('Undo boost') })));

            expect(boostCards()).toStrictEqual([]);
            await waitFor(() => expect(api.withdraw).toHaveBeenCalledWith('did:cid:boost'));
            expect(JSON.parse(localStorage.getItem(KEY)!)).toStrictEqual([{ target: ORIGINAL, did: 'did:cid:boost', withdrawn: true, what: 'Your boost' }]);
            view.unmount();

            render(<App api={api} />);
            await screen.findByText('What Bob wrote.');
            expect(boostCards()).toStrictEqual([]);
        });

        it('leaves the reader\'s own posts when it is undone there, after a reload too', async () => {
            const { api } = following([boostOf('did:cid:boost', ALICE, ORIGINAL), original]);
            const view = render(<App api={api} />);
            const user = userEvent.setup();
            const toMyself = async () => {
                await user.click(within(document.querySelector('header.top') as HTMLElement).getByRole('button', { name: /did:cid/ }));
                await screen.findByRole('tab', { name: 'Posts', selected: true });
            };

            await waitFor(() => expect(boostCards()).toHaveLength(1));
            await toMyself();
            await waitFor(() => expect(boostCards()).toHaveLength(1));
            await user.click(await waitFor(() => within(boostCards()[0]).getByRole('button', { name: named('Undo boost') })));
            expect(boostCards()).toStrictEqual([]);
            await waitFor(() => expect(api.withdraw).toHaveBeenCalledWith('did:cid:boost'));
            view.unmount();
            window.history.replaceState(null, '', '/');

            render(<App api={api} />);
            await screen.findByText('What Bob wrote.');
            await toMyself();
            expect(await screen.findByText('Nothing here yet.')).toBeTruthy();
            expect(boostCards()).toStrictEqual([]);
        });

        it('shows the list the reader went to, when an undoing made before they went completes', async () => {
            const { api } = following([boostOf('did:cid:boost', ALICE, ORIGINAL), post('did:cid:m', ALICE, 'From Alice.'), original]);
            let release!: () => void;
            vi.mocked(api.withdraw).mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(); }));
            render(<App api={api} />);
            const user = userEvent.setup();

            await waitFor(() => expect(boostCards()).toHaveLength(1));
            await user.click(await waitFor(() => within(boostCards()[0]).getByRole('button', { name: named('Undo boost') })));
            await user.click(within(screen.getByText('What Bob wrote.').closest('article')!).getByRole('button', { name: /did:cid/ }));
            await screen.findByRole('tab', { name: 'Posts', selected: true });
            await waitFor(() => expect(screen.queryByText('From Alice.')).toBeNull());
            const asked = vi.mocked(api.timeline).mock.calls.length;

            await act(async () => release());
            await waitFor(() => expect(vi.mocked(api.timeline).mock.calls.length).toBeGreaterThan(asked));
            expect(vi.mocked(api.timeline).mock.lastCall![0]).toStrictEqual([BOB]);
            await screen.findByText('What Bob wrote.');
            expect(screen.queryByText('From Alice.')).toBeNull();
        });

        it('is put away once undone from its card when the indexer shows it withdrawn, though its post is not opened', async () => {
            const anchored = boostOf('did:cid:boost', ALICE, ORIGINAL);
            const { api, state } = following([anchored, original]);
            render(<App api={api} />);
            const user = userEvent.setup();

            await waitFor(() => expect(boostCards()).toHaveLength(1));
            await user.click(await waitFor(() => within(boostCards()[0]).getByRole('button', { name: named('Undo boost') })));
            await waitFor(() => expect(JSON.parse(localStorage.getItem(KEY)!)).toHaveLength(1));

            state.known['did:cid:boost'] = { ...anchored, state: 'withdrawn' };
            state.timeline = [original];
            await user.click(screen.getByRole('button', { name: 'Refresh' }));
            await waitFor(() => expect(JSON.parse(localStorage.getItem(KEY)!)).toStrictEqual([]));
            expect(boostCards()).toStrictEqual([]);
        });

        it('stays out of a list read before the indexer showed it withdrawn, after its entry is put away', async () => {
            const anchored = boostOf('did:cid:boost', ALICE, ORIGINAL);
            const { api, state } = following([anchored, original]);
            localStorage.setItem(KEY, JSON.stringify([{ target: ORIGINAL, did: 'did:cid:boost', withdrawn: true, what: 'Your boost' }]));
            state.known['did:cid:boost'] = { ...anchored, state: 'withdrawn' };
            render(<App api={api} />);

            await screen.findByText('What Bob wrote.');
            await waitFor(() => expect(JSON.parse(localStorage.getItem(KEY)!)).toStrictEqual([]));
            await act(async () => undefined);
            expect(boostCards()).toStrictEqual([]);
        });

        it('is shown again, and the reader told, when its withdrawal from its card is anchored and not attributed', async () => {
            const anchored = boostOf('did:cid:boost', ALICE, ORIGINAL);
            const { api, state } = following([anchored, original]);
            render(<App api={api} />);
            const user = userEvent.setup();

            await waitFor(() => expect(boostCards()).toHaveLength(1));
            await user.click(await waitFor(() => within(boostCards()[0]).getByRole('button', { name: named('Undo boost') })));
            await waitFor(() => expect(JSON.parse(localStorage.getItem(KEY)!)).toHaveLength(1));

            state.known['did:cid:boost'] = { ...anchored, versions: [...anchored.versions, { opid: 'op-delete', type: 'delete', outcome: 'unattributed' }] };
            await user.click(screen.getByRole('button', { name: 'Refresh' }));
            expect((await screen.findByRole('alert')).textContent).toContain('Your boost was not taken back');
            await waitFor(() => expect(boostCards()).toHaveLength(1));
            expect(JSON.parse(localStorage.getItem(KEY)!)).toStrictEqual([]);
        });

        it('leaves the timeline when it is undone under the post, anchored or waiting, after a reload too', async () => {
            const anchored = boostOf('did:cid:boost', ALICE, ORIGINAL);
            const { api, state } = following([anchored, original]);
            state.responses = { boosts: [anchored], tags: [] };
            const view = render(<App api={api} />);
            const user = userEvent.setup();

            await waitFor(() => expect(boostCards()).toHaveLength(1));
            await user.click(screen.getByText('What Bob wrote.', { selector: 'article.post:not(.boost) *' }).closest('article')!);
            await user.click(await screen.findByRole('button', { name: named('Undo boost') }));
            await waitFor(() => expect(api.withdraw).toHaveBeenCalledWith('did:cid:boost'));
            await user.click(await screen.findByRole('button', { name: 'Boost' }));
            await user.click(await screen.findByRole('button', { name: 'Boost' }));
            await user.click(await screen.findByRole('button', { name: named('Undo boost') }));
            await waitFor(() => expect(api.withdraw).toHaveBeenCalledWith('did:cid:new1'));
            await user.click(screen.getByRole('button', { name: 'Back' }));

            await screen.findByRole('heading', { name: /Timeline/ });
            await screen.findByText('What Bob wrote.');
            expect(boostCards()).toStrictEqual([]);
            view.unmount();

            render(<App api={api} />);
            await screen.findByText('What Bob wrote.');
            expect(boostCards()).toStrictEqual([]);
        });
    });
});

// What the reader withdraws is gone from what they see from when they withdraw
// it, though the indexer shows it until the withdrawal is anchored.
describe('what the reader withdrew', () => {
    const MINE = 'did:cid:bagaaieraminemineminemineminemineminemineminemineminemine';
    const mine = under({ ...post(MINE, ALICE, 'Mine.'), versions: [{ opid: 'bafymine', type: 'create', outcome: 'attributed', position: { block: 1, time: '2026-11-21T12:00:00Z' } }] }, 'did:cid:grant');
    const ownCard = (text: string) => screen.getAllByText(text).find(each => !each.closest('.quoted, .boost'))!.closest('article')!;

    it('is shown as withdrawn in the thread it answers, and is out of the reader\'s replies, at once', async () => {
        const root = post('did:cid:1', BOB, 'A post.');
        const reply = under({ ...post('did:cid:r1', ALICE, 'My reply.'), memeplex: { kind: 'reply', author: ALICE, text: 'My reply.', target: 'did:cid:1', targetVersion: 'op-did:cid:1' } }, 'did:cid:grant');
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [root, reply] });
        vi.mocked(api.thread).mockImplementation(async did => (did === 'did:cid:1' ? [{ publication: reply, depth: 1 }] : []));
        vi.mocked(api.withdraw).mockResolvedValue(undefined);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.click((await screen.findByText('My reply.')).closest('article')!);
        await screen.findByRole('button', { name: 'Back' });
        await choose(user, 'Withdraw');
        await waitFor(() => expect(api.withdraw).toHaveBeenCalledWith('did:cid:r1'));

        await user.click(await toOpen());
        expect(await screen.findByText('Withdrawn')).toBeTruthy();
        expect(screen.queryByText('My reply.')).toBeNull();

        await user.click(within(document.querySelector('header.top') as HTMLElement).getByRole('button', { name: /did:cid/ }));
        await user.click(await screen.findByRole('tab', { name: 'Replies' }));
        expect(await screen.findByText('Nothing here yet.')).toBeTruthy();
    });

    it('is said to be withdrawn, at once, where another\'s post embeds it and where a boost passes it on', async () => {
        const embedding = post('did:cid:2', BOB, `On this:\n\n![a post](${MINE}?versionId=bafymine)`);
        const boost = { ...post('did:cid:3', BOB, ''), memeplex: { kind: 'post', author: BOB, target: MINE, targetVersion: 'bafymine' } };
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [mine, embedding, boost] });
        state.known[MINE] = mine;
        state.revisions[`${MINE} bafymine`] = mine;
        vi.mocked(api.withdraw).mockResolvedValue(undefined);
        render(<App api={api} />);
        const user = userEvent.setup();

        await waitFor(() => expect(screen.getAllByText('Mine.')).toHaveLength(3));
        await user.click(ownCard('Mine.'));
        await choose(user, 'Withdraw');
        await screen.findByRole('heading', { name: /Timeline/ });

        expect(await screen.findByText('Its author has since withdrawn this.')).toBeTruthy();
        expect(screen.getByText('Its author has since withdrawn this post.')).toBeTruthy();
        expect(screen.getAllByText('Mine.')).toHaveLength(2);
    });

    // What the reader withdrew is kept in this browser until the indexer shows it withdrawn.
    describe('across a reload', () => {
        const KEY = `memepool.withdrawn.${ALICE}`;
        const bobs = post('did:cid:2', BOB, 'Bob\'s.');

        // The reader follows Bob. The indexer shows the reader's post until its withdrawal is anchored.
        function withdrawing() {
            localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
            const made = services({ me: granted, timeline: [mine, bobs] });
            made.state.known[MINE] = mine;
            vi.mocked(made.api.withdraw).mockResolvedValue(undefined);

            return made;
        }
        async function withdraw(user: ReturnType<typeof userEvent.setup>) {
            await user.click((await screen.findByText('Mine.')).closest('article')!);
            await choose(user, 'Withdraw');
            await screen.findByRole('heading', { name: /Timeline/ });
            await screen.findByText('Bob\'s.');
        }
        const toMyself = async (user: ReturnType<typeof userEvent.setup>) => {
            await user.click(within(document.querySelector('header.top') as HTMLElement).getByRole('button', { name: /did:cid/ }));
            await screen.findByRole('tab', { name: 'Posts', selected: true });
        };

        it('keeps a withdrawn post out of the timeline and the reader\'s Posts, while the indexer still shows it published', async () => {
            const { api } = withdrawing();
            const view = render(<App api={api} />);
            const user = userEvent.setup();

            await withdraw(user);
            expect(screen.queryByText('Mine.')).toBeNull();
            await toMyself(user);
            expect(await screen.findByText('Nothing here yet.')).toBeTruthy();
            view.unmount();
            window.history.replaceState(null, '', '/');

            render(<App api={api} />);
            await screen.findByText('Bob\'s.');
            expect(screen.queryByText('Mine.')).toBeNull();
            await toMyself(user);
            expect(await screen.findByText('Nothing here yet.')).toBeTruthy();
        });

        it('keeps a withdrawn reply shown as withdrawn in its thread, and out of the reader\'s Replies', async () => {
            const root = post('did:cid:1', BOB, 'A post.');
            const reply = under({ ...post('did:cid:r1', ALICE, 'My reply.'), memeplex: { kind: 'reply', author: ALICE, text: 'My reply.', target: 'did:cid:1', targetVersion: 'op-did:cid:1' } }, 'did:cid:grant');
            localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
            const { api } = services({ me: granted, timeline: [root, reply] });
            vi.mocked(api.thread).mockImplementation(async did => (did === 'did:cid:1' ? [{ publication: reply, depth: 1 }] : []));
            vi.mocked(api.withdraw).mockResolvedValue(undefined);
            const view = render(<App api={api} />);
            const user = userEvent.setup();

            await user.click(await toOpen());
            await user.click((await screen.findByText('My reply.')).closest('article')!);
            await screen.findByRole('button', { name: 'Back' });
            await choose(user, 'Withdraw');
            await waitFor(() => expect(api.withdraw).toHaveBeenCalledWith('did:cid:r1'));
            await screen.findByRole('heading', { name: /Timeline/ });
            view.unmount();
            window.history.replaceState(null, '', '/');

            render(<App api={api} />);
            await user.click(await toOpen());
            expect(await screen.findByText('Withdrawn')).toBeTruthy();
            expect(screen.queryByText('My reply.')).toBeNull();
            await user.click(screen.getByRole('button', { name: 'Back' }));
            await toMyself(user);
            await user.click(screen.getByRole('tab', { name: 'Replies' }));
            expect(await screen.findByText('Nothing here yet.')).toBeTruthy();
        });

        it('is put away once the indexer shows it withdrawn', async () => {
            const { api, state } = withdrawing();
            render(<App api={api} />);
            const user = userEvent.setup();

            await withdraw(user);
            await waitFor(() => expect(JSON.parse(localStorage.getItem(KEY)!)).toStrictEqual([MINE]));

            state.known[MINE] = { ...mine, state: 'withdrawn' };
            state.timeline = [bobs];
            await user.click(screen.getByRole('button', { name: 'Refresh' }));
            await waitFor(() => expect(JSON.parse(localStorage.getItem(KEY)!)).toStrictEqual([]));
            expect(screen.queryByText('Mine.')).toBeNull();
            expect(screen.queryByRole('alert')).toBeNull();
        });

        it('shows the post again, and says it was not withdrawn, when its withdrawal is anchored and not attributed', async () => {
            const { api, state } = withdrawing();
            render(<App api={api} />);
            const user = userEvent.setup();

            await withdraw(user);
            state.known[MINE] = { ...mine, versions: [...mine.versions, { opid: 'op-delete', type: 'delete', outcome: 'unattributed' }] };
            await user.click(screen.getByRole('button', { name: 'Refresh' }));

            expect((await screen.findByRole('alert')).textContent).toContain('Your post was not withdrawn');
            expect(await screen.findByText('Mine.')).toBeTruthy();
            expect(JSON.parse(localStorage.getItem(KEY)!)).toStrictEqual([]);
        });

        // A post that is withdrawn is shown as the indexer will show it, with nothing to answer or change.
        const respondsNot = () => {
            expect(screen.queryByRole('button', { name: 'Boost' })).toBeNull();
            expect(screen.queryByRole('button', { name: named('Like') })).toBeNull();
            expect(screen.queryByLabelText('Reply')).toBeNull();
            expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
        };

        it('shows a withdrawn post opened by its address as withdrawn, though the indexer still shows it published', async () => {
            const { api } = withdrawing();
            localStorage.setItem(KEY, JSON.stringify([MINE]));
            window.history.replaceState(null, '', pathOf({ publication: MINE }));
            render(<App api={api} />);

            expect(await screen.findByText('Withdrawn')).toBeTruthy();
            await waitFor(() => expect(api.thread).toHaveBeenCalledWith(MINE));
            expect(screen.queryByText('Mine.')).toBeNull();
            respondsNot();
        });

        it('shows the post that is open as withdrawn when another page of the reader withdraws it', async () => {
            const { api } = withdrawing();
            render(<App api={api} />);
            const user = userEvent.setup();

            await user.click((await screen.findByText('Mine.')).closest('article')!);
            expect(await screen.findByRole('button', { name: 'Boost' })).toBeTruthy();
            localStorage.setItem(KEY, JSON.stringify([MINE]));
            fireEvent(window, new StorageEvent('storage', { key: KEY, newValue: JSON.stringify([MINE]) }));

            expect(await screen.findByText('Withdrawn')).toBeTruthy();
            expect(screen.queryByText('Mine.')).toBeNull();
            respondsNot();
        });

        it('shows an earlier version of a withdrawn post as withdrawn', async () => {
            const time = (day: number) => ({ block: day, time: `2026-11-2${day}T12:00:00Z` });
            const twice: Publication = {
                ...mine, current: 1,
                versions: [{ opid: 'v1', type: 'create', outcome: 'attributed', position: time(1) }, { opid: 'v2', type: 'update', outcome: 'attributed', position: time(2) }],
                memeplex: { ...mine.memeplex!, text: 'Mine, edited.' },
            };
            const { api, state } = withdrawing();
            state.known[MINE] = twice;
            state.revisions[`${MINE} v1`] = { ...twice, current: 0, memeplex: { ...mine.memeplex!, text: 'Mine, first.' } };
            localStorage.setItem(KEY, JSON.stringify([MINE]));
            window.history.replaceState(null, '', pathOf({ publication: MINE }));
            render(<App api={api} />);
            const user = userEvent.setup();

            await user.selectOptions(await screen.findByLabelText('Version'), 'v1');
            await waitFor(() => expect(api.revision).toHaveBeenCalledWith(MINE, 'v1'));
            await waitFor(() => expect([...document.querySelectorAll('article')].filter(each => !each.closest('[hidden]')).map(each => each.textContent)).toContain('Withdrawn'));
            expect(screen.queryByText('Mine, first.')).toBeNull();
            expect(screen.queryByText('Mine, edited.')).toBeNull();
            respondsNot();
        });

        it('follows what another page of the reader withdraws', async () => {
            const { api } = withdrawing();
            render(<App api={api} />);
            const another = (dids: string[]) => {
                localStorage.setItem(KEY, JSON.stringify(dids));
                fireEvent(window, new StorageEvent('storage', { key: KEY, newValue: JSON.stringify(dids) }));
            };

            await screen.findByText('Mine.');
            another([MINE]);
            await waitFor(() => expect(screen.queryByText('Mine.')).toBeNull());
        });

        it('keeps out of the page what another page of the reader put away once the indexer showed it withdrawn', async () => {
            const { api, state } = withdrawing();
            render(<App api={api} />);
            const user = userEvent.setup();
            const another = (dids: string[]) => {
                localStorage.setItem(KEY, JSON.stringify(dids));
                fireEvent(window, new StorageEvent('storage', { key: KEY, newValue: JSON.stringify(dids) }));
            };

            await screen.findByText('Mine.');
            another([MINE]);
            await waitFor(() => expect(screen.queryByText('Mine.')).toBeNull());
            // The indexer shows it withdrawn, and the other page puts it away; the list read here still has it.
            state.known[MINE] = { ...mine, state: 'withdrawn' };
            another([]);
            await act(async () => undefined);
            expect(screen.queryByText('Mine.')).toBeNull();
            await user.click(screen.getByRole('button', { name: 'Refresh' }));
            await waitFor(() => expect(vi.mocked(api.timeline).mock.calls.length).toBeGreaterThan(1));
            await screen.findByText('Bob\'s.');
            expect(screen.queryByText('Mine.')).toBeNull();
        });

        // The indexer catches up between the read of the list and the read of the publication.
        it('keeps a withdrawn post out of a list read before the indexer showed it withdrawn, after the entry is put away', async () => {
            const { api, state } = withdrawing();
            localStorage.setItem(KEY, JSON.stringify([MINE]));
            state.known[MINE] = { ...mine, state: 'withdrawn' };
            render(<App api={api} />);
            const user = userEvent.setup();

            await screen.findByText('Bob\'s.');
            await waitFor(() => expect(JSON.parse(localStorage.getItem(KEY)!)).toStrictEqual([]));
            await act(async () => undefined);
            expect(screen.queryByText('Mine.')).toBeNull();

            await user.click(screen.getByRole('button', { name: 'Refresh' }));
            await waitFor(() => expect(vi.mocked(api.timeline).mock.calls.length).toBeGreaterThan(1));
            await screen.findByText('Bob\'s.');
            expect(screen.queryByText('Mine.')).toBeNull();
        });

        it('keeps a card that embeds a withdrawn post saying so, though its copy was read as published, after the entry is put away', async () => {
            const embedding = post('did:cid:2', BOB, `On this:\n\n![a post](${MINE}?versionId=bafymine)`);
            localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
            const { api, state } = services({ me: granted, timeline: [embedding] });
            state.revisions[`${MINE} bafymine`] = mine;
            state.known[MINE] = { ...mine, state: 'withdrawn' };
            localStorage.setItem(KEY, JSON.stringify([MINE]));
            render(<App api={api} />);

            expect(await screen.findByText('Its author has since withdrawn this.')).toBeTruthy();
            await waitFor(() => expect(JSON.parse(localStorage.getItem(KEY)!)).toStrictEqual([]));
            await act(async () => undefined);
            expect(screen.getByText('Its author has since withdrawn this.')).toBeTruthy();
        });
    });
});

describe('adding an image to what is written', () => {
    it('shows the reader its button, and not the browser\'s own file chooser', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);

        await screen.findByLabelText('Post');
        expect(chooser('Post').hidden).toBe(true);
        expect(screen.getByRole('button', { name: 'Add image' })).toBeTruthy();
        // The pages style every input, which is a rule the browser's own for what is hidden gives way to.
        const styles = readFileSync(join(process.cwd(), 'src', 'styles.css'), 'utf8');
        expect(styles).toMatch(/\[hidden\]\s*\{\s*display:\s*none\s*!important/);
    });

    const EMBED = '![a chart](v:bagaaieraimagestoredversion)';
    const file = (name: string, type: string, bytes = 100) => new File([new Uint8Array(bytes)], name, { type });
    const chooser = (label: string) => screen.getByLabelText('An image to add to ' + label) as HTMLInputElement;

    it('has the service store it, and puts its embed where the reader was writing', async () => {
        const { api, state } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();
        const area = await screen.findByLabelText('Post') as HTMLTextAreaElement;

        await user.type(area, 'Before. After.');
        area.setSelectionRange(7, 7);
        await user.upload(chooser('Post'), file('a chart.png', 'image/png'));

        await waitFor(() => expect(area.value).toBe('Before.\n\n' + EMBED + '\n\n After.'));
        expect(vi.mocked(api.upload).mock.calls[0][0]).toBeInstanceOf(File);

        // It is published as the reader left it, embed and all.
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        await waitFor(() => expect(state.published).toStrictEqual([{ kind: 'post', text: 'Before.\n\n' + EMBED + '\n\n After.' }]));
    });

    it('shows the image in the preview, from the service at the DID the node gives for the version', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();
        const area = await screen.findByLabelText('Post') as HTMLTextAreaElement;

        await user.upload(chooser('Post'), file('a chart.png', 'image/png'));
        await waitFor(() => expect(area.value).toBe(EMBED));
        await user.click(screen.getAllByRole('tab', { name: 'Preview' })[0]);
        const preview = screen.getByRole('tabpanel', { name: 'Post preview' });

        await waitFor(() => expect(preview.querySelector('.embed img')).not.toBeNull());
        expect(preview.querySelector('.embed img')!.getAttribute('src')).toBe(`/memepool/api/v1/images/${encodeURIComponent('did:cid:bagaaieraimage')}?versionId=bagaaieraimagestoredversion`);
        expect(api.owner).toHaveBeenCalledWith('bagaaieraimagestoredversion');
    });

    it('puts an image into an empty text alone, and names it by its file with nothing that would end the embed', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();
        const area = await screen.findByLabelText('Post') as HTMLTextAreaElement;

        await user.upload(chooser('Post'), file('a [odd] name.final.jpg', 'image/jpeg'));
        await waitFor(() => expect(area.value).toBe('![a  odd  name.final](v:bagaaieraimagestoredversion)'));
    });

    it('sends nothing that is not an image text may embed, and says why', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup({ applyAccept: false });

        await screen.findByLabelText('Post');
        await user.upload(chooser('Post'), file('drawing.svg', 'image/svg+xml'));
        expect((await screen.findByRole('alert')).textContent).toMatch(/PNG, JPEG, WebP or GIF/);

        await user.upload(chooser('Post'), file('huge.png', 'image/png', 10_000_001));
        await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/10 MB at most/));
        expect(api.upload).not.toHaveBeenCalled();
    });

    it('takes an image pasted into the text box, and puts its embed where the reader was writing', async () => {
        const { api, state } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();
        const area = await screen.findByLabelText('Post') as HTMLTextAreaElement;

        await user.type(area, 'Before. After.');
        area.setSelectionRange(7, 7);
        fireEvent.paste(area, { clipboardData: { items: [{ kind: 'file', getAsFile: () => file('image.png', 'image/png') }] } });

        await waitFor(() => expect(area.value).toBe('Before.\n\n![image](v:bagaaieraimagestoredversion)\n\n After.'));
        expect(vi.mocked(api.upload).mock.calls[0][0]).toBeInstanceOf(File);

        // Nothing of the paste reaches the text box as its own content.
        expect(area.value).not.toContain('[object');

        // It is published as the reader left it.
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        await waitFor(() => expect(state.published).toStrictEqual([{ kind: 'post', text: 'Before.\n\n![image](v:bagaaieraimagestoredversion)\n\n After.' }]));
    });

    // A spreadsheet or a document copies a picture of the selection beside its words.
    it('pastes what was copied as text as text, though a picture of it is on the clipboard as well', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);
        const area = await screen.findByLabelText('Post') as HTMLTextAreaElement;
        const picture = { kind: 'file', type: 'image/png', getAsFile: () => file('image.png', 'image/png') };
        const words = { kind: 'string', type: 'text/plain' };
        const markup = { kind: 'string', type: 'text/html' };

        for (const items of [[words, markup, picture], [picture, words], [markup, picture, words]]) {
            // The paste is left to the browser, which puts the words in.
            expect(fireEvent.paste(area, { clipboardData: { items } })).toBe(true);
        }
        expect(api.upload).not.toHaveBeenCalled();

        // An image copied from a page has its markup beside it and no words, and is taken.
        expect(fireEvent.paste(area, { clipboardData: { items: [markup, picture] } })).toBe(false);
        await waitFor(() => expect(api.upload).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(area.value).toContain('![image](v:bagaaieraimagestoredversion)'));
    });

    it('leaves text pasted into the text box alone, and stores no image for what is no file', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();
        const area = await screen.findByLabelText('Post') as HTMLTextAreaElement;

        await user.click(area);
        await user.paste('Just words.');

        expect(area.value).toBe('Just words.');
        expect(api.upload).not.toHaveBeenCalled();
    });

    it('says when the service did not store it, and leaves what was written', async () => {
        const { api } = services({ me: granted });
        vi.mocked(api.upload).mockRejectedValue(new ApiError(429, 'too many images; try again within the hour'));
        render(<App api={api} />);
        const user = userEvent.setup();
        const area = await screen.findByLabelText('Post') as HTMLTextAreaElement;

        await user.type(area, 'Kept.');
        await user.upload(chooser('Post'), file('a chart.png', 'image/png'));

        expect((await screen.findByRole('alert')).textContent).toMatch(/was not stored: too many images/);
        expect(area.value).toBe('Kept.');
        expect((screen.getByRole('button', { name: 'Add image' }) as HTMLButtonElement).disabled).toBe(false);
    });

    it('holds back what is written until the image is in it, and takes no image for a text that was put away', async () => {
        const { api, state } = services({ me: granted });
        // Each image being stored, for the test to say when it has been.
        const storing: ((image: { did: string; versionId: string }) => void)[] = [];
        const stored = () => storing.shift()?.({ did: 'did:cid:bagaaieraimage', versionId: 'bagaaieraimagestoredversion' });
        vi.mocked(api.upload).mockImplementation(() => new Promise(resolve => { storing.push(resolve); }));
        render(<App api={api} />);
        const user = userEvent.setup();
        const area = await screen.findByLabelText('Post') as HTMLTextAreaElement;

        await user.type(area, 'See this.');
        await user.upload(chooser('Post'), file('a chart.png', 'image/png'));

        // While it is being stored the post is not whole, and is not to be published.
        expect(await screen.findByRole('button', { name: 'Storing the image…' })).toBeTruthy();
        expect((screen.getByRole('button', { name: 'Publish' }) as HTMLButtonElement).disabled).toBe(true);
        // Nor is it put away, which the image would then be put back into.
        expect((screen.getByRole('button', { name: 'Discard draft' }) as HTMLButtonElement).disabled).toBe(true);
        expect(state.published).toStrictEqual([]);

        stored();
        await waitFor(() => expect(area.value).toBe('See this.\n\n' + EMBED));
        await waitFor(() => expect((screen.getByRole('button', { name: 'Publish' }) as HTMLButtonElement).disabled).toBe(false));

        // An article that is cancelled while its image is stored takes none.
        await user.click(screen.getByRole('button', { name: 'Write an article' }));
        await user.type(screen.getByLabelText('Title'), 'A title');
        await user.type(screen.getByLabelText('Article'), 'A body.');
        await user.upload(chooser('Article'), file('a chart.png', 'image/png'));
        await screen.findByRole('button', { name: 'Storing the image…' });
        expect((screen.getByRole('button', { name: 'Publish article' }) as HTMLButtonElement).disabled).toBe(true);
        await user.click(screen.getByRole('button', { name: 'Cancel' }));
        stored();

        // The article is gone, and its image is put into nothing that is
        // there: the post is its draft, with the image added to it before.
        const post = await screen.findByLabelText('Post') as HTMLTextAreaElement;
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(post.value).toBe('See this.\n\n' + EMBED);
        expect(screen.queryByRole('alert')).toBeNull();
        expect(state.published).toStrictEqual([]);
    });

    it('puts the embed where the reader is writing once the image is stored, though they wrote more meanwhile', async () => {
        const { api } = services({ me: granted });
        const storing: ((image: { did: string; versionId: string }) => void)[] = [];
        vi.mocked(api.upload).mockImplementation(() => new Promise(resolve => { storing.push(resolve); }));
        render(<App api={api} />);
        const user = userEvent.setup();
        const area = await screen.findByLabelText('Post') as HTMLTextAreaElement;

        await user.type(area, 'Before. After.');
        area.setSelectionRange(7, 7);
        await user.upload(chooser('Post'), file('a chart.png', 'image/png'));
        await screen.findByRole('button', { name: 'Storing the image…' });

        // The reader goes to the start and writes more while the image is stored.
        await user.type(area, 'New ', { initialSelectionStart: 0, initialSelectionEnd: 0 });
        expect(area.value).toBe('New Before. After.');
        area.setSelectionRange(11, 11);
        storing.shift()?.({ did: 'did:cid:bagaaieraimage', versionId: 'bagaaieraimagestoredversion' });

        // No word is split: the embed is where the reader left off.
        await waitFor(() => expect(area.value).toBe('New Before.\n\n' + EMBED + '\n\n After.'));
    });

    it('keeps the reader\'s place while the preview is shown, for the image and for the reader', async () => {
        const { api } = services({ me: granted });
        const storing: ((image: { did: string; versionId: string }) => void)[] = [];
        vi.mocked(api.upload).mockImplementation(() => new Promise(resolve => { storing.push(resolve); }));
        render(<App api={api} />);
        const user = userEvent.setup();
        const area = await screen.findByLabelText('Post') as HTMLTextAreaElement;

        await user.type(area, 'Before. After.');
        area.setSelectionRange(7, 7);
        fireEvent.select(area);
        await user.upload(chooser('Post'), file('a chart.png', 'image/png'));
        await screen.findByRole('button', { name: 'Storing the image…' });

        // The text box is gone while the preview is shown, and the image is stored meanwhile.
        await user.click(screen.getByRole('tab', { name: 'Preview' }));
        expect(screen.queryByLabelText('Post')).toBeNull();
        storing.shift()?.({ did: 'did:cid:bagaaieraimage', versionId: 'bagaaieraimagestoredversion' });

        await user.click(screen.getByRole('tab', { name: 'Write' }));
        const back = await screen.findByLabelText('Post') as HTMLTextAreaElement;
        await waitFor(() => expect(back.value).toBe('Before.\n\n' + EMBED + '\n\n After.'));
    });

    it('gives the text box back its place when the reader returns from the preview', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();
        const area = await screen.findByLabelText('Post') as HTMLTextAreaElement;

        await user.type(area, 'Before. After.');
        area.setSelectionRange(7, 7);
        fireEvent.select(area);
        await user.click(screen.getByRole('tab', { name: 'Preview' }));
        await user.click(screen.getByRole('tab', { name: 'Write' }));

        expect((screen.getByLabelText('Post') as HTMLTextAreaElement).selectionStart).toBe(7);
    });

    it('is offered for an article and a reply as well, and to nobody who has not granted the service', async () => {
        const { api } = services({ me: granted, timeline: [post('did:cid:1', ALICE, 'From Alice.')] });
        const view = render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Write an article' }));
        await user.upload(chooser('Article'), file('a chart.png', 'image/png'));
        await waitFor(() => expect((screen.getByLabelText('Article') as HTMLTextAreaElement).value).toBe(EMBED));
        await user.click(screen.getByRole('button', { name: 'Cancel' }));

        await user.click(screen.getByText('From Alice.').closest('article')!);
        await screen.findByLabelText('Reply');
        expect(chooser('Reply')).toBeTruthy();
        view.unmount();

        render(<App api={services({ me: { did: ALICE, link: 'archon://auth?grant=x' } }).api} />);
        await screen.findByRole('link', { name: 'Settings' });
        expect(screen.queryByRole('button', { name: 'Add image' })).toBeNull();
    });
});

// A file a publication embeds, such as the data behind it, is stored by the
// service as a file asset and offered to readers as a download.
describe('a file embedded in what is written', () => {
    const DATA = 'did:cid:bagaaieradatadatadatadatadatadatadatadatadatadatadatadat';
    const RAW = 'did:cid:bagaaierarawrawrawrawrawrawrawrawrawrawrawrawrawrawrawraw';
    const SHORT = 'bagaaieradataversionshort';
    const COUNTS: EmbeddedFile = { filename: 'counts.csv', type: 'text/csv', bytes: 4_000, cid: 'bafycounts' };
    const PARQUET: EmbeddedFile = { filename: 'raw.parquet', type: 'application/vnd.apache.parquet', bytes: 3_200_000, cid: 'bafyraw' };
    const TEXT = [
        'The data behind the chart.',
        `![counts.csv](v:${SHORT})`,
        `![raw.parquet](${RAW}?versionId=bafyraw)`,
        'The same file again, in full:',
        `![counts again](${DATA}?versionId=${SHORT})`,
        '```',
        `![in code](${DATA}?versionId=bafycode)`,
        '```',
    ].join('\n\n');
    const file = (name: string, type: string, bytes = 100) => new File([new Uint8Array(bytes)], name, { type });
    const fileChooser = (label: string) => screen.getByLabelText('A file to add to ' + label) as HTMLInputElement;
    const EMBED = '![counts.csv](v:bagaaierafilestoredversion)';
    // An article whose body is `text`, stored under `cid`.
    const articleOf = (text: string, cid = 'bafkreibody'): Publication => ({
        ...post('did:cid:1', ALICE, ''),
        memeplex: { kind: 'post', author: ALICE, title: 'A dataset', content: { cid, type: 'text/markdown', bytes: text.length } },
    });
    // Opens an article whose body is `text`.
    const openArticle = (state: ReturnType<typeof services>['state'], text: string, cid = 'bafkreibody') => {
        state.bodies[cid] = text;
        state.known['did:cid:1'] = articleOf(text, cid);
        state.timeline = [state.known['did:cid:1']];
        window.history.replaceState(null, '', '/p/did:cid:1');
    };
    const withFiles = (state: ReturnType<typeof services>['state']) => {
        state.owners[SHORT] = DATA;
        state.fileAssets[`${DATA} ${SHORT}`] = COUNTS;
        state.fileAssets[`${RAW} bafyraw`] = PARQUET;
        state.fileAssets[`${DATA} bafycode`] = { ...COUNTS, filename: 'never.csv' };
    };

    it('is shown in the text as a card with its name, type and size, and a link that downloads it from the node', async () => {
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', ALICE, TEXT)] });
        withFiles(state);
        render(<App api={api} />);

        const links = await screen.findAllByRole('link', { name: 'Download counts.csv' });
        const card = links[0].closest('.embed.card') as HTMLElement;

        expect(card.textContent).toContain('counts.csv');
        expect(card.textContent).toContain('text/csv');
        expect(card.textContent).toContain('4 kB');
        expect(links[0].getAttribute('href')).toBe('/api/v1/ipfs/stream/bafycounts?filename=counts.csv');
        expect(links[0].getAttribute('download')).toBe('counts.csv');
        expect((await screen.findByRole('link', { name: 'Download raw.parquet' })).getAttribute('href')).toBe('/api/v1/ipfs/stream/bafyraw?filename=raw.parquet');
        expect(document.querySelector('.embed img')).toBeNull();
        // A list shows the text alone, with no list of its files.
        expect(screen.queryByRole('region', { name: 'Files' })).toBeNull();
    });

    it('is shown once in an open post, as its card in the text, with no list of files', async () => {
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', ALICE, TEXT)] });
        withFiles(state);
        state.known['did:cid:1'] = state.timeline[0];
        window.history.replaceState(null, '', '/p/did:cid:1');
        render(<App api={api} />);

        await screen.findByText('The data behind the chart.');
        await waitFor(() => expect(screen.getAllByRole('link', { name: 'Download counts.csv' })).toHaveLength(2));
        expect(screen.getAllByRole('link', { name: 'Download raw.parquet' })).toHaveLength(1);
        expect(screen.queryByRole('region', { name: 'Files' })).toBeNull();
    });

    it('is listed after the body of an open article with the other files, each once, in the order the text embeds them', async () => {
        const { api, state } = services({ me: granted });
        withFiles(state);
        openArticle(state, TEXT);
        render(<App api={api} />);

        const files = await screen.findByRole('region', { name: 'Files' });

        await waitFor(() => expect(within(files).getAllByRole('link').map(link => link.getAttribute('aria-label'))).toStrictEqual(['Download counts.csv', 'Download raw.parquet']));
        expect(within(files).getAllByRole('link').map(link => link.getAttribute('href'))).toStrictEqual([
            '/api/v1/ipfs/stream/bafycounts?filename=counts.csv', '/api/v1/ipfs/stream/bafyraw?filename=raw.parquet',
        ]);
        // After the text.
        const text = screen.getByText('The data behind the chart.');
        expect(text.compareDocumentPosition(files) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(files.textContent).toContain('application/vnd.apache.parquet · 3.2 MB');
        // What is written as code embeds nothing.
        expect(api.fileAsset).not.toHaveBeenCalledWith(DATA, 'bafycode');
    });

    it('lists no file of an earlier text under the text that replaced it, while that text\'s files are looked up', async () => {
        const { api, state } = services({ me: granted });
        withFiles(state);
        openArticle(state, `Before.\n\n![counts.csv](${DATA}?versionId=${SHORT})`, 'bafkreibefore');
        render(<App api={api} />);
        const user = userEvent.setup();

        const files = await screen.findByRole('region', { name: 'Files' });
        await waitFor(() => expect(within(files).getAllByRole('link').map(link => link.getAttribute('aria-label'))).toStrictEqual(['Download counts.csv']));

        // The post is edited to embed another file, which takes a while to look up.
        const looking: ((file: EmbeddedFile) => void)[] = [];
        const answered = vi.mocked(api.fileAsset).getMockImplementation()!;
        vi.mocked(api.fileAsset).mockImplementation((did, version) => (did === RAW ? new Promise(resolve => { looking.push(resolve); }) : answered(did, version)));
        openArticle(state, `After.\n\n![raw.parquet](${RAW}?versionId=bafyraw)`, 'bafkreiafter');
        await user.click(screen.getByRole('button', { name: 'Refresh' }));

        await screen.findByText('After.');
        await waitFor(() => expect(looking.length).toBeGreaterThan(0));
        expect(screen.queryByRole('link', { name: 'Download counts.csv' })).toBeNull();
        expect(screen.queryByRole('region', { name: 'Files' })).toBeNull();

        looking.forEach(resolve => resolve(PARQUET));
        const listed = await screen.findByRole('region', { name: 'Files' });
        await waitFor(() => expect(within(listed).getAllByRole('link').map(link => link.getAttribute('aria-label'))).toStrictEqual(['Download raw.parquet']));
    });

    it('is listed after the body of an open paper', async () => {
        const { api, state } = services({ me: granted });
        withFiles(state);
        openArticle(state, TEXT);
        state.known['did:cid:1'] = { ...state.known['did:cid:1'], memeplex: { ...state.known['did:cid:1'].memeplex!, kind: 'paper', summary: 'On counting.', authors: [ALICE] } };
        state.timeline = [state.known['did:cid:1']];
        render(<App api={api} />);

        const files = await screen.findByRole('region', { name: 'Files' });

        await waitFor(() => expect(within(files).getAllByRole('link')).toHaveLength(2));
    });

    it('lists nothing after an article that embeds no file', async () => {
        const { api, state } = services({ me: granted });
        openArticle(state, 'A chart.\n\n![a chart](v:bagaaieraimagestoredversion)');
        render(<App api={api} />);

        await waitFor(() => expect(document.querySelector('.embed img')).not.toBeNull());
        await waitFor(() => expect(api.fileAsset).toHaveBeenCalledWith('did:cid:bagaaieraimage', 'bagaaieraimagestoredversion'));
        expect(screen.queryByRole('region', { name: 'Files' })).toBeNull();
    });

    describe('a recording', () => {
        const TALK: EmbeddedFile = { filename: 'talk.mp3', type: 'audio/mpeg', bytes: 4_200_000, cid: 'bafytalk' };
        const CLIP: EmbeddedFile = { filename: 'clip.mp4', type: 'video/mp4', bytes: 9_000_000, cid: 'bafyclip' };
        const MKV: EmbeddedFile = { filename: 'clip.mkv', type: 'video/x-matroska', bytes: 9_000_000, cid: 'bafymkv' };
        const TALKING = `A talk.\n\n![talk.mp3](${DATA}?versionId=bafytalkv)\n\n![clip.mp4](${RAW}?versionId=bafyclipv)\n\n![clip.mkv](${RAW}?versionId=bafymkvv)`;
        const CAROL = 'did:cid:bagaaieracarolcarolcarolcarolcarolcarolcarolcarolcarolcaro';
        const recordings = (state: ReturnType<typeof services>['state']) => {
            state.fileAssets[`${DATA} bafytalkv`] = TALK;
            state.fileAssets[`${RAW} bafyclipv`] = CLIP;
            state.fileAssets[`${RAW} bafymkvv`] = MKV;
        };
        let played: HTMLMediaElement[];

        // jsdom plays nothing.
        beforeEach(() => {
            played = [];
            vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) { played.push(this); return Promise.resolve(); });
            vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
        });
        // What is still shown is put away while the stubs are in place.
        afterEach(() => {
            cleanup();
            vi.restoreAllMocks();
            document.head.querySelectorAll('meta[name="memepool:labellers"]').forEach(tag => tag.remove());
        });

        it('is listed after the body of an open article with Play, and plays from the node\'s stream as its type, with no name', async () => {
            const { api, state } = services({ me: granted });
            recordings(state);
            openArticle(state, TALKING);
            render(<App api={api} />);
            const user = userEvent.setup();

            const files = await screen.findByRole('region', { name: 'Files' });
            await waitFor(() => expect(within(files).getAllByRole('link')).toHaveLength(3));
            expect(within(files).getAllByRole('button').map(button => button.getAttribute('aria-label'))).toStrictEqual(['Play talk.mp3', 'Play clip.mp4']);
            expect(document.querySelector('audio, video')).toBeNull();

            await user.click(within(files).getByRole('button', { name: 'Play clip.mp4' }));
            const video = files.querySelector('video')!;
            expect(video.getAttribute('src')).toBe('/api/v1/ipfs/stream/bafyclip?type=video%2Fmp4');
            expect(played).toStrictEqual([video]);

            // The embed in the text plays too, from the same address, and pauses the other.
            const inText = screen.getAllByRole('button', { name: 'Play talk.mp3' }).find(button => !files.contains(button))!;
            await user.click(inText);
            const audio = document.querySelector('.embed.card audio')!;
            expect(audio.getAttribute('src')).toBe('/api/v1/ipfs/stream/bafytalk?type=audio%2Fmpeg');
            expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(1);
            expect(vi.mocked(HTMLMediaElement.prototype.pause).mock.contexts).toStrictEqual([video]);
        });

        it('plays in a listed post without opening the post', async () => {
            const { api, state } = services({ me: granted, timeline: [post('did:cid:1', ALICE, TALKING)] });
            recordings(state);
            render(<App api={api} />);
            const user = userEvent.setup();

            await user.click(await screen.findByRole('button', { name: 'Play talk.mp3' }));
            const audio = document.querySelector('article audio')!;

            await user.click(audio);
            expect(window.location.pathname).toBe('/');
            expect(document.querySelector('article audio')).toBe(audio);
        });

        it('stops when the open post shows an earlier version or its list of boosts in place of the thread', async () => {
            const block = (n: number) => ({ block: n, time: `2026-11-2${n}T12:00:00Z` });
            const edited: Publication = {
                ...post('did:cid:1', ALICE, TALKING),
                current: 1,
                versions: [{ opid: 'v1', type: 'create', outcome: 'attributed', position: block(1) }, { opid: 'v2', type: 'update', outcome: 'attributed', position: block(2) }],
            };
            const { api, state } = services({ me: granted, timeline: [edited] });
            recordings(state);
            state.known['did:cid:1'] = edited;
            state.revisions['did:cid:1 v1'] = { ...edited, current: 0, memeplex: { kind: 'post', author: ALICE, text: 'As it was first.' } };
            state.responses = { boosts: [{ ...post('did:cid:b1', BOB, ''), memeplex: { kind: 'post', author: BOB, target: 'did:cid:1', targetVersion: 'v2' } }], tags: [] };
            window.history.replaceState(null, '', '/p/did:cid:1');
            render(<App api={api} />);
            const user = userEvent.setup();
            const pause = vi.mocked(HTMLMediaElement.prototype.pause);
            const playTalk = async () => {
                await user.click(await screen.findByRole('button', { name: 'Play talk.mp3' }));
                return document.querySelector('.embed.card audio')!;
            };

            const audio = await playTalk();
            await user.selectOptions(screen.getByLabelText('Version'), 'v1');
            expect(await screen.findByText('As it was first.')).toBeTruthy();
            expect(pause.mock.contexts).toStrictEqual([audio]);

            // The latest version's text is shown again, with a card of its own.
            await user.click(screen.getByRole('button', { name: 'Latest version' }));
            const again = await playTalk();
            pause.mockClear();
            await user.click(await screen.findByRole('link', { name: '1 boost' }));
            await screen.findByRole('heading', { name: 'Boosts' });
            expect(pause.mock.contexts).toStrictEqual([again]);
        });

        it('in a publication a label collapses, reads nothing until Show, and then nothing of the file until Play', async () => {
            siteNames(CAROL);
            localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
            const { api, state } = services({ me: granted, timeline: [post('did:cid:1', BOB, TALKING)] });
            recordings(state);
            state.labels['did:cid:1'] = [{ tag: 'spam', author: CAROL }];
            render(<App api={api} />);
            const user = userEvent.setup();

            const line = await screen.findByText((_, element) => element?.tagName === 'P' && element.classList.contains('collapsed') && /^Post labelled spam by .*Show$/.test(element.textContent ?? ''));
            expect(screen.queryByText('A talk.')).toBeNull();
            expect(api.fileAsset).not.toHaveBeenCalled();
            expect(document.querySelector('audio, video')).toBeNull();

            await user.click(within(line).getByRole('button', { name: 'Show' }));
            await screen.findByRole('button', { name: 'Play talk.mp3' });
            expect(document.querySelector('audio, video')).toBeNull();
            expect(played).toStrictEqual([]);

            await user.click(screen.getByRole('button', { name: 'Play talk.mp3' }));
            expect(document.querySelector('audio')!.getAttribute('src')).toBe('/api/v1/ipfs/stream/bafytalk?type=audio%2Fmpeg');
        });
    });

    it('is added with Add file, which has the service store it and puts its embed where the reader was writing', async () => {
        const { api, state } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();
        const area = await screen.findByLabelText('Post') as HTMLTextAreaElement;

        expect(screen.getByRole('button', { name: 'Add file' })).toBeTruthy();
        expect(fileChooser('Post').hidden).toBe(true);
        await user.type(area, 'Before. After.');
        area.setSelectionRange(7, 7);
        await user.upload(fileChooser('Post'), file('counts.csv', 'text/csv'));

        await waitFor(() => expect(area.value).toBe('Before.\n\n' + EMBED + '\n\n After.'));
        expect(vi.mocked(api.attach).mock.calls[0].slice(1)).toStrictEqual(['counts.csv', 'text/csv']);
        expect(vi.mocked(api.attach).mock.calls[0][0]).toBeInstanceOf(File);
        expect(api.upload).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', { name: 'Publish' }));
        await waitFor(() => expect(state.published).toStrictEqual([{ kind: 'post', text: 'Before.\n\n' + EMBED + '\n\n After.' }]));
    });

    it('takes a file that is not an image when it is dropped or pasted, and an image as an image', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);
        const area = await screen.findByLabelText('Post') as HTMLTextAreaElement;
        const dropped = (given: File) => fireEvent.drop(area, { dataTransfer: { files: [given], types: ['Files'] } });

        expect(dropped(file('counts.csv', 'text/csv'))).toBe(false);
        await waitFor(() => expect(area.value).toBe(EMBED));
        expect(api.upload).not.toHaveBeenCalled();

        expect(dropped(file('a chart.png', 'image/png'))).toBe(false);
        await waitFor(() => expect(area.value).toContain('![a chart](v:bagaaieraimagestoredversion)'));
        expect(api.attach).toHaveBeenCalledTimes(1);

        // A file pasted from a file manager, with no words beside it.
        fireEvent.paste(area, { clipboardData: { items: [{ kind: 'file', getAsFile: () => file('notes.txt', 'text/plain') }] } });
        await waitFor(() => expect(api.attach).toHaveBeenCalledTimes(2));
        expect(vi.mocked(api.attach).mock.calls[1].slice(1)).toStrictEqual(['notes.txt', 'text/plain']);
        await waitFor(() => expect(area.value).toContain('![notes.txt](v:bagaaierafilestoredversion)'));
    });

    it('shows the file being stored, holds back what is written meanwhile, and says when it was not stored', async () => {
        const { api, state } = services({ me: granted });
        // Each file being stored, for the test to refuse.
        const refusing: ((error: Error) => void)[] = [];
        vi.mocked(api.attach).mockImplementation(() => new Promise((_resolve, reject) => { refusing.push(reject); }));
        render(<App api={api} />);
        const user = userEvent.setup();
        const area = await screen.findByLabelText('Post') as HTMLTextAreaElement;

        await user.type(area, 'Kept.');
        await user.upload(fileChooser('Post'), file('counts.csv', 'text/csv'));

        expect(await screen.findByRole('button', { name: 'Storing the file…' })).toBeTruthy();
        expect((screen.getByRole('button', { name: 'Add image' }) as HTMLButtonElement).disabled).toBe(true);
        expect((screen.getByRole('button', { name: 'Publish' }) as HTMLButtonElement).disabled).toBe(true);

        refusing.shift()?.(new ApiError(400, 'a file\'s name is one path segment of printable characters'));
        expect((await screen.findByRole('alert')).textContent).toMatch(/The file was not stored: a file's name is one path segment/);
        expect(area.value).toBe('Kept.');
        expect((screen.getByRole('button', { name: 'Add file' }) as HTMLButtonElement).disabled).toBe(false);
        expect(state.published).toStrictEqual([]);
    });

    it('sends no file larger than the service stores, and says why', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByLabelText('Post');
        await user.upload(fileChooser('Post'), file('huge.bin', '', 10_000_001));
        expect((await screen.findByRole('alert')).textContent).toMatch(/A file may be 10 MB at most/);
        expect(api.attach).not.toHaveBeenCalled();
    });

    it('is not offered to anybody who has not granted the service', async () => {
        render(<App api={services({ me: { did: ALICE, link: 'archon://auth?grant=x' } }).api} />);
        await screen.findByRole('link', { name: 'Settings' });
        expect(screen.queryByRole('button', { name: 'Add file' })).toBeNull();
    });
});

describe('a post embedded in another', () => {
    const QUOTED = 'did:cid:bagaaieraquotedquotedquotedquotedquotedquotedquotedquote';
    // A version is named by the CID of the operation that made it.
    const at = (did: string, author: string, text: string, opid = 'bafyv1'): Publication =>
        ({ ...post(did, author, text), versions: [{ opid, type: 'create', outcome: 'attributed', position: { block: 1, time: '2026-11-21T12:00:00Z' } }] });
    const embed = (version = 'bafyv1') => `![what Bob wrote](${QUOTED}?versionId=${version})`;
    // A version ID, which an embed in the short form names alone.
    const SHORT = 'bagaaieraquotedversiontwo';
    const has = (state: ReturnType<typeof services>['state'], publication: Publication) => {
        state.known[publication.did!] = publication;
        state.revisions[`${publication.did} ${publication.versions[0].opid}`] = publication;
    };

    it('is shown as a card with its author and what that version said, whatever it says since', async () => {
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', ALICE, `I agree with this:\n\n${embed()}`)] });
        const first = at(QUOTED, BOB, 'What **Bob** wrote.');
        has(state, first);
        state.known[QUOTED] = { ...post(QUOTED, BOB, 'Something else.'), current: 1, versions: [first.versions[0], { opid: 'op-edit', type: 'update', outcome: 'attributed' }] };
        state.people[BOB] = { name: 'Bob B.' };
        render(<App api={api} />);

        const card = (await screen.findByText('Bob')).closest('.embed.card') as HTMLElement;

        expect(card).not.toBeNull();
        expect(await within(card).findByText('Bob B.')).toBeTruthy();
        expect(screen.getByText('I agree with this:')).toBeTruthy();
        expect(screen.queryByText('Something else.')).toBeNull();
        expect(api.revision).toHaveBeenCalledWith(QUOTED, 'bafyv1');
    });

    it('is opened as it is, from the card', async () => {
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', ALICE, embed())] });
        has(state, at(QUOTED, BOB, 'What Bob wrote.'));
        render(<App api={api} />);
        const user = userEvent.setup();

        const card = (await screen.findByText('What Bob wrote.')).closest('.embed.card') as HTMLElement;
        await user.click(card.querySelector('.quoted') as HTMLElement);

        expect(await screen.findByLabelText('Reply')).toBeTruthy();
        expect(api.thread).toHaveBeenCalledWith(QUOTED);
    });

    it('is read anew when the timeline is refreshed, and when the thread it is in is', async () => {
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', ALICE, `See:\n\n${embed()}`)] });
        render(<App api={api} />);
        const user = userEvent.setup();

        // The indexer has not read the post quoted.
        await waitFor(() => expect(api.revision).toHaveBeenCalledTimes(1));
        expect(screen.queryByText('What Bob wrote.')).toBeNull();

        has(state, at(QUOTED, BOB, 'What Bob wrote.'));
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        expect((await screen.findByText('What Bob wrote.')).closest('.embed.card')).not.toBeNull();

        // In the thread of the post that quotes it, a replay puts the version out of the history.
        // The post's own way to be opened, and not the card's.
        await user.click(screen.getByText('See:').closest('article')!);
        await screen.findByLabelText('Reply');
        expect(await screen.findByText('What Bob wrote.')).toBeTruthy();
        delete state.revisions[`${QUOTED} bafyv1`];
        await user.click(screen.getByRole('button', { name: 'Refresh' }));

        expect(await screen.findByText(/this version is no longer in its history/)).toBeTruthy();
        expect(screen.queryByText('What Bob wrote.')).toBeNull();
    });

    it('shows the post as it is when it is opened from a card inside its own thread', async () => {
        // A reply to the post quotes the post, at the version it answered.
        const first = at(QUOTED, BOB, 'What Bob wrote.');
        const { api, state } = services({ me: granted, timeline: [first] });
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        has(state, first);
        vi.mocked(api.thread).mockResolvedValue([{ depth: 0, publication: post('did:cid:reply', ALICE, `On this: ${embed()}`) }]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('What Bob wrote.')).closest('article')!);
        const card = await waitFor(() => { const found = document.querySelector('.embed.card'); expect(found).not.toBeNull(); return found as HTMLElement; });

        // Bob edits the post, and the thread still shows it as it was read.
        state.known[QUOTED] = { ...at(QUOTED, BOB, 'What Bob wrote, corrected.'), current: 1, versions: [first.versions[0], { opid: 'bafyv2', type: 'update', outcome: 'attributed' }] };
        await user.click(card.querySelector('.quoted') as HTMLElement);

        expect(await screen.findAllByText('What Bob wrote, corrected.')).not.toHaveLength(0);
    });

    it('shows a card\'s own embeds by their words, so that no card is inside another', async () => {
        const INNER = 'did:cid:bagaaierainnerinnerinnerinnerinnerinnerinnerinnerinnerinn';
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', ALICE, embed())] });
        has(state, at(QUOTED, BOB, `Bob quotes: ![the inner post](${INNER}?versionId=bafyinner)`));
        has(state, at(INNER, BOB, 'Never shown here.', 'bafyinner'));
        render(<App api={api} />);

        const card = (await screen.findByText(/Bob quotes/)).closest('.embed.card') as HTMLElement;

        expect(within(card).getByText('the inner post')).toBeTruthy();
        expect(screen.queryByText('Never shown here.')).toBeNull();
        expect(card.querySelector('.card')).toBeNull();
    });

    it('is shown as an image when the DID is no object\'s, asked of the service', async () => {
        const IMAGE = 'did:cid:bagaaieraimageimageimageimageimageimageimageimageimageim';
        const { api } = services({ me: granted, timeline: [post('did:cid:1', ALICE, `![a chart](${IMAGE}?versionId=bafyv1)`)] });
        render(<App api={api} />);

        await waitFor(() => expect(document.querySelector('.embed img')).not.toBeNull());
        const image = document.querySelector('.embed img') as HTMLImageElement;

        expect(image.getAttribute('src')).toBe(`/memepool/api/v1/images/${encodeURIComponent(IMAGE)}?versionId=bafyv1`);
        expect(image.getAttribute('alt')).toBe('a chart');
    });

    it('is what a post\'s Copy embed gives, by the version shown alone, and is shown in a preview', async () => {
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', ALICE, 'Mine.')] });
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        has(state, { ...at(QUOTED, BOB, 'What Bob wrote.', SHORT), memeplex: { kind: 'post', author: BOB, text: 'What Bob wrote.', title: 'On [DIDs]' } });
        state.timeline.push(state.known[QUOTED]);
        const user = userEvent.setup();
        const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
        // It has a title, so it is listed on the Articles tab.
        window.history.replaceState(null, '', '/articles');
        render(<App api={api} />);

        await user.click((await screen.findByText('What Bob wrote.')).closest('article')!);
        await choose(user, 'Copy embed');

        const copied = `![On  DIDs](v:${SHORT})`;
        expect(write).toHaveBeenCalledWith(copied);
        await user.click(screen.getByRole('button', { name: 'Back' }));

        // Pasted into a post, the preview shows the card.
        await user.click(screen.getByLabelText('Post'));
        await user.paste(`See:\n\n${copied}`);
        await user.click(screen.getAllByRole('tab', { name: 'Preview' })[0]);
        const preview = screen.getByRole('tabpanel', { name: 'Post preview' });

        expect((await within(preview).findByText('What Bob wrote.')).closest('.embed.card')).not.toBeNull();
        expect(api.owner).toHaveBeenCalledWith(SHORT);
        expect(api.revision).toHaveBeenCalledWith(QUOTED, SHORT);
    });

    it('is shown as a card whether it names the DID and the version or the version alone', async () => {
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', ALICE, `In full:\n\n${embed()}\n\nBy version:\n\n![the edit](v:${SHORT})`)] });
        has(state, at(QUOTED, BOB, 'What Bob wrote.'));
        state.revisions[`${QUOTED} ${SHORT}`] = at(QUOTED, BOB, 'What Bob wrote later.', SHORT);
        state.owners[SHORT] = QUOTED;
        render(<App api={api} />);

        expect((await screen.findByText('What Bob wrote.')).closest('.embed.card')).not.toBeNull();
        expect((await screen.findByText('What Bob wrote later.')).closest('.embed.card')).not.toBeNull();
        expect(api.revision).toHaveBeenCalledWith(QUOTED, 'bafyv1');
        expect(api.revision).toHaveBeenCalledWith(QUOTED, SHORT);
        expect(api.owner).toHaveBeenCalledTimes(1);
    });
});

describe('an author\'s name and address', () => {
    it('are beside the author\'s posts, with the DID, and asked for once for each author', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', BOB, 'From Bob.'), post('did:cid:2', BOB, 'Bob once more.'), post('did:cid:3', ALICE, 'From Alice.')] });
        state.people[BOB] = { name: 'Bob B.', address: 'bob@example.org' };
        state.people[ALICE] = { name: 'Alice' };
        render(<App api={api} />);

        const first = (await screen.findByText('From Bob.')).closest('article')!;
        expect(await within(first).findByText('Bob B.')).toBeTruthy();
        expect(within(first).getByText('bob@example.org')).toBeTruthy();
        // A name is a claim, so who wrote is still there to see.
        expect(within(first).getByTitle(BOB)).toBeTruthy();
        expect(await within(screen.getByText('Bob once more.').closest('article')!).findByText('Bob B.')).toBeTruthy();

        const hers = screen.getByText('From Alice.').closest('article')!;
        expect(await within(hers).findByText('Alice')).toBeTruthy();
        expect(hers.querySelector('.address')).toBeNull();

        expect((api.identity as ReturnType<typeof vi.fn>).mock.calls.map(([did]) => did).sort()).toStrictEqual([ALICE, BOB].sort());
    });

    it('shows the DID alone for an author with neither, and when the service cannot say', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', BOB, 'From Bob.')] });
        (api.identity as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('the service is away'));
        render(<App api={api} />);

        const first = (await screen.findByText('From Bob.')).closest('article')!;
        await waitFor(() => expect(api.identity).toHaveBeenCalled());

        expect(within(first).getByTitle(BOB)).toBeTruthy();
        expect(first.querySelector('.called')).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('shows a name as the text it is', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', BOB, 'From Bob.')] });
        state.people[BOB] = { name: '<b>Bob</b> **B**' };
        render(<App api={api} />);

        const first = (await screen.findByText('From Bob.')).closest('article')!;
        expect(await within(first).findByText('<b>Bob</b> **B**')).toBeTruthy();
        expect(first.querySelector('header b')).toBeNull();
    });
});

describe('previewing what is written', () => {
    it('shows a post as it will be shown, keeps what was written, and publishes from either view', async () => {
        const { api, state } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.type(await screen.findByLabelText('Post'), 'A **bold** post.{Enter}On one line.');
        await user.click(screen.getByRole('tab', { name: 'Preview' }));

        const preview = screen.getByRole('tabpanel', { name: 'Post preview' });
        expect(within(preview).getByText('bold').tagName).toBe('STRONG');
        // Markdown joins the lines of a paragraph, which is what readers will see.
        expect(preview.querySelectorAll('p')).toHaveLength(1);
        expect(screen.queryByLabelText('Post')).toBeNull();

        await user.click(screen.getByRole('tab', { name: 'Write' }));
        expect((screen.getByLabelText('Post') as HTMLTextAreaElement).value).toBe('A **bold** post.\nOn one line.');

        await user.click(screen.getByRole('tab', { name: 'Preview' }));
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        await waitFor(() => expect(state.published).toStrictEqual([{ kind: 'post', text: 'A **bold** post.\nOn one line.' }]));
    });

    it('says there is nothing to preview before anything is written, and makes nothing of HTML', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('tab', { name: 'Preview' }));
        expect(screen.getByText('Nothing to preview.')).toBeTruthy();

        await user.click(screen.getByRole('tab', { name: 'Write' }));
        await user.type(screen.getByLabelText('Post'), '<b>not bold</b>');
        await user.click(screen.getByRole('tab', { name: 'Preview' }));
        const preview = screen.getByRole('tabpanel', { name: 'Post preview' });

        expect(preview.querySelector('b')).toBeNull();
        expect(preview.textContent).toContain('<b>not bold</b>');
    });

    it('previews a post as it is published, which is without the white space around it', async () => {
        const { api, state } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();

        // Four spaces before a line make a block of code of it.
        await user.type(await screen.findByLabelText('Post'), '    **bold**  ');
        await user.click(screen.getByRole('tab', { name: 'Preview' }));

        const preview = screen.getByRole('tabpanel', { name: 'Post preview' });
        expect(within(preview).getByText('bold').tagName).toBe('STRONG');
        expect(preview.querySelector('pre')).toBeNull();

        await user.click(screen.getByRole('button', { name: 'Publish' }));
        await waitFor(() => expect(state.published).toStrictEqual([{ kind: 'post', text: '**bold**' }]));
    });

    it('moves between the two views with the arrow keys, with one of them in the order the Tab key follows', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();
        const write = await screen.findByRole('tab', { name: 'Write' });
        const preview = screen.getByRole('tab', { name: 'Preview' });

        expect([write.tabIndex, preview.tabIndex]).toStrictEqual([0, -1]);
        expect(write.getAttribute('aria-controls')).toBe(screen.getByRole('tabpanel', { name: 'Post: write' }).id);

        write.focus();
        await user.keyboard('{ArrowRight}');
        expect(document.activeElement).toBe(preview);
        expect(preview.getAttribute('aria-selected')).toBe('true');
        expect([write.tabIndex, preview.tabIndex]).toStrictEqual([-1, 0]);
        expect(screen.getByRole('tabpanel', { name: 'Post preview' }).id).toBe(preview.getAttribute('aria-controls'));

        await user.keyboard('{ArrowLeft}');
        expect(document.activeElement).toBe(write);
        expect(screen.getByLabelText('Post')).toBeTruthy();
    });

    it('shows an article with its title and subtitle above its body', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Write an article' }));
        await user.type(screen.getByLabelText('Title'), 'On DIDs');
        await user.type(screen.getByLabelText('Subtitle'), 'What they are for.');
        await user.type(screen.getByLabelText('Article'), '## A section{Enter}{Enter}- one{Enter}- two');
        await user.click(screen.getByRole('tab', { name: 'Preview' }));

        const preview = screen.getByRole('tabpanel', { name: 'Article preview' });
        expect(within(preview).getByRole('heading', { name: 'On DIDs' })).toBeTruthy();
        expect(within(preview).getByText('What they are for.').className).toBe('subtitle');
        expect(within(preview).getByRole('heading', { name: 'A section' })).toBeTruthy();
        expect(within(preview).getAllByRole('listitem')).toHaveLength(2);
        // The body is set apart from what is above it, as an opened article's is.
        expect(preview.querySelector('.markdown')?.classList.contains('article')).toBe(true);
        // The title and subtitle are still there to change.
        expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('On DIDs');
    });

    it('shows a reply, and an edit, as each will be shown', async () => {
        const mine = under(post('did:cid:1', ALICE, 'A post.'), 'did:cid:grant');
        const { api } = services({ me: granted, timeline: [mine] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.type(await screen.findByLabelText('Reply'), 'A `coded` reply.');
        await user.click(screen.getByRole('tab', { name: 'Preview' }));
        expect(within(screen.getByRole('tabpanel', { name: 'Reply preview' })).getByText('coded').tagName).toBe('CODE');

        await user.click(screen.getByRole('button', { name: 'Edit' }));
        await user.type(screen.getByLabelText('Edit'), ' And *more*.');
        const editor = screen.getByLabelText('Edit').closest('.draft') as HTMLElement;
        await user.click(within(editor).getByRole('tab', { name: 'Preview' }));
        expect(within(screen.getByRole('tabpanel', { name: 'Edit preview' })).getByText('more').tagName).toBe('EM');
    });

    // A post held here is edited as it is, and one held elsewhere is continued
    // here; either way the user is offered Edit.
    it.each([
        ['offers Edit on a post handed to the service from another client', 'did:cid:grant', true],
        ['offers Edit on a post the service handed to another client', 'did:cid:elsewhere', true],
    ])('%s', async (_name, held, offered) => {
        const handed = under(post('did:cid:1', ALICE, 'A post.', {
            current: 1,
            versions: [
                { opid: 'op-did:cid:1', type: 'create', outcome: 'attributed', position: { block: 1, time: '2026-11-21T12:00:00Z' } },
                { opid: 'op-handover', type: 'update', outcome: 'attributed', position: { block: 2, time: '2026-11-21T12:10:00Z' } },
            ],
        }), held);
        const { api } = services({ me: granted, timeline: [handed] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await screen.findByLabelText('Reply');
        if (offered) {
            expect(await screen.findByRole('button', { name: 'Edit' })).toBeTruthy();
        }
        else {
            // Given the time Edit takes to be offered where it is.
            await new Promise(resolve => setTimeout(resolve, 200));
            expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
        }
    });
});

// A publication of the user's that another site holds is changed by continuing
// it here, under the user's grant to this site, which the user is asked about
// first, each time.
describe('a publication another site holds', () => {
    const CONTINUED = 'did:cid:bagaaieracontinued';
    const theirs = () => under(post('did:cid:1', ALICE, 'Held elsewhere.'), 'did:cid:elsewhere');

    // The service continues the post and names the continuation, whose last
    // version the node then has.
    const continuing = (made: ReturnType<typeof services>) => {
        vi.mocked(made.api.edit).mockImplementation(async (did, object) => {
            made.state.edited.push({ did, object });
            made.state.unanchored[CONTINUED] = {
                versionId: 'op-continued',
                memeplex: { kind: 'post', author: ALICE, grant: 'did:cid:grant', text: String(object.text), continues: did } as NonNullable<Publication['memeplex']>,
            };

            return CONTINUED;
        });
    };

    async function opened(publication = theirs(), me: Me = granted) {
        const made = services({ me, timeline: [publication] });

        made.state.known[publication.did!] = publication;
        continuing(made);
        render(<App api={made.api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());

        return { ...made, user };
    }

    it('offers Edit with a note, asks before saving, and sends nothing until Continue', async () => {
        const { api, state, user } = await opened();

        expect(await screen.findByText('This post is held by another site. Changing it here continues it under your grant to this site.')).toBeTruthy();
        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        await user.clear(screen.getByLabelText('Edit'));
        await user.type(screen.getByLabelText('Edit'), 'Changed.');
        await user.click(screen.getByRole('button', { name: 'Save' }));

        let asking = await screen.findByRole('alertdialog', { name: 'Continue this publication here' });

        expect(asking.textContent).toContain('This post is held by another site. Saving continues it here, under your grant to this site, and the other site can no longer change it.');
        expect(api.edit).not.toHaveBeenCalled();

        // Cancel sends nothing, and the text is still there to save.
        await user.click(within(asking).getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('alertdialog')).toBeNull();
        expect(api.edit).not.toHaveBeenCalled();
        expect((screen.getByLabelText('Edit') as HTMLTextAreaElement).value).toBe('Changed.');

        // Asked again, and sent on Continue.
        await user.click(screen.getByRole('button', { name: 'Save' }));
        asking = await screen.findByRole('alertdialog', { name: 'Continue this publication here' });
        await user.click(within(asking).getByRole('button', { name: 'Continue' }));
        await waitFor(() => expect(state.edited).toStrictEqual([{ did: 'did:cid:1', object: { kind: 'post', text: 'Changed.' } }]));

        // The edit waits, read from the continuation, and the post keeps its first DID.
        await waitFor(() => expect(editWaits()).not.toBeNull());
        expect(await screen.findByText('Changed.')).toBeTruthy();
        expect(JSON.parse(localStorage.getItem(`memepool.continued.${ALICE}`)!)).toStrictEqual({ 'did:cid:1': CONTINUED });
        expect(window.location.pathname).toBe('/p/did:cid:1');
        expect(api.unanchored).toHaveBeenCalledWith(CONTINUED);
    });

    it('keeps the focus in the question, with the page behind it inert, and gives it back to what opened it', async () => {
        const { api, user } = await opened();

        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        await user.type(screen.getByLabelText('Edit'), ' More.');
        const save = screen.getByRole('button', { name: 'Save' });

        await user.click(save);
        const asking = await screen.findByRole('alertdialog', { name: 'Continue this publication here' });
        const [go, cancel] = within(asking).getAllByRole('button');

        expect(document.activeElement).toBe(go);
        // The page behind it cannot be reached.
        expect(save.closest('[inert]')).not.toBeNull();
        expect(asking.closest('[inert]')).toBeNull();
        // Tab and Shift+Tab go round its buttons.
        await user.tab();
        expect(document.activeElement).toBe(cancel);
        await user.tab();
        expect(document.activeElement).toBe(go);
        await user.tab({ shift: true });
        expect(document.activeElement).toBe(cancel);
        // Escape, after Tab, cancels, and the focus is back on Save.
        await user.keyboard('{Escape}');
        expect(screen.queryByRole('alertdialog')).toBeNull();
        expect(api.edit).not.toHaveBeenCalled();
        expect(save.closest('[inert]')).toBeNull();
        expect(document.activeElement).toBe(save);
        expect((screen.getByLabelText('Edit') as HTMLTextAreaElement).value).toBe('Held elsewhere. More.');
    });

    it('gives the focus back to the menu that asked to withdraw', async () => {
        const { api, user } = await opened();

        await choose(user, 'Withdraw');
        await screen.findByRole('alertdialog', { name: 'Withdraw this publication' });
        await user.tab();
        await user.keyboard('{Escape}');

        expect(screen.queryByRole('alertdialog')).toBeNull();
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More' }));
        expect(api.withdraw).not.toHaveBeenCalled();
    });

    it('reads a pending edit at the head the indexer gives when the post is read, not at the post as it was opened', async () => {
        const publication = theirs();
        const made = services({ me: granted, timeline: [publication] });

        // The indexer has since read the publication continued, at a head another tab of the user's made.
        made.state.known[publication.did!] = { ...under(publication, 'did:cid:grant'), chain: [publication.did!, CONTINUED], head: CONTINUED };
        made.state.unanchored[CONTINUED] = {
            versionId: 'op-continued-edit',
            memeplex: { kind: 'post', author: ALICE, grant: 'did:cid:grant', text: 'Edited at the head.' } as NonNullable<Publication['memeplex']>,
        };
        render(<App api={made.api} />);
        await userEvent.setup().click(await toOpen());

        expect(await screen.findByText('Edited at the head.')).toBeTruthy();
        expect(made.api.unanchored).toHaveBeenCalledWith(CONTINUED);
    });

    it('lets the continuation go once the indexer shows it in the publication, though the service no longer answers for it', async () => {
        localStorage.setItem(`memepool.continued.${ALICE}`, JSON.stringify({ 'did:cid:1': CONTINUED }));
        // Another site has since continued the continuation: the service asks at the head, which is not its own.
        const publication = { ...theirs(), chain: ['did:cid:1', CONTINUED, 'did:cid:later'], head: 'did:cid:later' };
        const made = services({ me: granted, timeline: [publication] });

        made.state.known[publication.did!] = publication;
        render(<App api={made.api} />);

        await waitFor(() => expect(JSON.parse(localStorage.getItem(`memepool.continued.${ALICE}`)!)).toStrictEqual({}));
        expect(made.api.state).toHaveBeenCalledWith(CONTINUED);
    });

    it('waits on the object the service changed wherever it is not the head, and on nothing where it is', async () => {
        // The service changed its own continuation, made before, which it does not call new.
        const elsewhere = await opened();

        vi.mocked(elsewhere.api.edit).mockResolvedValue(CONTINUED);
        await elsewhere.user.click(await screen.findByRole('button', { name: 'Edit' }));
        await elsewhere.user.type(screen.getByLabelText('Edit'), ' More.');
        await elsewhere.user.click(screen.getByRole('button', { name: 'Save' }));
        await elsewhere.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Continue' }));
        await waitFor(() => expect(JSON.parse(localStorage.getItem(`memepool.continued.${ALICE}`)!)).toStrictEqual({ 'did:cid:1': CONTINUED }));
        cleanup();
        localStorage.clear();
        window.history.replaceState(null, '', '/');

        const here = await opened(under(post('did:cid:1', ALICE, 'Held here.'), 'did:cid:grant'));

        vi.mocked(here.api.edit).mockResolvedValue('did:cid:1');
        await here.user.click(await screen.findByRole('button', { name: 'Edit' }));
        await here.user.type(screen.getByLabelText('Edit'), ' More.');
        await here.user.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(here.api.edit).toHaveBeenCalledTimes(1));
        expect(localStorage.getItem(`memepool.continued.${ALICE}`)).toBeNull();
    });

    it('reads the object a change names from the service, whether or not it calls it new', async () => {
        const answers = [{ did: CONTINUED }, { did: CONTINUED, continued: true }, true];
        const api = createApi({ memepool: '/memepool', memeplex: '/memeplex' }, (async () => new Response(JSON.stringify(answers.shift()), { status: 200 })) as unknown as typeof fetch);

        expect(await api.edit('did:cid:1', { kind: 'post', text: 'A.' })).toBe(CONTINUED);
        expect(await api.withdraw('did:cid:1')).toBe(CONTINUED);
        expect(await api.withdraw('did:cid:1')).toBeUndefined();
    });

    it('learns from the service of a continuation that waits, made in another browser, and edits from it', async () => {
        const publication = theirs();
        const made = services({ me: granted, timeline: [publication] });

        made.state.known[publication.did!] = publication;
        made.state.targets[publication.did!] = CONTINUED;
        made.state.unanchored[CONTINUED] = {
            versionId: 'op-continued',
            memeplex: { kind: 'post', author: ALICE, grant: 'did:cid:grant', text: 'Edited in another browser.' } as NonNullable<Publication['memeplex']>,
        };
        render(<App api={made.api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        expect(await screen.findByText('Edited in another browser.')).toBeTruthy();
        expect(made.api.target).toHaveBeenCalledWith(publication.did);
        expect(JSON.parse(localStorage.getItem(`memepool.continued.${ALICE}`)!)).toStrictEqual({ [publication.did!]: CONTINUED });

        // The editor starts from the edit that waits, and the service changes that continuation.
        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        expect((screen.getByLabelText('Edit') as HTMLTextAreaElement).value).toBe('Edited in another browser.');
    });

    it('puts away a kept continuation when the service says a change goes to the head', async () => {
        localStorage.setItem(`memepool.continued.${ALICE}`, JSON.stringify({ 'did:cid:1': CONTINUED }));
        const publication = theirs();
        const made = services({ me: granted, timeline: [publication] });

        made.state.known[publication.did!] = publication;
        made.state.targets[publication.did!] = publication.did!;
        made.state.states[CONTINUED] = { state: 'pending', registry: 'BTC:mainnet' };
        made.state.unanchored[CONTINUED] = {
            versionId: 'op-continued',
            memeplex: { kind: 'post', author: ALICE, grant: 'did:cid:grant', text: 'No longer changed here.' } as NonNullable<Publication['memeplex']>,
        };
        render(<App api={made.api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await waitFor(() => expect(JSON.parse(localStorage.getItem(`memepool.continued.${ALICE}`)!)).toStrictEqual({}));
        expect(await screen.findByText('Held elsewhere.')).toBeTruthy();
        expect(screen.queryByText('No longer changed here.')).toBeNull();
    });

    it('reads the open post again in place when an edit of it is put away, keeping what is being written', async () => {
        localStorage.setItem(`memepool.continued.${ALICE}`, JSON.stringify({ 'did:cid:1': CONTINUED }));
        const publication = theirs();
        const made = services({ me: granted, timeline: [publication] });

        made.state.known[publication.did!] = publication;
        made.state.states[CONTINUED] = { state: 'pending', registry: 'BTC:mainnet' };
        made.state.unanchored[CONTINUED] = {
            versionId: 'op-continued',
            memeplex: { kind: 'post', author: ALICE, grant: 'did:cid:grant', text: 'Mine, lost.' } as NonNullable<Publication['memeplex']>,
        };
        render(<App api={made.api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        expect(await screen.findByText('Mine, lost.')).toBeTruthy();
        await user.type(screen.getByLabelText('Reply'), 'A reply in progress.');

        // Another site continued the post first.
        made.state.states[CONTINUED] = { state: 'none', registry: 'BTC:mainnet' };
        await user.click(screen.getByRole('button', { name: 'Refresh' }));

        expect(await screen.findByText('Your edit was not published: another site continued this publication first.')).toBeTruthy();
        expect(await screen.findByText('Held elsewhere.')).toBeTruthy();
        expect(screen.queryByText('Mine, lost.')).toBeNull();
        expect((screen.getByLabelText('Reply') as HTMLTextAreaElement).value).toBe('A reply in progress.');
    });

    it('saves an edit of a post held here with no question', async () => {
        const { api, user } = await opened(under(post('did:cid:1', ALICE, 'Held here.'), 'did:cid:grant'));

        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        expect(screen.queryByText(/Changing it here continues it/)).toBeNull();
        await user.type(screen.getByLabelText('Edit'), ' More.');
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
        expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it('says the post is held under the user\'s own key where it names no grant', async () => {
        const own = post('did:cid:1', ALICE, 'Under my key.');
        const { user } = await opened({ ...own, memeplex: { ...own.memeplex!, grant: undefined } });

        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        await user.type(screen.getByLabelText('Edit'), ' More.');
        await user.click(screen.getByRole('button', { name: 'Save' }));

        expect((await screen.findByRole('alertdialog')).textContent)
            .toContain('This post is held under your own key. Saving continues it here, under your grant to this site, and it can no longer be changed under your own key.');
    });

    it('offers no Edit or Withdraw where the user\'s grant does not allow the kind', async () => {
        const { user } = await opened(theirs(), { ...granted, actions: ['memeplex:reply'] });

        await screen.findByLabelText('Reply');
        await new Promise(resolve => setTimeout(resolve, 200));
        expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
        expect(await offered(user)).not.toContain('Withdraw');
    });

    it('asks before withdrawing, sends nothing on Cancel, and withdraws on Continue', async () => {
        const { api, user } = await opened();

        vi.mocked(api.withdraw).mockResolvedValue(CONTINUED);
        await choose(user, 'Withdraw');

        let asking = await screen.findByRole('alertdialog', { name: 'Withdraw this publication' });

        expect(asking.textContent).toContain('This post is held by another site. Withdrawing continues it here, under your grant to this site, and then withdraws it.');
        expect(api.withdraw).not.toHaveBeenCalled();
        await user.click(within(asking).getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('alertdialog')).toBeNull();
        expect(api.withdraw).not.toHaveBeenCalled();

        await choose(user, 'Withdraw');
        asking = await screen.findByRole('alertdialog', { name: 'Withdraw this publication' });
        await user.click(within(asking).getByRole('button', { name: 'Continue' }));
        await waitFor(() => expect(api.withdraw).toHaveBeenCalledWith('did:cid:1'));
        expect(await screen.findByRole('heading', { name: /Timeline/ })).toBeTruthy();
        expect(screen.queryByText('Held elsewhere.')).toBeNull();
        expect(JSON.parse(localStorage.getItem(`memepool.continued.${ALICE}`)!)).toStrictEqual({ 'did:cid:1': CONTINUED });
    });

    it('puts away an edit whose continuation will never count, and tells the user', async () => {
        localStorage.setItem(`memepool.continued.${ALICE}`, JSON.stringify({ 'did:cid:1': CONTINUED }));
        const publication = theirs();
        const made = services({ me: granted, timeline: [publication] });

        made.state.known[publication.did!] = publication;
        made.state.states[CONTINUED] = { state: 'none', registry: 'BTC:mainnet' };
        made.state.unanchored[CONTINUED] = {
            versionId: 'op-continued',
            memeplex: { kind: 'post', author: ALICE, grant: 'did:cid:grant', text: 'Mine, lost.' } as NonNullable<Publication['memeplex']>,
        };
        render(<App api={made.api} />);

        expect(await screen.findByText('Your edit was not published: another site continued this publication first.')).toBeTruthy();
        await waitFor(() => expect(JSON.parse(localStorage.getItem(`memepool.continued.${ALICE}`)!)).toStrictEqual({}));
        await userEvent.setup().click(await toOpen());
        expect(await screen.findByText('Held elsewhere.')).toBeTruthy();
        expect(screen.queryByText('Mine, lost.')).toBeNull();
    });

    it('lets the continuation go once the indexer shows it as the publication\'s head', async () => {
        localStorage.setItem(`memepool.continued.${ALICE}`, JSON.stringify({ 'did:cid:1': CONTINUED }));
        const publication = { ...under(post('did:cid:1', ALICE, 'Continued.'), 'did:cid:grant'), chain: ['did:cid:1', CONTINUED], head: CONTINUED };
        const made = services({ me: granted, timeline: [publication] });

        made.state.known[publication.did!] = publication;
        made.state.states[CONTINUED] = { state: 'published', registry: 'BTC:mainnet' };
        render(<App api={made.api} />);

        await waitFor(() => expect(JSON.parse(localStorage.getItem(`memepool.continued.${ALICE}`)!)).toStrictEqual({}));
    });
});

describe('an article', () => {
    const BODY = '# On DIDs\n\nEvery post is one.\n';
    const article = (did: string, author = ALICE): Publication => under({
        ...post(did, author, ''),
        memeplex: { kind: 'post', author, title: 'On DIDs', summary: 'A summary.', content: { cid: 'bafkreibody', type: 'text/markdown', bytes: BODY.length }, v: 1 },
    }, 'did:cid:grant');

    // An article is listed on the timeline's Articles tab.
    beforeEach(() => window.history.replaceState(null, '', '/articles'));

    it('is written with a title, a subtitle if the writer gives one, and a body, which the service is sent to store', async () => {
        const { api, state } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Write an article' }));
        expect((screen.getByRole('button', { name: 'Publish article' }) as HTMLButtonElement).disabled).toBe(true);
        await user.type(screen.getByLabelText('Title'), 'On DIDs');
        // A writer is asked for no summary: that is a paper's.
        expect(screen.queryByLabelText('Summary')).toBeNull();
        await user.type(screen.getByLabelText('Subtitle'), ' What they are for. ');
        await user.type(screen.getByLabelText('Article'), 'Every post is one.');
        await user.click(screen.getByRole('button', { name: 'Publish article' }));

        await waitFor(() => expect(state.published).toStrictEqual([
            { kind: 'post', title: 'On DIDs', subtitle: 'What they are for.', body: 'Every post is one.' },
        ]));
        // What waits to be anchored has the subtitle the preview showed, and keeps it when the page is read anew.
        const waiting = (await screen.findByRole('heading', { name: 'On DIDs' })).closest('article') as HTMLElement;
        expect(within(waiting).getByText('What they are for.').className).toBe('subtitle');
        expect(JSON.parse(localStorage.getItem(`memepool.waiting.${ALICE}`)!)).toMatchObject([{ title: 'On DIDs', subtitle: 'What they are for.' }]);
        state.states[JSON.parse(localStorage.getItem(`memepool.waiting.${ALICE}`)!)[0].did] = { state: 'pending', registry: 'BTC:mainnet' };
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(waiting.querySelector('header')!.title).toBe('Waiting to be anchored on BTC:mainnet'));
        expect(within(waiting).getByText('What they are for.')).toBeTruthy();
        // Waiting to be anchored, under its title, and the short form is back.
        expect((await screen.findByRole('heading', { name: 'On DIDs' })).closest('article')!.querySelector('header')!.title).toBe('Waiting to be anchored on BTC:mainnet');
        expect(screen.getByLabelText('Post')).toBeTruthy();
    });

    it('is written with no subtitle, and then has none', async () => {
        const { api, state } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Write an article' }));
        await user.type(screen.getByLabelText('Title'), 'On DIDs');
        await user.type(screen.getByLabelText('Article'), 'Every post is one.');
        await user.click(screen.getByRole('button', { name: 'Publish article' }));

        await waitFor(() => expect(state.published).toStrictEqual([{ kind: 'post', title: 'On DIDs', body: 'Every post is one.' }]));
    });

    it('is shown with its subtitle under its title, in a timeline and where it is quoted', async () => {
        const titled: Publication = { ...post('did:cid:1', ALICE, ''), memeplex: { kind: 'post', author: ALICE, title: 'On DIDs', subtitle: 'What they are for.', content: { cid: 'bafkreibody', type: 'text/markdown', bytes: 4 } } };
        const { api } = services({ me: granted, timeline: [titled] });
        render(<App api={api} />);

        const entry = (await screen.findByRole('heading', { name: 'On DIDs' })).closest('article')!;
        const subtitle = within(entry).getByText('What they are for.');

        expect(subtitle.className).toBe('subtitle');
        // Under the title, and above what says to open it.
        expect(entry.querySelector('h3')!.nextElementSibling).toBe(subtitle);
        expect(within(entry).getByText('Open it to read the full text.')).toBeTruthy();
    });

    it('has its subtitle changed, added and taken away by an edit, and keeps a summary it was given', async () => {
        const first: Publication = under({
            ...post('did:cid:1', ALICE, ''),
            memeplex: { kind: 'post', author: ALICE, title: 'On DIDs', subtitle: 'What they are for.', summary: 'An old summary.', content: { cid: 'bafkreibody', type: 'text/markdown', bytes: BODY.length }, v: 1 },
        }, 'did:cid:grant');
        const { api, state } = services({ me: granted, timeline: [first] });
        state.bodies.bafkreibody = BODY;
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        await waitFor(() => expect((screen.getByLabelText('Article') as HTMLTextAreaElement).value).toBe(BODY));
        expect((screen.getByLabelText('Subtitle') as HTMLInputElement).value).toBe('What they are for.');
        // An article that was given a summary keeps the place to change it.
        expect((screen.getByLabelText('Summary') as HTMLTextAreaElement).value).toBe('An old summary.');

        await user.clear(screen.getByLabelText('Subtitle'));
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(state.edited).toHaveLength(1));
        expect(state.edited[0].object).not.toHaveProperty('subtitle');
        expect(state.edited[0].object).toMatchObject({ title: 'On DIDs', summary: 'An old summary.' });
    });

    it('shows a waiting article\'s title as it was written, and a waiting post\'s text as Markdown', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.type(await screen.findByLabelText('Post'), 'A **bold** post.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        expect((await screen.findByText('bold')).tagName).toBe('STRONG');

        await user.click(screen.getByRole('button', { name: 'Write an article' }));
        await user.type(screen.getByLabelText('Title'), '**Important**');
        await user.type(screen.getByLabelText('Article'), 'The body.');
        await user.click(screen.getByRole('button', { name: 'Publish article' }));

        expect(await screen.findByRole('heading', { name: '**Important**' })).toBeTruthy();
    });

    it('keeps what was written when the service refuses it, and leaves when cancelled', async () => {
        const { api } = services({ me: granted });
        vi.mocked(api.publish).mockRejectedValue(new ApiError(400, 'a body may be 200000 bytes, and this is 200001'));
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Write an article' }));
        await user.type(screen.getByLabelText('Title'), 'On DIDs');
        await user.type(screen.getByLabelText('Article'), 'Too much.');
        await user.click(screen.getByRole('button', { name: 'Publish article' }));

        expect((await screen.findByRole('alert')).textContent).toMatch(/a body may be 200000 bytes/);
        expect((screen.getByLabelText('Article') as HTMLTextAreaElement).value).toBe('Too much.');
        await user.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(screen.getByLabelText('Post')).toBeTruthy();
    });

    it('is read in full when it is opened', async () => {
        const { api, state } = services({ me: granted, timeline: [article('did:cid:1')] });
        state.bodies.bafkreibody = BODY;
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());

        expect(await screen.findByText(/Every post is one\./)).toBeTruthy();
        // The body asked for is that of the version shown.
        expect(api.body).toHaveBeenCalledWith('bafkreibody');
        expect(screen.getByText('A summary.')).toBeTruthy();
    });

    it('says so when the node does not have the body, or it could not be read', async () => {
        const { api } = services({ me: granted, timeline: [article('did:cid:1', BOB)] });
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        expect(await screen.findByText('The full text is not on this node.')).toBeTruthy();

        vi.mocked(api.body).mockRejectedValue(new ApiError(502, 'the node does not have the body'));
        await user.click(screen.getByRole('button', { name: 'Back' }));
        await user.click(await toOpen());
        expect((await screen.findByRole('alert')).textContent).toMatch(/could not be read: the node does not have the body/);
        localStorage.clear();
    });

    it('is published with when and where it first appeared, where the writer says, and with an https address only', async () => {
        const { api, state } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Write an article' }));
        await user.type(screen.getByLabelText('Title'), 'A title');
        await user.type(screen.getByLabelText('Article'), 'A body.');
        const publish = screen.getByRole('button', { name: 'Publish article' }) as HTMLButtonElement;

        // Both are left empty by a work that is new.
        expect(publish.disabled).toBe(false);
        fireEvent.change(screen.getByLabelText('First published'), { target: { value: '2019-03-12' } });
        await user.type(screen.getByLabelText('Original'), 'http://example.org/a-title');
        expect(screen.getByText('The original is an https address, with no spaces.')).toBeTruthy();
        expect(publish.disabled).toBe(true);

        await user.clear(screen.getByLabelText('Original'));
        await user.type(screen.getByLabelText('Original'), ' https://example.org/a-title ');
        expect(publish.disabled).toBe(false);
        await user.click(publish);

        await waitFor(() => expect(state.published).toStrictEqual([
            { kind: 'post', title: 'A title', body: 'A body.', firstPublished: '2019-03-12', original: 'https://example.org/a-title' },
        ]));
    });

    it('says when and where it first appeared as its author\'s claim, and follows no address but an https one', async () => {
        const first = (did: string, more: Record<string, unknown>): Publication => ({ ...article(did), memeplex: { ...article(did).memeplex!, ...more } });
        const { api } = services({ me: granted, timeline: [
            first('did:cid:1', { title: 'Both', firstPublished: '2019-03-12', original: 'https://example.org/a-title' }),
            first('did:cid:2', { title: 'A day', firstPublished: '2020-02-29' }),
            first('did:cid:3', { title: 'A place', original: 'https://example.org/elsewhere' }),
            first('did:cid:4', { title: 'A script', firstPublished: '2019-02-30x', original: ['javascript', 'alert(1)'].join(':') }),
            first('did:cid:5', { title: 'Neither' }),
            first('did:cid:6', { title: 'Long ago', firstPublished: '0099-03-12' }),
            first('did:cid:7', { title: 'No such day', firstPublished: '2019-02-30' }),
            first('did:cid:8', { title: 'Long', original: `https://example.org/${'🙂'.repeat(1900)}` }),
            first('did:cid:9', { title: 'Too long', original: `https://example.org/${'a'.repeat(1981)}` }),
            first('did:cid:10', { title: 'No address', original: 'https://:80' }),
        ] });
        render(<App api={api} />);

        const of = async (title: string) => (await screen.findByText(title)).closest('article')!.querySelector('.first');
        const both = (await of('Both'))!;

        expect(both.textContent).toMatch(/^First published .*2019.* · original$/);
        expect(both.textContent).toMatch(/12/);
        const link = both.querySelector('a')!;

        expect(link.getAttribute('href')).toBe('https://example.org/a-title');
        expect(link.getAttribute('rel')).toBe('noreferrer noopener');
        expect(within(both as HTMLElement).getByRole('link', { name: 'original publication' })).toBe(link);
        // A day alone, and a place alone.
        expect((await of('A day'))!.textContent).toMatch(/^First published .*29.*2020|^First published .*2020/);
        expect((await of('A day'))!.querySelector('a')).toBeNull();
        expect((await of('A place'))!.textContent).toBe('First published elsewhere · original');
        // What is no date and no https address is not shown, and nothing is said of a work that says nothing.
        expect(await of('A script')).toBeNull();
        expect(await of('Neither')).toBeNull();
        // A year is the one written, and a day that is none is not shown as another.
        expect((await of('Long ago'))!.textContent).toMatch(/\b0*99\b/);
        expect((await of('Long ago'))!.textContent).not.toMatch(/1999/);
        expect(await of('No such day')).toBeNull();
        // An address is as long as the protocol counts it, in code points.
        expect((await of('Long'))!.querySelector('a')).not.toBeNull();
        expect(await of('Too long')).toBeNull();
        // What has the shape and is no address a browser can open is no link.
        expect(await of('No address')).toBeNull();
        expect(document.querySelector('a[href^="javascript"]')).toBeNull();
    });

    it('has when and where it first appeared changed, and taken off, by an edit', async () => {
        const was = { ...article('did:cid:1'), memeplex: { ...article('did:cid:1').memeplex!, firstPublished: '2019-03-12', original: 'https://example.org/a-title' } };
        const { api, state } = services({ me: granted, timeline: [was] });
        state.bodies.bafkreibody = BODY;
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        await waitFor(() => expect((screen.getByLabelText('Article') as HTMLTextAreaElement).value).toBe(BODY));
        expect((screen.getByLabelText('First published') as HTMLInputElement).value).toBe('2019-03-12');
        expect((screen.getByLabelText('Original') as HTMLInputElement).value).toBe('https://example.org/a-title');
        expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);

        fireEvent.change(screen.getByLabelText('First published'), { target: { value: '2018-01-02' } });
        await user.clear(screen.getByLabelText('Original'));
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(state.edited).toHaveLength(1));
        expect(state.edited[0].object.firstPublished).toBe('2018-01-02');
        expect('original' in state.edited[0].object).toBe(false);
    });

    it('is edited with its body, and sends the body only when it has changed', async () => {
        const { api, state } = services({ me: granted, timeline: [article('did:cid:1')] });
        state.bodies.bafkreibody = BODY;
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        await waitFor(() => expect((screen.getByLabelText('Article') as HTMLTextAreaElement).value).toBe(BODY));
        expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);

        await user.clear(screen.getByLabelText('Title'));
        await user.type(screen.getByLabelText('Title'), 'On every DID');
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(state.edited).toStrictEqual([{
            did: 'did:cid:1',
            object: { kind: 'post', title: 'On every DID', summary: 'A summary.', content: { cid: 'bafkreibody', type: 'text/markdown', bytes: BODY.length } },
        }]));
    });

    it('sends a changed body for the service to store, in place of the reference', async () => {
        const { api, state } = services({ me: granted, timeline: [article('did:cid:1')] });
        state.bodies.bafkreibody = BODY;
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        await waitFor(() => expect((screen.getByLabelText('Article') as HTMLTextAreaElement).value).toBe(BODY));
        await user.type(screen.getByLabelText('Article'), 'More.');
        await user.clear(screen.getByLabelText('Summary'));
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(state.edited).toStrictEqual([{
            did: 'did:cid:1', object: { kind: 'post', title: 'On DIDs', body: `${BODY}More.` },
        }]));
    });

    it('reads the body again when another version is shown, and lets it be edited again', async () => {
        const first = article('did:cid:1');
        const services_ = services({ me: granted, timeline: [first] });
        const { api, state } = services_;
        state.bodies.bafkreibody = BODY;
        nodeTakesEdits(services_);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        expect(await screen.findByText(/Every post is one\./)).toBeTruthy();
        await user.click(screen.getByRole('button', { name: 'Edit' }));
        await waitFor(() => expect((screen.getByLabelText('Article') as HTMLTextAreaElement).value).toBe(BODY));
        await user.clear(screen.getByLabelText('Summary'));
        await user.clear(screen.getByLabelText('Article'));
        await user.type(screen.getByLabelText('Article'), 'Rewritten.');
        await user.click(screen.getByRole('button', { name: 'Save' }));

        // Not anchored: the author is shown the pending version, with its body, and may edit it.
        await waitFor(() => expect(editWaits()).not.toBeNull());
        expect(await screen.findByText('Rewritten.')).toBeTruthy();
        expect(screen.queryByText(/Every post is one\./)).toBeNull();
        expect(await screen.findByRole('button', { name: 'Edit' })).toBeTruthy();

        vi.mocked(api.publication).mockResolvedValue({
            ...first, current: 1,
            versions: [...first.versions, { opid: 'op-edit-1', type: 'update', outcome: 'attributed', position: { block: 2, time: '2026-11-22T12:00:00Z' } }],
            memeplex: state.unanchored['did:cid:1'].memeplex,
        });
        await user.click(screen.getByRole('button', { name: 'Refresh' }));

        expect(await screen.findByText('Rewritten.')).toBeTruthy();
        await waitFor(() => expect(editWaits()).toBeNull());
        expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy();
    });

    it('starts an edit again from another version that a refresh shows, and keeps a paper\'s summary when it is emptied', async () => {
        const paper = under({
            ...post('did:cid:1', ALICE, ''),
            memeplex: { kind: 'paper', author: ALICE, title: 'On DIDs', summary: 'A summary.', authors: [ALICE], content: { cid: 'bafkreibody', type: 'text/markdown', bytes: BODY.length }, v: 1 },
        }, 'did:cid:grant');
        const { api, state } = services({ me: granted, timeline: [paper] });
        state.bodies.bafkreibody = BODY;
        state.bodies.bafkreisecond = 'Rewritten elsewhere.';
        window.history.replaceState(null, '', '/papers');
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        await waitFor(() => expect((screen.getByLabelText('Article') as HTMLTextAreaElement).value).toBe(BODY));
        await user.type(screen.getByLabelText('Article'), 'Not to be saved over what was not seen.');

        // Changed from another device while the editor is open: the node and the indexer both have the new version.
        const second = { ...paper.memeplex!, title: 'On every DID', content: { cid: 'bafkreisecond', type: 'text/markdown', bytes: 20 } };
        vi.mocked(api.publication).mockResolvedValue({
            ...paper, current: 1,
            versions: [...paper.versions, { opid: 'op-second', type: 'update', outcome: 'attributed', position: { block: 2, time: '2026-11-22T12:00:00Z' } }],
            memeplex: second,
        });
        state.unanchored['did:cid:1'] = { versionId: 'op-second', memeplex: second };
        await user.click(screen.getByRole('button', { name: 'Refresh' }));

        await waitFor(() => expect((screen.getByLabelText('Article') as HTMLTextAreaElement).value).toBe('Rewritten elsewhere.'));
        expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('On every DID');
        // What was typed against the earlier version is offered, and the editor waits until the user decides.
        expect((screen.getByLabelText('Summary') as HTMLTextAreaElement).disabled).toBe(true);
        await user.click(screen.getByRole('button', { name: 'Discard it' }));

        await user.clear(screen.getByLabelText('Summary'));
        await user.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(state.edited).toStrictEqual([{
            did: 'did:cid:1',
            object: { kind: 'paper', title: 'On every DID', summary: '', authors: [ALICE], content: { cid: 'bafkreisecond', type: 'text/markdown', bytes: 20 } },
        }]));
    });

    it('cannot be changed here when the node does not have its body', async () => {
        const { api, state } = services({ me: granted, timeline: [article('did:cid:1')] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.click(await screen.findByRole('button', { name: 'Edit' }));

        expect((await screen.findByRole('alert')).textContent).toMatch(/full text is not on this node/);
        expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
        expect(state.edited).toStrictEqual([]);
    });
});

describe('a paper', () => {
    const CAROL = 'did:cid:bagaaieracarolcarolcarolcarolcarolcarolcarolcarolcarolcarol';
    const paper = (more: Partial<Publication> = {}): Publication => ({
        ...post('did:cid:9', BOB, ''),
        memeplex: {
            kind: 'paper', author: BOB, title: 'Convergent Replay', summary: 'We show that nodes agree.',
            authors: [BOB, ALICE, CAROL], content: { cid: 'bafypaper', type: 'text/markdown', bytes: 20 },
        },
        ...more,
    });

    // A paper is listed on the timeline's Papers tab.
    beforeEach(() => window.history.replaceState(null, '', '/papers'));

    it('reads the DIDs written as coauthors, and says what among them is none', () => {
        expect(coauthorsIn(`${BOB}\n ${CAROL}, ${BOB}`)).toStrictEqual({ dids: [BOB, CAROL], others: [] });
        expect(coauthorsIn(`${BOB} bob@example.org not-a-did`)).toStrictEqual({ dids: [BOB], others: ['bob@example.org', 'not-a-did'] });
        expect(coauthorsIn('  \n ')).toStrictEqual({ dids: [], others: [] });
    });

    it('is written with an abstract and its coauthors, and published with the reader as its first author', async () => {
        const { api, state } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Write a paper' }));
        await user.type(screen.getByLabelText('Title'), 'Convergent Replay');
        await user.type(screen.getByLabelText('Paper'), 'The full text.');
        // A paper has an abstract.
        expect((screen.getByRole('button', { name: 'Publish paper' }) as HTMLButtonElement).disabled).toBe(true);
        await user.type(screen.getByLabelText('Abstract'), 'We show that nodes agree.');

        // What is no DID is said, and nothing is published with it.
        await user.type(screen.getByLabelText('Coauthors'), 'bob');
        expect((await screen.findByRole('alert')).textContent).toBe('Not a DID: bob');
        expect((screen.getByRole('button', { name: 'Publish paper' }) as HTMLButtonElement).disabled).toBe(true);
        await user.clear(screen.getByLabelText('Coauthors'));
        fireEvent.change(screen.getByLabelText('Coauthors'), { target: { value: `${BOB}\n${ALICE}\n${BOB}` } });
        expect(screen.getByText(/listed by you until they confirm it/)).toBeTruthy();

        await user.click(screen.getByRole('button', { name: 'Publish paper' }));

        await waitFor(() => expect(state.published).toStrictEqual([{
            kind: 'paper', title: 'Convergent Replay', body: 'The full text.', summary: 'We show that nodes agree.',
            // The reader once, and first, however the list was written.
            authors: [ALICE, BOB],
        }]));
        // It waits to be anchored as an article does, under its title.
        expect(await screen.findByText('Convergent Replay')).toBeTruthy();
        expect(screen.getByLabelText('Post')).toBeTruthy();
    });

    it('is not what an article is written as, which has no abstract and no coauthors', async () => {
        const { api, state } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Write an article' }));
        expect(screen.queryByLabelText('Abstract')).toBeNull();
        expect(screen.queryByLabelText('Coauthors')).toBeNull();
        await user.type(screen.getByLabelText('Title'), 'On DIDs');
        await user.type(screen.getByLabelText('Article'), 'Words.');
        await user.click(screen.getByRole('button', { name: 'Publish article' }));

        await waitFor(() => expect(state.published).toStrictEqual([{ kind: 'post', title: 'On DIDs', body: 'Words.' }]));
    });

    it('lists who wrote it, and how each coauthor stands once it is open', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: { did: CAROL }, timeline: [paper()] });
        state.bodies.bafypaper = 'The full text.';
        state.coauthors['did:cid:9'] = [{ did: ALICE, status: 'confirmed' }, { did: CAROL, status: 'listed' }];
        state.people = { [BOB]: { name: 'Bob B.' }, [ALICE]: { name: 'Alice A.' } };
        render(<App api={api} />);
        const user = userEvent.setup();

        // In a list its authors are named, and nothing is asked about how they stand.
        const listed = (await screen.findByText('Convergent Replay')).closest('article')!;

        expect(await within(listed).findByText('Alice A.')).toBeTruthy();
        expect(within(listed).getByText('We show that nodes agree.')).toBeTruthy();
        expect(api.coauthors).not.toHaveBeenCalled();
        expect(within(listed).queryByText(/confirmed|listed by the publisher/)).toBeNull();

        await user.click(listed);
        const authors = await waitFor(() => document.querySelector('.authors') as HTMLElement);

        expect(await within(authors).findByText('confirmed')).toBeTruthy();
        expect(within(authors).getByText('listed by the publisher')).toBeTruthy();
        expect(api.coauthors).toHaveBeenCalledWith('did:cid:9');
        // Its publisher is its author, and is not one who confirms.
        expect(within(authors).getAllByRole('listitem')).toHaveLength(3);
        expect(await screen.findByText('The full text.')).toBeTruthy();
    });

    it('is confirmed by a reader it lists, of the revision shown, and not by one it does not or who has', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [paper()] });
        state.coauthors['did:cid:9'] = [{ did: ALICE, status: 'listed' }, { did: CAROL, status: 'listed' }];
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        expect(await screen.findByText(/This paper lists you as a coauthor/)).toBeTruthy();
        await user.click(screen.getByRole('button', { name: 'Confirm this revision' }));

        await waitFor(() => expect(state.published).toStrictEqual([{ kind: 'tag', target: 'did:cid:9', targetVersion: 'op-did:cid:9', tag: 'coauthor' }]));
        await waitFor(() => expect(document.querySelector('.authors [title="Waiting to be anchored"]')?.textContent).toBe(' confirmed'));
        expect(screen.queryByRole('button', { name: 'Confirm this revision' })).toBeNull();

        // One who confirmed an earlier revision is told so, and one who has confirmed this is asked nothing.
        // A reader with no confirmation that waits in this browser.
        cleanup();
        window.history.replaceState(null, '', '/papers');
        localStorage.removeItem(`memepool.responding.${ALICE}`);
        state.coauthors['did:cid:9'] = [{ did: ALICE, status: 'confirmed-other' }];
        render(<App api={api} />);
        await user.click(await toOpen());
        expect(await screen.findByText(/You confirmed an earlier revision/)).toBeTruthy();

        cleanup();

        window.history.replaceState(null, '', '/papers');
        state.coauthors['did:cid:9'] = [{ did: ALICE, status: 'confirmed' }];
        render(<App api={api} />);
        await user.click(await toOpen());
        await screen.findByText('confirmed');
        expect(screen.queryByRole('button', { name: 'Confirm this revision' })).toBeNull();
    });

    it('shows the reader as confirmed when they confirm, with nothing said of it but a tooltip, until the indexer shows it', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [paper()] });
        state.coauthors['did:cid:9'] = [{ did: ALICE, status: 'listed' }];
        const view = render(<App api={api} />);
        const user = userEvent.setup();
        const mine = () => within(within(document.querySelector('.authors') as HTMLElement).getByTitle(ALICE).closest('li')!);

        await user.click(await toOpen());
        await user.click(await screen.findByRole('button', { name: 'Confirm this revision' }));
        expect(mine().getByText('confirmed').title).toBe('Waiting to be anchored');
        expect(screen.queryByRole('button', { name: 'Confirm this revision' })).toBeNull();
        expect(pageText()).not.toMatch(/waiting to be anchored/i);

        // As it is after a reload.
        await waitFor(() => expect(state.published).toHaveLength(1));
        view.unmount();
        window.history.replaceState(null, '', '/papers');
        render(<App api={api} />);
        await user.click(await toOpen());
        expect((await waitFor(() => mine().getByText('confirmed'))).title).toBe('Waiting to be anchored');

        // The view of coauthors names no publication, so nothing says when it was anchored.
        state.coauthors['did:cid:9'] = [{ did: ALICE, status: 'confirmed' }];
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(mine().getByText('confirmed').title).toBe(''));
        expect(JSON.parse(localStorage.getItem(`memepool.responding.${ALICE}`)!)).toStrictEqual([]);
    });

    it('does not show the reader as confirmed once they take a confirmation back, though the indexer shows it before the withdrawal', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [paper()] });
        state.coauthors['did:cid:9'] = [{ did: ALICE, status: 'listed' }];
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.click(await screen.findByRole('button', { name: 'Confirm this revision' }));
        await user.click(await screen.findByRole('button', { name: named('Remove tag coauthor') }));
        await waitFor(() => expect(api.withdraw).toHaveBeenCalledWith('did:cid:new1'));
        expect(await screen.findByRole('button', { name: 'Confirm this revision' })).toBeTruthy();

        // Its creation was anchored a batch before its withdrawal.
        state.coauthors['did:cid:9'] = [{ did: ALICE, status: 'confirmed' }];
        const asked = vi.mocked(api.coauthors).mock.calls.length;
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(vi.mocked(api.coauthors).mock.calls.length).toBeGreaterThan(asked));
        const hers = () => within(document.querySelector('.authors') as HTMLElement).getByTitle(ALICE).closest('li')!;
        await waitFor(() => expect(hers().textContent).toContain('listed by the publisher'));
        expect(screen.getByRole('button', { name: 'Confirm this revision' })).toBeTruthy();
        expect(within(document.querySelector('.authors') as HTMLElement).queryByText('confirmed')).toBeNull();
    });

    it('does not show the reader as confirmed once they take back a confirmation the indexer shows', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [paper()] });
        state.coauthors['did:cid:9'] = [{ did: ALICE, status: 'confirmed' }];
        state.responses = { boosts: [], tags: [{ tag: 'coauthor', authors: [ALICE], applied: [{ did: 'did:cid:c1', author: ALICE, grant: 'did:cid:grant', version: 'op-did:cid:9' }] }] };
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.click(await screen.findByRole('button', { name: named('Remove tag coauthor') }));
        expect(await screen.findByRole('button', { name: 'Confirm this revision' })).toBeTruthy();
    });

    it('does not show the reader as confirmed after a reload, once they take back a confirmation the indexer shows', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [paper()] });
        state.coauthors['did:cid:9'] = [{ did: ALICE, status: 'confirmed' }];
        state.responses = { boosts: [], tags: [{ tag: 'coauthor', authors: [ALICE], applied: [{ did: 'did:cid:c1', author: ALICE, grant: 'did:cid:grant', version: 'op-did:cid:9' }] }] };
        const view = render(<App api={api} />);
        const user = userEvent.setup();
        const hers = () => within(document.querySelector('.authors') as HTMLElement).getByTitle(ALICE).closest('li')!;

        await user.click(await toOpen());
        await user.click(await screen.findByRole('button', { name: named('Remove tag coauthor') }));
        await waitFor(() => expect(api.withdraw).toHaveBeenCalledWith('did:cid:c1'));
        view.unmount();
        window.history.replaceState(null, '', '/papers');

        render(<App api={api} />);
        await user.click(await toOpen());
        expect(await screen.findByRole('button', { name: 'Confirm this revision' })).toBeTruthy();
        await waitFor(() => expect(hers().textContent).toContain('listed by the publisher'));
    });

    it('reads how coauthors stand anew when the paper is, and asks of another revision what it asked of the last', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [paper()] });
        state.coauthors['did:cid:9'] = [{ did: ALICE, status: 'listed' }];
        state.known['did:cid:9'] = paper();
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.click(await screen.findByRole('button', { name: 'Confirm this revision' }));
        await waitFor(() => expect(document.querySelector('.authors [title="Waiting to be anchored"]')).not.toBeNull());

        // The confirmation is anchored, with the paper as it was: it waits no more.
        state.coauthors['did:cid:9'] = [{ did: ALICE, status: 'confirmed' }];
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(document.querySelector('.authors [title="Waiting to be anchored"]')).toBeNull());
        expect(await screen.findByText('confirmed')).toBeTruthy();

        // The reader takes it back, and is asked once more, with nothing said to be waiting.
        state.coauthors['did:cid:9'] = [{ did: ALICE, status: 'listed' }];
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        expect(await screen.findByRole('button', { name: 'Confirm this revision' })).toBeTruthy();
        expect(document.querySelector('.authors [title="Waiting to be anchored"]')).toBeNull();

        // Its publisher revises it. What was confirmed was the revision before.
        state.known['did:cid:9'] = paper({
            current: 1,
            versions: [...paper().versions, { opid: 'op-revised', type: 'update', outcome: 'attributed', position: { block: 2, time: '2026-11-22T12:00:00Z' } }],
        });
        state.coauthors['did:cid:9'] = [{ did: ALICE, status: 'confirmed-other' }];
        await user.click(screen.getByRole('button', { name: 'Refresh' }));

        expect(await screen.findByText(/You confirmed an earlier revision/)).toBeTruthy();
        await user.click(screen.getByRole('button', { name: 'Confirm this revision' }));
        await waitFor(() => expect(state.published.slice(-1)[0]).toStrictEqual({ kind: 'tag', target: 'did:cid:9', targetVersion: 'op-revised', tag: 'coauthor' }));
    });

    it('is published with the PDF and the source chosen for it, which the service stores when they are chosen', async () => {
        const { api, state } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();
        const pdf = new File([new Uint8Array(2048)], 'replay.pdf', { type: 'application/pdf' });
        const tex = new File(['\\documentclass{article}'], 'replay.tex', { type: '' });

        await user.click(await screen.findByRole('button', { name: 'Write a paper' }));
        await user.type(screen.getByLabelText('Title'), 'Convergent Replay');
        await user.type(screen.getByLabelText('Abstract'), 'We show that nodes agree.');
        await user.type(screen.getByLabelText('Paper'), 'The full text.');
        await user.upload(screen.getByLabelText('PDF'), pdf);
        await user.upload(screen.getByLabelText('Source'), tex);

        // Each is stored as it is chosen, and named with its size.
        expect(await screen.findByText(/PDF: replay\.pdf \(2 kB\)/)).toBeTruthy();
        expect(await screen.findByText(/Source: replay\.tex/)).toBeTruthy();
        expect(vi.mocked(api.file).mock.calls.map(call => call[0])).toStrictEqual(['pdf', 'source']);

        // One chosen by mistake is taken off, and another chosen.
        await user.click(within(screen.getByText(/Source: replay\.tex/).closest('p')!).getByRole('button', { name: 'Remove' }));
        expect(screen.getByLabelText('Source')).toBeTruthy();

        await user.click(screen.getByRole('button', { name: 'Publish paper' }));
        await waitFor(() => expect(state.published).toStrictEqual([{
            kind: 'paper', title: 'Convergent Replay', body: 'The full text.', summary: 'We show that nodes agree.', authors: [ALICE],
            pdf: { cid: 'bafypdf', type: 'application/pdf', bytes: 2048 },
        }]));
    });

    it('stores no file that is too large, says why one was refused, and waits for one that is being stored', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Write a paper' }));
        await user.type(screen.getByLabelText('Title'), 'T');
        await user.type(screen.getByLabelText('Abstract'), 'A');
        await user.type(screen.getByLabelText('Paper'), 'B');

        const large = new File([''], 'large.pdf', { type: 'application/pdf' });
        Object.defineProperty(large, 'size', { value: 10_000_001 });
        await user.upload(screen.getByLabelText('PDF'), large);
        expect((await screen.findByRole('alert')).textContent).toBe('PDF may be 10 MB at most.');
        expect(api.file).not.toHaveBeenCalled();

        vi.mocked(api.file).mockRejectedValueOnce(new ApiError(400, 'not a PDF'));
        await user.upload(screen.getByLabelText('PDF'), new File(['x'], 'notes.pdf'));
        expect((await screen.findByRole('alert')).textContent).toBe('PDF was not stored: not a PDF');

        // While one is being stored the paper is not published without it.
        let stored!: (file: { cid: string; type: string; bytes: number }) => void;
        vi.mocked(api.file).mockImplementationOnce(() => new Promise(resolve => { stored = resolve; }));
        await user.upload(screen.getByLabelText('PDF'), new File(['x'], 'slow.pdf'));
        expect(await screen.findByText('Storing PDF…')).toBeTruthy();
        expect((screen.getByRole('button', { name: 'Publish paper' }) as HTMLButtonElement).disabled).toBe(true);
        stored({ cid: 'bafyslow', type: 'application/pdf', bytes: 1 });
        await waitFor(() => expect((screen.getByRole('button', { name: 'Publish paper' }) as HTMLButtonElement).disabled).toBe(false));
    });

    it('offers its PDF and its source as downloads once it is open, under its name, and shows neither', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const filed = paper({
            memeplex: {
                ...paper().memeplex!,
                pdf: { cid: 'bafypdf', type: 'application/pdf', bytes: 912_340 },
                source: { cid: 'bafysource', type: 'application/gzip', bytes: 84_112 },
            },
        });
        const { api } = services({ me: granted, timeline: [filed] });
        render(<App api={api} />);
        const user = userEvent.setup();

        // In a list a paper is its title and abstract.
        await screen.findByText('Convergent Replay');
        expect(screen.queryByRole('link', { name: /PDF/ })).toBeNull();

        await user.click((document.querySelector('article.post.opens') as HTMLElement));
        const pdf = await screen.findByRole('link', { name: 'PDF (912 kB)' });
        const source = screen.getByRole('link', { name: 'Source (84 kB)' });

        expect(pdf.getAttribute('href')).toBe('/api/v1/ipfs/stream/bafypdf?filename=convergent-replay.pdf');
        expect(pdf.getAttribute('download')).toBe('convergent-replay.pdf');
        expect(source.getAttribute('download')).toBe('convergent-replay.tar.gz');
        expect(document.querySelector('iframe, embed, object')).toBeNull();
    });

    it('shows its PDF in the page when asked, and reads nothing of it before', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        pdfs.opened = [];
        const filed = paper({ memeplex: { ...paper().memeplex!, pdf: { cid: 'bafypdf', type: 'application/pdf', bytes: 912_340 } } });
        const { api } = services({ me: granted, timeline: [filed] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('Convergent Replay');
        expect(screen.queryByRole('button', { name: /^View/ })).toBeNull();
        await user.click((document.querySelector('article.post.opens') as HTMLElement));
        await user.click(await screen.findByRole('button', { name: 'View convergent-replay.pdf' }));

        expect(await screen.findByRole('img', { name: 'Page 1 of 1' })).toBeTruthy();
        expect(pdfs.opened).toStrictEqual(['/api/v1/ipfs/stream/bafypdf?type=application%2Foctet-stream']);
        expect(screen.getByRole('link', { name: 'PDF (912 kB)' })).toBeTruthy();
        // A click in the PDF does not leave the paper.
        await user.click(screen.getByRole('img', { name: 'Page 1 of 1' }));
        await user.click(screen.getByRole('button', { name: 'Close convergent-replay.pdf' }));

        expect(screen.queryByRole('region', { name: 'convergent-replay.pdf' })).toBeNull();
        expect(screen.getByRole('link', { name: 'PDF (912 kB)' })).toBeTruthy();
    });

    it('offers no download of what a paper says of a file that is none', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const odd = paper({ memeplex: { ...paper().memeplex!, pdf: { cid: '../../version', type: 'application/pdf', bytes: 1 }, source: 'bafysource' } });
        const { api } = services({ me: granted, timeline: [odd] });
        render(<App api={api} />);

        await userEvent.setup().click(await toOpen());
        await screen.findByRole('button', { name: 'Back' });
        await waitFor(() => expect(api.thread).toHaveBeenCalled());
        expect(screen.queryByRole('link', { name: /PDF|Source/ })).toBeNull();
    });

    // A reply that gives a verdict is a review.
    it('is reviewed by a reply that gives a verdict, of the revision shown, and answered by one that gives none', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [paper()] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.type(await screen.findByLabelText('Reply'), 'Section 4 assumes too much.');
        // With no verdict it is a reply.
        expect(screen.getByRole('button', { name: 'Publish' })).toBeTruthy();
        await user.type(screen.getByLabelText('Verdict'), '  minor revisions ');
        await user.click(screen.getByRole('button', { name: 'Publish review' }));

        await waitFor(() => expect(state.published).toStrictEqual([{
            kind: 'reply', target: 'did:cid:9', targetVersion: 'op-did:cid:9', text: 'Section 4 assumes too much.', verdict: 'minor revisions',
        }]));
        // It waits as a reply does, shown as the review it is, and the form is cleared for the next.
        const waiting = (await screen.findByText('Section 4 assumes too much.')).closest('article')!;

        expect(within(waiting).getByText('minor revisions')).toBeTruthy();
        expect(within(waiting).getByText('Review')).toBeTruthy();
        expect((screen.getByLabelText('Verdict') as HTMLInputElement).value).toBe('');

        // Once the service says which chain it waits on, it is still the review it was.
        state.states['did:cid:new1'] = { state: 'pending', registry: 'BTC:mainnet' };
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        const named = (await screen.findByTitle('Waiting to be anchored on BTC:mainnet')).closest('article')!;

        expect(within(named).getByText('minor revisions')).toBeTruthy();
        expect(JSON.parse(localStorage.getItem(`memepool.waiting.${ALICE}`)!)[0]).toMatchObject({ did: 'did:cid:new1', verdict: 'minor revisions', registry: 'BTC:mainnet' });

        await user.type(screen.getByLabelText('Reply'), 'A question, and no review.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        await waitFor(() => expect(state.published[1]).toStrictEqual({
            kind: 'reply', target: 'did:cid:9', targetVersion: 'op-did:cid:9', text: 'A question, and no review.',
        }));
    });

    it('shows a review as one in its thread, and a reply as a reply', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [paper()] });
        const answer = (did: string, text: string, more: Record<string, unknown> = {}) => ({
            depth: 1,
            publication: { ...post(did, CAROL, text), memeplex: { kind: 'reply', author: CAROL, text, target: 'did:cid:9', targetVersion: 'op-did:cid:9', ...more } },
        });
        vi.mocked(api.thread).mockResolvedValue([
            answer('did:cid:r1', 'The argument holds.', { verdict: 'accept' }),
            answer('did:cid:r2', 'Thanks for this.'),
            // A verdict is a stranger's words, and is shown as words.
            answer('did:cid:r3', 'See below.', { verdict: '<b>reject</b>' }),
        ]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        const review = (await screen.findByText('The argument holds.')).closest('article')!;

        expect(within(review).getByText('accept')).toBeTruthy();
        expect(within(review).getByText('Review')).toBeTruthy();
        expect(within(screen.getByText('Thanks for this.').closest('article')!).queryByText('Review')).toBeNull();
        expect(screen.getByText('<b>reject</b>')).toBeTruthy();
        expect(document.querySelector('.verdict b')).toBeNull();
    });

    it('asks for no verdict where what is answered is no paper', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', BOB, 'A post.')] });
        window.history.replaceState(null, '', '/');
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await screen.findByLabelText('Reply');
        expect(screen.queryByLabelText('Verdict')).toBeNull();
    });

    it('asks no reader it does not list, nor one who is not signed in or whose grant allows no tag', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const unlisted = paper({ memeplex: { ...paper().memeplex!, authors: [BOB, CAROL] } });
        const { api, state } = services({ me: granted, timeline: [unlisted] });
        state.coauthors['did:cid:9'] = [{ did: CAROL, status: 'listed' }];
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await screen.findByText('listed by the publisher');
        expect(screen.queryByRole('button', { name: 'Confirm this revision' })).toBeNull();

        cleanup();

        window.history.replaceState(null, '', '/papers');
        const narrowed = services({ me: { ...granted, actions: ['memeplex:post'] }, timeline: [paper()] });
        narrowed.state.coauthors['did:cid:9'] = [{ did: ALICE, status: 'listed' }];
        render(<App api={narrowed.api} />);
        await user.click(await toOpen());
        await screen.findAllByText('listed by the publisher');
        expect(screen.queryByRole('button', { name: 'Confirm this revision' })).toBeNull();
    });

    it('says why a confirmation was refused, and asks once more', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [paper()] });
        state.coauthors['did:cid:9'] = [{ did: ALICE, status: 'listed' }];
        vi.mocked(api.publish).mockRejectedValueOnce(new ApiError(403, 'no grant to publish under'));
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.click(await screen.findByRole('button', { name: 'Confirm this revision' }));

        expect((await screen.findByRole('alert')).textContent).toContain('no grant to publish under');
        expect(screen.getByRole('button', { name: 'Confirm this revision' })).toBeTruthy();
    });
});

describe('the earlier versions of a post', () => {
    const at = (block: number) => ({ block, time: `2026-11-2${block}T12:00:00Z` });
    // A post edited twice, and once more after its grant had ended. That last
    // edit was never attributed, and nothing after one that was not ever is.
    const edited = (): Publication => ({
        state: 'published',
        did: 'did:cid:1',
        current: 2,
        versions: [
            { opid: 'v1', type: 'create', outcome: 'attributed', position: at(1) },
            { opid: 'v2', type: 'update', outcome: 'attributed', position: at(2) },
            { opid: 'v3', type: 'update', outcome: 'attributed', position: at(3) },
            { opid: 'vx', type: 'update', outcome: 'unattributed' },
        ],
        memeplex: { kind: 'post', author: BOB, text: 'As it is.' },
    });
    const then = (text: string, current: number): Publication => ({ ...edited(), current, memeplex: { kind: 'post', author: BOB, text } });
    const answer = (did: string, text: string, version: string, depth = 1, target = 'did:cid:1') => ({
        depth,
        publication: { ...post(did, ALICE, text), memeplex: { kind: 'reply', author: ALICE, text, target, targetVersion: version } },
    });
    const made = (did: string, version: string, more: Record<string, unknown>) =>
        ({ ...post(did, ALICE, ''), memeplex: { kind: 'post', author: ALICE, target: 'did:cid:1', targetVersion: version, ...more } }) as Publication;

    // What is in sight: the latest is put out of sight while an earlier version is looked at.
    const seen = (text: string | RegExp) => screen.queryAllByText(text).filter(each => !each.closest('[hidden]'));
    const labelled = (label: string) => screen.queryAllByLabelText(label).filter(each => !each.closest('[hidden]'));

    async function opened(preferences: Preferences = {}) {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const services_ = services({ me: granted, timeline: [edited()] });

        services_.state.preferences = preferences;

        services_.state.known['did:cid:1'] = edited();
        services_.state.revisions['did:cid:1 v1'] = then('As it was first.', 0);
        services_.state.revisions['did:cid:1 v2'] = then('As it was next.', 1);
        vi.mocked(services_.api.thread).mockResolvedValue([
            answer('did:cid:r1', 'To the first.', 'v1'),
            answer('did:cid:r1a', 'To that answer.', 'op-did:cid:r1', 2, 'did:cid:r1'),
            answer('did:cid:r2', 'To the second.', 'v2'),
            answer('did:cid:r3', 'To the latest.', 'v3'),
        ]);
        services_.state.responses = {
            boosts: [made('did:cid:b1', 'v1', {}), made('did:cid:b3', 'v3', {})],
            tags: [
                { tag: 'draft', authors: [ALICE], applied: [{ did: 'did:cid:t1', author: ALICE, grant: 'did:cid:grant', version: 'v1' }] },
                { tag: 'final', authors: [ALICE], applied: [{ did: 'did:cid:t3', author: ALICE, grant: 'did:cid:grant', version: 'v3' }] },
            ],
        };
        render(<App api={services_.api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await screen.findByLabelText('Version');

        return { ...services_, user };
    }

    it('are what was made of the post at one of them, of all that was made of it', () => {
        const all: Responses = {
            boosts: [made('did:cid:b1', 'v1', {}), made('did:cid:b3', 'v3', {})],
            tags: [
                { tag: 'a', authors: [ALICE, BOB], applied: [{ did: 'did:cid:t1', author: ALICE, grant: 'g', version: 'v1' }, { did: 'did:cid:t2', author: BOB, grant: 'g', version: 'v3' }] },
                { tag: 'b', authors: [ALICE], applied: [{ did: 'did:cid:t3', author: ALICE, grant: 'g', version: 'v3' }] },
                // A view that does not say which version tells nothing of one.
                { tag: 'c', authors: [ALICE] },
            ],
        };
        const first = responsesAt(all, 'v1');

        expect(first.boosts.map(each => each.did)).toStrictEqual(['did:cid:b1']);
        expect(first.tags).toStrictEqual([{ tag: 'a', authors: [ALICE], applied: [{ did: 'did:cid:t1', author: ALICE, grant: 'g', version: 'v1' }] }]);
        expect(responsesAt(all, 'v2')).toStrictEqual({ boosts: [], tags: [] });
    });

    it('open with only the responses to the latest version where the user prefers it, and an earlier version still opens with only its own', async () => {
        const { user } = await opened({ onlyThisVersion: true });
        const only = () => screen.getByLabelText('Only responses to this version') as HTMLInputElement;

        expect(only().checked).toBe(true);
        expect(await screen.findByText(/^1 boost$/)).toBeTruthy();
        expect(seen('To the latest.')).toHaveLength(1);
        expect(seen('To the first.')).toHaveLength(0);

        // The user can still show everything.
        await user.click(only());
        expect(only().checked).toBe(false);
        expect(seen('To the first.')).toHaveLength(1);

        await user.selectOptions(screen.getByLabelText('Version'), 'v1');
        expect(await screen.findByText('As it was first.')).toBeTruthy();
        expect(only().checked).toBe(true);
        expect(seen('To the latest.')).toHaveLength(0);

        await user.click(screen.getByRole('button', { name: 'Latest version' }));
        expect(await screen.findByText('As it is.')).toBeTruthy();
        expect(only().checked).toBe(true);
    });

    it('are offered for a post that was edited, each that was published and none that was not', async () => {
        await opened();

        const options = within(screen.getByLabelText('Version')).getAllByRole('option') as HTMLOptionElement[];

        expect(options.map(each => each.value)).toStrictEqual(['v1', 'v2', 'v3']);
        expect(options[2].textContent).toMatch(/^3 of 3.*\(latest\)$/);
        expect((screen.getByLabelText('Version') as HTMLSelectElement).value).toBe('v3');
    });

    it('show the post as it was, with the replies, boosts and tags made on that version and no others', async () => {
        const { api, user } = await opened();

        await user.selectOptions(screen.getByLabelText('Version'), 'v1');

        expect(await screen.findByText('As it was first.')).toBeTruthy();
        expect(api.revision).toHaveBeenCalledWith('did:cid:1', 'v1');
        expect(seen('As it is.')).toHaveLength(0);
        // The answers to that version, with what was said in answer to them.
        expect(screen.getByText('To the first.')).toBeTruthy();
        expect(screen.getByText('To that answer.')).toBeTruthy();
        expect(screen.queryByText('To the second.')).toBeNull();
        expect(screen.queryByText('To the latest.')).toBeNull();
        // What was made of it then.
        expect(await screen.findByText(/^1 boost$/)).toBeTruthy();
        expect(screen.getByText(/draft 1/)).toBeTruthy();
        expect(screen.queryByText(/final/)).toBeNull();
        // Nothing is made of an earlier version from here, and nothing of it is changed.
        for (const name of ['Boost', 'Undo boost', 'Thumb up', 'Like', 'Add tag', 'Edit', 'Publish']) {
            expect([name, screen.queryByRole('button', { name })]).toStrictEqual([name, null]);
        }
        expect(labelled('Reply')).toHaveLength(0);

        await user.selectOptions(screen.getByLabelText('Version'), 'v2');
        expect(await screen.findByText('As it was next.')).toBeTruthy();
        expect(screen.getByText('To the second.')).toBeTruthy();
        expect(screen.queryByText('To the first.')).toBeNull();
        expect(await screen.findByText(/^0 boosts$/)).toBeTruthy();

        await user.click(screen.getByRole('button', { name: 'Latest version' }));
        expect(await screen.findByText('As it is.')).toBeTruthy();
        expect(screen.getByLabelText('Reply')).toBeTruthy();
    });

    it('are all counted together where the latest is shown, until the reader asks for that version\'s alone', async () => {
        const { user } = await opened();
        const only = screen.getByLabelText('Only responses to this version') as HTMLInputElement;

        // The filter is below the post and above the responses it filters, not in the toolbar.
        const after = (first: Element, second: Element) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
        expect(after(document.querySelector('article.post')!, only)).toBe(true);
        expect(after(only, document.querySelector('.respond')!)).toBe(true);

        // An edit puts nothing out of sight: every answer, and all that was made of the post.
        expect(only.checked).toBe(false);
        expect(await screen.findByText(/^2 boosts$/)).toBeTruthy();
        for (const text of ['To the first.', 'To that answer.', 'To the second.', 'To the latest.']) {
            expect([text, seen(text)]).toStrictEqual([text, [expect.anything()]]);
        }
        expect(screen.getByText(/draft 1/)).toBeTruthy();

        await user.click(only);

        // What was made of the latest, and no other: its one answer, boost and tag.
        expect(await screen.findByText(/^1 boost$/)).toBeTruthy();
        expect(seen('To the latest.')).toHaveLength(1);
        for (const text of ['To the first.', 'To that answer.', 'To the second.']) {
            expect([text, seen(text)]).toStrictEqual([text, []]);
        }
        expect(screen.getByText(/final 1/)).toBeTruthy();
        // A tag of an earlier version is not counted, and is still the reader's to take off.
        expect(screen.queryByText(/draft 1/)).toBeNull();
        expect(screen.getByRole('button', { name: named('Remove tag draft') })).toBeTruthy();
        // It is still the latest: the reader may answer it and make of it what they will.
        expect(labelled('Reply')).toHaveLength(1);
        expect(screen.getByRole('button', { name: /^(Boost|Undo boost)$/ })).toBeTruthy();

        await user.click(only);
        expect(await screen.findByText(/^2 boosts$/)).toBeTruthy();
        expect(seen('To the first.')).toHaveLength(1);
    });

    it('open a list of boosts of the version shown when only its responses are shown', async () => {
        const { user } = await opened();

        await user.click(screen.getByLabelText('Only responses to this version'));
        await user.click(await screen.findByRole('link', { name: '1 boost' }));

        expect(await screen.findByText('Only boosts of the version you were viewing.')).toBeTruthy();
        await waitFor(() => expect(document.querySelectorAll('.boost-list > article')).toHaveLength(1));
        // The address names the list of every boost, which a reload shows.
        expect(window.location.pathname).toBe('/p/did:cid:1/boosts');
    });

    it('open a list of boosts under the earlier version that is shown, with that version\'s boosts', async () => {
        const { user } = await opened();

        await user.selectOptions(screen.getByLabelText('Version'), 'v1');
        expect(await screen.findByText('As it was first.')).toBeTruthy();
        await user.click(await screen.findByRole('link', { name: '1 boost' }));

        await screen.findByRole('heading', { name: 'Boosts' });
        const card = document.querySelector('.boost-list .embed.card') as HTMLElement;
        expect(within(card).getByText('As it was first.')).toBeTruthy();
        expect(within(card).queryByText('As it is.')).toBeNull();
        expect(screen.getByText('Only boosts of the version you were viewing.')).toBeTruthy();
        await waitFor(() => expect(document.querySelectorAll('.boost-list > article')).toHaveLength(1));
    });

    it('removes with a badge only the tag that badge counts, and keeps a button for the same tag on another version', async () => {
        const { state, user } = await opened();

        state.responses = {
            boosts: [],
            tags: [{
                tag: 'draft', authors: [ALICE, BOB], applied: [
                    { did: 'did:cid:t1', author: ALICE, grant: 'did:cid:grant', version: 'v1' },
                    { did: 'did:cid:t9', author: BOB, grant: 'did:cid:other', version: 'v3' },
                ],
            }],
        };
        await user.click(screen.getByRole('button', { name: 'Refresh counts' }));
        await user.click(screen.getByLabelText('Only responses to this version'));

        // The badge counts Bob's tag alone, so it adds one and removes nothing of the user's.
        const badge = await screen.findByRole('button', { name: 'Add tag draft, 1' });

        expect(badge.className).toBe('tag');
        expect(screen.getByRole('button', { name: 'Remove tag draft' })).toBeTruthy();
    });

    it('leave what the reader made of an earlier one theirs to take back, though only the latest\'s are counted', async () => {
        const { state, user } = await opened();
        const mine = (did: string, version: string, more: Record<string, unknown>) => under(made(did, version, more), 'did:cid:grant');

        // The reader boosted, tagged and put a thumb up on the first version.
        state.responses = {
            boosts: [mine('did:cid:b1', 'v1', {})],
            tags: [
                { tag: 'draft', authors: [ALICE], applied: [{ did: 'did:cid:t1', author: ALICE, grant: 'did:cid:grant', version: 'v1' }] },
                { tag: '👍', authors: [ALICE], applied: [{ did: 'did:cid:g1', author: ALICE, grant: 'did:cid:grant', version: 'v1' }] },
            ],
        };
        await user.click(screen.getByRole('button', { name: 'Refresh counts' }));
        await screen.findByRole('button', { name: 'Undo boost' });

        await user.click(screen.getByLabelText('Only responses to this version'));
        // None of it is of the latest, so none is counted.
        expect(await screen.findByText(/^0 boosts$/)).toBeTruthy();
        expect(screen.queryByText(/👍 1/)).toBeNull();
        // It is still theirs to take back.
        expect(screen.getByRole('button', { name: named('Undo thumb up') })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Undo boost' })).toBeTruthy();
        expect(screen.getByRole('button', { name: named('Remove tag draft') })).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Boost' })).toBeNull();
    });

    it('are opened with what was made of them alone, and shown with all that was made of the post where the reader asks', async () => {
        const { user } = await opened();

        await user.selectOptions(screen.getByLabelText('Version'), 'v1');
        const only = screen.getByLabelText('Only responses to this version') as HTMLInputElement;

        await screen.findByText('As it was first.');
        expect(only.checked).toBe(true);
        expect(seen('To the second.')).toHaveLength(0);

        await user.click(only);

        // The post as it was, with every answer: one to another version says so.
        expect(seen('As it was first.')).toHaveLength(1);
        expect(await screen.findByText(/^2 boosts$/)).toBeTruthy();
        const later = seen('To the latest.')[0].closest('article')!.parentElement!;

        expect(within(later).getByText(/This answered another version/)).toBeTruthy();
        expect(within(seen('To the first.')[0].closest('article')!.parentElement!).queryByText(/another version/)).toBeNull();
        // Nothing is made of an earlier version, however its responses are shown.
        expect(screen.queryByRole('button', { name: 'Boost' })).toBeNull();
        expect(labelled('Reply')).toHaveLength(0);

        // An answer to the latest leads to the latest, with all of them once more.
        await user.click(within(later).getByRole('button', { name: 'See that version' }));
        await waitFor(() => expect(seen('As it is.')).toHaveLength(1));
        expect((screen.getByLabelText('Only responses to this version') as HTMLInputElement).checked).toBe(false);
    });

    it('are named on the answers made to them, where the latest is shown, and reached from there', async () => {
        const { user } = await opened();

        // Every answer is in the thread, whichever version it answered.
        const first = (await screen.findByText('To the first.')).closest('article')!.parentElement!;
        const latest = screen.getByText('To the latest.').closest('article')!.parentElement!;

        expect(within(first).getByText(/This answered an earlier version/)).toBeTruthy();
        expect(within(latest).queryByText(/This answered an earlier version/)).toBeNull();
        // An answer to an answer is to that answer, and is marked as none.
        expect(within(screen.getByText('To that answer.').closest('article')!.parentElement!).queryByText(/earlier version/)).toBeNull();

        await user.click(within(first).getByRole('button', { name: 'See that version' }));
        expect(await screen.findByText('As it was first.')).toBeTruthy();
        expect((screen.getByLabelText('Version') as HTMLSelectElement).value).toBe('v1');
    });

    it('say when one is no longer in the history, or could not be read', async () => {
        const { api, state, user } = await opened();

        delete state.revisions['did:cid:1 v1'];
        await user.selectOptions(screen.getByLabelText('Version'), 'v1');
        expect(await screen.findByText('That version is no longer in its history.')).toBeTruthy();

        vi.mocked(api.revision).mockRejectedValueOnce(new Error('no indexer'));
        await user.selectOptions(screen.getByLabelText('Version'), 'v2');
        expect((await screen.findByRole('alert')).textContent).toBe('That version could not be read.');
    });

    it('say of a version an answer names that is not in the history that it is not, and show no other in its place', async () => {
        const { api, user } = await opened();

        vi.mocked(api.thread).mockResolvedValue([answer('did:cid:r9', 'To one that is gone.', 'vgone')]);
        await user.click(screen.getByRole('button', { name: 'Refresh' }));

        const gone = (await screen.findByText('To one that is gone.')).closest('article')!.parentElement!;

        await user.click(within(gone).getByRole('button', { name: 'See that version' }));
        expect(await screen.findByText('That version is no longer in its history.')).toBeTruthy();
        // The latest is not shown as though it were that version, and nothing is made of it from here.
        expect(seen('As it is.')).toHaveLength(0);
        expect(labelled('Reply')).toHaveLength(0);
        expect((screen.getByLabelText('Version') as HTMLSelectElement).value).toBe('vgone');
    });

    it('keep what the reader made of the latest while an earlier one is looked at', async () => {
        const { state, user } = await opened();

        // A thumb up on the latest, which waits to be anchored.
        await user.click(await screen.findByRole('button', { name: named('Thumb up') }));
        await waitFor(() => expect(state.published).toHaveLength(1));
        await waitFor(() => expect(screen.getByRole('button', { name: named('Undo thumb up') }).title).toBe('Waiting to be anchored'));

        await user.selectOptions(screen.getByLabelText('Version'), 'v1');
        await screen.findByText('As it was first.');
        await user.click(screen.getByRole('button', { name: 'Latest version' }));
        await screen.findByText('As it is.');

        // It is still the reader's thumb up, and is not offered again.
        expect(screen.getByRole('button', { name: named('Undo thumb up') }).title).toBe('Waiting to be anchored');
        expect(screen.queryByRole('button', { name: named('Thumb up') })).toBeNull();
        expect(state.published).toHaveLength(1);
    });

    it('show the reader\'s own answer to one as an edit of theirs that waits leaves it', async () => {
        const { state, user } = await opened();

        // The reader has edited their answer to the first version, and the edit waits.
        state.unanchored['did:cid:r1'] = { versionId: 'op-edit', memeplex: { kind: 'reply', author: ALICE, text: 'To the first, reworded.', target: 'did:cid:1', targetVersion: 'v1' } };
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await screen.findByText('To the first, reworded.');

        await user.selectOptions(screen.getByLabelText('Version'), 'v1');
        await screen.findByText('As it was first.');
        const mine = (await screen.findByText('To the first, reworded.')).closest('article')!;

        expect(editWaits(mine)).not.toBeNull();
        expect(screen.queryByText('To the first.')).toBeNull();
    });

    it('keep what the reader was writing of the latest, and what they confirmed, while an earlier one is looked at', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const authored = (current: number): Publication => ({
            ...edited(), current,
            memeplex: { kind: 'paper', author: BOB, title: 'The paper', summary: 'About it.', authors: [BOB, ALICE], content: { cid: 'bafypaper', type: 'text/markdown', bytes: 3 } },
        });
        const { api, state } = services({ me: granted, timeline: [authored(2)] });

        state.known['did:cid:1'] = authored(2);
        state.revisions['did:cid:1 v1'] = authored(0);
        state.coauthors['did:cid:1'] = [{ did: ALICE, status: 'listed' }];
        window.history.replaceState(null, '', '/papers');
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        // A confirmation that waits, and a review half written.
        await user.click(await screen.findByRole('button', { name: 'Confirm this revision' }));
        await waitFor(() => expect(document.querySelector('.authors [title="Waiting to be anchored"]')).not.toBeNull());
        await user.type(screen.getByLabelText('Reply'), 'Half a review');
        await user.type(screen.getByLabelText('Verdict'), 'accept');

        await user.selectOptions(screen.getByLabelText('Version'), 'v1');
        await waitFor(() => expect(labelled('Reply')).toHaveLength(0));
        await user.click(screen.getByRole('button', { name: 'Latest version' }));

        // Neither is lost, and the paper is not offered for confirming a second time.
        expect((screen.getByLabelText('Reply') as HTMLTextAreaElement).value).toBe('Half a review');
        expect((screen.getByLabelText('Verdict') as HTMLInputElement).value).toBe('accept');
        expect(document.querySelectorAll('.authors [title="Waiting to be anchored"]')).toHaveLength(1);
        expect(screen.queryByRole('button', { name: 'Confirm this revision' })).toBeNull();
        expect(state.published.filter(each => each.kind === 'tag')).toHaveLength(1);
    });

    it('keep an edit the reader was making of the latest while an earlier one is looked at', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([ALICE]));
        const mine = { ...edited(), memeplex: { kind: 'post', author: ALICE, text: 'As it is.', grant: 'did:cid:grant' } };
        const { api, state } = services({ me: granted, timeline: [mine] });

        state.known['did:cid:1'] = mine;
        state.revisions['did:cid:1 v1'] = { ...mine, current: 0, memeplex: { ...mine.memeplex, text: 'As it was first.' } };
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        await user.type(screen.getByLabelText('Edit'), ' And more.');

        await user.selectOptions(screen.getByLabelText('Version'), 'v1');
        await screen.findByText('As it was first.');
        expect(labelled('Edit')).toHaveLength(0);
        await user.click(screen.getByRole('button', { name: 'Latest version' }));

        expect((screen.getByLabelText('Edit') as HTMLTextAreaElement).value).toBe('As it is. And more.');
    });

    it('say nothing of how a paper\'s coauthors stand on an earlier revision, which is known of its latest', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const authored = (text: string, current: number): Publication => ({
            ...edited(), current,
            memeplex: { kind: 'paper', author: BOB, title: text, summary: 'About it.', authors: [BOB, ALICE], content: { cid: 'bafypaper', type: 'text/markdown', bytes: 3 } },
        });
        const { api, state } = services({ me: granted, timeline: [authored('The paper', 2)] });

        state.known['did:cid:1'] = authored('The paper', 2);
        state.revisions['did:cid:1 v1'] = authored('The paper, first', 0);
        state.coauthors['did:cid:1'] = [{ did: ALICE, status: 'confirmed' }];
        window.history.replaceState(null, '', '/papers');
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        expect(await screen.findByText('confirmed')).toBeTruthy();
        const asked = vi.mocked(api.coauthors).mock.calls.length;

        await user.selectOptions(await screen.findByLabelText('Version'), 'v1');
        expect(await screen.findByText('The paper, first')).toBeTruthy();
        // Its authors are named, and nothing is said or asked of what they confirmed.
        expect([...document.querySelectorAll('.authors li')].filter(each => !each.closest('[hidden]'))).toHaveLength(2);
        expect(seen('confirmed')).toHaveLength(0);
        expect(screen.queryByRole('button', { name: 'Confirm this revision' })).toBeNull();
        expect(api.coauthors).toHaveBeenCalledTimes(asked);
    });

    it('are not offered for a post that was never edited, which is not marked as edited', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', BOB, 'A post.'), edited()] });
        render(<App api={api} />);
        const user = userEvent.setup();

        // In a list, one that was edited says so.
        const plain = (await screen.findByText('A post.')).closest('article')!;

        expect(within(plain).queryByText('edited')).toBeNull();
        expect(within(screen.getByText('As it is.').closest('article')!).getByText('edited')).toBeTruthy();

        await user.click(plain);
        await screen.findByRole('button', { name: 'Back' });
        await waitFor(() => expect(api.thread).toHaveBeenCalled());
        expect(screen.queryByLabelText('Version')).toBeNull();
    });
});

describe('editing', () => {
    it('rewrites the reader\'s own reply, keeping what it answers', async () => {
        const mine = under({ ...post('did:cid:1', ALICE, 'A reply.'), memeplex: { kind: 'reply', author: ALICE, text: 'A reply.', target: 'did:cid:0', targetVersion: 'op-0', v: 1 } }, 'did:cid:grant');
        const services_ = services({ me: granted, timeline: [mine] });
        const { api, state } = services_;
        nodeTakesEdits(services_);
        render(<App api={api} />);
        const user = userEvent.setup();

        // A reply is found among the reader's own replies, and not in the timeline.
        await screen.findByRole('link', { name: 'Settings' });
        await user.click(within(document.querySelector('header.top') as HTMLElement).getByRole('button', { name: /did:cid/ }));
        await user.click(await screen.findByRole('tab', { name: 'Replies' }));
        await user.click((await screen.findByText('A reply.')).closest('article')!);
        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        await user.clear(screen.getByLabelText('Edit'));
        await user.type(screen.getByLabelText('Edit'), 'A better reply.');
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(state.edited).toStrictEqual([
            { did: 'did:cid:1', object: { kind: 'reply', target: 'did:cid:0', targetVersion: 'op-0', text: 'A better reply.' } },
        ]));
        await waitFor(() => expect(editWaits()).not.toBeNull());
        // The author is shown the pending version, and may edit it again.
        expect(await screen.findByText('A better reply.')).toBeTruthy();
        expect(screen.queryByText('A reply.')).toBeNull();
        expect(await screen.findByRole('button', { name: 'Edit' })).toBeTruthy();

        vi.mocked(api.publication).mockResolvedValue({
            ...mine, current: 1,
            versions: [...mine.versions, { opid: 'op-edit-1', type: 'update', outcome: 'attributed', position: { block: 2, time: '2026-11-22T12:00:00Z' } }],
            memeplex: { ...mine.memeplex!, text: 'A better reply.' },
        });
        await user.click(screen.getByRole('button', { name: 'Refresh' }));

        expect(await screen.findByText('A better reply.')).toBeTruthy();
        await waitFor(() => expect(editWaits()).toBeNull());
        await user.click(screen.getByRole('button', { name: 'Edit' }));
        expect((screen.getByLabelText('Edit') as HTMLTextAreaElement).value).toBe('A better reply.');
    });

    // The page may be read anew, or the post left and come back to, while an
    // edit waits: only the node still knows of the edit.
    it('shows a pending edit when the post is opened after the page has forgotten it, and edits from that version', async () => {
        const mine = under({ ...post('did:cid:1', ALICE, ''), memeplex: { kind: 'post', author: ALICE, title: 'On DIDs', content: { cid: 'bafyold', type: 'text/markdown', bytes: 9 } } }, 'did:cid:grant');
        const { api, state } = services({ me: granted, timeline: [mine] });
        state.bodies.bafyold = 'The old text.';
        state.bodies.bafynew = 'The new text, with an image.';
        state.unanchored['did:cid:1'] = {
            versionId: 'op-edit',
            memeplex: {
                ...mine.memeplex!, title: 'On DIDs, again', subtitle: 'A second look', firstPublished: '2026-01-02', original: 'https://example.org/dids',
                content: { cid: 'bafynew', type: 'text/markdown', bytes: 28 },
            },
        };
        window.history.replaceState(null, '', '/articles');
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());

        // The author is shown the post as their edit leaves it, marked as waiting.
        await waitFor(() => expect(editWaits()).not.toBeNull());
        expect(await screen.findByText('The new text, with an image.')).toBeTruthy();
        expect(screen.getByText('On DIDs, again')).toBeTruthy();
        expect(editWaits()).not.toBeNull();
        expect(screen.queryByText('The old text.')).toBeNull();

        // The editor starts from the pending version, and the update is made on top of it.
        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        await waitFor(() => expect((screen.getByLabelText('Article') as HTMLTextAreaElement).value).toBe('The new text, with an image.'));
        expect(api.content).toHaveBeenCalledWith('bafynew');
        expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('On DIDs, again');
        expect((screen.getByLabelText('Subtitle') as HTMLInputElement).value).toBe('A second look');
        expect((screen.getByLabelText('First published') as HTMLInputElement).value).toBe('2026-01-02');
        expect((screen.getByLabelText('Original') as HTMLInputElement).value).toBe('https://example.org/dids');
        await user.type(screen.getByLabelText('Title'), '!');
        await user.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(state.edited).toStrictEqual([{
            did: 'did:cid:1',
            object: {
                kind: 'post', title: 'On DIDs, again!', subtitle: 'A second look', firstPublished: '2026-01-02', original: 'https://example.org/dids',
                content: { cid: 'bafynew', type: 'text/markdown', bytes: 28 },
            },
        }]));
        state.unanchored['did:cid:1'] = { versionId: 'op-edit', memeplex: { ...state.unanchored['did:cid:1'].memeplex, title: 'On DIDs, again!' } };

        // Once the indexer shows that version, the edit waits no more.
        vi.mocked(api.publication).mockResolvedValue({
            ...mine, current: 1,
            versions: [...mine.versions, { opid: 'op-edit', type: 'update', outcome: 'attributed', position: { block: 2, time: '2026-11-22T12:00:00Z' } }],
            memeplex: state.unanchored['did:cid:1'].memeplex,
        });
        await user.click(screen.getByRole('button', { name: 'Refresh' }));

        await waitFor(() => expect(editWaits()).toBeNull());
        expect(editWaits()).toBeNull();
        expect(await screen.findByRole('button', { name: 'Edit' })).toBeTruthy();
    });

    it('edits a post from its pending version, and offers Edit again on the version just saved', async () => {
        const mine = under(post('did:cid:1', ALICE, 'As it was.'), 'did:cid:grant');
        const services_ = services({ me: granted, timeline: [mine] });
        const { api, state } = services_;
        state.unanchored['did:cid:1'] = { versionId: 'op-edit', memeplex: { ...mine.memeplex!, text: 'As I left it.' } };
        nodeTakesEdits(services_);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await waitFor(() => expect(editWaits()).not.toBeNull());
        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        expect((screen.getByLabelText('Edit') as HTMLTextAreaElement).value).toBe('As I left it.');
        await user.type(screen.getByLabelText('Edit'), ' Fixed.');
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(state.edited).toStrictEqual([{ did: 'did:cid:1', object: { kind: 'post', text: 'As I left it. Fixed.' } }]));
        const shown = (await screen.findByText('As I left it. Fixed.')).closest('article')!;

        expect(editWaits(shown)).not.toBeNull();
        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        expect((screen.getByLabelText('Edit') as HTMLTextAreaElement).value).toBe('As I left it. Fixed.');
    });

    it('keeps an open editor on the pending version it opened on when a later read of the node fails', async () => {
        const mine = under(post('did:cid:1', ALICE, 'As it was.'), 'did:cid:grant');
        const { api, state } = services({ me: granted, timeline: [mine] });
        state.unanchored['did:cid:1'] = { versionId: 'op-edit', memeplex: { ...mine.memeplex!, text: 'As I left it.' } };
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        vi.mocked(api.unanchored).mockRejectedValue(new Error('no node'));
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await screen.findByText('As it was.');

        // Unchanged from the pending version, so there is nothing to save.
        expect((screen.getByLabelText('Edit') as HTMLTextAreaElement).value).toBe('As I left it.');
        expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('keeps what is written in an open editor when the pending version it opened on is anchored', async () => {
        const mine = under(post('did:cid:1', ALICE, 'As it was.'), 'did:cid:grant');
        const { api, state } = services({ me: granted, timeline: [mine] });
        const edit = { ...mine.memeplex!, text: 'As I left it.' };
        state.unanchored['did:cid:1'] = { versionId: 'op-edit', memeplex: edit };
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        await user.type(screen.getByLabelText('Edit'), ' More.');

        state.known['did:cid:1'] = {
            ...mine, memeplex: edit, current: 1,
            versions: [mine.versions[0], { opid: 'op-edit', type: 'update', outcome: 'attributed' }],
        };
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(editWaits()).toBeNull());

        expect((screen.getByLabelText('Edit') as HTMLTextAreaElement).value).toBe('As I left it. More.');
    });

    it('edits a paper from its pending version, keeping that version\'s coauthors and files', async () => {
        const mine = under({
            ...post('did:cid:1', ALICE, ''),
            memeplex: { kind: 'paper', author: ALICE, title: 'On DIDs', summary: 'A summary.', authors: [ALICE], content: { cid: 'bafkreibody', type: 'text/markdown', bytes: 14 } },
        }, 'did:cid:grant');
        const { api, state } = services({ me: granted, timeline: [mine] });
        const pdf = { cid: 'bafypdf', type: 'application/pdf', bytes: 100 };
        state.bodies.bafkreibody = 'The old body.';
        state.bodies.bafkreinew = 'The pending body.';
        state.unanchored['did:cid:1'] = {
            versionId: 'op-edit',
            memeplex: {
                ...mine.memeplex!, summary: 'The pending summary.', authors: [ALICE, BOB], pdf,
                content: { cid: 'bafkreinew', type: 'text/markdown', bytes: 17 },
            },
        };
        window.history.replaceState(null, '', '/papers');
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await waitFor(() => expect(editWaits()).not.toBeNull());
        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        await waitFor(() => expect((screen.getByLabelText('Article') as HTMLTextAreaElement).value).toBe('The pending body.'));
        expect((screen.getByLabelText('Summary') as HTMLTextAreaElement).value).toBe('The pending summary.');
        await user.type(screen.getByLabelText('Article'), ' More.');
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(state.edited).toStrictEqual([{
            did: 'did:cid:1',
            object: { kind: 'paper', title: 'On DIDs', summary: 'The pending summary.', authors: [ALICE, BOB], pdf, body: 'The pending body. More.' },
        }]));
    });

    it('has nothing said of an edit that waits but the tooltip on its time, in the thread and in the list', async () => {
        const mine = under(post('did:cid:1', ALICE, 'As it was.'), 'did:cid:grant');
        const { api, state } = services({ me: granted, timeline: [mine] });
        state.unanchored['did:cid:1'] = { versionId: 'op-edit', memeplex: { ...mine.memeplex!, text: 'As I left it.' } };
        render(<App api={api} />);
        const user = userEvent.setup();

        const listed = (await screen.findByText('As I left it.')).closest('article')!;
        await waitFor(() => expect(editWaits(listed)).not.toBeNull());
        expect(listed.querySelector('.badge')).toBeNull();

        await user.click(listed);
        await screen.findByRole('button', { name: 'Back' });
        const open = (await screen.findByText('As I left it.')).closest('article')!;
        await waitFor(() => expect(editWaits(open)).not.toBeNull());
        expect(open.querySelector('.badge')).toBeNull();
        expect(open.className).not.toContain('waiting');
        expect(pageText()).not.toMatch(/waiting to be anchored/i);
    });

    it('says when a post of the reader\'s, or another\'s, was anchored, on its time', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [post('did:cid:2', BOB, 'From Bob.')] });
        render(<App api={api} />);

        const listed = (await screen.findByText('From Bob.')).closest('article')!;
        expect(listed.querySelector('time')!.title).toBe(`Anchored ${new Date('2026-11-21T12:00:00Z').toLocaleString()}`);
    });

    it('takes for waiting a version the indexer says is pending, and not one it says will not be published', async () => {
        const edit = { versionId: 'op-edit', memeplex: { kind: 'post', author: ALICE, text: 'As I left it.', grant: 'did:cid:grant' } };
        const mine = under(post('did:cid:1', ALICE, 'As it was.'), 'did:cid:grant');
        const read = (outcome: string) => ({ ...mine, versions: [...mine.versions, { opid: 'op-edit', type: 'update', outcome }] }) as Publication;
        const { api, state } = services({ me: granted, timeline: [read('pending')] });
        state.unanchored['did:cid:1'] = edit;
        render(<App api={api} />);

        expect(await screen.findByText('As I left it.')).toBeTruthy();
        expect(editWaits()).not.toBeNull();

        cleanup();
        state.timeline = [read('unattributed')];
        render(<App api={api} />);
        expect(await screen.findByText('As it was.')).toBeTruthy();
        await waitFor(() => expect(api.unanchored).toHaveBeenCalledTimes(2));
        expect(editWaits()).toBeNull();
        expect(screen.queryByText('As I left it.')).toBeNull();
    });

    it('lists the reader\'s own post as an edit that waits leaves it, marked as waiting, and another\'s as it is', async () => {
        const mine = under(post('did:cid:1', ALICE, 'As it was.'), 'did:cid:grant');
        const theirs = post('did:cid:2', BOB, 'From Bob.');
        const { api, state } = services({ me: granted, timeline: [mine, theirs] });
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        state.unanchored['did:cid:1'] = { versionId: 'op-edit', memeplex: { ...mine.memeplex!, text: 'As I left it.' } };
        // The node has more of another's post than the indexer shows, which is not the reader's to see.
        state.unanchored['did:cid:2'] = { versionId: 'op-other', memeplex: { ...theirs.memeplex!, text: 'Not yet.' } };
        render(<App api={api} />);

        const article = (await screen.findByText('As I left it.')).closest('article')!;

        expect(editWaits(article)).not.toBeNull();
        expect(screen.queryByText('As it was.')).toBeNull();
        expect(screen.getByText('From Bob.')).toBeTruthy();
        expect(screen.queryByText('Not yet.')).toBeNull();
        expect(api.unanchored).not.toHaveBeenCalledWith('did:cid:2');
    });

    it('lists the reader\'s own post and reply as an edit that waits leaves them, among the reader\'s own posts and replies', async () => {
        const mine = under(post('did:cid:1', ALICE, 'As it was.'), 'did:cid:grant');
        const reply = under({ ...post('did:cid:r1', ALICE, 'A reply as it was.'), memeplex: { kind: 'reply', author: ALICE, text: 'A reply as it was.', target: 'did:cid:0', targetVersion: 'op-0' } }, 'did:cid:grant');
        const { api, state } = services({ me: granted, timeline: [mine, reply] });
        state.unanchored['did:cid:1'] = { versionId: 'op-edit', memeplex: { ...mine.memeplex!, text: 'As I left it.' } };
        state.unanchored['did:cid:r1'] = { versionId: 'op-edit-r1', memeplex: { ...reply.memeplex!, text: 'A reply as I left it.' } };
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('As I left it.');
        await user.click(within(document.querySelector('header.top') as HTMLElement).getByRole('button', { name: /did:cid/ }));
        await screen.findByRole('tab', { name: 'Posts', selected: true });
        expect(editWaits((await screen.findByText('As I left it.')).closest('article')!)).not.toBeNull();
        expect(screen.queryByText('As it was.')).toBeNull();

        await user.click(screen.getByRole('tab', { name: 'Replies' }));
        expect(editWaits((await screen.findByText('A reply as I left it.')).closest('article')!)).not.toBeNull();
        expect(screen.queryByText('A reply as it was.')).toBeNull();
    });

    it('asks the node for nothing of another\'s post, and shows no edit where the node has the version shown', async () => {
        const theirs = post('did:cid:2', BOB, 'From Bob.');
        const mine = under(post('did:cid:1', ALICE, 'A post.'), 'did:cid:grant');
        const { api, state } = services({ me: granted, timeline: [theirs, mine] });
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        state.unanchored['did:cid:1'] = { versionId: 'op-did:cid:1', memeplex: mine.memeplex! };
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('From Bob.')).closest('article')!);
        await screen.findByRole('button', { name: 'Back' });
        expect(api.unanchored).not.toHaveBeenCalledWith('did:cid:2');

        await user.click(screen.getByRole('button', { name: 'Back' }));
        await user.click((await screen.findByText('A post.')).closest('article')!);
        expect(await screen.findByRole('button', { name: 'Edit' })).toBeTruthy();
        expect(api.unanchored).toHaveBeenCalledWith('did:cid:1');
        expect(editWaits()).toBeNull();
    });

    it('opens the reader\'s post when the node cannot say what it has, and offers no edit until it can', async () => {
        const mine = under(post('did:cid:1', ALICE, 'A post.'), 'did:cid:grant');
        const { api, state } = services({ me: granted, timeline: [mine] });
        vi.mocked(api.unanchored).mockRejectedValue(new Error('no node'));
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());

        expect(await screen.findByRole('button', { name: 'Back' })).toBeTruthy();
        await waitFor(() => expect(api.thread).toHaveBeenCalled());
        expect(screen.getByText('A post.')).toBeTruthy();
        expect(screen.queryByRole('alert')).toBeNull();
        // An edit may be waiting that the node has not told of.
        expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();

        state.unanchored['did:cid:1'] = { versionId: 'op-did:cid:1', memeplex: mine.memeplex! };
        vi.mocked(api.unanchored).mockImplementation(async did => state.unanchored[did]);
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        expect(await screen.findByRole('button', { name: 'Edit' })).toBeTruthy();
    });

    it('shows the thread, and offers the edit, though the node is slow to give a reply of the reader\'s', async () => {
        const mine = under(post('did:cid:1', ALICE, 'A post.'), 'did:cid:grant');
        const reply = under({ ...post('did:cid:3', ALICE, 'A reply.'), memeplex: { kind: 'reply', author: ALICE, text: 'A reply.', target: 'did:cid:1', targetVersion: 'op-did:cid:1' } }, 'did:cid:grant');
        const { api } = services({ me: granted, timeline: [mine] });
        const node = vi.mocked(api.unanchored).getMockImplementation()!;
        vi.mocked(api.unanchored).mockImplementation(did => (did === 'did:cid:3' ? new Promise(() => undefined) : node(did)));
        vi.mocked(api.thread).mockResolvedValue([{ publication: reply, depth: 1 }]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());

        expect(await screen.findByText('A reply.')).toBeTruthy();
        expect(await screen.findByRole('button', { name: 'Edit' })).toBeTruthy();
        expect(screen.queryByText('Loading replies…')).toBeNull();
    });

    it('shows nothing the node gives that is not the same object, or that the pages cannot show, and offers no edit over it', async () => {
        const mine = under(post('did:cid:1', ALICE, 'A post.'), 'did:cid:grant');
        const { api, state } = services({ me: granted, timeline: [mine] });
        // Another's, or another kind of object, at a version the indexer has not read.
        state.unanchored['did:cid:1'] = { versionId: 'op-edit', memeplex: { ...mine.memeplex!, author: BOB, text: 'Not mine.' } };
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('A post.');
        await waitFor(() => expect(api.unanchored).toHaveBeenCalledWith('did:cid:1'));
        expect(screen.queryByText('Not mine.')).toBeNull();
        expect(editWaits()).toBeNull();

        await user.click((document.querySelector('article.post.opens') as HTMLElement));
        await screen.findByRole('button', { name: 'Back' });
        await waitFor(() => expect(api.thread).toHaveBeenCalled());
        expect(screen.getByText('A post.')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    });

    it('asks the node about each of the reader\'s posts once as older ones are listed, and anew when the list is read from its start', async () => {
        const posts = Array.from({ length: 60 }, (_, at) => under(post(`did:cid:${at + 1}`, ALICE, `Post ${at + 1}.`), 'did:cid:grant'));
        const { api } = services({ me: granted, timeline: posts });
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('Post 1.');
        await waitFor(() => expect(api.unanchored).toHaveBeenCalledTimes(50));
        await user.click(await screen.findByRole('button', { name: /older/i }));
        await screen.findByText('Post 60.');
        await waitFor(() => expect(api.unanchored).toHaveBeenCalledTimes(60));

        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(api.unanchored).toHaveBeenCalledTimes(110));
    });

    it('lists each waiting edit as the node gives it, and opens the post as it is anchored where nothing more can be read', async () => {
        const one = under(post('did:cid:1', ALICE, 'One, as it was.'), 'did:cid:grant');
        const two = under(post('did:cid:2', ALICE, 'Two, as it was.'), 'did:cid:grant');
        const { api, state } = services({ me: granted, timeline: [one, two] });
        const node = vi.mocked(api.unanchored).getMockImplementation()!;
        state.unanchored['did:cid:2'] = { versionId: 'op-edit', memeplex: { ...two.memeplex!, text: 'Two, as I left it.' } };
        // The node never answers for the first.
        vi.mocked(api.unanchored).mockImplementation(did => (did === 'did:cid:1' ? new Promise(() => undefined) : node(did)));
        render(<App api={api} />);
        const user = userEvent.setup();

        const article = (await screen.findByText('Two, as I left it.')).closest('article')!;

        expect(screen.getByText('One, as it was.')).toBeTruthy();

        // Opened where the indexer and the node can say nothing more, it is what is anchored.
        vi.mocked(api.publication).mockResolvedValue(undefined);
        vi.mocked(api.unanchored).mockRejectedValue(new Error('no node'));
        await user.click(article);
        await screen.findByRole('button', { name: 'Back' });
        await waitFor(() => expect(api.thread).toHaveBeenCalledWith('did:cid:2'));
        expect(await screen.findByText('Two, as it was.')).toBeTruthy();
        expect(screen.queryByText('Two, as I left it.')).toBeNull();
    });

    it('shows the author their post as an edit leaves it though another client made the post, and their reply in another\'s thread', async () => {
        // Under a grant that is not this service's, so the post is not theirs to change here.
        const elsewhere = under(post('did:cid:1', ALICE, 'As it was.'), 'did:cid:other-grant');
        const theirs = post('did:cid:2', BOB, 'From Bob.');
        const reply = under({ ...post('did:cid:3', ALICE, 'A reply.'), memeplex: { kind: 'reply', author: ALICE, text: 'A reply.', target: 'did:cid:2', targetVersion: 'op-did:cid:2' } }, 'did:cid:grant');
        const { api, state } = services({ me: granted, timeline: [elsewhere, theirs] });
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        state.unanchored['did:cid:1'] = { versionId: 'op-edit', memeplex: { ...elsewhere.memeplex!, text: 'As I left it.' } };
        state.unanchored['did:cid:3'] = { versionId: 'op-reply-edit', memeplex: { ...reply.memeplex!, text: 'A better reply.' } };
        vi.mocked(api.thread).mockImplementation(async did => (did === 'did:cid:2' ? [{ publication: reply, depth: 1 }] : []));
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('As I left it.')).closest('article')!);
        await screen.findByRole('button', { name: 'Back' });
        await waitFor(() => expect(api.thread).toHaveBeenCalledWith('did:cid:1'));
        expect(await screen.findByText('As I left it.')).toBeTruthy();
        expect(editWaits()).not.toBeNull();

        await user.click(screen.getByRole('button', { name: 'Back' }));
        await user.click((await screen.findByText('From Bob.')).closest('article')!);
        const answer = (await screen.findByText('A better reply.')).closest('article')!;

        expect(editWaits(answer)).not.toBeNull();
        expect(screen.queryByText('A reply.')).toBeNull();
    });

    it('offers no edit of a post that a refresh shows was withdrawn', async () => {
        const mine = under(post('did:cid:1', ALICE, 'A post.'), 'did:cid:grant');
        const { api } = services({ me: granted, timeline: [mine] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await screen.findByRole('button', { name: 'Edit' });

        vi.mocked(api.publication).mockResolvedValue({ ...mine, state: 'withdrawn' });
        await user.click(screen.getByRole('button', { name: 'Refresh' }));

        await waitFor(() => expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull());
    });

    it('offers no edit of another author\'s post, or of one published through another client', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [under(post('did:cid:2', BOB, 'Bob\'s.'), 'did:cid:bobs')] });
        render(<App api={api} />);

        await userEvent.setup().click(await toOpen());
        await screen.findByRole('button', { name: 'Boost' });

        expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    });
});

describe('the list of boosts', () => {
    const CAROL = 'did:cid:bagaaieracarolcarolcarolcarolcarolcarolcarolcarolcarolcaro';
    const root = post('did:cid:1', BOB, 'A post.');
    const timed = (publication: Publication, time: string): Publication =>
        ({ ...publication, versions: [{ ...publication.versions[0], position: { block: 1, time } }] });
    // A plain boost, and a quote, which is a post with text that names the post it quotes.
    const boost = (did: string, author: string, time: string) =>
        timed({ ...post(did, author, ''), memeplex: { kind: 'post', author, target: 'did:cid:1', targetVersion: 'op-did:cid:1' } }, time);
    const quote = (did: string, author: string, text: string, time: string) =>
        timed({ ...post(did, author, text), memeplex: { kind: 'post', author, text, target: 'did:cid:1', targetVersion: 'op-did:cid:1' } }, time);
    const people = (state: ReturnType<typeof services>['state']) => {
        state.people[ALICE] = { name: 'Alice A.' };
        state.people[BOB] = { name: 'Bob B.' };
        state.people[CAROL] = { name: 'Carol C.' };
    };
    // Who each entry of the list is by, in the order shown.
    const listed = () => [...document.querySelectorAll('.boost-list > article, .boost-list > .collapsed')]
        .map(each => each.querySelector('.called strong')?.textContent ?? each.textContent);
    const at = (path: string) => window.history.replaceState(null, '', `/${path}`);

    async function opened(boosts: Publication[], hides: string[] = []) {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const made = services({ me: granted, timeline: [root] });

        if (hides.length > 0) {
            blockingIn(made.state, hides, [BOB]);
        }

        made.state.responses = { boosts, tags: [] };
        made.state.known['did:cid:1'] = root;
        // A quote is read again on its own, with its labels.
        for (const each of boosts.filter(one => one.memeplex?.text)) {
            made.state.known[each.did!] = each;
        }
        people(made.state);
        render(<App api={made.api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        // The user's own boosts among them are offered to be undone.
        await screen.findByRole('button', { name: /^(Boost|Undo boost)$/ });

        return { ...made, user };
    }

    it('links the boost count to the list when there are boosts, and leaves a count of 0 as plain text', async () => {
        await opened([]);

        expect(await screen.findByText(/^0 boosts$/)).toBeTruthy();
        expect(screen.queryByRole('link', { name: /boosts?$/ })).toBeNull();
        cleanup();
        at('');

        await opened([boost('did:cid:b1', ALICE, '2026-11-22T12:00:00Z'), boost('did:cid:b2', CAROL, '2026-11-23T12:00:00Z')]);

        const link = await screen.findByRole('link', { name: '2 boosts' });

        expect(link.getAttribute('href')).toBe('/p/did:cid:1/boosts');
        expect(link.className).toContain('tag');
    });

    it('lists the boosts newest first under a card of the post, and Back returns to the post', async () => {
        const { user } = await opened([
            boost('did:cid:b1', ALICE, '2026-11-22T12:00:00Z'),
            quote('did:cid:q1', CAROL, 'Worth reading.', '2026-11-24T12:00:00Z'),
            boost('did:cid:b2', BOB, '2026-11-23T12:00:00Z'),
        ]);

        await user.click(await screen.findByRole('link', { name: '3 boosts' }));

        expect(await screen.findByRole('heading', { name: 'Boosts' })).toBeTruthy();
        expect(window.location.pathname).toBe('/p/did:cid:1/boosts');
        // The post itself, as a card.
        const card = document.querySelector('.boost-list .embed.card') as HTMLElement;
        expect(within(card).getByText('A post.')).toBeTruthy();
        await waitFor(() => expect(listed()).toStrictEqual(['Carol C.', 'Bob B.', 'Alice A.']));
        // A plain boost is who boosted it and when; a quote also has its text.
        expect(screen.getByText('Worth reading.')).toBeTruthy();
        expect(screen.getAllByText('boosted')).toHaveLength(2);
        // The thread is hidden, not offered, while the list is shown.
        expect(screen.queryByRole('button', { name: 'Boost' })).toBeNull();

        await user.click(screen.getByRole('button', { name: 'Back' }));

        await waitFor(() => expect(window.location.pathname).toBe('/p/did:cid:1'));
        expect(screen.queryByRole('heading', { name: 'Boosts' })).toBeNull();
        expect(screen.getByRole('button', { name: /^(Boost|Undo boost)$/ })).toBeTruthy();
        expect(screen.getByRole('link', { name: '3 boosts' })).toBeTruthy();
    });

    it('opens a quote from the list when it is clicked', async () => {
        const { api, user } = await opened([quote('did:cid:q1', CAROL, 'Worth reading.', '2026-11-24T12:00:00Z')]);

        await user.click(await screen.findByRole('link', { name: '1 boost' }));
        await user.click(await screen.findByText('Worth reading.'));

        await waitFor(() => expect(window.location.pathname).toBe('/p/did:cid:q1'));
        expect(screen.queryByRole('heading', { name: 'Boosts' })).toBeNull();
        await waitFor(() => expect(api.thread).toHaveBeenCalledWith('did:cid:q1'));
    });

    it('shows the user\'s own quote as their pending edit leaves it', async () => {
        const mine = quote('did:cid:q1', ALICE, 'As it was.', '2026-11-24T12:00:00Z');
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const made = services({ me: granted, timeline: [root] });

        made.state.responses = { boosts: [mine], tags: [] };
        made.state.known['did:cid:1'] = root;
        made.state.known['did:cid:q1'] = mine;
        made.state.unanchored['did:cid:q1'] = { versionId: 'bafyedited', memeplex: { ...mine.memeplex!, text: 'As I left it.' } };
        render(<App api={made.api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.click(await screen.findByRole('link', { name: '1 boost' }));

        expect(await screen.findByText('As I left it.')).toBeTruthy();
        expect(screen.queryByText('As it was.')).toBeNull();
    });

    it('leaves a quote the user withdrew out of the count and the list, though the indexer still lists it', async () => {
        localStorage.setItem(`memepool.withdrawn.${ALICE}`, JSON.stringify(['did:cid:q1']));
        const { user } = await opened([
            quote('did:cid:q1', ALICE, 'Withdrawn by me.', '2026-11-24T12:00:00Z'),
            quote('did:cid:q2', CAROL, 'Still here.', '2026-11-23T12:00:00Z'),
        ]);

        await user.click(await screen.findByRole('link', { name: '1 boost' }));

        expect(await screen.findByText('Still here.')).toBeTruthy();
        expect(screen.queryByText('Withdrawn by me.')).toBeNull();
    });

    it('shows the user\'s own post as their pending edit leaves it when the list is opened by its address', async () => {
        const mine = post('did:cid:1', ALICE, 'As it was.');
        const made = services({ me: granted, timeline: [mine] });

        made.state.responses = { boosts: [boost('did:cid:b1', BOB, '2026-11-23T12:00:00Z')], tags: [] };
        made.state.known['did:cid:1'] = mine;
        made.state.unanchored['did:cid:1'] = { versionId: 'bafyedited', memeplex: { ...mine.memeplex!, text: 'As I left it.' } };
        at('p/did:cid:1/boosts');
        render(<App api={made.api} />);

        await screen.findByRole('heading', { name: 'Boosts' });
        // The card of the list itself: the thread is in the page too, out of sight.
        const list = within(document.querySelector<HTMLElement>('.boost-list')!);
        expect(await list.findByText('As I left it.')).toBeTruthy();
        expect(list.queryByText('As it was.')).toBeNull();
    });

    it('leaves a blocked author\'s quote out of the list and its count', async () => {
        const { user } = await opened([quote('did:cid:q1', CAROL, 'Worth reading.', '2026-11-24T12:00:00Z'), quote('did:cid:q2', ALICE, 'Also this.', '2026-11-24T13:00:00Z')], [CAROL]);

        await user.click(await screen.findByRole('link', { name: '1 boost' }));

        expect(await screen.findByText('Also this.')).toBeTruthy();
        expect(screen.queryByText('Worth reading.')).toBeNull();
        expect(document.querySelector('.collapsed')).toBeNull();
    });

    it('collapses a quote that a labeller in effect labelled spam, and Show reveals it', async () => {
        const meta = document.createElement('meta');

        meta.name = 'memepool:labellers';
        meta.content = CAROL;
        document.head.appendChild(meta);
        try {
            localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
            const made = services({ me: granted, timeline: [root] });
            const spam = quote('did:cid:q1', BOB, 'Buy now.', '2026-11-24T12:00:00Z');

            made.state.responses = { boosts: [spam], tags: [] };
            made.state.known['did:cid:q1'] = spam;
            made.state.labels['did:cid:q1'] = [{ tag: 'spam', author: CAROL }];
            render(<App api={made.api} />);
            const user = userEvent.setup();

            await user.click(await toOpen());
            await user.click(await screen.findByRole('link', { name: '1 boost' }));

            const line = await waitFor(() => {
                const found = document.querySelector<HTMLElement>('.boost-list .collapsed');

                if (!found) {
                    throw new Error('no quote is collapsed');
                }

                return found;
            });
            expect(line.textContent).toMatch(/^Post labelled spam by /);
            expect(screen.queryByText('Buy now.')).toBeNull();
            await user.click(within(line).getByRole('button', { name: 'Show' }));
            expect(screen.getByText('Buy now.')).toBeTruthy();
        }
        finally {
            meta.remove();
        }
    });

    it('includes the user\'s own pending boost, as the count does', async () => {
        const { user } = await opened([boost('did:cid:b1', BOB, '2026-11-22T12:00:00Z')]);

        await user.click(screen.getByRole('button', { name: 'Boost' }));
        await user.click(await screen.findByRole('button', { name: 'Boost' }));
        await user.click(await screen.findByRole('link', { name: '2 boosts' }));

        await waitFor(() => expect(listed()).toStrictEqual(['Alice A.', 'Bob B.']));
        expect(document.querySelector('.boost-list .boosted')!.getAttribute('title')).toBe('Waiting to be anchored');
    });

    it('is shown when its address is opened directly, also to a visitor, and Back goes to the post', async () => {
        const { api, state } = services({ timeline: [root] });

        state.responses = { boosts: [boost('did:cid:b1', ALICE, '2026-11-22T12:00:00Z')], tags: [] };
        state.known['did:cid:1'] = root;
        people(state);
        at('p/did:cid:1/boosts');
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByRole('heading', { name: 'Boosts' })).toBeTruthy();
        await waitFor(() => expect(listed()).toStrictEqual(['Alice A.']));
        expect(window.location.pathname).toBe('/p/did:cid:1/boosts');
        expect(screen.queryByText(/Only boosts of the version/)).toBeNull();
        for (const name of ['Boost', 'Reply']) {
            expect([name, screen.queryByRole('button', { name })]).toStrictEqual([name, null]);
        }

        await user.click(screen.getByRole('button', { name: 'Back' }));

        await waitFor(() => expect(window.location.pathname).toBe('/p/did:cid:1'));
        expect(await screen.findByRole('link', { name: '1 boost' })).toBeTruthy();
    });
});

describe('the address of what is shown', () => {
    const both = () => [post('did:cid:1', ALICE, 'From Alice.'), post('did:cid:2', BOB, 'From Bob.')];
    const lastRead = (api: Api) => vi.mocked(api.timeline).mock.calls.slice(-1)[0];
    const at = (hash: string) => window.history.replaceState(null, '', `/${hash}`);
    const go = (hash: string) => {
        window.history.pushState(null, '', `/${hash}`);
        fireEvent(window, new PopStateEvent('popstate'));
    };

    it.each([`a/${BOB}`, 'p/did:cid:2', 'notifications', 'wallet'])('links the site\'s title to the landing address from %s', async path => {
        const { api, state } = services({ me: granted, timeline: both() });
        state.known['did:cid:2'] = post('did:cid:2', BOB, 'From Bob.');
        at(path);
        render(<App api={api} />);
        const user = userEvent.setup();
        const title = await screen.findByRole('link', { name: 'Memepool' });

        await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
        expect(screen.queryByRole('heading', { name: /^Timeline/ })).toBeNull();
        expect(title.getAttribute('href')).toBe('/');
        await user.click(screen.getByRole('link', { name: 'Memepool' }));
        expect(await screen.findByRole('heading', { name: /^Timeline/ })).toBeTruthy();
        expect(window.location.pathname).toBe('/');
    });

    it('takes a visitor from the site\'s title to the landing page', async () => {
        const { api } = services({ timeline: both() });
        at(`a/${BOB}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByText('From Bob.')).toBeTruthy();
        await user.click(screen.getByRole('link', { name: 'Memepool' }));
        await waitFor(() => expect(screen.queryByText('From Bob.')).toBeNull());
        expect(window.location.pathname).toBe('/');
        expect(screen.getByRole('heading', { name: 'What this is' })).toBeTruthy();
    });

    it('names a publication or an author, and nothing else', () => {
        const at = (pathname: string) => routeOf({ pathname });

        expect(at(`/p/${BOB}`)).toStrictEqual({ publication: BOB });
        expect(at(`/p/${BOB}/boosts`)).toStrictEqual({ publication: BOB, boosts: true });
        expect(pathOf({ publication: BOB, boosts: true })).toBe(`/p/${BOB}/boosts`);
        expect(at(`/a/${BOB}`)).toStrictEqual({ author: BOB, list: 'posts' });
        expect(at(`/a/${BOB}/replies`)).toStrictEqual({ author: BOB, list: 'replies' });
        expect(at(`/a/${BOB}/articles`)).toStrictEqual({ author: BOB, list: 'articles' });
        expect(at(`/a/${BOB}/papers`)).toStrictEqual({ author: BOB, list: 'papers' });
        // A DID's own part may be written encoded, as an address may be.
        expect(at(`/p/${encodeURIComponent(BOB)}`)).toStrictEqual({ publication: BOB });
        // The thread of a publication, at one of its replies.
        expect(at(`/p/${BOB}/r/${ALICE}`)).toStrictEqual({ publication: BOB, reply: ALICE });
        expect(pathOf({ publication: BOB, reply: ALICE })).toBe(`/p/${BOB}/r/${ALICE}`);
        // A publication read as part of a collection.
        expect(at(`/p/${BOB}/in/${ALICE}`)).toStrictEqual({ publication: BOB, within: ALICE });
        expect(pathOf({ publication: BOB, within: ALICE })).toBe(`/p/${BOB}/in/${ALICE}`);
        for (const path of [`/p/${BOB}/in`, `/p/${BOB}/in/`, `/p/${BOB}/in/not-a-did`, `/p/${BOB}/in/${ALICE}/more`, `/a/${BOB}/in/${ALICE}`]) {
            expect([path, at(path)]).toStrictEqual([path, null]);
        }
        for (const path of [`/p/${BOB}/r`, `/p/${BOB}/r/`, `/p/${BOB}/r/not-a-did`, `/p/not-a-did/r/${ALICE}`, `/p/${BOB}/x/${ALICE}`, `/p/${BOB}/r/${ALICE}/more`, `/a/${BOB}/r/${ALICE}`]) {
            expect([path, at(path)]).toStrictEqual([path, null]);
        }
        expect(at('/wallet')).toStrictEqual({ wallet: true });
        expect(pathOf({ wallet: true })).toBe('/wallet');
        expect(at('/notifications')).toStrictEqual({ notifications: true });
        expect(pathOf({ notifications: true })).toBe('/notifications');
        expect(at('/admin')).toStrictEqual({ admin: true });
        expect(pathOf({ admin: true })).toBe('/admin');
        for (const path of ['/admin/', '/admin/more']) {
            expect([path, at(path)]).toStrictEqual([path, null]);
        }
        expect(at(`/feeds/${BOB}`)).toStrictEqual({ feed: BOB });
        expect(pathOf({ feed: BOB })).toBe(`/feeds/${BOB}`);
        for (const path of ['/feeds', '/feeds/', '/feeds/not-a-did', `/feeds/${BOB}/`, `/feeds/${BOB}/more`]) {
            expect([path, at(path)]).toStrictEqual([path, null]);
        }
        for (const path of ['/wallet/', '/wallet/more', '/notifications/', '/notifications/more', '/', '/p/', '/p/not-a-did', `/x/${BOB}`, `/p/${BOB}/replies`, `/p/${BOB}/boosts/`, `/p/${BOB}/boosts/more`, `/a/${BOB}/boosts`, `/a/${BOB}/posts`, `/a/${BOB}/replies/more`, '/p/did:cid:<b>', '/p/%E0%A4%A', '/assets/index.js']) {
            expect([path, at(path)]).toStrictEqual([path, null]);
        }

        // An address is read back as the route it was made from.
        // A DID's own part may have colons in it.
        for (const route of [{ feed: BOB }, { publication: BOB }, { publication: BOB, reply: ALICE }, { publication: BOB, within: ALICE }, { publication: BOB, boosts: true as const }, { author: BOB, list: 'posts' as const }, { author: BOB, list: 'articles' as const }, { author: BOB, list: 'papers' as const }, { author: BOB, list: 'replies' as const }, { publication: 'did:web:example.org:users:alice' }]) {
            expect(at(pathOf(route))).toStrictEqual(route);
        }
        expect(pathOf(null)).toBe('/');
        expect(linkTo({ publication: BOB }, { origin: 'https://node.example' })).toBe(`https://node.example/p/${BOB}`);

    });

    it('names the articles and papers of a timeline and of a published feed, whose posts are at its own address', () => {
        const at = (pathname: string) => routeOf({ pathname });

        expect(at('/articles')).toStrictEqual({ timeline: 'articles' });
        expect(at('/papers')).toStrictEqual({ timeline: 'papers' });
        expect(pathOf({ timeline: 'articles' })).toBe('/articles');
        expect(pathOf({ timeline: 'papers' })).toBe('/papers');
        expect(pathOf({ timeline: 'posts' })).toBe('/');
        expect(at(`/f/${BOB}/articles`)).toStrictEqual({ published: BOB, list: 'articles' });
        expect(at(`/f/${BOB}/papers`)).toStrictEqual({ published: BOB, list: 'papers' });
        expect(pathOf({ published: BOB, list: 'papers' })).toBe(`/f/${BOB}/papers`);
        expect(pathOf({ published: BOB, list: 'posts' })).toBe(`/f/${BOB}`);
        for (const path of ['/posts', '/articles/', '/papers/more', '/replies', '/feeds', `/f/${BOB}/posts`, `/f/${BOB}/replies`, `/f/${BOB}/articles/`, `/f/${BOB}/papers/more`]) {
            expect([path, at(path)]).toStrictEqual([path, null]);
        }

        setRoot('/memepool/');
        try {
            expect(pathOf({ timeline: 'articles' })).toBe('/memepool/articles');
            expect(routeOf({ pathname: '/memepool/papers' })).toStrictEqual({ timeline: 'papers' });
            expect(routeOf({ pathname: `/memepool/f/${BOB}/articles` })).toStrictEqual({ published: BOB, list: 'articles' });
        }
        finally {
            setRoot('/');
        }
    });

    it('is under the path the pages are served at, wherever that is', () => {
        setRoot('/memepool/');
        try {
            expect(pathOf({ publication: BOB })).toBe(`/memepool/p/${BOB}`);
            expect(pathOf(null)).toBe('/memepool/');
            expect(pathOf({ wallet: true })).toBe('/memepool/wallet');
            expect(routeOf({ pathname: '/memepool/wallet' })).toStrictEqual({ wallet: true });
            expect(pathOf({ notifications: true })).toBe('/memepool/notifications');
            expect(routeOf({ pathname: '/memepool/notifications' })).toStrictEqual({ notifications: true });
            expect(pathOf({ feed: BOB })).toBe(`/memepool/feeds/${BOB}`);
            expect(routeOf({ pathname: `/memepool/feeds/${BOB}` })).toStrictEqual({ feed: BOB });
            expect(routeOf({ pathname: `/memepool/a/${BOB}/replies` })).toStrictEqual({ author: BOB, list: 'replies' });
            expect(pathOf({ publication: BOB, boosts: true })).toBe(`/memepool/p/${BOB}/boosts`);
            expect(routeOf({ pathname: `/memepool/p/${BOB}/boosts` })).toStrictEqual({ publication: BOB, boosts: true });
            expect(pathOf({ publication: BOB, reply: ALICE })).toBe(`/memepool/p/${BOB}/r/${ALICE}`);
            expect(routeOf({ pathname: `/memepool/p/${BOB}/r/${ALICE}` })).toStrictEqual({ publication: BOB, reply: ALICE });
            // A path that is not under the pages' own names nothing.
            expect(routeOf({ pathname: `/p/${BOB}` })).toBeNull();
            expect(linkTo({ author: BOB }, { origin: 'https://node.example' })).toBe(`https://node.example/memepool/a/${BOB}`);
        }
        finally {
            setRoot('/');
        }
    });

    it('opens the publication a link names, of whatever kind, for a reader who follows nobody', async () => {
        const { api, state } = services({ me: granted, timeline: both() });
        state.known['did:cid:2'] = post('did:cid:2', BOB, 'From Bob.');
        at('p/did:cid:2');
        render(<App api={api} />);

        expect(await screen.findByRole('button', { name: 'Back' })).toBeTruthy();
        expect(screen.getByText('From Bob.')).toBeTruthy();
        expect(screen.queryByText('From Alice.')).toBeNull();
        await waitFor(() => expect(api.thread).toHaveBeenCalledWith('did:cid:2'));
        // The link is still the address of what is shown.
        expect(window.location.pathname).toBe('/p/did:cid:2');
    });

    it('shows the author a link names, and the author\'s replies where it names them', async () => {
        const { api } = services({ me: granted, timeline: both() });
        at(`a/${BOB}`);
        render(<App api={api} />);

        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(screen.queryByText('From Alice.')).toBeNull();
        expect(lastRead(api)).toStrictEqual([[BOB], 0, ['post'], false]);

        cleanup();
        at(`a/${BOB}/replies`);
        render(<App api={api} />);
        expect(await screen.findByRole('heading', { name: /Replies/ })).toBeTruthy();
        await waitFor(() => expect(lastRead(api)).toStrictEqual([[BOB], 0, REPLIES]));
    });

    it('follows the reader from one thing to another, and back', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: both() });
        state.known['did:cid:2'] = post('did:cid:2', BOB, 'From Bob.');
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('From Alice.');
        expect(window.location.pathname).toBe('/');

        // To an author, to the author's replies, and to a post.
        await user.click(within(screen.getByText('From Bob.').closest('article')!).getByRole('button', { name: /Posts by this author|did:cid/ }));
        await waitFor(() => expect(window.location.pathname).toBe(`/a/${BOB}`));
        await user.click(screen.getByRole('tab', { name: 'Replies' }));
        await waitFor(() => expect(window.location.pathname).toBe(`/a/${BOB}/replies`));
        await user.click(screen.getByRole('tab', { name: 'Posts' }));
        await user.click((await screen.findByText('From Bob.')).closest('article')!);
        await waitFor(() => expect(window.location.pathname).toBe('/p/did:cid:2'));

        // Back to the reader's own timeline, which has no name.
        await user.click(screen.getByRole('button', { name: 'Back' }));
        await user.click(await screen.findByRole('link', { name: 'Memepool' }));
        await waitFor(() => expect(window.location.pathname).toBe('/'));
        expect(await screen.findByText('From Alice.')).toBeTruthy();

        // The browser's own back and forward show what each address names.
        go(`a/${BOB}`);
        await waitFor(() => expect(screen.queryByText('From Alice.')).toBeNull());
        expect(lastRead(api)).toStrictEqual([[BOB], 0, ['post'], false]);
        go('p/did:cid:2');
        expect(await screen.findByRole('button', { name: 'Back' })).toBeTruthy();
        go('');
        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(screen.getByLabelText('Post')).toBeTruthy();

        // And the browser's history itself, a step back and a step forward.
        window.history.back();
        expect(await screen.findByRole('button', { name: 'Back' })).toBeTruthy();
        expect(window.location.pathname).toBe('/p/did:cid:2');
        window.history.back();
        await waitFor(() => expect(window.location.pathname).toBe(`/a/${BOB}`));
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Back' })).toBeNull());
        expect(lastRead(api)).toStrictEqual([[BOB], 0, ['post'], false]);
        window.history.forward();
        expect(await screen.findByRole('button', { name: 'Back' })).toBeTruthy();
        expect(window.location.pathname).toBe('/p/did:cid:2');
    });

    it('gives each post a link to itself, and an author one, to copy', async () => {
        const { api } = services({ me: granted, timeline: both() });
        const copied: string[] = [];
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
        render(<App api={api} />);

        const article = (await screen.findByText('From Alice.')).closest('article')!;

        // The time is the link, as it is elsewhere.
        expect(within(article).getByRole('link', { name: /2026|Nov|21/ }).getAttribute('href')).toBe('/p/did:cid:1');
        fireEvent.click(article);
        fireEvent.click(await screen.findByRole('button', { name: 'More' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link' }));
        await waitFor(() => expect(copied).toStrictEqual([`${window.location.origin}/p/did:cid:1`]));

        fireEvent.click(within(document.querySelector('article.post') as HTMLElement).getByRole('button', { name: /Posts by this author|did:cid/ }));
        fireEvent.click(within(await waitFor(() => document.querySelector('.author') as HTMLElement)).getByRole('button', { name: 'Copy link' }));
        await waitFor(() => expect(copied[1]).toBe(`${window.location.origin}/a/${ALICE}`));
    });

    it('says so when a link names nothing published, and shows the timeline', async () => {
        const { api } = services({ me: granted, timeline: both() });
        at('p/did:cid:none');
        render(<App api={api} />);

        expect((await screen.findByRole('alert')).textContent).toMatch(/Nothing is published at that link/);
        // The timeline is read after, and what it says of the link stays.
        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(screen.getByRole('alert').textContent).toMatch(/Nothing is published at that link/);
    });

    it('shows the reader\'s timeline for a link to nothing, whatever was shown, until the reader goes elsewhere', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: both() });
        state.known['did:cid:2'] = post('did:cid:2', BOB, 'From Bob.');
        at('p/did:cid:2');
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByRole('button', { name: 'Back' });
        go('p/did:cid:none');

        expect((await screen.findByRole('alert')).textContent).toMatch(/Nothing is published at that link/);
        expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(window.location.pathname).toBe('/p/did:cid:none');

        // From an author's list as well, and it is said no longer once the reader has gone on.
        go(`a/${BOB}`);
        await waitFor(() => expect(screen.queryByText('From Alice.')).toBeNull());
        expect(screen.queryByRole('alert')).toBeNull();
        go('p/did:cid:none');
        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(screen.getByRole('alert').textContent).toMatch(/Nothing is published/);
        await user.click(screen.getByText('From Bob.').closest('article')!);
        await waitFor(() => expect(window.location.pathname).toBe('/p/did:cid:2'));
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('does not open a boosted post that was asked for before the reader went elsewhere', async () => {
        const original = post('did:cid:2', BOB, 'From Bob.');
        const boost = post('did:cid:9', ALICE, '', { memeplex: { kind: 'post', author: ALICE, target: 'did:cid:2', targetVersion: 'op-did:cid:2' } });
        const { api, state } = services({ me: granted, timeline: [boost] });
        state.revisions['did:cid:2 op-did:cid:2'] = original;
        render(<App api={api} />);
        const user = userEvent.setup();

        const article = (await screen.findByText('From Bob.')).closest('article')!;
        let answer!: (found: Publication) => void;
        vi.mocked(api.publication).mockImplementation(() => new Promise(resolve => { answer = resolve; }));

        // Open is pressed, and the reader goes to an author before the post is read.
        await user.click(article);
        go(`a/${BOB}`);
        await waitFor(() => expect(lastRead(api)).toStrictEqual([[BOB], 0, ['post'], false]));
        answer(original);
        await new Promise(resolve => setTimeout(resolve, 50));

        expect(window.location.pathname).toBe(`/a/${BOB}`);
        expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    });

    it('opens nothing its author has withdrawn', async () => {
        const { api, state } = services({ me: granted, timeline: both() });
        state.known['did:cid:2'] = post('did:cid:2', BOB, 'From Bob.', { state: 'withdrawn' });
        at('p/did:cid:2');
        render(<App api={api} />);

        expect((await screen.findByRole('alert')).textContent).toMatch(/Nothing is published at that link/);
        expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    });

    it('gives a boost the link of the post it is of', async () => {
        const original = post('did:cid:2', BOB, 'From Bob.');
        const boost = post('did:cid:9', ALICE, '', { memeplex: { kind: 'post', author: ALICE, target: 'did:cid:2', targetVersion: 'op-did:cid:2' } });
        const { api, state } = services({ me: granted, timeline: [boost] });
        state.known['did:cid:2'] = original;
        state.revisions['did:cid:2 op-did:cid:2'] = original;
        const copied: string[] = [];
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
        render(<App api={api} />);

        const article = (await screen.findByText('From Bob.')).closest('article')!;

        expect(within(article).getByRole('link', { name: /2026|Nov|21/ }).getAttribute('href')).toBe('/p/did:cid:2');
        // The boost opens the post, whose link is the one to give on.
        fireEvent.click(article);
        fireEvent.click(await screen.findByRole('button', { name: 'More' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link' }));
        await waitFor(() => expect(copied).toStrictEqual([`${window.location.origin}/p/did:cid:2`]));
    });

    it('does not show a publication an address named once the reader has gone elsewhere', async () => {
        const { api, state } = services({ me: granted, timeline: both() });
        let answer!: (found: Publication) => void;
        vi.mocked(api.publication).mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
        at('p/did:cid:2');
        render(<App api={api} />);
        const user = userEvent.setup();

        // The reader opens another post while the link's is still being read.
        state.known['did:cid:1'] = post('did:cid:1', ALICE, 'From Alice.');
        await user.click((await screen.findByText('From Alice.')).closest('article')!);
        await waitFor(() => expect(window.location.pathname).toBe('/p/did:cid:1'));
        answer(post('did:cid:2', BOB, 'From Bob.'));
        await new Promise(resolve => setTimeout(resolve, 50));

        expect(window.location.pathname).toBe('/p/did:cid:1');
        expect(screen.getByText('From Alice.')).toBeTruthy();
        expect(screen.queryByText('From Bob.')).toBeNull();
    });
});

describe('finding publications and authors', () => {
    const CAROL = 'did:cid:bagaaieracarolcarolcarolcarolcarolcarolcarolcarolcarolcaro';
    const tagged = (did: string, author: string, text: string, tags: string[]) => post(did, author, text, { memeplex: { kind: 'post', author, text, tags } });
    const found = () => [
        tagged('did:cid:1', BOB, 'Anchoring on a chain.', ['archon', 'chains']),
        post('did:cid:2', CAROL, 'Nothing about that.'),
        tagged('did:cid:3', CAROL, 'Anchoring again, by Carol.', ['archon']),
    ];
    // Services whose user reads through their feed, Home.
    const signedIn = (timeline = found()) => {
        const made = services({ me: granted, timeline });

        blockingIn(made.state, [], [BOB]);
        for (const each of timeline) {
            made.state.known[each.did!] = each;
        }

        return made;
    };
    const listedTexts = (name: string) => [...screen.getByRole('region', { name }).querySelectorAll('article.post .markdown')].map(each => each.textContent?.trim());

    it('searches from the header, through the user\'s feed, and lists publications and authors at the search address', async () => {
        const { api, state } = signedIn();
        state.people[BOB] = { name: 'Bob' };
        state.people[CAROL] = { name: 'Carol Builder' };
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('Anchoring on a chain.');
        await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'anchoring{Enter}');

        await waitFor(() => expect(window.location.pathname + window.location.search).toBe('/search?q=anchoring'));
        await waitFor(() => expect(listedTexts('Publications')).toStrictEqual(['Anchoring on a chain.', 'Anchoring again, by Carol.']));
        // Read through the user's feed, which applies its lists.
        expect(api.through).toHaveBeenCalledWith(HOME_FEED);
        expect(api.search).toHaveBeenCalledWith('anchoring', 0);
        expect(screen.getByRole('heading', { name: 'Search for anchoring' })).toBeTruthy();
        // Nothing is marked new, and the timeline is not shown.
        expect(screen.queryByRole('heading', { name: /^Timeline/ })).toBeNull();

        await user.clear(screen.getByRole('searchbox', { name: 'Search' }));
        await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'builder{Enter}');
        const authors = await screen.findByRole('region', { name: 'Authors' });
        const result = await within(authors).findByRole('link', { name: /Carol Builder/ });

        // A name is shown as text, with the shortened DID beside it, and links to the author's page.
        expect(result.getAttribute('href')).toBe(pathOf({ author: CAROL }));
        expect(result.textContent).toContain(short(CAROL));
        expect(within(authors).queryByText('Bob')).toBeNull();
        expect(within(authors).getByText(/anyone can use any name/)).toBeTruthy();
        // Following is offered on the author's page, not on the result.
        expect(within(authors).queryByRole('button', { name: 'Follow' })).toBeNull();

        await user.click(result);
        await waitFor(() => expect(window.location.pathname).toBe(`/a/${CAROL}`));
        expect(await screen.findByRole('button', { name: 'Follow' })).toBeTruthy();

        // Back goes to the search, read again.
        act(() => { window.history.back(); });
        await waitFor(() => expect(window.location.search).toBe('?q=builder'));
        expect(await screen.findByRole('region', { name: 'Authors' })).toBeTruthy();
    });

    it('shows what was published recently for an empty search, and opens a result', async () => {
        const { api } = signedIn();
        window.history.replaceState(null, '', '/search');
        render(<App api={api} />);
        const user = userEvent.setup();

        await waitFor(() => expect(listedTexts('Recent')).toStrictEqual(['Anchoring on a chain.', 'Nothing about that.', 'Anchoring again, by Carol.']));
        expect(api.recent).toHaveBeenCalledWith(0);
        expect(api.search).not.toHaveBeenCalled();
        expect(screen.queryByRole('region', { name: 'Authors' })).toBeNull();

        await user.click(screen.getByText('Nothing about that.').closest('article')!);
        await waitFor(() => expect(window.location.pathname).toBe('/p/did:cid:2'));
        await user.click(await screen.findByRole('button', { name: 'Back' }));
        await waitFor(() => expect(window.location.pathname).toBe('/search'));
        expect(await screen.findByRole('region', { name: 'Recent' })).toBeTruthy();
    });

    it('links a publication\'s own tags to the page of that tag, which lists the publications with it', async () => {
        const { api, state } = signedIn();
        state.responses = { boosts: [], tags: [{ tag: 'news', authors: [CAROL] }] };
        render(<App api={api} />);
        const user = userEvent.setup();

        const card = (await screen.findByText('Anchoring on a chain.')).closest('article')!;
        const tags = within(card).getByLabelText('Tags');

        expect([...tags.querySelectorAll('a')].map(each => [each.textContent, each.getAttribute('href')]))
            .toStrictEqual([['#archon', '/t/archon'], ['#chains', '/t/chains']]);

        await user.click(within(tags).getByRole('link', { name: '#archon' }));
        await waitFor(() => expect(window.location.pathname).toBe('/t/archon'));
        await waitFor(() => expect(listedTexts('Publications')).toStrictEqual(['Anchoring on a chain.', 'Anchoring again, by Carol.']));
        expect(api.tagged).toHaveBeenCalledWith('archon', 0);
        expect(screen.getByRole('heading', { name: 'Tagged archon' })).toBeTruthy();

        // A tag readers applied stays a control on the open post.
        await user.click(screen.getByText('Anchoring on a chain.').closest('article')!);
        expect(await screen.findByRole('button', { name: named('Add tag news') })).toBeTruthy();
    });

    it('reads a tag with a slash in it from its address', async () => {
        const { api, state } = signedIn([tagged('did:cid:9', BOB, 'Either way.', ['and/or'])]);
        void state;
        window.history.replaceState(null, '', pathOf({ tag: 'and/or' }));
        render(<App api={api} />);

        expect(window.location.pathname).toBe('/t/and%2For');
        await waitFor(() => expect(listedTexts('Publications')).toStrictEqual(['Either way.']));
        expect(api.tagged).toHaveBeenCalledWith('and/or', 0);
    });

    it('collapses a result a labeller in the user\'s feed labelled with a hiding label', async () => {
        const { api, state } = signedIn();
        state.feeds = [{ did: HOME_FEED, feed: homeOf([], { labellers: [CAROL] }), version: 'v0' }];
        state.labels['did:cid:1'] = [{ tag: 'spam', author: CAROL }];
        window.history.replaceState(null, '', '/search?q=anchoring');
        render(<App api={api} />);

        const line = await screen.findByText((_, element) => element?.tagName === 'P' && element.classList.contains('collapsed') && /^Post labelled spam by /.test(element.textContent ?? ''));
        expect(line).toBeTruthy();
        expect(screen.queryByText('Anchoring on a chain.')).toBeNull();
        expect(screen.getByText('Anchoring again, by Carol.')).toBeTruthy();
    });

    it('leaves out a blocked author\'s results, and what the user withdrew', async () => {
        const { api, state } = signedIn();
        state.feeds = [{ did: HOME_FEED, feed: homeOf([], { hides: [CAROL] }), version: 'v0' }];
        localStorage.setItem(`memepool.withdrawn.${ALICE}`, JSON.stringify(['did:cid:1']));
        window.history.replaceState(null, '', '/search');
        render(<App api={api} />);

        await screen.findByRole('region', { name: 'Recent' });
        await waitFor(() => expect(screen.getByText('Nothing found.')).toBeTruthy());
    });

    it('lets a visitor search, with the site\'s labellers where the site names no feed', async () => {
        siteNames(CAROL);
        const { api, state } = services({ timeline: found() });
        state.labels['did:cid:3'] = [{ tag: 'nsfw', author: CAROL }];
        window.history.replaceState(null, '', '/search?q=anchoring');
        try {
            render(<App api={api} />);

            await screen.findByText('Anchoring on a chain.');
            expect(api.labelledBy).toHaveBeenCalledWith([CAROL], ['spam', 'nsfw']);
            await screen.findByText((_, element) => element?.tagName === 'P' && element.classList.contains('collapsed') && /^Post labelled nsfw by /.test(element.textContent ?? ''));
            // The page is shown in place of the sign-in a visitor gets at the landing address.
            expect(screen.queryByRole('button', { name: 'Sign in with your wallet' })).toBeNull();
            expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
            expect(api.through).not.toHaveBeenCalled();
        }
        finally {
            document.head.querySelectorAll('meta[name="memepool:labellers"]').forEach(tag => tag.remove());
        }
    });

    it('names the search page and a tag\'s page by their addresses', () => {
        expect(pathOf({ search: '' })).toBe('/search');
        expect(pathOf({ search: '  two words ' })).toBe('/search?q=two+words');
        expect(pathOf({ tag: 'and/or' })).toBe('/t/and%2For');
        expect(routeOf({ pathname: '/search', search: '?q=two+words' })).toStrictEqual({ search: 'two words' });
        expect(routeOf({ pathname: '/search' })).toStrictEqual({ search: '' });
        expect(routeOf({ pathname: '/t/and%2For' })).toStrictEqual({ tag: 'and/or' });
        expect(routeOf({ pathname: '/t/%E0%A4%A' })).toBeNull();
        expect(routeOf({ pathname: `/t/${'x'.repeat(65)}` })).toBeNull();
        expect(routeOf({ pathname: '/t/a/b' })).toBeNull();
    });

    it('reads the views through the feed from the Memepool service, or from the indexer with the labellers', async () => {
        const asked: string[] = [];
        const fetcher = (async (url: string) => {
            asked.push(url);

            return new Response(JSON.stringify({ total: 0, publications: [], authors: [] }), { status: 200 });
        }) as unknown as typeof fetch;
        const base = createApi({ memepool: '/memepool', memeplex: '/memeplex' }, fetcher);
        const feed = 'did:cid:bagaaierafeed';
        const named = `feed=${encodeURIComponent(feed)}`;

        await base.through(feed).search('a b', 50);
        await base.through(feed).tagged('and/or');
        await base.through(feed).recent();
        await base.through(feed).authors('bob');
        await base.labelledBy([CAROL], ['spam']).recent(50);
        expect(asked).toStrictEqual([
            `/memepool/api/v1/search?q=a+b&offset=50&${named}`,
            `/memepool/api/v1/tagged?tag=and%2For&${named}`,
            `/memepool/api/v1/recent?${named}`,
            `/memepool/api/v1/authors?q=bob&${named}`,
            `/memeplex/api/v1/recent?offset=50&labellers=${encodeURIComponent(CAROL)}&hideLabels=spam`,
        ]);
    });
});

describe('a visitor, who has not signed in', () => {
    const both = () => [post('did:cid:1', ALICE, 'From Alice.'), post('did:cid:2', BOB, 'From Bob.')];
    const at = (hash: string) => window.history.replaceState(null, '', `/${hash}`);
    const lastRead = (api: Api) => vi.mocked(api.timeline).mock.calls.slice(-1)[0];

    it('reads the publication a link names, with its author, and is offered nothing that publishes', async () => {
        const { api, state } = services({ timeline: both() });
        state.known['did:cid:2'] = post('did:cid:2', BOB, 'From Bob.');
        state.people[BOB] = { name: 'Bob B.' };
        state.responses = { boosts: [{ author: ALICE, did: 'did:cid:b' }], tags: [] } as never;
        at('p/did:cid:2');
        render(<App api={api} />);

        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(await screen.findByText('Bob B.')).toBeTruthy();
        expect(api.thread).toHaveBeenCalledWith('did:cid:2');
        // Nobody is signed in, and nothing is asked that needs someone to be.
        expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
        expect(screen.queryByRole('link', { name: 'Settings' })).toBeNull();
        expect(screen.queryByRole('heading', { name: /Let Memepool publish for you/ })).toBeNull();
        for (const name of ['Boost', 'Reply', 'Edit', 'Add image', 'Withdraw', 'Follow']) {
            expect([name, screen.queryByRole('button', { name })]).toStrictEqual([name, null]);
        }
        expect(screen.queryByLabelText('Reply')).toBeNull();
        expect(api.state).not.toHaveBeenCalled();
        expect(api.publish).not.toHaveBeenCalled();
        // A link to copy is theirs to give on, and nothing that changes the post.
        expect(await offered(userEvent.setup())).toStrictEqual(['Copy link', 'Copy embed', 'Copy DID', 'View source']);
    });

    it('sees the counts under a listed post, and nothing that publishes or saves', async () => {
        const { api, state } = services({ timeline: both() });
        state.listed['did:cid:2'] = { boosts: [], tags: [], replies: 1 };
        at(`a/${BOB}`);
        render(<App api={api} />);

        const row = within(await waitFor(() => screen.getByText('From Bob.').closest('article')!.querySelector<HTMLElement>('.actions')!));

        expect(await row.findByText('1 reply')).toBeTruthy();
        expect(row.getByText('0 boosts')).toBeTruthy();
        expect(row.getAllByRole('button').map(each => each.getAttribute('aria-label'))).toStrictEqual(['Copy link']);
    });

    it('reads an author a link names, and the author\'s replies, and goes from one thing to another', async () => {
        const { api, state } = services({ timeline: both() });
        state.known['did:cid:2'] = post('did:cid:2', BOB, 'From Bob.');
        at(`a/${BOB}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(screen.queryByText('From Alice.')).toBeNull();
        expect(lastRead(api)).toStrictEqual([[BOB], 0, ['post'], false]);
        // They have nobody to follow as.
        expect(screen.queryByRole('button', { name: 'Follow' })).toBeNull();
        expect(screen.queryByLabelText('Post')).toBeNull();

        await user.click(screen.getByRole('tab', { name: 'Replies' }));
        await waitFor(() => expect(lastRead(api)).toStrictEqual([[BOB], 0, REPLIES]));
        await user.click(screen.getByRole('tab', { name: 'Posts' }));
        await user.click((await screen.findByText('From Bob.')).closest('article')!);
        await waitFor(() => expect(window.location.pathname).toBe('/p/did:cid:2'));
        expect(await screen.findByRole('button', { name: 'Back' })).toBeTruthy();
    });

    it('is asked to sign in where the address names nothing, and reads no timeline', async () => {
        const { api } = services({ timeline: both() });
        render(<App api={api} />);

        expect(await screen.findByRole('button', { name: 'Sign in with your wallet' })).toBeTruthy();
        expect(screen.queryByRole('heading', { name: /Timeline/ })).toBeNull();
        expect(api.timeline).not.toHaveBeenCalled();
    });

    it('is told at the landing address what Memepool is and what publishing takes, above the sign-in', async () => {
        const { api } = services({ timeline: both() });
        render(<App api={api} />);

        const signIn = await screen.findByRole('button', { name: 'Sign in with your wallet' });
        const about = screen.getByRole('heading', { name: 'What this is' }).closest('section')!;
        const steps = screen.getByRole('heading', { name: 'To publish here' }).closest('section')!;

        expect(about.textContent).toContain('Memepool is a place to publish posts, articles and papers. Each one is published under its author\'s own identity and anchored on a public blockchain, so anyone can check who wrote it and when.');
        expect(about.textContent).toContain('Reading needs nothing. A link to a post or an author opens it for anyone.');
        expect(about.textContent).toContain('Publishing needs an Archon wallet. The wallet holds your key and your identity; this site never holds either.');
        const items = within(within(steps).getByRole('list')).getAllByRole('listitem');

        expect(items.map(item => item.textContent)).toStrictEqual([
            'Get a wallet. It is an app that keeps your identity and its key on your own device. There is no email and no password, and this site never sees the key.Get a wallet',
            'Sign in. Press the button below, then scan the code with your wallet or open the link on this device.',
            'Give this site permission to publish for you. You approve it in your wallet, where you can limit it and take it back at any time.',
        ]);
        expect(items.map(item => item.querySelector('strong')?.textContent)).toStrictEqual([
            'Get a wallet.',
            'Sign in.',
            'Give this site permission to publish for you.',
        ]);
        expect(within(steps).getByRole('list').tagName).toBe('OL');
        expect(within(steps).getByText('Already have a wallet? Sign in below.').className).toBe('muted');
        // The introduction, then the steps, then the sign-in.
        expect(about.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(steps.compareDocumentPosition(signIn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(screen.getByText('Memepool publishes for you with your permission. Your key stays in your wallet.')).toBeTruthy();
    });

    it('is offered nothing to follow or press in the introduction and the steps but the way to get a wallet', async () => {
        const { api } = services({ timeline: both() });
        render(<App api={api} />);

        await screen.findByRole('button', { name: 'Sign in with your wallet' });
        for (const heading of ['What this is', 'To publish here']) {
            const section = screen.getByRole('heading', { name: heading }).closest('section')!;

            expect([heading, within(section).queryAllByRole('link').map(link => link.textContent), within(section).queryAllByRole('button')])
                .toStrictEqual([heading, heading === 'To publish here' ? ['Get a wallet'] : [], []]);
        }
    });

    it('is not told what Memepool is when signing in from a publication', async () => {
        const { api, state } = services({ timeline: both() });
        state.known['did:cid:2'] = post('did:cid:2', BOB, 'From Bob.');
        at('p/did:cid:2');
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('From Bob.');
        await user.click(screen.getByRole('button', { name: 'Sign in' }));

        expect(await screen.findByRole('button', { name: 'Sign in with your wallet' })).toBeTruthy();
        expect(screen.queryByRole('heading', { name: 'What this is' })).toBeNull();
        expect(screen.queryByRole('heading', { name: 'To publish here' })).toBeNull();
    });

    it('is told nothing of what Memepool is once signed in', async () => {
        const { api } = services({ me: granted, timeline: both() });
        render(<App api={api} />);

        expect(await screen.findByRole('heading', { name: /Timeline/ })).toBeTruthy();
        expect(screen.queryByRole('heading', { name: 'What this is' })).toBeNull();
        expect(screen.queryByRole('heading', { name: 'To publish here' })).toBeNull();
    });

    it('is told when a link names nothing published, and asked to sign in', async () => {
        const { api } = services({ timeline: both() });
        at('p/did:cid:none');
        render(<App api={api} />);

        expect((await screen.findByRole('alert')).textContent).toMatch(/Nothing is published at that link/);
        expect(screen.getByRole('button', { name: 'Sign in with your wallet' })).toBeTruthy();
    });

    it('signs in from what they are reading, and is still there, with what a reader may do', async () => {
        const { api, state } = services({ timeline: both() });
        state.known['did:cid:2'] = post('did:cid:2', BOB, 'From Bob.');
        vi.mocked(api.login).mockImplementation(async body => {
            if (body?.confirm === ALICE) {
                state.me = granted;
                return { did: ALICE };
            }
            return { answered: ALICE };
        });
        at('p/did:cid:2');
        render(<App api={api} pollMs={10} />);
        const user = userEvent.setup();

        await screen.findByText('From Bob.');
        await user.click(screen.getByRole('button', { name: 'Sign in' }));
        await user.click(await screen.findByRole('button', { name: 'Sign in with your wallet' }));
        await user.click(await screen.findByRole('button', { name: 'This is me' }));

        expect(await screen.findByRole('link', { name: 'Settings' })).toBeTruthy();
        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(window.location.pathname).toBe('/p/did:cid:2');
        expect(await screen.findByLabelText('Reply')).toBeTruthy();
    });

    it('keeps a sign-in that is under way when they go back from what they were reading, and return', async () => {
        const { api, state } = services({ timeline: both() });
        state.known['did:cid:2'] = post('did:cid:2', BOB, 'From Bob.');
        vi.mocked(api.login).mockResolvedValue({ answered: ALICE });
        at('p/did:cid:2');
        render(<App api={api} pollMs={10} />);
        const user = userEvent.setup();

        await screen.findByText('From Bob.');
        await user.click(screen.getByRole('button', { name: 'Sign in' }));
        await user.click(await screen.findByRole('button', { name: 'Sign in with your wallet' }));
        expect(await screen.findByRole('button', { name: 'This is me' })).toBeTruthy();

        // Back from the post, to where the address names nothing.
        await user.click(screen.getByRole('button', { name: 'Back' }));
        await waitFor(() => expect(screen.queryByText('From Bob.')).toBeNull());
        expect(screen.getByRole('button', { name: 'This is me' })).toBeTruthy();
        expect(api.challenge).toHaveBeenCalledTimes(1);

        window.history.replaceState(null, '', '/p/did:cid:2');
        fireEvent(window, new PopStateEvent('popstate'));
        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'This is me' })).toBeTruthy();
        expect(api.challenge).toHaveBeenCalledTimes(1);
    });

    it('keeps a sign-in started where the address names nothing when they go on to something', async () => {
        const { api, state } = services({ timeline: both() });
        state.known['did:cid:2'] = post('did:cid:2', BOB, 'From Bob.');
        vi.mocked(api.login).mockResolvedValue({ answered: ALICE });
        render(<App api={api} pollMs={10} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Sign in with your wallet' }));
        expect(await screen.findByRole('button', { name: 'This is me' })).toBeTruthy();

        window.history.pushState(null, '', '/p/did:cid:2');
        fireEvent(window, new PopStateEvent('popstate'));

        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'This is me' })).toBeTruthy();
        expect(api.challenge).toHaveBeenCalledTimes(1);
    });

    it('is not left waiting when they go back while a link within what they read is looked up', async () => {
        const { api, state } = services({ timeline: both() });
        state.known['did:cid:2'] = post('did:cid:2', BOB, 'From Bob.');
        at('p/did:cid:2');
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('From Bob.');
        // A link to another publication is followed, and its lookup does not answer.
        vi.mocked(api.publication).mockImplementation(() => new Promise(() => undefined));
        window.history.pushState(null, '', '/p/did:cid:1');
        fireEvent(window, new PopStateEvent('popstate'));
        await user.click(screen.getByRole('button', { name: 'Back' }));

        expect(await screen.findByRole('button', { name: 'Sign in with your wallet' })).toBeTruthy();
        expect(screen.queryByText('Loading…')).toBeNull();
    });

    it('is a visitor once more after signing out, and reads what was being read on going back to it', async () => {
        const { api, state } = services({ me: granted, timeline: both() });
        state.known['did:cid:2'] = post('did:cid:2', BOB, 'From Bob.');
        at('p/did:cid:2');
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByLabelText('Reply');
        await signOutFrom(user);

        // The settings page needs a user, so a visitor there is asked to sign in.
        expect(await screen.findByRole('button', { name: 'Sign in with your wallet' })).toBeTruthy();
        expect(window.location.pathname).toBe('/settings');

        window.history.pushState(null, '', '/p/did:cid:2');
        fireEvent(window, new PopStateEvent('popstate'));

        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(await screen.findByRole('button', { name: 'Sign in' })).toBeTruthy();
        expect(screen.queryByLabelText('Reply')).toBeNull();
    });
});

describe('the web wallet the site names, and the page on getting a wallet', () => {
    // The wallet as the service names it, in the page's head.
    const naming = (content: string) => {
        const tag = document.createElement('meta');

        tag.name = 'memepool:wallet';
        tag.content = content;
        document.head.append(tag);
    };

    afterEach(() => {
        document.head.querySelectorAll('meta[name="memepool:wallet"]').forEach(tag => tag.remove());
    });

    const opensApart = (link: HTMLElement) => [link.getAttribute('target'), link.getAttribute('rel')];
    const RELEASES = 'https://github.com/archetech/archon/releases/latest';
    // The page on getting a wallet, once it is shown.
    const guide = async () => (await screen.findByRole('heading', { name: 'Get an Archon wallet' })).closest('main')!;
    // A section of that page, by its heading.
    const kind = (name: string) => screen.getByRole('heading', { name }).closest('section')!;

    it('links from the steps to the page on getting a wallet, in the same tab, as the only link in the introduction', async () => {
        for (const wallet of ['https://wallet.example', '']) {
            if (wallet) {
                naming(wallet);
            }
            const { api } = services();
            render(<App api={api} />);
            const user = userEvent.setup();

            await screen.findByRole('button', { name: 'Sign in with your wallet' });
            const steps = screen.getByRole('heading', { name: 'To publish here' }).closest('section')!;
            const get = within(steps).getByRole('link', { name: 'Get a wallet' });

            expect([wallet, get.getAttribute('href'), get.getAttribute('target')]).toStrictEqual([wallet, '/wallet', null]);
            // It is in the first step, on its own line.
            expect(get.closest('li')).toBe(within(steps).getAllByRole('listitem')[0]);
            expect(get.closest('li > p')).toBeTruthy();
            expect(screen.getAllByRole('link').filter(link => link.closest('section.intro'))).toStrictEqual([get]);
            expect(screen.queryAllByRole('button').filter(button => button.closest('section.intro'))).toStrictEqual([]);

            await user.click(get);
            await guide();
            expect(window.location.pathname).toBe('/wallet');
            expect(screen.queryByRole('heading', { name: 'To publish here' })).toBeNull();
            expect(screen.queryByRole('button', { name: 'Sign in with your wallet' })).toBeNull();
            cleanup();
            document.head.querySelectorAll('meta[name="memepool:wallet"]').forEach(tag => tag.remove());
            window.history.replaceState(null, '', '/');
        }
    });

    it('lists the three kinds of wallet where the site names a web wallet, each with where to get it', async () => {
        naming('https://wallet.example');
        window.history.replaceState(null, '', '/wallet');
        render(<App api={services().api} />);

        const page = await guide();

        expect(page.textContent).toContain('A wallet keeps your identity and its key on your own device. You make an identity in it once, and use it to sign in here and anywhere else that takes an Archon identity. Any of the kinds below works here.');
        expect(within(page).getAllByRole('heading', { level: 3 }).map(heading => heading.textContent))
            .toStrictEqual(['In your browser', 'Browser extension', 'Android app', 'Once you have one']);

        const browser = kind('In your browser');
        const web = within(browser).getByRole('link', { name: 'Open the web wallet' });

        expect(browser.textContent).toContain('Nothing to install. The wallet runs in a browser tab and keeps your identity in that browser, on this device.');
        expect([web.getAttribute('href'), ...opensApart(web)]).toStrictEqual(['https://wallet.example/', '_blank', 'noopener noreferrer']);

        const extension = kind('Browser extension');
        const download = within(extension).getByRole('link', { name: 'Download from the latest release' });

        expect(extension.textContent).toContain('For Chrome and other Chromium browsers. The wallet sits in your browser\'s toolbar and answers sign-in links on its own.');
        expect(extension.textContent).toContain('It is installed by hand: unzip the Chrome file into a folder you will keep, open your browser\'s extensions page, turn on Developer mode and choose Load unpacked.');
        expect(within(extension).getByText('The Firefox file is not signed, and Firefox loads it only until it restarts.').className).toBe('muted');
        expect([download.getAttribute('href'), ...opensApart(download)]).toStrictEqual([RELEASES, '_blank', 'noopener noreferrer']);

        const android = kind('Android app');
        const apk = within(android).getByRole('link', { name: 'Download from the latest release' });

        expect(android.textContent).toContain('For a phone. It scans a sign-in code with the camera.');
        expect(android.textContent).toContain('It is installed by hand from the downloaded file, which your phone will ask you to allow.');
        expect([apk.getAttribute('href'), ...opensApart(apk)]).toStrictEqual([RELEASES, '_blank', 'noopener noreferrer']);

        const then = kind('Once you have one');

        expect(within(within(then).getByRole('list')).getAllByRole('listitem').map(item => item.textContent)).toStrictEqual([
            'Set a passphrase. It protects the wallet on this device.',
            'Create an identity.',
            'Come back here and sign in.',
        ]);
        expect(within(then).getByRole('list').tagName).toBe('OL');
        // Nothing on it is a stranger's text.
        expect(page.querySelector('.markdown')).toBeNull();
    });

    it('lists two kinds where the site names no web wallet', async () => {
        window.history.replaceState(null, '', '/wallet');
        render(<App api={services().api} />);

        const page = await guide();

        expect(within(page).getAllByRole('heading', { level: 3 }).map(heading => heading.textContent))
            .toStrictEqual(['Browser extension', 'Android app', 'Once you have one']);
        expect(screen.queryByRole('link', { name: 'Open the web wallet' })).toBeNull();
        expect(screen.getAllByRole('link', { name: 'Download from the latest release' }).map(link => link.getAttribute('href'))).toStrictEqual([RELEASES, RELEASES]);
    });

    it('goes back to the landing address in the same tab', async () => {
        window.history.replaceState(null, '', '/wallet');
        render(<App api={services().api} />);
        const user = userEvent.setup();

        await guide();
        const back = screen.getByRole('link', { name: 'Back to Memepool' });

        expect([back.getAttribute('href'), back.getAttribute('target')]).toStrictEqual(['/', null]);
        await user.click(back);

        expect(await screen.findByRole('heading', { name: 'To publish here' })).toBeTruthy();
        expect(window.location.pathname).toBe('/');
        expect(screen.queryByRole('heading', { name: 'Get an Archon wallet' })).toBeNull();
    });

    it('goes from itself to whatever the history names next: a publication read late, an author, the landing address', async () => {
        const go = (path: string) => {
            window.history.pushState(null, '', path);
            fireEvent(window, new PopStateEvent('popstate'));
        };
        const { api, state } = services();
        let answer!: (found: Publication) => void;
        vi.mocked(api.publication).mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
        window.history.replaceState(null, '', '/wallet');
        render(<App api={api} />);

        await guide();
        go('/p/did:cid:2');
        await new Promise(resolve => setTimeout(resolve, 50));
        answer(post('did:cid:2', BOB, 'From Bob.'));

        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(window.location.pathname).toBe('/p/did:cid:2');
        expect(screen.queryByRole('heading', { name: 'Get an Archon wallet' })).toBeNull();

        go('/wallet');
        await guide();
        state.timeline = [post('did:cid:3', BOB, 'Also from Bob.')];
        go(`/a/${BOB}`);
        expect(await screen.findByText('Also from Bob.')).toBeTruthy();
        expect(window.location.pathname).toBe(`/a/${BOB}`);
        expect(screen.queryByRole('heading', { name: 'Get an Archon wallet' })).toBeNull();

        go('/wallet');
        await guide();
        go('/');
        expect(await screen.findByRole('heading', { name: 'To publish here' })).toBeTruthy();
        expect(window.location.pathname).toBe('/');
        expect(screen.queryByRole('heading', { name: 'Get an Archon wallet' })).toBeNull();
    });

    it('is open to a signed-in reader too', async () => {
        window.history.replaceState(null, '', '/wallet');
        render(<App api={services({ me: granted }).api} />);

        await guide();
        expect(screen.getByRole('heading', { name: 'Browser extension' })).toBeTruthy();
        expect(screen.queryByRole('heading', { name: /Timeline/ })).toBeNull();
        expect(window.location.pathname).toBe('/wallet');
    });

    it('is offered for a sign-in, with the challenge, and the page on getting a wallet where nothing opened', async () => {
        naming('https://wallet.example');
        const { api } = services();
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Sign in with your wallet' }));
        const web = await screen.findByRole('link', { name: 'Open in the web wallet' });

        expect(web.getAttribute('href')).toBe('https://wallet.example/?challenge=did%3Acid%3Achallenge');
        expect(opensApart(web)).toStrictEqual(['_blank', 'noopener noreferrer']);
        const nothing = screen.getByText(/^Nothing opened\?/);

        expect(nothing.textContent).toBe('Nothing opened? No wallet on this device took the link. Get a wallet');
        expect(nothing.className).toBe('muted');
        const get = within(nothing).getByRole('link', { name: 'Get a wallet' });

        expect([get.getAttribute('href'), ...opensApart(get)]).toStrictEqual(['/wallet', '_blank', 'noopener noreferrer']);
    });

    it('keeps the path and the query the wallet\'s address has', async () => {
        naming('https://node.example/wallet/?lang=en');
        const { api } = services();
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Sign in with your wallet' }));

        expect((await screen.findByRole('link', { name: 'Open in the web wallet' })).getAttribute('href'))
            .toBe('https://node.example/wallet/?lang=en&challenge=did%3Acid%3Achallenge');
    });

    it('is offered for a grant request, with the request, and the page on getting a wallet where nothing opened', async () => {
        naming('https://wallet.example');
        const { api } = services({ me: { did: ALICE, pending: [], link: 'archon://auth?grant=did%3Acid%3Arequest' } });
        render(<App api={api} />);

        const web = await screen.findByRole('link', { name: 'Open in the web wallet' });

        expect(web.getAttribute('href')).toBe('https://wallet.example/?grant=did%3Acid%3Arequest');
        expect(opensApart(web)).toStrictEqual(['_blank', 'noopener noreferrer']);
        const nothing = screen.getByText(/^Nothing opened\?/);

        expect(nothing.textContent).toBe('Nothing opened? No wallet on this device took the link. Get a wallet');
        const get = within(nothing).getByRole('link', { name: 'Get a wallet' });

        expect([get.getAttribute('href'), ...opensApart(get)]).toStrictEqual(['/wallet', '_blank', 'noopener noreferrer']);
    });

    it('is not offered where the site names none, and the page on getting a wallet still is', async () => {
        const { api, state } = services();
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Sign in with your wallet' }));
        await screen.findByRole('link', { name: 'Open in your wallet' });
        expect(screen.queryByRole('link', { name: 'Open in the web wallet' })).toBeNull();
        let nothing = screen.getByText(/^Nothing opened\?/);

        expect(nothing.textContent).toBe('Nothing opened? No wallet on this device took the link. Get a wallet');
        expect([within(nothing).getByRole('link', { name: 'Get a wallet' }).getAttribute('href'), ...opensApart(within(nothing).getByRole('link', { name: 'Get a wallet' }))])
            .toStrictEqual(['/wallet', '_blank', 'noopener noreferrer']);
        cleanup();

        state.me = { did: ALICE, pending: [], link: 'archon://auth?grant=did%3Acid%3Arequest' };
        render(<App api={api} />);

        await screen.findByRole('link', { name: 'Open in your wallet' });
        expect(screen.queryByRole('link', { name: 'Open in the web wallet' })).toBeNull();
        nothing = screen.getByText(/^Nothing opened\?/);
        expect(nothing.textContent).toBe('Nothing opened? No wallet on this device took the link. Get a wallet');
        expect(opensApart(within(nothing).getByRole('link', { name: 'Get a wallet' }))).toStrictEqual(['_blank', 'noopener noreferrer']);
    });

    it('is taken for none where the page names something that is not an http or https address', async () => {
        // eslint-disable-next-line no-script-url -- an address the pages must refuse
        naming('javascript:alert(1)');
        const { api } = services();
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Sign in with your wallet' }));
        await screen.findByRole('link', { name: 'Open in your wallet' });
        expect(screen.queryByRole('link', { name: 'Open in the web wallet' })).toBeNull();
        cleanup();

        window.history.replaceState(null, '', '/wallet');
        render(<App api={api} />);
        await guide();
        expect(screen.queryByRole('heading', { name: 'In your browser' })).toBeNull();
        expect(screen.queryByRole('link', { name: 'Open the web wallet' })).toBeNull();
    });
});

describe('the authors a site features on its landing page', () => {
    const CAROL = 'did:cid:bagaaieracarolcarolcarolcarolcarolcarolcarolcarolcarolcaro';
    // The authors as the service names them, in the page's head.
    const featuring = (content: string) => {
        const tag = document.createElement('meta');

        tag.name = 'memepool:featured';
        tag.content = content;
        document.head.append(tag);
    };

    afterEach(() => {
        document.head.querySelectorAll('meta[name="memepool:featured"]').forEach(tag => tag.remove());
    });

    const listed = () => [
        post('did:cid:1', ALICE, 'From Alice.'),
        post('did:cid:2', BOB, 'From Bob.', { memeplex: { kind: 'post', author: BOB, title: 'An article by Bob', text: 'Its body.' } }),
        post('did:cid:3', CAROL, 'From Carol.'),
        post('did:cid:4', ALICE, 'A reply from Alice.', { memeplex: { kind: 'reply', author: ALICE, text: 'A reply from Alice.', target: 'did:cid:3' } }),
    ];
    const featured = () => screen.queryByRole('heading', { name: 'Published here' })?.closest('section') ?? null;
    // The section, once it is shown.
    const shownSection = () => waitFor(() => {
        const section = featured();

        if (!section) {
            throw new Error('no section of what is published here is shown');
        }

        return section;
    });

    it('shows a visitor at the landing address their posts, between what this is and what publishing takes', async () => {
        featuring(`${ALICE},${BOB}`);
        const { api } = services({ timeline: listed() });
        render(<App api={api} />);

        expect(await screen.findByText('From Alice.')).toBeTruthy();
        const section = featured()!;
        const about = screen.getByRole('heading', { name: 'What this is' }).closest('section')!;
        const steps = screen.getByRole('heading', { name: 'To publish here' }).closest('section')!;
        const signIn = screen.getByRole('button', { name: 'Sign in with your wallet' });

        expect(within(section).getByText('From Alice.')).toBeTruthy();
        // An article is on its own tab.
        expect(within(section).queryByText('An article by Bob')).toBeNull();
        expect(within(section).getAllByRole('tab').map(each => each.textContent)).toStrictEqual(['Posts', 'Articles', 'Papers']);
        expect(screen.queryByText('From Carol.')).toBeNull();
        expect(screen.queryByText('A reply from Alice.')).toBeNull();
        expect(postsReads(api)).toStrictEqual([[[ALICE, BOB], 0, POSTS, false]]);
        // What this is, then what is published here, then what publishing takes, then the sign-in.
        expect(about.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(section.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(steps.compareDocumentPosition(signIn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        // Nothing that publishes is offered.
        for (const name of ['Boost', 'Reply', 'Edit', 'Withdraw', 'Follow', 'Refresh']) {
            expect([name, screen.queryByRole('button', { name })]).toStrictEqual([name, null]);
        }
        expect(screen.queryByRole('alert')).toBeNull();

        await userEvent.setup().click(within(section).getByRole('tab', { name: 'Articles' }));
        expect(await within(await shownSection()).findByText('An article by Bob')).toBeTruthy();
        expect(within(featured()!).queryByText('From Alice.')).toBeNull();
        expect(window.location.pathname).toBe('/articles');
        expect(vi.mocked(api.timeline).mock.lastCall).toStrictEqual([[ALICE, BOB], 0, ['post'], true]);
    });

    it('opens a post a visitor clicks at its address, and its author at theirs', async () => {
        featuring(`${ALICE},${BOB}`);
        const { api } = services({ timeline: listed() });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('From Alice.')).closest('article')!);
        await waitFor(() => expect(window.location.pathname).toBe('/p/did:cid:1'));
        expect(await screen.findByRole('button', { name: 'Back' })).toBeTruthy();
        expect(featured()).toBeNull();

        await user.click(screen.getByRole('button', { name: 'Back' }));
        await user.click(within(await shownSection()).getAllByTitle('Posts by this author')[0]);
        await waitFor(() => expect(window.location.pathname).toBe(`/a/${ALICE}`));
        expect(featured()).toBeNull();
    });

    it('reads the next page of their posts when a visitor asks for older ones', async () => {
        featuring(ALICE);
        const many = Array.from({ length: PAGE + 2 }, (_, at) => post(`did:cid:many${at}`, ALICE, `Post ${at}.`));
        const { api } = services({ timeline: many });
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByText('Post 0.')).toBeTruthy();
        expect(screen.queryByText(`Post ${PAGE}.`)).toBeNull();
        await user.click(within(featured()!).getByRole('button', { name: 'Older' }));

        expect(await screen.findByText(`Post ${PAGE + 1}.`)).toBeTruthy();
        expect(postsReads(api)).toStrictEqual([[[ALICE], 0, POSTS, false], [[ALICE], PAGE, POSTS, false]]);
        expect(within(featured()!).queryByRole('button', { name: 'Older' })).toBeNull();
    });

    it('offers older posts where a page of theirs had none to show but more remain', async () => {
        featuring(ALICE);
        const { api } = services();
        // An indexer that does not know the question gives what the pages leave out.
        vi.mocked(api.timeline).mockImplementation(async (_authors, offset = 0, kinds, titled) => (kinds?.[0] !== 'post' || titled !== false
            ? { total: 0, publications: [] }
            : offset === 0
                ? { total: 3, publications: [], read: 2 }
                : { total: 3, publications: [post('did:cid:older', ALICE, 'An older post.')], read: 1 }));
        render(<App api={api} />);
        const user = userEvent.setup();

        const older = await within(await shownSection()).findByRole('button', { name: 'Older' });

        expect(featured()!.querySelectorAll('article')).toHaveLength(0);
        await user.click(older);

        expect(await within(featured()!).findByText('An older post.')).toBeTruthy();
        expect(postsReads(api)).toStrictEqual([[[ALICE], 0, POSTS, false], [[ALICE], 2, POSTS, false]]);
        expect(within(featured()!).queryByRole('button', { name: 'Older' })).toBeNull();
    });

    it('leaves the section out where their posts cannot be read again on the way back from one', async () => {
        featuring(ALICE);
        const many = Array.from({ length: PAGE + 2 }, (_, at) => post(`did:cid:many${at}`, ALICE, `Post ${at}.`));
        const { api, state } = services({ timeline: many });
        state.known['did:cid:many0'] = many[0];
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('Post 0.')).closest('article')!);
        await waitFor(() => expect(window.location.pathname).toBe('/p/did:cid:many0'));
        vi.mocked(api.timeline).mockRejectedValue(new Error('the indexer is down'));
        await user.click(await screen.findByRole('button', { name: 'Back' }));

        await screen.findByRole('heading', { name: 'What this is' });
        await waitFor(() => expect(postsReads(api)).toHaveLength(2));
        await waitFor(() => expect(featured()).toBeNull());
        expect(screen.queryByRole('button', { name: 'Older' })).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('keeps the posts shown where older ones cannot be read', async () => {
        featuring(ALICE);
        const many = Array.from({ length: PAGE + 2 }, (_, at) => post(`did:cid:many${at}`, ALICE, `Post ${at}.`));
        const { api } = services({ timeline: many });
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByText('Post 0.')).toBeTruthy();
        vi.mocked(api.timeline).mockRejectedValue(new Error('the indexer is down'));
        await user.click(within(featured()!).getByRole('button', { name: 'Older' }));

        await waitFor(() => expect(postsReads(api)).toHaveLength(2));
        expect(within(featured()!).getByText('Post 0.')).toBeTruthy();
        expect(within(featured()!).getByRole('button', { name: 'Older' })).toBeTruthy();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('says it is loading while their posts are read', async () => {
        featuring(ALICE);
        const { api } = services({ timeline: listed() });
        vi.mocked(api.timeline).mockImplementation(() => new Promise(() => undefined));
        render(<App api={api} />);

        await screen.findByRole('button', { name: 'Sign in with your wallet' });
        const loading = within(await shownSection()).getByText('Loading…');

        expect(loading.className).toBe('muted');
    });

    it('shows no section and asks the indexer for no timeline where the site features nobody', async () => {
        const { api } = services({ timeline: listed() });
        render(<App api={api} />);

        await screen.findByRole('button', { name: 'Sign in with your wallet' });
        expect(screen.getByRole('heading', { name: 'What this is' })).toBeTruthy();
        expect(featured()).toBeNull();
        expect(api.timeline).not.toHaveBeenCalled();
    });

    it('shows no section and no error where their posts cannot be read, or there are none', async () => {
        for (const read of ['fails', 'is empty']) {
            featuring(ALICE);
            const { api } = services({ timeline: read === 'is empty' ? [] : listed() });
            if (read === 'fails') {
                vi.mocked(api.timeline).mockRejectedValue(new Error('the indexer is down'));
            }
            render(<App api={api} />);

            await screen.findByRole('button', { name: 'Sign in with your wallet' });
            await waitFor(() => expect(api.timeline).toHaveBeenCalled());
            await waitFor(() => expect([read, featured()]).toStrictEqual([read, null]));
            expect([read, screen.queryByRole('alert'), screen.queryByText(/the indexer is down/)]).toStrictEqual([read, null, null]);
            expect([read, screen.queryByText('Nothing here yet.')]).toStrictEqual([read, null]);
            expect(screen.getByRole('heading', { name: 'What this is' })).toBeTruthy();
            expect(screen.getByRole('heading', { name: 'To publish here' })).toBeTruthy();
            cleanup();
            document.head.querySelectorAll('meta[name="memepool:featured"]').forEach(tag => tag.remove());
        }
    });

    it('shows them as well to a visitor who followed a link that names nothing published', async () => {
        featuring(ALICE);
        const { api } = services({ timeline: listed() });
        window.history.replaceState(null, '', '/p/did:cid:none');
        render(<App api={api} />);

        expect((await screen.findByRole('alert')).textContent).toMatch(/Nothing is published at that link/);
        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(within(featured()!).getByText('From Alice.')).toBeTruthy();
        expect(screen.getByRole('heading', { name: 'What this is' })).toBeTruthy();
    });

    it('shows the tabs to a visitor where only another tab than Posts has something, and leaves out the section where none has', async () => {
        featuring(BOB);
        const { api } = services({ timeline: [listed()[1]] });
        render(<App api={api} />);
        const user = userEvent.setup();

        const section = await shownSection();
        expect(await within(section).findByText('Nothing here yet.')).toBeTruthy();
        await user.click(within(section).getByRole('tab', { name: 'Articles' }));
        expect(await within(await shownSection()).findByText('An article by Bob')).toBeTruthy();
        await user.click(within(await shownSection()).getByRole('tab', { name: 'Posts' }));
        expect(await within(await shownSection()).findByText('Nothing here yet.')).toBeTruthy();
        expect(within(featured()!).getAllByRole('tab').map(each => each.textContent)).toStrictEqual(['Posts', 'Articles', 'Papers']);
        cleanup();

        document.head.querySelectorAll('meta[name="memepool:featured"]').forEach(tag => tag.remove());
        featuring('did:cid:bagaaieranobodynobody');
        const empty = services({ timeline: listed() });
        render(<App api={empty.api} />);
        await waitFor(() => expect(vi.mocked(empty.api.timeline).mock.calls).toHaveLength(3));
        await act(async () => { await Promise.resolve(); });
        expect(featured()).toBeNull();
    });

    it('leaves a signed-in reader\'s timeline as it is, of the authors they read', async () => {
        featuring(`${BOB},${CAROL}`);
        const { api } = services({ me: granted, timeline: listed() });
        render(<App api={api} />);

        expect(await screen.findByRole('heading', { name: /Timeline/ })).toBeTruthy();
        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(screen.queryByText('From Carol.')).toBeNull();
        expect(featured()).toBeNull();
        // The first pages of the other tabs are read beside the one shown, for the counts on their tabs.
        expect(vi.mocked(api.timeline).mock.calls).toStrictEqual([[[ALICE], 0, ['post'], true], [[ALICE], 0, ['paper']], [[ALICE], 0, POSTS, false]]);
    });

    it('asks for only the entries that are DIDs', async () => {
        featuring(`${ALICE},alice,did:cid:has space,,${BOB}, ${CAROL}`);
        const { api } = services({ timeline: listed() });
        render(<App api={api} />);

        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(postsReads(api)).toStrictEqual([[[ALICE, BOB], 0, POSTS, false]]);
    });

    it('asks for nobody where no entry is a DID', async () => {
        featuring('alice, bob');
        const { api } = services({ timeline: listed() });
        render(<App api={api} />);

        await screen.findByRole('button', { name: 'Sign in with your wallet' });
        expect(featured()).toBeNull();
        expect(api.timeline).not.toHaveBeenCalled();
    });

    it('asks for no more authors than the indexer\'s timeline takes', async () => {
        const authors = Array.from({ length: 1001 }, (_, at) => `did:cid:author${at}`);
        featuring(authors.join(','));
        const { api } = services({ timeline: listed() });
        render(<App api={api} />);

        await waitFor(() => expect(api.timeline).toHaveBeenCalled());
        expect(vi.mocked(api.timeline).mock.calls[0][0]).toStrictEqual(authors.slice(0, 1000));
    });
});

describe('the services\' client', () => {
    const answering = (answers: Record<string, { status: number; body: unknown }>) => {
        const asked: { url: string; init?: RequestInit }[] = [];
        const fetcher = (async (url: string, init?: RequestInit) => {
            asked.push({ url, init });
            const answer = answers[`${init?.method ?? 'GET'} ${url}`] ?? { status: 404, body: { error: 'no such route' } };

            return new Response(JSON.stringify(answer.body), { status: answer.status });
        }) as unknown as typeof fetch;

        return { api: createApi({ memepool: '/memepool', memeplex: '/memeplex' }, fetcher), asked };
    };

    it('reads who is signed in, and nobody when the service says so', async () => {
        expect(await answering({ 'GET /memepool/api/v1/me': { status: 200, body: granted } }).api.me()).toStrictEqual(granted);
        expect(await answering({ 'GET /memepool/api/v1/me': { status: 401, body: { error: 'not signed in' } } }).api.me()).toBeUndefined();
    });

    it('reads where the user can move what the service holds, of everything or one object, and sends a move as JSON', async () => {
        const moves = { held: 1, destinations: [{ to: 'own', objects: ['did:cid:1'], left: [] }] };
        const { api, asked } = answering({
            'GET /memepool/api/v1/moves': { status: 200, body: moves },
            'GET /memepool/api/v1/moves?did=did%3Acid%3A1': { status: 200, body: moves },
            'POST /memepool/api/v1/moves': { status: 200, body: { results: [{ did: 'did:cid:1', moved: true }] } },
        });

        expect(await api.moves()).toStrictEqual(moves);
        expect(await api.moves('did:cid:1')).toStrictEqual(moves);
        expect(await api.move('own', ['did:cid:1'])).toStrictEqual([{ did: 'did:cid:1', moved: true }]);
        expect(asked[2].init).toMatchObject({ method: 'POST', credentials: 'same-origin', body: '{"to":"own","dids":["did:cid:1"]}' });
        await expect(answering({}).api.move('own', ['did:cid:1'])).rejects.toThrow('no such route');
    });

    it('sends what it publishes as JSON, with the browser\'s cookies and to its own host', async () => {
        const { api, asked } = answering({ 'POST /memepool/api/v1/objects': { status: 200, body: { did: 'did:cid:new' } } });

        expect(await api.publish({ kind: 'post', text: 'x' })).toBe('did:cid:new');
        expect(asked[0].init).toMatchObject({ method: 'POST', credentials: 'same-origin', body: '{"kind":"post","text":"x"}', headers: { 'Content-Type': 'application/json' } });
    });

    it('reads an object\'s boosts and tags from the indexer, and not its ratings', async () => {
        const { api, asked } = answering({
            'GET /memeplex/api/v1/boosts/did%3Acid%3A1': { status: 200, body: [] },
            'GET /memeplex/api/v1/tags/did%3Acid%3A1': { status: 200, body: [{ tag: '👍', authors: [ALICE] }] },
        });

        expect(await api.responses('did:cid:1')).toStrictEqual({ boosts: [], tags: [{ tag: '👍', authors: [ALICE] }] });
        expect(asked.map(each => each.url).sort()).toStrictEqual(['/memeplex/api/v1/boosts/did%3Acid%3A1', '/memeplex/api/v1/tags/did%3Acid%3A1']);
    });

    it('reads the responses to what a list shows in one request, of at most a hundred objects', async () => {
        const many = Array.from({ length: 101 }, (_, at) => `did:cid:${at}`);
        const asked: string[] = [];
        const fetcher = (async (url: string) => {
            asked.push(url);
            const dids = new URL(url, 'http://here').searchParams.getAll('did');

            return new Response(JSON.stringify(Object.fromEntries(dids.filter(did => did !== 'did:cid:1').map(did => [did, { boosts: [], tags: [], replies: 2 }]))));
        }) as unknown as typeof fetch;
        const api = createApi({ memepool: '/memepool', memeplex: '/memeplex' }, fetcher);

        // Asked for at once, the same DID twice among them.
        const answers = await Promise.all([...many, 'did:cid:0'].map(did => api.listedResponses(did)));

        expect(asked).toHaveLength(2);
        expect(new URL(asked[0], 'http://here').searchParams.getAll('did')).toStrictEqual(many.slice(0, 100));
        expect(asked[1]).toBe('/memeplex/api/v1/responses?did=did%3Acid%3A100');
        expect(answers[0]).toStrictEqual({ boosts: [], tags: [], replies: 2 });
        expect(answers[101]).toStrictEqual(answers[0]);
        // One the indexer does not name has nothing made of it.
        expect(answers[1]).toStrictEqual({ boosts: [], tags: [], replies: 0 });

        await api.through('did:cid:feed').listedResponses('did:cid:5');
        expect(asked[2]).toBe('/memepool/api/v1/responses?feed=did%3Acid%3Afeed&did=did%3Acid%3A5');

        // Read ahead with a list, for a row that asks once what it is under has been read: its first ask is answered by that read.
        await Promise.all([api.listedResponses('did:cid:7', true), api.listedResponses('did:cid:8')]);
        expect(asked).toHaveLength(4);
        expect(await api.listedResponses('did:cid:7')).toStrictEqual({ boosts: [], tags: [], replies: 2 });
        expect(asked).toHaveLength(4);
        await api.listedResponses('did:cid:7');
        expect(asked).toHaveLength(5);

        // Two rows of the same object read ahead, as two boosts of one post do: each takes the read ahead.
        await Promise.all([api.listedResponses('did:cid:9', true), api.listedResponses('did:cid:9', true)]);
        expect(asked).toHaveLength(6);
        await Promise.all([api.listedResponses('did:cid:9'), api.listedResponses('did:cid:9')]);
        expect(asked).toHaveLength(6);

        // A read ahead given back, by a card whose row will not be shown, is not given to a row shown later.
        await api.listedResponses('did:cid:10', true);
        api.unlisted('did:cid:10');
        await api.listedResponses('did:cid:10');
        expect(asked).toHaveLength(8);
    });

    it('reads through a feed from the Memepool service, naming the feed and no lists of its own', async () => {
        const { api, asked } = answering({});
        const feed = 'did:cid:bagaaierafeed';
        const through = api.through(feed);

        // The service answers 404 to everything here: only what is asked matters.
        await Promise.all([
            through.timeline(null, 0, ['post', 'paper']), through.timeline([BOB], 50, ['post'], true), through.activity(ALICE),
            through.thread('did:cid:1'), through.publication('did:cid:1'), through.revision('did:cid:1', 'bafyversion'), through.responses('did:cid:1'),
        ].map(read => read.catch(() => undefined)));
        const urls = asked.map(each => each.url);
        const named = `feed=${encodeURIComponent(feed)}`;

        expect(urls).toContain(`/memepool/api/v1/timeline?kind=post&kind=paper&${named}`);
        expect(urls).toContain(`/memepool/api/v1/timeline?author=${encodeURIComponent(BOB)}&kind=post&titled=true&offset=50&${named}`);
        expect(urls.find(url => url.startsWith('/memepool/api/v1/activity'))).toContain(named);
        expect(urls).toContain(`/memepool/api/v1/threads/did%3Acid%3A1?${named}`);
        expect(urls).toContain(`/memepool/api/v1/publications/did%3Acid%3A1?${named}`);
        expect(urls).toContain(`/memepool/api/v1/publications/did%3Acid%3A1?versionId=bafyversion&${named}`);
        expect(urls).toContain(`/memepool/api/v1/boosts/did%3Acid%3A1?${named}`);
        expect(urls).toContain(`/memepool/api/v1/tags/did%3Acid%3A1?${named}`);
        expect(urls.every(url => url.startsWith('/memepool/') && !/labellers|hideLabels|hides/.test(url))).toBe(true);
        await expect(through.timeline([ALICE, BOB])).rejects.toThrow();
        // Coauthors are not read through a feed.
        await through.coauthors('did:cid:1').catch(() => undefined);
        expect(asked[asked.length - 1].url).toBe('/memeplex/api/v1/coauthors/did%3Acid%3A1');
    });

    it('keeps the user\'s feeds and seen state at the Memepool service', async () => {
        const doc = { feed: 1 as const, title: 'Home', follows: [BOB], hides: [], labellers: [], hideLabels: ['spam'] };
        const { api, asked } = answering({
            'GET /memepool/api/v1/feeds': { status: 200, body: { feeds: [{ did: 'did:cid:f1', title: 'Home', version: 'h1' }], current: 'did:cid:f1' } },
            'GET /memepool/api/v1/feeds/did%3Acid%3Af1': { status: 200, body: { feed: doc, version: 'h1' } },
            'POST /memepool/api/v1/feeds': { status: 200, body: { did: 'did:cid:f2', version: 'h2' } },
            'PUT /memepool/api/v1/feeds/did%3Acid%3Af1': { status: 200, body: { feed: doc, version: 'h3' } },
            'PUT /memepool/api/v1/feeds/did%3Acid%3Af2': { status: 409, body: { error: 'the feed was changed', feed: doc, version: 'h4' } },
            'DELETE /memepool/api/v1/feeds/did%3Acid%3Af2': { status: 409, body: { error: 'the last feed cannot be deleted' } },
            'PUT /memepool/api/v1/settings/current': { status: 200, body: true },
            'GET /memepool/api/v1/settings/seen': { status: 200, body: { notifications: { seen: [] }, timeline: { seen: [] } } },
            'POST /memepool/api/v1/settings/seen': { status: 200, body: { notifications: { seen: [['did:cid:a', 'x']] }, timeline: { seen: [] } } },
        });

        expect(await api.feeds()).toStrictEqual({ feeds: [{ did: 'did:cid:f1', title: 'Home', version: 'h1' }], current: 'did:cid:f1' });
        expect(await api.feed('did:cid:f1')).toStrictEqual({ feed: doc, version: 'h1' });
        expect(await api.createFeed(doc)).toStrictEqual({ did: 'did:cid:f2', version: 'h2' });
        expect(await api.saveFeed('did:cid:f1', doc, 'h1')).toBe('h3');
        // A write from a version the service no longer has gives the feed as the service has it.
        const refused = await api.saveFeed('did:cid:f2', doc, 'h2').catch(failure => failure);
        expect(refused).toBeInstanceOf(FeedConflict);
        expect([refused.feed, refused.version]).toStrictEqual([doc, 'h4']);
        await expect(api.deleteFeed('did:cid:f2')).rejects.toThrow('the last feed cannot be deleted');
        await api.chooseFeed('did:cid:f1');
        expect(await api.seen()).toStrictEqual({ notifications: { seen: [] }, timeline: { seen: [] } });
        await api.addSeen({ notifications: { seen: [['did:cid:a', 'x']] } }, true);

        expect(asked.map(each => [each.init?.method ?? 'GET', each.url, each.init?.body])).toStrictEqual([
            ['GET', '/memepool/api/v1/feeds', undefined],
            ['GET', '/memepool/api/v1/feeds/did%3Acid%3Af1', undefined],
            ['POST', '/memepool/api/v1/feeds', JSON.stringify(doc)],
            ['PUT', '/memepool/api/v1/feeds/did%3Acid%3Af1', JSON.stringify({ feed: doc, version: 'h1' })],
            ['PUT', '/memepool/api/v1/feeds/did%3Acid%3Af2', JSON.stringify({ feed: doc, version: 'h2' })],
            ['DELETE', '/memepool/api/v1/feeds/did%3Acid%3Af2', undefined],
            ['PUT', '/memepool/api/v1/settings/current', '{"feed":"did:cid:f1"}'],
            ['GET', '/memepool/api/v1/settings/seen', undefined],
            ['POST', '/memepool/api/v1/settings/seen', '{"notifications":{"seen":[["did:cid:a","x"]]}}'],
        ]);
        // What is sent as the page closes is sent so that it outlasts the page.
        expect(asked[asked.length - 1].init).toMatchObject({ keepalive: true, credentials: 'same-origin' });
    });

    it('asks the indexer for the labellers\' labels and the hiding labels on every read of publications, and on nothing else', async () => {
        const { api, asked } = answering({});
        const labelled = api.labelledBy([ALICE, BOB], ['spam', 'nsfw']);
        const query = `labellers=${encodeURIComponent([ALICE, BOB].join(','))}&hideLabels=spam%2Cnsfw`;

        // The indexer answers 404 to everything here: only what is asked matters.
        await Promise.all([
            labelled.timeline([ALICE], 0, ['post']), labelled.activity(ALICE), labelled.thread('did:cid:1'),
            labelled.publication('did:cid:1'), labelled.revision('did:cid:1', 'bafyversion'), labelled.responses('did:cid:1'),
        ].map(read => read.catch(() => undefined)));
        const urls = asked.map(each => each.url);

        expect(urls).toContain(`/memeplex/api/v1/timeline?author=${encodeURIComponent(ALICE)}&kind=post&${query}`);
        expect(urls.find(url => url.startsWith('/memeplex/api/v1/activity'))).toContain(query);
        expect(urls).toContain(`/memeplex/api/v1/threads/did%3Acid%3A1?${query}`);
        expect(urls).toContain(`/memeplex/api/v1/publications/did%3Acid%3A1?${query}`);
        expect(urls).toContain(`/memeplex/api/v1/publications/did%3Acid%3A1?versionId=bafyversion&${query}`);
        expect(urls.filter(url => /boosts|tags/.test(url)).every(url => !url.includes('labellers'))).toBe(true);

        // Without labellers, no read asks for labels or names hiding labels.
        const plain = answering({});
        await Promise.all([plain.api.publication('did:cid:1'), plain.api.labelledBy([], ['spam', 'nsfw']).revision('did:cid:1', 'bafyversion')]);
        expect(plain.asked.map(each => each.url)).toStrictEqual(['/memeplex/api/v1/publications/did%3Acid%3A1', '/memeplex/api/v1/publications/did%3Acid%3A1?versionId=bafyversion']);
    });

    it('reads an object\'s last version from the node, anchored or not', async () => {
        const asked: string[] = [];
        const fetcher = (async (url: string) => {
            asked.push(url);

            return url.endsWith('did%3Acid%3A1')
                ? new Response(JSON.stringify({ didDocumentMetadata: { versionId: 'op-edit' }, didDocumentData: { memeplex: { kind: 'post', author: ALICE, text: 'x' } } }), { status: 200 })
                : url.endsWith('did%3Acid%3A2')
                    ? new Response(JSON.stringify({ didDocumentMetadata: { versionId: 'op' }, didDocumentData: { other: 1 } }), { status: 200 })
                    : new Response('no', { status: 502 });
        }) as unknown as typeof fetch;
        const api = createApi({ memepool: '/memepool', memeplex: '/memeplex', node: 'https://node.example' }, fetcher);

        expect(await api.unanchored('did:cid:1')).toStrictEqual({ versionId: 'op-edit', memeplex: { kind: 'post', author: ALICE, text: 'x' } });
        expect(asked[0]).toBe('https://node.example/api/v1/did/did%3Acid%3A1');
        // What is no Memeplex object, and what the node cannot give, are nothing.
        expect(await api.unanchored('did:cid:2')).toBeUndefined();
        expect(await api.unanchored('did:cid:3')).toBeUndefined();

        // Nor is an object whose words are not words: it is shown before any verifier has read it.
        for (const memeplex of [{ kind: 'post', author: ALICE, title: 42 }, { kind: 'post', text: 'x' }, { kind: 'post', author: ALICE, content: 'cid' }, ['post'], 'post']) {
            const odd = createApi({ memepool: '/memepool', memeplex: '/memeplex' }, (async () => new Response(JSON.stringify({ didDocumentMetadata: { versionId: 'op' }, didDocumentData: { memeplex } }), { status: 200 })) as unknown as typeof fetch);

            expect([memeplex, await odd.unanchored('did:cid:1')]).toStrictEqual([memeplex, undefined]);
        }
    });

    it('asks the node which DID a version belongs to, and keeps only an answer that names one', async () => {
        const V = 'bagaaieraversionfound';
        const asked: string[] = [];
        // What the node answers for each version, which a test changes.
        const answers: Record<string, () => Response> = {
            [V]: () => new Response(JSON.stringify({ didDocument: { id: 'did:cid:1' }, didDocumentMetadata: { versionId: V } }), { status: 200 }),
            bagaaieraversionnotfound: () => new Response(JSON.stringify({ didResolutionMetadata: { error: 'notFound' }, didDocument: {}, didDocumentMetadata: {} }), { status: 200 }),
            bagaaieraversionmissing: () => new Response(JSON.stringify({ error: 'DID not found' }), { status: 404 }),
            bagaaieraversionfailing: () => new Response('no', { status: 502 }),
            bagaaieraversionelsewhere: () => new Response(JSON.stringify({ didDocument: { id: 'did:cid:2' }, didDocumentMetadata: { versionId: 'bagaaieraanotherversion' } }), { status: 200 }),
        };
        const fetcher = (async (url: string) => {
            asked.push(url);

            return answers[decodeURIComponent(url.split('/').pop()!)]();
        }) as unknown as typeof fetch;
        const api = createApi({ memepool: '/memepool', memeplex: '/memeplex', node: 'https://node.example' }, fetcher);

        expect(await api.owner(V)).toBe('did:cid:1');
        expect(asked).toStrictEqual([`https://node.example/api/v1/versions/${V}`]);
        // A version belongs to one DID for good, so the answer is kept, by every reader made from this one.
        expect(await api.owner(V)).toBe('did:cid:1');
        expect(await api.labelledBy(['did:cid:labeller']).owner(V)).toBe('did:cid:1');
        expect(await api.through('did:cid:feed').owner(V)).toBe('did:cid:1');
        expect(asked).toHaveLength(1);

        // No such version, and an answer of another version, are nothing; a node that fails throws.
        expect(await api.owner('bagaaieraversionnotfound')).toBeUndefined();
        expect(await api.owner('bagaaieraversionmissing')).toBeUndefined();
        expect(await api.owner('bagaaieraversionelsewhere')).toBeUndefined();
        await expect(api.owner('bagaaieraversionfailing')).rejects.toThrow(/502/);

        // None of those is kept: each is asked again.
        answers.bagaaieraversionnotfound = () => new Response(JSON.stringify({ didDocument: { id: 'did:cid:3' }, didDocumentMetadata: { versionId: 'bagaaieraversionnotfound' } }), { status: 200 });
        expect(await api.owner('bagaaieraversionnotfound')).toBe('did:cid:3');
        await expect(api.owner('bagaaieraversionfailing')).rejects.toThrow(/502/);
        expect(asked).toHaveLength(7);
    });

    it('sends a paper\'s file as bytes of no stated kind, and asks the node for one as a download', async () => {
        const asked: { url: string; init?: RequestInit }[] = [];
        const fetcher = (async (url: string, init?: RequestInit) => {
            asked.push({ url, init });

            return new Response(JSON.stringify({ cid: 'bafypdf', type: 'application/pdf', bytes: 3 }), { status: 200 });
        }) as unknown as typeof fetch;
        const api = createApi({ memepool: '/memepool', memeplex: '/memeplex', node: 'https://node.example' }, fetcher);

        expect(await api.file('pdf', new Blob(['abc']))).toStrictEqual({ cid: 'bafypdf', type: 'application/pdf', bytes: 3 });
        expect(asked[0].url).toBe('/memepool/api/v1/files?kind=pdf');
        expect(asked[0].init).toMatchObject({ method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' } });
        // Asked for as bytes, under a name, so that a browser saves it.
        expect(api.download({ cid: 'bafypdf', type: 'application/pdf', bytes: 3 }, 'a paper.pdf'))
            .toBe('https://node.example/api/v1/ipfs/stream/bafypdf?filename=a%20paper.pdf&type=application%2Foctet-stream');
    });

    it('plays a recording from the node\'s stream as a type from the list and with no name, and plays no other type', () => {
        const api = createApi({ memepool: '/memepool', memeplex: '/memeplex', node: 'https://node.example' });
        const file = (type: string) => ({ cid: 'bafyaudio', type, bytes: 3 });

        expect(api.play(file('audio/mpeg'))).toBe('https://node.example/api/v1/ipfs/stream/bafyaudio?type=audio%2Fmpeg');
        expect(api.play(file('VIDEO/MP4'))).toBe('https://node.example/api/v1/ipfs/stream/bafyaudio?type=video%2Fmp4');
        for (const type of ['video/x-matroska', 'audio/x-foo', 'text/html', 'audio/mpeg; codecs=mp3', 'audio/mpeg&filename=x', 'image/svg+xml', '']) {
            expect(api.play(file(type))).toBeUndefined();
        }
    });

    it('shows a PDF from the node\'s stream as bytes of no stated kind and with no name, and shows no other type', () => {
        const api = createApi({ memepool: '/memepool', memeplex: '/memeplex', node: 'https://node.example' });
        const file = (type: string) => ({ cid: 'bafypdf', type, bytes: 3 });

        expect(api.view(file('application/pdf'))).toBe('https://node.example/api/v1/ipfs/stream/bafypdf?type=application%2Foctet-stream');
        expect(api.view(file('Application/PDF; version=1.7'))).toBe('https://node.example/api/v1/ipfs/stream/bafypdf?type=application%2Foctet-stream');
        for (const type of ['application/x-pdf', 'text/html', 'image/svg+xml', 'application/octet-stream', '']) {
            expect(api.view(file(type))).toBeUndefined();
        }
    });

    it('asks a timeline for posts with a title or with none, and keeps to that where the indexer does not', async () => {
        const asked: string[] = [];
        const both = [post('did:cid:1', BOB, 'A note.'), { ...post('did:cid:2', BOB, ''), memeplex: { kind: 'post', author: BOB, title: 'An article' } }];
        const fetcher = (async (url: string) => {
            asked.push(url);

            // An indexer that does not know the question gives posts of both kinds.
            return new Response(JSON.stringify({ total: 2, publications: both }), { status: 200 });
        }) as unknown as typeof fetch;
        const api = createApi({ memepool: '/memepool', memeplex: '/memeplex' }, fetcher);

        const articles = await api.timeline([BOB], 0, ['post'], true);

        expect(asked[0]).toBe(`/memeplex/api/v1/timeline?author=${encodeURIComponent(BOB)}&kind=post&titled=true`);
        expect(articles.publications.map(each => each.did)).toStrictEqual(['did:cid:2']);
        expect(articles.read).toBe(2);
        expect((await api.timeline([BOB], 0, ['post'], false)).publications.map(each => each.did)).toStrictEqual(['did:cid:1']);
        expect(asked[1]).toContain('titled=false');
        // Asked for neither, nothing is said of titles.
        await api.timeline([BOB], 0, ['post', 'paper']);
        expect(asked[2]).not.toContain('titled');
    });

    it('takes only a 404 to mean an address has no DID', async () => {
        const answers = [new Response(JSON.stringify({ address: 'bob@example.org', did: BOB }), { status: 200 }), new Response('{}', { status: 404 }), new Response('{}', { status: 502 })];
        const api = createApi({ memepool: '/memepool', memeplex: '/memeplex' }, (async () => answers.shift()!) as unknown as typeof fetch);

        expect(await api.addressOwner('bob@example.org')).toBe(BOB);
        expect(await api.addressOwner('nobody@example.org')).toBeUndefined();
        await expect(api.addressOwner('bob@example.org')).rejects.toThrow('the service answered 502');
    });

    it('publishes and edits a text with the users it mentions, each address written as a link to its DID', async () => {
        const sent: { url: string; body: unknown }[] = [];
        const fetcher = (async (url: string, init?: RequestInit) => {
            if (url.includes('/addresses/')) {
                const address = decodeURIComponent(url.split('/addresses/')[1]);

                return address === 'bob' ? new Response(JSON.stringify({ address: 'bob@example.org', did: BOB }), { status: 200 }) : new Response('{}', { status: 404 });
            }
            sent.push({ url, body: JSON.parse(String(init?.body)) });
            return new Response(JSON.stringify({ did: 'did:cid:new' }), { status: 200 });
        }) as unknown as typeof fetch;
        const api = createApi({ memepool: '/memepool', memeplex: '/memeplex' }, fetcher);

        await api.publish({ kind: 'post', text: 'Hello @bob and @nobody@example.org.' });
        await api.edit('did:cid:new', { kind: 'post', text: `Hello [@bob](${BOB}).`, mentions: [BOB, ALICE] });

        expect(sent).toStrictEqual([
            { url: '/memepool/api/v1/objects', body: { kind: 'post', text: `Hello [@bob](${BOB}) and @nobody@example.org.`, mentions: [BOB] } },
            { url: '/memepool/api/v1/objects/did%3Acid%3Anew', body: { kind: 'post', text: `Hello [@bob](${BOB}).`, mentions: [BOB] } },
        ]);
    });

    it('reads a body from the node by its CID, as text, and none when the node has none', async () => {
        const asked: { url: string; init?: RequestInit }[] = [];
        const fetcher = (async (url: string, init?: RequestInit) => {
            asked.push({ url, init });

            // The node is asked to read no more than the most a body may be.
            return url === 'https://node.example/api/v1/ipfs/text/bafkreibody?limit=1000000'
                ? new Response('# On DIDs\n', { status: 200 })
                : new Response('no such content', { status: 500 });
        }) as unknown as typeof fetch;
        const api = createApi({ memepool: '/memepool', memeplex: '/memeplex', node: 'https://node.example' }, fetcher);

        expect(await api.content('bafkreibody')).toBe('# On DIDs\n');
        expect(await api.content('bafkreinone')).toBeUndefined();
        // It is the node's to give to anyone, so nothing of the reader is sent with the asking.
        expect(asked[0].init).toBeUndefined();

        // With no node named, it is the host the pages are on.
        const here = createApi({ memepool: '/memepool', memeplex: '/memeplex' }, fetcher);
        await here.content('bafkreibody');
        expect(asked[2].url).toBe('/api/v1/ipfs/text/bafkreibody?limit=1000000');
    });

    it('reads a body from the node as its bytes, once for what shows it and what checks passages against it', async () => {
        const asked: string[] = [];
        // A byte order mark, and bytes that are not UTF-8, arrive as they are.
        const bytes = Uint8Array.from([0xef, 0xbb, 0xbf, 0x61, 0xff]);
        const fetcher = (async (url: string) => {
            asked.push(url);

            return url.includes('bafkreibody') ? new Response(bytes, { status: 200 }) : new Response('no such content', { status: 404 });
        }) as unknown as typeof fetch;
        const api = createApi({ memepool: '/memepool', memeplex: '/memeplex', node: 'https://node.example' }, fetcher);

        const [first, second] = await Promise.all([api.body('bafkreibody'), api.body('bafkreibody')]);

        expect([...first!]).toStrictEqual([...bytes]);
        expect(second).toBe(first);
        expect(asked).toStrictEqual(['https://node.example/api/v1/ipfs/data/bafkreibody?limit=1000000']);
        expect(await api.body('bafkreinone')).toBeUndefined();
    });

    it('asks again for a body the node did not have or could not give, and keeps a newer request in place', async () => {
        const asked: string[] = [];
        // The node has the body from the third request on; the second fails.
        const fetcher = (async (url: string) => {
            asked.push(url);
            if (asked.length === 2) {
                throw new Error('offline');
            }

            return asked.length >= 3 ? new Response('found', { status: 200 }) : new Response('no such content', { status: 404 });
        }) as unknown as typeof fetch;
        const api = createApi({ memepool: '/memepool', memeplex: '/memeplex', node: 'https://node.example' }, fetcher);

        expect(await api.body('bafkreilate')).toBeUndefined();
        await expect(api.body('bafkreilate')).rejects.toThrow('offline');
        // Settles first, then the read made after it is the one kept.
        await new Promise(resolve => setTimeout(resolve, 0));
        const found = await api.body('bafkreilate');

        expect(new TextDecoder().decode(found)).toBe('found');
        expect(await api.body('bafkreilate')).toBe(found);
        expect(asked).toHaveLength(3);
    });

    it('does not drop a newer read of a body when an older read of it misses', async () => {
        const answers: Array<(response: Response) => void> = [];
        const asked: string[] = [];
        const fetcher = ((url: string) => {
            asked.push(url);

            return new Promise<Response>(resolve => answers.push(resolve));
        }) as unknown as typeof fetch;
        const api = createApi({ memepool: '/memepool', memeplex: '/memeplex', node: 'https://node.example' }, fetcher);

        const older = api.body('bafkreisame');

        // Four other bodies push the first out of what is kept, so it is read again.
        for (const cid of ['bafkreia', 'bafkreib', 'bafkreic', 'bafkreid']) {
            void api.body(cid);
        }
        const newer = api.body('bafkreisame');

        expect(asked).toHaveLength(6);
        answers[0](new Response('no such content', { status: 404 }));
        expect(await older).toBeUndefined();
        const again = api.body('bafkreisame');

        expect(asked).toHaveLength(6);
        answers[5](new Response('found', { status: 200 }));
        expect(await again).toBe(await newer);
    });

    it('reads a publication at a version, and takes no other version for it', async () => {
        const at = (opid: string) => ({ ...post('did:cid:1', ALICE, 'First.'), current: 0, versions: [{ opid, type: 'create', outcome: 'attributed' }] });
        const path = (version: string) => `GET /memeplex/api/v1/publications/did%3Acid%3A1?versionId=${version}`;
        const { api } = answering({
            [path('v1')]: { status: 200, body: at('v1') },
            // An indexer that does not know the question answers with the publication as it is.
            [path('v0')]: { status: 200, body: at('v1') },
            [path('gone')]: { status: 404, body: { error: 'no such attributed version in the history', reason: 'no-revision' } },
            [path('none')]: { status: 404, body: { error: 'no attributed publication', reason: 'no-publication' } },
        });

        expect(await api.revision('did:cid:1', 'v1')).toMatchObject({ did: 'did:cid:1', current: 0 });
        expect(await api.revision('did:cid:1', 'v0')).toBeUndefined();
        expect(await api.revision('did:cid:1', 'gone')).toBe('no-revision');
        expect(await api.revision('did:cid:1', 'none')).toBeUndefined();
        expect(await api.revision('did:cid:1', 'unrouted')).toBeUndefined();
    });

    it('asks the indexer for the kinds wanted, and keeps no other kind an indexer gives', async () => {
        const mixed = [post('did:cid:1', ALICE, 'A post.'), { ...post('did:cid:2', ALICE, 'A reply.'), memeplex: { kind: 'reply', author: ALICE, text: 'A reply.' } }];
        const { api, asked } = answering({
            'GET /memeplex/api/v1/timeline?author=did%3Acid%3Aa&kind=post&kind=paper': { status: 200, body: { total: 2, publications: mixed } },
        });

        const page = await api.timeline(['did:cid:a'], 0, ['post', 'paper']);

        expect(page.publications.map(each => each.did)).toStrictEqual(['did:cid:1']);
        // What the indexer gave is what the next page comes after.
        expect(page.read).toBe(2);
        expect(asked[0].url).toBe('/memeplex/api/v1/timeline?author=did%3Acid%3Aa&kind=post&kind=paper');
    });

    it('asks the service where an object stands, and says nothing when the service does not', async () => {
        const { api } = answering({ 'GET /memepool/api/v1/objects/did%3Acid%3A1/state': { status: 200, body: { state: 'pending', registry: 'BTC:mainnet' } } });

        expect(await api.state('did:cid:1')).toStrictEqual({ state: 'pending', registry: 'BTC:mainnet' });
        expect(await api.state('did:cid:2')).toBeUndefined();
    });

    it('sends an image to the service as bytes, with the browser\'s cookies', async () => {
        const { api, asked } = answering({ 'POST /memepool/api/v1/images': { status: 200, body: { did: 'did:cid:image', versionId: 'bafyv1', type: 'image/png' } } });
        const image = new Blob([new Uint8Array(4)], { type: 'image/png' });

        expect(await api.upload(image)).toMatchObject({ did: 'did:cid:image', versionId: 'bafyv1' });
        expect(asked[0].init).toMatchObject({ method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' } });
        expect(asked[0].init?.body).toBe(image);
    });

    it('sends a file to embed to the service as bytes, with its name and type in the query', async () => {
        const stored = { did: 'did:cid:file', versionId: 'bafyv1', filename: 'counts & totals.csv', type: 'text/csv', bytes: 4 };
        const { api, asked } = answering({ [`POST /memepool/api/v1/file-assets?filename=counts+%26+totals.csv&type=text%2Fcsv`]: { status: 200, body: stored } });
        const file = new Blob([new Uint8Array(4)], { type: 'text/csv' });

        expect(await api.attach(file, 'counts & totals.csv', 'text/csv')).toStrictEqual(stored);
        expect(asked[0].init).toMatchObject({ method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' } });
        expect(asked[0].init?.body).toBe(file);
    });

    it('reads what a file asset is at a version from the service, and nothing for what is none', async () => {
        const described = { filename: 'counts.csv', type: 'text/csv', bytes: 40, cid: 'bafyfile' };
        const { api } = answering({
            'GET /memepool/api/v1/file-assets/did%3Acid%3Afile?versionId=bafyv1': { status: 200, body: described },
            'GET /memepool/api/v1/file-assets/did%3Acid%3Aodd?versionId=bafyv1': { status: 200, body: { ...described, cid: '../x' } },
            'GET /memepool/api/v1/file-assets/did%3Acid%3Abroken?versionId=bafyv1': { status: 502, body: { error: 'down' } },
        });

        expect(await api.fileAsset('did:cid:file', 'bafyv1')).toStrictEqual(described);
        expect(await api.fileAsset('did:cid:image', 'bafyv1')).toBeUndefined();
        expect(await api.fileAsset('did:cid:odd', 'bafyv1')).toBeUndefined();
        await expect(api.fileAsset('did:cid:broken', 'bafyv1')).rejects.toMatchObject({ status: 502 });
    });

    it('asks the indexer for a timeline of several authors, and for none asks nothing', async () => {
        const { api, asked } = answering({ 'GET /memeplex/api/v1/timeline?author=did%3Acid%3Aa&author=did%3Acid%3Ab': { status: 200, body: { total: 0, publications: [] } } });

        expect(await api.timeline(['did:cid:a', 'did:cid:b'])).toStrictEqual({ total: 0, publications: [] });
        expect(await api.timeline([])).toStrictEqual({ total: 0, publications: [] });
        expect(asked).toHaveLength(1);
    });

    it('asks the indexer for an author\'s activity without ratings, with an offset for older pages', async () => {
        const kinds = 'kind=reply&kind=post&kind=tag&kind=paper';
        const { api, asked } = answering({
            [`GET /memeplex/api/v1/activity?author=did%3Acid%3Aa&${kinds}`]: { status: 200, body: { total: 60, publications: [] } },
            [`GET /memeplex/api/v1/activity?author=did%3Acid%3Aa&${kinds}&offset=50`]: { status: 200, body: { total: 60, publications: [] } },
        });

        expect(await api.activity('did:cid:a')).toStrictEqual({ total: 60, publications: [] });
        expect(await api.activity('did:cid:a', 50)).toStrictEqual({ total: 60, publications: [] });
        expect(asked.map(each => each.url)).toStrictEqual([
            `/memeplex/api/v1/activity?author=did%3Acid%3Aa&${kinds}`,
            `/memeplex/api/v1/activity?author=did%3Acid%3Aa&${kinds}&offset=50`,
        ]);
    });

    it('reports a refusal with the service\'s own words, and a publication the indexer has not as absent', async () => {
        const { api } = answering({ 'POST /memepool/api/v1/objects': { status: 403, body: { error: 'no grant to publish under' } } });

        await expect(api.publish({ kind: 'post', text: 'x' })).rejects.toMatchObject({ status: 403, message: 'no grant to publish under' });
        expect(await api.publication('did:cid:none')).toBeUndefined();
    });
});

describe('saved publications', () => {
    it('saves an open post from its menu, lists it on the Saved page, and removes it', async () => {
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', ALICE, 'First.'), post('did:cid:2', BOB, 'Second.')] });
        state.known['did:cid:2'] = post('did:cid:2', BOB, 'Second.');
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('Second.')).closest('article')!);
        await choose(user, 'Save');
        await waitFor(() => expect(state.saved.map(each => each.did)).toStrictEqual(['did:cid:2']));
        expect(await offered(user)).toContain('Remove from saved');

        await user.click(screen.getByRole('link', { name: 'Saved' }));
        expect(window.location.pathname).toBe('/saved');
        expect(await screen.findByText('Second.')).toBeTruthy();

        // It opens from there like any listed post, and is removed from its menu.
        await user.click(await toOpen());
        await choose(user, 'Remove from saved');
        await waitFor(() => expect(state.saved).toStrictEqual([]));
        expect(await offered(user)).toContain('Save');
        localStorage.clear();
    });

    it('says when a saved publication cannot be shown, and removes it', async () => {
        const { api, state } = services({ me: granted });
        state.known['did:cid:1'] = post('did:cid:1', BOB, 'Still here.');
        state.saved = [{ did: 'did:cid:gone', at: '2026-12-01T00:00:00.000Z' }, { did: 'did:cid:1', at: '2026-11-30T00:00:00.000Z' }];
        window.history.replaceState(null, '', pathOf({ saved: true }));
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByText('Still here.')).toBeTruthy();
        const gone = (await screen.findByText(/cannot be shown/)).closest('article')!;

        await user.click(within(gone as HTMLElement).getByRole('button', { name: 'Remove' }));
        await waitFor(() => expect(screen.queryByText(/cannot be shown/)).toBeNull());
        expect(state.saved.map(each => each.did)).toStrictEqual(['did:cid:1']);
    });

    it('removes two at once whichever answer comes first', async () => {
        const { api, state } = services({ me: granted });
        state.saved = [{ did: 'did:cid:gone1', at: '2026-12-01T00:00:00.000Z' }, { did: 'did:cid:gone2', at: '2026-11-30T00:00:00.000Z' }];
        const answers: (() => void)[] = [];
        const remove = vi.mocked(api.setSaved).getMockImplementation()!;
        // The service applies each change as it comes, and its answer is held back.
        vi.mocked(api.setSaved).mockImplementation(async (did, on) => {
            const list = await remove(did, on);

            return new Promise(resolve => { answers.push(() => resolve(list)); });
        });
        window.history.replaceState(null, '', pathOf({ saved: true }));
        render(<App api={api} />);
        const user = userEvent.setup();

        await waitFor(() => expect(screen.getAllByText(/cannot be shown/)).toHaveLength(2));
        for (const button of screen.getAllByRole('button', { name: 'Remove' })) {
            await user.click(button);
        }
        await waitFor(() => expect(answers).toHaveLength(2));
        // The answer to the first, which still lists the second, arrives last.
        const [first, second] = answers;

        second();
        first();
        await waitFor(() => expect(screen.queryByText(/cannot be shown/)).toBeNull());
    });

    it('shows the user\'s own as their pending edit leaves it, and as withdrawn once they withdraw it', async () => {
        const mine = under(post('did:cid:1', ALICE, 'Mine.'), 'did:cid:grant');
        const { api, state } = services({ me: granted, timeline: [mine] });
        state.known['did:cid:1'] = mine;
        state.saved = [{ did: 'did:cid:1', at: '2026-12-01T00:00:00.000Z' }];
        state.unanchored['did:cid:1'] = { versionId: 'bafyedited', memeplex: { ...mine.memeplex!, text: 'Edited.' } };
        window.history.replaceState(null, '', pathOf({ saved: true }));
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByText('Edited.')).toBeTruthy();
        expect(screen.queryByText('Mine.')).toBeNull();

        vi.mocked(api.withdraw).mockResolvedValue(undefined);
        await user.click(await toOpen());
        await choose(user, 'Withdraw');
        await waitFor(() => expect(api.withdraw).toHaveBeenCalledWith('did:cid:1'));
        await user.click(screen.getByRole('link', { name: 'Saved' }));

        expect(await screen.findByText(/^Withdrawn\./)).toBeTruthy();
        expect(screen.queryByText('Edited.')).toBeNull();
    });

    it('says when nothing is saved, and offers a visitor nothing to save', async () => {
        const { api } = services({ me: granted });
        window.history.replaceState(null, '', pathOf({ saved: true }));
        const { unmount } = render(<App api={api} />);

        expect(await screen.findByText(/Nothing saved/)).toBeTruthy();
        unmount();

        const visiting = services({ timeline: [post('did:cid:1', BOB, 'Public.')] });
        window.history.replaceState(null, '', pathOf({ publication: 'did:cid:1' }));
        visiting.state.known['did:cid:1'] = post('did:cid:1', BOB, 'Public.');
        render(<App api={visiting.api} />);

        expect(await screen.findByText('Public.')).toBeTruthy();
        expect(screen.queryByRole('link', { name: 'Saved' })).toBeNull();
        expect(await offered(userEvent.setup())).not.toContain('Save');
    });
});

describe('notifications', () => {
    const CAROL = 'did:cid:bagaaieracarolcarolcarolcarolcarolcarolcarolcarolcarolcaro';
    const DAN = 'did:cid:bagaaieradandandandandandandandandandandandandandandandan';
    const MINE = 'did:cid:mine';
    const PAPER = 'did:cid:paper';
    const OTHER = 'did:cid:other';
    const TEXT = 'My first post, which is about something long enough to be cut short somewhere past eighty characters.';
    const SHORT = `${TEXT.slice(0, 80).trimEnd()}…`;
    const SEEN_KEY = `memepool.seen.${ALICE}`;

    // A fixed time, n minutes past noon.
    const minute = (n: number) => new Date(Date.UTC(2026, 10, 21, 12, n)).toISOString();
    // An activity entry created at minute `at`.
    const entry = (did: string, author: string, memeplex: Record<string, unknown>, at = 0): Publication => ({
        state: 'published',
        did,
        current: 0,
        versions: [{ opid: `bafy${did.replace(/\W/g, '')}`, type: 'create', outcome: 'attributed', position: { block: 1, time: minute(at) } }],
        memeplex: { author, ...memeplex } as NonNullable<Publication['memeplex']>,
    });
    const reply = (did: string, author: string, at: number, text = 'Nice.') => entry(did, author, { kind: 'reply', target: MINE, text }, at);
    const like = (did: string, author: string, at: number, target = MINE) => entry(did, author, { kind: 'tag', target, tag: '❤️' }, at);

    const setup = (activity: Publication[], me: Me = granted) => {
        const made = services({ me });

        made.state.activity = activity;
        made.state.known[MINE] = post(MINE, ALICE, TEXT);
        made.state.known[OTHER] = post(OTHER, ALICE, 'Another post.');
        made.state.known[PAPER] = { ...post(PAPER, ALICE, ''), memeplex: { kind: 'paper', author: ALICE, title: 'On grouping', summary: 'About grouping.', authors: [ALICE, CAROL] } };
        made.state.people = { [BOB]: { name: 'Bob' }, [CAROL]: { name: 'Carol' }, [DAN]: { name: 'Dan' } };

        return made;
    };
    const notices = () => [...document.querySelectorAll<HTMLElement>('article.notice')];
    const said = (notice: HTMLElement) => notice.querySelector('.happened > span:last-child')!.textContent;
    const who = (notice: HTMLElement) => [...notice.querySelectorAll('.happened .called strong')].map(each => each.textContent);
    const headerLink = () => screen.findByRole('link', { name: /^Notifications/ });
    // The header link's text once the first activity fetch has been answered.
    const counted = async (api: Api) => {
        await waitFor(() => expect(api.activity).toHaveBeenCalled());
        await act(async () => { await Promise.resolve(); });

        return (await headerLink()).textContent;
    };
    const atNotifications = () => window.history.replaceState(null, '', '/notifications');
    // The notifications seen state at the service, once the page has sent what it holds.
    const storedSeen = (state: { seen: SeenState }) => {
        fireEvent(window, new Event('pagehide'));

        return state.seen.notifications;
    };

    const rows = () => [
        entry('did:cid:review', BOB, { kind: 'reply', target: MINE, text: 'Solid.', verdict: 'accept' }, 10),
        entry('did:cid:reply', CAROL, { kind: 'reply', target: MINE, text: 'Nice.' }, 9),
        entry('did:cid:quote', DAN, { kind: 'post', target: MINE, text: 'Look at this.' }, 8),
        entry('did:cid:boost', BOB, { kind: 'post', target: MINE }, 7),
        entry('did:cid:confirm', CAROL, { kind: 'tag', target: PAPER, tag: 'coauthor' }, 6),
        entry('did:cid:like', DAN, { kind: 'tag', target: MINE, tag: '❤️' }, 5),
        entry('did:cid:up', BOB, { kind: 'tag', target: MINE, tag: '👍' }, 4),
        entry('did:cid:down', CAROL, { kind: 'tag', target: MINE, tag: '👎' }, 3),
        entry('did:cid:physics', DAN, { kind: 'tag', target: MINE, tag: 'physics' }, 2),
        entry('did:cid:listed', BOB, { kind: 'paper', title: 'Joint work', summary: 'Together.', authors: [BOB, ALICE] }, 1),
        entry('did:cid:lost', CAROL, { kind: 'reply', target: 'did:cid:gone', text: 'Hello?' }, 0),
    ];

    it('does not quote a paper labelled spam in a coauthor notification', async () => {
        const listed = { ...entry('did:cid:listed', BOB, { kind: 'paper', title: 'Joint work', summary: 'Together.', authors: [BOB, ALICE] }, 1), labels: [{ tag: 'spam', author: CAROL, hides: true as const }] };
        const { api } = setup([listed]);
        atNotifications();
        render(<App api={api} />);

        await screen.findByRole('heading', { name: 'Notifications' });
        await waitFor(() => expect(notices().map(said)).toStrictEqual(['listed you as a coauthor of a paper']));
    });

    it('shows each kind of activity with who did it and which publication it is about', async () => {
        const { api } = setup(rows());
        atNotifications();
        render(<App api={api} />);

        await screen.findByRole('heading', { name: 'Notifications' });
        await waitFor(() => expect(notices().map(said)).toStrictEqual([
            `reviewed ${SHORT}`,
            `replied to ${SHORT}`,
            `quoted ${SHORT}`,
            `boosted ${SHORT}`,
            'confirmed they are a coauthor of On grouping',
            `liked ${SHORT}`,
            `gave ${SHORT} a thumbs up`,
            `gave ${SHORT} a thumbs down`,
            `tagged ${SHORT} physics`,
            'listed you as a coauthor of Joint work',
            'replied to your post',
        ]));
        await waitFor(() => expect(notices().map(who)).toStrictEqual([
            ['Bob'], ['Carol'], ['Dan'], ['Bob'], ['Carol'], ['Dan'], ['Bob'], ['Carol'], ['Dan'], ['Bob'], ['Carol'],
        ]));

        const all = notices();

        // Replies, reviews and quotes show their text; reactions do not.
        expect(all.map(each => each.querySelector('.excerpt')?.textContent ?? null)).toStrictEqual([
            'Solid.', 'Nice.', 'Look at this.', null, null, null, null, null, null, null, 'Hello?',
        ]);
        expect(all[0].querySelector('time')!.textContent).toBe(new Date(minute(10)).toLocaleString());
        // The time links to what a click opens.
        expect(all.map(each => each.querySelector('a.when')!.getAttribute('href'))).toStrictEqual([
            '/p/did:cid:review', '/p/did:cid:reply', '/p/did:cid:quote', `/p/${MINE}`, `/p/${PAPER}`,
            `/p/${MINE}`, `/p/${MINE}`, `/p/${MINE}`, `/p/${MINE}`, '/p/did:cid:listed', '/p/did:cid:lost',
        ]);
        // The page asks for the user's publication once, however many entries are about it.
        expect(vi.mocked(api.publication).mock.calls.filter(([did]) => did === MINE)).toHaveLength(1);
    });

    it('shows a mention with its text, and opens a reply that mentions the user in its thread', async () => {
        const { api } = setup([
            entry('did:cid:mention', BOB, { kind: 'post', text: `Ask [@alice](${ALICE}).`, mentions: [ALICE] }, 3),
            entry('did:cid:mentionreply', CAROL, { kind: 'reply', target: 'did:cid:theirs', text: `cc [@alice](${ALICE})`, mentions: [ALICE] }, 2),
            entry('did:cid:both', DAN, { kind: 'paper', title: 'Joint work', summary: 'Together.', authors: [DAN, ALICE], mentions: [ALICE] }, 1),
        ]);
        atNotifications();
        render(<App api={api} />);

        await screen.findByRole('heading', { name: 'Notifications' });
        await waitFor(() => expect(notices().map(said)).toStrictEqual(['mentioned you', 'mentioned you', 'listed you as a coauthor of Joint work']));

        const all = notices();

        expect(all.map(each => each.querySelector('.excerpt')?.textContent ?? null)).toStrictEqual(['Ask @alice.', 'cc @alice', null]);
        expect(all[0].querySelector('.excerpt a.mention')!.getAttribute('href')).toBe(`/a/${ALICE}`);
        expect(all.map(each => each.querySelector('a.when')!.getAttribute('href'))).toStrictEqual(['/p/did:cid:mention', '/p/did:cid:mentionreply', '/p/did:cid:both']);
    });

    it('renders reply text through Markdown and does not turn raw HTML in it into elements', async () => {
        const { api } = setup([reply('did:cid:reply', BOB, 1, '**bold** <script>window.pwned = 1</script> <b>raw</b>')]);
        atNotifications();
        render(<App api={api} />);

        const excerpt = await waitFor(() => {
            const found = document.querySelector('article.notice .excerpt .markdown');

            if (!found) {
                throw new Error('no reply text yet');
            }

            return found;
        });

        expect(excerpt.querySelector('strong')?.textContent).toBe('bold');
        expect(excerpt.querySelector('script')).toBeNull();
        expect(excerpt.querySelector('b')).toBeNull();
        expect(excerpt.textContent).toContain('<script>window.pwned = 1</script>');
    });

    it('groups likes on one post at the newest one, and keeps other posts and other reactions apart', async () => {
        const { api } = setup([
            like('did:cid:l3', DAN, 5),
            reply('did:cid:reply', CAROL, 4),
            like('did:cid:l2', CAROL, 3),
            like('did:cid:l1', BOB, 2),
            like('did:cid:l0', BOB, 1, OTHER),
            entry('did:cid:boost', CAROL, { kind: 'post', target: MINE }, 0),
        ]);
        atNotifications();
        render(<App api={api} />);

        await waitFor(() => expect(notices().map(said)).toStrictEqual([`liked ${SHORT}`, `replied to ${SHORT}`, 'liked Another post.', `boosted ${SHORT}`]));
        const [likes, , other, boost] = notices();

        expect(who(likes)).toStrictEqual(['Dan']);
        expect(likes.querySelector('.happened')!.textContent).toContain(' and 2 others');
        expect(likes.querySelector('time')!.textContent).toBe(new Date(minute(5)).toLocaleString());
        expect(who(other)).toStrictEqual(['Bob']);
        expect(who(boost)).toStrictEqual(['Carol']);
    });

    it('names two people in a group by name', async () => {
        const { api } = setup([like('did:cid:l2', CAROL, 2), like('did:cid:l1', BOB, 1)]);
        atNotifications();
        render(<App api={api} />);

        await waitFor(() => expect(notices().map(who)).toStrictEqual([['Carol', 'Bob']]));
    });

    it('opens what each kind of entry is about, and Back returns to the list', async () => {
        const cases: [string, string][] = [
            // A review is opened in the thread of the post it reviews, at the review.
            ['did:cid:review', `/p/${MINE}/r/did:cid:review`],
            ['did:cid:quote', '/p/did:cid:quote'],
            ['did:cid:boost', `/p/${MINE}`],
            ['did:cid:confirm', `/p/${PAPER}`],
            ['did:cid:like', `/p/${MINE}`],
            ['did:cid:listed', '/p/did:cid:listed'],
        ];
        const user = userEvent.setup();

        for (const [did, path] of cases) {
            const { api } = setup(rows());
            atNotifications();
            render(<App api={api} />);

            const notice = await waitFor(() => {
                const found = notices().find(each => each.querySelector('a.when')!.getAttribute('href') === `/p/${did}` || (path !== `/p/${did}` && each.querySelector('.happened > span:last-child')!.textContent!.startsWith(did === 'did:cid:boost' ? 'boosted' : did === 'did:cid:like' ? 'liked' : 'confirmed')));

                if (!found) {
                    throw new Error(`no entry for ${did}`);
                }

                return found;
            });

            await user.click(notice.querySelector('.happened > span:last-child')!);
            await waitFor(() => expect(window.location.pathname).toBe(path));
            await user.click(await screen.findByRole('button', { name: 'Back' }));
            expect(await screen.findByRole('heading', { name: 'Notifications' })).toBeTruthy();
            expect(window.location.pathname).toBe('/notifications');
            cleanup();
            window.history.replaceState(null, '', '/');
        }
    });

    it('says so when the user\'s publication can no longer be opened', async () => {
        const { api, state } = setup([like('did:cid:like', BOB, 1)]);
        state.known[MINE] = { ...post(MINE, ALICE, TEXT), state: 'withdrawn' };
        atNotifications();
        render(<App api={api} />);
        const user = userEvent.setup();

        await waitFor(() => expect(notices()).toHaveLength(1));
        await user.click(notices()[0].querySelector('.happened > span:last-child')!);

        expect((await screen.findByRole('alert')).textContent).toBe('This can\'t be opened. It may have been withdrawn.');
        expect(window.location.pathname).toBe('/notifications');
    });

    it('names the user\'s post by an edit of theirs that is waiting to be anchored, as the timeline shows it', async () => {
        const { api, state } = setup([like('did:cid:like', BOB, 1)]);
        state.unanchored[MINE] = { versionId: 'bafyedit', memeplex: { kind: 'post', author: ALICE, text: 'Edited text.' } };
        atNotifications();
        render(<App api={api} />);

        await waitFor(() => expect(notices().map(said)).toStrictEqual(['liked Edited text.']));
    });

    it('does not open a post the user has withdrawn while the withdrawal waits to be anchored', async () => {
        localStorage.setItem(`memepool.withdrawn.${ALICE}`, JSON.stringify([MINE]));
        const { api } = setup([like('did:cid:like', BOB, 1)]);
        atNotifications();
        render(<App api={api} />);
        const user = userEvent.setup();

        await waitFor(() => expect(notices()).toHaveLength(1));
        await user.click(notices()[0].querySelector('.happened > span:last-child')!);

        expect((await screen.findByRole('alert')).textContent).toBe('This can\'t be opened. It may have been withdrawn.');
        expect(window.location.pathname).toBe('/notifications');
    });

    it('shows a coauthor tag as a confirmation only on the user\'s paper that lists the tagger', async () => {
        const { api } = setup([
            entry('did:cid:c3', CAROL, { kind: 'tag', target: PAPER, tag: 'coauthor' }, 3),
            entry('did:cid:c2', DAN, { kind: 'tag', target: PAPER, tag: 'coauthor' }, 2),
            entry('did:cid:c1', BOB, { kind: 'tag', target: MINE, tag: 'coauthor' }, 1),
        ]);
        atNotifications();
        render(<App api={api} />);

        await waitFor(() => expect(notices().map(said)).toStrictEqual([
            'confirmed they are a coauthor of On grouping',
            'tagged On grouping coauthor',
            `tagged ${SHORT} coauthor`,
        ]));
    });

    it('shows a coauthor tag as an ordinary tag while the paper it is on is being read', async () => {
        const { api } = setup([entry('did:cid:c1', CAROL, { kind: 'tag', target: PAPER, tag: 'coauthor' }, 1)]);
        vi.mocked(api.publication).mockImplementation(() => new Promise(() => undefined));
        atNotifications();
        render(<App api={api} />);

        await waitFor(() => expect(notices().map(said)).toStrictEqual(['tagged your post coauthor']));
    });

    it('shows the time of a reaction as plain text when the user has withdrawn the post', async () => {
        localStorage.setItem(`memepool.withdrawn.${ALICE}`, JSON.stringify([MINE]));
        const { api } = setup([like('did:cid:like', BOB, 1)]);
        atNotifications();
        render(<App api={api} />);

        await waitFor(() => expect(notices()).toHaveLength(1));
        expect(notices()[0].querySelector('a.when')).toBeNull();
        expect(notices()[0].querySelector('time')!.textContent).toBe(new Date(minute(1)).toLocaleString());
    });

    it('never shows or fetches notifications for a visitor who goes back to the address after signing out', async () => {
        const featured = document.createElement('meta');

        featured.name = 'memepool:featured';
        featured.content = DAN;
        document.head.append(featured);
        try {
            await visitorGoesBack();
        }
        finally {
            featured.remove();
        }
    });

    const visitorGoesBack = async () => {
        const { api, state } = setup([reply('did:cid:reply', BOB, 1)]);
        state.timeline = [post('did:cid:frombob', BOB, 'From Bob.'), post('did:cid:fromdan', DAN, 'From Dan.')];
        atNotifications();
        render(<App api={api} />);
        const user = userEvent.setup();

        await waitFor(() => expect(notices()).toHaveLength(1));
        await user.click(notices()[0].querySelector('.identity.visit')!);
        await waitFor(() => expect(window.location.pathname).toBe(`/a/${BOB}`));
        await signOutFrom(user);
        await screen.findByRole('button', { name: 'Sign in with your wallet' });

        window.history.pushState(null, '', '/notifications');
        fireEvent(window, new PopStateEvent('popstate'));

        expect(await screen.findByRole('button', { name: 'Sign in with your wallet' })).toBeTruthy();
        expect(screen.queryByRole('heading', { name: 'Notifications' })).toBeNull();
        expect(screen.queryByRole('link', { name: /^Notifications/ })).toBeNull();
        expect(vi.mocked(api.activity).mock.calls.every(([author]) => author === ALICE)).toBe(true);
        // The landing view lists the site's featured authors, not the author page that was open.
        expect(await screen.findByText('From Dan.')).toBeTruthy();
        expect(screen.queryByText('From Bob.')).toBeNull();
    };

    it('loads older entries and groups them with what is already shown', async () => {
        const first = [
            ...Array.from({ length: 49 }, (_, index) => reply(`did:cid:r${index}`, BOB, 200 - index)),
            like('did:cid:l1', BOB, 100),
        ];
        const { api } = setup([...first, like('did:cid:l2', CAROL, 50), reply('did:cid:last', DAN, 40)]);
        atNotifications();
        render(<App api={api} />);
        const user = userEvent.setup();

        await waitFor(() => expect(notices()).toHaveLength(50));
        await waitFor(() => expect(who(notices()[49])).toStrictEqual(['Bob']));

        await user.click(screen.getByRole('button', { name: 'Older' }));

        await waitFor(() => expect(notices()).toHaveLength(51));
        await waitFor(() => expect(who(notices()[49])).toStrictEqual(['Bob', 'Carol']));
        await waitFor(() => expect(who(notices()[50])).toStrictEqual(['Dan']));
        expect(vi.mocked(api.activity)).toHaveBeenLastCalledWith(ALICE, 50);
        expect(screen.queryByRole('button', { name: 'Older' })).toBeNull();
    });

    it('says when there are no notifications', async () => {
        const { api } = setup([]);
        atNotifications();
        render(<App api={api} />);

        expect(await screen.findByText('No notifications yet.')).toBeTruthy();
    });

    it('shows Loading while the first page is fetched', async () => {
        const { api } = setup([]);
        vi.mocked(api.activity).mockImplementation(() => new Promise(() => undefined));
        atNotifications();
        render(<App api={api} />);

        const heading = await screen.findByRole('heading', { name: 'Notifications' });

        expect(within(heading.closest('section')!).getByText('Loading…')).toBeTruthy();
    });

    it('shows an error when the first page fails, and keeps the list when an older page fails', async () => {
        const failing = setup([]);
        vi.mocked(failing.api.activity).mockRejectedValue(new ApiError(503, 'the indexer is down'));
        atNotifications();
        render(<App api={failing.api} />);

        expect((await screen.findByRole('alert')).textContent).toBe('the indexer is down');
        expect(screen.queryByText('Loading…')).toBeNull();
        cleanup();

        const { api } = setup(Array.from({ length: 51 }, (_, index) => reply(`did:cid:r${index}`, BOB, 100 - index)));
        atNotifications();
        render(<App api={api} />);
        const user = userEvent.setup();

        await waitFor(() => expect(notices()).toHaveLength(50));
        vi.mocked(api.activity).mockRejectedValueOnce(new ApiError(503, 'the indexer is down'));
        await user.click(screen.getByRole('button', { name: 'Older' }));

        expect((await screen.findByRole('alert')).textContent).toBe('the indexer is down');
        expect(notices()).toHaveLength(50);
    });

    it('shows a visitor the sign-in form at the notifications address, and the list once signed in', async () => {
        const { api, state } = setup([reply('did:cid:reply', BOB, 1)], undefined);
        state.me = undefined;
        atNotifications();
        render(<App api={api} pollMs={60_000} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Sign in with your wallet' }));
        expect(screen.queryByRole('heading', { name: 'Notifications' })).toBeNull();
        expect(screen.queryByRole('link', { name: /^Notifications/ })).toBeNull();
        expect(api.activity).not.toHaveBeenCalled();
        expect(window.location.pathname).toBe('/notifications');

        await user.click(await screen.findByText('My wallet gave me a response to paste'));
        await user.type(screen.getByLabelText('Response'), 'did:cid:response');
        vi.mocked(api.login).mockImplementation(async () => { state.me = granted; return { did: ALICE }; });
        await user.click(screen.getByRole('button', { name: 'Sign in' }));

        expect(await screen.findByRole('heading', { name: 'Notifications' })).toBeTruthy();
        await waitFor(() => expect(notices()).toHaveLength(1));
        expect(window.location.pathname).toBe('/notifications');
    });

    it('leaves a kind the user switched off out of the unread count, and still lists it on the notifications page', async () => {
        const made = setup([reply('did:cid:r1', BOB, 4), like('did:cid:l1', BOB, 3), like('did:cid:l2', CAROL, 2)]);
        render(<App api={made.api} />);
        const user = userEvent.setup();

        await waitFor(async () => expect((await headerLink()).textContent).toBe('Notifications (2)'));
        await user.click(screen.getByRole('link', { name: 'Settings' }));

        const kinds = await screen.findByRole('group', { name: 'Count as unread' });

        expect(within(kinds).getAllByRole('checkbox').every(each => (each as HTMLInputElement).checked)).toBe(true);
        await user.click(within(kinds).getByRole('checkbox', { name: 'Likes' }));

        await waitFor(async () => expect((await headerLink()).textContent).toBe('Notifications (1)'));
        await waitFor(() => expect(made.state.preferences).toStrictEqual({ 'unread.liked': false }));

        await user.click(await headerLink());
        await waitFor(() => expect(notices()).toHaveLength(2));
        // The likes are listed, grouped, beside the reply.
        expect(notices().map(each => said(each).split(' ')[0])).toStrictEqual(['replied', 'liked']);
    });

    it('shows no count at zero, the number of unread items, and 50+ only for a full page that is all unread', async () => {
        const empty = setup([]);
        render(<App api={empty.api} />);
        expect(await counted(empty.api)).toBe('Notifications');
        cleanup();

        const some = setup([reply('did:cid:r1', BOB, 4), like('did:cid:l1', BOB, 3), like('did:cid:l2', CAROL, 2), reply('did:cid:r2', CAROL, 1)]);
        render(<App api={some.api} />);
        await waitFor(async () => expect((await headerLink()).textContent).toBe('Notifications (3)'));
        expect((await headerLink()).getAttribute('href')).toBe('/notifications');
        cleanup();

        const page = Array.from({ length: 50 }, (_, index) => reply(`did:cid:r${index}`, BOB, 100 - index));
        const full = setup(page);
        render(<App api={full.api} />);
        await waitFor(async () => expect((await headerLink()).textContent).toBe('Notifications (50+)'));
        cleanup();

        localStorage.setItem(SEEN_KEY, JSON.stringify({ seen: [['did:cid:r7', minute(93)]] }));
        const almost = setup(page);
        render(<App api={almost.api} />);
        await waitFor(async () => expect((await headerLink()).textContent).toBe('Notifications (49)'));
    });

    it('leaves a blocked author\'s entries out of the page and out of the unread count', async () => {
        const { api, state } = setup([reply('did:cid:r1', BOB, 4), like('did:cid:l1', BOB, 3), like('did:cid:l2', CAROL, 2), reply('did:cid:r2', CAROL, 1)]);
        blockingIn(state, [BOB]);
        render(<App api={api} />);
        const user = userEvent.setup();

        // Carol's like and reply; Bob's reply and his like in the group are left out.
        await waitFor(async () => expect((await headerLink()).textContent).toBe('Notifications (2)'));
        await user.click(await headerLink());
        await waitFor(() => expect(notices()).toHaveLength(2));
        expect(notices().flatMap(who)).toStrictEqual(['Carol', 'Carol']);
    });

    it('marks entries seen when the page is opened, keeps their markers while it is open, and keeps them seen after a reload', async () => {
        const activity = [reply('did:cid:r1', BOB, 3), like('did:cid:l1', BOB, 2), like('did:cid:l2', CAROL, 1)];
        const { api, state } = setup(activity);
        render(<App api={api} />);
        const user = userEvent.setup();

        await waitFor(async () => expect((await headerLink()).textContent).toBe('Notifications (2)'));
        await user.click(await headerLink());

        expect(await screen.findByRole('heading', { name: 'Notifications' })).toBeTruthy();
        expect(window.location.pathname).toBe('/notifications');
        await waitFor(async () => expect((await headerLink()).textContent).toBe('Notifications'));
        await waitFor(() => expect(notices()).toHaveLength(2));
        expect(notices().map(each => [each.classList.contains('unread'), each.querySelector('.new')?.textContent])).toStrictEqual([[true, 'New'], [true, 'New']]);
        expect(storedSeen(state).seen.map(([did]) => did).sort()).toStrictEqual(['did:cid:l1', 'did:cid:l2', 'did:cid:r1']);
        cleanup();

        render(<App api={api} />);
        await waitFor(() => expect(notices()).toHaveLength(2));
        expect(notices().some(each => each.classList.contains('unread'))).toBe(false);
        expect((await headerLink()).textContent).toBe('Notifications');
        cleanup();

        window.history.replaceState(null, '', '/');
        render(<App api={api} />);
        expect(await counted(api)).toBe('Notifications');
    });

    it('marks unseen entries as new when the notifications address is opened directly', async () => {
        localStorage.setItem(SEEN_KEY, JSON.stringify({ seen: [['did:cid:r1', minute(1)]] }));
        const { api } = setup([reply('did:cid:r2', CAROL, 2), reply('did:cid:r1', BOB, 1)]);
        atNotifications();
        render(<App api={api} />);

        await waitFor(() => expect(notices()).toHaveLength(2));
        await waitFor(async () => expect((await headerLink()).textContent).toBe('Notifications'));
        expect(notices().map(each => each.classList.contains('unread'))).toStrictEqual([true, false]);
    });

    it('marks a mention that an edit made as new, at the time of the edit, though the publication was seen before', async () => {
        localStorage.setItem(SEEN_KEY, JSON.stringify({ seen: [['did:cid:m1', minute(1)], ['did:cid:m2', minute(1)]], cutoff: minute(2) }));
        const mentioned = (did: string, since: string) => ({ ...entry(did, BOB, { kind: 'post', text: 'Hello.', mentions: [ALICE] }, 1), mentionedAt: since });
        const { api, state } = setup([mentioned('did:cid:m1', minute(5)), mentioned('did:cid:m2', minute(4))]);
        atNotifications();
        render(<App api={api} />);

        await waitFor(() => expect(notices()).toHaveLength(2));
        expect(notices().map(each => each.classList.contains('unread'))).toStrictEqual([true, true]);
        expect(notices().map(each => each.querySelector('time')!.textContent)).toStrictEqual([new Date(minute(5)).toLocaleString(), new Date(minute(4)).toLocaleString()]);
        // What is stored is the time of the mention, so it is seen from then on.
        await waitFor(() => expect(storedSeen(state)?.seen).toEqual(expect.arrayContaining([['did:cid:m1', minute(5)], ['did:cid:m2', minute(4)]])));
    });

    it('refetches the list when the header link is followed while the page is open', async () => {
        const { api, state } = setup([reply('did:cid:r1', BOB, 1)]);
        atNotifications();
        render(<App api={api} />);
        const user = userEvent.setup();

        await waitFor(() => expect(notices()).toHaveLength(1));
        state.activity = [reply('did:cid:r2', CAROL, 2), ...state.activity];
        await user.click(await headerLink());

        await waitFor(() => expect(notices()).toHaveLength(2));
        expect(notices()[0].classList.contains('unread')).toBe(true);
        expect(notices()[1].classList.contains('unread')).toBe(false);
    });

    it('does not refetch the list for a modified click on the header link, and does for a plain click', async () => {
        const { api } = setup(Array.from({ length: 51 }, (_, index) => reply(`did:cid:r${index}`, BOB, 100 - index)));
        atNotifications();
        render(<App api={api} />);
        const user = userEvent.setup();

        await waitFor(() => expect(notices()).toHaveLength(50));
        await user.click(screen.getByRole('button', { name: 'Older' }));
        await waitFor(() => expect(notices()).toHaveLength(51));
        const calls = vi.mocked(api.activity).mock.calls.length;

        fireEvent.click(await headerLink(), { ctrlKey: true });
        await act(async () => { await Promise.resolve(); });
        expect(vi.mocked(api.activity).mock.calls.length).toBe(calls);
        expect(notices()).toHaveLength(51);

        await user.click(await headerLink());
        await waitFor(() => expect(vi.mocked(api.activity).mock.calls.length).toBe(calls + 1));
        await waitFor(() => expect(notices()).toHaveLength(50));
    });

    it('keeps the 500 newest seen entries, sets the cutoff from those dropped, and counts entries at or before it as seen', async () => {
        localStorage.setItem(SEEN_KEY, JSON.stringify({ seen: Array.from({ length: 500 }, (_, index) => [`did:cid:s${index}`, minute(index)]) }));
        const adding = setup([reply('did:cid:n2', BOB, 602), reply('did:cid:n1', BOB, 601), reply('did:cid:n0', BOB, 600)]);
        atNotifications();
        render(<App api={adding.api} />);

        await waitFor(() => expect(storedSeen(adding.state).seen.some(([did]) => did === 'did:cid:n0')).toBe(true));
        expect(storedSeen(adding.state).seen).toHaveLength(500);
        const kept = new Set(storedSeen(adding.state).seen.map(([did]) => did));

        expect(['did:cid:n0', 'did:cid:n1', 'did:cid:n2'].every(did => kept.has(did))).toBe(true);
        expect(['did:cid:s0', 'did:cid:s1', 'did:cid:s2'].some(did => kept.has(did))).toBe(false);
        expect(kept.has('did:cid:s3')).toBe(true);
        expect(storedSeen(adding.state).cutoff).toBe(minute(2));
        cleanup();

        // Not stored, but at or before the cutoff: seen. After it: unread.
        window.history.replaceState(null, '', '/');
        adding.state.activity = [reply('did:cid:late', CAROL, 450), reply('did:cid:old', CAROL, 2), reply('did:cid:older', CAROL, 1)];
        render(<App api={adding.api} />);
        await waitFor(async () => expect((await headerLink()).textContent).toBe('Notifications (1)'));
    });

    it('keeps the later cutoff when a new eviction drops older entries', async () => {
        localStorage.setItem(SEEN_KEY, JSON.stringify({ seen: Array.from({ length: 500 }, (_, index) => [`did:cid:s${index}`, minute(index + 100)]), cutoff: minute(300) }));
        const { api, state } = setup([reply('did:cid:n0', BOB, 50)]);
        atNotifications();
        render(<App api={api} />);

        await waitFor(() => expect(notices()).toHaveLength(1));
        expect(storedSeen(state).seen.some(([did]) => did === 'did:cid:n0')).toBe(false);
        expect(storedSeen(state).cutoff).toBe(minute(300));
        expect(storedSeen(state).seen).toHaveLength(500);
    });

    it('counts an unseen entry with an early block time as unread before anything has been dropped', async () => {
        localStorage.setItem(SEEN_KEY, JSON.stringify({ seen: Array.from({ length: 10 }, (_, index) => [`did:cid:s${index}`, minute(100 + index)]) }));
        const { api } = setup([reply('did:cid:s9', BOB, 109), reply('did:cid:early', BOB, 1)]);
        render(<App api={api} />);

        await waitFor(async () => expect((await headerLink()).textContent).toBe('Notifications (1)'));
    });

    it('does not count a seen entry again when it comes back onto the first page', async () => {
        const { api, state } = setup([reply('did:cid:a', BOB, 1)]);
        atNotifications();
        render(<App api={api} />);
        await waitFor(() => expect(storedSeen(state).seen).toHaveLength(1));
        cleanup();

        // A newer entry is seen while the first one is off the first page.
        state.activity = [reply('did:cid:b', CAROL, 2)];
        atNotifications();
        render(<App api={api} />);
        await waitFor(() => expect(storedSeen(state).seen).toHaveLength(2));
        cleanup();

        // The newer one is withdrawn, and the first one is back.
        state.activity = [reply('did:cid:a', BOB, 1)];
        window.history.replaceState(null, '', '/');
        render(<App api={api} />);
        expect(await counted(api)).toBe('Notifications');
    });

    it('treats malformed seen state as nothing seen', async () => {
        for (const stored of ['not json', '{"seen":"x"}', '{"seen":[["did:cid:a"],[1,2]],"cutoff":5}']) {
            localStorage.setItem(SEEN_KEY, stored);
            const { api } = setup([reply('did:cid:a', BOB, 1)]);
            render(<App api={api} />);

            await waitFor(async () => expect((await headerLink()).textContent).toBe('Notifications (1)'));
            cleanup();
        }
    });

    it('clears the count for the session when storage cannot be written', async () => {
        const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage is full'); });

        try {
            const { api } = setup([reply('did:cid:a', BOB, 1)]);
            render(<App api={api} />);
            const user = userEvent.setup();

            await waitFor(async () => expect((await headerLink()).textContent).toBe('Notifications (1)'));
            await user.click(await headerLink());
            await waitFor(() => expect(notices()).toHaveLength(1));
            await waitFor(async () => expect((await headerLink()).textContent).toBe('Notifications'));
        }
        finally {
            write.mockRestore();
        }
    });

    it('updates the count when the tab becomes visible after another browser marked entries seen', async () => {
        const { api, state } = setup([reply('did:cid:a', BOB, 1)]);
        render(<App api={api} />);

        await waitFor(async () => expect((await headerLink()).textContent).toBe('Notifications (1)'));
        state.seen = { ...state.seen, notifications: { seen: [['did:cid:a', minute(1)]] } };
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });

        await waitFor(async () => expect((await headerLink()).textContent).toBe('Notifications'));
    });

    it('refetches the count when the tab becomes visible and every two minutes, but not while hidden', async () => {
        let visibility: DocumentVisibilityState = 'visible';
        const visible = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);

        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        try {
            const { api } = setup([]);
            const calls = () => vi.mocked(api.activity).mock.calls.length;
            render(<App api={api} />);

            await headerLink();
            // The link is shown before the first count has been asked for.
            await waitFor(() => expect(calls()).toBe(1));

            await act(async () => { vi.advanceTimersByTime(2 * 60 * 1000); });
            expect(calls()).toBe(2);

            visibility = 'hidden';
            await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
            await act(async () => { vi.advanceTimersByTime(4 * 60 * 1000); });
            expect(calls()).toBe(2);

            visibility = 'visible';
            await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
            expect(calls()).toBe(3);
        }
        finally {
            vi.useRealTimers();
            visible.mockRestore();
        }
    });
});

describe('new posts on the timeline', () => {
    const CAROL = 'did:cid:bagaaieracarolcarolcarolcarolcarolcarolcarolcarolcarolcaro';
    const TIMELINE_KEY = `memepool.seen-timeline.${ALICE}`;

    // A fixed time, n minutes past noon.
    const minute = (n: number) => new Date(Date.UTC(2026, 10, 21, 12, n)).toISOString();
    const at = postAt;
    const storeSeen = (seen: [string, string][], cutoff?: string) => localStorage.setItem(TIMELINE_KEY, JSON.stringify(cutoff ? { seen, cutoff } : { seen }));
    // The timeline seen state at the service, once the page has sent what it holds.
    const storedSeen = (state: { seen: SeenState }) => {
        fireEvent(window, new Event('pagehide'));

        return state.seen.timeline;
    };
    const setup = (timeline: Publication[]) => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB, CAROL]));

        return services({ me: granted, timeline });
    };
    // The Timeline heading's text without its Refresh button, once the timeline has loaded.
    const heading = async () => {
        const found = await screen.findByRole('heading', { name: /^Timeline/ });

        await waitFor(() => {
            if (!found.closest('section')!.querySelector('article.post')) {
                throw new Error('the timeline has not loaded');
            }
        });

        return found.textContent!.replace(/ ?Refresh$/, '');
    };
    // How many times the timeline's Posts tab was read. The other tabs are read beside it.
    const postReads = (api: Api) => vi.mocked(api.timeline).mock.calls.filter(([, , kinds, titled]) => kinds?.[0] === 'post' && titled === false).length;
    // The posts listed with the "New" marker, by their text.
    const marked = () => [...document.querySelectorAll('article.post.unread')].map(each => [
        each.querySelector('.markdown')?.textContent?.trim(),
        each.querySelector('.new')?.textContent,
    ]);

    it('marks nothing as new on the first visit, and fills the seen set', async () => {
        const { api, state } = setup([at('did:cid:b2', BOB, 3), at('did:cid:c1', CAROL, 2), at('did:cid:a1', ALICE, 1)]);
        render(<App api={api} />);

        expect(await heading()).toBe('Timeline');
        expect(marked()).toStrictEqual([]);
        await waitFor(() => expect(storedSeen(state)).toStrictEqual({ seen: [['did:cid:b2', minute(3)], ['did:cid:c1', minute(2)], ['did:cid:a1', minute(1)]] }));
    });

    it('counts and marks unseen posts by others, and not the user\'s own or waiting posts', async () => {
        storeSeen([['did:cid:b1', minute(1)]]);
        localStorage.setItem(`memepool.waiting.${ALICE}`, JSON.stringify([{ did: 'did:cid:waiting', text: 'Still waiting.' }]));
        const { api, state } = setup([at('did:cid:b3', BOB, 4), at('did:cid:a2', ALICE, 3), at('did:cid:c2', CAROL, 2), at('did:cid:b1', BOB, 1)]);
        render(<App api={api} />);

        // The waiting post is listed before the timeline has been read, so the count is waited for.
        await waitFor(async () => expect(await heading()).toBe('Timeline (2 new)'));
        expect(marked()).toStrictEqual([['Post b3.', 'New'], ['Post c2.', 'New']]);
        expect(await screen.findByText('Still waiting.')).toBeTruthy();
        expect(storedSeen(state).seen.map(([did]) => did).sort()).toStrictEqual(['did:cid:a2', 'did:cid:b1', 'did:cid:b3', 'did:cid:c2']);
    });

    it('does not count a new post by a blocked author', async () => {
        const { api, state } = setup([at('did:cid:b3', BOB, 4), at('did:cid:c2', CAROL, 2), at('did:cid:b1', BOB, 1)]);
        blockingIn(state, [BOB], [BOB, CAROL]);
        state.seen = { notifications: { seen: [] }, timeline: { seen: [['did:cid:b1', minute(1)]] } };
        render(<App api={api} />);

        expect(await heading()).toBe('Timeline (1 new)');
        expect(marked()).toStrictEqual([['Post c2.', 'New']]);
    });

    it('shows no count or markers after a refresh, after coming back from a post, or after a reload', async () => {
        storeSeen([['did:cid:b1', minute(1)]]);
        const { api, state } = setup([at('did:cid:b2', BOB, 2), at('did:cid:b1', BOB, 1)]);
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await heading()).toBe('Timeline (1 new)');
        await user.click(screen.getByText('Post b2.'));
        await user.click(await screen.findByRole('button', { name: 'Back' }));
        await waitFor(() => expect(postReads(api)).toBe(2));
        expect(await heading()).toBe('Timeline');
        expect(marked()).toStrictEqual([]);

        state.timeline = [at('did:cid:c3', CAROL, 3), ...state.timeline];
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(marked()).toStrictEqual([['Post c3.', 'New']]));
        expect(await heading()).toBe('Timeline (1 new)');

        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(postReads(api)).toBe(4));
        await waitFor(() => expect(marked()).toStrictEqual([]));
        expect(await heading()).toBe('Timeline');
        cleanup();

        render(<App api={api} />);
        expect(await heading()).toBe('Timeline');
        expect(marked()).toStrictEqual([]);
    });

    it('shows 50+ only for a full page whose posts by others are all unseen, and the exact number otherwise', async () => {
        storeSeen([['did:cid:elsewhere', minute(0)]]);
        const page = [at('did:cid:mine', ALICE, 200), ...Array.from({ length: 49 }, (_, index) => at(`did:cid:b${index}`, BOB, 100 - index))];
        const full = setup(page);
        render(<App api={full.api} />);
        expect(await heading()).toBe('Timeline (50+ new)');
        cleanup();

        storeSeen([['did:cid:b5', minute(95)]]);
        const almost = setup(page);
        render(<App api={almost.api} />);
        expect(await heading()).toBe('Timeline (48 new)');
        cleanup();

        storeSeen([['did:cid:elsewhere', minute(0)]]);
        const short = setup([at('did:cid:b3', BOB, 3), at('did:cid:c2', CAROL, 2), at('did:cid:b1', BOB, 1)]);
        render(<App api={short.api} />);
        expect(await heading()).toBe('Timeline (3 new)');
    });

    it('decides whether the page is full from the posts on it, not from what the indexer returned before filtering', async () => {
        storeSeen([['did:cid:elsewhere', minute(0)]]);
        const { api } = setup([]);
        vi.mocked(api.timeline).mockResolvedValue({ total: 50, publications: [at('did:cid:b1', BOB, 1)], read: 50 });
        render(<App api={api} />);

        expect(await heading()).toBe('Timeline (1 new)');
    });

    it('adds posts loaded with Older to the seen set without changing the count', async () => {
        storeSeen([['did:cid:elsewhere', minute(0)]]);
        const { api, state } = setup(Array.from({ length: 52 }, (_, index) => at(`did:cid:b${index}`, BOB, 100 - index)));
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await heading()).toBe('Timeline (50+ new)');
        await user.click(screen.getByRole('button', { name: 'Older' }));
        await waitFor(() => expect(storedSeen(state).seen.map(([did]) => did)).toContain('did:cid:b51'));
        expect(storedSeen(state).seen.map(([did]) => did)).toContain('did:cid:b50');
        expect(await heading()).toBe('Timeline (50+ new)');
        expect(marked()).toHaveLength(50);
    });

    it('keeps the 500 newest seen posts, sets the cutoff from those dropped, and treats posts at or before it as seen', async () => {
        storeSeen(Array.from({ length: 500 }, (_, index) => [`did:cid:s${index}`, minute(index)]));
        const adding = setup([at('did:cid:n2', BOB, 602), at('did:cid:n1', BOB, 601), at('did:cid:n0', BOB, 600)]);
        render(<App api={adding.api} />);

        expect(await heading()).toBe('Timeline (3 new)');
        await waitFor(() => expect(storedSeen(adding.state).cutoff).toBe(minute(2)));
        expect(storedSeen(adding.state).seen).toHaveLength(500);
        cleanup();

        adding.state.timeline = [at('did:cid:late', CAROL, 450), at('did:cid:old', CAROL, 2), at('did:cid:older', CAROL, 1)];
        render(<App api={adding.api} />);
        expect(await heading()).toBe('Timeline (1 new)');
        expect(marked()).toStrictEqual([['Post late.', 'New']]);
    });

    it('shows no count on an author\'s page and writes nothing to the timeline\'s seen set', async () => {
        storeSeen([['did:cid:b1', minute(1)]]);
        window.history.replaceState(null, '', `/a/${BOB}`);
        const { api, state } = setup([at('did:cid:b2', BOB, 2), at('did:cid:b1', BOB, 1)]);
        render(<App api={api} />);

        expect(await screen.findByText('Post b2.')).toBeTruthy();
        await waitFor(() => expect(vi.mocked(api.timeline).mock.calls.some(([authors]) => authors?.length === 1 && authors[0] === BOB)).toBe(true));
        expect(screen.queryByRole('heading', { name: /^Timeline/ })).toBeNull();
        expect(marked()).toStrictEqual([]);
        expect(storedSeen(state)).toStrictEqual({ seen: [['did:cid:b1', minute(1)]] });
    });

    it('shows a visitor\'s featured list with no markers and writes no timeline seen set', async () => {
        const tag = document.createElement('meta');

        tag.name = 'memepool:featured';
        tag.content = BOB;
        document.head.append(tag);
        try {
            const { api } = services({ timeline: [at('did:cid:b2', BOB, 2), at('did:cid:b1', BOB, 1)] });
            render(<App api={api} />);

            expect(await screen.findByText('Post b2.')).toBeTruthy();
            expect(marked()).toStrictEqual([]);
            expect(api.addSeen).not.toHaveBeenCalled();
        }
        finally {
            tag.remove();
        }
    });

    it('does not mark timeline posts as seen while the notifications page is shown over them', async () => {
        storeSeen([['did:cid:b1', minute(1)]]);
        window.history.replaceState(null, '', '/notifications');
        const { api, state } = setup([at('did:cid:b2', BOB, 2), at('did:cid:b1', BOB, 1)]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByRole('heading', { name: 'Notifications' });
        await waitFor(() => expect(api.timeline).toHaveBeenCalled());
        await act(async () => { await Promise.resolve(); });
        expect(storedSeen(state)).toStrictEqual({ seen: [['did:cid:b1', minute(1)]] });

        await user.click(screen.getByRole('link', { name: 'Memepool' }));
        expect(await heading()).toBe('Timeline (1 new)');
        expect(marked()).toStrictEqual([['Post b2.', 'New']]);
    });

    it('marks a page fetched under the notifications page when the user goes back to the timeline with the browser', async () => {
        storeSeen([['did:cid:b1', minute(1)]]);
        window.history.replaceState(null, '', '/notifications');
        const { api, state } = setup([at('did:cid:b2', BOB, 2), at('did:cid:b1', BOB, 1)]);
        render(<App api={api} />);

        await screen.findByRole('heading', { name: 'Notifications' });
        await waitFor(() => expect(postReads(api)).toBe(1));
        await act(async () => { await Promise.resolve(); });
        expect(storedSeen(state)).toStrictEqual({ seen: [['did:cid:b1', minute(1)]] });

        window.history.pushState(null, '', '/');
        fireEvent(window, new PopStateEvent('popstate'));

        expect(await heading()).toBe('Timeline (1 new)');
        expect(marked()).toStrictEqual([['Post b2.', 'New']]);
        expect(postReads(api)).toBe(1);
        expect(storedSeen(state).seen.map(([did]) => did).sort()).toStrictEqual(['did:cid:b1', 'did:cid:b2']);
        cleanup();

        render(<App api={api} />);
        expect(await heading()).toBe('Timeline');
        expect(marked()).toStrictEqual([]);
    });

    it('clears the markers when the user goes to the notifications page and back with the browser', async () => {
        storeSeen([['did:cid:b1', minute(1)]]);
        const { api, state } = setup([at('did:cid:b2', BOB, 2), at('did:cid:b1', BOB, 1)]);
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await heading()).toBe('Timeline (1 new)');
        await user.click(await screen.findByRole('link', { name: /^Notifications/ }));
        await screen.findByRole('heading', { name: 'Notifications' });
        state.timeline = [at('did:cid:c3', CAROL, 3), ...state.timeline];

        window.history.pushState(null, '', '/');
        fireEvent(window, new PopStateEvent('popstate'));

        expect(await heading()).toBe('Timeline');
        expect(marked()).toStrictEqual([]);
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(marked()).toStrictEqual([['Post c3.', 'New']]));
        expect(await heading()).toBe('Timeline (1 new)');
    });

    it('marks the timeline correctly when the pages open at a post and the user goes back', async () => {
        storeSeen([['did:cid:b1', minute(1)]]);
        window.history.replaceState(null, '', '/p/did:cid:b1');
        const { api, state } = setup([at('did:cid:b2', BOB, 2), at('did:cid:b1', BOB, 1)]);
        state.known['did:cid:b1'] = state.timeline[1];
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Back' }));
        expect(await heading()).toBe('Timeline (1 new)');
        expect(marked()).toStrictEqual([['Post b2.', 'New']]);
    });

    it('keeps the notifications count and the timeline count apart', async () => {
        storeSeen([['did:cid:b1', minute(1)]]);
        const { api, state } = setup([at('did:cid:b2', BOB, 2), at('did:cid:b1', BOB, 1)]);
        state.activity = [post('did:cid:reply', CAROL, 'A reply.', { memeplex: { kind: 'reply', author: CAROL, target: 'did:cid:a1', text: 'A reply.' } })];
        render(<App api={api} />);

        expect(await heading()).toBe('Timeline (1 new)');
        await waitFor(async () => expect((await screen.findByRole('link', { name: /^Notifications/ })).textContent).toBe('Notifications (1)'));
        expect(storedSeen(state).seen.map(([did]) => did)).not.toContain('did:cid:reply');
        expect(localStorage.getItem(`memepool.seen.${ALICE}`)).toBeNull();
    });

    describe('on its tabs', () => {
        const articleAt = (did: string, author: string, n: number): Publication => {
            const made = at(did, author, n, '');

            return { ...made, memeplex: { kind: 'post', author, title: `Article ${did.slice(8)}`, text: 'Its body.' } };
        };
        const paperAt = (did: string, author: string, n: number): Publication => {
            const made = at(did, author, n, '');

            return { ...made, memeplex: { kind: 'paper', author, title: `Paper ${did.slice(8)}`, summary: 'About it.', authors: [author], content: { cid: 'bafypaper', type: 'text/markdown', bytes: 3 } } };
        };
        // The names of the timeline's tabs, with their counts.
        const tabs = () => within(screen.getByRole('tablist', { name: 'What of the timeline is listed' })).getAllByRole('tab').map(each => each.textContent);
        // What the list shows, in order: a boost as such, and anything else by its title or text.
        const listed = () => [...document.querySelectorAll('#timeline-list > article')].map(each => (each.classList.contains('boost')
            ? 'boost'
            : each.querySelector('h3')?.textContent ?? each.querySelector('.markdown')?.textContent?.trim()));
        // What each read of the timeline asked for: its kinds, and whether a post has a title.
        const asked = (api: Api) => vi.mocked(api.timeline).mock.calls.map(([, , kinds, titled]) => [kinds, titled] as const);

        it('reads each tab with its kinds, lists a titled post on Articles and not on Posts, and a boost of an article on Posts', async () => {
            const article = articleAt('did:cid:b2', BOB, 2);
            const boost = { ...at('did:cid:b3', BOB, 3, ''), memeplex: { kind: 'post', author: BOB, target: 'did:cid:b2', targetVersion: article.versions[0].opid } };
            const { api, state } = setup([boost, article, at('did:cid:b1', BOB, 1), paperAt('did:cid:c4', CAROL, 4)]);
            state.revisions[`did:cid:b2 ${article.versions[0].opid}`] = article;
            render(<App api={api} />);
            const user = userEvent.setup();

            await waitFor(() => expect(listed()).toStrictEqual(['boost', 'Post b1.']));
            expect(asked(api)).toStrictEqual(expect.arrayContaining([[['post'], false], [['post'], true], [['paper'], undefined]]));
            expect(tabs()).toStrictEqual(['Posts', 'Articles', 'Papers']);
            expect(window.location.pathname).toBe('/');

            await user.click(screen.getByRole('tab', { name: 'Articles' }));
            await waitFor(() => expect(listed()).toStrictEqual(['Article b2']));
            expect(window.location.pathname).toBe('/articles');

            await user.click(screen.getByRole('tab', { name: 'Papers' }));
            await waitFor(() => expect(listed()).toStrictEqual(['Paper c4']));
            expect(window.location.pathname).toBe('/papers');
            expect(screen.getByRole('tab', { name: 'Papers' }).getAttribute('aria-selected')).toBe('true');

            await user.click(screen.getByRole('tab', { name: 'Posts' }));
            await waitFor(() => expect(listed()).toStrictEqual(['boost', 'Post b1.']));
            expect(window.location.pathname).toBe('/');
        });

        it('opens at the tab its address names, and goes back to Posts from the site\'s title', async () => {
            window.history.replaceState(null, '', '/papers');
            const { api } = setup([articleAt('did:cid:b2', BOB, 2), at('did:cid:b1', BOB, 1), paperAt('did:cid:c4', CAROL, 4)]);
            render(<App api={api} />);
            const user = userEvent.setup();

            await waitFor(() => expect(listed()).toStrictEqual(['Paper c4']));
            expect(screen.getByRole('tab', { name: 'Papers' }).getAttribute('aria-selected')).toBe('true');

            await user.click(screen.getByRole('link', { name: 'Memepool' }));
            await waitFor(() => expect(listed()).toStrictEqual(['Post b1.']));
            expect(window.location.pathname).toBe('/');
        });

        it('counts what is new on the other tabs from the one seen state, and clears a tab\'s count once it is read', async () => {
            storeSeen([['did:cid:b1', minute(1)], ['did:cid:b2', minute(2)]]);
            const { api, state } = setup([articleAt('did:cid:c5', CAROL, 5), paperAt('did:cid:b4', BOB, 4), articleAt('did:cid:b3', BOB, 3), articleAt('did:cid:b2', BOB, 2), at('did:cid:b1', BOB, 1)]);
            render(<App api={api} />);
            const user = userEvent.setup();

            expect(await heading()).toBe('Timeline');
            await waitFor(() => expect(tabs()).toStrictEqual(['Posts', 'Articles (2)', 'Papers (1)']));
            // Reading the other tabs for their counts marks nothing seen.
            expect(storedSeen(state).seen.map(([did]) => did).sort()).toStrictEqual(['did:cid:b1', 'did:cid:b2']);

            await user.click(screen.getByRole('tab', { name: /^Articles/ }));
            expect(await heading()).toBe('Timeline (2 new)');
            expect([...document.querySelectorAll('article.post.unread h3')].map(each => each.textContent)).toStrictEqual(['Article c5', 'Article b3']);
            expect(tabs()).toStrictEqual(['Posts', 'Articles', 'Papers (1)']);

            await user.click(screen.getByRole('tab', { name: 'Posts' }));
            expect(await heading()).toBe('Timeline');
            await waitFor(() => expect(asked(api).filter(([kinds, titled]) => kinds?.[0] === 'post' && titled === true)).toHaveLength(3));
            await waitFor(() => expect(tabs()).toStrictEqual(['Posts', 'Articles', 'Papers (1)']));
            expect(storedSeen(state).seen.map(([did]) => did).sort()).toStrictEqual(['did:cid:b1', 'did:cid:b2', 'did:cid:b3', 'did:cid:c5']);

            // A new article is counted when the timeline is read again.
            state.timeline = [articleAt('did:cid:c6', CAROL, 6), ...state.timeline];
            await user.click(screen.getByRole('button', { name: 'Refresh' }));
            await waitFor(() => expect(tabs()).toStrictEqual(['Posts', 'Articles (1)', 'Papers (1)']));
        });

        it('marks nothing new on any tab on the first visit', async () => {
            const { api, state } = setup([articleAt('did:cid:b3', BOB, 3), paperAt('did:cid:c2', CAROL, 2), at('did:cid:b1', BOB, 1)]);
            render(<App api={api} />);
            const user = userEvent.setup();

            expect(await heading()).toBe('Timeline');
            await waitFor(() => expect(storedSeen(state).seen.map(([did]) => did).sort()).toStrictEqual(['did:cid:b1', 'did:cid:b3', 'did:cid:c2']));
            expect(tabs()).toStrictEqual(['Posts', 'Articles', 'Papers']);

            await user.click(screen.getByRole('tab', { name: 'Articles' }));
            expect(await heading()).toBe('Timeline');
            expect(document.querySelectorAll('article.post.unread')).toHaveLength(0);
            await user.click(screen.getByRole('tab', { name: 'Papers' }));
            expect(await heading()).toBe('Timeline');
            expect(document.querySelectorAll('article.post.unread')).toHaveLength(0);
        });

        it('shows the user\'s waiting article at the top of Articles and not on Posts, and a waiting post on Posts', async () => {
            localStorage.setItem(`memepool.waiting.${ALICE}`, JSON.stringify([
                { did: 'did:cid:w1', title: 'A waiting article' },
                { did: 'did:cid:w2', text: 'A waiting post.' },
            ]));
            const { api } = setup([articleAt('did:cid:b2', BOB, 2), at('did:cid:b1', BOB, 1)]);
            render(<App api={api} />);
            const user = userEvent.setup();

            await waitFor(() => expect(listed()).toStrictEqual(['A waiting post.', 'Post b1.']));
            expect(screen.queryByText('A waiting article')).toBeNull();

            await user.click(screen.getByRole('tab', { name: 'Articles' }));
            await waitFor(() => expect(listed()).toStrictEqual(['A waiting article', 'Article b2']));
            expect(screen.queryByText('A waiting post.')).toBeNull();
        });

        it('shows an article the user publishes on Articles, as waiting', async () => {
            const { api } = setup([at('did:cid:b1', BOB, 1)]);
            render(<App api={api} />);
            const user = userEvent.setup();

            await waitFor(() => expect(listed()).toStrictEqual(['Post b1.']));
            await user.click(screen.getByRole('button', { name: 'Write an article' }));
            await user.type(screen.getByLabelText('Title'), 'On DIDs');
            await user.type(screen.getByLabelText('Article'), 'Every post is one.');
            await user.click(screen.getByRole('button', { name: 'Publish article' }));

            await waitFor(() => expect(listed()).toStrictEqual(['On DIDs']));
            expect(window.location.pathname).toBe('/articles');
            expect(screen.getByRole('tab', { name: 'Articles' }).getAttribute('aria-selected')).toBe('true');
        });

        // Publishes a post whose submission waits until the returned function is called.
        const publishingSlowly = async (api: Api, user: ReturnType<typeof userEvent.setup>) => {
            let done!: (did: string) => void;
            vi.mocked(api.publish).mockReturnValue(new Promise(answer => { done = answer; }));
            await user.type(await screen.findByLabelText('Post'), 'A waiting post.');
            await user.click(screen.getByRole('button', { name: 'Publish' }));

            return () => act(async () => { done('did:cid:new1'); });
        };

        it('shows a post on Posts when the user went to another tab while it was submitted', async () => {
            const { api } = setup([articleAt('did:cid:b2', BOB, 2), at('did:cid:b1', BOB, 1)]);
            render(<App api={api} />);
            const user = userEvent.setup();

            await waitFor(() => expect(listed()).toStrictEqual(['Post b1.']));
            const finish = await publishingSlowly(api, user);
            await user.click(screen.getByRole('tab', { name: 'Articles' }));
            await waitFor(() => expect(listed()).toStrictEqual(['Article b2']));
            await finish();

            await waitFor(() => expect(listed()).toStrictEqual(['A waiting post.', 'Post b1.']));
            expect(window.location.pathname).toBe('/');
        });

        it('reads Posts when the user went there while a post was submitted from another tab', async () => {
            window.history.replaceState(null, '', '/articles');
            const { api } = setup([articleAt('did:cid:b2', BOB, 2), at('did:cid:b1', BOB, 1)]);
            render(<App api={api} />);
            const user = userEvent.setup();

            await waitFor(() => expect(listed()).toStrictEqual(['Article b2']));
            const finish = await publishingSlowly(api, user);
            await user.click(screen.getByRole('tab', { name: 'Posts' }));
            await waitFor(() => expect(listed()).toStrictEqual(['Post b1.']));
            await finish();

            await waitFor(() => expect(listed()).toStrictEqual(['A waiting post.', 'Post b1.']));
            expect(screen.queryByText('Loading…')).toBeNull();
        });

        it('keeps the other tabs\' counts when an older page is read before their first pages arrive', async () => {
            storeSeen([['did:cid:elsewhere', minute(0)]]);
            const { api } = setup([articleAt('did:cid:c99', CAROL, 99), ...Array.from({ length: 52 }, (_, index) => at(`did:cid:b${index}`, BOB, 90 - index))]);
            const reading = vi.mocked(api.timeline).getMockImplementation()!;
            let release!: () => void;
            const held = new Promise<void>(resolve => { release = resolve; });
            vi.mocked(api.timeline).mockImplementation(async (...args) => {
                if (args[3] === true) {
                    await held;
                }

                return reading(...args);
            });
            render(<App api={api} />);
            const user = userEvent.setup();

            expect(await heading()).toBe('Timeline (50+ new)');
            await user.click(screen.getByRole('button', { name: 'Older' }));
            await waitFor(() => expect(vi.mocked(api.timeline).mock.calls.some(([, offset]) => offset === PAGE)).toBe(true));
            await act(async () => { release(); });

            await waitFor(() => expect(tabs()).toStrictEqual(['Posts', 'Articles (1)', 'Papers']));
        });
    });
});

describe('feeds', () => {
    const CAROL = 'did:cid:bagaaieracarolcarolcarolcarolcarolcarolcarolcarolcarolcaro';
    const DAVE = 'did:cid:bagaaieradavedavedavedavedavedavedavedavedavedavedavedave';
    const HOME = 'did:cid:bagaaierahomehome';
    const WORK = 'did:cid:bagaaieraworkwork';
    // A fixed time, n minutes past noon.
    const minute = (n: number) => new Date(Date.UTC(2026, 10, 21, 12, n)).toISOString();
    const at = postAt;
    const posts = () => [at('did:cid:b1', BOB, 3, 'From Bob.'), at('did:cid:c1', CAROL, 2, 'From Carol.'), at('did:cid:a1', ALICE, 1, 'From Alice.')];
    // Services whose user already has these feeds at the service.
    const keeping = (feeds: [string, FeedDocument][], current = feeds[0][0]) => {
        const made = services({ me: granted, timeline: posts() });

        made.state.feeds = feeds.map(([did, feed]) => ({ did, feed, version: 'v0' }));
        made.state.current = current;

        return made;
    };
    const switcher = () => screen.findByRole('combobox', { name: 'Feed' }) as Promise<HTMLSelectElement>;
    const go = (path: string) => {
        window.history.pushState(null, '', path);
        fireEvent(window, new PopStateEvent('popstate'));
    };
    const section = (heading: string) => screen.getByRole('heading', { name: heading }).closest('section') as HTMLElement;

    afterEach(() => {
        document.head.querySelectorAll('meta[name="memepool:labellers"]').forEach(tag => tag.remove());
    });

    it('makes the first feed, Home, from what the browser kept, once, and leaves those keys as they are', async () => {
        siteNames(`${CAROL},${DAVE}`);
        const kept = {
            'memepool.follows': JSON.stringify([BOB, ALICE, 'not a DID', BOB]),
            [`memepool.labellers.${ALICE}`]: JSON.stringify({ added: [BOB], removed: [DAVE] }),
            [`memepool.seen.${ALICE}`]: JSON.stringify({ seen: [['did:cid:n1', minute(1)], ['not a DID', minute(1)]], cutoff: minute(0) }),
            [`memepool.seen-timeline.${ALICE}`]: JSON.stringify({ seen: [['did:cid:t1', minute(1)]] }),
        };

        for (const [key, value] of Object.entries(kept)) {
            localStorage.setItem(key, value);
        }

        const { api, state } = services({ me: granted, timeline: posts() });
        render(<App api={api} />);

        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(screen.queryByText('From Carol.')).toBeNull();
        expect(state.feeds).toStrictEqual([{ did: 'did:cid:bagaaierafeed1', feed: homeOf([BOB], { labellers: [CAROL, BOB] }), version: 'v1' }]);
        expect(api.addSeen).toHaveBeenCalledWith({
            notifications: { seen: [['did:cid:n1', minute(1)]], cutoff: minute(0) },
            timeline: { seen: [['did:cid:t1', minute(1)]] },
        });
        expect((await switcher()).value).toBe('did:cid:bagaaierafeed1');
        cleanup();

        // The next time, the feed is there, and nothing is made from the browser again.
        localStorage.setItem('memepool.follows', JSON.stringify([CAROL]));
        render(<App api={api} />);
        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(screen.queryByText('From Carol.')).toBeNull();
        expect(api.createFeed).toHaveBeenCalledTimes(1);
        expect(vi.mocked(api.addSeen).mock.calls.filter(([added]) => added.notifications?.seen.some(([did]) => did === 'did:cid:n1'))).toHaveLength(1);
        for (const [key, value] of Object.entries(kept).filter(([key]) => key !== 'memepool.follows')) {
            expect([key, localStorage.getItem(key)]).toStrictEqual([key, value]);
        }
    });

    it('makes a Home feed with nothing in it for a user whose browser kept nothing', async () => {
        const { api, state } = services({ me: granted, timeline: posts() });
        render(<App api={api} />);

        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(state.feeds).toStrictEqual([{ did: 'did:cid:bagaaierafeed1', feed: homeOf(), version: 'v1' }]);
        expect(api.addSeen).not.toHaveBeenCalled();
    });

    it('creates nothing for a user whose feeds are already at the service, and reads through the current one', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = keeping([[HOME, homeOf([BOB])], [WORK, homeOf([CAROL], { title: 'Work' })]], WORK);
        render(<App api={api} />);

        expect(await screen.findByText('From Carol.')).toBeTruthy();
        expect(screen.queryByText('From Bob.')).toBeNull();
        expect(api.createFeed).not.toHaveBeenCalled();
        expect(api.addSeen).not.toHaveBeenCalled();
        expect((await switcher()).value).toBe(WORK);
        expect([...(await switcher()).options].map(each => each.textContent)).toStrictEqual(['Home', 'Work']);
        // Only the current feed's document is read; the switcher lists the others by title.
        expect(vi.mocked(api.feed).mock.calls).toStrictEqual([[WORK]]);
        // Every read goes through the feed, and none asks the indexer with lists of its own.
        expect(state.feedReads.length).toBeGreaterThan(0);
        expect(new Set(state.feedReads)).toStrictEqual(new Set([WORK]));
        expect(api.labelledBy).not.toHaveBeenCalled();
    });

    it('reads everything a signed-in user opens through their feed', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB])]]);
        state.known['did:cid:b1'] = state.timeline[0];
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByText('From Bob.'));
        await screen.findByRole('button', { name: 'Back' });
        await waitFor(() => expect(api.thread).toHaveBeenCalledWith('did:cid:b1'));
        await waitFor(() => expect(api.responses).toHaveBeenCalledWith('did:cid:b1'));
        await user.click(await screen.findByRole('link', { name: /^Notifications/ }));
        await screen.findByRole('heading', { name: 'Notifications' });

        // The mock counts a read through the feed before it asks the indexer, and every read was one.
        const direct = vi.mocked(api.timeline).mock.calls.length + vi.mocked(api.activity).mock.calls.length
            + vi.mocked(api.thread).mock.calls.length + vi.mocked(api.responses).mock.calls.length
            + vi.mocked(api.publication).mock.calls.length + vi.mocked(api.revision).mock.calls.length + vi.mocked(api.relations).mock.calls.length;
        expect(state.feedReads).toHaveLength(direct);
        expect(new Set(state.feedReads)).toStrictEqual(new Set([HOME]));
    });

    it('keeps one Home feed when another browser of the user made one at the same moment', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: posts() });
        // The other browser's feed is made first.
        vi.mocked(api.createFeed).mockImplementationOnce(async feed => {
            state.feeds.push({ did: HOME, feed: homeOf([CAROL]), version: 'v0' }, { did: 'did:cid:bagaaieramine', feed, version: 'v1' });
            state.current = HOME;

            return { did: 'did:cid:bagaaieramine', version: 'v1' };
        });
        render(<App api={api} />);

        expect(await screen.findByText('From Carol.')).toBeTruthy();
        expect(screen.queryByText('From Bob.')).toBeNull();
        expect(api.deleteFeed).toHaveBeenCalledWith('did:cid:bagaaieramine');
        expect(state.feeds.map(each => each.did)).toStrictEqual([HOME]);
        expect([...(await switcher()).options].map(each => each.value)).toStrictEqual([HOME]);
    });

    it('reads as a visitor from the indexer, with no feed', async () => {
        const { api } = services({ timeline: posts() });
        window.history.replaceState(null, '', `/a/${BOB}`);
        render(<App api={api} />);

        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(api.feeds).not.toHaveBeenCalled();
        expect(api.through).not.toHaveBeenCalled();
        expect(screen.queryByRole('combobox', { name: 'Feed' })).toBeNull();
    });

    it('says when the feeds could not be read, and shows the user their own posts', async () => {
        const { api } = services({ me: granted, timeline: posts() });
        vi.mocked(api.feeds).mockRejectedValue(new ApiError(502, 'the node did not answer'));
        render(<App api={api} />);

        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(screen.queryByText('From Bob.')).toBeNull();
        expect(screen.getByRole('alert').textContent).toBe('Your feeds could not be read, so your timeline shows only your own posts: the node did not answer');
        expect(api.createFeed).not.toHaveBeenCalled();
    });

    it('shows a follow at once, and the feed as the service has it when the write fails', async () => {
        const { api, state } = keeping([[HOME, homeOf()]]);
        let fail!: (error: Error) => void;
        vi.mocked(api.saveFeed).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
        window.history.replaceState(null, '', `/a/${BOB}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByRole('heading', { name: /^Posts/ });
        await user.click(await screen.findByRole('button', { name: 'Follow' }));
        expect(screen.getByRole('button', { name: 'Unfollow' })).toBeTruthy();
        expect(api.saveFeed).toHaveBeenCalledWith(HOME, homeOf([BOB]), 'v0');

        fail(new ApiError(502, 'the node did not answer'));
        expect((await screen.findByRole('alert')).textContent).toBe('Your change to your feeds was not saved: the node did not answer');
        expect(await screen.findByRole('button', { name: 'Follow' })).toBeTruthy();
        expect(state.feeds[0].feed!.follows).toStrictEqual([]);

        // The next change that is saved clears the message.
        await user.click(screen.getByRole('button', { name: 'Follow' }));
        await waitFor(() => expect(state.feeds[0].feed!.follows).toStrictEqual([BOB]));
        await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    });

    it('keeps the message when a change queued before the failure is saved', async () => {
        const { api, state } = keeping([[HOME, homeOf()]]);
        let fail!: (error: Error) => void;
        vi.mocked(api.saveFeed).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
        window.history.replaceState(null, '', `/a/${BOB}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByRole('heading', { name: /^Posts/ });
        await user.click(await screen.findByRole('button', { name: 'Follow' }));
        await user.click(screen.getByRole('button', { name: 'Use their labels' }));

        fail(new ApiError(502, 'the node did not answer'));
        await waitFor(() => expect(state.feeds[0].feed!.labellers).toContain(BOB));
        expect(state.feeds[0].feed!.follows).toStrictEqual([]);
        expect(await screen.findByRole('button', { name: 'Stop using their labels' })).toBeTruthy();
        expect(screen.getByRole('alert').textContent).toBe('Your change to your feeds was not saved: the node did not answer');
    });

    it('writes the changes to a feed in the order they were made', async () => {
        const { api, state } = keeping([[HOME, homeOf()]]);
        let first!: () => void;
        vi.mocked(api.saveFeed).mockImplementationOnce(async (did, feed) => {
            await new Promise<void>(resolve => { first = resolve; });
            state.feeds = [{ did, feed, version: 'v1' }];

            return 'v1';
        });
        window.history.replaceState(null, '', `/a/${BOB}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByRole('heading', { name: /^Posts/ });
        await user.click(await screen.findByRole('button', { name: 'Follow' }));
        await user.click(screen.getByRole('button', { name: 'Use their labels' }));
        // The second waits for the first.
        expect(api.saveFeed).toHaveBeenCalledTimes(1);
        first();
        await waitFor(() => expect(api.saveFeed).toHaveBeenCalledTimes(2));
        // Each write is made from the version the one before it left.
        expect(vi.mocked(api.saveFeed).mock.calls.map(([, , version]) => version)).toStrictEqual(['v0', 'v1']);
        expect(state.feeds[0].feed).toStrictEqual(homeOf([BOB], { labellers: [BOB] }));
    });

    it('makes a change again to a feed another browser changed, and keeps both changes', async () => {
        const { api, state } = keeping([[HOME, homeOf()]]);
        window.history.replaceState(null, '', `/a/${BOB}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByRole('heading', { name: /^Posts/ });
        // Another browser follows Carol after this page read the feed.
        state.feeds = [{ did: HOME, feed: homeOf([CAROL]), version: 'v9' }];
        await user.click(await screen.findByRole('button', { name: 'Follow' }));

        await waitFor(() => expect(state.feeds[0]).toStrictEqual({ did: HOME, feed: homeOf([CAROL, BOB]), version: 'v1' }));
        expect(vi.mocked(api.saveFeed).mock.calls).toStrictEqual([[HOME, homeOf([BOB]), 'v0'], [HOME, homeOf([CAROL, BOB]), 'v9']]);
        expect(screen.queryByRole('alert')).toBeNull();
        // The page shows both, and the next change is made from the new version.
        expect(screen.getByRole('button', { name: 'Unfollow' })).toBeTruthy();
        await user.click(screen.getByRole('button', { name: 'Unfollow' }));
        await waitFor(() => expect(state.feeds[0]).toStrictEqual({ did: HOME, feed: homeOf([CAROL]), version: 'v2' }));
        go(`/feeds/${HOME}`);
        expect(await screen.findByRole('heading', { name: 'Home' })).toBeTruthy();
        expect(section('Following').querySelectorAll('.identity')).toHaveLength(1);
    });

    it('shows the feed as the service has it, and says the change was not saved, when it is refused twice', async () => {
        const { api, state } = keeping([[HOME, homeOf()]]);
        window.history.replaceState(null, '', `/a/${BOB}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByRole('heading', { name: /^Posts/ });
        // Another browser changes the feed before each write of this page's.
        vi.mocked(api.saveFeed).mockImplementation(async () => {
            state.writes += 1;
            state.feeds = [{ did: HOME, feed: homeOf([CAROL], { title: `Theirs ${state.writes}` }), version: `v${state.writes}` }];

            throw new FeedConflict(state.feeds[0].feed!, state.feeds[0].version!);
        });
        await user.click(await screen.findByRole('button', { name: 'Follow' }));

        expect((await screen.findByRole('alert')).textContent).toBe('Your change to your feeds was not saved: the feed was changed elsewhere');
        expect(api.saveFeed).toHaveBeenCalledTimes(2);
        expect(await screen.findByRole('button', { name: 'Follow' })).toBeTruthy();
        expect([...(await switcher()).options].map(each => each.textContent)).toStrictEqual(['Theirs 2']);
    });

    it('switches feeds from the header, reads the timeline through the one chosen, and remembers it', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB])], [WORK, homeOf([CAROL], { title: 'Work' })]]);
        window.history.replaceState(null, '', `/a/${DAVE}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByRole('heading', { name: /^Posts/ });
        expect(vi.mocked(api.feed).mock.calls).toStrictEqual([[HOME]]);
        await user.selectOptions(await switcher(), WORK);

        // The timeline is shown, through the feed chosen.
        expect(await screen.findByText('From Carol.')).toBeTruthy();
        expect(screen.queryByText('From Bob.')).toBeNull();
        expect(window.location.pathname).toBe('/');
        expect(api.chooseFeed).toHaveBeenCalledWith(WORK);
        expect(state.current).toBe(WORK);
        // The feed chosen is now current, so its document is read.
        expect(vi.mocked(api.feed).mock.calls).toStrictEqual([[HOME], [WORK]]);
        cleanup();

        render(<App api={api} />);
        expect(await screen.findByText('From Carol.')).toBeTruthy();
        expect((await switcher()).value).toBe(WORK);
    });

    it('renames, copies, makes and deletes feeds on a feed\'s page, and offers no way to delete the last', async () => {
        siteNames(CAROL);
        const { api, state } = keeping([[HOME, homeOf([BOB])]]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('From Bob.');
        await user.click(screen.getByRole('link', { name: 'Edit feed' }));
        expect(await screen.findByRole('heading', { name: 'Home' })).toBeTruthy();
        expect(window.location.pathname).toBe(`/feeds/${HOME}`);
        expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();

        await user.clear(screen.getByLabelText('Name'));
        await user.type(screen.getByLabelText('Name'), ' Everyone ');
        await user.click(screen.getByRole('button', { name: 'Rename' }));
        expect(screen.getByRole('heading', { name: 'Everyone' })).toBeTruthy();
        expect([...(await switcher()).options].map(each => each.textContent)).toStrictEqual(['Everyone']);
        await waitFor(() => expect(state.feeds[0].feed!.title).toBe('Everyone'));

        // A copy has the same lists, and is shown and made current.
        await user.click(screen.getByRole('button', { name: 'Copy' }));
        expect(await screen.findByRole('heading', { name: 'Everyone (copy)' })).toBeTruthy();
        const copy = state.feeds[1];
        expect(copy.feed).toStrictEqual(homeOf([BOB], { title: 'Everyone (copy)' }));
        expect(window.location.pathname).toBe(`/feeds/${copy.did}`);
        await waitFor(() => expect(state.current).toBe(copy.did));

        // A new feed has nothing in it but the site's labellers and the default hiding labels.
        await user.click(screen.getByRole('button', { name: 'New feed' }));
        expect(await screen.findByRole('heading', { name: 'New feed' })).toBeTruthy();
        expect(state.feeds[2].feed).toStrictEqual(homeOf([], { title: 'New feed', labellers: [CAROL] }));

        // Deleting asks first, and goes back to the timeline.
        await user.click(screen.getByRole('button', { name: 'Delete' }));
        await user.click(within(screen.getByRole('group', { name: 'Delete this feed' })).getByRole('button', { name: 'Delete feed' }));
        expect(await screen.findByRole('heading', { name: /^Timeline/ })).toBeTruthy();
        await waitFor(() => expect(state.feeds.map(each => each.did)).toStrictEqual([HOME, copy.did]));
        expect([...(await switcher()).options].map(each => each.textContent)).toStrictEqual(['Everyone', 'Everyone (copy)']);

        go(`/feeds/${copy.did}`);
        await screen.findByRole('heading', { name: 'Everyone (copy)' });
        await user.click(screen.getByRole('button', { name: 'Delete' }));
        await user.click(screen.getByRole('button', { name: 'Delete feed' }));
        await waitFor(() => expect(state.feeds.map(each => each.did)).toStrictEqual([HOME]));
        expect(state.current).toBe(HOME);

        go(`/feeds/${HOME}`);
        await screen.findByRole('heading', { name: 'Everyone' });
        expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    });

    it('reads another feed\'s document only when its page is opened, and says when it cannot be read', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB])], [WORK, homeOf([CAROL], { title: 'Work' })], ['did:cid:bagaaierabroken', null as unknown as FeedDocument]]);
        render(<App api={api} />);

        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(vi.mocked(api.feed).mock.calls).toStrictEqual([[HOME]]);
        expect([...(await switcher()).options].map(each => each.textContent)).toStrictEqual(['Home', 'Work', 'Untitled feed']);

        go(`/feeds/${WORK}`);
        expect(await screen.findByRole('heading', { name: 'Work' })).toBeTruthy();
        await waitFor(() => expect(within(section('Following')).getAllByRole('button', { name: 'Remove' })).toHaveLength(1));
        expect(vi.mocked(api.feed).mock.calls).toStrictEqual([[HOME], [WORK]]);
        expect(state.current).toBe(HOME);

        go('/feeds/did:cid:bagaaierabroken');
        expect(await screen.findByText('This feed could not be read.')).toBeTruthy();
    });

    it('lists what is in a feed on its page, and removes an entry there', async () => {
        siteNames(CAROL);
        const { api, state } = keeping([[HOME, homeOf([BOB, CAROL], { labellers: [CAROL, DAVE] })]]);
        window.history.replaceState(null, '', `/feeds/${HOME}`);
        render(<App api={api} />);
        const user = userEvent.setup();
        const rows = (heading: string) => [...section(heading).querySelectorAll('p')].filter(row => row.querySelector('.identity'));

        await screen.findByRole('heading', { name: 'Home' });
        expect(rows('Following')).toHaveLength(2);
        expect(rows('Labellers').map(row => row.textContent?.includes('From this site'))).toStrictEqual([true, false]);
        expect([...section('Labels that hide a post').querySelectorAll('.tag')].map(each => each.textContent)).toStrictEqual(['spam', 'nsfw']);

        await user.click(within(rows('Following')[0]).getByRole('button', { name: 'Remove' }));
        expect(rows('Following')).toHaveLength(1);
        await user.click(within(rows('Labellers')[1]).getByRole('button', { name: 'Remove' }));
        await user.click(screen.getByRole('button', { name: 'Remove nsfw' }));
        await waitFor(() => expect(state.feeds[0].feed).toStrictEqual(homeOf([CAROL], { labellers: [CAROL], hideLabels: ['spam'] })));

        // A feed that is not the user's has no page here.
        go('/feeds/did:cid:bagaaieranotmine');
        expect(await screen.findByText('You have no feed at this address.')).toBeTruthy();
    });

    it('lists a feed\'s blocked authors on its page, each removable, and shows no Includes for a feed that includes nothing', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB], { hides: [CAROL, DAVE] })]]);
        window.history.replaceState(null, '', `/feeds/${HOME}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByRole('heading', { name: 'Home' });
        expect(section('Blocked').querySelectorAll('.identity')).toHaveLength(2);
        expect(screen.queryByRole('heading', { name: 'Includes' })).toBeNull();

        await user.click(within(section('Blocked')).getAllByRole('button', { name: 'Remove' })[0]);
        await waitFor(() => expect(state.feeds[0].feed).toStrictEqual(homeOf([BOB], { hides: [DAVE] })));
    });

    it('lists what the feeds a feed includes add, with the feed each comes from, and the included feeds', async () => {
        const GONE = 'did:cid:bagaaieragonegonegonegonegone';
        const { api, state } = keeping([
            [HOME, homeOf([BOB], { hides: [CAROL], labellers: [DAVE], includes: [WORK, GONE] })],
            [WORK, homeOf([CAROL, DAVE], { title: 'Work', hides: [DAVE, BOB], labellers: [BOB], hideLabels: ['spam', 'gore'] })],
        ]);
        window.history.replaceState(null, '', `/feeds/${HOME}`);
        render(<App api={api} />);
        const user = userEvent.setup();
        // Each row: whether it can be removed, and the feed it comes from, if any.
        const rows = (heading: string) => [...section(heading).querySelectorAll('p')].filter(row => row.querySelector('.identity'))
            .map(row => [row.querySelector('button:not(.identity)')?.textContent ?? null, row.querySelector('a.own')?.textContent ?? null]);

        await screen.findByRole('heading', { name: 'Home' });
        await waitFor(() => expect(rows('Following')).toStrictEqual([['Remove', null], [null, 'Work'], [null, 'Work']]));
        expect(rows('Blocked')).toStrictEqual([['Remove', null], [null, 'Work'], [null, 'Work']]);
        expect(rows('Labellers')).toStrictEqual([['Remove', null], [null, 'Work']]);
        // A label that an included feed hides is listed with that feed, and is not removed here.
        expect([...section('Labels that hide a post').querySelectorAll('.label')].map(each => each.textContent))
            .toStrictEqual(['spam×', 'nsfw×', 'gore from Work']);
        await waitFor(() => expect([...section('Includes').querySelectorAll('p')].filter(row => row.querySelector('button')).map(row => row.textContent))
            .toStrictEqual(['Work Remove', `Feed ${short(GONE)} Not applied: it is not a published feed this site can read. Remove`]));

        // Removing an unavailable feed, and the feed's own blocked author.
        await user.click(within(section('Includes')).getAllByRole('button', { name: 'Remove' })[1]);
        await user.click(within(section('Blocked')).getAllByRole('button', { name: 'Remove' })[0]);
        await waitFor(() => expect(state.feeds[0].feed).toStrictEqual(homeOf([BOB], { labellers: [DAVE], includes: [WORK] })));
        expect(rows('Blocked')).toStrictEqual([[null, 'Work'], [null, 'Work']]);

        // An included feed's page is a link away.
        await user.click(within(section('Includes')).getByRole('link', { name: 'Work' }));
        expect(await screen.findByRole('heading', { name: 'Work' })).toBeTruthy();
        expect(window.location.pathname).toBe(`/feeds/${WORK}`);
    });

    it('collapses a post for the labels the feed hides, and changes what collapses when the user changes them', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB], { labellers: [CAROL] })]]);
        state.labels['did:cid:b1'] = [{ tag: 'misleading', author: CAROL }];
        render(<App api={api} />);
        const user = userEvent.setup();
        const collapsed = () => document.querySelector('p.collapsed');

        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(collapsed()).toBeNull();

        go(`/feeds/${HOME}`);
        await user.type(await screen.findByLabelText('Add a label'), 'Misleading');
        await user.click(screen.getByRole('button', { name: 'Add' }));
        await waitFor(() => expect(state.feeds[0].feed!.hideLabels).toStrictEqual(['spam', 'nsfw', 'misleading']));
        go('/');
        await waitFor(() => expect(collapsed()?.textContent).toMatch(/^Post labelled misleading by /));
        expect(screen.queryByText('From Bob.')).toBeNull();

        go(`/feeds/${HOME}`);
        await user.click(await screen.findByRole('button', { name: 'Remove misleading' }));
        await waitFor(() => expect(state.feeds[0].feed!.hideLabels).toStrictEqual(['spam', 'nsfw']));
        go('/');
        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(collapsed()).toBeNull();
    });

    it('reads seen state from the service, shows what is seen at once, and writes it in one batch', async () => {
        const timers = vi.spyOn(globalThis, 'setTimeout');
        const { api, state } = keeping([[HOME, homeOf([BOB, CAROL])]]);
        state.seen = { notifications: { seen: [['did:cid:r1', minute(1)]] }, timeline: { seen: [['did:cid:c1', minute(2)]] } };
        state.activity = [
            post('did:cid:r2', CAROL, 'Late.', { versions: [{ opid: 'bafyr2', type: 'create', outcome: 'attributed', position: { block: 1, time: minute(2) } }], memeplex: { kind: 'reply', author: CAROL, target: 'did:cid:a1', text: 'Late.' } }),
            post('did:cid:r1', CAROL, 'Early.', { versions: [{ opid: 'bafyr1', type: 'create', outcome: 'attributed', position: { block: 1, time: minute(1) } }], memeplex: { kind: 'reply', author: CAROL, target: 'did:cid:a1', text: 'Early.' } }),
        ];
        render(<App api={api} />);
        const user = userEvent.setup();
        const link = () => screen.findByRole('link', { name: /^Notifications/ });

        try {
            const heading = await screen.findByRole('heading', { name: /^Timeline/ });
            await waitFor(() => expect(heading.textContent).toMatch(/^Timeline \(1 new\)/));
            await waitFor(async () => expect((await link()).textContent).toBe('Notifications (1)'));

            // Seen at once, and nothing written yet.
            await user.click(await link());
            await waitFor(async () => expect((await link()).textContent).toBe('Notifications'));
            expect(api.addSeen).not.toHaveBeenCalled();

            // Both lists are written together, a short time after the last change.
            const write = timers.mock.calls.filter(([, ms]) => ms === SEEN_WRITE_MS).pop()![0] as () => Promise<void> | void;
            await act(async () => { await write(); });
            expect(api.addSeen).toHaveBeenCalledTimes(1);
            const [sent] = vi.mocked(api.addSeen).mock.calls[0];
            expect(sent.notifications!.seen).toStrictEqual([['did:cid:r2', minute(2)], ['did:cid:r1', minute(1)]]);
            expect(sent.timeline!.seen.map(([did]) => did)).toStrictEqual(['did:cid:b1', 'did:cid:c1', 'did:cid:a1']);
            expect(state.seen.notifications.seen.map(([did]) => did).sort()).toStrictEqual(['did:cid:r1', 'did:cid:r2']);

            // Nothing new, nothing written, even as the page is hidden.
            fireEvent(window, new Event('pagehide'));
            expect(api.addSeen).toHaveBeenCalledTimes(1);
        }
        finally {
            timers.mockRestore();
        }
    });

    it('writes seen state when the page is hidden, without waiting', async () => {
        let visibility: DocumentVisibilityState = 'visible';
        const visible = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
        const { api, state } = keeping([[HOME, homeOf([BOB])]]);

        try {
            render(<App api={api} />);
            expect(await screen.findByText('From Bob.')).toBeTruthy();
            expect(api.addSeen).not.toHaveBeenCalled();

            visibility = 'hidden';
            await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
            expect(api.addSeen).toHaveBeenCalledTimes(1);
            expect(vi.mocked(api.addSeen).mock.calls[0][1]).toBe(true);
            expect(state.seen.timeline.seen.map(([did]) => did)).toStrictEqual(['did:cid:b1', 'did:cid:a1']);
        }
        finally {
            visible.mockRestore();
        }
    });

    it('imports the browser\'s seen state again on the next load when posting it failed', async () => {
        localStorage.setItem(`memepool.seen.${ALICE}`, JSON.stringify({ seen: [['did:cid:n1', minute(1)]] }));
        const { api, state } = services({ me: granted, timeline: posts() });
        vi.mocked(api.addSeen).mockRejectedValueOnce(new ApiError(502, 'the node did not answer'));
        render(<App api={api} />);

        expect((await screen.findByRole('alert')).textContent).toMatch(/^Your feeds could not be read/);
        cleanup();

        render(<App api={api} />);
        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(state.seen.notifications.seen).toStrictEqual([['did:cid:n1', minute(1)]]);
        expect(state.feeds).toHaveLength(1);
    });

    it('sends what was seen before signing out', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB])]]);
        // Once signed out, the service refuses the user's writes.
        vi.mocked(api.addSeen).mockImplementation(async added => {
            if (!state.me) {
                throw new ApiError(401, 'not signed in');
            }
            state.seen = { notifications: state.seen.notifications, timeline: { seen: [...state.seen.timeline.seen, ...added.timeline?.seen ?? []] } };

            return state.seen;
        });
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(api.addSeen).not.toHaveBeenCalled();
        await signOutFrom(user);

        await screen.findByRole('button', { name: 'Sign in with your wallet' });
        expect(state.seen.timeline.seen.map(([did]) => did)).toStrictEqual(['did:cid:b1', 'did:cid:a1']);
    });

    it('takes up the feeds another browser changed when the tab becomes visible', async () => {
        const OTHER = 'did:cid:bagaaieraotherother';
        const { api, state } = keeping([[HOME, homeOf([BOB])], [WORK, homeOf([CAROL], { title: 'Work' })]]);
        window.history.replaceState(null, '', `/a/${CAROL}`);
        render(<App api={api} />);
        const visible = async () => act(async () => { document.dispatchEvent(new Event('visibilitychange')); });

        await screen.findByRole('heading', { name: /^Posts/ });
        expect(await screen.findByRole('button', { name: 'Follow' })).toBeTruthy();

        // Another browser follows Carol in Home and makes a feed.
        state.feeds = [{ did: HOME, feed: homeOf([BOB, CAROL]), version: 'v5' }, state.feeds[1], { did: OTHER, feed: homeOf([], { title: 'Other' }), version: 'v6' }];
        await visible();
        expect(await screen.findByRole('button', { name: 'Unfollow' })).toBeTruthy();
        expect([...(await switcher()).options].map(each => each.textContent)).toStrictEqual(['Home', 'Work', 'Other']);

        // Then it deletes Home, which was current here.
        state.feeds = state.feeds.slice(1);
        state.current = WORK;
        await visible();
        await waitFor(async () => expect((await switcher()).value).toBe(WORK));
        expect([...(await switcher()).options].map(each => each.textContent)).toStrictEqual(['Work', 'Other']);
        await waitFor(() => expect(state.feedReads[state.feedReads.length - 1]).toBe(WORK));
    });

    it('keeps an edit that is still being written when the feeds are read again', async () => {
        const { api, state } = keeping([[HOME, homeOf()]]);
        let finish!: () => void;
        vi.mocked(api.saveFeed).mockImplementationOnce(async (did, feed) => {
            await new Promise<void>(resolve => { finish = resolve; });
            state.feeds = [{ did, feed, version: 'v1' }];

            return 'v1';
        });
        window.history.replaceState(null, '', `/a/${BOB}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByRole('heading', { name: /^Posts/ });
        await user.click(await screen.findByRole('button', { name: 'Follow' }));
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        expect(screen.getByRole('button', { name: 'Unfollow' })).toBeTruthy();

        finish();
        await waitFor(() => expect(state.feeds[0].feed!.follows).toStrictEqual([BOB]));
        expect(screen.getByRole('button', { name: 'Unfollow' })).toBeTruthy();
    });

    it('writes an edit queued behind a write that failed', async () => {
        const { api, state } = keeping([[HOME, homeOf()]]);
        let fail!: (error: Error) => void;
        vi.mocked(api.saveFeed).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
        window.history.replaceState(null, '', `/a/${BOB}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByRole('heading', { name: /^Posts/ });
        await user.click(await screen.findByRole('button', { name: 'Follow' }));
        await user.click(screen.getByRole('button', { name: 'Use their labels' }));
        fail(new ApiError(502, 'the node did not answer'));

        await waitFor(() => expect(api.saveFeed).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(state.feeds[0].feed).toStrictEqual(homeOf([], { labellers: [BOB] })));
        expect(await screen.findByRole('button', { name: 'Follow' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Stop using their labels' })).toBeTruthy();
    });

    it('goes back from a feed\'s page to the publication it was opened from', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB])]]);
        state.known['did:cid:b1'] = state.timeline[0];
        window.history.replaceState(null, '', '/p/did:cid:b1');
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByRole('button', { name: 'Back' });
        await user.click(screen.getByRole('link', { name: 'Edit feed' }));
        await screen.findByRole('heading', { name: 'Home' });

        // The publication is read slowly when the user goes back.
        let read!: () => void;
        vi.mocked(api.publication).mockImplementationOnce(async did => {
            await new Promise<void>(resolve => { read = resolve; });

            return state.known[did];
        });
        window.history.back();
        await waitFor(() => expect(window.location.pathname).toBe('/p/did:cid:b1'));
        await waitFor(() => expect(read).toBeDefined());
        // The feed's page stays until the publication is read.
        expect(screen.getByRole('heading', { name: 'Home' })).toBeTruthy();
        read();

        expect(await screen.findByRole('button', { name: 'Back' })).toBeTruthy();
        expect(screen.getByText('From Bob.')).toBeTruthy();
        expect(window.location.pathname).toBe('/p/did:cid:b1');
    });

    it('keeps a feed chosen while the feeds are being read again', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB])], [WORK, homeOf([CAROL], { title: 'Work' })]]);
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByText('From Bob.')).toBeTruthy();
        // A refresh starts, and its answer, from before the choice, arrives after it.
        let answer!: () => void;
        vi.mocked(api.feeds).mockImplementationOnce(async () => {
            const listed = { feeds: state.feeds.map(each => ({ did: each.did, title: each.feed!.title, version: each.version! })), current: HOME };

            await new Promise<void>(resolve => { answer = resolve; });

            return listed;
        });
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        await waitFor(() => expect(answer).toBeDefined());
        await user.selectOptions(await switcher(), WORK);
        answer();

        await waitFor(() => expect(api.chooseFeed).toHaveBeenCalledWith(WORK));
        expect(await screen.findByText('From Carol.')).toBeTruthy();
        expect((await switcher()).value).toBe(WORK);
        expect(screen.queryByText('From Bob.')).toBeNull();
    });

    it('reads the timeline again when another browser changes the current feed', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB])]]);
        render(<App api={api} />);

        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(screen.queryByText('From Carol.')).toBeNull();
        state.feeds = [{ did: HOME, feed: homeOf([BOB, CAROL]), version: 'v5' }];
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });

        expect(await screen.findByText('From Carol.')).toBeTruthy();
    });

    it('reads a feed\'s document again after a read of it failed', async () => {
        const { api } = keeping([[HOME, homeOf()]]);
        vi.mocked(api.feed).mockRejectedValueOnce(new ApiError(502, 'the feed could not be read'))
            .mockRejectedValueOnce(new ApiError(502, 'the feed could not be read'));
        window.history.replaceState(null, '', `/a/${BOB}`);
        render(<App api={api} />);

        await screen.findByRole('heading', { name: /^Posts/ });
        await waitFor(() => expect(api.feed).toHaveBeenCalledTimes(2));
        expect(screen.queryByRole('button', { name: 'Follow' })).toBeNull();

        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        expect(await screen.findByRole('button', { name: 'Follow' })).toBeTruthy();
    });

    it('writes the queued changes to a feed before signing out', async () => {
        const { api, state } = keeping([[HOME, homeOf()]]);
        let finish!: () => void;
        vi.mocked(api.saveFeed).mockImplementationOnce(async (did, feed) => {
            await new Promise<void>(resolve => { finish = resolve; });
            state.feeds = [{ did, feed, version: 'v1' }];

            return 'v1';
        });
        window.history.replaceState(null, '', `/a/${BOB}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByRole('heading', { name: /^Posts/ });
        await user.click(await screen.findByRole('button', { name: 'Follow' }));
        await user.click(screen.getByRole('button', { name: 'Use their labels' }));
        await signOutFrom(user);
        finish();

        await waitFor(() => expect(api.logout).toHaveBeenCalled());
        expect(api.saveFeed).toHaveBeenCalledTimes(2);
        expect(vi.mocked(api.saveFeed).mock.invocationCallOrder[1]).toBeLessThan(vi.mocked(api.logout).mock.invocationCallOrder[0]);
        expect(state.feeds[0].feed).toStrictEqual(homeOf([BOB], { labellers: [BOB] }));
    });

    it('keeps an edit when a slower read of the feed it was made from comes back after it', async () => {
        const { api, state } = keeping([[HOME, homeOf()]]);
        window.history.replaceState(null, '', `/a/${BOB}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByRole('heading', { name: /^Posts/ });
        expect(await screen.findByRole('button', { name: 'Follow' })).toBeTruthy();
        // Another browser follows Carol; each read of the feed now waits to be answered.
        state.feeds = [{ did: HOME, feed: homeOf([CAROL]), version: 'v5' }];
        const answers: (() => void)[] = [];
        vi.mocked(api.feed).mockImplementation(async () => {
            const read = { feed: state.feeds[0].feed!, version: state.feeds[0].version! };

            await new Promise<void>(resolve => { answers.push(resolve); });

            return read;
        });
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        await waitFor(() => expect(answers.length).toBeGreaterThan(0));
        await act(async () => { answers.shift()!(); });

        await user.click(await screen.findByRole('button', { name: 'Follow' }));
        await waitFor(() => expect(state.feeds[0].feed!.follows).toStrictEqual([CAROL, BOB]));
        // Any other read of the old version comes back now.
        await act(async () => { answers.splice(0).forEach(answer => answer()); });
        await act(async () => { await new Promise(wait => setTimeout(wait, 20)); });

        expect(screen.getByRole('button', { name: 'Unfollow' })).toBeTruthy();
    });

    it('does not bring back a feed deleted while the feeds were being read again', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB])], [WORK, homeOf([CAROL], { title: 'Work' })]]);
        window.history.replaceState(null, '', `/feeds/${HOME}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByRole('heading', { name: 'Home' });
        await screen.findByRole('button', { name: 'Delete' });
        // A refresh starts, and its answer, from before the delete, arrives after it.
        let answer!: () => void;
        vi.mocked(api.feeds).mockImplementationOnce(async () => {
            const listed = { feeds: state.feeds.map(each => ({ did: each.did, title: each.feed!.title, version: each.version! })), current: HOME };

            await new Promise<void>(resolve => { answer = resolve; });

            return listed;
        });
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        await waitFor(() => expect(answer).toBeDefined());
        await user.click(screen.getByRole('button', { name: 'Delete' }));
        await user.click(screen.getByRole('button', { name: 'Delete feed' }));
        await act(async () => { answer(); });

        await waitFor(() => expect(api.deleteFeed).toHaveBeenCalledWith(HOME));
        await act(async () => { await new Promise(wait => setTimeout(wait, 20)); });
        expect([...(await switcher()).options].map(each => each.textContent)).toStrictEqual(['Work']);
        expect((await switcher()).value).toBe(WORK);
        expect(await screen.findByText('From Carol.')).toBeTruthy();
    });

    it('reads again through the feed when a feed it includes has been deleted at the service', async () => {
        const { api } = keeping([
            [HOME, homeOf([BOB], { includes: [WORK] })],
            [WORK, homeOf([CAROL], { title: 'Work' })],
        ]);
        let deleted!: () => void;
        const deleting = vi.mocked(api.deleteFeed).getMockImplementation()!;
        vi.mocked(api.deleteFeed).mockImplementationOnce(async did => {
            await new Promise<void>(resolve => { deleted = resolve; });

            return deleting(did);
        });
        window.history.replaceState(null, '', `/feeds/${WORK}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByRole('heading', { name: 'Work' });
        await user.click(await screen.findByRole('button', { name: 'Delete' }));
        await user.click(screen.getByRole('button', { name: 'Delete feed' }));
        await waitFor(() => expect(deleted).toBeDefined());
        await act(async () => { await new Promise(wait => setTimeout(wait, 20)); });

        // What was read while the service still had the feed is read again once it has not.
        const before = vi.mocked(api.through).mock.calls.length;

        await act(async () => { deleted(); });
        await waitFor(() => expect(vi.mocked(api.through).mock.calls.length).toBeGreaterThan(before));
    });

    it('sends a batch of seen state still being sent again when the page closes', async () => {
        const timers = vi.spyOn(globalThis, 'setTimeout');
        const { api } = keeping([[HOME, homeOf([BOB])]]);

        try {
            render(<App api={api} />);
            expect(await screen.findByText('From Bob.')).toBeTruthy();

            // The batch is sent, and its request has no answer yet.
            vi.mocked(api.addSeen).mockImplementationOnce(() => new Promise(() => undefined));
            const write = timers.mock.calls.filter(([, ms]) => ms === SEEN_WRITE_MS).pop()![0] as () => unknown;
            act(() => { write(); });
            expect(api.addSeen).toHaveBeenCalledTimes(1);

            fireEvent(window, new Event('pagehide'));
            expect(api.addSeen).toHaveBeenCalledTimes(2);
            const [sent, leaving] = vi.mocked(api.addSeen).mock.calls[1];
            expect(leaving).toBe(true);
            expect(sent.timeline!.seen.map(([did]) => did)).toStrictEqual(['did:cid:b1', 'did:cid:a1']);
        }
        finally {
            timers.mockRestore();
        }
    });
});

describe('published feeds', () => {
    const CAROL = 'did:cid:bagaaieracarolcarolcarolcarolcarolcarolcarolcarolcarolcaro';
    const DAVE = 'did:cid:bagaaieradavedavedavedavedavedavedavedavedavedavedavedave';
    const HOME = 'did:cid:bagaaierahomehome';
    const WORK = 'did:cid:bagaaieraworkwork';
    const PUBLISHED = 'did:cid:bagaaierapublishedbybob';
    const posts = () => [postAt('did:cid:b1', BOB, 3, 'From Bob.'), postAt('did:cid:c1', CAROL, 2, 'From Carol.'), postAt('did:cid:a1', ALICE, 1, 'From Alice.')];
    // Bob's published feed, which follows Carol and blocks Dave.
    const bobs = (more: Partial<PublishedFeed> = {}): PublishedFeed => ({
        did: PUBLISHED, author: BOB, title: 'Bob reads', version: 'bafyfeedversion', follows: [CAROL], hides: [DAVE], labellers: [], hideLabels: ['spam'], ...more,
    });
    const keeping = (feeds: [string, FeedDocument][], me: Me = granted) => {
        const made = services({ me, timeline: posts() });

        made.state.feeds = feeds.map(([did, feed]) => ({ did, feed, version: 'v0' }));
        made.state.current = feeds[0][0];
        made.state.publishedFeeds[PUBLISHED] = bobs();

        return made;
    };
    const section = (heading: string) => screen.getByRole('heading', { name: heading }).closest('section') as HTMLElement;
    const names = (root: HTMLElement) => [...root.querySelectorAll('.identity .mono')].map(each => each.getAttribute('title'));

    it('publishes a feed after a confirmation that lists who it follows and blocks, with what its included feeds add', async () => {
        const { api, state } = keeping([
            [HOME, homeOf([BOB], { hides: [DAVE], includes: [WORK] })],
            [WORK, homeOf([CAROL], { title: 'Work', hides: [ALICE] })],
        ]);
        window.history.replaceState(null, '', `/feeds/${HOME}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Publish…' }));

        const confirm = screen.getByRole('group', { name: 'Publish this feed' });

        expect(confirm.textContent).toContain('Publishing makes these lists public');
        await waitFor(() => expect(names(confirm)).toStrictEqual([BOB, CAROL, DAVE, ALICE]));
        expect(api.publishFeed).not.toHaveBeenCalled();

        await user.click(within(confirm).getByRole('button', { name: 'Publish feed' }));
        await waitFor(() => expect(api.publishFeed).toHaveBeenCalledWith(HOME, { follows: [BOB, CAROL], hides: [DAVE, ALICE], labellers: [], hideLabels: ['spam', 'nsfw'] }));

        const published = await screen.findByRole('heading', { name: 'Published' });
        const card = published.closest('section') as HTMLElement;

        expect(within(card).getByRole('link', { name: `${window.location.origin}/f/did:cid:bagaaierapublished1` })).toBeTruthy();
        expect(within(card).getByRole('button', { name: 'Copy link' })).toBeTruthy();
        expect(card.textContent).toContain('Changes to this feed are not published until you publish it again.');
        expect(state.feeds[0].feed!.published).toBe('did:cid:bagaaierapublished1');
        // The feed is not published again by a change to it.
        expect(screen.queryByRole('group', { name: 'Publish this feed' })).toBeNull();
    });

    it('does not offer publishing to a user whose grant does not allow a feed', async () => {
        const { api } = keeping([[HOME, homeOf([BOB])]], { ...granted, actions: ['memeplex:post'] });
        window.history.replaceState(null, '', `/feeds/${HOME}`);
        render(<App api={api} />);

        expect(await screen.findByRole('heading', { name: 'Following' })).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Publish…' })).toBeNull();
        expect(screen.queryByRole('heading', { name: 'Publish' })).toBeNull();
    });

    it('says when a published feed has changed or waits to be anchored, and publishes it again', async () => {
        const OWN = 'did:cid:bagaaieraalicespublished';
        const { api, state } = keeping([[HOME, homeOf([BOB, CAROL], { published: OWN })]]);
        state.publishedFeeds[OWN] = { did: OWN, author: ALICE, title: 'Home', version: 'bafyone', follows: [BOB], hides: [], labellers: [], hideLabels: ['spam', 'nsfw'], pending: false };
        window.history.replaceState(null, '', `/feeds/${HOME}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByText('This feed has changed since it was published.')).toBeTruthy();
        expect(screen.getByText(/This site keeps it for you, and a copy of it is published\./)).toBeTruthy();

        state.publishedFeeds[OWN] = { ...state.publishedFeeds[OWN], pending: true };
        await user.click(screen.getByRole('button', { name: 'Publish again' }));
        expect(names(screen.getByRole('group', { name: 'Publish this feed' }))).toStrictEqual([BOB, CAROL]);
        await user.click(within(screen.getByRole('group', { name: 'Publish this feed' })).getByRole('button', { name: 'Publish again' }));

        await waitFor(() => expect(api.publishFeed).toHaveBeenCalledWith(HOME, { follows: [BOB, CAROL], hides: [], labellers: [], hideLabels: ['spam', 'nsfw'] }));
        expect(await screen.findByText(/^Waiting to be anchored\. Until then/)).toBeTruthy();
        expect(screen.queryByText('This feed has changed since it was published.')).toBeNull();
        expect(state.publishes).toStrictEqual([{ feed: HOME, did: OWN }]);
    });

    it('says why a feed was not published', async () => {
        const { api } = keeping([[HOME, homeOf([BOB])]]);
        vi.mocked(api.publishFeed).mockRejectedValueOnce(new ApiError(403, 'your grant does not allow a feed'));
        window.history.replaceState(null, '', `/feeds/${HOME}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Publish…' }));
        await user.click(screen.getByRole('button', { name: 'Publish feed' }));

        expect((await screen.findByRole('alert')).textContent).toBe('Your feed was not published: your grant does not allow a feed');
        expect(screen.getByRole('button', { name: 'Publish…' })).toBeTruthy();
    });

    it('withdraws a published feed after a confirmation', async () => {
        const OWN = 'did:cid:bagaaieraalicespublished';
        const { api, state } = keeping([[HOME, homeOf([BOB], { published: OWN })]]);
        window.history.replaceState(null, '', `/feeds/${HOME}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Withdraw' }));
        expect(api.withdrawFeed).not.toHaveBeenCalled();
        await user.click(within(screen.getByRole('group', { name: 'Withdraw the published feed' })).getByRole('button', { name: 'Withdraw published feed' }));

        await waitFor(() => expect(api.withdrawFeed).toHaveBeenCalledWith(HOME));
        expect(await screen.findByRole('button', { name: 'Publish…' })).toBeTruthy();
        expect(state.feeds[0].feed).toStrictEqual(homeOf([BOB]));
    });

    it('shows the lists again when the service says they changed since they were reviewed, and publishes them once confirmed', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB])]]);
        const now = { follows: [BOB, CAROL], hides: [DAVE], labellers: [], hideLabels: ['spam', 'nsfw'] };
        vi.mocked(api.publishFeed).mockRejectedValueOnce(new FeedChanged(now));
        window.history.replaceState(null, '', `/feeds/${HOME}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Publish…' }));
        await user.click(screen.getByRole('button', { name: 'Publish feed' }));

        const confirm = await screen.findByRole('group', { name: 'Publish this feed' });

        expect(within(confirm).getByRole('alert').textContent).toBe('The lists changed since you reviewed them. These are the lists that will be published now.');
        expect(names(confirm)).toStrictEqual([BOB, CAROL, DAVE]);
        expect(state.publishes).toStrictEqual([]);

        await user.click(within(confirm).getByRole('button', { name: 'Publish feed' }));
        await waitFor(() => expect(api.publishFeed).toHaveBeenLastCalledWith(HOME, now));
        expect(await screen.findByRole('heading', { name: 'Published' })).toBeTruthy();
        expect(screen.queryByRole('group', { name: 'Publish this feed' })).toBeNull();
    });

    it('applies an included published feed that the service read now, though it listed it before as not applied', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB], { includes: [PUBLISHED] })]]);
        state.unavailable[HOME] = [PUBLISHED];
        window.history.replaceState(null, '', `/feeds/${HOME}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Publish…' }));
        await waitFor(() => expect(names(screen.getByRole('group', { name: 'Publish this feed' }))).toStrictEqual([BOB, CAROL, DAVE]));
        expect(section('Includes').textContent).not.toContain('Not applied');
    });

    it('reads where the published feed stands again while it is published, though it does not show as waiting', async () => {
        const OWN = 'did:cid:bagaaieraalicespublished';
        const { api, state } = keeping([[HOME, homeOf([BOB, CAROL], { published: OWN })]]);
        state.publishedFeeds[OWN] = { did: OWN, author: ALICE, title: 'Home', version: 'bafyone', follows: [BOB], hides: [], labellers: [], hideLabels: ['spam', 'nsfw'], pending: false };
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        try {
            window.history.replaceState(null, '', `/feeds/${HOME}`);
            render(<App api={api} />);

            fireEvent.click(await screen.findByRole('button', { name: 'Publish again' }));
            fireEvent.click(within(screen.getByRole('group', { name: 'Publish this feed' })).getByRole('button', { name: 'Publish again' }));
            await waitFor(() => expect(state.publishes).toHaveLength(1));
            // The indexer has not seen the edit yet, and says nothing waits.
            expect(await screen.findByText('This feed has changed since it was published.')).toBeTruthy();

            state.publishedFeeds[OWN] = { ...state.publishedFeeds[OWN], version: 'bafytwo', follows: [BOB, CAROL] };
            await act(async () => { vi.advanceTimersByTime(STANDING_POLL_MS); });
            await waitFor(() => expect(screen.queryByText('This feed has changed since it was published.')).toBeNull());
        }
        finally {
            vi.useRealTimers();
        }
    });

    it('lists a published feed\'s posts, articles and papers on tabs of their own, each at its own address', async () => {
        const { api, state } = services({ timeline: [
            postAt('did:cid:c1', CAROL, 3, 'A note from Carol.'),
            { ...postAt('did:cid:c2', CAROL, 2, ''), memeplex: { kind: 'post', author: CAROL, title: 'An article by Carol', text: 'Its body.' } },
            { ...postAt('did:cid:c3', CAROL, 1, ''), memeplex: { kind: 'paper', author: CAROL, title: 'A paper by Carol', summary: 'About it.', authors: [CAROL], content: { cid: 'bafypaper', type: 'text/markdown', bytes: 3 } } },
        ] });
        state.publishedFeeds[PUBLISHED] = bobs();
        window.history.replaceState(null, '', `/f/${PUBLISHED}`);
        render(<App api={api} />);
        const user = userEvent.setup();
        const listed = () => ['A note from Carol.', 'An article by Carol', 'A paper by Carol'].filter(text => screen.queryByText(text));

        expect(await screen.findByText('A note from Carol.')).toBeTruthy();
        expect(listed()).toStrictEqual(['A note from Carol.']);
        expect(screen.getAllByRole('tab').map(each => each.textContent)).toStrictEqual(['Posts', 'Articles', 'Papers']);

        await user.click(screen.getByRole('tab', { name: 'Articles' }));
        expect(await screen.findByText('An article by Carol')).toBeTruthy();
        expect(listed()).toStrictEqual(['An article by Carol']);
        expect(window.location.pathname).toBe(`/f/${PUBLISHED}/articles`);

        await user.click(screen.getByRole('tab', { name: 'Papers' }));
        expect(await screen.findByText('A paper by Carol')).toBeTruthy();
        expect(listed()).toStrictEqual(['A paper by Carol']);
        expect(window.location.pathname).toBe(`/f/${PUBLISHED}/papers`);
        cleanup();

        // The address of a tab opens the page at that tab.
        window.history.replaceState(null, '', `/f/${PUBLISHED}/articles`);
        render(<App api={api} />);
        expect(await screen.findByText('An article by Carol')).toBeTruthy();
        expect(screen.getByRole('tab', { name: 'Articles' }).getAttribute('aria-selected')).toBe('true');
        expect(screen.queryByText('A note from Carol.')).toBeNull();
    });

    it('reads a published feed\'s own details again with its timeline, and copies them as they are then', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB])]]);
        window.history.replaceState(null, '', `/f/${PUBLISHED}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByRole('heading', { name: 'Bob reads' })).toBeTruthy();
        state.publishedFeeds[PUBLISHED] = bobs({ title: 'Bob reads more', follows: [CAROL, ALICE] });
        await user.click(screen.getByRole('button', { name: 'Refresh' }));

        expect(await screen.findByRole('heading', { name: 'Bob reads more' })).toBeTruthy();
        expect(screen.getByText(/^It follows 2 authors/)).toBeTruthy();
        await user.click(screen.getByRole('button', { name: 'Copy' }));
        await waitFor(() => expect(state.feeds[1]?.feed).toStrictEqual({ feed: 1, title: 'Bob reads more (copy)', follows: [CAROL, ALICE], hides: [DAVE], labellers: [], hideLabels: ['spam'] }));
    });

    it('reads what a boost on a published feed\'s timeline shows again when the timeline is refreshed', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB])]]);
        const QUOTED = 'did:cid:bagaaieraquotedquoted';
        state.timeline = [post('did:cid:c2', CAROL, '', { memeplex: { kind: 'post', author: CAROL, target: QUOTED, targetVersion: 'bafyquoted' } })];
        window.history.replaceState(null, '', `/f/${PUBLISHED}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByRole('heading', { name: 'Bob reads' });
        await waitFor(() => expect(api.revision).toHaveBeenCalledWith(QUOTED, 'bafyquoted'));
        expect(screen.queryByText('The post Carol boosted.')).toBeNull();

        state.revisions[`${QUOTED} bafyquoted`] = post(QUOTED, BOB, 'The post Carol boosted.');
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        expect(await screen.findByText('The post Carol boosted.')).toBeTruthy();
    });

    it('reads what a post on a published feed\'s timeline embeds again when the timeline is refreshed', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB])]]);
        const QUOTED = 'did:cid:bagaaieraquotedquoted';
        state.timeline = [post('did:cid:c3', CAROL, `Carol on this:\n\n![a post](${QUOTED}?versionId=bafyquoted)`)];
        window.history.replaceState(null, '', `/f/${PUBLISHED}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByRole('heading', { name: 'Bob reads' });
        await waitFor(() => expect(api.revision).toHaveBeenCalledWith(QUOTED, 'bafyquoted'));
        expect(screen.queryByText('The post Carol embedded.')).toBeNull();

        state.revisions[`${QUOTED} bafyquoted`] = post(QUOTED, BOB, 'The post Carol embedded.');
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        expect(await screen.findByText('The post Carol embedded.')).toBeTruthy();
    });

    it('does not offer to delete a published feed, and says it has to be withdrawn first', async () => {
        const OWN = 'did:cid:bagaaieraalicespublished';
        const { api } = keeping([[HOME, homeOf([BOB], { published: OWN })], [WORK, homeOf([CAROL], { title: 'Work' })]]);
        window.history.replaceState(null, '', `/feeds/${HOME}`);
        render(<App api={api} />);

        expect(await screen.findByText('To delete this feed, withdraw its published feed first.')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    });

    it('takes away the delete confirmation, and deletes nothing, when another browser publishes the feed', async () => {
        const OWN = 'did:cid:bagaaieraalicespublished';
        const { api, state } = keeping([[HOME, homeOf([BOB])], [WORK, homeOf([CAROL], { title: 'Work' })]]);
        window.history.replaceState(null, '', `/feeds/${HOME}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Delete' }));
        expect(screen.getByRole('group', { name: 'Delete this feed' })).toBeTruthy();

        state.feeds[0] = { did: HOME, feed: homeOf([BOB], { published: OWN }), version: 'v9' };
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });

        expect(await screen.findByText('To delete this feed, withdraw its published feed first.')).toBeTruthy();
        expect(screen.queryByRole('group', { name: 'Delete this feed' })).toBeNull();
        expect(api.deleteFeed).not.toHaveBeenCalled();
        expect(screen.getByRole('heading', { name: 'Home' })).toBeTruthy();
    });

    it('offers no publishing until every feed this one includes has been read, so that the confirmation lists everything', async () => {
        const { api } = keeping([[HOME, homeOf([BOB], { includes: [PUBLISHED] })]]);
        // The service answers nothing about the published feed until the test lets it.
        const answers: ((found: PublishedFeed) => void)[] = [];
        let answering = false;
        vi.mocked(api.published).mockImplementation(async () => (answering ? bobs() : new Promise(resolve => { answers.push(resolve); })));
        window.history.replaceState(null, '', `/feeds/${HOME}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByText('Loading the feeds this one includes…')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Publish…' })).toBeNull();

        await act(async () => {
            answering = true;
            answers.forEach(answer => answer(bobs()));
        });
        await user.click(await screen.findByRole('button', { name: 'Publish…' }));
        expect(names(screen.getByRole('group', { name: 'Publish this feed' }))).toStrictEqual([BOB, CAROL, DAVE]);
        expect(screen.queryByText('Loading the feeds this one includes…')).toBeNull();
    });

    it('reads where the published feed stands again after publishing it again, and while it waits to be anchored', async () => {
        const OWN = 'did:cid:bagaaieraalicespublished';
        const { api, state } = keeping([[HOME, homeOf([BOB], { published: OWN })]]);
        state.publishedFeeds[OWN] = { did: OWN, author: ALICE, title: 'Home', version: 'bafyone', follows: [BOB], hides: [], labellers: [], hideLabels: ['spam', 'nsfw'], pending: false };
        vi.mocked(api.publishFeed).mockImplementationOnce(async () => {
            state.publishedFeeds[OWN] = { ...state.publishedFeeds[OWN], pending: true };

            return { did: OWN, feed: state.feeds[0].feed!, version: state.feeds[0].version! };
        });
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        try {
            window.history.replaceState(null, '', `/feeds/${HOME}`);
            render(<App api={api} />);

            fireEvent.click(await screen.findByRole('button', { name: 'Publish again' }));
            fireEvent.click(within(screen.getByRole('group', { name: 'Publish this feed' })).getByRole('button', { name: 'Publish again' }));
            expect(await screen.findByText(/^Waiting to be anchored\. Until then/)).toBeTruthy();

            // Anchored: the next poll says so.
            state.publishedFeeds[OWN] = { ...state.publishedFeeds[OWN], pending: false };
            await act(async () => { vi.advanceTimersByTime(STANDING_POLL_MS); });
            await waitFor(() => expect(screen.queryByText(/^Waiting to be anchored\. Until then/)).toBeNull());
        }
        finally {
            vi.useRealTimers();
        }
    });

    it('offers to publish a published feed again to a user whose grant no longer allows a feed', async () => {
        const OWN = 'did:cid:bagaaieraalicespublished';
        const { api } = keeping([[HOME, homeOf([BOB], { published: OWN })]], { ...granted, actions: ['memeplex:post'] });
        window.history.replaceState(null, '', `/feeds/${HOME}`);
        render(<App api={api} />);

        expect(await screen.findByRole('button', { name: 'Publish again' })).toBeTruthy();
    });

    it('shows the user\'s own posts on a published feed\'s timeline as their edits left them, and leaves out what they withdrew', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB])]]);
        state.publishedFeeds[PUBLISHED] = bobs({ follows: [CAROL, ALICE] });
        state.timeline = [...state.timeline, postAt('did:cid:a2', ALICE, 0, 'Withdrawn by Alice.')];
        state.unanchored['did:cid:a1'] = { versionId: 'bafyedit', memeplex: { kind: 'post', author: ALICE, text: 'Edited by Alice.' } };
        localStorage.setItem(`memepool.withdrawn.${ALICE}`, JSON.stringify(['did:cid:a2']));
        window.history.replaceState(null, '', `/f/${PUBLISHED}`);
        render(<App api={api} />);

        expect(await screen.findByText('From Carol.')).toBeTruthy();
        expect(await screen.findByText('Edited by Alice.')).toBeTruthy();
        expect(screen.queryByText('From Alice.')).toBeNull();
        expect(screen.queryByText('Withdrawn by Alice.')).toBeNull();
    });

    it('shows an author\'s posts that the service gives when a published feed the user\'s feed includes stops blocking them', async () => {
        const { api, state } = keeping([[HOME, homeOf([], { includes: [PUBLISHED] })]]);
        state.timeline = [...state.timeline, postAt('did:cid:d1', DAVE, 4, 'From Dave.')];
        window.history.replaceState(null, '', `/a/${DAVE}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByText(/Blocked in the published feed/)).toBeTruthy();
        expect(screen.queryByText('From Dave.')).toBeNull();

        state.publishedFeeds[PUBLISHED] = bobs({ hides: [] });
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        expect(await screen.findByText('From Dave.')).toBeTruthy();
        await waitFor(() => expect(screen.queryByText(/Blocked in the published feed/)).toBeNull());
    });

    it('shows a visitor a published feed\'s title, author and timeline, read through the feed, with nothing to subscribe to', async () => {
        const { api, state } = services({ timeline: posts() });
        state.publishedFeeds[PUBLISHED] = bobs();
        window.history.replaceState(null, '', `/f/${PUBLISHED}`);
        render(<App api={api} />);

        expect(await screen.findByRole('heading', { name: 'Bob reads' })).toBeTruthy();
        expect(await screen.findByText('From Carol.')).toBeTruthy();
        expect(screen.queryByText('From Bob.')).toBeNull();
        expect(screen.queryByText('From Alice.')).toBeNull();
        expect(names(screen.getByText(/A feed published by/))).toStrictEqual([BOB]);
        expect(screen.getByText('It follows 1 author, blocks 1 author, and uses the labels of 0 labellers.')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Subscribe' })).toBeNull();
        expect(new Set(state.feedReads)).toStrictEqual(new Set([PUBLISHED]));
        // A visitor at a published feed's address is not shown the landing page.
        expect(screen.queryByRole('heading', { name: 'Published here' })).toBeNull();
        expect(window.location.pathname).toBe(`/f/${PUBLISHED}`);
    });

    it('says when nothing is published at a feed\'s address', async () => {
        const { api } = services({ timeline: posts() });
        window.history.replaceState(null, '', '/f/did:cid:bagaaieranofeed');
        render(<App api={api} />);

        expect(await screen.findByText('No published feed is at this address, or it is not anchored yet.')).toBeTruthy();
    });

    it('reads a publication opened from a published feed\'s timeline through that feed', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB])]]);
        state.known['did:cid:c1'] = state.timeline[1];
        window.history.replaceState(null, '', `/f/${PUBLISHED}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        const carols = await screen.findByText('From Carol.');
        const before = state.feedReads.length;

        await user.click(carols);
        await screen.findByRole('button', { name: 'Back' });
        expect(window.location.pathname).toBe('/p/did:cid:c1');
        await waitFor(() => expect(api.thread).toHaveBeenCalledWith('did:cid:c1'));
        await waitFor(() => expect(api.responses).toHaveBeenCalledWith('did:cid:c1'));
        expect(state.feedReads.slice(before)).toContain(PUBLISHED);
        expect(state.feedReads.slice(before)).not.toContain(HOME);

        // Back at the feed's page, and from there to the user's own timeline, which is read through their feed.
        await user.click(screen.getByRole('button', { name: 'Back' }));
        expect(await screen.findByRole('heading', { name: 'Bob reads' })).toBeTruthy();
        act(() => {
            window.history.pushState(null, '', '/');
            fireEvent(window, new PopStateEvent('popstate'));
        });
        expect(await screen.findByText('From Bob.')).toBeTruthy();
        await waitFor(() => expect(state.feedReads[state.feedReads.length - 1]).toBe(HOME));
    });

    it('subscribes a signed-in user to a published feed with a feed of their own that includes it', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB])]]);
        window.history.replaceState(null, '', `/f/${PUBLISHED}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Subscribe' }));

        await waitFor(() => expect(state.feeds[1]?.feed).toStrictEqual({ feed: 1, title: 'Bob reads', follows: [], hides: [], labellers: [], hideLabels: [], includes: [PUBLISHED] }));
        await waitFor(() => expect(state.current).toBe(state.feeds[1].did));
        // The new feed's page lists what the published feed adds, with the feed it comes from.
        expect(await screen.findByRole('heading', { name: 'Includes' })).toBeTruthy();
        expect(window.location.pathname).toBe(`/feeds/${state.feeds[1].did}`);
        await waitFor(() => expect(within(section('Following')).getByRole('link', { name: 'Bob reads' }).getAttribute('href')).toBe(`/f/${PUBLISHED}`));
        expect(names(section('Following'))).toStrictEqual([CAROL]);
        expect(names(section('Blocked'))).toStrictEqual([DAVE]);
        expect(section('Includes').textContent).toContain('Bob reads published by');
    });

    it('copies a published feed\'s lists into a feed of the user\'s own that does not include it', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB])]]);
        window.history.replaceState(null, '', `/f/${PUBLISHED}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Copy' }));

        await waitFor(() => expect(state.feeds[1]?.feed).toStrictEqual({ feed: 1, title: 'Bob reads (copy)', follows: [CAROL], hides: [DAVE], labellers: [], hideLabels: ['spam'] }));
        await waitFor(() => expect(state.current).toBe(state.feeds[1].did));
        expect(await screen.findByRole('heading', { name: 'Bob reads (copy)' })).toBeTruthy();
    });

    it('shows the author of a published feed a link to the feed it was published from', async () => {
        const OWN = 'did:cid:bagaaieraalicespublished';
        const { api, state } = keeping([[HOME, homeOf([BOB])], [WORK, homeOf([CAROL], { title: 'Work', published: OWN })]]);
        state.publishedFeeds[OWN] = { did: OWN, author: ALICE, title: 'Work', version: 'bafyone', follows: [CAROL], hides: [], labellers: [], hideLabels: [], pending: false };
        window.history.replaceState(null, '', `/f/${OWN}`);
        render(<App api={api} />);

        expect(await screen.findByRole('link', { name: 'Your feed Work, which this is published from' })).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Subscribe' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
    });

    it('offers the author a feed they published through another site to subscribe to and copy', async () => {
        const OWN = 'did:cid:bagaaieraalicespublished';
        const { api, state } = keeping([[HOME, homeOf([BOB])], [WORK, homeOf([CAROL], { title: 'Work' })]]);
        state.publishedFeeds[OWN] = { did: OWN, author: ALICE, title: 'Elsewhere', version: 'bafyone', follows: [CAROL], hides: [], labellers: [], hideLabels: [], pending: false };
        window.history.replaceState(null, '', `/f/${OWN}`);
        render(<App api={api} />);

        expect(await screen.findByRole('button', { name: 'Subscribe' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
        expect(screen.getByText(/^You published this feed through another site/)).toBeTruthy();
        expect(screen.queryByRole('link', { name: /which this is published from$/ })).toBeNull();
    });

    it('does not say a feed was published elsewhere while one of the author\'s feeds could not be read, and reads it again', async () => {
        const OWN = 'did:cid:bagaaieraalicespublished';
        const { api, state } = keeping([[HOME, homeOf([BOB])], [WORK, homeOf([CAROL], { title: 'Work', published: OWN })]]);
        state.publishedFeeds[OWN] = { did: OWN, author: ALICE, title: 'Work', version: 'bafyone', follows: [CAROL], hides: [], labellers: [], hideLabels: [], pending: false };
        const reading = vi.mocked(api.feed).getMockImplementation()!;
        let failing = true;
        vi.mocked(api.feed).mockImplementation(async did => {
            if (did === WORK && failing) {
                throw new ApiError(502, 'the node did not answer');
            }

            return reading(did);
        });
        window.history.replaceState(null, '', `/f/${OWN}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByText(/^Some of your feeds could not be read/)).toBeTruthy();
        expect(screen.queryByText(/^You published this feed through another site/)).toBeNull();
        expect(screen.queryByRole('button', { name: 'Subscribe' })).toBeNull();

        failing = false;
        await user.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await screen.findByRole('link', { name: 'Your feed Work, which this is published from' })).toBeTruthy();
        expect(screen.queryByText(/^Some of your feeds could not be read/)).toBeNull();
    });

    it('does not say a feed was published elsewhere when the author\'s feeds could not be listed', async () => {
        const OWN = 'did:cid:bagaaieraalicespublished';
        const { api, state } = keeping([[HOME, homeOf([BOB], { published: OWN })]]);
        state.publishedFeeds[OWN] = { did: OWN, author: ALICE, title: 'Home', version: 'bafyone', follows: [BOB], hides: [], labellers: [], hideLabels: [], pending: false };
        vi.mocked(api.feeds).mockRejectedValue(new ApiError(502, 'the node did not answer'));
        window.history.replaceState(null, '', `/f/${OWN}`);
        render(<App api={api} />);

        expect(await screen.findByText(/^Your feeds could not be read, so it is not known/)).toBeTruthy();
        expect(screen.queryByText(/^You published this feed through another site/)).toBeNull();
        expect(screen.queryByRole('button', { name: 'Subscribe' })).toBeNull();
    });

    it('lists an author\'s published feeds on their Feeds tab, each linking to its page', async () => {
        const { api, state } = keeping([[HOME, homeOf([BOB])]]);
        state.feedObjects = [post(PUBLISHED, BOB, '', { memeplex: { kind: 'feed', author: BOB, title: 'Bob reads' } })];
        window.history.replaceState(null, '', `/a/${BOB}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('tab', { name: 'Feeds' }));
        expect(window.location.pathname).toBe(`/a/${BOB}/feeds`);
        await waitFor(() => expect(api.feedsBy).toHaveBeenCalledWith(BOB, 0));

        const link = await screen.findByRole('link', { name: 'Bob reads' });

        expect(link.getAttribute('href')).toBe(`/f/${PUBLISHED}`);
        await user.click(link);
        expect(await screen.findByRole('heading', { name: 'Bob reads' })).toBeTruthy();
        expect(await screen.findByText('From Carol.')).toBeTruthy();
    });

    it('lists an included published feed\'s entries with the feed, and marks an include the service could not apply', async () => {
        const GONE = 'did:cid:bagaaieragonegonegonegonegone';
        const { api, state } = keeping([[HOME, homeOf([BOB], { includes: [PUBLISHED, GONE] })]]);
        state.unavailable[HOME] = [GONE];
        window.history.replaceState(null, '', `/feeds/${HOME}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByRole('heading', { name: 'Includes' });
        await waitFor(() => expect(names(section('Following'))).toStrictEqual([BOB, CAROL]));
        expect(within(section('Following')).getByRole('link', { name: 'Bob reads' }).getAttribute('href')).toBe(`/f/${PUBLISHED}`);
        expect(names(section('Blocked'))).toStrictEqual([DAVE]);

        const rows = [...section('Includes').querySelectorAll('p')].filter(row => row.querySelector('button.quiet:not(.identity)'));

        expect(rows[0].textContent).toContain('Bob reads published by');
        expect(rows[1].textContent).toBe(`Feed ${short(GONE)} Not applied: it is not a published feed this site can read. Remove`);

        await user.click(within(rows[1]).getByRole('button', { name: 'Remove' }));
        await waitFor(() => expect(state.feeds[0].feed).toStrictEqual(homeOf([BOB], { includes: [PUBLISHED] })));
    });
});

describe('the feed a site names', () => {
    const CAROL = 'did:cid:bagaaieracarolcarolcarolcarolcarolcarolcarolcarolcarolcaro';
    const DAVE = 'did:cid:bagaaieradavedavedavedavedavedavedavedavedavedavedavedave';
    const SITE = 'did:cid:bagaaierasitefeed';
    const posts = () => [postAt('did:cid:b1', BOB, 3, 'From Bob.'), postAt('did:cid:c1', CAROL, 2, 'From Carol.'), postAt('did:cid:a1', ALICE, 1, 'From Alice.')];
    // The site's feed, which follows Bob and Carol, blocks Carol, and uses Dave's labels.
    const siteFeed = (): PublishedFeed => ({
        did: SITE, author: DAVE, title: 'The site reads', version: 'bafysite', follows: [BOB, CAROL], hides: [CAROL], labellers: [DAVE], hideLabels: ['spam'],
    });
    // The service names this in the page's head.
    const naming = (name: string, content: string) => {
        const tag = document.createElement('meta');

        tag.name = name;
        tag.content = content;
        document.head.append(tag);
    };
    // A site that names its feed, and featured authors and labellers as well.
    const site = () => {
        naming('memepool:feed', SITE);
        naming('memepool:featured', `${ALICE},${CAROL}`);
        naming('memepool:labellers', CAROL);
    };
    const landing = () => screen.queryByRole('heading', { name: 'Published here' })?.closest('section') ?? null;
    const section = (heading: string) => screen.getByRole('heading', { name: heading }).closest('section') as HTMLElement;

    afterEach(() => {
        for (const name of ['feed', 'featured', 'labellers']) {
            document.head.querySelectorAll(`meta[name="memepool:${name}"]`).forEach(tag => tag.remove());
        }
    });

    it('shows a visitor at the landing address the timeline through the site\'s feed, in place of the featured authors', async () => {
        site();
        const { api, state } = services({ timeline: posts() });
        state.publishedFeeds[SITE] = siteFeed();
        render(<App api={api} />);

        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(within(landing()!).getByText('From Bob.')).toBeTruthy();
        expect(screen.queryByText('From Carol.')).toBeNull();
        expect(screen.queryByText('From Alice.')).toBeNull();
        expect(postsReads(api)).toStrictEqual([[[BOB], 0, POSTS, false]]);
        expect(new Set(state.feedReads)).toStrictEqual(new Set([SITE]));
        expect(api.labelledBy).not.toHaveBeenCalled();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('leaves the landing section out, with no error, where the site\'s feed cannot be read, its timeline cannot be read, or it is empty', async () => {
        for (const read of ['is not published', 'fails', 'is empty']) {
            site();
            const { api, state } = services({ timeline: read === 'is empty' ? [] : posts() });
            if (read !== 'is not published') {
                state.publishedFeeds[SITE] = siteFeed();
            }
            if (read === 'fails') {
                vi.mocked(api.timeline).mockRejectedValue(new Error('the indexer is down'));
            }
            render(<App api={api} />);

            await screen.findByRole('button', { name: 'Sign in with your wallet' });
            await waitFor(() => expect(api.published).toHaveBeenCalledWith(SITE));
            if (read !== 'is not published') {
                await waitFor(() => expect(api.timeline).toHaveBeenCalled());
            }
            await waitFor(() => expect([read, landing()]).toStrictEqual([read, null]));
            expect([read, screen.queryByRole('alert')]).toStrictEqual([read, null]);
            // The featured authors are not shown in its place.
            expect([read, screen.queryByText('From Alice.')]).toStrictEqual([read, null]);
            expect(screen.getByRole('heading', { name: 'What this is' })).toBeTruthy();
            cleanup();
            for (const name of ['feed', 'featured', 'labellers']) {
                document.head.querySelectorAll(`meta[name="memepool:${name}"]`).forEach(tag => tag.remove());
            }
        }
    });

    it('reads everything a visitor opens through the site\'s feed', async () => {
        site();
        const { api, state } = services({ timeline: posts() });
        state.publishedFeeds[SITE] = siteFeed();
        state.known['did:cid:b1'] = state.timeline[0];
        window.history.replaceState(null, '', '/p/did:cid:b1');
        render(<App api={api} />);

        await screen.findByRole('button', { name: 'Back' });
        await waitFor(() => expect(api.thread).toHaveBeenCalledWith('did:cid:b1'));
        await waitFor(() => expect(api.responses).toHaveBeenCalledWith('did:cid:b1'));

        // The mock counts a read through the feed before it asks the indexer, and every read was one.
        const direct = vi.mocked(api.timeline).mock.calls.length + vi.mocked(api.thread).mock.calls.length
            + vi.mocked(api.responses).mock.calls.length + vi.mocked(api.publication).mock.calls.length + vi.mocked(api.revision).mock.calls.length
            + vi.mocked(api.relations).mock.calls.length;
        expect(state.feedReads).toHaveLength(direct);
        expect(new Set(state.feedReads)).toStrictEqual(new Set([SITE]));
        expect(api.labelledBy).not.toHaveBeenCalled();
    });

    it('shows a visitor none of the posts of an author the site\'s feed blocks', async () => {
        site();
        const { api, state } = services({ timeline: posts() });
        state.publishedFeeds[SITE] = siteFeed();
        window.history.replaceState(null, '', `/a/${CAROL}`);
        render(<App api={api} />);

        await waitFor(() => expect(api.timeline).toHaveBeenCalled());
        await waitFor(() => expect(state.feedReads).toContain(SITE));
        expect(screen.queryByText('From Carol.')).toBeNull();
    });

    it('reads the indexer directly, with no labellers, where the site\'s feed cannot be read', async () => {
        site();
        const { api } = services({ timeline: posts() });
        window.history.replaceState(null, '', `/a/${CAROL}`);
        render(<App api={api} />);

        expect(await screen.findByText('From Carol.')).toBeTruthy();
        expect(api.published).toHaveBeenCalledWith(SITE);
        expect(api.through).not.toHaveBeenCalled();
        expect(api.labelledBy).not.toHaveBeenCalled();
    });

    it('reads the indexer directly where the service cannot say whether the site\'s feed can be read', async () => {
        site();
        const { api } = services({ timeline: posts() });
        vi.mocked(api.published).mockRejectedValue(new ApiError(502, 'the indexer did not answer'));
        window.history.replaceState(null, '', `/a/${CAROL}`);
        render(<App api={api} />);

        expect(await screen.findByText('From Carol.')).toBeTruthy();
        expect(api.through).not.toHaveBeenCalled();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('gives a new user a Home that includes the site\'s feed, with the follows this browser kept and none of the site\'s labellers', async () => {
        site();
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        localStorage.setItem(`memepool.labellers.${ALICE}`, JSON.stringify({ added: [BOB], removed: [CAROL] }));
        const { api, state } = services({ me: granted, timeline: posts() });
        state.publishedFeeds[SITE] = siteFeed();
        render(<App api={api} />);

        expect(await screen.findByText('From Bob.')).toBeTruthy();
        expect(state.feeds).toStrictEqual([{ did: 'did:cid:bagaaierafeed1', feed: homeOf([BOB], { labellers: [BOB], includes: [SITE] }), version: 'v1' }]);
        // Carol is followed by the site's feed and blocked by it too.
        expect(screen.queryByText('From Carol.')).toBeNull();
        expect(new Set(state.feedReads)).toStrictEqual(new Set(['did:cid:bagaaierafeed1']));

        // The feed's page shows the site's labeller as coming from the site's feed.
        window.history.replaceState(null, '', '/feeds/did:cid:bagaaierafeed1');
        cleanup();
        render(<App api={api} />);
        const labellers = await waitFor(() => {
            const found = section('Labellers');

            within(found).getByRole('link', { name: 'The site reads' });
            return found;
        });
        expect(within(labellers).queryByText(/From this site/)).toBeNull();
        expect(within(section('Includes')).getByRole('link', { name: 'The site reads' })).toBeTruthy();
    });

    it('includes the site\'s feed in a new user\'s Home where it cannot be read', async () => {
        site();
        const { api, state } = services({ me: granted, timeline: posts() });
        render(<App api={api} />);

        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(state.feeds).toStrictEqual([{ did: 'did:cid:bagaaierafeed1', feed: homeOf([], { includes: [SITE] }), version: 'v1' }]);
    });

    it('includes the site\'s feed in a new feed, with no labellers of its own', async () => {
        site();
        const { api, state } = services({ me: granted, timeline: posts() });
        state.publishedFeeds[SITE] = siteFeed();
        state.feeds = [{ did: HOME_FEED, feed: homeOf([BOB]), version: 'v0' }];
        state.current = HOME_FEED;
        window.history.replaceState(null, '', `/feeds/${HOME_FEED}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'New feed' }));
        expect(await screen.findByRole('heading', { name: 'New feed' })).toBeTruthy();
        expect(state.feeds[1].feed).toStrictEqual(homeOf([], { title: 'New feed', includes: [SITE] }));
    });

    it('adds nothing to the feeds of a user who already has some, and asks nothing about the site\'s feed', async () => {
        site();
        const { api, state } = services({ me: granted, timeline: posts() });
        state.publishedFeeds[SITE] = siteFeed();
        state.feeds = [{ did: HOME_FEED, feed: homeOf([CAROL]), version: 'v0' }];
        state.current = HOME_FEED;
        render(<App api={api} />);

        expect(await screen.findByText('From Carol.')).toBeTruthy();
        expect(api.createFeed).not.toHaveBeenCalled();
        expect(api.saveFeed).not.toHaveBeenCalled();
        expect(api.published).not.toHaveBeenCalled();
        expect(new Set(state.feedReads)).toStrictEqual(new Set([HOME_FEED]));
    });

    it('reads a signed-in user\'s own posts through the site\'s feed where their feeds cannot be read', async () => {
        site();
        const { api, state } = services({ me: granted, timeline: posts() });
        state.publishedFeeds[SITE] = siteFeed();
        vi.mocked(api.feeds).mockRejectedValue(new ApiError(502, 'the node did not answer'));
        render(<App api={api} />);

        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(screen.queryByText('From Bob.')).toBeNull();
        expect(screen.getByRole('alert').textContent).toMatch(/Your feeds could not be read/);
        expect(new Set(state.feedReads)).toStrictEqual(new Set([SITE]));
        expect(api.createFeed).not.toHaveBeenCalled();
    });

    it('is not used where what the site names is not a DID, and the featured authors and labellers are used as before', async () => {
        naming('memepool:feed', 'not a feed');
        naming('memepool:featured', ALICE);
        naming('memepool:labellers', CAROL);
        const { api, state } = services({ timeline: posts() });
        render(<App api={api} />);

        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(api.published).not.toHaveBeenCalled();
        expect(api.through).not.toHaveBeenCalled();
        expect(state.labellers).toContainEqual([CAROL]);
    });

    it('gives a new user a Home with the site\'s labellers and no includes where the site names no feed', async () => {
        naming('memepool:featured', ALICE);
        naming('memepool:labellers', CAROL);
        const { api, state } = services({ me: granted, timeline: posts() });
        render(<App api={api} />);

        expect(await screen.findByText('From Alice.')).toBeTruthy();
        expect(state.feeds).toStrictEqual([{ did: 'did:cid:bagaaierafeed1', feed: homeOf([], { labellers: [CAROL] }), version: 'v1' }]);
        expect(api.published).not.toHaveBeenCalled();
    });
});

describe('the settings page', () => {
    const atSettings = () => window.history.replaceState(null, '', '/settings');
    const section = (name: string) => screen.findByRole('region', { name });
    // What each item listed in a section says, without the button beside it.
    const items = (within_: HTMLElement) => [...within_.querySelectorAll('li')].map(each => each.textContent!.replace(/Hide$/, '').trim());

    afterEach(() => {
        delete document.documentElement.dataset.theme;
    });

    it('is reached from the header by a signed-in user, who signs out there, and shows each section in order', async () => {
        const { api, state } = services({ me: granted });

        state.people[ALICE] = { name: 'Alice' };
        render(<App api={api} />);
        const user = userEvent.setup();
        const link = await screen.findByRole('link', { name: 'Settings' });

        expect(link.getAttribute('href')).toBe('/settings');
        expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
        await user.click(link);

        expect(await screen.findByRole('heading', { name: 'Settings' })).toBeTruthy();
        expect(window.location.pathname).toBe('/settings');
        expect([...document.querySelectorAll('.settings h3')].map(each => each.textContent)).toStrictEqual([
            'You', 'Your grant', 'Your feeds', 'Move my publications', 'Reading', 'Notifications', 'Pending actions', 'Remove what this site keeps about you',
        ]);

        const you = await section('You');

        expect(within(you).getByText(ALICE)).toBeTruthy();
        expect(within(you).getByRole('button', { name: 'Copy DID' })).toBeTruthy();
        expect(within(you).getByText(/name, picture and address .* are changed in your wallet/)).toBeTruthy();
        await waitFor(() => expect(within(you).getByText('Alice')).toBeTruthy());

        // The feed switcher, Edit feed and Notifications stay in the header.
        expect(screen.getByLabelText(/^Feed/)).toBeTruthy();
        expect(screen.getByRole('link', { name: 'Edit feed' })).toBeTruthy();
        expect(screen.getByRole('link', { name: /^Notifications/ })).toBeTruthy();

        await user.click(within(you).getByRole('button', { name: 'Sign out' }));
        expect(api.logout).toHaveBeenCalled();
        expect(await screen.findByRole('button', { name: 'Sign in with your wallet' })).toBeTruthy();
    });

    it('shows a visitor at its address what a visitor is shown at an address that needs a user', async () => {
        const { api } = services();

        atSettings();
        render(<App api={api} />);

        expect(await screen.findByRole('button', { name: 'Sign in with your wallet' })).toBeTruthy();
        expect(screen.queryByRole('heading', { name: 'Settings' })).toBeNull();
        expect(screen.queryByRole('link', { name: 'Settings' })).toBeNull();
        expect(api.preferences).not.toHaveBeenCalled();
    });

    it('says where the site publishes each kind, and asks for grants on the registries the user has none on', async () => {
        const link = 'archon://auth?grant=did:cid:bagaaieramore';
        const { api } = services({
            me: {
                ...granted,
                held: [{ did: 'did:cid:grant', registry: 'SOL:mainnet-beta' }, { did: 'did:cid:grant2', registry: 'ZEC:mainnet' }],
                preferred: { paper: 'BTC:mainnet', tag: 'SOL:mainnet-beta', reply: 'ZEC:mainnet', post: 'ETH:mainnet' },
                missing: { registries: ['BTC:mainnet'], link },
                awaiting: ['ETH:mainnet'],
            },
        });

        atSettings();
        render(<App api={api} />);
        const grant = await section('Your grant');
        const where = within(grant).getByRole('region', { name: 'Where this site publishes each kind' });

        expect(within(grant).getByText(/Each new post goes under your grant on the registry this site uses for its kind/)).toBeTruthy();
        expect([...where.querySelectorAll('dl > div')].map(each => each.textContent)).toStrictEqual([
            'PapersBTC:mainnet: you have no grant there, so these go under another of your grants',
            'Tags and reactionsSOL:mainnet-beta',
            'RepliesZEC:mainnet',
            'Posts and articlesETH:mainnet: your grant there is waiting to be anchored',
        ]);
        expect(within(where).getByText(/grant Memepool on BTC:mainnet too/)).toBeTruthy();
        expect(within(where).getByRole('img', { name: 'Grant request for more registries' })).toBeTruthy();
        expect(within(where).getByRole('button', { name: 'Copy grant link' })).toBeTruthy();

        // Approving in the wallet elsewhere is seen when the user checks again.
        vi.mocked(api.me).mockResolvedValue({ ...granted, preferred: { paper: 'BTC:mainnet' } });
        await userEvent.setup().click(within(where).getByRole('button', { name: 'Check again' }));
        await waitFor(() => expect(within(grant).getByText('BTC:mainnet')).toBeTruthy());
        expect(within(grant).queryByText(/you have no grant there/)).toBeNull();
        expect(within(grant).queryByRole('button', { name: 'Check again' })).toBeNull();
    });

    it('says nothing of where kinds are published on a site that prefers no registry', async () => {
        const { api } = services({ me: granted });

        atSettings();
        render(<App api={api} />);

        expect(within(await section('Your grant')).queryByRole('region', { name: 'Where this site publishes each kind' })).toBeNull();
    });

    it('keeps asking a user with no grant for one, there as everywhere, and says in the grant section that there is none', async () => {
        const { api } = services({ me: { did: ALICE, link: 'archon://auth?grant=did:cid:request' } });

        atSettings();
        render(<App api={api} />);

        expect(await screen.findByRole('button', { name: 'I have approved it' })).toBeTruthy();
        expect(within(await section('Your grant')).getByText(/no grant in force/)).toBeTruthy();
        expect(screen.queryByText(/Publishing on/)).toBeNull();
    });

    it('lists every feed with a link to its page, marks the current one, links a published one to its public address, and makes a new one', async () => {
        const { api, state } = services({ me: granted });

        state.feeds = [
            { did: 'did:cid:bagaaierahome', feed: homeOf([BOB]), version: 'v0' },
            { did: 'did:cid:bagaaieraquiet', feed: homeOf([], { title: 'Quiet', published: 'did:cid:bagaaierapublic' }), version: 'v0' },
        ];
        state.current = 'did:cid:bagaaierahome';
        atSettings();
        render(<App api={api} />);
        const user = userEvent.setup();
        const feeds = await section('Your feeds');

        await waitFor(() => expect(within(feeds).getByRole('link', { name: 'its public address' }).getAttribute('href')).toBe('/f/did:cid:bagaaierapublic'));
        expect(within(feeds).getByRole('link', { name: 'Home' }).getAttribute('href')).toBe('/feeds/did:cid:bagaaierahome');
        expect(within(feeds).getByRole('link', { name: 'Home' }).closest('li')!.textContent).toMatch(/\(current\)/);
        expect(within(feeds).getByRole('link', { name: 'Quiet' }).closest('li')!.textContent).not.toMatch(/\(current\)/);

        await user.click(within(feeds).getByRole('button', { name: 'New feed' }));
        await waitFor(() => expect(state.feeds).toHaveLength(3));
        expect(state.feeds[2].feed?.title).toBe('New feed');
        await waitFor(() => expect(window.location.pathname).toBe(`/feeds/${state.feeds[2].did}`));
    });

    it('applies the theme the user chooses at once, saves it, and keeps a copy that the page applies before it is painted', async () => {
        const { api, state } = services({ me: granted });

        atSettings();
        render(<App api={api} />);
        const user = userEvent.setup();
        const reading = await section('Reading');

        expect((within(reading).getByRole('radio', { name: 'System' }) as HTMLInputElement).checked).toBe(true);
        await user.click(within(reading).getByRole('radio', { name: 'Dark' }));
        expect(document.documentElement.dataset.theme).toBe('dark');
        expect(localStorage.getItem('memepool.theme')).toBe('dark');
        await waitFor(() => expect(state.preferences).toStrictEqual({ theme: 'dark' }));

        // The script in the page's head applies the copy before anything else runs.
        const head = readFileSync(join(process.cwd(), 'index.html'), 'utf8').match(/<script>([\s\S]*?)<\/script>/)![1];

        delete document.documentElement.dataset.theme;
        // jsdom runs no script in a page's markup, so the script is run as the browser would run it.
        // eslint-disable-next-line no-new-func
        new Function(head)();
        expect(document.documentElement.dataset.theme).toBe('dark');

        await user.click(within(reading).getByRole('radio', { name: 'System' }));
        expect(document.documentElement.dataset.theme).toBeUndefined();
        expect(localStorage.getItem('memepool.theme')).toBeNull();
        await waitFor(() => expect(state.preferences).toStrictEqual({}));
    });

    it('applies the theme the service keeps for the user when their pages are read, and the system\'s once they sign out', async () => {
        const { api, state } = services({ me: granted });

        state.preferences = { theme: 'light', kept: 'by the service' };
        render(<App api={api} />);

        await screen.findByRole('heading', { name: /Timeline/ });
        await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));
        expect(localStorage.getItem('memepool.theme')).toBe('light');

        await signOutFrom(userEvent.setup());
        await screen.findByRole('button', { name: 'Sign in with your wallet' });
        expect(document.documentElement.dataset.theme).toBeUndefined();
        expect(localStorage.getItem('memepool.theme')).toBeNull();
    });

    it('shows each change at once and sends them one at a time, each with only the key it changes', async () => {
        const { api, state } = services({ me: granted });
        const merge = vi.mocked(api.setPreferences).getMockImplementation()!;
        const sent: Preferences[] = [];
        let answer = () => undefined as void;

        vi.mocked(api.setPreferences).mockImplementation(async changes => {
            sent.push(changes);
            await new Promise<void>(go => { answer = go; });

            return merge(changes);
        });
        atSettings();
        render(<App api={api} />);
        const user = userEvent.setup();
        const reading = await section('Reading');
        const responses = within(reading).getByRole('checkbox', { name: 'Open a post showing only the responses to the version shown' }) as HTMLInputElement;

        expect(responses.checked).toBe(false);
        await user.click(within(reading).getByRole('radio', { name: 'Light' }));
        await user.click(responses);

        expect((within(reading).getByRole('radio', { name: 'Light' }) as HTMLInputElement).checked).toBe(true);
        expect(responses.checked).toBe(true);
        await waitFor(() => expect(sent).toStrictEqual([{ theme: 'light' }]));

        answer();
        await waitFor(() => expect(sent).toStrictEqual([{ theme: 'light' }, { onlyThisVersion: true }]));
        answer();
        await waitFor(() => expect(state.preferences).toStrictEqual({ theme: 'light', onlyThisVersion: true }));
        expect(responses.checked).toBe(true);
    });

    it('undoes a change the service did not save, and says so', async () => {
        const { api } = services({ me: granted });

        vi.mocked(api.setPreferences).mockRejectedValue(new ApiError(403, 'this site does not publish for you'));
        atSettings();
        render(<App api={api} />);
        const reading = await section('Reading');
        const responses = within(reading).getByRole('checkbox', { name: 'Open a post showing only the responses to the version shown' }) as HTMLInputElement;

        await userEvent.setup().click(responses);

        expect((await screen.findByRole('alert')).textContent).toBe('Your preference was not saved: this site does not publish for you');
        expect(responses.checked).toBe(false);
    });

    it('keeps the message when a change made before the failure is saved', async () => {
        const { api, state } = services({ me: granted });
        const saving = vi.mocked(api.setPreferences).getMockImplementation()!;
        let fail!: (error: Error) => void;

        vi.mocked(api.setPreferences).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
        atSettings();
        render(<App api={api} />);
        const reading = await section('Reading');
        const user = userEvent.setup();

        // Two changes, the second made while the first is still being saved.
        await user.click(within(reading).getByRole('checkbox', { name: 'Open a post showing only the responses to the version shown' }));
        await user.click(within(reading).getByRole('radio', { name: 'Light' }));
        vi.mocked(api.setPreferences).mockImplementation(saving);

        fail(new ApiError(502, 'the node did not answer'));
        await waitFor(() => expect(state.preferences).toStrictEqual({ theme: 'light' }));
        expect((await screen.findByRole('alert')).textContent).toBe('Your preference was not saved: the node did not answer');
    });

    it('lists what this browser keeps for the user, and stops showing one item or all without withdrawing anything', async () => {
        localStorage.setItem(`memepool.waiting.${ALICE}`, JSON.stringify([
            { did: 'did:cid:w1', text: 'A post that waits.' },
            { did: 'did:cid:w2', target: 'did:cid:x', text: 'A reply that waits.' },
        ]));
        localStorage.setItem(`memepool.responding.${ALICE}`, JSON.stringify([{ target: 'did:cid:bagaaieratarget', did: 'did:cid:boost1', boost: true }]));
        localStorage.setItem(`memepool.withdrawn.${ALICE}`, JSON.stringify(['did:cid:gone']));
        const { api } = services({ me: granted });

        atSettings();
        render(<App api={api} />);
        const user = userEvent.setup();
        const kept = await section('Pending actions');
        const stored = (key: string) => JSON.parse(localStorage.getItem(`memepool.${key}.${ALICE}`) ?? '[]') as unknown[];

        expect(within(kept).getByText(/It does not cancel or withdraw anything/)).toBeTruthy();
        expect(items(kept)).toStrictEqual(['Post: A post that waits.', 'Reply: A reply that waits.', 'Boost on did:cid:bagaaieratarget', 'Withdrawal of did:cid:gone']);

        await user.click(within(kept).getByRole('button', { name: 'Hide Post: A post that waits.' }));
        expect(items(kept)).toStrictEqual(['Reply: A reply that waits.', 'Boost on did:cid:bagaaieratarget', 'Withdrawal of did:cid:gone']);
        await waitFor(() => expect(stored('waiting')).toStrictEqual([{ did: 'did:cid:w2', target: 'did:cid:x', text: 'A reply that waits.' }]));

        await user.click(within(kept).getByRole('button', { name: 'Hide all' }));
        expect(within(kept).getByText('No pending actions.')).toBeTruthy();
        await waitFor(() => expect([stored('waiting'), stored('responding'), stored('withdrawn')]).toStrictEqual([[], [], []]));
        expect(api.withdraw).not.toHaveBeenCalled();
    });

    it('removes what the site keeps after a confirmation that says what goes and what stays, and ends signed out with this browser\'s keys for the user cleared', async () => {
        const { api, state } = services({ me: granted });

        state.preferences = { theme: 'dark' };
        localStorage.setItem(`memepool.waiting.${ALICE}`, JSON.stringify([{ did: 'did:cid:w1', text: 'Waits.' }]));
        localStorage.setItem(`memepool.seen.${ALICE}`, JSON.stringify({ seen: [] }));
        localStorage.setItem(`memepool.labellers.${ALICE}`, JSON.stringify({ added: [], removed: [] }));
        localStorage.setItem(`memepool.seen.${BOB}`, JSON.stringify({ seen: [] }));
        atSettings();
        render(<App api={api} />);
        const user = userEvent.setup();
        const remove = await section('Remove what this site keeps about you');

        await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
        await user.click(within(remove).getByRole('button', { name: 'Remove what this site keeps about you' }));

        const confirm = within(remove).getByRole('group', { name: 'Remove what this site keeps about you' });

        expect(confirm.textContent).toMatch(/Your feeds: Home/);
        expect(confirm.textContent).toMatch(/Your settings/);
        expect(confirm.textContent).toMatch(/notifications and timeline posts you have seen/);
        expect(confirm.textContent).toMatch(/does not touch what you published/);
        expect(confirm.textContent).toMatch(/your grant, which you revoke in your wallet/);
        expect(api.removeSettings).not.toHaveBeenCalled();

        await user.click(within(confirm).getByRole('button', { name: 'Remove' }));

        expect(await screen.findByRole('button', { name: 'Sign in with your wallet' })).toBeTruthy();
        expect(api.removeSettings).toHaveBeenCalledTimes(1);
        expect(api.logout).not.toHaveBeenCalled();
        expect(Object.keys(localStorage).filter(key => key.endsWith(ALICE))).toStrictEqual([]);
        expect(localStorage.getItem('memepool.theme')).toBeNull();
        expect(document.documentElement.dataset.theme).toBeUndefined();
        expect(localStorage.getItem(`memepool.seen.${BOB}`)).toBe(JSON.stringify({ seen: [] }));
    });

    it('does not offer removal while a feed is published, and lists each published feed with links', async () => {
        const { api, state } = services({ me: granted });

        state.feeds = [{ did: 'did:cid:bagaaierahome', feed: homeOf([], { published: 'did:cid:bagaaierapublic' }), version: 'v0' }];
        atSettings();
        render(<App api={api} />);
        const remove = await section('Remove what this site keeps about you');

        await waitFor(() => expect(within(remove).getByRole('link', { name: 'published feed' }).getAttribute('href')).toBe('/f/did:cid:bagaaierapublic'));
        expect(within(remove).getByRole('link', { name: 'Home' }).getAttribute('href')).toBe('/feeds/did:cid:bagaaierahome');
        expect(within(remove).queryByRole('button')).toBeNull();
    });

    it('lists the feeds the service says are published when it refuses, and removes nothing', async () => {
        const { api, state } = services({ me: granted });

        atSettings();
        render(<App api={api} />);
        const user = userEvent.setup();
        const remove = await section('Remove what this site keeps about you');

        await user.click(within(remove).getByRole('button', { name: 'Remove what this site keeps about you' }));
        // Published from another browser since this one read the feed, which gave it a new version.
        state.feeds[0] = { ...state.feeds[0], feed: { ...state.feeds[0].feed!, published: 'did:cid:bagaaierapublic' }, version: 'v9' };
        await user.click(within(remove).getByRole('button', { name: 'Remove' }));

        await waitFor(() => expect(within(remove).getByRole('link', { name: 'published feed' }).getAttribute('href')).toBe('/f/did:cid:bagaaierapublic'));
        expect(within(remove).queryByRole('button')).toBeNull();
        expect(screen.getByRole('link', { name: 'Settings' })).toBeTruthy();
        expect(state.feeds).toHaveLength(1);
    });
});

describe('the admin page', () => {
    const admin: Me = { ...granted, admin: true };

    describe('where each kind is published', () => {
        const choice = () => screen.findByRole('region', { name: 'Where each kind is published' });

        it('offers no preference or a registry the node supports for each kind, and saves the choice', async () => {
            const { api, state } = services({ me: admin });

            window.history.replaceState(null, '', '/admin');
            render(<App api={api} />);
            const user = userEvent.setup();
            const region = await choice();
            const papers = await within(region).findByLabelText('Papers') as HTMLSelectElement;

            expect(within(region).getAllByRole('combobox').map(each => each.id)).toStrictEqual(
                ['registry-post', 'registry-paper', 'registry-reply', 'registry-rating', 'registry-tag', 'registry-feed', 'registry-collection'],
            );
            expect([...papers.options].map(each => each.textContent)).toStrictEqual(['No preference', 'BTC:mainnet', 'SOL:mainnet-beta']);
            expect((within(region).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);

            await user.selectOptions(papers, 'BTC:mainnet');
            await user.selectOptions(within(region).getByLabelText('Tags and reactions'), 'SOL:mainnet-beta');
            await user.click(within(region).getByRole('button', { name: 'Save' }));

            await waitFor(() => expect(api.admin.setRegistries).toHaveBeenCalledWith({ paper: 'BTC:mainnet', tag: 'SOL:mainnet-beta' }));
            expect(await within(region).findByRole('status')).toBeTruthy();
            expect(state.adminRegistries.chosen).toStrictEqual({ paper: 'BTC:mainnet', tag: 'SOL:mainnet-beta' });

            // Undoing a change in another order is no change.
            await user.selectOptions(papers, '');
            await user.selectOptions(papers, 'BTC:mainnet');
            expect((within(region).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);

            // Back to no preference leaves the kind out.
            await user.selectOptions(papers, '');
            await user.click(within(region).getByRole('button', { name: 'Save' }));
            await waitFor(() => expect(api.admin.setRegistries).toHaveBeenLastCalledWith({ tag: 'SOL:mainnet-beta' }));
        });

        it('keeps showing what was saved when the service cannot be read again', async () => {
            const { api } = services({ me: admin });

            window.history.replaceState(null, '', '/admin');
            render(<App api={api} />);
            const user = userEvent.setup();
            const region = await choice();
            const papers = await within(region).findByLabelText('Papers') as HTMLSelectElement;

            vi.mocked(api.admin.registries).mockRejectedValue(new Error('the service did not answer'));
            await user.selectOptions(papers, 'BTC:mainnet');
            await user.click(within(region).getByRole('button', { name: 'Save' }));
            await within(region).findByRole('status');
            expect(await within(region).findByText('the service did not answer')).toBeTruthy();
            expect(papers.value).toBe('BTC:mainnet');

            // A later save keeps it.
            await user.selectOptions(within(region).getByLabelText('Replies'), 'SOL:mainnet-beta');
            await user.click(within(region).getByRole('button', { name: 'Save' }));
            await waitFor(() => expect(api.admin.setRegistries).toHaveBeenLastCalledWith({ paper: 'BTC:mainnet', reply: 'SOL:mainnet-beta' }));
        });

        it('shows a chosen registry the node no longer supports, and says why a save was refused', async () => {
            const { api, state } = services({ me: admin });

            state.adminRegistries.chosen = { paper: 'ZEC:mainnet' };
            vi.mocked(api.admin.setRegistries).mockRejectedValueOnce(new Error('this node does not support ZEC:mainnet'));
            window.history.replaceState(null, '', '/admin');
            render(<App api={api} />);
            const user = userEvent.setup();
            const region = await choice();
            const papers = await within(region).findByLabelText('Papers') as HTMLSelectElement;

            expect(papers.value).toBe('ZEC:mainnet');
            expect(papers.selectedOptions[0].textContent).toBe('ZEC:mainnet (not supported now)');

            await user.selectOptions(within(region).getByLabelText('Replies'), 'SOL:mainnet-beta');
            await user.click(within(region).getByRole('button', { name: 'Save' }));
            expect((await within(region).findByRole('alert')).textContent).toBe('this node does not support ZEC:mainnet');
            await user.click(within(region).getByRole('button', { name: 'Discard changes' }));
            expect((within(region).getByLabelText('Replies') as HTMLSelectElement).value).toBe('');
        });
    });

    const SITE_LIST = 'did:cid:bagaaierasitelist';
    const OTHER_LIST = 'did:cid:bagaaieraotherlist';
    const POST = 'did:cid:bagaaierapostpost';
    const atAdmin = () => window.history.replaceState(null, '', '/admin');
    const section = (name: string) => screen.getByRole('region', { name: new RegExp(`^${name}`) });
    // A site whose own list is applied and lists nobody yet.
    const applied = (state: ReturnType<typeof services>['state']) => {
        state.blocklists = { site: { did: SITE_LIST, applied: true, members: [] }, others: [] };
    };

    it('is linked from the header for an admin, and for nobody else', async () => {
        const { api } = services({ me: admin });
        render(<App api={api} />);

        expect((await screen.findByRole('link', { name: 'Admin' })).getAttribute('href')).toBe('/admin');
        cleanup();

        render(<App api={services({ me: granted }).api} />);
        await screen.findByRole('link', { name: /^Notifications/ });
        expect(screen.queryByRole('link', { name: 'Admin' })).toBeNull();
        cleanup();

        render(<App api={services().api} />);
        await screen.findByRole('button', { name: /sign in/i });
        expect(screen.queryByRole('link', { name: 'Admin' })).toBeNull();
    });

    it('opens from the header link', async () => {
        const { api } = services({ me: admin });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('link', { name: 'Admin' }));

        expect(await screen.findByRole('heading', { name: 'Admin', level: 2 })).toBeTruthy();
        expect(window.location.pathname).toBe('/admin');
    });

    it('tells a signed-in user who is not an admin that there is nothing for them there, and asks the service nothing', async () => {
        const { api } = services({ me: granted });
        atAdmin();
        render(<App api={api} />);

        expect(await screen.findByText('There is nothing for you at this address.')).toBeTruthy();
        expect(api.admin.status).not.toHaveBeenCalled();
        expect(api.admin.blocklists).not.toHaveBeenCalled();
    });

    it('shows a visitor what a visitor is shown at an address that names nothing, and asks the service nothing', async () => {
        const { api } = services();
        atAdmin();
        render(<App api={api} />);

        expect(await screen.findByRole('button', { name: /sign in/i })).toBeTruthy();
        expect(screen.queryByRole('heading', { name: 'Admin' })).toBeNull();
        expect(api.admin.status).not.toHaveBeenCalled();
    });

    it('shows the service\'s status and its recent failures', async () => {
        const { api, state } = services({ me: admin });
        state.adminStatus = {
            ...state.adminStatus,
            indexer: 'reading',
            failures: [{ time: '2026-11-21T12:00:00.000Z', method: 'DELETE', route: '/api/v1/objects/:did', status: 500 }],
        };
        atAdmin();
        render(<App api={api} />);

        await screen.findByText('/api/v1/objects/:did', { exact: false });
        const status = section('Status');

        expect(within(status).getByText(/Still reading the node for the first time/)).toBeTruthy();
        expect(within(status).getByText('did:cid:bagaaieraservice')).toBeTruthy();
        expect(within(status).getByText('BTC:mainnet')).toBeTruthy();
        expect(within(status).getByText('0.16.0 (abcdef0)')).toBeTruthy();
        expect(within(status).getByText('DELETE /api/v1/objects/:did')).toBeTruthy();
    });

    it('shows the site\'s settings with the variable behind each, and links the default feed to its page', async () => {
        const { api, state } = services({ me: admin });
        state.adminSettings = {
            feed: 'did:cid:bagaaierasitefeed', featured: [BOB], labellers: [], blocklists: [OTHER_LIST], publicURL: 'https://node.example/memepool', walletURL: '',
        };
        state.people[BOB] = { name: 'Bob' };
        atAdmin();
        render(<App api={api} />);

        await waitFor(() => expect(within(section('Site settings')).getByText('ARCHON_MEMEPOOL_FEED')).toBeTruthy());
        const settings = section('Site settings');

        expect(within(settings).getByText(/an environment variable that the service reads when it starts/)).toBeTruthy();
        expect(settings.querySelector('a[href="/f/did:cid:bagaaierasitefeed"]')).toBeTruthy();
        expect(await within(settings).findByText('Bob')).toBeTruthy();
        expect(within(settings).getByText('https://node.example/memepool')).toBeTruthy();
        // The labellers and the web wallet are not set.
        expect(within(settings).getAllByText('Not set')).toHaveLength(2);
        for (const variable of ['ARCHON_MEMEPOOL_FEATURED', 'ARCHON_MEMEPOOL_LABELLERS', 'ARCHON_MEMEPLEX_BLOCKLISTS', 'ARCHON_MEMEPOOL_PUBLIC_URL', 'ARCHON_MEMEPOOL_WALLET_URL']) {
            expect(within(settings).getByText(variable)).toBeTruthy();
        }
    });

    it('shows how much the site is used, and what each number covers', async () => {
        const { api, state } = services({ me: admin });
        state.adminUse = { vaults: 12, uploads: { stored: 7, users: 3, atLimit: 1, perUser: 30 }, wallet: { bytes: 3 * 1024 * 1024, aliases: 14 } };
        atAdmin();
        render(<App api={api} />);

        await waitFor(() => expect(within(section('Use')).getByText('12')).toBeTruthy());
        const use = section('Use');

        expect(within(use).getByText(/7 images and files stored for 3 users; 1 user has reached the hourly limit/)).toBeTruthy();
        expect(within(use).getByText(/Each user may try 30 uploads in an hour, and a failed upload counts against that limit but not as stored/)).toBeTruthy();
        expect(within(use).getByText('3.0 MB, 14 aliases')).toBeTruthy();
    });

    it('lists the sessions and ends another user\'s', async () => {
        const { api, state } = services({ me: admin });
        state.people[BOB] = { name: 'Bob' };
        state.sessions = [
            { id: 'own', did: ALICE, started: '2026-11-21T12:00:00.000Z', used: '2026-11-21T12:05:00.000Z', current: true },
            { id: 'bobs', did: BOB, started: '2026-11-21T11:00:00.000Z', used: '2026-11-21T11:30:00.000Z', current: false },
        ];
        atAdmin();
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: `End the session of ${BOB}` }));

        expect(api.admin.endSession).toHaveBeenCalledWith('bobs');
        await waitFor(() => expect(within(section('Signed in')).queryByText('Bob')).toBeNull());
        expect(within(section('Signed in')).getByText('(you)', { exact: false })).toBeTruthy();
        expect(api.logout).not.toHaveBeenCalled();
    });

    it('signs the admin out when they end their own session', async () => {
        const { api, state } = services({ me: admin });
        state.sessions = [{ id: 'own', did: ALICE, started: '2026-11-21T12:00:00.000Z', used: '2026-11-21T12:05:00.000Z', current: true }];
        atAdmin();
        render(<App api={api} />);
        const user = userEvent.setup();

        document.documentElement.dataset.theme = 'dark';
        await storeDrafts([{ reader: ALICE, key: 'post', current: { fields: { text: 'Mine' }, revision: 'r1', updated: '2026-12-08T00:00:00.000Z' }, others: [] }]);
        await user.click(await screen.findByRole('button', { name: 'End your session' }));
        // A draft in this browser is not left in it without the admin's word.
        await user.click(await screen.findByRole('button', { name: 'Discard them' }));

        expect(await screen.findByRole('button', { name: /sign in/i })).toBeTruthy();
        expect(await readDrafts(ALICE)).toStrictEqual({});
        expect(screen.queryByRole('link', { name: 'Admin' })).toBeNull();
        // Signed out as Sign out does it, in the system's theme.
        expect(document.documentElement.dataset.theme).toBeUndefined();
        expect(api.logout).not.toHaveBeenCalled();
    });

    it('creates the site\'s block list where none of the configured lists is the service\'s, and says it is not applied yet', async () => {
        const { api, state } = services({ me: admin });
        state.blocklists = { site: null, others: [{ did: OTHER_LIST, owner: BOB, members: 2 }] };
        state.people[BOB] = { name: 'Bob' };
        atAdmin();
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Create this site\'s block list' }));

        const blocked = section('Blocked on this site');

        expect(await within(blocked).findByText(SITE_LIST)).toBeTruthy();
        expect(within(blocked).getByText(/It is not applied yet\. Add its DID to ARCHON_MEMEPLEX_BLOCKLISTS/)).toBeTruthy();
        // The other list is shown with its owner, and cannot be changed here.
        expect(within(blocked).getByText('2 members')).toBeTruthy();
        expect(within(blocked).getByText('Bob')).toBeTruthy();
        expect(within(blocked).queryByRole('button', { name: /Unblock/ })).toBeNull();
    });

    it('reads the block lists again on Refresh, after a first read that failed and after another admin\'s change', async () => {
        const { api, state } = services({ me: admin });
        applied(state);
        vi.mocked(api.admin.blocklists).mockRejectedValueOnce(new ApiError(502, 'the node did not answer'));
        atAdmin();
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('the node did not answer');
        expect(within(section('Blocked on this site')).getByText('the node did not answer')).toBeTruthy();
        await user.click(within(section('Blocked on this site')).getByRole('button', { name: 'Refresh' }));
        expect(await screen.findByText(/It is applied\./)).toBeTruthy();

        state.blocklists = { ...state.blocklists, site: { ...state.blocklists.site!, members: [{ did: POST, kind: 'asset' }] } };
        await user.click(within(section('Blocked on this site')).getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(section('Blocked on this site').querySelector(`a[href="/p/${POST}"]`)).toBeTruthy());
    });

    it('blocks a DID that is entered, lists it, and unblocks it', async () => {
        const { api, state } = services({ me: admin });
        applied(state);
        state.people[BOB] = { name: 'Bob' };
        atAdmin();
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByText(/It is applied\. A change takes effect here within a minute/)).toBeTruthy();
        await user.type(screen.getByRole('textbox', { name: 'DID to block' }), 'not a DID');
        await user.click(screen.getByRole('button', { name: 'Block' }));
        expect(screen.getByRole('alert').textContent).toBe('Enter the DID of an author or a publication.');
        expect(api.admin.block).not.toHaveBeenCalled();

        await user.clear(screen.getByRole('textbox', { name: 'DID to block' }));
        await user.type(screen.getByRole('textbox', { name: 'DID to block' }), BOB);
        await user.click(screen.getByRole('button', { name: 'Block' }));
        await user.type(screen.getByRole('textbox', { name: 'DID to block' }), POST);
        await user.click(screen.getByRole('button', { name: 'Block' }));

        const blocked = section('Blocked on this site');

        // An identity is shown as one, and an asset as a link to its publication.
        expect(await within(blocked).findByText('Bob')).toBeTruthy();
        expect(await waitFor(() => blocked.querySelector(`a[href="/p/${POST}"]`))).toBeTruthy();
        expect(api.admin.block).toHaveBeenCalledWith(BOB);

        await user.click(within(blocked).getByRole('button', { name: `Unblock ${BOB}` }));
        await waitFor(() => expect(within(blocked).queryByText('Bob')).toBeNull());
        expect(api.admin.unblock).toHaveBeenCalledWith(BOB);
    });

    it('offers an admin Block on this site on an author\'s page where the site\'s list is applied, and Unblock once they are on it', async () => {
        const { api, state } = services({ me: admin });
        applied(state);
        window.history.replaceState(null, '', `/a/${BOB}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Block on this site' }));
        expect(api.admin.block).toHaveBeenCalledWith(BOB);
        await user.click(await screen.findByRole('button', { name: 'Unblock on this site' }));
        expect(api.admin.unblock).toHaveBeenCalledWith(BOB);
        expect(await screen.findByRole('button', { name: 'Block on this site' })).toBeTruthy();
    });

    it('offers no site blocking on an author\'s page where the site\'s list is not applied, or to a user who is not an admin', async () => {
        const made = services({ me: admin });
        made.state.blocklists = { site: { did: SITE_LIST, applied: false, members: [] }, others: [] };
        window.history.replaceState(null, '', `/a/${BOB}`);
        render(<App api={made.api} />);

        await waitFor(() => expect(made.api.admin.blocklists).toHaveBeenCalled());
        await screen.findByRole('button', { name: 'Copy DID' });
        expect(screen.queryByRole('button', { name: 'Block on this site' })).toBeNull();
        cleanup();

        const other = services({ me: granted });
        applied(other.state);
        window.history.replaceState(null, '', `/a/${BOB}`);
        render(<App api={other.api} />);

        await screen.findByRole('button', { name: 'Copy DID' });
        expect(screen.queryByRole('button', { name: 'Block on this site' })).toBeNull();
        expect(other.api.admin.blocklists).not.toHaveBeenCalled();
    });

    it('offers an admin Block on this site in the menu of an open post where the list is applied, and not on their own post', async () => {
        const { api, state } = services({ me: admin });
        applied(state);
        state.known[POST] = post(POST, BOB, 'From Bob.');
        state.known['did:cid:mine'] = post('did:cid:mine', ALICE, 'From Alice.');
        window.history.replaceState(null, '', `/p/${POST}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await waitFor(() => expect(api.admin.blocklists).toHaveBeenCalled());
        await choose(user, 'Block on this site');
        expect(api.admin.block).toHaveBeenCalledWith(BOB);
        expect(await screen.findByRole('status')).toHaveTextContent('Blocked on this site');
        await choose(user, 'Unblock on this site');
        expect(api.admin.unblock).toHaveBeenCalledWith(BOB);
        cleanup();

        window.history.replaceState(null, '', '/p/did:cid:mine');
        render(<App api={api} />);
        await screen.findByText('From Alice.');
        expect(await offered(userEvent.setup())).not.toContain('Block on this site');
    });

    it('offers no site blocking in a post\'s menu to a user who is not an admin', async () => {
        const { api, state } = services({ me: granted });
        applied(state);
        state.known[POST] = post(POST, BOB, 'From Bob.');
        window.history.replaceState(null, '', `/p/${POST}`);
        render(<App api={api} />);

        await screen.findByText('From Bob.');
        expect(await offered(userEvent.setup())).not.toContain('Block on this site');
    });
});

describe('moving publications', () => {
    const OTHER = 'did:cid:bagaaieraotherclientotherclientotherclientotherclientother';
    const OTHER_GRANT = 'did:cid:bagaaieraothergrant';
    const section = () => screen.findByRole('region', { name: 'Move my publications' });
    const atSettings = () => window.history.replaceState(null, '', '/settings');
    const dids = (count: number) => Array.from({ length: count }, (_, at) => `did:cid:bagaaieraobject${at}`);
    const movedKept = () => JSON.parse(localStorage.getItem(`memepool.moved.${ALICE}`) ?? '[]') as { did: string; to: string; where: string }[];

    it('lists where the user can move what the site holds, with another site\'s stated address as its claim, and moves everything in steps after a confirmation', async () => {
        const { api, state } = services({ me: granted });
        const all = dids(25);

        state.moves = {
            held: 26,
            destinations: [
                { to: 'own', objects: all, left: [{ did: 'did:cid:bagaaierafeed', reason: 'feed' }] },
                { to: OTHER_GRANT, client: OTHER, site: 'https://other.example/pool', registry: 'BTC:mainnet', objects: all, left: [{ did: 'did:cid:bagaaierafeed', reason: 'feed' }] },
            ],
        };
        atSettings();
        render(<App api={api} />);
        const user = userEvent.setup();
        const move = await section();

        expect(await within(move).findByText(/This site holds 26 publications of yours/)).toBeTruthy();
        const other = within(move).getByRole('radio', { name: /Another site you have granted/ });
        const label = other.closest('label')!;

        expect(label.textContent).toContain(short(OTHER));
        expect(label.textContent).toContain('Says it is at https://other.example/pool');
        expect(label.textContent).toContain('25 publications to move');
        const link = within(label).getByRole('link', { name: 'https://other.example/pool' });

        expect(link.getAttribute('href')).toBe('https://other.example/pool');
        expect(link.getAttribute('rel')).toBe('noopener noreferrer');
        expect(within(move).getAllByText(/Published feeds stay at this site/)).toHaveLength(2);

        // Nothing moves until a destination is chosen and the move confirmed.
        expect(within(move).getByRole('button', { name: 'Move…' })).toBeDisabled();
        await user.click(other);
        await user.click(within(move).getByRole('button', { name: 'Move…' }));
        const confirm = within(move).getByRole('group', { name: 'Confirm the move' });

        expect(confirm.textContent).toContain(`Move 25 publications to another site you have granted, ${short(OTHER)}?`);
        expect(confirm.textContent).toContain('That site can then edit and withdraw them. This site cannot.');
        expect(api.move).not.toHaveBeenCalled();
        await user.click(within(confirm).getByRole('button', { name: 'Move' }));

        expect(await within(move).findByText(`Moved 25 publications to another site you have granted, ${short(OTHER)}. Each move waits to be anchored.`)).toBeTruthy();
        expect(state.moved).toStrictEqual([{ to: OTHER_GRANT, dids: all.slice(0, 20) }, { to: OTHER_GRANT, dids: all.slice(20) }]);
        expect(within(move).getByText(/it is a published feed, which stays at this site/)).toBeTruthy();

        // Each is a pending action of the user's, kept in this browser.
        expect(movedKept().map(each => each.did)).toStrictEqual(all);
        const kept = await screen.findByRole('region', { name: 'Pending actions' });

        expect(within(kept).getByText(`Move of ${short(all[0])} to another site you have granted, ${short(OTHER)}`, { exact: false })).toBeTruthy();
        // And the section, read again, has nothing more to move there.
        await waitFor(() => expect(within(move).getByRole('radio', { name: /Another site you have granted/ }).closest('label')!.textContent).toContain('nothing to move'));
    });

    it('says what was not moved and why, and moves what is left when run again', async () => {
        const { api, state } = services({ me: granted });
        const all = dids(3);

        state.moves = { held: 3, destinations: [{ to: 'own', objects: all, left: [] }] };
        state.notMoved = { [all[1]]: 'failed', [all[2]]: 'not-held' };
        atSettings();
        render(<App api={api} />);
        const user = userEvent.setup();
        const move = await section();

        await user.click(await within(move).findByRole('radio', { name: /Your own key/ }));
        await user.click(within(move).getByRole('button', { name: 'Move…' }));
        expect(within(move).getByRole('group', { name: 'Confirm the move' }).textContent).toContain('Only your wallet can then edit or withdraw them. This site cannot.');
        await user.click(within(move).getByRole('button', { name: 'Move' }));

        expect(await within(move).findByText('Moved 1 publication to your own key. Each move waits to be anchored.')).toBeTruthy();
        expect(within(move).getByText(/the node did not take the move; move again to try once more/)).toBeTruthy();
        expect(within(move).getByText(/this site does not hold it for you/)).toBeTruthy();

        // Asked again, the service moves what failed the first time.
        state.notMoved = {};
        await user.click(await within(move).findByRole('radio', { name: /Your own key/ }));
        await user.click(within(move).getByRole('button', { name: 'Move…' }));
        await user.click(within(move).getByRole('button', { name: 'Move' }));
        expect(await within(move).findByText('Moved 2 publications to your own key. Each move waits to be anchored.')).toBeTruthy();
        expect(state.moved[state.moved.length - 1]).toStrictEqual({ to: 'own', dids: all.slice(1) });
    });

    it('stops where a request fails, says so, and keeps what moved before it', async () => {
        const { api, state } = services({ me: granted });
        const all = dids(25);

        state.moves = { held: 25, destinations: [{ to: 'own', objects: all, left: [] }] };
        vi.mocked(api.move).mockResolvedValueOnce(all.slice(0, 20).map(did => ({ did, moved: true }))).mockRejectedValueOnce(new ApiError(502, 'the node could not be read'));
        atSettings();
        render(<App api={api} />);
        const user = userEvent.setup();
        const move = await section();

        await user.click(await within(move).findByRole('radio', { name: /Your own key/ }));
        await user.click(within(move).getByRole('button', { name: 'Move…' }));
        await user.click(within(move).getByRole('button', { name: 'Move' }));

        expect(await within(move).findByText(/Moving stopped: the node could not be read. Move again to continue with what is left./)).toBeTruthy();
        expect(within(move).getByText('Moved 20 publications to your own key. Each move waits to be anchored.')).toBeTruthy();
        expect(movedKept()).toHaveLength(20);
    });

    it('offers to move the user\'s own post from its menu, shows it as moving from then on, and stops offering to edit or withdraw it', async () => {
        const mine = under(post('did:cid:bagaaieramine', ALICE, 'Mine.'), 'did:cid:grant');
        const { api, state } = services({ me: granted, timeline: [mine] });

        state.known[mine.did!] = mine;
        state.moves = {
            held: 2,
            destinations: [
                { to: 'own', objects: [mine.did!, 'did:cid:bagaaieraanother'], left: [] },
                { to: OTHER_GRANT, client: OTHER, registry: 'BTC:mainnet', objects: [mine.did!, 'did:cid:bagaaieraanother'], left: [] },
            ],
        };
        window.history.replaceState(null, '', `/p/${mine.did}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('Mine.');
        await screen.findByRole('button', { name: 'Edit' });
        expect(await offered(user)).toStrictEqual(expect.arrayContaining(['Withdraw', 'Move…']));
        await choose(user, 'Move…');

        const move = await screen.findByRole('region', { name: 'Move this publication' });

        expect(api.moves).toHaveBeenLastCalledWith(mine.did);
        // Of this one post: one to move to each destination, with no address stated by the other site.
        expect(within(move).getByRole('radio', { name: /Another site you have granted/ }).closest('label')!.textContent).toContain('1 publication to move');
        expect(within(move).queryByText(/Says it is at/)).toBeNull();
        await user.click(within(move).getByRole('radio', { name: /Your own key/ }));
        await user.click(within(move).getByRole('button', { name: 'Move…' }));
        await user.click(within(move).getByRole('button', { name: 'Move' }));

        expect(state.moved).toStrictEqual([{ to: 'own', dids: [mine.did] }]);
        const note = await screen.findByText('Moving to your own key.');

        expect(note.getAttribute('title')).toBe('Waiting to be anchored');
        expect(screen.queryByRole('region', { name: 'Move this publication' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
        expect(await offered(user)).not.toContain('Withdraw');
        expect(await offered(user)).not.toContain('Move…');
        expect(movedKept()).toStrictEqual([{ did: mine.did, to: 'own', where: 'your own key' }]);
    });

    it('says so where the site does not hold the post, and offers no move of another author\'s post', async () => {
        const mine = under(post('did:cid:bagaaieramine', ALICE, 'Mine, elsewhere.'), 'did:cid:elsewhere');
        const { api, state } = services({ me: granted });

        state.known[mine.did!] = mine;
        state.known['did:cid:bagaaierabobs'] = post('did:cid:bagaaierabobs', BOB, 'Bob\'s.');
        window.history.replaceState(null, '', `/p/${mine.did}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('Mine, elsewhere.');
        await choose(user, 'Move…');
        expect(await screen.findByText('This site does not hold this publication for you, so it cannot move it.')).toBeTruthy();
        expect(api.move).not.toHaveBeenCalled();
        cleanup();

        window.history.replaceState(null, '', '/p/did:cid:bagaaierabobs');
        render(<App api={api} />);
        await screen.findByText('Bob\'s.');
        expect(await offered(userEvent.setup())).not.toContain('Move…');
    });

    it('keeps a move as pending until the indexer shows the object where it was moved, offering no withdrawal of it until then', async () => {
        const mine = under(post('did:cid:bagaaieramine', ALICE, 'Mine.'), 'did:cid:grant');
        // The user's grant allows no post, so the post cannot be continued here once it is held elsewhere.
        const { api, state } = services({ me: { ...granted, actions: ['memeplex:reply'] }, timeline: [mine] });

        state.known[mine.did!] = mine;
        localStorage.setItem(`memepool.moved.${ALICE}`, JSON.stringify([{ did: mine.did, to: OTHER_GRANT, where: 'another site you have granted' }]));
        window.history.replaceState(null, '', `/p/${mine.did}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByText('Moving to another site you have granted.')).toBeTruthy();
        expect(await offered(user)).not.toContain('Withdraw');
        expect(movedKept()).toHaveLength(1);

        // The indexer shows it under the grant it was moved to: the move is done.
        state.known[mine.did!] = under(mine, OTHER_GRANT);
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(movedKept()).toStrictEqual([]));
        expect(screen.queryByText('Moving to another site you have granted.')).toBeNull();
        // The open post is the other site's: nothing here offers to change it.
        expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
        expect(await offered(user)).not.toContain('Withdraw');
    });

    it('offers to change a post again once the indexer shows it moved from a grant that ended to the user\'s grant in force', async () => {
        const ended = under(post('did:cid:bagaaieramine', ALICE, 'Mine.'), 'did:cid:ended');
        const { api, state } = services({ me: granted, timeline: [ended] });

        state.known[ended.did!] = ended;
        localStorage.setItem(`memepool.moved.${ALICE}`, JSON.stringify([{ did: ended.did, to: 'did:cid:grant', where: 'your grant to this site in force' }]));
        window.history.replaceState(null, '', `/p/${ended.did}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByText('Moving to your grant to this site in force.')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();

        state.known[ended.did!] = under(ended, 'did:cid:grant');
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(movedKept()).toStrictEqual([]));
        expect(await screen.findByRole('button', { name: 'Edit' })).toBeTruthy();
        expect(await offered(user)).toContain('Withdraw');
    });

    it('closes an editor that is open when the post is moved from its menu', async () => {
        const mine = under(post('did:cid:bagaaieramine', ALICE, 'Mine.'), 'did:cid:grant');
        const { api, state } = services({ me: granted, timeline: [mine] });

        state.known[mine.did!] = mine;
        state.moves = { held: 1, destinations: [{ to: 'own', objects: [mine.did!], left: [] }] };
        window.history.replaceState(null, '', `/p/${mine.did}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        expect(screen.getByLabelText('Edit')).toBeTruthy();
        await choose(user, 'Move…');
        const move = await screen.findByRole('region', { name: 'Move this publication' });

        await user.click(await within(move).findByRole('radio', { name: /Your own key/ }));
        await user.click(within(move).getByRole('button', { name: 'Move…' }));
        await user.click(within(move).getByRole('button', { name: 'Move' }));

        expect(await screen.findByText('Moving to your own key.')).toBeTruthy();
        expect(screen.queryByLabelText('Edit')).toBeNull();
        expect(api.edit).not.toHaveBeenCalled();
    });

    it('closes an editor that is open when another tab moves the post', async () => {
        const mine = under(post('did:cid:bagaaieramine', ALICE, 'Mine.'), 'did:cid:grant');
        const { api, state } = services({ me: granted, timeline: [mine] });
        const key = `memepool.moved.${ALICE}`;
        const entries = JSON.stringify([{ did: mine.did, to: 'own', where: 'your own key' }]);

        state.known[mine.did!] = mine;
        window.history.replaceState(null, '', `/p/${mine.did}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        expect(screen.getByLabelText('Edit')).toBeTruthy();
        localStorage.setItem(key, entries);
        fireEvent(window, new StorageEvent('storage', { key, newValue: entries }));

        expect(await screen.findByText('Moving to your own key.')).toBeTruthy();
        expect(screen.queryByLabelText('Edit')).toBeNull();
    });

    it('offers no undoing of a pending boost in the timeline while it is being moved', async () => {
        const target = post('did:cid:bagaaieratarget', BOB, 'Boosted.');
        const boost = { target: target.did, did: 'did:cid:bagaaieraboost', boost: true };
        const shown = async () => {
            const { api, state } = services({ me: granted });

            state.known[target.did!] = target;
            render(<App api={api} />);
            await waitFor(() => expect(document.querySelector('article.boost')).not.toBeNull());
        };

        localStorage.setItem(`memepool.responding.${ALICE}`, JSON.stringify([boost]));
        await shown();
        expect(await screen.findByRole('button', { name: 'Undo boost' })).toBeTruthy();
        cleanup();

        localStorage.setItem(`memepool.moved.${ALICE}`, JSON.stringify([{ did: boost.did, to: 'own', where: 'your own key' }]));
        await shown();
        expect(screen.queryByRole('button', { name: 'Undo boost' })).toBeNull();
    });

    it('asks whether the moves have arrived once a move of several parts ends, a few at a time', async () => {
        const { api, state } = services({ me: granted });
        const all = dids(45);
        const asked = new Set(all);
        let reads = 0;
        let reading = 0;
        let most = 0;

        state.moves = { held: 45, destinations: [{ to: 'own', objects: all, left: [] }] };
        vi.mocked(api.publication).mockImplementation(async did => {
            if (asked.has(did)) {
                reads += 1;
                reading += 1;
                most = Math.max(most, reading);
                await new Promise(resolve => setTimeout(resolve, 5));
                reading -= 1;
            }

            return state.known[did];
        });
        atSettings();
        render(<App api={api} />);
        const user = userEvent.setup();
        const move = await section();

        await user.click(await within(move).findByRole('radio', { name: /Your own key/ }));
        await user.click(within(move).getByRole('button', { name: 'Move…' }));
        await user.click(within(move).getByRole('button', { name: 'Move' }));
        expect(await within(move).findByText('Moved 45 publications to your own key. Each move waits to be anchored.')).toBeTruthy();
        expect(state.moved).toHaveLength(3);

        await waitFor(() => expect(reads).toBe(45));
        await new Promise(resolve => setTimeout(resolve, 50));
        expect(reads).toBe(45);
        expect(most).toBeLessThanOrEqual(4);
    });

    it('says why what no move can take is not offered', async () => {
        const { api, state } = services({ me: granted });

        state.moves = {
            held: 3,
            destinations: [{
                to: 'own', objects: [],
                left: [{ did: 'did:cid:bagaaieraone', reason: 'unpublished' }, { did: 'did:cid:bagaaieratwo', reason: 'unattributed' }, { did: 'did:cid:bagaaierathree', reason: 'unattributed' }],
            }],
        };
        atSettings();
        render(<App api={api} />);
        const move = await section();

        expect(await within(move).findByText('1 publication will never be published, so it cannot move.')).toBeTruthy();
        expect(within(move).getByText('2 publications have latest versions that will never count, so a move would not count either.')).toBeTruthy();
    });

    it('reads the open post again before offering to change it, when another tab sees its move arrive', async () => {
        const mine = under(post('did:cid:bagaaieramine', ALICE, 'Mine.'), 'did:cid:grant');
        // The user's grant allows no post, so the post cannot be continued here once it is held elsewhere.
        const { api, state } = services({ me: { ...granted, actions: ['memeplex:reply'] }, timeline: [mine] });
        const key = `memepool.moved.${ALICE}`;

        state.known[mine.did!] = mine;
        localStorage.setItem(key, JSON.stringify([{ did: mine.did, to: OTHER_GRANT, where: 'another site you have granted' }]));
        window.history.replaceState(null, '', `/p/${mine.did}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(await screen.findByText('Moving to another site you have granted.')).toBeTruthy();
        state.known[mine.did!] = under(mine, OTHER_GRANT);
        localStorage.setItem(key, '[]');
        fireEvent(window, new StorageEvent('storage', { key, newValue: '[]' }));

        await waitFor(() => expect(screen.queryByText('Moving to another site you have granted.')).toBeNull());
        expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
        expect(await offered(user)).not.toContain('Withdraw');
    });

    it('reads the responses again before offering to take back a tag of the user\'s whose move arrives', async () => {
        const target = post('did:cid:bagaaieratarget', BOB, 'Liked.');
        const like = 'did:cid:bagaaieralike';
        const tagged = (grant: string) => ({ boosts: [], tags: [{ tag: '❤️', authors: [ALICE], applied: [{ did: like, author: ALICE, grant }] }] }) as Responses;
        const { api, state } = services({ me: granted });

        state.known[target.did!] = target;
        state.responses = tagged('did:cid:grant');
        localStorage.setItem(`memepool.moved.${ALICE}`, JSON.stringify([{ did: like, to: OTHER_GRANT, where: 'another site you have granted' }]));
        window.history.replaceState(null, '', `/p/${target.did}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('Liked.');
        await screen.findByRole('button', { name: /Like, 1/ });
        expect(screen.queryByRole('button', { name: /^Unlike/ })).toBeNull();

        // The indexer shows the tag under the grant it was moved to.
        state.known[like] = under(post(like, ALICE, ''), OTHER_GRANT);
        state.responses = tagged(OTHER_GRANT);
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(movedKept()).toStrictEqual([]));
        // Read again, the tag is held elsewhere: taking it back continues it here, which the user is asked about first.
        await waitFor(() => expect(vi.mocked(api.responses).mock.calls.length).toBeGreaterThan(1));
        await user.click(await screen.findByRole('button', { name: /^Unlike/ }));
        expect(await screen.findByRole('alertdialog', { name: 'Take this back' })).toBeTruthy();
        expect(api.withdraw).not.toHaveBeenCalled();
    });
});

describe('relations between publications', () => {
    const CAROL = 'did:cid:bagaaieracarolcarolcarolcarolcarolcarolcarolcarolcarolcaro';
    const ORIGINAL = 'did:cid:bagaaieraoriginal';
    const go = (path: string) => window.history.replaceState(null, '', `/${path}`);
    // Bob's article, edited once: `o1` is its first version and `o2` the one it shows.
    const original = (more: Partial<Publication> = {}): Publication => ({
        state: 'published',
        did: ORIGINAL,
        current: 1,
        versions: [
            { opid: 'o1', type: 'create', outcome: 'attributed', position: { block: 1, time: '2026-11-21T12:00:00Z' } },
            { opid: 'o2', type: 'update', outcome: 'attributed', position: { block: 2, time: '2026-11-22T12:00:00Z' } },
        ],
        memeplex: { kind: 'post', author: BOB, title: 'On Anchors', text: 'Anchors, as they are.' },
        ...more,
    });
    // A post that states these relations.
    const stating = (did: string, author: string, text: string, relations: { relation: string; target: string; targetVersion: string }[], more: Partial<Publication> = {}) =>
        post(did, author, text, { memeplex: { kind: 'post', author, text, relations }, ...more });
    const lines = () => [...document.querySelectorAll('.relation')].filter(each => !each.closest('[hidden]')).map(each => each.textContent);

    function reading(timeline: Publication[], me: Me = granted) {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB, CAROL]));
        const made = services({ me, timeline });

        made.state.known[ORIGINAL] = original();
        made.state.revisions[`${ORIGINAL} o1`] = original({ current: 0, memeplex: { kind: 'post', author: BOB, title: 'On Anchors', text: 'Anchors, as they were.' } });
        made.state.revisions[`${ORIGINAL} o2`] = original();
        for (const each of timeline) {
            made.state.known[each.did!] = each;
        }

        return made;
    }

    it('says in plain words what each relation of a listed publication states, on one line, with a link to what it names', async () => {
        const targets = ['a', 'b', 'c', 'd', 'e'].map(letter => post(`did:cid:bagaaiera${letter}`, BOB, `Target ${letter}.`, {
            memeplex: { kind: 'post', author: BOB, title: `Title ${letter.toUpperCase()}`, text: '' },
        }));
        const all = stating('did:cid:bagaaieraall', CAROL, 'States all five.', ['translation-of', 'corrects', 'retracts', 'uses', 'part-of']
            .map((relation, index) => ({ relation, target: targets[index].did!, targetVersion: targets[index].versions[0].opid! })));
        const { api, state } = reading([all]);

        for (const each of targets) {
            state.known[each.did!] = each;
        }
        render(<App api={api} />);

        await waitFor(() => expect(lines()).toStrictEqual(['Translation of Title A; Corrects Title B; Retracts Title C; Uses Title D; Part of Title E']));
        expect(screen.getByRole('link', { name: 'Title A' }).getAttribute('href')).toBe('/p/did:cid:bagaaieraa');
    });

    it('names what a relation is to by its short DID where it has no title or cannot be read', async () => {
        const unknown = 'did:cid:bagaaieranobodyknowsthisoneatallnobodyknowsthisone';
        const { api } = reading([stating('did:cid:bagaaierauses', CAROL, 'Uses something.', [{ relation: 'uses', target: unknown, targetVersion: 'bafyx' }])]);

        render(<App api={api} />);

        await waitFor(() => expect(lines()).toStrictEqual([`Uses ${short(unknown)}`]));
    });

    it('opens what a relation names at the version it names where that is an earlier one, and at its latest otherwise', async () => {
        const corrects = stating('did:cid:bagaaieracorrects', CAROL, 'A correction.', [{ relation: 'corrects', target: ORIGINAL, targetVersion: 'o1' }]);
        const translates = stating('did:cid:bagaaieratranslates', CAROL, 'Une traduction.', [{ relation: 'translation-of', target: ORIGINAL, targetVersion: 'o2' }]);
        const { api } = reading([corrects, translates]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('A correction.')).closest('article')!);
        await waitFor(() => expect(lines()).toStrictEqual(['Corrects an earlier version of On Anchors']));
        await user.click(screen.getByRole('link', { name: 'an earlier version of On Anchors' }));

        await waitFor(() => expect(window.location.pathname).toBe(`/p/${ORIGINAL}`));
        expect(await screen.findByText('Anchors, as they were.')).toBeTruthy();
        expect(screen.getByText('An earlier version of this.')).toBeTruthy();
        expect(api.revision).toHaveBeenCalledWith(ORIGINAL, 'o1');

        // The translation names the version shown, so the link opens the latest.
        await user.click(screen.getByRole('button', { name: 'Back' }));
        await user.click((await screen.findByText('Une traduction.')).closest('article')!);
        await user.click(await screen.findByRole('link', { name: 'On Anchors' }));

        await waitFor(() => expect(window.location.pathname).toBe(`/p/${ORIGINAL}`));
        expect(await screen.findByText('Anchors, as they are.')).toBeTruthy();
        expect(screen.queryByText('An earlier version of this.')).toBeNull();
    });

    it('shows on a publication its author\'s retraction at the top, and its translations and corrections, and leaves it readable', async () => {
        const by = (did: string, title: string) => post(did, BOB, '', { memeplex: { kind: 'post', author: BOB, title, text: 'Something.' } });
        const { api, state } = reading([]);

        state.known[ORIGINAL] = original({
            related: [
                { relation: 'retracts', did: 'did:cid:bagaaieraretraction', targetVersion: 'o2' },
                { relation: 'translation-of', did: 'did:cid:bagaaierafrench', targetVersion: 'o2' },
                { relation: 'translation-of', did: 'did:cid:bagaaieragerman', targetVersion: 'o1' },
                { relation: 'corrects', did: 'did:cid:bagaaierafix', targetVersion: 'o1' },
                { relation: 'uses', did: 'did:cid:bagaaierauser', targetVersion: 'o2' },
                { relation: 'part-of', did: 'did:cid:bagaaierabook', targetVersion: 'o2' },
            ],
        });
        state.known['did:cid:bagaaieraretraction'] = by('did:cid:bagaaieraretraction', 'Why I withdraw On Anchors');
        state.known['did:cid:bagaaierafrench'] = by('did:cid:bagaaierafrench', 'Sur les ancres');
        state.known['did:cid:bagaaieragerman'] = by('did:cid:bagaaieragerman', 'Über Anker');
        state.known['did:cid:bagaaierafix'] = by('did:cid:bagaaierafix', 'A fix');
        go(`p/${ORIGINAL}`);
        render(<App api={api} />);

        const notice = await screen.findByRole('note');
        // The retraction's title is read apart, after the notice is shown.
        await waitFor(() => expect(notice.textContent).toBe('The author retracted this: Why I withdraw On Anchors'));
        expect(within(notice).getByRole('link', { name: 'Why I withdraw On Anchors' }).getAttribute('href')).toBe('/p/did:cid:bagaaieraretraction');
        // The notice comes before the post, which is still there to read.
        expect(notice.compareDocumentPosition(screen.getByText('Anchors, as they are.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        await waitFor(() => expect([...document.querySelectorAll('.related')].map(each => each.textContent))
            .toStrictEqual(['Translations: Sur les ancres, Über Anker', 'Corrected in A fix']));
        expect(screen.getByRole('link', { name: 'Sur les ancres' }).getAttribute('href')).toBe('/p/did:cid:bagaaierafrench');
        // Uses and parts are not said on the publication itself.
        expect(document.body.textContent).not.toMatch(/Used in|Part of/);
    });

    it('counts what states a relation to a publication, and lists it newest first with what each states, under a card of the publication', async () => {
        const translates = stating('did:cid:bagaaieratranslates', CAROL, 'Une traduction.', [{ relation: 'translation-of', target: ORIGINAL, targetVersion: 'o2' }]);
        const corrects = stating('did:cid:bagaaieracorrects', BOB, 'My own correction.', [{ relation: 'corrects', target: ORIGINAL, targetVersion: 'o1' }]);
        const spam = stating('did:cid:bagaaieraspam', CAROL, 'Buy anchors.', [{ relation: 'uses', target: ORIGINAL, targetVersion: 'o2' }], {
            labels: [{ tag: 'spam', author: BOB, hides: true }],
        });
        const { api, state } = reading([original()]);

        state.relations[ORIGINAL] = [translates, corrects, spam];
        go(`p/${ORIGINAL}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        const count = await screen.findByRole('link', { name: '3 related' });

        expect(count.getAttribute('href')).toBe(`/p/${ORIGINAL}/related`);
        await user.click(count);

        expect(await screen.findByRole('heading', { name: 'Related' })).toBeTruthy();
        expect(window.location.pathname).toBe(`/p/${ORIGINAL}/related`);
        const list = document.querySelector<HTMLElement>('.related-list')!;
        expect(within(list.querySelector<HTMLElement>('.embed.card')!).getByText('Anchors, as they are.')).toBeTruthy();
        await waitFor(() => expect(lines()).toStrictEqual(['Translation of On Anchors', 'Corrects an earlier version of On Anchors']));
        expect(within(list).getByText('Une traduction.')).toBeTruthy();
        expect(within(list).getByText('My own correction.')).toBeTruthy();
        // A hiding label collapses one as it does anywhere else.
        expect(within(list).queryByText('Buy anchors.')).toBeNull();
        expect(within(list).getByText(/Post labelled/)).toBeTruthy();
        expect(api.relations).toHaveBeenCalledWith(ORIGINAL);

        await user.click(screen.getByRole('button', { name: 'Back' }));
        await waitFor(() => expect(window.location.pathname).toBe(`/p/${ORIGINAL}`));
        expect(screen.queryByRole('heading', { name: 'Related' })).toBeNull();
    });

    it('offers no related count at 0, and opens the list by its address', async () => {
        const translates = stating('did:cid:bagaaieratranslates', CAROL, 'Une traduction.', [{ relation: 'translation-of', target: ORIGINAL, targetVersion: 'o2' }]);
        const first = reading([original()]);

        go(`p/${ORIGINAL}`);
        render(<App api={first.api} />);
        await screen.findByText(/^0 boosts$/);
        expect(screen.queryByRole('link', { name: /related$/ })).toBeNull();
        cleanup();

        const { api, state } = reading([]);
        state.relations[ORIGINAL] = [translates];
        go(`p/${ORIGINAL}/related`);
        render(<App api={api} />);

        expect(await screen.findByRole('heading', { name: 'Related' })).toBeTruthy();
        expect(await within(document.querySelector<HTMLElement>('.related-list')!).findByText('Une traduction.')).toBeTruthy();
    });

    it('opens the composer from the menu of an open post with the relation to the version shown, as one entry', async () => {
        const { api, state } = reading([original(), post('did:cid:bagaaierashort', BOB, 'A short post.')]);
        go(`p/${ORIGINAL}`);
        render(<App api={api} />);
        const user = userEvent.setup();
        const entries = () => [...document.querySelectorAll('.relations li')].map(each => each.textContent);

        // A translation of an article is an article.
        await screen.findByText('Anchors, as they are.');
        await choose(user, 'Write a translation');
        await waitFor(() => expect(window.location.pathname).toBe('/'));
        expect(await screen.findByLabelText('Title')).toBeTruthy();
        await waitFor(() => expect(entries()).toStrictEqual(['Translation of On Anchors Remove']));
        await user.type(screen.getByLabelText('Title'), 'Sur les ancres');
        await user.type(screen.getByLabelText('Article'), 'Les ancres.');
        await user.click(screen.getByRole('button', { name: 'Publish article' }));
        await waitFor(() => expect(state.published).toHaveLength(1));
        expect(state.published[0]).toMatchObject({ kind: 'post', title: 'Sur les ancres', relations: [{ relation: 'translation-of', target: ORIGINAL, targetVersion: 'o2' }] });

        // A correction, and anything that uses a publication, is a post.
        await user.click(await screen.findByRole('tab', { name: /^Posts/ }));
        for (const [item, relation] of [['Write a correction', 'corrects'], ['Write something that uses this', 'uses']]) {
            await user.click((await screen.findByText('A short post.')).closest('article')!);
            await choose(user, item);
            await waitFor(() => expect(entries()).toHaveLength(1));
            await user.type(screen.getByLabelText('Post'), `About it: ${relation}.`);
            await user.click(screen.getByRole('button', { name: 'Publish' }));
            await waitFor(() => expect(state.published[state.published.length - 1]).toStrictEqual({
                kind: 'post', text: `About it: ${relation}.`, relations: [{ relation, target: 'did:cid:bagaaierashort', targetVersion: 'op-did:cid:bagaaierashort' }],
            }));
            expect(entries()).toStrictEqual([]);
        }
    });

    it('offers Retract on the user\'s own publication, which asks for the reason as the text', async () => {
        const mine = under(post('did:cid:bagaaieramine', ALICE, 'What I said.'), 'did:cid:grant');
        const { api, state } = reading([mine]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('What I said.')).closest('article')!);
        await choose(user, 'Retract');
        await user.type(await screen.findByLabelText('Reason for the retraction'), 'It was wrong.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));

        await waitFor(() => expect(state.published).toStrictEqual([
            { kind: 'post', text: 'It was wrong.', relations: [{ relation: 'retracts', target: 'did:cid:bagaaieramine', targetVersion: 'op-did:cid:bagaaieramine' }] },
        ]));
    });

    it('adds a relation by a link to a publication, by a DID and by an embed, removes one, and sends what is listed', async () => {
        const short_ = post('did:cid:bagaaierashort', BOB, 'A short post.');
        const { api, state } = reading([short_]);

        state.owners.bagaaieraembeddedversionnnn = 'did:cid:bagaaieraembedded';
        render(<App api={api} />);
        const user = userEvent.setup();
        const entries = () => [...document.querySelectorAll('.relations li')].map(each => each.textContent);
        // The row stays open after a failed add, and closes after one that succeeds.
        const add = async (relation: string, written: string) => {
            const opening = screen.queryByRole('button', { name: 'Add relation' });

            if (opening) {
                await user.click(opening);
            }
            await user.selectOptions(screen.getByLabelText('Relation'), relation);
            fireEvent.change(screen.getByLabelText('Publication'), { target: { value: written } });
            await user.click(screen.getByRole('button', { name: 'Add' }));
        };

        await screen.findByLabelText('Post');
        await add('Uses', `https://elsewhere.example/memepool/p/${ORIGINAL}`);
        await waitFor(() => expect(entries()).toStrictEqual(['Uses On Anchors Remove']));
        await add('Part of', 'did:cid:bagaaierashort');
        await add('Corrects', '![a chart](v:bagaaieraembeddedversionnnn)');
        await waitFor(() => expect(entries()).toHaveLength(3));
        // Something that names no publication is said to be so, and nothing is added.
        await add('Uses', 'just words');
        expect(screen.getByRole('alert').textContent).toBe('That is not a link to a publication, a DID or an embed.');
        await add('Uses', 'did:cid:bagaaieranothingpublishedhere');
        expect((await screen.findByRole('alert')).textContent).toBe('Nothing published could be found there.');
        expect(entries()).toHaveLength(3);

        await user.click(screen.getByRole('button', { name: 'Remove relation 2' }));
        await user.type(screen.getByLabelText('Post'), 'With relations.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));

        await waitFor(() => expect(state.published).toStrictEqual([{
            kind: 'post',
            text: 'With relations.',
            relations: [
                { relation: 'uses', target: ORIGINAL, targetVersion: 'o2' },
                { relation: 'corrects', target: 'did:cid:bagaaieraembedded', targetVersion: 'bagaaieraembeddedversionnnn' },
            ],
        }]));
    });

    it('adds no more than 16 relations', async () => {
        const targets = Array.from({ length: 17 }, (_, index) => post(`did:cid:bagaaieratarget${'abcdefghijklmnopq'[index]}`, BOB, `Target ${index}.`));
        const { api, state } = reading([]);

        for (const each of targets) {
            state.known[each.did!] = each;
        }
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByLabelText('Post');
        for (const [index, each] of targets.slice(0, 16).entries()) {
            await user.click(screen.getByRole('button', { name: 'Add relation' }));
            await user.selectOptions(screen.getByLabelText('Relation'), 'Uses');
            fireEvent.change(screen.getByLabelText('Publication'), { target: { value: each.did } });
            await user.click(screen.getByRole('button', { name: 'Add' }));
            await waitFor(() => expect(document.querySelectorAll('.relations li')).toHaveLength(index + 1));
            if (index < 15) {
                // After an add, focus is back on the button that opens the row.
                expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add relation' }));
            }
        }

        // With 16 listed, there is no way to open the row again, and focus
        // stays in the field, on the last Remove.
        expect(screen.queryByRole('button', { name: 'Add relation' })).toBeNull();
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove relation 16' }));
        expect(screen.queryByLabelText('Publication')).toBeNull();
        expect(screen.getByText('A publication states 16 relations at most.')).toBeTruthy();
        expect(api.publication).not.toHaveBeenCalledWith(targets[16].did);
    });

    it('keeps the relation controls closed until asked for, with no relation chosen, and closes them on Cancel', async () => {
        const { api } = reading([]);
        render(<App api={api} />);
        const user = userEvent.setup();
        const addButton = () => screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement;

        await screen.findByLabelText('Post');
        expect(screen.queryByLabelText('Relation')).toBeNull();
        expect(screen.queryByLabelText('Publication')).toBeNull();
        expect(document.querySelector('fieldset.relations')).toBeNull();

        await user.click(screen.getByRole('button', { name: 'Add relation' }));
        expect((screen.getByLabelText('Relation') as HTMLSelectElement).value).toBe('');
        // Focus moves into the row it opened.
        expect(document.activeElement).toBe(screen.getByLabelText('Relation'));
        expect(addButton().disabled).toBe(true);
        fireEvent.change(screen.getByLabelText('Publication'), { target: { value: ORIGINAL } });
        expect(addButton().disabled).toBe(true);
        await user.selectOptions(screen.getByLabelText('Relation'), 'Corrects');
        expect(addButton().disabled).toBe(false);

        await user.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByLabelText('Publication')).toBeNull();
        // Focus goes back to the button that opens the row.
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add relation' }));
        // Opening it again starts empty.
        await user.click(screen.getByRole('button', { name: 'Add relation' }));
        expect((screen.getByLabelText('Relation') as HTMLSelectElement).value).toBe('');
        expect((screen.getByLabelText('Publication') as HTMLInputElement).value).toBe('');
        expect(api.publication).not.toHaveBeenCalledWith(ORIGINAL);
    });

    it('lists the relations of the user\'s own post in the editor, and an edit that removes them sends none', async () => {
        const mine = under(stating('did:cid:bagaaieramine', ALICE, 'A translation.', [{ relation: 'translation-of', target: ORIGINAL, targetVersion: 'o2' }]), 'did:cid:grant');
        const services_ = reading([mine]);
        const { api, state } = services_;
        nodeTakesEdits(services_);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('A translation.')).closest('article')!);
        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        await waitFor(() => expect([...document.querySelectorAll('.relations li')].map(each => each.textContent)).toStrictEqual(['Translation of On Anchors Remove']));
        // The list is shown, and the row for adding another stays closed.
        expect(screen.queryByLabelText('Publication')).toBeNull();
        expect(screen.getByRole('button', { name: 'Add relation' })).toBeTruthy();
        // Removing a relation is a change, which can be saved by itself.
        await user.click(screen.getByRole('button', { name: 'Remove relation 1' }));
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(state.edited).toStrictEqual([{ did: 'did:cid:bagaaieramine', object: { kind: 'post', text: 'A translation.' } }]));
    });

    // What is in sight: a thread is hidden, not unmounted, while one of its lists is shown.
    const seen = (text: string) => screen.queryAllByText(text).filter(each => !each.closest('[hidden]'));

    it('opens the version a relation names from the related list, though an earlier version was being looked at', async () => {
        const translates = stating('did:cid:bagaaieratranslates', CAROL, 'Une traduction.', [{ relation: 'translation-of', target: ORIGINAL, targetVersion: 'o2' }]);
        const { api, state } = reading([]);

        state.relations[ORIGINAL] = [translates];
        go(`p/${ORIGINAL}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.selectOptions(await screen.findByLabelText('Version'), 'o1');
        await waitFor(() => expect(seen('Anchors, as they were.')).toHaveLength(1));
        await user.click(await screen.findByRole('link', { name: '1 related' }));
        await user.click(await within(document.querySelector<HTMLElement>('.related-list')!).findByRole('link', { name: 'On Anchors' }));

        await waitFor(() => expect(screen.queryByRole('heading', { name: 'Related' })).toBeNull());
        await waitFor(() => expect(seen('Anchors, as they are.')).toHaveLength(1));
        expect(seen('An earlier version of this.')).toHaveLength(0);
    });

    it('shows the version the thread showed on the card of the related list', async () => {
        const translates = stating('did:cid:bagaaieratranslates', CAROL, 'Une traduction.', [{ relation: 'translation-of', target: ORIGINAL, targetVersion: 'o1' }]);
        const { api, state } = reading([]);

        state.relations[ORIGINAL] = [translates];
        go(`p/${ORIGINAL}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.selectOptions(await screen.findByLabelText('Version'), 'o1');
        await waitFor(() => expect(seen('Anchors, as they were.')).toHaveLength(1));
        await user.click(await screen.findByRole('link', { name: '1 related' }));

        const card = within(await waitFor(() => document.querySelector<HTMLElement>('.related-list .embed.card')!));
        expect(card.getByText('Anchors, as they were.')).toBeTruthy();
        expect(card.queryByText('Anchors, as they are.')).toBeNull();
    });

    it('opens the related list by the address of any object of the publication\'s chain', async () => {
        const CONTINUATION = 'did:cid:bagaaieracontinuation';
        const { api, state } = reading([]);

        state.known[CONTINUATION] = original({ chain: [ORIGINAL, CONTINUATION], head: CONTINUATION });
        state.relations[ORIGINAL] = [stating('did:cid:bagaaieratranslates', CAROL, 'Une traduction.', [{ relation: 'translation-of', target: ORIGINAL, targetVersion: 'o2' }])];
        go(`p/${CONTINUATION}/related`);
        render(<App api={api} />);

        expect(await screen.findByRole('heading', { name: 'Related' })).toBeTruthy();
        expect(await within(document.querySelector<HTMLElement>('.related-list')!).findByText('Une traduction.')).toBeTruthy();
    });

    it('reads the next page of the related list from the records read, though a page repeats one', async () => {
        const each = (letter: string) => stating(`did:cid:bagaaierarel${letter}`, CAROL, `Relation ${letter}.`, [{ relation: 'uses', target: ORIGINAL, targetVersion: 'o2' }]);
        const { api } = reading([]);
        // A relation anchored between two reads moves the second page along by one.
        const pages: Record<number, string[]> = { 0: ['a', 'b'], 2: ['b', 'c'], 4: ['d'] };

        vi.mocked(api.relations).mockImplementation(async (_did, offset = 0) => ({ total: 5, publications: (pages[offset] ?? []).map(each) }));
        go(`p/${ORIGINAL}/related`);
        render(<App api={api} />);
        const user = userEvent.setup();
        const list = () => within(document.querySelector<HTMLElement>('.related-list')!);

        await waitFor(() => expect(list().getByText('Relation b.')).toBeTruthy());
        await user.click(list().getByRole('button', { name: 'More' }));
        await waitFor(() => expect(list().getByText('Relation c.')).toBeTruthy());
        await user.click(list().getByRole('button', { name: 'More' }));

        await waitFor(() => expect(list().getByText('Relation d.')).toBeTruthy());
        expect(vi.mocked(api.relations).mock.calls.map(([, offset]) => offset ?? 0).filter(offset => offset > 0)).toStrictEqual([2, 4]);
        expect(list().queryByRole('button', { name: 'More' })).toBeNull();
    });

    it('shows the reader\'s own relations in the related list as their pending edits and withdrawals leave them', async () => {
        const mine = under(stating('did:cid:bagaaieramine', ALICE, 'My correction.', [{ relation: 'corrects', target: ORIGINAL, targetVersion: 'o2' }]), 'did:cid:grant');
        const gone = under(stating('did:cid:bagaaieragone', ALICE, 'Withdrawn by me.', [{ relation: 'uses', target: ORIGINAL, targetVersion: 'o2' }]), 'did:cid:grant');
        const { api, state } = reading([]);

        localStorage.setItem(`memepool.withdrawn.${ALICE}`, JSON.stringify(['did:cid:bagaaieragone']));
        state.relations[ORIGINAL] = [mine, gone];
        state.unanchored['did:cid:bagaaieramine'] = { versionId: 'bafyedited', memeplex: { ...mine.memeplex!, text: 'My better correction.' } };
        go(`p/${ORIGINAL}/related`);
        render(<App api={api} />);
        const list = () => within(document.querySelector<HTMLElement>('.related-list')!);

        expect(await waitFor(() => list().getByText('My better correction.'))).toBeTruthy();
        expect(list().queryByText('My correction.')).toBeNull();
        expect(list().queryByText('Withdrawn by me.')).toBeNull();
        expect(editWaits(document.querySelector('.related-list')!)).not.toBeNull();
    });

    it('adds a relation to the list as it is when its lookup ends, and publishes nothing while one is out', async () => {
        const short_ = post('did:cid:bagaaierashort', BOB, 'A short post.');
        const { api, state } = reading([short_]);
        let found: (publication: Publication) => void = _publication => undefined;

        vi.mocked(api.publication).mockImplementation(async (did: string) => (did === 'did:cid:bagaaierashort'
            ? new Promise<Publication>(resolve => { found = resolve; })
            : state.known[did]));
        render(<App api={api} />);
        const user = userEvent.setup();
        const entries = () => [...document.querySelectorAll('.relations li')].map(each => each.textContent);
        const publish = () => screen.getByRole('button', { name: 'Publish' }) as HTMLButtonElement;

        await user.type(await screen.findByLabelText('Post'), 'With a relation.');
        await user.click(screen.getByRole('button', { name: 'Add relation' }));
        await user.selectOptions(screen.getByLabelText('Relation'), 'Translation of');
        fireEvent.change(screen.getByLabelText('Publication'), { target: { value: ORIGINAL } });
        await user.click(screen.getByRole('button', { name: 'Add' }));
        await waitFor(() => expect(entries()).toStrictEqual(['Translation of On Anchors Remove']));

        await user.click(screen.getByRole('button', { name: 'Add relation' }));
        fireEvent.change(screen.getByLabelText('Publication'), { target: { value: 'did:cid:bagaaierashort' } });
        await user.selectOptions(screen.getByLabelText('Relation'), 'Uses');
        await user.click(screen.getByRole('button', { name: 'Add' }));
        await waitFor(() => expect(publish().disabled).toBe(true));
        // A removal while the lookup is out stays made.
        await user.click(screen.getByRole('button', { name: 'Remove relation 1' }));
        await act(async () => { found(short_); });

        await waitFor(() => expect(entries()).toStrictEqual([`Uses ${short('did:cid:bagaaierashort')} Remove`]));
        expect(publish().disabled).toBe(false);
        await user.click(publish());
        await waitFor(() => expect(state.published).toStrictEqual([{
            kind: 'post', text: 'With a relation.', relations: [{ relation: 'uses', target: 'did:cid:bagaaierashort', targetVersion: 'op-did:cid:bagaaierashort' }],
        }]));
    });

    it('drops a page of the related list read for a feed that has since changed', async () => {
        const each = (letter: string) => stating(`did:cid:bagaaierarel${letter}`, CAROL, `Relation ${letter}.`, [{ relation: 'uses', target: ORIGINAL, targetVersion: 'o2' }]);
        // A visitor, who reads with the api the pages are given.
        const { api, state } = reading([]);
        let later: (page: { total: number; publications: Publication[] }) => void = _page => undefined;

        state.me = undefined;
        vi.mocked(api.relations).mockImplementation(async (_did, offset = 0) => (offset === 0
            ? { total: 4, publications: [each('a'), each('b')] }
            : new Promise(resolve => { later = resolve; })));
        go(`p/${ORIGINAL}/related`);
        const { rerender } = render(<App api={api} />);
        const user = userEvent.setup();
        const list = () => within(document.querySelector<HTMLElement>('.related-list')!);

        await waitFor(() => expect(list().getByText('Relation b.')).toBeTruthy());
        await user.click(list().getByRole('button', { name: 'More' }));

        // Another api, as a changed feed gives, which hides what the first listed.
        const other: Api = { ...api, relations: vi.fn(async () => ({ total: 1, publications: [each('x')] })) };
        rerender(<App api={other} />);
        await waitFor(() => expect(list().getByText('Relation x.')).toBeTruthy());
        await act(async () => { later({ total: 4, publications: [each('c'), each('d')] }); });

        expect(list().queryByText('Relation c.')).toBeNull();
        expect(list().queryByText('Relation a.')).toBeNull();
        expect(list().queryByRole('button', { name: 'More' })).toBeNull();
    });

    it('shows nothing another feed listed while the related list is read through a new one', async () => {
        const each = (letter: string) => stating(`did:cid:bagaaierarel${letter}`, CAROL, `Relation ${letter}.`, [{ relation: 'uses', target: ORIGINAL, targetVersion: 'o2' }]);
        const { api, state } = reading([]);

        state.me = undefined;
        vi.mocked(api.relations).mockImplementation(async () => ({ total: 4, publications: [each('a'), each('b')] }));
        go(`p/${ORIGINAL}/related`);
        const { rerender } = render(<App api={api} />);
        const list = () => within(document.querySelector<HTMLElement>('.related-list')!);

        await waitFor(() => expect(list().getByText('Relation b.')).toBeTruthy());

        // Another api, as a changed feed gives, whose first page cannot be read.
        const other: Api = { ...api, relations: vi.fn(async () => { throw new Error('no answer'); }) };
        rerender(<App api={other} />);
        await waitFor(() => expect(list().getByText('no answer')).toBeTruthy());

        expect(list().queryByText('Relation a.')).toBeNull();
        expect(list().queryByRole('button', { name: 'More' })).toBeNull();
    });

    it('reads what relations name once for each DID, however many relations name it', async () => {
        const TARGET = 'did:cid:bagaaierasharedtarget';
        const { api, state } = reading([]);

        state.known[TARGET] = post(TARGET, BOB, 'Shared.', { memeplex: { kind: 'post', author: BOB, title: 'Shared data', text: 'Shared.' } });
        state.relations[ORIGINAL] = ['a', 'b', 'c'].map(letter => stating(`did:cid:bagaaierarel${letter}`, CAROL, `Relation ${letter}.`, [
            { relation: 'uses', target: TARGET, targetVersion: 'o1' },
        ]));
        go(`p/${ORIGINAL}/related`);
        render(<App api={api} />);

        await waitFor(() => expect(lines()).toStrictEqual(Array(3).fill('Uses an earlier version of Shared data')));
        expect(vi.mocked(api.publication).mock.calls.filter(([did]) => did === TARGET)).toHaveLength(1);
    });

    it('reads again a DID that was not found', async () => {
        let found = false;
        const read = vi.fn(async (did: string) => (found ? post(did, BOB, 'Found.') : undefined));
        const named = namesOf(read);

        expect(await named('did:cid:x')).toBeUndefined();
        found = true;
        expect((await named('did:cid:x'))?.did).toBe('did:cid:x');
        expect(read).toHaveBeenCalledTimes(2);
    });

    it('shares a read of a DID while it is out, and reads again one that failed', async () => {
        let fail = true;
        const read = vi.fn(async (did: string) => {
            if (fail) {
                throw new Error('no answer');
            }
            return post(did, BOB, 'Found.');
        });
        const named = namesOf(read);

        await expect(Promise.all([named('did:cid:x'), named('did:cid:x')])).rejects.toThrow('no answer');
        expect(read).toHaveBeenCalledTimes(1);
        fail = false;
        await Promise.all([named('did:cid:x'), named('did:cid:x'), named('did:cid:y')]);
        expect(read.mock.calls.map(([did]) => did)).toStrictEqual(['did:cid:x', 'did:cid:x', 'did:cid:y']);
    });

    it('keeps the version a relation names, though a later read of the thread finds a newer one', async () => {
        const translates = stating('did:cid:bagaaieratranslates', CAROL, 'Une traduction.', [{ relation: 'translation-of', target: ORIGINAL, targetVersion: 'o2' }]);
        const { api, state } = reading([translates]);
        const newer = original({
            current: 2,
            versions: [...original().versions, { opid: 'o3', type: 'update', outcome: 'attributed', position: { block: 3, time: '2026-11-23T12:00:00Z' } }],
            memeplex: { kind: 'post', author: BOB, title: 'On Anchors', text: 'Anchors, as they became.' },
        });

        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click((await screen.findByText('Une traduction.')).closest('article')!);
        const link = await screen.findByRole('link', { name: 'On Anchors' });
        // The address is read at the version named, and the thread then reads a newer one.
        let reads = 0;
        vi.mocked(api.publication).mockImplementation(async (did: string) => (did === ORIGINAL ? (reads++ === 0 ? original() : newer) : state.known[did]));
        await user.click(link);

        await waitFor(() => expect(window.location.pathname).toBe(`/p/${ORIGINAL}`));
        await waitFor(() => expect(reads).toBeGreaterThan(1));
        await waitFor(() => expect(seen('Anchors, as they are.')).toHaveLength(1));
        expect(seen('Anchors, as they became.')).toHaveLength(0);
    });

    it('shows the author\'s translations and corrections with an earlier version too', async () => {
        const { api, state } = reading([]);
        const related = [{ relation: 'translation-of' as const, did: 'did:cid:bagaaierafrench', targetVersion: 'o2' }];

        state.known[ORIGINAL] = original({ related });
        state.revisions[`${ORIGINAL} o1`] = { ...state.revisions[`${ORIGINAL} o1`], related };
        state.known['did:cid:bagaaierafrench'] = post('did:cid:bagaaierafrench', BOB, '', { memeplex: { kind: 'post', author: BOB, title: 'Sur les ancres', text: 'Les ancres.' } });
        go(`p/${ORIGINAL}`);
        render(<App api={api} />);
        const user = userEvent.setup();
        const shownRelated = () => [...document.querySelectorAll('.related')].filter(each => !each.closest('[hidden]')).map(each => each.textContent);

        await waitFor(() => expect(shownRelated()).toStrictEqual(['Translations: Sur les ancres']));
        await user.selectOptions(await screen.findByLabelText('Version'), 'o1');
        await waitFor(() => expect(seen('Anchors, as they were.')).toHaveLength(1));

        expect(shownRelated()).toStrictEqual(['Translations: Sur les ancres']);
    });

    it('reads a link to a publication, a DID or an embed as what a relation names', () => {
        expect(relationTargetIn(`https://elsewhere.example/memepool/p/${ORIGINAL}`)).toStrictEqual({ did: ORIGINAL });
        expect(relationTargetIn(`/p/${ORIGINAL}/boosts`)).toStrictEqual({ did: ORIGINAL });
        expect(relationTargetIn(` ${ORIGINAL} `)).toStrictEqual({ did: ORIGINAL });
        expect(relationTargetIn('v:bagaaieraembeddedversionnnn')).toStrictEqual({ versionId: 'bagaaieraembeddedversionnnn' });
        expect(relationTargetIn('![words](v:bagaaieraembeddedversionnnn)')).toStrictEqual({ versionId: 'bagaaieraembeddedversionnnn' });
        for (const nothing of ['', 'just words', 'https://example.org/a/did:cid:x', 'v:short', '![words](v:bagaaieraembeddedversionnnn', '/p/not-a-did']) {
            expect([nothing, relationTargetIn(nothing)]).toStrictEqual([nothing, undefined]);
        }
    });

    it('names the list of what states a relation to a publication by its address', () => {
        expect(routeOf({ pathname: `/p/${ORIGINAL}/related` })).toStrictEqual({ publication: ORIGINAL, related: true });
        expect(pathOf({ publication: ORIGINAL, related: true })).toBe(`/p/${ORIGINAL}/related`);
        expect(routeOf({ pathname: `/p/${ORIGINAL}/related/more` })).toBeNull();
    });
});

describe('collections', () => {
    const BOOK = 'did:cid:bagaaierabook';
    const ONE = 'did:cid:bagaaierachapterone';
    const TWO = 'did:cid:bagaaierachaptertwo';
    const LOST = 'did:cid:bagaaieralostlostlostlostlostlostlostlost';
    const MINE = 'did:cid:bagaaieramine';
    const go = (path: string) => window.history.replaceState(null, '', `/${path}`);
    const titled = (did: string, author: string, title: string, more: Partial<Publication> = {}) =>
        post(did, author, '', { memeplex: { kind: 'post', author, title, text: `${title}, the text.` }, ...more });
    const book = (author: string, more: Partial<Publication> = {}): Publication => post(BOOK, author, '', {
        memeplex: {
            kind: 'collection', author, title: 'A Living Book', subtitle: 'In parts', summary: 'Chapters on anchoring.',
            content: { cid: 'bafycontents', type: 'application/json', bytes: 100 },
        },
        ...more,
    });
    // Two versions of chapter two, the second shown.
    const two = (more: Partial<Publication> = {}) => titled(TWO, BOB, 'Chapter Two', {
        current: 1,
        versions: [
            { opid: 'two1', type: 'create', outcome: 'attributed', position: { block: 1, time: '2026-11-21T12:00:00Z' } },
            { opid: 'two2', type: 'update', outcome: 'attributed', position: { block: 2, time: '2026-11-22T12:00:00Z' } },
        ],
        ...more,
    });

    // The reader's chapter, held here under their grant, which a change is made to.
    const mineHere = (state: ReturnType<typeof services>['state']) => {
        state.known[MINE] = under(titled(MINE, ALICE, 'My Chapter'), 'did:cid:grant');
        state.targets[MINE] = MINE;
    };

    function reading(me: Me = granted) {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const made = services({ me, timeline: [] });

        made.state.known[ONE] = titled(ONE, BOB, 'Chapter One');
        made.state.known[TWO] = two();
        made.state.revisions[`${TWO} two1`] = two({ current: 0, memeplex: { kind: 'post', author: BOB, title: 'Chapter Two', text: 'The first draft.' } });

        return made;
    }

    it('shows a collection\'s contents as a tree, with headings, confirmed and unconfirmed members, a fixed version and an absent member', async () => {
        const { api, state } = reading();

        state.known[BOOK] = book(BOB, {
            contents: [
                {
                    title: 'Part one',
                    entries: [
                        { did: ONE, publication: state.known[ONE], confirmed: true },
                        { did: TWO, version: 'two1', title: 'The first draft', publication: state.revisions[`${TWO} two1`] },
                    ],
                },
                { did: LOST },
            ],
        });
        go(`p/${BOOK}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        const contents = await screen.findByRole('navigation', { name: 'Contents' });

        expect(screen.getByText('A Living Book')).toBeTruthy();
        expect(screen.getByText('Chapters on anchoring.')).toBeTruthy();
        expect(within(contents).getByRole('heading', { name: 'Part one', level: 4 })).toBeTruthy();
        const items = [...contents.querySelectorAll('li.contents-member')].map(each => each.textContent);

        expect(items).toStrictEqual([
            'Chapter One',
            'The first draft (a fixed version) (not confirmed: its author has not marked it part of this collection)',
            `${short(LOST)}: not published`,
        ]);
        // Each member opens as part of the collection.
        expect(within(contents).getByRole('link', { name: 'Chapter One' }).getAttribute('href')).toBe(`/p/${ONE}/in/${BOOK}`);

        // The fixed version is the one opened.
        await user.click(within(contents).getByRole('link', { name: 'The first draft' }));
        await waitFor(() => expect(window.location.pathname).toBe(`/p/${TWO}/in/${BOOK}`));
        expect(await screen.findByText('The first draft.')).toBeTruthy();
        expect(api.revision).toHaveBeenCalledWith(TWO, 'two1');
    });

    it('says on a member which collection it is in, with the members before and after it, in every version shown', async () => {
        const { api, state } = reading();

        state.known[TWO] = two({ publishedIn: [{ did: BOOK, title: 'A Living Book', previous: ONE, next: MINE }] });
        state.known[MINE] = titled(MINE, BOB, 'Chapter Three');
        go(`p/${TWO}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        const shown = () => [...document.querySelectorAll('.in-collection')].filter(each => !each.closest('[hidden]')).map(each => each.textContent);

        await waitFor(() => expect(shown()).toStrictEqual(['In A Living Book · Previous: Chapter One · Next: Chapter Three']));
        expect(screen.getByRole('link', { name: 'A Living Book' }).getAttribute('href')).toBe(`/p/${BOOK}`);

        await user.selectOptions(await screen.findByLabelText('Version'), 'two1');
        expect(await screen.findByText('The first draft.')).toBeTruthy();
        await waitFor(() => expect(shown()).toStrictEqual(['In A Living Book · Previous: Chapter One · Next: Chapter Three']));
    });

    it('walks the collection the address names, with Previous and Next that keep to the walk, and opens members of a nested collection in it', async () => {
        const { api, state } = reading();
        const PART = 'did:cid:bagaaierapart';

        state.known[BOOK] = book(BOB);
        state.known[PART] = post(PART, BOB, '', {
            memeplex: { kind: 'collection', author: BOB, title: 'Part One', content: { cid: 'bafypart', type: 'application/json', bytes: 50 } },
            contents: [{ did: TWO, publication: state.known[TWO], confirmed: true }],
            publishedIn: [{ did: BOOK, title: 'A Living Book', previous: ONE }],
        });
        state.known[TWO] = two({ publishedIn: [{ did: PART, title: 'Part One' }] });
        state.walks[`${BOOK} ${TWO}`] = { did: BOOK, title: 'A Living Book', previous: PART, next: MINE };
        state.walks[`${BOOK} ${PART}`] = { did: BOOK, title: 'A Living Book', previous: ONE, next: TWO };
        state.known[MINE] = titled(MINE, BOB, 'Chapter Three');
        go(`p/${TWO}/in/${BOOK}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        const walking = () => document.querySelector('.walking:not([hidden] *)');

        await waitFor(() => expect(walking()?.textContent).toBe('Reading A Living Book · Previous: Part One · Next: Chapter Three'));
        expect(api.walk).toHaveBeenCalledWith(TWO, BOOK);
        // The collection's own line is still shown, apart from the walk.
        expect([...document.querySelectorAll('.in-collection:not(.walking)')].filter(each => !each.closest('[hidden]')).map(each => each.textContent))
            .toStrictEqual(['In Part One']);
        expect(within(walking() as HTMLElement).getByRole('link', { name: 'Chapter Three' }).getAttribute('href')).toBe(`/p/${MINE}/in/${BOOK}`);

        // Previous goes up to the nested collection, read in the same walk, whose members open in it too.
        await user.click(within(walking() as HTMLElement).getByRole('link', { name: 'Part One' }));
        await waitFor(() => expect(window.location.pathname).toBe(`/p/${PART}/in/${BOOK}`));
        await waitFor(() => expect(walking()?.textContent).toBe('Reading A Living Book · Previous: Chapter One · Next: Chapter Two'));
        const contents = await screen.findByRole('navigation', { name: 'Contents' });

        expect(within(contents).getByRole('link', { name: 'Chapter Two' }).getAttribute('href')).toBe(`/p/${TWO}/in/${BOOK}`);
    });

    it('reads the walk again on Refresh', async () => {
        const { api, state } = reading();

        state.known[TWO] = two();
        state.known[MINE] = titled(MINE, BOB, 'Chapter Three');
        state.walks[`${BOOK} ${TWO}`] = { did: BOOK, title: 'A Living Book', previous: ONE };
        go(`p/${TWO}/in/${BOOK}`);
        render(<App api={api} />);
        const user = userEvent.setup();
        const walking = () => document.querySelector('.walking:not([hidden] *)');

        await waitFor(() => expect(walking()?.textContent).toBe('Reading A Living Book · Previous: Chapter One'));
        state.walks[`${BOOK} ${TWO}`] = { did: BOOK, title: 'A Living Book', previous: ONE, next: MINE };
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(walking()?.textContent).toBe('Reading A Living Book · Previous: Chapter One · Next: Chapter Three'));
    });

    it('does not bring a walk back to a publication opened again from a list', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const chapter = post(TWO, BOB, 'The second chapter.');
        const { api, state } = services({ me: granted, timeline: [chapter] });

        state.known[ONE] = titled(ONE, BOB, 'Chapter One');
        state.known[TWO] = chapter;
        state.walks[`${BOOK} ${TWO}`] = { did: BOOK, title: 'A Living Book', previous: ONE };
        go(`p/${TWO}/in/${BOOK}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await waitFor(() => expect(document.querySelector('.walking:not([hidden] *)')).not.toBeNull());
        await user.click(screen.getByRole('button', { name: 'Back' }));
        await user.click(await screen.findByText('The second chapter.'));
        await waitFor(() => expect(window.location.pathname).toBe(`/p/${TWO}`));
        expect(document.querySelector('.walking')).toBeNull();
    });

    it('reads a publication opened without a walk by itself', async () => {
        const { api, state } = reading();

        state.known[TWO] = two({ publishedIn: [{ did: BOOK, title: 'A Living Book', previous: ONE }] });
        go(`p/${TWO}`);
        render(<App api={api} />);

        await waitFor(() => expect(document.querySelector('.in-collection')?.textContent).toBe('In A Living Book · Previous: Chapter One'));
        expect(document.querySelector('.walking')).toBeNull();
        expect(api.walk).not.toHaveBeenCalled();
    });

    it('lists an author\'s collections on their Collections tab, each linking to it', async () => {
        const { api, state } = reading();

        state.collectionObjects = [book(BOB)];
        go(`a/${BOB}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('tab', { name: 'Collections' }));
        expect(window.location.pathname).toBe(`/a/${BOB}/collections`);
        await waitFor(() => expect(api.collectionsBy).toHaveBeenCalledWith(BOB, 0));
        expect((await screen.findByRole('link', { name: 'A Living Book' })).getAttribute('href')).toBe(`/p/${BOOK}`);
        // Only the author makes a collection on their tab.
        expect(screen.queryByRole('button', { name: 'New collection' })).toBeNull();
    });

    it('makes a collection: members by DID and link, a heading, moved, indented, outdented and fixed at a version, and marks the reader\'s own as part of it', async () => {
        const { api, state } = reading();

        mineHere(state);
        go(`a/${ALICE}/collections`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'New collection' }));
        const editor = screen.getByRole('region', { name: 'New collection' });

        await user.type(within(editor).getByLabelText('Title'), 'A Living Book');
        await user.type(within(editor).getByLabelText('Member'), MINE);
        await user.click(within(editor).getByRole('button', { name: 'Add' }));
        await within(editor).findByText('My Chapter');
        // The reader's own publication can state that it is part of the collection, and does unless the reader says not.
        expect((within(editor).getByLabelText('Also mark it as part of this collection') as HTMLInputElement).checked).toBe(true);

        await user.type(within(editor).getByLabelText('Member'), `https://node.example/memepool/p/${TWO}`);
        await user.click(within(editor).getByRole('button', { name: 'Add' }));
        await within(editor).findByText('Chapter Two');
        expect(within(editor).getByText('It shows as published in this collection only once its author marks it part of the collection.')).toBeTruthy();
        expect(within(editor).getAllByLabelText('Also mark it as part of this collection')).toHaveLength(1);

        await user.type(within(editor).getByLabelText('Heading'), 'Part one');
        await user.click(within(editor).getByRole('button', { name: 'Add heading' }));

        // The heading is moved to the top, and both members under it.
        await user.click(within(editor).getByRole('button', { name: 'Move 3 up' }));
        await user.click(within(editor).getByRole('button', { name: 'Move 2 up' }));
        expect(within(editor).getByRole('button', { name: 'Indent 1' })).toHaveProperty('disabled', true);
        await user.click(within(editor).getByRole('button', { name: 'Indent 2' }));
        await user.click(within(editor).getByRole('button', { name: 'Indent 2' }));
        await user.click(within(editor).getByRole('button', { name: 'Move 1.2 up' }));
        // Out and back in again.
        await user.click(within(editor).getByRole('button', { name: 'Outdent 1.1' }));
        expect(within(editor).getByRole('button', { name: 'Outdent 2' })).toHaveProperty('disabled', true);
        await user.click(within(editor).getByRole('button', { name: 'Indent 2' }));
        await user.click(within(editor).getByRole('button', { name: 'Move 1.2 up' }));
        await user.type(within(editor).getByLabelText('Title 1.1'), 'The second, first');
        // Chapter two is fixed at the version the indexer shows.
        await user.selectOptions(within(editor).getByLabelText('Version of 1.1'), 'fixed');
        await waitFor(() => expect((within(editor).getByLabelText('Version of 1.1') as HTMLSelectElement).value).toBe('fixed'));

        await user.click(within(editor).getByRole('button', { name: 'Publish' }));

        await waitFor(() => expect(state.collectionWrites).toStrictEqual([{
            collection: {
                title: 'A Living Book',
                entries: [{ title: 'Part one', entries: [{ did: TWO, version: 'two2', title: 'The second, first' }, { did: MINE }] }],
            },
        }]));
        const made = 'did:cid:bagaaieracollection1';

        await waitFor(() => expect(state.edited).toStrictEqual([{
            did: MINE,
            object: { kind: 'post', title: 'My Chapter', text: 'My Chapter, the text.', relations: [{ relation: 'part-of', target: made, targetVersion: `bcollectionversion${'a'.repeat(20)}1` }] },
        }]));
        // It is shown as waiting on the tab.
        expect(await screen.findByText('A Living Book')).toBeTruthy();
    });

    it('marks nothing where the reader says not', async () => {
        const { api, state } = reading();

        mineHere(state);
        go(`a/${ALICE}/collections`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'New collection' }));
        await user.type(screen.getByLabelText('Title'), 'A Living Book');
        await user.type(screen.getByLabelText('Member'), MINE);
        await user.click(screen.getByRole('button', { name: 'Add' }));
        await user.click(await screen.findByLabelText('Also mark it as part of this collection'));
        await user.click(screen.getByRole('button', { name: 'Publish' }));

        await waitFor(() => expect(state.collectionWrites).toHaveLength(1));
        expect(state.edited).toStrictEqual([]);
    });

    it('refuses before sending a collection that breaks a rule, and does not offer one to a grant that does not allow it', async () => {
        const { api, state } = reading();

        go(`a/${ALICE}/collections`);
        const { unmount } = render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'New collection' }));
        await user.type(screen.getByLabelText('Title'), 'Empty');
        await user.type(screen.getByLabelText('Heading'), 'Nothing under it');
        await user.click(screen.getByRole('button', { name: 'Add heading' }));
        await user.click(screen.getByRole('button', { name: 'Publish' }));

        expect((await screen.findByRole('alert')).textContent).toBe('The heading "Nothing under it" needs at least one entry under it.');
        expect(state.collectionWrites).toStrictEqual([]);
        unmount();

        const { api: narrow } = services({ me: { ...granted, actions: ['memeplex:post'] }, timeline: [] });

        render(<App api={narrow} />);
        await screen.findByRole('tab', { name: 'Collections', selected: true });
        await waitFor(() => expect(narrow.collectionsBy).toHaveBeenCalledWith(ALICE, 0));
        expect(screen.queryByRole('button', { name: 'New collection' })).toBeNull();
    });

    it('checks the depth, the number of entries and the size of the contents', () => {
        const deep = (depth: number): CollectionEntry => (depth === 1 ? { did: ONE } : { title: `Level ${depth}`, entries: [deep(depth - 1)] });

        expect(collectionProblem([deep(4)])).toBeUndefined();
        expect(collectionProblem([deep(5)])).toBe('Entries can be at most 4 levels deep.');
        expect(collectionProblem(Array.from({ length: 2000 }, () => ({ did: ONE })))).toBeUndefined();
        expect(collectionProblem(Array.from({ length: 2001 }, () => ({ did: ONE })))).toBe('A collection lists at most 2000 entries.');
        expect(collectionProblem([{ did: ONE, title: 'x'.repeat(301) }])).toBe('A title in the contents is at most 300 characters.');
        expect(collectionProblem(Array.from({ length: 1900 }, () => ({ did: `did:cid:${'b'.repeat(600)}` })))).toBe('The contents are too large to store.');
    });

    it('edits and withdraws the reader\'s own collection from its page', async () => {
        const { api, state } = reading();

        state.known[BOOK] = under(book(ALICE, { contents: [{ did: ONE, publication: state.known[ONE] }, { did: TWO, publication: state.known[TWO] }] }), 'did:cid:grant');
        state.collectionEntries[BOOK] = [{ did: ONE }, { did: TWO, title: 'Two' }];
        go(`p/${BOOK}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        const editor = await screen.findByRole('region', { name: 'Edit collection' });

        expect((within(editor).getByLabelText('Title') as HTMLInputElement).value).toBe('A Living Book');
        expect((within(editor).getByLabelText('Title 2') as HTMLInputElement).value).toBe('Two');
        await user.click(within(editor).getByRole('button', { name: 'Remove 1' }));
        await user.click(within(editor).getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(state.collectionWrites).toStrictEqual([{
            did: BOOK,
            collection: { title: 'A Living Book', subtitle: 'In parts', summary: 'Chapters on anchoring.', entries: [{ did: TWO, title: 'Two' }] },
        }]));
        expect(api.collectionEntries).toHaveBeenCalledWith(BOOK);

        await choose(user, 'Withdraw');
        await waitFor(() => expect(state.collectionsWithdrawn).toStrictEqual([BOOK]));
        expect(api.withdraw).not.toHaveBeenCalled();
    });

    it('adds the reader\'s own publication to one of their collections from its menu, and marks it part of it', async () => {
        const { api, state } = reading();

        mineHere(state);
        state.known[BOOK] = under(book(ALICE), 'did:cid:grant');
        state.collectionObjects = [state.known[BOOK]];
        state.collectionEntries[BOOK] = [{ did: ONE }];
        go(`p/${MINE}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await choose(user, 'Add to collection…');
        const adding = await screen.findByRole('region', { name: 'Add to collection' });

        await within(adding).findByRole('option', { name: 'A Living Book' });
        await user.click(within(adding).getByRole('button', { name: 'Add' }));

        expect((await within(adding).findByRole('status')).textContent).toBe('Added to A Living Book, and marked part of it. Both wait to be anchored.');
        expect(state.collectionWrites).toStrictEqual([{
            did: BOOK,
            collection: { title: 'A Living Book', subtitle: 'In parts', summary: 'Chapters on anchoring.', entries: [{ did: ONE }, { did: MINE }] },
        }]);
        expect(state.edited).toStrictEqual([{
            did: MINE,
            object: { kind: 'post', title: 'My Chapter', text: 'My Chapter, the text.', relations: [{ relation: 'part-of', target: BOOK, targetVersion: `bcollectionversion${'a'.repeat(20)}1` }] },
        }]);
    });

    it('does not offer to add someone else\'s publication to a collection', async () => {
        const { api } = reading();

        go(`p/${ONE}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByText('Chapter One, the text.');
        expect(await offered(user)).not.toContain('Add to collection…');
    });

    describe('marking a member part of a collection', () => {
        const PENDING = 'did:cid:bagaaierapendingcontinuation';
        const ISSUE = 'did:cid:bagaaieraissue';
        const PART = { relation: 'part-of', target: 'did:cid:bagaaieracollection1', targetVersion: `bcollectionversion${'a'.repeat(20)}1` };

        // Makes a collection of the reader's own publication on their Collections tab, and gives the editor.
        const making = async (user: ReturnType<typeof userEvent.setup>, member = MINE) => {
            await user.click(await screen.findByRole('button', { name: 'New collection' }));
            const editor = screen.getByRole('region', { name: 'New collection' });

            await user.type(within(editor).getByLabelText('Title'), 'A Living Book');
            await user.type(within(editor).getByLabelText('Member'), member);
            await user.click(within(editor).getByRole('button', { name: 'Add' }));
            await within(editor).findByLabelText('Also mark it as part of this collection');

            return editor;
        };

        it('edits the version a change is made to, where another browser continued the member and an edit of it waits', async () => {
            const { api, state } = reading();

            mineHere(state);
            state.targets[MINE] = PENDING;
            state.unanchored[PENDING] = { versionId: 'op-pending', memeplex: { kind: 'post', author: ALICE, grant: 'did:cid:grant', title: 'My Chapter', text: 'Rewritten elsewhere.' } };
            go(`a/${ALICE}/collections`);
            render(<App api={api} />);
            const user = userEvent.setup();

            await making(user);
            await user.click(screen.getByRole('button', { name: 'Publish' }));

            await waitFor(() => expect(state.edited).toStrictEqual([
                { did: PENDING, object: { kind: 'post', title: 'My Chapter', text: 'Rewritten elsewhere.', relations: [PART] } },
            ]));
        });

        it('marks nothing, and says so, where the site cannot say which object a change would be made to', async () => {
            const { api, state } = reading();

            mineHere(state);
            delete state.targets[MINE];
            go(`a/${ALICE}/collections`);
            render(<App api={api} />);
            const user = userEvent.setup();

            await making(user);
            await user.click(screen.getByRole('button', { name: 'Publish' }));

            expect((await screen.findByRole('alert')).textContent)
                .toBe(`${short(MINE)}: the site could not say which object a change to it would be made to, so it was not marked part of the collection.`);
            expect(state.collectionWrites).toHaveLength(1);
            expect(state.edited).toStrictEqual([]);
        });

        it('marks a member that is itself a collection through the collection\'s own route, keeping its entries', async () => {
            const { api, state } = reading();

            state.known[ISSUE] = under(post(ISSUE, ALICE, '', {
                memeplex: { kind: 'collection', author: ALICE, title: 'Issue 1', content: { cid: 'bafyissue', type: 'application/json', bytes: 50 } },
            }), 'did:cid:grant');
            state.targets[ISSUE] = ISSUE;
            state.collectionEntries[ISSUE] = [{ did: ONE }];
            go(`a/${ALICE}/collections`);
            render(<App api={api} />);
            const user = userEvent.setup();

            await making(user, ISSUE);
            await user.click(screen.getByRole('button', { name: 'Publish' }));

            await waitFor(() => expect(state.collectionWrites).toStrictEqual([
                { collection: { title: 'A Living Book', entries: [{ did: ISSUE }] } },
                { did: ISSUE, collection: { title: 'Issue 1', entries: [{ did: ONE }], relations: [PART] } },
            ]));
            expect(api.edit).not.toHaveBeenCalled();
        });

        it('asks before marking continues a member held elsewhere, and on Cancel saves the collection and leaves the member unmarked', async () => {
            const { api, state } = reading();

            state.known[MINE] = titled(MINE, ALICE, 'My Chapter');
            state.targets[MINE] = MINE;
            go(`a/${ALICE}/collections`);
            render(<App api={api} />);
            const user = userEvent.setup();

            await making(user);
            await user.click(screen.getByRole('button', { name: 'Publish' }));

            const asked = await screen.findByRole('alertdialog', { name: 'Mark publications held elsewhere' });

            expect(asked.textContent).toContain('My Chapter is held under your own key. Marking it part of this collection continues it here');
            expect(state.collectionWrites).toStrictEqual([]);
            await user.click(within(asked).getByRole('button', { name: 'Cancel' }));

            await waitFor(() => expect(state.collectionWrites).toHaveLength(1));
            expect((await screen.findByRole('alert')).textContent).toBe('My Chapter was not marked part of the collection, since that would continue it here.');
            expect(state.edited).toStrictEqual([]);
        });

        it('marks a member held elsewhere where the reader continues', async () => {
            const { api, state } = reading();

            state.known[MINE] = titled(MINE, ALICE, 'My Chapter');
            state.targets[MINE] = MINE;
            go(`a/${ALICE}/collections`);
            render(<App api={api} />);
            const user = userEvent.setup();

            await making(user);
            await user.click(screen.getByRole('button', { name: 'Publish' }));
            await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Continue' }));

            await waitFor(() => expect(state.edited).toStrictEqual([
                { did: MINE, object: { kind: 'post', title: 'My Chapter', text: 'My Chapter, the text.', relations: [PART] } },
            ]));
        });

        it('asks before adding to a collection held elsewhere from the menu, and writes nothing on Cancel', async () => {
            const { api, state } = reading();

            mineHere(state);
            state.known[BOOK] = book(ALICE);
            state.collectionObjects = [state.known[BOOK]];
            state.collectionEntries[BOOK] = [{ did: ONE }];
            go(`p/${MINE}`);
            render(<App api={api} />);
            const user = userEvent.setup();

            await choose(user, 'Add to collection…');
            const adding = await screen.findByRole('region', { name: 'Add to collection' });

            await within(adding).findByRole('option', { name: 'A Living Book' });
            await user.click(within(adding).getByRole('button', { name: 'Add' }));
            const asked = await screen.findByRole('alertdialog', { name: 'Continue here' });

            expect(asked.textContent).toContain('A Living Book is held under your own key. Adding this publication to the collection continues it here');
            await user.click(within(asked).getByRole('button', { name: 'Cancel' }));
            expect(screen.queryByRole('alertdialog')).toBeNull();
            expect(state.collectionWrites).toStrictEqual([]);
            expect(state.edited).toStrictEqual([]);

            await user.click(within(adding).getByRole('button', { name: 'Add' }));
            await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Continue' }));
            expect(await within(adding).findByRole('status')).toBeTruthy();
            expect(state.collectionWrites).toHaveLength(1);
            expect(state.edited).toHaveLength(1);
        });

        it('adds nothing from the menu where the publication cannot be marked', async () => {
            const { api, state } = reading();

            mineHere(state);
            delete state.targets[MINE];
            state.known[BOOK] = under(book(ALICE), 'did:cid:grant');
            state.collectionObjects = [state.known[BOOK]];
            state.collectionEntries[BOOK] = [{ did: ONE }];
            go(`p/${MINE}`);
            render(<App api={api} />);
            const user = userEvent.setup();

            await choose(user, 'Add to collection…');
            const adding = await screen.findByRole('region', { name: 'Add to collection' });

            await within(adding).findByRole('option', { name: 'A Living Book' });
            await user.click(within(adding).getByRole('button', { name: 'Add' }));
            expect((await within(adding).findByRole('alert')).textContent).toMatch(/^This publication cannot be marked part of the collection: .* Nothing was added\.$/);
            expect(state.collectionWrites).toStrictEqual([]);
        });
    });

    it('offers no "Add to collection…" while a move of the publication waits, and closes one already open', async () => {
        const { api, state } = reading();

        mineHere(state);
        state.known[BOOK] = under(book(ALICE), 'did:cid:grant');
        state.collectionObjects = [state.known[BOOK]];
        go(`p/${MINE}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await choose(user, 'Add to collection…');
        await screen.findByRole('region', { name: 'Add to collection' });

        const key = `memepool.moved.${ALICE}`;

        localStorage.setItem(key, JSON.stringify([{ did: MINE, to: 'own', where: 'your own key' }]));
        act(() => { window.dispatchEvent(new StorageEvent('storage', { key })); });
        expect(await screen.findByText('Moving to your own key.')).toBeTruthy();
        expect(screen.queryByRole('region', { name: 'Add to collection' })).toBeNull();
        expect(await offered(user)).not.toContain('Add to collection…');
    });

    it('opens a neighbour at the version its entry fixes', async () => {
        const { api, state } = reading();

        state.known[MINE] = titled(MINE, BOB, 'Chapter Three', { publishedIn: [{ did: BOOK, title: 'A Living Book', previous: TWO, previousVersion: 'two1' }] });
        go(`p/${MINE}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        const line = await waitFor(() => {
            const found = document.querySelector<HTMLElement>('.in-collection');

            expect(found?.textContent).toBe('In A Living Book · Previous: Chapter Two');
            return found!;
        });

        await user.click(within(line).getByRole('link', { name: 'Chapter Two' }));
        await waitFor(() => expect(window.location.pathname).toBe(`/p/${TWO}`));
        expect(await screen.findByText('The first draft.')).toBeTruthy();
        expect(api.revision).toHaveBeenCalledWith(TWO, 'two1');
    });

    it('names the members of a collection being edited from its contents, and reads the others a few at a time', async () => {
        const { api, state } = reading();
        const others = Array.from({ length: 20 }, (_, n) => `did:cid:bagaaieramember${n}`);

        for (const [n, did] of others.entries()) {
            state.known[did] = titled(did, BOB, `Member ${n}`);
        }
        state.known[BOOK] = under(book(ALICE, { contents: [{ did: ONE, publication: state.known[ONE] }] }), 'did:cid:grant');
        state.collectionEntries[BOOK] = [{ did: ONE }, ...others.map(did => ({ did }))];

        let flying = 0;
        let most = 0;
        const asked: string[] = [];

        vi.mocked(api.publication).mockImplementation(async (did: string) => {
            asked.push(did);
            if (!others.includes(did)) {
                return state.known[did];
            }
            flying += 1;
            most = Math.max(most, flying);
            await new Promise(resolve => setTimeout(resolve, 5));
            flying -= 1;

            return state.known[did];
        });
        go(`p/${BOOK}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        const editor = await screen.findByRole('region', { name: 'Edit collection' });

        await within(editor).findByText('Member 19');
        expect(within(editor).getByText('Chapter One')).toBeTruthy();
        expect(most).toBeLessThanOrEqual(6);
        expect(asked).not.toContain(ONE);
    });

    it('offers every one of the reader\'s collections to add to, beyond the first page', async () => {
        const { api, state } = reading();

        mineHere(state);
        state.collectionObjects = Array.from({ length: 60 }, (_, n) => under(post(`did:cid:bagaaierashelf${n}`, ALICE, '', {
            memeplex: { kind: 'collection', author: ALICE, title: `Shelf ${n}`, content: { cid: 'bafyshelf', type: 'application/json', bytes: 30 } },
        }), 'did:cid:grant'));
        go(`p/${MINE}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await choose(user, 'Add to collection…');
        const adding = await screen.findByRole('region', { name: 'Add to collection' });

        await within(adding).findByRole('option', { name: 'Shelf 59' });
        expect(within(adding).getAllByRole('option')).toHaveLength(60);
    });

    it('lists the reader\'s collection on their Collections tab as an edit that waits left it', async () => {
        const { api, state } = reading();

        state.collectionObjects = [under(book(ALICE), 'did:cid:grant')];
        state.unanchored[BOOK] = { versionId: 'op-later', memeplex: { ...state.collectionObjects[0].memeplex!, title: 'A Revised Book', subtitle: 'In more parts' } };
        go(`a/${ALICE}/collections`);
        render(<App api={api} />);

        expect(await screen.findByRole('link', { name: 'A Revised Book' })).toBeTruthy();
        expect(screen.getByText('In more parts')).toBeTruthy();
        expect(screen.queryByText('A Living Book')).toBeNull();
    });

    it('refuses to list a collection in itself, through any object of its chain', async () => {
        const { api, state } = reading();
        const NEXT = 'did:cid:bagaaierabooknext';

        state.known[BOOK] = under(book(ALICE, { chain: [BOOK, NEXT], head: NEXT }), 'did:cid:grant');
        state.known[NEXT] = state.known[BOOK];
        state.unanchored[NEXT] = { versionId: `op-${BOOK}`, memeplex: state.known[BOOK].memeplex! };
        state.collectionEntries[BOOK] = [{ did: ONE }];
        go(`p/${BOOK}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        const editor = await screen.findByRole('region', { name: 'Edit collection' });

        await user.type(within(editor).getByLabelText('Member'), NEXT);
        await user.click(within(editor).getByRole('button', { name: 'Add' }));
        expect((await within(editor).findByRole('alert')).textContent).toBe('A collection cannot list itself.');
        expect(within(editor).queryByRole('button', { name: 'Remove 2' })).toBeNull();
    });

    it('does not offer a collection to be added to itself', async () => {
        const { api, state } = reading();
        const SHELF = 'did:cid:bagaaierashelf';

        state.known[BOOK] = under(book(ALICE), 'did:cid:grant');
        state.collectionObjects = [state.known[BOOK], under(post(SHELF, ALICE, '', {
            memeplex: { kind: 'collection', author: ALICE, title: 'Shelf', content: { cid: 'bafyshelf', type: 'application/json', bytes: 30 } },
        }), 'did:cid:grant')];
        go(`p/${BOOK}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await choose(user, 'Add to collection…');
        const adding = await screen.findByRole('region', { name: 'Add to collection' });

        await within(adding).findByRole('option', { name: 'Shelf' });
        expect(within(adding).getAllByRole('option').map(each => each.textContent)).toStrictEqual(['Shelf']);
    });

    it('offers nothing to save where the service cannot give the entries a change would be made from', async () => {
        const { api, state } = reading();

        state.known[BOOK] = under(book(ALICE), 'did:cid:grant');
        vi.mocked(api.collectionEntries).mockRejectedValue(new ApiError(502, 'the object a change would be made to could not be found'));
        go(`p/${BOOK}`);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Edit' }));

        expect((await screen.findByRole('alert')).textContent).toBe('the object a change would be made to could not be found');
        expect(screen.queryByRole('region', { name: 'Edit collection' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    });
});

describe('passages', () => {
    const CAROL = 'did:cid:bagaaieracarolcarolcarolcarolcarolcarolcarolcarolcarolcarol';
    const TEXT = 'Every post on Memepool is a DID, and naïve 😀 readers know it.';
    const encode = (text: string) => new TextEncoder().encode(text);
    // The passage of `words` in a source, by bytes, at its `nth` occurrence.
    const passageOf = (source: string, words: string, nth = 0) => {
        let at = -1;

        for (let count = 0; count <= nth; count += 1) {
            at = source.indexOf(words, at + 1);
        }

        const start = encode(source.slice(0, at)).length;

        return { start, end: start + encode(words).length, exact: words };
    };
    const replyTo = (did: string, text: string, version: string, passage?: unknown, target = 'did:cid:1'): Publication => ({
        ...post(did, ALICE, text),
        memeplex: { kind: 'reply', author: ALICE, text, target, targetVersion: version, ...(passage ? { passage } : {}) },
    });
    // The marked words of the open post's text.
    const marked = () => [...document.querySelectorAll('mark.passage')].filter(each => !each.closest('[hidden]')).map(each => each.textContent);
    const quotes = () => [...document.querySelectorAll('.passage-quote')].filter(each => !each.closest('[hidden]')).map(each => each.textContent);
    // The open post's text, where a selection can be made.
    const openText = () => waitFor(() => {
        const found = document.querySelector<HTMLElement>('.markdown [data-t]')?.closest<HTMLElement>('.markdown');

        if (!found) {
            throw new Error('no text to select in');
        }

        return found;
    });
    // Selects `words` in the open post's text and lets go.
    const select = async (words: string) => {
        const root = await openText();
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const nodes: Text[] = [];

        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            nodes.push(node as Text);
        }

        const all = nodes.map(each => each.data).join('');
        const from = all.indexOf(words);
        const to = from + words.length;
        const point = (offset: number): [Node, number] => {
            let passed = 0;

            for (const node of nodes) {
                if (offset <= passed + node.data.length) {
                    return [node, offset - passed];
                }
                passed += node.data.length;
            }
            throw new Error('outside the text');
        };
        const range = document.createRange();

        range.setStart(...point(from));
        range.setEnd(...point(to));
        document.getSelection()!.removeAllRanges();
        document.getSelection()!.addRange(range);
        fireEvent.mouseUp(root);
    };

    // jsdom has no layout and no scrollIntoView: what is scrolled to is recorded.
    const scrolled: Element[] = [];

    beforeEach(() => {
        scrolled.length = 0;
        Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); } as Element['scrollIntoView'];
    });

    afterEach(() => {
        document.getSelection()?.removeAllRanges();
        delete (Element.prototype as Partial<Element>).scrollIntoView;
    });

    it('shows a reply\'s quote and marks its passage where the passage holds, and shows where it is', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', BOB, TEXT)] });
        vi.mocked(api.thread).mockResolvedValue([
            { publication: replyTo('did:cid:r1', 'About the readers.', 'op-did:cid:1', passageOf(TEXT, 'naïve 😀 readers')), depth: 1 },
            { publication: replyTo('did:cid:r2', 'A plain reply.', 'op-did:cid:1'), depth: 1 },
        ]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await screen.findByText('About the readers.');

        await waitFor(() => expect(marked()).toStrictEqual(['naïve 😀 readers']));
        expect(quotes()).toStrictEqual(['naïve 😀 readers']);
        // The quote is above the reply's own text.
        const reply = screen.getByText('About the readers.').closest('article')!;
        expect(reply.querySelector('.passage-quote')!.compareDocumentPosition(screen.getByText('About the readers.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        // Clicking the mark outlines the reply on it, and no other.
        await user.click(document.querySelector('mark.passage')!);
        expect(reply.parentElement!.classList.contains('marked')).toBe(true);
        expect(scrolled).toStrictEqual([reply.parentElement]);
        expect(screen.getByText('A plain reply.').closest('article')!.parentElement!.classList.contains('marked')).toBe(false);

        // The quote shows where it is in the text, which outlines nothing more.
        await user.click(within(reply).getByRole('button', { name: 'naïve 😀 readers' }));
        expect(document.activeElement).toBe(document.querySelector('mark.passage'));
        expect(scrolled).toStrictEqual([reply.parentElement, document.querySelector('mark.passage')]);
    });

    it('shows nothing of a passage that does not hold, and the reply is one on the whole post', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', BOB, TEXT)] });
        const right = passageOf(TEXT, 'Memepool');
        vi.mocked(api.thread).mockResolvedValue([
            // The words are not at those offsets.
            { publication: replyTo('did:cid:r1', 'Wrong place.', 'op-did:cid:1', { ...right, start: right.start + 1, end: right.end + 1 }), depth: 1 },
            // Words that are not in the post at all.
            { publication: replyTo('did:cid:r2', 'Made up.', 'op-did:cid:1', { start: 0, end: 5, exact: 'Never' }), depth: 1 },
            // A range that splits a character.
            { publication: replyTo('did:cid:r3', 'Split.', 'op-did:cid:1', { ...passageOf(TEXT, '😀'), end: passageOf(TEXT, '😀').end - 1 }), depth: 1 },
        ]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await screen.findByText('Split.');
        await openText();

        expect(marked()).toStrictEqual([]);
        expect(quotes()).toStrictEqual([]);
        expect(screen.queryByText('Never')).toBeNull();
    });

    it('marks a passage of an article\'s body, read as bytes, inside its Markdown, and with math and dollars in it', async () => {
        const body = '# A heading\n\nIt costs $5 and *naïve* $x^2$ readers pay $10.\n\n- one 😀 item\n- two\n';
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({
            me: granted,
            timeline: [{ ...post('did:cid:1', BOB, ''), memeplex: { kind: 'post', author: BOB, title: 'On DIDs', content: { cid: 'bafkreibody', type: 'text/markdown', bytes: 1 } } }],
        });
        state.bodies.bafkreibody = body;
        vi.mocked(api.thread).mockResolvedValue([
            { publication: replyTo('did:cid:r1', 'On the heading.', 'op-did:cid:1', passageOf(body, 'heading')), depth: 1 },
            { publication: replyTo('did:cid:r2', 'On the price.', 'op-did:cid:1', passageOf(body, 'naïve* $x^2$ readers pay $10')), depth: 1 },
            { publication: replyTo('did:cid:r3', 'Across.', 'op-did:cid:1', passageOf(body, '😀 item\n- two')), depth: 1 },
        ]);
        window.history.replaceState(null, '', '/articles');
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await screen.findByText('Across.');

        await waitFor(() => expect(marked()).toStrictEqual(['heading', 'naïve', ' ', expect.stringContaining('x'), ' readers pay $10', '😀 item', 'two']));
        expect(document.querySelector('h1 mark')?.textContent).toBe('heading');
        // The math is rendered inside its mark, and the prices are text.
        expect(document.querySelector('mark.passage .katex')).not.toBeNull();
        expect(document.querySelector('.article')!.textContent).toContain('It costs $5 and naïve');
        expect(quotes()).toStrictEqual(['heading', 'naïve* $x^2$ readers pay $10', '😀 item\n- two']);
        window.history.replaceState(null, '', '/');
    });

    it('places a reply to an earlier version where its quote occurs once in the version shown, and not where it occurs twice', async () => {
        const v1 = 'First words, and the claim.';
        const latest = 'New opening. And the claim. And the claim is twice? No: the claim.';
        const once = 'New opening';
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const root: Publication = {
            ...post('did:cid:1', BOB, latest),
            current: 1,
            versions: [
                { opid: 'v1', type: 'create', outcome: 'attributed', position: { block: 1, time: '2026-11-21T12:00:00Z' } },
                { opid: 'v2', type: 'update', outcome: 'attributed', position: { block: 2, time: '2026-11-22T12:00:00Z' } },
            ],
        };
        const { api } = services({ me: granted, timeline: [root] });
        vi.mocked(api.thread).mockResolvedValue([
            // Made on v1, whose words occur once in the latest.
            { publication: replyTo('did:cid:r1', 'On the opening.', 'v1', { ...passageOf(v1, 'First words'), exact: once }), depth: 1 },
            // Made on v1, whose words occur three times in the latest.
            { publication: replyTo('did:cid:r2', 'On the claim.', 'v1', passageOf(v1, 'the claim')), depth: 1 },
        ]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await screen.findByText('On the claim.');

        await waitFor(() => expect(marked()).toStrictEqual([once]));
        expect(quotes()).toStrictEqual([once]);
        // The other is listed as made on another version, as before.
        expect(screen.getAllByText(/This answered an earlier version/)).toHaveLength(2);

        // With only the responses to this version, nothing made on another is marked.
        await user.click(screen.getByLabelText('Only responses to this version'));
        await waitFor(() => expect(marked()).toStrictEqual([]));
    });

    it('marks a passage a labeller labelled, with the label, and does not collapse the post', async () => {
        siteNames(CAROL);
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', BOB, TEXT)] });
        // The indexer never marks a label on a passage as hiding; one that says so collapses nothing either.
        state.labels['did:cid:1'] = [
            { tag: 'disputed', author: CAROL, passage: passageOf(TEXT, 'is a DID') },
            { tag: 'spam', author: CAROL, passage: passageOf(TEXT, 'Memepool'), hides: true },
        ];
        render(<App api={api} />);
        const user = userEvent.setup();

        // Listed, it is not collapsed, and its passage labels are listed apart.
        const listed = await screen.findByText(TEXT);
        expect(document.querySelector('.collapsed')).toBeNull();
        expect(listed.closest('article')!.querySelector('.labels')!.textContent).toMatch(/^Passages labelled disputed by .*; spam by /);
        // A list cannot check a passage, so nothing in it is marked.
        expect(marked()).toStrictEqual([]);

        await user.click(await toOpen());
        await waitFor(() => expect(marked()).toStrictEqual(['Memepool', 'is a DID']));
        expect([...document.querySelectorAll('.passage-label')].map(each => each.textContent)).toStrictEqual(['spam', 'disputed']);
        expect(document.querySelector('.collapsed')).toBeNull();
        document.head.querySelectorAll('meta[name="memepool:labellers"]').forEach(tag => tag.remove());
    });

    it('replies to a selected passage, with its offsets in bytes, and shows the reply at its place while it waits', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', BOB, TEXT)] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await select('naïve 😀 readers');
        await user.click(await screen.findByRole('button', { name: 'Reply to this' }));
        expect(screen.queryByRole('button', { name: 'Review this' })).toBeNull();

        // The composer shows the quote, which can be removed.
        const composer = screen.getByLabelText('Reply').closest('.composer')!;
        expect(composer.querySelector('.passage-quote')!.textContent).toBe('naïve 😀 readers');
        await user.type(screen.getByLabelText('Reply'), 'About them.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));

        expect(state.published).toStrictEqual([{
            kind: 'reply', target: 'did:cid:1', targetVersion: 'op-did:cid:1', text: 'About them.', passage: passageOf(TEXT, 'naïve 😀 readers'),
        }]);
        // Bytes, which are not the 16 code units JavaScript counts.
        expect(state.published[0].passage).toMatchObject({ start: 37, end: 56 });
        // The reply that waits is shown with its quote, at its place.
        await waitFor(() => expect(marked()).toStrictEqual(['naïve 😀 readers']));
        expect(quotes()).toStrictEqual(['naïve 😀 readers']);
        expect(composer.querySelector('.passage-quote')).toBeNull();

        // A quote taken away leaves a reply to the whole post.
        await select('Memepool');
        await user.click(await screen.findByRole('button', { name: 'Reply to this' }));
        await user.click(within(composer as HTMLElement).getByRole('button', { name: 'Remove' }));
        await user.type(screen.getByLabelText('Reply'), 'On all of it.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        expect(state.published[1]).toStrictEqual({ kind: 'reply', target: 'did:cid:1', targetVersion: 'op-did:cid:1', text: 'On all of it.' });
    });

    it('tags a selected passage, and shows the tag on it', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', BOB, TEXT)] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await select('is a DID');
        await user.click(await screen.findByRole('button', { name: 'Tag this' }));

        const tagging = screen.getByRole('group', { name: 'Tag the passage' });
        expect(tagging.querySelector('.passage-quote')!.textContent).toBe('is a DID');
        await user.type(within(tagging).getByLabelText('Tag'), 'Disputed');
        await user.click(within(tagging).getByRole('button', { name: 'Add tag' }));

        expect(state.published).toStrictEqual([{ kind: 'tag', target: 'did:cid:1', targetVersion: 'op-did:cid:1', tag: 'disputed', passage: passageOf(TEXT, 'is a DID') }]);
        expect(screen.queryByRole('group', { name: 'Tag the passage' })).toBeNull();
        // The tag waits, and is shown on its passage.
        await waitFor(() => expect(marked()).toStrictEqual(['is a DID']));
        await user.click(document.querySelector('mark.passage')!);
        expect(document.querySelector('.on-passage')!.textContent).toMatch(/^Tagged here: disputed by /);
    });

    it('counts in the badges only tags on the whole post, and removes a tag on a passage only at its mark', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', BOB, TEXT)] });
        const onPassage = passageOf(TEXT, 'is a DID');
        state.responses = {
            boosts: [],
            tags: [
                {
                    tag: 'disputed', authors: [ALICE, CAROL], applied: [
                        { did: 'did:cid:t1', author: ALICE, grant: 'did:cid:grant', version: 'op-did:cid:1', passage: onPassage },
                        { did: 'did:cid:t2', author: ALICE, grant: 'did:cid:grant', version: 'op-did:cid:1' },
                        { did: 'did:cid:t3', author: CAROL, grant: 'did:cid:other', version: 'op-did:cid:1', passage: onPassage },
                    ],
                },
                { tag: 'sharp', authors: [CAROL], applied: [{ did: 'did:cid:t4', author: CAROL, grant: 'did:cid:other', version: 'op-did:cid:1', passage: onPassage }] },
            ],
        };
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        // Alice's tag on the whole post is the only one counted; Carol's tags are on the passage.
        const badge = await screen.findByRole('button', { name: 'Remove tag disputed, 1' });
        expect(screen.queryByRole('button', { name: /sharp/ })).toBeNull();
        await waitFor(() => expect(marked()).toStrictEqual(['is a DID']));

        // Pressing her badge takes back her tag on the whole post, and not the one on the passage.
        await user.click(badge);
        expect(vi.mocked(api.withdraw).mock.calls.map(([did]) => did)).toStrictEqual(['did:cid:t2']);
        await waitFor(() => expect(screen.queryByRole('button', { name: /disputed/ })).toBeNull());
        expect(marked()).toStrictEqual(['is a DID']);

        // Her tag on the passage is listed at its mark, where she can take it back; Carol's are not hers to.
        await user.click(document.querySelector('mark.passage')!);
        expect(document.querySelector('.on-passage')!.textContent).toMatch(/^Tagged here: disputed by .*; disputed by .*; sharp by /);
        expect(screen.getAllByRole('button', { name: /from this passage$/ })).toHaveLength(1);
        await user.click(screen.getByRole('button', { name: 'Remove tag disputed from this passage' }));
        expect(vi.mocked(api.withdraw).mock.calls.map(([did]) => did)).toStrictEqual(['did:cid:t2', 'did:cid:t1']);
        await waitFor(() => expect(screen.queryByRole('button', { name: /from this passage$/ })).toBeNull());
    });

    it('does not take back a tag on a passage while a response is being made', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', BOB, TEXT)] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await select('is a DID');
        await user.click(await screen.findByRole('button', { name: 'Tag this' }));
        // The service has not answered: the tag has no DID yet.
        vi.mocked(api.publish).mockImplementationOnce(() => new Promise(() => {}));
        const tagging = screen.getByRole('group', { name: 'Tag the passage' });
        await user.type(within(tagging).getByLabelText('Tag'), 'disputed');
        await user.click(within(tagging).getByRole('button', { name: 'Add tag' }));

        await waitFor(() => expect(marked()).toStrictEqual(['is a DID']));
        await user.click(document.querySelector('mark.passage')!);
        const remove = screen.getByRole('button', { name: 'Remove tag disputed from this passage' }) as HTMLButtonElement;
        expect(remove.disabled).toBe(true);
        fireEvent.click(remove);
        expect(api.withdraw).not.toHaveBeenCalled();
    });

    it('offers to take back a tag on a passage only where its badge would', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        // A grant that allows no tags, so a tag held under another grant cannot be continued here.
        const { api, state } = services({ me: { ...granted, actions: ['memeplex:post', 'memeplex:reply'] }, timeline: [post('did:cid:1', BOB, TEXT)] });
        const onPassage = passageOf(TEXT, 'is a DID');
        state.responses = {
            boosts: [],
            tags: [
                { tag: 'disputed', authors: [ALICE], applied: [{ did: 'did:cid:t1', author: ALICE, grant: 'did:cid:elsewhere', version: 'op-did:cid:1', passage: onPassage }] },
                { tag: 'sharp', authors: [ALICE], applied: [{ did: 'did:cid:t2', author: ALICE, grant: 'did:cid:grant', version: 'op-did:cid:1', passage: onPassage }] },
            ],
        };
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await waitFor(() => expect(marked()).toStrictEqual(['is a DID']));
        await user.click(document.querySelector('mark.passage')!);
        expect(document.querySelector('.on-passage')!.textContent).toMatch(/^Tagged here: disputed by .*; sharp by /);
        expect(screen.getAllByRole('button', { name: /from this passage$/ }).map(each => each.getAttribute('aria-label'))).toStrictEqual(['Remove tag sharp from this passage']);
    });

    it('offers to take back the reader\'s tag on a passage that has no mark in the version shown', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', BOB, TEXT)] });
        state.responses = {
            boosts: [],
            tags: [{
                tag: 'disputed', authors: [ALICE, CAROL], applied: [
                    // Words that are not at those offsets, so nothing is marked.
                    { did: 'did:cid:t1', author: ALICE, grant: 'did:cid:grant', version: 'op-did:cid:1', passage: { start: 0, end: 8, exact: 'Not here' } },
                    { did: 'did:cid:t2', author: CAROL, grant: 'did:cid:other', version: 'op-did:cid:1', passage: { start: 0, end: 8, exact: 'Not here' } },
                ],
            }],
        };
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        const remove = await screen.findByRole('button', { name: 'Remove your tag disputed on a passage' });
        expect(marked()).toStrictEqual([]);
        // Its words are unchecked, so they are not shown.
        expect(document.querySelector('.off-passage')!.textContent).toContain('disputed');
        expect(document.body.textContent).not.toContain('Not here');
        // Not counted in a badge.
        expect(screen.queryByRole('button', { name: /^(Add|Remove) tag disputed, / })).toBeNull();
        await user.click(remove);
        expect(vi.mocked(api.withdraw).mock.calls.map(([did]) => did)).toStrictEqual(['did:cid:t1']);
        await waitFor(() => expect(screen.queryByRole('button', { name: /on a passage$/ })).toBeNull());
    });

    it('looks for a quote of another version once in a version, however often the passages are placed', async () => {
        const v1 = 'First words, and the claim.';
        const latest = 'New opening. And the claim.';
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const root: Publication = {
            ...post('did:cid:1', BOB, latest),
            current: 1,
            versions: [
                { opid: 'v1', type: 'create', outcome: 'attributed', position: { block: 1, time: '2026-11-21T12:00:00Z' } },
                { opid: 'v2', type: 'update', outcome: 'attributed', position: { block: 2, time: '2026-11-22T12:00:00Z' } },
            ],
        };
        const { api } = services({ me: granted, timeline: [root] });
        // A new list at each read, as the indexer gives.
        vi.mocked(api.thread).mockImplementation(async () => [
            { publication: replyTo('did:cid:r1', 'On the opening.', 'v1', { ...passageOf(v1, 'First words'), exact: 'New opening' }), depth: 1 },
        ]);
        const scans = () => vi.mocked(passageAgain).mock.calls.filter(([, exact]) => exact === 'New opening').length;
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await waitFor(() => expect(marked()).toStrictEqual(['New opening']));
        const before = scans();

        expect(before).toBe(1);
        // The thread read again places the passages again.
        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() => expect(vi.mocked(api.thread).mock.calls.length).toBeGreaterThan(1));
        await user.click(document.querySelector('mark.passage')!);
        await waitFor(() => expect(marked()).toStrictEqual(['New opening']));
        expect(scans()).toBe(before);
    });

    it('does not mark the passage of a waiting reply the service says will never be published', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        localStorage.setItem(`memepool.waiting.${ALICE}`, JSON.stringify([
            { did: 'did:cid:never', text: 'Never published.', target: 'did:cid:1', version: 'op-did:cid:1', passage: passageOf(TEXT, 'is a DID'), failed: true },
            { did: 'did:cid:waits', text: 'Waits.', target: 'did:cid:1', version: 'op-did:cid:1', passage: passageOf(TEXT, 'Memepool') },
        ]));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', BOB, TEXT)] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await waitFor(() => expect(marked()).toStrictEqual(['Memepool']));
    });

    it('does not mark the passage of a reply the indexer shows withdrawn', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', BOB, TEXT)] });
        vi.mocked(api.thread).mockResolvedValue([
            { publication: { ...replyTo('did:cid:r1', 'Gone now.', 'op-did:cid:1', passageOf(TEXT, 'is a DID')), state: 'withdrawn' }, depth: 1 },
            { publication: replyTo('did:cid:r2', 'Still here.', 'op-did:cid:1', passageOf(TEXT, 'Memepool')), depth: 1 },
        ]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await screen.findByText('Still here.');
        await waitFor(() => expect(marked()).toStrictEqual(['Memepool']));
    });

    it('does not mark the reader\'s waiting reply under an earlier version, where it is not shown', async () => {
        const old = 'Old text: Memepool is here.';
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const root: Publication = {
            ...post('did:cid:1', BOB, TEXT),
            current: 1,
            versions: [
                { opid: 'v1', type: 'create', outcome: 'attributed', position: { block: 1, time: '2026-11-21T12:00:00Z' } },
                { opid: 'v2', type: 'update', outcome: 'attributed', position: { block: 2, time: '2026-11-22T12:00:00Z' } },
            ],
        };
        const { api, state } = services({ me: granted, timeline: [root] });
        state.known['did:cid:1'] = root;
        state.revisions['did:cid:1 v1'] = { ...root, current: 0, memeplex: { kind: 'post', author: BOB, text: old } };
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await select('Memepool');
        await user.click(await screen.findByRole('button', { name: 'Reply to this' }));
        await user.type(screen.getByLabelText('Reply'), 'About that.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        await waitFor(() => expect(marked()).toStrictEqual(['Memepool']));

        await user.selectOptions(screen.getByLabelText('Version'), 'v1');
        await screen.findByText(old);
        // Every response, so that one made on another version would be placed by its words.
        const only = screen.getByLabelText('Only responses to this version') as HTMLInputElement;
        if (only.checked) {
            await user.click(only);
        }
        await waitFor(() => expect(only.checked).toBe(false));
        expect(marked()).toStrictEqual([]);
    });

    it('treats a passage that covers only what is not shown as unmarked, for tags and replies', async () => {
        const text = 'See [the docs](https://example.com/docs) now.';
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', BOB, text)] });
        const address = passageOf(text, 'https://example.com/docs');
        state.responses = {
            boosts: [],
            tags: [{ tag: 'dead-link', authors: [ALICE], applied: [{ did: 'did:cid:t1', author: ALICE, grant: 'did:cid:grant', version: 'op-did:cid:1', passage: address }] }],
        };
        vi.mocked(api.thread).mockResolvedValue([
            { publication: replyTo('did:cid:r1', 'That address is gone.', 'op-did:cid:1', address), depth: 1 },
        ]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await screen.findByText('That address is gone.');
        // The tag can still be taken back, and the reply is shown without a quote.
        expect(await screen.findByRole('button', { name: 'Remove your tag dead-link on a passage' })).toBeTruthy();
        expect(marked()).toStrictEqual([]);
        expect(quotes()).toStrictEqual([]);
    });

    it('keeps a passage chosen while a tag or reply on another is being published', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', BOB, TEXT)] });
        let answer: ((did: string) => void) | undefined;
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await select('is a DID');
        await user.click(await screen.findByRole('button', { name: 'Tag this' }));
        vi.mocked(api.publish).mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
        await user.type(within(screen.getByRole('group', { name: 'Tag the passage' })).getByLabelText('Tag'), 'disputed');
        await user.click(within(screen.getByRole('group', { name: 'Tag the passage' })).getByRole('button', { name: 'Add tag' }));
        await select('Memepool');
        await user.click(await screen.findByRole('button', { name: 'Tag this' }));
        await act(async () => { answer!('did:cid:t9'); });
        await waitFor(() => expect(api.publish).toHaveBeenCalledTimes(1));
        expect(screen.getByRole('group', { name: 'Tag the passage' }).querySelector('.passage-quote')!.textContent).toBe('Memepool');
        await user.click(within(screen.getByRole('group', { name: 'Tag the passage' })).getByRole('button', { name: 'Cancel' }));

        await select('naïve 😀 readers');
        await user.click(await screen.findByRole('button', { name: 'Reply to this' }));
        vi.mocked(api.publish).mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
        await user.type(screen.getByLabelText('Reply'), 'About them.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        await select('Memepool');
        await user.click(await screen.findByRole('button', { name: 'Reply to this' }));
        await act(async () => { answer!('did:cid:r9'); });
        const composer = screen.getByLabelText('Reply').closest('.composer')!;
        await waitFor(() => expect(api.publish).toHaveBeenCalledTimes(2));
        expect(composer.querySelector('.passage-quote')?.textContent).toBe('Memepool');
    });

    it('does not mark the passage of a reply the reader withdrew', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        localStorage.setItem(`memepool.withdrawn.${ALICE}`, JSON.stringify(['did:cid:r1']));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', BOB, TEXT)] });
        vi.mocked(api.thread).mockResolvedValue([
            { publication: replyTo('did:cid:r1', 'Taken back.', 'op-did:cid:1', passageOf(TEXT, 'is a DID')), depth: 1 },
            { publication: replyTo('did:cid:r2', 'Still here.', 'op-did:cid:1', passageOf(TEXT, 'Memepool')), depth: 1 },
        ]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await screen.findByText('Still here.');
        await waitFor(() => expect(marked()).toStrictEqual(['Memepool']));
    });

    it('quotes the passage of a reply to a continuation of the reply it answers', async () => {
        const parent = 'Parent words, and the rest.';
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', BOB, TEXT)] });
        vi.mocked(api.thread).mockResolvedValue([
            { publication: { ...replyTo('did:cid:r1', parent, 'op-did:cid:1'), chain: ['did:cid:r1', 'did:cid:r1c'], head: 'did:cid:r1c' }, depth: 1 },
            { publication: replyTo('did:cid:r2', 'On those words.', 'op-did:cid:r1c', passageOf(parent, 'Parent words'), 'did:cid:r1c'), depth: 2 },
        ]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await screen.findByText('On those words.');
        expect(quotes()).toStrictEqual(['Parent words']);
    });

    it('shows what is on a passage of an earlier version, and offers to take nothing back there', async () => {
        const old = 'Old words, and more.';
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const root: Publication = {
            ...post('did:cid:1', BOB, TEXT),
            current: 1,
            versions: [
                { opid: 'v1', type: 'create', outcome: 'attributed', position: { block: 1, time: '2026-11-21T12:00:00Z' } },
                { opid: 'v2', type: 'update', outcome: 'attributed', position: { block: 2, time: '2026-11-22T12:00:00Z' } },
            ],
        };
        const { api, state } = services({ me: granted, timeline: [root] });
        state.known['did:cid:1'] = root;
        state.revisions['did:cid:1 v1'] = { ...root, current: 0, memeplex: { kind: 'post', author: BOB, text: old } };
        state.responses = {
            boosts: [],
            tags: [{
                tag: 'dated', authors: [ALICE, CAROL], applied: [
                    { did: 'did:cid:t1', author: ALICE, grant: 'did:cid:grant', version: 'v1', passage: passageOf(old, 'Old words') },
                    { did: 'did:cid:t2', author: CAROL, grant: 'did:cid:other', version: 'v1', passage: passageOf(old, 'Old words') },
                ],
            }],
        };
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.selectOptions(await screen.findByLabelText('Version'), 'v1');
        await waitFor(() => expect(marked()).toStrictEqual(['Old words']));
        await user.click([...document.querySelectorAll('mark.passage')].find(each => !each.closest('[hidden]'))!);

        const details = [...document.querySelectorAll('.on-passage')].filter(each => !each.closest('[hidden]'));
        expect(details.map(each => each.textContent)).toStrictEqual([expect.stringMatching(/^Tagged here: dated by .*; dated by /)]);
        expect(screen.queryByRole('button', { name: /from this passage$/ })).toBeNull();
    });

    it('outlines and scrolls to a reply on a passage that waits to be anchored when its mark is chosen', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', BOB, TEXT)] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await select('is a DID');
        await user.click(await screen.findByRole('button', { name: 'Reply to this' }));
        await user.type(screen.getByLabelText('Reply'), 'About that.');
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        await waitFor(() => expect(marked()).toStrictEqual(['is a DID']));

        scrolled.length = 0;
        await user.click(document.querySelector('mark.passage')!);
        const wrapper = screen.getByText('About that.').closest('.marked');
        expect(wrapper).not.toBeNull();
        expect(scrolled).toStrictEqual([wrapper]);
    });

    it('follows the selection as it changes, and drops what it offers when the selection leaves the text', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', BOB, TEXT)] });
        vi.mocked(api.thread).mockResolvedValue([{ publication: replyTo('did:cid:r1', 'A plain reply.', 'op-did:cid:1'), depth: 1 }]);
        render(<App api={api} />);
        const user = userEvent.setup();
        // Moves the selection as the keyboard or a click elsewhere does: no pointer is let go in the text.
        const moveTo = (node: globalThis.Node, from: number, to: number) => {
            const range = document.createRange();

            range.setStart(node, from);
            range.setEnd(node, to);
            document.getSelection()!.removeAllRanges();
            document.getSelection()!.addRange(range);
            act(() => { document.dispatchEvent(new Event('selectionchange')); });
        };

        await user.click(await toOpen());
        await screen.findByText('A plain reply.');
        await select('is a DID');
        await screen.findByRole('group', { name: 'Selected passage' });

        // Extended with Shift+Arrow, which the text never sees a key go up for.
        const node = [...(await openText()).querySelectorAll('[data-t]')].map(each => each.firstChild as Text).find(each => each.data.includes('is a DID'))!;
        moveTo(node, node.data.indexOf('is a DID'), node.data.indexOf('is a DID') + 'is a DID, and'.length);
        await user.click(screen.getByRole('button', { name: 'Reply to this' }));
        expect(screen.getByLabelText('Reply').closest('.composer')!.querySelector('.passage-quote')!.textContent).toBe('is a DID, and');

        // A selection in a reply is not one in the post.
        await select('Memepool');
        await screen.findByRole('group', { name: 'Selected passage' });
        const inReply = screen.getByText('A plain reply.').firstChild as Text;
        moveTo(inReply, 0, 7);
        expect(screen.queryByRole('group', { name: 'Selected passage' })).toBeNull();
    });

    it('says, as a status, that a selection is too long to respond to', async () => {
        const long = `${'word '.repeat(250)}end.`;
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', BOB, long)] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await select(long.trim());
        expect((await screen.findByRole('status')).textContent).toMatch(/^A passage can be at most 1,000 characters/);
    });

    it('names each mark for what pressing it shows, marks the replies on it as current and says what is on it politely', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api, state } = services({ me: granted, timeline: [post('did:cid:1', BOB, TEXT)] });
        const on = passageOf(TEXT, 'is a DID');
        state.responses = {
            boosts: [],
            tags: [{ tag: 'disputed', authors: [CAROL], applied: [{ did: 'did:cid:t1', author: CAROL, grant: 'did:cid:other', version: 'op-did:cid:1', passage: on }] }],
        };
        vi.mocked(api.thread).mockResolvedValue([
            { publication: replyTo('did:cid:r1', 'On it.', 'op-did:cid:1', on), depth: 1 },
            { publication: replyTo('did:cid:r2', 'Also on it.', 'op-did:cid:1', on), depth: 1 },
        ]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        const mark = await screen.findByRole('button', { name: 'Show 2 replies and 1 tag on this passage' });
        expect(document.querySelector('[aria-current]')).toBeNull();

        await user.click(mark);
        expect([...document.querySelectorAll('[aria-current="true"]')].map(each => each.textContent)).toStrictEqual([
            expect.stringContaining('On it.'), expect.stringContaining('Also on it.'),
        ]);
        expect(document.querySelector('.on-passage')!.closest('[aria-live="polite"]')).not.toBeNull();
    });

    it('puts the keyboard in the tag panel when it opens, and back on the passage or the thread when it closes or a tag is removed', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: granted, timeline: [post('did:cid:1', BOB, TEXT)] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await select('Memepool');
        await user.click(await screen.findByRole('button', { name: 'Tag this' }));
        const panel = screen.getByRole('group', { name: 'Tag the passage' });
        expect(document.activeElement).toBe(within(panel).getByLabelText('Tag'));

        // Given up on: there is no mark to go back to, so the thread.
        await user.click(within(panel).getByRole('button', { name: 'Cancel' }));
        const thread = screen.getByRole('button', { name: 'Back' }).closest('section');
        expect(document.activeElement).toBe(thread);

        await select('is a DID');
        await user.click(await screen.findByRole('button', { name: 'Tag this' }));
        await user.type(within(screen.getByRole('group', { name: 'Tag the passage' })).getByLabelText('Tag'), 'disputed');
        await user.click(within(screen.getByRole('group', { name: 'Tag the passage' })).getByRole('button', { name: 'Add tag' }));
        // Tagged: back on its mark.
        await waitFor(() => expect(document.activeElement).toBe(document.querySelector('mark.passage[tabindex]')));

        await user.keyboard('{Enter}');
        await user.click(await screen.findByRole('button', { name: 'Remove tag disputed from this passage' }));
        // Its mark is gone with it, so the thread.
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove tag disputed from this passage' })).toBeNull());
        await waitFor(() => expect(document.activeElement).toBe(thread));
    });

    it('reviews a selected passage of a paper, taking in all of math the selection starts in', async () => {
        const body = 'We prove $a+b$ converges, as the text says.';
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const paper: Publication = {
            ...post('did:cid:1', BOB, ''),
            memeplex: { kind: 'paper', author: BOB, title: 'Convergent Replay', summary: 'About it.', authors: [BOB], content: { cid: 'bafypaper', type: 'text/markdown', bytes: 1 } },
        };
        const { api, state } = services({ me: granted, timeline: [paper] });
        state.bodies.bafypaper = body;
        window.history.replaceState(null, '', '/papers');
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        const root = await openText();
        // From inside the math to the end of "converges".
        const inMath = root.querySelector('.katex .mord')!.firstChild!;
        const after = [...root.querySelectorAll('[data-t]')].map(each => each.firstChild as Text).find(each => each.data.includes('converges'))!;
        const range = document.createRange();

        range.setStart(inMath, 0);
        range.setEnd(after, after.data.indexOf('converges') + 'converges'.length);
        document.getSelection()!.removeAllRanges();
        document.getSelection()!.addRange(range);
        fireEvent.mouseUp(root);

        await user.click(await screen.findByRole('button', { name: 'Review this' }));
        expect(document.activeElement).toBe(screen.getByLabelText('Verdict'));
        await user.type(screen.getByLabelText('Verdict'), 'accept');
        await user.type(screen.getByLabelText('Reply'), 'The proof holds.');
        await user.click(screen.getByRole('button', { name: 'Publish review' }));

        expect(state.published).toStrictEqual([{
            kind: 'reply', target: 'did:cid:1', targetVersion: 'op-did:cid:1', text: 'The proof holds.', verdict: 'accept', passage: passageOf(body, '$a+b$ converges'),
        }]);
        window.history.replaceState(null, '', '/');
    });

    it('offers nothing for a selection to a reader whose grant allows no reply or tag', async () => {
        localStorage.setItem('memepool.follows', JSON.stringify([BOB]));
        const { api } = services({ me: { ...granted, actions: ['memeplex:post'] }, timeline: [post('did:cid:1', BOB, TEXT)] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await screen.findByText(TEXT);
        expect(document.querySelector('.markdown [data-t]')).toBeNull();
        expect(screen.queryByRole('group', { name: 'Selected passage' })).toBeNull();
    });
});

describe('drafts', () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 8, 0, minute)).toISOString();
    const draft = (fields: Record<string, unknown>, revision: string, more: Partial<Draft> = {}): Draft => ({ fields, revision, updated: at(1), ...more });
    const record = (key: string, current: Draft, others: Draft[] = [], reader = ALICE): DraftRecord => ({ reader, key, current, others });
    const stored = async (key: string) => (await readDrafts(ALICE))[key];
    // Another tab of this browser writes a draft, and says so as the pages do.
    const otherTab = async (written: DraftRecord) => {
        await storeDrafts([written]);
        const channel = new BroadcastChannel('memepool-drafts');

        channel.postMessage({ reader: written.reader, key: written.key });
        channel.close();
    };
    // Writes what the page holds, as it does when the page is hidden or closed.
    const leave = () => fireEvent(window, new Event('pagehide'));
    const postBox = async () => (await screen.findByLabelText('Post')) as HTMLTextAreaElement;
    // Storing in the browser's database fails, as when it is full.
    const failing = () => vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(() => {
        throw new DOMException('the browser is out of space', 'QuotaExceededError');
    });

    it('keeps a post being written in this browser, gives it back after a reload, and removes it once it is published', async () => {
        const { api } = services({ me: granted });
        const { unmount } = render(<App api={api} />);
        const user = userEvent.setup();

        await user.type(await postBox(), 'Half a thought');
        leave();
        await screen.findByText('Draft saved in this browser.');
        expect((await stored('post')).current.fields.text).toBe('Half a thought');
        unmount();

        render(<App api={api} />);
        expect((await postBox()).value).toBe('Half a thought');
        await user.click(screen.getByRole('button', { name: 'Publish' }));

        await waitFor(async () => expect(await readDrafts(ALICE)).toStrictEqual({}));
        expect((await postBox()).value).toBe('');
    });

    it('keeps each user\'s drafts apart', async () => {
        await storeDrafts([record('post', draft({ text: 'Bob\'s words' }, 'b1'), [], BOB)]);
        const { api } = services({ me: granted });
        render(<App api={api} />);

        expect((await postBox()).value).toBe('');
    });

    it('writes successive changes as one draft, each from the last', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();
        // Every change has the same time, as on a coarse clock: nothing compares it.
        const same = vi.spyOn(Date.prototype, 'toISOString').mockReturnValue(at(1));

        try {
            await user.type(await postBox(), 'One');
            leave();
            await screen.findByText('Draft saved in this browser.');
            await user.type(await postBox(), ' two');
            leave();
            await waitFor(async () => expect((await stored('post'))?.current.fields.text).toBe('One two'));
        }
        finally {
            same.mockRestore();
        }
        expect((await stored('post')).others).toStrictEqual([]);
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('keeps an article when it is cancelled, and removes it when it is discarded', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Write an article' }));
        await user.type(screen.getByLabelText('Title'), 'On DIDs');
        await user.click(screen.getByRole('button', { name: 'Cancel' }));
        await user.click(screen.getByRole('button', { name: 'Continue your article' }));
        expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('On DIDs');

        await user.click(screen.getByRole('button', { name: 'Discard draft' }));
        expect(screen.getByRole('button', { name: 'Write an article' })).toBeTruthy();
        await waitFor(async () => expect(await readDrafts(ALICE)).toStrictEqual({}));
    });

    it('keeps a boost\'s comment under the publication it boosts', async () => {
        const { api, state } = services({ me: granted });
        state.known['did:cid:1'] = post('did:cid:1', BOB, 'A post.');
        await storeDrafts([record('boost:did:cid:1', draft({ text: 'Worth reading.' }, 'b1'))]);
        window.history.replaceState(null, '', pathOf({ publication: 'did:cid:1' }));
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Boost' }));

        expect((screen.getByLabelText('Add a comment (optional)') as HTMLTextAreaElement).value).toBe('Worth reading.');
        await user.type(screen.getByLabelText('Add a comment (optional)'), ' Twice.');
        await user.click(screen.getByRole('button', { name: 'Cancel' }));
        await waitFor(async () => expect((await stored('boost:did:cid:1'))?.current.fields.text).toBe('Worth reading. Twice.'));
    });

    it('keeps a reply under the publication it answers', async () => {
        const { api, state } = services({ me: granted });
        state.known['did:cid:1'] = post('did:cid:1', BOB, 'A post.');
        await storeDrafts([record('reply:did:cid:1', draft({ text: 'My answer' }, 'r1'))]);
        window.history.replaceState(null, '', pathOf({ publication: 'did:cid:1' }));
        render(<App api={api} />);

        expect(((await screen.findByLabelText('Reply')) as HTMLTextAreaElement).value).toBe('My answer');
        expect(screen.queryByLabelText('Post')).toBeNull();
    });

    it('gives back an edit of the version it was made from, and offers one of another version without writing over it', async () => {
        const mine = under(post('did:cid:1', ALICE, 'A post.'), 'did:cid:grant');
        const { api } = services({ me: granted, timeline: [mine] });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.click(await screen.findByRole('button', { name: 'Edit' }));
        await user.type(screen.getByLabelText('Edit'), ' More.');
        await user.click(screen.getByRole('button', { name: 'Cancel' }));
        await waitFor(async () => expect((await stored('edit:did:cid:1'))?.current.version).toEqual(expect.any(String)));
        const { version } = (await stored('edit:did:cid:1')).current;

        await user.click(screen.getByRole('button', { name: 'Continue editing' }));
        expect((screen.getByLabelText('Edit') as HTMLTextAreaElement).value).toBe('A post. More.');
        await user.click(screen.getByRole('button', { name: 'Cancel' }));

        // Made from another version: offered, and kept as it is until taken up.
        cleanup();
        await storeDrafts([record('edit:did:cid:1', draft({ text: 'Written long ago' }, 'old', { version: 'another' }))]);
        render(<App api={api} />);
        await user.click(await toOpen());
        await user.click(await screen.findByRole('button', { name: 'Continue editing' }));
        expect((screen.getByLabelText('Edit') as HTMLTextAreaElement).value).toBe('A post.');
        expect(screen.getByText(/written against an earlier version/)).toBeTruthy();
        await user.type(screen.getByLabelText('Edit'), '!');
        leave();
        expect((await stored('edit:did:cid:1')).current.fields.text).toBe('Written long ago');

        await user.click(screen.getByRole('button', { name: 'Use it' }));
        expect((screen.getByLabelText('Edit') as HTMLTextAreaElement).value).toBe('Written long ago');
        leave();
        await waitFor(async () => expect((await stored('edit:did:cid:1')).current.version).toBe(version));
    });

    it('keeps the passage a reply quotes, and puts it away with the reply', async () => {
        const { api, state } = services({ me: granted });
        state.known['did:cid:1'] = post('did:cid:1', BOB, 'A post.');
        const quoting = { passage: { start: 2, end: 6, exact: 'post' }, version: 'op-did:cid:1', review: false };
        await storeDrafts([record('reply:did:cid:1', draft({ text: 'This word', quoting }, 'r1'))]);
        window.history.replaceState(null, '', pathOf({ publication: 'did:cid:1' }));
        render(<App api={api} />);
        const user = userEvent.setup();

        expect(((await screen.findByLabelText('Reply')) as HTMLTextAreaElement).value).toBe('This word');
        expect((document.querySelector('.passage-quoting') as HTMLElement).textContent).toContain('post');
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        await waitFor(() => expect(api.publish).toHaveBeenCalledWith(expect.objectContaining({ kind: 'reply', text: 'This word', passage: quoting.passage, targetVersion: 'op-did:cid:1' })));
        await waitFor(async () => expect(await readDrafts(ALICE)).toStrictEqual({}));
    });

    it('puts away the passage of a draft that is discarded', async () => {
        const { api, state } = services({ me: granted });
        state.known['did:cid:1'] = post('did:cid:1', BOB, 'A post.');
        const quoting = { passage: { start: 2, end: 6, exact: 'post' }, version: 'op-did:cid:1', review: false };
        await storeDrafts([record('reply:did:cid:1', draft({ text: 'This word', quoting }, 'r1'))]);
        window.history.replaceState(null, '', pathOf({ publication: 'did:cid:1' }));
        render(<App api={api} />);
        const user = userEvent.setup();

        await screen.findByLabelText('Reply');
        await user.click(screen.getByRole('button', { name: 'Discard draft' }));
        expect(((screen.getByLabelText('Reply')) as HTMLTextAreaElement).value).toBe('');
        expect(document.querySelector('.passage-quoting')).toBeNull();
        await waitFor(async () => expect(await readDrafts(ALICE)).toStrictEqual({}));
    });

    it('offers a draft begun as a relation to a publication, with what it states', async () => {
        const { api } = services({ me: granted });
        const entry = { relation: 'translation-of', target: 'did:cid:9', targetVersion: 'op-did:cid:9' };
        await storeDrafts([record('post:translation-of:did:cid:9', draft({ text: 'Traduction', relations: [entry] }, 'r1'))]);
        render(<App api={api} />);
        const user = userEvent.setup();

        expect((await postBox()).value).toBe('');
        await user.click(screen.getByRole('button', { name: 'Continue your translation' }));
        expect((await postBox()).value).toBe('Traduction');
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        await waitFor(() => expect(api.publish).toHaveBeenCalledWith(expect.objectContaining({ text: 'Traduction', relations: [entry] })));
    });

    it('offers a relation draft whose relations the user changed', async () => {
        const { api } = services({ me: granted });
        await storeDrafts([record('post:corrects:did:cid:9', draft({ text: 'Not a correction after all', relations: [] }, 'r1'))]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await screen.findByRole('button', { name: 'Continue your correction' }));
        expect((await postBox()).value).toBe('Not a correction after all');
    });

    it('does not write over what another tab kept under another key', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();

        await postBox();
        await otherTab(record('post', draft({ text: 'In the other tab' }, 'r1')));
        await user.click(screen.getByRole('button', { name: 'Write an article' }));
        await user.type(screen.getByLabelText('Title'), 'Here');
        leave();

        await waitFor(async () => expect((await stored('article'))?.current.fields.title).toBe('Here'));
        expect((await stored('post')).current.fields.text).toBe('In the other tab');
    });

    it('removes, once a post is published, only the text it published, not what another tab wrote from it since', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.type(await postBox(), 'Mine');
        leave();
        await screen.findByText('Draft saved in this browser.');
        const later = record('post', draft({ text: 'Mine, and more from the other tab' }, 'other'));

        await otherTab(later);
        await user.click(screen.getByRole('button', { name: 'Publish' }));
        await waitFor(() => expect(api.publish).toHaveBeenCalled());

        await waitFor(async () => expect(await stored('post')).toStrictEqual(later));
    });

    describe('two tabs changing one draft', () => {
        // This tab writes "Start", then another tab writes from it while
        // this one goes on from it too.
        const forked = async (user: ReturnType<typeof userEvent.setup>) => {
            await user.type(await postBox(), 'Start');
            leave();
            await screen.findByText('Draft saved in this browser.');
            await otherTab(record('post', draft({ text: 'Start there' }, 'theirs')));
            await user.type(await postBox(), ' here');
            leave();
            return screen.findByRole('alert');
        };

        it('keeps both texts, and asks which to keep', async () => {
            const { api } = services({ me: granted });
            render(<App api={api} />);
            const user = userEvent.setup();

            expect((await forked(user)).textContent).toContain('This draft was also changed in another tab.');
            const both = await stored('post');

            expect([both.current.fields.text, ...both.others.map(each => each.fields.text)]).toStrictEqual(['Start there', 'Start here']);
        });

        it('keeps this tab\'s text where the user chooses it', async () => {
            const { api } = services({ me: granted });
            render(<App api={api} />);
            const user = userEvent.setup();

            await forked(user);
            await user.click(screen.getByRole('button', { name: 'Keep this text' }));
            expect(screen.queryByRole('alert')).toBeNull();
            expect((await postBox()).value).toBe('Start here');
            await waitFor(async () => expect((await stored('post')).others).toStrictEqual([]));
            expect((await stored('post')).current.fields.text).toBe('Start here');
        });

        it('takes the other tab\'s text where the user chooses it', async () => {
            const { api } = services({ me: granted });
            render(<App api={api} />);
            const user = userEvent.setup();

            await forked(user);
            await user.click(screen.getByRole('button', { name: 'Use the other text' }));
            expect((await postBox()).value).toBe('Start there');
            await waitFor(async () => expect((await stored('post')).others).toStrictEqual([]));
            expect((await stored('post')).current.fields.text).toBe('Start there');
        });

        it('does not let the choice change while the text is being published', async () => {
            const { api } = services({ me: granted });
            vi.mocked(api.publish).mockReturnValue(new Promise(() => undefined));
            render(<App api={api} />);
            const user = userEvent.setup();

            await forked(user);
            await user.click(screen.getByRole('button', { name: 'Publish' }));
            expect((screen.getByRole('button', { name: 'Use the other text' }) as HTMLButtonElement).disabled).toBe(true);
            expect((screen.getByRole('button', { name: 'Keep this text' }) as HTMLButtonElement).disabled).toBe(true);
        });

        it('takes the passage of another tab\'s reply with its text', async () => {
            const { api, state } = services({ me: granted });
            state.known['did:cid:1'] = post('did:cid:1', BOB, 'A post.');
            const quoting = (start: number, end: number, exact: string) => ({ passage: { start, end, exact }, version: 'op-did:cid:1', review: false });
            await storeDrafts([record('reply:did:cid:1', draft({ text: 'Mine', quoting: quoting(2, 6, 'post') }, 'r1'))]);
            window.history.replaceState(null, '', pathOf({ publication: 'did:cid:1' }));
            render(<App api={api} />);
            const user = userEvent.setup();
            const replyBox = async () => (await screen.findByLabelText('Reply')) as HTMLTextAreaElement;

            await user.type(await replyBox(), ' here');
            leave();
            await screen.findByText('Draft saved in this browser.');
            await otherTab(record('reply:did:cid:1', draft({ text: 'Theirs', quoting: quoting(0, 6, 'A post') }, 'theirs')));
            await user.type(await replyBox(), '!');
            leave();
            await user.click(await screen.findByRole('button', { name: 'Use the other text' }));

            expect((await replyBox()).value).toBe('Theirs');
            expect((document.querySelector('.passage-quoting') as HTMLElement).textContent).toContain('A post');
        });

        it('still asks after a reload', async () => {
            const { api } = services({ me: granted });
            const { unmount } = render(<App api={api} />);
            const user = userEvent.setup();

            await forked(user);
            unmount();
            render(<App api={api} />);

            expect((await postBox()).value).toBe('Start there');
            await screen.findByText('This draft was also changed in another tab.', { exact: false });
            await user.click(screen.getByRole('button', { name: 'Use the other text' }));
            expect((await postBox()).value).toBe('Start here');
            await waitFor(async () => expect((await stored('post')).current.fields.text).toBe('Start here'));
            expect((await stored('post')).others).toStrictEqual([]);
        });
    });

    it('does not take an edit while a draft of another version is offered, since no draft would keep it', async () => {
        const mine = under(post('did:cid:1', ALICE, 'A post.'), 'did:cid:grant');
        const { api } = services({ me: granted, timeline: [mine] });
        await storeDrafts([record('edit:did:cid:1', draft({ text: 'Written long ago' }, 'old', { version: 'another' }))]);
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        await user.click(await screen.findByRole('button', { name: 'Continue editing' }));
        expect((screen.getByLabelText('Edit') as HTMLTextAreaElement).disabled).toBe(true);
        expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);

        await user.click(screen.getByRole('button', { name: 'Discard it' }));
        expect((screen.getByLabelText('Edit') as HTMLTextAreaElement).disabled).toBe(false);
    });

    it('takes no change to an article before its body is read, since no draft would keep it', async () => {
        const mine = under({ ...post('did:cid:1', ALICE, ''), memeplex: { kind: 'post', author: ALICE, title: 'On DIDs', content: { cid: 'bafkreibody', type: 'text/markdown', bytes: 5 } } }, 'did:cid:grant');
        const { api } = services({ me: granted, timeline: [mine] });
        window.history.replaceState(null, '', '/articles');
        render(<App api={api} />);
        const user = userEvent.setup();

        await user.click(await toOpen());
        vi.mocked(api.content).mockReturnValue(new Promise(() => undefined));
        await user.click(await screen.findByRole('button', { name: 'Edit' }));

        expect((screen.getByLabelText('Title') as HTMLInputElement).disabled).toBe(true);
    });

    it('says when a draft could not be stored, and warns before the page closes', async () => {
        const { api } = services({ me: granted });
        render(<App api={api} />);
        const user = userEvent.setup();

        await postBox();
        const full = failing();

        try {
            await user.type(screen.getByLabelText('Post'), 'A post');
            leave();
            expect((await screen.findByText(/Draft not saved/)).textContent).toBe('Draft not saved: the browser is out of space. It is lost if this page closes.');

            const closing = new Event('beforeunload', { cancelable: true });

            window.dispatchEvent(closing);
            expect(closing.defaultPrevented).toBe(true);
        }
        finally {
            full.mockRestore();
        }
    });

    describe('signing out with drafts in this browser', () => {
        const asked = async (user: ReturnType<typeof userEvent.setup>) => {
            await user.type(await postBox(), 'Unsent words');
            await signOutFrom(user);
            return screen.findByRole('alertdialog', { name: 'Drafts in this browser' });
        };

        it('signs out without asking where there are none', async () => {
            const { api } = services({ me: granted });
            render(<App api={api} />);
            const user = userEvent.setup();

            await postBox();
            await signOutFrom(user);
            await screen.findByRole('button', { name: 'Sign in with your wallet' });
            expect(api.logout).toHaveBeenCalled();
        });

        it('lists them, and stays signed in on Cancel', async () => {
            const { api } = services({ me: granted });
            render(<App api={api} />);
            const user = userEvent.setup();
            const dialog = await asked(user);

            expect(dialog.textContent).toContain('A post: "Unsent words"');
            await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
            expect(screen.queryByRole('alertdialog')).toBeNull();
            expect(api.logout).not.toHaveBeenCalled();
            expect((await stored('post')).current.fields.text).toBe('Unsent words');
        });

        it.each([
            ['Keep them on this device', 'Unsent words'],
            ['Discard them', undefined],
        ])('signs out on %s, leaving the draft in this browser as chosen', async (choice, kept) => {
            const { api } = services({ me: granted });
            render(<App api={api} />);
            const user = userEvent.setup();

            await asked(user);
            await user.click(screen.getByRole('button', { name: choice }));
            await screen.findByRole('button', { name: 'Sign in with your wallet' });
            expect((await stored('post'))?.current.fields.text).toBe(kept);
        });

        it('saves them to a file', async () => {
            const { api } = services({ me: granted });
            const made: Blob[] = [];
            const create = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
                made.push(blob as Blob);
                return 'blob:drafts';
            });
            const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
            // jsdom does not follow a link.
            const follow = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
            render(<App api={api} />);
            const user = userEvent.setup();

            try {
                await asked(user);
                await user.click(screen.getByRole('button', { name: 'Save to a file' }));
                const text = await new Promise<string>(done => {
                    const reader = new FileReader();

                    reader.onload = () => done(String(reader.result));
                    reader.readAsText(made[0]);
                });

                expect(JSON.parse(text)).toStrictEqual([{ key: 'post', fields: expect.objectContaining({ text: 'Unsent words' }), updated: expect.any(String) }]);
                expect(screen.getByRole('alertdialog')).toBeTruthy();
            }
            finally {
                create.mockRestore();
                revoke.mockRestore();
                follow.mockRestore();
            }
        });

        it('does not offer to keep them in a browser that is not storing them', async () => {
            const { api } = services({ me: granted });
            render(<App api={api} />);
            const user = userEvent.setup();

            await postBox();
            const full = failing();

            try {
                const dialog = await asked(user);

                expect(dialog.textContent).toContain('This browser is not storing drafts');
                expect(dialog.textContent).toContain('Storing it failed: the browser is out of space');
                expect(screen.queryByRole('button', { name: 'Keep them on this device' })).toBeNull();
                expect(screen.getByRole('button', { name: 'Save to a file' })).toBeTruthy();
            }
            finally {
                full.mockRestore();
            }
        });
    });
});

describe('a draft\'s revisions', () => {
    const one = (text: string, revision: string): Draft => ({ fields: { text }, revision, updated: '2026-12-08T00:00:00.000Z' });

    it('replaces the draft with a change made from it, and keeps one made from another revision beside it', () => {
        const first = written(undefined, ALICE, 'post', one('a', 'r1'), undefined);
        const next = written(first, ALICE, 'post', one('ab', 'r2'), 'r1');
        const forked = written(next, ALICE, 'post', one('ac', 'r3'), 'r1');

        expect(next).toStrictEqual({ reader: ALICE, key: 'post', current: one('ab', 'r2'), others: [] });
        expect(forked.current).toStrictEqual(one('ab', 'r2'));
        expect(forked.others).toStrictEqual([one('ac', 'r3')]);
        // The tab whose text was kept beside goes on from it.
        expect(written(forked, ALICE, 'post', one('acd', 'r4'), 'r3').others).toStrictEqual([one('acd', 'r4')]);
    });

    it('removes only the revision named, and makes another tab\'s text the draft where it was the draft\'s', () => {
        const both = { reader: ALICE, key: 'post', current: one('a', 'r1'), others: [one('b', 'r2')] };

        expect(removed(both, 'r9')).toStrictEqual(both);
        expect(removed(both, 'r2')).toStrictEqual({ ...both, others: [] });
        expect(removed(both, 'r1')).toStrictEqual({ ...both, current: one('b', 'r2'), others: [] });
        expect(removed({ ...both, others: [] }, 'r1')).toBeUndefined();
    });

    it('keeps the text chosen and drops the other', () => {
        const both = { reader: ALICE, key: 'post', current: one('a', 'r1'), others: [one('b', 'r2')] };

        expect(chosen(both, 'r2', 'r1')).toStrictEqual({ ...both, current: one('b', 'r2'), others: [] });
        expect(chosen(both, 'r1', 'r2')).toStrictEqual({ ...both, others: [] });
    });
});
