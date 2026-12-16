import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import pino from 'pino';
import type { Logger } from 'pino';
import {
    createFetchMnemonic,
    createLogger,
    createMetricsApp,
    createRequireAdminKey,
    createWalletService,
    normalizePath,
    prepareApp,
} from '../../services/mediators/filecoin-wallet/src/wallet-service.ts';
import type { Timers, WalletOps } from '../../services/mediators/filecoin-wallet/src/wallet-service.ts';
import type { AppConfig } from '../../services/mediators/filecoin-wallet/src/config.ts';

// BIP-39 test mnemonic (DO NOT use for real funds)
const TEST_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const ADMIN_KEY = 'admin-key';
const ADDRESS = '0x64e8dbc7ec95c855ed84e7e3e6700f666dc7d23f';

const baseConfig: AppConfig = {
    port: 0,
    metricsPort: 0,
    keymasterURL: 'http://keymaster.invalid',
    adminApiKey: ADMIN_KEY,
    derivationPath: "m/44'/461'/0'/0/0",
    network: 'calibration',
    ipfsApiUrl: 'http://ipfs.invalid/api/v0',
};

function fakeLogger() {
    return {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
    };
}

function fakeWallet() {
    return {
        configureWallet: jest.fn<WalletOps['configureWallet']>().mockReturnValue(ADDRESS),
        getWalletAddress: jest.fn<WalletOps['getWalletAddress']>().mockReturnValue(ADDRESS),
        getPaymentInfo: jest.fn<WalletOps['getPaymentInfo']>().mockResolvedValue({ filBalance: '5', usdfcBalance: '7', derivationPath: baseConfig.derivationPath }),
        pinCid: jest.fn<WalletOps['pinCid']>().mockResolvedValue({ requestid: 'r1', status: 'pinned', cid: 'bafy' }),
    };
}

// Interval timers the test fires by hand.
function manualTimers() {
    const scheduled: { task: () => void; ms: number; cleared: boolean; unref: jest.Mock }[] = [];
    const timers: Timers = {
        setInterval(task, ms) {
            const entry = { task, ms, cleared: false, unref: jest.fn() };
            scheduled.push(entry);
            return entry;
        },
        clearInterval(handle) {
            (handle as { cleared: boolean }).cleared = true;
        },
    };
    return { timers, scheduled };
}

function build(options: {
    config?: Partial<AppConfig>;
    fetchMnemonic?: () => Promise<string>;
    wallet?: ReturnType<typeof fakeWallet>;
    timers?: Timers;
    sleep?: (ms: number) => Promise<void>;
} = {}) {
    const logger = fakeLogger();
    const wallet = options.wallet ?? fakeWallet();
    const pinsTotal = { inc: jest.fn() };
    const walletSetupStatus = { set: jest.fn() };
    const sleep = options.sleep ?? jest.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined);
    const fetchMnemonic = options.fetchMnemonic ?? jest.fn<() => Promise<string>>().mockResolvedValue(TEST_MNEMONIC);
    const service = createWalletService({
        config: { ...baseConfig, ...options.config },
        logger: logger as unknown as Logger,
        wallet,
        fetchMnemonic,
        metrics: { pinsTotal, walletSetupStatus },
        serviceVersion: () => '9.9.9',
        serviceCommit: 'abcdef1',
        timers: options.timers ?? manualTimers().timers,
        sleep,
    });
    const app = express();
    const httpRequestsTotal = { inc: jest.fn() };
    const httpRequestDuration = { observe: jest.fn() };
    prepareApp(app, logger as unknown as Logger, { httpRequestsTotal, httpRequestDuration }, false);
    app.use('/api/v1', service.router);
    return { service, app, logger, wallet, pinsTotal, walletSetupStatus, sleep, fetchMnemonic, httpRequestsTotal, httpRequestDuration };
}

const admin = { 'X-Archon-Admin-Key': ADMIN_KEY };

describe('filecoin wallet normalizePath', () => {
    it('keeps the path as it is', () => {
        expect(normalizePath('/api/v1/wallet/pin')).toBe('/api/v1/wallet/pin');
    });
});

