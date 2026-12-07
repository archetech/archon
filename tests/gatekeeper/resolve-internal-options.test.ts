import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import CipherNode from '@didcid/cipher/node';
import Gatekeeper from '@didcid/gatekeeper';
import DbJsonCache from '../../packages/gatekeeper/src/db/json-cache.ts';
import MemoryClient from '@didcid/ipfs/memory';
import type { ResolveDIDOptions } from '@didcid/gatekeeper/types';
import TestHelper, { anchorEvent } from './helper.ts';

// Internal authorization resolves with options that a caller of resolveDID
// cannot use: `shared`, which returns objects shared with stored operations,
// and `versionOrdinal`, a chain position.

const mockConsole = {
    log: (): void => { },
    error: (): void => { },
    time: (): void => { },
    timeEnd: (): void => { },
} as unknown as typeof console;

const cipher = new CipherNode();
const ipfs = new MemoryClient();
let dir: string;

beforeAll(async () => {
    await ipfs.start();
});

afterAll(async () => {
    await ipfs.stop();
});

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'gk-resolve-'));
});

afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
});

describe('resolveDID', () => {
    it('returns a copy even when a caller asks for shared objects', async () => {
        // DbJsonCache returns its stored objects rather than copies.
        const gatekeeper = new Gatekeeper({ db: new DbJsonCache('gk', dir), ipfs, console: mockConsole, registries: ['local'] });
        const helper = new TestHelper(gatekeeper, cipher);
        const keypair = cipher.generateRandomJwk();
        const did = await gatekeeper.createDID(await helper.createAgentOp(keypair, { registry: 'local' }));
        const doc = await gatekeeper.resolveDID(did);
        doc.didDocumentData = { name: 'stored' } as never;
        await gatekeeper.updateDID(await helper.createUpdateOp(keypair, did, doc));

        const options = { confirm: true, shared: true } as ResolveDIDOptions;
        const resolved = await gatekeeper.resolveDID(did, options);
        (resolved.didDocumentData as Record<string, unknown>).name = 'changed';
        resolved.didDocument!.id = 'did:cid:changed';

        const again = await gatekeeper.resolveDID(did);
        expect(again.didDocumentData).toEqual({ name: 'stored' });
        expect(again.didDocument!.id).toBe(did);
    });

    it('ignores a chain position passed by a caller', async () => {
        const gatekeeper = new Gatekeeper({ db: new DbJsonCache('gk', dir), ipfs, console: mockConsole, registries: ['BTC:signet'] });
        const helper = new TestHelper(gatekeeper, cipher);
        const keypair = cipher.generateRandomJwk();
        const did = await gatekeeper.createDID(await helper.createAgentOp(keypair, { registry: 'BTC:signet' }));
        const doc = await gatekeeper.resolveDID(did);
        doc.didDocumentData = { n: 1 } as never;
        await gatekeeper.updateDID(await helper.createUpdateOp(keypair, did, doc));
        const ops = await gatekeeper.exportBatch([did]);
        anchorEvent(ops[0], 'BTC:signet', 100);
        anchorEvent(ops[1], 'BTC:signet', 101);
        await gatekeeper.importBatch(ops);
        await gatekeeper.processEvents();

        // Internally, this position would stop resolution before the update.
        const options = { versionOrdinal: { registry: 'BTC:signet', ordinal: [101, 0, 0] } } as ResolveDIDOptions;
        const resolved = await gatekeeper.resolveDID(did, options);

        expect(resolved.didDocumentData).toEqual({ n: 1 });
        expect(resolved.didDocumentMetadata?.versionSequence).toBe('2');
    });
});
