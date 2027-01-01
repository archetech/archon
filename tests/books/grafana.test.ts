import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';

import { DbJson } from '../../services/herald/server/src/db/json.ts';

// The worked examples chapter configures Grafana to sign users in through Herald with settings
// rather than an example. This checks those settings: that each one is a
// setting Grafana 10.4 has, that 10.4 is still the version the node runs, and
// that each Herald endpoint, scope and claim the settings name is one Herald
// offers.

const CHAPTER = 'docs/books/building-apps/source/worked-examples.md';
const SECTION = '## Signing in to an existing app through Herald';

// The [auth.generic_oauth] section of Grafana's conf/defaults.ini at v10.4.0,
// copied unchanged into the fixture from
// https://github.com/grafana/grafana/blob/v10.4.0/conf/defaults.ini. When the
// node moves to another Grafana version, replace the fixture with that
// version's section and update GRAFANA_VERSION.
const GRAFANA_VERSION = '10.4.0';
const GENERIC_OAUTH_KEYS = fs.readFileSync(`tests/books/fixtures/grafana-${GRAFANA_VERSION}-generic-oauth.ini`, 'utf-8')
    .split('\n')
    .map(line => /^([a-z_]+)\s*=/.exec(line)?.[1])
    .filter((key): key is string => Boolean(key));

const chapter = fs.readFileSync(CHAPTER, 'utf-8');
const section = chapter.slice(chapter.indexOf(SECTION));

// The rows of the section's settings table, as [setting, value].
const rows = section.split('\n')
    .filter(line => line.startsWith('| `GF_'))
    .map(line => line.split('|').slice(1, -1).map(cell => cell.trim()));
const value = (setting: string) => rows.find(([name]) => name === `\`${setting}\``)?.[1] ?? '';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'book-grafana-'));
process.env.ARCHON_HERALD_JWT_KEY_PATH = path.join(tmpDir, 'oauth-signing-key.json');

let app: express.Express;

beforeAll(async () => {
    const { createOAuthRoutes } = await import('../../services/herald/server/src/oauth/index.ts');
    app = express();
    app.use('/names/oauth', createOAuthRoutes(() => ({}), () => null, new DbJson(path.join(tmpDir, 'db.json'))));
});

afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('the worked examples chapter: Grafana through Herald', () => {
    it('names the Grafana version the node runs', () => {
        expect(fs.readFileSync('docker/compose/observability.yml', 'utf-8')).toContain(`image: grafana/grafana:${GRAFANA_VERSION}`);
        expect(section).toContain(`version ${GRAFANA_VERSION.split('.').slice(0, 2).join('.')}`);
    });

    it('sets only settings Grafana has', () => {
        expect(rows.length).toBeGreaterThan(10);
        const unknown = rows.map(([name]) => name.replace(/`/g, ''))
            .filter(name => name !== 'GF_SERVER_ROOT_URL')
            .filter(name => !GENERIC_OAUTH_KEYS.includes(name.replace(/^GF_AUTH_GENERIC_OAUTH_/, '').toLowerCase()));
        expect(unknown).toStrictEqual([]);
    });

    it('gives the endpoints, scopes and claims Herald offers', async () => {
        const previous = process.env.ARCHON_DRAWBRIDGE_PUBLIC_HOST;
        process.env.ARCHON_DRAWBRIDGE_PUBLIC_HOST = 'https://node.example';
        let discovery;
        try {
            discovery = (await request(app).get('/names/oauth/.well-known/openid-configuration')).body;
        } finally {
            if (previous === undefined) delete process.env.ARCHON_DRAWBRIDGE_PUBLIC_HOST;
            else process.env.ARCHON_DRAWBRIDGE_PUBLIC_HOST = previous;
        }

        const endpoint = (setting: string) => value(setting).replace(/`/g, '').replace('<node>', 'https://node.example');
        expect(endpoint('GF_AUTH_GENERIC_OAUTH_AUTH_URL')).toBe(discovery.authorization_endpoint);
        expect(endpoint('GF_AUTH_GENERIC_OAUTH_TOKEN_URL')).toBe(discovery.token_endpoint);
        expect(endpoint('GF_AUTH_GENERIC_OAUTH_API_URL')).toBe(discovery.userinfo_endpoint);
        expect(section).toContain('/names/oauth/.well-known/openid-configuration');

        const scopes = value('GF_AUTH_GENERIC_OAUTH_SCOPES').replace(/`/g, '').split(' ');
        expect(scopes.filter(scope => !discovery.scopes_supported.includes(scope))).toStrictEqual([]);
        expect(discovery.code_challenge_methods_supported).toStrictEqual(['S256']);
        expect(discovery.claims_supported).toEqual(expect.arrayContaining(['sub', 'name', 'email']));
    });

    it('signs in a user without an email address', () => {
        // Grafana 10.4 refuses a sign-in that gives no email, and Herald
        // states one only for some users.
        expect(value('GF_AUTH_GENERIC_OAUTH_EMAIL_ATTRIBUTE_PATH')).toMatch(/^`not_null\(email, sub\)`/);
    });

    it('admits only listed DIDs', () => {
        // Without both settings, every DID that signs in gets Grafana's
        // default role.
        expect(value('GF_AUTH_GENERIC_OAUTH_ROLE_ATTRIBUTE_PATH')).toContain("contains(`[\"did:cid:…\", \"did:cid:…\"]`, sub) && 'Viewer'");
        expect(value('GF_AUTH_GENERIC_OAUTH_ROLE_ATTRIBUTE_STRICT')).toBe('`true`');
    });

    it('registers the redirect address Grafana sends', () => {
        expect(section).toContain('"redirect_uris": ["https://grafana.example/login/generic_oauth"]');
        expect(value('GF_SERVER_ROOT_URL')).toContain('`https://grafana.example`');
    });
});
