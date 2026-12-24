import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    ApiError, createApi, FeedChanged, FeedConflict, FILE_ASSETS_LIMIT, PINS_LIMIT, PUBLICATION_KEPT_MS, READ_RETRIES, RESPONSES_LIMIT, REVISIONS_LIMIT, StillPublished,
} from '../api';
import type {
    AdminBlocklists, AdminRegistries, AdminSession, AdminSettings, AdminStatus, AdminUse, Api, AttachedFile, FeedAt, FeedDocument,
    FeedList, FileRef, FoundAuthor, Me, MoveResult, Moves, Publication, PublishedFeed, Reply, Responses, Saved, SeenState, ZapInvoice,
} from '../api';

// The API client against a fake fetch: each test gives the answers in order
// and checks what was asked and how each answer is read.

const BASES = { memepool: '/memepool', memeplex: '/memeplex' };
const NODE = { ...BASES, node: 'https://node.example' };

// Well-formed DIDs and CIDs. The JSON-codec CIDs stand for version IDs, as
// the node gives them, and the raw ones for content. FILE_CID is one that the
// pages' other tests use.
const DID = 'did:cid:bagaaiera3oxq7ww2cea5e5w3z56kx5zy3og7nrhn4gza3j35ck4kipx537nq';
const OTHER = 'did:cid:bagaaierawgfxnpdtbw7fufqw5hydlcf4yh7momcfdsw375uagrlvdh2fs5aq';
const LIST = 'did:cid:bagaaierakr6cisul2ibebvlifm7e4rwijeasahlw7alqdof4g5cu76lba3ka';
const NEXT = 'did:cid:bagaaiera6slxbjks2e5vpufyq2fqh7nr67m4euldlu6jy42j6i55aairlrpq';
const CLIENT = 'did:cid:bagaaieraelwlm32nuobh2j3e2ncqd7ys2ou5aszaqjzsh5inoavftoognofq';
const V0 = 'bagaaieraw47dfiux3guevq7qjudplz2hpzpvr4owcwikku62fxppmfag6l3a';
const V1 = 'bagaaierantpnooldw3lrtgvelxgq47zppcnamssjuq6wzdyk55ma6brtwfaa';
const V2 = 'bagaaierai7k4shscpk737eyw2gmhs3i7riljy63674yqq7lpb3veqrlaqacq';
const V3 = 'bagaaieraq4vl7olhqaaywmt4cnkiodgnar6jy4itpys6jc54pvyrardxpe7a';
const C1 = 'bagaaieradsfa6kcjkmr2eydzcuehg445gs7jjryldgipjc6quv4m4c45iq4q';
const C2 = 'bagaaierah6m5k375vzqijr22xjokua2zavolwhs56x5p77hb6q7r447qlz4q';
const C3 = 'bagaaieraiuaqu6yucwjuslfyfrad4pofuydx2xzp5l7l7rrr5vvbi7nrlwrq';
const F1 = 'bagaaiera7y6tgmziaaqit55rnkmbcad3gwjhuxofuxw4hrrzasggzzsrl3xa';
const F2 = 'bagaaieralesb7wd3wgyv36vvoi4v3l5z6uzlk5zoc45g6f7ofa3ezfdsyyza';
const F3 = 'bagaaierafackhe32o45kj7dxhx7dbfntt5phxnad7h2ehtv7vz3qkr5rps4a';
const FILE_CID = 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy';
const CONTENT = 'bafkreiawdmk6fmqc5p237vffyctazpzdgvgqfdj2i3hx2idtodxkwhyj5m';
const BODIES = [
    'bafkreigafqfzmxqchk7oqchswvenrvizhkfvekn6n4ysdjxrnywudjcjwm',
    'bafkreid5zfxxo3eeepsxuj4fjcnd7hcd7nxhk2dw22wzvhfmjksoolwbsm',
    'bafkreicictmsbe5mrihuuildvod55zijxiyguwhvrcf6b3olf7gqoeqcrm',
    'bafkreidwvatxgr7veuyodt4xsf22c6eybm5bqdixmfs4tboyl57bily65u',
    'bafkreicinowmlqwyu4nhhvi37dssfxvkezhmeyunziuvlwq6tohab4qzim',
];

// A well-formed DID for each number: a JSON-codec CIDv1 whose digest is the
// number's bytes, in base32.
const didOf = (at: number) => {
    const bytes = [1, 0x80, 0x04, 0x12, 0x20, ...Array.from({ length: 32 }, (_, index) => (index < 4 ? (at >> (8 * index)) & 0xff : 0))];
    let bits = '';

    for (const byte of bytes) {
        bits += byte.toString(2).padStart(8, '0');
    }

    const letters = bits.padEnd(Math.ceil(bits.length / 5) * 5, '0').match(/.{5}/g)!.map(five => 'abcdefghijklmnopqrstuvwxyz234567'[parseInt(five, 2)]);

    return `did:cid:b${letters.join('')}`;
};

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

// A published post as the indexer lists it.
const POST: Publication = {
    state: 'published',
    did: DID,
    versions: [{ opid: V0, type: 'create', outcome: 'attributed', position: { block: 980297, time: '2026-12-15T00:00:00Z' } }],
    current: 0,
    memeplex: { kind: 'post', author: OTHER, text: 'Hello.' },
};
const ME: Me = { did: DID, grant: OTHER, actions: ['memeplex:post'], registry: 'BTC:mainnet', held: [{ did: OTHER, registry: 'BTC:mainnet' }] };

describe('requests to the Memepool service', () => {
    it('sends the session cookie, and states JSON only for a body', async () => {
        const { api, asked } = faked([[200, { theme: 'dark' }], [200, { did: OTHER }]]);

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
        const fetched = vi.fn(async () => new Response(JSON.stringify(ME), { status: 200 }));

        vi.stubGlobal('fetch', fetched);
        expect(await createApi(BASES).me()).toEqual(ME);
        expect(fetched).toHaveBeenCalledWith('/memepool/api/v1/me', expect.objectContaining({ credentials: 'same-origin' }));
    });
});

