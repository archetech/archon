import CipherNode from '@didcid/cipher/node';
import { generateCID } from '@didcid/ipfs/utils';
import type { EcdsaJwkPair } from '@didcid/cipher/types';
import type { Validity } from '@didcid/memeplex';

export const SCHEMAS = ['post', 'paper', 'reply', 'rating', 'tag', 'feed', 'collection', 'grant', 'grant-request'] as const;
export type SchemaName = typeof SCHEMAS[number];

// Builds tests/fixtures/memeplex-v1-vectors.json: signed operations that create
// Memeplex objects and grants, valid and invalid, each with the outcome the `v: 1`
// rules give it. Keys and times are fixed, so the same file comes out every time.
//
// Every operation here is one a Gatekeeper accepts. Whether its data is a valid
// Memeplex object is a separate question, and the one these vectors answer.

const cipher = new CipherNode();

// A string of this many code points whose UTF-16 length is greater, so that a
// validator counting UTF-16 units gets the limits wrong.
function codePoints(count: number): string {
    return '🙂'.repeat(Math.min(count, 8)) + 'a'.repeat(Math.max(count - 8, 0));
}
const CREATED = '2026-11-17T00:00:00.000Z';
const REGISTRY = 'BTC:mainnet';

export interface Identity {
    did: string;
    operation: Record<string, unknown>;
}

export interface Case {
    name: string;
    // Absent when the object names no core kind, so that no schema applies.
    schema?: SchemaName;
    // The member of the asset's data the schema applies to.
    member: 'memeplex' | 'memeplexGrant' | 'memeplexGrantRequest';
    expect: Validity;
    // A grant request travels in a link and is never an operation.
    did?: string;
    operation?: Record<string, unknown>;
    request?: Record<string, unknown>;
}

export interface Vectors {
    description: string;
    registry: string;
    identities: Record<string, Identity>;
    assets: Record<string, Identity>;
    cases: Case[];
}

interface Signer extends Identity {
    keypair: EcdsaJwkPair;
}

function prove(operation: Record<string, unknown>, keypair: EcdsaJwkPair, verificationMethod: string): Record<string, unknown> {
    const config = {
        type: 'DataIntegrityProof',
        cryptosuite: 'archon-ecdsa-secp256k1-jcs-2026',
        created: CREATED,
        verificationMethod,
        proofPurpose: 'capabilityInvocation',
    };
    const payload = Buffer.from(cipher.hashJSON(config) + cipher.hashJSON(operation), 'hex');
    const signature = cipher.signHash(cipher.hashMessage(payload), keypair.privateJwk);
    return { ...operation, proof: { ...config, proofValue: Buffer.from(signature, 'hex').toString('base64url') } };
}

async function identify(operation: Record<string, unknown>): Promise<Identity> {
    return { did: `did:cid:${await generateCID(operation, { canonical: true })}`, operation };
}

async function agent(key: number): Promise<Signer> {
    const keypair = cipher.generateJwk(new Uint8Array(32).fill(key));
    const operation = prove({
        type: 'create',
        created: CREATED,
        registration: { version: 1, type: 'agent', registry: 'hyperswarm' },
        publicJwk: keypair.publicJwk,
    }, keypair, '#key-1');
    return { keypair, ...await identify(operation) };
}

async function asset(controller: Signer, data: Record<string, unknown>): Promise<Identity> {
    return identify(prove({
        type: 'create',
        created: CREATED,
        registration: { version: 1, type: 'asset', registry: REGISTRY },
        controller: controller.did,
        data,
    }, controller.keypair, `${controller.did}#key-1`));
}

function versionId(identity: Identity): string {
    return identity.did.slice('did:cid:'.length);
}

function without(value: Record<string, unknown>, field: string): Record<string, unknown> {
    const { [field]: removed, ...rest } = value;
    void removed;
    return rest;
}

