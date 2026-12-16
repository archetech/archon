import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import request from 'supertest';
import {
    ARCHON_ADMIN_HEADER,
    ARCHON_REGISTRY_ABI,
    batchHashForDid,
    bumpWei,
    createFetchMnemonic,
    createLogger,
    createRequireAdminKey,
    createWalletService,
    normalizePath,
    type IntervalTimers,
    type WalletServiceOptions,
} from '../../services/mediators/ethereum-wallet/src/wallet-service.ts';
import { deriveWallet } from '../../services/mediators/ethereum-wallet/src/derivation.ts';
import { logStartup } from '../../services/mediators/ethereum-wallet/src/wallet-api.ts';
import { WalletKeys } from '../../services/mediators/ethereum-wallet/src/wallet-keys.ts';
import type { AppConfig } from '../../services/mediators/ethereum-wallet/src/config.ts';
// ethers is a dependency of the wallet, not of the root, so it is read from the
// wallet's own packages: the same module the wallet's code loads.
import { Interface, JsonRpcProvider, Transaction, Wallet } from '../../services/mediators/ethereum-wallet/node_modules/ethers/lib.esm/index.js';

const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const PATH = "m/44'/60'/0'/0/0";
// The address BIP-44 gives the first Ethereum account of the mnemonic above.
const KNOWN_ADDRESS = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const ADMIN_KEY = 'admin-secret';
const RECIPIENT = '0x1111111111111111111111111111111111111111';
const REGISTRY = '0x2222222222222222222222222222222222222222';
const BATCH_DID = 'did:cid:bagaaierawvuqgnapn7iz6dq7xmsnb3eqtyyvu7obxmbhpjrsq6nz64cc5bba';
const GWEI = 1_000_000_000n;

const hex = (value: bigint | number) => `0x${BigInt(value).toString(16)}`;
const hash32 = (seed: string) => `0x${createHash('sha256').update(seed).digest('hex')}`;

type RpcHandler = (params: any[]) => unknown;

interface RpcError {
    rpcError: { code: number; message: string };
}

// A JSON-RPC node that answers from `handlers`, records each call, and accepts
// batched requests, which ethers sends.
class FakeNode {
    calls: { method: string; params: any[] }[] = [];
    raw: string[] = [];
    handlers: Record<string, RpcHandler>;
    server!: Server;
    url = '';

    constructor(readonly state: {
        chainId: bigint;
        balance: bigint;
        pendingNonce: number;
        blockNumber: number;
        gasPrice: bigint;
        priorityFee: bigint;
        baseFee: bigint | null;
        transactions: Map<string, object>;
        receipts: Map<string, object>;
    }) {
        this.handlers = {
            eth_chainId: () => hex(this.state.chainId),
            net_version: () => this.state.chainId.toString(),
            eth_blockNumber: () => hex(this.state.blockNumber),
            eth_getBalance: () => hex(this.state.balance),
            eth_getTransactionCount: ([, tag]) => hex(tag === 'pending' ? this.state.pendingNonce : this.state.pendingNonce - 1),
            eth_gasPrice: () => hex(this.state.gasPrice),
            eth_maxPriorityFeePerGas: () => hex(this.state.priorityFee),
            eth_getBlockByNumber: () => this.block(),
            eth_estimateGas: ([tx]) => (tx.data && tx.data !== '0x' ? hex(120_000) : hex(21_000)),
            eth_sendRawTransaction: ([raw]) => {
                this.raw.push(raw);
                return Transaction.from(raw).hash;
            },
            eth_getTransactionByHash: ([txid]) => this.state.transactions.get(txid) ?? null,
            eth_getTransactionReceipt: ([txid]) => this.state.receipts.get(txid) ?? null,
        };
    }

    block() {
        return {
            hash: hash32(`block ${this.state.blockNumber}`),
            parentHash: hash32(`block ${this.state.blockNumber - 1}`),
            number: hex(this.state.blockNumber),
            timestamp: hex(1_700_000_000),
            nonce: '0x0000000000000000',
            difficulty: '0x0',
            gasLimit: hex(30_000_000),
            gasUsed: hex(0),
            miner: '0x0000000000000000000000000000000000000000',
            extraData: '0x',
            ...(this.state.baseFee === null ? {} : { baseFeePerGas: hex(this.state.baseFee) }),
            transactions: [],
        };
    }

    answer(call: { id: number; method: string; params?: any[] }) {
        const params = call.params ?? [];
        this.calls.push({ method: call.method, params });
        const handler = this.handlers[call.method];
        if (!handler) {
            return { jsonrpc: '2.0', id: call.id, error: { code: -32601, message: `no ${call.method}` } };
        }
        const result = handler(params);
        if (result && typeof result === 'object' && 'rpcError' in result) {
            return { jsonrpc: '2.0', id: call.id, error: (result as RpcError).rpcError };
        }
        return { jsonrpc: '2.0', id: call.id, result };
    }

    async start() {
        this.server = createServer((req: IncomingMessage, res: ServerResponse) => {
            let body = '';
            req.on('data', chunk => { body += chunk; });
            req.on('end', () => {
                const parsed = JSON.parse(body);
                const answer = Array.isArray(parsed) ? parsed.map(call => this.answer(call)) : this.answer(parsed);
                res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify(answer));
            });
        });
        await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
        this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    }

    stop() {
        return new Promise<void>(resolve => this.server.close(() => resolve()));
    }

    sent() {
        return this.raw.map(raw => Transaction.from(raw));
    }
}

