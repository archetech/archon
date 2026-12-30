import { jest } from '@jest/globals';
import express from 'express';
import { gzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DrawbridgeClient from '@didcid/clients/drawbridge';
import KeymasterClient from '@didcid/clients/keymaster';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import { MemeplexIndex } from '@didcid/memeplex';
import { MemeplexUnavailableError } from '@didcid/common/errors';
import { Sync } from '../../services/memeplex-indexer/src/sync.ts';
import { createIndexerApp } from '../../services/memeplex-indexer/src/api.ts';
import { memeplexProxy } from '../../services/drawbridge/server/src/memeplex-proxy.ts';
import { createMemeplexRouter } from '../../services/keymaster/server/src/keymaster-memeplex-router.ts';

// The Memeplex operations of a Keymaster: asking for a grant, and publishing,
// editing, withdrawing and handing over objects as the current identity, under
// a grant or under its own key. The Gatekeeper is in memory, and the test
// anchors what is queued as a mediator does: objects are valid only on the
// mainnet registries. Status is read from a real indexer through Drawbridge's
// own `/memeplex` mount, over HTTP.

const REGISTRY = 'BTC:mainnet';
const blockTime = (block: number) => new Date(Date.UTC(2026, 10, 2, 0, block)).toISOString();

let gatekeeper: Gatekeeper;
let alice: Keymaster;
let aliceDid: string;
let agent: Keymaster;
let agentDid: string;
let sync: Sync;
let block: number;
let servers: Server[];
// What reached the indexer.
let asked: string[];
let drawbridgeURL: string;

function listen(app: express.Express): Promise<Server> {
    return new Promise(resolve => {
        const server = app.listen(0, '127.0.0.1', () => resolve(server));
        servers.push(server);
    });
}

const urlOf = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

async function anchor(registry = REGISTRY) {
    const operations = await gatekeeper.getQueue(registry);

    block += 100;
    await gatekeeper.addBlock(registry, { height: block, hash: `block-${block}`, time: Date.parse(blockTime(block)) / 1000 });
    await gatekeeper.importBatch(operations.map((operation, position) => ({
        registry,
        time: blockTime(block),
        ordinal: [block, 0, position],
        registration: { height: block, index: 0, txid: `tx-${block}`, batch: `did:cid:batch-${block}`, opidx: position },
        operation,
    })) as never);
    await gatekeeper.processEvents();
    await gatekeeper.clearQueue(registry, operations);
    await sync.poll();
}

// A Gatekeeper connection that is the in-memory Gatekeeper but for reads of
// the node's Memeplex indexer, which go to a Drawbridge over HTTP.
function throughDrawbridge(url: string): Gatekeeper {
    const drawbridge = new DrawbridgeClient();
    const ready = drawbridge.connect({ url });

    return new Proxy(gatekeeper, {
        get(target, name) {
            if (name === 'getMemeplexPublication') {
                return async (did: string) => {
                    await ready;
                    return drawbridge.getMemeplexPublication(did);
                };
            }

            const value = (target as any)[name];
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
}

async function keymasterFor(name: string, node: Gatekeeper = gatekeeper) {
    const made = new Keymaster({ gatekeeper: node, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: name });

    await made.loadOrCreateWallet();

    return { keymaster: made, did: await made.createId(name, { registry: 'hyperswarm' }) };
}

// A grant from alice to whoever made the request, as a wallet makes it.
async function grantFor(keymaster: Keymaster, options: { actions?: string[] } = {}): Promise<string> {
    const { link } = await keymaster.memeplexRequestGrant('Agent', options);

    return alice.createGrant(link);
}

const memeplexOf = async (did: string) => ((await alice.resolveDID(did)).didDocumentData as { memeplex: Record<string, any> }).memeplex;

beforeEach(async () => {
    block = 0;
    servers = [];
    asked = [];
    gatekeeper = new Gatekeeper({
        db: new DbJsonMemory('keymaster-memeplex'), ipfs: new MemoryClient(), registries: ['local', 'hyperswarm', REGISTRY],
        console: { log: () => undefined, error: () => undefined, time: () => undefined, timeEnd: () => undefined } as never,
    });

    const index = new MemeplexIndex();

    sync = new Sync({
        index,
        gatekeeper: {
            getDIDs: () => gatekeeper.getDIDs() as Promise<string[]>,
            listChanges: options => gatekeeper.listChanges(options),
            queryDocs: where => gatekeeper.queryDocs(where),
            resolveVersions: async dids => JSON.parse(JSON.stringify(await gatekeeper.resolveVersions(dids))),
        },
    });
    await sync.poll();

    const indexer = express();

    indexer.use((req, _res, next) => {
        asked.push(`${req.method} ${req.originalUrl}`);
        next();
    });
    indexer.use(createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version: { version: 'test', commit: 'test' } }));

    const indexerURL = urlOf(await listen(indexer));

    drawbridgeURL = urlOf(await listen(express().use('/memeplex', memeplexProxy({ indexerURL }))));

    ({ keymaster: alice, did: aliceDid } = await keymasterFor('alice'));
    ({ keymaster: agent, did: agentDid } = await keymasterFor('agent', throughDrawbridge(drawbridgeURL)));
});

afterEach(async () => {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
});

describe('grant requests', () => {
    it('asks as the current identity for the permitted registries the node supports, and gives the link a wallet opens', async () => {
        const made = await agent.memeplexRequestGrant('Agent', { actions: ['memeplex:post', 'memeplex:reply'] });

        expect(made.link).toBe(`archon://auth?grant=${made.did}`);
        expect(made.request).toStrictEqual({ v: 1, name: 'Agent', actions: ['memeplex:post', 'memeplex:reply'], registries: [REGISTRY] });

        const resolved = await alice.resolveDID(made.did);

        expect(resolved.didDocument?.controller).toBe(agentDid);
        expect(resolved.didDocumentData).toStrictEqual({ memeplexGrantRequest: made.request });
        expect(resolved.didDocumentRegistration).toMatchObject({ type: 'asset', registry: 'hyperswarm' });
        expect(Date.parse(resolved.didDocumentRegistration!.validUntil!)).toBeGreaterThan(Date.now() + 50 * 60_000);

        // The generic grant command answers it.
        const grant = await alice.createGrant(made.link);
        expect((await alice.resolveDID(grant)).didDocumentData).toMatchObject({ memeplexGrant: { client: agentDid, request: made.did } });
    });

    it('refuses a registry Memeplex does not permit, an empty name and an action it does not know', async () => {
        await expect(agent.memeplexRequestGrant('Agent', { registries: ['BTC:signet'] })).rejects.toThrow('registries: one or more of BTC:mainnet');
        await expect(agent.memeplexRequestGrant(' ')).rejects.toThrow('name: the name of the client is needed');
        await expect(agent.memeplexRequestGrant('Agent', { actions: ['memeplex:shout'] })).rejects.toThrow('not a valid grant request: schema');
    });

    it('refuses when the node supports none of the permitted registries', async () => {
        jest.spyOn(gatekeeper, 'listRegistries').mockResolvedValueOnce(['hyperswarm']);

        await expect(agent.memeplexRequestGrant('Agent')).rejects.toThrow('registries: this node supports none of');
    });
});

describe('publishing', () => {
    it('publishes under a grant to the current identity, for the grant\'s user, once the grant is anchored', async () => {
        const grant = await grantFor(agent);

        await expect(agent.memeplexPublish({ kind: 'post', text: 'Too soon.' }, { grant })).rejects.toThrow(`grant: ${grant} is not anchored on ${REGISTRY} yet`);
        await anchor();

        const post = await agent.memeplexPublish({ kind: 'post', text: 'Through an agent.', author: 'did:cid:someone', v: 9 }, { grant });
        const resolved = await alice.resolveDID(post);

        expect(resolved.didDocument?.controller).toBe(agentDid);
        expect(resolved.didDocumentRegistration?.registry).toBe(REGISTRY);
        expect(await memeplexOf(post)).toStrictEqual({ kind: 'post', text: 'Through an agent.', v: 1, author: aliceDid, grant });

        await anchor();
        expect(await agent.memeplexStatus(post)).toMatchObject({ state: 'published', current: 0, memeplex: { author: aliceDid, grant } });
        expect(asked).toContain(`GET /api/v1/publications/${post}`);
    });

    it('publishes under the current identity\'s own key, with a body stored on the node and referred to', async () => {
        const body = '# An article\n\nIts text, in Markdown: ünïcödé.';
        const article = await agent.memeplexPublish({ kind: 'post', title: 'An article', summary: 'Its summary.' }, { registry: REGISTRY, body });
        const stated = await memeplexOf(article);

        expect(stated).toMatchObject({ v: 1, kind: 'post', author: agentDid, title: 'An article', content: { type: 'text/markdown', bytes: Buffer.byteLength(body) } });
        expect(stated).not.toHaveProperty('grant');
        expect(await gatekeeper.getText(stated.content.cid)).toBe(body);
        expect((await alice.resolveDID(article)).didDocument?.controller).toBe(agentDid);

        await anchor();
        expect(await agent.memeplexStatus(article)).toMatchObject({ state: 'published', memeplex: { content: stated.content } });
    });

    it('states the target\'s latest version in a response that names none, and keeps the one an edit does not change', async () => {
        const post = await agent.memeplexPublish({ kind: 'post', text: 'A post.' }, { registry: REGISTRY });
        const first = (await alice.resolveDID(post)).didDocumentMetadata?.versionId;
        const reply = await agent.memeplexPublish({ kind: 'reply', target: post, text: 'A reply.' }, { registry: REGISTRY });

        expect(await memeplexOf(reply)).toMatchObject({ target: post, targetVersion: first });

        expect(await agent.memeplexEdit(post, { kind: 'post', text: 'A post, edited.' })).toBe(true);
        const second = (await alice.resolveDID(post)).didDocumentMetadata?.versionId;
        expect(second).not.toBe(first);

        expect(await agent.memeplexEdit(reply, { kind: 'reply', target: post, text: 'A reply, edited.' })).toBe(true);
        expect(await memeplexOf(reply)).toMatchObject({ text: 'A reply, edited.', targetVersion: first });

        const rating = await agent.memeplexPublish({ kind: 'rating', target: post, rating: 4, min: 1, max: 5 }, { registry: REGISTRY });
        expect(await memeplexOf(rating)).toMatchObject({ targetVersion: second });

        const given = await agent.memeplexPublish({ kind: 'tag', target: post, targetVersion: first, tag: 'old' }, { registry: REGISTRY });
        expect(await memeplexOf(given)).toMatchObject({ targetVersion: first });

        await expect(agent.memeplexPublish({ kind: 'reply', target: 'did:cid:bagaaieranothing', text: 'To nothing.' }, { registry: REGISTRY }))
            .rejects.toThrow('object.target: the node resolves no version of did:cid:bagaaieranothing');
    });

    it('refuses to publish on a permitted registry the node does not support, and stores no body', async () => {
        const grant = await grantFor(agent);
        await anchor();
        const addText = jest.spyOn(gatekeeper, 'addText');
        jest.spyOn(gatekeeper, 'listRegistries').mockResolvedValue(['local', 'hyperswarm']);

        await expect(agent.memeplexPublish({ kind: 'post' }, { registry: REGISTRY, body: 'A body.' })).rejects.toThrow(`this node does not support ${REGISTRY}`);
        await expect(agent.memeplexPublish({ kind: 'post' }, { grant, body: 'A body.' })).rejects.toThrow(`this node does not support ${REGISTRY}`);
        expect(addText).not.toHaveBeenCalled();
    }, 60_000);

    it('refuses to publish as an identity on the local registry, whose assets are created on local', async () => {
        const addText = jest.spyOn(gatekeeper, 'addText');
        const local = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: 'local' });

        await local.loadOrCreateWallet();
        await local.createId('local', { registry: 'local' });

        await expect(local.memeplexPublish({ kind: 'post' }, { registry: REGISTRY, body: 'A body.' })).rejects.toThrow('the identity is on the local registry');
        expect(addText).not.toHaveBeenCalled();
        expect(await local.listAssets()).toHaveLength(0);
    }, 60_000);

    it('refuses what would never be published, and stores no body for it', async () => {
        const addText = jest.spyOn(gatekeeper, 'addText');
        const scoped = await grantFor(agent, { actions: ['memeplex:post'] });
        const { keymaster: reader } = await keymasterFor('reader');
        const theirs = await grantFor(reader);
        await anchor();

        // A post has its text in `text` or in a body, not both.
        await expect(agent.memeplexPublish({ kind: 'post', text: 'Text.' }, { registry: REGISTRY, body: 'And a body.' })).rejects.toThrow('not a valid post: schema');
        await expect(agent.memeplexPublish({ kind: 'post', text: 'Off chain.' }, { registry: 'hyperswarm' })).rejects.toThrow('options.registry: hyperswarm is not a registry an object may be published on');
        await expect(agent.memeplexPublish({ kind: 'post', text: 'Where?' })).rejects.toThrow('options: a grant or a registry is needed, and not both');
        await expect(agent.memeplexPublish({ kind: 'post', text: 'Both.' }, { grant: scoped, registry: REGISTRY })).rejects.toThrow('options: a grant or a registry is needed, and not both');
        await expect(agent.memeplexPublish({ kind: 'reply', target: scoped, text: 'Out of scope.' }, { grant: scoped })).rejects.toThrow(`grant: ${scoped} does not allow a reply`);
        await expect(agent.memeplexPublish({ kind: 'post', text: 'Not mine.' }, { grant: theirs })).rejects.toThrow(`grant: ${theirs} is a grant to`);
        await expect(agent.memeplexPublish({ kind: 'post', text: 'Not a grant.' }, { grant: aliceDid })).rejects.toThrow(`grant: ${aliceDid} is not a Memeplex grant`);
        await expect(agent.memeplexPublish({ kind: 'rating', target: scoped, rating: 1, min: 1, max: 5 }, { registry: REGISTRY, body: 'Text.' })).rejects.toThrow('options.body: a rating has no body');
        await expect(agent.memeplexPublish({ kind: 'feed', title: 'Mine' }, { registry: REGISTRY })).rejects.toThrow('not a valid feed: schema');
        await expect(agent.memeplexPublish('a post' as never, { registry: REGISTRY })).rejects.toThrow('object: an object with a kind is needed');

        expect(addText).not.toHaveBeenCalled();

        expect(await alice.revokeGrant(scoped)).toBe(true);
        await expect(agent.memeplexPublish({ kind: 'post', text: 'Revoked.' }, { grant: scoped })).rejects.toThrow(`grant: ${scoped} is revoked`);
    });
});

