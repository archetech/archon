import dotenv from 'dotenv';

import { UPSTREAMS, upstreamURL } from './upstreams.js';

dotenv.config();

// parseInt yields NaN for a malformed value. NaN reaches the limiter's Lua as a
// nil, the comparison there throws, and the middleware's fail-open path then
// lets everything through -- a security setting switched off by a typo while
// still looking configured. A zero or negative window is just as bad: the
// window key expires immediately, so nothing is ever counted.
function positiveInt(name: string, value: string | undefined, fallback: number): number {
    if (value === undefined || value === '') {
        return fallback;
    }

    const parsed = Number(value);

    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        throw new Error(`${name} must be a positive integer, got "${value}"`);
    }

    return parsed;
}

const config = {
    port: process.env.ARCHON_DRAWBRIDGE_PORT ? parseInt(process.env.ARCHON_DRAWBRIDGE_PORT) : 4222,
    bindAddress: process.env.ARCHON_BIND_ADDRESS || '0.0.0.0',
    gatekeeperURL: process.env.ARCHON_GATEKEEPER_URL || 'http://localhost:4224',
    // Optional services; see upstreams.ts for how an empty URL is resolved.
    heraldURL: upstreamURL(UPSTREAMS.herald),
    lightningMediatorURL: upstreamURL(UPSTREAMS.lightningMediator),
    explorerURL: upstreamURL(UPSTREAMS.explorer),
    didcommURL: upstreamURL(UPSTREAMS.didcomm),
    cashuMintURL: upstreamURL(UPSTREAMS.cashuMint),
    // The backend the node mint was initialized with
    // (ARCHON_CASHU_MINT_BACKEND). Drawbridge accepts Cashu payment only from
    // a cln mint: a fakewallet mint issues tokens without being paid.
    cashuMintBackend: process.env.ARCHON_CASHU_MINT_BACKEND || '',
    memeplexIndexerURL: upstreamURL(UPSTREAMS.memeplexIndexer),
    memepoolURL: upstreamURL(UPSTREAMS.memepool),
    // Public base URL this node is reachable at (clearnet host or Tor onion).
    // Used to advertise the DIDComm relay endpoint (`<publicHost>/didcomm`).
    publicHost: process.env.ARCHON_DRAWBRIDGE_PUBLIC_HOST || '',
    // When publicHost is unset, the DIDComm endpoint falls back to the Tor onion
    // fronting this Drawbridge, read from this shared hidden-service hostname file.
    torHostnameFile: process.env.ARCHON_DRAWBRIDGE_TOR_HOSTNAME_FILE || '/data/tor/hostname',
    torProxy: process.env.ARCHON_DRAWBRIDGE_TOR_PROXY ?? 'tor:9050',
    adminApiKey: process.env.ARCHON_ADMIN_API_KEY || '',
    // Reverse proxies whose X-Forwarded-For names the client; see trust-proxy.ts.
    trustProxy: process.env.ARCHON_DRAWBRIDGE_TRUST_PROXY?.trim() || null,
    // The node's Keymaster, which redeems Cashu payments (#1596) into the
    // identity ARCHON_NODE_ID. Its admin key is given explicitly rather than
    // taken from ARCHON_ADMIN_API_KEY, so the local secret is never sent to a
    // configured URL by default. Cashu payment is offered only when all three
    // are set, the node has a public https mint, and that mint's backend is
    // cln (see cashuMintBackend).
    keymasterURL: process.env.ARCHON_DRAWBRIDGE_KEYMASTER_URL || '',
    keymasterAdminKey: process.env.ARCHON_DRAWBRIDGE_KEYMASTER_ADMIN_KEY || '',
    nodeId: process.env.ARCHON_NODE_ID || '',

    // L402
    l402Enabled: process.env.ARCHON_DRAWBRIDGE_L402_ENABLED === 'true',
    // Subscription-auth stub (#121) bypasses L402 payment verification for any
    // request carrying X-Subscription-DID. Keep disabled until #121 implements
    // real credential verification.
    subscriptionsEnabled: process.env.ARCHON_DRAWBRIDGE_SUBSCRIPTIONS_ENABLED === 'true',
    macaroonSecret: process.env.ARCHON_DRAWBRIDGE_MACAROON_SECRET || '',
    defaultPriceSats: process.env.ARCHON_DRAWBRIDGE_DEFAULT_PRICE_SATS ? parseInt(process.env.ARCHON_DRAWBRIDGE_DEFAULT_PRICE_SATS) : 10,
    invoiceExpiry: process.env.ARCHON_DRAWBRIDGE_INVOICE_EXPIRY ? parseInt(process.env.ARCHON_DRAWBRIDGE_INVOICE_EXPIRY) : 3600,

    // Rate limiting
    rateLimitMax: positiveInt('ARCHON_DRAWBRIDGE_RATE_LIMIT_MAX', process.env.ARCHON_DRAWBRIDGE_RATE_LIMIT_MAX, 100),
    // Public DIDComm passthrough, limited separately from the paid path because
    // the traffic is unauthenticated. Reads (challenge/fetch/remove) are chatty
    // and cheap -- one poll is four requests -- so their ceiling is a request
    // count generous enough for an active wallet. Deposits are budgeted in
    // BYTES instead: a request ceiling loose enough for normal traffic still
    // allows a couple of dozen max-size envelopes, which is all it takes to
    // fill the relay's storage cap.
    didcommReadPerSource: positiveInt('ARCHON_DRAWBRIDGE_DIDCOMM_READ_PER_SOURCE',
        process.env.ARCHON_DRAWBRIDGE_DIDCOMM_READ_PER_SOURCE, 300),
    didcommReadGlobal: positiveInt('ARCHON_DRAWBRIDGE_DIDCOMM_READ_GLOBAL',
        process.env.ARCHON_DRAWBRIDGE_DIDCOMM_READ_GLOBAL, 3000),
    didcommDepositPerSourceBytes: positiveInt('ARCHON_DRAWBRIDGE_DIDCOMM_DEPOSIT_PER_SOURCE_BYTES',
        process.env.ARCHON_DRAWBRIDGE_DIDCOMM_DEPOSIT_PER_SOURCE_BYTES, 16 * 1024 * 1024),
    didcommDepositGlobalBytes: positiveInt('ARCHON_DRAWBRIDGE_DIDCOMM_DEPOSIT_GLOBAL_BYTES',
        process.env.ARCHON_DRAWBRIDGE_DIDCOMM_DEPOSIT_GLOBAL_BYTES, 64 * 1024 * 1024),
    didcommRateLimitWindow: positiveInt('ARCHON_DRAWBRIDGE_DIDCOMM_RATE_LIMIT_WINDOW',
        process.env.ARCHON_DRAWBRIDGE_DIDCOMM_RATE_LIMIT_WINDOW, 60),
    // The other public passthroughs -- Herald (/names, /.well-known), the
    // explorer, and conformant DID resolution -- are unauthenticated for the
    // same reason and need the same bound. They are split into three buckets
    // rather than one because their traffic shapes do not mix: an explorer page
    // load is dozens of asset requests and would swamp a budget shared with DID
    // resolution, and a name claim is rare but makes Herald issue a credential
    // and take a name out of a global namespace, so it is worth far less
    // headroom than a read.
    publicReadPerSource: positiveInt('ARCHON_DRAWBRIDGE_PUBLIC_READ_PER_SOURCE',
        process.env.ARCHON_DRAWBRIDGE_PUBLIC_READ_PER_SOURCE, 120),
    publicReadGlobal: positiveInt('ARCHON_DRAWBRIDGE_PUBLIC_READ_GLOBAL',
        process.env.ARCHON_DRAWBRIDGE_PUBLIC_READ_GLOBAL, 1200),
    explorerReadPerSource: positiveInt('ARCHON_DRAWBRIDGE_EXPLORER_READ_PER_SOURCE',
        process.env.ARCHON_DRAWBRIDGE_EXPLORER_READ_PER_SOURCE, 600),
    explorerReadGlobal: positiveInt('ARCHON_DRAWBRIDGE_EXPLORER_READ_GLOBAL',
        process.env.ARCHON_DRAWBRIDGE_EXPLORER_READ_GLOBAL, 6000),
    // A page of a Memeplex client is many reads of the index: a timeline, then
    // a thread, ratings and tags for what it shows.
    memeplexReadPerSource: positiveInt('ARCHON_DRAWBRIDGE_MEMEPLEX_READ_PER_SOURCE',
        process.env.ARCHON_DRAWBRIDGE_MEMEPLEX_READ_PER_SOURCE, 1200),
    memeplexReadGlobal: positiveInt('ARCHON_DRAWBRIDGE_MEMEPLEX_READ_GLOBAL',
        process.env.ARCHON_DRAWBRIDGE_MEMEPLEX_READ_GLOBAL, 30000),
    // Memepool's API reads are everything a signed-in reader sees: timelines,
    // threads and the cards in them, read through the reader's feed. Its page
    // addresses (`/p/<did>` and the like) have a bucket of their own, so that a
    // page still loads when its cards have spent the API's; the files the
    // service sends from disk are not counted. Each global bucket is a backstop
    // for many readers at once, and alone bounds requests from a source that
    // does not identify a client. Its writes are sign-ins and what a user
    // publishes, each an operation on the node.
    memepoolPagePerSource: positiveInt('ARCHON_DRAWBRIDGE_MEMEPOOL_PAGE_PER_SOURCE',
        process.env.ARCHON_DRAWBRIDGE_MEMEPOOL_PAGE_PER_SOURCE, 300),
    memepoolPageGlobal: positiveInt('ARCHON_DRAWBRIDGE_MEMEPOOL_PAGE_GLOBAL',
        process.env.ARCHON_DRAWBRIDGE_MEMEPOOL_PAGE_GLOBAL, 30000),
    memepoolReadPerSource: positiveInt('ARCHON_DRAWBRIDGE_MEMEPOOL_READ_PER_SOURCE',
        process.env.ARCHON_DRAWBRIDGE_MEMEPOOL_READ_PER_SOURCE, 1200),
    memepoolReadGlobal: positiveInt('ARCHON_DRAWBRIDGE_MEMEPOOL_READ_GLOBAL',
        process.env.ARCHON_DRAWBRIDGE_MEMEPOOL_READ_GLOBAL, 30000),
    memepoolWritePerSource: positiveInt('ARCHON_DRAWBRIDGE_MEMEPOOL_WRITE_PER_SOURCE',
        process.env.ARCHON_DRAWBRIDGE_MEMEPOOL_WRITE_PER_SOURCE, 30),
    memepoolWriteGlobal: positiveInt('ARCHON_DRAWBRIDGE_MEMEPOOL_WRITE_GLOBAL',
        process.env.ARCHON_DRAWBRIDGE_MEMEPOOL_WRITE_GLOBAL, 600),
    nameWritePerSource: positiveInt('ARCHON_DRAWBRIDGE_NAME_WRITE_PER_SOURCE',
        process.env.ARCHON_DRAWBRIDGE_NAME_WRITE_PER_SOURCE, 10),
    nameWriteGlobal: positiveInt('ARCHON_DRAWBRIDGE_NAME_WRITE_GLOBAL',
        process.env.ARCHON_DRAWBRIDGE_NAME_WRITE_GLOBAL, 60),
    poppyAuthPerSource: positiveInt('ARCHON_DRAWBRIDGE_POPPY_AUTH_PER_SOURCE',
        process.env.ARCHON_DRAWBRIDGE_POPPY_AUTH_PER_SOURCE, 120),
    poppyAuthGlobal: positiveInt('ARCHON_DRAWBRIDGE_POPPY_AUTH_GLOBAL',
        process.env.ARCHON_DRAWBRIDGE_POPPY_AUTH_GLOBAL, 1200),
    // /api/v1/lightning. Wallets reach it from browsers with no other
    // credential, and its writes create LNbits wallets and publish invoice keys.
    lightningPerSource: positiveInt('ARCHON_DRAWBRIDGE_LIGHTNING_PER_SOURCE',
        process.env.ARCHON_DRAWBRIDGE_LIGHTNING_PER_SOURCE, 120),
    lightningGlobal: positiveInt('ARCHON_DRAWBRIDGE_LIGHTNING_GLOBAL',
        process.env.ARCHON_DRAWBRIDGE_LIGHTNING_GLOBAL, 1200),
    publicRateLimitWindow: positiveInt('ARCHON_DRAWBRIDGE_PUBLIC_RATE_LIMIT_WINDOW',
        process.env.ARCHON_DRAWBRIDGE_PUBLIC_RATE_LIMIT_WINDOW, 60),
    // The Cashu mint's API is public too, for outside wallets as well as this
    // node's Keymaster. A server-side Keymaster reaches it over the Compose
    // network, so its traffic falls in the global bucket; requests carrying
    // the admin key are not limited.
    cashuPerSource: positiveInt('ARCHON_DRAWBRIDGE_CASHU_PER_SOURCE',
        process.env.ARCHON_DRAWBRIDGE_CASHU_PER_SOURCE, 120),
    cashuGlobal: positiveInt('ARCHON_DRAWBRIDGE_CASHU_GLOBAL',
        process.env.ARCHON_DRAWBRIDGE_CASHU_GLOBAL, 1200),
    cashuRateLimitWindow: positiveInt('ARCHON_DRAWBRIDGE_CASHU_RATE_LIMIT_WINDOW',
        process.env.ARCHON_DRAWBRIDGE_CASHU_RATE_LIMIT_WINDOW, 60),
    rateLimitWindow: positiveInt('ARCHON_DRAWBRIDGE_RATE_LIMIT_WINDOW', process.env.ARCHON_DRAWBRIDGE_RATE_LIMIT_WINDOW, 60),

    // Redis
    redisUrl: process.env.ARCHON_REDIS_URL || 'redis://localhost:6379',
};

export default config;
