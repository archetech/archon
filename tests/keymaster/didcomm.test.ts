import Gatekeeper from '@didcid/gatekeeper';
import { jest } from '@jest/globals';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import {
    packDidCommMessage,
    packEncrypted,
    unpackEncrypted,
    didKeyToX25519,
    x25519JwkToDidKey,
    parseForward,
} from '@didcid/cipher/didcomm';
import { base58btc } from 'multiformats/bases/base58';
import { createHash } from 'crypto';

let ipfs: MemoryClient;
let gatekeeper: Gatekeeper;
let wallet: WalletJsonMemory;
let cipher: CipherNode;
let keymaster: Keymaster;

beforeAll(async () => {
    ipfs = new MemoryClient();
    await ipfs.start();
});

afterAll(async () => {
    if (ipfs) {
        await ipfs.stop();
    }
});

beforeEach(async () => {
    const db = new DbJsonMemory('test');
    gatekeeper = new Gatekeeper({ db, ipfs, registries: ['local', 'hyperswarm', 'BTC:signet'] });
    wallet = new WalletJsonMemory();
    cipher = new CipherNode();
    keymaster = new Keymaster({ gatekeeper, wallet, cipher, passphrase: 'passphrase' });
    await keymaster.loadOrCreateWallet();
});

afterEach(() => {
    jest.restoreAllMocks();
});

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

function useDidCommGateway(nodeURL = 'https://gateway.example'): string {
    (gatekeeper as any).url = nodeURL;
    (keymaster as any)._nodeCapabilities = { didcomm: true };
    return `${nodeURL}/didcomm`;
}

describe('fetchDidCommKeyPair', () => {
    it('derives a deterministic X25519 keypair for an identity', async () => {
        await keymaster.createId('Alice');

        const a = await keymaster.fetchDidCommKeyPair();
        const b = await keymaster.fetchDidCommKeyPair();

        expect(a.publicJwk.kty).toBe('OKP');
        expect(a.publicJwk.crv).toBe('X25519');
        expect(a.publicJwk.x).toBeDefined();
        expect(a.privateJwk.d).toBeDefined();
        expect(a).toStrictEqual(b);
    });

    it('derives a distinct key-agreement key from the identity signing key', async () => {
        await keymaster.createId('Alice');

        const ka = await keymaster.fetchDidCommKeyPair();
        const sign = await keymaster.fetchKeyPair();

        expect(sign).not.toBeNull();
        // signing key is secp256k1 (EC), key agreement is X25519 (OKP)
        expect(sign!.publicJwk.kty).toBe('EC');
        expect(ka.publicJwk.kty).toBe('OKP');
        expect(ka.publicJwk.x).not.toBe(sign!.publicJwk.x);
    });

    it('derives distinct key-agreement keys for distinct identities', async () => {
        await keymaster.createId('Alice');
        const alice = await keymaster.fetchDidCommKeyPair('Alice');
        await keymaster.createId('Bob');
        const bob = await keymaster.fetchDidCommKeyPair('Bob');

        expect(alice.publicJwk.x).not.toBe(bob.publicJwk.x);
    });
});

describe('publishDidComm', () => {
    it('writes an X25519 keyAgreement verification method into the DID document', async () => {
        const did = await keymaster.createId('Alice');

        const ok = await keymaster.publishDidComm();
        const doc = await keymaster.resolveDID(did);
        const keypair = await keymaster.fetchDidCommKeyPair();

        const vmId = `${did}#key-agreement-1`;

        expect(ok).toBe(true);
        expect(doc.didDocument?.keyAgreement).toEqual([vmId]);

        const vm = doc.didDocument?.verificationMethod?.find(v => v.id === vmId);
        expect(vm).toBeDefined();
        expect(vm?.controller).toBe(did);
        expect(vm?.type).toBe('JsonWebKey2020');
        expect(vm?.publicKeyJwk).toStrictEqual(keypair.publicJwk);

        // original secp256k1 signing key is preserved
        const signKey = doc.didDocument?.verificationMethod?.find(v => v.id === '#key-1');
        expect(signKey?.publicKeyJwk?.kty).toBe('EC');

        // no service endpoint when none is provided
        expect(doc.didDocument?.service).toBeUndefined();
    });

    it('publishes a DIDCommMessaging service endpoint when an endpoint is provided', async () => {
        const did = await keymaster.createId('Alice');
        const endpoint = 'https://relay.example/didcomm';

        const ok = await keymaster.publishDidComm(endpoint);
        const doc = await keymaster.resolveDID(did);

        expect(ok).toBe(true);
        expect(doc.didDocument?.service).toContainEqual({
            id: `${did}#didcomm`,
            type: 'DIDCommMessaging',
            serviceEndpoint: { uri: endpoint, accept: ['didcomm/v2'], routingKeys: [] },
        });
    });

    it('auto-discovers the endpoint from the gateway when none is given', async () => {
        const did = await keymaster.createId('Alice');
        // Simulate a Drawbridge gateway that advertises a public DIDComm endpoint.
        (gatekeeper as any).getDidCommEndpoint = async () => 'https://node.example/didcomm';

        const ok = await keymaster.publishDidComm();
        const doc = await keymaster.resolveDID(did);

        expect(ok).toBe(true);
        expect(doc.didDocument?.service).toContainEqual({
            id: `${did}#didcomm`,
            type: 'DIDCommMessaging',
            serviceEndpoint: { uri: 'https://node.example/didcomm', accept: ['didcomm/v2'], routingKeys: [] },
        });
    });

    it('is idempotent — re-publishing keeps a single key-agreement method', async () => {
        const did = await keymaster.createId('Alice');

        await keymaster.publishDidComm();
        await keymaster.publishDidComm();
        const doc = await keymaster.resolveDID(did);

        const vmId = `${did}#key-agreement-1`;
        const matches = (doc.didDocument?.verificationMethod || []).filter(v => v.id === vmId);
        expect(matches).toHaveLength(1);
        expect(doc.didDocument?.keyAgreement).toEqual([vmId]);
    });
});

describe('rotateKeys with a published key agreement key', () => {
    // rotateKeys used to rebuild verificationMethod as a single-element array,
    // dropping every key published beside the identity one. keyAgreement was
    // not rebuilt with it, so it went on naming a method that no longer
    // existed and senders could no longer dereference it.
    it('keeps the key agreement key and leaves no dangling reference', async () => {
        const did = await keymaster.createId('Alice', { registry: 'local' });
        await keymaster.publishDidComm('https://relay.example/didcomm');

        await keymaster.rotateKeys();

        const doc = (await keymaster.resolveDID(did)).didDocument!;
        const fragments = doc.verificationMethod!.map(vm => String(vm.id).split('#').pop());

        expect(fragments).toContain('key-agreement-1');
        expect(doc.keyAgreement!.every(ref => fragments.includes(String(ref).split('#').pop()))).toBe(true);
    });

    it('moves the rotated identity key on, in the document and its relationships', async () => {
        const did = await keymaster.createId('Alice', { registry: 'local' });
        await keymaster.publishDidComm('https://relay.example/didcomm');

        await keymaster.rotateKeys();

        const doc = (await keymaster.resolveDID(did)).didDocument!;

        expect(doc.verificationMethod!.map(vm => vm.id)).toContain('#key-2');
        expect(doc.verificationMethod!.map(vm => vm.id)).not.toContain('#key-1');
        expect(doc.authentication).toStrictEqual(['#key-2']);
        expect(doc.assertionMethod).toStrictEqual(['#key-2']);
    });

    // A document may carry a method controlled by another DID. Matching on the
    // bare fragment treats did:other:123#key-1 as the local #key-1, so rotation
    // would rewrite somebody else's key and the relationship naming it.
    it('leaves a verification method controlled by another DID alone', async () => {
        const did = await keymaster.createId('Alice', { registry: 'local' });
        const doc = await keymaster.resolveDID(did);
        const didDocument: any = { ...doc.didDocument! };
        const foreign = { id: 'did:other:123#key-1', controller: 'did:other:123', type: 'Multikey', publicKeyMultibase: 'z6MkiTBz1ymuepAQ4HEHYSF1H8quG5GLVVQR3djdX3mDooWp' };
        didDocument.verificationMethod = [...didDocument.verificationMethod, foreign];
        didDocument.assertionMethod = [...didDocument.assertionMethod, 'did:other:123#key-1'];
        await keymaster.updateDID(did, { didDocument });

        await keymaster.rotateKeys();

        const after: any = await keymaster.resolveDID(did);

        expect(after.didDocument.verificationMethod).toContainEqual(foreign);
        expect(after.didDocument.assertionMethod).toContain('did:other:123#key-1');
        expect(after.didDocument.assertionMethod).toContain('#key-2');
    });

    // The whole point of keeping the key is that DIDComm still works after a
    // rotation, which the document shape alone does not prove.
    it('can still receive an encrypted message afterwards', async () => {
        // 'local' confirms immediately, and rotateKeys refuses an unconfirmed
        // document.
        const aliceDid = await keymaster.createId('Alice', { registry: 'local' });
        const bobDid = await keymaster.createId('Bob', { registry: 'local' });
        await keymaster.publishDidComm(undefined, 'Alice');
        await keymaster.publishDidComm(undefined, 'Bob');

        await keymaster.setCurrentId('Alice');
        await keymaster.rotateKeys();

        const body = { text: 'after a rotation' };
        const packed = await keymaster.packDidComm({ type: 'https://x/1/msg', body }, aliceDid, { name: 'Bob' });
        const { message, metadata } = await keymaster.unpackDidComm(packed, { name: 'Alice' });

        expect(message.body).toEqual(body);
        expect(message.to).toEqual([aliceDid]);
        expect(metadata.encrypted).toBe(true);
        expect(metadata.sender).toBe(`${bobDid}#key-agreement-1`);
    });
});

