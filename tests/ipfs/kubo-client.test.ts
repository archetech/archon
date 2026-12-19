import { ContentTooLargeError } from '@didcid/common/errors';
import { readFileSync } from 'node:fs';
import { jest } from '@jest/globals';

const mockCreate = jest.fn<any>();

jest.unstable_mockModule('kubo-rpc-client', () => ({
    create: mockCreate,
}));

const { default: KuboClient, isPublicIpMultiaddr } = await import('../../packages/ipfs/src/kubo-client.ts');
const jsonCodec = await import('multiformats/codecs/json');

const PEER_ID = '12D3KooWTestPeerIdentifier';

/** A stand-in for the kubo RPC surface, with only what the client actually calls. */
function createRpc(overrides: Record<string, any> = {}) {
    return {
        id: jest.fn<any>().mockResolvedValue({
            id: { toString: () => PEER_ID },
            addresses: [],
        }),
        add: jest.fn<any>().mockResolvedValue({ cid: { toString: () => 'bafy-added' } }),
        cat: jest.fn<any>(() => (async function* () { yield Buffer.from('hello'); })()),
        block: {
            put: jest.fn<any>().mockResolvedValue(undefined),
            get: jest.fn<any>().mockResolvedValue(jsonCodec.encode({ hello: 'world' })),
        },
        swarm: {
            connect: jest.fn<any>().mockResolvedValue(['connect success']),
            peers: jest.fn<any>().mockResolvedValue([{ peer: PEER_ID }]),
        },
        config: {
            get: jest.fn<any>().mockResolvedValue([]),
            set: jest.fn<any>().mockResolvedValue(undefined),
        },
        ...overrides,
    };
}

async function connected(overrides: Record<string, any> = {}) {
    const rpc = createRpc(overrides);
    mockCreate.mockReturnValue(rpc);
    const client = await KuboClient.create({ url: 'http://localhost:5001' });
    return { client, rpc };
}

let logSpy: any;
let warnSpy: any;
let errorSpy: any;

beforeEach(() => {
    mockCreate.mockReset();
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    logSpy.mockRestore();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
});

describe('KuboClient connect', () => {
    it('passes the options straight through to the rpc client', async () => {
        const options = { url: 'http://ipfs.test:5001' };
        mockCreate.mockReturnValue(createRpc());

        await KuboClient.create(options);

        expect(mockCreate).toHaveBeenCalledWith(options);
    });

    it('does not wait for readiness unless asked', async () => {
        const rpc = createRpc();
        mockCreate.mockReturnValue(rpc);

        await KuboClient.create({ url: 'http://ipfs.test:5001' });

        expect(rpc.id).not.toHaveBeenCalled();
    });

    it('waits for readiness when requested', async () => {
        const rpc = createRpc();
        mockCreate.mockReturnValue(rpc);

        await KuboClient.create({ url: 'http://ipfs.test:5001', waitUntilReady: true });

        expect(rpc.id).toHaveBeenCalled();
    });
});

describe('KuboClient isReady', () => {
    it('is true when the node answers id()', async () => {
        const { client } = await connected();

        await expect(client.isReady()).resolves.toBe(true);
    });

    it('is false when id() rejects', async () => {
        const { client } = await connected({
            id: jest.fn<any>().mockRejectedValue(new Error('connection refused')),
        });

        await expect(client.isReady()).resolves.toBe(false);
    });
});

