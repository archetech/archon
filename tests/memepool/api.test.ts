import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jest } from '@jest/globals';
import request from 'supertest';
import { CID } from 'multiformats/cid';
import { create as digestOf } from 'multiformats/hashes/digest';
import sharp from 'sharp';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import type { Operation } from '@didcid/gatekeeper/types';
import { KINDS, MemeplexIndex, parseGrantLink, readGrantRequest } from '@didcid/memeplex';
import { MemeplexClient } from '@didcid/memeplex/client';
import { AVATAR_LIMIT, BODY_LIMIT, EMBEDDED, FILE_ASSETS_LIMIT, FILE_LIMIT, GRANTS_KEPT, IMAGE_LIMIT, MOVE_LIMIT, createMemepoolApp, imageFile, servesAvatar } from '../../services/memepool/src/api.ts';
import { pagePolicy } from '../../services/memepool/src/pages.ts';
import { MemorySessionStore } from '../../services/memepool/src/sessions.ts';

// The Memepool service: a Memeplex client whose key the service holds. Users
// sign in with a wallet, grant the service, and publish through it. The
// Gatekeeper and the Keymasters are the real ones; the test anchors what is
// queued, as a mediator does.

const REGISTRY = 'BTC:mainnet';
// What /me gives as `kinds` for a user whose grants allow every kind and who has
// `did` as the grant each new object goes under.
const everyKind = (did: string) => Object.fromEntries(KINDS.map(kind => [kind, did]));
// A CIDv1 of the SHA-256 of `text`: `JSON_CODEC` is the codec of a version ID
// and of a DID's suffix.
const JSON_CODEC = 0x0200;
const cidOf = (text: string, codec: number) => CID.create(1, codec, digestOf(0x12, createHash('sha256').update(text).digest())).toString();
// A DID that names nothing on the node.
const NOTHING = `did:cid:${cidOf('nothing', JSON_CODEC)}`;
const blockTime = (block: number) => new Date(Date.UTC(2026, 10, 2, 0, block)).toISOString();

let gatekeeper: Gatekeeper;
let service: Keymaster;
let serviceDid: string;
let client: MemeplexClient;
let alice: Keymaster;
let aliceDid: string;
let bob: Keymaster;
let app: ReturnType<typeof createMemepoolApp>;
let block: number;
let clock: number;

// Anchors in the next block the operations queued for the chain, or those of
// them that `only` picks.
async function anchor(only: (operation: Operation) => boolean = () => true, registry = REGISTRY) {
    const operations = (await gatekeeper.getQueue(registry)).filter(only);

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
}

async function keymasterFor(name: string) {
    const made = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: name });

    await made.loadOrCreateWallet();

    return { keymaster: made, did: await made.createId(name, { registry: 'hyperswarm' }) };
}

// A browser session: it keeps the cookie the service sets.
const browser = () => request.agent(app);

// Signs a wallet's identity in, as a wallet does with the challenge link.
async function signIn(wallet: Keymaster, agent = browser()) {
    const { challenge } = (await agent.get('/api/v1/challenge')).body;
    const response = await wallet.createResponse(challenge);
    const answer = await agent.post('/api/v1/login').send({ response });

    expect(answer.status).toBe(200);

    return agent;
}

// What a wallet reads from the grant link the service shows: the request it
// names, as the wallet's node resolves it.
async function asked(link: string, wallet: Keymaster = alice) {
    const read = readGrantRequest(await wallet.resolveDID(parseGrantLink(link)!) as never);

    if ('error' in read) {
        throw new Error(read.error);
    }

    return read;
}

// What a wallet does with it.
async function grant(wallet: Keymaster, link: string, more: Record<string, unknown> = {}) {
    const { did, client: named } = await asked(link, wallet);

    return wallet.createAsset({ memeplexGrant: { v: 1, client: named, request: did, ...more } }, { registry: REGISTRY });
}

async function granted(wallet: Keymaster) {
    const agent = await signIn(wallet);
    const grantDid = await grant(wallet, (await agent.get('/api/v1/me')).body.link);

    await anchor();

    return { agent, grantDid };
}

// Where the service keeps a body: its node's IPFS, as the service wires it.
// How many bodies the service has stored.
let stored = 0;
const content = {
    add: (text: string) => { stored += 1; return gatekeeper.addText(text); },
};
// Where the service keeps a paper's files: its node's IPFS, as the service wires it.
const files = { add: (data: Buffer) => gatekeeper.addData(data) };
let limits: number[] = [];
const images = {
    get: async (cid: string, limit: number) => {
        limits.push(limit);

        // The node holds to the limit it is asked for, as the service asks it.
        return gatekeeper.getData(cid, limit).catch(() => null);
    },
};
// Whose each address is, as its domain would say, and what was asked.
let owners: Record<string, string | null | 'unreachable' | 'silent'> = {};
let lookups: string[] = [];
let signals: AbortSignal[] = [];
const addresses = {
    owner: async (address: string, signal: AbortSignal) => {
        lookups.push(address);
        signals.push(signal);
        const owner = owners[address] ?? null;

        if (owner === 'unreachable') {
            throw new Error('the domain cannot be reached');
        }
        if (owner === 'silent') {
            return new Promise<null>(() => undefined);
        }

        return owner;
    },
};
// The DIDs on the site's block lists.
let blockedDids = new Set<string>();
const objectOf = async (did: string) => ((await gatekeeper.resolveDID(did)).didDocumentData as { memeplex: Record<string, any> }).memeplex;

beforeEach(async () => {
    stored = 0;
    limits = [];
    owners = {};
    lookups = [];
    signals = [];
    blockedDids = new Set();
    block = 0;
    clock = Date.UTC(2026, 10, 2);
    gatekeeper = new Gatekeeper({
        db: new DbJsonMemory('memepool'), ipfs: new MemoryClient(), registries: ['hyperswarm', REGISTRY, 'ZEC:mainnet'],
        console: { log: () => undefined, error: () => undefined, time: () => undefined, timeEnd: () => undefined } as never,
    });
    ({ keymaster: service, did: serviceDid } = await keymasterFor('memepool'));
    ({ keymaster: alice, did: aliceDid } = await keymasterFor('alice'));
    ({ keymaster: bob } = await keymasterFor('bob'));
    client = new MemeplexClient({ keymaster: service, gatekeeper, identity: 'memepool' });
    app = createMemepoolApp({
        grantsKept: 0,
        client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY],
        sessionLifetime: 60_000, challengeLifetime: 60_000, now: () => clock, content, images, addresses, files,
        blocked: did => blockedDids.has(did),
    });
});

describe('signing in', () => {
    it('says what it is without a session, and nothing else', async () => {
        expect((await request(app).get('/api/v1/ready')).body).toBe(true);
        expect((await request(app).get('/api/v1/config')).body).toStrictEqual({ name: 'Memepool', did: serviceDid });

        // What is read without one is what a publication is shown with, and no more.
        for (const [method, path] of [
            ['get', '/api/v1/me'], ['post', '/api/v1/objects'], ['delete', '/api/v1/objects/did:cid:any'],
            ['post', '/api/v1/images'], ['get', '/api/v1/images'], ['get', '/api/v1/objects/did:cid:any/state'],
            ['post', '/api/v1/identities/did:cid:any'], ['get', '/api/v1/avatars/did:cid:any/more'],
        ] as const) {
            expect((await request(app)[method](path)).status).toBe(401);
        }
    });

    it('signs in the identity that answers its challenge, and keeps it in a cookie scripts cannot read', async () => {
        const agent = browser();
        const { challenge, link } = (await agent.get('/api/v1/challenge')).body;

        expect(link).toBe(`archon://auth?challenge=${encodeURIComponent(challenge)}`);

        const answer = await agent.post('/api/v1/login').send({ response: await alice.createResponse(challenge) });

        expect(answer.body).toStrictEqual({ did: aliceDid });
        expect(answer.headers['set-cookie']).toContainEqual(expect.stringMatching(/^memepool_session=[A-Za-z0-9_-]{43}; Max-Age=\d+; Path=\/; Expires=[^;]+; HttpOnly; SameSite=Strict$/));
        expect((await agent.get('/api/v1/me')).body.did).toBe(aliceDid);
    });

    it('takes an answer once, and only to a challenge of its own', async () => {
        const agent = browser();
        const { challenge } = (await agent.get('/api/v1/challenge')).body;
        const response = await alice.createResponse(challenge);

        expect((await agent.post('/api/v1/login').send({ response })).status).toBe(200);
        expect((await agent.post('/api/v1/login').send({ response })).status).toBe(401);

        const elsewhere = await alice.createResponse(await service.createChallenge());
        expect((await agent.post('/api/v1/login').send({ response: elsewhere })).status).toBe(401);

        const fresh = browser();
        await fresh.get('/api/v1/challenge');
        expect((await fresh.post('/api/v1/login').send({ response: 7 })).status).toBe(400);
        expect((await fresh.post('/api/v1/login').send({ response: 'answer' })).status).toBe(400);
    });

    // A wallet publishes its answer as an asset, whose DID anyone can see.
    it('signs in only the browser that asked for the challenge', async () => {
        const asking = browser();
        const { challenge } = (await asking.get('/api/v1/challenge')).body;
        const response = await alice.createResponse(challenge);

        expect((await request(app).post('/api/v1/login').send({ response })).status).toBe(401);
        const another = browser();
        await another.get('/api/v1/challenge');
        expect((await another.post('/api/v1/login').send({ response })).status).toBe(401);

        expect((await asking.post('/api/v1/login').send({ response })).body).toStrictEqual({ did: aliceDid });
    });

    // An asset's owner can hand it to anyone, without their consent.
    it('does not sign in the identity a response was transferred to', async () => {
        const agent = browser();
        const { challenge } = (await agent.get('/api/v1/challenge')).body;
        const response = await bob.createResponse(challenge);

        expect(await bob.transferAsset(response, aliceDid)).toBe(true);
        expect((await service.verifyResponse(response)).match).toBe(false);

        expect((await agent.post('/api/v1/login').send({ response })).status).toBe(401);
        expect((await agent.get('/api/v1/me')).status).toBe(401);
    });

    // An identity that was once handed an asset can put its own answer in it
    // and hand it back.
    it('does not sign in the creator of an asset that came back holding another identity\'s answer', async () => {
        const agent = browser();
        const { challenge } = (await agent.get('/api/v1/challenge')).body;
        const asset = await alice.createResponse(await service.createChallenge());
        const bobDid = (await bob.resolveDID('bob')).didDocument!.id!;

        expect(await alice.transferAsset(asset, bobDid)).toBe(true);
        const answer = (await bob.resolveDID(await bob.createResponse(challenge))).didDocumentData;
        await bob.updateDID(asset, { ...await bob.resolveDID(asset), didDocumentData: answer });
        expect(await bob.transferAsset(asset, aliceDid)).toBe(true);

        expect((await agent.post('/api/v1/login').send({ response: asset })).status).toBe(401);
        expect((await agent.get('/api/v1/me')).status).toBe(401);
    });

    it('takes a DID as an answer, and not a name', async () => {
        const agent = browser();
        const { challenge } = (await agent.get('/api/v1/challenge')).body;

        await service.addAlias('answer', await alice.createResponse(challenge));
        expect((await agent.post('/api/v1/login').send({ response: 'answer' })).status).toBe(400);
    });

    it('does not take an answer to a challenge that has lapsed', async () => {
        const agent = browser();
        const { challenge } = (await agent.get('/api/v1/challenge')).body;
        const response = await alice.createResponse(challenge);

        clock += 60_000;
        expect((await agent.post('/api/v1/login').send({ response })).status).toBe(401);
    });

    it('asks the node nothing about an answer from a browser with no challenge of its own', async () => {
        const verify = jest.spyOn(service, 'verifyResponse');

        expect((await request(app).post('/api/v1/login').send({ response: 'did:cid:bagaaieranothing' })).status).toBe(401);
        expect((await request(app).post('/api/v1/login').set('Cookie', 'memepool_challenge=made-up').send({ response: 'did:cid:bagaaieranothing' })).status).toBe(401);
        expect(verify).not.toHaveBeenCalled();
    });

    it('refuses an answer that is not one, and a request it cannot read, without failing', async () => {
        const agent = browser();
        await agent.get('/api/v1/challenge');

        expect((await agent.post('/api/v1/login').send({ response: serviceDid })).status).toBe(401);
        expect((await agent.post('/api/v1/login').set('Content-Type', 'application/json').send('{"response":')).status).toBe(400);
        expect((await agent.post('/api/v1/login').send({ response: 'x'.repeat(300_000) })).status).toBe(413);
    });

    it('does not hand one challenge to two browsers', async () => {
        const first = browser();
        const { challenge } = (await first.get('/api/v1/challenge')).body;
        const made = jest.spyOn(service, 'createChallenge').mockResolvedValue(challenge);
        const second = browser();

        expect((await second.get('/api/v1/challenge')).status).toBe(503);
        made.mockRestore();

        const response = await alice.createResponse(challenge);
        expect((await second.post('/api/v1/login').send({ response })).status).toBe(401);
        expect((await first.post('/api/v1/login').send({ response })).body).toStrictEqual({ did: aliceDid });
    });

    it('issues no more challenges in a minute than it is set to', async () => {
        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY], now: () => clock, challengesPerMinute: 2,
        });

        expect((await request(app).get('/api/v1/challenge')).status).toBe(200);
        expect((await request(app).get('/api/v1/challenge')).status).toBe(200);
        expect((await request(app).get('/api/v1/challenge')).status).toBe(429);
        clock += 60_000;
        expect((await request(app).get('/api/v1/challenge')).status).toBe(200);
    });

    it('ends a session that is not used for its lifetime, and at sign-out', async () => {
        const agent = await signIn(alice);

        clock += 59_999;
        const unused = await signIn(bob);

        clock += 1;
        expect((await agent.get('/api/v1/me')).status).toBe(401);
        clock += 59_999;
        expect((await unused.get('/api/v1/me')).status).toBe(401);

        const again = await signIn(alice);
        expect((await again.post('/api/v1/logout')).body).toBe(true);
        expect((await again.get('/api/v1/me')).status).toBe(401);
    });

    it('moves the end of a session in use on, once half its lifetime has passed, up to the longest a session lasts', async () => {
        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY],
            sessionLifetime: 60_000, sessionMaxLifetime: 150_000, challengeLifetime: 60_000, now: () => clock,
        });

        // Used before half its lifetime has passed, a session ends when it would have.
        const early = await signIn(bob);

        clock += 10_000;
        expect((await early.get('/api/v1/me')).status).toBe(200);
        clock += 50_000;
        expect((await early.get('/api/v1/me')).status).toBe(401);

        const agent = await signIn(alice);

        clock += 40_000;
        expect((await agent.get('/api/v1/me')).status).toBe(200);
        clock += 59_000;
        expect((await agent.get('/api/v1/me')).status).toBe(200);
        clock += 50_999;
        expect((await agent.get('/api/v1/me')).status).toBe(200);
        clock += 1;
        expect((await agent.get('/api/v1/me')).status).toBe(401);
    });

    it('gives the cookie the longest lifetime a session can have', async () => {
        const agent = browser();
        const { challenge } = (await agent.get('/api/v1/challenge')).body;
        const answer = await agent.post('/api/v1/login').send({ response: await alice.createResponse(challenge) });
        const cookie = (answer.headers['set-cookie'] as unknown as string[]).find(each => each.startsWith('memepool_session='))!;

        expect(cookie).toMatch(/; Max-Age=2592000;/);
        expect(cookie).toMatch(/; HttpOnly/);
        expect(cookie).toMatch(/; SameSite=Strict/);
    });

    it('keeps sessions across a restart, by the hash of their token, until they end', async () => {
        const sessionStore = new MemorySessionStore();
        const started = () => createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY],
            sessionLifetime: 60_000, sessionSaveDelay: 0, challengeLifetime: 60_000, now: () => clock, sessionStore,
        });
        const tokenOf = async (wallet: Keymaster) => {
            const agent = browser();
            const { challenge } = (await agent.get('/api/v1/challenge')).body;
            const answer = await agent.post('/api/v1/login').send({ response: await wallet.createResponse(challenge) });

            return /^memepool_session=([^;]+)/.exec((answer.headers['set-cookie'] as unknown as string[]).find(each => each.startsWith('memepool_session='))!)![1];
        };
        const me = (token: string) => request(app).get('/api/v1/me').set('Cookie', `memepool_session=${token}`);

        app = started();
        const kept = await tokenOf(alice);
        const out = await tokenOf(bob);

        // The store holds the hash of each token, and never the token.
        const stored = sessionStore.loaded();
        expect(stored.map(([key]) => key).sort()).toStrictEqual([kept, out].map(token => createHash('sha256').update(token).digest('base64url')).sort());
        expect(JSON.stringify(stored)).not.toContain(kept);

        expect((await request(app).post('/api/v1/logout').set('Cookie', `memepool_session=${out}`)).body).toBe(true);
        clock += 40_000;
        expect((await me(kept)).status).toBe(200);

        app = started();
        expect((await me(kept)).body.did).toBe(aliceDid);
        expect((await me(out)).status).toBe(401);

        // The end the session was moved to was kept too.
        clock += 59_000;
        app = started();
        expect((await me(kept)).status).toBe(200);
        clock += 60_000;
        app = started();
        expect((await me(kept)).status).toBe(401);
    });
});

describe('signing in with a wallet that sends its answer to the callback', () => {
    beforeEach(() => {
        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY],
            sessionLifetime: 60_000, challengeLifetime: 60_000, now: () => clock, publicURL: 'https://node.example/memepool/',
        });
    });

    it('names its callback in the challenge', async () => {
        const { challenge } = (await request(app).get('/api/v1/challenge')).body;
        const data = (await service.resolveDID(challenge)).didDocumentData as { challenge: { callback?: string } };

        expect(data.challenge.callback).toBe('https://node.example/memepool/api/v1/callback');
    });

    it('tells the browser that asked who answered, and signs it in when the user confirms', async () => {
        const agent = browser();
        const { challenge } = (await agent.get('/api/v1/challenge')).body;

        const waiting = await agent.post('/api/v1/login').send();
        expect(waiting.status).toBe(202);
        expect(waiting.body).toStrictEqual({ waiting: true });

        // The wallet, which is not the browser and has none of its cookies.
        const sent = await request(app).post('/api/v1/callback').send({ response: await alice.createResponse(challenge) });
        expect(sent.body).toBe(true);
        expect(sent.headers['set-cookie']).toBeUndefined();

        const told = await agent.post('/api/v1/login').send();
        expect(told.body).toStrictEqual({ answered: aliceDid });
        expect(told.headers['set-cookie']).toBeUndefined();
        expect((await agent.get('/api/v1/me')).status).toBe(401);

        expect((await agent.post('/api/v1/login').send({ confirm: 'did:cid:someoneelse' })).body).toStrictEqual({ answered: aliceDid });
        expect((await agent.post('/api/v1/login').send({ confirm: aliceDid })).body).toStrictEqual({ did: aliceDid });
        expect((await agent.get('/api/v1/me')).body.did).toBe(aliceDid);
        // Once.
        expect((await agent.post('/api/v1/login').send({ confirm: aliceDid })).status).toBe(401);
    });

    it('signs in no other browser with that answer', async () => {
        const asking = browser();
        const { challenge } = (await asking.get('/api/v1/challenge')).body;
        const another = browser();
        await another.get('/api/v1/challenge');

        await request(app).post('/api/v1/callback').send({ response: await alice.createResponse(challenge) });

        expect((await request(app).post('/api/v1/login').send({ confirm: aliceDid })).status).toBe(401);
        expect((await another.post('/api/v1/login').send({ confirm: aliceDid })).status).toBe(202);
        expect((await asking.post('/api/v1/login').send({ confirm: aliceDid })).body).toStrictEqual({ did: aliceDid });
    });

    // A challenge is an asset anyone on the network can see and answer.
    it('signs nobody in when someone else has answered the challenge too', async () => {
        const agent = browser();
        const { challenge } = (await agent.get('/api/v1/challenge')).body;

        await request(app).post('/api/v1/callback').send({ response: await bob.createResponse(challenge) });
        await request(app).post('/api/v1/callback').send({ response: await alice.createResponse(challenge) });

        const answer = await agent.post('/api/v1/login').send({ confirm: aliceDid });
        expect(answer.status).toBe(409);
        expect((await agent.get('/api/v1/me')).status).toBe(401);
        expect((await agent.post('/api/v1/login').send({ confirm: aliceDid })).status).toBe(401);
    });

    it('does not sign the user in as someone else who answered first, unless the user says that is them', async () => {
        const agent = browser();
        const { challenge } = (await agent.get('/api/v1/challenge')).body;
        const bobDid = (await bob.resolveDID('bob')).didDocument!.id!;

        await request(app).post('/api/v1/callback').send({ response: await bob.createResponse(challenge) });

        expect((await agent.post('/api/v1/login').send()).body).toStrictEqual({ answered: bobDid });
        expect((await agent.post('/api/v1/login').send({ confirm: aliceDid })).body).toStrictEqual({ answered: bobDid });
        expect((await agent.get('/api/v1/me')).status).toBe(401);
    });

    it('answers a wallet in a browser from another origin, at the callback and nowhere else', async () => {
        const preflight = await request(app).options('/api/v1/callback').set('Origin', 'https://wallet.example').set('Access-Control-Request-Method', 'POST');

        expect(preflight.status).toBe(204);
        expect(preflight.headers['access-control-allow-origin']).toBe('*');
        expect(preflight.headers['access-control-allow-credentials']).toBeUndefined();

        const { challenge } = (await request(app).get('/api/v1/challenge')).body;
        const sent = await request(app).post('/api/v1/callback').set('Origin', 'https://wallet.example').send({ response: await alice.createResponse(challenge) });

        expect(sent.headers['access-control-allow-origin']).toBe('*');
        expect((await request(app).get('/api/v1/config').set('Origin', 'https://wallet.example')).headers['access-control-allow-origin']).toBeUndefined();
        expect((await request(app).options('/api/v1/login').set('Origin', 'https://wallet.example')).headers['access-control-allow-origin']).toBeUndefined();
    });

    it('signs in once when two requests carry the same answer together', async () => {
        const agent = browser();
        const { challenge } = (await agent.get('/api/v1/challenge')).body;
        const response = await alice.createResponse(challenge);
        const both = await Promise.all([agent.post('/api/v1/login').send({ response }), agent.post('/api/v1/login').send({ response })]);

        expect(both.map(each => each.status).sort()).toStrictEqual([200, 401]);
    });

    it('takes at the callback only an answer to a challenge of its own that is as its author made it', async () => {
        const agent = browser();
        const { challenge } = (await agent.get('/api/v1/challenge')).body;
        const callback = (response: unknown) => request(app).post('/api/v1/callback').send({ response });

        expect((await callback(undefined)).status).toBe(400);
        expect((await callback('answer')).status).toBe(400);
        expect((await callback(serviceDid)).status).toBe(401);
        expect((await callback(await alice.createResponse(await service.createChallenge()))).status).toBe(401);

        const transferred = await bob.createResponse(challenge);
        await bob.transferAsset(transferred, aliceDid);
        expect((await callback(transferred)).status).toBe(401);

        expect((await agent.post('/api/v1/login').send()).status).toBe(202);
    });

    it('verifies no more than eight answers at once, and frees a place when one is done or fails', async () => {
        const { challenge } = (await browser().get('/api/v1/challenge')).body;
        const response = await alice.createResponse(challenge);
        const held: { answer: (value: never) => void; fail: (error: Error) => void }[] = [];
        // Resolves once the verifier has been asked `count` times.
        const waiters: { count: number; resolve: () => void }[] = [];
        const asked = (count: number) => new Promise<void>(resolve => {
            if (held.length >= count) {
                resolve();
                return;
            }
            waiters.push({ count, resolve });
        });
        const verify = jest.spyOn(service, 'verifyResponse').mockImplementation(
            () => new Promise((answer, fail) => {
                held.push({ answer, fail });
                waiters.filter(each => held.length >= each.count).forEach(each => each.resolve());
            }) as never,
        );
        const callback = () => request(app).post('/api/v1/callback').send({ response });
        // How many of the requests sent so far have been answered.
        let answered = 0;
        const sent = () => callback().then(answer => { answered += 1; return answer.status; });
        const settled = async (count: number) => {
            while (answered < count) {
                await new Promise(resolve => setImmediate(resolve));
            }
        };

        const eight = Array.from({ length: 8 }, sent);
        await asked(8);
        expect(verify).toHaveBeenCalledTimes(8);

        expect((await callback()).status).toBe(429);
        expect(verify).toHaveBeenCalledTimes(8);

        // One is refused by the verifier, and one fails outright.
        held[0].answer({ match: false, challenge } as never);
        held[1].fail(new Error('node unreachable'));
        await settled(2);

        const two = [sent(), sent()];
        await asked(10);
        expect(verify).toHaveBeenCalledTimes(10);
        expect((await callback()).status).toBe(429);

        for (const each of held.slice(2)) {
            each.answer({ match: false, challenge } as never);
        }
        expect((await Promise.all([...eight, ...two])).sort()).toStrictEqual([401, 401, 401, 401, 401, 401, 401, 401, 401, 500]);

        verify.mockRestore();
        expect((await callback()).status).toBe(200);
    });

    it('does not keep an answer past the challenge\'s lifetime', async () => {
        const agent = browser();
        const { challenge } = (await agent.get('/api/v1/challenge')).body;

        await request(app).post('/api/v1/callback').send({ response: await alice.createResponse(challenge) });
        clock += 60_000;
        expect((await agent.post('/api/v1/login').send({ confirm: aliceDid })).status).toBe(401);
    });

    it('still takes an answer carried back by hand', async () => {
        const agent = browser();
        const { challenge } = (await agent.get('/api/v1/challenge')).body;

        expect((await agent.post('/api/v1/login').send({ response: await alice.createResponse(challenge) })).body).toStrictEqual({ did: aliceDid });
    });
});

