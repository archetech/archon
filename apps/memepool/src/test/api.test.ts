import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createApi, FeedChanged, FeedConflict, RESPONSES_LIMIT, StillPublished } from '../api';
import type { Api, FeedDocument, SeenState } from '../api';

// The API client against a fake fetch: each test gives the answers in order
// and checks what was asked and how each answer is read.

const BASES = { memepool: '/memepool', memeplex: '/memeplex' };
const NODE = { ...BASES, node: 'https://node.example' };
const DID = 'did:cid:bagaaieraone';
const OTHER = 'did:cid:bagaaieratwo';

// An answer whose body is this text as it is, not JSON.
class Raw {
    constructor(readonly text: string) {}
}

type Answer = [number, unknown] | Error;

interface Asked {
    url: string;
    method: string;
    headers?: HeadersInit;
    body?: unknown;
    init?: RequestInit;
}

function faked(answers: Answer[], bases: { memepool: string; memeplex: string; node?: string } = BASES) {
    const asked: Asked[] = [];
    const fetcher = (async (url: string, init?: RequestInit) => {
        asked.push({
            url,
            method: init?.method ?? 'GET',
            headers: init?.headers,
            body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
            init,
        });

        const answer = answers.shift();

        if (answer === undefined) {
            throw new Error(`nothing to answer ${url}`);
        }
        if (answer instanceof Error) {
            throw answer;
        }

        const [status, body] = answer;

        return new Response(body instanceof Raw ? body.text : JSON.stringify(body), { status });
    }) as unknown as typeof fetch;

    return { api: createApi(bases, fetcher), asked, fetcher };
}

// What a promise refused with.
const refusal = async (promise: Promise<unknown>) => promise.then(
    () => { throw new Error('it did not refuse'); },
    (error: unknown) => error,
);

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('requests to the Memepool service', () => {
    it('sends the session cookie, and states JSON only for a body', async () => {
        const { api, asked } = faked([[200, { ok: true }], [200, { did: DID }]]);

        await api.preferences();
        await api.publish({ kind: 'tag', tag: 'word', target: OTHER });

        expect(asked[0]).toMatchObject({ url: '/memepool/api/v1/settings/preferences', method: 'GET', headers: undefined });
        expect(asked[0].init?.credentials).toBe('same-origin');
        expect(asked[1]).toMatchObject({
            url: '/memepool/api/v1/objects',
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: { kind: 'tag', tag: 'word', target: OTHER },
        });
        expect(asked[1].init?.credentials).toBe('same-origin');
    });

    it('turns a failure into an ApiError with the service\'s message, or its status where it gives none', async () => {
        const { api } = faked([
            [403, { error: 'Not allowed' }],
            [500, new Raw('<html>Server error</html>')],
            [502, {}],
        ]);
        const said = await refusal(api.feeds()) as ApiError;
        const raw = await refusal(api.feeds()) as ApiError;
        const empty = await refusal(api.feeds()) as ApiError;

        expect(said).toBeInstanceOf(ApiError);
        expect([said.status, said.message]).toEqual([403, 'Not allowed']);
        expect([raw.status, raw.message]).toEqual([500, 'the service answered 500']);
        expect([empty.status, empty.message]).toEqual([502, 'the service answered 502']);
    });

    it('uses the browser\'s fetch where it is given none', async () => {
        const fetched = vi.fn(async () => new Response(JSON.stringify({ did: DID }), { status: 200 }));

        vi.stubGlobal('fetch', fetched);
        expect(await createApi(BASES).me()).toEqual({ did: DID });
        expect(fetched).toHaveBeenCalledWith('/memepool/api/v1/me', expect.objectContaining({ credentials: 'same-origin' }));
    });
});

describe('the admin routes', () => {
    const cases: [string, (api: Api) => Promise<unknown>, string, string, unknown][] = [
        ['status', api => api.admin.status(), 'GET', '/admin/status', undefined],
        ['settings', api => api.admin.settings(), 'GET', '/admin/settings', undefined],
        ['use', api => api.admin.use(), 'GET', '/admin/use', undefined],
        ['sessions', api => api.admin.sessions(), 'GET', '/admin/sessions', undefined],
        ['endSession', api => api.admin.endSession('a/b c'), 'DELETE', '/admin/sessions/a%2Fb%20c', undefined],
        ['blocklists', api => api.admin.blocklists(), 'GET', '/admin/blocklists', undefined],
        ['registries', api => api.admin.registries(), 'GET', '/admin/registries', undefined],
        ['setRegistries', api => api.admin.setRegistries({ post: 'BTC:mainnet' }), 'PUT', '/admin/registries', { chosen: { post: 'BTC:mainnet' } }],
        ['createBlocklist', api => api.admin.createBlocklist(), 'POST', '/admin/blocklist', undefined],
    ];

    it.each(cases)('%s asks the service and gives its answer', async (_, invoke, method, path, body) => {
        const { api, asked } = faked([[200, { answer: path }]]);

        expect(await invoke(api)).toEqual({ answer: path });
        expect(asked).toHaveLength(1);
        expect(asked[0]).toMatchObject({ url: `/memepool/api/v1${path}`, method, body });
    });

    it('blocks and unblocks a DID, and gives nothing back', async () => {
        const { api, asked } = faked([[200, { members: [DID] }], [200, { members: [] }]]);

        expect(await api.admin.block(DID)).toBeUndefined();
        expect(await api.admin.unblock(DID)).toBeUndefined();
        expect(asked.map(({ url, method, body }) => [url, method, body])).toEqual([
            ['/memepool/api/v1/admin/blocklist/members', 'POST', { did: DID }],
            [`/memepool/api/v1/admin/blocklist/members/${encodeURIComponent(DID)}`, 'DELETE', undefined],
        ]);
    });

    it('passes a refusal on', async () => {
        const { api } = faked([[403, { error: 'Not an admin' }]]);
        const error = await refusal(api.admin.block(DID)) as ApiError;

        expect([error.status, error.message]).toEqual([403, 'Not an admin']);
    });
});

