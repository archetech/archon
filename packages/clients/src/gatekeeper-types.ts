import type { Buffer } from 'buffer';

export interface EcdsaJwkPublic {
    kty: 'EC';
    crv: 'secp256k1';
    x: string;
    y: string;
}

export interface OkpJwkPublic {
    kty: 'OKP';
    crv: 'X25519';
    x: string;
}

export interface ImportBatchResult {
    /** Counts only the events submitted in this import call. */
    queued: number;
    /** Submitted events already seen by this Gatekeeper, not newly processed here. */
    processed: number;
    rejected: number;
    /** Global inbound event queue length after this import, including unrelated batches. */
    total: number;
}

export interface BatchMetadata {
    registry: string;
    time: string;
    ordinal: number[];
    registration?: DidRegistration;
}

export interface ProcessEventsResult {
    busy?: boolean;
    /** Counts across the whole queue drained by this call, not one batch. */
    added?: number;
    merged?: number;
    rejected?: number;
    /** Global inbound event queue length after processing. */
    pending?: number;
    /** Batch DIDs with pending events, from the same queue snapshot as pending. */
    pendingBatches?: string[];
}

export interface VerifyDbResult {
    total: number;
    verified: number;
    expired: number;
    invalid: number;
}

export interface ResolveDIDOptions {
    versionTime?: string;
    versionSequence?: number;
    /** Canonical CID of one operation in the accepted history. Mutually exclusive with versionTime and versionSequence. */
    versionId?: string;
    confirm?: boolean;
    verify?: boolean;
}

export interface CheckDIDsResultByType {
    agents: number;
    assets: number;
    confirmed: number;
    unconfirmed: number;
    ephemeral: number;
    invalid: number;
}

export interface CheckDIDsResult {
    total: number;
    byType: CheckDIDsResultByType;
    byRegistry: Record<string, number>;
    byVersion: Record<string, number>;
    eventsQueue: GatekeeperEvent[];
}

export interface GetDIDOptions {
    dids?: string[];
    updatedAfter?: string;
    updatedBefore?: string;
    confirm?: boolean;
    verify?: boolean;
    resolve?: boolean;
}

export interface ListEventsOptions {
    /** Only events after this RFC 3339 time (exclusive). */
    after?: string;
    /** Only events before this RFC 3339 time (exclusive). */
    before?: string;
    /** Only events in this registry. */
    registry?: string;
    /** Page size, 1 to 1000; defaults to 50. */
    limit?: number;
    /** Events to skip; defaults to 0. */
    offset?: number;
}

export interface ListEventsResult {
    /** Events matching the filters, across all pages. */
    total: number;
    /** Newest first; each carries the DID it belongs to. */
    events: GatekeeperEvent[];
}

export interface ListChangesOptions {
    /**
     * Only changes after this sequence. Without it no changes are returned,
     * only the epoch and the sequence the node has reached.
     */
    since?: number;
    /** Page size, 1 to 1000; defaults to 1000. */
    limit?: number;
}

export interface ListChangesResult {
    /**
     * Names the run the sequences belong to. They are counted from when the
     * node last built its histories, so a different epoch means every sequence
     * a reader holds is void and it has to read everything again.
     */
    epoch: string;
    /** The sequence of the node's latest change. */
    sequence: number;
    /** Oldest first; each DID once, at its latest change. */
    changes: { did: string; sequence: number }[];
}

export interface ListHeadsOptions {
    /** Only DIDs after this one, in ascending order: the previous page's `next`. */
    after?: string;
    /** Page size; defaults to 10,000, and a larger value returns at most 10,000. */
    limit?: number;
}

export interface ListHeadsResult {
    /**
     * `[did, head]` for each exportable DID, in ascending DID order. The head
     * is the canonical CID of the last operation in the DID's accepted history,
     * the `versionId` resolution returns with no options.
     */
    heads: [string, string][];
    /** The DID to pass as `after` for the next page; absent on the last page. */
    next?: string;
}

export interface ListControlledAssetsOptions {
    /** Only DIDs after this one, in ascending order: the previous page's `next`. */
    after?: string;
    /** Page size, 1 to 1000; defaults to 1000. */
    limit?: number;
}

export interface ListControlledAssetsResult {
    /**
     * The assets the controller controls, in ascending DID order. Deactivated
     * assets and assets whose registration has `validUntil` are left out.
     */
    assets: string[];
    /** The DID to pass as `after` for the next page; absent on the last page. */
    next?: string;
}

export interface GatekeeperEvent {
    registry: string;
    time: string;
    /** Chain positions: [height, index, ...registryPosition, opidx], all nonnegative safe integers. */
    ordinal?: number[];
    operation: Operation;
    did?: string;
    opid?: string;
    registration?: DidRegistration;
}