describe('changing an object', () => {
    it('edits and withdraws under the grant or the key it is held under', async () => {
        const grant = await grantFor(agent);
        await anchor();
        const granted = await agent.memeplexPublish({ kind: 'post', text: 'Granted.' }, { grant });
        const own = await agent.memeplexPublish({ kind: 'post', text: 'Own.' }, { registry: REGISTRY });
        await anchor();

        expect(await agent.memeplexEdit(granted, { kind: 'post', title: 'Granted, edited.' }, { body: 'The body.' })).toBe(true);
        expect(await agent.memeplexEdit(own, { kind: 'post', text: 'Own, edited.' })).toBe(true);
        await anchor();

        expect(await agent.memeplexStatus(granted)).toMatchObject({ state: 'published', current: 1, memeplex: { author: aliceDid, grant, title: 'Granted, edited.', content: { type: 'text/markdown' } } });
        expect(await agent.memeplexStatus(own)).toMatchObject({ state: 'published', current: 1, memeplex: { author: agentDid, text: 'Own, edited.' } });

        expect(await agent.memeplexWithdraw(granted)).toBe(true);
        expect(await agent.memeplexWithdraw(own)).toBe(true);
        await anchor();

        expect(await agent.memeplexStatus(granted)).toMatchObject({ state: 'withdrawn' });
        expect(await agent.memeplexStatus(own)).toMatchObject({ state: 'withdrawn' });
        await expect(agent.memeplexEdit(own, { kind: 'post', text: 'Back.' })).rejects.toThrow(`${own} is not a published object`);
    });

    it('publishes and edits the relations a post or a paper states, and refuses a relation that is not valid', async () => {
        const original = await agent.memeplexPublish({ kind: 'post', text: 'An original.' }, { registry: REGISTRY });
        const targetVersion = (await alice.resolveDID(original)).didDocumentMetadata!.versionId!;
        const translationOf = { relation: 'translation-of', target: original, targetVersion };
        const uses = { relation: 'uses', target: original, targetVersion };

        const translation = await agent.memeplexPublish({ kind: 'post', text: 'Une traduction.', relations: [translationOf] }, { registry: REGISTRY });
        expect(await memeplexOf(translation)).toMatchObject({ relations: [translationOf] });

        expect(await agent.memeplexEdit(translation, { kind: 'post', text: 'Une traduction, revue.', relations: [translationOf, uses] })).toBe(true);
        expect(await memeplexOf(translation)).toMatchObject({ text: 'Une traduction, revue.', relations: [translationOf, uses] });
        // An edit that does not state the relations removes them, as it does any other field.
        expect(await agent.memeplexEdit(translation, { kind: 'post', text: 'Sans relation.' })).toBe(true);
        expect(await memeplexOf(translation)).not.toHaveProperty('relations');

        await expect(agent.memeplexPublish({ kind: 'post', text: 'Replaces it.', relations: [{ ...uses, relation: 'replaces' }] }, { registry: REGISTRY }))
            .rejects.toThrow('not a valid post: schema');
        await expect(agent.memeplexPublish({ kind: 'post', text: 'No version.', relations: [{ relation: 'uses', target: original }] }, { registry: REGISTRY }))
            .rejects.toThrow('not a valid post: schema');
        await expect(agent.memeplexEdit(translation, { kind: 'post', text: 'Replaces it.', relations: [{ ...uses, relation: 'replaces' }] }))
            .rejects.toThrow('not a valid post: schema');
        await expect(agent.memeplexPublish({ kind: 'reply', target: original, text: 'A reply.', relations: [uses] }, { registry: REGISTRY }))
            .rejects.toThrow('not a valid reply: schema');

        await anchor();
        expect(await agent.memeplexStatus(translation)).toMatchObject({ state: 'published', current: 2, memeplex: { text: 'Sans relation.' } });
    });

    it('publishes and edits the passage a response names, and refuses a passage that is not valid', async () => {
        const original = await agent.memeplexPublish({ kind: 'post', text: 'Every post on Memepool is a DID.' }, { registry: REGISTRY });
        const passage = { start: 0, end: 22, exact: 'Every post on Memepool' };
        const later = { start: 26, end: 31, exact: 'a DID' };

        const reply = await agent.memeplexPublish({ kind: 'reply', target: original, text: 'Every one?', passage }, { registry: REGISTRY });
        expect(await memeplexOf(reply)).toMatchObject({ passage });
        const tag = await agent.memeplexPublish({ kind: 'tag', target: original, tag: 'disputed', passage: later }, { registry: REGISTRY });
        expect(await memeplexOf(tag)).toMatchObject({ tag: 'disputed', passage: later });
        const quote = await agent.memeplexPublish({ kind: 'post', target: original, text: 'This part.', passage: later }, { registry: REGISTRY });
        expect(await memeplexOf(quote)).toMatchObject({ passage: later });

        expect(await agent.memeplexEdit(reply, { kind: 'reply', target: original, text: 'This one?', passage: later })).toBe(true);
        expect(await memeplexOf(reply)).toMatchObject({ text: 'This one?', passage: later });
        // An edit that does not name the passage removes it, as it does any other field.
        expect(await agent.memeplexEdit(reply, { kind: 'reply', target: original, text: 'All of it.' })).toBe(true);
        expect(await memeplexOf(reply)).not.toHaveProperty('passage');

        await expect(agent.memeplexPublish({ kind: 'reply', target: original, text: 'Nothing.', passage: { ...passage, start: 22 } }, { registry: REGISTRY }))
            .rejects.toThrow('not a valid reply: passage-bounds');
        await expect(agent.memeplexPublish({ kind: 'rating', target: original, rating: 1, min: 0, max: 1, passage: { start: 0, end: 22 } }, { registry: REGISTRY }))
            .rejects.toThrow('not a valid rating: schema');
        await expect(agent.memeplexPublish({ kind: 'post', text: 'No target.', passage }, { registry: REGISTRY }))
            .rejects.toThrow('not a valid post: schema');
        await expect(agent.memeplexEdit(reply, { kind: 'reply', target: original, text: 'Upside down.', passage: { ...passage, start: 30 } }))
            .rejects.toThrow('not a valid reply: passage-bounds');

        await anchor();
        expect(await agent.memeplexStatus(reply)).toMatchObject({ state: 'published', current: 2, memeplex: { text: 'All of it.' } });
        expect(await agent.memeplexStatus(tag)).toMatchObject({ state: 'published', memeplex: { passage: later } });
    });

    it('publishes and edits the users a post or a reply mentions, and refuses a mention that is not a DID', async () => {
        const { did: readerDid } = await keymasterFor('mentioned');
        const post = await agent.memeplexPublish({ kind: 'post', text: 'Hello.', mentions: [readerDid] }, { registry: REGISTRY });
        expect(await memeplexOf(post)).toMatchObject({ mentions: [readerDid] });

        // An edit that does not state the mentions removes them, as it does any other field.
        expect(await agent.memeplexEdit(post, { kind: 'post', text: 'Hello again.' })).toBe(true);
        expect(await memeplexOf(post)).not.toHaveProperty('mentions');

        await expect(agent.memeplexPublish({ kind: 'post', text: 'Hello.', mentions: ['reader@example.org'] }, { registry: REGISTRY }))
            .rejects.toThrow('not a valid post: schema');
        await expect(agent.memeplexPublish({ kind: 'post', text: 'Hello.', mentions: [readerDid, readerDid] }, { registry: REGISTRY }))
            .rejects.toThrow('not a valid post: schema');
    });

    it('refuses an object it does not hold, one held under a grant to another client, and a change to what is fixed', async () => {
        const { keymaster: reader, did: readerDid } = await keymasterFor('reader');
        const theirs = await grantFor(reader);
        await anchor();
        const hers = await alice.memeplexPublish({ kind: 'post', text: 'Hers.' }, { registry: REGISTRY });
        const readers = await reader.memeplexPublish({ kind: 'post', text: 'Through a reader.' }, { grant: theirs });
        const mine = await agent.memeplexPublish({ kind: 'post', text: 'Mine.' }, { registry: REGISTRY });
        const reply = await agent.memeplexPublish({ kind: 'reply', target: mine, text: 'A reply.' }, { registry: REGISTRY });

        await expect(agent.memeplexEdit(hers, { kind: 'post', text: 'Taken.' })).rejects.toThrow(`${hers} is not held under this identity's own key`);
        await expect(agent.memeplexWithdraw(hers)).rejects.toThrow(`${hers} is not held under this identity's own key`);
        await expect(agent.memeplexEdit(readers, { kind: 'post', text: 'Taken.' })).rejects.toThrow(`${readers} is held by ${readerDid} under ${theirs}, not by the identity`);
        await expect(agent.memeplexWithdraw(readers)).rejects.toThrow(`${readers} is held by ${readerDid} under ${theirs}`);
        await expect(agent.memeplexEdit(mine, { kind: 'reply', target: hers, text: 'A reply instead.' })).rejects.toThrow('an edit cannot change an object\'s kind');
        await expect(agent.memeplexEdit(reply, { kind: 'reply', target: hers, text: 'Moved.' })).rejects.toThrow('an edit cannot change an object\'s target');
        await expect(agent.memeplexEdit(theirs, { kind: 'post', text: 'A grant.' })).rejects.toThrow(`${theirs} is not a published object`);
        await expect(agent.memeplexEdit(mine, { kind: 'post' })).rejects.toThrow('not a valid post: schema');
    });

    it('keeps what a continuation continues in an edit that does not state it, and refuses a change to it', async () => {
        const grant = await grantFor(agent);
        await anchor();
        const first = await alice.memeplexPublish({ kind: 'post', text: 'First.' }, { registry: REGISTRY });
        const other = await alice.memeplexPublish({ kind: 'post', text: 'Other.' }, { registry: REGISTRY });
        await anchor();
        const version = (await alice.resolveDID(first)).didDocumentMetadata!.versionId!;
        const otherVersion = (await alice.resolveDID(other)).didDocumentMetadata!.versionId!;
        const continues = { continues: first, continuesVersion: version };
        const own = await alice.memeplexPublish({ kind: 'post', text: 'Continued.', ...continues }, { registry: REGISTRY });
        const granted = await agent.memeplexPublish({ kind: 'post', text: 'Continued by an agent.', ...continues }, { grant });

        for (const [keymaster, did] of [[alice, own], [agent, granted]] as const) {
            expect(await keymaster.memeplexEdit(did, { kind: 'post', text: 'Edited.' })).toBe(true);
            expect(await memeplexOf(did)).toMatchObject({ text: 'Edited.', ...continues });
            await expect(keymaster.memeplexEdit(did, { kind: 'post', text: 'Moved.', continues: first, continuesVersion: otherVersion }))
                .rejects.toThrow('an edit cannot change an object\'s continuesVersion');
            await expect(keymaster.memeplexEdit(did, { kind: 'post', text: 'Moved.', continues: other, continuesVersion: otherVersion }))
                .rejects.toThrow('an edit cannot change an object\'s continues');
        }
    });

    it('hands an object to its author, who then changes it, and from the author\'s own key to a grant\'s client', async () => {
        const grant = await grantFor(agent);
        await anchor();
        const post = await agent.memeplexPublish({ kind: 'post', text: 'Through an agent.' }, { grant });
        await anchor();

        await expect(alice.memeplexEdit(post, { kind: 'post', text: 'Not yet hers.' })).rejects.toThrow(`${post} is held by ${agentDid} under ${grant}, not by the identity`);
        expect(await agent.memeplexHandOver(post)).toBe(true);
        await anchor();

        expect((await alice.resolveDID(post)).didDocument?.controller).toBe(aliceDid);
        expect(await memeplexOf(post)).not.toHaveProperty('grant');
        expect(await alice.memeplexEdit(post, { kind: 'post', text: 'Edited by its author.' })).toBe(true);
        await anchor();
        expect(await agent.memeplexStatus(post)).toMatchObject({ state: 'published', current: 2, memeplex: { text: 'Edited by its author.' } });
        await expect(agent.memeplexEdit(post, { kind: 'post', text: 'Not the agent\'s.' })).rejects.toThrow('is not held under this identity\'s own key');

        // The author hands what they publish under their own key to the agent.
        const hers = await alice.memeplexPublish({ kind: 'post', text: 'Her own.' }, { registry: REGISTRY });
        await anchor();
        expect(await alice.memeplexHandOver(hers, grant)).toBe(true);
        await anchor();
        expect(await agent.memeplexEdit(hers, { kind: 'post', text: 'Her own, edited by the agent.' })).toBe(true);
        await anchor();
        expect(await agent.memeplexStatus(hers)).toMatchObject({ state: 'published', current: 2, memeplex: { grant, text: 'Her own, edited by the agent.' } });
    });

    it('refuses a handover to a grant that is not from the author, is not anchored, or to the holder it has', async () => {
        const grant = await grantFor(agent);
        const { keymaster: mallory } = await keymasterFor('mallory');
        const { link } = await agent.memeplexRequestGrant('Agent');
        const forged = await mallory.createGrant(link);
        await anchor();
        const post = await agent.memeplexPublish({ kind: 'post', text: 'Through an agent.' }, { grant });
        await anchor();
        const waiting = await alice.createGrant(link);

        await expect(agent.memeplexHandOver(post, forged)).rejects.toThrow(`${forged} is not a grant from the object's author`);
        await expect(agent.memeplexHandOver(post, waiting)).rejects.toThrow(`grant: ${waiting} is not anchored on ${REGISTRY} yet`);
        await expect(agent.memeplexHandOver(post, grant)).rejects.toThrow('already');
        await expect(alice.memeplexHandOver(post)).rejects.toThrow('is not held by this client');
    });
});