describe('the pages', () => {
    it('serves none, and no route under the API as a page, when it has no pages', async () => {
        expect((await request(app).get('/')).status).toBe(404);
        // Under the API's own prefix, a route nobody has is not told from one that needs a session.
        expect((await request(app).get('/api/v1/no-such-route')).status).toBe(401);
        expect((await request(app).get('/api/v2/ready')).body).toStrictEqual({ error: 'no such route' });
    });
});

describe('the user\'s grant', () => {
    it('asks for a grant to the service\'s DID, sees it pending, then publishes under it', async () => {
        const agent = await signIn(alice);
        const before = (await agent.get('/api/v1/me')).body;

        expect(before).toMatchObject({ did: aliceDid, pending: [] });
        expect(await asked(before.link)).toMatchObject({ client: serviceDid, request: { name: 'Memepool' } });
        expect((await agent.post('/api/v1/objects').send({ kind: 'post', text: 'Too soon.' })).status).toBe(403);

        const grantDid = await grant(alice, before.link);
        expect((await agent.get('/api/v1/me')).body).toMatchObject({ did: aliceDid, pending: [grantDid] });
        expect((await agent.post('/api/v1/objects').send({ kind: 'post', text: 'Still too soon.' })).status).toBe(403);

        await anchor();
        expect((await agent.get('/api/v1/me')).body).toStrictEqual({ did: aliceDid, grant: grantDid, registry: REGISTRY, held: [{ did: grantDid, registry: REGISTRY }], kinds: everyKind(grantDid) });
    }, 120_000);

    it('does not publish for one user under another\'s grant', async () => {
        await granted(alice);
        const other = await signIn(bob);

        expect((await other.get('/api/v1/me')).body.grant).toBeUndefined();
        expect((await other.post('/api/v1/objects').send({ kind: 'post', text: 'As Alice?' })).status).toBe(403);
    }, 120_000);

    it('stops publishing once the user revokes the grant', async () => {
        const { agent, grantDid } = await granted(alice);

        expect(await alice.revokeDID(grantDid)).toBe(true);
        await anchor();

        expect((await agent.post('/api/v1/objects').send({ kind: 'post', text: 'After.' })).status).toBe(403);
        expect((await agent.get('/api/v1/me')).body.link).toMatch(/^archon:\/\/auth\?grant=/);
    }, 120_000);
});

describe('a grant that ended', () => {
    it('says nothing of one where the user never made a grant', async () => {
        const agent = await signIn(alice);

        expect((await agent.get('/api/v1/me')).body.ended).toBeUndefined();
    });

    it('says that a grant expired, and when', async () => {
        const agent = await signIn(alice);
        const grantDid = await grant(alice, (await agent.get('/api/v1/me')).body.link, { expiresAt: '2026-11-02T12:00:00.000Z' });
        await anchor();
        clock = Date.UTC(2026, 10, 3);

        const me = (await (await signIn(alice)).get('/api/v1/me')).body;

        expect(me.grant).toBeUndefined();
        expect(me.ended).toStrictEqual({ did: grantDid, registry: REGISTRY, how: 'expired', at: '2026-11-02T12:00:00.000Z' });
    }, 120_000);

    it('says that a grant was ended, at the time of the block that anchored the version that ended it', async () => {
        const { agent, grantDid } = await granted(alice);

        // A version that is no scope update ends the grant, and leaves its data to be found.
        expect(await alice.mergeData(grantDid, { note: 'not a scope' })).toBe(true);
        await anchor();

        expect((await agent.get('/api/v1/me')).body.ended).toStrictEqual({ did: grantDid, registry: REGISTRY, how: 'ended', at: blockTime(block) });
    }, 120_000);

    it('says that a grant expired where it was ended only after its expiry', async () => {
        const agent = await signIn(alice);
        const grantDid = await grant(alice, (await agent.get('/api/v1/me')).body.link, { expiresAt: '2026-11-02T02:00:00.000Z' });
        await anchor();
        expect(await alice.mergeData(grantDid, { note: 'not a scope' })).toBe(true);
        await anchor();
        clock = Date.UTC(2026, 10, 3);

        expect((await (await signIn(alice)).get('/api/v1/me')).body.ended).toStrictEqual({ did: grantDid, registry: REGISTRY, how: 'expired', at: '2026-11-02T02:00:00.000Z' });
    }, 120_000);

    it('says nothing of a grant deleted in the wallet, which is no longer found by who made it', async () => {
        const { agent, grantDid } = await granted(alice);

        expect(await alice.revokeDID(grantDid)).toBe(true);
        await anchor();

        expect((await agent.get('/api/v1/me')).body.ended).toBeUndefined();
    }, 120_000);

    it('names the grant that ended last', async () => {
        const agent = await signIn(alice);
        const link = (await agent.get('/api/v1/me')).body.link;
        const later = await grant(alice, link, { expiresAt: '2026-11-02T18:00:00.000Z' });
        await grant(alice, link, { expiresAt: '2026-11-02T12:00:00.000Z' });
        await anchor();
        clock = Date.UTC(2026, 10, 3);

        expect((await (await signIn(alice)).get('/api/v1/me')).body.ended).toStrictEqual({ did: later, registry: REGISTRY, how: 'expired', at: '2026-11-02T18:00:00.000Z' });
    }, 120_000);

    it('says nothing of one while another grant is in force', async () => {
        const agent = await signIn(alice);
        await grant(alice, (await agent.get('/api/v1/me')).body.link, { expiresAt: '2026-11-02T12:00:00.000Z' });
        const lasting = await alice.createAsset({ memeplexGrant: { v: 1, client: serviceDid } }, { registry: REGISTRY });
        await anchor();
        clock = Date.UTC(2026, 10, 3);

        expect((await (await signIn(alice)).get('/api/v1/me')).body).toStrictEqual({ did: aliceDid, grant: lasting, registry: REGISTRY, held: [{ did: lasting, registry: REGISTRY }], kinds: everyKind(lasting) });
    }, 120_000);

    it('says of a new grant that it waits, and of the one before that it ended', async () => {
        const agent = await signIn(alice);
        const expired = await grant(alice, (await agent.get('/api/v1/me')).body.link, { expiresAt: '2026-11-02T12:00:00.000Z' });
        await anchor();
        clock = Date.UTC(2026, 10, 3);
        const again = await signIn(alice);
        const next = await grant(alice, (await again.get('/api/v1/me')).body.link);

        expect((await again.get('/api/v1/me')).body).toMatchObject({
            pending: [next], ended: { did: expired, registry: REGISTRY, how: 'expired', at: '2026-11-02T12:00:00.000Z' },
        });
    }, 120_000);
});

describe('a user with more than one grant', () => {
    it('publishes under the earliest, and changes each object under the grant it was published under', async () => {
        const { agent, grantDid: first } = await granted(alice);
        const { did: early } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'Under the first.' })).body;
        await anchor();

        const second = await alice.createAsset({ memeplexGrant: { v: 1, client: serviceDid } }, { registry: REGISTRY });
        await anchor();
        expect((await agent.get('/api/v1/me')).body).toStrictEqual({
            did: aliceDid, grant: first, registry: REGISTRY, others: [second], held: [{ did: first, registry: REGISTRY }, { did: second, registry: REGISTRY }],
            kinds: everyKind(first),
        });

        expect(await alice.revokeDID(first)).toBe(true);
        await anchor();
        expect((await agent.get('/api/v1/me')).body).toStrictEqual({ did: aliceDid, grant: second, registry: REGISTRY, held: [{ did: second, registry: REGISTRY }], kinds: everyKind(second) });

        const { did: late } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'Under the second.' })).body;
        await anchor();
        expect(await client.publication(late)).toMatchObject({ state: 'published' });

        // A change under another grant than the object's would not be
        // attributed, so an object held under a grant that ended is continued
        // under the grant in force, and the continuation is changed from then on.
        const edited = await agent.put(`/api/v1/objects/${early}`).send({ kind: 'post', text: 'Edited.' });

        expect(edited.body).toStrictEqual({ did: expect.any(String), continued: true });
        expect(await objectOf(edited.body.did)).toMatchObject({ grant: second, continues: early, text: 'Edited.' });
        // The continuation is not the publication's head until it is anchored, so the user waits on it.
        expect((await agent.delete(`/api/v1/objects/${early}`)).body).toStrictEqual({ did: edited.body.did, continued: true });
        expect(await objectOf(early)).toMatchObject({ grant: first, text: 'Under the first.' });
        expect((await agent.delete(`/api/v1/objects/${late}`)).body).toStrictEqual({ did: late });
    }, 120_000);

    it('lists a publication to move once, by its head, and not the object a continuation superseded', async () => {
        const { agent, grantDid: first } = await granted(alice);
        const { did: early } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'Under the first.' })).body;
        await anchor();
        const second = await alice.createAsset({ memeplexGrant: { v: 1, client: serviceDid } }, { registry: REGISTRY });
        await anchor();
        expect(await alice.revokeDID(first)).toBe(true);
        await anchor();

        const { did: made } = (await agent.put(`/api/v1/objects/${early}`).send({ kind: 'post', text: 'Edited.' })).body;
        await anchor();
        expect(await client.publication(early)).toMatchObject({ state: 'published', head: made });

        // The service holds both objects for the user, and the publication is one, at its head.
        const moves = (await agent.get('/api/v1/moves')).body;

        expect(moves.held).toBe(1);
        expect(moves.destinations).toContainEqual({ to: 'own', objects: [made], left: [] });
        expect(moves.destinations.flatMap((each: { objects: string[] }) => each.objects)).not.toContain(early);
        expect(second).toBeDefined();
    }, 120_000);
});

describe('a grant that allows some kinds', () => {
    async function narrowed(actions: string[]) {
        const agent = await signIn(alice);
        const grantDid = await grant(alice, (await agent.get('/api/v1/me')).body.link, { actions });

        await anchor();

        return { agent, grantDid };
    }

    it('says what the grant allows, publishes that, and refuses the rest before anything is created', async () => {
        const { agent, grantDid } = await narrowed(['memeplex:post', 'memeplex:tag']);

        expect((await agent.get('/api/v1/me')).body).toStrictEqual({
            did: aliceDid, grant: grantDid, registry: REGISTRY, actions: ['memeplex:post', 'memeplex:tag'],
            held: [{ did: grantDid, registry: REGISTRY, actions: ['memeplex:post', 'memeplex:tag'] }],
            kinds: { post: grantDid, paper: grantDid, tag: grantDid },
        });

        const posted = await agent.post('/api/v1/objects').send({ kind: 'post', text: 'Allowed.' });
        expect(posted.status).toBe(200);
        await anchor();
        const targetVersion = (await client.publication(posted.body.did)).versions[0].opid;

        const queued = (await gatekeeper.getQueue(REGISTRY)).length;
        const refused = await agent.post('/api/v1/objects').send({ kind: 'rating', target: posted.body.did, targetVersion, rating: 1, min: 0, max: 1 });

        expect(refused.status).toBe(403);
        expect(refused.body).toStrictEqual({ error: 'your grant does not allow a rating' });
        expect(await gatekeeper.getQueue(REGISTRY)).toHaveLength(queued);
        // A kind the rules do not know, or that is no string, is not a matter of scope.
        expect((await agent.post('/api/v1/objects').send({ kind: 'essay', text: 'x' })).status).toBe(400);
        expect((await agent.post('/api/v1/objects').send({ kind: ['rating'], target: posted.body.did, targetVersion, rating: 1, min: 0, max: 1 })).status).toBe(400);
    }, 120_000);

    it('says of each grant in force when it expires, where it does', async () => {
        const agent = await signIn(alice);
        const expiring = await grant(alice, (await agent.get('/api/v1/me')).body.link, { expiresAt: '2099-01-01T00:00:00Z' });
        await anchor();

        expect((await agent.get('/api/v1/me')).body).toStrictEqual({
            did: aliceDid, grant: expiring, registry: REGISTRY, held: [{ did: expiring, registry: REGISTRY, expiresAt: '2099-01-01T00:00:00Z' }],
            kinds: everyKind(expiring),
        });
    }, 120_000);

    it('publishes under whichever of the reader\'s grants allows the kind, and lists what they allow between them', async () => {
        const { agent, grantDid: posts } = await narrowed(['memeplex:post']);
        const ratings = await alice.createAsset({ memeplexGrant: { v: 1, client: serviceDid, actions: ['memeplex:rate'] } }, { registry: REGISTRY });
        await anchor();

        expect((await agent.get('/api/v1/me')).body).toMatchObject({
            grant: posts, others: [ratings], actions: ['memeplex:post', 'memeplex:rate'],
            held: [{ did: posts, actions: ['memeplex:post'] }, { did: ratings, actions: ['memeplex:rate'] }],
        });

        const posted = await agent.post('/api/v1/objects').send({ kind: 'post', text: 'A post.' });
        await anchor();
        const targetVersion = (await client.publication(posted.body.did)).versions[0].opid;
        const rated = await agent.post('/api/v1/objects').send({ kind: 'rating', target: posted.body.did, targetVersion, rating: 1, min: 0, max: 1 });
        await anchor();

        expect(await client.publication(rated.body.did)).toMatchObject({ state: 'published', memeplex: { grant: ratings } });
        expect((await agent.post('/api/v1/objects').send({ kind: 'tag', target: posted.body.did, targetVersion, tag: 'x' })).status).toBe(403);
    }, 120_000);

    it('says of a grant in force what it no longer allows, until it allows it again', async () => {
        const { agent, grantDid } = await granted(alice);

        expect((await agent.get('/api/v1/me')).body.held).toStrictEqual([{ did: grantDid, registry: REGISTRY }]);

        expect(await alice.updateGrant(grantDid, { actions: ['memeplex:post'] })).toBe(true);
        await anchor();
        expect((await agent.get('/api/v1/me')).body.held).toStrictEqual([{
            did: grantDid, registry: REGISTRY, actions: ['memeplex:post'], narrowed: ['memeplex:reply', 'memeplex:rate', 'memeplex:tag', 'memeplex:feed', 'memeplex:collection'],
        }]);

        expect(await alice.updateGrant(grantDid, { actions: null })).toBe(true);
        await anchor();
        expect((await agent.get('/api/v1/me')).body.held).toStrictEqual([{ did: grantDid, registry: REGISTRY }]);
    }, 120_000);

    it('lists no actions when one of the reader\'s grants allows every kind', async () => {
        const { agent } = await narrowed(['memeplex:post']);
        await alice.createAsset({ memeplexGrant: { v: 1, client: serviceDid } }, { registry: REGISTRY });
        await anchor();

        expect((await agent.get('/api/v1/me')).body.actions).toBeUndefined();
    }, 120_000);
});

describe('the registries the service can publish on', () => {
    const on = (registries: string[]) => createMemepoolApp({
        grantsKept: 0,
        client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, now: () => clock, registries,
    });

    it('lists them in the grant request it shows', async () => {
        app = on(['BTC:mainnet', 'ZEC:mainnet']);
        const agent = await signIn(alice);

        expect(await asked((await agent.get('/api/v1/me')).body.link)).toMatchObject({
            client: serviceDid, request: { registries: ['BTC:mainnet', 'ZEC:mainnet'] },
        });
    });

    it('shows a session one request, and makes another when that one nears its end', async () => {
        app = on(['BTC:mainnet']);
        const agent = await signIn(alice);
        const other = await signIn(bob);
        const first = (await agent.get('/api/v1/me')).body.link;

        expect((await agent.get('/api/v1/me')).body.link).toBe(first);
        expect((await other.get('/api/v1/me')).body.link).not.toBe(first);

        // Two reads at once share the request being made.
        const third = await signIn((await keymasterFor('carol')).keymaster);
        const [one, two] = await Promise.all([third.get('/api/v1/me'), third.get('/api/v1/me')]);
        expect(one.body.link).toBe(two.body.link);

        clock += 49 * 60_000;
        expect((await agent.get('/api/v1/me')).body.link).toBe(first);
        clock += 2 * 60_000;
        expect((await agent.get('/api/v1/me')).body.link).not.toBe(first);
    });

    it('asks for no grant on a node with no registry a grant may be on, and says so', async () => {
        app = on([]);
        const agent = await signIn(alice);

        expect((await agent.get('/api/v1/me')).body).toStrictEqual({
            did: aliceDid, pending: [], unavailable: 'this node supports no registry a grant may be made on',
        });
    });

    it('does not wait on a grant that is on a registry its node lacks', async () => {
        app = on(['ZEC:mainnet']);
        const agent = await signIn(alice);
        const before = (await agent.get('/api/v1/me')).body;

        // On a registry the service cannot publish on, and not anchored yet.
        await alice.createAsset({ memeplexGrant: { v: 1, client: serviceDid } }, { registry: REGISTRY });
        const after = (await agent.get('/api/v1/me')).body;

        expect(after.pending).toStrictEqual([]);
        expect(after.link).toMatch(/^archon:\/\/auth\?grant=/);
        expect(before.pending).toStrictEqual([]);
    }, 120_000);

    it('asks its node each time, and keeps a registry the node has dropped for a while', async () => {
        let supported = ['hyperswarm', 'BTC:mainnet'];
        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, now: () => clock,
            registries: async () => supported,
        });
        const { grantDid } = await granted(alice);
        const agent = await signIn(alice);

        expect((await agent.get('/api/v1/me')).body.grant).toBe(grantDid);

        // The node drops a registry while its queue is full.
        supported = ['hyperswarm'];
        expect((await agent.get('/api/v1/me')).body.grant).toBe(grantDid);

        // And one the node gains is one the service asks for.
        supported = ['hyperswarm', 'ZEC:mainnet'];
        await alice.revokeDID(grantDid);
        await anchor();
        expect(await asked((await agent.get('/api/v1/me')).body.link)).toMatchObject({ request: { registries: ['BTC:mainnet', 'ZEC:mainnet'] } });
    }, 120_000);

    it('does not take a grant on a registry its node lacks as one to publish under', async () => {
        const { grantDid } = await granted(alice);

        app = on(['ZEC:mainnet']);
        const elsewhere = await signIn(alice);
        const me = (await elsewhere.get('/api/v1/me')).body;

        expect(me.grant).toBeUndefined();
        expect(me.link).toMatch(/^archon:\/\/auth\?grant=/);
        expect((await elsewhere.post('/api/v1/objects').send({ kind: 'post', text: 'Unreachable.' })).status).toBe(403);

        app = on(['BTC:mainnet']);
        const here = await signIn(alice);
        expect((await here.get('/api/v1/me')).body.grant).toBe(grantDid);
    }, 120_000);
});

