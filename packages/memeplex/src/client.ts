import { attribute, namedGrants } from './attribution.js';
import type { Publication } from './attribution.js';
import { chains, continuesOf } from './chain.js';
import type { Attributed } from './chain.js';
import type { ContentsEntry, Label, PublishedIn, Related, Stated } from './index-core.js';
import { PERMITTED_REGISTRIES, actionFor, readGrant } from './grant.js';
import type { Grant, ResolvedVersion } from './grant.js';
import { grantLink } from './grant-link.js';
import { validateGrantRequest } from './validate.js';
import { validateObject } from './validate.js';
import type { Relation } from './validate.js';
import type { Passage } from './passage.js';
import type { Preview } from './excerpt.js';

// What a Memeplex client does with a Keymaster that holds its identity and a
// Gatekeeper it reads from: ask a user for a grant, find the grant, and publish
// under it. docs/plans/memeplex-reference-1436.md, "Grant request flow". A client
// whose identity is the author publishes under its own key instead, with no
// grant (`publishOwn`, `editOwn`, `withdrawOwn`). Either can hand an object it
// holds to the author or to another client of the author's (`handOver`), and
// either can continue a publication it does not hold (`continue`,
// `continueOwn`), which makes a new object that the publication goes on in.
//
// A publication can be a chain of objects, each continuing the one before
// ("Continuing a publication" in docs/plans/memeplex-1436.md). Edits,
// withdrawals and handovers act on the object they are given and read only its
// versions; what a chain shows is changed through its last object, its head,
// which `head` finds. `continue` and `continueOwn` continue the head;
// `continueAt` continues the object and version it is given, reading only that
// object's versions.
//
// Nothing here reaches a network itself. The Keymaster and Gatekeeper are handed
// in, so the same code serves a client that holds them in-process and one that
// reaches them over HTTP.

export interface ClientKeymaster {
    resolveDID(id: string): Promise<{ didDocument?: { id?: string } }>;
    createAsset(data: unknown, options?: { registry?: string; controller?: string; validUntil?: string }): Promise<string>;
    mergeData(did: string, data: Record<string, unknown>): Promise<boolean>;
    updateDID(did: string, doc: { didDocument?: Record<string, unknown>; didDocumentData?: unknown }): Promise<boolean>;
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

// How many histories are asked of a Gatekeeper at once: no more than a
// Gatekeeper answers in one request of `POST /api/v1/dids/versions`.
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
        if (did === undefined) {
            const memeplex = this.stated(grant, object);

            if (!allows(grant, object.kind)) {
                throw new MemeplexClientError('invalid', `the grant does not allow a ${object.kind}`);
            }

            return memeplex;
        }

        const held = await this.holding(did);
        const memeplex = this.stated(grant, carried(held.created, object));