describe('filecoin wallet admin key', () => {
    function check(config: Pick<AppConfig, 'adminApiKey'>, headers: Record<string, string>) {
        const app = express();
        app.use(createRequireAdminKey(config));
        app.get('/', (_req, res) => {
            res.json({ ok: true });
        });
        return request(app).get('/').set(headers);
    }

    it('refuses every request when no admin key is configured', async () => {
        const res = await check({ adminApiKey: undefined }, { 'X-Archon-Admin-Key': 'anything' });
        expect(res.status).toBe(403);
        expect(res.body).toEqual({ error: 'Admin API key not configured' });
    });

    it('refuses a request without the header', async () => {
        const res = await check({ adminApiKey: ADMIN_KEY }, {});
        expect(res.status).toBe(401);
        expect(res.body).toEqual({ error: 'Admin API key required' });
    });

    it('refuses a wrong key, including one of another length', async () => {
        for (const key of ['admin-kez', 'short']) {
            const res = await check({ adminApiKey: ADMIN_KEY }, { 'X-Archon-Admin-Key': key });
            expect(res.status).toBe(401);
            expect(res.body).toEqual({ error: 'Invalid admin API key' });
        }
    });

    it('lets the configured key through', async () => {
        const res = await check({ adminApiKey: ADMIN_KEY }, admin);
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ ok: true });
    });

    it('guards every wallet route', async () => {
        const { app } = build();
        for (const [method, path] of [['get', '/api/v1/wallet/version'], ['get', '/api/v1/wallet/balance'], ['post', '/api/v1/wallet/pin']] as const) {
            const res = await request(app)[method](path);
            expect(res.status).toBe(401);
        }
    });
});

describe('filecoin wallet mnemonic fetch', () => {
    it('asks the Keymaster with the admin key and returns its mnemonic', async () => {
        const get = jest.fn<(url: string, options: any) => Promise<any>>().mockResolvedValue({ data: { mnemonic: TEST_MNEMONIC } });
        const fetchMnemonic = createFetchMnemonic({ keymasterURL: 'http://km:4226', adminApiKey: ADMIN_KEY }, { get } as any);

        await expect(fetchMnemonic()).resolves.toBe(TEST_MNEMONIC);
        expect(get).toHaveBeenCalledWith('http://km:4226/api/v1/wallet/mnemonic', { headers: { 'X-Archon-Admin-Key': ADMIN_KEY } });
    });

    it('sends no header when no admin key is configured', async () => {
        const get = jest.fn<(url: string, options: any) => Promise<any>>().mockResolvedValue({ data: { mnemonic: TEST_MNEMONIC } });
        const fetchMnemonic = createFetchMnemonic({ keymasterURL: 'http://km:4226', adminApiKey: undefined }, { get } as any);

        await fetchMnemonic();
        expect(get).toHaveBeenCalledWith('http://km:4226/api/v1/wallet/mnemonic', { headers: {} });
    });

    it('passes on a failure to reach the Keymaster', async () => {
        const get = jest.fn<(url: string, options: any) => Promise<any>>().mockRejectedValue(new Error('connect ECONNREFUSED'));
        const fetchMnemonic = createFetchMnemonic({ keymasterURL: 'http://km:4226', adminApiKey: ADMIN_KEY }, { get } as any);

        await expect(fetchMnemonic()).rejects.toThrow('connect ECONNREFUSED');
    });
});

