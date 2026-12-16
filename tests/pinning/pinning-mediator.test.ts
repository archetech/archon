import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http';
import { once } from 'events';
import { mkdtemp, rm } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { jest } from '@jest/globals';
import promClient from 'prom-client';
import CipherNode from '@didcid/cipher/node';
import type { Operation } from '@didcid/gatekeeper/types';
import { JsonPinStore } from '../../services/mediators/pinning/src/state.ts';
import { fingerprintOperation } from '../../services/mediators/pinning/src/sync.ts';
import { PinningServiceProvider } from '../../services/mediators/pinning/src/provider.ts';
import type { AppConfig } from '../../services/mediators/pinning/src/config.ts';

// The metrics server is the only part of the mediator that opens a socket of
// its own, so express is replaced by an app that records its routes and never
// listens. The pinning service is a real HTTP server on a local port.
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

const mediator = await import('../../services/mediators/pinning/src/pinning-mediator.ts');

const cipher = new CipherNode();
const CID = 'bagaaierax2w3a4aco63u4wrysfa7n3awfs5bmndpng23fmnjsqnuyuucabaa';
const OTHER_CID = 'bagaaieraiyzn7zjxzyzrfmcdvog3mz76eyne6iter7bba6kokaex4x3vftja';
const TOKEN = 'test-token';

function operation(id: string, registry = 'BTC:mainnet'): Operation {
    return {
        type: 'create',
        created: new Date('2026-05-23T00:00:00.000Z').toISOString(),
        operation: { id },
        registration: { version: 1, registry },
    } as unknown as Operation;
}

interface Request {
    method: string;
    url: string;
    authorization?: string;
    body?: any;
}

type Answer = { status: number; body: unknown };

// A stand-in for an IPFS Pinning Service API. Each request is recorded, and
// answered by `answer`, which a test replaces.
class PinningService {
    requests: Request[] = [];
    answer: (request: Request) => Answer = () => ({ status: 202, body: { requestid: 'r1', status: 'pinned' } });
    private server!: Server;
    url = '';

    async start(): Promise<void> {
        this.server = createServer((req: IncomingMessage, res: ServerResponse) => {
            let data = '';
            req.on('data', chunk => { data += chunk; });
            req.on('end', () => {
                const request: Request = {
                    method: req.method!,
                    url: req.url!,
                    authorization: req.headers.authorization,
                    ...(data ? { body: JSON.parse(data) } : {}),
                };
                this.requests.push(request);
                const { status, body } = this.answer(request);
                res.writeHead(status, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(body));
            });
        });
        this.server.listen(0, '127.0.0.1');
        await once(this.server, 'listening');
        const address = this.server.address() as { port: number };
        this.url = `http://127.0.0.1:${address.port}/api/`;
    }

    async stop(): Promise<void> {
        this.server.closeAllConnections();
        this.server.close();
        await once(this.server, 'close');
    }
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

let dir: string;
let service: PinningService;

function baseConfig(more: Partial<AppConfig> = {}): AppConfig {
    return {
        adminApiKey: 'admin-key',
        gatekeeperURL: 'http://gatekeeper.test',
        provider: 'filebase',
        apiUrl: service.url,
        apiToken: TOKEN,
        importInterval: 1,
        metricsPort: 4273,
        statePath: join(dir, 'pins.json'),
        origins: [],
        ...more,
    };
}

interface Setup {
    gatekeeper: ReturnType<typeof fakeGatekeeper>;
    store: JsonPinStore;
    provider: PinningServiceProvider;
}

function setup(queue: Operation[] = [], more: Partial<AppConfig> = {}): Setup {
    const config = baseConfig(more);
    const gatekeeper = fakeGatekeeper(queue);
    const store = new JsonPinStore(config.statePath);
    const provider = new PinningServiceProvider(config.provider, config.apiUrl, config.apiToken);
    mediator.configure({ config, gatekeeper: gatekeeper as any, cipher, store, provider });
    return { gatekeeper, store, provider };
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
    dir = await mkdtemp(join(tmpdir(), 'archon-pinning-mediator-'));
    service = new PinningService();
    await service.start();
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
    error = jest.spyOn(console, 'error').mockImplementation(() => {});
    promClient.register.resetMetrics();
});

afterEach(async () => {
    log.mockRestore();
    error.mockRestore();
    jest.useRealTimers();
    await service.stop();
    await rm(dir, { recursive: true, force: true });
});

const logged = () => log.mock.calls.map(call => call.join(' '));
const errors = () => error.mock.calls.map(call => call.map(String).join(' '));

