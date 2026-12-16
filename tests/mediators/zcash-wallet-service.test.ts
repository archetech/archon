import { jest } from '@jest/globals';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type expressModule from 'express';
import type { Express as ExpressApp } from 'express';
import request from 'supertest';
import {
    ARCHON_ADMIN_HEADER,
    createFetchMnemonic,
    createRequireAdminKey,
    createWalletService,
    normalizePath,
    prepareApp,
    type IntervalTimers,
    type WalletServiceOptions,
} from '../../services/mediators/zcash-wallet/src/wallet-service.ts';
import config, { type AppConfig } from '../../services/mediators/zcash-wallet/src/config.ts';
import { createZcashClient, type RpcClient } from '../../services/mediators/zcash-wallet/src/zcash-rpc.ts';
import { deriveAccountKey, deriveTransparentAddress } from '../../services/mediators/zcash-wallet/src/derivation.ts';
import { WalletKeys } from '../../services/mediators/zcash-wallet/src/wallet-keys.ts';
import path from 'node:path';
import { WALLET_DIR, fixtureUtxo, parseTransaction, spendProblem, utxolib, walletRequire, type FixtureUtxo } from '../wallet/zcash-spends.ts';

// The wallet's own Express, at the version its image locks.
const express = walletRequire('express') as typeof expressModule;

const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
// The address BIP-44 gives the first transparent mainnet account of the mnemonic above.
const KNOWN_ADDRESS = 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F';
const ADMIN_KEY = 'admin-secret';
const HEIGHT = 3_339_235;
const BRANCH = '37a5165b';
const ACCOUNT = deriveAccountKey(MNEMONIC, 'mainnet');
// The wallet's own HDKey, which can differ from the root's copy.
type AccountKey = ReturnType<typeof deriveAccountKey>;
const RECIPIENT = deriveTransparentAddress(deriveAccountKey(OTHER, 'mainnet'), 'mainnet', 0, 0);

type Answer = unknown | { rpcError: { code: number; message?: string } };

// Zebra's JSON-RPC as the wallet uses it: the address-index RPCs and
// broadcast, with no wallet RPCs. Each answer can be replaced, and every call
// and broadcast is recorded.
class FakeZebra {
    calls: { method: string; params: any[] }[] = [];
    broadcast: string[] = [];
    auth: (string | undefined)[] = [];
    utxos: object[] = [];
    overrides: Record<string, (params: any[]) => Answer> = {};
    server!: Server;
    port = 0;

    answer(method: string, params: any[]): Answer {
        if (method in this.overrides) {
            return this.overrides[method](params);
        }

        switch (method) {
        case 'getblockcount':
            return HEIGHT;
        case 'getaddressutxos':
            return this.utxos;
        case 'getaddresstxids':
            return [];
        case 'getaddressbalance':
            return { balance: 250_000_000, received: 300_000_000 };
        case 'getnetworkinfo':
            return { relayfee: 0.000001 };
        case 'getblockchaininfo':
            return { consensus: { chaintip: BRANCH, nextblock: BRANCH } };
        case 'sendrawtransaction':
            this.broadcast.push(params[0]);
            return 'broadcast-txid';
        default:
            return { rpcError: { code: -32601, message: `Method not found: ${method}` } };
        }
    }

    async start() {
        this.server = createServer((req: IncomingMessage, res) => {
            let body = '';
            req.on('data', chunk => body += chunk);
            req.on('end', () => {
                const call = JSON.parse(body);
                this.calls.push({ method: call.method, params: call.params });
                this.auth.push(req.headers.authorization);
                const result = this.answer(call.method, call.params);
                res.setHeader('content-type', 'application/json');
                res.end(JSON.stringify(result && typeof result === 'object' && 'rpcError' in result
                    ? { jsonrpc: '2.0', id: call.id, error: (result as any).rpcError }
                    : { jsonrpc: '2.0', id: call.id, result }));
            });
        });
        await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
        this.port = (this.server.address() as AddressInfo).port;
    }

    stop() {
        return new Promise<void>(resolve => this.server.close(() => resolve()));
    }

    called(method: string) {
        return this.calls.filter(call => call.method === method);
    }
}

function utxoAt(chain: 0 | 1, index: number, zats: number, height = HEIGHT - 5, txByte = '01') {
    return fixtureUtxo(deriveTransparentAddress(ACCOUNT, 'mainnet', chain, index), 'mainnet', {
        zats,
        txid: txByte.repeat(32),
        outputIndex: index,
        height,
    });
}

