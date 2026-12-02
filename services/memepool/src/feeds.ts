import { createHash } from 'node:crypto';
import express from 'express';
import type { Request, Response, Router } from 'express';
import { IndexerError } from '@didcid/memeplex/client';
import type { IndexerClient } from '@didcid/memeplex/client';

// A user's private feeds and settings, kept in vaults that the service's own
// Keymaster creates and owns, with the user as their only member
// (docs/plans/memepool-feeds.md, decision 5), and the indexer's reads through
// one of those feeds (decision 3).
//
// Each feed is a vault whose DID is the feed's DID, holding the feed document
// as the item `feed`. Each user has one more vault, their settings, holding the
// item `settings`: the DIDs of their feeds, which one is current, which one is
// their blocks feed, and the seen state of their notifications and timeline.
// The service finds a user's settings vault by an alias in its own wallet
// (`settingsAlias`).
//
// A feed may include other feeds of the user's. A read through a feed uses its
// effective lists: its own and those of every feed it includes, transitively.

// The part of a Keymaster that keeps feeds and settings. The vaults are created
// as the Keymaster's current identity, which is the service's.
export interface FeedKeymaster {
    createVault(options?: { registry?: string }): Promise<string>;
    addVaultMember(vaultId: string, memberId: string): Promise<boolean>;
    addVaultItem(vaultId: string, name: string, buffer: Buffer): Promise<boolean>;
    getVaultItem(vaultId: string, name: string): Promise<Buffer | null>;
    revokeDID(did: string): Promise<boolean>;
    getAlias(alias: string): Promise<string | null>;
    addAlias(alias: string, did: string): Promise<boolean>;
}

// The indexer's reads that the service makes through a feed.
export type FeedIndexer = Pick<IndexerClient, 'publication' | 'timeline' | 'activity' | 'thread' | 'boosts' | 'tags'>;

export interface FeedOptions {
    keymaster: FeedKeymaster;
    // Without an indexer, the service keeps feeds but reads through none.
    indexer?: FeedIndexer;
    // The registry the vaults are created on. They are not Memeplex objects,
    // so they go where a change is fast and costs nothing.
    registry?: string;
    // Where settings and feed documents are kept in memory. A new cache with
    // the default bounds when not given.
    cache?: FeedCache;
}

// A feed document, version 1. Fields that this service does not know are kept
// as they are.
export interface FeedDocument {
    feed: 1;
    title: string;
    follows: string[];
    hides: string[];
    labellers: string[];
    hideLabels: string[];
    // Other feeds of the user's whose lists are added to this one's.
    includes?: string[];
    [field: string]: unknown;
}

// The lists a read through a feed is made with.
export interface FeedLists {
    follows: string[];
    hides: string[];
    labellers: string[];
    hideLabels: string[];
}

const LISTS = ['follows', 'hides', 'labellers', 'hideLabels'] as const;

// Seen state as the pages keep it: `[did, time]` entries and the time at or
// before which everything counts as seen.
export interface Seen {
    seen: [string, string][];
    cutoff?: string;
}

interface Settings {
    settings: 1;
    feeds: string[];
    current?: string;
    // The feed that blocks authors in every feed that includes it.
    blocks?: string;
    seen: { notifications: Seen; timeline: Seen };
    [field: string]: unknown;
}

// How many seen entries are kept for each list, the same as the pages keep.
export const SEEN_LIMIT = 500;
// The largest request that writes a feed. The lists have no limit of their
// own; this is the body limit of Drawbridge and of the node.
const FEED_REQUEST_LIMIT = '10mb';
// The longest title, in code points, as for a post's title.
const TITLE_LIMIT = 300;
// How many entries the cache of settings and feed documents holds.
const MAX_HELD = 10_000;
// How many bytes of settings and feed documents the service keeps in memory
// in all, and the largest one it keeps. They bound the service's memory, not
// what a user may store: a document that is not kept is read from its vault
// each time it is needed.
export const CACHE_BUDGET = 64 * 1024 * 1024;
export const CACHE_ENTRY_LIMIT = 1024 * 1024;

