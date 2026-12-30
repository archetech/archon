import { ArchonError, InvalidParameterError, KeymasterError, MemeplexUnavailableError } from '@didcid/common/errors';
import type { DrawbridgeInterface, GatekeeperInterface } from '@didcid/clients/gatekeeper-types';
import type {
    MemeplexContinueOptions,
    MemeplexEditOptions,
    MemeplexGrantRequest,
    MemeplexGrantRequestOptions,
    MemeplexHandOverOptions,
    MemeplexObjectFields,
    MemeplexPublication,
    MemeplexPublishOptions,
    MemeplexWithdrawOptions,
} from '@didcid/keymaster/types';
import { PAPER_FILE_PROBLEM, PERMITTED_REGISTRIES, paperFileType, readCollectionOrWhy, readFeedOrWhy, validateGrant } from '@didcid/memeplex';
import type { PaperFile } from '@didcid/memeplex';
import { MemeplexClient, MemeplexClientError, allows } from '@didcid/memeplex/client';
import type { ClientGatekeeper, ClientKeymaster, ObjectFields, UsableGrant } from '@didcid/memeplex/client';
import { anchoredOn } from './grant.js';
import type Keymaster from './keymaster.js';

// Publishing Memeplex objects as an identity of the wallet, by default the
// current one: under its own key, as
// the author, or under a grant from a user to it, as that user's client
// (docs/plans/memeplex-reference-1436.md). The checks are those of the client
// library in @didcid/memeplex: the object is valid, it is on a registry
// Memeplex permits, a grant's scope allows its kind, and only its holder
// changes it. Whether the verifier attributes an object is not consulted
// here; `status` asks the node's indexer.
//
// The Python Keymaster has to do the same with no verifier, so nothing here
// may depend on the attribution rules (`attribute`, `readGrant`, `chains`, and
// the client library's `head`, `continue` and `continueOwn`, which find a
// publication's head by them).

// The kinds that refer to a body as their `content`, and the type of each
// body. A feed's or a collection's body is a JSON document with rules of its
// own, which return the rule it breaks.
const problemIn = (read: { problem: string } | object): string | undefined => ('problem' in read ? read.problem : undefined);
const BODIES: Record<string, { type: string; problem?: (text: string) => string | undefined }> = {
    post: { type: 'text/markdown' },
    paper: { type: 'text/markdown' },
    feed: { type: 'application/json', problem: text => problemIn(readFeedOrWhy(text)) },
    collection: { type: 'application/json', problem: text => problemIn(readCollectionOrWhy(text)) },
};
// A paper's files, which options `pdf` and `source` carry as base64.
const PAPER_FILES: PaperFile[] = ['pdf', 'source'];
// Standard base64 with its padding, and nothing else, so that both ports
// read the same bytes from the same text.
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
// What stands for the reference to a body or a file while the object is
// checked, before it is stored.
const UNSTORED = 'bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

const isRecord = (value: unknown): value is Record<string, any> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

const isPermitted = (registry: unknown): boolean => PERMITTED_REGISTRIES.some(permitted => permitted === registry);

// A grant as this file reads it from the grant's asset: who granted it, to
// which client, on which registry, and the scope its latest version states.
interface ReadGrant extends UsableGrant {
    client: string;
    // The creation, which is anchored once the grant is.
    creation: Record<string, any>;
    deleted: boolean;
}

// The private member of the Keymaster that the Memeplex code uses.
export interface MemeplexInternals {
    readonly gatekeeper: GatekeeperInterface;
}

export class Memeplex {
    constructor(private readonly keymaster: Keymaster, private readonly internals: MemeplexInternals) { }

    // A client library client acting as the identity named, or the current
    // identity when none is, and its DID. Naming one changes nothing in the
    // wallet, so other users of the wallet are not affected.
    private async client(identity?: string): Promise<{ client: MemeplexClient; me: string }> {
        if (identity !== undefined && identity !== null && (typeof identity !== 'string' || identity === '')) {
            throw new InvalidParameterError('options.identity: the name or DID of an identity in the wallet is needed');
        }

        const me = (await this.keymaster.fetchIdInfo(identity ?? undefined)).did;
        const client = new MemeplexClient({
            keymaster: this.keymaster as unknown as ClientKeymaster,
            gatekeeper: this.internals.gatekeeper as unknown as ClientGatekeeper,
            identity: me,
        });

        return { client, me };
    }

