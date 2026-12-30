import express, { type Express } from 'express';
import morgan from 'morgan';
import pino from 'pino';
import { secretFreeLogOptions } from '@didcid/mediator-kit/admin-requests';
import { createHash, timingSafeEqual } from 'crypto';
import { Counter, Gauge, collectDefaultMetrics, register } from 'prom-client';
import { socksDispatcher } from 'fetch-socks';
// Aliased rather than shadowing the global fetch, which the rest of this file
// uses with DOM-typed bodies. socksDispatcher is built on fetch-socks's undici
// (>=7), and Node's built-in fetch hands it a v6-era request handler that it
// rejects with "invalid onRequestStart method" -- surfacing as a bare
// `TypeError: fetch failed` in milliseconds, long before any Tor round trip.
// Anything dispatched through SOCKS must therefore use this fetch. See #916.
import { fetch as socksFetch } from 'undici';

import { decode as decodeBolt11 } from 'light-bolt11-decoder';

import { isPrivateHostname } from '@didcid/common/net';
import { fetchPublicHttpsOnce } from '@didcid/common/net-node';
import type { probeOnion } from '@didcid/common/tor-node';
import { InvoiceRefusedError, LightningPaymentError, PaymentNotFoundError } from './errors.js';
import { PublicationProofError, verifyPublicationProof, type PublicationAction } from './publication-proof.js';
import type * as clnModule from './lightning.js';
import type * as lnbitsModule from './lnbits.js';
import type {
    LightningMediatorConfig,
    LightningStore,
    PendingInvoiceData,
    ReadinessStatus,
} from './types.js';

// The recipient's endpoint writes the invoice a zap pays, so the node pays it
// only when it is for exactly the zap's amount and has not expired. An invoice
// for another network needs no check here: the node's wallet cannot pay one.
// For a Lightning address, `metadata` is the metadata string of its LNURL-pay
// answer, and the invoice must commit to its SHA-256 as its description hash
// (LUD-06).
export function zapInvoiceProblem(bolt11: string, sats: number, now: number, metadata?: string): string | null {
    let decoded: ReturnType<typeof decodeBolt11>;

    try {
        decoded = decodeBolt11(bolt11);
    }
    catch {
        return 'cannot be read';
    }

    const section = (name: string) => decoded.sections.find(each => each.name === name) as { value?: unknown } | undefined;

    if (section('amount')?.value !== String(sats * 1000)) {
        return `is not for ${sats} sats`;
    }

    // The expiry tag is seconds after the timestamp; without one, BOLT11 says an hour.
    const created = section('timestamp')?.value;
    const lifetime = section('expiry')?.value ?? 3600;

    if (typeof created !== 'number' || typeof lifetime !== 'number' || (created + lifetime) * 1000 <= now) {
        return 'has expired';
    }

    if (metadata !== undefined && section('description_hash')?.value !== createHash('sha256').update(metadata, 'utf8').digest('hex')) {
        return 'does not commit to the Lightning address\'s metadata';
    }

    return null;
}

// Keeps the admin key and credentials out of logged errors and requests.
const logger = pino({ level: process.env.LOG_LEVEL || 'info', ...secretFreeLogOptions(pino.stdSerializers.err) });

collectDefaultMetrics();

const httpRequestsTotal = new Counter({
    name: 'lightning_mediator_http_requests_total',
    help: 'Total HTTP requests handled by the Lightning mediator',
    labelNames: ['method', 'route', 'status'],
});

export const lightningMediatorVersionInfo = new Gauge({
    name: 'lightning_mediator_version_info',
    help: 'Lightning mediator version information',
    labelNames: ['version', 'commit'],
});

const ARCHON_ADMIN_HEADER = 'x-archon-admin-key';
const ARCHON_INVOICE_HEADER = 'x-archon-invoice-key';

// How long a request to a recipient's server may take, and how much of an
// invoice answer is read. The server is chosen by the recipient (the endpoint
// on its DID, or the domain and callback of a Lightning Address), so neither
// is left to it. Tor round trips are slow, hence the generous deadline. An
// invoice answer is a short JSON object.
const INVOICE_TIMEOUT_MS = 30_000;
// The most UTF-8 bytes of a description that an invoice may commit to. A zap
// request (NIP-57) or LUD-06 metadata is far smaller. The description arrives
// in the query string, where each byte can take three characters, and Node
// refuses a request whose headers, request line included, pass 16 KB; 4 KB
// leaves room for that at the worst case.
const DESCRIPTION_LIMIT = 4 * 1024;
const PAYMENT_HASH = /^[0-9a-fA-F]{64}$/;

// Published wallets are stored under the DID's suffix, the form Keymaster
// publishes and the invoice endpoint on the DID document names, so a DID
// given in full or by its suffix finds the same entry.
function publishedId(did: string): string {
    return did.split(':').pop() ?? did;
}
const INVOICE_RESPONSE_LIMIT = 16 * 1024;

// How much of a Lightning Address's LNURL-pay answer is read. Its `metadata`
// may carry a base64 image (LUD-06), so it gets more room than an invoice.
const LNURL_RESPONSE_LIMIT = 64 * 1024;

