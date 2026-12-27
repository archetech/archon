import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { HDKey } from '@scure/bip32';
import * as secp from '@noble/secp256k1';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { hmac } from '@noble/hashes/hmac.js';
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { managedNonce } from '@noble/ciphers/webcrypto/utils'
import { bytesToUtf8, utf8ToBytes } from '@noble/ciphers/utils';
import { base64url } from 'multiformats/bases/base64';
import { Cipher, HDKeyJSON, EcdsaJwkPublic, EcdsaJwkPrivate, EcdsaJwkPair, OkpJwkPublic, OkpJwkPrivate, OkpJwkPair, Ed25519JwkPublic, Ed25519JwkPrivate, Ed25519JwkPair, NostrKeys } from './types.js';
import { buildJweCompact, parseJweCompact, isJweCompact } from './jwe.js';
import { slip10DerivePath } from './slip10.js';
import { bech32 } from 'bech32';
import canonicalizeModule from 'canonicalize';
const canonicalize = canonicalizeModule as unknown as (input: unknown) => string;

// Polyfill for synchronous signatures
secp.etc.hmacSha256Sync = (k: Uint8Array, ...m: Uint8Array[]): Uint8Array => hmac(sha256, k, secp.etc.concatBytes(...m));

// The BIP39 seed: PBKDF2-HMAC-SHA512 over the NFKD mnemonic, salted with
// "mnemonic", 2048 rounds. @scure/bip39's mnemonicToSeedSync computes the same
// bytes but rejects strings that are not 12-24 single-spaced words, and
// newWallet has always accepted any string, so a stored mnemonic may be one.
function bip39Seed(mnemonic: string): Uint8Array {
    return pbkdf2(sha512, utf8ToBytes(mnemonic.normalize('NFKD')), utf8ToBytes('mnemonic'), { c: 2048, dkLen: 64 });
}

export default abstract class CipherBase implements Cipher {
    // Only the source of randomness differs between environments; @scure/bip32
    // is pure JS, so derivation is shared rather than implemented per platform.
    abstract generateRandomSalt(): string;

    generateHDKey(mnemonic: string): HDKey {
        return HDKey.fromMasterSeed(bip39Seed(mnemonic));
    }

    // The BIP39 seed both curves derive from. BIP32 and SLIP-0010 build
    // different master nodes out of it, so one mnemonic backs every key without
    // any curve sharing material with another.
    mnemonicToSeed(mnemonic: string): Uint8Array {
        return bip39Seed(mnemonic);
    }

    // Ed25519 signing keys, on SLIP-0010's hardened-only ladder.
    deriveEd25519Jwk(seed: Uint8Array, path: string): Ed25519JwkPair {
        return this.generateEd25519Jwk(slip10DerivePath(seed, path));
    }

    // X25519 key agreement keys. Derived as Ed25519 and converted, which is the
    // relationship did:key already defines between a z6Mk verification key and
    // the key agreement key it resolves to -- so the pair stays inspectable
    // against that method rather than being a scheme of our own.
    deriveX25519Jwk(seed: Uint8Array, path: string): OkpJwkPair {
        return this.generateX25519Jwk(ed25519.utils.toMontgomerySecret(slip10DerivePath(seed, path)));
    }

    generateHDKeyJSON(json: HDKeyJSON): HDKey {
        return HDKey.fromJSON(json);
    }

    generateMnemonic(): string {
        return generateMnemonic(wordlist, 128);
    }

    generateJwk(privateKeyBytes: Uint8Array): EcdsaJwkPair {
        const compressedPublicKeyBytes = secp.getPublicKey(privateKeyBytes);
        const compressedPublicKeyHex = secp.etc.bytesToHex(compressedPublicKeyBytes);
        const curvePoints = secp.ProjectivePoint.fromHex(compressedPublicKeyHex);
        const uncompressedPublicKeyBytes = curvePoints.toRawBytes(false);
        const d = base64url.baseEncode(privateKeyBytes);
        const x = base64url.baseEncode(uncompressedPublicKeyBytes.subarray(1, 33));
        const y = base64url.baseEncode(uncompressedPublicKeyBytes.subarray(33, 65));

        const publicJwk: EcdsaJwkPublic = {
            kty: 'EC',
            crv: 'secp256k1',
            x,
            y
        };

        const privateJwk: EcdsaJwkPrivate = { ...publicJwk, d };

        return { publicJwk, privateJwk };
    }

    generateRandomJwk(): EcdsaJwkPair {
        const privKey = secp.utils.randomPrivateKey();
        return this.generateJwk(privKey);
    }

