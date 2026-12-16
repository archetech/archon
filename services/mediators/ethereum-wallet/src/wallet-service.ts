import express from 'express';
import { timingSafeEqual, createHash } from 'crypto';
import axios from 'axios';
import { Contract, JsonRpcProvider, formatEther, parseEther, isAddress } from 'ethers';
import pino, { type DestinationStream, type Logger } from 'pino';
import { redactJsonResponses, redactText } from '@didcid/mediator-kit/url-redaction';
import type { AppConfig } from './config.js';
import type { WalletKeys } from '@didcid/mediator-kit/wallet-keys';
import type { Wallet } from 'ethers';

export const ARCHON_ADMIN_HEADER = 'x-archon-admin-key';

export const ARCHON_REGISTRY_ABI = [
    'function anchorBatch(bytes32 batchHash, string batchDid, uint256 opCount)',
];

export interface GaugeLike {
    set(value: number): void;
}

export interface CounterLike {
    inc(labels: { status: string }): void;
}

export interface IntervalTimers {
    setInterval(task: () => void, ms: number): { unref(): unknown };
    clearInterval(handle: unknown): void;
}

export interface WalletServiceOptions {
    config: AppConfig;
    provider: JsonRpcProvider;
    keys: WalletKeys<Wallet>;
    logger: Logger;
    metrics: {
        walletBalanceConfirmed: GaugeLike;
        walletGasPrice: GaugeLike;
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

export function batchHashForDid(batchDid: string): string {
    return `0x${createHash('sha256').update(batchDid).digest('hex')}`;
}

export function bumpWei(previous?: bigint | null, current?: bigint | null): bigint | undefined {
    const bumpedPrevious = previous ? (previous * 125n / 100n) + 1n : undefined;
    const bumpedCurrent = current ? (current * 110n / 100n) + 1n : undefined;

    if (bumpedPrevious && bumpedCurrent) {
        return bumpedPrevious > bumpedCurrent ? bumpedPrevious : bumpedCurrent;
    }

    return bumpedPrevious ?? bumpedCurrent;
}

export function createWalletService(options: WalletServiceOptions) {
    const { config, provider, keys, logger, serviceVersion, serviceCommit } = options;
    const { walletBalanceConfirmed, walletGasPrice, walletSendsTotal, walletSetupStatus, walletBlockHeight } = options.metrics;
    const timers: IntervalTimers = options.timers ?? { setInterval, clearInterval };
    const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
    const requireAdminKey = createRequireAdminKey(config);
    const v1router = express.Router();

    // Handlers return the RPC client's error messages, which can contain its URL.
    v1router.use(redactJsonResponses([config.rpcUrl]));

    async function getConnectedWallet(provider: JsonRpcProvider) {
        return (await keys.get()).connect(provider);
    }

    let walletReady = false;
    let metricsStarted = false;

    async function setUp() {
        for (let attempt = 1; attempt <= 12; attempt++) {
            try {
                const wallet = await getConnectedWallet(provider);
                const network = await provider.getNetwork();
                if (Number(network.chainId) !== config.chainId) {
                    throw new Error(`RPC chain ID ${network.chainId} does not match configured chain ID ${config.chainId}`);
                }
                logger.info({ address: wallet.address, network: config.network, chainId: config.chainId }, 'Ethereum wallet ready');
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
                    const wallet = await getConnectedWallet(provider);
                    const network = await provider.getNetwork();

                    if (Number(network.chainId) !== config.chainId) {
                        throw new Error(`RPC chain ID ${network.chainId} does not match configured chain ID ${config.chainId}`);
                    }

                    logger.info({ address: wallet.address, network: config.network, chainId: config.chainId }, 'Ethereum wallet ready');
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
            const wallet = await getConnectedWallet(provider);
            const [balance, feeData, blockHeight] = await Promise.all([
                provider.getBalance(wallet.address),
                provider.getFeeData(),
                provider.getBlockNumber(),
            ]);
            walletBalanceConfirmed.set(Number(formatEther(balance)));
            walletBlockHeight.set(blockHeight);
            if (feeData.gasPrice) {
                walletGasPrice.set(Number(feeData.gasPrice));
            }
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
            const wallet = (await keys.load()).connect(provider);
            walletSetupStatus.set(1);
            // An operator repairing the wallet by hand reaches readiness through
            // this route, so it carries the same transition as the other two:
            // the address route stays refused and the gauges stay stale
            // otherwise.
            walletReady = true;
            startMetrics();
            res.json({ ok: true, address: wallet.address, network: config.network, chainId: config.chainId });
        } catch (error: any) {
            logger.error({ err: error }, 'Wallet setup failed');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.get('/wallet/balance', requireAdminKey, async (_req, res) => {
        try {
            const wallet = await getConnectedWallet(provider);
            const balanceWei = await provider.getBalance(wallet.address);
            res.json({
                balance: Number(formatEther(balanceWei)),
                balanceWei: balanceWei.toString(),
                network: config.network,
                chainId: config.chainId,
            });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to get balance');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.get('/wallet/address', requireAdminKey, async (_req, res) => {
        try {
            const wallet = await getConnectedWallet(provider);
            res.json({ address: wallet.address, network: config.network, chainId: config.chainId });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to get address');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.get('/wallet/fee-estimate', requireAdminKey, async (_req, res) => {
        try {
            const feeData = await provider.getFeeData();
            res.json({
                gasPrice: feeData.gasPrice?.toString(),
                maxFeePerGas: feeData.maxFeePerGas?.toString(),
                maxPriorityFeePerGas: feeData.maxPriorityFeePerGas?.toString(),
                network: config.network,
            });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to estimate fee');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.get('/wallet/info', requireAdminKey, async (_req, res) => {
        try {
            const wallet = await getConnectedWallet(provider);
            const [balanceWei, nonce, blockHeight] = await Promise.all([
                provider.getBalance(wallet.address),
                provider.getTransactionCount(wallet.address, 'pending'),
                provider.getBlockNumber(),
            ]);
            res.json({
                address: wallet.address,
                balance: Number(formatEther(balanceWei)),
                balanceWei: balanceWei.toString(),
                nonce,
                blockHeight,
                network: config.network,
                chainId: config.chainId,
                derivationPath: config.derivationPath,
            });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to get wallet info');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.post('/wallet/send', requireAdminKey, async (req, res) => {
        try {
            const { to, amount } = req.body;
            if (!to || typeof to !== 'string' || !isAddress(to)) {
                res.status(400).json({ error: 'Missing or invalid "to" address' });
                return;
            }
            if (!Number.isFinite(amount) || amount <= 0) {
                res.status(400).json({ error: 'Missing or invalid "amount" (ETH)' });
                return;
            }

            const wallet = await getConnectedWallet(provider);
            const tx = await wallet.sendTransaction({ to, value: parseEther(String(amount)) });
            walletSendsTotal.inc({ status: 'success' });
            res.json({ txid: tx.hash, hash: tx.hash, network: config.network });
        } catch (error: any) {
            walletSendsTotal.inc({ status: 'failed' });
            logger.error({ err: error }, 'Failed to send ETH');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.post('/wallet/anchor', requireAdminKey, async (req, res) => {
        try {
            const { contract, batchDid, batchHash, opCount } = req.body;
            if (!contract || typeof contract !== 'string' || !isAddress(contract)) {
                res.status(400).json({ error: 'Missing or invalid "contract" address' });
                return;
            }
            if (!batchDid || typeof batchDid !== 'string' || !batchDid.startsWith('did:cid:')) {
                res.status(400).json({ error: 'Missing or invalid "batchDid"' });
                return;
            }
            if (Buffer.from(batchDid, 'utf8').length > 128) {
                res.status(400).json({ error: 'batchDid exceeds 128 byte contract limit' });
                return;
            }

            const resolvedBatchHash = typeof batchHash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(batchHash)
                ? batchHash
                : batchHashForDid(batchDid);
            const resolvedOpCount = Number.isInteger(opCount) && opCount >= 0 ? opCount : 0;

            const wallet = await getConnectedWallet(provider);
            const registry = new Contract(contract, ARCHON_REGISTRY_ABI, wallet);
            const tx = await registry.anchorBatch(resolvedBatchHash, batchDid, resolvedOpCount);
            walletSendsTotal.inc({ status: 'success' });
            res.json({
                txid: tx.hash,
                hash: tx.hash,
                batchHash: resolvedBatchHash,
                network: config.network,
            });
        } catch (error: any) {
            walletSendsTotal.inc({ status: 'failed' });
            logger.error({ err: error }, 'Failed to anchor batch');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.post('/wallet/bump-fee', requireAdminKey, async (req, res) => {
        try {
            const { txid } = req.body;
            if (!txid || typeof txid !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(txid)) {
                res.status(400).json({ error: 'Missing or invalid "txid"' });
                return;
            }

            const [tx, receipt, feeData] = await Promise.all([
                provider.getTransaction(txid),
                provider.getTransactionReceipt(txid),
                provider.getFeeData(),
            ]);

            if (receipt) {
                res.json({
                    txid,
                    hash: txid,
                    confirmations: Math.max(0, (await provider.getBlockNumber()) - receipt.blockNumber + 1),
                    blockhash: receipt.blockHash,
                    blockNumber: receipt.blockNumber,
                    status: receipt.status,
                    network: config.network,
                });
                return;
            }

            if (!tx) {
                res.status(404).json({ error: 'Transaction not found' });
                return;
            }

            if (!tx.to) {
                res.status(400).json({ error: 'Cannot replace transaction without a recipient' });
                return;
            }

            const wallet = await getConnectedWallet(provider);
            const replacement: {
                to: string;
                data: string;
                value: bigint;
                nonce: number;
                gasLimit: bigint;
                gasPrice?: bigint;
                maxFeePerGas?: bigint;
                maxPriorityFeePerGas?: bigint;
            } = {
                to: tx.to,
                data: tx.data,
                value: tx.value,
                nonce: tx.nonce,
                gasLimit: tx.gasLimit,
            };

            if (tx.maxFeePerGas || tx.maxPriorityFeePerGas || feeData.maxFeePerGas) {
                const maxFeePerGas = bumpWei(tx.maxFeePerGas, feeData.maxFeePerGas ?? feeData.gasPrice);
                const maxPriorityFeePerGas = bumpWei(
                    tx.maxPriorityFeePerGas,
                    feeData.maxPriorityFeePerGas ?? feeData.gasPrice
                );
                if (maxFeePerGas) {
                    replacement.maxFeePerGas = maxFeePerGas;
                }
                if (maxPriorityFeePerGas) {
                    replacement.maxPriorityFeePerGas = maxPriorityFeePerGas;
                }
            } else {
                const gasPrice = bumpWei(tx.gasPrice, feeData.gasPrice);
                if (gasPrice) {
                    replacement.gasPrice = gasPrice;
                }
            }

            const bumped = await wallet.sendTransaction(replacement);
            walletSendsTotal.inc({ status: 'success' });
            res.json({ txid: bumped.hash, hash: bumped.hash, replaces: txid, network: config.network });
        } catch (error: any) {
            walletSendsTotal.inc({ status: 'failed' });
            logger.error({ err: error }, 'Failed to bump transaction fee');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.get('/wallet/transaction/:txid', requireAdminKey, async (req, res) => {
        try {
            const txid = Array.isArray(req.params.txid) ? req.params.txid[0] : req.params.txid;
            const [tx, receipt, blockHeight] = await Promise.all([
                provider.getTransaction(txid),
                provider.getTransactionReceipt(txid),
                provider.getBlockNumber(),
            ]);

            if (!tx && !receipt) {
                res.status(404).json({ error: 'Transaction not found' });
                return;
            }

            const confirmations = receipt ? Math.max(0, blockHeight - receipt.blockNumber + 1) : 0;
            res.json({
                txid,
                hash: txid,
                confirmations,
                blockhash: receipt?.blockHash,
                blockNumber: receipt?.blockNumber,
                status: receipt?.status,
                network: config.network,
            });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to get transaction');
            res.status(500).json({ error: error.message });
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