describe('signing in', () => {
    it('reads the signed-in user, and nobody on a 401', async () => {
        const { api, asked } = faked([[200, { did: DID }], [401, { error: 'Not signed in' }], [500, {}]]);

        expect(await api.me()).toEqual({ did: DID });
        expect(await api.me()).toBeUndefined();
        expect(await refusal(api.me())).toBeInstanceOf(ApiError);
        expect(asked.map(each => each.url)).toEqual(Array(3).fill('/memepool/api/v1/me'));
    });

    it('asks for a challenge, signs in with a response and signs out', async () => {
        const { api, asked } = faked([
            [200, { challenge: DID, link: 'archon://auth?challenge=x' }],
            [200, { waiting: true }],
            [200, {}],
        ]);

        expect(await api.challenge()).toEqual({ challenge: DID, link: 'archon://auth?challenge=x' });
        expect(await api.login({ confirm: OTHER })).toEqual({ waiting: true });
        expect(await api.logout()).toBeUndefined();
        expect(asked.map(({ url, method, body }) => [url, method, body])).toEqual([
            ['/memepool/api/v1/challenge', 'GET', undefined],
            ['/memepool/api/v1/login', 'POST', { confirm: OTHER }],
            ['/memepool/api/v1/logout', 'POST', undefined],
        ]);
    });
});

describe('publishing and changing objects', () => {
    it('withdraws through any DID and gives the object changed, or nothing where the answer names none', async () => {
        const { api, asked } = faked([[200, { did: OTHER, continued: true }], [200, null], [200, { did: 7 }]]);

        expect(await api.withdraw(DID)).toBe(OTHER);
        expect(await api.withdraw(DID)).toBeUndefined();
        expect(await api.withdraw(DID)).toBeUndefined();
        expect(asked[0]).toMatchObject({ url: `/memepool/api/v1/objects/${encodeURIComponent(DID)}`, method: 'DELETE', body: undefined, headers: undefined });
    });

    it('lists moves with or without a DID, and moves objects', async () => {
        const results = [{ did: DID, moved: true }];
        const { api, asked } = faked([[200, { destinations: [] }], [200, { destinations: [1] }], [200, { results }]]);

        expect(await api.moves()).toEqual({ destinations: [] });
        expect(await api.moves(DID)).toEqual({ destinations: [1] });
        expect(await api.move('own', [DID])).toEqual(results);
        expect(asked.map(({ url, method, body }) => [url, method, body])).toEqual([
            ['/memepool/api/v1/moves', 'GET', undefined],
            [`/memepool/api/v1/moves?did=${encodeURIComponent(DID)}`, 'GET', undefined],
            ['/memepool/api/v1/moves', 'POST', { to: 'own', dids: [DID] }],
        ]);
    });

    it('reads where an object stands, and nothing where the service does not answer or cannot say', async () => {
        const { api, asked } = faked([[200, { state: 'pending', registry: 'BTC:mainnet' }], [404, {}], new TypeError('offline')]);

        expect(await api.state(DID)).toEqual({ state: 'pending', registry: 'BTC:mainnet' });
        expect(await api.state(DID)).toBeUndefined();
        expect(await api.state(DID)).toBeUndefined();
        expect(asked[0].url).toBe(`/memepool/api/v1/objects/${encodeURIComponent(DID)}/state`);
    });

    it('reads what a change would be made to, and nothing on a failure, a refusal or an answer that is not JSON', async () => {
        const { api, asked } = faked([
            [200, { did: OTHER, continued: true }],
            [200, new Raw('not json')],
            [403, {}],
            new TypeError('offline'),
        ]);

        expect(await api.target(DID)).toBe(OTHER);
        expect(await api.target(DID)).toBeUndefined();
        expect(await api.target(DID)).toBeUndefined();
        expect(await api.target(DID)).toBeUndefined();
        expect(asked[0].url).toBe(`/memepool/api/v1/objects/${encodeURIComponent(DID)}/target`);
    });

    it('sends a zap with the publication only where there is one', async () => {
        const invoice = { bolt11: 'lnbc1', amount: 21, memo: 'Thanks', expires: '2026-12-15T00:00:00Z' };
        const { api, asked } = faked([[200, invoice], [200, invoice]]);

        expect(await api.zap(DID, 21, 'Thanks', OTHER)).toEqual(invoice);
        await api.zap(DID, 21, 'Thanks');
        expect(asked.map(({ url, method, body }) => [url, method, body])).toEqual([
            ['/memepool/api/v1/zaps', 'POST', { did: DID, amount: 21, memo: 'Thanks', publication: OTHER }],
            ['/memepool/api/v1/zaps', 'POST', { did: DID, amount: 21, memo: 'Thanks' }],
        ]);
    });
});

