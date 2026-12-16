import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import type { Logger } from 'pino';
import {
    ARCHON_ADMIN_HEADER,
    createFetchMnemonic,
    createRequireAdminKey,
    createWalletService,
    normalizePath,
    setUpAtStart,
} from '../../services/mediators/satoshi-wallet/src/wallet-service.ts';
import type { WalletOps } from '../../services/mediators/satoshi-wallet/src/wallet-service.ts';
import { WalletRecovery } from '../../services/mediators/satoshi-wallet/src/wallet-recovery.ts';
import { WalletKeys } from '../../services/mediators/satoshi-wallet/src/wallet-keys.ts';
import { deriveKeys, getXpub } from '../../services/mediators/satoshi-wallet/src/derivation.ts';
import type { AppConfig } from '../../services/mediators/satoshi-wallet/src/config.ts';

// BIP-39 test mnemonic (DO NOT use for real funds)
const TEST_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const ADMIN_KEY = 'admin-key';

const baseConfig: AppConfig = {
    port: 0,
    metricsPort: 0,
    keymasterURL: 'http://keymaster.invalid',
    adminApiKey: ADMIN_KEY,
    btcHost: 'localhost',
    btcPort: 38332,
    walletName: 'archon-watch-test',
    backend: 'core',
    network: 'signet',
    gapLimit: 20,
    feeTarget: 6,
    statePath: './data/test.json',
    refreshTtlMs: 30_000,
};

type Keys = { id: string };
type Client = { command: jest.Mock<(method: string, ...args: any[]) => Promise<any>> };

function fakeLogger() {
    return {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
    };
}

function rpcError(code: number, message = 'wallet not found') {
    return Object.assign(new Error(message), { code });
}

function fakeOps() {
    return {
        getBalance: jest.fn<WalletOps<Client, Keys>['getBalance']>().mockResolvedValue({ balance: 1.5, unconfirmed_balance: 0.25 }),
        getReceiveAddress: jest.fn<WalletOps<Client, Keys>['getReceiveAddress']>().mockResolvedValue('tb1qaddress'),
        getTransactions: jest.fn<WalletOps<Client, Keys>['getTransactions']>().mockResolvedValue([{ txid: 'a' }]),
        getUtxos: jest.fn<WalletOps<Client, Keys>['getUtxos']>().mockResolvedValue([{ txid: 'u1' }, { txid: 'u2' }]),
        estimateFee: jest.fn<WalletOps<Client, Keys>['estimateFee']>().mockResolvedValue({ feerate: 0.0002 }),
        getWalletStatus: jest.fn<WalletOps<Client, Keys>['getWalletStatus']>().mockResolvedValue({ ready: true }),
        getTransaction: jest.fn<WalletOps<Client, Keys>['getTransaction']>().mockResolvedValue({
            txid: 'tx1', confirmations: 3, blockhash: 'bh', fee: -0.0001,
        }),
        sendBtc: jest.fn<WalletOps<Client, Keys>['sendBtc']>().mockResolvedValue({ txid: 'sent', fee: 0.0001 }),
        anchorData: jest.fn<WalletOps<Client, Keys>['anchorData']>().mockResolvedValue({ txid: 'anchored', fee: 0.0002 }),
        bumpTransactionFee: jest.fn<WalletOps<Client, Keys>['bumpTransactionFee']>().mockResolvedValue({ txid: 'bumped', fee: 0.0003 }),
    };
}

function fakeGauge() {
    return { set: jest.fn<(value: number) => void>() };
}

interface Harness {
    app: express.Express;
    ops: ReturnType<typeof fakeOps>;
    btcClient: Client;
    keys: WalletKeys<Keys>;
    fetchMnemonic: jest.Mock<() => Promise<string>>;
    recovery: WalletRecovery<{ walletName: string; descriptors: string[] }>;
    setup: jest.Mock<() => Promise<{ walletName: string; descriptors: string[] }>>;
    logger: ReturnType<typeof fakeLogger>;
    metrics: {
        balanceConfirmed: ReturnType<typeof fakeGauge>;
        balanceUnconfirmed: ReturnType<typeof fakeGauge>;
        utxoCount: ReturnType<typeof fakeGauge>;
        feeEstimate: ReturnType<typeof fakeGauge>;
        blockHeight: ReturnType<typeof fakeGauge>;
        sendsTotal: { inc: jest.Mock<(labels: { status: string }) => void> };
    };
    schedule: jest.Mock<(task: () => void, ms: number) => unknown>;
    service: ReturnType<typeof createWalletService<Client, Keys, { walletName: string; descriptors: string[] }>>;
}

const harnesses: Harness[] = [];

