import { createHash } from 'node:crypto';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import { CID } from 'multiformats/cid';
import { create as digestOf } from 'multiformats/hashes/digest';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import { IndexerError } from '@didcid/memeplex/client';
import { FeedCache, FeedRefusal, FeedStore, feedRoutes } from '../../services/memepool/src/feeds.ts';
import type { FeedContent, FeedIndexer, FeedKeymaster, FeedOptions, FeedPublisher } from '../../services/memepool/src/feeds.ts';

// The feed routes mounted on their own, as `createMemepoolApp` mounts them but
// with the parts a test replaces: no publisher or indexer, a publisher that
// waits or refuses, an indexer that fails, and vaults that cannot be read. The
// Gatekeeper and the service's Keymaster are the real ones. The signed-in user
// is named by a header, which stands in for the session.

// A CIDv1 of the SHA-256 of `text`: `JSON` is the codec of a version ID and
// of a DID's suffix, and `RAW` that of stored content.
const JSON_CODEC = 0x0200;
const RAW = 0x55;
const cidOf = (text: string, codec: number) => CID.create(1, codec, digestOf(0x12, createHash('sha256').update(text).digest())).toString();
const PUBLISHED = `did:cid:${cidOf('a published feed', JSON_CODEC)}`;
const OBJECT = `did:cid:${cidOf('an object', JSON_CODEC)}`;
// The attributed version of the published feed, and its document.
const PUBLISHED_VERSION = cidOf('a version of the published feed', JSON_CODEC);
const DOCUMENT = cidOf('the document of the published feed', RAW);

let gatekeeper: Gatekeeper;
let service: Keymaster;
// The signed-in user, a real identity, since each vault names its user as a member.
let ALICE: string;

const feedOf = (follows: string[], more: Record<string, unknown> = {}) => ({
    feed: 1, title: 'Home', follows, hides: [], labellers: [], hideLabels: [], ...more,
});
const NO_LISTS = { follows: [], hides: [], labellers: [], hideLabels: [] };

// The service's Keymaster for vaults, with some of its methods replaced.
function vaultsWith(changed: Partial<FeedKeymaster> = {}): FeedKeymaster {
    return {
        createVault: options => service.createVault(options),
        addVaultMember: (vault, member) => service.addVaultMember(vault, member),
        addVaultItem: (vault, name, buffer) => service.addVaultItem(vault, name, buffer),
        getVaultItem: (vault, name) => service.getVaultItem(vault, name),
        revokeDID: did => service.revokeDID(did),
        getAlias: alias => service.getAlias(alias),
        addAlias: (alias, did) => service.addAlias(alias, did),
        removeAlias: alias => service.removeAlias(alias),
        resolveDID: did => service.resolveDID(did),
        ...changed,
    };
}

// An app with only the feed routes, and the user the `user` header names signed in.
function routesWith(options: Partial<FeedOptions> = {}) {
    const app = express();
    const router = express.Router();

    app.use((req: Request, _res: Response, next: NextFunction) => {
        const user = req.header('user');

        if (user) {
            (req as Request & { user: string }).user = user;
        }
        next();
    });
    // The service's router reads JSON bodies before the feed routes.
    router.use(express.json());
    feedRoutes(router, { keymaster: vaultsWith(), ...options });
    app.use(router);

    return app;
}

const as = (app: express.Express) => ({
    get: (path: string) => request(app).get(path).set('user', ALICE),
    post: (path: string) => request(app).post(path).set('user', ALICE),
    put: (path: string) => request(app).put(path).set('user', ALICE),
    delete: (path: string) => request(app).delete(path).set('user', ALICE),
});

// An indexer that answers nothing, with the reads a test gives it.
function indexerWith(reads: Partial<FeedIndexer>): FeedIndexer {
    const none = async () => { throw new Error('not asked of this indexer'); };

    return {
        publication: none, timeline: none, activity: none, pinned: none, thread: none, boosts: none, tags: none, responses: none, revisions: none, relations: none,
        search: none, tagged: none, recent: none, authors: none,
        ...reads,
    } as FeedIndexer;
}

