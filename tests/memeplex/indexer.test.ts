import request from 'supertest';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import { Blocklists, MemeplexIndex, validateObject } from '@didcid/memeplex';
import { Sync } from '../../services/memeplex-indexer/src/sync.ts';
import type { FeedGatekeeper } from '../../services/memeplex-indexer/src/sync.ts';
import { createIndexerApp, MAX_REVISIONS } from '../../services/memeplex-indexer/src/api.ts';

// The indexer service: docs/plans/memeplex-1436.md, "A graph anyone can
// reconstruct". A user and a client publish through Keymasters to an in-memory
// Gatekeeper, whose own events feed and export the indexer reads.

const REGISTRY = 'BTC:mainnet';
const blockTime = (block: number) => new Date(Date.UTC(2026, 10, 2, 0, block)).toISOString();

let gatekeeper: Gatekeeper;
let user: Keymaster;
let client: Keymaster;
let userDid: string;
let clientDid: string;
let grant: string;

// What a mediator does: return the operations queued for the chain as anchored.
async function anchor(block: number) {
    const operations = await gatekeeper.getQueue(REGISTRY);

    await gatekeeper.addBlock(REGISTRY, { height: block, hash: `block-${block}`, time: Date.parse(blockTime(block)) / 1000 });

    await gatekeeper.importBatch(operations.map((operation, index) => ({
        registry: REGISTRY,
        time: blockTime(block),
        ordinal: [block, 0, index],
        registration: { height: block, index: 0, txid: `tx-${block}`, batch: `did:cid:batch-${block}`, opidx: index },
        operation,
    })) as never);
    await gatekeeper.processEvents();
    await gatekeeper.clearQueue(REGISTRY, operations);
}

const syncing = (index: MemeplexIndex, source = feed(), more: Record<string, unknown> = {}) =>
    new Sync({ gatekeeper: source, index, ...more });

// The Gatekeeper as the indexer reads it, counting what it is asked.
function feed(): FeedGatekeeper & { exported: string[][] } {
    const exported: string[][] = [];

    return {
        exported,
        // Looked up at each call, so that the feed follows a Gatekeeper that restarts.
        getDIDs: () => gatekeeper.getDIDs() as Promise<string[]>,
        listChanges: options => gatekeeper.listChanges(options),
        queryDocs: where => gatekeeper.queryDocs(where),
        resolveVersions: async dids => {
            exported.push(dids);
            return JSON.parse(JSON.stringify(await gatekeeper.resolveVersions(dids)));
        },
    };
}

const post = (text: string, more: Record<string, unknown> = {}) =>
    client.createAsset({ memeplex: { v: 1, kind: 'post', author: userDid, grant, text, ...more } }, { registry: REGISTRY });

beforeEach(async () => {
    gatekeeper = new Gatekeeper({
        db: new DbJsonMemory('indexer'), ipfs: new MemoryClient(), registries: ['hyperswarm', REGISTRY],
        console: { log: () => undefined, error: () => undefined, time: () => undefined, timeEnd: () => undefined } as never,
    });
    const keymaster = async (name: string) => {
        const made = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: name });
        await made.loadOrCreateWallet();
        return { keymaster: made, did: await made.createId(name, { registry: 'hyperswarm' }) };
    };

    ({ keymaster: user, did: userDid } = await keymaster('alice'));
    ({ keymaster: client, did: clientDid } = await keymaster('memepool'));
    grant = await user.createAsset({ memeplexGrant: { v: 1, client: clientDid } }, { registry: REGISTRY });
    await anchor(100);
});