    // Runs a client library operation, reporting what it refuses as a
    // Keymaster error. One the node refused is `false`.
    private async run<T>(work: () => Promise<T>): Promise<T | false> {
        try {
            return await work();
        }
        catch (error) {
            if (error instanceof MemeplexClientError) {
                if (error.reason === 'refused') {
                    return false;
                }
                throw new InvalidParameterError(error.message);
            }
            throw error;
        }
    }

    private fields(object: unknown): ObjectFields {
        if (!isRecord(object) || typeof object.kind !== 'string') {
            throw new InvalidParameterError('object: an object with a kind is needed');
        }
        return object as ObjectFields;
    }

    private async lookup(id: unknown, label: string): Promise<string> {
        if (typeof id !== 'string' || id === '') {
            throw new InvalidParameterError(`${label}: a DID or an alias is needed`);
        }

        return this.keymaster.lookupDID(id);
    }

    // A grant from its asset: the creation's controller is the user, and its
    // `memeplexGrant` names the client; the latest version states the scope.
    // Whether the grant confers authority, and when, is the verifier's to say,
    // and is not read here.
    private async readGrant(id: unknown): Promise<ReadGrant> {
        const did = await this.lookup(id, 'grant');
        const [versions = []] = await this.internals.gatekeeper.resolveVersions([did]) as unknown as Record<string, any>[][];
        const creation = versions[0];
        const user = creation?.didDocument?.controller;
        const granted = creation?.didDocumentData?.memeplexGrant;

        if (!creation || creation.didDocumentRegistration?.type !== 'asset' || typeof user !== 'string' || validateGrant(granted) !== 'valid') {
            throw new InvalidParameterError(`grant: ${did} is not a Memeplex grant`);
        }

        const latest = versions[versions.length - 1];
        const deleted = latest.didDocumentMetadata?.deactivated === true;
        const scope = deleted ? granted : latest.didDocumentData?.memeplexGrant ?? granted;

        return {
            did,
            user,
            client: granted.client,
            registry: creation.didDocumentRegistration?.registry,
            ...(Array.isArray(scope.actions) ? { actions: scope.actions } : {}),
            creation,
            deleted,
        };
    }

    // A grant to the identity, which it can act under.
    private async grantToMe(id: unknown, me: string): Promise<ReadGrant> {
        const grant = await this.readGrant(id);

        if (grant.client !== me) {
            throw new InvalidParameterError(`grant: ${grant.did} is a grant to ${grant.client}, not to the identity`);
        }

        return grant;
    }

    // A grant that an object can be put under: not revoked, on a permitted
    // registry, and anchored there, since an object or a handover anchored no
    // later than its grant is never attributed.
    private live(grant: ReadGrant): ReadGrant {
        if (grant.deleted) {
            throw new InvalidParameterError(`grant: ${grant.did} is revoked`);
        }
        if (!isPermitted(grant.registry)) {
            throw new InvalidParameterError(`grant: ${grant.did} is on ${grant.registry}, which is not a registry an object may be published on`);
        }
        if (!anchoredOn(grant.creation, grant.registry)) {
            throw new InvalidParameterError(`grant: ${grant.did} is not anchored on ${grant.registry} yet`);
        }

        return grant;
    }

    // Refuses a registry the node does not anchor on, before a body is stored
    // for an object the node would not accept.
    private async supported(registry: string): Promise<void> {
        if (!(await this.keymaster.listRegistries()).includes(registry)) {
            throw new InvalidParameterError(`this node does not support ${registry}`);
        }
    }

    // The fields with a response's `targetVersion`, when it names a `target`
    // and no version of it: the version `current` names when it has the same
    // target, and otherwise the target's latest version on the node.
    private async withTargetVersion(fields: ObjectFields, current?: Record<string, any>): Promise<ObjectFields> {
        const { target } = fields;

        if (typeof target !== 'string' || fields.targetVersion !== undefined) {
            return fields;
        }
        if (current?.target === target && typeof current.targetVersion === 'string') {
            return { ...fields, targetVersion: current.targetVersion };
        }

        let versionId: string | undefined;

        try {
            versionId = (await this.keymaster.resolveDID(target)).didDocumentMetadata?.versionId;
        }
        catch (error) {
            if (!(error instanceof ArchonError)) {
                throw error;
            }
        }
        if (!versionId) {
            throw new InvalidParameterError(`object.target: the node resolves no version of ${target}`);
        }

        return { ...fields, targetVersion: versionId };
    }