describe('unpublishDidComm', () => {
    it('removes the key-agreement method and DIDComm service but keeps the signing key', async () => {
        const did = await keymaster.createId('Alice');
        await keymaster.publishDidComm('https://relay.example/didcomm');

        const ok = await keymaster.unpublishDidComm();
        const doc = await keymaster.resolveDID(did);

        const vmId = `${did}#key-agreement-1`;

        expect(ok).toBe(true);
        expect(doc.didDocument?.keyAgreement).toBeUndefined();
        expect((doc.didDocument?.verificationMethod || []).find(v => v.id === vmId)).toBeUndefined();
        expect(doc.didDocument?.service).toBeUndefined();
        // signing key still present
        expect((doc.didDocument?.verificationMethod || []).find(v => v.id === '#key-1')).toBeDefined();
    });
});

describe('packDidComm / unpackDidComm (end-to-end between two identities)', () => {
    async function setup() {
        const aliceDid = await keymaster.createId('Alice');
        const bobDid = await keymaster.createId('Bob');
        await keymaster.publishDidComm(undefined, 'Alice');
        await keymaster.publishDidComm(undefined, 'Bob');
        return { aliceDid, bobDid };
    }

    const body = { text: 'hello over didcomm', n: 99 };

    it('authcrypt: Bob decrypts and sees Alice as the authenticated sender', async () => {
        const { aliceDid, bobDid } = await setup();

        const packed = await keymaster.packDidComm({ type: 'https://x/1/msg', body }, bobDid, { name: 'Alice' });
        const { message, metadata } = await keymaster.unpackDidComm(packed, { name: 'Bob' });

        expect(message.body).toEqual(body);
        expect(message.from).toBe(aliceDid);
        expect(message.to).toEqual([bobDid]);
        expect(metadata.encrypted).toBe(true);
        expect(metadata.authenticated).toBe(true);
        expect(metadata.nonRepudiation).toBe(false);
        expect(metadata.sender).toBe(`${aliceDid}#key-agreement-1`);
    });

    it('anoncrypt: Bob decrypts without an authenticated sender', async () => {
        const { bobDid } = await setup();

        const packed = await keymaster.packDidComm({ type: 'https://x/1/msg', body }, bobDid, { name: 'Alice', anoncrypt: true });
        const { message, metadata } = await keymaster.unpackDidComm(packed, { name: 'Bob' });

        expect(message.body).toEqual(body);
        expect(message.from).toBeUndefined();
        expect(metadata.authenticated).toBe(false);
        expect(metadata.sender).toBeUndefined();
    });

    it('sign-then-encrypt: Bob verifies Alice\'s ES256K signature (non-repudiation)', async () => {
        const { aliceDid, bobDid } = await setup();

        const packed = await keymaster.packDidComm({ type: 'https://x/1/msg', body }, bobDid, { name: 'Alice', sign: true });
        const { message, metadata } = await keymaster.unpackDidComm(packed, { name: 'Bob' });

        expect(message.body).toEqual(body);
        expect(metadata.authenticated).toBe(true);
        expect(metadata.nonRepudiation).toBe(true);
        expect(metadata.signer).toBe(`${aliceDid}#key-1`);
    });

    it('throws when packing to a recipient without a published keyAgreement key', async () => {
        await keymaster.createId('Alice');
        const carolDid = await keymaster.createId('Carol'); // no publishDidComm
        await keymaster.setCurrentId('Alice');

        await expect(keymaster.packDidComm({ type: 'https://x/1/msg', body }, carolDid, { name: 'Alice' }))
            .rejects.toThrow(/keyAgreement/);
    });

    it('throws when an identity that is not a recipient tries to unpack', async () => {
        const { bobDid } = await setup();
        await keymaster.createId('Mallory');
        await keymaster.publishDidComm(undefined, 'Mallory');

        const packed = await keymaster.packDidComm({ type: 'https://x/1/msg', body }, bobDid, { name: 'Alice' });

        await expect(keymaster.unpackDidComm(packed, { name: 'Mallory' }))
            .rejects.toThrow(/not addressed to this identity/);
    });
});

describe('packDidComm / unpackDidComm (cross-method: Archon did:cid <-> did:key)', () => {
    const body = { text: 'cross-method hello', n: 7 };

    // A non-Archon counterparty identified by a did:key, whose X25519 keypair we hold.
    function foreignDidKey(seedByte: number) {
        const kp = cipher.generateX25519Jwk(new Uint8Array(32).fill(seedByte));
        const did = x25519JwkToDidKey(kp.publicJwk);
        const { kid } = didKeyToX25519(did);
        return { did, kid, kp };
    }

    it('Archon -> did:key (anoncrypt): the did:key holder decrypts', async () => {
        const aliceDid = await keymaster.createId('Alice');
        await keymaster.publishDidComm(undefined, 'Alice');
        const bob = foreignDidKey(0x40);

        const packed = await keymaster.packDidComm({ type: 'https://x/1/msg', body }, bob.did, { name: 'Alice', anoncrypt: true });

        // The did:key holder unpacks with its own X25519 private key.
        const { plaintext } = unpackEncrypted(packed, { kid: bob.kid, privateJwk: bob.kp.privateJwk });
        const message = JSON.parse(new TextDecoder().decode(plaintext));
        expect(message.body).toEqual(body);
        expect(message.to).toEqual([bob.did]);
        expect(aliceDid).toMatch(/^did:/);
    });

    it('did:key -> Archon (authcrypt): Archon resolves the foreign sender and decrypts', async () => {
        await keymaster.createId('Alice');
        await keymaster.publishDidComm(undefined, 'Alice');

        const aliceDoc = await keymaster.resolveDID('Alice');
        const aliceKaId = aliceDoc.didDocument!.keyAgreement![0];
        const aliceKaVm = aliceDoc.didDocument!.verificationMethod!.find(v => v.id === aliceKaId)!;

        const bob = foreignDidKey(0x41);
        const message = { id: 'x1', typ: 'application/didcomm-plain+json', type: 'https://x/1/msg', from: bob.did, to: [aliceDoc.didDocument!.id], body };

        // Foreign agent (did:key Bob) authcrypts to Alice using cipher directly.
        const packed = packEncrypted(
            new TextEncoder().encode(JSON.stringify(message)),
            [{ kid: aliceKaId, publicJwk: aliceKaVm.publicKeyJwk as any }],
            { kid: bob.kid, privateJwk: bob.kp.privateJwk },
            'A256CBC-HS512',
        );

        const { message: out, metadata } = await keymaster.unpackDidComm(packed, { name: 'Alice' });
        expect(out.body).toEqual(body);
        expect(metadata.authenticated).toBe(true);
        expect(metadata.sender).toBe(bob.kid);
    });
});

describe('packDidComm / unpackDidComm (cross-method: Archon did:cid <-> did:peer:2)', () => {
    const body = { text: 'peer hello' };

    // A did:peer:2 agent (as the DIF demo, Credo and Aries mediators use), whose
    // X25519 keypair we hold. Its key-agreement key is #key-1, the only key.
    function foreignDidPeer2(seedByte: number) {
        const kp = cipher.generateX25519Jwk(new Uint8Array(32).fill(seedByte));
        const multibase = x25519JwkToDidKey(kp.publicJwk).slice('did:key:'.length);
        const did = `did:peer:2.E${multibase}`;
        return { did, kid: `${did}#key-1`, kp };
    }

    it('did:peer:2 -> Archon (authcrypt): decrypts without asking the gatekeeper', async () => {
        await keymaster.createId('Alice');
        await keymaster.publishDidComm(undefined, 'Alice');

        const aliceDoc = await keymaster.resolveDID('Alice');
        const aliceKaId = aliceDoc.didDocument!.keyAgreement![0];
        const aliceKaVm = aliceDoc.didDocument!.verificationMethod!.find(v => v.id === aliceKaId)!;

        const peer = foreignDidPeer2(0x51);
        const message = { id: 'p1', typ: 'application/didcomm-plain+json', type: 'https://x/1/msg', from: peer.did, to: [aliceDoc.didDocument!.id], body };
        const packed = packEncrypted(
            new TextEncoder().encode(JSON.stringify(message)),
            [{ kid: aliceKaId, publicJwk: aliceKaVm.publicKeyJwk as any }],
            { kid: peer.kid, privateJwk: peer.kp.privateJwk },
            'A256CBC-HS512',
        );

        // A gatekeeper (or its universal resolver) without a did:peer driver.
        const resolveDID = gatekeeper.resolveDID.bind(gatekeeper);
        const spy = jest.spyOn(gatekeeper, 'resolveDID').mockImplementation(async (did, options) => {
            if (did?.startsWith('did:peer:')) {
                throw new Error('unsupported DID method');
            }
            return resolveDID(did, options);
        });

        try {
            const { message: out, metadata } = await keymaster.unpackDidComm(packed, { name: 'Alice' });
            expect(out.body).toEqual(body);
            expect(metadata.authenticated).toBe(true);
            expect(metadata.sender).toBe(peer.kid);
            expect(spy.mock.calls.some(([did]) => did?.startsWith('did:peer:'))).toBe(false);
        }
        finally {
            spy.mockRestore();
        }
    });

    it('Archon -> did:peer:2: addresses the absolute key-agreement kid', async () => {
        await keymaster.createId('Alice');
        await keymaster.publishDidComm(undefined, 'Alice');
        const peer = foreignDidPeer2(0x52);

        const packed = await keymaster.packDidComm({ type: 'https://x/1/msg', body }, peer.did, { name: 'Alice', anoncrypt: true });

        expect(JSON.parse(packed).recipients.map((r: any) => r.header.kid)).toEqual([peer.kid]);
        const { plaintext } = unpackEncrypted(packed, { kid: peer.kid, privateJwk: peer.kp.privateJwk });
        expect(JSON.parse(new TextDecoder().decode(plaintext)).body).toEqual(body);
    });
});