describe('publishing', () => {
    it('publishes, edits and withdraws what the signed-in user writes, as that user', async () => {
        const { agent, grantDid } = await granted(alice);
        const created = await agent.post('/api/v1/objects').send({ kind: 'post', text: 'Every post is a DID.', author: 'did:cid:someoneelse' });

        expect(created.status).toBe(200);
        const { did } = created.body;
        await anchor();
        expect(await client.publication(did)).toMatchObject({ state: 'published', memeplex: { author: aliceDid, grant: grantDid, text: 'Every post is a DID.' } });

        expect((await agent.put(`/api/v1/objects/${did}`).send({ kind: 'post', text: 'Edited.' })).body).toStrictEqual({ did });
        await anchor();
        expect(await client.publication(did)).toMatchObject({ state: 'published', current: 1, memeplex: { text: 'Edited.' } });

        expect((await agent.delete(`/api/v1/objects/${did}`)).body).toStrictEqual({ did });
        await anchor();
        expect((await client.publication(did)).state).toBe('withdrawn');
    }, 120_000);

    it('says where an object of the user\'s stands: waiting, published, withdrawn, or never to be', async () => {
        const { agent, grantDid } = await granted(alice);
        const stateOf = async (did: string, by = agent) => (await by.get(`/api/v1/objects/${encodeURIComponent(did)}/state`)).body;
        const { did } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'A post.' })).body;

        expect(await stateOf(did)).toStrictEqual({ state: 'pending', registry: REGISTRY });
        await anchor();
        expect(await stateOf(did)).toStrictEqual({ state: 'published', registry: REGISTRY });

        await agent.delete(`/api/v1/objects/${did}`);
        await anchor();
        expect(await stateOf(did)).toStrictEqual({ state: 'withdrawn', registry: REGISTRY });

        // An object made under a grant whose revocation is anchored before it is never published.
        const late = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'Too late.' })).body.did;
        await alice.revokeDID(grantDid);
        await anchor(operation => operation.did === grantDid);
        await anchor();
        expect(await stateOf(late)).toStrictEqual({ state: 'none', registry: REGISTRY });

        // Saying so reads the object and its grant, and no other user's grants.
        const every = jest.spyOn(client, 'grantsFrom');
        await stateOf(late);
        expect(every).not.toHaveBeenCalled();
        every.mockRestore();
    }, 120_000);

    it('says nothing of an object that is another user\'s, that it did not publish, or to nobody signed in', async () => {
        const { agent } = await granted(alice);
        const { did } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'A post.' })).body;
        const other = await signIn(bob);
        const stateOf = (of: string, by: { get: (path: string) => request.Test }) => by.get(`/api/v1/objects/${encodeURIComponent(of)}/state`);

        expect((await stateOf(did, other)).status).toBe(404);
        expect((await stateOf(did, request(app))).status).toBe(401);
        // An asset of the user's own that the service did not make, an identity, and what is no DID.
        expect((await stateOf(await alice.createAsset({ memeplex: { v: 1, kind: 'post', author: aliceDid, grant: 'did:cid:any', text: 'x' } }, { registry: 'hyperswarm' }), agent)).status).toBe(404);
        expect((await stateOf(aliceDid, agent)).status).toBe(404);
        expect((await stateOf('memepool', agent)).status).toBe(404);
    }, 120_000);

    it('refuses what is not a valid object, and an edit that would change what an object is', async () => {
        const { agent } = await granted(alice);
        const { did } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'A post.' })).body;

        expect((await agent.post('/api/v1/objects').send({ kind: 'post' })).status).toBe(400);
        expect((await agent.post('/api/v1/objects').send([1])).status).toBe(400);
        expect((await agent.post('/api/v1/objects').send({ kind: 'essay', text: 'x' })).body).toStrictEqual({ error: 'not a valid essay: kind' });
        expect((await agent.put(`/api/v1/objects/${did}`).send({ kind: 'paper', title: 'x' })).status).toBe(400);
    }, 120_000);

    it('publishes a reply, a tag and a rating on a passage of their target, and refuses a passage that is empty or backwards', async () => {
        const { agent } = await granted(alice);
        const text = 'Every post on Memepool is a DID.';
        const { did: target } = (await agent.post('/api/v1/objects').send({ kind: 'post', text })).body;
        await anchor();
        const targetVersion = (await client.publication(target)).versions[0].opid;
        const passage = { start: 14, end: 22, exact: 'Memepool' };
        const about = { target, targetVersion, passage };

        const made = [
            await agent.post('/api/v1/objects').send({ kind: 'reply', ...about, text: 'On the name.' }),
            await agent.post('/api/v1/objects').send({ kind: 'tag', ...about, tag: 'name' }),
            await agent.post('/api/v1/objects').send({ kind: 'rating', ...about, rating: 1, min: 0, max: 1 }),
        ];

        expect(made.map(each => each.status)).toStrictEqual([200, 200, 200]);
        await anchor();
        for (const each of made) {
            expect(await client.publication(each.body.did)).toMatchObject({ state: 'published', memeplex: { passage } });
        }

        const queued = (await gatekeeper.getQueue(REGISTRY)).length;

        for (const wrong of [{ start: 22, end: 14, exact: 'Memepool' }, { start: 14, end: 14, exact: '' }]) {
            expect((await agent.post('/api/v1/objects').send({ kind: 'reply', target, targetVersion, passage: wrong, text: 'Wrong.' })).status).toBe(400);
        }
        expect(await gatekeeper.getQueue(REGISTRY)).toHaveLength(queued);
    }, 120_000);

    // The service does not publish feeds: it publishes only content it has
    // stored, and the only content it stores from a request is an article's body.
    it('refuses a feed, whatever its content, and creates nothing', async () => {
        const { agent } = await granted(alice);
        const queued = (await gatekeeper.getQueue(REGISTRY)).length;
        const lists = { cid: 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy', type: 'application/json', bytes: 10 };

        for (const feed of [
            { kind: 'feed', title: 'Reading', content: lists },
            { kind: 'feed', title: 'Reading', body: '{"feed":1}' },
            { kind: 'feed', title: 'Reading' },
        ]) {
            const refused = await agent.post('/api/v1/objects').send(feed);

            expect(refused.status).toBe(400);
        }
        expect(await gatekeeper.getQueue(REGISTRY)).toHaveLength(queued);
    }, 120_000);

    it('answers 502 when the node refuses an operation', async () => {
        const { agent } = await granted(alice);

        expect((await agent.post('/api/v1/objects').send({ kind: 'post', text: 'A post.', extra: 'x'.repeat(100_000) })).status).toBe(502);
    }, 120_000);

    it('lets a user change or withdraw only what is theirs', async () => {
        const { agent } = await granted(alice);
        const { agent: other } = await granted(bob);
        const { did } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'Alice\'s.' })).body;
        await anchor();

        expect((await other.delete(`/api/v1/objects/${did}`)).status).toBe(400);
        expect((await other.put(`/api/v1/objects/${did}`).send({ kind: 'post', text: 'Bob\'s now.' })).status).toBe(400);
        expect((await other.delete('/api/v1/objects/did:cid:bagaaieranothing')).status).toBe(404);
        expect((await agent.delete(`/api/v1/objects/${did}`)).status).toBe(200);
    }, 120_000);

    // What a user publishes under their own key, with no grant, is theirs and
    // not the service's to change: the service continues it instead.
    it('continues what the user published under their own key, and leaves the object itself as it is', async () => {
        const { agent, grantDid } = await granted(alice);
        const own = await alice.createAsset({ memeplex: { v: 1, kind: 'post', author: aliceDid, text: 'My own.' } }, { registry: REGISTRY });
        await anchor();

        expect((await agent.get(`/api/v1/objects/${encodeURIComponent(own)}/state`)).status).toBe(404);

        const edited = await agent.put(`/api/v1/objects/${own}`).send({ kind: 'post', text: 'Edited here.' });

        expect(edited.body).toStrictEqual({ did: expect.any(String), continued: true });
        expect(await objectOf(own)).toStrictEqual({ v: 1, kind: 'post', author: aliceDid, text: 'My own.' });
        expect(await objectOf(edited.body.did)).toStrictEqual({
            v: 1, kind: 'post', author: aliceDid, grant: grantDid, text: 'Edited here.', continues: own, continuesVersion: (await client.publication(own)).versions[0].opid,
        });
        await anchor();
        expect(await client.publication(own)).toMatchObject({ state: 'published', chain: [own, edited.body.did], head: edited.body.did, memeplex: { text: 'Edited here.' } });
        expect((await agent.get(`/api/v1/objects/${encodeURIComponent(own)}/state`)).body).toStrictEqual({ state: 'published', registry: REGISTRY });
    }, 120_000);

    // The service changes what it holds now under one of the user's grants to
    // it, whoever created it.
    it('edits, withdraws and reports on an object another client of the user\'s hands to it', async () => {
        const { agent, grantDid } = await granted(alice);
        const { keymaster: readerKeymaster } = await keymasterFor('reader');
        const reader = new MemeplexClient({ keymaster: readerKeymaster, gatekeeper, identity: 'reader' });
        const { link } = await reader.requestGrant({ name: 'Reader', registries: [REGISTRY] });
        const readerGrant = await grant(alice, link);
        await anchor();
        const theirs = (await reader.grantsFrom(aliceDid)).find(each => each.did === readerGrant)!;
        const usableGrant = { did: theirs.did, user: aliceDid, registry: REGISTRY };
        const stateOf = async (did: string) => (await agent.get(`/api/v1/objects/${encodeURIComponent(did)}/state`));
        const unstored = { cid: await gatekeeper.addText('stored by the other client'), type: 'text/markdown', bytes: 26 };
        const post = await reader.publish(usableGrant, { kind: 'post', text: 'From another client.' });
        const article = await reader.publish(usableGrant, { kind: 'post', title: 'Elsewhere', content: unstored });
        await anchor();

        expect((await stateOf(post)).status).toBe(404);

        await reader.handOver(post, grantDid);
        await reader.handOver(article, grantDid);
        await anchor();

        expect((await stateOf(post)).body).toStrictEqual({ state: 'published', registry: REGISTRY });
        expect((await agent.put(`/api/v1/objects/${post}`).send({ kind: 'post', text: 'Edited here.' })).status).toBe(200);
        await anchor();
        expect(await client.publication(post)).toMatchObject({ state: 'published', current: 2, memeplex: { grant: grantDid, text: 'Edited here.' } });

        // An edit keeps the body the other client stored, takes no other
        // reference, and stores a body it is sent.
        const other = { cid: await gatekeeper.addText('stored by nobody here'), type: 'text/markdown', bytes: 21 };
        expect((await agent.put(`/api/v1/objects/${article}`).send({ kind: 'post', title: 'Retitled', content: other })).status).toBe(400);
        expect((await agent.put(`/api/v1/objects/${article}`).send({ kind: 'post', title: 'Retitled', content: unstored })).status).toBe(200);
        expect(await objectOf(article)).toMatchObject({ grant: grantDid, title: 'Retitled', content: unstored });
        expect((await agent.put(`/api/v1/objects/${article}`).send({ kind: 'post', title: 'Retitled', body: 'Stored here.' })).status).toBe(200);

        expect((await agent.delete(`/api/v1/objects/${post}`)).status).toBe(200);
        await anchor();
        expect((await stateOf(post)).body).toStrictEqual({ state: 'withdrawn', registry: REGISTRY });
    }, 120_000);

    it('does not change or report on an object it handed to its author, and withdraws the publication by continuing it', async () => {
        const { agent } = await granted(alice);
        const { did } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'Handed on.' })).body;
        await anchor();

        await client.handOver(did);
        await anchor();

        expect(await client.publication(did)).toMatchObject({ state: 'published', current: 1 });
        expect((await agent.get(`/api/v1/objects/${encodeURIComponent(did)}/state`)).status).toBe(404);

        const withdrawn = await agent.delete(`/api/v1/objects/${did}`);

        expect(withdrawn.body).toStrictEqual({ did: expect.any(String), continued: true });
        expect((await gatekeeper.resolveDID(did)).didDocumentMetadata?.deactivated).toBeFalsy();
        expect((await gatekeeper.resolveDID(withdrawn.body.did)).didDocumentMetadata?.deactivated).toBe(true);
        await anchor();
        expect(await client.publication(withdrawn.body.did)).toMatchObject({ state: 'withdrawn', did, head: withdrawn.body.did });
    }, 120_000);
});

// A user edits and withdraws a publication of theirs that another client, or
// their own key, holds: the service continues its head here, under the user's
// grant to it. docs/plans/memeplex-1436.md, "Continuing a publication".
describe('a publication another site holds', () => {
    let reader: MemeplexClient;
    // The CIDs the service read from the node to store again.
    let read: string[];
    // Whether the indexer answers.
    let offline: boolean;

    // The indexer, from an index filled with every DID the node has, as the
    // indexer fills one.
    const indexed = async () => {
        const index = new MemeplexIndex();
        const dids = await gatekeeper.getDIDs() as string[];
        const histories = await gatekeeper.resolveVersions(dids);

        dids.forEach((did, at) => index.put(did, histories[at] as never));

        return index;
    };

    beforeEach(async () => {
        read = [];
        offline = false;
        const { keymaster: readerKeymaster } = await keymasterFor('reader');

        reader = new MemeplexClient({ keymaster: readerKeymaster, gatekeeper, identity: 'reader' });
        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY],
            sessionLifetime: 60_000, challengeLifetime: 60_000, now: () => clock,
            content: { ...content, text: async (cid: string) => { read.push(cid); return gatekeeper.getText(cid).catch(() => null); } },
            files: { ...files, data: async (cid: string) => { read.push(cid); return gatekeeper.getData(cid).catch(() => null); } },
            indexer: {
                publication: async (did: string) => {
                    if (offline) {
                        throw new Error('the indexer did not answer');
                    }

                    return (await indexed()).publication(did);
                },
            },
        });
    });

    // Alice signed in to the service with a grant to it, and a grant of hers
    // to the reader, another client, both anchored.
    async function readerHolds() {
        const { agent, grantDid } = await granted(alice);
        const { link } = await reader.requestGrant({ name: 'Reader', registries: [REGISTRY] });
        const readerGrant = await grant(alice, link);

        await anchor();

        return { agent, grantDid, theirs: { did: readerGrant, user: aliceDid, registry: REGISTRY } };
    }

    const stateOf = async (agent: ReturnType<typeof browser>, did: string) => (await agent.get(`/api/v1/objects/${encodeURIComponent(did)}/state`)).body;

    it('continues a publication the other client holds to edit it, and edits the continuation from then on', async () => {
        const { agent, grantDid, theirs } = await readerHolds();
        const post = await reader.publish(theirs, { kind: 'post', text: 'From the reader.' });
        await anchor();
        const version = (await client.publication(post)).versions[0].opid;
        const target = async () => (await agent.get(`/api/v1/objects/${post}/target`)).body;

        expect(await target()).toStrictEqual({ did: post });

        const edited = await agent.put(`/api/v1/objects/${post}`).send({ kind: 'post', text: 'Edited here.' });

        expect(edited.body).toStrictEqual({ did: expect.any(String), continued: true });
        const made = edited.body.did;

        // Any browser of the user's learns that a change is made to the continuation, which waits.
        expect(await target()).toStrictEqual({ did: made, continued: true });

        expect(await objectOf(made)).toStrictEqual({
            v: 1, kind: 'post', author: aliceDid, grant: grantDid, text: 'Edited here.', continues: post, continuesVersion: version,
        });
        expect(await stateOf(agent, made)).toStrictEqual({ state: 'pending', registry: REGISTRY });

        // A second edit while the first waits is made to the continuation, which
        // the indexer does not show yet, and not to another continuation.
        expect((await agent.put(`/api/v1/objects/${post}`).send({ kind: 'post', text: 'Edited again.' })).body).toStrictEqual({ did: made, continued: true });
        expect(await client.continuationsOf(post)).toStrictEqual([made]);
        await anchor();

        // The indexer and the verifier read one publication, whose head is the continuation.
        expect((await indexed()).publication(post)).toMatchObject({ state: 'published', did: post, chain: [post, made], head: made, memeplex: { text: 'Edited again.' } });
        expect(await client.publication(made)).toMatchObject({ state: 'published', did: post, head: made });
        expect(await stateOf(agent, post)).toStrictEqual({ state: 'published', registry: REGISTRY });
        expect(await objectOf(post)).toMatchObject({ grant: theirs.did, text: 'From the reader.' });

        // The service holds the head now, and changes and moves it through any DID of the publication.
        expect((await agent.put(`/api/v1/objects/${post}`).send({ kind: 'post', text: 'Edited a third time.' })).body).toStrictEqual({ did: made });
        expect((await agent.get('/api/v1/moves').query({ did: post })).body).toStrictEqual({ held: 1, destinations: [{ to: 'own', objects: [made], left: [] }] });
    }, 120_000);

    it('acts on a publication it holds as it is, with no continuation', async () => {
        const { agent } = await readerHolds();
        const { did } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'Held here.' })).body;
        await anchor();

        expect((await agent.put(`/api/v1/objects/${did}`).send({ kind: 'post', text: 'Edited.' })).body).toStrictEqual({ did });
        expect((await agent.delete(`/api/v1/objects/${did}`)).body).toStrictEqual({ did });
        expect(await client.continuationsOf(did)).toStrictEqual([]);
        await anchor();
        expect((await indexed()).publication(did)).toMatchObject({ state: 'withdrawn' });
    }, 120_000);

    it('continues a collection the other client holds to edit it, with a document it stores itself', async () => {
        const { agent, grantDid, theirs } = await readerHolds();
        const member = await reader.publish(theirs, { kind: 'post', text: 'A chapter.' });
        const document = { cid: await gatekeeper.addText(JSON.stringify({ collection: 1, entries: [{ did: member }] })), type: 'application/json', bytes: 40 };
        const book = await reader.publish(theirs, { kind: 'collection', title: 'A book', content: document });
        await anchor();
        const version = (await client.publication(book)).versions[0].opid;
        const storedBefore = stored;

        const edited = await agent.put(`/api/v1/collections/${book}`).send({ title: 'A book, revised', entries: [{ title: 'Part one', entries: [{ did: member }] }] });

        expect(edited.status).toBe(200);
        expect(edited.body).toStrictEqual({ did: expect.any(String), continued: true, version: expect.any(String) });
        // Nothing the other client stored is read: the continuation refers to a document stored here.
        expect(read).toStrictEqual([]);
        expect(stored).toBe(storedBefore + 1);

        const made = await objectOf(edited.body.did);

        expect(made).toMatchObject({ kind: 'collection', author: aliceDid, grant: grantDid, title: 'A book, revised', continues: book, continuesVersion: version });
        expect(JSON.parse(await gatekeeper.getText(made.content.cid) as string)).toStrictEqual({ collection: 1, entries: [{ title: 'Part one', entries: [{ did: member }] }] });
        // Its author reads the entries of the continuation, which is where the next change is made.
        expect((await agent.get(`/api/v1/collections/${book}/entries`)).body).toStrictEqual({ did: edited.body.did, entries: [{ title: 'Part one', entries: [{ did: member }] }] });
        await anchor();
        expect((await indexed()).publication(book)).toMatchObject({ state: 'published', head: edited.body.did, memeplex: { title: 'A book, revised' } });

        // A collection is not edited, and is not continued, through the route for other objects.
        const queued = (await gatekeeper.getQueue(REGISTRY)).length;

        expect((await agent.put(`/api/v1/objects/${book}`).send({ kind: 'post', text: 'x' })).status).toBe(400);
        expect(await gatekeeper.getQueue(REGISTRY)).toHaveLength(queued);
    }, 120_000);

    it('withdraws a publication the other client holds by continuing it and withdrawing the continuation', async () => {
        const { agent, theirs } = await readerHolds();
        const post = await reader.publish(theirs, { kind: 'post', text: 'From the reader.' });
        await anchor();

        const withdrawn = await agent.delete(`/api/v1/objects/${post}`);

        expect(withdrawn.body).toStrictEqual({ did: expect.any(String), continued: true });
        expect(await objectOf(withdrawn.body.did).catch(() => undefined)).toBeUndefined();
        expect((await gatekeeper.resolveDID(post)).didDocumentMetadata?.deactivated).toBeFalsy();
        await anchor();

        expect((await indexed()).publication(post)).toMatchObject({ state: 'withdrawn', head: withdrawn.body.did });
        expect(await stateOf(agent, post)).toStrictEqual({ state: 'withdrawn', registry: REGISTRY });
        expect((await agent.delete(`/api/v1/objects/${post}`)).status).toBe(400);
    }, 120_000);

    it('withdraws a response through its head', async () => {
        const { agent, theirs } = await readerHolds();
        const { did: post } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'A post.' })).body;
        await anchor();
        const targetVersion = (await client.publication(post)).versions[0].opid;
        const { did: tag } = (await agent.post('/api/v1/objects').send({ kind: 'tag', target: post, targetVersion, tag: 'good' })).body;
        await anchor();
        // The reader continues the tag, so the head of the tag is the reader's.
        const head = await reader.continue(tag, theirs);
        await anchor();
        expect((await indexed()).publication(tag)).toMatchObject({ head });

        const withdrawn = await agent.delete(`/api/v1/objects/${head}`);

        expect(withdrawn.body).toStrictEqual({ did: expect.any(String), continued: true });
        expect((await gatekeeper.resolveDID(withdrawn.body.did)).didDocumentData).toStrictEqual({});
        // The service's own object of the tag is not the head, and is left as it is.
        expect((await gatekeeper.resolveDID(tag)).didDocumentMetadata?.deactivated).toBeFalsy();
        await anchor();

        const index = await indexed();

        expect(index.publication(tag)).toMatchObject({ state: 'withdrawn', chain: [tag, head, withdrawn.body.did] });
        expect([...index.tags(post)]).toStrictEqual([]);
    }, 120_000);

    it('stores the content a continuation keeps before creating it, and creates nothing when that cannot be read', async () => {
        const { agent, theirs } = await readerHolds();
        const body = { cid: await gatekeeper.addText('The reader stored this.'), type: 'text/markdown', bytes: 23 };
        const pdf = { cid: await gatekeeper.addData(Buffer.from('%PDF-1.4 the reader stored this')), type: 'application/pdf', bytes: 31 };
        const article = await reader.publish(theirs, { kind: 'post', title: 'Elsewhere', content: body });
        const paper = await reader.publish(theirs, { kind: 'paper', title: 'A paper', summary: 'About it.', authors: [aliceDid], content: body, pdf });
        const lost = { cid: 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy', type: 'text/markdown', bytes: 10 };
        const unreadable = await reader.publish(theirs, { kind: 'post', title: 'Lost', content: lost });
        await anchor();
        const storedBefore = stored;

        const edited = await agent.put(`/api/v1/objects/${article}`).send({ kind: 'post', title: 'Retitled', content: body });

        expect(edited.body).toMatchObject({ continued: true });
        expect(read).toStrictEqual([body.cid]);
        expect(stored).toBe(storedBefore + 1);
        expect(await objectOf(edited.body.did)).toMatchObject({ title: 'Retitled', content: body, continues: article });

        read = [];
        const revised = await agent.put(`/api/v1/objects/${paper}`).send({ kind: 'paper', title: 'A paper, revised', summary: 'About it.', authors: [aliceDid], content: body, pdf });

        expect(revised.body).toMatchObject({ continued: true });
        expect(read.sort()).toStrictEqual([body.cid, pdf.cid].sort());

        // A reference the continued version does not have is not one the service stored.
        const other = { cid: await gatekeeper.addText('stored by nobody here'), type: 'text/markdown', bytes: 21 };
        expect((await agent.put(`/api/v1/objects/${unreadable}`).send({ kind: 'post', title: 'Retitled', content: other })).status).toBe(400);

        // What the node cannot give is not stored, and nothing is created.
        const queued = (await gatekeeper.getQueue(REGISTRY)).length;
        const refused = await agent.put(`/api/v1/objects/${unreadable}`).send({ kind: 'post', title: 'Retitled', content: lost });

        expect(refused.status).toBe(502);
        expect(refused.body.error).toMatch(/could not be read from the node/);
        expect(await gatekeeper.getQueue(REGISTRY)).toHaveLength(queued);
        expect(await client.continuationsOf(unreadable)).toStrictEqual([]);

        // An edit that replaces the body does not read the content it replaces.
        read = [];
        const rewritten = await agent.put(`/api/v1/objects/${unreadable}`).send({ kind: 'post', title: 'Rewritten', body: 'New text.' });

        expect(rewritten.status).toBe(200);
        expect(read).toStrictEqual([]);
        expect(await objectOf(rewritten.body.did)).toMatchObject({ title: 'Rewritten', content: { cid: expect.not.stringMatching(lost.cid) }, continues: unreadable });

        // A withdrawal stores nothing, so what cannot be read does not keep it from being withdrawn.
        read = [];
        expect((await agent.delete(`/api/v1/objects/${unreadable}`)).body).toMatchObject({ continued: true });
        expect(read).toStrictEqual([]);
    }, 120_000);

    it('reports a continuation that another client\'s continuation was anchored before as never to be published', async () => {
        const { agent, theirs } = await readerHolds();
        const post = await reader.publish(theirs, { kind: 'post', text: 'From the reader.' });
        await anchor();

        // The reader continues it first, and the indexer does not show that yet.
        const first = await reader.continue(post, theirs, { text: 'The reader\'s edit.' });
        const ours = (await agent.put(`/api/v1/objects/${post}`).send({ kind: 'post', text: 'Edited here.' })).body.did;

        expect(ours).not.toBe(first);
        await anchor();

        expect(await stateOf(agent, ours)).toStrictEqual({ state: 'none', registry: REGISTRY, continuation: 'not-successor' });
        expect((await indexed()).publication(post)).toMatchObject({ head: first, memeplex: { text: 'The reader\'s edit.' } });
    }, 120_000);

    it('refuses a user with no grant in force that allows the kind, and creates nothing', async () => {
        const agent = await signIn(alice);
        const narrowed = await grant(alice, (await agent.get('/api/v1/me')).body.link, { actions: ['memeplex:tag'] });
        const { link } = await reader.requestGrant({ name: 'Reader', registries: [REGISTRY] });
        const theirs = { did: await grant(alice, link), user: aliceDid, registry: REGISTRY };
        await anchor();
        const post = await reader.publish(theirs, { kind: 'post', text: 'From the reader.' });
        await anchor();
        const queued = (await gatekeeper.getQueue(REGISTRY)).length;

        // A continuation is a creation: a withdrawal needs a grant that allows the kind, as an edit does.
        expect((await agent.put(`/api/v1/objects/${post}`).send({ kind: 'post', text: 'Edited.' }))).toMatchObject({ status: 403, body: { error: 'your grant does not allow a post' } });
        expect((await agent.delete(`/api/v1/objects/${post}`))).toMatchObject({ status: 403, body: { error: 'your grant does not allow a post' } });

        await alice.revokeDID(narrowed);
        await anchor();
        const after = (await gatekeeper.getQueue(REGISTRY)).length;

        expect((await agent.delete(`/api/v1/objects/${post}`)).status).toBe(403);
        expect(queued).toBe(0);
        expect(await gatekeeper.getQueue(REGISTRY)).toHaveLength(after);
        expect(await client.continuationsOf(post)).toStrictEqual([]);
    }, 120_000);

    it('makes one continuation of two edits sent at once, and the second edits it', async () => {
        const { agent, theirs } = await readerHolds();
        const post = await reader.publish(theirs, { kind: 'post', text: 'From the reader.' });
        await anchor();

        const answers = await Promise.all(['One.', 'Two.'].map(text => agent.put(`/api/v1/objects/${post}`).send({ kind: 'post', text })));
        const [made] = await client.continuationsOf(post);

        expect(answers.map(answer => answer.body)).toStrictEqual([{ did: made, continued: true }, { did: made, continued: true }]);
        expect(await client.continuationsOf(post)).toHaveLength(1);
        expect(await objectOf(made)).toMatchObject({ text: 'Two.' });
    }, 120_000);

    it('leaves the fields an edit leaves out out of the continuation, as an edit of an object held here does', async () => {
        const { agent, theirs } = await readerHolds();
        const body = { cid: await gatekeeper.addText('The reader stored this.'), type: 'text/markdown', bytes: 23 };
        const article = await reader.publish(theirs, {
            kind: 'post', title: 'Elsewhere', subtitle: 'A subtitle.', summary: 'A summary.', firstPublished: '2019-03-12', original: 'https://example.org/on-dids', content: body,
        });
        await anchor();

        const edited = await agent.put(`/api/v1/objects/${article}`).send({ kind: 'post', title: 'Elsewhere', content: body });

        expect(edited.body).toMatchObject({ continued: true });
        expect(await objectOf(edited.body.did)).toStrictEqual({
            v: 1, kind: 'post', author: aliceDid, grant: expect.any(String), title: 'Elsewhere', content: body,
            continues: article, continuesVersion: expect.any(String),
        });
    }, 120_000);

    it('carries an edit\'s relations into the continuation, and leaves them out when the edit does', async () => {
        const { agent, theirs } = await readerHolds();
        const target = await reader.publish(theirs, { kind: 'post', text: 'The original.' });
        await anchor();
        const targetVersion = (await client.publication(target)).versions[0].opid!;
        const translation = { relation: 'translation-of', target, targetVersion };
        const use = { relation: 'uses', target, targetVersion };
        const post = await reader.publish(theirs, { kind: 'post', text: 'A translation.', relations: [translation] });
        await anchor();

        const kept = await agent.put(`/api/v1/objects/${post}`).send({ kind: 'post', text: 'A better translation.', relations: [translation, use] });

        expect(kept.body).toMatchObject({ continued: true });
        expect((await objectOf(kept.body.did)).relations).toStrictEqual([translation, use]);

        // The next edit is made to the continuation, held here, and one without relations removes them.
        await anchor();
        expect((await agent.put(`/api/v1/objects/${post}`).send({ kind: 'post', text: 'On its own.' })).body.did).toBe(kept.body.did);
        expect(await objectOf(kept.body.did)).not.toHaveProperty('relations');
    }, 120_000);

    it('continues the last attributed version of the head when the indexer does not answer, and not a later one its holder wrote', async () => {
        const { agent, theirs } = await readerHolds();
        const post = await reader.publish(theirs, { kind: 'post', text: 'Attributed.' });
        await anchor();
        const version = (await client.publication(post)).versions[0].opid;

        // The reader's grant ends, and the reader edits all the same: that version is not attributed.
        expect(await alice.revokeDID(theirs.did)).toBe(true);
        await anchor();
        await reader.edit(post, theirs, { kind: 'post', text: 'Not attributed.' });
        await anchor();
        expect((await client.publication(post)).memeplex).toMatchObject({ text: 'Attributed.' });

        offline = true;
        const edited = await agent.put(`/api/v1/objects/${post}`).send({ kind: 'post', text: 'Edited here.' });

        expect(edited.body).toMatchObject({ continued: true });
        expect(await objectOf(edited.body.did)).toMatchObject({ continues: post, continuesVersion: version, text: 'Edited here.' });
    }, 120_000);

    it('refuses to continue a feed another client holds, which is changed only through the feed it was published from', async () => {
        const { agent, theirs } = await readerHolds();
        const document = { cid: await gatekeeper.addText('{"feed":1}'), type: 'application/json', bytes: 10 };
        const feed = await reader.publish(theirs, { kind: 'feed', title: 'Their feed', content: document });
        await anchor();
        const queued = (await gatekeeper.getQueue(REGISTRY)).length;

        for (const answer of [
            await agent.put(`/api/v1/objects/${feed}`).send({ kind: 'feed', title: 'Renamed', content: document }),
            await agent.delete(`/api/v1/objects/${feed}`),
        ]) {
            expect(answer).toMatchObject({ status: 400, body: { error: 'a feed is changed only through the feed it was published from, so one held elsewhere is not continued here' } });
        }
        expect(await gatekeeper.getQueue(REGISTRY)).toHaveLength(queued);
        expect(await client.continuationsOf(feed)).toStrictEqual([]);
    }, 120_000);

    it('lists a continuation that will never count as one that cannot move, and does not move it', async () => {
        const { agent, theirs } = await readerHolds();
        const post = await reader.publish(theirs, { kind: 'post', text: 'From the reader.' });
        await anchor();
        await reader.continue(post, theirs, { text: 'The reader\'s edit.' });
        const ours = (await agent.put(`/api/v1/objects/${post}`).send({ kind: 'post', text: 'Edited here.' })).body.did;

        // While both wait, the service's continuation may still count, and may move.
        expect((await agent.get('/api/v1/moves').query({ did: ours })).body.destinations).toContainEqual({ to: 'own', objects: [ours], left: [] });
        await anchor();
        expect(await stateOf(agent, ours)).toMatchObject({ state: 'none', continuation: 'not-successor' });

        const own = { to: 'own', objects: [], left: [{ did: ours, reason: 'unpublished' }] };

        expect((await agent.get('/api/v1/moves')).body.destinations).toContainEqual(own);
        expect((await agent.get('/api/v1/moves').query({ did: ours })).body.destinations).toContainEqual(own);
        expect((await agent.post('/api/v1/moves').send({ to: 'own', dids: [ours] })).body).toStrictEqual({ results: [{ did: ours, moved: false, reason: 'unpublished' }] });
        expect(await objectOf(ours)).toMatchObject({ grant: expect.any(String) });
    }, 120_000);

    it('continues nothing whose creation is not attributed when the indexer does not answer, and still edits what the service holds that waits', async () => {
        const { agent, theirs } = await readerHolds();
        const post = await reader.publish(theirs, { kind: 'post', text: 'Not anchored yet.' });
        const { did: own } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'Mine, not anchored yet.' })).body;

        offline = true;
        expect((await agent.put(`/api/v1/objects/${post}`).send({ kind: 'post', text: 'Edited.' }))).toMatchObject({ status: 404 });
        expect((await agent.delete(`/api/v1/objects/${post}`))).toMatchObject({ status: 404 });
        expect(await client.continuationsOf(post)).toStrictEqual([]);

        expect((await agent.put(`/api/v1/objects/${own}`).send({ kind: 'post', text: 'Edited.' })).body).toStrictEqual({ did: own });
        expect(await objectOf(own)).toMatchObject({ text: 'Edited.' });
    }, 120_000);

    it('edits the continuation that waits after the other site edits the publication again, and makes no second one', async () => {
        const { agent, theirs } = await readerHolds();
        const post = await reader.publish(theirs, { kind: 'post', text: 'From the reader.' });
        await anchor();

        const made = (await agent.put(`/api/v1/objects/${post}`).send({ kind: 'post', text: 'Edited here.' })).body.did;

        // The reader edits the post, and only that edit is anchored: the continuation still waits.
        await reader.edit(post, theirs, { kind: 'post', text: 'Edited at the reader.' });
        await anchor(operation => (operation as { did?: string }).did === post);
        expect((await indexed()).publication(post)).toMatchObject({ memeplex: { text: 'Edited at the reader.' } });
        expect((await indexed()).publication(post)?.head).toBeUndefined();

        expect((await agent.put(`/api/v1/objects/${post}`).send({ kind: 'post', text: 'Edited here again.' })).body).toStrictEqual({ did: made, continued: true });
        expect(await client.continuationsOf(post)).toStrictEqual([made]);
        await anchor();
        expect((await indexed()).publication(post)).toMatchObject({ head: made, memeplex: { text: 'Edited here again.' } });
    }, 120_000);

    it('changes only a continuation of the head that can still count, and never another object that names it', async () => {
        const { agent, grantDid, theirs } = await readerHolds();
        const post = await reader.publish(theirs, { kind: 'post', text: 'From the reader.' });
        await anchor();
        const version = (await client.publication(post)).versions[0].opid!;
        // An object the service holds for Alice that says it continues the post, and is a tag.
        const stray = await client.publish({ did: grantDid, user: aliceDid, registry: REGISTRY } as never, {
            kind: 'tag', target: post, targetVersion: version, tag: 'stray', continues: post, continuesVersion: version,
        });

        const withdrawn = await agent.delete(`/api/v1/objects/${post}`);

        expect(withdrawn.body).toStrictEqual({ did: expect.any(String), continued: true });
        expect(withdrawn.body.did).not.toBe(stray);
        expect(await objectOf(stray)).toMatchObject({ kind: 'tag', tag: 'stray' });
        expect((await gatekeeper.resolveDID(stray)).didDocumentMetadata?.deactivated).toBeFalsy();
    }, 120_000);

    it('refuses to change a post another client holds as a collection, and creates nothing', async () => {
        const { agent, theirs } = await readerHolds();
        const post = await reader.publish(theirs, { kind: 'post', text: 'From the reader.' });
        await anchor();

        const edited = await agent.put(`/api/v1/collections/${post}`).send({ title: 'A book', entries: [] });
        const withdrawn = await agent.delete(`/api/v1/collections/${post}`);

        expect([edited.status, edited.body]).toStrictEqual([400, { error: 'that is not a collection' }]);
        expect([withdrawn.status, withdrawn.body]).toStrictEqual([400, { error: 'that is not a collection' }]);
        expect(await client.continuationsOf(post)).toStrictEqual([]);
    }, 120_000);

    it('refuses to continue a publication whose versions the node does not give, and creates nothing', async () => {
        const { agent, theirs } = await readerHolds();
        const post = await reader.publish(theirs, { kind: 'post', text: 'From the reader.' });
        await anchor();

        const versions = client.versions.bind(client);
        const reading = jest.spyOn(client, 'versions').mockImplementation(async (did: string) => {
            if (did === post) {
                throw new Error('the node did not answer');
            }
            return versions(did);
        });

        try {
            const edited = await agent.put(`/api/v1/objects/${post}`).send({ kind: 'post', text: 'Edited here.' });

            expect([edited.status, edited.body]).toStrictEqual([400, { error: `${post} is not a published object` }]);
        }
        finally {
            reading.mockRestore();
        }
        expect(await client.continuationsOf(post)).toStrictEqual([]);
    }, 120_000);

    it('answers 404 for what a change would be made to through a value that is not a DID or names no publication, and 502 when the node cannot be read', async () => {
        const { agent, theirs } = await readerHolds();
        const post = await reader.publish(theirs, { kind: 'post', text: 'From the reader.' });
        await anchor();
        const target = (did: string) => agent.get(`/api/v1/objects/${encodeURIComponent(did)}/target`);

        for (const did of ['not-a-did', NOTHING]) {
            const answer = await target(did);

            expect([answer.status, answer.body]).toStrictEqual([404, { error: 'no publication with that DID' }]);
        }

        const finding = jest.spyOn(client, 'grantsFrom').mockRejectedValueOnce(new Error('the node did not answer'));
        const failed = await target(post);

        finding.mockRestore();
        expect([failed.status, failed.body]).toStrictEqual([502, { error: 'the node could not be read' }]);
        expect((await target(post)).body).toStrictEqual({ did: post });
    }, 120_000);

    it('gives the entries of a collection only to its author, answers 404 for a value that is not a DID or names nothing, and 502 when the collection or its document cannot be read', async () => {
        const { agent } = await readerHolds();
        const { did: collection } = (await agent.post('/api/v1/collections').send({ title: 'A book', entries: [] })).body;
        const entries = (did: string) => agent.get(`/api/v1/collections/${encodeURIComponent(did)}/entries`);

        expect((await entries(collection)).body).toStrictEqual({ did: collection, entries: [] });
        expect((await entries('not-a-did')).status).toBe(404);
        expect((await entries(NOTHING)).status).toBe(404);

        // The object a change would be made to cannot be found.
        const finding = jest.spyOn(client, 'grantsFrom').mockRejectedValueOnce(new Error('the node did not answer'));
        const unfound = await entries(collection);

        finding.mockRestore();
        expect([unfound.status, unfound.body]).toStrictEqual([502, { error: 'the object a change would be made to could not be found' }]);

        // The object is found, and then its versions cannot be read: the
        // route reads them last, so the read that fails is the last of the
        // reads of a request that succeeds.
        const versions = client.versions.bind(client);
        let calls = 0;
        let failing = Infinity;
        const reading = jest.spyOn(client, 'versions').mockImplementation(async (did: string) => {
            if (did === collection && (calls += 1) === failing) {
                throw new Error('the node did not answer');
            }
            return versions(did);
        });

        try {
            expect((await entries(collection)).status).toBe(200);
            failing = calls;
            calls = 0;

            const unread = await entries(collection);

            expect([unread.status, unread.body]).toStrictEqual([502, { error: 'the node could not be read' }]);
        }
        finally {
            reading.mockRestore();
        }

        // Its document cannot be read from the node.
        const fetching = jest.spyOn(gatekeeper, 'getText').mockRejectedValueOnce(new Error('the content cannot be fetched'));
        const undocumented = await entries(collection);

        fetching.mockRestore();
        expect([undocumented.status, undocumented.body]).toStrictEqual([502, { error: 'the collection\'s document could not be read from the node' }]);

        // A withdrawn collection is refused as one.
        expect((await agent.delete(`/api/v1/collections/${collection}`)).status).toBe(200);
        await anchor();
        expect((await entries(collection)).body).toStrictEqual({ error: 'this publication is withdrawn' });
    }, 120_000);
});

