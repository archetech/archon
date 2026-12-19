// Signed histories in which a controller's creation receipt is replaced after
// its dependents are known. Synthetic signing keys only. Run from the
// repository root after building packages.
import fs from 'node:fs';
import CipherNode from '../../packages/cipher/dist/esm/cipher-node.js';
import Gatekeeper from '../../packages/gatekeeper/dist/esm/gatekeeper.js';
import DbJsonMemory from '../../packages/gatekeeper/dist/esm/db/json-memory.js';
import MemoryClient from '../../packages/ipfs/dist/esm/memory-client.js';

const cipher = new CipherNode();
let seed = 71;
const testKey = () => cipher.generateJwk(new Uint8Array(32).fill(seed++));
const T = seconds => new Date(Date.UTC(2026, 0, 1) + seconds * 1000).toISOString();
const CHAIN = 'BTC:signet';

function sign(op, key, signer, created) {
    const proofValue = Buffer.from(cipher.signHash(cipher.hashJSON(op), key.privateJwk), 'hex').toString('base64url');
    return { ...op, proof: { type: 'EcdsaSecp256k1Signature2019', created, verificationMethod: signer, proofPurpose: 'authentication', proofValue } };
}

// The controller's registry, the creation receipt the node holds first and,
// optionally, the receipt of the controller's rotation (its own registry by
// default). The replacement creation receipt is on the controller's registry.
// A chain controller whose rotation stays `local` is anchored only by its
// creation receipt.
const cases = [
    ['hyperswarm', 'local'],
    ['hyperswarm', 'pin'],
    ['hyperswarm', CHAIN],
    ['pin', 'local'],
    ['pin', 'hyperswarm'],
    ['pin', CHAIN],
    ['local', 'hyperswarm'],
    ['local', 'pin'],
    [CHAIN, 'local'],
    [CHAIN, 'hyperswarm'],
    [CHAIN, 'pin'],
    [CHAIN, CHAIN],
    [CHAIN, 'local', 'local'],
    [CHAIN, 'hyperswarm', 'local'],
];

const vectors = [];
for (const [registry, old, rotationReceipt = registry] of cases) {
    const g = new Gatekeeper({ db: new DbJsonMemory('vectors'), ipfs: new MemoryClient(), registries: ['local', 'hyperswarm', 'pin', CHAIN] });
    const event = async (operation, receipt, height) => {
        const anchored = receipt === CHAIN;
        return {
            did: operation.did ?? await g.generateDID(operation),
            opid: await g.generateCID(operation),
            operation,
            registry: receipt,
            time: T(height),
            ...(anchored && { ordinal: [height, 0, 0], registration: { height, index: 0, opidx: 0, txid: `tx${height}`, batch: `batch${height}` } }),
        };
    };
    const k1 = testKey(), k2 = testKey(), k3 = testKey();
    // The creation's proof time differs from its `created`, so the local and
    // gossiped receipts carry different times.
    const create = sign({ type: 'create', created: T(0), registration: { version: 1, type: 'agent', registry }, publicJwk: k1.publicJwk }, k1, '#key-1', T(5));
    const controller = await g.generateDID(create);
    const method = `${controller}#key-1`;
    const documentWith = key => ({
        '@context': ['https://www.w3.org/ns/did/v1'],
        id: controller,
        verificationMethod: [{ id: '#key-1', controller, type: 'EcdsaSecp256k1VerificationKey2019', publicKeyJwk: key.publicJwk }],
        authentication: ['#key-1'],
        assertionMethod: ['#key-1'],
        capabilityInvocation: ['#key-1'],
    });
    // A rotation, then a second rotation that stays unconfirmed unless the
    // controller is on `local`.
    const rotation = sign({ type: 'update', did: controller, previd: await g.generateCID(create), doc: { didDocument: documentWith(k2) } }, k1, method, T(30));
    const second = sign({ type: 'update', did: controller, previd: await g.generateCID(rotation), doc: { didDocument: documentWith(k3) } }, k2, method, T(60));
    const asset = (key, created, data, assetRegistry = 'hyperswarm') =>
        sign({ type: 'create', created, registration: { version: 1, type: 'asset', registry: assetRegistry }, controller, data }, key, method, created);
    const assets = {
        // Signed between the creation's `created` and its proof time.
        between: asset(k1, T(3), 'between'),
        // Signed before the controller's creation.
        before: asset(k1, T(-10), 'before'),
        // Proof-time authorization around the confirmed rotation.
        oldKey: asset(k1, T(20), 'old-key'),
        retired: asset(k1, T(40), 'retired'),
        early: asset(k2, T(20), 'early'),
        rotated: asset(k2, T(40), 'rotated'),
        // Signed with the key of the rotation that is confirmed only on `local`.
        third: asset(k3, T(70), 'third'),
        // Anchored on a chain, with a backdated update anchored after the rotation.
        anchored: asset(k1, T(20), 'anchored', CHAIN),
    };
    const anchoredUpdate = sign({ type: 'update', did: await g.generateDID(assets.anchored), previd: await g.generateCID(assets.anchored), doc: { didDocumentData: 'anchored-update' } }, k1, method, T(20));
    const replacementHeight = old === CHAIN ? 10 : 100;
    const base = [
        await event(create, old, old === CHAIN ? 50 : 0),
        await event(rotation, rotationReceipt, 30),
        await event(second, 'local', 60),
    ];
    for (const [name, operation] of Object.entries(assets)) {
        base.push(await event(operation, name === 'anchored' ? CHAIN : 'local', name === 'anchored' ? 25 : 0));
    }
    base.push(await event(anchoredUpdate, CHAIN, 35));
    const dependents = await Promise.all(Object.values(assets).map(operation => g.generateDID(operation)));
    const rotationNote = rotationReceipt === registry ? '' : ', rotation on ' + rotationReceipt;
    vectors.push({
        name: `${registry} creation receipt ${old} to ${registry}${rotationNote}`,
        registry,
        old,
        controller,
        dependents,
        base,
        replacement: await event(create, registry, replacementHeight),
    });
}
fs.writeFileSync('tests/gatekeeper/creation-receipt-vectors.json', JSON.stringify(vectors, null, 2) + '\n');
