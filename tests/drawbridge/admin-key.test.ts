import { adminApiKeyProblem } from '../../services/drawbridge/server/src/v1-admin.ts';

// The entry point exits when this returns a reason; the rule is tested here
// because a route test builds the app without reaching main().
describe('Drawbridge admin key startup check', () => {
    it('refuses the sample.env placeholder', () => {
        const problem = adminApiKeyProblem('CHANGE_ME');

        expect(problem).toContain('sample placeholder CHANGE_ME');
        expect(problem).toContain('openssl rand -hex 32');
    });

    it('accepts an unset key, which authenticates nothing', () => {
        expect(adminApiKeyProblem('')).toBeNull();
    });

    it('accepts a generated key', () => {
        expect(adminApiKeyProblem('0'.repeat(64))).toBeNull();
    });
});