describe('Sync', () => {
    it('fills an index from every DID the node has at a rebuild, and keeps only objects and grants', async () => {
        const first = await post('First.');
        const other = await client.createAsset({ note: 'not a Memeplex object' }, { registry: REGISTRY });
        await anchor(200);

        const index = new MemeplexIndex();
        const source = feed();
        const sync = syncing(index, source);

        expect(sync.complete).toBe(false);
        expect(await sync.rebuild()).toStrictEqual({ pass: 'rebuild', histories: 5 });

        expect(sync.complete).toBe(true);
        expect(index.publication(first)).toMatchObject({ state: 'published', did: first });
        expect(index.dids().sort()).toStrictEqual([first, grant].sort());
        // The two agents and the other asset were read and not kept.
        expect(source.exported.flat().sort()).toStrictEqual([first, grant, other, userDid, clientDid].sort());
    }, 60_000);

    it('follows edits, deletions and a revocation by polling', async () => {
        const index = new MemeplexIndex();
        const sync = syncing(index);
        const first = await post('First.');
        await anchor(200);
        const second = await post('Second.');
        await anchor(210);
        await sync.poll();
        expect(index.timeline([userDid]).map(each => each.memeplex!.text)).toStrictEqual(['Second.', 'First.']);

        await client.mergeData(first, { memeplex: { v: 1, kind: 'post', author: userDid, grant, text: 'First, edited.' } });
        await client.revokeDID(second);
        await anchor(300);
        expect((await sync.poll()).pass).toBe('changes');
        expect(index.timeline([userDid]).map(each => each.memeplex!.text)).toStrictEqual(['First, edited.']);
        expect(index.publication(second)!.state).toBe('withdrawn');

        // The grant ends; a deletion after that withdraws nothing.
        await user.revokeDID(grant);
        await anchor(400);
        await client.revokeDID(first);
        await anchor(500);
        await sync.poll();
        expect(index.publication(first)).toMatchObject({ state: 'published', current: 1 });
    }, 60_000);

    it('exports only what has changed since the last poll', async () => {
        const index = new MemeplexIndex();
        const source = feed();
        const sync = syncing(index, source);

        await post('First.');
        await anchor(200);
        await sync.poll();
        source.exported.length = 0;

        const second = await post('Second.');
        await anchor(300);

        expect(await sync.poll()).toStrictEqual({ pass: 'changes', histories: 1 });
        expect(source.exported).toStrictEqual([[second]]);

        source.exported.length = 0;
        expect(await sync.poll()).toStrictEqual({ pass: 'changes', histories: 0 });
        expect(source.exported).toStrictEqual([]);
    }, 60_000);

    it('reads changes in pages and exports in batches', async () => {
        const index = new MemeplexIndex();
        const source = feed();
        const sync = syncing(index, source, { pageSize: 3, exportSize: 2 });
        await sync.poll();
        source.exported.length = 0;

        const dids = [];
        for (let n = 0; n < 7; n++) dids.push(await post(`Post ${n}.`));
        await anchor(200);
        await sync.poll();

        expect(index.timeline([userDid]).map(each => each.did).sort()).toStrictEqual([...dids].sort());
        // Each post changed twice, when created and when anchored, and is listed
        // once: seven changes in pages of three, each exported in batches of two.
        expect(source.exported.map(batch => batch.length)).toStrictEqual([2, 1, 2, 1, 1]);
        expect(source.exported.flat().sort()).toStrictEqual([...dids].sort());
    }, 60_000);

    // The events feed sorts an anchor by its block's time, so one that arrived
    // late was found only by rereading everything. A change is a change whenever
    // it happened.
    it('takes in at the next poll an anchor that arrives carrying an old time', async () => {
        const index = new MemeplexIndex();
        const sync = syncing(index);
        const late = await post('Late.');
        const operations = await gatekeeper.getQueue(REGISTRY);
        await gatekeeper.clearQueue(REGISTRY, operations);

        await post('On time.');
        await anchor(300);
        await sync.poll();
        expect(index.publication(late)).toBeUndefined();

        // The earlier post's anchor at block 200 reaches this node only now.
        await gatekeeper.addBlock(REGISTRY, { height: 200, hash: 'block-200', time: Date.parse(blockTime(200)) / 1000 });
        await gatekeeper.importBatch(operations.map((operation, position) => ({
            registry: REGISTRY, time: blockTime(200), ordinal: [200, 0, position],
            registration: { height: 200, index: 0, txid: 'tx-200', batch: 'did:cid:batch-200', opidx: position }, operation,
        })) as never);
        await gatekeeper.processEvents();

        expect((await sync.poll()).pass).toBe('changes');
        expect(index.publication(late)).toMatchObject({ state: 'published' });
    }, 60_000);

    it('removes at the next poll a history the Gatekeeper no longer has', async () => {
        const index = new MemeplexIndex();
        const sync = syncing(index);
        const first = await post('First.');
        await anchor(200);
        await sync.poll();
        expect(index.publication(first)).toMatchObject({ state: 'published' });

        await gatekeeper.removeDIDs([first]);
        expect((await sync.poll()).pass).toBe('changes');

        expect(index.publication(first)).toBeUndefined();
        expect(index.dids()).toStrictEqual([grant]);
    }, 60_000);

    // A Gatekeeper counts its changes from when it started. After it restarts,
    // the sequence the indexer holds means nothing, and it reads everything.
    it('reads everything again when the Gatekeeper has restarted', async () => {
        const index = new MemeplexIndex();
        const source = feed();
        const sync = syncing(index, source);
        const first = await post('First.');
        await anchor(200);
        await sync.poll();

        // While the indexer is not looking: a new post, and a history removed,
        // neither of which the new run of the Gatekeeper lists as a change.
        const second = await post('Second.');
        await anchor(300);
        await gatekeeper.removeDIDs([first]);
        const db = (gatekeeper as unknown as { db: DbJsonMemory }).db;
        gatekeeper = new Gatekeeper({
            db, ipfs: new MemoryClient(), registries: ['hyperswarm', REGISTRY],
            console: { log: () => undefined, error: () => undefined, time: () => undefined, timeEnd: () => undefined } as never,
        });
        expect((await gatekeeper.listChanges({ since: 0 })).changes).toStrictEqual([]);

        source.exported.length = 0;
        expect((await sync.poll()).pass).toBe('rebuild');
        expect(index.publication(second)).toMatchObject({ state: 'published' });
        expect(index.publication(first)).toBeUndefined();

        // And follows the new run from there.
        expect(await sync.poll()).toStrictEqual({ pass: 'changes', histories: 0 });
    }, 60_000);

    // A poll that could not export is not over: the next one asks for the same.
    it('recovers from an export that failed, at the first read and after', async () => {
        const index = new MemeplexIndex();
        const source = feed();
        const resolveVersions = source.resolveVersions;
        const failing = async () => { throw new Error('the Gatekeeper is restarting'); };
        const sync = syncing(index, source);

        source.resolveVersions = failing;
        await expect(sync.poll()).rejects.toThrow('restarting');
        expect(sync.complete).toBe(false);

        source.resolveVersions = resolveVersions;
        expect((await sync.poll()).pass).toBe('start');
        expect(sync.complete).toBe(true);

        const first = await post('First.');
        await anchor(200);
        source.resolveVersions = failing;
        await expect(sync.poll()).rejects.toThrow('restarting');
        expect(index.publication(first)).toBeUndefined();

        source.resolveVersions = resolveVersions;
        expect((await sync.poll()).pass).toBe('changes');
        expect(index.publication(first)).toMatchObject({ state: 'published' });
    }, 60_000);

    it('takes in what changes while it is reading everything', async () => {
        const index = new MemeplexIndex();
        const source = feed();
        const queryDocs = source.queryDocs;
        let during = '';

        // A post is anchored after the candidates were listed and before the
        // read of them ends.
        source.queryDocs = async where => {
            const dids = await queryDocs(where);
            during = await post('During.');
            await anchor(200);
            return dids;
        };
        const sync = syncing(index, source);
        await sync.poll();
        source.queryDocs = queryDocs;

        expect(index.publication(during)).toBeUndefined();
        expect((await sync.poll()).pass).toBe('changes');
        expect(index.publication(during)).toMatchObject({ state: 'published' });
    }, 60_000);

    it('builds from nothing the same index as one kept up to date', async () => {
        const running = new MemeplexIndex();
        const sync = syncing(running);
        const first = await post('First.');
        await anchor(200);
        await sync.poll();
        const reply = await client.createAsset({
            memeplex: { v: 1, kind: 'reply', author: userDid, grant, target: first, targetVersion: running.publication(first)!.versions[0].opid, text: 'Reply.' },
        }, { registry: REGISTRY });
        await anchor(300);
        await sync.poll();
        await client.mergeData(first, { memeplex: { v: 1, kind: 'post', author: userDid, grant, text: 'First, edited.' } });
        await client.revokeDID(reply);
        await anchor(400);
        await sync.poll();
        await user.revokeDID(grant);
        await anchor(500);
        await sync.poll();

        const fresh = new MemeplexIndex();
        const starting = syncing(fresh);
        await starting.poll();
        await starting.scan();

        expect(fresh.snapshot()).toStrictEqual(running.snapshot());
        expect(fresh.thread(first)).toStrictEqual(running.thread(first));
        expect(running.snapshot()).toHaveLength(2);
    }, 60_000);

    it('lists in an author\'s timeline what they publish under their own key, with what a client publishes for them', async () => {
        const index = new MemeplexIndex();
        const sync = syncing(index);
        const granted = await post('Through a client.');
        await anchor(200);
        const own = await user.createAsset({ memeplex: { v: 1, kind: 'post', author: userDid, text: 'Under my own key.' } }, { registry: REGISTRY });
        // Naming no grant does not make an object the author's when another agent controls it.
        const forged = await client.createAsset({ memeplex: { v: 1, kind: 'post', author: userDid, text: 'Not mine.' } }, { registry: REGISTRY });
        await anchor(300);
        await sync.poll();

        expect(index.publication(own)).toMatchObject({ state: 'published', memeplex: { author: userDid, text: 'Under my own key.' } });
        expect(index.publication(forged)).toBeUndefined();
        expect(index.timeline([userDid]).map(each => each.did)).toStrictEqual([own, granted]);

        const reply = await user.createAsset({
            memeplex: { v: 1, kind: 'reply', author: userDid, target: granted, targetVersion: index.publication(granted)!.versions[0].opid, text: 'A reply of my own.' },
        }, { registry: REGISTRY });
        await user.mergeData(own, { memeplex: { v: 1, kind: 'post', author: userDid, text: 'Under my own key, edited.' } });
        await anchor(400);
        await sync.poll();

        expect(index.thread(granted).map(each => each.publication.did)).toStrictEqual([reply]);
        expect(index.publication(own)).toMatchObject({ state: 'published', current: 1, memeplex: { text: 'Under my own key, edited.' } });

        // A tag its author applies under their own key names no grant.
        const tag = await user.createAsset({
            memeplex: { v: 1, kind: 'tag', author: userDid, target: granted, targetVersion: index.publication(granted)!.versions[0].opid, tag: 'archon' },
        }, { registry: REGISTRY });
        await anchor(450);
        await sync.poll();
        const app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version: { version: 'test', commit: 'test' } });

        expect((await request(app).get(`/api/v1/tags/${granted}`)).body).toStrictEqual([{
            tag: 'archon', authors: [userDid], applied: [{ did: tag, author: userDid, version: index.publication(granted)!.versions[0].opid }],
        }]);
        expect((await request(app).get('/api/v1/timeline').query({ author: userDid })).body.publications.map((each: { did: string }) => each.did))
            .toStrictEqual([reply, own, granted]);

        await user.revokeDID(own);
        await anchor(500);
        await sync.poll();

        expect(index.publication(own)!.state).toBe('withdrawn');
        expect(index.timeline([userDid]).map(each => each.did)).toStrictEqual([reply, granted]);
        expect(index.applied(granted).map(each => each.did)).toStrictEqual([tag]);
    }, 60_000);

    it('keeps an object handed to its author in the timeline, with the author\'s later edit and the grant it is held under', async () => {
        const index = new MemeplexIndex();
        const sync = syncing(index);
        // One update that changes the controller and the grant to match.
        const handOver = async (by: Keymaster, did: string, controller: string, memeplex: Record<string, unknown>) => {
            const { didDocument } = await by.resolveDID(did);
            await by.updateDID(did, { didDocument: { ...didDocument, controller }, didDocumentData: { memeplex } });
        };
        const granted = await post('Through a client.');
        await anchor(200);
        await sync.poll();
        const targetVersion = index.publication(granted)!.versions[0].opid;
        const tagged = { v: 1, kind: 'tag', author: userDid, target: granted, targetVersion, tag: 'archon' };
        const tag = await client.createAsset({ memeplex: { ...tagged, grant } }, { registry: REGISTRY });
        await anchor(250);

        await handOver(client, granted, userDid, { v: 1, kind: 'post', author: userDid, text: 'Through a client.' });
        await handOver(client, tag, userDid, tagged);
        await anchor(300);
        await sync.poll();

        expect(index.publication(granted)).toMatchObject({ state: 'published', current: 1 });
        expect(index.publication(granted)!.memeplex).not.toHaveProperty('grant');
        const app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version: { version: 'test', commit: 'test' } });
        expect((await request(app).get(`/api/v1/tags/${granted}`)).body).toStrictEqual([{
            tag: 'archon', authors: [userDid], applied: [{ did: tag, author: userDid, version: targetVersion }],
        }]);

        await user.mergeData(granted, { memeplex: { v: 1, kind: 'post', author: userDid, text: 'Edited by its author.' } });
        await anchor(400);
        await sync.poll();

        expect(index.timeline([userDid]).map(each => [each.did, each.memeplex!.text])).toStrictEqual([[granted, 'Edited by its author.']]);

        // Handed on to a client whose grant the index receives after the object.
        const { keymaster: reader, did: readerDid } = await (async () => {
            const made = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: 'reader' });
            await made.loadOrCreateWallet();
            return { keymaster: made, did: await made.createId('reader', { registry: 'hyperswarm' }) };
        })();
        const second = await user.createAsset({ memeplexGrant: { v: 1, client: readerDid } }, { registry: REGISTRY });
        await anchor(450);
        await handOver(user, granted, readerDid, { v: 1, kind: 'post', author: userDid, grant: second, text: 'Edited by its author.' });
        await anchor(500);
        await reader.mergeData(granted, { memeplex: { v: 1, kind: 'post', author: userDid, grant: second, text: 'Edited by another client.' } });
        await anchor(550);

        const fresh = new MemeplexIndex();
        const [history, first, grantHistory] = JSON.parse(JSON.stringify(await gatekeeper.resolveVersions([granted, grant, second])));

        fresh.put(grant, first);
        fresh.put(granted, history);
        expect(fresh.publication(granted)).toMatchObject({ current: 2 });
        fresh.put(second, grantHistory);
        expect(fresh.publication(granted)).toMatchObject({ state: 'published', current: 4, memeplex: { grant: second, text: 'Edited by another client.' } });
        await sync.poll();
        expect(index.publication(granted)).toStrictEqual(fresh.publication(granted));
    }, 60_000);
});