        fixed(held.created, memeplex);
        if (held.grant !== memeplex.grant) {
            throw new MemeplexClientError('invalid', 'an edit cannot change an object\'s grant');
        }
        if (held.controller !== await this.did()) {
            throw new MemeplexClientError('invalid', `${did} is not held by this client`);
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
    // author, kind, target and what it continues are fixed at its creation, and
    // an edit keeps the grant the object is held under: a version that changes
    // one is not attributed, and neither is anything after it, so such an edit
    // is refused. An edit that does not state what the object continues keeps
    // what its creation says.
    //
    // It changes the object `did`, not the head of a chain `did` is part of: a
    // caller that changes a publication through any DID of its chain finds the
    // head first (`head`, or the indexer's `head`).
    async edit(did: string, grant: UsableGrant, object: ObjectFields): Promise<void> {
        const memeplex = await this.check(grant, object, did);

        if (!await this.keymaster.mergeData(did, { memeplex })) {
            throw new MemeplexClientError('refused', 'the node did not accept the edit');
        }
    }

    // Withdraws an object this client holds under the grant. A deletion under
    // another grant is not attributed, and would leave the publication standing.
    // Withdrawing the head of a chain withdraws the publication.
    async withdraw(did: string, grant: UsableGrant): Promise<void> {
        const held = await this.holding(did);

        if (held.created.author !== grant.user || held.grant !== grant.did || held.controller !== await this.did()) {
            throw new MemeplexClientError('invalid', `${did} is not held under this grant`);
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

        const memeplex = await this.checkOwn(object);

        return this.keymaster.createAsset({ memeplex }, { registry, controller: this.identity });
    }

    // What `publishOwn` would create for an object, or `editOwn` would write
    // for the object `did`, refusing what they refuse but the registry, and
    // writing nothing. It is to `publishOwn` and `editOwn` what `check` is to
    // `publish` and `edit`.
    async checkOwn(object: ObjectFields, did?: string): Promise<Record<string, unknown>> {
        const author = await this.did();
        const held = did === undefined ? undefined : await this.ownHeld(did, author);
        const memeplex = this.ownStated(author, held ? carried(held.created, object) : object);

        if (held) {
            fixed(held.created, memeplex);
        }

        return memeplex;
    }

    // Replaces an object held under the client's own key with another version
    // of it. Its kind and target are fixed at its creation, as under a grant.
    async editOwn(did: string, object: ObjectFields): Promise<void> {
        const memeplex = await this.checkOwn(object, did);

        if (!await this.keymaster.mergeData(did, { memeplex })) {
            throw new MemeplexClientError('refused', 'the node did not accept the edit');
        }
    }

    // Withdraws an object held under the client's own key.
    async withdrawOwn(did: string): Promise<void> {
        await this.ownHeld(did, await this.did());

        if (!await this.keymaster.revokeDID(did)) {
            throw new MemeplexClientError('refused', 'the node did not accept the withdrawal');
        }
    }

    // An object, if it is held now under the key of `author`: it names that
    // author, its latest version names no grant, and `author` controls it.
    // One held under a grant can be changed only by the grant's client, and
    // one held under another key only by that key.
    private async ownHeld(did: string, author: string): Promise<Holding> {
        const held = await this.holding(did);

        if (held.created.author !== author || held.grant !== undefined || held.controller !== author) {
            throw new MemeplexClientError('invalid', `${did} is not held under this identity's own key`);
        }

        return held;
    }

    // Hands an object this client holds to its author, with no `grant`, or to
    // the client of `grant`, a grant in force from the object's author on the
    // object's registry, which may be another grant to this client. It is one
    // update that changes the object's controller or its grant or both, and
    // nothing else; the verifier attributes it when
    // the version before it is attributed. From then on the object is the new
    // holder's to edit and withdraw, as if it had published it.
    //
    // A client whose identity is the author hands an object it publishes under
    // its own key to a client the same way, naming that client's grant.
    async handOver(did: string, grant?: string): Promise<void> {
        if (grant === undefined) {
            return this.handOverTo(did);
        }

        const [versions = []] = await this.gatekeeper.resolveVersions([grant]);
        const read = readGrant(versions);

        // A grant must be anchored before the handover is, and in force
        // when the handover is anchored.
        if (liveGrants([{ did: grant, grant: read }]).length === 0 || read.status !== 'valid') {
            throw new MemeplexClientError('invalid', `${grant} is not a grant in force`);
        }

        return this.handOverTo(did, { did: grant, user: read.user, client: read.client, registry: read.registry });
    }

    // The update `handOver` writes, to the author when no grant is given, or
    // to the client of `grant`, whose user, client and registry the caller has
    // read from it. It checks that this client holds the object, and that the
    // grant is from the object's author and on the object's registry, and
    // nothing about whether the grant is in force: `handOver` checks that
    // first. A caller that reads a grant some other way, without the
    // attribution rules, hands over through this.
    async handOverTo(did: string, grant?: { did: string; user: string; client: string; registry: string }): Promise<void> {
        const me = await this.did();
        const held = await this.holding(did);
        const author = held.author;
        let controller = author;

        if (held.controller !== me) {
            throw new MemeplexClientError('invalid', `${did} is not held by this client`);
        }
        if (grant !== undefined) {
            if (grant.user !== author) {
                throw new MemeplexClientError('invalid', `${grant.did} is not a grant from the object's author`);
            }
            if (grant.registry !== held.registry) {
                throw new MemeplexClientError('invalid', `${grant.did} is not on the object's registry`);
            }

            controller = grant.client;
        }
        // A handover changes the holder: the controller, the grant or both.
        if (controller === me && grant?.did === held.grant) {
            throw new MemeplexClientError('invalid', `${did} is held by ${controller} under ${grant?.did ?? 'no grant'} already`);
        }

        const { grant: before, ...rest } = held.latest;
        void before;
        const memeplex = grant === undefined ? rest : { ...rest, grant: grant.did };
        const data = held.version.didDocumentData as Record<string, unknown>;

        if (!await this.keymaster.updateDID(did, {
            didDocument: { ...held.version.didDocument, controller },
            didDocumentData: { ...data, memeplex },
        })) {
            throw new MemeplexClientError('refused', 'the node did not accept the handover');
        }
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

    // The grant an object is held under now, or nothing for one held under its
    // author's own key.
    async grantOf(did: string): Promise<string | undefined> {
        return (await this.holding(did)).grant;
    }

    // An object as it was created and as its latest version holds it. Its
    // latest version says who can change it now: only an asset's controller
    // can. This reads the object's versions and nothing else: whether the
    // verifier attributes them is not consulted, so the holder of an object
    // the verifier never attributes can still change it, and the change counts
    // for nothing (`publication` says so).
    private async holding(did: string): Promise<Holding> {
        const versions = await this.versions(did);
        const version = versions.at(-1);
        const held = holderOf(versions);
        const latest = memeplexOf(version);

        if (!held || !isRecord(latest) || version?.didDocumentMetadata?.deactivated) {
            throw new MemeplexClientError('invalid', `${did} is not a published object`);
        }

        return { ...held, created: memeplexOf(versions[0]) as Record<string, unknown>, latest, version: version! };
    }

    // The DID of the head of the chain the object `did` is part of: the last
    // object of its publication. An object that is part of no chain is its own
    // head, and so is one that is part of no publication: one whose creation is
    // not attributed yet, such as a continuation not yet anchored, or one that
    // continues an object and does not count. Edits, withdrawals and handovers
    // act on the DID they are given, so a caller that changes a publication
    // through any DID of its chain finds the head here first, or from an
    // indexer where it has one.
    async head(did: string): Promise<string> {
        return (await this.chainOf(did)).found.get(did)?.head ?? did;
    }

    // Each object given, with its versions and the publication the verifier
    // reads from them and from the versions of every grant they name.
    private async attributed(dids: string[]): Promise<Attributed[]> {
        const found: Attributed[] = [];
        const grants = new Map<string, ResolvedVersion[]>();

        for (let start = 0; start < dids.length; start += BATCH) {
            for (const versions of await this.gatekeeper.resolveVersions(dids.slice(start, start + BATCH))) {
                const named = namedGrants(versions);
                const unread = named.filter(grant => !grants.has(grant));

                for (let from = 0; from < unread.length; from += BATCH) {
                    const batch = unread.slice(from, from + BATCH);
                    (await this.gatekeeper.resolveVersions(batch)).forEach((history, index) => grants.set(batch[index], history));
                }
                found.push({ versions, publication: attribute(versions, named.map(grant => grants.get(grant)!)) });
            }
        }

        return found;
    }

    // The evidence the publication of `did` is read from, and the publication
    // the verifier gives each object of it. It is gathered from the node: back
    // from `did` through the object each creation says it continues, to the
    // first, and then on from each object of the chain to the objects whose
    // creations name it, which the node's search finds by their current data.
    // An object the search cannot find, because it is withdrawn or its latest
    // version no longer names what it continues, is found only on the way back
    // from `did`. A caller that has an indexer gives the head it reports.
    private async chainOf(did: string): Promise<{ found: Map<string, Publication>; objects: Map<string, Attributed> }> {
        const objects = new Map<string, Attributed>();
        let first: string | undefined;

        for (let at: string | undefined = did; at !== undefined && !objects.has(at);) {
            const [object] = await this.attributed([at]);

            if (!object || object.versions.length === 0) {
                break;
            }
            objects.set(at, object);
            first = at;
            at = continuesOf(object.versions)?.did;
        }

        const expanded = new Set<string>();

        for (;;) {
            const found = chains([...objects.values()]);
            const publication = first === undefined ? undefined : found.get(first);
            const members = publication?.current === undefined ? [] : publication.chain ?? [first!];
            const waiting = members.filter(member => !expanded.has(member));

            if (waiting.length === 0) {
                return { found, objects };
            }
            for (const member of waiting) {
                expanded.add(member);

                const named = (await this.continuationsOf(member)).filter(each => !objects.has(each));

                for (const object of await this.attributed(named)) {
                    if (object.publication.did !== undefined) {
                        objects.set(object.publication.did, object);
                    }
                }
            }
        }
    }

    // The objects whose current data says they continue the object `did`, as
    // the node's search finds them: anchored or not, and whether or not they
    // count. A withdrawn one is not found.
    async continuationsOf(did: string): Promise<string[]> {
        return this.gatekeeper.queryDocs({ 'memeplex.continues': { $in: [did] } });
    }

    // The objects by `author` that this client holds now, each with its
    // holder and the kind its latest version states, in the order the node
    // lists them. They are found by the node's search of each DID's current
    // data, so an object whose creation is not anchored yet is found, and one
    // that is withdrawn is not. Whether the verifier attributes them is not
    // consulted; each comes with its versions, from which a caller that needs
    // to can.
    async heldFor(author: string): Promise<{ did: string; holder: Holder; kind: unknown; versions: ResolvedVersion[] }[]> {
        const me = await this.did();
        const dids = await this.gatekeeper.queryDocs({ 'memeplex.author': { $in: [author] } });
        const held: { did: string; holder: Holder; kind: unknown; versions: ResolvedVersion[] }[] = [];

        for (let start = 0; start < dids.length; start += BATCH) {
            const batch = dids.slice(start, start + BATCH);
            const histories = await this.gatekeeper.resolveVersions(batch);

            histories.forEach((versions, index) => {
                const holder = holderOf(versions);
                const latest = versions.at(-1);

                if (holder && holder.author === author && holder.controller === me && !latest?.didDocumentMetadata?.deactivated) {
                    held.push({ did: batch[index], holder, kind: (memeplexOf(latest) as { kind?: unknown }).kind, versions });
                }
            });
        }

        return held;
    }

    // The versions of a DID, oldest first, as the Gatekeeper resolves them.
    async versions(did: string): Promise<ResolvedVersion[]> {
        const [versions = []] = await this.gatekeeper.resolveVersions([did]);

        return versions;
    }

    // What an object is, as the verifier reads it from the Gatekeeper's
    // evidence: the publication it is part of, from the versions of the objects
    // of its chain and of those that continue them, and of each grant they name.
    async publication(object: string): Promise<Publication> {
        return (await this.chainOf(object)).found.get(object) ?? attribute([], []);
    }

    // Continues the publication `did` is part of, for the grant's user, under
    // the grant: creates an object that names the head of the publication's
    // chain and the last version of it that is attributed and is not its
    // deletion, and holds that version with `changes` applied (a field given as
    // undefined is removed). It needs nothing from whoever holds the head. The
    // publication goes on in the new object once the chain anchors it, if no
    // other continuation of the head was anchored before it. Returns its DID.
    //
    // The grant must be in force, made to this client by the publication's
    // author, on the publication's registry, and allow the kind; the new object
    // keeps the publication's author, kind and target. Nothing is stored or
    // pinned: content the publication refers to is the caller's to keep.
    async continue(did: string, grant: UsableGrant, changes: Partial<ObjectFields> = {}): Promise<string> {
        const continued = await this.continuedVersion(did);
        const [versions = []] = await this.gatekeeper.resolveVersions([grant.did]);
        const read = readGrant(versions);
        const [live] = liveGrants([{ did: grant.did, grant: read }]);

        if (!live || read.status !== 'valid') {
            throw new MemeplexClientError('invalid', `${grant.did} is not a grant in force`);
        }

        return this.continueAt(continued.did, { version: continued.version, grant: { ...live, did: grant.did, client: read.client } }, changes);
    }

    // Continues the publication `did` is part of under the client's own key,
    // as `continue` does under a grant. The client's identity must be the
    // publication's author.
    async continueOwn(did: string, changes: Partial<ObjectFields> = {}): Promise<string> {
        const continued = await this.continuedVersion(did);

        return this.continueAt(continued.did, { version: continued.version }, changes);
    }

    // The head of the publication `did` is part of, and its last version that
    // is attributed and is not its deletion: what `continue` and
    // `continueOwn` continue. A withdrawn publication is continued from what
    // it last said.
    private async continuedVersion(did: string): Promise<{ did: string; version: string }> {
        const { found, objects } = await this.chainOf(did);
        const publication = found.get(did);

        if (publication?.current === undefined) {
            throw new MemeplexClientError('invalid', `${did} is not part of a publication`);
        }

        const head = objects.get(publication.head ?? publication.did!)!;
        const own = head.publication.versions;
        let at = head.publication.current!;

        while (at > 0 && (own[at].outcome !== 'attributed' || own[at].type === 'delete')) {
            at -= 1;
        }

        return { did: head.publication.did!, version: own[at].opid! };
    }

    // Creates an object that continues the object `did` at its version
    // `version` (by default its latest version that is not a deletion), under
    // `grant` or, with none, under the client's own key, and returns its DID.
    // It is `continue` and `continueOwn` without finding the head: it reads
    // only the versions of `did`, and whether the verifier attributes them, or
    // whether `did` is the head of its publication, is not consulted. A
    // continuation of an object that is not the head, or of a version that is
    // not attributed, is created and does not count. A caller that reads a
    // grant some other way, without the attribution rules, continues through
    // this, as it hands over through `handOverTo`.
    async continueAt(
        did: string,
        options: { version?: string; grant?: UsableGrant & { client: string } } = {},
        changes: Partial<ObjectFields> = {},
    ): Promise<string> {
        const { memeplex, registry } = await this.checkContinuation(did, options, changes);

        return this.keymaster.createAsset({ memeplex }, { registry, controller: this.identity });
    }

    // What `continueAt` would create, and on which registry, refusing what it
    // refuses and writing nothing. The version continued must be a valid
    // object and not a deletion. The new object holds that version's fields
    // with `changes` applied (a field given as undefined is removed), keeps
    // its author, kind and target, and is on the object's registry, which must
    // be a permitted one. A grant must be to this client, from the object's
    // author, on the object's registry, and allow its kind; with no grant the
    // client's identity must be the author. Whether the grant is in force is
    // the caller's to check, as for `handOverTo`.
    async checkContinuation(
        did: string,
        options: { version?: string; grant?: UsableGrant & { client: string } } = {},
        changes: Partial<ObjectFields> = {},
    ): Promise<{ memeplex: Record<string, unknown>; registry: string }> {
        const versions = await this.versions(did);
        const { version, grant } = options;
        let at = versions.length - 1;

        while (at >= 0 && (version === undefined
            ? versions[at].didDocumentMetadata?.deactivated
            : versions[at].didDocumentMetadata?.versionId !== version)) {
            at -= 1;
        }

        if (version !== undefined && at < 0) {
            throw new MemeplexClientError('invalid', `${version} is not a version of ${did}`);
        }
        if (at < 0 || versions[at].didDocumentMetadata?.deactivated) {
            throw new MemeplexClientError('invalid', version === undefined ? `${did} is not a published object` : `${version} is the deletion of ${did}`);
        }

        const shown = memeplexOf(versions[at]);
        const validity = validateObject(shown);
        const versionId = versions[at].didDocumentMetadata?.versionId;

        if (validity !== 'valid' || !isRecord(shown) || typeof versionId !== 'string') {
            throw new MemeplexClientError('invalid', `${did} is not a valid Memeplex object at ${versionId ?? 'that version'}: ${validity}`);
        }

        const { v, grant: held, continues, continuesVersion, ...rest } = shown;
        void v; void held; void continues; void continuesVersion;
        const fields = Object.fromEntries(Object.entries({ ...rest, ...changes }).filter(([, value]) => value !== undefined)) as ObjectFields;

        for (const field of ['author', 'kind', 'target']) {
            if (fields[field] !== shown[field]) {
                throw new MemeplexClientError('invalid', `a continuation cannot change a publication's ${field}`);
            }
        }

        const registry = versions[0].didDocumentRegistration?.registry;

        if (!PERMITTED_REGISTRIES.some(permitted => permitted === registry)) {
            throw new MemeplexClientError('invalid', `${registry} is not a registry an object may be published on`);
        }

        const me = await this.did();
        const stated = { ...fields, continues: did, continuesVersion: versionId };

        if (grant === undefined) {
            if (shown.author !== me) {
                throw new MemeplexClientError('invalid', `${did} is not a publication of this identity's`);
            }

            return { memeplex: this.ownStated(me, stated), registry: registry! };
        }
        if (grant.client !== me) {
            throw new MemeplexClientError('invalid', `${grant.did} is not a grant to this client`);
        }
        if (grant.user !== shown.author) {
            throw new MemeplexClientError('invalid', `${grant.did} is not a grant from the publication's author`);
        }
        if (grant.registry !== registry) {
            throw new MemeplexClientError('invalid', `${grant.did} is not on the publication's registry`);
        }
        if (!allows(grant, shown.kind as string)) {
            throw new MemeplexClientError('invalid', `the grant does not allow a ${shown.kind}`);
        }

        return { memeplex: this.stated(grant, stated), registry: registry! };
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

// Who holds an object: its author, as its creation names them, and the
// controller and grant (none under the author's own key) of its last version
// that is not a deletion, which is who can change it or withdrew it; with the
// registry it was created on.
export interface Holder {
    author: string;
    controller?: string;
    grant?: string;
    registry?: string;
}

// An object as it was created and as its latest version holds it.
interface Holding extends Holder {
    created: Record<string, unknown>;
    latest: Record<string, unknown>;
    version: ResolvedVersion;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

const memeplexOf = (version?: ResolvedVersion): unknown => (version?.didDocumentData as { memeplex?: unknown } | undefined)?.memeplex;

// Who holds the object whose versions these are, or nothing when they hold no
// object. A deletion clears a DID's document, so the holder is read from the
// last version before it.
export function holderOf(versions: ResolvedVersion[]): Holder | undefined {
    const created = memeplexOf(versions[0]);
    const version = [...versions].reverse().find(each => !each.didDocumentMetadata?.deactivated);
    const held = memeplexOf(version);

    if (!isRecord(created) || typeof created.author !== 'string' || !isRecord(held)) {
        return undefined;
    }

    const controller = version?.didDocument?.controller;
    const registry = versions[0].didDocumentRegistration?.registry;

    return {
        author: created.author,
        ...(typeof controller === 'string' ? { controller } : {}),
        ...(typeof held.grant === 'string' ? { grant: held.grant } : {}),
        ...(typeof registry === 'string' ? { registry } : {}),
    };
}

// Refuses an edit that changes what is fixed at an object's creation.
function fixed(created: Record<string, unknown>, memeplex: Record<string, unknown>): void {
    for (const field of ['author', 'kind', 'target', 'continues', 'continuesVersion']) {
        if (created[field] !== memeplex[field]) {
            throw new MemeplexClientError('invalid', `an edit cannot change an object's ${field}`);
        }
    }
}

// The fields of an edit, with what the object's creation says it continues
// when the edit does not say: a caller edits a continuation as it edits any
// object, without stating what it continues.
function carried(created: Record<string, unknown>, object: ObjectFields): ObjectFields {
    return created.continues !== undefined && object.continues === undefined && object.continuesVersion === undefined
        ? { ...object, continues: created.continues, continuesVersion: created.continuesVersion }
        : object;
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

// A publication as an indexer returns it: with `labels` when asked with
// `labellers`, and for an article or paper whose body it has read, with the
// `preview` a list shows in place of the body.
export type Labelled = Publication & { labels?: Label[]; preview?: Preview };

// A publication as the indexer's `/publications` view returns it, with the
// relations its own author stated about it in other publications and the
// collections it is published in, and for a collection whose document the
// indexer has read, its contents.
export type Shown = Labelled & { related: Related[]; publishedIn: PublishedIn[]; walk?: PublishedIn; contents?: ContentsEntry[]; presentation?: string };

// The lists a read can name: whose word tags to give as labels, which authors to
// leave out, and which labels to mark as hiding a publication.
export interface ReadLists {
    labellers?: string[];
    hides?: string[];
    hideLabels?: string[];
}

// One tag on an object, as the indexer's `/tags` view lists it: who applied it,
// and each object that applies it with the version of the target it was put on
// and the grant it is held under at the version shown, which a tag its author
// holds under their own key does not have.
export interface AppliedTag {
    tag: string;
    authors: string[];
    // `head` is given for a tag continued across objects: the object that
    // holds the version shown, which is the one to withdraw. `passage` is the
    // tag's passage as published, given only where it names one.
    applied: { did?: string; head?: string; author: string; grant?: string; version: string; passage?: Passage }[];
}

// What was made of one object, as the indexer's `/responses` view gives it.
export interface ObjectResponses {
    boosts: Publication[];
    tags: AppliedTag[];
    // How many published replies its thread holds, replies to replies among them.
    replies: number;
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
    in?: string;
    q?: string;
    tag?: string;
    relation?: string;
    dids?: string[];
    versions?: string[];
}

// One entry of the indexer's `/revisions` view: what `/publications/:did`
// answers for that DID at that version, as its status and body.
export interface RevisionAnswer {
    did: string;
    versionId: string;
    status: number;
    body: unknown;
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
            if (params.in !== undefined) body.in = params.in;
            if (params.q !== undefined) body.q = params.q;
            if (params.tag !== undefined) body.tag = params.tag;
            if (params.relation !== undefined) body.relation = params.relation;
            if (params.dids !== undefined) body.dids = params.dids;
            if (params.versions !== undefined) body.versions = params.versions;

            return await this.get(path, absent, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        }

        const query = new URLSearchParams([
            ...(params.authors ?? []).map(author => ['author', author]),
            ...(params.kinds ?? []).map(kind => ['kind', kind]),
            ...(params.dids ?? []).map(did => ['did', did]),
            ...(params.versions ?? []).map(version => ['versionId', version]),
            ...listing('labellers', params.labellers),
            ...listing('hides', params.hides),
            ...listing('hideLabels', params.hideLabels),
        ]);

        if (params.limit !== undefined) query.set('limit', String(params.limit));
        if (params.offset !== undefined) query.set('offset', String(params.offset));
        if (params.titled !== undefined) query.set('titled', String(params.titled));
        if (params.versionId !== undefined) query.set('versionId', params.versionId);
        if (params.in !== undefined) query.set('in', params.in);
        if (params.q !== undefined) query.set('q', params.q);
        if (params.tag !== undefined) query.set('tag', params.tag);
        if (params.relation !== undefined) query.set('relation', params.relation);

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
    // `no-revision`. Either way, `related` lists the relations the object's
    // own author stated about it in other publications, and `publishedIn`
    // the collections it is published in. Without `versionId`, a collection
    // has `contents` once the indexer has read its document. With `in`, the
    // DID of a collection, `walk` gives the object's neighbours when that
    // collection and the collections in it are read depth first, where the
    // walk reaches the object.
    async publication(did: string, options: ReadLists & { versionId?: string; in?: string } = {}): Promise<Shown | undefined> {
        return await this.read(`/publications/${encodeURIComponent(did)}`, options, true) as Shown | undefined;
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

    // What others did to an author's objects, newest first: responses to them,
    // papers that list the author as a coauthor, and publications that mention
    // the author, each with `mentionedAt` where the mention began after the
    // creation. `kinds` limits the kinds returned.
    async activity(author: string, page: { limit?: number; offset?: number; kinds?: string[] } & ReadLists = {}): Promise<{ total: number; publications: (Labelled & { mentionedAt?: string })[] }> {
        return await this.read('/activity', { ...page, authors: [author] }) as { total: number; publications: (Labelled & { mentionedAt?: string })[] };
    }

    // The publications an author pinned to their profile, newest pin first,
    // each with the tag object that pins it (`pin`).
    async pinned(author: string, page: { limit?: number; offset?: number } & ReadLists = {}): Promise<{ total: number; publications: (Labelled & { pin: PinRef })[] }> {
        return await this.read('/pinned', { ...page, authors: [author] }) as { total: number; publications: (Labelled & { pin: PinRef })[] };
    }

    // The feeds an author has published and not withdrawn, newest first.
    async feeds(author: string, page: { limit?: number; offset?: number } = {}): Promise<{ total: number; publications: Publication[] }> {
        const query = new URLSearchParams([['author', author]]);

        if (page.limit !== undefined) query.set('limit', String(page.limit));
        if (page.offset !== undefined) query.set('offset', String(page.offset));

        return await this.get(`/feeds?${query}`) as { total: number; publications: Publication[] };
    }

    // The collections an author has published and not withdrawn, newest first.
    async collections(author: string, page: { limit?: number; offset?: number } = {}): Promise<{ total: number; publications: Publication[] }> {
        const query = new URLSearchParams([['author', author]]);

        if (page.limit !== undefined) query.set('limit', String(page.limit));
        if (page.offset !== undefined) query.set('offset', String(page.offset));

        return await this.get(`/collections?${query}`) as { total: number; publications: Publication[] };
    }

    // The grants a user has created, to any client, whatever their status.
    async grantsBy(user: string): Promise<FoundGrant[]> {
        return await this.get(`/grants?${new URLSearchParams([['user', user]])}`) as FoundGrant[];
    }

    // The replies under an object, each with its depth.
    async thread(did: string, options: ReadLists = {}): Promise<{ publication: Labelled; depth: number }[]> {
        return await this.read(`/threads/${encodeURIComponent(did)}`, options) as { publication: Labelled; depth: number }[];
    }

    // The boosts of an object, leaving out those by the authors in `hides`.
    async boosts(did: string, options: Pick<ReadLists, 'hides'> = {}): Promise<Publication[]> {
        return await this.read(`/boosts/${encodeURIComponent(did)}`, { hides: options.hides }) as Publication[];
    }

    // The publications, by any author, that state a relation to an object,
    // newest first, each with the relations it states to it (`stated`), or
    // with `relation` only those that state that one.
    async relations(
        did: string,
        page: { limit?: number; offset?: number; relation?: Relation } & ReadLists = {},
    ): Promise<{ total: number; publications: (Labelled & { stated: Stated[] })[] }> {
        return await this.read(`/relations/${encodeURIComponent(did)}`, page) as { total: number; publications: (Labelled & { stated: Stated[] })[] };
    }

    // What was made of each of some objects, at most 100, by DID: their boosts
    // and tags, as `boosts` and `tags` give them, and how many published
    // replies their threads hold. An object with no publication is given none.
    async responses(dids: string[], options: Pick<ReadLists, 'hides'> = {}): Promise<Record<string, ObjectResponses>> {
        return await this.read('/responses', { dids, hides: options.hides }) as Record<string, ObjectResponses>;
    }

    // Several objects, each as it was at a version, at most 50: for each, in
    // the order asked, the status and body that `publication` with that
    // `versionId` and the same lists is answered with.
    async revisions(asked: { did: string; versionId: string }[], options: ReadLists = {}): Promise<RevisionAnswer[]> {
        return await this.read('/revisions', {
            ...options, dids: asked.map(each => each.did), versions: asked.map(each => each.versionId),
        }) as RevisionAnswer[];
    }

    // The tags on an object, not counting those applied by the authors in `hides`.
    async tags(did: string, options: Pick<ReadLists, 'hides'> = {}): Promise<AppliedTag[]> {
        return await this.read(`/tags/${encodeURIComponent(did)}`, { hides: options.hides }) as AppliedTag[];
    }

    // The posts and papers whose version shown matches every word of `q` in
    // its title, subtitle, summary, inline text, own tags or, for an article
    // or a paper, its body, newest first by creation. `kinds` and `titled`
    // are as a timeline's.
    async search(q: string, page: FindPage = {}): Promise<Found> {
        return await this.read('/search', { ...page, q }) as Found;
    }

    // The posts and papers whose own `tags` include `tag`, and with
    // `labellers`, those to which one of them applied `tag` as a label,
    // newest first.
    async tagged(tag: string, page: FindPage = {}): Promise<Found> {
        return await this.read('/tagged', { ...page, tag }) as Found;
    }

    // Every post and paper published and not withdrawn, newest first.
    async recent(page: FindPage = {}): Promise<Found> {
        return await this.read('/recent', page) as Found;
    }

    // The authors whose claimed name matches every word of `q`, leaving out
    // those in `hides`, newest first by their latest publication.
    async authors(q: string, page: { limit?: number; offset?: number } & Pick<ReadLists, 'hides'> = {}): Promise<{ total: number; authors: FoundAuthor[] }> {
        return await this.read('/authors', { limit: page.limit, offset: page.offset, hides: page.hides, q }) as { total: number; authors: FoundAuthor[] };
    }
}

// The tag object that pins a publication to its author's profile: its first
// DID, its head where it is a chain, the grant it is held under, and the
// version of the publication it names.
export interface PinRef {
    did: string;
    head?: string;
    grant?: string;
    version: string;
}

// A page of a view that finds publications. `total` counts at most
// FIND_RESULTS, and `capped` says that more match than the view lists.
export type Found = { total: number; publications: Labelled[]; capped?: true };

// The page of a view that finds publications, and the lists it is read with.
export type FindPage = { limit?: number; offset?: number; kinds?: string[]; titled?: boolean } & ReadLists;

// An author found by name: the name it claims, which is a claim and not an
// identity, how many posts, papers and replies it has published, and when the
// latest was anchored.
export interface FoundAuthor {
    did: string;
    name: string;
    publications: number;
    latest: string;
}