describe('an article', () => {
    const BODY = '# Why every post should be a DID\n\nPermalinks, edit history and provable timestamps, for free.\n';
    const article = { kind: 'post', title: 'Why every post should be a DID', summary: 'Permalinks for free.', body: BODY };

    it('stores the body on its node and publishes the reference to it, with no body in the entry', async () => {
        const { agent, grantDid } = await granted(alice);
        const { did } = (await agent.post('/api/v1/objects').send(article)).body;
        const published = await objectOf(did);

        expect(published).toStrictEqual({
            v: 1, kind: 'post', author: aliceDid, grant: grantDid, title: article.title, summary: article.summary,
            content: { cid: expect.stringMatching(/^b[a-z2-7]+$/), type: 'text/markdown', bytes: Buffer.byteLength(BODY) },
        });
        // The node's IPFS has it, which is where it is pinned.
        expect(await gatekeeper.getText(published.content.cid)).toBe(BODY);
    }, 120_000);

    it('publishes an article with the subtitle a writer gives it', async () => {
        const { agent } = await granted(alice);
        const { did } = (await agent.post('/api/v1/objects').send({ kind: 'post', title: 'On DIDs', subtitle: 'What they are for.', body: BODY })).body;

        expect(await objectOf(did)).toMatchObject({ kind: 'post', title: 'On DIDs', subtitle: 'What they are for.' });
        // A subtitle is of a title: with none, there is nothing for it to be under.
        expect((await agent.post('/api/v1/objects').send({ kind: 'post', subtitle: 'Of nothing.', text: 'A post.' })).status).toBe(400);
    }, 120_000);

    it('publishes an article with when and where it first appeared, and refuses a day that is none or an address that is not https', async () => {
        const { agent } = await granted(alice);
        const first = { firstPublished: '2019-03-12', original: 'https://example.org/2019/03/on-dids' };
        const { did } = (await agent.post('/api/v1/objects').send({ kind: 'post', title: 'On DIDs', body: BODY, ...first })).body;

        expect(await objectOf(did)).toMatchObject({ kind: 'post', title: 'On DIDs', ...first });
        for (const wrong of [{ firstPublished: '2019-02-30' }, { firstPublished: '2019-03-12T00:00:00Z' }, { original: 'http://example.org/on-dids' }, { original: ['javascript', 'alert(1)'].join(':') }]) {
            expect([wrong, (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'A post.', ...wrong })).status]).toStrictEqual([wrong, 400]);
        }
        // Neither is a reply's to say.
        expect((await agent.post('/api/v1/objects').send({ kind: 'reply', text: 'A reply.', target: did, targetVersion: 'bagaaieratn3qyhvyjd5nb2wa55knrb5zkx2sscb7hqgq6nxu5pwcd7ymuhpq', ...first })).status).toBe(400);
    }, 120_000);

    it('takes no reference to content it has not stored', async () => {
        const { agent } = await granted(alice);
        const elsewhere = { cid: await gatekeeper.addText('kept by someone else'), type: 'text/markdown', bytes: 20 };

        for (const reference of ['content', 'pdf', 'source']) {
            const refused = await agent.post('/api/v1/objects').send({ kind: 'post', title: 'Borrowed', [reference]: elsewhere });

            expect(refused.status).toBe(400);
            expect(refused.body.error).toMatch(/has not stored/);
        }
        expect(await service.listAssets()).toHaveLength(0);
    }, 120_000);

    it('refuses a body that is none, too large, or on a kind that has none', async () => {
        const { agent } = await granted(alice);
        const post = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'A post.' })).body.did;

        await anchor();
        for (const [object, why] of [
            [{ ...article, body: '' }, /text of the article/],
            [{ ...article, body: 7 }, /text of the article/],
            [{ ...article, body: 'x'.repeat(BODY_LIMIT + 1) }, /may be 200000 bytes/],
            [{ kind: 'reply', target: post, targetVersion: 'bafyreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', body: BODY }, /a reply has no body/],
        ] as const) {
            const refused = await agent.post('/api/v1/objects').send(object);

            expect(refused.status).toBe(400);
            expect(refused.body.error).toMatch(why);
        }
        // A body at the limit, counted in bytes and not in characters.
        expect((await agent.post('/api/v1/objects').send({ ...article, body: 'é'.repeat(BODY_LIMIT / 2) })).status).toBe(200);
        expect((await agent.post('/api/v1/objects').send({ ...article, body: `${'é'.repeat(BODY_LIMIT / 2)}x` })).status).toBe(400);
    }, 120_000);

    it('publishes and edits the relations a post or a paper states, and an edit without them removes them', async () => {
        const { agent, grantDid } = await granted(alice);
        const target = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'The original.' })).body.did;
        await anchor();
        const targetVersion = (await client.publication(target)).versions[0].opid!;
        const correction = { relation: 'corrects', target, targetVersion };
        const retraction = { relation: 'retracts', target, targetVersion };

        const { did } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'A correction.', relations: [correction] })).body;

        expect(await objectOf(did)).toStrictEqual({ v: 1, kind: 'post', author: aliceDid, grant: grantDid, text: 'A correction.', relations: [correction] });

        await anchor();
        expect((await agent.put(`/api/v1/objects/${did}`).send({ kind: 'post', text: 'A retraction.', relations: [retraction] })).status).toBe(200);
        expect((await objectOf(did)).relations).toStrictEqual([retraction]);

        await anchor();
        expect((await agent.put(`/api/v1/objects/${did}`).send({ kind: 'post', text: 'Neither.' })).status).toBe(200);
        expect(await objectOf(did)).toStrictEqual({ v: 1, kind: 'post', author: aliceDid, grant: grantDid, text: 'Neither.' });

        // A relation the protocol does not have, more than 16, the same entry twice, and relations on a reply are refused.
        for (const relations of [
            [{ relation: 'replaces', target, targetVersion }],
            Array.from({ length: 17 }, (_, index) => ({ relation: 'uses', target, targetVersion: `${targetVersion}${'abcdefghijklmnopq'[index]}` })),
            [correction, correction],
            [],
        ]) {
            expect([relations.length, (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'Refused.', relations })).status]).toStrictEqual([relations.length, 400]);
        }
        expect((await agent.post('/api/v1/objects').send({ kind: 'reply', target, targetVersion, text: 'A reply.', relations: [correction] })).status).toBe(400);
    }, 120_000);

    it('keeps the body when an edit leaves it alone, and stores another when it changes', async () => {
        const { agent, grantDid } = await granted(alice);
        const { did } = (await agent.post('/api/v1/objects').send(article)).body;
        const first = await objectOf(did);

        await anchor();
        expect((await agent.put(`/api/v1/objects/${did}`).send({ kind: 'post', title: 'Retitled', content: first.content })).status).toBe(200);
        expect(await objectOf(did)).toStrictEqual({ v: 1, kind: 'post', author: aliceDid, grant: grantDid, title: 'Retitled', content: first.content });

        // The same reference, however its members are ordered.
        await anchor();
        const { cid, type, bytes } = first.content;
        expect((await agent.put(`/api/v1/objects/${did}`).send({ kind: 'post', title: 'Retitled twice', content: { bytes, type, cid } })).status).toBe(200);
        expect((await agent.put(`/api/v1/objects/${did}`).send({ kind: 'post', title: 'Retitled', content: { cid, type, bytes, more: 1 } })).status).toBe(400);

        await anchor();
        expect((await agent.put(`/api/v1/objects/${did}`).send({ kind: 'post', title: 'Retitled', body: `${BODY}More.\n` })).status).toBe(200);
        const revised = await objectOf(did);

        expect(revised.content.cid).not.toBe(first.content.cid);
        expect(await gatekeeper.getText(revised.content.cid)).toBe(`${BODY}More.\n`);
        // The earlier body is still on the node, for the versions that refer to it.
        expect(await gatekeeper.getText(first.content.cid)).toBe(BODY);

        // An edit cannot bring in a reference the entry does not already have.
        const other = { cid: await gatekeeper.addText('another'), type: 'text/markdown', bytes: 7 };
        expect((await agent.put(`/api/v1/objects/${did}`).send({ kind: 'post', title: 'Retitled', content: other })).status).toBe(400);
    }, 120_000);

    it('stores no body for an object it would not publish', async () => {
        const { agent } = await granted(alice);
        const { did } = (await agent.post('/api/v1/objects').send(article)).body;

        await anchor();
        expect(stored).toBe(1);
        for (const refused of [
            await agent.post('/api/v1/objects').send({ ...article, text: 'A post has a text or a body.' }),
            await agent.post('/api/v1/objects').send({ ...article, title: 'x'.repeat(301) }),
            await agent.post('/api/v1/objects').send({ kind: 'nonsense', body: BODY }),
            // An edit that would change what the object is.
            await agent.put(`/api/v1/objects/${did}`).send({ kind: 'paper', title: article.title, authors: [aliceDid], body: BODY }),
        ]) {
            expect(refused.status).toBe(400);
        }
        expect(stored).toBe(1);
    }, 120_000);

    it('takes a body at the limit however it is written in the request', async () => {
        const { agent } = await granted(alice);
        const lines = '\n'.repeat(BODY_LIMIT);
        const sent = JSON.stringify({ ...article, body: lines }).replace(/\\n/g, '\\u000a');

        // Six bytes of request for each byte of body.
        expect(sent.length).toBeGreaterThan(BODY_LIMIT * 6);
        const published = await agent.post('/api/v1/objects').set('Content-Type', 'application/json').send(sent);

        expect(published.status).toBe(200);
        expect((await objectOf(published.body.did)).content.bytes).toBe(BODY_LIMIT);
        // A request that is no object's is not given that room.
        expect((await agent.post('/api/v1/login').send({ response: 'x'.repeat(300_000) })).status).toBe(413);
    }, 120_000);

    it('publishes no body when it has nowhere to store one', async () => {
        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY], now: () => clock,
        });
        const { agent } = await granted(alice);
        const refused = await agent.post('/api/v1/objects').send(article);

        expect(refused.status).toBe(400);
        expect(refused.body.error).toMatch(/stores no content/);
        expect((await agent.post('/api/v1/objects').send({ kind: 'post', text: 'A post.' })).status).toBe(200);
    }, 120_000);
});