    // The fields with what the options carry stored on the node and referred
    // to: `body` as `content`, the Markdown text of a post or paper or the
    // JSON document of a feed or a collection, stored exactly as given; and a
    // paper's `pdf` and `source`, given as base64, as `pdf` and `source`, with
    // the type their bytes show. A document that breaks a rule of its kind is
    // refused, since a reader ignores it, and so is a file that is not what
    // its option names. `check` refuses what the operation would refuse, so
    // that nothing is stored for an object that would not be published: what
    // is stored is pinned, and nothing unpins it.
    private async withStored(fields: ObjectFields, options: { body?: unknown; pdf?: unknown; source?: unknown }, check: (fields: ObjectFields) => Promise<unknown>): Promise<ObjectFields> {
        const { body } = options;
        const placeholders: Record<string, { cid: string; type: string; bytes: number }> = {};
        const store: Array<{ field: string; type: string; bytes: number; add: () => Promise<string> }> = [];

        if (body !== undefined && body !== null) {
            if (typeof body !== 'string' || body.length === 0) {
                throw new InvalidParameterError('options.body: the text of a post or paper, or the JSON document of a feed or collection, is needed');
            }

            const kind = BODIES[fields.kind];

            if (!kind) {
                throw new InvalidParameterError(`options.body: a ${fields.kind} has no body`);
            }

            const problem = kind.problem?.(body);

            if (problem !== undefined) {
                throw new InvalidParameterError(`options.body: ${problem}`);
            }

            store.push({ field: 'content', type: kind.type, bytes: new TextEncoder().encode(body).length, add: () => this.internals.gatekeeper.addText(body) });
        }

        for (const file of PAPER_FILES) {
            const given = options[file];

            if (given === undefined || given === null) {
                continue;
            }
            if (typeof given !== 'string' || given === '' || !BASE64.test(given)) {
                throw new InvalidParameterError(`options.${file}: the file's bytes in base64 are needed`);
            }
            if (fields.kind !== 'paper') {
                throw new InvalidParameterError(`options.${file}: a ${fields.kind} has no ${file === 'pdf' ? 'PDF' : 'source'}`);
            }

            const data = Buffer.from(given, 'base64');
            const type = paperFileType(file, data);

            if (!type) {
                throw new InvalidParameterError(`options.${file}: ${PAPER_FILE_PROBLEM[file]}`);
            }

            store.push({ field: file, type, bytes: data.length, add: () => this.internals.gatekeeper.addData(data) });
        }

        if (store.length === 0) {
            return fields;
        }

        for (const each of store) {
            placeholders[each.field] = { cid: UNSTORED, type: each.type, bytes: each.bytes };
        }

        await this.run(() => check({ ...fields, ...placeholders }));

        const stored: Record<string, { cid: string; type: string; bytes: number }> = {};

        for (const each of store) {
            stored[each.field] = { cid: await each.add(), type: each.type, bytes: each.bytes };
        }

        return { ...fields, ...stored };
    }

    // Creates a grant request as the identity: an asset on
    // hyperswarm, valid for an hour, that a wallet answers with a grant.
    async requestGrant(name: string, options: MemeplexGrantRequestOptions = {}): Promise<MemeplexGrantRequest> {
        if (typeof name !== 'string' || name.trim() === '') {
            throw new InvalidParameterError('name: the name of the client is needed');
        }

        let { registries } = options;
        const { actions } = options;

        if (registries === undefined || registries === null) {
            const supported = await this.keymaster.listRegistries();

            registries = PERMITTED_REGISTRIES.filter(registry => supported.includes(registry));
            if (registries.length === 0) {
                throw new InvalidParameterError(`registries: this node supports none of ${PERMITTED_REGISTRIES.join(', ')}`);
            }
        }
        else if (!Array.isArray(registries) || registries.length === 0 || !registries.every(isPermitted)) {
            throw new InvalidParameterError(`registries: one or more of ${PERMITTED_REGISTRIES.join(', ')} are needed`);
        }

        const { client } = await this.client(options.identity);
        const made = await this.run(() => client.requestGrant({ name, registries, ...(actions === undefined || actions === null ? {} : { actions }) }));

        if (!made) {
            throw new KeymasterError('the node did not accept the grant request');
        }

        return { did: made.did, link: made.link, request: made.request as unknown as Record<string, unknown> };
    }