    // Derives an X25519 key-agreement keypair from 32 bytes of seed material
    // (e.g. an HD-derived private key on a dedicated branch). The seed is used
    // directly as the X25519 private scalar (clamping is applied internally),
    // so the same seed always yields the same keypair. Used for DIDComm.
    generateX25519Jwk(seedBytes: Uint8Array): OkpJwkPair {
        if (seedBytes.length !== 32) {
            throw new Error('X25519 seed must be 32 bytes');
        }
        const publicKeyBytes = x25519.getPublicKey(seedBytes);
        const x = base64url.baseEncode(publicKeyBytes);
        const d = base64url.baseEncode(seedBytes);

        const publicJwk: OkpJwkPublic = {
            kty: 'OKP',
            crv: 'X25519',
            x,
        };

        const privateJwk: OkpJwkPrivate = { ...publicJwk, d };

        return { publicJwk, privateJwk };
    }

    // Derives an Ed25519 signing keypair from 32 bytes of seed material, the
    // same way generateX25519Jwk derives a key-agreement one: the seed is the
    // Ed25519 private key, so an HD-derived branch always yields the same pair.
    generateEd25519Jwk(seedBytes: Uint8Array): Ed25519JwkPair {
        if (seedBytes.length !== 32) {
            throw new Error('Ed25519 seed must be 32 bytes');
        }

        const publicJwk: Ed25519JwkPublic = {
            kty: 'OKP',
            crv: 'Ed25519',
            x: base64url.baseEncode(ed25519.getPublicKey(seedBytes)),
        };

        const privateJwk: Ed25519JwkPrivate = { ...publicJwk, d: base64url.baseEncode(seedBytes) };

        return { publicJwk, privateJwk };
    }

    // Over the message bytes, not a hash of them: EdDSA hashes internally, and
    // eddsa-jcs-2022 signs the canonical document's digest as the message. This
    // is why the shape differs from signHash, which takes a hex digest.
    signEd25519(message: Uint8Array, privateJwk: Ed25519JwkPrivate): Uint8Array {
        return ed25519.sign(message, base64url.baseDecode(privateJwk.d));
    }

    verifyEd25519(message: Uint8Array, signature: Uint8Array, publicJwk: Ed25519JwkPublic): boolean {
        try {
            // Pinned explicitly, not left to noble's default, so a future
            // default change cannot move it. It is noble's cofactored rule; the
            // Python port's OpenSSL is uncofactored, so the two can disagree on
            // a torsion-bearing signature (a small-order key, or a crafted R
            // under an ordinary key) -- never on one a standard signer emits.
            // docs/scheme.md covers the divergence and why it is tolerated.
            return ed25519.verify(signature, message, base64url.baseDecode(publicJwk.x), { zip215: true });
        }
        catch {
            // A malformed signature or key is a failed verification, not a crash.
            return false;
        }
    }

    convertJwkToCompressedBytes(jwk: EcdsaJwkPublic): Uint8Array {
        const xBytes = base64url.baseDecode(jwk.x);
        const yBytes = base64url.baseDecode(jwk.y);
        const prefix = yBytes[yBytes.length - 1] % 2 === 0 ? 0x02 : 0x03;
        return new Uint8Array([prefix, ...xBytes]);
    }

    jwkToNostr(publicJwk: EcdsaJwkPublic): NostrKeys {
        const pubkeyBytes = Buffer.from(base64url.baseDecode(publicJwk.x));
        const pubkey = pubkeyBytes.toString('hex');
        const npub = bech32.encode('npub', bech32.toWords(pubkeyBytes), 1000);
        return { npub, pubkey };
    }

    nsecToJwk(nsec: string): EcdsaJwkPair {
        const decoded = bech32.decode(nsec, 1000);
        if (decoded.prefix !== 'nsec') {
            throw new Error('Invalid nsec prefix');
        }
        const privateKeyBytes = Buffer.from(bech32.fromWords(decoded.words));
        if (privateKeyBytes.length !== 32) {
            throw new Error('Invalid nsec payload');
        }
        return this.generateJwk(privateKeyBytes);
    }

    hashMessage(msg: string | Uint8Array): string {
        const hash = sha256(typeof msg === 'string' ? utf8ToBytes(msg) : msg);
        return Buffer.from(hash).toString('hex');
    }

    canonicalizeJSON(json: unknown): string {
        return canonicalize(json);
    }

    hashJSON(json: unknown): string {
        return this.hashMessage(this.canonicalizeJSON(json));
    }

    signHash(msgHash: string, privateJwk: EcdsaJwkPrivate): string {
        const privKey = base64url.baseDecode(privateJwk.d);
        const signature = secp.sign(msgHash, privKey);
        return signature.toCompactHex();
    }

    signSchnorr(msgHash: string, privateJwk: EcdsaJwkPrivate): string {
        const privKey = base64url.baseDecode(privateJwk.d);
        const msgHashBytes = Uint8Array.from(Buffer.from(msgHash, 'hex'));
        const sig = schnorr.sign(msgHashBytes, privKey);
        return Buffer.from(sig).toString('hex');
    }

