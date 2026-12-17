import { mkdtemp, rm, mkdir, writeFile, readFile } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { jest } from '@jest/globals';
import promClient from 'prom-client';
import CipherNode from '@didcid/cipher/node';
import { Operation } from '@didcid/gatekeeper/types';
import { JsonPinStore } from '../../services/mediators/filecoin/src/state.ts';
import { fingerprintOperation } from '../../services/mediators/filecoin/src/sync.ts';
import type { AppConfig } from '../../services/mediators/filecoin/src/config.ts';

// The metrics server is the only part of the mediator that opens a socket, so
// express is replaced by an app that records its routes and never listens.
const routes: Record<string, (req: unknown, res: any) => Promise<void> | void> = {};
const app = {
    get: jest.fn((path: string, handler: (req: unknown, res: any) => Promise<void> | void) => {
        routes[path] = handler;
    }),
    listen: jest.fn((_port: number, onListening: () => void) => {
        onListening();
        return { on: jest.fn() };
    }),
};
jest.unstable_mockModule('express', () => ({ default: () => app }));

const mediator = await import('../../services/mediators/filecoin/src/filecoin-mediator.ts');

const cipher = new CipherNode();
const CID = 'bagaaierax2w3a4aco63u4wrysfa7n3awfs5bmndpng23fmnjsqnuyuucabaa';
const OTHER_CID = 'bagaaieraiyzn7zjxzyzrfmcdvog3mz76eyne6iter7bba6kokaex4x3vftja';

function operation(id: string, registry = 'BTC:mainnet'): Operation {
    return {
        type: 'create',
        created: new Date('2026-05-23T00:00:00.000Z').toISOString(),
        operation: { id },
        registration: { version: 1, registry },
    } as unknown as Operation;
}

function baseConfig(more: Partial<AppConfig> = {}): AppConfig {
    return {
        adminApiKey: 'admin-key',
        gatekeeperURL: 'http://gatekeeper.test',
        walletURL: 'http://wallet.test',
        importInterval: 1,
        metricsPort: 4271,
        statePath: '',
        ...more,
    };
}

function fakeGatekeeper(queue: Operation[] = []) {
    return {
        connect: jest.fn<any>().mockResolvedValue(undefined),
        isReady: jest.fn<any>().mockResolvedValue(true),
        getQueue: jest.fn<any>().mockResolvedValue(queue),
        clearQueue: jest.fn<any>().mockResolvedValue(true),
        addJSON: jest.fn<any>().mockResolvedValue(CID),
    };
}

function fakeAxios() {
    return {
        post: jest.fn<any>().mockResolvedValue({ data: { status: 'pinned' } }),
        get: jest.fn<any>().mockResolvedValue({ data: { address: 'f1fundme', network: 'calibration' } }),
    };
}

interface Setup {
    gatekeeper: ReturnType<typeof fakeGatekeeper>;
    axios: ReturnType<typeof fakeAxios>;
    store: JsonPinStore;
    statePath: string;
}

let dir: string;

async function setup(queue: Operation[] = [], more: Partial<AppConfig> = {}): Promise<Setup> {
    const statePath = join(dir, `pins-${Math.random().toString(36).slice(2)}.json`);
    const gatekeeper = fakeGatekeeper(queue);
    const axios = fakeAxios();
    const store = new JsonPinStore(statePath);
    mediator.configure({
        config: baseConfig({ statePath, ...more }),
        gatekeeper: gatekeeper as any,
        cipher,
        store,
        axios: axios as any,
    });
    return { gatekeeper, axios, store, statePath };
}

async function metric(name: string, labels: Record<string, string> = {}): Promise<number | undefined> {
    const found = promClient.register.getSingleMetric(name);
    const values = (await found!.get()).values;
    const value = values.find(entry => Object.entries(labels).every(([key, want]) => entry.labels[key] === want));
    return value?.value;
}

function response() {
    return {
        json: jest.fn(),
        set: jest.fn(),
        end: jest.fn(),
    };
}

let log: jest.SpiedFunction<typeof console.log>;
let error: jest.SpiedFunction<typeof console.error>;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'archon-filecoin-mediator-'));
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
    error = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
    log.mockRestore();
    error.mockRestore();
    jest.useRealTimers();
    await rm(dir, { recursive: true, force: true });
});

const logged = () => log.mock.calls.map(call => call.join(' '));
const errors = () => error.mock.calls.map(call => call.map(String).join(' '));