// A published feed as the indexer reports it: attributed at `version`, with
// its document at `cid`.
const publishedFeed = (more: { version?: string; cid?: string } = {}) => ({
    did: PUBLISHED,
    state: 'published',
    current: 0,
    versions: [{ type: 'create', ...('version' in more ? (more.version === undefined ? {} : { opid: more.version }) : { opid: PUBLISHED_VERSION }) }],
    memeplex: { v: 1, kind: 'feed', author: ALICE, title: 'Published', content: { ...('cid' in more ? (more.cid === undefined ? {} : { cid: more.cid }) : { cid: DOCUMENT }), type: 'application/json', bytes: 1 } },
});

beforeEach(async () => {
    gatekeeper = new Gatekeeper({
        db: new DbJsonMemory('memepool-feed-routes'), ipfs: new MemoryClient(), registries: ['hyperswarm'],
        console: { log: () => undefined, error: () => undefined, time: () => undefined, timeEnd: () => undefined } as never,
    });
    service = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: 'memepool' });
    await service.loadOrCreateWallet();
    await service.createId('memepool', { registry: 'hyperswarm' });

    const alice = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: 'alice' });

    await alice.loadOrCreateWallet();
    ALICE = await alice.createId('alice', { registry: 'hyperswarm' });
});

describe('a service that publishes no feeds and reads through no indexer', () => {
    it('answers 501 to publishing or withdrawing a feed, and to a read through one', async () => {
        const app = as(routesWith());
        const home = (await app.post('/feeds').send(feedOf([]))).body.did;

        expect(home).toMatch(/^did:cid:/);
        expect([(await app.post(`/feeds/${home}/publish`).send(NO_LISTS)).status, (await app.delete(`/feeds/${home}/publish`)).status]).toStrictEqual([501, 501]);
        expect((await app.get(`/timeline?feed=${home}`)).body).toStrictEqual({ error: 'this service reads through no indexer' });
    }, 60_000);
});

describe('publishing a feed', () => {
    it('refuses to publish or withdraw a feed while it is being published, and publishes it once', async () => {
        let release = () => undefined as void;
        const waiting = new Promise<void>(resolve => { release = resolve; });
        let reached = () => undefined as void;
        const entered = new Promise<void>(resolve => { reached = resolve; });
        const published: string[] = [];
        const publisher: FeedPublisher = {
            publish: async () => { reached(); await waiting; published.push(OBJECT); return OBJECT; },
            withdraw: async () => undefined,
        };
        const app = as(routesWith({ publisher }));
        const home = (await app.post('/feeds').send(feedOf([]))).body.did;
        const first = app.post(`/feeds/${home}/publish`).send(NO_LISTS).then(answer => answer);

        // The first request holds the feed from before it asks the publisher until the object is made.
        await entered;

        const second = await app.post(`/feeds/${home}/publish`).send(NO_LISTS);
        const withdrawing = await app.delete(`/feeds/${home}/publish`);

        release();
        expect([second.status, second.body]).toStrictEqual([409, { error: 'this feed is already being published or withdrawn' }]);
        expect(withdrawing.status).toBe(409);
        expect((await first).body).toMatchObject({ did: OBJECT, feed: { published: OBJECT } });
        expect(published).toStrictEqual([OBJECT]);
    }, 60_000);

    it('withdraws a new object when the feed is deleted while it is published, and answers 404', async () => {
        const withdrawn: string[] = [];
        let app: ReturnType<typeof as>;
        let home = '';
        const publisher: FeedPublisher = {
            publish: async () => {
                expect((await app.delete(`/feeds/${home}`)).body).toBe(true);
                return OBJECT;
            },
            withdraw: async (_user, did) => { withdrawn.push(did); },
        };

        app = as(routesWith({ publisher }));
        await app.post('/feeds').send(feedOf([], { title: 'Kept' }));
        home = (await app.post('/feeds').send(feedOf([]))).body.did;

        const answer = await app.post(`/feeds/${home}/publish`).send(NO_LISTS);

        expect([answer.status, answer.body]).toStrictEqual([404, { error: 'no feed of yours with that DID' }]);
        expect(withdrawn).toStrictEqual([OBJECT]);
    }, 60_000);

    it('answers a withdrawal the publisher refuses with the publisher\'s status, and keeps the feed naming its object', async () => {
        const publisher: FeedPublisher = {
            publish: async () => OBJECT,
            withdraw: async () => { throw new FeedRefusal(403, 'your grant does not allow it'); },
        };
        const app = as(routesWith({ publisher }));
        const home = (await app.post('/feeds').send(feedOf([]))).body.did;

        expect((await app.post(`/feeds/${home}/publish`).send(NO_LISTS)).status).toBe(200);

        const answer = await app.delete(`/feeds/${home}/publish`);

        expect([answer.status, answer.body]).toStrictEqual([403, { error: 'your grant does not allow it' }]);
        expect((await app.get(`/feeds/${home}`)).body.feed.published).toBe(OBJECT);
    }, 60_000);
});

