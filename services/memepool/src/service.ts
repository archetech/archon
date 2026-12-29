import { existsSync } from 'fs';
import type { Server } from 'http';

import CipherNode from '@didcid/cipher/node';
import GatekeeperClient from '@didcid/clients/gatekeeper';
import { WalletNotFoundError } from '@didcid/common/errors';
import { fetchPublicHttps } from '@didcid/common/net';
import Keymaster from '@didcid/keymaster';
import { siteAddress } from '@didcid/keymaster/grant';
import WalletJson from '@didcid/keymaster/wallet/json';
import { Blocklists, PERMITTED_REGISTRIES } from '@didcid/memeplex';
import { IndexerClient, MemeplexClient } from '@didcid/memeplex/client';
import { createMemepoolApp, EMBEDDED, imageFile, servesAvatar } from './api.js';
import { FilePreferences } from './registries.js';
import { FileSessionStore } from './sessions.js';
import type { InvoiceSource } from './api.js';

export interface MemepoolSettings {
    gatekeeperURL: string;
    port: number;
    bindAddress: string;
    name: string;
    publicURL: string;
    walletURL?: string;
    featured?: string[];
    labellers?: string[];
    feed?: string;
    // Group DIDs whose members the service does not publish for or serve.
    blocklists?: string[];
    // The DIDs of the site's admins, who are shown the admin page.
    admins?: string[];
    indexerURL?: string;
    // The node's Lightning mediator and the key that lets the service ask it
    // for an invoice. Without both the site offers no zaps.
    lightningURL?: string;
    lightningKey?: string;
    zapsPerMinute?: number;
    pagesDir: string;
    dataDir: string;
    passphrase: string;
    registry: string;
    challengesPerMinute: number;
    sessionHours: number;
    sessionDays: number;
    trustedProxies: number;
    gatekeeperTimeout: number;
}

// Starts the service: reaches the Gatekeeper, opens the wallet that holds the
// service's key (making the wallet and the identity on a first start), and
// listens. Resolves once it is listening.
// The most the service reads of a domain's answer about a name, or of a site's
// answer about its DID, in bytes. Each is a DID and little else.
const NAME_ANSWER_LIMIT = 16_384;

// The JSON a host a stranger chose answers at `url`, or nothing. The request
// reaches no address inside this network, ends when `signal` says to, and its
// answer is read no further than the limit, so a host that never finishes
// answering is not waited on or held in memory.
async function askHost(url: string, signal: AbortSignal, fetcher: typeof fetchPublicHttps): Promise<unknown> {
    try {
        const response = await fetcher(url, { signal });

        if (!response.ok || !response.body) {
            await response.body?.cancel();
            return undefined;
        }

        const parts: Uint8Array[] = [];
        let read = 0;
        const reader = response.body.getReader();
        const stop = () => { void reader.cancel().catch(() => undefined); };

        signal.addEventListener('abort', stop, { once: true });
        try {
            for (;;) {
                const { done, value } = await reader.read();

                if (done) {
                    break;
                }
                read += value.length;
                if (read > NAME_ANSWER_LIMIT || signal.aborted) {
                    await reader.cancel();
                    return undefined;
                }
                parts.push(value);
            }
        }
        finally {
            signal.removeEventListener('abort', stop);
        }

        return signal.aborted ? undefined : JSON.parse(Buffer.concat(parts).toString('utf8'));
    }
    catch {
        return undefined;
    }
}

// The DID an address's domain says the address belongs to, or nothing when it
// says none. A domain gives out its names at `/.well-known/names/<name>`, which
// is where Keymaster asks as well.
export async function addressOwner(address: string, signal: AbortSignal, fetcher: typeof fetchPublicHttps = fetchPublicHttps): Promise<string | null> {
    const [name, domain, ...more] = address.split('@');

    if (!name || !domain || more.length > 0) {
        return null;
    }

    const answer = await askHost(`https://${domain}/.well-known/names/${encodeURIComponent(name)}`, signal, fetcher) as { did?: unknown } | null | undefined;

    return typeof answer?.did === 'string' ? answer.did : null;
}

