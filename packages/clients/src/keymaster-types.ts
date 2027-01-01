import {
    DidCidDocument,
    EcdsaJwkPublic,
    ResolveDIDOptions,
    CredentialProof,
    LightningConfig,
    LightningBalance,
    LightningInvoice,
    LightningPayment,
    LightningPaymentRecord,
    LightningPaymentStatus,
} from './gatekeeper-types.js';
import type { Buffer } from 'buffer';

export type { CredentialProof, DataIntegrityProof } from './gatekeeper-types.js';

export interface NostrKeys {
    npub: string;
    pubkey: string;
}

export interface NostrEvent {
    id?: string;
    pubkey?: string;
    created_at: number;
    kind: number;
    tags: string[][];
    content: string;
    sig?: string;
}

export interface Seed {
    /** Passphrase-encrypted mnemonic */
    mnemonicEnc?: {
        salt: string;
        iv: string;
        data: string;
    };
}

export interface IDInfo {
    did: string;
    account: number;
    index: number;
    held?: string[];
    owned?: string[];
    // Assets whose deletion a node has accepted and a chain registry has yet to
    // anchor. They are absent from `owned`.
    revoking?: string[];
    addresses?: Record<string, StoredAddressInfo>;
    nostr?: StoredNostrInfo;
    dmail?: Record<string, any>;
    notices?: Record<string, any>;
    [key: string]: any; // Allow custom metadata fields
}

export interface StoredNostrInfo {
    nsec: string;
    [key: string]: any;
}

export interface StoredAddressInfo {
    name: string;
    added: string;
    relay?: string;
    [key: string]: any;
}

export interface AddressInfo {
    added: string;
    [key: string]: any;
}

export interface AddressCheckResult {
    address: string;
    status: 'claimed' | 'available' | 'unsupported' | 'unreachable';
    available: boolean;
    did: string | null;
}

export interface ResolvedAddressInfo extends AddressInfo {
    domain: string;
    name: string;
    address: string;
}

export interface WalletEncFile {
    version: number;
    seed: Seed;
    enc: string
}

export interface WalletFile {
    version?: number;
    seed: Seed;
    counter: number;
    ids: Record<string, IDInfo>;
    current?: string;
    aliases?: Record<string, string>;
    // DIDs of identities whose `owned` list may be missing assets, because
    // recovery could not read the controller index for them. fixWallet removes
    // an identity's DID once it has read the whole index for it.
    ownedIncomplete?: string[];
    [key: string]: any; // Allow custom metadata fields
}

export interface CheckWalletResult {
    checked: number;
    // DIDs that did not resolve: the Gatekeeper failed, did not know them or
    // returned an error. They may resolve later, so fixWallet keeps them.
    unresolved: number;
    // DIDs that resolve as deactivated, which fixWallet removes.
    deleted: number;
    // Owned DIDs that resolve as controlled by another DID, which fixWallet removes.
    ownedElsewhere: number;
    // Assets the controller index lists for an identity that its owned list
    // lacks and that are not in its `revoking` list, which fixWallet adds.
    ownedMissing: number;
    // DIDs of identities whose controller index could not be read, so
    // ownedMissing does not count their missing assets.
    ownedUnchecked: string[];
    // The wallet's `ownedIncomplete` list.
    ownedIncomplete: string[];
    // Whether the wallet's owned-asset store does not yet hold every identity's
    // list: it was emptied because it belonged to another seed, or a rebuild
    // or recovery could not read the controller index. fixWallet rebuilds it.
    ownedStoreIncomplete: boolean;
    // Why moving the owned lists into the store failed, when it did. The
    // wallet keeps its lists until a later load moves them.
    ownedMigrationError?: string;
    // The size a wallet backup would have, and the most a backup may be.
    backupSize: number;
    backupLimit: number;
}

export interface FixWalletResult {
    idsRemoved: number;
    ownedRemoved: number;
    heldRemoved: number;
    aliasesRemoved: number;
    // Entries kept because their DIDs did not resolve.
    idsUnresolved: number;
    ownedUnresolved: number;
    heldUnresolved: number;
    aliasesUnresolved: number;
    // Owned DIDs removed because they are now controlled by another DID. They
    // are also counted in ownedRemoved.
    ownedElsewhere: number;
    // Assets the controller index lists that were added to `owned`.
    ownedAdded: number;
    // Identities that would have been removed but hold Cashu proofs or journal
    // records, which are the funds themselves, or Lightning keys, the only way to
    // reach theirs.
    idsKept?: string[];
    // DIDs of identities whose controller index could not be read, so their
    // `owned` lists may be incomplete.
    ownedIncomplete?: string[];
}

export interface CreateAssetOptions {
    registry?: string;
    controller?: string;
    validUntil?: string;
    alias?: string;
}

export interface FileAssetOptions extends CreateAssetOptions {
    filename?: string;
    contentType?: string;
    bytes?: number;
}

export interface EncryptOptions extends CreateAssetOptions {
    encryptForSender?: boolean;
    includeHash?: boolean;
}

export interface Group {
    name: string;
    members: string[];
}

export interface GroupData {
    version: 2;
    members: string[];
}

