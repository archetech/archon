import { createHash } from 'node:crypto';
import express from 'express';
import type { Request, Response, Router } from 'express';
import { IndexerError } from '@didcid/memeplex/client';
import type { IndexerClient } from '@didcid/memeplex/client';
import type { Relation } from '@didcid/memeplex';

// A user's private feeds and settings, kept in vaults that the service's own
// Keymaster creates and owns, with the user as their only member
// (docs/plans/memepool-feeds.md, decision 5), and the indexer's reads through
// one of those feeds (decision 3).
//
// Each feed is a vault whose DID is the feed's DID, holding the feed document
// as the item `feed`. Each user has one more vault, their settings, holding the
// item `settings`: the DIDs of their feeds, which one is current, and the seen
// state of their notifications and timeline. The service finds a user's
// settings vault by an alias in its own wallet (`settingsAlias`).
//
// A feed may include other feeds of the user's, and published feeds. A read
// through a feed uses its effective lists: its own and those of every feed it
// includes, transitively.
//
// A user can publish one of their feeds as a Memeplex `feed` object (decision
// 7): its effective lists are written to the node as one JSON document, and the
// object refers to it. A read can also go through a published feed, by the
// version of it that the indexer reports as attributed.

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
    removeAlias(alias: string): Promise<boolean>;
    resolveDID(did: string): Promise<{ didDocumentMetadata?: { deactivated?: boolean } }>;
}

// The indexer's reads that the service makes through a feed.
export type FeedIndexer = Pick<IndexerClient, 'publication' | 'timeline' | 'activity' | 'thread' | 'boosts' | 'tags' | 'relations'>
    & Pick<IndexerClient, 'search' | 'tagged' | 'recent' | 'authors'>;

// Where the document of a published feed is read from: the node, which limits
// how much it reads to its own download limit.
export interface FeedContent {
    text(cid: string): Promise<string | null>;
}

// Work for a user that was queued before their data was removed, and does not
// run. The session it came with has been ended, so the routes answer 401.
export class SettingsRemoved extends Error {
    constructor() {
        super('not signed in');
        this.name = 'SettingsRemoved';
    }
}

// Why a feed could not be published or withdrawn, with the status to answer.
export class FeedRefusal extends Error {
    readonly status: number;

    constructor(status: number, message: string) {
        super(message);
        this.name = 'FeedRefusal';
        this.status = status;
    }
}

// What publishes a feed under the user's grant, which is the work of the rest
// of the service. Each throws FeedRefusal for a request it refuses.
export interface FeedPublisher {
    // Stores `document` on the node and publishes it as a `feed` object titled
    // `title`, or as a new version of `existing` where that object is still
    // published. Gives the object's DID.
    publish(user: string, title: string, document: string, existing?: string): Promise<string>;
    // Withdraws a published feed object.
    withdraw(user: string, did: string): Promise<void>;
}

