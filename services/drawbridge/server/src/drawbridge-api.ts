import express from 'express';
import cors from 'cors';
import pino from 'pino';
import pinoHttp from 'pino-http';
import { register, Counter, Gauge, Histogram, collectDefaultMetrics } from 'prom-client';
import { readFile } from 'fs/promises';
import GatekeeperClient from '@didcid/clients/gatekeeper';
import KeymasterClient from '@didcid/clients/keymaster';

import config from './config.js';
import { RedisStore } from './store.js';
import { byHeraldRoute, byMethod, publicRateLimit } from './middleware/public-rate-limit.js';
import { labelLimiter, markUnrouted, requestLabel } from './metrics-path.js';
import { metricsRoute } from './metrics-route.js';
import { devRequestLog, redactLoggedUrl, requestLogOptions } from './log-redaction.js';
import { buildProxyBody, proxyHeraldRequest } from './herald-proxy.js';
import { proxyRequest } from './proxy.js';
import { memeplexProxy } from './memeplex-proxy.js';
import { memepoolProxy, memepoolRequestKind } from './memepool-proxy.js';
import { cashuProxyHandlers, publicCashuMintUrl } from './cashu-proxy.js';
import { nodeCashuPayments } from './cashu-payment.js';
import { DEFAULT_CORS_OPTIONS } from './cors-options.js';
import { resolveUpstreamUrl } from './upstream-url.js';
import { isForwardedResponseHeader } from './response-headers.js';
import { createAuthMiddleware } from './middleware/auth.js';
import { loadPricingFromEnv } from './pricing.js';
import { createV1Router } from './v1-router.js';
import { ARCHON_ADMIN_HEADER, adminApiKeyProblem } from './v1-admin.js';
import { OnionReachability } from './onion-reachability.js';
import { applyTrustProxy } from './trust-proxy.js';
import { rawBodyParser } from './raw-body.js';
import type { L402Options, DrawbridgeStore } from './types.js';

const logger = pino({ level: process.env.LOG_LEVEL || 'info' });

// Prometheus metrics
collectDefaultMetrics();

const httpRequestsTotal = new Counter({
    name: 'drawbridge_http_requests_total',
    help: 'Total HTTP requests',
    labelNames: ['method', 'route', 'status'],
});

const httpRequestDuration = new Histogram({
    name: 'drawbridge_http_request_duration_seconds',
    help: 'HTTP request duration',
    labelNames: ['method', 'route'],
    buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 2, 5],
});

const l402ChallengesTotal = new Counter({
    name: 'drawbridge_l402_challenges_total',
    help: 'Total L402 challenges issued',
    labelNames: ['did_known'],
});

const l402AdminBypassesTotal = new Counter({
    name: 'drawbridge_l402_admin_bypasses_total',
    help: 'Total protected requests exempted from L402 by a valid admin key',
});

const l402VerificationsTotal = new Counter({
    name: 'drawbridge_l402_verifications_total',
    help: 'Total L402 macaroon verifications',
    labelNames: ['result'],
});

const cashuPaymentsTotal = new Counter({
    name: 'drawbridge_cashu_payments_total',
    help: 'Total requests paid with Cashu (NUT-24)',
});

const drawbridgeVersionInfo = new Gauge({
    name: 'drawbridge_version_info',
    help: 'Service version information',
    labelNames: ['version', 'commit'],
});

// -1: no onion advertised; 0: hostname exists but Tor cannot reach it; 1: reachable.
const publicOnionReachable = new Gauge({
    name: 'drawbridge_public_onion_reachable',
    help: 'Reachability of the advertised Tor hidden service (-1 absent, 0 down, 1 up)',
});

const onionReachability = new OnionReachability({
    hostnameFile: config.torHostnameFile,
    proxy: config.torProxy,
    port: config.port,
    onState: state => publicOnionReachable.set(state),
    onTransition: (state, error) => {
        if (state === 0) logger.warn({ err: error }, 'Published Tor onion is unreachable');
        if (state === 1) logger.info('Published Tor onion is reachable');
        if (state === -1) logger.info('No Tor onion hostname is published');
    },
});

let serviceVersion = 'unknown';
const serviceCommit = (process.env.GIT_COMMIT || 'unknown').slice(0, 7);

