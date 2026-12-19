import { createHash } from 'node:crypto';
import request from 'supertest';
import { CID } from 'multiformats/cid';
import { create as digestOf } from 'multiformats/hashes/digest';
import { bech32 } from '@scure/base';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import { MemeplexClient } from '@didcid/memeplex/client';
import { ZAP_MAX, ZAP_NOTE_LIMIT, createMemepoolApp, invoiceProblem, receivesZaps } from '../../services/memepool/src/api.ts';
import type { IndexedPublication, MemepoolOptions } from '../../services/memepool/src/api.ts';
import { mediatorInvoices } from '../../services/memepool/src/service.ts';

// The DID of a post the indexer is asked about: `did:cid:` over a CIDv1 of the JSON codec.
const POST = `did:cid:${CID.create(1, 0x0200, digestOf(0x12, createHash('sha256').update('a post').digest())).toString()}`;

// A reader zaps an author by paying an invoice from their own wallet. The
// node's Lightning mediator fetches the invoice from the Lightning service the
// author publishes; here a stand-in for the mediator makes one. The Gatekeeper
// and the Keymasters are the real ones.

const NOW = Date.UTC(2026, 11, 10);

// The 5-bit words of a whole number, as few as hold it.
function words(value: number, length?: number): number[] {
    const out: number[] = [];
    let left = value;

    do {
        out.unshift(left % 32);
        left = Math.floor(left / 32);
    } while (left > 0);

    while (length !== undefined && out.length < length) {
        out.unshift(0);
    }
    return out;
}

const tagged = (code: number, data: number[]) => [code, ...words(data.length, 2), ...data];

// A BOLT11 invoice with the fields the service checks. Its signature is
// zeros: the service reads an invoice and does not verify who signed it, since
// the wallet that pays it does.
function invoice({ sats, description, hash, network = 'bc', created = NOW / 1000, expiry = 3600 }: {
    sats?: number; description?: string; hash?: string; network?: string; created?: number; expiry?: number | null;
}): string {
    const data = [
        ...words(created, 7),
        ...tagged(1, bech32.toWords(new Uint8Array(32).fill(7))),
        ...(description === undefined ? [] : tagged(13, bech32.toWords(new TextEncoder().encode(description)))),
        ...(hash === undefined ? [] : tagged(23, bech32.toWords(Buffer.from(hash, 'hex')))),
        ...(expiry === null ? [] : tagged(6, words(expiry))),
        ...new Array(104).fill(0),
    ];

    const amount = sats === undefined ? '' : `${sats * 10}n`;

    return bech32.encode(`ln${network}${amount}`, data, false);
}

let gatekeeper: Gatekeeper;
let service: Keymaster;
let alice: Keymaster;
let aliceDid: string;
let bobDid: string;
let clock: number;
let asked: { did: string; amount: number; memo: string }[];
let answer: (did: string, amount: number, memo: string) => string;
let published: Record<string, IndexedPublication>;

async function keymasterFor(name: string) {
    const made = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: name });

    await made.loadOrCreateWallet();

    return { keymaster: made, did: await made.createId(name, { registry: 'hyperswarm' }) };
}

// States a Lightning service on an identity's document, as publishLightning does.
async function publishLightning(wallet: Keymaster, did: string, endpoint: string) {
    const doc = await wallet.resolveDID(did);

    doc.didDocument!.service = [{ id: `${did}#lightning`, type: 'Lightning', serviceEndpoint: endpoint }];
    await wallet.updateDID(did, doc);
}

const lightning = {
    invoice: async (did: string, amount: number, memo: string) => {
        asked.push({ did, amount, memo });
        return answer(did, amount, memo);
    },
};

function appWith(more: Partial<MemepoolOptions> = {}) {
    const client = new MemeplexClient({ keymaster: service, gatekeeper, identity: 'memepool' });

    return createMemepoolApp({
        grantsKept: 0,
        client, keymaster: service, name: 'Memepool', version: { version: 'test', commit: 'test' }, registries: ['BTC:mainnet'],
        sessionLifetime: 60_000, challengeLifetime: 60_000, now: () => clock,
        lightning,
        indexer: { publication: async did => published[did] },
        ...more,
    });
}

