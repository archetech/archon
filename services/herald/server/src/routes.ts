import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import { socksDispatcher } from 'fetch-socks';
// Aliased rather than shadowing the global fetch, which the rest of this file
// uses with DOM-typed bodies. socksDispatcher is built on fetch-socks's undici
// (>=7), and Node's built-in fetch hands it a v6-era request handler that it
// rejects with "invalid onRequestStart method" -- a bare `TypeError: fetch
// failed` in milliseconds, long before any Tor round trip. See #916.
import { fetch as socksFetch } from 'undici';
import multer from 'multer';
import { timingSafeEqual } from 'crypto';

import type Keymaster from '@didcid/keymaster';
import type KeymasterClient from '@didcid/clients/keymaster';
import type { DatabaseInterface, User } from './db/interfaces.js';
import type { EmailBridge } from './email-bridge.js';
import { createOAuthRoutes } from './oauth/index.js';
import { fetchPublicHttpsOnce } from '@didcid/common/net-node';
import { AgentDirectory } from './poppy/agents.js';
import type { AccountResult, PoppyAccounts } from './poppy/api.js';
import { createPoppyConfig } from './poppy/config.js';
import { MemoryKV, RedisKV, type PoppyKV } from './poppy/kv.js';
import { createPoppy, type Poppy } from './poppy/router.js';
import { PoppyStore } from './poppy/store.js';
import {
    isNostrPubkey,
    readBolt11,
    readZapRequest,
    sha256Hex,
    ZAP_DESCRIPTION_LIMIT,
    type Zaps,
} from './zaps.js';
import {
    DRAWBRIDGE_PUBLIC_HOST,
    EXPLORER_URL,
    IPFS_API_URL,
    IPNS_KEY_NAME,
    MEMBERSHIP_SCHEMA_DID,
    OWNER_DID,
    POPPY_ENABLED,
    POPPY_STORE,
    PUBLIC_URL,
    REDIS_URL,
    SENDGRID_API_KEY,
    SENDGRID_FROM_EMAIL,
    SERVICE_DOMAIN,
    SERVICE_NAME,
    TOR_PROXY,
    WALLET_URL,
    WEBHOOK_SECRET,
} from './config.js';

// Limits on an inbound email's parts. SendGrid sends an email of up to
// 30 MB, and Drawbridge passes this route up to 35 MB of multipart body, so
// any part of an email SendGrid accepts is read. An attachment larger than
// the Keymaster accepts (10 MB by default) is then left out of the dmail and
// the rest of the email is delivered.
const INBOUND_FILE_LIMIT = 35 * 1024 * 1024;
const INBOUND_FIELD_LIMIT = 35 * 1024 * 1024;
const INBOUND_FILES_LIMIT = 50;

// An object, so tests can substitute it. SOCKS-dispatched requests deliberately
// bypass globalThis.fetch, so a test cannot observe them by stubbing that --
// and mocking the 'undici' module does not work either, because this file
// resolves it from the service's own node_modules while a test resolves it from
// the repo root. Two different modules, one mock.
export const socksEgress = { fetch: socksFetch };

// Mutable state owned by the bootstrap in index.ts. Routes read it through this
// object because it is populated after the routes are registered.
export interface HeraldContext {
    keymaster: Keymaster | KeymasterClient;
    db: DatabaseInterface;
    emailBridge: EmailBridge | null;
    serviceDID: string;
    // Nostr zaps (NIP-57), when the Lightning mediator is configured and
    // Herald's Nostr key is loaded.
    zaps?: Zaps | null;
    // Overrides the Personal Agent Protocol store, for tests.
    poppyKv?: PoppyKV;
}

// A manifest entry is whatever its subject published there. `publishCredential`
// checks the shape and that the caller is the subject, never the proof, and a
// controller can write `didDocumentData` directly regardless -- so an entry
// naming any issuer can be self-asserted. The public profile renders these
// under a "Credentials" heading, where a stranger has no other way to tell a
// signed credential from a claim (#945).
//
// Two answers only, and the asymmetry is the point: `verified` is a statement
// we are willing to make, `unverified` is a refusal to make it. Everything we
// cannot fully check -- a redaction, a forgery, a revocation, an issuer we
// could not resolve -- is a refusal, distinguished by its reason rather than by
// a third badge. That way no entry ever gets a green tick on the strength of a
// check that did not happen.
//
// Verified here rather than in the browser: the check has to resolve the
// issuer's DID document, which needs the gatekeeper this service already
// holds, and the client carries no keymaster.
type CredentialCheck = {
    status: 'verified' | 'unverified';
    reason?: string;
};

// A manifest can be as long as its owner likes, and this is a public endpoint,
// so the work per request is bounded rather than left to the profile's author.
const MAX_CHECKED_CREDENTIALS = 50;
const CREDENTIAL_CHECK_CONCURRENCY = 5;
const CREDENTIAL_CHECK_TIMEOUT_MS = 5000;

// `publishCredential` without `reveal` strips the claim values *after* the
// issuer signed, keeping only the subject id:
//
//     vc.credentialSubject = { id: vc.credentialSubject!.id };
//
// The proof covers the claims that were removed, so the signature cannot match
// and never will -- verifying a subset of signed claims needs a selective
// disclosure scheme, which this proof format does not have. That is the default
// publication path, so treating a failed signature as a forgery would put a
// warning on most honest credentials. Recognised and reported for what it is.
function secretMatches(supplied: unknown, expected: string): boolean {
    if (typeof supplied !== 'string') {
        return false;
    }
    const a = Buffer.from(supplied);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
}

function isRedactedPublication(vc: any): boolean {
    const subject = vc?.credentialSubject;

    if (!subject || typeof subject !== 'object') {
        return false;
    }

    const keys = Object.keys(subject);

    return keys.length === 1 && keys[0] === 'id';
}

async function checkManifestCredential(
    keymaster: Keymaster | KeymasterClient,
    memberDid: string,
    credentialDid: string,
    vc: any,
): Promise<CredentialCheck> {
    try {
        // The manifest belongs to this profile, so a credential issued to
        // somebody else does not describe its owner however well it is signed.
        // `publishCredential` refuses to publish one, but writing
        // `didDocumentData` directly does not go through it.
        if (vc?.credentialSubject?.id !== memberDid) {
            return { status: 'unverified', reason: 'issued to a different subject' };
        }

        // A credential may carry a set of proofs rather than one, so that the
        // same document satisfies verifiers that read different cryptosuites.
        // Normalized here rather than through @didcid/common's proofsOf: this
        // server takes the keymaster as a type only and has no @didcid runtime
        // dependency, which is not worth adding to its image for one line.
        const proofs: any[] = vc?.proof === undefined || vc?.proof === null
            ? []
            : Array.isArray(vc.proof) ? vc.proof : [vc.proof];
        const methods = proofs.map((proof: any) => proof?.verificationMethod);

        if (methods.length === 0 || methods.some(method => typeof method !== 'string')) {
            return { status: 'unverified', reason: 'no proof' };
        }

        // verifyProof checks the signature against whoever the proof names,
        // which is not necessarily whoever the credential claims issued it.
        // Without this comparison a credential saying `issuer: did:cid:bank`
        // and signed with the subject's own key verifies happily.
        //
        // Every proof has to name the issuer, not merely one of them:
        // verifyProof returns true when any single proof verifies, so checking
        // one signer would let an attacker attach their own valid proof beside
        // the issuer's and have the pair accepted under whichever it picked.
        const signers = new Set(methods.map(method => String(method).split('#')[0]));

        if (!vc.issuer || signers.size !== 1 || !signers.has(vc.issuer)) {
            return { status: 'unverified', reason: 'issuer does not match the signing key' };
        }

        if (isRedactedPublication(vc)) {
            return { status: 'unverified', reason: 'published without its claims, so the signature cannot be checked' };
        }

        if (!await keymaster.verifyProof(vc)) {
            return { status: 'unverified', reason: 'signature does not verify' };
        }

        // Everything below rests on the signature having been checked, and the
        // order is load-bearing rather than incidental. The proof covers the
        // whole credential except `proof` itself, so until it verifies, no
        // field is the issuer's word for anything -- `id` included. A redacted
        // copy can never verify, which means its `id` is an unsigned string a
        // holder may rewrite at will, along with the key it is filed under.
        //
        // Reading revocation before this point looked like an improvement,
        // since `id` textually survives redaction. It is not: a revoked
        // redacted credential re-keyed to a fresh active asset would agree with
        // itself and be reported as merely unreadable rather than revoked.
        // Same verdict, misleading reason.

        // The manifest key says which asset holds this credential, and the key
        // is unsigned controller data. A credential issued since #108 names its
        // own asset as `id`, so now that the signature has been checked the two
        // can be compared: disagreement means the entry sits under an asset the
        // issuer never put it in, whose revocation state says nothing about
        // this credential.
        if (typeof vc.id === 'string' && vc.id !== credentialDid) {
            return { status: 'unverified', reason: 'filed under an asset it does not name' };
        }

        // Sound where the credential names its asset. Where it does not --
        // anything issued before #108 -- this is best effort: an owner can
        // re-key a revoked credential under a fresh asset and the lookup
        // follows them there. Absence of `id` means unbound, not invalid, so
        // those credentials keep working rather than being marked down for
        // their age.
        const doc = await keymaster.resolveDID(credentialDid);

        if (doc?.didDocumentMetadata?.deactivated) {
            return { status: 'unverified', reason: 'revoked by the issuer' };
        }

        return { status: 'verified' };
    }
    catch (error: any) {
        // An unresolvable issuer or a gatekeeper failure lands here. Nothing
        // was disproved, so this is a gap in what we can tell the reader.
        return { status: 'unverified', reason: 'issuer could not be resolved' };
    }
}