// The DID the Memepool at a site's address says it is, at `GET /api/v1/config`
// under that address, or nothing. A site address is where its pages are
// served, so its API is under it. An address with a query or a fragment names
// no place the API is under, and is not asked.
export async function siteDid(site: string, signal: AbortSignal, fetcher: typeof fetchPublicHttps = fetchPublicHttps): Promise<string | null> {
    if (!site.startsWith('https://') || /[?#]/.test(site)) {
        return null;
    }

    const answer = await askHost(`${site.replace(/\/+$/, '')}/api/v1/config`, signal, fetcher) as { did?: unknown } | null | undefined;

    return typeof answer?.did === 'string' ? answer.did : null;
}

// Milliseconds the Lightning mediator is given to answer for an invoice. It
// gives up on the author's endpoint after 30 seconds.
const INVOICE_WAIT = 40_000;

// Asks the node's Lightning mediator for an invoice from the Lightning service
// a DID publishes, which the mediator fetches and does not pay.
export function mediatorInvoices(url: string, key: string, fetcher: typeof fetch = fetch): InvoiceSource {
    const endpoint = `${url.replace(/\/+$/, '')}/api/v1/lightning/recipient-invoice`;

    return {
        invoice: async (did, amount, memo) => {
            const response = await fetcher(endpoint, {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-archon-invoice-key': key },
                body: JSON.stringify({ did, amount, memo }),
                signal: AbortSignal.timeout(INVOICE_WAIT),
            });
            const answer = await response.json().catch(() => undefined) as { paymentRequest?: unknown; error?: unknown } | undefined;

            if (!response.ok || typeof answer?.paymentRequest !== 'string') {
                throw new Error(typeof answer?.error === 'string' ? answer.error : `the Lightning mediator answered ${response.status}`);
            }
            return answer.paymentRequest;
        },
    };
}

// Milliseconds the indexer is given to say what a publication is.
const INDEXER_WAIT = 3000;
// Milliseconds the indexer is given to answer a read through a feed, whose
// lists can name thousands of authors.
const FEED_READ_WAIT = 10_000;

// Milliseconds between reads of the block lists.
export const BLOCKLIST_REFRESH = 60_000;

// States the service's public address on its DID document as its site, so
// that a wallet can show where a grant to this service leads, or removes the
// entry when the service has no public address it can state. Keymaster writes
// nothing when the document already says the same. A write that fails is
// logged and the service starts all the same: the address is a convenience for
// whoever reads it, and the service works without it.
async function stateSite(keymaster: Keymaster, publicURL: string, log: Pick<Console, 'log' | 'warn'>): Promise<void> {
    const site = publicURL ? siteAddress(publicURL) : undefined;

    if (publicURL && !site) {
        log.warn(`Memepool: ARCHON_MEMEPOOL_PUBLIC_URL ${publicURL} is not an https address with a host name, so the service's DID states no site`);
    }

    try {
        const ok = site ? await keymaster.publishSite(site) : await keymaster.unpublishSite();

        if (!ok) {
            log.warn(`Memepool: the node did not accept the update of the service's site`);
        }
    }
    catch (error) {
        log.warn(`Memepool: the service's site could not be written: ${error instanceof Error ? error.message : String(error)}`);
    }
}

export async function startMemepool(
    settings: MemepoolSettings,
    version: { version: string; commit: string },
    log: Pick<Console, 'log' | 'warn'> = console,
): Promise<{ server: Server; did: string }> {
    if (!settings.passphrase) {
        throw new Error('ARCHON_MEMEPOOL_WALLET_PASSPHRASE is not set');
    }

    // Nothing made on `local` leaves the node, and Keymaster makes everything
    // a local identity creates there: such a service could publish on no
    // grant's registry. It is refused before a wallet or an identity is made.
    if (settings.registry === 'local') {
        throw new Error('ARCHON_MEMEPOOL_REGISTRY cannot be local: Memepool publishes on the registries of its users\' grants, and a local identity can publish only on local');
    }

    const gatekeeper = new GatekeeperClient();

    await gatekeeper.connect({
        url: settings.gatekeeperURL,
        waitUntilReady: true,
        intervalSeconds: 5,
        chatty: log === console,
        timeoutMs: settings.gatekeeperTimeout * 1000,
    });

    // The service's key is in a wallet of its own. Every grant a user has made
    // names the DID in it, so a wallet made afresh is a client nobody has
    // granted: that is said aloud, since on any start but the first it means
    // the data directory was lost.
    const keymaster = new Keymaster({
        gatekeeper,
        wallet: new WalletJson('wallet.json', settings.dataDir),
        cipher: new CipherNode(),
        passphrase: settings.passphrase,
    });

    try {
        await keymaster.loadWallet();
    }
    catch (error) {
        if (!(error instanceof WalletNotFoundError)) {
            throw error;
        }
        log.warn(`Memepool: no wallet at ${settings.dataDir}/wallet.json, creating one. If this service has run before, its data directory is missing and users will have to grant it again.`);
        await keymaster.newWallet();
    }

    if (!(await keymaster.listIds()).includes(settings.name)) {
        log.log(`Creating the identity ${settings.name} on ${settings.registry}`);
        await keymaster.createId(settings.name, { registry: settings.registry });
    }
    // Challenges are made, and their answers read, as the current identity.
    await keymaster.setCurrentId(settings.name);

    const client = new MemeplexClient({ keymaster, gatekeeper, identity: settings.name });
    // What the service can publish on: the permitted registries its node has,
    // which the service asks the node for whenever it needs to know.
    const supported = await gatekeeper.listRegistries();

    log.log(`Memepool can publish on ${PERMITTED_REGISTRIES.filter(registry => supported.includes(registry)).join(', ') || 'no permitted registry'}`);
    const did = await client.did();

    log.log(`Memepool is ${did}`);

    // The identity may be one the wallet already held.
    const own = await keymaster.resolveDID(did);

    if (own.didDocumentRegistration?.registry === 'local') {
        throw new Error(`Memepool's identity ${settings.name} is registered on local, so nothing it publishes can be on a grant's registry. Give the service a wallet whose identity is on another registry.`);
    }

    await stateSite(keymaster, settings.publicURL, log);

    // The registry the site's admin prefers for each kind of object, which the
    // admin page changes.
    const preferences = new FilePreferences(settings.dataDir);

    await preferences.load();

    // Users' sessions, kept in the data directory so that a restart or a new
    // container signs nobody out.
    const sessions = new FileSessionStore(settings.dataDir);

    await sessions.load();

    // The block lists are read before the service listens, and again every
    // minute. A list that cannot be read blocks nothing until it can.
    const blocklists = new Blocklists({
        lists: settings.blocklists ?? [],
        read: async list => (await gatekeeper.resolveDID(list)).didDocumentData,
        log: message => log.log(`Memepool: ${message}`),
    });

    await blocklists.read();

    // Zaps need a Lightning mediator's invoice route, which only a node's own
    // mediator offers: a remote node's Drawbridge does not pass it on.
    if (!settings.lightningURL || !settings.lightningKey) {
        log.log(`Memepool: zaps are off, because ${settings.lightningURL ? 'ARCHON_LIGHTNING_INVOICE_API_KEY is not set' : 'the service has no Lightning mediator (ARCHON_MEMEPOOL_LIGHTNING_URL, or the lightning profile on a node)'}`);
    }

    // The page at an address is not kept waiting on what it says of itself:
    // an indexer that does not answer leaves the page as it is.
    const indexer = settings.indexerURL
        ? new IndexerClient(settings.indexerURL, (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(INDEXER_WAIT) }))
        : undefined;
    const app = createMemepoolApp({
        client,
        keymaster,
        name: settings.name,
        publicURL: settings.publicURL || undefined,
        walletURL: settings.walletURL || undefined,
        featured: settings.featured,
        labellers: settings.labellers,
        feed: settings.feed || undefined,
        pagesDir: settings.pagesDir && existsSync(settings.pagesDir) ? settings.pagesDir : undefined,
        registries: () => gatekeeper.listRegistries(),
        // The node's IPFS pins what is added to it. What another client
        // stored is read with the node's download limit.
        content: { add: text => gatekeeper.addText(text), text: cid => gatekeeper.getText(cid).catch(() => null) },
        files: { add: data => gatekeeper.addData(data), data: cid => gatekeeper.getData(cid).catch(() => null) },
        // The node reads no more than the limit it is asked for, and refuses
        // what is larger. The CID is one a stranger wrote, so it is asked for
        // only where it has the shape of one.
        images: { get: (cid, limit) => (/^[A-Za-z0-9]{1,128}$/.test(cid) ? gatekeeper.getData(cid, limit).catch(() => null) : Promise.resolve(null)) },
        addresses: { owner: (address, signal) => addressOwner(address, signal) },
        sites: { did: (site, signal) => siteDid(site, signal) },
        previews: indexer && {
            publication: did => indexer.publication(did),
            // No more of a body than a line about it and its first image need.
            body: cid => gatekeeper.getText(cid, 1_000_000),
            image: async (did, versionId) => {
                // One the service serves at the address the page gives for it.
                return imageFile(await keymaster.resolveDID(did, { versionId }), EMBEDDED) !== null;
            },
            // The node resolves a version alone; the DID is the document's id.
            owner: async versionId => {
                const found = await gatekeeper.resolveVersionId(versionId);
                const did = found.didDocument?.id;

                return typeof did === 'string' && found.didDocumentMetadata?.versionId === versionId ? did : undefined;
            },
            // The avatar the service serves for an identity, at `/avatars/:did`,
            // which answers 404 for one on a block list.
            avatar: did => servesAvatar(did => keymaster.resolveDID(did), did => blocklists.has(did), did),
            name: async did => {
                const name = ((await keymaster.resolveDID(did)).didDocumentData as { name?: unknown } | undefined)?.name;

                return typeof name === 'string' ? name : undefined;
            },
        },
        blocked: did => blocklists.has(did),
        // The user's grants to other clients, which the pages offer to move
        // what the service holds for them to.
        grants: indexer,
        // The head of a publication a user changes, which may be held
        // elsewhere.
        indexer,
        lightning: settings.lightningURL && settings.lightningKey ? mediatorInvoices(settings.lightningURL, settings.lightningKey) : undefined,
        zapsPerMinute: settings.zapsPerMinute,
        // A user's feeds and settings are vaults on hyperswarm, as embedded
        // images are assets there, whatever registry the service's identity is
        // on. A read through a feed is a POST, so that the lists are not bound
        // by the length of a URL.
        //
        // A published feed's document is named by a stranger, so it is read
        // with no limit of the service's own: the node reads no more than its
        // download limit.
        feeds: {
            keymaster,
            registry: 'hyperswarm',
            content: { text: cid => gatekeeper.getText(cid) },
            indexer: settings.indexerURL
                ? new IndexerClient(settings.indexerURL, (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(FEED_READ_WAIT) }), { post: true })
                : undefined,
        },
        admin: {
            admins: settings.admins ?? [],
            keymaster,
            blocklists: blocklists.lists as string[],
            indexer,
        },
        preferences,
        reads: { indexerURL: settings.indexerURL || undefined, gatekeeperURL: settings.gatekeeperURL },
        version,
        challengesPerMinute: settings.challengesPerMinute,
        sessionLifetime: settings.sessionHours * 60 * 60_000,
        sessionMaxLifetime: settings.sessionDays * 24 * 60 * 60_000,
        sessionStore: sessions,
    });

    app.set('trust proxy', settings.trustedProxies);

    const server = await new Promise<Server>((resolve, reject) => {
        const listening = app.listen(settings.port, settings.bindAddress, () => resolve(listening));

        listening.once('error', reject);
    });

    log.log(`Memepool listening on ${settings.bindAddress}:${settings.port}`);

    if (blocklists.lists.length > 0) {
        // One read at a time: a slow read that finished after a later one
        // would put back the members it read earlier.
        let reading = false;
        const refresh = setInterval(() => {
            if (reading) {
                return;
            }
            reading = true;
            void blocklists.read().finally(() => { reading = false; });
        }, BLOCKLIST_REFRESH);

        refresh.unref();
        server.once('close', () => clearInterval(refresh));
    }

    return { server, did };
}
