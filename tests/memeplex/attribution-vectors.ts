import type { ResolvedVersion, Publication } from '@didcid/memeplex';
import { agent, blockTime, cid, exported, prove } from './grant-vectors.ts';
import type { Receipt, Signer, Step } from './grant-vectors.ts';

// Builds tests/fixtures/memeplex-v1-attribution-vectors.json: the versions of an
// object and of its grant, both as a Gatekeeper resolves them, with the
// publication a verifier should derive from the pair.
//
// As in grant-vectors.ts, every history is signed with fixed keys and imported
// into a Gatekeeper with its chain receipts and their blocks.

const REGISTRY = 'BTC:mainnet';

// What a case expects of each version: its outcome and, when it is not attributed,
// why. The operation's identity and position are in the history.
export type Expected = { outcome: string; reason?: string; validity?: string; grant?: string; authority?: string };

export interface AttributionCase {
    name: string;
    object: ResolvedVersion[];
    grant: ResolvedVersion[];
    // The versions of the other grants the object's versions name.
    grants?: ResolvedVersion[][];
    expect: {
        state: Publication['state'];
        current?: number;
        versions: Expected[];
        // The object the publication shows.
        memeplex?: Record<string, unknown>;
    };
}

// One object of a chain case: its versions and those of every grant they name.
export interface ChainObject {
    versions: ResolvedVersion[];
    grants: ResolvedVersion[][];
}

// What a chain case expects of each object, by the index of objects in the
// case. The publication of a chain gives the objects of the chain, and each
// version as the object it is of and its outcome, or its reason when it is not
// attributed. An object that is in no publication gives its state and, if it
// names one it continues, why it is not part of that one's publication.
export type ChainExpected =
    | { state: Publication['state']; chain: number[]; versions: [number, string][]; current: number; memeplex: Record<string, unknown> }
    | { state: Publication['state']; continuation?: string };

export interface ChainCase {
    name: string;
    objects: ChainObject[];
    expect: ChainExpected[];
}

type Operation = Record<string, unknown>;

// The block that anchors an operation, and where in the block when a case
// chooses it.
export type Anchor = number | ({ block: number } & Receipt);

const blockOf = (at?: Anchor) => typeof at === 'object' ? at.block : at;
const anchoredAt = (at?: Anchor): Pick<Step, 'block' | 'receipt'> => {
    if (typeof at !== 'object') {
        return { block: at };
    }

    const { block, ...receipt } = at;
    return { block, receipt };
};

// An asset's history under construction: its operations and the block of each.
export class History {
    steps: Step[] = [];
    did = '';

    static async create(by: Signer, data: Operation, block?: Anchor, registration: Operation = {}, signedAt?: number) {
        const history = new History();
        const time = blockTime((signedAt ?? blockOf(block) ?? 5000) - 1);
        const operation = prove({
            type: 'create',
            created: time,
            registration: { version: 1, type: 'asset', registry: REGISTRY, ...registration },
            controller: by.did,
            data,
        }, by.keypair, `${by.did}#key-1`, time);

        history.did = `did:cid:${await cid(operation)}`;
        history.steps.push({ operation, ...anchoredAt(block), registry: (registration.registry as string) ?? REGISTRY });
        return history;
    }

    private async add(by: Signer, body: Operation, block?: Anchor, signedAt?: number) {
        const time = blockTime((signedAt ?? blockOf(block) ?? 5000) - 1);
        const operation = prove({ ...body, did: this.did, previd: await cid(this.steps.at(-1)!.operation) },
            by.keypair, `${by.did}#key-1`, time);

        this.steps.push({ operation, ...anchoredAt(block), registry: this.steps[0].registry });
        return this;
    }

    update(by: Signer, doc: Operation, block?: Anchor, signedAt?: number) {
        return this.add(by, { type: 'update', doc }, block, signedAt);
    }

    delete(by: Signer, block?: Anchor) {
        return this.add(by, { type: 'delete' }, block);
    }

    document(controller: Signer, more: Operation = {}) {
        return { '@context': ['https://www.w3.org/ns/did/v1'], id: this.did, controller: controller.did, ...more };
    }
}

// The signed operations behind the exported histories, each under its
// canonical CID, which is the `versionId` of the version it made.
type Operations = Record<string, Operation>;

async function exportedFrom(operations: Operations, agents: Signer[], steps: Step[]): Promise<ResolvedVersion[]> {
    for (const { operation } of steps) {
        operations[await cid(operation)] = operation;
    }
    return (await exported(agents, steps)).history;
}

