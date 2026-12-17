import express from 'express';
import { timingSafeEqual } from 'crypto';
import axios from 'axios';
import { createFetchMnemonic as fetchMnemonicFrom, secretFreeLogOptions, type HttpGet } from '@didcid/mediator-kit/admin-requests';
import pino, { type DestinationStream, type Logger } from 'pino';
import type { AppConfig } from './config.js';
import type { RpcClient } from './zcash-rpc.js';
import type { WalletKeys } from '@didcid/mediator-kit/wallet-keys';
import type { HDKey } from '@scure/bip32';
import {
    setupTransparentWallet,
    getBalance,
    getReceiveAddress,
    getTransactions,
    getUtxos,
    estimateFee,
    getWalletStatus,
    sendZec,
    anchorData,
    getTransaction,
    bumpTransactionFee,
} from './zcash-wallet.js';

export interface GaugeLike {
    set(value: number): void;
}

export interface CounterLike {
    inc(labels: Record<string, string | number>): void;
}

export interface HistogramLike {
    observe(labels: Record<string, string | number>, value: number): void;
}

export interface IntervalTimers {
    setInterval(task: () => void, ms: number): { unref(): unknown };
    clearInterval(handle: unknown): void;
}

export interface WalletServiceOptions {
    // The service reads network, adminApiKey and keymasterURL from it; the
    // wallet operations in zcash-wallet.ts read the module config.
    config: AppConfig;
    zecClient: RpcClient;
    keys: WalletKeys<HDKey>;
    logger: Logger;
    metrics: {
        walletBalanceConfirmed: GaugeLike;
        walletBalanceUnconfirmed: GaugeLike;
        walletUtxoCount: GaugeLike;
        walletFeeEstimate: GaugeLike;
        walletSendsTotal: CounterLike;
        walletSetupStatus: GaugeLike;
        walletBlockHeight: GaugeLike;
    };
    serviceVersion: () => string;
    serviceCommit: string;
    // The interval timers for the setup retry and the metrics update, and the
    // wait between setup attempts; the globals unless a test passes its own.
    timers?: IntervalTimers;
    sleep?: (ms: number) => Promise<void>;
}

export const ARCHON_ADMIN_HEADER = 'x-archon-admin-key';

// A logger that keeps the admin key and credentials out of logged errors and
// requests.
export function createLogger(destination?: DestinationStream): Logger {
    const options = {
        level: process.env.LOG_LEVEL || 'info',
        ...secretFreeLogOptions(pino.stdSerializers.err),
    };
    return destination ? pino(options, destination) : pino(options);
}

export function normalizePath(path: string): string {
    return path.replace(/\/wallet\/transaction\/[^/]+/g, '/wallet/transaction/:txid');
}

export function createRequireAdminKey(config: Pick<AppConfig, 'adminApiKey'>) {
    return function requireAdminKey(req: express.Request, res: express.Response, next: express.NextFunction) {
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

        if (keyBuf.length !== expectedBuf.length || !timingSafeEqual(keyBuf, expectedBuf)) {
            res.status(401).json({ error: 'Invalid admin API key' });
            return;
        }

        next();
    };
}

export function createFetchMnemonic(config: Pick<AppConfig, 'adminApiKey' | 'keymasterURL'>, http: HttpGet = axios) {
    return fetchMnemonicFrom(config, http);
}