// The JSON the node returns for a transaction, as `eth_getTransactionByHash`.
function transactionJson(tx: Transaction, blockNumber: number | null = null) {
    return {
        hash: tx.hash,
        blockHash: blockNumber === null ? null : hash32(`block ${blockNumber}`),
        blockNumber: blockNumber === null ? null : hex(blockNumber),
        transactionIndex: blockNumber === null ? null : '0x0',
        type: hex(tx.type ?? 0),
        from: tx.from,
        to: tx.to,
        nonce: hex(tx.nonce),
        gas: hex(tx.gasLimit),
        ...(tx.gasPrice === null ? {} : { gasPrice: hex(tx.gasPrice) }),
        ...(tx.maxFeePerGas === null ? {} : { maxFeePerGas: hex(tx.maxFeePerGas) }),
        ...(tx.maxPriorityFeePerGas === null ? {} : { maxPriorityFeePerGas: hex(tx.maxPriorityFeePerGas) }),
        value: hex(tx.value),
        input: tx.data,
        chainId: hex(tx.chainId),
        ...(tx.type === 2 ? { accessList: [] } : {}),
        r: tx.signature!.r,
        s: tx.signature!.s,
        v: hex(tx.signature!.v),
        yParity: hex(tx.signature!.yParity),
    };
}

function receiptJson(txid: string, blockNumber: number, status = 1) {
    return {
        transactionHash: txid,
        blockHash: hash32(`block ${blockNumber}`),
        blockNumber: hex(blockNumber),
        transactionIndex: '0x0',
        from: KNOWN_ADDRESS,
        to: RECIPIENT,
        contractAddress: null,
        gasUsed: hex(21_000),
        cumulativeGasUsed: hex(21_000),
        effectiveGasPrice: hex(20n * GWEI),
        logs: [],
        logsBloom: `0x${'00'.repeat(256)}`,
        status: hex(status),
        type: '0x2',
    };
}

const signer = deriveWallet(MNEMONIC, PATH);

async function signed(fields: Record<string, unknown>) {
    return Transaction.from(await signer.signTransaction({ chainId: 1n, to: RECIPIENT, value: 0n, gasLimit: 21_000n, ...fields }));
}

function gauge() {
    const values: number[] = [];
    return { values, set: (value: number) => { values.push(value); } };
}

function counter() {
    const labels: string[] = [];
    return { labels, inc: ({ status }: { status: string }) => { labels.push(status); } };
}

function logger() {
    const lines: { level: string; args: unknown[] }[] = [];
    const at = (level: string) => (...args: unknown[]) => { lines.push({ level, args }); };
    return { lines, info: at('info'), warn: at('warn'), error: at('error'), debug: at('debug') };
}

function timers() {
    const scheduled: { task: () => void; ms: number; handle: { unref: () => unknown; unrefs: number } }[] = [];
    const cleared: unknown[] = [];
    const fake: IntervalTimers = {
        setInterval(task, ms) {
            const handle = { unrefs: 0, unref() { this.unrefs++; return this; } };
            scheduled.push({ task, ms, handle });
            return handle;
        },
        clearInterval(handle) {
            cleared.push(handle);
        },
    };
    return { fake, scheduled, cleared };
}

let node: FakeNode;
let providers: JsonRpcProvider[] = [];

function freshState() {
    return {
        chainId: 1n,
        balance: 2n * 10n ** 18n,
        pendingNonce: 7,
        blockNumber: 1_000,
        gasPrice: 20n * GWEI,
        priorityFee: 2n * GWEI,
        baseFee: 10n * GWEI as bigint | null,
        transactions: new Map<string, object>(),
        receipts: new Map<string, object>(),
    };
}

beforeEach(async () => {
    node = new FakeNode(freshState());
    await node.start();
});

afterEach(async () => {
    for (const provider of providers) {
        provider.destroy();
    }
    providers = [];
    await node.stop();
});

function configOf(more: Partial<AppConfig> = {}): AppConfig {
    return {
        port: 0,
        metricsPort: 0,
        keymasterURL: 'http://127.0.0.1:1',
        adminApiKey: ADMIN_KEY,
        rpcUrl: node.url,
        chainId: 1,
        network: 'mainnet',
        derivationPath: PATH,
        ...more,
    };
}

function harness(options: {
    config?: Partial<AppConfig>;
    providerChainId?: number;
    fetch?: () => Promise<string>;
    sleep?: (ms: number) => Promise<void>;
} = {}) {
    const config = configOf(options.config);
    const provider = new JsonRpcProvider(node.url, options.providerChainId ?? config.chainId);
    providers.push(provider);
    const fetches: string[] = [];
    const keys = new WalletKeys(options.fetch ?? (async () => { fetches.push(MNEMONIC); return MNEMONIC; }),
        (mnemonic: string) => deriveWallet(mnemonic, config.derivationPath));
    const metrics = {
        walletBalanceConfirmed: gauge(),
        walletGasPrice: gauge(),
        walletSendsTotal: counter(),
        walletSetupStatus: gauge(),
        walletBlockHeight: gauge(),
    };
    const log = logger();
    const clock = timers();
    const sleeps: number[] = [];
    const service = createWalletService({
        config,
        provider,
        keys,
        logger: log as unknown as WalletServiceOptions['logger'],
        metrics,
        serviceVersion: () => '9.9.9',
        serviceCommit: 'abcdef1',
        timers: clock.fake,
        sleep: options.sleep ?? (async ms => { sleeps.push(ms); }),
    });
    const app = express();
    app.use(express.json());
    app.use('/api/v1', service.router);
    return { service, app, metrics, log, clock, sleeps, fetches, provider, config };
}

const admin = { [ARCHON_ADMIN_HEADER]: ADMIN_KEY };

describe('derivation', () => {
    it('derives the BIP-44 address of a known mnemonic', () => {
        expect(deriveWallet(MNEMONIC, PATH).address).toBe(KNOWN_ADDRESS);
    });

    it('derives another account at another path', () => {
        expect(deriveWallet(MNEMONIC, "m/44'/60'/0'/0/1").address).not.toBe(KNOWN_ADDRESS);
        expect(deriveWallet(OTHER, PATH).address).not.toBe(KNOWN_ADDRESS);
    });
});

