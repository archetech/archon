import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { chacha20poly1305 } from '@noble/ciphers/chacha';
import { base64url } from 'multiformats/bases/base64';
import type { OwnedEntry, OwnedStore } from './types.js';

// The keys of a wallet's owned-asset store, all derived from the wallet's BIP39
// seed with HKDF-SHA256, one label for each use. They do not depend on the
// passphrase, so changing it changes none of them. The Python Keymaster derives
// the same keys (keymaster/owned.py).
export interface OwnedKeys {
    fingerprint: string;
    identity: KeyedHash;
    entry: KeyedHash;
    value: Uint8Array;
}

// HMAC-SHA256 under one key, keyed once and copied for each message.
type KeyedHash = ReturnType<typeof hmac.create>;

const LABEL = 'archon-keymaster-owned';
const HASH_BYTES = 16;
const NONCE_BYTES = 12;

function derive(seed: Uint8Array, use: string): Uint8Array {
    return hkdf(sha256, seed, undefined, utf8ToBytes(`${LABEL}/${use}`), 32);
}

function keyedHash(key: KeyedHash, text: string): string {
    return bytesToHex(key.clone().update(utf8ToBytes(text)).digest().slice(0, HASH_BYTES));
}

export function ownedKeys(seed: Uint8Array): OwnedKeys {
    return {
        fingerprint: keyedHash(hmac.create(sha256, derive(seed, 'fingerprint')), 'wallet'),
        identity: hmac.create(sha256, derive(seed, 'identity')),
        entry: hmac.create(sha256, derive(seed, 'entry')),
        value: derive(seed, 'value'),
    };
}

// The part of an entry's key that names its identity: the same for every asset
// of the identity, so an identity's entries are listed by it.
export function ownedPrefix(keys: OwnedKeys, identity: string): string {
    return keyedHash(keys.identity, identity);
}

// The rest of an entry's key: a keyed hash of the identity and the asset together.
export function ownedEntryKey(keys: OwnedKeys, identity: string, asset: string): string {
    return keyedHash(keys.entry, `${identity} ${asset}`);
}

// An entry for `asset` under `identity`. Its value is the asset's DID encrypted
// with ChaCha20-Poly1305 under a random 12-byte nonce, with the identity's DID
// as associated data, so a value cannot be moved under another identity.
export function sealOwned(keys: OwnedKeys, identity: string, asset: string): OwnedEntry {
    const nonce = randomBytes(NONCE_BYTES);
    const sealed = chacha20poly1305(keys.value, nonce, utf8ToBytes(identity)).encrypt(utf8ToBytes(asset));
    const value = new Uint8Array(nonce.length + sealed.length);
    value.set(nonce);
    value.set(sealed, nonce.length);

    return {
        prefix: ownedPrefix(keys, identity),
        entry: ownedEntryKey(keys, identity, asset),
        value: base64url.baseEncode(value),
    };
}

// The asset DID an entry's value holds, or null when it was not sealed for
// this identity under these keys.
export function openOwned(keys: OwnedKeys, identity: string, value: string): string | null {
    try {
        const bytes = base64url.baseDecode(value);
        const nonce = bytes.slice(0, NONCE_BYTES);
        const plain = chacha20poly1305(keys.value, nonce, utf8ToBytes(identity)).decrypt(bytes.slice(NONCE_BYTES));
        return new TextDecoder('utf-8', { fatal: true }).decode(plain);
    }
    catch {
        return null;
    }
}

// Every asset an identity's entries hold, sorted by DID. An entry's key
// determines the asset it holds, so `opened` may keep the asset of each key
// already opened under these keys, and those entries are not decrypted again.
export async function listOwnedAssets(
    store: OwnedStore,
    keys: OwnedKeys,
    identity: string,
    opened?: Map<string, string>,
): Promise<string[]> {
    const prefix = ownedPrefix(keys, identity);
    const entries = await store.listOwned(prefix);
    const assets: string[] = [];
    for (const entry of entries) {
        const key = prefix + entry.entry;
        let asset = opened?.get(key) ?? null;
        if (asset === null) {
            asset = openOwned(keys, identity, entry.value);
            // A value copied onto another entry's key opens, but does not
            // match that key, and is ignored.
            if (asset !== null && ownedEntryKey(keys, identity, asset) !== entry.entry) {
                asset = null;
            }
            if (asset !== null) {
                opened?.set(key, asset);
            }
        }
        if (asset !== null) {
            assets.push(asset);
        }
    }
    return assets.sort(compareDids);
}

// The order in which assets are listed on every backend and in both ports:
// by the UTF-16 code units of the DID, which for the ASCII of a DID is the
// order of its bytes.
export function compareDids(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}
