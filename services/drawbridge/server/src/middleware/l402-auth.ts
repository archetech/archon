import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { randomBytes } from 'crypto';
import { ARCHON_ADMIN_HEADER, matchesAdminKey } from '../v1-admin.js';
import { createMacaroon, verifyMacaroon, extractCaveats, getMacaroonId, verifyPreimage } from '../macaroon.js';
import { checkLimit, checkAndRecordRequest } from '../rate-limiter.js';
import {
    checkL402Invoice,
    createL402Invoice,
    deletePendingL402Invoice,
    getPendingL402Invoice,
    savePendingL402Invoice,
} from '../lightning-mediator-client.js';
import { routeToScope, getPriceForOperation } from '../pricing.js';
import {
    CASHU_HEADER,
    CashuPaymentRefusedError,
    CashuPaymentUnavailableError,
    cashuPaymentRequest,
    checkCashuToken,
} from '../cashu-payment.js';
import {
    PaymentRequiredError,
    InvalidMacaroonError,
    MacaroonRevokedError,
    RateLimitExceededError,
    InsufficientScopeError,
    PaymentVerificationError,
    LightningUnavailableError,
} from '../errors.js';
import type {
    L402Options,
    L402CaveatSet,
    PendingInvoiceData,
    PaymentRecord,
    MacaroonRecord,
} from '../types.js';

// Routes that bypass L402 auth
const UNPROTECTED_PATHS = ['/ready', '/version', '/status', '/metrics', '/capabilities', '/didcomm-endpoint'];
const UNPROTECTED_PREFIXES = ['/l402/'];
// Read-only prefixes: read operations that should be publicly accessible, by
// GET or by HEAD, which Express answers from the GET route. Block reads are
// among them: every create operation names a recent block, so charging for
// them would make creating a DID cost two payments.
const UNPROTECTED_GET_PREFIXES = ['/did/', '/ipfs/', '/block/'];

// The request's path from the application root, as the paywall's lookups see
// it. The paywall runs inside the router mounted at /api/v1, where req.path is
// relative to the mount, while the route-scope map and pricing name full paths.
// Express matches routes case-insensitively, so the lookups do too: /api/v1/DID
// reaches the /did handler and must be priced and scoped as /did. Only the
// lookup key is lowercased; the request itself is unchanged.
function routePath(req: Request): string {
    return `${req.baseUrl ?? ''}${req.path}`.toLowerCase();
}

function isProtectedRoute(method: string, path: string): boolean {
    const basePath = path.replace(/^\/api\/v1/, '');
    if (UNPROTECTED_PATHS.includes(basePath)) return false;
    if (UNPROTECTED_PREFIXES.some(prefix => basePath.startsWith(prefix))) return false;
    if ((method === 'GET' || method === 'HEAD') && UNPROTECTED_GET_PREFIXES.some(prefix => basePath.startsWith(prefix))) return false;
    return true;
}

function parseL402Header(authHeader: string): { macaroon: string; proof: string } | null {
    if (!authHeader.startsWith('L402 ')) {
        return null;
    }

    const token = authHeader.slice(5);
    const colonIdx = token.indexOf(':');
    if (colonIdx === -1) {
        return null;
    }

    return {
        macaroon: token.slice(0, colonIdx),
        proof: token.slice(colonIdx + 1),
    };
}

