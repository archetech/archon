import { historyEntries, expectedRegistryForIndex, hasAnchoredPrefix, applyComponents, differsOnlyInUnanchoredCreationReceipt } from './history-view.js';
import { hasChainMetadata, isValidUnanchoredOrdinal, isValidEventOrdinal, PIN_QUEUE, isLocallyStampedRegistry, isUnanchoredRegistry, normalizeEventTime, candidateKey, preferredCandidates, relayHints, queueKey } from './event-policy.js';
import { createPublicKey } from 'crypto';
import CipherNode from '@didcid/cipher/node';
import { copyJSON, compareOrdinals } from '@didcid/common/utils';
import { isValidCID, isValidDID, generateCID } from '@didcid/ipfs/utils';
import {
    InvalidParameterError,
    InvalidOperationError,
    QueueFullError
} from '@didcid/common/errors';
import { DataRange, IPFSClient } from '@didcid/ipfs/types';
import { EcdsaJwkPublic } from '@didcid/cipher/types';
import { base64url } from 'multiformats/bases/base64';
import {
    BatchMetadata,
    BlockId,
    BlockInfo,
    CheckDIDsOptions,
    GatekeeperDb,
    GatekeeperInterface,
    GatekeeperEvent,
    GatekeeperOptions,
    ImportEventsResult,
    Operation,
    OperationProof,
    DidCidDocument,
    ResolveDIDOptions,
    GetDIDOptions,
    ListEventsOptions,
    ListEventsResult,
    ListChangesOptions,
    ListChangesResult,
    ListHeadsOptions,
    ListHeadsResult,
    ListControlledAssetsOptions,
    ListControlledAssetsResult,
    CheckDIDsResult,
    ImportBatchResult,
    ProcessEventsResult,
    VerifyDbResult,
} from './types.js';
import SearchIndex from './search-index.js';
import EventIndex, { isExportable } from './event-index.js';
import ProgressLogger from './progress.js';

// A well-formed secp256k1 public key, matching the Rust port's
// public_jwk_to_sec1_bytes: `kty` EC, `crv` secp256k1, and `x`/`y` each 32
// bytes of base64url. TS `verifySig` reconstructs the key from `x` and ignores
// the rest, so without this an operation carrying a malformed `publicJwk` (no
// `kty`, no `crv`, a truncated coordinate) verified on TS while Rust refused it
// -- a fork found by the structural parity fuzzer (#1140).
// Unpadded base64url, as the specification gives for `proofValue` and as a JWK
// requires. The multiformats decoder drops trailing `=` before decoding, where
// the Rust port's decoder refuses it (#1663).
function decodeBase64url(value: string): Uint8Array {
    if (value.includes('=')) {
        throw new Error('padded base64url');
    }
    return base64url.baseDecode(value);
}

function isWellFormedSecp256k1Jwk(jwk: unknown): jwk is EcdsaJwkPublic {
    const key = jwk as { kty?: unknown, crv?: unknown, x?: unknown, y?: unknown };
    if (key?.kty !== 'EC' || key?.crv !== 'secp256k1') {
        return false;
    }
    for (const coordinate of [key.x, key.y]) {
        if (typeof coordinate !== 'string') {
            return false;
        }
        try {
            if (decodeBase64url(coordinate).length !== 32) {
                return false;
            }
        }
        catch {
            return false;
        }
    }
    return true;
}

const SECP256K1_ORDER = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');

// SubjectPublicKeyInfo for id-ecPublicKey / secp256k1, with a compressed point.
const SECP256K1_SPKI = Buffer.from('3036301006072a8648ce3d020106052b8104000a032200', 'hex');

// The signature a proofValue carries, as hex. One that cannot be read as a
// signature is an invalid operation, which is how the Rust port reports it, and
// not an internal fault: the two are classified differently on import. That
// includes 64 bytes whose r or s is zero or not below the curve order.
function proofSignatureHex(proofValue: unknown): string {
    try {
        const bytes = decodeBase64url(proofValue as string);

        if (bytes.length !== 64) {
            throw new Error('signature length');
        }

        const hex = Buffer.from(bytes).toString('hex');

        for (const scalar of [hex.slice(0, 64), hex.slice(64)]) {
            const value = BigInt(`0x${scalar}`);
            if (value === 0n || value >= SECP256K1_ORDER) {
                throw new Error('signature scalar');
            }
        }

        return hex;
    }
    catch {
        throw new InvalidOperationError('proof');
    }
}

// Whether `x` names a point on the curve, which a well-formed key's 32 bytes
// need not: the Rust port refuses such a key as `publicJwk`.
function isCurvePoint(compressed: Uint8Array): boolean {
    try {
        createPublicKey({ key: Buffer.concat([SECP256K1_SPKI, compressed]), format: 'der', type: 'spki' });
        return true;
    }
    catch {
        return false;
    }
}

// The secp256k1 suite Archon defines, documented in docs/scheme.md. Credentials
// and operations both carry it, and it is the label that says the proof
// configuration is inside the signature.
const ARCHON_SECP256K1_CRYPTOSUITE = 'archon-ecdsa-secp256k1-jcs-2026';
const LEGACY_PROOF_TYPE = 'EcdsaSecp256k1Signature2019';

const OPERATION_PROOF_PURPOSES = ['capabilityInvocation', 'authentication', 'assertionMethod'];
const ValidVersions = [1];
// The most heads one page of `listHeads`, or one `lookupHeads`, returns.
const MAX_HEADS = 10_000;
// The most DIDs that one request of resolveVersions may name.
const MAX_VERSIONS_DIDS = 100;
// The most DIDs one page of listControlledAssets returns, and its default.
const MAX_CONTROLLED_ASSETS = 1000;
const ValidTypes = ['agent', 'asset'];

// RFC 3339 proofs may contain :60, which Date does not parse. Match chrono's
// millisecond instant when comparing event times and historical cutoffs.
const LEAP_SECOND = /:60(?=[.Zz+-])/;

// JSON.stringify writes an object's integer keys first, in numeric order, and
// its other keys in the order they were added. Parsing canonical JSON adds
// keys in sorted order, so writing it again gives the same text unless some
// object has an integer key.
function hasIndexKey(value: unknown): boolean {
    if (Array.isArray(value)) return value.some(hasIndexKey);
    if (value === null || typeof value !== 'object') return false;
    for (const [key, member] of Object.entries(value)) {
        if (/^(0|[1-9][0-9]*)$/.test(key) || hasIndexKey(member)) return true;
    }
    return false;
}

// A time in whole seconds, as resolution reports it. Resolution walks every
// event of a history and replay resolves each history many times, so the
// result for each time string is kept.
const standardDatetimes = new Map<string, string>();
function generateStandardDatetime(time: any): string {
    const known = typeof time === 'string' ? standardDatetimes.get(time) : undefined;
    if (known !== undefined) return known;
    let standard: string;
    if (LEAP_SECOND.test(time)) {
        standard = generateStandardDatetime(time.replace(LEAP_SECOND, ':59')).replace(/:59Z$/, ':60Z');
    } else {
        // Remove milliseconds for standardization
        standard = new Date(time).toISOString().replace(/\.\d{3}Z$/, 'Z');
    }
    if (typeof time === 'string') {
        if (standardDatetimes.size >= 100_000) standardDatetimes.clear();
        standardDatetimes.set(time, standard);
    }
    return standard;
}
function timestampMillis(time: string): number {
    return Date.parse(time.replace(LEAP_SECOND, ':59')) + (LEAP_SECOND.test(time) ? 1000 : 0);
}

const MONTH_LENGTHS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

// Proleptic Gregorian, computed rather than taken from `Date`, whose two-digit
// year mapping turns year 0 into 1900.
function daysInMonth(year: number, month: number): number {
    if (month !== 2) {
        return MONTH_LENGTHS[month - 1];
    }

    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
}

// An IPFS read returns whatever is stored at a CID, and a gateway error document
// parses as JSON like anything else. The store answers before the network, so a
// non-operation that reaches it answers for that CID for good: values are
// checked on the way out of the store as well as into it.
function isOperation(value: unknown): value is Operation {
    const type = (value as Operation | null)?.type;
    return type === 'create' || type === 'update' || type === 'delete';
}

// A DID URL, whichever form it was written in. A proof names its key absolutely
// (`did:cid:...#key-1`) or relatively (`#key-1`), and a document may list it
// either way, so the two are compared as URLs rather than as strings.
function absoluteKeyId(ref: string | undefined, did: string | undefined): string | undefined {
    if (!ref) {
        return undefined;
    }

    return ref.startsWith('#') ? `${did ?? ''}${ref}` : ref;
}

function isOperationProofType(proof: { type?: string, cryptosuite?: string }): boolean {
    if (proof.type === LEGACY_PROOF_TYPE) {
        return true;
    }

    return proof.type === 'DataIntegrityProof' && proof.cryptosuite === ARCHON_SECP256K1_CRYPTOSUITE;
}

function isValidRegistryName(registry: unknown): registry is string {
    return typeof registry === 'string' &&
        registry.length > 0 &&
        registry.length <= 128 &&
        /^[A-Za-z0-9][A-Za-z0-9:_-]*$/.test(registry);
}

// Compare authorized siblings of one predecessor; negative means a wins.
// Expected-chain receipts already have validated ordinals and canonical opids.
// Same-operation receipt replacement is handled separately by the importer.
export function compareSuccessors(expectedRegistry: string | undefined,
    a: Pick<GatekeeperEvent, 'registry' | 'ordinal' | 'opid'>,
    b: Pick<GatekeeperEvent, 'registry' | 'ordinal' | 'opid'>): number {
    const chain = expectedRegistry !== undefined && !isUnanchoredRegistry(expectedRegistry);
    const aAnchored = chain && a.registry === expectedRegistry;
    const bAnchored = chain && b.registry === expectedRegistry;
    if (aAnchored !== bAnchored) return aAnchored ? -1 : 1;
    const ordinal = aAnchored ? compareOrdinals(a.ordinal!, b.ordinal!) : 0;
    return ordinal || (a.opid! < b.opid! ? -1 : a.opid! > b.opid! ? 1 : 0);
}

enum ImportStatus {
    ADDED = 'added',
    MERGED = 'merged',
    REJECTED = 'rejected',
    DEFERRED = 'deferred',
}

export default class Gatekeeper implements GatekeeperInterface {
    private db: GatekeeperDb;
    private eventsQueue: GatekeeperEvent[];
    private readonly eventsSeen: Record<string, boolean>;
    private verifiedDIDs: Record<string, boolean>;
    private isProcessingEvents: boolean;
    private ipfs: IPFSClient;
    private cipher: CipherNode;
    readonly didPrefix: string;
    private readonly maxOpBytes: number;
    private readonly maxQueueSize: number;
    private readonly pinRegistries: string[];
    supportedRegistries: string[];
    // Registries whose outbound queue reached maxQueueSize, until their
    // mediator next clears operations from it.
    private fullQueues = new Set<string>();
    // Counts the clears of each queue. An append marks its queue full only if
    // no clear finished since it began, since a size read before a clear is stale.
    private queueClears = new Map<string, number>();
    private didLocks = new Map<string, Promise<void>>();
    private searchIndex: SearchIndex;
    private eventIndex = new EventIndex(timestampMillis);
    // Used only by an isolated replay whose operation objects are immutable.
    private replayOperationIds?: WeakMap<object, string>;
    // Operations of that replay that are already normalized: those read from
    // the normalized candidate journal, and those normalized once in replay.
    private replayNormalized?: WeakSet<object>;

    constructor(options: GatekeeperOptions) {
        if (!options || !options.db) {
            throw new InvalidParameterError('missing options.db');
        }
        this.db = this.trackEventWrites(options.db);

        // Only used for unit testing
        // TBD replace console with a real logging package
        if (options.console) {
            // eslint-disable-next-line
            console = options.console;
        }

        this.eventsQueue = [];
        this.eventsSeen = {};
        this.verifiedDIDs = {};
        this.isProcessingEvents = false;
        this.ipfs = options.ipfs;
        this.cipher = new CipherNode();
        this.didPrefix = options.didPrefix || 'did:cid';
        this.maxOpBytes = options.maxOpBytes || 64 * 1024; // 64KB
        this.maxQueueSize = options.maxQueueSize || 10_000;

        // Only DIDs registered on supported registries will be created by this node
        this.supportedRegistries = options.registries || ['local', 'hyperswarm'];
        this.pinRegistries = options.registriesPin || [];

        for (const registry of this.supportedRegistries) {
            if (!isValidRegistryName(registry)) {
                throw new InvalidParameterError(`registry=${registry}`);
            }
        }
        for (const registry of this.pinRegistries) {
            if (!isValidRegistryName(registry)) {
                throw new InvalidParameterError(`registryPin=${registry}`);
            }
        }

        this.searchIndex = new SearchIndex();
    }

    // Service startup consumes the views made during recovery. Later calls scan
    // current histories instead of returning the old recovery counters.
    async initialize(): Promise<CheckDIDsResult> {
        const recovering = !this.historyReady;
        const status = await this.ensureHistoryReady();
        return recovering && status ? { ...status, eventsQueue: this.eventsQueue } : this.checkDIDsOnce();
    }

    async initSearchIndex(): Promise<void> {
        await this.ensureHistoryReady();
        const dids = await this.getDIDs() as string[];
        const progress = new ProgressLogger('search indexing', dids.length);
        // Counted in an object, since each chunk's reads are callbacks made in the loop.
        const done = { count: 0 };
        // Like status scans, bound concurrent reads without paying one network
        // round trip per DID. Each chunk observes completed history publication.
        for (let offset = 0; offset < dids.length; offset += 32) {
            await this.withHistoryLock(() => Promise.all(dids.slice(offset, offset + 32).map(async did => {
                try {
                    const doc = await this.resolveDIDAt(did);
                    this.searchIndex.store(did, doc);
                } catch {
                    // Skip DIDs that can't be resolved
                }
                progress.update(++done.count);
            })));
            if (offset + 32 < dids.length) await new Promise(resolve => setTimeout(resolve, 0));
        }
        console.log(`Search index initialized with ${this.searchIndex.size} DIDs`);
    }

