import { jest } from '@jest/globals';
import request from 'supertest';
import { createApp, socksEgress, type AppDeps } from '../../services/mediators/lightning/src/lightning-mediator.ts';
import { LightningPaymentError, LightningUnavailableError, PaymentNotFoundError } from '../../services/mediators/lightning/src/errors.ts';
import { GatekeeperTimeoutError, GatekeeperUnavailableError } from '@didcid/clients/gatekeeper';
import CipherNode from '@didcid/cipher/node';
import type { EcdsaJwkPair, EcdsaJwkPublic } from '@didcid/cipher/types';
import { readFileSync } from 'fs';
import { createHash } from 'crypto';
import { bech32 } from '@scure/base';
import type {
    LightningInvoice,
    LightningMediatorConfig,
    LightningPaymentRecord,
    LightningPaymentResult,
    LightningStore,
    LnbitsPayment,
    LnbitsWallet,
    PendingInvoiceData,
} from '../../services/mediators/lightning/src/types.ts';

// The mediator moves money, and until #909 none of its 17 routes had a test:
// main() built the app, the store and the listener in one function and exported
// nothing. The SSRF guards in #908 could only be verified by reading them.
//
// These drive the routes through createApp with fakes for everything outside:
// no Redis, no LNBits, no gatekeeper, no network.

const ADMIN_KEY = 'test-admin-key';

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

// A BOLT11 invoice with the fields the zap route checks. Its signature is
// zeros: the route reads the invoice, and the wallet that pays it verifies it.
function invoice({ sats, network = 'bc', created = Math.floor(Date.now() / 1000), expiry = 3600, metadata }: {
    sats?: number; network?: string; created?: number; expiry?: number | null; metadata?: string;
}): string {
    const description = metadata === undefined
        ? tagged(13, bech32.toWords(new TextEncoder().encode('zap')))
        : tagged(23, bech32.toWords(createHash('sha256').update(metadata, 'utf8').digest()));
    const data = [
        ...words(created, 7),
        ...tagged(1, bech32.toWords(new Uint8Array(32).fill(7))),
        ...description,
        ...(expiry === null ? [] : tagged(6, words(expiry))),
        ...new Array(104).fill(0),
    ];
    const amount = sats === undefined ? '' : `${sats * 10}n`;

    return bech32.encode(`ln${network}${amount}`, data, false);
}

// What the recipients in these tests return for a zap of 100 sats. A
// Lightning address's invoice commits to the metadata of its LNURL answer.
const ZAP_INVOICE = invoice({ sats: 100 });
const METADATA = '[["text/plain","Zap alice"]]';
const ADDRESS_INVOICE = invoice({ sats: 100, metadata: METADATA });

const vectors = JSON.parse(readFileSync('tests/fixtures/lightning-publication-vectors.json', 'utf-8'));

const cipher = new CipherNode();
const SIGNER = cipher.generateJwk(Buffer.alloc(32, 9));
const STRANGER = cipher.generateJwk(Buffer.alloc(32, 11));

function documentFor(did: string, publicJwk: EcdsaJwkPublic = SIGNER.publicJwk) {
    return {
        didDocument: {
            id: did,
            verificationMethod: [{ id: '#key-1', controller: did, type: 'EcdsaSecp256k1VerificationKey2019', publicKeyJwk: publicJwk }],
            authentication: ['#key-1'],
            assertionMethod: ['#key-1'],
        },
        didDocumentMetadata: {},
    };
}

// The proof a Keymaster sends to publish or unpublish `did`, made here with the
// same construction so that each part of it can be varied.
function proofFor(action: 'publish' | 'unpublish', did: string, invoiceKey?: string, options: {
    created?: string;
    keypair?: EcdsaJwkPair;
    proofPurpose?: string;
    verificationMethod?: string;
} = {}) {
    const config = {
        type: 'DataIntegrityProof',
        cryptosuite: 'archon-ecdsa-secp256k1-jcs-2026',
        created: options.created ?? new Date().toISOString(),
        verificationMethod: options.verificationMethod ?? `${did}#key-1`,
        proofPurpose: options.proofPurpose ?? 'authentication',
    };
    const document = action === 'publish'
        ? { service: 'Lightning', action, did, invoiceKey }
        : { service: 'Lightning', action, did };
    const digests = cipher.hashJSON(config) + cipher.hashJSON(document);
    const digest = cipher.hashMessage(Uint8Array.from(Buffer.from(digests, 'hex')));
    const proofValue = Buffer.from(cipher.signHash(digest, (options.keypair ?? SIGNER).privateJwk), 'hex').toString('base64url');
    return { ...config, proofValue };
}

function publishBody(did: string, invoiceKey: string) {
    return { did, invoiceKey, proof: proofFor('publish', did, invoiceKey) };
}

function unpublishBody(did: string) {
    return { proof: proofFor('unpublish', did) };
}
const INVOICE_KEY = 'test-invoice-key';

class FakeStore implements LightningStore {
    payments = new Map<string, LightningPaymentRecord>();
    pending = new Map<string, PendingInvoiceData>();
    published = new Map<string, string>();
    failWith?: Error;

    private check() {
        if (this.failWith) {
            throw this.failWith;
        }
    }

    async savePayment(record: LightningPaymentRecord) {
        this.check();
        this.payments.set(record.id, record);
    }

    async getPayment(id: string) {
        this.check();
        return this.payments.get(id) ?? null;
    }

    async getPaymentsByDid(did: string) {
        this.check();
        return [...this.payments.values()].filter(p => p.did === did);
    }

    async savePendingInvoice(data: PendingInvoiceData) {
        this.check();
        this.pending.set(data.paymentHash, data);
    }

    async getPendingInvoice(paymentHash: string) {
        this.check();
        return this.pending.get(paymentHash) ?? null;
    }

    async deletePendingInvoice(paymentHash: string) {
        this.check();
        this.pending.delete(paymentHash);
    }

    async savePublishedLightning(did: string, invoiceKey: string) {
        this.check();
        this.published.set(did, invoiceKey);
    }

    async getPublishedLightning(did: string) {
        this.check();
        return this.published.get(did) ?? null;
    }

    async deletePublishedLightning(did: string) {
        this.check();
        this.published.delete(did);
    }

    async disconnect() {}
}

function baseConfig(overrides: Partial<LightningMediatorConfig> = {}): LightningMediatorConfig {
    return {
        port: 4235,
        bindAddress: '127.0.0.1',
        adminApiKey: ADMIN_KEY,
        invoiceApiKey: INVOICE_KEY,
        redisUrl: 'redis://localhost:6379',
        gatekeeperUrl: 'http://gatekeeper:4224',
        clnRestUrl: 'https://cln:3001',
        clnRune: 'test-rune',
        lnbitsUrl: 'http://lnbits:5000',
        publicHost: '',
        drawbridgePublicHost: '',
        drawbridgePort: 4222,
        torProxy: '',
        ...overrides,
    };
}

// The clients normalize LNBits' and CLN's raw fields, and the routes pass what
// they return straight to the caller -- so a fake returning the RAW shape would
// let a test assert a response production can never emit. `satisfies` puts the
// real types back in front of the compiler, which `jest.fn<any>` erases.
const WALLET = { walletId: 'wallet-1', adminKey: 'admin-key', invoiceKey: 'invoice-key' } satisfies LnbitsWallet;
const LNBITS_INVOICE = { paymentRequest: 'lnbc1invoice', paymentHash: 'hash-1' };
const PAYMENT = {
    paymentHash: 'hash-1',
    amount: 21,
    fee: 0,
    memo: 'test',
    time: '2026-01-01T00:00:00.000Z',
    pending: false,
    status: 'success',
} satisfies LnbitsPayment;
const CLN_INVOICE = {
    paymentRequest: 'lnbc1l402',
    paymentHash: 'hash-l402',
    amountSat: 21,
    expiry: 3600,
    label: 'lightning-mediator-test',
} satisfies LightningInvoice;
const CLN_UNPAID = { paid: false, paymentHash: 'hash-l402' } satisfies LightningPaymentResult;

function fakeLnbits() {
    return {
        createWallet: jest.fn<any>().mockResolvedValue(WALLET),
        getBalance: jest.fn<any>().mockResolvedValue(4200),
        createInvoice: jest.fn<any>().mockResolvedValue(LNBITS_INVOICE),
        payInvoice: jest.fn<any>().mockResolvedValue({ paymentHash: 'hash-1' }),
        getPayments: jest.fn<any>().mockResolvedValue([PAYMENT]),
        checkPayment: jest.fn<any>().mockResolvedValue({ paid: true, status: 'success' }),
    };
}

function fakeCln() {
    return {
        createInvoice: jest.fn<any>().mockResolvedValue(CLN_INVOICE),
        checkInvoice: jest.fn<any>().mockResolvedValue(CLN_UNPAID),
    };
}

function build(overrides: Partial<AppDeps> = {}) {
    const store = (overrides.store as FakeStore) ?? new FakeStore();
    const lnbits = (overrides.lnbits as ReturnType<typeof fakeLnbits>) ?? fakeLnbits();
    const cln = (overrides.cln as ReturnType<typeof fakeCln>) ?? fakeCln();
    // An agent document holding SIGNER's key, for any DID.
    const resolveDID = jest.fn<any>(async (did: string) => documentFor(did));

    const deps: AppDeps = {
        config: baseConfig(),
        store,
        getResolver: async () => ({ resolveDID }),
        lnbits,
        cln,
        readiness: async () => ({
            ready: true,
            dependencies: { redis: true, clnConfigured: true, lnbitsConfigured: true },
        }),
        version: { version: '9.9.9', commit: 'abc1234' },
        readTorHostname: async () => {
            throw new Error('no tor hostname');
        },
        probeOnion: jest.fn<any>().mockResolvedValue(undefined),
        ...overrides,
    };

    return { app: createApp(deps), store, lnbits, cln, resolveDID, deps };
}

// Every /api/v1 route sits behind the admin key, so the helper carries it.
function post(app: any, path: string, body?: any) {
    return request(app).post(path).set('x-archon-admin-key', ADMIN_KEY).send(body);
}

function get(app: any, path: string) {
    return request(app).get(path).set('x-archon-admin-key', ADMIN_KEY);
}

function del(app: any, path: string, body?: any) {
    return request(app).delete(path).set('x-archon-admin-key', ADMIN_KEY).send(body);
}

function jsonResponse(body: any, init: ResponseInit = {}) {
    return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
        ...init,
    });
}

afterEach(() => {
    jest.restoreAllMocks();
});

describe('ops routes', () => {
    it('reports readiness with the dependency breakdown', async () => {
        const { app } = build();
        const response = await request(app).get('/ready');

        expect(response.status).toBe(200);
        expect(response.body).toStrictEqual({
            ready: true,
            dependencies: { redis: true, clnConfigured: true, lnbitsConfigured: true },
        });
    });

    it('answers 503 when a dependency is down', async () => {
        const { app } = build({
            readiness: async () => ({
                ready: false,
                dependencies: { redis: false, clnConfigured: true, lnbitsConfigured: true },
            }),
        });

        const response = await request(app).get('/ready');

        // The body still describes what is wrong, so an operator does not have
        // to guess which dependency failed.
        expect(response.status).toBe(503);
        expect(response.body.dependencies.redis).toBe(false);
    });

    it('serves version and metrics without an admin key', async () => {
        const { app } = build();

        const version = await request(app).get('/version');
        expect(version.status).toBe(200);
        expect(version.body).toStrictEqual({ version: '9.9.9', commit: 'abc1234' });

        const metrics = await request(app).get('/metrics');
        expect(metrics.status).toBe(200);
        expect(metrics.text).toContain('lightning_mediator_http_requests_total');
    });
});

