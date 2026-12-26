// Synthetic signing keys only. Run from the repository root after building packages.
import fs from 'node:fs';
import CipherNode from '../../packages/cipher/dist/esm/cipher-node.js';
import Gatekeeper from '../../packages/gatekeeper/dist/esm/gatekeeper.js';
import DbJsonMemory from '../../packages/gatekeeper/dist/esm/db/json-memory.js';
import MemoryClient from '../../packages/ipfs/dist/esm/memory-client.js';

const cipher = new CipherNode();
const g = new Gatekeeper({ db: new DbJsonMemory('controller-index'), ipfs: new MemoryClient(), registries: ['local', 'hyperswarm'] });
const t = '2026-01-01T00:00:00.000Z';
const registry = 'local';
const sign = (op, key, signer) => ({
    ...op,
    proof: {
        type: 'EcdsaSecp256k1Signature2019',
        created: t,
        verificationMethod: signer,
        proofPurpose: 'authentication',
        proofValue: Buffer.from(cipher.signHash(cipher.hashJSON(op), key.privateJwk), 'hex').toString('base64url'),
    },
});
const keyA = cipher.generateJwk(new Uint8Array(32).fill(71));
const keyB = cipher.generateJwk(new Uint8Array(32).fill(72));

const operations = [];
const submit = async op => {
    operations.push(op);
    return op.type === 'create' ? g.createDID(op) : g.updateDID(op);
};
const agent = async key => {
    const op = sign({ type: 'create', created: t, registration: { version: 1, type: 'agent', registry }, publicJwk: key.publicJwk }, key, '#key-1');
    return { did: await submit(op), op };
};
const asset = async (controller, key, data, registration = {}) => {
    const op = sign({ type: 'create', created: t, registration: { version: 1, type: 'asset', registry, ...registration }, controller, data }, key, `${controller}#key-1`);
    return { did: await submit(op), op };
};

const a = await agent(keyA);
const b = await agent(keyB);

// An agent whose document names itself as its controller is not an asset.
const rootA = (await g.resolveDID(a.did)).didDocument;
await submit(sign({ type: 'update', did: a.did, previd: await g.generateCID(a.op), doc: { didDocument: { ...rootA, controller: a.did } } }, keyA, `${a.did}#key-1`));

const listed = [];
for (const n of [1, 2, 3, 4]) listed.push((await asset(a.did, keyA, `asset ${n}`)).did);
const expiring = await asset(a.did, keyA, 'expiring', { validUntil: '2099-01-01T00:00:00.000Z' });
const deleted = await asset(a.did, keyA, 'deleted');
await submit(sign({ type: 'delete', did: deleted.did, previd: await g.generateCID(deleted.op) }, keyA, `${a.did}#key-1`));
const transferred = await asset(a.did, keyA, 'transferred');
const transferredDoc = (await g.resolveDID(transferred.did)).didDocument;
await submit(sign({ type: 'update', did: transferred.did, previd: await g.generateCID(transferred.op), doc: { didDocument: { ...transferredDoc, controller: b.did } } }, keyA, `${a.did}#key-1`));
const ofB = await asset(b.did, keyB, 'of B');

// What the index must hold, sorted here and not read from a Gatekeeper.
const sorted = dids => [...dids].sort();
const ofA = sorted(listed);
const heldByB = sorted([transferred.did, ofB.did]);
const page = (assets, more) => (more ? { assets, next: assets[assets.length - 1] } : { assets });
const invalid = field => ({ status: 400, body: { error: `Invalid parameter: ${field}` } });

const requests = [
    { name: 'every asset of a self-controlled agent, without the agent', controller: a.did, query: '', status: 200, body: page(ofA, false) },
    { name: 'a first page', controller: a.did, query: 'limit=2', status: 200, body: page(ofA.slice(0, 2), true) },
    { name: 'the last page, ending exactly at the limit', controller: a.did, query: `after=${ofA[1]}&limit=2`, status: 200, body: page(ofA.slice(2), false) },
    { name: 'after the first asset', controller: a.did, query: `after=${ofA[0]}&limit=3`, status: 200, body: page(ofA.slice(1), false) },
    { name: 'a cursor between assets', controller: a.did, query: `after=${ofA[1]}0&limit=1`, status: 200, body: page(ofA.slice(2, 3), true) },
    { name: 'a cursor before every DID', controller: a.did, query: 'after=a', status: 200, body: page(ofA, false) },
    { name: 'a cursor after every DID', controller: a.did, query: 'after=did%3Acid%3Az', status: 200, body: page([], false) },
    { name: 'the largest page', controller: a.did, query: 'limit=1000', status: 200, body: page(ofA, false) },
    { name: 'a transferred asset is its new controller\'s', controller: b.did, query: '', status: 200, body: page(heldByB, false) },
    { name: 'an asset controls nothing', controller: listed[0], query: '', status: 200, body: page([], false) },
    { name: 'an expiring asset controls nothing', controller: expiring.did, query: '', status: 200, body: page([], false) },
    { name: 'an unknown DID controls nothing', controller: 'did:cid:unknown', query: '', status: 200, body: page([], false) },
    { name: 'a limit of zero', controller: a.did, query: 'limit=0', ...invalid('limit') },
    { name: 'a limit above the largest page', controller: a.did, query: 'limit=1001', ...invalid('limit') },
    { name: 'a limit past a safe integer', controller: a.did, query: 'limit=99999999999999999999', ...invalid('limit') },
    { name: 'a negative limit', controller: a.did, query: 'limit=-1', ...invalid('limit') },
    { name: 'a fractional limit', controller: a.did, query: 'limit=1.5', ...invalid('limit') },
    { name: 'a limit with a sign', controller: a.did, query: 'limit=%2B5', ...invalid('limit') },
    { name: 'a limit that is not a number', controller: a.did, query: 'limit=ten', ...invalid('limit') },
    { name: 'an empty limit', controller: a.did, query: 'limit=', ...invalid('limit') },
    { name: 'a repeated limit', controller: a.did, query: 'limit=1&limit=2', ...invalid('limit') },
    { name: 'an empty cursor', controller: a.did, query: 'after=', ...invalid('after') },
    { name: 'a repeated cursor', controller: a.did, query: `after=${ofA[0]}&after=${ofA[1]}`, ...invalid('after') },
    { name: 'a bad cursor is reported before a bad limit', controller: a.did, query: 'after=&limit=0', ...invalid('after') },
];

const fixture = {
    description: 'GET /api/v1/controllers/:did/assets on a node that holds `operations`, submitted in order to POST /api/v1/did. Each request is sent with its `query` string as written, and must be answered with `status` and `body`. Read by listControlledAssets in packages/gatekeeper/src/gatekeeper.ts and list_controlled_assets in rust/services/gatekeeper/src/api.rs. Regenerate with node tests/gatekeeper/generate-controller-index-vectors.mjs.',
    dids: { agentA: a.did, agentB: b.did, listed: ofA, expiring: expiring.did, deleted: deleted.did, transferred: transferred.did, ofB: ofB.did },
    operations,
    requests,
};
fs.writeFileSync('tests/gatekeeper/controller-index-vectors.json', JSON.stringify(fixture, null, 2) + '\n');