describe('the admin routes', () => {
    const status: AdminStatus = {
        did: DID,
        registries: ['BTC:mainnet'],
        version: { version: '0.15.0', commit: 'c7b83aa' },
        indexer: 'ready',
        failures: [{ time: '2026-12-15T00:00:00Z', method: 'GET', route: '/me', status: 500 }],
    };
    const settings: AdminSettings = { feed: '', featured: [DID], labellers: [], blocklists: [OTHER], publicURL: 'https://pool.example', walletURL: '' };
    const use: AdminUse = { vaults: 2, uploads: { stored: 1, users: 1, atLimit: 0, perUser: 20 }, wallet: { bytes: 4096, aliases: 3 } };
    const sessions: AdminSession[] = [{ id: 's1', did: DID, started: '2026-12-15T00:00:00Z', used: '2026-12-15T01:00:00Z', current: true }];
    const blocklists: AdminBlocklists = {
        site: { did: OTHER, applied: true, members: [{ did: DID, kind: 'agent' }] },
        others: [{ did: LIST, owner: DID, members: 2 }],
    };
    const registries: AdminRegistries = { kinds: ['post', 'reply'], registries: ['BTC:mainnet'], chosen: { post: 'BTC:mainnet' } };
    const cases: [string, (api: Api) => Promise<unknown>, string, string, unknown, unknown][] = [
        ['status', api => api.admin.status(), 'GET', '/admin/status', undefined, status],
        ['settings', api => api.admin.settings(), 'GET', '/admin/settings', undefined, settings],
        ['use', api => api.admin.use(), 'GET', '/admin/use', undefined, use],
        ['sessions', api => api.admin.sessions(), 'GET', '/admin/sessions', undefined, sessions],
        ['endSession', api => api.admin.endSession('a/b c'), 'DELETE', '/admin/sessions/a%2Fb%20c', undefined, { self: false }],
        ['blocklists', api => api.admin.blocklists(), 'GET', '/admin/blocklists', undefined, blocklists],
        ['registries', api => api.admin.registries(), 'GET', '/admin/registries', undefined, registries],
        ['setRegistries', api => api.admin.setRegistries({ post: 'BTC:mainnet' }), 'PUT', '/admin/registries', { chosen: { post: 'BTC:mainnet' } }, { chosen: { post: 'BTC:mainnet' } }],
        ['createBlocklist', api => api.admin.createBlocklist(), 'POST', '/admin/blocklist', undefined, { did: OTHER, applied: false }],
    ];

    it.each(cases)('%s asks the service and gives its answer', async (_, invoke, method, path, body, answer) => {
        const { api, asked } = faked([[200, answer]]);

        expect(await invoke(api)).toEqual(answer);
        expect(asked).toHaveLength(1);
        expect(asked[0]).toMatchObject({ url: `/memepool/api/v1${path}`, method, body });
    });

    it('blocks and unblocks a DID, and gives nothing back', async () => {
        const { api, asked } = faked([[200, true], [200, true]]);

        expect(await api.admin.block(DID)).toBeUndefined();
        expect(await api.admin.unblock(DID)).toBeUndefined();
        expect(asked.map(({ url, method, body }) => [url, method, body])).toEqual([
            ['/memepool/api/v1/admin/blocklist/members', 'POST', { did: DID }],
            [`/memepool/api/v1/admin/blocklist/members/${encodeURIComponent(DID)}`, 'DELETE', undefined],
        ]);
    });

    it('passes a refusal on', async () => {
        const { api } = faked([[403, { error: 'for the site\'s admins only' }]]);
        const error = await refusal(api.admin.block(DID)) as ApiError;

        expect([error.status, error.message]).toEqual([403, 'for the site\'s admins only']);
    });
});

describe('signing in', () => {
    it('reads the signed-in user, and nobody on a 401', async () => {
        const { api, asked } = faked([[200, ME], [401, { error: 'not signed in' }], [500, { error: 'the service could not answer' }]]);

        expect(await api.me()).toEqual(ME);
        expect(await api.me()).toBeUndefined();
        expect(await refusal(api.me())).toBeInstanceOf(ApiError);
        expect(asked.map(each => each.url)).toEqual(Array(3).fill('/memepool/api/v1/me'));
    });

    it('asks for a challenge, signs in with a response and signs out', async () => {
        const { api, asked } = faked([
            [200, { challenge: DID, link: `archon://auth?challenge=${encodeURIComponent(DID)}` }],
            [202, { waiting: true }],
            [200, { did: OTHER }],
            [200, true],
        ]);

        expect(await api.challenge()).toEqual({ challenge: DID, link: `archon://auth?challenge=${encodeURIComponent(DID)}` });
        expect(await api.login()).toEqual({ waiting: true });
        expect(await api.login({ confirm: OTHER })).toEqual({ did: OTHER });
        expect(await api.logout()).toBeUndefined();
        expect(asked.map(({ url, method, body }) => [url, method, body])).toEqual([
            ['/memepool/api/v1/challenge', 'GET', undefined],
            ['/memepool/api/v1/login', 'POST', undefined],
            ['/memepool/api/v1/login', 'POST', { confirm: OTHER }],
            ['/memepool/api/v1/logout', 'POST', undefined],
        ]);
    });
});

