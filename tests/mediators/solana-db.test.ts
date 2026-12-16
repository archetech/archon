import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JsonFile from '../../services/mediators/solana/src/db/jsonfile.ts';
import JsonSQLite from '../../services/mediators/solana/src/db/sqlite.ts';
import type { MediatorDb } from '../../services/mediators/solana/src/types.ts';

let folder: string;

beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'solana-db-'));
});

afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
});

const sample: MediatorDb = {
    height: 120,
    hash: 'hash120',
    time: '2026-01-01T00:00:00.000Z',
    blockCount: 130,
    blocksScanned: 21,
    blocksPending: 10,
    txnsScanned: 400,
    registered: [{ did: 'did:cid:batch', txid: 'tx1', batchHash: '0xhash' }],
    discovered: [],
    pending: { txids: ['tx1'], blockCount: 125 },
};

describe('JsonFile', () => {
    it('has nothing before the first save, and creates its folder when it saves', async () => {
        const db = new JsonFile('SOL-mainnet-beta', join(folder, 'data'));

        expect(await db.loadDb()).toBeNull();
        expect(await db.saveDb(sample)).toBe(true);

        expect(await db.loadDb()).toEqual(sample);
        expect(readdirSync(join(folder, 'data'))).toEqual(['SOL-mainnet-beta-mediator.json']);
    });

    it('applies concurrent updates one after another, starting from an empty database', async () => {
        const db = new JsonFile('SOL-mainnet-beta', folder);

        await Promise.all([
            db.updateDb(async (data) => {
                await new Promise(resolve => setTimeout(resolve, 10));
                data.registered.push({ did: 'a', txid: 'tx-a', batchHash: '0xa' });
            }),
            db.updateDb((data) => {
                data.registered.push({ did: 'b', txid: 'tx-b', batchHash: '0xb' });
            }),
        ]);

        const saved = await db.loadDb();
        expect(saved).toMatchObject({ height: 0, hash: '', discovered: [] });
        expect(saved!.registered.map(item => item.did)).toEqual(['a', 'b']);
    });

    it('keeps applying updates after one fails', async () => {
        const db = new JsonFile('SOL-mainnet-beta', folder);

        await expect(db.updateDb(() => { throw new Error('bad update'); })).rejects.toThrow('bad update');
        await db.updateDb((data) => { data.height = 5; });

        expect((await db.loadDb())!.height).toBe(5);
    });
});

describe('JsonSQLite', () => {
    it('saves and loads the database, keeping only the latest copy', async () => {
        const db = await JsonSQLite.create('SOL-mainnet-beta', folder);

        expect(await db.loadDb()).toBeNull();
        await db.saveDb({ ...sample, height: 1 });
        await db.saveDb(sample);
        expect(await db.loadDb()).toEqual(sample);

        await db.disconnect();
        await db.disconnect();

        const reopened = await JsonSQLite.create('SOL-mainnet-beta', folder);
        expect(await reopened.loadDb()).toEqual(sample);
        await reopened.disconnect();
    });

    it('creates its folder', async () => {
        const db = await JsonSQLite.create('SOL-mainnet-beta', join(folder, 'data'));

        await db.saveDb(sample);
        expect(await db.loadDb()).toEqual(sample);
        await db.disconnect();
    });

    it('refuses to read or write before it is connected', async () => {
        const db = new JsonSQLite('SOL-mainnet-beta', folder);

        await expect(db.loadDb()).rejects.toThrow('SQLite database is not connected');
        await expect(db.saveDb(sample)).rejects.toThrow('SQLite database is not connected');
    });
});
