import { attribute } from './attribution.js';
import type { Publication } from './attribution.js';
import type { Label } from './index-core.js';
import { PERMITTED_REGISTRIES, actionFor, readGrant } from './grant.js';
import type { Grant, ResolvedVersion } from './grant.js';
import { grantLink } from './grant-link.js';
import { validateGrantRequest } from './validate.js';
import { validateObject } from './validate.js';

// What a Memeplex client does with a Keymaster that holds its identity and a
// Gatekeeper it reads from: ask a user for a grant, find the grant, and publish
// under it. docs/plans/memeplex-reference-1436.md, "Grant request flow". A client
// whose identity is the author publishes under its own key instead, with no
// grant (`publishOwn`, `editOwn`, `withdrawOwn`).
//
// Nothing here reaches a network itself. The Keymaster and Gatekeeper are handed
// in, so the same code serves a client that holds them in-process and one that
// reaches them over HTTP.

export interface ClientKeymaster {
    resolveDID(id: string): Promise<{ didDocument?: { id?: string } }>;
    createAsset(data: unknown, options?: { registry?: string; controller?: string; validUntil?: string }): Promise<string>;
    mergeData(did: string, data: Record<string, unknown>): Promise<boolean>;
    revokeDID(did: string): Promise<boolean>;
}

export interface ClientGatekeeper {
    queryDocs(where: Record<string, unknown>): Promise<string[]>;
    resolveVersions(dids: string[]): Promise<ResolvedVersion[][]>;
}

export interface GrantRequest {
    v: 1;
    name: string;
    actions?: string[];
    expiresAt?: string;
    // The permitted registries the client can publish on.
    registries: string[];
}

// A grant that answers a request: its DID and what the verifier reads from its
// history. `pending` is one the chain has not anchored yet; a client waits for
// `valid` before it publishes.
export interface FoundGrant {
    did: string;
    grant: Grant;
}

// A grant a client may publish under.
export interface UsableGrant {
    did: string;
    user: string;
    registry: string;
    // The actions the grant's scope lists. Absent means every core kind.
    actions?: string[];
    // When the grant expires, where it does.
    expiresAt?: string;
}

// Whether a grant's scope lets a client create an object of a kind. An object
// outside it would be created and never attributed. A scope that lists no
// actions is every core kind, and no other.
export function allows(grant: Pick<UsableGrant, 'actions'>, kind: string): boolean {
    const action = actionFor(kind);

    return action !== undefined && (!grant.actions || grant.actions.includes(action));
}

// The fields of an object a client supplies. `v`, `author` and `grant` are the
// grant's to state, or, under the client's own key, `v` and `author` are, and
// there is no `grant`.
export type ObjectFields = { kind: string } & Record<string, unknown>;

// Why a client would not do what it was asked: the object is not one the rules
// allow (`invalid`), or the node would not take the operation (`refused`).
export class MemeplexClientError extends Error {
    readonly reason: 'invalid' | 'refused';

    constructor(reason: 'invalid' | 'refused', message: string) {
        super(message);
        this.name = 'MemeplexClientError';
        this.reason = reason;
    }
}

// How many histories are asked of a Gatekeeper at once.
const BATCH = 100;

// Where a grant request is made, and how long it stays valid. A request is not
// a publication: it need not be on a chain, and a wallet reads it once.
const REQUEST_REGISTRY = 'hyperswarm';
const REQUEST_LIFETIME = 60 * 60_000;

export class MemeplexClient {
    private readonly keymaster: ClientKeymaster;
    private readonly gatekeeper: ClientGatekeeper;
    private readonly identity: string;

    // `identity` is the name, in the Keymaster's wallet, of the agent DID the
    // client acts as.
    constructor(options: { keymaster: ClientKeymaster; gatekeeper: ClientGatekeeper; identity: string }) {
        this.keymaster = options.keymaster;
        this.gatekeeper = options.gatekeeper;
        this.identity = options.identity;
    }

    // The client's DID.
    async did(): Promise<string> {
        const did = (await this.keymaster.resolveDID(this.identity)).didDocument?.id;

        if (!did) {
            throw new Error(`no DID for the identity ${this.identity}`);
        }

        return did;
    }

