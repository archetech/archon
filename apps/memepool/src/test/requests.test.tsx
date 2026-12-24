import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import App from '../App';
import { createApi } from '../api';
import type { Publication } from '../api';

// How many requests a page makes: the real client against a node that answers
// the routes the pages read, counting every request.

const AUTHOR = 'did:cid:bagaaieraauthorauthorauthorauthorauthorauthorauthorauthoraut';
const OTHER = 'did:cid:bagaaieraotherotherotherotherotherotherotherotherotherothe';
const FEED = 'did:cid:bagaaierafeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedf';
const FILE_CID = 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy';

const didOf = (name: string) => `did:cid:bagaaiera${name}`;
const versionOf = (name: string) => `bagaaierav${name}`;

const post = (did: string, author: string, memeplex: Record<string, unknown>, opid = versionOf(did.replace('did:cid:bagaaiera', ''))): Publication => ({
    state: 'published',
    did,
    current: 0,
    versions: [{ opid, type: 'create', outcome: 'attributed', position: { block: 1, time: '2026-12-24T12:00:00Z' } }],
    memeplex: { kind: 'post', author, ...memeplex } as Publication['memeplex'],
});

// A timeline of `n` boosts and `n` posts that each embed a file. The last two
// of each are the same as the first: a boost of the same version, and an
// embed of the same file at the same version.
function timelineOf(n: number) {
    const targets = new Map<string, Publication>();
    const files = new Map<string, { filename: string; type: string; bytes: number; cid: string }>();
    const listed: Publication[] = [];

    for (let at = 0; at < n; at += 1) {
        const same = at >= n - 2 ? at - (n - 2) : at;
        const target = post(didOf(`target${same}`), OTHER, { text: `Target ${same}.` });
        const file = didOf(`file${same}`);

        const fileVersion = versionOf(`file${same}`);

        targets.set(`${target.did} ${target.versions[0].opid}`, target);
        files.set(`${file} ${fileVersion}`, { filename: `data${same}.csv`, type: 'text/csv', bytes: 10, cid: FILE_CID });
        listed.push(post(didOf(`boost${at}`), AUTHOR, { target: target.did, targetVersion: target.versions[0].opid }));
        listed.push(post(didOf(`embed${at}`), AUTHOR, { text: `Data ${at}.\n\n![data${same}.csv](${file}?versionId=${fileVersion})` }));
    }

    return { targets, files, listed };
}