export interface CredentialSchema {
    id: string;
    type: "JsonSchema";
}

export interface VerifiableCredential {
    "@context": string[];
    type: string[];
    // The DID of the asset holding this credential, set by issueCredential
    // after the asset exists and covered by the issuer's signature, so a reader
    // can tell where the credential lives and check it for revocation (#108).
    // Optional because credentials issued before that existed do not carry it;
    // absent means unbound rather than invalid.
    id?: string;
    issuer: string;
    validFrom: string;
    validUntil?: string;
    credentialSchema?: CredentialSchema;
    credentialSubject?: {
        id: string;
        [key: string]: unknown;
    };
    // One proof, or a proof set. A credential carries a set once its issuer has
    // published a key whose cryptosuite an outside verifier recognises.
    proof?: CredentialProof | CredentialProof[];
}

// The wallet identity, by name or DID, that a method acts as in place of the
// current identity, which every caller of a shared Keymaster shares.
export interface IdentityOptions {
    identity?: string;
}

export interface ListDmailOptions extends IdentityOptions {
    // Only the Dmail whose tags in the wallet include this tag. The others
    // are not read from the node at all.
    tag?: string;
}

export interface BindCredentialOptions extends IdentityOptions {
    schema?: string;
    validFrom?: string;
    validUntil?: string;
    claims?: Record<string, unknown>;
    types?: string[];
}

// `controller` names the identity that issues the credential.
export interface IssueCredentialsOptions extends EncryptOptions {
    schema?: string;
    subject?: string;
    validFrom?: string;
    claims?: Record<string, unknown>;
}

export interface Challenge {
    credentials?: {
        schema: string;
        issuers?: string[];
    }[];
    [key: string]: any;
}

export interface ChallengeResponse {
    challenge: string;
    credentials: {
        vc: string;
        vp: string;
    }[];
    requested: number;
    fulfilled: number;
    match: boolean;
    vps?: unknown[];
    responder?: string;
}

export interface CreateResponseOptions {
    registry?: string;
    validUntil?: string;
    retries?: number;
    delay?: number;
}

export interface VerifyResponseOptions {
    retries?: number;
    delay?: number;
    // Verification context: every DID the verification reads is resolved as
    // of this time.
    versionTime?: string;
    // Version of the response DID to verify. Requires versionTime, which
    // still selects the context of the DIDs the response references.
    versionSequence?: number;
    // The wallet identity that created the challenge, by name or DID, which
    // decrypts the response. Defaults to the current identity, which every
    // user of a shared wallet shares.
    identity?: string;
}

export interface PollResults {
    tally: Array<{
        vote: number;
        option: string;
        count: number;
    }>;
    ballots?: Array<{
        voter: string;
        vote: number;
        option: string;
        received: string;
    }>;
    votes?: {
        eligible: number;
        received: number;
        pending: number;
    };
    final?: boolean;
}

export interface PollConfig {
    version: 2;
    name: string;
    description: string;
    options: string[];
    deadline: string;
}

export interface ViewPollResult {
    description: string;
    options: string[];
    deadline: string;
    isOwner: boolean;
    isEligible: boolean;
    voteExpired: boolean;
    hasVoted: boolean;
    ballots?: string[];
    results?: PollResults;
}

export interface ViewBallotResult {
    poll: string;
    voter?: string;
    vote?: number;
    option?: string;
}

export interface BinaryAsset {
    cid: string;
    type: string;
    bytes: number;
    data?: Buffer;
}

export interface ImageAsset {
    width: number;
    height: number;
}

export interface FileAsset extends BinaryAsset {
    filename: string;
}

export interface ImageFileAsset {
    file: FileAsset;
    image: ImageAsset;
}

export interface Vault {
    version?: number;
    publicJwk: EcdsaJwkPublic;
    salt: string;
    config: string;
    members: string;
    keys: Record<string, string>;
    items: string,
    sha256: string,
}

export interface VaultOptions extends CreateAssetOptions {
    secretMembers?: boolean;
    version?: number;
}

export interface VaultLogin {
    service: string;
    username: string;
    password: string;
}

export type StoredWallet = WalletFile | WalletEncFile | null;

// Whose store it is and whether it holds every list: the fingerprint of the
// seed of the wallet it belongs to, and whether it is complete.
export interface OwnedState {
    fingerprint: string;
    complete: boolean;
}

// One owned asset as a store keeps it: `prefix` names the identity, `entry`
// the identity and asset together, and `value` is the encrypted asset DID.
// None of the three shows either DID.
export interface OwnedEntry {
    prefix: string;
    entry: string;
    value: string;
}

// Where a wallet's owned assets are kept, outside the wallet itself, so that
// adding or removing one asset writes one entry.
export interface OwnedStore {
    getOwnedState(): Promise<OwnedState | null>;
    setOwnedState(state: OwnedState): Promise<void>;
    // Writes each entry whose prefix and entry are not there yet. An entry
    // already present is left as it is.
    addOwned(entries: OwnedEntry[]): Promise<void>;
    removeOwned(prefix: string, entries: string[]): Promise<void>;
    listOwned(prefix: string): Promise<OwnedEntry[]>;
    listOwnedPrefixes(): Promise<string[]>;
    removeOwnedPrefix(prefix: string): Promise<void>;
    // Removes every entry and records `state`.
    clearOwned(state: OwnedState): Promise<void>;
}