// Why a broadcast does not spend exactly `spent`, each input signed by the key
// of the address it spends for the branch the node reported; undefined if it does.
function spendIssue(hex: string, spent: FixtureUtxo[]) {
    return spendProblem(hex, spent, 'mainnet', parseInt(BRANCH, 16));
}

function gauge() {
    const values: number[] = [];
    return { values, set: (value: number) => { values.push(value); }, last: () => values.at(-1) };
}

function counter() {
    const incs: Record<string, string | number>[] = [];
    return { incs, inc: (labels: Record<string, string | number>) => { incs.push(labels); } };
}

function logger() {
    return {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
    };
}

// Interval timers that run only when a test asks them to.
class ManualTimers implements IntervalTimers {
    tasks: { id: number; task: () => any; ms: number; unrefed: boolean; cleared: boolean }[] = [];

    setInterval(task: () => any, ms: number) {
        const entry = { id: this.tasks.length + 1, task, ms, unrefed: false, cleared: false };
        this.tasks.push(entry);
        return { id: entry.id, unref: () => { entry.unrefed = true; } };
    }

    clearInterval(handle: unknown) {
        const entry = this.tasks.find(each => each.id === (handle as { id: number }).id);
        if (entry) {
            entry.cleared = true;
        }
    }

    every(ms: number) {
        return this.tasks.filter(each => each.ms === ms);
    }
}

const savedConfig = { ...config };
let zebra: FakeZebra;

beforeEach(async () => {
    Object.assign(config, savedConfig, {
        adminApiKey: ADMIN_KEY,
        network: 'mainnet',
        gapLimit: 20,
        zecHost: '127.0.0.1',
        zecUser: undefined,
        zecPass: undefined,
        walletName: 'archon-zec-test',
        feeTarget: 6,
        defaultFeeZat: 10_000,
        defaultFeeRateZatKb: 10_000,
    });
    zebra = new FakeZebra();
    await zebra.start();
    config.zecPort = zebra.port;
});

afterEach(async () => {
    await zebra.stop();
    Object.assign(config, savedConfig);
});

interface Built {
    service: ReturnType<typeof createWalletService>;
    app: ExpressApp;
    timers: ManualTimers;
    log: ReturnType<typeof logger>;
    sleeps: number[];
    mnemonicFetches: () => number;
    metrics: {
        walletBalanceConfirmed: ReturnType<typeof gauge>;
        walletBalanceUnconfirmed: ReturnType<typeof gauge>;
        walletUtxoCount: ReturnType<typeof gauge>;
        walletFeeEstimate: ReturnType<typeof gauge>;
        walletSendsTotal: ReturnType<typeof counter>;
        walletSetupStatus: ReturnType<typeof gauge>;
        walletBlockHeight: ReturnType<typeof gauge>;
    };
}

function build(options: {
    zecClient?: RpcClient;
    fetchMnemonic?: () => Promise<string>;
    version?: () => string;
} = {}): Built {
    const timers = new ManualTimers();
    const log = logger();
    const sleeps: number[] = [];
    let fetches = 0;
    const fetchMnemonic = options.fetchMnemonic ?? (async () => MNEMONIC);
    const keys = new WalletKeys<AccountKey>(async () => {
        fetches++;
        return fetchMnemonic();
    }, mnemonic => deriveAccountKey(mnemonic, 'mainnet'));
    const metrics = {
        walletBalanceConfirmed: gauge(),
        walletBalanceUnconfirmed: gauge(),
        walletUtxoCount: gauge(),
        walletFeeEstimate: gauge(),
        walletSendsTotal: counter(),
        walletSetupStatus: gauge(),
        walletBlockHeight: gauge(),
    };
    const service = createWalletService({
        config: config as AppConfig,
        zecClient: options.zecClient ?? createZcashClient(),
        keys,
        logger: log as unknown as WalletServiceOptions['logger'],
        metrics,
        serviceVersion: options.version ?? (() => '9.9.9'),
        serviceCommit: 'abcdef1',
        timers,
        sleep: async (ms: number) => { sleeps.push(ms); },
    });
    const app = express();
    prepareApp(app, counter(), { observe: () => {} });
    app.use('/api/v1', service.router);
    return { service, app, timers, log, sleeps, mnemonicFetches: () => fetches, metrics };
}

const admin = { [ARCHON_ADMIN_HEADER]: ADMIN_KEY };

