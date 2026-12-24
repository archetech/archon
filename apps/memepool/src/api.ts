import type { Passage } from './passage';
import { mentioning } from './mentions';

// The two services the pages talk to, both on the node's own host: Memepool,
// which signs the user in and publishes for them, and the Memeplex indexer,
// which is where everything read comes from.

// What a list shows of an article or paper: an excerpt from the top of its
// body, and the first embed in its body, which is shown only where it is an
// image. A collection's contents give the same for a short post, from its text.
export interface Preview {
    excerpt?: string;
    image?: { did?: string; version: string; words: string };
}

export interface Publication {
    state: 'published' | 'withdrawn' | 'pending' | 'none' | 'unsupported';
    did?: string;
    versions: { opid?: string; type: string; outcome: string; position?: { block: number; time: string } }[];
    current?: number;
    memeplex?: { kind: string; author: string; text?: string; title?: string; target?: string; [field: string]: unknown };
    // Only in an author's activity: when a mention of the author began, where
    // the publication is listed for it and it began after the creation.
    mentionedAt?: string;
    // For a publication continued across objects: the DIDs of its objects,
    // first to last, and the last, which holds the version shown and is where
    // it is changed.
    chain?: string[];
    head?: string;
    // The word tags the labellers in effect applied to the version shown, when
    // the indexer was asked with labellers.
    labels?: Label[];
    // For an article or paper whose body the indexer has read: an excerpt from
    // the top of the body as plain text, and the first embed in it, which a
    // list shows in place of a summary and as its image.
    preview?: Preview;
    // On a publication read by itself: the relations its own author stated
    // about it in other publications, newest first.
    related?: Related[];
    // In a list of what states a relation to a publication: the relations
    // this one states to it.
    stated?: { relation: Relation; targetVersion: string }[];
    // On a publication read by itself: the collections it is published in,
    // which list it and which it states it is part of.
    publishedIn?: PublishedIn[];
    // On a collection read at its latest version, once the indexer has read
    // its document: its entries, each member with its publication.
    contents?: ContentsEntry[];
    // On such a collection, the Markdown its document gives to present it,
    // where it has one. Membership and reading order still come from `contents`.
    presentation?: string;
}

// A collection a publication is published in, by its DID and title, with the
// members on either side of the publication in reading order.
export interface PublishedIn {
    did: string;
    title: string;
    previous?: string;
    // The version of `previous` its entry fixes, where it fixes one.
    previousVersion?: string;
    // The title its entry gives `previous`, where it gives one.
    previousTitle?: string;
    next?: string;
    // The version of `next` its entry fixes, where it fixes one.
    nextVersion?: string;
    // The title its entry gives `next`, where it gives one.
    nextTitle?: string;
}

// One entry of a collection's contents as the indexer gives it: a heading,
// with no `did`, or a member, with its publication where it is published (at
// the entry's `version`, where it names one), and `confirmed` where the member
// states that it is part of the collection. A member whose publication did not
// fit in one read of the contents has `omitted` in its place.
export interface ContentsEntry {
    did?: string;
    version?: string;
    title?: string;
    publication?: Publication;
    omitted?: true;
    confirmed?: true;
    entries?: ContentsEntry[];
}

// One entry of a collection's document, as the Memepool service stores it and
// is sent it: a member by DID, at `version` where it is fixed at one, or a
// heading, with a `title` and entries under it.
export interface CollectionEntry {
    did?: string;
    version?: string;
    title?: string;
    entries?: CollectionEntry[];
}

// What a collection says: its title, subtitle and summary, its entries, and
// the relations it states, such as being part of a periodical.
export interface CollectionFields {
    title: string;
    subtitle?: string;
    summary?: string;
    entries: CollectionEntry[];
    relations?: RelationEntry[];
    // Markdown that presents the collection as its author chooses. The
    // entries still decide what it holds and in what order it is read.
    text?: string;
}

// The rules a collection's document follows, which the service checks:
// entries at most this deep, this many in all, a title of at most this many
// characters, and a document of at most this many bytes.
export const COLLECTION_DEPTH = 4;
export const COLLECTION_ENTRIES = 2000;
export const ENTRY_TITLE = 300;
export const COLLECTION_BYTES = 1_000_000;

// What a post or a paper can state about one version of another object
// (`relations`): docs/plans/memeplex-1436.md, "Relations".
export const RELATIONS = ['translation-of', 'corrects', 'retracts', 'uses', 'part-of'] as const;
export type Relation = typeof RELATIONS[number];
// The most relations one version states.
export const MAX_RELATIONS = 16;

// One entry of a publication's `relations`.
export interface RelationEntry {
    relation: Relation;
    target: string;
    targetVersion: string;
}

// A relation stated about a publication by a publication of its own author:
// `did` is the publication that states it.
export interface Related {
    relation: Relation;
    did: string;
    targetVersion: string;
}

// `hides` is true when the tag is one of the labels the read named as hiding a
// publication. `passage` is the passage of the version that the label is on,
// as published: the indexer does not check it, and never marks a label on a
// passage as hiding.
// The tag object that pins a publication to its author's profile: its first
// DID, its head where it is a chain, the grant it is held under, and the
// version of the publication it names.
export interface PinRef {
    did: string;
    head?: string;
    grant?: string;
    version: string;
}

// A publication its author pinned, with the tag that pins it.
export type PinnedPublication = Publication & { pin: PinRef };

export interface Label {
    tag: string;
    author: string;
    passage?: Passage;
    hides?: true;
}

export interface Reply {
    publication: Publication;
    depth: number;
}

// What others have made of an object: who boosted it, and the tags and
// reactions put on it with who put each.
export interface Responses {
    boosts: Publication[];
    // `applied` is each object that applies the tag, which its author
    // withdraws to take the tag away, and the version of the object it was put on.
    // A tag continued across objects is named by its first object (`did`) and
    // withdrawn through its head (`head`), which is held under `grant`.
    // `passage` is the passage the tag names, as published and not checked.
    tags: { tag: string; authors: string[]; applied?: { did: string; head?: string; author: string; grant?: string; version?: string; passage?: Passage }[] }[];
    // How many published replies the object's thread holds, where it was read with them.
    replies?: number;
}

// The most objects one read of responses asks about, which the indexer takes.
export const RESPONSES_LIMIT = 100;

// The most versions one read of revisions asks for, and the most file assets
// one batch lookup asks about, which the indexer and the service take.
export const REVISIONS_LIMIT = 50;
export const FILE_ASSETS_LIMIT = 50;

// How long a publication as it is, once read, is given to every part of the
// page that asks for it again, so that one render reads it once.
export const PUBLICATION_KEPT_MS = 5_000;

// How many times a read refused with 429 is sent again, each after the time
// the node said its limit resets.
export const READ_RETRIES = 5;

// The most pins one read of the indexer's `/pinned` lists.
export const PINS_LIMIT = 500;

// Who is signed in: with a grant to publish under, or with the link that asks
// for one and any grants made and not yet anchored.
export interface Me {
    did: string;
    grant?: string;
    // Other grants of theirs that are in force.
    others?: string[];
    // What their grants let the service publish. Absent means every core kind.
    actions?: string[];
    registry?: string;
    // Each grant in force as it is: what it allows where it is narrowed, the
    // registry it is on, when it expires where it does, and the actions an
    // earlier scope of it allowed that it no longer does.
    held?: { did: string; registry: string; actions?: string[]; expiresAt?: string; narrowed?: string[] }[];
    link?: string;
    pending?: string[];
    // With no grant in force, the one of theirs that ended last: how, and when.
    ended?: { did: string; registry: string; how: 'expired' | 'ended'; at: string };
    // Why the service can ask for no grant, when it cannot.
    unavailable?: string;
    // Whether the user is one of the site's admins.
    admin?: true;
    // The registry the site prefers for each kind of object, where it prefers one.
    preferred?: Record<string, string>;
    // For a user with a grant: the grant a new object of each kind goes under,
    // by DID. A kind none of their grants allows is left out.
    kinds?: Record<string, string>;
    // For a user with a grant: the preferred registries they have no grant on,
    // with a request for grants on those, and those whose grant waits to be anchored.
    missing?: { registries: string[]; link: string };
    awaiting?: string[];
}

// The registry the admin prefers for each kind of object: the kinds, the
// registries the node supports, and the choice, which may name a registry the
// node no longer supports.
export interface AdminRegistries {
    kinds: string[];
    registries: string[];
    chosen: Record<string, string>;
}

