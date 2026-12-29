import { createHash, randomBytes } from 'node:crypto';
import express from 'express';
import { decode as decodeBolt11 } from 'light-bolt11-decoder';
import { FailureLog, adminRouter } from './admin.js';
import type { AdminOptions } from './admin.js';
import { FeedRefusal, feedRoutes } from './feeds.js';
import type { FeedOptions, FeedPublisher } from './feeds.js';
import { pagePolicy, pageRoutes } from './pages.js';
import { indexerReads, nodeReads } from './passthrough.js';
import { MemoryPreferences, inEffect } from './registries.js';
import type { PreferenceStore } from './registries.js';
import { MemorySessionStore, Sessions, sessionKey } from './sessions.js';
import type { SessionStore } from './sessions.js';
import type { Previews } from './pages.js';
import { imageSize } from 'image-size';
import type { Request, Response, NextFunction } from 'express';
import { COLLECTION_LIMIT, KINDS, PERMITTED_REGISTRIES, actionFor, attribute, namedGrants, readCollectionOrWhy, readGrant } from '@didcid/memeplex';
import type { ResolvedVersion } from '@didcid/memeplex';
import { siteAddress, siteOf } from '@didcid/keymaster/grant';
import { STORED_BYTES_HEADERS } from '@didcid/common/utils';
import { MemeplexClientError, allows, holderOf, liveGrants } from '@didcid/memeplex/client';
import type { FoundGrant, MemeplexClient, ObjectFields, UsableGrant } from '@didcid/memeplex/client';

// The Memepool service over HTTP. Memepool is a Memeplex client: an agent DID
// whose key this service holds. A user signs in by answering a challenge from
// their wallet, grants the service's DID from that wallet, and the service then
// publishes what the user writes, under the user's grant.
//
// A user's private feeds and settings are kept in vaults the service owns
// (feeds.ts), and the service reads through a feed by asking the indexer with
// the feed's lists. Other reads come from the indexer directly.

// The part of a Keymaster that signs a user in.
export interface LoginKeymaster {
    createChallenge(challenge?: Record<string, unknown>): Promise<string>;
    verifyResponse(response: string, options?: { retries?: number }): Promise<{ challenge: string; match: boolean; responder?: string }>;
    resolveDID(did: string, options?: { versionSequence?: number; versionId?: string }): Promise<{
        didDocument?: { id?: string; controller?: string; service?: unknown };
        didDocumentData?: unknown;
        didDocumentRegistration?: { registry?: string; type?: string };
        didDocumentMetadata?: { versionSequence?: string | number; deactivated?: boolean; versionId?: string };
        didResolutionMetadata?: { error?: string };
    }>;
    // Makes an image asset of the bytes, which the node's IPFS pins. Needed
    // only by a service that takes images.
    createImage?(buffer: Buffer, options?: { registry?: string; filename?: string }): Promise<string>;
    // Makes a file asset of the bytes with the name and type given, which the
    // node's IPFS pins. Needed only by a service that takes files to embed.
    createFileStream?(stream: AsyncIterable<Uint8Array>, options?: { registry?: string; filename?: string; contentType?: string; bytes?: number }): Promise<string>;
}

// Where the service keeps the content of what it publishes: its node's IPFS,
// which pins what is added to it. `add` gives the CID of a text. `text` reads
// a text by its CID, with the node's download limit, or gives nothing when the
// node cannot: the service reads only content that another client stored for
// a publication it continues, to store it again here.
export interface ContentStore {
    add(text: string): Promise<string>;
    text?(cid: string): Promise<string | null>;
}

// Where the service stores a file, which gives the CID it is stored under.
// `data` reads one by its CID, as `ContentStore.text` reads a text.
export interface FileStore {
    add(data: Buffer): Promise<string>;
    data?(cid: string): Promise<Buffer | null>;
}

// What the indexer says of a publication: its first DID, the object that
// holds the version shown (`head`, for a chain of more than one), where it
// stands, and its versions. Nothing when the indexer has no attributed
// publication with that DID.
export interface IndexedPublication {
    did?: string;
    head?: string;
    state: string;
    // The object as published, which names its author.
    memeplex?: { author?: unknown };
    // In a chain, each version names the object it is of (`did`).
    versions: { opid?: string; type: string; outcome?: string; did?: string }[];
    current?: number;
}

// Where the service reads an image from: its node's IPFS. `get` gives the bytes
// of a CID, or nothing when the node has none or they are more than `limit`.
export interface ImageStore {
    get(cid: string, limit: number): Promise<Buffer | null>;
}

// How the service learns whose an address is: it asks the address's domain,
// which is what gives out its names. `owner` gives the DID the domain says the
// address belongs to, or nothing when it says none or cannot be asked. The
// asking ends when `signal` says to: the service waits only so long.
export interface AddressBook {
    owner(address: string, signal: AbortSignal): Promise<string | null>;
}

// Who is asked which DID the Memepool at a site's address is: the site
// itself, at `GET /api/v1/config` under that address.
export interface SiteBook {
    did(site: string, signal: AbortSignal): Promise<string | null>;
}

// How the service gets an invoice to pay an author: from the node's Lightning
// mediator, which fetches it from the Lightning service the author's DID
// publishes and pays nothing. `invoice` gives a BOLT11 invoice for `amount`
// sats with `memo` as its description, and throws with the reason when there
// is none.
export interface InvoiceSource {
    invoice(did: string, amount: number, memo: string): Promise<string>;
}

export interface MemepoolOptions {
    client: MemeplexClient;
    keymaster: LoginKeymaster;
    // The name the service gives itself in a grant request.
    name: string;
    // The address users reach the service at, such as `https://node/memepool`.
    // With it, a challenge names the service's callback, and a wallet sends
    // its answer there. Without it, a user carries the answer back by hand.
    publicURL?: string;
    // The web wallet the site sends its users to, which every page it serves
    // names. Without it the pages name no wallet.
    walletURL?: string;
    // The authors whose posts the landing page shows, which every page it
    // serves names. Without them it shows none.
    featured?: string[];
    // The site's default labellers, which every page it serves names.
    labellers?: string[];
    // The site's default feed, a published feed's DID, which every page it
    // serves names.
    feed?: string;
    version: { version: string; commit: string };
    // The registries the service's node supports, as a list or as a way to ask
    // the node. The permitted ones among them are where the service can
    // publish: a grant request lists them, and a grant on another is not one the
    // service can use. With none, the service can ask for no grant.
    //
    // A node drops a registry while that registry's queue is full and takes it
    // back afterwards, so the service asks each time it needs to know and
    // counts a registry it has seen as one it can publish on.
    registries: string[] | (() => Promise<string[]>);
    // The registry the site's admin prefers for each kind of object. Without
    // it nothing is preferred.
    preferences?: PreferenceStore;
    // Where the body of an article is stored. The client that publishes an
    // object pins the content the object references, so the service stores a
    // body itself and takes no reference to bytes it has not stored. Without a
    // store it publishes no body.
    content?: ContentStore;
    // Where a paper's PDF and source are stored: the node's IPFS, which pins
    // them. Without it the service stores no file, and publishes no paper
    // that has one.
    files?: FileStore;
    // How many files the service holds for papers yet to be published.
    filesHeld?: number;
    // Where an author's avatar is read from. Without it the service serves no
    // avatar, and the pages show every author without one.
    images?: ImageStore;
    // Who is asked whose an address is. Without it the service confirms no
    // address, and names no author by one.
    addresses?: AddressBook;
    // Who is asked whether the site a client's DID states is that client.
    // Without it the service confirms no site but its own.
    sites?: SiteBook;
    // How many images one user may have the service store in an hour, and the
    // registry their assets are made on. An image is an Archon asset and not a
    // Memeplex object, so it is on no grant's registry: it is made where it
    // costs nothing and can be embedded at once.
    imagesPerHour?: number;
    imageRegistry?: string;
    // How many objects one user may have the service create, change or
    // withdraw in an hour: OBJECTS_PER_HOUR when not given.
    objectsPerHour?: number;
    // Milliseconds a user's grants, as read from the node, are reused:
    // GRANTS_KEPT when not given.
    grantsKept?: number;
    // A directory of static files to serve beside the API: the built pages.
    // Without it the service is its API alone.
    pagesDir?: string;
    // What the page at the address of a publication or an author says of it,
    // for whatever shows a link to it. Without it such a page says nothing.
    previews?: Previews;
    // Whether a DID is on one of the site's block lists. The service does not
    // publish for a listed author, and does not serve a listed identity's
    // name or avatar or a listed image. Without it nothing is blocked.
    blocked?: (did: string) => boolean;
    // Where users' feeds and settings are kept, and the indexer that is read
    // through a feed. Without it the service keeps no feeds.
    feeds?: FeedOptions;
    // Where the grants a user has made to other clients are found: the
    // indexer, since a grant's data does not name its user and the node's
    // search reads only data. Without it, a user can move what the service
    // holds for them to their own key or to this site's grant, and to no
    // other site.
    grants?: { grantsBy(user: string): Promise<FoundGrant[]> };
    // Where the head of a publication is found: the indexer, which gives the
    // object a change to the publication is made to. Without it, or when it
    // does not answer, the head is found from the node (`MemeplexClient.head`).
    indexer?: { publication(did: string): Promise<IndexedPublication | undefined> };
    // Where a reader's zap gets its invoice. Without it the site offers no
    // zaps, and reports no identity as one that can receive them.
    lightning?: InvoiceSource;
    // How many zap invoices the service asks for in a minute, in all and from
    // one source. Each makes the author's node create an invoice, and anyone
    // can ask.
    zapsPerMinute?: number;
    // The site's admins and what their page reads and changes. Without it the
    // site has no admins.
    admin?: AdminOptions;
    // Where the requests answered with a server error are kept for the admin
    // page. The app makes one; the router alone keeps none.
    failures?: FailureLog;
    // Milliseconds a challenge may wait for its answer.
    challengeLifetime?: number;
    // Milliseconds a session lasts unused, and at most however much it is used.
    sessionLifetime?: number;
    sessionMaxLifetime?: number;
    // Where sessions are kept. The service keeps them in its data directory, so
    // that a restart signs nobody out; without it they are kept in memory.
    sessionStore?: SessionStore;
    // Milliseconds after a session's end is moved on before that is saved,
    // with whatever else moved meanwhile. Starting and ending a session are
    // saved at once.
    sessionSaveDelay?: number;
    // How many challenges the service issues in a minute. Each is an asset the
    // node stores and gossips, and anyone can ask for one.
    challengesPerMinute?: number;
    // Where the pages' reads of the indexer and the node are passed on to:
    // the indexer's base URL and the service's Gatekeeper (a node's
    // Gatekeeper or a remote Drawbridge). Without one, its mount answers 501.
    reads?: { indexerURL?: string; gatekeeperURL?: string };
    now?: () => number;
}

const COOKIE = 'memepool_session';
// Set with a challenge, on the browser that asked for it.
const ASKED = 'memepool_challenge';
// How many challenges and sessions are kept at once. Anyone can ask for a
// challenge, so the oldest are dropped past this.
const MAX_HELD = 10_000;
// How long a session is shown one grant request, which is valid for an hour.
const REQUEST_REUSE = 50 * 60_000;
// The largest body the service stores, in bytes of UTF-8.
export const BODY_LIMIT = 200_000;
// The largest avatar the service serves, in bytes, and how long a browser may
// keep one before asking again, in seconds. A wallet sets a picture as it was
// chosen, and a photo from a phone is several megabytes: the limit is the one
// an image embedded in text has, which is what Drawbridge and the node pass.
export const AVATAR_LIMIT = 10_000_000;
const AVATAR_KEPT = 300;
// The kinds of image served as an avatar. SVG is not one: it is a document that
// can hold a script, and this is served from the pages' own origin.
const AVATAR_TYPES = new Set(['image/avif', 'image/gif', 'image/jpeg', 'image/png', 'image/webp']);
// An image embedded in text, as Text formatting bounds one: its kinds, its
// bytes, and the pixels its asset says it has.
const IMAGE_TYPES = new Set(['image/gif', 'image/jpeg', 'image/png', 'image/webp']);

// The most sats one zap invoice is asked for, and the most bytes of UTF-8 a
// reader's note to it may have. The note is followed by the publication's
// address, and an invoice's description holds at most 639 bytes (BOLT 11).
export const ZAP_MAX = 1_000_000;
export const ZAP_NOTE_LIMIT = 280;
const DESCRIPTION_LIMIT = 639;

// Whether the Lightning service a DID document publishes is one a zap can be
// fetched from: https, or http on an onion host, as the mediator requires. The
// mediator uses the first Lightning entry, so that is the one checked.
export function receivesZaps(service: unknown): boolean {
    if (!Array.isArray(service)) {
        return false;
    }

    const entry = service.find(each => each && typeof each === 'object' && (each as { type?: unknown }).type === 'Lightning');
    const endpoint = (entry as { serviceEndpoint?: unknown } | undefined)?.serviceEndpoint;
    const address = typeof endpoint === 'string' ? endpoint : (endpoint as { uri?: unknown } | undefined)?.uri;

    try {
        const url = new URL(String(address));

        return url.hostname.endsWith('.onion') ? url.protocol === 'http:' : url.protocol === 'https:';
    }
    catch {
        return false;
    }
}