describe('helpers', () => {
    it('labels a transaction route without its txid', () => {
        expect(normalizePath(`/api/v1/wallet/transaction/${hash32('x')}`)).toBe('/api/v1/wallet/transaction/:txid');
        expect(normalizePath('/api/v1/wallet/balance')).toBe('/api/v1/wallet/balance');
    });

    it('hashes a batch DID with SHA-256', () => {
        expect(batchHashForDid(BATCH_DID)).toBe(`0x${createHash('sha256').update(BATCH_DID).digest('hex')}`);
    });

    it.each([
        ['the previous fee raised by 25% when that is higher', 100n, 100n, 126n],
        ['the current fee raised by 10% when that is higher', 100n, 200n, 221n],
        ['the previous fee alone', 100n, null, 126n],
        ['the current fee alone', null, 100n, 111n],
        ['nothing without either fee', null, null, undefined],
        ['nothing for zero fees', 0n, 0n, undefined],
    ])('bumps to %s', (_name, previous, current, expected) => {
        expect(bumpWei(previous, current)).toBe(expected);
    });
});

describe('the admin key check', () => {
    function check(adminApiKey: string | undefined, header: string | string[] | undefined) {
        const answer: { status?: number; body?: unknown; next: boolean } = { next: false };
        const res = {
            status(code: number) { answer.status = code; return this; },
            json(body: unknown) { answer.body = body; return this; },
        };
        createRequireAdminKey({ adminApiKey })(
            { headers: header === undefined ? {} : { [ARCHON_ADMIN_HEADER]: header } } as never,
            res as never,
            () => { answer.next = true; },
        );
        return answer;
    }

    it('refuses everything when no key is configured', () => {
        expect(check(undefined, ADMIN_KEY)).toEqual({ status: 403, body: { error: 'Admin API key not configured' }, next: false });
    });

    it('requires the header', () => {
        expect(check(ADMIN_KEY, undefined)).toEqual({ status: 401, body: { error: 'Admin API key required' }, next: false });
    });

    it.each([['a wrong key of another length', 'nope'], ['a wrong key of the same length', 'admin-secreT']])('refuses %s', (_name, key) => {
        expect(check(ADMIN_KEY, key)).toEqual({ status: 401, body: { error: 'Invalid admin API key' }, next: false });
    });

    it('accepts the key, and the first of repeated headers', () => {
        expect(check(ADMIN_KEY, ADMIN_KEY)).toEqual({ next: true });
        expect(check(ADMIN_KEY, [ADMIN_KEY, 'other'])).toEqual({ next: true });
        expect(check(ADMIN_KEY, ['other', ADMIN_KEY]).status).toBe(401);
    });

    it('guards every wallet route except the version', async () => {
        const { app } = harness();
        const routes: [string, string][] = [
            ['post', '/api/v1/wallet/setup'],
            ['get', '/api/v1/wallet/balance'],
            ['get', '/api/v1/wallet/address'],
            ['get', '/api/v1/wallet/fee-estimate'],
            ['get', '/api/v1/wallet/info'],
            ['post', '/api/v1/wallet/send'],
            ['post', '/api/v1/wallet/anchor'],
            ['post', '/api/v1/wallet/bump-fee'],
            ['get', `/api/v1/wallet/transaction/${hash32('x')}`],
        ];
        for (const [method, path] of routes) {
            const response = await (method === 'get' ? request(app).get(path) : request(app).post(path));
            expect(response.status).toBe(401);
        }
        expect(node.calls).toEqual([]);
    });
});

describe('fetching the mnemonic', () => {
    async function keymaster() {
        const seen: { url?: string; header?: string | string[] }[] = [];
        const server = createServer((req, res) => {
            seen.push({ url: req.url, header: req.headers[ARCHON_ADMIN_HEADER] });
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ mnemonic: MNEMONIC }));
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        return { seen, url, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
    }

    it('asks Keymaster with the admin key', async () => {
        const km = await keymaster();
        try {
            await expect(createFetchMnemonic({ keymasterURL: km.url, adminApiKey: ADMIN_KEY })()).resolves.toBe(MNEMONIC);
            expect(km.seen).toEqual([{ url: '/api/v1/wallet/mnemonic', header: ADMIN_KEY }]);
        } finally {
            await km.close();
        }
    });

    it('sends no key when none is configured', async () => {
        const km = await keymaster();
        try {
            await createFetchMnemonic({ keymasterURL: km.url })();
            expect(km.seen).toEqual([{ url: '/api/v1/wallet/mnemonic', header: undefined }]);
        } finally {
            await km.close();
        }
    });
});

