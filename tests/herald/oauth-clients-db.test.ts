import { jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { DbJson } from '../../services/herald/server/src/db/json.ts';
import { DbSqlite } from '../../services/herald/server/src/db/sqlite.ts';
import { DbRedis } from '../../services/herald/server/src/db/redis.ts';
import type { DatabaseInterface, OAuthClientRecord } from '../../services/herald/server/src/db/interfaces.ts';

// Registered sign-in clients are kept by every backend and found again by a
// new connection to the same store, which is what a restart does.

const client = (id: string, extra: Partial<OAuthClientRecord> = {}): OAuthClientRecord => ({
    client_id: id,
    secret_hash: 'ab'.repeat(32),
    name: `App ${id}`,
    redirect_uris: ['https://app.test/cb', 'https://app.test/other'],
    members_only: false,
    created_at: '2026-12-31T00:00:00.000Z',
    ...extra,
});

let tmpDir: string;

beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'herald-oauth-db-'));
});

afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function opened(db: DatabaseInterface) {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    await db.init?.();
    log.mockRestore();
    return db;
}

const namespace = `herald-oauth-test-${process.pid}-${Date.now()}`;

const backends: Array<[string, () => DatabaseInterface, boolean]> = [
    ['json', () => new DbJson(path.join(tmpDir, 'db.json')), true],
    ['sqlite', () => new DbSqlite(path.join(tmpDir, 'db.sqlite')), true],
    // Opt-in, like the other live-Redis suites: set ARCHON_TEST_REDIS_URL to a
    // throwaway Redis.
    ['redis', () => new DbRedis(namespace, process.env.ARCHON_TEST_REDIS_URL), !!process.env.ARCHON_TEST_REDIS_URL],
];

describe.each(backends)('registered sign-in clients in %s', (_name, make, enabled) => {
    const run = enabled ? it : it.skip;

    run('stores, lists and removes clients, and finds them after reopening', async () => {
        const first = await opened(make());
        expect(await first.getOAuthClient('one')).toBeNull();
        expect(await first.listOAuthClients()).toEqual([]);

        await first.setOAuthClient(client('one'));
        await first.setOAuthClient(client('two', { members_only: true, name: undefined }));
        await first.close?.();

        const second = await opened(make());
        expect(await second.getOAuthClient('one')).toEqual(client('one'));
        const two = await second.getOAuthClient('two');
        expect(two).toEqual(client('two', { members_only: true, name: undefined }));
        expect(two).not.toHaveProperty('name');
        expect((await second.listOAuthClients()).map(c => c.client_id).sort()).toEqual(['one', 'two']);

        expect(await second.deleteOAuthClient('one')).toBe(true);
        expect(await second.deleteOAuthClient('one')).toBe(false);
        expect(await second.getOAuthClient('one')).toBeNull();
        expect(await second.listOAuthClients()).toEqual([client('two', { members_only: true, name: undefined })]);

        await second.deleteOAuthClient('two');
        await second.close?.();
    });
});