// Why an invoice is not the one asked for: for `sats` sats on mainnet, not
// expired at `now` (milliseconds), with `memo` as its description, written out
// or as its SHA-256. When it is, the answer is when it expires.
export function invoiceProblem(bolt11: string, sats: number, memo: string, now: number): { problem: string } | { expires: string } {
    let decoded: ReturnType<typeof decodeBolt11>;

    try {
        decoded = decodeBolt11(bolt11);
    }
    catch {
        return { problem: 'cannot be read' };
    }

    const section = (name: string) => decoded.sections.find(each => each.name === name) as { value?: unknown } | undefined;
    const network = section('coin_network')?.value as { bech32?: string } | undefined;

    if (network?.bech32 !== 'bc') {
        return { problem: 'is not for Bitcoin mainnet' };
    }
    if (section('amount')?.value !== String(sats * 1000)) {
        return { problem: `is not for ${sats} sats` };
    }

    const description = section('description')?.value;
    const hash = section('description_hash')?.value;

    if (description !== memo && hash !== createHash('sha256').update(memo, 'utf8').digest('hex')) {
        return { problem: 'does not carry the memo it was asked for' };
    }

    // The expiry tag is seconds after the timestamp; without one, BOLT11 says an hour.
    const created = section('timestamp')?.value;
    const lifetime = section('expiry')?.value ?? 3600;
    const expires = typeof created === 'number' && typeof lifetime === 'number' ? (created + lifetime) * 1000 : NaN;

    if (Number.isNaN(expires) || expires <= now) {
        return { problem: 'has expired' };
    }

    return { expires: new Date(expires).toISOString() };
}
export const IMAGE_LIMIT = 10_000_000;
// The largest file of a paper the service stores, in bytes: its PDF, or its source.
export const FILE_LIMIT = 10_000_000;
// The most file assets one batch lookup (`GET /file-assets`) asks about: the
// embeds a page shows at once. Each is a DID and a version, so a GET of this
// many stays well within the length a URL may have.
export const FILE_ASSETS_LIMIT = 50;
// A query parameter given once or several times, as a list of strings, or
// undefined where it is anything else.
const listOf = (value: unknown): string[] | undefined => {
    const list = value === undefined ? [] : Array.isArray(value) ? value : [value];

    return list.every(item => typeof item === 'string') ? list as string[] : undefined;
};
// How long a file that has been stored may wait to be published in a paper.
const FILE_KEPT = 60 * 60_000;
const IMAGE_PIXELS = 40_000_000;
// The longest name the service passes on, in characters, and the longest
// address it asks a domain about.
const NAME_LIMIT = 64;
const ADDRESS_LIMIT = 254;
// How long what the service found out about an identity is kept, and how long
// an address's domain is given to answer, in milliseconds.
const IDENTITY_KEPT = 10 * 60_000;
const ADDRESS_TIMEOUT = 5_000;
// An address the service asks about and shows: a name at a host name, in the
// letters, digits and marks both are written in. One with anything else in it
// is not asked about, since what is confirmed has to be what is read: a
// character that changes the direction of text makes an address at one domain
// read as an address at another.
const ADDRESS = /^[a-z0-9._+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
// The largest request that publishes or changes an object. A body arrives as a
// JSON string, in which one byte can be written as six (`\u000a`), beside the
// object's other fields.
const OBJECT_REQUEST_LIMIT = BODY_LIMIT * 6 + 256 * 1024;
// The largest request that publishes or changes a collection.
const COLLECTION_REQUEST_LIMIT = COLLECTION_LIMIT * 2 + 256 * 1024;
// What stands for the reference to a body while the object is checked, before
// the body is stored.
const UNSTORED = 'bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
// The kinds that have a body, and the members of an object that refer to
// content by its CID.
const BODY_KINDS = ['post', 'paper'];
const REFERENCES = ['content', 'pdf', 'source'];
// The fields of an object that a continuation takes from the version it
// continues whatever an edit says: who and what it is, and what it continues.
const CARRIED = ['v', 'author', 'grant', 'kind', 'target', 'continues', 'continuesVersion'];
// How many answers sent to the callback are verified at once.
const MAX_VERIFYING = 8;
// How many objects one request moves. Each is an update the node signs and
// queues, so the pages move everything in steps of this many.
export const MOVE_LIMIT = 20;
// How long a user's grants, as read from the node, are reused, in
// milliseconds. Finding them reads every grant that names the service, so a
// signed-in request reads them at most once in this time for each user. A
// grant is made in the wallet and must be anchored before it is in force,
// which takes far longer.
export const GRANTS_KEPT = 10_000;
// How many objects one user may have the service create, change or withdraw
// in an hour, unless `objectsPerHour` says otherwise. Each is an operation
// the node anchors on a chain. Moves are not counted: they hand over what the
// service already holds for the user.
export const OBJECTS_PER_HOUR = 600;

// A map whose entries end at a time, and that holds no more than a limit.
class Expiring<V> {
    private readonly held = new Map<string, { value: V; ends: number }>();

    constructor(private readonly lifetime: number, private readonly now: () => number, private readonly most = MAX_HELD) { }

    set(key: string, value: V): void {
        if (this.held.size >= this.most) {
            for (const [each, { ends }] of this.held) {
                if (ends <= this.now()) this.held.delete(each);
            }
        }
        if (this.held.size >= this.most) {
            this.held.delete(this.held.keys().next().value as string);
        }
        this.held.set(key, { value, ends: this.now() + this.lifetime });
    }

    get(key: string): V | undefined {
        const entry = this.held.get(key);

        if (entry && entry.ends <= this.now()) {
            this.held.delete(key);
            return undefined;
        }

        return entry?.value;
    }

    // Whether there is room for one more without putting out one that has not
    // ended. Asked by what may not lose an entry it has answered for.
    //
    // `coming` is how many are on their way in and not yet set.
    room(coming = 0): boolean {
        if (this.held.size + coming >= this.most) {
            for (const [each, { ends }] of this.held) {
                if (ends <= this.now()) this.held.delete(each);
            }
        }

        return this.held.size + coming < this.most;
    }

    // Removes every entry whose value passes `test`, and gives their keys.
    drop(test: (value: V) => boolean): string[] {
        const dropped = [...this.held].filter(([, { value }]) => test(value)).map(([key]) => key);

        dropped.forEach(key => this.held.delete(key));

        return dropped;
    }

    // The entries that have not ended.
    entries(): [string, V][] {
        return [...this.held].filter(([, { ends }]) => ends > this.now()).map(([key, { value }]) => [key, value]);
    }

    // Removes an entry, and says whether it was there and had not ended.
    take(key: string): boolean {
        const live = this.get(key) !== undefined;

        this.held.delete(key);

        return live;
    }
}

// The actions a grant's scope may list, in the protocol's order. A scope that
// lists none allows all of them.
const GRANT_ACTIONS = ['memeplex:post', 'memeplex:reply', 'memeplex:rate', 'memeplex:tag', 'memeplex:feed', 'memeplex:collection'];

// How a grant ended, where it has: `ended` by an anchored version that is no
// scope update, at the time of that version's block, or `expired` at the
// expiry of its scope in force, where that is not after `now`. A grant that did
// both ended by whichever came first. A grant deleted in the wallet is not
// among those found, since the node's search holds only a DID's current data.
function endOf({ did, grant }: FoundGrant, now: number): { did: string; registry: string; how: 'expired' | 'ended'; at: string } | undefined {
    if (grant.status !== 'valid') {
        return undefined;
    }

    const { expiresAt } = grant.versions[grant.versions.length - 1];
    const expired = expiresAt !== undefined && Date.parse(expiresAt) <= now ? expiresAt : undefined;
    const ended = grant.ended?.time;

    if (ended !== undefined && (expired === undefined || Date.parse(ended) < Date.parse(expired))) {
        return { did, registry: grant.registry, how: 'ended', at: ended };
    }

    return expired === undefined ? undefined : { did, registry: grant.registry, how: 'expired', at: expired };
}

// The actions an earlier anchored scope of a grant allowed and its scope in
// force does not.
function narrowedOf(grant: FoundGrant['grant']): string[] {
    if (grant.status !== 'valid') {
        return [];
    }

    const allowed = (actions?: string[]) => actions ?? GRANT_ACTIONS;
    const inForce = allowed(grant.versions[grant.versions.length - 1].actions);
    const before = new Set(grant.versions.slice(0, -1).flatMap(version => allowed(version.actions)));

    return GRANT_ACTIONS.filter(action => before.has(action) && !inForce.includes(action));
}

function cookieOf(req: Request, wanted = COOKIE): string | undefined {
    for (const part of (req.headers.cookie ?? '').split(';')) {
        const [name, ...value] = part.trim().split('=');

        if (name === wanted) {
            return value.join('=');
        }
    }

    return undefined;
}

type Signed = Request & { user: string };

// An object the service holds for a user: its kind as its latest version
// states it, the registry it was created on, and the grant it is held under.
// `stuck` says why a handover of it could never be attributed, where one
// could not.
interface HeldObject {
    did: string;
    kind: unknown;
    registry: string;
    grant: string;
    stuck?: 'unpublished' | 'unattributed';
}

// Where a user can move what the service holds for them: `own`, their own
// key, or a grant of theirs in force, to another client (`client`, with the
// site it states, `site`) or to this service (`here`). A grant takes only the
// objects on its registry.
interface Destination {
    to: string;
    client?: string;
    site?: string;
    registry?: string;
    here?: true;
}

// Why an object did not move: it is on another registry than the destination
// grant (`registry`); it is a published feed (`feed`); it is held under that
// grant already (`there`); the service does not hold it for the user
// (`not-held`); it will never be published (`unpublished`); its latest
// version is not attributed and never will be, so neither would a handover
// written on top of it (`unattributed`); the handover was refused as one the
// rules do not allow (`refused`); or the node could not be read or did not
// take the update (`failed`).
type MoveRefusal = 'registry' | 'feed' | 'there' | 'not-held' | 'unpublished' | 'unattributed' | 'refused' | 'failed';

type MoveResult = { did: string; moved: true } | { did: string; moved: false; reason: MoveRefusal };

// A signed-in session: who, its ID as the admin page names it (the cookie's
// token is never shown), and when it began and was last used.
// What the service says of an identity: the name it gives itself, its address
// where the address's domain confirms it, and whether a reader can zap it.
interface Identity {
    name?: string;
    address?: string;
    lightning?: true;
}

// How long a session lasts unused, and at most, unless the options say otherwise.
export const SESSION_LIFETIME = 7 * 24 * 60 * 60_000;
export const SESSION_MAX_LIFETIME = 30 * 24 * 60 * 60_000;
const SESSION_SAVE_DELAY = 10_000;

export function createMemepoolRouter(options: MemepoolOptions): express.Router {
    const { client, keymaster, name, version, content, images, addresses } = options;
    const blocked = options.blocked ?? (() => false);
    const seen = new Set<string>();
    const registriesNow = async (): Promise<string[]> => {
        try {
            const supported = typeof options.registries === 'function' ? await options.registries() : options.registries;

            supported.forEach(registry => seen.add(registry));
        }
        catch {
            // The node did not say. What it has said before stands.
        }

        return PERMITTED_REGISTRIES.filter(registry => seen.has(registry));
    };
    // Whether a grant is on a registry the service's node supports. One that
    // is not is in force and of no use here.
    const reachable = (registries: string[]) => (grant: { registry: string }) => registries.includes(grant.registry);
    const preferences = options.preferences ?? new MemoryPreferences();
    const callback = options.publicURL ? `${options.publicURL.replace(/\/+$/, '')}/api/v1/callback` : undefined;
    const now = options.now ?? Date.now;
    // Each user's grants as last read from the node, shared by the requests
    // made while the read is under way. A read that fails is not kept.
    const grantsHeld = new Expiring<Promise<FoundGrant[]>>(options.grantsKept ?? GRANTS_KEPT, now);
    const grantsOf = (user: string): Promise<FoundGrant[]> => {
        const held = grantsHeld.get(user);

        if (held) {
            return held;
        }

        const found = client.grantsFrom(user);

        grantsHeld.set(user, found);
        found.catch(() => {
            if (grantsHeld.get(user) === found) {
                grantsHeld.take(user);
            }
        });

        return found;
    };
    // A challenge's browser mark, and the challenge a mark was set with.
    const challenges = new Expiring<string>(options.challengeLifetime ?? 10 * 60_000, now);
    const marks = new Expiring<string>(options.challengeLifetime ?? 10 * 60_000, now);
    // The identities that answered a challenge through the callback. A
    // challenge is an asset anyone on the network can see, so anyone can
    // answer one: more than one answer is no answer.
    const answered = new Expiring<Set<string>>(options.challengeLifetime ?? 10 * 60_000, now);
    let verifying = 0;
    const perMinute = options.challengesPerMinute ?? 60;
    let issued: number[] = [];
    const sessionMaxLifetime = options.sessionMaxLifetime ?? SESSION_MAX_LIFETIME;
    const sessions = new Sessions(
        options.sessionStore ?? new MemorySessionStore(),
        options.sessionLifetime ?? SESSION_LIFETIME,
        sessionMaxLifetime,
        now,
        options.sessionSaveDelay ?? SESSION_SAVE_DELAY,
        MAX_HELD,
        error => console.error('Memepool: the sessions could not be saved', error),
    );
    // The key of the session a request's cookie names, whether or not it is
    // still a session.
    const keyOf = (req: Request): string | undefined => {
        const token = cookieOf(req);

        return token ? sessionKey(token) : undefined;
    };
    const router = express.Router();

    // An object may carry an article's body, and a feed's lists have no limit
    // of their own. Nothing else the service is sent is large. A feed's body is
    // read by its own routes, once the user is signed in.
    const small = express.json({ limit: '256kb' });
    const large = express.json({ limit: OBJECT_REQUEST_LIMIT });
    // A collection's entries are its document, which may be COLLECTION_LIMIT
    // bytes, and a title in it can be written with escapes.
    const collection = express.json({ limit: COLLECTION_REQUEST_LIMIT });
    const under = (req: Request, path: string) => req.path === path || req.path.startsWith(`${path}/`);

    router.use((req, res, next) => {
        // The mount of the route that answers, for the label of a failure.
        res.locals.base = req.baseUrl;
        if (under(req, '/feeds')) {
            next();
            return;
        }
        (under(req, '/objects') ? large : under(req, '/collections') ? collection : small)(req, res, next);
    });

    router.get('/ready', (_req, res) => {
        res.json(true);
    });

    router.get('/version', (_req, res) => {
        res.json(version);
    });

    router.get('/config', async (_req, res) => {
        res.json({ name, did: await client.did() });
    });

    // A challenge for a wallet to answer, and the link that hands it to one.
    //
    // The challenge is bound to the browser that asked: a wallet publishes its
    // answer as an asset anyone can see the DID of, and without this whoever
    // submitted that DID first would be signed in.
    router.get('/challenge', async (req, res) => {
        issued = issued.filter(at => at > now() - 60_000);

        if (issued.length >= perMinute) {
            res.status(429).json({ error: 'too many challenges; try again in a minute' });
            return;
        }
        issued.push(now());

        const challenge = await keymaster.createChallenge(callback ? { callback } : undefined);

        // A challenge's DID comes from its contents and the moment it was
        // made, so two made in one moment are one challenge. It stays bound to
        // the browser it was first given to.
        if (challenges.get(challenge) !== undefined) {
            res.status(503).json({ error: 'try again' });
            return;
        }

        const asked = randomBytes(32).toString('base64url');

        challenges.set(challenge, asked);
        marks.set(asked, challenge);
        res.cookie(ASKED, asked, { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/' });
        res.json({ challenge, link: `archon://auth?challenge=${encodeURIComponent(challenge)}` });
    });

    // The answer to a challenge this service issued, which it takes once.
    // Who answered a challenge of this service's with a response, or nothing
    // when the response is not such an answer.
    const answerOf = async (response: string): Promise<{ challenge: string; responder: string } | undefined> => {
        let verified: Awaited<ReturnType<LoginKeymaster['verifyResponse']>>;

        try {
            verified = await keymaster.verifyResponse(response, { retries: 10 });
        }
        catch (error) {
            // What Keymaster says of an answer it cannot read, as distinct from
            // a failure to reach the node.
            if (typeof (error as { type?: unknown }).type !== 'string') {
                throw error;
            }
            return undefined;
        }

        if (!verified.match || !verified.responder || challenges.get(verified.challenge) === undefined) {
            return undefined;
        }

        // Who answered is whoever created the response, with what it holds.
        // An asset's owner can hand it to anyone, with no consent of theirs,
        // and can replace its contents first, so only a response still at its
        // first version shows who wrote it. Versions only increase: one that
        // is at its first here was at its first when it was verified.
        const held = await keymaster.resolveDID(response);

        if (Number(held.didDocumentMetadata?.versionSequence) !== 1 || held.didDocument?.controller !== verified.responder) {
            return undefined;
        }

        return { challenge: verified.challenge, responder: verified.responder };
    };

    // A DID and nothing else: a name would be looked up each time it is read,
    // and need not lead to the same asset twice.
    const responseIn = (req: Request): string | undefined => {
        const { response } = req.body ?? {};

        return typeof response === 'string' && response.startsWith('did:') ? response : undefined;
    };

    // Where a wallet sends its answer, when the challenge names this as its
    // callback. The answer is kept for the browser that asked for the
    // challenge, which collects it at /login: nobody is signed in here, since
    // the wallet is not that browser.
    //
    // A wallet in a browser sends from another origin, so this one route
    // answers a preflight and allows any origin. It allows no credentials, and
    // none of the routes that read a session allow another origin at all.
    const fromAnyOrigin = (res: Response) => res.set('Access-Control-Allow-Origin', '*');

    router.options('/callback', (_req, res) => {
        fromAnyOrigin(res)
            .set('Access-Control-Allow-Methods', 'POST')
            .set('Access-Control-Allow-Headers', 'Content-Type')
            .status(204)
            .end();
    });

    router.post('/callback', async (req, res) => {
        fromAnyOrigin(res);

        const response = responseIn(req);

        if (!response) {
            res.status(400).json({ error: 'expected the DID of a response' });
            return;
        }
        // Anyone can call this, and verifying an answer waits for it to arrive.
        if (verifying >= MAX_VERIFYING) {
            res.status(429).json({ error: 'try again shortly' });
            return;
        }

        verifying += 1;
        try {
            const answer = await answerOf(response);

            if (!answer) {
                res.status(401).json({ error: 'the response does not answer a challenge from this service' });
                return;
            }

            const responders = answered.get(answer.challenge) ?? new Set<string>();

            // Two are enough to know the challenge has no one answer.
            if (responders.size < 2) {
                responders.add(answer.responder);
            }
            answered.set(answer.challenge, responders);
            res.json(true);
        }
        finally {
            verifying -= 1;
        }
    });

    // Signs in the browser that asked for a challenge, once the challenge is
    // answered.
    //
    // With `{ response }`, the answer is in the request: the user carried it
    // from the wallet to this browser.
    //
    // With nothing, the browser is asking whether a wallet has sent an answer
    // to the callback. It is told who answered, and is not signed in: anyone
    // who sees the challenge can answer it, so the user confirms the identity
    // is theirs, with `{ confirm }`, before there is a session.
    router.post('/login', async (req, res) => {
        const refused = () => res.status(401).json({ error: 'the response does not answer a challenge this browser asked for' });
        const asked = cookieOf(req, ASKED);
        const challenge = asked ? marks.get(asked) : undefined;

        // Checked before the node is asked anything: verifying an answer waits
        // for it to arrive, and a caller with no challenge of its own has none.
        if (!asked || !challenge || challenges.get(challenge) !== asked) {
            refused();
            return;
        }

        const body = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {};
        let responder: string | undefined;

        if ('response' in body) {
            const response = responseIn(req);

            if (!response) {
                res.status(400).json({ error: 'expected the DID of a response' });
                return;
            }

            const answer = await answerOf(response);

            responder = answer?.challenge === challenge ? answer.responder : undefined;
            if (!responder) {
                refused();
                return;
            }
        }
        else {
            const responders = [...answered.get(challenge) ?? []];

            if (responders.length === 0) {
                res.status(202).json({ waiting: true });
                return;
            }
            if (responders.length > 1) {
                challenges.take(challenge);
                marks.take(asked);
                answered.take(challenge);
                res.status(409).json({ error: 'more than one identity answered this challenge; ask for another' });
                return;
            }
            if (body.confirm !== responders[0]) {
                res.json({ answered: responders[0] });
                return;
            }
            responder = responders[0];
        }

        // Taken once: of two requests that reach here together, or one that
        // reaches here after the challenge has lapsed, only one that still
        // finds the challenge bound to this browser is signed in.
        if (challenges.get(challenge) !== asked || !challenges.take(challenge)) {
            refused();
            return;
        }
        marks.take(asked);
        answered.take(challenge);
        res.clearCookie(ASKED, { path: '/' });

        const token = await sessions.start(responder);

        // The cookie lasts as long as the session can; the service ends a
        // session that is not used before then.
        res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/', maxAge: sessionMaxLifetime });
        res.json({ did: responder });
    });

    router.post('/logout', async (req, res) => {
        const key = keyOf(req);

        if (key) {
            await sessions.end(key);
            asked.take(key);
        }
        res.clearCookie(COOKIE, { path: '/' });
        res.json(true);
    });

    // Ends every session of a user, in every browser, and clears this browser's cookie.
    const signOutEverywhere = async (user: string, res: Response) => {
        for (const key of await sessions.endAll(user)) {
            asked.take(key);
        }
        res.clearCookie(COOKIE, { path: '/' });
    };

    // What a publication is shown with is read by anyone, as the publication
    // itself is from the indexer: who its author says they are, their avatar, the site that published it,
    // and the images and files its text embeds. So are a published feed and the reads
    // through one, which answer a visitor only for a published feed, and
    // finding publications and authors through one.
    // Everything else is for a user who has signed in.
    const open = (req: Request): boolean => (req.method === 'GET' || req.method === 'HEAD')
        && (/^\/(identities|sites|avatars|images|file-assets|published|publications|threads|boosts|tags|relations)\/[^/]+$/.test(req.path)
            || /^\/(timeline|activity|pinned|responses|revisions|file-assets)$/.test(req.path)
            || /^\/(search|tagged|recent|authors)$/.test(req.path));

    // The DID signed in with a request's session cookie, which marks the
    // session as used and moves its end on.
    const userOf = (req: Request): string | undefined => {
        const token = cookieOf(req);

        return token ? sessions.use(token) : undefined;
    };

    // The admin routes are refused to anyone who is not an admin, and on a
    // site with no admins, to everyone.
    const adminRoutes = options.admin && adminRouter({
        ...options.admin,
        userOf,
        sessions: req => {
            const token = keyOf(req);

            return sessions.entries()
                .sort(([, one], [, other]) => other.used - one.used)
                .map(([key, session]) => ({
                    id: session.id,
                    did: session.user,
                    started: new Date(session.started).toISOString(),
                    used: new Date(session.used).toISOString(),
                    current: key === token,
                }));
        },
        endSession: async (req, res, id) => {
            const found = sessions.entries().find(([, session]) => session.id === id);

            if (!found) {
                return { ended: false, self: false };
            }

            const [key] = found;
            const self = key === keyOf(req);

            await sessions.end(key);
            asked.take(key);
            if (self) {
                res.clearCookie(COOKIE, { path: '/' });
            }

            return { ended: true, self };
        },
        uploads: () => {
            const since = now() - 60 * 60_000;
            const recent = uploaded.filter(each => each.at > since);
            // Attempts count against the limit whether or not they were stored.
            const attempts = [...stored.values()].map(times => times.filter(at => at > since).length);

            return {
                stored: recent.length,
                users: new Set(recent.map(each => each.user)).size,
                atLimit: attempts.filter(count => count >= hourly).length,
                perUser: hourly,
            };
        },
        did: () => client.did(),
        registries: registriesNow,
        preferences,
        version,
        failures: options.failures ?? new FailureLog(),
        settings: {
            feed: options.feed, featured: options.featured, labellers: options.labellers, publicURL: options.publicURL, walletURL: options.walletURL,
        },
        isDid,
    });

    router.use('/admin', adminRoutes || ((_req: Request, res: Response) => { res.status(403).json({ error: 'for the site\'s admins only' }); }));

    // An invoice a reader pays from their own Lightning wallet to zap an
    // author. The service holds no funds: the node's Lightning mediator
    // fetches the invoice from the Lightning service the author publishes, and
    // the service checks that it is the invoice asked for. It keeps no record.
    //
    // Paying needs no identity, so a visitor can ask too. Each request makes
    // the author's node create an invoice, so they are limited for the
    // whole site.
    //
    // A zap for a publication carries a link to it, which the service writes
    // after the reader's note, for a publication by the author being zapped.
    let zapsAsked: number[] = [];
    const zapsPerMinute = options.zapsPerMinute ?? 60;

    router.post('/zaps', async (req: Request, res: Response) => {
        const lightning = options.lightning;
        const refuse = (status: number, error: string) => { res.status(status).json({ error }); };

        if (!lightning) {
            refuse(404, 'this site offers no zaps');
            return;
        }

        const { did, amount, memo = '', publication } = (req.body ?? {}) as Record<string, unknown>;

        if (typeof did !== 'string' || !isDid(did) || blocked(did)) {
            refuse(400, 'did must be the DID of an author');
            return;
        }
        if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 1 || amount > ZAP_MAX) {
            refuse(400, `amount must be a whole number of sats from 1 to ${ZAP_MAX}`);
            return;
        }
        if (typeof memo !== 'string' || Buffer.byteLength(memo, 'utf8') > ZAP_NOTE_LIMIT) {
            refuse(400, `memo must be text of at most ${ZAP_NOTE_LIMIT} bytes`);
            return;
        }
        if (publication !== undefined && (typeof publication !== 'string' || !isDid(publication) || blocked(publication))) {
            refuse(400, 'publication must be the DID of a publication');
            return;
        }
        if (did === userOf(req)) {
            refuse(400, 'you cannot zap yourself');
            return;
        }

        // One limit for the whole site: behind Drawbridge every request
        // comes from the same address, so there is no reader to count.
        zapsAsked = zapsAsked.filter(at => at > now() - 60_000);
        if (zapsAsked.length >= zapsPerMinute) {
            refuse(429, 'too many zaps; try again in a minute');
            return;
        }
        zapsAsked.push(now());

        const doc = await keymaster.resolveDID(did).catch(() => undefined);

        if (!doc || doc.didDocumentMetadata?.deactivated || doc.didDocumentRegistration?.type !== 'agent') {
            refuse(400, 'did must be the DID of an author');
            return;
        }
        if (!receivesZaps(doc.didDocument?.service)) {
            refuse(400, 'that author cannot receive zaps');
            return;
        }

        let link = '';

        if (publication !== undefined) {
            if (!options.indexer) {
                refuse(503, 'this site cannot read publications to link them');
                return;
            }

            let found: IndexedPublication | undefined;

            try {
                found = await options.indexer.publication(publication);
            }
            catch {
                refuse(503, 'the indexer did not answer; try again');
                return;
            }
            if (!found || found.state !== 'published' || found.memeplex?.author !== did) {
                refuse(400, 'publication must be a published publication of that author');
                return;
            }

            const first = found.did ?? publication;

            link = options.publicURL ? `${options.publicURL.replace(/\/+$/, '')}/p/${first}` : first;
        }

        const description = [memo.trim(), link].filter(Boolean).join(' ');

        if (Buffer.byteLength(description, 'utf8') > DESCRIPTION_LIMIT) {
            refuse(400, 'memo is too long to go with the link');
            return;
        }

        let bolt11: string;

        try {
            bolt11 = await lightning.invoice(did, amount, description);
        }
        catch (error) {
            refuse(502, `no invoice: ${error instanceof Error ? error.message : String(error)}`);
            return;
        }

        const checked = invoiceProblem(bolt11, amount, description, now());

        if ('problem' in checked) {
            refuse(502, `the author's node gave an invoice that ${checked.problem}`);
            return;
        }

        res.json({ bolt11, amount, memo: description, expires: checked.expires });
    });

    router.use((req: Request, res: Response, next: NextFunction) => {
        const user = userOf(req);

        if (!user && open(req)) {
            next();
            return;
        }
        if (!user) {
            res.status(401).json({ error: 'not signed in' });
            return;
        }
        (req as Signed).user = user;
        next();
    });

    // A listed author can read what they have published, and nothing they send
    // is published or stored, so the site pays to anchor nothing of theirs.
    // They can still remove what the site keeps about them, which anchors nothing.
    const removing = (req: Request) => req.method === 'DELETE' && req.path === '/settings';

    router.use((req: Request, res: Response, next: NextFunction) => {
        if (req.method !== 'GET' && !removing(req) && blocked((req as Signed).user)) {
            res.status(403).json({ error: 'this site does not publish for you' });
            return;
        }
        next();
    });

    // When each user last asked the service to create, change or withdraw an
    // object, within the hour. Attempts are counted whether or not they
    // succeed, as uploads are.
    const objectsPerHour = options.objectsPerHour ?? OBJECTS_PER_HOUR;
    const written = new Map<string, number[]>();
    // Express matches routes regardless of case, so the path is compared in lower case.
    const writesObject = (req: Request) => {
        const path = req.path.toLowerCase();

        return req.method !== 'GET' && req.method !== 'HEAD'
            && (path === '/objects' || path.startsWith('/objects/') || path === '/collections' || path.startsWith('/collections/')
                || /^\/feeds\/[^/]+\/publish\/?$/.test(path));
    };

    router.use((req: Request, res: Response, next: NextFunction) => {
        if (!writesObject(req)) {
            next();
            return;
        }

        const { user } = req as Signed;
        const since = now() - 60 * 60_000;
        const recent = (written.get(user) ?? []).filter(at => at > since);

        if (recent.length >= objectsPerHour) {
            res.status(429).json({ error: `you can publish, change or withdraw at most ${objectsPerHour} times in an hour; try again later` });
            return;
        }
        // Whoever has written nothing lately is forgotten, so the map does not
        // grow with every user there has been. When it still holds MAX_HELD
        // users who wrote within the hour, a new one waits rather than
        // displacing another, whose count would otherwise start again.
        if (!written.has(user) && written.size >= MAX_HELD) {
            for (const [each, times] of written) {
                if (times.every(at => at <= since)) written.delete(each);
            }
            if (written.size >= MAX_HELD) {
                res.status(429).json({ error: 'too many users are publishing right now; try again later' });
                return;
            }
        }
        written.set(user, [...recent, now()]);
        next();
    });

    // A grant request is an asset the service creates, so a session is shown
    // one and the same request until it nears the end of its hour or the
    // registries the service can publish on change.
    const asked = new Expiring<{ link: Promise<string>; registries: string }>(REQUEST_REUSE, now);
    const asking = (session: string, registries: string[]): Promise<string> => {
        const listed = registries.join(' ');
        const held = asked.get(session);

        if (held?.registries === listed) {
            return held.link;
        }

        // Kept while it is being made, so that two reads at once share one
        // request, and dropped if it could not be made.
        const link = client.requestGrant({ name, registries }).then(made => made.link);

        asked.set(session, { link, registries: listed });
        link.catch(() => {
            if (asked.get(session)?.link === link) {
                asked.take(session);
            }
        });

        return link;
    };

    // Who is signed in, and their grant or the link that asks for one. A user is
    // known by signing in, so their grants are found by who made them. With
    // more than one in force, new objects go under the earliest.
    const admin = (user: string) => (options.admin?.admins.includes(user) ? { admin: true } : {});

    router.get('/me', async (req, res) => {
        const { user } = req as Signed;
        const found = await grantsOf(user);
        const registries = await registriesNow();
        const [grant, ...others] = liveGrants(found, new Date(now())).filter(reachable(registries));
        // The registry the admin prefers for each kind, where the node supports it.
        const preferred = inEffect(preferences.get(), registries);
        // A grant waiting to be anchored is worth waiting for only when it is
        // on a registry the service can publish on.
        const waiting = found.flatMap(each => (each.grant.status === 'pending' && reachable(registries)(each.grant)
            ? [{ did: each.did, registry: each.grant.registry }]
            : []));

        if (grant) {
            const live = [grant, ...others];
            // The preferred registries the user has no grant on, in force or
            // waiting to be anchored, and a request for grants on them.
            const missing = [...new Set(Object.values(preferred))]
                .filter(registry => !live.some(each => each.registry === registry))
                .filter(registry => !waiting.some(each => each.registry === registry));
            const awaited = [...new Set(waiting.map(each => each.registry))]
                .filter(registry => Object.values(preferred).includes(registry));
            // What the reader's grants let the service publish between them:
            // listed only when every one of them is narrowed.
            const actions = live.every(each => each.actions) ? [...new Set(live.flatMap(each => each.actions ?? []))] : undefined;

            res.json({
                did: user,
                ...admin(user),
                grant: grant.did,
                registry: grant.registry,
                ...(others.length ? { others: others.map(each => each.did) } : {}),
                ...(actions ? { actions } : {}),
                // Each grant in force as it is, for the user to be shown: `actions` above is what they
                // allow between them, and each has a registry and an end of its own.
                held: live.map(each => {
                    const narrowed = narrowedOf(found.find(one => one.did === each.did)!.grant);

                    return {
                        did: each.did,
                        registry: each.registry,
                        ...(each.actions ? { actions: each.actions } : {}),
                        ...(each.expiresAt ? { expiresAt: each.expiresAt } : {}),
                        ...(narrowed.length ? { narrowed } : {}),
                    };
                }),
                ...(Object.keys(preferred).length ? { preferred } : {}),
                // The grant a new object of each kind goes under, as `grantFor` chooses it.
                kinds: Object.fromEntries(KINDS.flatMap(kind => {
                    const chosen = grantForKind(live, kind, preferred);

                    return chosen ? [[kind, chosen.did]] : [];
                })),
                ...(missing.length ? { missing: { registries: missing, link: await asking(keyOf(req) ?? user, missing) } } : {}),
                ...(awaited.length ? { awaiting: awaited } : {}),
            });
            return;
        }

        const pending = waiting.map(each => each.did);
        // Of the reader's grants that ended, the one that ended last.
        const ended = found
            .map(each => endOf(each, now()))
            .reduce<ReturnType<typeof endOf>>((last, each) => (each && (!last || Date.parse(each.at) > Date.parse(last.at)) ? each : last), undefined);
        const said = { did: user, ...admin(user), pending, ...(Object.keys(preferred).length ? { preferred } : {}), ...(ended ? { ended } : {}) };

        // A request names where the service can publish. On a node with no
        // registry a grant may be on, there is nothing to ask for.
        if (registries.length === 0) {
            res.json({ ...said, unavailable: 'this node supports no registry a grant may be made on' });
            return;
        }

        res.json({ ...said, link: await asking(keyOf(req) ?? user, registries) });
    });

    // The grant a user publishes under, or why there is none. A change to an
    // object (`of`) goes under the grant the object is held under now, which
    // is the only one it counts under. A new object goes under the earliest
    // grant on the registry the admin prefers for its kind whose scope allows
    // the kind, and otherwise the earliest grant whose scope allows it: under
    // another it would be created and never attributed. A continuation is a new object on the registry of
    // the object it continues, so it goes under the earliest such grant on
    // that registry (`registry`).
    const grantFor = async (user: string, kind: unknown, of?: string, registry?: string): Promise<UsableGrant | FeedRefusal> => {
        const supported = await registriesNow();
        const live = liveGrants(await grantsOf(user), new Date(now()))
            .filter(reachable(supported))
            .filter(each => registry === undefined || each.registry === registry);

        if (live.length === 0) {
            return new FeedRefusal(403, registry === undefined ? 'no grant to publish under' : `no grant to publish under on ${registry}`);
        }
        if (of) {
            const under = await client.grantOf(of);

            return live.find(each => each.did === under)
                ?? new FeedRefusal(400, 'the grant this object is held under is not one of yours in force');
        }

        // What is not a kind the rules know, or not a string at all, is
        // refused as not valid when the object is checked.
        const known = typeof kind === 'string' && actionFor(kind) !== undefined;

        if (!known) {
            return live[0];
        }

        return grantForKind(live, kind, inEffect(preferences.get(), supported))
            ?? new FeedRefusal(403, `your grant does not allow a ${kind}`);
    };

    // The status and message to answer a failure to publish with, or
    // undefined for a failure that is not the request's or the node's refusal.
    const refusalOf = (error: unknown): FeedRefusal | undefined => {
        if (error instanceof FeedRefusal) {
            return error;
        }
        if (error instanceof MemeplexClientError) {
            return new FeedRefusal(error.reason === 'invalid' ? 400 : 502, error.message);
        }
        // The node's own refusal of an operation, such as one too large.
        if (typeof (error as { type?: unknown }).type === 'string') {
            return new FeedRefusal(502, 'the node did not accept the operation');
        }

        return undefined;
    };

    // `of` names the object a request changes.
    // One user's changes to objects the service holds, one at a time: edits,
    // withdrawals, feed publishing and moves. Each reads the object and then
    // writes a whole new version of it, and Keymaster writes that on top of
    // whatever version is latest by then, so a change made in between would
    // be undone, or a handover overtaken by an edit under the grant it ends.
    const changing = new Map<string, Promise<unknown>>();
    const inTurn = <T>(user: string, work: () => Promise<T>): Promise<T> => {
        const done = (changing.get(user) ?? Promise.resolve()).then(work, work);
        const settled = done.catch(() => undefined);

        changing.set(user, settled);
        void settled.then(() => {
            if (changing.get(user) === settled) {
                changing.delete(user);
            }
        });

        return done;
    };

    // A creation changes no object that exists, so it waits for nothing.
    const publishing = (act: (req: Signed, grant: UsableGrant) => Promise<unknown>) =>
        async (req: Request, res: Response) => {
            try {
                const { user } = req as Signed;
                const grant = await grantFor(user, fields(req).kind);

                if (grant instanceof FeedRefusal) {
                    throw grant;
                }

                res.json(await act(req as Signed, grant));
            }
            catch (error) {
                const refusal = refusalOf(error);

                if (!refusal) {
                    throw error;
                }
                res.status(refusal.status).json({ error: refusal.message });
            }
        };

    const fields = (req: Request) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});

    // Whether two references are the same: the same members with the same
    // values, in whatever order they are written.
    const sameReference = (one: unknown, other: unknown): boolean => {
        const members = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value)
            ? Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))
            : undefined);
        const [first, second] = [members(one), members(other)];

        return first !== undefined && second !== undefined && JSON.stringify(first) === JSON.stringify(second);
    };

    const memeplexOf = (doc: Awaited<ReturnType<LoginKeymaster['resolveDID']>>): Record<string, any> | undefined => {
        const data = doc.didDocumentData;
        const memeplex = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>).memeplex : undefined;

        return memeplex && typeof memeplex === 'object' && !Array.isArray(memeplex) && !doc.didDocumentMetadata?.deactivated
            ? memeplex as Record<string, any>
            : undefined;
    };

    // An object the service holds now, as its latest version states it.
    // Nothing for a DID that is no such object. The service may have published
    // it, or been handed it by another client; `client.edit` refuses one that
    // is not held under the signed-in user's grant.
    const heldHere = async (did: string): Promise<Record<string, any> | undefined> => {
        const latest = (await client.versions(did)).at(-1);

        return latest && latest.didDocument?.controller === await client.did() ? memeplexOf(latest as never) : undefined;
    };

    // The files stored for papers yet to be published, each by who stored it,
    // what it is to be and its CID.
    const filed = new Expiring<{ cid: string; type: string; bytes: number }>(FILE_KEPT, now, options.filesHeld);
    // How many files are being stored, each of which will be one of them.
    let filing = 0;

    // What is published for a request: its fields, with a `body` stored and
    // replaced by the reference to it.
    //
    // The service pins the content of what it publishes, so it takes no
    // reference to bytes it did not store. An edit may keep a reference the
    // object already has: to content the service stored before, or content
    // that the client which handed the object over stored, which is already
    // the author's and which this service has not pinned.
    //
    // A body is stored only for an object that would be published: what is
    // stored is pinned, and nothing unpins it.
    //
    // `kept` is the object whose references may be kept, and `check` refuses
    // what would be refused, before a body is stored. `before` runs once the
    // request is checked and before a body is stored. Both are given the
    // object with a stand-in for the reference to a body that is still to be
    // stored, so that neither takes it for a reference kept from before.
    const stating = async (
        req: Request,
        held: Record<string, any> | undefined,
        check: (stated: ObjectFields) => Promise<unknown>,
        before: (stated: ObjectFields) => Promise<unknown> = async () => undefined,
    ): Promise<ObjectFields> => {
        const { body, ...stated } = fields(req) as ObjectFields & { body?: unknown };

        for (const reference of REFERENCES) {
            // A paper's PDF and source are stored apart from it, by the one
            // who publishes it, and are named by what the service gave for them.
            const cid = (stated[reference] as { cid?: unknown } | null | undefined)?.cid;
            const file = reference === 'content' || typeof cid !== 'string' ? undefined : filed.get(`${(req as Signed).user} ${reference} ${cid}`);

            if (reference in stated && !sameReference(stated[reference], held?.[reference]) && !sameReference(stated[reference], file)) {
                throw new MemeplexClientError('invalid', `the service publishes content it has stored, and has not stored what \`${reference}\` refers to: ${reference === 'content'
                    ? 'send the text of an article as `body`'
                    : 'send the file to /files, and give the reference it answers with within the hour'}`);
            }
        }
        if (body === undefined) {
            await before(stated);
            return stated;
        }
        if (!content) {
            throw new MemeplexClientError('invalid', 'this service stores no content, so it publishes no body');
        }
        if (typeof body !== 'string' || body.length === 0) {
            throw new MemeplexClientError('invalid', '`body` is the text of the article');
        }
        if (!BODY_KINDS.includes(stated.kind)) {
            throw new MemeplexClientError('invalid', `a ${String(stated.kind)} has no body`);
        }

        const bytes = Buffer.byteLength(body, 'utf8');

        if (bytes > BODY_LIMIT) {
            throw new MemeplexClientError('invalid', `a body may be ${BODY_LIMIT} bytes, and this is ${bytes}`);
        }

        const unstored = { ...stated, content: { cid: UNSTORED, type: 'text/markdown', bytes } };

        await check(unstored);
        await before(unstored);

        return { ...stated, content: { cid: await content.add(body), type: 'text/markdown', bytes } };
    };

    // A collection's document is built and stored by its own routes
    // (`/collections`), as a feed's is, so it is not published or edited here.
    const notHere = (kind: unknown) => {
        if (kind === 'collection') {
            throw new FeedRefusal(400, 'a collection is published and edited through /collections, which stores its document');
        }
    };

    router.post('/objects', publishing(async (req, grant) => {
        notHere(fields(req).kind);

        return { did: await client.publish(grant, await stating(req, undefined, stated => client.check(grant, stated))) };
    }));

    // The head of the publication `did` is part of, and the version of it the
    // publication shows, from the indexer: where a change to the publication is
    // made. `attributed` lists every attributed version of the head that is
    // not a deletion. Undefined when the indexer has no attributed publication
    // with that DID. Where there is no indexer, or it does not answer, the
    // client library reads the same from the node, and an object whose
    // creation is not attributed is no publication either.
    const headOf = async (did: string): Promise<{ did: string; version?: string; state?: string; attributed?: string[] } | undefined> => {
        // The attributed versions of the head that are not deletions. In a
        // chain each version names the object it is of.
        const attributedOf = (versions: { opid?: string; type: string; outcome?: string; did?: string }[], head: string) => versions
            .filter(each => each.outcome === 'attributed' && each.type !== 'delete' && (each.did === undefined || each.did === head))
            .flatMap(each => (each.opid ? [each.opid] : []));

        if (options.indexer) {
            try {
                const found = await options.indexer.publication(did);

                if (!found) {
                    return undefined;
                }

                // The version shown, or for a withdrawn publication what it last said.
                let at = found.current ?? found.versions.length - 1;

                while (at > 0 && found.versions[at]?.type === 'delete') {
                    at -= 1;
                }

                const head = found.head ?? found.did ?? did;

                return { did: head, version: found.versions[at]?.opid, state: found.state, attributed: attributedOf(found.versions, head) };
            }
            catch {
                // The indexer did not answer: the node is asked instead.
            }
        }

        // The verifier reads the publication from the node: its head, and the
        // head's last attributed version that is not a deletion, which is
        // what a continuation continues. A later version the head's holder
        // wrote that is not attributed is not continued.
        const read = await client.publication(did).catch(() => undefined);

        if (read?.current === undefined) {
            return undefined;
        }

        let at = read.current;

        while (at > 0 && (read.versions[at].outcome !== 'attributed' || read.versions[at].type === 'delete')) {
            at -= 1;
        }

        const head = read.head ?? read.did ?? did;

        return { did: head, version: read.versions[at].opid, state: read.state, attributed: attributedOf(read.versions, head) };
    };

    // Whether the service holds an object for a user under one of their
    // grants to it that is in force: what it can edit and withdraw as it is.
    const holdsFor = async (user: string, did: string, live: Set<string>): Promise<boolean> => {
        const versions = await client.versions(did).catch(() => []);
        const holder = holderOf(versions);

        return holder !== undefined && holder.author === user && holder.controller === await client.did()
            && holder.grant !== undefined && live.has(holder.grant) && !versions.at(-1)?.didDocumentMetadata?.deactivated;
    };

    // What a change to the publication `did` is made to: the object this
    // service holds for the user (`here`), or the head of a publication held
    // elsewhere, which is continued here (`version` is the version continued,
    // where the indexer says which).
    //
    // The indexer shows only what is anchored. A continuation the service made
    // of the head and that waits to be anchored is the head as far as this
    // user's changes go, so a second change is made to it and not to a second
    // continuation, which could not count. A continuation that another client
    // made and that waits is not known to be the successor until it is
    // anchored; if it is, the one the service makes does not count, and
    // `/objects/:did/state` says so.
    //
    // `head` is the head the indexer or the node knows, where the publication
    // has one; a change to any other object is reported to the user as a
    // continuation to wait on.
    const targetOf = async (user: string, did: string): Promise<{ did: string; here: boolean; version?: string; head?: string }> => {
        const head = await headOf(did);
        const live = new Set(liveGrants(await grantsOf(user), new Date(now())).map(each => each.did));

        if (!head) {
            // Nothing the indexer shows: an object of the user's that waits to
            // be anchored, which only its holder can change.
            if (await holdsFor(user, did, live)) {
                return { did, here: true };
            }
            throw new FeedRefusal(404, 'no publication with that DID');
        }
        if (head.state === 'withdrawn') {
            throw new FeedRefusal(400, 'this publication is withdrawn');
        }
        for (const each of await client.continuationsOf(head.did)) {
            if (await holdsFor(user, each, live) && await waitingOn(each, head)) {
                return { did: each, here: true, head: head.did };
            }
        }

        return await holdsFor(user, head.did, live)
            ? { did: head.did, here: true, head: head.did }
            : { did: head.did, here: false, version: head.version, head: head.did };
    };

    // Whether the object `did`, which says it continues the head, is a
    // continuation of it that can still count: its creation names the head
    // and one of its attributed versions that is not a deletion (the head may
    // have been edited since, at the site that holds it), keeps the head's
    // author, kind and target, and the verifier does not report it as one
    // that never will.
    // Any other is a different object, and a change to it would change
    // nothing of the publication.
    const waitingOn = async (did: string, head: { did: string; version?: string; attributed?: string[] }): Promise<boolean> => {
        const created = memeplexOf((await client.versions(did).catch(() => []))[0] as never);
        const shown = (await continuedOf(head.did, head.version).catch(() => undefined))?.memeplex;

        if (!created || !shown || created.continues !== head.did
            || (head.attributed !== undefined
                ? !head.attributed.includes(created.continuesVersion)
                : head.version !== undefined && created.continuesVersion !== head.version)
            || ['author', 'kind', 'target'].some(field => created[field] !== shown[field])) {
            return false;
        }

        const { state, continuation } = await client.publication(did).catch(() => ({ state: 'none', continuation: undefined }));

        return continuation === undefined && (state === 'pending' || state === 'published');
    };

    // The fields of the version of `did` a continuation continues: `version`,
    // or its latest version that is not a deletion.
    const continuedOf = async (did: string, version?: string): Promise<{ memeplex: Record<string, any>; registry?: string }> => {
        const versions = await client.versions(did).catch(() => []);
        const at = versions.filter(each => (version === undefined ? !each.didDocumentMetadata?.deactivated : each.didDocumentMetadata?.versionId === version)).at(-1);
        const memeplex = at && !at.didDocumentMetadata?.deactivated ? memeplexOf(at as never) : undefined;

        if (!memeplex) {
            throw new MemeplexClientError('invalid', `${did} is not a published object`);
        }

        return { memeplex, registry: versions[0]?.didDocumentRegistration?.registry };
    };

    // Stores on the node what a continuation refers to and the continued
    // version referred to before it: the content another client stored, which
    // the client that publishes an object pins. Each is read from the node by
    // its CID, with the node's download limit, and added again, which pins it
    // here; it must come back under the same CID. One that cannot be read
    // refuses the continuation before anything is created.
    const keep = async (continued: Record<string, any>, made: Record<string, unknown>): Promise<void> => {
        for (const reference of REFERENCES) {
            if (made[reference] === undefined || !sameReference(made[reference], continued[reference])) {
                continue;
            }

            const cid = (made[reference] as { cid?: unknown }).cid;
            let stored: string | undefined;

            if (typeof cid === 'string') {
                if (reference === 'content' && content?.text) {
                    const text = await content.text(cid).catch(() => null);

                    stored = text === null ? undefined : await content.add(text);
                }
                else if (reference !== 'content' && options.files?.data) {
                    const data = await options.files.data(cid).catch(() => null);

                    stored = data === null ? undefined : await options.files.add(data);
                }
            }
            if (stored !== cid) {
                throw new FeedRefusal(502, `what \`${reference}\` refers to could not be read from the node and stored here, so the publication was not continued`);
            }
        }
    };

    // The grant a continuation of the head `did` is made under: in force, on
    // the head's registry, and allowing its kind, since a continuation is a
    // creation. With the version continued and the client's DID, as
    // `continueAt` takes it.
    //
    // A feed is not continued: it is published, edited and withdrawn only
    // through the user's private feed that names it (`/feeds/:did/publish`),
    // and a continuation would be an object that no private feed names.
    const continuing = async (user: string, did: string, version: string | undefined) => {
        const continued = await continuedOf(did, version);

        if (continued.memeplex.kind === 'feed') {
            throw new FeedRefusal(400, 'a feed is changed only through the feed it was published from, so one held elsewhere is not continued here');
        }
        const grant = await grantFor(user, continued.memeplex.kind, undefined, continued.registry);

        if (grant instanceof FeedRefusal) {
            throw grant;
        }

        const options = { ...(version ? { version } : {}), grant: { ...grant, client: await client.did() } };

        return { continued: continued.memeplex, options };
    };

    // An edit replaces the fields of an object, as `client.edit` does, and a
    // continuation starts from the fields of the version it continues: each
    // field of `continued` that the edit leaves out is removed.
    const replacingIn = (continued: Record<string, any>) => (stated: ObjectFields) => ({
        ...Object.fromEntries(Object.keys(continued).filter(field => !CARRIED.includes(field)).map(field => [field, undefined])),
        ...stated,
    }) as ObjectFields;

    // What a change answers with: the object changed, and `continued` where it
    // is not the head the indexer or the node knows of the publication, which
    // is a continuation of it, made now or before, that the user waits on.
    const changed = (target: { did: string; head?: string }) =>
        ({ did: target.did, ...(target.head !== undefined && target.did !== target.head ? { continued: true } : {}) });

    // The answer to a request that changes an object, and its refusals.
    const changeRoute = (act: (user: string, req: Request) => Promise<unknown>) =>
        async (req: Request, res: Response) => {
            const { user } = req as Signed;

            try {
                res.json(await inTurn(user, () => act(user, req)));
            }
            catch (error) {
                const refusal = refusalOf(error);

                if (!refusal) {
                    throw error;
                }
                res.status(refusal.status).json({ error: refusal.message });
            }
        };

    // The object a change to the publication `did` would be made to now, as
    // `PUT` and `DELETE` answer: `{ did }`, with `continued` where it is not
    // the head the indexer or the node knows. Where the service has a
    // continuation of the head that waits to be anchored, that is the one, so
    // a page in any browser can read the edit that waits there before the
    // user writes another on top of it. Nothing is written.
    router.get('/objects/:did/target', async (req: Request, res: Response) => {
        const { user } = req as Signed;

        if (!isDid(String(req.params.did))) {
            res.status(404).json({ error: 'no publication with that DID' });
            return;
        }

        try {
            res.json(changed(await targetOf(user, String(req.params.did))));
        }
        catch (error) {
            const refusal = refusalOf(error);

            if (!refusal) {
                res.status(502).json({ error: 'the node could not be read' });
                return;
            }
            res.status(refusal.status).json({ error: refusal.message });
        }
    });

    // Edits a publication of the user's through any DID of it. Where the
    // service holds the object it is made to, the edit is a new version of it,
    // which names the object (`did`). Otherwise the head is continued here,
    // under the user's grant to the service, with the edit as the
    // continuation's first version, and the answer names the continuation
    // (`continued`). Both are the user's change to wait on.
    router.put('/objects/:did', changeRoute(async (user, req) => {
        notHere(fields(req).kind);

        const target = await targetOf(user, String(req.params.did));

        if (target.here) {
            const grant = await grantFor(user, fields(req).kind, target.did);

            if (grant instanceof FeedRefusal) {
                throw grant;
            }

            const kept = await heldHere(target.did).catch(() => undefined);

            notHere(kept?.kind);
            await client.edit(target.did, grant, await stating(req, kept, stated => client.check(grant, stated, target.did)));

            return changed(target);
        }

        const { continued, options: at } = await continuing(user, target.did, target.version);

        notHere(continued.kind);

        const replacing = replacingIn(continued);
        const stated = await stating(req, continued, async () => undefined, async checked => {
            await keep(continued, (await client.checkContinuation(target.did, at, replacing(checked))).memeplex);
        });

        return { did: await client.continueAt(target.did, at, replacing(stated)), continued: true };
    }));

    // The body of an article the service published, which is content it
    // stored. It reads no other: a reference in an object someone else made
    // can be to anything, of any size. `versionId` names the version whose body
    // is wanted, which is how a reader gets the body of the version it shows.
    // Where an object the user published through this service stands: whether
    // it is anchored and attributed, still waits, or never will be. The pages
    // hold what a user published until the indexer shows it, and ask this to
    // know which of those is so.
    //
    // It is for the object's author, and of an object the service holds now
    // under one of that author's grants to it: the author is the one its
    // creation names, since nothing later can change it, and the holder is the
    // controller and grant of its last version before any deletion. A DID of
    // a publication that is a chain is asked about at the chain's head, as the
    // indexer reports it. A continuation the service made that does not count,
    // such as one another client's continuation was anchored before, is
    // `none`, with why (`continuation`).
    router.get('/objects/:did/state', async (req: Request, res: Response) => {
        const { user } = req as Signed;
        const none = () => { res.status(404).json({ error: 'no object of yours that this service published' }); };

        if (!isDid(String(req.params.did))) {
            none();
            return;
        }

        try {
            const did = (await headOf(String(req.params.did)))?.did ?? String(req.params.did);
            const own = await client.did();
            const held = holderOf(await client.versions(did));
            const grant = held?.grant === undefined ? undefined : readGrant(await client.versions(held.grant));

            if (!held || held.controller !== own || held.author !== user
                || !(grant?.status === 'valid' || grant?.status === 'pending') || grant.user !== user || grant.client !== own) {
                none();
                return;
            }

            const { state, continuation } = await client.publication(did);

            // The chain it waits on is the one it was created on, which is its grant's.
            res.json({ state, ...(held.registry === undefined ? {} : { registry: held.registry }), ...(continuation ? { continuation } : {}) });
        }
        catch {
            none();
        }
    });

    // Moving what the service holds for a user: a handover of each object to
    // the user's own key, to another client the user has granted, or to the
    // user's grant to this service that is in force, for an object held under
    // one of theirs that has ended. docs/plans/memeplex-1436.md, "Handing an
    // object over".
    //
    // The service keeps no record of what it published or moved. What it holds
    // for a user is found on the node each time (`heldFor`), and an object
    // that has been moved is not held here, so a move that stopped part way
    // is finished by asking again.

    // The objects the service holds for a user: by them, controlled by the
    // service, and under a grant from them to the service, whatever has
    // become of that grant. With `only`, that one object if it is such.
    //
    // Each is read with the verifier, from its versions and those of the
    // grants they name, so that what a move would refuse is known before it
    // is asked for. The objects' versions come with the search, a hundred to
    // a request, and each grant is read once, so the cost grows with the
    // number of the user's grants and not of their objects.
    const heldFor = async (user: string, only?: string): Promise<HeldObject[]> => {
        const own = await client.did();
        const one = async (did: string) => {
            const versions = await client.versions(did);
            const holder = holderOf(versions);
            const latest = versions.at(-1);
            const kind = (latest?.didDocumentData as { memeplex?: { kind?: unknown } } | undefined)?.memeplex?.kind;

            return holder && holder.author === user && holder.controller === own && !latest?.didDocumentMetadata?.deactivated
                ? [{ did, holder, kind, versions }]
                : [];
        };
        const found = only === undefined ? await client.heldFor(user) : await one(only);
        const grants = new Map<string, Promise<ResolvedVersion[]>>();
        const grantVersions = (grant: string) => {
            if (!grants.has(grant)) {
                grants.set(grant, client.versions(grant));
            }

            return grants.get(grant)!;
        };
        // Whether a grant is one from the user to this service: the only grant
        // an object the service holds for them can be attributed under. A grant
        // that cannot be read fails the read of what is held, rather than
        // leaving the object out as held for nobody.
        const fromUser = async (grant: string) => {
            const read = readGrant(await grantVersions(grant));

            return (read.status === 'valid' || read.status === 'pending') && read.user === user && read.client === own;
        };
        const held: HeldObject[] = [];

        for (const { did, holder, kind, versions } of found) {
            if (holder.grant === undefined || holder.registry === undefined || !await fromUser(holder.grant)) {
                continue;
            }

            // A history that waits to be anchored can still be attributed, and
            // a handover with it. One that is never published, or whose latest
            // version never will be attributed, cannot: attribution is a prefix.
            const named = await Promise.all(namedGrants(versions).map(grantVersions));
            const { state, versions: outcomes } = attribute(versions, named);
            const last = outcomes.at(-1)?.outcome;
            let stuck: MoveRefusal | undefined = state === 'none' || state === 'unsupported' || state === 'withdrawn' ? 'unpublished'
                : last === 'unattributed' || last === 'unsupported' ? 'unattributed'
                    : undefined;

            // A continuation counts only as part of the publication it
            // continues, which the verifier reads from the whole chain: one
            // that never will, such as one that another continuation of the
            // same version was anchored before, is never published, though
            // its own versions are attributed. One that waits stays as it is.
            if (!stuck && typeof (versions[0]?.didDocumentData as { memeplex?: { continues?: unknown } } | undefined)?.memeplex?.continues === 'string') {
                const chained = await client.publication(did);

                if (chained.continuation !== undefined || chained.state === 'none' || chained.state === 'unsupported') {
                    stuck = 'unpublished';
                }
            }

            held.push({ did, kind, registry: holder.registry, grant: holder.grant, ...(stuck ? { stuck } : {}) });
        }

        return held;
    };

    // The heads of the publications that objects held for a user are part of,
    // each once, as `heldFor` reads them: an object a continuation has
    // superseded is replaced by its head, and left out where the service does
    // not hold the head for the user, since a move is made at the head.
    const headsOf = async (user: string, held: HeldObject[]): Promise<HeldObject[]> => {
        const found = new Map<string, HeldObject>();

        for (const object of held) {
            const head = (await headOf(object.did))?.did ?? object.did;

            if (found.has(head)) {
                continue;
            }

            const [atHead] = head === object.did ? [object] : await heldFor(user, head).catch(() => []);

            if (atHead) {
                found.set(head, atHead);
            }
        }

        return [...found.values()];
    };

    // Why an object cannot move to a destination, or nothing when it can. A
    // published feed is named by a private feed in a vault this service owns,
    // which is the only way it is edited or withdrawn, so it moves only to
    // another grant of the user's to this service, where both keep working.
    const blockedMove = (object: HeldObject, to: Destination): MoveRefusal | undefined => {
        if (object.stuck) {
            return object.stuck;
        }
        if (to.registry !== undefined && object.registry !== to.registry) {
            return 'registry';
        }
        if (object.kind === 'feed' && !to.here) {
            return 'feed';
        }
        if (to.here && object.grant === to.to) {
            return 'there';
        }

        return undefined;
    };

    // Where a user can move what the service holds for them: their own key;
    // the client of each grant of theirs to another client that is in force,
    // with the site it states on its DID document; and, on a registry where
    // the service holds objects under a grant of theirs that is not in
    // force, their grant to this service in force there.
    const destinationsFor = async (user: string, held: HeldObject[]): Promise<{ destinations: Destination[]; unlisted: boolean; live: UsableGrant[] }> => {
        const own = await client.did();
        const registries = await registriesNow();
        const live = liveGrants(await grantsOf(user), new Date(now())).filter(reachable(registries));
        const destinations: Destination[] = [{ to: 'own' }];
        let unlisted = false;

        if (options.grants) {
            try {
                const found = await options.grants.grantsBy(user);

                for (const each of liveGrants(found, new Date(now()))) {
                    const read = found.find(one => one.did === each.did)!.grant;
                    const other = read.status === 'valid' ? read.client : undefined;

                    if (other === undefined || other === own || other === user) {
                        continue;
                    }

                    const site = await keymaster.resolveDID(other).then(doc => siteOf(doc as never), () => undefined);

                    destinations.push({ to: each.did, client: other, registry: each.registry, ...(site ? { site } : {}) });
                }
            }
            catch {
                unlisted = true;
            }
        }

        const ended = held.filter(object => !live.some(grant => grant.did === object.grant));

        for (const registry of [...new Set(ended.map(object => object.registry))]) {
            const current = live.find(grant => grant.registry === registry);

            if (current) {
                destinations.push({ to: current.did, here: true, registry });
            }
        }

        return { destinations, unlisted, live };
    };

    // The objects the service holds for the user and where each could go:
    // for each destination, the objects that would move there, and those that
    // would not, with why. Only the objects under a grant not in force
    // move to this site's grant in force; the others are held under one
    // already. With `did`, of that one object.
    router.get('/moves', async (req: Request, res: Response) => {
        const { user } = req as Signed;
        const only = typeof req.query.did === 'string' ? req.query.did : undefined;

        if (only !== undefined && !isDid(only)) {
            res.status(400).json({ error: 'expected the DID of an object' });
            return;
        }

        try {
            // An object of a chain is moved at the chain's head, so each
            // publication is listed once, by its head, and only where the
            // service holds the head for the user.
            const held = only === undefined ? await headsOf(user, await heldFor(user)) : await heldFor(user, (await headOf(only))?.did ?? only);
            const { destinations, unlisted, live } = await destinationsFor(user, held);
            const inForce = new Set(live.map(grant => grant.did));

            res.json({
                held: held.length,
                destinations: destinations.map(destination => {
                    const objects: string[] = [];
                    const left: { did: string; reason: MoveRefusal }[] = [];

                    for (const object of held) {
                        const reason = blockedMove(object, destination);

                        if (destination.here && (reason === 'there' || inForce.has(object.grant))) {
                            continue;
                        }
                        if (reason) {
                            left.push({ did: object.did, reason });
                        }
                        else {
                            objects.push(object.did);
                        }
                    }

                    return { ...destination, objects, left };
                }),
                ...(unlisted ? { unlisted: true } : {}),
            });
        }
        catch {
            res.status(502).json({ error: 'the node could not be read' });
        }
    });

    // Moves objects the service holds for the signed-in user to `to`: `own`
    // for their own key, or a grant of theirs in force, to another client or
    // to this service. `dids` names at most MOVE_LIMIT objects. Each is
    // reported as moved, or with why it was not, and one that fails does not
    // stop the others.
    router.post('/moves', async (req: Request, res: Response) => {
        const { user } = req as Signed;
        const { to, dids } = fields(req) as { to?: unknown; dids?: unknown };

        if ((to !== 'own' && (typeof to !== 'string' || !isDid(to)))
            || !Array.isArray(dids) || dids.length === 0 || dids.length > MOVE_LIMIT
            || !dids.every(did => typeof did === 'string' && isDid(did)) || new Set(dids).size !== dids.length) {
            res.status(400).json({ error: `expected \`to\`, \`own\` or the DID of a grant, and \`dids\`, 1 to ${MOVE_LIMIT} DIDs of objects` });
            return;
        }

        let destination: Destination = { to: 'own' };

        try {
            if (to !== 'own') {
                const read = readGrant(await client.versions(to));

                if (read.status !== 'valid' || read.user !== user || liveGrants([{ did: to, grant: read }], new Date(now())).length === 0) {
                    res.status(400).json({ error: 'that is not a grant of yours in force' });
                    return;
                }
                destination = { to, client: read.client, registry: read.registry, ...(read.client === await client.did() ? { here: true } : {}) };
            }
        }
        catch {
            res.status(502).json({ error: 'the node could not be read' });
            return;
        }

        const results = await inTurn(user, async () => {
            const moved: MoveResult[] = [];

            for (const did of dids as string[]) {
                try {
                    const head = (await headOf(did))?.did ?? did;
                    const [object] = await heldFor(user, head);
                    const reason = object ? blockedMove(object, destination) : 'not-held';

                    if (reason) {
                        moved.push({ did, moved: false, reason });
                        continue;
                    }

                    await client.handOver(head, to === 'own' ? undefined : to as string);
                    moved.push({ did, moved: true });
                }
                catch (error) {
                    moved.push({ did, moved: false, reason: error instanceof MemeplexClientError && error.reason === 'invalid' ? 'refused' : 'failed' });
                }
            }

            return moved;
        });

        res.json({ results });
    });

    // What an identity says of itself in its document, which is where a wallet
    // puts a name and an address.
    //
    // A name is whatever the identity's owner wrote, and any identity can write
    // any name: it is passed on as a claim, shortened and with nothing in it but
    // what can be printed. An address is a claim on a domain's name, so it is
    // passed on only when that domain says the address is this identity's.
    //
    // Asking a domain is a request to somewhere a stranger chose, so what is
    // found out is kept a while.
    const identities = new Expiring<Promise<Identity>>(IDENTITY_KEPT, now);

    // The DID an address's domain gives for it, or null when the domain gives
    // none, cannot be reached, or does not answer in time. The request is
    // aborted at the deadline, not just abandoned.
    const domainSays = async (address: string): Promise<string | null> => {
        if (!addresses) {
            return null;
        }

        const asking = new AbortController();
        let giveUp: ReturnType<typeof setTimeout> | undefined;
        const owner = await Promise.race([
            addresses.owner(address, asking.signal).catch(() => null),
            new Promise<null>(resolve => { giveUp = setTimeout(() => resolve(null), ADDRESS_TIMEOUT); }),
        ]);

        clearTimeout(giveUp);
        asking.abort();

        return owner;
    };

    const identityOf = async (did: string): Promise<Identity> => {
        const doc = await keymaster.resolveDID(did);
        const data = doc.didDocumentData as { name?: unknown; address?: unknown } | undefined;

        if (doc.didDocumentMetadata?.deactivated) {
            return {};
        }

        const found: Identity = {};

        // An agent that publishes a Lightning service, where this site offers
        // zaps. Whether the service answers is found out when a reader asks
        // it for an invoice.
        if (options.lightning && doc.didDocumentRegistration?.type === 'agent' && receivesZaps(doc.didDocument?.service)) {
            found.lightning = true;
        }

        if (!data || typeof data !== 'object') {
            return found;
        }

        const named = typeof data.name === 'string'
            ? data.name.replace(/[\p{C}\p{Z}]+/gu, ' ').trim().slice(0, NAME_LIMIT).trim()
            : '';

        if (named) {
            found.name = named;
        }

        const claimed = typeof data.address === 'string' ? data.address.trim().toLowerCase() : '';

        if (addresses && claimed.length <= ADDRESS_LIMIT && ADDRESS.test(claimed) && await domainSays(claimed) === did) {
            found.address = claimed;
        }

        return found;
    };

    router.get('/identities/:did', async (req, res) => {
        const did = String(req.params.did);

        if (!isDid(did) || blocked(did)) {
            res.status(404).json({ error: 'no such identity' });
            return;
        }

        let asked = identities.get(did);

        if (!asked) {
            asked = identityOf(did).catch(() => ({}));
            identities.set(did, asked);
        }

        res.setHeader('Cache-Control', 'private, max-age=60');
        res.json({ did, ...await asked });
    });

    // The DID an address belongs to, as the address's domain says, for a user
    // who typed an address where a DID is asked for, such as following an
    // author or mentioning one. The browser can't ask another domain itself,
    // so the service asks.
    //
    // A name without a domain is an address at the site's own host name, the
    // host of its public address, so that `david` on the site at 4tress.org is
    // `david@4tress.org`. A site with no public address completes no name.
    //
    // It is for signed-in users only, since each lookup is a request to a
    // domain the caller chose. Answers are cached, as an identity's address is.
    const addressOwners = new Expiring<Promise<string | null>>(IDENTITY_KEPT, now);
    const siteHost = (() => {
        try {
            return options.publicURL ? new URL(options.publicURL).hostname.toLowerCase() : '';
        }
        catch {
            return '';
        }
    })();

    router.get('/addresses/:address', async (req, res) => {
        const typed = String(req.params.address).trim().toLowerCase();
        const address = typed.includes('@') || !siteHost ? typed : `${typed}@${siteHost}`;
        const none = () => { res.status(404).json({ error: 'no DID for that address' }); };

        if (!addresses || address.length > ADDRESS_LIMIT || !ADDRESS.test(address)) {
            none();
            return;
        }

        let asked = addressOwners.get(address);

        if (!asked) {
            asked = domainSays(address);
            addressOwners.set(address, asked);
        }

        const did = await asked;

        // The domain's answer is a stranger's string, so it is passed on only
        // when it is a DID, and not one on the site's block lists.
        if (!did || !isDid(did) || blocked(did)) {
            none();
            return;
        }

        res.setHeader('Cache-Control', 'private, max-age=60');
        res.json({ address, did });
    });

    // The site a client states on its DID, where the site confirms that it is
    // that client: the Memepool at the address says, at `/api/v1/config`, that
    // its DID is the client's. Anyone can write any address on their own DID,
    // so an address the site does not confirm is not passed on. The service's
    // own site is its public address, and needs no asking.
    //
    // Open to visitors, as an identity is, since a publication is read without
    // signing in. Each lookup asks a host the client's owner chose, so answers,
    // found or not, are cached as an identity's are, and a host is given as long
    // to answer as an address's domain is.
    const sitesFound = new Expiring<Promise<string | null>>(IDENTITY_KEPT, now);
    const ownSite = options.publicURL ? siteAddress(options.publicURL) ?? null : null;
    const siteSays = async (site: string): Promise<string | null> => {
        if (!options.sites) {
            return null;
        }

        const asking = new AbortController();
        let giveUp: ReturnType<typeof setTimeout> | undefined;
        const did = await Promise.race([
            options.sites.did(site, asking.signal).catch(() => null),
            new Promise<null>(resolve => { giveUp = setTimeout(() => resolve(null), ADDRESS_TIMEOUT); }),
        ]);

        clearTimeout(giveUp);
        asking.abort();

        return did;
    };
    const confirmedSite = async (did: string): Promise<string | null> => {
        if (did === await client.did()) {
            return ownSite;
        }

        const doc = await keymaster.resolveDID(did);
        const site = doc.didDocumentMetadata?.deactivated ? undefined : siteOf(doc as never);

        return site && await siteSays(site) === did ? site : null;
    };

    router.get('/sites/:did', async (req, res) => {
        const did = String(req.params.did);
        const none = () => { res.status(404).json({ error: 'no confirmed site' }); };

        if (!isDid(did) || blocked(did)) {
            none();
            return;
        }

        let asked = sitesFound.get(did);

        if (!asked) {
            asked = confirmedSite(did).catch(() => null);
            sitesFound.set(did, asked);
        }

        const site = await asked;

        if (!site) {
            none();
            return;
        }

        // `here` marks this service's own site, which the pages do not name as
        // another site holding a publication.
        res.setHeader('Cache-Control', 'private, max-age=60');
        res.json({ did, site, ...(did === await client.did() ? { here: true } : {}) });
    });

    // The bytes of an image asset, where it is an image the service serves: of
    // one of the kinds given, no larger than the limit, and no more pixels than
    // it may have. The asset is whatever its owner made it, and the service did
    // not store it. What it says of its own size is its owner's claim, used to
    // refuse early, and no more than the limit is read whatever it says.
    const imageOf = async (did: string, serves: { types: Set<string>; limit: number; pixels?: number; versionId?: string }): Promise<{ type: string; data: Buffer } | null> => {
        if (!images || !isDid(did)) {
            return null;
        }

        const file = imageFile(await keymaster.resolveDID(did, serves.versionId === undefined ? undefined : { versionId: serves.versionId }), serves);

        if (!file) {
            return null;
        }

        const data = await images.get(file.cid, serves.limit);

        return data && data.length > 0 && data.length <= serves.limit ? { type: file.type, data } : null;
    };

    // An identity's avatar: the image asset its document names as `avatar`,
    // which is where a wallet puts one. It is whatever the identity's owner
    // chose, so it is served only as an image of a kind and size the service
    // accepts. Every answer has `STORED_BYTES_HEADERS`, so that a browser that
    // opens it as a document runs nothing in it on this origin.
    router.get('/avatars/:did', async (req, res) => {
        res.set(STORED_BYTES_HEADERS);
        const none = () => { res.status(404).json({ error: 'no avatar' }); };

        // Only a DID is resolved: a name would have the wallet look it up, and
        // an address would have it ask the address's domain.
        if (!images || !isDid(String(req.params.did)) || blocked(String(req.params.did))) {
            none();
            return;
        }

        try {
            const identity = await keymaster.resolveDID(String(req.params.did));
            const named = (identity.didDocumentData as { avatar?: unknown } | undefined)?.avatar;
            // The image is listed by its own DID, as any image is.
            const image = identity.didDocumentMetadata?.deactivated || typeof named !== 'string' || blocked(named.trim())
                ? null
                : await imageOf(named.trim(), { types: AVATAR_TYPES, limit: AVATAR_LIMIT });

            if (!image) {
                none();
                return;
            }

            res.setHeader('Cache-Control', `private, max-age=${AVATAR_KEPT}`);
            res.type(image.type).send(image.data);
        }
        catch {
            none();
        }
    });

    // Takes an image a user means to embed, and makes an image asset of it.
    //
    // The client that publishes an object pins what the object embeds, so the
    // service stores the image itself, on its node's IPFS, as it stores an
    // article's body. The asset is the service's own: it is not a Memeplex
    // object, and what a post says of it is the embed.
    //
    // It is pinned for good, so it is for a user who has granted the service,
    // only so many in an hour, and only an image of a kind and size that text
    // may embed, by what the bytes themselves say.
    const stored = new Map<string, number[]>();
    const hourly = options.imagesPerHour ?? 30;
    // What the node actually stored in the last hour, for the admin page: who
    // and when. `stored` above counts attempts against the limit, including
    // those that failed.
    let uploaded: { user: string; at: number }[] = [];
    const uploadedBy = (user: string) => {
        uploaded = [...uploaded.filter(each => each.at > now() - 60 * 60_000), { user, at: now() }];
    };
    // Whether a user may have one thing more stored this hour, which counts it
    // where they may. An image and a paper's file are counted together: each
    // is pinned for good.
    const room = (user: string): boolean => {
        const since = now() - 60 * 60_000;
        const recent = (stored.get(user) ?? []).filter(at => at > since);

        if (recent.length >= hourly) {
            return false;
        }
        stored.set(user, [...recent, now()]);
        // Whoever has stored nothing lately is forgotten, so the list does not grow with every user there has been.
        if (stored.size > MAX_HELD) {
            for (const [each, times] of stored) {
                if (times.every(at => at <= since)) stored.delete(each);
            }
        }

        return true;
    };

    // What the bytes of a paper's file are, by the bytes themselves: a PDF
    // begins as one does, and a source is an archive that begins as gzip does,
    // or LaTeX, which is text. What a browser says a file is counts for nothing.
    const fileType = (kind: unknown, data: Buffer): string | undefined => {
        if (kind === 'pdf') {
            return data.subarray(0, 5).toString('latin1') === '%PDF-' ? 'application/pdf' : undefined;
        }
        if (kind !== 'source') {
            return undefined;
        }
        if (data[0] === 0x1f && data[1] === 0x8b) {
            return 'application/gzip';
        }
        // A PDF may be text throughout, and is no source for being so.
        if (data.subarray(0, 5).toString('latin1') === '%PDF-') {
            return undefined;
        }

        try {
            new TextDecoder('utf-8', { fatal: true }).decode(data);
        }
        catch {
            return undefined;
        }

        return data.includes(0) ? undefined : 'application/x-tex';
    };

    // A paper's PDF or its source, stored for the paper that will refer to it.
    // It is for a user who has granted the service, counted with their images,
    // and is theirs to publish for an hour: the reference the service gives
    // is the one a paper of theirs may then carry.
    router.post('/files', express.raw({ type: 'application/octet-stream', limit: FILE_LIMIT }), async (req: Request, res: Response) => {
        const { user } = req as Signed;
        const refuse = (status: number, error: string) => { res.status(status).json({ error }); };
        const kind = req.query.kind;

        if (!options.files) {
            refuse(501, 'this service stores no files');
            return;
        }
        if (kind !== 'pdf' && kind !== 'source') {
            refuse(400, 'a file is a paper\'s `pdf` or its `source`: say which with `kind`');
            return;
        }
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
            refuse(400, 'expected the bytes of a file, as application/octet-stream');
            return;
        }

        const type = fileType(kind, req.body);

        if (!type) {
            refuse(400, kind === 'pdf' ? 'not a PDF' : 'a source is LaTeX, or a gzip archive');
            return;
        }

        try {
            if (liveGrants(await grantsOf(user), new Date(now())).length === 0) {
                refuse(403, 'no grant to publish under');
                return;
            }
            // A file the service has answered for is the user's to publish for
            // the hour. Where it could keep no more without forgetting one, it
            // stores no more, and nothing is pinned for a paper that could not carry it.
            //
            // One being stored has its place from here, so that two sent at
            // once do not both take the last.
            if (!filed.room(filing)) {
                refuse(503, 'the service is holding as many files as it can; try again later');
                return;
            }
            if (!room(user)) {
                refuse(429, 'too many files and images; try again within the hour');
                return;
            }

            filing += 1;
            try {
                const reference = { cid: await options.files.add(req.body), type, bytes: req.body.length };

                uploadedBy(user);

                filed.set(`${user} ${kind} ${reference.cid}`, reference);
                res.json(reference);
            }
            finally {
                filing -= 1;
            }
        }
        catch {
            refuse(502, 'the node did not store the file');
        }
    });

    router.post('/images', express.raw({ type: 'application/octet-stream', limit: IMAGE_LIMIT }), async (req: Request, res: Response) => {
        const { user } = req as Signed;
        const refuse = (status: number, error: string) => { res.status(status).json({ error }); };

        if (!images || !keymaster.createImage) {
            refuse(501, 'this service stores no images');
            return;
        }
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
            refuse(400, 'expected the bytes of an image, as application/octet-stream');
            return;
        }

        let kind: { type?: string; width?: number; height?: number };

        try {
            kind = imageSize(req.body);
        }
        catch {
            refuse(400, 'not an image');
            return;
        }

        const type = `image/${kind.type === 'jpg' ? 'jpeg' : kind.type}`;

        if (!IMAGE_TYPES.has(type)) {
            refuse(400, 'an image is PNG, JPEG, WebP or GIF');
            return;
        }
        if (!kind.width || !kind.height || kind.width * kind.height > IMAGE_PIXELS) {
            refuse(400, 'the image has more pixels than text may embed');
            return;
        }

        try {
            if (liveGrants(await grantsOf(user), new Date(now())).length === 0) {
                refuse(403, 'no grant to publish under');
                return;
            }

            if (!room(user)) {
                refuse(429, 'too many images; try again within the hour');
                return;
            }

            const did = await keymaster.createImage(req.body, { registry: options.imageRegistry ?? 'hyperswarm' });

            uploadedBy(user);
            const versionId = (await keymaster.resolveDID(did)).didDocumentMetadata?.versionId;

            if (typeof versionId !== 'string') {
                throw new Error('the image has no version');
            }
            res.json({ did, versionId, type, bytes: req.body.length, width: kind.width, height: kind.height });
        }
        catch {
            refuse(502, 'the node did not store the image');
        }
    });

    // An image embedded in text: an image asset at one version, which is what
    // an embed names. Text formatting says which kinds and how large. A
    // version does not change, so a browser may keep what it is given. The
    // bytes are a user's, so every answer has `STORED_BYTES_HEADERS`, as the
    // avatar does.
    router.get('/images/:did', async (req, res) => {
        res.set(STORED_BYTES_HEADERS);
        const none = () => { res.status(404).json({ error: 'no image the service serves' }); };
        const versionId = typeof req.query.versionId === 'string' ? req.query.versionId : undefined;

        try {
            const image = versionId && isDid(String(req.params.did)) && !blocked(String(req.params.did))
                ? await imageOf(String(req.params.did), { types: IMAGE_TYPES, limit: IMAGE_LIMIT, pixels: IMAGE_PIXELS, versionId })
                : null;

            if (!image) {
                none();
                return;
            }

            res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
            res.type(image.type).send(image.data);
        }
        catch {
            none();
        }
    });

    // Takes a file a user means to embed, such as the data behind a
    // publication, and makes a file asset of it, as an image is made an image
    // asset: the service stores it and owns the asset, on the same registry.
    // The file is never read, served or shown by the pages; they offer it as
    // a download from the node.
    //
    // The name and type are the user's to give, in the query. The name must be
    // one path segment of printable characters, and is refused otherwise. A
    // type that is not a well-formed media type is stored as
    // `application/octet-stream`.
    router.post('/file-assets', express.raw({ type: 'application/octet-stream', limit: FILE_LIMIT }), async (req: Request, res: Response) => {
        const { user } = req as Signed;
        const refuse = (status: number, error: string) => { res.status(status).json({ error }); };
        const filename = fileNameOf(req.query.filename);
        const type = mediaTypeOf(req.query.type);

        if (!keymaster.createFileStream) {
            refuse(501, 'this service stores no files to embed');
            return;
        }
        if (!filename) {
            refuse(400, `a file's name is one path segment of printable characters, at most ${FILE_NAME_LIMIT} long: give it as \`filename\``);
            return;
        }
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
            refuse(400, 'expected the bytes of a file, as application/octet-stream');
            return;
        }

        const data: Buffer = req.body;

        try {
            if (liveGrants(await grantsOf(user), new Date(now())).length === 0) {
                refuse(403, 'no grant to publish under');
                return;
            }
            if (!room(user)) {
                refuse(429, 'too many files and images; try again within the hour');
                return;
            }

            const did = await keymaster.createFileStream((async function* () { yield data; })(), {
                registry: options.imageRegistry ?? 'hyperswarm', filename, contentType: type, bytes: data.length,
            });

            uploadedBy(user);
            const versionId = (await keymaster.resolveDID(did)).didDocumentMetadata?.versionId;

            if (typeof versionId !== 'string') {
                throw new Error('the file has no version');
            }
            res.json({ did, versionId, filename, type, bytes: data.length });
        }
        catch {
            refuse(502, 'the node did not store the file');
        }
    });

    // What a file asset embedded in text is, at one version: its name, type,
    // size and CID, which the pages show and offer as a download from the
    // node. The asset is whatever its owner made it, so a name or type that
    // the service would not take is given as the service would store it. An
    // image asset is none: text shows it as the image.
    //
    // A version's contents never change, so both a file and "not a file"
    // (200 with null, for anything the node resolved at that version that is
    // no file asset) are cached for good. Most embeds are images, and the
    // pages ask about every embed. A blocked or malformed DID, a missing
    // version and a version the node cannot resolve get an uncached 404,
    // since a block list can change and the node may resolve the version
    // later.
    const fileAssetAt = async (did: string, versionId: unknown): Promise<{ status: 200; body: ReturnType<typeof embeddedFile> } | { status: 404; body: { error: string } }> => {
        const none = { status: 404 as const, body: { error: 'no file asset at that version' } };

        if (typeof versionId !== 'string' || versionId === '' || !isDid(did) || blocked(did)) {
            return none;
        }

        try {
            const resolved = await keymaster.resolveDID(did, { versionId });

            // The node answers a version it cannot resolve with an error.
            // A version it can is identified in the answer by its canonical
            // CID, which differs from the one asked for when that is an alias.
            if (resolved.didResolutionMetadata?.error) {
                return none;
            }

            return { status: 200, body: embeddedFile(resolved) };
        }
        catch {
            return none;
        }
    };

    router.get('/file-assets/:did', async (req, res) => {
        const answer = await fileAssetAt(String(req.params.did), req.query.versionId);

        if (answer.status === 200) {
            res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
        }
        res.status(answer.status).json(answer.body);
    });

    // Several file assets at once, each at a version: `did` and `versionId`
    // once for each, paired in order, at most FILE_ASSETS_LIMIT, which is the
    // embeds a page shows at once. Each entry is `{ did, versionId, status,
    // body }`, in the order asked, where `status` and `body` are what
    // `/file-assets/:did` answers for it. The list can hold an uncached 404,
    // so the answer as a whole is not cached; the pages keep each 200.
    router.get('/file-assets', async (req, res) => {
        const dids = listOf(req.query.did);
        const versions = listOf(req.query.versionId);

        if (!dids || !versions || dids.length === 0 || dids.length > FILE_ASSETS_LIMIT || dids.length !== versions.length) {
            res.status(400).json({ error: `expected 1 to ${FILE_ASSETS_LIMIT} did parameters, each with a versionId parameter` });
            return;
        }

        res.json(await Promise.all(dids.map(async (did, at) => ({ did, versionId: versions[at], ...await fileAssetAt(did, versions[at]) }))));
    });

    // Withdraws a publication of the user's through any DID of it, as an edit
    // is made: the object the service holds is withdrawn, or the head is
    // continued here and the continuation withdrawn at once, which withdraws
    // the publication once both are anchored. A continuation is a creation, so
    // it needs a grant whose scope allows the publication's kind. Nothing is
    // stored for a continuation that is withdrawn: content that can no longer
    // be read does not keep a user from withdrawing what refers to it.
    //
    // With `kind`, only an object of that kind is withdrawn.
    const withdrawing = async (user: string, did: string, kind?: string) => {
        const target = await targetOf(user, did);
        const notA = () => new FeedRefusal(400, `that is not a ${kind}`);

        if (target.here) {
            if (kind !== undefined && (await heldHere(target.did))?.kind !== kind) {
                throw notA();
            }

            const grant = await grantFor(user, undefined, target.did);

            if (grant instanceof FeedRefusal) {
                throw grant;
            }
            await client.withdraw(target.did, grant);

            return changed(target);
        }

        const { continued, options: at } = await continuing(user, target.did, target.version);

        if (kind !== undefined && continued.kind !== kind) {
            throw notA();
        }

        const made = await client.continueAt(target.did, at);

        await client.withdraw(made, at.grant);

        return { did: made, continued: true };
    };

    router.delete('/objects/:did', changeRoute(async (user, req) => withdrawing(user, String(req.params.did))));

    // Collections. The service builds a collection's document from the
    // entries it is sent, checks it with the rules an indexer reads it by,
    // stores it on the node, which pins it, as an article's body is, and
    // publishes or edits the `collection` object that refers to it. The
    // indexer reads the document back and gives the collection its contents.

    // The fields of a collection in a request, and its document as it is
    // stored: the entries as the rules read them, with any member the rules do
    // not name left out, and the Markdown `text` that presents them, where the
    // request has one. A document that breaks a rule is refused with the rule.
    const collectionIn = (req: Request): { stated: ObjectFields; document: string } => {
        const { title, subtitle, summary, entries, relations, text } = fields(req);
        const read = readCollectionOrWhy(JSON.stringify({ collection: 1, entries, ...(text !== undefined ? { text } : {}) }));

        if (typeof title !== 'string') {
            throw new FeedRefusal(400, '`title` is the collection\'s title');
        }
        if ('problem' in read) {
            throw new FeedRefusal(400, read.problem);
        }
        if (!content) {
            throw new FeedRefusal(501, 'this service stores no content, so it publishes no collection');
        }

        return {
            stated: {
                kind: 'collection',
                title,
                ...(subtitle !== undefined ? { subtitle } : {}),
                ...(summary !== undefined ? { summary } : {}),
                ...(relations !== undefined ? { relations } : {}),
            } as ObjectFields,
            document: JSON.stringify(read),
        };
    };

    // The object refers to its document by CID, as an article refers to its
    // body. Until the document is stored (`storing`), a stand-in takes the
    // CID's place, so that the object is checked before anything is stored.
    const referring = (stated: ObjectFields, document: string, cid = UNSTORED): ObjectFields =>
        ({ ...stated, content: { cid, type: 'application/json', bytes: Buffer.byteLength(document, 'utf8') } }) as ObjectFields;
    const storing = async (stated: ObjectFields, document: string) => referring(stated, document, await content!.add(document));

    // The version an object's last operation made, which a publication that
    // states it is part of the collection names.
    // The version just written, where the node can say. The write is made by
    // then, so a failed read gives no version rather than failing the request,
    // whose answer names the object written.
    const lastVersion = async (did: string) => (await client.versions(did).catch(() => [])).at(-1)?.didDocumentMetadata?.versionId;

    // Publishes a collection under the user's grant whose scope allows one.
    // The answer is its DID and the version just made.
    router.post('/collections', changeRoute(async (user, req) => {
        const { stated, document } = collectionIn(req);
        const grant = await grantFor(user, 'collection');

        if (grant instanceof FeedRefusal) {
            throw grant;
        }
        await client.check(grant, referring(stated, document));

        const did = await client.publish(grant, await storing(stated, document));

        return { did, version: await lastVersion(did) };
    }));

    // Edits a collection of the user's through any DID of it, with a new
    // document, as `PUT /objects/:did` edits any other publication: the object
    // the service holds is edited under the grant it is held under, or the
    // head held elsewhere is continued here. The answer names the object
    // changed, and the version just made.
    router.put('/collections/:did', changeRoute(async (user, req) => {
        const { stated, document } = collectionIn(req);
        const target = await targetOf(user, String(req.params.did));
        const notCollection = () => new FeedRefusal(400, 'that is not a collection');

        if (target.here) {
            if ((await heldHere(target.did))?.kind !== 'collection') {
                throw notCollection();
            }

            const grant = await grantFor(user, 'collection', target.did);

            if (grant instanceof FeedRefusal) {
                throw grant;
            }
            await client.check(grant, referring(stated, document), target.did);
            await client.edit(target.did, grant, await storing(stated, document));

            return { ...changed(target), version: await lastVersion(target.did) };
        }

        const { continued, options: at } = await continuing(user, target.did, target.version);

        if (continued.kind !== 'collection') {
            throw notCollection();
        }

        const replacing = replacingIn(continued);

        await client.checkContinuation(target.did, at, replacing(referring(stated, document)));

        const made = await client.continueAt(target.did, at, replacing(await storing(stated, document)));

        return { did: made, continued: true, version: await lastVersion(made) };
    }));

    // Withdraws a collection of the user's, as `DELETE /objects/:did` withdraws
    // any other publication.
    router.delete('/collections/:did', changeRoute(async (user, req) => withdrawing(user, String(req.params.did), 'collection')));

    // The entries of a collection of the user's as its document stores them,
    // for the user to edit: of the object that a change would be made to,
    // at its last version, read from the node by the CID it refers to.
    // Only its author reads them here; anyone reads its contents, with each
    // member as it is published, from the indexer.
    router.get('/collections/:did/entries', async (req: Request, res: Response) => {
        const { user } = req as Signed;
        const did = String(req.params.did);
        const none = () => { res.status(404).json({ error: 'no collection of yours with that DID' }); };

        if (!isDid(did)) {
            none();
            return;
        }

        // The entries are those of the object a change would be made to, which
        // may be a continuation that waits. Where that cannot be found, no
        // entries are given: an edit made from another object's would drop
        // what the continuation holds.
        let at: string;

        try {
            at = (await targetOf(user, did)).did;
        }
        catch (error) {
            const refusal = refusalOf(error);

            if (refusal?.status === 404) {
                none();
            }
            else if (refusal) {
                res.status(refusal.status).json({ error: refusal.message });
            }
            else {
                res.status(502).json({ error: 'the object a change would be made to could not be found' });
            }
            return;
        }

        try {
            const latest = (await client.versions(at)).at(-1);
            const object = latest && !latest.didDocumentMetadata?.deactivated ? memeplexOf(latest as never) : undefined;
            const cid = object?.content?.cid;

            if (object?.kind !== 'collection' || object.author !== user || typeof cid !== 'string') {
                none();
                return;
            }

            const text = content?.text ? await content.text(cid) : null;
            const read = text === null ? undefined : readCollectionOrWhy(text);

            if (!read || 'problem' in read) {
                res.status(502).json({ error: read ? `the collection's document breaks a rule: ${read.problem}` : 'the collection\'s document could not be read from the node' });
                return;
            }
            res.json({ did: at, entries: read.entries, ...(read.text !== undefined ? { text: read.text } : {}) });
        }
        catch {
            res.status(502).json({ error: 'the node could not be read' });
        }
    });

    // Whether an object the service published is still there to change: an
    // object withdrawn some other way is published again as a new one. A
    // lookup that fails fails the request, since taking the object for
    // withdrawn would leave it public with nothing naming it.
    const standing = async (did: string): Promise<boolean> => !(await keymaster.resolveDID(did)).didDocumentMetadata?.deactivated;

    // Publishes a user's feed as a `feed` object, by the same path as any other
    // object: under the user's grant, with its document stored on the node,
    // which pins it, as an article's body is.
    const publisher: FeedPublisher = {
        publish: (user, title, document, existing) => inTurn(user, async () => {
            try {
                const edited = existing !== undefined && await standing(existing) ? existing : undefined;
                const grant = await grantFor(user, 'feed', edited);

                // A new feed goes under a grant whose scope allows a feed. An
                // edit goes under the grant the object was created under,
                // whatever its scope says now: a scope limits creations only.
                if (grant instanceof FeedRefusal) {
                    throw grant;
                }
                if (!content) {
                    throw new FeedRefusal(501, 'this service stores no content, so it publishes no feed');
                }

                const bytes = Buffer.byteLength(document, 'utf8');

                await client.check(grant, { kind: 'feed', title, content: { cid: UNSTORED, type: 'application/json', bytes } }, edited);

                const stated = { kind: 'feed', title, content: { cid: await content.add(document), type: 'application/json', bytes } };

                if (edited) {
                    await client.edit(edited, grant, stated);
                    return edited;
                }

                return await client.publish(grant, stated);
            }
            catch (error) {
                throw refusalOf(error) ?? error;
            }
        }),
        withdraw: (user, did) => inTurn(user, async () => {
            try {
                if (!await standing(did)) {
                    return;
                }

                const grant = await grantFor(user, 'feed', did);

                if (grant instanceof FeedRefusal) {
                    throw grant;
                }
                await client.withdraw(did, grant);
            }
            catch (error) {
                throw refusalOf(error) ?? error;
            }
        }),
    };

    if (options.feeds) {
        feedRoutes(router, { publisher, ...options.feeds }, blocked, signOutEverywhere);
    }

    return router;
}