// What the admin page shows of the service: its DID, the registries it can
// publish on now, its version, whether the indexer has read every DID once,
// and the requests it answered with a server error since it started, newest first.
export interface AdminStatus {
    did: string;
    registries: string[];
    version: { version: string; commit: string };
    indexer: 'none' | 'ready' | 'reading' | 'unreachable';
    failures: { time: string; method: string; route: string; status: number }[];
}

// The values the site runs with, each from an environment variable read at start.
export interface AdminSettings {
    feed: string;
    featured: string[];
    labellers: string[];
    blocklists: string[];
    publicURL: string;
    walletURL: string;
}

// How much the site is used: the users with a settings vault, the images and
// files stored in the last hour against the hourly limit for each user, and the
// size of the service's encrypted wallet.
export interface AdminUse {
    vaults: number;
    uploads: { stored: number; users: number; atLimit: number; perUser: number };
    wallet: { bytes: number; aliases: number };
}

// One signed-in session. `current` marks the admin's own.
export interface AdminSession {
    id: string;
    did: string;
    started: string;
    used: string;
    current: boolean;
}

// The site's block lists: the one the service owns, which it can change, and
// whether the site applies it yet; and the other configured lists, with their owners.
export interface AdminBlocklists {
    site: { did: string; applied: boolean; members: { did: string; kind: 'agent' | 'asset' | 'unknown' }[] } | null;
    others: { did: string; owner?: string; members?: number; error?: string }[];
}

// The admin routes of the Memepool service, which answer only an admin.
export interface AdminApi {
    status(): Promise<AdminStatus>;
    settings(): Promise<AdminSettings>;
    use(): Promise<AdminUse>;
    sessions(): Promise<AdminSession[]>;
    // Ends a session. `self` says it was the admin's own, who is then signed out.
    endSession(id: string): Promise<{ self: boolean }>;
    blocklists(): Promise<AdminBlocklists>;
    registries(): Promise<AdminRegistries>;
    // Replaces the choice; a kind left out has no preference.
    setRegistries(chosen: Record<string, string>): Promise<{ chosen: Record<string, string> }>;
    createBlocklist(): Promise<{ did: string; applied: boolean }>;
    block(did: string): Promise<void>;
    unblock(did: string): Promise<void>;
}

// A feed: what the user's timeline shows and what is hidden or labelled in
// it, as the Memepool service keeps it. Fields the pages do not know are kept
// as they are when the feed is written back.
export interface FeedDocument {
    feed: 1;
    title: string;
    follows: string[];
    hides: string[];
    labellers: string[];
    hideLabels: string[];
    // Other feeds, the user's own or published ones, whose lists are added
    // to this one's.
    includes?: string[];
    // The `feed` object this feed was last published as, which only the
    // service writes.
    published?: string;
    [field: string]: unknown;
}

// The four lists of a feed.
export interface FeedLists {
    follows: string[];
    hides: string[];
    labellers: string[];
    hideLabels: string[];
}

// A published feed as the service reads it: the attributed version of its
// object (`version`), its title and author, and the lists in its document.
// For its author, `pending` says whether a later version waits to be anchored.
export interface PublishedFeed extends FeedLists {
    did: string;
    author: string;
    title: string;
    version: string;
    pending?: boolean;
}

// One of the user's feeds as the service lists it: its title, and the version
// of its document the service has, which a write names so that it does not
// undo a change made elsewhere. Both are null where the service could not read
// the feed.
export interface ListedFeed {
    did: string;
    title: string | null;
    version: string | null;
}

// The user's feeds and the DID of the current one.
export interface FeedList {
    feeds: ListedFeed[];
    current: string | null;
}

// One feed's document and its version. Where the service gives it,
// `unavailable` lists the DIDs in its `includes`, transitively, that it could
// not apply.
export interface FeedAt {
    feed: FeedDocument;
    version: string;
    unavailable?: string[];
}

// The service refused a write of a feed because the feed changed since the
// version the write was made from. It carries the feed as the service has it.
export class FeedConflict extends Error {
    constructor(readonly feed: FeedDocument, readonly version: string) {
        super('the feed was changed elsewhere');
    }
}

// The service refused to publish a feed because its effective lists are no
// longer those the user confirmed. It carries the lists as they are now.
export class FeedChanged extends Error {
    constructor(readonly lists: FeedLists) {
        super('the feed has changed since you reviewed it');
    }
}

// Which entries of a list the user has seen, as `[did, time]`, and the time
// at or before which everything counts as seen.
export interface Seen {
    seen: [string, string][];
    cutoff?: string;
}

// The user's seen state for notifications and for the timeline.
export interface SeenState {
    notifications: Seen;
    timeline: Seen;
}

// A user's preferences as the service keeps them: a JSON object whose keys
// the pages choose.
export type Preferences = Record<string, unknown>;

// A publication the user saved to read later, by the DID the pages address it
// by, and when it was saved.
export interface Saved {
    did: string;
    at: string;
}

// One of the user's feeds that is published, and the object it is published as.
export interface PublishedOwn {
    did: string;
    published: string;
}

// The service refused to remove the user's data because some of their feeds
// are published. It carries those feeds.
export class StillPublished extends Error {
    constructor(readonly published: PublishedOwn[]) {
        super('withdraw your published feeds first');
    }
}

// Why the service did not move an object: it is on another chain than the
// destination grant (`registry`); it is a published feed, which stays at this
// site (`feed`); it is held there already (`there`); the service does not hold
// it for the user (`not-held`); it will never be published (`unpublished`);
// the move is one the rules do not allow (`refused`); or the node could not be
// read or did not take it (`failed`).
export type MoveRefusal = 'registry' | 'feed' | 'there' | 'not-held' | 'unpublished' | 'unattributed' | 'refused' | 'failed';

// Somewhere the service can move what it holds for the user: `own`, the
// user's own key, or a grant of theirs in force, to another client (`client`,
// with the address it states for itself, `site`, which nothing has confirmed)
// or to this service (`here`), for what it holds under a grant that ended. A
// grant takes only what is on its registry. `objects` are what would move
// there, and `left` what would not, with why.
export interface MoveDestination {
    to: string;
    client?: string;
    site?: string;
    registry?: string;
    here?: true;
    objects: string[];
    left: { did: string; reason: MoveRefusal }[];
}

// What the service holds for the user and where it can move it. `unlisted`
// says that the user's grants to other clients could not be read.
export interface Moves {
    held: number;
    destinations: MoveDestination[];
    unlisted?: true;
}

export interface MoveResult {
    did: string;
    moved: boolean;
    reason?: MoveRefusal;
}

// How many objects one request moves.
export const MOVE_LIMIT = 20;

export class ApiError extends Error {
    constructor(readonly status: number, message: string) {
        super(message);
    }
}