describe('wallet requests', () => {
    it('asks the wallet to pin a CID by fingerprint, with the registry as its own field', async () => {
        const { axios } = await setup();

        const answer = await mediator.walletPin(CID, 'fp1', 'BTC:mainnet');

        expect(answer).toEqual({ status: 'pinned' });
        expect(axios.post).toHaveBeenCalledWith(
            'http://wallet.test/api/v1/wallet/pin',
            { cid: CID, fingerprint: 'fp1', registry: 'BTC:mainnet' },
            { headers: { 'X-Archon-Admin-Key': 'admin-key' }, timeout: 300_000 },
        );
    });

    it('sends no admin header when no admin key is configured', async () => {
        const { axios } = await setup([], { adminApiKey: undefined });

        await mediator.walletPin(CID, 'fp1');
        await mediator.walletGetVersion();

        expect(axios.post.mock.calls[0][2]).toEqual({ headers: {}, timeout: 300_000 });
        expect(axios.get).toHaveBeenCalledWith('http://wallet.test/api/v1/wallet/version', { headers: {}, timeout: 30_000 });
    });

    it('reads the wallet version with the admin header', async () => {
        const { axios } = await setup();

        await expect(mediator.walletGetVersion()).resolves.toEqual({ address: 'f1fundme', network: 'calibration' });
        expect(axios.get).toHaveBeenCalledWith('http://wallet.test/api/v1/wallet/version', {
            headers: { 'X-Archon-Admin-Key': 'admin-key' },
            timeout: 30_000,
        });
    });

    it.each([
        [{ address: 'f1abc' }, 'f1abc'],
        [{ address: 42 }, undefined],
        [{}, undefined],
        [null, undefined],
        [undefined, undefined],
    ])('takes the funding address from %j', (version, expected) => {
        expect(mediator.fundingAddressFromVersion(version)).toBe(expected);
    });

    it.each([
        [undefined, undefined],
        ['', undefined],
        ['Insufficient FIL for gas', 'FIL'],
        ['Not enough USDFC deposited', 'USDFC'],
        ['too many requests', undefined],
    ])('names the token missing from the error %j', (message, expected) => {
        expect(mediator.missingFundingToken(message)).toBe(expected);
    });
});

