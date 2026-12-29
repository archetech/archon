import { readFileSync, globSync } from 'fs';

// Compose warns "The X variable is not set" for every ${X} without a fallback
// that the environment leaves unset, whether or not the service using it runs.
// A setting sample.env only mentions in a comment is unset on a node configured
// from it, so its reference needs a fallback; `${X:-}` passes an empty value,
// which the service reads as its own default.

const COMPOSE = globSync('docker/compose/*.yml')
    .concat(globSync('docker-compose*.yml'))
    .filter(path => !path.endsWith('gatekeeper-parity.yml'));

describe('compose variables without a fallback', () => {
    const sample = readFileSync('sample.env', 'utf-8');
    const assigned = new Set([...sample.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map(m => m[1]));

    const bare = new Map<string, Set<string>>();
    for (const path of COMPOSE) {
        for (const [, name] of readFileSync(path, 'utf-8').matchAll(/\$\{(ARCHON_[A-Z0-9_]+)\}/g)) {
            bare.set(name, (bare.get(name) ?? new Set()).add(path));
        }
    }

    it('finds the references it is meant to check', () => {
        expect(bare.has('ARCHON_ADMIN_API_KEY')).toBe(true);
    });

    it('are all assigned in sample.env', () => {
        const unassigned = [...bare.entries()]
            .filter(([name]) => !assigned.has(name))
            .map(([name, paths]) => `${name} (${[...paths].join(', ')})`);

        expect(unassigned).toEqual([]);
    });
});

// A Memepool host is configured from the sample.env beside its Compose file.
// A setting it must have is written `${X:?message}`, so that Compose refuses
// to start without it and says what to set.
describe('the Memepool host\'s compose variables', () => {
    const compose = readFileSync('docker/memepool-host/docker-compose.yml', 'utf-8');
    const sample = readFileSync('docker/memepool-host/sample.env', 'utf-8');
    const assigned = new Set([...sample.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map(m => m[1]));
    const referenced = new Set([...compose.matchAll(/\$\{(ARCHON_[A-Z0-9_]+)/g)].map(m => m[1]));

    it('have a fallback or a message, unless sample.env assigns them', () => {
        const bare = [...compose.matchAll(/\$\{(ARCHON_[A-Z0-9_]+)\}/g)].map(m => m[1]).filter(name => !assigned.has(name));

        expect(bare).toStrictEqual([]);
    });

    it('are each listed in sample.env', () => {
        expect(referenced.has('ARCHON_REMOTE_DRAWBRIDGE_URL')).toBe(true);
        expect([...referenced].filter(name => !assigned.has(name))).toStrictEqual([]);
    });
});
