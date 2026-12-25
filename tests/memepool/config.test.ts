import { jest } from '@jest/globals';

// What the Memepool service and the Memeplex indexer read from their
// environment. Each module reads it once, when it is loaded, so each case
// loads it anew.

// The indexer loads a .env file from the working directory. A developer's own
// would otherwise decide what these cases see.
jest.unstable_mockModule('dotenv', () => ({ default: { config: () => ({}) } }));

const saved = { ...process.env };

async function loaded(path: string, env: Record<string, string>) {
    for (const name of Object.keys(process.env)) {
        if (name.startsWith('ARCHON_')) {
            delete process.env[name];
        }
    }
    Object.assign(process.env, env);
    jest.resetModules();

    return (await import(path)).default;
}

afterEach(() => {
    for (const name of Object.keys(process.env)) {
        if (!(name in saved)) {
            delete process.env[name];
        }
    }
    Object.assign(process.env, saved);
});

describe('the Memepool service\'s settings', () => {
    const memepool = (env: Record<string, string> = {}) => loaded('../../services/memepool/src/config.ts', env);

    it('has a default for everything but the passphrase', async () => {
        expect(await memepool()).toStrictEqual({
            gatekeeperURL: 'http://localhost:4224',
            port: 4237,
            bindAddress: '0.0.0.0',
            name: 'memepool',
            publicURL: '',
            walletURL: '',
            featured: [],
            labellers: [],
            feed: '',
            admins: [],
            blocklists: [],
            indexerURL: '',
            lightningURL: '',
            lightningKey: '',
            zapsPerMinute: 60,
            pagesDir: 'public',
            dataDir: 'data',
            passphrase: '',
            registry: 'hyperswarm',
            challengesPerMinute: 60,
            sessionHours: 168,
            sessionDays: 30,
            trustedProxies: 0,
            gatekeeperTimeout: 120,
        });
    });

    it('takes each setting from its variable', async () => {
        expect(await memepool({
            ARCHON_GATEKEEPER_URL: 'http://gatekeeper:4224',
            ARCHON_MEMEPOOL_PORT: '8080',
            ARCHON_BIND_ADDRESS: '127.0.0.1',
            ARCHON_MEMEPOOL_NAME: 'publisher',
            ARCHON_MEMEPOOL_PUBLIC_URL: 'https://node.example/memepool',
            ARCHON_MEMEPOOL_WALLET_URL: 'https://wallet.example',
            ARCHON_MEMEPOOL_FEATURED: 'did:cid:alice',
            ARCHON_MEMEPOOL_LABELLERS: 'did:cid:labeller',
            ARCHON_MEMEPOOL_FEED: 'did:cid:feed',
            ARCHON_MEMEPOOL_ADMINS: 'did:cid:admin',
            ARCHON_MEMEPLEX_BLOCKLISTS: 'did:cid:list',
            ARCHON_MEMEPLEX_INDEXER_URL: 'http://indexer:4233',
            ARCHON_MEMEPOOL_LIGHTNING_URL: 'http://mediator:4235',
            ARCHON_LIGHTNING_INVOICE_API_KEY: 'invoice-key',
            ARCHON_MEMEPOOL_ZAPS_PER_MINUTE: '6',
            ARCHON_MEMEPOOL_PAGES_DIR: '',
            ARCHON_MEMEPOOL_DATA_DIR: '/var/memepool',
            ARCHON_MEMEPOOL_WALLET_PASSPHRASE: 'a passphrase',
            ARCHON_MEMEPOOL_REGISTRY: 'BTC:mainnet',
            ARCHON_MEMEPOOL_CHALLENGES_PER_MINUTE: '5',
            ARCHON_MEMEPOOL_SESSION_HOURS: '1',
            ARCHON_MEMEPOOL_SESSION_DAYS: '2',
            ARCHON_MEMEPOOL_TRUSTED_PROXIES: '2',
            ARCHON_MEMEPOOL_GATEKEEPER_TIMEOUT: '30',
        })).toStrictEqual({
            gatekeeperURL: 'http://gatekeeper:4224',
            port: 8080,
            bindAddress: '127.0.0.1',
            name: 'publisher',
            publicURL: 'https://node.example/memepool',
            walletURL: 'https://wallet.example',
            featured: ['did:cid:alice'],
            labellers: ['did:cid:labeller'],
            feed: 'did:cid:feed',
            admins: ['did:cid:admin'],
            blocklists: ['did:cid:list'],
            indexerURL: 'http://indexer:4233',
            lightningURL: 'http://mediator:4235',
            lightningKey: 'invoice-key',
            zapsPerMinute: 6,
            // Set and empty: the service serves no pages.
            pagesDir: '',
            dataDir: '/var/memepool',
            passphrase: 'a passphrase',
            registry: 'BTC:mainnet',
            challengesPerMinute: 5,
            sessionHours: 1,
            sessionDays: 2,
            trustedProxies: 2,
            gatekeeperTimeout: 30,
        });
    });

    it('finds the node\'s indexer from its profiles, and none on a node that runs none', async () => {
        expect((await memepool({ ARCHON_COMPOSE_PROFILES: 'react-wallet, memeplex ,memepool' })).indexerURL).toBe('http://memeplex-indexer:4233');
        expect((await memepool({ ARCHON_COMPOSE_PROFILES: 'react-wallet,memepool' })).indexerURL).toBe('');
        // A profile whose name only contains the word is another profile.
        expect((await memepool({ ARCHON_COMPOSE_PROFILES: 'memeplex-test' })).indexerURL).toBe('');
        // An address that is given is the one used.
        expect((await memepool({ ARCHON_COMPOSE_PROFILES: 'memeplex', ARCHON_MEMEPLEX_INDEXER_URL: 'http://elsewhere:9' })).indexerURL).toBe('http://elsewhere:9');
    });

    it('finds the node\'s Lightning mediator from its profiles, as it finds the indexer', async () => {
        expect((await memepool({ ARCHON_COMPOSE_PROFILES: 'memepool,lightning' })).lightningURL).toBe('http://lightning-mediator:4235');
        expect((await memepool({ ARCHON_COMPOSE_PROFILES: 'memepool' })).lightningURL).toBe('');
        expect((await memepool({ ARCHON_COMPOSE_PROFILES: 'lightning', ARCHON_MEMEPOOL_LIGHTNING_URL: 'http://elsewhere:9' })).lightningURL).toBe('http://elsewhere:9');
    });

    it('takes an http or an https address for the web wallet, and none where it is unset or empty', async () => {
        expect((await memepool({ ARCHON_MEMEPOOL_WALLET_URL: 'https://wallet.example/open?from=memepool' })).walletURL).toBe('https://wallet.example/open?from=memepool');
        expect((await memepool({ ARCHON_MEMEPOOL_WALLET_URL: 'http://localhost:4228' })).walletURL).toBe('http://localhost:4228');
        expect((await memepool()).walletURL).toBe('');
        expect((await memepool({ ARCHON_MEMEPOOL_WALLET_URL: '' })).walletURL).toBe('');
    });

    it('takes the featured authors as DIDs separated by commas, and none where it is unset or empty', async () => {
        expect((await memepool({ ARCHON_MEMEPOOL_FEATURED: 'did:cid:alice' })).featured).toStrictEqual(['did:cid:alice']);
        expect((await memepool({ ARCHON_MEMEPOOL_FEATURED: ' did:cid:alice ,did:cid:bob,  did:test:carol' })).featured)
            .toStrictEqual(['did:cid:alice', 'did:cid:bob', 'did:test:carol']);
        expect((await memepool()).featured).toStrictEqual([]);
        expect((await memepool({ ARCHON_MEMEPOOL_FEATURED: '' })).featured).toStrictEqual([]);
    });

    it('takes as many featured authors as the indexer\'s timeline does, and refuses one more', async () => {
        const authors = (count: number) => Array.from({ length: count }, (_, at) => `did:cid:author${at}`).join(',');

        expect((await memepool({ ARCHON_MEMEPOOL_FEATURED: authors(1000) })).featured).toHaveLength(1000);
        await expect(memepool({ ARCHON_MEMEPOOL_FEATURED: authors(1001) })).rejects.toThrow('ARCHON_MEMEPOOL_FEATURED names 1001 authors, and the most it may name is 1000');
    });

    it('takes the site\'s labellers as DIDs separated by commas, at most as many as the indexer takes', async () => {
        const dids = (count: number) => Array.from({ length: count }, (_, at) => `did:cid:labeller${at}`).join(',');

        expect((await memepool({ ARCHON_MEMEPOOL_LABELLERS: ' did:cid:one ,did:cid:two' })).labellers).toStrictEqual(['did:cid:one', 'did:cid:two']);
        expect((await memepool({ ARCHON_MEMEPOOL_LABELLERS: '' })).labellers).toStrictEqual([]);
        expect((await memepool({ ARCHON_MEMEPOOL_LABELLERS: dids(1000) })).labellers).toHaveLength(1000);
        await expect(memepool({ ARCHON_MEMEPOOL_LABELLERS: dids(1001) })).rejects.toThrow('ARCHON_MEMEPOOL_LABELLERS names 1001 authors');
        await expect(memepool({ ARCHON_MEMEPOOL_LABELLERS: 'did:cid:one,spam' })).rejects
            .toThrow('ARCHON_MEMEPOOL_LABELLERS must list DIDs separated by commas, and "spam" is not one');
    });

    it('takes the site\'s feed as one DID, and none where it is unset or empty', async () => {
        expect((await memepool({ ARCHON_MEMEPOOL_FEED: ' did:cid:feed ' })).feed).toBe('did:cid:feed');
        expect((await memepool()).feed).toBe('');
        expect((await memepool({ ARCHON_MEMEPOOL_FEED: '' })).feed).toBe('');
        expect((await memepool({ ARCHON_MEMEPOOL_FEED: '  ' })).feed).toBe('');
    });

    it('takes the site\'s admins as DIDs separated by commas, and none where it is unset or empty', async () => {
        expect((await memepool({ ARCHON_MEMEPOOL_ADMINS: ' did:cid:one ,did:cid:two' })).admins).toStrictEqual(['did:cid:one', 'did:cid:two']);
        expect((await memepool()).admins).toStrictEqual([]);
        expect((await memepool({ ARCHON_MEMEPOOL_ADMINS: '' })).admins).toStrictEqual([]);
    });

    it.each([
        ['ARCHON_MEMEPOOL_PORT', '0', /ARCHON_MEMEPOOL_PORT must be a positive integer, not "0"/],
        ['ARCHON_MEMEPOOL_PORT', '80.5', /must be a positive integer/],
        ['ARCHON_MEMEPOOL_SESSION_HOURS', 'a day', /ARCHON_MEMEPOOL_SESSION_HOURS must be a positive integer, not "a day"/],
        ['ARCHON_MEMEPOOL_SESSION_DAYS', '0', /ARCHON_MEMEPOOL_SESSION_DAYS must be a positive integer, not "0"/],
        ['ARCHON_MEMEPOOL_CHALLENGES_PER_MINUTE', '-1', /must be a positive integer/],
        ['ARCHON_MEMEPOOL_GATEKEEPER_TIMEOUT', '0', /must be a positive integer/],
        ['ARCHON_MEMEPOOL_TRUSTED_PROXIES', '-1', /ARCHON_MEMEPOOL_TRUSTED_PROXIES must be a whole number, not "-1"/],
        ['ARCHON_MEMEPOOL_TRUSTED_PROXIES', '1.5', /must be a whole number/],
        // eslint-disable-next-line no-script-url -- an address the service must refuse
        ['ARCHON_MEMEPOOL_WALLET_URL', 'javascript:alert(1)', /ARCHON_MEMEPOOL_WALLET_URL must be an http or https address, not "javascript:alert\(1\)"/],
        ['ARCHON_MEMEPOOL_WALLET_URL', 'archon://x', /must be an http or https address/],
        ['ARCHON_MEMEPOOL_WALLET_URL', 'not a url', /must be an http or https address/],
        ['ARCHON_MEMEPOOL_FEATURED', 'did:cid:alice,alice', /ARCHON_MEMEPOOL_FEATURED must list DIDs separated by commas, and "alice" is not one/],
        ['ARCHON_MEMEPOOL_FEATURED', 'did:cid:alice,,did:cid:bob', /and "" is not one/],
        ['ARCHON_MEMEPOOL_FEATURED', 'did:cid:al ice', /and "did:cid:al ice" is not one/],
        ['ARCHON_MEMEPOOL_FEATURED', 'did:cid:alice, did:cid:bob ,did:cid:alice', /ARCHON_MEMEPOOL_FEATURED names did:cid:alice twice/],
        ['ARCHON_MEMEPOOL_ADMINS', 'did:cid:one,admin', /ARCHON_MEMEPOOL_ADMINS must list DIDs separated by commas, and "admin" is not one/],
        ['ARCHON_MEMEPOOL_ADMINS', 'did:cid:one,did:cid:one', /ARCHON_MEMEPOOL_ADMINS names did:cid:one twice/],
        ['ARCHON_MEMEPOOL_FEED', 'feed', /ARCHON_MEMEPOOL_FEED must be one DID, and "feed" is not one/],
        ['ARCHON_MEMEPOOL_FEED', 'did:cid:one,did:cid:two', /ARCHON_MEMEPOOL_FEED must be one DID, and "did:cid:one,did:cid:two" is not one/],
        ['ARCHON_MEMEPOOL_FEED', 'did:cid:a feed', /and "did:cid:a feed" is not one/],
    ])('does not load with %s set to %s', async (name, value, message) => {
        await expect(memepool({ [name]: value })).rejects.toThrow(message);
    });

    it('reads the block lists as group DIDs separated by commas, and refuses an entry that is not a DID', async () => {
        expect((await memepool({ ARCHON_MEMEPLEX_BLOCKLISTS: ' did:cid:one, ,did:cid:two,did:cid:one' })).blocklists).toStrictEqual(['did:cid:one', 'did:cid:two']);
        expect((await memepool({ ARCHON_MEMEPLEX_BLOCKLISTS: '' })).blocklists).toStrictEqual([]);
        await expect(memepool({ ARCHON_MEMEPLEX_BLOCKLISTS: 'did:cid:one,spam' })).rejects
            .toThrow('ARCHON_MEMEPLEX_BLOCKLISTS must list group DIDs separated by commas, and "spam" is not one');
    });

    it('trusts no proxy when told so with a zero', async () => {
        expect((await memepool({ ARCHON_MEMEPOOL_TRUSTED_PROXIES: '0' })).trustedProxies).toBe(0);
    });
});