describe('admin key enforcement', () => {
    it('lets /lightning/supported through without a key', async () => {
        // Declared before the requireAdminKey middleware on purpose: a client
        // asks whether Lightning exists here before it has any credentials.
        const { app } = build();
        const response = await request(app).get('/api/v1/lightning/supported');

        expect(response.status).toBe(200);
        expect(response.body.supported).toBe(true);
        expect(response.body.mediator).toBe('lightning-mediator');
        expect(response.body).toMatchObject({ clnConfigured: true, lnbitsConfigured: true });

        // The flags describe this node's configuration, so an unconfigured
        // backend has to show as false rather than being reported as present.
        const bare = build({ config: baseConfig({ clnRune: '', lnbitsUrl: '' }) });
        const unconfigured = await request(bare.app).get('/api/v1/lightning/supported');
        expect(unconfigured.body).toMatchObject({ supported: true, clnConfigured: false, lnbitsConfigured: false });
    });

    it('rejects a missing, wrong, or differently-sized key', async () => {
        const { app } = build();

        const missing = await request(app).post('/api/v1/lightning/balance').send({});
        expect(missing.status).toBe(401);
        expect(missing.body.error).toBe('Admin API key required');

        const wrong = await request(app)
            .post('/api/v1/lightning/balance')
            .set('x-archon-admin-key', 'wrong-admin-key')  // same length as ADMIN_KEY
            .send({});
        expect(wrong.status).toBe(401);

        // timingSafeEqual throws on a length mismatch, so a short key must be
        // rejected by the length check rather than crashing into a 500.
        const short = await request(app)
            .post('/api/v1/lightning/balance')
            .set('x-archon-admin-key', 'x')
            .send({});
        expect(short.status).toBe(401);
        expect(short.body.error).toBe('Invalid admin API key');
    });

    it('refuses every protected route when no key is configured', async () => {
        // Fail closed: an unset key must not mean "no authentication required".
        const { app } = build({ config: baseConfig({ adminApiKey: '' }) });

        const response = await request(app)
            .post('/api/v1/lightning/balance')
            .set('x-archon-admin-key', 'anything')
            .send({});

        expect(response.status).toBe(403);
        expect(response.body.error).toBe('Admin API key not configured');
    });
});

describe('LNBits wallet routes', () => {
    it('answers 503 for every LNBits route when LNBits is not configured', async () => {
        const { app } = build({ config: baseConfig({ lnbitsUrl: '' }) });

        for (const path of ['/api/v1/lightning/wallet', '/api/v1/lightning/balance', '/api/v1/lightning/invoice', '/api/v1/lightning/pay', '/api/v1/lightning/payment', '/api/v1/lightning/payments', '/api/v1/lightning/zap']) {
            const response = await post(app, path, {});
            expect([path, response.status]).toStrictEqual([path, 503]);
        }
    });

    it('creates a wallet, defaulting the name', async () => {
        const { app, lnbits } = build();

        const named = await post(app, '/api/v1/lightning/wallet', { name: 'alice' });
        expect(named.status).toBe(200);
        // The normalized shape the client returns, not LNBits' raw id/adminkey/inkey.
        expect(named.body).toStrictEqual(WALLET);

        await post(app, '/api/v1/lightning/wallet', {});

        expect(lnbits.createWallet).toHaveBeenNthCalledWith(1, 'http://lnbits:5000', 'alice');
        expect(lnbits.createWallet).toHaveBeenNthCalledWith(2, 'http://lnbits:5000', 'archon');
    });

    it('returns a balance', async () => {
        const { app, lnbits } = build();
        const response = await post(app, '/api/v1/lightning/balance', { invoiceKey: 'inkey' });

        expect(response.status).toBe(200);
        expect(response.body).toStrictEqual({ balance: 4200 });
        expect(lnbits.getBalance).toHaveBeenCalledWith('http://lnbits:5000', 'inkey');
    });

    it('maps a payment error to 400 and anything else to 502', async () => {
        // The distinction is the contract Drawbridge reads: 400 means the
        // request was wrong, 502 means the upstream wallet failed.
        const lnbits = fakeLnbits();
        lnbits.getBalance.mockRejectedValueOnce(new LightningPaymentError('insufficient funds'));
        const { app } = build({ lnbits });

        const rejected = await post(app, '/api/v1/lightning/balance', { invoiceKey: 'inkey' });
        expect(rejected.status).toBe(400);
        expect(rejected.body.error).toBe('insufficient funds');

        lnbits.getBalance.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
        const upstream = await post(app, '/api/v1/lightning/balance', { invoiceKey: 'inkey' });
        expect(upstream.status).toBe(502);
    });
});

describe('invoice and payment routes', () => {
    it('requires an invoice key and a positive amount', async () => {
        const { app, lnbits } = build();

        // Quoted values matter as much as numeric ones: JSON carries whichever
        // the caller sent, and parseInt used to take the leading digits of
        // anything -- '1.5' as 1, '100abc' as 100 -- so an invoice could be
        // created for a different amount than was asked for, silently.
        const amounts: unknown[] = [0, -5, 1.5, 'abc', '1.5', '100abc', '0', '-5', ' ', '', true, null, {}];

        for (const body of [{}, { invoiceKey: 'inkey' }, ...amounts.map(amount => ({ invoiceKey: 'inkey', amount }))]) {
            const response = await post(app, '/api/v1/lightning/invoice', body);
            expect([JSON.stringify(body), response.status]).toStrictEqual([JSON.stringify(body), 400]);
        }

        expect(lnbits.createInvoice).not.toHaveBeenCalled();
    });

    it('applies the same rule to the zap, L402 and public invoice amounts', async () => {
        // One parser serves them all, so a laxness in it is a laxness everywhere.
        const { app } = build();

        const zap = await post(app, '/api/v1/lightning/zap', { adminKey: 'k', did: 'alice@example.com', amount: '100abc' });
        expect(zap.status).toBe(400);

        const l402 = await post(app, '/api/v1/l402/invoice', { amountSat: '1.5' });
        expect(l402.status).toBe(400);

        const publicInvoice = await request(app).get(`/invoice/${encodeURIComponent('did:cid:alice')}?amount=100abc`);
        expect(publicInvoice.status).toBe(400);
    });

    it('creates an invoice, coercing a numeric string amount', async () => {
        const { app, lnbits } = build();
        const response = await post(app, '/api/v1/lightning/invoice', { invoiceKey: 'inkey', amount: '100', memo: 'coffee' });

        expect(response.status).toBe(200);
        expect(response.body).toStrictEqual(LNBITS_INVOICE);
        expect(lnbits.createInvoice).toHaveBeenCalledWith('http://lnbits:5000', 'inkey', 100, 'coffee');
    });

    it('requires both credentials before paying', async () => {
        const { app, lnbits } = build();

        expect((await post(app, '/api/v1/lightning/pay', { adminKey: 'k' })).status).toBe(400);
        expect((await post(app, '/api/v1/lightning/pay', { bolt11: 'lnbc1' })).status).toBe(400);
        expect(lnbits.payInvoice).not.toHaveBeenCalled();

        const paid = await post(app, '/api/v1/lightning/pay', { adminKey: 'k', bolt11: 'lnbc1' });
        expect(paid.status).toBe(200);
        expect(lnbits.payInvoice).toHaveBeenCalledWith('http://lnbits:5000', 'k', 'lnbc1');
    });

    it('echoes the payment hash back with the status', async () => {
        const { app } = build();

        expect((await post(app, '/api/v1/lightning/payment', { invoiceKey: 'inkey' })).status).toBe(400);

        const response = await post(app, '/api/v1/lightning/payment', { invoiceKey: 'inkey', paymentHash: 'hash-1' });
        expect(response.status).toBe(200);
        // The route merges the hash the caller asked about into the status.
        expect(response.body).toStrictEqual({ paid: true, status: 'success', paymentHash: 'hash-1' });
    });

    it('lists payments for an admin key', async () => {
        const { app } = build();

        expect((await post(app, '/api/v1/lightning/payments', {})).status).toBe(400);

        const response = await post(app, '/api/v1/lightning/payments', { adminKey: 'k' });
        expect(response.status).toBe(200);
        expect(response.body.payments).toStrictEqual([PAYMENT]);
    });
});

describe('publish routes', () => {
    it('requires a did and an invoice key', async () => {
        const { app, store } = build({ config: baseConfig({ publicHost: 'https://node.example' }) });

        expect((await post(app, '/api/v1/lightning/publish', { did: 'did:cid:alice' })).status).toBe(400);
        expect((await post(app, '/api/v1/lightning/publish', { invoiceKey: 'inkey' })).status).toBe(400);
        expect(store.published.size).toBe(0);
    });

    it('refuses to publish before a public host is known', async () => {
        // Publishing an endpoint nobody can reach is worse than refusing: the
        // DID document would advertise it either way.
        const { app, store } = build();

        const response = await post(app, '/api/v1/lightning/publish', publishBody('did:cid:alice', 'inkey'));

        expect(response.status).toBe(503);
        expect(store.published.size).toBe(0);
    });

    it('prefers the Drawbridge public host, then its own, then the onion', async () => {
        const drawbridge = build({ config: baseConfig({ drawbridgePublicHost: 'https://drawbridge.example', publicHost: 'https://own.example' }) });
        expect((await post(drawbridge.app, '/api/v1/lightning/publish', publishBody('did:cid:a', 'k'))).body.publicHost)
            .toBe('https://drawbridge.example');

        const own = build({ config: baseConfig({ publicHost: 'https://own.example' }) });
        expect((await post(own.app, '/api/v1/lightning/publish', publishBody('did:cid:a', 'k'))).body.publicHost)
            .toBe('https://own.example');

        const onionHost = `${'a'.repeat(56)}.onion`;
        const onion = build({ readTorHostname: async () => `${onionHost}\n`, config: baseConfig({ torProxy: 'tor:9050' }) });
        expect((await post(onion.app, '/api/v1/lightning/publish', publishBody('did:cid:a', 'k'))).body.publicHost)
            .toBe(`http://${onionHost}:4222`);
        expect(onion.deps.probeOnion).toHaveBeenCalledWith(onionHost, 4222, 'tor:9050');
    });

    it('refuses to publish a persisted onion when Tor cannot reach it, then retries', async () => {
        const onionHost = `${'a'.repeat(56)}.onion`;
        const probe = jest.fn<any>().mockRejectedValueOnce(new Error('Tor unavailable'))
            .mockResolvedValue(undefined);
        const { app, store } = build({
            config: baseConfig({ torProxy: 'tor:9050' }),
            readTorHostname: async () => onionHost,
            probeOnion: probe,
        });
        const failed = await post(app, '/api/v1/lightning/publish', publishBody('did:cid:a', 'k'));
        expect(failed.status).toBe(503);
        expect(store.published.size).toBe(0);
        const recovered = await post(app, '/api/v1/lightning/publish', publishBody('did:cid:a', 'k'));
        expect(recovered.body.publicHost).toBe(`http://${onionHost}:4222`);
        expect(probe).toHaveBeenCalledTimes(2);
    });

    it('stores and removes the published invoice key', async () => {
        const { app, store } = build({ config: baseConfig({ publicHost: 'https://node.example' }) });

        await post(app, '/api/v1/lightning/publish', publishBody('did:cid:alice', 'inkey'));
        expect(store.published.get('alice')).toBe('inkey');

        const removed = await del(app, `/api/v1/lightning/publish/${encodeURIComponent('did:cid:alice')}`, unpublishBody('did:cid:alice'));
        expect(removed.status).toBe(200);
        expect(store.published.size).toBe(0);
    });

    it('finds a published wallet by the DID in full or by its suffix', async () => {
        const { app, store } = build({ config: baseConfig({ publicHost: 'https://node.example' }) });
        // Keymaster publishes by the suffix, and Herald asks with the full DID.
        store.published.set('alice', 'inkey');

        const recipient = (did: string) => request(app).post('/api/v1/lightning/recipient')
            .set('X-Archon-Invoice-Key', INVOICE_KEY).send({ did });
        expect((await recipient('did:cid:alice')).body).toStrictEqual({ published: true });

        await post(app, '/api/v1/lightning/publish', publishBody('did:cid:bob', 'bob-inkey'));
        expect(store.published.get('bob')).toBe('bob-inkey');
        expect((await recipient('did:cid:bob')).body).toStrictEqual({ published: true });
    });

    it('answers 500 when the store fails', async () => {
        const store = new FakeStore();
        store.failWith = new Error('redis down');
        const { app } = build({ store, config: baseConfig({ publicHost: 'https://node.example' }) });

        const response = await post(app, '/api/v1/lightning/publish', publishBody('did:cid:alice', 'inkey'));
        expect(response.status).toBe(500);
        expect(response.body.error).toBe('redis down');
    });
});