describe('cross-method: Archon did:cid <-> long-form did:peer:4 behind a did:peer:2 mediator', () => {
    const body = { text: 'peer4 hello' };
    const MEDIATOR_ENDPOINT = 'https://mediator.example/didcomm';

    function x25519Agent(seedByte: number) {
        const kp = cipher.generateX25519Jwk(new Uint8Array(32).fill(seedByte));
        return { kp, multibase: x25519JwkToDidKey(kp.publicJwk).slice('did:key:'.length) };
    }

    // A mediator as coordinate-mediation grants it: a did:peer:2 routing DID
    // with its own HTTP endpoint.
    function peer2Mediator(seedByte: number) {
        const { kp, multibase } = x25519Agent(seedByte);
        const service = Buffer.from(JSON.stringify({ t: 'dm', s: { uri: MEDIATOR_ENDPOINT, a: ['didcomm/v2'] } })).toString('base64url');
        const did = `did:peer:2.E${multibase}.S${service}`;
        return { did, kid: `${did}#key-1`, kp };
    }

    // A did:peer:4 agent (as the DIF demo identifies itself) whose service uri is
    // its mediator's routing DID, encoded per the peer DID method specification.
    // Its key-agreement method is referenced from verificationMethod, or embedded.
    function peer4Agent(seedByte: number, serviceUri: string, shape: 'referenced' | 'embedded' = 'referenced') {
        const { kp, multibase } = x25519Agent(seedByte);
        const method = { id: '#key-1', type: 'Multikey', publicKeyMultibase: multibase };
        const keys = shape === 'embedded'
            ? { keyAgreement: [method] }
            : { verificationMethod: [method], keyAgreement: ['#key-1'] };
        const doc = {
            '@context': ['https://www.w3.org/ns/did/v1', 'https://w3id.org/security/multikey/v1'],
            ...keys,
            service: [{ id: '#didcomm', type: 'DIDCommMessaging', serviceEndpoint: { uri: serviceUri, accept: ['didcomm/v2'] } }],
        };
        const encoded = base58btc.encode(new Uint8Array([0x80, 0x04, ...Buffer.from(JSON.stringify(doc))]));
        const hash = base58btc.encode(new Uint8Array([0x12, 0x20, ...createHash('sha256').update(encoded).digest()]));
        const did = `did:peer:4${hash}:${encoded}`;
        return { did, kid: `${did}#key-1`, kp };
    }

    // A gatekeeper (or its universal resolver) without a did:peer driver.
    function withoutDidPeerDriver() {
        const resolveDID = gatekeeper.resolveDID.bind(gatekeeper);
        return jest.spyOn(gatekeeper, 'resolveDID').mockImplementation(async (did, options) => {
            if (did?.startsWith('did:peer:')) {
                throw new Error('unsupported DID method');
            }
            return resolveDID(did, options);
        });
    }

    test.each(['referenced', 'embedded'] as const)('did:peer:4 (%s key) -> Archon (authcrypt): decrypts without asking the gatekeeper', async shape => {
        await keymaster.createId('Alice');
        await keymaster.publishDidComm(undefined, 'Alice');

        const aliceDoc = await keymaster.resolveDID('Alice');
        const aliceKaId = aliceDoc.didDocument!.keyAgreement![0];
        const aliceKaVm = aliceDoc.didDocument!.verificationMethod!.find(v => v.id === aliceKaId)!;

        const peer = peer4Agent(0x61, peer2Mediator(0x62).did, shape);
        const message = { id: 'p4', typ: 'application/didcomm-plain+json', type: 'https://x/1/msg', from: peer.did, to: [aliceDoc.didDocument!.id], body };
        const packed = packEncrypted(
            new TextEncoder().encode(JSON.stringify(message)),
            [{ kid: aliceKaId, publicJwk: aliceKaVm.publicKeyJwk as any }],
            { kid: peer.kid, privateJwk: peer.kp.privateJwk },
            'A256CBC-HS512',
        );

        const spy = withoutDidPeerDriver();
        const { message: out, metadata } = await keymaster.unpackDidComm(packed, { name: 'Alice' });
        expect(out.body).toEqual(body);
        expect(metadata.authenticated).toBe(true);
        expect(metadata.sender).toBe(peer.kid);
        expect(spy.mock.calls.some(([did]) => did?.startsWith('did:peer:'))).toBe(false);
    });

    test.each(['referenced', 'embedded'] as const)('Archon -> did:peer:4 (%s key): delivers a Forward to the mediator named by the service uri', async shape => {
        const base = useDidCommGateway();
        await keymaster.createId('Alice');
        await keymaster.publishDidComm('https://alice.example/didcomm', 'Alice');
        const mediator = peer2Mediator(0x63);
        const peer = peer4Agent(0x64, mediator.did, shape);

        const deliveries: any[] = [];
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = String(input);
            if (url === `${base}/api/v1/challenge`) {
                return jsonResponse({ challenge: 'peer4-challenge' });
            }
            if (url === `${base}/api/v1/deliver`) {
                deliveries.push(JSON.parse(String(init?.body)));
                return jsonResponse({ ids: ['forwarded'] });
            }
            throw new Error(`unexpected fetch ${url}`);
        });
        withoutDidPeerDriver();

        const ids = await keymaster.sendDidComm({ type: 'https://x/1/msg', body }, peer.did, { name: 'Alice' });

        expect(ids).toEqual(['forwarded']);
        expect(deliveries).toHaveLength(1);
        expect(deliveries[0].endpoint).toBe(MEDIATOR_ENDPOINT);

        const { plaintext } = unpackEncrypted(deliveries[0].message, { kid: mediator.kid, privateJwk: mediator.kp.privateJwk });
        const { next, forwardedMessage } = parseForward(new TextDecoder().decode(plaintext));
        expect(next).toBe(peer.did);
        const alice = await keymaster.fetchDidCommKeyPair('Alice');
        const inner = unpackEncrypted(forwardedMessage, { kid: peer.kid, privateJwk: peer.kp.privateJwk }, alice.publicJwk);
        expect(JSON.parse(new TextDecoder().decode(inner.plaintext)).body).toEqual(body);
    });

    it('refuses a mediator DID that has no direct endpoint of its own', async () => {
        useDidCommGateway();
        await keymaster.createId('Alice');
        await keymaster.publishDidComm('https://alice.example/didcomm', 'Alice');
        const innerMediator = peer2Mediator(0x65);
        const outerMediator = peer4Agent(0x66, innerMediator.did);
        const peer = peer4Agent(0x67, outerMediator.did);
        const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
            throw new Error(`unexpected fetch ${input}`);
        });

        await expect(keymaster.sendDidComm({ type: 'https://x/1/msg', body }, peer.did, { name: 'Alice' }))
            .rejects.toThrow(/no direct DIDCommMessaging endpoint/);
        expect(fetcher).not.toHaveBeenCalled();
    });
});

