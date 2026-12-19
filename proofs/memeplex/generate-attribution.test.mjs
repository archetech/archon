import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { generateAttribution, loadCrypto, loadMemeplex } from './generate-attribution.mjs';

const read = name => JSON.parse(readFileSync(new URL(`../../tests/fixtures/${name}`, import.meta.url), 'utf8'));
const vectors = read('memeplex-v1-attribution-vectors.json');
const grantVectors = read('memeplex-v1-grant-vectors.json');
const memeplex = await loadMemeplex();
const evidence = await loadCrypto();
const agents = await Promise.all(vectors.signers.map(async operation => `did:cid:${await evidence.cid(operation)}`));

// Replaces the operation that made the second and last version of the first
// case with two versions by `change(operation)`, filed under its new CID.
const replaceSecond = async (input, change) => {
    const each = input.cases.find(item => item.object.length === 2);
    const operation = change(structuredClone(input.operations[each.object[1].didDocumentMetadata.versionId]));
    const versionId = await evidence.cid(operation);
    each.object[1].didDocumentMetadata.versionId = versionId;
    input.operations[versionId] = operation;
};

test('every signed attribution and grant vector is checked against the Lean model', async () => {
    const { result, reasons, ...counts } = await generateAttribution(vectors, grantVectors, memeplex, evidence);

    assert.deepEqual(counts, {
        objects: 158, runs: 371, versions: 579, attributed: 286, chained: 111, grants: 24, probes: 60, operations: 397,
    });
    assert.deepEqual(reasons, ['author', 'authority', 'expires-by-registration', 'follows-unattributed', 'grant-mismatch',
        'grant-void', 'identity', 'invalid', 'not-an-object', 'pending', 'publisher', 'registry', 'unsupported']);
    assert.equal(result, readFileSync(new URL('./AttributionFixtures.lean', import.meta.url), 'utf8'));
});

test('rejects an operation whose signature does not verify', async () => {
    const input = structuredClone(vectors);
    await replaceSecond(input, operation => {
        const value = operation.proof.proofValue;
        operation.proof.proofValue = (value[0] === 'A' ? 'B' : 'A') + value.slice(1);
        return operation;
    });

    await assert.rejects(() => generateAttribution(input, grantVectors, memeplex, evidence), /does not verify/);
});

test('rejects a version whose operation is missing', async () => {
    const input = structuredClone(vectors);
    const each = input.cases.find(item => item.object.length > 1);
    delete input.operations[each.object[1].didDocumentMetadata.versionId];

    await assert.rejects(() => generateAttribution(input, grantVectors, memeplex, evidence), /no signed operation/);
});

test('takes the signer from a verified signature, not from the method an operation names', async () => {
    const input = structuredClone(vectors);
    await replaceSecond(input, operation => {
        const [signer] = operation.proof.verificationMethod.split('#');
        const other = agents.find(did => did !== signer);
        operation.proof.verificationMethod = `${other}#key-1`;
        return operation;
    });

    await assert.rejects(() => generateAttribution(input, grantVectors, memeplex, evidence), /does not verify/);
});

test('rejects a version that names a method its signer does not have', async () => {
    const input = structuredClone(vectors);
    await replaceSecond(input, operation => {
        operation.proof.verificationMethod = operation.proof.verificationMethod.replace('#key-1', '#key-2');
        return operation;
    });

    await assert.rejects(() => generateAttribution(input, grantVectors, memeplex, evidence), /names a method its signer does not have/);
});

test('rejects a signer that is not an agent\'s creation', async () => {
    for (const change of [
        operation => ({ ...operation, registration: { ...operation.registration, type: 'asset' } }),
        operation => ({ ...operation, type: 'update' }),
        operation => ({ ...operation, controller: 'did:cid:other' }),
        operation => ({ ...operation, proof: { ...operation.proof, verificationMethod: '#key-2' } }),
    ]) {
        const input = structuredClone(vectors);
        input.signers[0] = change(input.signers[0]);

        await assert.rejects(() => generateAttribution(input, grantVectors, memeplex, evidence), /is an agent's creation/);
    }
});

test('rejects an update that does not follow the version before it', async () => {
    const input = structuredClone(vectors);
    const other = input.cases.find(item => item.object.length === 1).object[0].didDocumentMetadata.versionId;
    await replaceSecond(input, operation => ({ ...operation, previd: other }));

    await assert.rejects(() => generateAttribution(input, grantVectors, memeplex, evidence), /follows the version before it/);
});