describe('acting as a named identity', () => {
    it('acts as the identity named in each operation and leaves the wallet\'s current identity as it was', async () => {
        const second = await agent.createId('second', { registry: 'hyperswarm' });
        await agent.setCurrentId('agent');

        const { link } = await agent.memeplexRequestGrant('Second', { identity: 'second' });
        expect(await alice.resolveDID(link.split('=')[1])).toMatchObject({ didDocument: { controller: second } });
        const grant = await alice.createGrant(link);
        await anchor();

        const post = await agent.memeplexPublish({ kind: 'post', text: 'As the second identity.' }, { grant, identity: 'second' });
        expect((await alice.resolveDID(post)).didDocument?.controller).toBe(second);
        expect(await agent.getCurrentId()).toBe('agent');
        await anchor();

        await expect(agent.memeplexEdit(post, { kind: 'post', text: 'As the current identity.' })).rejects.toThrow(`${post} is held by ${second} under ${grant}, not by the identity`);
        expect(await agent.memeplexEdit(post, { kind: 'post', text: 'Edited.' }, { identity: second })).toBe(true);
        await anchor();
        expect(await agent.memeplexWithdraw(post, { identity: 'second' })).toBe(true);

        const handed = await agent.memeplexPublish({ kind: 'post', text: 'To hand over.' }, { grant, identity: 'second' });
        await anchor();
        await expect(agent.memeplexHandOver(handed)).rejects.toThrow('is not held by this client');
        expect(await agent.memeplexHandOver(handed, undefined, { identity: 'second' })).toBe(true);
        await anchor();
        expect((await alice.resolveDID(handed)).didDocument?.controller).toBe(aliceDid);

        const own = await agent.memeplexPublish({ kind: 'post', text: 'Its own.' }, { registry: REGISTRY, identity: 'second' });
        expect(await memeplexOf(own)).toMatchObject({ author: second });
        await anchor();
        const continued = await agent.memeplexContinue(own, { identity: 'second', changes: { text: 'Continued.' } });
        expect(await memeplexOf(continued)).toMatchObject({ author: second, continues: own });
        expect(await agent.getCurrentId()).toBe('agent');
    });

    it('refuses an identity that is not in the wallet, or is not a name', async () => {
        await expect(agent.memeplexPublish({ kind: 'post', text: 'Nobody.' }, { registry: REGISTRY, identity: 'nobody' })).rejects.toThrow('Unknown ID');
        await expect(agent.memeplexWithdraw('did:cid:x', { identity: '' })).rejects.toThrow('options.identity: the name or DID of an identity in the wallet is needed');
        await expect(agent.memeplexRequestGrant('Agent', { identity: ['second'] as never })).rejects.toThrow('options.identity');
    });
});

