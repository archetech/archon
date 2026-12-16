import { mkdtemp, rm } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';

import nock from 'nock';
import CipherNode from '@didcid/cipher/node';
import type { Operation } from '@didcid/gatekeeper/types';
import { JsonPinStore } from '../../services/mediators/pinning/src/state.ts';
import { fingerprintOperation, processPinningQueue, type PinningGatekeeper } from '../../services/mediators/pinning/src/sync.ts';
import { normalizeStatus, pinPayload, providerError } from '../../services/mediators/pinning/src/provider.ts';
import type { PinningServiceProvider, ProviderPinRequest } from '../../services/mediators/pinning/src/provider.ts';
import { PinningServiceProvider as PinningServiceProviderClass } from '../../services/mediators/pinning/src/provider.ts';

// nock patches the http module and the global Headers class, which every test
// file shares. Restoring them lets this file's module graph be collected.
afterAll(() => {
    nock.restore();
});

function op(id: string, registry = 'BTC:mainnet'): Operation {
    return {
        type: 'create',
        publicJwk: { kid: id },
        registration: {
            version: 1,
            type: 'agent',
            registry,
        },
    } as unknown as Operation;
}

function updateOp(did: string): Operation {
    return {
        type: 'update',
        did,
        doc: {
            didDocumentData: { mock: true },
        },
    } as Operation;
}

class FakeGatekeeper implements PinningGatekeeper {
    cleared: Operation[] = [];

    constructor(public queue: Operation[]) {}

    async getQueue(_registry: string): Promise<Operation[]> {
        return this.queue;
    }

    async clearQueue(_registry: string, operations: Operation[]): Promise<boolean> {
        this.cleared.push(...operations);
        return true;
    }

    async addJSON(data: object): Promise<string> {
        return `cid-${JSON.stringify(data).length}`;
    }
}

class FakeProvider {
    name = 'test';
    pins = 0;
    requests: ProviderPinRequest[] = [];
    statuses = new Map<string, any>();

    async pin(request: ProviderPinRequest): Promise<any> {
        this.pins += 1;
        this.requests.push(request);
        return { requestid: `request-${this.pins}`, status: 'pinned', response: { status: 'pinned' } };
    }

    async getStatus(requestid: string): Promise<any> {
        return this.statuses.get(requestid) || { requestid, status: 'pinning', response: { status: 'pinning' } };
    }

    // The provider's own record of a pin of a CID, where it has one.
    found = new Map<string, any>();

    async find(cid: string): Promise<any> {
        return this.found.get(cid);
    }
}

