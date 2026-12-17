import { adminApiKeyProblem } from '../../services/herald/server/src/config.ts';

// index.ts throws at startup when this returns a reason.
describe('Herald admin key startup check', () => {
    it('refuses the sample.env placeholder', () => {
        const problem = adminApiKeyProblem('CHANGE_ME');

        expect(problem).toContain('sample placeholder CHANGE_ME');
        expect(problem).toContain('openssl rand -hex 32');
    });

    it('accepts an unset key, which leaves the admin routes refused', () => {
        expect(adminApiKeyProblem('')).toBeNull();
    });

    it('accepts a generated key', () => {
        expect(adminApiKeyProblem('0'.repeat(64))).toBeNull();
    });
});