// An identity's avatar is the image asset its document names as `avatar`. It
// is whatever the identity's owner chose.
describe('an author\'s avatar', () => {
    const picture = () => sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 255, g: 0, b: 0 } } }).png().toBuffer();
    const name = async (keymaster: Keymaster, did: string, avatar: unknown) => {
        const doc = await keymaster.resolveDID(did);

        await keymaster.updateDID(did, { ...doc, didDocumentData: { ...doc.didDocumentData as object, avatar } });
    };
    let reader: Awaited<ReturnType<typeof signIn>>;
    const avatarOf = (did: string, by: { get: (path: string) => request.Test } = reader) => by.get(`/api/v1/avatars/${encodeURIComponent(did)}`).buffer(true).parse((res, done) => {
        const parts: Buffer[] = [];

        res.on('data', (part: Buffer) => parts.push(part));
        res.on('end', () => done(null, Buffer.concat(parts)));
    });
    // An asset that says it is an image, of bytes that are whatever is given.
    const claimed = async (data: Buffer, file: Record<string, unknown> = {}) => alice.createAsset({
        file: { cid: await gatekeeper.addData(data), type: 'image/png', bytes: data.length, ...file },
        image: { width: 8, height: 8 },
    }, { registry: 'hyperswarm' });

    beforeEach(async () => {
        reader = await signIn(bob);
    }, 120_000);

    it('is served as the image it is, to anyone, for the browser to keep a while and take for nothing else', async () => {
        const image = await picture();

        await name(alice, aliceDid, await alice.createImage(image, { registry: 'hyperswarm' }));
        const served = await avatarOf(aliceDid);

        expect(served.status).toBe(200);
        expect(served.headers['content-type']).toBe('image/png');
        expect(served.headers['x-content-type-options']).toBe('nosniff');
        expect(served.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
        expect(served.headers['cache-control']).toBe('private, max-age=300');
        expect(Buffer.compare(served.body, image)).toBe(0);
        expect(limits).toStrictEqual([AVATAR_LIMIT]);

        // It is read by anyone, as a publication is, under the same limit.
        expect(Buffer.compare((await avatarOf(aliceDid, request(app))).body, image)).toBe(0);
        expect(new Set(limits)).toStrictEqual(new Set([AVATAR_LIMIT]));
    }, 120_000);

    it('is not found for an identity that names none, for one that does not exist, and for what is no DID', async () => {
        const none = await avatarOf(aliceDid);

        // An answer with no image is still sandboxed, as every answer of the route is.
        expect(none.status).toBe(404);
        expect(none.headers['x-content-type-options']).toBe('nosniff');
        expect(none.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
        expect((await avatarOf('did:cid:bagaaieranosuchidentityaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')).status).toBe(404);
        expect((await avatarOf('alice')).status).toBe(404);

        // What is no DID is resolved by nobody: a name would be looked up in the
        // service's wallet, and an address asked of its domain.
        const resolved = jest.spyOn(service, 'resolveDID');
        expect((await avatarOf('memepool')).status).toBe(404);
        expect((await avatarOf('reader@example.org')).status).toBe(404);
        expect(resolved).not.toHaveBeenCalled();
        resolved.mockRestore();
        expect(limits).toStrictEqual([]);
    }, 120_000);

    it('is not found when what is named is not an image the service serves', async () => {
        const image = await picture();
        const refused = async (avatar: unknown) => {
            await name(alice, aliceDid, avatar);
            expect((await avatarOf(aliceDid)).status).toBe(404);
        };

        // Not a DID, and a DID that is no image asset: an identity, and an asset with no file.
        await refused('https://tracker.example/me.png');
        await refused({ did: aliceDid });
        await refused(aliceDid);
        await refused(await alice.createAsset({ note: 'no file' }, { registry: 'hyperswarm' }));
        // A file that is not said to be an image.
        await refused(await alice.createAsset({ file: { cid: await gatekeeper.addData(image), type: 'image/png', bytes: image.length } }, { registry: 'hyperswarm' }));
        // A document that can hold a script, and bytes of no kind.
        await refused(await claimed(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), { type: 'image/svg+xml' }));
        await refused(await claimed(image, { type: 'text/html' }));
        await refused(await claimed(image, { type: undefined }));
        // None of them was read from the node.
        expect(limits).toStrictEqual([]);

        // A deleted image.
        const deleted = await alice.createImage(image, { registry: 'hyperswarm' });
        await alice.revokeDID(deleted);
        await refused(deleted);
        expect(limits).toStrictEqual([]);
    }, 120_000);

    it('serves a picture the size of a photo from a phone', async () => {
        const photo = Buffer.alloc(5_300_000, 1);

        await name(alice, aliceDid, await claimed(photo, { type: 'image/jpg' }));
        const served = await avatarOf(aliceDid);

        expect(served.status).toBe(200);
        expect(served.headers['content-type']).toBe('image/jpeg');
        expect(served.body.length).toBe(photo.length);
    }, 120_000);

    it('is not found when it is larger than the service serves, whatever size it says it is', async () => {
        const large = Buffer.alloc(AVATAR_LIMIT + 1, 1);

        // One that says so is not read.
        await name(alice, aliceDid, await claimed(large));
        expect((await avatarOf(aliceDid)).status).toBe(404);
        expect(limits).toStrictEqual([]);

        // One that says it is small is read no further than the limit.
        await name(alice, aliceDid, await claimed(large, { bytes: 10 }));
        expect((await avatarOf(aliceDid)).status).toBe(404);
        expect(limits).toStrictEqual([AVATAR_LIMIT]);

        await name(alice, aliceDid, await claimed(large, { bytes: undefined }));
        expect((await avatarOf(aliceDid)).status).toBe(404);
    }, 120_000);

    it('serves a JPEG named the short way as a JPEG, and none when the service reads no images', async () => {
        const image = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 0, g: 0, b: 255 } } }).jpeg().toBuffer();

        await name(alice, aliceDid, await claimed(image, { type: ' Image/JPG ' }));
        expect((await avatarOf(aliceDid)).headers['content-type']).toBe('image/jpeg');

        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY], now: () => clock,
            sessionLifetime: 60_000, challengeLifetime: 60_000,
        });
        reader = await signIn(bob);
        expect((await avatarOf(aliceDid)).status).toBe(404);
    }, 120_000);
});

// An image a user means to embed is stored by the service, as an image asset.
describe('storing an image', () => {
    const picture = (width = 8, height = 8) => sharp({ create: { width, height, channels: 3, background: { r: 0, g: 128, b: 0 } } });
    const send = (by: { post: (path: string) => request.Test }, bytes: Buffer, type = 'application/octet-stream') =>
        by.post('/api/v1/images').set('Content-Type', type).send(bytes);

    it('makes an image asset of what a user who has granted it sends, which is then embedded and served', async () => {
        const { agent } = await granted(alice);
        const image = await picture().png().toBuffer();
        const made = await send(agent, image);

        expect(made.status).toBe(200);
        expect(made.body).toMatchObject({ type: 'image/png', bytes: image.length, width: 8, height: 8 });

        // The asset is the service's own, pinned on its node, and at the version given.
        const asset = await gatekeeper.resolveDID(made.body.did);
        expect(asset.didDocument?.controller).toBe(serviceDid);
        expect(asset.didDocumentRegistration?.registry).toBe('hyperswarm');
        expect(asset.didDocumentMetadata?.versionId).toBe(made.body.versionId);
        expect((asset.didDocumentData as { file: { cid: string } }).file.cid).toBe(await gatekeeper.addData(image));

        const served = await agent.get(`/api/v1/images/${encodeURIComponent(made.body.did)}`).query({ versionId: made.body.versionId }).buffer(true).parse((res, done) => {
            const parts: Buffer[] = [];

            res.on('data', (part: Buffer) => parts.push(part));
            res.on('end', () => done(null, Buffer.concat(parts)));
        });
        expect(served.headers['content-type']).toBe('image/png');
        expect(Buffer.compare(served.body, image)).toBe(0);
    }, 120_000);

    it('takes each kind of image that text may embed, and says what it is from the bytes', async () => {
        const { agent } = await granted(alice);

        expect((await send(agent, await picture().jpeg().toBuffer())).body.type).toBe('image/jpeg');
        expect((await send(agent, await picture().webp().toBuffer())).body.type).toBe('image/webp');
        expect((await send(agent, await picture().gif().toBuffer())).body.type).toBe('image/gif');
    }, 120_000);

    it('stores nothing that is not such an image', async () => {
        const { agent } = await granted(alice);
        const added = jest.spyOn(gatekeeper, 'addData');
        const refused = async (bytes: Buffer, status = 400, type?: string) => expect((await send(agent, bytes, type)).status).toBe(status);

        await refused(Buffer.from('not an image at all'));
        await refused(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>'));
        await refused(await picture().avif().toBuffer());
        await refused(await picture().tiff().toBuffer());
        // More pixels than text may embed, in few bytes.
        await refused(await picture(8000, 5001).png({ compressionLevel: 9 }).toBuffer());
        // Nothing sent, and bytes sent as something else, which the service does not read.
        await refused(Buffer.alloc(0));
        await refused(await picture().png().toBuffer(), 400, 'image/png');
        // More bytes than an image may have.
        await refused(Buffer.alloc(IMAGE_LIMIT + 1, 1), 413);

        expect(added).not.toHaveBeenCalled();
        added.mockRestore();
    }, 120_000);

    it('stores an image only for a user who has granted the service, and only so many in an hour', async () => {
        const image = await picture().png().toBuffer();
        const stranger = await signIn(bob);

        expect((await send(request(app), image)).status).toBe(401);
        expect((await send(stranger, image)).status).toBe(403);

        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY],
            sessionLifetime: 60 * 60_000 * 3, challengeLifetime: 60_000, now: () => clock, content, images, imagesPerHour: 2,
        });
        const { agent } = await granted(alice);

        expect((await send(agent, image)).status).toBe(200);
        expect((await send(agent, image)).status).toBe(200);
        const third = await send(agent, image);
        expect(third.status).toBe(429);
        expect(third.body.error).toMatch(/within the hour/);

        // An hour on, there is room again.
        clock += 61 * 60_000;
        expect((await send(agent, image)).status).toBe(200);
    }, 120_000);

    it('takes none when it has nowhere to serve them from', async () => {
        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY], now: () => clock,
            sessionLifetime: 60_000, challengeLifetime: 60_000,
        });
        const { agent } = await granted(alice);

        expect((await send(agent, await picture().png().toBuffer())).status).toBe(501);
    }, 120_000);
});

// A file a user means to embed, such as the data behind a publication, is
// stored by the service as a file asset.
describe('storing a file to embed', () => {
    const IMMUTABLE = 'private, max-age=31536000, immutable';
    const CSV = Buffer.from('year,count\n2025,3\n2026,5\n');
    const send = (by: { post: (path: string) => request.Test }, bytes: Buffer, query: Record<string, string> = { filename: 'counts.csv', type: 'text/csv' }, type = 'application/octet-stream') =>
        by.post('/api/v1/file-assets').query(query).set('Content-Type', type).send(bytes);
    const describedAt = (did: string, versionId: string) => request(app).get(`/api/v1/file-assets/${encodeURIComponent(did)}`).query({ versionId });

    it('makes a file asset of what a user who has granted it sends, owned by the service on hyperswarm, and describes it to anyone', async () => {
        const { agent } = await granted(alice);
        const made = await send(agent, CSV);

        expect(made.status).toBe(200);
        expect(made.body).toStrictEqual({ did: expect.any(String), versionId: expect.any(String), filename: 'counts.csv', type: 'text/csv', bytes: CSV.length });

        const asset = await gatekeeper.resolveDID(made.body.did);
        const file = (asset.didDocumentData as { file: { cid: string } }).file;

        expect(asset.didDocument?.controller).toBe(serviceDid);
        expect(asset.didDocumentRegistration?.registry).toBe('hyperswarm');
        expect(asset.didDocumentMetadata?.versionId).toBe(made.body.versionId);
        expect(asset.didDocumentData).toStrictEqual({ file: { cid: file.cid, filename: 'counts.csv', type: 'text/csv', bytes: CSV.length } });
        expect(Buffer.compare((await gatekeeper.getData(file.cid))!, CSV)).toBe(0);

        // Read without signing in, as an embedded image is.
        const described = await describedAt(made.body.did, made.body.versionId);

        expect(described.status).toBe(200);
        expect(described.body).toStrictEqual({ filename: 'counts.csv', type: 'text/csv', bytes: CSV.length, cid: file.cid });
    }, 120_000);

    it('takes a name that is one path segment of printable characters, and refuses any other', async () => {
        const { agent } = await granted(alice);
        const made = jest.spyOn(service, 'createFileStream');

        expect((await send(agent, CSV, { filename: '  données été.csv ' })).body.filename).toBe('données été.csv');

        made.mockClear();
        for (const filename of ['', '   ', '..', '.', 'a/b.csv', 'a\\b.csv', '../up.csv', 'line\nbreak.csv', 'tab\there', 'nul\u0000.csv',
            'gpj.\u202eexe', 'zero\u200bwidth', 'x'.repeat(201)]) {
            const refused = await send(agent, CSV, { filename });

            expect([filename, refused.status]).toStrictEqual([filename, 400]);
            expect(refused.body.error).toMatch(/one path segment of printable characters/);
        }
        // No name at all.
        expect((await send(agent, CSV, {})).status).toBe(400);
        expect(made).not.toHaveBeenCalled();
        made.mockRestore();

        expect((await send(agent, CSV, { filename: 'x'.repeat(200) })).status).toBe(200);
    }, 120_000);

    it('stores a type that is a media type as given, in lower case, and any other as application/octet-stream', async () => {
        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY],
            sessionLifetime: 60_000, challengeLifetime: 60_000, now: () => clock, content, images, files, imagesPerHour: 100,
        });
        const { agent } = await granted(alice);
        const sending = (type?: string) => send(agent, CSV, type === undefined ? { filename: 'f.bin' } : { filename: 'f.bin', type });

        for (const [given, stored] of [
            ['text/csv', 'text/csv'],
            ['Application/VND.Apache.Parquet', 'application/vnd.apache.parquet'],
            ['application/x-hdf5', 'application/x-hdf5'],
            [' image/png ', 'image/png'],
            [undefined, 'application/octet-stream'],
            ['', 'application/octet-stream'],
            ['text', 'application/octet-stream'],
            ['text/csv; charset=utf-8', 'application/octet-stream'],
            ['text/html<script>', 'application/octet-stream'],
            ['a/b/c', 'application/octet-stream'],
            ['/csv', 'application/octet-stream'],
        ] as const) {
            const made = await sending(given);

            expect([given, made.status, made.body.type]).toStrictEqual([given, 200, stored]);
            expect(((await gatekeeper.resolveDID(made.body.did)).didDocumentData as { file: { type: string } }).file.type).toBe(stored);
        }
    }, 120_000);

    it('stores nothing sent as anything but bytes, nothing empty, and nothing larger than a file may be', async () => {
        const { agent } = await granted(alice);
        const made = jest.spyOn(service, 'createFileStream');

        expect((await send(agent, Buffer.alloc(0))).status).toBe(400);
        expect((await send(agent, CSV, undefined, 'text/csv')).status).toBe(400);
        expect((await send(agent, Buffer.alloc(FILE_LIMIT + 1, 1))).status).toBe(413);
        expect(made).not.toHaveBeenCalled();
        made.mockRestore();
    }, 120_000);

    it('is for a user who has granted it, and counts a file with their images and a paper\'s files in the hour', async () => {
        expect((await send(request(app), CSV)).status).toBe(401);
        expect((await send(await signIn(bob), CSV)).status).toBe(403);

        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY],
            sessionLifetime: 60 * 60_000 * 3, challengeLifetime: 60_000, now: () => clock, content, images, files, imagesPerHour: 3,
        });
        const { agent } = await granted(alice);
        const image = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 0, g: 128, b: 0 } } }).png().toBuffer();

        expect((await agent.post('/api/v1/images').set('Content-Type', 'application/octet-stream').send(image)).status).toBe(200);
        expect((await agent.post('/api/v1/files').query({ kind: 'pdf' }).set('Content-Type', 'application/octet-stream').send(Buffer.from('%PDF-1.7 a paper'))).status).toBe(200);
        expect((await send(agent, CSV)).status).toBe(200);
        const fourth = await send(agent, CSV);

        expect(fourth.status).toBe(429);
        expect(fourth.body.error).toMatch(/within the hour/);
        // And an image after it.
        expect((await agent.post('/api/v1/images').set('Content-Type', 'application/octet-stream').send(image)).status).toBe(429);

        clock += 61 * 60_000;
        expect((await send(agent, CSV)).status).toBe(200);
    }, 120_000);

    it('describes a file asset at a version, and nothing that is not one', async () => {
        const bytes = Buffer.from('anything');
        const file = await alice.createFile(bytes, { registry: 'hyperswarm', filename: 'notes.txt' });
        const versionOf = async (did: string) => (await gatekeeper.resolveDID(did)).didDocumentMetadata!.versionId!;
        const first = await versionOf(file);

        expect((await describedAt(file, first)).body).toMatchObject({ filename: 'notes.txt', bytes: bytes.length });

        // A later version describes what it holds, and the first still what it held.
        await alice.updateFile(file, Buffer.from('more than that'), { filename: 'notes-2.txt' });
        expect((await describedAt(file, await versionOf(file))).body).toMatchObject({ filename: 'notes-2.txt', bytes: 14 });
        expect((await describedAt(file, first)).body).toMatchObject({ filename: 'notes.txt', bytes: bytes.length });

        // A name or type another client stored that this service would not take is given as it would store it.
        const odd = await alice.createAsset({ file: { cid: await gatekeeper.addData(bytes), filename: '../x\u202e.sh', type: 'text/html; charset=x', bytes: 8 } }, { registry: 'hyperswarm' });
        expect((await describedAt(odd, await versionOf(odd))).body).toMatchObject({ filename: 'file', type: 'application/octet-stream' });

        // A file is cached for good, since a version's contents never change.
        expect((await describedAt(file, first)).headers['cache-control']).toBe(IMMUTABLE);

        // An image asset is shown as the image, and is no file asset. That
        // answer cannot change either, so it is cached like a file.
        const image = await alice.createImage(await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toBuffer(), { registry: 'hyperswarm' });
        const notFile = await describedAt(image, await versionOf(image));
        expect([notFile.status, notFile.body, notFile.headers['cache-control']]).toStrictEqual([200, null, IMMUTABLE]);

        // Nor is an identity, an asset that holds no file, or one whose file has no CID or size.
        const identity = await describedAt(aliceDid, await versionOf(aliceDid));
        expect([identity.status, identity.body]).toStrictEqual([200, null]);
        for (const data of [{ note: 'no file' }, { file: { filename: 'a', bytes: 1 } }, { file: { cid: '../x', filename: 'a', bytes: 1 } }, { file: { cid: 'bafyx', filename: 'a', bytes: -1 } }]) {
            const asset = await alice.createAsset(data, { registry: 'hyperswarm' });
            const answer = await describedAt(asset, await versionOf(asset));

            expect([data, answer.status, answer.body]).toStrictEqual([data, 200, null]);
        }

        // Without a version, or at one the node cannot resolve, nothing is
        // described, and the answer is not cached: the node may resolve it later.
        const unversioned = await request(app).get(`/api/v1/file-assets/${encodeURIComponent(file)}`);
        expect([unversioned.status, unversioned.headers['cache-control']]).toStrictEqual([404, undefined]);
        const unknown = await describedAt(file, 'bafynosuchversion');
        expect([unknown.status, unknown.headers['cache-control']]).toStrictEqual([404, undefined]);
        const malformed = await describedAt('did:cid:x/..', first);
        expect([malformed.status, malformed.headers['cache-control']]).toStrictEqual([404, undefined]);

        // A version asked for by an alias resolves to its operation's
        // canonical CID, and is described as the version asked for would be.
        const real = service.resolveDID.bind(service);
        const aliased = jest.spyOn(service, 'resolveDID').mockImplementationOnce(async (id: string, options?: any) =>
            ({ ...await real(id, { ...options, versionId: first }) as any, didDocumentMetadata: { versionId: first } }));
        try {
            const alias = await describedAt(file, 'bafyaliasofthefirstversion');
            expect([alias.status, alias.body.filename, alias.headers['cache-control']]).toStrictEqual([200, 'notes.txt', IMMUTABLE]);
        }
        finally {
            aliased.mockRestore();
        }

        // Nor when resolution fails.
        const failing = jest.spyOn(service, 'resolveDID').mockRejectedValueOnce(new Error('node down'));
        try {
            const failed = await describedAt(image, await versionOf(image));
            expect([failed.status, failed.headers['cache-control']]).toStrictEqual([404, undefined]);
        }
        finally {
            failing.mockRestore();
        }
    }, 120_000);

    // A link preview takes its image from an image asset alone.
    it('makes no image asset, even of an image sent as a file', async () => {
        const { agent } = await granted(alice);
        const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toBuffer();
        const made = await send(agent, png, { filename: 'chart.png', type: 'image/png' });

        expect(made.body.type).toBe('image/png');
        expect(imageFile(await gatekeeper.resolveDID(made.body.did, { versionId: made.body.versionId }), EMBEDDED)).toBeNull();
        expect((await request(app).get(`/api/v1/images/${encodeURIComponent(made.body.did)}`).query({ versionId: made.body.versionId })).status).toBe(404);
        expect((await describedAt(made.body.did, made.body.versionId)).body).toMatchObject({ filename: 'chart.png', type: 'image/png' });
    }, 120_000);
});

// A paper's PDF and its source are stored by the service, for the paper that will refer to them.
describe('a paper\'s files', () => {
    // As a PDF is: its opening, and bytes after it that are no text.
    const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(200, 0xff)]);
    const TEX = Buffer.from('\\documentclass{article}\n\\begin{document}Ünïcode.\\end{document}\n');
    const GZIP = Buffer.concat([Buffer.from([0x1f, 0x8b, 0x08, 0x00]), Buffer.alloc(40, 3)]);
    const BODY = '# A paper\n\nIts text.\n';
    const send = (by: { post: (path: string) => request.Test }, kind: string | undefined, bytes: Buffer, type = 'application/octet-stream') =>
        by.post('/api/v1/files').query(kind === undefined ? {} : { kind }).set('Content-Type', type).send(bytes);
    const paper = (more: Record<string, unknown>) => ({ kind: 'paper', title: 'A paper', summary: 'About it.', authors: [aliceDid], body: BODY, ...more });

    it('stores a PDF and a source for a user who has granted it, and publishes a paper that refers to them', async () => {
        const { agent } = await granted(alice);
        const pdf = await send(agent, 'pdf', PDF);
        const source = await send(agent, 'source', TEX);

        expect(pdf.status).toBe(200);
        expect(pdf.body).toStrictEqual({ cid: expect.any(String), type: 'application/pdf', bytes: PDF.length });
        expect(source.body).toStrictEqual({ cid: expect.any(String), type: 'application/x-tex', bytes: TEX.length });
        // They are on the node, pinned, as they were sent.
        expect(Buffer.compare((await gatekeeper.getData(pdf.body.cid))!, PDF)).toBe(0);

        const made = await agent.post('/api/v1/objects').send(paper({ pdf: pdf.body, source: source.body }));

        expect(made.status).toBe(200);
        const published = (await gatekeeper.resolveDID(made.body.did)).didDocumentData as { memeplex: Record<string, unknown> };

        expect(published.memeplex).toMatchObject({ kind: 'paper', pdf: pdf.body, source: source.body });

        // An edit keeps the files the paper has, and may leave one off.
        await anchor();
        expect((await agent.put(`/api/v1/objects/${made.body.did}`).send({ kind: 'paper', title: 'A paper, revised', summary: 'About it.', authors: [aliceDid], content: published.memeplex.content, pdf: pdf.body })).status).toBe(200);
    }, 120_000);

    it('names a source that is an archive as one, by its bytes', async () => {
        const { agent } = await granted(alice);

        expect((await send(agent, 'source', GZIP)).body).toMatchObject({ type: 'application/gzip', bytes: GZIP.length });
    }, 120_000);

    it('stores nothing that is not what it is said to be', async () => {
        const { agent } = await granted(alice);
        const added = jest.spyOn(files, 'add');

        for (const [kind, bytes, error] of [
            ['pdf', TEX, /not a PDF/],
            ['pdf', Buffer.from('<html>%PDF-'), /not a PDF/],
            ['source', Buffer.concat([Buffer.from('text'), Buffer.from([0])]), /LaTeX, or a gzip archive/],
            ['source', PDF, /LaTeX, or a gzip archive/],
            // A PDF that is text throughout is still a PDF.
            ['source', Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n'), /LaTeX, or a gzip archive/],
            ['source', Buffer.from([0xff, 0xfe, 0xfd]), /LaTeX, or a gzip archive/],
            ['image', PDF, /say which with `kind`/],
            [undefined, PDF, /say which with `kind`/],
            ['pdf', Buffer.alloc(0), /expected the bytes/],
        ] as const) {
            const refused = await send(agent, kind, bytes);

            expect([kind, refused.status]).toStrictEqual([kind, 400]);
            expect(refused.body.error).toMatch(error);
        }
        // Bytes sent as another type do not arrive as bytes.
        expect((await send(agent, 'pdf', PDF, 'application/pdf')).status).toBe(400);
        // More than a file may be.
        expect((await send(agent, 'pdf', Buffer.concat([PDF, Buffer.alloc(FILE_LIMIT)]))).status).toBe(413);
        expect(added).not.toHaveBeenCalled();
        added.mockRestore();
    }, 120_000);

    it('is for a user who has granted it, and counts a file with their images in the hour', async () => {
        expect((await send(request(app), 'pdf', PDF)).status).toBe(401);
        expect((await send(await signIn(bob), 'pdf', PDF)).status).toBe(403);

        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY],
            sessionLifetime: 60 * 60_000 * 3, challengeLifetime: 60_000, now: () => clock, content, images, files, imagesPerHour: 2,
        });
        const { agent } = await granted(alice);
        const image = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 0, g: 128, b: 0 } } }).png().toBuffer();

        expect((await agent.post('/api/v1/images').set('Content-Type', 'application/octet-stream').send(image)).status).toBe(200);
        expect((await send(agent, 'pdf', PDF)).status).toBe(200);
        const third = await send(agent, 'source', TEX);

        expect(third.status).toBe(429);
        expect(third.body.error).toMatch(/within the hour/);
    }, 120_000);

    it('publishes no paper that refers to a file it did not store for its publisher, or stored as another thing', async () => {
        // A session that outlasts the hour a file is kept for.
        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY],
            sessionLifetime: 60 * 60_000 * 3, challengeLifetime: 60_000, now: () => clock, content, images, files,
        });
        const { agent } = await granted(alice);
        const pdf = (await send(agent, 'pdf', PDF)).body;
        const source = (await send(agent, 'source', TEX)).body;
        const elsewhere = { cid: await gatekeeper.addData(PDF.subarray(0, 100)), type: 'application/pdf', bytes: 100 };
        const refused = async (more: Record<string, unknown>) => {
            const answer = await agent.post('/api/v1/objects').send(paper(more));

            expect([more, answer.status]).toStrictEqual([more, 400]);
            expect(answer.body.error).toMatch(/has not stored what/);
            // What to do about it is said of a file, and not of an article's text.
            expect(answer.body.error).toMatch(/send the file to \/files/);
        };

        // Bytes on the node that the service did not store.
        await refused({ pdf: elsewhere });
        // What it stored, said to be of another size or kind, or in the other's place.
        await refused({ pdf: { ...pdf, bytes: pdf.bytes + 1 } });
        await refused({ source: { ...source, type: 'application/gzip' } });
        await refused({ source: { ...pdf } });

        // What is no reference at all is refused as one, and breaks nothing.
        for (const odd of [{ cid: { toString: null }, type: 'application/pdf', bytes: 1 }, { cid: 7, type: 'application/pdf', bytes: 1 }, null, 'bafy', []]) {
            expect([odd, (await agent.post('/api/v1/objects').send(paper({ pdf: odd }))).status]).toStrictEqual([odd, 400]);
        }

        // What another user had it store is not this one's to publish.
        const other = await granted(bob);
        const bobDid = (await bob.resolveDID('bob')).didDocument!.id!;
        const theirs = await other.agent.post('/api/v1/objects').send({ kind: 'paper', title: 'Bob\'s', summary: 'His.', authors: [bobDid], body: BODY, pdf });

        expect(theirs.status).toBe(400);

        // Nor is it the publisher's once the hour it is kept for has gone.
        clock += 61 * 60_000;
        await refused({ pdf });
    }, 180_000);

    it('stores no more than it can hold for their papers, and forgets none it has answered for', async () => {
        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY],
            sessionLifetime: 60 * 60_000 * 3, challengeLifetime: 60_000, now: () => clock, content, images, files, filesHeld: 2,
        });
        const { agent } = await granted(alice);
        const added = jest.spyOn(files, 'add');
        const first = (await send(agent, 'pdf', PDF)).body;

        expect((await send(agent, 'source', TEX)).status).toBe(200);
        // A third would put out one of the two, so it is not stored at all.
        const third = await send(agent, 'source', GZIP);

        expect(third.status).toBe(503);
        expect(added).toHaveBeenCalledTimes(2);
        // The first is still the user's to publish.
        expect((await agent.post('/api/v1/objects').send(paper({ pdf: first }))).status).toBe(200);

        // Once those it holds are past their hour there is room.
        clock += 61 * 60_000;
        expect((await send(agent, 'source', GZIP)).status).toBe(200);
        added.mockRestore();
    }, 120_000);

    it('gives the last place it has to one of two files sent at once', async () => {
        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY],
            sessionLifetime: 60 * 60_000 * 3, challengeLifetime: 60_000, now: () => clock, content, images, files, filesHeld: 2,
        });
        const { agent } = await granted(alice);
        const first = (await send(agent, 'pdf', PDF)).body;
        const both = await Promise.all([send(agent, 'source', TEX), send(agent, 'source', GZIP)]);

        expect(both.map(each => each.status).sort()).toStrictEqual([200, 503]);
        // The one answered for before them is still the user's to publish.
        expect((await agent.post('/api/v1/objects').send(paper({ pdf: first }))).status).toBe(200);

        // A file that could not be stored gives its place back.
        clock += 61 * 60_000;
        const failing = jest.spyOn(files, 'add').mockRejectedValueOnce(new Error('no node'));

        expect((await send(agent, 'pdf', PDF)).status).toBe(502);
        failing.mockRestore();
        expect((await send(agent, 'pdf', PDF)).status).toBe(200);
        expect((await send(agent, 'source', TEX)).status).toBe(200);
    }, 120_000);

    it('stores none when it has nowhere to keep them', async () => {
        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY], now: () => clock,
            sessionLifetime: 60_000, challengeLifetime: 60_000, content,
        });
        const { agent } = await granted(alice);

        expect((await send(agent, 'pdf', PDF)).status).toBe(501);
    }, 120_000);
});

