import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { mkdir, readFile, writeFile } from 'fs/promises';
import path from 'path';
import { SignJWT, exportJWK, generateKeyPair, importJWK } from 'jose';
import QRCode from 'qrcode';
import { SERVICE_NAME, WALLET_URL } from '../config.js';
import { escapeHtml, scriptJson } from '../poppy/pages.js';
import type { OAuthClientRecord, OAuthClientStore } from '../db/interfaces.js';

const DATA_DIR = process.env.ARCHON_HERALD_DATA_DIR || '/app/server/data';
const JWT_KEY_PATH = process.env.ARCHON_HERALD_JWT_KEY_PATH || path.join(DATA_DIR, 'oauth-signing-key.json');

// Generate ES256 signing key at startup (or load persisted key)
let jwtSigningKey: CryptoKey | null = null;
let jwtPublicJWK: any = null;
const JWT_KEY_ID = 'archon-social-signing-key-1';

interface PersistedJwtKey {
    kid: string;
    privateJwk: Record<string, any>;
}

async function loadPersistedJWTKey(): Promise<boolean> {
    try {
        const raw = await readFile(JWT_KEY_PATH, 'utf8');
        const persisted = JSON.parse(raw) as PersistedJwtKey;
        // Reloaded keys must remain exportable so the public JWKS can be rebuilt.
        jwtSigningKey = await importJWK(persisted.privateJwk, 'ES256', { extractable: true }) as CryptoKey;
        jwtPublicJWK = await exportJWK(jwtSigningKey);
        delete jwtPublicJWK.d;
        delete jwtPublicJWK.key_ops;
        jwtPublicJWK.kid = persisted.kid || JWT_KEY_ID;
        jwtPublicJWK.use = 'sig';
        jwtPublicJWK.alg = 'ES256';
        console.log('Loaded persisted ES256 JWT signing key, kid:', jwtPublicJWK.kid);
        return true;
    }
    catch (error: any) {
        if (error?.code !== 'ENOENT') {
            console.warn(`Failed to load persisted JWT signing key from ${JWT_KEY_PATH}:`, error);
        }
        return false;
    }
}

async function persistJWTKey(privateKey: CryptoKey): Promise<void> {
    const privateJwk = await exportJWK(privateKey);
    await mkdir(path.dirname(JWT_KEY_PATH), { recursive: true });
    await writeFile(JWT_KEY_PATH, JSON.stringify({
        kid: JWT_KEY_ID,
        privateJwk
    }, null, 2));
}

async function initJWTKeys(): Promise<void> {
    if (!jwtSigningKey) {
        if (await loadPersistedJWTKey()) {
            return;
        }

        // `extractable: true` is required: jose v6 returns WebCrypto CryptoKeys that
        // default to non-extractable, and persistJWTKey() below must exportJWK() the
        // private key. Without it, a node with no persisted key throws on first use
        // and can never write one, leaving JWKS and all token signing broken.
        const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
        jwtSigningKey = privateKey as CryptoKey;
        await persistJWTKey(jwtSigningKey);

        jwtPublicJWK = await exportJWK(publicKey);
        jwtPublicJWK.kid = JWT_KEY_ID;
        jwtPublicJWK.use = 'sig';
        jwtPublicJWK.alg = 'ES256';

        console.log('Generated and persisted ES256 JWT signing key, kid:', JWT_KEY_ID);
    }
}

async function getJWTSigningKey(): Promise<CryptoKey> {
    await initJWTKeys();
    return jwtSigningKey!;
}

function getJWKS(): any {
    return {
        keys: jwtPublicJWK ? [jwtPublicJWK] : []
    };
}

const router = Router();

// In-memory stores (replace with DB in production)
const authCodes: Map<string, AuthCode> = new Map();
const accessTokens: Map<string, AccessToken> = new Map();
const authRedirects: Map<string, { url: string; expires_at: number }> = new Map();