    // Asks for a grant: creates the request, an asset of the client's that a
    // wallet resolves, and gives its DID and the link that presents it. A grant
    // that answers it names that DID.
    //
    // `registries` are those this client's node supports. A grant made on
    // another could not be published under.
    //
    // The request is made as a challenge is: on hyperswarm and valid for an
    // hour, unless `options` say otherwise.
    async requestGrant(
        asked: { name: string; registries: string[]; actions?: string[]; expiresAt?: string },
        options: { registry?: string; validUntil?: string } = {},
    ): Promise<{ did: string; request: GrantRequest; link: string }> {
        const request: GrantRequest = {
            v: 1,
            name: asked.name,
            ...(asked.actions ? { actions: asked.actions } : {}),
            ...(asked.expiresAt ? { expiresAt: asked.expiresAt } : {}),
            registries: asked.registries,
        };
        const validity = validateGrantRequest(request);

        if (validity !== 'valid') {
            throw new MemeplexClientError('invalid', `not a valid grant request: ${validity}`);
        }

        const did = await this.keymaster.createAsset({ memeplexGrantRequest: request }, {
            registry: options.registry ?? REQUEST_REGISTRY,
            validUntil: options.validUntil ?? new Date(Date.now() + REQUEST_LIFETIME).toISOString(),
            controller: this.identity,
        });

        return { did, request, link: grantLink(did) };
    }

    // The grants that answer a request: those naming this client and the
    // request's DID, each as the verifier reads it. Anyone who saw the request
    // can create one, so there may be several, from different users; the
    // client shows whose each is and lets its user choose.
    async findGrants(request: string): Promise<FoundGrant[]> {
        return this.grantsNaming(await this.did(), created => created.memeplexGrant?.request === request);
    }

    // The grants a user has made to this client, whatever request they answer.
    // A client that knows who its user is, because the user signed in to it,
    // needs no request to tell that user's grants from another's.
    async grantsFrom(user: string): Promise<FoundGrant[]> {
        return this.grantsNaming(await this.did(), created => created.controller === user);
    }

    private async grantsNaming(
        client: string,
        wanted: (created: { controller?: string; memeplexGrant?: { request?: unknown } }) => boolean,
    ): Promise<FoundGrant[]> {
        const dids = await this.gatekeeper.queryDocs({ 'memeplexGrant.client': { $in: [client] } });
        const found: FoundGrant[] = [];

        for (let start = 0; start < dids.length; start += BATCH) {
            const batch = dids.slice(start, start + BATCH);
            const histories = await this.gatekeeper.resolveVersions(batch);

            histories.forEach((history, index) => {
                const data = history[0]?.didDocumentData as { memeplexGrant?: { client?: unknown; request?: unknown } } | undefined;

                if (data?.memeplexGrant?.client === client
                    && wanted({ controller: history[0].didDocument?.controller, memeplexGrant: data.memeplexGrant })) {
                    found.push({ did: batch[index], grant: readGrant(history) });
                }
            });
        }

        return found;
    }

    // What `publish` would create for an object, or `edit` would write for the
    // object `did`, refusing what they refuse and writing nothing. A client
    // that has work to do before it publishes, such as storing an article's
    // body, checks first, so that it does none of it for an object that would
    // be refused.
    async check(grant: UsableGrant, object: ObjectFields, did?: string): Promise<Record<string, unknown>> {
        const memeplex = this.stated(grant, object);

        if (did === undefined) {
            if (!allows(grant, object.kind)) {
                throw new MemeplexClientError('invalid', `the grant does not allow a ${object.kind}`);
            }

            return memeplex;
        }

        const created = await this.created(did);

        for (const field of ['author', 'kind', 'grant', 'target']) {
            if (created[field] !== memeplex[field]) {
                throw new MemeplexClientError('invalid', `an edit cannot change an object's ${field}`);
            }
        }

        return memeplex;
    }

    // Publishes an object for the grant's user, on the grant's registry. Returns
    // the object's DID. The object is a publication once the chain anchors it.
    async publish(grant: UsableGrant, object: ObjectFields): Promise<string> {
        const memeplex = await this.check(grant, object);

        return this.keymaster.createAsset(
            { memeplex },
            { registry: grant.registry, controller: this.identity },
        );
    }

    // Replaces a published object with another version of it. An object's
    // author, kind, grant and target are fixed at its creation: a version that
    // changes one is not attributed, and neither is anything after it, so such
    // an edit is refused.
    async edit(did: string, grant: UsableGrant, object: ObjectFields): Promise<void> {
        const memeplex = await this.check(grant, object, did);

        if (!await this.keymaster.mergeData(did, { memeplex })) {
            throw new MemeplexClientError('refused', 'the node did not accept the edit');
        }
    }