describe('proof of control of the DID', () => {
    const ALICE = 'did:cid:alice';
    // The store keeps a published wallet under the DID's suffix.
    const STORED = 'alice';
    const publicHost = () => baseConfig({ publicHost: 'https://node.example' });
    const publish = (app: any, body: any) => post(app, '/api/v1/lightning/publish', body);
    const unpublish = (app: any, did: string, body?: any) => del(app, `/api/v1/lightning/publish/${encodeURIComponent(did)}`, body);
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

    it('refuses to publish without a proof', async () => {
        const { app, store } = build({ config: publicHost() });

        const response = await publish(app, { did: ALICE, invoiceKey: 'inkey' });

        expect(response.status).toBe(401);
        expect(response.body.error).toBe('A proof of control of the DID is required');
        expect(store.published.size).toBe(0);
    });

    it('refuses to unpublish without a proof', async () => {
        const { app, store } = build({ config: publicHost() });
        store.published.set(STORED, 'inkey');

        const response = await unpublish(app, ALICE);

        expect(response.status).toBe(401);
        expect(store.published.get(STORED)).toBe('inkey');
    });

    it('publishes under the DID suffix when the proof is by the full DID', async () => {
        const { app, store, resolveDID } = build({ config: publicHost() });
        const did = 'did:cid:bagaaierasuffix';

        const response = await publish(app, { did: 'bagaaierasuffix', invoiceKey: 'inkey', proof: proofFor('publish', did, 'inkey') });

        expect(response.status).toBe(200);
        expect(store.published.get('bagaaierasuffix')).toBe('inkey');
        expect(resolveDID).toHaveBeenCalledWith(did, { confirm: true });
    });

    it('refuses a proof by another DID', async () => {
        const { app, store } = build({ config: publicHost() });
        store.published.set(STORED, 'alice-key');

        const published = await publish(app, { did: ALICE, invoiceKey: 'mallory-key', proof: proofFor('publish', 'did:cid:mallory', 'mallory-key') });
        const unpublished = await unpublish(app, ALICE, { proof: proofFor('unpublish', 'did:cid:mallory') });

        expect(published.status).toBe(403);
        expect(published.body.error).toBe('The proof is not by the DID being published');
        expect(unpublished.status).toBe(403);
        expect(store.published.get(STORED)).toBe('alice-key');
    });

    it('refuses a proof signed by a key the DID does not hold', async () => {
        const { app, store } = build({ config: publicHost() });

        const response = await publish(app, { did: ALICE, invoiceKey: 'inkey', proof: proofFor('publish', ALICE, 'inkey', { keypair: STRANGER }) });

        expect(response.status).toBe(403);
        expect(response.body.error).toBe('The proof signature does not verify');
        expect(store.published.size).toBe(0);
    });

    it('refuses a proof whose key is not an authentication key of the DID', async () => {
        const { app, store, resolveDID } = build({ config: publicHost() });
        const doc = documentFor(ALICE);
        doc.didDocument.authentication = [];
        resolveDID.mockResolvedValue(doc);

        const response = await publish(app, { did: ALICE, invoiceKey: 'inkey', proof: proofFor('publish', ALICE, 'inkey') });

        expect(response.status).toBe(403);
        expect(response.body.error).toBe('The proof key is not an authentication key of the DID');
        expect(store.published.size).toBe(0);
    });

    it('refuses a proof for a deactivated DID', async () => {
        const { app, store, resolveDID } = build({ config: publicHost() });
        resolveDID.mockResolvedValue({ ...documentFor(ALICE), didDocumentMetadata: { deactivated: true } });

        const response = await publish(app, { did: ALICE, invoiceKey: 'inkey', proof: proofFor('publish', ALICE, 'inkey') });

        expect(response.status).toBe(403);
        expect(store.published.size).toBe(0);
    });

    it('refuses a proof for another purpose', async () => {
        const { app, store } = build({ config: publicHost() });

        const response = await publish(app, { did: ALICE, invoiceKey: 'inkey', proof: proofFor('publish', ALICE, 'inkey', { proofPurpose: 'assertionMethod' }) });

        expect(response.status).toBe(403);
        expect(store.published.size).toBe(0);
    });

    it('refuses a proof older or newer than five minutes and accepts one inside them', async () => {
        const { app, store } = build({ config: publicHost() });
        const at = (created: string) => publish(app, { did: ALICE, invoiceKey: 'inkey', proof: proofFor('publish', ALICE, 'inkey', { created }) });

        const expired = await at(minutesAgo(6));
        const future = await at(minutesAgo(-6));
        expect(expired.status).toBe(403);
        expect(expired.body.error).toBe('The proof has expired or is dated in the future');
        expect(future.status).toBe(403);
        expect(store.published.size).toBe(0);

        expect((await at(minutesAgo(4))).status).toBe(200);
        expect((await at(minutesAgo(-1))).status).toBe(200);
    });

    it('refuses a proof made for the other action', async () => {
        const { app, store } = build({ config: publicHost() });
        store.published.set(STORED, 'inkey');

        const published = await publish(app, { did: ALICE, invoiceKey: 'inkey', proof: proofFor('unpublish', ALICE) });
        const unpublished = await unpublish(app, ALICE, { proof: proofFor('publish', ALICE, 'inkey') });

        expect(published.status).toBe(403);
        expect(published.body.error).toBe('The proof signature does not verify');
        expect(unpublished.status).toBe(403);
        expect(store.published.get(STORED)).toBe('inkey');
    });

    it('refuses a proof made for another invoice key', async () => {
        const { app, store } = build({ config: publicHost() });

        const response = await publish(app, { did: ALICE, invoiceKey: 'other-key', proof: proofFor('publish', ALICE, 'inkey') });

        expect(response.status).toBe(403);
        expect(store.published.size).toBe(0);
    });

    it('refuses a proof whose signature is not unpadded base64url', async () => {
        const { app, store } = build({ config: publicHost() });
        const proof = proofFor('publish', ALICE, 'inkey');

        const response = await publish(app, { did: ALICE, invoiceKey: 'inkey', proof: { ...proof, proofValue: `${proof.proofValue}==` } });

        expect(response.status).toBe(403);
        expect(store.published.size).toBe(0);
    });

    it('removes a deactivated DID\'s entry when the request names it, without a proof', async () => {
        const { app, store, resolveDID } = build({ config: publicHost() });
        const did = 'did:cid:bagaaierasuffix';
        resolveDID.mockResolvedValue({ didDocument: {}, didDocumentMetadata: { deactivated: true } });
        store.published.set('bagaaierasuffix', 'inkey');

        const response = await unpublish(app, 'bagaaierasuffix', { deactivated: did });

        expect(response.status).toBe(200);
        expect(store.published.size).toBe(0);
        expect(resolveDID).toHaveBeenCalledWith(did, { confirm: true });
    });

    it('removes a deactivated DID\'s entry with a proof made before it was deactivated', async () => {
        const { app, store, resolveDID } = build({ config: publicHost() });
        resolveDID.mockResolvedValue({ didDocument: {}, didDocumentMetadata: { deactivated: true } });
        store.published.set(STORED, 'inkey');

        const response = await unpublish(app, ALICE, unpublishBody(ALICE));

        expect(response.status).toBe(200);
        expect(store.published.size).toBe(0);
    });

    it('refuses an unpublish that names a live DID as deactivated', async () => {
        const { app, store } = build({ config: publicHost() });
        store.published.set(STORED, 'inkey');

        const response = await unpublish(app, ALICE, { deactivated: ALICE });

        expect(response.status).toBe(401);
        expect(response.body.error).toBe('The DID is not deactivated; a proof of control of the DID is required');
        expect(store.published.get(STORED)).toBe('inkey');
    });

    it('refuses an unpublish that names another DID as deactivated, without resolving it', async () => {
        const { app, store, resolveDID } = build({ config: publicHost() });
        store.published.set(STORED, 'inkey');

        const other = await unpublish(app, ALICE, { deactivated: 'did:cid:mallory' });
        const malformed = await unpublish(app, ALICE, { deactivated: ['did:cid:alice'] });

        expect(other.status).toBe(403);
        expect(other.body.error).toBe('The deactivated DID named is not the DID being unpublished');
        expect(malformed.status).toBe(403);
        expect(resolveDID).not.toHaveBeenCalled();
        expect(store.published.get(STORED)).toBe('inkey');
    });

    it('does not accept a deactivated DID in place of a proof to publish', async () => {
        const { app, store, resolveDID } = build({ config: publicHost() });
        resolveDID.mockResolvedValue({ didDocument: {}, didDocumentMetadata: { deactivated: true } });

        const response = await publish(app, { did: ALICE, invoiceKey: 'inkey', deactivated: ALICE });

        expect(response.status).toBe(401);
        expect(store.published.size).toBe(0);
    });

    it('refuses a request it cannot accept without waiting for the Gatekeeper', async () => {
        const getResolver = jest.fn<any>(() => new Promise(() => {}));
        const { app, store } = build({ config: publicHost(), getResolver });
        store.published.set(STORED, 'inkey');

        const missing = await publish(app, { did: ALICE, invoiceKey: 'inkey' });
        const unproved = await unpublish(app, ALICE);
        const expired = await publish(app, { did: ALICE, invoiceKey: 'inkey', proof: proofFor('publish', ALICE, 'inkey', { created: minutesAgo(6) }) });
        const another = await publish(app, { did: ALICE, invoiceKey: 'inkey', proof: proofFor('publish', 'did:cid:mallory', 'inkey') });

        expect(missing.status).toBe(401);
        expect(unproved.status).toBe(401);
        expect(expired.status).toBe(403);
        expect(another.status).toBe(403);
        expect(getResolver).not.toHaveBeenCalled();
        expect(store.published.get(STORED)).toBe('inkey');
    });

    it.each([
        ['unavailable', new GatekeeperUnavailableError('Gatekeeper unavailable: connect ECONNREFUSED')],
        ['slow', new GatekeeperTimeoutError('Gatekeeper did not respond: timeout of 5000ms exceeded')],
    ])('answers 500 when the Gatekeeper is %s, not a refusal', async (_name, error) => {
        const { app, store, resolveDID } = build({ config: publicHost() });
        resolveDID.mockRejectedValue(error);
        store.published.set(STORED, 'inkey');

        const published = await publish(app, publishBody('did:cid:bob', 'inkey'));
        const unpublished = await unpublish(app, ALICE, unpublishBody(ALICE));
        const deactivated = await unpublish(app, ALICE, { deactivated: ALICE });

        expect(published.status).toBe(500);
        expect(published.body.error).toBe(error.message);
        expect(unpublished.status).toBe(500);
        expect(deactivated.status).toBe(500);
        expect(store.published.get(STORED)).toBe('inkey');
        expect(store.published.has('bob')).toBe(false);
    });

    it('refuses a DID the Gatekeeper does not find', async () => {
        const { app, store, resolveDID } = build({ config: publicHost() });
        resolveDID.mockRejectedValue({ error: 'DID not found' });

        const response = await publish(app, publishBody(ALICE, 'inkey'));

        expect(response.status).toBe(403);
        expect(response.body.error).toBe('The DID could not be resolved');
        expect(store.published.size).toBe(0);
    });

    it.each(vectors.cases as any[])('accepts the $name vector the Keymasters are checked against', async (vector: any) => {
        const { app, store, resolveDID } = build({
            config: publicHost(),
            now: () => Date.parse(vectors.created) + 60_000,
        });
        resolveDID.mockResolvedValue({ didDocument: vectors.didDocument, didDocumentMetadata: {} });
        const key = vectors.did.split(':').pop()!;

        const response = vector.action === 'publish'
            ? await publish(app, { did: key, invoiceKey: vector.invoiceKey, proof: vector.proof })
            : await unpublish(app, key, { proof: vector.proof });

        expect(response.status).toBe(200);
        expect(store.published.has(key)).toBe(vector.action === 'publish');
    });
});

