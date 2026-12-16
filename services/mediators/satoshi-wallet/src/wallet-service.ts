import express from 'express';
import { timingSafeEqual } from 'crypto';
import axios from 'axios';
import pino, { type DestinationStream, type Logger } from 'pino';
import { redactJsonResponses, redactText } from '@didcid/mediator-kit/url-redaction';
import type { AppConfig, WalletNetwork } from './config.js';
import type { WalletRecovery } from './wallet-recovery.js';
import type { WalletKeys } from '@didcid/mediator-kit/wallet-keys';

// The wallet operations the routes call, as `btc-wallet.ts` exports them. They
// are passed in so that this module does not load the Bitcoin Core client.
export interface WalletOps<C, K> {
    getBalance(btcClient: C, keys?: K): Promise<{ balance: number; unconfirmed_balance: number }>;
    getReceiveAddress(btcClient: C, keys: K | undefined, network: WalletNetwork): Promise<string>;
    getTransactions(btcClient: C, count: number, skip: number, keys?: K): Promise<unknown[]>;
    getUtxos(btcClient: C, minconf: number, keys?: K): Promise<unknown[]>;
    estimateFee(btcClient: C, blocks?: number): Promise<{ feerate?: number }>;
    getWalletStatus(btcClient: C, keys?: K): Promise<object>;
    getTransaction(btcClient: C, txid: string): Promise<{ txid: string; confirmations: number; blockhash?: string; fee?: number }>;
    sendBtc(btcClient: C, keys: K, network: WalletNetwork, to: string, amountBtc: number, feeRate?: number, subtractFee?: boolean): Promise<{ txid: string; fee: number }>;
    anchorData(btcClient: C, keys: K, network: WalletNetwork, data: string, feeRate?: number): Promise<{ txid: string; fee: number }>;
    bumpTransactionFee(btcClient: C, keys: K, network: WalletNetwork, txid: string, feeRate?: number): Promise<{ txid: string; fee: number }>;
}

export interface GaugeLike {
    set(value: number): void;
}

export interface CounterLike {
    inc(labels: { status: string }): void;
}

export interface WalletServiceOptions<C, K, R extends object> {
    config: AppConfig;
    btcClient: C;
    keys: WalletKeys<K>;
    recovery: WalletRecovery<R>;
    ops: WalletOps<C, K>;
    logger: Logger;
    metrics: {
        balanceConfirmed: GaugeLike;
        balanceUnconfirmed: GaugeLike;
        utxoCount: GaugeLike;
        feeEstimate: GaugeLike;
        blockHeight: GaugeLike;
        sendsTotal: CounterLike;
    };
    serviceVersion: () => string;
    serviceCommit: string;
    // Runs the metrics update every `ms`; setInterval unless a test passes its own.
    schedule?: (task: () => void, ms: number) => unknown;
}

export const ARCHON_ADMIN_HEADER = 'x-archon-admin-key';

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
    return path
        .replace(/\/wallet\/transaction\/[^/]+/g, '/wallet/transaction/:txid');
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

export function createFetchMnemonic(config: Pick<AppConfig, 'adminApiKey' | 'keymasterURL'>) {
    return async function fetchMnemonic(): Promise<string> {
        const headers: Record<string, string> = {};
        if (config.adminApiKey) {
            headers[ARCHON_ADMIN_HEADER] = config.adminApiKey;
        }
        const response = await axios.get(`${config.keymasterURL}/api/v1/wallet/mnemonic`, { headers });
        return response.data.mnemonic;
    };
}

// Sets up the watch-only wallet at startup, trying up to `maxRetries` times.
// Gives up at once on a failure that retrying cannot change.
export async function setUpAtStart<R>(
    recovery: WalletRecovery<R>,
    logger: Logger,
    maxRetries = 12,
    sleep: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms)),
): Promise<void> {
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
            await sleep(10000);
        }
    }
    if (!recovery.ready) {
        logger.warn('Wallet service starting without an active watch-only wallet');
    }
}

export function createWalletService<C extends { command(method: string, ...args: any[]): Promise<any> }, K, R extends object>(
    options: WalletServiceOptions<C, K, R>,
) {
    const { config, btcClient, keys, recovery, logger, serviceCommit } = options;
    const {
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
    } = options.ops;
    const {
        balanceConfirmed: walletBalanceConfirmed,
        balanceUnconfirmed: walletBalanceUnconfirmed,
        utxoCount: walletUtxoCount,
        feeEstimate: walletFeeEstimate,
        blockHeight: walletBlockHeight,
        sendsTotal: walletSendsTotal,
    } = options.metrics;
    const schedule = options.schedule ?? ((task: () => void, ms: number) => setInterval(task, ms));
    const requireAdminKey = createRequireAdminKey(config);
    const v1router = express.Router();

    // Handlers return the RPC client's error messages, which can contain its URL.
    v1router.use(redactJsonResponses([config.btcRpcUrl, config.utxoUrl]));
    let metricsStarted = false;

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
        schedule(updateMetrics, 60_000);
    }

    // Health / version
    v1router.get('/wallet/version', (_req, res) => {
        res.json({ version: options.serviceVersion(), commit: serviceCommit });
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

    return { router: v1router, startMetrics, updateMetrics, walletUnloaded };
}