describe('sending files', () => {
    const bytes = new Blob([new Uint8Array([1, 2, 3])]);

    it.each([
        ['upload', (api: Api) => api.upload(bytes), '/memepool/api/v1/images'],
        ['attach', (api: Api) => api.attach(bytes, 'data set.csv', 'text/csv'), '/memepool/api/v1/file-assets?filename=data+set.csv&type=text%2Fcsv'],
        ['file', (api: Api) => api.file('pdf', bytes), '/memepool/api/v1/files?kind=pdf'],
    ])('%s sends the bytes as bytes of no stated kind', async (_, invoke, url) => {
        const { api, asked } = faked([[200, { did: DID, versionId: 'v1' }]]);

        expect(await invoke(api)).toEqual({ did: DID, versionId: 'v1' });
        expect(asked[0]).toMatchObject({ url, method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes });
        expect(asked[0].init?.credentials).toBe('same-origin');
    });

    it('passes on a refusal to store a file', async () => {
        const { api } = faked([[413, { error: 'Too large' }]]);
        const error = await refusal(api.upload(bytes)) as ApiError;

        expect([error.status, error.message]).toEqual([413, 'Too large']);
    });
});

describe('file assets', () => {
    const file = { filename: 'data.csv', type: 'text/csv', bytes: 12, cid: 'bafkreiabc' };

    it('reads a file asset at a version, keeping only the fields it shows', async () => {
        const { api, asked } = faked([[200, { ...file, extra: 'dropped' }]]);

        expect(await api.fileAsset(DID, 'v 1')).toEqual(file);
        expect(asked[0].url).toBe(`/memepool/api/v1/file-assets/${encodeURIComponent(DID)}?versionId=v+1`);
    });

    it.each([
        ['a name that is not a string', { ...file, filename: 3 }],
        ['a type that is not a string', { ...file, type: null }],
        ['a size that is not a number', { ...file, bytes: '12' }],
        ['no CID', { ...file, cid: undefined }],
        ['a CID with other characters', { ...file, cid: '../ipfs' }],
        ['a CID that is too long', { ...file, cid: 'a'.repeat(129) }],
    ])('reads nothing from an answer with %s', async (_, answer) => {
        const { api } = faked([[200, answer]]);

        expect(await api.fileAsset(DID, 'v1')).toBeUndefined();
    });

    it('reads nothing for a 404, and passes on any other failure', async () => {
        const { api } = faked([[404, {}], [500, {}]]);

        expect(await api.fileAsset(DID, 'v1')).toBeUndefined();
        expect(await refusal(api.fileAsset(DID, 'v1'))).toBeInstanceOf(ApiError);
    });

    it('gives the node\'s stream addresses, on the node where there is one and on this origin otherwise', () => {
        const here = createApi(BASES);
        const node = createApi(NODE);
        const recording = { ...file, type: ' Audio/MPEG ', cid: 'bafy/1' };
        const pdf = { ...file, type: 'application/pdf' };

        expect(here.download(file, 'my data.csv')).toBe('/api/v1/ipfs/stream/bafkreiabc?filename=my%20data.csv&type=application%2Foctet-stream');
        expect(node.download(file, 'a.csv')).toBe('https://node.example/api/v1/ipfs/stream/bafkreiabc?filename=a.csv&type=application%2Foctet-stream');
        expect(here.play(recording)).toBe('/api/v1/ipfs/stream/bafy%2F1?type=audio%2Fmpeg');
        expect(node.play(recording)).toBe('https://node.example/api/v1/ipfs/stream/bafy%2F1?type=audio%2Fmpeg');
        expect(here.play(file)).toBeUndefined();
        expect(here.view(pdf)).toBe('/api/v1/ipfs/stream/bafkreiabc?type=application%2Foctet-stream');
        expect(node.view(pdf)).toBe('https://node.example/api/v1/ipfs/stream/bafkreiabc?type=application%2Foctet-stream');
        expect(here.view(file)).toBeUndefined();
    });

    it('gives the addresses of avatars and images', () => {
        const api = createApi(BASES);

        expect(api.avatar(DID)).toBe(`/memepool/api/v1/avatars/${encodeURIComponent(DID)}`);
        expect(api.image(DID, 'v/1')).toBe(`/memepool/api/v1/images/${encodeURIComponent(DID)}?versionId=v%2F1`);
    });
});