describe('zap to a Lightning Address (LUD-16)', () => {
    const zap = (app: any, body: any) => post(app, '/api/v1/lightning/zap', body);

    it('validates the request before reaching the network', async () => {
        const { app } = build();
        const fetchSpy = jest.spyOn(globalThis, 'fetch');

        expect((await zap(app, { did: 'alice@example.com', amount: 100 })).status).toBe(400);
        expect((await zap(app, { adminKey: 'k', amount: 100 })).status).toBe(400);
        expect((await zap(app, { adminKey: 'k', did: 'alice@example.com', amount: 0 })).status).toBe(400);
        expect((await zap(app, { adminKey: 'k', did: 'alice@example.com' })).status).toBe(400);

        const malformed = await zap(app, { adminKey: 'k', did: '@example.com', amount: 100 });
        expect(malformed.status).toBe(400);
        expect(malformed.body.error).toBe('Invalid Lightning Address format');

        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('resolves the address, follows the callback, and pays the invoice', async () => {
        const { app, lnbits } = build();
        const seen: string[] = [];

        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
            const url = String(input);
            seen.push(url);
            if (url.includes('/.well-known/lnurlp/')) {
                return jsonResponse({ callback: 'https://example.com/lnurlp/callback', minSendable: 1000, maxSendable: 1000000000, metadata: METADATA });
            }
            return jsonResponse({ pr: ADDRESS_INVOICE });
        });

        const response = await zap(app, { adminKey: 'k', did: 'alice@example.com', amount: 100, memo: 'thanks' });

        expect(response.status).toBe(200);
        expect(seen[0]).toBe('https://example.com/.well-known/lnurlp/alice');
        // Amount travels in millisats, and the memo becomes the LUD-12 comment.
        expect(seen[1]).toBe('https://example.com/lnurlp/callback?amount=100000&comment=thanks');
        expect(lnbits.payInvoice).toHaveBeenCalledWith('http://lnbits:5000', 'k', ADDRESS_INVOICE);
    });

    // Both halves of this flow take their target from someone else: the domain
    // comes out of the Lightning Address a caller supplies, and the callback URL
    // is whatever the LNURL response says it is. fetchHttpsOnly refused a
    // non-https hop but was happy to fetch anything on the local network that
    // speaks TLS, so a zap could be aimed at a cloud metadata endpoint (#252).
    it.each([
        '169.254.169.254',
        '127.0.0.1',
        '[::1]',
        '2130706433',
    ])('refuses a Lightning Address at the private target %s', async (host) => {
        const { app } = build();
        const fetchSpy = jest.spyOn(globalThis, 'fetch');

        const response = await zap(app, { adminKey: 'k', did: `alice@${host}`, amount: 100 });

        expect(response.status).toBe(502);
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('refuses a callback URL pointing at a private target', async () => {
        const { app, lnbits } = build();
        const seen: string[] = [];

        // The address resolves to a perfectly ordinary host, which then names a
        // private callback -- the check has to run on the second hop too.
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
            seen.push(String(input));
            return jsonResponse({ callback: 'https://169.254.169.254/latest/meta-data', minSendable: 1000, maxSendable: 1000000000, metadata: METADATA });
        });

        const response = await zap(app, { adminKey: 'k', did: 'alice@example.com', amount: 100 });

        expect(response.status).toBe(502);
        expect(seen).toStrictEqual(['https://example.com/.well-known/lnurlp/alice']);
        expect(lnbits.payInvoice).not.toHaveBeenCalled();
    });

    it('enforces the sendable bounds the remote service declares', async () => {
        const { app, lnbits } = build();
        jest.spyOn(globalThis, 'fetch').mockImplementation(async () =>
            jsonResponse({ callback: 'https://example.com/cb', minSendable: 10000, maxSendable: 100000, metadata: METADATA })
        );

        const low = await zap(app, { adminKey: 'k', did: 'alice@example.com', amount: 5 });
        expect(low.status).toBe(400);
        expect(low.body.error).toBe('Amount too low: minimum 10 sats');

        const high = await zap(app, { adminKey: 'k', did: 'alice@example.com', amount: 1000 });
        expect(high.status).toBe(400);
        expect(high.body.error).toBe('Amount too high: maximum 100 sats');

        expect(lnbits.payInvoice).not.toHaveBeenCalled();
    });

    it('refuses a callback URL that is not https', async () => {
        // The callback comes from the remote response, so it is
        // attacker-influenced -- this is the guard #908 kept.
        const { app, lnbits } = build();
        jest.spyOn(globalThis, 'fetch').mockImplementation(async () =>
            jsonResponse({ callback: 'http://redis:6379/', minSendable: 1000, maxSendable: 1000000000, metadata: METADATA })
        );

        const response = await zap(app, { adminKey: 'k', did: 'alice@example.com', amount: 100 });

        expect(response.status).toBe(400);
        expect(response.body.error).toBe('Invalid callback URL: must use https');
        expect(lnbits.payInvoice).not.toHaveBeenCalled();
    });

    it('re-applies the https rule on every redirect hop', async () => {
        // Checking the scheme once is worthless if a redirect can undo it:
        // fetch follows redirects by default, and 307/308 keep method and body,
        // so an https endpoint answering `307 -> http://redis:6379` would reach
        // the plaintext service the check exists to keep out.
        const { app, lnbits } = build();
        const attempted: string[] = [];

        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
            attempted.push(String(input));
            return new Response(null, { status: 307, headers: { location: 'http://redis:6379/' } });
        });

        const response = await zap(app, { adminKey: 'k', did: 'alice@example.com', amount: 100 });

        expect(response.status).toBe(502);
        expect(response.body.error).toContain('refusing non-https hop to redis:6379');
        // The plaintext hop was never requested.
        expect(attempted).toStrictEqual(['https://example.com/.well-known/lnurlp/alice']);
        expect(lnbits.payInvoice).not.toHaveBeenCalled();
    });

    it('follows an https redirect and resolves a relative location against its hop', async () => {
        const { app } = build();
        const attempted: string[] = [];

        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
            const url = String(input);
            attempted.push(url);
            if (url === 'https://example.com/.well-known/lnurlp/alice') {
                return new Response(null, { status: 301, headers: { location: '/moved/lnurlp' } });
            }
            if (url === 'https://example.com/moved/lnurlp') {
                return jsonResponse({ callback: 'https://example.com/cb', metadata: METADATA });
            }
            return jsonResponse({ pr: ADDRESS_INVOICE });
        });

        const response = await zap(app, { adminKey: 'k', did: 'alice@example.com', amount: 100 });

        expect(response.status).toBe(200);
        expect(attempted[1]).toBe('https://example.com/moved/lnurlp');
    });

    it('gives up rather than following redirects forever', async () => {
        const { app } = build();
        let hops = 0;

        jest.spyOn(globalThis, 'fetch').mockImplementation(async () => {
            hops += 1;
            return new Response(null, { status: 302, headers: { location: `https://example.com/hop-${hops}` } });
        });

        const response = await zap(app, { adminKey: 'k', did: 'alice@example.com', amount: 100 });

        expect(response.status).toBe(502);
        expect(response.body.error).toContain('too many redirects');
        expect(hops).toBe(6); // the initial request plus MAX_LNURL_REDIRECTS
    });

    it('reports an LNURL error document and a missing callback as 502', async () => {
        const { app } = build();

        jest.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ status: 'ERROR', reason: 'no such user' }));
        const errored = await zap(app, { adminKey: 'k', did: 'alice@example.com', amount: 100 });
        expect(errored.status).toBe(502);
        expect(errored.body.error).toContain('no such user');

        jest.restoreAllMocks();
        jest.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ minSendable: 1000 }));
        const noCallback = await zap(app, { adminKey: 'k', did: 'alice@example.com', amount: 100 });
        expect(noCallback.status).toBe(502);
        expect(noCallback.body.error).toBe('No callback URL in Lightning Address response');
    });

    it('reports a missing payment request rather than paying nothing', async () => {
        const { app, lnbits } = build();
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) =>
            String(input).includes('.well-known')
                ? jsonResponse({ callback: 'https://example.com/cb', metadata: METADATA })
                : jsonResponse({ notAnInvoice: true })
        );

        const response = await zap(app, { adminKey: 'k', did: 'alice@example.com', amount: 100 });

        expect(response.status).toBe(502);
        expect(response.body.error).toBe('No payment request returned from Lightning Address');
        expect(lnbits.payInvoice).not.toHaveBeenCalled();
    });

    // Both answers come from a server the Lightning Address names, so the
    // deadline and the size cap apply to each read.
    const LOOKUP = 'https://example.com/.well-known/lnurlp/alice';
    const reads = [
        { read: 'the LNURL lookup', isRead: (url: string) => url === LOOKUP, failure: 'Lightning Address lookup failed', limit: 64 * 1024 },
        { read: 'the invoice request', isRead: (url: string) => url !== LOOKUP, failure: 'Invoice request failed', limit: 16 * 1024 },
    ];

    function answer(url: string) {
        return url === LOOKUP
            ? jsonResponse({ callback: 'https://example.com/cb', minSendable: 1000, maxSendable: 1000000000, metadata: METADATA })
            : jsonResponse({ pr: ADDRESS_INVOICE });
    }

    it.each(reads)('gives up on $read when the server does not answer in time', async ({ isRead, failure }) => {
        const { app, lnbits } = build({ invoiceTimeoutMs: 50 });
        jest.spyOn(globalThis, 'fetch').mockImplementation((input: any, init: any) => {
            const url = String(input);
            if (!isRead(url)) {
                return Promise.resolve(answer(url));
            }
            return new Promise((_resolve, reject) => {
                init.signal.addEventListener('abort', () => reject(init.signal.reason));
            });
        });

        const response = await zap(app, { adminKey: 'k', did: 'alice@example.com', amount: 100 });

        expect(response.status).toBe(504);
        expect(response.body.error).toBe(`${failure}: the server did not answer in time`);
        expect(lnbits.payInvoice).not.toHaveBeenCalled();
    });

    it.each(reads)('gives up on $read when the body stops arriving', async ({ isRead, failure }) => {
        const { app, lnbits } = build({ invoiceTimeoutMs: 50 });
        // The headers arrive and the body never finishes; fetch errors the body
        // when its signal aborts.
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init: any) => {
            const url = String(input);
            if (!isRead(url)) {
                return answer(url);
            }
            const body = new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(new TextEncoder().encode('{"callback":'));
                    init.signal.addEventListener('abort', () => controller.error(init.signal.reason));
                },
            });
            return new Response(body, { status: 200 });
        });

        const response = await zap(app, { adminKey: 'k', did: 'alice@example.com', amount: 100 });

        expect(response.status).toBe(504);
        expect(response.body.error).toBe(`${failure}: the server did not answer in time`);
        expect(lnbits.payInvoice).not.toHaveBeenCalled();
    });

    it.each(reads)('stops reading $read past its size limit', async ({ isRead, failure, limit }) => {
        const { app, lnbits } = build();
        let cancelled = false;
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
            const url = String(input);
            if (!isRead(url)) {
                return answer(url);
            }
            // An endless body: only the cap ends the read.
            const chunk = new Uint8Array(4096).fill(0x20);
            const body = new ReadableStream<Uint8Array>({
                pull(controller) {
                    controller.enqueue(chunk);
                },
                cancel() {
                    cancelled = true;
                },
            });
            return new Response(body, { status: 200 });
        });

        const response = await zap(app, { adminKey: 'k', did: 'alice@example.com', amount: 100 });

        expect(response.status).toBe(502);
        expect(response.body.error).toBe(`${failure}: the answer is larger than ${limit} bytes`);
        expect(cancelled).toBe(true);
        expect(lnbits.payInvoice).not.toHaveBeenCalled();
    });

    it.each(reads)('accepts $read up to its size limit', async ({ isRead, limit }) => {
        const { app, lnbits } = build();
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
            const url = String(input);
            const base = url === LOOKUP
                ? { callback: 'https://example.com/cb', minSendable: 1000, maxSendable: 1000000000, metadata: METADATA }
                : { pr: ADDRESS_INVOICE };
            if (!isRead(url)) {
                return jsonResponse(base);
            }
            const text = JSON.stringify({ ...base, padding: '' });
            const padded = JSON.stringify({ ...base, padding: 'x'.repeat(limit - text.length) });
            expect(Buffer.byteLength(padded)).toBe(limit);
            return new Response(padded, { status: 200 });
        });

        const response = await zap(app, { adminKey: 'k', did: 'alice@example.com', amount: 100 });

        expect(response.status).toBe(200);
        expect(lnbits.payInvoice).toHaveBeenCalledWith('http://lnbits:5000', 'k', ADDRESS_INVOICE);
    });

    it.each(reads)('reports $read answering something that is not JSON', async ({ isRead, failure }) => {
        const { app, lnbits } = build();
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
            const url = String(input);
            return isRead(url) ? new Response('<html>', { status: 200 }) : answer(url);
        });

        const response = await zap(app, { adminKey: 'k', did: 'alice@example.com', amount: 100 });

        expect(response.status).toBe(502);
        expect(response.body.error).toBe(`${failure}: the answer is not a JSON object`);
        expect(lnbits.payInvoice).not.toHaveBeenCalled();
    });
});