readFile(new URL('../package.json', import.meta.url), 'utf-8').then(data => {
    const pkg = JSON.parse(data);
    serviceVersion = pkg.version;
    drawbridgeVersionInfo.set({ version: serviceVersion, commit: serviceCommit }, 1);
}).catch(() => {
    drawbridgeVersionInfo.set({ version: 'unknown', commit: serviceCommit }, 1);
});

// Public DIDComm relay endpoint advertised by publishDidComm: an explicit
// public host, else the Tor onion that fronts this Drawbridge (the same hidden
// service used for the Lightning endpoint). The hostname file persists when
// Tor dies, so the onion must pass an actual SOCKS connection before publication.

async function resolveDidCommEndpoint(): Promise<string | null> {
    if (config.publicHost) {
        return `${config.publicHost.replace(/\/+$/, '')}/didcomm`;
    }
    const onion = await onionReachability.verifiedHostname();
    return onion ? `http://${onion}:${config.port}/didcomm` : null;
}

async function proxyLightningMediatorRequest(
    req: express.Request,
    res: express.Response,
    upstreamPath: string,
    confineTo: string
) {
    const upstreamUrl = resolveUpstreamUrl(upstreamPath, '', config.lightningMediatorURL, confineTo);
    if (!upstreamUrl) {
        res.status(400).json({ error: 'Invalid path' });
        return;
    }

    const headers = new Headers();
    const contentType = req.headers['content-type'];
    if (contentType) {
        headers.set('content-type', Array.isArray(contentType) ? contentType[0] as string : contentType);
    }

    const accept = req.headers.accept;
    if (accept) {
        headers.set('accept', Array.isArray(accept) ? accept[0] as string : accept);
    }

    const body = buildProxyBody(req);
    if (body && !headers.has('content-type')) {
        headers.set('content-type', 'application/json');
    }
    if (config.adminApiKey) {
        headers.set(ARCHON_ADMIN_HEADER, config.adminApiKey);
    }

    const upstream = await fetch(upstreamUrl, {
        method: req.method,
        headers,
        body,
        redirect: 'manual',
    });

    res.status(upstream.status);

    upstream.headers.forEach((value, key) => {
        if (!isForwardedResponseHeader(key)) {
            return;
        }
        res.setHeader(key, value);
    });

    const buffer = Buffer.from(await upstream.arrayBuffer());
    res.send(buffer);
}

