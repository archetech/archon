import express from 'express';
import pino from 'pino';
import pinoHttp from 'pino-http';
import request from 'supertest';
import { Writable } from 'stream';

import {
    REDACTED_LOG_PATHS,
    devRequestLog,
    redactLoggedUrl,
    requestLogOptions,
} from '../../services/drawbridge/server/src/log-redaction.ts';

// Drawbridge's production request log records headers; secrets in them (Poppy
// access tokens, proofs and Session JWTs, cookies, codes in redirects) are
// redacted.
describe('request log redaction', () => {
    it('logs secret-bearing headers as redacted and keeps the rest', async () => {
        const lines: string[] = [];
        const stream = new Writable({ write(chunk, _enc, done) { lines.push(chunk.toString()); done(); } });
        const app = express();
        app.use((pinoHttp as any)({ logger: pino(stream), redact: { paths: REDACTED_LOG_PATHS, censor: '[redacted]' } }));
        app.get('/names/poppy/authorize', (_req, res) => {
            res.cookie('poppy_sgn_1', 'browser-secret');
            res.redirect(303, 'https://agent.example/cb?code=pac_secret&iss=x');
        });

        await request(app).get('/names/poppy/authorize')
            .set('Authorization', 'DPoP pat_secret')
            .set('DPoP', 'eyJproof')
            .set('Poppy-Session', 'eyJsession')
            .set('Cookie', 'connect.sid=s3cret')
            .set('X-Archon-Admin-Key', 'admin-secret')
            .set('X-Cashu', 'cashuBspendable-token')
            .set('User-Agent', 'test-agent');

        const log = lines.join('');
        for (const secret of ['pat_secret', 'eyJproof', 'eyJsession', 's3cret', 'admin-secret', 'browser-secret', 'pac_secret', 'cashuBspendable-token']) {
            expect(log).not.toContain(secret);
        }
        expect(log).toContain('[redacted]');
        expect(log).toContain('test-agent');
    });
});

// A Cashu mint quote ID claims the quote's ecash for anyone who knows it, so
// neither request log records one.
describe('Cashu quote ID redaction', () => {
    const SECRET = '01a1a73f-quote-secret';

    function capture() {
        const lines: string[] = [];
        const stream = new Writable({ write(chunk, _enc, done) { lines.push(chunk.toString()); done(); } });
        return { lines, stream };
    }

    function mint(app: express.Express) {
        app.use('/cashu', (_req, res) => { res.json({ state: 'PAID' }); });
        return app;
    }

    it('keeps the route and replaces the quote ID', () => {
        expect(redactLoggedUrl(`/cashu/v1/mint/quote/bolt11/${SECRET}`)).toBe('/cashu/v1/mint/quote/bolt11/:quote');
        expect(redactLoggedUrl(`/cashu/v1/melt/quote/bolt11/${SECRET}`)).toBe('/cashu/v1/melt/quote/bolt11/:quote');
        expect(redactLoggedUrl(`/cashu/v1/mint/quote/bolt11/${SECRET}?x=1`)).toBe('/cashu/v1/mint/quote/bolt11/:quote');
        expect(redactLoggedUrl(`/cashu/v1/mint/quote/bolt11/x/../${SECRET}`)).toBe('/cashu/v1/mint/quote/bolt11/:quote');
        expect(redactLoggedUrl(`/cashu/v1/MINT/quote/bolt11/${SECRET}`)).toBe('/cashu/v1/MINT/quote/bolt11/:quote');
        // Dot segments right after the mount, which the proxy resolves after removing it.
        expect(redactLoggedUrl(`/cashu/%2e%2e/v1/mint/quote/bolt11/${SECRET}`)).toBe('/cashu/v1/mint/quote/bolt11/:quote');
        expect(redactLoggedUrl(`/cashu/../v1/mint/quote/bolt11/${SECRET}`)).toBe('/cashu/v1/mint/quote/bolt11/:quote');
        expect(redactLoggedUrl(`/CASHU/v1/mint/quote/bolt11/${SECRET}`)).toBe('/cashu/v1/mint/quote/bolt11/:quote');
        expect(redactLoggedUrl(`/cashu//elsewhere.example/v1/mint/quote/bolt11/${SECRET}`)).toBe('/cashu/:invalid');
    });

    it('leaves other routes as they are', () => {
        expect(redactLoggedUrl('/cashu/v1/mint/quote/bolt11')).toBe('/cashu/v1/mint/quote/bolt11');
        expect(redactLoggedUrl('/cashu/v1/keys/00abc')).toBe('/cashu/v1/keys/00abc');
        expect(redactLoggedUrl('/api/v1/did/did:cid:x?versionSequence=2')).toBe('/api/v1/did/did:cid:x?versionSequence=2');
    });

    it('replaces the Herald webhook secret', () => {
        expect(redactLoggedUrl('/names/api/inbound-email?secret=hook-secret')).toBe('/names/api/inbound-email?secret=[redacted]');
        expect(redactLoggedUrl('/names/api/inbound-email?x=1&secret=hook-secret')).toBe('/names/api/inbound-email?x=1&secret=[redacted]');
    });

    it('is not in the production request log', async () => {
        const { lines, stream } = capture();
        const app = express();
        app.use((pinoHttp as any)(requestLogOptions(pino(stream))));
        mint(app);

        await request(app).get(`/cashu/v1/mint/quote/bolt11/${SECRET}`).set('X-Cashu', 'cashuBspendable-token');

        const log = lines.join('');
        expect(log).not.toContain(SECRET);
        expect(log).not.toContain('cashuBspendable-token');
        expect(JSON.parse(lines[0]).req.url).toBe('/cashu/v1/mint/quote/bolt11/:quote');
    });

    it('is not in the development request log', async () => {
        const { lines, stream } = capture();
        const app = express();
        app.use(devRequestLog({ stream }));
        mint(app);

        await request(app).get(`/cashu/v1/melt/quote/bolt11/${SECRET}`);
        await request(app).get('/cashu/v1/keysets');
        await new Promise(resolve => setImmediate(resolve));

        const log = lines.join('');
        expect(log).not.toContain(SECRET);
        expect(log).toContain('GET /cashu/v1/melt/quote/bolt11/:quote ');
        expect(log).toContain('GET /cashu/v1/keysets ');
    });
});