// Lets the metrics update that startMetrics starts without awaiting finish.
async function settled(built: Built) {
    for (let i = 0; i < 50 && built.metrics.walletBlockHeight.values.length === 0; i++) {
        await new Promise(resolve => setTimeout(resolve, 10));
    }
}

describe('zcash-wallet derivation vector', () => {
    it('derives the known first transparent address of the test mnemonic', () => {
        expect(deriveTransparentAddress(ACCOUNT, 'mainnet', 0, 0)).toBe(KNOWN_ADDRESS);
    });
});

describe('the libraries the tests use', () => {
    it('are the wallet\'s own Express and @bitgo/utxo-lib', () => {
        const own = path.join(WALLET_DIR, 'node_modules') + path.sep;

        expect(walletRequire.resolve('express').startsWith(own)).toBe(true);
        expect(walletRequire.resolve('@bitgo/utxo-lib').startsWith(own)).toBe(true);
    });
});

describe('normalizePath', () => {
    it('replaces a transaction ID with a placeholder and leaves other paths alone', () => {
        expect(normalizePath('/api/v1/wallet/transaction/abc123')).toBe('/api/v1/wallet/transaction/:txid');
        expect(normalizePath('/api/v1/wallet/balance')).toBe('/api/v1/wallet/balance');
    });
});

describe('prepareApp', () => {
    it('reads JSON bodies and records each request with its normalized route and status', async () => {
        const app = express();
        const requests = counter();
        const durations: { labels: Record<string, string | number>; seconds: number }[] = [];
        prepareApp(app, requests, { observe: (labels, seconds) => { durations.push({ labels, seconds }); } });
        app.post('/api/v1/echo', (req, res) => { res.status(201).json(req.body); });
        app.get('/api/v1/wallet/transaction/:txid', (_req, res) => { res.status(404).end(); });

        await request(app).post('/api/v1/echo').send({ a: 1 }).expect(201, { a: 1 });
        await request(app).get('/api/v1/wallet/transaction/ff00').expect(404);

        expect(requests.incs).toEqual([
            { method: 'POST', route: '/api/v1/echo', status: 201 },
            { method: 'GET', route: '/api/v1/wallet/transaction/:txid', status: 404 },
        ]);
        expect(durations.map(each => each.labels)).toEqual([
            { method: 'POST', route: '/api/v1/echo' },
            { method: 'GET', route: '/api/v1/wallet/transaction/:txid' },
        ]);
        expect(durations.every(each => each.seconds >= 0)).toBe(true);
    });
});

describe('createRequireAdminKey', () => {
    const appWith = (adminApiKey?: string) => {
        const app = express();
        app.get('/guarded', createRequireAdminKey({ adminApiKey }), (_req, res) => { res.json({ ok: true }); });
        return app;
    };

    it('refuses every request when no admin key is configured', async () => {
        await request(appWith(undefined)).get('/guarded').set(ARCHON_ADMIN_HEADER, ADMIN_KEY)
            .expect(403, { error: 'Admin API key not configured' });
    });

    it('asks for the key when the header is missing', async () => {
        await request(appWith(ADMIN_KEY)).get('/guarded').expect(401, { error: 'Admin API key required' });
    });

    it.each([
        ['a key of another length', 'short'],
        ['a key of the same length', 'admin-secreT'],
    ])('refuses %s', async (_name, key) => {
        await request(appWith(ADMIN_KEY)).get('/guarded').set(ARCHON_ADMIN_HEADER, key)
            .expect(401, { error: 'Invalid admin API key' });
    });

    it('passes the right key through', async () => {
        await request(appWith(ADMIN_KEY)).get('/guarded').set(ARCHON_ADMIN_HEADER, ADMIN_KEY).expect(200, { ok: true });
    });
});

describe('createFetchMnemonic', () => {
    let keymaster: Server;
    let seen: (string | undefined)[];
    let url: string;

    beforeEach(async () => {
        seen = [];
        keymaster = createServer((req, res) => {
            seen.push(req.headers[ARCHON_ADMIN_HEADER] as string | undefined);
            expect(req.url).toBe('/api/v1/wallet/mnemonic');
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ mnemonic: MNEMONIC }));
        });
        await new Promise<void>(resolve => keymaster.listen(0, '127.0.0.1', resolve));
        url = `http://127.0.0.1:${(keymaster.address() as AddressInfo).port}`;
    });

    afterEach(() => new Promise<void>(resolve => keymaster.close(() => resolve())));

    it('sends the admin key to Keymaster and returns the mnemonic', async () => {
        await expect(createFetchMnemonic({ adminApiKey: ADMIN_KEY, keymasterURL: url })()).resolves.toBe(MNEMONIC);
        expect(seen).toEqual([ADMIN_KEY]);
    });

    it('sends no key when none is configured', async () => {
        await expect(createFetchMnemonic({ keymasterURL: url })()).resolves.toBe(MNEMONIC);
        expect(seen).toEqual([undefined]);
    });
});

