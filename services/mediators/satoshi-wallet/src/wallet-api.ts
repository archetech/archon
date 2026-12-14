import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import pino from 'pino';
import pinoHttp from 'pino-http';
import { register, Counter, Gauge, Histogram, collectDefaultMetrics } from 'prom-client';
import { readFile } from 'fs/promises';
import { timingSafeEqual } from 'crypto';
import axios from 'axios';
import config from './config.js';
import { WalletRecovery } from './wallet-recovery.js';
import { redactUrl } from './url-redaction.js';
import {
    createBtcClient,
    setupWatchOnlyWallet,
    getBalance,
    getReceiveAddress,
    getTransactions,
    getUtxos,
    getTransaction,
    estimateFee,
    getWalletStatus,
    sendBtc,
    anchorData,
    bumpTransactionFee,
} from './btc-wallet.js';
import { deriveKeys } from './derivation.js';
import { WalletKeys } from './wallet-keys.js';

const logger = pino({ level: process.env.LOG_LEVEL || 'info' });

// Prometheus metrics
collectDefaultMetrics();

const httpRequestsTotal = new Counter({
    name: 'wallet_http_requests_total',
    help: 'Total HTTP requests',
    labelNames: ['method', 'route', 'status'],
});

const httpRequestDuration = new Histogram({
    name: 'wallet_http_request_duration_seconds',
    help: 'HTTP request duration',
    labelNames: ['method', 'route'],
    buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 2, 5],
});

const walletVersionInfo = new Gauge({
    name: 'wallet_version_info',
    help: 'Service version information',
    labelNames: ['version', 'commit'],
});

// Domain metrics
const walletBalanceConfirmed = new Gauge({
    name: 'wallet_balance_confirmed_btc',
    help: 'Confirmed wallet balance in BTC',
});

const walletBalanceUnconfirmed = new Gauge({
    name: 'wallet_balance_unconfirmed_btc',
    help: 'Unconfirmed wallet balance in BTC',
});

const walletUtxoCount = new Gauge({
    name: 'wallet_utxo_count',
    help: 'Number of unspent transaction outputs',
});

const walletFeeEstimate = new Gauge({
    name: 'wallet_fee_estimate_sat_per_vb',
    help: 'Current fee estimate in sat/vB',
});

const walletSendsTotal = new Counter({
    name: 'wallet_sends_total',
    help: 'Total send operations',
    labelNames: ['status'],
});

const walletSetupStatus = new Gauge({
    name: 'wallet_setup_status',
    help: 'Watch-only wallet initialization status (1=ready, 0=not ready)',
});

const walletBlockHeight = new Gauge({
    name: 'wallet_bitcoind_block_height',
    help: 'Current block height from bitcoind',
});

let serviceVersion = 'unknown';
const serviceCommit = (process.env.GIT_COMMIT || 'unknown').slice(0, 7);

readFile(new URL('../package.json', import.meta.url), 'utf-8').then(data => {
    const pkg = JSON.parse(data);
    serviceVersion = pkg.version;
    walletVersionInfo.set({ version: serviceVersion, commit: serviceCommit }, 1);
}).catch(() => {
    walletVersionInfo.set({ version: 'unknown', commit: serviceCommit }, 1);
});

const ARCHON_ADMIN_HEADER = 'x-archon-admin-key';

function normalizePath(path: string): string {
    return path
        .replace(/\/wallet\/transaction\/[^/]+/g, '/wallet/transaction/:txid');
}

function rpcDescription(): string {
    return config.btcRpcUrl ? redactUrl(config.btcRpcUrl) : `${config.btcHost}:${config.btcPort}`;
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

    if (keyBuf.length !== expectedBuf.length || !timingSafeEqual(keyBuf, expectedBuf)) {
        res.status(401).json({ error: 'Invalid admin API key' });
        return;
    }

    next();
}

