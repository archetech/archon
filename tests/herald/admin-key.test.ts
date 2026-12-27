import { adminApiKeyProblem, redactSecretParam, webhookSecretProblem } from '../../services/herald/server/src/config.ts';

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

// index.ts throws at startup when this returns a reason.
describe('Herald inbound email webhook startup check', () => {
    it('refuses SendGrid without a webhook secret', () => {
        expect(webhookSecretProblem('SG.key', '')).toContain('ARCHON_HERALD_WEBHOOK_SECRET must be set');
    });

    it('accepts SendGrid with a webhook secret', () => {
        expect(webhookSecretProblem('SG.key', 'hook-secret')).toBeNull();
    });

    it('accepts no SendGrid, which leaves the webhook answering 404', () => {
        expect(webhookSecretProblem('', '')).toBeNull();
    });
});

describe('Herald request log URL', () => {
    it('replaces the webhook secret and keeps the rest', () => {
        expect(redactSecretParam('/api/inbound-email?secret=hook-secret')).toBe('/api/inbound-email?secret=[redacted]');
        expect(redactSecretParam('/api/inbound-email?a=1&SECRET=x&b=2')).toBe('/api/inbound-email?a=1&SECRET=[redacted]&b=2');
        expect(redactSecretParam('/api/lnurlp/alice/callback?amount=21000&nostr=%7B%22kind%22%3A9734%7D')).toBe('/api/lnurlp/alice/callback?amount=21000&nostr=[redacted]');
        expect(redactSecretParam('/api/name/secret=x')).toBe('/api/name/secret=x');
    });
});
