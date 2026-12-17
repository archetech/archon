import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import pinoHttp from 'pino-http';
import { requestLogOptions } from '@didcid/mediator-kit/admin-requests';
import { register, Counter, Gauge, Histogram, collectDefaultMetrics } from 'prom-client';
import { readFileSync } from 'fs';
import { pathToFileURL } from 'url';
import { JsonRpcProvider } from 'ethers';
import type { Logger } from 'pino';
import config, { type AppConfig } from './config.js';
import { redactUrl } from '@didcid/mediator-kit/url-redaction';
import { deriveWallet } from './derivation.js';
import { WalletKeys } from '@didcid/mediator-kit/wallet-keys';
import { createFetchMnemonic, createLogger, createWalletService, normalizePath } from './wallet-service.js';

const logger = createLogger([config.rpcUrl]);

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
    name: 'wallet_balance_confirmed_eth',
    help: 'Wallet balance in ETH',
});

const walletGasPrice = new Gauge({
    name: 'wallet_fee_estimate_wei',
    help: 'Current gas price estimate in wei',
});

const walletSendsTotal = new Counter({
    name: 'wallet_sends_total',
    help: 'Total send operations',
    labelNames: ['status'],
});

const walletSetupStatus = new Gauge({
    name: 'wallet_setup_status',
    help: 'Ethereum wallet initialization status (1=ready, 0=not ready)',
});

const walletBlockHeight = new Gauge({
    name: 'wallet_eth_block_height',
    help: 'Current Ethereum block height',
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

const fetchMnemonic = createFetchMnemonic(config);

const keys = new WalletKeys(fetchMnemonic, mnemonic => deriveWallet(mnemonic, config.derivationPath));

export function logStartup(logger: Logger, config: AppConfig): void {
    logger.info(`Ethereum wallet v${serviceVersion} (${serviceCommit}) running on port ${config.port}`);
    logger.info(`Network: ${config.network} (${config.chainId})`);
    logger.info(`RPC: ${redactUrl(config.rpcUrl)}`);
    logger.info(`Keymaster: ${config.keymasterURL}`);
}

async function main() {
    const app = express();
    const provider = new JsonRpcProvider(config.rpcUrl, config.chainId);

    app.use(cors());
    if (process.env.NODE_ENV === 'production') {
        app.use((pinoHttp as any)(requestLogOptions(logger)));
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

    const service = createWalletService({
        config,
        provider,
        keys,
        logger,
        metrics: { walletBalanceConfirmed, walletGasPrice, walletSendsTotal, walletSetupStatus, walletBlockHeight },
        serviceVersion: () => serviceVersion,
        serviceCommit,
    });

    await service.setUp();

    app.use('/api/v1', service.router);

    const server = app.listen(config.port, () => logStartup(logger, config));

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