describe('importQueue', () => {
    it('reports an empty queue without asking the provider', async () => {
        setup([]);

        await mediator.importQueue();

        expect(service.requests).toEqual([]);
        expect(logged()).toContain('empty pin queue');
        expect(await metric('pinning_mediator_queue_depth')).toBe(0);
        expect(await metric('pinning_mediator_import_active')).toBe(0);
    });

    it('pins each operation under a name and metadata that carry no registry, and clears it from the queue', async () => {
        const op = operation('a', 'BTC:mainnet');
        const fingerprint = fingerprintOperation(cipher, op);
        const { gatekeeper, store } = setup([op], { origins: ['/ip4/127.0.0.1/tcp/4001/p2p/peer'] });

        await mediator.importQueue();

        expect(gatekeeper.getQueue).toHaveBeenCalledWith('pin');
        expect(service.requests).toEqual([{
            method: 'POST',
            url: '/api/pins',
            authorization: `Bearer ${TOKEN}`,
            body: {
                cid: CID,
                name: `archon-${fingerprint.slice(0, 16)}`,
                meta: { archonFingerprint: fingerprint, archonCid: CID },
                origins: ['/ip4/127.0.0.1/tcp/4001/p2p/peer'],
            },
        }]);
        expect(JSON.stringify(service.requests[0].body)).not.toContain('BTC:mainnet');
        expect(gatekeeper.clearQueue).toHaveBeenCalledWith('pin', [op]);
        expect(store.get(fingerprint)).toMatchObject({
            cid: CID,
            registry: 'BTC:mainnet',
            provider: 'filebase',
            requestid: 'r1',
            status: 'pinned',
            attempts: 1,
        });
        expect(logged()).toContain('Pinned 1 pin operation(s) with filebase');
        expect(await metric('pinning_mediator_queue_depth')).toBe(1);
        expect(await metric('pinning_mediator_pins_total', { provider: 'filebase', status: 'pinned' })).toBe(1);
        expect(await metric('pinning_mediator_pin_records', { provider: 'filebase', status: 'pinned' })).toBe(1);
        expect(await metric('pinning_mediator_pin_records', { provider: 'filebase', status: 'queued' })).toBe(0);
    });

    it('sends no origins when none are configured', async () => {
        setup([operation('a')]);

        await mediator.importQueue();

        expect(service.requests[0].body).not.toHaveProperty('origins');
    });

    it('leaves a pin the provider is still working on in the queue and reads its status at the next run', async () => {
        const op = operation('a');
        const fingerprint = fingerprintOperation(cipher, op);
        const { gatekeeper, store } = setup([op]);
        service.answer = () => ({ status: 202, body: { requestid: 'r1', status: 'pinning' } });

        await mediator.importQueue();

        expect(gatekeeper.clearQueue).not.toHaveBeenCalled();
        expect(logged()).toContain('1 pin operation(s) still pending with filebase');
        expect(await metric('pinning_mediator_pins_total', { provider: 'filebase', status: 'pinning' })).toBe(1);
        expect(await metric('pinning_mediator_pin_records', { provider: 'filebase', status: 'pinning' })).toBe(1);

        service.answer = () => ({ status: 200, body: { requestid: 'r1', status: 'pinned' } });
        await mediator.importQueue();

        expect(service.requests.map(request => `${request.method} ${request.url}`)).toEqual([
            'POST /api/pins',
            'GET /api/pins/r1',
        ]);
        expect(gatekeeper.clearQueue).toHaveBeenCalledWith('pin', [op]);
        expect(store.get(fingerprint)).toMatchObject({ status: 'pinned', attempts: 1 });
    });

    it('records a pin the provider reports as failed and keeps it queued', async () => {
        const op = operation('a');
        const fingerprint = fingerprintOperation(cipher, op);
        const { gatekeeper, store } = setup([op]);
        service.answer = () => ({ status: 202, body: { requestid: 'r1', status: 'failed' } });

        await mediator.importQueue();

        expect(gatekeeper.clearQueue).not.toHaveBeenCalled();
        expect(store.get(fingerprint)).toMatchObject({ status: 'failed', lastError: 'Pinning provider reported failed status' });
        expect(errors()).toContain('Pinning failed for 1 operation(s): Pinning provider reported failed status; they stay queued');
        expect(await metric('pinning_mediator_pins_total', { provider: 'filebase', status: 'failed' })).toBe(1);
        expect(await metric('pinning_mediator_pin_records', { provider: 'filebase', status: 'failed' })).toBe(1);
    });

    it('stops the run when the provider fails, and pins the rest at the next run', async () => {
        const first = operation('a');
        const second = operation('b');
        const { gatekeeper } = setup([first, second]);
        service.answer = () => ({ status: 503, body: { error: { reason: 'UNAVAILABLE', details: 'try later' } } });

        await mediator.importQueue();

        expect(service.requests).toHaveLength(1);
        expect(errors()).toContain('Pinning failed for 1 operation(s): try later; they stay queued');
        expect(gatekeeper.clearQueue).not.toHaveBeenCalled();

        service.answer = () => ({ status: 202, body: { requestid: `r${service.requests.length}`, status: 'pinned' } });
        await mediator.importQueue();

        expect(gatekeeper.clearQueue).toHaveBeenCalledWith('pin', [first, second]);
        expect(gatekeeper.addJSON).toHaveBeenCalledTimes(2);
    });

    it('goes on to the next operation when the provider refuses one', async () => {
        const first = operation('a');
        const second = operation('b');
        const { gatekeeper } = setup([first, second]);
        gatekeeper.addJSON.mockResolvedValueOnce(CID).mockResolvedValueOnce(OTHER_CID);
        service.answer = request => {
            if (request.method === 'POST' && request.body.cid === CID) {
                return { status: 400, body: { error: { reason: 'BAD_REQUEST', details: 'bad cid' } } };
            }
            if (request.method === 'GET') {
                return { status: 200, body: { count: 0, results: [] } };
            }
            return { status: 202, body: { requestid: 'r2', status: 'pinned' } };
        };

        await mediator.importQueue();

        expect(service.requests.map(request => `${request.method} ${request.url.split('?')[0]}`)).toEqual([
            'POST /api/pins',
            'GET /api/pins',
            'POST /api/pins',
        ]);
        expect(gatekeeper.clearQueue).toHaveBeenCalledWith('pin', [second]);
        expect(errors()).toContain('Pinning failed for 1 operation(s): bad cid; they stay queued');
    });

    it('logs a Gatekeeper failure, leaves the loop idle and runs again next time', async () => {
        const { gatekeeper } = setup([operation('a')]);
        gatekeeper.getQueue.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

        await expect(mediator.importQueue()).resolves.toBeUndefined();

        expect(errors()).toContain('Pin queue import failed: connect ECONNREFUSED');
        expect(await metric('pinning_mediator_import_active')).toBe(0);

        await mediator.importQueue();

        expect(gatekeeper.clearQueue).toHaveBeenCalled();
    });

    it('does not start a second run while one is in progress', async () => {
        const { gatekeeper } = setup([]);
        let release!: (queue: Operation[]) => void;
        let entered!: () => void;
        const reading = new Promise<void>(resolve => { entered = resolve; });
        gatekeeper.getQueue.mockImplementationOnce(() => {
            entered();
            return new Promise(resolve => { release = resolve; });
        });

        const first = mediator.importQueue();
        await reading;
        expect(await metric('pinning_mediator_import_active')).toBe(1);

        await mediator.importQueue();
        expect(gatekeeper.getQueue).toHaveBeenCalledTimes(1);

        release([]);
        await first;
        expect(await metric('pinning_mediator_import_active')).toBe(0);
    });
});