async function harness(options: { config?: Partial<AppConfig>; ready?: boolean } = {}): Promise<Harness> {
    const config = { ...baseConfig, ...options.config };
    const ops = fakeOps();
    const btcClient: Client = { command: jest.fn<(method: string, ...args: any[]) => Promise<any>>().mockResolvedValue(840_000) };
    const fetchMnemonic = jest.fn<() => Promise<string>>().mockResolvedValue(TEST_MNEMONIC);
    const keys = new WalletKeys<Keys>(fetchMnemonic, mnemonic => ({ id: `keys of ${mnemonic.split(' ').length} words` }));
    const setup = jest.fn<() => Promise<{ walletName: string; descriptors: string[] }>>()
        .mockResolvedValue({ walletName: 'archon-watch-test', descriptors: ['wpkh(ext)', 'wpkh(int)'] });
    const recovery = new WalletRecovery({
        setup,
        changed: () => {},
        retryFailed: () => {},
        retryIntervalMs: 60 * 60 * 1000,
    });
    const logger = fakeLogger();
    const metrics = {
        balanceConfirmed: fakeGauge(),
        balanceUnconfirmed: fakeGauge(),
        utxoCount: fakeGauge(),
        feeEstimate: fakeGauge(),
        blockHeight: fakeGauge(),
        sendsTotal: { inc: jest.fn<(labels: { status: string }) => void>() },
    };
    const schedule = jest.fn<(task: () => void, ms: number) => unknown>();
    const service = createWalletService({
        config,
        btcClient,
        keys,
        recovery,
        ops,
        logger: logger as unknown as Logger,
        metrics,
        serviceVersion: () => '9.9.9',
        serviceCommit: 'abc1234',
        schedule,
    });

    if (options.ready !== false) {
        await recovery.setup();
    }

    const app = express();
    app.use(express.json());
    app.use('/api/v1', service.router);

    const made = { app, ops, btcClient, keys, fetchMnemonic, recovery, setup, logger, metrics, schedule, service };
    harnesses.push(made);
    return made;
}

afterEach(() => {
    for (const each of harnesses.splice(0)) {
        each.recovery.stop();
    }
});

const admin = { [ARCHON_ADMIN_HEADER]: ADMIN_KEY };

describe('normalizePath', () => {
    it('replaces the txid of a transaction route', () => {
        expect(normalizePath('/api/v1/wallet/transaction/abc123')).toBe('/api/v1/wallet/transaction/:txid');
    });

    it('leaves other paths alone', () => {
        expect(normalizePath('/api/v1/wallet/balance')).toBe('/api/v1/wallet/balance');
    });
});

describe('requireAdminKey', () => {
    function run(config: Pick<AppConfig, 'adminApiKey'>, headers: Record<string, unknown>) {
        const requireAdminKey = createRequireAdminKey(config);
        const res = {
            statusCode: 200,
            body: undefined as unknown,
            status(code: number) { this.statusCode = code; return this; },
            json(body: unknown) { this.body = body; return this; },
        };
        const next = jest.fn();
        requireAdminKey({ headers } as unknown as express.Request, res as unknown as express.Response, next);
        return { res, next };
    }

    it('refuses every request when no admin key is configured', () => {
        const { res, next } = run({ adminApiKey: undefined }, { [ARCHON_ADMIN_HEADER]: ADMIN_KEY });
        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({ error: 'Admin API key not configured' });
        expect(next).not.toHaveBeenCalled();
    });

    it('asks for the key when the header is missing', () => {
        const { res, next } = run({ adminApiKey: ADMIN_KEY }, {});
        expect(res.statusCode).toBe(401);
        expect(res.body).toEqual({ error: 'Admin API key required' });
        expect(next).not.toHaveBeenCalled();
    });

    it.each([
        ['a key of another length', 'wrong'],
        ['a key of the same length', 'xdmin-key'],
    ])('refuses %s', (_name, key) => {
        const { res, next } = run({ adminApiKey: ADMIN_KEY }, { [ARCHON_ADMIN_HEADER]: key });
        expect(res.statusCode).toBe(401);
        expect(res.body).toEqual({ error: 'Invalid admin API key' });
        expect(next).not.toHaveBeenCalled();
    });

    it('accepts the configured key', () => {
        const { res, next } = run({ adminApiKey: ADMIN_KEY }, { [ARCHON_ADMIN_HEADER]: ADMIN_KEY });
        expect(next).toHaveBeenCalled();
        expect(res.statusCode).toBe(200);
    });

    it('reads the first value of a repeated header', () => {
        const { next } = run({ adminApiKey: ADMIN_KEY }, { [ARCHON_ADMIN_HEADER]: [ADMIN_KEY, 'other'] });
        expect(next).toHaveBeenCalled();
    });

    it('treats an empty repeated header as missing', () => {
        const { res } = run({ adminApiKey: ADMIN_KEY }, { [ARCHON_ADMIN_HEADER]: [] });
        expect(res.statusCode).toBe(401);
        expect(res.body).toEqual({ error: 'Admin API key required' });
    });
});