const zap = (app: ReturnType<typeof appWith>, body: Record<string, unknown>) => request(app).post('/api/v1/zaps').send(body);

beforeEach(async () => {
    clock = NOW;
    asked = [];
    published = {};
    answer = (_did, amount, memo) => invoice({ sats: amount, description: memo });
    gatekeeper = new Gatekeeper({
        db: new DbJsonMemory('zaps'), ipfs: new MemoryClient(), registries: ['hyperswarm', 'BTC:mainnet'],
        console: { log: () => undefined, error: () => undefined, time: () => undefined, timeEnd: () => undefined } as never,
    });
    ({ keymaster: service } = await keymasterFor('memepool'));
    ({ keymaster: alice, did: aliceDid } = await keymasterFor('alice'));
    ({ did: bobDid } = await keymasterFor('bob'));
    await publishLightning(alice, aliceDid, 'https://node.example/invoice/alice');
});

describe('whether an identity can receive a zap', () => {
    it('says so for an agent with a usable Lightning service', async () => {
        const app = appWith();

        expect((await request(app).get(`/api/v1/identities/${aliceDid}`)).body).toStrictEqual({ did: aliceDid, lightning: true });
        expect((await request(app).get(`/api/v1/identities/${bobDid}`)).body).toStrictEqual({ did: bobDid });
    });

    it('says nothing of it on a site that offers no zaps', async () => {
        const app = appWith({ lightning: undefined });

        expect((await request(app).get(`/api/v1/identities/${aliceDid}`)).body).toStrictEqual({ did: aliceDid });
    });

    it('takes https, or http on an onion host, as the mediator does', () => {
        const service = (serviceEndpoint: unknown) => [{ type: 'Lightning', serviceEndpoint }];

        expect(receivesZaps(service('https://node.example/invoice/x'))).toBe(true);
        expect(receivesZaps(service({ uri: 'https://node.example/invoice/x' }))).toBe(true);
        expect(receivesZaps(service('http://abc.onion/invoice/x'))).toBe(true);
        expect(receivesZaps(service('http://node.example/invoice/x'))).toBe(false);
        expect(receivesZaps(service('https://abc.onion/invoice/x'))).toBe(false);
        expect(receivesZaps(service('not an address'))).toBe(false);
        expect(receivesZaps([{ type: 'DIDCommMessaging', serviceEndpoint: 'https://node.example' }])).toBe(false);
        expect(receivesZaps(undefined)).toBe(false);
        // The mediator uses the first Lightning entry, so a usable second one does not count.
        expect(receivesZaps([...service('http://node.example/invoice/x'), ...service('https://node.example/invoice/x')])).toBe(false);
    });
});

