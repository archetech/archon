import express from 'express';
import { timingSafeEqual, createHash } from 'crypto';
import axios from 'axios';
import {
    Connection,
    Finality,
    Keypair,
    LAMPORTS_PER_SOL,
    PublicKey,
    SystemProgram,
    Transaction,
    TransactionInstruction,
} from '@solana/web3.js';
import pino, { type DestinationStream, type Logger } from 'pino';
import { redactJsonResponses, redactText } from '@didcid/mediator-kit/url-redaction';
import type { AppConfig } from './config.js';
import type { WalletKeys } from '@didcid/mediator-kit/wallet-keys';

export const ARCHON_ADMIN_HEADER = 'x-archon-admin-key';
export const ARCHON_MEMO_PREFIX = 'ARCHON_BATCH_V1:';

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
    connection: Connection;
    registrySigner: Keypair;
    keys: WalletKeys<Keypair>;
    logger: Logger;
    metrics: {
        walletBalanceConfirmed: GaugeLike;
        walletSendsTotal: CounterLike;
        walletSetupStatus: GaugeLike;
        walletSlotHeight: GaugeLike;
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

export function lamportsToSol(lamports: bigint): number {
    return Number(lamports) / LAMPORTS_PER_SOL;
}

export function rpcNumber(value: bigint | number): number {
    const number = Number(value);
    if (!Number.isSafeInteger(number)) {
        throw new RangeError('Solana RPC integer exceeds the safe number range');
    }
    return number;
}

// Reads JSON request bodies and writes the bigints that @solana/web3.js v3
// returns as numbers in responses.
export function readsJson(app: express.Express) {
    app.use(express.json());
    app.set('json replacer', (_key: string, value: unknown) =>
        typeof value === 'bigint' ? rpcNumber(value) : value);
}

export function buildMemo(batchDid: string, batchHash: string, opCount: number): string {
    return `${ARCHON_MEMO_PREFIX}${JSON.stringify({ batchHash, batchDid, opCount })}`;
}

export async function defaultRegistryKeypair(config: Pick<AppConfig, 'chain' | 'memoProgramId'>): Promise<Keypair> {
    const seed = createHash('sha256')
        .update('archon-solana-registry-signer-v1')
        .update(config.chain)
        .update(config.memoProgramId)
        .digest();
    return Keypair.fromSeed(seed);
}

export function createWalletService(options: WalletServiceOptions) {
    const { config, connection, registrySigner, keys, logger, serviceVersion, serviceCommit } = options;
    const { walletBalanceConfirmed, walletSendsTotal, walletSetupStatus, walletSlotHeight } = options.metrics;
    const timers: IntervalTimers = options.timers ?? { setInterval, clearInterval };
    const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
    const requireAdminKey = createRequireAdminKey(config);
    const v1router = express.Router();

    // Handlers return the RPC client's error messages, which can contain its URL.
    v1router.use(redactJsonResponses([config.rpcUrl]));
    const memoProgramId = new PublicKey(config.memoProgramId);
    const registryAddress = new PublicKey(config.registryAddress);

    function transactionFinality(): Finality {
        return config.commitment === 'finalized' ? 'finalized' : 'confirmed';
    }

    let walletReady = false;
    let metricsStarted = false;

    async function setUp() {
        for (let attempt = 1; attempt <= 12; attempt++) {
            try {
                const keypair = await keys.get();
                await connection.getVersion();
                logger.info({ address: keypair.publicKey.toBase58(), network: config.network }, 'Solana wallet ready');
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
                    const keypair = await keys.get();
                    await connection.getVersion();
                    logger.info({ address: keypair.publicKey.toBase58(), network: config.network }, 'Solana wallet ready');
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
            const keypair = await keys.get();
            const [balance, slot] = await Promise.all([
                connection.getBalance(keypair.publicKey, config.commitment),
                connection.getSlot(config.commitment),
            ]);
            walletBalanceConfirmed.set(lamportsToSol(balance));
            walletSlotHeight.set(rpcNumber(slot));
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
            const keypair = await keys.load();
            walletSetupStatus.set(1);
            // An operator repairing the wallet by hand reaches readiness through
            // this route, so it carries the same transition as the other two:
            // the address route stays refused and the gauges stay stale
            // otherwise.
            walletReady = true;
            startMetrics();
            res.json({ ok: true, address: keypair.publicKey.toBase58(), network: config.network });
        } catch (error: any) {
            logger.error({ err: error }, 'Wallet setup failed');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.get('/wallet/balance', requireAdminKey, async (_req, res) => {
        try {
            const keypair = await keys.get();
            const balanceLamports = await connection.getBalance(keypair.publicKey, config.commitment);
            res.json({
                balance: lamportsToSol(balanceLamports),
                balanceLamports: balanceLamports.toString(),
                network: config.network,
            });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to get balance');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.get('/wallet/address', requireAdminKey, async (_req, res) => {
        try {
            const keypair = await keys.get();
            res.json({ address: keypair.publicKey.toBase58(), network: config.network });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to get address');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.get('/wallet/info', requireAdminKey, async (_req, res) => {
        try {
            const keypair = await keys.get();
            const [balanceLamports, slot] = await Promise.all([
                connection.getBalance(keypair.publicKey, config.commitment),
                connection.getSlot(config.commitment),
            ]);
            res.json({
                address: keypair.publicKey.toBase58(),
                balance: lamportsToSol(balanceLamports),
                balanceLamports: balanceLamports.toString(),
                slot: rpcNumber(slot),
                network: config.network,
                derivationPath: config.derivationPath,
            });
        } catch (error: any) {
            logger.error({ err: error }, 'Failed to get wallet info');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.post('/wallet/airdrop', requireAdminKey, async (req, res) => {
        try {
            if (config.network === 'mainnet-beta') {
                res.status(400).json({ error: 'Airdrop is not available on mainnet-beta' });
                return;
            }

            const keypair = await keys.get();
            const sol = Number(req.body?.amount ?? 1);
            if (!Number.isFinite(sol) || sol <= 0) {
                res.status(400).json({ error: 'Missing or invalid "amount" (SOL)' });
                return;
            }

            const signature = await connection.requestAirdrop(keypair.publicKey, Math.floor(sol * LAMPORTS_PER_SOL));
            walletSendsTotal.inc({ status: 'success' });
            res.json({ txid: signature, signature, network: config.network });
        } catch (error: any) {
            walletSendsTotal.inc({ status: 'failed' });
            logger.error({ err: error }, 'Failed to request airdrop');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.post('/wallet/send', requireAdminKey, async (req, res) => {
        try {
            const { to, amount } = req.body;
            if (!to || typeof to !== 'string') {
                res.status(400).json({ error: 'Missing or invalid "to" address' });
                return;
            }
            const toPubkey = new PublicKey(to);
            if (!Number.isFinite(amount) || amount <= 0) {
                res.status(400).json({ error: 'Missing or invalid "amount" (SOL)' });
                return;
            }

            const keypair = await keys.get();
            const transaction = new Transaction().add(SystemProgram.transfer({
                fromPubkey: keypair.publicKey,
                toPubkey,
                lamports: Math.floor(Number(amount) * LAMPORTS_PER_SOL),
            }));
            const signature = await connection.sendTransaction(transaction, [keypair], { preflightCommitment: config.commitment });
            walletSendsTotal.inc({ status: 'success' });
            res.json({ txid: signature, signature, network: config.network });
        } catch (error: any) {
            walletSendsTotal.inc({ status: 'failed' });
            logger.error({ err: error }, 'Failed to send SOL');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.post('/wallet/anchor', requireAdminKey, async (req, res) => {
        try {
            const { batchDid, batchHash, opCount } = req.body;
            if (!batchDid || typeof batchDid !== 'string' || !batchDid.startsWith('did:cid:')) {
                res.status(400).json({ error: 'Missing or invalid "batchDid"' });
                return;
            }
            const resolvedBatchHash = typeof batchHash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(batchHash)
                ? batchHash
                : batchHashForDid(batchDid);
            const resolvedOpCount = Number.isInteger(opCount) && opCount >= 0 ? opCount : 0;
            const memo = buildMemo(batchDid, resolvedBatchHash, resolvedOpCount);
            if (Buffer.byteLength(memo, 'utf8') > 256) {
                res.status(400).json({ error: 'Archon memo exceeds 256 byte limit' });
                return;
            }

            const keypair = await keys.get();
            const transaction = new Transaction().add(new TransactionInstruction({
                keys: [{ pubkey: registryAddress, isSigner: true, isWritable: false }],
                programId: memoProgramId,
                data: Buffer.from(memo, 'utf8'),
            }));
            const signature = await connection.sendTransaction(transaction, [keypair, registrySigner], { preflightCommitment: config.commitment });
            walletSendsTotal.inc({ status: 'success' });
            res.json({
                txid: signature,
                signature,
                batchHash: resolvedBatchHash,
                network: config.network,
            });
        } catch (error: any) {
            walletSendsTotal.inc({ status: 'failed' });
            logger.error({ err: error }, 'Failed to anchor batch');
            res.status(500).json({ error: error.message });
        }
    });

    v1router.get('/wallet/transaction/:txid', requireAdminKey, async (req, res) => {
        try {
            const txid = Array.isArray(req.params.txid) ? req.params.txid[0] : req.params.txid;
            const [status, transaction] = await Promise.all([
                connection.getSignatureStatuses([txid], { searchTransactionHistory: true }),
                connection.getTransaction(txid, {
                    commitment: transactionFinality(),
                    maxSupportedTransactionVersion: 0,
                }),
            ]);
            const value = status.value[0];

            if (!value && !transaction) {
                res.status(404).json({ error: 'Transaction not found' });
                return;
            }

            const confirmed = value?.confirmationStatus === 'confirmed' || value?.confirmationStatus === 'finalized';
            res.json({
                txid,
                signature: txid,
                confirmations: confirmed ? 1 : 0,
                confirmationStatus: value?.confirmationStatus,
                err: value?.err,
                slot: value?.slot !== undefined ? rpcNumber(value.slot)
                    : transaction ? rpcNumber(transaction.slot) : undefined,
                blockTime: transaction?.blockTime == null ? transaction?.blockTime : rpcNumber(transaction.blockTime),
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