describe('zap to a DID', () => {
    const zap = (app: any, body: any) => post(app, '/api/v1/lightning/zap', body);

    function withService(serviceEndpoint: any) {
        const resolveDID = jest.fn<any>().mockResolvedValue({
            didDocument: { service: [{ type: 'Lightning', serviceEndpoint }] },
        });
        return { getResolver: async () => ({ resolveDID }), resolveDID };
    }

    it('404s when the DID publishes no Lightning service', async () => {
        const { app } = build({ getResolver: async () => ({ resolveDID: jest.fn<any>().mockResolvedValue({ didDocument: { service: [{ type: 'DIDCommMessaging' }] } }) }) });

        const response = await zap(app, { adminKey: 'k', did: 'did:cid:bob', amount: 100 });

        expect(response.status).toBe(404);
        expect(response.body.error).toBe('Recipient DID has no Lightning service endpoint');
    });

    it('pays only an invoice for exactly the amount that has not expired', async () => {
        const now = Date.UTC(2026, 11, 30);
        const created = now / 1000;
        const cases: [string, string][] = [
            [invoice({ sats: 1000, created }), 'is not for 100 sats'],
            [invoice({ sats: 99, created }), 'is not for 100 sats'],
            [invoice({ created }), 'is not for 100 sats'],
            [invoice({ sats: 100, created: created - 3600 }), 'has expired'],
            [invoice({ sats: 100, created: created - 3600, expiry: null }), 'has expired'],
            ['lnbc1notaninvoice', 'cannot be read'],
        ];

        for (const [bolt11, problem] of cases) {
            jest.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ paymentRequest: bolt11 }));
            const { getResolver } = withService('https://bob.example/invoice');
            const { app, lnbits } = build({ getResolver, now: () => now });

            const response = await zap(app, { adminKey: 'k', did: 'did:cid:bob', amount: 100 });

            expect(response.status).toBe(502);
            expect(response.body.error).toBe(`The recipient's invoice ${problem}`);
            expect(lnbits.payInvoice).not.toHaveBeenCalled();
        }

        jest.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ paymentRequest: invoice({ sats: 100, created: created - 3599 }) }));
        const { getResolver } = withService('https://bob.example/invoice');
        const { app, lnbits } = build({ getResolver, now: () => now });

        expect((await zap(app, { adminKey: 'k', did: 'did:cid:bob', amount: 100 })).status).toBe(200);
        expect(lnbits.payInvoice).toHaveBeenCalled();
    });

    it('accepts the endpoint as a string or as an object with a uri', async () => {
        jest.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ paymentRequest: ZAP_INVOICE }));

        for (const endpoint of ['https://bob.example/invoice', { uri: 'https://bob.example/invoice' }]) {
            const { getResolver } = withService(endpoint);
            const { app, lnbits } = build({ getResolver });

            const response = await zap(app, { adminKey: 'k', did: 'did:cid:bob', amount: 100 });
            expect(response.status).toBe(200);
            expect(lnbits.payInvoice).toHaveBeenCalledWith('http://lnbits:5000', 'k', ZAP_INVOICE);
        }
    });

    it('requires https for a clearnet endpoint and http for an onion one', async () => {
        const fetchSpy = jest.spyOn(globalThis, 'fetch');

        const clearnet = build(withService('http://bob.example/invoice'));
        const insecure = await zap(clearnet.app, { adminKey: 'k', did: 'did:cid:bob', amount: 100 });
        expect(insecure.status).toBe(400);
        expect(insecure.body.error).toBe('Invalid service endpoint: must use https');

        // Tor already authenticates and encrypts to the onion address, so https
        // there buys nothing and a self-signed certificate would only break it.
        const onion = build(withService('https://bobxyz.onion/invoice'));
        const wrongOnion = await zap(onion.app, { adminKey: 'k', did: 'did:cid:bob', amount: 100 });
        expect(wrongOnion.status).toBe(400);
        expect(wrongOnion.body.error).toBe('Invalid service endpoint: .onion must use http');

        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('passes the amount and memo as query parameters', async () => {
        const seen: string[] = [];
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
            seen.push(String(input));
            return jsonResponse({ paymentRequest: ZAP_INVOICE });
        });

        const { app } = build(withService('https://bob.example/invoice'));
        await zap(app, { adminKey: 'k', did: 'did:cid:bob', amount: 250, memo: 'for the coffee' });

        const url = new URL(seen[0]);
        expect(url.searchParams.get('amount')).toBe('250');
        expect(url.searchParams.get('memo')).toBe('for the coffee');
    });

    it('short-circuits to the internal route when the recipient is on this stack', async () => {
        // Otherwise the request would leave through our own onion service and
        // come straight back, which is slow and can deadlock a single circuit.
        const seen: string[] = [];
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
            seen.push(String(input));
            return jsonResponse({ paymentRequest: ZAP_INVOICE });
        });
        const socksSpy = jest.spyOn(socksEgress, 'fetch');

        const { app } = build({
            ...withService('http://ourhost.onion/invoice/bob'),
            config: baseConfig({ publicHost: 'http://ourhost.onion:4222', torProxy: '127.0.0.1:9050' }),
        });

        const response = await zap(app, { adminKey: 'k', did: 'did:cid:bob', amount: 100 });

        expect(response.status).toBe(200);
        expect(seen[0]).toBe('http://drawbridge:4222/invoice/bob?amount=100');
        // The loopback shortcut is a clearnet request, so it must not be
        // dispatched through Tor.
        expect(socksSpy).not.toHaveBeenCalled();
    });

    it('refuses any other path on this node instead of resolving it against the internal origin', async () => {
        // Resolved against http://drawbridge:4222, `//127.0.0.1:8080/private`
        // names another host on the node's network.
        const fetchSpy = jest.spyOn(globalThis, 'fetch');
        const config = baseConfig({ publicHost: 'https://node.example' });

        for (const endpoint of [
            'https://node.example//127.0.0.1:8080/private',
            'https://node.example/invoice/alice',
            'https://node.example/invoice',
            'https://node.example/api/v1/lightning/zap',
        ]) {
            const { app, lnbits } = build({ ...withService(endpoint), config });
            const response = await zap(app, { adminKey: 'k', did: 'did:cid:bob', amount: 100 });

            expect(response.status).toBe(400);
            expect(response.body.error).toBe('Invalid service endpoint: not the recipient\'s invoice route on this node');
            expect(lnbits.payInvoice).not.toHaveBeenCalled();
        }
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('uses the saved onion only for local invoice routing, without probing Tor', async () => {
        const onion = `${'a'.repeat(56)}.onion`;
        jest.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ paymentRequest: ZAP_INVOICE }));
        const probe = jest.fn<any>().mockRejectedValue(new Error('Tor is down'));
        const { app } = build({
            ...withService(`http://${onion}/invoice/bob`),
            readTorHostname: async () => onion,
            probeOnion: probe,
        });
        const response = await zap(app, { adminKey: 'k', did: 'did:cid:bob', amount: 100 });
        expect(response.status).toBe(200);
        expect(probe).not.toHaveBeenCalled();
    });

    it('sends a genuine onion endpoint through the SOCKS proxy, not the built-in fetch', async () => {
        // socksDispatcher is built on undici >= 7 and Node's own fetch hands it
        // a v6-era handler it rejects in milliseconds -- which reads like an
        // unreachable Tor destination rather than a wiring bug (#916).
        const builtIn = jest.spyOn(globalThis, 'fetch');
        const socksSpy = jest.spyOn(socksEgress, 'fetch').mockImplementation((async () =>
            jsonResponse({ paymentRequest: ZAP_INVOICE })) as any);

        const { app, lnbits } = build({
            ...withService('http://bobxyz.onion/invoice'),
            config: baseConfig({ torProxy: '127.0.0.1:9050' }),
        });

        const response = await zap(app, { adminKey: 'k', did: 'did:cid:bob', amount: 100 });

        expect(response.status).toBe(200);
        expect(socksSpy).toHaveBeenCalled();
        expect(builtIn).not.toHaveBeenCalled();
        expect(lnbits.payInvoice).toHaveBeenCalledWith('http://lnbits:5000', 'k', ZAP_INVOICE);
    });

    it('refuses a redirect from the invoice endpoint instead of following it', async () => {
        // Unlike LNURL, there is no single scheme rule to re-apply here -- the
        // endpoint may legitimately be onion-http -- and an invoice endpoint is
        // a machine API with no reason to redirect.
        jest.spyOn(globalThis, 'fetch').mockImplementation(async () =>
            new Response(null, { status: 307, headers: { location: 'http://redis:6379/' } })
        );

        const { app, lnbits } = build(withService('https://bob.example/invoice'));
        const response = await zap(app, { adminKey: 'k', did: 'did:cid:bob', amount: 100 });

        expect(response.status).toBe(502);
        expect(response.body.error).toContain('redirects are not followed');
        expect(lnbits.payInvoice).not.toHaveBeenCalled();
    });

    it('reports a missing payment request rather than paying nothing', async () => {
        jest.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ nothing: true }));

        const { app, lnbits } = build(withService('https://bob.example/invoice'));
        const response = await zap(app, { adminKey: 'k', did: 'did:cid:bob', amount: 100 });

        expect(response.status).toBe(502);
        expect(response.body.error).toBe('No payment request returned from recipient');
        expect(lnbits.payInvoice).not.toHaveBeenCalled();
    });
});