describe('KuboClient waitUntilReady', () => {
    it('gives up after maxRetries when the node never comes up', async () => {
        const { client, rpc } = await connected({
            id: jest.fn<any>().mockRejectedValue(new Error('down')),
        });

        await client.waitUntilReady({ url: 'x', intervalSeconds: 0, maxRetries: 2 });

        // Bounded: it stops rather than looping forever.
        expect(rpc.id.mock.calls.length).toBeLessThanOrEqual(4);
    });

    it('returns as soon as the node reports ready', async () => {
        let attempts = 0;
        const { client } = await connected({
            id: jest.fn<any>(async () => {
                attempts += 1;
                if (attempts < 2) throw new Error('not yet');
                return { id: { toString: () => PEER_ID }, addresses: [] };
            }),
        });

        await client.waitUntilReady({ url: 'x', intervalSeconds: 0 });

        expect(attempts).toBe(2);
    });

    it('announces progress when chatty', async () => {
        const { client } = await connected();

        await client.waitUntilReady({ url: 'http://ipfs.test:5001', intervalSeconds: 0, chatty: true });

        expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Connecting to IPFS at'));
        expect(logSpy).toHaveBeenCalledWith('IPFS service is ready!');
    });

    it('becomes chatty after the configured number of silent retries', async () => {
        let attempts = 0;
        const { client } = await connected({
            id: jest.fn<any>(async () => {
                attempts += 1;
                if (attempts < 3) throw new Error('not yet');
                return { id: { toString: () => PEER_ID }, addresses: [] };
            }),
        });

        await client.waitUntilReady({
            url: 'http://ipfs.test:5001',
            intervalSeconds: 0,
            becomeChattyAfter: 1,
        });

        expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Connecting to IPFS at'));
    });
});

describe('KuboClient content', () => {
    it('adds text and data as CIDv1', async () => {
        const { client, rpc } = await connected();

        await expect(client.addText('hello')).resolves.toBe('bafy-added');
        expect(rpc.add).toHaveBeenCalledWith('hello', { cidVersion: 1 });

        const buffer = Buffer.from('bytes');
        await expect(client.addData(buffer)).resolves.toBe('bafy-added');
        expect(rpc.add).toHaveBeenLastCalledWith(buffer, { cidVersion: 1 });
    });

    it('reassembles chunked reads', async () => {
        const { client, rpc } = await connected({
            cat: jest.fn<any>(() => (async function* () {
                yield Buffer.from('hel');
                yield Buffer.from('lo');
            })()),
        });

        await expect(client.getText('bafy-x')).resolves.toBe('hello');
        expect(rpc.cat).toHaveBeenCalledWith('bafy-x', { timeout: 10000 });
    });

    it('reads no more than the limit, and stops the read where it is passed', async () => {
        let given = 0;
        let ended = false;
        const endless = () => (async function* () {
            try {
                for (;;) {
                    given += 1;
                    yield Buffer.alloc(100, 1);
                }
            }
            finally {
                ended = true;
            }
        })();
        const { client } = await connected({ cat: jest.fn<any>(endless) });

        await expect(client.getData('bafy-x', 250)).rejects.toThrow(ContentTooLargeError);
        // Three chunks pass 250 bytes, and no fourth is asked for.
        expect(given).toBe(3);
        expect(ended).toBe(true);

        given = 0;
        await expect(client.getText('bafy-x', 250)).rejects.toMatchObject({ type: 'Content too large', limit: 250 });
        expect(given).toBe(3);
    });

    it('reads what is no more than the limit whole, and anything where there is no limit', async () => {
        const chunks = () => (async function* () {
            yield Buffer.from('hel');
            yield Buffer.from('lo');
        })();
        const { client } = await connected({ cat: jest.fn<any>(chunks) });

        await expect(client.getText('bafy-x', 5)).resolves.toBe('hello');
        await expect(client.getText('bafy-x', 4)).rejects.toThrow(ContentTooLargeError);
        await expect(client.getData('bafy-x')).resolves.toStrictEqual(Buffer.from('hello'));
    });

    it('returns binary reads as a Buffer', async () => {
        const { client } = await connected({
            cat: jest.fn<any>(() => (async function* () { yield Buffer.from([1, 2, 3]); })()),
        });

        const data = await client.getData('bafy-x');
        expect(Buffer.isBuffer(data)).toBe(true);
        expect([...data]).toEqual([1, 2, 3]);
    });

    it('adds a stream and hands the raw iterable back for reads', async () => {
        const { client, rpc } = await connected();
        const stream = (async function* () { yield new Uint8Array([1]); })();

        await expect(client.addDataStream(stream)).resolves.toBe('bafy-added');
        expect(rpc.add).toHaveBeenCalledWith(stream, { cidVersion: 1 });

        // getDataStream passes the iterable through without buffering it.
        client.getDataStream('bafy-x');
        expect(rpc.cat).toHaveBeenCalledWith('bafy-x');
    });
});

