import express from 'express';
import pino from 'pino';
import { register, Counter, Gauge, Histogram, collectDefaultMetrics } from 'prom-client';
import { readFile } from 'fs/promises';
import { pathToFileURL } from 'url';
import config from './config.js';
import { configureWallet, getPaymentInfo, getWalletAddress, pinCid } from './filecoin-pin.js';
import { createFetchMnemonic, createMetricsApp, createRequireAdminKey, createWalletService, prepareApp } from './wallet-service.js';

const logger = pino({ level: process.env.LOG_LEVEL || 'info' });
collectDefaultMetrics();

const httpRequestsTotal = new Counter({
    name: 'filecoin_wallet_http_requests_total',
    help: 'Total HTTP requests',
    labelNames: ['method', 'route', 'status'],
});

const httpRequestDuration = new Histogram({
    name: 'filecoin_wallet_http_request_duration_seconds',
    help: 'HTTP request duration',
    labelNames: ['method', 'route'],
    buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 2, 5, 30, 120],
});

const walletVersionInfo = new Gauge({
    name: 'wallet_version_info',
    help: 'Service version information',
    labelNames: ['version', 'commit'],
});

const pinsTotal = new Counter({
    name: 'filecoin_wallet_pins_total',
    help: 'Total pin operations',
    labelNames: ['status'],
});

const walletSetupStatus = new Gauge({
    name: 'wallet_setup_status',
    help: 'Filecoin wallet initialization status (1=ready, 0=not ready)',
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

export const requireAdminKey = createRequireAdminKey(config);

export const fetchMnemonic = createFetchMnemonic(config);

async function main(): Promise<void> {
    const app = express();

    prepareApp(app, logger, { httpRequestsTotal, httpRequestDuration });

    const service = createWalletService({
        config,
        logger,
        wallet: { configureWallet, getWalletAddress, getPaymentInfo, pinCid },
        fetchMnemonic,
        metrics: { pinsTotal, walletSetupStatus },
        serviceVersion: () => serviceVersion,
        serviceCommit,
    });

    await service.setUp();

    app.use('/api/v1', service.router);

    const server = app.listen(config.port, () => {
        logger.info(`Filecoin wallet v${serviceVersion} on port ${config.port} (${config.network})`);
    });

    const metricsApp = createMetricsApp(register);
    metricsApp.listen(config.metricsPort, () => {
        logger.info(`Metrics server listening on port ${config.metricsPort}`);
    });

    const shutdown = () => {
        logger.info('Shutting down...');
        server.close(() => process.exit(0));
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch(error => {
        logger.error({ err: error }, 'Failed to start Filecoin wallet');
        process.exit(1);
    });
}