// OAuth sets no limit on `state`; this is far more than a client's CSRF value needs.
const MAX_STATE_LENGTH = 1024;
const PENDING_AUTH_LIFETIME_MS = 10 * 60 * 1000;

// A sign-in client: the one configured in the environment, or one registered
// through `POST /oauth/clients` and kept in Herald's database. Only the SHA-256
// of a client's secret is kept.
interface OAuthClient {
    client_id: string;
    secret_hash: string;
    name?: string;
    redirect_uris: string[];
    // Sign in only users who hold a Herald name with a membership credential.
    members_only?: boolean;
}

function secretHash(secret: string): string {
    return crypto.createHash('sha256').update(secret).digest('hex');
}

function secretMatches(client: OAuthClient, secret: unknown): boolean {
    if (typeof secret !== 'string') {
        return false;
    }
    const given = Buffer.from(secretHash(secret), 'hex');
    const expected = Buffer.from(client.secret_hash, 'hex');
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

interface AuthCode {
    code: string;
    client_id: string;
    redirect_uri: string;
    did: string;
    scope: string;
    code_challenge?: string;
    created_at: number;
    expires_at: number;
}

interface AccessToken {
    token: string;
    client_id: string;
    did: string;
    scope: string;
    expires_at: number;
}

// A redirect URI is navigated to by the consent page, so it must be a web
// address: a javascript: URI would run on Herald's origin.
function isHttpUrl(value: unknown): boolean {
    if (typeof value !== 'string') {
        return false;
    }
    try {
        const { protocol } = new URL(value);
        return protocol === 'http:' || protocol === 'https:';
    } catch {
        return false;
    }
}

// One client the operator can configure, so that it survives a restart. No
// client is registered unless its ID, secret and redirect addresses are all set.
function configuredClient(): OAuthClient | null {
    const client_id = process.env.ARCHON_HERALD_OAUTH_CLIENT_ID || '';
    const client_secret = process.env.ARCHON_HERALD_OAUTH_CLIENT_SECRET || '';
    const redirect_uris = (process.env.ARCHON_HERALD_OAUTH_REDIRECT_URIS || '')
        .split(',').map(uri => uri.trim()).filter(Boolean);
    if (!client_id || !client_secret || redirect_uris.length === 0) {
        return null;
    }
    const bad = redirect_uris.find(uri => !isHttpUrl(uri));
    if (bad) {
        throw new Error(`ARCHON_HERALD_OAUTH_REDIRECT_URIS: not an http or https address: ${bad}`);
    }
    return {
        client_id,
        secret_hash: secretHash(client_secret),
        name: process.env.ARCHON_HERALD_OAUTH_CLIENT_NAME || client_id,
        redirect_uris,
        members_only: process.env.ARCHON_HERALD_OAUTH_MEMBERS_ONLY === 'true',
    };
}

const configured = configuredClient();

// The email address a token may state for a user: `<name>@<domain>`, for a
// user who holds a Herald name, and only while the email bridge is on. Herald
// then delivers mail sent to that address to the user's DID itself, so the
// address is the user's. Otherwise a token states no email address.
function emailOf(handle: string | undefined): string | undefined {
    const domain = process.env.ARCHON_HERALD_DOMAIN || '';
    if (!handle || !domain || !process.env.ARCHON_HERALD_SENDGRID_API_KEY) {
        return undefined;
    }
    return `${handle}@${domain}`;
}

// Helper functions
function generateCode(): string {
    return crypto.randomBytes(32).toString('hex');
}

function generateToken(): string {
    return crypto.randomBytes(48).toString('hex');
}

// PKCE (RFC 7636). Only S256 is accepted: `plain` sends the verifier itself in
// the authorization request, which protects nothing (RFC 9700 §2.1.1). A
// verifier is 43-128 unreserved characters; an S256 challenge is the 43-character
// base64url SHA-256 of one.
const PKCE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
const PKCE_S256_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

function pkceChallengeError(challenge: unknown, method: unknown): string | null {
    if (challenge === undefined && method === undefined) {
        return null;
    }
    if (typeof challenge !== 'string' || method !== 'S256') {
        return 'PKCE requires code_challenge with code_challenge_method=S256';
    }
    if (!PKCE_S256_CHALLENGE.test(challenge)) {
        return 'Malformed code_challenge';
    }
    return null;
}

function pkceVerifierMatches(verifier: unknown, challenge: string): boolean {
    if (typeof verifier !== 'string' || !PKCE_VERIFIER.test(verifier)) {
        return false;
    }
    const computed = Buffer.from(crypto.createHash('sha256').update(verifier).digest('base64url'));
    const expected = Buffer.from(challenge);
    return computed.length === expected.length && crypto.timingSafeEqual(computed, expected);
}

// Export for use by main server
export function createOAuthRoutes(getKeymaster: () => any, getMemberByDID: (did: string) => any, store: OAuthClientStore) {
    // Get keymaster lazily (it may not be initialized yet)
    const keymaster = () => getKeymaster();

    // The configured client's ID is its own: a registered client with the same
    // ID, which a random ID makes unlikely, is never used.
    async function findClient(clientId: unknown): Promise<OAuthClient | null> {
        if (typeof clientId !== 'string' || !clientId) {
            return null;
        }
        if (configured && clientId === configured.client_id) {
            return configured;
        }
        return store.getOAuthClient(clientId);
    }
    
    // Pending authorizations (challenge -> OAuth params)
    const pendingAuths: Map<string, {
        client_id: string;
        redirect_uri: string;
        state?: string;
        scope: string;
        challenge: string;
        code_challenge?: string;
        expires_at: number;
    }> = new Map();

    // Anyone can start an authorization, so what one leaves behind must not
    // outlive it: an unfinished authorization lasts as long as its challenge,
    // and expired codes, tokens and redirects are removed on the next request.
    function removeExpired(now: number) {
        for (const [key, pending] of pendingAuths) {
            if (now > pending.expires_at) pendingAuths.delete(key);
        }
        for (const [key, redirect] of authRedirects) {
            if (now > redirect.expires_at) authRedirects.delete(key);
        }
        for (const [key, authCode] of authCodes) {
            if (now > authCode.expires_at) authCodes.delete(key);
        }
        for (const [key, token] of accessTokens) {
            if (now > token.expires_at) accessTokens.delete(key);
        }
    }
    const adminApiKey = process.env.ARCHON_ADMIN_API_KEY || process.env.ARCHON_HERALD_ADMIN_API_KEY || '';
    const adminHeaderName = 'x-archon-admin-key';

    function requireAdminKey(req: Request, res: Response): boolean {
        if (!adminApiKey) {
            res.status(403).json({ error: 'Admin API key not configured' });
            return false;
        }

        const internalHeader = req.headers[adminHeaderName];
        const key = typeof internalHeader === 'string'
            ? internalHeader
            : Array.isArray(internalHeader)
                ? internalHeader[0]
                : null;

        if (!key) {
            res.status(401).json({ error: 'Admin API key required' });
            return false;
        }
        const keyBuf = Buffer.from(key);
        const expectedBuf = Buffer.from(adminApiKey);

        if (keyBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(keyBuf, expectedBuf)) {
            res.status(401).json({ error: 'Invalid admin API key' });
            return false;
        }

        return true;
    }

    /**
     * GET /oauth/authorize
     * Authorization endpoint - creates challenge for user
     */
    router.get('/authorize', async (req: Request, res: Response) => {
        try {
            const { client_id, redirect_uri, response_type, state, scope, code_challenge, code_challenge_method } = req.query;

            // Validate required params
            if (!client_id || !redirect_uri || response_type !== 'code') {
                return res.status(400).json({
                    error: 'invalid_request',
                    error_description: 'Missing required parameters'
                });
            }

            // Validate client
            const client = await findClient(client_id);
            if (!client) {
                return res.status(400).json({
                    error: 'invalid_client',
                    error_description: 'Unknown client_id'
                });
            }

            // Validate redirect_uri
            if (!client.redirect_uris.includes(redirect_uri as string)) {
                return res.status(400).json({
                    error: 'invalid_request',
                    error_description: 'Invalid redirect_uri'
                });
            }

            if (state !== undefined && (typeof state !== 'string' || state.length > MAX_STATE_LENGTH)) {
                return res.status(400).json({
                    error: 'invalid_request',
                    error_description: `state must be a string of at most ${MAX_STATE_LENGTH} characters`
                });
            }

            const pkceError = pkceChallengeError(code_challenge, code_challenge_method);
            if (pkceError) {
                return res.status(400).json({
                    error: 'invalid_request',
                    error_description: pkceError
                });
            }

            const now = Date.now();
            removeExpired(now);

            // The challenge is gossiped to every node, so it carries only the
            // callback; the client's parameters stay here.
            const drawbridgePublicHost = process.env.ARCHON_DRAWBRIDGE_PUBLIC_HOST || `http://localhost:${process.env.ARCHON_DRAWBRIDGE_PORT || 4222}`;
            const publicUrl = `${drawbridgePublicHost.replace(/\/$/, '')}/names`;
            const challenge = await keymaster().createChallenge(
                { callback: `${publicUrl}/oauth/callback` },
                { controller: SERVICE_NAME, validUntil: new Date(now + PENDING_AUTH_LIFETIME_MS).toISOString() }
            );

            // Store pending authorization
            pendingAuths.set(challenge, {
                client_id: client_id as string,
                redirect_uri: redirect_uri as string,
                state: state as string | undefined,
                scope: (scope as string) || 'openid profile',
                challenge,
                code_challenge: code_challenge as string | undefined,
                expires_at: now + PENDING_AUTH_LIFETIME_MS
            });

            // Return challenge for client to display
            const challengeURL = `${WALLET_URL}?challenge=${challenge}`;

            // If explicitly requesting JSON (API call), return JSON
            const wantsJson = req.headers.accept?.includes('application/json') && 
                              !req.headers.accept?.includes('text/html');
            if (wantsJson) {
                return res.json({
                    challenge,
                    challengeURL,
                    client_name: client.name,
                    scope: scope || 'openid profile'
                });
            }

            // Otherwise return the consent page. The client's name is set at
            // registration and is escaped like every other value on the page.
            // The poll route is a sibling of /authorize. A relative URL keeps it
            // under Drawbridge's /names mount; a trailing slash needs one more level.
            const pollPath = req.path.endsWith('/') ? '../poll' : 'poll';
            const heraldName = escapeHtml(process.env.ARCHON_HERALD_NAME || 'Name Service');
            const qrSvg = await QRCode.toString(challengeURL, {
                type: 'svg',
                width: 240,
                margin: 2,
                errorCorrectionLevel: 'M',
                color: { dark: '#1f2937', light: '#ffffff' },
            });
            res.send(`
                <!DOCTYPE html>
                <html>
                <head>
                    <title>Sign in with ${heraldName}</title>
                    <style>
                        body { 
                            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; 
                            max-width: 400px; 
                            margin: 40px auto; 
                            text-align: center;
                            padding: 20px;
                        }
                        h1 { font-size: 24px; margin-bottom: 10px; }
                        .subtitle { color: #666; margin-bottom: 30px; }
                        .qr-container { 
                            margin: 20px auto;
                            cursor: pointer;
                        }
                        .qr-container svg {
                            border-radius: 12px;
                            box-shadow: 0 4px 12px rgba(0,0,0,0.1);
                        }
                        .qr-container:hover svg {
                            box-shadow: 0 6px 20px rgba(0,0,0,0.15);
                        }
                        .open-wallet {
                            display: inline-block;
                            background: #4f46e5;
                            color: white;
                            padding: 12px 24px;
                            border-radius: 8px;
                            text-decoration: none;
                            font-weight: 600;
                            margin: 20px 0;
                        }
                        .open-wallet:hover { background: #4338ca; }
                        .did { 
                            font-family: monospace; 
                            font-size: 11px; 
                            background: #f3f4f6; 
                            padding: 12px; 
                            border-radius: 8px;
                            word-break: break-all;
                            color: #666;
                        }
                        .status { color: #666; font-size: 14px; margin-top: 20px; }
                        .spinner { animation: spin 1s linear infinite; display: inline-block; }
                        @keyframes spin { to { transform: rotate(360deg); } }
                    </style>
                </head>
                <body>
                    <h1>Sign in with ${heraldName}</h1>
                    <p class="subtitle"><strong>${escapeHtml(client.name)}</strong> wants to access your profile</p>
                    
                    <a href="${escapeHtml(challengeURL)}" target="_blank" rel="noopener noreferrer" class="qr-container" title="Click to open in wallet">
                        ${qrSvg}
                    </a>
                    
                    <p><a href="${escapeHtml(challengeURL)}" target="_blank" rel="noopener noreferrer" class="open-wallet">📱 Open in Wallet</a></p>
                    
                    <p class="did">${escapeHtml(challenge)}</p>
                    
                    <p class="status"><span class="spinner">⏳</span> Waiting for response...</p>
                    
                    <script>
                        // Poll for completion, then follow the redirect only to a web address.
                        setInterval(async () => {
                            try {
                                const res = await fetch(${scriptJson(pollPath)} + '?challenge=' + encodeURIComponent(${scriptJson(challenge)}));
                                const data = await res.json();
                                if (data.redirect) {
                                    const target = new URL(data.redirect, window.location.href);
                                    if (target.protocol === 'http:' || target.protocol === 'https:') {
                                        window.location.href = target.href;
                                    }
                                }
                            } catch (e) {
                                console.error('Poll error:', e);
                            }
                        }, 2000);
                    </script>
                </body>
                </html>
            `);
        } catch (error: any) {
            console.error('OAuth authorize error:', error);
            res.status(500).json({ error: 'server_error', error_description: error.message });
        }
    });

    /**
     * POST /oauth/callback
     * Receives response DID from wallet
     */
    router.post('/callback', async (req: Request, res: Response) => {
        try {
            const { response } = req.body;
            
            if (!response) {
                return res.status(400).json({ error: 'missing_response' });
            }

            // Verify the response
            const verify = await keymaster().verifyResponse(response, { identity: SERVICE_NAME, retries: 10 });

            if (!verify.match) {
                return res.status(401).json({ error: 'invalid_response' });
            }

            const challengeDID = verify.challenge;
            const userDID = verify.responder;

            removeExpired(Date.now());
            const pending = pendingAuths.get(challengeDID);
            if (!pending) {
                return res.status(400).json({ error: 'unknown_challenge' });
            }

            // A client removed since the authorization started gets no code.
            const client = await findClient(pending.client_id);
            if (!client) {
                pendingAuths.delete(challengeDID);
                return res.status(400).json({ error: 'invalid_client' });
            }

            if (client.members_only) {
                const member = await getMemberByDID(userDID);
                if (!member || !member.credentialDid) {
                    return res.status(403).json({ 
                        error: 'access_denied',
                        error_description: 'Only members of this name service can sign in to this application'
                    });
                }
            }

            // Generate authorization code
            const code = generateCode();
            const authCode: AuthCode = {
                code,
                client_id: pending.client_id,
                redirect_uri: pending.redirect_uri,
                did: userDID,
                scope: pending.scope,
                code_challenge: pending.code_challenge,
                created_at: Date.now(),
                expires_at: Date.now() + 600000 // 10 minutes
            };
            authCodes.set(code, authCode);

            // Clean up pending auth
            pendingAuths.delete(challengeDID);

            // Store redirect for polling
            const redirectKey = `redirect:${challengeDID}`;
            const redirect = new URL(pending.redirect_uri);
            redirect.searchParams.set('code', code);
            if (pending.state !== undefined) {
                redirect.searchParams.set('state', pending.state);
            }
            const redirectUrl = redirect.href;
            authRedirects.set(redirectKey, { url: redirectUrl, expires_at: authCode.expires_at });
            console.log('Stored redirect:', { redirectKey });

            res.json({
                success: true,
                redirect: redirectUrl
            });
        } catch (error: any) {
            console.error('OAuth callback error:', error);
            res.status(500).json({ error: 'server_error', error_description: error.message });
        }
    });

    /**
     * GET /oauth/poll
     * Polls for auth completion (for browser flow)
     */
    router.get('/poll', (req: Request, res: Response) => {
        const { challenge } = req.query;
        const redirectKey = `redirect:${challenge}`;
        const redirect = authRedirects.get(redirectKey);

        if (redirect && Date.now() <= redirect.expires_at) {
            authRedirects.delete(redirectKey);
            return res.json({ redirect: redirect.url });
        }
        
        res.json({ pending: true });
    });

    /**
     * POST /oauth/token
     * Token endpoint - exchanges code for tokens
     * Supports both client_secret_basic (header) and client_secret_post (body)
     */
    router.post('/token', async (req: Request, res: Response) => {
        try {
            const { grant_type, code, redirect_uri, code_verifier } = req.body;
            
            // Extract client credentials from Basic auth header OR body
            let client_id = req.body.client_id;
            let client_secret = req.body.client_secret;
            
            const authHeader = req.headers.authorization;
            if (authHeader && authHeader.startsWith('Basic ')) {
                const base64Credentials = authHeader.substring(6);
                const credentials = Buffer.from(base64Credentials, 'base64').toString('utf8');
                const separatorIndex = credentials.indexOf(':');

                if (separatorIndex === -1) {
                    return res.status(401).json({
                        error: 'invalid_client'
                    });
                }

                client_id = credentials.slice(0, separatorIndex);
                client_secret = credentials.slice(separatorIndex + 1);
            }

            if (grant_type !== 'authorization_code') {
                return res.status(400).json({
                    error: 'unsupported_grant_type'
                });
            }

            // Validate client credentials
            const client = await findClient(client_id);
            if (!client || !secretMatches(client, client_secret)) {
                console.log('Client auth failed:', { 
                    client_id, 
                    hasClient: !!client, 
                    authHeader: authHeader ? 'present' : 'missing',
                    bodyClientId: req.body.client_id,
                    bodyHasSecret: !!req.body.client_secret
                });
                return res.status(401).json({
                    error: 'invalid_client'
                });
            }

            // Validate authorization code
            const authCode = authCodes.get(code);
            if (!authCode) {
                return res.status(400).json({
                    error: 'invalid_grant',
                    error_description: 'Invalid or expired code'
                });
            }

            if (authCode.client_id !== client_id || authCode.redirect_uri !== redirect_uri) {
                return res.status(400).json({
                    error: 'invalid_grant',
                    error_description: 'Code was issued to different client/redirect'
                });
            }

            if (Date.now() > authCode.expires_at) {
                authCodes.delete(code);
                return res.status(400).json({
                    error: 'invalid_grant',
                    error_description: 'Code has expired'
                });
            }

            // A code issued with a challenge needs its verifier. A verifier for a
            // code issued without one means the challenge was stripped from the
            // authorization request, so it is refused rather than ignored. Either
            // failure burns the code.
            const pkceOk = authCode.code_challenge
                ? pkceVerifierMatches(code_verifier, authCode.code_challenge)
                : code_verifier === undefined;
            if (!pkceOk) {
                authCodes.delete(code);
                return res.status(400).json({
                    error: 'invalid_grant',
                    error_description: 'PKCE verification failed'
                });
            }

            // Generate access token (opaque, for /userinfo)
            const access_token = generateToken();
            const tokenData: AccessToken = {
                token: access_token,
                client_id,
                did: authCode.did,
                scope: authCode.scope,
                expires_at: Date.now() + 3600000 // 1 hour
            };
            accessTokens.set(access_token, tokenData);

            // Delete used auth code
            authCodes.delete(code);

            // Generate JWT id_token
            const member = await getMemberByDID(authCode.did);
            const drawbridgePublicHost = process.env.ARCHON_DRAWBRIDGE_PUBLIC_HOST || `http://localhost:${process.env.ARCHON_DRAWBRIDGE_PORT || 4222}`;
            const baseUrl = `${drawbridgePublicHost.replace(/\/$/, '')}/names`;
            const issuer = `${baseUrl}/oauth`;  // Must match OIDC discovery issuer
            const now = Math.floor(Date.now() / 1000);

            // Get ES256 signing key
            const signingKey = await getJWTSigningKey();

            // Create and sign id_token
            const email = emailOf(member?.handle);
            const id_token = await new SignJWT({
                name: member?.name || authCode.did,
                preferred_username: member?.handle,
                picture: member?.avatar,
                ...(email && { email, email_verified: true }),
                did: authCode.did  // Include DID as custom claim
            })
                .setProtectedHeader({ alg: 'ES256', typ: 'JWT', kid: JWT_KEY_ID })
                .setSubject(authCode.did)
                .setIssuer(issuer)
                .setAudience(client_id)
                .setIssuedAt(now)
                .setExpirationTime(now + 3600)
                .sign(signingKey);

            res.json({
                access_token,
                id_token,
                token_type: 'Bearer',
                expires_in: 3600,
                scope: authCode.scope
            });
        } catch (error: any) {
            console.error('OAuth token error:', error);
            res.status(500).json({ error: 'server_error', error_description: error.message });
        }
    });

    /**
     * GET /oauth/userinfo
     * Returns user profile for valid access token
     */
    router.get('/userinfo', async (req: Request, res: Response) => {
        try {
            const authHeader = req.headers.authorization;
            if (!authHeader || !authHeader.startsWith('Bearer ')) {
                return res.status(401).json({ error: 'invalid_token' });
            }

            const token = authHeader.substring(7);
            const tokenData = accessTokens.get(token);

            if (!tokenData) {
                return res.status(401).json({ error: 'invalid_token' });
            }

            if (Date.now() > tokenData.expires_at) {
                accessTokens.delete(token);
                return res.status(401).json({ error: 'token_expired' });
            }

            // Get member info
            const member = await getMemberByDID(tokenData.did);
            
            const email = emailOf(member?.handle);
            res.json({
                sub: tokenData.did,
                name: member?.name || tokenData.did,
                preferred_username: member?.handle,
                picture: member?.avatar,
                ...(email && { email, email_verified: true }),
                updated_at: Math.floor(Date.now() / 1000)
            });
        } catch (error: any) {
            console.error('OAuth userinfo error:', error);
            res.status(500).json({ error: 'server_error', error_description: error.message });
        }
    });

    /**
     * GET /.well-known/jwks.json
     * JSON Web Key Set for verifying id_tokens
     */
    router.get('/.well-known/jwks.json', async (_req: Request, res: Response) => {
        // Ensure keys are initialized
        await initJWTKeys();
        res.json(getJWKS());
    });

    /**
     * GET /.well-known/openid-configuration
     * OIDC Discovery document
     */
    router.get('/.well-known/openid-configuration', (_req: Request, res: Response) => {
        const drawbridgePublicHost = process.env.ARCHON_DRAWBRIDGE_PUBLIC_HOST || `http://localhost:${process.env.ARCHON_DRAWBRIDGE_PORT || 4222}`;
        const baseUrl = `${drawbridgePublicHost.replace(/\/$/, '')}/names`;
        const issuer = `${baseUrl}/oauth`;  // Issuer matches where discovery is served
        
        res.json({
            issuer,
            authorization_endpoint: `${baseUrl}/oauth/authorize`,
            token_endpoint: `${baseUrl}/oauth/token`,
            userinfo_endpoint: `${baseUrl}/oauth/userinfo`,
            jwks_uri: `${baseUrl}/oauth/.well-known/jwks.json`,
            response_types_supported: ['code'],
            subject_types_supported: ['public'],
            id_token_signing_alg_values_supported: ['ES256'],
            code_challenge_methods_supported: ['S256'],
            scopes_supported: ['openid', 'profile', 'email'],
            claims_supported: ['sub', 'name', 'preferred_username', 'picture', 'email', 'email_verified']
        });
    });

    function publicClient(client: OAuthClient | OAuthClientRecord, isConfigured = false) {
        return {
            client_id: client.client_id,
            name: client.name,
            redirect_uris: client.redirect_uris,
            members_only: !!client.members_only,
            ...(isConfigured ? { configured: true } : { created_at: (client as OAuthClientRecord).created_at }),
        };
    }

    /**
     * POST /oauth/clients (admin only)
     * Register a sign-in client. The secret is returned once; Herald keeps
     * only its hash.
     */
    router.post('/clients', async (req: Request, res: Response) => {
        if (!requireAdminKey(req, res)) {
            return;
        }

        const { name, redirect_uris, members_only = false } = req.body;
        if (!Array.isArray(redirect_uris) || redirect_uris.length === 0 || !redirect_uris.every(isHttpUrl)) {
            res.status(400).json({ error: 'redirect_uris must be a non-empty list of http or https URLs' });
            return;
        }
        if (typeof members_only !== 'boolean') {
            res.status(400).json({ error: 'members_only must be true or false' });
            return;
        }

        const client_id = crypto.randomBytes(16).toString('hex');
        const client_secret = crypto.randomBytes(32).toString('hex');
        const client: OAuthClientRecord = {
            client_id,
            secret_hash: secretHash(client_secret),
            name,
            redirect_uris,
            members_only,
            created_at: new Date().toISOString(),
        };

        try {
            await store.setOAuthClient(client);
        } catch (error) {
            console.error('OAuth client registration failed:', error);
            res.status(500).json({ error: 'Failed to store the client' });
            return;
        }

        res.json({ client_id, client_secret, name, redirect_uris, members_only });
    });

    /**
     * GET /oauth/clients (admin only)
     * List the sign-in clients, without their secrets.
     */
    router.get('/clients', async (req: Request, res: Response) => {
        if (!requireAdminKey(req, res)) {
            return;
        }
        try {
            const registered = (await store.listOAuthClients())
                .filter(client => client.client_id !== configured?.client_id)
                .map(client => publicClient(client));
            res.json({ clients: configured ? [publicClient(configured, true), ...registered] : registered });
        } catch (error) {
            console.error('OAuth client listing failed:', error);
            res.status(500).json({ error: 'Failed to list clients' });
        }
    });

    /**
     * DELETE /oauth/clients/:id (admin only)
     * Remove a registered sign-in client. Its tokens already issued stay valid
     * until they expire.
     */
    router.delete('/clients/:id', async (req: Request, res: Response) => {
        if (!requireAdminKey(req, res)) {
            return;
        }
        const clientId = String(req.params.id);
        if (configured && clientId === configured.client_id) {
            res.status(409).json({ error: 'This client is configured by ARCHON_HERALD_OAUTH_CLIENT_ID; remove it there' });
            return;
        }
        try {
            if (!await store.deleteOAuthClient(clientId)) {
                res.status(404).json({ error: 'Unknown client_id' });
                return;
            }
            res.json({ ok: true });
        } catch (error) {
            console.error('OAuth client removal failed:', error);
            res.status(500).json({ error: 'Failed to remove the client' });
        }
    });

    return router;
}

export default router;