describe('KuboClient ranges', () => {
    it('asks cat for the offset and length of a range, and nothing more', async () => {
        const { client, rpc } = await connected();

        client.getDataStream('bafy-x', { offset: 10, length: 5 });
        client.getDataStream('bafy-x', { offset: 10 });

        expect(rpc.cat).toHaveBeenNthCalledWith(1, 'bafy-x', { offset: 10, length: 5 });
        expect(rpc.cat).toHaveBeenNthCalledWith(2, 'bafy-x', { offset: 10 });
    });

    it('passes an abort signal on to cat', async () => {
        const { client, rpc } = await connected();
        const signal = new AbortController().signal;

        client.getDataStream('bafy-x', undefined, signal);
        client.getDataStream('bafy-x', { offset: 10, length: 5 }, signal);

        expect(rpc.cat).toHaveBeenNthCalledWith(1, 'bafy-x', { signal });
        expect(rpc.cat).toHaveBeenNthCalledWith(2, 'bafy-x', { offset: 10, length: 5, signal });
    });

    it('measures a file with files/stat on its IPFS path', async () => {
        const stat = jest.fn<any>().mockResolvedValue({ type: 'file', size: 1234 });
        const { client } = await connected({ files: { stat } });

        await expect(client.getDataSize('bafy-x')).resolves.toBe(1234);
        expect(stat).toHaveBeenCalledWith('/ipfs/bafy-x', { timeout: 10000 });
    });

    it('has no size for what is not a file', async () => {
        const stat = jest.fn<any>().mockResolvedValue({ type: 'directory', size: 0 });
        const { client } = await connected({ files: { stat } });

        await expect(client.getDataSize('bafy-x')).rejects.toThrow('Not a file');
    });
});

describe('KuboClient JSON blocks', () => {
    it('derives the CID locally and stores the encoded block under it', async () => {
        const { client, rpc } = await connected();

        const cid = await client.addJSON({ hello: 'world' });

        // CIDv1 with the json codec, base32-encoded.
        expect(cid).toMatch(/^bagaaie/);
        const [buf, options] = rpc.block.put.mock.calls[0] as unknown as [Uint8Array, { cid: { toString(): string } }];
        expect(jsonCodec.decode(buf)).toEqual({ hello: 'world' });
        expect(options.cid.toString()).toBe(cid);
    });

    it('is deterministic for equal payloads', async () => {
        const { client } = await connected();

        const first = await client.addJSON({ a: 1, b: 2 });
        const second = await client.addJSON({ a: 1, b: 2 });
        const different = await client.addJSON({ a: 1, b: 3 });

        expect(first).toBe(second);
        expect(first).not.toBe(different);
    });

    it('decodes a block back into JSON', async () => {
        const { client, rpc } = await connected();

        await expect(client.getJSON('bafy-x')).resolves.toEqual({ hello: 'world' });
        expect(rpc.block.get).toHaveBeenCalledWith('bafy-x', { timeout: 10000 });
    });
});

describe('KuboClient identity and addresses', () => {
    it('exposes the raw id and the peer id', async () => {
        const { client } = await connected();

        await expect(client.getID()).resolves.toMatchObject({ addresses: [] });
        await expect(client.getPeerID()).resolves.toBe(PEER_ID);
    });

    it('filters private addresses out of the advertised set', async () => {
        const addresses = [
            '/ip4/127.0.0.1/tcp/4001',
            '/ip4/192.168.1.10/tcp/4001',
            '/ip4/10.0.0.5/tcp/4001',
            '/ip4/1.2.3.4/tcp/4001',
            '/ip6/::1/tcp/4001',
            '/ip6/2606:4700:4700::1111/tcp/4001',
            '/dns4/example.test/tcp/4001',
        ].map(a => ({ toString: () => a }));
        const { client } = await connected({
            id: jest.fn<any>().mockResolvedValue({ id: { toString: () => PEER_ID }, addresses }),
        });

        const advertised = (await client.getAddresses()).map(a => a.toString());

        expect(advertised).toEqual([
            '/ip4/1.2.3.4/tcp/4001',
            '/ip6/2606:4700:4700::1111/tcp/4001',
        ]);
        // A non-ip multiaddr matches no ip pattern and is skipped entirely.
        expect(advertised).not.toContain('/dns4/example.test/tcp/4001');
    });
});