describe('importQueue', () => {
    it('reports an empty queue and pins nothing', async () => {
        const { gatekeeper, axios } = await setup([]);

        await mediator.importQueue();

        expect(gatekeeper.getQueue).toHaveBeenCalledWith('pin');
        expect(axios.post).not.toHaveBeenCalled();
        expect(gatekeeper.clearQueue).not.toHaveBeenCalled();
        expect(logged()).toContain('empty pin queue');
        expect(await metric('filecoin_mediator_queue_depth')).toBe(0);
        expect(await metric('filecoin_mediator_import_active')).toBe(0);
    });

    it('stores each operation as canonical JSON, pins its CID under its fingerprint and clears it', async () => {
        const op = operation('first', 'ETH:mainnet');
        const { gatekeeper, axios, store, statePath } = await setup([op]);
        const before = await metric('filecoin_mediator_pins_total', { status: 'pinned' }) ?? 0;

        await mediator.importQueue();

        const fingerprint = fingerprintOperation(cipher, op);
        expect(gatekeeper.addJSON).toHaveBeenCalledWith(JSON.parse(cipher.canonicalizeJSON(op)));
        expect(axios.post).toHaveBeenCalledWith(
            'http://wallet.test/api/v1/wallet/pin',
            { cid: CID, fingerprint, registry: 'ETH:mainnet' },
            expect.any(Object),
        );
        expect(gatekeeper.clearQueue).toHaveBeenCalledWith('pin', [op]);
        expect(store.get(fingerprint)).toMatchObject({ cid: CID, status: 'pinned', attempts: 1, registry: 'ETH:mainnet' });
        expect(JSON.parse(await readFile(statePath, 'utf-8')).pins[fingerprint].status).toBe('pinned');
        expect(logged()).toContain('Pinned 1 pin operation(s) to Filecoin');
        expect(await metric('filecoin_mediator_queue_depth')).toBe(1);
        expect(await metric('filecoin_mediator_pins_total', { status: 'pinned' })).toBe(before + 1);
        expect(await metric('filecoin_mediator_pin_records', { status: 'pinned' })).toBe(1);
        expect(await metric('filecoin_mediator_pin_records', { status: 'failed' })).toBe(0);
    });

    it('clears an operation already pinned without asking the wallet again', async () => {
        const op = operation('again');
        const { gatekeeper, axios, store } = await setup([op]);
        await store.load();
        await store.recordSuccess(fingerprintOperation(cipher, op), CID, 'BTC:mainnet', { status: 'pinned' });

        await mediator.importQueue();

        expect(axios.post).not.toHaveBeenCalled();
        expect(gatekeeper.addJSON).not.toHaveBeenCalled();
        expect(gatekeeper.clearQueue).toHaveBeenCalledWith('pin', [op]);
    });

    it('stops at the first failure, clears what was pinned before it and leaves the rest queued', async () => {
        const ops = [operation('a'), operation('b'), operation('c')];
        const { gatekeeper, axios, store } = await setup(ops);
        axios.post
            .mockResolvedValueOnce({ data: { status: 'pinned' } })
            .mockRejectedValueOnce({ response: { data: { error: 'provider refused' } } });
        const before = await metric('filecoin_mediator_pins_total', { status: 'failed' }) ?? 0;

        await mediator.importQueue();

        expect(axios.post).toHaveBeenCalledTimes(2);
        expect(gatekeeper.clearQueue).toHaveBeenCalledWith('pin', [ops[0]]);
        expect(store.get(fingerprintOperation(cipher, ops[1]))).toMatchObject({ status: 'failed', lastError: 'Wallet pin request failed: provider refused', attempts: 1 });
        expect(store.get(fingerprintOperation(cipher, ops[2]))).toBeUndefined();
        expect(errors()).toContain('Filecoin pin failed: Wallet pin request failed: provider refused; leaving remaining operation(s) queued');
        expect(axios.get).not.toHaveBeenCalled();
        expect(await metric('filecoin_mediator_pins_total', { status: 'failed' })).toBe(before + 1);
        expect(await metric('filecoin_mediator_pin_records', { status: 'failed' })).toBe(1);
    });

    it('retries a failed operation under the CID it stored, counting the attempt', async () => {
        const op = operation('retry');
        const { gatekeeper, axios, store } = await setup([op]);
        axios.post.mockRejectedValueOnce(new Error('too many requests'));

        await mediator.importQueue();
        gatekeeper.addJSON.mockResolvedValue(OTHER_CID);
        await mediator.importQueue();

        const fingerprint = fingerprintOperation(cipher, op);
        expect(gatekeeper.addJSON).toHaveBeenCalledTimes(1);
        expect(axios.post.mock.calls[1][1]).toEqual({ cid: CID, fingerprint, registry: 'BTC:mainnet' });
        expect(store.get(fingerprint)).toMatchObject({ status: 'pinned', cid: CID, attempts: 2 });
        expect(gatekeeper.clearQueue).toHaveBeenCalledWith('pin', [op]);
    });

    it('records no failure when storing the operation itself fails', async () => {
        const op = operation('unstored');
        const { gatekeeper, axios, store } = await setup([op]);
        gatekeeper.addJSON.mockRejectedValue(new Error('ipfs down'));

        await mediator.importQueue();

        expect(axios.post).not.toHaveBeenCalled();
        expect(store.count()).toBe(0);
        expect(errors()).toContain('Filecoin pin failed: ipfs down; leaving remaining operation(s) queued');
    });

    it.each([
        ['Insufficient FIL to pay for gas', 'FIL'],
        ['USDFC deposit too low', 'USDFC'],
    ])('names the wallet address to fund after %j', async (message, token) => {
        const { axios } = await setup([operation('unfunded')]);
        axios.post.mockRejectedValue(new Error(message));

        await mediator.importQueue();

        expect(axios.get).toHaveBeenCalledWith('http://wallet.test/api/v1/wallet/version', expect.any(Object));
        expect(logged()).toContain(`Filecoin wallet needs calibration ${token}. Send calibration ${token} to f1fundme`);
    });

    it('names the token without a network when the wallet reports none', async () => {
        const { axios } = await setup([operation('unfunded')]);
        axios.post.mockRejectedValue(new Error('Insufficient FIL'));
        axios.get.mockResolvedValue({ data: { address: 'f1fundme' } });

        await mediator.importQueue();

        expect(logged()).toContain('Filecoin wallet needs FIL. Send FIL to f1fundme');
    });

    it('says nothing about funding when the wallet reports no address', async () => {
        const { axios } = await setup([operation('unfunded')]);
        axios.post.mockRejectedValue(new Error('Insufficient FIL'));
        axios.get.mockResolvedValue({ data: {} });

        await mediator.importQueue();

        expect(logged().some(line => line.startsWith('Filecoin wallet needs'))).toBe(false);
    });

    it('logs a wallet that cannot say where to send funds', async () => {
        const { axios } = await setup([operation('unfunded')]);
        axios.post.mockRejectedValue(new Error('Insufficient FIL'));
        axios.get.mockRejectedValue(new Error('wallet offline'));

        await mediator.importQueue();

        expect(errors()).toContain('Unable to fetch Filecoin wallet funding address: Wallet version request failed: wallet offline');
    });

    it('logs a funding lookup failure that is not an Error', async () => {
        const { axios } = await setup([operation('unfunded')]);
        axios.post.mockRejectedValue(new Error('Insufficient FIL'));
        axios.get.mockRejectedValue('refused');

        await mediator.importQueue();

        expect(errors()).toContain('Unable to fetch Filecoin wallet funding address: Wallet version request failed: refused');
    });

    it('ignores a second run while one is in progress', async () => {
        const { gatekeeper } = await setup([]);
        let release!: (ops: Operation[]) => void;
        let entered!: () => void;
        const reading = new Promise<void>(resolve => { entered = resolve; });
        gatekeeper.getQueue.mockImplementationOnce(() => {
            entered();
            return new Promise(resolve => { release = resolve; });
        });

        const first = mediator.importQueue();
        await reading;
        await mediator.importQueue();

        expect(gatekeeper.getQueue).toHaveBeenCalledTimes(1);
        expect(await metric('filecoin_mediator_import_active')).toBe(1);
        release([]);
        await first;
        expect(await metric('filecoin_mediator_import_active')).toBe(0);
    });

    it('marks the loop idle and runs again after a Gatekeeper failure', async () => {
        const { gatekeeper } = await setup([]);
        gatekeeper.getQueue.mockRejectedValueOnce(new Error('gatekeeper unavailable'));

        await expect(mediator.importQueue()).resolves.toBeUndefined();
        expect(errors()).toContain('Error in importQueue: gatekeeper unavailable');
        expect(await metric('filecoin_mediator_import_active')).toBe(0);

        await mediator.importQueue();
        expect(gatekeeper.getQueue).toHaveBeenCalledTimes(2);
    });
});

