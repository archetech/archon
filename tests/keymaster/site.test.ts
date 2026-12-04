import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import { siteAddress, siteOf } from '../../packages/keymaster/src/grant.ts';

// A client's site: the https address a client states on its own DID document as
// the service entry `<did>#site` of type `Site`. python/keymaster/tests/test_site.py
// is this file for the Python port, and both run tests/fixtures/site-vectors.json.

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');

type SiteCase = { name: string; doc: never; expect: string | null };

const siteCases: SiteCase[] = JSON.parse(readFileSync(path.join(FIXTURES, 'site-vectors.json'), 'utf-8')).cases;

describe('reading a site from a DID document', () => {
    it.each(siteCases.map(each => [each.name, each] as const))('reads %s as its vector states', (_name, each) => {
        expect(siteOf(each.doc) ?? null).toBe(each.expect);
    });

    it('has vectors that state a site and vectors that state none', () => {
        expect(siteCases.some(each => each.expect !== null)).toBe(true);
        expect(siteCases.some(each => each.expect === null)).toBe(true);
    });

    it('accepts as an address only what it reads from a document', () => {
        for (const each of siteCases) {
            const endpoints = (each.doc as { didDocument?: { service?: unknown } }).didDocument?.service;

            for (const service of Array.isArray(endpoints) ? endpoints : []) {
                const endpoint = (service as { serviceEndpoint?: unknown })?.serviceEndpoint;

                if (each.expect !== null && endpoint === each.expect) {
                    expect(siteAddress(endpoint)).toBe(endpoint);
                }
            }
        }
        expect(siteAddress('https://example.org/memepool')).toBe('https://example.org/memepool');
        expect(siteAddress('http://example.org/memepool')).toBeUndefined();
        expect(siteAddress(undefined)).toBeUndefined();
    });
});

let ipfs: MemoryClient;
let keymaster: Keymaster;
let did: string;

beforeAll(async () => {
    ipfs = new MemoryClient();
    await ipfs.start();
});

afterAll(async () => {
    await ipfs.stop();
});

beforeEach(async () => {
    const gatekeeper = new Gatekeeper({ db: new DbJsonMemory('site'), ipfs, registries: ['local', 'hyperswarm'] });

    keymaster = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: 'passphrase' });
    await keymaster.loadOrCreateWallet();
    did = await keymaster.createId('Client', { registry: 'hyperswarm' });
});

const OTHER = (id: string) => ({ id: `${id}#email`, type: 'Email', serviceEndpoint: 'mailto:client@example.org' });

async function current() {
    const doc = await keymaster.resolveDID(did);

    return { doc, version: Number(doc.didDocumentMetadata?.versionSequence) };
}

// Gives the identity services and data of its own, as other features write them.
async function withServices(service: unknown[]) {
    const { doc } = await current();

    await keymaster.updateDID(did, {
        didDocument: { ...doc.didDocument!, service: service as never },
        didDocumentData: { name: 'Client' },
    });
}

describe('publishSite', () => {
    it('states the site as the entry <did>#site of type Site', async () => {
        expect(await keymaster.publishSite('https://example.org/memepool')).toBe(true);

        const { doc } = await current();

        expect(doc.didDocument?.service).toStrictEqual([{ id: `${did}#site`, type: 'Site', serviceEndpoint: 'https://example.org/memepool' }]);
        expect(siteOf(doc)).toBe('https://example.org/memepool');
    });

    it('keeps every other service entry and every other part of the document', async () => {
        await withServices([OTHER(did)]);
        const before = await current();

        await keymaster.publishSite('https://example.org/memepool');
        const { doc } = await current();

        expect(doc.didDocument?.service).toStrictEqual([
            OTHER(did),
            { id: `${did}#site`, type: 'Site', serviceEndpoint: 'https://example.org/memepool' },
        ]);
        expect(doc.didDocumentData).toStrictEqual({ name: 'Client' });
        expect(doc.didDocument?.verificationMethod).toStrictEqual(before.doc.didDocument?.verificationMethod);
        expect(doc.didDocument?.authentication).toStrictEqual(before.doc.didDocument?.authentication);
    });

    it('replaces a site entry where it is, and one with a relative id too', async () => {
        await withServices([{ id: '#site', type: 'Site', serviceEndpoint: 'https://old.example.org' }, OTHER(did)]);

        await keymaster.publishSite('https://example.org/memepool');

        expect((await current()).doc.didDocument?.service).toStrictEqual([
            { id: `${did}#site`, type: 'Site', serviceEndpoint: 'https://example.org/memepool' },
            OTHER(did),
        ]);
    });

    it('writes nothing when the document already states the address', async () => {
        await keymaster.publishSite('https://example.org/memepool');
        const before = await current();

        expect(await keymaster.publishSite('https://example.org/memepool')).toBe(true);
        expect((await current()).version).toBe(before.version);

        expect(await keymaster.publishSite('https://example.org/other')).toBe(true);
        expect((await current()).version).toBe(before.version + 1);
    });

    it.each([
        'http://example.org/memepool',
        'https://user@example.org/memepool',
        'https://localhost/memepool',
        'https://203.0.113.5',
        'example.org',
        '',
    ])('refuses %s, and writes nothing', async url => {
        const before = await current();

        await expect(keymaster.publishSite(url)).rejects.toThrow('Invalid parameter: url: an https address with a host name and no user name or password is needed');
        expect((await current()).version).toBe(before.version);
    });

    it('refuses an address that is not a string', async () => {
        await expect(keymaster.publishSite(7 as never)).rejects.toThrow('Invalid parameter: url');
    });
});

describe('unpublishSite', () => {
    it('removes the site entry and keeps every other', async () => {
        await withServices([OTHER(did)]);
        await keymaster.publishSite('https://example.org/memepool');

        expect(await keymaster.unpublishSite()).toBe(true);

        const { doc } = await current();

        expect(doc.didDocument?.service).toStrictEqual([OTHER(did)]);
        expect(doc.didDocumentData).toStrictEqual({ name: 'Client' });
    });

    it('removes the list of services when the site was the only entry', async () => {
        await keymaster.publishSite('https://example.org/memepool');
        await keymaster.unpublishSite();

        expect((await current()).doc.didDocument).not.toHaveProperty('service');
    });

    it('removes an entry with a relative id', async () => {
        await withServices([{ id: '#site', type: 'Site', serviceEndpoint: 'https://example.org' }]);
        await keymaster.unpublishSite();

        expect((await current()).doc.didDocument).not.toHaveProperty('service');
    });

    it('writes nothing when there is no site entry', async () => {
        await withServices([OTHER(did)]);
        const before = await current();

        expect(await keymaster.unpublishSite()).toBe(true);
        expect((await current()).version).toBe(before.version);
    });
});
