import type { CashuPayments } from './cashu-payment.js';

// L402 caveat set — conditions encoded into macaroons
export interface L402CaveatSet {
    scope?: string[];
    expiry?: number;       // Unix timestamp
    maxUses?: number;
    paymentHash?: string;
}

// Serialized L402 token returned to clients
export interface L402Token {
    id: string;
    macaroon: string;      // base64-encoded serialized macaroon
    invoice?: string;       // bolt11 invoice string
}

// Lightning invoice from CLN
export interface LightningInvoice {
    paymentRequest: string; // bolt11 string
    paymentHash: string;
    amountSat: number;
    expiry: number;         // seconds until expiry
    label: string;
}

// Result of checking an invoice
export interface LightningPaymentResult {
    paid: boolean;
    status?: 'success' | 'pending' | 'failed';
    preimage?: string;
    paymentHash: string;
    amountSat?: number;
}

// Caveat verification context
export interface CaveatContext {
    scope?: string;
    currentTime?: number;
    currentUses?: number;
    paymentHash?: string;
}

// Verified macaroon data
export interface L402MacaroonData {
    id: string;
    caveats: L402CaveatSet;
    valid: boolean;
}

// Store interface for macaroons, payments, and rate limiting
export interface DrawbridgeStore {
    // Macaroon CRUD
    saveMacaroon(record: MacaroonRecord): Promise<void>;
    getMacaroon(id: string): Promise<MacaroonRecord | null>;
    revokeMacaroon(id: string): Promise<void>;
    // Counts one use of a macaroon if it has a use left, in one step, so that
    // concurrent requests cannot all see the same count. A maxUses of 0 means
    // unlimited. Returns false when the macaroon is unknown or used up.
    reserveUsage(id: string, maxUses: number): Promise<boolean>;
    // Gives back a use counted by reserveUsage.
    releaseUsage(id: string): Promise<void>;

    // Payment CRUD
    savePayment(record: PaymentRecord): Promise<void>;
    getPayment(id: string): Promise<PaymentRecord | null>;
    // Payments recorded with this DID label (PaymentRecord.did).
    getPaymentsByDid(did: string): Promise<PaymentRecord[]>;

    // Rate limiting
    checkRateLimit(did: string, maxRequests: number, windowSeconds: number): Promise<RateLimitResult>;
    checkAndRecordRequest(did: string, maxRequests: number, windowSeconds: number): Promise<RateLimitResult>;
    // Removes a request recorded by checkAndRecordRequest, named by the
    // result's member.
    releaseRequest(did: string, member: string): Promise<void>;
    // Cost-weighted variant, for budgeting a resource rather than a request
    // count -- a single 10MB deposit and a 2KB one are not the same load.
    checkAndRecordCost(key: string, cost: number, maxCost: number, windowSeconds: number): Promise<RateLimitResult>;

}

// Persisted macaroon record
export interface MacaroonRecord {
    id: string;
    // The X-DID header the client sent, or 'anonymous'. It is not
    // authenticated and is kept only as a label.
    did: string;
    scope: string[];
    createdAt: number;
    expiresAt: number;
    maxUses: number;
    currentUses: number;
    paymentHash: string;
    revoked: boolean;
}

// Persisted payment record
export interface PaymentRecord {
    id: string;
    // The X-DID header the client sent, or 'anonymous'. It is not
    // authenticated and is kept only as a label.
    did: string;
    method: 'lightning' | 'cashu';
    // Empty for a Cashu payment, which has no invoice or macaroon.
    paymentHash: string;
    amountSat: number;
    createdAt: number;
    macaroonId: string;
    scope?: string[];
}

// Invoice waiting for payment
export interface PendingInvoiceData {
    paymentHash: string;
    macaroonId: string;
    serializedMacaroon: string;
    // The X-DID header the client sent, or 'anonymous'. It is not
    // authenticated and is kept only as a label.
    did: string;
    scope: string[];
    amountSat: number;
    expiresAt: number;
    createdAt: number;
}

// Rate limit check result
export interface RateLimitResult {
    allowed: boolean;
    remaining: number;
    resetAt: number;
    // Identifies the request recorded by checkAndRecordRequest, so that it can
    // be given back with releaseRequest.
    member?: string;
}

// Per-operation pricing
export interface OperationPrice {
    amountSat: number;
    description: string;
}

export interface OperationPricingConfig {
    operations: Record<string, OperationPrice>;
}

// L402 middleware configuration
export interface L402Options {
    adminApiKey?: string;
    rootSecret: string;
    location: string;
    lightningMediatorUrl: string;
    defaults: {
        amountSat: number;
        expirySeconds: number;
        scopes: string[];
    };
    rateLimitRequests: number;
    rateLimitWindowSeconds: number;
    store: DrawbridgeStore;
    pricing?: OperationPricingConfig;
    // Cashu as a 402 payment method (NUT-24); absent when the node offers none.
    cashu?: CashuPayments;
    hooks?: {
        onAdminBypass?: () => void;
        onChallenge?: (didKnown: boolean) => void;
        onMacaroonVerification?: (result: 'success' | 'failure') => void;
        onCashuPayment?: () => void;
    };
    logger?: { error?: (...args: any[]) => void };
}