describe('continuing a publication', () => {
    const versionOf = async (did: string) => (await alice.resolveDID(did)).didDocumentMetadata!.versionId!;

    it('continues under a grant, for the author, with the fields changed, and the publication goes on in it', async () => {
        const grant = await grantFor(agent);
        const post = await alice.memeplexPublish({ kind: 'post', title: 'A title', text: 'First.' }, { registry: REGISTRY });
        await anchor();
        const version = await versionOf(post);

        expect(await agent.memeplexStatus(post)).toMatchObject({ state: 'published', did: post, memeplex: { text: 'First.' } });

        const continued = await agent.memeplexContinue(post, { grant, changes: { title: null, text: 'Continued by the agent.' } });
        const resolved = await alice.resolveDID(continued);

        expect(resolved.didDocument?.controller).toBe(agentDid);
        expect(resolved.didDocumentRegistration?.registry).toBe(REGISTRY);
        expect(await memeplexOf(continued)).toStrictEqual({
            kind: 'post', text: 'Continued by the agent.', continues: post, continuesVersion: version, v: 1, author: aliceDid, grant,
        });

        await anchor();
        const chained = { state: 'published', did: post, chain: [post, continued], head: continued, memeplex: { text: 'Continued by the agent.', grant } };
        expect(await agent.memeplexStatus(post)).toMatchObject(chained);
        expect(await agent.memeplexStatus(continued)).toMatchObject(chained);

        // The agent holds the continuation, and edits it as it edits anything it holds.
        expect(await agent.memeplexEdit(continued, { kind: 'post', text: 'Edited by the agent.' })).toBe(true);
        await anchor();
        expect(await agent.memeplexStatus(post)).toMatchObject({ head: continued, memeplex: { text: 'Edited by the agent.', continues: post } });
    });

    it('continues under the author\'s own key, with a body stored on the node', async () => {
        const grant = await grantFor(agent);
        await anchor();
        const post = await agent.memeplexPublish({ kind: 'post', title: 'An article' }, { grant, body: 'Its body.' });
        await anchor();
        const version = await versionOf(post);

        const { grant: held, ...unheld } = await memeplexOf(post);
        const mine = await alice.memeplexContinue(post);

        expect(held).toBe(grant);
        expect(await memeplexOf(mine)).toStrictEqual({ ...unheld, continues: post, continuesVersion: version });
        expect((await alice.resolveDID(mine)).didDocument?.controller).toBe(aliceDid);

        await anchor();
        expect(await agent.memeplexStatus(post)).toMatchObject({ state: 'published', chain: [post, mine], head: mine });

        // The head is continued with a new body.
        const again = await alice.memeplexContinue(mine, { body: 'Its body, again.' });
        const stated = await memeplexOf(again);

        expect(stated).toMatchObject({ title: 'An article', continues: mine, continuesVersion: await versionOf(mine), content: { type: 'text/markdown', bytes: 16 } });
        expect(await gatekeeper.getText(stated.content.cid)).toBe('Its body, again.');
        await anchor();
        expect(await agent.memeplexStatus(mine)).toMatchObject({ did: post, chain: [post, mine, again], head: again });
    });

    it('keeps a null field of the version continued, and removes a field that the changes set to null', async () => {
        const post = await alice.memeplexPublish({ kind: 'post', title: 'A title', text: 'First.', x: null }, { registry: REGISTRY });
        await anchor();
        expect(await memeplexOf(post)).toHaveProperty('x', null);

        const kept = await alice.memeplexContinue(post, { changes: { text: 'Kept.' } });
        expect(await memeplexOf(kept)).toStrictEqual({
            kind: 'post', title: 'A title', text: 'Kept.', x: null, v: 1, author: aliceDid, continues: post, continuesVersion: await versionOf(post),
        });

        const removed = await alice.memeplexContinue(post, { changes: { x: null, title: null } });
        expect(await memeplexOf(removed)).toStrictEqual({
            kind: 'post', text: 'First.', v: 1, author: aliceDid, continues: post, continuesVersion: await versionOf(post),
        });
    });

    it('continues an earlier version, and a withdrawn object from the version before its deletion', async () => {
        const post = await alice.memeplexPublish({ kind: 'post', text: 'First.' }, { registry: REGISTRY });
        await anchor();
        const first = await versionOf(post);
        expect(await alice.memeplexEdit(post, { kind: 'post', text: 'Second.' })).toBe(true);
        await anchor();
        const second = await versionOf(post);

        const earlier = await alice.memeplexContinue(post, { versionId: first });
        expect(await memeplexOf(earlier)).toMatchObject({ text: 'First.', continues: post, continuesVersion: first });
        await anchor();
        expect(await agent.memeplexStatus(post)).toMatchObject({ chain: [post, earlier], head: earlier, memeplex: { text: 'First.' } });

        // The original is not the head any longer. Continuing it is not
        // refused, and the continuation does not count, which status says.
        const latest = await alice.memeplexContinue(post);
        expect(await memeplexOf(latest)).toMatchObject({ text: 'Second.', continues: post, continuesVersion: second });
        await anchor();
        expect(await agent.memeplexStatus(latest)).toStrictEqual({ state: 'none', did: latest, continuation: 'not-successor' });
        expect(await agent.memeplexStatus(post)).toMatchObject({ chain: [post, earlier], head: earlier });

        const withdrawn = await alice.memeplexPublish({ kind: 'post', text: 'Withdrawn.' }, { registry: REGISTRY });
        await anchor();
        const before = await versionOf(withdrawn);
        expect(await alice.memeplexWithdraw(withdrawn)).toBe(true);
        await anchor();

        const back = await alice.memeplexContinue(withdrawn, { changes: { text: 'Back.' } });
        expect(await memeplexOf(back)).toMatchObject({ text: 'Back.', continues: withdrawn, continuesVersion: before });
        await anchor();
        expect(await agent.memeplexStatus(withdrawn)).toMatchObject({ state: 'published', chain: [withdrawn, back], memeplex: { text: 'Back.' } });
    });
});

