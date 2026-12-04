import { readFileSync } from 'node:fs';
import type { EcdsaJwkPrivate } from '@didcid/cipher/types';
import { parseJweCompact } from '../../packages/cipher/src/jwe.ts';

interface Vector {
    description: string;
    jwe: string;
    plaintext?: string;
    error?: string | true;
}

const fixture = JSON.parse(readFileSync(new URL('../fixtures/jwe-header-vectors.json', import.meta.url), 'utf8')) as {
    privateJwk: EcdsaJwkPrivate;
    vectors: Vector[];
};

const decrypt = (jwe: string) => new TextDecoder().decode(parseJweCompact(fixture.privateJwk, jwe));

describe('shared JWE header vectors', () => {
    it.each(fixture.vectors)('$description', ({ jwe, plaintext, error }) => {
        if (plaintext !== undefined) {
            expect(decrypt(jwe)).toBe(plaintext);
        } else if (typeof error === 'string') {
            expect(() => decrypt(jwe)).toThrow(new Error(error));
        } else {
            expect(() => decrypt(jwe)).toThrow();
        }
    });
});