    // Withdraws an object published under the grant. A deletion under another
    // grant is not attributed, and would leave the publication standing.
    async withdraw(did: string, grant: UsableGrant): Promise<void> {
        const created = await this.created(did);

        if (created.author !== grant.user || created.grant !== grant.did) {
            throw new MemeplexClientError('invalid', `${did} was not published under this grant`);
        }
        if (!await this.keymaster.revokeDID(did)) {
            throw new MemeplexClientError('refused', 'the node did not accept the withdrawal');
        }
    }

    // Publishes an object under the client's own key: the client's identity is
    // its author and its controller, and it names no grant. `registry` is one
    // of the permitted registries. Returns the object's DID. The object is a
    // publication once the chain anchors it.
    async publishOwn(registry: string, object: ObjectFields): Promise<string> {
        if (!PERMITTED_REGISTRIES.some(permitted => permitted === registry)) {
            throw new MemeplexClientError('invalid', `${registry} is not a registry an object may be published on`);
        }

        const memeplex = this.ownStated(await this.did(), object);

        return this.keymaster.createAsset({ memeplex }, { registry, controller: this.identity });
    }

    // Replaces an object published under the client's own key with another
    // version of it. Its kind and target are fixed at its creation, as under a
    // grant.
    async editOwn(did: string, object: ObjectFields): Promise<void> {
        const author = await this.did();
        const created = await this.ownCreated(did, author);
        const memeplex = this.ownStated(author, object);

        for (const field of ['author', 'kind', 'grant', 'target']) {
            if (created[field] !== memeplex[field]) {
                throw new MemeplexClientError('invalid', `an edit cannot change an object's ${field}`);
            }
        }
        if (!await this.keymaster.mergeData(did, { memeplex })) {
            throw new MemeplexClientError('refused', 'the node did not accept the edit');
        }
    }

    // Withdraws an object published under the client's own key.
    async withdrawOwn(did: string): Promise<void> {
        await this.ownCreated(did, await this.did());

        if (!await this.keymaster.revokeDID(did)) {
            throw new MemeplexClientError('refused', 'the node did not accept the withdrawal');
        }
    }

    // An object as it was created, if it was published under the key of
    // `author`: it names that author and no grant. One published under a grant
    // can be changed only by the grant's client, and one published under
    // another key only by that key.
    private async ownCreated(did: string, author: string): Promise<Record<string, unknown>> {
        const [versions] = await this.gatekeeper.resolveVersions([did]);
        const creation = versions?.[0];
        const created = (creation?.didDocumentData as { memeplex?: Record<string, unknown> } | undefined)?.memeplex;

        if (!created || typeof created !== 'object') {
            throw new MemeplexClientError('invalid', `${did} is not a published object`);
        }
        // The creation's controller is who published it. An object that names
        // this author but was created under another key is never attributed.
        if (created.author !== author || created.grant !== undefined || creation?.didDocument?.controller !== author) {
            throw new MemeplexClientError('invalid', `${did} was not published under this identity's own key`);
        }

        return created;
    }

    private ownStated(author: string, object: ObjectFields): Record<string, unknown> {
        const { grant, ...fields } = object;
        void grant;
        const memeplex = { ...fields, v: 1, author };
        const validity = validateObject(memeplex);

        if (validity !== 'valid') {
            throw new MemeplexClientError('invalid', `not a valid ${object.kind}: ${validity}`);
        }

        return memeplex;
    }

    // The grant an object was published under, or nothing for one its author
    // published under their own key.
    async grantOf(did: string): Promise<string | undefined> {
        const { grant } = await this.created(did);

        return typeof grant === 'string' ? grant : undefined;
    }

    // An object as it was created.
    private async created(did: string): Promise<Record<string, unknown>> {
        const [versions] = await this.gatekeeper.resolveVersions([did]);
        const created = (versions?.[0]?.didDocumentData as { memeplex?: Record<string, unknown> } | undefined)?.memeplex;

        if (!created || typeof created !== 'object') {
            throw new MemeplexClientError('invalid', `${did} is not a published object`);
        }

        return created;
    }

    // What an object is, as the verifier reads it from the Gatekeeper's evidence.
    // `grant` is the grant the object names; an object published under its
    // author's own key names none.
    async publication(object: string, grant?: string): Promise<Publication> {
        const [objectVersions, grantVersions = []] = await this.gatekeeper.resolveVersions(grant === undefined ? [object] : [object, grant]);

        return attribute(objectVersions, grantVersions);
    }