describe('a start', () => {
    const versionOf = async (did: string) => (await gatekeeper.resolveDID(did)).didDocumentMetadata!.versionId!;
    const rebuilt = async () => {
        const index = new MemeplexIndex();

        await syncing(index).rebuild();
        return index;
    };

    it('is complete after reading only the Memeplex objects and grants the node has data for, and the DIDs they name', async () => {
        const first = await post('First.');
        const other = await client.createAsset({ note: 'not a Memeplex object' }, { registry: REGISTRY });
        await anchor(200);

        const index = new MemeplexIndex();
        const source = feed();
        const sync = syncing(index, source);

        expect(await sync.poll()).toStrictEqual({ pass: 'start', histories: 3 });
        expect(sync.complete).toBe(true);
        expect(sync.needsScan).toBe(true);
        expect(index.publication(first)).toMatchObject({ state: 'published', did: first });
        // The author is read for its name. The client's agent and the other
        // asset are left to the scan.
        expect(source.exported.flat().sort()).toStrictEqual([first, grant, userDid].sort());
        expect(source.exported.flat()).not.toContain(other);
        expect(source.exported.flat()).not.toContain(clientDid);
        expect(index.snapshot()).toStrictEqual((await rebuilt()).snapshot());
    }, 60_000);

    it('reads a withdrawn object or a revoked grant that a live object names', async () => {
        // A withdrawn post with a live reply to it.
        const target = await post('Target.');
        await anchor(200);
        const reply = await client.createAsset({
            memeplex: { v: 1, kind: 'reply', author: userDid, grant, target, targetVersion: await versionOf(target), text: 'Reply.' },
        }, { registry: REGISTRY });
        await anchor(210);
        await client.revokeDID(target);
        // A withdrawn post continued under the author's own key.
        const original = await post('Original.');
        await anchor(220);
        const continued = await user.createAsset({
            memeplex: { v: 1, kind: 'post', author: userDid, text: 'Continued.', continues: original, continuesVersion: await versionOf(original) },
        }, { registry: REGISTRY });
        await anchor(230);
        await client.revokeDID(original);
        // A grant revoked after a post was published under it.
        const ended = await user.createAsset({ memeplexGrant: { v: 1, client: clientDid } }, { registry: REGISTRY });
        await anchor(240);
        const under = await post('Under a grant that ended.', { grant: ended });
        await anchor(250);
        await user.revokeDID(ended);
        await anchor(260);

        expect(await gatekeeper.queryDocs({ '$.*': { $in: ['memeplex', 'memeplexGrant'] } })).not.toContain(target);

        const index = new MemeplexIndex();
        const source = feed();
        const sync = syncing(index, source);

        expect((await sync.poll()).pass).toBe('start');
        expect(index.holds(target) && index.holds(original) && index.holds(ended)).toBe(true);
        expect(index.publication(target)).toMatchObject({ state: 'withdrawn' });
        expect(index.publication(continued)).toMatchObject({ did: original, head: continued });
        expect(index.publication(under)).toMatchObject({ state: 'published' });
        expect(index.publication(reply)).toMatchObject({ state: 'published' });
        expect(source.exported.flat()).not.toContain(clientDid);
        expect(index.snapshot()).toStrictEqual((await rebuilt()).snapshot());
    }, 60_000);

    it('leaves to the scan a withdrawn object that nothing names, and then holds what a rebuild holds', async () => {
        const first = await post('First.');
        const lone = await post('Lone.');
        await anchor(200);
        await client.revokeDID(lone);
        await anchor(210);

        const index = new MemeplexIndex();
        const sync = syncing(index);

        await sync.poll();
        expect(index.holds(lone)).toBe(false);
        expect(index.publication(first)).toMatchObject({ state: 'published' });
        expect(sync.scanState).toStrictEqual({ running: false });

        const scanning = sync.scan();

        expect(sync.scanState.running).toBe(true);
        expect(sync.scan()).toBe(scanning);
        expect(await scanning).toStrictEqual({ pass: 'scan', histories: 5 });
        expect(sync.scanState).toStrictEqual({ running: false, finished: expect.any(String) });
        expect(sync.needsScan).toBe(false);
        expect(index.publication(lone)).toMatchObject({ state: 'withdrawn' });
        expect(index.snapshot()).toStrictEqual((await rebuilt()).snapshot());
    }, 60_000);

    it('follows only what a valid object names', async () => {
        const named = await client.createAsset({ note: 'named by a valid object' }, { registry: REGISTRY });
        const ignored = await client.createAsset({ note: 'named by an invalid object' }, { registry: REGISTRY });
        await anchor(200);
        const relation = async (target: string) => [{ relation: 'uses', target, targetVersion: await versionOf(target) }];
        const valid = await post('Valid.', { relations: await relation(named) });
        const invalid = await client.createAsset({
            memeplex: { v: 99, kind: 'post', author: userDid, grant, text: 'Invalid.', relations: await relation(ignored) },
        }, { registry: REGISTRY });
        await anchor(210);

        expect(validateObject(((await gatekeeper.resolveDID(valid)).didDocumentData as { memeplex?: unknown }).memeplex)).toBe('valid');
        expect(validateObject(((await gatekeeper.resolveDID(invalid)).didDocumentData as { memeplex?: unknown }).memeplex)).not.toBe('valid');

        const source = feed();

        expect((await syncing(new MemeplexIndex(), source).poll()).pass).toBe('start');
        expect(source.exported.flat()).toContain(named);
        expect(source.exported.flat()).not.toContain(ignored);
    }, 60_000);

    it('lets a running scan finish before a rebuild lists the DIDs', async () => {
        await post('First.');
        await anchor(200);

        const source = feed();
        const sync = syncing(new MemeplexIndex(), source);
        await sync.poll();

        const getDIDs = source.getDIDs;
        const resolveVersions = source.resolveVersions;
        let listed = 0;
        let release!: () => void;
        let asked!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const read = new Promise<void>(resolve => { asked = resolve; });

        source.getDIDs = () => { listed += 1; return getDIDs(); };
        source.resolveVersions = async dids => {
            source.resolveVersions = resolveVersions;
            asked();
            await held;
            return resolveVersions(dids);
        };

        const scanning = sync.scan();
        await read;
        const rebuilding = sync.rebuild();
        await new Promise(resolve => setTimeout(resolve, 50));

        expect(listed).toBe(1);
        release();
        await scanning;
        expect((await rebuilding).pass).toBe('rebuild');
        expect(listed).toBe(2);
    }, 60_000);

    it('does not let the scan write over a poll with an older history', async () => {
        const first = await post('First.');
        await anchor(200);

        const index = new MemeplexIndex();
        const source = feed();
        const sync = syncing(index, source);
        await sync.poll();

        // The scan reads the post as it is, and is held before it hands it over.
        const resolveVersions = source.resolveVersions;
        let release!: () => void;
        let asked!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const read = new Promise<void>(resolve => { asked = resolve; });

        source.resolveVersions = async dids => {
            const histories = await resolveVersions(dids);

            source.resolveVersions = resolveVersions;
            asked();
            await held;
            return histories;
        };

        const scanning = sync.scan();
        await read;

        // A poll takes in an edit meanwhile.
        await client.mergeData(first, { memeplex: { v: 1, kind: 'post', author: userDid, grant, text: 'First, edited.' } });
        await anchor(300);
        expect((await sync.poll()).pass).toBe('changes');
        expect(index.publication(first)!.memeplex!.text).toBe('First, edited.');

        release();
        await scanning;
        expect(index.publication(first)!.memeplex!.text).toBe('First, edited.');
        expect(index.snapshot()).toStrictEqual((await rebuilt()).snapshot());
    }, 60_000);

    it('stays ready and answers while it reads everything after the Gatekeeper restarts', async () => {
        const first = await post('First.');
        await anchor(200);

        const index = new MemeplexIndex();
        const source = feed();
        const sync = syncing(index, source);
        await sync.poll();
        await sync.scan();

        const second = await post('Second.');
        await anchor(300);
        const db = (gatekeeper as unknown as { db: DbJsonMemory }).db;
        gatekeeper = new Gatekeeper({
            db, ipfs: new MemoryClient(), registries: ['hyperswarm', REGISTRY],
            console: { log: () => undefined, error: () => undefined, time: () => undefined, timeEnd: () => undefined } as never,
        });

        const resolveVersions = source.resolveVersions;
        let release!: () => void;
        let asked!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const reading = new Promise<void>(resolve => { asked = resolve; });

        source.resolveVersions = async dids => {
            asked();
            await held;
            return resolveVersions(dids);
        };

        const app = createIndexerApp({ index, status: () => ({ ready: sync.complete, ...index.size }), version: { version: 'test', commit: 'test' } });
        const polling = sync.poll();
        await reading;

        expect((await request(app).get('/api/v1/ready')).body).toBe(true);
        expect((await request(app).get(`/api/v1/publications/${first}`)).status).toBe(200);
        expect((await request(app).get(`/api/v1/publications/${second}`)).status).toBe(404);

        release();
        expect((await polling).pass).toBe('rebuild');
        expect((await request(app).get(`/api/v1/publications/${second}`)).status).toBe(200);
    }, 60_000);

    it('asks for batches of versions with the concurrency set', async () => {
        const dids = [];
        for (let n = 0; n < 7; n++) dids.push(await post(`Post ${n}.`));
        await anchor(200);

        const source = feed();
        const resolveVersions = source.resolveVersions;
        let inFlight = 0;
        let most = 0;

        source.resolveVersions = async list => {
            inFlight += 1;
            most = Math.max(most, inFlight);
            await new Promise(resolve => setTimeout(resolve, 20));
            try {
                return await resolveVersions(list);
            }
            finally {
                inFlight -= 1;
            }
        };

        const index = new MemeplexIndex();

        expect(await syncing(index, source, { exportSize: 1, concurrency: 3 }).rebuild()).toStrictEqual({ pass: 'rebuild', histories: 10 });
        expect(most).toBe(3);
        expect(source.exported).toHaveLength(10);
        expect(index.timeline([userDid]).map(each => each.did).sort()).toStrictEqual([...dids].sort());
    }, 60_000);

    it('passes on a failed batch only once every batch in flight has finished', async () => {
        for (let n = 0; n < 4; n++) await post(`Post ${n}.`);
        await anchor(200);

        const source = feed();
        const resolveVersions = source.resolveVersions;
        let calls = 0;
        let inFlight = 0;

        source.resolveVersions = async list => {
            const call = ++calls;
            inFlight += 1;
            try {
                if (call === 1) {
                    throw new Error('boom');
                }
                await new Promise(resolve => setTimeout(resolve, 50));
                return await resolveVersions(list);
            }
            finally {
                inFlight -= 1;
            }
        };

        await expect(syncing(new MemeplexIndex(), source, { exportSize: 1, concurrency: 3 }).rebuild()).rejects.toThrow('boom');
        expect(inFlight).toBe(0);
    }, 60_000);
});

describe('block lists', () => {
    let logged: string[];
    let failing: boolean;
    let reads: string[];

    const listing = (lists: string[]) => new Blocklists({
        lists,
        read: async did => {
            reads.push(did);
            if (failing) {
                throw new Error('the Gatekeeper is restarting');
            }
            return (await gatekeeper.resolveDID(did)).didDocumentData;
        },
        log: message => { logged.push(message); },
    });

    beforeEach(() => {
        logged = [];
        failing = false;
        reads = [];
    });

    it('reads its lists when it fills the index, and leaves out what they block', async () => {
        const first = await post('First.');
        const second = await post('Second.');
        await anchor(200);
        const list = await user.createGroup('blocked', { registry: 'hyperswarm' });
        await user.addGroupMember(list, second);

        const index = new MemeplexIndex();

        await syncing(index, feed(), { blocklists: listing([list]) }).poll();

        expect(index.timeline([userDid]).map(each => each.did)).toStrictEqual([first]);
        expect(index.publication(second)).toBeUndefined();
        expect(logged).toStrictEqual([`block list ${list}: 1 members`]);
    }, 60_000);

    it('picks up a change to a list at the next poll, and restores what is taken off it', async () => {
        const first = await post('First.');
        await anchor(200);
        const list = await user.createGroup('blocked', { registry: 'hyperswarm' });
        const index = new MemeplexIndex();
        const sync = syncing(index, feed(), { blocklists: listing([list]) });

        await sync.poll();
        expect(index.publication(first)).toMatchObject({ state: 'published' });

        // Listing the author blocks everything of theirs.
        await user.addGroupMember(list, userDid);
        reads.length = 0;
        expect((await sync.poll()).pass).toBe('changes');
        expect(reads).toStrictEqual([list]);
        expect(index.publication(first)).toBeUndefined();
        expect(index.timeline([userDid])).toStrictEqual([]);

        // A poll in which the list has not changed does not read it.
        reads.length = 0;
        await sync.poll();
        expect(reads).toStrictEqual([]);

        await user.removeGroupMember(list, userDid);
        await sync.poll();
        expect(index.publication(first)).toMatchObject({ state: 'published' });
    }, 60_000);

    it('blocks nothing with a list it cannot read, and retries the read at every poll until it succeeds', async () => {
        const first = await post('First.');
        await anchor(200);
        const list = await user.createGroup('blocked', { registry: 'hyperswarm' });
        await user.addGroupMember(list, first);
        const index = new MemeplexIndex();
        const sync = syncing(index, feed(), { blocklists: listing([list]) });

        failing = true;
        await sync.poll();
        expect(sync.complete).toBe(true);
        expect(index.publication(first)).toMatchObject({ state: 'published' });

        // Retried at each poll, though the list has not changed, and logged once.
        reads.length = 0;
        await sync.poll();
        await sync.poll();
        expect(reads).toStrictEqual([list, list]);
        expect(logged).toStrictEqual([`block list ${list} cannot be read: Error: the Gatekeeper is restarting`]);

        failing = false;
        await sync.poll();
        expect(index.publication(first)).toBeUndefined();
        expect(logged.at(-1)).toBe(`block list ${list}: 1 members`);

        reads.length = 0;
        await sync.poll();
        expect(reads).toStrictEqual([]);
    }, 60_000);

    it('blocks nothing with a DID that is not a group, and logs it', async () => {
        const first = await post('First.');
        await anchor(200);
        const index = new MemeplexIndex();

        await syncing(index, feed(), { blocklists: listing([first]) }).poll();

        expect(index.publication(first)).toMatchObject({ state: 'published' });
        expect(logged).toStrictEqual([`block list ${first} cannot be read: it is not a group`]);
    }, 60_000);

    it('reads a group in the form older Keymasters wrote', async () => {
        const first = await post('First.');
        await anchor(200);
        const list = await user.createAsset({ group: { name: 'blocked', members: [first] } }, { registry: 'hyperswarm' });
        const index = new MemeplexIndex();

        await syncing(index, feed(), { blocklists: listing([list]) }).poll();

        expect(index.publication(first)).toBeUndefined();
    }, 60_000);

    it('answers 404 for a blocked publication over HTTP', async () => {
        const first = await post('First.');
        await anchor(200);
        const list = await user.createGroup('blocked', { registry: 'hyperswarm' });
        await user.addGroupMember(list, first);
        const index = new MemeplexIndex();

        await syncing(index, feed(), { blocklists: listing([list]) }).poll();

        const app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version: { version: '1', commit: 'x' } });
        const version = (await gatekeeper.resolveDID(first)).didDocumentMetadata!.versionId!;

        expect((await request(app).get(`/api/v1/publications/${first}`)).status).toBe(404);
        expect((await request(app).get(`/api/v1/publications/${first}`).query({ versionId: version })).status).toBe(404);
        expect((await request(app).get('/api/v1/timeline').query({ author: userDid })).body).toStrictEqual({ total: 0, publications: [] });
    }, 60_000);
});

