import { jest } from '@jest/globals';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import { createHash } from 'crypto';
import http from 'http';
import type { AddressInfo } from 'net';
import { createRequire } from 'module';
// An implementation other than the one that signs, so a receipt is shown to
// verify with other people's software.
import { schnorr } from '@noble/secp256k1';
import {
    heraldNostrKey,
    lightningMediator,
    nostrEventId,
    nostrSigner,
    readBolt11,
    readZapRequest,
    zapReceipt,
    RECEIPT_RETRY_DELAYS_MS,
    ZAP_WATCH_MS,
    ZapWatcher,
    type PendingZap,
} from '../../services/herald/server/src/zaps.ts';
import {
    MAX_RELAYS,
    publicLookupWith,
    publicRelayConnector,
    publishToRelays,
    relayDispatcher,
    relayTargets,
    RELAY_MESSAGE_LIMIT,
} from '../../services/herald/server/src/relays.ts';
import { bolt11, fakeRelay, randomSigner, sha256, zapRequest } from './zap-helpers.ts';

function verified(sig: string, id: string, pubkey: string): Promise<boolean> {
    const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'));
    return schnorr.verifyAsync(bytes(sig), bytes(id), bytes(pubkey));
}

let logSpy: any;
let warnSpy: any;

beforeEach(() => {
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
    logSpy.mockRestore();
    warnSpy.mockRestore();
});

const sender = randomSigner();
const herald = randomSigner();
const recipient = randomSigner().pubkey;
const context = { recipient, amount: 21000, receiptPubkey: herald.pubkey };
const goodTags = [
    ['relays', 'wss://relay.example.com', 'wss://other.example.com'],
    ['amount', '21000'],
    ['p', recipient],
    ['e', 'ab'.repeat(32)],
];

function read(event: unknown, overrides: Partial<typeof context> = {}) {
    return readZapRequest(typeof event === 'string' ? event : JSON.stringify(event), { ...context, ...overrides });
}

describe('zap request validation (NIP-57 Appendix D)', () => {
    it('accepts a valid zap request and keeps the usable relays', () => {
        const result = read(zapRequest(sender, goodTags));
        expect(typeof result).toBe('object');
        expect((result as any).relays).toEqual(['wss://relay.example.com/', 'wss://other.example.com/']);
    });

    it('accepts one a tag with an event coordinate and a P tag naming the receipt key', () => {
        const tags = [...goodTags, ['a', `30023:${'cd'.repeat(32)}:post`], ['P', herald.pubkey]];
        expect(typeof read(zapRequest(sender, tags))).toBe('object');
    });

    it('refuses a bad signature, a changed field and a wrong id', () => {
        const event = zapRequest(sender, goodTags);
        const flipped = (event.sig[0] === '0' ? '1' : '0') + event.sig.slice(1);
        expect(read({ ...event, sig: flipped })).toMatch(/signed/);
        expect(read({ ...event, content: 'changed' })).toMatch(/signed/);
        expect(read({ ...event, id: 'ab'.repeat(32) })).toMatch(/signed/);
        expect(read('not json')).toMatch(/JSON/);
    });

    it('refuses another kind', () => {
        expect(read(sender.sign({ kind: 1, created_at: 1, content: '', tags: goodTags }))).toMatch(/kind 9734/);
    });

    it('refuses no tags', () => {
        expect(read(zapRequest(sender, []))).toMatch(/no tags/);
    });

    it('refuses no p tag, two p tags and a p tag for someone else', () => {
        const withoutP = goodTags.filter(tag => tag[0] !== 'p');
        expect(read(zapRequest(sender, withoutP))).toMatch(/exactly one p/);
        expect(read(zapRequest(sender, [...goodTags, ['p', recipient]]))).toMatch(/exactly one p/);
        expect(read(zapRequest(sender, goodTags), { recipient: sender.pubkey })).toMatch(/recipient/);
    });

    it('refuses two e tags', () => {
        expect(read(zapRequest(sender, [...goodTags, ['e', 'cd'.repeat(32)]]))).toMatch(/one e tag/);
    });

    it('refuses two a tags and an a tag that is not an event coordinate', () => {
        const a = ['a', `30023:${'cd'.repeat(32)}:post`];
        expect(read(zapRequest(sender, [...goodTags, a, a]))).toMatch(/one a tag/);
        expect(read(zapRequest(sender, [...goodTags, ['a', 'nonsense']]))).toMatch(/coordinate/);
    });

    it('refuses a P tag other than the receipt key', () => {
        expect(read(zapRequest(sender, [...goodTags, ['P', sender.pubkey]]))).toMatch(/P tag/);
    });

    it('refuses an amount tag other than the amount parameter, and accepts none', () => {
        expect(read(zapRequest(sender, goodTags), { amount: 22000 })).toMatch(/amount/);
        expect(typeof read(zapRequest(sender, goodTags.filter(tag => tag[0] !== 'amount')), { amount: 22000 })).toBe('object');
    });

    it('refuses no relays tag, and one with no usable relay', () => {
        expect(read(zapRequest(sender, goodTags.filter(tag => tag[0] !== 'relays')))).toMatch(/relays tag/);
        expect(read(zapRequest(sender, [...goodTags.filter(tag => tag[0] !== 'relays'), ['relays', 'ws://relay.example.com']]))).toMatch(/no relay/);
    });

    it('refuses a request longer than 4 KB', () => {
        const event = zapRequest(sender, goodTags, {});
        const long = sender.sign({ kind: 9734, created_at: 1, content: 'x'.repeat(4096), tags: goodTags });
        expect(typeof read(event)).toBe('object');
        expect(read(long)).toMatch(/4096 bytes/);
    });
});