// Reads JSON bodies and records each request in the HTTP metrics. The entry
// file mounts it after CORS and request logging.
export function prepareApp(
    app: express.Express,
    httpRequestsTotal: CounterLike,
    httpRequestDuration: HistogramLike,
) {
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

export function createWalletService(options: WalletServiceOptions) {
    const { config, zecClient, keys, logger, serviceVersion, serviceCommit } = options;
    const {
        walletBalanceConfirmed,
        walletBalanceUnconfirmed,
        walletUtxoCount,
        walletFeeEstimate,
        walletSendsTotal,
        walletSetupStatus,
        walletBlockHeight,
    } = options.metrics;
    const timers: IntervalTimers = options.timers ?? { setInterval, clearInterval };
    const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
    const requireAdminKey = createRequireAdminKey(config);
    const v1router = express.Router();

    const maxRetries = 12;
    let walletReady = false;
    let metricsStarted = false;

    async function setUp() {
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                const account = await keys.get();
                const result = await setupTransparentWallet(zecClient, account, config.network);
                logger.info({ ...result }, 'Transparent Zcash wallet ready');
                walletReady = true;
                break;
            } catch (error: any) {
                if (attempt === maxRetries) {
                    logger.error({ err: error }, `Wallet setup failed after ${maxRetries} attempts, starting without wallet`);
                    break;
                }
                logger.warn(`Wallet setup attempt ${attempt}/${maxRetries} failed: ${error.message}. Retrying in 10s...`);
                await sleep(10000);
            }
        }
        if (!walletReady) {
            logger.warn('Wallet service starting without an active transparent wallet');
        }
        walletSetupStatus.set(walletReady ? 1 : 0);

        // Keymaster being slow to start is the ordinary reason setup runs out of
        // attempts, and a chain mediator waits on this wallet to serve an address.
        // Without a retry after startup the wallet stays unusable until somebody
        // restarts it, long after the condition that caused it has cleared.
        if (!walletReady) {
            let retrying = false;

            const retry = timers.setInterval(async () => {
                if (retrying) {
                    return;
                }

                retrying = true;

                try {
                    const account = await keys.get();
                    const result = await setupTransparentWallet(zecClient, account, config.network);
                    logger.info({ ...result }, 'Transparent Zcash wallet ready');
                    walletReady = true;
                    walletSetupStatus.set(1);
                    startMetrics();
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

        if (walletReady) {
            startMetrics();
        }
    }

    async function updateMetrics() {
        try {
            const account = await keys.get();
            const balance = await getBalance(zecClient, account, config.network);
            walletBalanceConfirmed.set(balance.balance);
            walletBalanceUnconfirmed.set(balance.unconfirmed_balance);

            const utxos = await getUtxos(zecClient, account, config.network, 0);
            walletUtxoCount.set(utxos.length);

            const fee = await estimateFee(zecClient);
            if (fee.feerate) {
                walletFeeEstimate.set((fee.feerate / 1000) * 1e8);
            }

            const blockHeight = await zecClient.command<number>('getblockcount');
            walletBlockHeight.set(blockHeight);
        } catch (error: any) {
            logger.debug({ err: error }, 'Metrics update failed');
        }
    }

    function startMetrics() {
        if (metricsStarted) {
            return;
        }

        metricsStarted = true;
        updateMetrics();
        timers.setInterval(updateMetrics, 60_000);
    }

    v1router.get('/wallet/version', (_req, res) => {
        res.json({ version: serviceVersion(), commit: serviceCommit });
    });

    v1router.post('/wallet/setup', requireAdminKey, async (_req, res) => {
        try {
            const account = await keys.load();
            const result = await setupTransparentWallet(zecClient, account, config.network);
            walletSetupStatus.set(1);
            // An operator repairing the wallet by hand reaches readiness through
            // this route, so it carries the same transition as the other two:
            // the address route stays refused and the gauges stay stale
            // otherwise.
            walletReady = true;
            startMetrics();
            res.json({ ok: true, network: config.network, ...result });
        } catch (error: any) {
            logger.error({ err: error }, 'Wallet setup failed');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.get('/wallet/balance', requireAdminKey, async (_req, res) => {
        try {
            const account = await keys.get();
            const balance = await getBalance(zecClient, account, config.network);
            res.json({ ...balance, network: config.network });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to get balance');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.get('/wallet/address', requireAdminKey, async (_req, res) => {
        try {
            const account = await keys.get();
            const receiveAddress = await getReceiveAddress(zecClient, account, config.network);
            res.json({ address: receiveAddress, network: config.network });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to get address');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.get('/wallet/transactions', requireAdminKey, async (req, res) => {
        try {
            const count = req.query.count ? parseInt(req.query.count as string) : 10;
            const skip = req.query.skip ? parseInt(req.query.skip as string) : 0;
            if (!Number.isFinite(count) || count < 1) {
                res.status(400).json({ error: 'Invalid "count" parameter' });
                return;
            }
            if (!Number.isFinite(skip) || skip < 0) {
                res.status(400).json({ error: 'Invalid "skip" parameter' });
                return;
            }

            const account = await keys.get();
            const transactions = await getTransactions(zecClient, account, config.network, count, skip);
            res.json({ transactions, network: config.network });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to get transactions');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.get('/wallet/utxos', requireAdminKey, async (req, res) => {
        try {
            const minconf = req.query.minconf ? parseInt(req.query.minconf as string) : 1;
            if (!Number.isFinite(minconf) || minconf < 0) {
                res.status(400).json({ error: 'Invalid "minconf" parameter' });
                return;
            }

            const account = await keys.get();
            const utxos = await getUtxos(zecClient, account, config.network, minconf);
            res.json({ utxos, network: config.network });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to get UTXOs');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.get('/wallet/fee-estimate', requireAdminKey, async (req, res) => {
        try {
            const blocks = req.query.blocks ? parseInt(req.query.blocks as string) : undefined;
            if (blocks !== undefined && (!Number.isFinite(blocks) || blocks < 1)) {
                res.status(400).json({ error: 'Invalid "blocks" parameter' });
                return;
            }

            const estimate = await estimateFee(zecClient, blocks);
            res.json({ ...estimate, network: config.network });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to estimate fee');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.get('/wallet/info', requireAdminKey, async (_req, res) => {
        try {
            const account = await keys.get();
            const status = await getWalletStatus(zecClient, account, config.network);
            res.json(status);
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to get wallet info');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.post('/wallet/send', requireAdminKey, async (req, res) => {
        try {
            const { to, amount, feeRate, subtractFee } = req.body;
            if (!to || typeof to !== 'string') {
                res.status(400).json({ error: 'Missing or invalid "to" address' });
                return;
            }
            if (!Number.isFinite(amount) || amount <= 0) {
                res.status(400).json({ error: 'Missing or invalid "amount" (ZEC)' });
                return;
            }

            const account = await keys.get();
            const result = await sendZec(zecClient, account, config.network, to, amount, feeRate, subtractFee);
            walletSendsTotal.inc({ status: 'success' });
            res.json({ ...result, network: config.network });
        } catch (error: any) {
            walletSendsTotal.inc({ status: 'failed' });
            logger.error({ err: error }, 'Failed to send ZEC');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.post('/wallet/anchor', requireAdminKey, async (req, res) => {
        try {
            const { data, feeRate } = req.body;
            if (!data || typeof data !== 'string') {
                res.status(400).json({ error: 'Missing or invalid "data" string' });
                return;
            }
            if (Buffer.from(data, 'utf8').length > 80) {
                res.status(400).json({ error: 'OP_RETURN data exceeds 80 byte limit' });
                return;
            }

            const account = await keys.get();
            const result = await anchorData(zecClient, account, config.network, data, feeRate);
            walletSendsTotal.inc({ status: 'success' });
            res.json({ ...result, network: config.network });
        } catch (error: any) {
            walletSendsTotal.inc({ status: 'failed' });
            logger.error({ err: error }, 'Failed to anchor data');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.get('/wallet/transaction/:txid', requireAdminKey, async (req, res) => {
        try {
            const txid = Array.isArray(req.params.txid) ? req.params.txid[0] : req.params.txid;
            const tx = await getTransaction(zecClient, txid);
            res.json({ ...tx, network: config.network });
        } catch (error: any) {
            if (error.message?.includes('No such mempool or blockchain transaction') || error.message?.includes('not found')) {
                res.status(404).json({ error: 'Transaction not found in wallet' });
                return;
            }
            logger.error({ err: error }, 'Failed to get transaction');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.post('/wallet/bump-fee', requireAdminKey, async (_req, res) => {
        try {
            await bumpTransactionFee();
        } catch (error: any) {
            logger.warn({ err: error }, 'Fee bump requested but unsupported');
            res.status(501).json({ error: error.message });
        }
    });

    return {
        router: v1router,
        setUp,
        startMetrics,
        updateMetrics,
        isReady: () => walletReady,
    };
}