describe('filecoin wallet setup', () => {
    it('configures the wallet from the Keymaster mnemonic on the first attempt', async () => {
        const { service, wallet, walletSetupStatus, logger, sleep } = build();

        await service.setUp();

        expect(wallet.configureWallet).toHaveBeenCalledWith(TEST_MNEMONIC);
        expect(service.isReady()).toBe(true);
        expect(walletSetupStatus.set).toHaveBeenCalledWith(1);
        expect(sleep).not.toHaveBeenCalled();
        expect(logger.info).toHaveBeenCalledWith(
            { address: ADDRESS, network: 'calibration', derivationPath: baseConfig.derivationPath },
            'Filecoin wallet ready',
        );
    });

    it('waits 10 s between attempts until the Keymaster answers', async () => {
        const fetchMnemonic = jest.fn<() => Promise<string>>()
            .mockRejectedValueOnce(new Error('not yet'))
            .mockRejectedValueOnce(new Error('still not'))
            .mockResolvedValue(TEST_MNEMONIC);
        const { service, logger, sleep, walletSetupStatus } = build({ fetchMnemonic });

        await service.setUp();

        expect(fetchMnemonic).toHaveBeenCalledTimes(3);
        expect(sleep).toHaveBeenCalledTimes(2);
        expect(sleep).toHaveBeenCalledWith(10000);
        expect(logger.warn).toHaveBeenCalledWith('Wallet setup attempt 1/12 failed: not yet. Retrying in 10s...');
        expect(logger.warn).toHaveBeenCalledWith('Wallet setup attempt 2/12 failed: still not. Retrying in 10s...');
        expect(walletSetupStatus.set).toHaveBeenCalledWith(1);
        expect(service.isReady()).toBe(true);
    });

    it('starts without a wallet after 12 failed attempts and retries every 30 s', async () => {
        const { timers, scheduled } = manualTimers();
        const fetchMnemonic = jest.fn<() => Promise<string>>().mockRejectedValue(new Error('down'));
        const { service, logger, sleep, walletSetupStatus, wallet } = build({ fetchMnemonic, timers });

        await service.setUp();

        expect(fetchMnemonic).toHaveBeenCalledTimes(12);
        expect(sleep).toHaveBeenCalledTimes(11);
        expect(logger.error).toHaveBeenCalledWith({ err: expect.any(Error) }, 'Wallet setup failed after retries, starting without wallet');
        expect(walletSetupStatus.set).toHaveBeenCalledWith(0);
        expect(service.isReady()).toBe(false);
        expect(scheduled).toHaveLength(1);
        expect(scheduled[0].ms).toBe(30000);
        expect(scheduled[0].unref).toHaveBeenCalled();

        // A retry that still fails leaves the wallet unconfigured and the timer running.
        await scheduled[0].task();
        expect(logger.debug).toHaveBeenCalledWith({ err: expect.any(Error) }, 'Wallet setup still failing');
        expect(scheduled[0].cleared).toBe(false);
        expect(wallet.configureWallet).not.toHaveBeenCalled();

        // Once the Keymaster answers, the retry configures the wallet and stops.
        fetchMnemonic.mockResolvedValue(TEST_MNEMONIC);
        await scheduled[0].task();
        expect(wallet.configureWallet).toHaveBeenCalledWith(TEST_MNEMONIC);
        expect(service.isReady()).toBe(true);
        expect(walletSetupStatus.set).toHaveBeenLastCalledWith(1);
        expect(scheduled[0].cleared).toBe(true);
    });

    it('does not start a second retry while one is still running', async () => {
        const { timers, scheduled } = manualTimers();
        const fetchMnemonic = jest.fn<() => Promise<string>>().mockRejectedValue(new Error('down'));
        const { service } = build({ fetchMnemonic, timers });
        await service.setUp();
        fetchMnemonic.mockClear();

        let answer!: (mnemonic: string) => void;
        fetchMnemonic.mockImplementationOnce(() => new Promise(resolve => {
            answer = resolve;
        }));

        const first = scheduled[0].task() as unknown as Promise<void>;
        await scheduled[0].task();
        expect(fetchMnemonic).toHaveBeenCalledTimes(1);

        answer(TEST_MNEMONIC);
        await first;
        expect(service.isReady()).toBe(true);
    });

    it('counts a wallet that cannot be configured as a failed attempt', async () => {
        const wallet = fakeWallet();
        wallet.configureWallet
            .mockImplementationOnce(() => {
                throw new Error('Could not derive Filecoin private key');
            });
        const { service, logger } = build({ wallet });

        await service.setUp();

        expect(logger.warn).toHaveBeenCalledWith('Wallet setup attempt 1/12 failed: Could not derive Filecoin private key. Retrying in 10s...');
        expect(service.isReady()).toBe(true);
    });
});

