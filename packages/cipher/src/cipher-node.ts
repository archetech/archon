import { base64url } from 'multiformats/bases/base64';
import { createHash, createPublicKey, randomBytes, verify, KeyObject } from 'crypto';
import { Signature } from '@noble/secp256k1';
import CipherBase from './cipher-base.js';
import { Cipher, EcdsaJwkPublic } from './types.js';

// SubjectPublicKeyInfo for id-ecPublicKey / secp256k1, with a compressed point.
const SECP256K1_SPKI = Buffer.from('3036301006072a8648ce3d020106052b8104000a032200', 'hex');

// The number of verification results kept by one instance.
export const VERIFICATION_MEMO_SIZE = 4096;

export default class CipherNode extends CipherBase implements Cipher {
    private readonly verificationKeys = new Map<string, KeyObject>();
    // Results of verifyMessage, keyed by the SHA-256 of the message, the
    // signature as given and the compressed key. Verification is a pure
    // function of these, so a repeated verification returns the stored result.
    private readonly verifications = new Map<string, boolean>();

    get verificationMemoSize(): number {
        return this.verifications.size;
    }

    // The message before SHA-256, unlike verifySig which accepts a digest.
    // OpenSSL hashes these bytes once and verifies the existing compact ECDSA proof.
    async verifyMessage(message: string | Uint8Array, sigHex: string, publicJwk: EcdsaJwkPublic): Promise<boolean> {
        const compressed = this.convertJwkToCompressedBytes(publicJwk);
        const signature = Signature.fromCompact(sigHex);
        // OpenSSL accepts high-S signatures; Archon's existing verifier does not.
        if (signature.hasHighS()) return false;
        const id = Buffer.from(compressed).toString('hex');
        const memoKey = `${createHash('sha256').update(message).digest('hex')}:${sigHex}:${id}`;
        const known = this.verifications.get(memoKey);
        if (known !== undefined) {
            // Most recently used entries are evicted last.
            this.verifications.delete(memoKey);
            this.verifications.set(memoKey, known);
            return known;
        }
        try {
            let key = this.verificationKeys.get(id);
            if (!key) {
                // Use x plus y parity, exactly as verifySig does. Importing the
                // original JWK would change validation of its supplied y coordinate.
                key = createPublicKey({
                    key: Buffer.concat([SECP256K1_SPKI, compressed]),
                    format: 'der',
                    type: 'spki',
                });
                if (this.verificationKeys.size >= 1024) {
                    this.verificationKeys.delete(this.verificationKeys.keys().next().value!);
                }
                this.verificationKeys.set(id, key);
            }
            const result = await new Promise<{ valid: boolean; error: boolean }>(resolve => {
                verify('sha256', Buffer.from(message), { key, dsaEncoding: 'ieee-p1363' }, signature.toCompactRawBytes(),
                    (error, valid) => resolve({ valid: !error && valid, error: !!error }));
            });
            // Only a completed verification is stored; an error is computed again.
            if (!result.error) {
                if (this.verifications.size >= VERIFICATION_MEMO_SIZE) {
                    this.verifications.delete(this.verifications.keys().next().value!);
                }
                this.verifications.set(memoKey, result.valid);
            }
            return result.valid;
        } catch {
            return false;
        }
    }

    generateRandomSalt(): string {
        return base64url.encode(randomBytes(32));
    }
}