// The file of an image asset the service serves, by what the asset says of
// itself: of a kind it serves, and no more bytes or pixels than it does. An
// asset that says otherwise, or is no image, has none.
export function imageFile(
    asset: { didDocumentData?: unknown; didDocumentMetadata?: { deactivated?: boolean } },
    serves: { types: Set<string>; limit: number; pixels?: number },
): { cid: string; type: string } | null {
    const held = asset.didDocumentData as {
        file?: { cid?: unknown; type?: unknown; bytes?: unknown }; image?: { width?: unknown; height?: unknown };
    } | undefined;
    const file = held?.file;
    const type = typeof file?.type === 'string' ? file.type.trim().toLowerCase().replace(/^image\/jpg$/, 'image/jpeg') : '';
    const { width, height } = held?.image && typeof held.image === 'object' ? held.image : {} as { width?: unknown; height?: unknown };

    if (asset.didDocumentMetadata?.deactivated || !held?.image || typeof file?.cid !== 'string' || !serves.types.has(type)
        || (typeof file.bytes === 'number' && file.bytes > serves.limit)
        || (serves.pixels !== undefined && typeof width === 'number' && typeof height === 'number' && width * height > serves.pixels)) {
        return null;
    }

    return { cid: file.cid, type };
}

// Whether `/avatars/:did` serves an avatar for an identity: it names one by
// DID, neither is on a block list, and the image is one the route serves.
// Only DIDs are resolved, so that no alias or remote name is looked up.
export async function servesAvatar(
    resolve: (did: string) => Promise<{ didDocumentData?: unknown; didDocumentMetadata?: { deactivated?: boolean } }>,
    blocked: (did: string) => boolean,
    did: string,
): Promise<boolean> {
    if (!isDid(did) || blocked(did)) {
        return false;
    }

    const identity = await resolve(did);
    const named = (identity.didDocumentData as { avatar?: unknown } | undefined)?.avatar;
    const image = typeof named === 'string' ? named.trim() : '';

    return !identity.didDocumentMetadata?.deactivated && isDid(image) && !blocked(image)
        && imageFile(await resolve(image), { types: AVATAR_TYPES, limit: AVATAR_LIMIT }) !== null;
}