describe('listed responses', () => {
    const responses = { boosts: [], tags: [{ tag: 'x' }], replies: 2 };
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));

    it('reads the DIDs asked for in one turn together, and gives none for a DID the answer leaves out', async () => {
        const { api, asked } = faked([[200, { [DID]: responses }]]);
        const [one, other] = await Promise.all([api.listedResponses(DID), api.listedResponses(OTHER), api.listedResponses(DID)]);

        expect(one).toEqual(responses);
        expect(other).toEqual({ boosts: [], tags: [], replies: 0 });
        expect(asked.map(each => each.url)).toEqual([`/memeplex/api/v1/responses?did=${encodeURIComponent(DID)}&did=${encodeURIComponent(OTHER)}`]);
    });

    it('reads at most RESPONSES_LIMIT DIDs a request', async () => {
        const dids = Array.from({ length: RESPONSES_LIMIT + 1 }, (_, at) => `did:cid:b${at}`);
        const { api, asked } = faked([[200, {}], [200, {}]]);

        await Promise.all(dids.map(did => api.listedResponses(did)));
        expect(asked).toHaveLength(2);
        expect(new URL(asked[0].url, 'https://x').searchParams.getAll('did')).toHaveLength(RESPONSES_LIMIT);
        expect(new URL(asked[1].url, 'https://x').searchParams.getAll('did')).toEqual([dids[RESPONSES_LIMIT]]);
    });

    it('refuses every DID of a request that failed', async () => {
        const { api } = faked([[503, { error: 'Unavailable' }]]);
        const errors = await Promise.all([refusal(api.listedResponses(DID)), refusal(api.listedResponses(OTHER))]);

        expect(errors.map(each => (each as ApiError).message)).toEqual(['Unavailable', 'Unavailable']);
    });

    it('reads through a feed at the service', async () => {
        const { api, asked } = faked([[200, { [DID]: responses }]]);

        expect(await api.through(OTHER).listedResponses(DID)).toEqual(responses);
        expect(asked[0].url).toBe(`/memepool/api/v1/responses?feed=${encodeURIComponent(OTHER)}&did=${encodeURIComponent(DID)}`);
    });

    it('keeps a read made ahead for as many rows as read ahead, and reads again once each has taken it', async () => {
        const { api, asked } = faked([[200, { [DID]: responses }], [200, { [DID]: responses }]]);
        const ahead = api.listedResponses(DID, true);

        expect(api.listedResponses(DID, true)).toBe(ahead);
        await ahead;
        // One row that read ahead is not shown after all; the other takes the read.
        api.unlisted(DID);
        expect(api.listedResponses(DID)).toBe(ahead);
        // Nothing is kept now, so this is a new read, and a DID never read ahead is passed over.
        api.unlisted(OTHER);
        expect(await api.listedResponses(DID)).toEqual(responses);
        expect(asked).toHaveLength(2);
    });

    it('drops a read made ahead once nothing waits for it', async () => {
        const { api, asked } = faked([[200, {}], [200, {}]]);

        await api.listedResponses(DID, true);
        api.unlisted(DID);
        await api.listedResponses(DID);
        expect(asked).toHaveLength(2);
    });

    it('reads again a read made ahead that failed', async () => {
        const { api, asked } = faked([[500, {}], [200, { [DID]: responses }]]);

        expect(await refusal(api.listedResponses(DID, true))).toBeInstanceOf(ApiError);
        await settle();
        expect(await api.listedResponses(DID)).toEqual(responses);
        expect(asked).toHaveLength(2);
    });
});

describe('reads of publications', () => {
    it('reads relations from the indexer, past an offset, and through a feed', async () => {
        const { api, asked } = faked([[200, { total: 0 }], [200, { total: 1 }], [200, { total: 2 }]]);

        await api.relations(DID);
        await api.relations(DID, 20);
        await api.through(OTHER).relations(DID, 20);
        expect(asked.map(each => each.url)).toEqual([
            `/memeplex/api/v1/relations/${encodeURIComponent(DID)}`,
            `/memeplex/api/v1/relations/${encodeURIComponent(DID)}?offset=20`,
            `/memepool/api/v1/relations/${encodeURIComponent(DID)}?offset=20&feed=${encodeURIComponent(OTHER)}`,
        ]);
    });

    it('reads nothing for a publication the indexer does not have', async () => {
        const { api } = faked([[404, { reason: 'no-publication' }], [500, {}]]);

        expect(await api.publication(DID)).toBeUndefined();
        expect(await refusal(api.publication(DID))).toBeInstanceOf(ApiError);
    });

    it('reads a walk through a collection', async () => {
        const walk = { did: OTHER, title: 'Issue 1', next: 'did:cid:next' };
        const { api, asked } = faked([[200, { state: 'published', walk }], [200, { state: 'published' }], [404, {}]]);

        expect(await api.walk(DID, OTHER)).toEqual(walk);
        expect(await api.walk(DID, OTHER)).toBeUndefined();
        expect(await api.walk(DID, OTHER)).toBeUndefined();
        expect(asked[0].url).toBe(`/memeplex/api/v1/publications/${encodeURIComponent(DID)}?in=${encodeURIComponent(OTHER)}`);
    });

    it('reads a revision only where the answer is that version', async () => {
        const at = (opid: string, current?: number) => ({ state: 'published', versions: [{ opid: 'v0', type: 'create', outcome: 'ok' }, { opid, type: 'update', outcome: 'ok' }], current });
        const { api, asked } = faked([
            [200, at('v1', 1)],
            [200, at('v2', 1)],
            [200, at('v1')],
            [200, { state: 'published' }],
            [404, { reason: 'no-revision' }],
            [404, { reason: 'no-publication' }],
            [404, new Raw('not json')],
            [404, null],
        ]);

        expect(await api.revision(DID, 'v1')).toEqual(at('v1', 1));
        expect(await api.revision(DID, 'v1')).toBeUndefined();
        expect(await api.revision(DID, 'v1')).toBeUndefined();
        expect(await api.revision(DID, 'v1')).toBeUndefined();
        expect(await api.revision(DID, 'v1')).toBe('no-revision');
        expect(await api.revision(DID, 'v1')).toBeUndefined();
        expect(await api.revision(DID, 'v1')).toBeUndefined();
        expect(await api.revision(DID, 'v1')).toBeUndefined();
        expect(asked[0].url).toBe(`/memeplex/api/v1/publications/${encodeURIComponent(DID)}?versionId=v1`);
    });

    it('carries labellers, and hiding labels only with labellers', async () => {
        const { api, asked } = faked([[200, {}], [200, {}], [200, {}]]);

        await api.labelledBy([DID, OTHER], ['spam', 'nsfw']).thread(DID);
        await api.labelledBy([DID]).thread(DID);
        await api.labelledBy([], ['spam']).thread(DID);

        const both = encodeURIComponent(`${DID},${OTHER}`);

        expect(asked.map(each => each.url)).toEqual([
            `/memeplex/api/v1/threads/${encodeURIComponent(DID)}?labellers=${both}&hideLabels=spam%2Cnsfw`,
            `/memeplex/api/v1/threads/${encodeURIComponent(DID)}?labellers=${encodeURIComponent(DID)}`,
            `/memeplex/api/v1/threads/${encodeURIComponent(DID)}`,
        ]);
    });

    it.each([
        ['search', (api: Api) => api.search('anchor chain'), (api: Api) => api.search('anchor chain', 20), '/search?q=anchor+chain', '/search?q=anchor+chain&offset=20'],
        ['tagged', (api: Api) => api.tagged('art'), (api: Api) => api.tagged('art', 20), '/tagged?tag=art', '/tagged?tag=art&offset=20'],
        ['recent', (api: Api) => api.recent(), (api: Api) => api.recent(20), '/recent', '/recent?offset=20'],
        ['authors', (api: Api) => api.authors('ali'), (api: Api) => api.authors('ali', 20), '/authors?q=ali', '/authors?q=ali&offset=20'],
    ])('%s reads the indexer from the start and past an offset', async (_, first, later, path, paged) => {
        const { api, asked } = faked([[200, { total: 0 }], [200, { total: 1 }]]);

        expect(await first(api)).toEqual({ total: 0 });
        expect(await later(api)).toEqual({ total: 1 });
        expect(asked.map(each => each.url)).toEqual([`/memeplex/api/v1${path}`, `/memeplex/api/v1${paged}`]);
    });

    it('reads an author\'s feeds and collections from the indexer', async () => {
        const { api, asked } = faked([[200, { total: 0 }], [200, { total: 0 }], [200, { total: 0 }], [200, { total: 0 }]]);

        await api.feedsBy(DID);
        await api.feedsBy(DID, 10);
        await api.collectionsBy(DID);
        await api.collectionsBy(DID, 10);
        expect(asked.map(each => each.url)).toEqual([
            `/memeplex/api/v1/feeds?author=${encodeURIComponent(DID)}`,
            `/memeplex/api/v1/feeds?author=${encodeURIComponent(DID)}&offset=10`,
            `/memeplex/api/v1/collections?author=${encodeURIComponent(DID)}`,
            `/memeplex/api/v1/collections?author=${encodeURIComponent(DID)}&offset=10`,
        ]);
    });
});