async function withStore(fn: (store: JsonPinStore) => Promise<void>): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), 'archon-pinning-test-'));
    try {
        await fn(new JsonPinStore(join(dir, 'state.json')));
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

describe('pinning mediator queue processing', () => {

    it('clears queued operation after pinned provider response', async () => {
        await withStore(async store => {
            const gatekeeper = new FakeGatekeeper([op('one')]);
            const provider = new FakeProvider();

            const result = await processPinningQueue(
                'pin',
                gatekeeper,
                store,
                new CipherNode(),
                provider as unknown as PinningServiceProvider,
                []
            );

            expect(result).toMatchObject({ pinned: 1, failed: 0 });
            expect(gatekeeper.cleared).toHaveLength(1);
            expect(provider.pins).toBe(1);
        });
    });

    it('uses registry-free provider names and metadata', async () => {
        await withStore(async store => {
            const operation = updateOp('did:test:one');
            const gatekeeper = new FakeGatekeeper([operation]);
            const provider = new FakeProvider();
            const cipher = new CipherNode();
            const fingerprint = fingerprintOperation(cipher, operation);

            const result = await processPinningQueue(
                'pin',
                gatekeeper,
                store,
                cipher,
                provider as unknown as PinningServiceProvider,
                []
            );

            expect(result).toMatchObject({ pinned: 1, failed: 0 });
            expect(provider.requests).toHaveLength(1);
            expect(provider.requests[0].name).toBe(`archon-${fingerprint.slice(0, 16)}`);
            expect(provider.requests[0].name).not.toContain('unknown');
            expect(provider.requests[0].meta).toStrictEqual({
                archonFingerprint: fingerprint,
                archonCid: provider.requests[0].cid,
            });
        });
    });

    it('leaves operation queued while provider reports pinning', async () => {
        await withStore(async store => {
            const gatekeeper = new FakeGatekeeper([op('one')]);
            const provider = new FakeProvider();
            provider.pin = async () => {
                provider.pins += 1;
                return { requestid: 'request-1', status: 'pinning', response: { status: 'pinning' } };
            };

            const result = await processPinningQueue(
                'pin',
                gatekeeper,
                store,
                new CipherNode(),
                provider as unknown as PinningServiceProvider,
                []
            );

            expect(result).toMatchObject({ pinned: 0, pending: 1 });
            expect(gatekeeper.cleared).toHaveLength(0);
        });
    });

    it('checks an existing pending request instead of submitting again', async () => {
        await withStore(async store => {
            const gatekeeper = new FakeGatekeeper([op('one')]);
            const provider = new FakeProvider();
            provider.pin = async () => {
                provider.pins += 1;
                return { requestid: 'request-1', status: 'pinning', response: { status: 'pinning' } };
            };

            await processPinningQueue(
                'pin',
                gatekeeper,
                store,
                new CipherNode(),
                provider as unknown as PinningServiceProvider,
                []
            );

            provider.statuses.set('request-1', { requestid: 'request-1', status: 'pinned', response: { status: 'pinned' } });

            const result = await processPinningQueue(
                'pin',
                gatekeeper,
                store,
                new CipherNode(),
                provider as unknown as PinningServiceProvider,
                []
            );

            expect(result.pinned).toBe(1);
            expect(provider.pins).toBe(1);
            expect(gatekeeper.cleared).toHaveLength(1);
        });
    });

    it('submits a new pin when stored request belongs to a different provider', async () => {
        await withStore(async store => {
            const gatekeeper = new FakeGatekeeper([op('one')]);
            const provider = new FakeProvider();
            provider.pin = async () => {
                provider.pins += 1;
                return { requestid: 'request-old', status: 'pinning', response: { status: 'pinning' } };
            };

            await processPinningQueue(
                'pin',
                gatekeeper,
                store,
                new CipherNode(),
                provider as unknown as PinningServiceProvider,
                []
            );

            provider.name = 'other-provider';
            provider.pin = async () => {
                provider.pins += 1;
                return { requestid: 'request-new', status: 'pinned', response: { status: 'pinned' } };
            };

            const result = await processPinningQueue(
                'pin',
                gatekeeper,
                store,
                new CipherNode(),
                provider as unknown as PinningServiceProvider,
                []
            );

            expect(result.pinned).toBe(1);
            expect(provider.pins).toBe(2);
            expect(gatekeeper.cleared).toHaveLength(1);
        });
    });

    it('counts pin records by status and provider', async () => {
        await withStore(async store => {
            await store.load();
            await store.recordSubmitted('one', 'cid-one', 'BTC:mainnet', 'pinata', 'request-one', 'pinned', {});
            await store.recordSubmitted('two', 'cid-two', 'BTC:mainnet', 'filebase', 'request-two', 'pinned', {});

            expect(store.count('pinned')).toBe(2);
            expect(store.count('pinned', 'pinata')).toBe(1);
            expect(store.count('pinned', 'filebase')).toBe(1);
        });
    });

    it('leaves failed provider status queued and retries as a new pin next cycle', async () => {
        await withStore(async store => {
            const gatekeeper = new FakeGatekeeper([op('one')]);
            const provider = new FakeProvider();
            provider.pin = async () => {
                provider.pins += 1;
                return { requestid: 'request-1', status: 'failed', response: { status: 'failed' } };
            };

            const first = await processPinningQueue(
                'pin',
                gatekeeper,
                store,
                new CipherNode(),
                provider as unknown as PinningServiceProvider,
                []
            );

            expect(first.failed).toBe(1);
            expect(gatekeeper.cleared).toHaveLength(0);

            provider.pin = async () => {
                provider.pins += 1;
                return { requestid: 'request-2', status: 'pinned', response: { status: 'pinned' } };
            };

            const second = await processPinningQueue(
                'pin',
                gatekeeper,
                store,
                new CipherNode(),
                provider as unknown as PinningServiceProvider,
                []
            );

            expect(second.pinned).toBe(1);
            expect(provider.pins).toBe(2);
            expect(gatekeeper.cleared).toHaveLength(1);
        });
    });

    // An error as axios raises it when the provider answers with a status.
    const answered = (status: number, details: string) => Object.assign(new Error(`Request failed with status code ${status}`), {
        response: { status, data: { error: { details } } },
    });
    const run = (gatekeeper: FakeGatekeeper, store: JsonPinStore, provider: FakeProvider) => processPinningQueue(
        'pin', gatekeeper, store, new CipherNode(), provider as unknown as PinningServiceProvider, []);

    it('submits a pin again when the provider no longer has its request', async () => {
        await withStore(async store => {
            const gatekeeper = new FakeGatekeeper([op('one')]);
            const provider = new FakeProvider();
            provider.pin = async () => {
                provider.pins += 1;
                return provider.pins === 1
                    ? { requestid: 'request-1', status: 'pinning', response: { status: 'pinning' } }
                    : { requestid: 'request-2', status: 'pinned', response: { status: 'pinned' } };
            };
            await run(gatekeeper, store, provider);

            provider.getStatus = async () => { throw answered(404, 'Your account does not currently have any record associated with this ID'); };
            const result = await run(gatekeeper, store, provider);

            expect(result).toMatchObject({ pinned: 1, failed: 0 });
            expect(provider.pins).toBe(2);
            expect(gatekeeper.cleared).toHaveLength(1);
            expect(store.get(fingerprintOperation(new CipherNode(), op('one')))).toMatchObject({ status: 'pinned', requestid: 'request-2' });
        });
    });

    it('adopts the provider\'s own pin of a CID when it replaced the request and refuses a new pin', async () => {
        await withStore(async store => {
            const gatekeeper = new FakeGatekeeper([op('one')]);
            const provider = new FakeProvider();
            provider.pin = async () => {
                provider.pins += 1;
                if (provider.pins > 1) {
                    throw answered(400, 'Object already pinned to pinata. Please remove or replace existing pin object.');
                }
                return { requestid: 'request-1', status: 'pinning', response: { status: 'pinning' } };
            };
            await run(gatekeeper, store, provider);

            const record = store.get(fingerprintOperation(new CipherNode(), op('one')))!;
            provider.getStatus = async () => { throw answered(404, 'Your account does not currently have any record associated with this ID'); };
            provider.found.set(record.cid, { requestid: 'replacement', status: 'pinned', response: { status: 'pinned' } });
            const result = await run(gatekeeper, store, provider);

            expect(result).toMatchObject({ pinned: 1, failed: 0 });
            expect(gatekeeper.cleared).toHaveLength(1);
            expect(store.get(record.fingerprint)).toMatchObject({ status: 'pinned', requestid: 'replacement' });
        });
    });

    it('stops the run and keeps the request when the provider is rate limiting', async () => {
        await withStore(async store => {
            const gatekeeper = new FakeGatekeeper([op('one'), op('two')]);
            const provider = new FakeProvider();
            provider.pin = async () => {
                provider.pins += 1;
                return { requestid: `request-${provider.pins}`, status: 'pinning', response: { status: 'pinning' } };
            };
            await run(gatekeeper, store, provider);

            provider.getStatus = async () => { throw answered(429, 'Too many requests'); };
            const result = await run(gatekeeper, store, provider);

            expect(result).toMatchObject({ pinned: 0, failed: 1 });
            expect(provider.pins).toBe(2);
            expect(store.get(fingerprintOperation(new CipherNode(), op('one')))).toMatchObject({ requestid: 'request-1' });
        });
    });

    it('keeps the request when its status cannot be read because the provider did not answer', async () => {
        await withStore(async store => {
            const gatekeeper = new FakeGatekeeper([op('one')]);
            const provider = new FakeProvider();
            provider.pin = async () => {
                provider.pins += 1;
                return { requestid: 'request-1', status: 'pinning', response: { status: 'pinning' } };
            };
            await run(gatekeeper, store, provider);

            provider.getStatus = async () => { throw new Error('connect ECONNREFUSED'); };
            const result = await run(gatekeeper, store, provider);

            expect(result).toMatchObject({ pinned: 0, failed: 1 });
            expect(provider.pins).toBe(1);
            expect(store.get(fingerprintOperation(new CipherNode(), op('one')))).toMatchObject({ requestid: 'request-1' });
        });
    });

    it('pins the operations after one the provider refuses', async () => {
        await withStore(async store => {
            const gatekeeper = new FakeGatekeeper([op('one'), op('two'), op('three')]);
            const provider = new FakeProvider();
            provider.pin = async request => {
                provider.pins += 1;
                if (provider.pins === 1) {
                    throw answered(400, 'refused');
                }
                return { requestid: `request-${request.cid}-${provider.pins}`, status: 'pinned', response: { status: 'pinned' } };
            };

            const result = await run(gatekeeper, store, provider);

            expect(result).toMatchObject({ queued: 3, pinned: 2, failed: 1, lastError: 'refused' });
            expect(gatekeeper.cleared).toStrictEqual([op('two'), op('three')]);
        });
    });

    it('pins the operations after one the provider reports as failed', async () => {
        await withStore(async store => {
            const gatekeeper = new FakeGatekeeper([op('one'), op('two')]);
            const provider = new FakeProvider();
            provider.pin = async () => {
                provider.pins += 1;
                return provider.pins === 1
                    ? { requestid: 'request-1', status: 'failed', response: { status: 'failed' } }
                    : { requestid: 'request-2', status: 'pinned', response: { status: 'pinned' } };
            };

            const result = await run(gatekeeper, store, provider);

            expect(result).toMatchObject({ pinned: 1, failed: 1 });
            expect(gatekeeper.cleared).toStrictEqual([op('two')]);
        });
    });

    it('stops the run when the provider does not answer, and leaves the rest queued', async () => {
        await withStore(async store => {
            const gatekeeper = new FakeGatekeeper([op('one'), op('two')]);
            const provider = new FakeProvider();
            provider.pin = async () => {
                provider.pins += 1;
                throw new Error('connect ECONNREFUSED');
            };

            const result = await run(gatekeeper, store, provider);

            expect(result).toMatchObject({ pinned: 0, failed: 1 });
            expect(provider.pins).toBe(1);
            expect(gatekeeper.cleared).toHaveLength(0);
        });
    });

    it('omits empty origins from provider pin requests', () => {
        expect(pinPayload({
            cid: 'bagaaieraexample',
            name: 'archon-test',
            meta: {},
            origins: [''],
        })).toStrictEqual({
            cid: 'bagaaieraexample',
            name: 'archon-test',
            meta: {},
        });
    });
});

describe('pinning service provider helpers', () => {
    it('requires an API token', () => {
        expect(() => new PinningServiceProviderClass('pinata', 'https://pinning.example', undefined))
            .toThrow('ARCHON_PIN_API_TOKEN is required');
    });

    it('submits pins and checks status through the Pinning Service API', async () => {
        nock('https://pinning.example')
            .post('/pins', {
                cid: 'bagaaieraexample',
                name: 'archon-test',
                meta: { archonFingerprint: 'fingerprint' },
                origins: ['https://gateway.example/ipfs/bagaaieraexample'],
            })
            .matchHeader('authorization', 'Bearer secret-token')
            .reply(202, { requestid: 'request-1', status: 'queued' })
            .get('/pins/request-1')
            .matchHeader('authorization', 'Bearer secret-token')
            .reply(200, { requestid: 'request-1', status: 'pinned' });

        const provider = new PinningServiceProviderClass('pinata', 'https://pinning.example/', 'secret-token');

        expect(provider.name).toBe('pinata');
        expect(await provider.pin({
            cid: 'bagaaieraexample',
            name: 'archon-test',
            meta: { archonFingerprint: 'fingerprint' },
            origins: ['https://gateway.example/ipfs/bagaaieraexample'],
        })).toStrictEqual({
            requestid: 'request-1',
            status: 'queued',
            response: { requestid: 'request-1', status: 'queued' },
        });
        expect(await provider.getStatus('request-1')).toStrictEqual({
            requestid: 'request-1',
            status: 'pinned',
            response: { requestid: 'request-1', status: 'pinned' },
        });
    });

    it('looks up its own pin of a CID, and finds none where there is none', async () => {
        const listed = { requestid: 'replacement', status: 'pinned', pin: { cid: 'bagaaieraexample' } };

        nock('https://pinning.example')
            .get('/pins')
            .query({ cid: 'bagaaieraexample', status: 'queued,pinning,pinned' })
            .matchHeader('authorization', 'Bearer secret-token')
            .reply(200, { count: 1, results: [listed] })
            .get('/pins')
            .query({ cid: 'bagaaieraother', status: 'queued,pinning,pinned' })
            .reply(200, { count: 0, results: [] })
            .get('/pins')
            .query({ cid: 'bagaaieramalformed', status: 'queued,pinning,pinned' })
            .reply(200, {});

        const provider = new PinningServiceProviderClass('pinata', 'https://pinning.example/', 'secret-token');

        expect(await provider.find('bagaaieraexample')).toStrictEqual({ requestid: 'replacement', status: 'pinned', response: listed });
        expect(await provider.find('bagaaieraother')).toBeUndefined();
        expect(await provider.find('bagaaieramalformed')).toBeUndefined();
        expect(nock.isDone()).toBe(true);
    });

    it('adopts a replaced pin found over HTTP when the request is unknown and a new pin is refused', async () => {
        await withStore(async store => {
            const gatekeeper = new FakeGatekeeper([op('one')]);
            const cipher = new CipherNode();
            const fingerprint = fingerprintOperation(cipher, op('one'));
            const provider = new PinningServiceProviderClass('pinata', 'https://pinning.example/', 'secret-token');
            const run = () => processPinningQueue('pin', gatekeeper, store, cipher, provider, []);

            nock('https://pinning.example').post('/pins').reply(202, { requestid: 'request-1', status: 'queued' });
            await run();
            const { cid } = store.get(fingerprint)!;

            nock('https://pinning.example')
                .get('/pins/request-1')
                .reply(404, { error: { reason: 'NOT_FOUND', details: 'Your account does not currently have any record associated with this ID' } })
                .post('/pins')
                .reply(400, { error: { reason: 'DUPLICATE_OBJECT', details: 'Object already pinned to pinata. Please remove or replace existing pin object.' } })
                .get('/pins')
                .query({ cid, status: 'queued,pinning,pinned' })
                .reply(200, { count: 1, results: [{ requestid: 'replacement', status: 'pinned' }] });

            const result = await run();

            expect(result).toMatchObject({ pinned: 1, failed: 0 });
            expect(gatekeeper.cleared).toHaveLength(1);
            expect(store.get(fingerprint)).toMatchObject({ status: 'pinned', requestid: 'replacement' });
            expect(nock.isDone()).toBe(true);
        });
    });

    it('normalizes unknown or malformed provider status responses', () => {
        expect(normalizeStatus({ requestid: 123, status: 'surprising' })).toStrictEqual({
            requestid: undefined,
            status: 'pinning',
            response: { requestid: 123, status: 'surprising' },
        });
        expect(normalizeStatus(null)).toStrictEqual({
            requestid: undefined,
            status: 'pinning',
            response: null,
        });
    });

    it('extracts useful provider error messages', () => {
        expect(providerError({ response: { data: { error: { details: 'bad cid' } } } })).toBe('bad cid');
        expect(providerError({ response: { data: { error: { reason: 'quota exceeded' } } } })).toBe('quota exceeded');
        expect(providerError({ response: { data: { error: 'plain error' } } })).toBe('plain error');
        expect(providerError({ response: { data: { message: 'message error' } } })).toBe('message error');
        expect(providerError(new Error('network down'))).toBe('network down');
        expect(providerError('string failure')).toBe('string failure');
    });
});