async function main() {
    const app = express();
    applyTrustProxy(app, config.trustProxy);
    const v1router = express.Router();
    const defaultCors = cors(DEFAULT_CORS_OPTIONS);
    const heraldCors = cors({
        origin: true,
        credentials: true,
    });

    // Middleware
    app.use((req, res, next) => {
        if (req.path.startsWith('/names') || req.path.startsWith('/.well-known')) {
            return heraldCors(req, res, next);
        }

        return defaultCors(req, res, next);
    });

    if (process.env.NODE_ENV === 'production') {
        app.use((pinoHttp as any)(requestLogOptions(logger)));
    } else {
        app.use(devRequestLog());
    }

    app.use(express.json({ limit: '10mb' }));
    app.use(express.urlencoded({ extended: false, limit: '10mb' }));
    // Capture DIDComm encrypted envelopes as text so they survive proxying to the relay.
    app.use(express.text({ type: 'application/didcomm-encrypted+json', limit: '10mb' }));
    app.use(express.text({ limit: '10mb' }));
    app.use(rawBodyParser());

    // Metrics tracking middleware
    const boundedLabel = labelLimiter();
    app.use((req, res, next) => {
        const start = process.hrtime.bigint();
        res.on('finish', () => {
            const duration = Number(process.hrtime.bigint() - start) / 1e9;
            const route = requestLabel(req, res, boundedLabel);
            httpRequestsTotal.inc({ method: req.method, route, status: res.statusCode });
            httpRequestDuration.observe({ method: req.method, route }, duration);
        });
        next();
    });

    // Validate required config
    const adminKeyProblem = adminApiKeyProblem(config.adminApiKey);
    if (adminKeyProblem) {
        logger.error(adminKeyProblem);
        process.exit(1);
    }

    if (!config.macaroonSecret || config.macaroonSecret.length < 32) {
        logger.error('ARCHON_DRAWBRIDGE_MACAROON_SECRET must be set (32+ characters)');
        process.exit(1);
    }

    // Connect to upstream Gatekeeper
    logger.info(`Connecting to Gatekeeper at ${config.gatekeeperURL}`);
    const gatekeeper = await GatekeeperClient.create({
        url: config.gatekeeperURL,
        waitUntilReady: true,
        chatty: true,
        becomeChattyAfter: 5,
    });
    logger.info('Gatekeeper connection established');

    // Initialize store
    const store: DrawbridgeStore = new RedisStore(config.redisUrl);

    // Cashu as a 402 payment method: the node's public mint, redeemed through
    // the node's Keymaster.
    const cashuPayments = await nodeCashuPayments(
        {
            mintUrl: publicCashuMintUrl(config),
            mintBackend: config.cashuMintBackend,
            keymasterURL: config.keymasterURL,
            keymasterAdminKey: config.keymasterAdminKey,
            nodeId: config.nodeId,
        },
        async () => {
            const keymaster = new KeymasterClient();
            await keymaster.connect({ url: config.keymasterURL, apiKey: config.keymasterAdminKey });
            return keymaster;
        },
        logger,
    );

    // Initialize L402 options
    const l402Options: L402Options = {
        adminApiKey: config.adminApiKey,
        rootSecret: config.macaroonSecret,
        location: `http://localhost:${config.port}`,
        lightningMediatorUrl: config.lightningMediatorURL,
        defaults: {
            amountSat: config.defaultPriceSats,
            expirySeconds: config.invoiceExpiry,
            scopes: ['resolveDID', 'getDIDs', 'listRegistries', 'searchDIDs'],
        },
        rateLimitRequests: config.rateLimitMax,
        rateLimitWindowSeconds: config.rateLimitWindow,
        store,
        pricing: loadPricingFromEnv(),
        cashu: cashuPayments,
        hooks: {
            onAdminBypass: () => l402AdminBypassesTotal.inc(),
            onChallenge: (didKnown) => l402ChallengesTotal.inc({ did_known: String(didKnown) }),
            onMacaroonVerification: (result) => l402VerificationsTotal.inc({ result }),
            onCashuPayment: () => cashuPaymentsTotal.inc(),
        },
        logger,
    };

    // Auth middleware (L402; subscription stub only when explicitly enabled)
    const authMiddleware = config.l402Enabled
        ? createAuthMiddleware(l402Options, { subscriptionAuthEnabled: config.subscriptionsEnabled })
        : [] as express.RequestHandler[];

    if (config.l402Enabled && config.subscriptionsEnabled) {
        logger.warn('Subscription-auth stub (#121) is ENABLED — requests with X-Subscription-DID bypass L402 payment verification');
    }

    if (!config.l402Enabled) {
        logger.info('L402 paywall disabled (ARCHON_DRAWBRIDGE_L402_ENABLED=false)');
    }

    const lightningRateLimit = publicRateLimit({
        store,
        name: 'lightning',
        readPerSourceMax: config.lightningPerSource,
        readGlobalMax: config.lightningGlobal,
        windowSeconds: config.publicRateLimitWindow,
        logger,
    });

    v1router.use(createV1Router({
        gatekeeper,
        config,
        logger,
        l402Options,
        authMiddleware,
        getServiceVersion: () => serviceVersion,
        serviceCommit,
        resolveDidCommEndpoint,
        lightningRateLimit,
        proxyLightningMediatorRequest,
    }));

    // The public passthroughs below are unauthenticated by design and so can be
    // driven for free; these bound how fast. Reads of the herald, resolver and
    // lightning surfaces share one budget, the explorer gets its own because a
    // page load is dozens of asset requests, and Herald's writes get a tight
    // one of their own: a name claim mints a credential and consumes a name
    // from a global namespace, so it is worth far less headroom than a read.
    const publicReadRateLimit = publicRateLimit({
        store,
        name: 'public',
        readPerSourceMax: config.publicReadPerSource,
        readGlobalMax: config.publicReadGlobal,
        windowSeconds: config.publicRateLimitWindow,
        logger,
    });

    const explorerRateLimit = publicRateLimit({
        store,
        name: 'explorer',
        readPerSourceMax: config.explorerReadPerSource,
        readGlobalMax: config.explorerReadGlobal,
        windowSeconds: config.publicRateLimitWindow,
        logger,
    });

    const memeplexRateLimit = publicRateLimit({
        store,
        name: 'memeplex',
        readPerSourceMax: config.memeplexReadPerSource,
        readGlobalMax: config.memeplexReadGlobal,
        windowSeconds: config.publicRateLimitWindow,
        logger,
    });

    // Memepool's API, its page addresses and its files are limited apart. A
    // page that draws many cards spends the API's read budget, and the page
    // must still load when that budget is spent, so page addresses have a
    // bucket of their own. The files the service sends from disk (scripts,
    // styles, PDF.js data) are not counted.
    const memepoolPageRateLimit = publicRateLimit({
        store,
        name: 'memepool:page',
        readPerSourceMax: config.memepoolPagePerSource,
        readGlobalMax: config.memepoolPageGlobal,
        windowSeconds: config.publicRateLimitWindow,
        logger,
    });
    const memepoolApiRateLimit = byMethod({
        read: publicRateLimit({
            store,
            name: 'memepool',
            readPerSourceMax: config.memepoolReadPerSource,
            readGlobalMax: config.memepoolReadGlobal,
            windowSeconds: config.publicRateLimitWindow,
            logger,
        }),
        write: publicRateLimit({
            store,
            name: 'memepool:write',
            readPerSourceMax: config.memepoolWritePerSource,
            readGlobalMax: config.memepoolWriteGlobal,
            windowSeconds: config.publicRateLimitWindow,
            logger,
        }),
    });
    const memepoolRateLimit: express.RequestHandler = (req, res, next) => {
        const kind = memepoolRequestKind(req);
        if (kind === 'file') {
            next();
        }
        else if (kind === 'page') {
            memepoolPageRateLimit(req, res, next);
        }
        else {
            memepoolApiRateLimit(req, res, next);
        }
    };

    const nameWriteRateLimit = publicRateLimit({
        store,
        name: 'names:write',
        readPerSourceMax: config.nameWritePerSource,
        readGlobalMax: config.nameWriteGlobal,
        windowSeconds: config.publicRateLimitWindow,
        logger,
    });

    const poppyAuthRateLimit = publicRateLimit({
        store,
        name: 'poppy:auth',
        readPerSourceMax: config.poppyAuthPerSource,
        readGlobalMax: config.poppyAuthGlobal,
        windowSeconds: config.publicRateLimitWindow,
        // A Poppy rate limit is the status and Retry-After, with no error
        // code (spec 5.6), as Herald answers its own.
        refusalBody: {},
        logger,
    });

    // Herald is fronted by two mounts and carries several kinds of traffic, so
    // the bucket is chosen per request rather than per route.
    const heraldRateLimit = byHeraldRoute({ read: publicReadRateLimit, write: nameWriteRateLimit, poppyAuth: poppyAuthRateLimit });

    // Public invoice endpoint — no auth required
    app.get('/invoice/:did', publicReadRateLimit, async (req, res) => {
        if (config.lightningMediatorURL === '') {
            res.status(501).json({ error: 'Lightning is not enabled on this node' });
            return;
        }
        try {
            await proxyLightningMediatorRequest(req, res, req.originalUrl, '/invoice');
        } catch (error: any) {
            logger.error({ err: error, path: redactLoggedUrl(req.originalUrl) }, 'Lightning mediator public invoice proxy error');
            res.status(502).json({ error: 'Upstream lightning mediator error' });
        }
    });

    app.use('/.well-known', heraldRateLimit, async (req, res) => {
        try {
            await proxyHeraldRequest(req, res, config.heraldURL, '', '/.well-known');
        } catch (error: any) {
            logger.error({ err: error, path: redactLoggedUrl(req.originalUrl) }, 'Herald proxy error');
            res.status(502).json({ error: 'Upstream herald error' });
        }
    });

    app.use('/names', heraldRateLimit, async (req, res) => {
        if (config.heraldURL === '') {
            res.status(501).json({ error: 'Name resolution is not enabled on this node' });
            return;
        }
        try {
            await proxyHeraldRequest(req, res, config.heraldURL);
        } catch (error: any) {
            logger.error({ err: error, path: redactLoggedUrl(req.originalUrl) }, 'Herald proxy error');
            res.status(502).json({ error: 'Upstream herald error' });
        }
    });

    // Public face for the node's own explorer, so Herald can link to it instead
    // of the shared public instance.
    //
    // Note the empty prefixToStrip: the explorer's bundle is built with
    // base=/explorer/ and the app is mounted there, so the prefix has to survive
    // the hop. Stripping it -- as /names and /didcomm do -- would serve an
    // index.html whose asset URLs point at /explorer/... on a server that no
    // longer answers there.
    app.use('/explorer', explorerRateLimit, async (req, res) => {
        if (config.explorerURL === '') {
            res.status(501).json({ error: 'Explorer is not enabled on this node' });
            return;
        }
        try {
            await proxyRequest(req, res, config.explorerURL, '', '/explorer');
        } catch (error: any) {
            logger.error({ err: error, path: redactLoggedUrl(req.originalUrl) }, 'Explorer proxy error');
            res.status(502).json({ error: 'Upstream explorer error' });
        }
    });

    // Public face for the node's Memeplex indexer; see memeplex-proxy.ts.
    app.use('/memeplex', memeplexRateLimit, memeplexProxy({ indexerURL: config.memeplexIndexerURL, logger }));

    // Public face for the node's Memepool service; see memepool-proxy.ts.
    app.use('/memepool', memepoolRateLimit, memepoolProxy({ memepoolURL: config.memepoolURL, logger }));

    // Public face for the DIDComm relay (mailbox). The published
    // DIDCommMessaging endpoint is `<drawbridge public host>/didcomm`.
    // Optional service: when the relay URL is unconfigured the node does not
    // offer DIDComm — say so clearly (501) rather than proxying to nothing (502).
    // Unauthenticated by design and therefore the one public surface that can
    // be flooded for free; the relay's storage caps bound where that stops, this
    // bounds how fast it gets there.
    const didcommRateLimit = publicRateLimit({
        store,
        name: 'didcomm',
        readPerSourceMax: config.didcommReadPerSource,
        readGlobalMax: config.didcommReadGlobal,
        depositPerSourceBytes: config.didcommDepositPerSourceBytes,
        depositGlobalBytes: config.didcommDepositGlobalBytes,
        windowSeconds: config.didcommRateLimitWindow,
        logger,
    });

    app.use('/didcomm', didcommRateLimit, async (req, res) => {
        if (config.didcommURL === '') {
            res.status(501).json({ error: 'DIDComm is not enabled on this node' });
            return;
        }
        try {
            await proxyRequest(req, res, config.didcommURL, '/didcomm');
        } catch (error: any) {
            logger.error({ err: error, path: redactLoggedUrl(req.originalUrl) }, 'DIDComm proxy error');
            res.status(502).json({ error: 'Upstream didcomm error' });
        }
    });

    // Public face for the optional Cashu mint (the `cashu` profile).
    const { rateLimit: cashuRateLimit, proxy: cashuProxy } = cashuProxyHandlers({ store, config, logger });
    app.use('/cashu', cashuRateLimit, cashuProxy);

    // Standards-conformant DID resolution / dereferencing surface (Universal Resolver
    // driver convention). Proxied verbatim to the gatekeeper so its conformant output —
    // the resolution triple, raw dereferenced resources, and status/error shapes — is
    // preserved unchanged. Intentionally open (no L402): public DID resolution for interop
    // with universal resolvers, which do not speak L402.
    app.use('/1.0/identifiers', publicReadRateLimit, async (req, res) => {
        try {
            await proxyRequest(req, res, config.gatekeeperURL, '', '/1.0/identifiers');
        } catch (error: any) {
            logger.error({ err: error, path: redactLoggedUrl(req.originalUrl) }, 'Gatekeeper conformant proxy error');
            res.status(502).json({ error: 'Upstream gatekeeper error' });
        }
    });

    // Mount router
    app.use('/api/v1', v1router);

    // Prometheus metrics endpoint, which requires the admin key
    app.get('/metrics', ...metricsRoute(config, register));

    // Reached only by a request that nothing above took. It is marked for the
    // metrics, which give all such requests one label, and passed on to
    // Express's own 404.
    app.use(markUnrouted);

    // Start server
    const server = app.listen(config.port, config.bindAddress, () => {
        logger.info(`Drawbridge v${serviceVersion} (${serviceCommit}) running on ${config.bindAddress}:${config.port}`);
        logger.info(`Proxying to Gatekeeper at ${config.gatekeeperURL}`);
        if (!config.publicHost) onionReachability.start();
    });

    // Graceful shutdown
    const shutdown = async () => {
        logger.info('Shutting down Drawbridge...');
        onionReachability.stop();
        server.close(async () => {
            try {
                await (store as any).disconnect?.();
                logger.info('Redis connection closed');
            } catch { /* ignore */ }
            logger.info('Server closed');
            process.exit(0);
        });
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}

main().catch((error) => {
    logger.error('Failed to start Drawbridge:', error);
    process.exit(1);
});
