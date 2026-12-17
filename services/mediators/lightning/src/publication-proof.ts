import CipherNode from '@didcid/cipher/node';
import type { EcdsaJwkPublic } from '@didcid/cipher/types';
import { GatekeeperTimeoutError, GatekeeperUnavailableError } from '@didcid/clients/gatekeeper';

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
//
// A deactivated DID has no key to sign with, and nobody can publish for it, so
// anyone may remove its entry: an unpublish with no proof that names the full
// DID as `deactivated` is accepted when the DID's confirmed document is
// deactivated.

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

// Resolves the confirmed document, whose key the Keymaster signs with. A DID
// that does not resolve is refused; a Gatekeeper that does not answer is the
// node's failure, not the caller's, so that error is passed on.
async function confirmedDocument(resolver: PublicationResolver, did: string): Promise<any> {
    try {
        return await resolver.resolveDID(did, { confirm: true });
    }
    catch (error) {
        if (error instanceof GatekeeperUnavailableError || error instanceof GatekeeperTimeoutError) {
            throw error;
        }
        throw new PublicationProofError(403, 'The DID could not be resolved');
    }
}

function namesKey(key: string, did: string): boolean {
    return key === did || key === suffixOf(did);
}

// Checks the request and returns the DID it may publish or unpublish. `key` is
// the directory key the request names: the full DID or its suffix, which is
// what the Keymaster publishes under. Everything that can be checked without
// the DID's document is checked before `getResolver` is called, so a request
// that cannot succeed is refused without waiting for the Gatekeeper.
export async function verifyPublicationProof(options: {
    getResolver: () => Promise<PublicationResolver>;
    action: PublicationAction;
    key: string;
    invoiceKey?: string;
    proof: unknown;
    deactivated?: unknown;
    now: number;
}): Promise<string> {
    const { getResolver, action, key, invoiceKey, deactivated, now } = options;
    const proof = options.proof as Record<string, unknown> | undefined;

    if (proof === undefined && action === 'unpublish' && deactivated !== undefined) {
        if (typeof deactivated !== 'string' || !deactivated.startsWith('did:') || !namesKey(key, deactivated)) {
            throw new PublicationProofError(403, 'The deactivated DID named is not the DID being unpublished');
        }

        const doc = await confirmedDocument(await getResolver(), deactivated);

        if (!doc?.didDocumentMetadata?.deactivated) {
            throw new PublicationProofError(401, 'The DID is not deactivated; a proof of control of the DID is required');
        }

        return deactivated;
    }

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

    if (!namesKey(key, did)) {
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

    const doc = await confirmedDocument(await getResolver(), did);

    if (doc?.didDocumentMetadata?.deactivated) {
        if (action === 'unpublish') {
            return did;
        }
        throw new PublicationProofError(403, 'The DID is deactivated');
    }

    if (doc?.didDocument?.id !== did) {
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