describe('a published feed', () => {
    const content = (text: string | null): FeedContent => ({ text: async () => text });

    it('answers 502 when the indexer does not answer', async () => {
        const app = as(routesWith({ indexer: indexerWith({ publication: async () => { throw new Error('the indexer did not answer'); } }), content: content('{}') }));
        const answer = await app.get(`/published/${PUBLISHED}`);

        expect([answer.status, answer.body]).toStrictEqual([502, { error: 'the indexer did not answer' }]);
    });

    it('is not found when its attributed version or document cannot be named, or its document is not a JSON object or cannot be read', async () => {
        const cases: [ReturnType<typeof publishedFeed>, string | null][] = [
            [publishedFeed({ version: undefined }), JSON.stringify(feedOf([]))],
            [publishedFeed({ cid: undefined }), JSON.stringify(feedOf([]))],
            [publishedFeed(), null],
            [publishedFeed(), '[]'],
            [publishedFeed(), 'not JSON'],
        ];

        for (const [found, text] of cases) {
            const app = as(routesWith({ indexer: indexerWith({ publication: async () => found as never }), content: content(text) }));

            expect((await app.get(`/published/${PUBLISHED}`)).status).toBe(404);
        }
    });

    it('is read as following nobody, so a visitor reading its timeline gets an empty page without asking the indexer', async () => {
        const app = routesWith({
            indexer: indexerWith({ publication: async () => publishedFeed() as never }),
            content: content(JSON.stringify(feedOf([]))),
        });
        const answer = await request(app).get(`/timeline?feed=${PUBLISHED}`);

        expect([answer.status, answer.body]).toStrictEqual([200, { total: 0, publications: [] }]);
    });
});

describe('a read through a feed', () => {
    const reading = (reads: Partial<FeedIndexer>, keymaster?: FeedKeymaster) => as(routesWith({ indexer: indexerWith(reads), ...(keymaster ? { keymaster } : {}) }));

    it('passes on the indexer\'s refusal, and answers 502 for any other failure of the indexer', async () => {
        const refusing = reading({ timeline: async () => { throw new IndexerError(400, { error: 'too many authors' }, '/timeline'); } });
        const home = (await refusing.post('/feeds').send(feedOf([]))).body.did;

        expect([(await refusing.get(`/timeline?feed=${home}`)).status, (await refusing.get(`/timeline?feed=${home}`)).body]).toStrictEqual([400, { error: 'too many authors' }]);

        const failing = reading({ timeline: async () => { throw new Error('the connection was reset'); } });
        const answer = await failing.get(`/timeline?feed=${home}`);

        expect([answer.status, answer.body]).toStrictEqual([502, { error: 'the indexer did not answer' }]);
    }, 60_000);

    it('refuses a page or a parameter it cannot read before asking the indexer', async () => {
        const app = reading({});
        const home = (await app.post('/feeds').send(feedOf([]))).body.did;
        const refused = [
            `/activity?feed=${home}&limit=many`,
            `/publications/${OBJECT}?feed=${home}&versionId=a&versionId=b`,
            `/relations/${OBJECT}?feed=${home}&offset=-1`,
            `/pinned?feed=${home}&author=${OBJECT}&limit=many`,
            `/pinned?feed=${home}`,
        ];

        for (const path of refused) {
            expect((await app.get(path)).status).toBe(400);
        }
    }, 60_000);

    it('answers 502 when the node cannot read the feed, and 404 for a feed whose document is not a feed document', async () => {
        let failing = false;
        let broken = false;
        const keymaster = vaultsWith({
            getVaultItem: async (vault, name) => {
                if (name === 'feed' && failing) {
                    throw new Error('the node did not answer');
                }
                if (name === 'feed' && broken) {
                    return Buffer.from('not JSON');
                }
                return service.getVaultItem(vault, name);
            },
        });
        // A new cache for each case, so that the document is read from its vault.
        const app = () => as(routesWith({ indexer: indexerWith({}), keymaster, cache: new FeedCache() }));
        const home = (await app().post('/feeds').send(feedOf([]))).body.did;

        failing = true;
        expect([(await app().get(`/timeline?feed=${home}`)).status, (await app().get(`/timeline?feed=${home}`)).body]).toStrictEqual([502, { error: 'the node did not answer' }]);
        failing = false;
        broken = true;
        expect((await app().get(`/timeline?feed=${home}`)).status).toBe(404);
    }, 60_000);
});