describe('createFetchMnemonic', () => {
    let server: Server;
    let url: string;
    const seen: Array<string | undefined> = [];

    beforeAll(async () => {
        const keymaster = express();
        keymaster.get('/api/v1/wallet/mnemonic', (req, res) => {
            seen.push(req.header(ARCHON_ADMIN_HEADER));
            res.json({ mnemonic: TEST_MNEMONIC });
        });
        server = await new Promise<Server>(resolve => {
            const started = keymaster.listen(0, '127.0.0.1', () => resolve(started));
        });
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterAll(async () => {
        await new Promise<void>(resolve => server.close(() => resolve()));
    });

    beforeEach(() => {
        seen.length = 0;
    });

    it('fetches the mnemonic from Keymaster with the admin key', async () => {
        const fetchMnemonic = createFetchMnemonic({ keymasterURL: url, adminApiKey: ADMIN_KEY });
        await expect(fetchMnemonic()).resolves.toBe(TEST_MNEMONIC);
        expect(seen).toEqual([ADMIN_KEY]);
    });

    it('sends no admin key when none is configured', async () => {
        const fetchMnemonic = createFetchMnemonic({ keymasterURL: url, adminApiKey: undefined });
        await expect(fetchMnemonic()).resolves.toBe(TEST_MNEMONIC);
        expect(seen).toEqual([undefined]);
    });

    it('fails when Keymaster cannot be reached', async () => {
        const fetchMnemonic = createFetchMnemonic({ keymasterURL: `${url}/missing`, adminApiKey: ADMIN_KEY });
        await expect(fetchMnemonic()).rejects.toThrow();
    });
});

describe('WalletKeys', () => {
    it('derives the keys from the mnemonic once and keeps them', async () => {
        const fetchMnemonic = jest.fn<() => Promise<string>>().mockResolvedValue(TEST_MNEMONIC);
        const keys = new WalletKeys(fetchMnemonic, mnemonic => deriveKeys(mnemonic, 'mainnet'));

        const [first, second] = await Promise.all([keys.get(), keys.get()]);
        const third = await keys.get();

        expect(fetchMnemonic).toHaveBeenCalledTimes(1);
        expect(second).toBe(first);
        expect(third).toBe(first);
        expect(getXpub(first)).toBe(getXpub(deriveKeys(TEST_MNEMONIC, 'mainnet')));
    });

    it('fetches the mnemonic again on load and replaces the keys', async () => {
        const fetchMnemonic = jest.fn<() => Promise<string>>()
            .mockResolvedValueOnce(TEST_MNEMONIC)
            .mockResolvedValueOnce('zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong');
        const keys = new WalletKeys(fetchMnemonic, mnemonic => deriveKeys(mnemonic, 'signet'));

        const first = await keys.get();
        const second = await keys.load();

        expect(fetchMnemonic).toHaveBeenCalledTimes(2);
        expect(getXpub(second)).not.toBe(getXpub(first));
        await expect(keys.get()).resolves.toBe(second);
    });

    it('keeps the keys it has when a load fails', async () => {
        const fetchMnemonic = jest.fn<() => Promise<string>>()
            .mockResolvedValueOnce(TEST_MNEMONIC)
            .mockRejectedValueOnce(new Error('Keymaster unavailable'));
        const keys = new WalletKeys(fetchMnemonic, mnemonic => deriveKeys(mnemonic, 'signet'));

        const first = await keys.get();
        await expect(keys.load()).rejects.toThrow('Keymaster unavailable');
        await expect(keys.get()).resolves.toBe(first);
    });

    it('fetches again after a failed first fetch', async () => {
        const fetchMnemonic = jest.fn<() => Promise<string>>()
            .mockRejectedValueOnce(new Error('Keymaster unavailable'))
            .mockResolvedValueOnce(TEST_MNEMONIC);
        const keys = new WalletKeys(fetchMnemonic, mnemonic => deriveKeys(mnemonic, 'signet'));

        await expect(keys.get()).rejects.toThrow('Keymaster unavailable');
        await expect(keys.get()).resolves.toBeDefined();
        expect(fetchMnemonic).toHaveBeenCalledTimes(2);
    });
});

describe('setUpAtStart', () => {
    function recoveryOf(...outcomes: Array<Error | 'ok'>) {
        const setup = jest.fn<() => Promise<string>>();
        for (const outcome of outcomes) {
            if (outcome === 'ok') setup.mockResolvedValueOnce('ok');
            else setup.mockRejectedValueOnce(outcome);
        }
        return new WalletRecovery({ setup, changed: () => {}, retryFailed: () => {}, retryIntervalMs: 60_000 });
    }

    it('sets the wallet up on the first attempt', async () => {
        const recovery = recoveryOf('ok');
        const logger = fakeLogger();
        const sleep = jest.fn<(ms: number) => Promise<void>>().mockResolvedValue();

        await setUpAtStart(recovery, logger as unknown as Logger, 12, sleep);

        expect(recovery.ready).toBe(true);
        expect(sleep).not.toHaveBeenCalled();
        expect(logger.warn).not.toHaveBeenCalled();
    });

    it('retries every 10 seconds until setup succeeds', async () => {
        const recovery = recoveryOf(new Error('ECONNREFUSED'), new Error('ECONNREFUSED'), 'ok');
        const logger = fakeLogger();
        const sleep = jest.fn<(ms: number) => Promise<void>>().mockResolvedValue();

        await setUpAtStart(recovery, logger as unknown as Logger, 12, sleep);

        expect(recovery.ready).toBe(true);
        expect(sleep.mock.calls).toEqual([[10000], [10000]]);
        expect(logger.warn).toHaveBeenCalledWith('Wallet setup attempt 1/12 failed: ECONNREFUSED. Retrying in 10s...');
        expect(logger.warn).toHaveBeenCalledWith('Wallet setup attempt 2/12 failed: ECONNREFUSED. Retrying in 10s...');
        recovery.stop();
    });

    it('gives up after the last attempt and starts without a wallet', async () => {
        const recovery = recoveryOf(new Error('ECONNREFUSED'), new Error('ECONNREFUSED'), new Error('ECONNREFUSED'));
        const logger = fakeLogger();
        const sleep = jest.fn<(ms: number) => Promise<void>>().mockResolvedValue();

        await setUpAtStart(recovery, logger as unknown as Logger, 3, sleep);

        expect(recovery.ready).toBe(false);
        expect(sleep).toHaveBeenCalledTimes(2);
        expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ err: expect.any(Error) }),
            'Wallet setup failed after 3 attempts, starting without wallet');
        expect(logger.warn).toHaveBeenLastCalledWith('Wallet service starting without an active watch-only wallet');
        recovery.stop();
    });

    it('stops at once when the wallet watches another seed', async () => {
        const mismatch = Object.assign(new Error('descriptors differ'), { name: 'DescriptorMismatchError' });
        const recovery = recoveryOf(mismatch);
        const logger = fakeLogger();
        const sleep = jest.fn<(ms: number) => Promise<void>>().mockResolvedValue();

        await setUpAtStart(recovery, logger as unknown as Logger, 12, sleep);

        expect(sleep).not.toHaveBeenCalled();
        expect(logger.error).toHaveBeenCalledWith('Watch-only wallet does not match the current mnemonic: descriptors differ');
        expect(logger.warn).toHaveBeenCalledWith('Wallet service starting without an active watch-only wallet');
        expect(recovery.descriptorMismatch).toBe('descriptors differ');
    });

    it('stops at once when bitcoind has no sqlite support', async () => {
        const recovery = recoveryOf(new Error('compiled without sqlite support'));
        const logger = fakeLogger();
        const sleep = jest.fn<(ms: number) => Promise<void>>().mockResolvedValue();

        await setUpAtStart(recovery, logger as unknown as Logger, 12, sleep);

        expect(sleep).not.toHaveBeenCalled();
        expect(logger.error).toHaveBeenCalledWith('Bitcoin node does not support descriptor wallets: compiled without sqlite support');
        expect(logger.error).toHaveBeenCalledWith('Upgrade Bitcoin Core to a build with sqlite support');
    });

    it('waits with a real timer by default', async () => {
        jest.useFakeTimers();
        try {
            const recovery = recoveryOf(new Error('ECONNREFUSED'), 'ok');
            const done = setUpAtStart(recovery, fakeLogger() as unknown as Logger);
            await jest.advanceTimersByTimeAsync(10000);
            await done;
            expect(recovery.ready).toBe(true);
        } finally {
            jest.useRealTimers();
        }
    });
});

