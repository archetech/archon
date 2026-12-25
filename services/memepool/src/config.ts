import { blocklistSetting } from '@didcid/memeplex';
import { isDid } from './api.js';

function positiveInt(name: string, value: string | undefined, fallback: number): number {
    if (!value) return fallback;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error(`${name} must be a positive integer, not "${value}"`);
    }
    return parsed;
}

function nonNegativeInt(name: string, value: string | undefined, fallback: number): number {
    if (!value) return fallback;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 0) {
        throw new Error(`${name} must be a whole number, not "${value}"`);
    }
    return parsed;
}

function webAddress(name: string, value: string | undefined): string {
    if (!value) return '';
    let protocol = '';
    try {
        protocol = new URL(value).protocol;
    }
    catch {
        // Not an address at all.
    }
    if (protocol !== 'http:' && protocol !== 'https:') {
        throw new Error(`${name} must be an http or https address, not "${value}"`);
    }
    return value;
}

// The most authors the Memeplex indexer's timeline is asked for at once
// (`MAX_AUTHORS` in services/memeplex-indexer/src/api.ts).
const TIMELINE_AUTHORS = 1000;

function authors(name: string, value: string | undefined): string[] {
    if (!value?.trim()) return [];
    const listed = value.split(',').map(each => each.trim());

    for (const [at, did] of listed.entries()) {
        if (!isDid(did)) {
            throw new Error(`${name} must list DIDs separated by commas, and "${did}" is not one`);
        }
        if (listed.indexOf(did) !== at) {
            throw new Error(`${name} names ${did} twice`);
        }
    }
    if (listed.length > TIMELINE_AUTHORS) {
        throw new Error(`${name} names ${listed.length} authors, and the most it may name is ${TIMELINE_AUTHORS}`);
    }
    return listed;
}

function oneDid(name: string, value: string | undefined): string {
    const did = value?.trim() ?? '';

    if (did && !isDid(did)) {
        throw new Error(`${name} must be one DID, and "${did}" is not one`);
    }
    return did;
}

const env = process.env;

const config = {
    gatekeeperURL: env.ARCHON_GATEKEEPER_URL || 'http://localhost:4224',
    port: positiveInt('ARCHON_MEMEPOOL_PORT', env.ARCHON_MEMEPOOL_PORT, 4237),
    bindAddress: env.ARCHON_BIND_ADDRESS || '0.0.0.0',
    // The name of the service's identity in its wallet, and the name it gives
    // itself in a grant request.
    name: env.ARCHON_MEMEPOOL_NAME || 'memepool',
    // The address users reach the service at, such as `https://node/memepool`.
    // With it, a challenge names the service's callback and a wallet sends its
    // answer there.
    publicURL: env.ARCHON_MEMEPOOL_PUBLIC_URL || '',
    // The web wallet the site sends its users to, which the pages link to.
    // Empty, the pages name no wallet.
    walletURL: webAddress('ARCHON_MEMEPOOL_WALLET_URL', env.ARCHON_MEMEPOOL_WALLET_URL),
    // The authors whose posts the landing page shows: the site's front page,
    // which is its operator's to choose. Empty, it shows none.
    featured: authors('ARCHON_MEMEPOOL_FEATURED', env.ARCHON_MEMEPOOL_FEATURED),
    // The site's default labellers, whose word tags the pages show as labels
    // and whose spam and nsfw labels collapse a publication. Empty, none.
    labellers: authors('ARCHON_MEMEPOOL_LABELLERS', env.ARCHON_MEMEPOOL_LABELLERS),
    // The site's default feed: a published feed whose timeline the landing
    // page shows, which a visitor reads through, and which a new user's first
    // feed includes. When it is set, the pages use it in place of the featured
    // authors and the site's labellers. Empty, none.
    feed: oneDid('ARCHON_MEMEPOOL_FEED', env.ARCHON_MEMEPOOL_FEED),
    // The DIDs of the site's admins, who sign in like any user and are shown
    // the admin page. Empty, the site has no admins.
    admins: authors('ARCHON_MEMEPOOL_ADMINS', env.ARCHON_MEMEPOOL_ADMINS),
    // Group DIDs whose members the service does not publish for or serve:
    // block lists, as the indexer applies them. Empty means none.
    blocklists: blocklistSetting(env.ARCHON_MEMEPLEX_BLOCKLISTS),
    // The node's Memeplex indexer, which says what a publication is for the
    // page at its address. Empty, such a page says nothing of itself.
    // Under Compose it is the indexer's container where the node runs one,
    // which ARCHON_COMPOSE_PROFILES says, as Drawbridge finds it.
    indexerURL: env.ARCHON_MEMEPLEX_INDEXER_URL
        || ((env.ARCHON_COMPOSE_PROFILES ?? '').split(',').map(profile => profile.trim()).includes('memeplex') ? 'http://memeplex-indexer:4233' : ''),
    // The node's Lightning mediator, which fetches the invoice a reader pays to
    // zap an author, and the key that lets the service ask it for one. The
    // mediator is found as the indexer is; without the key the site offers no
    // zaps.
    lightningURL: env.ARCHON_MEMEPOOL_LIGHTNING_URL
        || ((env.ARCHON_COMPOSE_PROFILES ?? '').split(',').map(profile => profile.trim()).includes('lightning') ? 'http://lightning-mediator:4235' : ''),
    lightningKey: env.ARCHON_LIGHTNING_INVOICE_API_KEY || '',
    zapsPerMinute: positiveInt('ARCHON_MEMEPOOL_ZAPS_PER_MINUTE', env.ARCHON_MEMEPOOL_ZAPS_PER_MINUTE, 60),
    // The built pages, served beside the API. Empty serves none.
    pagesDir: env.ARCHON_MEMEPOOL_PAGES_DIR ?? 'public',
    // Where the wallet that holds the service's key is kept.
    dataDir: env.ARCHON_MEMEPOOL_DATA_DIR || 'data',
    // The passphrase that encrypts that wallet. Required.
    passphrase: env.ARCHON_MEMEPOOL_WALLET_PASSPHRASE || '',
    // The registry the service's own identity is created on. Not `local`.
    registry: env.ARCHON_MEMEPOOL_REGISTRY || 'hyperswarm',
    challengesPerMinute: positiveInt('ARCHON_MEMEPOOL_CHALLENGES_PER_MINUTE', env.ARCHON_MEMEPOOL_CHALLENGES_PER_MINUTE, 60),
    // Hours a session lasts unused. Use moves its end on.
    sessionHours: positiveInt('ARCHON_MEMEPOOL_SESSION_HOURS', env.ARCHON_MEMEPOOL_SESSION_HOURS, 168),
    // Days a session lasts at most, however much it is used.
    sessionDays: positiveInt('ARCHON_MEMEPOOL_SESSION_DAYS', env.ARCHON_MEMEPOOL_SESSION_DAYS, 30),
    // How many proxies stand between the service and its users. With one or
    // more, the service takes a request as secure when the last of them says
    // it arrived over HTTPS, and marks its cookies for HTTPS only.
    trustedProxies: nonNegativeInt('ARCHON_MEMEPOOL_TRUSTED_PROXIES', env.ARCHON_MEMEPOOL_TRUSTED_PROXIES, 0),
    // Seconds a request to the Gatekeeper may take.
    gatekeeperTimeout: positiveInt('ARCHON_MEMEPOOL_GATEKEEPER_TIMEOUT', env.ARCHON_MEMEPOOL_GATEKEEPER_TIMEOUT, 120),
};

export default config;