describe('authenticated sender binding', () => {
    // packDidComm already strips a caller-supplied `from` and sets it itself, so
    // the threat is a foreign agent: anyone may send us DIDComm, and an envelope
    // authenticated as Mallory can carry `from: alice` in its plaintext.
    async function forgeEnvelope(senderName: string, recipientDid: string, claimedFrom: string) {
        const senderKa = await keymaster.fetchDidCommKeyPair(senderName);
        const senderDid = (await keymaster.fetchIdInfo(senderName)).did;
        const recipientDoc = await keymaster.resolveDID(recipientDid);
        const recipientKa = (keymaster as any).didcomm.resolveKeyAgreement(recipientDoc);

        return packDidCommMessage(
            {
                id: 'forged-1',
                typ: 'application/didcomm-plain+json',
                type: 'https://didcomm.org/basicmessage/2.0/message',
                to: [recipientDid],
                from: claimedFrom,
                body: { content: 'trust me' },
            },
            [recipientKa],
            { sender: { kid: `${senderDid}#key-agreement-1`, privateJwk: senderKa.privateJwk } },
        );
    }

    it('rejects a message whose from does not match the authenticated sender', async () => {
        const aliceDid = await keymaster.createId('Alice');
        await keymaster.createId('Mallory');
        const bobDid = await keymaster.createId('Bob');
        await keymaster.publishDidComm('https://alice.example/didcomm', 'Alice');
        await keymaster.publishDidComm('https://mallory.example/didcomm', 'Mallory');
        await keymaster.publishDidComm('https://bob.example/didcomm', 'Bob');

        const packed = await forgeEnvelope('Mallory', aliceDid, bobDid);

        await expect(keymaster.unpackDidComm(packed, { name: 'Alice' }))
            .rejects.toThrow(/sender mismatch/);
    });

    it('accepts a message whose from matches the authenticated sender', async () => {
        const aliceDid = await keymaster.createId('Alice');
        const malloryDid = await keymaster.createId('Mallory');
        await keymaster.publishDidComm('https://alice.example/didcomm', 'Alice');
        await keymaster.publishDidComm('https://mallory.example/didcomm', 'Mallory');

        const packed = await forgeEnvelope('Mallory', aliceDid, malloryDid);
        const { message, metadata } = await keymaster.unpackDidComm(packed, { name: 'Alice' });

        expect(metadata.authenticated).toBe(true);
        expect(message.from).toBe(malloryDid);
    });

    it('leaves an anoncrypt from alone, since nothing authenticates it', async () => {
        // No skid means no authenticated sender to contradict; the claim is simply
        // unverified, and callers must present it that way rather than reject it.
        const aliceDid = await keymaster.createId('Alice');
        const bobDid = await keymaster.createId('Bob');
        await keymaster.publishDidComm('https://alice.example/didcomm', 'Alice');
        await keymaster.publishDidComm('https://bob.example/didcomm', 'Bob');

        const recipientDoc = await keymaster.resolveDID(aliceDid);
        const recipientKa = (keymaster as any).didcomm.resolveKeyAgreement(recipientDoc);
        const packed = packDidCommMessage(
            {
                id: 'anon-1',
                typ: 'application/didcomm-plain+json',
                type: 'https://didcomm.org/basicmessage/2.0/message',
                to: [aliceDid],
                from: bobDid,
                body: { content: 'anonymous' },
            },
            [recipientKa],
            {},
        );

        const { metadata } = await keymaster.unpackDidComm(packed, { name: 'Alice' });
        expect(metadata.authenticated).toBe(false);
    });
});

describe('signed sender binding', () => {
    // A foreign agent can sign with its own key and write any DID as `from`.
    async function forgeSigned(signerName: string, recipientDid: string, claimedFrom: string | undefined, authcrypt = false) {
        const signerDid = (await keymaster.fetchIdInfo(signerName)).did;
        const keypair = await keymaster.fetchKeyPair(signerName);
        const recipientDoc = await keymaster.resolveDID(recipientDid);
        const recipientKa = (keymaster as any).didcomm.resolveKeyAgreement(recipientDoc);
        const message: Record<string, unknown> = {
            id: 'signed-1',
            typ: 'application/didcomm-plain+json',
            type: 'https://didcomm.org/basicmessage/2.0/message',
            to: [recipientDid],
            body: { content: 'signed' },
        };
        if (claimedFrom !== undefined) {
            message.from = claimedFrom;
        }
        const options: any = { signer: { kid: `${signerDid}#key-1`, privateJwk: keypair!.privateJwk } };
        if (authcrypt) {
            const senderKa = await keymaster.fetchDidCommKeyPair(signerName);
            options.sender = { kid: `${signerDid}#key-agreement-1`, privateJwk: senderKa.privateJwk };
        }
        return packDidCommMessage(message, [recipientKa], options);
    }

    async function setup() {
        const aliceDid = await keymaster.createId('Alice');
        const malloryDid = await keymaster.createId('Mallory');
        const bobDid = await keymaster.createId('Bob');
        await keymaster.publishDidComm('https://alice.example/didcomm', 'Alice');
        await keymaster.publishDidComm('https://mallory.example/didcomm', 'Mallory');
        await keymaster.publishDidComm('https://bob.example/didcomm', 'Bob');
        return { aliceDid, malloryDid, bobDid };
    }

    it('rejects an anoncrypt message whose from is not the signer', async () => {
        const { aliceDid, bobDid } = await setup();
        const packed = await forgeSigned('Mallory', aliceDid, bobDid);

        await expect(keymaster.unpackDidComm(packed, { name: 'Alice' }))
            .rejects.toThrow(/signer mismatch/);
    });

    it('rejects a signed message whose from is not a string', async () => {
        const { aliceDid } = await setup();
        const packed = await forgeSigned('Mallory', aliceDid, null as unknown as string);

        await expect(keymaster.unpackDidComm(packed, { name: 'Alice' }))
            .rejects.toThrow(/signer mismatch/);
    });

    it('accepts an anoncrypt message whose from is the signer', async () => {
        const { aliceDid, malloryDid } = await setup();
        const packed = await forgeSigned('Mallory', aliceDid, malloryDid);
        const { message, metadata } = await keymaster.unpackDidComm(packed, { name: 'Alice' });

        expect(message.from).toBe(malloryDid);
        expect(metadata.authenticated).toBe(false);
        expect(metadata.nonRepudiation).toBe(true);
        expect(metadata.signer).toBe(`${malloryDid}#key-1`);
    });

    it('accepts a signed anoncrypt message without from', async () => {
        const { aliceDid, bobDid } = await setup();
        const packed = await keymaster.packDidComm({ type: 'https://x/1/msg', body: {} }, aliceDid, { name: 'Bob', anoncrypt: true, sign: true });
        const { message, metadata } = await keymaster.unpackDidComm(packed, { name: 'Alice' });

        expect(message.from).toBeUndefined();
        expect(metadata.nonRepudiation).toBe(true);
        expect(metadata.signer).toBe(`${bobDid}#key-1`);
    });

    it('rejects an authcrypt message signed by someone other than the sender', async () => {
        const { aliceDid, bobDid } = await setup();
        // Signed by Mallory, authcrypted by Bob, with no from to compare.
        const signerKeypair = await keymaster.fetchKeyPair('Mallory');
        const malloryDid = (await keymaster.fetchIdInfo('Mallory')).did;
        const bobKa = await keymaster.fetchDidCommKeyPair('Bob');
        const recipientKa = (keymaster as any).didcomm.resolveKeyAgreement(await keymaster.resolveDID(aliceDid));
        const packed = packDidCommMessage(
            { id: 'signed-2', typ: 'application/didcomm-plain+json', type: 'https://x/1/msg', to: [aliceDid], body: {} },
            [recipientKa],
            {
                signer: { kid: `${malloryDid}#key-1`, privateJwk: signerKeypair!.privateJwk },
                sender: { kid: `${bobDid}#key-agreement-1`, privateJwk: bobKa.privateJwk },
            },
        );

        await expect(keymaster.unpackDidComm(packed, { name: 'Alice' }))
            .rejects.toThrow(/signed by .* but is authenticated as/);
    });

    it('accepts an authcrypt message signed by its sender', async () => {
        const { aliceDid, malloryDid } = await setup();
        const packed = await forgeSigned('Mallory', aliceDid, malloryDid, true);
        const { metadata } = await keymaster.unpackDidComm(packed, { name: 'Alice' });

        expect(metadata.authenticated).toBe(true);
        expect(metadata.nonRepudiation).toBe(true);
    });
});