describe('wallet routes', () => {
    it('reports the version without an admin key', async () => {
        const { app } = await harness();
        const res = await request(app).get('/api/v1/wallet/version');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ version: '9.9.9', commit: 'abc1234' });
    });

    it.each([
        ['post', '/api/v1/wallet/setup'],
        ['get', '/api/v1/wallet/balance'],
        ['get', '/api/v1/wallet/address'],
        ['get', '/api/v1/wallet/transactions'],
        ['get', '/api/v1/wallet/utxos'],
        ['get', '/api/v1/wallet/fee-estimate'],
        ['get', '/api/v1/wallet/info'],
        ['post', '/api/v1/wallet/send'],
        ['post', '/api/v1/wallet/anchor'],
        ['get', '/api/v1/wallet/transaction/tx1'],
        ['post', '/api/v1/wallet/bump-fee'],
    ] as const)('%s %s requires the admin key', async (method, path) => {
        const { app, ops, setup } = await harness();
        setup.mockClear();
        const res = await request(app)[method](path).set(ARCHON_ADMIN_HEADER, 'wrong');
        expect(res.status).toBe(401);
        expect(res.body).toEqual({ error: 'Invalid admin API key' });
        for (const op of Object.values(ops)) expect(op).not.toHaveBeenCalled();
        expect(setup).not.toHaveBeenCalled();
    });

    describe('POST /wallet/setup', () => {
        it('fetches the mnemonic again and sets the wallet up', async () => {
            const { app, fetchMnemonic, setup } = await harness();
            await request(app).get('/api/v1/wallet/info').set(admin);
            fetchMnemonic.mockClear();
            setup.mockClear();

            const res = await request(app).post('/api/v1/wallet/setup').set(admin);

            expect(res.status).toBe(200);
            expect(res.body).toEqual({ ok: true, network: 'signet', walletName: 'archon-watch-test', descriptors: ['wpkh(ext)', 'wpkh(int)'] });
            expect(fetchMnemonic).toHaveBeenCalledTimes(1);
            expect(setup).toHaveBeenCalledTimes(1);
        });

        it('answers 500 when setup fails', async () => {
            const { app, setup, logger } = await harness();
            setup.mockRejectedValueOnce(new Error('importdescriptors failed'));

            const res = await request(app).post('/api/v1/wallet/setup').set(admin);

            expect(res.status).toBe(500);
            expect(res.body).toEqual({ error: 'importdescriptors failed' });
            expect(logger.error).toHaveBeenCalledWith(expect.anything(), 'Wallet setup failed');
        });

        it('answers 500 when the mnemonic cannot be fetched', async () => {
            const { app, fetchMnemonic, setup } = await harness();
            fetchMnemonic.mockRejectedValueOnce(new Error('Keymaster unavailable'));
            setup.mockClear();

            const res = await request(app).post('/api/v1/wallet/setup').set(admin);

            expect(res.status).toBe(500);
            expect(res.body).toEqual({ error: 'Keymaster unavailable' });
            expect(setup).not.toHaveBeenCalled();
        });
    });

    describe('GET /wallet/balance', () => {
        it('reads the balance from Core without keys', async () => {
            const { app, ops, btcClient } = await harness();
            const res = await request(app).get('/api/v1/wallet/balance').set(admin);
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ balance: 1.5, unconfirmed_balance: 0.25, network: 'signet' });
            expect(ops.getBalance).toHaveBeenCalledWith(btcClient, undefined);
        });

        it('passes the keys to the Alchemy backend', async () => {
            const { app, ops, btcClient } = await harness({ config: { backend: 'alchemy' } });
            await request(app).get('/api/v1/wallet/balance').set(admin);
            expect(ops.getBalance).toHaveBeenCalledWith(btcClient, { id: 'keys of 12 words' });
        });

        it('answers 500 with the error of a failed read', async () => {
            const { app, ops, recovery } = await harness();
            ops.getBalance.mockRejectedValueOnce(rpcError(-28, 'Loading block index'));
            const res = await request(app).get('/api/v1/wallet/balance').set(admin);
            expect(res.status).toBe(500);
            expect(res.body).toEqual({ error: 'Loading block index' });
            expect(recovery.ready).toBe(true);
        });

        it('answers 503 and schedules recovery when Core has unloaded the wallet', async () => {
            const { app, ops, recovery, logger } = await harness();
            ops.getBalance.mockRejectedValueOnce(rpcError(-18));

            const res = await request(app).get('/api/v1/wallet/balance').set(admin);

            expect(res.status).toBe(503);
            expect(res.body).toEqual({ error: 'Bitcoin Core wallet unavailable; setup required or recovering' });
            expect(recovery.ready).toBe(false);
            expect(logger.warn).toHaveBeenCalledWith('Bitcoin Core wallet unloaded; scheduling recovery');
        });

        it('does not log the unload again while the wallet is already down', async () => {
            const { app, ops, logger } = await harness();
            ops.getBalance.mockRejectedValue(rpcError(-18));

            await request(app).get('/api/v1/wallet/balance').set(admin);
            await request(app).get('/api/v1/wallet/balance').set(admin);

            expect(logger.warn).toHaveBeenCalledTimes(1);
        });

        it('reports a descriptor mismatch in place of the unload message', async () => {
            const { app, ops, setup, recovery } = await harness();
            setup.mockRejectedValueOnce(Object.assign(new Error('descriptors differ'), { name: 'DescriptorMismatchError' }));
            await expect(recovery.setup()).rejects.toThrow();
            ops.getBalance.mockRejectedValueOnce(rpcError(-18));

            const res = await request(app).get('/api/v1/wallet/balance').set(admin);

            expect(res.status).toBe(503);
            expect(res.body).toEqual({ error: 'descriptors differ' });
        });

        it('treats an unload error as an ordinary failure on the Alchemy backend', async () => {
            const { app, ops, recovery } = await harness({ config: { backend: 'alchemy' } });
            ops.getBalance.mockRejectedValueOnce(rpcError(-18));

            const res = await request(app).get('/api/v1/wallet/balance').set(admin);

            expect(res.status).toBe(500);
            expect(res.body).toEqual({ error: 'wallet not found' });
            expect(recovery.ready).toBe(true);
        });
    });

    describe('GET /wallet/address', () => {
        it('serves an address from a wallet that is set up', async () => {
            const { app, ops, btcClient } = await harness();
            const res = await request(app).get('/api/v1/wallet/address').set(admin);
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ address: 'tb1qaddress', network: 'signet' });
            expect(ops.getReceiveAddress).toHaveBeenCalledWith(btcClient, undefined, 'signet');
        });

        it('passes the keys to the Alchemy backend', async () => {
            const { app, ops, btcClient } = await harness({ config: { backend: 'alchemy', network: 'mainnet' } });
            await request(app).get('/api/v1/wallet/address').set(admin);
            expect(ops.getReceiveAddress).toHaveBeenCalledWith(btcClient, { id: 'keys of 12 words' }, 'mainnet');
        });

        it('refuses to serve an address before the wallet is set up', async () => {
            const { app, ops } = await harness({ ready: false });
            const res = await request(app).get('/api/v1/wallet/address').set(admin);
            expect(res.status).toBe(503);
            expect(res.body).toEqual({ error: 'Watch-only wallet is not set up; refusing to serve an address' });
            expect(ops.getReceiveAddress).not.toHaveBeenCalled();
        });

        it('refuses with the mismatch when the wallet watches another seed', async () => {
            const { app, setup, recovery } = await harness({ ready: false });
            setup.mockRejectedValueOnce(Object.assign(new Error('descriptors differ'), { name: 'DescriptorMismatchError' }));
            await expect(recovery.setup()).rejects.toThrow();

            const res = await request(app).get('/api/v1/wallet/address').set(admin);

            expect(res.status).toBe(503);
            expect(res.body).toEqual({ error: 'descriptors differ' });
        });

        it('answers 500 when the address cannot be read', async () => {
            const { app, ops } = await harness();
            ops.getReceiveAddress.mockRejectedValueOnce(new Error('keypool empty'));
            const res = await request(app).get('/api/v1/wallet/address').set(admin);
            expect(res.status).toBe(500);
            expect(res.body).toEqual({ error: 'keypool empty' });
        });
    });

    describe('GET /wallet/transactions', () => {
        it('lists 10 transactions from the start by default', async () => {
            const { app, ops, btcClient } = await harness();
            const res = await request(app).get('/api/v1/wallet/transactions').set(admin);
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ transactions: [{ txid: 'a' }], network: 'signet' });
            expect(ops.getTransactions).toHaveBeenCalledWith(btcClient, 10, 0, undefined);
        });

        it('passes count, skip and the Alchemy keys on', async () => {
            const { app, ops, btcClient } = await harness({ config: { backend: 'alchemy' } });
            await request(app).get('/api/v1/wallet/transactions?count=5&skip=20').set(admin);
            expect(ops.getTransactions).toHaveBeenCalledWith(btcClient, 5, 20, { id: 'keys of 12 words' });
        });

        it.each([
            ['count=0', 'Invalid "count" parameter'],
            ['count=many', 'Invalid "count" parameter'],
            ['skip=-1', 'Invalid "skip" parameter'],
            ['skip=x', 'Invalid "skip" parameter'],
        ])('refuses %s', async (query, error) => {
            const { app, ops } = await harness();
            const res = await request(app).get(`/api/v1/wallet/transactions?${query}`).set(admin);
            expect(res.status).toBe(400);
            expect(res.body).toEqual({ error });
            expect(ops.getTransactions).not.toHaveBeenCalled();
        });

        it('answers 500 when the list cannot be read', async () => {
            const { app, ops } = await harness();
            ops.getTransactions.mockRejectedValueOnce(new Error('rpc down'));
            const res = await request(app).get('/api/v1/wallet/transactions').set(admin);
            expect(res.status).toBe(500);
            expect(res.body).toEqual({ error: 'rpc down' });
        });
    });

    describe('GET /wallet/utxos', () => {
        it('lists outputs with one confirmation by default', async () => {
            const { app, ops, btcClient } = await harness();
            const res = await request(app).get('/api/v1/wallet/utxos').set(admin);
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ utxos: [{ txid: 'u1' }, { txid: 'u2' }], network: 'signet' });
            expect(ops.getUtxos).toHaveBeenCalledWith(btcClient, 1, undefined);
        });

        it('accepts minconf=0 and passes the Alchemy keys on', async () => {
            const { app, ops, btcClient } = await harness({ config: { backend: 'alchemy' } });
            await request(app).get('/api/v1/wallet/utxos?minconf=0').set(admin);
            expect(ops.getUtxos).toHaveBeenCalledWith(btcClient, 0, { id: 'keys of 12 words' });
        });

        it.each(['-1', 'none'])('refuses minconf=%s', async (minconf) => {
            const { app, ops } = await harness();
            const res = await request(app).get(`/api/v1/wallet/utxos?minconf=${minconf}`).set(admin);
            expect(res.status).toBe(400);
            expect(res.body).toEqual({ error: 'Invalid "minconf" parameter' });
            expect(ops.getUtxos).not.toHaveBeenCalled();
        });

        it('answers 500 when the outputs cannot be read', async () => {
            const { app, ops } = await harness();
            ops.getUtxos.mockRejectedValueOnce(new Error('rpc down'));
            const res = await request(app).get('/api/v1/wallet/utxos').set(admin);
            expect(res.status).toBe(500);
        });
    });

    describe('GET /wallet/fee-estimate', () => {
        it('estimates with the default target when no blocks are given', async () => {
            const { app, ops, btcClient } = await harness();
            const res = await request(app).get('/api/v1/wallet/fee-estimate').set(admin);
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ feerate: 0.0002, network: 'signet' });
            expect(ops.estimateFee).toHaveBeenCalledWith(btcClient, undefined);
        });

        it('passes the target in blocks on', async () => {
            const { app, ops, btcClient } = await harness();
            await request(app).get('/api/v1/wallet/fee-estimate?blocks=3').set(admin);
            expect(ops.estimateFee).toHaveBeenCalledWith(btcClient, 3);
        });

        it.each(['0', 'soon'])('refuses blocks=%s', async (blocks) => {
            const { app, ops } = await harness();
            const res = await request(app).get(`/api/v1/wallet/fee-estimate?blocks=${blocks}`).set(admin);
            expect(res.status).toBe(400);
            expect(res.body).toEqual({ error: 'Invalid "blocks" parameter' });
            expect(ops.estimateFee).not.toHaveBeenCalled();
        });

        it('answers 500 when the estimate fails', async () => {
            const { app, ops } = await harness();
            ops.estimateFee.mockRejectedValueOnce(new Error('Insufficient data'));
            const res = await request(app).get('/api/v1/wallet/fee-estimate').set(admin);
            expect(res.status).toBe(500);
            expect(res.body).toEqual({ error: 'Insufficient data' });
        });
    });

    describe('GET /wallet/info', () => {
        it('passes the keys to Core so it can compare descriptors', async () => {
            const { app, ops, btcClient } = await harness();
            const res = await request(app).get('/api/v1/wallet/info').set(admin);
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ ready: true });
            expect(ops.getWalletStatus).toHaveBeenCalledWith(btcClient, { id: 'keys of 12 words' });
        });

        it('passes no keys on the Alchemy backend', async () => {
            const { app, ops, btcClient } = await harness({ config: { backend: 'alchemy' } });
            await request(app).get('/api/v1/wallet/info').set(admin);
            expect(ops.getWalletStatus).toHaveBeenCalledWith(btcClient, undefined);
        });

        it('answers 500 when the status cannot be read', async () => {
            const { app, ops } = await harness();
            ops.getWalletStatus.mockRejectedValueOnce(new Error('rpc down'));
            const res = await request(app).get('/api/v1/wallet/info').set(admin);
            expect(res.status).toBe(500);
        });
    });

    describe('POST /wallet/send', () => {
        it('sends with the given fee rate and counts the send', async () => {
            const { app, ops, btcClient, metrics } = await harness();
            const res = await request(app).post('/api/v1/wallet/send').set(admin)
                .send({ to: 'tb1qdest', amount: 0.01, feeRate: 5, subtractFee: true });
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ txid: 'sent', fee: 0.0001, network: 'signet' });
            expect(ops.sendBtc).toHaveBeenCalledWith(btcClient, { id: 'keys of 12 words' }, 'signet', 'tb1qdest', 0.01, 5, true);
            expect(metrics.sendsTotal.inc).toHaveBeenCalledWith({ status: 'success' });
        });

        it.each([
            [{ amount: 0.01 }, 'Missing or invalid "to" address'],
            [{ to: 42, amount: 0.01 }, 'Missing or invalid "to" address'],
            [{ to: 'tb1qdest' }, 'Missing or invalid "amount" (BTC)'],
            [{ to: 'tb1qdest', amount: '0.01' }, 'Missing or invalid "amount" (BTC)'],
            [{ to: 'tb1qdest', amount: 0 }, 'Missing or invalid "amount" (BTC)'],
            [{ to: 'tb1qdest', amount: -1 }, 'Missing or invalid "amount" (BTC)'],
        ])('refuses %j', async (body, error) => {
            const { app, ops, metrics } = await harness();
            const res = await request(app).post('/api/v1/wallet/send').set(admin).send(body);
            expect(res.status).toBe(400);
            expect(res.body).toEqual({ error });
            expect(ops.sendBtc).not.toHaveBeenCalled();
            expect(metrics.sendsTotal.inc).not.toHaveBeenCalled();
        });

        it('counts a failed send and answers 500', async () => {
            const { app, ops, metrics } = await harness();
            ops.sendBtc.mockRejectedValueOnce(new Error('Insufficient funds'));
            const res = await request(app).post('/api/v1/wallet/send').set(admin).send({ to: 'tb1qdest', amount: 1 });
            expect(res.status).toBe(500);
            expect(res.body).toEqual({ error: 'Insufficient funds' });
            expect(metrics.sendsTotal.inc).toHaveBeenCalledWith({ status: 'failed' });
        });
    });

    describe('POST /wallet/anchor', () => {
        it('anchors the data and counts it as a send', async () => {
            const { app, ops, btcClient, metrics } = await harness();
            const res = await request(app).post('/api/v1/wallet/anchor').set(admin).send({ data: 'bagaaierabatch', feeRate: 3 });
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ txid: 'anchored', fee: 0.0002, network: 'signet' });
            expect(ops.anchorData).toHaveBeenCalledWith(btcClient, { id: 'keys of 12 words' }, 'signet', 'bagaaierabatch', 3);
            expect(metrics.sendsTotal.inc).toHaveBeenCalledWith({ status: 'success' });
        });

        it('accepts exactly 80 bytes', async () => {
            const { app } = await harness();
            const res = await request(app).post('/api/v1/wallet/anchor').set(admin).send({ data: 'a'.repeat(80) });
            expect(res.status).toBe(200);
        });

        it.each([
            [{}, 'Missing or invalid "data" string'],
            [{ data: '' }, 'Missing or invalid "data" string'],
            [{ data: 7 }, 'Missing or invalid "data" string'],
            [{ data: 'a'.repeat(81) }, 'OP_RETURN data exceeds 80 byte limit'],
            // 27 characters, 81 bytes in UTF-8
            [{ data: '€'.repeat(27) }, 'OP_RETURN data exceeds 80 byte limit'],
        ])('refuses %j', async (body, error) => {
            const { app, ops } = await harness();
            const res = await request(app).post('/api/v1/wallet/anchor').set(admin).send(body);
            expect(res.status).toBe(400);
            expect(res.body).toEqual({ error });
            expect(ops.anchorData).not.toHaveBeenCalled();
        });

        it('counts a failed anchor and answers 503 when Core has unloaded the wallet', async () => {
            const { app, ops, metrics } = await harness();
            ops.anchorData.mockRejectedValueOnce(rpcError(-18));
            const res = await request(app).post('/api/v1/wallet/anchor').set(admin).send({ data: 'x' });
            expect(res.status).toBe(503);
            expect(metrics.sendsTotal.inc).toHaveBeenCalledWith({ status: 'failed' });
        });
    });

    describe('GET /wallet/transaction/:txid', () => {
        it('reports the transaction', async () => {
            const { app, ops, btcClient } = await harness();
            const res = await request(app).get('/api/v1/wallet/transaction/tx1').set(admin);
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ txid: 'tx1', confirmations: 3, blockhash: 'bh', fee: -0.0001, network: 'signet' });
            expect(ops.getTransaction).toHaveBeenCalledWith(btcClient, 'tx1');
        });

        it('answers 404 for a transaction the wallet does not have', async () => {
            const { app, ops } = await harness();
            ops.getTransaction.mockRejectedValueOnce(new Error('Invalid or non-wallet transaction id'));
            const res = await request(app).get('/api/v1/wallet/transaction/tx9').set(admin);
            expect(res.status).toBe(404);
            expect(res.body).toEqual({ error: 'Transaction not found in wallet' });
        });

        it('answers 500 for any other failure', async () => {
            const { app, ops } = await harness();
            ops.getTransaction.mockRejectedValueOnce(new Error('rpc down'));
            const res = await request(app).get('/api/v1/wallet/transaction/tx9').set(admin);
            expect(res.status).toBe(500);
            expect(res.body).toEqual({ error: 'rpc down' });
        });
    });

    describe('POST /wallet/bump-fee', () => {
        it('bumps the fee of a transaction', async () => {
            const { app, ops, btcClient } = await harness();
            const res = await request(app).post('/api/v1/wallet/bump-fee').set(admin).send({ txid: 'tx1', feeRate: 12 });
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ txid: 'bumped', fee: 0.0003, network: 'signet' });
            expect(ops.bumpTransactionFee).toHaveBeenCalledWith(btcClient, { id: 'keys of 12 words' }, 'signet', 'tx1', 12);
        });

        it.each([{}, { txid: 5 }, { txid: '' }])('refuses %j', async (body) => {
            const { app, ops } = await harness();
            const res = await request(app).post('/api/v1/wallet/bump-fee').set(admin).send(body);
            expect(res.status).toBe(400);
            expect(res.body).toEqual({ error: 'Missing or invalid "txid"' });
            expect(ops.bumpTransactionFee).not.toHaveBeenCalled();
        });

        it('answers 500 when the bump fails', async () => {
            const { app, ops } = await harness();
            ops.bumpTransactionFee.mockRejectedValueOnce(new Error('Transaction already confirmed'));
            const res = await request(app).post('/api/v1/wallet/bump-fee').set(admin).send({ txid: 'tx1' });
            expect(res.status).toBe(500);
            expect(res.body).toEqual({ error: 'Transaction already confirmed' });
        });
    });
});