// Reads at most `limit` bytes of a response's body as text, and throws past it.
// `failure` begins the error message.
async function readCapped(
    response: { body: ReadableStream<Uint8Array> | null },
    limit: number,
    failure = 'Invoice request failed',
): Promise<string> {
    if (!response.body) {
        return '';
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) {
            break;
        }
        size += value.byteLength;
        if (size > limit) {
            await reader.cancel();
            throw new InvoiceRefusedError(502, `${failure}: the answer is larger than ${limit} bytes`);
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
}

function headerValue(req: express.Request, name: string): string | null {
    const value = req.headers[name];
    return typeof value === 'string' ? value : Array.isArray(value) ? value[0] : null;
}

function keyMatches(given: string | null, expected: string): boolean {
    if (!given || !expected) {
        return false;
    }
    const givenBuf = Buffer.from(given);
    const expectedBuf = Buffer.from(expected);
    // Equal-length compare first: timingSafeEqual throws on a length
    // mismatch, and the length of a rejected key is not a secret.
    return givenBuf.length === expectedBuf.length && timingSafeEqual(givenBuf, expectedBuf);
}


function normalizePath(path: string): string {
    return path
        .replace(/\/lightning\/publish\/(?:did:[^/]+|did%3[aA][^/]+)/g, '/lightning/publish/:did')
        .replace(/\/l402\/pending\/[^/]+/g, '/l402/pending/:paymentHash')
        .replace(/\/invoice\/(?:did:[^/]+|did%3[aA][^/]+)/g, '/invoice/:did');
}

// Checking the scheme is worthless if a redirect can undo it: fetch follows
// redirects by default, and 307/308 preserve method and body, so an https
// endpoint answering `307 -> http://redis:6379` reaches the plaintext service
// the check exists to keep out. LNURL services do redirect in the wild, so
// rather than refuse outright (as the DIDComm relay does, where nothing
// legitimately redirects) follow each hop by hand and re-apply the rule.
const MAX_LNURL_REDIRECTS = 5;

async function fetchHttpsOnly(target: string, init?: RequestInit): Promise<Response> {
    let current = target;

    for (let hop = 0; hop <= MAX_LNURL_REDIRECTS; hop++) {
        const url = new URL(current);

        if (url.protocol !== 'https:') {
            throw new Error(`refusing non-https hop to ${url.host}`);
        }

        // The scheme check alone lets the request reach anything on this
        // network that speaks TLS. Both callers take the target from a remote
        // party: the domain half of a Lightning Address for the LNURL request,
        // and for the invoice request the callback URL that LNURL response
        // supplied outright. Neither is ours to trust (#252).
        if (isPrivateHostname(url.hostname)) {
            throw new Error(`refusing hop to private address ${url.hostname}`);
        }

        const response = await fetchPublicHttpsOnce(current, { ...init, redirect: 'manual' });
        if (response.status < 300 || response.status >= 400) {
            return response;
        }

        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location) {
            throw new Error(`redirect with no location from ${new URL(current).host}`);
        }
        // Relative locations resolve against the hop we are on.
        current = new URL(location, current).toString();
    }

    throw new Error(`too many redirects (${MAX_LNURL_REDIRECTS})`);
}

interface LnurlAnswer {
    ok: boolean;
    statusText: string;
    // The parsed JSON body, or undefined where the body is not JSON.
    answer: any;
}

// Fetches one LNURL document from a Lightning Address's server: the
// `.well-known/lnurlp` answer or the callback's invoice answer. Every hop goes
// through fetchHttpsOnly, the deadline covers the redirects and the body, and
// at most `limit` bytes of the body are read. `failure` begins each error
// message.
async function fetchLnurl(target: string, timeoutMs: number, limit: number, failure: string): Promise<LnurlAnswer> {
    const signal = AbortSignal.timeout(timeoutMs);
    try {
        const response = await fetchHttpsOnly(target, { signal });
        const text = await readCapped(response, limit, failure);
        let answer: any;
        try {
            answer = JSON.parse(text);
        }
        catch {
            answer = undefined;
        }
        return { ok: response.ok, statusText: response.statusText, answer };
    }
    catch (error: any) {
        if (error instanceof InvoiceRefusedError) {
            throw error;
        }
        if (signal.aborted) {
            throw new InvoiceRefusedError(504, `${failure}: the server did not answer in time`);
        }
        throw new InvoiceRefusedError(502, `${failure}: ${error.message || 'no answer'}`);
    }
}

// parseInt stops at the first character it cannot use, so '1.5' arrived as 1
// and '100abc' as 100 -- a different amount than the caller asked for, silently,
// on routes that create invoices and gate paid access. Require the whole string
// to be an integer rather than accepting whatever prefix happens to parse.
function parsePositiveInteger(value: unknown): number | null {
    if (typeof value === 'number') {
        return Number.isInteger(value) && value > 0 ? value : null;
    }

    // Only strings otherwise: Number(true) is 1, and a boolean is not an amount.
    if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) {
        return null;
    }

    const parsed = Number(value.trim());
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

// The `description` query parameter of the public invoice route: undefined
// when absent, null when it is repeated, empty, not a string or too long.
function parseDescription(value: unknown): string | undefined | null {
    if (value === undefined) {
        return undefined;
    }
    if (typeof value !== 'string' || value === '' || Buffer.byteLength(value, 'utf8') > DESCRIPTION_LIMIT) {
        return null;
    }
    return value;
}