describe('DIDComm gateway transport helpers', () => {
    it('delivers routed messages as Forward envelopes and mediates the valid ones', async () => {
        const base = useDidCommGateway();
        await keymaster.createId('Alice');
        const mediatorDid = await keymaster.createId('Mediator');
        const bobDid = await keymaster.createId('Bob');

        await keymaster.publishDidComm('https://alice.example/didcomm', 'Alice');
        await keymaster.publishDidComm('https://mediator.example/didcomm', 'Mediator');
        await keymaster.publishDidComm('https://bob.example/didcomm', 'Bob', [mediatorDid]);

        const deliveries: any[] = [];
        let challengeCount = 0;
        const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = String(input);
            if (url === `${base}/api/v1/challenge`) {
                challengeCount += 1;
                return jsonResponse({ challenge: `challenge-${challengeCount}` });
            }
            if (url === `${base}/api/v1/deliver`) {
                deliveries.push(JSON.parse(String(init?.body)));
                return jsonResponse({ ids: ['queued-forward'] });
            }
            throw new Error(`unexpected fetch ${url}`);
        });

        const ids = await keymaster.sendDidComm(
            { type: 'https://x/1/msg', body: { text: 'routed' } },
            bobDid,
            { name: 'Alice' }
        );

        expect(ids).toEqual(['queued-forward']);
        expect(deliveries).toHaveLength(1);
        expect(deliveries[0].endpoint).toBe('https://bob.example/didcomm');
        expect(deliveries[0].did).toMatch(/^did:/);
        expect(deliveries[0].message).toContain('protected');

        const removeBodies: any[] = [];
        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input);
            if (url === `${base}/api/v1/challenge`) {
                challengeCount += 1;
                return jsonResponse({ challenge: `challenge-${challengeCount}` });
            }
            if (url === `${base}/api/v1/messages/fetch`) {
                return jsonResponse({
                    messages: [
                        { id: 'forward-1', message: deliveries[0].message },
                        { id: 'not-forward', message: 'not json' },
                    ],
                });
            }
            if (url === `${base}/api/v1/messages`) {
                expect(init?.headers).toEqual({ 'Content-Type': 'application/didcomm-encrypted+json' });
                expect(String(init?.body)).toContain('protected');
                return jsonResponse({ id: 'relayed' });
            }
            if (url === `${base}/api/v1/messages/remove`) {
                removeBodies.push(JSON.parse(String(init?.body)));
                return jsonResponse({ ok: true });
            }
            throw new Error(`unexpected fetch ${url}`);
        });

        const result = await keymaster.mediateDidComm({ name: 'Mediator' });

        expect(result).toEqual({ relayed: 1, skipped: 1 });
        expect(removeBodies).toHaveLength(1);
        expect(removeBodies[0].ids).toEqual(['forward-1']);
    });

    it('receives only decryptable mailbox messages and acknowledges handled ids', async () => {
        const base = useDidCommGateway();
        const aliceDid = await keymaster.createId('Alice');
        await keymaster.createId('Bob');
        await keymaster.publishDidComm('https://alice.example/didcomm', 'Alice');
        await keymaster.publishDidComm('https://bob.example/didcomm', 'Bob');

        const packed = await keymaster.packDidComm(
            { type: 'https://x/1/msg', body: { text: 'hello alice' } },
            aliceDid,
            { name: 'Bob' }
        );

        const requests: any[] = [];
        let challengeCount = 0;
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = String(input);
            requests.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
            if (url === `${base}/api/v1/challenge`) {
                challengeCount += 1;
                return jsonResponse({ challenge: `mailbox-${challengeCount}` });
            }
            if (url === `${base}/api/v1/messages/fetch`) {
                return jsonResponse({
                    messages: [
                        { id: 'msg-ok', message: packed },
                        { id: 'msg-bad', message: 'not an encrypted envelope' },
                    ],
                });
            }
            if (url === `${base}/api/v1/messages/remove`) {
                return jsonResponse({ ok: true });
            }
            throw new Error(`unexpected fetch ${url}`);
        });

        const received = await keymaster.receiveDidComm({ name: 'Alice' });

        expect(received).toHaveLength(1);
        expect(received[0].message.body).toEqual({ text: 'hello alice' });
        expect(received[0].metadata.authenticated).toBe(true);

        const fetchBody = requests.find(r => r.url.endsWith('/messages/fetch'))?.body;
        const removeBody = requests.find(r => r.url.endsWith('/messages/remove'))?.body;
        expect(fetchBody.did).toBe(aliceDid);
        expect(removeBody.ids).toEqual(['msg-ok']);
    });

    it('leaves messages on the server and returns their ids when ack is false', async () => {
        const base = useDidCommGateway();
        const aliceDid = await keymaster.createId('Alice');
        await keymaster.createId('Bob');
        await keymaster.publishDidComm('https://alice.example/didcomm', 'Alice');
        await keymaster.publishDidComm('https://bob.example/didcomm', 'Bob');

        const packed = await keymaster.packDidComm(
            { type: 'https://x/1/msg', body: { text: 'keep me' } },
            aliceDid,
            { name: 'Bob' }
        );

        const requests: string[] = [];
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            const url = String(input);
            requests.push(url);
            if (url === `${base}/api/v1/challenge`) {
                return jsonResponse({ challenge: 'mailbox-1' });
            }
            if (url === `${base}/api/v1/messages/fetch`) {
                return jsonResponse({ messages: [{ id: 'msg-ok', message: packed }] });
            }
            throw new Error(`unexpected fetch ${url}`);
        });

        const received = await keymaster.receiveDidComm({ name: 'Alice', ack: false });

        expect(received).toHaveLength(1);
        expect(received[0].id).toBe('msg-ok');
        expect(received[0].message.body).toEqual({ text: 'keep me' });
        expect(requests.some(url => url.endsWith('/messages/remove'))).toBe(false);
    });

    it('ackDidComm removes the given ids with a freshly signed challenge', async () => {
        const base = useDidCommGateway();
        const aliceDid = await keymaster.createId('Alice');
        await keymaster.publishDidComm('https://alice.example/didcomm', 'Alice');

        const requests: any[] = [];
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = String(input);
            requests.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
            if (url === `${base}/api/v1/challenge`) {
                return jsonResponse({ challenge: 'mailbox-ack' });
            }
            if (url === `${base}/api/v1/messages/remove`) {
                return jsonResponse({ removed: 2 });
            }
            throw new Error(`unexpected fetch ${url}`);
        });

        const acknowledged = await keymaster.ackDidComm(['msg-1', 'msg-2'], { name: 'Alice' });

        expect(acknowledged).toBe(2);
        const removeBody = requests.find(r => r.url.endsWith('/messages/remove'))?.body;
        expect(removeBody.did).toBe(aliceDid);
        expect(removeBody.ids).toEqual(['msg-1', 'msg-2']);
        expect(removeBody.challenge).toBe('mailbox-ack');
        expect(removeBody.signature).toBeDefined();
    });

    it('ackDidComm reports the count the relay removed, not the count requested', async () => {
        const base = useDidCommGateway();
        await keymaster.createId('Alice');
        await keymaster.publishDidComm('https://alice.example/didcomm', 'Alice');

        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            const url = String(input);
            if (url === `${base}/api/v1/challenge`) {
                return jsonResponse({ challenge: 'mailbox-ack' });
            }
            if (url === `${base}/api/v1/messages/remove`) {
                // Two ids asked for, but the relay only had one left to remove
                // (the other was already acknowledged or has expired).
                return jsonResponse({ removed: 1 });
            }
            throw new Error(`unexpected fetch ${url}`);
        });

        expect(await keymaster.ackDidComm(['msg-1', 'msg-gone'], { name: 'Alice' })).toBe(1);
    });

    it('ackDidComm reports zero when the relay removed nothing', async () => {
        const base = useDidCommGateway();
        await keymaster.createId('Alice');
        await keymaster.publishDidComm('https://alice.example/didcomm', 'Alice');

        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            const url = String(input);
            if (url === `${base}/api/v1/challenge`) {
                return jsonResponse({ challenge: 'mailbox-ack' });
            }
            if (url === `${base}/api/v1/messages/remove`) {
                return jsonResponse({ removed: 0 });
            }
            throw new Error(`unexpected fetch ${url}`);
        });

        // A repeated ack must not report the ids it asked about as removed.
        expect(await keymaster.ackDidComm(['msg-1'], { name: 'Alice' })).toBe(0);
    });

    it('acknowledges when ack is left undefined, and only skips on an explicit false', async () => {
        const base = useDidCommGateway();
        const aliceDid = await keymaster.createId('Alice');
        await keymaster.createId('Bob');
        await keymaster.publishDidComm('https://alice.example/didcomm', 'Alice');
        await keymaster.publishDidComm('https://bob.example/didcomm', 'Bob');

        const packed = await keymaster.packDidComm(
            { type: 'https://x/1/msg', body: { text: 'hi' } },
            aliceDid,
            { name: 'Bob' }
        );

        const removeCalls: string[] = [];
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            const url = String(input);
            if (url === `${base}/api/v1/challenge`) {
                return jsonResponse({ challenge: 'mailbox-1' });
            }
            if (url === `${base}/api/v1/messages/fetch`) {
                return jsonResponse({ messages: [{ id: 'msg-ok', message: packed }] });
            }
            if (url === `${base}/api/v1/messages/remove`) {
                removeCalls.push(url);
                return jsonResponse({ removed: 1 });
            }
            throw new Error(`unexpected fetch ${url}`);
        });

        // undefined and null must both behave as "ack", so a JSON null arriving
        // through the API boundary cannot silently retain messages.
        await keymaster.receiveDidComm({ name: 'Alice', ack: undefined });
        expect(removeCalls).toHaveLength(1);

        await keymaster.receiveDidComm({ name: 'Alice', ack: null as any });
        expect(removeCalls).toHaveLength(2);

        await keymaster.receiveDidComm({ name: 'Alice', ack: false });
        expect(removeCalls).toHaveLength(2);
    });

    it('ackDidComm does not call the gateway for an empty id list', async () => {
        useDidCommGateway();
        await keymaster.createId('Alice');

        const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            throw new Error(`unexpected fetch ${String(input)}`);
        });

        expect(await keymaster.ackDidComm([], { name: 'Alice' })).toBe(0);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('ackDidComm rejects a non-array id list', async () => {
        useDidCommGateway();
        await keymaster.createId('Alice');

        await expect(keymaster.ackDidComm('msg-1' as any, { name: 'Alice' }))
            .rejects.toThrow('Invalid parameter: ids');
    });

    it('ackDidComm surfaces a failed remove call', async () => {
        const base = useDidCommGateway();
        await keymaster.createId('Alice');

        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            const url = String(input);
            if (url === `${base}/api/v1/challenge`) {
                return jsonResponse({ challenge: 'mailbox-ack' });
            }
            if (url === `${base}/api/v1/messages/remove`) {
                return jsonResponse({ error: 'nope' }, 500);
            }
            throw new Error(`unexpected fetch ${url}`);
        });

        await expect(keymaster.ackDidComm(['msg-1'], { name: 'Alice' }))
            .rejects.toThrow('DIDComm ack failed: 500');
    });

    it('deposits locally when the recipient mailbox lives on this node', async () => {
        // Sending to your own identity must not leave the node. With an
        // auto-discovered .onion endpoint, egress would mean a full Tor round trip
        // out and back -- and no delivery at all on a node running no Tor.
        const base = useDidCommGateway();
        const onion = 'http://abcdefghijklmnop.onion:4222/didcomm';
        (gatekeeper as any).getDidCommEndpoint = async () => onion;

        const aliceDid = await keymaster.createId('Alice');
        await keymaster.publishDidComm(onion, 'Alice');

        const posted: string[] = [];
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = String(input);
            posted.push(url);
            if (url === `${base}/api/v1/messages`) {
                expect(String(init?.body)).toContain('protected');
                return jsonResponse({ ids: ['local-1'] });
            }
            throw new Error(`unexpected fetch ${url}`);
        });

        await expect(
            keymaster.sendDidComm({ type: 'https://x/1/msg', body: {} }, aliceDid, { name: 'Alice' })
        ).resolves.toEqual(['local-1']);

        expect(posted).toEqual([`${base}/api/v1/messages`]);
        expect(posted).not.toContain(`${base}/api/v1/deliver`);
        expect(posted).not.toContain(`${base}/api/v1/challenge`);
    });

    it('still goes through the service when the recipient is on another node', async () => {
        const base = useDidCommGateway();
        (gatekeeper as any).getDidCommEndpoint = async () => 'https://mynode.example/didcomm';

        await keymaster.createId('Alice');
        const bobDid = await keymaster.createId('Bob');
        await keymaster.publishDidComm('https://mynode.example/didcomm', 'Alice');
        await keymaster.publishDidComm('https://othernode.example/didcomm', 'Bob');

        const posted: string[] = [];
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            const url = String(input);
            posted.push(url);
            if (url === `${base}/api/v1/challenge`) {
                return jsonResponse({ challenge: 'remote-challenge' });
            }
            if (url === `${base}/api/v1/deliver`) {
                return jsonResponse({ ids: ['remote-1'] });
            }
            throw new Error(`unexpected fetch ${url}`);
        });

        await expect(
            keymaster.sendDidComm({ type: 'https://x/1/msg', body: {} }, bobDid, { name: 'Alice' })
        ).resolves.toEqual(['remote-1']);

        expect(posted).toContain(`${base}/api/v1/deliver`);
        expect(posted).not.toContain(`${base}/api/v1/messages`);
    });

    it('sends through the service when a mediator is in the path, even on this node', async () => {
        // The Forward envelope is addressed to the mediator, not to us; depositing
        // it here would put an envelope this node cannot unpack in a local mailbox.
        const base = useDidCommGateway();
        const nodeEndpoint = 'https://mynode.example/didcomm';
        (gatekeeper as any).getDidCommEndpoint = async () => nodeEndpoint;

        await keymaster.createId('Alice');
        const mediatorDid = await keymaster.createId('Mediator');
        const bobDid = await keymaster.createId('Bob');
        await keymaster.publishDidComm(nodeEndpoint, 'Alice');
        await keymaster.publishDidComm(nodeEndpoint, 'Mediator');
        await keymaster.publishDidComm(nodeEndpoint, 'Bob', [mediatorDid]);

        const posted: string[] = [];
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            const url = String(input);
            posted.push(url);
            if (url === `${base}/api/v1/challenge`) {
                return jsonResponse({ challenge: 'mediated-challenge' });
            }
            if (url === `${base}/api/v1/deliver`) {
                return jsonResponse({ ids: ['mediated-1'] });
            }
            throw new Error(`unexpected fetch ${url}`);
        });

        await expect(
            keymaster.sendDidComm({ type: 'https://x/1/msg', body: {} }, bobDid, { name: 'Alice' })
        ).resolves.toEqual(['mediated-1']);

        expect(posted).toContain(`${base}/api/v1/deliver`);
        expect(posted).not.toContain(`${base}/api/v1/messages`);
    });

    it('carries the service error body into a failed delivery', async () => {
        // 502 alone cannot tell a missing Tor proxy from a recipient that rejected
        // the envelope; the reason lives in the body.
        const base = useDidCommGateway();
        await keymaster.createId('Alice');
        const bobDid = await keymaster.createId('Bob');
        await keymaster.publishDidComm('https://alice.example/didcomm', 'Alice');
        await keymaster.publishDidComm('https://bob.example/didcomm', 'Bob');

        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            const url = String(input);
            if (url === `${base}/api/v1/challenge`) {
                return jsonResponse({ challenge: 'delivery-challenge' });
            }
            if (url === `${base}/api/v1/deliver`) {
                return jsonResponse({ error: 'onion endpoint requires a Tor proxy (set ARCHON_DIDCOMM_TOR_PROXY)' }, 502);
            }
            throw new Error(`unexpected fetch ${url}`);
        });

        await expect(
            keymaster.sendDidComm({ type: 'https://x/1/msg', body: {} }, bobDid, { name: 'Alice' })
        ).rejects.toThrow(/502 \(onion endpoint requires a Tor proxy/);
    });

    it('still reports a failed delivery when the service sends no error body', async () => {
        const base = useDidCommGateway();
        await keymaster.createId('Alice');
        const bobDid = await keymaster.createId('Bob');
        await keymaster.publishDidComm('https://alice.example/didcomm', 'Alice');
        await keymaster.publishDidComm('https://bob.example/didcomm', 'Bob');

        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            const url = String(input);
            if (url === `${base}/api/v1/challenge`) {
                return jsonResponse({ challenge: 'delivery-challenge' });
            }
            if (url === `${base}/api/v1/deliver`) {
                return new Response('gateway timeout', { status: 504 });
            }
            throw new Error(`unexpected fetch ${url}`);
        });

        await expect(
            keymaster.sendDidComm({ type: 'https://x/1/msg', body: {} }, bobDid, { name: 'Alice' })
        ).rejects.toThrow(/failed: 504$/);
    });

    it('surfaces DIDComm gateway challenge failures clearly', async () => {
        const base = useDidCommGateway();
        await keymaster.createId('Alice');
        const bobDid = await keymaster.createId('Bob');
        await keymaster.publishDidComm('https://alice.example/didcomm', 'Alice');
        await keymaster.publishDidComm('https://bob.example/didcomm', 'Bob');

        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            if (String(input) === `${base}/api/v1/challenge`) {
                throw new TypeError('fetch failed');
            }
            throw new Error(`unexpected fetch ${String(input)}`);
        });

        await expect(
            keymaster.sendDidComm({ type: 'https://x/1/msg', body: {} }, bobDid, { name: 'Alice' })
        ).rejects.toThrow(/could not reach the DIDComm gateway/);
    });

    it('derives DIDComm gateway from the Gatekeeper client URL', async () => {
        const gatekeeperURL = 'https://drawbridge.example';
        (gatekeeper as any).url = gatekeeperURL;
        await keymaster.createId('Alice');
        const bobDid = await keymaster.createId('Bob');
        await keymaster.publishDidComm('https://alice.example/didcomm', 'Alice');
        await keymaster.publishDidComm('https://bob.example/didcomm', 'Bob');

        const requests: string[] = [];
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = String(input);
            requests.push(url);
            if (url === `${gatekeeperURL}/api/v1/capabilities`) {
                return jsonResponse({ didcomm: true });
            }
            if (url === `${gatekeeperURL}/didcomm/api/v1/challenge`) {
                return jsonResponse({ challenge: 'gatekeeper-url-challenge' });
            }
            if (url === `${gatekeeperURL}/didcomm/api/v1/deliver`) {
                expect(JSON.parse(String(init?.body)).endpoint).toBe('https://bob.example/didcomm');
                return jsonResponse({ ids: ['gatekeeper-url-msg'] });
            }
            throw new Error(`unexpected fetch ${url}`);
        });

        await expect(
            keymaster.sendDidComm({ type: 'https://x/1/msg', body: {} }, bobDid, { name: 'Alice' })
        ).resolves.toEqual(['gatekeeper-url-msg']);
        expect(requests).toContain(`${gatekeeperURL}/api/v1/capabilities`);
        expect(requests).toContain(`${gatekeeperURL}/didcomm/api/v1/challenge`);
    });
});