// An image embedded in text is an image asset at one version.
describe('an embedded image', () => {
    let reader: Awaited<ReturnType<typeof signIn>>;
    const picture = (colour: number) => sharp({ create: { width: 8, height: 8, channels: 3, background: { r: colour, g: 0, b: 0 } } }).png().toBuffer();
    const versionOf = async (did: string) => (await gatekeeper.resolveDID(did)).didDocumentMetadata!.versionId!;
    const imageAt = (did: string, versionId?: string, by: { get: (path: string) => request.Test } = reader) =>
        by.get(`/api/v1/images/${encodeURIComponent(did)}`).query(versionId ? { versionId } : {}).buffer(true).parse((res, done) => {
            const parts: Buffer[] = [];

            res.on('data', (part: Buffer) => parts.push(part));
            res.on('end', () => done(null, Buffer.concat(parts)));
        });
    const claimed = async (data: Buffer, file: Record<string, unknown> = {}, image: Record<string, unknown> = { width: 8, height: 8 }) => alice.createAsset({
        file: { cid: await gatekeeper.addData(data), type: 'image/png', bytes: data.length, ...file }, image,
    }, { registry: 'hyperswarm' });

    beforeEach(async () => {
        reader = await signIn(bob);
    }, 120_000);

    it('is served at the version named, for a browser to keep, to anyone', async () => {
        const first = await picture(255);
        const did = await alice.createImage(first, { registry: 'hyperswarm' });
        const version = await versionOf(did);

        // The image is replaced since, which is another version.
        await alice.updateImage(did, await picture(10));
        expect(await versionOf(did)).not.toBe(version);

        const served = await imageAt(did, version);

        expect(served.status).toBe(200);
        expect(served.headers['content-type']).toBe('image/png');
        expect(served.headers['x-content-type-options']).toBe('nosniff');
        expect(served.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
        expect(served.headers['cache-control']).toBe('private, max-age=31536000, immutable');
        expect(Buffer.compare(served.body, first)).toBe(0);
        expect(limits).toStrictEqual([IMAGE_LIMIT]);

        expect((await imageAt(did, version, request(app))).status).toBe(200);
    }, 120_000);

    it('is not found without a version, at a version that is not the asset\'s, or for what is no DID', async () => {
        const did = await alice.createImage(await picture(255), { registry: 'hyperswarm' });
        const none = await imageAt(did);

        expect(none.status).toBe(404);
        expect(none.headers['x-content-type-options']).toBe('nosniff');
        expect(none.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
        expect((await imageAt(did, 'bafyreinotaversionofthisasset')).status).toBe(404);
        const version = await versionOf(did);
        const resolved = jest.spyOn(service, 'resolveDID');
        expect((await imageAt('alice', version)).status).toBe(404);
        expect((await imageAt('reader@example.org', version)).status).toBe(404);
        expect(resolved).not.toHaveBeenCalled();
        resolved.mockRestore();
        expect(limits).toStrictEqual([]);
    }, 120_000);

    it('is not found for what is not an image of a kind and size that text may embed', async () => {
        const image = await picture(255);
        const refused = async (did: string) => expect((await imageAt(did, await versionOf(did))).status).toBe(404);

        await refused(aliceDid);
        await refused(await alice.createAsset({ note: 'no file' }, { registry: 'hyperswarm' }));
        await refused(await claimed(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), { type: 'image/svg+xml' }));
        // A kind an avatar may be and an embed may not.
        await refused(await claimed(image, { type: 'image/avif' }));
        await refused(await claimed(image, { type: 'text/html' }));
        // More bytes than an image may have, and more pixels, by its own account.
        await refused(await claimed(image, { bytes: IMAGE_LIMIT + 1 }));
        await refused(await claimed(image, {}, { width: 8000, height: 5001 }));
        expect(limits).toStrictEqual([]);

        // A deleted image has no version that is served.
        const deleted = await alice.createImage(image, { registry: 'hyperswarm' });
        await alice.revokeDID(deleted);
        await refused(deleted);
        expect(limits).toStrictEqual([]);
    }, 120_000);

    it('serves a JPEG named the short way, and one whose asset gives no size', async () => {
        const image = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 0, g: 0, b: 255 } } }).jpeg().toBuffer();
        const did = await claimed(image, { type: 'image/jpg', bytes: undefined }, { note: 'no size' });
        const served = await imageAt(did, await versionOf(did));

        expect(served.status).toBe(200);
        expect(served.headers['content-type']).toBe('image/jpeg');
    }, 120_000);
});

// What an identity says of itself in its document: a name, which is its own to
// choose, and an address, which is a domain's to give.
describe('an author\'s name and address', () => {
    let reader: Awaited<ReturnType<typeof signIn>>;
    const say = async (keymaster: Keymaster, did: string, more: Record<string, unknown>) => {
        const doc = await keymaster.resolveDID(did);

        await keymaster.updateDID(did, { ...doc, didDocumentData: { ...doc.didDocumentData as object, ...more } });
    };
    const identityOf = async (did: string) => (await reader.get(`/api/v1/identities/${encodeURIComponent(did)}`)).body;
    // What is found out is kept a while.
    const later = async () => {
        clock += 11 * 60_000;
        reader = await signIn(bob);
    };

    beforeEach(async () => {
        reader = await signIn(bob);
    }, 120_000);

    it('gives the name an identity gives itself, and the address its domain says is its own', async () => {
        await say(alice, aliceDid, { name: 'Alice A.', address: 'Alice@Example.org' });
        owners['alice@example.org'] = aliceDid;

        const answer = await reader.get(`/api/v1/identities/${encodeURIComponent(aliceDid)}`);

        expect(answer.status).toBe(200);
        expect(answer.headers['cache-control']).toBe('private, max-age=60');
        expect(answer.body).toStrictEqual({ did: aliceDid, name: 'Alice A.', address: 'alice@example.org' });
        expect(lookups).toStrictEqual(['alice@example.org']);

        // It is read by anyone, as a publication is.
        expect((await request(app).get(`/api/v1/identities/${encodeURIComponent(aliceDid)}`)).body).toStrictEqual({ did: aliceDid, name: 'Alice A.', address: 'alice@example.org' });

        // A HEAD request is answered as the GET is, without the body.
        const head = await request(app).head(`/api/v1/identities/${encodeURIComponent(aliceDid)}`);

        expect(head.status).toBe(200);
        expect(head.headers['cache-control']).toBe('private, max-age=60');
        expect((await request(app).head('/api/v1/me')).status).toBe(401);
    }, 120_000);

    // The node's client puts a DID in the path of its request.
    it('asks the node for nothing that has not the shape of a DID, from a request or from a document', async () => {
        const cid = await gatekeeper.addJSON({ didDocument: { id: aliceDid }, didDocumentData: { name: 'Not Alice' } });
        const resolved = jest.spyOn(service, 'resolveDID');

        for (const path of ['identities', 'avatars', 'images', 'file-assets']) {
            for (const did of [`did:cid:x/../../ipfs/json/${cid}`, 'did:cid:x/..', 'did:cid:x?y=1', 'did:cid:x#y', 'did:cid:', 'did::x', 'DID:cid:x']) {
                const answer = await request(app).get(`/api/v1/${path}/${encodeURIComponent(did)}`).query({ versionId: 'bafyversion' });

                expect([path, did, [400, 404].includes(answer.status)]).toStrictEqual([path, did, true]);
            }
        }
        expect(resolved).not.toHaveBeenCalled();

        // An avatar named by a document is a stranger's string as well.
        await say(alice, aliceDid, { avatar: `did:cid:x/../../ipfs/json/${cid}` });
        resolved.mockClear();
        expect((await request(app).get(`/api/v1/avatars/${encodeURIComponent(aliceDid)}`)).status).toBe(404);
        expect(resolved.mock.calls.map(call => call[0])).toStrictEqual([aliceDid]);
        resolved.mockRestore();
    }, 120_000);

    it('gives no address that its domain does not say is this identity\'s', async () => {
        const bobDid = (await bob.resolveDID('bob')).didDocument!.id!;

        await say(alice, aliceDid, { name: 'Alice', address: 'bob@example.org' });

        // The domain says it is another's.
        owners['bob@example.org'] = bobDid;
        expect(await identityOf(aliceDid)).toStrictEqual({ did: aliceDid, name: 'Alice' });

        // It says it is nobody's, cannot be reached, and does not answer.
        for (const owner of [null, 'unreachable', 'silent'] as const) {
            await later();
            owners['bob@example.org'] = owner;
            expect(await identityOf(aliceDid)).toStrictEqual({ did: aliceDid, name: 'Alice' });
        }
        expect(lookups).toHaveLength(4);
        // Every asking is ended, the one that had no answer among them.
        expect(signals.map(each => each.aborted)).toStrictEqual([true, true, true, true]);
    }, 120_000);

    it('asks no domain about what is not an address', async () => {
        const notOne = [
            'alice', 'alice@', '@example.org', 'a@b@c.org', 'alice @example.org', 'alice@example', `${'a'.repeat(250)}@example.org`, 7, { name: 'alice' },
            // What would be asked of somewhere other than the domain read.
            'alice@example.org/names', 'alice@example.org:8443', 'alice@user:pass@example.org', 'alice@example.org?x=1', 'alice@[::1]', 'a/../b@example.org',
            // What reads as another address than it is: text turned about, and letters that look like others.
            '\u202Emoc.knab@evil.example', 'alice@exam\u200Bple.org', 'alice@ex\u0430mple.org', '\u0430lice@example.org',
        ];

        for (const address of notOne) {
            await say(alice, aliceDid, { address });
            await later();
            expect(await identityOf(aliceDid)).toStrictEqual({ did: aliceDid });
        }
        expect(lookups).toStrictEqual([]);
    }, 120_000);

    it('passes a name on shortened, and with nothing in it that is not printed', async () => {
        await say(alice, aliceDid, { name: `  Alice\u202E\n\t the\u0000  First ${'x'.repeat(100)}` });
        const { name } = await identityOf(aliceDid);

        expect(name.startsWith('Alice the First xxx')).toBe(true);
        expect(name).toHaveLength(64);

        for (const empty of ['   ', '\u200B\u202E', 7, ['Alice'], null]) {
            await say(alice, aliceDid, { name: empty });
            await later();
            expect(await identityOf(aliceDid)).toStrictEqual({ did: aliceDid });
        }
    }, 120_000);

    it('asks a domain once in a while, however often it is asked itself', async () => {
        await say(alice, aliceDid, { address: 'alice@example.org' });
        owners['alice@example.org'] = aliceDid;

        await Promise.all([identityOf(aliceDid), identityOf(aliceDid), identityOf(aliceDid)]);
        expect(await identityOf(aliceDid)).toStrictEqual({ did: aliceDid, address: 'alice@example.org' });
        expect(lookups).toHaveLength(1);

        // The domain may give the name to another, and then it is not this identity's.
        owners['alice@example.org'] = null;
        await later();
        expect(await identityOf(aliceDid)).toStrictEqual({ did: aliceDid });
        expect(lookups).toHaveLength(2);
    }, 120_000);

    it('gives nothing for an identity that does not exist or is deleted, and confirms no address when it has nobody to ask', async () => {
        expect(await identityOf('did:cid:bagaaieranosuchidentityaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')).toStrictEqual({ did: 'did:cid:bagaaieranosuchidentityaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
        expect((await reader.get('/api/v1/identities/alice')).status).toBe(404);

        await say(alice, aliceDid, { name: 'Alice', address: 'alice@example.org' });
        owners['alice@example.org'] = aliceDid;
        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY], now: () => clock,
            sessionLifetime: 60_000, challengeLifetime: 60_000,
        });
        reader = await signIn(bob);
        expect(await identityOf(aliceDid)).toStrictEqual({ did: aliceDid, name: 'Alice' });
        expect(lookups).toStrictEqual([]);
    }, 120_000);
});

// Looking up the DID of an address, so that an author can be followed by address.
describe('looking up an address', () => {
    let reader: Awaited<ReturnType<typeof signIn>>;
    const ownerOf = (address: string) => reader.get(`/api/v1/addresses/${encodeURIComponent(address)}`);

    beforeEach(async () => {
        reader = await signIn(bob);
    }, 120_000);

    it('returns the DID the address\'s domain gives, for a signed-in user only', async () => {
        owners['alice@example.org'] = aliceDid;

        const answer = await ownerOf('Alice@Example.org');

        expect(answer.status).toBe(200);
        expect(answer.headers['cache-control']).toBe('private, max-age=60');
        expect(answer.body).toStrictEqual({ address: 'alice@example.org', did: aliceDid });
        expect(lookups).toStrictEqual(['alice@example.org']);

        // Each lookup is a request to a domain the caller chose.
        expect((await request(app).get('/api/v1/addresses/alice%40example.org')).status).toBe(401);
        expect(lookups).toHaveLength(1);
    }, 120_000);

    it('answers 404 when the domain gives no DID, cannot be reached, does not answer, or gives something else', async () => {
        for (const owner of [null, 'unreachable', 'silent', 'not a did', 'did:cid:x/../..'] as const) {
            clock += 11 * 60_000;
            reader = await signIn(bob);
            owners['bob@example.org'] = owner;
            expect((await ownerOf('bob@example.org')).status).toBe(404);
        }
        expect(lookups).toHaveLength(5);
        expect(signals.every(each => each.aborted)).toBe(true);
    }, 120_000);

    it('asks no domain about what is not an address', async () => {
        for (const address of ['alice', 'alice@example', 'a@b@c.org', 'alice@example.org:8443', 'alice@exаmple.org', `${'a'.repeat(250)}@example.org`]) {
            expect((await ownerOf(address)).status).toBe(404);
        }
        expect(lookups).toStrictEqual([]);
    }, 120_000);

    it('asks a domain once in a while, however often it is asked itself', async () => {
        owners['alice@example.org'] = aliceDid;

        await Promise.all([ownerOf('alice@example.org'), ownerOf('alice@example.org'), ownerOf('ALICE@example.org')]);
        expect(lookups).toHaveLength(1);

        clock += 11 * 60_000;
        reader = await signIn(bob);
        expect((await ownerOf('alice@example.org')).body.did).toBe(aliceDid);
        expect(lookups).toHaveLength(2);
    }, 120_000);

    it('does not return a DID on the site\'s block lists', async () => {
        owners['alice@example.org'] = aliceDid;
        blockedDids.add(aliceDid);

        expect((await ownerOf('alice@example.org')).status).toBe(404);
    }, 120_000);

    it('takes a name without a domain as an address at the site\'s own host name', async () => {
        owners['alice@example.org'] = aliceDid;
        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY],
            sessionLifetime: 60_000, challengeLifetime: 60_000, now: () => clock, addresses, publicURL: 'https://Example.org/memepool',
        });
        reader = await signIn(bob);

        expect((await ownerOf('Alice')).body).toStrictEqual({ address: 'alice@example.org', did: aliceDid });
        expect((await ownerOf('alice@example.org')).body).toStrictEqual({ address: 'alice@example.org', did: aliceDid });
        expect((await ownerOf('alice@other')).status).toBe(404);
        expect(lookups).toStrictEqual(['alice@example.org']);
    }, 120_000);
});

describe('block lists', () => {
    const picture = () => sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 0, g: 0, b: 255 } } }).png().toBuffer();
    const setAvatar = async (keymaster: Keymaster, did: string, avatar: string) => {
        const doc = await keymaster.resolveDID(did);

        await keymaster.updateDID(did, { ...doc, didDocumentData: { ...doc.didDocumentData as object, avatar, name: 'Alice A.' } });
    };

    it('refuses with 403 everything a listed author asks it to publish or store, and still answers their reads', async () => {
        const { agent } = await granted(alice);
        const published = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'Before the list.' })).body.did;

        blockedDids.add(aliceDid);

        const refused = [
            await agent.post('/api/v1/objects').send({ kind: 'post', text: 'After the list.' }),
            await agent.put(`/api/v1/objects/${published}`).send({ kind: 'post', text: 'Edited.' }),
            await agent.delete(`/api/v1/objects/${published}`),
            await agent.post('/api/v1/images').set('Content-Type', 'application/octet-stream').send(await picture()),
            await agent.post('/api/v1/files').query({ kind: 'pdf' }).set('Content-Type', 'application/octet-stream').send(Buffer.from('%PDF-1.7 a paper')),
            await agent.post('/api/v1/file-assets').query({ filename: 'data.csv', type: 'text/csv' }).set('Content-Type', 'application/octet-stream').send(Buffer.from('a,b\n1,2\n')),
        ];

        expect(refused.map(each => [each.status, each.body.error])).toStrictEqual(Array(6).fill([403, 'this site does not publish for you']));
        expect((await agent.get('/api/v1/me')).body.did).toBe(aliceDid);

        blockedDids.delete(aliceDid);
        expect((await agent.post('/api/v1/objects').send({ kind: 'post', text: 'Off the list.' })).status).toBe(200);
    }, 120_000);

    it('answers 404 for a listed identity\'s name and avatar', async () => {
        await setAvatar(alice, aliceDid, await alice.createImage(await picture(), { registry: 'hyperswarm' }));
        const avatar = () => request(app).get(`/api/v1/avatars/${encodeURIComponent(aliceDid)}`);
        const identity = () => request(app).get(`/api/v1/identities/${encodeURIComponent(aliceDid)}`);

        expect((await avatar()).status).toBe(200);
        expect((await identity()).body).toStrictEqual({ did: aliceDid, name: 'Alice A.' });

        blockedDids.add(aliceDid);
        expect((await avatar()).status).toBe(404);
        expect((await identity()).status).toBe(404);
    }, 120_000);

    it('answers 404 for a listed image, embedded or named as an avatar', async () => {
        const image = await alice.createImage(await picture(), { registry: 'hyperswarm' });
        const versionId = (await gatekeeper.resolveDID(image)).didDocumentMetadata!.versionId!;
        const embedded = () => request(app).get(`/api/v1/images/${encodeURIComponent(image)}`).query({ versionId });
        const avatar = () => request(app).get(`/api/v1/avatars/${encodeURIComponent(aliceDid)}`);

        await setAvatar(alice, aliceDid, image);
        expect((await embedded()).status).toBe(200);
        expect((await avatar()).status).toBe(200);

        // The image is listed and the identity is not.
        blockedDids.add(image);
        expect((await embedded()).status).toBe(404);
        expect((await avatar()).status).toBe(404);
        expect((await request(app).get(`/api/v1/identities/${encodeURIComponent(aliceDid)}`)).status).toBe(200);
    }, 120_000);

    it('answers 404 for a listed file asset', async () => {
        const file = await alice.createFile(Buffer.from('a,b\n1,2\n'), { registry: 'hyperswarm', filename: 'data.csv' });
        const versionId = (await gatekeeper.resolveDID(file)).didDocumentMetadata!.versionId!;
        const described = () => request(app).get(`/api/v1/file-assets/${encodeURIComponent(file)}`).query({ versionId });

        expect((await described()).status).toBe(200);
        blockedDids.add(file);
        const listed = await described();
        expect([listed.status, listed.headers['cache-control']]).toStrictEqual([404, undefined]);
    }, 120_000);

    it('looks up several file assets at once, open to anyone, each as the lookup of one answers, and leaves a listed one out', async () => {
        const file = await alice.createFile(Buffer.from('a,b\n1,2\n'), { registry: 'hyperswarm', filename: 'data.csv' });
        const image = await alice.createImage(await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toBuffer(), { registry: 'hyperswarm' });
        const versionOf = async (did: string) => (await gatekeeper.resolveDID(did)).didDocumentMetadata!.versionId!;
        const asked: [string, string][] = [[file, await versionOf(file)], [image, await versionOf(image)], [file, 'bafynosuchversion'], ['did:cid:x/..', 'bafyx'], [file, await versionOf(file)]];
        const lookup = (pairs: [string, string][]) => request(app).get(`/api/v1/file-assets?${new URLSearchParams(pairs.flatMap(([did, version]) => [['did', did], ['versionId', version]]))}`);
        const each = async () => Promise.all(asked.map(async ([did, versionId]) => {
            const single = await request(app).get(`/api/v1/file-assets/${encodeURIComponent(did)}`).query({ versionId });

            return { did, versionId, status: single.status, body: single.body };
        }));

        const found = await lookup(asked);

        expect(found.status).toBe(200);
        expect(found.headers['cache-control']).toBeUndefined();
        expect(found.body).toStrictEqual(await each());
        expect(found.body.map((entry: { status: number; body: unknown }) => [entry.status, entry.body === null])).toStrictEqual([[200, false], [200, true], [404, false], [404, false], [200, false]]);

        blockedDids.add(file);
        expect((await lookup(asked)).body).toStrictEqual(await each());
        expect((await lookup(asked)).body[0].status).toBe(404);

        for (const query of ['', `did=${file}`, `did=${file}&did=${image}&versionId=a`, new URLSearchParams(Array.from({ length: FILE_ASSETS_LIMIT + 1 }, (_, at) => [['did', `did:cid:x${at}`], ['versionId', 'a']]).flat() as [string, string][]).toString()]) {
            expect([query.slice(0, 40), (await request(app).get(`/api/v1/file-assets?${query}`)).status]).toStrictEqual([query.slice(0, 40), 400]);
        }
    }, 120_000);
});

