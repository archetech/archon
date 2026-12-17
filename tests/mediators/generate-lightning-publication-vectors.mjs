// Signed examples of the proof a Keymaster sends with a request to publish or
// unpublish a DID's Lightning endpoint. The Lightning mediator's tests verify
// them, and both Keymaster ports check that they build the same signed
// document and digest.
//
// Run from the repo root after `npm run build`:
//   node tests/mediators/generate-lightning-publication-vectors.mjs
import { writeFileSync } from 'node:fs';
import CipherNode from '@didcid/cipher/node';

const OUTPUT = 'tests/fixtures/lightning-publication-vectors.json';
const SUITE = 'archon-ecdsa-secp256k1-jcs-2026';
const DID = 'did:cid:bagaaieratn3qejd6mr4y2bk3nliriafoyeftt2abqbyh5tqgjjsmwzfdsz2a';
const CREATED = '2026-12-17T12:00:00.000Z';

const cipher = new CipherNode();
const keypair = cipher.generateJwk(Buffer.alloc(32, 7));

function sign(document) {
    const config = {
        type: 'DataIntegrityProof',
        cryptosuite: SUITE,
        created: CREATED,
        verificationMethod: `${DID}#key-1`,
        proofPurpose: 'authentication',
    };
    const digests = cipher.hashJSON(config) + cipher.hashJSON(document);
    const digest = cipher.hashMessage(Uint8Array.from(Buffer.from(digests, 'hex')));
    const proofValue = Buffer.from(cipher.signHash(digest, keypair.privateJwk), 'hex').toString('base64url');

    return { document, digest, proof: { ...config, proofValue } };
}

const vectors = {
    did: DID,
    keypair,
    didDocument: {
        '@context': ['https://www.w3.org/ns/did/v1'],
        id: DID,
        verificationMethod: [{
            id: '#key-1',
            controller: DID,
            type: 'EcdsaSecp256k1VerificationKey2019',
            publicKeyJwk: keypair.publicJwk,
        }],
        authentication: ['#key-1'],
        assertionMethod: ['#key-1'],
        capabilityInvocation: ['#key-1'],
    },
    created: CREATED,
    cases: [
        { name: 'publish', action: 'publish', invoiceKey: 'a3f1c0de5e7b4d2f9e8c7b6a5d4c3b2a', ...sign({ service: 'Lightning', action: 'publish', did: DID, invoiceKey: 'a3f1c0de5e7b4d2f9e8c7b6a5d4c3b2a' }) },
        { name: 'unpublish', action: 'unpublish', ...sign({ service: 'Lightning', action: 'unpublish', did: DID }) },
    ],
};

writeFileSync(OUTPUT, `${JSON.stringify(vectors, null, 4)}\n`);
console.log(`wrote ${OUTPUT}`);