/** Chain-specific wire contract. Unanchored events use GatekeeperEvent. */
export interface ChainEvent extends GatekeeperEvent {
    ordinal: [number, number, number, ...number[]];
    registration: ChainRegistration;
}

/** A chain batch supplies the position prefix; CID ingress appends opidx. */
export interface ChainBatchMetadata extends BatchMetadata {
    ordinal: [number, number, ...number[]];
    registration: ChainBatchRegistration;
}

export interface CheckDIDsOptions {
    chatty?: boolean;
    dids?: string[];
}

export interface ImportEventsResult {
    added: number;
    merged: number;
    rejected: number;
}

export interface GatekeeperClientOptions {
    url?: string;
    apiKey?: string;
    console?: typeof console;
    waitUntilReady?: boolean;
    intervalSeconds?: number;
    chatty?: boolean;
    becomeChattyAfter?: number;
    maxRetries?: number;
    // Per-request limit; by default requests wait for Gatekeeper indefinitely.
    timeoutMs?: number;
}

// A read of `GET /ipfs/stream/:cid` to be passed on: the request's method,
// its `Range` and `If-Range` headers as they were received, and the `type` and
// `filename` query values.
export interface DataStreamRequest {
    method?: 'GET' | 'HEAD';
    range?: string;
    ifRange?: string;
    type?: string;
    filename?: string;
}

// The Gatekeeper's answer to such a read, unbuffered: its status (200, 206 or
// 416), its headers with lower-case names, and the body as it arrives.
export interface DataStreamAnswer {
    status: number;
    headers: Record<string, string>;
    body: AsyncIterable<Uint8Array>;
}

export interface GetStatusResult {
    uptimeSeconds: number;
    dids: CheckDIDsResult;
    memoryUsage: {
        rss: number;
        heapTotal: number;
        heapUsed: number;
        external: number;
        arrayBuffers: number;
    };
}

export interface GatekeeperInterface {
    listRegistries(): Promise<string[]>;
    resetDb(): Promise<boolean>;
    verifyDb(options?: { chatty?: boolean }): Promise<VerifyDbResult>;
    createDID(operation: Operation): Promise<string>;
    getGenesis(did: string): Promise<DidCidDocument>;
    resolveDID(did: string, options?: ResolveDIDOptions): Promise<DidCidDocument>;
    updateDID(operation: Operation): Promise<boolean>;
    deleteDID(operation: Operation): Promise<boolean>;
    getDIDs(options?: GetDIDOptions): Promise<string[] | DidCidDocument[]>;
    exportDIDs(dids?: string[]): Promise<GatekeeperEvent[][]>;
    /**
     * Every version of each DID, oldest first, each as resolution returns it for
     * that `versionSequence`, without `didResolutionMetadata`. Aligned with
     * `dids`; a DID the node cannot resolve has no versions.
     */
    resolveVersions(dids: string[]): Promise<DidCidDocument[][]>;
    /**
     * The version a version ID names: what `resolveDID` returns with that
     * `versionId` for the DID the operation targets. `notFound` when the value
     * is not a CID, names no operation this node holds, or names one that is
     * not in its DID's accepted history.
     */
    resolveVersionId(versionId: string): Promise<DidCidDocument>;
    listEvents(options?: ListEventsOptions): Promise<ListEventsResult>;
    listChanges(options?: ListChangesOptions): Promise<ListChangesResult>;
    /** A page of the heads of every exportable DID. Requires the admin key. */
    listHeads(options?: ListHeadsOptions): Promise<ListHeadsResult>;
    /** The heads of the listed DIDs (at most 10,000) that have one. Requires the admin key. */
    lookupHeads(dids: string[]): Promise<ListHeadsResult>;
    /** A page of the assets that a DID controls, from the node's controller index. */
    listControlledAssets(controller: string, options?: ListControlledAssetsOptions): Promise<ListControlledAssetsResult>;
    importDIDs(dids: GatekeeperEvent[][]): Promise<ImportBatchResult>;
    removeDIDs(dids: string[]): Promise<boolean>;
    exportBatch(dids?: string[]): Promise<GatekeeperEvent[]>;
    importBatch(batch: GatekeeperEvent[]): Promise<ImportBatchResult>;
    importBatchByCids(cids: string[], metadata: BatchMetadata): Promise<ImportBatchResult>;
    processEvents(): Promise<ProcessEventsResult>;
    getQueue(registry: string): Promise<Operation[]>;
    clearQueue(registry: string, events: Operation[]): Promise<boolean>;
    addData(data: Buffer): Promise<string>;
    // `limit` is the most bytes the node is to read for this: it reads no
    // further, and refuses what is larger. With none, the node's own limit holds.
    getData(cid: string, limit?: number): Promise<Buffer | null>;
    addDataStream(stream: AsyncIterable<Uint8Array>): Promise<string>;
    getDataStream(cid: string): AsyncIterable<Uint8Array>;
    addJSON(json: object): Promise<string>;
    getJSON(cid: string): Promise<object | null>;
    addText(text: string): Promise<string>;
    getText(cid: string, limit?: number): Promise<string | null>;
    getBlock(registry: string, block?: BlockId): Promise<BlockInfo | null>;
    addBlock(registry: string, block: BlockInfo): Promise<boolean>;
    rewindRegistry(registry: string, fromHeight: number): Promise<boolean>;
    generateDID(operation: Operation): Promise<string>;
    searchDocs(q: string): Promise<string[]>;
    queryDocs(where: Record<string, unknown>): Promise<string[]>;
    search(query: { where: Record<string, unknown> }): Promise<string[]>;
}