async function fetchMnemonic(): Promise<string> {
    const headers: Record<string, string> = {};
    if (config.adminApiKey) {
        headers[ARCHON_ADMIN_HEADER] = config.adminApiKey;
    }
    const response = await axios.get(`${config.keymasterURL}/api/v1/wallet/mnemonic`, { headers });
    return response.data.mnemonic;
}

async function main() {
    const app = express();
    const v1router = express.Router();

    // Middleware
    app.use(cors());

    if (process.env.NODE_ENV === 'production') {
        app.use((pinoHttp as any)({ logger }));
    } else {
        app.use(morgan('dev'));
    }

    app.use(express.json());

    // Metrics tracking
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

    const btcClient = createBtcClient();
    const keys = new WalletKeys(fetchMnemonic, mnemonic => deriveKeys(mnemonic, config.network));

    // Auto-setup: create watch-only wallet on startup
    const maxRetries = 12;
    const retryIntervalMs = 30000;
    let metricsStarted = false;
    const recovery = new WalletRecovery({
        setup: async () => {
            const walletKeys = await keys.get();
            const result = await setupWatchOnlyWallet(btcClient, walletKeys, config.network);
            logger.info({ ...result }, 'Watch-only wallet ready');
            return result;
        },
        changed: ready => {
            walletSetupStatus.set(ready ? 1 : 0);
            if (ready) startMetrics();
        },
        retryFailed: error => {
            if (recovery.fatal) logger.error({ err: error }, 'Watch-only wallet recovery refused');
            else logger.debug({ err: error }, 'Watch-only wallet setup still failing');
        },
        retryIntervalMs,
    });
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            await recovery.setup();
            break;
        } catch (error: any) {
            // Fatal: the wallet watches a different seed's addresses. Retrying
            // cannot change that, and serving addresses from it would take funds
            // this node has no key for.
            if (error.name === 'DescriptorMismatchError') {
                logger.error(`Watch-only wallet does not match the current mnemonic: ${error.message}`);
                break;
            }

            // Fatal: bitcoind lacks sqlite support — descriptor wallets won't work
            if (error.message?.includes('sqlite')) {
                logger.error(`Bitcoin node does not support descriptor wallets: ${error.message}`);
                logger.error('Upgrade Bitcoin Core to a build with sqlite support');
                break;
            }
            if (attempt === maxRetries) {
                logger.error({ err: error }, `Wallet setup failed after ${maxRetries} attempts, starting without wallet`);
                break;
            }
            logger.warn(`Wallet setup attempt ${attempt}/${maxRetries} failed: ${error.message}. Retrying in 10s...`);
            await new Promise(resolve => setTimeout(resolve, 10000));
        }
    }
    if (!recovery.ready) {
        logger.warn('Wallet service starting without an active watch-only wallet');
    }

    recovery.start();

    function walletUnloaded(error: unknown): boolean {
        if (config.backend !== 'core') return false;
        const wasReady = recovery.ready;
        const unloaded = recovery.walletUnloaded(error);
        if (unloaded && wasReady) logger.warn('Bitcoin Core wallet unloaded; scheduling recovery');
        return unloaded;
    }

    function walletError(res: express.Response, error: any): void {
        const unloaded = walletUnloaded(error);
        res.status(unloaded ? 503 : 500).json({
            error: unloaded ? recovery.descriptorMismatch ?? 'Bitcoin Core wallet unavailable; setup required or recovering' : error.message,
        });
    }

    // Periodic metrics collection (every 60s)
    async function updateMetrics() {
        try {
            const walletKeys = config.backend === 'alchemy' ? await keys.get() : undefined;
            const balance = await getBalance(btcClient, walletKeys);
            walletBalanceConfirmed.set(balance.balance);
            walletBalanceUnconfirmed.set(balance.unconfirmed_balance);

            const utxos = await getUtxos(btcClient, 0, walletKeys);
            walletUtxoCount.set(utxos.length);

            const fee = await estimateFee(btcClient);
            if (fee.feerate) {
                // feerate is BTC/kB, convert to sat/vB
                walletFeeEstimate.set((fee.feerate / 1000) * 1e8);
            }

            const blockchainInfo = await btcClient.command('getblockcount') as number;
            walletBlockHeight.set(blockchainInfo);
        } catch (error: any) {
            walletUnloaded(error);
            logger.debug({ err: error }, 'Metrics update failed');
        }
    }

    // Start once after the first successful setup. Keep polling through later
    // outages so the same collector also detects an idle Core wallet unload.

    function startMetrics() {
        if (metricsStarted) {
            return;
        }
        metricsStarted = true;
        void updateMetrics();
        setInterval(updateMetrics, 60_000);
    }

    // Health / version
    v1router.get('/wallet/version', (_req, res) => {
        res.json({ version: serviceVersion, commit: serviceCommit });
    });

    // Setup: create watch-only wallet and import descriptors
    v1router.post('/wallet/setup', requireAdminKey, async (_req, res) => {
        try {
            await keys.load();
            const result = await recovery.setup();
            res.json({ ok: true, network: config.network, ...result });
        } catch (error: any) {
            logger.error({ err: error }, 'Wallet setup failed');
            res.status(500).json({ error: error.message });
        }
    });

    // Balance
    v1router.get('/wallet/balance', requireAdminKey, async (_req, res) => {
        try {
            const walletKeys = config.backend === 'alchemy' ? await keys.get() : undefined;
            const balance = await getBalance(btcClient, walletKeys);
            res.json({ ...balance, network: config.network });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to get balance');
            walletError(res, error);
        }
    });

    // Receive address
    v1router.get('/wallet/address', requireAdminKey, async (_req, res) => {
        // Refusing is the point of the check: an address served from a wallet
        // built on another seed accepts funds nothing here can spend. Setup
        // failing for any other reason leaves the wallet equally unvalidated,
        // and bitcoind will still answer from whatever descriptors it holds.
        if (!recovery.ready) {
            res.status(503).json({
                error: recovery.descriptorMismatch ?? 'Watch-only wallet is not set up; refusing to serve an address',
            });
            return;
        }

        try {
            const walletKeys = config.backend === 'alchemy' ? await keys.get() : undefined;
            const address = await getReceiveAddress(btcClient, walletKeys, config.network);
            res.json({ address, network: config.network });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to get address');
            walletError(res, error);
        }
    });

    // Transaction history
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

            const walletKeys = config.backend === 'alchemy' ? await keys.get() : undefined;
            const transactions = await getTransactions(btcClient, count, skip, walletKeys);
            res.json({ transactions, network: config.network });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to get transactions');
            walletError(res, error);
        }
    });

    // UTXOs
    v1router.get('/wallet/utxos', requireAdminKey, async (req, res) => {
        try {
            const minconf = req.query.minconf ? parseInt(req.query.minconf as string) : 1;

            if (!Number.isFinite(minconf) || minconf < 0) {
                res.status(400).json({ error: 'Invalid "minconf" parameter' });
                return;
            }

            const walletKeys = config.backend === 'alchemy' ? await keys.get() : undefined;
            const utxos = await getUtxos(btcClient, minconf, walletKeys);
            res.json({ utxos, network: config.network });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to get UTXOs');
            walletError(res, error);
        }
    });

    // Fee estimate
    v1router.get('/wallet/fee-estimate', requireAdminKey, async (req, res) => {
        try {
            const blocks = req.query.blocks ? parseInt(req.query.blocks as string) : undefined;

            if (blocks !== undefined && (!Number.isFinite(blocks) || blocks < 1)) {
                res.status(400).json({ error: 'Invalid "blocks" parameter' });
                return;
            }

            const estimate = await estimateFee(btcClient, blocks);
            res.json({ ...estimate, network: config.network });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to estimate fee');
            walletError(res, error);
        }
    });

    // Wallet info / status
    v1router.get('/wallet/info', requireAdminKey, async (_req, res) => {
        try {
            const walletKeys = config.backend === 'alchemy' ? undefined : await keys.get();
            const status = await getWalletStatus(btcClient, walletKeys);
            res.json(status);
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to get wallet info');
            walletError(res, error);
        }
    });

    // Send BTC
    v1router.post('/wallet/send', requireAdminKey, async (req, res) => {
        try {
            const { to, amount, feeRate, subtractFee } = req.body;

            if (!to || typeof to !== 'string') {
                res.status(400).json({ error: 'Missing or invalid "to" address' });
                return;
            }

            if (!Number.isFinite(amount) || amount <= 0) {
                res.status(400).json({ error: 'Missing or invalid "amount" (BTC)' });
                return;
            }

            const walletKeys = await keys.get();
            const result = await sendBtc(btcClient, walletKeys, config.network, to, amount, feeRate, subtractFee);
            walletSendsTotal.inc({ status: 'success' });
            res.json({ ...result, network: config.network });
        } catch (error: any) {
            walletSendsTotal.inc({ status: 'failed' });
            logger.error({ err: error }, 'Failed to send BTC');
            walletError(res, error);
        }
    });

    // Anchor OP_RETURN data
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

            const walletKeys = await keys.get();
            const result = await anchorData(btcClient, walletKeys, config.network, data, feeRate);
            walletSendsTotal.inc({ status: 'success' });
            res.json({ ...result, network: config.network });
        } catch (error: any) {
            walletSendsTotal.inc({ status: 'failed' });
            logger.error({ err: error }, 'Failed to anchor data');
            walletError(res, error);
        }
    });

    // Transaction status
    v1router.get('/wallet/transaction/:txid', requireAdminKey, async (req, res) => {
        try {
            const txid = req.params.txid;
            if (typeof txid !== 'string' || !txid) {
                res.status(400).json({ error: 'Missing or invalid "txid"' });
                return;
            }

            const tx = await getTransaction(btcClient, txid);
            res.json({
                txid: tx.txid,
                confirmations: tx.confirmations,
                blockhash: tx.blockhash,
                fee: tx.fee,
                network: config.network,
            });
        } catch (error: any) {
            if (error.message?.includes('Invalid or non-wallet transaction')) {
                res.status(404).json({ error: 'Transaction not found in wallet' });
                return;
            }
            logger.error({ err: error }, 'Failed to get transaction');
            walletError(res, error);
        }
    });

    // RBF fee bump
    v1router.post('/wallet/bump-fee', requireAdminKey, async (req, res) => {
        try {
            const { txid, feeRate } = req.body;

            if (!txid || typeof txid !== 'string') {
                res.status(400).json({ error: 'Missing or invalid "txid"' });
                return;
            }

            const walletKeys = await keys.get();
            const result = await bumpTransactionFee(btcClient, walletKeys, config.network, txid, feeRate);
            res.json({ ...result, network: config.network });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to bump fee');
            walletError(res, error);
        }
    });

    // Mount routes
    app.use('/api/v1', v1router);

    // Start API server
    const server = app.listen(config.port, () => {
        logger.info(`Wallet v${serviceVersion} (${serviceCommit}) running on port ${config.port}`);
        logger.info(`Network: ${config.network}`);
        logger.info(`Wallet backend: ${config.backend}`);
        logger.info(`Bitcoin RPC: ${rpcDescription()}`);
        if (config.utxoUrl) {
            logger.info(`UTXO API: ${redactUrl(config.utxoUrl)}`);
        }
        logger.info(`Keymaster: ${config.keymasterURL}`);
    });

    // Metrics server
    const metricsApp = express();
    metricsApp.get('/metrics', async (_req, res) => {
        res.set('Content-Type', register.contentType);
        res.end(await register.metrics());
    });
    metricsApp.listen(config.metricsPort, () => {
        logger.info(`Metrics server on port ${config.metricsPort}`);
    });

    // Graceful shutdown
    const shutdown = async () => {
        logger.info('Shutting down wallet service...');
        recovery.stop();
        server.close(() => {
            logger.info('Server closed');
            process.exit(0);
        });
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}

main().catch((error) => {
    logger.error('Failed to start wallet service:', error);
    process.exit(1);
});
