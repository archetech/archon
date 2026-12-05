import { readFileSync, writeFileSync } from 'node:fs';
import { attribute, chains, continuesOf, successor } from '@didcid/memeplex';
import type { Attributed, Publication } from '@didcid/memeplex';
import { build } from './attribution-vectors.ts';
import type { AttributionCase, ChainCase, ChainExpected } from './attribution-vectors.ts';

// Attribution and publication state: docs/plans/memeplex-1436.md, "One rule for
// publication".
//
// MEMEPLEX_WRITE_VECTORS=1 writes the fixture file from the builder.

const FIXTURE = new URL('../fixtures/memeplex-v1-attribution-vectors.json', import.meta.url).pathname;
let vectors: Awaited<ReturnType<typeof build>>;

// The grant versions a case hands over: those of the grant it is made under,
// when it has one, and those of the other grants its versions name.
const grantsOf = (each: AttributionCase) => [...(each.grant.length > 0 ? [each.grant] : []), ...(each.grants ?? [])];

beforeAll(async () => {
    const built = await build();
    if (process.env.MEMEPLEX_WRITE_VECTORS) {
        writeFileSync(FIXTURE, `${JSON.stringify(built, null, 1)}\n`);
    }
    vectors = JSON.parse(readFileSync(FIXTURE, 'utf8'));
    expect(vectors).toStrictEqual(JSON.parse(JSON.stringify(built)));
}, 240_000);

it('derives each publication from the versions of the object and of its grant', () => {
    const wrong = vectors.cases.map(each => {
        const publication = attribute(each.object, grantsOf(each));
        const got = {
            state: publication.state,
            ...(publication.current === undefined ? {} : { current: publication.current }),
            versions: publication.versions.map(({ opid, type, ...outcome }) => {
                void opid; void type;
                if (outcome.outcome !== 'attributed') return outcome;
                return { outcome: outcome.outcome };
            }),
            ...(publication.memeplex ? { memeplex: publication.memeplex } : {}),
        };
        return { name: each.name, expect: each.expect, got };
    }).filter(each => JSON.stringify(each.got) !== JSON.stringify({
        state: each.expect.state,
        ...(each.expect.current === undefined ? {} : { current: each.expect.current }),
        versions: each.expect.versions,
        ...(each.expect.memeplex ? { memeplex: each.expect.memeplex } : {}),
    }));

    expect(wrong).toStrictEqual([]);
});

it('gives each version its operation and each attributed one its position', () => {
    for (const each of vectors.cases) {
        const { versions } = attribute(each.object, grantsOf(each));

        expect(versions.map(version => version.opid)).toStrictEqual(each.object.map(version => version.didDocumentMetadata!.versionId));
        for (const [index, version] of versions.entries()) {
            if (version.outcome === 'attributed') {
                const { height, timeISO, txidx, opidx } = each.object[index].didDocumentMetadata!.timestamp!.upperBound!;

                expect(version.position).toStrictEqual({ block: height, time: timeISO, txidx, opidx });
            }
        }
    }
});

it('shows every state and every reason a version is not attributed', () => {
    const states = new Set(vectors.cases.map(each => each.expect.state));
    const reasons = new Set(vectors.cases.flatMap(each => each.expect.versions.flatMap(version => version.reason ?? [])));
    const authorities = new Set(vectors.cases.flatMap(each => each.expect.versions.flatMap(version => version.authority ?? [])));

    expect([...states].sort()).toStrictEqual(['none', 'pending', 'published', 'unsupported', 'withdrawn']);
    expect([...reasons].sort()).toStrictEqual([
        'author', 'authority', 'expires-by-registration', 'follows-unattributed', 'grant-mismatch', 'grant-void',
        'identity', 'invalid', 'not-an-object', 'publisher', 'registry',
    ]);
    expect([...authorities].sort()).toStrictEqual(['after-end', 'before-grant', 'expired', 'scope', 'unordered']);
});

it('attributes nothing without evidence', () => {
    expect(attribute([], [])).toStrictEqual({ state: 'none', versions: [] });
});

// Continuing a publication: docs/plans/memeplex-1436.md, "Continuing a
// publication".
describe('chains', () => {
    const attributed = (each: ChainCase): Attributed[] =>
        each.objects.map(({ versions, grants }) => ({ versions, publication: attribute(versions, grants) }));
    const didOf = (each: ChainCase, index: number) => each.objects[index].versions[0].didDocument!.id!;

    // What a case expects, read from what `chains` gives each object.
    function read(each: ChainCase, found: Map<string, Publication>): ChainExpected[] {
        const indexOf = (did: string | undefined) => each.objects.findIndex((_, index) => didOf(each, index) === did);

        return each.objects.map((_, index) => {
            const got = found.get(didOf(each, index))!;

            if (got.current === undefined) {
                return { state: got.state, ...(got.continuation ? { continuation: got.continuation } : {}) };
            }

            const chain = got.chain ?? [got.did!];

            expect(got.did).toBe(chain[0]);
            expect(got.head ?? got.did).toBe(chain.at(-1));
            return {
                state: got.state,
                chain: chain.map(indexOf),
                versions: got.versions.map(version => [indexOf(version.did ?? got.did),
                    version.outcome === 'unattributed' ? version.reason : version.outcome] as [number, string]),
                current: got.current,
                memeplex: got.memeplex!,
            };
        });
    }

    it('gives each object the publication it belongs to, whatever order the objects are given in', () => {
        const wrong = vectors.chains.flatMap(each => {
            const objects = attributed(each);

            return [objects, [...objects].reverse()].map(order => ({ name: each.name, expect: each.expect, got: read(each, chains(order)) }))
                .filter(({ expect, got }) => JSON.stringify(got) !== JSON.stringify(expect));
        });

        expect(wrong).toStrictEqual([]);
    });

    it('shows every reason an object is not part of the publication of the one it continues', () => {
        const reasons = new Set(vectors.chains.flatMap(each => each.expect.flatMap(expected => ('continuation' in expected && expected.continuation) || [])));

        expect([...reasons].sort()).toStrictEqual(['identity', 'not-successor', 'original', 'position', 'registry', 'version']);
    });

    it('names the successor of an object among its continuations, and gives one object as `attribute` does', () => {
        for (const each of vectors.chains) {
            const objects = attributed(each);
            const found = chains(objects);

            for (const [index, object] of objects.entries()) {
                const publication = found.get(didOf(each, index))!;
                const chain = publication.chain ?? [];
                const next = chain[chain.indexOf(didOf(each, index)) + 1];
                const naming = objects.filter(other => continuesOf(other.versions)?.did === didOf(each, index));

                if (chain.includes(didOf(each, index))) {
                    expect(successor(object, naming)).toBe(next);
                }
                if (chain.length === 0 && publication.continuation === undefined) {
                    expect(publication).toBe(object.publication);
                }
            }
        }
    });
});