export function createL402Middleware(options: L402Options): RequestHandler {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        const path = routePath(req);

        if (!isProtectedRoute(req.method, path)) {
            next();
            return;
        }

        if (matchesAdminKey(req.headers[ARCHON_ADMIN_HEADER], options.adminApiKey)) {
            options.hooks?.onAdminBypass?.();
            next();
            return;
        }

        // If subscription auth already passed, skip L402
        if ((req as any).subscriptionAuth) {
            next();
            return;
        }

        try {
            const authHeader = req.headers.authorization;
            const l402 = authHeader ? parseL402Header(authHeader) : null;

            if (l402) {
                await handleMacaroonAuth(options, l402, req, res, next);
                return;
            }

            const cashuToken = req.headers[CASHU_HEADER];
            if (options.cashu && typeof cashuToken === 'string' && cashuToken !== '') {
                await handleCashuPayment(options, cashuToken, req, next);
                return;
            }

            // No auth — issue a challenge
            await handleChallenge(options, req, res);
        } catch (error) {
            if (error instanceof RateLimitExceededError) {
                const result = await checkLimit(
                    options.store,
                    error.bucket ?? `ip:${req.ip || 'unknown'}`,
                    options.rateLimitRequests,
                    options.rateLimitWindowSeconds
                );
                res.status(429).json({
                    error: 'Rate limit exceeded',
                    resetAt: result.resetAt,
                });
                return;
            }

            if (error instanceof PaymentRequiredError ||
                error instanceof InvalidMacaroonError ||
                error instanceof MacaroonRevokedError) {
                options.hooks?.onMacaroonVerification?.('failure');
                res.status(401).json({ error: error.message });
                return;
            }

            if (error instanceof InsufficientScopeError) {
                res.status(403).json({ error: error.message });
                return;
            }

            if (error instanceof CashuPaymentRefusedError) {
                res.status(400).json({ error: error.message });
                return;
            }

            options.logger?.error?.({ err: error }, 'L402 middleware error');
            if (error instanceof LightningUnavailableError) {
                res.status(503).json({ error: 'Lightning service unavailable' });
            } else if (error instanceof CashuPaymentUnavailableError) {
                res.status(503).json({ error: error.message });
            } else {
                res.status(500).json({ error: 'Internal Drawbridge error' });
            }
        }
    };
}

// The DID a caller names in X-DID, if any. Nothing authenticates it: any caller
// can send any value. It is recorded as a label on macaroon and payment records
// and counted in metrics, and it decides nothing: no caveat, limit or access
// check reads it.
function claimedDid(req: Request): string | undefined {
    const value = req.headers['x-did'];
    return typeof value === 'string' && value ? value : undefined;
}

async function handleMacaroonAuth(
    options: L402Options,
    l402: { macaroon: string; proof: string },
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    const scope = routeToScope(req.method, routePath(req));

    const caveats = extractCaveats(l402.macaroon);

    const macaroonId = getMacaroonId(l402.macaroon);
    const record = await options.store.getMacaroon(macaroonId);

    if (!record) {
        throw new InvalidMacaroonError('No macaroon record found');
    }

    if (record.revoked) {
        throw new MacaroonRevokedError();
    }

    // Verify preimage
    if (!verifyPreimage(l402.proof, caveats.paymentHash || '')) {
        throw new PaymentVerificationError('Invalid preimage');
    }

    // Verify macaroon HMAC chain and all caveats
    const context = {
        scope,
        currentTime: Math.floor(Date.now() / 1000),
        currentUses: record.currentUses,
        paymentHash: caveats.paymentHash,
    };

    const result = verifyMacaroon(options.rootSecret, l402.macaroon, context);

    if (!result.valid) {
        throw new InvalidMacaroonError('Macaroon verification failed');
    }

    // A paid request is limited per macaroon. X-DID is an unauthenticated hint
    // and must not pick the bucket, or rotating it would give a fresh budget on
    // every request. The macaroon is what the caller paid for, and a different
    // one costs another payment.
    const rateLimitId = `macaroon:${macaroonId}`;
    const rateLimitResult = await checkAndRecordRequest(
        options.store,
        rateLimitId,
        options.rateLimitRequests,
        options.rateLimitWindowSeconds
    );
    if (!rateLimitResult.allowed) {
        throw new RateLimitExceededError(rateLimitId);
    }

    // Count the use before the request is served. The check above read a count
    // that concurrent requests with the same macaroon also read, so only the
    // store's compare-and-increment decides whether a use is left. A request
    // that fails with a server error does not use up the macaroon, so its use
    // is given back.
    // The limit is the strictest of the macaroon's caveats and the stored
    // record; 0 means unlimited.
    const limits = [caveats.maxUses, record.maxUses].filter((n): n is number => n !== undefined && n > 0);
    const reserved = await options.store.reserveUsage(macaroonId, limits.length ? Math.min(...limits) : 0);
    if (!reserved) {
        throw new InvalidMacaroonError('Macaroon verification failed');
    }

    res.once('finish', () => {
        if (res.statusCode >= 500) {
            options.store.releaseUsage(macaroonId).catch(error => {
                options.logger?.error?.({ err: error }, 'Failed to release macaroon use');
            });
        }
    });

    options.hooks?.onMacaroonVerification?.('success');
    next();
}