const DID = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$/;
const isDid = (value: unknown): value is string => typeof value === 'string' && DID.test(value);
const isLabel = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const NOT_YOURS = { error: 'no feed of yours with that DID' };
const BLOCKS_FEED = { error: 'the blocks feed cannot be deleted or made current' };
// What the indexer answers for an object with no attributed publication.
const NO_PUBLICATION = { error: 'no attributed publication', reason: 'no-publication' };

// The alias of a user's settings vault in the service's wallet. An alias is at
// most 32 characters and a DID is longer, so it is named by a hash of the DID:
// `settings-` and 22 characters of base64url, 132 bits.
export function settingsAlias(user: string): string {
    return `settings-${createHash('sha256').update(user).digest('base64url').slice(0, 22)}`;
}

// What is wrong with a feed document, or undefined when it is valid.
export function feedProblem(doc: unknown): string | undefined {
    if (!isObject(doc)) {
        return 'a feed is a JSON object';
    }
    if (doc.feed !== 1) {
        return '`feed` is the version of the document, 1';
    }
    if (typeof doc.title !== 'string' || [...doc.title].length > TITLE_LIMIT) {
        return `\`title\` is a string of at most ${TITLE_LIMIT} characters`;
    }
    for (const list of ['follows', 'hides', 'labellers'] as const) {
        const value = doc[list];

        if (!Array.isArray(value) || !value.every(isDid)) {
            return `\`${list}\` is a list of DIDs`;
        }
    }
    if (!Array.isArray(doc.hideLabels) || !doc.hideLabels.every(isLabel)) {
        return '`hideLabels` is a list of non-empty strings';
    }
    if (doc.includes !== undefined && (!Array.isArray(doc.includes) || !doc.includes.every(isDid))) {
        return '`includes` is a list of DIDs';
    }

    return undefined;
}

// Seen state from a request, or undefined when it is malformed.
function seenFrom(value: unknown): Seen | undefined {
    if (!isObject(value) || !Array.isArray(value.seen)) {
        return undefined;
    }
    if (!value.seen.every(each => Array.isArray(each) && each.length === 2 && isDid(each[0]) && typeof each[1] === 'string')) {
        return undefined;
    }
    if (value.cutoff !== undefined && typeof value.cutoff !== 'string') {
        return undefined;
    }

    const seen = value.seen as [string, string][];

    return value.cutoff === undefined ? { seen } : { seen, cutoff: value.cutoff };
}

// Stored seen state, with anything malformed read as nothing seen.
const storedSeen = (value: unknown): Seen => {
    if (!isObject(value) || !Array.isArray(value.seen)) {
        return { seen: [] };
    }

    const seen = value.seen.filter((each): each is [string, string] =>
        Array.isArray(each) && each.length === 2 && typeof each[0] === 'string' && typeof each[1] === 'string');

    return typeof value.cutoff === 'string' ? { seen, cutoff: value.cutoff } : { seen };
};

const timeOf = (time: string | undefined) => {
    const parsed = time === undefined ? NaN : Date.parse(time);

    return Number.isNaN(parsed) ? -Infinity : parsed;
};

const later = (one: string | undefined, other: string | undefined) => (timeOf(other) > timeOf(one) ? other : one);

// Adds seen state to what is stored. An entry already stored keeps its time,
// the later cutoff wins, and only the newest SEEN_LIMIT entries are kept: the
// cutoff then moves up to the newest of those dropped, as the pages do it.
export function mergeSeen(current: Seen, added: Seen): Seen {
    const entries = new Map(current.seen);

    for (const [did, time] of added.seen) {
        if (!entries.has(did)) {
            entries.set(did, time);
        }
    }

    let seen = [...entries];
    let cutoff = later(current.cutoff, added.cutoff);

    if (seen.length > SEEN_LIMIT) {
        const newestFirst = seen.sort((a, b) => timeOf(b[1]) - timeOf(a[1]));
        const dropped = newestFirst.slice(SEEN_LIMIT);

        cutoff = dropped.reduce<string | undefined>((newest, [, time]) => later(newest, time), cutoff ?? dropped[0][1]);
        seen = newestFirst.slice(0, SEEN_LIMIT);
    }

    return cutoff === undefined ? { seen } : { seen, cutoff };
}

