import { jest } from '@jest/globals';

const destroy = jest.fn();
const createConnection = jest.fn<any>().mockResolvedValue({ socket: { destroy } });
jest.unstable_mockModule('socks', () => ({ SocksClient: { createConnection } }));
const { probeOnion } = await import('../../packages/common/src/tor-node.ts');

const onion = `${'a'.repeat(56)}.onion`;

beforeEach(() => { createConnection.mockClear(); destroy.mockClear(); });

it('opens and closes a bounded SOCKS connection to the advertised hidden service', async () => {
    await probeOnion(onion, 4222, 'tor:9050');
    expect(createConnection).toHaveBeenCalledWith({
        command: 'connect',
        proxy: { type: 5, host: 'tor', port: 9050 },
        destination: { host: onion, port: 4222 },
        timeout: 5000,
    });
    expect(destroy).toHaveBeenCalledTimes(1);
});

it('repeats a failed attempt on a new circuit', async () => {
    createConnection.mockRejectedValueOnce(new Error('Proxy connection timed out'));
    await probeOnion(onion, 4222, 'tor:9050');
    createConnection.mockRejectedValueOnce(new Error('Proxy connection timed out'));
    await probeOnion(onion, 4222, 'tor:9050');

    expect(createConnection).toHaveBeenCalledTimes(4);
    const retries = [1, 3].map(call => createConnection.mock.calls[call][0] as any);
    expect(retries[0]).toEqual({
        command: 'connect',
        proxy: { type: 5, host: 'tor', port: 9050, userId: expect.any(String), password: expect.any(String) },
        destination: { host: onion, port: 4222 },
        timeout: 20_000,
    });
    // Tor would reuse the circuit if the credentials were the same.
    expect(retries[0].proxy.userId).not.toBe(retries[1].proxy.userId);
    expect(destroy).toHaveBeenCalledTimes(2);
});

it('bounds the first attempt by the timeout given, and the new circuit by its own', async () => {
    createConnection.mockRejectedValueOnce(new Error('Proxy connection timed out'));
    await probeOnion(onion, 4222, 'tor:9050', 2_000);

    expect((createConnection.mock.calls[0][0] as any).timeout).toBe(2_000);
    expect((createConnection.mock.calls[1][0] as any).timeout).toBe(20_000);
});

it('fails when the attempt on a new circuit also fails', async () => {
    createConnection.mockRejectedValueOnce(new Error('Proxy connection timed out'))
        .mockRejectedValueOnce(new Error('Socks5 proxy rejected connection - Failure'));
    await expect(probeOnion(onion, 4222, 'tor:9050')).rejects.toThrow('Socks5 proxy rejected connection');
    expect(createConnection).toHaveBeenCalledTimes(2);
    expect(destroy).not.toHaveBeenCalled();
});

it('rejects malformed hostnames and missing proxies before connecting', async () => {
    await expect(probeOnion('example.org', 4222, 'tor:9050')).rejects.toThrow('invalid Tor v3 hostname');
    await expect(probeOnion(onion, 4222, '')).rejects.toThrow('not configured');
    expect(createConnection).not.toHaveBeenCalled();
});

it.each(['tor', 'tor:0'])('rejects proxy address %s without a usable port before connecting', async proxy => {
    await expect(probeOnion(onion, 4222, proxy)).rejects.toThrow('invalid Tor SOCKS proxy address');
    expect(createConnection).not.toHaveBeenCalled();
});