// What the service serves as an image embedded in text, as Text formatting bounds it.
export const EMBEDDED = { types: IMAGE_TYPES, limit: IMAGE_LIMIT, pixels: IMAGE_PIXELS };

// The longest name of a file asset the service stores, in characters.
export const FILE_NAME_LIMIT = 200;

// A file asset's name as the service stores and shows it: one path segment,
// so that a browser saves the download under that name and in no other
// directory, of printable characters, so that nothing in it is hidden or
// changes the direction of the text around it. Space at either end is
// removed. Anything else is no name.
export function fileNameOf(name: unknown): string | undefined {
    if (typeof name !== 'string') {
        return undefined;
    }

    const trimmed = name.trim();

    return trimmed && [...trimmed].length <= FILE_NAME_LIMIT && /^[^\p{C}\p{Zl}\p{Zp}/\\]+$/u.test(trimmed) && !/^\.+$/.test(trimmed)
        ? trimmed
        : undefined;
}

// A media type as the service stores it: `type/subtype`, in the characters
// RFC 6838 allows in each, with no parameters, in lower case. Anything else,
// and none, is `application/octet-stream`.
export function mediaTypeOf(type: unknown): string {
    const name = '[a-z0-9][a-z0-9!#$&^_.+-]{0,126}';

    return typeof type === 'string' && new RegExp(`^${name}/${name}$`, 'i').test(type.trim())
        ? type.trim().toLowerCase()
        : 'application/octet-stream';
}