export async function build(): Promise<{
    description: string; registry: string; cases: AttributionCase[]; chains: ChainCase[];
    signers: Operation[]; operations: Operations;
}> {
    const user = await agent(0x31);
    const client = await agent(0x32);
    const other = await agent(0x33);
    const agents = [user, client, other];
    // Another client of the user's, which objects are handed over to.
    const second = await agent(0x34);
    const everyone = [...agents, second];
    const operations: Operations = {};
    const history = (steps: Step[]) => exportedFrom(operations, everyone, steps);
    const request = 'did:cid:bagaaierarequestrequestrequestrequestrequestrequestrequestre';
    const cases: AttributionCase[] = [];
    const target = `did:cid:${await cid({ target: 1 })}`;
    const [version1, version2] = [await cid({ version: 1 }), await cid({ version: 2 })];

    const attributed: Expected = { outcome: 'attributed' };
    const pending: Expected = { outcome: 'pending' };
    const not = (reason: string, detail: Partial<Expected> = {}): Expected => ({ outcome: 'unattributed', reason, ...detail });
    const outside = (authority: string) => not('authority', { authority });
    const follows = not('follows-unattributed');

    // An operation at a place in the one batch of a block's one transaction, or
    // in a transaction of its own at a place in the block, with a batch of its own.
    const inBatch = (block: number, opidx: number): { block: number } & Receipt =>
        ({ block, txid: `tx-${block}`, index: 0, batch: `did:cid:batch-${block}`, opidx });
    const inTransaction = (block: number, index: number): { block: number } & Receipt =>
        ({ block, txid: `tx-${block}-${index}`, index, batch: `did:cid:batch-${block}-${index}`, opidx: 0 });
    const SOLANA = { registry: 'SOL:mainnet-beta' };

    // An object its author publishes under their own key names no grant, and
    // is handed over with no grant versions. `others` are the other grants its
    // versions name, which it is handed over to.
    const add = async (name: string, object: History, grant: History | undefined, expect: AttributionCase['expect'], others: History[] = []) => {
        cases.push({
            name,
            object: await history(object.steps),
            grant: grant ? await history(grant.steps) : [],
            ...(others.length > 0 ? { grants: await Promise.all(others.map(other => history(other.steps))) } : {}),
            expect,
        });
    };

    let grants = 0;
    const grantData = (more: Operation = {}, to: Signer = client) =>
        ({ memeplexGrant: { v: 1, client: to.did, request: `${request}${grants++}`, ...more } });
    const live = () => History.create(user, grantData(), 100);
    const revoked = async (at: Anchor) => (await live()).delete(user, at);

    const post = (grant: History, more: Operation = {}) =>
        ({ memeplex: { v: 1, author: user.did, grant: grant.did, kind: 'post', text: 'First.', ...more } });
    const rating = (grant: History, value: number, more: Operation = {}) => ({
        memeplex: { v: 1, author: user.did, grant: grant.did, kind: 'rating', target, targetVersion: version1, rating: value, min: 1, max: 5, ...more },
    });
    const tag = (grant: History) =>
        ({ memeplex: { v: 1, author: user.did, grant: grant.did, kind: 'tag', target, targetVersion: version1, tag: 'archon' } });

    // Published, edited, withdrawn.
    {
        const grant = await live();
        const data = post(grant);
        await add('created under a live grant', await History.create(client, data, 200), grant,
            { state: 'published', current: 0, versions: [attributed], memeplex: data.memeplex });
    }
    {
        const grant = await live();
        const edited = post(grant, { text: 'Second.' });
        const object = await (await History.create(client, post(grant), 200)).update(client, { didDocumentData: edited }, 300);
        await add('edited', object, grant, { state: 'published', current: 1, versions: [attributed, attributed], memeplex: edited.memeplex });
    }
    {
        const grant = await live();
        const data = post(grant);
        const object = await (await History.create(client, data, 200)).delete(client, 300);
        await add('withdrawn', object, grant, { state: 'withdrawn', current: 1, versions: [attributed, attributed], memeplex: data.memeplex });
    }
    {
        const grant = await live();
        const edited = post(grant, { text: 'Second.' });
        const object = await History.create(client, post(grant), 200);
        await object.update(client, {
            didDocument: object.document(client),
            didDocumentData: edited,
            didDocumentRegistration: { version: 1, type: 'asset', registry: REGISTRY },
        }, 300);
        await add('edited with a whole-document update', object, grant,
            { state: 'published', current: 1, versions: [attributed, attributed], memeplex: edited.memeplex });
    }

    // Identity is the controller and the registry, not the whole document.
    {
        const grant = await live();
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await object.update(client, { didDocument: object.document(client, { service: [] }) }, 300);
        await object.delete(client, 350);
        await add('its document changed but not its controller, then withdrawn', object, grant,
            { state: 'withdrawn', current: 2, versions: [attributed, attributed, attributed], memeplex: data.memeplex });
    }

    // The plan's example: an edit, a revocation, then a deletion that comes too late.
    {
        const grant = await revoked(400);
        const edited = rating(grant, 2);
        const object = await History.create(client, rating(grant, 4), 200);
        await object.update(client, { didDocumentData: edited }, 300);
        await object.delete(client, 500);
        await add('deleted after its grant was revoked', object, grant,
            { state: 'published', current: 1, versions: [attributed, attributed, outside('after-end')], memeplex: edited.memeplex });
    }
    {
        const grant = await revoked(400);
        const edited = rating(grant, 2);
        const object = await History.create(client, rating(grant, 4), 200);
        await object.update(client, { didDocumentData: edited }, 300);
        await object.delete(client, 350);
        await add('deleted before its grant was revoked', object, grant,
            { state: 'withdrawn', current: 2, versions: [attributed, attributed, attributed], memeplex: edited.memeplex });
    }
    {
        const grant = await revoked(inBatch(400, 0));
        const data = post(grant);
        const object = await (await History.create(client, data, 200)).update(client, { didDocumentData: post(grant, { text: 'Late.' }) }, inBatch(400, 1));
        await add('edited in the batch that revoked its grant, after the revocation', object, grant,
            { state: 'published', current: 0, versions: [attributed, outside('after-end')], memeplex: data.memeplex });
    }
    {
        const grant = await revoked(inBatch(400, 1));
        const edited = post(grant, { text: 'In time.' });
        const object = await (await History.create(client, post(grant), 200)).update(client, { didDocumentData: edited }, inBatch(400, 0));
        await add('edited in the batch that revoked its grant, before the revocation', object, grant,
            { state: 'published', current: 1, versions: [attributed, attributed], memeplex: edited.memeplex });
    }
    {
        const grant = await revoked(inTransaction(400, 2));
        const edited = post(grant, { text: 'In time.' });
        const object = await (await History.create(client, post(grant), 200)).update(client, { didDocumentData: edited }, inTransaction(400, 1));
        await add('edited in an earlier transaction of the block that revoked its grant', object, grant,
            { state: 'published', current: 1, versions: [attributed, attributed], memeplex: edited.memeplex });
    }
    // A signature can be backdated. A block cannot.
    {
        const grant = await revoked(400);
        await add('signed before the revocation, anchored after it', await History.create(client, post(grant), 500, {}, 300), grant,
            { state: 'none', versions: [outside('after-end')] });
    }
    {
        const grant = await live();
        await add('anchored before its grant', await History.create(client, post(grant), 50), grant,
            { state: 'none', versions: [outside('before-grant')] });
    }
    // In the block of its grant: ordered where the chain orders the two.
    {
        const grant = await History.create(user, grantData(), inBatch(100, 0));
        const data = post(grant);
        await add('created in its grant\'s batch, after the grant', await History.create(client, data, inBatch(100, 1)), grant,
            { state: 'published', current: 0, versions: [attributed], memeplex: data.memeplex });
    }
    {
        const grant = await History.create(user, grantData(), inBatch(100, 1));
        await add('created in its grant\'s batch, before the grant', await History.create(client, post(grant), inBatch(100, 0)), grant,
            { state: 'none', versions: [outside('before-grant')] });
    }
    {
        const grant = await History.create(user, grantData(), inTransaction(100, 1));
        const data = post(grant);
        await add('created in a later transaction of its grant\'s block', await History.create(client, data, inTransaction(100, 2)), grant,
            { state: 'published', current: 0, versions: [attributed], memeplex: data.memeplex });
    }
    {
        const grant = await History.create(user, grantData(), inTransaction(100, 2));
        await add('created in an earlier transaction of its grant\'s block', await History.create(client, post(grant), inTransaction(100, 1)), grant,
            { state: 'none', versions: [outside('before-grant')] });
    }
    {
        // A Solana receipt's index is the instruction's place in its
        // transaction. Two transactions of one block are ordered by it, and
        // can tie.
        const grant = await History.create(user, grantData(), inTransaction(100, 0), SOLANA);
        const data = post(grant);
        await add('created in another transaction of its grant\'s Solana block, at a higher index',
            await History.create(client, data, inTransaction(100, 1), SOLANA), grant,
            { state: 'published', current: 0, versions: [attributed], memeplex: data.memeplex });
    }
    {
        const grant = await History.create(user, grantData(), inTransaction(100, 0), SOLANA);
        await add('created in another transaction of its grant\'s Solana block, at the same index and place in its batch',
            await History.create(client, post(grant), { ...inTransaction(100, 0), txid: 'tx-100-other', batch: 'did:cid:batch-100-other' }, SOLANA), grant,
            { state: 'none', versions: [outside('before-grant')] });
    }
    {
        const grant = await History.create(user, grantData(), { ...inTransaction(100, 0), batch: 'did:cid:batch-100-a' }, SOLANA);
        const data = post(grant);
        await add('created by a later instruction of its grant\'s transaction on Solana',
            await History.create(client, data, { ...inTransaction(100, 0), index: 1, batch: 'did:cid:batch-100-b' }, SOLANA), grant,
            { state: 'published', current: 0, versions: [attributed], memeplex: data.memeplex });
    }
    {
        const grant = await History.create(user, grantData(), inBatch(100, 0));
        await add('anchored at the same position as its grant', await History.create(client, post(grant), inBatch(100, 0)), grant,
            { state: 'none', versions: [outside('before-grant')] });
    }

    // Whose grant it is.
    {
        const grant = await History.create(other, grantData(), 100);
        await add('a grant its author did not create', await History.create(client, post(grant), 200), grant,
            { state: 'none', versions: [not('author')] });
    }
    {
        const grant = await History.create(other, grantData(), 100);
        await grant.update(other, { didDocument: grant.document(user) }, 150);
        await add('a grant created by another and transferred to the author', await History.create(client, post(grant), 200), grant,
            { state: 'none', versions: [not('author')] });
    }
    {
        const grant = await live();
        await add('created by an agent that is not the client', await History.create(other, post(grant), 200), grant,
            { state: 'none', versions: [not('publisher')] });
    }
    {
        const grant = await live();
        await add('created by the author directly', await History.create(user, post(grant), 200), grant,
            { state: 'none', versions: [not('publisher')] });
    }
    {
        const grant = await History.create(user, grantData({}, user), 100);
        await add('a grant that names its own creator', await History.create(user, post(grant), 200), grant,
            { state: 'none', versions: [not('grant-void', { grant: 'client-is-user' })] });
    }
    {
        const grant = await live();
        const another = await live();
        await add('handed the history of a different grant', await History.create(client, post(grant), 200), another,
            { state: 'none', versions: [not('grant-mismatch')] });
    }

    // Scope and expiry.
    {
        const grant = await History.create(user, grantData({ expiresAt: blockTime(300) }), 100);
        const data = post(grant);
        const object = await (await History.create(client, data, 200)).update(client, { didDocumentData: post(grant, { text: 'Late.' }) }, 350);
        await add('edited after its grant expired', object, grant,
            { state: 'published', current: 0, versions: [attributed, outside('expired')], memeplex: data.memeplex });
    }
    const narrowed = async (at: Anchor = 300, registration: Operation = {}) => {
        const grant = await History.create(user, grantData(), 100, registration);
        const data = grant.steps[0].operation.data as { memeplexGrant: Operation };
        await grant.update(user, { didDocumentData: { memeplexGrant: { ...data.memeplexGrant, actions: ['memeplex:tag'] } } }, at);
        return grant;
    };
    {
        const grant = await narrowed();
        const edited = post(grant, { text: 'Second.' });
        const object = await (await History.create(client, post(grant), 200)).update(client, { didDocumentData: edited }, 350);
        await add('edited after the grant stopped permitting its kind', object, grant,
            { state: 'published', current: 1, versions: [attributed, attributed], memeplex: edited.memeplex });
    }
    {
        const grant = await narrowed();
        await add('a kind the grant no longer permits', await History.create(client, post(grant), 350), grant,
            { state: 'none', versions: [outside('scope')] });
    }
    {
        const grant = await narrowed();
        const data = tag(grant);
        await add('a kind the grant still permits', await History.create(client, data, 350), grant,
            { state: 'published', current: 0, versions: [attributed], memeplex: data.memeplex });
    }
    {
        const grant = await narrowed(inBatch(300, 0));
        await add('a kind the grant stops permitting, created in its batch after the scope update', await History.create(client, post(grant), inBatch(300, 1)), grant,
            { state: 'none', versions: [outside('scope')] });
    }
    {
        const grant = await narrowed(inBatch(300, 1));
        const data = post(grant);
        await add('a kind the grant stops permitting, created in its batch before the scope update', await History.create(client, data, inBatch(300, 0)), grant,
            { state: 'published', current: 0, versions: [attributed], memeplex: data.memeplex });
    }
    {
        const grant = await narrowed(inTransaction(300, 0), SOLANA);
        const data = tag(grant);
        await add('created in another transaction of the Solana block of a scope update, at a higher index',
            await History.create(client, data, inTransaction(300, 1), SOLANA), grant,
            { state: 'published', current: 0, versions: [attributed], memeplex: data.memeplex });
    }
    {
        const grant = await narrowed(inTransaction(300, 0), SOLANA);
        await add('created in another transaction of the Solana block of a scope update, at the same index and place in its batch',
            await History.create(client, tag(grant), { ...inTransaction(300, 0), txid: 'tx-300-other', batch: 'did:cid:batch-300-other' }, SOLANA), grant,
            { state: 'none', versions: [outside('unordered')] });
    }

    // Pending evidence.
    {
        const grant = await live();
        await add('creation not anchored', await History.create(client, post(grant)), grant, { state: 'pending', versions: [pending] });
    }
    {
        const grant = await History.create(user, grantData());
        await add('grant not anchored', await History.create(client, post(grant), 200), grant, { state: 'pending', versions: [pending] });
    }
    {
        const grant = await live();
        const data = post(grant);
        const object = await (await History.create(client, data, 200)).update(client, { didDocumentData: post(grant, { text: 'Second.' }) });
        await add('edit not anchored', object, grant, { state: 'published', current: 0, versions: [attributed, pending], memeplex: data.memeplex });
    }

    // An edit that fails ends attribution and erases nothing.
    {
        const grant = await live();
        const data = rating(grant, 4);
        const object = await History.create(client, data, 200);
        await object.update(client, { didDocumentData: rating(grant, 9) }, 300);
        await object.delete(client, 350);
        await add('an invalid edit, then a deletion', object, grant, {
            state: 'published', current: 0, memeplex: data.memeplex,
            versions: [attributed, not('invalid', { validity: 'rating-bounds' }), follows],
        });
    }
    {
        const grant = await live();
        const data = post(grant);
        const object = await (await History.create(client, data, 200)).update(client, { didDocumentData: {} }, 300);
        await add('its object removed from its data', object, grant,
            { state: 'published', current: 0, versions: [attributed, not('invalid', { validity: 'schema' })], memeplex: data.memeplex });
    }
    {
        const grant = await live();
        const data = rating(grant, 4);
        const object = await (await History.create(client, data, 200))
            .update(client, { didDocumentData: rating(grant, 4, { target: `did:cid:${await cid({ target: 2 })}` }) }, 300);
        await add('its target changed', object, grant,
            { state: 'published', current: 0, versions: [attributed, not('identity')], memeplex: data.memeplex });
    }
    {
        const grant = await live();
        const edited = rating(grant, 3, { targetVersion: version2 });
        const object = await (await History.create(client, rating(grant, 4), 200)).update(client, { didDocumentData: edited }, 300);
        await add('its target version changed', object, grant,
            { state: 'published', current: 1, versions: [attributed, attributed], memeplex: edited.memeplex });
    }
    {
        const grant = await live();
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await object.update(client, { didDocument: object.document(other) }, 300);
        await object.update(other, { didDocumentData: post(grant, { text: 'Not mine.' }) }, 350);
        await add('transferred, then edited by its new controller', object, grant,
            { state: 'published', current: 0, versions: [attributed, not('identity'), follows], memeplex: data.memeplex });
    }
    {
        const grant = await live();
        const data = post(grant);
        const object = await (await History.create(client, data, 200))
            .update(client, { didDocumentRegistration: { version: 1, type: 'asset', registry: 'ZEC:mainnet' } }, 300);
        await add('moved to another registry', object, grant,
            { state: 'published', current: 0, versions: [attributed, not('identity')], memeplex: data.memeplex });
    }

    // A creation that cannot be attributed.
    {
        const grant = await live();
        await add('on a registry that is not its grant\'s', await History.create(client, post(grant), 200, { registry: 'ZEC:mainnet' }), grant,
            { state: 'none', versions: [not('registry')] });
    }
    {
        const grant = await live();
        await add('created with validUntil', await History.create(client, post(grant), 200, { validUntil: '2099-01-01T00:00:00Z' }), grant,
            { state: 'none', versions: [not('expires-by-registration')] });
    }
    {
        const grant = await live();
        const object = await (await History.create(client, rating(grant, 9), 200)).update(client, { didDocumentData: rating(grant, 4) }, 300);
        await add('an invalid creation, repaired by an edit', object, grant,
            { state: 'none', versions: [not('invalid', { validity: 'rating-bounds' }), follows] });
    }
    {
        const grant = await live();
        await add('an asset that holds no object', await History.create(client, { note: 'nothing here' }, 200), grant,
            { state: 'none', versions: [not('not-an-object')] });
    }
    {
        const grant = await live();
        await add('a later v', await History.create(client, post(grant, { v: 2 }), 200), grant,
            { state: 'unsupported', versions: [{ outcome: 'unsupported' }] });
    }

    {
        const grant = await live();
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await object.update(client, { didDocumentData: post(grant, { v: 2 }) }, 300);
        await object.delete(client, 350);
        await add('edited to a later v, then deleted', object, grant, {
            state: 'published', current: 0, memeplex: data.memeplex,
            versions: [attributed, { outcome: 'unsupported' }, { outcome: 'unsupported' }],
        });
    }

    // A feed is attributed by the same rules: a grant that lists no actions
    // permits it, and one that lists actions permits it only with `memeplex:feed`.
    const feed = async (grant: History) => ({
        memeplex: {
            v: 1, author: user.did, grant: grant.did, kind: 'feed', title: 'Bitcoin researchers',
            content: { cid: await cid({ feed: 1 }), type: 'application/json', bytes: 5120 },
        },
    });
    {
        const grant = await live();
        const data = await feed(grant);
        await add('a feed under a grant that lists no actions', await History.create(client, data, 200), grant,
            { state: 'published', current: 0, versions: [attributed], memeplex: data.memeplex });
    }
    {
        const grant = await History.create(user, grantData({ actions: ['memeplex:feed'] }), 100);
        const data = await feed(grant);
        await add('a feed under a grant that lists the feed action', await History.create(client, data, 200), grant,
            { state: 'published', current: 0, versions: [attributed], memeplex: data.memeplex });
    }
    {
        const grant = await History.create(user, grantData({ actions: ['memeplex:post', 'memeplex:reply', 'memeplex:rate', 'memeplex:tag'] }), 100);
        await add('a feed under a grant that lists every other action', await History.create(client, await feed(grant), 200), grant,
            { state: 'none', versions: [outside('scope')] });
    }

    // An object its author publishes under their own key: no grant, and the
    // author as its controller.
    const own = (more: Operation = {}) => ({ memeplex: { v: 1, author: user.did, kind: 'post', text: 'Mine.', ...more } });
    {
        const data = own();
        await add('published by its author under their own key', await History.create(user, data, 200), undefined,
            { state: 'published', current: 0, versions: [attributed], memeplex: data.memeplex });
    }
    {
        const edited = own({ text: 'Mine, edited.' });
        const object = await (await History.create(user, own(), 200)).update(user, { didDocumentData: edited }, 300);
        await add('published by its author and edited', object, undefined,
            { state: 'published', current: 1, versions: [attributed, attributed], memeplex: edited.memeplex });
    }
    {
        const data = own();
        const object = await (await History.create(user, data, 200)).delete(user, 300);
        await add('published by its author and withdrawn', object, undefined,
            { state: 'withdrawn', current: 1, versions: [attributed, attributed], memeplex: data.memeplex });
    }
    {
        // No grant means no scope: any kind is the author's to publish.
        const data = { memeplex: { v: 1, author: user.did, kind: 'rating', target, targetVersion: version1, rating: 2, min: 1, max: 5 } };
        await add('a rating its author publishes', await History.create(user, data, 200), undefined,
            { state: 'published', current: 0, versions: [attributed], memeplex: data.memeplex });
    }
    {
        const data = own();
        await add('published by its author on another permitted registry', await History.create(user, data, 200, { registry: 'ZEC:mainnet' }), undefined,
            { state: 'published', current: 0, versions: [attributed], memeplex: data.memeplex });
    }
    await add('published by its author, not anchored', await History.create(user, own()), undefined,
        { state: 'pending', versions: [pending] });
    {
        const data = own();
        const object = await (await History.create(user, data, 200)).update(user, { didDocumentData: own({ text: 'Later.' }) });
        await add('published by its author, edit not anchored', object, undefined,
            { state: 'published', current: 0, versions: [attributed, pending], memeplex: data.memeplex });
    }
    await add('published by its author on a registry that is not permitted',
        await History.create(user, own(), 200, { registry: 'BTC:signet' }), undefined,
        { state: 'none', versions: [not('registry')] });
    await add('published by its author with validUntil',
        await History.create(user, own(), 200, { validUntil: '2099-01-01T00:00:00Z' }), undefined,
        { state: 'none', versions: [not('expires-by-registration')] });
    await add('naming no grant, created by an agent that is not its author', await History.create(client, own(), 200), undefined,
        { state: 'none', versions: [not('publisher')] });
    await add('naming no grant, handed the history of a grant', await History.create(user, own(), 200), await live(),
        { state: 'none', versions: [not('grant-mismatch')] });
    {
        const grant = await live();
        const data = own();
        const object = await (await History.create(user, data, 200)).update(user, { didDocumentData: own({ grant: grant.did }) }, 300);
        // Adding a grant changes the holder, and the grant's versions are not handed over.
        await add('published by its author, then a grant added by an edit', object, undefined,
            { state: 'published', current: 0, versions: [attributed, not('grant-mismatch')], memeplex: data.memeplex });
    }
    {
        const grant = await live();
        const data = post(grant);
        const object = await (await History.create(client, data, 200)).update(client, { didDocumentData: own() }, 300);
        await add('its grant removed by an edit', object, grant,
            { state: 'published', current: 0, versions: [attributed, not('identity')], memeplex: data.memeplex });
    }
    {
        const data = own();
        const object = await History.create(user, data, 200);
        await object.update(user, { didDocument: object.document(other) }, 300);
        await object.update(other, { didDocumentData: own({ text: 'Not mine.' }) }, 350);
        await add('published by its author, then transferred and edited by its new controller', object, undefined,
            { state: 'published', current: 0, versions: [attributed, not('identity'), follows], memeplex: data.memeplex });
    }
    {
        const data = own();
        const object = await (await History.create(user, data, 200))
            .update(user, { didDocumentRegistration: { version: 1, type: 'asset', registry: 'ZEC:mainnet' } }, 300);
        await add('published by its author, then moved to another registry', object, undefined,
            { state: 'published', current: 0, versions: [attributed, not('identity')], memeplex: data.memeplex });
    }

    // A handover: one version that changes the controller, and the grant to
    // match, and nothing else. The new holder is the author, with no grant, or
    // the client of a grant from the author that is in force there.
    const handOver = (object: History, by: Signer, to: Signer, data: Operation, block?: Anchor, more: Operation = {}) =>
        object.update(by, { didDocument: object.document(to), didDocumentData: data, ...more }, block);
    const ungranted = (data: Operation) => {
        const { grant, ...memeplex } = data.memeplex as Operation;
        void grant;
        return { memeplex };
    };
    const regranted = (data: Operation, grant: History) => ({ memeplex: { ...data.memeplex as Operation, grant: grant.did } });
    const secondGrant = (more: Operation = {}, block: Anchor = 100, registration: Operation = {}) =>
        History.create(user, grantData(more, second), block, registration);
    const mine = (text: string) => ({ memeplex: { v: 1, author: user.did, kind: 'post', text } });

    {
        const grant = await live();
        const data = post(grant);
        const edited = mine('Edited by its author.');
        const object = await History.create(client, data, 200);
        await handOver(object, client, user, ungranted(data), 300);
        await object.update(user, { didDocumentData: edited }, 400);
        await object.delete(user, 500);
        await add('handed to its author, who edits and withdraws it', object, grant,
            { state: 'withdrawn', current: 3, versions: [attributed, attributed, attributed, attributed], memeplex: edited.memeplex });
    }
    {
        const grant = await revoked(250);
        const data = post(grant);
        const edited = mine('Edited by its author.');
        const object = await History.create(client, data, 200);
        await handOver(object, client, user, ungranted(data), 300);
        await object.update(user, { didDocumentData: edited }, 400);
        await add('handed to its author after its grant was revoked, and edited', object, grant,
            { state: 'published', current: 2, versions: [attributed, attributed, attributed], memeplex: edited.memeplex });
    }
    {
        const grant = await History.create(user, grantData({ expiresAt: blockTime(250) }), 100);
        const data = post(grant);
        const edited = mine('Edited by its author.');
        const object = await History.create(client, data, 200);
        await handOver(object, client, user, ungranted(data), 300);
        await object.update(user, { didDocumentData: edited }, 400);
        await add('handed to its author after its grant expired, and edited', object, grant,
            { state: 'published', current: 2, versions: [attributed, attributed, attributed], memeplex: edited.memeplex });
    }
    {
        const grant = await live();
        const to = await secondGrant();
        const data = post(grant);
        const edited = post(to, { text: 'Edited by another client.' });
        const object = await History.create(client, data, 200);
        await handOver(object, client, second, regranted(data, to), 300);
        await object.update(second, { didDocumentData: edited }, 400);
        await object.delete(second, 500);
        await add('handed to another client of its author\'s, which edits and withdraws it', object, grant,
            { state: 'withdrawn', current: 3, versions: [attributed, attributed, attributed, attributed], memeplex: edited.memeplex }, [to]);
    }
    {
        // The new holder's grant decides; the old one's end does not.
        const grant = await revoked(250);
        const to = await secondGrant();
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await handOver(object, client, second, regranted(data, to), 300);
        await add('handed to another client after its grant was revoked', object, grant,
            { state: 'published', current: 1, versions: [attributed, attributed], memeplex: regranted(data, to).memeplex }, [to]);
    }
    {
        const grant = await live();
        const to = await secondGrant({}, 100, { validUntil: '2099-01-01T00:00:00Z' });
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await handOver(object, client, second, regranted(data, to), 300);
        await object.update(second, { didDocumentData: post(to, { text: 'Not counted.' }) }, 400);
        await add('handed to a client whose grant is void', object, grant, {
            state: 'published', current: 0, memeplex: data.memeplex,
            versions: [attributed, not('grant-void', { grant: 'expires-by-registration' }), follows],
        }, [to]);
    }
    {
        const grant = await live();
        const to = await History.create(user, grantData({}, second));
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await handOver(object, client, second, regranted(data, to), 300);
        await add('handed to a client whose grant is not anchored', object, grant,
            { state: 'published', current: 0, versions: [attributed, pending], memeplex: data.memeplex }, [to]);
    }
    {
        const grant = await live();
        const to = await secondGrant({}, 400);
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await handOver(object, client, second, regranted(data, to), 300);
        await add('handed to a client before its grant was anchored', object, grant,
            { state: 'published', current: 0, versions: [attributed, outside('before-grant')], memeplex: data.memeplex }, [to]);
    }
    {
        const grant = await live();
        const to = await secondGrant({}, inBatch(300, 0));
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await handOver(object, client, second, regranted(data, to), inBatch(300, 1));
        await add('handed to a client in the batch that creates its grant, after the creation', object, grant,
            { state: 'published', current: 1, versions: [attributed, attributed], memeplex: regranted(data, to).memeplex }, [to]);
    }
    {
        const grant = await live();
        const to = await secondGrant({}, inBatch(300, 1));
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await handOver(object, client, second, regranted(data, to), inBatch(300, 0));
        await add('handed to a client in the batch that creates its grant, before the creation', object, grant,
            { state: 'published', current: 0, versions: [attributed, outside('before-grant')], memeplex: data.memeplex }, [to]);
    }
    {
        const grant = await live();
        const to = await secondGrant({ expiresAt: blockTime(250) });
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await handOver(object, client, second, regranted(data, to), 300);
        await add('handed to a client after its grant expired', object, grant,
            { state: 'published', current: 0, versions: [attributed, outside('expired')], memeplex: data.memeplex }, [to]);
    }
    {
        const grant = await live();
        const to = await (await secondGrant()).delete(user, 250);
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await handOver(object, client, second, regranted(data, to), 300);
        await add('handed to a client after its grant was revoked', object, grant,
            { state: 'published', current: 0, versions: [attributed, outside('after-end')], memeplex: data.memeplex }, [to]);
    }
    {
        const grant = await live();
        const to = await secondGrant({}, 100, { registry: 'ZEC:mainnet' });
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await handOver(object, client, second, regranted(data, to), 300);
        await add('handed to a client whose grant is on another registry', object, grant,
            { state: 'published', current: 0, versions: [attributed, not('registry')], memeplex: data.memeplex }, [to]);
    }
    {
        const grant = await live();
        const to = await History.create(other, grantData({}, second), 100);
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await handOver(object, client, second, regranted(data, to), 300);
        await add('handed to a client of a different user', object, grant,
            { state: 'published', current: 0, versions: [attributed, not('author')], memeplex: data.memeplex }, [to]);
    }
    {
        const grant = await live();
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await handOver(object, client, other, ungranted(data), 300);
        await object.update(other, { didDocumentData: ungranted(post(grant, { text: 'Not mine.' })) }, 400);
        await add('handed to an identity that is neither its author nor a client of theirs', object, grant,
            { state: 'published', current: 0, versions: [attributed, not('identity'), follows], memeplex: data.memeplex });
    }
    {
        const grant = await live();
        const to = await secondGrant();
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await handOver(object, client, other, regranted(data, to), 300);
        await add('handed to an identity that is not the client of the grant it names', object, grant,
            { state: 'published', current: 0, versions: [attributed, not('identity')], memeplex: data.memeplex }, [to]);
    }
    {
        const grant = await live();
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await handOver(object, client, user, { memeplex: { ...ungranted(data).memeplex, author: other.did } }, 300);
        await add('handed to its author with its author changed', object, grant,
            { state: 'published', current: 0, versions: [attributed, not('identity')], memeplex: data.memeplex });
    }
    {
        const grant = await live();
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await handOver(object, client, user, { memeplex: { v: 1, author: user.did, kind: 'reply', target, targetVersion: version1, text: 'First.' } }, 300);
        await add('handed to its author with its kind changed', object, grant,
            { state: 'published', current: 0, versions: [attributed, not('identity')], memeplex: data.memeplex });
    }
    {
        const grant = await live();
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await handOver(object, client, user, ungranted(data), 300,
            { didDocumentRegistration: { version: 1, type: 'asset', registry: 'ZEC:mainnet' } });
        await add('handed to its author and moved to another registry', object, grant,
            { state: 'published', current: 0, versions: [attributed, not('identity')], memeplex: data.memeplex });
    }
    {
        const grant = await live();
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await handOver(object, client, user, ungranted(post(grant, { text: 'Changed on the way.' })), 300);
        await add('handed to its author with its text changed', object, grant,
            { state: 'published', current: 0, versions: [attributed, not('identity')], memeplex: data.memeplex });
    }
    {
        const grant = await live();
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await handOver(object, client, user, data, 300);
        await add('handed to its author without removing its grant', object, grant,
            { state: 'published', current: 0, versions: [attributed, not('identity')], memeplex: data.memeplex });
    }
    {
        const data = mine('Mine.');
        const object = await History.create(user, data, 200);
        await handOver(object, user, client, data, 300);
        await add('handed by its author to a client without naming the client\'s grant', object, undefined,
            { state: 'published', current: 0, versions: [attributed, not('identity')], memeplex: data.memeplex });
    }
    {
        // A handover changes the holder, which can be the grant alone.
        const grant = await live();
        const again = await live();
        const data = post(grant);
        const object = await (await History.create(client, data, 200)).update(client, { didDocumentData: regranted(data, again) }, 300);
        await add('its grant changed to another grant to the same client', object, grant,
            { state: 'published', current: 1, versions: [attributed, attributed], memeplex: regranted(data, again).memeplex }, [again]);
    }
    {
        const grant = await live();
        const to = await secondGrant();
        const data = post(grant);
        const object = await (await History.create(client, data, 200)).update(client, { didDocumentData: regranted(data, to) }, 300);
        await add('its grant changed to another client\'s, its controller not', object, grant,
            { state: 'published', current: 0, versions: [attributed, not('identity')], memeplex: data.memeplex }, [to]);
    }
    {
        const grant = await live();
        const data = mine('Mine.');
        const edited = { memeplex: { ...regranted(data, grant).memeplex, text: 'Edited by a client.' } };
        const object = await History.create(user, data, 200);
        await handOver(object, user, client, regranted(data, grant), 300);
        await object.update(client, { didDocumentData: edited }, 400);
        await add('handed by its author to a client, which edits it', object, undefined,
            { state: 'published', current: 2, versions: [attributed, attributed, attributed], memeplex: edited.memeplex }, [grant]);
    }
    {
        const grant = await live();
        const to = await secondGrant();
        const data = post(grant);
        const edited = mine('Edited by its author.');
        const object = await History.create(client, data, 200);
        await handOver(object, client, second, regranted(data, to), 300);
        await handOver(object, second, user, ungranted(data), 400);
        await object.update(user, { didDocumentData: edited }, 500);
        await add('handed to another client, then by that client to its author', object, grant,
            { state: 'published', current: 3, versions: [attributed, attributed, attributed, attributed], memeplex: edited.memeplex }, [to]);
    }
    {
        const grant = await live();
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await handOver(object, client, user, ungranted(data));
        await object.update(user, { didDocumentData: mine('Edited by its author.') });
        await add('handed to its author, not anchored', object, grant,
            { state: 'published', current: 0, versions: [attributed, pending, pending], memeplex: data.memeplex });
    }
    {
        const grant = await live();
        const data = post(grant);
        const object = await History.create(other, data, 200);
        await handOver(object, other, user, ungranted(data), 300);
        await add('handed to its author, never attributed', object, grant,
            { state: 'none', versions: [not('publisher'), follows] });
    }
    {
        // The client can change the object again only by being handed it,
        // under a grant in force.
        const grant = await revoked(250);
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await handOver(object, client, user, ungranted(data), 300);
        await handOver(object, user, client, data, 350);
        await object.update(client, { didDocumentData: post(grant, { text: 'Not counted.' }) }, 400);
        await add('handed to its author, then back to the client whose grant was revoked', object, grant,
            { state: 'published', current: 1, versions: [attributed, attributed, outside('after-end'), follows], memeplex: ungranted(data).memeplex });
    }

    // A grant to the same client in place of one that ended.
    {
        const grant = await History.create(user, grantData({ expiresAt: blockTime(250) }), 100);
        const again = await History.create(user, grantData(), 260);
        const data = post(grant);
        const edited = post(again, { text: 'Edited under the new grant.' });
        const object = await History.create(client, data, 200);
        await object.update(client, { didDocumentData: regranted(data, again) }, 300);
        await object.update(client, { didDocumentData: edited }, 400);
        await add('moved to another grant to the same client after its grant expired, and edited', object, grant,
            { state: 'published', current: 2, versions: [attributed, attributed, attributed], memeplex: edited.memeplex }, [again]);
    }
    {
        const grant = await live();
        const again = await History.create(user, grantData({ expiresAt: blockTime(250) }), 100);
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await object.update(client, { didDocumentData: regranted(data, again) }, 300);
        await add('moved to another grant to the same client that has expired', object, grant,
            { state: 'published', current: 0, versions: [attributed, outside('expired')], memeplex: data.memeplex }, [again]);
    }
    {
        const grant = await live();
        const again = await revoked(250);
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await object.update(client, { didDocumentData: regranted(data, again) }, 300);
        await add('moved to another grant to the same client that was revoked', object, grant,
            { state: 'published', current: 0, versions: [attributed, outside('after-end')], memeplex: data.memeplex }, [again]);
    }
    {
        const grant = await live();
        const again = await live();
        const data = post(grant);
        const object = await History.create(client, data, 200);
        await object.update(client, { didDocumentData: regranted(post(grant, { text: 'Changed on the way.' }), again) }, 300);
        await add('moved to another grant to the same client with its text changed', object, grant,
            { state: 'published', current: 0, versions: [attributed, not('identity')], memeplex: data.memeplex }, [again]);
    }

    const chains = await buildChains({ user, client, other, second, history, grantData, target, versions: [version1, version2] });

    return {
        description: 'The versions of Memeplex v1 objects and of their grants, as a Gatekeeper resolves them, '
            + 'and the publication derived from each pair; and sets of objects that continue one another, '
            + 'with the publication each object belongs to; the creation of each agent that signs; and each signed '
            + 'operation under its canonical CID. Written by tests/memeplex/attribution-vectors.ts.',
        registry: REGISTRY,
        cases,
        chains,
        signers: everyone.map(signer => signer.operation),
        // Sorted, since histories are exported concurrently.
        operations: Object.fromEntries(Object.entries(operations).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)),
    };
}

