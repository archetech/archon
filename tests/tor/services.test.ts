import { execFileSync } from 'child_process';

// docker/tor/services.sh decides which onion services the Tor container
// serves and writes its torrc. It runs under busybox sh in the image; these
// run it under the host's POSIX sh with the resolver stubbed, so the parsing
// and torrc generation are checked without starting Tor.

const ADDRESSES: Record<string, string> = {
    drawbridge: '172.18.0.5',
    'cln-mainnet-node': '172.18.0.9',
};

function run(script: string, env: Record<string, string> = {}): string {
    const resolver = Object.entries(ADDRESSES)
        .map(([host, address]) => `${host}) echo ${address} ;;`)
        .join(' ');
    return execFileSync('sh', ['-c', `
        set -eu
        . docker/tor/services.sh
        resolve() { case "$1" in ${resolver} *) return 0 ;; esac; }
        ${script}
    `], {
        encoding: 'utf-8',
        env: { PATH: process.env.PATH, HS_ROOT: '/hs', DATA_DIR: '/data', ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
}

const services = (env: Record<string, string> = {}) => run('tor_services', env);
const torrc = (env: Record<string, string> = {}) => run('tor_services | resolve_services | write_torrc', env);

describe('tor_services', () => {
    it('serves Drawbridge alone by default', () => {
        expect(services()).toBe('drawbridge drawbridge 4222\n');
    });

    it('accepts the port range limits', () => {
        expect(services({ TOR_SERVICES: 'a:drawbridge:1 b:drawbridge:65535' }))
            .toBe('a drawbridge 1\nb drawbridge 65535\n');
    });

    it('serves every listed entry', () => {
        expect(services({ TOR_SERVICES: 'drawbridge:drawbridge:4222 cln:cln-mainnet-node:9736:tor' }))
            .toBe('drawbridge drawbridge 4222\ncln cln-mainnet-node 9736\n');
    });

    it('serves hybrid entries and leaves out clearnet ones', () => {
        expect(services({ TOR_SERVICES: 'drawbridge:drawbridge:4222 cln:cln-mainnet-node:9736:clearnet' }))
            .toBe('drawbridge drawbridge 4222\n');
        expect(services({ TOR_SERVICES: 'cln:cln-mainnet-node:9736:hybrid' }))
            .toBe('cln cln-mainnet-node 9736\n');
    });

    it('stops serving an entry switched from tor to clearnet', () => {
        const list = (mode: string) => `drawbridge:drawbridge:4222 cln:cln-mainnet-node:9736:${mode}`;

        expect(services({ TOR_SERVICES: list('tor') })).toContain('cln ');
        expect(services({ TOR_SERVICES: list('clearnet') })).not.toContain('cln ');
    });

    it('lets TOR_SERVICE_HOST and TOR_SERVICE_PORT override the drawbridge entry only', () => {
        expect(services({
            TOR_SERVICES: 'drawbridge:drawbridge:4222 cln:cln-mainnet-node:9736',
            TOR_SERVICE_HOST: 'gateway',
            TOR_SERVICE_PORT: '8080',
        })).toBe('drawbridge gateway 8080\ncln cln-mainnet-node 9736\n');
    });

    it.each([
        ['a name with invalid characters', 'Draw_bridge:drawbridge:4222'],
        ['a missing host', 'drawbridge::4222'],
        ['a non-numeric port', 'drawbridge:drawbridge:http'],
        ['port 0', 'drawbridge:drawbridge:0'],
        ['port 65536', 'drawbridge:drawbridge:65536'],
        ['an over-long port', 'drawbridge:drawbridge:000004222'],
        ['a repeated name', 'cln:cln-mainnet-node:9736 cln:cln-mainnet-node:9737'],
        ['a repeated name in clearnet mode', 'cln:cln-mainnet-node:9736 cln:cln-mainnet-node:9737:clearnet'],
        ['an unknown mode', 'cln:cln-mainnet-node:9736:onion'],
    ])('rejects %s', (_case, entry) => {
        expect(() => services({ TOR_SERVICES: entry })).toThrow();
    });
});

describe('write_torrc', () => {
    it('serves Drawbridge at its existing hidden-service directory', () => {
        expect(torrc()).toBe([
            'DataDirectory /data',
            'SocksPort 0.0.0.0:9050',
            'HiddenServiceDir /hs/drawbridge',
            'HiddenServicePort 4222 172.18.0.5:4222',
            '',
        ].join('\n'));
    });

    it('adds a service per resolved target, each with its own directory', () => {
        expect(torrc({ TOR_SERVICES: 'drawbridge:drawbridge:4222 cln:cln-mainnet-node:9736' })).toBe([
            'DataDirectory /data',
            'SocksPort 0.0.0.0:9050',
            'HiddenServiceDir /hs/drawbridge',
            'HiddenServicePort 4222 172.18.0.5:4222',
            'HiddenServiceDir /hs/cln',
            'HiddenServicePort 9736 172.18.0.9:9736',
            '',
        ].join('\n'));
    });

    it('leaves out a target that does not resolve yet', () => {
        expect(torrc({ TOR_SERVICES: 'drawbridge:drawbridge:4222 cln:absent:9736' })).toBe([
            'DataDirectory /data',
            'SocksPort 0.0.0.0:9050',
            'HiddenServiceDir /hs/drawbridge',
            'HiddenServicePort 4222 172.18.0.5:4222',
            '',
        ].join('\n'));
    });

    it('keeps the SOCKS proxy when no target resolves', () => {
        expect(torrc({ TOR_SERVICES: 'drawbridge:absent:4222' }))
            .toBe('DataDirectory /data\nSocksPort 0.0.0.0:9050\n');
    });
});

describe('keep_served', () => {
    const keep = (served: string, now: string) =>
        run(`printf '%s' "$NOW" | keep_served "$SERVED"`, { SERVED: served, NOW: now });

    it('keeps a served service that does not resolve now at its last address', () => {
        expect(keep('cln 9736 172.18.0.9\ndrawbridge 4222 172.18.0.5\n', 'drawbridge 4222 172.18.0.5\n'))
            .toBe('cln 9736 172.18.0.9\ndrawbridge 4222 172.18.0.5\n');
    });

    it('takes the address a service resolves to now', () => {
        expect(keep('cln 9736 172.18.0.9\n', 'cln 9736 172.18.0.4\n')).toBe('cln 9736 172.18.0.4\n');
    });

    it('lists the same services the same way whatever order they resolve in', () => {
        expect(keep('', 'drawbridge 4222 172.18.0.5\ncln 9736 172.18.0.9\n'))
            .toBe(keep('cln 9736 172.18.0.9\n', 'drawbridge 4222 172.18.0.5\n'));
    });

    it('lists nothing when nothing is served or resolves', () => {
        expect(keep('', '')).toBe('');
    });
});

describe('adds_service', () => {
    const adds = (served: string, next: string) =>
        run(`if adds_service "$SERVED" "$NEXT"; then echo restart; else echo reload; fi`, { SERVED: served, NEXT: next }).trim();

    it('restarts Tor when a service is added, including the first', () => {
        expect(adds('', 'drawbridge 4222 172.18.0.5')).toBe('restart');
        expect(adds('drawbridge 4222 172.18.0.5', 'cln 9736 172.18.0.9\ndrawbridge 4222 172.18.0.5')).toBe('restart');
    });

    it('reloads Tor when only an address changes', () => {
        expect(adds('cln 9736 172.18.0.9\ndrawbridge 4222 172.18.0.5', 'cln 9736 172.18.0.4\ndrawbridge 4222 172.18.0.5')).toBe('reload');
    });

    it('does not take one service name for the start of another', () => {
        expect(adds('cln-2 9736 172.18.0.9', 'cln 9736 172.18.0.9')).toBe('restart');
    });
});