describe('node capability gating', () => {
    // The capability manifest is fetched once and memoized in _nodeCapabilities;
    // preset it here so the gate resolves without a network call.
    it('blocks sendDidComm when the node does not offer DIDComm', async () => {
        await keymaster.createId('Alice');
        (gatekeeper as any).url = 'http://node.test';
        (keymaster as any)._nodeCapabilities = { didcomm: false, lightning: true };

        await expect(
            keymaster.sendDidComm({ type: 'x', body: {} } as any, 'did:cid:bob')
        ).rejects.toThrow(/does not offer DIDComm/);
    });

    it('blocks Lightning when the node does not offer it', async () => {
        await keymaster.createId('Alice');
        (gatekeeper as any).url = 'http://node.test';
        (gatekeeper as any).createLightningWallet = async () => ({}); // pass requireDrawbridge
        (keymaster as any)._nodeCapabilities = { didcomm: true, lightning: false };

        await expect(keymaster.getLightningBalance()).rejects.toThrow(/does not offer Lightning/);
    });

    it('proceeds lazily when the node exposes no manifest', async () => {
        const alice = await keymaster.createId('Alice');
        (gatekeeper as any).url = 'http://node.test';
        (keymaster as any)._nodeCapabilities = null; // no manifest -> permissive

        // Gets past the gate, then fails for a different reason (unresolvable recipient).
        const err = await keymaster.sendDidComm({ type: 'x', body: {} } as any, alice).catch(e => e);
        expect(String(err)).not.toMatch(/does not offer/);
    });

    // The same signal the gates use, exposed so a wallet can hide a surface instead
    // of offering it and failing.
    it('reports the manifest and fetches it only once', async () => {
        const nodeURL = 'https://node.example';
        (gatekeeper as any).url = nodeURL;

        const requests: string[] = [];
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            requests.push(String(input));
            return jsonResponse({ didcomm: true, lightning: false, names: true });
        });

        await expect(keymaster.getNodeCapabilities()).resolves.toEqual({
            didcomm: true,
            lightning: false,
            names: true,
        });
        await keymaster.getNodeCapabilities();

        expect(requests).toEqual([`${nodeURL}/api/v1/capabilities`]);
    });

    it('reports null when the node serves no manifest', async () => {
        (gatekeeper as any).url = 'https://node.example';
        jest.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ error: 'not found' }, 404));

        await expect(keymaster.getNodeCapabilities()).resolves.toBeNull();
    });

    it('retries after a failed read instead of remembering it', async () => {
        const nodeURL = 'https://node.example';
        (gatekeeper as any).url = nodeURL;

        const replies: Array<() => Promise<Response>> = [
            async () => { throw new TypeError('fetch failed'); },
            async () => jsonResponse({ error: 'bad gateway' }, 502),
            async () => jsonResponse({ didcomm: true, lightning: true }),
        ];
        const requests: string[] = [];
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            requests.push(String(input));
            return replies[requests.length - 1]();
        });

        await expect(keymaster.getNodeCapabilities()).resolves.toBeNull();
        await expect(keymaster.getNodeCapabilities()).resolves.toBeNull();
        await expect(keymaster.getNodeCapabilities()).resolves.toEqual({ didcomm: true, lightning: true });
        await keymaster.getNodeCapabilities();

        expect(requests).toHaveLength(3);
    });

    it('remembers a node that serves no manifest', async () => {
        (gatekeeper as any).url = 'https://node.example';
        const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ error: 'not found' }, 404));

        await expect(keymaster.getNodeCapabilities()).resolves.toBeNull();
        await expect(keymaster.getNodeCapabilities()).resolves.toBeNull();

        expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('reports null when no node URL is configured', async () => {
        (gatekeeper as any).url = undefined;
        await expect(keymaster.getNodeCapabilities()).resolves.toBeNull();
    });
});

