import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import pino from 'pino';
import pinoHttp from 'pino-http';
import { register, Counter, Gauge, Histogram, collectDefaultMetrics } from 'prom-client';
import { readFile } from 'fs/promises';
import { Connection } from '@solana/web3.js';
import config from './config.js';
import { deriveKeypair } from './derivation.js';
import { WalletKeys } from './wallet-keys.js';
import {
    createFetchMnemonic,
    createWalletService,
    defaultRegistryKeypair,
    normalizePath,
    rpcNumber,
} from './wallet-service.js';

const logger = pino({ level: process.env.LOG_LEVEL || 'info' });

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
    name: 'wallet_balance_confirmed_sol',
    help: 'Wallet balance in SOL',
});

const walletSendsTotal = new Counter({
    name: 'wallet_sends_total',
    help: 'Total send operations',
    labelNames: ['status'],
});

const walletSetupStatus = new Gauge({
    name: 'wallet_setup_status',
    help: 'Solana wallet initialization status (1=ready, 0=not ready)',
});

const walletSlotHeight = new Gauge({
    name: 'wallet_solana_slot_height',
    help: 'Current Solana slot height',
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


const fetchMnemonic = createFetchMnemonic(config);

async function main() {
    const app = express();
    const connection = new Connection(config.rpcUrl, config.commitment);
    const registrySigner = await defaultRegistryKeypair(config);
    const keys = new WalletKeys(fetchMnemonic, mnemonic => deriveKeypair(mnemonic, config.derivationPath));

    app.use(cors());
    if (process.env.NODE_ENV === 'production') {
        app.use((pinoHttp as any)({ logger }));
    } else {
        app.use(morgan('dev'));
    }
    app.use(express.json());
    app.set('json replacer', (_key: string, value: unknown) =>
        typeof value === 'bigint' ? rpcNumber(value) : value);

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
        connection,
        registrySigner,
        keys,
        logger,
        metrics: { walletBalanceConfirmed, walletSendsTotal, walletSetupStatus, walletSlotHeight },
        serviceVersion: () => serviceVersion,
        serviceCommit,
    });

    await service.setUp();

    app.use('/api/v1', service.router);

    const server = app.listen(config.port, () => {
        logger.info(`Solana wallet v${serviceVersion} (${serviceCommit}) running on port ${config.port}`);
        logger.info(`Network: ${config.network}`);
        logger.info(`RPC: ${config.rpcUrl}`);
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
            process.exit(0);
        });
    };

    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
}

main().catch(err => {
    logger.error({ err }, 'Fatal error');
    process.exit(1);
});