describe('metrics server', () => {
    beforeEach(() => {
        app.get.mockClear();
        app.listen.mockClear();
    });

    it('listens on the metrics port with health, ready, version and metrics routes', async () => {
        await setup([], { metricsPort: 4999 });

        mediator.startMetricsServer();

        expect(app.listen).toHaveBeenCalledWith(4999, expect.any(Function));
        expect(logged()).toContain('Metrics server listening on port 4999');
        expect(Object.keys(routes)).toEqual(expect.arrayContaining(['/health', '/ready', '/version', '/metrics']));

        const health = response();
        routes['/health']({}, health);
        expect(health.json).toHaveBeenCalledWith({ ok: true });

        const version = response();
        routes['/version']({}, version);
        expect(version.json).toHaveBeenCalledWith({ version: expect.any(String), commit: expect.any(String) });

        const metrics = response();
        await routes['/metrics']({}, metrics);
        expect(metrics.set).toHaveBeenCalledWith('Content-Type', promClient.register.contentType);
        expect(metrics.end).toHaveBeenCalledWith(expect.stringContaining('filecoin_mediator_queue_depth'));
    });

    it('is ready only when the Gatekeeper is ready and the wallet answers', async () => {
        const { gatekeeper, axios } = await setup();
        mediator.startMetricsServer();

        const ready = response();
        await routes['/ready']({}, ready);
        expect(ready.json).toHaveBeenCalledWith({ ready: true });
        expect(axios.get).toHaveBeenCalledWith('http://wallet.test/api/v1/wallet/version', {
            headers: { 'X-Archon-Admin-Key': 'admin-key' },
            timeout: 5_000,
        });

        gatekeeper.isReady.mockResolvedValueOnce(false);
        const gatekeeperDown = response();
        await routes['/ready']({}, gatekeeperDown);
        expect(gatekeeperDown.json).toHaveBeenCalledWith({ ready: false });

        axios.get.mockResolvedValueOnce({ data: null });
        const emptyWallet = response();
        await routes['/ready']({}, emptyWallet);
        expect(emptyWallet.json).toHaveBeenCalledWith({ ready: false });

        axios.get.mockRejectedValueOnce(new Error('wallet offline'));
        const walletDown = response();
        await routes['/ready']({}, walletDown);
        expect(walletDown.json).toHaveBeenCalledWith({ ready: false });
    });
});