describe('publishing and changing objects', () => {
    it('withdraws through any DID and gives the object changed, or nothing from a malformed answer', async () => {
        const { api, asked } = faked([[200, { did: DID }], [200, { did: OTHER, continued: true }], [200, null], [200, { did: 7 }]]);

        expect(await api.withdraw(DID)).toBe(DID);
        expect(await api.withdraw(DID)).toBe(OTHER);
        expect(await api.withdraw(DID)).toBeUndefined();
        expect(await api.withdraw(DID)).toBeUndefined();
        expect(asked[0]).toMatchObject({ url: `/memepool/api/v1/objects/${encodeURIComponent(DID)}`, method: 'DELETE', body: undefined, headers: undefined });
    });

    it('lists moves with or without a DID, and moves objects', async () => {
        const results: MoveResult[] = [{ did: DID, moved: true }, { did: OTHER, moved: false, reason: 'unpublished' }];
        const all: Moves = { held: 2, destinations: [{ to: 'own', objects: [DID], left: [{ did: OTHER, reason: 'unpublished' }] }] };
        const one: Moves = { held: 1, destinations: [{ to: OTHER, client: CLIENT, registry: 'BTC:mainnet', objects: [DID], left: [] }], unlisted: true };
        const { api, asked } = faked([[200, all], [200, one], [200, { results }]]);

        expect(await api.moves()).toEqual(all);
        expect(await api.moves(DID)).toEqual(one);
        expect(await api.move('own', [DID])).toEqual(results);
        expect(asked.map(({ url, method, body }) => [url, method, body])).toEqual([
            ['/memepool/api/v1/moves', 'GET', undefined],
            [`/memepool/api/v1/moves?did=${encodeURIComponent(DID)}`, 'GET', undefined],
            ['/memepool/api/v1/moves', 'POST', { to: 'own', dids: [DID] }],
        ]);
    });

    it('reads where an object stands, and nothing where the service does not answer or cannot say', async () => {
        const { api, asked } = faked([
            [200, { state: 'pending', registry: 'BTC:mainnet' }],
            [404, { error: 'no object of yours that this service published' }],
            new TypeError('offline'),
        ]);

        expect(await api.state(DID)).toEqual({ state: 'pending', registry: 'BTC:mainnet' });
        expect(await api.state(DID)).toBeUndefined();
        expect(await api.state(DID)).toBeUndefined();
        expect(asked[0].url).toBe(`/memepool/api/v1/objects/${encodeURIComponent(DID)}/state`);
    });

    it('reads what a change would be made to, and nothing on a failure, a refusal or an answer that is not JSON', async () => {
        const { api, asked } = faked([
            [200, { did: OTHER, continued: true }],
            [200, new Raw('not json')],
            [404, { error: 'no publication with that DID' }],
            new TypeError('offline'),
        ]);

        expect(await api.target(DID)).toBe(OTHER);
        expect(await api.target(DID)).toBeUndefined();
        expect(await api.target(DID)).toBeUndefined();
        expect(await api.target(DID)).toBeUndefined();
        expect(asked[0].url).toBe(`/memepool/api/v1/objects/${encodeURIComponent(DID)}/target`);
    });

    it('sends a zap with the publication only where there is one', async () => {
        const invoice: ZapInvoice = { bolt11: 'lnbc210n1', amount: 21, memo: 'Thanks', expires: '2026-12-15T00:00:00Z' };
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

    const image = { did: DID, versionId: V1, type: 'image/png', bytes: 3, width: 1, height: 1 };
    const attached: AttachedFile = { did: DID, versionId: V1, filename: 'data set.csv', type: 'text/csv', bytes: 3 };
    const stored: FileRef = { cid: FILE_CID, type: 'application/pdf', bytes: 3 };

    it.each([
        ['upload', (api: Api) => api.upload(bytes), '/memepool/api/v1/images', image],
        ['attach', (api: Api) => api.attach(bytes, 'data set.csv', 'text/csv'), '/memepool/api/v1/file-assets?filename=data+set.csv&type=text%2Fcsv', attached],
        ['file', (api: Api) => api.file('pdf', bytes), '/memepool/api/v1/files?kind=pdf', stored],
    ])('%s sends the bytes as bytes of no stated kind', async (_, invoke, url, answer) => {
        const { api, asked } = faked([[200, answer]]);

        expect(await invoke(api)).toEqual(answer);
        expect(asked[0]).toMatchObject({ url, method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes });
        expect(asked[0].init?.credentials).toBe('same-origin');
    });

    it('passes on a refusal to store a file', async () => {
        const { api } = faked([[400, { error: 'not an image' }]]);
        const error = await refusal(api.upload(bytes)) as ApiError;

        expect([error.status, error.message]).toEqual([400, 'not an image']);
    });
});

describe('file assets', () => {
    const file = { filename: 'data.csv', type: 'text/csv', bytes: 12, cid: FILE_CID };
    // The service's answer to a batch lookup: an entry for each DID and version, in order.
    const entry = (did: string, versionId: string, status: number, body: unknown) => ({ did, versionId, status, body });
    const lookup = (pairs: [string, string][]) => `/memepool/api/v1/file-assets?${new URLSearchParams(pairs.flatMap(([did, version]) => [['did', did], ['versionId', version]]))}`;

    it('reads a file asset at a version', async () => {
        const { api, asked } = faked([[200, [entry(DID, V1, 200, file)]]]);

        expect(await api.fileAsset(DID, V1)).toEqual(file);
        expect(asked[0].url).toBe(lookup([[DID, V1]]));
    });

    it.each([
        ['a name that is not a string', { ...file, filename: 3 }],
        ['a type that is not a string', { ...file, type: null }],
        ['a size that is not a number', { ...file, bytes: '12' }],
        ['no CID', { ...file, cid: undefined }],
        ['a CID with other characters', { ...file, cid: '../ipfs' }],
        ['a CID that is too long', { ...file, cid: 'a'.repeat(129) }],
    ])('reads nothing from a malformed answer with %s', async (_, answer) => {
        const { api } = faked([[200, [entry(DID, V1, 200, answer)]]]);

        expect(await api.fileAsset(DID, V1)).toBeUndefined();
    });

    it('reads nothing for what the service answers is no file asset', async () => {
        const { api } = faked([[200, [entry(DID, V1, 200, null)]]]);

        expect(await api.fileAsset(DID, V1)).toBeUndefined();
    });

    it('looks up every DID and version asked about in one turn together, each once', async () => {
        const { api, asked } = faked([[200, [entry(DID, V1, 200, file), entry(OTHER, V1, 200, null), entry(DID, V2, 404, { error: 'no file asset at that version' })]]]);

        expect(await Promise.all([api.fileAsset(DID, V1), api.fileAsset(OTHER, V1), api.through('did:cid:feed').fileAsset(DID, V1), api.fileAsset(DID, V2)]))
            .toStrictEqual([file, undefined, file, undefined]);
        expect(asked.map(each => each.url)).toStrictEqual([lookup([[DID, V1], [OTHER, V1], [DID, V2]])]);
    });

    it('looks up at most FILE_ASSETS_LIMIT a request', async () => {
        const dids = Array.from({ length: FILE_ASSETS_LIMIT + 1 }, (_, at) => didOf(at));
        const { api, asked } = faked([
            [200, dids.slice(0, FILE_ASSETS_LIMIT).map(did => entry(did, V1, 200, null))],
            [200, [entry(dids[FILE_ASSETS_LIMIT], V1, 200, file)]],
        ]);

        const found = await Promise.all(dids.map(did => api.fileAsset(did, V1)));

        expect(found[FILE_ASSETS_LIMIT]).toEqual(file);
        expect(asked).toHaveLength(2);
        expect(new URL(asked[0].url, 'https://x').searchParams.getAll('did')).toHaveLength(FILE_ASSETS_LIMIT);
    });

    it('asks once for a DID and version that gave a file or nothing, for the life of the page, across the Api instances it makes', async () => {
        const { api, asked } = faked([[200, [entry(DID, V1, 200, file)]], [200, [entry(OTHER, V1, 200, null)]]]);

        expect(await api.fileAsset(DID, V1)).toEqual(file);
        expect(await api.fileAsset(DID, V1)).toEqual(file);
        expect(await api.through('did:cid:feed').fileAsset(DID, V1)).toEqual(file);
        expect(await api.fileAsset(OTHER, V1)).toBeUndefined();
        expect(await api.labelledBy([OTHER]).fileAsset(OTHER, V1)).toBeUndefined();
        expect(asked.map(each => each.url)).toStrictEqual([lookup([[DID, V1]]), lookup([[OTHER, V1]])]);
    });

    it('shares a lookup still in flight', async () => {
        const { api, asked } = faked([[200, [entry(DID, V1, 200, file)]]]);
        const first = api.fileAsset(DID, V1);

        await Promise.resolve();
        expect(await Promise.all([first, api.fileAsset(DID, V1), api.through('did:cid:feed').fileAsset(DID, V1)])).toStrictEqual([file, file, file]);
        expect(asked).toHaveLength(1);
    });

    it('asks again after a 404, a malformed answer, an answer without the entry or a failure', async () => {
        const { api, asked } = faked([
            [200, [entry(DID, V1, 404, { error: 'no file asset at that version' })]],
            [200, [entry(DID, V1, 200, { ...file, cid: '../x' })]],
            [200, [entry(OTHER, V1, 200, file)]],
            [502, { error: 'down' }],
            new TypeError('Failed to fetch'),
            [200, [entry(DID, V1, 200, file)]],
        ]);

        expect(await api.fileAsset(DID, V1)).toBeUndefined();
        expect(await api.fileAsset(DID, V1)).toBeUndefined();
        expect(await refusal(api.fileAsset(DID, V1))).toBeInstanceOf(Error);
        expect(await refusal(api.fileAsset(DID, V1))).toBeInstanceOf(ApiError);
        expect(await refusal(api.fileAsset(DID, V1))).toBeInstanceOf(TypeError);
        expect(await api.fileAsset(DID, V1)).toEqual(file);
        expect(await api.fileAsset(DID, V1)).toEqual(file);
        expect(asked).toHaveLength(6);
    });

    it('gives the node\'s stream addresses, on the node where there is one and on this origin otherwise', () => {
        const here = createApi(BASES);
        const node = createApi(NODE);
        const recording = { ...file, type: ' Audio/MPEG ', cid: CONTENT };
        const pdf = { ...file, type: 'application/pdf' };

        expect(here.download(file, 'my data.csv')).toBe(`/api/v1/ipfs/stream/${FILE_CID}?filename=my%20data.csv&type=application%2Foctet-stream`);
        expect(node.download(file, 'a.csv')).toBe(`https://node.example/api/v1/ipfs/stream/${FILE_CID}?filename=a.csv&type=application%2Foctet-stream`);
        expect(here.play(recording)).toBe(`/api/v1/ipfs/stream/${CONTENT}?type=audio%2Fmpeg`);
        expect(node.play(recording)).toBe(`https://node.example/api/v1/ipfs/stream/${CONTENT}?type=audio%2Fmpeg`);
        expect(here.play(file)).toBeUndefined();
        expect(here.view(pdf)).toBe(`/api/v1/ipfs/stream/${FILE_CID}?type=application%2Foctet-stream`);
        expect(node.view(pdf)).toBe(`https://node.example/api/v1/ipfs/stream/${FILE_CID}?type=application%2Foctet-stream`);
        expect(here.view(file)).toBeUndefined();
    });

    it('gives the addresses of avatars and images', () => {
        const api = createApi(BASES);

        expect(api.avatar(DID)).toBe(`/memepool/api/v1/avatars/${encodeURIComponent(DID)}`);
        expect(api.image(DID, V1)).toBe(`/memepool/api/v1/images/${encodeURIComponent(DID)}?versionId=${V1}`);
    });
});

describe('listed responses', () => {
    const responses: Responses = { boosts: [POST], tags: [{ tag: 'x', authors: [OTHER], applied: [{ did: OTHER, author: OTHER, version: V0 }] }], replies: 2 };
    const none: Responses = { boosts: [], tags: [], replies: 0 };
    const each = (dids: string[]) => Object.fromEntries(dids.map(did => [did, none]));
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));

    it('reads the DIDs asked for in one turn together', async () => {
        const { api, asked } = faked([[200, { [DID]: responses, [OTHER]: none }]]);
        const [one, other] = await Promise.all([api.listedResponses(DID), api.listedResponses(OTHER), api.listedResponses(DID)]);

        expect(one).toEqual(responses);
        expect(other).toEqual(none);
        expect(asked.map(one => one.url)).toEqual([`/memeplex/api/v1/responses?did=${encodeURIComponent(DID)}&did=${encodeURIComponent(OTHER)}`]);
    });

    it('gives none for a DID that a malformed answer leaves out', async () => {
        const { api } = faked([[200, {}]]);

        expect(await api.listedResponses(DID)).toEqual(none);
    });

    it('reads at most RESPONSES_LIMIT DIDs a request', async () => {
        const dids = Array.from({ length: RESPONSES_LIMIT + 1 }, (_, at) => didOf(at));
        const { api, asked } = faked([[200, each(dids.slice(0, RESPONSES_LIMIT))], [200, each(dids.slice(RESPONSES_LIMIT))]]);

        await Promise.all(dids.map(did => api.listedResponses(did)));
        expect(asked).toHaveLength(2);
        expect(new URL(asked[0].url, 'https://x').searchParams.getAll('did')).toHaveLength(RESPONSES_LIMIT);
        expect(new URL(asked[1].url, 'https://x').searchParams.getAll('did')).toEqual([dids[RESPONSES_LIMIT]]);
    });

    it('refuses every DID of a request that failed', async () => {
        const { api } = faked([[503, { error: 'the index is still being built' }]]);
        const errors = await Promise.all([refusal(api.listedResponses(DID)), refusal(api.listedResponses(OTHER))]);

        expect(errors.map(error => (error as ApiError).message)).toEqual(['the index is still being built', 'the index is still being built']);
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
        const { api, asked } = faked([[200, each([DID])], [200, each([DID])]]);

        await api.listedResponses(DID, true);
        api.unlisted(DID);
        await api.listedResponses(DID);
        expect(asked).toHaveLength(2);
    });

    it('reads again a read made ahead that failed', async () => {
        const { api, asked } = faked([[500, { error: 'the indexer did not answer' }], [200, { [DID]: responses }]]);

        expect(await refusal(api.listedResponses(DID, true))).toBeInstanceOf(ApiError);
        await settle();
        expect(await api.listedResponses(DID)).toEqual(responses);
        expect(asked).toHaveLength(2);
    });
});