// The feed that becomes current when `current` is not one the user can read
// through: the first of their feeds that is not the blocks feed.
const currentOf = (feeds: string[], blocks: string | undefined, current: unknown): string | undefined =>
    typeof current === 'string' && current !== blocks && feeds.includes(current) ? current : feeds.find(did => did !== blocks);

// Settings as stored, with each known field checked and the rest kept. The
// blocks feed is never current.
function settingsFrom(value: unknown): Settings {
    const stored = isObject(value) ? value : {};
    const feeds = Array.isArray(stored.feeds) ? stored.feeds.filter(isDid) : [];
    const seen = isObject(stored.seen) ? stored.seen : {};
    const blocks = typeof stored.blocks === 'string' && feeds.includes(stored.blocks) ? stored.blocks : undefined;
    const rest = { ...stored };

    delete rest.blocks;

    return {
        ...rest,
        settings: 1,
        feeds,
        current: currentOf(feeds, blocks, stored.current),
        ...(blocks === undefined ? {} : { blocks }),
        seen: { ...seen, notifications: storedSeen(seen.notifications), timeline: storedSeen(seen.timeline) },
    };
}

// The settings and feed documents kept in memory, bounded by their size in
// bytes. The oldest entries set are dropped first, and an entry larger than
// `entryLimit` is not kept at all.
export class FeedCache {
    private readonly held = new Map<string, { value: unknown; bytes: number }>();
    private used = 0;
    readonly budget: number;
    readonly entryLimit: number;

    constructor(budget = CACHE_BUDGET, entryLimit = CACHE_ENTRY_LIMIT) {
        this.budget = budget;
        this.entryLimit = entryLimit;
    }

    // How many bytes the kept entries take.
    get bytes(): number {
        return this.used;
    }

    has(key: string): boolean {
        return this.held.has(key);
    }

    get<V>(key: string): V | undefined {
        return this.held.get(key)?.value as V | undefined;
    }

    set(key: string, value: unknown, bytes: number): void {
        this.delete(key);
        if (bytes > this.entryLimit) {
            return;
        }
        this.held.set(key, { value, bytes });
        this.used += bytes;
        while (this.used > this.budget || this.held.size > MAX_HELD) {
            this.delete(this.held.keys().next().value as string);
        }
    }

    delete(key: string): void {
        const entry = this.held.get(key);

        if (entry) {
            this.used -= entry.bytes;
            this.held.delete(key);
        }
    }
}

// A feed document as stored, and its version: the SHA-256 of the stored bytes,
// in base64url. A write names the version it was made from.
export interface StoredFeed {
    feed: FeedDocument;
    version: string;
}

export const versionOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('base64url');

type Loaded = { vault: string; settings: Settings };

const settingsKey = (user: string) => `settings ${user}`;
const feedKey = (did: string) => `feed ${did}`;

const json = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8');

// Throws when the Keymaster reports that a vault write was not accepted.
const accepted = (done: boolean, what: string): void => {
    if (!done) {
        throw new Error(`the node did not accept ${what}`);
    }
};

// The vaults of every user, with each user's reads of a vault and writes made
// one at a time, so that two browsers of one user do not undo each other.
//
// Settings and feed documents are kept in memory once read, within the bounds
// of the cache. A feed's document is dropped when the service writes the feed,
// and a user's settings are replaced when it writes them.
export class FeedStore {
    private readonly keymaster: FeedKeymaster;
    private readonly registry: string;
    private readonly cache: FeedCache;
    private readonly queues = new Map<string, Promise<void>>();

    constructor(keymaster: FeedKeymaster, registry = 'hyperswarm', cache = new FeedCache()) {
        this.keymaster = keymaster;
        this.registry = registry;
        this.cache = cache;
    }

    // Runs `work` after every earlier piece of work for the same user.
    private serial<T>(user: string, work: () => Promise<T>): Promise<T> {
        const before = this.queues.get(user) ?? Promise.resolve();
        const run = before.then(work);
        const done = run.then(() => undefined, () => undefined);

        this.queues.set(user, done);
        void done.then(() => {
            if (this.queues.get(user) === done) {
                this.queues.delete(user);
            }
        });

        return run;
    }