describe('reads from the node', () => {
    const document = (id: unknown, versionId: unknown) => ({ didDocument: { id }, didDocumentMetadata: { versionId } });

    it('finds the DID a version belongs to once, and shares it with the Api instances it makes', async () => {
        const { api, asked } = faked([[200, document(DID, 'v1')]], NODE);

        expect(await api.owner('v1')).toBe(DID);
        expect(await api.owner('v1')).toBe(DID);
        expect(await api.through(OTHER).owner('v1')).toBe(DID);
        expect(await api.labelledBy([OTHER]).owner('v1')).toBe(DID);
        expect(asked.map(each => each.url)).toEqual(['https://node.example/api/v1/versions/v1']);
    });

    it.each([
        ['a DID that is not a string', document(3, 'v1')],
        ['something that is not a DID', document('not a did', 'v1')],
        ['another version', document(DID, 'v2')],
        ['no document', {}],
    ])('finds no DID in an answer with %s, and keeps nothing', async (_, answer) => {
        const { api, asked } = faked([[200, answer], [200, document(DID, 'v1')]]);

        expect(await api.owner('v1')).toBeUndefined();
        expect(await api.owner('v1')).toBe(DID);
        expect(asked.map(each => each.url)).toEqual(['/api/v1/versions/v1', '/api/v1/versions/v1']);
    });

    it('finds no DID for a version the node does not have, and passes on any other failure', async () => {
        const { api } = faked([[404, {}], [500, {}]]);

        expect(await api.owner('v1')).toBeUndefined();

        const error = await refusal(api.owner('v1')) as ApiError;

        expect([error.status, error.message]).toEqual([500, 'the node answered 500']);
    });

    it('reads a body as text, holding the node to the limit', async () => {
        const { api, asked } = faked([[200, new Raw('# Body')], [404, {}]], NODE);

        expect(await api.content('bafy 1')).toBe('# Body');
        expect(await api.content('bafy 1')).toBeUndefined();
        expect(asked[0].url).toBe('https://node.example/api/v1/ipfs/text/bafy%201?limit=1000000');
    });

    it('reads a body as bytes once, and again where it was not found', async () => {
        const { api, asked } = faked([[404, {}], [200, new Raw('abc')]], NODE);

        expect(await api.body('cid1')).toBeUndefined();
        await new Promise(resolve => setTimeout(resolve, 0));

        const read = api.body('cid1');

        expect(api.body('cid1')).toBe(read);
        expect(Array.from((await read)!)).toEqual([97, 98, 99]);
        expect(asked.map(each => each.url)).toEqual(Array(2).fill('https://node.example/api/v1/ipfs/data/cid1?limit=1000000'));
    });

    it('keeps the last four bodies read', async () => {
        const { api, asked } = faked(Array.from({ length: 6 }, (_, at) => [200, new Raw(`body ${at}`)] as Answer));

        for (const cid of ['c0', 'c1', 'c2', 'c3', 'c4']) {
            await api.body(cid);
        }
        await api.body('c4');
        await api.body('c0');
        expect(asked.map(each => each.url.split('?')[0])).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'c0'].map(cid => `/api/v1/ipfs/data/${cid}`));
    });

    it('resolves a version, and gives nothing for an error in its metadata, a failure or no document', async () => {
        const resolved = { didDocument: { id: DID }, didResolutionMetadata: {} };
        const { api, asked } = faked([[200, resolved], [200, { didResolutionMetadata: { error: 'notFound' } }], [200, null], [500, {}]], NODE);

        expect(await api.resolution('v1')).toEqual(resolved);
        expect(await api.resolution('v1')).toBeUndefined();
        expect(await api.resolution('v1')).toBeUndefined();
        expect(await api.resolution('v1')).toBeUndefined();
        expect(asked[0].url).toBe('https://node.example/api/v1/versions/v1');

        const here = faked([[200, resolved]]);

        expect(await here.api.resolution('v1')).toEqual(resolved);
        expect(here.asked[0].url).toBe('/api/v1/versions/v1');
    });

    it('reads a client at a version from the node it is given', async () => {
        const { api, asked } = faked([[200, { didDocument: { controller: OTHER }, didDocumentData: { memeplex: { grant: DID } } }], [200, null]], NODE);

        expect(await api.clientAt('v1')).toBe(OTHER);
        expect(await api.clientAt('v1')).toBeUndefined();
        expect(asked[0].url).toBe('https://node.example/api/v1/versions/v1');
    });

    describe('the last version of an object', () => {
        const memeplex = { kind: 'post', author: DID, text: 'Hello.' };
        const at = (data: unknown, versionId: unknown = 'v2') => ({ didDocumentMetadata: { versionId }, didDocumentData: { memeplex: data } });

        it('reads it from the node, with any content reference', async () => {
            const withContent = { ...memeplex, title: 'A', content: { cid: 'bafy', type: 'text/markdown' } };
            const { api, asked } = faked([[200, at(memeplex)], [200, at(withContent)]], NODE);

            expect(await api.unanchored(DID)).toEqual({ versionId: 'v2', memeplex });
            expect(await api.unanchored(DID)).toEqual({ versionId: 'v2', memeplex: withContent });
            expect(asked[0].url).toBe(`https://node.example/api/v1/did/${encodeURIComponent(DID)}`);
        });

        it.each([
            ['a failure', [404, {}] as Answer],
            ['no version', [200, at(memeplex, 7)] as Answer],
            ['no object', [200, at(undefined)] as Answer],
            ['a list for an object', [200, at([memeplex])] as Answer],
            ['no kind', [200, at({ ...memeplex, kind: 1 })] as Answer],
            ['no author', [200, at({ ...memeplex, author: undefined })] as Answer],
            ['a text that is not a string', [200, at({ ...memeplex, text: ['Hello.'] })] as Answer],
            ['a target that is not a string', [200, at({ ...memeplex, target: 5 })] as Answer],
            ['content that is a string', [200, at({ ...memeplex, content: 'bafy' })] as Answer],
            ['content that is null', [200, at({ ...memeplex, content: null })] as Answer],
            ['content that is a list', [200, at({ ...memeplex, content: [] })] as Answer],
        ])('reads nothing from %s', async (_, answer) => {
            const { api } = faked([answer]);

            expect(await api.unanchored(DID)).toBeUndefined();
        });
    });
});