// The price of this request, and the priced operation it is, if any.
function priceFor(options: L402Options, req: Request): { amountSat: number; operationName?: string } {
    if (options.pricing) {
        const price = getPriceForOperation(options.pricing, req.method, routePath(req));
        if (price) {
            return { amountSat: price.amountSat, operationName: routeToScope(req.method, routePath(req)) };
        }
    }
    return { amountSat: options.defaults.amountSat };
}

// A Cashu payment covers the request it comes with and nothing else. The token
// is redeemed before the request is served, so a spent or copied token cannot
// pay twice.
async function handleCashuPayment(
    options: L402Options,
    token: string,
    req: Request,
    next: NextFunction
): Promise<void> {
    const cashu = options.cashu!;
    // X-DID only labels the payment record (see claimedDid). It must not pick
    // the rate-limit bucket, or rotating it would let unpaid callers drive
    // redemption work without limit. The source address does, as for a challenge.
    const label = claimedDid(req);
    const bucket = `ip:${req.ip || 'unknown'}`;

    const rateLimitResult = await checkAndRecordRequest(
        options.store,
        bucket,
        options.rateLimitRequests,
        options.rateLimitWindowSeconds
    );
    if (!rateLimitResult.allowed) {
        throw new RateLimitExceededError(bucket);
    }

    const { amountSat, operationName } = priceFor(options, req);
    checkCashuToken(token, amountSat, cashu.mintUrl);
    // The face value can overstate what the token pays: some of its proofs may
    // already be spent, and the mint takes its fee. The price is net of both,
    // as NUT-18 defines a requested amount; what was received stays received.
    const received = await cashu.redeem(token);
    if (received < amountSat) {
        throw new CashuPaymentRefusedError(
            `The token brought in ${received} sat after spent proofs and fees; the price is ${amountSat} sat`
        );
    }

    const now = Math.floor(Date.now() / 1000);
    await options.store.savePayment({
        id: randomBytes(16).toString('hex'),
        did: label || 'anonymous',
        method: 'cashu',
        paymentHash: '',
        amountSat: received,
        createdAt: now,
        macaroonId: '',
        scope: [operationName ?? routeToScope(req.method, routePath(req))],
    });

    options.hooks?.onCashuPayment?.();
    next();
}

async function handleChallenge(
    options: L402Options,
    req: Request,
    res: Response
): Promise<void> {
    const label = claimedDid(req);

    // Record the request as it is checked, so that a burst of concurrent
    // challenges cannot all pass before any is counted. A challenge that cannot
    // be issued gives its place back.
    const rateLimitId = `ip:${req.ip || 'unknown'}`;
    const rateLimitCheck = await checkAndRecordRequest(
        options.store,
        rateLimitId,
        options.rateLimitRequests,
        options.rateLimitWindowSeconds
    );

    if (!rateLimitCheck.allowed) {
        throw new RateLimitExceededError();
    }

    try {
        await issueChallenge(options, req, res, label);
    } catch (error) {
        if (rateLimitCheck.member) {
            await options.store.releaseRequest(rateLimitId, rateLimitCheck.member).catch(releaseError => {
                options.logger?.error?.({ err: releaseError }, 'Failed to release rate limit entry');
            });
        }
        throw error;
    }
}