describe('the HTTP views', () => {
    const version = { version: '1.2.3', commit: 'abcdef0' };

    async function serving(ready = true) {
        const index = new MemeplexIndex();
        const first = await post('First.');
        await anchor(200);
        await syncing(index).poll();

        const reply = await client.createAsset({
            memeplex: { v: 1, kind: 'reply', author: userDid, grant, target: first, targetVersion: index.publication(first)!.versions[0].opid, text: 'Reply.' },
        }, { registry: REGISTRY });
        const rating = await client.createAsset({
            memeplex: { v: 1, kind: 'rating', author: userDid, grant, target: first, targetVersion: index.publication(first)!.versions[0].opid, rating: 4, min: 1, max: 5 },
        }, { registry: REGISTRY });
        const tag = await client.createAsset({
            memeplex: { v: 1, kind: 'tag', author: userDid, grant, target: first, targetVersion: index.publication(first)!.versions[0].opid, tag: 'archon' },
        }, { registry: REGISTRY });
        await anchor(300);
        await syncing(index).rebuild();

        const status = () => ({ ready, ...index.size });

        return { app: createIndexerApp({ index, status, version }), first, reply, rating, tag };
    }

    it('answers readiness, version and status', async () => {
        const { app } = await serving();

        expect((await request(app).get('/api/v1/ready')).body).toBe(true);
        expect((await request(app).get('/api/v1/version')).body).toStrictEqual(version);
        expect((await request(app).get('/api/v1/status')).body).toStrictEqual({ ready: true, dids: 5, publications: 4 });
    }, 60_000);

    it('serves a publication, and 404 for a DID with none', async () => {
        const { app, first } = await serving();
        const found = await request(app).get(`/api/v1/publications/${first}`);

        expect(found.status).toBe(200);
        expect(found.body).toMatchObject({ state: 'published', did: first, memeplex: { text: 'First.' } });
        expect((await request(app).get(`/api/v1/publications/${grant}`)).status).toBe(404);

        // The object as it was at a version, and no other in place of one that is not there.
        const version = found.body.versions[0].opid;
        const at = await request(app).get(`/api/v1/publications/${first}`).query({ versionId: version });

        expect(at.status).toBe(200);
        expect(at.body).toMatchObject({ did: first, current: 0 });
        const gone = await request(app).get(`/api/v1/publications/${first}`).query({ versionId: 'bafyreinotinthehistory' });
        expect(gone.status).toBe(404);
        expect(gone.body.reason).toBe('no-revision');
        expect((await request(app).get('/api/v1/publications/did:cid:nothing').query({ versionId: version })).body.reason).toBe('no-publication');
        expect((await request(app).get('/api/v1/publications/did:cid:nothing')).status).toBe(404);
    }, 60_000);

    it('serves a continued publication by any of its DIDs, with its objects, and any of their versions', async () => {
        const { app, first, reply } = await serving();
        const index = new MemeplexIndex();
        const firstVersion = (await gatekeeper.resolveVersions([first]))[0][0].didDocumentMetadata!.versionId!;
        const continues = { continues: first, continuesVersion: firstVersion };
        // Continued under the author's own key, and again, later, which does not count.
        const continued = await user.createAsset({ memeplex: { v: 1, kind: 'post', author: userDid, text: 'First, continued.', ...continues } }, { registry: REGISTRY });
        await anchor(400);
        const later = await user.createAsset({ memeplex: { v: 1, kind: 'post', author: userDid, text: 'Too late.', ...continues } }, { registry: REGISTRY });
        await anchor(500);
        await syncing(index).poll();

        const served = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version });

        for (const did of [first, continued]) {
            const found = await request(served).get(`/api/v1/publications/${did}`);

            expect(found.status).toBe(200);
            expect(found.body).toMatchObject({ state: 'published', did: first, head: continued, chain: [first, continued], memeplex: { text: 'First, continued.' } });
            expect((await request(served).get(`/api/v1/publications/${did}`).query({ versionId: firstVersion })).body)
                .toMatchObject({ did: first, current: 0, memeplex: { text: 'First.' } });
            expect((await request(served).get(`/api/v1/threads/${did}`)).body.map((each: { publication: { did: string } }) => each.publication.did)).toStrictEqual([reply]);
        }

        const missing = await request(served).get(`/api/v1/publications/${later}`);

        expect(missing.status).toBe(404);
        expect(missing.body).toStrictEqual({ error: 'no attributed publication', reason: 'no-publication', continuation: 'not-successor' });
        expect((await request(served).get('/api/v1/timeline').query({ author: userDid })).body.publications.map((each: { did: string }) => each.did))
            .toStrictEqual([reply, first]);
        // The app served before the continuation knows nothing of it.
        expect((await request(app).get(`/api/v1/publications/${continued}`)).status).toBe(404);
    }, 60_000);

    it('serves a timeline in pages', async () => {
        const { app, first, reply } = await serving();
        const all = await request(app).get('/api/v1/timeline').query({ author: userDid });

        expect(all.body.total).toBe(2);
        expect(all.body.publications.map((each: { did: string }) => each.did)).toStrictEqual([reply, first]);

        const page = await request(app).get('/api/v1/timeline').query({ author: [userDid, clientDid], limit: 1, offset: 1 });
        expect(page.body).toMatchObject({ total: 2, publications: [{ did: first }] });

        // By kind: an author's posts without the replies, and the replies alone.
        const posts = await request(app).get('/api/v1/timeline').query({ author: userDid, kind: ['post', 'paper'] });
        expect(posts.body).toMatchObject({ total: 1, publications: [{ did: first }] });
        const replies = await request(app).get('/api/v1/timeline').query({ author: userDid, kind: 'reply' });
        expect(replies.body).toMatchObject({ total: 1, publications: [{ did: reply }] });
    }, 60_000);

    // An article is a post with a title, and a timeline tells the two apart by it.
    it('gives an author\'s articles apart from their other posts', async () => {
        const index = new MemeplexIndex();
        const note = await post('A note.');
        const article = await post('An article\'s text.', { title: 'A title' });
        const blank = await post('A title of spaces is none.', { title: '   ' });

        await anchor(200);
        await syncing(index).rebuild();

        const app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version });
        const listed = async (query: Record<string, unknown>) =>
            (await request(app).get('/api/v1/timeline').query({ author: userDid, ...query })).body.publications.map((each: { did: string }) => each.did).sort();

        expect(await listed({ kind: 'post', titled: true })).toStrictEqual([article]);
        expect(await listed({ kind: 'post', titled: false })).toStrictEqual([blank, note].sort());
        expect(await listed({ kind: 'post' })).toStrictEqual([article, blank, note].sort());
        // It is of posts alone: nothing else is left out for having a title or none.
        expect(await listed({ titled: true })).toStrictEqual([article]);
        expect((await request(app).get('/api/v1/timeline').query({ author: userDid, kind: 'post', titled: true })).body.total).toBe(1);
    }, 60_000);

    it('gives an article its preview once its body is read, on a GET and its POST twin alike', async () => {
        const index = new MemeplexIndex();
        const image = `b${'a'.repeat(40)}`;
        const body = `# Which Way Is Up\n\nThe *first* paragraph.\n\n![A figure](v:${image})`;
        const cid = await gatekeeper.addText(body);
        const article = await client.createAsset({
            memeplex: { v: 1, kind: 'post', author: userDid, grant, title: 'Which Way Is Up', content: { cid, type: 'text/markdown', bytes: body.length } },
        }, { registry: REGISTRY });

        await anchor(200);
        await syncing(index).rebuild();

        const app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version });
        const listed = async () => (await request(app).get('/api/v1/timeline').query({ author: userDid })).body.publications[0];

        // Nothing until the body is read.
        expect(await listed()).not.toHaveProperty('preview');
        index.setBody(cid, body);

        const preview = { excerpt: 'The first paragraph.', image: { version: image, words: 'A figure' } };

        expect(await listed()).toMatchObject({ did: article, preview });
        expect((await request(app).post('/api/v1/timeline').send({ authors: [userDid] })).body.publications[0]).toMatchObject({ preview });
        expect((await request(app).get(`/api/v1/publications/${article}`)).body).toMatchObject({ preview });
        expect((await request(app).get('/api/v1/search').query({ q: 'paragraph' })).body.publications[0]).toMatchObject({ preview });
    }, 60_000);

    it.each([
        ['no author', {}],
        ['a limit of zero', { author: 'did:cid:a', limit: 0 }],
        ['a limit too large', { author: 'did:cid:a', limit: 501 }],
        ['a limit that is not a number', { author: 'did:cid:a', limit: 'ten' }],
        ['a negative offset', { author: 'did:cid:a', offset: -1 }],
        ['a kind a timeline does not hold', { author: 'did:cid:a', kind: ['post', 'rating'] }],
        ['a kind that is empty', { author: 'did:cid:a', kind: '' }],
        ['a titled that is neither true nor false', { author: 'did:cid:a', titled: 'yes' }],
    ])('refuses a timeline with %s', async (_name, query) => {
        const { app } = await serving();

        expect((await request(app).get('/api/v1/timeline').query(query)).status).toBe(400);
    }, 60_000);

    it('serves what others did to an author\'s objects, in pages and by kind', async () => {
        const { app, first } = await serving();
        const bob = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: 'bob' });
        await bob.loadOrCreateWallet();
        const bobDid = await bob.createId('bob', { registry: 'hyperswarm' });
        const bobGrant = await bob.createAsset({ memeplexGrant: { v: 1, client: clientDid } }, { registry: REGISTRY });
        await anchor(400);

        const targetVersion = (await request(app).get(`/api/v1/publications/${first}`)).body.versions[0].opid;
        const respond = (more: Record<string, unknown>) =>
            client.createAsset({ memeplex: { v: 1, author: bobDid, grant: bobGrant, target: first, targetVersion, ...more } }, { registry: REGISTRY });
        const reply = await respond({ kind: 'reply', text: 'From Bob.' });
        await anchor(500);
        const tag = await respond({ kind: 'tag', tag: 'archon' });
        await anchor(600);

        const index = new MemeplexIndex();
        await syncing(index).rebuild();
        const served = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version });
        const activity = (query: Record<string, unknown>) => request(served).get('/api/v1/activity').query({ author: userDid, ...query });

        expect((await activity({})).body).toMatchObject({ total: 2, publications: [{ did: tag }, { did: reply }] });
        expect((await activity({ limit: 1, offset: 1 })).body).toMatchObject({ total: 2, publications: [{ did: reply }] });
        expect((await activity({ kind: 'reply' })).body).toMatchObject({ total: 1, publications: [{ did: reply }] });
        expect((await activity({ kind: ['tag', 'rating'] })).body).toMatchObject({ total: 1, publications: [{ did: tag }] });
        expect((await request(served).get('/api/v1/activity').query({ author: bobDid })).body).toStrictEqual({ total: 0, publications: [] });
    }, 60_000);

    it.each([
        ['no author', {}],
        ['two authors', { author: ['did:cid:a', 'did:cid:b'] }],
        ['an unknown kind', { author: 'did:cid:a', kind: ['reply', 'grant'] }],
        ['a limit of zero', { author: 'did:cid:a', limit: 0 }],
    ])('refuses an activity request with %s', async (_name, query) => {
        const index = new MemeplexIndex();
        const app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version });

        expect((await request(app).get('/api/v1/activity').query(query)).status).toBe(400);
    });

    it('serves an author\'s feeds, newest first, in pages, without the withdrawn or the blocked', async () => {
        const content = { cid: 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy', type: 'application/json', bytes: 120 };
        const feed = (title: string) =>
            client.createAsset({ memeplex: { v: 1, kind: 'feed', author: userDid, grant, title, content } }, { registry: REGISTRY });
        const older = await feed('Older');
        await anchor(200);
        const newer = await feed('Newer');
        const withdrawn = await feed('Withdrawn');
        await anchor(300);
        await client.revokeDID(withdrawn);
        await anchor(400);

        const index = new MemeplexIndex();
        await syncing(index).rebuild();
        const app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version });
        const feeds = (query: Record<string, unknown>) => request(app).get('/api/v1/feeds').query({ author: userDid, ...query });

        expect((await feeds({})).body).toMatchObject({ total: 2, publications: [{ did: newer }, { did: older }] });
        expect((await feeds({ limit: 1, offset: 1 })).body).toMatchObject({ total: 2, publications: [{ did: older }] });
        expect((await request(app).get('/api/v1/feeds').query({ author: clientDid })).body).toStrictEqual({ total: 0, publications: [] });
        // A feed is served as a publication like any object, and is in no timeline.
        expect((await request(app).get(`/api/v1/publications/${newer}`)).body)
            .toMatchObject({ state: 'published', did: newer, memeplex: { kind: 'feed', title: 'Newer', content } });
        expect((await request(app).get(`/api/v1/publications/${withdrawn}`)).body).toMatchObject({ state: 'withdrawn' });
        expect((await request(app).get('/api/v1/timeline').query({ author: userDid })).body).toStrictEqual({ total: 0, publications: [] });

        index.setBlocked([older]);
        expect((await feeds({})).body).toMatchObject({ total: 1, publications: [{ did: newer }] });
        index.setBlocked([userDid]);
        expect((await feeds({})).body).toStrictEqual({ total: 0, publications: [] });
    }, 60_000);

    it.each([
        ['no author', {}],
        ['two authors', { author: ['did:cid:a', 'did:cid:b'] }],
        ['a limit of zero', { author: 'did:cid:a', limit: 0 }],
        ['a limit too large', { author: 'did:cid:a', limit: 501 }],
        ['a negative offset', { author: 'did:cid:a', offset: -1 }],
    ])('refuses a feeds request with %s', async (_name, query) => {
        const index = new MemeplexIndex();
        const app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version });

        expect((await request(app).get('/api/v1/feeds').query(query)).status).toBe(400);
    });

    // A grant's data names its client and not its user, so a client finds a
    // user's grants to other clients here.
    it('serves the grants a user created, to any client, whatever has become of them, and follows a deletion', async () => {
        const other = 'did:cid:bagaaieraotherclient';
        const second = await user.createAsset({ memeplexGrant: { v: 1, client: other } }, { registry: REGISTRY });
        const waiting = await user.createAsset({ memeplexGrant: { v: 1, client: other, expiresAt: '2099-01-01T00:00:00Z' } }, { registry: REGISTRY });
        const index = new MemeplexIndex();
        const sync = syncing(index);

        await anchor(200);
        await client.createAsset({ memeplexGrant: { v: 1, client: other } }, { registry: REGISTRY });
        await sync.rebuild();

        const app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version });
        const grantsOf = async (of: string) => (await request(app).get('/api/v1/grants').query({ user: of })).body;
        const listed = await grantsOf(userDid);

        expect(listed.map((each: { did: string }) => each.did)).toStrictEqual([grant, second, waiting].sort());
        expect(listed.find((each: { did: string }) => each.did === second).grant).toMatchObject({ status: 'valid', user: userDid, client: other, registry: REGISTRY });
        // The client's own grant is pending, and is the client's, not the user's.
        expect((await grantsOf(clientDid))[0].grant).toMatchObject({ status: 'pending', user: clientDid, client: other });

        expect(await user.revokeDID(second)).toBe(true);
        await anchor(300);
        await sync.poll();
        expect((await grantsOf(userDid)).find((each: { did: string }) => each.did === second).grant.ended).toMatchObject({ block: 300 });

        expect(await grantsOf('did:cid:bagaaieranobody')).toStrictEqual([]);
        for (const query of [{}, { user: 'alice' }, { user: [userDid, clientDid] }]) {
            expect((await request(app).get('/api/v1/grants').query(query)).status).toBe(400);
        }
    }, 60_000);

    it('serves the responses to an object', async () => {
        const { app, first, reply, rating } = await serving();

        expect((await request(app).get(`/api/v1/threads/${first}`)).body).toMatchObject([{ depth: 1, publication: { did: reply } }]);
        expect((await request(app).get(`/api/v1/ratings/${first}`)).body).toMatchObject({ mean: 0.75, ratings: [{ did: rating }] });
        expect((await request(app).get(`/api/v1/tags/${first}`)).body).toStrictEqual([{
            tag: 'archon',
            authors: [userDid],
            // The object that applies the tag, for its author to withdraw.
            applied: [{ did: expect.stringMatching(/^did:/), author: userDid, grant: expect.stringMatching(/^did:/), version: expect.any(String) }],
        }]);
        expect((await request(app).get(`/api/v1/boosts/${first}`)).body).toStrictEqual([]);
        expect((await request(app).get(`/api/v1/coauthors/${first}`)).body).toStrictEqual([]);
        expect((await request(app).get('/api/v1/threads/did:cid:nothing')).body).toStrictEqual([]);
    }, 60_000);

    it('labels every publication it returns with the word tags of the labellers named', async () => {
        const { app, first, reply } = await serving();
        const labellers = `did:cid:someone-else,${userDid}`;
        const archon = [{ tag: 'archon', author: userDid }];
        const version = (await request(app).get(`/api/v1/publications/${first}`)).body.versions[0].opid;

        expect((await request(app).get(`/api/v1/publications/${first}`).query({ labellers })).body.labels).toStrictEqual(archon);
        expect((await request(app).get(`/api/v1/publications/${first}`).query({ labellers, versionId: version })).body.labels).toStrictEqual(archon);
        expect((await request(app).get('/api/v1/timeline').query({ author: userDid, labellers })).body.publications
            .map((each: { did: string; labels: unknown }) => [each.did, each.labels])).toStrictEqual([[reply, []], [first, archon]]);
        expect((await request(app).get(`/api/v1/threads/${first}`).query({ labellers })).body)
            .toMatchObject([{ depth: 1, publication: { did: reply, labels: [] } }]);
        expect((await request(app).get('/api/v1/publications/' + first).query({ labellers: 'did:cid:someone-else' })).body.labels).toStrictEqual([]);
    }, 60_000);

    it('answers exactly as before when no lists are named', async () => {
        const { app, first } = await serving();
        const index = new MemeplexIndex();

        await syncing(index).rebuild();
        const version = index.publication(first)!.versions[0].opid!;

        for (const [path, query, expected] of [
            [`/api/v1/publications/${first}`, {}, { ...index.publication(first), related: [], publishedIn: [] }],
            [`/api/v1/publications/${first}`, { versionId: version }, { ...index.revision(first, version) as object, related: [], publishedIn: [] }],
            ['/api/v1/timeline', { author: userDid }, { total: 2, publications: index.timeline([userDid]) }],
            ['/api/v1/activity', { author: userDid }, { total: 0, publications: [] }],
            [`/api/v1/threads/${first}`, {}, index.thread(first)],
            [`/api/v1/boosts/${first}`, {}, index.boosts(first)],
            [`/api/v1/ratings/${first}`, {}, index.ratings(first)],
            [`/api/v1/tags/${first}`, {}, [...index.tags(first)].map(([tag, authors]) => ({ tag, authors, applied: index.applied(first).map(each => ({
                did: each.did, author: each.memeplex!.author, grant: each.memeplex!.grant, version: each.memeplex!.targetVersion,
            })) }))],
            [`/api/v1/coauthors/${first}`, {}, index.coauthors(first)],
        ] as [string, Record<string, string>, unknown][]) {
            const answer = await request(app).get(path).query(query);

            expect(answer.text).toBe(JSON.stringify(expected));
        }
    }, 60_000);

    it.each([
        ['empty', ''],
        ['not a DID', 'someone'],
        ['with an empty entry', 'did:cid:a,,did:cid:b'],
        ['given twice', ['did:cid:a', 'did:cid:b']],
        ['too long', Array.from({ length: 1001 }, (_, at) => `did:x:${at}`).join(',')],
    ])('refuses labellers that are %s', async (_name, labellers) => {
        const index = new MemeplexIndex();
        const app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version });

        for (const [path, query] of [
            ['/api/v1/publications/did:cid:a', {}],
            ['/api/v1/timeline', { author: 'did:cid:a' }],
            ['/api/v1/activity', { author: 'did:cid:a' }],
            ['/api/v1/threads/did:cid:a', {}],
        ] as [string, Record<string, string>][]) {
            expect((await request(app).get(path).query({ ...query, labellers })).status).toBe(400);
        }
    });

    it.each([
        ['hides', 'empty', ''],
        ['hides', 'not a DID', 'someone'],
        ['hides', 'given twice', ['did:cid:a', 'did:cid:b']],
        ['hides', 'too long', Array.from({ length: 1001 }, (_, at) => `did:x:${at}`).join(',')],
        ['hideLabels', 'empty', ''],
        ['hideLabels', 'with an empty entry', 'spam,,nsfw'],
        ['hideLabels', 'given twice', ['spam', 'nsfw']],
        ['hideLabels', 'too long', Array.from({ length: 101 }, (_, at) => `label${at}`).join(',')],
    ])('refuses %s that are %s', async (list, _name, value) => {
        const index = new MemeplexIndex();
        const app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version });
        const paths: [string, Record<string, string>][] = [
            ['/api/v1/publications/did:cid:a', {}],
            ['/api/v1/timeline', { author: 'did:cid:a' }],
            ['/api/v1/activity', { author: 'did:cid:a' }],
            ['/api/v1/threads/did:cid:a', {}],
        ];

        // Only `hides` applies to boosts, ratings and tags.
        if (list === 'hides') {
            paths.push(['/api/v1/boosts/did:cid:a', {}], ['/api/v1/ratings/did:cid:a', {}], ['/api/v1/tags/did:cid:a', {}]);
        }
        for (const [path, query] of paths) {
            expect([path, (await request(app).get(path).query({ ...query, labellers: 'did:cid:l', [list]: value })).status]).toStrictEqual([path, 400]);
        }
    });

    it.each([
        ['a body that is not an object', '[1]'],
        ['authors that are not a list', '{"authors":"did:cid:a"}'],
        ['hides that are not DIDs', '{"authors":["did:cid:a"],"hides":["someone"]}'],
        ['hides that are not a list', '{"authors":["did:cid:a"],"hides":"did:cid:b"}'],
        ['an empty hiding label', '{"authors":["did:cid:a"],"labellers":["did:cid:l"],"hideLabels":[""]}'],
        ['labellers that are not DIDs', '{"authors":["did:cid:a"],"labellers":["x"]}'],
        ['a limit given as text that is not a number', '{"authors":["did:cid:a"],"limit":"ten"}'],
        ['a limit given as text that is a number', '{"authors":["did:cid:a"],"limit":"10"}'],
        ['an offset given as text that is a number', '{"authors":["did:cid:a"],"offset":"0"}'],
        ['a negative offset', '{"authors":["did:cid:a"],"offset":-1}'],
        ['a titled that is not a boolean', '{"authors":["did:cid:a"],"titled":"true!"}'],
        ['a kind that is not a list', '{"authors":["did:cid:a"],"kind":"post"}'],
        ['JSON that does not parse', '{"authors":'],
    ])('refuses a POST timeline with %s', async (_name, body) => {
        const index = new MemeplexIndex();
        const app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version });
        const answer = await request(app).post('/api/v1/timeline').set('content-type', 'application/json').send(body);

        expect(answer.status).toBe(400);
        expect(answer.body.error).toEqual(expect.any(String));
    });

    it('refuses a POST whose body is not JSON, and does not answer as if no lists were given', async () => {
        const index = new MemeplexIndex();
        const app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version });
        const lists = JSON.stringify({ hides: ['did:cid:b'] });

        for (const path of ['/api/v1/threads/did:cid:a', '/api/v1/boosts/did:cid:a', '/api/v1/timeline']) {
            const answer = await request(app).post(path).set('content-type', 'text/plain').send(lists);

            expect([path, answer.status]).toStrictEqual([path, 415]);
            expect(answer.body.error).toEqual(expect.any(String));
        }
    });

    it('refuses a POST for a publication with a versionId that is not a string', async () => {
        const index = new MemeplexIndex();
        const app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version });

        expect((await request(app).post('/api/v1/publications/did:cid:a').send({ versionId: 1 })).status).toBe(400);
    });

    it('answers no view until the index has read the whole feed', async () => {
        const { app, first } = await serving(false);

        expect((await request(app).get('/api/v1/ready')).body).toBe(false);
        expect((await request(app).get('/api/v1/status')).status).toBe(200);
        for (const path of [`/api/v1/publications/${first}`, `/api/v1/timeline?author=${userDid}`, `/api/v1/threads/${first}`]) {
            expect((await request(app).get(path)).status).toBe(503);
        }
    }, 60_000);
});