describe('setting up at start', () => {
    it('is ready at once and starts the metrics', async () => {
        const { service, metrics, clock, log, sleeps } = harness();

        await service.setUp();

        expect(service.isReady()).toBe(true);
        expect(metrics.walletSetupStatus.values).toEqual([1]);
        expect(sleeps).toEqual([]);
        expect(clock.scheduled.map(each => each.ms)).toEqual([60_000]);
        expect(log.lines.find(line => line.level === 'info')?.args).toEqual([
            { address: KNOWN_ADDRESS, network: 'mainnet', chainId: 1 }, 'Ethereum wallet ready',
        ]);
        await waitFor(() => metrics.walletBlockHeight.values.length === 1);
        expect(metrics.walletBalanceConfirmed.values).toEqual([2]);
        expect(metrics.walletGasPrice.values).toEqual([Number(20n * GWEI)]);
    });

    it('waits 10 s between attempts while Keymaster is not ready', async () => {
        let failures = 2;
        const { service, metrics, sleeps, log } = harness({
            fetch: async () => {
                if (failures-- > 0) {
                    throw new Error('Keymaster is not ready');
                }
                return MNEMONIC;
            },
        });

        await service.setUp();

        expect(service.isReady()).toBe(true);
        expect(sleeps).toEqual([10_000, 10_000]);
        expect(metrics.walletSetupStatus.values).toEqual([1]);
        expect(log.lines.filter(line => line.level === 'warn').map(line => line.args[0])).toEqual([
            'Wallet setup attempt 1/12 failed: Keymaster is not ready. Retrying in 10s...',
            'Wallet setup attempt 2/12 failed: Keymaster is not ready. Retrying in 10s...',
        ]);
    });

    it('refuses a node on another chain', async () => {
        node.state.chainId = 11155111n;
        const { service, metrics, sleeps, log, clock } = harness({ providerChainId: 11155111 });

        await service.setUp();

        expect(service.isReady()).toBe(false);
        expect(sleeps).toHaveLength(11);
        expect(metrics.walletSetupStatus.values).toEqual([0]);
        expect(log.lines.filter(line => line.level === 'warn')[0].args[0])
            .toBe('Wallet setup attempt 1/12 failed: RPC chain ID 11155111 does not match configured chain ID 1. Retrying in 10s...');
        expect(log.lines.find(line => line.level === 'error')?.args[1]).toBe('Wallet setup failed after retries, starting without wallet');
        // Retries every 30 s, without keeping the process alive, and starts no metrics.
        expect(clock.scheduled.map(each => each.ms)).toEqual([30_000]);
        expect(clock.scheduled[0].handle.unrefs).toBe(1);

        await clock.scheduled[0].task();

        expect(service.isReady()).toBe(false);
        expect(clock.cleared).toEqual([]);
        expect(log.lines.at(-1)?.args).toEqual([{ err: new Error('RPC chain ID 11155111 does not match configured chain ID 1') }, 'Wallet setup still failing']);
    });

    it('refuses a node on another chain through a provider built for the configured chain', async () => {
        // wallet-api.ts builds the provider with config.chainId, so ethers checks
        // the node's chain ID itself and fails each request before the service's
        // own comparison runs.
        node.state.chainId = 11155111n;
        const { service, metrics, sleeps, log, clock } = harness();
        const refusal = /^network changed: 1 => 11155111 .*code=NETWORK_ERROR/;

        await service.setUp();

        expect(service.isReady()).toBe(false);
        expect(sleeps).toHaveLength(11);
        expect(metrics.walletSetupStatus.values).toEqual([0]);
        expect(log.lines.filter(line => line.level === 'warn')[0].args[0])
            .toMatch(/^Wallet setup attempt 1\/12 failed: network changed: 1 => 11155111 .*\. Retrying in 10s\.\.\.$/);
        expect(log.lines.find(line => line.level === 'error')?.args)
            .toEqual([{ err: expect.objectContaining({ code: 'NETWORK_ERROR', message: expect.stringMatching(refusal) }) }, 'Wallet setup failed after retries, starting without wallet']);
        expect(new Set(node.calls.map(call => call.method))).toEqual(new Set(['eth_chainId']));
        expect(clock.scheduled.map(each => each.ms)).toEqual([30_000]);

        await clock.scheduled[0].task();

        expect(service.isReady()).toBe(false);
        expect(clock.cleared).toEqual([]);
        expect(log.lines.at(-1)?.args)
            .toEqual([{ err: expect.objectContaining({ code: 'NETWORK_ERROR', message: expect.stringMatching(refusal) }) }, 'Wallet setup still failing']);
    });

    describe('after running out of attempts', () => {
        async function exhausted() {
            let up = false;
            const h = harness({
                fetch: async () => {
                    if (!up) {
                        throw new Error('Keymaster is not ready');
                    }
                    return MNEMONIC;
                },
            });
            await h.service.setUp();
            return { ...h, bringUp: () => { up = true; } };
        }

        it('keeps retrying while setup still fails', async () => {
            const h = await exhausted();
            expect(h.service.isReady()).toBe(false);
            const retry = h.clock.scheduled[0];

            await retry.task();

            expect(h.service.isReady()).toBe(false);
            expect(h.clock.cleared).toEqual([]);
            expect(h.log.lines.at(-1)).toEqual({ level: 'debug', args: [expect.anything(), 'Wallet setup still failing'] });
        });

        it('becomes ready, starts the metrics and stops retrying', async () => {
            const h = await exhausted();
            const retry = h.clock.scheduled[0];
            h.bringUp();

            await retry.task();

            expect(h.service.isReady()).toBe(true);
            expect(h.metrics.walletSetupStatus.values).toEqual([0, 1]);
            expect(h.clock.cleared).toEqual([retry.handle]);
            expect(h.clock.scheduled.map(each => each.ms)).toEqual([30_000, 60_000]);
        });

        it('runs one retry at a time', async () => {
            const h = await exhausted();
            const retry = h.clock.scheduled[0];
            h.bringUp();

            await Promise.all([retry.task(), retry.task()]);

            expect(h.metrics.walletSetupStatus.values).toEqual([0, 1]);
            expect(h.clock.cleared).toHaveLength(1);
        });

        it('becomes ready through the setup route, once', async () => {
            const h = await exhausted();
            h.bringUp();

            const response = await request(h.app).post('/api/v1/wallet/setup').set(admin);

            expect(response.status).toBe(200);
            expect(response.body).toEqual({ ok: true, address: KNOWN_ADDRESS, network: 'mainnet', chainId: 1 });
            expect(h.service.isReady()).toBe(true);
            expect(h.metrics.walletSetupStatus.values).toEqual([0, 1]);
            h.service.startMetrics();
            expect(h.clock.scheduled.map(each => each.ms)).toEqual([30_000, 60_000]);
        });
    });
});

