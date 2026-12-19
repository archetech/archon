import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { generateFixtures } from './generate-fixtures.mjs';

const memeplex = await import('../../packages/memeplex/dist/esm/index.js');
const vectors = JSON.parse(readFileSync(new URL('../../tests/fixtures/memeplex-v1-attribution-vectors.json', import.meta.url), 'utf8'));

test('every subset of the 26 signed chain cases is checked against the Lean model', () => {
    const { result, ...counts } = generateFixtures(vectors, memeplex);

    assert.deepEqual(counts, { cases: 26, evidence: 104, successors: 157, truncated: 5, pairs: 1225 });
    assert.equal(result, readFileSync(new URL('./Fixtures.lean', import.meta.url), 'utf8'));
});

test('rejects a case with two objects of one DID', () => {
    const input = structuredClone(vectors);
    const [first] = input.chains;
    first.objects.push(structuredClone(first.objects[0]));

    assert.throws(() => generateFixtures(input, memeplex), /one object per DID/);
});

test('rejects a chains that depends on the order of the evidence', () => {
    // Every second call reports each object as continuing nothing it names.
    let calls = 0;
    const chains = objects => {
        const found = memeplex.chains(objects);
        return calls++ % 2 === 0
            ? found
            : new Map([...found].map(([did, publication]) => [did, { state: 'none', did, versions: publication.versions, continuation: 'original' }]));
    };

    assert.throws(() => generateFixtures(vectors, { ...memeplex, chains }), /depends on the order of the evidence/);
});

test('rejects a successor that reads more than the continuations\' creations', () => {
    const successor = (original, continuations) =>
        continuations.some(each => each.versions.length > 1) ? undefined : memeplex.successor(original, continuations);

    assert.throws(() => generateFixtures(vectors, { ...memeplex, successor }), /reads more than creations/);
});
