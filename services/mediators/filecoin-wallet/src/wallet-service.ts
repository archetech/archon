import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import pinoHttp from 'pino-http';
import axios from 'axios';
import pino, { type DestinationStream, type Logger } from 'pino';
import type { AppConfig } from './config.js';
import { requireAdminKeyFor } from './auth.js';
import { redactJsonResponses, redactText } from '@didcid/mediator-kit/url-redaction';

// The wallet operations the routes call, as `filecoin-pin.ts` exports them.
// They are passed in so that this module does not load the Filecoin SDK.
export interface WalletOps {
    configureWallet(mnemonic: string): string;
    getWalletAddress(): string;
    getPaymentInfo(): Promise<unknown>;
    pinCid(cid: string, fingerprint?: string, registry?: string): Promise<unknown>;
}

export interface GaugeLike {
    set(value: number): void;
}

export interface CounterLike {
    inc(labels: { status: string }): void;
}

export interface HttpMetrics {
    httpRequestsTotal: { inc(labels: { method: string; route: string; status: number }): void };
    httpRequestDuration: { observe(labels: { method: string; route: string }, value: number): void };
}

export interface Timers {
    setInterval(task: () => void, ms: number): { unref(): unknown };
    clearInterval(handle: unknown): void;
}

export interface WalletServiceOptions {
    config: AppConfig;
    logger: Logger;
    wallet: WalletOps;
    fetchMnemonic: () => Promise<string>;
    metrics: {
        pinsTotal: CounterLike;
        walletSetupStatus: GaugeLike;
    };
    serviceVersion: () => string;
    serviceCommit: string;
    // setInterval and clearInterval unless a test passes its own.
    timers?: Timers;
    // Waits between setup attempts; a 10 s timeout unless a test passes its own.
    sleep?: (ms: number) => Promise<void>;
}

// A logger that removes the RPC URLs from every line it writes, including the
// request URL that an RPC client's error can carry in its message and stack.
export function createLogger(urls: Array<string | undefined>, destination?: DestinationStream): Logger {
    const options = {
        level: process.env.LOG_LEVEL || 'info',
        hooks: { streamWrite: (line: string) => redactText(line, urls) },
    };
    return destination ? pino(options, destination) : pino(options);
}

export function normalizePath(path: string): string {
    return path;
}

export function createRequireAdminKey(config: Pick<AppConfig, 'adminApiKey'>) {
    return function requireAdminKey(req: express.Request, res: express.Response, next: express.NextFunction): void {
        return requireAdminKeyFor(config.adminApiKey)(req, res, next);
    };
}

export function createFetchMnemonic(config: Pick<AppConfig, 'adminApiKey' | 'keymasterURL'>, http: Pick<typeof axios, 'get'> = axios) {
    return async function fetchMnemonic(): Promise<string> {
        const headers: Record<string, string> = {};
        if (config.adminApiKey) {
            headers['X-Archon-Admin-Key'] = config.adminApiKey;
        }
        const response = await http.get(`${config.keymasterURL}/api/v1/wallet/mnemonic`, { headers });
        return response.data.mnemonic;
    };
}

// The middleware every request passes through before the routes: CORS, request
// logging, JSON bodies and the HTTP metrics.
export function prepareApp(app: express.Express, logger: Logger, metrics: HttpMetrics, production = process.env.NODE_ENV === 'production'): void {
    const { httpRequestsTotal, httpRequestDuration } = metrics;

    app.use(cors());
    if (production) {
        app.use((pinoHttp as any)({ logger }));
    } else {
        app.use(morgan('dev'));
    }
    app.use(express.json());

    app.use((req, res, next) => {
        const start = process.hrtime.bigint();
        res.on('finish', () => {
            const duration = Number(process.hrtime.bigint() - start) / 1e9;
            const route = normalizePath(req.path);
            httpRequestsTotal.inc({ method: req.method, route, status: res.statusCode });
            httpRequestDuration.observe({ method: req.method, route }, duration);
        });
        next();
    });
}