describe('the lists a read names', () => {
    const version = { version: '1.2.3', commit: 'abcdef0' };
    let app: ReturnType<typeof createIndexerApp>;
    let index: MemeplexIndex;
    let bobDid: string;
    let first: string, bobReply: string, underBob: string, ownReply: string, bobBoost: string, bobTag: string, bobRating: string, bobPost: string;

    // Alice's post, with Bob's reply, boost, word tag and rating on it, a post
    // of Bob's own, a later reply of Alice's to her post, and a reply of
    // Alice's under Bob's reply, each anchored in its own block.
    beforeEach(async () => {
        const bob = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: 'bob' });
        await bob.loadOrCreateWallet();
        bobDid = await bob.createId('bob', { registry: 'hyperswarm' });
        const bobGrant = await bob.createAsset({ memeplexGrant: { v: 1, client: clientDid } }, { registry: REGISTRY });

        first = await post('First.');
        await anchor(200);
        const targetVersion = (await gatekeeper.resolveDID(first)).didDocumentMetadata!.versionId!;
        const by = (author: string, authorGrant: string, more: Record<string, unknown>) =>
            client.createAsset({ memeplex: { v: 1, author, grant: authorGrant, ...more } }, { registry: REGISTRY });

        bobReply = await by(bobDid, bobGrant, { kind: 'reply', target: first, targetVersion, text: 'From Bob.' });
        bobBoost = await by(bobDid, bobGrant, { kind: 'post', target: first, targetVersion });
        bobTag = await by(bobDid, bobGrant, { kind: 'tag', target: first, targetVersion, tag: 'spam' });
        bobRating = await by(bobDid, bobGrant, { kind: 'rating', target: first, targetVersion, rating: 1, min: 0, max: 1 });
        bobPost = await by(bobDid, bobGrant, { kind: 'post', text: 'Bob\'s own.' });
        await anchor(300);
        ownReply = await by(userDid, grant, { kind: 'reply', target: first, targetVersion, text: 'From Alice.' });
        await anchor(350);
        const replyVersion = (await gatekeeper.resolveDID(bobReply)).didDocumentMetadata!.versionId!;
        underBob = await by(userDid, grant, { kind: 'reply', target: bobReply, targetVersion: replyVersion, text: 'Under Bob.' });
        await anchor(400);

        index = new MemeplexIndex();
        await syncing(index).rebuild();
        app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version });
    }, 60_000);

    const get = (path: string, query: Record<string, unknown> = {}) => request(app).get(`/api/v1${path}`).query(query);
    const send = (path: string, body: Record<string, unknown> = {}) => request(app).post(`/api/v1${path}`).send(body);
    const dids = (publications: { did: string }[]) => publications.map(each => each.did);

    it('leaves a hidden author out of every read', async () => {
        const hides = bobDid;

        expect((await get(`/publications/${bobReply}`, { hides })).status).toBe(404);
        const replyVersion = (await get(`/publications/${bobReply}`)).body.versions[0].opid;
        expect((await get(`/publications/${bobReply}`, { hides, versionId: replyVersion })).status).toBe(404);
        expect((await get(`/publications/${bobReply}`, { hides: 'did:cid:someone-else' })).status).toBe(200);

        expect(dids((await get('/timeline', { author: [userDid, bobDid] })).body.publications)).toContain(bobPost);
        expect((await get('/timeline', { author: [userDid, bobDid], hides })).body).toMatchObject({ total: 3 });
        expect(dids((await get('/timeline', { author: [userDid, bobDid], hides })).body.publications)).toStrictEqual([underBob, ownReply, first]);

        expect((await get('/activity', { author: userDid })).body.total).toBe(4);
        expect((await get('/activity', { author: userDid, hides })).body).toStrictEqual({ total: 0, publications: [] });

        // Bob's reply goes, and Alice's reply under it with it.
        expect((await get(`/threads/${first}`)).body.map((each: { publication: { did: string } }) => each.publication.did)).toStrictEqual([bobReply, underBob, ownReply]);
        expect((await get(`/threads/${first}`, { hides })).body.map((each: { publication: { did: string } }) => each.publication.did)).toStrictEqual([ownReply]);
        expect((await get(`/threads/${first}`, { hides: userDid })).body).toStrictEqual([]);

        expect(dids((await get(`/boosts/${first}`)).body)).toStrictEqual([bobBoost]);
        expect((await get(`/boosts/${first}`, { hides })).body).toStrictEqual([]);
        expect(dids((await get(`/ratings/${first}`)).body.ratings)).toStrictEqual([bobRating]);
        expect((await get(`/ratings/${first}`, { hides })).body).toStrictEqual({ ratings: [] });
        expect((await get(`/tags/${first}`)).body).toMatchObject([{ tag: 'spam', authors: [bobDid], applied: [{ did: bobTag }] }]);
        expect((await get(`/tags/${first}`, { hides })).body).toStrictEqual([]);
    }, 60_000);

    it('gives what was made of several objects in one read, as each view gives it, with how many replies each thread holds', async () => {
        for (const query of [{}, { hides: bobDid }]) {
            const each = async (did: string) => ({
                boosts: (await get(`/boosts/${did}`, query)).body,
                tags: (await get(`/tags/${did}`, query)).body,
                replies: (await get(`/threads/${did}`, query)).body.length,
            });
            const answer = await get('/responses', { ...query, did: [first, bobPost, first, 'did:cid:nothing'] });

            expect(answer.status).toBe(200);
            expect(answer.body).toStrictEqual({ [first]: await each(first), [bobPost]: await each(bobPost), 'did:cid:nothing': { boosts: [], tags: [], replies: 0 } });
        }
        // Bob's reply, Alice's under it, and Alice's own.
        expect((await get('/responses', { did: first })).body[first].replies).toBe(3);
        expect((await get('/responses', { did: first, hides: bobDid })).body[first].replies).toBe(1);

        for (const query of [{}, { did: 'someone' }, { did: Array.from({ length: 101 }, (_, at) => `did:cid:x${at}`) }, { did: first, hides: 'someone' }]) {
            expect((await get('/responses', query)).status).toBe(400);
        }
        expect((await send('/responses', { dids: 'did:cid:a' })).status).toBe(400);
    }, 60_000);

    it('gives several objects at versions in one read, each as /publications/:did with that versionId and the same lists gives it', async () => {
        const replyVersion = (await get(`/publications/${bobReply}`)).body.versions[0].opid;
        const firstVersion = (await get(`/publications/${first}`)).body.versions[0].opid;
        const asked: [string, string][] = [[bobReply, replyVersion], [first, firstVersion], [bobReply, 'bafyreinotinthehistory'], ['did:cid:nothing', firstVersion], [bobReply, replyVersion]];

        for (const lists of [{}, { hides: bobDid }, { labellers: bobDid, hideLabels: 'spam' }]) {
            const answer = await get('/revisions', { ...lists, did: asked.map(([did]) => did), versionId: asked.map(([, version]) => version) });

            expect(answer.status).toBe(200);
            expect(answer.body).toStrictEqual(await Promise.all(asked.map(async ([did, versionId]) => {
                const single = await get(`/publications/${did}`, { ...lists, versionId });

                return { did, versionId, status: single.status, body: single.body };
            })));
        }
        // A hidden author's reply is not given, as the single read does not give it.
        expect((await get('/revisions', { did: bobReply, versionId: replyVersion, hides: bobDid })).body[0]).toMatchObject({ status: 404, body: { reason: 'no-publication' } });

        index.setBlocked([bobReply]);
        expect((await get('/revisions', { did: bobReply, versionId: replyVersion })).body[0]).toMatchObject({ status: 404, body: { reason: 'no-publication' } });
        index.setBlocked([]);

        const many = Array.from({ length: MAX_REVISIONS + 1 }, (_, at) => `did:cid:x${at}`);

        for (const query of [
            {}, { did: first }, { versionId: firstVersion }, { did: [first, bobReply], versionId: firstVersion }, { did: 'someone', versionId: firstVersion },
            { did: first, versionId: '' }, { did: many, versionId: many.map(() => firstVersion) }, { did: first, versionId: firstVersion, hides: 'someone' },
        ]) {
            expect([query, (await get('/revisions', query)).status]).toStrictEqual([query, 400]);
        }
        expect((await get('/revisions', { did: many.slice(1), versionId: many.slice(1).map(() => firstVersion) })).status).toBe(200);
        expect((await send('/revisions', { dids: [first], versions: firstVersion })).status).toBe(400);
    }, 60_000);

    it('marks each label whose tag is a hiding label, on every labelled read', async () => {
        const labellers = bobDid;
        const marked = [{ tag: 'spam', author: bobDid, hides: true }];
        const plain = [{ tag: 'spam', author: bobDid }];
        const labelsOf = (publications: { did: string; labels: unknown }[]) => publications.find(each => each.did === first)!.labels;

        expect((await get(`/publications/${first}`, { labellers, hideLabels: 'spam,nsfw' })).body.labels).toStrictEqual(marked);
        expect((await get(`/publications/${first}`, { labellers, hideLabels: 'nsfw' })).body.labels).toStrictEqual(plain);
        expect((await get(`/publications/${first}`, { labellers })).body.labels).toStrictEqual(plain);
        expect(labelsOf((await get('/timeline', { author: userDid, labellers, hideLabels: 'spam' })).body.publications)).toStrictEqual(marked);
        // A hidden labeller's labels are not counted.
        expect(labelsOf((await get('/timeline', { author: userDid, labellers, hideLabels: 'spam', hides: bobDid })).body.publications)).toStrictEqual([]);
        // Without labellers there are no labels to mark.
        expect('labels' in (await get(`/publications/${first}`, { hideLabels: 'spam' })).body).toBe(false);
    }, 60_000);

    it('applies the site\'s block lists before the lists a read names', async () => {
        index.setBlocked([bobReply]);

        expect((await get(`/threads/${first}`, { hides: 'did:cid:someone-else' })).body.map((each: { publication: { did: string } }) => each.publication.did)).toStrictEqual([ownReply]);
        expect((await send(`/threads/${first}`, { hides: [] })).body.map((each: { publication: { did: string } }) => each.publication.did)).toStrictEqual([ownReply]);
        expect((await get(`/publications/${bobReply}`)).status).toBe(404);
        expect((await send('/timeline', { authors: [bobDid] })).body.total).toBe(2);
        expect((await send('/timeline', { authors: [bobDid], hides: [bobDid] })).body.total).toBe(0);
    }, 60_000);

    it('gives the same answer to the lists in a POST body as in the query', async () => {
        const replyVersion = (await get(`/publications/${bobReply}`)).body.versions[0].opid;
        const cases: [string, Record<string, unknown>, Record<string, unknown>][] = [
            [`/publications/${first}`, {}, {}],
            [`/publications/${first}`, { labellers: `${bobDid},${userDid}`, hideLabels: 'spam,nsfw' }, { labellers: [bobDid, userDid], hideLabels: ['spam', 'nsfw'] }],
            [`/publications/${bobReply}`, { versionId: replyVersion }, { versionId: replyVersion }],
            [`/publications/${bobReply}`, { versionId: replyVersion, hides: bobDid }, { versionId: replyVersion, hides: [bobDid] }],
            [`/publications/${bobReply}`, { versionId: 'bafyreinotinthehistory' }, { versionId: 'bafyreinotinthehistory' }],
            ['/timeline', { author: [userDid, bobDid] }, { authors: [userDid, bobDid] }],
            ['/timeline', { author: [userDid, bobDid], hides: bobDid, labellers: bobDid, hideLabels: 'spam' },
                { authors: [userDid, bobDid], hides: [bobDid], labellers: [bobDid], hideLabels: ['spam'] }],
            ['/timeline', { author: [userDid, bobDid], kind: ['post'], titled: 'false', limit: '1', offset: '1' },
                { authors: [userDid, bobDid], kind: ['post'], titled: false, limit: 1, offset: 1 }],
            ['/timeline', {}, {}],
            ['/activity', { author: userDid, kind: ['reply', 'tag'], limit: '2' }, { authors: [userDid], kind: ['reply', 'tag'], limit: 2 }],
            ['/activity', { author: userDid, hides: bobDid }, { authors: [userDid], hides: [bobDid] }],
            ['/activity', { author: [userDid, bobDid] }, { authors: [userDid, bobDid] }],
            [`/threads/${first}`, { labellers: bobDid, hides: bobDid }, { labellers: [bobDid], hides: [bobDid] }],
            [`/threads/${first}`, {}, {}],
            [`/boosts/${first}`, { hides: bobDid }, { hides: [bobDid] }],
            [`/boosts/${first}`, {}, {}],
            [`/ratings/${first}`, { hides: bobDid }, { hides: [bobDid] }],
            [`/ratings/${first}`, {}, {}],
            [`/tags/${first}`, { hides: bobDid }, { hides: [bobDid] }],
            [`/tags/${first}`, {}, {}],
            ['/responses', { did: [first, bobPost] }, { dids: [first, bobPost] }],
            ['/responses', { did: first, hides: bobDid }, { dids: [first], hides: [bobDid] }],
            ['/responses', {}, {}],
            ['/revisions', { did: [bobReply, first], versionId: [replyVersion, 'bafyreinotinthehistory'] }, { dids: [bobReply, first], versions: [replyVersion, 'bafyreinotinthehistory'] }],
            ['/revisions', { did: bobReply, versionId: replyVersion, hides: bobDid, labellers: bobDid, hideLabels: 'spam' },
                { dids: [bobReply], versions: [replyVersion], hides: [bobDid], labellers: [bobDid], hideLabels: ['spam'] }],
            ['/revisions', { did: [bobReply, first], versionId: replyVersion }, { dids: [bobReply, first], versions: [replyVersion] }],
            ['/revisions', {}, {}],
        ];

        for (const [path, query, body] of cases) {
            const [byQuery, byBody] = [await get(path, query), await send(path, body)];

            expect([path, body, byBody.status, byBody.text]).toStrictEqual([path, body, byQuery.status, byQuery.text]);
        }
    }, 60_000);

    it('takes lists of several thousand entries in a POST body', async () => {
        const many = [...Array.from({ length: 5000 }, (_, at) => `did:cid:follow${at}`), userDid, bobDid];
        const hides = Array.from({ length: 5000 }, (_, at) => `did:cid:hidden${at}`);
        const answer = await send('/timeline', { authors: many, hides: [...hides, bobDid], labellers: many, hideLabels: ['spam'] });

        expect(answer.status).toBe(200);
        expect(dids(answer.body.publications)).toStrictEqual([underBob, ownReply, first]);
    }, 60_000);
});