async function issueChallenge(
    options: L402Options,
    req: Request,
    res: Response,
    label: string | undefined
): Promise<void> {
    const scope = routeToScope(req.method, routePath(req));
    const { amountSat, operationName } = priceFor(options, req);

    // Each method is offered only when it can work now. Lightning needs the
    // mediator; Cashu needs the node mint and a Keymaster that holds it.
    const cashuOffered = options.cashu ? await options.cashu.ready() : false;
    let lightning: { macaroon: string; invoice: string; paymentHash: string; expiresAt: number } | null = null;

    if (options.lightningMediatorUrl) {
        try {
            lightning = await createLightningChallenge(options, label, scope, amountSat, operationName);
        } catch (error) {
            if (!(error instanceof LightningUnavailableError) || !cashuOffered) {
                throw error;
            }
            options.logger?.error?.({ err: error }, 'Lightning unavailable; offering Cashu only');
        }
    }

    if (!lightning && !cashuOffered) {
        throw new LightningUnavailableError('No payment method is available');
    }

    options.hooks?.onChallenge?.(!!label);

    if (lightning) {
        res.setHeader('WWW-Authenticate',
            `L402 macaroon="${lightning.macaroon}", invoice="${lightning.invoice}"`
        );
    }

    const cashuRequest = cashuOffered ? cashuPaymentRequest(amountSat, options.cashu!.mintUrl) : undefined;
    if (cashuRequest) {
        res.setHeader('X-Cashu', cashuRequest);
    }

    if (operationName) {
        res.setHeader('X-L402-Price', String(amountSat));
        res.setHeader('X-L402-Operation', operationName);
    }

    res.status(402).json({
        error: 'Payment required',
        macaroon: lightning?.macaroon,
        invoice: lightning?.invoice,
        paymentHash: lightning?.paymentHash,
        amountSat,
        expiresAt: lightning?.expiresAt,
        operation: operationName || undefined,
        acceptedMethods: [...(lightning ? ['lightning'] : []), ...(cashuRequest ? ['cashu'] : [])],
        cashu: cashuRequest,
    });
}

// Creates the invoice, macaroon and pending record for an L402 challenge.
async function createLightningChallenge(
    options: L402Options,
    label: string | undefined,
    scope: string,
    amountSat: number,
    operationName: string | undefined
): Promise<{ macaroon: string; invoice: string; paymentHash: string; expiresAt: number }> {
    const memo = operationName
        ? `Drawbridge: ${operationName} (${amountSat} sats)`
        : `Drawbridge: ${scope} (${amountSat} sats)`;

    const invoice = await createL402Invoice(options.lightningMediatorUrl, amountSat, memo);

    // Create macaroon with caveats
    const expiryTime = Math.floor(Date.now() / 1000) + options.defaults.expirySeconds;
    const maxUses = operationName ? 1 : undefined; // Single-use for priced operations

    // The caveats name no DID: X-DID is not authenticated, so a caveat compared
    // with it would restrict nothing.
    const caveatSet: L402CaveatSet = {
        // A default-priced pass covers the default scopes and, always, the
        // request it was bought for.
        scope: operationName ? [scope] : [...new Set([...options.defaults.scopes, scope])],
        expiry: expiryTime,
        maxUses,
        paymentHash: invoice.paymentHash,
    };

    const token = createMacaroon(options.rootSecret, options.location, caveatSet);

    // Save macaroon record
    const macaroonRecord: MacaroonRecord = {
        id: token.id,
        did: label || 'anonymous',
        scope: caveatSet.scope || options.defaults.scopes,
        createdAt: Math.floor(Date.now() / 1000),
        expiresAt: expiryTime,
        maxUses: maxUses || 0,
        currentUses: 0,
        paymentHash: invoice.paymentHash,
        revoked: false,
    };
    await options.store.saveMacaroon(macaroonRecord);

    // Save pending invoice
    const pendingInvoice: PendingInvoiceData = {
        paymentHash: invoice.paymentHash,
        macaroonId: token.id,
        serializedMacaroon: token.macaroon,
        did: label || 'anonymous',
        scope: caveatSet.scope || options.defaults.scopes,
        amountSat,
        expiresAt: expiryTime,
        createdAt: Math.floor(Date.now() / 1000),
    };
    await savePendingL402Invoice(options.lightningMediatorUrl, pendingInvoice);

    return {
        macaroon: token.macaroon,
        invoice: invoice.paymentRequest,
        paymentHash: invoice.paymentHash,
        expiresAt: expiryTime,
    };
}