describe('identities, addresses and sites', () => {
    it('reads an identity, keeping only what has the right type', async () => {
        const { api, asked } = faked([
            [200, { name: 'Alice', address: 'alice@example.org', lightning: true, extra: 1 }],
            [200, { name: 3, address: null, lightning: 'yes' }],
            [404, {}],
        ]);

        expect(await api.identity(DID)).toEqual({ name: 'Alice', address: 'alice@example.org', lightning: true });
        expect(await api.identity(DID)).toEqual({ name: undefined, address: undefined });
        expect(await api.identity(DID)).toEqual({});
        expect(asked[0].url).toBe(`/memepool/api/v1/identities/${encodeURIComponent(DID)}`);
    });

    it('finds the DID of an address, nothing for a 404 or an answer that is no DID, and passes on any other failure', async () => {
        const { api, asked } = faked([
            [200, { did: DID }],
            [404, { error: 'No such address' }],
            [200, { did: 'not a did' }],
            [200, { did: 5 }],
            [502, { error: 'The domain did not answer' }],
        ]);

        expect(await api.addressOwner('alice@example.org')).toBe(DID);
        expect(await api.addressOwner('alice@example.org')).toBeUndefined();
        expect(await api.addressOwner('alice@example.org')).toBeUndefined();
        expect(await api.addressOwner('alice@example.org')).toBeUndefined();

        const error = await refusal(api.addressOwner('alice@example.org')) as ApiError;

        expect([error.status, error.message]).toEqual([502, 'The domain did not answer']);
        expect(asked[0].url).toBe('/memepool/api/v1/addresses/alice%40example.org');
    });

    it('reads a client\'s confirmed site, and nothing that is not an https address', async () => {
        const { api, asked } = faked([
            [200, { site: 'https://pool.example/memepool', here: true }],
            [200, { site: 'https://pool.example' }],
            [200, { site: 'http://pool.example' }],
            [200, { site: 7 }],
            [404, {}],
        ]);

        expect(await api.site(DID)).toEqual({ site: 'https://pool.example/memepool', here: true });
        expect(await api.site(DID)).toEqual({ site: 'https://pool.example', here: false });
        expect(await api.site(DID)).toBeUndefined();
        expect(await api.site(DID)).toBeUndefined();
        expect(await api.site(DID)).toBeUndefined();
        expect(asked[0].url).toBe(`/memepool/api/v1/sites/${encodeURIComponent(DID)}`);
    });
});