// What a file asset that text embeds is, by what the asset says of itself,
// where it is a file asset and not an image asset: its name and type as the
// service would store them, its size and its CID. An image asset, an asset
// with no file or with a CID or size that is not one, and a deactivated
// asset have none.
export function embeddedFile(
    asset: { didDocumentData?: unknown; didDocumentMetadata?: { deactivated?: boolean } },
): { filename: string; type: string; bytes: number; cid: string } | null {
    const held = asset.didDocumentData as { file?: { cid?: unknown; filename?: unknown; type?: unknown; bytes?: unknown }; image?: unknown } | undefined;
    const file = held?.file;

    if (asset.didDocumentMetadata?.deactivated || !file || typeof file !== 'object' || held?.image !== undefined
        || typeof file.cid !== 'string' || !/^[A-Za-z0-9]{1,128}$/.test(file.cid)
        || typeof file.bytes !== 'number' || !Number.isSafeInteger(file.bytes) || file.bytes < 0) {
        return null;
    }

    return { filename: fileNameOf(file.filename) ?? 'file', type: mediaTypeOf(file.type), bytes: file.bytes, cid: file.cid };
}

// Whether a string has the shape of a DID. One from a request or from a
// stranger's document is asked of the node only where it has: the node's
// client puts it in the path of its request, where anything else would name
// something other than a DID.
export const isDid = (did: string): boolean => /^did:[a-z0-9]+:[A-Za-z0-9._%-]{1,200}$/.test(did);

