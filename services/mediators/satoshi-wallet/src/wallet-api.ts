import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import pinoHttp from 'pino-http';
import { requestLogOptions } from '@didcid/mediator-kit/admin-requests';
import { register, Counter, Gauge, Histogram, collectDefaultMetrics } from 'prom-client';
import { readFileSync } from 'fs';
import { pathToFileURL } from 'url';
import config from './config.js';
import { WalletRecovery } from './wallet-recovery.js';
import { redactUrl } from '@didcid/mediator-kit/url-redaction';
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
import { WalletKeys } from '@didcid/mediator-kit/wallet-keys';
import {
    createFetchMnemonic,
    createLogger,
    createWalletService,
    normalizePath,
    setUpAtStart,
} from './wallet-service.js';

const logger = createLogger([config.btcRpcUrl, config.utxoUrl]);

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

// Read synchronously so that the version is known before main() logs it.
try {
    serviceVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8')).version;
} catch {
    serviceVersion = 'unknown';
}
walletVersionInfo.set({ version: serviceVersion, commit: serviceCommit }, 1);

function rpcDescription(): string {
    return config.btcRpcUrl ? redactUrl(config.btcRpcUrl) : `${config.btcHost}:${config.btcPort}`;
}

const fetchMnemonic = createFetchMnemonic(config);

async function main() {
    const app = express();

    // Middleware
    app.use(cors());

    if (process.env.NODE_ENV === 'production') {
        app.use((pinoHttp as any)(requestLogOptions(logger)));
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
    const recovery = new WalletRecovery({
        setup: async () => {
            const walletKeys = await keys.get();
            const result = await setupWatchOnlyWallet(btcClient, walletKeys, config.network);
            logger.info({ ...result }, 'Watch-only wallet ready');
            return result;
        },
        changed: ready => {
            walletSetupStatus.set(ready ? 1 : 0);
            if (ready) service.startMetrics();
        },
        retryFailed: error => {
            if (recovery.fatal) logger.error({ err: error }, 'Watch-only wallet recovery refused');
            else logger.debug({ err: error }, 'Watch-only wallet setup still failing');
        },
        retryIntervalMs,
    });
    const service = createWalletService({
        config,
        btcClient,
        keys,
        recovery,
        ops: {
            getBalance,
            getReceiveAddress,
            getTransactions,
            getUtxos,
            estimateFee,
            getWalletStatus,
            getTransaction,
            sendBtc,
            anchorData,
            bumpTransactionFee,
        },
        logger,
        metrics: {
            balanceConfirmed: walletBalanceConfirmed,
            balanceUnconfirmed: walletBalanceUnconfirmed,
            utxoCount: walletUtxoCount,
            feeEstimate: walletFeeEstimate,
            blockHeight: walletBlockHeight,
            sendsTotal: walletSendsTotal,
        },
        serviceVersion: () => serviceVersion,
        serviceCommit,
    });
    await setUpAtStart(recovery, logger, maxRetries);

    recovery.start();

    // Mount routes
    app.use('/api/v1', service.router);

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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((error) => {
        logger.error({ err: error }, 'Failed to start wallet service');
        process.exit(1);
    });
}