describe('reads of publications', () => {
    it('reads relations from the indexer, past an offset, and through a feed', async () => {
        const stated = { ...POST, stated: [{ relation: 'uses' as const, targetVersion: V0 }] };
        const { api, asked } = faked([[200, { total: 1, publications: [stated] }], [200, { total: 1, publications: [] }], [200, { total: 1, publications: [stated] }]]);

        expect(await api.relations(DID)).toEqual({ total: 1, publications: [stated] });
        await api.relations(DID, 20);
        await api.through(OTHER).relations(DID, 20);
        expect(asked.map(each => each.url)).toEqual([
            `/memeplex/api/v1/relations/${encodeURIComponent(DID)}`,
            `/memeplex/api/v1/relations/${encodeURIComponent(DID)}?offset=20`,
            `/memepool/api/v1/relations/${encodeURIComponent(DID)}?offset=20&feed=${encodeURIComponent(OTHER)}`,
        ]);
    });

    it('reads an author\'s pins as one page of the largest size, from the indexer and through a feed', async () => {
        const { api, asked } = faked([[200, { total: 1, publications: [POST] }], [200, { total: 1, publications: [POST] }]]);

        expect(await api.pinned(DID)).toEqual({ total: 1, publications: [POST] });
        await api.through(OTHER).pinned(DID);
        expect(asked.map(each => each.url)).toEqual([
            `/memeplex/api/v1/pinned?author=${encodeURIComponent(DID)}&limit=${PINS_LIMIT}`,
            `/memepool/api/v1/pinned?author=${encodeURIComponent(DID)}&limit=${PINS_LIMIT}&feed=${encodeURIComponent(OTHER)}`,
        ]);
    });

    it('reads nothing for a publication the indexer does not have', async () => {
        const { api } = faked([[404, { error: 'no attributed publication', reason: 'no-publication' }], [502, { error: 'the indexer did not answer' }]]);

        expect(await api.publication(DID)).toBeUndefined();
        api.reread();
        expect(await refusal(api.publication(DID))).toBeInstanceOf(ApiError);
    });

    it('reads a walk through a collection', async () => {
        const walk = { did: OTHER, title: 'Issue 1', next: NEXT, nextVersion: V3 };
        const { api, asked } = faked([
            [200, { ...POST, walk }],
            [200, POST],
            [404, { error: 'no attributed publication', reason: 'no-publication' }],
        ]);

        expect(await api.walk(DID, OTHER)).toEqual(walk);
        expect(await api.walk(DID, OTHER)).toBeUndefined();
        expect(await api.walk(DID, OTHER)).toBeUndefined();
        expect(asked[0].url).toBe(`/memeplex/api/v1/publications/${encodeURIComponent(DID)}?in=${encodeURIComponent(OTHER)}`);
    });

    it('reads a revision only where the answer is that version', async () => {
        const at = (opid: string, current?: number): Publication => ({
            ...POST,
            versions: [...POST.versions, { opid, type: 'update', outcome: 'attributed', position: { block: 980300, time: '2026-12-15T00:30:00Z' } }],
            current,
        });
        const dids = [DID, OTHER, LIST, NEXT, CLIENT, didOf(1), didOf(2), didOf(3)];
        const answers = [
            [200, at(V1, 1)],
            [200, at(V2, 1)],
            [200, at(V1)],
            [200, { state: 'published' }],
            [404, { error: 'no such attributed version in the history', reason: 'no-revision' }],
            [404, { error: 'no attributed publication', reason: 'no-publication' }],
            [404, 'not json'],
            [404, null],
        ] as const;
        const { api, asked } = faked([[200, dids.map((did, index) => ({ did, versionId: V1, status: answers[index][0], body: answers[index][1] }))]]);

        expect(await Promise.all(dids.map(did => api.revision(did, V1))))
            .toEqual([at(V1, 1), undefined, undefined, undefined, 'no-revision', undefined, undefined, undefined]);
        expect(asked.map(each => each.url)).toEqual([`/memeplex/api/v1/revisions?${new URLSearchParams(dids.flatMap(did => [['did', did], ['versionId', V1]]))}`]);
    });

    it('carries labellers, and hiding labels only with labellers', async () => {
        const replies: Reply[] = [{ publication: POST, depth: 0 }];
        const { api, asked } = faked([[200, replies], [200, replies], [200, replies]]);

        expect(await api.labelledBy([DID, OTHER], ['spam', 'nsfw']).thread(DID)).toEqual(replies);
        await api.labelledBy([DID]).thread(DID);
        await api.labelledBy([], ['spam']).thread(DID);

        const both = encodeURIComponent(`${DID},${OTHER}`);

        expect(asked.map(each => each.url)).toEqual([
            `/memeplex/api/v1/threads/${encodeURIComponent(DID)}?labellers=${both}&hideLabels=spam%2Cnsfw`,
            `/memeplex/api/v1/threads/${encodeURIComponent(DID)}?labellers=${encodeURIComponent(DID)}`,
            `/memeplex/api/v1/threads/${encodeURIComponent(DID)}`,
        ]);
    });

    const found = { total: 1, publications: [POST] };
    const author: FoundAuthor = { did: OTHER, name: 'Alice', publications: 3, latest: '2026-12-15T00:00:00Z' };

    it.each([
        ['search', (api: Api) => api.search('anchor chain'), (api: Api) => api.search('anchor chain', 20), '/search?q=anchor+chain', '/search?q=anchor+chain&offset=20', found],
        ['tagged', (api: Api) => api.tagged('art'), (api: Api) => api.tagged('art', 20), '/tagged?tag=art', '/tagged?tag=art&offset=20', found],
        ['recent', (api: Api) => api.recent(), (api: Api) => api.recent(20), '/recent', '/recent?offset=20', found],
        ['authors', (api: Api) => api.authors('ali'), (api: Api) => api.authors('ali', 20), '/authors?q=ali', '/authors?q=ali&offset=20', { total: 1, authors: [author] }],
    ])('%s reads the indexer from the start and past an offset', async (_, first, later, path, paged, answer) => {
        const { api, asked } = faked([[200, answer], [200, { ...answer, total: 21 }]]);

        expect(await first(api)).toEqual(answer);
        expect(await later(api)).toEqual({ ...answer, total: 21 });
        expect(asked.map(each => each.url)).toEqual([`/memeplex/api/v1${path}`, `/memeplex/api/v1${paged}`]);
    });

    it('reads an author\'s feeds and collections from the indexer', async () => {
        const listed = { total: 1, publications: [{ ...POST, memeplex: { kind: 'feed', author: DID, title: 'Picks' } }] };
        const { api, asked } = faked([[200, listed], [200, listed], [200, listed], [200, listed]]);

        expect(await api.feedsBy(DID)).toEqual(listed);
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
        const { api, asked } = faked([[200, document(DID, V1)]], NODE);

        expect(await api.owner(V1)).toBe(DID);
        expect(await api.owner(V1)).toBe(DID);
        expect(await api.through(OTHER).owner(V1)).toBe(DID);
        expect(await api.labelledBy([OTHER]).owner(V1)).toBe(DID);
        expect(asked.map(each => each.url)).toEqual([`https://node.example/api/v1/versions/${V1}`]);
    });

    it.each([
        ['a DID that is not a string', document(3, V1)],
        ['something that is not a DID', document('not a did', V1)],
        ['another version', document(DID, V2)],
        ['no document', {}],
    ])('finds no DID in an answer with %s, and keeps nothing', async (_, answer) => {
        const { api, asked } = faked([[200, answer], [200, document(DID, V1)]]);

        expect(await api.owner(V1)).toBeUndefined();
        expect(await api.owner(V1)).toBe(DID);
        expect(asked.map(each => each.url)).toEqual([`/api/v1/versions/${V1}`, `/api/v1/versions/${V1}`]);
    });

    it('finds no DID for a version the node does not have, and passes on any other failure', async () => {
        const { api } = faked([[404, {}], [500, {}]]);

        expect(await api.owner(V1)).toBeUndefined();

        const error = await refusal(api.owner(V1)) as ApiError;

        expect([error.status, error.message]).toEqual([500, 'the node answered 500']);
    });

    it('reads a body as text, holding the node to the limit', async () => {
        const { api, asked } = faked([[200, new Raw('# Body')], [404, {}]], NODE);

        expect(await api.content(CONTENT)).toBe('# Body');
        expect(await api.content(CONTENT)).toBeUndefined();
        expect(asked[0].url).toBe(`https://node.example/api/v1/ipfs/text/${CONTENT}?limit=1000000`);
    });

    it('reads a body as bytes once, and again where it was not found', async () => {
        const { api, asked } = faked([[404, {}], [200, new Raw('abc')]], NODE);

        expect(await api.body(BODIES[0])).toBeUndefined();
        await new Promise(resolve => setTimeout(resolve, 0));

        const read = api.body(BODIES[0]);

        expect(api.body(BODIES[0])).toBe(read);
        expect(Array.from((await read)!)).toEqual([97, 98, 99]);
        expect(asked.map(each => each.url)).toEqual(Array(2).fill(`https://node.example/api/v1/ipfs/data/${BODIES[0]}?limit=1000000`));
    });

    it('keeps the last four bodies read', async () => {
        const { api, asked } = faked(Array.from({ length: 6 }, (_, at) => [200, new Raw(`body ${at}`)] as Answer));

        for (const cid of BODIES) {
            await api.body(cid);
        }
        await api.body(BODIES[4]);
        await api.body(BODIES[0]);
        expect(asked.map(each => each.url.split('?')[0])).toEqual([...BODIES, BODIES[0]].map(cid => `/api/v1/ipfs/data/${cid}`));
    });

    it('resolves a version, and gives nothing for an error in its metadata, a failure or no document', async () => {
        const resolved = { didDocument: { id: DID }, didResolutionMetadata: {} };
        const { api, asked } = faked([[200, resolved], [200, { didResolutionMetadata: { error: 'notFound' } }], [200, null], [500, {}]], NODE);

        expect(await api.resolution(V1)).toEqual(resolved);
        expect(await api.resolution(V1)).toBeUndefined();
        expect(await api.resolution(V1)).toBeUndefined();
        expect(await api.resolution(V1)).toBeUndefined();
        expect(asked[0].url).toBe(`https://node.example/api/v1/versions/${V1}`);

        const here = faked([[200, resolved]]);

        expect(await here.api.resolution(V1)).toEqual(resolved);
        expect(here.asked[0].url).toBe(`/api/v1/versions/${V1}`);
    });

    it('reads a client at a version from the node it is given', async () => {
        const { api, asked } = faked([[200, { didDocument: { controller: OTHER }, didDocumentData: { memeplex: { grant: DID } } }], [200, null]], NODE);

        expect(await api.clientAt(V1)).toBe(OTHER);
        expect(await api.clientAt(V1)).toBeUndefined();
        expect(asked[0].url).toBe(`https://node.example/api/v1/versions/${V1}`);
    });

    describe('the last version of an object', () => {
        const memeplex = { kind: 'post', author: DID, text: 'Hello.' };
        const at = (data: unknown, versionId: unknown = V2) => ({ didDocumentMetadata: { versionId }, didDocumentData: { memeplex: data } });

        it('reads it from the node, with any content reference', async () => {
            const withContent = { ...memeplex, title: 'A', content: { cid: CONTENT, type: 'text/markdown' } };
            const { api, asked } = faked([[200, at(memeplex)], [200, at(withContent)]], NODE);

            expect(await api.unanchored(DID)).toEqual({ versionId: V2, memeplex });
            expect(await api.unanchored(DID)).toEqual({ versionId: V2, memeplex: withContent });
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
            ['content that is a string', [200, at({ ...memeplex, content: CONTENT })] as Answer],
            ['content that is null', [200, at({ ...memeplex, content: null })] as Answer],
            ['content that is a list', [200, at({ ...memeplex, content: [] })] as Answer],
        ])('reads nothing from %s', async (_, answer) => {
            const { api } = faked([answer]);

            expect(await api.unanchored(DID)).toBeUndefined();
        });
    });
});