export function createMetricsApp(register: { contentType: string; metrics(): Promise<string> }): express.Express {
    const metricsApp = express();
    metricsApp.get('/health', (_req, res) => {
        res.json({ ok: true });
    });
    metricsApp.get('/metrics', async (_req, res) => {
        res.set('Content-Type', register.contentType);
        res.end(await register.metrics());
    });
    return metricsApp;
}

export function createWalletService(options: WalletServiceOptions) {
    const { config, logger, fetchMnemonic, serviceCommit } = options;
    const { configureWallet, getWalletAddress, getPaymentInfo, pinCid } = options.wallet;
    const { pinsTotal, walletSetupStatus } = options.metrics;
    const timers: Timers = options.timers ?? { setInterval, clearInterval };
    const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
    const requireAdminKey = createRequireAdminKey(config);

    const v1router = express.Router();

    // Handlers return the RPC client's error messages, which can contain its URL.
    v1router.use(redactJsonResponses([config.rpcUrl]));
    v1router.use(requireAdminKey);

    let walletReady = false;

    async function setUp(): Promise<void> {
        for (let attempt = 1; attempt <= 12; attempt++) {
            try {
                const mnemonic = await fetchMnemonic();
                const address = configureWallet(mnemonic);
                logger.info({ address, network: config.network, derivationPath: config.derivationPath }, 'Filecoin wallet ready');
                walletReady = true;
                break;
            } catch (error: any) {
                if (attempt === 12) {
                    logger.error({ err: error }, 'Wallet setup failed after retries, starting without wallet');
                    break;
                }
                logger.warn(`Wallet setup attempt ${attempt}/12 failed: ${error.message}. Retrying in 10s...`);
                await sleep(10000);
            }
        }
        walletSetupStatus.set(walletReady ? 1 : 0);

        // Keymaster being slow to start is the ordinary reason setup runs out of
        // attempts. Without a retry after startup the wallet stays unusable until
        // somebody restarts it, long after the condition that caused it has cleared.
        if (!walletReady) {
            let retrying = false;

            const retry = timers.setInterval(async () => {
                if (retrying) {
                    return;
                }

                retrying = true;

                try {
                    const mnemonic = await fetchMnemonic();
                    const address = configureWallet(mnemonic);
                    logger.info({ address, network: config.network, derivationPath: config.derivationPath }, 'Filecoin wallet ready');
                    walletReady = true;
                    walletSetupStatus.set(1);
                    timers.clearInterval(retry);
                }
                catch (error: any) {
                    logger.debug({ err: error }, 'Wallet setup still failing');
                }
                finally {
                    retrying = false;
                }
            }, 30000);

            retry.unref();
        }
    }

    v1router.get('/wallet/version', (_req, res) => {
        res.json({
            version: options.serviceVersion(),
            commit: serviceCommit,
            network: config.network,
            address: walletReady ? getWalletAddress() : null,
            derivationPath: config.derivationPath,
            ipfsApiUrl: config.ipfsApiUrl,
        });
    });

    v1router.get('/wallet/balance', async (_req, res) => {
        try {
            res.json(await getPaymentInfo());
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to get Filecoin payment info');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.post('/wallet/pin', async (req, res) => {
        try {
            const { cid, fingerprint, registry } = req.body;

            if (!cid || typeof cid !== 'string') {
                res.status(400).json({ error: 'Missing or invalid "cid"' });
                return;
            }
            if (fingerprint !== undefined && typeof fingerprint !== 'string') {
                res.status(400).json({ error: 'Invalid "fingerprint"' });
                return;
            }
            if (registry !== undefined && typeof registry !== 'string') {
                res.status(400).json({ error: 'Invalid "registry"' });
                return;
            }

            const pin = await pinCid(cid, fingerprint, registry);
            pinsTotal.inc({ status: 'pinned' });
            res.json(pin);
        } catch (error: any) {
            pinsTotal.inc({ status: 'failed' });
            logger.error({ err: error }, 'Failed to pin CID to Filecoin');
            res.status(500).json({ error: error.message });
        }
    });

    return {
        router: v1router,
        setUp,
        isReady: () => walletReady,
    };
}