async function waitFor(check: () => boolean) {
    for (let tries = 0; tries < 200 && !check(); tries++) {
        await new Promise(resolve => setImmediate(resolve));
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    expect(check()).toBe(true);
}

describe('the metrics update', () => {
    it('records the balance, block height and gas price', async () => {
        const { service, metrics } = harness();
        node.state.balance = 5n * 10n ** 17n;
        node.state.blockNumber = 1234;

        await service.updateMetrics();

        expect(metrics.walletBalanceConfirmed.values).toEqual([0.5]);
        expect(metrics.walletBlockHeight.values).toEqual([1234]);
        expect(metrics.walletGasPrice.values).toEqual([Number(20n * GWEI)]);
    });

    it('leaves the gas price alone when the node reports none', async () => {
        const { service, metrics } = harness();
        node.handlers.eth_gasPrice = () => null;

        await service.updateMetrics();

        expect(metrics.walletBlockHeight.values).toEqual([1000]);
        expect(metrics.walletGasPrice.values).toEqual([]);
    });

    it('logs a failure and sets nothing', async () => {
        const { service, metrics, log } = harness();
        node.handlers.eth_getBalance = () => ({ rpcError: { code: -32000, message: 'node is syncing' } });

        await service.updateMetrics();

        expect(metrics.walletBalanceConfirmed.values).toEqual([]);
        expect(log.lines.at(-1)).toEqual({ level: 'debug', args: [expect.anything(), 'Metrics update failed'] });
    });
});

describe('the read routes', () => {
    it('gives the version without the admin key', async () => {
        const { app } = harness();
        const response = await request(app).get('/api/v1/wallet/version');
        expect(response.body).toEqual({ version: '9.9.9', commit: 'abcdef1' });
    });

    it('gives the balance', async () => {
        const { app } = harness();
        const response = await request(app).get('/api/v1/wallet/balance').set(admin);
        expect(response.body).toEqual({ balance: 2, balanceWei: (2n * 10n ** 18n).toString(), network: 'mainnet', chainId: 1 });
        expect(node.calls.find(call => call.method === 'eth_getBalance')?.params[0].toLowerCase()).toBe(KNOWN_ADDRESS.toLowerCase());
    });

    it('gives the address', async () => {
        const { app } = harness();
        const response = await request(app).get('/api/v1/wallet/address').set(admin);
        expect(response.body).toEqual({ address: KNOWN_ADDRESS, network: 'mainnet', chainId: 1 });
    });

    it('gives the fee estimate, with the EIP-1559 fees', async () => {
        const { app } = harness();
        const response = await request(app).get('/api/v1/wallet/fee-estimate').set(admin);
        expect(response.body).toEqual({
            gasPrice: (20n * GWEI).toString(),
            maxFeePerGas: (2n * 10n * GWEI + 2n * GWEI).toString(),
            maxPriorityFeePerGas: (2n * GWEI).toString(),
            network: 'mainnet',
        });
    });

    it('gives only the gas price where blocks have no base fee', async () => {
        node.state.baseFee = null;
        const { app } = harness();
        const response = await request(app).get('/api/v1/wallet/fee-estimate').set(admin);
        expect(response.body).toEqual({ gasPrice: (20n * GWEI).toString(), network: 'mainnet' });
    });

    it('gives the wallet info with the pending nonce', async () => {
        const { app } = harness();
        const response = await request(app).get('/api/v1/wallet/info').set(admin);
        expect(response.body).toEqual({
            address: KNOWN_ADDRESS,
            balance: 2,
            balanceWei: (2n * 10n ** 18n).toString(),
            nonce: 7,
            blockHeight: 1000,
            network: 'mainnet',
            chainId: 1,
            derivationPath: PATH,
        });
        expect(node.calls.find(call => call.method === 'eth_getTransactionCount')?.params[1]).toBe('pending');
    });

    it.each([
        ['balance', 'Failed to get balance'],
        ['address', 'Failed to get address'],
        ['info', 'Failed to get wallet info'],
    ])('answers 500 for %s when Keymaster cannot be reached', async (route, message) => {
        const { app, log } = harness({ fetch: async () => { throw new Error('connect ECONNREFUSED'); } });
        const response = await request(app).get(`/api/v1/wallet/${route}`).set(admin);
        expect(response.status).toBe(500);
        expect(response.body).toEqual({ error: 'connect ECONNREFUSED' });
        expect(log.lines.at(-1)?.args[1]).toBe(message);
    });

    it('answers 500 when the node fails the fee estimate', async () => {
        const { app } = harness();
        node.handlers.eth_getBlockByNumber = () => ({ rpcError: { code: -32000, message: 'upstream down' } });
        const response = await request(app).get('/api/v1/wallet/fee-estimate').set(admin);
        expect(response.status).toBe(500);
        expect(response.body.error).toMatch(/upstream down/);
    });

    it('answers 500 from setup when Keymaster cannot be reached', async () => {
        const { app, metrics } = harness({ fetch: async () => { throw new Error('Keymaster is not ready'); } });
        const response = await request(app).post('/api/v1/wallet/setup').set(admin);
        expect(response.status).toBe(500);
        expect(response.body).toEqual({ error: 'Keymaster is not ready' });
        expect(metrics.walletSetupStatus.values).toEqual([]);
    });

    it('fetches the mnemonic again on setup', async () => {
        const { app, fetches } = harness();
        await request(app).get('/api/v1/wallet/address').set(admin);
        await request(app).get('/api/v1/wallet/address').set(admin);
        expect(fetches).toHaveLength(1);
        await request(app).post('/api/v1/wallet/setup').set(admin);
        expect(fetches).toHaveLength(2);
    });
});

describe('sending ETH', () => {
    it.each([
        ['no recipient', { amount: 1 }, 'Missing or invalid "to" address'],
        ['a recipient that is not an address', { to: 'alice', amount: 1 }, 'Missing or invalid "to" address'],
        ['a recipient that is not a string', { to: 12, amount: 1 }, 'Missing or invalid "to" address'],
        ['no amount', { to: RECIPIENT }, 'Missing or invalid "amount" (ETH)'],
        ['an amount given as a string', { to: RECIPIENT, amount: '1' }, 'Missing or invalid "amount" (ETH)'],
        ['a zero amount', { to: RECIPIENT, amount: 0 }, 'Missing or invalid "amount" (ETH)'],
        ['a negative amount', { to: RECIPIENT, amount: -1 }, 'Missing or invalid "amount" (ETH)'],
    ])('refuses %s', async (_name, body, error) => {
        const { app, metrics } = harness();
        const response = await request(app).post('/api/v1/wallet/send').set(admin).send(body);
        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error });
        expect(node.raw).toEqual([]);
        expect(metrics.walletSendsTotal.labels).toEqual([]);
    });

    it('signs an EIP-1559 transfer from the wallet at the pending nonce and broadcasts it', async () => {
        const { app, metrics } = harness();

        const response = await request(app).post('/api/v1/wallet/send').set(admin).send({ to: RECIPIENT, amount: 0.25 });

        expect(response.status).toBe(200);
        const [tx] = node.sent();
        expect(response.body).toEqual({ txid: tx.hash, hash: tx.hash, network: 'mainnet' });
        expect(tx.from).toBe(KNOWN_ADDRESS);
        expect(tx.to).toBe(RECIPIENT);
        expect(tx.value).toBe(25n * 10n ** 16n);
        expect(tx.chainId).toBe(1n);
        expect(tx.nonce).toBe(7);
        expect(tx.type).toBe(2);
        expect(tx.gasLimit).toBe(21_000n);
        expect(tx.maxPriorityFeePerGas).toBe(2n * GWEI);
        expect(tx.maxFeePerGas).toBe(22n * GWEI);
        expect(metrics.walletSendsTotal.labels).toEqual(['success']);
    });

    it('signs a legacy transfer where blocks have no base fee', async () => {
        node.state.baseFee = null;
        const { app } = harness();

        await request(app).post('/api/v1/wallet/send').set(admin).send({ to: RECIPIENT, amount: 1 });

        const [tx] = node.sent();
        expect(tx.from).toBe(KNOWN_ADDRESS);
        expect(tx.type).toBe(0);
        expect(tx.gasPrice).toBe(20n * GWEI);
    });

    it('answers 500 and counts a failure when the node refuses for lack of funds', async () => {
        const { app, metrics, log } = harness();
        node.handlers.eth_sendRawTransaction = () => ({ rpcError: { code: -32000, message: 'insufficient funds for gas * price + value' } });

        const response = await request(app).post('/api/v1/wallet/send').set(admin).send({ to: RECIPIENT, amount: 1 });

        expect(response.status).toBe(500);
        expect(response.body.error).toMatch(/insufficient funds/);
        expect(metrics.walletSendsTotal.labels).toEqual(['failed']);
        expect(log.lines.at(-1)?.args[1]).toBe('Failed to send ETH');
    });

    it('answers 500 when the node cannot estimate gas', async () => {
        const { app, metrics } = harness();
        node.handlers.eth_estimateGas = () => ({ rpcError: { code: -32000, message: 'execution reverted' } });

        const response = await request(app).post('/api/v1/wallet/send').set(admin).send({ to: RECIPIENT, amount: 1 });

        expect(response.status).toBe(500);
        expect(node.raw).toEqual([]);
        expect(metrics.walletSendsTotal.labels).toEqual(['failed']);
    });
});

