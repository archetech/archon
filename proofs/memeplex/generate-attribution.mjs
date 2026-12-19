import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Builds AttributionFixtures.lean from the signed vectors:
//
// * tests/fixtures/memeplex-v1-attribution-vectors.json: the versions of
//   objects and of the grants they name, as a Gatekeeper resolves them after
//   importing their signed histories, with every signed operation under its
//   canonical CID and the creation of every agent that signs;
// * tests/fixtures/memeplex-v1-grant-vectors.json: the versions of grants and
//   probes of the authority each confers at chain positions.
//
// The real TypeScript `attribute`, `readGrant` and `authorityAt` run over each,
// and the Lean model must give the same outcome and reason for every version,
// the same grant, and the same authority at every probe. Each object case is
// also run with every proper prefix of its object's versions and without any
// grant versions.
//
// Each version's `signer` is not taken from the fixture's claims: the generator
// finds the signed operation whose canonical CID is the version's `versionId`,
// checks that it is linked to the version before it by `previd`, verifies its
// signature with the key of the agent its verification method names, and takes
// that agent as the signer. The Lean fixtures then check, by `decide`, the
// Gatekeeper's rule that each operation is signed by the controller of the
// version before it.

const ATTRIBUTION = new URL('../../tests/fixtures/memeplex-v1-attribution-vectors.json', import.meta.url);
const GRANTS = new URL('../../tests/fixtures/memeplex-v1-grant-vectors.json', import.meta.url);
const DESTINATION = new URL('./AttributionFixtures.lean', import.meta.url);

const option = (value, write = String) => value === undefined ? 'none' : `(some ${write(value)})`;
const bool = value => value ? 'true' : 'false';
const list = (items, write = String) => `[${items.map(write).join(', ')}]`;
const camel = text => text.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
// A Lean constructor named after a TypeScript string, as `.notAGrant` for 'not-a-grant'.
const named = text => '.' + camel(text);