describe('BOLT11 fields', () => {
    it('reads the timestamp, expiry, payment hash and description hash', () => {
        const invoice = bolt11({ paymentHash: '11'.repeat(32), descriptionHash: sha256('zap'), timestamp: 1_700_000_000, expiry: 600 });
        expect(readBolt11(invoice)).toEqual({
            timestamp: 1_700_000_000,
            expiry: 600,
            paymentHash: '11'.repeat(32),
            descriptionHash: sha256('zap'),
        });
    });

    it('takes the default expiry of an hour', () => {
        expect(readBolt11(bolt11({ paymentHash: '11'.repeat(32), timestamp: 5 }))?.expiry).toBe(3600);
    });

    it('reads the invoice of the NIP-57 example receipt', () => {
        const example = 'lnbc10u1p3unwfusp5t9r3yymhpfqculx78u027lxspgxcr2n2987mx2j55nnfs95nxnzqpp5jmrh92pfld78spqs78v9euf2385t83uvpwk9ldrlvf6ch7tpascqhp5zvkrmemgth3tufcvflmzjzfvjt023nazlhljz2n9hattj4f8jq8qxqyjw5qcqpjrzjqtc4fc44feggv7065fqe5m4ytjarg3repr5j9el35xhmtfexc42yczarjuqqfzqqqqqqqqlgqqqqqqgq9q9qxpqysgq079nkq507a5tw7xgttmj4u990j7wfggtrasah5gd4ywfr2pjcn29383tphp4t48gquelz9z78p4cq7ml3nrrphw5w6eckhjwmhezhnqpy6gyf0';
        const fields = readBolt11(example);
        expect(fields?.timestamp).toBe(1674164540);
        expect(fields?.paymentHash).toMatch(/^[0-9a-f]{64}$/);
        expect(fields?.descriptionHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('refuses what is not an invoice', () => {
        expect(readBolt11('hello')).toBeNull();
        expect(readBolt11('lnbc1qqqq')).toBeNull();
    });
});

function pending(overrides: Partial<PendingZap> = {}): PendingZap {
    const event = zapRequest(sender, [...goodTags, ['k', '1']]);
    const request = JSON.stringify(event);
    return {
        did: 'did:cid:alice',
        paymentHash: '22'.repeat(32),
        request,
        event,
        relays: ['wss://relay.example.com/'],
        bolt11: bolt11({ paymentHash: '22'.repeat(32), descriptionHash: sha256(request), timestamp: 1_700_000_000 }),
        expiresAt: Date.now() + 60_000,
        ...overrides,
    };
}

describe('zap receipt (NIP-57 Appendix E)', () => {
    it('carries the recipient, sender, copied tags, invoice, description and preimage, signed by Herald', async () => {
        const zap = pending();
        const receipt = zapReceipt(herald, zap, 1_700_000_100, '33'.repeat(32));

        expect(receipt.kind).toBe(9735);
        expect(receipt.pubkey).toBe(herald.pubkey);
        expect(receipt.created_at).toBe(1_700_000_100);
        expect(receipt.content).toBe('');
        expect(receipt.tags).toEqual([
            ['p', recipient],
            ['P', sender.pubkey],
            ['e', 'ab'.repeat(32)],
            ['k', '1'],
            ['bolt11', zap.bolt11],
            ['description', zap.request],
            ['preimage', '33'.repeat(32)],
        ]);
        expect(receipt.id).toBe(nostrEventId(receipt));
        expect(await verified(receipt.sig, receipt.id, receipt.pubkey)).toBe(true);
    });
});

describe('zap watcher', () => {
    function mediator(state: any) {
        return {
            published: jest.fn<any>(async () => true),
            payment: jest.fn<any>(async () => state),
            invoice: jest.fn<any>(async () => ({})),
        };
    }

    const taken = async (_receipt: any, relays: string[]) => relays.map(relay => ({ relay, ok: true }));

    it('publishes one receipt for a paid zap and forgets it', async () => {
        const publish = jest.fn<any>(taken);
        const watcher = new ZapWatcher({ mediator: mediator({ paid: true, preimage: '44'.repeat(32) }), signer: herald, publish, now: () => 1_700_000_050_000 });
        const zap = pending({ expiresAt: 1_700_000_060_000 });
        watcher.add(zap);

        await watcher.poll();
        await watcher.poll();

        expect(publish).toHaveBeenCalledTimes(1);
        const [receipt, relays] = publish.mock.calls[0] as any[];
        expect(relays).toEqual(['wss://relay.example.com/']);
        expect(receipt.created_at).toBe(1_700_000_050);
        expect(receipt.tags).toContainEqual(['preimage', '44'.repeat(32)]);
        expect(await verified(receipt.sig, receipt.id, herald.pubkey)).toBe(true);
        expect(watcher.size).toBe(0);
        expect(watcher.retrying).toBe(0);
    });

    it('keeps an unpaid zap and one the mediator does not answer for', async () => {
        const publish = jest.fn<any>(async () => []);
        const unpaid = new ZapWatcher({ mediator: mediator({ paid: false }), signer: herald, publish });
        unpaid.add(pending());
        await unpaid.poll();
        expect(unpaid.size).toBe(1);

        const failing = mediator(null);
        failing.payment.mockRejectedValue(new Error('down'));
        const unanswered = new ZapWatcher({ mediator: failing, signer: herald, publish });
        unanswered.add(pending());
        await unanswered.poll();
        expect(unanswered.size).toBe(1);
        expect(publish).not.toHaveBeenCalled();
    });

    it('drops an expired zap while checks of other zaps are still running', async () => {
        let now = 1_000_000;
        let release: () => void = () => {};
        const held = new Promise<void>(resolve => { release = resolve; });
        const slow = mediator({ paid: false });
        slow.payment.mockImplementation(async () => { await held; return { paid: false }; });
        const watcher = new ZapWatcher({ mediator: slow, signer: herald, publish: async () => [], now: () => now });
        for (let i = 0; i < 40; i++) {
            watcher.add(pending({ paymentHash: i.toString(16).padStart(64, '0'), expiresAt: 9_000_000 }));
        }
        const expiring = pending({ paymentHash: 'f'.repeat(64), expiresAt: 1_000_500 });
        watcher.add(expiring);

        now = 1_000_500;
        const pass = watcher.poll();
        await new Promise(resolve => setImmediate(resolve));

        expect(watcher.has(expiring.paymentHash)).toBe(false);
        release();
        await pass;
    });

    it('drops a zap at its invoice expiry without asking the mediator', async () => {
        let now = 1_000_000;
        const paid = mediator({ paid: true });
        const watcher = new ZapWatcher({ mediator: paid, signer: herald, publish: async () => [], now: () => now });
        watcher.add(pending({ expiresAt: 1_000_500 }));

        now = 1_000_500;
        await watcher.poll();

        expect(watcher.size).toBe(0);
        expect(paid.payment).not.toHaveBeenCalled();
    });

    it('watches a zap for at most ten minutes after its invoice is issued', async () => {
        let now = 1_000_000;
        const unpaid = mediator({ paid: false });
        const watcher = new ZapWatcher({ mediator: unpaid, signer: herald, publish: taken, now: () => now });
        // An invoice that expires in an hour.
        watcher.add(pending({ expiresAt: now + 3_600_000 }));

        now += ZAP_WATCH_MS - 1;
        await watcher.poll();
        expect(watcher.size).toBe(1);

        now += 1;
        await watcher.poll();
        expect(watcher.size).toBe(0);
        expect(ZAP_WATCH_MS).toBe(10 * 60 * 1000);
    });

    it('sends the same receipt again to the relays that did not take it', async () => {
        let now = 1_700_000_000_000;
        let down = true;
        const publish = jest.fn<any>(async (_receipt: any, relays: string[]) =>
            relays.map(relay => ({ relay, ok: relay === 'wss://up.example.com/' || !down })));
        const watcher = new ZapWatcher({ mediator: mediator({ paid: true }), signer: herald, publish, now: () => now });
        watcher.add(pending({ relays: ['wss://up.example.com/', 'wss://down.example.com/'], expiresAt: now + 60_000 }));

        await watcher.poll();
        expect(watcher.retrying).toBe(1);

        now += RECEIPT_RETRY_DELAYS_MS[0] - 1;
        await watcher.poll();
        expect(publish).toHaveBeenCalledTimes(1);

        down = false;
        now += 1;
        await watcher.poll();

        expect(publish).toHaveBeenCalledTimes(2);
        const [first] = publish.mock.calls[0] as any[];
        const [second, relays] = publish.mock.calls[1] as any[];
        expect(relays).toEqual(['wss://down.example.com/']);
        expect(second.id).toBe(first.id);
        expect(second).toEqual(first);
        expect(watcher.retrying).toBe(0);
    });

    it('gives up on a receipt after the last retry', async () => {
        let now = 1_700_000_000_000;
        const publish = jest.fn<any>(async () => { throw new Error('offline'); });
        const watcher = new ZapWatcher({ mediator: mediator({ paid: true }), signer: herald, publish, now: () => now });
        watcher.add(pending({ expiresAt: now + 60_000 }));

        await watcher.poll();
        for (const delay of RECEIPT_RETRY_DELAYS_MS) {
            now += delay;
            await watcher.poll();
        }
        expect(publish).toHaveBeenCalledTimes(1 + RECEIPT_RETRY_DELAYS_MS.length);
        expect(watcher.retrying).toBe(0);

        now += 24 * 60 * 60 * 1000;
        await watcher.poll();
        expect(publish).toHaveBeenCalledTimes(1 + RECEIPT_RETRY_DELAYS_MS.length);
    });

    it('counts receipts waiting to be sent against the bound', async () => {
        const watcher = new ZapWatcher({ mediator: mediator({ paid: true }), signer: herald, publish: async () => [], maxPending: 1 });
        watcher.add(pending({ paymentHash: 'a' }));
        await watcher.poll();

        expect(watcher.size).toBe(0);
        expect(watcher.retrying).toBe(1);
        expect(watcher.add(pending({ paymentHash: 'b' }))).toBe(false);
    });

    it('keeps at most maxPending zaps', () => {
        const watcher = new ZapWatcher({ mediator: mediator({ paid: false }), signer: herald, publish: async () => [], maxPending: 2 });
        expect(watcher.add(pending({ paymentHash: 'a' }))).toBe(true);
        expect(watcher.add(pending({ paymentHash: 'b' }))).toBe(true);
        expect(watcher.full).toBe(true);
        expect(watcher.add(pending({ paymentHash: 'c' }))).toBe(false);
        expect(watcher.size).toBe(2);
    });

    it('sends the receipt to a relay', async () => {
        const relay = await fakeRelay();
        try {
            const connect = (url: string) => new WebSocket(`${relay.url}/?relay=${encodeURIComponent(url)}`) as any;
            const publish = (receipt: any, relays: string[]) => publishToRelays(receipt, relays, { connect, timeoutMs: 5000 });
            const watcher = new ZapWatcher({ mediator: mediator({ paid: true }), signer: herald, publish });
            watcher.add(pending({ relays: ['wss://relay.example.com/', 'wss://other.example.com/'] }));

            await watcher.poll();

            expect(relay.events.map(event => event.path).sort()).toEqual([
                `/?relay=${encodeURIComponent('wss://other.example.com/')}`,
                `/?relay=${encodeURIComponent('wss://relay.example.com/')}`,
            ]);
            const [type, receipt] = relay.events[0].message as [string, any];
            expect(type).toBe('EVENT');
            expect(receipt.kind).toBe(9735);
            expect(await verified(receipt.sig, receipt.id, herald.pubkey)).toBe(true);
        }
        finally {
            await relay.close();
        }
    });
});

describe('lightning mediator client', () => {
    it('asks the mediator\'s public route for an invoice committed to the description', async () => {
        const doFetch = jest.fn<any>(async () => ({ ok: true, status: 200, json: async () => ({ paymentRequest: 'lnbc1', paymentHash: 'h' }) }));
        const client = lightningMediator('http://mediator:4235', 'invoice-key', doFetch as any);

        expect(await client.invoice('did:cid:alice', 21, '{"kind": 9734}')).toEqual({ paymentRequest: 'lnbc1', paymentHash: 'h' });

        const url = new URL((doFetch.mock.calls[0] as any[])[0]);
        expect(url.origin + url.pathname).toBe('http://mediator:4235/invoice/did%3Acid%3Aalice');
        expect(url.searchParams.get('amount')).toBe('21');
        expect(url.searchParams.get('description')).toBe('{"kind": 9734}');
    });


    it('sends the invoice key, never the admin key, and reads the answers', async () => {
        const doFetch = jest.fn<any>(async (url: string) => ({
            ok: true,
            status: 200,
            json: async () => url.endsWith('/recipient') ? { published: true } : { paid: true, preimage: '55'.repeat(32) },
        }));
        const client = lightningMediator('http://mediator:4235/', 'invoice-key', doFetch as any);

        expect(await client.published('did:cid:alice')).toBe(true);
        expect(await client.payment('did:cid:alice', '22'.repeat(32))).toEqual({ paid: true, preimage: '55'.repeat(32) });

        const [url, init] = doFetch.mock.calls[0] as any[];
        expect(url).toBe('http://mediator:4235/api/v1/lightning/recipient');
        expect(init.headers).toEqual({ 'Content-Type': 'application/json', 'X-Archon-Invoice-Key': 'invoice-key' });
        expect(JSON.parse((doFetch.mock.calls[1] as any[])[1].body)).toEqual({ did: 'did:cid:alice', paymentHash: '22'.repeat(32) });
    });

    it('judges payment only by paid', async () => {
        const doFetch = jest.fn<any>(async () => ({ ok: true, status: 200, json: async () => ({ paid: false, preimage: '55'.repeat(32) }) }));
        expect(await lightningMediator('http://m', 'k', doFetch as any).payment('did:cid:a', 'h')).toEqual({ paid: false });
    });

    it('answers null for an unknown payment', async () => {
        const doFetch = jest.fn<any>(async () => ({ ok: false, status: 404, json: async () => ({}) }));
        expect(await lightningMediator('http://m', 'k', doFetch as any).payment('did:cid:a', 'h')).toBeNull();
    });
});

describe('relay writer', () => {
    it('takes only public wss relays, each once, at most eight', () => {
        const many = Array.from({ length: 12 }, (_, i) => `wss://relay${i}.example.com`);
        expect(relayTargets([
            'ws://plain.example.com',
            'https://relay.example.com',
            'wss://127.0.0.1',
            'wss://10.1.2.3:7777',
            'wss://[::1]',
            'wss://localhost',
            'wss://user:pass@relay.example.com',
            'not a url',
            'wss://relay.example.com',
            'wss://relay.example.com/',
        ])).toEqual(['wss://relay.example.com/']);
        expect(relayTargets(many)).toHaveLength(MAX_RELAYS);
    });

    it('sends only to the relays it takes', async () => {
        const connect = jest.fn<any>(() => { throw new Error('refused'); });
        const results = await publishToRelays({ id: 'x' }, ['ws://plain.example.com', 'wss://10.0.0.1', 'wss://relay.example.com'], { connect });
        expect(connect).toHaveBeenCalledTimes(1);
        expect(connect).toHaveBeenCalledWith('wss://relay.example.com/');
        expect(results).toEqual([{ relay: 'wss://relay.example.com/', ok: false, message: 'refused' }]);
    });

    it('refuses a ws relay and a private address literal before connecting', () => {
        const connect = publicRelayConnector(async () => { throw new Error('not looked up'); });
        expect(() => connect('ws://relay.example.com')).toThrow(/non-public/);
        expect(() => connect('wss://192.168.1.10')).toThrow(/non-public/);
        expect(() => connect('wss://[fd00::1]')).toThrow(/non-public/);
    });

    it('does not read a relay message larger than the limit', async () => {
        // Herald's own undici, which the dispatcher belongs to.
        const { WebSocket: HeraldWebSocket } = createRequire(new URL('../../services/herald/server/src/relays.ts', import.meta.url))('undici');
        const server = http.createServer();
        const sockets: any[] = [];
        server.on('upgrade', (req, socket) => {
            sockets.push(socket);
            const accept = createHash('sha1')
                .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
                .digest('base64');
            socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
            const payload = Buffer.alloc(RELAY_MESSAGE_LIMIT + 1, 0x61);
            const header = Buffer.alloc(10);
            header[0] = 0x81;
            header[1] = 127;
            header.writeBigUInt64BE(BigInt(payload.length), 2);
            socket.on('error', () => {});
            socket.write(Buffer.concat([header, payload]));
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address() as AddressInfo;
        try {
            const socket = new HeraldWebSocket(`ws://127.0.0.1:${port}/`, { dispatcher: relayDispatcher() });
            const outcome = await new Promise<string>(resolve => {
                socket.addEventListener('message', () => resolve('message'));
                socket.addEventListener('error', () => resolve('error'));
                socket.addEventListener('close', () => resolve('error'));
                setTimeout(() => resolve('timeout'), 3000);
            });
            expect(outcome).toBe('error');
            socket.close();
        }
        finally {
            sockets.forEach(socket => socket.destroy());
            await new Promise(resolve => server.close(resolve));
        }
    });

    it('refuses a hostname that resolves to a private address', async () => {
        const resolve = jest.fn<any>(async () => [{ address: '10.0.0.5', family: 4 }]);
        const results = await publishToRelays({ id: 'x' }, ['wss://relay.example.com'], { connect: publicRelayConnector(resolve), timeoutMs: 5000 });
        expect(resolve).toHaveBeenCalledWith('relay.example.com');
        // Refused at the lookup, not left to time out connecting to 10.0.0.5.
        // undici words the failure differently between releases.
        expect(results[0].relay).toBe('wss://relay.example.com/');
        expect(results[0].ok).toBe(false);
        expect(results[0].message).not.toBe('timed out');
    });

    it('hands the socket only checked public answers, and refuses a mixed answer', async () => {
        const lookup = (answers: { address: string; family: number }[]) => new Promise<any>(resolve => {
            publicLookupWith(async () => answers)('relay.example.com', { all: true } as any, (error: any, address: any) => resolve({ error, address }));
        });

        expect((await lookup([{ address: '93.184.216.34', family: 4 }])).address).toEqual([{ address: '93.184.216.34', family: 4 }]);
        expect((await lookup([{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }])).error?.message).toMatch(/private/);
        expect((await lookup([])).error?.message).toMatch(/private/);
    });
});

describe('Herald Nostr key', () => {
    let ipfs: MemoryClient;
    let keymaster: Keymaster;
    const cipher = new CipherNode();

    beforeAll(async () => {
        ipfs = new MemoryClient();
        await ipfs.start();
    });

    afterAll(async () => {
        await ipfs.stop();
    });

    beforeEach(async () => {
        const gatekeeper = new Gatekeeper({ db: new DbJsonMemory('test'), ipfs, registries: ['local', 'hyperswarm'] });
        keymaster = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher, passphrase: 'passphrase' });
        await keymaster.loadOrCreateWallet();
        await keymaster.createId('herald', { registry: 'local' });
        await keymaster.createId('other', { registry: 'local' });
    });

    it('gives the service identity a Nostr key when it has none, and signs with it', async () => {
        const nsec = await heraldNostrKey(keymaster, 'herald');

        const doc: any = await keymaster.resolveDID('herald');
        expect(nostrSigner(nsec).pubkey).toBe(doc.didDocumentData.nostr.pubkey);
        // The wallet's current identity is not the one given the key.
        const other: any = await keymaster.resolveDID('other');
        expect(other.didDocumentData.nostr).toBeUndefined();
    });

    it('keeps a key the identity already has', async () => {
        const imported = cipher.jwkToNsec(cipher.generateRandomJwk().privateJwk);
        const keys = await keymaster.importNostr(imported, 'herald');
        const addNostr = jest.spyOn(keymaster, 'addNostr');

        const nsec = await heraldNostrKey(keymaster, 'herald');

        expect(addNostr).not.toHaveBeenCalled();
        expect(nsec).toBe(imported);
        expect(nostrSigner(nsec).pubkey).toBe(keys.pubkey);
        const doc: any = await keymaster.resolveDID('herald');
        expect(doc.didDocumentData.nostr.pubkey).toBe(keys.pubkey);
    });
});
