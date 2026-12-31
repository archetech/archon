import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';

// Chapter 12 configures Grafana to sign users in through Herald with settings
// rather than an example. This checks those settings: that each one is a
// setting Grafana 10.4 has, that 10.4 is still the version the node runs, and
// that each Herald endpoint, scope and claim the settings name is one Herald
// offers.

const CHAPTER = 'docs/book/12-worked-examples.md';
const SECTION = '## Signing in to an existing app through Herald';

// The keys of [auth.generic_oauth] in Grafana's conf/defaults.ini at v10.4.0.
// When the node moves to another Grafana version, check these against that
// version's defaults.ini and update GRAFANA_VERSION.
const GRAFANA_VERSION = '10.4.0';
const GENERIC_OAUTH_KEYS = [
    'name', 'icon', 'enabled', 'allow_sign_up', 'auto_login', 'client_id', 'client_secret', 'scopes',
    'empty_scopes', 'email_attribute_name', 'email_attribute_path', 'login_attribute_path',
    'name_attribute_path', 'role_attribute_path', 'role_attribute_strict', 'groups_attribute_path',
    'id_token_attribute_name', 'team_ids_attribute_path', 'auth_url', 'token_url', 'api_url',
    'signout_redirect_url', 'teams_url', 'allowed_domains', 'allowed_groups', 'team_ids',
    'allowed_organizations', 'tls_skip_verify_insecure', 'tls_client_cert', 'tls_client_key',
    'tls_client_ca', 'use_pkce', 'auth_style', 'allow_assign_grafana_admin', 'skip_org_role_sync',
    'use_refresh_token',
];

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
    app.use('/names/oauth', createOAuthRoutes(() => ({}), () => null));
});

afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('chapter 12: Grafana through Herald', () => {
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
        process.env.ARCHON_DRAWBRIDGE_PUBLIC_HOST = 'https://node.example';
        const discovery = (await request(app).get('/names/oauth/.well-known/openid-configuration')).body;
        delete process.env.ARCHON_DRAWBRIDGE_PUBLIC_HOST;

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

    it('registers the redirect address Grafana sends', () => {
        expect(section).toContain('"redirect_uris": ["https://grafana.example/login/generic_oauth"]');
        expect(value('GF_SERVER_ROOT_URL')).toContain('`https://grafana.example`');
    });
});