describe('KuboClient peers', () => {
    const publicPeer = '/ip4/1.2.3.4/tcp/4001/p2p/12D3KooWOther';

    it('connects to a public peer reported as successful', async () => {
        const { client, rpc } = await connected();

        await expect(client.addPeer(publicPeer)).resolves.toBe(true);
        expect(rpc.swarm.connect).toHaveBeenCalledWith(publicPeer);
    });

    it('refuses a malformed address or a private one, without dialling', async () => {
        const { client, rpc } = await connected();

        await expect(client.addPeer('not-a-multiaddr')).resolves.toBe(false);
        await expect(client.addPeer('/ip4/192.168.1.10/tcp/4001')).resolves.toBe(false);
        expect(rpc.swarm.connect).not.toHaveBeenCalled();
    });

    it('treats an unrecognized swarm response as failure', async () => {
        const noSuccess = await connected({
            swarm: { connect: jest.fn<any>().mockResolvedValue(['something else']), peers: jest.fn<any>() },
        });
        await expect(noSuccess.client.addPeer(publicPeer)).resolves.toBe(false);

        const notAList = await connected({
            swarm: { connect: jest.fn<any>().mockResolvedValue({ ok: true }), peers: jest.fn<any>() },
        });
        await expect(notAList.client.addPeer(publicPeer)).resolves.toBe(false);
    });

    it('reports a dial failure as false rather than throwing', async () => {
        const { client } = await connected({
            swarm: { connect: jest.fn<any>().mockRejectedValue(new Error('unreachable')), peers: jest.fn<any>() },
        });

        await expect(client.addPeer(publicPeer)).resolves.toBe(false);
        expect(errorSpy).toHaveBeenCalled();
    });

    it('returns only the peers that were actually added', async () => {
        const { client } = await connected();

        const added = await client.addPeers([
            publicPeer,
            '/ip4/10.0.0.1/tcp/4001',
            'garbage',
        ]);

        expect(added).toEqual([publicPeer]);
    });

    it('lists swarm peers', async () => {
        const { client } = await connected();

        await expect(client.getPeers()).resolves.toEqual([{ peer: PEER_ID }]);
    });
});