    private async updateSearchIndex(did: string): Promise<void> {
        try {
            const doc = await this.resolveDIDAt(did);
            if (doc.didResolutionMetadata?.error) this.searchIndex.delete(did);
            else this.searchIndex.store(did, doc);
        } catch {
            // If DID can't be resolved, remove from index
            this.searchIndex.delete(did);
        }
    }

    // Every accepted-history write goes through the database, so the event index
    // follows those writes rather than each caller that makes one.
    private trackEventWrites(db: GatekeeperDb): GatekeeperDb {
        const index = this.eventIndex;
        // The head is computed only once the index is built: before that the
        // index ignores writes, and a replay's own index is never built.
        const head = async (operation: Operation) => (index.isBuilt ? this.generateCID(operation) : '');
        // Replay reads through this on every lookup, so wrap each method once,
        // and again only if the method itself is replaced (as test spies do).
        const methods = new Map<PropertyKey, { source: unknown; wrapped: unknown }>();
        const wrap = (target: GatekeeperDb, property: PropertyKey, value: (...args: any[]) => any) => {
            switch (property) {
            case 'addEvent':
                return async (did: string, event: GatekeeperEvent) => {
                    const result = await value.call(target, did, event);
                    index.add(did, event, await head(event.operation));
                    return result;
                };
            case 'setEvents':
                return async (did: string, events: GatekeeperEvent[]) => {
                    const result = await value.call(target, did, events);
                    index.set(did, events, events.length ? await head(events[events.length - 1].operation) : undefined);
                    return result;
                };
            case 'deleteEvents':
                return async (did: string) => {
                    const result = await value.call(target, did);
                    index.delete(did);
                    return result;
                };
            case 'resetDb':
                return async () => {
                    const result = await value.call(target);
                    index.clear();
                    return result;
                };
            default:
                return value.bind(target);
            }
        };
        return new Proxy(db, {
            get(target, property) {
                const value = Reflect.get(target, property);
                if (typeof value !== 'function') return value;
                const cached = methods.get(property);
                if (cached && cached.source === value) return cached.wrapped;
                const wrapped = wrap(target, property, value);
                methods.set(property, { source: value, wrapped });
                return wrapped;
            }
        });
    }

    private async withDidLock<T>(did: string, fn: () => Promise<T>): Promise<T> {
        const prev = this.didLocks.get(did) ?? Promise.resolve();
        let release: () => void = () => { };
        const gate = new Promise<void>(r => (release = r));

        this.didLocks.set(did, prev.then(() => gate, () => gate));

        try {
            await prev;
            return await fn();
        } finally {
            release();
            if (this.didLocks.get(did) === gate) {
                this.didLocks.delete(did);
            }
        }
    }

    // Garbage collection verifies every DID. It takes the history lock for one
    // DID at a time, so that a resolve or an import waits for one verification
    // and not for the whole pass.
    async verifyDb(options?: { chatty?: boolean }): Promise<VerifyDbResult> {
        await this.ensureHistoryReady();
        const chatty = options?.chatty ?? true;
        const dids = await this.withHistoryLock(() => this.getDIDsOnce()) as string[];
        const doomed: string[] = [];
        const total = dids.length;
        let n = 0;
        let verified = Object.keys(this.verifiedDIDs).length;

        if (chatty) {
            console.time('verifyDb');
        }

        for (const did of dids) {
            n += 1;

            if (this.verifiedDIDs[did]) {
                continue;
            }

            const { state, minutesLeft } = await this.withHistoryLock(() => this.verifyDIDOnce(did));

            if (state === 'invalid' || state === 'expired') {
                doomed.push(did);
            }
            else {
                verified += 1;
            }

            if (chatty) {
                if (state === 'valid') console.log(`verifying ${n}/${total} ${did} OK`);
                else if (state === 'expiring') console.log(`expiring ${n}/${total} ${did} in ${minutesLeft} minutes`);
                else console.log(`removing ${n}/${total} ${did} ${state}`);
            }
        }

        // Imports ran between the verifications above, so a DID found invalid
        // or expired is judged again here, in the same lock hold that removes it.
        const { expired, invalid } = await this.withHistoryLock(async () => {
            const removed: string[] = [];
            let expired = 0;
            let invalid = 0;

            for (const did of doomed) {
                const { state } = await this.verifyDIDOnce(did);

                if (state === 'invalid') invalid += 1;
                else if (state === 'expired') expired += 1;
                else {
                    verified += 1;
                    continue;
                }
                removed.push(did);
            }

            await this.removeDIDsOnce(removed);

            // Clear queue of permanently invalid events
            this.eventsQueue = [];

            return { expired, invalid };
        });

        if (chatty) {
            console.timeEnd('verifyDb');
        }

        return { total, verified, expired, invalid };
    }

    // Call with the history lock held.
    private async verifyDIDOnce(did: string): Promise<{ state: 'valid' | 'expiring' | 'expired' | 'invalid'; minutesLeft?: number }> {
        let validUntil;

        try {
            const doc = await this.resolveDIDAt(did, { verify: true });
            validUntil = doc.didDocumentRegistration?.validUntil;
        }
        catch (error) {
            return { state: 'invalid' };
        }

        if (!validUntil) {
            this.verifiedDIDs[did] = true;
            return { state: 'valid' };
        }

        const expires = new Date(validUntil);
        const now = new Date();

        if (expires < now) {
            return { state: 'expired' };
        }

        return { state: 'expiring', minutesLeft: Math.round((expires.getTime() - now.getTime()) / 60 / 1000) };
    }

    async checkDIDs(options?: CheckDIDsOptions): Promise<CheckDIDsResult> {
        await this.ensureHistoryReady();
        return this.checkDIDsOnce(options);
    }

    private async checkDIDsOnce(options?: CheckDIDsOptions, searchIndex?: SearchIndex): Promise<CheckDIDsResult> {
        const chatty = options?.chatty ?? false;
        let dids = options?.dids;

        if (!dids) {
            dids = await this.withHistoryLock(() => this.getDIDsOnce()) as string[];
        }

        const total = dids.length;
        const progress = new ProgressLogger(searchIndex ? 'startup search/status views' : 'DB status check', total);
        let n = 0;
        let agents = 0;
        let assets = 0;
        let confirmed = 0;
        let unconfirmed = 0;
        let ephemeral = 0;
        let invalid = 0;
        const byRegistry: Record<string, number> = {}
        const byVersion: Record<number, number> = {}

        // Each chunk sees fully published histories. Release the lock between
        // chunks so collecting aggregate metrics cannot block interactive reads
        // for an entire database scan. Counts may span complete publications.
        for (let offset = 0; offset < dids.length; offset += 32) {
            const chunk = dids.slice(offset, offset + 32);
            const docs = await this.withHistoryLock(() => Promise.all(chunk.map(async did => {
                try { return await this.resolveDIDAt(did); }
                catch { return undefined; }
            })));
            for (let index = 0; index < chunk.length; index++) {
                const did = chunk[index];
                n += 1;
                try {
                    const doc = docs[index];
                    if (!doc) continue;

                    if (doc.didResolutionMetadata?.error) {
                        invalid += 1;
                        if (chatty) {
                            console.log(`can't resolve ${n}/${total} ${did} ${doc.didResolutionMetadata.error}`);
                        }
                        continue;
                    }

                    searchIndex?.store(did, doc);

                    if (chatty) {
                        console.log(`resolved ${n}/${total} ${did} OK`);
                    }

                    if (doc.didDocumentRegistration?.type === 'agent') {
                        agents += 1;
                    }

                    if (doc.didDocumentRegistration?.type === 'asset') {
                        assets += 1;
                    }

                    if (doc.didDocumentMetadata?.confirmed) {
                        confirmed += 1;
                    }
                    else {
                        unconfirmed += 1;
                    }

                    if (doc.didDocumentRegistration?.validUntil) {
                        ephemeral += 1;
                    }

                    const registry = doc.didDocumentRegistration?.registry;
                    if (registry) {
                        byRegistry[registry] = (byRegistry[registry] || 0) + 1;
                    }

                    const version = doc.didDocumentMetadata?.versionSequence;
                    if (version != null) {
                        const versionNum = parseInt(version, 10);
                        if (!isNaN(versionNum)) {
                            byVersion[versionNum] = (byVersion[versionNum] || 0) + 1;
                        }
                    }
                }
                catch (error) {
                }
            }
            progress.update(n);
            if (offset + 32 < dids.length) await new Promise(resolve => setTimeout(resolve, 0));
        }

        const byType = { agents, assets, confirmed, unconfirmed, ephemeral, invalid };
        const eventsQueue = this.eventsQueue;
        return { total, byType, byRegistry, byVersion, eventsQueue };
    }

    async listRegistries(): Promise<string[]> {
        return this.supportedRegistries;
    }

    // For testing purposes
    async resetDb(): Promise<boolean> {
        return this.withHistoryLock(() => this.resetDbOnce());
    }

    private async resetDbOnce(): Promise<boolean> {
        await this.db.resetDb();
        this.candidatesReady = false;
        this.dependents.clear();
        this.historyReady = undefined;
        this.verifiedDIDs = {};
        this.searchIndex.clear();
        this.fullQueues.clear();
        // The store no longer holds anything to deduplicate against, so an
        // event seen before the reset must import again. The Rust port clears
        // these on reset; leaving them made a reset TypeScript node skip such
        // events as already processed.
        for (const key of Object.keys(this.eventsSeen)) {
            delete this.eventsSeen[key];
        }
        this.eventsQueue = [];
        return true;
    }

    async generateCID(operation: unknown, save: boolean = false): Promise<string> {
        const cache = !save && operation !== null && typeof operation === 'object'
            ? this.replayOperationIds : undefined;
        const cached = cache?.get(operation as object);
        if (cached) return cached;
        if (save) {
            return this.ipfs.addJSON(operation, { canonical: true });
        }

        const cid = await generateCID(operation, { canonical: true });
        cache?.set(operation as object, cid);
        return cid;
    }

    // Content retrieval only: no controller lookup, history import, or authorization claim.
    async getGenesis(did: string): Promise<DidCidDocument> {
        if (!isValidDID(did)) throw new InvalidParameterError('did');
        const cid = did.split(':').pop()!;
        const validGenesis = async (operation: Operation | null): Promise<boolean> =>
            !!operation && operation.type === 'create'
            && this.validRegistration(operation.registration)
            && (operation.registration?.type !== 'agent'
                || (isWellFormedSecp256k1Jwk(operation.publicJwk)
                    && operation.proof?.verificationMethod === '#key-1'))
            && await this.verifyEvent({ registry: 'local', time: operation.created!, ordinal: [0], operation })
            && await this.generateDID(operation) === did;

        let operation = copyJSON(await this.db.getOperation(cid)) as Operation | null;
        if (!await validGenesis(operation)) {
            operation = copyJSON(await this.ipfs.getJSON(cid)) as Operation | null;
            if (!await validGenesis(operation)) throw new InvalidOperationError('genesis');
        }
        return this.generateDoc(operation!, did);
    }

    async generateDID(operation: Operation): Promise<string> {
        const cid = await this.generateCID(operation);
        const prefix = operation.registration?.prefix || this.didPrefix;
        return `${prefix}:${cid}`;
    }

    // Direct submissions have no trusted chain position. Import and verified
    // replay pass an event to the shared authorization path instead.
    async verifyOperation(operation: Operation): Promise<boolean> {
        await this.ensureHistoryReady();
        return this.withHistoryLock(() => this.authorizeOperation(operation));
    }

    private async creationRegistration(did?: string) {
        return did ? (await this.db.getEvents(did))[0]?.operation.registration : undefined;
    }

    private async creationType(did?: string): Promise<string | undefined> {
        return (await this.creationRegistration(did))?.type;
    }

    // Registration is a whole component replacement; omitted fields are not merged.
    // A replacement cannot add expiry to a DID whose predecessor registration has none.
    private validRegistration(value: unknown, genesis?: Operation['registration'], previous?: Record<string, unknown>): boolean {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
        const registration = value as Record<string, unknown>;
        if (registration.version !== 1 ||
            !['agent', 'asset'].includes(registration.type as string) ||
            !isValidRegistryName(registration.registry)) return false;
        // Undefined optional members disappear on the JSON wire (including in local SDK calls).
        if (registration.validUntil !== undefined &&
            (typeof registration.validUntil !== 'string' || !this.verifyDateFormat(registration.validUntil))) return false;
        if (registration.validUntil !== undefined && previous && previous.validUntil === undefined) return false;
        return !genesis || (registration.version === genesis.version && registration.type === genesis.type &&
            registration.prefix === genesis.prefix);
    }

    // An update replaces whole components: it supplies at least one, and none
    // is null. An undefined member is an omitted one, as on the JSON wire.
    private validUpdateComponents(doc: unknown): boolean {
        if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return false;
        const { didDocument, didDocumentData, didDocumentRegistration } = doc as Record<string, unknown>;
        const supplied = [didDocument, didDocumentData, didDocumentRegistration].filter(value => value !== undefined);
        return supplied.length > 0 && !supplied.includes(null);
    }

    // `type` is the DID's creation type when the caller already has it.
    private async isSelfControlledAgent(doc: DidCidDocument, type?: string): Promise<boolean> {
        const id = doc.didDocument?.id;
        const controller = doc.didDocument?.controller;
        return (type ?? await this.creationType(id)) === 'agent' && !!id &&
            (controller === undefined || controller === id) && !doc.didDocumentMetadata?.deactivated;
    }

    // Validate the selected predecessor, independently of the signing authority.
    // Assets chain from their own document, even though an agent signs them.
    private async validatePredecessor(operation: Operation, previous: DidCidDocument): Promise<void> {
        const reference = operation.previd;
        const versionId = previous.didDocumentMetadata?.versionId;
        if (!versionId || typeof reference !== 'string' || !reference ||
            (reference !== versionId && await this.canonicalReference(reference) !== versionId)) {
            throw new InvalidOperationError('previd');
        }
    }