describe('continuing a publication, refused', () => {
    it('refuses a version that cannot be continued, a change to what is fixed, and an object that is not the identity\'s', async () => {
        const addText = jest.spyOn(gatekeeper, 'addText');
        const post = await alice.memeplexPublish({ kind: 'post', text: 'Hers.' }, { registry: REGISTRY });
        const reply = await alice.memeplexPublish({ kind: 'reply', target: post, text: 'Her reply.' }, { registry: REGISTRY });
        const offChain = await alice.createAsset({ memeplex: { v: 1, kind: 'post', author: aliceDid, text: 'Off chain.' } }, { registry: 'hyperswarm' });
        const gone = await alice.memeplexPublish({ kind: 'post', text: 'Gone.' }, { registry: REGISTRY });
        await anchor();
        expect(await alice.memeplexWithdraw(gone)).toBe(true);
        await anchor();
        const deletion = (await alice.resolveDID(gone)).didDocumentMetadata!.versionId!;
        const nothing = 'bagaaieranothing';

        await expect(alice.memeplexContinue(gone, { versionId: deletion })).rejects.toThrow(`${deletion} is the deletion of ${gone}`);
        await expect(alice.memeplexContinue(post, { versionId: nothing })).rejects.toThrow(`${nothing} is not a version of ${post}`);
        await expect(alice.memeplexContinue(aliceDid)).rejects.toThrow(`${aliceDid} is not a valid Memeplex object at`);
        await expect(alice.memeplexContinue(post, { changes: { kind: 'reply', target: post } })).rejects.toThrow('a continuation cannot change a publication\'s kind');
        await expect(alice.memeplexContinue(post, { changes: { author: agentDid } })).rejects.toThrow('a continuation cannot change a publication\'s author');
        await expect(alice.memeplexContinue(reply, { changes: { target: reply } })).rejects.toThrow('a continuation cannot change a publication\'s target');
        await expect(alice.memeplexContinue(post, { changes: { text: null } })).rejects.toThrow('not a valid post: schema');
        await expect(alice.memeplexContinue(post, { body: 'And a body.' })).rejects.toThrow('not a valid post: schema');
        await expect(alice.memeplexContinue(offChain)).rejects.toThrow('hyperswarm is not a registry an object may be published on');
        await expect(agent.memeplexContinue(post)).rejects.toThrow(`${post} is not a publication of this identity's`);
        await expect(alice.memeplexContinue(post, { versionId: 7 as never })).rejects.toThrow('options.versionId: a version ID is needed');
        await expect(alice.memeplexContinue(post, { changes: 'Text.' as never })).rejects.toThrow('options.changes: an object of fields is needed');
        await expect(alice.memeplexContinue('')).rejects.toThrow('did: a DID or an alias is needed');

        expect(addText).not.toHaveBeenCalled();
        expect(await agent.listAssets()).toHaveLength(0);
        expect(await alice.listAssets()).toHaveLength(3);
    });

    it('refuses a grant that is not to the identity, not from the author, revoked, not anchored, on another registry or too narrow', async () => {
        const grant = await grantFor(agent);
        const scoped = await grantFor(agent, { actions: ['memeplex:reply'] });
        const revoked = await grantFor(agent);
        const { keymaster: reader } = await keymasterFor('reader');
        const theirs = await grantFor(reader);
        const { keymaster: mallory } = await keymasterFor('mallory');
        const { link } = await agent.memeplexRequestGrant('Agent');
        const forged = await mallory.createGrant(link);
        await anchor();
        expect(await alice.revokeGrant(revoked)).toBe(true);
        const post = await alice.memeplexPublish({ kind: 'post', text: 'Hers.' }, { registry: REGISTRY });
        await anchor();
        const waiting = await alice.createGrant(link);

        // A grant on another permitted registry.
        gatekeeper.supportedRegistries.push('ZEC:mainnet');
        const elsewhere = await alice.createGrant((await agent.memeplexRequestGrant('Agent', { registries: ['ZEC:mainnet'] })).link);
        await anchor('ZEC:mainnet');

        await expect(agent.memeplexContinue(post, { grant: theirs })).rejects.toThrow(`grant: ${theirs} is a grant to`);
        await expect(agent.memeplexContinue(post, { grant: forged })).rejects.toThrow(`${forged} is not a grant from the publication's author`);
        await expect(agent.memeplexContinue(post, { grant: revoked })).rejects.toThrow(`grant: ${revoked} is revoked`);
        await expect(agent.memeplexContinue(post, { grant: waiting })).rejects.toThrow(`grant: ${waiting} is not anchored on ${REGISTRY} yet`);
        await expect(agent.memeplexContinue(post, { grant: elsewhere })).rejects.toThrow(`${elsewhere} is not on the publication's registry`);
        await expect(agent.memeplexContinue(post, { grant: scoped })).rejects.toThrow('the grant does not allow a post');
        await expect(agent.memeplexContinue(post, { grant: aliceDid })).rejects.toThrow(`grant: ${aliceDid} is not a Memeplex grant`);

        expect(await agent.memeplexContinue(post, { grant })).toMatch(/^did:cid:/);
    });

    it('refuses an object on a registry the node does not support, and stores no body for it', async () => {
        const post = await alice.memeplexPublish({ kind: 'post', title: 'An article' }, { registry: REGISTRY, body: 'Its body.' });
        await anchor();
        const addText = jest.spyOn(gatekeeper, 'addText');
        jest.spyOn(gatekeeper, 'listRegistries').mockResolvedValue(['local', 'hyperswarm']);

        await expect(alice.memeplexContinue(post, { body: 'A new body.' })).rejects.toThrow(`this node does not support ${REGISTRY}`);
        expect(addText).not.toHaveBeenCalled();
    });
});