export interface WalletBase {
    saveWallet(wallet: StoredWallet, overwrite?: boolean): Promise<boolean>;
    loadWallet(): Promise<StoredWallet | null>;
    updateWallet(mutator: (wallet: StoredWallet) => void | Promise<void>): Promise<void>;
    // A backend without one keeps owned lists inside the wallet (version 2).
    owned?: OwnedStore;
}

export type {
    LightningConfig,
    LightningBalance,
    LightningInvoice,
    LightningPayment,
    LightningPaymentRecord,
    LightningPaymentStatus,
} from './gatekeeper-types.js';

// A Cashu proof as stored in the wallet: plain JSON, with its amount in sats.
export interface CashuProof {
    id: string;
    amount: number;
    secret: string;
    C: string;
    dleq?: { e: string; s: string; r?: string };
    witness?: string;
}

// A journaled mint operation; see docs/plans/cashu-1058.md. A record is saved
// before its request is sent and retired only after its result is saved.
export interface CashuOperation {
    id: string;
    kind: 'mint' | 'melt' | 'swap' | 'receive' | 'send' | 'locked-send';
    quote?: string;
    quoteKey?: string;
    request?: string;
    expiry?: number;
    amount?: number;
    inputs: CashuProof[];
    keyset: string;
    outputs: {
        amount: number;
        role: 'keep' | 'send';
        counter?: number;
        secret?: string;
        r?: string;
    }[];
    // A swap whose inputs are a sent token, which the recipient may still hold.
    token?: boolean;
    sent?: CashuProof[];
    // A locked send's DIDComm delivery, saved before the swap so a restart can
    // still deliver. The message id is stable across resends.
    delivery?: {
        recipient: string;
        memo?: string;
        messageId: string;
        delivered: boolean;
    };
    // A receive from a DIDComm message: its key in the identity's cashuInbox.
    message?: string;
    created: string;
}

export interface CashuMintEntry {
    added: string;
    node?: string;
    proofs: CashuProof[];
    operations?: CashuOperation[];
}

export interface CashuCounters {
    counters: Record<string, { next: number; free: [number, number][] }>;
}

export interface CashuMintInfo {
    url: string;
    name?: string;
    nuts: Record<string, unknown>;
    keysets: { id: string; unit: string; active: boolean; input_fee_ppk?: number }[];
    isNodeMint: boolean;
    // Why listing could not read the mint. Its name, NUTs and keysets are then unknown.
    error?: string;
}

export interface CashuBalance {
    spendable: number;
    inFlight: number;
    outstanding: number;
    mints?: Record<string, { spendable: number; inFlight: number; outstanding: number }>;
}

export interface CashuMintQuote {
    quote: string;
    request: string;
    amount: number;
    state: string;
    expiry?: number;
}

export interface CashuClaimResult {
    amount: number;
    mint: string;
}

export interface CashuMeltResult {
    paid: boolean;
    pending?: boolean;
    preimage?: string;
    fee?: number;
    change: number;
}

export interface CashuSendResult {
    token: string;
    amount: number;
    fee: number;
    operationId: string;
}

export interface CashuReceiveResult {
    amount: number;
    mint: string;
    // The value of proofs someone else had already spent. `amount` is what the rest
    // brought in.
    spent?: number;
}

// A reclaim of a token the recipient partly redeemed also says what they took
// (redeemed) and what is not yet spendable (pending). `amount` is what reached the
// balance.
export interface CashuReclaimResult extends CashuReceiveResult {
    redeemed?: number;
    pending?: number;
}

export interface CashuCheckResult {
    settled: number;
    open: number;
    // Value of spendable proofs dropped because the mint reports them spent.
    dropped?: number;
    // Value moved from inactive keysets to the active one, after input fees.
    rotated?: number;
}

export interface CashuRestoreResult {
    restored: number;
    amount: number;
}

export interface CashuQuoteRecord {
    operationId: string;
    kind: 'mint' | 'melt';
    quote: string;
    mint: string;
    amount?: number;
    request?: string;
    expiry?: number;
    created: string;
}

export interface CashuSendRecord {
    operationId: string;
    mint: string;
    amount: number;
    created: string;
    // A locked send only.
    recipient?: string;
    locktime?: number;
    delivered?: boolean;
    memo?: string;
}

export interface CashuSendToOptions {
    memo?: string;
    // Seconds until the sender can reclaim the token: three days by default, and
    // never more than the mailbox keeps a message.
    locktime?: number;
    mint?: string;
    name?: string;
}

// What a payment request asks for, as far as this wallet can pay it.
export interface CashuRequestInfo {
    amount: number;
    // The mints the request accepts.
    mints: string[];
    // The one of them a payment would come from. Absent if the identity has none.
    mint?: string;
}

export interface CashuPayRequestOptions {
    // The most the request may ask for, in sats. A request asking for more is refused.
    max?: number;
    name?: string;
}