    // `known` is the registration of the DID's creation, when the caller has
    // already read the DID's events. Without it the events are read here, which
    // a verified resolution would otherwise repeat for every version.
    private async authorizeOperation(operation: Operation, previous?: DidCidDocument, event?: GatekeeperEvent,
        known?: Operation['registration']): Promise<boolean> {
        if (operation.type === 'create') {
            return this.authorizeCreateOperation(operation, event);
        }

        if (operation.type === 'update' || operation.type === 'delete') {
            const current = previous ?? await this.resolveDIDAt(operation.did);
            await this.validatePredecessor(operation, current);
            const genesis = known ?? await this.creationRegistration(operation.did);
            const type = genesis?.type;
            if (!this.verifyProofFormat(operation.proof)) throw new InvalidOperationError('proof');
            if (operation.type === 'update' && !this.validUpdateComponents(operation.doc)) return false;
            if (!type || current.didDocumentMetadata?.deactivated) return this.verifyUpdateOperation(operation, current);
            if (operation.doc?.didDocumentRegistration !== undefined &&
                !this.validRegistration(operation.doc.didDocumentRegistration, genesis,
                    current.didDocumentRegistration as Record<string, unknown> | undefined)) return false;
            const next = operation.doc?.didDocument ?? current.didDocument;
            if (!next || next.id !== operation.did) return false;
            const methods = next.verificationMethod;
            if (Array.isArray(methods)) {
                const ids = methods.map(method => typeof method?.id === 'string' ? absoluteKeyId(method.id, next.id) : undefined)
                    .filter(id => id !== undefined);
                if (new Set(ids).size !== ids.length) return false;
            }
            let authority: DidCidDocument;
            if (type === 'agent') {
                const ownType = known && current.didDocument?.id === operation.did ? known.type : undefined;
                if (!await this.isSelfControlledAgent(current, ownType) ||
                    (next.controller !== undefined && next.controller !== operation.did)) return false;
                authority = current;
            } else if (type === 'asset') {
                const controller = current.didDocument?.controller;
                if (!controller || !next.controller) return false;
                authority = await this.controllerForEvent(controller, operation, event);
                if (!authority.didDocumentRegistration) throw new InvalidOperationError('controller not found');
                if (!await this.isSelfControlledAgent(authority)) return false;
                if (next.controller !== controller) {
                    const owner = await this.controllerForEvent(next.controller, operation, event);
                    if (!owner.didDocumentRegistration) throw new InvalidOperationError('controller not found');
                    if (!await this.isSelfControlledAgent(owner)) return false;
                }
            } else {
                return false;
            }
            return this.verifyUpdateOperation(operation, authority);
        }

        return false;
    }

    private async authorizeCreateOperation(operation: Operation, event?: GatekeeperEvent): Promise<boolean> {
        const controller = operation?.registration?.type === 'asset' && operation.controller && this.verifyProofFormat(operation.proof)
            ? await this.controllerForEvent(operation.controller, operation, event)
            : undefined;
        if (controller?.didDocumentRegistration && !await this.isSelfControlledAgent(controller)) return false;
        const valid = await this.verifyCreateOperation(operation, controller);
        if (!valid || !this.validRegistration(operation.registration)) return false;
        if (operation.registration?.type === 'agent') return operation.controller === undefined;
        return !!controller && await this.isSelfControlledAgent(controller);
    }

    // The controller document that authorizes an operation on an asset.
    //
    // By default the controller is resolved at `proof.created`, which keeps a
    // signature valid at the historical time it was made. But `proof.created`
    // is the signer's own claim: a key rotated out of the controller can name
    // a `created` from before the rotation and be authorized by the document
    // that still listed it (#1131). Once a chain has committed the operation it
    // has a position the signer did not choose -- the anchoring block -- and the
    // controller is resolved there instead. Only when the controller's own
    // rotation history is on a chain, though: a hyperswarm controller has no
    // independent chain position. Its events use operation proof time; the
    // historical proof-time fallback still applies (#1134).
    //
    // Within a block every event shares the block's time, so time cannot order
    // a rotation against an operation the chain committed earlier in the same
    // block; the ordinal can, but only among events on the same registry --
    // ordinals are registry-local, and a controller that migrated registries
    // carries events from both. So the cutoff is the ordinal for the
    // controller's events on the operation's registry and the block time for
    // any other.
    private async controllerForEvent(controllerDid: string, operation: Operation, event?: GatekeeperEvent): Promise<DidCidDocument> {
        if (event && !isUnanchoredRegistry(event.registry) && hasChainMetadata(event.ordinal, event.registration)) {
            const cutoff = event.ordinal ? { registry: event.registry, ordinal: event.ordinal } : undefined;
            const doc = await this.resolveDIDAt(controllerDid, { confirm: true, versionTime: event.time, versionOrdinal: cutoff, shared: true });

            if (await this.isAnchored(controllerDid, doc.didDocumentRegistration?.registry)) {
                return doc;
            }
        }

        return this.resolveDIDAt(controllerDid, { confirm: true, versionTime: operation.proof!.created, shared: true });
    }

    // Whether stored confirming events carry chain positions. This does not
    // establish that controller history is complete through a cutoff (#1150).
    // Local/hyperswarm histories, unanchored registries, and migrations with
    // no chain event yet retain the historical proof-time fallback.
    private async isAnchored(did: string, registry?: string): Promise<boolean> {
        if (!registry || isUnanchoredRegistry(registry)) {
            return false;
        }

        const events = await this.db.getEvents(did);
        return hasAnchoredPrefix(events);
    }

    // What the proof signs, which its own type decides.
    //
    // The legacy type signs the operation alone, leaving every member of the
    // proof outside the signature -- `created` selects the controller document
    // version that authorizes an asset operation, so a third party could move
    // it (#1087). The Archon suite signs the proof configuration alongside the
    // operation, concatenating the two digests and hashing once more because
    // ECDSA signs a 32-byte digest where Ed25519 takes the message.
    private operationSigningBytes(operation: Operation): string | Uint8Array {
        const unsecured = copyJSON(operation);
        delete unsecured.proof;

        const proof = operation.proof!;

        if (proof.type === LEGACY_PROOF_TYPE) {
            return this.cipher.canonicalizeJSON(unsecured);
        }

        const { proofValue, ...config } = proof;
        void proofValue;
        const digests = this.cipher.hashJSON(config) + this.cipher.hashJSON(unsecured);

        return Uint8Array.from(Buffer.from(digests, 'hex'));
    }

    // The key the proof names, which is not always the first one. Rotation
    // replaces the identity key in place, so index 0 has been right for every
    // operation anchored so far -- but a DID that publishes a second key could
    // not sign with it, and a purpose can only be enforced against a key that
    // was looked up (#1130).
    private operationKey(doc: DidCidDocument, proof: OperationProof): EcdsaJwkPublic | undefined {
        const methods = doc.didDocument?.verificationMethod ?? [];
        const target = absoluteKeyId(proof.verificationMethod, doc.didDocument?.id);
        const method = methods.find(
            candidate => absoluteKeyId(candidate.id, doc.didDocument?.id) === target);

        // Undefined rather than a throw: an operation naming a key the document
        // does not list has not verified, and `InvalidOperationError` means
        // something else on the import path -- importEvent defers on it, so a
        // throw here would leave such an operation retried forever instead of
        // refused.
        if (!method?.publicKeyJwk) {
            return undefined;
        }

        const publicJwk = method.publicKeyJwk;

        if (!isWellFormedSecp256k1Jwk(publicJwk)) {
            throw new InvalidOperationError('verification key is not a secp256k1 key');
        }

        return publicJwk as EcdsaJwkPublic;
    }

    verifyDIDFormat(did: string): boolean {
        return did.startsWith('did:');
    }

    // RFC 3339, which is what the operation schema specifies and what the Rust
    // port's chrono parser accepts. `Date` alone accepts far more -- a bare
    // `2026-09-11`, `Sep 11 2026`, even `2026` -- so the two ports admitted
    // different operations and held different histories for the same DID.
    // tests/gatekeeper/timestamp-vectors.json pins the grammar both implement,
    // including the corners chrono allows: a space separator, lowercase `t`
    // and `z`, and a leap second.
    verifyDateFormat(time?: string): boolean {
        if (!time) {
            return false;
        }

        const match = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|[+-](\d{2}):(\d{2}))$/.exec(time);

        if (!match) {
            return false;
        }

        const [, year, month, day, hour, minute, second, offsetHour, offsetMinute] = match.map(Number);