describe('moving what the service holds for a user', () => {
    const ZEC = 'ZEC:mainnet';
    let reader: MemeplexClient;
    let readerKeymaster: Keymaster;
    let readerDid: string;

    // The indexer's list of a user's grants, from an index filled with every
    // DID the node has, as the indexer fills one.
    const grants = {
        async grantsBy(user: string) {
            const index = new MemeplexIndex();
            const dids = await gatekeeper.getDIDs() as string[];
            const histories = await gatekeeper.resolveVersions(dids);

            dids.forEach((did, at) => index.put(did, histories[at] as never));

            return index.grantsBy(user);
        },
    };

    beforeEach(async () => {
        ({ keymaster: readerKeymaster, did: readerDid } = await keymasterFor('reader'));
        reader = new MemeplexClient({ keymaster: readerKeymaster, gatekeeper, identity: 'reader' });
        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY, ZEC],
            sessionLifetime: 60_000, challengeLifetime: 60_000, now: () => clock, content, blocked: did => blockedDids.has(did), grants,
        });
    });

    // Alice's grant to the other client, the reader, anchored.
    async function grantReader(more: Record<string, unknown> = {}) {
        const { link } = await reader.requestGrant({ name: 'Reader', registries: [REGISTRY] });
        const readerGrant = await grant(alice, link, more);

        await anchor();

        return readerGrant;
    }

    const moves = (agent: ReturnType<typeof browser>, did?: string) => agent.get('/api/v1/moves').query(did ? { did } : {});
    const move = (agent: ReturnType<typeof browser>, to: string, dids: string[]) => agent.post('/api/v1/moves').send({ to, dids });
    const postsBy = async (agent: ReturnType<typeof browser>, count: number) => {
        const dids: string[] = [];

        for (let made = 0; made < count; made++) {
            dids.push((await agent.post('/api/v1/objects').send({ kind: 'post', text: `Post ${made}.` })).body.did);
        }

        return dids;
    };

    it('lists the user\'s own key as a destination, and moves what it holds there', async () => {
        const { agent } = await granted(alice);
        const [post] = await postsBy(agent, 1);
        await anchor();
        const targetVersion = (await client.publication(post)).versions[0].opid;
        const { did: tag } = (await agent.post('/api/v1/objects').send({ kind: 'tag', target: post, targetVersion, tag: 'good' })).body;
        await anchor();

        expect((await moves(agent)).body).toStrictEqual({ held: 2, destinations: [{ to: 'own', objects: [post, tag], left: [] }] });

        expect((await move(agent, 'own', [post, tag])).body).toStrictEqual({ results: [{ did: post, moved: true }, { did: tag, moved: true }] });
        await anchor();

        for (const did of [post, tag]) {
            const publication = await client.publication(did);

            expect(publication).toMatchObject({ state: 'published', current: 1 });
            expect(publication.memeplex!.grant).toBeUndefined();
            expect((await gatekeeper.resolveDID(did)).didDocument!.controller).toBe(aliceDid);
        }

        // The service does not hold them: it does not report on them.
        expect((await agent.get(`/api/v1/objects/${encodeURIComponent(post)}/state`)).status).toBe(404);
        expect((await moves(agent)).body).toStrictEqual({ held: 0, destinations: [{ to: 'own', objects: [], left: [] }] });
    }, 120_000);

    it('lists another client the user has granted, with the site it states, and moves to it what that client can then change', async () => {
        const { agent } = await granted(alice);
        const [post] = await postsBy(agent, 1);
        await readerKeymaster.publishSite('https://reader.example/pool');
        const readerGrant = await grantReader();

        expect((await moves(agent)).body.destinations).toStrictEqual([
            { to: 'own', objects: [post], left: [] },
            { to: readerGrant, client: readerDid, registry: REGISTRY, site: 'https://reader.example/pool', objects: [post], left: [] },
        ]);

        expect((await move(agent, readerGrant, [post])).body).toStrictEqual({ results: [{ did: post, moved: true }] });
        await anchor();
        expect(await client.publication(post)).toMatchObject({ state: 'published', current: 1, memeplex: { grant: readerGrant } });

        await reader.edit(post, { did: readerGrant, user: aliceDid, registry: REGISTRY }, { kind: 'post', text: 'Edited by the reader.' });
        await anchor();
        expect(await client.publication(post)).toMatchObject({ state: 'published', current: 2, memeplex: { text: 'Edited by the reader.' } });
        // An edit here continues it, since the reader holds it.
        expect((await agent.put(`/api/v1/objects/${post}`).send({ kind: 'post', text: 'Edited here.' })).body).toMatchObject({ continued: true });
    }, 120_000);

    it('moves to another client only what is on that client\'s registry', async () => {
        const { agent, grantDid } = await granted(alice);
        const onZec = await alice.createAsset({ memeplexGrant: { v: 1, client: serviceDid } }, { registry: ZEC });
        await anchor(() => true, ZEC);
        const [post] = await postsBy(agent, 1);
        const elsewhere = await client.publish({ did: onZec, user: aliceDid, registry: ZEC }, { kind: 'post', text: 'On another chain.' });
        await anchor();
        await anchor(() => true, ZEC);
        const readerGrant = await grantReader();

        expect((await client.publication(post)).memeplex!.grant).toBe(grantDid);
        expect((await moves(agent)).body.destinations).toStrictEqual([
            { to: 'own', objects: [post, elsewhere], left: [] },
            { to: readerGrant, client: readerDid, registry: REGISTRY, objects: [post], left: [{ did: elsewhere, reason: 'registry' }] },
        ]);
        expect((await move(agent, readerGrant, [elsewhere, post])).body).toStrictEqual({
            results: [{ did: elsewhere, moved: false, reason: 'registry' }, { did: post, moved: true }],
        });
        expect((await move(agent, 'own', [elsewhere])).body).toStrictEqual({ results: [{ did: elsewhere, moved: true }] });
    }, 120_000);

    it('refuses a destination that is not a grant of the user\'s in force, and moves nothing', async () => {
        const { agent } = await granted(alice);
        const [post] = await postsBy(agent, 1);
        await anchor();
        const { link } = await reader.requestGrant({ name: 'Reader', registries: [REGISTRY] });
        const waiting = await grant(alice, link);
        const bobs = await bob.createAsset({ memeplexGrant: { v: 1, client: readerDid } }, { registry: REGISTRY });
        await anchor();
        const revoked = await grantReader();
        expect(await alice.revokeDID(revoked)).toBe(true);
        await anchor();
        const before = (await gatekeeper.getQueue(REGISTRY)).length;

        for (const to of [bobs, revoked, aliceDid, post]) {
            const refused = await move(agent, to, [post]);

            expect([refused.status, refused.body]).toStrictEqual([400, { error: 'that is not a grant of yours in force' }]);
        }
        // The grant that waited is anchored, and in force.
        expect((await move(agent, waiting, [post])).body).toStrictEqual({ results: [{ did: post, moved: true }] });
        expect(await gatekeeper.getQueue(REGISTRY)).toHaveLength(before + 1);
        expect((await moves(agent)).body.destinations.map((each: { to: string }) => each.to)).toStrictEqual(['own', waiting]);
    }, 120_000);

    it('lists no grant that is not anchored or has expired', async () => {
        const { agent } = await granted(alice);
        const { link } = await reader.requestGrant({ name: 'Reader', registries: [REGISTRY] });
        await grant(alice, link, { expiresAt: '2026-11-01T00:00:00.000Z' });
        await anchor();
        await grant(alice, link);

        expect((await moves(agent)).body.destinations).toStrictEqual([{ to: 'own', objects: [], left: [] }]);
    }, 120_000);

    it('moves nothing it does not hold for the signed-in user', async () => {
        const { agent } = await granted(alice);
        const { agent: other } = await granted(bob);
        const [bobs] = await postsBy(other, 1);
        const [handed] = await postsBy(agent, 1);
        const own = await alice.createAsset({ memeplex: { v: 1, kind: 'post', author: aliceDid, text: 'My own.' } }, { registry: REGISTRY });
        await anchor();
        await client.handOver(handed);
        await anchor();
        const queued = (await gatekeeper.getQueue(REGISTRY)).length;

        expect((await move(agent, 'own', [bobs, handed, own, aliceDid])).body).toStrictEqual({
            results: [bobs, handed, own, aliceDid].map(did => ({ did, moved: false, reason: 'not-held' })),
        });
        expect((await moves(agent, bobs)).body).toStrictEqual({ held: 0, destinations: [{ to: 'own', objects: [], left: [] }] });
        expect(await gatekeeper.getQueue(REGISTRY)).toHaveLength(queued);
    }, 120_000);

    it('does not move an object that will never be published', async () => {
        const { agent, grantDid } = await granted(alice);
        const [late] = await postsBy(agent, 1);
        await alice.revokeDID(grantDid);
        await anchor(operation => operation.did === grantDid);
        await anchor();
        const second = await alice.createAsset({ memeplexGrant: { v: 1, client: serviceDid } }, { registry: REGISTRY });
        await anchor();

        // What a move refuses is not offered either, so asking again does not offer it again.
        expect((await moves(agent)).body.destinations).toStrictEqual([
            { to: 'own', objects: [], left: [{ did: late, reason: 'unpublished' }] },
            { to: second, here: true, registry: REGISTRY, objects: [], left: [{ did: late, reason: 'unpublished' }] },
        ]);
        expect((await move(agent, 'own', [late])).body).toStrictEqual({ results: [{ did: late, moved: false, reason: 'unpublished' }] });
        expect((await move(agent, second, [late])).body).toStrictEqual({ results: [{ did: late, moved: false, reason: 'unpublished' }] });
    }, 120_000);

    it('does not move an object whose latest version will never be attributed, and moves one whose latest version waits', async () => {
        const { agent, grantDid } = await granted(alice);
        const [late, waiting] = await postsBy(agent, 2);
        await anchor();
        expect((await agent.put(`/api/v1/objects/${waiting}`).send({ kind: 'post', text: 'Waiting.' })).status).toBe(200);
        expect(await alice.revokeDID(grantDid)).toBe(true);
        await anchor(operation => operation.did === grantDid);
        // An edit anchored after its grant was revoked: the object stays published as it was.
        await client.edit(late, { did: grantDid, user: aliceDid, registry: REGISTRY }, { kind: 'post', text: 'Too late.' });
        await anchor(operation => operation.did === late);
        const publication = await client.publication(late);

        expect(publication).toMatchObject({ state: 'published', current: 0 });
        expect(publication.versions[1].outcome).toBe('unattributed');
        expect((await client.publication(waiting)).versions[1].outcome).toBe('pending');

        expect((await moves(agent)).body.destinations).toStrictEqual([{ to: 'own', objects: [waiting], left: [{ did: late, reason: 'unattributed' }] }]);
        expect((await move(agent, 'own', [late, waiting])).body).toStrictEqual({
            results: [{ did: late, moved: false, reason: 'unattributed' }, { did: waiting, moved: true }],
        });
    }, 120_000);

    it('makes an edit wait for a move of the same user\'s object, which then continues it instead of the move undoing it', async () => {
        const { agent } = await granted(alice);
        const [post] = await postsBy(agent, 1);
        await anchor();
        const original = service.updateDID.bind(service);
        let release!: () => void;
        // Opened by the edit's write, where the edit does not wait for the move, and otherwise after a while.
        const gate = new Promise<void>(resolve => { release = resolve; setTimeout(resolve, 2000); });
        let calls = 0;
        let writing = () => undefined as void;
        const moveWrites = new Promise<void>(resolve => { writing = resolve; });
        const update = jest.spyOn(service, 'updateDID').mockImplementation(async (did, doc) => {
            calls += 1;
            if (calls === 1) {
                writing();
                await gate;
                return original(did, doc);
            }

            const written = await original(did, doc);

            release();
            return written;
        });

        const moving = move(agent, 'own', [post]).then(answer => answer);

        await moveWrites;

        const edit = await agent.put(`/api/v1/objects/${post}`).send({ kind: 'post', text: 'Edited.' });

        expect((await moving).body).toStrictEqual({ results: [{ did: post, moved: true }] });
        update.mockRestore();
        // The edit, made after the move, finds the post held by its author and continues it.
        expect(edit.body).toMatchObject({ continued: true });
        expect(await objectOf(edit.body.did)).toMatchObject({ continues: post, text: 'Edited.' });
        const latest = await gatekeeper.resolveDID(post);

        expect(latest.didDocument!.controller).toBe(aliceDid);
        expect((latest.didDocumentData as { memeplex: { text: string } }).memeplex.text).toBe('Post 0.');
    }, 120_000);

    it('leaves a published feed out of a move to another client or the user\'s key', async () => {
        const { agent, grantDid } = await granted(alice);
        const lists = { cid: await gatekeeper.addText('{"feed":1}'), type: 'application/json', bytes: 10 };
        const feed = await client.publish({ did: grantDid, user: aliceDid, registry: REGISTRY }, { kind: 'feed', title: 'Reading', content: lists });
        const [post] = await postsBy(agent, 1);
        await anchor();
        const readerGrant = await grantReader();

        expect((await moves(agent)).body).toStrictEqual({
            held: 2,
            destinations: [
                { to: 'own', objects: [post], left: [{ did: feed, reason: 'feed' }] },
                { to: readerGrant, client: readerDid, registry: REGISTRY, objects: [post], left: [{ did: feed, reason: 'feed' }] },
            ],
        });
        expect((await move(agent, 'own', [feed])).body).toStrictEqual({ results: [{ did: feed, moved: false, reason: 'feed' }] });
        expect((await move(agent, readerGrant, [feed])).body).toStrictEqual({ results: [{ did: feed, moved: false, reason: 'feed' }] });
    }, 120_000);

    it('moves what it holds under a grant that ended to the user\'s grant in force, feeds included, and can then change it', async () => {
        const { agent, grantDid: first } = await granted(alice);
        const [post] = await postsBy(agent, 1);
        const lists = { cid: await gatekeeper.addText('{"feed":1}'), type: 'application/json', bytes: 10 };
        const feed = await client.publish({ did: first, user: aliceDid, registry: REGISTRY }, { kind: 'feed', title: 'Reading', content: lists });
        await anchor();
        expect(await alice.revokeDID(first)).toBe(true);
        await anchor();
        const second = await alice.createAsset({ memeplexGrant: { v: 1, client: serviceDid } }, { registry: REGISTRY });
        await anchor();
        const [later] = await postsBy(agent, 1);
        await anchor();

        const listed = (await moves(agent)).body.destinations;

        expect(listed).toHaveLength(2);
        expect(listed[0]).toStrictEqual({ to: 'own', objects: [post, later], left: [{ did: feed, reason: 'feed' }] });
        expect(listed.find((each: { here?: true }) => each.here)).toStrictEqual({ to: second, here: true, registry: REGISTRY, objects: [post, feed], left: [] });

        expect((await move(agent, second, [post, feed, later])).body).toStrictEqual({
            results: [{ did: post, moved: true }, { did: feed, moved: true }, { did: later, moved: false, reason: 'there' }],
        });
        await anchor();

        expect(await client.publication(post)).toMatchObject({ state: 'published', current: 1, memeplex: { grant: second } });
        expect(await client.publication(feed)).toMatchObject({ state: 'published', current: 1, memeplex: { grant: second } });
        expect((await agent.put(`/api/v1/objects/${post}`).send({ kind: 'post', text: 'Edited.' })).status).toBe(200);
        expect((await agent.get(`/api/v1/objects/${encodeURIComponent(post)}/state`)).body).toStrictEqual({ state: 'published', registry: REGISTRY });
        expect((await moves(agent)).body.destinations.some((each: { here?: true }) => each.here)).toBe(false);
    }, 120_000);

    it('moves everything in several requests, a bounded number at a time, until nothing is left', async () => {
        const { agent } = await granted(alice);
        const posts = await postsBy(agent, MOVE_LIMIT + 3);
        await anchor();

        expect((await move(agent, 'own', posts)).status).toBe(400);

        let left: string[] = (await moves(agent)).body.destinations[0].objects;
        let requests = 0;

        expect(new Set(left)).toStrictEqual(new Set(posts));
        while (left.length > 0) {
            const { results } = (await move(agent, 'own', left.slice(0, MOVE_LIMIT))).body;

            expect(results.every((each: { moved: boolean }) => each.moved)).toBe(true);
            requests += 1;
            left = (await moves(agent)).body.destinations[0].objects;
        }

        expect(requests).toBe(2);
        expect((await moves(agent)).body.held).toBe(0);
        await anchor();
        expect((await client.publication(posts[0])).memeplex!.grant).toBeUndefined();
    }, 120_000);

    it('reports a failure part way, moves the rest, and moves what failed when asked again', async () => {
        const { agent } = await granted(alice);
        const posts = await postsBy(agent, 3);
        await anchor();
        const update = jest.spyOn(service, 'updateDID').mockImplementationOnce(() => Promise.reject(new Error('the node is unreachable')));

        expect((await move(agent, 'own', posts)).body).toStrictEqual({
            results: [{ did: posts[0], moved: false, reason: 'failed' }, { did: posts[1], moved: true }, { did: posts[2], moved: true }],
        });
        update.mockRestore();

        expect((await move(agent, 'own', posts)).body).toStrictEqual({
            results: [{ did: posts[0], moved: true }, { did: posts[1], moved: false, reason: 'not-held' }, { did: posts[2], moved: false, reason: 'not-held' }],
        });
    }, 120_000);

    it('hands an object over once when two requests ask at the same time', async () => {
        const { agent } = await granted(alice);
        const [post] = await postsBy(agent, 1);
        await anchor();
        const second = await signIn(alice);

        const answers = await Promise.all([move(agent, 'own', [post]), move(second, 'own', [post])]);

        expect(answers.map(each => each.body.results[0].moved).sort()).toStrictEqual([false, true]);
        expect(await gatekeeper.getQueue(REGISTRY)).toHaveLength(1);
    }, 120_000);

    it('refuses a move to nobody signed in, to a listed author, and a request it cannot read', async () => {
        const { agent } = await granted(alice);
        const [post] = await postsBy(agent, 1);

        expect((await request(app).post('/api/v1/moves').send({ to: 'own', dids: [post] })).status).toBe(401);
        expect((await request(app).get('/api/v1/moves')).status).toBe(401);
        for (const body of [{ to: 'own' }, { to: 'own', dids: [] }, { to: 'own', dids: [post, post] }, { to: 'nobody', dids: [post] }, { dids: [post] }, { to: 'own', dids: ['post'] }]) {
            expect((await agent.post('/api/v1/moves').send(body)).status).toBe(400);
        }
        expect((await agent.get('/api/v1/moves').query({ did: 'post' })).status).toBe(400);

        blockedDids.add(aliceDid);
        expect((await move(agent, 'own', [post])).status).toBe(403);
    }, 120_000);

    it('fails, rather than reporting nothing held, where the grant an object is held under cannot be read', async () => {
        const { agent, grantDid } = await granted(alice);
        const [post] = await postsBy(agent, 1);
        await anchor();
        const versions = client.versions.bind(client);
        const read = jest.spyOn(client, 'versions').mockImplementation(did => (did === grantDid ? Promise.reject(new Error('the node is unreachable')) : versions(did)));

        try {
            const listed = await moves(agent);

            expect([listed.status, listed.body]).toStrictEqual([502, { error: 'the node could not be read' }]);
            expect((await move(agent, 'own', [post])).body).toStrictEqual({ results: [{ did: post, moved: false, reason: 'failed' }] });
        }
        finally {
            read.mockRestore();
        }

        expect((await move(agent, 'own', [post])).body).toStrictEqual({ results: [{ did: post, moved: true }] });
    }, 120_000);

    it('lists no other client, and says so, where the indexer cannot be read', async () => {
        const { agent } = await granted(alice);
        await grantReader();

        jest.spyOn(grants, 'grantsBy').mockRejectedValueOnce(new Error('the indexer is down'));
        expect((await moves(agent)).body).toStrictEqual({ held: 0, destinations: [{ to: 'own', objects: [], left: [] }], unlisted: true });
    }, 120_000);
});