export interface Api {
    me(): Promise<Me | undefined>;
    challenge(): Promise<{ challenge: string; link: string }>;
    // What the service says of the challenge this browser asked for: still
    // waiting for a wallet, answered by an identity the user has yet to
    // confirm, or signed in.
    login(body?: { response?: string; confirm?: string }): Promise<{ waiting?: true; answered?: string; did?: string }>;
    logout(): Promise<void>;
    // Publishes an object. In a post, paper or reply, each address typed as
    // `@name@domain` or `@name` is written as a link to its DID, and those
    // DIDs are the object's `mentions` (mentions.ts); `edit` does the same.
    publish(object: Record<string, unknown>): Promise<string>;
    // Replaces one of the reader's publications with another version of it,
    // through any DID of it. Where another site, or the reader's own key,
    // holds it, the service continues it under the reader's grant to this
    // site. The DID of the object changed is given: where it is not the
    // publication's head, it is a continuation, which is what then waits.
    edit(did: string, object: Record<string, unknown>): Promise<string | void>;
    // Withdraws one of the reader's publications, as `edit` changes it.
    withdraw(did: string): Promise<string | void>;
    // Where an object the reader published through the service stands, and the
    // chain it is on: 'pending' while it waits to be anchored, 'none' when it
    // never will be. A continuation that will not count says why (`continuation`).
    // Nothing when the service cannot say.
    state(did: string): Promise<{ state: Publication['state']; registry?: string; continuation?: string } | undefined>;
    // The object a change to one of the reader's publications would be made
    // to now: a continuation the service made that waits, in any browser, or
    // else the publication's head. Nothing when the service cannot say.
    target(did: string): Promise<string | undefined>;
    // What the service holds for the user, and where it can move it; with
    // `did`, of that one object.
    moves(did?: string): Promise<Moves>;
    // Moves at most MOVE_LIMIT of the objects the service holds for the user
    // to `to`, `own` or a grant's DID, and says of each whether it moved.
    move(to: string, dids: string[]): Promise<MoveResult[]>;
    // One page of a timeline, newest first, and how many publications it has in all.
    // `kinds` names the kinds wanted among posts, papers and replies: a
    // reader's timeline is posts and papers, and replies are an author's to list.
    //
    // `read` is how many publications the indexer gave, where that is more
    // than are returned: the next page starts after them.
    //
    // `titled` is of the posts among them: those that have a title, which are
    // articles, or those that have none.
    //
    // `authors` null is the user's own timeline, which only a feed has: their
    // own publications and those of the authors the feed follows. Through a
    // feed, `authors` names at most one author.
    timeline(authors: string[] | null, offset?: number, kinds?: string[], titled?: boolean): Promise<{ total: number; publications: Publication[]; read?: number }>;
    // One page of what other people did to an author's publications, newest
    // first: replies, quote posts, boosts, tags, and papers that list the
    // author as a coauthor. Ratings are not asked for.
    activity(author: string, offset?: number): Promise<{ total: number; publications: Publication[] }>;
    // The publications an author pinned to their profile, newest pin first,
    // each with the tag object that pins it.
    pinned(author: string): Promise<{ total: number; publications: PinnedPublication[] }>;
    thread(did: string): Promise<Reply[]>;
    // How each coauthor a paper lists stands towards the revision shown.
    coauthors(did: string): Promise<Coauthor[]>;
    responses(did: string): Promise<Responses>;
    // What was made of an object, with how many replies its thread holds, for
    // a list that shows it. The objects asked about at once, as a list's
    // posts are when it is shown, are read together, in one request for up
    // to `RESPONSES_LIMIT` of them. With `ahead`, the read is made now for a
    // row that will ask for it later, once what it is under has been read, and
    // the row's first ask takes that answer instead of reading again.
    listedResponses(did: string, ahead?: boolean): Promise<Responses>;
    // Gives back one read ahead that no row will ask for, so that a row shown
    // later reads anew and is not given an answer read long before.
    unlisted(did: string): void;
    // One page of the publications, by any author, that state a relation to
    // an object, newest first, each with what it states (`stated`), and how
    // many there are in all.
    relations(did: string, offset?: number): Promise<{ total: number; publications: Publication[] }>;
    // A publication as it is. One read is given to every ask for the same
    // publication, in the same way of reading, while it is in flight and for
    // `PUBLICATION_KEPT_MS` after, unless `reread` is called.
    publication(did: string): Promise<Publication | undefined>;
    // Drops the publications kept as they are and every revision kept, so
    // that the next ask reads anew, with current labels and moderation, as a
    // Refresh does.
    reread(): void;
    // While reads wait because the node refused one with 429, a promise that
    // settles when they are sent again; otherwise nothing.
    resumed(): Promise<void> | undefined;
    // A publication's neighbours when the collection `within` and the
    // collections in it are read depth first, or undefined where that walk
    // does not reach it.
    walk(did: string, within: string): Promise<PublishedIn | undefined>;
    // A publication as it was at one of its versions, which is what a response
    // to it cites. 'no-revision' when that version is not in its history: no
    // other version stands in for it.
    // A version's contents never change, so a publication found at the
    // version is kept until `reread` (which also drops it, since its labels
    // and moderation can change), for each way of reading (the
    // feed read through, at the scope `through` was given or the published
    // feed's version, or the labellers asked for). 'no-revision' and "nothing
    // the reader can be shown" are given for `PUBLICATION_KEPT_MS`, and until
    // `reread`, since the indexer may not have read the version yet. A
    // failure is not kept. The versions
    // asked for in one turn of the event loop are read together, in one
    // request for up to `REVISIONS_LIMIT` of them.
    revision(did: string, versionId: string): Promise<Publication | 'no-revision' | undefined>;
    // The DID a version belongs to, read from the node, which resolves the
    // version alone. Nothing where the node answers that it has no such
    // version in an accepted history. Throws where the node cannot be read.
    owner(versionId: string): Promise<string | undefined>;
    // The body of an article, read from the node by the CID its entry gives,
    // or nothing when the node has none.
    content(cid: string): Promise<string | undefined>;
    // The same body as its bytes, which is what a passage's offsets count.
    body(cid: string): Promise<Uint8Array | undefined>;
    // An object as the node has it, which is its last version whether or not
    // its chain has anchored that one: what an edit that waits says. Nothing
    // when the node cannot say.
    unanchored(did: string): Promise<{ versionId: string; memeplex: NonNullable<Publication['memeplex']> } | undefined>;
    // The DID that a version belongs to, resolved at that version, as the node
    // gives it: the document a wallet or another node reads. A version of a
    // continuation is resolved as the continuation's, whichever DID of its
    // chain the pages show. Nothing when the node does not answer with one.
    resolution(versionId: string): Promise<unknown>;
    // The address of an identity's avatar, which answers 404 when it has none.
    avatar(did: string): string;
    // The address of an image asset at a version, which answers 404 for what
    // is not an image the service serves.
    image(did: string, versionId: string): string;
    // Has the service store an image and make an asset of it, and gives the
    // asset's DID and the version to embed it at.
    upload(image: Blob): Promise<{ did: string; versionId: string }>;
    // Has the service store a file to embed and make a file asset of it,
    // under the name and type given, and gives the asset's DID and the version
    // to embed it at, with what the service stored as its name and type.
    attach(file: Blob, filename: string, type: string): Promise<AttachedFile>;
    // What a file asset embedded in text is at a version, as the service
    // describes it, or nothing where the DID at that version is no file asset
    // the service describes, such as an image asset. A file and "no file
    // asset" are kept for the life of the page and asked of the service once.
    // The lookups asked for in one turn of the event loop are made together,
    // in one request for up to `FILE_ASSETS_LIMIT` of them.
    fileAsset(did: string, versionId: string): Promise<EmbeddedFile | undefined>;
    // Has the service store a paper's PDF or its source, and gives the
    // reference a paper of the reader's then carries.
    file(kind: 'pdf' | 'source', file: Blob): Promise<FileRef>;
    // The address a file is downloaded from the node at, under a name.
    download(file: FileRef, name: string): string;
    // The address a recording is played from: the node's stream of the file,
    // as the type from `RECORDING_TYPES` that the file's type is, and with no
    // name, so that the node serves it inline. Nothing for a file whose type
    // is not in the list.
    play(file: FileRef): string | undefined;
    // The address a PDF is read from to be shown in the page: the node's
    // stream of the file, as bytes of no stated kind and with no name. Nothing
    // for a file whose type is not `application/pdf`.
    view(file: FileRef): string | undefined;
    // What an identity says of itself: the name it gives itself, which is a
    // claim, and the address its domain confirms is its own.
    identity(did: string): Promise<Person>;
    // The site a client's DID states, where that site confirms to the service
    // that it is that client; nothing where none is stated or it does not
    // confirm. Only an `https:` address is given, and `here` where it is
    // this site.
    site(did: string): Promise<{ site: string; here: boolean } | undefined>;
    // The client that made a version of a Memeplex object: the controller of
    // the DID at that version, where the version names a grant. Nothing for a
    // version made under the author's own key, or where the node does not
    // answer.
    clientAt(versionId: string): Promise<string | undefined>;
    // The DID an address (name@domain, or a name at the site's own domain)
    // belongs to, as the address's domain says, or nothing when it gives none.
    // For a signed-in user.
    addressOwner(address: string): Promise<string | undefined>;
    // An invoice to zap the author `did` for `amount` sats, with the reader's
    // note, and a link to `publication` where the zap is for one. Open to a
    // visitor.
    zap(did: string, amount: number, note: string, publication?: string): Promise<ZapInvoice>;
    // The same services, with every read of publications from the indexer
    // (timeline, activity, pinned, thread, publication, revision and relations) asking for the
    // labels these DIDs applied, with those in `hideLabels` marked. With no
    // labellers, nothing is asked for.
    labelledBy(labellers: string[], hideLabels?: string[]): Api;
    // The same services, with every read the Memepool service offers through
    // a feed (timeline, activity, pinned, thread, publication, revision,
    // responses and relations) made through the user's feed with this DID. The service
    // applies the feed's lists, so the reads carry no lists of their own.
    // `scope` names what the feed's lists are made of, such as the versions
    // of the user's feeds: what is kept of revisions read through the feed is
    // kept for one scope, so a change to the lists reads them anew.
    through(feed: string, scope?: string): Api;
    // The user's feeds, by title, and which one is current.
    feeds(): Promise<FeedList>;
    // One of the user's feeds, with its document.
    feed(did: string): Promise<FeedAt>;
    // Creates a feed and gives its DID and version.
    createFeed(feed: FeedDocument): Promise<{ did: string; version?: string }>;
    // Replaces one of the user's feeds, made from the version given, and
    // gives the new version. Throws FeedConflict where the feed has changed
    // since that version.
    saveFeed(did: string, feed: FeedDocument, version?: string | null): Promise<string | undefined>;
    // Deletes one of the user's feeds. The service refuses to delete the last.
    deleteFeed(did: string): Promise<void>;
    // Makes one of the user's feeds current.
    chooseFeed(did: string): Promise<void>;
    // Publishes one of the user's feeds, or publishes it again, with the lists
    // the user confirmed, and gives the DID of the published feed with the
    // user's feed as it then is. Throws FeedChanged where the feed's lists are
    // no longer those.
    publishFeed(did: string, lists: FeedLists): Promise<FeedAt & { did: string }>;
    // Withdraws the published feed of one of the user's feeds, and gives the
    // user's feed as it then is.
    withdrawFeed(did: string): Promise<FeedAt>;
    // A published feed, or nothing where there is none to read through.
    published(did: string): Promise<PublishedFeed | undefined>;
    // One page of the feeds an author has published, newest first.
    feedsBy(author: string, offset?: number): Promise<{ total: number; publications: Publication[] }>;
    // One page of the collections an author has published, newest first.
    collectionsBy(author: string, offset?: number): Promise<{ total: number; publications: Publication[] }>;
    // Publishes a collection, which the service builds the document of, and
    // gives its DID and the version made.
    publishCollection(collection: CollectionFields): Promise<{ did: string; version?: string }>;
    // Replaces one of the reader's collections, through any DID of it, as
    // `edit` replaces a publication, and gives the object changed and the
    // version made.
    editCollection(did: string, collection: CollectionFields): Promise<{ did?: string; version?: string }>;
    // Withdraws one of the reader's collections, as `withdraw` withdraws a publication.
    withdrawCollection(did: string): Promise<string | void>;
    // The entries of one of the reader's collections as the service stores
    // them, at the object that a change would be made to, which is named.
    collectionEntries(did: string): Promise<{ did: string; entries: CollectionEntry[]; text?: string }>;
    // The user's preferences as the service keeps them.
    preferences(): Promise<Preferences>;
    // Merges changed preferences into the user's stored ones, a key given as
    // null removing it, and gives the preferences as they then are.
    setPreferences(changes: Preferences): Promise<Preferences>;
    // The publications the user saved, newest first.
    saved(): Promise<Saved[]>;
    // Saves a publication for the user, or removes it, and gives what is then saved.
    setSaved(did: string, on: boolean): Promise<Saved[]>;
    // Removes everything the service keeps for the user, which also signs them
    // out. Throws StillPublished while any of their feeds is published.
    removeSettings(): Promise<void>;
    // The user's seen state as the service keeps it.
    seen(): Promise<SeenState>;
    // Adds to the user's seen state at the service and gives the state as it
    // then is. `leaving` sends it so that it is still sent as the page closes.
    addSeen(added: Partial<SeenState>, leaving?: boolean): Promise<SeenState>;
    // One page of the posts and papers that have a word beginning with each
    // word of `q` in the title, subtitle, summary, text, own tags or body of
    // their version shown; of those whose own tags include `tag`, or to which
    // a labeller read with applied it as a label; and of everything
    // published, each newest first by creation, as a timeline is. They are read as the
    // timeline is, through the feed or with the labellers.
    search(q: string, offset?: number): Promise<{ total: number; publications: Publication[] }>;
    tagged(tag: string, offset?: number): Promise<{ total: number; publications: Publication[] }>;
    recent(offset?: number): Promise<{ total: number; publications: Publication[] }>;
    // One page of the authors whose claimed name matches every word of `q`.
    authors(q: string, offset?: number): Promise<{ total: number; authors: FoundAuthor[] }>;
    // The admin page's reads and changes.
    admin: AdminApi;
}