// A value of the right type for each field of the field table, used where a kind
// must not carry the field at all.
const FOREIGN: Record<string, unknown> = {
    text: 'text',
    content: { cid: 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy', type: 'text/markdown', bytes: 1 },
    target: 'did:cid:bagaaieratn3qyhvyjd5nb2wa55knrb5zkx2sscb7hqgq6nxu5pwcd7ymuhpq',
    targetVersion: 'bagaaieratn3qyhvyjd5nb2wa55knrb5zkx2sscb7hqgq6nxu5pwcd7ymuhpq',
    passage: { start: 0, end: 4, exact: 'text' },
    tags: ['archon'],
    title: 'A title',
    subtitle: 'A subtitle',
    summary: 'A summary',
    authors: ['did:cid:bagaaieratn3qyhvyjd5nb2wa55knrb5zkx2sscb7hqgq6nxu5pwcd7ymuhpq'],
    source: { cid: 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy', type: 'application/x-tex', bytes: 1 },
    pdf: { cid: 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy', type: 'application/pdf', bytes: 1 },
    firstPublished: '2019-03-12',
    original: 'https://example.org/2019/03/a-title',
    relations: [{
        relation: 'uses',
        target: 'did:cid:bagaaieratn3qyhvyjd5nb2wa55knrb5zkx2sscb7hqgq6nxu5pwcd7ymuhpq',
        targetVersion: 'bagaaieratn3qyhvyjd5nb2wa55knrb5zkx2sscb7hqgq6nxu5pwcd7ymuhpq',
    }],
    mentions: ['did:cid:bagaaieratn3qyhvyjd5nb2wa55knrb5zkx2sscb7hqgq6nxu5pwcd7ymuhpq'],
    verdict: 'accept',
    rating: 3,
    min: 1,
    max: 5,
    tag: 'archon',
    image: 'did:cid:bagaaieratn3qyhvyjd5nb2wa55knrb5zkx2sscb7hqgq6nxu5pwcd7ymuhpq?versionId=bagaaieratn3qyhvyjd5nb2wa55knrb5zkx2sscb7hqgq6nxu5pwcd7ymuhpq',
};

// The fields that name the object an object continues, which every kind may carry.
const CONTINUES = ['continues', 'continuesVersion'];

// The fields each kind may carry and the ones it must, from the field table.
export const KINDS: Record<string, { allowed: string[]; required: string[] }> = {
    post: {
        allowed: ['text', 'content', 'target', 'targetVersion', 'passage', 'tags', 'title', 'subtitle', 'summary', 'firstPublished', 'original', 'relations', 'mentions', ...CONTINUES],
        required: ['author'],
    },
    paper: {
        allowed: ['content', 'tags', 'title', 'subtitle', 'summary', 'authors', 'source', 'pdf', 'firstPublished', 'original', 'relations', 'mentions', ...CONTINUES],
        required: ['author', 'title', 'summary', 'authors', 'content'],
    },
    reply: {
        allowed: ['text', 'content', 'target', 'targetVersion', 'passage', 'tags', 'verdict', 'mentions', ...CONTINUES],
        required: ['author', 'target', 'targetVersion'],
    },
    rating: {
        allowed: ['target', 'targetVersion', 'passage', 'rating', 'min', 'max', ...CONTINUES],
        required: ['author', 'target', 'targetVersion', 'rating', 'min', 'max'],
    },
    tag: {
        allowed: ['target', 'targetVersion', 'passage', 'tag', 'image', ...CONTINUES],
        required: ['author', 'target', 'targetVersion', 'tag'],
    },
    feed: {
        allowed: ['title', 'content', ...CONTINUES],
        required: ['author', 'title', 'content'],
    },
    collection: {
        allowed: ['title', 'subtitle', 'summary', 'content', 'relations', ...CONTINUES],
        required: ['author', 'title', 'content'],
    },
};

export async function build(): Promise<Vectors> {
    const alice = await agent(0x01);
    const bob = await agent(0x02);
    const carol = await agent(0x03);
    const dave = await agent(0x04);
    const memepool = await agent(0x11);
    const aliceClient = await agent(0x12);
    const widget = await agent(0x13);

    // The DID of a request a grant answers.
    const asked = (key: number) => `did:cid:bagaaierarequestrequestrequestrequestrequestrequestrequestr${key}`;
    const cid = (key: number) => generateCID({ fixture: key });

    const image = await asset(dave, {
        image: { cid: await cid(1), type: 'image/png', bytes: 20480, width: 128, height: 128 },
    });
    const pinned = `${image.did}?versionId=${versionId(image)}`;

    const cases: Case[] = [];

    // Grants first: every object names one.
    const grantCase = async (name: string, user: Signer, expect: Validity, memeplexGrant: Record<string, unknown>) => {
        const created = await asset(user, { memeplexGrant });
        cases.push({ name: `grant: ${name}`, schema: 'grant', member: 'memeplexGrant', expect, ...created });
        return created;
    };
    const aliceGrant = await grantCase('every core kind', alice, 'valid', { v: 1, client: memepool.did, request: asked(1) });
    const aliceOwnGrant = await grantCase('without a request', alice, 'valid', { v: 1, client: aliceClient.did });
    const bobGrant = await grantCase('some actions', bob, 'valid', {
        v: 1, client: memepool.did, actions: ['memeplex:post', 'memeplex:reply', 'memeplex:tag'], request: asked(2),
    });
    const carolGrant = await grantCase('expires', carol, 'valid', {
        v: 1, client: memepool.did, request: asked(3), expiresAt: '2028-02-29T23:59:59.5Z',
    });
    const daveGrant = await grantCase('one action and an extension kind', dave, 'valid', {
        v: 1, client: widget.did, actions: ['memeplex:tag', 'memeplex:rate', pinned], request: asked(4),
    });
    const grant = { v: 1, client: memepool.did, request: asked(5) };
    await grantCase('an unknown field is ignored', alice, 'valid', { ...grant, label: 'phone' });
    await grantCase('the feed action', alice, 'valid', { ...grant, actions: ['memeplex:feed'] });
    await grantCase('the collection action', alice, 'valid', { ...grant, actions: ['memeplex:post', 'memeplex:collection'] });
    await grantCase('lacks client', alice, 'schema', without(grant, 'client'));
    await grantCase('client is not a DID', alice, 'schema', { ...grant, client: 'memepool' });
    await grantCase('no actions listed', alice, 'schema', { ...grant, actions: [] });
    await grantCase('an action twice', alice, 'schema', { ...grant, actions: ['memeplex:tag', 'memeplex:tag'] });
    await grantCase('an unknown action', alice, 'schema', { ...grant, actions: ['memeplex:delete'] });
    await grantCase('an extension kind that is not pinned', alice, 'schema', { ...grant, actions: [image.did] });
    await grantCase('a request that is not a DID', alice, 'schema', { ...grant, request: 'the request' });
    await grantCase('an expiry with an offset', alice, 'schema', { ...grant, expiresAt: '2026-12-31T00:00:00+00:00' });
    await grantCase('an expiry without a time', alice, 'schema', { ...grant, expiresAt: '2026-12-31' });
    await grantCase('an expiry on a day that does not exist', alice, 'expiry-instant', { ...grant, expiresAt: '2026-02-30T00:00:00Z' });
    await grantCase('an expiry on a leap day a century year lacks', alice, 'expiry-instant', { ...grant, expiresAt: '2100-02-29T00:00:00Z' });
    await grantCase('an expiry in a month that does not exist', alice, 'expiry-instant', { ...grant, expiresAt: '2026-13-01T00:00:00Z' });
    await grantCase('an expiry at an hour that does not exist', alice, 'expiry-instant', { ...grant, expiresAt: '2026-12-31T25:00:00Z' });
    await grantCase('a later v', alice, 'unsupported', { ...grant, v: 2 });
    await grantCase('lacks v', alice, 'version', without(grant, 'v'));
    await grantCase('v as a string', alice, 'version', { ...grant, v: '1' });

    const request = { v: 1, name: 'Memepool', registries: ['BTC:mainnet'] };
    const requestCase = (name: string, expect: Validity, memeplexGrantRequest: Record<string, unknown>) => {
        cases.push({ name: `grant request: ${name}`, schema: 'grant-request', member: 'memeplexGrantRequest', expect, request: memeplexGrantRequest });
    };
    requestCase('every core kind', 'valid', request);
    requestCase('some actions and an expiry', 'valid', {
        ...request, actions: ['memeplex:post', 'memeplex:reply', 'memeplex:tag'], expiresAt: '2026-12-31T00:00:00Z',
    });
    requestCase('a name of 100 code points', 'valid', { ...request, name: codePoints(100) });
    requestCase('lacks name', 'schema', without(request, 'name'));
    requestCase('an unknown field is ignored', 'valid', { ...request, client: memepool.did });
    requestCase('an empty name', 'schema', { ...request, name: '' });
    requestCase('a name of 101 code points', 'schema', { ...request, name: codePoints(101) });
    requestCase('an expiry on a day that does not exist', 'expiry-instant', { ...request, expiresAt: '2027-02-29T00:00:00Z' });
    requestCase('several registries the client can publish on', 'valid', { ...request, registries: ['BTC:mainnet', 'SOL:mainnet-beta'] });
    requestCase('lacks registries', 'schema', without(request, 'registries'));
    requestCase('every permitted registry', 'valid', { ...request, registries: ['BTC:mainnet', 'ZEC:mainnet', 'ETH:mainnet', 'SOL:mainnet-beta'] });
    requestCase('no registries listed', 'schema', { ...request, registries: [] });
    requestCase('a registry twice', 'schema', { ...request, registries: ['BTC:mainnet', 'BTC:mainnet'] });
    requestCase('a registry that is not permitted', 'schema', { ...request, registries: ['BTC:mainnet', 'BTC:signet'] });
    requestCase('registries that are not a list', 'schema', { ...request, registries: 'BTC:mainnet' });

    // Objects. Each is created by the client that holds its author's grant.
    const by = (user: Signer, held: Identity) => ({ v: 1, author: user.did, grant: held.did });
    const objectCase = async (name: string, client: Signer, expect: Validity, memeplex: Record<string, unknown>) => {
        const created = await asset(client, { memeplex });
        const schema = Object.keys(KINDS).find(kind => kind === memeplex.kind) as SchemaName | undefined;
        cases.push({ name, ...(schema ? { schema } : {}), member: 'memeplex', expect, ...created });
        return created;
    };
    const markdown = { cid: await cid(2), type: 'text/markdown', bytes: 48213 };

    const post = { ...by(alice, aliceGrant), kind: 'post', text: 'Every post on Memepool is a DID.' };
    const alicePost = await objectCase('post: text and tags', memepool, 'valid', { ...post, tags: ['archon', 'memeplex'] });
    const aimed = { target: alicePost.did, targetVersion: versionId(alicePost) };

    await objectCase('post: embeds an image', memepool, 'valid', {
        ...post, text: `So is this photo.\n\n![A canvas tent full of people facing a projector screen](${pinned})`,
    });
    await objectCase('post: an article', memepool, 'valid', {
        ...by(alice, aliceGrant), kind: 'post',
        title: 'Why every post should be a DID',
        subtitle: 'Objects as identifiers, not rows in someone\'s database',
        summary: 'Permalinks, edit history and provable timestamps for free.',
        content: markdown,
        tags: ['archon', 'publishing'],
    });
    await objectCase('post: a quote post', memepool, 'valid', {
        ...by(bob, bobGrant), kind: 'post', ...aimed, text: 'This is the clearest explanation of the idea so far.',
    });
    await objectCase('post: a plain boost', memepool, 'valid', { ...by(bob, bobGrant), kind: 'post', ...aimed });
    await objectCase('post: text of 10,000 code points', memepool, 'valid', { ...post, text: codePoints(10000) });
    await objectCase('post: empty text', memepool, 'valid', { ...post, text: '' });
    await objectCase('post: 20 tags, one of 64 code points', memepool, 'valid', {
        ...post, tags: [...Array.from({ length: 19 }, (_, i) => `tag-${i}`), codePoints(64)],
    });
    await objectCase('post: a title, subtitle and summary at their limits', memepool, 'valid', {
        ...post, title: codePoints(300), subtitle: codePoints(300), summary: codePoints(5000),
    });
    await objectCase('post: an unknown field is ignored', memepool, 'valid', { ...post, text: 'With a mood.', mood: 'cheerful' });
    await objectCase('post: a CIDv0 content reference', memepool, 'valid', {
        ...by(alice, aliceGrant), kind: 'post',
        content: { ...markdown, cid: 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG' },
    });
    await objectCase('post: text and content', memepool, 'schema', { ...post, content: markdown });

    // A post, a paper or a reply names the users it mentions.
    await objectCase('post: mentions two users', memepool, 'valid', { ...post, mentions: [bob.did, carol.did] });
    await objectCase('post: 16 mentions', memepool, 'valid', { ...post, mentions: Array.from({ length: 16 }, (_, at) => `${bob.did}${at}`) });
    await objectCase('post: 17 mentions', memepool, 'schema', { ...post, mentions: Array.from({ length: 17 }, (_, at) => `${bob.did}${at}`) });
    await objectCase('post: no mentions listed', memepool, 'schema', { ...post, mentions: [] });
    await objectCase('post: a user mentioned twice', memepool, 'schema', { ...post, mentions: [bob.did, bob.did] });
    await objectCase('post: a mention that is an address', memepool, 'schema', { ...post, mentions: ['bob@example.org'] });
    await objectCase('post: mentions that are not a list', memepool, 'schema', { ...post, mentions: bob.did });

    // A post or a paper states how it relates to a version of another object.
    const related = (relation: string) => ({ relation, ...aimed });
    await objectCase('post: a translation of another post', memepool, 'valid', { ...post, relations: [related('translation-of')] });
    await objectCase('post: every relation, and a reply to what it relates to', memepool, 'valid', {
        ...post, ...aimed, relations: ['translation-of', 'corrects', 'retracts', 'uses', 'part-of'].map(related),
    });
    await objectCase('post: 16 relations', memepool, 'valid', {
        ...post, relations: Array.from({ length: 16 }, (_, at) => ({ relation: 'uses', target: `${alicePost.did}${at}`, targetVersion: versionId(alicePost) })),
    });
    await objectCase('post: a relation with an unknown field', memepool, 'valid', { ...post, relations: [{ ...related('uses'), note: 'the data' }] });
    await objectCase('post: 17 relations', memepool, 'schema', {
        ...post, relations: Array.from({ length: 17 }, (_, at) => ({ relation: 'uses', target: `${alicePost.did}${at}`, targetVersion: versionId(alicePost) })),
    });
    await objectCase('post: no relations listed', memepool, 'schema', { ...post, relations: [] });
    await objectCase('post: a relation twice', memepool, 'schema', { ...post, relations: [related('uses'), related('uses')] });
    await objectCase('post: a relation that replaces', memepool, 'schema', { ...post, relations: [related('replaces')] });
    await objectCase('post: a relation without its targetVersion', memepool, 'schema', { ...post, relations: [without(related('uses'), 'targetVersion')] });
    await objectCase('post: a relation without its target', memepool, 'schema', { ...post, relations: [without(related('uses'), 'target')] });
    await objectCase('post: a relation without its name', memepool, 'schema', { ...post, relations: [without(related('uses'), 'relation')] });
    await objectCase('post: a relation whose targetVersion is a DID', memepool, 'schema', { ...post, relations: [{ ...related('uses'), targetVersion: alicePost.did }] });
    await objectCase('post: relations that are not a list', memepool, 'schema', { ...post, relations: related('uses') });
    await objectCase('post: no body and no target', memepool, 'schema', without(post, 'text'));
    await objectCase('post: text of 10,001 code points', memepool, 'schema', { ...post, text: codePoints(10001) });
    await objectCase('post: target without targetVersion', memepool, 'schema', { ...post, target: alicePost.did });
    await objectCase('post: targetVersion without target', memepool, 'schema', { ...post, targetVersion: versionId(alicePost) });
    await objectCase('post: targetVersion is a DID', memepool, 'schema', { ...post, ...aimed, targetVersion: alicePost.did });
    await objectCase('post: subtitle without title', memepool, 'schema', { ...post, subtitle: 'A subtitle' });
    await objectCase('post: summary without title', memepool, 'schema', { ...post, summary: 'A summary' });
    await objectCase('post: a title of 301 code points', memepool, 'schema', { ...post, title: codePoints(301) });
    await objectCase('post: a summary of 5,001 code points', memepool, 'schema', {
        ...post, title: 'A title', summary: codePoints(5001),
    });
    await objectCase('post: no tags listed', memepool, 'schema', { ...post, tags: [] });
    const first = { firstPublished: '2019-03-12', original: 'https://example.org/2019/03/a-title' };
    await objectCase('post: when and where it first appeared', memepool, 'valid', { ...post, title: 'A title', ...first });
    await objectCase('post: when it first appeared, and not where', memepool, 'valid', { ...post, firstPublished: '2020-02-29' });
    await objectCase('post: where it first appeared, at 2,000 characters', memepool, 'valid', {
        ...post, original: `https://example.org/${'a'.repeat(1980)}`,
    });
    await objectCase('post: first published on a day that is none', memepool, 'first-published', { ...post, firstPublished: '2019-02-29' });
    await objectCase('post: first published in a month that is none', memepool, 'first-published', { ...post, firstPublished: '2019-13-01' });
    await objectCase('post: first published at a time of day', memepool, 'schema', { ...post, firstPublished: '2019-03-12T00:00:00Z' });
    await objectCase('post: first published without a day', memepool, 'schema', { ...post, firstPublished: '2019-03' });
    await objectCase('post: an original that is not https', memepool, 'schema', { ...post, original: 'http://example.org/a-title' });
    await objectCase('post: an original that is a script', memepool, 'schema', { ...post, original: ['javascript', 'alert(1)'].join(':') });
    await objectCase('post: an original with a space in it', memepool, 'schema', { ...post, original: 'https://example.org/a title' });
    await objectCase('post: an original of 2,001 characters', memepool, 'schema', {
        ...post, original: `https://example.org/${'a'.repeat(1981)}`,
    });
    await objectCase('post: 21 tags', memepool, 'schema', { ...post, tags: Array.from({ length: 21 }, (_, i) => `tag-${i}`) });
    await objectCase('post: an empty tag', memepool, 'schema', { ...post, tags: [''] });
    await objectCase('post: a tag of 65 code points', memepool, 'schema', { ...post, tags: [codePoints(65)] });
    await objectCase('post: content that is not Markdown', memepool, 'schema', {
        ...without(post, 'text'), content: { ...markdown, type: 'text/html' },
    });
    await objectCase('post: content without bytes', memepool, 'schema', {
        ...without(post, 'text'), content: without(markdown, 'bytes'),
    });
    await objectCase('post: content with negative bytes', memepool, 'schema', {
        ...without(post, 'text'), content: { ...markdown, bytes: -1 },
    });
    await objectCase('post: content whose cid is not a CID', memepool, 'schema', {
        ...without(post, 'text'), content: { ...markdown, cid: 'https://example.com/post.md' },
    });
    await objectCase('post: author is not a DID', memepool, 'schema', { ...post, author: 'alice' });
    await objectCase('post: a later v', memepool, 'unsupported', { ...post, v: 2 });
    await objectCase('post: v zero', memepool, 'unsupported', { ...post, v: 0 });
    // A value that does not say which rules apply to it is invalid, not unsupported.
    await objectCase('post: lacks v', memepool, 'version', without(post, 'v'));
    await objectCase('post: v as a string', memepool, 'version', { ...post, v: '1' });
    await objectCase('post: v with a fraction', memepool, 'version', { ...post, v: 1.5 });
    await objectCase('post: v null', memepool, 'version', { ...post, v: null });
    // Nor does one that names no core kind say which schema applies.
    await objectCase('object: lacks kind', memepool, 'kind', without(post, 'kind'));
    await objectCase('object: a kind that is not a core kind', memepool, 'kind', { ...post, kind: 'article' });
    await objectCase('object: a core kind in another case', memepool, 'kind', { ...post, kind: 'Post' });
    await objectCase('object: an empty kind', memepool, 'kind', { ...post, kind: '' });
    await objectCase('object: a kind that is not a string', memepool, 'kind', { ...post, kind: 42 });
    // The rules are chosen first: under another v, the kind cannot be judged.
    await objectCase('object: a later v and no core kind', memepool, 'unsupported', { ...post, v: 2, kind: 'article' });

    const paper = {
        ...by(alice, aliceOwnGrant), kind: 'paper',
        title: 'Convergent Replay of Signed DID Histories',
        summary: 'We show that nodes receiving the same signed operations reach the same histories.',
        authors: [alice.did, bob.did],
        content: { cid: await cid(3), type: 'text/markdown', bytes: 61207 },
    };
    const alicePaper = await objectCase('paper: with a PDF and LaTeX source', aliceClient, 'valid', {
        ...paper,
        pdf: { cid: await cid(4), type: 'application/pdf', bytes: 912340 },
        source: { cid: await cid(5), type: 'application/x-tex', bytes: 84112 },
        tags: ['distributed-systems', 'did'],
    });
    const revision = { target: alicePaper.did, targetVersion: versionId(alicePaper) };
    await objectCase('paper: one author and a source archive', aliceClient, 'valid', {
        ...paper, authors: [alice.did], subtitle: 'A proof', source: { cid: await cid(5), type: 'application/gzip', bytes: 84112 },
    });
    await objectCase('paper: when and where it first appeared', aliceClient, 'valid', { ...paper, ...first });
    await objectCase('paper: first published on a day that is none', aliceClient, 'first-published', { ...paper, firstPublished: '2021-04-31' });
    await objectCase('paper: a source that is not LaTeX or an archive', aliceClient, 'schema', {
        ...paper, source: { cid: await cid(5), type: 'application/zip', bytes: 84112 },
    });
    await objectCase('paper: a pdf that is not a PDF', aliceClient, 'schema', {
        ...paper, pdf: { cid: await cid(4), type: 'text/markdown', bytes: 912340 },
    });
    await objectCase('paper: no authors listed', aliceClient, 'schema', { ...paper, authors: [] });
    await objectCase('paper: corrects and uses other papers', aliceClient, 'valid', {
        ...paper, relations: [{ relation: 'corrects', ...revision }, { relation: 'uses', target: alicePost.did, targetVersion: versionId(alicePost) }],
    });
    await objectCase('paper: an author twice', aliceClient, 'schema', { ...paper, authors: [alice.did, alice.did] });
    await objectCase('paper: mentions a user it does not list as an author', aliceClient, 'valid', { ...paper, mentions: [carol.did] });
    await objectCase('paper: authors without the author', aliceClient, 'paper-authors', { ...paper, authors: [bob.did, carol.did] });

    const reply = { ...by(bob, bobGrant), kind: 'reply', ...aimed, text: 'Including the reactions?' };
    await objectCase('reply: text', memepool, 'valid', reply);
    await objectCase('reply: mentions a user', memepool, 'valid', { ...reply, mentions: [carol.did] });
    await objectCase('reply: content', memepool, 'valid', { ...without(reply, 'text'), content: markdown });
    await objectCase('reply: a review', memepool, 'valid', {
        ...by(carol, carolGrant), kind: 'reply', ...revision,
        verdict: 'minor revisions', text: 'The convergence argument holds, but section 4 assumes a settled prefix.',
    });
    await objectCase('reply: no body', memepool, 'schema', without(reply, 'text'));
    await objectCase('reply: text and content', memepool, 'schema', { ...reply, content: markdown });
    await objectCase('reply: a verdict of 301 code points', memepool, 'schema', { ...reply, verdict: codePoints(301) });

    // A response names a passage of its target's source text by byte offsets
    // and the text between them. Whether the passage holds in the target is for
    // a reader to check; validity is its shape and `start < end`.
    const passage = { start: 0, end: 22, exact: 'Every post on Memepool' };
    await objectCase('reply: about a passage', memepool, 'valid', { ...reply, passage });
    await objectCase('reply: a review of a passage', memepool, 'valid', {
        ...by(carol, carolGrant), kind: 'reply', ...revision, verdict: 'minor revisions',
        passage: { start: 1520, end: 1555, exact: 'Section 4 assumes a settled prefix.' },
        text: 'This needs an argument.',
    });
    await objectCase('reply: a passage that does not hold in its target', memepool, 'valid', { ...reply, passage: { ...passage, exact: 'Not in the post' } });
    await objectCase('reply: a passage with a quote of 1,000 code points', memepool, 'valid', { ...reply, passage: { start: 0, end: 4000, exact: codePoints(1000) } });
    await objectCase('reply: a passage that ends at the largest offset', memepool, 'valid', { ...reply, passage: { ...passage, end: 2 ** 31 } });
    await objectCase('reply: a passage with an unknown field is ignored', memepool, 'valid', { ...reply, passage: { ...passage, prefix: 'The ' } });
    await objectCase('reply: a passage that ends past the largest offset', memepool, 'schema', { ...reply, passage: { ...passage, end: 2 ** 31 + 1 } });
    await objectCase('reply: a passage that starts before the text', memepool, 'schema', { ...reply, passage: { ...passage, start: -1 } });
    await objectCase('reply: a passage with an offset that is not an integer', memepool, 'schema', { ...reply, passage: { ...passage, end: 21.5 } });
    await objectCase('reply: a passage with offsets that are strings', memepool, 'schema', { ...reply, passage: { ...passage, start: '0', end: '22' } });
    await objectCase('reply: a passage with a quote of 1,001 code points', memepool, 'schema', { ...reply, passage: { start: 0, end: 4004, exact: codePoints(1001) } });
    await objectCase('reply: a passage with an empty quote', memepool, 'schema', { ...reply, passage: { ...passage, exact: '' } });
    await objectCase('reply: a passage without its quote', memepool, 'schema', { ...reply, passage: without(passage, 'exact') });
    await objectCase('reply: a passage without its start', memepool, 'schema', { ...reply, passage: without(passage, 'start') });
    await objectCase('reply: a passage without its end', memepool, 'schema', { ...reply, passage: without(passage, 'end') });
    await objectCase('reply: a passage that is not an object', memepool, 'schema', { ...reply, passage: 'Every post on Memepool' });
    await objectCase('reply: a passage that starts where it ends', memepool, 'passage-bounds', { ...reply, passage: { ...passage, start: 22 } });
    await objectCase('reply: a passage upside down', memepool, 'passage-bounds', { ...reply, passage: { ...passage, start: 22, end: 0 } });
    await objectCase('post: a quote post about a passage', memepool, 'valid', {
        ...by(bob, bobGrant), kind: 'post', ...aimed, passage, text: 'This is the clearest sentence of it.',
    });
    await objectCase('post: a boost of a passage', memepool, 'valid', { ...by(bob, bobGrant), kind: 'post', ...aimed, passage });
    await objectCase('post: a passage without a target', memepool, 'schema', { ...post, passage });
    await objectCase('post: a passage upside down', memepool, 'passage-bounds', { ...by(bob, bobGrant), kind: 'post', ...aimed, passage: { ...passage, start: 30 } });

    const rating = { ...by(carol, carolGrant), kind: 'rating', ...revision, rating: 3, min: 1, max: 5 };
    await objectCase('rating: three stars of five', memepool, 'valid', rating);
    await objectCase('rating: a thumbs up', memepool, 'valid', { ...rating, rating: 1, min: 0, max: 1 });
    await objectCase('rating: a centred scale', memepool, 'valid', { ...rating, rating: 0, min: -2, max: 2 });
    await objectCase('rating: at the bottom of its scale', memepool, 'valid', { ...rating, rating: 1 });
    await objectCase('rating: the widest scale', memepool, 'valid', { ...rating, rating: 0, min: -100, max: 100 });
    await objectCase('rating: a scale that starts too low', memepool, 'schema', { ...rating, min: -101 });
    await objectCase('rating: a scale that ends too high', memepool, 'schema', { ...rating, max: 101 });
    await objectCase('rating: a scale too large to subtract', memepool, 'schema', { ...rating, rating: 0, min: -1e308, max: 1e308 });
    await objectCase('rating: not an integer', memepool, 'schema', { ...rating, rating: 3.5 });
    await objectCase('rating: a string', memepool, 'schema', { ...rating, rating: '3' });
    await objectCase('rating: above its scale', memepool, 'rating-bounds', { ...rating, rating: 6 });
    await objectCase('rating: below its scale', memepool, 'rating-bounds', { ...rating, rating: 0 });
    await objectCase('rating: a scale of one point', memepool, 'rating-bounds', { ...rating, rating: 3, min: 3, max: 3 });
    await objectCase('rating: a scale upside down', memepool, 'rating-bounds', { ...rating, min: 5, max: 1 });
    await objectCase('rating: of a passage', memepool, 'valid', { ...rating, passage: { start: 1520, end: 1555, exact: 'Section 4 assumes a settled prefix.' } });
    await objectCase('rating: of a passage that starts where it ends', memepool, 'passage-bounds', { ...rating, passage: { start: 1520, end: 1520, exact: 'S' } });

    const tag = { ...by(dave, daveGrant), kind: 'tag', ...aimed, tag: 'cryptography' };
    await objectCase('tag: a word', widget, 'valid', tag);
    await objectCase('tag: a reaction', widget, 'valid', { ...tag, tag: '❤️' });
    await objectCase('tag: a custom emoji', widget, 'valid', { ...tag, tag: ':catjam:', image: pinned });
    await objectCase('tag: a coauthor confirming a revision', memepool, 'valid', {
        ...by(bob, bobGrant), kind: 'tag', ...revision, tag: 'coauthor',
    });
    await objectCase('tag: 64 code points', widget, 'valid', { ...tag, tag: codePoints(64) });
    await objectCase('tag: empty', widget, 'schema', { ...tag, tag: '' });
    await objectCase('tag: 65 code points', widget, 'schema', { ...tag, tag: codePoints(65) });
    await objectCase('tag: an image that is not pinned', widget, 'schema', { ...tag, tag: ':catjam:', image: image.did });
    await objectCase('tag: an image by URL', widget, 'schema', { ...tag, tag: ':catjam:', image: 'https://example.com/catjam.png' });
    await objectCase('tag: a word on a passage', widget, 'valid', { ...tag, tag: 'disputed', passage: { start: 0, end: 22, exact: 'Every post on Memepool' } });
    await objectCase('tag: a reaction on a passage', widget, 'valid', { ...tag, tag: '❤️', passage: { start: 0, end: 22, exact: 'Every post on Memepool' } });
    await objectCase('tag: a passage upside down', widget, 'passage-bounds', { ...tag, passage: { start: 22, end: 0, exact: 'Every post on Memepool' } });

    const lists = { cid: await cid(6), type: 'application/json', bytes: 5120 };
    const feed = { ...by(alice, aliceGrant), kind: 'feed', title: 'Bitcoin researchers', content: lists };
    await objectCase('feed: a title and its lists', memepool, 'valid', feed);
    await objectCase('feed: a title of 300 code points', memepool, 'valid', { ...feed, title: codePoints(300) });
    // The lists belong in the document `content` refers to. In the object they
    // are an unknown field, and ignored like any other.
    await objectCase('feed: an unknown field is ignored', memepool, 'valid', { ...feed, follows: [bob.did] });
    await objectCase('feed: a title of 301 code points', memepool, 'schema', { ...feed, title: codePoints(301) });
    await objectCase('feed: a title that is not a string', memepool, 'schema', { ...feed, title: ['Bitcoin researchers'] });
    await objectCase('feed: content that is Markdown', memepool, 'schema', { ...feed, content: markdown });
    await objectCase('feed: content without a type', memepool, 'schema', { ...feed, content: without(lists, 'type') });
    await objectCase('feed: content without bytes', memepool, 'schema', { ...feed, content: without(lists, 'bytes') });
    await objectCase('feed: content with negative bytes', memepool, 'schema', { ...feed, content: { ...lists, bytes: -1 } });
    await objectCase('feed: content whose cid is not a CID', memepool, 'schema', { ...feed, content: { ...lists, cid: 'https://example.com/feed.json' } });
    await objectCase('feed: the lists in place of a reference', memepool, 'schema', { ...feed, content: { follows: [bob.did] } });
    await objectCase('feed: a later v', memepool, 'unsupported', { ...feed, v: 2 });

    // A collection holds its contents in the document `content` refers to, as
    // a feed holds its lists.
    const contents = { cid: await cid(7), type: 'application/json', bytes: 2048 };
    const collection = { ...by(alice, aliceGrant), kind: 'collection', title: 'The Book of Signed Histories', content: contents };
    await objectCase('collection: a title and its contents', memepool, 'valid', collection);
    await objectCase('collection: a subtitle and a summary at their limits', memepool, 'valid', {
        ...collection, title: codePoints(300), subtitle: codePoints(300), summary: codePoints(5000),
    });
    // An issue is a collection that is part of its periodical.
    await objectCase('collection: part of another collection', memepool, 'valid', {
        ...collection, title: 'Issue 1', relations: [{ relation: 'part-of', ...aimed }],
    });
    await objectCase('collection: the contents in the object are an unknown field, and ignored', memepool, 'valid', {
        ...collection, entries: [{ did: alicePost.did }],
    });
    await objectCase('collection: a title of 301 code points', memepool, 'schema', { ...collection, title: codePoints(301) });
    await objectCase('collection: a subtitle of 301 code points', memepool, 'schema', { ...collection, subtitle: codePoints(301) });
    await objectCase('collection: a summary of 5,001 code points', memepool, 'schema', { ...collection, summary: codePoints(5001) });
    await objectCase('collection: content that is Markdown', memepool, 'schema', { ...collection, content: markdown });
    await objectCase('collection: the contents in place of a reference', memepool, 'schema', { ...collection, content: { collection: 1, entries: [] } });
    await objectCase('collection: a relation without its targetVersion', memepool, 'schema', {
        ...collection, relations: [without({ relation: 'part-of', ...aimed }, 'targetVersion')],
    });
    await objectCase('collection: a later v', memepool, 'unsupported', { ...collection, v: 2 });

    // The strictness rule, for every kind: each required field, and each field
    // another kind defines.
    const whole: Record<string, { client: Signer; value: Record<string, unknown> }> = {
        post: { client: memepool, value: post },
        paper: { client: aliceClient, value: paper },
        reply: { client: memepool, value: reply },
        rating: { client: memepool, value: rating },
        tag: { client: widget, value: tag },
        feed: { client: memepool, value: feed },
        collection: { client: memepool, value: collection },
    };
    for (const [kind, { allowed, required }] of Object.entries(KINDS)) {
        const { client, value } = whole[kind];
        for (const field of required) {
            await objectCase(`${kind}: lacks ${field}`, client, 'schema', without(value, field));
        }
        for (const field of Object.keys(FOREIGN).filter(name => !allowed.includes(name))) {
            await objectCase(`${kind}: has ${field}`, client, 'schema', { ...value, [field]: FOREIGN[field] });
        }
    }

    // An object of any kind may name no grant, which is how its author
    // publishes it under their own key. The author creates it.
    const authorOf: Record<string, Signer> = { post: alice, paper: alice, reply: bob, rating: carol, tag: dave, feed: alice, collection: alice };
    for (const kind of Object.keys(KINDS)) {
        await objectCase(`${kind}: no grant, published by its author`, authorOf[kind], 'valid', without(whole[kind].value, 'grant'));
    }
    await objectCase('post: grant is not a DID', memepool, 'schema', { ...post, grant: 'memepool' });
    await objectCase('post: grant is null', alice, 'schema', { ...post, grant: null });

    // Any kind may continue an object, naming it and a version of it, as a
    // response names its target.
    const continued = { continues: alicePost.did, continuesVersion: versionId(alicePost) };
    for (const kind of Object.keys(KINDS)) {
        await objectCase(`${kind}: a continuation`, whole[kind].client, 'valid', { ...whole[kind].value, ...continued });
    }
    await objectCase('post: continues without continuesVersion', memepool, 'schema', { ...post, continues: alicePost.did });
    await objectCase('post: continuesVersion without continues', memepool, 'schema', { ...post, continuesVersion: versionId(alicePost) });
    await objectCase('post: continuesVersion is a DID', memepool, 'schema', { ...post, continues: alicePost.did, continuesVersion: alicePost.did });
    await objectCase('post: continues is not a DID', memepool, 'schema', { ...post, ...continued, continues: 'post' });
    await objectCase('tag: continues without continuesVersion', widget, 'schema', { ...tag, continues: alicePost.did });

    const publish = ({ did, operation }: Identity): Identity => ({ did, operation });
    return {
        description: 'Signed Memeplex v1 objects and grants with the outcome of validating each. '
            + 'Written by tests/memeplex/vectors.ts; see tests/memeplex/schemas.test.ts.',
        registry: REGISTRY,
        identities: {
            alice: publish(alice), bob: publish(bob), carol: publish(carol), dave: publish(dave),
            memepool: publish(memepool), aliceClient: publish(aliceClient), widget: publish(widget),
        },
        assets: { image },
        cases,
    };
}