describe('the Zebra RPC client', () => {
    it('posts a JSON-RPC 2.0 call and returns its result', async () => {
        await expect(createZcashClient().command('getblockcount')).resolves.toBe(HEIGHT);
        expect(zebra.calls).toEqual([{ method: 'getblockcount', params: [] }]);
        expect(zebra.auth).toEqual([undefined]);
    });

    it('sends basic auth when a user or password is configured', async () => {
        config.zecUser = 'zebra';
        config.zecPass = 'secret';

        await createZcashClient().command('getblockcount');

        expect(zebra.auth).toEqual([`Basic ${Buffer.from('zebra:secret').toString('base64')}`]);
    });

    it('throws the message of an error answered with HTTP 200', async () => {
        zebra.overrides.getblock = () => ({ rpcError: { code: -5, message: 'block height not in best chain' } });

        const error = await createZcashClient().command('getblock', ['1']).catch(e => e);

        expect(error).toBeInstanceOf(Error);
        expect(error.message).toBe('block height not in best chain');
    });

    it('names the method when the error has no message', async () => {
        zebra.overrides.getblock = () => ({ rpcError: { code: -1 } });

        await expect(createZcashClient().command('getblock')).rejects.toThrow('Zcash RPC getblock failed');
    });
});

describe('setUp', () => {
    it('sets up the wallet, marks it ready and starts the metrics', async () => {
        const built = build();

        await built.service.setUp();
        await settled(built);

        expect(built.service.isReady()).toBe(true);
        expect(built.metrics.walletSetupStatus.values).toEqual([1]);
        expect(built.sleeps).toEqual([]);
        expect(built.timers.every(30000)).toEqual([]);
        expect(built.timers.every(60_000)).toHaveLength(1);
        expect(built.log.info).toHaveBeenCalledWith(expect.objectContaining({ walletName: 'archon-zec-test' }), 'Transparent Zcash wallet ready');
        // Setup checks that Zebra has the address-index RPCs.
        expect(zebra.called('getaddressutxos').length).toBeGreaterThan(0);
    });

    it('retries twelve times ten seconds apart, then starts without a wallet and retries every 30 seconds', async () => {
        const built = build({ fetchMnemonic: async () => { throw new Error('Keymaster not ready'); } });

        await built.service.setUp();

        expect(built.service.isReady()).toBe(false);
        expect(built.sleeps).toEqual(Array(11).fill(10000));
        expect(built.log.warn).toHaveBeenCalledWith('Wallet setup attempt 1/12 failed: Keymaster not ready. Retrying in 10s...');
        expect(built.log.error).toHaveBeenCalledWith(expect.anything(), 'Wallet setup failed after 12 attempts, starting without wallet');
        expect(built.log.warn).toHaveBeenCalledWith('Wallet service starting without an active transparent wallet');
        expect(built.metrics.walletSetupStatus.values).toEqual([0]);
        expect(built.timers.every(60_000)).toEqual([]);
        const [retry] = built.timers.every(30000);
        expect(retry.unrefed).toBe(true);
    });

    it('becomes ready on a later retry once setup succeeds, and stops retrying', async () => {
        let keymasterUp = false;
        const built = build({
            fetchMnemonic: async () => {
                if (!keymasterUp) {
                    throw new Error('Keymaster not ready');
                }
                return MNEMONIC;
            },
        });
        await built.service.setUp();
        const [retry] = built.timers.every(30000);

        await retry.task();
        expect(built.service.isReady()).toBe(false);
        expect(built.log.debug).toHaveBeenCalledWith(expect.anything(), 'Wallet setup still failing');

        keymasterUp = true;
        await retry.task();
        await settled(built);

        expect(built.service.isReady()).toBe(true);
        expect(built.metrics.walletSetupStatus.values).toEqual([0, 1]);
        expect(retry.cleared).toBe(true);
        expect(built.timers.every(60_000)).toHaveLength(1);
    });

    it('does not start a retry while the previous one is still running', async () => {
        let release!: () => void;
        let entered!: () => void;
        const enteredSetup = new Promise<void>(resolve => { entered = resolve; });
        let calls = 0;
        const built = build({
            zecClient: {
                async command<T>(method: string): Promise<T> {
                    if (method !== 'getblockcount') {
                        return (method === 'getaddressbalance' ? { balance: 0, received: 0 } : []) as T;
                    }
                    calls++;
                    if (calls <= 12) {
                        throw new Error('Zebra starting');
                    }
                    entered();
                    await new Promise<void>(resolve => { release = resolve; });
                    return HEIGHT as T;
                },
            },
        });
        await built.service.setUp();
        const [retry] = built.timers.every(30000);

        const first = retry.task();
        await enteredSetup;
        await retry.task();
        expect(calls).toBe(13);

        release();
        await first;
        expect(built.service.isReady()).toBe(true);
    });
});

