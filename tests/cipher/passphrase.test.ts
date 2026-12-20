import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { jest } from '@jest/globals';
import { decryptWithPassphrase, encryptWithPassphrase, MIN_ITERATIONS } from '../../packages/cipher/src/passphrase.ts';

type Blob = { salt: string; iv: string; data: string };

const fixture = JSON.parse(readFileSync(new URL('../fixtures/passphrase-vectors.json', import.meta.url), 'utf8')) as {
    passphrase: string;
    plaintext: string;
    vectors: { iterations: number; blob: Blob }[];
};

// Decrypts with node:crypto at a given count, to see which count a blob was
// encrypted with independently of the code under test.
function decryptAt(blob: Blob, pass: string, iterations: number): string {
    const key = pbkdf2Sync(pass, Buffer.from(blob.salt, 'base64'), iterations, 32, 'sha512');
    const data = Buffer.from(blob.data, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(blob.iv, 'base64'));
    decipher.setAuthTag(data.subarray(data.length - 16));
    return Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]).toString('utf8');
}

function vector(iterations: number): Blob {
    return fixture.vectors.find(v => v.iterations === iterations)!.blob;
}

describe('passphrase encryption helpers', () => {
    const saved = { iterations: process.env.PBKDF2_ITERATIONS, nodeEnv: process.env.NODE_ENV };

    function setEnv(iterations: string | undefined, nodeEnv: string | undefined) {
        if (iterations === undefined) {
            delete process.env.PBKDF2_ITERATIONS;
        }
        else {
            process.env.PBKDF2_ITERATIONS = iterations;
        }
        if (nodeEnv === undefined) {
            delete process.env.NODE_ENV;
        }
        else {
            process.env.NODE_ENV = nodeEnv;
        }
    }

    beforeEach(() => {
        setEnv('1', 'test');
    });

    afterEach(() => {
        setEnv(saved.iterations, saved.nodeEnv);
        jest.restoreAllMocks();
    });

    it('encrypts and decrypts text with a passphrase', async () => {
        const encrypted = await encryptWithPassphrase('wallet secret', 'pass');

        expect(encrypted.salt).toBeTruthy();
        expect(encrypted.iv).toBeTruthy();
        expect(encrypted.data).toBeTruthy();
        await expect(decryptWithPassphrase(encrypted, 'pass')).resolves.toBe('wallet secret');
    });

    it('rejects decryption with the wrong passphrase', async () => {
        const encrypted = await encryptWithPassphrase('wallet secret', 'pass');

        await expect(decryptWithPassphrase(encrypted, 'wrong')).rejects.toThrow();
    });

    it('uses a count below the minimum in test mode', async () => {
        const encrypted = await encryptWithPassphrase('fast secret', 'pass');

        expect(decryptAt(encrypted, 'pass', 1)).toBe('fast secret');
        await expect(decryptWithPassphrase(vector(1), fixture.passphrase)).resolves.toBe(fixture.plaintext);
    });

    it('encrypts with the minimum when the count is not configured', async () => {
        setEnv(undefined, 'production');
        const encrypted = await encryptWithPassphrase('default secret', 'pass');

        expect(decryptAt(encrypted, 'pass', MIN_ITERATIONS)).toBe('default secret');
        await expect(decryptWithPassphrase(vector(MIN_ITERATIONS), fixture.passphrase)).resolves.toBe(fixture.plaintext);
    });

    it('encrypts with the minimum when the configured count is not a number', async () => {
        setEnv('invalid', 'test');
        const encrypted = await encryptWithPassphrase('fallback secret', 'pass');

        expect(decryptAt(encrypted, 'pass', MIN_ITERATIONS)).toBe('fallback secret');
    });

    it('does not encrypt with fewer than the minimum outside test mode', async () => {
        setEnv('1', undefined);
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const encrypted = await encryptWithPassphrase('wallet secret', 'pass');

        expect(decryptAt(encrypted, 'pass', MIN_ITERATIONS)).toBe('wallet secret');
        await expect(decryptWithPassphrase(encrypted, 'pass')).resolves.toBe('wallet secret');
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0][0])).toContain('below the minimum');
    });

    it('still decrypts a wallet encrypted with the configured count below the minimum', async () => {
        setEnv('1', 'production');

        await expect(decryptWithPassphrase(vector(1), fixture.passphrase)).resolves.toBe(fixture.plaintext);
        await expect(decryptWithPassphrase(vector(MIN_ITERATIONS), fixture.passphrase)).resolves.toBe(fixture.plaintext);
        await expect(decryptWithPassphrase(vector(1), 'wrong')).rejects.toThrow();
    });

    it('encrypts and decrypts with a configured count above the minimum', async () => {
        setEnv('150000', 'production');
        const encrypted = await encryptWithPassphrase('strong secret', 'pass');

        expect(decryptAt(encrypted, 'pass', 150000)).toBe('strong secret');
        await expect(decryptWithPassphrase(vector(150000), fixture.passphrase)).resolves.toBe(fixture.plaintext);
    });
});