describe('metrics server', () => {
    it('answers health, readiness, version and metrics', async () => {
        const { gatekeeper } = setup();
        mediator.startMetricsServer();

        expect(app.listen).toHaveBeenLastCalledWith(4273, expect.any(Function));
        expect(logged()).toContain('Metrics server listening on port 4273');

        const health = response();
        await routes['/health']({}, health);
        expect(health.json).toHaveBeenCalledWith({ ok: true });

        const ready = response();
        await routes['/ready']({}, ready);
        expect(ready.json).toHaveBeenCalledWith({ ready: true, provider: 'filebase' });

        gatekeeper.isReady.mockRejectedValueOnce(new Error('down'));
        const notReady = response();
        await routes['/ready']({}, notReady);
        expect(notReady.json).toHaveBeenCalledWith({ ready: false, provider: 'filebase' });

        const version = response();
        await routes['/version']({}, version);
        expect(version.json).toHaveBeenCalledWith({
            version: expect.any(String),
            commit: expect.any(String),
            provider: 'filebase',
        });

        const metrics = response();
        await routes['/metrics']({}, metrics);
        expect(metrics.set).toHaveBeenCalledWith('Content-Type', promClient.register.contentType);
        expect(String(metrics.end.mock.calls[0][0])).toContain('pinning_mediator_queue_depth');
    });
});

describe('main', () => {
    it('connects to the Gatekeeper, starts the metrics server, imports at once and then on an interval', async () => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
        const { gatekeeper } = setup([], { importInterval: 2 });

        await mediator.main();

        expect(gatekeeper.connect).toHaveBeenCalledWith({ url: 'http://gatekeeper.test', apiKey: 'admin-key' });
        expect(logged()).toEqual(expect.arrayContaining([
            'Connecting to gatekeeper at http://gatekeeper.test/api/v1',
            `Using filebase pinning provider at ${service.url}`,
            'Importing pin queue every 2 minute(s)',
        ]));
        expect(gatekeeper.getQueue).toHaveBeenCalledTimes(1);

        await jest.advanceTimersByTimeAsync(2 * 60_000);
        expect(gatekeeper.getQueue).toHaveBeenCalledTimes(2);

        jest.clearAllTimers();
    });

    it('starts no import loop when the interval is 0', async () => {
        const { gatekeeper } = setup([], { importInterval: 0 });

        await mediator.main();

        expect(logged()).toContain('Pinning import loop disabled');
        expect(gatekeeper.getQueue).not.toHaveBeenCalled();
    });

    it('fails when the Gatekeeper cannot be reached', async () => {
        const { gatekeeper } = setup();
        gatekeeper.connect.mockRejectedValueOnce(new Error('unreachable'));

        await expect(mediator.main()).rejects.toThrow('unreachable');
    });
});