// A coauthor a paper lists, and whether they have said so themselves: of the
// revision shown, of an earlier one, or not at all. A paper's publisher lists
// its authors, which is the publisher's claim until each confirms it.
export interface Coauthor {
    did: string;
    status: 'confirmed' | 'confirmed-other' | 'listed';
}

// A file a paper refers to: where it is on IPFS, what it is and how large.
export interface FileRef {
    cid: string;
    type: string;
    bytes: number;
}

// A file asset embedded in text: its name and type, which are its owner's
// claims, its size and where it is on IPFS.
export interface EmbeddedFile extends FileRef {
    filename: string;
}

// The types of audio and video that the pages play. Audio and video elements
// run no script, and each of these is a format that browsers play. A file
// asset of any other type is offered only as a download.
export const RECORDING_TYPES = [
    'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/opus', 'audio/webm', 'audio/wav', 'video/mp4', 'video/webm',
] as const;

export type RecordingType = typeof RECORDING_TYPES[number];

// The entry of the list that a file's type is, in lower case and with no
// parameters, or nothing for a type that is not in the list. What is returned
// is the list's own string, so a type that is played is always one of them.
export function recordingType(type: string): RecordingType | undefined {
    const named = type.trim().toLowerCase();

    return RECORDING_TYPES.find(each => each === named);
}

// Whether a file's type, in lower case and with no parameters, is a PDF.
export const isPdf = (type: string) => type.split(';')[0].trim().toLowerCase() === 'application/pdf';

// What the service answers when it has stored a file to embed: the asset's
// DID and the version to embed, with the name and type it stored. It gives no
// CID, so it is no file to download.
export interface AttachedFile {
    did: string;
    versionId: string;
    filename: string;
    type: string;
    bytes: number;
}

// An author found by name: the name it gives itself, which is a claim and
// no proof of who it is, how many posts, papers and replies it has published,
// and when the latest was anchored.
export interface FoundAuthor {
    did: string;
    name: string;
    publications: number;
    latest: string;
}

export interface Person {
    name?: string;
    address?: string;
    // Whether a reader can zap them on this site: an agent that publishes a
    // Lightning service, on a site that offers zaps.
    lightning?: true;
}

// An invoice a reader pays from their own Lightning wallet to zap an author:
// for `amount` sats, with `memo` as its description, payable until `expires`.
export interface ZapInvoice {
    bolt11: string;
    amount: number;
    memo: string;
    expires: string;
}

// The most bytes of a body the pages read, which the node is asked to hold to.
export const BODY_LIMIT = 1_000_000;

// How many bodies one Api keeps once read.
const BODIES_KEPT = 4;

// A file asset lookup that found nothing to keep: a 404, or an answer that
// is not a file asset's description.
class NotKept extends Error {}

type Revision = Publication | 'no-revision' | undefined;

// A revision kept, with when it stops being given, and whether it has been read.
interface RevisionKept {
    found: Promise<Revision>;
    until: number;
    settled: boolean;
}

// The answer to one entry of a batch read: what the single read would have
// answered.
interface Entry {
    did: string;
    versionId: string;
    status: number;
    body: unknown;
}

// Asks for what is asked for in one turn of the event loop together: each key
// once, in requests of at most `limit` keys, which `send` makes and answers
// with an entry for each key. A request that fails rejects every ask in it.
class Batch {
    private waiting = new Map<string, { asked: [string, string]; resolve: (entry: Entry) => void; reject: (error: unknown) => void }[]>();

    constructor(private readonly send: (keys: [string, string][]) => Promise<Entry[]>, private readonly limit: number) {}

    ask(did: string, versionId: string): Promise<Entry> {
        return new Promise((resolve, reject) => {
            const key = JSON.stringify([did, versionId]);
            const waiting = this.waiting.get(key) ?? [];

            waiting.push({ asked: [did, versionId], resolve, reject });
            this.waiting.set(key, waiting);
            if (this.waiting.size === 1 && waiting.length === 1) {
                setTimeout(() => this.flush());
            }
        });
    }