describe('a feed whose document cannot be read', () => {
    // The feed `home` of a user who has another feed, whose vault holds `stored`
    // in place of a feed document.
    async function unreadable(stored: Buffer | null) {
        let readable = true;
        const keymaster = vaultsWith({
            getVaultItem: async (vault, name) => (name === 'feed' && !readable ? stored : service.getVaultItem(vault, name)),
        });
        const app = () => as(routesWith({ keymaster, cache: new FeedCache() }));
        const other = (await app().post('/feeds').send(feedOf([], { title: 'Other' }))).body.did;
        const home = (await app().post('/feeds').send(feedOf([]))).body.did;

        readable = false;

        return { app, home, other };
    }

    it('is listed without a title, answers 502 when it is read, and is not deleted', async () => {
        for (const stored of [Buffer.from('not JSON'), Buffer.from(JSON.stringify({ feed: 2 })), null]) {
            const { app, home, other } = await unreadable(stored);

            const { feeds } = (await app().get('/feeds')).body;

            expect(feeds).toContainEqual({ did: other, title: null, version: null });
            expect(feeds).toContainEqual({ did: home, title: null, version: null });
            expect((await app().get(`/feeds/${home}`)).status).toBe(502);
            expect((await app().delete(`/feeds/${home}`)).status).toBe(502);
        }
    }, 120_000);
});

describe('a user\'s settings vault that cannot be read', () => {
    it('answers 502 when the vault is live, without taking it for no settings', async () => {
        let failing = false;
        const keymaster = vaultsWith({
            getVaultItem: async (vault, name) => {
                if (name === 'settings' && failing) {
                    throw new Error('the node did not answer');
                }
                return service.getVaultItem(vault, name);
            },
        });
        const app = () => as(routesWith({ keymaster, cache: new FeedCache() }));
        const home = (await app().post('/feeds').send(feedOf([]))).body.did;

        failing = true;
        expect((await app().get('/feeds')).status).toBe(502);
        failing = false;
        expect((await app().get('/feeds')).body).toStrictEqual({ feeds: [{ did: home, title: 'Home', version: expect.any(String) }], current: home });
    }, 60_000);
});

describe('settings read back from the vault', () => {
    it('gives the seen state and saved publications another instance of the service stored', async () => {
        const first = as(routesWith({ cache: new FeedCache() }));

        await first.get('/feeds');
        expect((await first.post('/settings/seen').send({ notifications: { seen: [[OBJECT, '2026-11-02T00:00:00.000Z']] } })).status).toBe(200);
        expect((await first.put(`/settings/saved/${OBJECT}`)).status).toBe(200);

        const second = as(routesWith({ cache: new FeedCache() }));

        expect((await second.get('/settings/seen')).body).toMatchObject({ notifications: { seen: [[OBJECT, '2026-11-02T00:00:00.000Z']] }, timeline: { seen: [] } });
        expect((await second.get('/settings/saved')).body).toStrictEqual({ saved: [{ did: OBJECT, at: expect.any(String) }] });
    }, 60_000);
});