export interface CashuPayRequestResult extends CashuSendResult {
    mint: string;
}

export interface CashuSendToResult extends CashuSendResult {
    mint: string;
    recipient: string;
    messageId: string;
    locktime: number;
    delivered: boolean;
    // Why it is not delivered yet. checkCashu sends it again.
    error?: string;
}

// A token message waiting in the DIDComm inbox. `sender` is present only when the
// envelope authenticated it.
export interface CashuMessage {
    id: string;
    sender?: string;
    amount?: number;
    mint?: string;
    memo?: string;
    redeemable: boolean;
    reason?: string;
}

export interface CashuRedeemedMessage {
    id: string;
    sender?: string;
    amount: number;
    mint: string;
    memo?: string;
    // As in CashuReceiveResult.
    spent?: number;
}

// A message that could not be redeemed. It stays in the inbox to try again unless
// `acknowledged`, as for a token already spent.
export interface CashuUnredeemedMessage {
    id: string;
    sender?: string;
    mint?: string;
    reason: string;
    acknowledged: boolean;
}

export interface CashuAcceptResult {
    redeemed: CashuRedeemedMessage[];
    failed: CashuUnredeemedMessage[];
}

export interface DecodedLightningInvoice {
    amount?: string;
    description?: string;
    created?: string;
    expiry?: string;
    expires?: string;
    payment_hash?: string;
    network?: string;
}

export interface EncryptedMessage {
    sender?: string;
    created?: string;
    cipher_hash?: string | null;
    cipher_sender?: string | null;
    cipher_receiver?: string | null;
}

export interface PossiblyProofed {
    proof?: CredentialProof | CredentialProof[];
}


export interface RestClientOptions {
    url?: string;
    apiKey?: string;
    console?: any;
    waitUntilReady?: boolean;
    intervalSeconds?: number;
    chatty?: boolean;
    becomeChattyAfter?: number;
    maxRetries?: number;
}

export interface KeymasterClientOptions extends RestClientOptions {
}
export interface WaitUntilReadyOptions {
    intervalSeconds?: number;
    chatty?: boolean;
    becomeChattyAfter?: number;
    maxRetries?: number;
}

export interface DmailMessage {
    to: string[];
    // Optional on the way in: a JSON file, a REST body or a Python caller can
    // omit it, and declaring it required only ever constrained TypeScript
    // callers while everyone else got "Invalid parameter: list" (#424).
    // verifyDmail normalises it to an array, so a message that has been through
    // it always carries one -- see DmailItem, where cc stays required.
    cc?: string[];
    subject: string;
    body: string;
    reference?: string;
}

export interface DmailItem {
    message: DmailMessage;
    to: string[];
    cc: string[];
    sender: string;
    date: string;
    tags: string[];
    attachments?: any;
    docs?: any;
}

export interface NoticeMessage {
    to: string[];
    dids: string[];
}

export interface DidCommUnpackResult {
    message: any;
    metadata: {
        encrypted: boolean;
        authenticated: boolean;
        nonRepudiation: boolean;
        sender?: string;
        signer?: string;
    };
}

// A message read from a mailbox always has an id. Kept distinct from
// DidCommUnpackResult, which unpackDidComm returns and where no mailbox -- and
// so no id -- is involved. The id is how a deferred ack names what it stored,
// so it is required rather than optional here.
export interface DidCommReceivedMessage extends DidCommUnpackResult {
    id: string;
}

// The node's optional-service manifest, served by Drawbridge at
// `GET /api/v1/capabilities`. Each flag is true iff the node has that service
// wired up; a node that serves no manifest at all is reported as null (unknown)
// rather than all-false, so callers stay permissive against older nodes.
export interface NodeCapabilities {
    didcomm: boolean;
    lightning: boolean;
    names: boolean;
    [capability: string]: boolean;
}

/** Inspection is read-only; changes replace only the indicated document component. */
// An asset on a chain registry whose deletion a node has accepted.
export interface AssetRevocation {
    did: string;
    // The asset's registry. Absent when the node could not resolve the asset.
    registry?: string;
    // `pending`: the node resolves the asset as deleted, and the deletion is not
    // anchored on the asset's registry. `displaced`: the node resolves the asset
    // as live, so another change took the deletion's place. `unresolved`: the
    // node could not resolve the asset.
    status: 'pending' | 'displaced' | 'unresolved';
}

// A grant: what an identity lets a client application do in its name. It is the
// one member of an asset's data named `<app>Grant`, where `<app>` is the app
// whose client it is for. Keymaster reads only the members named here; what
// they permit is for the app to say.
export interface AppGrant {
    v?: number;
    // The DID of the client the grant is to.
    client: string;
    // The DID of the request the grant answers.
    request?: string;
    actions?: string[];
    expiresAt?: string;
    [other: string]: unknown;
}

export interface CreateGrantOptions {
    // One of the registries the request lists. Defaults to the first of them,
    // in the request's order, that the node supports.
    registry?: string;
    // The identity that grants. Defaults to the current ID.
    controller?: string;
    alias?: string;
    // Some of the actions the request lists. Defaults to all it lists.
    actions?: string[];
    // Defaults to the expiry the request asks for; `null` for a grant with
    // none.
    expiresAt?: string | null;
}