describe('L402 invoice routes', () => {
    it('requires a positive amount and maps CLN failure to 502', async () => {
        const cln = fakeCln();
        const { app } = build({ cln });

        expect((await post(app, '/api/v1/l402/invoice', { amountSat: 0 })).status).toBe(400);
        expect(cln.createInvoice).not.toHaveBeenCalled();

        const created = await post(app, '/api/v1/l402/invoice', { amountSat: 21, memo: 'access' });
        expect(created.status).toBe(200);
        expect(created.body).toStrictEqual(CLN_INVOICE);
        expect(cln.createInvoice).toHaveBeenCalledWith({ restUrl: 'https://cln:3001', rune: 'test-rune' }, 21, 'access');

        cln.createInvoice.mockRejectedValueOnce(new Error('cln unreachable'));
        const failed = await post(app, '/api/v1/l402/invoice', { amountSat: 21 });
        expect(failed.status).toBe(502);
    });

    it('checks an invoice by payment hash', async () => {
        const cln = fakeCln();
        const { app } = build({ cln });

        expect((await post(app, '/api/v1/l402/check', {})).status).toBe(400);

        const checked = await post(app, '/api/v1/l402/check', { paymentHash: 'hash-l402' });
        expect(checked.status).toBe(200);
        expect(checked.body).toStrictEqual(CLN_UNPAID);

        cln.checkInvoice.mockRejectedValueOnce(new Error('cln unreachable'));
        expect((await post(app, '/api/v1/l402/check', { paymentHash: 'hash-l402' })).status).toBe(502);
    });
});

describe('L402 pending invoice lifecycle', () => {
    const pending = {
        paymentHash: 'hash-1',
        macaroonId: 'mac-1',
        serializedMacaroon: 'AgEE...',
        did: 'did:cid:alice',
        scope: ['read'],
        amountSat: 21,
        expiresAt: 1_800_000_000,
        createdAt: 1_700_000_000,
    };

    it('saves, reads back, and deletes', async () => {
        const { app, store } = build();

        const saved = await post(app, '/api/v1/l402/pending', pending);
        expect(saved.status).toBe(201);
        expect(saved.body).toStrictEqual({ ok: true, paymentHash: 'hash-1' });

        const read = await get(app, '/api/v1/l402/pending/hash-1');
        expect(read.status).toBe(200);
        expect(read.body).toStrictEqual(pending);

        const removed = await del(app, '/api/v1/l402/pending/hash-1');
        expect(removed.status).toBe(200);
        expect(store.pending.size).toBe(0);

        expect((await get(app, '/api/v1/l402/pending/hash-1')).status).toBe(404);
    });

    it('rejects a payload missing any required field', async () => {
        // This record gates paid access, so a partial one must not be stored
        // and later read back as if it were complete.
        const { app, store } = build();

        for (const field of Object.keys(pending)) {
            const partial: any = { ...pending };
            delete partial[field];

            const response = await post(app, '/api/v1/l402/pending', partial);
            expect([field, response.status]).toStrictEqual([field, 400]);
        }

        // Non-positive numerics are rejected on the same path.
        for (const bad of [{ amountSat: 0 }, { expiresAt: -1 }, { createdAt: 'soon' }, { scope: 'read' }, { amountSat: '21.9' }, { expiresAt: '1800000000x' }]) {
            const response = await post(app, '/api/v1/l402/pending', { ...pending, ...bad });
            expect([JSON.stringify(bad), response.status]).toStrictEqual([JSON.stringify(bad), 400]);
        }

        expect(store.pending.size).toBe(0);
    });

    it('coerces the scope entries to strings', async () => {
        const { app, store } = build();

        await post(app, '/api/v1/l402/pending', { ...pending, scope: ['read', 7] });

        expect(store.pending.get('hash-1')?.scope).toStrictEqual(['read', '7']);
    });

    it('answers 500 when the store fails', async () => {
        const store = new FakeStore();
        store.failWith = new Error('redis down');
        const { app } = build({ store });

        expect((await post(app, '/api/v1/l402/pending', pending)).status).toBe(500);
        expect((await get(app, '/api/v1/l402/pending/hash-1')).status).toBe(500);
        expect((await del(app, '/api/v1/l402/pending/hash-1')).status).toBe(500);
    });
});

describe('public invoice endpoint', () => {
    it('needs no admin key -- it is what a payer fetches', async () => {
        const { app, store } = build();
        await store.savePublishedLightning('alice', 'inkey');

        const response = await request(app).get(`/invoice/${encodeURIComponent('did:cid:alice')}?amount=100&memo=tip`);

        expect(response.status).toBe(200);
        expect(response.body.paymentRequest).toBe('lnbc1invoice');
    });

    it('requires a positive amount and a published DID', async () => {
        const { app, store } = build();

        const noAmount = await request(app).get(`/invoice/${encodeURIComponent('did:cid:alice')}`);
        expect(noAmount.status).toBe(400);

        const unpublished = await request(app).get(`/invoice/${encodeURIComponent('did:cid:alice')}?amount=100`);
        expect(unpublished.status).toBe(404);
        expect(unpublished.body.error).toBe('DID has not published Lightning');

        await store.savePublishedLightning('alice', 'inkey');
        expect((await request(app).get(`/invoice/${encodeURIComponent('did:cid:alice')}?amount=-1`)).status).toBe(400);
    });

    it('answers 503 when LNBits is not configured', async () => {
        const { app } = build({ config: baseConfig({ lnbitsUrl: '' }) });
        const response = await request(app).get(`/invoice/${encodeURIComponent('did:cid:alice')}?amount=100`);

        expect(response.status).toBe(503);
    });

    it('commits the invoice to a description when one is given', async () => {
        const { app, store, lnbits } = build();
        await store.savePublishedLightning('alice', 'inkey');
        const zapRequest = JSON.stringify({ kind: 9734, content: 'Zap ⚡', tags: [['p', 'ab'], ['amount', '100000']] });

        const response = await request(app)
            .get(`/invoice/${encodeURIComponent('did:cid:alice')}`)
            .query({ amount: 100, description: zapRequest });

        expect(response.status).toBe(200);
        expect(response.body).toStrictEqual(LNBITS_INVOICE);
        expect(lnbits.createInvoice).toHaveBeenCalledWith('http://lnbits:5000', 'inkey', 100, '', zapRequest);
    });

    it('creates a plain memo invoice without a description', async () => {
        const { app, store, lnbits } = build();
        await store.savePublishedLightning('alice', 'inkey');

        const response = await request(app).get(`/invoice/${encodeURIComponent('did:cid:alice')}?amount=100&memo=tip`);

        expect(response.status).toBe(200);
        expect(lnbits.createInvoice).toHaveBeenCalledWith('http://lnbits:5000', 'inkey', 100, 'tip', undefined);
    });

    it('refuses a description that is repeated, empty or too long', async () => {
        const { app, store, lnbits } = build();
        await store.savePublishedLightning('alice', 'inkey');
        const path = `/invoice/${encodeURIComponent('did:cid:alice')}`;

        const repeated = await request(app).get(`${path}?amount=100&description=a&description=b`);
        expect(repeated.status).toBe(400);
        const empty = await request(app).get(`${path}?amount=100&description=`);
        expect(empty.status).toBe(400);
        const tooLong = await request(app).get(path).query({ amount: 100, description: 'a'.repeat(4097) });
        expect(tooLong.status).toBe(400);
        // The limit counts UTF-8 bytes, not characters: these are 8,065
        // characters and 8,193 bytes.
        const tooManyBytes = await request(app).get(path).query({ amount: 100, description: 'a'.repeat(3902) + '€'.repeat(65) });
        expect(tooManyBytes.status).toBe(400);
        expect(lnbits.createInvoice).not.toHaveBeenCalled();

        const atLimit = await request(app).get(path).query({ amount: 100, description: 'a'.repeat(3901) + '€'.repeat(65) });
        expect(atLimit.status).toBe(200);
        // Every byte percent-encoded still fits within Node's 16 KB of headers.
        const encodedAtLimit = await request(app).get(path).query({ amount: 100, description: 'a' + '€'.repeat(1365) });
        expect(encodedAtLimit.status).toBe(200);
    });
});