describe('anchoring a batch', () => {
    const registry = new Interface(ARCHON_REGISTRY_ABI);

    it.each([
        ['no contract', { batchDid: BATCH_DID }, 'Missing or invalid "contract" address'],
        ['a contract that is not an address', { contract: '0x12', batchDid: BATCH_DID }, 'Missing or invalid "contract" address'],
        ['no batch DID', { contract: REGISTRY }, 'Missing or invalid "batchDid"'],
        ['a batch DID that is not a did:cid', { contract: REGISTRY, batchDid: 'did:web:example.org' }, 'Missing or invalid "batchDid"'],
        ['a batch DID that is not a string', { contract: REGISTRY, batchDid: 5 }, 'Missing or invalid "batchDid"'],
        ['a batch DID longer than 128 bytes', { contract: REGISTRY, batchDid: `did:cid:${'a'.repeat(121)}` }, 'batchDid exceeds 128 byte contract limit'],
    ])('refuses %s', async (_name, body, error) => {
        const { app } = harness();
        const response = await request(app).post('/api/v1/wallet/anchor').set(admin).send(body);
        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error });
        expect(node.raw).toEqual([]);
    });

    it('calls anchorBatch with the batch hash it is given and the operation count', async () => {
        const { app, metrics } = harness();
        const batchHash = hash32('batch');

        const response = await request(app).post('/api/v1/wallet/anchor').set(admin)
            .send({ contract: REGISTRY, batchDid: BATCH_DID, batchHash, opCount: 12 });

        expect(response.status).toBe(200);
        const [tx] = node.sent();
        expect(response.body).toEqual({ txid: tx.hash, hash: tx.hash, batchHash, network: 'mainnet' });
        expect(tx.from).toBe(KNOWN_ADDRESS);
        expect(tx.to).toBe(REGISTRY);
        expect(tx.value).toBe(0n);
        expect(tx.gasLimit).toBe(120_000n);
        const call = registry.decodeFunctionData('anchorBatch', tx.data);
        expect([call[0], call[1], call[2]]).toEqual([batchHash, BATCH_DID, 12n]);
        expect(metrics.walletSendsTotal.labels).toEqual(['success']);
    });

    it.each([
        ['a malformed batch hash and no count', { batchHash: '0x1234' }],
        ['a negative count', { opCount: -1 }],
        ['a fractional count', { opCount: 1.5 }],
    ])('hashes the batch DID and counts 0 operations for %s', async (_name, more) => {
        const { app } = harness();

        const response = await request(app).post('/api/v1/wallet/anchor').set(admin)
            .send({ contract: REGISTRY, batchDid: BATCH_DID, ...more });

        const call = registry.decodeFunctionData('anchorBatch', node.sent()[0].data);
        expect(response.body.batchHash).toBe(batchHashForDid(BATCH_DID));
        expect(call[0]).toBe(batchHashForDid(BATCH_DID));
        expect(call[2]).toBe(0n);
    });

    it('answers 500 and counts a failure when the node refuses the transaction', async () => {
        const { app, metrics } = harness();
        node.handlers.eth_sendRawTransaction = () => ({ rpcError: { code: -32000, message: 'nonce too low' } });

        const response = await request(app).post('/api/v1/wallet/anchor').set(admin).send({ contract: REGISTRY, batchDid: BATCH_DID });

        expect(response.status).toBe(500);
        expect(response.body.error).toMatch(/nonce/);
        expect(metrics.walletSendsTotal.labels).toEqual(['failed']);
    });
});