describe('a collection or a feed', () => {
    const memeplexOf = async (did: string) => (await gatekeeper.resolveDID(did)).didDocumentData as Record<string, any>;
    const chapter = 'did:cid:bagaaierachapteroneaaaaaaaaaaaaaaaaaaaaaaaaa';
    const followed = 'did:cid:bagaaierafollowedaaaaaaaaaaaaaaaaaaaaaaaaaa';

    it('is published, edited and continued with its JSON document as the body', async () => {
        const document = JSON.stringify({ collection: 1, entries: [{ title: 'Part 1', entries: [{ did: chapter }] }] });
        const book = await agent.memeplexPublish({ kind: 'collection', title: 'A book' }, { registry: REGISTRY, body: document });
        const { content } = (await memeplexOf(book)).memeplex;

        expect(content).toEqual({ cid: expect.any(String), type: 'application/json', bytes: new TextEncoder().encode(document).length });
        expect(await gatekeeper.getText(content.cid)).toBe(document);
        await anchor();

        const renamed = JSON.stringify({ collection: 1, entries: [{ did: chapter, title: 'Chapter 1' }], text: '# A book' });

        expect(await agent.memeplexEdit(book, { kind: 'collection', title: 'A book, renamed' }, { body: renamed })).toBe(true);
        expect(await gatekeeper.getText((await memeplexOf(book)).memeplex.content.cid)).toBe(renamed);
        await anchor();
        expect(await agent.memeplexStatus(book)).toMatchObject({
            did: book, state: 'published', current: 1, memeplex: { kind: 'collection', title: 'A book, renamed' },
        });

        // Alice continues it, once keeping its document and once with a new one.
        const hers = await alice.memeplexPublish({ kind: 'collection', title: 'Her book' }, { registry: REGISTRY, body: document });
        await anchor();
        const kept = await alice.memeplexContinue(hers);
        const replaced = await alice.memeplexContinue(hers, { body: renamed });

        expect((await memeplexOf(kept)).memeplex.content).toEqual((await memeplexOf(hers)).memeplex.content);
        expect(await gatekeeper.getText((await memeplexOf(replaced)).memeplex.content.cid)).toBe(renamed);
    });

    it('publishes a feed with its document as the body', async () => {
        const document = JSON.stringify({ feed: 1, title: 'Reading', follows: [followed], hides: [], labellers: [], hideLabels: ['spam'] });
        const feed = await agent.memeplexPublish({ kind: 'feed', title: 'Reading' }, { registry: REGISTRY, body: document });

        expect((await memeplexOf(feed)).memeplex.content).toMatchObject({ type: 'application/json', bytes: document.length });
        expect(await gatekeeper.getText((await memeplexOf(feed)).memeplex.content.cid)).toBe(document);
    });

    it('refuses a document that breaks a rule of its kind, and stores nothing for it', async () => {
        const addText = jest.spyOn(gatekeeper, 'addText');

        await expect(agent.memeplexPublish({ kind: 'collection', title: 'A book' }, { registry: REGISTRY, body: 'Chapters.' }))
            .rejects.toThrow('options.body: a collection\'s document is JSON');
        await expect(agent.memeplexPublish({ kind: 'collection', title: 'A book' }, { registry: REGISTRY, body: JSON.stringify({ collection: 1, entries: [{ title: 'Empty' }] }) }))
            .rejects.toThrow('options.body: a heading, an entry without a `did`, has a `title` and entries under it');
        await expect(agent.memeplexPublish({ kind: 'feed', title: 'Reading' }, { registry: REGISTRY, body: JSON.stringify({ feed: true }) }))
            .rejects.toThrow('options.body: `feed` is the version of the document, 1');
        await expect(agent.memeplexPublish({ kind: 'feed', title: 'Reading' }, { registry: REGISTRY, body: JSON.stringify({ feed: 1, title: 'Reading', follows: ['alice'], hides: [], labellers: [], hideLabels: [] }) }))
            .rejects.toThrow('options.body: `follows` is a list of DIDs');
        await expect(agent.memeplexPublish({ kind: 'tag', target: chapter, targetVersion: 'bagaaieraversionaaaaaaaaaaaaaa', tag: 'x' }, { registry: REGISTRY, body: '{}' }))
            .rejects.toThrow('options.body: a tag has no body');
        await expect(agent.memeplexPublish({ kind: 'collection', title: 'A book' }, { registry: REGISTRY, body: 7 as never }))
            .rejects.toThrow('options.body: the text of a post or paper, or the JSON document of a feed or collection, is needed');

        expect(addText).not.toHaveBeenCalled();
        expect(await agent.listAssets()).toHaveLength(0);
    });
});