// Lightning types used by DrawbridgeInterface

export interface LightningConfig {
    walletId: string;
    adminKey: string;
    invoiceKey: string;
}

export interface LightningBalance {
    balance: number;
}

export interface LightningInvoice {
    paymentRequest: string;
    paymentHash: string;
}

export interface LightningPayment {
    paymentHash: string;
}

export interface LightningPaymentStatus {
    paid: boolean;
    status?: 'success' | 'pending' | 'failed';
    preimage?: string;
    paymentHash: string;
}

export interface LightningPaymentRecord {
    paymentHash: string;
    amount: number;  // positive = incoming, negative = outgoing
    fee: number;
    memo: string;
    time: string;
    pending: boolean;
    status: 'success' | 'pending' | 'failed';
    expiry?: string;  // ISO timestamp, invoices only
}

// What the node's Memeplex indexer answered to a read through Drawbridge's
// `/memeplex` mount: the status and the parsed body, whatever the status. The
// caller tells the indexer's own answers (a publication, or 404 with the reason
// `no-publication`) from Drawbridge's (501 when the node runs no indexer, 502
// when the indexer did not answer).
export interface MemeplexIndexerAnswer {
    status: number;
    body: unknown;
}

// What lets a caller unpublish a DID's Lightning endpoint: a proof by the
// DID's key, or, for a DID whose confirmed document is deactivated and so has
// no key, the full DID as `deactivated`.
export type LightningUnpublication = { proof: DataIntegrityProof } | { deactivated: string };

export interface DrawbridgeInterface extends GatekeeperInterface {
    readonly url: string;
    isLightningSupported(): Promise<boolean>;
    createLightningWallet(name: string): Promise<LightningConfig>;
    getLightningBalance(invoiceKey: string): Promise<LightningBalance>;
    createLightningInvoice(invoiceKey: string, amount: number, memo: string): Promise<LightningInvoice>;
    payLightningInvoice(adminKey: string, bolt11: string): Promise<LightningPayment>;
    checkLightningPayment(invoiceKey: string, paymentHash: string): Promise<LightningPaymentStatus>;
    // `proof` shows that the caller controls the DID: an `authentication`
    // proof by its key over `{ service: 'Lightning', action, did, invoiceKey? }`
    // with the full DID, as Keymaster's publishLightning makes it.
    publishLightning(did: string, invoiceKey: string, proof: DataIntegrityProof): Promise<{ ok: boolean; publicHost?: string }>;
    unpublishLightning(did: string, authority: LightningUnpublication): Promise<boolean>;
    getDidCommEndpoint(): Promise<string | undefined>;
    getCashuMint(): Promise<string | undefined>;
    zapLightning(adminKey: string, did: string, amount: number, memo?: string): Promise<LightningPayment>;
    getLightningPayments(adminKey: string): Promise<LightningPaymentRecord[]>;
    // `GET <node>/memeplex/api/v1/publications/<did>`.
    getMemeplexPublication(did: string): Promise<MemeplexIndexerAnswer>;
}

/** Complete chain batch evidence. Position integers share JavaScript's safe range.
 * ordinal is [height, index, ...registryPosition]; Gatekeeper appends opidx.
 * Required for chain CID imports; local, Hyperswarm and pin are unanchored.
 */
export interface ChainBatchRegistration {
    height: number;
    index: number;
    txid: string;
    batch: string;
}

/** Complete event evidence; opidx is the original index in the batch CID list. */
export interface ChainRegistration extends ChainBatchRegistration {
    opidx: number;
}

export interface DidRegistration {
    height?: number;
    index?: number;
    txid?: string;
    batch?: string;
    opidx?: number;
}