describe('main', () => {
    it('connects to the Gatekeeper, starts the metrics server, imports once and then on each interval', async () => {
        const { gatekeeper } = await setup([], { importInterval: 5 });
        const interval = jest.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as any);

        try {
            await mediator.main();

            expect(gatekeeper.connect).toHaveBeenCalledWith({ url: 'http://gatekeeper.test', apiKey: 'admin-key' });
            expect(app.listen).toHaveBeenCalled();
            expect(gatekeeper.getQueue).toHaveBeenCalledTimes(1);
            expect(interval).toHaveBeenCalledWith(mediator.importQueue, 5 * 60_000);
            expect(logged()).toEqual(expect.arrayContaining([
                'Connecting to gatekeeper at http://gatekeeper.test/api/v1',
                'Connecting to Filecoin wallet at http://wallet.test',
                'Importing Filecoin storage queue every 5 minute(s)',
            ]));
        } finally {
            interval.mockRestore();
        }
    });

    it('imports nothing when the import interval is 0', async () => {
        const { gatekeeper } = await setup([], { importInterval: 0 });
        const interval = jest.spyOn(globalThis, 'setInterval');

        try {
            await mediator.main();

            expect(gatekeeper.getQueue).not.toHaveBeenCalled();
            expect(interval).not.toHaveBeenCalled();
            expect(logged()).toContain('Filecoin import loop disabled');
        } finally {
            interval.mockRestore();
        }
    });

    it('fails when the Gatekeeper cannot be reached', async () => {
        const { gatekeeper } = await setup();
        gatekeeper.connect.mockRejectedValue(new Error('unreachable'));

        await expect(mediator.main()).rejects.toThrow('unreachable');
    });
});

describe('JsonPinStore', () => {
    it('reads the records a previous run saved', async () => {
        const path = join(dir, 'saved.json');
        const first = new JsonPinStore(path);
        await first.load();
        await first.recordFailure('fp', CID, 'BTC:mainnet', 'busy');

        const second = new JsonPinStore(path);
        await second.load();

        expect(second.get('fp')).toMatchObject({ cid: CID, status: 'failed', attempts: 1, lastError: 'busy' });
        expect(second.count()).toBe(1);
    });

    it('starts empty from a file of another version', async () => {
        const path = join(dir, 'old.json');
        await writeFile(path, JSON.stringify({ version: 2, pins: { fp: {} } }));
        const store = new JsonPinStore(path);

        await store.load();

        expect(store.count()).toBe(0);
    });

    it('fails on a state file it cannot read', async () => {
        const path = join(dir, 'a-directory');
        await mkdir(path);
        const store = new JsonPinStore(path);

        await expect(store.load()).rejects.toMatchObject({ code: 'EISDIR' });
    });

    it('loads only once', async () => {
        const path = join(dir, 'once.json');
        const store = new JsonPinStore(path);
        await store.load();
        await writeFile(path, JSON.stringify({ version: 1, pins: { fp: { status: 'pinned' } } }));

        await store.load();

        expect(store.count()).toBe(0);
    });

    it('keeps the creation time and the wallet answer across attempts, and clears the error on success', async () => {
        const store = new JsonPinStore(join(dir, 'nested', 'pins.json'));
        await store.load();

        await store.recordSuccess('fp', CID, undefined, { deal: 1 });
        const created = store.get('fp')!.created;
        await store.recordFailure('fp', CID, undefined, 'lost');
        expect(store.get('fp')).toMatchObject({ status: 'failed', attempts: 2, created, wallet: { deal: 1 }, lastError: 'lost' });

        await store.recordSuccess('fp', CID, undefined, { deal: 2 });
        expect(store.get('fp')).toMatchObject({ status: 'pinned', attempts: 3, created, wallet: { deal: 2 } });
        expect(store.get('fp')!.lastError).toBeUndefined();
        expect(store.count('pinned')).toBe(1);
        expect(store.count('failed')).toBe(0);
    });
});