describe('a paper\'s PDF and source', () => {
    const memeplexOf = async (did: string) => (await gatekeeper.resolveDID(did)).didDocumentData as Record<string, any>;
    const pdf = Buffer.from('%PDF-1.7\n1 0 obj\n<< >>\nendobj\n');
    const latex = Buffer.from('\\documentclass{article}\n\\begin{document}Café\\end{document}\n');
    const paper = () => ({ kind: 'paper', title: 'A paper', summary: 'Its abstract.', authors: [agentDid] });
    const bytesOf = async (cid: string) => Buffer.from(await gatekeeper.getData(cid) as Buffer);

    it('is stored on the node from base64, with the type its bytes show, and replaced by an edit and a continuation', async () => {
        const did = await agent.memeplexPublish(paper(), { registry: REGISTRY, body: 'The text.', pdf: pdf.toString('base64'), source: latex.toString('base64') });
        const stated = (await memeplexOf(did)).memeplex;

        expect(stated.pdf).toEqual({ cid: expect.any(String), type: 'application/pdf', bytes: pdf.length });
        expect(stated.source).toEqual({ cid: expect.any(String), type: 'application/x-tex', bytes: latex.length });
        expect(await bytesOf(stated.pdf.cid)).toEqual(pdf);
        expect(await bytesOf(stated.source.cid)).toEqual(latex);
        await anchor();

        const revised = Buffer.from('%PDF-1.7\n% revised\n');

        expect(await agent.memeplexEdit(did, { ...paper(), content: stated.content, source: stated.source }, { pdf: revised.toString('base64') })).toBe(true);

        const edited = (await memeplexOf(did)).memeplex;

        expect(await bytesOf(edited.pdf.cid)).toEqual(revised);
        expect(edited.source).toEqual(stated.source);
        await anchor();

        const archive = gzipSync(latex);
        const continued = await agent.memeplexContinue(did, { source: archive.toString('base64') });
        const its = (await memeplexOf(continued)).memeplex;

        expect(its.source).toEqual({ cid: expect.any(String), type: 'application/gzip', bytes: archive.length });
        expect(its.pdf).toEqual(edited.pdf);
    });

    it('refuses a file that is not what it is given as, base64 that is not valid, and a file for another kind, and stores nothing', async () => {
        const addData = jest.spyOn(gatekeeper, 'addData');
        const addText = jest.spyOn(gatekeeper, 'addText');
        const publish = (options: Record<string, unknown>) => agent.memeplexPublish(paper(), { registry: REGISTRY, body: 'The text.', ...options });

        await expect(publish({ pdf: latex.toString('base64') })).rejects.toThrow('options.pdf: not a PDF');
        await expect(publish({ source: pdf.toString('base64') })).rejects.toThrow('options.source: a source is LaTeX, or a gzip archive');
        await expect(publish({ source: Buffer.from([0x5c, 0x00]).toString('base64') })).rejects.toThrow('options.source: a source is LaTeX, or a gzip archive');
        await expect(publish({ pdf: 'not base64!' })).rejects.toThrow('options.pdf: the file\'s bytes in base64 are needed');
        await expect(publish({ pdf: 'JVBERi0' })).rejects.toThrow('options.pdf: the file\'s bytes in base64 are needed');
        await expect(publish({ pdf: '' })).rejects.toThrow('options.pdf: the file\'s bytes in base64 are needed');
        await expect(agent.memeplexPublish({ kind: 'post', text: 'A post.' }, { registry: REGISTRY, pdf: pdf.toString('base64') }))
            .rejects.toThrow('options.pdf: a post has no PDF');
        await expect(agent.memeplexPublish({ kind: 'post', text: 'A post.' }, { registry: REGISTRY, source: latex.toString('base64') }))
            .rejects.toThrow('options.source: a post has no source');
        // A paper the node would refuse, here one with no authors, stores neither its body nor its files.
        await expect(agent.memeplexPublish({ kind: 'paper', title: 'A paper', summary: 'Its abstract.' }, { registry: REGISTRY, body: 'The text.', pdf: pdf.toString('base64') }))
            .rejects.toThrow();

        expect(addData).not.toHaveBeenCalled();
        expect(addText).not.toHaveBeenCalled();
        expect(await agent.listAssets()).toHaveLength(0);
    });
});