describe('credential exchange over DIDComm', () => {
    // #905: sendCredential posts a Notice carrying the credential's DID, which
    // only works for a did:cid subject -- issueCredential encrypts to the ISSUER
    // when the subject is foreign, so such a holder can neither resolve that DID
    // nor decrypt what it points at. DIDComm carries the credential itself, which
    // is the only way to reach them.
    const mockSchema = {
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { email: { type: 'string' } },
        required: ['email'],
    };

    async function issueTo(subject: string) {
        const schemaDid = await keymaster.createSchema(mockSchema);
        const bound = await keymaster.bindCredential(subject, { schema: schemaDid });
        return keymaster.issueCredential(bound);
    }

    it('sends the credential itself, not a reference to it', async () => {
        const base = useDidCommGateway();
        await keymaster.createId('Alice');
        const bob = await keymaster.createId('Bob');
        await keymaster.publishDidComm('https://alice.example/didcomm', 'Alice');
        await keymaster.publishDidComm('https://bob.example/didcomm', 'Bob');
        await keymaster.setCurrentId('Alice');

        const credentialDid = await issueTo(bob);

        let packed = '';
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = String(input);
            if (url === `${base}/api/v1/challenge`) {
                return jsonResponse({ challenge: 'credential-challenge' });
            }
            if (url === `${base}/api/v1/deliver`) {
                packed = JSON.parse(String(init?.body)).message;
                return jsonResponse({ ids: ['credential-1'] });
            }
            throw new Error(`unexpected fetch ${url}`);
        });

        await expect(keymaster.sendCredentialDidComm(credentialDid, bob, { name: 'Alice' }))
            .resolves.toEqual(['credential-1']);

        // Bob can read it because it was addressed to him, and what he gets is a
        // credential rather than a pointer.
        const { message } = await keymaster.unpackDidComm(packed, { name: 'Bob' });
        expect(message.type).toBe('https://didcomm.org/issue-credential/3.0/issue-credential');

        // The DID is named in the body, where the issue-credential protocol puts
        // it, and again inside the credential as its `id`. Those used to be
        // alternatives: an `id` written after signing would have broken the
        // proof, which covers every field but `proof` itself. issueCredential
        // now sets it before signing -- it re-signs once the asset exists and
        // its DID is known -- so the credential carries its own identifier and
        // still verifies (#108). The assertion below proves the second half.
        expect(message.body.credential_did).toBe(credentialDid);

        const attached = message.attachments[0].data.json;
        // Self-describing on the wire: a recipient holding only the attachment
        // knows which asset it came from, without trusting whoever handed it
        // over to have named it honestly.
        expect(attached.id).toBe(credentialDid);
        expect(attached.credentialSubject.id).toBe(bob);
        expect(attached.issuer).toBeDefined();
        // The signature travels with it, so a foreign holder can verify against
        // the issuer's DID without holding anything of ours. Asserting that a
        // proof is merely PRESENT would pass even if the transmitted credential
        // no longer matched what was signed, which is the whole point of sending
        // the credential rather than a reference.
        expect(attached.proof).toBeDefined();
        await expect(keymaster.verifyProof(attached)).resolves.toBe(true);
    });

    it('accepts a credential that arrived over DIDComm', async () => {
        await keymaster.createId('Alice');
        const bob = await keymaster.createId('Bob');
        await keymaster.setCurrentId('Alice');
        const credentialDid = await issueTo(bob);
        const vc = await keymaster.getCredential(credentialDid);

        await keymaster.setCurrentId('Bob');
        const message = {
            type: 'https://didcomm.org/issue-credential/3.0/issue-credential',
            body: { credential_did: credentialDid },
            attachments: [{ data: { json: vc } }],
        };

        await expect(keymaster.acceptCredentialDidComm(message)).resolves.toBe(true);
        await expect(keymaster.listCredentials()).resolves.toContain(credentialDid);
    });

    it('refuses a credential that is not the one it showed', async () => {
        // A sender can name one credential in the body and attach another. Both
        // must be genuinely issued to this holder for acceptCredential to take
        // them, so this is not forgery -- but storing something other than what
        // the user was shown is still wrong.
        //
        // The credential now names its own asset under the issuer's signature
        // (#108), so the two would disagree on a mismatch. Comparing the full
        // content catches strictly more: an attachment naming the right DID but
        // differing from what that DID holds is also refused.
        await keymaster.createId('Alice');
        const bob = await keymaster.createId('Bob');
        await keymaster.setCurrentId('Alice');
        const shown = await issueTo(bob);
        const named = await issueTo(bob);
        const shownVc = await keymaster.getCredential(shown);

        await keymaster.setCurrentId('Bob');
        const message = {
            type: 'https://didcomm.org/issue-credential/3.0/issue-credential',
            body: { credential_did: named },
            attachments: [{ data: { json: shownVc } }],
        };

        await expect(keymaster.acceptCredentialDidComm(message)).resolves.toBe(false);
        await expect(keymaster.listCredentials()).resolves.not.toContain(named);
    });

    it('declines a credential with no did:cid to resolve', async () => {
        // A credential from a foreign issuer carries no DID this wallet can look
        // up, so there is nothing to hold. Saying so is better than reporting a
        // success that stored nothing.
        await keymaster.createId('Alice');

        const foreign = {
            type: 'https://didcomm.org/issue-credential/3.0/issue-credential',
            body: { credential_did: 'https://university.example/credentials/1872' },
            attachments: [{ data: { json: {
                id: 'https://university.example/credentials/1872',
                issuer: 'did:web:university.example',
                credentialSubject: { id: 'did:key:z6Mk' },
            } } }],
        };

        await expect(keymaster.acceptCredentialDidComm(foreign)).resolves.toBe(false);
        await expect(keymaster.acceptCredentialDidComm({ body: {} })).resolves.toBe(false);
    });
});

