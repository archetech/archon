import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { gcm } from '@noble/ciphers/aes';
import { randomBytes } from '@noble/hashes/utils.js';

// The fewest PBKDF2 iterations a wallet is encrypted with. The Python
// Keymaster uses the same value (MIN_ITERATIONS in keymaster/crypto.py).
export const MIN_ITERATIONS = 100_000;
const IV_LEN = 12;
const SALT_LEN = 16;

let warnedBelowMinimum = false;

function environment(): Record<string, string | undefined> {
    return typeof process !== 'undefined' && process.env ? process.env : {};
}

// PBKDF2_ITERATIONS as configured, or undefined when it is unset or not a
// positive integer.
function configuredIterations(): number | undefined {
    const raw = environment().PBKDF2_ITERATIONS;
    if (!raw) {
        return undefined;
    }
    const parsed = parseInt(raw, 10);
    return !isNaN(parsed) && parsed > 0 ? parsed : undefined;
}

// The iteration count used to encrypt. PBKDF2_ITERATIONS can raise it above
// MIN_ITERATIONS; a lower value is used only when NODE_ENV is "test", so
// that test suites can encrypt wallets quickly.
export function encryptionIterations(): number {
    const configured = configuredIterations();
    if (configured === undefined) {
        return MIN_ITERATIONS;
    }
    if (configured >= MIN_ITERATIONS || environment().NODE_ENV === 'test') {
        return configured;
    }
    if (!warnedBelowMinimum) {
        warnedBelowMinimum = true;
        console.warn(`PBKDF2_ITERATIONS=${configured} is below the minimum of ${MIN_ITERATIONS}; encrypting with ${MIN_ITERATIONS}`);
    }
    return MIN_ITERATIONS;
}

// The iteration counts tried, in order, to decrypt. The count is not stored
// with the ciphertext, so a wallet encrypted with the configured count before
// the minimum applied is still read with that count.
function decryptionIterations(): number[] {
    const counts = [encryptionIterations()];
    const configured = configuredIterations();
    if (configured !== undefined && !counts.includes(configured)) {
        counts.push(configured);
    }
    return counts;
}

export async function encryptWithPassphrase(plaintext: string, pass: string) {
    const salt = randomBytes(SALT_LEN);
    const iv = randomBytes(IV_LEN);
    const key = await deriveKey(pass, salt, encryptionIterations());

    const cipher = gcm(key, iv);
    const ct = cipher.encrypt(new TextEncoder().encode(plaintext));

    return { salt: b64(salt), iv: b64(iv), data: b64(ct) };
}

export async function decryptWithPassphrase(blob: { salt: string; iv: string; data: string }, pass: string) {
    const salt = ub64(blob.salt);
    const iv = ub64(blob.iv);
    const data = ub64(blob.data);
    const counts = decryptionIterations();

    for (let i = 0; ; i++) {
        const key = await deriveKey(pass, salt, counts[i]);
        try {
            const pt = gcm(key, iv).decrypt(data);
            return new TextDecoder().decode(pt);
        }
        catch (error) {
            if (i === counts.length - 1) {
                throw error;
            }
        }
    }
}

const b64 = (buf: Uint8Array) => {
    return Buffer.from(buf).toString('base64');
}

const ub64 = (b64: string) => {
    return new Uint8Array(Buffer.from(b64, 'base64'));
}

async function deriveKey(pass: string, salt: Uint8Array, c: number): Promise<Uint8Array> {
    const enc = new TextEncoder();
    return pbkdf2Async(sha512, enc.encode(pass), salt, { c, dkLen: 32 });
}