describe('relations', () => {
    const version = { version: '1.2.3', commit: 'abcdef0' };
    let app: ReturnType<typeof createIndexerApp>;
    let index: MemeplexIndex;
    let bobDid: string;
    let first: string, firstVersion: string, translation: string, correction: string, part: string, edited: string, withdrawn: string;

    // Alice's post, which her translation, her chapter and Bob's correction
    // state a relation to; a post of hers whose relation an edit removes; and
    // one she withdraws.
    beforeEach(async () => {
        const bob = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: 'bob' });
        await bob.loadOrCreateWallet();
        bobDid = await bob.createId('bob', { registry: 'hyperswarm' });
        const bobGrant = await bob.createAsset({ memeplexGrant: { v: 1, client: clientDid } }, { registry: REGISTRY });

        first = await post('First.');
        await anchor(200);
        firstVersion = (await gatekeeper.resolveDID(first)).didDocumentMetadata!.versionId!;
        const to = (relation: string) => ({ relation, target: first, targetVersion: firstVersion });

        translation = await post('Premier.', { relations: [to('translation-of')] });
        await anchor(300);
        correction = await client.createAsset({
            memeplex: { v: 1, kind: 'post', author: bobDid, grant: bobGrant, text: 'A correction.', relations: [to('corrects')] },
        }, { registry: REGISTRY });
        await anchor(400);
        part = await post('A chapter.', { relations: [to('part-of'), to('uses')] });
        edited = await post('Uses it, for now.', { relations: [to('uses')] });
        withdrawn = await post('Retracts it.', { relations: [to('retracts')] });
        await anchor(500);
        await client.updateDID(edited, { didDocumentData: { memeplex: { v: 1, kind: 'post', author: userDid, grant, text: 'Uses nothing.' } } });
        await client.revokeDID(withdrawn);
        await anchor(600);

        index = new MemeplexIndex();
        await syncing(index).rebuild();
        app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version });
    }, 60_000);

    const get = (path: string, query: Record<string, unknown> = {}) => request(app).get(`/api/v1${path}`).query(query);
    const send = (path: string, body: Record<string, unknown> = {}) => request(app).post(`/api/v1${path}`).send(body);
    const listed = (body: { total: number; publications: { did: string; stated: unknown }[] }) =>
        [body.total, body.publications.map(each => [each.did, each.stated])];

    it('shows on a publication the relations its own author stated about it, newest first', async () => {
        const related = [
            { relation: 'part-of', did: part, targetVersion: firstVersion },
            { relation: 'uses', did: part, targetVersion: firstVersion },
            { relation: 'translation-of', did: translation, targetVersion: firstVersion },
        ];

        expect((await get(`/publications/${first}`)).body.related).toStrictEqual(related);
        expect((await get(`/publications/${first}`, { versionId: firstVersion })).body.related).toStrictEqual(related);
        expect((await get(`/publications/${translation}`)).body).toMatchObject({ related: [], memeplex: { relations: [{ relation: 'translation-of', target: first }] } });
        // Without the statements of a hidden or blocked publication.
        expect((await get(`/publications/${first}`, { hides: 'did:cid:someone-else' })).body.related).toStrictEqual(related);
        index.setBlocked([part]);
        expect((await get(`/publications/${first}`)).body.related).toStrictEqual(related.slice(2));
    }, 60_000);

    it('lists everyone\'s statements under a publication, by relation and in pages', async () => {
        const all = (await get(`/relations/${first}`)).body;

        expect(listed(all)).toStrictEqual([3, [
            [part, [{ relation: 'part-of', targetVersion: firstVersion }, { relation: 'uses', targetVersion: firstVersion }]],
            [correction, [{ relation: 'corrects', targetVersion: firstVersion }]],
            [translation, [{ relation: 'translation-of', targetVersion: firstVersion }]],
        ]]);
        // Each as the publication it is.
        expect(all.publications[1]).toMatchObject({ state: 'published', did: correction, memeplex: { author: bobDid, text: 'A correction.' } });
        expect(listed((await get(`/relations/${first}`, { relation: 'corrects' })).body)).toStrictEqual([1, [[correction, [{ relation: 'corrects', targetVersion: firstVersion }]]]]);
        expect(listed((await get(`/relations/${first}`, { relation: 'uses' })).body)).toStrictEqual([1, [[part, [{ relation: 'uses', targetVersion: firstVersion }]]]]);
        expect(listed((await get(`/relations/${first}`, { relation: 'retracts' })).body)).toStrictEqual([0, []]);
        expect(listed((await get(`/relations/${first}`, { limit: '1', offset: '1' })).body)).toStrictEqual([3, [[correction, [{ relation: 'corrects', targetVersion: firstVersion }]]]]);
        expect(listed((await get(`/relations/${translation}`)).body)).toStrictEqual([0, []]);
    }, 60_000);

    it('leaves out a hidden or blocked author\'s statements, and labels with the labellers named', async () => {
        expect(listed((await get(`/relations/${first}`, { hides: bobDid })).body)[1]).toStrictEqual([
            [part, expect.any(Array)], [translation, expect.any(Array)],
        ]);
        expect((await get(`/relations/${first}`, { labellers: bobDid, hideLabels: 'spam' })).body.publications.map((each: { labels: unknown }) => each.labels))
            .toStrictEqual([[], [], []]);
        index.setBlocked([bobDid]);
        expect(listed((await get(`/relations/${first}`)).body)[0]).toBe(2);
        expect((await get(`/relations/${first}`, { hides: userDid })).body).toStrictEqual({ total: 0, publications: [] });
    }, 60_000);

    it.each([
        ['a relation it does not know', { relation: 'replaces' }],
        ['a relation given twice', { relation: ['uses', 'corrects'] }],
        ['a limit of 0', { limit: '0' }],
        ['hides that are not DIDs', { hides: 'someone' }],
        ['labellers that are not DIDs', { labellers: 'someone' }],
    ])('refuses %s', async (_name, query) => {
        expect((await get(`/relations/${first}`, query)).status).toBe(400);
    }, 60_000);

    it('gives the same answer to a POST as to a GET', async () => {
        const cases: [string, Record<string, unknown>, Record<string, unknown>][] = [
            [`/relations/${first}`, {}, {}],
            [`/relations/${first}`, { relation: 'uses', limit: '1', offset: '0' }, { relation: 'uses', limit: 1, offset: 0 }],
            [`/relations/${first}`, { hides: bobDid, labellers: bobDid, hideLabels: 'spam' }, { hides: [bobDid], labellers: [bobDid], hideLabels: ['spam'] }],
            [`/relations/${first}`, { relation: 'replaces' }, { relation: 'replaces' }],
            [`/publications/${first}`, { hides: bobDid }, { hides: [bobDid] }],
        ];

        for (const [path, query, body] of cases) {
            const [byQuery, byBody] = [await get(path, query), await send(path, body)];

            expect([path, body, byBody.status, byBody.text]).toStrictEqual([path, body, byQuery.status, byQuery.text]);
        }
        expect((await send(`/relations/${first}`, { relation: 3 })).status).toBe(400);
    }, 60_000);
});