export interface DocumentRegistration {
    version: number;
    type: 'agent' | 'asset';
    registry: string;
    validUntil?: string;
    prefix?: string;
    opid?: string;
    registration?: DidRegistration;
    created?: string;
}

export interface DocumentMetadata {
    created?: string;
    updated?: string;
    canonicalId?: string;
    versionId?: string;
    versionSequence?: string;
    version?: number;
    confirmed?: boolean;
    deactivated?: boolean;
    deleted?: string;
    timestamp?: any;
}

export interface DidCidDocument {
    didDocument?: {
        '@context'?: string[];
        id?: string;
        controller?: string,
        verificationMethod?: Array<{
            id?: string,
            controller?: string,
            type?: string,
            publicKeyJwk?: EcdsaJwkPublic | OkpJwkPublic,
            // A Multikey carries its key here instead, which is the form the
            // Data Integrity cryptosuites require.
            publicKeyMultibase?: string,
        }>,
        authentication?: string[],
        assertionMethod?: string[],
        capabilityInvocation?: string[],
        keyAgreement?: string[],
        service?: Array<{
            id: string;
            type: string;
            // A plain URI string, or the DIDComm object form carrying routing keys
            // (DIDCommMessaging services behind a mediator).
            serviceEndpoint: string | { uri: string; accept?: string[]; routingKeys?: string[] };
        }>,
    },
    didDocumentMetadata?: DocumentMetadata,
    didResolutionMetadata?: {
        contentType?: string;
        retrieved?: string;
        error?: string;
    },
    didDocumentData?: unknown,
    didDocumentRegistration?: DocumentRegistration,
}

// What a credential or presentation proof may claim: asserting a statement, or
// proving you are the subject.
export type ProofPurpose = "assertionMethod" | "authentication";

// What an operation proof may claim. An operation exercises control over a DID
// document, which is what `capabilityInvocation` names and what a wallet emits.
// The credential purposes stay representable because both gatekeepers accepted
// them before this and cannot stop: an operation carrying one may already be
// anchored, and each node replays its own history.
export type OperationProofPurpose = ProofPurpose | "capabilityInvocation";

// The legacy proof, carried by operations anchored before the suite was adopted
// and by credentials issued before it. Its purpose is the credential set: a
// legacy operation only ever claimed `authentication`, and nothing emits a
// legacy proof now but the seed bank. Operations under the suite carry
// `ArchonEcdsaOperationProof` below, which is where `capabilityInvocation`
// lives.
export interface Proof {
    type: "EcdsaSecp256k1Signature2019";
    created: string;
    verificationMethod: string;
    proofPurpose: ProofPurpose;
    proofValue: string;
}

// A Data Integrity proof, which is what a verifier outside Archon knows how to
// check. `cryptosuite` names the algorithm, where the legacy `Proof` above
// encodes it in `type`.
export interface DataIntegrityProof {
    // Mirrors the secured document's, and is inside the signed proof config.
    '@context'?: string[];
    type: "DataIntegrityProof";
    cryptosuite: string;
    created: string;
    verificationMethod: string;
    proofPurpose: ProofPurpose;
    proofValue: string;
}

// What may appear on a credential or a presentation, where the suite varies.
// An operation is narrower -- one proof, and only the suite `OperationProof`
// below admits -- which is why the two are separate types.
export type CredentialProof = Proof | DataIntegrityProof;

export interface Operation {
    type: 'create' | 'update' | 'delete';
    created?: string;
    // The legacy proof signs the operation alone; the Data Integrity form signs
    // the proof configuration with it, so `created` and `proofPurpose` are
    // inside the signature (#1087). Both are accepted for good: every operation
    // already anchored carries the legacy one.
    proof?: OperationProof;
    registration?: DocumentRegistration;
    publicJwk?: EcdsaJwkPublic;
    controller?: string;
    doc?: DidCidDocument;
    previd?: string;
    did?: string,
    data?: unknown;
    blockid?: string;
}

// The only Data Integrity suite an operation may carry. `DataIntegrityProof`
// leaves `cryptosuite` open because a credential's varies; both gatekeepers
// refuse anything but this one on an operation, so a wider type here would
// typecheck an operation into a guaranteed rejection.
export interface ArchonEcdsaOperationProof {
    type: "DataIntegrityProof";
    cryptosuite: 'archon-ecdsa-secp256k1-jcs-2026';
    created: string;
    verificationMethod: string;
    proofPurpose: OperationProofPurpose;
    proofValue: string;
}

export type OperationProof = Proof | ArchonEcdsaOperationProof;

export type BlockId = number | string;

export interface BlockInfo {
    height: number;
    hash: string;
    time: number;
}