    verifySchnorr(msgHash: string, sigHex: string, pubkeyHex: string): boolean {
        const hex = /^[0-9a-f]*$/;
        if (msgHash.length !== 64 || sigHex.length !== 128 || pubkeyHex.length !== 64
            || !hex.test(msgHash) || !hex.test(sigHex) || !hex.test(pubkeyHex)) {
            return false;
        }
        try {
            return schnorr.verify(
                Uint8Array.from(Buffer.from(sigHex, 'hex')),
                Uint8Array.from(Buffer.from(msgHash, 'hex')),
                Uint8Array.from(Buffer.from(pubkeyHex, 'hex')),
            );
        }
        catch {
            return false;
        }
    }

    jwkToNsec(privateJwk: EcdsaJwkPrivate): string {
        const privKeyBytes = base64url.baseDecode(privateJwk.d);
        return bech32.encode('nsec', bech32.toWords(Buffer.from(privKeyBytes)), 1000);
    }

    verifySig(msgHash: string, sigHex: string, publicJwk: EcdsaJwkPublic): boolean {
        const compressedPublicKeyBytes = this.convertJwkToCompressedBytes(publicJwk);
        const signature = secp.Signature.fromCompact(sigHex);
        return secp.verify(signature, msgHash, compressedPublicKeyBytes);
    }

    encryptBytes(recipientPubKey: EcdsaJwkPublic, data: Uint8Array): string {
        return buildJweCompact(recipientPubKey, data);
    }

    decryptBytes(recipientPrivKey: EcdsaJwkPrivate, ciphertext: string, legacyPubKey?: EcdsaJwkPublic): Uint8Array {
        if (isJweCompact(ciphertext)) {
            return parseJweCompact(recipientPrivKey, ciphertext);
        }
        if (legacyPubKey) {
            return this.decryptBytesLegacy(legacyPubKey, recipientPrivKey, ciphertext);
        }
        throw new Error('Cannot decrypt: not a JWE and no legacy public key provided. Pass legacyPubKey as the third argument for old ciphertext.');
    }

    encryptMessage(recipientPubKey: EcdsaJwkPublic, message: string): string {
        const data = utf8ToBytes(message);
        return this.encryptBytes(recipientPubKey, data);
    }

    decryptMessage(recipientPrivKey: EcdsaJwkPrivate, ciphertext: string, legacyPubKey?: EcdsaJwkPublic): string {
        const data = this.decryptBytes(recipientPrivKey, ciphertext, legacyPubKey);
        return bytesToUtf8(data);
    }

    decryptBytesLegacy(pubKey: EcdsaJwkPublic, privKey: EcdsaJwkPrivate, ciphertext: string): Uint8Array {
        const priv = base64url.baseDecode(privKey.d);
        const pub = this.convertJwkToCompressedBytes(pubKey);
        const ss = secp.getSharedSecret(priv, pub);
        const key = ss.slice(0, 32);
        const chacha = managedNonce(xchacha20poly1305)(key);
        const cipherdata = base64url.baseDecode(ciphertext);
        return chacha.decrypt(cipherdata);
    }

    decryptMessageLegacy(pubKey: EcdsaJwkPublic, privKey: EcdsaJwkPrivate, ciphertext: string): string {
        const data = this.decryptBytesLegacy(pubKey, privKey, ciphertext);
        return bytesToUtf8(data);
    }

    hasLeadingZeroBits(hexHash: string, bits: number): boolean {
        const binary = BigInt('0x' + hexHash).toString(2).padStart(hexHash.length * 4, '0');
        return binary.startsWith('0'.repeat(bits));
    }

    addProofOfWork(obj: object, difficulty: number): object {
        if (!Number.isInteger(difficulty) || difficulty < 0 || difficulty > 256) {
            throw new Error('Invalid difficulty: must be an integer between 0 and 256.');
        }

        let nonce = 0;

        while (true) {
            const candidate = {
                ...obj,
                pow: {
                    nonce: nonce.toString(16),
                    difficulty,
                }
            };
            const hash = this.hashJSON(candidate);

            if (this.hasLeadingZeroBits(hash, difficulty)) {
                return candidate;
            }

            nonce++;
        }
    }

    checkProofOfWork(obj: object): boolean {
        if (
            !obj ||
            typeof obj !== 'object' ||
            !('pow' in obj) ||
            typeof (obj as any).pow !== 'object' ||
            typeof (obj as any).pow.nonce !== 'string' ||
            typeof (obj as any).pow.difficulty !== 'number'
        ) {
            return false;
        }

        const hash = this.hashJSON(obj);

        return this.hasLeadingZeroBits(hash, (obj as any).pow.difficulty);
    }
}