describe('the Memeplex indexer\'s settings', () => {
    const indexer = (env: Record<string, string> = {}) => loaded('../../services/memeplex-indexer/src/config.ts', env);

    it('has a default for each', async () => {
        expect(await indexer()).toStrictEqual({
            gatekeeperURL: 'http://localhost:4224', port: 4233, bindAddress: '0.0.0.0', pollInterval: 5, gatekeeperTimeout: 120, blocklists: [],
        });
    });

    it('takes each setting from its variable', async () => {
        expect(await indexer({
            ARCHON_GATEKEEPER_URL: 'http://gatekeeper:4224',
            ARCHON_MEMEPLEX_INDEXER_PORT: '9000',
            ARCHON_BIND_ADDRESS: '127.0.0.1',
            ARCHON_MEMEPLEX_INDEXER_POLL_INTERVAL: '1',
            ARCHON_MEMEPLEX_INDEXER_GATEKEEPER_TIMEOUT: '10',
            ARCHON_MEMEPLEX_BLOCKLISTS: 'did:cid:one,did:cid:two',
        })).toStrictEqual({
            gatekeeperURL: 'http://gatekeeper:4224', port: 9000, bindAddress: '127.0.0.1', pollInterval: 1, gatekeeperTimeout: 10,
            blocklists: ['did:cid:one', 'did:cid:two'],
        });
    });

    it.each([
        ['ARCHON_MEMEPLEX_INDEXER_PORT', 'http'],
        ['ARCHON_MEMEPLEX_INDEXER_POLL_INTERVAL', '0'],
        ['ARCHON_MEMEPLEX_INDEXER_GATEKEEPER_TIMEOUT', '-5'],
    ])('does not load with %s set to %s', async (name, value) => {
        await expect(indexer({ [name]: value })).rejects.toThrow(`${name} must be a positive integer, not "${value}"`);
    });
});
