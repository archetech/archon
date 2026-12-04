import { readFileSync } from 'node:fs';
import CipherNode from '@didcid/cipher/node';
import type { EcdsaJwkPublic } from '@didcid/cipher/types';

interface Vector {
    description: string;
    msgHash: string;
    signature: string;
    result: 'valid' | 'invalid' | 'error';
}

const fixture = JSON.parse(readFileSync(new URL('../fixtures/ecdsa-signature-vectors.json', import.meta.url), 'utf8')) as {
    publicJwk: EcdsaJwkPublic;
    vectors: Vector[];
};

const cipher = new CipherNode();

describe('shared ECDSA signature vectors', () => {
    it.each(fixture.vectors)('$description: $result', ({ msgHash, signature, result }) => {
        if (result === 'error') {
            expect(() => cipher.verifySig(msgHash, signature, fixture.publicJwk)).toThrow();
        } else {
            expect(cipher.verifySig(msgHash, signature, fixture.publicJwk)).toBe(result === 'valid');
        }
    });
});