    private flush() {
        const asked = [...this.waiting];

        this.waiting.clear();
        for (let at = 0; at < asked.length; at += this.limit) {
            const part = asked.slice(at, at + this.limit);
            const keys = part.map(([, waiting]) => waiting[0].asked);

            this.send(keys).then(
                entries => part.forEach(([, waiting], index) => {
                    const entry = Array.isArray(entries) ? entries[index] : undefined;
                    const [did, versionId] = waiting[0].asked;

                    // Each entry has to be of the version asked for, in the order asked.
                    if (entry && entry.did === did && entry.versionId === versionId) {
                        waiting.forEach(each => each.resolve(entry));
                    }
                    else {
                        waiting.forEach(each => each.reject(new Error('the answer has no entry for that version')));
                    }
                }),
                (error: unknown) => part.forEach(([, waiting]) => waiting.forEach(each => each.reject(error))),
            );
        }
    }
}

// What the pages keep for the life of the page, shared by every Api that
// `labelledBy` and `through` make: the DID each version belongs to, what each
// DID at a version is as a file asset and as a publication, the publications
// read lately, the batches asks are gathered into, and how long reads wait
// after the node refused one with 429.
interface PageKept {
    owners: Map<string, string>;
    // By DID and version: a file, or null for what is no file asset. A lookup
    // still in flight is kept too, so that every embed of one asks once.
    files: Map<string, Promise<EmbeddedFile | null>>;
    // By the way of reading, then by DID and version, with when the answer
    // stops being given: until `reread` for a publication found at the
    // version, and `PUBLICATION_KEPT_MS` after it was read for any other
    // answer, since the indexer may not have read the version yet. A read
    // still in flight is kept too.
    revisions: Map<string, Map<string, RevisionKept>>;
    // The version of each published feed that `published` last read, which
    // is the scope of a read through that feed: a new version of its lists
    // starts a fresh set of revisions.
    versions: Map<string, string>;
    // By the way of reading and DID, with when the answer stops being given.
    publications: Map<string, { reading: Promise<Publication | undefined>; until: number }>;
    // Batches of revisions by the way of reading, and the batch of file assets.
    batches: Map<string, Batch>;
    // When reads are sent again, after a 429; 0 when they are not waiting.
    paused: { until: number };
}

// How many ways of reading the revisions are kept for: the reader's feed, at
// its last scopes, and the published feeds opened.
const READERS_KEPT = 4;

export const pageKept = (): PageKept => ({
    owners: new Map(), files: new Map(), revisions: new Map(), versions: new Map(), publications: new Map(), batches: new Map(), paused: { until: 0 },
});

// When reads may be sent again after a 429: the `resetAt` the node gives, in
// seconds, or its `Retry-After`, or a few seconds where it gives neither.
async function resetOf(response: Response): Promise<number> {
    const body = await response.clone().json().catch(() => undefined) as { resetAt?: unknown } | undefined;
    const after = Number(response.headers?.get?.('Retry-After'));

    if (typeof body?.resetAt === 'number' && Number.isFinite(body.resetAt)) {
        return body.resetAt * 1000;
    }

    return Date.now() + (Number.isFinite(after) && after > 0 ? after * 1000 : 5_000);
}