describe('status', () => {
    it('is null for what the indexer has no attributed publication of, and says why a later version is not attributed yet', async () => {
        const post = await agent.memeplexPublish({ kind: 'post', text: 'Waiting.' }, { registry: REGISTRY });
        await sync.poll();

        expect(await agent.memeplexStatus(agentDid)).toBeNull();
        // Nothing of it is attributed until its creation is anchored.
        expect(await agent.memeplexStatus(post)).toBeNull();

        await anchor();
        expect(await agent.memeplexEdit(post, { kind: 'post', text: 'Edited, waiting.' })).toBe(true);
        await sync.poll();

        expect(await agent.memeplexStatus(post)).toMatchObject({
            state: 'published', current: 0, memeplex: { text: 'Waiting.' },
            versions: [{ outcome: 'attributed', type: 'create' }, { outcome: 'pending', type: 'update' }],
        });
        expect(asked).toStrictEqual([`GET /api/v1/publications/${agentDid}`, ...Array(2).fill(`GET /api/v1/publications/${post}`)]);
    });

    it('tells a Gatekeeper connection that is not Drawbridge, a node with no indexer and an indexer that does not answer', async () => {
        await expect(alice.memeplexStatus(aliceDid)).rejects.toThrow(new MemeplexUnavailableError('the Gatekeeper connection is not Drawbridge, which serves the node\'s Memeplex indexer'));

        const at = async (app: express.Express) => (await keymasterFor('probe', throughDrawbridge(urlOf(await listen(app))))).keymaster;
        const closed = await listen(express());
        const gone = urlOf(closed);
        await new Promise(resolve => closed.close(resolve));

        const none = await at(express().use('/memeplex', memeplexProxy({ indexerURL: '' })));
        const unmounted = await at(express());
        const down = await at(express().use('/memeplex', memeplexProxy({ indexerURL: gone })));
        const building = await at(express().use('/memeplex', (_req, res) => { res.status(503).json({ error: 'the index is still being built' }); }));
        const limited = await at(express().use('/memeplex', (_req, res) => { res.status(429).json({ error: 'Too many requests' }); }));

        await expect(none.memeplexStatus(aliceDid)).rejects.toThrow('Memeplex indexer unavailable: this node runs no Memeplex indexer');
        await expect(unmounted.memeplexStatus(aliceDid)).rejects.toThrow('Memeplex indexer unavailable: this node serves no Memeplex indexer at /memeplex');
        await expect(down.memeplexStatus(aliceDid)).rejects.toThrow('Memeplex indexer unavailable: the node\'s Memeplex indexer did not answer');
        await expect(building.memeplexStatus(aliceDid)).rejects.toThrow('the node\'s Memeplex indexer is not ready: the index is still being built');
        await expect(limited.memeplexStatus(aliceDid)).rejects.toThrow('Keymaster: the node\'s Memeplex indexer answered 429: Too many requests');
    });
});

describe('the Keymaster service and its client', () => {
    it('reach each operation by the paths the client sends', async () => {
        const service = express();

        service.use(express.json());
        service.use('/api/v1', createMemeplexRouter({ getKeymaster: () => agent } as never));

        const remote = new KeymasterClient();
        await remote.connect({ url: urlOf(await listen(service)) });

        const grant = await alice.createGrant((await remote.memeplexRequestGrant('Agent', { actions: ['memeplex:post'] })).link);
        await anchor();

        const post = await remote.memeplexPublish({ kind: 'post', title: 'Remote' }, { grant, body: 'Its body.' });
        await agent.addAlias('remote-post', post);
        expect(await remote.memeplexEdit('remote-post', { kind: 'post', title: 'Remote, edited' }, { body: 'Its body, edited.' })).toBe(true);
        await anchor();

        expect(await remote.memeplexStatus('remote-post')).toMatchObject({ state: 'published', current: 1, memeplex: { title: 'Remote, edited', grant } });
        expect(await remote.memeplexStatus(agentDid)).toBeNull();
        await expect(remote.memeplexPublish({ kind: 'reply', target: post, text: 'Out of scope.' }, { grant }))
            .rejects.toMatchObject({ error: `Error: Invalid parameter: grant: ${grant} does not allow a reply` });

        expect(await remote.memeplexHandOver(post)).toBe(true);
        await anchor();
        expect((await alice.resolveDID(post)).didDocument?.controller).toBe(aliceDid);

        const continued = await remote.memeplexContinue(post, { grant, changes: { title: 'Remote, continued' } });
        expect(await memeplexOf(continued)).toMatchObject({ title: 'Remote, continued', continues: post, grant });

        const own = await remote.memeplexPublish({ kind: 'post', text: 'Own.' }, { registry: REGISTRY });
        expect(await remote.memeplexWithdraw(own)).toBe(true);
        expect((await alice.resolveDID(own)).didDocumentMetadata?.deactivated).toBe(true);
    });
});