describe('a zap', () => {
    it('gives a visitor the invoice for an author, with their note', async () => {
        const response = await zap(appWith(), { did: aliceDid, amount: 21, memo: '  thanks  ' });

        expect(response.status).toBe(200);
        expect(response.body).toStrictEqual({
            bolt11: invoice({ sats: 21, description: 'thanks' }),
            amount: 21,
            memo: 'thanks',
            expires: new Date(NOW + 3600_000).toISOString(),
        });
        expect(asked).toStrictEqual([{ did: aliceDid, amount: 21, memo: 'thanks' }]);
    });

    it('is not offered on a site with no mediator', async () => {
        expect((await zap(appWith({ lightning: undefined }), { did: aliceDid, amount: 21 })).status).toBe(404);
    });

    it('links the publication it is for, after the note', async () => {
        published['did:cid:post'] = { did: 'did:cid:first', state: 'published', memeplex: { author: aliceDid }, versions: [] };

        const linked = await zap(appWith({ publicURL: 'https://site.example/memepool/' }), { did: aliceDid, amount: 100, memo: 'great post', publication: 'did:cid:post' });

        expect(linked.status).toBe(200);
        expect(linked.body.memo).toBe('great post https://site.example/memepool/p/did:cid:first');

        // Without a note, and on a site with no public address.
        const bare = await zap(appWith(), { did: aliceDid, amount: 100, publication: 'did:cid:post' });

        expect(bare.body.memo).toBe('did:cid:first');
        expect(asked.map(each => each.memo)).toStrictEqual(['great post https://site.example/memepool/p/did:cid:first', 'did:cid:first']);
    });

    it('links only a published publication of the author being zapped', async () => {
        const app = appWith();

        published['did:cid:bobs'] = { state: 'published', memeplex: { author: bobDid }, versions: [] };
        published['did:cid:gone'] = { state: 'withdrawn', memeplex: { author: aliceDid }, versions: [] };

        for (const publication of ['did:cid:bobs', 'did:cid:gone', 'did:cid:unknown']) {
            const response = await zap(app, { did: aliceDid, amount: 21, publication });

            expect(response.status).toBe(400);
            expect(response.body.error).toBe('publication must be a published publication of that author');
        }
        expect(asked).toStrictEqual([]);
    });

    it('cannot link a publication without an indexer', async () => {
        expect((await zap(appWith({ indexer: undefined }), { did: aliceDid, amount: 21, publication: 'did:cid:post' })).status).toBe(503);
    });

    it('cannot link a publication while the indexer does not answer', async () => {
        const silent = appWith({ indexer: { publication: async () => { throw new Error('the indexer did not answer'); } } });
        const response = await zap(silent, { did: aliceDid, amount: 21, publication: POST });

        expect([response.status, response.body]).toStrictEqual([503, { error: 'the indexer did not answer; try again' }]);
        expect(asked).toStrictEqual([]);
    });

    it('checks what it is asked before asking the mediator', async () => {
        const app = appWith({ blocked: did => did === bobDid });
        const asset = await alice.createAsset({ thing: 1 }, { registry: 'hyperswarm' });

        for (const body of [
            { amount: 21 },
            { did: 'alice', amount: 21 },
            { did: bobDid, amount: 21 },
            { did: asset, amount: 21 },
            { did: aliceDid },
            { did: aliceDid, amount: 0 },
            { did: aliceDid, amount: 1.5 },
            { did: aliceDid, amount: '21' },
            { did: aliceDid, amount: ZAP_MAX + 1 },
            { did: aliceDid, amount: 21, memo: 7 },
            { did: aliceDid, amount: 21, memo: 'é'.repeat(ZAP_NOTE_LIMIT / 2 + 1) },
            { did: aliceDid, amount: 21, publication: 'post' },
        ]) {
            expect((await zap(app, body)).status).toBe(400);
        }
        expect(asked).toStrictEqual([]);
    });

    it('refuses a note too long to go with the link', async () => {
        published['did:cid:post'] = { state: 'published', memeplex: { author: aliceDid }, versions: [] };

        const response = await zap(appWith({ publicURL: `https://site.example/${'x'.repeat(400)}` }), {
            did: aliceDid, amount: 21, memo: 'n'.repeat(ZAP_NOTE_LIMIT), publication: 'did:cid:post',
        });

        expect(response.status).toBe(400);
        expect(response.body.error).toBe('memo is too long to go with the link');
        expect(asked).toStrictEqual([]);
    });

    it('does not let a signed-in user zap themselves', async () => {
        const app = appWith();
        const agent = request.agent(app);
        const { challenge } = (await agent.get('/api/v1/challenge')).body;

        await agent.post('/api/v1/login').send({ response: await alice.createResponse(challenge) });

        expect((await agent.post('/api/v1/zaps').send({ did: aliceDid, amount: 21 })).status).toBe(400);
    });

    it('refuses an agent with no Lightning service before asking the mediator', async () => {
        const response = await zap(appWith(), { did: bobDid, amount: 21 });

        expect(response.status).toBe(400);
        expect(response.body.error).toBe('that author cannot receive zaps');
        expect(asked).toStrictEqual([]);
    });

    it('passes on why the mediator has no invoice', async () => {
        answer = () => { throw new Error('Recipient DID has no Lightning service endpoint'); };

        const response = await zap(appWith(), { did: aliceDid, amount: 21 });

        expect(response.status).toBe(502);
        expect(response.body.error).toBe('no invoice: Recipient DID has no Lightning service endpoint');
    });

    it('refuses an invoice that is not the one asked for', async () => {
        const app = appWith();
        const wrong: [string, (memo: string) => string][] = [
            ['is not for 21 sats', memo => invoice({ sats: 20, description: memo })],
            ['is not for 21 sats', memo => invoice({ description: memo })],
            ['does not carry the memo it was asked for', () => invoice({ sats: 21, description: 'something else' })],
            ['does not carry the memo it was asked for', () => invoice({ sats: 21 })],
            ['is not for Bitcoin mainnet', memo => invoice({ sats: 21, description: memo, network: 'tb' })],
            ['has expired', memo => invoice({ sats: 21, description: memo, created: NOW / 1000 - 7200 })],
            ['cannot be read', () => 'lnbc-nonsense'],
        ];

        for (const [problem, make] of wrong) {
            answer = (_did, _amount, memo) => make(memo);

            const response = await zap(app, { did: aliceDid, amount: 21, memo: 'thanks' });

            expect(response.status).toBe(502);
            expect(response.body.error).toBe(`the author's node gave an invoice that ${problem}`);
        }
    });

    it('limits how many invoices are asked for in a minute in all', async () => {
        const app = appWith({ zapsPerMinute: 2 });

        expect((await zap(app, { did: aliceDid, amount: 21 })).status).toBe(200);
        expect((await zap(app, { did: aliceDid, amount: 21 })).status).toBe(200);
        expect((await zap(app, { did: aliceDid, amount: 21 })).status).toBe(429);

        clock += 60_001;
        expect((await zap(app, { did: aliceDid, amount: 21 })).status).toBe(200);
    });
});