describe('KuboClient peering configuration', () => {
    const other = '12D3KooWOtherPeer';

    it('reads the peering list, defaulting to empty', async () => {
        const { client } = await connected({
            config: { get: jest.fn<any>().mockResolvedValue(null), set: jest.fn<any>() },
        });

        await expect(client.getPeeringPeers()).resolves.toEqual([]);
    });

    it('refuses to add itself as a peering peer', async () => {
        const { client, rpc } = await connected();

        await expect(client.addPeeringPeer(PEER_ID, ['/ip4/1.2.3.4/tcp/4001'])).resolves.toBe(false);

        expect(rpc.config.set).not.toHaveBeenCalled();
    });

    // The list is the other node's to write, so it is not trusted to name only
    // places a peer could be.
    it('dials only the public IP addresses a peer offers', async () => {
        const { client, rpc } = await connected();
        const internal = [
            '/ip4/10.0.0.5/tcp/6379',
            '/ip4/127.0.0.1/tcp/5001',
            '/ip4/172.18.0.3/tcp/4224',
            '/ip4/192.168.1.10/tcp/4001',
            '/ip4/169.254.169.254/tcp/80',
            '/ip4/127.1/tcp/4001',
            '/ip4/0177.0.0.1/tcp/4001',
            '/ip4/1.2.3.4.5/tcp/4001',
            '/ip6/::1/tcp/4001',
            '/ip6/fd00::1/tcp/4001',
            '/ip6/::ffff:10.0.0.1/tcp/4001',
            '/dns4/redis/tcp/6379',
            '/dns/gatekeeper/tcp/4224',
            '/dnsaddr/example.test',
            '/unix/var/run/docker.sock',
            'not-a-multiaddr',
            '',
            42,
            null,
        ] as unknown as string[];

        await expect(client.addPeeringPeer(other, [...internal, '/ip4/5.6.7.8/tcp/4001'])).resolves.toBe(true);

        expect(rpc.swarm.connect.mock.calls).toEqual([['/ip4/5.6.7.8/tcp/4001']]);
        expect(rpc.config.set.mock.calls[0][1]).toEqual([{ ID: other, Addrs: ['/ip4/5.6.7.8/tcp/4001'] }]);

        rpc.swarm.connect.mockClear();
        rpc.config.set.mockClear();
        await expect(client.addPeeringPeer(other, internal)).resolves.toBe(false);
        await expect(client.addPeeringPeer(other, 'not-a-list' as unknown as string[])).resolves.toBe(false);
        expect(rpc.swarm.connect).not.toHaveBeenCalled();
        expect(rpc.config.set).not.toHaveBeenCalled();
    });

    // Entries that are not addresses are dropped before the limit is applied,
    // so they cannot crowd out one that is.
    it('does not count a malformed address toward the limit', async () => {
        const { client, rpc } = await connected();
        const malformed = ['1:2:3', '1::2::3', '12345::1', ':::', '2001:db8::g', 'fe80::1%eth0']
            .map(host => `/ip6/${host}/tcp/4001`);
        const valid = '/ip6/2606:4700:4700::1111/tcp/4001';

        for (const address of malformed) {
            expect([address, isPublicIpMultiaddr(address)]).toEqual([address, false]);
        }

        await expect(client.addPeeringPeer(other, [...malformed, ...malformed, ...malformed, valid])).resolves.toBe(true);

        expect(rpc.swarm.connect.mock.calls).toEqual([[valid]]);
    });

    it('dials at most sixteen addresses of one peer', async () => {
        const { client, rpc } = await connected();
        const many = Array.from({ length: 200 }, (_, i) => `/ip4/8.8.8.${i + 1}/tcp/4001`);

        await expect(client.addPeeringPeer(other, many)).resolves.toBe(true);

        expect(rpc.swarm.connect).toHaveBeenCalledTimes(16);
        expect(rpc.config.set.mock.calls[0][1]).toEqual([{ ID: other, Addrs: many.slice(0, 16) }]);
    });

    // The cases both Keymasters' destination checks are held to. A literal
    // address among them is no more a peer here than it is a destination there.
    it('refuses every private address of the shared fixture', () => {
        const { blocked } = JSON.parse(readFileSync('tests/fixtures/private-hostnames.json', 'utf8')) as { blocked: string[] };
        // Everything in the list but the names: letters past f, other than the x of a hex literal.
        const literals = blocked.map(host => host.replace(/^\[|\]$/g, ''))
            .filter(host => host !== '' && !/[g-wyz]/i.test(host.split('%')[0]));

        expect(literals.length).toBeGreaterThan(20);
        for (const host of literals) {
            const address = `/ip${host.includes(':') ? 6 : 4}/${host}/tcp/4001`;
            expect([address, isPublicIpMultiaddr(address)]).toEqual([address, false]);
        }
        expect(isPublicIpMultiaddr('/ip4/8.8.8.8/tcp/4001')).toBe(true);
        expect(isPublicIpMultiaddr('/ip6/2606:4700:4700::1111/udp/4001/quic-v1')).toBe(true);
    });

    it('keeps only addresses it can actually dial', async () => {
        const { client, rpc } = await connected({
            swarm: {
                connect: jest.fn<any>(async (addr: string) => {
                    if (addr.includes('bad')) throw new Error('unreachable');
                    return ['connect success'];
                }),
                peers: jest.fn<any>(),
            },
        });

        await expect(client.addPeeringPeer(other, ['/ip4/1.2.3.4/tcp/bad', '/ip4/5.6.7.8/tcp/4001']))
            .resolves.toBe(true);

        const [key, value, options] = rpc.config.set.mock.calls[0];
        expect(key).toBe('Peering.Peers');
        expect(options).toEqual({ json: true });
        expect(value).toEqual([{ ID: other, Addrs: ['/ip4/5.6.7.8/tcp/4001'] }]);
    });

    it('writes nothing when no address is dialable', async () => {
        const { client, rpc } = await connected({
            swarm: {
                connect: jest.fn<any>().mockRejectedValue(new Error('unreachable')),
                peers: jest.fn<any>(),
            },
        });

        await expect(client.addPeeringPeer(other, ['/ip4/1.2.3.4/tcp/4001'])).resolves.toBe(false);

        expect(rpc.config.set).not.toHaveBeenCalled();
    });

    it('merges addresses into an existing entry without duplicating', async () => {
        const existing = [{ ID: other, Addrs: ['/ip4/1.1.1.1/tcp/4001'] }];
        const { client, rpc } = await connected({
            config: {
                get: jest.fn<any>().mockResolvedValue(existing),
                set: jest.fn<any>().mockResolvedValue(undefined),
            },
        });

        await client.addPeeringPeer(other, ['/ip4/1.1.1.1/tcp/4001', '/ip4/2.2.2.2/tcp/4001']);

        const [, value] = rpc.config.set.mock.calls[0];
        expect(value).toEqual([
            { ID: other, Addrs: ['/ip4/1.1.1.1/tcp/4001', '/ip4/2.2.2.2/tcp/4001'] },
        ]);
    });

    it('keeps at most sixteen addresses when merging into an existing entry', async () => {
        const old = Array.from({ length: 16 }, (_, i) => `/ip4/9.9.9.${i + 1}/tcp/4001`);
        const fresh = Array.from({ length: 4 }, (_, i) => `/ip4/8.8.8.${i + 1}/tcp/4001`);
        const { client, rpc } = await connected({
            config: {
                get: jest.fn<any>().mockResolvedValue([{ ID: other, Addrs: old }]),
                set: jest.fn<any>().mockResolvedValue(undefined),
            },
        });

        await client.addPeeringPeer(other, fresh);

        const [, value] = rpc.config.set.mock.calls[0];
        expect(value).toEqual([{ ID: other, Addrs: [...fresh, ...old.slice(0, 12)] }]);
    });

    it('removes a peering peer and leaves the rest', async () => {
        const { client, rpc } = await connected({
            config: {
                get: jest.fn<any>().mockResolvedValue([
                    { ID: other, Addrs: ['/ip4/1.1.1.1/tcp/4001'] },
                    { ID: 'keep-me', Addrs: ['/ip4/2.2.2.2/tcp/4001'] },
                ]),
                set: jest.fn<any>().mockResolvedValue(undefined),
            },
        });

        await client.removePeeringPeer(other);

        const [, value] = rpc.config.set.mock.calls[0];
        expect(value).toEqual([{ ID: 'keep-me', Addrs: ['/ip4/2.2.2.2/tcp/4001'] }]);
    });

    it('resets the peering list to empty', async () => {
        const { client, rpc } = await connected();

        await client.resetPeeringPeers();

        expect(rpc.config.set).toHaveBeenCalledWith('Peering.Peers', [], { json: true });
    });
});


it('stores RFC 8785 bytes without reordering numeric object keys', async () => {
    const { client, rpc } = await connected();
    const value = { '2': 'b', '10': 'a', '1': 'c' };
    const cid = await client.addJSON(value, { canonical: true });
    const [buf, options] = rpc.block.put.mock.calls[0] as unknown as [Uint8Array, { cid: { toString(): string } }];
    expect(new TextDecoder().decode(buf)).toBe('{"1":"c","10":"a","2":"b"}');
    const { generateCID } = await import('@didcid/ipfs/utils');
    expect(cid).toBe(await generateCID(value, { canonical: true }));
    expect(options.cid.toString()).toBe(cid);
    expect(await client.addJSON(value)).not.toBe(cid);
});

it('rejects missing canonical serialization before writing a block', async () => {
    const { client, rpc } = await connected();
    for (const value of [undefined, () => {}, Symbol('invalid')]) {
        await expect(client.addJSON(value, { canonical: true })).rejects.toThrow('Value has no JSON serialization');
    }
    expect(rpc.block.put).not.toHaveBeenCalled();
});