    private stated(grant: UsableGrant, object: ObjectFields): Record<string, unknown> {
        const memeplex = { ...object, v: 1, author: grant.user, grant: grant.did };
        const validity = validateObject(memeplex);

        if (validity !== 'valid') {
            throw new MemeplexClientError('invalid', `not a valid ${object.kind}: ${validity}`);
        }

        return memeplex;
    }
}

// The grants among those found that a client may publish under: valid, not ended
// and not expired, the earliest created first by the time of the block that
// anchored it, since heights on different chains do not compare. Expiry is judged against `now`;
// what counts for a publication is the time of the block that anchors it, which
// is later.
export function liveGrants(found: FoundGrant[], now: Date = new Date()): UsableGrant[] {
    const live: { usable: UsableGrant; created: number }[] = [];

    for (const { did, grant } of found) {
        if (grant.status !== 'valid' || grant.ended) {
            continue;
        }

        const { expiresAt, actions } = grant.versions[grant.versions.length - 1];

        if (expiresAt === undefined || now.getTime() < Date.parse(expiresAt)) {
            live.push({
                usable: { did, user: grant.user, registry: grant.registry, ...(actions ? { actions } : {}), ...(expiresAt ? { expiresAt } : {}) },
                created: Date.parse(grant.versions[0].position.time),
            });
        }
    }

    return live
        .sort((a, b) => a.created - b.created || (a.usable.did < b.usable.did ? -1 : 1))
        .map(each => each.usable);
}

// The grant to publish under, when exactly one of those found is live. Grants
// found by a request can be from different users, and a client does not
// choose between users.
export function usable(found: FoundGrant[], now: Date = new Date()): UsableGrant | undefined {
    const live = liveGrants(found, now);

    return live.length === 1 ? live[0] : undefined;
}

// A publication as an indexer returns it when asked with `labellers`.
export type Labelled = Publication & { labels?: Label[] };

// The lists a read can name: whose word tags to give as labels, which authors to
// leave out, and which labels to mark as hiding a publication.
export interface ReadLists {
    labellers?: string[];
    hides?: string[];
    hideLabels?: string[];
}

// One tag on an object, as the indexer's `/tags` view lists it: who applied it,
// and each object that applies it with the version of the target it was put on
// and the grant it was published under, which a tag its author published under
// their own key does not have.
export interface AppliedTag {
    tag: string;
    authors: string[];
    applied: { did?: string; author: string; grant?: string; version: string }[];
}

export interface IndexerClientOptions {
    // Send each read as a POST with its lists in a JSON body, which has no
    // limit from the length of a URL. Drawbridge's public mount of an indexer
    // refuses a POST, so this is for an indexer reached directly.
    post?: boolean;
}

// An answer from the indexer that is not a success, with its status and body,
// for a caller that passes the answer on.
export class IndexerError extends Error {
    readonly status: number;
    readonly body: unknown;

    constructor(status: number, body: unknown, path: string) {
        super(`the indexer answered ${status} to ${path}`);
        this.name = 'IndexerError';
        this.status = status;
        this.body = body;
    }
}

// The parameters of one read.
interface ReadParams extends ReadLists {
    authors?: string[];
    kinds?: string[];
    limit?: number;
    offset?: number;
    titled?: boolean;
    versionId?: string;
}

// A list in a query is one parameter of comma-separated entries, given only when
// the list has some.
const listing = (name: string, list: string[] = []): string[][] => (list.length > 0 ? [[name, list.join(',')]] : []);

// A reader of a Memeplex indexer's views (`docs/services/memeplex-indexer`).
// `url` is the indexer's own address or the node's `/memeplex`.
export class IndexerClient {
    private readonly base: string;
    private readonly fetch: typeof fetch;
    private readonly post: boolean;

    constructor(url: string, fetcher: typeof fetch = (...args) => fetch(...args), options: IndexerClientOptions = {}) {
        this.base = `${url.replace(/\/+$/, '')}/api/v1`;
        this.fetch = fetcher;
        this.post = options.post === true;
    }

    // With `absent`, a 404 that says the object has no publication is
    // undefined. A 404 for a version the history does not have is an error.
    private async get(path: string, absent = false, init?: RequestInit): Promise<unknown> {
        const response = await this.fetch(`${this.base}${path}`, init);

        if (!response.ok) {
            const body = await response.json().catch(() => undefined);

            if (absent && response.status === 404 && (body as { reason?: unknown } | undefined)?.reason !== 'no-revision') {
                return undefined;
            }
            throw new IndexerError(response.status, body, path);
        }

        return response.json();
    }