describe('checking an invoice', () => {
    it('takes a description given as its hash', () => {
        const memo = 'thanks https://site.example/p/did:cid:first';
        const hash = createHash('sha256').update(memo).digest('hex');

        expect(invoiceProblem(invoice({ sats: 5, hash }), 5, memo, NOW)).toStrictEqual({ expires: new Date(NOW + 3600_000).toISOString() });
        expect(invoiceProblem(invoice({ sats: 5, hash }), 5, `${memo}!`, NOW)).toStrictEqual({ problem: 'does not carry the memo it was asked for' });
    });

    it('reads the expiry as seconds after the timestamp, an hour where the invoice has none', () => {
        const made = NOW / 1000 - 600;

        expect(invoiceProblem(invoice({ sats: 5, description: 'm', created: made, expiry: 900 }), 5, 'm', NOW))
            .toStrictEqual({ expires: new Date((made + 900) * 1000).toISOString() });
        expect(invoiceProblem(invoice({ sats: 5, description: 'm', created: made, expiry: 300 }), 5, 'm', NOW))
            .toStrictEqual({ problem: 'has expired' });
        expect(invoiceProblem(invoice({ sats: 5, description: 'm', created: made, expiry: null }), 5, 'm', NOW))
            .toStrictEqual({ expires: new Date((made + 3600) * 1000).toISOString() });
        expect(invoiceProblem(invoice({ sats: 5, description: 'm', created: NOW / 1000 - 3601, expiry: null }), 5, 'm', NOW))
            .toStrictEqual({ problem: 'has expired' });
    });
});

describe('asking the mediator', () => {
    it('sends the invoice key and passes on the mediator\'s reason', async () => {
        const sent: { url: string; init: RequestInit }[] = [];
        let reply = new Response(JSON.stringify({ paymentRequest: 'lnbc1x' }), { status: 200 });
        const source = mediatorInvoices('http://mediator:4235/', 'the-key', (async (url: string, init: RequestInit) => {
            sent.push({ url, init });
            return reply;
        }) as typeof fetch);

        expect(await source.invoice('did:cid:alice', 21, 'thanks')).toBe('lnbc1x');
        expect(sent[0].url).toBe('http://mediator:4235/api/v1/lightning/recipient-invoice');
        expect((sent[0].init.headers as Record<string, string>)['x-archon-invoice-key']).toBe('the-key');
        expect(JSON.parse(String(sent[0].init.body))).toStrictEqual({ did: 'did:cid:alice', amount: 21, memo: 'thanks' });

        reply = new Response(JSON.stringify({ error: 'Invalid service endpoint: private address' }), { status: 400 });
        await expect(source.invoice('did:cid:alice', 21, 'thanks')).rejects.toThrow('Invalid service endpoint: private address');

        reply = new Response('<html>', { status: 502 });
        await expect(source.invoice('did:cid:alice', 21, 'thanks')).rejects.toThrow('the Lightning mediator answered 502');
    });
});