    // A vault the service creates, with the user as its member and one item.
    private async vault(user: string, item: string, contents: unknown): Promise<string> {
        const did = await this.keymaster.createVault({ registry: this.registry });

        accepted(await this.keymaster.addVaultMember(did, user), 'the vault member');
        accepted(await this.keymaster.addVaultItem(did, item, json(contents)), `the vault item ${item}`);

        return did;
    }

    // A user's settings. With `create`, a user who has none is given an empty
    // settings vault; without it, they have none. Called inside `serial`.
    private async load(user: string, create: true): Promise<Loaded>;
    private async load(user: string, create: false): Promise<Loaded | undefined>;
    private async load(user: string, create: boolean): Promise<Loaded | undefined> {
        const held = this.cache.get<Loaded>(settingsKey(user));

        if (held) {
            return held;
        }

        const alias = settingsAlias(user);
        let vault = await this.keymaster.getAlias(alias);
        let settings: Settings;
        let bytes: number;

        if (vault) {
            const stored = await this.keymaster.getVaultItem(vault, 'settings');

            settings = settingsFrom(stored ? JSON.parse(stored.toString('utf8')) : undefined);
            bytes = stored?.length ?? 0;
        }
        else if (create) {
            settings = settingsFrom(undefined);
            vault = await this.vault(user, 'settings', settings);
            // Named last, so that a vault left unfinished by a failure is never found.
            accepted(await this.keymaster.addAlias(alias, vault), 'the settings alias');
            bytes = json(settings).length;
        }
        else {
            return undefined;
        }

        const loaded = { vault, settings };

        this.cache.set(settingsKey(user), loaded, bytes);

        return loaded;
    }

    // Writes a user's settings. Called inside `serial`.
    private async save(user: string, vault: string, settings: Settings): Promise<void> {
        const bytes = json(settings);

        this.cache.delete(settingsKey(user));
        accepted(await this.keymaster.addVaultItem(vault, 'settings', bytes), 'the settings');
        this.cache.set(settingsKey(user), { vault, settings }, bytes.length);
    }

    // A feed's document as stored, with its version, or undefined when it is
    // not a valid one.
    private async document(did: string): Promise<StoredFeed | undefined> {
        const held = this.cache.get<StoredFeed>(feedKey(did));

        if (held) {
            return held;
        }

        const stored = await this.keymaster.getVaultItem(did, 'feed');
        let doc: unknown;

        try {
            doc = stored ? JSON.parse(stored.toString('utf8')) : undefined;
        }
        catch {
            return undefined;
        }
        if (!stored || feedProblem(doc) !== undefined) {
            return undefined;
        }

        const found = { feed: doc as FeedDocument, version: versionOf(stored) };

        this.cache.set(feedKey(did), found, stored.length);

        return found;
    }

    // A user's feeds, which one is current and which one is their blocks feed.
    // The first time a user asks, the service creates their settings vault,
    // with no feeds in it, unless told not to `create` one.
    //
    // Each feed is listed by its title and version, not its document: the
    // documents are read one at a time, so that a listing holds at most one.
    list(user: string, create = true): Promise<{
        feeds: { did: string; title: string | null; version: string | null }[];
        current: string | null;
        blocks: string | null;
    }> {
        return this.serial(user, async () => {
            const loaded = create ? await this.load(user, true) : await this.load(user, false);

            if (!loaded) {
                return { feeds: [], current: null, blocks: null };
            }

            const { settings } = loaded;
            const feeds = [];

            // A feed whose document cannot be read is listed with none, so
            // that it does not hide the others.
            for (const did of settings.feeds) {
                const found = await this.document(did).catch(() => undefined);

                feeds.push({ did, title: found?.feed.title ?? null, version: found?.version ?? null });
            }

            return { feeds, current: settings.current ?? null, blocks: settings.blocks ?? null };
        });
    }

    // One of a user's feeds as stored, with its version. 'none' when the user
    // has no such feed. Throws when its document cannot be read.
    read(user: string, did: string): Promise<StoredFeed | 'none'> {
        return this.serial(user, async () => {
            const loaded = await this.load(user, false);

            if (!loaded?.settings.feeds.includes(did)) {
                return 'none';
            }

            const found = await this.document(did);

            if (!found) {
                throw new Error(`the document of the feed ${did} cannot be read`);
            }

            return found;
        });
    }

