import { jest } from '@jest/globals';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { allows, missingNative, npmCi } from '../../scripts/npm-ci.mjs';

let dir: string;

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'npm-ci-'));
});

afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
});

const lockfile = (packages: Record<string, unknown>) =>
    writeFileSync(join(dir, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': {}, ...packages } }));

const installed = (path: string, version: string) => {
    mkdirSync(join(dir, path), { recursive: true });
    writeFileSync(join(dir, path, 'package.json'), JSON.stringify({ version }));
};

const LINUX = { platform: 'linux', arch: 'x64', libc: 'glibc' } as const;

describe('allows', () => {
    it('reads a lockfile list as npm does', () => {
        expect(allows(undefined, 'linux')).toBe(true);
        expect(allows([], 'linux')).toBe(true);
        expect(allows(['any'], 'linux')).toBe(true);
        expect(allows(['linux'], 'linux')).toBe(true);
        expect(allows(['darwin'], 'linux')).toBe(false);
        expect(allows(['darwin', 'linux'], 'linux')).toBe(true);
        expect(allows(['!win32'], 'linux')).toBe(true);
        expect(allows(['!linux'], 'linux')).toBe(false);
        expect(allows(['linux', '!linux'], 'linux')).toBe(false);
    });
});

describe('missingNative', () => {
    it('names an optional package built for this platform that is not installed', () => {
        lockfile({
            'node_modules/lightningcss-linux-x64-gnu': { version: '1.33.0', optional: true, os: ['linux'], cpu: ['x64'] },
            'node_modules/@rolldown/binding-linux-x64-gnu': { version: '1.3.4', optional: true, os: ['linux'], cpu: ['x64'], libc: ['glibc'] },
        });
        installed('node_modules/@rolldown/binding-linux-x64-gnu', '1.3.4');

        expect(missingNative(dir, LINUX)).toStrictEqual(['lightningcss-linux-x64-gnu@1.33.0']);
    });

    it('names one installed at another version than the lockfile lists', () => {
        lockfile({ 'node_modules/@rollup/rollup-linux-x64-gnu': { version: '4.69.3', optional: true, os: ['linux'], cpu: ['x64'] } });
        installed('node_modules/@rollup/rollup-linux-x64-gnu', '4.68.8');

        expect(missingNative(dir, LINUX)).toStrictEqual(['@rollup/rollup-linux-x64-gnu@4.69.3']);
    });

    it('leaves out packages for another platform, processor or C library', () => {
        lockfile({
            'node_modules/fsevents': { version: '2.3.3', optional: true, os: ['darwin'] },
            'node_modules/pkg-linux-arm64': { version: '1.0.0', optional: true, os: ['linux'], cpu: ['arm64'] },
            'node_modules/pkg-linux-x64-musl': { version: '1.0.0', optional: true, os: ['linux'], cpu: ['x64'], libc: ['musl'] },
            'node_modules/pkg-not-windows': { version: '1.0.0', optional: true, os: ['!linux'] },
        });

        expect(missingNative(dir, LINUX)).toStrictEqual([]);
        expect(missingNative(dir, { ...LINUX, libc: 'musl' })).toStrictEqual(['pkg-linux-x64-musl@1.0.0']);
    });

    it('expects a package that names no C library on either library, as npm installs it', () => {
        lockfile({ 'node_modules/lightningcss-linux-x64-musl': { version: '1.33.0', optional: true, os: ['linux'], cpu: ['x64'] } });

        expect(missingNative(dir, LINUX)).toStrictEqual(['lightningcss-linux-x64-musl@1.33.0']);
    });

    it('leaves out packages that are not optional or name no platform, linked and bundled ones, and dev ones where dev is omitted', () => {
        lockfile({
            'node_modules/required-linux': { version: '1.0.0', os: ['linux'] },
            'node_modules/optional-anywhere': { version: '1.0.0', optional: true },
            'node_modules/linked': { optional: true, os: ['linux'], link: true, resolved: 'packages/linked' },
            'node_modules/bundled': { version: '1.0.0', optional: true, os: ['linux'], inBundle: true },
            'node_modules/dev-linux': { version: '1.0.0', optional: true, os: ['linux'], dev: true },
        });

        expect(missingNative(dir, { ...LINUX, omitDev: true })).toStrictEqual([]);
        expect(missingNative(dir, LINUX)).toStrictEqual(['dev-linux@1.0.0']);
    });

    it('leaves out a package nested under one that is not installed, and checks one under one that is', () => {
        lockfile({
            'node_modules/absent/node_modules/native-linux': { version: '1.0.0', optional: true, os: ['linux'] },
            'node_modules/present/node_modules/native-linux': { version: '2.0.0', optional: true, os: ['linux'] },
            'packages/workspace/node_modules/native-linux': { version: '3.0.0', optional: true, os: ['linux'] },
        });
        installed('node_modules/present', '1.0.0');
        mkdirSync(join(dir, 'packages/workspace'), { recursive: true });

        expect(missingNative(dir, LINUX)).toStrictEqual(['native-linux@2.0.0', 'native-linux@3.0.0']);
    });
});

describe('npmCi', () => {
    const runs = (...statuses: (number | null)[]) => {
        const calls: string[][] = [];
        const run = (args: string[]) => {
            calls.push(args);
            const status = statuses[calls.length - 1];
            return { status, signal: status === null ? 'SIGKILL' : null };
        };
        return { calls, run };
    };

    beforeEach(() => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('runs npm ci once when it succeeds', () => {
        const { calls, run } = runs(0);

        expect(npmCi(['--omit=dev'], run)).toBe(0);
        expect(calls).toStrictEqual([['ci', '--omit=dev']]);
    });

    it('runs npm ci once more when it fails, and succeeds if that run does', () => {
        const { calls, run } = runs(1, 0);

        expect(npmCi([], run)).toBe(0);
        expect(calls).toStrictEqual([['ci'], ['ci']]);
    });

    it('returns the status of the second run when both fail', () => {
        const { calls, run } = runs(1, 2);

        expect(npmCi([], run)).toBe(2);
        expect(calls).toHaveLength(2);
    });

    it('treats an npm killed by a signal as a failure', () => {
        const { calls, run } = runs(null, null);

        expect(npmCi([], run)).toBe(1);
        expect(calls).toHaveLength(2);
        expect(console.error).toHaveBeenCalledWith('npm ci was ended by SIGKILL. Installing again.');
    });
});
