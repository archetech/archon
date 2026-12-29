import { InvalidParameterError } from '@didcid/common/errors';
import { chacha20 } from '@noble/ciphers/chacha';
import { equalBytes } from '@noble/ciphers/utils';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { expand, extract } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, hexToBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { base64pad } from 'multiformats/bases/base64';

// NIP-44 v2 with the two-byte length prefix (1 to 65535 UTF-8 bytes).
export function conversationKey(secret: Uint8Array, peer: string): Uint8Array {
    if (typeof peer !== 'string' || !/^[0-9a-f]{64}$/.test(peer)) {
        throw new InvalidParameterError('peer');
    }
    let shared;
    try {
        shared = secp256k1.getSharedSecret(secret, hexToBytes('02' + peer));
    } catch {
        throw new InvalidParameterError('peer');
    }
    // Use only the x coordinate of the compressed ECDH point.
    return extract(sha256, shared.subarray(1), utf8ToBytes('nip44-v2'));
}

function paddedLength(length: number): number {
    if (length <= 32) return 32;
    const chunk = Math.max(32, 2 ** Math.ceil(Math.log2(length)) / 8);
    return chunk * Math.ceil(length / chunk);
}

function messageKeys(key: Uint8Array, nonce: Uint8Array) {
    const bytes = expand(sha256, key, nonce, 76);
    return { key: bytes.subarray(0, 32), iv: bytes.subarray(32, 44), mac: bytes.subarray(44) };
}

export function encrypt(key: Uint8Array, plaintext: string, nonce = randomBytes(32)): string {
    // A lone surrogate is not text: TextEncoder would replace it with U+FFFD
    // and encrypt a different message. The Python Keymaster refuses it too.
    if (typeof plaintext !== 'string' || !plaintext || plaintext.length > 65535 || /\p{Surrogate}/u.test(plaintext)) {
        throw new InvalidParameterError('plaintext');
    }
    const text = utf8ToBytes(plaintext);
    if (text.length > 65535) throw new InvalidParameterError('plaintext');
    const padded = new Uint8Array(2 + paddedLength(text.length));
    new DataView(padded.buffer).setUint16(0, text.length);
    padded.set(text, 2);
    const keys = messageKeys(key, nonce);
    const body = concatBytes(nonce, chacha20(keys.key, keys.iv, padded));
    return base64pad.baseEncode(concatBytes(Uint8Array.of(2), body, hmac(sha256, keys.mac, body)));
}

export function decrypt(key: Uint8Array, ciphertext: string): string {
    // Bound the decoder before allocating. The largest padded body is 65536 bytes.
    if (typeof ciphertext !== 'string' || ciphertext.length < 132 || ciphertext.length > 87472) {
        throw new InvalidParameterError('ciphertext');
    }
    let payload;
    try {
        payload = base64pad.baseDecode(ciphertext);
    } catch {
        throw new InvalidParameterError('ciphertext');
    }
    if (payload.length < 99 || payload[0] !== 2 || base64pad.baseEncode(payload) !== ciphertext) {
        throw new InvalidParameterError('ciphertext');
    }
    const keys = messageKeys(key, payload.subarray(1, 33));
    const expected = hmac(sha256, keys.mac, payload.subarray(1, -32));
    if (!equalBytes(expected, payload.subarray(-32))) throw new InvalidParameterError('ciphertext');

    const padded = chacha20(keys.key, keys.iv, payload.subarray(33, -32));
    const length = padded[0] * 256 + padded[1];
    if (!length || padded.length !== 2 + paddedLength(length)) {
        throw new InvalidParameterError('ciphertext');
    }
    try {
        return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(padded.subarray(2, 2 + length));
    } catch {
        throw new InvalidParameterError('ciphertext');
    }
}