describe('updateMetrics', () => {
    it('sets the balance, UTXO count, fee estimate and block height gauges', async () => {
        zebra.utxos = [utxoAt(0, 0, 50_000), utxoAt(0, 1, 70_000, 0, '02')];
        const built = build();

        await built.service.updateMetrics();

        expect(built.metrics.walletBalanceConfirmed.last()).toBe(2.5);
        expect(built.metrics.walletBalanceUnconfirmed.last()).toBe(0);
        // Unconfirmed UTXOs are counted too.
        expect(built.metrics.walletUtxoCount.last()).toBe(2);
        // A relay fee of 0.000001 ZEC/kB is 0.1 zats/vB.
        expect(built.metrics.walletFeeEstimate.last()).toBeCloseTo(0.1);
        expect(built.metrics.walletBlockHeight.last()).toBe(HEIGHT);
    });

    it('uses the configured fee rate when Zebra reports no relay fee', async () => {
        zebra.overrides.getnetworkinfo = () => ({});
        const built = build();

        await built.service.updateMetrics();

        expect(built.metrics.walletFeeEstimate.last()).toBeCloseTo(10);
    });

    it('logs a failure at debug level and leaves the gauges alone', async () => {
        const built = build({ zecClient: { command: () => Promise.reject(new Error('connect ECONNREFUSED')) } });

        await expect(built.service.updateMetrics()).resolves.toBeUndefined();

        expect(built.log.debug).toHaveBeenCalledWith(expect.anything(), 'Metrics update failed');
        expect(built.metrics.walletBalanceConfirmed.values).toEqual([]);
    });

    it('starts the metrics update only once', async () => {
        const built = build();

        built.service.startMetrics();
        built.service.startMetrics();
        await settled(built);

        expect(built.timers.every(60_000)).toHaveLength(1);
        expect(built.metrics.walletBlockHeight.values).toEqual([HEIGHT]);
    });
});

