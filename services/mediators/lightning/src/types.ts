export interface LightningMediatorConfig {
    port: number;
    bindAddress: string;
    adminApiKey: string;
    // Lets an internal client, such as Memepool, ask for an invoice for a DID
    // through POST /api/v1/lightning/recipient-invoice, and ask about a DID's
    // Lightning on this node through POST /api/v1/lightning/recipient and
    // /api/v1/lightning/recipient-payment, and nothing else. Empty, those
    // routes refuse every request.
    invoiceApiKey: string;
    redisUrl: string;
    gatekeeperUrl: string;
    clnRestUrl: string;
    clnRune: string;
    lnbitsUrl: string;
    publicHost: string;
    drawbridgePublicHost: string;
    drawbridgePort: number;
    torProxy: string;
}

export interface ReadinessStatus {
    ready: boolean;
    dependencies: {
        redis: boolean;
        clnConfigured: boolean;
        lnbitsConfigured: boolean;
    };
}

export interface ClnConfig {
    restUrl: string;
    rune: string;
}

export interface LightningInvoice {
    paymentRequest: string;
    paymentHash: string;
    amountSat: number;
    expiry: number;
    label: string;
}

export interface LightningPaymentResult {
    paid: boolean;
    status?: 'success' | 'pending' | 'failed';
    preimage?: string;
    paymentHash: string;
    amountSat?: number;
}

export interface LnbitsWallet {
    walletId: string;
    adminKey: string;
    invoiceKey: string;
}

export interface LnbitsPayment {
    paymentHash: string;
    amount: number;
    fee: number;
    memo: string;
    time: string;
    pending: boolean;
    status: 'success' | 'pending' | 'failed';
    expiry?: number;
}

export interface LightningPaymentRecord {
    id: string;
    // The payer's X-DID header as Drawbridge received it, or 'anonymous'. It is an
    // unauthenticated label: it does not show who paid.
    did: string;
    method: 'lightning';
    paymentHash: string;
    amountSat: number;
    createdAt: number;
    macaroonId?: string;
    scope?: string[];
}

export interface PendingInvoiceData {
    paymentHash: string;
    macaroonId: string;
    serializedMacaroon: string;
    // The payer's X-DID header as Drawbridge received it, or 'anonymous'. It is an
    // unauthenticated label: it does not show who paid.
    did: string;
    scope: string[];
    amountSat: number;
    expiresAt: number;
    createdAt: number;
}

export interface LightningStore {
    savePayment(record: LightningPaymentRecord): Promise<void>;
    getPayment(id: string): Promise<LightningPaymentRecord | null>;
    getPaymentsByDid(did: string): Promise<LightningPaymentRecord[]>;
    savePendingInvoice(data: PendingInvoiceData): Promise<void>;
    getPendingInvoice(paymentHash: string): Promise<PendingInvoiceData | null>;
    deletePendingInvoice(paymentHash: string): Promise<void>;
    savePublishedLightning(did: string, invoiceKey: string): Promise<void>;
    getPublishedLightning(did: string): Promise<string | null>;
    deletePublishedLightning(did: string): Promise<void>;
    disconnect(): Promise<void>;
}
