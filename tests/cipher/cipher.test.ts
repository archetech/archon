import CipherNode from '@didcid/cipher/node';
import { ProofOfWork } from '@didcid/cipher/types';
import { ExpectedExceptionError } from '@didcid/common/errors';

const cipher = new CipherNode();

const mockObject = {
    name: 'Bob',
    age: 42
};

describe('HD key helpers', () => {
    it('restores an HD key from its JSON form', () => {
        const mnemonic = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
        const hdkey = cipher.generateHDKey(mnemonic);

        expect(cipher.generateHDKeyJSON(hdkey.toJSON()).publicExtendedKey)
            .toBe(hdkey.publicExtendedKey);
    });
});

describe('addProofOfWork', () => {
    it('should add valid PoW to an object', async () => {
        const difficulty = 8;
        const result = cipher.addProofOfWork(mockObject, difficulty) as { pow: ProofOfWork };

        expect(result).toHaveProperty('pow');
        expect(result.pow.difficulty).toBe(difficulty);

        const hash = cipher.hashJSON(result);
        expect(cipher.hasLeadingZeroBits(hash, difficulty)).toBe(true);
    });

    it('should add valid PoW with specified difficulty', async () => {
        for (let difficulty = 1; difficulty <= 12; difficulty++) {
            const result = cipher.addProofOfWork(mockObject, difficulty) as { pow: ProofOfWork };

            expect(result).toHaveProperty('pow');
            expect(result.pow.difficulty).toBe(difficulty);

            const hash = cipher.hashJSON(result);
            expect(cipher.hasLeadingZeroBits(hash, difficulty)).toBe(true);
        }
    });

    it('should throw exception on difficulty out of range', async () => {
        try {
            cipher.addProofOfWork(mockObject, -1);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid difficulty: must be an integer between 0 and 256.');
        }

        try {
            cipher.addProofOfWork(mockObject, 512);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid difficulty: must be an integer between 0 and 256.');
        }
    });
});

describe('checkProofOfWork', () => {
    it('should return true if PoW is valid', async () => {
        const difficulty = 8;
        const result = cipher.addProofOfWork(mockObject, difficulty) as { pow: ProofOfWork };
        const isValid = cipher.checkProofOfWork(result);

        expect(isValid).toBe(true);
    });

    it('should return false if PoW is not valid', async () => {
        const difficulty = 8;
        const result = cipher.addProofOfWork(mockObject, difficulty) as { pow: ProofOfWork };

        result.pow.difficulty = 20; // tamper with difficulty
        const isValid = cipher.checkProofOfWork(result);

        expect(isValid).toBe(false);
    });

    it('should return false if PoW missing', async () => {
        const result = cipher.checkProofOfWork(mockObject);
        expect(result).toBe(false);
    });

    it('should return false for invalid object', async () => {
        const result = cipher.checkProofOfWork({});
        expect(result).toBe(false);
    });
});

describe('verifySchnorr', () => {
    const keypair = cipher.generateRandomJwk();
    const pubkey = cipher.jwkToNostr(keypair.publicJwk).pubkey;
    const hash = cipher.hashMessage('event');

    it('accepts a signature by the key over the hash', () => {
        expect(cipher.verifySchnorr(hash, cipher.signSchnorr(hash, keypair.privateJwk), pubkey)).toBe(true);
    });

    it('accepts the BIP-340 test vector 0', () => {
        expect(cipher.verifySchnorr(
            '0000000000000000000000000000000000000000000000000000000000000000',
            'e907831f80848d1069a5371b402410364bdf1c5f8307b0084c55f1ce2dca821525f66a4a85ea8b71e482a74f382d2ce5ebeee8fdb2172f477df4900d310536c0',
            'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
        )).toBe(true);
    });

    it('refuses another hash, another key, and malformed input', () => {
        const sig = cipher.signSchnorr(hash, keypair.privateJwk);
        const other = cipher.jwkToNostr(cipher.generateRandomJwk().publicJwk).pubkey;
        expect(cipher.verifySchnorr(cipher.hashMessage('other'), sig, pubkey)).toBe(false);
        expect(cipher.verifySchnorr(hash, sig, other)).toBe(false);
        expect(cipher.verifySchnorr(hash, sig.slice(2), pubkey)).toBe(false);
        expect(cipher.verifySchnorr(hash, sig.toUpperCase(), pubkey)).toBe(false);
        expect(cipher.verifySchnorr(hash, sig, 'ff'.repeat(32))).toBe(false);
    });
});