describe('identities, addresses and sites', () => {
    it('reads an identity, keeping only its fields that have the right type', async () => {
        const { api, asked } = faked([
            [200, { did: DID, name: 'Alice', address: 'alice@example.org', lightning: true }],
            [200, { did: DID, name: 3, address: null, lightning: 'yes' }],
            [404, { error: 'no such identity' }],
        ]);

        expect(await api.identity(DID)).toEqual({ name: 'Alice', address: 'alice@example.org', lightning: true });
        expect(await api.identity(DID)).toEqual({ name: undefined, address: undefined });
        expect(await api.identity(DID)).toEqual({});
        expect(asked[0].url).toBe(`/memepool/api/v1/identities/${encodeURIComponent(DID)}`);
    });

    it('finds the DID of an address, nothing for a 404 or an answer that is no DID, and passes on any other failure', async () => {
        const { api, asked } = faked([
            [200, { address: 'alice@example.org', did: DID }],
            [404, { error: 'no DID for that address' }],
            [200, { address: 'alice@example.org', did: 'not a did' }],
            [200, { address: 'alice@example.org', did: 5 }],
            [502, { error: 'the domain did not answer' }],
        ]);

        expect(await api.addressOwner('alice@example.org')).toBe(DID);
        expect(await api.addressOwner('alice@example.org')).toBeUndefined();
        expect(await api.addressOwner('alice@example.org')).toBeUndefined();
        expect(await api.addressOwner('alice@example.org')).toBeUndefined();

        const error = await refusal(api.addressOwner('alice@example.org')) as ApiError;

        expect([error.status, error.message]).toEqual([502, 'the domain did not answer']);
        expect(asked[0].url).toBe('/memepool/api/v1/addresses/alice%40example.org');
    });

    it('reads a client\'s confirmed site, and nothing that is not an https address', async () => {
        const { api, asked } = faked([
            [200, { did: DID, site: 'https://pool.example/memepool', here: true }],
            [200, { did: DID, site: 'https://pool.example' }],
            [200, { did: DID, site: 'http://pool.example' }],
            [200, { did: DID, site: 7 }],
            [404, { error: 'no confirmed site' }],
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
    const stored: FeedAt = { feed: { ...doc, published: DID }, version: F2 };

    it('lists, reads, creates, deletes and chooses feeds', async () => {
        const list: FeedList = { feeds: [{ did: OTHER, title: 'Home', version: F1 }, { did: DID, title: null, version: null }], current: OTHER };
        const { api, asked } = faked([
            [200, list],
            [200, { feed: doc, version: F1, unavailable: [] }],
            [200, { did: OTHER, version: F1 }],
            [200, true],
            [200, true],
        ]);

        expect(await api.feeds()).toEqual(list);
        expect(await api.feed(OTHER)).toEqual({ feed: doc, version: F1, unavailable: [] });
        expect(await api.createFeed(doc)).toEqual({ did: OTHER, version: F1 });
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

    it('saves a feed with the version it was made from, and gives the new version, or nothing from a malformed answer', async () => {
        const { api, asked } = faked([[200, { version: F2 }], [200, {}], [200, null]]);

        expect(await api.saveFeed(OTHER, doc, F1)).toBe(F2);
        expect(await api.saveFeed(OTHER, doc, F1)).toBeUndefined();
        expect(await api.saveFeed(OTHER, doc, F1)).toBeUndefined();
        expect(asked[0]).toMatchObject({ url: `/memepool/api/v1/feeds/${encodeURIComponent(OTHER)}`, method: 'PUT', body: { feed: doc, version: F1 } });
    });

    it('reads a conflicting save as the feed the service has, where it says so', async () => {
        const { api } = faked([
            [409, { error: 'the feed has changed since that version', feed: doc, version: F3 }],
            [409, { error: 'the feed has changed since that version', feed: null, version: null }],
            [409, new Raw('conflict')],
            [500, { error: 'the service could not answer' }],
        ]);
        const conflict = await refusal(api.saveFeed(OTHER, doc, F1)) as FeedConflict;

        expect(conflict).toBeInstanceOf(FeedConflict);
        expect([conflict.feed, conflict.version]).toEqual([doc, F3]);

        for (let left = 2; left > 0; left -= 1) {
            const error = await refusal(api.saveFeed(OTHER, doc, F1)) as ApiError;

            expect(error).toBeInstanceOf(ApiError);
            expect([error.status, error.message]).toEqual([409, 'the feed was changed elsewhere']);
        }

        const failed = await refusal(api.saveFeed(OTHER, doc, F1)) as ApiError;

        expect([failed.status, failed.message]).toEqual([500, 'the service could not answer']);
    });

    it('publishes a feed\'s lists, and reads a conflict as the lists the service has', async () => {
        const { api, asked } = faked([
            [200, { did: DID, ...stored }],
            [409, { error: 'the feed has changed since you reviewed it', ...lists, hides: [OTHER] }],
            [409, { error: 'this feed is already being published or withdrawn' }],
            [409, new Raw('conflict')],
        ]);

        expect(await api.publishFeed(OTHER, lists)).toEqual({ did: DID, ...stored });
        expect(asked[0]).toMatchObject({ url: `/memepool/api/v1/feeds/${encodeURIComponent(OTHER)}/publish`, method: 'POST', body: lists });

        const changed = await refusal(api.publishFeed(OTHER, lists)) as FeedChanged;

        expect(changed).toBeInstanceOf(FeedChanged);
        expect(changed.lists).toEqual({ ...lists, hides: [OTHER] });

        const said = await refusal(api.publishFeed(OTHER, lists)) as ApiError;
        const unsaid = await refusal(api.publishFeed(OTHER, lists)) as ApiError;

        expect([said.status, said.message]).toEqual([409, 'this feed is already being published or withdrawn']);
        expect([unsaid.status, unsaid.message]).toEqual([409, 'the service answered 409']);
    });

    it('withdraws a published feed, and reads one by its DID', async () => {
        const published: PublishedFeed = { did: DID, author: OTHER, title: 'Picks', version: V0, ...lists, pending: false };
        const withdrawn: FeedAt = { feed: doc, version: F3 };
        const { api, asked } = faked([[200, withdrawn], [200, published], [404, { error: 'no feed of yours or published feed with that DID' }]]);

        expect(await api.withdrawFeed(OTHER)).toEqual(withdrawn);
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

    it('publishes a collection, with the version, and leaves out a version that is not a string', async () => {
        const { api, asked } = faked([[200, { did: OTHER, version: C1 }], [200, { did: OTHER, version: 3 }]]);

        expect(await api.publishCollection(collection)).toEqual({ did: OTHER, version: C1 });
        expect(await api.publishCollection(collection)).toEqual({ did: OTHER });
        expect(asked[0]).toMatchObject({ url: '/memepool/api/v1/collections', method: 'POST', body: collection });
    });

    it('edits a collection and gives the object changed, with the version where it is a string', async () => {
        const { api, asked } = faked([[200, { did: DID, continued: true, version: C2 }], [200, { did: OTHER, version: C3 }], [200, { did: OTHER, version: null }]]);

        expect(await api.editCollection(OTHER, collection)).toEqual({ did: DID, version: C2 });
        expect(await api.editCollection(OTHER, collection)).toEqual({ did: OTHER, version: C3 });
        expect(await api.editCollection(OTHER, collection)).toEqual({ did: OTHER });
        expect(asked[0]).toMatchObject({ url: `/memepool/api/v1/collections/${encodeURIComponent(OTHER)}`, method: 'PUT', body: collection });
    });

    it('withdraws a collection and reads its stored entries', async () => {
        const entries = { did: OTHER, entries: collection.entries, text: '# Issue 1' };
        const { api, asked } = faked([[200, { did: OTHER }], [200, entries]]);

        expect(await api.withdrawCollection(OTHER)).toBe(OTHER);
        expect(await api.collectionEntries(OTHER)).toEqual(entries);
        expect(asked.map(({ url, method }) => [url, method])).toEqual([
            [`/memepool/api/v1/collections/${encodeURIComponent(OTHER)}`, 'DELETE'],
            [`/memepool/api/v1/collections/${encodeURIComponent(OTHER)}/entries`, 'GET'],
        ]);
    });
});

describe('settings', () => {
    it('reads and changes preferences', async () => {
        const { api, asked } = faked([[200, { theme: 'dark', onlyThisVersion: true }], [200, { theme: 'light' }]]);

        expect(await api.preferences()).toEqual({ theme: 'dark', onlyThisVersion: true });
        expect(await api.setPreferences({ theme: 'light', onlyThisVersion: null })).toEqual({ theme: 'light' });
        expect(asked[1]).toMatchObject({ url: '/memepool/api/v1/settings/preferences', method: 'PUT', body: { theme: 'light', onlyThisVersion: null } });
    });

    it('reads, saves and removes saved publications', async () => {
        const before: Saved[] = [{ did: OTHER, at: '2026-12-14T00:00:00Z' }];
        const saved: Saved[] = [{ did: DID, at: '2026-12-15T00:00:00Z' }, ...before];
        const { api, asked } = faked([[200, { saved: before }], [200, { saved }], [200, { saved: before }]]);

        expect(await api.saved()).toEqual(before);
        expect(await api.setSaved(DID, true)).toEqual(saved);
        expect(await api.setSaved(DID, false)).toEqual(before);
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
        const { api, asked } = faked([[200, true]]);

        expect(await api.removeSettings()).toBeUndefined();
        expect(asked[0]).toMatchObject({ url: '/memepool/api/v1/settings', method: 'DELETE', body: undefined });
    });

    it('reads a refusal to remove them as the feeds still published, keeping only well-formed entries', async () => {
        const published = [{ did: DID, published: OTHER }];
        const { api } = faked([[409, { error: 'withdraw your published feeds first', published: [...published, { did: DID }, null, { did: 1, published: OTHER }] }]]);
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

describe('revisions', () => {
    const entry = (did: string, versionId: string, status: number, body: unknown) => ({ did, versionId, status, body });
    const at = (did: string, opid: string): Publication => ({ ...POST, did, versions: [{ ...POST.versions[0], opid }], current: 0 });

    it('reads the versions asked for in one turn together, each once, through a feed at the service', async () => {
        const { api, asked } = faked([[200, [entry(DID, V0, 200, at(DID, V0)), entry(OTHER, V1, 404, { error: 'no attributed publication', reason: 'no-publication' })]]]);
        const feed = api.through(LIST);

        expect(await Promise.all([feed.revision(DID, V0), feed.revision(OTHER, V1), feed.revision(DID, V0)])).toEqual([at(DID, V0), undefined, at(DID, V0)]);
        expect(asked.map(each => each.url)).toEqual([
            `/memepool/api/v1/revisions?feed=${encodeURIComponent(LIST)}&did=${encodeURIComponent(DID)}&versionId=${V0}&did=${encodeURIComponent(OTHER)}&versionId=${V1}`,
        ]);
    });

    it('carries the labellers to the indexer', async () => {
        const { api, asked } = faked([[200, [entry(DID, V0, 200, at(DID, V0))]]]);

        await api.labelledBy([OTHER], ['spam']).revision(DID, V0);
        expect(asked[0].url).toBe(`/memeplex/api/v1/revisions?labellers=${encodeURIComponent(OTHER)}&hideLabels=spam&did=${encodeURIComponent(DID)}&versionId=${V0}`);
    });

    it('reads at most REVISIONS_LIMIT versions a request', async () => {
        const dids = Array.from({ length: REVISIONS_LIMIT + 1 }, (_, index) => didOf(index));
        const { api, asked } = faked([
            [200, dids.slice(0, REVISIONS_LIMIT).map(did => entry(did, V0, 200, at(did, V0)))],
            [200, [entry(dids[REVISIONS_LIMIT], V0, 200, at(dids[REVISIONS_LIMIT], V0))]],
        ]);

        await Promise.all(dids.map(did => api.revision(did, V0)));
        expect(asked).toHaveLength(2);
        expect(new URL(asked[0].url, 'https://x').searchParams.getAll('did')).toHaveLength(REVISIONS_LIMIT);
    });

    it('keeps a publication found at a version until reread, and "no revision" and nothing only for a while', async () => {
        vi.useFakeTimers();
        const none = { error: 'no attributed publication', reason: 'no-publication' };
        const gone = { error: 'no such attributed version in the history', reason: 'no-revision' };
        const { api, asked } = faked([
            [200, [entry(DID, V0, 200, at(DID, V0)), entry(OTHER, V0, 404, gone), entry(LIST, V0, 404, none)]],
            [200, [entry(OTHER, V0, 200, at(OTHER, V0)), entry(LIST, V0, 404, none)]],
            [200, [entry(DID, V0, 200, at(DID, V0)), entry(OTHER, V0, 200, at(OTHER, V0)), entry(LIST, V0, 200, at(LIST, V0))]],
        ]);
        const ask = async (reader: Api) => {
            const answers = Promise.all([reader.revision(DID, V0), reader.revision(OTHER, V0), reader.revision(LIST, V0)]);

            await vi.advanceTimersByTimeAsync(0);
            return answers;
        };

        expect(await ask(api.through(NEXT, 'one'))).toEqual([at(DID, V0), 'no-revision', undefined]);
        // Within the while, every Api of the same way of reading is given the same answers.
        expect(await ask(api.through(NEXT, 'one').through(NEXT, 'one'))).toEqual([at(DID, V0), 'no-revision', undefined]);
        expect(asked).toHaveLength(1);

        // After the while, what found nothing is read again: the indexer may
        // have read the version since. What was found is still given.
        await vi.advanceTimersByTimeAsync(PUBLICATION_KEPT_MS + 1);
        expect(await ask(api.through(NEXT, 'one'))).toEqual([at(DID, V0), at(OTHER, V0), undefined]);
        expect(asked).toHaveLength(2);
        expect(new URL(asked[1].url, 'https://x').searchParams.getAll('did')).toEqual([OTHER, LIST]);

        // Reread drops everything kept, what was found among it, so that
        // labels and moderation are read as they are now.
        api.reread();
        expect(await ask(api.through(NEXT, 'one'))).toEqual([at(DID, V0), at(OTHER, V0), at(LIST, V0)]);
        expect(asked).toHaveLength(3);
        expect(new URL(asked[2].url, 'https://x').searchParams.getAll('did')).toEqual([DID, OTHER, LIST]);
        vi.useRealTimers();
    });

    it('reads through a published feed at the version `published` last read, so that a new version reads anew', async () => {
        const feed = { did: LIST, author: OTHER, title: 'Feed', version: V1, follows: [], hides: [], labellers: [], hideLabels: [] };
        const found = [200, [entry(DID, V0, 200, at(DID, V0))]] as Answer;
        const { api, asked } = faked([found, [200, feed], [200, feed], [200, { ...feed, version: V2 }], found]);
        const through = api.through(LIST);

        // Read before any version is known, and taken as read at the first one known.
        await through.revision(DID, V0);
        await api.published(LIST);
        await through.revision(DID, V0);
        await api.published(LIST);
        await through.revision(DID, V0);
        expect(asked).toHaveLength(3);

        // A new version of the feed's lists reads anew.
        await api.published(LIST);
        await through.revision(DID, V0);
        expect(asked.map(each => each.url.split('?')[0])).toEqual([
            '/memepool/api/v1/revisions', `/memepool/api/v1/published/${encodeURIComponent(LIST)}`, `/memepool/api/v1/published/${encodeURIComponent(LIST)}`,
            `/memepool/api/v1/published/${encodeURIComponent(LIST)}`, '/memepool/api/v1/revisions',
        ]);
    });

    it('reads anew in another way of reading: another feed, another scope of it, or other labellers', async () => {
        const answer = [200, [entry(DID, V0, 200, at(DID, V0))]] as Answer;
        const { api, asked } = faked([answer, answer, answer, answer]);

        await api.through(NEXT, 'one').revision(DID, V0);
        await api.through(NEXT, 'two').revision(DID, V0);
        await api.through(LIST, 'one').revision(DID, V0);
        await api.labelledBy([OTHER]).revision(DID, V0);
        expect(asked).toHaveLength(4);
    });

    it('does not keep a failure', async () => {
        const { api, asked } = faked([[503, { error: 'the index is still being built' }], [200, [entry(DID, V0, 200, at(DID, V0))]]]);

        expect(await refusal(api.revision(DID, V0))).toBeInstanceOf(ApiError);
        expect(await api.revision(DID, V0)).toEqual(at(DID, V0));
        expect(await api.revision(DID, V0)).toEqual(at(DID, V0));
        expect(asked).toHaveLength(2);
    });
});

describe('publications as they are', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('gives one read to every ask while it is in flight and for a while after, in the same way of reading', async () => {
        vi.useFakeTimers();
        const { api, asked } = faked([[200, POST], [200, POST], [200, POST]]);

        expect(await Promise.all([api.publication(DID), api.publication(DID), api.labelledBy([]).publication(DID)])).toEqual([POST, POST, POST]);
        expect(await api.publication(DID)).toEqual(POST);
        expect(asked).toHaveLength(1);
        await api.through(LIST).publication(DID);
        expect(asked).toHaveLength(2);
        vi.advanceTimersByTime(PUBLICATION_KEPT_MS + 1);
        await api.publication(DID);
        expect(asked).toHaveLength(3);
    });

    it('reads anew after reread or a change', async () => {
        const { api, asked } = faked([[200, POST], [200, POST], [200, { did: OTHER }], [200, POST]]);

        await api.publication(DID);
        api.through(LIST).reread();
        await api.publication(DID);
        await api.withdraw(DID);
        await api.publication(DID);
        expect(asked.map(each => each.method)).toEqual(['GET', 'GET', 'DELETE', 'GET']);
    });

    it('does not keep a failure', async () => {
        const { api, asked } = faked([[502, { error: 'down' }], [200, POST]]);

        expect(await refusal(api.publication(DID))).toBeInstanceOf(ApiError);
        expect(await api.publication(DID)).toEqual(POST);
        expect(asked).toHaveLength(2);
    });
});

describe('a read the node refuses with 429', () => {
    const RESET = Date.UTC(2026, 11, 24, 18, 0, 0);
    const refused: Answer = [429, { error: 'Rate limit exceeded', resetAt: RESET / 1000 }];

    afterEach(() => {
        vi.useRealTimers();
    });

    it('pauses every read until the time the node gives, and sends them all then', async () => {
        vi.useFakeTimers({ now: RESET - 30_000 });
        const { api, asked } = faked([refused, [200, POST], [200, { total: 0, publications: [] }]]);
        const reading = api.publication(DID);

        await vi.advanceTimersByTimeAsync(0);
        expect(asked).toHaveLength(1);
        expect(api.resumed()).toBeInstanceOf(Promise);

        // Asked while reads wait: nothing is sent.
        const timeline = api.timeline([OTHER]);

        await vi.advanceTimersByTimeAsync(29_000);
        expect(asked).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await reading).toEqual(POST);
        expect(await timeline).toEqual({ total: 0, publications: [] });
        expect(asked.map(each => each.url)).toEqual([
            `/memeplex/api/v1/publications/${encodeURIComponent(DID)}`,
            `/memeplex/api/v1/publications/${encodeURIComponent(DID)}`,
            `/memeplex/api/v1/timeline?author=${encodeURIComponent(OTHER)}`,
        ]);
        expect(api.resumed()).toBeUndefined();
    });

    it('waits for the batch reads of cards too, so they are shown once read and not as failures', async () => {
        vi.useFakeTimers({ now: RESET - 10_000 });
        const { api, asked } = faked([refused, [200, [{ did: DID, versionId: V0, status: 200, body: POST }]], [200, [{ did: DID, versionId: V0, status: 200, body: null }]]]);
        const card = api.revision(DID, V0);
        const file = api.fileAsset(DID, V0);

        await vi.advanceTimersByTimeAsync(10_000);
        expect(await card).toEqual(POST);
        expect(await file).toBeUndefined();
        expect(asked).toHaveLength(3);
    });

    it('keeps a waiting read waiting while a later 429 puts the time off', async () => {
        vi.useFakeTimers({ now: RESET - 10_000 });
        const later: Answer = [429, { error: 'Rate limit exceeded', resetAt: (RESET + 20_000) / 1000 }];
        const { api, asked } = faked([refused, refused, later, [200, POST], [200, POST], [200, POST]]);
        const first = api.publication(DID);
        const second = api.through(LIST).publication(DID);

        await vi.advanceTimersByTimeAsync(0);
        expect(asked).toHaveLength(2);

        // At the first time, the first read is sent and refused again, until
        // 20 s later. The other read, which woke after it, sees the later time
        // and waits on, as does one asked meanwhile.
        const waiting = api.timeline([OTHER]).catch(() => undefined);

        await vi.advanceTimersByTimeAsync(10_000);
        expect(asked).toHaveLength(3);
        expect(api.resumed()).toBeInstanceOf(Promise);

        await vi.advanceTimersByTimeAsync(19_000);
        expect(asked).toHaveLength(3);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await first).toEqual(POST);
        expect(await second).toEqual(POST);
        await waiting;
        expect(asked).toHaveLength(6);
    });

    it('gives the refusal to a caller after READ_RETRIES tries, and sends a change at once', async () => {
        vi.useFakeTimers({ now: RESET - 1_000 });
        const again: Answer = [429, { error: 'Rate limit exceeded', resetAt: (Date.now() + 1_000) / 1000 }];
        const { api, asked } = faked([...Array.from({ length: READ_RETRIES + 1 }, () => again), [200, { did: DID }]]);
        const reading = refusal(api.publication(DID));

        await vi.advanceTimersByTimeAsync(1_000 * (READ_RETRIES + 1));
        expect(((await reading) as ApiError).status).toBe(429);
        expect(asked).toHaveLength(READ_RETRIES + 1);

        // A change is not held back by a pause.
        await api.withdraw(DID);
        expect(asked).toHaveLength(READ_RETRIES + 2);
    });
});