function interner(same = (a, b) => a === b, initial = []) {
    const values = [...initial];
    return {
        values,
        of(value) {
            const index = values.findIndex(each => same(each, value));
            if (index >= 0) return index;
            values.push(value);
            return values.length - 1;
        },
    };
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isIndex = value => Number.isSafeInteger(value) && value >= 0;
const parsed = text => {
    const time = Date.parse(text);
    return Number.isNaN(time) ? undefined : time;
};
const int = value => value < 0 ? `(${value})` : `${value}`;
// An expiry: absent, or `Date.parse` of it, which may be `NaN`.
const expiry = expiresAt => expiresAt === undefined ? 'none' : `(some ${option(parsed(expiresAt), int)})`;

// The signed operation behind each version, checked: its canonical CID is the
// version's `versionId`, it is linked to the version before it, and its
// signature verifies with the key of the agent it names.
async function signersOf(versions, evidence) {
    const { operations, keys, cid, verified } = evidence;
    const did = versions[0]?.didDocument?.id;
    return Promise.all(versions.map(async (version, index) => {
        const versionId = version.didDocumentMetadata?.versionId;
        const operation = operations[versionId];
        assert(operation, `no signed operation for ${versionId}`);
        assert.equal(await cid(operation), versionId, 'an operation is stored under its canonical CID');
        if (index === 0) {
            assert.equal(operation.type, 'create');
            assert.equal(`did:cid:${versionId}`, did, 'the creation names the DID');
            assert.equal(operation.controller, version.didDocument?.controller, 'the creation states its controller');
        }
        else {
            assert.equal(operation.did, did, 'an update names its DID');
            assert.equal(operation.previd, versions[index - 1].didDocumentMetadata?.versionId, 'an update follows the version before it');
            assert.equal(operation.type, version.didDocumentMetadata?.deactivated ? 'delete' : 'update');
        }
        const method = operation.proof?.verificationMethod;
        assert.equal(typeof method, 'string');
        const signer = method.split('#')[0];
        assert(keys.has(signer), `${signer} is not a known agent`);
        // A signing agent's document holds the one key of its creation, `#key-1`.
        assert.equal(method, `${signer}#key-1`, `${versionId} names a method its signer does not have`);
        assert(verified(operation, keys.get(signer)), `the signature of ${versionId} does not verify`);
        return signer;
    }));
}

export async function generateAttribution(vectors, grantVectors, memeplex, crypto) {
    const evidence = { ...crypto, operations: vectors.operations, keys: await agentKeys(vectors.signers, crypto) };
    const { attribute, readGrant, authorityAt, actionFor, validateObject, validateGrant, PERMITTED_REGISTRIES, equal } = memeplex;
    const ids = interner();
    const registries = interner(undefined, [...PERMITTED_REGISTRIES]);
    assert.equal(PERMITTED_REGISTRIES.length, 4, 'the model permits the first four registries');
    const actions = interner();
    const values = interner(equal);
    const details = interner();

    const id = value => {
        assert(value === undefined || typeof value === 'string', 'identifiers are strings');
        return value === undefined ? undefined : ids.of(value);
    };
    const registry = value => {
        assert(value === undefined || typeof value === 'string', 'registries are strings');
        return value === undefined ? undefined : registries.of(value);
    };
    const position = at => `⟨${int(at.block)}, ${option(at.txidx)}, ${option(at.opidx)}⟩`;
    const stamp = at => `⟨${position(at)}, ${option(parsed(at.time), int)}⟩`;

    const anchor = version => {
        const timestamp = version.didDocumentMetadata?.timestamp;
        const { height, timeISO, txidx, opidx } = timestamp?.upperBound ?? {};
        const chain = typeof timestamp?.chain === 'string' ? registries.of(timestamp.chain) : undefined;
        const at = Number.isSafeInteger(height) && typeof timeISO === 'string'
            ? { block: height, time: timeISO, ...(isIndex(txidx) ? { txidx } : {}), ...(isIndex(opidx) ? { opidx } : {}) }
            : undefined;
        return `⟨${option(chain)}, ${option(at, stamp)}⟩`;
    };
    const registration = version => version.didDocumentRegistration ?? {};
    const controllerOf = version => {
        const controller = version.didDocument?.controller;
        assert(controller === undefined || typeof controller === 'string', 'controllers are strings');
        return id(controller);
    };

    const objectVersion = (version, signer) => {
        const memeplex = isObject(version.didDocumentData) ? version.didDocumentData.memeplex : undefined;
        let mx = 'none';
        if (memeplex !== undefined) {
            const object = isObject(memeplex) ? memeplex : {};
            const { author, grant, kind, target, continues, continuesVersion } = object;
            const { grant: _grant, ...rest } = object;
            void _grant;
            const action = typeof kind === 'string' ? actionFor(kind) : undefined;
            mx = `(some ⟨${option(typeof author === 'string' ? ids.of(author) : undefined)}, `
                + `${option(typeof grant === 'string' ? ids.of(grant) : undefined)}, `
                + `${option(action === undefined ? undefined : actions.of(action))}, `
                + `${values.of(isObject(memeplex) ? { kind, target, continues, continuesVersion } : ['not an object'])}, `
                + `${values.of(isObject(memeplex) ? rest : ['not an object'])}⟩)`;
        }
        const validity = validateObject(memeplex);
        if (validity === 'valid') {
            assert(typeof memeplex.author === 'string', 'a valid object has an author');
            assert(memeplex.grant === undefined || typeof memeplex.grant === 'string', 'a valid object names a grant by DID');
        }
        const written = validity === 'valid' ? '.valid' : validity === 'unsupported' ? '.unsupported' : `(.invalid ${details.of(validity)})`;
        const { type, registry: on, validUntil } = registration(version);
        return `⟨${option(id(version.didDocument?.id))}, ${option(controllerOf(version))}, ${bool(type === 'asset')}, `
            + `${option(registry(on))}, ${bool(validUntil !== undefined)}, ${bool(version.didDocumentMetadata?.deactivated)}, `
            + `${mx}, ${written}, ${anchor(version)}, ${option(id(signer))}⟩`;
    };

    const grantData = data => {
        if (!isObject(data)) return '.notObject';
        const grant = data.memeplexGrant;
        if (grant === undefined) return '.absent';
        const validity = validateGrant(grant);
        if (validity === 'unsupported') return '.unsupported';
        if (validity !== 'valid') return '.invalid';
        return `(.valid ${ids.of(grant.client)} ${option(grant.actions, scope => list(scope, action => actions.of(action)))} ${expiry(grant.expiresAt)})`;
    };

    const scopeless = ({ actions: _a, expiresAt: _e, ...rest }) => { void _a; void _e; return rest; };
    const others = ({ memeplexGrant: _g, ...rest }) => { void _g; return rest; };
    const sameButScope = (before, version) => {
        const [was, is] = [before.didDocumentData, version.didDocumentData];
        if (!isObject(was) || !isObject(is)) return false;
        return equal(version.didDocument, before.didDocument)
            && equal(version.didDocumentRegistration, before.didDocumentRegistration)
            && equal(others(is), others(was))
            && isObject(is.memeplexGrant) && isObject(was.memeplexGrant)
            && equal(scopeless(is.memeplexGrant), scopeless(was.memeplexGrant));
    };

    const grantVersion = (version, index, history, signer) => {
        const { type, registry: on, validUntil } = registration(version);
        return `⟨${option(id(version.didDocument?.id))}, ${option(controllerOf(version))}, ${bool(type === 'asset')}, `
            + `${option(registry(on))}, ${bool(validUntil !== undefined)}, ${grantData(version.didDocumentData)}, `
            + `${bool(version.didDocumentMetadata?.deactivated)}, ${bool(index > 0 && sameButScope(history[index - 1], version))}, `
            + `${anchor(version)}, ${option(id(signer))}⟩`;
    };

    const outcome = version => {
        if (version.outcome === 'attributed') return `.attributed ${stamp(version.position)}`;
        if (version.outcome === 'pending' || version.outcome === 'unsupported') return `.stopped .${version.outcome}`;
        assert.equal(version.outcome, 'unattributed');
        return `.stopped (.unattributed .${camel(version.reason)} `
            + `${option(version.validity, detail => details.of(detail))} `
            + `${option(version.grant, named)} `
            + `${option(version.authority, named)})`;
    };

    const scope = each => `⟨${stamp(each.position)}, ${option(each.actions, scope => list(scope, action => actions.of(action)))}, `
        + `${expiry(each.expiresAt)}⟩`;
    const grantResult = grant => {
        if (grant.status === 'void') return `.void .${camel(grant.reason)}`;
        if (grant.status === 'unsupported') return '.unsupported';
        const head = `${ids.of(grant.user)} ${ids.of(grant.client)} ${registries.of(grant.registry)}`;
        if (grant.status === 'pending') return `.pending ${head}`;
        return `.valid ${head} ${list(grant.versions, scope)} ${list(grant.ends ?? [], stamp)}`;
    };

    const body = [];
    const histories = new Map();
    // A history of the object or of a grant, written once and named.
    const historyName = async (versions, kind) => {
        const key = JSON.stringify(versions);
        if (histories.has(key)) return histories.get(key);
        const signers = await signersOf(versions, evidence);
        const name = `${kind}${histories.size}`;
        histories.set(key, name);
        const written = kind === 'o'
            ? versions.map((version, index) => objectVersion(version, signers[index]))
            : versions.map((version, index, all) => grantVersion(version, index, all, signers[index]));
        body.push(`def ${name} : List ${kind === 'o' ? 'ObjVer' : 'GrantVer'} := [\n  ${written.join(',\n  ')}]`);
        return name;
    };

    const runs = [];
    const counts = { objects: 0, runs: 0, versions: 0, attributed: 0, chained: 0, grants: 0, probes: 0, operations: 0 };
    const reasons = new Set();
    const addRun = async (label, object, grants) => {
        const publication = attribute(object, grants);
        const objectName = await historyName(object, 'o');
        const grantNames = [];
        for (const grant of grants) grantNames.push(await historyName(grant, 'g'));
        const expected = publication.versions.map(outcome);
        for (const version of publication.versions) {
            counts.versions++;
            if (version.outcome === 'attributed') counts.attributed++;
            else reasons.add(version.reason ?? version.outcome);
        }
        const name = `run${runs.length}`;
        runs.push(name);
        body.push(`/-- ${label} -/`,
            `def ${name} : AttributionRun := ⟨${objectName}, ${list(grantNames)},\n  ${list(expected)}⟩`,
            `theorem ${name}_matches : ${name}.check = true := by decide`, '');
    };

    const objects = [
        ...vectors.cases.map(each => ({
            label: each.name,
            object: each.object,
            grants: [...(each.grant.length > 0 ? [each.grant] : []), ...(each.grants ?? [])],
        })),
        ...vectors.chains.flatMap(each => each.objects.map((object, index) => ({
            label: `${each.name}, object ${index}`,
            object: object.versions,
            grants: object.grants,
        }))),
    ];

    // A chain's publication shows versions of its objects. It must attribute only
    // versions that `attribute` attributes, at the same position, over the
    // object's own history, so that the theorems about each object cover it.
    for (const each of vectors.chains) {
        const held = each.objects.map(({ versions, grants }) => ({ versions, grants, publication: attribute(versions, grants) }));
        for (const publication of memeplex.chains(held).values()) {
            for (const version of publication.versions) {
                if (version.outcome !== 'attributed') continue;
                const own = held.find(object => object.publication.did === (version.did ?? publication.did));
                assert(own, `${each.name}: a chain shows a version of an object it was not given`);
                const mine = own.publication.versions.find(other => other.opid === version.opid);
                assert(mine?.outcome === 'attributed' && equal(mine.position, version.position),
                    `${each.name}: a chain attributes a version its object's own history does not`);
                counts.chained++;
            }
        }
    }

    for (const { label, object, grants } of objects) {
        counts.objects++;
        await addRun(label, object, grants);
        for (let length = 1; length < object.length; length++) {
            const prefix = object.slice(0, length);
            const named = memeplex.namedGrants(prefix);
            await addRun(`${label}, first ${length} versions`, prefix, grants.filter(grant => named.includes(grant[0]?.didDocument?.id)));
        }
        if (grants.length > 0) await addRun(`${label}, without grant versions`, object, []);
    }
    counts.runs = runs.length;

    // Grants and probes: the grant vectors carry no signed operations, so these
    // fixtures compare `readGrant` and `authorityAt` only.
    const grantChecks = [];
    for (const each of grantVectors.cases) {
        const name = `grantCase${grantChecks.length}`;
        const versions = each.history.map((version, index, all) => grantVersion(version, index, all, undefined));
        const grant = readGrant(each.history);
        const probes = grant.status === 'valid' ? each.probes.map(probe => {
            const at = { block: probe.block, time: probe.time, ...probe.receipt };
            const got = authorityAt(grant, at, probe.kind);
            assert.equal(got, probe.expect, `${each.name}: the verifier disagrees with its own vector`);
            const action = probe.kind === undefined ? undefined : actionFor(probe.kind);
            counts.probes++;
            return `(${stamp(at)}, ${option(action === undefined ? undefined : actions.of(action))}, .${camel(got)})`;
        }) : [];
        counts.grants++;
        grantChecks.push(name);
        body.push(`/-- ${each.name} -/`,
            `def ${name} : GrantCheck := ⟨[\n  ${versions.join(',\n  ')}],\n  ${grantResult(grant)},\n  ${list(probes)}⟩`,
            `theorem ${name}_matches : ${name}.check = true := by decide`, '');
    }

    counts.operations = Object.keys(vectors.operations).length;
    const lines = [
        '-- Generated by generate-attribution.mjs from the signed Memeplex vectors; do not edit.',
        'import AttributionBridge',
        '',
        'set_option warningAsError true',
        'set_option maxRecDepth 100000',
        '',
        'namespace Memeplex.AttributionFixtures',
        '',
        '/-! Interned values, for reading the fixtures:',
        '',
        ...ids.values.map((value, index) => `* id ${index}: ${value}`),
        ...registries.values.map((value, index) => `* registry ${index}: ${value}`),
        ...actions.values.map((value, index) => `* action ${index}: ${value}`),
        ...details.values.map((value, index) => `* validity ${index}: ${value}`),
        '-/',
        '',
        ...body,
        `def runs : List AttributionRun := ${list(runs)}`,
        '',
        '/-- Every run meets the assumptions of `attribution_sound`, with the signers read from',
        'the signed operations. -/',
        'theorem runs_assumptions : runs.all AttributionRun.assumptions = true := by decide',
        '',
        'theorem runs_check : runs.all AttributionRun.check = true := by decide',
        '',
        '/-- Every version the TypeScript `attribute` attributed in the fixtures traces to its author',
        'as `attribution_sound` states. -/',
        'theorem runs_sound {r : AttributionRun} (hr : r ∈ runs) {i : Nat} {p : Stamp}',
        '    (h : r.expected[i]? = some (.attributed p)) : r.Traced i p :=',
        '  AttributionRun.sound (List.all_eq_true.mp runs_check r hr) (List.all_eq_true.mp runs_assumptions r hr) h',
        '',
        'end Memeplex.AttributionFixtures',
        '',
    ];
    return { result: lines.join('\n'), ...counts, reasons: [...reasons].sort() };
}

// Canonical CIDs and signature verification, as the Gatekeeper computes them.
export async function loadCrypto() {
    const { default: CipherNode } = await import('../../packages/cipher/dist/esm/cipher-node.js');
    const { generateCID } = await import('../../packages/ipfs/dist/esm/utils.js');
    const cipher = new CipherNode();
    const cid = operation => generateCID(operation, { canonical: true });
    const verified = (operation, publicJwk) => {
        const { proof, ...unsigned } = operation;
        const { proofValue, ...config } = proof;
        const payload = Buffer.from(cipher.hashJSON(config) + cipher.hashJSON(unsigned), 'hex');
        const signature = Buffer.from(proofValue, 'base64url').toString('hex');
        return cipher.verifySig(cipher.hashMessage(payload), signature, publicJwk);
    };
    return { cid, verified };
}

// The key of each agent that signs, by its DID, which is the canonical CID of
// its creation. Only an agent's creation names a key of its own: it is a
// create with registration type agent, no controller, an EC secp256k1 key,
// and a proof made with that key as `#key-1`.
function agentCreation(operation) {
    const { publicJwk: key, proof } = operation;
    return operation.type === 'create'
        && operation.registration?.type === 'agent'
        && operation.controller === undefined
        && key?.kty === 'EC' && key.crv === 'secp256k1'
        && typeof key.x === 'string' && typeof key.y === 'string'
        && proof?.verificationMethod === '#key-1';
}

async function agentKeys(signers, { cid, verified }) {
    const keys = new Map();
    for (const operation of signers) {
        assert(agentCreation(operation), 'a signer is an agent\'s creation');
        assert(verified(operation, operation.publicJwk), 'an agent\'s creation is signed with its own key');
        keys.set(`did:cid:${await cid(operation)}`, operation.publicJwk);
    }
    return keys;
}

export async function loadMemeplex() {
    const memeplex = await import('../../packages/memeplex/dist/esm/index.js');
    const { equal } = await import('../../packages/memeplex/dist/esm/runtime.js');
    return { ...memeplex, equal };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const vectors = JSON.parse(readFileSync(ATTRIBUTION, 'utf8'));
    const grantVectors = JSON.parse(readFileSync(GRANTS, 'utf8'));
    const { result, ...counts } = await generateAttribution(vectors, grantVectors, await loadMemeplex(), await loadCrypto());
    if (process.argv.includes('--check')) {
        assert.equal(readFileSync(DESTINATION, 'utf8'), result, 'AttributionFixtures.lean is stale: run node proofs/memeplex/generate-attribution.mjs');
    }
    else {
        writeFileSync(DESTINATION, result);
    }
    console.log(JSON.stringify(counts));
}