describe('collections', () => {
    // The service reads a document back from the node, as the service wires it.
    beforeEach(() => {
        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY],
            sessionLifetime: 60_000, challengeLifetime: 60_000, now: () => clock,
            content: { ...content, text: (cid: string) => gatekeeper.getText(cid).catch(() => null) },
        });
    });

    // A document's entries, as the service is sent them.
    const book = (member: string) => [{ title: 'Part one', entries: [{ did: member }, { did: member, version: 'bagaaierapinnedversionofamemberxx' }] }];
    const documentOf = async (did: string) => JSON.parse(await gatekeeper.getText((await objectOf(did)).content.cid) as string);

    it('publishes a collection with the document it builds from the entries, stored on the node, and gives the version made', async () => {
        const { agent, grantDid } = await granted(alice);
        const { did: member } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'A chapter.' })).body;
        const storedBefore = stored;

        // A member of an entry that the rules do not name is not stored.
        const entries = [{ title: 'Part one', note: 'dropped', entries: [{ did: member }, { did: member, version: 'bagaaierapinnedversionofamemberxx' }] }];
        const published = await agent.post('/api/v1/collections').send({ title: 'A book', subtitle: 'In parts', summary: 'What it is about.', entries });

        expect(published.status).toBe(200);
        expect(published.body).toStrictEqual({ did: expect.any(String), version: (await gatekeeper.resolveDID(published.body.did)).didDocumentMetadata?.versionId });
        expect(stored).toBe(storedBefore + 1);

        const object = await objectOf(published.body.did);

        expect(object).toStrictEqual({
            v: 1, kind: 'collection', author: aliceDid, grant: grantDid, title: 'A book', subtitle: 'In parts', summary: 'What it is about.',
            content: { cid: expect.any(String), type: 'application/json', bytes: expect.any(Number) },
        });
        expect(await documentOf(published.body.did)).toStrictEqual({ collection: 1, entries: book(member) });
        await anchor();
        expect(await client.publication(published.body.did)).toMatchObject({ state: 'published' });
    }, 120_000);

    it('names the collection it made when the new version cannot be read back, so that a retry does not make a second', async () => {
        const { agent } = await granted(alice);
        const made: string[] = [];
        const publish = client.publish.bind(client);
        const versions = client.versions.bind(client);
        const publishing = jest.spyOn(client, 'publish').mockImplementation(async (...args: Parameters<MemeplexClient['publish']>) => {
            const did = await publish(...args);

            made.push(did);
            return did;
        });
        const reading = jest.spyOn(client, 'versions').mockImplementation(async (did: string) => {
            if (made.includes(did)) {
                throw new Error('the node did not answer');
            }
            return versions(did);
        });

        try {
            const published = await agent.post('/api/v1/collections').send({ title: 'A book', entries: [] });

            expect(published.status).toBe(200);
            expect(published.body).toStrictEqual({ did: made[0] });
        }
        finally {
            publishing.mockRestore();
            reading.mockRestore();
        }
    }, 120_000);

    it('refuses a document that breaks a rule, with the rule, and creates and stores nothing', async () => {
        const { agent } = await granted(alice);
        const queued = (await gatekeeper.getQueue(REGISTRY)).length;
        const deep = (depth: number): Record<string, unknown> => (depth === 1 ? { did: aliceDid } : { title: `Level ${depth}`, entries: [deep(depth - 1)] });

        for (const [body, error] of [
            [{ title: 'A book' }, '`entries` is a list'],
            [{ title: 'A book', entries: [{ title: 'Empty heading' }] }, 'a heading, an entry without a `did`, has a `title` and entries under it'],
            [{ title: 'A book', entries: [{ version: 'bagaaierapinnedversionofamemberxx' }] }, 'an entry with a `version` has a `did`'],
            [{ title: 'A book', entries: [deep(5)] }, 'entries are at most 4 deep'],
            [{ title: 'A book', entries: Array.from({ length: 2001 }, () => ({ did: aliceDid })) }, 'a collection has at most 2000 entries'],
            [{ entries: [] }, '`title` is the collection\'s title'],
        ] as const) {
            expect(await agent.post('/api/v1/collections').send(body)).toMatchObject({ status: 400, body: { error } });
        }
        // What the schema refuses of the object itself.
        expect((await agent.post('/api/v1/collections').send({ title: 'x'.repeat(301), entries: [] })).status).toBe(400);
        expect(stored).toBe(0);
        expect(await gatekeeper.getQueue(REGISTRY)).toHaveLength(queued);
    }, 120_000);

    it('refuses a collection where the grant does not allow one', async () => {
        const agent = await signIn(alice);

        await grant(alice, (await agent.get('/api/v1/me')).body.link, { actions: ['memeplex:post'] });
        await anchor();

        expect(await agent.post('/api/v1/collections').send({ title: 'A book', entries: [] }))
            .toMatchObject({ status: 403, body: { error: 'your grant does not allow a collection' } });
        expect(stored).toBe(0);
    }, 120_000);

    it('publishes and edits no collection through the route for other objects', async () => {
        const { agent } = await granted(alice);
        const queued = (await gatekeeper.getQueue(REGISTRY)).length;
        const document = { cid: await gatekeeper.addText('{"collection":1,"entries":[]}'), type: 'application/json', bytes: 30 };

        for (const body of [
            { kind: 'collection', title: 'A book', content: document },
            { kind: 'collection', title: 'A book', body: '{"collection":1,"entries":[]}' },
        ]) {
            expect(await agent.post('/api/v1/objects').send(body))
                .toMatchObject({ status: 400, body: { error: 'a collection is published and edited through /collections, which stores its document' } });
        }
        expect(await gatekeeper.getQueue(REGISTRY)).toHaveLength(queued);

        const { did } = (await agent.post('/api/v1/collections').send({ title: 'A book', entries: [] })).body;
        const kept = (await objectOf(did)).content;

        // Not even with the reference it already has.
        expect((await agent.put(`/api/v1/objects/${did}`).send({ kind: 'collection', title: 'Renamed', content: kept })).status).toBe(400);
        expect((await agent.put(`/api/v1/objects/${did}`).send({ kind: 'post', text: 'Something else.' })).status).toBe(400);
        expect(await objectOf(did)).toMatchObject({ title: 'A book' });
    }, 120_000);

    it('gives no entries where the object a change would be made to cannot be found, rather than those of the object asked for', async () => {
        const { agent } = await granted(alice);
        const { did } = (await agent.post('/api/v1/collections').send({ title: 'A book', entries: [{ did: aliceDid }] })).body;
        const failing = jest.spyOn(client, 'grantsFrom').mockRejectedValue(new Error('the node did not answer'));

        try {
            expect(await agent.get(`/api/v1/collections/${did}/entries`)).toMatchObject({ status: 502, body: { error: 'the object a change would be made to could not be found' } });
        }
        finally {
            failing.mockRestore();
        }
        expect((await agent.get(`/api/v1/collections/${did}/entries`)).body).toStrictEqual({ did, entries: [{ did: aliceDid }] });
    }, 120_000);

    it('stores the Markdown text that presents a collection in its document, gives it back with the entries, and refuses a text that is not a string', async () => {
        const { agent } = await granted(alice);
        const { did: member } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'A chapter.' })).body;
        const text = '## The book\n\nStart here.';
        const { did } = (await agent.post('/api/v1/collections').send({ title: 'A book', entries: [{ did: member }], text })).body;
        await anchor();

        expect(await documentOf(did)).toStrictEqual({ collection: 1, entries: [{ did: member }], text });
        expect((await agent.get(`/api/v1/collections/${did}/entries`)).body).toStrictEqual({ did, entries: [{ did: member }], text });

        // An edit without text leaves the collection with none.
        await agent.put(`/api/v1/collections/${did}`).send({ title: 'A book', entries: [{ did: member }] });
        expect(await documentOf(did)).toStrictEqual({ collection: 1, entries: [{ did: member }] });

        expect(await agent.post('/api/v1/collections').send({ title: 'A book', entries: [], text: 3 }))
            .toMatchObject({ status: 400, body: { error: 'a collection\'s `text` is text' } });
    }, 120_000);

    it('edits a collection with a new document, gives its author the entries as stored, and withdraws it', async () => {
        const { agent } = await granted(alice);
        const { agent: other } = await granted(bob);
        const { did: member } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'A chapter.' })).body;
        const { did } = (await agent.post('/api/v1/collections').send({ title: 'A book', summary: 'About it.', entries: [{ did: member }] })).body;
        await anchor();

        expect((await agent.get(`/api/v1/collections/${did}/entries`)).body).toStrictEqual({ did, entries: [{ did: member }] });
        // Only its author reads the entries here; anyone reads its contents from the indexer.
        expect((await other.get(`/api/v1/collections/${did}/entries`)).status).toBe(404);
        expect((await agent.get(`/api/v1/collections/${member}/entries`)).status).toBe(404);
        expect((await request(app).get(`/api/v1/collections/${did}/entries`)).status).toBe(401);

        const edited = await agent.put(`/api/v1/collections/${did}`).send({ title: 'A book, revised', entries: book(member) });

        expect(edited.body).toStrictEqual({ did, version: (await gatekeeper.resolveDID(did)).didDocumentMetadata?.versionId });
        // An edit replaces the object's fields: the summary it leaves out is gone.
        expect(await objectOf(did)).toMatchObject({ title: 'A book, revised' });
        expect((await objectOf(did)).summary).toBeUndefined();
        expect(await documentOf(did)).toStrictEqual({ collection: 1, entries: book(member) });
        expect((await agent.get(`/api/v1/collections/${did}/entries`)).body).toStrictEqual({ did, entries: book(member) });

        // Another user's change is refused, and so is a change to what is not a collection.
        expect((await other.put(`/api/v1/collections/${did}`).send({ title: 'Mine now', entries: [] })).status).toBeGreaterThanOrEqual(400);
        expect(await agent.put(`/api/v1/collections/${member}`).send({ title: 'A post', entries: [] }))
            .toMatchObject({ status: 400, body: { error: 'that is not a collection' } });
        expect(await agent.delete(`/api/v1/collections/${member}`)).toMatchObject({ status: 400, body: { error: 'that is not a collection' } });

        expect((await agent.delete(`/api/v1/collections/${did}`)).body).toStrictEqual({ did });
        expect((await gatekeeper.resolveDID(did)).didDocumentMetadata?.deactivated).toBe(true);
        await anchor();
        expect(await client.publication(did)).toMatchObject({ state: 'withdrawn' });
    }, 120_000);
});

describe('whether the avatar route serves an identity\'s avatar', () => {
    const PERSON = 'did:cid:bagaaieraperson';
    const PICTURE = 'did:cid:bagaaierapicture';
    const picture = { didDocumentData: { file: { cid: 'bafkreipicture', type: 'image/png', bytes: 100 }, image: { width: 1, height: 1 } } };

    it('is so only for an avatar named by DID, of a type and size the route serves, with neither on a block list', async () => {
        const docs: Record<string, object> = { [PERSON]: { didDocumentData: { avatar: ` ${PICTURE} ` } }, [PICTURE]: picture };
        const resolved: string[] = [];
        const resolve = async (did: string) => { resolved.push(did); return docs[did] ?? {}; };

        expect(await servesAvatar(resolve, () => false, PERSON)).toBe(true);
        expect(await servesAvatar(resolve, did => did === PICTURE, PERSON)).toBe(false);
        expect(await servesAvatar(resolve, did => did === PERSON, PERSON)).toBe(false);

        docs[PICTURE] = { didDocumentData: { ...picture.didDocumentData, file: { ...picture.didDocumentData.file, type: 'image/svg+xml' } } };
        expect(await servesAvatar(resolve, () => false, PERSON)).toBe(false);
        docs[PICTURE] = { didDocumentData: { ...picture.didDocumentData, file: { ...picture.didDocumentData.file, bytes: AVATAR_LIMIT + 1 } } };
        expect(await servesAvatar(resolve, () => false, PERSON)).toBe(false);

        // An alias or an address is not looked up.
        resolved.length = 0;
        for (const named of ['portrait', 'alice@example.org']) {
            docs[PERSON] = { didDocumentData: { avatar: named } };
            expect(await servesAvatar(resolve, () => false, PERSON)).toBe(false);
        }
        expect(resolved).toStrictEqual([PERSON, PERSON]);
        expect(await servesAvatar(resolve, () => false, 'alice')).toBe(false);
    });
});

describe('the site a client states', () => {
    const SITE = 'https://alice.example/memepool';
    // Which DID the Memepool at each site says it is, and what was asked.
    let says: Record<string, string | 'unreachable' | 'silent'> = {};
    let asked: string[] = [];
    const sites = {
        did: async (site: string) => {
            asked.push(site);
            const said = says[site];

            if (said === 'unreachable') {
                throw new Error('the site cannot be reached');
            }
            if (said === 'silent') {
                return new Promise<null>(() => undefined);
            }

            return said ?? null;
        },
    };
    const siteOf = (did: string) => request(app).get(`/api/v1/sites/${encodeURIComponent(did)}`);

    beforeEach(() => {
        says = {};
        asked = [];
        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY],
            sessionLifetime: 60_000, challengeLifetime: 60_000, now: () => clock, content, images, addresses, files, sites,
            publicURL: 'https://node.example/memepool', blocked: did => blockedDids.has(did),
        });
    });

    it('gives the site a client states where the site says it is that client, to anyone', async () => {
        await alice.publishSite(SITE);
        says[SITE] = aliceDid;

        const answer = await siteOf(aliceDid);

        expect(answer.status).toBe(200);
        expect(answer.headers['cache-control']).toBe('private, max-age=60');
        expect(answer.body).toStrictEqual({ did: aliceDid, site: SITE });
        expect(asked).toStrictEqual([SITE]);

        // What is found is kept a while, and asked again after.
        expect((await siteOf(aliceDid)).body).toStrictEqual({ did: aliceDid, site: SITE });
        expect(asked).toHaveLength(1);
        clock += 11 * 60_000;
        expect((await siteOf(aliceDid)).status).toBe(200);
        expect(asked).toHaveLength(2);
    }, 120_000);

    it('gives its own site without asking, and none where it has no public address', async () => {
        expect((await siteOf(serviceDid)).body).toStrictEqual({ did: serviceDid, site: 'https://node.example/memepool', here: true });
        expect(asked).toStrictEqual([]);

        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY],
            sessionLifetime: 60_000, challengeLifetime: 60_000, now: () => clock, sites,
        });
        expect((await siteOf(serviceDid)).status).toBe(404);
    }, 120_000);

    it('answers 404 where the site is another DID, cannot be reached, does not answer, or none is stated', async () => {
        const bobDid = (await bob.resolveDID('bob')).didDocument!.id!;

        // None stated: nothing is asked.
        expect((await siteOf(aliceDid)).status).toBe(404);
        expect(asked).toStrictEqual([]);

        await alice.publishSite(SITE);
        for (const said of [bobDid, 'unreachable', 'silent'] as const) {
            clock += 11 * 60_000;
            says[SITE] = said;
            expect([said, (await siteOf(aliceDid)).status]).toStrictEqual([said, 404]);
        }
        expect(asked).toHaveLength(3);

        // A failed answer is kept a while too, so the site is not asked again at once.
        says[SITE] = aliceDid;
        expect((await siteOf(aliceDid)).status).toBe(404);
        expect(asked).toHaveLength(3);
    }, 120_000);

    it('answers 404 for a listed DID, and for what is not a DID, without asking', async () => {
        await alice.publishSite(SITE);
        says[SITE] = aliceDid;
        blockedDids.add(aliceDid);

        expect((await siteOf(aliceDid)).status).toBe(404);
        expect((await siteOf('did:cid:x/..')).status).toBe(404);
        expect(asked).toStrictEqual([]);
    }, 120_000);
});

describe('failures of the node, and services without some parts', () => {
    // An app with the options every test here shares, and `more`.
    const appWith = (more: Partial<Parameters<typeof createMemepoolApp>[0]> = {}) => createMemepoolApp({
        grantsKept: 0,
        client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY],
        sessionLifetime: 60_000, challengeLifetime: 60_000, now: () => clock, content, images, addresses, files,
        blocked: did => blockedDids.has(did), ...more,
    });
    // An unexpected error is logged as well as answered with 500.
    const quietly = () => jest.spyOn(console, 'error').mockImplementation(() => undefined);

    it('answers 500 when a grant request cannot be made, and makes one on the next read', async () => {
        const agent = await signIn(alice);
        const logged = quietly();
        const requesting = jest.spyOn(client, 'requestGrant').mockRejectedValueOnce(new Error('the node did not answer'));

        try {
            expect((await agent.get('/api/v1/me')).status).toBe(500);
        }
        finally {
            requesting.mockRestore();
            logged.mockRestore();
        }
        expect(parseGrantLink((await agent.get('/api/v1/me')).body.link)).toMatch(/^did:cid:/);
    }, 120_000);

    it('answers 500 when publishing fails in a way that is neither a refusal nor the node\'s', async () => {
        const { agent } = await granted(alice);
        const logged = quietly();
        const publishing = jest.spyOn(client, 'publish').mockRejectedValueOnce(new Error('something else'));

        try {
            const answer = await agent.post('/api/v1/objects').send({ kind: 'post', text: 'A post.' });

            expect([answer.status, answer.body]).toStrictEqual([500, { error: 'the service could not answer' }]);
        }
        finally {
            publishing.mockRestore();
            logged.mockRestore();
        }
    }, 120_000);

    it('says nothing of an object\'s state when the node cannot be read', async () => {
        const { agent } = await granted(alice);
        const { did } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'A post.' })).body;
        const reading = jest.spyOn(client, 'versions').mockRejectedValueOnce(new Error('the node did not answer'));

        try {
            const answer = await agent.get(`/api/v1/objects/${did}/state`);

            expect([answer.status, answer.body]).toStrictEqual([404, { error: 'no object of yours that this service published' }]);
        }
        finally {
            reading.mockRestore();
        }
        expect((await agent.get(`/api/v1/objects/${did}/state`)).body).toStrictEqual({ state: 'pending', registry: REGISTRY });
    }, 120_000);

    it('does not list what a user published under their own key among what the service holds for them', async () => {
        const { agent } = await granted(alice);
        const own = await new MemeplexClient({ keymaster: alice, gatekeeper, identity: 'alice' }).publishOwn(REGISTRY, { kind: 'post', text: 'Mine.' });
        const { did: held } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'Held here.' })).body;

        await anchor();

        const { destinations } = (await agent.get('/api/v1/moves')).body;

        expect(destinations).toContainEqual({ to: 'own', objects: [held], left: [] });
        expect(JSON.stringify(destinations)).not.toContain(own);
    }, 120_000);

    it('answers 502 to a move when the destination grant cannot be read', async () => {
        const { agent, grantDid } = await granted(alice);
        const { did } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'Held here.' })).body;
        const reading = jest.spyOn(client, 'versions').mockRejectedValueOnce(new Error('the node did not answer'));

        try {
            const answer = await agent.post('/api/v1/moves').send({ to: grantDid, dids: [did] });

            expect([answer.status, answer.body]).toStrictEqual([502, { error: 'the node could not be read' }]);
        }
        finally {
            reading.mockRestore();
        }
    }, 120_000);

    it('stores no file to embed where its Keymaster cannot, and answers 502 when the node does not store one', async () => {
        // The service's Keymaster, with `createFileStream` replaced.
        const replacing = (createFileStream: unknown) => new Proxy(service, {
            get(target, property) {
                if (property === 'createFileStream') {
                    return createFileStream;
                }
                const value = Reflect.get(target, property);

                return typeof value === 'function' ? value.bind(target) : value;
            },
        });
        const without = replacing(undefined);
        const failing = replacing(async () => { throw new Error('the node did not store it'); });
        let signedIn = false;
        const stored = async (keymaster: Keymaster) => {
            app = appWith({ keymaster });
            const agent = signedIn ? await signIn(alice) : (await granted(alice)).agent;

            signedIn = true;

            return agent.post('/api/v1/file-assets').query({ filename: 'data.csv', type: 'text/csv' })
                .set('Content-Type', 'application/octet-stream').send(Buffer.from('a,b\n1,2\n'));
        };

        const unstored = await stored(without);

        expect([unstored.status, unstored.body]).toStrictEqual([501, { error: 'this service stores no files to embed' }]);

        const refused = await stored(failing);

        expect([refused.status, refused.body]).toStrictEqual([502, { error: 'the node did not store the file' }]);
    }, 120_000);

    it('publishes no collection where it stores no content', async () => {
        app = appWith({ content: undefined });
        const { agent } = await granted(alice);
        const answer = await agent.post('/api/v1/collections').send({ title: 'A book', entries: [] });

        expect([answer.status, answer.body]).toStrictEqual([501, { error: 'this service stores no content, so it publishes no collection' }]);
    }, 120_000);

    it('gives nothing of an identity that is deactivated or whose data is not an object', async () => {
        const { keymaster: carol, did: carolDid } = await keymasterFor('carol');

        await carol.updateDID(carolDid, { ...await carol.resolveDID(carolDid), didDocumentData: 'not an object' } as never);
        expect((await request(app).get(`/api/v1/identities/${carolDid}`)).body).toStrictEqual({ did: carolDid });

        const bobDid = (await bob.resolveDID('bob')).didDocument!.id!;

        await bob.updateDID(bobDid, { ...await bob.resolveDID(bobDid), didDocumentData: { name: 'Bob' } } as never);
        expect(await bob.revokeDID(bobDid)).toBe(true);
        expect((await request(app).get(`/api/v1/identities/${bobDid}`)).body).toStrictEqual({ did: bobDid });
    }, 120_000);

    it('confirms no address and no site where it has no way to ask', async () => {
        app = appWith({ addresses: undefined });
        await alice.updateDID(aliceDid, { ...await alice.resolveDID(aliceDid), didDocumentData: { name: 'Alice', address: 'alice@example.org' } } as never);
        await alice.publishSite('https://alice.example/memepool');

        expect((await request(app).get(`/api/v1/identities/${aliceDid}`)).body).toStrictEqual({ did: aliceDid, name: 'Alice' });
        expect((await request(app).get(`/api/v1/sites/${aliceDid}`)).status).toBe(404);

        const agent = await signIn(alice);

        expect((await agent.get('/api/v1/addresses/alice@example.org')).status).toBe(404);
    }, 120_000);

    it('completes no name to an address where its public address is not a URL', async () => {
        app = appWith({ publicURL: 'not a URL' });
        owners = { 'alice@': aliceDid };

        const agent = await signIn(alice);

        expect((await agent.get('/api/v1/addresses/alice')).status).toBe(404);
        expect(lookups).toStrictEqual([]);
    }, 120_000);

    it('serves the pages\' files for a browser to keep, and asks for the page itself each time', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'memepool-pages-'));

        try {
            await mkdir(join(dir, 'assets'));
            await writeFile(join(dir, 'index.html'), '<!DOCTYPE html><html><head><title>Memepool</title></head><body></body></html>');
            await writeFile(join(dir, 'assets', 'app.js'), 'console.log(1);');
            app = appWith({ pagesDir: dir });

            const script = await request(app).get('/assets/app.js');

            expect([script.status, script.headers['cache-control']]).toStrictEqual([200, 'public, max-age=31536000, immutable']);
            // A file, such as PDF.js's worker, is served under the pages' policy, which allows no inline script.
            expect(script.headers['content-security-policy']).toBe(pagePolicy());
            expect(pagePolicy()).not.toMatch(/sha256-/);
            // The API is not.
            expect((await request(app).get('/api/v1/ready')).headers['content-security-policy']).toBeUndefined();
        }
        finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});

describe('what one user can make the service do', () => {
    it('reads a user\'s grants from the node once in GRANTS_KEPT, whatever the requests in between', async () => {
        app = createMemepoolApp({
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY],
            sessionLifetime: 60 * 60_000, challengeLifetime: 60_000, now: () => clock, content,
        });
        const agent = await signIn(alice);
        const reads = jest.spyOn(client, 'grantsFrom');

        try {
            const { link } = (await agent.get('/api/v1/me')).body;

            await Promise.all([agent.get('/api/v1/me'), agent.post('/api/v1/objects').send({ kind: 'post', text: 'Not yet.' })]);
            expect(reads).toHaveBeenCalledTimes(1);

            await grant(alice, link);
            await anchor();
            // What was read stands until GRANTS_KEPT has passed.
            expect((await agent.get('/api/v1/me')).body.grant).toBeUndefined();
            expect(reads).toHaveBeenCalledTimes(1);

            clock += GRANTS_KEPT;
            const [me, published] = await Promise.all([
                agent.get('/api/v1/me'),
                agent.post('/api/v1/objects').send({ kind: 'post', text: 'Now.' }),
            ]);

            expect(me.body.grant).toStrictEqual(expect.any(String));
            expect(published.status).toBe(200);
            expect(reads).toHaveBeenCalledTimes(2);
        }
        finally {
            reads.mockRestore();
        }
    }, 120_000);

    it('reads a user\'s grants again after a read that failed', async () => {
        app = createMemepoolApp({
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY],
            sessionLifetime: 60 * 60_000, challengeLifetime: 60_000, now: () => clock,
        });
        const agent = await signIn(alice);
        const reads = jest.spyOn(client, 'grantsFrom').mockRejectedValueOnce(new Error('the node did not answer'));

        try {
            expect((await agent.get('/api/v1/me')).status).toBe(500);
            expect((await agent.get('/api/v1/me')).status).toBe(200);
            expect(reads).toHaveBeenCalledTimes(2);
        }
        finally {
            reads.mockRestore();
        }
    }, 120_000);

    it('creates, changes and withdraws only so many objects for one user in an hour', async () => {
        app = createMemepoolApp({
            grantsKept: 0,
            client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: [REGISTRY],
            sessionLifetime: 60 * 60_000 * 3, challengeLifetime: 60_000, now: () => clock, content, objectsPerHour: 3,
            feeds: { keymaster: service, registry: 'hyperswarm' },
        });
        const { agent } = await granted(alice);
        const { did } = (await agent.post('/api/v1/objects').send({ kind: 'post', text: 'One.' })).body;

        expect((await agent.put(`/api/v1/objects/${did}`).send({ kind: 'post', text: 'Two.' })).status).toBe(200);
        expect((await agent.delete(`/api/v1/objects/${did}`)).status).toBe(200);

        const objects = jest.spyOn(client, 'publish');

        for (const refused of [
            agent.post('/api/v1/objects').send({ kind: 'post', text: 'Four.' }),
            agent.put(`/api/v1/objects/${did}`).send({ kind: 'post', text: 'Four.' }),
            agent.delete(`/api/v1/objects/${did}`),
            agent.post('/api/v1/collections').send({ title: 'A book', entries: [] }),
            agent.post('/api/v1/feeds/did:cid:feed/publish').send({ follows: [], hides: [], labellers: [], hideLabels: [] }),
            agent.post('/api/v1/feeds/did:cid:feed/publish/').send({ follows: [], hides: [], labellers: [], hideLabels: [] }),
            agent.post('/api/v1/Objects').send({ kind: 'post', text: 'Four.' }),
        ]) {
            const answer = await refused;

            expect(answer.status).toBe(429);
            expect(answer.body.error).toMatch(/at most 3 times in an hour/);
        }
        expect(objects).not.toHaveBeenCalled();
        objects.mockRestore();

        // Reads, and another user, are not counted.
        expect((await agent.get(`/api/v1/objects/${did}/state`)).status).toBe(200);
        const other = (await granted(bob)).agent;

        expect((await other.post('/api/v1/objects').send({ kind: 'post', text: 'Bob\'s.' })).status).toBe(200);

        // An hour on, there is room again.
        clock += 61 * 60_000;
        expect((await agent.post('/api/v1/objects').send({ kind: 'post', text: 'Later.' })).status).toBe(200);
    }, 120_000);
});