    // A read with its parameters, in the query of a GET or the body of a POST.
    // A list with no entries is left out either way.
    private async read(path: string, params: ReadParams, absent = false): Promise<unknown> {
        if (this.post) {
            const body: Record<string, unknown> = {};

            for (const name of ['authors', 'labellers', 'hides', 'hideLabels'] as const) {
                const list = params[name];

                if (list && list.length > 0) body[name] = list;
            }
            if (params.kinds && params.kinds.length > 0) body.kind = params.kinds;
            if (params.limit !== undefined) body.limit = params.limit;
            if (params.offset !== undefined) body.offset = params.offset;
            if (params.titled !== undefined) body.titled = params.titled;
            if (params.versionId !== undefined) body.versionId = params.versionId;

            return await this.get(path, absent, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        }

        const query = new URLSearchParams([
            ...(params.authors ?? []).map(author => ['author', author]),
            ...(params.kinds ?? []).map(kind => ['kind', kind]),
            ...listing('labellers', params.labellers),
            ...listing('hides', params.hides),
            ...listing('hideLabels', params.hideLabels),
        ]);

        if (params.limit !== undefined) query.set('limit', String(params.limit));
        if (params.offset !== undefined) query.set('offset', String(params.offset));
        if (params.titled !== undefined) query.set('titled', String(params.titled));
        if (params.versionId !== undefined) query.set('versionId', params.versionId);

        const text = String(query);

        return await this.get(text === '' ? path : `${path}?${text}`, absent);
    }

    // Whether the indexer has read everything its node has. Its other views
    // answer only once it has.
    async ready(): Promise<boolean> {
        return await this.get('/ready') === true;
    }

    // An object's publication, or undefined when it has no attributed version
    // or its author is in `hides`. With `labellers`, it carries the word tags
    // those DIDs applied to it (`labels`), as does every publication the other
    // views return; a label whose tag is in `hideLabels` is marked `hides: true`.
    // Every view leaves out the publications of the authors in `hides`.
    //
    // With `versionId`, the object as it was at that version. A version the
    // object's history does not have is an IndexerError with the reason
    // `no-revision`.
    async publication(did: string, options: ReadLists & { versionId?: string } = {}): Promise<Labelled | undefined> {
        return await this.read(`/publications/${encodeURIComponent(did)}`, options, true) as Labelled | undefined;
    }

    // The posts, papers and replies of some authors, newest first. `kinds`
    // limits the kinds returned, and `titled` gives only the posts that have a
    // title, or only those that have none.
    async timeline(
        authors: string[],
        page: { limit?: number; offset?: number; kinds?: string[]; titled?: boolean } & ReadLists = {},
    ): Promise<{ total: number; publications: Labelled[] }> {
        return await this.read('/timeline', { ...page, authors }) as { total: number; publications: Labelled[] };
    }

    // What others did to an author's objects, newest first: responses to them and
    // papers that list the author as a coauthor. `kinds` limits the kinds returned.
    async activity(author: string, page: { limit?: number; offset?: number; kinds?: string[] } & ReadLists = {}): Promise<{ total: number; publications: Labelled[] }> {
        return await this.read('/activity', { ...page, authors: [author] }) as { total: number; publications: Labelled[] };
    }

    // The feeds an author has published and not withdrawn, newest first.
    async feeds(author: string, page: { limit?: number; offset?: number } = {}): Promise<{ total: number; publications: Publication[] }> {
        const query = new URLSearchParams([['author', author]]);

        if (page.limit !== undefined) query.set('limit', String(page.limit));
        if (page.offset !== undefined) query.set('offset', String(page.offset));

        return await this.get(`/feeds?${query}`) as { total: number; publications: Publication[] };
    }

    // The replies under an object, each with its depth.
    async thread(did: string, options: ReadLists = {}): Promise<{ publication: Labelled; depth: number }[]> {
        return await this.read(`/threads/${encodeURIComponent(did)}`, options) as { publication: Labelled; depth: number }[];
    }

    // The boosts of an object, leaving out those by the authors in `hides`.
    async boosts(did: string, options: Pick<ReadLists, 'hides'> = {}): Promise<Publication[]> {
        return await this.read(`/boosts/${encodeURIComponent(did)}`, { hides: options.hides }) as Publication[];
    }

    // The tags on an object, not counting those applied by the authors in `hides`.
    async tags(did: string, options: Pick<ReadLists, 'hides'> = {}): Promise<AppliedTag[]> {
        return await this.read(`/tags/${encodeURIComponent(did)}`, { hides: options.hides }) as AppliedTag[];
    }
}