// Runs the checks a few at a time. Serially, a profile with a long manifest and
// slow resolutions holds a request open for as long as its author likes.
async function checkManifest(
    keymaster: Keymaster | KeymasterClient,
    memberDid: string,
    manifest: Record<string, any>,
): Promise<Record<string, CredentialCheck>> {
    const entries = Object.entries(manifest).slice(0, MAX_CHECKED_CREDENTIALS);
    const results: Record<string, CredentialCheck> = {};

    for (let start = 0; start < entries.length; start += CREDENTIAL_CHECK_CONCURRENCY) {
        const batch = entries.slice(start, start + CREDENTIAL_CHECK_CONCURRENCY);

        await Promise.all(batch.map(async ([credentialDid, vc]) => {
            // A resolution that never returns would otherwise hold the whole
            // response open.
            let timer: ReturnType<typeof setTimeout> | undefined;
            const timeout = new Promise<CredentialCheck>(resolve => {
                timer = setTimeout(() => resolve({ status: 'unverified', reason: 'verification timed out' }), CREDENTIAL_CHECK_TIMEOUT_MS);
            });

            try {
                results[credentialDid] = await Promise.race([
                    checkManifestCredential(keymaster, memberDid, credentialDid, vc),
                    timeout,
                ]);
            } finally {
                clearTimeout(timer);
            }
        }));
    }

    return results;
}