describe('bumping a fee', () => {
    it.each([
        ['no txid', {}],
        ['a txid that is not 32 bytes of hex', { txid: '0x1234' }],
        ['a txid that is not a string', { txid: 1 }],
    ])('refuses %s', async (_name, body) => {
        const { app } = harness();
        const response = await request(app).post('/api/v1/wallet/bump-fee').set(admin).send(body);
        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: 'Missing or invalid "txid"' });
    });

    it('reports a transaction that is already mined instead of replacing it', async () => {
        const original = await signed({ nonce: 3, maxFeePerGas: 20n * GWEI, maxPriorityFeePerGas: GWEI });
        node.state.transactions.set(original.hash!, transactionJson(original, 995));
        node.state.receipts.set(original.hash!, receiptJson(original.hash!, 995));
        const { app } = harness();

        const response = await request(app).post('/api/v1/wallet/bump-fee').set(admin).send({ txid: original.hash });

        expect(response.body).toEqual({
            txid: original.hash,
            hash: original.hash,
            confirmations: 6,
            blockhash: hash32('block 995'),
            blockNumber: 995,
            status: 1,
            network: 'mainnet',
        });
        expect(node.raw).toEqual([]);
    });

    it('answers 404 for a transaction the node does not know', async () => {
        const { app } = harness();
        const response = await request(app).post('/api/v1/wallet/bump-fee').set(admin).send({ txid: hash32('unknown') });
        expect(response.status).toBe(404);
        expect(response.body).toEqual({ error: 'Transaction not found' });
    });

    it('refuses to replace a contract creation', async () => {
        const original = await signed({ to: null, data: '0x6000', gasLimit: 60_000n, nonce: 3, maxFeePerGas: 20n * GWEI, maxPriorityFeePerGas: GWEI });
        node.state.transactions.set(original.hash!, transactionJson(original));
        const { app } = harness();

        const response = await request(app).post('/api/v1/wallet/bump-fee').set(admin).send({ txid: original.hash });

        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: 'Cannot replace transaction without a recipient' });
    });

    it('replaces an EIP-1559 transaction at its nonce with higher fees', async () => {
        const original = await signed({
            to: REGISTRY, data: '0xabcdef', value: 5n, gasLimit: 90_000n, nonce: 3,
            maxFeePerGas: 30n * GWEI, maxPriorityFeePerGas: GWEI,
        });
        node.state.transactions.set(original.hash!, transactionJson(original));
        const { app, metrics } = harness();

        const response = await request(app).post('/api/v1/wallet/bump-fee').set(admin).send({ txid: original.hash });

        expect(response.status).toBe(200);
        const [tx] = node.sent();
        expect(response.body).toEqual({ txid: tx.hash, hash: tx.hash, replaces: original.hash, network: 'mainnet' });
        expect(tx.from).toBe(KNOWN_ADDRESS);
        expect([tx.to, tx.data, tx.value, tx.nonce, tx.gasLimit]).toEqual([REGISTRY, '0xabcdef', 5n, 3, 90_000n]);
        // 25% over the original's maximum fee beats 10% over the node's 22 gwei.
        expect(tx.maxFeePerGas).toBe(30n * GWEI * 125n / 100n + 1n);
        // 10% over the node's 2 gwei tip beats 25% over the original's 1 gwei.
        expect(tx.maxPriorityFeePerGas).toBe(2n * GWEI * 110n / 100n + 1n);
        expect(metrics.walletSendsTotal.labels).toEqual(['success']);
    });

    it('bumps an EIP-1559 transaction from the gas price where blocks have no base fee', async () => {
        node.state.baseFee = null;
        const original = await signed({ nonce: 3, maxFeePerGas: 30n * GWEI, maxPriorityFeePerGas: GWEI });
        node.state.transactions.set(original.hash!, transactionJson(original));
        const { app } = harness();

        const response = await request(app).post('/api/v1/wallet/bump-fee').set(admin).send({ txid: original.hash });

        expect(response.status).toBe(200);
        const [tx] = node.sent();
        expect(tx.from).toBe(KNOWN_ADDRESS);
        expect(tx.nonce).toBe(3);
        expect(tx.maxFeePerGas).toBe(30n * GWEI * 125n / 100n + 1n);
        // The node reports no tip, so its 20 gwei gas price stands in for one.
        expect(tx.maxPriorityFeePerGas).toBe(20n * GWEI * 110n / 100n + 1n);
    });

    it('replaces a legacy transaction with a higher gas price where blocks have no base fee', async () => {
        node.state.baseFee = null;
        const original = await signed({ type: 0, nonce: 4, gasPrice: 30n * GWEI });
        node.state.transactions.set(original.hash!, transactionJson(original));
        const { app } = harness();

        const response = await request(app).post('/api/v1/wallet/bump-fee').set(admin).send({ txid: original.hash });

        expect(response.status).toBe(200);
        const [tx] = node.sent();
        expect(tx.from).toBe(KNOWN_ADDRESS);
        expect(tx.nonce).toBe(4);
        expect(tx.maxFeePerGas).toBeNull();
        expect(tx.gasPrice).toBe(30n * GWEI * 125n / 100n + 1n);
    });

    it('answers 500 and counts a failure when the replacement is refused', async () => {
        const original = await signed({ nonce: 3, maxFeePerGas: 30n * GWEI, maxPriorityFeePerGas: GWEI });
        node.state.transactions.set(original.hash!, transactionJson(original));
        node.handlers.eth_sendRawTransaction = () => ({ rpcError: { code: -32000, message: 'replacement transaction underpriced' } });
        const { app, metrics } = harness();

        const response = await request(app).post('/api/v1/wallet/bump-fee').set(admin).send({ txid: original.hash });

        expect(response.status).toBe(500);
        expect(response.body.error).toMatch(/underpriced/);
        expect(metrics.walletSendsTotal.labels).toEqual(['failed']);
    });
});