// The node, as Drawbridge serves the Memepool service and the indexer. Every
// request is counted, by its path and query.
function node(n: number, signedIn: boolean) {
    const { targets, files, listed } = timelineOf(n);
    const asked: string[] = [];
    const pairs = (query: URLSearchParams) => {
        const versions = query.getAll('versionId');

        return query.getAll('did').map((did, at) => [did, versions[at]] as const);
    };
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const fetcher = (async (address: string, init?: RequestInit) => {
        const url = new URL(address, 'https://node.example');
        const path = url.pathname.replace(/^\/(memepool|memeplex)\/api\/v1/, '/$1');

        asked.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`);

        switch (path) {
        case '/memepool/me':
            return signedIn ? reply({ did: AUTHOR, grant: didOf('grant'), actions: ['memeplex:post'], registry: 'BTC:mainnet', held: [] }) : reply({ error: 'sign in' }, 401);
        case '/memepool/feeds':
            return reply({ feeds: [{ did: FEED, title: 'Home', version: 'f1' }], current: FEED });
        case `/memepool/feeds/${FEED}`:
            return reply({ feed: { feed: 1, title: 'Home', follows: [], hides: [], labellers: [], hideLabels: [] }, version: 'f1' });
        case '/memepool/settings/seen':
            return reply({ notifications: { seen: [] }, timeline: { seen: [] } });
        case '/memepool/settings/preferences':
            return reply({});
        case '/memepool/settings/saved':
            return reply({ saved: [] });
        case '/memepool/timeline':
        case '/memeplex/timeline': {
            const kinds = url.searchParams.getAll('kind');
            const titled = url.searchParams.get('titled');
            const shown = (kinds.includes('paper') && !kinds.includes('post')) || titled === 'true' ? [] : listed;

            return reply({ total: shown.length, publications: shown });
        }
        case '/memepool/responses':
        case '/memeplex/responses':
            return reply({});
        case '/memepool/revisions':
        case '/memeplex/revisions':
            return reply(pairs(url.searchParams).map(([did, versionId]) => {
                const found = targets.get(`${did} ${versionId}`);

                return found
                    ? { did, versionId, status: 200, body: found }
                    : { did, versionId, status: 404, body: { error: 'no attributed publication', reason: 'no-publication' } };
            }));
        case '/memepool/file-assets':
            return reply(pairs(url.searchParams).map(([did, versionId]) => ({ did, versionId, status: 200, body: files.get(`${did} ${versionId}`) ?? null })));
        default:
            // The reads of one version each, which the pages are not to make, answered as the node would.
            if (/^\/(memepool|memeplex)\/publications\//.test(path) && url.searchParams.has('versionId')) {
                const found = targets.get(`${decodeURIComponent(path.split('/').pop()!)} ${url.searchParams.get('versionId')}`);

                return found ? reply(found) : reply({ error: 'no attributed publication', reason: 'no-publication' }, 404);
            }
            if (path.startsWith('/memepool/file-assets/')) {
                return reply(files.get(`${decodeURIComponent(path.split('/').pop()!)} ${url.searchParams.get('versionId')}`) ?? null);
            }
            if (path.startsWith('/memepool/identities/')) {
                return reply({ name: 'Someone' });
            }
            return reply({ error: 'not found' }, 404);
        }
    }) as unknown as typeof fetch;

    return { fetcher, asked, targets, files };
}

const counts = (asked: string[], route: string) => asked.filter(each => each.split('?')[0].endsWith(route)).length;

// Each DID and version a batch read of this route named, as often as named.
const named = (asked: string[], route: string) => asked
    .filter(each => each.split('?')[0].endsWith(route))
    .flatMap(each => {
        const query = new URL(each.split(' ')[1], 'https://node.example').searchParams;
        const versions = query.getAll('versionId');

        return query.getAll('did').map((did, at) => `${did} ${versions[at]}`);
    });

afterEach(() => {
    vi.useRealTimers();
});

describe('the requests a timeline makes', () => {
    // Renders the timeline of `n` boosts and `n` embeds, and gives what was asked once every card and file is shown.
    const shown = async (n: number, signedIn: boolean) => {
        const served = node(n, signedIn);

        window.history.replaceState(null, '', signedIn ? '/' : `/a/${AUTHOR}`);
        render(<App api={createApi({ memepool: '/memepool', memeplex: '/memeplex', node: '' }, served.fetcher)} />);
        await waitFor(() => expect(screen.getAllByText(/^Target \d\.$/)).toHaveLength(n), { timeout: 5000 });
        await waitFor(() => expect(screen.getAllByRole('link', { name: /^Download data\d\.csv$/ })).toHaveLength(n), { timeout: 5000 });
        // Anything still to be asked for is asked for now.
        await act(() => new Promise(done => setTimeout(done, 50)));

        return served;
    };

    for (const [who, signedIn] of [['a visitor, from the indexer', false], ['a signed-in user, through their feed at the service', true]] as const) {
        it(`reads each version and file once, in a fixed number of requests whatever the number of cards: ${who}`, async () => {
            const few = await shown(4, signedIn);
            const fewAsked = [...few.asked];

            cleanup();
            const many = await shown(12, signedIn);

            for (const { asked, targets, files } of [{ ...few, asked: fewAsked }, many]) {
                const revisions = named(asked, '/revisions');
                const looked = named(asked, '/file-assets');

                // Every distinct version is read once, and so is every file.
                for (const key of targets.keys()) {
                    expect([key, revisions.filter(each => each === key).length]).toStrictEqual([key, 1]);
                }
                for (const key of files.keys()) {
                    expect([key, looked.filter(each => each === key).length]).toStrictEqual([key, 1]);
                }
                expect(new Set(revisions).size).toBe(revisions.length);
                expect(new Set(looked).size).toBe(looked.length);
                // No version is read alone.
                expect(asked.filter(each => /\/publications\/[^?]+\?(.*&)?versionId=/.test(each))).toStrictEqual([]);
                expect(asked.filter(each => /\/file-assets\/[^?]/.test(each))).toStrictEqual([]);
            }
            // Twelve cards ask the Memepool service and the indexer no more
            // than four do. (The node itself is asked for the last version of
            // each of the reader's own posts, which Drawbridge does not count
            // against the Memepool limit.)
            const limited = (asked: string[]) => asked.filter(each => /^GET \/(memepool|memeplex)\//.test(each));

            expect(limited(many.asked)).toHaveLength(limited(fewAsked).length);
            expect(limited(many.asked).length).toBeLessThanOrEqual(30);
            expect(counts(many.asked, '/revisions')).toBeLessThanOrEqual(3);
            expect(counts(many.asked, '/file-assets')).toBeLessThanOrEqual(2);
        });
    }
});

describe('a read the node refuses with 429', () => {
    it('waits until the time the node gives, shows the cards as being read meanwhile, and fills them in after', async () => {
        const served = node(3, false);
        const resetAt = Date.now() + 1_500;
        let refused = false;
        let refusedAt = 0;
        const fetcher = (async (address: string, init?: RequestInit) => {
            if (!refused && address.includes('/revisions')) {
                refused = true;
                served.asked.push(`429 ${address}`);
                refusedAt = served.asked.length;
                return new Response(JSON.stringify({ error: 'Rate limit exceeded', resetAt: resetAt / 1000 }), { status: 429 });
            }
            return served.fetcher(address, init);
        }) as unknown as typeof fetch;

        window.history.replaceState(null, '', `/a/${AUTHOR}`);
        render(<App api={createApi({ memepool: '/memepool', memeplex: '/memeplex', node: '' }, fetcher)} />);

        await waitFor(() => expect(refused).toBe(true));
        // Meanwhile the page stays, with its cards being read, and nothing more is asked.
        await act(() => new Promise(done => setTimeout(done, 700)));
        expect(Date.now()).toBeLessThan(resetAt);
        expect(served.asked.slice(refusedAt)).toStrictEqual([]);
        expect(screen.getAllByText('Reading the post.')).toHaveLength(3);
        expect(screen.queryByText(/Rate limit exceeded|cannot be shown/)).toBeNull();

        // Once the limit resets, what waited is sent, and the cards are filled in.
        await waitFor(() => expect(screen.getAllByText(/^Target \d\.$/)).toHaveLength(3), { timeout: 3000 });
        await waitFor(() => expect(screen.getAllByRole('link', { name: /^Download data\d\.csv$/ })).toHaveLength(3));
        const after = served.asked.slice(refusedAt);

        expect(after.filter(each => each.includes('/revisions'))).toHaveLength(1);
        expect(Date.now()).toBeGreaterThanOrEqual(resetAt);
    });
});