    // Creates a feed, which becomes current when the user has no other that
    // can be current.
    create(user: string, doc: FeedDocument): Promise<{ did: string; version: string }> {
        return this.serial(user, async () => {
            const { vault, settings } = await this.load(user, true);
            const did = await this.vault(user, 'feed', doc);

            await this.save(user, vault, { ...settings, feeds: [...settings.feeds, did], current: settings.current ?? did });

            return { did, version: versionOf(json(doc)) };
        });
    }

    // Replaces a feed's document, if it is still at the version the new one
    // was made from (`from`). Otherwise nothing is written, and the answer is
    // the document as it is now, or null when it cannot be read. 'none' when
    // the user has no such feed.
    replace(user: string, did: string, doc: FeedDocument, from: string): Promise<'none' | { version: string } | { conflict: StoredFeed | null }> {
        return this.serial(user, async () => {
            const loaded = await this.load(user, false);

            if (!loaded?.settings.feeds.includes(did)) {
                return 'none';
            }

            const current = await this.document(did);

            if (current?.version !== from) {
                return { conflict: current ?? null };
            }

            const bytes = json(doc);

            // Dropped first: a write that fails may still have been stored, so
            // the next read loads what the vault holds.
            this.cache.delete(feedKey(did));
            accepted(await this.keymaster.addVaultItem(did, 'feed', bytes), 'the feed');

            return { version: versionOf(bytes) };
        });
    }

    // Deletes a feed: it leaves the user's settings and its vault is revoked.
    // Neither the blocks feed nor the user's last other feed is deleted. Other
    // feeds that include the deleted one keep it in `includes`; resolving
    // skips it.
    remove(user: string, did: string): Promise<'deleted' | 'none' | 'last' | 'blocks'> {
        return this.serial(user, async () => {
            const loaded = await this.load(user, false);

            if (!loaded?.settings.feeds.includes(did)) {
                return 'none';
            }

            const { settings } = loaded;

            if (settings.blocks === did) {
                return 'blocks';
            }
            if (!settings.feeds.some(each => each !== did && each !== settings.blocks)) {
                return 'last';
            }

            const feeds = settings.feeds.filter(each => each !== did);

            await this.save(user, loaded.vault, { ...settings, feeds, current: currentOf(feeds, settings.blocks, settings.current) });
            this.cache.delete(feedKey(did));
            // The feed is already gone from the user's settings, which is what
            // makes it theirs, so a revocation that fails or is refused does not
            // fail the delete. A vault that was not revoked is still readable
            // only by the service and the user.
            await this.keymaster.revokeDID(did).catch(() => false);

            return 'deleted';
        });
    }

    // Makes one of a user's feeds current. 'none' when the user has no such
    // feed, and 'blocks' for their blocks feed, which is never current.
    choose(user: string, did: string): Promise<'chosen' | 'none' | 'blocks'> {
        return this.serial(user, async () => {
            const loaded = await this.load(user, false);

            if (!loaded?.settings.feeds.includes(did)) {
                return 'none';
            }
            if (loaded.settings.blocks === did) {
                return 'blocks';
            }
            if (loaded.settings.current !== did) {
                await this.save(user, loaded.vault, { ...loaded.settings, current: did });
            }

            return 'chosen';
        });
    }

    // Makes one of a user's feeds their blocks feed, unless they already have
    // one, and gives the DID of the blocks feed in effect. 'none' when the user
    // has no such feed. When the feed was current, another becomes current.
    claimBlocks(user: string, did: string): Promise<string | 'none'> {
        return this.serial(user, async () => {
            const loaded = await this.load(user, false);

            if (!loaded?.settings.feeds.includes(did)) {
                return 'none';
            }

            const { settings } = loaded;

            if (settings.blocks) {
                return settings.blocks;
            }
            await this.save(user, loaded.vault, { ...settings, blocks: did, current: currentOf(settings.feeds, did, settings.current) });

            return did;
        });
    }

