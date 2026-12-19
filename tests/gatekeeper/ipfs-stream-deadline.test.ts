import { jest } from '@jest/globals';
import request from 'supertest';
import Gatekeeper from '@didcid/gatekeeper';
import Db from '@didcid/gatekeeper/db/json-memory.ts';
import MemoryClient from '@didcid/ipfs/memory';
import type { DataRange } from '@didcid/ipfs/types';
import { createGatekeeperApp } from '../../services/gatekeeper/server/src/gatekeeper-api.ts';
import { STREAM_START_MS } from '../../services/gatekeeper/server/src/v1-ipfs-router.ts';
import config from '../../services/gatekeeper/server/src/config.js';

// `GET /ipfs/stream/:cid` for a CID whose size cannot be found waits a bounded
// time for the first bytes, and then aborts the read from IPFS.

const CID = 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy';

// A node that cannot find the CID: the size lookup fails, and a read waits
// until it is aborted, as Kubo's `cat` keeps searching for a missing block.
// With `first` set, the read yields it at once and the rest when `rest` resolves.
class SearchingClient extends MemoryClient {
    signals: (AbortSignal | undefined)[] = [];
    first?: Uint8Array;
    rest?: Promise<Uint8Array>;

    async getDataSize(): Promise<number> {
        throw new Error('not found');
    }

    async *getDataStream(_cid: string, _range?: DataRange, signal?: AbortSignal): AsyncIterable<Uint8Array> {
        this.signals.push(signal);

        if (this.first) {
            yield this.first;
            yield await this.rest!;
            return;
        }

        await new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(signal.reason));
        });
    }
}

let ipfs: SearchingClient;
let app: ReturnType<typeof createGatekeeperApp>['app'];

beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    ipfs = new SearchingClient();
    const gatekeeper = new Gatekeeper({ db: new Db('ipfs-stream-deadline'), ipfs });
    ({ app } = createGatekeeperApp({ gatekeeper, config: { ...config, adminApiKey: '', fallbackURL: '', confirmFallbackURL: '' } }));
});

afterEach(() => {
    jest.useRealTimers();
});

async function untilRead(): Promise<void> {
    while (ipfs.signals.length === 0) {
        await new Promise(resolve => setImmediate(resolve));
    }
}

it('aborts the read of a CID it cannot find once no bytes arrive in time', async () => {
    const answer = request(app).get(`/api/v1/ipfs/stream/${CID}`).then(res => res);

    await untilRead();
    expect(ipfs.signals[0]?.aborted).toBe(false);

    jest.advanceTimersByTime(STREAM_START_MS);
    const res = await answer;

    expect(res.status).toBe(500);
    expect(ipfs.signals[0]?.aborted).toBe(true);
});

it('does not limit a read once its first bytes have arrived', async () => {
    let resolve!: (bytes: Uint8Array) => void;
    ipfs.first = Uint8Array.from([1, 2]);
    ipfs.rest = new Promise(done => { resolve = done; });

    const answer = request(app)
        .get(`/api/v1/ipfs/stream/${CID}`)
        .buffer(true)
        .parse((res, done) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => done(null, Buffer.concat(chunks)));
        })
        .then(res => res);

    await untilRead();
    await new Promise(done => setImmediate(done));
    jest.advanceTimersByTime(STREAM_START_MS * 3);
    resolve(Uint8Array.from([3]));
    const res = await answer;

    expect(res.status).toBe(200);
    expect(res.body).toStrictEqual(Buffer.from([1, 2, 3]));
    expect(ipfs.signals[0]?.aborted).toBe(false);
});