    // Publishes an object, under a grant to the identity or under its
    // own key on a registry. Returns the object's DID.
    async publish(object: MemeplexObjectFields, options: MemeplexPublishOptions = {}): Promise<string> {
        const fields = this.fields(object);
        const { grant, registry } = options;

        if ((grant === undefined || grant === null) === (registry === undefined || registry === null)) {
            throw new InvalidParameterError('options: a grant or a registry is needed, and not both');
        }

        const { client, me } = await this.client(options.identity);
        let published: string | false;

        // createAsset puts a local identity's assets on `local` whatever
        // registry is asked for, and Memeplex attributes nothing there.
        if ((await this.keymaster.resolveDID(me, { confirm: true })).didDocumentRegistration?.registry === 'local') {
            throw new InvalidParameterError('the identity is on the local registry, so what it creates is on local, where Memeplex attributes nothing');
        }

        if (grant !== undefined && grant !== null) {
            const read = this.live(await this.grantToMe(grant, me));

            await this.supported(read.registry);
            if (!allows(read, fields.kind)) {
                throw new InvalidParameterError(`grant: ${read.did} does not allow a ${fields.kind}`);
            }

            const stated = await this.withStored(await this.withTargetVersion(fields), options, checked => client.check(read, checked));

            published = await this.run(() => client.publish(read, stated));
        }
        else {
            if (!isPermitted(registry)) {
                throw new InvalidParameterError(`options.registry: ${registry} is not a registry an object may be published on (${PERMITTED_REGISTRIES.join(', ')})`);
            }

            await this.supported(registry as string);

            const stated = await this.withStored(await this.withTargetVersion(fields), options, checked => client.checkOwn(checked));

            published = await this.run(() => client.publishOwn(registry as string, stated));
        }

        if (!published) {
            throw new KeymasterError('the node did not accept the object');
        }

        return published;
    }

    // The grant an object is held under at its latest version, read only when it is one the
    // identity can act under, or undefined for an object held under
    // a key.
    private async heldGrant(client: MemeplexClient, did: string, me: string): Promise<ReadGrant | undefined> {
        const held = await this.run(() => client.grantOf(did));

        if (held === undefined || held === false) {
            return undefined;
        }

        const grant = await this.readGrant(held);

        if (grant.client !== me) {
            throw new InvalidParameterError(`${did} is held by ${grant.client} under ${grant.did}, not by the identity`);
        }

        return grant;
    }

    // Replaces an object the identity holds with another version of
    // it, under the grant or the key it is held under.
    async edit(id: string, object: MemeplexObjectFields, options: MemeplexEditOptions = {}): Promise<boolean> {
        const fields = this.fields(object);
        const did = await this.lookup(id, 'did');
        const { client, me } = await this.client(options.identity);
        const grant = await this.heldGrant(client, did, me);
        let current: Record<string, any> | undefined;

        if (typeof fields.target === 'string' && fields.targetVersion === undefined) {
            current = (await this.keymaster.resolveDID(did)).didDocumentData as Record<string, any> | undefined;
        }

        const targeted = await this.withTargetVersion(fields, current?.memeplex);
        const stated = await this.withStored(targeted, options, grant
            ? checked => client.check(grant, checked, did)
            : checked => client.checkOwn(checked, did));
        const edited = await this.run(() => grant ? client.edit(did, grant, stated) : client.editOwn(did, stated));

        return edited !== false;
    }

    // Withdraws an object the identity holds.
    async withdraw(id: string, options: MemeplexWithdrawOptions = {}): Promise<boolean> {
        const did = await this.lookup(id, 'did');
        const { client, me } = await this.client(options.identity);
        const grant = await this.heldGrant(client, did, me);
        const withdrawn = await this.run(() => grant ? client.withdraw(did, grant) : client.withdrawOwn(did));

        return withdrawn !== false;
    }

    // Hands an object the identity holds to its author, or to the client of
    // a grant from its author on its registry.
    async handOver(id: string, grant?: string, options: MemeplexHandOverOptions = {}): Promise<boolean> {
        const did = await this.lookup(id, 'did');
        const to = grant === undefined || grant === null ? undefined : this.live(await this.readGrant(grant));
        const { client } = await this.client(options.identity);
        const handed = await this.run(() => client.handOverTo(did, to));

        return handed !== false;
    }