// Payment completion endpoint handler
export async function handlePaymentCompletion(
    options: L402Options,
    req: Request,
    res: Response
): Promise<void> {
    // Only the hash comes from the client. A preimage it supplied would be
    // worthless as proof -- the authoritative one is fetched from the mediator
    // below and verified against this hash.
    const { paymentHash } = req.body;

    if (!paymentHash) {
        res.status(400).json({ error: 'paymentHash is required' });
        return;
    }

    const pending = await getPendingL402Invoice(options.lightningMediatorUrl, paymentHash);
    if (!pending) {
        res.status(404).json({ error: 'No pending invoice found for this payment hash' });
        return;
    }

    const now = Math.floor(Date.now() / 1000);
    if (pending.expiresAt > 0 && now >= pending.expiresAt) {
        await deletePendingL402Invoice(options.lightningMediatorUrl, paymentHash);
        res.status(410).json({ error: 'Invoice has expired' });
        return;
    }

    const paymentStatus = await checkL402Invoice(options.lightningMediatorUrl, paymentHash);
    if (!paymentStatus.paid || !paymentStatus.preimage) {
        res.status(402).json({ error: 'Invoice has not been paid' });
        return;
    }

    const finalPreimage = paymentStatus.preimage;
    if (!verifyPreimage(finalPreimage, paymentHash)) {
        res.status(400).json({ error: 'Invalid preimage' });
        return;
    }

    // Save payment record
    const paymentRecord: PaymentRecord = {
        id: randomBytes(16).toString('hex'),
        did: pending.did,
        method: 'lightning',
        paymentHash,
        amountSat: pending.amountSat,
        createdAt: Math.floor(Date.now() / 1000),
        macaroonId: pending.macaroonId,
        scope: pending.scope,
    };
    await options.store.savePayment(paymentRecord);

    await deletePendingL402Invoice(options.lightningMediatorUrl, paymentHash);

    res.json({
        macaroonId: pending.macaroonId,
        macaroon: pending.serializedMacaroon,
        paymentHash,
        method: 'lightning',
        amountSat: pending.amountSat,
        preimage: finalPreimage,
    });
}

// Admin handler: revoke a macaroon
export async function handleRevokeMacaroon(
    options: L402Options,
    req: Request,
    res: Response
): Promise<void> {
    const { macaroonId } = req.body;

    if (!macaroonId) {
        res.status(400).json({ error: 'macaroonId is required' });
        return;
    }

    const existing = await options.store.getMacaroon(macaroonId);
    if (!existing) {
        res.status(404).json({ error: 'Macaroon not found' });
        return;
    }

    await options.store.revokeMacaroon(macaroonId);
    res.json({ revoked: true, macaroonId });
}

// Admin handler: get L402 status
export async function handleL402Status(
    options: L402Options,
    _req: Request,
    res: Response
): Promise<void> {
    res.json({
        enabled: true,
        lightning: true,
        pricing: options.pricing ? Object.keys(options.pricing.operations) : [],
    });
}

// Admin handler: list the payments recorded with a DID label. The label is the
// unauthenticated X-DID the payer sent, so these are payments that claimed the
// DID, not payments proven to come from it.
export async function handleGetPayments(
    options: L402Options,
    req: Request,
    res: Response
): Promise<void> {
    const did = req.params.did as string;
    if (!did) {
        res.status(400).json({ error: 'DID parameter is required' });
        return;
    }

    const payments = await options.store.getPaymentsByDid(did);
    res.json(payments);
}
