import { existsSync, globSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import { load } from 'js-yaml';

// The chapter on running in production has no examples to run: it shows settings, profiles and files.
// This checks each one it names against the files that define them, so a
// renamed setting or profile fails here rather than in a reader's node.

const CHAPTER = 'docs/books/building-apps/source/production.md';
const COMPOSE = globSync('docker/compose/*.yml').concat(['docker-compose.yml']);
const ENV_FILES = ['sample.env', 'minimal-sample.env'];

const chapter = readFileSync(CHAPTER, 'utf-8');
const composeText = COMPOSE.map(path => readFileSync(path, 'utf-8')).join('\n');
const envText = ENV_FILES.map(path => readFileSync(path, 'utf-8')).join('\n');

function profiles(): Set<string> {
    const found = new Set<string>();
    for (const path of COMPOSE) {
        const services = (load(readFileSync(path, 'utf-8')) as any)?.services ?? {};
        for (const service of Object.values(services) as { profiles?: string[] }[]) {
            for (const profile of service?.profiles ?? []) {
                found.add(profile);
            }
        }
    }
    return found;
}

// The rows of the Markdown table that follows a heading.
function tableAfter(heading: string): string[][] {
    const start = chapter.indexOf(heading);
    expect(start).toBeGreaterThanOrEqual(0);
    const rows: string[][] = [];
    let inTable = false;
    for (const line of chapter.slice(start).split('\n').slice(1)) {
        if (line.startsWith('|')) {
            inTable = true;
            const cells = line.split('|').slice(1, -1).map(cell => cell.trim());
            if (!cells.every(cell => /^-+$/.test(cell))) {
                rows.push(cells);
            }
        }
        else if (inTable) {
            break;
        }
    }
    return rows.slice(1);
}

describe('the production chapter', () => {
    it('names only settings that sample.env or a Compose file defines', () => {
        const names = [...new Set(chapter.match(/\b(?:ARCHON|GRAFANA)_[A-Z0-9_]+\b/g) ?? [])];
        expect(names.length).toBeGreaterThan(20);
        const defined = new Set([...`${envText}\n${composeText}`.matchAll(/\b(?:ARCHON|GRAFANA)_[A-Z0-9_]+\b/g)].map(match => match[0]));
        const unknown = names.filter(name => !defined.has(name));
        expect(unknown).toStrictEqual([]);
    });

    it('sets only those settings in its .env blocks', () => {
        const blocks = [...chapter.matchAll(/```env\n([\s\S]*?)```/g)].map(match => match[1]);
        expect(blocks.length).toBeGreaterThan(0);
        for (const block of blocks) {
            for (const line of block.split('\n').filter(Boolean)) {
                const name = line.split('=')[0];
                expect(new RegExp(`\\b${name}\\b`).test(`${envText}\n${composeText}`)).toBe(true);
            }
        }
    });

    it('lists only profiles that a Compose file defines', () => {
        const defined = profiles();
        const listed = tableAfter('## Choosing services').flatMap(([cell]) => [...cell.matchAll(/`([a-z0-9-]+)`/g)].map(m => m[1]));
        expect(listed.length).toBeGreaterThan(8);
        expect(listed.filter(profile => !defined.has(profile))).toStrictEqual([]);

        const enabled = chapter.match(/^COMPOSE_PROFILES=(.*)$/m)?.[1].split(',') ?? [];
        expect(enabled.length).toBeGreaterThan(0);
        expect(enabled.filter(profile => !defined.has(profile))).toStrictEqual([]);
    });

    it('gives the defaults that Compose gives', () => {
        const rows = tableAfter('### Rate limits');
        expect(rows.length).toBeGreaterThan(3);
        for (const [, limit, setting] of rows) {
            const name = setting.replace(/`/g, '');
            expect(composeText).toContain(`\${${name}:-${limit.replace(/,/g, '')}}`);
        }
    });

    it('links and names only files that exist', () => {
        const links = [...chapter.matchAll(/\]\((\.\.\/[^)#]+)/g)].map(match => join(dirname(CHAPTER), match[1]));
        const paths = [...chapter.matchAll(/`((?:docs|docker|tests)\/[^`]+|[a-z-]+\.env|\.\/[a-z-]+)`/g)]
            .map(match => match[1].replace(/^\.\//, ''));
        expect(links.length + paths.length).toBeGreaterThan(5);
        expect([...links, ...paths].filter(path => !existsSync(path))).toStrictEqual([]);
    });
});
