// Seeded random signed histories in the asset-vectors.json shape: one asset,
// its two controller agents, and receipts for all three DIDs. Expected results
// are not computed here; the differential driver takes them from the Lean model.
import Cipher from '../../packages/cipher/dist/esm/cipher-node.js';
import { generateCID } from '../../packages/ipfs/dist/esm/utils.js';

const cipher = new Cipher();
const keys = [211, 212, 213, 214, 215, 216].map(n => cipher.generateJwk(new Uint8Array(32).fill(n)));
const cid = operation => generateCID(operation, { canonical: true });
const date = minute => new Date(Date.UTC(2026, 8, 10, 0, 0) + minute * 60000).toISOString();
const CHAINS = ['BTC:signet', 'ZEC:testnet', 'ETH:sepolia'];
const UNANCHORED = ['hyperswarm', 'pin', 'local'];
const unanchored = name => UNANCHORED.includes(name);
const methodType = 'EcdsaSecp256k1VerificationKey2019';

// SplitMix32: small, fast and identical on every platform.
export function random(seed) {
    let state = seed >>> 0;
    const next = () => {
        state = (state + 0x9e3779b9) >>> 0;
        let z = state;
        z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
        z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
        return ((z ^ (z >>> 16)) >>> 0) / 0x100000000;
    };
    return {
        next,
        int: n => Math.floor(next() * n),
        chance: p => next() < p,
        pick: xs => xs[Math.floor(next() * xs.length)],
        shuffle: xs => {
            const out = xs.slice();
            for (let i = out.length - 1; i > 0; i--) {
                const j = Math.floor(next() * (i + 1));
                [out[i], out[j]] = [out[j], out[i]];
            }
            return out;
        },
    };
}