// A change to a grant's scope. A member left out is kept as it is, and `null`
// removes it from the grant.
export interface GrantChanges {
    actions?: string[] | null;
    expiresAt?: string | null;
}

// One of an identity's assets, read as a grant.
export interface GrantInfo {
    did: string;
    // `anchored`: the latest version of the grant is anchored on its registry.
    // `pending`: it is not. `unresolved`: the node could not resolve the
    // asset, which may or may not be a grant.
    status: 'anchored' | 'pending' | 'unresolved';
    // The app the grant names: `example` for a grant held as `exampleGrant`.
    app?: string;
    // The grant as its latest version states it.
    grant?: AppGrant;
    // The DID of the request the grant answers, when the grant names one.
    request?: string;
    registry?: string;
    // Whether the latest version is the grant's creation.
    created?: boolean;
}

// The fields of a Memeplex object that a caller supplies: its `kind` and the
// fields that kind has (docs/plans/memeplex-reference-1436.md). `v`, `author`
// and `grant` are stated by Keymaster, whatever the caller gives for them.
export interface MemeplexObjectFields {
    kind: string;
    [field: string]: unknown;
}

// The identity a Memeplex operation acts as: the name or DID of an identity
// in the wallet. Defaults to the current identity. Naming it lets a caller act
// as one identity of a wallet without changing the wallet's current identity,
// which every other user of the wallet shares.
export interface MemeplexIdentityOption {
    identity?: string;
}

export interface MemeplexGrantRequestOptions extends MemeplexIdentityOption {
    // The registries the client can publish on, each one of the registries
    // Memeplex permits. Defaults to those of them the node supports.
    registries?: string[];
    // The actions asked for, such as `memeplex:post`. Defaults to none named,
    // which asks for every core kind.
    actions?: string[];
}

export interface MemeplexGrantRequest {
    // The DID of the request, an asset of the identity that asked.
    did: string;
    // `archon://auth?grant=<did>`, which a wallet opens.
    link: string;
    // The request as created: `{ v, name, actions?, registries }`.
    request: Record<string, unknown>;
}

export interface MemeplexPublishOptions extends MemeplexIdentityOption {
    // The DID or alias of a grant to the identity: the object is published
    // for the grant's user, on the grant's registry.
    grant?: string;
    // A registry Memeplex permits: the object is published under the
    // identity's own key, with it as the author.
    registry?: string;
    // The text of a post or a paper, in Markdown, or the JSON document of a
    // feed or a collection. It is stored on the node and the object's
    // `content` refers to it.
    body?: string;
    // A paper's PDF, and its source (LaTeX or a gzip archive), as the file's
    // bytes in base64. Each is stored on the node and the paper's `pdf` or
    // `source` refers to it, with the type its bytes show.
    pdf?: string;
    source?: string;
}

export interface MemeplexEditOptions extends MemeplexIdentityOption {
    // As for publishing.
    body?: string;
    pdf?: string;
    source?: string;
}

export type MemeplexWithdrawOptions = MemeplexIdentityOption;

export type MemeplexHandOverOptions = MemeplexIdentityOption;

export interface MemeplexContinueOptions extends MemeplexIdentityOption {
    // The DID or alias of a grant to the identity, from the object's author:
    // the continuation is published for the author under it. Without one,
    // the continuation is published under the identity's own key, and the
    // identity must be the object's author.
    grant?: string;
    // The `versionId` of the version continued. Defaults to the object's
    // latest version that is not a deletion.
    versionId?: string;
    // Fields that differ from the version continued. A field given as null
    // is removed. `author`, `kind` and `target` cannot change.
    changes?: Record<string, unknown>;
    // As for publishing: each replaces the reference it is stored for.
    body?: string;
    pdf?: string;
    source?: string;
}

// What a Memeplex indexer reports for an object (`GET /publications/:did`):
// its state, each version with whether it is attributed and why not, the
// index of the current version and the object as published. For an object
// that is part of a chain, `did` is the publication's first object, `chain`
// its objects in order and `head` the last of them, which a continuation
// continues. For an object that continues another and is not part of its
// publication, the state is `none` and `continuation` says why, with no
// versions.
export interface MemeplexPublication {
    state: string;
    did?: string;
    versions?: Record<string, unknown>[];
    current?: number;
    memeplex?: Record<string, unknown>;
    chain?: string[];
    head?: string;
    continuation?: string;
    [other: string]: unknown;
}

export interface CheckDIDResult {
    did: string;
    type?: string;
    versionId?: string;
    confirmed: boolean;
    issues: { code: string; message: string; relatedDid?: string }[];
    changes: DidCidDocument | null;
    canRepair: boolean;
    reason?: string;
}

export interface RepairDIDResult extends CheckDIDResult {
    submitted: boolean;
}