        if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
            return false;
        }

        // 60 seconds is a leap second, which chrono accepts.
        if (hour > 23 || minute > 59 || second > 60) {
            return false;
        }

        return !(offsetHour > 23 || offsetMinute > 59);
    }

    verifyHashFormat(hash: string): boolean {
        // Check if hash is a hexadecimal string of length 64
        const hex64Regex = /^[a-f0-9]{64}$/i;
        return hex64Regex.test(hash);
    }

    verifyProofFormat(proof?: OperationProof): boolean {
        if (!proof) {
            return false;
        }

        // Two accepted labels. The legacy one is permanent -- every operation
        // ever anchored was signed under it -- and says the payload is the
        // document alone. The Data Integrity one says the proof configuration
        // is signed with it, which is what binds `created` and `proofPurpose`.
        if (!isOperationProofType(proof)) {
            return false;
        }

        if (!this.verifyDateFormat(proof.created)) {
            return false;
        }

        // An operation exercises control over a DID document, which is what
        // `capabilityInvocation` names and what a node emits. The other two are
        // what this accepted before, and refusing either would reject an
        // operation already anchored -- which each node replays on restart.
        if (!proof.proofPurpose || !OPERATION_PROOF_PURPOSES.includes(proof.proofPurpose)) {
            return false;
        }

        // Validate verificationMethod format: did:...#key-N or #key-N (relative reference for create ops)
        if (!proof.verificationMethod || !proof.verificationMethod.includes('#')) {
            return false;
        }

        const [did] = proof.verificationMethod.split('#');
        // Empty string is valid (relative reference like #key-1), otherwise must be valid DID
        if (did !== '' && !this.verifyDIDFormat(did)) {
            return false;
        }

        return !!(proof.proofValue && typeof proof.proofValue === 'string');
    }

    // Proof verification uses explicit authority and never reads controller history.
    async verifyCreateOperation(operation: Operation, controllerDoc?: DidCidDocument): Promise<boolean> {
        if (!operation) {
            throw new InvalidOperationError('missing');
        }

        if (JSON.stringify(operation).length > this.maxOpBytes) {
            throw new InvalidOperationError('size');
        }

        if (operation.type !== "create") {
            throw new InvalidOperationError(`type=${operation.type}`);
        }

        if (!this.verifyDateFormat(operation.created)) {
            throw new InvalidOperationError(`created=${operation.created}`);
        }

        if (!operation.registration) {
            throw new InvalidOperationError('registration');
        }

        if (!ValidVersions.includes(operation.registration.version)) {
            throw new InvalidOperationError(`registration.version=${operation.registration.version}`);
        }

        if (!ValidTypes.includes(operation.registration.type)) {
            throw new InvalidOperationError(`registration.type=${operation.registration.type}`);
        }

        if (!isValidRegistryName(operation.registration.registry)) {
            throw new InvalidOperationError(`registration.registry=${operation.registration.registry}`);
        }

        if (!this.verifyProofFormat(operation.proof)) {
            throw new InvalidOperationError('proof');
        }

        // For agent create operations, verificationMethod must be relative #key-1 (no DID exists yet)
        if (operation.registration.type === 'agent' && operation.proof!.verificationMethod !== '#key-1') {
            throw new InvalidOperationError('proof.verificationMethod must be #key-1 for agent create');
        }

        // Every string reaches the parser, the empty one included. A truthiness
        // guard would wave `""` through, where the Rust port reads the member
        // with `as_str()` and rejects it.
        if (typeof operation.registration.validUntil === 'string' && !this.verifyDateFormat(operation.registration.validUntil)) {
            throw new InvalidOperationError(`registration.validUntil=${operation.registration.validUntil}`);
        }

        if (operation.registration.type === 'agent') {
            if (!isWellFormedSecp256k1Jwk(operation.publicJwk)) {
                throw new InvalidOperationError('publicJwk');
            }

            const message = this.operationSigningBytes(operation);
            return this.verifySignature(message, operation.proof!.proofValue, operation.publicJwk);
        }

        if (operation.registration.type === 'asset') {
            // Extract controller DID from verificationMethod
            const [controllerDid] = operation.proof!.verificationMethod.split('#');
            if (operation.controller !== controllerDid) {
                throw new InvalidOperationError('signer is not controller');
            }

            const doc = controllerDoc ?? {};

            if (doc.didDocumentRegistration && doc.didDocumentRegistration.registry === 'local' && operation.registration.registry !== 'local') {
                throw new InvalidOperationError(`non-local registry=${operation.registration.registry}`);
            }

            const message = this.operationSigningBytes(operation);

            // Absent means the controller has not been imported yet, which the
            // import state machine defers on. An empty array is a document
            // with no keys, which is a refusal rather than a reason to wait.
            if (!doc.didDocument?.verificationMethod) {
                throw new InvalidOperationError('didDocument missing verificationMethod');
            }

            const publicJwk = this.operationKey(doc, operation.proof!);

            if (!publicJwk) {
                return false;
            }

            return this.verifySignature(message, operation.proof!.proofValue, publicJwk);
        }

        throw new InvalidOperationError(`registration.type=${operation.registration.type}`);
    }

    async verifyUpdateOperation(operation: Operation, doc: DidCidDocument): Promise<boolean> {
        if (JSON.stringify(operation).length > this.maxOpBytes) {
            throw new InvalidOperationError('size');
        }

        if (!this.verifyProofFormat(operation.proof)) {
            throw new InvalidOperationError('proof');
        }

        if (!doc?.didDocument) {
            throw new InvalidOperationError('doc.didDocument');
        }

        if (doc.didDocumentMetadata?.deactivated) {
            throw new InvalidOperationError('DID deactivated');
        }

        if (!doc.didDocument.verificationMethod) {
            throw new InvalidOperationError('doc.didDocument.verificationMethod');
        }

        const proof = operation.proof!;
        const message = this.operationSigningBytes(operation);

        const publicJwk = this.operationKey(doc, proof);

        if (!publicJwk) {
            return false;
        }

        return this.verifySignature(message, proof.proofValue, publicJwk);
    }

    // A signature and key that can be read but do not verify are a failed
    // verification. A signature or key that cannot be used at all is an
    // invalid operation, as the Rust port reports it. The key is examined only
    // after a failure, since one that verified is on the curve.
    private async verifySignature(message: string | Uint8Array, proofValue: unknown, publicJwk: EcdsaJwkPublic): Promise<boolean> {
        const signatureHex = proofSignatureHex(proofValue);

        if (await this.cipher.verifyMessage(message, signatureHex, publicJwk)) {
            return true;
        }

        if (!isCurvePoint(this.cipher.convertJwkToCompressedBytes(publicJwk))) {
            throw new InvalidOperationError('publicJwk');
        }

        return false;
    }

    async queueOperation(registry: string, operation: Operation, options: { skipPin?: boolean } = {}) {
        // Don't distribute local DIDs
        if (registry === 'local') {
            return;
        }

        // Always distribute on hyperswarm
        await this.db.queueOperation('hyperswarm', operation);

        // Pinning is an auxiliary storage queue. When enabled, it receives a
        // copy of allowlisted non-local operations without changing their registry.
        const clears = (queue: string) => this.queueClears.get(queue) ?? 0;

        // A full pin queue only stops the copies.
        if (!options.skipPin &&
            this.supportedRegistries.includes(PIN_QUEUE) &&
            this.pinRegistries.includes(registry) &&
            registry !== PIN_QUEUE &&
            !this.fullQueues.has(PIN_QUEUE)) {
            const before = clears(PIN_QUEUE);
            const queueSize = await this.db.queueOperation(PIN_QUEUE, operation);

            if (queueSize >= this.maxQueueSize && clears(PIN_QUEUE) === before) {
                this.fullQueues.add(PIN_QUEUE);
            }
        }

        // Distribute on specified registry. A full pin queue is skipped here
        // too: an operation on the pin registry is still accepted and gossiped.
        if (registry !== 'hyperswarm' && !(registry === PIN_QUEUE && this.fullQueues.has(PIN_QUEUE))) {
            const before = clears(registry);
            const queueSize = await this.db.queueOperation(registry, operation);

            if (queueSize >= this.maxQueueSize && clears(registry) === before) {
                this.fullQueues.add(registry);
            }
        }
    }

    // The queue limit bounds what waits for a mediator that has stopped
    // clearing its queue. It refuses operations that would go on the queue,
    // before anything is written, and leaves the registry listed as supported.
    // A full pin queue refuses nothing: the chain mediators create their batch
    // assets on pin whenever it is listed, and refusing them would stop anchoring.
    private requireQueueRoom(registry: string): void {
        if (registry !== PIN_QUEUE && this.fullQueues.has(registry)) {
            throw new QueueFullError(registry, this.maxQueueSize);
        }
    }

    async createDID(operation: Operation): Promise<string> {
        await this.ensureHistoryReady();
        return this.withHistoryLock(async () => {
            const did = await this.createDIDOnce(operation);
            delete this.verifiedDIDs[did];
            await this.reconcileHistory(did);
            return did;
        });
    }

    private async createDIDOnce(operation: Operation): Promise<string> {
        const valid = await this.authorizeCreateOperation(operation);
        if (!valid) {
            throw new InvalidOperationError('proof')
        }

        const registry = operation.registration!.registry;

        // Reject operations with unsupported registries
        if (!registry || !this.supportedRegistries.includes(registry)) {
            throw new InvalidOperationError(`registry ${registry} not supported`);
        }

        this.requireQueueRoom(registry);

        const did = await this.generateDID(operation);

        return this.withDidLock(did, async () => {
            const ops = await this.db.getEvents(did);

            // Check to see if we already have this DID in the db
            if (ops.length > 0) {
                return did;
            }

            const opid = await this.generateCID(operation, true);
            const event: GatekeeperEvent = {
                registry: 'local',
                time: operation.created!,
                ordinal: [0],
                operation,
                opid,
                did
            };
            await this.retainCandidates(did, [event]);
            await this.db.addEvent(did, event);

            await this.queueOperation(registry, operation, {
                skipPin: Boolean(operation.registration?.validUntil)
            });
            await this.updateSearchIndex(did);
            return did;
        });
    }

    async generateDoc(anchor: Operation, defaultDID?: string): Promise<DidCidDocument> {
        let doc: DidCidDocument = {};
        try {
            if (!anchor?.registration) {
                return {};
            }

            if (!ValidVersions.includes(anchor.registration.version)) {
                return {};
            }

            if (!ValidTypes.includes(anchor.registration.type)) {
                return {};
            }

            if (!isValidRegistryName(anchor.registration.registry)) {
                return {};
            }

            const did = defaultDID ?? await this.generateDID(anchor);

            if (anchor.registration.type === 'agent') {
                // TBD support different key types?
                doc = {
                    "didDocument": {
                        "@context": ["https://www.w3.org/ns/did/v1"],
                        "id": did,
                        "verificationMethod": [
                            {
                                "id": "#key-1",
                                "controller": did,
                                "type": "EcdsaSecp256k1VerificationKey2019",
                                "publicKeyJwk": anchor.publicJwk,
                            }
                        ],
                        "authentication": [
                            "#key-1"
                        ],
                        "assertionMethod": [
                            "#key-1"
                        ],
                        // Operations claim capabilityInvocation, and a proof
                        // purpose the document does not grant is a safeguard
                        // nothing can check. This is the same key: an agent
                        // signs its own operations with it.
                        "capabilityInvocation": [
                            "#key-1"
                        ],
                    },
                    "didDocumentMetadata": {
                        "created": anchor.created,
                    },
                    "didDocumentData": {},
                    "didDocumentRegistration": anchor.registration,
                };
            }

            if (anchor.registration.type === 'asset') {
                doc = {
                    "didDocument": {
                        "@context": ["https://www.w3.org/ns/did/v1"],
                        "id": did,
                        "controller": anchor.controller,
                    },
                    "didDocumentMetadata": {
                        "created": anchor.created,
                    },
                    "didDocumentData": anchor.data,
                    "didDocumentRegistration": anchor.registration,
                };
            }

            if (doc.didDocumentMetadata && anchor.registration.prefix) {
                doc.didDocumentMetadata.canonicalId = did;
            }
        }
        catch (error) {
            // console.error(error);
        }

        return doc;
    }

    async resolveDID(
        did?: string,
        options?: ResolveDIDOptions
    ): Promise<DidCidDocument> {
        await this.ensureHistoryReady();
        // An option that cannot be used is an error, not a request for the
        // latest version. A DID that is itself invalid is reported first.
        if (did && isValidDID(did) && !this.validVersionOptions(options)) {
            return {
                didResolutionMetadata: {
                    error: "invalidOptions"
                },
                didDocument: {},
                didDocumentMetadata: {}
            };
        }
        // `shared` and `versionOrdinal` are for internal resolution only. A
        // caller always receives its own copy, since a change to a shared
        // object would change a stored operation, and cannot ask for a chain
        // position.
        const internal = { shared: false, versionOrdinal: undefined };
        const doc = await this.withHistoryLock(() => this.resolveDIDAt(did, { ...options, ...internal }));
        // A versionSequence names one version. When the history this resolution
        // walks does not reach it -- it is past the end, past the confirmed
        // prefix, or outside a versionTime given with it -- there is no such
        // version to return, and an earlier one is not an answer.
        if (options?.versionSequence !== undefined && !doc.didResolutionMetadata?.error &&
            doc.didDocumentMetadata?.versionSequence !== String(options.versionSequence)) {
            return {
                didResolutionMetadata: {
                    error: "notFound"
                },
                didDocument: {},
                didDocumentMetadata: {}
            };
        }
        return doc;
    }

    // Every version of each DID, oldest first, each as resolution returns it
    // when asked for that versionSequence. A DID this node cannot resolve has
    // none. A request may list at most MAX_VERSIONS_DIDS DIDs, each once.
    async resolveVersions(dids: string[]): Promise<DidCidDocument[][]> {
        if (
            !Array.isArray(dids)
            || dids.length > MAX_VERSIONS_DIDS
            || dids.some(did => typeof did !== 'string')
            || new Set(dids).size !== dids.length
        ) {
            throw new InvalidParameterError('dids');
        }

        const all: DidCidDocument[][] = [];

        for (const did of dids) {
            if (all.length > 0) {
                // Each DID can take a whole history to resolve, so other work
                // runs between two of them.
                await new Promise(resolve => setTimeout(resolve, 0));
            }
            // Readiness is checked for each DID, as resolveDID checks it,
            // because a failed import or rewind between two DIDs clears it.
            await this.ensureHistoryReady();
            // The lock is held for one DID at a time, so that the versions of
            // a DID are of one history without holding off other readers and
            // imports for the whole request.
            all.push(isValidDID(did) ? await this.withHistoryLock(() => this.versionsOf(did)) : []);
        }

        return all;
    }

    private async versionsOf(did: string): Promise<DidCidDocument[]> {
        const versions: DidCidDocument[] = [];
        // One read of the history serves every version of the DID.
        const history = await this.db.getEvents(did);

        for (let sequence = 1; sequence <= history.length; sequence++) {
            // A failure here is not the end of the history. It is thrown,
            // so that a reader is never handed part of one as the whole.
            const doc = await this.resolveDIDAt(did, { versionSequence: sequence }, history);

            if (doc.didResolutionMetadata?.error || doc.didDocumentMetadata?.versionSequence !== String(sequence)) {
                throw new Error(`version ${sequence} of ${did} did not resolve`);
            }

            // When it was read is not part of what the version is.
            delete doc.didResolutionMetadata;
            versions.push(doc);
        }

        return versions;
    }

    // The version that a version ID names, as resolveDID returns it for the DID
    // the operation targets with that versionId. The stored operation only names
    // a DID: the operation store also holds operations that the DID's history
    // did not accept, and resolution is what checks that the version is in it.
    // A value that is not a CID, or that names no stored operation, is notFound,
    // as resolveDID answers a versionId that names no operation in the history.
    async resolveVersionId(versionId: string): Promise<DidCidDocument> {
        const notFound: DidCidDocument = {
            didResolutionMetadata: {
                error: "notFound"
            },
            didDocument: {},
            didDocumentMetadata: {}
        };

        if (typeof versionId !== 'string' || !isValidCID(versionId)) {
            return notFound;
        }

        await this.ensureHistoryReady();
        const operation = await this.db.getOperation(versionId);
        const did = operation && typeof operation === 'object'
            ? await this.eventTarget({ operation } as GatekeeperEvent)
            : undefined;

        if (!did || !isValidDID(did)) {
            return notFound;
        }

        return this.resolveDID(did, { versionId });
    }

    // A versionTime is a date-time in the form every other timestamp here takes,
    // and a versionSequence is a positive integer.
    private validVersionOptions(options?: ResolveDIDOptions): boolean {
        const { versionTime, versionSequence } = options ?? {};
        if (versionTime !== undefined && (typeof versionTime !== 'string' || !this.verifyDateFormat(versionTime))) {
            return false;
        }
        return versionSequence === undefined || (Number.isSafeInteger(versionSequence) && versionSequence >= 1);
    }

    // The resolver behind resolveDID, with one cutoff the public options do
    // not offer: a chain position. For events on the cutoff's registry only
    // those the chain committed strictly before its ordinal are applied, which
    // orders within a block where versionTime cannot -- every event in a block
    // shares the block's time -- and survives a later block carrying an earlier
    // timestamp. Events on any other registry fall back to versionTime, since
    // ordinals do not compare across registries. It exists for event authorization,
    // and is not a resolution mode a caller can ask for: ordinals are
    // registry-internal, and the resolution surface is time- and
    // sequence-based.
    private async resolveDIDAt(
        did?: string,
        // `shared` is for callers that only read the document, such as
        // authorization: it may share objects with stored operations.
        options?: ResolveDIDOptions & { versionOrdinal?: { registry: string, ordinal: number[] }, shared?: boolean },
        // The DID's accepted history, when the caller has read it already.
        history?: GatekeeperEvent[]
    ): Promise<DidCidDocument> {
        const { versionTime, versionSequence, versionId: requestedId, versionOrdinal, confirm = false, verify = false, shared = false } = options || {};

        if (!did || !isValidDID(did)) {
            return {
                didResolutionMetadata: {
                    error: "invalidDid"
                },
                didDocument: {},
                didDocumentMetadata: {}
            };
        }

        // DID Resolution makes versionId and versionTime mutually exclusive; a
        // sequence is a third selector for the same thing, so it is excluded too.
        if (requestedId !== undefined &&
            (typeof requestedId !== 'string' || !requestedId || versionTime !== undefined || versionSequence !== undefined)) {
            return {
                didResolutionMetadata: {
                    error: "invalidOptions"
                },
                didDocument: {},
                didDocumentMetadata: {}
            };
        }

        const events = history ?? await this.db.getEvents(did);

        if (events.length === 0) {
            return {
                didResolutionMetadata: {
                    error: "notFound"
                },
                didDocument: {},
                didDocumentMetadata: {}
            };
        }

        const anchor = events[0];
        // The creation's registration, as authorization would read it from the
        // database. A history passed in may not be the stored one.
        const genesis = history ? undefined : anchor.operation.registration;
        let doc = await this.generateDoc(anchor.operation, did);
        // An asset created without data resolves with empty data, as an agent
        // does; data given as null stays null. The genesis document
        // (getGenesis) keeps the operation's omission.
        if (doc.didDocumentData === undefined) {
            doc.didDocumentData = {};
        }
        // A retrieval alias names the same operation as its canonical CID, as for previd.
        const targetId = requestedId === undefined ? undefined : await this.canonicalReference(requestedId);
        let targetFound = false;

        if (versionTime && doc.didDocumentRegistration?.created && new Date(doc.didDocumentRegistration.created) > new Date(versionTime)) {
            // TBD What to return if DID was created after specified time?
        }

        const created = generateStandardDatetime(doc.didDocumentMetadata?.created);
        const canonicalId = doc.didDocumentMetadata?.canonicalId;
        let versionNum = 1; // initial version is version 1 by definition
        let confirmed = true; // create event is always confirmed by definition

        const metadataFor = async (event: GatekeeperEvent, registry?: string) => {
            const { operation, registration: blockchain } = event;
            const versionId = await this.generateCID(operation);
            let timestamp;

            if (registry) {
                let lowerBound;
                let upperBound;

                if (operation.blockid) {
                    const lowerBlock = await this.db.getBlock(registry, operation.blockid);

                    if (lowerBlock) {
                        lowerBound = {
                            time: lowerBlock.time,
                            timeISO: new Date(lowerBlock.time * 1000).toISOString(),
                            blockid: lowerBlock.hash,
                            height: lowerBlock.height,
                        };
                    }
                }

                // The block that anchored the operation is one of the chain its
                // receipt is on. A receipt on another registry than the version's
                // has a height that means nothing here.
                if (blockchain && event.registry === registry) {
                    const upperBlock = await this.db.getBlock(registry, blockchain.height);

                    if (upperBlock) {
                        upperBound = {
                            time: upperBlock.time,
                            timeISO: new Date(upperBlock.time * 1000).toISOString(),
                            blockid: upperBlock.hash,
                            height: upperBlock.height,
                            txid: blockchain.txid,
                            txidx: blockchain.index,
                            batchid: blockchain.batch,
                            opidx: blockchain.opidx,
                        };
                    }
                }

                if (lowerBound || upperBound) {
                    timestamp = {
                        chain: registry,
                        opid: versionId,
                        lowerBound,
                        upperBound,
                    };
                }
            }

            return { versionId, timestamp };
        };
        let selected: { event: GatekeeperEvent; registry?: string } | undefined;

        for (const { event, expectedRegistry: projectionRegistry, confirmed: eventConfirmed } of historyEntries(events)) {
            const { time, ordinal, operation, registry } = event;
            const updated = generateStandardDatetime(time);
            // Verification needs each predecessor's metadata. Ordinary resolution
            // needs the CID and block bounds only for the version it returns.
            const { versionId, timestamp } = verify ? await metadataFor(event, projectionRegistry) : {};
            const reachesTarget = async () => targetId !== undefined &&
                (versionId ?? await this.generateCID(operation)) === targetId;

            if (operation.type === 'create') {
                if (verify) {
                    const valid = await this.authorizeOperation(operation, undefined, event);

                    if (!valid) {
                        throw new InvalidOperationError('proof');
                    }
                }

                doc.didDocumentMetadata = {
                    created,
                    canonicalId,
                    versionId,
                    versionSequence: versionNum.toString(),
                    confirmed,
                    timestamp,
                };
                selected = { event, registry: projectionRegistry };
                if (await reachesTarget()) {
                    targetFound = true;
                    break;
                }
                continue;
            }

            if (versionOrdinal && registry === versionOrdinal.registry) {
                if (ordinal && compareOrdinals(ordinal, versionOrdinal.ordinal) >= 0) {
                    break;
                }
            }
            else if (versionTime && timestampMillis(time) > timestampMillis(versionTime)) {
                break;
            }

            if (versionSequence && versionNum === versionSequence) {
                break;
            }

            confirmed = eventConfirmed;

            if (confirm && !confirmed) {
                break;
            }

            if (verify) {
                const valid = await this.authorizeOperation(operation, doc, event, genesis);

                if (!valid) {
                    throw new InvalidOperationError('proof');
                }
            }

            if (operation.type === 'update') {
                versionNum += 1;

                applyComponents(doc, operation, did);

                doc.didDocumentMetadata = {
                    created,
                    updated,
                    canonicalId,
                    versionId,
                    versionSequence: versionNum.toString(),
                    confirmed,
                    timestamp,
                };
                selected = { event, registry: projectionRegistry };
                if (await reachesTarget()) {
                    targetFound = true;
                    break;
                }
                continue;
            }

            if (operation.type === 'delete') {
                versionNum += 1;

                applyComponents(doc, operation, did);
                doc.didDocumentMetadata = {
                    deactivated: true,
                    created,
                    deleted: updated,
                    canonicalId,
                    versionId,
                    versionSequence: versionNum.toString(),
                    confirmed,
                    timestamp,
                };
                selected = { event, registry: projectionRegistry };
                if (await reachesTarget()) {
                    targetFound = true;
                    break;
                }
            }
        }

        // The requested operation is not in the accepted history this resolution
        // walked: unknown, displaced by a preferred sibling, or (with confirm)
        // not yet confirmed.
        if (targetId !== undefined && !targetFound) {
            return {
                didResolutionMetadata: {
                    error: "notFound"
                },
                didDocument: {},
                didDocumentMetadata: {}
            };
        }

        if (!verify && selected && doc.didDocumentMetadata) {
            Object.assign(doc.didDocumentMetadata, await metadataFor(selected.event, selected.registry));
        }

        doc.didResolutionMetadata = {
            // We'll deliberately use millisecond precision here to avoid intermittent unit test failures
            retrieved: new Date().toISOString(),
        };

        // Detach before removing deprecated fields: replay reads share immutable
        // operation payloads, and resolution must never alter signed bytes.
        if (shared) {
            doc = { ...doc };
            if (doc.didDocumentRegistration) doc.didDocumentRegistration = { ...doc.didDocumentRegistration };
        } else {
            doc = copyJSON(doc);
        }
        // Remove deprecated fields
        delete (doc as any)['@context'];

        if (doc.didDocumentRegistration) {
            delete doc.didDocumentRegistration.opid // Replaced by didDocumentMetadata.versionId
            delete doc.didDocumentRegistration.registration // Replaced by didDocumentMetadata.timestamp
        }

        return doc;
    }

    async updateDID(operation: Operation): Promise<boolean> {
        await this.ensureHistoryReady();
        return this.withHistoryLock(async () => {
            const updated = await this.updateDIDOnce(operation);
            if (updated) {
                delete this.verifiedDIDs[operation.did!];
                await this.reconcileHistory(operation.did!);
            }
            return updated;
        });
    }

    private async updateDIDOnce(operation: Operation): Promise<boolean> {
        if (!operation.did) {
            throw new InvalidOperationError('missing operation.did')
        }

        const doc = await this.resolveDIDAt(operation.did);
        const updateValid = await this.authorizeOperation(operation, doc);

        if (!updateValid) {
            return false;
        }

        const registry = doc.didDocumentRegistration?.registry;

        // Reject operations with unsupported registries
        if (!registry || !this.supportedRegistries.includes(registry)) {
            throw new InvalidOperationError(`registry ${registry} not supported`);
        }

        const newRegistry = operation.doc?.didDocumentRegistration?.registry;

        if (newRegistry && newRegistry !== registry && !this.supportedRegistries.includes(newRegistry)) {
            throw new InvalidOperationError(`registry ${newRegistry} not supported`);
        }

        // The update goes on the queue of the registry it is confirmed on.
        this.requireQueueRoom(registry);

        return this.withDidLock(operation.did, async () => {
            const opid = await this.generateCID(operation, true);
            const event: GatekeeperEvent = {
                registry: 'local',
                time: operation.proof?.created || '',
                ordinal: [0],
                operation,
                opid,
                did: operation.did
            };
            await this.retainCandidates(operation.did!, [event]);
            await this.db.addEvent(operation.did!, event);

            await this.queueOperation(registry, operation, {
                skipPin: Boolean(doc.didDocumentRegistration?.validUntil)
            });
            await this.updateSearchIndex(operation.did!);

            return true;
        });
    }

    async deleteDID(operation: Operation): Promise<boolean> {
        return this.updateDID(operation);
    }

    async getDIDs(options?: GetDIDOptions): Promise<string[] | DidCidDocument[]> {
        await this.ensureHistoryReady();
        return this.withHistoryLock(() => this.getDIDsOnce(options));
    }

    private async getDIDsOnce(options?: GetDIDOptions): Promise<string[] | DidCidDocument[]> {
        let { dids, updatedAfter, updatedBefore, confirm, verify, resolve } = options || {};
        if (!dids) {
            const keys = await this.db.getAllKeys();
            dids = keys.map(key => `${this.didPrefix}:${key}`);
        }

        if (updatedAfter || updatedBefore || resolve) {
            const start = updatedAfter ? new Date(updatedAfter) : null;
            const end = updatedBefore ? new Date(updatedBefore) : null;
            const docList: DidCidDocument[] = [];
            const didList: string[] = [];

            for (const did of dids) {
                try {
                    const doc = await this.resolveDIDAt(did, { confirm, verify });
                    const updatedStr = doc.didDocumentMetadata?.updated ?? doc.didDocumentMetadata?.created ?? 0;
                    const updated = new Date(updatedStr);

                    if (start && updated <= start) {
                        continue;
                    }

                    if (end && updated >= end) {
                        continue;
                    }

                    if (resolve) {
                        docList.push(doc);
                    } else {
                        didList.push(did);
                    }
                } catch {
                    continue;
                }
            }

            if (resolve) {
                return docList;
            }

            return didList;
        }

        return dids;
    }

    async exportDID(did: string): Promise<GatekeeperEvent[]> {
        await this.ensureHistoryReady();
        await this.historyLock;
        return this.db.getEvents(did);
    }

    async exportDIDs(dids?: string[]): Promise<GatekeeperEvent[][]> {
        if (!dids) {
            dids = await this.getDIDs() as string[];
        }

        const batch = [];

        for (const did of dids) {
            batch.push(await this.exportDID(did));
        }

        return batch;
    }

    // A DID export handed back in: an operator restoring, or a peer relaying.
    // Neither can vouch for a chain's confirmation, so it enters as hints.
    async importDIDs(dids: GatekeeperEvent[][]): Promise<ImportBatchResult> {
        return this.importRelayedBatch(dids.flat());
    }

    async removeDIDs(dids: string[]): Promise<boolean> {
        return this.withHistoryLock(() => this.removeDIDsOnce(dids));
    }

    private async removeDIDsOnce(dids: string[]): Promise<boolean> {
        if (!Array.isArray(dids)) {
            throw new InvalidParameterError('dids');
        }

        if (!dids.length) return true;
        // Load dependencies before removing evidence, including pre-journal DBs.
        await this.retainCandidates(dids[0]);
        try {
            for (const did of dids) {
                await this.db.setCandidates(did, []);
                await this.db.deleteEvents(did);
                delete this.verifiedDIDs[did];
                this.searchIndex.delete(did);
            }
            for (const did of dids) await this.reconcileHistory(did);
        } catch (error) {
            this.historyReady = undefined;
            throw error;
        }

        return true;
    }

    // Candidate history is durable evidence; accepted history is a revisable view.
    // Serialize imports so a controller change and dependent replay cannot race.
    private historyLock: Promise<void> = Promise.resolve();
    private historyReady?: Promise<CheckDIDsResult | undefined>;
    private ensureHistoryReady(): Promise<CheckDIDsResult | undefined> {
        this.historyReady ??= this.withHistoryLock(async () => {
            console.log('Gatekeeper history recovery: loading candidate journal and DID list');
            // A journal write precedes projection writes. Rebuild on startup so
            // an interrupted publication cannot leave dependent state stale.
            const dids = new Set(await this.db.getCandidateDIDs());
            for (const key of await this.db.getAllKeys()) dids.add(`${this.didPrefix}:${key}`);
            const targets = [...dids].sort();
            // Retain every projection before replaying any history. Rebuild
            // each DID once, rather than once per controller plus once itself.
            const histories = new Map<string, GatekeeperEvent[]>();
            const loading = new ProgressLogger('history loading', targets.length);
            // Bound outstanding reads while allowing network backends to serve
            // a batch without a round trip for every DID in sequence.
            for (let offset = 0; offset < targets.length; offset += 64) {
                await Promise.all(targets.slice(offset, offset + 64).map(async did => {
                    histories.set(did, await this.db.getEvents(did));
                }));
                loading.update(histories.size);
            }
            const preparing = new ProgressLogger('candidate preparation', targets.length);
            if (!this.candidatesReady) await this.prepareCandidates(histories, preparing);
            const result = await this.rebuildHistories(targets, histories);
            return result.status;
        }).catch(error => { this.historyReady = undefined; throw error; });
        return this.historyReady;
    }
    private async withHistoryLock<T>(fn: () => Promise<T>): Promise<T> {
        const result = this.historyLock.then(fn, fn);
        this.historyLock = result.then(() => undefined, () => undefined);
        return result;
    }

    private async eventTarget(event: GatekeeperEvent): Promise<string | undefined> {
        const did = event.operation.type === 'create'
            ? await this.generateDID(event.operation) : event.operation.did;
        return typeof did === 'string' && did.length > 0
            && (event.did === undefined || event.did === did) ? did : undefined;
    }

    // `known` is what the journal already holds for the event's DID, where the
    // caller has read it. Otherwise it is read here, and only for an event whose
    // claimed ID is not its content's.
    private async normalizeEvent(event: GatekeeperEvent, known?: GatekeeperEvent[]): Promise<void> {
        normalizeEventTime(event);
        if (this.replayNormalized?.has(event.operation)) {
            event.opid = await this.generateCID(event.operation);
            return;
        }
        const cid = await this.generateCID(event.operation);
        if (event.opid !== cid) {
            if (!known && this.candidatesReady && event.did) known = (await this.db.getCandidatesFor([event.did]))[event.did];
            // Content the journal already holds was saved when it arrived.
            if (!known?.some(candidate => candidate.opid === cid)) await this.generateCID(event.operation, true);
        }
        // Keep the existing content-backed predecessor alias mechanism usable
        // on a fresh node too. Derive the former TS CID from the complete proof
        // and operation, never from an untrusted envelope's claimed opid.
        // Only an operation with an integer key can have a former CID.
        if (hasIndexKey(event.operation)) {
            const canonical = this.cipher.canonicalizeJSON(event.operation);
            const legacy = JSON.parse(canonical);
            if (JSON.stringify(legacy) !== canonical) {
                const alias = await generateCID(legacy);
                if (!await this.db.getOperation(alias)) await this.db.addOperation(alias, event.operation);
            }
        }
        event.opid = cid;
        this.replayNormalized?.add(event.operation);
    }

    // CID ingress caches fetched content under its retrieval CID. Preserve signed
    // predecessor references to those aliases while exposing only canonical IDs.
    private async canonicalReference(reference?: string): Promise<string | undefined> {
        if (!reference) return reference;
        const operation = await this.db.getOperation(reference);
        return operation ? this.generateCID(operation) : reference;
    }

    // Whether the candidate journal has been migrated and normalized. The
    // journal itself stays in the store and is read as it is needed.
    private candidatesReady = false;
    private dependents = new Map<string, Set<string>>();

    private indexCandidates(did: string, events: GatekeeperEvent[]): void {
        for (const { operation } of events) {
            for (const controller of [operation.controller, operation.doc?.didDocument?.controller]) {
                if (controller) {
                    if (!this.dependents.has(controller)) this.dependents.set(controller, new Set());
                    this.dependents.get(controller)!.add(did);
                }
            }
        }
    }

    // Migrates and normalizes the whole journal, once: every DID gets an entry,
    // every entry is in canonical form, and the dependents of every controller
    // are indexed. Entries are read and written a batch at a time and not kept.
    private async prepareCandidates(histories?: Map<string, GatekeeperEvent[]>, progress?: ProgressLogger): Promise<void> {
        const dids = new Set(await this.db.getCandidateDIDs());
        for (const key of await this.db.getAllKeys()) dids.add(`${this.didPrefix}:${key}`);
        const all = [...dids].sort();
        for (let offset = 0; offset < all.length; offset += Gatekeeper.CANDIDATE_BATCH) {
            const batch = all.slice(offset, offset + Gatekeeper.CANDIDATE_BATCH);
            const journal = await this.db.getCandidatesFor(batch);
            // Each DID's entry is an independent write. A batch's writes run
            // together, and all of them finish before a failure is reported.
            const writes: Promise<{ error: unknown } | undefined>[] = [];
            let failure: { error: unknown } | undefined;
            try {
                for (const did of batch) {
                    // A DID without an entry predates the journal: its accepted
                    // events are its first evidence.
                    const events = journal[did] ?? copyJSON(histories?.get(did) ?? await this.db.getEvents(did));
                    // Normalization sets only an event's time and opid, and
                    // preferredCandidates only removes events.
                    let changed = !journal[did];
                    for (const event of events) {
                        const { time, opid } = event;
                        await this.normalizeEvent(event);
                        if (event.time !== time || event.opid !== opid) changed = true;
                    }
                    const retained = preferredCandidates(events);
                    if (changed || retained.length !== events.length) {
                        writes.push(this.db.setCandidates(did, retained).then(() => undefined, error => ({ error })));
                    }
                    this.indexCandidates(did, retained);
                }
            } finally {
                failure = (await Promise.all(writes)).find(result => result);
            }
            if (failure) throw failure.error;
            progress?.update(Math.min(offset + Gatekeeper.CANDIDATE_BATCH, all.length));
        }
        this.candidatesReady = true;
    }

    // How many journal entries are read from the store at a time.
    private static readonly CANDIDATE_BATCH = 512;

    private async retainCandidates(did: string, incoming: GatekeeperEvent[] = []): Promise<{ candidates: GatekeeperEvent[]; changed: boolean }> {
        // Upgrade existing databases once, not on every import. Subsequent
        // direct submissions and imports journal only the changed DID.
        if (!this.candidatesReady) await this.prepareCandidates();
        const stored = (await this.db.getCandidatesFor([did]))[did];
        if (incoming.length && incoming.every(event => stored?.some(known =>
            candidateKey(known) === candidateKey(event)
            && (isLocallyStampedRegistry(event.registry) || this.cipher.canonicalizeJSON(known) === this.cipher.canonicalizeJSON(event))))) {
            return { candidates: stored ?? [], changed: false };
        }
        // Once journaled, projections cannot add evidence back (notably after a rewind).
        // Pre-journal histories were migrated above; new evidence arrives explicitly.
        const before = this.cipher.canonicalizeJSON(stored ?? []);
        const events = [...(stored ?? []), ...incoming];
        for (const event of events) await this.normalizeEvent(event, stored);
        const retained = preferredCandidates(events);
        const changed = before !== this.cipher.canonicalizeJSON(retained);
        if (changed) await this.db.setCandidates(did, retained);
        this.indexCandidates(did, retained);
        return { candidates: retained, changed };
    }

    // `previous` is the DID's accepted history before an import that replaced
    // its creation receipt.
    private async reconcileHistory(did: string, rebuildSelf = false, projectionUnchanged = false, previous?: GatekeeperEvent[]): Promise<void> {
        try {
            await this.reconcileHistoryOnce(did, rebuildSelf, projectionUnchanged, previous);
        } catch (error) {
            this.historyReady = undefined;
            throw error;
        }
    }

    private async reconcileHistoryOnce(did: string, rebuildSelf: boolean, projectionUnchanged: boolean, previous?: GatekeeperEvent[]): Promise<void> {
        await this.retainCandidates(did);
        // A new hint for an already accepted operation may add evidence without
        // changing the controller projection. Rebuild it first; dependents only
        // need replay if the history they authorize against actually changes.
        if (rebuildSelf && projectionUnchanged) {
            if (!(await this.rebuildHistories([did])).changed) return;
            rebuildSelf = false;
        }
        // Likewise when the only change is an unanchored creation receipt,
        // which no dependent's authorization reads.
        if (rebuildSelf && previous) {
            await this.rebuildHistories([did]);
            const equal = (a: unknown, b: unknown) => this.cipher.canonicalizeJSON(a) === this.cipher.canonicalizeJSON(b);
            if (differsOnlyInUnanchoredCreationReceipt(previous, await this.db.getEvents(did), equal)) return;
            rebuildSelf = false;
        }
        const affected = new Set([did]);
        // Dependencies include all candidate controller assignments, including
        // branches that are not currently accepted. Rejected candidates can
        // become valid when previously missing controller history arrives.
        for (const controller of affected) {
            for (const dependent of this.dependents.get(controller) ?? []) affected.add(dependent);
        }

        if (!rebuildSelf) affected.delete(did);
        await this.rebuildHistories([...affected]);
    }

    private async rebuildHistories(targets: string[], histories?: Map<string, GatekeeperEvent[]>): Promise<{ changed: boolean; status?: CheckDIDsResult }> {
        if (!targets.length && !histories) return { changed: false };
        // Snapshot-backed replay is startup recovery; runtime imports stay quiet.
        const snapshot = histories ? new ProgressLogger('replay snapshot', targets.length) : undefined;
        const staged = new Map<string, GatekeeperEvent[]>();
        const original = new Map<string, string>();
        for (const [index, target] of targets.entries()) {
            const events = histories?.get(target) ?? await this.db.getEvents(target);
            staged.set(target, []);
            // A digest, not the text: at startup the targets are every DID, and
            // their text would be a copy of the database.
            original.set(target, this.cipher.hashJSON(events));
            snapshot?.update(index + 1);
        }
        // Every target is staged from here on, so replay reads what it builds
        // and not the accepted histories it started from.
        histories?.clear();
        // Reuse the ordinary event authorization/import algorithm against an
        // isolated view. Readers never observe a DID half way through replay.
        const db = this.db;
        const overlay = new Proxy(db, {
            get(target, property) {
                // Import may replace rows or fill their opids, but operation
                // payloads are read-only, so reads and writes copy each row and
                // share its payload. A write replaces the staged list, never
                // changes it, which lets replay detect a write by identity.
                if (property === 'getEvents') return async (key: string) =>
                    (staged.get(key) ?? histories?.get(key) ?? await db.getEvents(key)).map(event => ({ ...event }));
                if (property === 'setEvents') return async (key: string, events: GatekeeperEvent[]) => { staged.set(key, events.map(event => ({ ...event }))); };
                if (property === 'addEvent') return async (key: string, event: GatekeeperEvent) => { staged.set(key, [...(staged.get(key) ?? []), { ...event }]); };
                const value = Reflect.get(target, property);
                return typeof value === 'function' ? value.bind(target) : value;
            }
        });
        const replay = new Gatekeeper({ db: overlay, ipfs: this.ipfs, didPrefix: this.didPrefix, registries: this.supportedRegistries });
        replay.replayOperationIds = new WeakMap();
        replay.replayNormalized = new WeakSet();
        // Share the public-key cache and verification results with the
        // importer, which has usually just verified the same signatures.
        replay.cipher = this.cipher;
        // Only self-controlled agents can authorize another DID. Complete
        // those independent histories first, then replay their assets once.
        // The journal stays in the store and is read a batch at a time: at
        // startup the targets are every DID. One pass finds what the order of
        // replay depends on, and replay then reads each batch as it reaches it.
        const agents = new Set<string>();
        const sequential = new Set<string>();
        const batches = (list: string[]) => Array.from({ length: Math.ceil(list.length / Gatekeeper.CANDIDATE_BATCH) },
            (_, index) => list.slice(index * Gatekeeper.CANDIDATE_BATCH, (index + 1) * Gatekeeper.CANDIDATE_BATCH));
        for (const batch of batches(targets)) {
            const journal = await db.getCandidatesFor(batch);
            for (const target of batch) {
                const events = journal[target] ?? [];
                const agent = events.some(({ operation }) =>
                    operation.type === 'create' && operation.registration?.type === 'agent');
                if (agent) agents.add(target);
                // Self-controlled agents are independent. Assets only depend on
                // agents. Rejected mixed-type or misaddressed evidence is still
                // durable, and keeps the original sequential order.
                const independent = events.every(event => {
                    const operation = event.operation;
                    if (event.did && event.did !== target) return false;
                    if (operation.did && operation.did !== target) return false;
                    if (operation.type !== 'create') return true;
                    if (agent && operation.registration?.type !== 'agent') return false;
                    return target === `${operation.registration?.prefix || this.didPrefix}:${event.opid}`;
                });
                if (!independent) sequential.add(target);
            }
        }
        const isAgent = (did: string) => agents.has(did);
        targets.sort();
        targets.sort((a, b) => Number(isAgent(b)) - Number(isAgent(a)));
        const replayProgress = histories ? new ProgressLogger('history replay', targets.length) : undefined;
        let completed = 0;
        const rebuild = async ([target, candidates]: [string, GatekeeperEvent[]]) => {
            // The journal is normalized: each entry's opid is its operation's CID.
            for (const { operation, opid } of candidates) {
                if (opid && typeof operation === 'object' && operation !== null) {
                    replay.replayOperationIds!.set(operation, opid);
                    replay.replayNormalized!.add(operation);
                }
            }
            // Replay fills in rows but never changes an operation, so a copy of
            // each row is enough; the journal's objects may be the store's own.
            const events = candidates.map(event => ({ ...event })).sort((a, b) => {
                // Registry-local order first; do not compare ordinal values
                // across registries. Stable tie-breaking makes replay independent
                // of arrival order even when candidates compete for a predecessor.
                const aHint = isLocallyStampedRegistry(a.registry);
                const bHint = isLocallyStampedRegistry(b.registry);
                // Preserve the usually predecessor-first traversal of hints.
                // importEventOnce selects competing siblings by canonical CID,
                // so traversal order does not decide the unanchored winner.
                if (aHint && bHint) return 0;
                if (aHint !== bHint) return aHint ? -1 : 1;
                if (a.registry !== b.registry) return a.registry < b.registry ? -1 : 1;
                const ordinal = compareOrdinals(a.ordinal ?? [], b.ordinal ?? []);
                if (ordinal) return ordinal;
                if (a.time !== b.time) return a.time < b.time ? -1 : 1;
                return (a.opid ?? '') < (b.opid ?? '') ? -1 : (a.opid ?? '') > (b.opid ?? '') ? 1 : 0;
            });
            staged.set(target, []);
            // A candidate can precede its predecessor in the sorted input
            // (notably during migration), so replay to a stable sequence.
            for (;;) {
                const previous = staged.get(target)!;
                for (const event of events) {
                    await replay.importEventOnce(event);
                }
                const current = staged.get(target)!;
                if (current === previous) break;
                if (current.length === previous.length
                    && this.cipher.canonicalizeJSON(current) === this.cipher.canonicalizeJSON(previous)) break;
            }
            replayProgress?.update(++completed);
        };
        // Finish the entire agent phase before overlapping asset work. Native
        // proof verification runs in Node's worker pool; bound outstanding work.
        for (const phase of [targets.filter(isAgent), targets.filter(target => !isAgent(target))]) {
            let pending: [string, GatekeeperEvent[]][] = [];
            const flush = async () => {
                await Promise.all(pending.map(rebuild));
                pending = [];
            };
            for (const batch of batches(phase)) {
                const journal = await db.getCandidatesFor(batch);
                for (const target of batch) {
                    const entry: [string, GatekeeperEvent[]] = [target, journal[target] ?? []];
                    if (sequential.has(target)) {
                        await flush();
                        await rebuild(entry);
                    } else {
                        pending.push(entry);
                        if (pending.length === 32) await flush();
                    }
                }
            }
            await flush();
        }
        let changed = false;
        const publishing = histories ? new ProgressLogger('history publication', targets.length) : undefined;
        let published = 0;
        const publish = async (target: string) => {
            if (this.cipher.hashJSON(staged.get(target)) !== original.get(target)) {
                changed = true;
                if (staged.get(target)!.length) await this.db.setEvents(target, staged.get(target)!);
                else await this.db.deleteEvents(target);
                delete this.verifiedDIDs[target];
                if (!histories) await this.updateSearchIndex(target);
            }
            publishing?.update(++published);
        };
        if (histories) {
            for (let offset = 0; offset < targets.length; offset += 32) {
                // Accepted projections are independent writes under the history
                // lock. Drain every started write before propagating a failure.
                const results = await Promise.allSettled(targets.slice(offset, offset + 32).map(publish));
                const failed = results.find(result => result.status === 'rejected');
                if (failed?.status === 'rejected') throw failed.reason;
            }
        } else {
            for (const target of targets) await publish(target);
        }
        if (histories) {
            // Read the complete accepted snapshot only after durable publication.
            // Journal-only/rejected DIDs must not enter the index or counters.
            const accepted = targets.filter(target => staged.get(target)!.length > 0);
            const index = new SearchIndex();
            const status = await replay.checkDIDsOnce({ dids: accepted }, index);
            this.searchIndex = index;
            // Staged rows share their operations with the normalized journal, so
            // the replay's cache already holds each head's canonical CID.
            const heads = new Map<string, string>();
            for (const target of accepted) {
                const events = staged.get(target)!;
                heads.set(target, await replay.generateCID(events[events.length - 1].operation));
            }
            this.eventIndex.build(accepted.map(target => [target, staged.get(target)!, heads.get(target)!]));
            console.log(`Search index initialized with ${index.size} DIDs`);
            return { changed, status };
        }
        return { changed };
    }

    async importEvent(event: GatekeeperEvent): Promise<ImportStatus> {
        await this.ensureHistoryReady();
        if (!await this.verifyEvent(event)) return ImportStatus.REJECTED;
        event = copyJSON(event);
        event.did ??= event.operation.type === 'create' ? await this.generateDID(event.operation) : event.operation.did;
        await this.normalizeEvent(event);
        return this.withHistoryLock(async () => {
            const { candidates, changed } = await this.retainCandidates(event.did!, [event]);
            event = candidates.find(known => candidateKey(known) === candidateKey(event)) ?? event;
            // A creation receipt can replace the one the history holds. Rows are
            // copied because import may replace them in a list it shares.
            const previous = event.operation.type === 'create'
                ? (await this.db.getEvents(event.did!)).map(row => ({ ...row })) : undefined;
            const status = await this.importEventOnce(event);
            // Recovery and evidence changes already replay affected histories.
            // Repeated merged or deferred evidence needs no further
            // reconstruction if this insertion did not change accepted state.
            if (this.historyReady && !changed && (status === ImportStatus.MERGED || status === ImportStatus.DEFERRED)) return status;
            if (status === ImportStatus.ADDED) delete this.verifiedDIDs[event.did!];
            await this.reconcileHistory(event.did!, true, status === ImportStatus.MERGED,
                status === ImportStatus.ADDED && this.historyReady && previous?.length ? previous : undefined);
            const accepted = (await this.db.getEvents(event.did!))
                .some(current => candidateKey(current) === candidateKey(event));
            if (accepted && (status === ImportStatus.REJECTED || status === ImportStatus.DEFERRED)) return ImportStatus.ADDED;
            if (!accepted && status === ImportStatus.ADDED) return ImportStatus.REJECTED;
            return status;
        });
    }

    private async importEventOnce(event: GatekeeperEvent): Promise<ImportStatus> {
        // Startup replay also enters here directly from retained candidates.
        if (!isValidEventOrdinal(event.registry, event.ordinal)
            || (!isUnanchoredRegistry(event.registry) && !hasChainMetadata(event.ordinal, event.registration))) {
            return ImportStatus.REJECTED;
        }

        try {
            const did = await this.eventTarget(event);
            if (!did) return ImportStatus.REJECTED;
            event.did = did;

            return await this.withDidLock(did, async () => {
                const currentEvents = await this.db.getEvents(did);

                for (const e of currentEvents) {
                    if (!e.opid) {
                        e.opid = await this.generateCID(e.operation, true);
                    }
                }

                await this.normalizeEvent(event);

                const opMatch = currentEvents.find(item => item.opid === event.opid);

                if (opMatch) {
                    const index = currentEvents.indexOf(opMatch);
                    const expectedRegistry = expectedRegistryForIndex(currentEvents, index);

                    const earlierAnchor = expectedRegistry && !isUnanchoredRegistry(expectedRegistry)
                        && event.registry === expectedRegistry && event.ordinal && opMatch.ordinal
                        && compareOrdinals(event.ordinal, opMatch.ordinal) < 0;
                    if (expectedRegistry && opMatch.registry === expectedRegistry && !earlierAnchor) {
                        return ImportStatus.MERGED;
                    }
                    // A late predecessor can make a later anchor apply first.
                    // Reconsider earlier anchors, with predecessor authorization below.

                    if (expectedRegistry && event.registry === expectedRegistry) {
                        // Confirming is what first gives the event a position the
                        // signer did not choose, so it is where a backdated proof
                        // is caught; replacing unchecked would launder an
                        // operation accepted at its own claimed `created`. It is
                        // verified against the version it chained from, as replay
                        // does -- resolving at present would judge a self-update
                        // by the document it produced.
                        const previous = index === 0 ? undefined : await this.resolveDIDAt(did, { versionSequence: index, shared: true });
                        const valid = await this.authorizeOperation(event.operation, previous, event);

                        if (!valid) {
                            return ImportStatus.REJECTED;
                        }

                        // Import is confirmed on the expected registry for this version, replace existing event
                        currentEvents[index] = event;
                        await this.db.setEvents(did, currentEvents);
                        return ImportStatus.ADDED;
                    }

                    return ImportStatus.MERGED;
                } else {
                    // Reject update/delete operations without previd (check before expensive signature verification)
                    if (currentEvents.length > 0 && !event.operation.previd) {
                        return ImportStatus.REJECTED;
                    }

                    // Canonical predecessors already identify an accepted event.
                    // Fetch content only when an alias still needs normalization.
                    let index = currentEvents.findIndex(item => item.opid === event.operation.previd);
                    if (index < 0 && event.operation.previd) {
                        const previd = await this.canonicalReference(event.operation.previd);
                        index = currentEvents.findIndex(item => item.opid === previd);
                    }
                    if (currentEvents.length > 0 && index < 0) {
                        return ImportStatus.DEFERRED;
                    }
                    const previous = index < 0 ? undefined : await this.resolveDIDAt(did, { versionSequence: index + 1, shared: true });
                    const ok = await this.authorizeOperation(event.operation, previous, event);
                    if (!ok) {
                        return ImportStatus.REJECTED;
                    }

                    if (currentEvents.length === 0) {
                        await this.db.addEvent(did, event);
                        return ImportStatus.ADDED;
                    }

                    if (index === currentEvents.length - 1) {
                        await this.db.addEvent(did, event);
                        return ImportStatus.ADDED;
                    }

                    const expectedRegistry = expectedRegistryForIndex(currentEvents, index + 1);

                    const nextEvent = currentEvents[index + 1];
                    if (compareSuccessors(expectedRegistry, event, nextEvent) < 0) {
                        // A preferred sibling replaces the branch, including when
                        // it arrives before its predecessor and becomes applicable later.
                        const newSequence = [...currentEvents.slice(0, index + 1), event];
                        await this.db.setEvents(did, newSequence);
                        return ImportStatus.ADDED;
                    }
                }

                return ImportStatus.REJECTED;
            });
        } catch (error: any) {
            if (error.type === 'Invalid operation') {
                // Could be an event with a controller DID that hasn't been imported yet
                return ImportStatus.DEFERRED;
            }
        }

        return ImportStatus.REJECTED;
    }

    async importEvents(): Promise<ImportEventsResult> {
        let tempQueue = this.eventsQueue;
        const total = tempQueue.length;
        let event = tempQueue.shift();
        let i = 0;
        let added = 0;
        let merged = 0;
        let rejected = 0;

        this.eventsQueue = [];

        try {
            while (event) {
                i += 1;

                event.did ??= event.operation.type === 'create' ? await this.generateDID(event.operation) : event.operation.did;
                const status = await this.importEvent(event);

                if (status === ImportStatus.ADDED) {
                    added += 1;
                    console.log(`import ${i}/${total}: added event for ${event.did}`);
                    if (event.did) {
                        await this.updateSearchIndex(event.did);
                    }
                }
                else if (status === ImportStatus.MERGED) {
                    merged += 1;
                    console.log(`import ${i}/${total}: merged event for ${event.did}`);
                }
                else if (status === ImportStatus.REJECTED) {
                    rejected += 1;
                    console.log(`import ${i}/${total}: rejected event for ${event.did}`);
                }
                else if (status === ImportStatus.DEFERRED) {
                    this.eventsQueue.push(event);
                    console.log(`import ${i}/${total}: deferred event for ${event.did}`);
                }

                event = tempQueue.shift();
            }
        }
        catch (error) {
            // The active event has already been shifted out of the drain queue.
            // Preserve it and the untouched tail alongside deferred/new arrivals.
            if (event) this.eventsQueue = [event, ...tempQueue, ...this.eventsQueue];
            throw error;
        }

        return { added, merged, rejected };
    }

    async processEvents(): Promise<ProcessEventsResult> {
        await this.ensureHistoryReady();
        if (this.isProcessingEvents) {
            return { busy: true };
        }

        let added = 0;
        let merged = 0;
        let rejected = 0;
        let done = false;

        try {
            this.isProcessingEvents = true;

            while (!done) {
                const response = await this.importEvents();

                added += response.added;
                merged += response.merged;
                rejected += response.rejected;

                done = (response.added === 0 && response.merged === 0);
            }
        }
        finally {
            this.isProcessingEvents = false;
        }

        //console.log(JSON.stringify(eventsQueue, null, 4));
        const pending = this.eventsQueue.length;
        const pendingBatches = [...new Set(this.eventsQueue
            .map(event => event.registration?.batch)
            .filter((batch): batch is string => typeof batch === 'string'))].sort();
        const response = { added, merged, rejected, pending,
            ...(pending > 0 ? { pendingBatches } : {}) };

        console.log(`processEvents: ${JSON.stringify(response)}`);

        return response;
    }

    async verifyEvent(event: GatekeeperEvent): Promise<boolean> {
        // Both ports validate the registry name here, so testing presence
        // alone would admit an event the other refuses.
        if (!isValidRegistryName(event.registry) || !event.time || !event.operation) {
            return false;
        }

        // Only positioned receipts can claim chain authority. Relayed events
        // have already been converted to unconfirmed Hyperswarm hints.
        if (!isValidEventOrdinal(event.registry, event.ordinal)
            || (!isUnanchoredRegistry(event.registry) && !hasChainMetadata(event.ordinal, event.registration))) {
            return false;
        }

        if (!this.verifyDateFormat(event.time)) {
            return false;
        }

        const operation = event.operation;

        if (JSON.stringify(operation).length > this.maxOpBytes) {
            return false;
        }

        if (!this.verifyProofFormat(operation.proof)) {
            return false;
        }

        if (operation.type === 'create') {
            if (!operation.created) {
                return false;
            }

            if (!operation.registration) {
                return false;
            }

            if (!ValidVersions.includes(operation.registration.version)) {
                return false;
            }

            if (!ValidTypes.includes(operation.registration.type)) {
                return false;
            }

            if (!isValidRegistryName(operation.registration.registry)) {
                return false;
            }

            // eslint-disable-next-line
            if (operation.registration.type === 'agent') {
                if (!operation.publicJwk) {
                    return false;
                }
            }

            // eslint-disable-next-line
            if (operation.registration.type === 'asset') {
                // Extract controller DID from verificationMethod
                const [controllerDid] = operation.proof!.verificationMethod.split('#');
                if (operation.controller !== controllerDid) {
                    return false;
                }
            }
        }
        else if (operation.type === 'update') {
            const doc = operation.doc;

            // Keymaster intentionally omits didDocumentMetadata/didResolutionMetadata from update operations.
            // Gatekeeper re-materializes didDocumentMetadata during resolution, and didDocumentRegistration
            // can be carried forward from the previous version.
            // Update must include any or all of: didDocument, didDocumentData, didDocumentRegistration
            if (!doc || !this.validUpdateComponents(doc)) {
                return false;
            }

            if (doc.didDocument?.id && operation.did && doc.didDocument.id !== operation.did) {
                return false;
            }

            if (!operation.did) {
                return false;
            }
        }
        else if (operation.type === 'delete') {
            if (!operation.did) {
                return false;
            }
        }
        else {
            return false;
        }

        // Check the target before importBatch records its dedup key.
        return await this.eventTarget(event) !== undefined;
    }

    // Events handed in from a peer or restored export cannot vouch that a
    // chain committed an event. Chain confirmation is accepted only through
    // the mediator's CID import; externally supplied chain registrations are
    // unconfirmed hints. Mediators discover anchors in chain order but skip
    // unavailable content and retry it later (#1151), so confirmation provenance
    // does not establish complete or ordered controller history (#1150).
    async importRelayedBatch(batch: GatekeeperEvent[]): Promise<ImportBatchResult> {
        if (!batch || !Array.isArray(batch)) {
            throw new InvalidParameterError('batch');
        }

        const hints = relayHints(batch);
        return this.importBatch(hints);
    }

    private activeImports = 0;
    private isRewinding = false;

    private async withImportAdmission<T>(action: () => Promise<T>): Promise<T> {
        if (this.isRewinding) throw new Error('Gatekeeper is rewinding; retry import');
        this.activeImports += 1;
        try {
            return await action();
        } finally {
            this.activeImports -= 1;
        }
    }

    async importBatch(batch: GatekeeperEvent[]): Promise<ImportBatchResult> {
        return this.withImportAdmission(() => this.importBatchOnce(batch));
    }

    private async importBatchOnce(batch: GatekeeperEvent[]): Promise<ImportBatchResult> {
        if (!batch || !Array.isArray(batch) || batch.length < 1) {
            throw new InvalidParameterError('batch');
        }

        let queued = 0;
        let rejected = 0;
        let processed = 0;

        for (let i = 0; i < batch.length; i++) {
            const event = batch[i];
            const ok = await this.verifyEvent(event);

            if (ok) {
                const eventKey = queueKey(event, await this.generateCID(event.operation));
                if (!this.eventsSeen[eventKey]) {
                    this.eventsSeen[eventKey] = true;
                    this.eventsQueue.push(event);
                    queued += 1;
                }
                else {
                    processed += 1;
                }
            }
            else {
                rejected += 1;
            }
        }

        return {
            queued,
            processed,
            rejected,
            total: this.eventsQueue.length
        };
    }

    async importBatchByCids(cids: string[], metadata: BatchMetadata): Promise<ImportBatchResult> {
        return this.withImportAdmission(() => this.importBatchByCidsOnce(cids, metadata));
    }

    private async importBatchByCidsOnce(cids: string[], metadata: BatchMetadata): Promise<ImportBatchResult> {
        if (!cids || !Array.isArray(cids) || cids.length < 1) {
            throw new InvalidParameterError('cids');
        }

        if (!metadata || !metadata.registry || !metadata.time
            || metadata.ordinal === undefined || metadata.ordinal === null) {
            throw new InvalidParameterError('metadata');
        }

        if ((isUnanchoredRegistry(metadata.registry)
            && !isValidUnanchoredOrdinal(metadata.ordinal))
            || (!isUnanchoredRegistry(metadata.registry)
                && !hasChainMetadata(metadata.ordinal, metadata.registration, true))) {
            throw new InvalidParameterError('metadata');
        }

        const events: GatekeeperEvent[] = [];

        for (let i = 0; i < cids.length; i++) {
            const cid = cids[i];
            if (typeof cid !== 'string') continue;
            const cached = await this.db.getOperation(cid);
            let op = isOperation(cached) ? cached : null;

            if (!op) {
                op = await this.ipfs.getJSON(cid) as Operation | null;

                // A non-operation is imported anyway and counted as rejected
                // for the caller. What it must not do is enter the store.
                if (isOperation(op)) {
                    await this.db.addOperation(cid, op);
                }
            }

            if (op) {
                events.push({
                    registry: metadata.registry,
                    time: metadata.time,
                    ordinal: [...metadata.ordinal, i],
                    operation: op,
                    opid: cid,
                    registration: metadata.registration ? { ...metadata.registration, opidx: i } : undefined,
                });
            }
        }

        if (events.length === 0) {
            return { queued: 0, processed: 0, rejected: 0, total: this.eventsQueue.length };
        }
        return this.importBatchOnce(events);
    }

    async exportBatch(dids?: string[]): Promise<GatekeeperEvent[]> {
        const allDIDs = await this.exportDIDs(dids);
        // Export a DID if ANY of its operations is non-local, not only the create op. A DID created
        // `local` and later promoted (e.g. via change-registry) has a `local` create op but a
        // non-local update; keying only on the create op left it un-exportable, so the promotion
        // never reached peers. `.flat()` below still carries the create op along, so a peer receives
        // the full history and reconstructs the DID.
        const nonlocalDIDs = allDIDs.filter(events => events.some(isExportable));

        const events = nonlocalDIDs.flat();
        return events.sort((a, b) => new Date(a.operation.proof?.created ?? 0).getTime() - new Date(b.operation.proof?.created ?? 0).getTime());
    }

    async getQueue(registry: string): Promise<Operation[]> {
        if (!isValidRegistryName(registry)) {
            throw new InvalidParameterError(`registry=${registry}`);
        }

        if (!this.supportedRegistries.includes(registry)) {
            this.supportedRegistries.push(registry);
        }

        return this.db.getQueue(registry);
    }

    async clearQueue(registry: string, events: Operation[]): Promise<boolean> {
        if (!isValidRegistryName(registry)) {
            throw new InvalidParameterError(`registry=${registry}`);
        }

        const cleared = await this.db.clearQueue(registry, events);

        // The next operation queued finds out whether the queue is still full.
        if (cleared) {
            this.queueClears.set(registry, (this.queueClears.get(registry) ?? 0) + 1);
            this.fullQueues.delete(registry);
        }

        return cleared;
    }

    async getBlock(registry: string, block?: BlockId): Promise<BlockInfo | null> {
        if (!isValidRegistryName(registry)) {
            throw new InvalidParameterError(`registry=${registry}`);
        }

        return this.db.getBlock(registry, block);
    }

    async addBlock(registry: string, block: BlockInfo): Promise<boolean> {
        if (!isValidRegistryName(registry)) {
            throw new InvalidParameterError(`registry=${registry}`);
        }

        return this.db.addBlock(registry, block)
    }

    async rewindRegistry(registry: string, fromHeight: number): Promise<boolean> {
        if (!isValidRegistryName(registry) || isUnanchoredRegistry(registry)
            || !Number.isSafeInteger(fromHeight) || fromHeight < 0) {
            throw new InvalidParameterError('registry/fromHeight');
        }
        await this.ensureHistoryReady();
        if (this.activeImports) throw new Error('Gatekeeper is importing events; retry rewind');
        if (this.isProcessingEvents) throw new Error('Gatekeeper is processing events; retry rewind');
        this.isRewinding = true;
        this.isProcessingEvents = true;
        try {
            return await this.withHistoryLock(async () => {
                const withdrawn = (event: GatekeeperEvent) => event.registry === registry
                    && (event.registration?.height ?? -1) >= fromHeight;
                this.eventsQueue = this.eventsQueue.flatMap(event => withdrawn(event) ? relayHints([event]) : [event]);
                const affected = new Set<string>();
                // A reorganization can withdraw receipts from any DID, so the
                // whole journal is read, a batch at a time.
                const journaled = await this.db.getCandidateDIDs();
                for (let offset = 0; offset < journaled.length; offset += Gatekeeper.CANDIDATE_BATCH) {
                    const journal = await this.db.getCandidatesFor(journaled.slice(offset, offset + Gatekeeper.CANDIDATE_BATCH));
                    for (const [did, events] of Object.entries(journal)) {
                        if (!events.some(withdrawn)) continue;
                        const retained = preferredCandidates(events.map(event => {
                            const retained = withdrawn(event) ? relayHints([event])[0] : event;
                            normalizeEventTime(retained);
                            return retained;
                        }));
                        // The journal is authoritative if publication is interrupted.
                        await this.db.setCandidates(did, retained);
                        affected.add(did);
                    }
                }
                await this.db.removeBlocks(registry, fromHeight);
                // Previously seen anchors in the rescanned range must be eligible again.
                for (const key of Object.keys(this.eventsSeen)) delete this.eventsSeen[key];
                const pending = [...affected];
                for (const did of pending) for (const dependent of this.dependents.get(did) ?? []) {
                    if (!affected.has(dependent)) { affected.add(dependent); pending.push(dependent); }
                }
                await this.rebuildHistories([...affected]);
                return true;
            });
        } catch (error) {
            this.historyReady = undefined;
            throw error;
        } finally {
            this.isProcessingEvents = false;
            this.isRewinding = false;
        }
    }

    async addText(text: string): Promise<string> {
        return this.ipfs.addText(text);
    }

    async getText(cid: string, limit?: number): Promise<string | null> {
        return this.ipfs.getText(cid, limit);
    }

    async addData(data: Buffer): Promise<string> {
        return this.ipfs.addData(data);
    }

    async getData(cid: string, limit?: number): Promise<Buffer | null> {
        return this.ipfs.getData(cid, limit);
    }

    async addDataStream(stream: AsyncIterable<Uint8Array>): Promise<string> {
        return this.ipfs.addDataStream(stream);
    }

    getDataStream(cid: string, range?: DataRange, signal?: AbortSignal): AsyncIterable<Uint8Array> {
        return this.ipfs.getDataStream(cid, range, signal);
    }

    async getDataSize(cid: string): Promise<number> {
        return this.ipfs.getDataSize(cid);
    }

    async addJSON(json: object): Promise<string> {
        return this.ipfs.addJSON(json);
    }

    async getJSON(cid: string): Promise<object | null> {
        return this.ipfs.getJSON(cid);
    }

    async listEvents(options: ListEventsOptions = {}): Promise<ListEventsResult> {
        const { after, before, registry, limit = 50, offset = 0 } = options;
        // The timestamp grammar both ports apply to event times.
        if (after !== undefined && !this.verifyDateFormat(after)) throw new InvalidParameterError('after');
        if (before !== undefined && !this.verifyDateFormat(before)) throw new InvalidParameterError('before');
        const afterMs = after === undefined ? undefined : timestampMillis(after);
        const beforeMs = before === undefined ? undefined : timestampMillis(before);
        if (registry !== undefined && (typeof registry !== 'string' || !registry)) throw new InvalidParameterError('registry');
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new InvalidParameterError('limit');
        if (!Number.isSafeInteger(offset) || offset < 0) throw new InvalidParameterError('offset');

        await this.ensureHistoryReady();
        return this.withHistoryLock(async () => {
            const { total, page } = this.eventIndex.query({ after: afterMs, before: beforeMs, registry, limit, offset });
            const histories = new Map<string, GatekeeperEvent[]>();
            await Promise.all([...new Set(page.map(entry => entry.key))].map(async key => {
                histories.set(key, await this.db.getEvents(`${this.didPrefix}:${key}`));
            }));
            const events = page.flatMap(({ key, position }) => {
                const event = histories.get(key)?.[position];
                return event ? [{ ...event, did: event.did ?? `${this.didPrefix}:${key}` }] : [];
            });
            return { total, events };
        });
    }

    // Which DIDs' accepted histories have changed on this node since a sequence
    // it gave earlier, oldest first: see ChangeLog.
    async listChanges(options: ListChangesOptions = {}): Promise<ListChangesResult> {
        const { since, limit = 1000 } = options;
        if (since !== undefined && (!Number.isSafeInteger(since) || since < 0)) throw new InvalidParameterError('since');
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new InvalidParameterError('limit');

        await this.ensureHistoryReady();
        return this.withHistoryLock(async () => {
            const { epoch, sequence, changes } = this.eventIndex.changes.since(since, limit);

            return {
                epoch,
                sequence,
                changes: changes.map(change => ({ did: `${this.didPrefix}:${change.key}`, sequence: change.sequence })),
            };
        });
    }

    // A page of the head of each exportable DID's accepted history, in ascending
    // DID order: the canonical CID of its last operation, which is the
    // `versionId` resolution returns. `next` is absent on the last page.
    async listHeads(options: ListHeadsOptions = {}): Promise<ListHeadsResult> {
        const { after, limit = MAX_HEADS } = options;
        if (after !== undefined && (typeof after !== 'string' || !after)) throw new InvalidParameterError('after');
        if (!Number.isSafeInteger(limit) || limit < 1) throw new InvalidParameterError('limit');

        await this.ensureHistoryReady();
        // Every DID listed shares the node's prefix, so a cursor with another
        // prefix comes before all of them or after all of them.
        const prefix = `${this.didPrefix}:`;
        if (after !== undefined && !after.startsWith(prefix) && after > prefix) {
            return { heads: [] };
        }
        const key = after !== undefined && after.startsWith(prefix) ? after.slice(prefix.length) : undefined;

        return this.withHistoryLock(async () => {
            const page = this.eventIndex.headsAfter(key, Math.min(limit, MAX_HEADS));
            const heads = page.heads.map(([key, cid]): [string, string] => [`${this.didPrefix}:${key}`, cid]);
            return page.more ? { heads, next: heads[heads.length - 1][0] } : { heads };
        });
    }

    // The heads of the listed DIDs that have one, in the order asked for.
    async lookupHeads(dids: string[]): Promise<ListHeadsResult> {
        if (!Array.isArray(dids) || dids.length > MAX_HEADS || dids.some(did => typeof did !== 'string')) {
            throw new InvalidParameterError('dids');
        }

        await this.ensureHistoryReady();
        return this.withHistoryLock(async () => {
            const heads: [string, string][] = [];
            for (const did of new Set(dids)) {
                const key = did.split(':').pop()!;
                const head = did === `${this.didPrefix}:${key}` ? this.eventIndex.headOf(key) : undefined;
                if (head !== undefined) heads.push([did, head]);
            }
            return { heads };
        });
    }

    // A page of the assets `controller` controls, in ascending DID order,
    // from the controller index that the search index keeps. `next` is absent
    // on the last page.
    async listControlledAssets(controller: string, options: ListControlledAssetsOptions = {}): Promise<ListControlledAssetsResult> {
        const { after, limit = MAX_CONTROLLED_ASSETS } = options;
        if (typeof controller !== 'string' || !controller) throw new InvalidParameterError('did');
        if (after !== undefined && (typeof after !== 'string' || !after)) throw new InvalidParameterError('after');
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_CONTROLLED_ASSETS) throw new InvalidParameterError('limit');

        await this.ensureHistoryReady();
        return this.withHistoryLock(async () => {
            const { dids, more } = this.searchIndex.controllers.page(controller, after, limit);
            return more ? { assets: dids, next: dids[dids.length - 1] } : { assets: dids };
        });
    }

    async searchDocs(q: string): Promise<string[]> {
        return this.searchIndex.searchDocs(q);
    }

    async queryDocs(where: Record<string, unknown>): Promise<string[]> {
        return this.searchIndex.queryDocs(where);
    }

    async search(query: { where: Record<string, unknown> }): Promise<string[]> {
        return this.queryDocs(query.where);
    }
}