describe('feeds', () => {
    const doc: FeedDocument = { feed: 1, title: 'Home', follows: [DID], hides: [], labellers: [], hideLabels: [] };
    const lists = { follows: [DID], hides: [], labellers: [], hideLabels: ['spam'] };

    it('lists, reads, creates, deletes and chooses feeds', async () => {
        const { api, asked } = faked([
            [200, { feeds: [] }],
            [200, { feed: doc, version: 'f1' }],
            [200, { did: OTHER, version: 'f1', extra: true }],
            [200, {}],
            [200, {}],
        ]);

        expect(await api.feeds()).toEqual({ feeds: [] });
        expect(await api.feed(OTHER)).toEqual({ feed: doc, version: 'f1' });
        expect(await api.createFeed(doc)).toEqual({ did: OTHER, version: 'f1' });
        expect(await api.deleteFeed(OTHER)).toBeUndefined();
        expect(await api.chooseFeed(OTHER)).toBeUndefined();
        expect(asked.map(({ url, method, body }) => [url, method, body])).toEqual([
            ['/memepool/api/v1/feeds', 'GET', undefined],
            [`/memepool/api/v1/feeds/${encodeURIComponent(OTHER)}`, 'GET', undefined],
            ['/memepool/api/v1/feeds', 'POST', doc],
            [`/memepool/api/v1/feeds/${encodeURIComponent(OTHER)}`, 'DELETE', undefined],
            ['/memepool/api/v1/settings/current', 'PUT', { feed: OTHER }],
        ]);
    });

    it('saves a feed with the version it was made from, and gives the new version where the answer has one', async () => {
        const { api, asked } = faked([[200, { version: 'f2' }], [200, {}], [200, null]]);

        expect(await api.saveFeed(OTHER, doc, 'f1')).toBe('f2');
        expect(await api.saveFeed(OTHER, doc, 'f1')).toBeUndefined();
        expect(await api.saveFeed(OTHER, doc, 'f1')).toBeUndefined();
        expect(asked[0]).toMatchObject({ url: `/memepool/api/v1/feeds/${encodeURIComponent(OTHER)}`, method: 'PUT', body: { feed: doc, version: 'f1' } });
    });

    it('reads a conflicting save as the feed the service has, where it says so', async () => {
        const { api } = faked([
            [409, { feed: doc, version: 'f3' }],
            [409, { feed: doc }],
            [409, new Raw('conflict')],
            [500, { error: 'Vault unavailable' }],
        ]);
        const conflict = await refusal(api.saveFeed(OTHER, doc, 'f1')) as FeedConflict;

        expect(conflict).toBeInstanceOf(FeedConflict);
        expect([conflict.feed, conflict.version]).toEqual([doc, 'f3']);

        for (let left = 2; left > 0; left -= 1) {
            const error = await refusal(api.saveFeed(OTHER, doc, 'f1')) as ApiError;

            expect(error).toBeInstanceOf(ApiError);
            expect([error.status, error.message]).toEqual([409, 'the feed was changed elsewhere']);
        }

        const failed = await refusal(api.saveFeed(OTHER, doc, 'f1')) as ApiError;

        expect([failed.status, failed.message]).toEqual([500, 'Vault unavailable']);
    });

    it('publishes a feed\'s lists, and reads a conflict as the lists the service has', async () => {
        const { api, asked } = faked([
            [200, { did: DID }],
            [409, { ...lists, hides: [OTHER] }],
            [409, { follows: [], hides: [], labellers: [], error: 'No grant' }],
            [409, new Raw('conflict')],
        ]);

        expect(await api.publishFeed(OTHER, lists)).toEqual({ did: DID });
        expect(asked[0]).toMatchObject({ url: `/memepool/api/v1/feeds/${encodeURIComponent(OTHER)}/publish`, method: 'POST', body: lists });

        const changed = await refusal(api.publishFeed(OTHER, lists)) as FeedChanged;

        expect(changed).toBeInstanceOf(FeedChanged);
        expect(changed.lists).toEqual({ ...lists, hides: [OTHER] });

        const said = await refusal(api.publishFeed(OTHER, lists)) as ApiError;
        const unsaid = await refusal(api.publishFeed(OTHER, lists)) as ApiError;

        expect([said.status, said.message]).toEqual([409, 'No grant']);
        expect([unsaid.status, unsaid.message]).toEqual([409, 'the service answered 409']);
    });

    it('withdraws a published feed, and reads one by its DID', async () => {
        const published = { title: 'Picks', author: DID, ...lists };
        const { api, asked } = faked([[200, {}], [200, published], [404, {}]]);

        expect(await api.withdrawFeed(OTHER)).toEqual({});
        expect(await api.published(OTHER)).toEqual(published);
        expect(await api.published(OTHER)).toBeUndefined();
        expect(asked.map(({ url, method }) => [url, method])).toEqual([
            [`/memepool/api/v1/feeds/${encodeURIComponent(OTHER)}/publish`, 'DELETE'],
            [`/memepool/api/v1/published/${encodeURIComponent(OTHER)}`, 'GET'],
            [`/memepool/api/v1/published/${encodeURIComponent(OTHER)}`, 'GET'],
        ]);
    });
});