// Chains: an object that continues another, naming it and a version of it in
// `continues` and `continuesVersion`. docs/plans/memeplex-1436.md,
// "Continuing a publication".
async function buildChains({ user, client, other, second, history, grantData, target, versions }: {
    user: Signer; client: Signer; other: Signer; second: Signer; history: (steps: Step[]) => Promise<ResolvedVersion[]>;
    grantData: (more?: Operation, to?: Signer) => Operation; target: string; versions: string[];
}): Promise<ChainCase[]> {
    const cases: ChainCase[] = [];
    const A = 'attributed';

    // Each object with the grants its versions name.
    type Member = [History, ...History[]];
    const add = async (name: string, members: Member[], expect: ChainExpected[]) => {
        cases.push({
            name,
            objects: await Promise.all(members.map(async ([object, ...grants]) => ({
                versions: await history(object.steps),
                grants: await Promise.all(grants.map(grant => history(grant.steps))),
            }))),
            expect,
        });
    };
    // The publication of a chain, with each version as the object it is of and
    // its outcome or reason. The version shown is the last attributed one.
    const publication = (chain: number[], shown: [number, string][], memeplex: Operation, state: Publication['state'] = 'published'): ChainExpected =>
        ({ state, chain, versions: shown, current: shown.map(([, outcome]) => outcome).lastIndexOf(A), memeplex });
    const nothing = (continuation?: string): ChainExpected => ({ state: 'none', ...(continuation ? { continuation } : {}) });

    const first = () => History.create(user, grantData(), 100);
    const toSecond = (more: Operation = {}) => History.create(user, grantData(more, second), 100);
    const by = (grant?: History, author: Signer = user) => ({ v: 1, author: author.did, ...(grant ? { grant: grant.did } : {}) });
    const post = (grant?: History, text = 'First.', more: Operation = {}) => ({ memeplex: { ...by(grant), kind: 'post', text, ...more } });
    // What an object continuing `of` at the version at `at` holds.
    const continuing = async (data: Operation, of: History, at: number) =>
        ({ memeplex: { ...data.memeplex as Operation, continues: of.did, continuesVersion: await cid(of.steps[at].operation) } });
    const memeplexOf = (data: Operation) => data.memeplex as Operation;

    {
        const [grant, again] = [await first(), await toSecond()];
        const object = await History.create(client, post(grant), 200);
        const data = await continuing(post(again, 'Continued from another client.'), object, 0);
        const continuation = await History.create(second, data, 300);
        const both = publication([0, 1], [[0, A], [1, A]], memeplexOf(data));
        await add('continued under another client\'s grant, with other content', [[object, grant], [continuation, again]], [both, both]);
    }
    {
        const grant = await first();
        const object = await History.create(client, post(grant), 200);
        const data = await continuing(post(undefined, 'Continued under my own key.'), object, 0);
        const continuation = await History.create(user, data, 300);
        const both = publication([0, 1], [[0, A], [1, A]], memeplexOf(data));
        await add('continued under the author\'s own key', [[object, grant], [continuation]], [both, both]);
    }
    for (const [kind, fields, again] of [
        ['reply', { target, targetVersion: versions[0], text: 'A reply.' }, { target, targetVersion: versions[1], text: 'A reply, continued.' }],
        ['tag', { target, targetVersion: versions[0], tag: 'archon' }, { target, targetVersion: versions[0], tag: 'memeplex' }],
        ['post', { target, targetVersion: versions[0] }, { target, targetVersion: versions[1] }],
    ] as [string, Operation, Operation][]) {
        const [grant, to] = [await first(), await toSecond()];
        const object = await History.create(client, { memeplex: { ...by(grant), kind, ...fields } }, 200);
        const data = await continuing({ memeplex: { ...by(to), kind, ...again } }, object, 0);
        const continuation = await History.create(second, data, 300);
        const both = publication([0, 1], [[0, A], [1, A]], memeplexOf(data));
        await add(`a ${kind === 'post' ? 'boost' : kind} continued, with the same target`, [[object, grant], [continuation, to]], [both, both]);
    }
    {
        // The versions between the one continued and the continuation stay.
        const grant = await first();
        const object = await (await History.create(client, post(grant), 200)).update(client, { didDocumentData: post(grant, 'Second.') }, 300);
        const data = await continuing(post(undefined, 'From the first.'), object, 0);
        const continuation = await History.create(user, data, 400);
        const both = publication([0, 1], [[0, A], [0, A], [1, A]], memeplexOf(data));
        await add('an older version continued', [[object, grant], [continuation]], [both, both]);
    }

    // Continuations that do not count.
    {
        const grant = await first();
        const data = post(grant);
        const object = await History.create(client, data, 200);
        const alone = publication([0], [[0, A]], memeplexOf(data));
        const wrong: [string, History][] = [
            ['continued by another author', await History.create(other,
                await continuing({ memeplex: { ...by(undefined, other), kind: 'post', text: 'Not hers.' } }, object, 0), 300)],
            ['continued as another kind', await History.create(user,
                await continuing({ memeplex: { ...by(), kind: 'reply', target, targetVersion: versions[0], text: 'Now a reply.' } }, object, 0), 300)],
            ['continued on another registry', await History.create(user, await continuing(post(), object, 0), 300, { registry: 'ZEC:mainnet' })],
        ];
        for (const [name, continuation] of wrong) {
            await add(name, [[object, grant], [continuation]], [alone, nothing(name.includes('registry') ? 'registry' : 'identity')]);
        }
    }
    {
        const grant = await first();
        const data = { memeplex: { ...by(grant), kind: 'reply', target, targetVersion: versions[0], text: 'A reply.' } };
        const object = await History.create(client, data, 200);
        const elsewhere = `did:cid:${await cid({ target: 2 })}`;
        const continuation = await History.create(user,
            await continuing({ memeplex: { ...by(), kind: 'reply', target: elsewhere, targetVersion: versions[0], text: 'A reply.' } }, object, 0), 300);
        await add('continued with another target', [[object, grant], [continuation]], [publication([0], [[0, A]], memeplexOf(data)), nothing('identity')]);
    }
    {
        // Signed after the version it names, and anchored before it.
        const grant = await first();
        const edited = post(grant, 'Second.');
        const object = await (await History.create(client, post(grant), 200)).update(client, { didDocumentData: edited }, 400);
        const continuation = await History.create(user, await continuing(post(), object, 1), 300);
        await add('created before the version it names', [[object, grant], [continuation]],
            [publication([0], [[0, A], [0, A]], memeplexOf(edited)), nothing('position')]);
    }
    {
        const grant = await first();
        const data = post(grant);
        const object = await (await History.create(client, data, 200)).update(client, { didDocumentData: {} }, 300);
        const continuation = await History.create(user, await continuing(post(), object, 1), 400);
        await add('a version that is not attributed continued', [[object, grant], [continuation]],
            [publication([0], [[0, A], [0, 'invalid']], memeplexOf(data)), nothing('version')]);
    }
    {
        const grant = await first();
        const data = post(grant);
        const object = await (await History.create(client, data, 200)).delete(client, 300);
        const continuation = await History.create(user, await continuing(post(), object, 1), 400);
        await add('its deletion continued', [[object, grant], [continuation]],
            [publication([0], [[0, A], [0, A]], memeplexOf(data), 'withdrawn'), nothing('version')]);
    }
    {
        // Continuing a version before the deletion publishes it again.
        const grant = await first();
        const object = await (await History.create(client, post(grant), 200)).delete(client, 300);
        const data = await continuing(post(undefined, 'Back.'), object, 0);
        const continuation = await History.create(user, data, 400);
        const both = publication([0, 1], [[0, A], [0, A], [1, A]], memeplexOf(data));
        await add('continued after it was withdrawn', [[object, grant], [continuation]], [both, both]);
    }
    {
        // A creation that is not attributed is no continuation, whatever it names.
        const [grant, narrow] = [await first(), await toSecond({ actions: ['memeplex:tag'] })];
        const data = post(grant);
        const object = await History.create(client, data, 200);
        const continuation = await History.create(second, await continuing(post(narrow), object, 0), 300);
        const pending = await History.create(user, await continuing(post(), object, 0));
        await add('continued under a grant whose scope does not allow it, and not anchored', [[object, grant], [continuation, narrow], [pending]],
            [publication([0], [[0, A]], memeplexOf(data)), nothing(), { state: 'pending' }]);
    }
    {
        const grant = await first();
        const object = await History.create(client, post(grant), 200);
        await add('the object it names not given', [[await History.create(user, await continuing(post(), object, 0), 300)]], [nothing('original')]);
    }
    {
        const grant = await first();
        const data = post(grant);
        const object = await History.create(client, data, 200);
        const stray = await History.create(other, await continuing({ memeplex: { ...by(undefined, other), kind: 'post', text: 'Not hers.' } }, object, 0), 300);
        const after = await History.create(other, await continuing({ memeplex: { ...by(undefined, other), kind: 'post', text: 'Still not.' } }, stray, 0), 400);
        await add('a continuation of an object that continues nothing', [[object, grant], [stray], [after]],
            [publication([0], [[0, A]], memeplexOf(data)), nothing('identity'), nothing('original')]);
    }

    // One successor: the earliest, and final.
    {
        const grant = await first();
        const object = await History.create(client, post(grant), 200);
        const earlier = await continuing(post(undefined, 'Earlier.'), object, 0);
        const later = await History.create(user, await continuing(post(undefined, 'Later.'), object, 0), 400);
        const successor = await History.create(user, earlier, 300);
        const chain = publication([0, 1], [[0, A], [1, A]], memeplexOf(earlier));
        await add('two continuations of one object', [[object, grant], [successor], [later]], [chain, chain, nothing('not-successor')]);
    }
    {
        const SOLANA = { registry: 'SOL:mainnet-beta' };
        const at = (block: number, name: string) => ({ block, txid: `tx-${block}-${name}`, index: 0, batch: `did:cid:batch-${block}-${name}`, opidx: 0 });
        const object = await History.create(user, post(), at(200, 'a'), SOLANA);
        const one = await History.create(user, await continuing(post(undefined, 'One.'), object, 0), at(300, 'a'), SOLANA);
        const two = await History.create(user, await continuing(post(undefined, 'Two.'), object, 0), at(300, 'b'), SOLANA);
        const [low, high] = one.did < two.did ? [one, two] : [two, one];
        const chain = publication([0, 1], [[0, A], [1, A]], memeplexOf(low.steps[0].operation.data as Operation));
        await add('two continuations at the same position, of which the lower DID is the successor', [[object], [low], [high]],
            [chain, chain, nothing('not-successor')]);
    }
    {
        const grant = await first();
        const object = await History.create(client, post(grant), 200);
        const data = await continuing(post(undefined, 'Continued.'), object, 0);
        const continuation = await History.create(user, data, 300);
        await object.update(client, { didDocumentData: post(grant, 'Too late.') }, 400);
        const both = publication([0, 1], [[0, A], [0, 'continued'], [1, A]], memeplexOf(data));
        await add('edited after its successor was created', [[object, grant], [continuation]], [both, both]);
    }
    for (const [name, edit, made, kept] of [
        ['edited in the batch of its successor\'s creation, before it', 0, 1, A],
        ['edited in the batch of its successor\'s creation, after it', 1, 0, 'continued'],
    ] as [string, number, number, string][]) {
        const grant = await first();
        const batch = (opidx: number) => ({ block: 300, txid: 'tx-300', index: 0, batch: 'did:cid:batch-300', opidx });
        const object = await (await History.create(client, post(grant), 200)).update(client, { didDocumentData: post(grant, 'Second.') }, batch(edit));
        const data = await continuing(post(undefined, 'Continued.'), object, 0);
        const continuation = await History.create(user, data, batch(made));
        const both = publication([0, 1], [[0, A], [0, kept], [1, A]], memeplexOf(data));
        await add(name, [[object, grant], [continuation]], [both, both]);
    }
    {
        const [grant, to] = [await first(), await toSecond()];
        const object = await History.create(client, post(grant), 200);
        const middle = await History.create(second, await continuing(post(to, 'Second.'), object, 0), 300);
        const data = await continuing(post(undefined, 'Third.'), middle, 0);
        const last = await History.create(user, data, 400);
        const chain = publication([0, 1, 2], [[0, A], [1, A], [2, A]], memeplexOf(data));
        await add('a chain of three', [[object, grant], [middle, to], [last]], [chain, chain, chain]);
    }
    {
        const [grant, to] = [await first(), await toSecond()];
        const object = await History.create(client, post(grant), 200);
        const data = await continuing(post(to, 'Continued.'), object, 0);
        const successor = await (await History.create(second, data, 300)).delete(second, 500);
        const other = await History.create(user, await continuing(post(undefined, 'Not this one.'), object, 0), 400);
        const chain = publication([0, 1], [[0, A], [1, A], [1, A]], memeplexOf(data), 'withdrawn');
        await add('its successor withdrawn, and another continuation', [[object, grant], [successor, to], [other]],
            [chain, chain, nothing('not-successor')]);
    }
    {
        // The author revokes the grant of a client that continued the
        // publication, and continues its head under their own key.
        const grant = await first();
        const to = await (await toSecond()).delete(user, 450);
        const object = await History.create(client, post(grant), 200);
        const taken = await History.create(second, await continuing(post(to, 'Taken.'), object, 0), 300);
        await taken.update(second, { didDocumentData: await continuing(post(to, 'Taken, edited.'), object, 0) }, 400);
        await taken.update(second, { didDocumentData: await continuing(post(to, 'After the revocation.'), object, 0) }, 500);
        const data = await continuing(post(undefined, 'Mine again.'), taken, 1);
        const recovered = await History.create(user, data, 600);
        const chain = publication([0, 1, 2], [[0, A], [1, A], [1, A], [1, 'authority'], [2, A]], memeplexOf(data));
        await add('continued by the author after revoking the grant of a client that continued it', [[object, grant], [taken, to], [recovered]],
            [chain, chain, chain]);
    }
    {
        const grant = await first();
        const object = await (await History.create(client, post(grant), 200)).update(client, { didDocumentData: post(grant, 'Second.') }, 250);
        const data = await continuing(post(undefined, 'Continued.'), object, 1);
        const continuation = await History.create(user, data, 300);
        await continuation.update(user, { didDocumentData: await continuing(post(undefined, 'Continued.'), object, 0) }, 400);
        const both = publication([0, 1], [[0, A], [0, A], [1, A], [1, 'identity']], memeplexOf(data));
        await add('a later version that changes the version it continues', [[object, grant], [continuation]], [both, both]);
    }

    return cases;
}
