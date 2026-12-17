import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import pinoHttp from 'pino-http';
import { requestLogOptions } from '@didcid/mediator-kit/admin-requests';
import { register, Counter, Gauge, Histogram, collectDefaultMetrics } from 'prom-client';
import { readFileSync } from 'fs';
import { pathToFileURL } from 'url';
import config from './config.js';
import { createZcashClient } from './zcash-rpc.js';
import { deriveAccountKey } from './derivation.js';
import { WalletKeys } from '@didcid/mediator-kit/wallet-keys';
import {
    createFetchMnemonic,
    createLogger,
    createRequireAdminKey,
    createWalletService,
    prepareApp,
} from './wallet-service.js';


const logger = createLogger();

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

const walletBalanceConfirmed = new Gauge({
    name: 'wallet_balance_confirmed_zec',
    help: 'Confirmed wallet balance in ZEC',
});

const walletBalanceUnconfirmed = new Gauge({
    name: 'wallet_balance_unconfirmed_zec',
    help: 'Unconfirmed wallet balance in ZEC',
});

const walletUtxoCount = new Gauge({
    name: 'wallet_utxo_count',
    help: 'Number of unspent transaction outputs',
});

const walletFeeEstimate = new Gauge({
    name: 'wallet_fee_estimate_zat_per_vb',
    help: 'Current fee estimate in zats/vB',
});

const walletSendsTotal = new Counter({
    name: 'wallet_sends_total',
    help: 'Total send operations',
    labelNames: ['status'],
});

const walletSetupStatus = new Gauge({
    name: 'wallet_setup_status',
    help: 'Transparent wallet initialization status (1=ready, 0=not ready)',
});

const walletBlockHeight = new Gauge({
    name: 'wallet_zebra_block_height',
    help: 'Current block height from Zebra',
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

export const requireAdminKey = createRequireAdminKey(config);

export const fetchMnemonic = createFetchMnemonic(config);

async function main() {
    const app = express();
    const zecClient = createZcashClient();
    const keys = new WalletKeys(fetchMnemonic, mnemonic => deriveAccountKey(mnemonic, config.network));

    app.use(cors());
    if (process.env.NODE_ENV === 'production') {
        app.use((pinoHttp as any)(requestLogOptions(logger)));
    } else {
        app.use(morgan('dev'));
    }
    prepareApp(app, httpRequestsTotal, httpRequestDuration);

    const service = createWalletService({
        config,
        zecClient,
        keys,
        logger,
        metrics: {
            walletBalanceConfirmed,
            walletBalanceUnconfirmed,
            walletUtxoCount,
            walletFeeEstimate,
            walletSendsTotal,
            walletSetupStatus,
            walletBlockHeight,
        },
        serviceVersion: () => serviceVersion,
        serviceCommit,
    });

    await service.setUp();

    app.use('/api/v1', service.router);

    const server = app.listen(config.port, () => {
        logger.info(`Zcash wallet v${serviceVersion} (${serviceCommit}) running on port ${config.port}`);
        logger.info(`Network: ${config.network}`);
        logger.info(`Zebra RPC: ${config.zecHost}:${config.zecPort}`);
        logger.info(`Keymaster: ${config.keymasterURL}`);
    });

    const metricsApp = express();
    metricsApp.get('/metrics', async (_req, res) => {
        res.set('Content-Type', register.contentType);
        res.end(await register.metrics());
    });
    metricsApp.listen(config.metricsPort, () => {
        logger.info(`Metrics server on port ${config.metricsPort}`);
    });

    const shutdown = async () => {
        logger.info('Shutting down wallet service...');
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