describe('routes', () => {
    it('reports the version without the admin key, as it is when asked', async () => {
        let version = 'unknown';
        const built = build({ version: () => version });

        await request(built.app).get('/api/v1/wallet/version').expect(200, { version: 'unknown', commit: 'abcdef1' });
        version = '0.16.0';
        await request(built.app).get('/api/v1/wallet/version').expect(200, { version: '0.16.0', commit: 'abcdef1' });
    });

    it.each([
        ['post', '/wallet/setup'],
        ['get', '/wallet/balance'],
        ['get', '/wallet/address'],
        ['get', '/wallet/transactions'],
        ['get', '/wallet/utxos'],
        ['get', '/wallet/fee-estimate'],
        ['get', '/wallet/info'],
        ['post', '/wallet/send'],
        ['post', '/wallet/anchor'],
        ['get', '/wallet/transaction/abc'],
        ['post', '/wallet/bump-fee'],
    ] as const)('%s %s needs the admin key', async (method, path) => {
        const built = build();

        await request(built.app)[method](`/api/v1${path}`).expect(401, { error: 'Admin API key required' });
        expect(zebra.calls).toEqual([]);
    });

    describe('POST /wallet/setup', () => {
        it('sets up a wallet that failed at startup, marks it ready and starts the metrics', async () => {
            let keymasterUp = false;
            const built = build({
                fetchMnemonic: async () => {
                    if (!keymasterUp) {
                        throw new Error('Keymaster not ready');
                    }
                    return MNEMONIC;
                },
            });
            await built.service.setUp();
            keymasterUp = true;

            const res = await request(built.app).post('/api/v1/wallet/setup').set(admin).expect(200);
            await settled(built);

            expect(res.body).toMatchObject({ ok: true, network: 'mainnet', walletName: 'archon-zec-test' });
            expect(res.body.descriptors[0]).toBe("transparent-p2pkh:m/44'/133'/0'/0/0-19");
            expect(built.service.isReady()).toBe(true);
            expect(built.metrics.walletSetupStatus.values).toEqual([0, 1]);
            expect(built.timers.every(60_000)).toHaveLength(1);
            expect(built.mnemonicFetches()).toBe(13);
        });

        it('loads the keys again even when it already has them', async () => {
            const built = build();
            await built.service.setUp();

            await request(built.app).post('/api/v1/wallet/setup').set(admin).expect(200);

            expect(built.mnemonicFetches()).toBe(2);
        });

        it('answers 500 with the error when setup fails', async () => {
            zebra.overrides.getaddressutxos = () => ({ rpcError: { code: -32601, message: 'Method not found' } });
            const built = build();

            await request(built.app).post('/api/v1/wallet/setup').set(admin).expect(500, { error: 'Method not found' });
            expect(built.service.isReady()).toBe(false);
            expect(built.log.error).toHaveBeenCalledWith(expect.anything(), 'Wallet setup failed');
        });
    });

    it('GET /wallet/balance answers the balance in ZEC', async () => {
        const built = build();

        await request(built.app).get('/api/v1/wallet/balance').set(admin)
            .expect(200, { balance: 2.5, unconfirmed_balance: 0, network: 'mainnet' });
    });

    it('GET /wallet/address answers the first unused receive address', async () => {
        const built = build();

        await request(built.app).get('/api/v1/wallet/address').set(admin)
            .expect(200, { address: KNOWN_ADDRESS, network: 'mainnet' });
    });

    describe('GET /wallet/transactions', () => {
        it.each([
            ['count=0', 'Invalid "count" parameter'],
            ['count=abc', 'Invalid "count" parameter'],
            ['skip=-1', 'Invalid "skip" parameter'],
            ['skip=x', 'Invalid "skip" parameter'],
        ])('refuses %s', async (query, error) => {
            await request(build().app).get(`/api/v1/wallet/transactions?${query}`).set(admin).expect(400, { error });
        });

        it('lists the newest transactions first, skipping and counting as asked', async () => {
            zebra.overrides.getaddresstxids = () => ['tx-1', 'tx-2', 'tx-3'];
            zebra.overrides.getrawtransaction = ([txid]) => ({ txid, confirmations: 1, vout: [] });

            const res = await request(build().app).get('/api/v1/wallet/transactions?count=1&skip=1').set(admin).expect(200);

            expect(res.body).toEqual({ transactions: [{ txid: 'tx-2', confirmations: 1, details: [] }], network: 'mainnet' });
        });
    });

    describe('GET /wallet/utxos', () => {
        beforeEach(() => {
            zebra.utxos = [utxoAt(0, 0, 50_000), utxoAt(0, 1, 70_000, 0, '02')];
        });

        it('refuses a negative or unreadable minconf', async () => {
            await request(build().app).get('/api/v1/wallet/utxos?minconf=-1').set(admin).expect(400, { error: 'Invalid "minconf" parameter' });
            await request(build().app).get('/api/v1/wallet/utxos?minconf=x').set(admin).expect(400, { error: 'Invalid "minconf" parameter' });
        });

        it('lists confirmed UTXOs by default and unconfirmed ones with minconf=0', async () => {
            const confirmed = await request(build().app).get('/api/v1/wallet/utxos').set(admin).expect(200);
            const all = await request(build().app).get('/api/v1/wallet/utxos?minconf=0').set(admin).expect(200);

            expect(confirmed.body.utxos.map((utxo: any) => utxo.zats)).toEqual([50_000]);
            expect(all.body.utxos.map((utxo: any) => utxo.zats)).toEqual([50_000, 70_000]);
            expect(all.body.network).toBe('mainnet');
        });
    });

    describe('GET /wallet/fee-estimate', () => {
        it('refuses a block count below 1', async () => {
            await request(build().app).get('/api/v1/wallet/fee-estimate?blocks=0').set(admin).expect(400, { error: 'Invalid "blocks" parameter' });
        });

        it('answers the relay fee for the configured target, or the target asked for', async () => {
            await request(build().app).get('/api/v1/wallet/fee-estimate').set(admin)
                .expect(200, { feerate: 0.000001, blocks: 6, network: 'mainnet' });
            await request(build().app).get('/api/v1/wallet/fee-estimate?blocks=2').set(admin)
                .expect(200, { feerate: 0.000001, blocks: 2, network: 'mainnet' });
        });
    });

    it('GET /wallet/info reports whether Zebra has the RPCs the wallet needs', async () => {
        const ready = await request(build().app).get('/api/v1/wallet/info').set(admin).expect(200);
        zebra.overrides.getaddressbalance = () => ({ rpcError: { code: -32601, message: 'Method not found' } });
        const missing = await request(build().app).get('/api/v1/wallet/info').set(admin).expect(200);

        expect(ready.body).toMatchObject({ network: 'mainnet', ready: true, descriptorCount: 2, addressCount: 40 });
        expect(ready.body.xpub).toMatch(/^xpub/);
        expect(missing.body).toMatchObject({ ready: false, descriptorCount: 0, addressCount: 0 });
    });

    describe('POST /wallet/send', () => {
        it.each([
            [{ amount: 0.001 }, 'Missing or invalid "to" address'],
            [{ to: 7, amount: 0.001 }, 'Missing or invalid "to" address'],
            [{ to: RECIPIENT }, 'Missing or invalid "amount" (ZEC)'],
            [{ to: RECIPIENT, amount: '0.001' }, 'Missing or invalid "amount" (ZEC)'],
            [{ to: RECIPIENT, amount: 0 }, 'Missing or invalid "amount" (ZEC)'],
            [{ to: RECIPIENT, amount: -1 }, 'Missing or invalid "amount" (ZEC)'],
        ])('refuses %j', async (body, error) => {
            const built = build();

            await request(built.app).post('/api/v1/wallet/send').set(admin).send(body).expect(400, { error });
            expect(zebra.broadcast).toEqual([]);
            expect(built.metrics.walletSendsTotal.incs).toEqual([]);
        });

        it('signs and broadcasts the payment and counts it', async () => {
            const utxo = utxoAt(0, 0, 500_000);
            zebra.utxos = [utxo];
            const built = build();

            await request(built.app).post('/api/v1/wallet/send').set(admin).send({ to: RECIPIENT, amount: 0.001 })
                .expect(200, { txid: 'broadcast-txid', fee: 0.0001, network: 'mainnet' });

            expect(zebra.broadcast).toHaveLength(1);
            expect(spendIssue(zebra.broadcast[0], [utxo])).toBeUndefined();
            expect(built.metrics.walletSendsTotal.incs).toEqual([{ status: 'success' }]);
        });

        it('passes on the fee rate and the request to take the fee out of the amount', async () => {
            const utxo = utxoAt(0, 0, 100_000);
            zebra.utxos = [utxo];
            const built = build();

            await request(built.app).post('/api/v1/wallet/send').set(admin)
                .send({ to: RECIPIENT, amount: 0.001, feeRate: 100, subtractFee: true })
                .expect(200, { txid: 'broadcast-txid', fee: 0.000298, network: 'mainnet' });

            expect(spendIssue(zebra.broadcast[0], [utxo])).toBeUndefined();
            const tx = parseTransaction(zebra.broadcast[0], 'mainnet');
            expect(tx.outs.map((out: any) => Number(out.value))).toEqual([100_000 - 29_800]);
        });

        it('answers 500 and counts a failure when the wallet cannot pay', async () => {
            zebra.utxos = [utxoAt(0, 0, 5_000)];
            const built = build();

            await request(built.app).post('/api/v1/wallet/send').set(admin).send({ to: RECIPIENT, amount: 0.001 })
                .expect(500, { error: 'Insufficient confirmed transparent Zcash funds' });
            expect(built.metrics.walletSendsTotal.incs).toEqual([{ status: 'failed' }]);
        });

        it('answers 500 with the node\'s message when it refuses the broadcast', async () => {
            zebra.utxos = [utxoAt(0, 0, 500_000)];
            zebra.overrides.sendrawtransaction = () => ({ rpcError: { code: -26, message: '16: mandatory-script-verify-flag-failed' } });
            const built = build();

            await request(built.app).post('/api/v1/wallet/send').set(admin).send({ to: RECIPIENT, amount: 0.001 })
                .expect(500, { error: '16: mandatory-script-verify-flag-failed' });
            expect(built.metrics.walletSendsTotal.incs).toEqual([{ status: 'failed' }]);
        });
    });

    describe('POST /wallet/anchor', () => {
        it.each([
            [{}, 'Missing or invalid "data" string'],
            [{ data: 42 }, 'Missing or invalid "data" string'],
            // 27 characters but 81 bytes.
            [{ data: '€'.repeat(27) }, 'OP_RETURN data exceeds 80 byte limit'],
        ])('refuses %j', async (body, error) => {
            await request(build().app).post('/api/v1/wallet/anchor').set(admin).send(body).expect(400, { error });
            expect(zebra.broadcast).toEqual([]);
        });

        it('anchors the data in a signed transaction and counts it', async () => {
            const utxo = utxoAt(0, 0, 50_000);
            zebra.utxos = [utxo];
            const built = build();
            const data = `did:cid:${'a'.repeat(54)}`;

            await request(built.app).post('/api/v1/wallet/anchor').set(admin).send({ data })
                .expect(200, { txid: 'broadcast-txid', fee: 0.0002, network: 'mainnet' });

            expect(spendIssue(zebra.broadcast[0], [utxo])).toBeUndefined();
            const tx = parseTransaction(zebra.broadcast[0], 'mainnet');
            expect(utxolib.script.decompile(tx.outs[0].script)?.[1]).toEqual(Buffer.from(data));
            expect(built.metrics.walletSendsTotal.incs).toEqual([{ status: 'success' }]);
        });

        it('answers 500 and counts a failure when no UTXO is confirmed', async () => {
            const built = build();

            await request(built.app).post('/api/v1/wallet/anchor').set(admin).send({ data: 'hello' })
                .expect(500, { error: 'No confirmed transparent Zcash UTXOs available' });
            expect(built.metrics.walletSendsTotal.incs).toEqual([{ status: 'failed' }]);
        });
    });

    describe('GET /wallet/transaction/:txid', () => {
        it('answers the transaction', async () => {
            zebra.overrides.getrawtransaction = ([txid, verbose]) => ({ txid, confirmations: 3, blockhash: 'hash', verbose, vout: [] });

            await request(build().app).get('/api/v1/wallet/transaction/abc').set(admin)
                .expect(200, { txid: 'abc', confirmations: 3, blockhash: 'hash', details: [], network: 'mainnet' });
            expect(zebra.called('getrawtransaction')).toEqual([{ method: 'getrawtransaction', params: ['abc', 1] }]);
        });

        it.each([
            ['No such mempool or blockchain transaction. Use gettransaction for wallet transactions.'],
            ['transaction not found'],
        ])('answers 404 when Zebra says %j', async (message) => {
            zebra.overrides.getrawtransaction = () => ({ rpcError: { code: -5, message } });

            await request(build().app).get('/api/v1/wallet/transaction/abc').set(admin)
                .expect(404, { error: 'Transaction not found in wallet' });
        });

        it('answers 500 for any other failure', async () => {
            const built = build({ zecClient: { command: () => Promise.reject(new Error('connect ECONNREFUSED')) } });

            await request(built.app).get('/api/v1/wallet/transaction/abc').set(admin).expect(500, { error: 'connect ECONNREFUSED' });
        });
    });

    it('POST /wallet/bump-fee answers 501, since transparent fee bumping is not supported', async () => {
        const built = build();

        await request(built.app).post('/api/v1/wallet/bump-fee').set(admin)
            .expect(501, { error: 'Zcash transparent fee bumping is not supported by zcash-wallet v1' });
        expect(built.log.warn).toHaveBeenCalledWith(expect.anything(), 'Fee bump requested but unsupported');
    });

    it.each([
        ['get', '/wallet/balance', 'Failed to get balance'],
        ['get', '/wallet/address', 'Failed to get address'],
        ['get', '/wallet/transactions', 'Failed to get transactions'],
        ['get', '/wallet/utxos', 'Failed to get UTXOs'],
        ['get', '/wallet/fee-estimate', 'Failed to estimate fee'],
    ] as const)('%s %s answers 500 when Zebra cannot be reached', async (method, path, logged) => {
        const built = build({ zecClient: { command: () => Promise.reject(new Error('connect ECONNREFUSED')) } });

        await request(built.app)[method](`/api/v1${path}`).set(admin).expect(500, { error: 'connect ECONNREFUSED' });
        expect(built.log.error).toHaveBeenCalledWith(expect.anything(), logged);
    });

    it('GET /wallet/info answers 500 when the keys cannot be loaded', async () => {
        const built = build({ fetchMnemonic: async () => { throw new Error('Keymaster not ready'); } });

        await request(built.app).get('/api/v1/wallet/info').set(admin).expect(500, { error: 'Keymaster not ready' });
        expect(built.log.error).toHaveBeenCalledWith(expect.anything(), 'Failed to get wallet info');
    });
});