// Everything the routes reach outside themselves, taken as parameters so a test
// can drive them with fakes. This is the shape services/didcomm/server uses;
// before it, main() built the app, the store and the listener in one function
// and exported nothing, so all 17 routes were untestable (#909).
export interface Resolver {
    resolveDID(did: string, options?: { confirm?: boolean }): Promise<any>;
}

export interface AppDeps {
    config: LightningMediatorConfig;
    store: LightningStore;
    // Lazy, because production resolves a gatekeeper that may not be up yet and
    // no route should pay for that at startup.
    getResolver: () => Promise<Resolver>;
    lnbits: Pick<typeof lnbitsModule, 'createWallet' | 'getBalance' | 'createInvoice' | 'payInvoice' | 'getPayments' | 'checkPayment'>;
    cln: Pick<typeof clnModule, 'createInvoice' | 'checkInvoice'>;
    // What /ready reports. Injected so a test needs no Redis to ask.
    readiness: () => Promise<ReadinessStatus>;
    version: { version: string; commit: string };
    // Reads the Tor hidden-service hostname. A function so the file is not a
    // hard dependency of building the app.
    readTorHostname: () => Promise<string>;
    probeOnion: typeof probeOnion;
    // How long each request to a recipient's server may take. Tests shorten
    // it.
    invoiceTimeoutMs?: number;
    // The clock that publication proofs are dated against. Tests set it.
    now?: () => number;
}

// SOCKS-dispatched requests deliberately bypass globalThis.fetch, so a test
// cannot observe them by stubbing that. Held on an object so it can be
// substituted instead -- the same reason services/didcomm/server does it.
export const socksEgress = { fetch: socksFetch };