export interface KeymasterInterface {
    // Wallet
    loadWallet(): Promise<WalletFile>;
    saveWallet(wallet: StoredWallet, overwrite?: boolean): Promise<boolean>;
    newWallet(mnemonic?: string, overwrite?: boolean): Promise<WalletFile>;
    backupWallet(): Promise<boolean | string>;
    recoverWallet(): Promise<WalletFile>;
    checkWallet(): Promise<CheckWalletResult>;
    fixWallet(): Promise<FixWalletResult>;
    decryptMnemonic(): Promise<string>;
    changePassphrase(newPassphrase: string): Promise<boolean>;
    exportEncryptedWallet(): Promise<WalletEncFile>;

    // IDs
    listIds(): Promise<string[]>;
    getCurrentId(): Promise<string | undefined>;
    setCurrentId(name: string): Promise<boolean>;
    createId(name: string, options?: { registry?: string }): Promise<string>;
    removeId(id: string): Promise<boolean>;
    renameId(id: string, newName: string): Promise<boolean>;
    changeRegistry(id: string, registry: string): Promise<boolean>;
    backupId(id?: string): Promise<boolean>;
    recoverId(did: string): Promise<string>;

    // Alias system
    listAliases(): Promise<Record<string, string>>;
    addAlias(alias: string, did: string): Promise<boolean>;
    getAlias(alias: string): Promise<string | null>;
    removeAlias(alias: string): Promise<boolean>;

    // Address system
    listAddresses(): Promise<Record<string, AddressInfo>>;
    getAddress(domain: string): Promise<ResolvedAddressInfo | null>;
    importAddress(domain: string): Promise<Record<string, AddressInfo>>;
    checkAddress(address: string): Promise<AddressCheckResult>;
    addAddress(address: string): Promise<boolean>;
    removeAddress(address: string): Promise<boolean>;
    publishAddress(address?: string, name?: string): Promise<boolean>;
    unpublishAddress(name?: string): Promise<boolean>;

    // Node
    getNodeCapabilities(): Promise<NodeCapabilities | null>;

    // Credential proofs
    publishAssertionKey(name?: string): Promise<boolean>;
    unpublishAssertionKey(name?: string): Promise<boolean>;

    // DIDComm
    publishDidComm(endpoint?: string, name?: string, routingKeys?: string[]): Promise<boolean>;
    unpublishDidComm(name?: string): Promise<boolean>;
    packDidComm(
        message: Record<string, unknown>,
        to: string | string[],
        options?: { sign?: boolean; anoncrypt?: boolean; encryption?: 'A256CBC-HS512' | 'XC20P' | 'A256GCM'; name?: string }
    ): Promise<string>;
    unpackDidComm(packed: string, options?: { name?: string }): Promise<DidCommUnpackResult>;
    sendDidComm(
        message: Record<string, unknown>,
        to: string | string[],
        options?: { sign?: boolean; anoncrypt?: boolean; encryption?: 'A256CBC-HS512' | 'XC20P' | 'A256GCM'; name?: string }
    ): Promise<string[]>;
    receiveDidComm(options?: { name?: string; endpoint?: string; ack?: boolean }): Promise<DidCommReceivedMessage[]>;
    ackDidComm(ids: string[], options?: { name?: string; endpoint?: string }): Promise<number>;
    mediateDidComm(options?: { name?: string; endpoint?: string }): Promise<{ relayed: number; skipped: number }>;
    // Credential exchange over DIDComm (issue-credential 3.0). The only way to
    // reach a subject whose DID is not a did:cid -- sendCredential's Notice
    // carries a DID such a holder can neither resolve nor decrypt.
    sendCredentialDidComm(
        did: string,
        to: string | string[],
        options?: { name?: string; comment?: string; anoncrypt?: boolean }
    ): Promise<string[]>;
    acceptCredentialDidComm(message: Record<string, unknown>): Promise<boolean>;

    // Nostr
    addNostr(id?: string): Promise<NostrKeys>;
    importNostr(nsec: string, id?: string): Promise<NostrKeys>;
    removeNostr(id?: string): Promise<boolean>;
    exportNsec(id?: string): Promise<string>;
    nip44Encrypt(peer: string, plaintext: string, name?: string): Promise<string>;
    nip44Decrypt(peer: string, ciphertext: string, name?: string): Promise<string>;
    signNostrEvent(event: NostrEvent): Promise<NostrEvent>;

    // Lightning
    addLightning(id?: string): Promise<LightningConfig>;
    removeLightning(id?: string, force?: boolean): Promise<boolean>;
    getLightningBalance(id?: string): Promise<LightningBalance>;
    createLightningInvoice(amount: number, memo: string, id?: string): Promise<LightningInvoice>;
    payLightningInvoice(bolt11: string, id?: string): Promise<LightningPayment>;
    checkLightningPayment(paymentHash: string, id?: string): Promise<LightningPaymentStatus>;
    decodeLightningInvoice(bolt11: string): Promise<DecodedLightningInvoice>;
    publishLightning(name?: string): Promise<boolean>;
    unpublishLightning(name?: string): Promise<boolean>;
    zapLightning(id: string, amount: number, memo?: string, name?: string): Promise<LightningPayment>;
    getLightningPayments(name?: string): Promise<LightningPaymentRecord[]>;