describe('removing a user\'s data when the first revocation fails', () => {
    it('fails, and leaves the stored settings as they were', async () => {
        let refusing = true;
        const keymaster = vaultsWith({ revokeDID: async did => (refusing ? false : service.revokeDID(did)) });
        const app = () => as(routesWith({ keymaster, cache: new FeedCache() }));
        const home = (await app().post('/feeds').send(feedOf([]))).body.did;

        expect((await app().delete('/settings')).status).toBe(502);
        expect((await app().get('/feeds')).body.feeds.map((each: { did: string }) => each.did)).toStrictEqual([home]);

        refusing = false;
        expect((await app().delete('/settings')).body).toBe(true);
    }, 60_000);

    it('fails when a later revocation fails and the settings cannot be stored either, and a retry removes the rest', async () => {
        let refused = '';
        let failing = true;
        const keymaster = vaultsWith({
            revokeDID: async did => (failing && did === refused ? false : service.revokeDID(did)),
            addVaultItem: async (vault, name, buffer) => (failing && refused && name === 'settings' ? false : service.addVaultItem(vault, name, buffer)),
        });
        const app = () => as(routesWith({ keymaster, cache: new FeedCache() }));

        await app().post('/feeds').send(feedOf([]));
        refused = (await app().post('/feeds').send(feedOf([], { title: 'Second' }))).body.did;

        expect((await app().delete('/settings')).status).toBe(502);

        failing = false;
        expect((await app().delete('/settings')).body).toBe(true);
        expect((await app().get('/feeds')).body).toStrictEqual({ feeds: [], current: null });
    }, 60_000);
});

describe('a read through a feed queued behind a removal', () => {
    it('answers 401 once the removal is done', async () => {
        let release = () => undefined as void;
        const revoking = new Promise<void>(resolve => { release = resolve; });
        let started = () => undefined as void;
        const waiting = new Promise<void>(resolve => { started = resolve; });
        const keymaster = vaultsWith({
            revokeDID: async did => { started(); await revoking; return service.revokeDID(did); },
        });
        // The read looks for the feed's document in the cache once the removal
        // has dropped it, and in the same turn queues the read of its vault.
        let home = '';
        let queued = () => undefined as void;
        const reading = new Promise<void>(resolve => { queued = resolve; });
        let removing = false;
        const cache = new class extends FeedCache {
            get<V>(key: string): V | undefined {
                const held = super.get<V>(key);

                if (removing && key === `feed ${home}` && held === undefined) {
                    queued();
                }
                return held;
            }
        }();
        const app = as(routesWith({ keymaster, cache, indexer: indexerWith({ timeline: async () => ({ total: 0, publications: [] }) as never }) }));

        home = (await app.post('/feeds').send(feedOf([OBJECT]))).body.did;

        const removal = app.delete('/settings').then(answer => answer);

        await waiting;
        removing = true;

        const read = app.get(`/timeline?feed=${home}`).then(answer => answer);

        await reading;
        release();
        expect((await removal).body).toBe(true);
        expect([(await read).status, (await read).body]).toStrictEqual([401, { error: 'not signed in' }]);
    }, 60_000);
});

describe('the effective lists of a feed asked for directly', () => {
    it('takes every included DID that is not one of the user\'s feeds as unavailable when no published feed is read', async () => {
        const store = new FeedStore(vaultsWith(), 'hyperswarm', new FeedCache());
        const { did } = await store.create(ALICE, { ...feedOf([OBJECT]), includes: [PUBLISHED] } as never);

        expect(await store.listsOf(ALICE, did)).toStrictEqual({ lists: { ...NO_LISTS, follows: [OBJECT] }, unavailable: [PUBLISHED] });
    }, 60_000);
});