describe('explicit DIDComm routing method references', () => {
    test.each(['valid', 'missing', 'wrong-type'])('handles %s routing keys before handing off delivery', async state => {
        useDidCommGateway();
        await keymaster.createId('Alice');
        const mediator = await keymaster.createId('Mediator');
        const bob = await keymaster.createId('Bob');
        await keymaster.publishDidComm('https://alice.example/didcomm', 'Alice');
        await keymaster.publishDidComm('https://mediator.example/didcomm', 'Mediator');
        const doc = await keymaster.resolveDID(mediator);
        const ka = doc.didDocument!.keyAgreement![0] as string;
        const validKid = ka.startsWith('#') ? `${mediator}${ka}` : ka;
        const operationMethod = doc.didDocument!.verificationMethod![0].id!;
        const wrongKid = operationMethod.startsWith('#') ? `${mediator}${operationMethod}` : operationMethod;
        const routingKey = state === 'valid' ? validKid : state === 'missing' ? `${mediator}#absent` : wrongKid;
        await keymaster.publishDidComm('https://bob.example/didcomm', 'Bob', [routingKey]);
        const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
            if (String(input).endsWith('/challenge')) return jsonResponse({ challenge: 'routing-challenge' });
            if (String(input).endsWith('/deliver')) return jsonResponse({ ids: ['routed'] });
            throw new Error(`unexpected fetch ${input}`);
        });
        const sending = keymaster.sendDidComm({ type: 'https://example.test/message', body: {} }, bob, { name: 'Alice' });
        if (state === 'valid') {
            await expect(sending).resolves.toEqual(['routed']);
            expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/deliver'))).toBe(true);
        } else {
            await expect(sending).rejects.toThrow(state === 'missing' ? 'not found' : 'not an X25519 key');
            expect(fetcher).not.toHaveBeenCalled();
        }
    });
});

test('failed endpoint discovery does not publish a partial DIDComm document', async () => {
    const did = await keymaster.createId('Alice');
    const before = (await keymaster.resolveDID(did)).didDocument;
    (gatekeeper as any).getDidCommEndpoint = async () => { throw new Error('gateway unavailable'); };
    await expect(keymaster.publishDidComm()).rejects.toThrow('gateway unavailable');
    expect((await keymaster.resolveDID(did)).didDocument).toEqual(before);
    // An explicit endpoint remains usable during discovery failure.
    await expect(keymaster.publishDidComm('https://alice.example/didcomm')).resolves.toBe(true);
});

describe('DIDComm delivery failure boundaries', () => {
    test.each(['json', 'text'])('reports local mailbox rejection (%s) without external delivery', async format => {
        const base = useDidCommGateway();
        const did = await keymaster.createId('Alice');
        const endpoint = 'https://node.example/didcomm';
        (gatekeeper as any).getDidCommEndpoint = async () => endpoint;
        await keymaster.publishDidComm(endpoint);
        const fetcher = jest.spyOn(globalThis, 'fetch').mockResolvedValue(format === 'json'
            ? jsonResponse({ error: 'mailbox full' }, 507) : new Response('unavailable', { status: 503 }));
        await expect(keymaster.sendDidComm({ body: {} }, did)).rejects.toThrow(
            format === 'json' ? '507 (mailbox full)' : '503');
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(fetcher.mock.calls[0][0]).toBe(`${base}/api/v1/messages`);
    });

    test.each(['receive', 'mediate'] as const)('%s reports fetch rejection without acknowledging messages', async method => {
        useDidCommGateway();
        await keymaster.createId('Alice');
        await keymaster.publishDidComm('https://alice.example/didcomm');
        const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation(async input =>
            String(input).endsWith('/challenge') ? jsonResponse({ challenge: 'fetch-challenge' }) : jsonResponse({}, 503));
        const result = method === 'receive' ? keymaster.receiveDidComm() : keymaster.mediateDidComm();
        await expect(result).rejects.toThrow('fetch failed: 503');
        expect(fetcher.mock.calls.map(([url]) => String(url).split('/').pop())).toEqual(['challenge', 'fetch']);
    });

    test('reports a rejected gateway challenge before fetching the mailbox', async () => {
        useDidCommGateway();
        await keymaster.createId('Alice');
        const fetcher = jest.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}, 429));
        await expect(keymaster.receiveDidComm()).rejects.toThrow('gateway challenge request returned 429');
        expect(fetcher).toHaveBeenCalledTimes(1);
    });

    test('a published key without a messaging endpoint cannot receive deliveries', async () => {
        useDidCommGateway();
        const did = await keymaster.createId('Alice');
        await keymaster.publishDidComm();
        const fetcher = jest.spyOn(globalThis, 'fetch');
        await expect(keymaster.sendDidComm({ body: {} }, did)).rejects.toThrow('has no DIDCommMessaging endpoint');
        expect(fetcher).not.toHaveBeenCalled();
    });

    test('failed endpoint discovery falls back to authenticated gateway delivery', async () => {
        const base = useDidCommGateway();
        const did = await keymaster.createId('Alice');
        await keymaster.publishDidComm('https://alice.example/didcomm');
        const discover = jest.fn<() => Promise<string>>().mockRejectedValue(new Error('discovery offline'));
        (gatekeeper as any).getDidCommEndpoint = discover;
        const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation(async input =>
            String(input).endsWith('/challenge') ? jsonResponse({ challenge: 'deliver-challenge' }) : jsonResponse({ ids: ['sent'] }));
        await expect(keymaster.sendDidComm({ body: {} }, did)).resolves.toEqual(['sent']);
        await expect(keymaster.sendDidComm({ body: {} }, did)).resolves.toEqual(['sent']);
        expect(discover).toHaveBeenCalledTimes(1);
        expect(fetcher.mock.calls.filter(([url]) => url === `${base}/api/v1/deliver`)).toHaveLength(2);
    });

    test('unpublishing DIDComm preserves unrelated services and signing authority', async () => {
        const did = await keymaster.createId('Alice');
        await keymaster.publishDidComm('https://alice.example/didcomm');
        const document = (await keymaster.resolveDID(did)).didDocument!;
        const other = { id: `${did}#other`, type: 'Example', serviceEndpoint: 'https://alice.example' };
        document.service!.push(other);
        await keymaster.updateDID(did, { didDocument: document });
        await keymaster.unpublishDidComm();
        const result = (await keymaster.resolveDID(did)).didDocument!;
        expect(result.service).toEqual([other]);
        expect(result.keyAgreement).toBeUndefined();
        expect(result.verificationMethod).toHaveLength(1);
        await expect(keymaster.addProof({ hello: 'world' })).resolves.toHaveProperty('proof');
    });
});

test.each(['missing', 'signing-key'])('rejects a recipient keyAgreement referencing %s', async state => {
    const did = await keymaster.createId('Alice');
    const document = (await keymaster.resolveDID(did)).didDocument!;
    document.keyAgreement = [state === 'missing' ? '#absent' : document.verificationMethod![0].id!];
    await keymaster.updateDID(did, { didDocument: document });
    await expect(keymaster.packDidComm({ body: {} }, did)).rejects.toThrow(
        state === 'missing' ? 'verification method not found' : 'not an X25519 key');
});

test('a mediator retains a valid Forward when the destination rejects it, then acknowledges a successful retry', async () => {
    useDidCommGateway();
    await keymaster.createId('Alice');
    const mediator = await keymaster.createId('Mediator');
    const bob = await keymaster.createId('Bob');
    await keymaster.publishDidComm('https://alice.example/didcomm', 'Alice');
    await keymaster.publishDidComm('https://mediator.example/didcomm', 'Mediator');
    await keymaster.publishDidComm('https://bob.example/didcomm', 'Bob', [mediator]);
    let forward: string;
    const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        if (String(input).endsWith('/challenge')) return jsonResponse({ challenge: 'forward-challenge' });
        forward = JSON.parse(String(init?.body)).message;
        return jsonResponse({ ids: ['forward'] });
    });
    await keymaster.sendDidComm({ body: { text: 'retry me' } }, bob, { name: 'Alice' });
    let accepts = false;
    fetcher.mockClear().mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.endsWith('/challenge')) return jsonResponse({ challenge: 'mediate-challenge' });
        if (url.endsWith('/fetch')) return jsonResponse({ messages: [{ id: 'forward', message: forward }] });
        if (url.endsWith('/messages')) return jsonResponse({}, accepts ? 200 : 503);
        if (url.endsWith('/remove')) {
            expect(JSON.parse(String(init?.body)).ids).toEqual(['forward']);
            return jsonResponse({});
        }
        throw new Error(`unexpected fetch ${url}`);
    });
    await expect(keymaster.mediateDidComm({ name: 'Mediator' })).resolves.toEqual({ relayed: 0, skipped: 1 });
    expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/remove'))).toBe(false);
    accepts = true;
    await expect(keymaster.mediateDidComm({ name: 'Mediator' })).resolves.toEqual({ relayed: 1, skipped: 0 });
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/remove'))).toHaveLength(1);
});
