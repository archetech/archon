#!/usr/bin/env node
// Runs `npm ci` in the current directory, then checks that every optional
// package in package-lock.json that is built for this platform was installed.
// npm treats a platform's native binary (rollup's, lightningcss's, sharp's) as
// an optional dependency, and when installing one fails it skips it and exits
// 0. The failure would only show later, in the build, as a missing module
// (#2064). An install that leaves one out is run once more before this fails,
// naming each package that is missing.
//
// An `npm ci` that fails outright is also run once more: a dropped connection
// to the registry part way through fails the install, and under emulation an
// install takes minutes, which leaves plenty of time for one to drop (#991).
// `npm ci` removes node_modules before it installs, so a second run starts
// clean.
//
// Usage: node npm-ci.mjs [npm ci arguments]

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Whether `value` is allowed by a lockfile list such as `os` or `cpu`, as
// npm reads one: `any` allows everything, `!x` excludes x, and a list with
// any other entries allows only those.
export function allows(list, value) {
    if (!Array.isArray(list) || list.length === 0 || (list.length === 1 && list[0] === 'any')) {
        return true;
    }
    if (list.includes(`!${value}`)) {
        return false;
    }

    const allowed = list.filter(each => !each.startsWith('!'));

    return allowed.length === 0 || allowed.includes(value);
}

// The C library this process runs on, as npm names it, on Linux only.
export function libcFamily(platform = process.platform) {
    if (platform !== 'linux') {
        return undefined;
    }

    const header = process.report?.getReport?.().header;

    return header?.glibcVersionRuntime ? 'glibc' : 'musl';
}

// The optional packages in `dir`'s lockfile that are built for this platform
// and are not installed. A package under one that is not installed is left
// out, since npm skips it along with its parent; so is a dev dependency where
// dev dependencies are omitted.
export function missingNative(dir, { platform = process.platform, arch = process.arch, libc = libcFamily(platform), omitDev = false } = {}) {
    const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8'));
    const missing = [];

    for (const [path, entry] of Object.entries(lock.packages ?? {})) {
        if (!path || !entry.optional || entry.link || entry.inBundle || (omitDev && entry.dev)) {
            continue;
        }
        if (!entry.os && !entry.cpu && !entry.libc) {
            continue;
        }
        if (!allows(entry.os, platform) || !allows(entry.cpu, arch) || (libc !== undefined && !allows(entry.libc, libc))) {
            continue;
        }

        // A package nested under another, `<parent>/node_modules/<name>`.
        const nested = path.lastIndexOf('/node_modules/');

        if (nested > 0 && !existsSync(join(dir, path.slice(0, nested)))) {
            continue;
        }

        const manifest = join(dir, path, 'package.json');
        const installed = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')).version : undefined;

        if (installed !== entry.version) {
            missing.push(`${path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length)}@${entry.version}`);
        }
    }

    return missing;
}

// Runs `npm ci` with these arguments, once more if it fails, and returns the
// exit status of the last run. `run` returns what `spawnSync` does: a status,
// or a null status and the signal that ended npm.
/**
 * @param {string[]} args
 * @param {(npmArgs: string[]) => { status: number | null, signal?: string | null }} [run]
 */
export function npmCi(args, run = npmArgs => spawnSync('npm', npmArgs, { stdio: 'inherit' })) {
    let result = run(['ci', ...args]);

    if (result.status !== 0) {
        const ended = result.status === null ? `was ended by ${result.signal ?? 'a signal'}` : `exited with status ${result.status}`;
        console.error(`npm ci ${ended}. Installing again.`);
        result = run(['ci', ...args]);
    }

    return result.status ?? 1;
}

function install(args) {
    const status = npmCi(args);

    if (status !== 0) {
        process.exit(status);
    }

    // Whether dev dependencies were left out, as npm works it out from these
    // arguments, NODE_ENV, the environment and npmrc files.
    const omit = spawnSync('npm', ['config', 'get', 'omit', ...args], { encoding: 'utf8' });
    const omitDev = omit.status === 0 && /\bdev\b/.test(omit.stdout);

    return missingNative(process.cwd(), { omitDev });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const args = process.argv.slice(2);
    let missing = install(args);

    if (missing.length > 0) {
        console.error(`npm ci did not install ${missing.join(', ')}, which package-lock.json lists for this platform. Installing again.`);
        missing = install(args);
    }
    if (missing.length > 0) {
        console.error(`npm ci did not install ${missing.join(', ')}, which package-lock.json lists for this platform.`);
        process.exit(1);
    }
}