describe('wallet metrics', () => {
    it('records the balance, outputs, fee estimate and block height', async () => {
        const { service, metrics, ops, btcClient } = await harness();

        await service.updateMetrics();

        expect(metrics.balanceConfirmed.set).toHaveBeenCalledWith(1.5);
        expect(metrics.balanceUnconfirmed.set).toHaveBeenCalledWith(0.25);
        expect(metrics.utxoCount.set).toHaveBeenCalledWith(2);
        // 0.0002 BTC/kB is 20 sat/vB
        expect(metrics.feeEstimate.set).toHaveBeenCalledWith(expect.closeTo(20, 9));
        expect(metrics.blockHeight.set).toHaveBeenCalledWith(840_000);
        expect(ops.getUtxos).toHaveBeenCalledWith(btcClient, 0, undefined);
        expect(btcClient.command).toHaveBeenCalledWith('getblockcount');
    });

    it('passes the keys on the Alchemy backend', async () => {
        const { service, ops, btcClient } = await harness({ config: { backend: 'alchemy' } });
        await service.updateMetrics();
        expect(ops.getBalance).toHaveBeenCalledWith(btcClient, { id: 'keys of 12 words' });
        expect(ops.getUtxos).toHaveBeenCalledWith(btcClient, 0, { id: 'keys of 12 words' });
    });

    it('leaves the fee estimate alone when there is none', async () => {
        const { service, metrics, ops } = await harness();
        ops.estimateFee.mockResolvedValueOnce({});
        await service.updateMetrics();
        expect(metrics.feeEstimate.set).not.toHaveBeenCalled();
        expect(metrics.blockHeight.set).toHaveBeenCalled();
    });

    it('notices an unloaded wallet while collecting', async () => {
        const { service, ops, recovery, logger } = await harness();
        ops.getBalance.mockRejectedValueOnce(rpcError(-18));

        await service.updateMetrics();

        expect(recovery.ready).toBe(false);
        expect(logger.warn).toHaveBeenCalledWith('Bitcoin Core wallet unloaded; scheduling recovery');
        expect(logger.debug).toHaveBeenCalledWith(expect.anything(), 'Metrics update failed');
    });

    it('starts collecting once, every 60 seconds', async () => {
        const { service, schedule, ops } = await harness();

        service.startMetrics();
        service.startMetrics();

        expect(schedule).toHaveBeenCalledTimes(1);
        expect(schedule).toHaveBeenCalledWith(service.updateMetrics, 60_000);
        expect(ops.getBalance).toHaveBeenCalledTimes(1);
    });

    it('schedules with setInterval when no scheduler is given', async () => {
        jest.useFakeTimers();
        try {
            const ops = fakeOps();
            const recovery = new WalletRecovery({
                setup: async () => ({ walletName: 'w', descriptors: [] }),
                changed: () => {},
                retryFailed: () => {},
                retryIntervalMs: 60_000,
            });
            const service = createWalletService({
                config: baseConfig,
                btcClient: { command: jest.fn<(method: string, ...args: any[]) => Promise<any>>().mockResolvedValue(1) },
                keys: new WalletKeys<Keys>(async () => TEST_MNEMONIC, () => ({ id: 'k' })),
                recovery,
                ops,
                logger: fakeLogger() as unknown as Logger,
                metrics: {
                    balanceConfirmed: fakeGauge(),
                    balanceUnconfirmed: fakeGauge(),
                    utxoCount: fakeGauge(),
                    feeEstimate: fakeGauge(),
                    blockHeight: fakeGauge(),
                    sendsTotal: { inc: jest.fn<(labels: { status: string }) => void>() },
                },
                serviceVersion: () => '1',
                serviceCommit: 'c',
            });

            service.startMetrics();
            await jest.advanceTimersByTimeAsync(60_000);

            expect(ops.getBalance).toHaveBeenCalledTimes(2);
        } finally {
            jest.clearAllTimers();
            jest.useRealTimers();
        }
    });
});