    // A user's seen state. A user with no settings has seen nothing.
    seen(user: string): Promise<{ notifications: Seen; timeline: Seen }> {
        return this.serial(user, async () => {
            const loaded = await this.load(user, false);

            return loaded
                ? { notifications: loaded.settings.seen.notifications, timeline: loaded.settings.seen.timeline }
                : { notifications: { seen: [] }, timeline: { seen: [] } };
        });
    }

    // Adds to a user's seen state, and gives the state as it then is.
    addSeen(user: string, added: { notifications?: Seen; timeline?: Seen }): Promise<{ notifications: Seen; timeline: Seen }> {
        return this.serial(user, async () => {
            const { vault, settings } = await this.load(user, true);
            const notifications = added.notifications ? mergeSeen(settings.seen.notifications, added.notifications) : settings.seen.notifications;
            const timeline = added.timeline ? mergeSeen(settings.seen.timeline, added.timeline) : settings.seen.timeline;

            if (notifications !== settings.seen.notifications || timeline !== settings.seen.timeline) {
                await this.save(user, vault, { ...settings, seen: { ...settings.seen, notifications, timeline } });
            }

            return { notifications, timeline };
        });
    }

    // The effective lists of one of a user's feeds: its own and those of every
    // feed it includes, transitively, each list the union of theirs. Each feed
    // is read once, so feeds that include each other are fine. An included
    // DID that is not one of the user's feeds, or whose document cannot be
    // read, is left out. Undefined when `did` is not one of the user's feeds
    // or not a feed at all; throws when its own document cannot be read.
    async listsOf(user: string, did: string): Promise<FeedLists | undefined> {
        const held = this.cache.get<Loaded>(settingsKey(user));
        const settings = held ? held.settings : (await this.serial(user, () => this.load(user, false)))?.settings;

        if (!settings?.feeds.includes(did)) {
            return undefined;
        }

        const read = async (feed: string) => (this.cache.get<StoredFeed>(feedKey(feed)) ?? await this.serial(user, () => this.document(feed)))?.feed;
        const root = await read(did);

        if (!root) {
            return undefined;
        }

        const lists = { follows: new Set<string>(), hides: new Set<string>(), labellers: new Set<string>(), hideLabels: new Set<string>() };
        const visited = new Set([did]);
        const waiting = [root];

        for (let doc = waiting.shift(); doc; doc = waiting.shift()) {
            for (const list of LISTS) {
                doc[list].forEach(each => lists[list].add(each));
            }
            for (const included of doc.includes ?? []) {
                if (visited.has(included) || !settings.feeds.includes(included)) {
                    continue;
                }
                visited.add(included);

                const found = await read(included).catch(() => undefined);

                if (found) {
                    waiting.push(found);
                }
            }
        }

        return { follows: [...lists.follows], hides: [...lists.hides], labellers: [...lists.labellers], hideLabels: [...lists.hideLabels] };
    }
}

type Signed = Request & { user: string };

const userOf = (req: Request) => (req as Signed).user;

// A whole number from a query, undefined when absent, and null when it is anything else.
const whole = (value: unknown): number | undefined | null => {
    if (value === undefined) {
        return undefined;
    }

    return typeof value === 'string' && /^\d{1,15}$/.test(value) ? Number(value) : null;
};

// A query parameter given once or several times, as a list of strings.
const strings = (value: unknown): string[] | undefined => {
    const list = value === undefined ? [] : Array.isArray(value) ? value : [value];

    return list.every(each => typeof each === 'string') ? list as string[] : undefined;
};