export async function randomProtocolVector(seed) {
    const r = random(seed);
    const legacy = r.chance(0.5);
    function sign(payload, key, minute, method) {
        const config = { type: legacy ? 'EcdsaSecp256k1Signature2019' : 'DataIntegrityProof',
            ...(!legacy ? { cryptosuite: 'archon-ecdsa-secp256k1-jcs-2026' } : {}),
            created: date(minute), verificationMethod: method, proofPurpose: 'capabilityInvocation' };
        const hash = legacy ? cipher.hashJSON(payload)
            : cipher.hashMessage(Buffer.from(cipher.hashJSON(config) + cipher.hashJSON(payload), 'hex'));
        return { ...payload, proof: { ...config, proofValue: Buffer.from(cipher.signHash(hash, keys[key].privateJwk), 'hex').toString('base64url') } };
    }
    const registryChoice = () => r.chance(0.55) ? r.pick(CHAINS) : r.pick(UNANCHORED);
    const minute = () => 1 + r.int(150);
    const usedKeys = r.shuffle(keys.map((_, i) => i));

    // Agents: genesis plus a random tree of updates, rotations, migrations and deletions.
    const agents = [];
    for (const a of [0, 1]) {
        const key = usedKeys[a];
        const genesisMinute = 1 + r.int(20);
        const genesis = sign({ type: 'create', created: date(genesisMinute),
            registration: { version: 1, type: 'agent', registry: registryChoice() }, publicJwk: keys[key].publicJwk }, key, genesisMinute, '#key-1');
        const did = 'did:cid:' + await cid(genesis);
        // Per operation: verification methods (absolute names) and registry after it.
        const nodes = [{ operation: genesis, methods: [{ id: did + '#key-1', key }], registry: genesis.registration.registry, deleted: false, minute: genesisMinute, depth: 0 }];
        const updates = r.int(5);
        for (let u = 0; u < updates; u++) {
            const live = nodes.map((_, i) => i).filter(i => !nodes[i].deleted);
            // Mostly extend the newest live node; sometimes fork or extend a deleted node,
            // which is the only choice once every branch is deleted.
            const parent = !live.length || r.chance(0.12) ? r.int(nodes.length) : r.chance(0.7) ? live.at(-1) : r.pick(live);
            const before = nodes[parent];
            const previd = await cid(before.operation);
            const signer = before.methods.length && r.chance(0.85) ? r.pick(before.methods) : { id: did + '#key-' + (1 + r.int(3)), key: r.int(keys.length) };
            const reference = r.chance(0.3) ? signer.id.slice(did.length) : signer.id;
            const when = Math.max(1, before.minute + r.int(40) - 5);
            if (r.chance(0.15)) {
                const deletion = sign({ type: 'delete', did, previd }, signer.key, when, reference);
                if (nodes.some(n => JSON.stringify(n.operation) === JSON.stringify(deletion))) continue;
                nodes.push({ operation: deletion,
                    methods: [], registry: before.registry, deleted: true, minute: when, parent, depth: before.depth + 1 });
                continue;
            }
            const doc = {};
            let methods = before.methods, registry = before.registry;
            const kind = r.int(4);
            if (kind === 0 || kind === 3) {
                const fresh = r.pick(usedKeys.slice(0, 4));
                const entries = [{ id: '#key-1', key: fresh }];
                if (r.chance(0.35)) entries.push({ id: '#key-2', key: signer.key });
                const named = entries.map(m => ({ id: r.chance(0.3) ? did + m.id : m.id, controller: did, type: methodType, publicKeyJwk: keys[m.key].publicJwk }));
                doc.didDocument = { id: did, verificationMethod: r.chance(0.05) ? [] : named,
                    ...(r.chance(0.3) ? { service: [{ id: '#profile', type: 'Profile', serviceEndpoint: 'https://example.org/' + u }] } : {}) };
                methods = doc.didDocument.verificationMethod.map((m, i) => ({ id: did + entries[i].id, key: entries[i].key }));
            }
            if (kind === 1 || kind === 3 || (!Object.keys(doc).length && r.chance(0.5))) doc.didDocumentData = { seed, step: u, value: r.int(1000) };
            if (kind === 2 || r.chance(0.2)) {
                registry = registryChoice();
                doc.didDocumentRegistration = { version: 1, type: 'agent', registry };
            }
            if (!Object.keys(doc).length) doc.didDocumentData = { seed, step: u };
            nodes.push({ operation: sign({ type: 'update', did, previd, doc }, signer.key, when, reference),
                methods, registry, deleted: false, minute: when, parent, depth: before.depth + 1 });
        }
        agents.push({ did, nodes });
    }

    // A third owner that never appears in the evidence.
    const absentGenesis = sign({ type: 'create', created: date(1),
        registration: { version: 1, type: 'agent', registry: 'hyperswarm' }, publicJwk: keys[usedKeys[5]].publicJwk }, usedKeys[5], 1, '#key-1');
    const absent = 'did:cid:' + await cid(absentGenesis);

    // Methods an owner had in any version; validity depends on the cutoff selected.
    const ownerMethods = owner => {
        const agent = agents.find(a => a.did === owner);
        return agent ? agent.nodes.flatMap(n => n.methods) : [{ id: owner + '#key-1', key: usedKeys[5] }];
    };
    const assetSigner = (owner, assetDid) => {
        const choices = ownerMethods(owner);
        const method = choices.length && r.chance(0.85) ? r.pick(choices) : { id: owner + '#key-' + (1 + r.int(3)), key: r.int(keys.length) };
        const roll = r.next();
        const reference = roll < 0.05 ? method.id.slice(method.id.indexOf('#'))
            : roll < 0.08 && assetDid ? assetDid + method.id.slice(method.id.indexOf('#')) : method.id;
        return { key: r.chance(0.05) ? r.int(keys.length) : method.key, reference };
    };

    const firstOwner = r.chance(0.9) ? agents[0].did : agents[1].did;
    const assetMinute = 1 + r.int(60);
    const createSigner = assetSigner(firstOwner);
    const create = sign({ type: 'create', created: date(r.chance(0.2) ? 1 + r.int(60) : assetMinute),
        registration: { version: 1, type: 'asset', registry: registryChoice() }, controller: firstOwner,
        ...(r.chance(0.7) ? { data: { seed, phase: 'created' } } : {}) }, createSigner.key, assetMinute, createSigner.reference);
    const did = 'did:cid:' + await cid(create);
    const assetNodes = [{ operation: create, owner: firstOwner, registry: create.registration.registry, deleted: false, minute: assetMinute, depth: 0 }];
    const assetUpdates = 1 + r.int(6);
    for (let u = 0; u < assetUpdates; u++) {
        const live = assetNodes.map((_, i) => i).filter(i => !assetNodes[i].deleted);
        const parent = !live.length || r.chance(0.1) ? r.int(assetNodes.length) : r.chance(0.6) ? live.at(-1) : r.pick(live);
        const before = assetNodes[parent];
        const previd = await cid(before.operation);
        const signer = assetSigner(r.chance(0.9) ? before.owner : r.pick([agents[0].did, agents[1].did]), did);
        const when = Math.max(1, before.minute + r.int(40) - 5);
        if (r.chance(0.15)) {
            const deletion = sign({ type: 'delete', did, previd }, signer.key, when, signer.reference);
            if (assetNodes.some(n => JSON.stringify(n.operation) === JSON.stringify(deletion))) continue;
            assetNodes.push({ operation: deletion,
                owner: before.owner, registry: before.registry, deleted: true, minute: when, parent, depth: before.depth + 1 });
            continue;
        }
        const doc = {};
        let owner = before.owner, registry = before.registry;
        if (r.chance(0.4)) {
            const roll = r.next();
            owner = roll < 0.75 ? (before.owner === agents[0].did ? agents[1].did : agents[0].did) : roll < 0.9 ? absent : roll < 0.95 ? did : before.owner;
            doc.didDocument = { id: did, controller: owner,
                ...(r.chance(0.3) ? { service: [{ id: '#svc', type: 'Test', serviceEndpoint: 'https://example.test/' + u }] } : {}) };
        }
        if (r.chance(0.5) || !Object.keys(doc).length) doc.didDocumentData = { seed, step: u, value: r.int(1000) };
        if (r.chance(0.25)) {
            registry = registryChoice();
            doc.didDocumentRegistration = { version: 1, type: 'asset', registry };
        }
        assetNodes.push({ operation: sign({ type: 'update', did, previd, doc }, signer.key, when, signer.reference),
            owner, registry, deleted: false, minute: when, parent, depth: before.depth + 1 });
    }

    // Receipts. Chain receipts carry complete registration metadata consistent
    // with the ordinal; one chain position has one block time.
    const offsets = Object.fromEntries(CHAINS.map(name => [name, r.int(10)]));
    const blockMinute = (registry, height) => height + offsets[registry];
    const positions = new Map(CHAINS.map(name => [name, []]));
    const events = [], labels = [];
    let hintOrdinal = 0;
    const chainReceipt = (operation, registry, label) => {
        const taken = positions.get(registry);
        let position = taken.length && r.chance(0.08) ? r.pick(taken) : undefined;
        while (!position) {
            const fresh = [1 + r.int(160), r.int(3), r.int(2)];
            if (!taken.some(p => p.join() === fresh.join())) {
                position = fresh;
                taken.push(position);
            }
        }
        const [height, index, opidx] = position;
        labels.push(label);
        events.push({ operation, registry, time: date(blockMinute(registry, height)), ordinal: [height, index, opidx],
            registration: { height, index, txid: `${registry}-tx-${height}-${index}`, batch: `${registry}-batch-${height}-${index}`, opidx } });
    };
    const hint = (operation, registry, label) => {
        labels.push(label);
        events.push({ operation, registry, time: r.chance(0.5) ? operation.proof.created : date(minute()), ordinal: [hintOrdinal++] });
    };
    const receipts = (operation, expected, label) => {
        if (r.chance(0.75)) (unanchored(expected) ? hint : chainReceipt)(operation, expected, label + ':expected');
        if (r.chance(0.15) && !unanchored(expected)) chainReceipt(operation, expected, label + ':repeat');
        if (r.chance(0.25)) chainReceipt(operation, r.pick(CHAINS), label + ':chain');
        if (r.chance(0.35)) hint(operation, 'hyperswarm', label + ':hyperswarm');
        if (r.chance(0.15)) hint(operation, r.pick(['pin', 'local']), label + ':hint');
    };
    for (const [a, agent] of agents.entries()) agent.nodes.forEach((node, i) =>
        receipts(node.operation, i === 0 ? node.registry : agent.nodes[node.parent].registry, `agent-${a}-${i}`));
    assetNodes.forEach((node, i) => receipts(node.operation, (i === 0 ? node : assetNodes[node.parent]).registry, `asset-${i}`));

    const all = events.map((_, i) => i);
    const kept = all.filter(() => r.chance(0.85));
    // The third order delivers the deepest operations first, so every genesis arrives last.
    const depths = new Map([...agents.flatMap(a => a.nodes), ...assetNodes].map(n => [n.operation, n.depth]));
    const ordersOf = evidence => [r.shuffle(evidence), r.shuffle(evidence),
        evidence.slice().sort((x, y) => depths.get(events[y].operation) - depths.get(events[x].operation))];
    const stages = [{ name: 'random-subset', evidence: kept }];
    if (kept.length !== all.length && r.chance(0.5)) stages.push({ name: 'all-evidence', evidence: all });
    for (const stage of stages) stage.orders = ordersOf(stage.evidence);

    const operations = assetNodes.map(n => n.operation);
    const signatures = source => source.map(operation => {
        const { proof, ...payload } = operation;
        const { proofValue, ...config } = proof;
        const hash = legacy ? cipher.hashJSON(payload)
            : cipher.hashMessage(Buffer.from(cipher.hashJSON(config) + cipher.hashJSON(payload), 'hex'));
        return keys.map(key => cipher.verifySig(hash, Buffer.from(proofValue, 'base64url').toString('hex'), key.publicJwk));
    });
    return { seed, legacy, mode: 'random', did, operations, ids: await Promise.all(operations.map(cid)),
        keys: keys.map(key => key.publicJwk), signatureValid: signatures(operations),
        controllers: await Promise.all(agents.map(async a => ({ did: a.did, operations: a.nodes.map(n => n.operation),
            ids: await Promise.all(a.nodes.map(n => cid(n.operation))), signatureValid: signatures(a.nodes.map(n => n.operation)) }))),
        events, labels, stages, transitions: stages.map(s => s.name),
        blocks: [...new Map(events.filter(e => e.registration).map(e => [e.registry + '/' + e.registration.height, { registry: e.registry,
            block: { height: e.registration.height, hash: e.registry + '-block-' + e.registration.height,
                time: Date.parse(e.time) / 1000 } }])).values()] };
}