/**
 * The grant a new object of `kind` goes under: the earliest of `live` on the
 * registry `preferred` names for the kind whose scope allows the kind, and
 * otherwise the earliest whose scope allows it. Undefined where none allows it.
 */
export function grantForKind(live: UsableGrant[], kind: string, preferred: Partial<Record<string, string>>): UsableGrant | undefined {
    return live.find(each => each.registry === preferred[kind] && allows(each, kind))
        ?? live.find(each => allows(each, kind));
}

export function createMemepoolApp(options: MemepoolOptions): express.Express {
    const app = express();
    const failures = options.failures ?? new FailureLog();
    const now = options.now ?? Date.now;

    // Each request answered with a server error is kept for the admin page by
    // its route pattern, so no DID from the path is kept.
    app.use((req, res, next) => {
        res.on('finish', () => {
            if (res.statusCode >= 500) {
                const pattern = req.route?.path;
                const route = pattern === undefined ? '/:unrouted' : `${String(res.locals.base ?? '')}${Array.isArray(pattern) ? pattern.join(',') : String(pattern)}`;

                failures.add({ time: new Date(now()).toISOString(), method: req.method, route, status: res.statusCode });
            }
        });
        next();
    });
    // What the pages read of the indexer and the node, passed on as it is.
    // Both are open to anyone, as the indexer and the node's reads are.
    app.use('/memeplex', indexerReads(options.reads?.indexerURL));
    app.use('/node', nodeReads(options.reads?.gatekeeperURL));
    app.use('/api/v1', createMemepoolRouter({ ...options, failures }));
    // A path under the API that is no route of it is not a page.
    app.use('/api', (_req, res) => {
        res.status(404).json({ error: 'no such route' });
    });
    if (options.pagesDir) {
        // Every answer outside the API has the pages' policy: a page replaces
        // it with one that also allows its inline scripts, and PDF.js's worker
        // runs under the policy its file is served with.
        app.use((_req, res, next) => {
            res.setHeader('Content-Security-Policy', pagePolicy());
            next();
        });
        app.use(pageRoutes({
            pagesDir: options.pagesDir, site: 'Memepool', publicURL: options.publicURL, walletURL: options.walletURL, featured: options.featured, labellers: options.labellers, feed: options.feed, previews: options.previews, isDid,
            blocked: options.blocked,
        }));
        // The pages are files a browser may keep; the page that names them is
        // asked for each time, so that a new build is picked up.
        app.use(express.static(options.pagesDir, {
            setHeaders: (res, file) => {
                res.setHeader('Cache-Control', file.endsWith('.html') ? 'no-cache' : 'public, max-age=31536000, immutable');
            },
        }));
    }
    app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
        void _next;
        const { status } = error as { status?: unknown };

        // A body that is not JSON, or is too large, is the caller's to correct.
        if (typeof status === 'number' && status >= 400 && status < 500) {
            res.status(status).json({ error: 'the request could not be read' });
            return;
        }
        console.error(error);
        res.status(500).json({ error: 'the service could not answer' });
    });

    return app;
}