// Adds the routes of a user's feeds and settings, and the reads through a
// feed, to a router that has already signed the user in and refuses every
// request but a GET from an author on the site's block lists (`blocked`).
export function feedRoutes(router: Router, options: FeedOptions, blocked: (did: string) => boolean = () => false): void {
    const { indexer } = options;
    const store = new FeedStore(options.keymaster, options.registry, options.cache);
    const body = express.json({ limit: FEED_REQUEST_LIMIT });

    // A route whose failures to reach the node answer 502.
    const guarded = (handler: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response) => {
        try {
            await handler(req, res);
        }
        catch {
            res.status(502).json({ error: 'the node did not answer' });
        }
    };

    // The feed document in a request, or undefined after answering 400.
    const documentIn = (doc: unknown, res: Response): FeedDocument | undefined => {
        const problem = feedProblem(doc);

        if (problem) {
            res.status(400).json({ error: problem });
            return undefined;
        }

        return doc as FeedDocument;
    };

    // A listed author is shown what they have and given no new vault.
    router.get('/feeds', guarded(async (req, res) => {
        res.json(await store.list(userOf(req), !blocked(userOf(req))));
    }));

    router.get('/feeds/:did', guarded(async (req, res) => {
        const found = await store.read(userOf(req), String(req.params.did));

        if (found === 'none') {
            res.status(404).json(NOT_YOURS);
            return;
        }
        res.json(found);
    }));

    router.post('/feeds', body, guarded(async (req, res) => {
        const doc = documentIn(req.body, res);

        if (doc) {
            res.json(await store.create(userOf(req), doc));
        }
    }));

    // Replaces a feed's document. The body is `{ version, feed }`: the version
    // the new document was made from, as the service gave it, and the
    // document. When the feed is no longer at that version, nothing is written
    // and the answer is 409 with the feed as it is now, so that one browser
    // does not silently undo another's change.
    router.put('/feeds/:did', body, guarded(async (req, res) => {
        const sent = isObject(req.body) ? req.body : {};

        if (typeof sent.version !== 'string' || sent.version === '') {
            res.status(400).json({ error: 'say which version of the feed this was made from with `version`, beside the document as `feed`' });
            return;
        }

        const doc = documentIn(sent.feed, res);

        if (!doc) {
            return;
        }

        const outcome = await store.replace(userOf(req), String(req.params.did), doc, sent.version);

        if (outcome === 'none') {
            res.status(404).json(NOT_YOURS);
            return;
        }
        if ('conflict' in outcome) {
            res.status(409).json({
                error: 'the feed has changed since that version',
                feed: outcome.conflict?.feed ?? null,
                version: outcome.conflict?.version ?? null,
            });
            return;
        }
        res.json(outcome);
    }));

    router.delete('/feeds/:did', guarded(async (req, res) => {
        const outcome = await store.remove(userOf(req), String(req.params.did));

        if (outcome === 'none') {
            res.status(404).json(NOT_YOURS);
            return;
        }
        if (outcome === 'last') {
            res.status(409).json({ error: 'the last feed cannot be deleted' });
            return;
        }
        if (outcome === 'blocks') {
            res.status(409).json(BLOCKS_FEED);
            return;
        }
        res.json(true);
    }));

    router.put('/settings/current', guarded(async (req, res) => {
        const feed = isObject(req.body) ? req.body.feed : undefined;
        const outcome = isDid(feed) ? await store.choose(userOf(req), feed) : 'none';

        if (outcome === 'none') {
            res.status(404).json(NOT_YOURS);
            return;
        }
        if (outcome === 'blocks') {
            res.status(409).json(BLOCKS_FEED);
            return;
        }
        res.json(true);
    }));

    // Makes `{ did }`, one of the user's feeds, their blocks feed, unless they
    // already have one. The answer is `{ blocks }`, the blocks feed in effect,
    // so that of two browsers that each made one, both learn which was kept.
    router.put('/settings/blocks', guarded(async (req, res) => {
        const did = isObject(req.body) ? req.body.did : undefined;
        const blocks = isDid(did) ? await store.claimBlocks(userOf(req), did) : 'none';

        if (blocks === 'none') {
            res.status(404).json(NOT_YOURS);
            return;
        }
        res.json({ blocks });
    }));

    router.get('/settings/seen', guarded(async (req, res) => {
        res.json(await store.seen(userOf(req)));
    }));

    // Adds to what has been seen: the entries are merged with those stored,
    // so a write from one browser does not undo one from another.
    router.post('/settings/seen', guarded(async (req, res) => {
        const sent = isObject(req.body) ? req.body : {};
        const added: { notifications?: Seen; timeline?: Seen } = {};

        for (const list of ['notifications', 'timeline'] as const) {
            if (sent[list] !== undefined) {
                const seen = seenFrom(sent[list]);

                if (!seen) {
                    res.status(400).json({ error: `\`${list}\` is { seen: [did, time][], cutoff? }` });
                    return;
                }
                added[list] = seen;
            }
        }

        res.json(await store.addSeen(userOf(req), added));
    }));

    // A read through one of the user's feeds, named by `feed`: the indexer is
    // asked with the feed's effective lists, and its answer is passed on as it is.
    const through = (read: (feed: FeedLists, req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
        if (!indexer) {
            res.status(501).json({ error: 'this service reads through no indexer' });
            return;
        }

        const named = req.query.feed;

        if (!isDid(named)) {
            res.status(400).json({ error: 'name one of your feeds with `feed`' });
            return;
        }

        let feed: FeedLists | undefined;

        try {
            feed = await store.listsOf(userOf(req), named);
        }
        catch {
            res.status(502).json({ error: 'the node did not answer' });
            return;
        }
        if (!feed) {
            res.status(404).json(NOT_YOURS);
            return;
        }

        try {
            const answer = await read(feed, req, res);

            if (!res.headersSent) {
                res.json(answer);
            }
        }
        catch (error) {
            if (error instanceof IndexerError) {
                res.status(error.status).json(error.body ?? { error: error.message });
                return;
            }
            res.status(502).json({ error: 'the indexer did not answer' });
        }
    };

    const lists = (feed: FeedLists) => ({ hides: feed.hides, labellers: feed.labellers, hideLabels: feed.hideLabels });

    // The page of a list a read asks for, or undefined after answering 400.
    const paging = (req: Request, res: Response): { limit?: number; offset?: number; kinds?: string[] } | undefined => {
        const limit = whole(req.query.limit);
        const offset = whole(req.query.offset);
        const kinds = strings(req.query.kind);

        if (limit === null || offset === null || kinds === undefined) {
            res.status(400).json({ error: 'expected limit and offset as whole numbers, and kind parameters' });
            return undefined;
        }

        return { ...(limit === undefined ? {} : { limit }), ...(offset === undefined ? {} : { offset }), ...(kinds.length ? { kinds } : {}) };
    };

    // The feed's follows, with the user first: a user's timeline holds their
    // own posts. With `author`, that one author's publications, as on an
    // author's page.
    router.get('/timeline', through(async (feed, req, res) => {
        const page = paging(req, res);
        const { titled, author } = req.query;

        if (!page) {
            return undefined;
        }
        if (titled !== undefined && titled !== 'true' && titled !== 'false') {
            res.status(400).json({ error: 'expected titled as true or false' });
            return undefined;
        }
        if (author !== undefined && !isDid(author)) {
            res.status(400).json({ error: 'expected one author parameter' });
            return undefined;
        }

        const authors = author !== undefined ? [author] : [...new Set([userOf(req), ...feed.follows])];

        return indexer!.timeline(authors, { ...page, ...(titled === undefined ? {} : { titled: titled === 'true' }), ...lists(feed) });
    }));

    // What others did to an author's objects: the user's, unless `author` names another.
    router.get('/activity', through(async (feed, req, res) => {
        const page = paging(req, res);
        const { author } = req.query;

        if (!page) {
            return undefined;
        }
        if (author !== undefined && !isDid(author)) {
            res.status(400).json({ error: 'expected one author parameter' });
            return undefined;
        }

        return indexer!.activity(author ?? userOf(req), { ...page, ...lists(feed) });
    }));

    router.get('/publications/:did', through(async (feed, req, res) => {
        const { versionId } = req.query;

        if (versionId !== undefined && typeof versionId !== 'string') {
            res.status(400).json({ error: 'expected versionId as a string' });
            return undefined;
        }

        const found = await indexer!.publication(String(req.params.did), { ...lists(feed), ...(versionId === undefined ? {} : { versionId }) });

        if (!found) {
            res.status(404).json(NO_PUBLICATION);
        }

        return found;
    }));

    router.get('/threads/:did', through((feed, req) => indexer!.thread(String(req.params.did), lists(feed))));

    router.get('/boosts/:did', through((feed, req) => indexer!.boosts(String(req.params.did), { hides: feed.hides })));

    router.get('/tags/:did', through((feed, req) => indexer!.tags(String(req.params.did), { hides: feed.hides })));
}