export interface FeedOptions {
    keymaster: FeedKeymaster;
    // Without an indexer, the service keeps feeds but reads through none.
    indexer?: FeedIndexer;
    // Where a published feed's document is read from. Without it, the service
    // reads through no published feed.
    content?: FeedContent;
    // What publishes a user's feed. Without it, the service publishes none.
    publisher?: FeedPublisher;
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
    // Other feeds, the user's own or published ones, whose lists are added to
    // this one's.
    includes?: string[];
    // The `feed` object this feed was last published as. Only the service
    // writes it.
    published?: string;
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

// A user's preferences: whatever the pages store, as a JSON object. The service
// checks only that it is an object.
export type Preferences = Record<string, unknown>;

interface Settings {
    settings: 1;
    feeds: string[];
    current?: string;
    seen: { notifications: Seen; timeline: Seen };
    preferences: Preferences;
    [field: string]: unknown;
}

// A draft: what a user has written and not published, as the pages keep it.
// `fields` are the composer's, which the service does not read. `updated` is
// when the user last changed it, by the browser's clock, and `version` the
// version of a publication that an edit's draft was made from.
export interface Draft {
    fields: Record<string, unknown>;
    updated: string;
    version?: string;
}

export type Drafts = Record<string, Draft>;

// A user's drafts as the service keeps them, with the time each removed draft
// had last been changed, by key.
export interface KeptDrafts {
    drafts: Drafts;
    removed: Record<string, string>;
}

// How many removals are kept. A copy of a draft removed before the newest of
// these is stored again if a browser that kept it sends it.
const REMOVALS_KEPT = 200;

// How a draft is named: the pages name each composer, such as `post`,
// `reply:<DID>` or `edit:<DID>`.
const DRAFT_KEY = /^[A-Za-z0-9:._-]{1,200}$/;
// The most drafts a user keeps, and the most bytes they take in all. Every
// draft is written to the vault with the rest, so these bound each write.
export const DRAFTS_LIMIT = 50;
export const DRAFT_BYTES = 5_000_000;

// A draft as sent, or undefined when it is not one.
export function draftFrom(value: unknown): Draft | undefined {
    if (!isObject(value) || !isObject(value.fields) || typeof value.updated !== 'string' || Number.isNaN(Date.parse(value.updated))) {
        return undefined;
    }
    if (value.version !== undefined && typeof value.version !== 'string') {
        return undefined;
    }

    return { fields: value.fields, updated: value.updated, ...(value.version !== undefined ? { version: value.version } : {}) };
}

// A key made only of dots is refused: in a path it is a dot segment, which a
// client resolves before sending, so `/settings/drafts/..` would reach
// `/settings`.
export const isDraftKey = (key: string) => DRAFT_KEY.test(key) && !/^\.+$/.test(key);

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
// What a read through a feed answers for a DID that is neither one of the
// user's feeds nor a published feed it can use. It is the same for both, so
// that a read does not say whether a DID is someone else's private feed.
const NO_FEED = { error: 'no feed of yours or published feed with that DID' };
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

// Adds seen state to what is stored. An entry already stored keeps the later
// of its two times, the later cutoff wins, and only the newest SEEN_LIMIT entries are kept: the
// cutoff then moves up to the newest of those dropped, as the pages do it.
export function mergeSeen(current: Seen, added: Seen): Seen {
    const entries = new Map(current.seen);

    for (const [did, time] of added.seen) {
        if (!entries.has(did) || timeOf(time) > timeOf(entries.get(did))) {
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

// Settings as stored, with each known field checked and the rest kept.
function settingsFrom(value: unknown): Settings {
    const stored = isObject(value) ? value : {};
    const feeds = Array.isArray(stored.feeds) ? stored.feeds.filter(isDid) : [];
    const seen = isObject(stored.seen) ? stored.seen : {};

    return {
        ...stored,
        settings: 1,
        feeds,
        current: typeof stored.current === 'string' && feeds.includes(stored.current) ? stored.current : feeds[0],
        seen: { ...seen, notifications: storedSeen(seen.notifications), timeline: storedSeen(seen.timeline) },
        preferences: isObject(stored.preferences) ? stored.preferences : {},
    };
}

// Merges changed preferences into the stored ones: a key sent as null is
// removed, and any other key is set to the value sent.
// Built with Object.fromEntries, which defines each key as an own property,
// so that a key such as `__proto__` is stored like any other.
export function mergePreferences(current: Preferences, changes: Preferences): Preferences {
    const merged = new Map(Object.entries(current));

    for (const [key, value] of Object.entries(changes)) {
        if (value === null) {
            merged.delete(key);
        }
        else {
            merged.set(key, value);
        }
    }

    return Object.fromEntries(merged);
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

// The lists of a published feed's document, or undefined when it is not a
// valid feed document. Fields this service does not know are ignored, and so
// is `includes`: a published feed is read as it is, and expands nothing.
export function publishedLists(text: string): FeedLists | undefined {
    let doc: unknown;

    try {
        doc = JSON.parse(text);
    }
    catch {
        return undefined;
    }
    if (!isObject(doc)) {
        return undefined;
    }

    const { includes: _includes, ...rest } = doc;

    void _includes;
    if (feedProblem(rest) !== undefined) {
        return undefined;
    }

    const valid = rest as unknown as FeedDocument;

    return { follows: valid.follows, hides: valid.hides, labellers: valid.labellers, hideLabels: valid.hideLabels };
}

// A published feed as the service reads it: the attributed version of its
// object, by its `versionId`, and the lists in that version's document.
// `pending` is whether a later version of the object waits to be anchored.
export interface PublishedFeed {
    did: string;
    author: string;
    title: string;
    version: string;
    lists: FeedLists;
    pending: boolean;
}

const publishedKey = (did: string) => `published ${did}`;

// Reads published feeds. The indexer is asked for a feed's attributed state
// each time the feed is used, since its author can edit it through another
// site, and its document is read again only when the attributed version is
// new. A feed that is not published, is withdrawn, is blocked by the site, or
// whose document cannot be read or is not a valid one, is not found.
export class PublishedFeeds {
    constructor(
        private readonly indexer: FeedIndexer | undefined,
        private readonly content: FeedContent | undefined,
        private readonly cache: FeedCache,
        private readonly blocked: (did: string) => boolean,
    ) { }

    // A published feed, or undefined when there is none to use. Throws when
    // the indexer does not answer.
    async read(did: string): Promise<PublishedFeed | undefined> {
        if (!this.indexer || !this.content || !isDid(did) || this.blocked(did)) {
            return undefined;
        }

        const found = await this.indexer.publication(did);
        const object = found?.memeplex;

        if (!found || found.state !== 'published' || found.current === undefined || object?.kind !== 'feed'
            || typeof object.author !== 'string' || this.blocked(object.author)) {
            return undefined;
        }

        const version = found.versions[found.current]?.opid;
        const cid = object.content?.cid;

        if (typeof version !== 'string' || typeof cid !== 'string') {
            return undefined;
        }

        const held = this.cache.get<{ version: string; lists: FeedLists | null }>(publishedKey(did));
        let lists = held?.version === version ? held.lists : undefined;

        if (lists === undefined) {
            let text: string | null;

            // Content that cannot be read now may be readable later, so the
            // failure is not kept.
            try {
                text = await this.content.text(cid);
            }
            catch {
                return undefined;
            }
            if (typeof text !== 'string') {
                return undefined;
            }
            lists = publishedLists(text) ?? null;
            this.cache.set(publishedKey(did), { version, lists }, Buffer.byteLength(text, 'utf8'));
        }
        if (!lists) {
            return undefined;
        }

        return {
            did,
            author: object.author,
            title: typeof object.title === 'string' ? object.title : '',
            version,
            lists,
            pending: found.versions.slice(found.current + 1).some(each => each.outcome === 'pending'),
        };
    }

    // A published feed's lists, or undefined where it cannot be used for any
    // reason, the indexer not answering included.
    async lists(did: string): Promise<FeedLists | undefined> {
        return (await this.read(did).catch(() => undefined))?.lists;
    }
}

type Loaded = { vault: string; settings: Settings };

const settingsKey = (user: string) => `settings ${user}`;
const draftsKey = (user: string) => `drafts ${user}`;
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
    // How many times each user's data has been removed. Work queued before a
    // removal does not run after it.
    private readonly epochs = new Map<string, number>();

    constructor(keymaster: FeedKeymaster, registry = 'hyperswarm', cache = new FeedCache()) {
        this.keymaster = keymaster;
        this.registry = registry;
        this.cache = cache;
    }

    // Runs `work` after every earlier piece of work for the same user. Work
    // queued before a removal of the user's data that has since succeeded
    // fails with SettingsRemoved instead of running: it would otherwise make
    // a new settings vault for a user whose sessions have all been ended.
    private serial<T>(user: string, work: () => Promise<T>): Promise<T> {
        const before = this.queues.get(user) ?? Promise.resolve();
        const epoch = this.epochs.get(user) ?? 0;
        const run = before.then(() => {
            if ((this.epochs.get(user) ?? 0) !== epoch) {
                throw new SettingsRemoved();
            }

            return work();
        });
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
        let stored: Buffer | null = null;
        let settings: Settings;
        let bytes: number;

        if (vault) {
            try {
                stored = await this.keymaster.getVaultItem(vault, 'settings');
            }
            catch (error) {
                // A settings vault that is revoked was removed by an earlier
                // removal that failed after revoking it: the user has no
                // settings, and the alias that names it is stale.
                if (!await this.deactivated(vault)) {
                    throw error;
                }
                accepted(await this.keymaster.removeAlias(alias), 'the removal of the settings alias');
                vault = null;
            }
        }
        if (vault) {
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

    // Whether a DID is deactivated, which is what a revoked vault is.
    private async deactivated(did: string): Promise<boolean> {
        return (await this.keymaster.resolveDID(did)).didDocumentMetadata?.deactivated === true;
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

    // A user's feeds and which one is current. The first time a user asks, the
    // service creates their settings vault, with no feeds in it, unless told
    // not to `create` one.
    //
    // Each feed is listed by its title and version, not its document: the
    // documents are read one at a time, so that a listing holds at most one.
    list(user: string, create = true): Promise<{ feeds: { did: string; title: string | null; version: string | null }[]; current: string | null }> {
        return this.serial(user, async () => {
            const loaded = create ? await this.load(user, true) : await this.load(user, false);

            if (!loaded) {
                return { feeds: [], current: null };
            }

            const { settings } = loaded;
            const feeds = [];

            // A feed whose document cannot be read is listed with none, so
            // that it does not hide the others.
            for (const did of settings.feeds) {
                const found = await this.document(did).catch(() => undefined);

                feeds.push({ did, title: found?.feed.title ?? null, version: found?.version ?? null });
            }

            return { feeds, current: settings.current ?? null };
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

    // Creates a feed, which becomes current when the user has no other.
    // A new feed is published nowhere, whatever the document says.
    create(user: string, sent: FeedDocument): Promise<{ did: string; version: string }> {
        const { published: _published, ...doc } = sent;

        void _published;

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
    //
    // The stored `published` is kept, whatever the new document says.
    replace(user: string, did: string, sent: FeedDocument, from: string): Promise<'none' | { version: string } | { conflict: StoredFeed | null }> {
        return this.serial(user, async () => {
            const loaded = await this.load(user, false);

            if (!loaded?.settings.feeds.includes(did)) {
                return 'none';
            }

            const current = await this.document(did);

            if (current?.version !== from) {
                return { conflict: current ?? null };
            }

            const { published: _published, ...rest } = sent;
            const doc = current.feed.published === undefined ? rest : { ...rest, published: current.feed.published };

            void _published;

            const bytes = json(doc);

            // Dropped first: a write that fails may still have been stored, so
            // the next read loads what the vault holds.
            this.cache.delete(feedKey(did));
            accepted(await this.keymaster.addVaultItem(did, 'feed', bytes), 'the feed');

            return { version: versionOf(bytes) };
        });
    }

    // Records the `feed` object a feed was published as, or with undefined
    // that it is published no more. Gives the feed as it then is, or 'none'
    // when the user has no such feed. Throws when its document cannot be read.
    setPublished(user: string, did: string, published: string | undefined): Promise<StoredFeed | 'none'> {
        return this.serial(user, async () => {
            const loaded = await this.load(user, false);

            if (!loaded?.settings.feeds.includes(did)) {
                return 'none';
            }

            const current = await this.document(did);

            if (!current) {
                throw new Error(`the document of the feed ${did} cannot be read`);
            }
            if (current.feed.published === published) {
                return current;
            }

            const { published: _published, ...rest } = current.feed;
            const doc: FeedDocument = published === undefined ? rest : { ...rest, published };
            const bytes = json(doc);

            void _published;
            this.cache.delete(feedKey(did));
            accepted(await this.keymaster.addVaultItem(did, 'feed', bytes), 'the feed');

            return { feed: doc, version: versionOf(bytes) };
        });
    }

    // Deletes a feed: it leaves the user's settings and its vault is revoked.
    // The user's last feed is not deleted.
    // A published feed is not deleted ('published'): its `published` is the
    // only way to withdraw or edit the published object.
    remove(user: string, did: string): Promise<'deleted' | 'none' | 'last' | 'published'> {
        return this.serial(user, async () => {
            const loaded = await this.load(user, false);

            if (!loaded?.settings.feeds.includes(did)) {
                return 'none';
            }
            if (loaded.settings.feeds.length === 1) {
                return 'last';
            }
            // A document that cannot be read may name a published object, so
            // the feed is not deleted then: the failure fails the request.
            const current = await this.document(did);

            if (!current) {
                throw new Error(`the document of the feed ${did} cannot be read`);
            }
            if (current.feed.published !== undefined) {
                return 'published';
            }

            const feeds = loaded.settings.feeds.filter(each => each !== did);

            await this.save(user, loaded.vault, { ...loaded.settings, feeds, current: loaded.settings.current === did ? feeds[0] : loaded.settings.current });
            this.cache.delete(feedKey(did));
            // The feed is already gone from the user's settings, which is what
            // makes it theirs, so a revocation that fails or is refused does not
            // fail the delete. A vault that was not revoked is still readable
            // only by the service and the user.
            await this.keymaster.revokeDID(did).catch(() => false);

            return 'deleted';
        });
    }

    // Makes one of a user's feeds current. False when the user has no such feed.
    choose(user: string, did: string): Promise<boolean> {
        return this.serial(user, async () => {
            const loaded = await this.load(user, false);

            if (!loaded?.settings.feeds.includes(did)) {
                return false;
            }
            if (loaded.settings.current !== did) {
                await this.save(user, loaded.vault, { ...loaded.settings, current: did });
            }

            return true;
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

    // A user's preferences. A user with no settings has none.
    preferences(user: string): Promise<Preferences> {
        return this.serial(user, async () => (await this.load(user, false))?.settings.preferences ?? {});
    }

    // Merges changed preferences into a user's stored ones (`mergePreferences`),
    // and gives the preferences as they then are.
    setPreferences(user: string, changes: Preferences): Promise<Preferences> {
        return this.serial(user, async () => {
            const { vault, settings } = await this.load(user, true);
            const preferences = mergePreferences(settings.preferences, changes);

            if (JSON.stringify(preferences) !== JSON.stringify(settings.preferences)) {
                await this.save(user, vault, { ...settings, preferences });
            }

            return preferences;
        });
    }

    // A user's drafts and the removals kept, as stored in the item `drafts`
    // of their settings vault. Called inside `serial`.
    private async storedDrafts(user: string, vault: string | undefined): Promise<KeptDrafts> {
        const held = this.cache.get<KeptDrafts>(draftsKey(user));

        if (held) {
            return held;
        }

        const stored = vault ? await this.keymaster.getVaultItem(vault, 'drafts') : null;
        const parsed: unknown = stored ? JSON.parse(stored.toString('utf8')) : {};
        const kept: KeptDrafts = { drafts: {}, removed: {} };

        if (isObject(parsed)) {
            for (const [key, value] of Object.entries(isObject(parsed.drafts) ? parsed.drafts : {})) {
                const draft = draftFrom(value);

                if (draft && isDraftKey(key)) {
                    kept.drafts[key] = draft;
                }
            }
            for (const [key, value] of Object.entries(isObject(parsed.removed) ? parsed.removed : {})) {
                if (isDraftKey(key) && typeof value === 'string' && !Number.isNaN(Date.parse(value))) {
                    kept.removed[key] = value;
                }
            }
        }
        this.cache.set(draftsKey(user), kept, stored?.length ?? 0);

        return kept;
    }

    // Writes a user's drafts. Called inside `serial`.
    private async saveDrafts(user: string, vault: string, kept: KeptDrafts): Promise<void> {
        const bytes = json(kept);

        this.cache.delete(draftsKey(user));
        accepted(await this.keymaster.addVaultItem(vault, 'drafts', bytes), 'the drafts');
        this.cache.set(draftsKey(user), kept, bytes.length);
    }

    // A user's drafts, and when each draft that was removed had last been
    // changed. A user with no settings has none.
    drafts(user: string): Promise<KeptDrafts> {
        return this.serial(user, async () => this.storedDrafts(user, (await this.load(user, false))?.vault));
    }

    // Stores a draft under its key, unless the one stored was changed later,
    // as when a browser sends what it held before another browser changed it.
    // Gives the draft now stored; `{ removed }`, the time the draft removed
    // under that key had been changed at, when this one was changed no later,
    // since it is a copy of what was removed; or `too-many` / `too-large` when
    // storing it would keep more than DRAFTS_LIMIT drafts or DRAFT_BYTES bytes.
    setDraft(user: string, key: string, draft: Draft): Promise<Draft | { removed: string } | 'too-many' | 'too-large'> {
        return this.serial(user, async () => {
            const { vault } = await this.load(user, true);
            const { drafts, removed } = await this.storedDrafts(user, vault);
            const stored = drafts[key];
            const gone = removed[key];

            if (gone !== undefined && Date.parse(draft.updated) <= Date.parse(gone)) {
                return { removed: gone };
            }
            if (stored && Date.parse(stored.updated) > Date.parse(draft.updated)) {
                return stored;
            }
            if (!stored && Object.keys(drafts).length >= DRAFTS_LIMIT) {
                return 'too-many';
            }

            const changed: KeptDrafts = {
                drafts: Object.fromEntries([...Object.entries(drafts).filter(([each]) => each !== key), [key, draft]]),
                removed: Object.fromEntries(Object.entries(removed).filter(([each]) => each !== key)),
            };

            if (json(changed).length > DRAFT_BYTES) {
                return 'too-large';
            }
            if (JSON.stringify(stored) !== JSON.stringify(draft) || gone !== undefined) {
                await this.saveDrafts(user, vault, changed);
            }

            return draft;
        });
    }

    // Removes the draft under a key that was changed no later than `before`,
    // and keeps `before` as when the removed draft had been changed, so that
    // a copy of it, which another browser may send later, is not stored
    // again. A draft changed later is kept.
    removeDraft(user: string, key: string, before: string): Promise<void> {
        return this.serial(user, async () => {
            const loaded = await this.load(user, false);

            if (!loaded) {
                return;
            }

            const { drafts, removed } = await this.storedDrafts(user, loaded.vault);
            const stored = drafts[key];
            const gone = removed[key];

            if (gone !== undefined && Date.parse(gone) >= Date.parse(before)) {
                return;
            }

            const keep = stored !== undefined && Date.parse(stored.updated) > Date.parse(before);
            // The newest removals, so that the list stays bounded.
            const kept = Object.entries({ ...removed, [key]: before })
                .sort(([, one], [, other]) => Date.parse(other) - Date.parse(one))
                .slice(0, REMOVALS_KEPT);

            await this.saveDrafts(user, loaded.vault, {
                drafts: keep ? drafts : Object.fromEntries(Object.entries(drafts).filter(([each]) => each !== key)),
                removed: Object.fromEntries(kept),
            });
        });
    }

    // Removes everything the service keeps for a user: each feed's vault and
    // the settings vault are revoked, the settings alias is removed from the
    // service's wallet, and the cache forgets them. A user who then asks for
    // their feeds is given a new, empty settings vault.
    //
    // Nothing is removed while one of the user's feeds is published: the
    // feed's `published` is the only way to withdraw the published object. The
    // answer then lists those feeds, each with the object it is published as.
    // A feed whose document cannot be read may be published, so that failure
    // fails the request and nothing is removed.
    //
    // A revocation that fails fails the request. The feeds already revoked are
    // first removed from the settings, so that a retry starts from what is
    // left. The settings vault is revoked before its alias is removed, so that
    // no live vault is left unnamed. A retry also succeeds from the states a
    // failed save or a failed call can leave: a feed whose vault is revoked
    // is skipped, and an alias that names a revoked settings vault counts as
    // no settings and is removed (`load`).
    //
    // Once a removal succeeds, work for the user that was queued behind it
    // fails with SettingsRemoved (`serial`).
    removeAll(user: string): Promise<'removed' | { published: { did: string; published: string }[] }> {
        return this.serial(user, async () => {
            const loaded = await this.load(user, false);
            const removed = () => {
                this.epochs.set(user, (this.epochs.get(user) ?? 0) + 1);

                return 'removed' as const;
            };

            if (!loaded) {
                return removed();
            }

            const { vault, settings } = loaded;
            const published: { did: string; published: string }[] = [];
            // The feeds whose vaults are not yet revoked. One that is revoked
            // was removed by an earlier removal that failed afterwards.
            const live: string[] = [];

            for (const did of settings.feeds) {
                const found = await this.document(did).catch(() => undefined);

                if (!found) {
                    if (await this.deactivated(did)) {
                        continue;
                    }
                    throw new Error(`the document of the feed ${did} cannot be read`);
                }
                live.push(did);
                if (found.feed.published !== undefined) {
                    published.push({ did, published: found.feed.published });
                }
            }
            if (published.length > 0) {
                return { published };
            }

            const revoked = async (did: string) => this.keymaster.revokeDID(did).catch(() => false);
            let left = live;
            // Stores the settings with only the feeds that are left. A failure
            // here leaves the stored settings as they were, which still name
            // feeds already revoked, and a retry then fails to read them.
            const keepLeft = () => (left.length === settings.feeds.length
                ? Promise.resolve()
                : this.save(user, vault, { ...settings, feeds: left, current: left.includes(settings.current ?? '') ? settings.current : left[0] }).catch(() => undefined));

            for (const did of live) {
                this.cache.delete(feedKey(did));
                if (!await revoked(did)) {
                    await keepLeft();
                    throw new Error(`the node did not revoke the feed ${did}`);
                }
                left = left.filter(each => each !== did);
            }

            this.cache.delete(settingsKey(user));
            this.cache.delete(draftsKey(user));
            if (!await revoked(vault)) {
                await keepLeft();
                throw new Error('the node did not revoke the settings vault');
            }
            // Removed after the vault is revoked, so that a live vault is
            // always named. An alias left naming a revoked vault is removed
            // by the next `load`.
            if (!await this.keymaster.removeAlias(settingsAlias(user)).catch(() => false)) {
                throw new Error('the settings alias was not removed');
            }

            return removed();
        });
    }

    // The effective lists of one of a user's feeds: its own and those of every
    // feed it includes, transitively, each list the union of theirs. An
    // included feed is one of the user's own, which may include more, or a
    // published feed, read by `published`, which includes nothing. Each feed is
    // read once, so feeds that include each other are fine.
    //
    // An included DID that cannot be applied is left out and listed in
    // `unavailable`: one of the user's feeds whose document cannot be read, or
    // a DID that is not a published feed that `published` can read, which is
    // what someone else's private feed is. Undefined when `did` is not one of
    // the user's feeds or not a feed at all; throws when its own document
    // cannot be read.
    async listsOf(
        user: string,
        did: string,
        published: (did: string) => Promise<FeedLists | undefined> = async () => undefined,
    ): Promise<{ lists: FeedLists; unavailable: string[] } | undefined> {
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
        const unavailable: string[] = [];
        // Each feed read, by its lists and what it includes. A published feed includes nothing.
        const waiting: (FeedLists & { includes?: string[] })[] = [root];

        for (let doc = waiting.shift(); doc; doc = waiting.shift()) {
            for (const list of LISTS) {
                doc[list].forEach(each => lists[list].add(each));
            }
            for (const included of doc.includes ?? []) {
                if (visited.has(included)) {
                    continue;
                }
                visited.add(included);

                if (settings.feeds.includes(included)) {
                    const found = await read(included).catch(() => undefined);

                    if (found) {
                        waiting.push(found);
                    }
                    else {
                        unavailable.push(included);
                    }
                    continue;
                }

                const found = await published(included);

                if (found) {
                    waiting.push(found);
                }
                else {
                    unavailable.push(included);
                }
            }
        }

        return {
            lists: { follows: [...lists.follows], hides: [...lists.hides], labellers: [...lists.labellers], hideLabels: [...lists.hideLabels] },
            unavailable,
        };
    }
}

// The four lists in a request, or undefined when any is missing or not a list of strings.
function listsIn(sent: unknown): FeedLists | undefined {
    if (!isObject(sent)) {
        return undefined;
    }

    const valid = LISTS.every(list => Array.isArray(sent[list]) && (sent[list] as unknown[]).every(each => typeof each === 'string'));

    return valid ? sent as unknown as FeedLists : undefined;
}

// Whether two lists hold the same entries, in whatever order.
const sameEntries = (one: string[], other: string[]): boolean => {
    const first = new Set(one);
    const second = new Set(other);

    return first.size === second.size && [...first].every(each => second.has(each));
};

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
// request but a GET from an author on the site's block lists (`blocked`),
// except `DELETE /settings`.
//
// The reads through a feed and `GET /published/:did` are also reached by a
// visitor, who has no session: they can read through a published feed only.
//
// `signOut` ends every session of a user, and is called once their data is removed.
export function feedRoutes(
    router: Router,
    options: FeedOptions,
    blocked: (did: string) => boolean = () => false,
    signOut: (user: string, res: Response) => void = () => undefined,
): void {
    const { indexer, publisher } = options;
    const cache = options.cache ?? new FeedCache();
    const store = new FeedStore(options.keymaster, options.registry, cache);
    const published = new PublishedFeeds(indexer, options.content, cache, blocked);
    const publishedLists = (did: string) => published.lists(did);
    const body = express.json({ limit: FEED_REQUEST_LIMIT });
    // The user's feeds that are being published or withdrawn, so that two
    // requests at once do not create two objects for one feed.
    const publishing = new Set<string>();

    // A route whose failures to reach the node answer 502, and whose work
    // that a removal of the user's data stopped answers 401.
    const guarded = (handler: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response) => {
        try {
            await handler(req, res);
        }
        catch (error) {
            if (error instanceof SettingsRemoved) {
                res.status(401).json({ error: error.message });
                return;
            }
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

    // One of the user's feeds, with the DIDs in its `includes`, transitively,
    // that are left out of its effective lists (`unavailable`).
    router.get('/feeds/:did', guarded(async (req, res) => {
        const did = String(req.params.did);
        const found = await store.read(userOf(req), did);

        if (found === 'none') {
            res.status(404).json(NOT_YOURS);
            return;
        }

        const effective = await store.listsOf(userOf(req), did, publishedLists);

        res.json({ ...found, unavailable: effective?.unavailable ?? [] });
    }));

    // Publishes one of the user's feeds: its effective lists, written out as
    // they are now, become a feed document on the node, and a `feed` object
    // refers to it. A feed published before is published again as a new
    // version of the same object. The answer is the object's DID with the
    // user's feed as it then is, which names the object as `published`.
    //
    // The body is the four lists the user was shown and confirmed. The feed is
    // published only when its effective lists have the same entries; otherwise
    // the answer is 409 with the lists as they are now, for the user to review.
    router.post('/feeds/:did/publish', body, guarded(async (req, res) => {
        const user = userOf(req);
        const did = String(req.params.did);
        const confirmed = listsIn(req.body);

        if (!publisher) {
            res.status(501).json({ error: 'this service publishes no feeds' });
            return;
        }
        if (!confirmed) {
            res.status(400).json({ error: 'send the lists you confirmed as `follows`, `hides`, `labellers` and `hideLabels`, each a list of strings' });
            return;
        }
        if (publishing.has(did)) {
            res.status(409).json({ error: 'this feed is already being published or withdrawn' });
            return;
        }
        publishing.add(did);
        try {
            const found = await store.read(user, did);

            if (found === 'none') {
                res.status(404).json(NOT_YOURS);
                return;
            }

            const effective = await store.listsOf(user, did, publishedLists);

            if (!effective) {
                res.status(404).json(NOT_YOURS);
                return;
            }

            if (!LISTS.every(list => sameEntries(effective.lists[list], confirmed[list]))) {
                res.status(409).json({ error: 'the feed has changed since you reviewed it', ...effective.lists });
                return;
            }

            const { title } = found.feed;
            const document = JSON.stringify({ feed: 1, title, ...effective.lists });
            const before = isDid(found.feed.published) ? found.feed.published : undefined;
            const object = await publisher.publish(user, title, document, before);
            let saved: StoredFeed | 'none';

            try {
                saved = await store.setPublished(user, did, object);
            }
            catch (error) {
                // A new object that the feed does not name could never be
                // withdrawn or edited, so it is withdrawn now, as far as it can be.
                if (object !== before) {
                    await publisher.withdraw(user, object).catch(() => undefined);
                }
                throw error;
            }

            if (saved === 'none') {
                // The feed was deleted meanwhile, and nothing names the object.
                if (object !== before) {
                    await publisher.withdraw(user, object).catch(() => undefined);
                }
                res.status(404).json(NOT_YOURS);
                return;
            }
            res.json({ did: object, ...saved });
        }
        catch (error) {
            if (!(error instanceof FeedRefusal)) {
                throw error;
            }
            res.status(error.status).json({ error: error.message });
        }
        finally {
            publishing.delete(did);
        }
    }));

    // Withdraws the published feed of one of the user's feeds, which is then
    // published no more. The answer is the user's feed as it then is.
    router.delete('/feeds/:did/publish', guarded(async (req, res) => {
        const user = userOf(req);
        const did = String(req.params.did);

        if (!publisher) {
            res.status(501).json({ error: 'this service publishes no feeds' });
            return;
        }
        if (publishing.has(did)) {
            res.status(409).json({ error: 'this feed is already being published or withdrawn' });
            return;
        }
        publishing.add(did);
        try {
            const found = await store.read(user, did);

            if (found === 'none') {
                res.status(404).json(NOT_YOURS);
                return;
            }
            if (!isDid(found.feed.published)) {
                res.status(404).json({ error: 'this feed is not published' });
                return;
            }
            await publisher.withdraw(user, found.feed.published);

            const saved = await store.setPublished(user, did, undefined);

            if (saved === 'none') {
                res.status(404).json(NOT_YOURS);
                return;
            }
            res.json(saved);
        }
        catch (error) {
            if (!(error instanceof FeedRefusal)) {
                throw error;
            }
            res.status(error.status).json({ error: error.message });
        }
        finally {
            publishing.delete(did);
        }
    }));

    // What the pages show of a published feed: its title, author and lists, as
    // its attributed version has them. Its author is also told whether a later
    // version waits to be anchored. Open to a visitor.
    router.get('/published/:did', async (req, res) => {
        let found: PublishedFeed | undefined;

        try {
            found = await published.read(String(req.params.did));
        }
        catch {
            res.status(502).json({ error: 'the indexer did not answer' });
            return;
        }
        if (!found) {
            res.status(404).json(NO_FEED);
            return;
        }

        const { pending, lists, ...shown } = found;

        res.json({ ...shown, ...lists, ...(userOf(req) === found.author ? { pending } : {}) });
    });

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
        if (outcome === 'published') {
            res.status(409).json({ error: 'withdraw the published feed before deleting this feed' });
            return;
        }
        res.json(true);
    }));

    router.put('/settings/current', guarded(async (req, res) => {
        const feed = isObject(req.body) ? req.body.feed : undefined;

        if (!isDid(feed) || !await store.choose(userOf(req), feed)) {
            res.status(404).json(NOT_YOURS);
            return;
        }
        res.json(true);
    }));

    router.get('/settings/preferences', guarded(async (req, res) => {
        res.json(await store.preferences(userOf(req)));
    }));

    // Merges the keys sent into the stored preferences, so that two browsers
    // changing different preferences do not undo each other. A key sent as
    // null is removed. Keys the service does not know are kept.
    router.put('/settings/preferences', guarded(async (req, res) => {
        if (!isObject(req.body)) {
            res.status(400).json({ error: 'preferences are a JSON object' });
            return;
        }
        res.json(await store.setPreferences(userOf(req), req.body));
    }));

    // Removes the user's feeds and settings, and signs them out everywhere.
    // Refused with 409 while any of their feeds is published, with those feeds.
    router.delete('/settings', guarded(async (req, res) => {
        const user = userOf(req);
        const outcome = await store.removeAll(user);

        if (outcome !== 'removed') {
            res.status(409).json({ error: 'withdraw your published feeds first', published: outcome.published });
            return;
        }
        signOut(user, res);
        res.json(true);
    }));

    // The user's drafts by key, and when each removed draft had been changed.
    router.get('/settings/drafts', guarded(async (req, res) => {
        res.json(await store.drafts(userOf(req)));
    }));

    // A draft is written only for the user `?user=<DID>` names, who must be
    // the one signed in: a page that a user left open keeps their unsent
    // drafts, and sends them with the cookie of whoever signed in since, in
    // another tab. Answers false after answering 400 or 409.
    const forReader = (req: Request, res: Response) => {
        if (typeof req.query.user !== 'string') {
            res.status(400).json({ error: '`user`, the DID the draft is for' });
            return false;
        }
        if (req.query.user !== userOf(req)) {
            res.status(409).json({ error: 'another user is signed in' });
            return false;
        }

        return true;
    };

    // Stores a draft, `{ fields, updated, version? }`. A draft stored with a
    // later `updated` is kept, and is what the answer gives. A copy of a
    // removed draft is not stored: 410 with `{ removed }`.
    router.put('/settings/drafts/:key', guarded(async (req, res) => {
        if (!forReader(req, res)) {
            return;
        }

        const key = String(req.params.key);
        const draft = draftFrom(req.body);

        if (!isDraftKey(key) || !draft) {
            res.status(400).json({ error: 'a draft is { fields: object, updated: time, version?: string }, under a key of letters, digits and :._-' });
            return;
        }

        const stored = await store.setDraft(userOf(req), key, draft);

        if (stored === 'too-many') {
            res.status(409).json({ error: `you keep ${DRAFTS_LIMIT} drafts already` });
            return;
        }
        if (stored === 'too-large') {
            res.status(413).json({ error: `your drafts would take more than ${DRAFT_BYTES} bytes` });
            return;
        }
        if ('removed' in stored) {
            res.status(410).json({ error: 'this draft was removed', removed: stored.removed });
            return;
        }
        res.json(stored);
    }));

    // Removes the draft changed at or before `?before=<time>`, the time of the
    // draft the browser removed, and refuses later copies of it.
    router.delete('/settings/drafts/:key', guarded(async (req, res) => {
        if (!forReader(req, res)) {
            return;
        }

        const key = String(req.params.key);
        const before = typeof req.query.before === 'string' ? req.query.before : '';

        if (!isDraftKey(key) || Number.isNaN(Date.parse(before))) {
            res.status(400).json({ error: 'a draft key, and `before`, the time the removed draft was changed' });
            return;
        }
        await store.removeDraft(userOf(req), key, before);
        res.json(true);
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

    // A read through a feed named by `feed`: one of the user's feeds, or a
    // published feed. The indexer is asked with the feed's effective lists,
    // and its answer is passed on as it is. `own` is whether the feed is one
    // of the user's.
    const through = (read: (feed: FeedLists, req: Request, res: Response, own: boolean) => Promise<unknown>) => async (req: Request, res: Response) => {
        if (!indexer) {
            res.status(501).json({ error: 'this service reads through no indexer' });
            return;
        }

        const named = req.query.feed;

        if (!isDid(named)) {
            res.status(400).json({ error: 'name one of your feeds, or a published feed, with `feed`' });
            return;
        }

        let feed: FeedLists | undefined;
        let own = false;

        try {
            const user = userOf(req);
            const effective = user ? await store.listsOf(user, named, publishedLists) : undefined;

            own = effective !== undefined;
            feed = effective?.lists ?? (await published.read(named))?.lists;
        }
        catch (error) {
            if (error instanceof SettingsRemoved) {
                res.status(401).json({ error: error.message });
                return;
            }
            res.status(502).json({ error: 'the node did not answer' });
            return;
        }
        if (!feed) {
            res.status(404).json(NO_FEED);
            return;
        }

        try {
            const answer = await read(feed, req, res, own);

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

    // The feed's follows, with the user first when the feed is theirs: a
    // user's timeline holds their own posts. With `author`, that one author's
    // publications, as on an author's page.
    router.get('/timeline', through(async (feed, req, res, own) => {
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

        const authors = author !== undefined ? [author] : [...new Set([...(own ? [userOf(req)] : []), ...feed.follows])];

        // A published feed may follow nobody, and the indexer reads a timeline of someone.
        if (authors.length === 0) {
            return { total: 0, publications: [] };
        }

        return indexer!.timeline(authors, { ...page, ...(titled === undefined ? {} : { titled: titled === 'true' }), ...lists(feed) });
    }));

    // What others did to an author's objects: the user's, unless `author`
    // names another. A visitor names one.
    router.get('/activity', through(async (feed, req, res) => {
        const page = paging(req, res);
        const { author } = req.query;

        if (!page) {
            return undefined;
        }
        if ((author !== undefined || !userOf(req)) && !isDid(author)) {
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

    // The publications, by any author, that state a relation to an object,
    // under the feed's moderation. The indexer checks `relation`, and its
    // refusal is passed on.
    router.get('/relations/:did', through(async (feed, req, res) => {
        const page = paging(req, res);
        const { relation } = req.query;

        if (!page) {
            return undefined;
        }
        if (relation !== undefined && typeof relation !== 'string') {
            res.status(400).json({ error: 'expected limit, offset and one relation parameter' });
            return undefined;
        }

        return indexer!.relations(String(req.params.did), {
            limit: page.limit, offset: page.offset, ...(relation === undefined ? {} : { relation: relation as Relation }), ...lists(feed),
        });
    }));

    // Finding publications and authors through a feed: by text, by a
    // publication's own tag or a label from the feed's labellers, everything
    // recent, and authors by name. The
    // indexer checks the query and the tag, and its refusal is passed on.
    type Page = { limit?: number; offset?: number; kinds?: string[]; titled?: boolean };
    const finding = (read: (feed: FeedLists, req: Request, page: Page) => Promise<unknown> | undefined) =>
        through(async (feed, req, res) => {
            const page = paging(req, res);
            const { titled } = req.query;

            if (!page) {
                return undefined;
            }
            if (titled !== undefined && titled !== 'true' && titled !== 'false') {
                res.status(400).json({ error: 'expected titled as true or false' });
                return undefined;
            }

            const answer = read(feed, req, { ...page, ...(titled === undefined ? {} : { titled: titled === 'true' }) });

            if (answer === undefined) {
                res.status(400).json({ error: 'expected one q parameter, or one tag parameter' });
            }

            return answer;
        });
    const one = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

    router.get('/search', finding((feed, req, page) => {
        const q = one(req.query.q);

        return q === undefined ? undefined : indexer!.search(q, { ...page, ...lists(feed) });
    }));

    router.get('/tagged', finding((feed, req, page) => {
        const tag = one(req.query.tag);

        return tag === undefined ? undefined : indexer!.tagged(tag, { ...page, ...lists(feed) });
    }));

    router.get('/recent', finding((feed, _req, page) => indexer!.recent({ ...page, ...lists(feed) })));

    // Authors take only the feed's hidden authors.
    router.get('/authors', finding((feed, req, page) => {
        const q = one(req.query.q);

        return q === undefined ? undefined : indexer!.authors(q, { limit: page.limit, offset: page.offset, hides: feed.hides });
    }));
}