describe('passages', () => {
    const version = { version: '1.2.3', commit: 'abcdef0' };
    let app: ReturnType<typeof createIndexerApp>;
    let bobDid: string;
    let first: string, reply: string, quote: string, rating: string, wholeTag: string, passageTag: string, disputed: string, empty: string;

    const passage = { start: 0, end: 22, exact: 'Every post on Memepool' };
    // A passage that does not hold in the post, which the indexer returns as
    // published, since it does not check passages against their targets.
    const elsewhere = { start: 26, end: 31, exact: 'a CID' };

    // Alice's post, and Bob's reply, quote post, rating and tags on passages of
    // it, with a tag of his on the whole post too.
    beforeEach(async () => {
        const bob = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: 'bob' });
        await bob.loadOrCreateWallet();
        bobDid = await bob.createId('bob', { registry: 'hyperswarm' });
        const bobGrant = await bob.createAsset({ memeplexGrant: { v: 1, client: clientDid } }, { registry: REGISTRY });

        first = await post('Every post on Memepool is a DID.');
        await anchor(200);
        const targetVersion = (await gatekeeper.resolveDID(first)).didDocumentMetadata!.versionId!;
        const by = (more: Record<string, unknown>) =>
            client.createAsset({ memeplex: { v: 1, author: bobDid, grant: bobGrant, target: first, targetVersion, ...more } }, { registry: REGISTRY });

        reply = await by({ kind: 'reply', text: 'Every one?', passage });
        quote = await by({ kind: 'post', text: 'This part.', passage: elsewhere });
        rating = await by({ kind: 'rating', rating: 1, min: 0, max: 1, passage });
        wholeTag = await by({ kind: 'tag', tag: 'spam' });
        passageTag = await by({ kind: 'tag', tag: 'spam', passage });
        disputed = await by({ kind: 'tag', tag: 'disputed', passage: elsewhere });
        empty = await by({ kind: 'reply', text: 'Nothing.', passage: { ...passage, start: 22 } });
        await anchor(300);

        const index = new MemeplexIndex();
        await syncing(index).rebuild();
        app = createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version });
    }, 60_000);

    const get = (path: string, query: Record<string, unknown> = {}) => request(app).get(`/api/v1${path}`).query(query);
    const send = (path: string, body: Record<string, unknown> = {}) => request(app).post(`/api/v1${path}`).send(body);

    it('returns a response\'s passage as published, whether or not it holds in the target', async () => {
        expect((await get(`/publications/${reply}`)).body.memeplex.passage).toStrictEqual(passage);
        expect((await get(`/threads/${first}`)).body.map((each: { publication: { did: string; memeplex: { passage?: unknown } } }) =>
            [each.publication.did, each.publication.memeplex.passage])).toStrictEqual([[reply, passage]]);
        expect((await get(`/boosts/${first}`)).body.map((each: { did: string; memeplex: { passage?: unknown } }) =>
            [each.did, each.memeplex.passage])).toStrictEqual([[quote, elsewhere]]);
        expect((await get(`/ratings/${first}`)).body.ratings.map((each: { did: string; memeplex: { passage?: unknown } }) =>
            [each.did, each.memeplex.passage])).toStrictEqual([[rating, passage]]);
        expect((await get('/activity', { author: userDid })).body.publications.find((each: { did: string }) => each.did === reply).memeplex.passage)
            .toStrictEqual(passage);
        // A passage that does not have start < end makes the object invalid.
        expect((await get(`/publications/${empty}`)).status).toBe(404);
    }, 60_000);

    it('lists a tag on a passage as a tag, with its passage on each object that applies it', async () => {
        const answer = (await get(`/tags/${first}`)).body;

        expect(answer.map((each: { tag: string; authors: string[] }) => [each.tag, each.authors])).toStrictEqual([['disputed', [bobDid]], ['spam', [bobDid]]]);
        expect(answer[0].applied).toMatchObject([{ did: disputed, passage: elsewhere }]);
        const spam = Object.fromEntries(answer[1].applied.map((each: { did: string; passage?: unknown }) => [each.did, each]));
        expect(spam[passageTag].passage).toStrictEqual(passage);
        expect('passage' in spam[wholeTag]).toBe(false);
    }, 60_000);

    it('gives a label on a passage with its passage, and never marks it as hiding', async () => {
        const labels = [
            { tag: 'disputed', author: bobDid, passage: elsewhere },
            { tag: 'spam', author: bobDid, hides: true },
            { tag: 'spam', author: bobDid, passage },
        ];
        const labelsOf = (publications: { did: string; labels: unknown }[]) => publications.find(each => each.did === first)!.labels;

        expect((await get(`/publications/${first}`, { labellers: bobDid, hideLabels: 'spam,disputed' })).body.labels).toStrictEqual(labels);
        expect(labelsOf((await get('/timeline', { author: userDid, labellers: bobDid, hideLabels: 'spam,disputed' })).body.publications)).toStrictEqual(labels);
        expect((await get(`/publications/${first}`, { labellers: bobDid })).body.labels).toStrictEqual([
            { tag: 'disputed', author: bobDid, passage: elsewhere },
            { tag: 'spam', author: bobDid },
            { tag: 'spam', author: bobDid, passage },
        ]);
        // A label on a passage is a label of the publication's, for `/tagged`.
        expect((await get('/tagged', { tag: 'disputed', labellers: bobDid })).body.publications.map((each: { did: string }) => each.did)).toStrictEqual([first]);
    }, 60_000);

    it('gives the same answer to a POST as to a GET', async () => {
        const cases: [string, Record<string, unknown>, Record<string, unknown>][] = [
            [`/publications/${first}`, { labellers: bobDid, hideLabels: 'spam,disputed' }, { labellers: [bobDid], hideLabels: ['spam', 'disputed'] }],
            [`/publications/${reply}`, {}, {}],
            [`/threads/${first}`, { labellers: bobDid }, { labellers: [bobDid] }],
            [`/tags/${first}`, {}, {}],
            [`/boosts/${first}`, {}, {}],
            [`/ratings/${first}`, {}, {}],
        ];

        for (const [path, query, body] of cases) {
            const [byQuery, byBody] = [await get(path, query), await send(path, body)];

            expect([path, body, byBody.status, byBody.text]).toStrictEqual([path, body, byQuery.status, byQuery.text]);
        }
    }, 60_000);
});