describe('recipients on this node, for internal clients', () => {
    const HASH = 'a'.repeat(64);

    function ask(app: any, path: string, payload: any, key = INVOICE_KEY) {
        return request(app).post(path).set('x-archon-invoice-key', key).send(payload);
    }

    it.each(['/api/v1/lightning/recipient', '/api/v1/lightning/recipient-payment'])('%s takes the invoice key, and not the admin key', async (path) => {
        // Drawbridge adds the admin key to every public request it passes on
        // under /api/v1/lightning, so the admin key would make this public.
        const { app, store } = build();
        await store.savePublishedLightning('alice', 'inkey');
        const body = { did: 'did:cid:alice', paymentHash: HASH };

        expect((await request(app).post(path).send(body)).status).toBe(401);
        expect((await ask(app, path, body, 'wrong-key')).status).toBe(401);
        expect((await ask(app, path, body, ADMIN_KEY)).status).toBe(401);
        expect((await post(app, path, body)).status).toBe(401);
        expect((await ask(app, path, body)).status).toBe(200);
    });

    it('reports whether a DID has published Lightning here', async () => {
        const { app, store } = build();
        await store.savePublishedLightning('alice', 'inkey');
        const path = '/api/v1/lightning/recipient';

        expect((await ask(app, path, { did: 'did:cid:alice' })).body).toStrictEqual({ published: true });
        expect((await ask(app, path, { did: 'did:cid:bob' })).body).toStrictEqual({ published: false });
        expect((await ask(app, path, { did: 'bob@example.com' })).status).toBe(400);
        expect((await ask(app, path, {})).status).toBe(400);
    });

    it('reports a paid invoice with its preimage, using the DID\'s own key', async () => {
        const lnbits = fakeLnbits();
        lnbits.checkPayment.mockResolvedValue({ paid: true, status: 'success', preimage: 'p1' });
        const { app, store } = build({ lnbits });
        await store.savePublishedLightning('alice', 'alice-inkey');

        const response = await ask(app, '/api/v1/lightning/recipient-payment', { did: 'did:cid:alice', paymentHash: 'A'.repeat(64) });

        expect(response.status).toBe(200);
        expect(response.body).toStrictEqual({ paid: true, preimage: 'p1' });
        expect(lnbits.checkPayment).toHaveBeenCalledWith('http://lnbits:5000', 'alice-inkey', 'a'.repeat(64));
    });

    it('reports an unpaid invoice without the preimage LNbits gives for it', async () => {
        const lnbits = fakeLnbits();
        lnbits.checkPayment.mockResolvedValue({ paid: false, status: 'pending', preimage: 'p1' });
        const { app, store } = build({ lnbits });
        await store.savePublishedLightning('alice', 'inkey');

        const response = await ask(app, '/api/v1/lightning/recipient-payment', { did: 'did:cid:alice', paymentHash: HASH });

        expect(response.status).toBe(200);
        expect(response.body).toStrictEqual({ paid: false });
    });

    it('answers 404 for a DID not published here, and for a payment its wallet does not hold', async () => {
        const lnbits = fakeLnbits();
        const { app, store } = build({ lnbits });
        const path = '/api/v1/lightning/recipient-payment';

        const unknown = await ask(app, path, { did: 'did:cid:bob', paymentHash: HASH });
        expect(unknown.status).toBe(404);
        expect(unknown.body.error).toBe('DID has not published Lightning');
        expect(lnbits.checkPayment).not.toHaveBeenCalled();

        await store.savePublishedLightning('alice', 'inkey');
        lnbits.checkPayment.mockRejectedValueOnce(new PaymentNotFoundError('Payment does not exist.'));
        const missing = await ask(app, path, { did: 'did:cid:alice', paymentHash: HASH });
        expect(missing.status).toBe(404);
        expect(missing.body.error).toBe('Payment not found');

        lnbits.checkPayment.mockRejectedValueOnce(new LightningUnavailableError('down'));
        expect((await ask(app, path, { did: 'did:cid:alice', paymentHash: HASH })).status).toBe(502);
    });

    it('refuses a payment hash that is not 64 hexadecimal characters', async () => {
        const { app, store, lnbits } = build();
        await store.savePublishedLightning('alice', 'inkey');
        const path = '/api/v1/lightning/recipient-payment';

        for (const paymentHash of [undefined, '', 'a'.repeat(63), 'g'.repeat(64), `${'a'.repeat(64)}/x`, 64]) {
            expect((await ask(app, path, { did: 'did:cid:alice', paymentHash })).status).toBe(400);
        }
        expect((await ask(app, path, { did: 'alice', paymentHash: HASH })).status).toBe(400);
        expect(lnbits.checkPayment).not.toHaveBeenCalled();
    });

    it('answers 503 when LNBits is not configured', async () => {
        const { app } = build({ config: baseConfig({ lnbitsUrl: '' }) });

        expect((await ask(app, '/api/v1/lightning/recipient', { did: 'did:cid:alice' })).status).toBe(503);
        expect((await ask(app, '/api/v1/lightning/recipient-payment', { did: 'did:cid:alice', paymentHash: HASH })).status).toBe(503);
    });
});

describe('invoice for a DID, without paying', () => {
    const path = '/api/v1/lightning/recipient-invoice';
    const body = { did: 'did:cid:bob', amount: 100, memo: 'thanks' };

    function withService(serviceEndpoint: any) {
        const resolveDID = jest.fn<any>().mockResolvedValue({
            didDocument: { service: [{ type: 'Lightning', serviceEndpoint }] },
        });
        return { getResolver: async () => ({ resolveDID }) };
    }

    function ask(app: any, payload: any = body, key = INVOICE_KEY) {
        return request(app).post(path).set('x-archon-invoice-key', key).send(payload);
    }

    it('returns the invoice and pays nothing', async () => {
        const seen: string[] = [];
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
            seen.push(String(input));
            return jsonResponse({ paymentRequest: 'lnbc1bob' });
        });
        const { app, lnbits } = build(withService('https://bob.example/invoice/bob'));

        const response = await ask(app);

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ paymentRequest: 'lnbc1bob' });
        const url = new URL(seen[0]);
        expect(url.searchParams.get('amount')).toBe('100');
        expect(url.searchParams.get('memo')).toBe('thanks');
        expect(lnbits.payInvoice).not.toHaveBeenCalled();
    });

    it('takes the invoice key, and not the admin key', async () => {
        // Drawbridge adds the admin key to every public request it passes on
        // under /api/v1/lightning, so the admin key would make this public.
        jest.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ paymentRequest: 'lnbc1bob' }));
        const { app } = build(withService('https://bob.example/invoice/bob'));

        expect((await request(app).post(path).send(body)).status).toBe(401);
        expect((await ask(app, body, 'wrong-key')).status).toBe(401);
        expect((await ask(app, body, ADMIN_KEY)).status).toBe(401);
        expect((await post(app, path, body)).status).toBe(401);
        expect((await ask(app)).status).toBe(200);
    });

    it('accepts no invoice key when none is configured', async () => {
        const { app } = build({ ...withService('https://bob.example/invoice/bob'), config: baseConfig({ invoiceApiKey: '' }) });

        expect((await ask(app, body, '')).status).toBe(401);
    });

    it('opens no other route with the invoice key', async () => {
        const { app, lnbits } = build(withService('https://bob.example/invoice/bob'));

        const response = await request(app)
            .post('/api/v1/lightning/zap')
            .set('x-archon-invoice-key', INVOICE_KEY)
            .send({ adminKey: 'k', did: 'did:cid:bob', amount: 100 });

        expect(response.status).toBe(401);
        expect(lnbits.payInvoice).not.toHaveBeenCalled();
    });

    it('checks the request before fetching anything', async () => {
        const fetchSpy = jest.spyOn(globalThis, 'fetch');
        const { app } = build(withService('https://bob.example/invoice/bob'));

        expect((await ask(app, { amount: 100 })).status).toBe(400);
        expect((await ask(app, { did: 'bob@example.com', amount: 100 })).status).toBe(400);
        expect((await ask(app, { did: 'did:cid:bob', amount: 1.5 })).status).toBe(400);
        expect((await ask(app, { did: 'did:cid:bob', amount: 100, memo: 7 })).status).toBe(400);
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('fetches a clearnet endpoint through the public-address guard', async () => {
        const inits: any[] = [];
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (_input: any, init: any) => {
            inits.push(init);
            return jsonResponse({ paymentRequest: 'lnbc1bob' });
        });
        const { app } = build(withService('https://bob.example/invoice/bob'));

        await ask(app);

        // fetchPublicHttpsOnce connects through an agent whose lookup refuses
        // private addresses; a plain fetch has no dispatcher.
        expect(inits[0].dispatcher).toBeDefined();
        expect(inits[0].redirect).toBe('manual');
    });

    it('refuses a private address without fetching it', async () => {
        const fetchSpy = jest.spyOn(globalThis, 'fetch');

        for (const endpoint of ['https://127.0.0.1/invoice/bob', 'https://localhost/invoice/bob', 'https://[::1]/invoice/bob', 'https://10.0.0.5/invoice/bob']) {
            const { app } = build(withService(endpoint));
            const response = await ask(app);

            expect(response.status).toBe(400);
            expect(response.body.error).toBe('Invalid service endpoint: private address');
        }
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('refuses a redirect', async () => {
        jest.spyOn(globalThis, 'fetch').mockImplementation(async () =>
            new Response(null, { status: 307, headers: { location: 'http://redis:6379/' } })
        );
        const { app } = build(withService('https://bob.example/invoice/bob'));

        const response = await ask(app);

        expect(response.status).toBe(502);
        expect(response.body.error).toContain('redirects are not followed');
    });

    it('gives up on an endpoint that does not answer in time', async () => {
        jest.spyOn(globalThis, 'fetch').mockImplementation((_input: any, init: any) => new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(init.signal.reason));
        }));
        const { app } = build({ ...withService('https://bob.example/invoice/bob'), invoiceTimeoutMs: 50 });

        const response = await ask(app);

        expect(response.status).toBe(504);
        expect(response.body.error).toBe('Invoice request failed: the endpoint did not answer in time');
    });

    it('stops reading an answer that is too large', async () => {
        const huge = JSON.stringify({ paymentRequest: 'lnbc1bob', padding: 'x'.repeat(64 * 1024) });
        jest.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(huge, { status: 200 }));
        const { app } = build(withService('https://bob.example/invoice/bob'));

        const response = await ask(app);

        expect(response.status).toBe(502);
        expect(response.body.error).toContain('larger than');
    });

    it('reports an answer that is not JSON as no payment request', async () => {
        jest.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('<html>', { status: 200 }));
        const { app } = build(withService('https://bob.example/invoice/bob'));

        const response = await ask(app);

        expect(response.status).toBe(502);
        expect(response.body.error).toBe('No payment request returned from recipient');
    });

    it('refuses a same-host path that is not the recipient\'s invoice route', async () => {
        const fetchSpy = jest.spyOn(globalThis, 'fetch');
        const { app } = build({
            ...withService('https://node.example//127.0.0.1:8080/private'),
            config: baseConfig({ publicHost: 'https://node.example' }),
        });

        const response = await ask(app);

        expect(response.status).toBe(400);
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('refuses an endpoint that is not an address', async () => {
        const fetchSpy = jest.spyOn(globalThis, 'fetch');
        const { app } = build(withService('not a url'));

        const response = await ask(app);

        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: 'Invalid service endpoint: not an address' });
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('reads the endpoint from an object with a uri', async () => {
        jest.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ paymentRequest: 'lnbc1bob' }));
        const { app } = build(withService({ uri: 'https://bob.example/invoice/bob' }));

        const response = await ask(app);

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ paymentRequest: 'lnbc1bob' });
    });

    it('reports an endpoint that refuses, with its error when it gives one', async () => {
        jest.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ error: 'unknown DID' }, { status: 404, statusText: 'Not Found' }));
        const { app } = build(withService('https://bob.example/invoice/bob'));

        const response = await ask(app);

        expect(response.status).toBe(502);
        expect(response.body).toEqual({ error: 'Invoice request failed: unknown DID' });
    });

    it('reports an endpoint that refuses without a JSON error', async () => {
        jest.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('gone', { status: 410, statusText: 'Gone' }));
        const { app } = build(withService('https://bob.example/invoice/bob'));

        const response = await ask(app);

        expect(response.status).toBe(502);
        expect(response.body).toEqual({ error: 'Invoice request failed: Gone' });
    });

    it('reports an answer with no body as no payment request', async () => {
        jest.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 200 }));
        const { app } = build(withService('https://bob.example/invoice/bob'));

        const response = await ask(app);

        expect(response.status).toBe(502);
        expect(response.body).toEqual({ error: 'No payment request returned from recipient' });
    });

    it('reports an endpoint that cannot be reached', async () => {
        jest.spyOn(globalThis, 'fetch').mockImplementation(async () => {
            throw new Error('getaddrinfo ENOTFOUND bob.example');
        });
        const { app } = build(withService('https://bob.example/invoice/bob'));

        const response = await ask(app);

        expect(response.status).toBe(502);
        expect(response.body).toEqual({ error: 'Invoice request failed: getaddrinfo ENOTFOUND bob.example' });
    });

    it('reports a failure with no message as no answer', async () => {
        jest.spyOn(globalThis, 'fetch').mockImplementation(async () => {
            throw new Error('');
        });
        const { app } = build(withService('https://bob.example/invoice/bob'));

        const response = await ask(app);

        expect(response.status).toBe(502);
        expect(response.body).toEqual({ error: 'Invoice request failed: no answer' });
    });

    it('answers 502 when resolving the DID fails', async () => {
        const resolveDID = jest.fn<any>().mockRejectedValue(new Error('gatekeeper unavailable'));
        const { app } = build({ getResolver: async () => ({ resolveDID }) });

        const response = await ask(app);

        expect(response.status).toBe(502);
        expect(response.body).toEqual({ error: 'gatekeeper unavailable' });
    });

    it('answers 502 with a fixed message when resolving fails without one', async () => {
        const resolveDID = jest.fn<any>().mockRejectedValue(new Error(''));
        const { app } = build({ getResolver: async () => ({ resolveDID }) });

        const response = await ask(app);

        expect(response.status).toBe(502);
        expect(response.body).toEqual({ error: 'Invoice request failed' });
    });
});

