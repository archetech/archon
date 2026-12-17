import CipherNode from '@didcid/cipher/node';
import type { EcdsaJwkPublic } from '@didcid/cipher/types';

// Publishing a DID's Lightning endpoint stores the invoice key that its
// invoices are made with, so only the DID's controller may publish or
// unpublish it. The Keymaster proves that with a Data Integrity proof
// (`archon-ecdsa-secp256k1-jcs-2026`, purpose `authentication`) over
//
//   { service: 'Lightning', action: 'publish', did, invoiceKey }
//   { service: 'Lightning', action: 'unpublish', did }
//
// where `did` is the full DID. The document is not sent: the mediator rebuilds
// it from the route and the request, so a proof made for one action, DID or
// invoice key does not verify for another. `tests/fixtures/lightning-publication-vectors.json`
// holds signed examples that both Keymaster ports and this verifier check.

export const PUBLICATION_PROOF_SUITE = 'archon-ecdsa-secp256k1-jcs-2026';

// How far `proof.created` may be from the mediator's clock, either way.
export const PUBLICATION_PROOF_WINDOW_MS = 5 * 60 * 1000;

export type PublicationAction = 'publish' | 'unpublish';

export class PublicationProofError extends Error {
    constructor(readonly status: 401 | 403, message: string) {
        super(message);
        this.name = 'PublicationProofError';
    }
}

export interface PublicationResolver {
    resolveDID(did: string, options?: { confirm?: boolean }): Promise<any>;
}

export function lightningPublication(action: PublicationAction, did: string, invoiceKey?: string): Record<string, string> {
    return action === 'publish'
        ? { service: 'Lightning', action, did, invoiceKey: invoiceKey as string }
        : { service: 'Lightning', action, did };
}

function absoluteKeyId(id: string, did: string): string {
    return id.startsWith('#') ? `${did}${id}` : id;
}

function suffixOf(did: string): string {
    return did.split(':').pop() as string;
}

const cipher = new CipherNode();

// Checks the proof and returns the DID it proves control of. `key` is the
// directory key the request names: the full DID or its suffix, which is what
// the Keymaster publishes under.
export async function verifyPublicationProof(options: {
    resolver: PublicationResolver;
    action: PublicationAction;
    key: string;
    invoiceKey?: string;
    proof: unknown;
    now: number;
}): Promise<string> {
    const { resolver, action, key, invoiceKey, now } = options;
    const proof = options.proof as Record<string, unknown> | undefined;

    if (!proof || typeof proof !== 'object' || Array.isArray(proof)) {
        throw new PublicationProofError(401, 'A proof of control of the DID is required');
    }

    const { type, cryptosuite, created, verificationMethod, proofPurpose, proofValue } = proof;

    if (type !== 'DataIntegrityProof'
        || cryptosuite !== PUBLICATION_PROOF_SUITE
        || proofPurpose !== 'authentication'
        || typeof created !== 'string'
        || typeof verificationMethod !== 'string'
        || typeof proofValue !== 'string'
        || '@context' in proof) {
        throw new PublicationProofError(403, 'The proof is not an authentication proof this node accepts');
    }

    const did = verificationMethod.split('#')[0];

    if (!did.startsWith('did:') || !verificationMethod.includes('#')) {
        throw new PublicationProofError(403, 'The proof does not name a key of a DID');
    }

    if (key !== did && key !== suffixOf(did)) {
        throw new PublicationProofError(403, 'The proof is not by the DID being published');
    }

    const signedAt = Date.parse(created);

    if (!Number.isFinite(signedAt) || Math.abs(now - signedAt) > PUBLICATION_PROOF_WINDOW_MS) {
        throw new PublicationProofError(403, 'The proof has expired or is dated in the future');
    }

    // Unpadded base64url of a 64-byte signature.
    if (!/^[A-Za-z0-9_-]{86}$/.test(proofValue)) {
        throw new PublicationProofError(403, 'The proof signature is malformed');
    }

    let doc: any;
    try {
        // The confirmed document, whose key the Keymaster signs with.
        doc = await resolver.resolveDID(did, { confirm: true });
    }
    catch {
        throw new PublicationProofError(403, 'The DID could not be resolved');
    }

    if (doc?.didDocumentMetadata?.deactivated || doc?.didDocument?.id !== did) {
        throw new PublicationProofError(403, 'The DID could not be resolved');
    }

    const target = absoluteKeyId(verificationMethod, did);
    const authentication: unknown[] = doc.didDocument.authentication || [];
    const methods: any[] = doc.didDocument.verificationMethod || [];
    const authorized = authentication.some(ref => typeof ref === 'string' && absoluteKeyId(ref, did) === target);
    const method = methods.find(vm => typeof vm?.id === 'string' && absoluteKeyId(vm.id, did) === target);
    const jwk = method?.publicKeyJwk;

    if (!authorized || jwk?.kty !== 'EC' || jwk?.crv !== 'secp256k1') {
        throw new PublicationProofError(403, 'The proof key is not an authentication key of the DID');
    }

    const { proofValue: _signature, ...config } = proof;
    void _signature;
    const unsecured = lightningPublication(action, did, invoiceKey);
    const digests = cipher.hashJSON(config) + cipher.hashJSON(unsecured);
    const msgHash = cipher.hashMessage(Uint8Array.from(Buffer.from(digests, 'hex')));

    let valid = false;
    try {
        valid = cipher.verifySig(msgHash, Buffer.from(proofValue, 'base64url').toString('hex'), jwk as EcdsaJwkPublic);
    }
    catch {
        valid = false;
    }

    if (!valid) {
        throw new PublicationProofError(403, 'The proof signature does not verify');
    }

    return did;
}