describe('collections', () => {
    const collection = { title: 'Issue 1', entries: [{ did: DID }] };

    it('publishes a collection, with the version where the answer gives one', async () => {
        const { api, asked } = faked([[200, { did: OTHER, version: 'c1' }], [200, { did: OTHER, version: 3 }]]);

        expect(await api.publishCollection(collection)).toEqual({ did: OTHER, version: 'c1' });
        expect(await api.publishCollection(collection)).toEqual({ did: OTHER });
        expect(asked[0]).toMatchObject({ url: '/memepool/api/v1/collections', method: 'POST', body: collection });
    });

    it('edits a collection and gives the object changed, with the version where there is one', async () => {
        const { api, asked } = faked([[200, { did: DID, continued: true, version: 'c2' }], [200, { did: OTHER }]]);

        expect(await api.editCollection(OTHER, collection)).toEqual({ did: DID, version: 'c2' });
        expect(await api.editCollection(OTHER, collection)).toEqual({ did: OTHER });
        expect(asked[0]).toMatchObject({ url: `/memepool/api/v1/collections/${encodeURIComponent(OTHER)}`, method: 'PUT', body: collection });
    });

    it('withdraws a collection and reads its stored entries', async () => {
        const { api, asked } = faked([[200, { did: OTHER }], [200, { entries: collection.entries }]]);

        expect(await api.withdrawCollection(OTHER)).toBe(OTHER);
        expect(await api.collectionEntries(OTHER)).toEqual({ entries: collection.entries });
        expect(asked.map(({ url, method }) => [url, method])).toEqual([
            [`/memepool/api/v1/collections/${encodeURIComponent(OTHER)}`, 'DELETE'],
            [`/memepool/api/v1/collections/${encodeURIComponent(OTHER)}/entries`, 'GET'],
        ]);
    });
});

describe('settings', () => {
    it('reads and changes preferences', async () => {
        const { api, asked } = faked([[200, { theme: 'dark' }], [200, { theme: 'light' }]]);

        expect(await api.preferences()).toEqual({ theme: 'dark' });
        expect(await api.setPreferences({ theme: 'light', onlyThisVersion: null })).toEqual({ theme: 'light' });
        expect(asked[1]).toMatchObject({ url: '/memepool/api/v1/settings/preferences', method: 'PUT', body: { theme: 'light', onlyThisVersion: null } });
    });

    it('reads, saves and removes saved publications', async () => {
        const saved = [[DID, '2026-12-15T00:00:00Z']];
        const { api, asked } = faked([[200, { saved }], [200, { saved }], [200, { saved: [] }]]);

        expect(await api.saved()).toEqual(saved);
        expect(await api.setSaved(DID, true)).toEqual(saved);
        expect(await api.setSaved(DID, false)).toEqual([]);
        expect(asked.map(({ url, method, body }) => [url, method, body])).toEqual([
            ['/memepool/api/v1/settings/saved', 'GET', undefined],
            [`/memepool/api/v1/settings/saved/${encodeURIComponent(DID)}`, 'PUT', undefined],
            [`/memepool/api/v1/settings/saved/${encodeURIComponent(DID)}`, 'DELETE', undefined],
        ]);
    });

    it('reads seen state, and sends additions to it, to outlast the page where it is leaving', async () => {
        const state: SeenState = {
            notifications: { seen: [[DID, '2026-12-15T00:00:00Z']], cutoff: '2026-12-01T00:00:00Z' },
            timeline: { seen: [[OTHER, '2026-12-15T00:00:00Z']] },
        };
        const added: Partial<SeenState> = { timeline: { seen: [[OTHER, '2026-12-15T00:00:00Z']] } };
        const { api, asked } = faked([[200, state], [200, state], [200, state]]);

        expect(await api.seen()).toEqual(state);
        expect(await api.addSeen(added)).toEqual(state);
        await api.addSeen(added, true);
        expect(asked[1]).toMatchObject({ url: '/memepool/api/v1/settings/seen', method: 'POST', body: added, headers: { 'Content-Type': 'application/json' } });
        expect(asked[1].init?.keepalive).toBeUndefined();
        expect(asked[2].init?.keepalive).toBe(true);
    });

    it('removes everything the service keeps', async () => {
        const { api, asked } = faked([[200, {}]]);

        expect(await api.removeSettings()).toBeUndefined();
        expect(asked[0]).toMatchObject({ url: '/memepool/api/v1/settings', method: 'DELETE', body: undefined });
    });

    it('reads a refusal to remove them as the feeds still published, keeping only well-formed entries', async () => {
        const published = [{ did: DID, published: OTHER }];
        const { api } = faked([[409, { published: [...published, { did: DID }, null, { did: 1, published: OTHER }] }]]);
        const error = await refusal(api.removeSettings()) as StillPublished;

        expect(error).toBeInstanceOf(StillPublished);
        expect(error.published).toEqual(published);
    });

    it('passes on a refusal that is not JSON', async () => {
        const { api } = faked([[409, new Raw('conflict')]]);
        const error = await refusal(api.removeSettings()) as ApiError;

        expect(error).toBeInstanceOf(ApiError);
        expect([error.status, error.message]).toEqual([409, 'the service answered 409']);
    });
});