describe('LNBits failures', () => {
    // Each LNBits route answers 400 for a refusal the client can act on (a bad
    // invoice, too little money) and 502 when LNBits itself failed.
    const routes: [string, string, (app: any) => any][] = [
        ['createWallet', 'wallet', app => post(app, '/api/v1/lightning/wallet', { name: 'w' })],
        ['getBalance', 'balance', app => post(app, '/api/v1/lightning/balance', { invoiceKey: 'invoice-key' })],
        ['createInvoice', 'invoice', app => post(app, '/api/v1/lightning/invoice', { invoiceKey: 'invoice-key', amount: 21 })],
        ['payInvoice', 'pay', app => post(app, '/api/v1/lightning/pay', { adminKey: 'admin-key', bolt11: 'lnbc1x' })],
        ['checkPayment', 'payment', app => post(app, '/api/v1/lightning/payment', { invoiceKey: 'invoice-key', paymentHash: 'hash-1' })],
        ['getPayments', 'payments', app => post(app, '/api/v1/lightning/payments', { adminKey: 'admin-key' })],
    ];

    it.each(routes)('answers 400 when %s is refused', async (method, _name, send) => {
        const lnbits = fakeLnbits();
        (lnbits as any)[method].mockRejectedValue(new LightningPaymentError('insufficient balance'));
        const { app } = build({ lnbits });

        const response = await send(app);

        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: 'insufficient balance' });
    });

    it.each(routes)('answers 502 when %s fails', async (method, _name, send) => {
        const lnbits = fakeLnbits();
        (lnbits as any)[method].mockRejectedValue(new Error('connect ECONNREFUSED'));
        const { app } = build({ lnbits });

        const response = await send(app);

        expect(response.status).toBe(502);
        expect(response.body).toEqual({ error: 'connect ECONNREFUSED' });
    });

    it.each(routes)('names LNBits when %s fails without a message', async (method, _name, send) => {
        const lnbits = fakeLnbits();
        (lnbits as any)[method].mockRejectedValue(new Error(''));
        const { app } = build({ lnbits });

        const response = await send(app);

        expect(response.status).toBe(502);
        expect(response.body).toEqual({ error: 'LNBits error' });
    });

    it('answers the public invoice route by the kind of failure', async () => {
        const store = new FakeStore();
        store.published.set('bob', 'invoice-key');
        const lnbits = fakeLnbits();
        const { app } = build({ store, lnbits });

        lnbits.createInvoice.mockRejectedValueOnce(new LightningPaymentError('amount out of range'));
        const refused = await request(app).get('/invoice/did:cid:bob?amount=21');
        expect(refused.status).toBe(400);
        expect(refused.body).toEqual({ error: 'amount out of range' });

        lnbits.createInvoice.mockRejectedValueOnce(new Error(''));
        const failed = await request(app).get('/invoice/did:cid:bob?amount=21');
        expect(failed.status).toBe(502);
        expect(failed.body).toEqual({ error: 'Invoice creation failed' });
    });
});

describe('store failures', () => {
    it('answers 500 when unpublishing fails', async () => {
        const store = new FakeStore();
        store.failWith = new Error('redis down');
        const { app } = build({ store });

        const response = await del(app, '/api/v1/lightning/publish/did:cid:bob', unpublishBody('did:cid:bob'));

        expect(response.status).toBe(500);
        expect(response.body).toEqual({ error: 'redis down' });
    });

    it('answers 500 with a fixed message when unpublishing fails without one', async () => {
        const store = new FakeStore();
        store.failWith = new Error('');
        const { app } = build({ store });

        const response = await del(app, '/api/v1/lightning/publish/did:cid:bob', unpublishBody('did:cid:bob'));

        expect(response.status).toBe(500);
        expect(response.body).toEqual({ error: 'Failed to unpublish Lightning' });
    });
});

describe('public host', () => {
    // getPublicHost keeps a configured host after the first request. It reads
    // the onion hostname again on every request, because Tor writes that file
    // after the mediator may already have started.
    it('keeps a configured host and does not read the onion hostname', async () => {
        const readTorHostname = jest.fn<any>().mockResolvedValue('abc.onion\n');
        const { app } = build({ config: baseConfig({ publicHost: 'https://node.example' }), readTorHostname });

        const first = await post(app, '/api/v1/lightning/publish', publishBody('did:cid:bob', 'k'));
        const second = await post(app, '/api/v1/lightning/publish', publishBody('did:cid:carol', 'k'));

        expect(first.body).toEqual({ ok: true, publicHost: 'https://node.example' });
        expect(second.body).toEqual({ ok: true, publicHost: 'https://node.example' });
        expect(readTorHostname).not.toHaveBeenCalled();
    });

    it('reads the onion hostname on each request', async () => {
        const readTorHostname = jest.fn<any>()
            .mockRejectedValueOnce(new Error('ENOENT'))
            .mockResolvedValue('abc.onion\n');
        const { app } = build({ readTorHostname });

        const before = await post(app, '/api/v1/lightning/publish', publishBody('did:cid:bob', 'k'));
        const first = await post(app, '/api/v1/lightning/publish', publishBody('did:cid:bob', 'k'));
        const second = await post(app, '/api/v1/lightning/publish', publishBody('did:cid:carol', 'k'));

        expect(before.status).toBe(503);
        expect(first.body).toEqual({ ok: true, publicHost: 'http://abc.onion:4222' });
        expect(second.body).toEqual({ ok: true, publicHost: 'http://abc.onion:4222' });
        expect(readTorHostname).toHaveBeenCalledTimes(3);
    });
});

describe('zap to a Lightning Address: remote failures', () => {
    const zap = (app: any) => post(app, '/api/v1/lightning/zap', { adminKey: 'k', did: 'alice@example.com', amount: 100 });
    const LNURL = { callback: 'https://example.com/lnurlp/callback', minSendable: 1000, maxSendable: 1000000000, metadata: METADATA };

    // Answers the LNURL lookup with `lookup` and the callback with `invoice`.
    function remote(lookup: () => Response, invoice: () => Response) {
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => (
            String(input).includes('/.well-known/lnurlp/') ? lookup() : invoice()
        ));
    }

    it('reports a lookup the domain refuses', async () => {
        remote(() => new Response('nope', { status: 404, statusText: 'Not Found' }), () => jsonResponse({}));
        const { app, lnbits } = build();

        const response = await zap(app);

        expect(response.status).toBe(502);
        expect(response.body).toEqual({ error: 'Lightning Address lookup failed: Not Found' });
        expect(lnbits.payInvoice).not.toHaveBeenCalled();
    });

    it('reports a redirect with no location', async () => {
        remote(() => new Response(null, { status: 302 }), () => jsonResponse({}));
        const { app } = build();

        const response = await zap(app);

        expect(response.status).toBe(502);
        expect(response.body).toEqual({ error: 'Lightning Address lookup failed: redirect with no location from example.com' });
    });

    it('reports a callback that cannot be reached', async () => {
        remote(() => jsonResponse(LNURL), () => {
            throw new Error('socket hang up');
        });
        const { app } = build();

        const response = await zap(app);

        expect(response.status).toBe(502);
        expect(response.body).toEqual({ error: 'Invoice request failed: socket hang up' });
    });

    it('reports a callback that refuses, with its error when it gives one', async () => {
        remote(() => jsonResponse(LNURL), () => jsonResponse({ error: 'amount not accepted' }, { status: 400, statusText: 'Bad Request' }));
        const { app } = build();

        const response = await zap(app);

        expect(response.status).toBe(502);
        expect(response.body).toEqual({ error: 'Invoice request failed: amount not accepted' });
    });

    it('reports a callback that refuses without a JSON body', async () => {
        remote(() => jsonResponse(LNURL), () => new Response('oops', { status: 500, statusText: 'Internal Server Error' }));
        const { app } = build();

        const response = await zap(app);

        expect(response.status).toBe(502);
        expect(response.body).toEqual({ error: 'Invoice request failed: Internal Server Error' });
    });

    it('reports an LNURL error from the callback', async () => {
        remote(() => jsonResponse(LNURL), () => jsonResponse({ status: 'ERROR', reason: 'wallet offline' }));
        const { app } = build();

        const response = await zap(app);

        expect(response.status).toBe(502);
        expect(response.body).toEqual({ error: 'Invoice error: wallet offline' });
    });

    it('reports an LNURL error from the callback that gives no reason', async () => {
        remote(() => jsonResponse(LNURL), () => jsonResponse({ status: 'ERROR' }));
        const { app } = build();

        const response = await zap(app);

        expect(response.status).toBe(502);
        expect(response.body).toEqual({ error: 'Invoice error: unknown' });
    });

    it('does not pay an invoice that does not commit to the address\'s metadata', async () => {
        const { app, lnbits } = build();

        for (const pr of [ZAP_INVOICE, invoice({ sats: 100, metadata: '[["text/plain","Zap mallory"]]' })]) {
            remote(() => jsonResponse(LNURL), () => jsonResponse({ pr }));
            const response = await zap(app);

            expect(response.status).toBe(502);
            expect(response.body).toEqual({ error: "The recipient's invoice does not commit to the Lightning address's metadata" });
        }
        expect(lnbits.payInvoice).not.toHaveBeenCalled();
    });

    it('refuses a Lightning address answer without metadata', async () => {
        const { callback, minSendable, maxSendable } = LNURL;
        remote(() => jsonResponse({ callback, minSendable, maxSendable }), () => jsonResponse({ pr: ADDRESS_INVOICE }));
        const { app, lnbits } = build();

        const response = await zap(app);

        expect(response.status).toBe(502);
        expect(response.body).toEqual({ error: 'No metadata in Lightning Address response' });
        expect(lnbits.payInvoice).not.toHaveBeenCalled();
    });

    it('does not pay an invoice for more than the zap', async () => {
        remote(() => jsonResponse(LNURL), () => jsonResponse({ pr: invoice({ sats: 100_000, metadata: METADATA }) }));
        const { app, lnbits } = build();

        const response = await zap(app);

        expect(response.status).toBe(502);
        expect(response.body).toEqual({ error: "The recipient's invoice is not for 100 sats" });
        expect(lnbits.payInvoice).not.toHaveBeenCalled();
    });

    it('answers 400 when LNBits refuses the payment, and 502 when it fails', async () => {
        remote(() => jsonResponse(LNURL), () => jsonResponse({ pr: ADDRESS_INVOICE }));
        const lnbits = fakeLnbits();
        const { app } = build({ lnbits });

        lnbits.payInvoice.mockRejectedValueOnce(new LightningPaymentError('insufficient balance'));
        const refused = await zap(app);
        expect(refused.status).toBe(400);
        expect(refused.body).toEqual({ error: 'insufficient balance' });

        lnbits.payInvoice.mockRejectedValueOnce(new Error(''));
        const failed = await zap(app);
        expect(failed.status).toBe(502);
        expect(failed.body).toEqual({ error: 'Lightning zap failed' });
    });
});