export function createApp(deps: AppDeps): Express {
    const { config, store, lnbits, cln } = deps;
    const app = express();
    const v1router = express.Router();

    // Cached per app instance rather than per module: a module-level cache
    // leaks the first config's answer into every later app, which is wrong for
    // any process that builds more than one (and silently couples tests).
    let cachedPublicHost: string | undefined;

    async function getPublicHost(): Promise<string | undefined> {
        if (cachedPublicHost) {
            return cachedPublicHost;
        }

        if (config.drawbridgePublicHost) {
            cachedPublicHost = config.drawbridgePublicHost;
            return cachedPublicHost;
        }

        if (config.publicHost) {
            cachedPublicHost = config.publicHost;
            return cachedPublicHost;
        }

        try {
            const onion = (await deps.readTorHostname()).trim();
            if (onion) {
                return `http://${onion}:${config.drawbridgePort}`;
            }
        } catch {
            // File not available yet.
        }

        return undefined;
    }

    function requireAdminKey(req: express.Request, res: express.Response, next: express.NextFunction) {
        if (!config.adminApiKey) {
            res.status(403).json({ error: 'Admin API key not configured' });
            return;
        }

        const adminHeader = req.headers[ARCHON_ADMIN_HEADER];
        const key = typeof adminHeader === 'string'
            ? adminHeader
            : Array.isArray(adminHeader)
                ? adminHeader[0]
                : null;

        if (!key) {
            res.status(401).json({ error: 'Admin API key required' });
            return;
        }

        const keyBuf = Buffer.from(key);
        const expectedBuf = Buffer.from(config.adminApiKey);

        // Equal-length compare first: timingSafeEqual throws on a length
        // mismatch, and the length of a rejected key is not a secret.
        if (keyBuf.length !== expectedBuf.length || !timingSafeEqual(keyBuf, expectedBuf)) {
            res.status(401).json({ error: 'Invalid admin API key' });
            return;
        }

        next();
    }

    // Fetches a BOLT11 invoice for `amount` sats from the Lightning service
    // that `did` publishes, and pays nothing. The endpoint is the recipient's
    // own choice, so it is held to https (http on an onion host, through Tor),
    // a public address, no redirects, a deadline and a size cap. An endpoint on
    // this node's own public host goes to the internal Drawbridge, but only for
    // the one route publishLightning writes.
    async function invoiceFor(did: string, amount: number, memo: string): Promise<string> {
        const gatekeeper = await deps.getResolver();
        const doc = await gatekeeper.resolveDID(did);
        const services = doc.didDocument?.service || [];
        const lightningService = services.find((service: any) => service.type === 'Lightning');

        if (!lightningService) {
            throw new InvoiceRefusedError(404, 'Recipient DID has no Lightning service endpoint');
        }

        const lightningEndpoint = typeof lightningService.serviceEndpoint === 'string'
            ? lightningService.serviceEndpoint
            : lightningService.serviceEndpoint?.uri;
        let url: URL;
        try {
            url = new URL(lightningEndpoint);
        }
        catch {
            throw new InvoiceRefusedError(400, 'Invalid service endpoint: not an address');
        }
        const isOnion = url.hostname.endsWith('.onion');
        if (isOnion && url.protocol !== 'http:') {
            throw new InvoiceRefusedError(400, 'Invalid service endpoint: .onion must use http');
        }
        if (!isOnion && url.protocol !== 'https:') {
            throw new InvoiceRefusedError(400, 'Invalid service endpoint: must use https');
        }

        let invoiceUrl = new URL(lightningEndpoint);
        invoiceUrl.searchParams.set('amount', String(amount));
        if (memo) {
            invoiceUrl.searchParams.set('memo', memo);
        }

        // When the recipient is published on this same stack, avoid looping
        // back through our own onion service and use the internal Drawbridge
        // route instead.
        let route: 'internal' | 'tor' | 'public' = isOnion ? 'tor' : 'public';
        const publicHost = await getPublicHost();
        if (publicHost && invoiceUrl.hostname === new URL(publicHost).hostname) {
            // The endpoint's path is the recipient's to write. Take only the
            // one route publishLightning writes, and build the internal
            // address from the fixed origin: resolved against it, a path such
            // as `//127.0.0.1:8080/x` names another host.
            const suffix = did.split(':').pop()!;
            if (invoiceUrl.pathname !== `/invoice/${suffix}`) {
                throw new InvoiceRefusedError(400, 'Invalid service endpoint: not the recipient\'s invoice route on this node');
            }
            const internal = new URL(`http://drawbridge:${config.drawbridgePort}`);
            internal.pathname = `/invoice/${encodeURIComponent(suffix)}`;
            internal.search = invoiceUrl.search;
            invoiceUrl = internal;
            route = 'internal';
        }
        else if (route === 'public' && isPrivateHostname(invoiceUrl.hostname)) {
            throw new InvoiceRefusedError(400, 'Invalid service endpoint: private address');
        }

        // Refuse redirects rather than re-check each hop: this endpoint may
        // legitimately be onion-http or the internal loopback shortcut, so
        // there is no single scheme rule to re-apply -- and an invoice endpoint
        // is a machine API returning JSON, with no reason to redirect. Left
        // as-is, a published https endpoint answering `307 -> http://redis:6379`
        // would reach it with our request.
        const signal = AbortSignal.timeout(deps.invoiceTimeoutMs ?? INVOICE_TIMEOUT_MS);
        let invoiceResponse: { status: number; ok: boolean; statusText: string; body: ReadableStream<Uint8Array> | null };
        try {
            // fetch-socks types its dispatcher against its own undici.
            const options: any = { redirect: 'manual', signal };
            if (route === 'tor' && config.torProxy) {
                const [host, port] = config.torProxy.split(':');
                options.dispatcher = socksDispatcher({
                    type: 5,
                    host: host || 'localhost',
                    port: parseInt(port || '9050', 10),
                });
            }

            // Only the SOCKS-dispatched path needs undici's fetch (#916). A
            // public endpoint goes through fetchPublicHttpsOnce, which checks
            // the address it connects to, not only the name, so a name that
            // resolves to this node's network is refused too.
            const doFetch = options.dispatcher ? socksEgress.fetch : fetch;
            invoiceResponse = route === 'public'
                ? await fetchPublicHttpsOnce(invoiceUrl.toString(), options)
                : await doFetch(invoiceUrl.toString(), options) as any;

            if (invoiceResponse.status >= 300 && invoiceResponse.status < 400) {
                await invoiceResponse.body?.cancel();
                throw new InvoiceRefusedError(502, `Invoice request failed: endpoint redirected (${invoiceResponse.status}); redirects are not followed`);
            }

            const text = await readCapped(invoiceResponse, INVOICE_RESPONSE_LIMIT);
            let answer: any;
            try {
                answer = JSON.parse(text);
            }
            catch {
                answer = undefined;
            }

            if (!invoiceResponse.ok) {
                const detail = typeof answer?.error === 'string' ? answer.error : invoiceResponse.statusText;
                throw new InvoiceRefusedError(502, `Invoice request failed: ${detail}`);
            }

            const paymentRequest = answer?.paymentRequest;
            if (typeof paymentRequest !== 'string' || !paymentRequest) {
                throw new InvoiceRefusedError(502, 'No payment request returned from recipient');
            }
            return paymentRequest;
        }
        catch (error: any) {
            if (error instanceof InvoiceRefusedError) {
                throw error;
            }
            if (signal.aborted) {
                throw new InvoiceRefusedError(504, 'Invoice request failed: the endpoint did not answer in time');
            }
            throw new InvoiceRefusedError(502, `Invoice request failed: ${error.message || 'no answer'}`);
        }
    }

    app.use(express.json({ limit: '1mb' }));
    app.use(morgan('dev'));

    app.use((req, res, next) => {
        res.on('finish', () => {
            httpRequestsTotal.inc({
                method: req.method,
                route: normalizePath(req.path),
                status: String(res.statusCode),
            });
        });
        next();
    });

    app.get('/ready', async (_req, res) => {
        const status = await deps.readiness();
        res.status(status.ready ? 200 : 503).json(status);
    });

    app.get('/version', (_req, res) => {
        res.json({ version: deps.version.version, commit: deps.version.commit });
    });

    app.get('/metrics', async (_req, res) => {
        res.set('Content-Type', register.contentType);
        res.end(await register.metrics());
    });

    v1router.get('/lightning/supported', (_req, res) => {
        res.json({
            supported: true,
            mediator: 'lightning-mediator',
            clnConfigured: Boolean(config.clnRune && config.clnRestUrl),
            lnbitsConfigured: Boolean(config.lnbitsUrl),
        });
    });

    // An invoice for a DID, paying nothing, for internal clients such as
    // Memepool. It takes the invoice key and never the admin key: Drawbridge
    // passes every public request under /api/v1/lightning on to this router
    // with the admin key added, and forwards no other key, so the admin key
    // would make this route public.
    v1router.post('/lightning/recipient-invoice', async (req, res) => {
        if (!keyMatches(headerValue(req, ARCHON_INVOICE_HEADER), config.invoiceApiKey)) {
            res.status(401).json({ error: 'Invoice API key required' });
            return;
        }

        const did = req.body?.did;
        const amount = parsePositiveInteger(req.body?.amount);
        const memo = req.body?.memo === undefined ? '' : req.body.memo;
        if (typeof did !== 'string' || !did.startsWith('did:')) {
            res.status(400).json({ error: 'did must be a DID' });
            return;
        }
        if (!amount) {
            res.status(400).json({ error: 'amount must be a positive integer' });
            return;
        }
        if (typeof memo !== 'string') {
            res.status(400).json({ error: 'memo must be a string' });
            return;
        }

        try {
            res.json({ paymentRequest: await invoiceFor(did, amount, memo) });
        }
        catch (error: any) {
            if (error instanceof InvoiceRefusedError) {
                res.status(error.status).json({ error: error.message });
                return;
            }
            logger.error({ err: error }, 'Recipient invoice error');
            res.status(502).json({ error: error.message || 'Invoice request failed' });
        }
    });

    // Whether a DID has published Lightning on this node, so that its invoices
    // are created here and their payments can be reported. Invoice key only,
    // for the reason given above.
    v1router.post('/lightning/recipient', async (req, res) => {
        if (!keyMatches(headerValue(req, ARCHON_INVOICE_HEADER), config.invoiceApiKey)) {
            res.status(401).json({ error: 'Invoice API key required' });
            return;
        }

        const did = req.body?.did;
        if (typeof did !== 'string' || !did.startsWith('did:')) {
            res.status(400).json({ error: 'did must be a DID' });
            return;
        }
        if (!config.lnbitsUrl) {
            res.status(503).json({ error: 'Lightning (LNBits) not configured' });
            return;
        }

        try {
            res.json({ published: Boolean(await store.getPublishedLightning(publishedId(did))) });
        }
        catch (error: any) {
            logger.error({ err: error }, 'Recipient lookup error');
            res.status(500).json({ error: error.message || 'Recipient lookup failed' });
        }
    });

    // Whether an invoice that this node created for a DID through
    // GET /invoice/:did has been paid. Invoice key only, for the reason given
    // above. The payment is looked up with the DID's own LNbits key, so a hash
    // from another wallet is not found.
    v1router.post('/lightning/recipient-payment', async (req, res) => {
        if (!keyMatches(headerValue(req, ARCHON_INVOICE_HEADER), config.invoiceApiKey)) {
            res.status(401).json({ error: 'Invoice API key required' });
            return;
        }

        const did = req.body?.did;
        const paymentHash = req.body?.paymentHash;
        if (typeof did !== 'string' || !did.startsWith('did:')) {
            res.status(400).json({ error: 'did must be a DID' });
            return;
        }
        if (typeof paymentHash !== 'string' || !PAYMENT_HASH.test(paymentHash)) {
            res.status(400).json({ error: 'paymentHash must be 64 hexadecimal characters' });
            return;
        }
        if (!config.lnbitsUrl) {
            res.status(503).json({ error: 'Lightning (LNBits) not configured' });
            return;
        }

        try {
            const invoiceKey = await store.getPublishedLightning(publishedId(did));
            if (!invoiceKey) {
                res.status(404).json({ error: 'DID has not published Lightning' });
                return;
            }

            const status = await lnbits.checkPayment(config.lnbitsUrl, invoiceKey, paymentHash.toLowerCase());
            // LNbits can report the preimage of an invoice it created before
            // the invoice is paid, so it is passed on only for a paid one.
            res.json(status.paid && status.preimage
                ? { paid: true, preimage: status.preimage }
                : { paid: status.paid });
        }
        catch (error: any) {
            if (error instanceof PaymentNotFoundError) {
                res.status(404).json({ error: 'Payment not found' });
                return;
            }
            logger.error({ err: error }, 'Recipient payment status error');
            res.status(502).json({ error: error.message || 'LNBits error' });
        }
    });

    v1router.use(requireAdminKey);

    v1router.post('/lightning/wallet', async (req, res) => {
        if (!config.lnbitsUrl) {
            res.status(503).json({ error: 'Lightning (LNBits) not configured' });
            return;
        }

        try {
            const { name } = req.body;
            const result = await lnbits.createWallet(config.lnbitsUrl, name || 'archon');
            res.json(result);
        } catch (error: any) {
            const status = error instanceof LightningPaymentError ? 400 : 502;
            logger.error({ err: error }, 'LNBits wallet error');
            res.status(status).json({ error: error.message || 'LNBits error' });
        }
    });

    v1router.post('/lightning/balance', async (req, res) => {
        if (!config.lnbitsUrl) {
            res.status(503).json({ error: 'Lightning (LNBits) not configured' });
            return;
        }

        try {
            const { invoiceKey } = req.body;
            const balance = await lnbits.getBalance(config.lnbitsUrl, invoiceKey);
            res.json({ balance });
        } catch (error: any) {
            const status = error instanceof LightningPaymentError ? 400 : 502;
            logger.error({ err: error }, 'LNBits balance error');
            res.status(status).json({ error: error.message || 'LNBits error' });
        }
    });

    v1router.post('/lightning/invoice', async (req, res) => {
        if (!config.lnbitsUrl) {
            res.status(503).json({ error: 'Lightning (LNBits) not configured' });
            return;
        }

        try {
            const amount = parsePositiveInteger(req.body?.amount);
            const { invoiceKey } = req.body;
            const memo = String(req.body?.memo || '');

            if (!invoiceKey || !amount) {
                res.status(400).json({ error: 'invoiceKey and positive amount are required' });
                return;
            }

            const result = await lnbits.createInvoice(config.lnbitsUrl, invoiceKey, amount, memo);
            res.json(result);
        } catch (error: any) {
            const status = error instanceof LightningPaymentError ? 400 : 502;
            logger.error({ err: error }, 'LNBits invoice error');
            res.status(status).json({ error: error.message || 'LNBits error' });
        }
    });

    v1router.post('/lightning/pay', async (req, res) => {
        if (!config.lnbitsUrl) {
            res.status(503).json({ error: 'Lightning (LNBits) not configured' });
            return;
        }

        try {
            const { adminKey, bolt11 } = req.body;
            if (!adminKey || !bolt11) {
                res.status(400).json({ error: 'adminKey and bolt11 are required' });
                return;
            }

            const result = await lnbits.payInvoice(config.lnbitsUrl, adminKey, bolt11);
            res.json(result);
        } catch (error: any) {
            const status = error instanceof LightningPaymentError ? 400 : 502;
            logger.error({ err: error }, 'LNBits payment error');
            res.status(status).json({ error: error.message || 'LNBits error' });
        }
    });

    v1router.post('/lightning/payment', async (req, res) => {
        if (!config.lnbitsUrl) {
            res.status(503).json({ error: 'Lightning (LNBits) not configured' });
            return;
        }

        try {
            const { invoiceKey, paymentHash } = req.body;
            if (!invoiceKey || !paymentHash) {
                res.status(400).json({ error: 'invoiceKey and paymentHash are required' });
                return;
            }

            const status = await lnbits.checkPayment(config.lnbitsUrl, invoiceKey, paymentHash);
            res.json({ ...status, paymentHash });
        } catch (error: any) {
            const status = error instanceof LightningPaymentError ? 400 : 502;
            logger.error({ err: error }, 'LNBits payment status error');
            res.status(status).json({ error: error.message || 'LNBits error' });
        }
    });

    v1router.post('/lightning/payments', async (req, res) => {
        if (!config.lnbitsUrl) {
            res.status(503).json({ error: 'Lightning (LNBits) not configured' });
            return;
        }

        try {
            const { adminKey } = req.body;
            if (!adminKey) {
                res.status(400).json({ error: 'adminKey is required' });
                return;
            }

            const payments = await lnbits.getPayments(config.lnbitsUrl, adminKey);
            res.json({ payments });
        } catch (error: any) {
            const status = error instanceof LightningPaymentError ? 400 : 502;
            logger.error({ err: error }, 'LNBits payments error');
            res.status(status).json({ error: error.message || 'LNBits error' });
        }
    });

    // Drawbridge forwards every request with the admin key, so the key does
    // not show that the caller controls the DID; the proof does. A Gatekeeper
    // that does not answer is not a refusal: its error reaches the route's
    // catch and is logged as a 500.
    async function provePublication(
        res: express.Response,
        action: PublicationAction,
        key: string,
        body: { proof?: unknown; deactivated?: unknown; invoiceKey?: string },
    ): Promise<boolean> {
        try {
            await verifyPublicationProof({
                getResolver: deps.getResolver,
                action,
                key,
                invoiceKey: body.invoiceKey,
                proof: body.proof,
                deactivated: body.deactivated,
                now: deps.now ? deps.now() : Date.now(),
            });
            return true;
        }
        catch (error: any) {
            if (error instanceof PublicationProofError) {
                res.status(error.status).json({ error: error.message });
                return false;
            }
            throw error;
        }
    }

    v1router.post('/lightning/publish', async (req, res) => {
        try {
            const { did, invoiceKey, proof } = req.body ?? {};
            if (typeof did !== 'string' || !did || typeof invoiceKey !== 'string' || !invoiceKey) {
                res.status(400).json({ error: 'did and invoiceKey are required' });
                return;
            }

            if (!await provePublication(res, 'publish', did, { proof, invoiceKey })) {
                return;
            }

            const publicHost = await getPublicHost();
            if (!publicHost) {
                res.status(503).json({
                    error: 'Lightning public host is not available yet',
                });
                return;
            }

            // Only publication needs live Tor reachability. Invoice handling
            // uses the hostname to recognize our own endpoint for local routing.
            if (!config.drawbridgePublicHost && !config.publicHost) {
                try {
                    await deps.probeOnion(new URL(publicHost).hostname, config.drawbridgePort, config.torProxy);
                } catch {
                    res.status(503).json({ error: 'Lightning public onion is unreachable' });
                    return;
                }
            }

            await store.savePublishedLightning(publishedId(did), invoiceKey);
            res.json({ ok: true, publicHost });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to publish Lightning');
            res.status(500).json({ error: error.message || 'Failed to publish Lightning' });
        }
    });

    v1router.delete('/lightning/publish/:did', async (req, res) => {
        try {
            const did = req.params.did as string;
            if (!await provePublication(res, 'unpublish', did, { proof: req.body?.proof, deactivated: req.body?.deactivated })) {
                return;
            }
            await store.deletePublishedLightning(publishedId(did));
            res.json({ ok: true });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to unpublish Lightning');
            res.status(500).json({ error: error.message || 'Failed to unpublish Lightning' });
        }
    });

    v1router.post('/lightning/zap', async (req, res) => {
        if (!config.lnbitsUrl) {
            res.status(503).json({ error: 'Lightning (LNBits) not configured' });
            return;
        }

        try {
            const { adminKey, did } = req.body;
            const amount = parsePositiveInteger(req.body?.amount);
            const memo = String(req.body?.memo || '');

            if (!adminKey || !did) {
                res.status(400).json({ error: 'adminKey and did are required' });
                return;
            }
            if (!amount) {
                res.status(400).json({ error: 'amount must be a positive integer' });
                return;
            }

            let paymentRequest: string;
            let metadata: string | undefined;
            const isLud16 = did.includes('@') && !did.startsWith('did:');

            if (isLud16) {
                const parts = did.split('@');
                if (parts.length !== 2 || !parts[0] || !parts[1]) {
                    res.status(400).json({ error: 'Invalid Lightning Address format' });
                    return;
                }

                const [name, domain] = parts;
                // https by construction -- and fetchHttpsOnly keeps it that way
                // across redirects, which plain fetch would follow down to http.
                const lnurlUrl = new URL(`https://${domain}/.well-known/lnurlp/${encodeURIComponent(name)}`);

                const timeoutMs = deps.invoiceTimeoutMs ?? INVOICE_TIMEOUT_MS;
                const lookupFailure = 'Lightning Address lookup failed';
                const lnurl = await fetchLnurl(lnurlUrl.toString(), timeoutMs, LNURL_RESPONSE_LIMIT, lookupFailure);
                if (!lnurl.ok) {
                    res.status(502).json({ error: `${lookupFailure}: ${lnurl.statusText}` });
                    return;
                }

                const lnurlData = lnurl.answer;
                if (!lnurlData || typeof lnurlData !== 'object') {
                    res.status(502).json({ error: `${lookupFailure}: the answer is not a JSON object` });
                    return;
                }
                if (lnurlData.status === 'ERROR') {
                    res.status(502).json({ error: `Lightning Address error: ${lnurlData.reason || 'unknown'}` });
                    return;
                }

                const { callback, minSendable, maxSendable } = lnurlData;
                if (!callback) {
                    res.status(502).json({ error: 'No callback URL in Lightning Address response' });
                    return;
                }
                if (typeof lnurlData.metadata !== 'string') {
                    res.status(502).json({ error: 'No metadata in Lightning Address response' });
                    return;
                }
                metadata = lnurlData.metadata;

                // The callback comes from the remote LNURL response, so it is
                // attacker-influenced: hold the scheme line even though the
                // address is not filtered.
                const callbackUrl = new URL(callback);
                if (callbackUrl.protocol !== 'https:') {
                    res.status(400).json({ error: 'Invalid callback URL: must use https' });
                    return;
                }

                const amountMsats = amount * 1000;
                if (minSendable && amountMsats < minSendable) {
                    res.status(400).json({ error: `Amount too low: minimum ${Math.ceil(minSendable / 1000)} sats` });
                    return;
                }
                if (maxSendable && amountMsats > maxSendable) {
                    res.status(400).json({ error: `Amount too high: maximum ${Math.floor(maxSendable / 1000)} sats` });
                    return;
                }

                let invoiceUrl = `${callback}${callback.includes('?') ? '&' : '?'}amount=${amountMsats}`;
                if (memo) {
                    invoiceUrl += `&comment=${encodeURIComponent(memo)}`;
                }

                const invoiceFailure = 'Invoice request failed';
                const invoice = await fetchLnurl(invoiceUrl, timeoutMs, INVOICE_RESPONSE_LIMIT, invoiceFailure);
                if (!invoice.ok) {
                    const detail = typeof invoice.answer?.error === 'string' ? invoice.answer.error : invoice.statusText;
                    res.status(502).json({ error: `${invoiceFailure}: ${detail}` });
                    return;
                }

                const invoiceData = invoice.answer;
                if (!invoiceData || typeof invoiceData !== 'object') {
                    res.status(502).json({ error: `${invoiceFailure}: the answer is not a JSON object` });
                    return;
                }
                if (invoiceData.status === 'ERROR') {
                    res.status(502).json({ error: `Invoice error: ${invoiceData.reason || 'unknown'}` });
                    return;
                }

                paymentRequest = invoiceData.pr;
                if (!paymentRequest) {
                    res.status(502).json({ error: 'No payment request returned from Lightning Address' });
                    return;
                }
            } else {
                paymentRequest = await invoiceFor(did, amount, memo);
            }

            const problem = zapInvoiceProblem(paymentRequest, amount, deps.now ? deps.now() : Date.now(), metadata);
            if (problem) {
                res.status(502).json({ error: `The recipient's invoice ${problem}` });
                return;
            }

            const result = await lnbits.payInvoice(config.lnbitsUrl, adminKey, paymentRequest);
            res.json(result);
        } catch (error: any) {
            if (error instanceof InvoiceRefusedError) {
                res.status(error.status).json({ error: error.message });
                return;
            }
            const status = error instanceof LightningPaymentError ? 400 : 502;
            logger.error({ err: error }, 'Lightning zap error');
            res.status(status).json({ error: error.message || 'Lightning zap failed' });
        }
    });

    v1router.post('/l402/invoice', async (req, res) => {
        try {
            const amountSat = parsePositiveInteger(req.body?.amountSat);
            const memo = String(req.body?.memo || '');
            if (!amountSat) {
                res.status(400).json({ error: 'amountSat must be a positive integer' });
                return;
            }

            const result = await cln.createInvoice(
                {
                    restUrl: config.clnRestUrl,
                    rune: config.clnRune,
                },
                amountSat,
                memo
            );
            res.json(result);
        } catch (error: any) {
            logger.error({ err: error }, 'L402 invoice error');
            res.status(502).json({ error: error.message || 'Invoice creation failed' });
        }
    });

    v1router.post('/l402/check', async (req, res) => {
        try {
            const paymentHash = String(req.body?.paymentHash || '');
            if (!paymentHash) {
                res.status(400).json({ error: 'paymentHash is required' });
                return;
            }

            const result = await cln.checkInvoice(
                {
                    restUrl: config.clnRestUrl,
                    rune: config.clnRune,
                },
                paymentHash
            );
            res.json(result);
        } catch (error: any) {
            logger.error({ err: error }, 'L402 invoice check error');
            res.status(502).json({ error: error.message || 'Invoice check failed' });
        }
    });

    v1router.post('/l402/pending', async (req, res) => {
        try {
            const pendingInvoice = req.body as Partial<PendingInvoiceData>;
            const amountSat = parsePositiveInteger(pendingInvoice?.amountSat);
            const expiresAt = parsePositiveInteger(pendingInvoice?.expiresAt);
            const createdAt = parsePositiveInteger(pendingInvoice?.createdAt);

            if (!pendingInvoice?.paymentHash ||
                !pendingInvoice?.macaroonId ||
                !pendingInvoice?.serializedMacaroon ||
                !pendingInvoice?.did ||
                !Array.isArray(pendingInvoice?.scope) ||
                !amountSat ||
                !expiresAt ||
                !createdAt) {
                res.status(400).json({ error: 'Invalid pending invoice payload' });
                return;
            }

            await store.savePendingInvoice({
                paymentHash: pendingInvoice.paymentHash,
                macaroonId: pendingInvoice.macaroonId,
                serializedMacaroon: pendingInvoice.serializedMacaroon,
                did: pendingInvoice.did,
                scope: pendingInvoice.scope.map(item => String(item)),
                amountSat,
                expiresAt,
                createdAt,
            });

            res.status(201).json({ ok: true, paymentHash: pendingInvoice.paymentHash });
        } catch (error: any) {
            logger.error({ err: error }, 'L402 pending invoice save error');
            res.status(500).json({ error: error.message || 'Failed to save pending invoice' });
        }
    });

    v1router.get('/l402/pending/:paymentHash', async (req, res) => {
        try {
            const paymentHash = String(req.params.paymentHash || '');
            if (!paymentHash) {
                res.status(400).json({ error: 'paymentHash is required' });
                return;
            }

            const pendingInvoice = await store.getPendingInvoice(paymentHash);
            if (!pendingInvoice) {
                res.status(404).json({ error: 'No pending invoice found for this payment hash' });
                return;
            }

            res.json(pendingInvoice);
        } catch (error: any) {
            logger.error({ err: error }, 'L402 pending invoice lookup error');
            res.status(500).json({ error: error.message || 'Failed to get pending invoice' });
        }
    });

    v1router.delete('/l402/pending/:paymentHash', async (req, res) => {
        try {
            const paymentHash = String(req.params.paymentHash || '');
            if (!paymentHash) {
                res.status(400).json({ error: 'paymentHash is required' });
                return;
            }

            await store.deletePendingInvoice(paymentHash);
            res.json({ ok: true, paymentHash });
        } catch (error: any) {
            logger.error({ err: error }, 'L402 pending invoice delete error');
            res.status(500).json({ error: error.message || 'Failed to delete pending invoice' });
        }
    });

    app.get('/invoice/:did', async (req, res) => {
        if (!config.lnbitsUrl) {
            res.status(503).json({ error: 'Lightning not configured' });
            return;
        }

        try {
            const did = req.params.did as string;
            const amount = parsePositiveInteger(req.query.amount);
            const memo = String(req.query.memo || '');
            const description = parseDescription(req.query.description);

            if (!amount) {
                res.status(400).json({ error: 'amount is required and must be positive (sats)' });
                return;
            }
            if (description === null) {
                res.status(400).json({ error: `description must be given once, as a non-empty string of at most ${DESCRIPTION_LIMIT} bytes` });
                return;
            }

            const invoiceKey = await store.getPublishedLightning(publishedId(did));
            if (!invoiceKey) {
                res.status(404).json({ error: 'DID has not published Lightning' });
                return;
            }

            const result = await lnbits.createInvoice(config.lnbitsUrl, invoiceKey, amount, memo, description);
            res.json(result);
        } catch (error: any) {
            const status = error instanceof LightningPaymentError ? 400 : 502;
            logger.error({ err: error }, 'Public invoice error');
            res.status(status).json({ error: error.message || 'Invoice creation failed' });
        }
    });

    app.use('/api/v1', v1router);

    return app;
}