describe('filecoin wallet routes', () => {
    it('reports its version, network and address once ready', async () => {
        const { app, service } = build();
        await service.setUp();

        const res = await request(app).get('/api/v1/wallet/version').set(admin);

        expect(res.status).toBe(200);
        expect(res.body).toEqual({
            version: '9.9.9',
            commit: 'abcdef1',
            network: 'calibration',
            address: ADDRESS,
            derivationPath: baseConfig.derivationPath,
            ipfsApiUrl: baseConfig.ipfsApiUrl,
        });
    });

    it('reports no address before the wallet is configured', async () => {
        const { app, wallet } = build();

        const res = await request(app).get('/api/v1/wallet/version').set(admin);

        expect(res.status).toBe(200);
        expect(res.body.address).toBeNull();
        expect(wallet.getWalletAddress).not.toHaveBeenCalled();
    });

    it('reads the version each time it is asked', async () => {
        let version = 'unknown';
        const logger = fakeLogger();
        const service = createWalletService({
            config: baseConfig,
            logger: logger as unknown as Logger,
            wallet: fakeWallet(),
            fetchMnemonic: async () => TEST_MNEMONIC,
            metrics: { pinsTotal: { inc: jest.fn() }, walletSetupStatus: { set: jest.fn() } },
            serviceVersion: () => version,
            serviceCommit: 'abcdef1',
            timers: manualTimers().timers,
        });
        const app = express();
        app.use('/api/v1', service.router);

        expect((await request(app).get('/api/v1/wallet/version').set(admin)).body.version).toBe('unknown');
        version = '0.16.0';
        expect((await request(app).get('/api/v1/wallet/version').set(admin)).body.version).toBe('0.16.0');
    });

    it('answers the payment status with FIL and USDFC balances', async () => {
        const { app, wallet } = build();

        const res = await request(app).get('/api/v1/wallet/balance').set(admin);

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ filBalance: '5', usdfcBalance: '7', derivationPath: baseConfig.derivationPath });
        expect(wallet.getPaymentInfo).toHaveBeenCalledTimes(1);
    });

    it('answers 500 with the message when the payment status cannot be read', async () => {
        const wallet = fakeWallet();
        wallet.getPaymentInfo.mockRejectedValue(new Error('Filecoin wallet not configured'));
        const { app, logger } = build({ wallet });

        const res = await request(app).get('/api/v1/wallet/balance').set(admin);

        expect(res.status).toBe(500);
        expect(res.body).toEqual({ error: 'Filecoin wallet not configured' });
        expect(logger.error).toHaveBeenCalledWith({ err: expect.any(Error) }, 'Failed to get Filecoin payment info');
    });

    it('pins a CID with its fingerprint and registry and counts it', async () => {
        const { app, wallet, pinsTotal } = build();

        const res = await request(app)
            .post('/api/v1/wallet/pin')
            .set(admin)
            .send({ cid: 'bafyroot', fingerprint: 'fp', registry: 'pin' });

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ requestid: 'r1', status: 'pinned', cid: 'bafy' });
        expect(wallet.pinCid).toHaveBeenCalledWith('bafyroot', 'fp', 'pin');
        expect(pinsTotal.inc).toHaveBeenCalledWith({ status: 'pinned' });
    });

    it('pins a CID without a fingerprint or registry', async () => {
        const { app, wallet } = build();

        const res = await request(app).post('/api/v1/wallet/pin').set(admin).send({ cid: 'bafyroot' });

        expect(res.status).toBe(200);
        expect(wallet.pinCid).toHaveBeenCalledWith('bafyroot', undefined, undefined);
    });

    it.each([
        [{}, 'Missing or invalid "cid"'],
        [{ cid: '' }, 'Missing or invalid "cid"'],
        [{ cid: 42 }, 'Missing or invalid "cid"'],
        [{ cid: 'bafyroot', fingerprint: 7 }, 'Invalid "fingerprint"'],
        [{ cid: 'bafyroot', registry: ['pin'] }, 'Invalid "registry"'],
    ])('refuses the pin request %j', async (body, error) => {
        const { app, wallet, pinsTotal } = build();

        const res = await request(app).post('/api/v1/wallet/pin').set(admin).send(body);

        expect(res.status).toBe(400);
        expect(res.body).toEqual({ error });
        expect(wallet.pinCid).not.toHaveBeenCalled();
        expect(pinsTotal.inc).not.toHaveBeenCalled();
    });

    it('answers 500 and counts a failed pin', async () => {
        const wallet = fakeWallet();
        wallet.pinCid.mockRejectedValue(new Error('Filecoin payment not ready: insufficient USDFC'));
        const { app, pinsTotal, logger } = build({ wallet });

        const res = await request(app).post('/api/v1/wallet/pin').set(admin).send({ cid: 'bafyroot' });

        expect(res.status).toBe(500);
        expect(res.body).toEqual({ error: 'Filecoin payment not ready: insufficient USDFC' });
        expect(pinsTotal.inc).toHaveBeenCalledWith({ status: 'failed' });
        expect(logger.error).toHaveBeenCalledWith({ err: expect.any(Error) }, 'Failed to pin CID to Filecoin');
    });

    // The response finishes inside the router mounted at /api/v1, where the
    // request's path no longer includes the mount, so the route label is the
    // path under it.
    it('records each request in the HTTP metrics', async () => {
        const { app, httpRequestsTotal, httpRequestDuration } = build();

        await request(app).get('/api/v1/wallet/balance').set(admin);
        await request(app).get('/api/v1/wallet/balance');

        expect(httpRequestsTotal.inc).toHaveBeenCalledWith({ method: 'GET', route: '/wallet/balance', status: 200 });
        expect(httpRequestsTotal.inc).toHaveBeenCalledWith({ method: 'GET', route: '/wallet/balance', status: 401 });
        expect(httpRequestDuration.observe).toHaveBeenCalledWith({ method: 'GET', route: '/wallet/balance' }, expect.any(Number));
    });

    it('answers CORS requests and reads JSON bodies', async () => {
        const { app } = build();

        const res = await request(app)
            .post('/api/v1/wallet/pin')
            .set(admin)
            .set('Origin', 'http://example.org')
            .set('Content-Type', 'application/json')
            .send('{"cid":"bafyroot"}');

        expect(res.status).toBe(200);
        expect(res.headers['access-control-allow-origin']).toBe('*');
    });

    it('logs requests through pino in production', async () => {
        const lines: string[] = [];
        const logger = pino({ level: 'info' }, { write: (line: string) => lines.push(line) });
        const app = express();
        prepareApp(app, logger, { httpRequestsTotal: { inc: jest.fn() }, httpRequestDuration: { observe: jest.fn() } }, true);
        app.get('/x', (_req, res) => {
            res.json({ ok: true });
        });

        const res = await request(app).get('/x');

        expect(res.status).toBe(200);
        const logged = lines.map(line => JSON.parse(line));
        expect(logged).toEqual([expect.objectContaining({ msg: 'request completed', req: expect.objectContaining({ method: 'GET', url: '/x' }) })]);
    });
});