    // Cashu
    addCashu(name?: string): Promise<CashuMintInfo>;
    removeCashu(force?: boolean, name?: string): Promise<boolean>;
    addCashuMint(url: string, name?: string): Promise<CashuMintInfo>;
    removeCashuMint(url: string, force?: boolean, name?: string): Promise<boolean>;
    listCashuMints(name?: string): Promise<CashuMintInfo[]>;
    getCashuBalance(mint?: string, name?: string): Promise<CashuBalance>;
    createCashuMintQuote(amount: number, mint?: string, name?: string): Promise<CashuMintQuote>;
    claimCashuMintQuote(quoteId: string, mint?: string, name?: string): Promise<CashuClaimResult>;
    listCashuQuotes(mint?: string, name?: string): Promise<CashuQuoteRecord[]>;
    meltCashu(bolt11: string, mint?: string, name?: string): Promise<CashuMeltResult>;
    sendCashu(amount: number, mint?: string, name?: string): Promise<CashuSendResult>;
    receiveCashu(token: string, name?: string): Promise<CashuReceiveResult>;
    checkCashu(mint?: string, name?: string): Promise<CashuCheckResult>;
    restoreCashu(mint?: string, name?: string): Promise<CashuRestoreResult>;
    listCashuSends(mint?: string, name?: string): Promise<CashuSendRecord[]>;
    reclaimCashu(operationId: string, name?: string): Promise<CashuReclaimResult>;
    sendCashuTo(recipient: string, amount: number, options?: CashuSendToOptions): Promise<CashuSendToResult>;
    decodeCashuRequest(request: string, name?: string): Promise<CashuRequestInfo>;
    payCashuRequest(request: string, options?: CashuPayRequestOptions): Promise<CashuPayRequestResult>;
    listCashuMessages(name?: string): Promise<CashuMessage[]>;
    receiveCashuMessages(name?: string): Promise<CashuAcceptResult>;

    // DIDs
    checkDID(did: string): Promise<CheckDIDResult>;
    repairDID(did: string): Promise<RepairDIDResult>;
    resolveDID(did: string, options?: ResolveDIDOptions): Promise<DidCidDocument>;
    updateDID(id: string, doc: DidCidDocument): Promise<boolean>;

    // Assets
    createAsset(data: unknown, options?: CreateAssetOptions): Promise<string>;
    listAssets(owner?: string): Promise<string[]>;
    listRevocations(owner?: string): Promise<AssetRevocation[]>;
    resolveAsset(did: string, options?: ResolveDIDOptions): Promise<unknown | null>;
    mergeData(did: string, data: Record<string, unknown>): Promise<boolean>;

    // Grants
    createGrant(request: string, options?: CreateGrantOptions): Promise<string>;
    listGrants(owner?: string): Promise<GrantInfo[]>;
    updateGrant(did: string, changes: GrantChanges): Promise<boolean>;
    revokeGrant(did: string): Promise<boolean>;

    // A client's site
    publishSite(url: string): Promise<boolean>;
    unpublishSite(): Promise<boolean>;

    // Memeplex
    memeplexRequestGrant(name: string, options?: MemeplexGrantRequestOptions): Promise<MemeplexGrantRequest>;
    memeplexPublish(object: MemeplexObjectFields, options?: MemeplexPublishOptions): Promise<string>;
    memeplexEdit(did: string, object: MemeplexObjectFields, options?: MemeplexEditOptions): Promise<boolean>;
    memeplexWithdraw(did: string, options?: MemeplexWithdrawOptions): Promise<boolean>;
    memeplexHandOver(did: string, grant?: string, options?: MemeplexHandOverOptions): Promise<boolean>;
    memeplexContinue(did: string, options?: MemeplexContinueOptions): Promise<string>;
    memeplexStatus(did: string): Promise<MemeplexPublication | null>;

    // Encryption
    encryptMessage(msg: string, receiver: string, options?: EncryptOptions): Promise<string>;
    decryptMessage(did: string): Promise<string>;
    encryptJSON(json: unknown, receiver: string, options?: EncryptOptions): Promise<string>;
    decryptJSON(did: string): Promise<unknown>;

    // Groups
    createGroup(name: string, options?: CreateAssetOptions): Promise<string>;
    getGroup(group: string): Promise<Group | null>;
    addGroupMember(group: string, member: string): Promise<boolean>;
    removeGroupMember(group: string, member: string): Promise<boolean>;
    testGroup(group: string, member?: string): Promise<boolean>;
    listGroups(owner?: string): Promise<string[]>;

    // Schemas
    createSchema(schema?: unknown, options?: CreateAssetOptions): Promise<string>;
    getSchema(did: string): Promise<unknown | null>;
    setSchema(did: string, schema: unknown): Promise<boolean>;
    testSchema(did: string): Promise<boolean>;
    listSchemas(owner?: string): Promise<string[]>;

    // Agents
    testAgent(did: string): Promise<boolean>;

    // Credentials
    bindCredential(subject: string, options?: BindCredentialOptions): Promise<VerifiableCredential>;