describe('reading a transaction', () => {
    it('reports a mined transaction with its confirmations', async () => {
        const tx = await signed({ nonce: 3, maxFeePerGas: 20n * GWEI, maxPriorityFeePerGas: GWEI });
        node.state.transactions.set(tx.hash!, transactionJson(tx, 991));
        node.state.receipts.set(tx.hash!, receiptJson(tx.hash!, 991, 0));
        const { app } = harness();

        const response = await request(app).get(`/api/v1/wallet/transaction/${tx.hash}`).set(admin);

        expect(response.body).toEqual({
            txid: tx.hash,
            hash: tx.hash,
            confirmations: 10,
            blockhash: hash32('block 991'),
            blockNumber: 991,
            status: 0,
            network: 'mainnet',
        });
    });

    it('reports a pending transaction with no confirmations', async () => {
        const tx = await signed({ nonce: 3, maxFeePerGas: 20n * GWEI, maxPriorityFeePerGas: GWEI });
        node.state.transactions.set(tx.hash!, transactionJson(tx));
        const { app } = harness();

        const response = await request(app).get(`/api/v1/wallet/transaction/${tx.hash}`).set(admin);

        expect(response.body).toEqual({ txid: tx.hash, hash: tx.hash, confirmations: 0, network: 'mainnet' });
    });

    it('answers 404 for a transaction the node does not know', async () => {
        const { app } = harness();
        const response = await request(app).get(`/api/v1/wallet/transaction/${hash32('unknown')}`).set(admin);
        expect(response.status).toBe(404);
        expect(response.body).toEqual({ error: 'Transaction not found' });
    });

    it('answers 500 when the node fails', async () => {
        const { app } = harness();
        node.handlers.eth_getTransactionByHash = () => ({ rpcError: { code: -32000, message: 'upstream down' } });
        const response = await request(app).get(`/api/v1/wallet/transaction/${hash32('x')}`).set(admin);
        expect(response.status).toBe(500);
        expect(response.body.error).toMatch(/upstream down/);
    });
});

it('uses a real ethers Wallet', () => {
    expect(signer).toBeInstanceOf(Wallet);
});

describe('keeping the RPC key out of logs and responses', () => {
    const KEY = 'SECRETKEY123';

    function captured(urls: string[]) {
        const lines: string[] = [];
        const logger = createLogger(urls, { write: (line: string) => { lines.push(line); } });
        return { lines, logger };
    }

    it('logs the RPC URL at startup without its key', () => {
        const rpcUrl = `https://eth-mainnet.g.alchemy.com/v2/${KEY}`;
        const { lines, logger } = captured([rpcUrl]);

        logStartup(logger, configOf({ rpcUrl }));

        expect(lines.join('')).toContain('RPC: https://eth-mainnet.g.alchemy.com/…');
        expect(lines.join('')).not.toContain(KEY);
    });

    it('writes valid JSON with numbers intact when they also appear in the URL', () => {
        const rpcUrl = `https://eth-sepolia.g.alchemy.com/v2/${KEY}?chainId=11155111`;
        const { lines, logger } = captured([rpcUrl]);

        logger.info({ chainId: 11155111, network: 'sepolia', rpc: rpcUrl }, 'Ethereum wallet ready');

        const record = JSON.parse(lines.join(''));
        expect(record.chainId).toBe(11155111);
        expect(record.rpc).toBe('https://eth-sepolia.g.alchemy.com/…');
        expect(lines.join('')).not.toContain(KEY);
    });

    it('logs and returns an RPC error without the key in its request URL', async () => {
        // An RPC provider that refuses the key, as Alchemy does. ethers puts the
        // request URL in the message and stack of the error it throws.
        const refusing = createServer((_req, res) => {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Must be authenticated!' }));
        });
        await new Promise<void>(resolve => refusing.listen(0, '127.0.0.1', resolve));
        const origin = `http://127.0.0.1:${(refusing.address() as AddressInfo).port}`;
        const rpcUrl = `${origin}/v2/${KEY}`;
        const provider = new JsonRpcProvider(rpcUrl, 1);
        providers.push(provider);

        try {
            const config = configOf({ rpcUrl });
            const { lines, logger } = captured([rpcUrl]);
            const service = createWalletService({
                config,
                provider,
                keys: new WalletKeys(async () => MNEMONIC, (mnemonic: string) => deriveWallet(mnemonic, config.derivationPath)),
                logger,
                metrics: {
                    walletBalanceConfirmed: gauge(),
                    walletGasPrice: gauge(),
                    walletSendsTotal: counter(),
                    walletSetupStatus: gauge(),
                    walletBlockHeight: gauge(),
                },
                serviceVersion: () => '9.9.9',
                serviceCommit: 'abcdef1',
                timers: timers().fake,
                sleep: async () => {},
            });
            const app = express();
            app.use(express.json());
            app.use('/api/v1', service.router);

            await service.setUp();
            const response = await request(app).get('/api/v1/wallet/balance').set(admin);

            expect(response.status).toBe(500);
            expect(response.body.error).toContain('server response 401 Unauthorized');
            expect(response.body.error).toContain(`"requestUrl": "${origin}/…"`);
            expect(JSON.stringify(response.body)).not.toContain(KEY);

            const log = lines.join('');
            expect(log).toContain('Wallet setup failed after retries');
            expect(log).toContain('Failed to get balance');
            expect(log).toContain(`${origin}/…`);
            expect(log).not.toContain(KEY);
        } finally {
            await new Promise(resolve => refusing.close(resolve));
        }
    });
});