export function createApi(
    bases: { memepool: string; memeplex: string; node?: string },
    fetcher: typeof fetch = (...args) => fetch(...args),
    labellers: string[] = [],
    hideLabels: string[] = [],
    feed?: string,
    // What is found of versions, kept while the page is open and shared with
    // the Api instances that `labelledBy` and `through` make. A version's
    // contents never change, so neither does what is found of them.
    kept: PageKept = pageKept(),
    // What the feed's lists are made of (`through`). Without one, a published
    // feed's is the version `published` last read of it.
    scope = '',
): Api {
    const { owners, files, revisions, versions, publications, batches, paused } = kept;
    // The way this Api reads publications, which what is kept of them is kept for.
    const readerKey = () => (feed ? `feed ${feed} ${scope || versions.get(feed) || ''}` : `labels ${labellers.join(',')} ${hideLabels.join(',')}`);
    // The bodies read last, by CID, so that what shows a body and what checks
    // passages against it read it once. A CID names one body for good.
    const bodies = new Map<string, Promise<Uint8Array | undefined>>();
    // The `labellers` and `hideLabels` query parameters, added to an indexer read's query.
    const labelling = (query: URLSearchParams) => {
        if (labellers.length > 0) {
            query.set('labellers', labellers.join(','));
            if (hideLabels.length > 0) {
                query.set('hideLabels', hideLabels.join(','));
            }
        }

        return query;
    };
    const querying = (query: URLSearchParams) => (String(query) ? `?${query}` : '');
    // While the node refuses reads, they wait until it said its limit resets.
    // A later 429 can put the time off while a read waits, so the time is
    // looked at again on waking.
    const resumed = (): Promise<void> | undefined => {
        const waitOut = async (): Promise<void> => {
            for (let wait = paused.until - Date.now(); wait > 0; wait = paused.until - Date.now()) {
                await new Promise(done => setTimeout(done, wait));
            }
        };

        return paused.until > Date.now() ? waitOut() : undefined;
    };
    // A read waits while reads are paused. One refused with 429 pauses every
    // read until the time the node gives, and is sent again then, so that what
    // is shown waits instead of failing. A change is sent at once and its
    // refusal given to the caller.
    const call = async (base: string, path: string, init?: RequestInit): Promise<Response> => {
        const send = () => fetcher(`${base}/api/v1${path}`, {
            credentials: 'same-origin',
            ...init,
            headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
        });

        if (init?.method !== undefined && init.method !== 'GET') {
            return send();
        }
        for (let tries = 0; ; tries += 1) {
            await resumed();

            const response = await send();

            if (response.status !== 429 || tries >= READ_RETRIES) {
                return response;
            }
            paused.until = Math.max(paused.until, await resetOf(response));
        }
    };
    const failure = async (response: Response): Promise<ApiError> => {
        let message = `the service answered ${response.status}`;

        try {
            message = (await response.json()).error ?? message;
        }
        catch {
            // The answer had no JSON to say more.
        }

        return new ApiError(response.status, message);
    };
    const json = async (response: Response) => {
        if (!response.ok) {
            throw await failure(response);
        }

        return response.json();
    };
    // A change drops the publications kept as they are, which it may have changed.
    const post = (path: string, body?: unknown, method = 'POST') => {
        publications.clear();
        return call(bases.memepool, path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    };
    // Where a read goes, and the query it carries: through the feed to the
    // Memepool service, which adds the feed's lists, or to the indexer with
    // the labellers asked for.
    const reader = feed ? bases.memepool : bases.memeplex;
    const reading = (query: URLSearchParams) => {
        if (feed) {
            query.set('feed', feed);
            return query;
        }

        return labelling(query);
    };

    // The revisions asked for in this way of reading, read together.
    const revisionBatch = (): Batch => {
        const key = `revisions ${readerKey()}`;
        let batch = batches.get(key);

        if (!batch) {
            batch = new Batch(async keys => {
                const query = reading(new URLSearchParams());

                keys.forEach(([did, versionId]) => {
                    query.append('did', did);
                    query.append('versionId', versionId);
                });

                return json(await call(reader, `/revisions?${query}`));
            }, REVISIONS_LIMIT);
            batches.set(key, batch);
        }

        return batch;
    };
    // The file assets asked about, by any Api of the page, looked up together.
    const fileBatch = (): Batch => {
        let batch = batches.get('files');

        if (!batch) {
            batch = new Batch(async keys => {
                const query = new URLSearchParams();

                keys.forEach(([did, versionId]) => {
                    query.append('did', did);
                    query.append('versionId', versionId);
                });

                return json(await call(bases.memepool, `/file-assets?${query}`));
            }, FILE_ASSETS_LIMIT);
            batches.set('files', batch);
        }

        return batch;
    };
    // The revisions kept for this way of reading. Those of the ways of
    // reading used least lately are dropped.
    const revisionsKept = (): Map<string, RevisionKept> => {
        const key = readerKey();
        let kept = revisions.get(key);

        if (kept) {
            revisions.delete(key);
        }
        else {
            kept = new Map();
        }
        revisions.set(key, kept);
        while (revisions.size > READERS_KEPT) {
            revisions.delete(revisions.keys().next().value!);
        }

        return kept;
    };

    // The objects whose responses were asked for and not yet read, each with
    // who asked. They are read together once what is being shown has asked.
    const listing = new Map<string, { resolve: (responses: Responses) => void; reject: (error: unknown) => void }[]>();
    // The reads made ahead for rows that have not asked yet, by DID.
    // Each is taken by as many asks as there were reads ahead (`left`).
    const readAhead = new Map<string, { reading: Promise<Responses>; left: number }>();
    const readListed = () => {
        const asked = [...listing];

        listing.clear();
        for (let at = 0; at < asked.length; at += RESPONSES_LIMIT) {
            const part = asked.slice(at, at + RESPONSES_LIMIT);
            // A feed's hidden authors are applied by the service; the indexer, asked directly, has none to apply.
            const query = feed ? reading(new URLSearchParams()) : new URLSearchParams();

            part.forEach(([did]) => query.append('did', did));
            call(reader, `/responses?${query}`).then(json).then(
                (answer: Record<string, Responses | undefined>) => part.forEach(([did, waiting]) => {
                    const found = answer[did] ?? { boosts: [], tags: [], replies: 0 };

                    waiting.forEach(each => each.resolve(found));
                }),
                (error: unknown) => part.forEach(([, waiting]) => waiting.forEach(each => each.reject(error))),
            );
        }
    };

    // The DID an address belongs to, as the service finds out from its domain.
    // A name without a domain is at the site's own.
    const addressOwner = async (address: string): Promise<string | undefined> => {
        const response = await call(bases.memepool, `/addresses/${encodeURIComponent(address)}`);

        // Only a 404 says the address has no DID. Any other failure is a lookup that did not happen.
        if (response.status === 404) {
            return undefined;
        }
        if (!response.ok) {
            throw await failure(response);
        }

        const { did } = await response.json() as { did?: unknown };

        return typeof did === 'string' && /^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$/.test(did) ? did : undefined;
    };

    const admin: AdminApi = {
        status: async () => json(await call(bases.memepool, '/admin/status')),
        settings: async () => json(await call(bases.memepool, '/admin/settings')),
        use: async () => json(await call(bases.memepool, '/admin/use')),
        sessions: async () => json(await call(bases.memepool, '/admin/sessions')),
        endSession: async id => json(await post(`/admin/sessions/${encodeURIComponent(id)}`, undefined, 'DELETE')),
        blocklists: async () => json(await call(bases.memepool, '/admin/blocklists')),
        registries: async () => json(await call(bases.memepool, '/admin/registries')),
        setRegistries: async chosen => json(await post('/admin/registries', { chosen }, 'PUT')),
        createBlocklist: async () => json(await post('/admin/blocklist')),
        async block(did) {
            await json(await post('/admin/blocklist/members', { did }));
        },
        async unblock(did) {
            await json(await post(`/admin/blocklist/members/${encodeURIComponent(did)}`, undefined, 'DELETE'));
        },
    };

    return {
        admin,
        async me() {
            const response = await call(bases.memepool, '/me');

            return response.status === 401 ? undefined : json(response);
        },
        challenge: async () => json(await call(bases.memepool, '/challenge')),
        login: async body => json(await post('/login', body)),
        async logout() {
            await json(await post('/logout'));
        },
        publish: async object => (await json(await post('/objects', await mentioning(object, addressOwner)))).did,
        edit: async (did, object) => changedIn(await json(await post(`/objects/${encodeURIComponent(did)}`, await mentioning(object, addressOwner), 'PUT'))),
        withdraw: async did => changedIn(await json(await post(`/objects/${encodeURIComponent(did)}`, undefined, 'DELETE'))),
        moves: async did => json(await call(bases.memepool, did ? `/moves?${new URLSearchParams({ did })}` : '/moves')),
        move: async (to, dids) => (await json(await post('/moves', { to, dids }))).results,
        async upload(image) {
            // Sent as bytes of no stated kind: the service says what an image
            // is from the bytes, and the node's proxy passes on no other body whole.
            const response = await fetcher(`${bases.memepool}/api/v1/images`, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/octet-stream' },
                body: image,
            });

            return json(response);
        },
        async attach(file, filename, type) {
            const response = await fetcher(`${bases.memepool}/api/v1/file-assets?${new URLSearchParams({ filename, type })}`, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/octet-stream' },
                body: file,
            });

            return json(response);
        },
        // The service answers null for what the node resolved at that version
        // and is no file asset, such as an image asset, and 404 for what it
        // cannot answer yet. A file and null are kept for the life of the
        // page; a 404, a malformed answer and a failure are not, so the next
        // lookup asks again.
        async fileAsset(did, versionId) {
            const key = `${did} ${versionId}`;
            let found = files.get(key);

            if (!found) {
                const lookup = fileBatch().ask(did, versionId).then(({ status, body }) => {
                    if (status !== 200) {
                        throw new NotKept();
                    }

                    const file = body as { filename?: unknown; type?: unknown; bytes?: unknown; cid?: unknown } | null;

                    if (file === null) {
                        return null;
                    }
                    if (typeof file.filename === 'string' && typeof file.type === 'string' && typeof file.bytes === 'number'
                        && typeof file.cid === 'string' && /^[A-Za-z0-9]{1,128}$/.test(file.cid)) {
                        return { filename: file.filename, type: file.type, bytes: file.bytes, cid: file.cid };
                    }
                    throw new NotKept();
                });
                files.set(key, lookup);
                lookup.catch(() => {
                    if (files.get(key) === lookup) {
                        files.delete(key);
                    }
                });
                found = lookup;
            }

            try {
                return await found ?? undefined;
            }
            catch (error) {
                if (error instanceof NotKept) {
                    return undefined;
                }
                throw error;
            }
        },
        async file(kind, file) {
            const response = await fetcher(`${bases.memepool}/api/v1/files?kind=${kind}`, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/octet-stream' },
                body: file,
            });

            return json(response);
        },
        // The node gives what is on IPFS as a download, under the name asked
        // for. It is asked for as bytes of no stated kind, so that a browser
        // saves it and shows nothing of a stranger's file.
        download: (file, name) => `${bases.node ?? ''}/api/v1/ipfs/stream/${encodeURIComponent(file.cid)}?filename=${encodeURIComponent(name)}&type=application%2Foctet-stream`,
        play(file) {
            const type = recordingType(file.type);

            return type && `${bases.node ?? ''}/api/v1/ipfs/stream/${encodeURIComponent(file.cid)}?${new URLSearchParams({ type })}`;
        },
        // PDF.js reads the bytes, so they are asked for as bytes, and never as a document.
        view: file => (isPdf(file.type) ? `${bases.node ?? ''}/api/v1/ipfs/stream/${encodeURIComponent(file.cid)}?type=application%2Foctet-stream` : undefined),
        async state(did) {
            const response = await call(bases.memepool, `/objects/${encodeURIComponent(did)}/state`).catch(() => undefined);

            return response?.ok ? response.json() : undefined;
        },
        async target(did) {
            const response = await call(bases.memepool, `/objects/${encodeURIComponent(did)}/target`).catch(() => undefined);

            return response?.ok ? changedIn(await response.json().catch(() => undefined)) : undefined;
        },
        async timeline(authors, offset = 0, kinds, titled) {
            if (feed && authors && authors.length > 1) {
                throw new Error('a timeline through a feed is of one author or of the user');
            }
            if (authors ? authors.length === 0 : !feed) {
                return { total: 0, publications: [] };
            }

            const query = new URLSearchParams((authors ?? []).map(author => ['author', author]));

            for (const kind of kinds ?? []) {
                query.append('kind', kind);
            }
            if (titled !== undefined) {
                query.set('titled', String(titled));
            }
            if (offset > 0) {
                query.set('offset', String(offset));
            }

            const page = await json(await call(reader, `/timeline?${reading(query)}`)) as { total: number; publications: Publication[] };

            // An indexer that does not know the question gives every kind, and
            // posts with a title or none alike. What it gave is still what the
            // next page comes after.
            const article = (each: Publication) => typeof each.memeplex?.title === 'string' && each.memeplex.title.trim() !== '';
            const wanted = (each: Publication) => (!kinds || kinds.includes(String(each.memeplex?.kind)))
                && (titled === undefined || each.memeplex?.kind !== 'post' || article(each) === titled);

            return kinds || titled !== undefined
                ? { ...page, publications: page.publications.filter(wanted), read: page.publications.length }
                : page;
        },
        async activity(author, offset = 0) {
            const query = new URLSearchParams([['author', author], ...['reply', 'post', 'tag', 'paper'].map(kind => ['kind', kind])]);

            if (offset > 0) {
                query.set('offset', String(offset));
            }

            return json(await call(reader, `/activity?${reading(query)}`));
        },
        // Memepool keeps one pin, but another client may keep many, so the
        // largest page the indexer gives is asked for.
        pinned: async author => json(await call(reader, `/pinned?${reading(new URLSearchParams([['author', author], ['limit', String(PINS_LIMIT)]]))}`)),
        thread: async did => json(await call(reader, `/threads/${encodeURIComponent(did)}${querying(reading(new URLSearchParams()))}`)),
        async coauthors(did) {
            return json(await call(bases.memeplex, `/coauthors/${encodeURIComponent(did)}`));
        },
        async responses(did) {
            const [boosts, tags] = await Promise.all(['boosts', 'tags'].map(
                async view => json(await call(reader, `/${view}/${encodeURIComponent(did)}${querying(feed ? reading(new URLSearchParams()) : new URLSearchParams())}`)),
            ));

            return { boosts, tags };
        },
        listedResponses: (did, ahead = false) => {
            const early = readAhead.get(did);

            if (early && ahead) {
                early.left += 1;
                return early.reading;
            }
            if (early) {
                early.left -= 1;
                if (early.left === 0) {
                    readAhead.delete(did);
                }
                return early.reading;
            }

            const reading = new Promise<Responses>((resolve, reject) => {
                const waiting = listing.get(did) ?? [];

                waiting.push({ resolve, reject });
                listing.set(did, waiting);
                if (listing.size === 1 && waiting.length === 1) {
                    setTimeout(readListed);
                }
            });

            if (ahead) {
                // Kept for as many rows as read ahead, and only while it is read: an answer that failed is read again when asked.
                const entry = { reading, left: 1 };

                readAhead.set(did, entry);
                reading.catch(() => readAhead.get(did) === entry && readAhead.delete(did));
            }

            return reading;
        },
        unlisted: did => {
            const early = readAhead.get(did);

            if (early) {
                early.left -= 1;
                if (early.left === 0) {
                    readAhead.delete(did);
                }
            }
        },
        relations: async (did, offset = 0) => json(await call(reader, `/relations/${encodeURIComponent(did)}${querying(reading(paging([], offset)))}`)),
        publication(did) {
            const key = `${readerKey()} ${did}`;
            const known = publications.get(key);

            if (known && known.until > Date.now()) {
                return known.reading;
            }

            const asked = (async () => {
                const response = await call(reader, `/publications/${encodeURIComponent(did)}${querying(reading(new URLSearchParams()))}`);

                return response.status === 404 ? undefined : json(response) as Promise<Publication>;
            })();
            // Given to every ask while in flight, and for a while once answered. A failure is not kept.
            const entry = { reading: asked, until: Infinity };

            for (const [other, { until }] of publications) {
                if (until <= Date.now()) {
                    publications.delete(other);
                }
            }
            publications.set(key, entry);
            asked.then(
                () => { entry.until = Date.now() + PUBLICATION_KEPT_MS; },
                () => { if (publications.get(key) === entry) publications.delete(key); },
            );

            return asked;
        },
        reread: () => {
            publications.clear();
            // A revision found is kept with the labels and moderation it was
            // read with, which can change, so a Refresh drops it too. A read
            // still in flight is left to finish.
            for (const kept of revisions.values()) {
                for (const [key, entry] of kept) {
                    if (Number.isFinite(entry.until) || entry.settled) {
                        kept.delete(key);
                    }
                }
            }
        },
        resumed,
        async walk(did, within) {
            const response = await call(reader, `/publications/${encodeURIComponent(did)}?${reading(new URLSearchParams({ in: within }))}`);

            return response.status === 404 ? undefined : (await json(response) as { walk?: PublishedIn }).walk;
        },
        revision(did, versionId) {
            const kept = revisionsKept();
            const key = `${did} ${versionId}`;
            const known = kept.get(key);

            if (known && known.until > Date.now()) {
                return known.found;
            }

            const found = revisionBatch().ask(did, versionId).then(({ status, body }): Revision => {
                if (status === 404) {
                    return (body as { reason?: unknown } | null)?.reason === 'no-revision' ? 'no-revision' : undefined;
                }
                if (status !== 200) {
                    throw new ApiError(status, (body as { error?: string } | null)?.error ?? `the service answered ${status}`);
                }

                const publication = body as Publication;

                // An answer has to be the version asked for.
                return publication.versions?.[publication.current ?? -1]?.opid === versionId ? publication : undefined;
            });

            // Kept while in flight, and for good once found. Any other answer
            // is given for a while, and a failure not at all.
            const entry: RevisionKept = { found, until: Infinity, settled: false };

            kept.set(key, entry);
            found.then(
                answer => {
                    entry.settled = true;
                    if (answer === undefined || answer === 'no-revision') {
                        entry.until = Date.now() + PUBLICATION_KEPT_MS;
                    }
                },
                () => {
                    if (kept.get(key) === entry) {
                        kept.delete(key);
                    }
                },
            );

            return found;
        },
        async owner(versionId) {
            const known = owners.get(versionId);

            if (known !== undefined) {
                return known;
            }

            const response = await fetcher(`${bases.node ?? ''}/api/v1/versions/${encodeURIComponent(versionId)}`);

            if (response.status === 404) {
                return undefined;
            }
            if (!response.ok) {
                throw new ApiError(response.status, `the node answered ${response.status}`);
            }

            const doc = await response.json() as { didDocument?: { id?: unknown }; didDocumentMetadata?: { versionId?: unknown } };
            const did = doc.didDocument?.id;

            // An answer has to be of the version asked for, and name a DID.
            if (typeof did !== 'string' || !/^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$/.test(did) || doc.didDocumentMetadata?.versionId !== versionId) {
                return undefined;
            }
            owners.set(versionId, did);

            return did;
        },
        async content(cid) {
            // The node serves what is on IPFS itself, to anyone, by its CID,
            // and reads no more of it than it is asked for.
            const response = await fetcher(`${bases.node ?? ''}/api/v1/ipfs/text/${encodeURIComponent(cid)}?limit=${BODY_LIMIT}`);

            return response.ok ? response.text() : undefined;
        },
        body(cid) {
            const known = bodies.get(cid);

            if (known) {
                return known;
            }

            const reading = fetcher(`${bases.node ?? ''}/api/v1/ipfs/data/${encodeURIComponent(cid)}?limit=${BODY_LIMIT}`)
                .then(async response => (response.ok ? new Uint8Array(await response.arrayBuffer()) : undefined));

            bodies.set(cid, reading);
            // A failure or a miss is not kept, so that the body is asked for
            // again: the node may have it later. A newer request for the same
            // CID is left in place.
            const forget = () => {
                if (bodies.get(cid) === reading) {
                    bodies.delete(cid);
                }
            };

            reading.then(read => { if (read === undefined) forget(); }, forget);
            while (bodies.size > BODIES_KEPT) {
                bodies.delete(bodies.keys().next().value!);
            }

            return reading;
        },
        async resolution(versionId) {
            const response = await fetcher(`${bases.node ?? ''}/api/v1/versions/${encodeURIComponent(versionId)}`);

            if (!response.ok) {
                return undefined;
            }

            // A version the node does not have, or that its DID's history did
            // not accept, is answered with 200 and an error in the metadata.
            const doc = await response.json() as { didResolutionMetadata?: { error?: unknown } } | null;

            return doc && typeof doc === 'object' && doc.didResolutionMetadata?.error === undefined ? doc : undefined;
        },
        async unanchored(did) {
            // The node resolves a DID to its last version, anchored or not.
            const response = await fetcher(`${bases.node ?? ''}/api/v1/did/${encodeURIComponent(did)}`);

            if (!response.ok) {
                return undefined;
            }

            const doc = await response.json() as {
                didDocumentMetadata?: { versionId?: unknown }; didDocumentData?: { memeplex?: unknown };
            };
            const versionId = doc.didDocumentMetadata?.versionId;
            const memeplex = doc.didDocumentData?.memeplex;

            // It is shown before any verifier has read it, so it is taken only
            // where what the pages show of it is what they can show.
            const shape = memeplex && typeof memeplex === 'object' && !Array.isArray(memeplex) ? memeplex as Record<string, unknown> : undefined;
            const worded = shape !== undefined
                && typeof shape.kind === 'string' && typeof shape.author === 'string'
                && ['text', 'title', 'subtitle', 'summary', 'target', 'targetVersion'].every(field => shape[field] === undefined || typeof shape[field] === 'string')
                && (shape.content === undefined || (typeof shape.content === 'object' && shape.content !== null && !Array.isArray(shape.content)));

            return typeof versionId === 'string' && worded
                ? { versionId, memeplex: shape as NonNullable<Publication['memeplex']> }
                : undefined;
        },
        avatar: did => `${bases.memepool}/api/v1/avatars/${encodeURIComponent(did)}`,
        image: (did, versionId) => `${bases.memepool}/api/v1/images/${encodeURIComponent(did)}?versionId=${encodeURIComponent(versionId)}`,
        async identity(did) {
            const response = await call(bases.memepool, `/identities/${encodeURIComponent(did)}`);

            if (!response.ok) {
                return {};
            }

            const { name, address, lightning } = await response.json() as Person;

            return {
                name: typeof name === 'string' ? name : undefined,
                address: typeof address === 'string' ? address : undefined,
                ...(lightning === true ? { lightning } : {}),
            };
        },
        async clientAt(versionId) {
            const response = await fetcher(`${bases.node ?? ''}/api/v1/versions/${encodeURIComponent(versionId)}`);

            if (!response.ok) {
                return undefined;
            }

            const doc = await response.json() as {
                didResolutionMetadata?: { error?: unknown }; didDocument?: { controller?: unknown }; didDocumentData?: { memeplex?: { grant?: unknown } };
            } | null;
            const controller = doc?.didDocument?.controller;

            return doc?.didResolutionMetadata?.error === undefined && typeof controller === 'string' && typeof doc?.didDocumentData?.memeplex?.grant === 'string'
                ? controller
                : undefined;
        },
        async site(did) {
            const response = await call(bases.memepool, `/sites/${encodeURIComponent(did)}`);

            if (!response.ok) {
                return undefined;
            }

            const { site, here } = await response.json() as { site?: unknown; here?: unknown };

            return typeof site === 'string' && site.startsWith('https://') ? { site, here: here === true } : undefined;
        },
        addressOwner,
        zap: async (did, amount, note, publication) => json(await post('/zaps', { did, amount, memo: note, ...(publication ? { publication } : {}) })),
        labelledBy: (list, hiding = []) => createApi(bases, fetcher, list, hiding, undefined, kept),
        through: (did, within = '') => createApi(bases, fetcher, [], [], did, kept, within),
        feeds: async () => json(await call(bases.memepool, '/feeds')),
        feed: async did => json(await call(bases.memepool, `/feeds/${encodeURIComponent(did)}`)),
        async createFeed(doc) {
            const { did, version } = await json(await post('/feeds', doc));

            return { did, version };
        },
        // The service's write of a feed: the document with the version it
        // was made from, and an answer that gives the new version, or 409 with
        // the feed and version it has.
        async saveFeed(did, doc, version) {
            const response = await post(`/feeds/${encodeURIComponent(did)}`, { feed: doc, version }, 'PUT');

            if (response.status === 409) {
                const current = await response.json().catch(() => undefined) as { feed?: FeedDocument; version?: string } | undefined;

                if (current?.feed && typeof current.version === 'string') {
                    throw new FeedConflict(current.feed, current.version);
                }
                throw new ApiError(409, 'the feed was changed elsewhere');
            }

            const answer = await json(response) as { version?: unknown } | null;

            return typeof answer?.version === 'string' ? answer.version : undefined;
        },
        async deleteFeed(did) {
            await json(await post(`/feeds/${encodeURIComponent(did)}`, undefined, 'DELETE'));
        },
        async chooseFeed(did) {
            await json(await post('/settings/current', { feed: did }, 'PUT'));
        },
        async publishFeed(did, lists) {
            const response = await post(`/feeds/${encodeURIComponent(did)}/publish`, lists);

            if (response.status === 409) {
                const current = await response.json().catch(() => undefined) as Partial<FeedLists> & { error?: string } | undefined;
                const all = ['follows', 'hides', 'labellers', 'hideLabels'] as const;

                if (current && all.every(list => Array.isArray(current[list]))) {
                    throw new FeedChanged({ follows: current.follows!, hides: current.hides!, labellers: current.labellers!, hideLabels: current.hideLabels! });
                }
                throw new ApiError(409, current?.error ?? 'the service answered 409');
            }

            return json(response);
        },
        withdrawFeed: async did => json(await post(`/feeds/${encodeURIComponent(did)}/publish`, undefined, 'DELETE')),
        async published(did) {
            const response = await call(bases.memepool, `/published/${encodeURIComponent(did)}`);
            const found = response.status === 404 ? undefined : await json(response) as PublishedFeed;
            const version = found?.version;

            // The version read is the scope of reads through the feed. What
            // was read through it before any version was known is taken as
            // read at the first one known.
            if (typeof version === 'string' && versions.get(did) !== version) {
                const first = !versions.has(did);
                const unscoped = revisions.get(`feed ${did} `);

                versions.set(did, version);
                if (first && unscoped && !revisions.has(`feed ${did} ${version}`)) {
                    revisions.delete(`feed ${did} `);
                    revisions.set(`feed ${did} ${version}`, unscoped);
                }
            }

            return found;
        },
        async feedsBy(author, offset = 0) {
            const query = new URLSearchParams([['author', author]]);

            if (offset > 0) {
                query.set('offset', String(offset));
            }

            return json(await call(bases.memeplex, `/feeds?${query}`));
        },
        collectionsBy: async (author, offset = 0) => json(await call(bases.memeplex, `/collections?${paging([['author', author]], offset)}`)),
        async publishCollection(collection) {
            const { did, version } = await json(await post('/collections', collection));

            return { did, ...(typeof version === 'string' ? { version } : {}) };
        },
        async editCollection(did, collection) {
            const answer = await json(await post(`/collections/${encodeURIComponent(did)}`, collection, 'PUT')) as { version?: unknown };

            return { did: changedIn(answer), ...(typeof answer?.version === 'string' ? { version: answer.version } : {}) };
        },
        withdrawCollection: async did => changedIn(await json(await post(`/collections/${encodeURIComponent(did)}`, undefined, 'DELETE'))),
        collectionEntries: async did => json(await call(bases.memepool, `/collections/${encodeURIComponent(did)}/entries`)),
        preferences: async () => json(await call(bases.memepool, '/settings/preferences')),
        setPreferences: async changes => json(await post('/settings/preferences', changes, 'PUT')),
        saved: async () => (await json(await call(bases.memepool, '/settings/saved'))).saved,
        setSaved: async (did, on) => (await json(await post(`/settings/saved/${encodeURIComponent(did)}`, undefined, on ? 'PUT' : 'DELETE'))).saved,
        async removeSettings() {
            const response = await post('/settings', undefined, 'DELETE');

            if (response.status === 409) {
                const said = await response.json().catch(() => undefined) as { published?: unknown } | undefined;

                if (Array.isArray(said?.published)) {
                    throw new StillPublished(said.published.filter((each): each is PublishedOwn =>
                        typeof each?.did === 'string' && typeof each?.published === 'string'));
                }
            }
            await json(response);
        },
        seen: async () => json(await call(bases.memepool, '/settings/seen')),
        addSeen: async (added, leaving) => json(await call(bases.memepool, '/settings/seen', {
            method: 'POST',
            body: JSON.stringify(added),
            ...(leaving ? { keepalive: true } : {}),
        })),
        search: async (q, offset = 0) => json(await call(reader, `/search?${reading(paging([['q', q]], offset))}`)),
        tagged: async (tag, offset = 0) => json(await call(reader, `/tagged?${reading(paging([['tag', tag]], offset))}`)),
        recent: async (offset = 0) => json(await call(reader, `/recent${querying(reading(paging([], offset)))}`)),
        authors: async (q, offset = 0) => json(await call(reader, `/authors?${reading(paging([['q', q]], offset))}`)),
    };
}

// The object the service changed, as its answer to a change names it.
const changedIn = (answer: unknown): string | undefined => {
    const { did } = (answer ?? {}) as { did?: unknown };

    return typeof did === 'string' ? did : undefined;
};

// A query with these parameters, and the offset where it is past the start.
const paging = (entries: [string, string][], offset: number) => new URLSearchParams([...entries, ...(offset > 0 ? [['offset', String(offset)]] : [])]);