    issueCredential(credential: Partial<VerifiableCredential>, options?: IssueCredentialsOptions): Promise<string>;
    sendCredential(did: string, options?: CreateAssetOptions): Promise<string | null>;
    updateCredential(did: string, credential: VerifiableCredential, options?: IdentityOptions): Promise<boolean>;
    revokeCredential(did: string): Promise<boolean>;
    listIssued(issuer?: string): Promise<string[]>;
    acceptCredential(did: string): Promise<boolean>;
    getCredential(did: string, options?: IdentityOptions): Promise<VerifiableCredential | null>;
    removeCredential(did: string): Promise<boolean>;
    listCredentials(id?: string): Promise<string[]>;
    publishCredential(did: string, options?: { reveal?: boolean }): Promise<VerifiableCredential | boolean>;
    unpublishCredential(did: string): Promise<string | boolean>;

    // Challenges
    createChallenge(challenge?: Challenge, options?: CreateAssetOptions): Promise<string>;
    createResponse(challengeDid: string, options?: CreateResponseOptions): Promise<string>;
    verifyResponse(responseDid: string, options?: VerifyResponseOptions): Promise<ChallengeResponse>;

    // Polls
    pollTemplate(): Promise<PollConfig>;
    createPoll(config: PollConfig, options?: VaultOptions): Promise<string>;
    getPoll(pollId: string): Promise<PollConfig | null>;
    testPoll(id: string): Promise<boolean>;
    listPolls(owner?: string): Promise<string[]>;
    viewPoll(pollId: string): Promise<ViewPollResult>;
    votePoll(pollId: string, vote: number, options?: { registry?: string; validUntil?: string }): Promise<string>;
    sendPoll(pollId: string): Promise<string>;
    sendBallot(ballotDid: string, pollId: string): Promise<string>;
    viewBallot(ballotDid: string): Promise<ViewBallotResult>;
    updatePoll(ballot: string): Promise<boolean>;
    publishPoll(pollId: string, options?: { reveal?: boolean }): Promise<boolean>;
    unpublishPoll(pollId: string): Promise<boolean>;
    addPollVoter(pollId: string, memberId: string): Promise<boolean>;
    removePollVoter(pollId: string, memberId: string): Promise<boolean>;
    listPollVoters(pollId: string): Promise<Record<string, any>>;

    // Images
    createImage(data: Buffer, options?: FileAssetOptions): Promise<string>;
    updateImage(did: string, data: Buffer, options?: FileAssetOptions): Promise<boolean>;
    getImage(id: string): Promise<ImageFileAsset | null>;
    testImage(id: string): Promise<boolean>;

    // Files
    createFile(data: Buffer, options?: FileAssetOptions): Promise<string>;
    createFileStream(stream: AsyncIterable<Uint8Array>, options?: FileAssetOptions): Promise<string>;
    updateFile(did: string, data: Buffer, options?: FileAssetOptions): Promise<boolean>;
    updateFileStream(did: string, stream: AsyncIterable<Uint8Array>, options?: FileAssetOptions): Promise<boolean>;
    getFile(id: string): Promise<FileAsset | null>;
    testFile(id: string): Promise<boolean>;

    // Vaults
    createVault(options?: VaultOptions): Promise<string>;
    getVault(vaultId: string, options?: ResolveDIDOptions): Promise<Vault>;
    testVault(vaultId: string, options?: ResolveDIDOptions): Promise<boolean>;
    addVaultMember(vaultId: string, memberId: string): Promise<boolean>;
    removeVaultMember(vaultId: string, memberId: string): Promise<boolean>;
    rotateVaultKey(vaultId: string): Promise<boolean>;
    addVaultItem(vaultId: string, name: string, buffer: Buffer): Promise<boolean>;
    removeVaultItem(vaultId: string, name: string): Promise<boolean>;
    listVaultItems(vaultId: string, options?: ResolveDIDOptions): Promise<Record<string, any>>;
    getVaultItem(vaultId: string, name: string, options?: ResolveDIDOptions): Promise<Buffer | null>;

    // Dmail
    createDmail(message: DmailMessage, options?: CreateAssetOptions): Promise<string>;
    updateDmail(did: string, message: DmailMessage): Promise<boolean>;
    fileDmail(did: string, tags: string[], options?: IdentityOptions): Promise<boolean>
    removeDmail(did: string): Promise<boolean>;
    importDmail(did: string): Promise<boolean>;
    getDmailMessage(did: string, options?: ResolveDIDOptions): Promise<DmailMessage | null>;
    listDmail(options?: ListDmailOptions): Promise<Record<string, DmailItem>>;
    sendDmail(did: string, options?: IdentityOptions): Promise<string | null>;
    addDmailAttachment(did: string, name: string, buffer: Buffer, options?: IdentityOptions): Promise<boolean>;
    removeDmailAttachment(did: string, name: string): Promise<boolean>;
    listDmailAttachments(did: string, options?: ResolveDIDOptions): Promise<Record<string, any>>;
    getDmailAttachment(did: string, name: string): Promise<Buffer | null>;

    // Notices
    createNotice(message: NoticeMessage, options: CreateAssetOptions): Promise<string>;
    updateNotice(did: string, message: NoticeMessage): Promise<boolean>;
    refreshNotices(options?: IdentityOptions): Promise<boolean>;
}