describe('filecoin wallet metrics server', () => {
    it('answers health and the registry metrics', async () => {
        const register = { contentType: 'text/plain; version=0.0.4', metrics: jest.fn(async () => 'wallet_setup_status 1\n') };
        const app = createMetricsApp(register);

        const health = await request(app).get('/health');
        expect(health.status).toBe(200);
        expect(health.body).toEqual({ ok: true });

        const metrics = await request(app).get('/metrics');
        expect(metrics.status).toBe(200);
        expect(metrics.headers['content-type']).toMatch(/^text\/plain; version=0\.0\.4/);
        expect(metrics.text).toBe('wallet_setup_status 1\n');
    });
});

describe('keeping the RPC key out of logs and responses', () => {
    // The error viem throws, through filecoin-pin's initializeSynapse, when the
    // RPC endpoint answers 401: its message and stack carry the request URL.
    // The SDK is not installed for these tests, so the error is built here with
    // the text viem 2.58 gives.
    const rpcUrl = 'https://filecoin.example/rpc/v1/SECRETKEY123';
    const viemError = new Error(
        `HTTP request failed.\n\nStatus: 401\nURL: ${rpcUrl}\nRequest body: {"method":"eth_chainId"}\n\nDetails: "Must be authenticated!"\nVersion: viem@2.58.10`,
    );

    it('logs and returns an RPC error without the key', async () => {
        const lines: string[] = [];
        const logger = createLogger([rpcUrl], { write: (line: string) => { lines.push(line); } });
        const wallet = fakeWallet();
        wallet.getPaymentInfo.mockRejectedValue(viemError);
        const service = createWalletService({
            config: { ...baseConfig, rpcUrl },
            logger,
            wallet,
            fetchMnemonic: async () => TEST_MNEMONIC,
            metrics: { pinsTotal: { inc: jest.fn() }, walletSetupStatus: { set: jest.fn() } },
            serviceVersion: () => '9.9.9',
            serviceCommit: 'abcdef1',
            timers: manualTimers().timers,
            sleep: async () => {},
        });
        const app = express();
        app.use(express.json());
        app.use('/api/v1', service.router);

        const res = await request(app).get('/api/v1/wallet/balance').set(admin);

        expect(res.status).toBe(500);
        expect(res.body.error).toContain('URL: https://filecoin.example/…');
        expect(JSON.stringify(res.body)).not.toContain('SECRETKEY123');
        const log = lines.join('');
        expect(log).toContain('Failed to get Filecoin payment info');
        expect(log).toContain('https://filecoin.example/…');
        expect(log).not.toContain('SECRETKEY123');
    });
});