    // Creates an object that continues the object `id` at one of its
    // versions, by default its latest that is not a deletion, so that the
    // author can go on changing a publication that another client holds.
    // Under a grant to the identity, the continuation is published for the
    // grant's user; with none, under the identity's own key,
    // as the author. It is created on the object's registry, and returns its
    // DID.
    //
    // It continues the object it is given. Whether that object is the head of
    // its publication, and whether the version is attributed, are the
    // verifier's to say and are not checked: a continuation of anything else
    // is created and does not count. A caller continues the head, which
    // `status` reports.
    async continue(id: string, options: MemeplexContinueOptions = {}): Promise<string> {
        const did = await this.lookup(id, 'did');
        const { grant, versionId, changes } = options;

        if (versionId !== undefined && versionId !== null && (typeof versionId !== 'string' || versionId === '')) {
            throw new InvalidParameterError('options.versionId: a version ID is needed');
        }
        if (changes !== undefined && changes !== null && !isRecord(changes)) {
            throw new InvalidParameterError('options.changes: an object of fields is needed');
        }

        // A field given as null is removed, which JSON cannot say otherwise.
        const changed = Object.fromEntries(Object.entries(changes ?? {}).map(([key, value]) => [key, value === null ? undefined : value]));
        const { client, me } = await this.client(options.identity);

        if ((await this.keymaster.resolveDID(me, { confirm: true })).didDocumentRegistration?.registry === 'local') {
            throw new InvalidParameterError('the identity is on the local registry, so what it creates is on local, where Memeplex attributes nothing');
        }

        const read = grant === undefined || grant === null ? undefined : this.live(await this.grantToMe(grant, me));
        const at = { ...(versionId ? { version: versionId } : {}), ...(read ? { grant: read } : {}) };
        // The version as it is, under the grant or key, before any change:
        // the registry is the object's, and a body or a file is stored only for a
        // continuation that would be created.
        const unchanged = await this.run(() => client.checkContinuation(did, at));

        if (!unchanged) {
            throw new KeymasterError('the node did not accept the object');
        }

        await this.supported(unchanged.registry);

        // The version checked is the one continued, even if the object gains
        // a version while a body or a file is stored.
        const checked = { ...at, version: unchanged.memeplex.continuesVersion as string };
        const stated = await this.withStored({ kind: unchanged.memeplex.kind as string, ...changed }, options,
            fields => client.checkContinuation(did, checked, fields));
        const continued = await this.run(() => client.continueAt(did, checked, stated));

        if (!continued) {
            throw new KeymasterError('the node did not accept the object');
        }

        return continued;
    }

    // What the node's Memeplex indexer reports for an object, read through
    // Drawbridge, or null when the indexer has no attributed publication of it.
    // For an object that continues another and is not part of its
    // publication, it is `{ state: 'none', did, continuation }`, with the
    // indexer's reason.
    async status(id: string): Promise<MemeplexPublication | null> {
        const drawbridge = this.internals.gatekeeper as DrawbridgeInterface;

        if (typeof drawbridge.getMemeplexPublication !== 'function') {
            throw new MemeplexUnavailableError('the Gatekeeper connection is not Drawbridge, which serves the node\'s Memeplex indexer');
        }

        const did = await this.lookup(id, 'did');
        const { status, body } = await drawbridge.getMemeplexPublication(did);
        const reason = isRecord(body) ? body.reason : undefined;
        const said = isRecord(body) && typeof body.error === 'string' ? ': ' + body.error : '';

        if (status === 200) {
            if (!isRecord(body) || typeof body.state !== 'string') {
                throw new KeymasterError('the node\'s Memeplex indexer answered with something that is not a publication');
            }
            return body as MemeplexPublication;
        }
        if (status === 404 && reason === 'no-publication') {
            const continuation = isRecord(body) && typeof body.continuation === 'string' ? body.continuation : undefined;

            return continuation === undefined ? null : { state: 'none', did, continuation };
        }
        if (status === 501) {
            throw new MemeplexUnavailableError('this node runs no Memeplex indexer');
        }
        if (status === 404) {
            throw new MemeplexUnavailableError('this node serves no Memeplex indexer at /memeplex: its Gatekeeper connection is not Drawbridge, or its Drawbridge does not have the mount');
        }
        if (status === 502 || status === 504) {
            throw new MemeplexUnavailableError('the node\'s Memeplex indexer did not answer');
        }
        if (status === 503) {
            throw new MemeplexUnavailableError(`the node's Memeplex indexer is not ready${said}`);
        }

        throw new KeymasterError(`the node's Memeplex indexer answered ${status}${said}`);
    }
}