export function createHeraldRoutes(ctx: HeraldContext): {
    router: express.Router;
    startDmailPollLoop: () => void;
} {
    const router = express.Router();
    const logins: Record<string, {
        response: string;
        challenge: string;
        did: string;
        verify: any;
    }> = {};

    function validateName(name: any): { ok: boolean; trimmedName?: string; message?: string } {
        if (!name || typeof name !== 'string') {
            return { ok: false, message: 'Name is required' };
        }
        const trimmedName = name.trim().toLowerCase();
        if (trimmedName.length < 3 || trimmedName.length > 32) {
            return { ok: false, message: 'Name must be 3-32 characters' };
        }
        if (!/^[a-z0-9_-]+$/.test(trimmedName)) {
            return { ok: false, message: 'Name can only contain letters, numbers, hyphens, and underscores' };
        }
        return { ok: true, trimmedName };
    }

    async function checkNameAvailability(trimmedName: string, excludeDid?: string): Promise<boolean> {
        const existingDid = await ctx.db.findDidByName(trimmedName);
        return !existingDid || existingDid === excludeDid;
    }

    async function issueOrUpdateCredential(did: string, user: any, trimmedName: string): Promise<void> {
        if (!MEMBERSHIP_SCHEMA_DID) {
            console.warn(`Skipping credential issuance for ${trimmedName}: ARCHON_HERALD_MEMBERSHIP_SCHEMA_DID is not set`);
            return;
        }

        // Herald names its identity in each call and never changes the
        // Keymaster's current identity, which other callers of a shared
        // Keymaster rely on.
        if (user.credentialDid) {
            const vc: any = await ctx.keymaster.getCredential(user.credentialDid, { identity: SERVICE_NAME });
            if (!vc) throw new Error('Failed to fetch existing credential');
            vc.credentialSubject.name = `${trimmedName}@${SERVICE_DOMAIN}`;
            vc.validFrom = new Date().toISOString();
            const updated = await ctx.keymaster.updateCredential(user.credentialDid, vc, { identity: SERVICE_NAME });
            if (!updated) throw new Error('Failed to update credential');
            user.credentialIssuedAt = new Date().toISOString();
            console.log(`Updated credential ${user.credentialDid} for ${trimmedName}`);
        } else {
            const boundCredential = await ctx.keymaster.bindCredential(did, {
                schema: MEMBERSHIP_SCHEMA_DID,
                validFrom: new Date().toISOString(),
                claims: { name: `${trimmedName}@${SERVICE_DOMAIN}` },
                identity: SERVICE_NAME,
            });
            const credentialDid = await ctx.keymaster.issueCredential(boundCredential, { controller: SERVICE_NAME });
            user.credentialDid = credentialDid;
            user.credentialIssuedAt = new Date().toISOString();
            console.log(`Issued new credential ${credentialDid} for ${trimmedName}`);
        }
    }

    async function revokeCredential(user: any, name: string): Promise<void> {
        if (user.credentialDid) {
            // A failure propagates so the caller keeps the name and this
            // record of the credential, and the delete can be retried.
            // Revoking signs as the credential's controller, Herald.
            await ctx.keymaster.revokeCredential(user.credentialDid);
            console.log(`Revoked credential ${user.credentialDid} for ${name}`);
            delete user.credentialDid;
            delete user.credentialIssuedAt;
        }
    }

    async function verifyBearerToken(req: Request): Promise<string | null> {
        const authHeader = req.headers.authorization;
        if (!authHeader?.startsWith('Bearer ')) return null;
        const response = authHeader.slice(7);
        if (!response) return null;
        const verify = await ctx.keymaster.verifyResponse(response, { identity: SERVICE_NAME, retries: 10 });
        if (!verify.match || !verify.responder) return null;
        return verify.responder;
    }

    async function ensureUser(did: string): Promise<User> {
        const now = new Date().toISOString();
        const existingUser = await ctx.db.getUser(did);
        if (existingUser) {
            return existingUser;
        }
        const user = { firstLogin: now, lastLogin: now, logins: 1 };
        await ctx.db.setUser(did, user);
        return user;
    }

    async function claimName(did: string, name: unknown): Promise<AccountResult> {
        const validation = validateName(name);
        if (!validation.ok) {
            return { status: 400, body: { ok: false, message: validation.message } };
        }
        const trimmedName = validation.trimmedName!;

        const user = await ensureUser(did);

        if (!(await checkNameAvailability(trimmedName, did))) {
            return { status: 409, body: { ok: false, message: 'Name already taken' } };
        }

        user.name = trimmedName;
        await issueOrUpdateCredential(did, user, trimmedName);
        await ctx.db.setUser(did, user);

        let credential = null;
        if (user.credentialDid) {
            credential = await ctx.keymaster.getCredential(user.credentialDid, { identity: SERVICE_NAME });
        }

        return {
            status: 200,
            body: {
                ok: true,
                name: trimmedName,
                did,
                credentialDid: user.credentialDid,
                credentialIssuedAt: user.credentialIssuedAt,
                credential,
            },
        };
    }

    async function findNameDid(name: string): Promise<string | null> {
        return ctx.db.findDidByName(name);
    }

    async function listUsers(): Promise<Record<string, User>> {
        return ctx.db.listUsers();
    }

    function buildRegistry(users: Record<string, User>): { version: number; updated: string; names: Record<string, string> } {
        const names: Record<string, string> = {};

        for (const [did, user] of Object.entries(users)) {
            if (user.name) {
                names[user.name] = did;
            }
        }

        return {
            version: 1,
            updated: new Date().toISOString(),
            names,
        };
    }

    async function resolveLightningEndpoint(name: string): Promise<{ did: string; endpoint: string; nostrPubkey?: string } | null> {
        const did = await findNameDid(name);
        if (!did) return null;

        const didDoc: any = await ctx.keymaster.resolveDID(did);
        if (!didDoc?.didDocument?.service) return null;

        const lightning = didDoc.didDocument.service.find(
            (s: any) => s.type === 'Lightning' || s.id?.endsWith('#lightning')
        );
        if (!lightning?.serviceEndpoint) return null;

        const pubkey = didDoc.didDocumentData?.nostr?.pubkey;
        return { did, endpoint: lightning.serviceEndpoint, ...(isNostrPubkey(pubkey) ? { nostrPubkey: pubkey } : {}) };
    }

    // The recipient's Nostr key when Herald can take zaps for the name: zaps
    // are configured, the name's DID publishes a Nostr key, and its Lightning
    // wallet is on this node. A zap's invoice is then made by this node's
    // mediator, whatever endpoint the DID names, so the mediator that makes it
    // is the one that reports its payment.
    async function zapRecipient(lightning: { did: string; nostrPubkey?: string }): Promise<string | null> {
        if (!ctx.zaps || !lightning.nostrPubkey) {
            return null;
        }
        try {
            return await ctx.zaps.mediator.published(lightning.did) ? lightning.nostrPubkey : null;
        }
        catch (error: any) {
            console.log(`Lightning mediator recipient check failed: ${error?.message ?? error}`);
            return null;
        }
    }

    async function resolveAvatarImage(name: string): Promise<{
    did: string;
    avatarDid: string;
    file: {
        data: Buffer;
        type: string;
        filename?: string;
        bytes?: number;
    };
} | null> {
        const did = await findNameDid(name);
        if (!did) return null;

        const memberDoc: any = await ctx.keymaster.resolveDID(did);
        const avatarDid = typeof memberDoc?.didDocumentData?.avatar === 'string'
            ? memberDoc.didDocumentData.avatar.trim()
            : '';

        if (!avatarDid) return null;

        const image = await ctx.keymaster.getImage(avatarDid);
        const data = image?.file?.data ?? null;

        if (!data || !Buffer.isBuffer(data) || !image?.file?.type || !image.image) {
            return null;
        }

        return {
            did,
            avatarDid,
            file: {
                ...image.file,
                data,
            },
        };
    }

    function getSafeAvatarContentType(contentType: string): string {
        const normalizedType = contentType.trim().toLowerCase();
        const allowedAvatarContentTypes = new Set([
            'image/avif',
            'image/gif',
            'image/jpeg',
            'image/jpg',
            'image/png',
            'image/webp',
        ]);

        return allowedAvatarContentTypes.has(normalizedType)
            ? normalizedType
            : 'application/octet-stream';
    }

    function isAuthenticated(req: Request, res: Response, next: NextFunction): void {
        if (!req.session.user && req.session.challenge) {
            const challengeData = logins[req.session.challenge];
            if (challengeData) {
                req.session.user = { did: challengeData.did };
            }
        }

        if (req.session.user) {
            return next();
        }
        res.status(401).send('You need to log in first');
    }

    function isOwner(req: Request, res: Response, next: NextFunction): void {
        isAuthenticated(req, res, () => {
            const userDid = req.session.user?.did;
            if (userDid === OWNER_DID) {
                return next();
            }
            res.status(403).send('Owner access required');
        });
    }

    async function loginUser(response: string): Promise<any> {
        const verify = await ctx.keymaster.verifyResponse(response, { identity: SERVICE_NAME, retries: 10 });

        if (verify.match) {
            const challenge = verify.challenge;
            const did = verify.responder!;
            const now = new Date().toISOString();
            const user = await ctx.db.getUser(did);

            if (user) {
                user.lastLogin = now;
                user.logins = (user.logins || 0) + 1;
                await ctx.db.setUser(did, user);
            } else {
                await ctx.db.setUser(did, {
                    firstLogin: now,
                    lastLogin: now,
                    logins: 1,
                });
            }

            logins[challenge] = {
                response,
                challenge,
                did,
                verify,
            };
        }

        return verify;
    }

    const corsOptions = {
        origin: true,
        methods: ['GET', 'POST', 'PUT', 'DELETE'],
        credentials: true,
        optionsSuccessStatus: 200
    };

    router.use(cors(corsOptions));

    router.options('/api/{*path}', cors(corsOptions));
    router.options('/.well-known/{*path}', cors(corsOptions));

    function poppyAccounts(): PoppyAccounts {
        return {
            async createChallenge(callback: string, description: string) {
                // @ts-ignore - callback and description are carried in the challenge for the wallet
                return ctx.keymaster.createChallenge({ callback, description }, { controller: SERVICE_NAME });
            },
            async verifyResponse(response: string) {
                const verify = await ctx.keymaster.verifyResponse(response, { identity: SERVICE_NAME, retries: 10 });
                return { match: Boolean(verify.match), challenge: verify.challenge, responder: verify.responder };
            },
            async ensureUser(did: string) {
                await ensureUser(did);
            },
            async nameOf(did: string) {
                return (await ctx.db.getUser(did))?.name;
            },
            async lookupName(raw: string) {
                const name = raw.trim().toLowerCase();
                const did = await findNameDid(name);
                return did ? { name, did } : null;
            },
            async member(raw: string) {
                const memberDid = await findNameDid(raw.trim().toLowerCase());
                if (!memberDid) {
                    return null;
                }
                const didDoc = await ctx.keymaster.resolveDID(memberDid);
                const manifest = (didDoc.didDocumentData as { manifest?: Record<string, any> })?.manifest ?? {};
                return { ...didDoc, credentialStatus: await checkManifest(ctx.keymaster, memberDid, manifest) };
            },
            async resolveDid(did: string) {
                // Only DIDs: the keymaster would also resolve this wallet's aliases.
                if (!/^did:[a-z0-9]+:\S+$/.test(did)) {
                    return null;
                }
                try {
                    return await ctx.keymaster.resolveDID(did);
                }
                catch {
                    return null;
                }
            },
            async directory() {
                return buildRegistry(await listUsers());
            },
            async profile(did: string) {
                const user = await ctx.db.getUser(did);
                return user ? {
                    did,
                    name: user.name,
                    credentialDid: user.credentialDid,
                    credentialIssuedAt: user.credentialIssuedAt,
                } : null;
            },
            async credential(did: string) {
                const user = await ctx.db.getUser(did);
                if (!user?.credentialDid) {
                    return { status: 404, body: { error: 'credential_not_found' } };
                }
                return {
                    status: 200,
                    body: {
                        credentialDid: user.credentialDid,
                        credentialIssuedAt: user.credentialIssuedAt,
                        credential: await ctx.keymaster.getCredential(user.credentialDid, { identity: SERVICE_NAME }),
                    },
                };
            },
            setName: claimName,
            async deleteName(did: string) {
                const user = await ctx.db.getUser(did);
                const deletedName = user?.name;
                if (!user || !deletedName) {
                    return { status: 404, body: { ok: false, message: 'No name to delete' } };
                }
                await revokeCredential(user, deletedName);
                delete user.name;
                await ctx.db.setUser(did, user);
                return { status: 200, body: { ok: true, message: `name '${deletedName}' deleted and credential revoked` } };
            },
        };
    }

    // Helper function for OAuth
    async function getMemberByDID(did: string): Promise<any> {
        const user = await ctx.db.getUser(did);
        if (user) {
            return {
                ...user,
                did,
                handle: user.name
            };
        }
        return null;
    }

    // Mount OAuth routes (ctx.keymaster accessed lazily)
    // ctx.db is set after the routes are registered, so it is read per call.
    const oauthRouter = createOAuthRoutes(() => ctx.keymaster, getMemberByDID, {
        setOAuthClient: client => ctx.db.setOAuthClient(client),
        getOAuthClient: clientId => ctx.db.getOAuthClient(clientId),
        deleteOAuthClient: clientId => ctx.db.deleteOAuthClient(clientId),
        listOAuthClients: () => ctx.db.listOAuthClients(),
    });
    router.use('/oauth', oauthRouter);
    console.log('OAuth routes mounted at /oauth');

    // Personal Agent Protocol (Poppy) Company endpoints, opt-in.
    let poppy: Poppy | null = null;
    if (POPPY_ENABLED) {
        if (!DRAWBRIDGE_PUBLIC_HOST.startsWith('https://')) {
            console.warn('Poppy: ARCHON_DRAWBRIDGE_PUBLIC_HOST is not HTTPS; Personal Agents will not accept this issuer');
        }
        const kv = ctx.poppyKv
            ?? (POPPY_STORE === 'memory' ? new MemoryKV() : new RedisKV(REDIS_URL, `${SERVICE_NAME}:poppy`));
        poppy = createPoppy({
            config: createPoppyConfig(DRAWBRIDGE_PUBLIC_HOST, SERVICE_DOMAIN || SERVICE_NAME, WALLET_URL),
            store: new PoppyStore(kv),
            agents: new AgentDirectory(fetchPublicHttpsOnce),
            accounts: poppyAccounts(),
        });
        router.use('/poppy', poppy.router);
        router.use(poppy.wellKnown);
        console.log('Poppy Company endpoints mounted at /poppy');
    }

    // Personal Agents connected to the signed-in User's account, for Herald's
    // account settings (Poppy guides, "Account settings").
    router.get('/api/poppy/connections', isAuthenticated, async (req: Request, res: Response) => {
        if (!poppy) {
            res.status(404).json({ error: 'Personal Agent Protocol is not enabled' });
            return;
        }
        try {
            res.json({ connections: await poppy.listConnections(req.session.user!.did) });
        }
        catch (error) {
            console.log(error);
            res.status(500).json({ error: 'Could not list connected agents' });
        }
    });

    router.delete('/api/poppy/connections/:id', isAuthenticated, async (req: Request, res: Response) => {
        if (!poppy) {
            res.status(404).json({ error: 'Personal Agent Protocol is not enabled' });
            return;
        }
        try {
            const removed = await poppy.disconnect(req.session.user!.did, String(req.params.id));
            res.status(removed ? 200 : 404).json({ ok: removed });
        }
        catch (error) {
            console.log(error);
            res.status(500).json({ error: 'Could not disconnect the agent' });
        }
    });

    // OIDC Discovery at root level (required by spec)
    router.get('/.well-known/openid-configuration', (_req: Request, res: Response) => {
        const issuer = PUBLIC_URL;
        res.json({
            issuer,
            authorization_endpoint: `${issuer}/oauth/authorize`,
            token_endpoint: `${issuer}/oauth/token`,
            userinfo_endpoint: `${issuer}/oauth/userinfo`,
            response_types_supported: ['code'],
            subject_types_supported: ['public'],
            id_token_signing_alg_values_supported: ['ES256'],
            code_challenge_methods_supported: ['S256'],
            scopes_supported: ['openid', 'profile'],
            claims_supported: ['sub', 'name', 'preferred_username', 'picture']
        });
    });

    router.get('/api/version', async (_: Request, res: Response) => {
        try {
            res.json(1);
        } catch (error) {
            console.log(error);
            res.status(500).send(String(error));
        }
    });

    router.get('/api/config', (_: Request, res: Response) => {
        res.json({
            serviceName: SERVICE_NAME,
            serviceDID: ctx.serviceDID,
            ...(SENDGRID_API_KEY ? { relayAgent: ctx.serviceDID } : {}),
            serviceDomain: SERVICE_DOMAIN,
            publicUrl: PUBLIC_URL,
            walletUrl: WALLET_URL,
            explorerUrl: EXPLORER_URL,
        });
    });

    router.get('/api/challenge', async (req: Request, res: Response) => {
        try {
            const challenge = await ctx.keymaster.createChallenge({
            // @ts-ignore
                callback: `${PUBLIC_URL}/api/login`
            }, { controller: SERVICE_NAME });
            req.session.challenge = challenge;
            const challengeURL = `${WALLET_URL}?challenge=${challenge}`;

            const doc = await ctx.keymaster.resolveDID(challenge);
            console.log(JSON.stringify(doc, null, 4));
            res.json({ challenge, challengeURL });
        } catch (error) {
            console.log(error);
            res.status(500).send(String(error));
        }
    });

    // Email bridge: inbound email webhook (SendGrid Inbound Parse)
    //
    // SendGrid sends an email as a multipart form: its text parts as fields
    // and each attachment as a file part (attachment1, attachment2, ...). It
    // retries any answer that is not 2xx until it gives up, so an email this
    // route will never accept is answered 200 with what was done instead.
    // The bridge and the secret are checked before the body is read, so that
    // a caller without the secret cannot make Herald buffer an upload.
    const inboundEmailUpload = multer({
        storage: multer.memoryStorage(),
        limits: { fileSize: INBOUND_FILE_LIMIT, files: INBOUND_FILES_LIMIT, fieldSize: INBOUND_FIELD_LIMIT },
    }).any();
    const inboundEmailGate = (req: Request, res: Response, next: NextFunction) => {
        if (!ctx.emailBridge?.isConfigured()) {
            res.status(404).json({ error: 'Email bridge not configured' });
            return;
        }

        // The secret is a query parameter of the Inbound Parse URL configured
        // at SendGrid. Herald does not start with SendGrid configured and no
        // secret (webhookSecretProblem).
        if (WEBHOOK_SECRET && !secretMatches(req.query.secret, WEBHOOK_SECRET)) {
            console.warn('Inbound email webhook rejected: invalid or missing secret');
            res.status(401).json({ error: 'Unauthorized' });
            return;
        }

        inboundEmailUpload(req, res, (error?: unknown) => {
            if (error instanceof multer.MulterError) {
                const part = error.field ? ` (${error.field})` : '';
                console.warn(`Inbound email not accepted: ${error.code}${part}`);
                res.status(200).json({ ok: true, action: 'too-large' });
                return;
            }
            next(error);
        });
    };
    // Adds an inbound email's attachments to its dmail before it is sent. One
    // that the Keymaster refuses is logged and left out, and the rest of the
    // email is still delivered.
    const attachInboundFiles = async (dmailDid: string, files: Request['files']) => {
        const list = Array.isArray(files) ? files : [];
        if (list.length === 0) {
            return;
        }
        const names = ctx.emailBridge!.attachmentNames(list.map(file => file.originalname));
        for (const [index, file] of list.entries()) {
            try {
                if (!await ctx.keymaster.addDmailAttachment(dmailDid, names[index], file.buffer, { identity: SERVICE_NAME })) {
                    console.warn(`Inbound email attachment ${file.fieldname} not added to ${dmailDid}`);
                }
            } catch (error) {
                console.warn(`Inbound email attachment ${file.fieldname} not added to ${dmailDid}:`, error);
            }
        }
    };
    router.post('/api/inbound-email', inboundEmailGate, async (req: Request, res: Response) => {
        // The gate has checked that the bridge is configured.
        const emailBridge = ctx.emailBridge!;
        try {
            const email = emailBridge.parseInboundEmail(req.body);
            if (!email) {
                console.warn('Inbound email missing required fields');
                res.status(400).json({ error: 'Missing from or to fields' });
                return;
            }

            const spamScore = parseFloat(email.spam_score || '0');
            if (spamScore > 5) {
                console.warn(`Inbound email rejected: spam score ${spamScore} from ${email.from}`);
                res.status(200).json({ ok: true, action: 'spam-rejected' });
                return;
            }

            const token = emailBridge.extractReplyToken(email.to);
            if (token) {
                const tokenData = await emailBridge.lookupToken(token);
                if (!tokenData) {
                    console.warn(`Inbound email with expired/unknown token from ${email.from}`);
                    res.status(200).json({ ok: true, action: 'token-expired' });
                    return;
                }

                // Reply to an outbound email: create dmail to original sender
                const replyFromEmail = emailBridge.extractEmailAddress(email.from) || email.from;
                const dmailMessage = {
                    to: [tokenData.senderDid],
                    cc: [] as string[],
                    subject: `[email from ${replyFromEmail}] ${email.subject}`,
                    body: email.text || '(no text content)',
                    reference: tokenData.originalDmailDid,
                };
                const dmailDid = await ctx.keymaster.createDmail(dmailMessage, { registry: 'hyperswarm', controller: SERVICE_NAME });
                await attachInboundFiles(dmailDid, req.files);
                const noticeDid = await ctx.keymaster.sendDmail(dmailDid, { identity: SERVICE_NAME });

                await emailBridge.storeEmailMapping(dmailDid, replyFromEmail, tokenData.senderDid);
                console.log(`Inbound email from ${email.from} → dmail ${dmailDid} to ${tokenData.senderDid} (notice: ${noticeDid})`);
                res.status(200).json({ ok: true, action: 'delivered', dmailDid });
                return;
            }

            // No reply token — try to resolve recipient as a Herald name
            const recipientName = emailBridge.extractRecipientName(email.to);
            if (!recipientName) {
                console.warn(`Inbound email with no recognizable recipient from ${email.from} to ${email.to}`);
                res.status(200).json({ ok: true, action: 'no-recipient-ignored' });
                return;
            }

            const recipientDid = await ctx.db.findDidByName(recipientName);
            if (!recipientDid) {
                console.warn(`Inbound email to unknown Herald name "${recipientName}" from ${email.from}`);
                res.status(200).json({ ok: true, action: 'unknown-name-ignored' });
                return;
            }

            // Unsolicited inbound: create dmail from Herald to the named recipient
            const senderEmail = emailBridge.extractEmailAddress(email.from) || email.from;
            const dmailMessage = {
                to: [recipientDid],
                cc: [] as string[],
                subject: `[email from ${senderEmail}] ${email.subject}`,
                body: email.text || '(no text content)',
            };
            const dmailDid = await ctx.keymaster.createDmail(dmailMessage, { registry: 'hyperswarm', controller: SERVICE_NAME });
            await attachInboundFiles(dmailDid, req.files);
            const noticeDid = await ctx.keymaster.sendDmail(dmailDid, { identity: SERVICE_NAME });

            await emailBridge.storeEmailMapping(dmailDid, senderEmail, recipientDid);
            console.log(`Inbound email from ${email.from} → dmail ${dmailDid} to ${recipientName} (${recipientDid}) (notice: ${noticeDid})`);
            res.status(200).json({ ok: true, action: 'delivered', dmailDid });
        } catch (error) {
            console.error('Error processing inbound email:', error);
            res.status(200).json({ ok: true, action: 'error' });
        }
    });

    // Email bridge: send email (authenticated)
    router.post('/api/send-email', async (req: Request, res: Response) => {
        try {
            if (!ctx.emailBridge?.isConfigured()) {
                res.status(404).json({ error: 'Email bridge not configured' });
                return;
            }

            const senderDid = await verifyBearerToken(req);
            if (!senderDid) {
                res.status(401).json({ error: 'Authentication required' });
                return;
            }

            const user = await ctx.db.getUser(senderDid);
            if (!user?.name) {
                res.status(403).json({ error: 'Herald name required to send email' });
                return;
            }

            const { to, subject, body, dmailDid } = req.body;
            if (!to || !subject || !body || !dmailDid) {
                res.status(400).json({ error: 'Missing required fields: to, subject, body, dmailDid' });
                return;
            }

            const result = await ctx.emailBridge.sendEmail({
                to,
                subject,
                body,
                senderName: user.name,
                senderDid,
                dmailDid,
            });

            console.log(`Email sent by ${user.name} (${senderDid}) to ${to}`);
            res.json({ ok: true, token: result.token });
        } catch (error) {
            console.error('Error sending email:', error);
            res.status(500).json({ error: 'Failed to send email' });
        }
    });

    router.get('/api/login', cors(corsOptions), async (req: Request, res: Response) => {
        try {
            const { response } = req.query;
            if (typeof response !== 'string') {
                res.status(400).json({ error: 'Missing or invalid response param' });
                return;
            }
            const verify = await loginUser(response);
            // A session is for a response that matched, from a responder the
            // verifier named. One that did not match signs nobody in.
            if (!verify.challenge || !verify.match || !verify.responder) {
                res.json({ authenticated: false });
                return;
            }
            req.session.user = {
                did: verify.responder
            };
            res.json({ authenticated: verify.match });
        } catch (error) {
            console.log(error);
            res.status(500).send(String(error));
        }
    });

    router.post('/api/login', cors(corsOptions), async (req: Request, res: Response) => {
        try {
            const { response } = req.body;
            const verify = await loginUser(response);
            // A session is for a response that matched, from a responder the
            // verifier named. One that did not match signs nobody in.
            if (!verify.challenge || !verify.match || !verify.responder) {
                res.json({ authenticated: false });
                return;
            }
            req.session.user = {
                did: verify.responder
            };
            res.json({ authenticated: verify.match });
        } catch (error) {
            console.log(error);
            res.status(500).send(String(error));
        }
    });

    router.post('/api/logout', async (req: Request, res: Response) => {
        try {
            req.session.destroy(err => {
                if (err) {
                    console.log(err);
                }
            });
            res.json({ ok: true });
        }
        catch (error) {
            console.log(error);
            res.status(500).send(String(error));
        }
    });

    router.get('/api/check-auth', async (req: Request, res: Response) => {
        try {
            if (!req.session.user && req.session.challenge) {
                const challengeData = logins[req.session.challenge];
                if (challengeData) {
                    req.session.user = { did: challengeData.did };
                }
            }

            const isAuthenticated = !!req.session.user;
            const userDID = isAuthenticated ? req.session.user?.did : null;
            let profile: any = null;

            if (isAuthenticated && userDID) {
                profile = await ctx.db.getUser(userDID);
            }

            const auth = {
                isAuthenticated,
                userDID,
                isOwner: isAuthenticated && userDID === OWNER_DID,
                profile,
            };

            res.json(auth);
        }
        catch (error) {
            console.log(error);
            res.status(500).send(String(error));
        }
    });

    router.get('/api/users', isAuthenticated, async (_: Request, res: Response) => {
        try {
            const users = Object.keys(await listUsers());
            res.json(users);
        }
        catch (error) {
            console.log(error);
            res.status(500).send(String(error));
        }
    });

    router.get('/api/admin', isOwner, async (_: Request, res: Response) => {
        try {
            res.json({ users: await listUsers() });
        }
        catch (error) {
            console.log(error);
            res.status(500).send(String(error));
        }
    });

    // Publish registry to IPFS and update IPNS
    router.post('/api/admin/publish', isOwner, async (_: Request, res: Response) => {
        try {
        // Build registry from DB
            const registry = buildRegistry(await listUsers());

            const registryJson = JSON.stringify(registry, null, 2);

            // Add to IPFS
            const formData = new FormData();
            formData.append('file', new Blob([registryJson], { type: 'application/json' }), 'registry.json');

            const addResponse = await fetch(`${IPFS_API_URL}/add?pin=true`, {
                method: 'POST',
                body: formData
            });

            if (!addResponse.ok) {
                throw new Error(`IPFS add failed: ${addResponse.statusText}`);
            }

            const addResult = await addResponse.json();
            const cid = addResult.Hash;

            console.log(`Registry added to IPFS: ${cid}`);

            // Publish to IPNS
            const publishResponse = await fetch(
                `${IPFS_API_URL}/name/publish?arg=/ipfs/${cid}&key=${IPNS_KEY_NAME}`,
                { method: 'POST' }
            );

            if (!publishResponse.ok) {
                throw new Error(`IPNS publish failed: ${publishResponse.statusText}`);
            }

            const publishResult = await publishResponse.json();

            console.log(`Registry published to IPNS: ${publishResult.Name}`);

            res.json({
                ok: true,
                cid,
                ipns: publishResult.Name,
                registry
            });
        }
        catch (error: any) {
            console.log(error);
            res.status(500).json({ ok: false, error: error.message || String(error) });
        }
    });

    router.get('/api/profile/:did', isAuthenticated, async (req: Request, res: Response) => {
        try {
            const did = req.params.did as string;
            const user = await ctx.db.getUser(did);
            if (!user) {
                res.status(404).send('Not found');
                return;
            }

            const profile: User = { ...user };

            profile.did = did;
            profile.isUser = (req.session?.user?.did === did);

            res.json(profile);
        }
        catch (error) {
            console.log(error);
            res.status(500).send(String(error));
        }
    });

    router.get('/api/profile/:did/name', isAuthenticated, async (req: Request, res: Response) => {
        try {
            const did = req.params.did as string;
            const user = await ctx.db.getUser(did);
            if (!user) {
                res.status(404).send('Not found');
                return;
            }

            res.json({ name: user.name });
        }
        catch (error) {
            console.log(error);
            res.status(500).send(String(error));
        }
    });

    router.put('/api/profile/:did/name', isAuthenticated, async (req: Request, res: Response) => {
        try {
            const did = req.params.did as string;

            if (!req.session.user || req.session.user.did !== did) {
                res.status(403).json({ message: 'Forbidden' });
                return;
            }

            const validation = validateName(req.body.name);
            if (!validation.ok) {
                res.status(400).json({ ok: false, message: validation.message });
                return;
            }
            const trimmedName = validation.trimmedName!;

            const user = await ctx.db.getUser(did);
            if (!user) {
                res.status(404).send('Not found');
                return;
            }

            if (!(await checkNameAvailability(trimmedName, did))) {
                res.status(409).json({ ok: false, message: 'Name already taken' });
                return;
            }

            user.name = trimmedName;
            await issueOrUpdateCredential(did, user, trimmedName);
            await ctx.db.setUser(did, user);

            res.json({ ok: true, message: `name set to ${trimmedName}` });
        }
        catch (error) {
            console.log(error);
            res.status(500).send(String(error));
        }
    });

    // Delete name and revoke credential (session-based)
    router.delete('/api/profile/:did/name', isAuthenticated, async (req: Request, res: Response) => {
        try {
            const did = req.params.did as string;

            if (!req.session.user || req.session.user.did !== did) {
                res.status(403).json({ message: 'Forbidden' });
                return;
            }

            const user = await ctx.db.getUser(did);
            if (!user) {
                res.status(404).send('Not found');
                return;
            }

            const deletedName = user.name;

            await revokeCredential(user, deletedName || '');
            delete user.name;
            await ctx.db.setUser(did, user);

            res.json({ ok: true, message: `name '${deletedName}' deleted and credential revoked` });
        }
        catch (error) {
            console.log(error);
            res.status(500).send(String(error));
        }
    });

    // Stateless name claim (Bearer token auth)
    router.put('/api/name', async (req: Request, res: Response) => {
        try {
            const did = await verifyBearerToken(req);
            if (!did) {
                res.status(401).json({ ok: false, message: 'Valid Bearer token (response DID) required' });
                return;
            }

            const result = await claimName(did, req.body.name);
            res.status(result.status).json(result.body);
        }
        catch (error) {
            console.log(error);
            res.status(500).send(String(error));
        }
    });

    // Stateless name delete (Bearer token auth)
    router.delete('/api/name', async (req: Request, res: Response) => {
        try {
            const did = await verifyBearerToken(req);
            if (!did) {
                res.status(401).json({ ok: false, message: 'Valid Bearer token (response DID) required' });
                return;
            }

            const user = await ctx.db.getUser(did);
            if (!user) {
                res.status(404).json({ ok: false, message: 'User not found' });
                return;
            }

            const deletedName = user.name;

            if (!deletedName) {
                res.status(404).json({ ok: false, message: 'No name to delete' });
                return;
            }

            await revokeCredential(user, deletedName);
            delete user.name;
            await ctx.db.setUser(did, user);

            res.json({ ok: true, message: `name '${deletedName}' deleted and credential revoked` });
        }
        catch (error) {
            console.log(error);
            res.status(500).send(String(error));
        }
    });

    // Export name registry for IPNS publication
    router.get('/api/registry', async (_: Request, res: Response) => {
        try {
            res.json(buildRegistry(await listUsers()));
        }
        catch (error) {
            console.log(error);
            res.status(500).send(String(error));
        }
    });

    // Resolve a name to a DID
    router.get('/api/name/:name', async (req: Request, res: Response) => {
        try {
            const name = (req.params.name as string).trim().toLowerCase();
            const did = await findNameDid(name);
            if (did) {
                res.json({ name, did });
                return;
            }

            res.status(404).json({ error: 'Name not found' });
        }
        catch (error) {
            console.log(error);
            res.status(500).send(String(error));
        }
    });

    // Public directory.json - same as /api/registry for IPNS compatibility
    router.get('/directory.json', async (_: Request, res: Response) => {
        try {
            res.json(buildRegistry(await listUsers()));
        }
        catch (error) {
            console.log(error);
            res.status(500).send(String(error));
        }
    });

    // Resolve a member name to their DID document
    // Public API endpoint for member lookup
    router.get('/api/member/:name', async (req: Request, res: Response) => {
        try {
            const name = (req.params.name as string).trim().toLowerCase();
            const memberDid = await findNameDid(name);
            if (!memberDid) {
                res.status(404).json({ error: 'Name not found', name });
                return;
            }

            // Fetch DID document from gatekeeper
            const didDoc = await ctx.keymaster.resolveDID(memberDid);

            // Reported alongside the document rather than inside it: the
            // manifest is part of didDocumentData, and annotating a resolved
            // DID document with fields of our own is the conformance mistake
            // #676 removed.
            const manifest = (didDoc.didDocumentData as { manifest?: Record<string, any> })?.manifest ?? {};
            const credentialStatus = await checkManifest(ctx.keymaster, memberDid, manifest);

            res.json({ ...didDoc, credentialStatus });
        }
        catch (error: any) {
            console.log(error);
            res.status(500).json({ error: error.message || String(error) });
        }
    });

    // Resolve a member name to their avatar image
    router.get('/api/name/:name/avatar', async (req: Request, res: Response) => {
        try {
            const name = (req.params.name as string).trim().toLowerCase();
            const avatar = await resolveAvatarImage(name);

            if (!avatar) {
                res.status(404).json({ error: 'Avatar not found', name });
                return;
            }

            res.set('X-Content-Type-Options', 'nosniff');
            res.set('Content-Type', getSafeAvatarContentType(avatar.file.type));
            res.set('Content-Length', String(avatar.file.data.length));
            if (avatar.file.filename) {
                res.set('Content-Disposition', `inline; filename="${encodeURIComponent(avatar.file.filename)}"`);
            }

            res.send(avatar.file.data);
        }
        catch (error: any) {
            console.log(error);
            res.status(500).json({ error: error.message || String(error) });
        }
    });


    // Admin: Delete a user
    router.delete('/api/admin/user/:did', isOwner, async (req: Request, res: Response) => {
        try {
            const did = decodeURIComponent(req.params.did as string);
            const user = await ctx.db.getUser(did);
            if (!user) {
                res.status(404).json({ error: 'User not found' });
                return;
            }

            // Don't allow deleting the owner
            if (did === OWNER_DID) {
                res.status(403).json({ error: 'Cannot delete the owner account' });
                return;
            }

            const userName = user.name || did;
            await ctx.db.deleteUser(did);

            console.log(`Deleted user ${userName} (${did})`);
            res.json({ ok: true, message: `User ${userName} deleted` });
        }
        catch (error: any) {
            console.log(error);
            res.status(500).json({ error: error.message || String(error) });
        }
    });

    // Get member's credential
    router.get('/api/credential', isAuthenticated, async (req: Request, res: Response) => {
        try {
            const userDid = req.session.user?.did;
            if (!userDid) {
                res.status(401).json({ error: 'Not authenticated' });
                return;
            }

            const user = await ctx.db.getUser(userDid);

            if (!user) {
                res.status(404).json({ error: 'User not found' });
                return;
            }

            if (!user.credentialDid) {
                res.json({
                    hasCredential: false,
                    name: user.name || null,
                    message: 'No credential issued yet'
                });
                return;
            }

            // Fetch the credential
            const credential = await ctx.keymaster.getCredential(user.credentialDid, { identity: SERVICE_NAME });

            res.json({
                hasCredential: true,
                credentialDid: user.credentialDid,
                credentialIssuedAt: user.credentialIssuedAt,
                credential
            });
        }
        catch (error: any) {
            console.log(error);
            const errorMsg = error?.message || error?.error || (typeof error === 'string' ? error : JSON.stringify(error));
            res.status(500).json({ error: errorMsg });
        }
    });


    // LUD16 Lightning Address support
    const LN_MIN_SENDABLE = 1000;        // 1 sat in msats
    const LN_MAX_SENDABLE = 100000000000; // 100k sats in msats

    // The LUD-06 metadata of a name. The metadata answer serves it, and a
    // plain payment's invoice commits to its SHA-256, so both use this.
    function lnurlMetadata(name: string): string {
        return JSON.stringify([
            ['text/plain', `Payment to ${name}@${SERVICE_DOMAIN}`],
            ['text/identifier', `${name}@${SERVICE_DOMAIN}`]
        ]);
    }

    router.get('/.well-known/lnurlp/:name', async (req: Request, res: Response) => {
        try {
            const name = (req.params.name as string).trim().toLowerCase();
            const result = await resolveLightningEndpoint(name);

            if (!result) {
                res.json({ status: 'ERROR', reason: 'No Lightning service found for this name' });
                return;
            }

            // zapRecipient answers only when ctx.zaps is set.
            const zaps = await zapRecipient(result)
                ? { allowsNostr: true, nostrPubkey: ctx.zaps!.signer.pubkey }
                : {};

            res.json({
                tag: 'payRequest',
                callback: `${PUBLIC_URL}/api/lnurlp/${name}/callback`,
                minSendable: LN_MIN_SENDABLE,
                maxSendable: LN_MAX_SENDABLE,
                metadata: lnurlMetadata(name),
                ...zaps,
            });
        }
        catch (error: any) {
            console.log(error);
            res.json({ status: 'ERROR', reason: error.message || 'Internal error' });
        }
    });

    router.get('/api/lnurlp/:name/callback', async (req: Request, res: Response) => {
        try {
            const name = (req.params.name as string).trim().toLowerCase();
            const amount = parseInt(req.query.amount as string, 10);

            if (!amount || amount < LN_MIN_SENDABLE || amount > LN_MAX_SENDABLE) {
                res.json({ status: 'ERROR', reason: `Amount must be between ${LN_MIN_SENDABLE} and ${LN_MAX_SENDABLE} msats` });
                return;
            }

            const result = await resolveLightningEndpoint(name);
            if (!result) {
                res.json({ status: 'ERROR', reason: 'No Lightning service found for this name' });
                return;
            }

            // A zap request (NIP-57) is the invoice's description; otherwise
            // the name's metadata is, as LUD-06 asks.
            let description = lnurlMetadata(name);
            let zap: Exclude<ReturnType<typeof readZapRequest>, string> | null = null;
            const nostr = req.query.nostr;

            if (nostr !== undefined) {
                const recipient = await zapRecipient(result);
                if (!recipient || !ctx.zaps) {
                    res.json({ status: 'ERROR', reason: 'This name does not accept zaps' });
                    return;
                }
                if (typeof nostr !== 'string') {
                    res.json({ status: 'ERROR', reason: 'nostr must be given once' });
                    return;
                }
                // The amount tag is compared with the amount as written, and
                // the invoice is made in whole satoshis.
                if (req.query.amount !== String(amount) || amount % 1000 !== 0) {
                    res.json({ status: 'ERROR', reason: 'A zap amount must be a whole number of satoshis, given in millisatoshis' });
                    return;
                }
                if (Buffer.byteLength(nostr, 'utf8') > ZAP_DESCRIPTION_LIMIT) {
                    res.json({ status: 'ERROR', reason: `Zap request must be at most ${ZAP_DESCRIPTION_LIMIT} bytes` });
                    return;
                }
                const read = readZapRequest(nostr, { recipient, amount, receiptPubkey: ctx.zaps.signer.pubkey });
                if (typeof read === 'string') {
                    res.json({ status: 'ERROR', reason: read });
                    return;
                }
                if (ctx.zaps.watcher.full) {
                    res.json({ status: 'ERROR', reason: 'Too many zaps are waiting for payment; try again later' });
                    return;
                }
                zap = read;
                description = nostr;
            }

            // LUD16 amount is in millisatoshis, convert to satoshis for Lightning endpoint
            const amountSats = Math.floor(amount / 1000);

            if (zap && ctx.zaps) {
                // A zap's invoice comes from this node's mediator, the one
                // that reports its payment, whatever endpoint the DID names.
                const data: any = await ctx.zaps.mediator.invoice(result.did, amountSats, description);
                const pr = data?.paymentRequest;
                // The receipt is valid only for an invoice that commits to the
                // zap request, and is published only once the invoice is paid.
                // The payment hash watched is the invoice's own.
                const fields = typeof pr === 'string' ? readBolt11(pr) : null;
                if (!fields || !fields.paymentHash
                    || (data.paymentHash !== undefined && data.paymentHash !== fields.paymentHash)
                    || fields.descriptionHash !== sha256Hex(description)) {
                    res.json({ status: 'ERROR', reason: 'Lightning service did not return an invoice for the zap request' });
                    return;
                }
                const added = ctx.zaps.watcher.add({
                    did: result.did,
                    paymentHash: fields.paymentHash,
                    request: description,
                    event: zap.event,
                    relays: zap.relays,
                    bolt11: pr,
                    expiresAt: (fields.timestamp + fields.expiry) * 1000,
                });
                if (!added) {
                    res.json({ status: 'ERROR', reason: 'Too many zaps are waiting for payment; try again later' });
                    return;
                }
                res.json({ pr, routes: [] });
                return;
            }

            const invoiceUrl = `${result.endpoint}?amount=${amountSats}&description=${encodeURIComponent(description)}`;
            const fetchOptions: any = {};

            if (result.endpoint.includes('.onion') && TOR_PROXY) {
                const [host, port] = TOR_PROXY.split(':');
                fetchOptions.dispatcher = socksDispatcher({
                    type: 5,
                    host: host || 'localhost',
                    port: parseInt(port || '9050'),
                });
            }

            // Only the SOCKS-dispatched path needs undici's fetch; clearnet stays
            // on the built-in one, which the rest of this service uses (#916).
            const doFetch = fetchOptions.dispatcher ? socksEgress.fetch : fetch;
            const response = await doFetch(invoiceUrl, fetchOptions);
            if (!response.ok) {
                res.json({ status: 'ERROR', reason: 'Lightning service returned an error' });
                return;
            }

            const data: any = await response.json();
            const pr = data.pr || data.paymentRequest;

            // Normalize to LUD06 format (pr + routes)
            res.json({
                pr,
                routes: data.routes || [],
            });
        }
        catch (error: any) {
            console.log(error);
            res.json({ status: 'ERROR', reason: error.message || 'Internal error' });
        }
    });

    // ── Well-Known Endpoints (Issue #4) ─────────────────────────────────

    // GET /.well-known/names — list/directory of registered names
    router.get('/.well-known/names', async (_: Request, res: Response) => {
        try {
            res.json(buildRegistry(await listUsers()));
        }
        catch (error) {
            console.log(error);
            res.status(500).send(String(error));
        }
    });

    // GET /.well-known/names/:name — resolve a name to a DID
    router.get('/.well-known/names/:name', async (req: Request, res: Response) => {
        try {
            const name = (req.params.name as string).trim().toLowerCase();
            const did = await findNameDid(name);

            if (!did) {
                res.status(404).json({ error: 'Name not found' });
                return;
            }

            res.json({ name, did });
        }
        catch (error) {
            console.log(error);
            res.status(500).send(String(error));
        }
    });

    // GET /.well-known/nostr.json?name=<name> — NIP-05. Answers the Nostr key
    // that the name's DID publishes as didDocumentData.nostr.pubkey. A name
    // that is unknown, or whose DID has no valid key, and a request without a
    // name get an empty list, which is how NIP-05 says "not found". The list of
    // names is not served here: /.well-known/names is the directory.
    router.get('/.well-known/nostr.json', async (req: Request, res: Response) => {
        // NIP-05 asks for `*`; the router's CORS middleware reflects the origin.
        res.set('Access-Control-Allow-Origin', '*');
        res.removeHeader('Access-Control-Allow-Credentials');
        try {
            const names: Record<string, string> = {};
            const requested = req.query.name;

            if (typeof requested === 'string' && requested.trim()) {
                const name = requested.trim().toLowerCase();
                const did = await findNameDid(name);
                if (did) {
                    const doc: any = await ctx.keymaster.resolveDID(did);
                    const pubkey = doc?.didDocumentData?.nostr?.pubkey;
                    if (typeof pubkey === 'string' && /^[0-9a-f]{64}$/.test(pubkey)) {
                        names[name] = pubkey;
                    }
                }
            }

            res.json({ names });
        }
        catch (error) {
            console.log(error);
            res.status(500).json({ error: 'Failed to look up the name' });
        }
    });

    // GET /.well-known/webfinger — RFC 7033 WebFinger discovery
    router.get('/.well-known/webfinger', async (req: Request, res: Response) => {
        try {
            const resource = req.query.resource as string;

            if (!resource) {
                res.status(400).json({ error: 'Missing required "resource" query parameter' });
                return;
            }

            // Parse acct: URI — expect "acct:name@domain"
            const acctMatch = resource.match(/^acct:([^@]+)@(.+)$/);
            if (!acctMatch) {
                res.status(400).json({ error: 'Resource must be in "acct:name@domain" format' });
                return;
            }

            const [, name, domain] = acctMatch;

            // Verify the domain matches this service
            if (SERVICE_DOMAIN && domain !== SERVICE_DOMAIN) {
                res.status(404).json({ error: 'Unknown domain' });
                return;
            }

            const did = await findNameDid(name);
            if (!did) {
                res.status(404).json({ error: 'Name not found' });
                return;
            }

            const jrd: any = {
                subject: resource,
                aliases: [did],
                links: [
                    {
                        rel: 'self',
                        type: 'application/activity+json',
                        href: `${PUBLIC_URL}/api/name/${name}`,
                    },
                    {
                        rel: 'http://webfinger.net/rel/profile-page',
                        type: 'text/html',
                        // Must match a route the client actually serves. `/name/:name`
                        // is not one — it fell through to the SPA's catch-all and
                        // redirected to the home page.
                        href: `${PUBLIC_URL}/id/${name}`,
                    },
                    {
                        rel: 'https://w3id.org/did',
                        type: 'application/json',
                        href: `https://${SERVICE_DOMAIN}/api/v1/did/${did}`,
                    },
                    {
                        rel: 'http://webfinger.net/rel/avatar',
                        href: `${PUBLIC_URL}/api/name/${name}/avatar`,
                    },
                ],
            };

            res.set('Content-Type', 'application/jrd+json');
            res.json(jrd);
        }
        catch (error) {
            console.log(error);
            res.status(500).send(String(error));
        }
    });

    const DMAIL_POLL_INTERVAL_MS = 60_000; // 1 minute

    async function pollDmailForEmail(): Promise<void> {
        if (!ctx.emailBridge?.isConfigured()) return;

        try {
            await ctx.keymaster.refreshNotices({ identity: SERVICE_NAME });

            // Only unread Dmail is read from the node. Each message read here
            // is filed to the inbox once handled, which clears its `unread`.
            const dmails = await ctx.keymaster.listDmail({ identity: SERVICE_NAME, tag: 'unread' });
            for (const [dmailDid, item] of Object.entries(dmails)) {

                // Resolve sender info (shared by both paths)
                const rawSender = typeof item.sender === 'string' ? item.sender : 'Unknown';
                const isDid = rawSender.startsWith('did:');
                let senderName: string;
                let fromEmail: string;

                if (isDid) {
                    const senderUser = await ctx.db.getUser(rawSender);
                    if (senderUser?.name) {
                        senderName = senderUser.name;
                        fromEmail = `${senderName}@${SERVICE_DOMAIN}`;
                    } else {
                        senderName = 'dmail-user';
                        fromEmail = SENDGRID_FROM_EMAIL;
                    }
                } else {
                    senderName = rawSender;
                    fromEmail = `${senderName}@${SERVICE_DOMAIN}`;
                }

                // Path 1: Reply to a bridged email (has reference matching a stored mapping)
                if (item.message.reference) {
                    const mapping = await ctx.emailBridge.lookupEmailMapping(item.message.reference);
                    if (mapping) {
                        await ctx.emailBridge.sendEmail({
                            to: mapping.emailAddress,
                            subject: item.message.subject,
                            body: item.message.body,
                            senderName,
                            senderDid: mapping.recipientDid,
                            dmailDid,
                            fromEmail,
                        });
                        await ctx.keymaster.fileDmail(dmailDid, ['inbox'], { identity: SERVICE_NAME });
                        console.log(`Forwarded reply dmail ${dmailDid} from ${senderName} to ${mapping.emailAddress}`);
                        continue;
                    }
                }

                // Path 2: Compose new email via "[email to addr] subject" convention
                if (ctx.serviceDID && (item.message.to.includes(ctx.serviceDID) || (item.message.cc ?? []).includes(ctx.serviceDID))) {
                    const emailToMatch = item.message.subject.match(/^\[email to ([^\]]+)\]\s*(.*)/i);
                    if (emailToMatch) {
                        const toEmail = emailToMatch[1].trim();
                        const realSubject = emailToMatch[2] || '(no subject)';

                        await ctx.emailBridge.sendEmail({
                            to: toEmail,
                            subject: realSubject,
                            body: item.message.body,
                            senderName,
                            senderDid: rawSender,
                            dmailDid,
                            fromEmail,
                        });
                        await ctx.keymaster.fileDmail(dmailDid, ['inbox'], { identity: SERVICE_NAME });
                        console.log(`Composed email from ${senderName} to ${toEmail}: ${realSubject}`);
                        continue;
                    }
                }

                // Neither a reply to a bridged email nor a new email: nothing
                // to send, so it is filed and not looked at again.
                await ctx.keymaster.fileDmail(dmailDid, ['inbox'], { identity: SERVICE_NAME });
            }
        } catch (error) {
            console.error('Dmail poll error:', error);
        }
    }

    let dmailPollInFlight = false;

    function startDmailPollLoop(): void {
        console.log(`${SERVICE_NAME} dmail poll loop started (interval: ${DMAIL_POLL_INTERVAL_MS / 1000}s)`);

        const runPoll = async () => {
            if (dmailPollInFlight) return;
            dmailPollInFlight = true;
            try {
                await pollDmailForEmail();
            } finally {
                dmailPollInFlight = false;
            }
        };

        // Initial poll after a short delay to let startup finish
        setTimeout(() => {
            runPoll();
            setInterval(runPoll, DMAIL_POLL_INTERVAL_MS);
        }, 5000);
    }


    return { router, startDmailPollLoop };
}
